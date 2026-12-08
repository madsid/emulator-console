import type { StatusIndicatorProps } from '@cloudscape-design/components/status-indicator';

export interface Tag { Key: string; Value?: string }

export interface DBInstance {
  DBInstanceIdentifier: string;
  DBInstanceClass?: string;
  Engine?: string;
  EngineVersion?: string;
  DBInstanceStatus?: string;
  MasterUsername?: string;
  DBName?: string;
  Endpoint?: { Address?: string; Port?: number };
  AllocatedStorage?: number;
  StorageType?: string;
  Iops?: number;
  InstanceCreateTime?: string;
  BackupRetentionPeriod?: number;
  PreferredBackupWindow?: string;
  PreferredMaintenanceWindow?: string;
  VpcSecurityGroups?: Array<{ VpcSecurityGroupId: string; Status?: string }>;
  DBParameterGroups?: Array<{ DBParameterGroupName: string; ParameterApplyStatus?: string }>;
  OptionGroupMemberships?: Array<{ OptionGroupName: string; Status?: string }>;
  AvailabilityZone?: string;
  SecondaryAvailabilityZone?: string;
  DBSubnetGroup?: { DBSubnetGroupName?: string; VpcId?: string; Subnets?: Array<{ SubnetIdentifier: string; SubnetAvailabilityZone?: { Name?: string } }> };
  PendingModifiedValues?: Record<string, unknown>;
  MultiAZ?: boolean;
  PubliclyAccessible?: boolean;
  StorageEncrypted?: boolean;
  DBInstanceArn?: string;
  DbiResourceId?: string;
  DBClusterIdentifier?: string;
  DeletionProtection?: boolean;
  ReadReplicaSourceDBInstanceIdentifier?: string;
  ReadReplicaDBInstanceIdentifiers?: string[];
  TagList?: Tag[];
  CACertificateIdentifier?: string;
  LicenseModel?: string;
  MasterUserSecret?: { SecretArn?: string; SecretStatus?: string };
  IAMDatabaseAuthenticationEnabled?: boolean;
  AutoMinorVersionUpgrade?: boolean;
  NetworkType?: string;
}

export interface DBCluster {
  DBClusterIdentifier: string;
  Status?: string;
  Engine?: string;
  EngineVersion?: string;
  EngineMode?: string;
  Endpoint?: string;
  ReaderEndpoint?: string;
  Port?: number;
  MasterUsername?: string;
  DatabaseName?: string;
  DBClusterMembers?: Array<{ DBInstanceIdentifier: string; IsClusterWriter?: boolean }>;
  MultiAZ?: boolean;
  DBClusterArn?: string;
  DBClusterParameterGroup?: string;
  DBSubnetGroup?: string;
  VpcSecurityGroups?: Array<{ VpcSecurityGroupId: string; Status?: string }>;
  BackupRetentionPeriod?: number;
  PreferredBackupWindow?: string;
  PreferredMaintenanceWindow?: string;
  ClusterCreateTime?: string;
  DeletionProtection?: boolean;
  StorageEncrypted?: boolean;
  AllocatedStorage?: number;
  AvailabilityZones?: string[];
  TagList?: Tag[];
  DbClusterResourceId?: string;
  MasterUserSecret?: { SecretArn?: string; SecretStatus?: string };
  PendingModifiedValues?: Record<string, unknown>;
}

export interface DBSnapshot {
  DBSnapshotIdentifier: string;
  DBInstanceIdentifier?: string;
  SnapshotCreateTime?: string;
  Engine?: string;
  EngineVersion?: string;
  AllocatedStorage?: number;
  Status?: string;
  SnapshotType?: string;
  PercentProgress?: number;
  DBSnapshotArn?: string;
  Encrypted?: boolean;
}

export interface DBClusterSnapshot {
  DBClusterSnapshotIdentifier: string;
  DBClusterIdentifier?: string;
  SnapshotCreateTime?: string;
  Engine?: string;
  EngineVersion?: string;
  AllocatedStorage?: number;
  Status?: string;
  SnapshotType?: string;
  PercentProgress?: number;
  DBClusterSnapshotArn?: string;
  StorageEncrypted?: boolean;
}

export interface EngineVersion {
  Engine: string;
  EngineVersion: string;
  DBParameterGroupFamily?: string;
  DBEngineVersionDescription?: string;
  Status?: string;
}

