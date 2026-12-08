import { describe, expect, it } from 'vitest';
import { Catalog } from '../src/server/catalog';
import zlib from 'node:zlib';
import { classifyRequest, clientOf, redactBody, redactHeaders, redactQuery } from '../src/server/classify';
import { Recorder, decodeBody, type RawExchange } from '../src/server/recorder';
import { TraceStore } from '../src/server/trace-store';
import type { SettingsStore } from '../src/server/settings';
import { DEFAULT_SETTINGS } from '../src/server/settings';

const catalog = new Catalog();
const auth = (svc: string) => ({ authorization: `AWS4-HMAC-SHA256 Credential=AKID/20261207/us-east-1/${svc}/aws4_request, SignedHeaders=host, Signature=abcdef0123` });

describe('classifyRequest', () => {
  it.each([
    ['PUT', '/b/k.txt', {}, 'PutObject'],
    ['PUT', '/b/k.txt', { 'x-amz-copy-source': '/b/o' }, 'CopyObject'],
    ['PUT', '/b/k.txt?partNumber=1&uploadId=u', {}, 'UploadPart'],
    ['POST', '/b/k.txt?uploads', {}, 'CreateMultipartUpload'],
    ['GET', '/b?list-type=2', {}, 'ListObjectsV2'],
    ['GET', '/b', {}, 'ListObjects'],
    ['GET', '/', {}, 'ListBuckets'],
    ['PUT', '/b', {}, 'CreateBucket'],
    ['GET', '/b?location', {}, 'GetBucketLocation'],
    ['HEAD', '/b/k', {}, 'HeadObject'],
    ['POST', '/b?delete', {}, 'DeleteObjects'],
  ])('S3 %s %s → %s', (method, path, extra, op) => {
    expect(classifyRequest(catalog, method, path, { ...auth('s3'), ...extra }, null)).toEqual({ service: 's3', operation: op });
  });

  it('uses X-Amz-Target for JSON protocols', () => {
    expect(classifyRequest(catalog, 'POST', '/', { ...auth('dynamodb'), 'x-amz-target': 'DynamoDB_20120810.Scan' }, null)).toEqual({ service: 'dynamodb', operation: 'Scan' });
  });
  it('uses the form Action for query protocols', () => {
    const body = Buffer.from('Action=CreateRole&Version=2010-05-08&RoleName=r');
    expect(classifyRequest(catalog, 'POST', '/', { ...auth('iam'), 'content-type': 'application/x-www-form-urlencoded' }, body)).toEqual({ service: 'iam', operation: 'CreateRole' });
  });
  it('matches REST JSON routes', () => {
    expect(classifyRequest(catalog, 'POST', '/2015-03-31/functions/f/invocations', auth('lambda'), null)).toEqual({ service: 'lambda', operation: 'Invoke' });
  });
});

describe('clientOf', () => {
  it('prefers the app id', () => {
    expect(clientOf('aws-cli/2.31.0 md/x app/agent-A')).toBe('agent-A');
  });
  it('names common SDKs', () => {
    expect(clientOf('Boto3/1.35.0 md/Botocore#1.35.0')).toBe('boto3 1.35.0');
    expect(clientOf('aws-sdk-js/3.600.0 ua/2.1')).toBe('sdk-js 3.600.0');
  });
});

