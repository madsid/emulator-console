import { describe, expect, it } from 'vitest';
import * as cborg from 'cborg';
import { Catalog } from '../src/server/catalog';
import { parseError, parseResponse, serializeRequest } from '../src/server/aws/protocols';

const catalog = new Catalog();
const model = (id: string) => catalog.model(id)!;

describe('awsJson', () => {
  it('serializes target header, content type and body', () => {
    const r = serializeRequest(model('dynamodb'), 'PutItem', { TableName: 'orders', Item: { pk: { S: 'a' } } });
    expect(r.method).toBe('POST');
    expect(r.headers['x-amz-target']).toBe('DynamoDB_20120810.PutItem');
    expect(r.headers['content-type']).toBe('application/x-amz-json-1.0');
    expect(JSON.parse(r.body!.toString())).toEqual({ TableName: 'orders', Item: { pk: { S: 'a' } } });
  });
  it('rejects missing required members before sending', () => {
    expect(() => serializeRequest(model('dynamodb'), 'PutItem', { TableName: 'x' })).toThrow(/Item/);
  });
  it('fills idempotency tokens', () => {
    const r = serializeRequest(model('secrets-manager'), 'CreateSecret', { Name: 's' });
    expect(JSON.parse(r.body!.toString()).ClientRequestToken).toMatch(/^[0-9a-f-]{36}$/);
  });
  it('converts epoch timestamps on output to ISO strings', () => {
    const out = parseResponse(model('dynamodb'), 'DescribeTable', {
      status: 200, headers: {}, body: Buffer.from(JSON.stringify({ Table: { TableName: 't', CreationDateTime: 1700000000 } })),
    });
    expect((out.output as any).Table.CreationDateTime).toBe('2023-11-14T22:13:20.000Z');
  });
});

describe('awsQuery / ec2Query', () => {
  it('flattens lists and structures the awsQuery way', () => {
    const r = serializeRequest(model('sns'), 'CreateTopic', { Name: 't', Tags: [{ Key: 'k', Value: 'v' }] });
    const p = new URLSearchParams(r.body!.toString());
    expect(p.get('Action')).toBe('CreateTopic');
    expect(p.get('Tags.member.1.Key')).toBe('k');
    expect(p.get('Tags.member.1.Value')).toBe('v');
  });
  it('uses capitalized names and flat lists for ec2Query', () => {
    const r = serializeRequest(model('ec2'), 'DescribeInstances', { Filters: [{ Name: 'instance-state-name', Values: ['running'] }] });
    const p = new URLSearchParams(r.body!.toString());
    expect(p.get('Filter.1.Name')).toBe('instance-state-name');
    expect(p.get('Filter.1.Value.1')).toBe('running');
  });
  it('parses awsQuery XML results', () => {
    const xml = '<ListTopicsResponse><ListTopicsResult><Topics><member><TopicArn>arn:a</TopicArn></member><member><TopicArn>arn:b</TopicArn></member></Topics></ListTopicsResult></ListTopicsResponse>';
    const out = parseResponse(model('sns'), 'ListTopics', { status: 200, headers: {}, body: Buffer.from(xml) });
    expect(out.output).toEqual({ Topics: [{ TopicArn: 'arn:a' }, { TopicArn: 'arn:b' }] });
  });
});

