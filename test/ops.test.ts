import { describe, expect, it } from 'vitest';
import { cliSnippet, isReadOnlyOperation, isSafeReadOperation, kebabOperation, snakeOperation } from '../src/shared/ops';

describe('operation names', () => {
  it.each([
    ['ListObjectsV2', 'list-objects-v2'],
    ['DescribeDBInstances', 'describe-db-instances'],
    ['GetBucketAcl', 'get-bucket-acl'],
    ['PutItem', 'put-item'],
    ['CreateVPCEndpoint', 'create-vpc-endpoint'],
  ])('%s → %s', (name, kebab) => {
    expect(kebabOperation(name)).toBe(kebab);
  });
  it('snake cases for boto3', () => expect(snakeOperation('ListObjectsV2')).toBe('list_objects_v2'));
});

describe('isReadOnlyOperation', () => {
  it('treats List/Get/Describe as reads', () => {
    for (const op of ['ListTables', 'GetItem', 'DescribeTable', 'Scan', 'Query', 'HeadObject']) expect(isReadOnlyOperation(op)).toBe(true);
  });
  it('treats mutations as writes', () => {
    for (const op of ['PutItem', 'DeleteTable', 'CreateBucket', 'ReceiveMessage', 'GenerateDataKey', 'Invoke']) expect(isReadOnlyOperation(op)).toBe(false);
  });
  it('trusts the @readonly trait', () => expect(isReadOnlyOperation('ReceiveSomething', true)).toBe(true));
  it('requires the verb to end a word', () => {
    for (const op of ['CheckoutLicense', 'CheckInLicense', 'TestInvokeMethod', 'DetectStackDrift', 'Getaway', 'Listen']) expect(isReadOnlyOperation(op)).toBe(false);
  });
});

describe('isSafeReadOperation (read-only mode and MCP call_api)', () => {
  it.each(['CheckoutLicense', 'CheckInLicense', 'TestInvokeMethod', 'DetectStackDrift', 'CheckpointDurableExecution', 'QueryObjects', 'ScanProvisionedProducts',
    'ReceiveMessage', 'GenerateDataKey', 'PutItem', 'Getaway'])('denies %s', (op) => expect(isSafeReadOperation(op)).toBe(false));
  it.each(['ListTables', 'DescribeStacks', 'GetObject', 'HeadObject', 'BatchGetItem', 'ListObjectsV2', 'Query', 'Scan', 'FilterLogEvents'])('allows %s', (op) => expect(isSafeReadOperation(op)).toBe(true));
  it('allows operations with the @readonly trait', () => expect(isSafeReadOperation('StartQuery', true)).toBe(true));
});

describe('cliSnippet', () => {
  it('uses s3api and quotes JSON for the shell', () => {
    expect(cliSnippet({ serviceId: 's3', sdkId: 'S3', endpointPrefix: 's3', operation: 'ListObjectsV2', input: { Bucket: "it's" } }))
      .toBe(`aws s3api list-objects-v2 \\\n  --cli-input-json '{"Bucket":"it'\\''s"}'`);
  });
});
