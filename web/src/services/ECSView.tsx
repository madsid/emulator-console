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
import Toggle from '@cloudscape-design/components/toggle';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, JsonField, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable, parseJson } from './_shared';
import {
  FAMILY_PATTERN, FARGATE_SIZES, NAME_HELP, lastPart, memLabel, statusLabel, statusType, taskId, taskSettling, tdName, toRegisterInput,
  type Cluster, type ContainerDefinition, type KeyValue, type Service, type Task, type TaskDefinition,
} from './_ecs';
import { EmptyState, ErrorAlert, InternalLink, JsonCode, useConfirm } from '../components/common';
import { useAsync, useLocalStorage } from '../lib/hooks';
import { useApp } from '../lib/app-context';
import { formatDateTime } from '../lib/format';

type Instance = ServiceViewProps['instance'];
type Svc = ReturnType<typeof useService>;
const BASE = '/services/ecs';

export default function ECSView({ instance, model, subpath }: ServiceViewProps) {
  const parts = subpath.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  const [section, a, b, c] = parts;
  if (section === 'create-task-definition') return <TaskDefinitionEditor instance={instance} model={model} />;
  if (section === 'create-service') return <CreateService instance={instance} model={model} />;
  if (section === 'task-definitions' && a && b) return <RevisionDetail instance={instance} model={model} family={a} revision={b} />;
  if (section === 'task-definitions' && a) return <FamilyDetail instance={instance} model={model} family={a} />;
  if (section === 'clusters' && a && b === 'services' && c) return <ServiceDetail instance={instance} model={model} cluster={a} service={c} />;
  if (section === 'clusters' && a && b === 'tasks' && c) return <TaskDetail instance={instance} model={model} cluster={a} task={c} />;
  if (section === 'clusters' && a) return <ClusterDetail instance={instance} model={model} cluster={a} />;
  return <Overview instance={instance} model={model} section={section === 'task-definitions' ? 'task-definitions' : 'clusters'} />;
}

// ---------------------------------------------------------------------------
// Shared bits

/** Reloads every `ms` while `active`; gives up after `maxMs` so stuck resources don't poll forever. */
function usePoll(active: boolean | undefined, reload: () => void, tick: unknown, ms = 2500, maxMs = 180_000) {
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
  return <StatusIndicator type={statusType(value)}>{statusLabel(value)}</StatusIndicator>;
}

function Mono({ children }: { children: ReactNode }) {
  return <span className="es-mono">{children}</span>;
}

function Copyable({ text }: { text?: string }) {
  if (!text) return <>—</>;
  return <CopyToClipboard variant="inline" textToCopy={text} copySuccessText="Copied" copyErrorText="Copy failed" />;
}

function opt(v: string, label = v): SelectProps.Option { return { value: v, label }; }

const clusterHref = (c: string) => `${BASE}/clusters/${encodeURIComponent(c)}`;
const tdHref = (ref?: string) => {
  const [f, r] = tdName(ref).split(':');
  return `${BASE}/task-definitions/${encodeURIComponent(f)}${r ? `/${r}` : ''}`;
};

function TdLink({ arn }: { arn?: string }) {
  if (!arn) return <>—</>;
  return <InternalLink to={tdHref(arn)}>{tdName(arn)}</InternalLink>;
}

async function chunked<T>(ids: string[], size: number, fn: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += size) out.push(...await fn(ids.slice(i, i + size)));
  return out;
}

function useClusters(svc: Svc) {
  return useAsync(async () => {
    const arns = await svc.readAll<string>('ListClusters', {}, 'clusterArns', 'nextToken', 'nextToken');
    return chunked(arns, 100, (clusters) => svc.read<{ clusters?: Cluster[] }>('DescribeClusters', { clusters, include: ['SETTINGS', 'STATISTICS'] }).then((r) => r.clusters ?? []));
  }, [svc.read, svc.readAll]);
}

function useNetwork(instance: Instance) {
  const ec2 = useService(instance, 'ec2');
  return useAsync(async () => {
    const [subnets, groups] = await Promise.all([
      ec2.readAll<{ SubnetId: string; VpcId: string; AvailabilityZone?: string; DefaultForAz?: boolean; CidrBlock?: string }>('DescribeSubnets', {}, 'Subnets', 'NextToken', 'NextToken'),
      ec2.readAll<{ GroupId: string; GroupName?: string; VpcId?: string }>('DescribeSecurityGroups', {}, 'SecurityGroups', 'NextToken', 'NextToken'),
    ]);
    return { subnets, groups };
  }, [ec2.readAll]);
}

interface NetValue { subnets: string[]; groups: string[]; publicIp: boolean }

function NetworkFields({ instance, value, onChange, fargate }: { instance: Instance; value: NetValue; onChange(v: NetValue): void; fargate: boolean }) {
  const net = useNetwork(instance);
  const { subnets: subnetList = [], groups: groupList = [] } = net.data ?? {};
  // Default to the default subnets once they load.
  const filled = useRef(false);
  useEffect(() => {
    if (filled.current || !net.data || value.subnets.length) return;
    filled.current = true;
    const defaults = net.data.subnets.filter((s) => s.DefaultForAz).map((s) => s.SubnetId);
    const sg = net.data.groups.find((g) => g.GroupName === 'default')?.GroupId;
    onChange({ ...value, subnets: defaults.length ? defaults : net.data.subnets.slice(0, 2).map((s) => s.SubnetId), groups: value.groups.length ? value.groups : sg ? [sg] : [] });
  }, [net.data, value, onChange]);
  return (
    <SpaceBetween size="m">
      <FormField label="Subnets" errorText={net.error?.message ?? (value.subnets.length === 0 && net.data ? 'Choose at least one subnet.' : undefined)}>
        <Multiselect selectedOptions={value.subnets.map((s) => ({ value: s, label: s, description: subnetList.find((x) => x.SubnetId === s)?.AvailabilityZone }))}
          options={subnetList.map((s) => ({ value: s.SubnetId, label: s.SubnetId, description: `${s.AvailabilityZone ?? ''} ${s.CidrBlock ?? ''} ${s.VpcId}` }))}
          onChange={(e) => onChange({ ...value, subnets: e.detail.selectedOptions.map((o) => o.value!) })}
          statusType={net.loading ? 'loading' : 'finished'} placeholder="Choose subnets" empty="No subnets" tokenLimit={3} />
      </FormField>
      <FormField label="Security groups">
        <Multiselect selectedOptions={value.groups.map((g) => ({ value: g, label: g, description: groupList.find((x) => x.GroupId === g)?.GroupName }))}
          options={groupList.map((g) => ({ value: g.GroupId, label: g.GroupId, description: `${g.GroupName ?? ''} ${g.VpcId ?? ''}` }))}
          onChange={(e) => onChange({ ...value, groups: e.detail.selectedOptions.map((o) => o.value!) })}
          statusType={net.loading ? 'loading' : 'finished'} placeholder="Choose security groups" empty="No security groups" tokenLimit={3} />
      </FormField>
      {fargate && <Toggle checked={value.publicIp} onChange={(e) => onChange({ ...value, publicIp: e.detail.checked })} description="Off by default.">Public IP</Toggle>}
    </SpaceBetween>
  );
}

function netConfig(v: NetValue, fargate: boolean) {
  return { awsvpcConfiguration: { subnets: v.subnets, securityGroups: v.groups.length ? v.groups : undefined, ...(fargate ? { assignPublicIp: v.publicIp ? 'ENABLED' : 'DISABLED' } : {}) } };
}

/** Family + revision pickers. `value` is "family" (latest) or "family:revision". */
function TaskDefPicker({ svc, value, onChange, onLoaded, lockFamily }: { svc: Svc; value: string; onChange(v: string): void; onLoaded?(td?: TaskDefinition): void; lockFamily?: boolean }) {
  const [family, rev] = value.split(':');
  const families = useAsync(() => svc.readAll<string>('ListTaskDefinitionFamilies', { status: 'ACTIVE' }, 'families', 'nextToken', 'nextToken'), [svc.readAll]);
  const revisions = useAsync(async () => {
    if (!family) return [] as string[];
    const arns = await svc.readAll<string>('ListTaskDefinitions', { familyPrefix: family, status: 'ACTIVE', sort: 'DESC' }, 'taskDefinitionArns', 'nextToken', 'nextToken');
    return arns.filter((a) => tdName(a).split(':')[0] === family).map((a) => tdName(a).split(':')[1]);
  }, [svc.readAll, family]);
  const td = useAsync(() => (family ? svc.read<{ taskDefinition?: TaskDefinition }>('DescribeTaskDefinition', { taskDefinition: value }).then((r) => r.taskDefinition) : Promise.resolve(undefined)), [svc.read, value, family]);
  const loadedRef = useRef(onLoaded);
  loadedRef.current = onLoaded;
  useEffect(() => { loadedRef.current?.(td.data); }, [td.data]);
  return (
    <ColumnLayout columns={2}>
      <FormField label="Task definition family" errorText={families.error?.message}>
        <Select selectedOption={family ? opt(family) : null} options={(families.data ?? []).map((f) => opt(f))} onChange={(e) => onChange(e.detail.selectedOption.value!)} disabled={lockFamily}
          filteringType="auto" placeholder="Choose a family" statusType={families.loading ? 'loading' : 'finished'} empty="No active task definitions" />
      </FormField>
      <FormField label="Revision" errorText={td.error?.message}>
        <Select selectedOption={rev ? opt(rev) : opt('', `Latest${revisions.data?.[0] ? ` (${revisions.data[0]})` : ''}`)} disabled={!family}
          options={[opt('', `Latest${revisions.data?.[0] ? ` (${revisions.data[0]})` : ''}`), ...(revisions.data ?? []).map((r) => opt(r))]}
          onChange={(e) => onChange(e.detail.selectedOption.value ? `${family}:${e.detail.selectedOption.value}` : family)} statusType={revisions.loading ? 'loading' : 'finished'} />
      </FormField>
    </ColumnLayout>
  );
}

interface Col<T> { id: string; header: string; cell(item: T): ReactNode; sortingField?: string; sortingComparator?(a: T, b: T): number }

