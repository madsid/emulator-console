import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Alert from '@cloudscape-design/components/alert';
import AttributeEditor from '@cloudscape-design/components/attribute-editor';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown, { type ButtonDropdownProps } from '@cloudscape-design/components/button-dropdown';
import Checkbox from '@cloudscape-design/components/checkbox';
import CollectionPreferences, { type CollectionPreferencesProps } from '@cloudscape-design/components/collection-preferences';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Multiselect from '@cloudscape-design/components/multiselect';
import Pagination from '@cloudscape-design/components/pagination';
import RadioGroup from '@cloudscape-design/components/radio-group';
import SegmentedControl from '@cloudscape-design/components/segmented-control';
import Select, { type SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import TextFilter from '@cloudscape-design/components/text-filter';
import Tiles from '@cloudscape-design/components/tiles';
import Toggle from '@cloudscape-design/components/toggle';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable } from './_shared';
import {
  AURORA_CLASSES, ENGINE_CHOICES, FALLBACK_VERSIONS, INSTANCE_CLASSES, connectionSnippet, engineLabel, hostPort, identifierError, isTransitional,
  statusText, statusType, type DBCluster, type DBClusterSnapshot, type DBInstance, type DBSnapshot, type EngineVersion, type Tag,
} from './_rds';
import { Code, EmptyState, ErrorAlert, InternalLink, JsonCode, useConfirm } from '../components/common';
import { useAsync, useLocalStorage } from '../lib/hooks';
import { useApp } from '../lib/app-context';
import { formatDateTime } from '../lib/format';

type Instance = ServiceViewProps['instance'];
type Svc = ReturnType<typeof useService>;
const BASE = '/services/rds';
const SECTIONS = ['databases', 'snapshots', 'parameter-groups', 'subnet-groups'] as const;
type Section = typeof SECTIONS[number];

export default function RDSView({ instance, model, subpath }: ServiceViewProps) {
  const parts = subpath.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  const [section, a, b] = parts;
  if (section === 'create') return <CreateDatabase instance={instance} model={model} />;
  if (section === 'databases' && a) return <InstanceDetail instance={instance} model={model} id={a} />;
  if (section === 'clusters' && a) return <ClusterDetail instance={instance} model={model} id={a} />;
  if (section === 'parameter-groups' && a && b) return <ParameterGroupDetail instance={instance} model={model} cluster={a === 'cluster'} name={b} />;
  return <Overview instance={instance} model={model} section={(SECTIONS as readonly string[]).includes(section) ? (section as Section) : 'databases'} />;
}

// ---------------------------------------------------------------------------
// Shared bits

/** Reloads every `ms` while `active`; gives up after `maxMs` so stuck resources don't poll forever. */
function usePoll(active: boolean | undefined, reload: () => void, tick: unknown, ms = 2000, maxMs = 180_000) {
  const since = useRef<number | null>(null);
  useEffect(() => {
    if (!active) { since.current = null; return; }
    if (since.current === null) since.current = Date.now();
    if (Date.now() - since.current > maxMs) return;
    const t = setTimeout(reload, ms);
    return () => clearTimeout(t);
  }, [active, reload, tick, ms, maxMs]);
}

function Status({ value }: { value?: string }) {
  return <StatusIndicator type={statusType(value)}>{statusText(value)}</StatusIndicator>;
}

function Mono({ children }: { children: ReactNode }) {
  return <span className="es-mono">{children}</span>;
}

function Copyable({ text }: { text?: string | number }) {
  if (text === undefined || text === '') return <>—</>;
  return <CopyToClipboard variant="inline" textToCopy={String(text)} copySuccessText="Copied" copyErrorText="Copy failed" />;
}

function yesNo(v?: boolean) {
  return v === undefined ? '—' : v ? 'Yes' : 'No';
}

function useEngineCatalog(svc: Svc) {
  return useAsync(() => svc.readAll<EngineVersion>('DescribeDBEngineVersions', {}, 'DBEngineVersions', 'Marker', 'Marker'), [svc.readAll]);
}

interface Col<T> { id: string; header: string; cell(item: T): ReactNode; sortingField?: string; sortingComparator?(a: T, b: T): number }

/** Full-page table with filtering, sorting, pagination, preferences and optional grouped rows. */
function ConsoleTable<T>({
  title, description, items, loading, error, onRefresh, columns, trackBy, selectionType, selectedItems, onSelectionChange, actions,
  emptyTitle, emptyBody, emptyAction, filterPlaceholder, prefsKey, getText, expandable, variant = 'full-page', isItemDisabled,
}: {
  title: string;
  description?: ReactNode;
  items?: T[];
  loading: boolean;
  error?: Error;
  onRefresh(): void;
  columns: Col<T>[];
  trackBy: (item: T) => string;
  selectionType?: 'single' | 'multi';
  selectedItems?: T[];
  onSelectionChange?(items: T[]): void;
  actions?: ReactNode;
  emptyTitle: string;
  emptyBody?: ReactNode;
  emptyAction?: ReactNode;
  filterPlaceholder: string;
  prefsKey: string;
  getText(item: T): string;
  expandable?: { getId(item: T): string; getParentId(item: T): string | null };
  variant?: TableProps.Variant;
  isItemDisabled?(item: T): boolean;
}) {
  const [prefs, setPrefs] = useLocalStorage<CollectionPreferencesProps.Preferences>(`emulator-console.rds.${prefsKey}`, { pageSize: 25, wrapLines: false, stripedRows: false, contentDensity: 'comfortable' });
  const display = useMemo(() => {
    const saved = (prefs.contentDisplay ?? []) as Array<{ id: string; visible: boolean }>;
    const known = saved.filter((d) => columns.some((c) => c.id === d.id));
    return [...known, ...columns.filter((c) => !known.some((d) => d.id === c.id)).map((c) => ({ id: c.id, visible: true }))];
  }, [prefs.contentDisplay, columns]);
  const clear = useRef<() => void>(() => undefined);
  const all = items ?? [];
  const { items: page, collectionProps, filterProps, paginationProps, filteredItemsCount, actions: coll } = useCollection(all, {
    filtering: {
      empty: error ? <ErrorAlert error={error} onRetry={onRefresh} /> : <EmptyState title={emptyTitle} action={emptyAction}>{emptyBody}</EmptyState>,
      noMatch: <EmptyState title="No matches" action={<Button onClick={() => clear.current()}>Clear filter</Button>}>Nothing matches this filter.</EmptyState>,
      filteringFunction: (item, text) => getText(item).toLowerCase().includes(text.toLowerCase()),
    },
    pagination: { pageSize: prefs.pageSize ?? 25 },
    sorting: {},
    expandableRows: expandable,
  });
  useEffect(() => { clear.current = () => coll.setFiltering(''); });
  // Show cluster members on first load, like the console.
  const expandedOnce = useRef(false);
  useEffect(() => {
    if (!expandable || expandedOnce.current || !items?.length) return;
    expandedOnce.current = true;
    const parents = new Set(items.map((i) => expandable.getParentId(i)).filter(Boolean));
    coll.setExpandedItems(items.filter((i) => parents.has(expandable.getId(i))));
  }, [items, expandable, coll]);
  const counter = selectedItems?.length ? `(${selectedItems.length}/${all.length})` : `(${all.length})`;
  return (
    <Table
      {...collectionProps}
      variant={variant}
      stickyHeader={variant === 'full-page'}
      resizableColumns
      wrapLines={prefs.wrapLines}
      stripedRows={prefs.stripedRows}
      contentDensity={prefs.contentDensity}
      loading={loading && !items}
      loadingText="Loading"
      items={page}
      trackBy={trackBy}
      columnDefinitions={columns.map((c) => ({ id: c.id, header: c.header, cell: c.cell, sortingField: c.sortingField, sortingComparator: c.sortingComparator }))}
      columnDisplay={display}
      selectionType={selectionType}
      selectedItems={selectedItems}
      isItemDisabled={isItemDisabled}
      onSelectionChange={onSelectionChange ? (e) => onSelectionChange(e.detail.selectedItems) : undefined}
      ariaLabels={selectionType ? { itemSelectionLabel: (_d, item) => `Select ${trackBy(item)}`, allItemsSelectionLabel: () => 'Select all', selectionGroupLabel: title } : undefined}
      header={
        <Header variant={variant === 'full-page' ? 'awsui-h1-sticky' : 'h2'} counter={items ? counter : undefined} description={description}
          actions={<SpaceBetween direction="horizontal" size="xs"><Button iconName="refresh" ariaLabel={`Refresh ${title.toLowerCase()}`} loading={loading && Boolean(items)} onClick={onRefresh} />{actions}</SpaceBetween>}>
          {title}
        </Header>
      }
      filter={<TextFilter {...filterProps} filteringPlaceholder={filterPlaceholder} filteringAriaLabel={filterPlaceholder} countText={filterProps.filteringText ? `${filteredItemsCount ?? 0} matches` : undefined} />}
      pagination={<Pagination {...paginationProps} />}
      preferences={
        <CollectionPreferences
          title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel"
          preferences={{ ...prefs, contentDisplay: display }}
          onConfirm={(e) => setPrefs(e.detail)}
          pageSizePreference={{ title: 'Page size', options: [10, 25, 50, 100].map((n) => ({ value: n, label: `${n} resources` })) }}
          wrapLinesPreference={{ label: 'Wrap lines', description: 'Show all text in each cell.' }}
          stripedRowsPreference={{ label: 'Striped rows', description: 'Shade every other row.' }}
          contentDensityPreference={{ label: 'Compact mode', description: 'Show more rows on the screen.' }}
          contentDisplayPreference={{ title: 'Column preferences', options: columns.map((c, i) => ({ id: c.id, label: c.header, alwaysVisible: i === 0 })) }}
        />
      }
      empty={collectionProps.empty}
    />
  );
}

// ---------------------------------------------------------------------------
// Overview

function Overview({ instance, model, section }: Omit<ServiceViewProps, 'subpath'> & { section: Section }) {
  const { readOnly } = useService(instance, 'rds');
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: section === 'snapshots' ? 'Snapshots' : section === 'parameter-groups' ? 'Parameter groups' : section === 'subnet-groups' ? 'Subnet groups' : 'Databases', href: '#' }]} description="Databases, snapshots, parameter groups and subnet groups in this emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {section === 'snapshots' ? <Snapshots instance={instance} /> : section === 'parameter-groups' ? <ParameterGroups instance={instance} /> : section === 'subnet-groups' ? <SubnetGroups instance={instance} /> : <Databases instance={instance} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

// ---------------------------------------------------------------------------
// Databases

type DbRow =
  | { id: string; kind: 'cluster'; cluster: DBCluster; parent: null }
  | { id: string; kind: 'instance'; inst: DBInstance; parent: string | null; role: string };

function instanceRole(inst: DBInstance, clusters: DBCluster[]): string {
  if (inst.DBClusterIdentifier) {
    const c = clusters.find((x) => x.DBClusterIdentifier === inst.DBClusterIdentifier);
    const m = c?.DBClusterMembers?.find((x) => x.DBInstanceIdentifier === inst.DBInstanceIdentifier);
    return m?.IsClusterWriter ? 'Writer instance' : 'Reader instance';
  }
  if (inst.ReadReplicaSourceDBInstanceIdentifier) return 'Replica';
  if (inst.ReadReplicaDBInstanceIdentifiers?.length) return 'Primary';
  return 'Instance';
}

function rowStatus(r: DbRow) {
  return r.kind === 'cluster' ? r.cluster.Status : r.inst.DBInstanceStatus;
}

function useDatabases(svc: Svc) {
  return useAsync(async () => {
    const [instances, clusters] = await Promise.all([
      svc.readAll<DBInstance>('DescribeDBInstances', {}, 'DBInstances', 'Marker', 'Marker'),
      svc.readAll<DBCluster>('DescribeDBClusters', {}, 'DBClusters', 'Marker', 'Marker').catch((): DBCluster[] => []),
    ]);
    return { instances, clusters };
  }, [svc.readAll]);
}