describe('redaction', () => {
  it('removes signatures and session tokens from headers', () => {
    const h = redactHeaders({ ...auth('s3'), 'x-amz-security-token': 'tok' });
    expect(h.authorization).not.toContain('abcdef0123');
    expect(h.authorization).toContain('Credential=AKID');
    expect(h['x-amz-security-token']).toBe('«redacted»');
  });
  it('redacts @sensitive members in JSON bodies', () => {
    const model = catalog.model('secrets-manager');
    const out = redactBody(Buffer.from('{"Name":"n","SecretString":"hunter2"}'), 'application/x-amz-json-1.1', model, 'CreateSecret');
    expect(JSON.parse(out!.toString())).toEqual({ Name: 'n', SecretString: '«redacted»' });
  });
  it('redacts form-encoded secrets', () => {
    const out = redactBody(Buffer.from('Action=CreateLoginProfile&UserName=u&Password=p4ss'), 'application/x-www-form-urlencoded', catalog.model('iam'), 'CreateLoginProfile');
    expect(new URLSearchParams(out!.toString()).get('Password')).toBe('«redacted»');
  });
  it('redacts truncated JSON bodies instead of storing them raw', () => {
    const full = JSON.stringify({ Name: 'n', Description: 'x'.repeat(50), SecretString: 'hunter2-very-secret-value' });
    const cut = Buffer.from(full.slice(0, full.indexOf('hunter2') + 6));
    const out = redactBody(cut, 'application/x-amz-json-1.1', catalog.model('secrets-manager'), 'CreateSecret')!.toString();
    expect(out).not.toContain('hunter');
    expect(out).toContain('"Name":"n"');
    expect(out).toContain('«redacted»');
  });
  it('replaces unparseable JSON with a placeholder', () => {
    const out = redactBody(Buffer.from('{"SecretString": \u0001garbage'), 'application/x-amz-json-1.1', catalog.model('secrets-manager'), 'CreateSecret')!.toString();
    expect(out).toMatch(/^\[body not stored: could not be parsed for redaction, \d+ bytes\]$/);
  });
  it('redacts XML elements with attributes and namespaces, including a cut-off last element', () => {
    const xml = '<r xmlns:a="urn:x"><a:Password type="t">p1</a:Password><Password>p2</Password><SecretAccessKey><![CDATA[k<1]]></SecretAccessKey><Name a="1">ok</Name><Password>p3-cut';
    const out = redactBody(Buffer.from(xml), 'text/xml', undefined, null)!.toString();
    for (const secret of ['p1', 'p2', 'k<1', 'p3']) expect(out).not.toContain(secret);
    expect(out).toContain('<a:Password type="t">«redacted»</a:Password>');
    expect(out).toContain('<Name a="1">ok</Name>');
  });
  it('redacts presigned URL signatures and tokens in the query string', () => {
    const q = 'X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKID%2F20261207%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Signature=deadbeef&X-Amz-Security-Token=tok%2Bx&x-id=GetObject';
    const out = redactQuery(q, catalog.model('s3'), 'GetObject');
    expect(out).not.toContain('deadbeef');
    expect(out).not.toContain('tok');
    expect(out).toContain('X-Amz-Credential=AKID');
    expect(out).toContain('x-id=GetObject');
  });
  it('redacts SSE-C key headers', () => {
    const h = redactHeaders({
      'x-amz-server-side-encryption-customer-key': 'a2V5', 'x-amz-server-side-encryption-customer-key-MD5': 'bWQ1',
      'x-amz-copy-source-server-side-encryption-customer-key': 'c2tleQ==', 'x-amz-copy-source-server-side-encryption-customer-key-md5': 'c21kNQ==',
      'x-amz-server-side-encryption-customer-algorithm': 'AES256',
    });
    expect(Object.entries(h).filter(([k]) => k.includes('customer-key')).every(([, v]) => v === '«redacted»')).toBe(true);
    expect(h['x-amz-server-side-encryption-customer-algorithm']).toBe('AES256');
  });
});

describe('recorder', () => {
  const settings = { settings: { ...DEFAULT_SETTINGS, maxBodyBytes: 1024 } } as unknown as SettingsStore;
  const base = (over: Partial<RawExchange>): RawExchange => ({
    instanceId: 'p1', epoch: 1, source: 'proxy', service: 'secrets-manager', operation: 'CreateSecret', method: 'POST', path: '/', query: '',
    reqHeaders: { 'content-type': 'application/x-amz-json-1.1' }, reqBody: null, reqBytes: 0, reqTruncated: false, status: 200,
    resHeaders: {}, resBody: null, resBytes: 0, resTruncated: false, durationMs: 1, startedAt: new Date(), ...over,
  });
  it('decodes gzip request bodies before redacting', () => {
    const store = new TraceStore('', { memory: true });
    const rec = new Recorder(store, catalog, settings);
    const gz = zlib.gzipSync(JSON.stringify({ Name: 'n', SecretString: 'hunter2' }));
    const c = rec.record(base({ reqHeaders: { 'content-type': 'application/x-amz-json-1.1', 'content-encoding': 'gzip' }, reqBody: gz, reqBytes: gz.length }));
    const body = store.get(c.id)!.reqBody!;
    expect(body).not.toContain('hunter2');
    expect(JSON.parse(body)).toEqual({ Name: 'n', SecretString: '«redacted»' });
    store.close();
  });
  it('stores a placeholder for a compressed body it cannot decode', () => {
    const store = new TraceStore('', { memory: true });
    const rec = new Recorder(store, catalog, settings);
    const c = rec.record(base({ reqHeaders: { 'content-encoding': 'gzip' }, reqBody: Buffer.from('not gzip hunter2'), reqBytes: 16 }));
    expect(store.get(c.id)!.reqBody).toMatch(/^\[body not stored: .*16 bytes\]$/);
    store.close();
  });
  it('caps decompressed output', () => {
    const bomb = zlib.gzipSync(Buffer.alloc(10 * 1024 * 1024));
    expect(decodeBody(bomb, 'gzip', 1024 * 1024)).toBeUndefined();
    expect(decodeBody(zlib.gzipSync('{"a":1}'), 'gzip', 1024)?.toString()).toBe('{"a":1}');
  });
  it('decodes a gzip body cut at the capture limit', () => {
    const gz = zlib.gzipSync(JSON.stringify({ Name: 'n', SecretString: 'hunter2', Pad: 'p'.repeat(5000) }));
    const partial = decodeBody(gz.subarray(0, gz.length - 20), 'gzip', 1 << 20);
    expect(partial?.toString()).toContain('"Name":"n"');
  });
});