/** Table with filtering, sorting, pagination and preferences. */
function ConsoleTable<T>({
  title, description, items, loading, error, onRefresh, columns, trackBy, selectionType, selectedItems, onSelectionChange, actions,
  emptyTitle, emptyBody, emptyAction, filterPlaceholder, prefsKey, getText, variant = 'container',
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
  variant?: TableProps.Variant;
}) {
  const [prefs, setPrefs] = useLocalStorage<CollectionPreferencesProps.Preferences>(`emulator-console.ecs.${prefsKey}`, { pageSize: 25, wrapLines: false, stripedRows: false, contentDensity: 'comfortable' });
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
  });
  useEffect(() => { clear.current = () => coll.setFiltering(''); });
  const counter = selectedItems?.length ? `(${selectedItems.length}/${all.length})` : `(${all.length})`;
  return (
    <Table
      {...collectionProps}
      variant={variant}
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
      onSelectionChange={onSelectionChange ? (e) => onSelectionChange(e.detail.selectedItems) : undefined}
      ariaLabels={selectionType ? { itemSelectionLabel: (_d, item) => `Select ${trackBy(item)}`, allItemsSelectionLabel: () => 'Select all', selectionGroupLabel: title } : undefined}
      header={
        <Header variant="h2" counter={items ? counter : undefined} description={description}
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

function setting(c: Cluster | undefined, name: string) {
  return c?.settings?.find((s) => s.name === name)?.value;
}

// ---------------------------------------------------------------------------
// Overview

function Overview({ instance, model, section }: Omit<ServiceViewProps, 'subpath'> & { section: 'clusters' | 'task-definitions' }) {
  const { readOnly } = useService(instance, 'ecs');
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: section === 'task-definitions' ? 'Task definitions' : 'Clusters', href: '#' }]} description="Clusters, services, tasks and task definitions in this emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {section === 'task-definitions' ? <TaskDefinitions instance={instance} /> : <Clusters instance={instance} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function Clusters({ instance }: { instance: Instance }) {
  const svc = useService(instance, 'ecs');
  const clusters = useClusters(svc);
  const [selected, setSelected] = useState<Cluster[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const sel = selected[0];
  return (
    <>
      {confirmNode}
      <ConsoleTable<Cluster>
        title="Clusters"
        prefsKey="clusters"
        items={clusters.data}
        loading={clusters.loading}
        error={clusters.error}
        onRefresh={clusters.reload}
        trackBy={(c) => c.clusterArn}
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Filter clusters"
        getText={(c) => c.clusterName}
        emptyTitle="No clusters"
        emptyBody="Create a cluster to run tasks and services."
        emptyAction={<Button disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create cluster</Button>}
        actions={<>
          <Button disabled={svc.readOnly || !sel} disabledReason={svc.readOnly ? READ_ONLY_HINT : undefined} onClick={() => sel && confirmDeleteCluster(svc, confirm, sel, () => { setSelected([]); clusters.reload(); })}>Delete cluster</Button>
          <Button variant="primary" disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create cluster</Button>
        </>}
        columns={[
          { id: 'name', header: 'Cluster', sortingField: 'clusterName', cell: (c) => <InternalLink to={clusterHref(c.clusterName)}>{c.clusterName}</InternalLink> },
          { id: 'status', header: 'Status', cell: (c) => <Status value={c.status} /> },
          { id: 'services', header: 'Services', sortingField: 'activeServicesCount', cell: (c) => String(c.activeServicesCount ?? 0) },
          { id: 'tasks', header: 'Tasks', cell: (c) => `${c.pendingTasksCount ?? 0} pending | ${c.runningTasksCount ?? 0} running` },
          { id: 'instances', header: 'Container instances', cell: (c) => String(c.registeredContainerInstancesCount ?? 0) },
          { id: 'insights', header: 'CloudWatch monitoring', cell: (c) => (setting(c, 'containerInsights') === 'enabled' || setting(c, 'containerInsights') === 'enhanced' ? 'Container Insights' : 'Default') },
          { id: 'providers', header: 'Capacity providers', cell: (c) => c.capacityProviders?.join(', ') || 'No default found' },
        ]}
      />
      {creating && <CreateClusterModal write={svc.write} onClose={() => setCreating(false)} onDone={clusters.reload} />}
    </>
  );
}

function confirmDeleteCluster(svc: Svc, confirm: ReturnType<typeof useConfirm>[1], c: Cluster, onDone: () => void) {
  const blocked = (c.activeServicesCount ?? 0) > 0 || (c.runningTasksCount ?? 0) + (c.pendingTasksCount ?? 0) > 0 || (c.registeredContainerInstancesCount ?? 0) > 0;
  confirm({
    title: `Delete cluster ${c.clusterName}?`,
    body: blocked
      ? <SpaceBetween size="s"><Box>The cluster is deleted.</Box><Alert type="warning">ECS refuses while the cluster has services, tasks or container instances. Delete services and stop tasks first.</Alert></SpaceBetween>
      : 'The cluster is deleted.',
    onConfirm: async () => { await svc.write('DeleteCluster', { cluster: c.clusterArn }, `Deleted cluster ${c.clusterName}`); onDone(); },
  });
}

function CreateClusterModal({ write, onClose, onDone }: { write: Svc['write']; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const [fargate, setFargate] = useState(true);
  const [spot, setSpot] = useState(false);
  const [insights, setInsights] = useState(false);
  const error = name && !FAMILY_PATTERN.test(name) ? NAME_HELP : undefined;
  return (
    <FormModal title="Create cluster" submitLabel="Create" onClose={onClose} disabled={!name || Boolean(error)}
      onSubmit={async () => {
        const providers = [...(fargate ? ['FARGATE'] : []), ...(spot ? ['FARGATE_SPOT'] : [])];
        await write('CreateCluster', {
          clusterName: name,
          capacityProviders: providers.length ? providers : undefined,
          defaultCapacityProviderStrategy: providers.length ? [{ capacityProvider: providers[0], weight: 1 }] : undefined,
          settings: [{ name: 'containerInsights', value: insights ? 'enabled' : 'disabled' }],
        }, `Created cluster ${name}`);
        onDone();
      }}>
      <FormField label="Cluster name" errorText={error} constraintText={NAME_HELP}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus /></FormField>
      <FormField label="Infrastructure" description="Capacity providers for tasks and services.">
        <SpaceBetween size="xs">
          <Checkbox checked={fargate} onChange={(e) => setFargate(e.detail.checked)} description="Serverless capacity.">AWS Fargate</Checkbox>
          <Checkbox checked={spot} onChange={(e) => setSpot(e.detail.checked)} description="Interruptible Fargate capacity.">Fargate Spot</Checkbox>
        </SpaceBetween>
      </FormField>
      <Toggle checked={insights} onChange={(e) => setInsights(e.detail.checked)}>Container Insights</Toggle>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Cluster detail

function ClusterDetail({ instance, model, cluster }: Omit<ServiceViewProps, 'subpath'> & { cluster: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const svc = useService(instance, 'ecs');
  const [confirmNode, confirm] = useConfirm();
  const desc = useAsync(() => svc.read<{ clusters?: Cluster[]; failures?: Array<{ reason?: string }> }>('DescribeClusters', { clusters: [cluster], include: ['SETTINGS', 'STATISTICS', 'ATTACHMENTS'] })
    .then((r) => { if (!r.clusters?.[0]) throw new Error(`Cluster ${cluster} doesn't exist${r.failures?.[0]?.reason ? ` (${r.failures[0].reason})` : ''}.`); return r.clusters[0]; }), [svc.read, cluster]);
  const c = desc.data;
  usePoll(c?.attachmentsStatus === 'UPDATE_IN_PROGRESS', desc.reload, desc.data);
  const tab = params.get('tab') ?? 'services';
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Clusters', href: `${BASE}/clusters` }, { text: cluster, href: clusterHref(cluster) }]} title={cluster}
      actions={c && <Button disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => confirmDeleteCluster(svc, confirm, c, () => navigate(`${BASE}/clusters`))}>Delete cluster</Button>} />}>
      {confirmNode}
      {desc.error ? <ErrorAlert error={desc.error} onRetry={desc.reload} /> : !c ? <Box padding="l"><StatusIndicator type="loading">Loading</StatusIndicator></Box> : (
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={svc.readOnly} />
          <Container header={<Header variant="h2" actions={<Button iconName="refresh" ariaLabel="Refresh cluster" loading={desc.loading} onClick={desc.reload} />}>Cluster overview</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'ARN', value: <Copyable text={c.clusterArn} /> },
              { label: 'Status', value: <Status value={c.status} /> },
              { label: 'CloudWatch monitoring', value: setting(c, 'containerInsights') === 'disabled' || !setting(c, 'containerInsights') ? 'Default' : 'Container Insights' },
              { label: 'Registered container instances', value: String(c.registeredContainerInstancesCount ?? 0) },
              { label: 'Services', value: String(c.activeServicesCount ?? 0) },
              { label: 'Tasks', value: `${c.pendingTasksCount ?? 0} pending | ${c.runningTasksCount ?? 0} running` },
            ]} />
          </Container>
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            { id: 'services', label: 'Services', content: <ClusterServices instance={instance} cluster={c} onChanged={desc.reload} /> },
            { id: 'tasks', label: 'Tasks', content: <ClusterTasks instance={instance} cluster={c.clusterName} onChanged={desc.reload} /> },
            { id: 'infrastructure', label: 'Infrastructure', content: <Infrastructure instance={instance} cluster={c} onChanged={desc.reload} /> },
          ]} />
        </SpaceBetween>
      )}
    </ContentLayout>
  );
}

function useServices(svc: Svc, cluster: string) {
  return useAsync(async () => {
    const arns = await svc.readAll<string>('ListServices', { cluster }, 'serviceArns', 'nextToken', 'nextToken');
    return chunked(arns, 10, (services) => svc.read<{ services?: Service[] }>('DescribeServices', { cluster, services }).then((r) => r.services ?? []));
  }, [svc.read, svc.readAll, cluster]);
}

function primary(s: Service) {
  return s.deployments?.find((d) => d.status === 'PRIMARY');
}

function ClusterServices({ instance, cluster, onChanged }: { instance: Instance; cluster: Cluster; onChanged(): void }) {
  const navigate = useNavigate();
  const svc = useService(instance, 'ecs');
  const services = useServices(svc, cluster.clusterName);
  const [selected, setSelected] = useState<Service[]>([]);
  const [dialog, setDialog] = useState<'update' | 'delete'>();
  usePoll(services.data?.some((s) => s.status === 'DRAINING' || s.runningCount !== s.desiredCount || primary(s)?.rolloutState === 'IN_PROGRESS'), services.reload, services.data, 4000);
  const sel = selected[0] && services.data?.find((s) => s.serviceArn === selected[0].serviceArn);
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  const reload = () => { services.reload(); onChanged(); };
  return (
    <>
      <ConsoleTable<Service>
        title="Services"
        prefsKey="services"
        items={services.data}
        loading={services.loading}
        error={services.error}
        onRefresh={services.reload}
        trackBy={(s) => s.serviceArn}
        selectionType="single"
        selectedItems={sel ? [sel] : []}
        onSelectionChange={setSelected}
        filterPlaceholder="Filter services"
        getText={(s) => `${s.serviceName} ${tdName(s.taskDefinition)}`}
        emptyTitle="No services"
        emptyBody="A service keeps a number of tasks running."
        emptyAction={<Button disabled={Boolean(ro)} disabledReason={ro} onClick={() => navigate(`${BASE}/create-service?cluster=${encodeURIComponent(cluster.clusterName)}`)}>Create service</Button>}
        actions={<>
          <Button disabled={Boolean(ro) || !sel || sel.status !== 'ACTIVE'} disabledReason={ro} onClick={() => setDialog('update')}>Update</Button>
          <Button disabled={Boolean(ro) || !sel || sel.status !== 'ACTIVE'} disabledReason={ro} onClick={() => setDialog('delete')}>Delete service</Button>
          <Button variant="primary" disabled={Boolean(ro)} disabledReason={ro} onClick={() => navigate(`${BASE}/create-service?cluster=${encodeURIComponent(cluster.clusterName)}`)}>Create</Button>
        </>}
        columns={[
          { id: 'name', header: 'Service name', sortingField: 'serviceName', cell: (s) => <InternalLink to={`${clusterHref(cluster.clusterName)}/services/${encodeURIComponent(s.serviceName)}`}>{s.serviceName}</InternalLink> },
          { id: 'status', header: 'Status', cell: (s) => <Status value={s.status} /> },
          { id: 'tasks', header: 'Tasks', cell: (s) => `${s.runningCount ?? 0}/${s.desiredCount ?? 0} tasks running` },
          { id: 'deployment', header: 'Deployment status', cell: (s) => { const d = primary(s); return d?.rolloutState ? <Status value={d.rolloutState} /> : '—'; } },
          { id: 'td', header: 'Task definition', cell: (s) => <TdLink arn={s.taskDefinition} /> },
          { id: 'launch', header: 'Launch type', cell: (s) => s.launchType ?? s.capacityProviderStrategy?.map((p) => p.capacityProvider).join(', ') ?? '—' },
          { id: 'created', header: 'Created', cell: (s) => formatDateTime(s.createdAt) },
        ]}
      />
      {sel && dialog === 'update' && <UpdateServiceModal svc={svc} cluster={cluster.clusterName} service={sel} onClose={() => setDialog(undefined)} onDone={reload} />}
      {sel && dialog === 'delete' && <DeleteServiceModal svc={svc} cluster={cluster.clusterName} service={sel} onClose={() => setDialog(undefined)} onDone={() => { setSelected([]); reload(); }} />}
    </>
  );
}

