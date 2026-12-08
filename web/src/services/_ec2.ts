// Types and pure helpers for the EC2 view.
import type { StatusIndicatorProps } from '@cloudscape-design/components/status-indicator';
import type { ServiceModel } from '../../../src/shared/types';

export interface Tag { Key: string; Value: string }
export interface Tagged { Tags?: Tag[] }

export interface GroupIdentifier { GroupId: string; GroupName?: string }
export interface InstanceState { Code?: number; Name: InstanceStateName }
export type InstanceStateName = 'pending' | 'running' | 'shutting-down' | 'terminated' | 'stopping' | 'stopped';

export interface NetworkInterface {
  NetworkInterfaceId: string;
  SubnetId?: string;
  VpcId?: string;
  PrivateIpAddress?: string;
  PrivateDnsName?: string;
  MacAddress?: string;
  Status?: string;
  Description?: string;
  Association?: { PublicIp?: string; PublicDnsName?: string; IpOwnerId?: string };
  Attachment?: { DeviceIndex?: number; Status?: string; DeleteOnTermination?: boolean; AttachTime?: string };
  Groups?: GroupIdentifier[];
}

export interface Instance extends Tagged {
  InstanceId: string;
  ImageId?: string;
  InstanceType?: string;
  KeyName?: string;
  LaunchTime?: string;
  State: InstanceState;
  StateTransitionReason?: string;
  Placement?: { AvailabilityZone?: string; Tenancy?: string };
  PrivateIpAddress?: string;
  PrivateDnsName?: string;
  PublicIpAddress?: string;
  PublicDnsName?: string;
  SubnetId?: string;
  VpcId?: string;
  Architecture?: string;
  PlatformDetails?: string;
  RootDeviceName?: string;
  RootDeviceType?: string;
  VirtualizationType?: string;
  Hypervisor?: string;
  Monitoring?: { State?: string };
  SecurityGroups?: GroupIdentifier[];
  NetworkInterfaces?: NetworkInterface[];
  BlockDeviceMappings?: Array<{ DeviceName: string; Ebs?: { VolumeId?: string; Status?: string; AttachTime?: string; DeleteOnTermination?: boolean } }>;
  IamInstanceProfile?: { Arn?: string };
  CpuOptions?: { CoreCount?: number; ThreadsPerCore?: number };
  MetadataOptions?: { HttpTokens?: string; HttpEndpoint?: string };
  EbsOptimized?: boolean;
  SourceDestCheck?: boolean;
  BootMode?: string;
}
export interface Reservation { ReservationId: string; Instances?: Instance[] }

export interface Vpc extends Tagged {
  VpcId: string;
  CidrBlock?: string;
  State?: string;
  IsDefault?: boolean;
  InstanceTenancy?: string;
  DhcpOptionsId?: string;
  OwnerId?: string;
  CidrBlockAssociationSet?: Array<{ CidrBlock: string; CidrBlockState?: { State?: string } }>;
  Ipv6CidrBlockAssociationSet?: Array<{ Ipv6CidrBlock?: string }>;
}

export interface Subnet extends Tagged {
  SubnetId: string;
  VpcId: string;
  CidrBlock?: string;
  State?: string;
  AvailabilityZone?: string;
  AvailabilityZoneId?: string;
  AvailableIpAddressCount?: number;
  DefaultForAz?: boolean;
  MapPublicIpOnLaunch?: boolean;
  SubnetArn?: string;
  OwnerId?: string;
}

export interface SecurityGroup extends Tagged {
  GroupId: string;
  GroupName: string;
  Description?: string;
  VpcId?: string;
  OwnerId?: string;
  SecurityGroupArn?: string;
  IpPermissions?: unknown[];
  IpPermissionsEgress?: unknown[];
}

export interface SgRule extends Tagged {
  SecurityGroupRuleId: string;
  GroupId: string;
  IsEgress: boolean;
  IpProtocol: string;
  FromPort?: number;
  ToPort?: number;
  CidrIpv4?: string;
  CidrIpv6?: string;
  PrefixListId?: string;
  ReferencedGroupInfo?: { GroupId?: string; UserId?: string };
  Description?: string;
}

export interface KeyPair extends Tagged {
  KeyPairId?: string;
  KeyName: string;
  KeyType?: string;
  KeyFingerprint?: string;
  CreateTime?: string;
}