function Databases({ instance }: { instance: Instance }) {
  const navigate = useNavigate();
  const svc = useService(instance, 'rds');
  const dbs = useDatabases(svc);
  const [selected, setSelected] = useState<DbRow[]>([]);
  const rows = useMemo<DbRow[] | undefined>(() => {
    if (!dbs.data) return undefined;
    const { instances, clusters } = dbs.data;
    const ids = new Set(clusters.map((c) => c.DBClusterIdentifier));
    return [
      ...clusters.map((c): DbRow => ({ id: `cluster:${c.DBClusterIdentifier}`, kind: 'cluster', cluster: c, parent: null })),
      ...instances.map((i): DbRow => ({ id: `db:${i.DBInstanceIdentifier}`, kind: 'instance', inst: i, parent: i.DBClusterIdentifier && ids.has(i.DBClusterIdentifier) ? `cluster:${i.DBClusterIdentifier}` : null, role: instanceRole(i, clusters) })),
    ];
  }, [dbs.data]);
  usePoll(rows?.some((r) => isTransitional(rowStatus(r))), dbs.reload, dbs.data);
  const sel = selected[0] && rows?.find((r) => r.id === selected[0].id);
  const link = (r: DbRow) => {
    const href = r.kind === 'cluster' ? `${BASE}/clusters/${encodeURIComponent(r.cluster.DBClusterIdentifier)}` : `${BASE}/databases/${encodeURIComponent(r.inst.DBInstanceIdentifier)}`;
    return <InternalLink to={href}>{r.kind === 'cluster' ? r.cluster.DBClusterIdentifier : r.inst.DBInstanceIdentifier}</InternalLink>;
  };
  const endpoint = (r: DbRow) => {
    if (r.kind === 'cluster') { const e = hostPort(r.cluster.Endpoint, r.cluster.Port); return e.host ? `${e.host}:${e.port ?? ''}` : '—'; }
    return r.inst.Endpoint?.Address ? `${r.inst.Endpoint.Address}:${r.inst.Endpoint.Port ?? ''}` : '—';
  };
  const create = <Button variant="primary" disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/create`)}>Create database</Button>;
  return (
    <ConsoleTable<DbRow>
      variant="container"
      title="Databases"
      prefsKey="databases"
      items={rows}
      loading={dbs.loading}
      error={dbs.error}
      onRefresh={dbs.reload}
      trackBy={(r) => r.id}
      expandable={{ getId: (r) => r.id, getParentId: (r) => r.parent }}
      selectionType="single"
      selectedItems={sel ? [sel] : []}
      onSelectionChange={setSelected}
      filterPlaceholder="Filter by databases"
      getText={(r) => (r.kind === 'cluster' ? `${r.cluster.DBClusterIdentifier} ${r.cluster.Engine}` : `${r.inst.DBInstanceIdentifier} ${r.inst.Engine} ${r.inst.DBInstanceClass}`)}
      emptyTitle="No databases"
      emptyBody="Create a database here or with aws rds create-db-instance."
      emptyAction={<Button disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/create`)}>Create database</Button>}
      actions={<>
        <DbActions instance={instance} target={sel ? (sel.kind === 'cluster' ? { kind: 'cluster', cluster: sel.cluster } : { kind: 'instance', inst: sel.inst }) : undefined} onChanged={dbs.reload} onDeleted={() => { setSelected([]); dbs.reload(); }} />
        {create}
      </>}
      columns={[
        { id: 'id', header: 'DB identifier', cell: link, sortingComparator: (a, b) => a.id.localeCompare(b.id) },
        { id: 'status', header: 'Status', cell: (r) => <Status value={rowStatus(r)} />, sortingComparator: (a, b) => (rowStatus(a) ?? '').localeCompare(rowStatus(b) ?? '') },
        { id: 'role', header: 'Role', cell: (r) => (r.kind === 'cluster' ? 'Regional cluster' : r.role) },
        { id: 'engine', header: 'Engine', cell: (r) => engineLabel(r.kind === 'cluster' ? r.cluster.Engine : r.inst.Engine) },
        { id: 'az', header: 'Region & AZ', cell: (r) => (r.kind === 'cluster' ? `${instance.region}` : r.inst.AvailabilityZone ?? '—') },
        { id: 'size', header: 'Size', cell: (r) => (r.kind === 'cluster' ? `${r.cluster.DBClusterMembers?.length ?? 0} instance${r.cluster.DBClusterMembers?.length === 1 ? '' : 's'}` : r.inst.DBInstanceClass ?? '—') },
        { id: 'endpoint', header: 'Endpoint', cell: (r) => <Mono>{endpoint(r)}</Mono> },
        { id: 'multiaz', header: 'Multi-AZ', cell: (r) => (r.kind === 'cluster' ? yesNo(r.cluster.MultiAZ) : yesNo(r.inst.MultiAZ)) },
      ]}
    />
  );
}

// ---------------------------------------------------------------------------
// Actions (shared by the list and detail pages)

type Target = { kind: 'instance'; inst: DBInstance } | { kind: 'cluster'; cluster: DBCluster };
type Dialog = 'modify' | 'snapshot' | 'delete' | 'reader' | undefined;

function DbActions({ instance, target, onChanged, onDeleted }: { instance: Instance; target?: Target; onChanged(): void; onDeleted(): void }) {
  const { write, readOnly } = useService(instance, 'rds');
  const { notify } = useApp();
  const [confirmNode, confirm] = useConfirm();
  const [dialog, setDialog] = useState<Dialog>();
  const run = async (op: string, input: Record<string, unknown>, msg: string) => {
    try { await write(op, input, msg); onChanged(); } catch (e) { notify({ type: 'error', content: (e as Error).message }); }
  };
  const items: ButtonDropdownProps.Item[] = [];
  const ro = readOnly ? READ_ONLY_HINT : undefined;
  if (!target) {
    items.push({ id: 'none', text: 'Select a database', disabled: true, disabledReason: 'Select a database first.' });
  } else if (target.kind === 'instance') {
    const i = target.inst;
    const st = i.DBInstanceStatus;
    const member = Boolean(i.DBClusterIdentifier);
    items.push(
      { id: 'stop', text: 'Stop temporarily', disabled: Boolean(ro) || member || st !== 'available', disabledReason: ro ?? (member ? 'Stop the cluster instead.' : 'Only available databases can be stopped.') },
      { id: 'start', text: 'Start', disabled: Boolean(ro) || member || st !== 'stopped', disabledReason: ro ?? (member ? 'Start the cluster instead.' : 'Only stopped databases can be started.') },
      { id: 'reboot', text: 'Reboot', disabled: Boolean(ro) || st !== 'available', disabledReason: ro ?? 'Only available databases can be rebooted.' },
      { id: 'modify', text: 'Modify', disabled: Boolean(ro) || st === 'deleting', disabledReason: ro ?? 'The database is being deleted.' },
      { id: 'snapshot', text: 'Take snapshot', disabled: Boolean(ro) || member || st !== 'available', disabledReason: ro ?? (member ? 'Take a snapshot of the cluster instead.' : 'Only available databases can be snapshotted.') },
      { id: 'delete', text: 'Delete', disabled: Boolean(ro) || st === 'deleting', disabledReason: ro ?? 'Already deleting.' },
    );
  } else {
    const c = target.cluster;
    const st = c.Status;
    const members = c.DBClusterMembers?.length ?? 0;
    const aurora = Boolean(c.Engine?.startsWith('aurora'));
    items.push(
      { id: 'reader', text: 'Add reader', disabled: Boolean(ro) || st !== 'available', disabledReason: ro ?? 'Only available clusters can add readers.' },
      { id: 'stop', text: 'Stop temporarily', disabled: Boolean(ro) || st !== 'available', disabledReason: ro ?? 'Only available clusters can be stopped.' },
      { id: 'start', text: 'Start', disabled: Boolean(ro) || st !== 'stopped', disabledReason: ro ?? 'Only stopped clusters can be started.' },
      { id: 'reboot', text: 'Reboot', disabled: Boolean(ro) || st !== 'available' || aurora, disabledReason: ro ?? (aurora ? 'Reboot the cluster\'s instances instead.' : 'Only available clusters can be rebooted.') },
      { id: 'modify', text: 'Modify', disabled: Boolean(ro) || st === 'deleting', disabledReason: ro ?? 'The cluster is being deleted.' },
      { id: 'snapshot', text: 'Take snapshot', disabled: Boolean(ro) || st !== 'available', disabledReason: ro ?? 'Only available clusters can be snapshotted.' },
      { id: 'delete', text: 'Delete', disabled: Boolean(ro) || members > 0 || st === 'deleting', disabledReason: ro ?? (members > 0 ? 'Delete the cluster\'s instances first.' : 'Already deleting.') },
    );
  }
  const onItem = (id: string) => {
    if (!target) return;
    const isC = target.kind === 'cluster';
    const name = isC ? target.cluster.DBClusterIdentifier : target.inst.DBInstanceIdentifier;
    const key = isC ? { DBClusterIdentifier: name } : { DBInstanceIdentifier: name };
    const noun = isC ? 'cluster' : 'DB instance';
    if (id === 'start') void run(isC ? 'StartDBCluster' : 'StartDBInstance', key, `Starting ${name}`);
    else if (id === 'stop') confirm({
      title: `Stop ${name} temporarily?`, confirmLabel: 'Stop temporarily',
      body: `The ${noun} stops until you start it again. In AWS, RDS starts it automatically after 7 days.`,
      onConfirm: async () => { await write(isC ? 'StopDBCluster' : 'StopDBInstance', key, `Stopping ${name}`); onChanged(); },
    });
    else if (id === 'reboot') confirm({
      title: `Reboot ${name}?`, confirmLabel: 'Reboot', body: `The ${noun} is unavailable while it restarts.`,
      onConfirm: async () => { await write(isC ? 'RebootDBCluster' : 'RebootDBInstance', key, `Rebooting ${name}`); onChanged(); },
    });
    else setDialog(id as Dialog);
  };
  return (
    <>
      {confirmNode}
      <ButtonDropdown items={items} onItemClick={(e) => onItem(e.detail.id)}>Actions</ButtonDropdown>
      {target && dialog === 'modify' && (target.kind === 'instance'
        ? <ModifyInstanceModal write={write} inst={target.inst} onClose={() => setDialog(undefined)} onDone={onChanged} />
        : <ModifyClusterModal write={write} cluster={target.cluster} onClose={() => setDialog(undefined)} onDone={onChanged} />)}
      {target && dialog === 'snapshot' && <SnapshotModal write={write} target={target} onClose={() => setDialog(undefined)} onDone={onChanged} />}
      {target && dialog === 'delete' && <DeleteDbModal write={write} target={target} onClose={() => setDialog(undefined)} onDone={onDeleted} />}
      {target?.kind === 'cluster' && dialog === 'reader' && <AddReaderModal write={write} cluster={target.cluster} onClose={() => setDialog(undefined)} onDone={onChanged} />}
    </>
  );
}

const APPLY_OPTIONS = [
  { value: 'now', label: 'Apply immediately', description: 'Changes apply as soon as possible.' },
  { value: 'window', label: 'Apply during the next maintenance window', description: 'Changes wait in pending modifications.' },
];

function classOptions(aurora: boolean): SelectProps.Options {
  if (aurora) return AURORA_CLASSES.map((c) => ({ value: c, label: c }));
  return INSTANCE_CLASSES.map((g) => ({ label: g.label, options: g.classes.map((c) => ({ value: c, label: c })) }));
}

function opt(v: string): SelectProps.Option { return { value: v, label: v }; }