function UpdateServiceModal({ svc, cluster, service, onClose, onDone }: { svc: Svc; cluster: string; service: Service; onClose(): void; onDone(): void }) {
  const [desired, setDesired] = useState(String(service.desiredCount ?? 0));
  const [td, setTd] = useState(tdName(service.taskDefinition));
  const [force, setForce] = useState(false);
  const n = Number(desired);
  const error = !Number.isInteger(n) || n < 0 ? 'Enter a whole number, 0 or more.' : undefined;
  return (
    <FormModal title={`Update ${service.serviceName}`} submitLabel="Update" size="large" onClose={onClose} disabled={Boolean(error) || !td}
      onSubmit={async () => {
        const input: Record<string, unknown> = { cluster, service: service.serviceName, desiredCount: n };
        if (td !== tdName(service.taskDefinition)) input.taskDefinition = td;
        if (force) input.forceNewDeployment = true;
        await svc.write('UpdateService', input, `Updated ${service.serviceName}`);
        onDone();
      }}>
      <TaskDefPicker svc={svc} value={td} onChange={setTd} lockFamily />
      <FormField label="Desired tasks" errorText={error}><Input type="number" value={desired} onChange={(e) => setDesired(e.detail.value)} /></FormField>
      <Checkbox checked={force} onChange={(e) => setForce(e.detail.checked)} description="Starts new tasks even if the task definition didn't change.">Force new deployment</Checkbox>
    </FormModal>
  );
}

function DeleteServiceModal({ svc, cluster, service, onClose, onDone }: { svc: Svc; cluster: string; service: Service; onClose(): void; onDone(): void }) {
  const scaled = (service.desiredCount ?? 0) > 0;
  const [force, setForce] = useState(false);
  return (
    <FormModal title={`Delete service ${service.serviceName}?`} submitLabel="Delete" onClose={onClose} disabled={scaled && !force}
      onSubmit={async () => {
        await svc.write('DeleteService', { cluster, service: service.serviceName, force: force || undefined }, `Deleting ${service.serviceName}`);
        onDone();
      }}>
      <Box>The service stops its tasks and is deleted.</Box>
      {scaled && <Checkbox checked={force} onChange={(e) => setForce(e.detail.checked)} description={`The service still wants ${service.desiredCount} task${service.desiredCount === 1 ? '' : 's'}. Force delete scales it to 0 first.`}>Force delete</Checkbox>}
    </FormModal>
  );
}

function useTasks(svc: Svc, cluster: string, desiredStatus: string, serviceName?: string) {
  return useAsync(async () => {
    const statuses = desiredStatus === 'ALL' ? ['RUNNING', 'STOPPED'] : [desiredStatus];
    const arns = (await Promise.all(statuses.map((s) => svc.readAll<string>('ListTasks', { cluster, desiredStatus: s, serviceName }, 'taskArns', 'nextToken', 'nextToken')))).flat();
    const tasks = await chunked(arns, 100, (tasks) => svc.read<{ tasks?: Task[] }>('DescribeTasks', { cluster, tasks }).then((r) => r.tasks ?? []));
    return tasks.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  }, [svc.read, svc.readAll, cluster, desiredStatus, serviceName]);
}

function privateIp(t: Task) {
  return t.attachments?.flatMap((a) => a.details ?? []).find((d) => d.name === 'privateIPv4Address')?.value
    ?? t.containers?.flatMap((c) => c.networkInterfaces ?? []).find((n) => n.privateIpv4Address)?.privateIpv4Address;
}

function TasksTable({ instance, cluster, serviceName, onChanged, runnable }: { instance: Instance; cluster: string; serviceName?: string; onChanged?(): void; runnable?: boolean }) {
  const svc = useService(instance, 'ecs');
  const [status, setStatus] = useState('RUNNING');
  const tasks = useTasks(svc, cluster, status, serviceName);
  const [selected, setSelected] = useState<Task[]>([]);
  const [running, setRunning] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  usePoll(tasks.data?.some(taskSettling), tasks.reload, tasks.data);
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  const stoppable = selected.filter((t) => t.desiredStatus !== 'STOPPED');
  const reload = () => { tasks.reload(); onChanged?.(); };
  return (
    <>
      {confirmNode}
      <ConsoleTable<Task>
        title="Tasks"
        prefsKey="tasks"
        items={tasks.data}
        loading={tasks.loading}
        error={tasks.error}
        onRefresh={tasks.reload}
        trackBy={(t) => t.taskArn}
        selectionType="multi"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Filter tasks"
        getText={(t) => `${taskId(t.taskArn)} ${tdName(t.taskDefinitionArn)} ${t.lastStatus} ${t.group ?? ''}`}
        emptyTitle={status === 'STOPPED' ? 'No stopped tasks' : 'No tasks'}
        emptyBody={status === 'STOPPED' ? 'Stopped tasks stay visible for a while after they stop.' : runnable ? 'Run a task from a task definition.' : undefined}
        actions={<>
          <SegmentedControl selectedId={status} onChange={(e) => { setStatus(e.detail.selectedId); setSelected([]); }} label="Desired status"
            options={[{ id: 'RUNNING', text: 'Running' }, { id: 'STOPPED', text: 'Stopped' }, { id: 'ALL', text: 'Any' }]} />
          <Button disabled={Boolean(ro) || stoppable.length === 0} disabledReason={ro} onClick={() => confirm({
            title: `Stop ${stoppable.length} task${stoppable.length === 1 ? '' : 's'}?`, confirmLabel: 'Stop',
            body: serviceName ? 'The service starts replacement tasks to keep its desired count.' : 'Stopped tasks can\'t be restarted.',
            onConfirm: async () => {
              for (const t of stoppable) await svc.write('StopTask', { cluster, task: t.taskArn, reason: 'Stopped from Emulator Console' });
              setSelected([]);
              reload();
            },
          })}>Stop</Button>
          {runnable && <Button variant="primary" disabled={Boolean(ro)} disabledReason={ro} onClick={() => setRunning(true)}>Run new task</Button>}
        </>}
        columns={[
          { id: 'task', header: 'Task', cell: (t) => <InternalLink to={`${clusterHref(cluster)}/tasks/${taskId(t.taskArn)}`}>{taskId(t.taskArn)}</InternalLink> },
          { id: 'last', header: 'Last status', cell: (t) => <Status value={t.lastStatus} /> },
          { id: 'desired', header: 'Desired status', cell: (t) => statusLabel(t.desiredStatus) },
          { id: 'td', header: 'Task definition', cell: (t) => <TdLink arn={t.taskDefinitionArn} /> },
          { id: 'group', header: 'Group', cell: (t) => t.group ?? '—' },
          { id: 'launch', header: 'Launch type', cell: (t) => t.launchType ?? '—' },
          { id: 'ip', header: 'Private IP', cell: (t) => privateIp(t) ?? '—' },
          { id: 'created', header: 'Created', sortingField: 'createdAt', cell: (t) => formatDateTime(t.createdAt) },
        ]}
      />
      {running && <RunTaskModal instance={instance} cluster={cluster} onClose={() => setRunning(false)} onDone={() => { setStatus('RUNNING'); reload(); }} />}
    </>
  );
}

function ClusterTasks({ instance, cluster, onChanged }: { instance: Instance; cluster: string; onChanged(): void }) {
  return <TasksTable instance={instance} cluster={cluster} onChanged={onChanged} runnable />;
}

function Infrastructure({ instance, cluster, onChanged }: { instance: Instance; cluster: Cluster; onChanged(): void }) {
  const svc = useService(instance, 'ecs');
  const providers = useAsync(() => svc.read<{ capacityProviders?: Array<{ name: string; status?: string; type?: string; capacityProviderArn?: string }> }>('DescribeCapacityProviders', {}).then((r) => r.capacityProviders ?? []), [svc.read]);
  const instances = useAsync(() => svc.readAll<string>('ListContainerInstances', { cluster: cluster.clusterName }, 'containerInstanceArns', 'nextToken', 'nextToken'), [svc.readAll, cluster.clusterName]);
  const [editing, setEditing] = useState(false);
  const attached = cluster.capacityProviders ?? [];
  const strategy = cluster.defaultCapacityProviderStrategy ?? [];
  const busy = cluster.attachmentsStatus === 'UPDATE_IN_PROGRESS';
  return (
    <SpaceBetween size="l">
      <Table variant="container" items={attached.map((name) => ({ name, info: providers.data?.find((p) => p.name === name), strat: strategy.find((s) => s.capacityProvider === name) }))} trackBy="name"
        header={<Header variant="h2" counter={`(${attached.length})`} description="Capacity providers available to this cluster."
          actions={<Button disabled={svc.readOnly || busy} disabledReason={svc.readOnly ? READ_ONLY_HINT : 'Capacity providers are still updating. Refresh in a moment.'} onClick={() => setEditing(true)}>Update cluster</Button>}>Capacity providers</Header>}
        empty={<EmptyState title="No capacity providers">Tasks use their launch type instead.</EmptyState>}
        columnDefinitions={[
          { id: 'name', header: 'Capacity provider', cell: (r) => r.name },
          { id: 'type', header: 'Type', cell: (r) => r.info?.type ?? (r.name.startsWith('FARGATE') ? r.name : 'Auto Scaling group') },
          { id: 'status', header: 'Status', cell: (r) => (r.info?.status ? <Status value={r.info.status} /> : '—') },
          { id: 'weight', header: 'Default strategy weight', cell: (r) => (r.strat ? String(r.strat.weight ?? 0) : '—') },
          { id: 'base', header: 'Base', cell: (r) => (r.strat ? String(r.strat.base ?? 0) : '—') },
        ]} />
      <Container header={<Header variant="h2">Container instances</Header>}>
        {instances.error ? <ErrorAlert error={instances.error} onRetry={instances.reload} />
          : <Box>{instances.loading && !instances.data ? 'Loading…' : `${instances.data?.length ?? 0} registered. EC2 container instances register with the ECS agent.`}</Box>}
      </Container>
      {editing && <UpdateProvidersModal write={svc.write} cluster={cluster} available={(providers.data ?? []).map((p) => p.name)} onClose={() => setEditing(false)} onDone={onChanged} />}
    </SpaceBetween>
  );
}

