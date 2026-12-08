// Operation helpers shared by the server and UI: read/write classification and
// equivalent AWS CLI / SDK snippets.

// Verbs that read state. The verb must be the whole name or be followed by the
// next word (Get|Item, Scan|<end>), so CheckoutLicense or Detection* never match.
// Prefixes such as Test*, Detect*, Check* are left out on purpose: TestInvokeMethod,
// DetectStackDrift and CheckInLicense have side effects.
const READ_PREFIX = /^(Get|List|Describe|Head|Query|Scan|BatchGet|Search|Lookup|Select|Validate|Estimate|Preview|Simulate|Discover|Download|Retrieve|View|Filter|Count|Explain|Read)(?:[A-Z0-9]|$)/;
const STRICT_READ_PREFIX = /^(Get|List|Describe|Head|BatchGet)(?:[A-Z0-9]|$)/;
// Exact names of common reads whose models lack @readonly (DynamoDB Query/Scan, CloudWatch Logs search).
const KNOWN_READS = new Set(['Query', 'Scan', 'FilterLogEvents']);

/** Best-effort read/write label for an operation (UI badges, inventory refresh hints). */
export function isReadOnlyOperation(name: string, readonlyTrait?: boolean): boolean {
  if (readonlyTrait) return true;
  return READ_PREFIX.test(name);
}

/**
 * The check that gates calls: read-only console mode and MCP call_api without
 * --allow-writes. Only the Smithy @readonly trait or an unambiguous read verb
 * (Get, List, Describe, Head, BatchGet), or a few known reads such as
 * DynamoDB Query and Scan, passes.
 */
export function isSafeReadOperation(name: string, readonlyTrait?: boolean): boolean {
  if (readonlyTrait) return true;
  return STRICT_READ_PREFIX.test(name) || KNOWN_READS.has(name);
}

/** Mirrors botocore's xform_name: ListObjectsV2 -> list-objects-v2, DescribeDBInstances -> describe-db-instances. */
export function kebabOperation(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-zA-Z])(\d+)/g, (_m, a: string, d: string) => `${a}${d}`)
    .toLowerCase()
    .replace(/-v-(\d)/g, '-v$1');
}

export function snakeOperation(name: string): string {
  return kebabOperation(name).replace(/-/g, '_');
}

const CLI_OVERRIDES: Record<string, string> = {
  s3: 's3api', cloudwatch: 'cloudwatch', sfn: 'stepfunctions', 'elastic-load-balancing-v2': 'elbv2', 'elastic-load-balancing': 'elb',
  sesv2: 'sesv2', ses: 'ses', opensearch: 'opensearch', 'elasticsearch-service': 'es', 'dynamodb-streams': 'dynamodbstreams',
  'cognito-identity-provider': 'cognito-idp', 'route-53': 'route53', 'route-53-domains': 'route53domains', 'iot-data-plane': 'iot-data',
  'lex-runtime-v2': 'lexv2-runtime', 'lex-models-v2': 'lexv2-models', 'application-auto-scaling': 'application-autoscaling',
  'auto-scaling': 'autoscaling', 'cloudwatch-events': 'events', 'eventbridge': 'events', 'cloudwatch-logs': 'logs',
  'api-gateway': 'apigateway', 'kinesis-video': 'kinesisvideo', 'secrets-manager': 'secretsmanager', 'lambda': 'lambda',
  'ecr-public': 'ecr-public', 'resource-groups-tagging-api': 'resourcegroupstaggingapi', 'service-quotas': 'service-quotas',
};

export function cliServiceName(serviceId: string, endpointPrefix?: string): string {
  return CLI_OVERRIDES[serviceId] ?? endpointPrefix ?? serviceId;
}

export function boto3ServiceName(serviceId: string, endpointPrefix?: string): string {
  const cli = cliServiceName(serviceId, endpointPrefix);
  return cli === 's3api' ? 's3' : cli;
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export interface SnippetContext {
  serviceId: string;
  sdkId: string;
  endpointPrefix?: string;
  operation: string;
  input: Record<string, unknown>;
}

export function cliSnippet(c: SnippetContext): string {
  const base = `aws ${cliServiceName(c.serviceId, c.endpointPrefix)} ${kebabOperation(c.operation)}`;
  if (!c.input || Object.keys(c.input).length === 0) return base;
  return `${base} \\\n  --cli-input-json ${shellQuote(JSON.stringify(c.input))}`;
}

export function pythonSnippet(c: SnippetContext): string {
  const args = JSON.stringify(c.input ?? {}, null, 4)
    .replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False').replace(/\bnull\b/g, 'None');
  return `import boto3\n\nclient = boto3.client("${boto3ServiceName(c.serviceId, c.endpointPrefix)}")\nresponse = client.${snakeOperation(c.operation)}(**${args})\nprint(response)`;
}

export function jsSnippet(c: SnippetContext): string {
  const pkg = `@aws-sdk/client-${c.sdkId.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const client = `${c.sdkId.replace(/[^A-Za-z0-9]/g, '')}Client`;
  const command = `${c.operation}Command`;
  return `import { ${client}, ${command} } from "${pkg}";\n\nconst client = new ${client}({});\nconst response = await client.send(new ${command}(${JSON.stringify(c.input ?? {}, null, 2)}));\nconsole.log(response);`;
}
