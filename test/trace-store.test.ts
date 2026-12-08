import { describe, expect, it } from 'vitest';
import { TraceStore, type NewCall } from '../src/server/trace-store';

const base: NewCall = {
  ts: new Date().toISOString(), instanceId: 'p1', epoch: 1, source: 'proxy', service: 's3', operation: 'ListBuckets', method: 'GET', path: '/',
  query: '', status: 200, errorCode: null, errorMessage: null, durationMs: 3, reqBytes: 0, resBytes: 10, userAgent: null, client: null,
  reqHeaders: {}, resHeaders: {}, reqBody: null, resBody: Buffer.from('<ok/>'), reqTruncated: false, resTruncated: false,
};

describe('TraceStore', () => {
  it('stores, filters and aggregates calls', () => {
    const s = new TraceStore('', { memory: true });
    s.insert(base, 1000);
    s.insert({ ...base, operation: 'GetObject', status: 404, errorCode: 'NoSuchKey' }, 1000);
    s.insert({ ...base, service: 'iam', operation: 'GetAccountSummary', status: 501, errorCode: 'NotImplemented' }, 1000);
    expect(s.count({})).toBe(3);
    expect(s.list({ status: 'error' }).map((c) => c.operation)).toEqual(['GetAccountSummary', 'GetObject']);
    expect(s.list({ status: '501' })).toHaveLength(1);
    expect(s.list({ q: 'nosuch' })).toHaveLength(1);
    const ops = s.operations({});
    expect(ops.find((o) => o.operation === 'GetAccountSummary')).toMatchObject({ notImplemented: 1, lastStatus: 501 });
    expect(s.usage({}).rows).toHaveLength(3);
    expect(s.get(1)?.resBody).toBe('<ok/>');
    s.close();
  });
  it('prunes beyond retention', () => {
    const s = new TraceStore('', { memory: true });
    for (let i = 0; i < 600; i++) s.insert(base, 100);
    expect(s.count({})).toBeLessThanOrEqual(600);
    s.prune(100);
    expect(s.count({})).toBe(100);
    s.close();
  });
});