function UpdateProvidersModal({ write, cluster, available, onClose, onDone }: { write: Svc['write']; cluster: Cluster; available: string[]; onClose(): void; onDone(): void }) {
  const all = [...new Set([...available, ...(cluster.capacityProviders ?? []), 'FARGATE', 'FARGATE_SPOT'])];
  const [chosen, setChosen] = useState<string[]>(cluster.capacityProviders ?? []);
  const [def, setDef] = useState(cluster.defaultCapacityProviderStrategy?.[0]?.capacityProvider ?? '');
  const effectiveDef = chosen.includes(def) ? def : chosen[0] ?? '';
  return (
    <FormModal title={`Update ${cluster.clusterName}`} submitLabel="Update" onClose={onClose}
      onSubmit={async () => {
        await write('PutClusterCapacityProviders', { cluster: cluster.clusterName, capacityProviders: chosen, defaultCapacityProviderStrategy: effectiveDef ? [{ capacityProvider: effectiveDef, weight: 1 }] : [] }, `Updated ${cluster.clusterName}`);
        onDone();
      }}>
      <FormField label="Capacity providers">
        <Multiselect selectedOptions={chosen.map((c) => opt(c))} options={all.map((c) => opt(c))} onChange={(e) => setChosen(e.detail.selectedOptions.map((o) => o.value!))} placeholder="Choose capacity providers" />
      </FormField>
      <FormField label="Default capacity provider" description="Used when a task or service doesn't set a launch type.">
        <Select selectedOption={effectiveDef ? opt(effectiveDef) : null} options={chosen.map((c) => opt(c))} onChange={(e) => setDef(e.detail.selectedOption.value!)} disabled={!chosen.length} placeholder="None" />
      </FormField>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Run task

function RunTaskModal({ instance, cluster, taskDefinition, onClose, onDone }: { instance: Instance; cluster?: string; taskDefinition?: string; onClose(): void; onDone(cluster: string): void }) {
  const svc = useService(instance, 'ecs');
  const clusters = useClusters(svc);
  const [clusterName, setClusterName] = useState(cluster ?? '');
  const [td, setTd] = useState(taskDefinition ?? '');
  const [def, setDef] = useState<TaskDefinition>();
  const [launch, setLaunch] = useState('FARGATE');
  const [count, setCount] = useState('1');
  const [net, setNet] = useState<NetValue>({ subnets: [], groups: [], publicIp: false });
  const effectiveCluster = clusterName || clusters.data?.[0]?.clusterName || '';
  const awsvpc = def?.networkMode === 'awsvpc';
  const n = Number(count);
  const countError = !Number.isInteger(n) || n < 1 || n > 10 ? 'Enter 1–10.' : undefined;
  const fargateMismatch = launch === 'FARGATE' && def && !(def.compatibilities ?? def.requiresCompatibilities ?? ['FARGATE']).includes('FARGATE');
  return (
    <FormModal title="Run task" submitLabel="Run task" size="large" onClose={onClose}
      disabled={!effectiveCluster || !td || Boolean(countError) || (awsvpc && net.subnets.length === 0)}
      onSubmit={async () => {
        const r = await svc.write<{ tasks?: Task[]; failures?: Array<{ arn?: string; reason?: string; detail?: string }> }>('RunTask', {
          cluster: effectiveCluster, taskDefinition: td, launchType: launch, count: n,
          networkConfiguration: awsvpc ? netConfig(net, launch === 'FARGATE') : undefined,
        }, `Started ${n} task${n === 1 ? '' : 's'}`);
        if (r.failures?.length && !r.tasks?.length) throw new Error(r.failures.map((f) => `${f.reason ?? 'Failed'}${f.detail ? `: ${f.detail}` : ''}`).join('; '));
        onDone(effectiveCluster);
      }}>
      <FormField label="Cluster" errorText={clusters.error?.message}>
        <Select selectedOption={effectiveCluster ? opt(effectiveCluster) : null} options={(clusters.data ?? []).map((c) => opt(c.clusterName))} onChange={(e) => setClusterName(e.detail.selectedOption.value!)}
          disabled={Boolean(cluster)} statusType={clusters.loading ? 'loading' : 'finished'} placeholder="Choose a cluster" empty="No clusters. Create one first." />
      </FormField>
      <TaskDefPicker svc={svc} value={td} onChange={setTd} onLoaded={setDef} lockFamily={Boolean(taskDefinition)} />
      <ColumnLayout columns={2}>
        <FormField label="Launch type" errorText={fargateMismatch ? 'This task definition isn\'t compatible with Fargate.' : undefined}>
          <RadioGroup value={launch} onChange={(e) => setLaunch(e.detail.value)} items={[{ value: 'FARGATE', label: 'Fargate' }, { value: 'EC2', label: 'EC2' }]} />
        </FormField>
        <FormField label="Desired tasks" errorText={countError}><Input type="number" value={count} onChange={(e) => setCount(e.detail.value)} /></FormField>
      </ColumnLayout>
      {awsvpc && (
        <ExpandableSection headerText="Networking" defaultExpanded variant="container" headerDescription="The task definition uses awsvpc network mode.">
          <NetworkFields instance={instance} value={net} onChange={setNet} fargate={launch === 'FARGATE'} />
        </ExpandableSection>
      )}
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Create service

function CreateService({ instance, model }: Omit<ServiceViewProps, 'subpath'>) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const svc = useService(instance, 'ecs');
  const clusters = useClusters(svc);
  const [cluster, setCluster] = useState(params.get('cluster') ?? '');
  const [td, setTd] = useState(params.get('taskDefinition') ?? '');
  const [def, setDef] = useState<TaskDefinition>();
  const [launch, setLaunch] = useState('FARGATE');
  const [name, setName] = useState('');
  const [desired, setDesired] = useState('1');
  const [minPct, setMinPct] = useState('100');
  const [maxPct, setMaxPct] = useState('200');
  const [breaker, setBreaker] = useState(true);
  const [net, setNet] = useState<NetValue>({ subnets: [], groups: [], publicIp: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const effectiveCluster = cluster || clusters.data?.[0]?.clusterName || '';
  const awsvpc = def?.networkMode === 'awsvpc';
  const n = Number(desired);
  const nameError = name && !FAMILY_PATTERN.test(name) ? NAME_HELP : undefined;
  const desiredError = !Number.isInteger(n) || n < 0 ? 'Enter a whole number, 0 or more.' : undefined;
  const minN = Number(minPct);
  const maxN = Number(maxPct);
  const pctError = !Number.isInteger(minN) || !Number.isInteger(maxN) || minN < 0 || maxN < minN ? 'Maximum must be at least the minimum.' : undefined;
  const invalid = !effectiveCluster || !td || !name || Boolean(nameError || desiredError || pctError) || (awsvpc && net.subnets.length === 0);
  const back = effectiveCluster ? clusterHref(effectiveCluster) : `${BASE}/clusters`;
  const submit = async () => {
    if (invalid) return;
    setBusy(true);
    setError(undefined);
    try {
      await svc.write('CreateService', {
        cluster: effectiveCluster, serviceName: name, taskDefinition: td, desiredCount: n, launchType: launch,
        networkConfiguration: awsvpc ? netConfig(net, launch === 'FARGATE') : undefined,
        deploymentConfiguration: { minimumHealthyPercent: minN, maximumPercent: maxN, deploymentCircuitBreaker: { enable: breaker, rollback: breaker } },
      }, `Created service ${name}`);
      navigate(`${clusterHref(effectiveCluster)}/services/${encodeURIComponent(name)}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Clusters', href: `${BASE}/clusters` }, ...(effectiveCluster ? [{ text: effectiveCluster, href: clusterHref(effectiveCluster) }] : []), { text: 'Create service', href: `${BASE}/create-service` }]} title="Create service" />}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Form errorText={error} actions={<SpaceBetween direction="horizontal" size="xs">
          <Button variant="link" formAction="none" onClick={() => navigate(back)}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={svc.readOnly || invalid} disabledReason={svc.readOnly ? READ_ONLY_HINT : undefined}>Create</Button>
        </SpaceBetween>}>
          <SpaceBetween size="l">
            <ReadOnlyAlert readOnly={svc.readOnly} />
            <Container header={<Header variant="h2">Environment</Header>}>
              <SpaceBetween size="l">
                <FormField label="Existing cluster" errorText={clusters.error?.message}>
                  <Select selectedOption={effectiveCluster ? opt(effectiveCluster) : null} options={(clusters.data ?? []).map((c) => opt(c.clusterName))} onChange={(e) => setCluster(e.detail.selectedOption.value!)}
                    statusType={clusters.loading ? 'loading' : 'finished'} placeholder="Choose a cluster" empty="No clusters. Create one first." />
                </FormField>
                <FormField label="Launch type">
                  <RadioGroup value={launch} onChange={(e) => setLaunch(e.detail.value)} items={[{ value: 'FARGATE', label: 'Fargate', description: 'Serverless compute.' }, { value: 'EC2', label: 'EC2', description: 'Container instances in the cluster.' }]} />
                </FormField>
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h2">Deployment configuration</Header>}>
              <SpaceBetween size="l">
                <TaskDefPicker svc={svc} value={td} onChange={setTd} onLoaded={setDef} />
                <FormField label="Service name" errorText={nameError} constraintText={NAME_HELP}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} /></FormField>
                <FormField label="Desired tasks" errorText={desiredError}><Input type="number" value={desired} onChange={(e) => setDesired(e.detail.value)} /></FormField>
                <ExpandableSection headerText="Deployment options">
                  <SpaceBetween size="m">
                    <ColumnLayout columns={2}>
                      <FormField label="Min running tasks %" errorText={pctError}><Input type="number" value={minPct} onChange={(e) => setMinPct(e.detail.value)} /></FormField>
                      <FormField label="Max running tasks %"><Input type="number" value={maxPct} onChange={(e) => setMaxPct(e.detail.value)} /></FormField>
                    </ColumnLayout>
                    <Checkbox checked={breaker} onChange={(e) => setBreaker(e.detail.checked)} description="Stops and rolls back a deployment that can't reach a steady state.">Use the deployment circuit breaker</Checkbox>
                  </SpaceBetween>
                </ExpandableSection>
              </SpaceBetween>
            </Container>
            {awsvpc && (
              <Container header={<Header variant="h2" description="The task definition uses awsvpc network mode.">Networking</Header>}>
                <NetworkFields instance={instance} value={net} onChange={setNet} fargate={launch === 'FARGATE'} />
              </Container>
            )}
          </SpaceBetween>
        </Form>
      </form>
    </ContentLayout>
  );
}

// ---------------------------------------------------------------------------
// Service and task detail

function ServiceDetail({ instance, model, cluster, service }: Omit<ServiceViewProps, 'subpath'> & { cluster: string; service: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const svc = useService(instance, 'ecs');
  const [dialog, setDialog] = useState<'update' | 'delete'>();
  const desc = useAsync(() => svc.read<{ services?: Service[] }>('DescribeServices', { cluster, services: [service] }).then((r) => {
    if (!r.services?.[0]) throw new Error(`Service ${service} doesn't exist in ${cluster}.`);
    return r.services[0];
  }), [svc.read, cluster, service]);
  const s = desc.data;
  usePoll(s && (s.status === 'DRAINING' || s.runningCount !== s.desiredCount || primary(s)?.rolloutState === 'IN_PROGRESS'), desc.reload, desc.data, 4000);
  const tab = params.get('tab') ?? 'tasks';
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  const net = s?.networkConfiguration?.awsvpcConfiguration;
  return (
    <ContentLayout header={<ServiceHeader model={model} title={service}
      trail={[{ text: 'Clusters', href: `${BASE}/clusters` }, { text: cluster, href: clusterHref(cluster) }, { text: service, href: `${clusterHref(cluster)}/services/${encodeURIComponent(service)}` }]}
      actions={s && <>
        <Button disabled={Boolean(ro) || s.status !== 'ACTIVE'} disabledReason={ro} onClick={() => setDialog('delete')}>Delete service</Button>
        <Button variant="primary" disabled={Boolean(ro) || s.status !== 'ACTIVE'} disabledReason={ro} onClick={() => setDialog('update')}>Update service</Button>
      </>} />}>
      {desc.error ? <ErrorAlert error={desc.error} onRetry={desc.reload} /> : !s ? <Box padding="l"><StatusIndicator type="loading">Loading</StatusIndicator></Box> : (
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={svc.readOnly} />
          <Container header={<Header variant="h2" actions={<Button iconName="refresh" ariaLabel="Refresh service" loading={desc.loading} onClick={desc.reload} />}>Service overview</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'Status', value: <Status value={s.status} /> },
              { label: 'Tasks', value: `${s.desiredCount ?? 0} desired | ${s.pendingCount ?? 0} pending | ${s.runningCount ?? 0} running` },
              { label: 'Task definition', value: <TdLink arn={s.taskDefinition} /> },
              { label: 'Deployment status', value: primary(s)?.rolloutState ? <Status value={primary(s)!.rolloutState} /> : '—' },
              { label: 'Launch type', value: s.launchType ?? s.capacityProviderStrategy?.map((p) => p.capacityProvider).join(', ') ?? '—' },
              { label: 'Platform version', value: s.platformVersion ?? '—' },
              { label: 'Created', value: formatDateTime(s.createdAt) },
              { label: 'ARN', value: <Copyable text={s.serviceArn} /> },
            ]} />
          </Container>
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            { id: 'tasks', label: 'Tasks', content: <TasksTable instance={instance} cluster={cluster} serviceName={service} onChanged={desc.reload} /> },
            {
              id: 'deployments', label: 'Deployments', content: (
                <Table variant="container" items={s.deployments ?? []} trackBy="id" header={<Header variant="h2" counter={`(${s.deployments?.length ?? 0})`}>Deployments</Header>}
                  empty={<EmptyState title="No deployments" />}
                  columnDefinitions={[
                    { id: 'id', header: 'Deployment ID', cell: (d) => <Mono>{d.id}</Mono> },
                    { id: 'status', header: 'Status', cell: (d) => statusLabel(d.status) },
                    { id: 'rollout', header: 'Rollout state', cell: (d) => (d.rolloutState ? <Status value={d.rolloutState} /> : '—') },
                    { id: 'td', header: 'Task definition', cell: (d) => <TdLink arn={d.taskDefinition} /> },
                    { id: 'counts', header: 'Tasks', cell: (d) => `${d.runningCount ?? 0} running / ${d.desiredCount ?? 0} desired${d.failedTasks ? ` · ${d.failedTasks} failed` : ''}` },
                    { id: 'updated', header: 'Updated', cell: (d) => formatDateTime(d.updatedAt) },
                  ]} />
              ),
            },
            {
              id: 'events', label: 'Events', content: (
                <ResourceTable title="Events" variant="container" items={s.events ?? []} loading={false} onRefresh={desc.reload} trackBy="id" filterPlaceholder="Filter events" emptyTitle="No events"
                  getText={(e) => e.message ?? ''}
                  columns={[
                    { id: 'time', header: 'Started at', cell: (e) => formatDateTime(e.createdAt) },
                    { id: 'msg', header: 'Message', cell: (e) => e.message ?? '' },
                  ]} />
              ),
            },
            {
              id: 'configuration', label: 'Configuration and networking', content: (
                <SpaceBetween size="l">
                  <Container header={<Header variant="h2">Configuration</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'Scheduling strategy', value: s.schedulingStrategy ?? 'REPLICA' },
                      { label: 'Min running tasks', value: `${s.deploymentConfiguration?.minimumHealthyPercent ?? '—'}%` },
                      { label: 'Max running tasks', value: `${s.deploymentConfiguration?.maximumPercent ?? '—'}%` },
                      { label: 'Circuit breaker', value: s.deploymentConfiguration?.deploymentCircuitBreaker?.enable ? 'On' : 'Off' },
                      { label: 'Subnets', value: net?.subnets?.join(', ') || '—' },
                      { label: 'Security groups', value: net?.securityGroups?.join(', ') || '—' },
                      { label: 'Public IP', value: net?.assignPublicIp === 'ENABLED' ? 'Turned on' : net ? 'Turned off' : '—' },
                    ]} />
                  </Container>
                  <ExpandableSection headerText="DescribeServices response" variant="container"><JsonCode value={s} /></ExpandableSection>
                </SpaceBetween>
              ),
            },
          ]} />
          {dialog === 'update' && <UpdateServiceModal svc={svc} cluster={cluster} service={s} onClose={() => setDialog(undefined)} onDone={desc.reload} />}
          {dialog === 'delete' && <DeleteServiceModal svc={svc} cluster={cluster} service={s} onClose={() => setDialog(undefined)} onDone={() => navigate(clusterHref(cluster))} />}
        </SpaceBetween>
      )}
    </ContentLayout>
  );
}