export interface Volume extends Tagged {
  VolumeId: string;
  Size?: number;
  VolumeType?: string;
  Iops?: number;
  Throughput?: number;
  SnapshotId?: string;
  AvailabilityZone?: string;
  State?: string;
  CreateTime?: string;
  Encrypted?: boolean;
  MultiAttachEnabled?: boolean;
  Attachments?: Array<{ InstanceId?: string; Device?: string; State?: string; DeleteOnTermination?: boolean }>;
}

export interface Image extends Tagged {
  ImageId: string;
  Name?: string;
  Description?: string;
  OwnerId?: string;
  ImageOwnerAlias?: string;
  Public?: boolean;
  State?: string;
  CreationDate?: string;
  Architecture?: string;
  RootDeviceName?: string;
  RootDeviceType?: string;
  VirtualizationType?: string;
  PlatformDetails?: string;
  ImageLocation?: string;
  FreeTierEligible?: boolean;
  BlockDeviceMappings?: Array<{ DeviceName?: string; Ebs?: { VolumeSize?: number; VolumeType?: string; SnapshotId?: string } }>;
}

export interface Address extends Tagged {
  AllocationId?: string;
  PublicIp?: string;
  AssociationId?: string;
  InstanceId?: string;
  NetworkInterfaceId?: string;
  PrivateIpAddress?: string;
  Domain?: string;
  NetworkBorderGroup?: string;
  PublicIpv4Pool?: string;
}

export interface InternetGateway extends Tagged {
  InternetGatewayId: string;
  OwnerId?: string;
  Attachments?: Array<{ VpcId: string; State?: string }>;
}

export interface Route {
  DestinationCidrBlock?: string;
  DestinationIpv6CidrBlock?: string;
  DestinationPrefixListId?: string;
  GatewayId?: string;
  InstanceId?: string;
  NatGatewayId?: string;
  NetworkInterfaceId?: string;
  VpcPeeringConnectionId?: string;
  TransitGatewayId?: string;
  State?: string;
  Origin?: string;
}
export interface RouteTableAssociation { RouteTableAssociationId?: string; SubnetId?: string; GatewayId?: string; Main?: boolean; AssociationState?: { State?: string } }
export interface RouteTable extends Tagged {
  RouteTableId: string;
  VpcId?: string;
  OwnerId?: string;
  Routes?: Route[];
  Associations?: RouteTableAssociation[];
}

export interface InstanceTypeInfo {
  InstanceType: string;
  VCpuInfo?: { DefaultVCpus?: number };
  MemoryInfo?: { SizeInMiB?: number };
  ProcessorInfo?: { SupportedArchitectures?: string[] };
  FreeTierEligible?: boolean;
  CurrentGeneration?: boolean;
}

export interface AvailabilityZone { ZoneName: string; ZoneId?: string; State?: string; RegionName?: string }

export interface InstanceStatusInfo {
  InstanceId: string;
  InstanceStatus?: { Status?: string; Details?: Array<{ Name?: string; Status?: string }> };
  SystemStatus?: { Status?: string; Details?: Array<{ Name?: string; Status?: string }> };
}

// ---------- Tags ----------

export function tagValue(tags: Tag[] | undefined, key: string): string | undefined {
  return tags?.find((t) => t.Key === key)?.Value;
}

export function nameOf(r: Tagged): string | undefined {
  return tagValue(r.Tags, 'Name') || undefined;
}

/** Diffs two tag lists into the CreateTags/DeleteTags inputs needed to go from `before` to `after`. */
export function diffTags(before: Tag[], after: Tag[]): { create: Tag[]; remove: Array<{ Key: string }> } {
  const prev = new Map(before.map((t) => [t.Key, t.Value]));
  const next = new Map(after.map((t) => [t.Key, t.Value]));
  const create = after.filter((t) => prev.get(t.Key) !== t.Value);
  const remove = before.filter((t) => !next.has(t.Key)).map((t) => ({ Key: t.Key }));
  return { create, remove };
}

export function tagSpec(resourceType: string, name: string, extra: Tag[] = []): Array<{ ResourceType: string; Tags: Tag[] }> | undefined {
  const tags = [...(name.trim() ? [{ Key: 'Name', Value: name.trim() }] : []), ...extra];
  return tags.length ? [{ ResourceType: resourceType, Tags: tags }] : undefined;
}

