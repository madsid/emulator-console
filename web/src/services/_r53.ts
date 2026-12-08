// Route 53 helpers: id/name formatting, record pagination and record-set shapes.

export interface HostedZone {
  Id: string;
  Name: string;
  CallerReference?: string;
  Config?: { Comment?: string; PrivateZone?: boolean };
  ResourceRecordSetCount?: number;
}

export interface AliasTarget { HostedZoneId: string; DNSName: string; EvaluateTargetHealth: boolean }

export interface RecordSet {
  Name: string;
  Type: string;
  TTL?: number;
  ResourceRecords?: Array<{ Value: string }>;
  AliasTarget?: AliasTarget;
  SetIdentifier?: string;
  Weight?: number;
  Region?: string;
  Failover?: string;
  GeoLocation?: Record<string, string>;
  MultiValueAnswer?: boolean;
  HealthCheckId?: string;
}

export interface HealthCheck {
  Id: string;
  CallerReference?: string;
  HealthCheckConfig: {
    Type: string;
    IPAddress?: string;
    Port?: number;
    ResourcePath?: string;
    FullyQualifiedDomainName?: string;
    RequestInterval?: number;
    FailureThreshold?: number;
    Disabled?: boolean;
  };
  HealthCheckVersion?: number;
}

export const RECORD_TYPES = ['A', 'AAAA', 'CAA', 'CNAME', 'DS', 'MX', 'NAPTR', 'NS', 'PTR', 'SOA', 'SPF', 'SRV', 'TXT'] as const;
/** Types that can be alias records. */
export const ALIAS_TYPES = new Set(['A', 'AAAA', 'CNAME', 'CAA', 'MX', 'NAPTR', 'PTR', 'SPF', 'SRV', 'TXT']);

export const RECORD_HINTS: Record<string, string> = {
  A: 'IPv4 addresses, one per line. Example: 192.0.2.235',
  AAAA: 'IPv6 addresses, one per line. Example: 2001:0db8:85a3::8a2e:0370:7334',
  CAA: 'flags tag "value". Example: 0 issue "amazon.com"',
  CNAME: 'One domain name. Example: www.example.com',
  DS: 'key-tag algorithm digest-type digest.',
  MX: 'priority mail-server, one per line. Example: 10 mail.example.com',
  NAPTR: 'order preference "flags" "services" "regexp" replacement.',
  NS: 'Name servers, one per line.',
  PTR: 'One domain name. Example: hostname.example.com',
  SOA: 'mname rname serial refresh retry expire minimum.',
  SPF: 'Values in quotes. Example: "v=spf1 ip4:192.168.0.1/16 -all"',
  SRV: 'priority weight port target, one per line. Example: 1 10 5269 xmpp.example.com',
  TXT: 'Values in quotes, one per line. Example: "hello world"',
};

/** "/hostedzone/Z123" -> "Z123". */
export function bareId(id: string): string {
  return id.replace(/^\/(hostedzone|change|delegationset)\//, '');
}

/** Route 53 escapes some characters as \ooo octal (e.g. \052 for *). */
export function decodeName(name: string): string {
  return name.replace(/\\(\d{3})/g, (_m, o: string) => String.fromCharCode(parseInt(o, 8)));
}

/** Drops the trailing dot for display. */
export function displayName(name: string): string {
  const n = decodeName(name);
  return n.endsWith('.') && n.length > 1 ? n.slice(0, -1) : n;
}

export function routingPolicy(r: RecordSet): string {
  if (r.Weight !== undefined) return 'Weighted';
  if (r.Region) return 'Latency';
  if (r.Failover) return 'Failover';
  if (r.GeoLocation) return 'Geolocation';
  if (r.MultiValueAnswer) return 'Multivalue answer';
  return 'Simple';
}

/** NS and SOA records at the zone apex are created by Route 53 and can't be deleted. */
export function isDefaultRecord(r: RecordSet, zoneName: string): boolean {
  return (r.Type === 'NS' || r.Type === 'SOA') && decodeName(r.Name).toLowerCase() === zoneName.toLowerCase();
}

export function recordKey(r: RecordSet): string {
  return `${r.Name}|${r.Type}|${r.SetIdentifier ?? ''}`;
}

type Reader = <T>(operation: string, input: Record<string, unknown>) => Promise<T>;

interface RecordPage {
  ResourceRecordSets?: RecordSet[];
  IsTruncated?: boolean;
  NextRecordName?: string;
  NextRecordType?: string;
  NextRecordIdentifier?: string;
}

/** Lists every record set in a zone, following NextRecordName/Type/Identifier. */
export async function listAllRecords(read: Reader, zoneId: string, maxPages = 20): Promise<RecordSet[]> {
  const out: RecordSet[] = [];
  let input: Record<string, unknown> = { HostedZoneId: zoneId };
  for (let i = 0; i < maxPages; i++) {
    const page = await read<RecordPage>('ListResourceRecordSets', input);
    out.push(...(page.ResourceRecordSets ?? []));
    if (!page.IsTruncated || !page.NextRecordName) break;
    input = { HostedZoneId: zoneId, StartRecordName: page.NextRecordName, StartRecordType: page.NextRecordType, ...(page.NextRecordIdentifier ? { StartRecordIdentifier: page.NextRecordIdentifier } : {}) };
  }
  return out;
}

/** Turns "www" + "example.com." into "www.example.com."; empty means the apex. */
export function fullRecordName(sub: string, zoneName: string): string {
  const s = sub.trim().replace(/\.$/, '');
  return s ? `${s}.${zoneName}` : zoneName;
}

export function healthCheckEndpoint(c: HealthCheck['HealthCheckConfig']): string {
  const host = c.FullyQualifiedDomainName ?? c.IPAddress ?? '';
  if (!host) return '—';
  const scheme = c.Type.startsWith('HTTPS') ? 'https://' : c.Type.startsWith('HTTP') ? 'http://' : '';
  const port = c.Port ? `:${c.Port}` : '';
  return `${scheme}${host}${port}${scheme ? c.ResourcePath ?? '/' : ''}`;
}