function TaskDetail({ instance, model, cluster, task }: Omit<ServiceViewProps, 'subpath'> & { cluster: string; task: string }) {
  const svc = useService(instance, 'ecs');
  const [confirmNode, confirm] = useConfirm();
  const desc = useAsync(() => svc.read<{ tasks?: Task[] }>('DescribeTasks', { cluster, tasks: [task] }).then((r) => {
    if (!r.tasks?.[0]) throw new Error(`Task ${task} doesn't exist in ${cluster}.`);
    return r.tasks[0];
  }), [svc.read, cluster, task]);
  const t = desc.data;
  usePoll(t && taskSettling(t), desc.reload, desc.data);
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  const eni = t?.attachments?.find((a) => a.type === 'ElasticNetworkInterface');
  const detail = (k: string) => eni?.details?.find((d: KeyValue) => d.name === k)?.value;
  return (
    <ContentLayout header={<ServiceHeader model={model} title={task}
      trail={[{ text: 'Clusters', href: `${BASE}/clusters` }, { text: cluster, href: clusterHref(cluster) }, { text: 'Tasks', href: `${clusterHref(cluster)}?tab=tasks` }, { text: task, href: `${clusterHref(cluster)}/tasks/${task}` }]}
      actions={t && <Button disabled={Boolean(ro) || t.desiredStatus === 'STOPPED'} disabledReason={ro ?? 'The task is already stopping.'} onClick={() => confirm({
        title: `Stop task ${task}?`, confirmLabel: 'Stop', body: t.group?.startsWith('service:') ? 'The service starts a replacement task.' : 'Stopped tasks can\'t be restarted.',
        onConfirm: async () => { await svc.write('StopTask', { cluster, task: t.taskArn, reason: 'Stopped from Emulator Console' }, `Stopping task ${task}`); desc.reload(); },
      })}>Stop</Button>} />}>
      {confirmNode}
      {desc.error ? <ErrorAlert error={desc.error} onRetry={desc.reload} /> : !t ? <Box padding="l"><StatusIndicator type="loading">Loading</StatusIndicator></Box> : (
        <SpaceBetween size="l">
          {t.stoppedReason && <Alert type={t.lastStatus === 'STOPPED' ? 'info' : 'warning'} header="Stopped reason">{t.stopCode ? `${t.stopCode}: ` : ''}{t.stoppedReason}</Alert>}
          <Container header={<Header variant="h2" actions={<Button iconName="refresh" ariaLabel="Refresh task" loading={desc.loading} onClick={desc.reload} />}>Task overview</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'Last status', value: <Status value={t.lastStatus} /> },
              { label: 'Desired status', value: statusLabel(t.desiredStatus) },
              { label: 'Task definition', value: <TdLink arn={t.taskDefinitionArn} /> },
              { label: 'Group', value: t.group ?? '—' },
              { label: 'Launch type', value: t.launchType ?? '—' },
              { label: 'Platform version', value: t.platformVersion ?? '—' },
              { label: 'CPU | Memory', value: `${t.cpu ?? '—'} | ${t.memory ?? '—'}` },
              { label: 'Health', value: statusLabel(t.healthStatus) },
              { label: 'Created', value: formatDateTime(t.createdAt) },
              { label: 'Started', value: formatDateTime(t.startedAt) },
              { label: 'Stopped', value: formatDateTime(t.stoppedAt) },
              { label: 'ARN', value: <Copyable text={t.taskArn} /> },
            ]} />
          </Container>
          <Container header={<Header variant="h2">Networking</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'Availability Zone', value: t.availabilityZone ?? '—' },
              { label: 'Private IP', value: privateIp(t) ?? '—' },
              { label: 'Subnet', value: detail('subnetId') ?? '—' },
              { label: 'ENI', value: detail('networkInterfaceId') ?? '—' },
            ]} />
          </Container>
          <Table variant="container" items={t.containers ?? []} trackBy="name" header={<Header variant="h2" counter={`(${t.containers?.length ?? 0})`}>Containers</Header>}
            empty={<EmptyState title="No containers" />}
            columnDefinitions={[
              { id: 'name', header: 'Container name', cell: (c) => c.name },
              { id: 'image', header: 'Image', cell: (c) => <Mono>{c.image ?? '—'}</Mono> },
              { id: 'status', header: 'Last status', cell: (c) => <Status value={c.lastStatus} /> },
              { id: 'exit', header: 'Exit code', cell: (c) => (c.exitCode !== undefined ? String(c.exitCode) : '—') },
              { id: 'reason', header: 'Reason', cell: (c) => c.reason ?? '—' },
              { id: 'health', header: 'Health', cell: (c) => statusLabel(c.healthStatus) },
              { id: 'ports', header: 'Network bindings', cell: (c) => c.networkBindings?.map((b) => `${b.hostPort ?? ''}:${b.containerPort ?? ''}/${b.protocol ?? 'tcp'}`).join(', ') || '—' },
            ]} />
          <ExpandableSection headerText="DescribeTasks response" variant="container"><JsonCode value={t} /></ExpandableSection>
        </SpaceBetween>
      )}
    </ContentLayout>
  );
}

// ---------------------------------------------------------------------------
// Task definitions

interface FamilyRow { family: string; latest: string; count: number }

function TaskDefinitions({ instance }: { instance: Instance }) {
  const navigate = useNavigate();
  const svc = useService(instance, 'ecs');
  const [status, setStatus] = useState('ACTIVE');
  const [selected, setSelected] = useState<FamilyRow[]>([]);
  const [running, setRunning] = useState<string>();
  const rows = useAsync(async () => {
    const arns = await svc.readAll<string>('ListTaskDefinitions', { status }, 'taskDefinitionArns', 'nextToken', 'nextToken');
    const by = new Map<string, number[]>();
    for (const a of arns) {
      const [f, r] = tdName(a).split(':');
      by.set(f, [...(by.get(f) ?? []), Number(r)]);
    }
    return [...by.entries()].map(([family, revs]): FamilyRow => ({ family, latest: `${family}:${Math.max(...revs)}`, count: revs.length })).sort((a, b) => a.family.localeCompare(b.family));
  }, [svc.readAll, status]);
  const sel = selected[0] && rows.data?.find((r) => r.family === selected[0].family);
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  return (
    <>
      <ConsoleTable<FamilyRow>
        title="Task definitions"
        prefsKey="families"
        items={rows.data}
        loading={rows.loading}
        error={rows.error}
        onRefresh={rows.reload}
        trackBy={(r) => r.family}
        selectionType="single"
        selectedItems={sel ? [sel] : []}
        onSelectionChange={setSelected}
        filterPlaceholder="Filter task definitions"
        getText={(r) => r.family}
        emptyTitle={status === 'ACTIVE' ? 'No task definitions' : 'No inactive task definitions'}
        emptyBody={status === 'ACTIVE' ? 'A task definition describes the containers a task runs.' : undefined}
        emptyAction={status === 'ACTIVE' ? <Button disabled={Boolean(ro)} disabledReason={ro} onClick={() => navigate(`${BASE}/create-task-definition`)}>Create new task definition</Button> : undefined}
        actions={<>
          <SegmentedControl selectedId={status} onChange={(e) => { setStatus(e.detail.selectedId); setSelected([]); }} label="Status" options={[{ id: 'ACTIVE', text: 'Active' }, { id: 'INACTIVE', text: 'Inactive' }]} />
          <DeployDropdown disabled={!sel || status !== 'ACTIVE'} readOnly={svc.readOnly} onRun={() => sel && setRunning(sel.latest)} onService={() => sel && navigate(`${BASE}/create-service?taskDefinition=${encodeURIComponent(sel.latest)}`)} />
          <Button disabled={Boolean(ro) || !sel} disabledReason={ro} onClick={() => sel && navigate(`${BASE}/create-task-definition?from=${encodeURIComponent(sel.latest)}`)}>Create new revision</Button>
          <Button variant="primary" disabled={Boolean(ro)} disabledReason={ro} onClick={() => navigate(`${BASE}/create-task-definition`)}>Create new task definition</Button>
        </>}
        columns={[
          { id: 'family', header: 'Task definition', sortingField: 'family', cell: (r) => <InternalLink to={`${BASE}/task-definitions/${encodeURIComponent(r.family)}`}>{r.family}</InternalLink> },
          { id: 'latest', header: 'Latest revision', cell: (r) => <InternalLink to={tdHref(r.latest)}>{r.latest}</InternalLink> },
          { id: 'count', header: status === 'ACTIVE' ? 'Active revisions' : 'Inactive revisions', sortingField: 'count', cell: (r) => String(r.count) },
        ]}
      />
      {running && <RunTaskModal instance={instance} taskDefinition={running} onClose={() => setRunning(undefined)} onDone={(c) => navigate(`${clusterHref(c)}?tab=tasks`)} />}
    </>
  );
}