function ModifyInstanceModal({ write, inst, onClose, onDone }: { write: Svc['write']; inst: DBInstance; onClose(): void; onDone(): void }) {
  const member = Boolean(inst.DBClusterIdentifier);
  const [cls, setCls] = useState(inst.DBInstanceClass ?? '');
  const [storage, setStorage] = useState(String(inst.AllocatedStorage ?? ''));
  const [retention, setRetention] = useState(String(inst.BackupRetentionPeriod ?? 1));
  const [pub, setPub] = useState(Boolean(inst.PubliclyAccessible));
  const [protect, setProtect] = useState(Boolean(inst.DeletionProtection));
  const [password, setPassword] = useState('');
  const [apply, setApply] = useState('now');
  const storageN = Number(storage);
  const storageError = !member && storage && (!Number.isInteger(storageN) || storageN < (inst.AllocatedStorage ?? 20)) ? `Enter a whole number of GiB, at least ${inst.AllocatedStorage ?? 20}. Storage can't shrink.` : undefined;
  const retentionN = Number(retention);
  const retentionError = !member && (!Number.isInteger(retentionN) || retentionN < 0 || retentionN > 35) ? 'Enter 0–35 days.' : undefined;
  const pwError = password && password.length < 8 ? 'At least 8 characters.' : undefined;
  return (
    <FormModal title={`Modify ${inst.DBInstanceIdentifier}`} submitLabel="Modify DB instance" size="large" onClose={onClose}
      disabled={Boolean(storageError || retentionError || pwError)}
      onSubmit={async () => {
        const input: Record<string, unknown> = { DBInstanceIdentifier: inst.DBInstanceIdentifier, ApplyImmediately: apply === 'now' };
        if (cls && cls !== inst.DBInstanceClass) input.DBInstanceClass = cls;
        if (pub !== Boolean(inst.PubliclyAccessible)) input.PubliclyAccessible = pub;
        if (!member) {
          if (storageN && storageN !== inst.AllocatedStorage) input.AllocatedStorage = storageN;
          if (retentionN !== inst.BackupRetentionPeriod) input.BackupRetentionPeriod = retentionN;
          if (protect !== Boolean(inst.DeletionProtection)) input.DeletionProtection = protect;
          if (password) input.MasterUserPassword = password;
        }
        await write('ModifyDBInstance', input, `Modifying ${inst.DBInstanceIdentifier}`);
        onDone();
      }}>
      <ColumnLayout columns={2}>
        <FormField label="DB instance class">
          <Select selectedOption={opt(cls)} options={classOptions(member)} onChange={(e) => setCls(e.detail.selectedOption.value!)} filteringType="auto" />
        </FormField>
        {!member && (
          <FormField label="Allocated storage (GiB)" errorText={storageError}>
            <Input type="number" value={storage} onChange={(e) => setStorage(e.detail.value)} />
          </FormField>
        )}
        {!member && (
          <FormField label="Backup retention period (days)" errorText={retentionError}>
            <Input type="number" value={retention} onChange={(e) => setRetention(e.detail.value)} />
          </FormField>
        )}
        {!member && (
          <FormField label={<span>New master password <i>- optional</i></span>} errorText={pwError} description="Leave empty to keep the current password.">
            <Input type="password" value={password} onChange={(e) => setPassword(e.detail.value)} autoComplete="new-password" />
          </FormField>
        )}
      </ColumnLayout>
      <Toggle checked={pub} onChange={(e) => setPub(e.detail.checked)}>Publicly accessible</Toggle>
      {!member && <Toggle checked={protect} onChange={(e) => setProtect(e.detail.checked)}>Deletion protection</Toggle>}
      <FormField label="Schedule modifications"><RadioGroup value={apply} onChange={(e) => setApply(e.detail.value)} items={APPLY_OPTIONS} /></FormField>
    </FormModal>
  );
}

function ModifyClusterModal({ write, cluster, onClose, onDone }: { write: Svc['write']; cluster: DBCluster; onClose(): void; onDone(): void }) {
  const [retention, setRetention] = useState(String(cluster.BackupRetentionPeriod ?? 1));
  const [protect, setProtect] = useState(Boolean(cluster.DeletionProtection));
  const [password, setPassword] = useState('');
  const [apply, setApply] = useState('now');
  const retentionN = Number(retention);
  const retentionError = !Number.isInteger(retentionN) || retentionN < 1 || retentionN > 35 ? 'Enter 1–35 days.' : undefined;
  const pwError = password && password.length < 8 ? 'At least 8 characters.' : undefined;
  return (
    <FormModal title={`Modify ${cluster.DBClusterIdentifier}`} submitLabel="Modify cluster" onClose={onClose} disabled={Boolean(retentionError || pwError)}
      onSubmit={async () => {
        const input: Record<string, unknown> = { DBClusterIdentifier: cluster.DBClusterIdentifier, ApplyImmediately: apply === 'now' };
        if (retentionN !== cluster.BackupRetentionPeriod) input.BackupRetentionPeriod = retentionN;
        if (protect !== Boolean(cluster.DeletionProtection)) input.DeletionProtection = protect;
        if (password) input.MasterUserPassword = password;
        await write('ModifyDBCluster', input, `Modifying ${cluster.DBClusterIdentifier}`);
        onDone();
      }}>
      <FormField label="Backup retention period (days)" errorText={retentionError}><Input type="number" value={retention} onChange={(e) => setRetention(e.detail.value)} /></FormField>
      <FormField label={<span>New master password <i>- optional</i></span>} errorText={pwError} description="Leave empty to keep the current password.">
        <Input type="password" value={password} onChange={(e) => setPassword(e.detail.value)} autoComplete="new-password" />
      </FormField>
      <Toggle checked={protect} onChange={(e) => setProtect(e.detail.checked)}>Deletion protection</Toggle>
      <FormField label="Schedule modifications"><RadioGroup value={apply} onChange={(e) => setApply(e.detail.value)} items={APPLY_OPTIONS} /></FormField>
    </FormModal>
  );
}

