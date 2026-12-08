// Turns API member and operation names into console labels.

const ACRONYMS: Record<string, string> = {
  arn: 'ARN', arns: 'ARNs', id: 'ID', ids: 'IDs', url: 'URL', urls: 'URLs', uri: 'URI', ip: 'IP', kms: 'KMS', ttl: 'TTL',
  api: 'API', apis: 'APIs', http: 'HTTP', https: 'HTTPS', sql: 'SQL', dns: 'DNS', vpc: 'VPC', vpcs: 'VPCs', ssl: 'SSL', tls: 'TLS',
  json: 'JSON', utc: 'UTC', iam: 'IAM', sns: 'SNS', sqs: 'SQS', s3: 'S3', ec2: 'EC2', ecs: 'ECS', db: 'DB', az: 'AZ', cidr: 'CIDR',
  mfa: 'MFA', sse: 'SSE', acl: 'ACL', acls: 'ACLs', cpu: 'CPU', gpu: 'GPU', ami: 'AMI', sdk: 'SDK', ui: 'UI', aws: 'AWS',
};

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_\-.]+/)
    .filter(Boolean);
}

/** "ChannelCreationTimestamp" -> "Channel creation timestamp", "TableArn" -> "Table ARN". */
export function humanize(name: string): string {
  return words(name).map((w, i) => {
    const acronym = ACRONYMS[w.toLowerCase()];
    if (acronym) return acronym;
    if (w.length > 1 && w === w.toUpperCase()) return w;
    return i === 0 ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase();
  }).join(' ');
}

/** Lower-case form for use mid-sentence ("Create table", "No log groups"); keeps acronyms. */
export function lowerLabel(name: string): string {
  const h = humanize(name);
  const [first, ...rest] = h.split(' ');
  return [first === first.toUpperCase() && first.length > 1 ? first : first.toLowerCase(), ...rest].join(' ');
}

const IRREGULAR: Record<string, string> = { Indices: 'Index', Indexes: 'Index', Aliases: 'Alias', Statuses: 'Status', Analyses: 'Analysis', Data: 'Data', Metadata: 'Metadata', Accesses: 'Access', Addresses: 'Address', Policies: 'Policy', Queries: 'Query', Cors: 'Cors', Settings: 'Settings', Credentials: 'Credentials', Details: 'Details', Analytics: 'Analytics', Statistics: 'Statistics', Series: 'Series', News: 'News' };

export function singular(noun: string): string {
  for (const [p, s] of Object.entries(IRREGULAR)) if (noun.endsWith(p)) return noun.slice(0, -p.length) + s;
  if (/[^aeiou]ies$/.test(noun)) return noun.replace(/ies$/, 'y');
  if (/(sses|xes|ches|shes|zes)$/.test(noun)) return noun.replace(/es$/, '');
  if (/(ss|us|is)$/.test(noun)) return noun;
  return noun.replace(/s$/, '');
}

export function plural(noun: string): string {
  if (/[^aeiou]y$/.test(noun)) return noun.replace(/y$/, 'ies');
  if (/(s|x|ch|sh|z)$/.test(noun)) return `${noun}es`;
  return `${noun}s`;
}

export function isPlural(noun: string): boolean {
  return singular(noun) !== noun;
}