// ---------- State ----------

const INSTANCE_STATE: Record<InstanceStateName, [StatusIndicatorProps.Type, string]> = {
  pending: ['pending', 'Pending'],
  running: ['success', 'Running'],
  'shutting-down': ['pending', 'Shutting-down'],
  terminated: ['stopped', 'Terminated'],
  stopping: ['pending', 'Stopping'],
  stopped: ['stopped', 'Stopped'],
};

export function instanceState(name: string | undefined): [StatusIndicatorProps.Type, string] {
  return INSTANCE_STATE[name as InstanceStateName] ?? ['info', name ?? 'Unknown'];
}

export const TRANSITIONAL = new Set(['pending', 'stopping', 'shutting-down']);

export function resourceState(s: string | undefined): [StatusIndicatorProps.Type, string] {
  switch (s) {
    case 'available':
    case 'associated':
    case 'active':
    case 'attached':
      return ['success', capitalize(s)];
    case 'in-use':
      return ['success', 'In-use'];
    case 'pending':
    case 'creating':
    case 'attaching':
    case 'detaching':
    case 'deleting':
      return ['pending', capitalize(s)];
    case 'failed':
    case 'error':
    case 'blackhole':
      return ['error', capitalize(s)];
    case 'deleted':
    case 'detached':
      return ['stopped', capitalize(s)];
    default:
      return ['info', s ? capitalize(s) : 'Unknown'];
  }
}

export function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

// ---------- Model ----------

/** True when the operation exists in the model and the emulator implements it. */
export function supported(model: ServiceModel, op: string): boolean {
  const o = model.operations[op];
  return Boolean(o) && !o.stub;
}

export const NOT_SUPPORTED = 'Not supported by the emulator.';

// ---------- Security group rules ----------

export interface RuleType {
  id: string;
  label: string;
  protocol: string;
  /** Fixed port range; undefined means the user enters it. */
  ports?: [number, number];
}

export const RULE_TYPES: RuleType[] = [
  { id: 'custom-tcp', label: 'Custom TCP', protocol: 'tcp' },
  { id: 'custom-udp', label: 'Custom UDP', protocol: 'udp' },
  { id: 'custom-protocol', label: 'Custom protocol', protocol: '' , ports: [-1, -1] },
  { id: 'all-tcp', label: 'All TCP', protocol: 'tcp', ports: [0, 65535] },
  { id: 'all-udp', label: 'All UDP', protocol: 'udp', ports: [0, 65535] },
  { id: 'all-icmp', label: 'All ICMP - IPv4', protocol: 'icmp', ports: [-1, -1] },
  { id: 'all-icmpv6', label: 'All ICMP - IPv6', protocol: 'icmpv6', ports: [-1, -1] },
  { id: 'all', label: 'All traffic', protocol: '-1', ports: [-1, -1] },
  { id: 'ssh', label: 'SSH', protocol: 'tcp', ports: [22, 22] },
  { id: 'smtp', label: 'SMTP', protocol: 'tcp', ports: [25, 25] },
  { id: 'dns-udp', label: 'DNS (UDP)', protocol: 'udp', ports: [53, 53] },
  { id: 'dns-tcp', label: 'DNS (TCP)', protocol: 'tcp', ports: [53, 53] },
  { id: 'http', label: 'HTTP', protocol: 'tcp', ports: [80, 80] },
  { id: 'https', label: 'HTTPS', protocol: 'tcp', ports: [443, 443] },
  { id: 'mssql', label: 'MSSQL', protocol: 'tcp', ports: [1433, 1433] },
  { id: 'nfs', label: 'NFS', protocol: 'tcp', ports: [2049, 2049] },
  { id: 'mysql', label: 'MYSQL/Aurora', protocol: 'tcp', ports: [3306, 3306] },
  { id: 'rdp', label: 'RDP', protocol: 'tcp', ports: [3389, 3389] },
  { id: 'postgres', label: 'PostgreSQL', protocol: 'tcp', ports: [5432, 5432] },
  { id: 'redis', label: 'Redis', protocol: 'tcp', ports: [6379, 6379] },
];

const PROTOCOL_NAMES: Record<string, string> = { '-1': 'All', tcp: 'TCP', udp: 'UDP', icmp: 'ICMP', icmpv6: 'ICMPv6', '6': 'TCP', '17': 'UDP', '1': 'ICMP', '58': 'ICMPv6' };