function SnapshotModal({ write, target, onClose, onDone }: { write: Svc['write']; target: Target; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const error = identifierError(name);
  const isC = target.kind === 'cluster';
  const src = isC ? target.cluster.DBClusterIdentifier : target.inst.DBInstanceIdentifier;
  return (
    <FormModal title="Take snapshot" submitLabel="Take snapshot" onClose={onClose} disabled={!name || Boolean(error)}
      description={`Creates a manual snapshot of ${isC ? 'cluster' : 'DB instance'} ${src}.`}
      onSubmit={async () => {
        if (isC) await write('CreateDBClusterSnapshot', { DBClusterIdentifier: src, DBClusterSnapshotIdentifier: name }, `Creating snapshot ${name}`);
        else await write('CreateDBSnapshot', { DBInstanceIdentifier: src, DBSnapshotIdentifier: name }, `Creating snapshot ${name}`);
        onDone();
      }}>
      <FormField label="Snapshot name" errorText={error}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder={`${src}-snapshot`} autoFocus /></FormField>
    </FormModal>
  );
}

function DeleteDbModal({ write, target, onClose, onDone }: { write: Svc['write']; target: Target; onClose(): void; onDone(): void }) {
  const isC = target.kind === 'cluster';
  const name = isC ? target.cluster.DBClusterIdentifier : target.inst.DBInstanceIdentifier;
  const member = !isC && Boolean(target.inst.DBClusterIdentifier);
  const protectedDb = isC ? target.cluster.DeletionProtection : target.inst.DeletionProtection;
  const [finalSnap, setFinalSnap] = useState(!member);
  const [snapName, setSnapName] = useState(`${name}-final-snapshot`);
  const [retainBackups, setRetainBackups] = useState(false);
  const snapError = finalSnap ? identifierError(snapName) : undefined;
  return (
    <FormModal title={`Delete ${name}?`} submitLabel="Delete" onClose={onClose} disabled={Boolean(protectedDb) || (finalSnap && (!snapName || Boolean(snapError)))}
      onSubmit={async () => {
        const input: Record<string, unknown> = isC ? { DBClusterIdentifier: name } : { DBInstanceIdentifier: name };
        if (!member) {
          input.SkipFinalSnapshot = !finalSnap;
          if (finalSnap) input.FinalDBSnapshotIdentifier = snapName;
          if (!isC) input.DeleteAutomatedBackups = !retainBackups;
        }
        await write(isC ? 'DeleteDBCluster' : 'DeleteDBInstance', input, `Deleting ${name}`);
        onDone();
      }}>
      {protectedDb
        ? <Alert type="warning">Deletion protection is on. Modify the {isC ? 'cluster' : 'DB instance'} to turn it off first.</Alert>
        : <Box>The {isC ? 'cluster' : 'DB instance'} <b>{name}</b> and its data are deleted.</Box>}
      {member && <Box color="text-body-secondary">This instance belongs to cluster {target.inst.DBClusterIdentifier}. Cluster data stays with the cluster.</Box>}
      {!member && !protectedDb && (
        <SpaceBetween size="s">
          <Checkbox checked={finalSnap} onChange={(e) => setFinalSnap(e.detail.checked)}>Create final snapshot</Checkbox>
          {finalSnap && <FormField label="Final snapshot name" errorText={snapError}><Input value={snapName} onChange={(e) => setSnapName(e.detail.value.trim())} /></FormField>}
          {!finalSnap && <Alert type="warning">Without a final snapshot, you can't restore this {isC ? 'cluster' : 'database'} after it's deleted.</Alert>}
          {!isC && <Checkbox checked={retainBackups} onChange={(e) => setRetainBackups(e.detail.checked)}>Retain automated backups</Checkbox>}
        </SpaceBetween>
      )}
    </FormModal>
  );
}

function AddReaderModal({ write, cluster, onClose, onDone }: { write: Svc['write']; cluster: DBCluster; onClose(): void; onDone(): void }) {
  const [name, setName] = useState(`${cluster.DBClusterIdentifier}-instance-${(cluster.DBClusterMembers?.length ?? 0) + 1}`);
  const [cls, setCls] = useState('db.r6g.large');
  const error = identifierError(name);
  return (
    <FormModal title={`Add reader to ${cluster.DBClusterIdentifier}`} submitLabel="Add reader" onClose={onClose} disabled={!name || Boolean(error)}
      onSubmit={async () => {
        await write('CreateDBInstance', { DBInstanceIdentifier: name, DBClusterIdentifier: cluster.DBClusterIdentifier, Engine: cluster.Engine, DBInstanceClass: cls, PubliclyAccessible: false }, `Creating reader ${name}`);
        onDone();
      }}>
      <FormField label="Reader instance identifier" errorText={error}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus /></FormField>
      <FormField label="DB instance class"><Select selectedOption={opt(cls)} options={classOptions(true)} onChange={(e) => setCls(e.detail.selectedOption.value!)} /></FormField>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Create database

type Template = 'production' | 'devtest' | 'free';

function CreateDatabase({ instance, model }: Omit<ServiceViewProps, 'subpath'>) {
  const navigate = useNavigate();
  const svc = useService(instance, 'rds');
  const catalog = useEngineCatalog(svc);
  const subnetGroups = useAsync(() => svc.readAll<{ DBSubnetGroupName: string; VpcId?: string }>('DescribeDBSubnetGroups', {}, 'DBSubnetGroups', 'Marker', 'Marker'), [svc.readAll]);
  const [choiceId, setChoiceId] = useState('postgres');
  const choice = ENGINE_CHOICES.find((c) => c.id === choiceId)!;
  const [edition, setEdition] = useState(choice.editions[0].engine);
  const [version, setVersion] = useState('');
  const [template, setTemplate] = useState<Template>('devtest');
  const [id, setId] = useState('database-1');
  const [user, setUser] = useState(choice.defaultUser);
  const [credMode, setCredMode] = useState<'self' | 'secrets'>('self');
  const [password, setPassword] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [cls, setCls] = useState('db.t3.medium');
  const [storageType, setStorageType] = useState('gp3');
  const [storage, setStorage] = useState('20');
  const [multi, setMulti] = useState(false);
  const [publicAccess, setPublicAccess] = useState(false);
  const [subnetGroup, setSubnetGroup] = useState('default');
  const [port, setPort] = useState(String(choice.defaultPort));
  const [dbName, setDbName] = useState('');
  const [retention, setRetention] = useState('1');
  const [protect, setProtect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [submitted, setSubmitted] = useState(false);

  const versions = useMemo(() => {
    const fromCatalog = (catalog.data ?? []).filter((v) => v.Engine === edition).map((v) => v.EngineVersion);
    const list = fromCatalog.length ? [...fromCatalog].reverse() : FALLBACK_VERSIONS[edition] ?? [];
    return list;
  }, [catalog.data, edition]);
  const effectiveVersion = version && versions.includes(version) ? version : versions[0] ?? '';

  const applyTemplate = (t: Template, aurora = Boolean(choice.aurora)) => {
    setTemplate(t);
    if (t === 'production') { setCls(aurora ? 'db.r6g.large' : 'db.m6g.large'); setMulti(true); setProtect(true); setStorage('100'); setRetention('7'); }
    else if (t === 'devtest') { setCls(aurora ? 'db.r6g.large' : 'db.t3.medium'); setMulti(false); setProtect(false); setStorage('20'); setRetention('1'); }
    else { setCls('db.t3.micro'); setMulti(false); setProtect(false); setStorage('20'); setRetention('1'); setStorageType('gp2'); }
  };
  const selectEngine = (cid: string) => {
    const c = ENGINE_CHOICES.find((x) => x.id === cid)!;
    setChoiceId(cid);
    setEdition(c.editions[0].engine);
    setVersion('');
    setUser(c.defaultUser);
    setPort(String(c.defaultPort));
    const t = template === 'free' && (c.aurora || !['mysql', 'postgres', 'mariadb'].includes(cid)) ? 'devtest' : template;
    applyTemplate(t, Boolean(c.aurora));
  };
  const freeTierOk = !choice.aurora && ['mysql', 'postgres', 'mariadb'].includes(choiceId);

  const idError = identifierError(id) ?? (submitted && !id ? 'Enter an identifier.' : undefined);
  const userError = user && !/^[a-zA-Z][a-zA-Z0-9_]{0,15}$/.test(user) ? '1–16 letters, numbers or underscores, starting with a letter.' : submitted && !user ? 'Enter a master username.' : undefined;
  const pwError = credMode === 'self' && password && (password.length < 8 || /[/"@\s']/.test(password)) ? 'At least 8 printable characters. Can\'t contain / \' " @ or spaces.' : credMode === 'self' && submitted && !password ? 'Enter a password.' : undefined;
  const confirmError = credMode === 'self' && confirmPw !== password && (confirmPw || submitted) ? 'Passwords don\'t match.' : undefined;
  const storageN = Number(storage);
  const storageError = !choice.aurora && (!Number.isInteger(storageN) || storageN < 20 || storageN > 65536) ? 'Enter 20–65,536 GiB.' : undefined;
  const portN = Number(port);
  const portError = !Number.isInteger(portN) || portN < 1150 || portN > 65535 ? 'Enter a port from 1150 to 65535.' : undefined;
  const retentionN = Number(retention);
  const retentionError = !Number.isInteger(retentionN) || retentionN < (choice.aurora ? 1 : 0) || retentionN > 35 ? `Enter ${choice.aurora ? 1 : 0}–35 days.` : undefined;
  const invalid = !id || !user || Boolean(idError || userError || pwError || confirmError || storageError || portError || retentionError) || (credMode === 'self' && !password);

  const submit = async () => {
    setSubmitted(true);
    if (invalid) return;
    setBusy(true);
    setError(undefined);
    try {
      const creds: Record<string, unknown> = credMode === 'secrets' ? { ManageMasterUserPassword: true } : { MasterUserPassword: password };
      const common = { MasterUsername: user, ...creds, Port: portN, DBSubnetGroupName: subnetGroup, BackupRetentionPeriod: retentionN, DeletionProtection: protect };
      if (choice.aurora) {
        await svc.write('CreateDBCluster', {
          DBClusterIdentifier: id, Engine: edition, EngineVersion: effectiveVersion || undefined, ...common, DatabaseName: dbName || undefined,
          ...(cls === 'db.serverless' ? { ServerlessV2ScalingConfiguration: { MinCapacity: 0.5, MaxCapacity: 16 } } : {}),
        });
        await svc.write('CreateDBInstance', { DBInstanceIdentifier: `${id}-instance-1`, DBClusterIdentifier: id, Engine: edition, DBInstanceClass: cls, PubliclyAccessible: publicAccess });
        if (multi) await svc.write('CreateDBInstance', { DBInstanceIdentifier: `${id}-instance-2`, DBClusterIdentifier: id, Engine: edition, DBInstanceClass: cls, PubliclyAccessible: publicAccess });
      } else {
        await svc.write('CreateDBInstance', {
          DBInstanceIdentifier: id, Engine: edition, EngineVersion: effectiveVersion || undefined, DBInstanceClass: cls, AllocatedStorage: storageN, StorageType: storageType,
          MultiAZ: multi, PubliclyAccessible: publicAccess, DBName: dbName || undefined, ...common,
        });
      }
      navigate(`${BASE}/databases`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sgOptions = (subnetGroups.data ?? []).map((g) => ({ value: g.DBSubnetGroupName, label: g.DBSubnetGroupName, description: g.VpcId }));
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Databases', href: `${BASE}/databases` }, { text: 'Create database', href: `${BASE}/create` }]} title="Create database" />}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Form errorText={error}
          actions={<SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" formAction="none" onClick={() => navigate(`${BASE}/databases`)}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={svc.readOnly} disabledReason={READ_ONLY_HINT}>Create database</Button>
          </SpaceBetween>}>
          <SpaceBetween size="l">
            <ReadOnlyAlert readOnly={svc.readOnly} />
            <Container header={<Header variant="h2">Engine options</Header>}>
              <SpaceBetween size="l">
                <FormField label="Engine type" stretch>
                  <Tiles value={choiceId} onChange={(e) => selectEngine(e.detail.value)} columns={4} items={ENGINE_CHOICES.map((c) => ({ value: c.id, label: c.label }))} />
                </FormField>
                {choice.editions.length > 1 && (
                  <FormField label="Edition">
                    <RadioGroup value={edition} onChange={(e) => { setEdition(e.detail.value); setVersion(''); }} items={choice.editions.map((ed) => ({ value: ed.engine, label: ed.label }))} />
                  </FormField>
                )}
                <FormField label="Engine version" description={catalog.error ? 'Showing common versions; DescribeDBEngineVersions failed.' : undefined}>
                  <Select selectedOption={effectiveVersion ? opt(effectiveVersion) : null} options={versions.map(opt)} onChange={(e) => setVersion(e.detail.selectedOption.value!)}
                    statusType={catalog.loading ? 'loading' : 'finished'} filteringType="auto" placeholder="Choose a version" empty="No versions" />
                </FormField>
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h2">Templates</Header>}>
              <Tiles value={template} onChange={(e) => applyTemplate(e.detail.value as Template)} items={[
                { value: 'production', label: 'Production', description: 'High availability and deletion protection.' },
                { value: 'devtest', label: 'Dev/Test', description: 'For development outside a production environment.' },
                { value: 'free', label: 'Free tier', description: 'Single-AZ db.t3.micro with 20 GiB.', disabled: !freeTierOk },
              ]} />
            </Container>
            <Container header={<Header variant="h2">Settings</Header>}>
              <SpaceBetween size="l">
                <FormField label={choice.aurora ? 'DB cluster identifier' : 'DB instance identifier'} description="Unique across your databases in this Region. Stored in lowercase." errorText={idError}>
                  <Input value={id} onChange={(e) => setId(e.detail.value.trim().toLowerCase())} ariaRequired />
                </FormField>
                <FormField label="Master username" errorText={userError}><Input value={user} onChange={(e) => setUser(e.detail.value.trim())} ariaRequired /></FormField>
                <FormField label="Credentials management">
                  <RadioGroup value={credMode} onChange={(e) => setCredMode(e.detail.value as 'self' | 'secrets')} items={[
                    { value: 'secrets', label: 'Managed in AWS Secrets Manager', description: 'RDS generates the password and stores it in Secrets Manager.' },
                    { value: 'self', label: 'Self managed', description: 'Create your own password.' },
                  ]} />
                </FormField>
                {credMode === 'self' && (
                  <ColumnLayout columns={2}>
                    <FormField label="Master password" errorText={pwError} constraintText="At least 8 printable ASCII characters. Can't contain / ' &quot; @ or spaces.">
                      <Input type="password" value={password} onChange={(e) => setPassword(e.detail.value)} autoComplete="new-password" ariaRequired />
                    </FormField>
                    <FormField label="Confirm master password" errorText={confirmError}>
                      <Input type="password" value={confirmPw} onChange={(e) => setConfirmPw(e.detail.value)} autoComplete="new-password" ariaRequired />
                    </FormField>
                  </ColumnLayout>
                )}
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h2">Instance configuration</Header>}>
              <FormField label="DB instance class">
                <Select selectedOption={opt(cls)} options={classOptions(Boolean(choice.aurora))} onChange={(e) => setCls(e.detail.selectedOption.value!)} filteringType="auto" disabled={template === 'free'} />
              </FormField>
            </Container>
            {!choice.aurora && (
              <Container header={<Header variant="h2">Storage</Header>}>
                <ColumnLayout columns={2}>
                  <FormField label="Storage type">
                    <Select selectedOption={opt(storageType)} options={[{ value: 'gp3', label: 'General Purpose SSD (gp3)' }, { value: 'gp2', label: 'General Purpose SSD (gp2)' }, { value: 'io1', label: 'Provisioned IOPS SSD (io1)' }]}
                      onChange={(e) => setStorageType(e.detail.selectedOption.value!)} />
                  </FormField>
                  <FormField label="Allocated storage (GiB)" errorText={storageError}><Input type="number" value={storage} onChange={(e) => setStorage(e.detail.value)} /></FormField>
                </ColumnLayout>
              </Container>
            )}
            <Container header={<Header variant="h2">Availability and durability</Header>}>
              <RadioGroup value={multi ? 'multi' : 'single'} onChange={(e) => setMulti(e.detail.value === 'multi')} items={choice.aurora ? [
                { value: 'single', label: 'Don\'t create an Aurora Replica' },
                { value: 'multi', label: 'Create an Aurora Replica in a different AZ', description: 'Adds a reader instance for failover.' },
              ] : [
                { value: 'single', label: 'Single-AZ DB instance', description: 'One DB instance with no standby.', disabled: template === 'free' },
                { value: 'multi', label: 'Multi-AZ DB instance', description: 'A primary with a standby in a different AZ.', disabled: template === 'free' },
              ]} />
            </Container>
            <Container header={<Header variant="h2">Connectivity</Header>}>
              <SpaceBetween size="l">
                <FormField label="DB subnet group" errorText={subnetGroups.error?.message}>
                  <Select selectedOption={sgOptions.find((o) => o.value === subnetGroup) ?? opt(subnetGroup)} options={sgOptions} onChange={(e) => setSubnetGroup(e.detail.selectedOption.value!)} statusType={subnetGroups.loading ? 'loading' : 'finished'} />
                </FormField>
                <FormField label="Public access">
                  <RadioGroup value={publicAccess ? 'yes' : 'no'} onChange={(e) => setPublicAccess(e.detail.value === 'yes')} items={[
                    { value: 'yes', label: 'Yes', description: 'Resources outside the VPC can connect.' },
                    { value: 'no', label: 'No', description: 'Only resources inside the VPC can connect.' },
                  ]} />
                </FormField>
                <FormField label="Database port" errorText={portError}><Input type="number" value={port} onChange={(e) => setPort(e.detail.value)} /></FormField>
              </SpaceBetween>
            </Container>
            <Container>
              <ExpandableSection headerText="Additional configuration" variant="footer">
                <SpaceBetween size="l">
                  <FormField label={<span>Initial database name <i>- optional</i></span>} description="If empty, RDS doesn't create a database.">
                    <Input value={dbName} onChange={(e) => setDbName(e.detail.value.trim())} />
                  </FormField>
                  <FormField label="Backup retention period (days)" errorText={retentionError}><Input type="number" value={retention} onChange={(e) => setRetention(e.detail.value)} /></FormField>
                  <Checkbox checked={protect} onChange={(e) => setProtect(e.detail.checked)} description="Prevents the database from being deleted by accident.">Enable deletion protection</Checkbox>
                </SpaceBetween>
              </ExpandableSection>
            </Container>
          </SpaceBetween>
        </Form>
      </form>
    </ContentLayout>
  );
}

// ---------------------------------------------------------------------------
// Detail pages

function Connectivity({ engine, host, port, user, db, extra, reader }: { engine?: string; host?: string; port?: number; user?: string; db?: string; extra: Array<{ label: string; value: ReactNode }>; reader?: { host?: string; port?: number } }) {
  return (
    <SpaceBetween size="l">
      <Container header={<Header variant="h2">Connectivity &amp; security</Header>}>
        <KeyValuePairs columns={3} items={[
          { label: reader ? 'Writer endpoint' : 'Endpoint', value: host ? <Copyable text={host} /> : 'Not available yet' },
          ...(reader ? [{ label: 'Reader endpoint', value: reader.host ? <Copyable text={reader.host} /> : '—' }, { label: 'Reader port', value: reader.port ?? '—' }] : []),
          { label: 'Port', value: port ? <Copyable text={port} /> : '—' },
          ...extra,
        ]} />
      </Container>
      {host && (
        <Container header={<Header variant="h2" description="Your client prompts for the master password. The emulator listens on the endpoint above.">Connect</Header>}>
          <Code language="sh" content={connectionSnippet(engine, host, port, user, db)} />
        </Container>
      )}
    </SpaceBetween>
  );
}

function InstanceDetail({ instance, model, id }: Omit<ServiceViewProps, 'subpath'> & { id: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const svc = useService(instance, 'rds');
  const db = useAsync(() => svc.read<{ DBInstances?: DBInstance[] }>('DescribeDBInstances', { DBInstanceIdentifier: id }).then((r) => r.DBInstances?.[0]), [svc.read, id]);
  const i = db.data;
  usePoll(isTransitional(i?.DBInstanceStatus), db.reload, db.data);
  const tab = params.get('tab') ?? 'connectivity';
  const trail = [{ text: 'Databases', href: `${BASE}/databases` }, ...(i?.DBClusterIdentifier ? [{ text: i.DBClusterIdentifier, href: `${BASE}/clusters/${encodeURIComponent(i.DBClusterIdentifier)}` }] : []), { text: id, href: `${BASE}/databases/${encodeURIComponent(id)}` }];
  const pending = i?.PendingModifiedValues ? Object.entries(i.PendingModifiedValues).filter(([k]) => k !== 'MasterUserPassword') : [];
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={trail} title={id}
      actions={i && <DbActions instance={instance} target={{ kind: 'instance', inst: i }} onChanged={db.reload} onDeleted={() => navigate(`${BASE}/databases`)} />} />}>
      {db.error ? <ErrorAlert error={db.error} onRetry={db.reload} /> : !i ? <Box padding="l"><StatusIndicator type="loading">Loading</StatusIndicator></Box> : (
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={svc.readOnly} />
          {pending.length > 0 && <Alert type="info" header="Pending modifications">{pending.map(([k, v]) => `${k}: ${String(v)}`).join(' · ')}. They apply at the next maintenance window or reboot.</Alert>}
          <Container header={<Header variant="h2">Summary</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'DB identifier', value: i.DBInstanceIdentifier },
              { label: 'Status', value: <Status value={i.DBInstanceStatus} /> },
              { label: 'Role', value: i.DBClusterIdentifier ? <>Cluster member of <InternalLink to={`${BASE}/clusters/${encodeURIComponent(i.DBClusterIdentifier)}`}>{i.DBClusterIdentifier}</InternalLink></> : instanceRole(i, []) },
              { label: 'Engine', value: `${engineLabel(i.Engine)} ${i.EngineVersion ?? ''}` },
              { label: 'Class', value: i.DBInstanceClass ?? '—' },
              { label: 'Region & AZ', value: i.AvailabilityZone ?? instance.region },
              { label: 'Multi-AZ', value: yesNo(i.MultiAZ) },
              { label: 'Created', value: formatDateTime(i.InstanceCreateTime) },
            ]} />
          </Container>
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            {
              id: 'connectivity', label: 'Connectivity & security', content: (
                <Connectivity engine={i.Engine} host={i.Endpoint?.Address} port={i.Endpoint?.Port} user={i.MasterUsername} db={i.DBName} extra={[
                  { label: 'Availability Zone', value: i.AvailabilityZone ?? '—' },
                  { label: 'VPC', value: i.DBSubnetGroup?.VpcId ?? '—' },
                  { label: 'Subnet group', value: i.DBSubnetGroup?.DBSubnetGroupName ?? '—' },
                  { label: 'Subnets', value: i.DBSubnetGroup?.Subnets?.map((s) => s.SubnetIdentifier).join(', ') || '—' },
                  { label: 'Publicly accessible', value: yesNo(i.PubliclyAccessible) },
                  { label: 'VPC security groups', value: i.VpcSecurityGroups?.map((g) => `${g.VpcSecurityGroupId} (${g.Status ?? 'active'})`).join(', ') || '—' },
                  { label: 'Certificate authority', value: i.CACertificateIdentifier ?? '—' },
                  { label: 'Network type', value: i.NetworkType ?? '—' },
                ]} />
              ),
            },
            {
              id: 'configuration', label: 'Configuration', content: (
                <SpaceBetween size="l">
                  <Container header={<Header variant="h2">Configuration</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'DB instance ID', value: i.DBInstanceIdentifier },
                      { label: 'Engine version', value: i.EngineVersion ?? '—' },
                      { label: 'DB name', value: i.DBName ?? '—' },
                      { label: 'License model', value: i.LicenseModel ?? '—' },
                      { label: 'Instance class', value: i.DBInstanceClass ?? '—' },
                      { label: 'Storage type', value: i.StorageType ?? '—' },
                      { label: 'Storage', value: i.AllocatedStorage !== undefined ? `${i.AllocatedStorage} GiB` : '—' },
                      { label: 'Encryption', value: i.StorageEncrypted ? 'Enabled' : 'Not enabled' },
                      { label: 'Parameter group', value: i.DBParameterGroups?.map((p) => `${p.DBParameterGroupName} (${p.ParameterApplyStatus ?? ''})`).join(', ') || '—' },
                      { label: 'Option groups', value: i.OptionGroupMemberships?.map((o) => o.OptionGroupName).join(', ') || '—' },
                      { label: 'Master username', value: i.MasterUsername ?? '—' },
                      { label: 'Master credentials', value: i.MasterUserSecret?.SecretArn ? <Mono>{i.MasterUserSecret.SecretArn}</Mono> : 'Self managed' },
                      { label: 'Backup retention', value: i.BackupRetentionPeriod !== undefined ? `${i.BackupRetentionPeriod} day${i.BackupRetentionPeriod === 1 ? '' : 's'}` : '—' },
                      { label: 'Backup window', value: i.PreferredBackupWindow ?? '—' },
                      { label: 'Maintenance window', value: i.PreferredMaintenanceWindow ?? '—' },
                      { label: 'Auto minor version upgrade', value: yesNo(i.AutoMinorVersionUpgrade) },
                      { label: 'IAM DB authentication', value: i.IAMDatabaseAuthenticationEnabled ? 'Enabled' : 'Not enabled' },
                      { label: 'Deletion protection', value: i.DeletionProtection ? 'Enabled' : 'Disabled' },
                      { label: 'ARN', value: <Copyable text={i.DBInstanceArn} /> },
                      { label: 'Resource ID', value: <Mono>{i.DbiResourceId ?? '—'}</Mono> },
                    ]} />
                  </Container>
                  <ExpandableSection headerText="DescribeDBInstances response" variant="container"><JsonCode value={i} /></ExpandableSection>
                </SpaceBetween>
              ),
            },
            {
              id: 'snapshots', label: 'Snapshots', content: i.DBClusterIdentifier
                ? <Alert type="info">Snapshots of cluster members are taken at the cluster level. See <InternalLink to={`${BASE}/clusters/${encodeURIComponent(i.DBClusterIdentifier)}?tab=snapshots`}>{i.DBClusterIdentifier}</InternalLink>.</Alert>
                : <Snapshots instance={instance} dbInstance={i.DBInstanceIdentifier} />,
            },
            { id: 'tags', label: 'Tags', content: i.DBInstanceArn ? <TagsPanel instance={instance} arn={i.DBInstanceArn} /> : null },
          ]} />
        </SpaceBetween>
      )}
    </ContentLayout>
  );
}

function ClusterDetail({ instance, model, id }: Omit<ServiceViewProps, 'subpath'> & { id: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const svc = useService(instance, 'rds');
  const data = useAsync(async () => {
    const [c, members] = await Promise.all([
      svc.read<{ DBClusters?: DBCluster[] }>('DescribeDBClusters', { DBClusterIdentifier: id }).then((r) => r.DBClusters?.[0]),
      svc.readAll<DBInstance>('DescribeDBInstances', { Filters: [{ Name: 'db-cluster-id', Values: [id] }] }, 'DBInstances', 'Marker', 'Marker').catch(() => [] as DBInstance[]),
    ]);
    return { c, members: members.filter((m) => m.DBClusterIdentifier === id) };
  }, [svc.read, svc.readAll, id]);
  const c = data.data?.c;
  const members = data.data?.members ?? [];
  usePoll(isTransitional(c?.Status) || members.some((m) => isTransitional(m.DBInstanceStatus)), data.reload, data.data);
  const tab = params.get('tab') ?? 'connectivity';
  const writer = hostPort(c?.Endpoint, c?.Port);
  const reader = hostPort(c?.ReaderEndpoint, c?.Port);
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Databases', href: `${BASE}/databases` }, { text: id, href: `${BASE}/clusters/${encodeURIComponent(id)}` }]} title={id}
      actions={c && <DbActions instance={instance} target={{ kind: 'cluster', cluster: c }} onChanged={data.reload} onDeleted={() => navigate(`${BASE}/databases`)} />} />}>
      {data.error ? <ErrorAlert error={data.error} onRetry={data.reload} /> : !data.data ? <Box padding="l"><StatusIndicator type="loading">Loading</StatusIndicator></Box> : !c ? <ErrorAlert header="Not found" error={`Cluster ${id} doesn't exist.`} /> : (
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={svc.readOnly} />
          <Container header={<Header variant="h2">Summary</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'DB cluster identifier', value: c.DBClusterIdentifier },
              { label: 'Status', value: <Status value={c.Status} /> },
              { label: 'Role', value: 'Regional cluster' },
              { label: 'Engine', value: `${engineLabel(c.Engine)} ${c.EngineVersion ?? ''}` },
              { label: 'Instances', value: String(members.length) },
              { label: 'Region', value: instance.region },
              { label: 'Capacity type', value: c.EngineMode === 'serverless' ? 'Serverless v1' : 'Provisioned' },
              { label: 'Created', value: formatDateTime(c.ClusterCreateTime) },
            ]} />
          </Container>
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            {
              id: 'connectivity', label: 'Connectivity & security', content: (
                <Connectivity engine={c.Engine} host={writer.host} port={writer.port} user={c.MasterUsername} db={c.DatabaseName} reader={reader} extra={[
                  { label: 'Subnet group', value: c.DBSubnetGroup ?? '—' },
                  { label: 'VPC security groups', value: c.VpcSecurityGroups?.map((g) => g.VpcSecurityGroupId).join(', ') || '—' },
                  { label: 'Availability Zones', value: c.AvailabilityZones?.join(', ') || '—' },
                ]} />
              ),
            },
            {
              id: 'instances', label: 'Instances', content: (
                <Table variant="container" items={members} trackBy="DBInstanceIdentifier"
                  header={<Header variant="h2" counter={`(${members.length})`}>DB instances</Header>}
                  empty={<EmptyState title="No instances">Add a reader from Actions to make the cluster usable.</EmptyState>}
                  columnDefinitions={[
                    { id: 'id', header: 'DB identifier', cell: (m) => <InternalLink to={`${BASE}/databases/${encodeURIComponent(m.DBInstanceIdentifier)}`}>{m.DBInstanceIdentifier}</InternalLink> },
                    { id: 'role', header: 'Role', cell: (m) => instanceRole(m, [c]) },
                    { id: 'status', header: 'Status', cell: (m) => <Status value={m.DBInstanceStatus} /> },
                    { id: 'class', header: 'Size', cell: (m) => m.DBInstanceClass ?? '—' },
                    { id: 'az', header: 'AZ', cell: (m) => m.AvailabilityZone ?? '—' },
                    { id: 'endpoint', header: 'Endpoint', cell: (m) => <Mono>{m.Endpoint?.Address ? `${m.Endpoint.Address}:${m.Endpoint.Port ?? ''}` : '—'}</Mono> },
                  ]} />
              ),
            },
            {
              id: 'configuration', label: 'Configuration', content: (
                <SpaceBetween size="l">
                  <Container header={<Header variant="h2">Configuration</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'Engine version', value: c.EngineVersion ?? '—' },
                      { label: 'Database name', value: c.DatabaseName ?? '—' },
                      { label: 'Cluster parameter group', value: c.DBClusterParameterGroup ?? '—' },
                      { label: 'Master username', value: c.MasterUsername ?? '—' },
                      { label: 'Master credentials', value: c.MasterUserSecret?.SecretArn ? <Mono>{c.MasterUserSecret.SecretArn}</Mono> : 'Self managed' },
                      { label: 'Encryption', value: c.StorageEncrypted ? 'Enabled' : 'Not enabled' },
                      { label: 'Backup retention', value: c.BackupRetentionPeriod !== undefined ? `${c.BackupRetentionPeriod} day${c.BackupRetentionPeriod === 1 ? '' : 's'}` : '—' },
                      { label: 'Backup window', value: c.PreferredBackupWindow ?? '—' },
                      { label: 'Maintenance window', value: c.PreferredMaintenanceWindow ?? '—' },
                      { label: 'Deletion protection', value: c.DeletionProtection ? 'Enabled' : 'Disabled' },
                      { label: 'ARN', value: <Copyable text={c.DBClusterArn} /> },
                      { label: 'Resource ID', value: <Mono>{c.DbClusterResourceId ?? '—'}</Mono> },
                    ]} />
                  </Container>
                  <ExpandableSection headerText="DescribeDBClusters response" variant="container"><JsonCode value={c} /></ExpandableSection>
                </SpaceBetween>
              ),
            },
            { id: 'snapshots', label: 'Snapshots', content: <Snapshots instance={instance} dbCluster={c.DBClusterIdentifier} /> },
            { id: 'tags', label: 'Tags', content: c.DBClusterArn ? <TagsPanel instance={instance} arn={c.DBClusterArn} /> : null },
          ]} />
        </SpaceBetween>
      )}
    </ContentLayout>
  );
}