export const ENGINE_LABELS: Record<string, string> = {
  'aurora-mysql': 'Aurora MySQL',
  'aurora-postgresql': 'Aurora PostgreSQL',
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  postgres: 'PostgreSQL',
  'oracle-ee': 'Oracle Enterprise Edition',
  'oracle-ee-cdb': 'Oracle Enterprise Edition (CDB)',
  'oracle-se2': 'Oracle Standard Edition Two',
  'oracle-se2-cdb': 'Oracle Standard Edition Two (CDB)',
  'sqlserver-ee': 'SQL Server Enterprise Edition',
  'sqlserver-se': 'SQL Server Standard Edition',
  'sqlserver-web': 'SQL Server Web Edition',
  'sqlserver-ex': 'SQL Server Express Edition',
  'db2-se': 'Db2 Standard Edition',
  'db2-ae': 'Db2 Advanced Edition',
};

export function engineLabel(engine?: string): string {
  if (!engine) return '—';
  return ENGINE_LABELS[engine] ?? engine;
}

/** Engine families shown on the create page; editions are the actual `Engine` values. */
export interface EngineChoice { id: string; label: string; editions: Array<{ engine: string; label: string }>; aurora?: boolean; defaultUser: string; defaultPort: number }

export const ENGINE_CHOICES: EngineChoice[] = [
  { id: 'aurora-mysql', label: 'Aurora (MySQL Compatible)', editions: [{ engine: 'aurora-mysql', label: 'Aurora MySQL' }], aurora: true, defaultUser: 'admin', defaultPort: 3306 },
  { id: 'aurora-postgresql', label: 'Aurora (PostgreSQL Compatible)', editions: [{ engine: 'aurora-postgresql', label: 'Aurora PostgreSQL' }], aurora: true, defaultUser: 'postgres', defaultPort: 5432 },
  { id: 'mysql', label: 'MySQL', editions: [{ engine: 'mysql', label: 'MySQL Community' }], defaultUser: 'admin', defaultPort: 3306 },
  { id: 'postgres', label: 'PostgreSQL', editions: [{ engine: 'postgres', label: 'PostgreSQL' }], defaultUser: 'postgres', defaultPort: 5432 },
  { id: 'mariadb', label: 'MariaDB', editions: [{ engine: 'mariadb', label: 'MariaDB' }], defaultUser: 'admin', defaultPort: 3306 },
  { id: 'oracle', label: 'Oracle', editions: [{ engine: 'oracle-ee', label: 'Oracle Enterprise Edition' }, { engine: 'oracle-se2', label: 'Oracle Standard Edition Two' }], defaultUser: 'admin', defaultPort: 1521 },
  { id: 'sqlserver', label: 'Microsoft SQL Server', editions: [{ engine: 'sqlserver-ex', label: 'SQL Server Express Edition' }, { engine: 'sqlserver-web', label: 'SQL Server Web Edition' }, { engine: 'sqlserver-se', label: 'SQL Server Standard Edition' }, { engine: 'sqlserver-ee', label: 'SQL Server Enterprise Edition' }], defaultUser: 'admin', defaultPort: 1433 },
  { id: 'db2', label: 'IBM Db2', editions: [{ engine: 'db2-se', label: 'Db2 Standard Edition' }, { engine: 'db2-ae', label: 'Db2 Advanced Edition' }], defaultUser: 'admin', defaultPort: 50000 },
];

/** Used when DescribeDBEngineVersions isn't available. */
export const FALLBACK_VERSIONS: Record<string, string[]> = {
  'aurora-mysql': ['8.0.mysql_aurora.3.08.0', '8.0.mysql_aurora.3.07.1'],
  'aurora-postgresql': ['16.6', '15.10'],
  mysql: ['8.4.4', '8.0.41'],
  postgres: ['17.4', '16.8', '15.12'],
  mariadb: ['11.4.5', '10.11.11'],
  'oracle-ee': ['19.0.0.0.ru-2025-01.rur-2025-01.r1'],
  'oracle-se2': ['19.0.0.0.ru-2025-01.rur-2025-01.r1'],
  'sqlserver-ex': ['16.00.4175.1.v1'],
  'sqlserver-web': ['16.00.4175.1.v1'],
  'sqlserver-se': ['16.00.4175.1.v1'],
  'sqlserver-ee': ['16.00.4175.1.v1'],
  'db2-se': ['11.5.9.0.sb00000000.r1'],
  'db2-ae': ['11.5.9.0.sb00000000.r1'],
};