function DeployDropdown({ disabled, readOnly, onRun, onService }: { disabled: boolean; readOnly: boolean; onRun(): void; onService(): void }) {
  const items: ButtonDropdownProps.Item[] = [
    { id: 'run', text: 'Run task', disabled: readOnly, disabledReason: READ_ONLY_HINT },
    { id: 'service', text: 'Create service', disabled: readOnly, disabledReason: READ_ONLY_HINT },
  ];
  return <ButtonDropdown items={items} disabled={disabled} onItemClick={(e) => (e.detail.id === 'run' ? onRun() : onService())}>Deploy</ButtonDropdown>;
}

interface RevisionRow { arn: string; revision: number; status: string; registeredAt?: string; compat?: string[]; cpu?: string; memory?: string }

function FamilyDetail({ instance, model, family }: Omit<ServiceViewProps, 'subpath'> & { family: string }) {
  const navigate = useNavigate();
  const svc = useService(instance, 'ecs');
  const { notify } = useApp();
  const [confirmNode, confirm] = useConfirm();
  const [selected, setSelected] = useState<RevisionRow[]>([]);
  const [running, setRunning] = useState<string>();
  const revs = useAsync(async () => {
    const lists = await Promise.all(['ACTIVE', 'INACTIVE'].map((status) => svc.readAll<string>('ListTaskDefinitions', { familyPrefix: family, status }, 'taskDefinitionArns', 'nextToken', 'nextToken')
      .then((arns) => arns.filter((a) => tdName(a).split(':')[0] === family).map((arn) => ({ arn, status })))));
    const all = lists.flat();
    const described = await Promise.all(all.slice(0, 100).map((r) => svc.read<{ taskDefinition?: TaskDefinition }>('DescribeTaskDefinition', { taskDefinition: r.arn }).then((x) => x.taskDefinition).catch(() => undefined)));
    return all.map((r, i): RevisionRow => {
      const d = described[i];
      return { arn: r.arn, revision: Number(tdName(r.arn).split(':')[1]), status: d?.status ?? r.status, registeredAt: d?.registeredAt, compat: d?.requiresCompatibilities, cpu: d?.cpu, memory: d?.memory };
    }).sort((a, b) => b.revision - a.revision);
  }, [svc.read, svc.readAll, family]);
  const active = selected.filter((r) => r.status === 'ACTIVE');
  const inactive = selected.filter((r) => r.status === 'INACTIVE');
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  const latest = revs.data?.find((r) => r.status === 'ACTIVE');
  const actionItems: ButtonDropdownProps.Item[] = [
    { id: 'deregister', text: 'Deregister', disabled: Boolean(ro) || active.length === 0, disabledReason: ro ?? 'Select active revisions.' },
    { id: 'delete', text: 'Delete', disabled: Boolean(ro) || inactive.length === 0 || inactive.length > 10, disabledReason: ro ?? (inactive.length > 10 ? 'Delete up to 10 at a time.' : 'Only inactive revisions can be deleted. Deregister them first.') },
  ];
  return (
    <ContentLayout header={<ServiceHeader model={model} title={family} trail={[{ text: 'Task definitions', href: `${BASE}/task-definitions` }, { text: family, href: `${BASE}/task-definitions/${encodeURIComponent(family)}` }]}
      actions={<>
        <DeployDropdown disabled={!latest} readOnly={svc.readOnly} onRun={() => latest && setRunning(tdName(latest.arn))} onService={() => latest && navigate(`${BASE}/create-service?taskDefinition=${encodeURIComponent(tdName(latest.arn))}`)} />
        <Button variant="primary" disabled={Boolean(ro) || !revs.data?.length} disabledReason={ro} onClick={() => navigate(`${BASE}/create-task-definition?from=${encodeURIComponent(tdName((latest ?? revs.data![0]).arn))}`)}>Create new revision</Button>
      </>} />}>
      {confirmNode}
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={svc.readOnly} />
        <ConsoleTable<RevisionRow>
          title="Revisions"
          prefsKey="revisions"
          items={revs.data}
          loading={revs.loading}
          error={revs.error}
          onRefresh={revs.reload}
          trackBy={(r) => r.arn}
          selectionType="multi"
          selectedItems={selected}
          onSelectionChange={setSelected}
          filterPlaceholder="Filter revisions"
          getText={(r) => `${family}:${r.revision} ${r.status}`}
          emptyTitle="No revisions"
          emptyBody="Deleted revisions are no longer listed."
          actions={<ButtonDropdown items={actionItems} onItemClick={(e) => {
            if (e.detail.id === 'deregister') confirm({
              title: `Deregister ${active.length} revision${active.length === 1 ? '' : 's'}?`, confirmLabel: 'Deregister',
              body: `${active.map((r) => `${family}:${r.revision}`).join(', ')} become inactive. Running tasks and services keep working, but you can't start new ones from ${active.length === 1 ? 'it' : 'them'}.`,
              onConfirm: async () => {
                for (const r of active) await svc.write('DeregisterTaskDefinition', { taskDefinition: r.arn });
                notify({ type: 'success', content: `Deregistered ${active.length} revision${active.length === 1 ? '' : 's'}`, autoDismissMs: 4000 });
                setSelected([]);
                revs.reload();
              },
            });
            else confirm({
              title: `Delete ${inactive.length} revision${inactive.length === 1 ? '' : 's'}?`,
              body: `${inactive.map((r) => `${family}:${r.revision}`).join(', ')} are permanently deleted.`,
              onConfirm: async () => {
                await svc.write('DeleteTaskDefinitions', { taskDefinitions: inactive.map((r) => r.arn) }, `Deleting ${inactive.length} revision${inactive.length === 1 ? '' : 's'}`);
                setSelected([]);
                revs.reload();
              },
            });
          }}>Actions</ButtonDropdown>}
          columns={[
            { id: 'rev', header: 'Revision', sortingField: 'revision', cell: (r) => <InternalLink to={`${BASE}/task-definitions/${encodeURIComponent(family)}/${r.revision}`}>{`${family}:${r.revision}`}</InternalLink> },
            { id: 'status', header: 'Status', cell: (r) => <Status value={r.status} /> },
            { id: 'compat', header: 'Launch types', cell: (r) => r.compat?.join(', ') || '—' },
            { id: 'size', header: 'CPU | Memory', cell: (r) => (r.cpu || r.memory ? `${r.cpu ?? '—'} | ${r.memory ?? '—'}` : '—') },
            { id: 'registered', header: 'Registered', sortingField: 'registeredAt', cell: (r) => formatDateTime(r.registeredAt) },
          ]}
        />
      </SpaceBetween>
      {running && <RunTaskModal instance={instance} taskDefinition={running} onClose={() => setRunning(undefined)} onDone={(c) => navigate(`${clusterHref(c)}?tab=tasks`)} />}
    </ContentLayout>
  );
}

function RevisionDetail({ instance, model, family, revision }: Omit<ServiceViewProps, 'subpath'> & { family: string; revision: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const svc = useService(instance, 'ecs');
  const [confirmNode, confirm] = useConfirm();
  const [running, setRunning] = useState(false);
  const ref = `${family}:${revision}`;
  const desc = useAsync(() => svc.read<{ taskDefinition?: TaskDefinition }>('DescribeTaskDefinition', { taskDefinition: ref }).then((r) => r.taskDefinition!), [svc.read, ref]);
  const td = desc.data;
  const tab = params.get('tab') ?? 'containers';
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  const active = td?.status === 'ACTIVE';
  return (
    <ContentLayout header={<ServiceHeader model={model} title={ref}
      trail={[{ text: 'Task definitions', href: `${BASE}/task-definitions` }, { text: family, href: `${BASE}/task-definitions/${encodeURIComponent(family)}` }, { text: revision, href: tdHref(ref) }]}
      actions={td && <>
        <Button disabled={Boolean(ro) || !active} disabledReason={ro ?? 'Already inactive.'} onClick={() => confirm({
          title: `Deregister ${ref}?`, confirmLabel: 'Deregister', body: 'The revision becomes inactive. Running tasks and services keep working, but you can\'t start new ones from it.',
          onConfirm: async () => { await svc.write('DeregisterTaskDefinition', { taskDefinition: td.taskDefinitionArn }, `Deregistered ${ref}`); desc.reload(); },
        })}>Deregister</Button>
        <DeployDropdown disabled={!active} readOnly={svc.readOnly} onRun={() => setRunning(true)} onService={() => navigate(`${BASE}/create-service?taskDefinition=${encodeURIComponent(ref)}`)} />
        <Button variant="primary" disabled={Boolean(ro)} disabledReason={ro} onClick={() => navigate(`${BASE}/create-task-definition?from=${encodeURIComponent(ref)}`)}>Create new revision</Button>
      </>} />}>
      {confirmNode}
      {desc.error ? <ErrorAlert error={desc.error} onRetry={desc.reload} /> : !td ? <Box padding="l"><StatusIndicator type="loading">Loading</StatusIndicator></Box> : (
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={svc.readOnly} />
          <Container header={<Header variant="h2">Overview</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'ARN', value: <Copyable text={td.taskDefinitionArn} /> },
              { label: 'Status', value: <Status value={td.status} /> },
              { label: 'App environment', value: td.requiresCompatibilities?.join(', ') || td.compatibilities?.join(', ') || '—' },
              { label: 'Network mode', value: td.networkMode ?? 'bridge' },
              { label: 'Operating system/Architecture', value: td.runtimePlatform ? `${td.runtimePlatform.operatingSystemFamily ?? 'LINUX'}/${td.runtimePlatform.cpuArchitecture ?? 'X86_64'}` : 'Linux/X86_64' },
              { label: 'Task CPU | Memory', value: `${td.cpu ?? '—'} | ${td.memory ?? '—'}` },
              { label: 'Task role', value: td.taskRoleArn ? lastPart(td.taskRoleArn) : '—' },
              { label: 'Task execution role', value: td.executionRoleArn ? lastPart(td.executionRoleArn) : '—' },
              { label: 'Registered', value: formatDateTime(td.registeredAt) },
            ]} />
          </Container>
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            {
              id: 'containers', label: 'Containers', content: (
                <SpaceBetween size="l">
                  <Table variant="container" items={td.containerDefinitions} trackBy="name" header={<Header variant="h2" counter={`(${td.containerDefinitions.length})`}>Containers</Header>}
                    columnDefinitions={[
                      { id: 'name', header: 'Container name', cell: (c) => c.name },
                      { id: 'image', header: 'Image', cell: (c) => <Mono>{c.image}</Mono> },
                      { id: 'essential', header: 'Essential', cell: (c) => (c.essential === false ? 'No' : 'Yes') },
                      { id: 'cpu', header: 'CPU', cell: (c) => String(c.cpu ?? 0) },
                      { id: 'mem', header: 'Memory hard/soft limit', cell: (c) => `${c.memory ?? '—'} / ${c.memoryReservation ?? '—'}` },
                      { id: 'ports', header: 'Port mappings', cell: (c) => c.portMappings?.map((p) => `${p.containerPort}/${p.protocol ?? 'tcp'}`).join(', ') || '—' },
                    ]} />
                  {td.containerDefinitions.map((c) => (
                    <ExpandableSection key={c.name} variant="container" headerText={c.name} headerDescription={c.image}>
                      <SpaceBetween size="m">
                        <KeyValuePairs columns={3} items={[
                          { label: 'Command', value: c.command?.length ? <Mono>{c.command.join(' ')}</Mono> : '—' },
                          { label: 'Entry point', value: c.entryPoint?.length ? <Mono>{c.entryPoint.join(' ')}</Mono> : '—' },
                          { label: 'Port mappings', value: c.portMappings?.map((p) => `${p.containerPort}${p.hostPort && p.hostPort !== p.containerPort ? `→${p.hostPort}` : ''}/${p.protocol ?? 'tcp'}`).join(', ') || '—' },
                        ]} />
                        <Table variant="embedded" items={c.environment ?? []} trackBy="name" header={<Header variant="h3" counter={`(${c.environment?.length ?? 0})`}>Environment variables</Header>}
                          empty={<Box color="text-body-secondary">No environment variables.</Box>}
                          columnDefinitions={[{ id: 'k', header: 'Key', cell: (e) => <Mono>{e.name}</Mono> }, { id: 'v', header: 'Value', cell: (e) => <Mono>{e.value ?? ''}</Mono> }]} />
                      </SpaceBetween>
                    </ExpandableSection>
                  ))}
                </SpaceBetween>
              ),
            },
            { id: 'json', label: 'JSON', content: <Container><JsonCode value={td} /></Container> },
          ]} />
        </SpaceBetween>
      )}
      {running && td && <RunTaskModal instance={instance} taskDefinition={ref} onClose={() => setRunning(false)} onDone={(c) => navigate(`${clusterHref(c)}?tab=tasks`)} />}
    </ContentLayout>
  );
}

