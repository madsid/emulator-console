import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ServiceModel } from '../src/shared/types';
import { inferResources } from '../web/src/console/resources';
import { humanize, isPlural, plural, singular } from '../web/src/console/naming';

const load = (id: string): ServiceModel => JSON.parse(gunzipSync(readFileSync(new URL(`../catalog/services/${id}.json.gz`, import.meta.url))).toString());

describe('naming', () => {
  it('humanizes operation nouns', () => {
    expect(humanize('LogGroup')).toBe('Log group');
    expect(humanize('DBInstance')).toBe('DB instance');
  });
  it('singularizes and pluralizes', () => {
    expect(singular('Policies')).toBe('Policy');
    expect(singular('Aliases')).toBe('Alias');
    expect(plural('Policy')).toBe('Policies');
    expect(plural('Queue')).toBe('Queues');
    expect(isPlural('Buckets')).toBe(true);
  });
});

describe('inferResources', () => {
  it('finds SQS queues with full CRUD', () => {
    const q = inferResources(load('sqs')).byNoun.get('Queue')!;
    expect(q.listOp).toBe('ListQueues');
    expect(q.createOp).toBe('CreateQueue');
    expect(q.deleteOp).toBe('DeleteQueue');
    expect(q.idMember).toBe('QueueUrl');
    expect(q.parentParams).toEqual([]);
  });

  it('nests S3 objects under buckets', () => {
    const r = inferResources(load('s3'));
    const o = r.byNoun.get('Object')!;
    expect(o.parent).toBe('Bucket');
    expect(o.idMember).toBe('Key');
    expect(r.byNoun.get('Bucket')!.children).toContain('Object');
  });

  it('scopes lists whose parent filter is optional in the model', () => {
    const r = inferResources(load('cloudwatch-logs'));
    const s = r.byNoun.get('LogStream')!;
    expect(s.parentParams).toEqual(['logGroupName']);
    expect(s.parent).toBe('LogGroup');
    expect(s.idMember).toBe('logStreamName');
    const f = r.byNoun.get('MetricFilter')!;
    expect(f.parent).toBe('LogGroup');
    expect(f.idMember).toBe('filterName');
  });

  it('lists top-level types before nested ones', () => {
    const types = inferResources(load('glue')).types;
    const firstNested = types.findIndex((t) => t.parent || t.parentParams.length);
    expect(types.slice(firstNested).every((t) => t.parent || t.parentParams.length)).toBe(true);
    expect(types.some((t) => t.noun === 'Database' && !t.parent)).toBe(true);
  });
});