export const INSTANCE_CLASSES: Array<{ label: string; classes: string[] }> = [
  { label: 'Burstable classes', classes: ['db.t3.micro', 'db.t3.small', 'db.t3.medium', 'db.t3.large', 'db.t4g.micro', 'db.t4g.small', 'db.t4g.medium', 'db.t4g.large'] },
  { label: 'Standard classes', classes: ['db.m6g.large', 'db.m6g.xlarge', 'db.m6i.large', 'db.m7g.large', 'db.m7g.xlarge'] },
  { label: 'Memory optimized classes', classes: ['db.r6g.large', 'db.r6g.xlarge', 'db.r6i.large', 'db.r7g.large', 'db.r7g.xlarge'] },
];

export const AURORA_CLASSES = ['db.t3.medium', 'db.t4g.medium', 'db.r6g.large', 'db.r6g.xlarge', 'db.r7g.large', 'db.r7g.xlarge', 'db.serverless'];

const SETTLED = new Set(['available', 'stopped', 'failed', 'storage-full', 'inaccessible-encryption-credentials', 'incompatible-network', 'incompatible-option-group', 'incompatible-parameters', 'incompatible-restore', 'incompatible-credentials', 'insufficient-capacity', 'restore-error', 'inaccessible-encryption-credentials-recoverable']);

export function isTransitional(status?: string): boolean {
  return Boolean(status) && !SETTLED.has(status!);
}

export function statusType(status?: string): StatusIndicatorProps.Type {
  if (!status) return 'info';
  if (status === 'available' || status === 'Complete' || status === 'in-sync') return 'success';
  if (status === 'stopped') return 'stopped';
  if (status === 'failed' || status.startsWith('incompatible') || status.startsWith('inaccessible') || status === 'storage-full' || status === 'restore-error' || status === 'insufficient-capacity') return 'error';
  if (status === 'deleting') return 'pending';
  return 'in-progress';
}

export function statusText(status?: string): string {
  if (!status) return 'Unknown';
  const s = status.replace(/-/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Splits "host:port" (some emulator cluster endpoints include the port). */
export function hostPort(endpoint: string | undefined, port: number | undefined): { host?: string; port?: number } {
  if (!endpoint) return { port };
  const m = /^(.*):(\d+)$/.exec(endpoint);
  return m ? { host: m[1], port: Number(m[2]) } : { host: endpoint, port };
}

/** CLI and JDBC connection strings. Never includes the password. */
export function connectionSnippet(engine: string | undefined, host: string, port: number | undefined, user: string | undefined, db: string | undefined): string {
  const e = engine ?? '';
  const u = user ?? 'admin';
  const p = port ?? '';
  if (e.includes('postgres')) {
    const d = db ?? 'postgres';
    return `# psql prompts for the password\npsql "host=${host} port=${p} user=${u} dbname=${d}"\n\n# JDBC\njdbc:postgresql://${host}:${p}/${d}`;
  }
  if (e.includes('mysql') || e === 'mariadb') {
    return `# mysql prompts for the password\nmysql -h ${host} -P ${p} -u ${u} -p${db ? ` ${db}` : ''}\n\n# JDBC\njdbc:${e === 'mariadb' ? 'mariadb' : 'mysql'}://${host}:${p}/${db ?? ''}`;
  }
  if (e.startsWith('sqlserver')) {
    return `sqlcmd -S ${host},${p} -U ${u}\n\n# JDBC\njdbc:sqlserver://${host}:${p}${db ? `;databaseName=${db}` : ''}`;
  }
  if (e.startsWith('oracle')) {
    const d = db ?? 'ORCL';
    return `sqlplus ${u}@//${host}:${p}/${d}\n\n# JDBC\njdbc:oracle:thin:@//${host}:${p}/${d}`;
  }
  if (e.startsWith('db2')) {
    return `# JDBC\njdbc:db2://${host}:${p}/${db ?? 'RDSADMIN'}:user=${u};`;
  }
  return `${host}:${p}`;
}

export const DB_IDENTIFIER = /^[a-zA-Z](?!.*--)[a-zA-Z0-9-]{0,62}$/;
export const DB_IDENTIFIER_HELP = '1–63 letters, numbers or hyphens. Start with a letter; no two consecutive hyphens and no trailing hyphen.';

export function identifierError(v: string): string | undefined {
  if (!v) return undefined;
  return DB_IDENTIFIER.test(v) && !v.endsWith('-') ? undefined : DB_IDENTIFIER_HELP;
}