describe('restXml (S3)', () => {
  it('binds labels, greedy keys and headers', () => {
    const r = serializeRequest(model('s3'), 'PutObject', { Bucket: 'b', Key: 'dir/a b.txt', Body: 'hi', ContentType: 'text/plain' });
    expect(r.method).toBe('PUT');
    expect(r.path).toBe('/b/dir/a%20b.txt');
    expect(r.query['x-id']).toBe('PutObject');
    expect(r.headers['content-type']).toBe('text/plain');
    expect(r.body!.toString()).toBe('hi');
  });
  it('serializes XML payloads', () => {
    const r = serializeRequest(model('s3'), 'PutBucketTagging', { Bucket: 'b', Tagging: { TagSet: [{ Key: 'env', Value: 'dev' }] } });
    expect(r.body!.toString()).toContain('<Tagging xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><TagSet><Tag><Key>env</Key><Value>dev</Value></Tag></TagSet></Tagging>');
  });
  it('parses flattened lists in responses', () => {
    const xml = '<ListBucketResult><Name>b</Name><Contents><Key>a</Key><Size>1</Size></Contents><Contents><Key>b</Key><Size>2</Size></Contents><IsTruncated>false</IsTruncated></ListBucketResult>';
    const out = parseResponse(model('s3'), 'ListObjectsV2', { status: 200, headers: {}, body: Buffer.from(xml) }).output as any;
    expect(out.Contents.map((c: any) => c.Key)).toEqual(['a', 'b']);
    expect(out.Contents[1].Size).toBe(2);
    expect(out.IsTruncated).toBe(false);
  });
  it('keeps meaningful whitespace in values but ignores indentation', () => {
    const xml = '<?xml version="1.0"?>\n<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">\n  <Name>b</Name>\n  <Contents>\n    <Key>report </Key>\n    <Size> 3 </Size>\n    <Owner>\n    </Owner>\n  </Contents>\n  <Contents>\n    <Key> </Key>\n  </Contents>\n  <IsTruncated>\n    false\n  </IsTruncated>\n</ListBucketResult>';
    const out = parseResponse(model('s3'), 'ListObjectsV2', { status: 200, headers: {}, body: Buffer.from(xml) }).output as any;
    expect(out.Name).toBe('b');
    expect(out.Contents.map((c: any) => c.Key)).toEqual(['report ', ' ']);
    expect(out.Contents[0].Size).toBe(3);
    expect(out.Contents[0].Owner).toEqual({});
    expect(out.IsTruncated).toBe(false);
  });
});

describe('rpcv2Cbor', () => {
  it('encodes timestamps as CBOR tag 1 epoch seconds', () => {
    const r = serializeRequest(model('partnercentral-marketing'), 'UpdateCampaignAsset', {
      Catalog: 'AWS', CampaignIdentifier: 'c', CampaignAssetIdentifier: 'a', ScheduledSendAt: '2023-11-14T22:13:20.500Z',
    });
    expect(r.headers['content-type']).toBe('application/cbor');
    const d = cborg.decode(new Uint8Array(r.body!), { tags: cborg.Tagged.preserve(1) }) as Record<string, unknown>;
    const ts = d.ScheduledSendAt as cborg.Tagged;
    expect(ts).toBeInstanceOf(cborg.Tagged);
    expect(ts.tag).toBe(1);
    expect(ts.value).toBe(1700000000.5);
  });
  it('decodes tag 1 timestamps in responses', () => {
    const m = model('partnercentral-marketing');
    const op = Object.entries(m.operations).find(([, o]) => o.output && Object.values((m.shapes as any)[o.output]?.members ?? {}).some((x: any) => (m.shapes as any)[x.target]?.type === 'timestamp'))!;
    const [name, def] = [op[0], op[1]];
    const [member] = Object.entries((m.shapes as any)[def.output!].members).find(([, x]: any) => (m.shapes as any)[x.target]?.type === 'timestamp')!;
    const body = Buffer.from(cborg.encode({ [member]: new cborg.Tagged(1, 1700000000) }));
    const out = parseResponse(m, name, { status: 200, headers: { 'content-type': 'application/cbor' }, body }).output as any;
    expect(out[member]).toBe('2023-11-14T22:13:20.000Z');
  });
});

describe('restJson (Lambda)', () => {
  it('puts labels in the path and the rest in the body', () => {
    const r = serializeRequest(model('lambda'), 'Invoke', { FunctionName: 'fn', Payload: '{"a":1}', LogType: 'Tail' });
    expect(r.path).toBe('/2015-03-31/functions/fn/invocations');
    expect(r.headers['x-amz-log-type']).toBe('Tail');
    expect(r.body!.toString()).toBe('{"a":1}');
  });
});

describe('parseError', () => {
  it('reads JSON __type with namespace', () => {
    expect(parseError({ status: 400, headers: {}, body: Buffer.from('{"__type":"com.amazonaws.dynamodb.v20120810#ResourceNotFoundException","message":"nope"}') }))
      .toEqual({ code: 'ResourceNotFoundException', message: 'nope' });
  });
  it('reads XML Code and Message', () => {
    expect(parseError({ status: 404, headers: {}, body: Buffer.from('<Error><Code>NoSuchKey</Code><Message>The key &amp; more</Message></Error>') }))
      .toEqual({ code: 'NoSuchKey', message: 'The key & more' });
  });
  it('labels empty 501s as NotImplemented', () => {
    expect(parseError({ status: 501, headers: {}, body: Buffer.alloc(0) }).code).toBe('NotImplemented');
  });
});
