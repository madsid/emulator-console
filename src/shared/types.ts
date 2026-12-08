// Types shared by the Emulator Console server and web UI. Keep this file dependency-free.

export type InstanceStatus = 'running' | 'starting' | 'unreachable' | 'stopped';
export type InstanceSource = 'discovered' | 'manual';

export interface InstanceInfo {
  id: string;
  /** User label, e.g. "agent-A" or "PR-123". Defaults to "port <n>". */
  label: string;
  source: InstanceSource;
  endpoint: string;
  region: string;
  status: InstanceStatus;
  /** Increments every time the emulator restarts (new keys / certificate). */
  epoch: number;
  /** When the current epoch began (first seen with these keys). */
  epochStartedAt: string;
  lastSeenAt?: string;
  authMode: 'sigv4' | 'none';
  /** Local recording proxy endpoint for this instance; point AWS_ENDPOINT_URL here. */
  proxyEndpoint?: string;
  proxyError?: string;
  /** Directory holding config/credentials/ca.pem for discovered instances. */
  homeDir?: string;
  emulatorPort?: number;
  restartCount: number;
}

export interface ManualInstanceInput {
  label: string;
  endpoint: string;
  region?: string;
  auth: 'static' | 'none';
  accessKeyId?: string;
  secretAccessKey?: string;
  caFile?: string;
  insecureSkipVerify?: boolean;
}

export interface Settings {
  readOnly: boolean;
  /** Maximum calls kept in the trace store; oldest are pruned. */
  retention: number;
  /** Bodies larger than this are truncated in the trace store (bytes). */
  maxBodyBytes: number;
  recordConsoleCalls: boolean;
  proxyPortOffset: number;
  labels: Record<string, string>;
}

export interface CallSummary {
  id: number;
  ts: string;
  instanceId: string;
  epoch: number;
  source: 'proxy' | 'console';
  service: string | null;
  operation: string | null;
  method: string;
  path: string;
  status: number;
  errorCode: string | null;
  errorMessage: string | null;
  durationMs: number;
  reqBytes: number;
  resBytes: number;
  userAgent: string | null;
  client: string | null;
}

export interface CallDetail extends CallSummary {
  query: string;
  reqHeaders: Record<string, string>;
  resHeaders: Record<string, string>;
  reqBody: string | null;
  resBody: string | null;
  reqBodyEncoding: 'utf8' | 'base64' | 'none';
  resBodyEncoding: 'utf8' | 'base64' | 'none';
  reqTruncated: boolean;
  resTruncated: boolean;
}

export interface CallQuery {
  instanceId?: string;
  service?: string;
  operation?: string;
  status?: 'all' | 'ok' | 'error' | '4xx' | '5xx' | '501';
  source?: 'all' | 'proxy' | 'console';
  q?: string;
  since?: string;
  beforeId?: number;
  limit?: number;
  epoch?: number;
}

export interface CatalogServiceSummary {
  id: string;
  sdkId: string;
  title: string;
  shapeId: string;
  protocol: string;
  protocols: string[];
  signingName: string;
  endpointPrefix: string;
  targetPrefix: string;
  version: string;
  opCount: number;
  stubCount: number;
  gapCount: number;
  fidelity?: { wirePass: number; wireFail: number; behavioralPass: number; behavioralFail: number };
}

export interface CatalogIndex {
  schemaVersion: number;
  generatedAt: string;
  emulatorCommit?: string;
  emulatorVersion?: string;
  scores?: { commit?: string; scoredAt?: string };
  services: CatalogServiceSummary[];
}

export interface ShapeMemberRef {
  target: string;
  traits?: Record<string, unknown>;
  doc?: string;
}

export interface Shape {
  type: string;
  traits?: Record<string, any>;
  doc?: string;
  members?: Record<string, ShapeMemberRef>;
  member?: ShapeMemberRef;
  key?: ShapeMemberRef;
  value?: ShapeMemberRef;
}

export interface KnownGap { title: string; file: string; severity?: string; kind: string }

export interface OperationModel {
  input?: string;
  output?: string;
  errors?: string[];
  http?: { method: string; uri: string; code?: number };
  readonly?: boolean;
  idempotent?: boolean;
  paginated?: { inputToken?: string; outputToken?: string; items?: string; pageSize?: string };
  deprecated?: boolean;
  hostPrefix?: string;
  unsignedPayload?: boolean;
  doc?: string;
  stub?: boolean;
  fidelity?: { pass: number; fail: number };
  gaps?: KnownGap[];
}

export interface ServiceModel {
  id: string;
  sdkId: string;
  shapeId: string;
  title: string;
  version: string;
  protocol: string;
  protocols: string[];
  signingName: string;
  endpointPrefix: string;
  arnNamespace?: string;
  cfnName?: string;
  targetPrefix: string;
  xmlNamespace?: string;
  operations: Record<string, OperationModel>;
  shapes: Record<string, Shape>;
}

export interface InvokeRequest {
  service: string;
  operation: string;
  input?: Record<string, unknown>;
  /** Record this call in the request log (default: settings.recordConsoleCalls). */
  record?: boolean;
}

export interface InvokeResult {
  ok: boolean;
  status: number;
  durationMs: number;
  output?: unknown;
  error?: { code: string; message: string; type?: string };
  /** Raw response body for debugging (truncated). */
  raw?: string;
  requestId?: string;
  callId?: number;
}

export interface InventoryItem {
  service: string;
  operation: string;
  count: number;
  /** Items present in a fresh emulator (managed policies, default VPC, ...). */
  builtIn: number;
  error?: string;
}

export interface InventorySnapshot {
  instanceId: string;
  epoch: number;
  scannedAt: string;
  durationMs: number;
  services: Array<{ service: string; total: number; items: InventoryItem[] }>;
}

export interface ReadinessRow {
  service: string;
  operation: string;
  calls: number;
  errors: number;
  notImplemented: number;
  lastStatus: number;
  lastErrorCode: string | null;
  verdict: 'supported' | 'partial' | 'not-implemented' | 'unknown';
  stub: boolean;
  fidelity?: { pass: number; fail: number };
  gaps: KnownGap[];
  inCatalog: boolean;
}

export interface ReadinessReport {
  instanceId?: string;
  since?: string;
  totals: { operations: number; supported: number; partial: number; notImplemented: number; unknown: number; calls: number };
  rows: ReadinessRow[];
}

export interface UsageRow {
  service: string;
  operation: string;
  calls: number;
  errors: number;
  reqBytes: number;
  resBytes: number;
  avgMs: number;
  p95Ms: number;
}

export interface UsageReport {
  instanceId?: string;
  since?: string;
  windowStart?: string;
  windowEnd?: string;
  rows: UsageRow[];
}

export interface StatsBucket { t: string; calls: number; errors: number }

export interface InstanceStats {
  instanceId: string;
  calls: number;
  errors: number;
  notImplemented: number;
  lastCallAt?: string;
  perMinute: StatsBucket[];
  topOperations: Array<{ service: string; operation: string; calls: number }>;
}

export type LiveEvent =
  | { type: 'call'; call: CallSummary }
  | { type: 'instances'; instances: InstanceInfo[] }
  | { type: 'instance-restarted'; instanceId: string; epoch: number }
  | { type: 'inventory'; snapshot: InventorySnapshot }
  | { type: 'calls-cleared' }
  | { type: 'settings'; settings: Settings };

export interface AppInfo {
  version: string;
  catalog: { emulatorVersion?: string; generatedAt: string; services: number; operations: number };
  dataDir: string;
  emulatorHome: string;
  uiUrl: string;
}
