import fs from 'node:fs';
import path from 'node:path';
import type { InventoryItem, InventorySnapshot, OperationModel, ServiceModel } from '../shared/types.js';
import type { Catalog } from './catalog.js';
import { callOperation, type Target } from './aws/client.js';
import { members, resolve } from './aws/shapes.js';

/** Services scanned on every quick scan, in addition to any service the instance has been called with. */
export const QUICK_SCAN_SERVICES = [
  's3', 'dynamodb', 'sqs', 'sns', 'lambda', 'iam', 'ec2', 'ecs', 'ecr', 'eks', 'kms', 'secrets-manager', 'ssm', 'cloudwatch',
  'cloudwatch-logs', 'sfn', 'eventbridge', 'kinesis', 'firehose', 'api-gateway', 'apigatewayv2', 'cognito-identity-provider',
  'cloudformation', 'rds', 'elasticache', 'route-53', 'acm', 'appsync', 'glue', 'athena', 'sesv2', 'batch', 'codebuild',
  'elastic-load-balancing-v2', 'auto-scaling', 'efs', 'backup', 'scheduler', 'opensearch', 'cloudfront',
];

/** Hand-picked list operations (and inputs) where the generic choice is noisy or incomplete. */
const OVERRIDES: Record<string, Array<{ op: string; input?: Record<string, unknown> }>> = {
  ec2: ['DescribeInstances', 'DescribeVpcs', 'DescribeSubnets', 'DescribeSecurityGroups', 'DescribeVolumes', 'DescribeKeyPairs',
    'DescribeInternetGateways', 'DescribeRouteTables', 'DescribeNatGateways', 'DescribeNetworkInterfaces', 'DescribeLaunchTemplates',
    'DescribeAddresses'].map((op): { op: string; input?: Record<string, unknown> } => ({ op })).concat([{ op: 'DescribeImages', input: { Owners: ['self'] } }, { op: 'DescribeSnapshots', input: { OwnerIds: ['self'] } }]),
  iam: [{ op: 'ListUsers' }, { op: 'ListRoles' }, { op: 'ListGroups' }, { op: 'ListPolicies', input: { Scope: 'Local' } }, { op: 'ListInstanceProfiles' }, { op: 'ListOpenIDConnectProviders' }],
  s3: [{ op: 'ListBuckets' }],
  dynamodb: [{ op: 'ListTables' }, { op: 'ListBackups' }, { op: 'ListGlobalTables' }],
  sqs: [{ op: 'ListQueues' }],
  sns: [{ op: 'ListTopics' }, { op: 'ListSubscriptions' }],
  lambda: [{ op: 'ListFunctions' }, { op: 'ListLayers' }, { op: 'ListEventSourceMappings' }],
  kms: [{ op: 'ListKeys' }, { op: 'ListAliases' }],
  cloudwatch: [{ op: 'DescribeAlarms' }, { op: 'ListDashboards' }],
  'cloudwatch-logs': [{ op: 'DescribeLogGroups' }],
  ssm: [{ op: 'DescribeParameters' }, { op: 'ListDocuments', input: { Filters: [{ Key: 'Owner', Values: ['Self'] }] } }],
  cloudformation: [{ op: 'ListStacks', input: { StackStatusFilter: ['CREATE_IN_PROGRESS', 'CREATE_COMPLETE', 'ROLLBACK_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE', 'CREATE_FAILED', 'ROLLBACK_FAILED', 'DELETE_FAILED', 'UPDATE_IN_PROGRESS', 'IMPORT_COMPLETE'] } }],
  rds: [{ op: 'DescribeDBInstances' }, { op: 'DescribeDBClusters' }, { op: 'DescribeDBSnapshots', input: { SnapshotType: 'manual' } }],
};

const NOISE = /^(List|Describe)(Tags|TagsFor\w*|Regions|AvailabilityZones|AccountAttributes|AccountLimits|\w*Types|\w*Quotas?|\w*Limits|\w*Offerings|\w*Versions|EngineDefault\w*|\w*Options|ServiceUpdates|PendingMaintenanceActions|Events|EventCategories|EventSubscriptions|Certificates|SourceRegions|\w*Prefixes|\w*ManagedPrefixLists|PrefixLists|\w*Capabilities|\w*Recommendations|SupportedLanguages|Locales|BuiltIn\w*|Endpoints|\w*Metrics|\w*Catalog\w*)$/;

/** List operations that return another service's resources (would double count). */
const CROSS_SERVICE = new Set(['amplifybackend.ListS3Buckets']);

export interface ScanPlanEntry { service: string; operation: string; input: Record<string, unknown>; itemsMember: string; tokenIn?: string; tokenOut?: string }

function itemsMemberOf(model: ServiceModel, op: OperationModel): string | undefined {
  if (op.paginated?.items && !op.paginated.items.includes('.')) return op.paginated.items;
  const out = resolve(model, op.output);
  for (const [name, m] of members(out)) {
    if (m.traits?.httpHeader !== undefined) continue;
    const t = resolve(model, m.target).type;
    if (t === 'list' || t === 'set') return name;
  }
  return undefined;
}

function hasRequiredInput(model: ServiceModel, op: OperationModel): boolean {
  return members(resolve(model, op.input)).some(([, m]) => m.traits?.required !== undefined && m.traits?.default === undefined && m.traits?.idempotencyToken === undefined);
}