function TagsPanel({ instance, arn }: { instance: Instance; arn: string }) {
  const { read, write, readOnly } = useService(instance, 'rds');
  const tags = useAsync(() => read<{ TagList?: Tag[] }>('ListTagsForResource', { ResourceName: arn }).then((r) => r.TagList ?? []), [read, arn]);
  const [editing, setEditing] = useState(false);
  return (
    <>
      <Table variant="container" items={tags.data ?? []} loading={tags.loading && !tags.data} loadingText="Loading tags" trackBy="Key"
        header={<Header variant="h2" counter={tags.data ? `(${tags.data.length})` : undefined}
          actions={<Button disabled={readOnly || !tags.data} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => setEditing(true)}>Manage tags</Button>}>Tags</Header>}
        empty={tags.error ? <ErrorAlert error={tags.error} onRetry={tags.reload} /> : <EmptyState title="No tags">No tags are associated with this resource.</EmptyState>}
        columnDefinitions={[{ id: 'k', header: 'Key', cell: (t) => t.Key }, { id: 'v', header: 'Value', cell: (t) => t.Value || '—' }]} />
      {editing && tags.data && <ManageTagsModal initial={tags.data} onClose={() => setEditing(false)}
        onSave={async (next) => {
          const removed = tags.data!.filter((t) => !next.some((n) => n.Key === t.Key)).map((t) => t.Key);
          const changed = next.filter((n) => !tags.data!.some((t) => t.Key === n.Key && (t.Value ?? '') === (n.Value ?? '')));
          if (removed.length) await write('RemoveTagsFromResource', { ResourceName: arn, TagKeys: removed });
          if (changed.length) await write('AddTagsToResource', { ResourceName: arn, Tags: changed });
          tags.reload();
        }} />}
    </>
  );
}