// ---------------------------------------------------------------------------
// Task definition editor

interface PortRow { containerPort: string; protocol: string; name: string }
interface EnvRow { name: string; value: string }
interface ContainerForm { name: string; image: string; essential: boolean; cpu: string; memory: string; memoryReservation: string; ports: PortRow[]; env: EnvRow[]; command: string; extra: Record<string, unknown> }
interface TdForm { family: string; fargate: boolean; ec2: boolean; os: string; arch: string; networkMode: string; cpu: string; memory: string; taskRole: string; execRole: string; containers: ContainerForm[]; extra: Record<string, unknown> }

const CONTAINER_KEYS = ['name', 'image', 'essential', 'cpu', 'memory', 'memoryReservation', 'portMappings', 'environment', 'command'];
const TD_KEYS = ['family', 'requiresCompatibilities', 'runtimePlatform', 'networkMode', 'cpu', 'memory', 'taskRoleArn', 'executionRoleArn', 'containerDefinitions'];

function emptyContainer(i: number): ContainerForm {
  return { name: i === 0 ? 'app' : `container-${i + 1}`, image: '', essential: true, cpu: '', memory: '', memoryReservation: '', ports: [], env: [], command: '', extra: {} };
}

function emptyForm(): TdForm {
  return { family: '', fargate: true, ec2: false, os: 'LINUX', arch: 'X86_64', networkMode: 'awsvpc', cpu: '1024', memory: '3072', taskRole: '', execRole: '', containers: [emptyContainer(0)], extra: {} };
}

function pick(obj: Record<string, unknown>, skip: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (!skip.includes(k)) out[k] = v;
  return out;
}

function fromJson(raw: Record<string, unknown>): TdForm {
  const td = toRegisterInput(raw) as Partial<TaskDefinition>;
  const compat = td.requiresCompatibilities ?? [];
  return {
    family: td.family ?? '',
    fargate: compat.includes('FARGATE'),
    ec2: compat.includes('EC2') || compat.length === 0,
    os: td.runtimePlatform?.operatingSystemFamily ?? 'LINUX',
    arch: td.runtimePlatform?.cpuArchitecture ?? 'X86_64',
    networkMode: td.networkMode ?? 'bridge',
    cpu: td.cpu ?? '',
    memory: td.memory ?? '',
    taskRole: td.taskRoleArn ?? '',
    execRole: td.executionRoleArn ?? '',
    containers: (td.containerDefinitions ?? []).map((c: ContainerDefinition) => ({
      name: c.name ?? '', image: c.image ?? '', essential: c.essential !== false,
      cpu: c.cpu ? String(c.cpu) : '', memory: c.memory ? String(c.memory) : '', memoryReservation: c.memoryReservation ? String(c.memoryReservation) : '',
      ports: (c.portMappings ?? []).map((p) => ({ containerPort: String(p.containerPort ?? ''), protocol: p.protocol ?? 'tcp', name: p.name ?? '' })),
      env: (c.environment ?? []).map((e) => ({ name: e.name, value: e.value ?? '' })),
      command: (c.command ?? []).join(','),
      extra: pick(c as Record<string, unknown>, [...CONTAINER_KEYS, 'hostPort']),
    })),
    extra: pick(td as Record<string, unknown>, TD_KEYS),
  };
}

function toJson(f: TdForm): Record<string, unknown> {
  const compat = [...(f.fargate ? ['FARGATE'] : []), ...(f.ec2 ? ['EC2'] : [])];
  const num = (s: string) => (s.trim() === '' ? undefined : Number(s));
  return {
    ...f.extra,
    family: f.family,
    requiresCompatibilities: compat.length ? compat : undefined,
    runtimePlatform: { operatingSystemFamily: f.os, cpuArchitecture: f.arch },
    networkMode: f.networkMode,
    cpu: f.cpu || undefined,
    memory: f.memory || undefined,
    taskRoleArn: f.taskRole || undefined,
    executionRoleArn: f.execRole || undefined,
    containerDefinitions: f.containers.map((c) => ({
      ...c.extra,
      name: c.name,
      image: c.image,
      essential: c.essential,
      cpu: num(c.cpu),
      memory: num(c.memory),
      memoryReservation: num(c.memoryReservation),
      portMappings: c.ports.map((p) => ({ containerPort: Number(p.containerPort), protocol: p.protocol, name: p.name || undefined })),
      environment: c.env.filter((e) => e.name).map((e) => ({ name: e.name, value: e.value })),
      command: c.command.trim() ? c.command.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    })),
  };
}

function formErrors(f: TdForm): string[] {
  const errs: string[] = [];
  if (!FAMILY_PATTERN.test(f.family)) errs.push(`Task definition family: ${NAME_HELP}`);
  if (!f.fargate && !f.ec2) errs.push('Choose at least one launch type.');
  if (f.fargate && (!f.cpu || !f.memory)) errs.push('Fargate needs task CPU and memory.');
  if (!f.containers.length) errs.push('Add at least one container.');
  const names = new Set<string>();
  f.containers.forEach((c, i) => {
    const label = c.name || `Container ${i + 1}`;
    if (!FAMILY_PATTERN.test(c.name)) errs.push(`${label}: name must be ${NAME_HELP.toLowerCase()}`);
    if (names.has(c.name)) errs.push(`${label}: container names must be unique.`);
    names.add(c.name);
    if (!c.image.trim()) errs.push(`${label}: enter an image URI.`);
    if (!f.fargate && !c.memory && !c.memoryReservation && !f.memory) errs.push(`${label}: set a memory limit or task memory.`);
    for (const p of c.ports) if (!/^\d+$/.test(p.containerPort) || Number(p.containerPort) < 1 || Number(p.containerPort) > 65535) errs.push(`${label}: container ports must be 1–65535.`);
    for (const k of ['cpu', 'memory', 'memoryReservation'] as const) if (c[k] && !/^\d+$/.test(c[k])) errs.push(`${label}: ${k} must be a whole number.`);
  });
  if (!f.containers.some((c) => c.essential)) errs.push('At least one container must be essential.');
  return [...new Set(errs)];
}

