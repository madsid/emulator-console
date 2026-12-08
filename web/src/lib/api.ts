import type {
  AppInfo, CallDetail, CallQuery, CallSummary, CatalogIndex, InstanceInfo, InstanceStats, InventorySnapshot, InvokeResult,
  ManualInstanceInput, ReadinessReport, ServiceModel, Settings, UsageReport,
} from '../../../src/shared/types';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string })?.error ?? `HTTP ${res.status}`);
  return data as T;
}

function qs(q: object): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '' && v !== 'all') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

const modelCache = new Map<string, Promise<ServiceModel>>();
let catalogPromise: Promise<CatalogIndex> | undefined;

export const api = {
  info: () => request<AppInfo>('GET', '/api/info'),
  settings: () => request<Settings>('GET', '/api/settings'),
  updateSettings: (patch: Partial<Settings>) => request<Settings>('PUT', '/api/settings', patch),
  instances: () => request<InstanceInfo[]>('GET', '/api/instances'),
  addInstance: (input: ManualInstanceInput) => request<InstanceInfo>('POST', '/api/instances', input),
  renameInstance: (id: string, label: string) => request<InstanceInfo>('PATCH', `/api/instances/${encodeURIComponent(id)}`, { label }),
  removeInstance: (id: string) => request<void>('DELETE', `/api/instances/${encodeURIComponent(id)}`),
  env: (id: string, shell: 'posix' | 'fish' | 'powershell') => request<{ script: string }>('GET', `/api/instances/${encodeURIComponent(id)}/env?shell=${shell}`),
  stats: (id: string) => request<InstanceStats>('GET', `/api/instances/${encodeURIComponent(id)}/stats`),
  inventory: (id: string) => request<InventorySnapshot | null>('GET', `/api/instances/${encodeURIComponent(id)}/inventory`),
  rescan: (id: string) => request<InventorySnapshot | null>('POST', `/api/instances/${encodeURIComponent(id)}/inventory/scan`, {}),
  catalog: () => (catalogPromise ??= request<CatalogIndex>('GET', '/api/catalog')),
  model: (service: string) => {
    let p = modelCache.get(service);
    if (!p) {
      p = request<ServiceModel>('GET', `/api/catalog/${encodeURIComponent(service)}`);
      p.catch(() => modelCache.delete(service));
      modelCache.set(service, p);
    }
    return p;
  },
  invoke: (id: string, service: string, operation: string, input: Record<string, unknown> = {}, record?: boolean) =>
    request<InvokeResult>('POST', `/api/instances/${encodeURIComponent(id)}/invoke`, { service, operation, input, record }),
  calls: (q: CallQuery) => request<{ calls: CallSummary[]; total: number }>('GET', `/api/calls${qs(q)}`),
  call: (id: number) => request<CallDetail>('GET', `/api/calls/${id}`),
  bugReport: (id: number) => request<string>('GET', `/api/calls/${id}/bug-report`),
  clearCalls: (instanceId?: string) => request<void>('DELETE', `/api/calls${qs({ instanceId })}`),
  exportUrl: (q: CallQuery, format: 'json' | 'csv') => `/api/export/calls${qs({ ...q, format, limit: 5000 })}`,
  readiness: (q: CallQuery) => request<ReadinessReport>('GET', `/api/readiness${qs(q)}`),
  usage: (q: CallQuery) => request<UsageReport>('GET', `/api/usage${qs(q)}`),
  pricing: () => request<Pricing>('GET', '/api/pricing'),
  objectUrl: (id: string, bucket: string, key: string) => `/api/instances/${encodeURIComponent(id)}/s3/object${qs({ bucket, key })}`,
};

export interface PricingRule {
  service: string;
  match: string;
  unit: string;
  pricePer: number;
  price: number;
  label: string;
  chunkBytes?: number;
  bytes?: 'request' | 'response';
  durationAssumption?: boolean;
  transitionsAssumption?: boolean;
  dataPlaneOnly?: boolean;
}

export interface Pricing {
  region: string;
  currency: string;
  asOf: string;
  disclaimer: string;
  rules: PricingRule[];
  defaults: { lambdaMemoryMb: number; lambdaDurationMs: number; sfnTransitionsPerExecution: number };
}

/** Invoke and throw on service errors — for views that treat errors as failures. */
export async function invokeOrThrow<T = Record<string, unknown>>(id: string, service: string, operation: string, input: Record<string, unknown> = {}, record = false): Promise<T> {
  const r = await api.invoke(id, service, operation, input, record);
  if (!r.ok) throw new ApiError(r.status, r.error ? `${r.error.code}: ${r.error.message}` : `HTTP ${r.status}`);
  return (r.output ?? {}) as T;
}

/** Follows NextToken-style pagination for list views. */
export async function invokeAll<T>(id: string, service: string, operation: string, input: Record<string, unknown>, itemsKey: string,
  tokenIn = 'NextToken', tokenOut = tokenIn, maxPages = 20): Promise<T[]> {
  const out: T[] = [];
  let params = { ...input };
  for (let i = 0; i < maxPages; i++) {
    const page = await invokeOrThrow<Record<string, unknown>>(id, service, operation, params);
    const items = page[itemsKey];
    if (Array.isArray(items)) out.push(...(items as T[]));
    const token = page[tokenOut];
    if (!token) break;
    params = { ...params, [tokenIn]: token };
  }
  return out;
}