function ManageTagsModal({ initial, onSave, onClose }: { initial: Tag[]; onSave(tags: Tag[]): Promise<void>; onClose(): void }) {
  const [items, setItems] = useState<Tag[]>(initial.map((t) => ({ Key: t.Key, Value: t.Value ?? '' })));
  const update = (i: number, patch: Partial<Tag>) => setItems((prev) => prev.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const dupe = (k: string) => items.filter((t) => t.Key === k).length > 1;
  const invalid = items.some((t) => !t.Key.trim() || dupe(t.Key));
  return (
    <FormModal title="Manage tags" submitLabel="Save changes" size="large" onClose={onClose} disabled={invalid} onSubmit={() => onSave(items.map((t) => ({ Key: t.Key.trim(), Value: t.Value })))}>
      <AttributeEditor
        items={items}
        addButtonText="Add new tag"
        removeButtonText="Remove"
        empty="No tags associated with the resource."
        onAddButtonClick={() => setItems((prev) => [...prev, { Key: '', Value: '' }])}
        onRemoveButtonClick={(e) => setItems((prev) => prev.filter((_, i) => i !== e.detail.itemIndex))}
        definition={[
          { label: 'Key', control: (t, i) => <Input value={t.Key} onChange={(e) => update(i, { Key: e.detail.value })} placeholder="Enter key" />, errorText: (t) => (dupe(t.Key) ? 'Keys must be unique.' : undefined) },
          { label: <span>Value <i>- optional</i></span>, control: (t, i) => <Input value={t.Value ?? ''} onChange={(e) => update(i, { Value: e.detail.value })} placeholder="Enter value" /> },
        ]}
      />
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Snapshots

type SnapRow =
  | { id: string; kind: 'instance'; s: DBSnapshot }
  | { id: string; kind: 'cluster'; s: DBClusterSnapshot };

function snapName(r: SnapRow) { return r.kind === 'instance' ? r.s.DBSnapshotIdentifier : r.s.DBClusterSnapshotIdentifier; }
function snapSource(r: SnapRow) { return r.kind === 'instance' ? r.s.DBInstanceIdentifier : r.s.DBClusterIdentifier; }

function Snapshots({ instance, dbInstance, dbCluster }: { instance: Instance; dbInstance?: string; dbCluster?: string }) {
  const svc = useService(instance, 'rds');
  const [confirmNode, confirm] = useConfirm();
  const [type, setType] = useState('manual');
  const [selected, setSelected] = useState<SnapRow[]>([]);
  const [taking, setTaking] = useState(false);
  const [restoring, setRestoring] = useState<SnapRow>();
  const snaps = useAsync(async () => {
    const [inst, cl] = await Promise.all([
      dbCluster ? Promise.resolve([] as DBSnapshot[]) : svc.readAll<DBSnapshot>('DescribeDBSnapshots', dbInstance ? { DBInstanceIdentifier: dbInstance } : {}, 'DBSnapshots', 'Marker', 'Marker'),
      dbInstance ? Promise.resolve([] as DBClusterSnapshot[]) : svc.readAll<DBClusterSnapshot>('DescribeDBClusterSnapshots', dbCluster ? { DBClusterIdentifier: dbCluster } : {}, 'DBClusterSnapshots', 'Marker', 'Marker').catch(() => [] as DBClusterSnapshot[]),
    ]);
    return [
      ...inst.map((s): SnapRow => ({ id: `db:${s.DBSnapshotIdentifier}`, kind: 'instance', s })),
      ...cl.map((s): SnapRow => ({ id: `cluster:${s.DBClusterSnapshotIdentifier}`, kind: 'cluster', s })),
    ];
  }, [svc.readAll, dbInstance, dbCluster]);
  usePoll(snaps.data?.some((r) => r.s.Status === 'creating' || r.s.Status === 'deleting' || r.s.Status === 'copying'), snaps.reload, snaps.data);
  const shown = snaps.data?.filter((r) => (type === 'manual' ? r.s.SnapshotType === 'manual' : r.s.SnapshotType !== 'manual'));
  const sel = selected[0] && shown?.find((r) => r.id === selected[0].id);
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  const items: ButtonDropdownProps.Item[] = [
    { id: 'restore', text: 'Restore snapshot', disabled: Boolean(ro) || !sel || sel.s.Status !== 'available', disabledReason: ro ?? (!sel ? 'Select a snapshot.' : 'Only available snapshots can be restored.') },
    { id: 'delete', text: 'Delete snapshot', disabled: Boolean(ro) || !sel || sel.s.SnapshotType !== 'manual', disabledReason: ro ?? (!sel ? 'Select a snapshot.' : 'System snapshots are removed when their retention period ends.') },
  ];
  return (
    <>
      {confirmNode}
      <SpaceBetween size="s">
        <SegmentedControl selectedId={type} onChange={(e) => { setType(e.detail.selectedId); setSelected([]); }} label="Snapshot type" options={[{ id: 'manual', text: 'Manual' }, { id: 'system', text: 'System' }]} />
        <ResourceTable<SnapRow>
          variant="container"
          title={type === 'manual' ? 'Manual snapshots' : 'System snapshots'}
          items={shown}
          loading={snaps.loading}
          error={snaps.error}
          onRefresh={snaps.reload}
          trackBy="id"
          selectionType="single"
          selectedItems={sel ? [sel] : []}
          onSelectionChange={setSelected}
          filterPlaceholder="Filter snapshots"
          getText={(r) => `${snapName(r)} ${snapSource(r) ?? ''} ${r.s.Engine ?? ''}`}
          emptyTitle={type === 'manual' ? 'No manual snapshots' : 'No system snapshots'}
          emptyBody={type === 'manual' ? 'Take a snapshot to keep a copy of a database.' : 'Automated backups appear here.'}
          actions={<>
            <ButtonDropdown items={items} onItemClick={(e) => {
              if (!sel) return;
              if (e.detail.id === 'restore') setRestoring(sel);
              else confirm({
                title: `Delete snapshot ${snapName(sel)}?`, body: 'The snapshot is permanently deleted.',
                onConfirm: async () => {
                  if (sel.kind === 'instance') await svc.write('DeleteDBSnapshot', { DBSnapshotIdentifier: sel.s.DBSnapshotIdentifier }, `Deleting ${snapName(sel)}`);
                  else await svc.write('DeleteDBClusterSnapshot', { DBClusterSnapshotIdentifier: sel.s.DBClusterSnapshotIdentifier }, `Deleting ${snapName(sel)}`);
                  setSelected([]);
                  snaps.reload();
                },
              });
            }}>Actions</ButtonDropdown>
            <Button variant="primary" disabled={Boolean(ro)} disabledReason={ro} onClick={() => setTaking(true)}>Take snapshot</Button>
          </>}
          columns={[
            { id: 'name', header: 'Snapshot name', sortingComparator: (a, b) => snapName(a).localeCompare(snapName(b)), cell: snapName },
            { id: 'source', header: 'DB instance or cluster', cell: (r) => {
              const src = snapSource(r);
              if (!src) return '—';
              return <InternalLink to={`${BASE}/${r.kind === 'instance' ? 'databases' : 'clusters'}/${encodeURIComponent(src)}`}>{src}</InternalLink>;
            } },
            { id: 'time', header: 'Snapshot creation time', sortingComparator: (a, b) => (a.s.SnapshotCreateTime ?? '').localeCompare(b.s.SnapshotCreateTime ?? ''), cell: (r) => formatDateTime(r.s.SnapshotCreateTime) },
            { id: 'status', header: 'Status', cell: (r) => <Status value={r.s.Status} /> },
            { id: 'progress', header: 'Progress', cell: (r) => (r.s.PercentProgress !== undefined ? `${r.s.PercentProgress}%` : '—') },
            { id: 'engine', header: 'Engine', cell: (r) => engineLabel(r.s.Engine) },
            { id: 'storage', header: 'Allocated storage', cell: (r) => (r.s.AllocatedStorage !== undefined ? `${r.s.AllocatedStorage} GiB` : '—') },
          ]}
        />
      </SpaceBetween>
      {taking && <TakeSnapshotModal instance={instance} fixed={dbInstance ? { kind: 'instance', id: dbInstance } : dbCluster ? { kind: 'cluster', id: dbCluster } : undefined}
        onClose={() => setTaking(false)} onDone={() => { setType('manual'); snaps.reload(); }} />}
      {restoring && <RestoreSnapshotModal write={svc.write} snap={restoring} onClose={() => setRestoring(undefined)} onDone={snaps.reload} />}
    </>
  );
}

function TakeSnapshotModal({ instance, fixed, onClose, onDone }: { instance: Instance; fixed?: { kind: 'instance' | 'cluster'; id: string }; onClose(): void; onDone(): void }) {
  const svc = useService(instance, 'rds');
  const dbs = useDatabases(svc);
  const [source, setSource] = useState(fixed ? `${fixed.kind}:${fixed.id}` : '');
  const [name, setName] = useState('');
  const error = identifierError(name);
  const options: SelectProps.Options = [
    { label: 'DB instances', options: (dbs.data?.instances ?? []).filter((i) => !i.DBClusterIdentifier).map((i) => ({ value: `instance:${i.DBInstanceIdentifier}`, label: i.DBInstanceIdentifier, description: engineLabel(i.Engine), disabled: i.DBInstanceStatus !== 'available' })) },
    { label: 'DB clusters', options: (dbs.data?.clusters ?? []).map((c) => ({ value: `cluster:${c.DBClusterIdentifier}`, label: c.DBClusterIdentifier, description: engineLabel(c.Engine), disabled: c.Status !== 'available' })) },
  ];
  const [kind, id] = source.split(/:(.*)/s);
  return (
    <FormModal title="Take snapshot" submitLabel="Take snapshot" onClose={onClose} disabled={!source || !name || Boolean(error)}
      onSubmit={async () => {
        if (kind === 'cluster') await svc.write('CreateDBClusterSnapshot', { DBClusterIdentifier: id, DBClusterSnapshotIdentifier: name }, `Creating snapshot ${name}`);
        else await svc.write('CreateDBSnapshot', { DBInstanceIdentifier: id, DBSnapshotIdentifier: name }, `Creating snapshot ${name}`);
        onDone();
      }}>
      <FormField label="DB instance or cluster">
        <Select selectedOption={source ? { value: source, label: id } : null} options={options} onChange={(e) => setSource(e.detail.selectedOption.value!)} disabled={Boolean(fixed)}
          placeholder="Choose a database" statusType={dbs.loading ? 'loading' : 'finished'} empty="No databases" />
      </FormField>
      <FormField label="Snapshot name" errorText={error}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} /></FormField>
    </FormModal>
  );
}

function RestoreSnapshotModal({ write, snap, onClose, onDone }: { write: Svc['write']; snap: SnapRow; onClose(): void; onDone(): void }) {
  const navigate = useNavigate();
  const isC = snap.kind === 'cluster';
  const [id, setId] = useState(`${snapSource(snap) ?? 'restored'}-restored`);
  const [cls, setCls] = useState(isC ? 'db.r6g.large' : 'db.t3.medium');
  const error = identifierError(id);
  return (
    <FormModal title={`Restore ${snapName(snap)}`} submitLabel="Restore" onClose={onClose} disabled={!id || Boolean(error)}
      description={isC ? 'Creates a new cluster with one writer instance. Public access is off.' : 'Creates a new DB instance from the snapshot. Public access is off.'}
      onSubmit={async () => {
        if (isC) {
          await write('RestoreDBClusterFromSnapshot', { DBClusterIdentifier: id, SnapshotIdentifier: snap.s.DBClusterSnapshotIdentifier, Engine: snap.s.Engine });
          await write('CreateDBInstance', { DBInstanceIdentifier: `${id}-instance-1`, DBClusterIdentifier: id, Engine: snap.s.Engine, DBInstanceClass: cls, PubliclyAccessible: false }, `Restoring ${id}`);
        } else {
          await write('RestoreDBInstanceFromDBSnapshot', { DBInstanceIdentifier: id, DBSnapshotIdentifier: snap.s.DBSnapshotIdentifier, DBInstanceClass: cls, PubliclyAccessible: false }, `Restoring ${id}`);
        }
        onDone();
        navigate(`${BASE}/databases`);
      }}>
      <FormField label={isC ? 'DB cluster identifier' : 'DB instance identifier'} errorText={error}><Input value={id} onChange={(e) => setId(e.detail.value.trim().toLowerCase())} autoFocus /></FormField>
      <FormField label="DB instance class"><Select selectedOption={opt(cls)} options={classOptions(isC)} onChange={(e) => setCls(e.detail.selectedOption.value!)} filteringType="auto" /></FormField>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Parameter groups

interface ParamGroup { name: string; family?: string; description?: string; cluster: boolean; arn?: string }
interface Parameter { ParameterName: string; ParameterValue?: string; Description?: string; Source?: string; ApplyType?: string; DataType?: string; AllowedValues?: string; IsModifiable?: boolean; ApplyMethod?: string }

function ParameterGroups({ instance }: { instance: Instance }) {
  const navigate = useNavigate();
  const svc = useService(instance, 'rds');
  const [confirmNode, confirm] = useConfirm();
  const [selected, setSelected] = useState<ParamGroup[]>([]);
  const [creating, setCreating] = useState(false);
  const groups = useAsync(async () => {
    const [db, cl] = await Promise.all([
      svc.readAll<{ DBParameterGroupName: string; DBParameterGroupFamily?: string; Description?: string; DBParameterGroupArn?: string }>('DescribeDBParameterGroups', {}, 'DBParameterGroups', 'Marker', 'Marker'),
      svc.readAll<{ DBClusterParameterGroupName: string; DBParameterGroupFamily?: string; Description?: string; DBClusterParameterGroupArn?: string }>('DescribeDBClusterParameterGroups', {}, 'DBClusterParameterGroups', 'Marker', 'Marker').catch(() => []),
    ]);
    return [
      ...db.map((g): ParamGroup => ({ name: g.DBParameterGroupName, family: g.DBParameterGroupFamily, description: g.Description, cluster: false, arn: g.DBParameterGroupArn })),
      ...cl.map((g): ParamGroup => ({ name: g.DBClusterParameterGroupName, family: g.DBParameterGroupFamily, description: g.Description, cluster: true, arn: g.DBClusterParameterGroupArn })),
    ];
  }, [svc.readAll]);
  const key = (g: ParamGroup) => `${g.cluster ? 'cluster' : 'db'}:${g.name}`;
  const sel = selected[0];
  const href = (g: ParamGroup) => `${BASE}/parameter-groups/${g.cluster ? 'cluster' : 'db'}/${encodeURIComponent(g.name)}`;
  const isDefault = (g: ParamGroup) => g.name.startsWith('default.') || g.name.startsWith('default:');
  return (
    <>
      {confirmNode}
      <ResourceTable<ParamGroup & { key: string }>
        variant="container"
        title="Parameter groups"
        items={groups.data?.map((g) => ({ ...g, key: key(g) }))}
        loading={groups.loading}
        error={groups.error}
        onRefresh={groups.reload}
        trackBy="key"
        selectionType="single"
        selectedItems={sel ? [{ ...sel, key: key(sel) }] : []}
        onSelectionChange={(s) => setSelected(s)}
        filterPlaceholder="Filter parameter groups"
        getText={(g) => `${g.name} ${g.family ?? ''} ${g.description ?? ''}`}
        emptyTitle="No parameter groups"
        actions={<>
          <Button disabled={svc.readOnly || !sel || isDefault(sel)} disabledReason={svc.readOnly ? READ_ONLY_HINT : sel && isDefault(sel) ? 'Default parameter groups can\'t be deleted.' : undefined}
            onClick={() => sel && confirm({
              title: `Delete parameter group ${sel.name}?`, body: 'Databases that use it must be moved to another group first.',
              onConfirm: async () => {
                if (sel.cluster) await svc.write('DeleteDBClusterParameterGroup', { DBClusterParameterGroupName: sel.name }, `Deleted ${sel.name}`);
                else await svc.write('DeleteDBParameterGroup', { DBParameterGroupName: sel.name }, `Deleted ${sel.name}`);
                setSelected([]);
                groups.reload();
              },
            })}>Delete</Button>
          <Button variant="primary" disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create parameter group</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', sortingField: 'name', cell: (g) => <InternalLink to={href(g)}>{g.name}</InternalLink> },
          { id: 'family', header: 'Family', sortingField: 'family', cell: (g) => g.family ?? '—' },
          { id: 'type', header: 'Type', cell: (g) => (g.cluster ? 'DB cluster parameter group' : 'DB parameter group') },
          { id: 'desc', header: 'Description', cell: (g) => g.description ?? '—' },
        ]}
      />
      {creating && <CreateParamGroupModal instance={instance} onClose={() => setCreating(false)} onDone={(g) => { groups.reload(); navigate(href(g)); }} />}
    </>
  );
}

function CreateParamGroupModal({ instance, onClose, onDone }: { instance: Instance; onClose(): void; onDone(g: ParamGroup): void }) {
  const svc = useService(instance, 'rds');
  const catalog = useEngineCatalog(svc);
  const [cluster, setCluster] = useState(false);
  const [family, setFamily] = useState('');
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const families = useMemo(() => [...new Set((catalog.data ?? []).map((v) => v.DBParameterGroupFamily).filter((f): f is string => Boolean(f)))]
    .filter((f) => !cluster || f.startsWith('aurora')).sort(), [catalog.data, cluster]);
  const nameError = name && !/^[a-zA-Z](?!.*--)[a-zA-Z0-9-]{0,254}$/.test(name) ? 'Letters, numbers and hyphens, starting with a letter.' : undefined;
  return (
    <FormModal title="Create parameter group" submitLabel="Create" onClose={onClose} disabled={!family || !name || !desc || Boolean(nameError)}
      onSubmit={async () => {
        if (cluster) await svc.write('CreateDBClusterParameterGroup', { DBClusterParameterGroupName: name, DBParameterGroupFamily: family, Description: desc }, `Created ${name}`);
        else await svc.write('CreateDBParameterGroup', { DBParameterGroupName: name, DBParameterGroupFamily: family, Description: desc }, `Created ${name}`);
        onDone({ name, family, description: desc, cluster });
      }}>
      <FormField label="Type">
        <RadioGroup value={cluster ? 'cluster' : 'db'} onChange={(e) => { setCluster(e.detail.value === 'cluster'); setFamily(''); }} items={[
          { value: 'db', label: 'DB parameter group', description: 'Applies to DB instances.' },
          { value: 'cluster', label: 'DB cluster parameter group', description: 'Applies to every instance in an Aurora cluster.' },
        ]} />
      </FormField>
      <FormField label="Parameter group family">
        <Select selectedOption={family ? opt(family) : null} options={families.map(opt)} onChange={(e) => setFamily(e.detail.selectedOption.value!)} filteringType="auto"
          placeholder="Choose a family" statusType={catalog.loading ? 'loading' : catalog.error ? 'error' : 'finished'} errorText={catalog.error?.message} empty="No families" />
      </FormField>
      <FormField label="Parameter group name" errorText={nameError}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} /></FormField>
      <FormField label="Description"><Input value={desc} onChange={(e) => setDesc(e.detail.value)} /></FormField>
    </FormModal>
  );
}

function ParameterGroupDetail({ instance, model, cluster, name }: Omit<ServiceViewProps, 'subpath'> & { cluster: boolean; name: string }) {
  const svc = useService(instance, 'rds');
  const [editing, setEditing] = useState<Parameter>();
  const [source, setSource] = useState('all');
  const params = useAsync(() => (cluster
    ? svc.readAll<Parameter>('DescribeDBClusterParameters', { DBClusterParameterGroupName: name }, 'Parameters', 'Marker', 'Marker')
    : svc.readAll<Parameter>('DescribeDBParameters', { DBParameterGroupName: name }, 'Parameters', 'Marker', 'Marker')), [svc.readAll, cluster, name]);
  const isDefault = name.startsWith('default.');
  const shown = params.data?.filter((p) => source === 'all' || (source === 'user' ? p.Source === 'user' : p.Source !== 'user'));
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Parameter groups', href: `${BASE}/parameter-groups` }, { text: name, href: `${BASE}/parameter-groups/${cluster ? 'cluster' : 'db'}/${encodeURIComponent(name)}` }]} title={name}
      description={cluster ? 'DB cluster parameter group' : 'DB parameter group'} />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={svc.readOnly} />
        {isDefault && <Alert type="info">Default parameter groups can't be modified. Create a parameter group to change values.</Alert>}
        <SegmentedControl selectedId={source} onChange={(e) => setSource(e.detail.selectedId)} label="Parameter source" options={[{ id: 'all', text: 'All' }, { id: 'user', text: 'Modified' }, { id: 'default', text: 'Engine default' }]} />
        <ResourceTable<Parameter>
          variant="container"
          title="Parameters"
          items={shown}
          loading={params.loading}
          error={params.error}
          onRefresh={params.reload}
          trackBy="ParameterName"
          filterPlaceholder="Filter parameters"
          getText={(p) => `${p.ParameterName} ${p.ParameterValue ?? ''} ${p.Description ?? ''}`}
          emptyTitle="No parameters"
          pageSize={50}
          columns={[
            { id: 'name', header: 'Name', sortingField: 'ParameterName', cell: (p) => (p.IsModifiable && !isDefault && !svc.readOnly ? <Button variant="inline-link" onClick={() => setEditing(p)}>{p.ParameterName}</Button> : p.ParameterName) },
            { id: 'value', header: 'Value', cell: (p) => <Mono>{p.ParameterValue ?? '—'}</Mono> },
            { id: 'allowed', header: 'Allowed values', cell: (p) => <span className="es-truncate" title={p.AllowedValues}>{p.AllowedValues ?? '—'}</span> },
            { id: 'modifiable', header: 'Modifiable', cell: (p) => yesNo(p.IsModifiable) },
            { id: 'source', header: 'Source', cell: (p) => p.Source ?? '—' },
            { id: 'apply', header: 'Apply type', cell: (p) => p.ApplyType ?? '—' },
            { id: 'type', header: 'Data type', cell: (p) => p.DataType ?? '—' },
          ]}
        />
      </SpaceBetween>
      {editing && <EditParameterModal write={svc.write} cluster={cluster} group={name} param={editing} onClose={() => setEditing(undefined)} onDone={params.reload} />}
    </ContentLayout>
  );
}

function EditParameterModal({ write, cluster, group, param, onClose, onDone }: { write: Svc['write']; cluster: boolean; group: string; param: Parameter; onClose(): void; onDone(): void }) {
  const [value, setValue] = useState(param.ParameterValue ?? '');
  const [method, setMethod] = useState(param.ApplyType === 'static' ? 'pending-reboot' : 'immediate');
  return (
    <FormModal title={`Edit ${param.ParameterName}`} submitLabel="Save changes" onClose={onClose} disabled={!value}
      description={param.Description}
      onSubmit={async () => {
        const Parameters = [{ ParameterName: param.ParameterName, ParameterValue: value, ApplyMethod: method }];
        if (cluster) await write('ModifyDBClusterParameterGroup', { DBClusterParameterGroupName: group, Parameters }, `Saved ${param.ParameterName}`);
        else await write('ModifyDBParameterGroup', { DBParameterGroupName: group, Parameters }, `Saved ${param.ParameterName}`);
        onDone();
      }}>
      <FormField label="Value" constraintText={param.AllowedValues ? `Allowed: ${param.AllowedValues}` : undefined}><Input value={value} onChange={(e) => setValue(e.detail.value)} autoFocus /></FormField>
      <FormField label="Apply method">
        <RadioGroup value={method} onChange={(e) => setMethod(e.detail.value)} items={[
          { value: 'immediate', label: 'Immediately', disabled: param.ApplyType === 'static', description: param.ApplyType === 'static' ? 'Static parameters apply after a reboot.' : undefined },
          { value: 'pending-reboot', label: 'After reboot' },
        ]} />
      </FormField>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Subnet groups

interface SubnetGroup { DBSubnetGroupName: string; DBSubnetGroupDescription?: string; VpcId?: string; SubnetGroupStatus?: string; Subnets?: Array<{ SubnetIdentifier: string; SubnetAvailabilityZone?: { Name?: string } }>; DBSubnetGroupArn?: string }

function SubnetGroups({ instance }: { instance: Instance }) {
  const svc = useService(instance, 'rds');
  const [confirmNode, confirm] = useConfirm();
  const [selected, setSelected] = useState<SubnetGroup[]>([]);
  const [creating, setCreating] = useState(false);
  const groups = useAsync(() => svc.readAll<SubnetGroup>('DescribeDBSubnetGroups', {}, 'DBSubnetGroups', 'Marker', 'Marker'), [svc.readAll]);
  const sel = selected[0];
  return (
    <>
      {confirmNode}
      <ResourceTable<SubnetGroup>
        variant="container"
        title="Subnet groups"
        items={groups.data}
        loading={groups.loading}
        error={groups.error}
        onRefresh={groups.reload}
        trackBy="DBSubnetGroupName"
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Filter subnet groups"
        getText={(g) => `${g.DBSubnetGroupName} ${g.DBSubnetGroupDescription ?? ''} ${g.VpcId ?? ''}`}
        emptyTitle="No subnet groups"
        actions={<>
          <Button disabled={svc.readOnly || !sel || sel.DBSubnetGroupName === 'default'} disabledReason={svc.readOnly ? READ_ONLY_HINT : sel?.DBSubnetGroupName === 'default' ? 'The default subnet group can\'t be deleted.' : undefined}
            onClick={() => sel && confirm({
              title: `Delete subnet group ${sel.DBSubnetGroupName}?`, body: 'Databases that use it must be moved to another subnet group first.',
              onConfirm: async () => { await svc.write('DeleteDBSubnetGroup', { DBSubnetGroupName: sel.DBSubnetGroupName }, `Deleted ${sel.DBSubnetGroupName}`); setSelected([]); groups.reload(); },
            })}>Delete</Button>
          <Button variant="primary" disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create DB subnet group</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', sortingField: 'DBSubnetGroupName', cell: (g) => g.DBSubnetGroupName },
          { id: 'desc', header: 'Description', cell: (g) => g.DBSubnetGroupDescription ?? '—' },
          { id: 'status', header: 'Status', cell: (g) => <Status value={g.SubnetGroupStatus} /> },
          { id: 'vpc', header: 'VPC', cell: (g) => g.VpcId ?? '—' },
          { id: 'subnets', header: 'Subnets', cell: (g) => String(g.Subnets?.length ?? 0) },
          { id: 'azs', header: 'Availability Zones', cell: (g) => [...new Set(g.Subnets?.map((s) => s.SubnetAvailabilityZone?.Name).filter(Boolean))].join(', ') || '—' },
        ]}
      />
      {creating && <CreateSubnetGroupModal instance={instance} onClose={() => setCreating(false)} onDone={groups.reload} />}
    </>
  );
}

function CreateSubnetGroupModal({ instance, onClose, onDone }: { instance: Instance; onClose(): void; onDone(): void }) {
  const svc = useService(instance, 'rds');
  const ec2 = useService(instance, 'ec2');
  const subnets = useAsync(() => ec2.readAll<{ SubnetId: string; VpcId: string; AvailabilityZone?: string; CidrBlock?: string }>('DescribeSubnets', {}, 'Subnets', 'NextToken', 'NextToken'), [ec2.readAll]);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [vpc, setVpc] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const vpcs = [...new Set((subnets.data ?? []).map((s) => s.VpcId))];
  const effectiveVpc = vpc || vpcs[0] || '';
  const inVpc = (subnets.data ?? []).filter((s) => s.VpcId === effectiveVpc);
  const azs = new Set(inVpc.filter((s) => chosen.includes(s.SubnetId)).map((s) => s.AvailabilityZone));
  const nameError = name && !/^[a-zA-Z0-9 ._-]{1,255}$/.test(name) ? 'Letters, numbers, spaces, periods, underscores and hyphens.' : undefined;
  return (
    <FormModal title="Create DB subnet group" submitLabel="Create" size="large" onClose={onClose} disabled={!name || !desc || Boolean(nameError) || azs.size < 2}
      onSubmit={async () => {
        await svc.write('CreateDBSubnetGroup', { DBSubnetGroupName: name, DBSubnetGroupDescription: desc, SubnetIds: chosen }, `Created ${name}`);
        onDone();
      }}>
      <FormField label="Name" errorText={nameError}><Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus /></FormField>
      <FormField label="Description"><Input value={desc} onChange={(e) => setDesc(e.detail.value)} /></FormField>
      <FormField label="VPC" errorText={subnets.error?.message}>
        <Select selectedOption={effectiveVpc ? opt(effectiveVpc) : null} options={vpcs.map(opt)} onChange={(e) => { setVpc(e.detail.selectedOption.value!); setChosen([]); }} statusType={subnets.loading ? 'loading' : 'finished'} placeholder="Choose a VPC" />
      </FormField>
      <FormField label="Subnets" description="Choose subnets in at least two Availability Zones." errorText={chosen.length && azs.size < 2 ? 'Choose subnets in at least two Availability Zones.' : undefined}>
        <Multiselect selectedOptions={chosen.map((id) => { const s = inVpc.find((x) => x.SubnetId === id); return { value: id, label: id, description: s?.AvailabilityZone }; })}
          options={inVpc.map((s) => ({ value: s.SubnetId, label: s.SubnetId, description: `${s.AvailabilityZone ?? ''} ${s.CidrBlock ?? ''}` }))}
          onChange={(e) => setChosen(e.detail.selectedOptions.map((o) => o.value!))} placeholder="Choose subnets" statusType={subnets.loading ? 'loading' : 'finished'} empty="No subnets in this VPC" />
      </FormField>
    </FormModal>
  );
}
