import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { byService, costRows } from '../web/src/pages/_cost';
import type { Pricing } from '../web/src/lib/api';

const pricing = JSON.parse(fs.readFileSync('catalog/pricing.json', 'utf8')) as Pricing;
const a = pricing.defaults;
const row = (service: string, operation: string, calls: number, reqBytes = 0) => ({ service, operation, calls, errors: 0, reqBytes, resBytes: 0, avgMs: 1, p95Ms: 1 });

describe('cost estimates', () => {
  it('prices S3 PUTs and GETs at their own rates', () => {
    const [put, get] = costRows([row('s3', 'PutObject', 1000), row('s3', 'GetObject', 1000)], pricing, a, {});
    expect(put.cost).toBeCloseTo(0.005);
    expect(get.cost).toBeCloseTo(0.0004);
  });
  it('charges SQS per 64 KB chunk', () => {
    const [r] = costRows([row('sqs', 'SendMessage', 10, 10 * 100_000)], pricing, a, {});
    expect(r.charges[0].quantity).toBe(20);
  });
  it('adds Lambda duration from the assumptions', () => {
    const [r] = costRows([row('lambda', 'Invoke', 1_000_000)], pricing, a, {});
    expect(r.charges).toHaveLength(2);
    expect(r.cost).toBeCloseTo(0.2 + 1_000_000 * (128 / 1024) * 0.1 * 0.0000166667, 4);
  });
  it('honours price overrides and labels unpriced and control-plane calls', () => {
    const rows = costRows([row('dynamodb', 'PutItem', 1_000_000), row('glue', 'GetJobs', 5), row('api-gateway', 'GetRestApis', 3)], pricing, a, { 'dynamodb|^(PutItem|UpdateItem|DeleteItem|BatchWriteItem|TransactWriteItems)$|write-request-unit': 1 });
    expect(rows[0].cost).toBeCloseTo(1);
    expect(rows[1].pricing).toBe('unpriced');
    expect(rows[2].pricing).toBe('control-plane');
    expect(byService(rows)[0].service).toBe('dynamodb');
  });
});
