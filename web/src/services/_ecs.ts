import type { StatusIndicatorProps } from '@cloudscape-design/components/status-indicator';

export interface KeyValue { name: string; value?: string }

export interface Cluster {
  clusterArn: string;
  clusterName: string;
  status?: string;
  registeredContainerInstancesCount?: number;
  runningTasksCount?: number;
  pendingTasksCount?: number;
  activeServicesCount?: number;
  statistics?: KeyValue[];
  settings?: KeyValue[];
  capacityProviders?: string[];
  defaultCapacityProviderStrategy?: Array<{ capacityProvider: string; weight?: number; base?: number }>;
  tags?: Array<{ key: string; value?: string }>;
  attachmentsStatus?: string;
}

export interface PortMapping { containerPort?: number; hostPort?: number; protocol?: string; name?: string; appProtocol?: string }

export interface ContainerDefinition {
  name: string;
  image: string;
  cpu?: number;
  memory?: number;
  memoryReservation?: number;
  essential?: boolean;
  portMappings?: PortMapping[];
  environment?: KeyValue[];
  command?: string[];
  entryPoint?: string[];
  [key: string]: unknown;
}

export interface TaskDefinition {
  taskDefinitionArn: string;
  family: string;
  revision: number;
  status?: string;
  containerDefinitions: ContainerDefinition[];
  cpu?: string;
  memory?: string;
  networkMode?: string;
  requiresCompatibilities?: string[];
  compatibilities?: string[];
  taskRoleArn?: string;
  executionRoleArn?: string;
  runtimePlatform?: { cpuArchitecture?: string; operatingSystemFamily?: string };
  registeredAt?: string;
  deregisteredAt?: string;
  [key: string]: unknown;
}

export interface Deployment {
  id: string;
  status?: string;
  taskDefinition?: string;
  desiredCount?: number;
  pendingCount?: number;
  runningCount?: number;
  failedTasks?: number;
  createdAt?: string;
  updatedAt?: string;
  rolloutState?: string;
  rolloutStateReason?: string;
  launchType?: string;
}

export interface Service {
  serviceArn: string;
  serviceName: string;
  clusterArn?: string;
  status?: string;
  desiredCount?: number;
  runningCount?: number;
  pendingCount?: number;
  launchType?: string;
  capacityProviderStrategy?: Array<{ capacityProvider: string; weight?: number; base?: number }>;
  taskDefinition?: string;
  deployments?: Deployment[];
  events?: Array<{ id: string; createdAt?: string; message?: string }>;
  createdAt?: string;
  schedulingStrategy?: string;
  networkConfiguration?: { awsvpcConfiguration?: { subnets?: string[]; securityGroups?: string[]; assignPublicIp?: string } };
  deploymentConfiguration?: { maximumPercent?: number; minimumHealthyPercent?: number; deploymentCircuitBreaker?: { enable?: boolean; rollback?: boolean } };
  platformVersion?: string;
}

export interface Container {
  containerArn?: string;
  name: string;
  image?: string;
  lastStatus?: string;
  exitCode?: number;
  reason?: string;
  healthStatus?: string;
  runtimeId?: string;
  networkBindings?: Array<{ bindIP?: string; containerPort?: number; hostPort?: number; protocol?: string }>;
  networkInterfaces?: Array<{ privateIpv4Address?: string }>;
  cpu?: string;
  memory?: string;
}

export interface Task {
  taskArn: string;
  clusterArn?: string;
  taskDefinitionArn?: string;
  lastStatus?: string;
  desiredStatus?: string;
  launchType?: string;
  cpu?: string;
  memory?: string;
  createdAt?: string;
  startedAt?: string;
  stoppingAt?: string;
  stoppedAt?: string;
  stoppedReason?: string;
  stopCode?: string;
  group?: string;
  startedBy?: string;
  availabilityZone?: string;
  healthStatus?: string;
  platformVersion?: string;
  containers?: Container[];
  attachments?: Array<{ type?: string; status?: string; details?: KeyValue[] }>;
  connectivity?: string;
}

export function lastPart(arn: string | undefined): string {
  if (!arn) return '';
  return arn.split('/').pop() ?? arn;
}

/** "family:revision" from a task definition ARN. */
export function tdName(arn: string | undefined): string {
  return lastPart(arn);
}

export function taskId(arn: string): string {
  return lastPart(arn);
}

export function statusType(s?: string): StatusIndicatorProps.Type {
  switch (s) {
    case 'ACTIVE': case 'RUNNING': case 'COMPLETED': case 'PRIMARY': case 'HEALTHY': case 'SUCCESSFUL': return 'success';
    case 'PROVISIONING': case 'PENDING': case 'ACTIVATING': case 'IN_PROGRESS': case 'UPDATING': case 'DRAINING': case 'DEACTIVATING': case 'STOPPING': case 'DEPROVISIONING': return 'in-progress';
    case 'STOPPED': case 'INACTIVE': case 'DELETE_IN_PROGRESS': return 'stopped';
    case 'FAILED': case 'UNHEALTHY': return 'error';
    default: return 'info';
  }
}

export function statusLabel(s?: string): string {
  if (!s) return 'Unknown';
  const t = s.replace(/_/g, ' ').toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function taskSettling(t: Task): boolean {
  return t.lastStatus !== t.desiredStatus && t.lastStatus !== 'STOPPED';
}

/** Fargate task sizes: CPU units to the memory values (MiB) AWS accepts. */
export const FARGATE_SIZES: Array<{ cpu: string; label: string; memory: number[] }> = [
  { cpu: '256', label: '.25 vCPU', memory: [512, 1024, 2048] },
  { cpu: '512', label: '.5 vCPU', memory: [1024, 2048, 3072, 4096] },
  { cpu: '1024', label: '1 vCPU', memory: range(2, 8, 1) },
  { cpu: '2048', label: '2 vCPU', memory: range(4, 16, 1) },
  { cpu: '4096', label: '4 vCPU', memory: range(8, 30, 1) },
  { cpu: '8192', label: '8 vCPU', memory: range(16, 60, 4) },
  { cpu: '16384', label: '16 vCPU', memory: range(32, 120, 8) },
];

function range(fromGb: number, toGb: number, stepGb: number): number[] {
  const out: number[] = [];
  for (let g = fromGb; g <= toGb; g += stepGb) out.push(g * 1024);
  return out;
}

export function memLabel(mib: number): string {
  return mib < 1024 ? `${mib} MiB` : `${mib / 1024} GB`;
}

/** Fields DescribeTaskDefinition returns that RegisterTaskDefinition rejects. */
export const READ_ONLY_TD_FIELDS = ['taskDefinitionArn', 'revision', 'status', 'requiresAttributes', 'compatibilities', 'registeredAt', 'registeredBy', 'deregisteredAt', 'deleteRequestedAt'];

export function toRegisterInput(td: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(td)) if (!READ_ONLY_TD_FIELDS.includes(k) && v !== undefined) out[k] = v;
  return out;
}

export const FAMILY_PATTERN = /^[a-zA-Z0-9_-]{1,255}$/;
export const NAME_HELP = 'Up to 255 letters, numbers, hyphens and underscores.';