function TaskDefinitionEditor({ instance, model }: Omit<ServiceViewProps, 'subpath'>) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const from = params.get('from') ?? '';
  const svc = useService(instance, 'ecs');
  const iam = useService(instance, 'iam');
  const roles = useAsync(() => iam.readAll<{ RoleName: string; Arn: string }>('ListRoles', {}, 'Roles', 'Marker', 'Marker'), [iam.readAll]);
  const source = useAsync(() => (from ? svc.read<{ taskDefinition?: TaskDefinition }>('DescribeTaskDefinition', { taskDefinition: from }).then((r) => r.taskDefinition) : Promise.resolve(undefined)), [svc.read, from]);
  const [form, setForm] = useState<TdForm>(emptyForm);
  const [mode, setMode] = useState<'form' | 'json'>('form');
  const [text, setText] = useState('');
  const [jsonError, setJsonError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [submitted, setSubmitted] = useState(false);
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current || !source.data) return;
    loaded.current = true;
    setForm(fromJson(source.data as Record<string, unknown>));
  }, [source.data]);

  const set = (patch: Partial<TdForm>) => setForm((f) => ({ ...f, ...patch }));
  const setC = (i: number, patch: Partial<ContainerForm>) => setForm((f) => ({ ...f, containers: f.containers.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));
  const errors = formErrors(form);
  const size = FARGATE_SIZES.find((s) => s.cpu === form.cpu);
  const roleOptions = [opt('', 'None'), ...(roles.data ?? []).filter((r) => !r.Arn.includes(':role/aws-service-role/')).map((r) => ({ value: r.Arn, label: r.RoleName, description: r.Arn }))];
  const roleOpt = (arn: string) => roleOptions.find((o) => o.value === arn) ?? (arn ? opt(arn, lastPart(arn)) : roleOptions[0]);

  const switchMode = (next: string) => {
    if (next === mode) return;
    if (next === 'json') { setText(JSON.stringify(toJson(form), null, 2)); setJsonError(undefined); setMode('json'); return; }
    const p = parseJson(text);
    if (p.error || typeof p.value !== 'object' || p.value === null || Array.isArray(p.value)) { setJsonError(p.error ?? 'Enter a JSON object.'); return; }
    setForm(fromJson(p.value as Record<string, unknown>));
    setMode('form');
  };

  const submit = async () => {
    setSubmitted(true);
    let input: Record<string, unknown>;
    if (mode === 'json') {
      const p = parseJson(text);
      if (p.error || typeof p.value !== 'object' || p.value === null || Array.isArray(p.value)) { setJsonError(p.error ?? 'Enter a JSON object.'); return; }
      input = toRegisterInput(p.value as Record<string, unknown>);
    } else {
      if (errors.length) return;
      input = toJson(form);
    }
    setBusy(true);
    setError(undefined);
    try {
      const r = await svc.write<{ taskDefinition?: TaskDefinition }>('RegisterTaskDefinition', input, 'Task definition registered');
      const td = r.taskDefinition;
      navigate(td ? tdHref(td.taskDefinitionArn) : `${BASE}/task-definitions`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const title = from ? `Create new revision of ${from.split(':')[0]}` : 'Create new task definition';
  return (
    <ContentLayout header={<ServiceHeader model={model} title={title} trail={[{ text: 'Task definitions', href: `${BASE}/task-definitions` }, { text: from ? 'Create new revision' : 'Create', href: `${BASE}/create-task-definition` }]} />}>
      {source.error ? <ErrorAlert error={source.error} onRetry={source.reload} /> : from && !source.data ? <Box padding="l"><StatusIndicator type="loading">Loading {from}</StatusIndicator></Box> : (
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <Form errorText={error ?? (submitted && mode === 'form' && errors.length ? 'Fix the errors below.' : undefined)}
            actions={<SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" formAction="none" onClick={() => navigate(from ? tdHref(from) : `${BASE}/task-definitions`)}>Cancel</Button>
              <Button variant="primary" loading={busy} disabled={svc.readOnly} disabledReason={READ_ONLY_HINT}>Create</Button>
            </SpaceBetween>}>
            <SpaceBetween size="l">
              <ReadOnlyAlert readOnly={svc.readOnly} />
              <SegmentedControl selectedId={mode} onChange={(e) => switchMode(e.detail.selectedId)} label="Editor" options={[{ id: 'form', text: 'Form' }, { id: 'json', text: 'JSON' }]} />
              {mode === 'json' ? (
                <Container header={<Header variant="h2" description="RegisterTaskDefinition input. Read-only fields such as revision and status are dropped.">Task definition JSON</Header>}>
                  <SpaceBetween size="s">
                    {jsonError && <Alert type="error">{jsonError}</Alert>}
                    <JsonField label="JSON" value={text} onChange={(v) => { setText(v); setJsonError(undefined); }} rows={28} />
                  </SpaceBetween>
                </Container>
              ) : (
                <>
                  {submitted && errors.length > 0 && <Alert type="error" header="Fix these first">{errors.map((e) => <div key={e}>{e}</div>)}</Alert>}
                  <Container header={<Header variant="h2">Task definition configuration</Header>}>
                    <FormField label="Task definition family" constraintText={NAME_HELP} errorText={submitted && !FAMILY_PATTERN.test(form.family) ? 'Enter a family name.' : undefined}>
                      <Input value={form.family} onChange={(e) => set({ family: e.detail.value.trim() })} disabled={Boolean(from)} placeholder="my-app" />
                    </FormField>
                  </Container>
                  <Container header={<Header variant="h2">Infrastructure requirements</Header>}>
                    <SpaceBetween size="l">
                      <FormField label="Launch type">
                        <SpaceBetween size="xs" direction="horizontal">
                          <Checkbox checked={form.fargate} onChange={(e) => set({ fargate: e.detail.checked, networkMode: e.detail.checked ? 'awsvpc' : form.networkMode })}>AWS Fargate</Checkbox>
                          <Checkbox checked={form.ec2} onChange={(e) => set({ ec2: e.detail.checked })}>Amazon EC2 instances</Checkbox>
                        </SpaceBetween>
                      </FormField>
                      <ColumnLayout columns={3}>
                        <FormField label="Operating system/Architecture">
                          <Select selectedOption={opt(`${form.os}/${form.arch}`, `${form.os === 'LINUX' ? 'Linux' : form.os}/${form.arch}`)}
                            options={[opt('LINUX/X86_64', 'Linux/X86_64'), opt('LINUX/ARM64', 'Linux/ARM64')]}
                            onChange={(e) => { const [os, arch] = e.detail.selectedOption.value!.split('/'); set({ os, arch }); }} />
                        </FormField>
                        <FormField label="Network mode" description={form.fargate ? 'Fargate requires awsvpc.' : undefined}>
                          <Select selectedOption={opt(form.networkMode)} disabled={form.fargate} options={['awsvpc', 'bridge', 'host', 'none'].map((m) => opt(m))} onChange={(e) => set({ networkMode: e.detail.selectedOption.value! })} />
                        </FormField>
                      </ColumnLayout>
                      <ColumnLayout columns={2}>
                        <FormField label={form.fargate ? 'CPU' : <span>CPU <i>- optional</i></span>}>
                          <Select selectedOption={form.cpu ? opt(form.cpu, FARGATE_SIZES.find((s) => s.cpu === form.cpu)?.label ?? form.cpu) : opt('', 'None')}
                            options={[...(form.fargate ? [] : [opt('', 'None')]), ...FARGATE_SIZES.map((s) => opt(s.cpu, s.label))]}
                            onChange={(e) => {
                              const cpu = e.detail.selectedOption.value!;
                              const s = FARGATE_SIZES.find((x) => x.cpu === cpu);
                              set({ cpu, memory: s && !s.memory.includes(Number(form.memory)) ? String(s.memory[0]) : form.memory });
                            }} />
                        </FormField>
                        <FormField label={form.fargate ? 'Memory' : <span>Memory <i>- optional</i></span>}>
                          <Select selectedOption={form.memory ? opt(form.memory, memLabel(Number(form.memory))) : opt('', 'None')}
                            options={[...(form.fargate ? [] : [opt('', 'None')]), ...(size?.memory ?? [512, 1024, 2048, 4096, 8192]).map((m) => opt(String(m), memLabel(m)))]}
                            onChange={(e) => set({ memory: e.detail.selectedOption.value! })} />
                        </FormField>
                        <FormField label={<span>Task role <i>- optional</i></span>} description="Lets containers call AWS APIs.">
                          <Select selectedOption={roleOpt(form.taskRole)} options={roleOptions} onChange={(e) => set({ taskRole: e.detail.selectedOption.value! })} filteringType="auto" statusType={roles.loading ? 'loading' : 'finished'} />
                        </FormField>
                        <FormField label={<span>Task execution role <i>- optional</i></span>} description="Lets ECS pull images and write logs.">
                          <Select selectedOption={roleOpt(form.execRole)} options={roleOptions} onChange={(e) => set({ execRole: e.detail.selectedOption.value! })} filteringType="auto" statusType={roles.loading ? 'loading' : 'finished'} />
                        </FormField>
                      </ColumnLayout>
                    </SpaceBetween>
                  </Container>
                  {form.containers.map((c, i) => (
                    <ContainerEditor key={i} index={i} c={c} onChange={(p) => setC(i, p)} fargate={form.fargate}
                      onRemove={form.containers.length > 1 ? () => setForm((f) => ({ ...f, containers: f.containers.filter((_, j) => j !== i) })) : undefined} />
                  ))}
                  <Button iconName="add-plus" formAction="none" onClick={() => setForm((f) => ({ ...f, containers: [...f.containers, { ...emptyContainer(f.containers.length), essential: false }] }))}>Add container</Button>
                </>
              )}
            </SpaceBetween>
          </Form>
        </form>
      )}
    </ContentLayout>
  );
}

function ContainerEditor({ index, c, onChange, onRemove, fargate }: { index: number; c: ContainerForm; onChange(p: Partial<ContainerForm>): void; onRemove?(): void; fargate: boolean }) {
  const setPort = (i: number, p: Partial<PortRow>) => onChange({ ports: c.ports.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const setEnv = (i: number, p: Partial<EnvRow>) => onChange({ env: c.env.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const dupEnv = (n: string) => n !== '' && c.env.filter((e) => e.name === n).length > 1;
  return (
    <Container header={<Header variant="h2" actions={onRemove && <Button formAction="none" onClick={onRemove}>Remove</Button>}>{`Container - ${index + 1}`}{c.essential ? ' (essential)' : ''}</Header>}>
      <SpaceBetween size="l">
        <ColumnLayout columns={3}>
          <FormField label="Name"><Input value={c.name} onChange={(e) => onChange({ name: e.detail.value.trim() })} /></FormField>
          <FormField label="Image URI" description="For example nginx:latest or an ECR repository URI." stretch>
            <Input value={c.image} onChange={(e) => onChange({ image: e.detail.value.trim() })} placeholder="public.ecr.aws/nginx/nginx:latest" />
          </FormField>
          <FormField label="Essential container">
            <RadioGroup value={c.essential ? 'yes' : 'no'} onChange={(e) => onChange({ essential: e.detail.value === 'yes' })} items={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} />
          </FormField>
        </ColumnLayout>
        <FormField label="Port mappings" stretch description={fargate ? 'With awsvpc, the host port equals the container port.' : undefined}>
          <AttributeEditor
            items={c.ports}
            addButtonText="Add port mapping"
            removeButtonText="Remove"
            empty="No port mappings."
            onAddButtonClick={() => onChange({ ports: [...c.ports, { containerPort: c.ports.length ? '' : '80', protocol: 'tcp', name: '' }] })}
            onRemoveButtonClick={(e) => onChange({ ports: c.ports.filter((_, i) => i !== e.detail.itemIndex) })}
            definition={[
              { label: 'Container port', control: (p, i) => <Input type="number" value={p.containerPort} onChange={(e) => setPort(i, { containerPort: e.detail.value })} />, errorText: (p) => (p.containerPort && (Number(p.containerPort) < 1 || Number(p.containerPort) > 65535) ? '1–65535' : undefined) },
              { label: 'Protocol', control: (p, i) => <Select selectedOption={opt(p.protocol, p.protocol.toUpperCase())} options={[opt('tcp', 'TCP'), opt('udp', 'UDP')]} onChange={(e) => setPort(i, { protocol: e.detail.selectedOption.value! })} /> },
              { label: <span>Port name <i>- optional</i></span>, control: (p, i) => <Input value={p.name} onChange={(e) => setPort(i, { name: e.detail.value.trim() })} placeholder={`${c.name || 'app'}-${p.containerPort || 'port'}-${p.protocol}`} /> },
            ]}
          />
        </FormField>
        <FormField label="Environment variables" stretch>
          <AttributeEditor
            items={c.env}
            addButtonText="Add environment variable"
            removeButtonText="Remove"
            empty="No environment variables."
            onAddButtonClick={() => onChange({ env: [...c.env, { name: '', value: '' }] })}
            onRemoveButtonClick={(e) => onChange({ env: c.env.filter((_, i) => i !== e.detail.itemIndex) })}
            definition={[
              { label: 'Key', control: (v, i) => <Input value={v.name} onChange={(e) => setEnv(i, { name: e.detail.value.trim() })} placeholder="KEY" />, errorText: (v) => (dupEnv(v.name) ? 'Keys must be unique.' : undefined) },
              { label: 'Value', control: (v, i) => <Input value={v.value} onChange={(e) => setEnv(i, { value: e.detail.value })} placeholder="value" /> },
            ]}
          />
        </FormField>
        <ExpandableSection headerText="Resource allocation limits and command">
          <SpaceBetween size="m">
            <ColumnLayout columns={3}>
              <FormField label={<span>CPU units <i>- optional</i></span>}><Input type="number" value={c.cpu} onChange={(e) => onChange({ cpu: e.detail.value })} placeholder="0" /></FormField>
              <FormField label={<span>Memory hard limit (MiB) <i>- optional</i></span>}><Input type="number" value={c.memory} onChange={(e) => onChange({ memory: e.detail.value })} /></FormField>
              <FormField label={<span>Memory soft limit (MiB) <i>- optional</i></span>}><Input type="number" value={c.memoryReservation} onChange={(e) => onChange({ memoryReservation: e.detail.value })} /></FormField>
            </ColumnLayout>
            <FormField label={<span>Command <i>- optional</i></span>} description="Comma-separated, for example echo,hello.">
              <Input value={c.command} onChange={(e) => onChange({ command: e.detail.value })} />
            </FormField>
            {Object.keys(c.extra).length > 0 && <Box color="text-body-secondary" variant="small">Other settings kept from the JSON: {Object.keys(c.extra).join(', ')}.</Box>}
          </SpaceBetween>
        </ExpandableSection>
      </SpaceBetween>
    </Container>
  );
}