export function protocolLabel(p: string): string {
  return PROTOCOL_NAMES[p.toLowerCase()] ?? p;
}

function normProtocol(p: string): string {
  const l = p.toLowerCase();
  return ({ '6': 'tcp', '17': 'udp', '1': 'icmp', '58': 'icmpv6' } as Record<string, string>)[l] ?? l;
}

export function ruleTypeOf(protocol: string, from?: number, to?: number): RuleType {
  const p = normProtocol(protocol);
  const f = from ?? -1;
  const t = to ?? -1;
  const fixed = RULE_TYPES.find((r) => r.ports && r.protocol === p && r.ports[0] === f && r.ports[1] === t && r.id !== 'custom-protocol');
  if (fixed) return fixed;
  if (p === '-1') return RULE_TYPES.find((r) => r.id === 'all')!;
  if (p === 'icmp') return RULE_TYPES.find((r) => r.id === 'all-icmp')!;
  if (p === 'icmpv6') return RULE_TYPES.find((r) => r.id === 'all-icmpv6')!;
  if (p === 'tcp') return RULE_TYPES[0];
  if (p === 'udp') return RULE_TYPES[1];
  return RULE_TYPES[2];
}

export function portRangeText(protocol: string, from?: number, to?: number): string {
  const p = normProtocol(protocol);
  if (p === '-1' || from === undefined || from === -1) return 'All';
  if (p === 'icmp' || p === 'icmpv6') return from === -1 ? 'All' : `${from}${to !== undefined && to !== -1 ? ` - ${to}` : ''}`;
  return from === to ? String(from) : `${from} - ${to}`;
}

export function ruleSource(r: SgRule): string {
  return r.CidrIpv4 ?? r.CidrIpv6 ?? r.ReferencedGroupInfo?.GroupId ?? r.PrefixListId ?? '—';
}

export function ipVersion(r: SgRule): string {
  if (r.CidrIpv4) return 'IPv4';
  if (r.CidrIpv6) return 'IPv6';
  return '–';
}

/** One row in the rule editor. */
export interface RuleDraft {
  /** Existing rule ID, if this row came from the server. */
  ruleId?: string;
  type: string;
  protocol: string;
  ports: string;
  source: string;
  description: string;
}

export function draftFromRule(r: SgRule): RuleDraft {
  const t = ruleTypeOf(r.IpProtocol, r.FromPort, r.ToPort);
  const ports = t.ports ? '' : r.FromPort === r.ToPort ? String(r.FromPort ?? '') : `${r.FromPort}-${r.ToPort}`;
  return { ruleId: r.SecurityGroupRuleId, type: t.id, protocol: t.id === 'custom-protocol' ? r.IpProtocol : t.protocol, ports, source: ruleSource(r), description: r.Description ?? '' };
}

export function newDraft(egress: boolean): RuleDraft {
  return { type: egress ? 'all' : 'ssh', protocol: egress ? '-1' : 'tcp', ports: '', source: egress ? '0.0.0.0/0' : '', description: '' };
}

const CIDR4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}\/(3[0-2]|[12]?\d)$/;
const CIDR6 = /^[0-9a-fA-F:]+:[0-9a-fA-F:]*\/(12[0-8]|1[01]\d|\d?\d)$/;

export function isCidr4(s: string): boolean { return CIDR4.test(s.trim()); }
export function isCidr6(s: string): boolean { return CIDR6.test(s.trim()); }

export function parsePorts(text: string): [number, number] | undefined {
  const m = /^\s*(\d{1,5})\s*(?:-\s*(\d{1,5}))?\s*$/.exec(text);
  if (!m) return undefined;
  const from = Number(m[1]);
  const to = m[2] === undefined ? from : Number(m[2]);
  if (from > 65535 || to > 65535 || from > to) return undefined;
  return [from, to];
}