/** Which list calls describe a service's top-level resources. */
export function scanPlan(model: ServiceModel, maxOps = 8): ScanPlanEntry[] {
  const plan: ScanPlanEntry[] = [];
  const add = (operation: string, input: Record<string, unknown> = {}) => {
    const op = model.operations[operation];
    if (!op || op.stub || CROSS_SERVICE.has(`${model.id}.${operation}`)) return;
    const itemsMember = itemsMemberOf(model, op);
    if (!itemsMember) return;
    plan.push({ service: model.id, operation, input, itemsMember, tokenIn: op.paginated?.inputToken, tokenOut: op.paginated?.outputToken });
  };
  const override = OVERRIDES[model.id];
  if (override) {
    for (const o of override) add(o.op, o.input);
    return plan;
  }
  const candidates = Object.entries(model.operations)
    .filter(([name, op]) => /^(List|Describe)[A-Z]/.test(name) && !op.deprecated && !op.stub && !NOISE.test(name) && !hasRequiredInput(model, op))
    .sort(([a], [b]) => (a.startsWith('List') === b.startsWith('List') ? a.length - b.length : a.startsWith('List') ? -1 : 1));
  for (const [name] of candidates) {
    if (plan.length >= maxOps) break;
    add(name);
  }
  return plan;
}

/** A stable identity for a listed item, used to tell built-in resources from created ones. */
export function itemIdentity(item: unknown): string {
  if (item === null || typeof item !== 'object') return String(item);
  const rec = item as Record<string, unknown>;
  const keys = Object.keys(rec);
  const pick = keys.find((k) => /(Arn|ARN)$/.test(k) && typeof rec[k] === 'string')
    ?? keys.find((k) => /(Id|ID)$/.test(k) && typeof rec[k] === 'string')
    ?? keys.find((k) => /Name$/.test(k) && typeof rec[k] === 'string')
    ?? keys.find((k) => /(Url|URL)$/.test(k) && typeof rec[k] === 'string');
  if (pick) return `${pick}=${rec[pick] as string}`;
  return JSON.stringify(rec, keys.sort());
}

export interface Baseline {
  generatedWith?: string;
  /** service -> operation -> built-in item identities in a fresh emulator. */
  items: Record<string, Record<string, string[]>>;
  /** Built-in items whose ids differ per run: counted, not matched. */
  unstableCounts?: Record<string, Record<string, number>>;
  /** "service.Operation" list calls that fail without parameters on a fresh emulator. */
  skip?: string[];
}

export function loadBaseline(catalogDir: string): Baseline {
  try {
    return JSON.parse(fs.readFileSync(path.join(catalogDir, 'baseline.json'), 'utf8'));
  } catch {
    return { items: {}, unstableCounts: {}, skip: [] };
  }
}

export async function listAll(target: Target, model: ServiceModel, entry: ScanPlanEntry, maxPages = 20): Promise<{ items: unknown[]; error?: string }> {
  const items: unknown[] = [];
  let input = { ...entry.input };
  for (let page = 0; page < maxPages; page++) {
    const r = await callOperation(target, model, entry.operation, input, { timeoutMs: 10_000 });
    if (!r.ok) return { items, error: `${r.error?.code ?? r.status}${r.error?.message ? `: ${r.error.message}` : ''}` };
    const out = (r.output ?? {}) as Record<string, unknown>;
    const list = out[entry.itemsMember];
    if (Array.isArray(list)) items.push(...list);
    const token = entry.tokenOut ? out[entry.tokenOut] : undefined;
    if (!token || !entry.tokenIn) break;
    input = { ...input, [entry.tokenIn]: token };
  }
  return { items };
}

async function pool<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

export async function scanServices(catalog: Catalog, baseline: Baseline, target: Target, services: string[], concurrency = 12): Promise<InventorySnapshot['services']> {
  const jobs: Array<{ model: ServiceModel; entry: ScanPlanEntry }> = [];
  const skip = new Set(baseline.skip ?? []);
  for (const id of services) {
    const model = catalog.model(id);
    if (!model) continue;
    for (const entry of scanPlan(model)) if (!skip.has(`${id}.${entry.operation}`)) jobs.push({ model, entry });
  }
  const results = await pool(jobs, concurrency, async ({ model, entry }): Promise<InventoryItem> => {
    const { items, error } = await listAll(target, model, entry);
    const known = new Set(baseline.items[model.id]?.[entry.operation] ?? []);
    const matched = items.filter((i) => known.has(itemIdentity(i))).length;
    const builtIn = Math.min(items.length, matched + (baseline.unstableCounts?.[model.id]?.[entry.operation] ?? 0));
    return { service: model.id, operation: entry.operation, count: items.length, builtIn, error };
  });
  const byService = new Map<string, InventoryItem[]>();
  for (const r of results) {
    const list = byService.get(r.service) ?? [];
    list.push(r);
    byService.set(r.service, list);
  }
  return [...byService.entries()].map(([service, items]) => ({ service, items, total: items.reduce((a, i) => a + i.count - i.builtIn, 0) }))
    .sort((a, b) => b.total - a.total || a.service.localeCompare(b.service));
}