/** Validation errors for one draft, by field. */
export function draftErrors(d: RuleDraft): { ports?: string; source?: string; protocol?: string } {
  const out: { ports?: string; source?: string; protocol?: string } = {};
  const type = RULE_TYPES.find((t) => t.id === d.type);
  if (type && !type.ports && !parsePorts(d.ports)) out.ports = 'Enter a port (22) or a range (8000-8100).';
  if (d.type === 'custom-protocol' && !/^(\d{1,3})$/.test(d.protocol.trim())) out.protocol = 'Enter a protocol number, 0-255.';
  const s = d.source.trim();
  if (!s) out.source = 'Enter a CIDR block or security group.';
  else if (!isCidr4(s) && !isCidr6(s) && !/^sg-[0-9a-f]+$/.test(s) && !/^pl-[0-9a-f]+$/.test(s)) out.source = 'Use a CIDR block (10.0.0.0/16), a security group ID or a prefix list ID.';
  return out;
}

/** Converts a draft row into one IpPermission for Authorize*. */
export function draftToPermission(d: RuleDraft): Record<string, unknown> {
  const type = RULE_TYPES.find((t) => t.id === d.type) ?? RULE_TYPES[0];
  const protocol = d.type === 'custom-protocol' ? d.protocol.trim() : type.protocol;
  const ports = type.ports ?? parsePorts(d.ports) ?? [0, 0];
  const perm: Record<string, unknown> = { IpProtocol: protocol };
  if (protocol !== '-1') { perm.FromPort = ports[0]; perm.ToPort = ports[1]; }
  const s = d.source.trim();
  const desc = d.description.trim() ? { Description: d.description.trim() } : {};
  if (isCidr4(s)) perm.IpRanges = [{ CidrIp: s, ...desc }];
  else if (isCidr6(s)) perm.Ipv6Ranges = [{ CidrIpv6: s, ...desc }];
  else if (s.startsWith('pl-')) perm.PrefixListIds = [{ PrefixListId: s, ...desc }];
  else perm.UserIdGroupPairs = [{ GroupId: s, ...desc }];
  return perm;
}

/** Same rule content (ignoring the ID)? */
export function sameDraft(a: RuleDraft, b: RuleDraft): boolean {
  return JSON.stringify(draftToPermission(a)) === JSON.stringify(draftToPermission(b));
}

/** Plans the revoke/authorize calls to turn `original` rules into `drafts`. */
export function planRuleChanges(original: SgRule[], drafts: RuleDraft[]): { revoke: string[]; authorize: Array<Record<string, unknown>> } {
  const byId = new Map(original.map((r) => [r.SecurityGroupRuleId, draftFromRule(r)]));
  const keep = new Set<string>();
  const authorize: Array<Record<string, unknown>> = [];
  for (const d of drafts) {
    const prev = d.ruleId ? byId.get(d.ruleId) : undefined;
    if (prev && d.ruleId && sameDraft(prev, d)) keep.add(d.ruleId);
    else authorize.push(draftToPermission(d));
  }
  const revoke = original.map((r) => r.SecurityGroupRuleId).filter((id) => !keep.has(id));
  return { revoke, authorize };
}

// ---------- Misc ----------

export function routeTarget(r: Route): string {
  return r.GatewayId ?? r.NatGatewayId ?? r.InstanceId ?? r.NetworkInterfaceId ?? r.VpcPeeringConnectionId ?? r.TransitGatewayId ?? '—';
}

export function routeDestination(r: Route): string {
  return r.DestinationCidrBlock ?? r.DestinationIpv6CidrBlock ?? r.DestinationPrefixListId ?? '—';
}

export function memoryText(mib?: number): string {
  if (mib === undefined) return '—';
  const gib = mib / 1024;
  return `${Number.isInteger(gib) ? gib : gib.toFixed(1)} GiB`;
}

/** Encodes text to base64 for UserData. */
export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function sortByName<T extends Tagged>(items: T[], id: (t: T) => string): T[] {
  return [...items].sort((a, b) => (nameOf(a) ?? id(a)).localeCompare(nameOf(b) ?? id(b)));
}

export const VOLUME_TYPES = [
  { value: 'gp3', label: 'General Purpose SSD (gp3)' },
  { value: 'gp2', label: 'General Purpose SSD (gp2)' },
  { value: 'io1', label: 'Provisioned IOPS SSD (io1)' },
  { value: 'io2', label: 'Provisioned IOPS SSD (io2)' },
  { value: 'st1', label: 'Throughput Optimized HDD (st1)' },
  { value: 'sc1', label: 'Cold HDD (sc1)' },
  { value: 'standard', label: 'Magnetic (standard)' },
];
