import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Alert from '@cloudscape-design/components/alert';
import AttributeEditor from '@cloudscape-design/components/attribute-editor';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import Checkbox from '@cloudscape-design/components/checkbox';
import CodeEditor, { type CodeEditorProps } from '@cloudscape-design/components/code-editor';
import CollectionPreferences from '@cloudscape-design/components/collection-preferences';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import FileUpload from '@cloudscape-design/components/file-upload';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import Pagination from '@cloudscape-design/components/pagination';
import RadioGroup from '@cloudscape-design/components/radio-group';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import TextFilter from '@cloudscape-design/components/text-filter';
import Tiles from '@cloudscape-design/components/tiles';
import Toggle from '@cloudscape-design/components/toggle';
import Wizard from '@cloudscape-design/components/wizard';
import { DEDICATED_VIEWS, type ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert } from './_shared';
import {
  ACTIVE_STATUSES, SAMPLE_TEMPLATES, isInProgress, loadTemplateAce, looksLikeJson, resourceLink, stackStatusType,
  type Output, type Parameter, type ParameterDeclaration, type Stack, type StackEvent, type StackResource, type StackSummary, type Tag, type TemplateSummary,
} from './_cfn';
import { Code, EmptyState, ErrorAlert, useConfirm } from '../components/common';
import { useAsync, useInterval, useLocalStorage } from '../lib/hooks';
import { formatDateTime, formatBytes } from '../lib/format';

type Instance = ServiceViewProps['instance'];

const BASE = '/services/cloudformation';
const stackHref = (name: string, tab?: string) => `${BASE}/stacks/${encodeURIComponent(name)}${tab ? `?tab=${tab}` : ''}`;
const STACK_NAME = /^[a-zA-Z][-a-zA-Z0-9]{0,127}$/;
const POLL_MS = 3000;

export default function CloudFormationView({ instance, model, subpath }: ServiceViewProps) {
  const [section, name, action] = subpath.split('/').map((s) => decodeURIComponent(s));
  if (section === 'create') return <StackWizard key="create" instance={instance} model={model} />;
  if (section === 'stacks' && name && action === 'update') return <StackWizard key={`update-${name}`} instance={instance} model={model} updating={name} />;
  if (section === 'stacks' && name) return <StackDetail key={name} instance={instance} model={model} name={name} />;
  return <Stacks instance={instance} model={model} />;
}

// ---------------------------------------------------------------------------
// Shared bits

function LinkTo({ to, children }: { to: string; children: ReactNode }) {
  const navigate = useNavigate();
  return <Link href={to} onFollow={(e) => { e.preventDefault(); navigate(to); }}>{children}</Link>;
}

function StackStatus({ status }: { status?: string }) {
  return <StatusIndicator type={stackStatusType(status)}>{status ?? 'Unknown'}</StatusIndicator>;
}

interface Prefs { pageSize: number; wrapLines: boolean; stripedRows: boolean; visibleContent: string[] }

/** Container table with filtering, sorting, pagination and saved preferences. */
function ListTable<T>({ id, title, description, items, loading, error, onRefresh, columns, defaultVisible, trackBy, actions, selectionType, selectedItems, onSelectionChange, emptyTitle, emptyBody, emptyAction, filterPlaceholder, filterExtra, unit = 'items', defaultSort }: {
  id: string;
  title: string;
  description?: ReactNode;
  items?: T[];
  loading: boolean;
  error?: Error;
  onRefresh(): void;
  columns: Array<TableProps.ColumnDefinition<T> & { id: string; header: string }>;
  defaultVisible?: string[];
  trackBy: TableProps.TrackBy<T>;
  actions?: ReactNode;
  selectionType?: 'single' | 'multi';
  selectedItems?: T[];
  onSelectionChange?(items: T[]): void;
  emptyTitle: string;
  emptyBody?: ReactNode;
  emptyAction?: ReactNode;
  filterPlaceholder: string;
  filterExtra?: ReactNode;
  unit?: string;
  defaultSort?: { id: string; descending?: boolean };
}) {
  const [prefs, setPrefs] = useLocalStorage<Prefs>(`emulator-console.cfn.${id}`, { pageSize: 25, wrapLines: false, stripedRows: false, visibleContent: defaultVisible ?? columns.map((c) => c.id) });
  const clearFilter = useRef<() => void>(() => undefined);
  const sortCol = defaultSort ? columns.find((c) => c.id === defaultSort.id) : undefined;
  const { items: page, collectionProps, filterProps, paginationProps, filteredItemsCount, actions: coll } = useCollection(items ?? [], {
    filtering: {
      empty: error ? <ErrorAlert error={error} onRetry={onRefresh} /> : <EmptyState title={emptyTitle} action={emptyAction}>{emptyBody}</EmptyState>,
      noMatch: <EmptyState title="No matches" action={<Button onClick={() => clearFilter.current()}>Clear filter</Button>}>Nothing matches this filter.</EmptyState>,
      filteringFunction: (item, text) => JSON.stringify(item).toLowerCase().includes(text.toLowerCase()),
    },
    pagination: { pageSize: prefs.pageSize },
    sorting: sortCol ? { defaultState: { sortingColumn: sortCol, isDescending: defaultSort?.descending } } : {},
  });
  useEffect(() => { clearFilter.current = () => coll.setFiltering(''); });
  const total = items?.length ?? 0;
  return (
    <Table
      {...collectionProps}
      variant="container"
      resizableColumns
      wrapLines={prefs.wrapLines}
      stripedRows={prefs.stripedRows}
      loading={loading && !items}
      loadingText="Loading"
      items={page}
      trackBy={trackBy}
      columnDefinitions={columns}
      columnDisplay={columns.map((c) => ({ id: c.id, visible: prefs.visibleContent.includes(c.id) }))}
      selectionType={selectionType}
      selectedItems={selectedItems}
      onSelectionChange={onSelectionChange ? (e) => onSelectionChange(e.detail.selectedItems) : undefined}
      ariaLabels={selectionType ? { itemSelectionLabel: (_d, it) => `Select ${String(typeof trackBy === 'function' ? trackBy(it) : (it as Record<string, unknown>)[trackBy])}`, allItemsSelectionLabel: () => 'Select all', selectionGroupLabel: title } : undefined}
      header={
        <Header
          variant="h2"
          counter={items ? (selectedItems?.length ? `(${selectedItems.length}/${total})` : `(${total})`) : undefined}
          description={description}
          actions={<SpaceBetween direction="horizontal" size="xs"><Button iconName="refresh" ariaLabel={`Refresh ${title.toLowerCase()}`} loading={loading && Boolean(items)} onClick={onRefresh} />{actions}</SpaceBetween>}
        >
          {title}
        </Header>
      }
      filter={
        <SpaceBetween direction="horizontal" size="xs">
          <div style={{ minWidth: 280 }}>
            <TextFilter {...filterProps} filteringPlaceholder={filterPlaceholder} filteringAriaLabel={filterPlaceholder} countText={filterProps.filteringText ? `${filteredItemsCount ?? 0} matches` : undefined} />
          </div>
          {filterExtra}
        </SpaceBetween>
      }
      pagination={<Pagination {...paginationProps} />}
      preferences={
        <CollectionPreferences
          title="Preferences"
          confirmLabel="Confirm"
          cancelLabel="Cancel"
          preferences={{ pageSize: prefs.pageSize, wrapLines: prefs.wrapLines, stripedRows: prefs.stripedRows, contentDisplay: columns.map((c) => ({ id: c.id, visible: prefs.visibleContent.includes(c.id) })) }}
          onConfirm={(e) => setPrefs({
            pageSize: e.detail.pageSize ?? 25,
            wrapLines: Boolean(e.detail.wrapLines),
            stripedRows: Boolean(e.detail.stripedRows),
            visibleContent: (e.detail.contentDisplay ?? []).filter((c) => c.visible).map((c) => c.id),
          })}
          pageSizePreference={{ title: 'Page size', options: [10, 25, 50, 100].map((v) => ({ value: v, label: `${v} ${unit}` })) }}
          wrapLinesPreference={{ label: 'Wrap lines', description: 'Show full cell content.' }}
          stripedRowsPreference={{ label: 'Striped rows' }}
          contentDisplayPreference={{ title: 'Column preferences', options: columns.map((c) => ({ id: c.id, label: c.header, alwaysVisible: c.id === columns[0].id })) }}
        />
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Stacks list

const STATUS_FILTERS = [
  { value: 'active', label: 'Active' },
  { value: 'in-progress', label: 'In progress' },
  { value: 'failed', label: 'Failed' },
  { value: 'deleted', label: 'Deleted' },
  { value: 'all', label: 'All' },
];

function matchesFilter(s: StackSummary, f: string): boolean {
  if (f === 'all') return true;
  if (f === 'deleted') return s.StackStatus === 'DELETE_COMPLETE';
  if (f === 'in-progress') return isInProgress(s.StackStatus);
  if (f === 'failed') return s.StackStatus.endsWith('_FAILED') || s.StackStatus.includes('ROLLBACK');
  return s.StackStatus !== 'DELETE_COMPLETE';
}

function Stacks({ instance, model }: Omit<ServiceViewProps, 'subpath'>) {
  const navigate = useNavigate();
  const { read, readAll, write, readOnly } = useService(instance, 'cloudformation');
  const [filter, setFilter] = useLocalStorage('emulator-console.cfn.statusFilter', 'active');
  const stacks = useAsync(() => readAll<StackSummary>('ListStacks', filter === 'active' ? { StackStatusFilter: ACTIVE_STATUSES } : {}, 'StackSummaries'), [readAll, filter]);
  const [selected, setSelected] = useState<StackSummary[]>([]);
  const [confirmNode, confirm] = useConfirm();
  const visible = useMemo(() => stacks.data?.filter((s) => matchesFilter(s, filter)), [stacks.data, filter]);
  const busy = visible?.some((s) => isInProgress(s.StackStatus));
  useInterval(stacks.reload, busy ? POLL_MS : null);
  // Keep the selection pointing at fresh rows.
  const sel = selected.map((s) => visible?.find((v) => v.StackId === s.StackId) ?? s);
  const one = sel.length === 1 ? sel[0] : undefined;
  const deletable = one && one.StackStatus !== 'DELETE_COMPLETE' && !isInProgress(one.StackStatus);
  const reason = readOnly ? READ_ONLY_HINT : !one ? 'Select a stack.' : one.StackStatus === 'DELETE_COMPLETE' ? 'This stack is already deleted.' : isInProgress(one.StackStatus) ? 'Wait for the current operation to finish.' : undefined;

  const deleteStack = (s: StackSummary) => {
    void read<{ Stacks?: Stack[] }>('DescribeStacks', { StackName: s.StackId }).then((r) => r.Stacks?.[0]).catch(() => undefined).then((full) => {
      if (full?.EnableTerminationProtection) {
        confirm({ title: `Can't delete ${s.StackName}`, body: 'Termination protection is on for this stack. Turn it off on the stack details page first.', confirmLabel: 'OK', onConfirm: () => undefined });
        return;
      }
      confirm({
        title: `Delete stack ${s.StackName}?`,
        body: 'CloudFormation deletes the stack and all of the resources it created. This can\'t be undone.',
        onConfirm: async () => { await write('DeleteStack', { StackName: s.StackId }, `Deleting stack ${s.StackName}`); stacks.reload(); },
      });
    });
  };

  return (
    <ContentLayout header={<ServiceHeader model={model} description="Model and provision resources with templates. Stacks deploy into this emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ListTable<StackSummary>
          id="stacks"
          title="Stacks"
          unit="stacks"
          items={visible}
          loading={stacks.loading}
          error={stacks.error}
          onRefresh={stacks.reload}
          trackBy="StackId"
          selectionType="single"
          selectedItems={sel}
          onSelectionChange={setSelected}
          filterPlaceholder="Filter stacks by name"
          filterExtra={
            <Select selectedOption={STATUS_FILTERS.find((f) => f.value === filter) ?? STATUS_FILTERS[0]} options={STATUS_FILTERS}
              onChange={(e) => { setSelected([]); setFilter(e.detail.selectedOption.value!); }} ariaLabel="Filter by status" />
          }
          emptyTitle={filter === 'deleted' ? 'No deleted stacks' : 'No stacks'}
          emptyBody={filter === 'deleted' ? undefined : 'Create a stack from a template here or with aws cloudformation deploy.'}
          emptyAction={filter === 'deleted' ? undefined : <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/create`)}>Create stack</Button>}
          defaultSort={{ id: 'created', descending: true }}
          actions={<>
            <Button disabled={readOnly || !deletable} disabledReason={reason} onClick={() => one && deleteStack(one)}>Delete</Button>
            <Button disabled={readOnly || !deletable} disabledReason={reason} onClick={() => one && navigate(`${BASE}/stacks/${encodeURIComponent(one.StackName)}/update`)}>Update</Button>
            <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/create`)}>Create stack</Button>
          </>}
          defaultVisible={['name', 'status', 'created', 'description']}
          columns={[
            { id: 'name', header: 'Stack name', sortingField: 'StackName', cell: (s) => (s.StackStatus === 'DELETE_COMPLETE' ? s.StackName : <LinkTo to={stackHref(s.StackName)}>{s.StackName}</LinkTo>) },
            { id: 'status', header: 'Status', sortingField: 'StackStatus', cell: (s) => <StackStatus status={s.StackStatus} /> },
            { id: 'created', header: 'Created time', sortingField: 'CreationTime', cell: (s) => formatDateTime(s.CreationTime) },
            { id: 'description', header: 'Description', cell: (s) => s.TemplateDescription || '—' },
            { id: 'updated', header: 'Updated time', sortingField: 'LastUpdatedTime', cell: (s) => formatDateTime(s.LastUpdatedTime) },
            { id: 'deleted', header: 'Deleted time', sortingField: 'DeletionTime', cell: (s) => formatDateTime(s.DeletionTime) },
            { id: 'reason', header: 'Status reason', cell: (s) => s.StackStatusReason || '—' },
            { id: 'id', header: 'Stack ID', cell: (s) => <span className="es-mono">{s.StackId}</span> },
          ]}
        />
      </SpaceBetween>
    </ContentLayout>
  );
}

// ---------------------------------------------------------------------------
// Stack detail

const DETAIL_TABS = ['info', 'events', 'resources', 'outputs', 'parameters', 'template'] as const;

function StackDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { read, write, readOnly } = useService(instance, 'cloudformation');
  // After the first load, describe by stack ID so a deleted stack can still be shown.
  const stackId = useRef<string>(undefined);
  const stack = useAsync(() => read<{ Stacks?: Stack[] }>('DescribeStacks', { StackName: stackId.current ?? name }).then((r) => {
    const s = r.Stacks?.[0];
    if (!s) throw new Error(`Stack ${name} not found.`);
    stackId.current = s.StackId;
    return s;
  }), [read, name]);
  const s = stack.data;
  const busy = isInProgress(s?.StackStatus);
  const [tick, setTick] = useState(0);
  useInterval(() => { stack.reload(); setTick((t) => t + 1); }, busy ? POLL_MS : null);
  // One last refresh of the tabs after an operation finishes.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) setTick((t) => t + 1);
    wasBusy.current = busy;
  }, [busy]);
  const [confirmNode, confirm] = useConfirm();
  const [protecting, setProtecting] = useState(false);
  const tab = (DETAIL_TABS as readonly string[]).includes(params.get('tab') ?? '') ? params.get('tab')! : 'info';
  const deleted = s?.StackStatus === 'DELETE_COMPLETE';
  const reason = readOnly ? READ_ONLY_HINT : deleted ? 'This stack is deleted.' : busy ? 'Wait for the current operation to finish.' : undefined;
  const refreshAll = () => { stack.reload(); setTick((t) => t + 1); };

  const onDelete = () => {
    if (!s) return;
    if (s.EnableTerminationProtection) {
      confirm({ title: `Can't delete ${s.StackName}`, body: 'Termination protection is on for this stack. Turn it off with Stack actions first.', confirmLabel: 'OK', onConfirm: () => undefined });
      return;
    }
    confirm({
      title: `Delete stack ${s.StackName}?`,
      body: 'CloudFormation deletes the stack and all of the resources it created. This can\'t be undone.',
      onConfirm: async () => { await write('DeleteStack', { StackName: s.StackId }, `Deleting stack ${s.StackName}`); setParams({ tab: 'events' }, { replace: true }); refreshAll(); },
    });
  };

  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Stacks', href: BASE }, { text: name, href: stackHref(name) }]} title={name}
      description={s ? <StackStatus status={s.StackStatus} /> : undefined}
      actions={s && (
        <>
          <Button iconName="refresh" ariaLabel="Refresh stack" loading={stack.loading} onClick={refreshAll} />
          <ButtonDropdown items={[
            { id: 'protection', text: 'Edit termination protection', disabled: readOnly || deleted, disabledReason: readOnly ? READ_ONLY_HINT : 'This stack is deleted.' },
            { id: 'explorer', text: 'Open in API explorer' },
          ]} onItemClick={(e) => (e.detail.id === 'protection' ? setProtecting(true) : navigate('/explorer?service=cloudformation'))}>Stack actions</ButtonDropdown>
          <Button disabled={readOnly || deleted || busy} disabledReason={reason} onClick={onDelete}>Delete</Button>
          <Button variant="primary" disabled={readOnly || deleted || busy} disabledReason={reason} onClick={() => navigate(`${BASE}/stacks/${encodeURIComponent(name)}/update`)}>Update</Button>
        </>
      )} />}>
      {confirmNode}
      {stack.error && !s ? <ErrorAlert error={stack.error} onRetry={stack.reload} header="Couldn't load the stack" /> : !s ? <StatusIndicator type="loading">Loading stack</StatusIndicator> : (
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={readOnly} />
          {s.StackStatusReason && (s.StackStatus.endsWith('_FAILED') || s.StackStatus.includes('ROLLBACK')) && (
            <Alert type={s.StackStatus.endsWith('_FAILED') ? 'error' : 'warning'} header={s.StackStatus}>{s.StackStatusReason}</Alert>
          )}
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            { id: 'info', label: 'Stack info', content: <StackInfo stack={s} /> },
            { id: 'events', label: 'Events', content: <Events instance={instance} stack={s} tick={tick} /> },
            { id: 'resources', label: 'Resources', content: <Resources instance={instance} stack={s} tick={tick} /> },
            { id: 'outputs', label: 'Outputs', content: <Outputs stack={s} onRefresh={refreshAll} loading={stack.loading} /> },
            { id: 'parameters', label: 'Parameters', content: <Parameters stack={s} onRefresh={refreshAll} loading={stack.loading} /> },
            { id: 'template', label: 'Template', content: <Template instance={instance} stack={s} tick={tick} /> },
          ]} />
          {protecting && <ProtectionModal instance={instance} stack={s} onClose={() => setProtecting(false)} onDone={stack.reload} />}
        </SpaceBetween>
      )}
    </ContentLayout>
  );
}

function ProtectionModal({ instance, stack, onClose, onDone }: { instance: Instance; stack: Stack; onClose(): void; onDone(): void }) {
  const { write } = useService(instance, 'cloudformation');
  const [on, setOn] = useState(Boolean(stack.EnableTerminationProtection));
  return (
    <FormModal title="Edit termination protection" submitLabel="Save" onClose={onClose}
      description="Termination protection prevents the stack from being deleted."
      onSubmit={async () => { await write('UpdateTerminationProtection', { StackName: stack.StackId, EnableTerminationProtection: on }, `Termination protection ${on ? 'activated' : 'deactivated'}`); onDone(); }}>
      <RadioGroup value={on ? 'on' : 'off'} onChange={(e) => setOn(e.detail.value === 'on')} items={[{ value: 'on', label: 'Activated' }, { value: 'off', label: 'Deactivated' }]} />
    </FormModal>
  );
}

function StackInfo({ stack: s }: { stack: Stack }) {
  return (
    <SpaceBetween size="l">
      <Container header={<Header variant="h2">Overview</Header>}>
        <KeyValuePairs columns={3} items={[
          { label: 'Stack ID', value: <span className="es-mono">{s.StackId}</span> },
          { label: 'Status', value: <StackStatus status={s.StackStatus} /> },
          { label: 'Status reason', value: s.StackStatusReason || '—' },
          { label: 'Description', value: s.Description || '—' },
          { label: 'Created time', value: formatDateTime(s.CreationTime) },
          { label: 'Updated time', value: formatDateTime(s.LastUpdatedTime) },
          ...(s.DeletionTime ? [{ label: 'Deleted time', value: formatDateTime(s.DeletionTime) }] : []),
          { label: 'Termination protection', value: s.EnableTerminationProtection ? 'Activated' : 'Deactivated' },
          { label: 'Rollback on failure', value: s.DisableRollback ? 'Disabled' : 'Enabled' },
          { label: 'Drift status', value: s.DriftInformation?.StackDriftStatus ?? '—' },
          { label: 'IAM role', value: s.RoleARN || '—' },
          { label: 'Capabilities', value: s.Capabilities?.length ? s.Capabilities.join(', ') : '—' },
          ...(s.ParentId ? [{ label: 'Parent stack', value: <span className="es-mono">{s.ParentId}</span> }] : []),
        ]} />
      </Container>
      <Table
        variant="container"
        header={<Header variant="h2" counter={`(${s.Tags?.length ?? 0})`}>Tags</Header>}
        items={s.Tags ?? []}
        trackBy="Key"
        columnDefinitions={[{ id: 'key', header: 'Key', cell: (t) => t.Key }, { id: 'value', header: 'Value', cell: (t) => t.Value || '—' }]}
        empty={<EmptyState title="No tags">This stack has no tags.</EmptyState>}
      />
    </SpaceBetween>
  );
}

function Events({ instance, stack, tick }: { instance: Instance; stack: Stack; tick: number }) {
  const { readAll } = useService(instance, 'cloudformation');
  const events = useAsync(() => readAll<StackEvent>('DescribeStackEvents', { StackName: stack.StackId }, 'StackEvents'), [readAll, stack.StackId, tick]);
  return (
    <ListTable<StackEvent>
      id="events"
      title="Events"
      unit="events"
      description={isInProgress(stack.StackStatus) ? <StatusIndicator type="loading">Refreshing every few seconds while the stack is in progress</StatusIndicator> : undefined}
      items={events.data}
      loading={events.loading}
      error={events.error}
      onRefresh={events.reload}
      trackBy="EventId"
      filterPlaceholder="Search events"
      emptyTitle="No events"
      defaultSort={{ id: 'time', descending: true }}
      defaultVisible={['time', 'logical', 'status', 'reason']}
      columns={[
        { id: 'time', header: 'Timestamp', sortingField: 'Timestamp', cell: (e) => formatDateTime(e.Timestamp) },
        { id: 'logical', header: 'Logical ID', sortingField: 'LogicalResourceId', cell: (e) => e.LogicalResourceId ?? '—' },
        { id: 'status', header: 'Status', sortingField: 'ResourceStatus', cell: (e) => <StackStatus status={e.ResourceStatus} /> },
        { id: 'reason', header: 'Status reason', cell: (e) => e.ResourceStatusReason || '—' },
        { id: 'type', header: 'Type', sortingField: 'ResourceType', cell: (e) => e.ResourceType ?? '—' },
        { id: 'physical', header: 'Physical ID', cell: (e) => <span className="es-mono">{e.PhysicalResourceId || '—'}</span> },
      ]}
    />
  );
}

function PhysicalId({ r }: { r: StackResource }) {
  const id = r.PhysicalResourceId;
  if (!id) return <>—</>;
  const link = resourceLink(r);
  if (link && link[0] in DEDICATED_VIEWS) return <LinkTo to={`/services/${link[1]}`}><span className="es-mono">{id}</span></LinkTo>;
  return <span className="es-mono">{id}</span>;
}

function Resources({ instance, stack, tick }: { instance: Instance; stack: Stack; tick: number }) {
  const { readAll } = useService(instance, 'cloudformation');
  const resources = useAsync(() => readAll<StackResource>('ListStackResources', { StackName: stack.StackId }, 'StackResourceSummaries'), [readAll, stack.StackId, tick]);
  return (
    <ListTable<StackResource>
      id="resources"
      title="Resources"
      unit="resources"
      description="Physical IDs link to the matching service page when Emulator Console has one."
      items={resources.data}
      loading={resources.loading}
      error={resources.error}
      onRefresh={resources.reload}
      trackBy="LogicalResourceId"
      filterPlaceholder="Search resources"
      emptyTitle="No resources"
      defaultVisible={['logical', 'physical', 'type', 'status', 'reason']}
      columns={[
        { id: 'logical', header: 'Logical ID', sortingField: 'LogicalResourceId', cell: (r) => r.LogicalResourceId },
        { id: 'physical', header: 'Physical ID', cell: (r) => <PhysicalId r={r} /> },
        { id: 'type', header: 'Type', sortingField: 'ResourceType', cell: (r) => r.ResourceType },
        { id: 'status', header: 'Status', sortingField: 'ResourceStatus', cell: (r) => <StackStatus status={r.ResourceStatus} /> },
        { id: 'reason', header: 'Status reason', cell: (r) => r.ResourceStatusReason || '—' },
        { id: 'updated', header: 'Last updated', sortingField: 'LastUpdatedTimestamp', cell: (r) => formatDateTime(r.LastUpdatedTimestamp) },
        { id: 'drift', header: 'Drift status', cell: (r) => r.DriftInformation?.StackResourceDriftStatus ?? '—' },
      ]}
    />
  );
}

function Outputs({ stack, onRefresh, loading }: { stack: Stack; onRefresh(): void; loading: boolean }) {
  return (
    <ListTable<Output>
      id="outputs"
      title="Outputs"
      unit="outputs"
      items={stack.Outputs ?? []}
      loading={loading}
      onRefresh={onRefresh}
      trackBy="OutputKey"
      filterPlaceholder="Search outputs"
      emptyTitle="No outputs"
      emptyBody="Declare outputs in the template's Outputs section."
      columns={[
        { id: 'key', header: 'Key', sortingField: 'OutputKey', cell: (o) => o.OutputKey },
        { id: 'value', header: 'Value', cell: (o) => <span className="es-mono">{o.OutputValue ?? '—'}</span> },
        { id: 'description', header: 'Description', cell: (o) => o.Description || '—' },
        { id: 'export', header: 'Export name', cell: (o) => o.ExportName || '—' },
      ]}
    />
  );
}

function Parameters({ stack, onRefresh, loading }: { stack: Stack; onRefresh(): void; loading: boolean }) {
  return (
    <ListTable<Parameter>
      id="parameters"
      title="Parameters"
      unit="parameters"
      items={stack.Parameters ?? []}
      loading={loading}
      onRefresh={onRefresh}
      trackBy="ParameterKey"
      filterPlaceholder="Search parameters"
      emptyTitle="No parameters"
      columns={[
        { id: 'key', header: 'Key', sortingField: 'ParameterKey', cell: (p) => p.ParameterKey },
        { id: 'value', header: 'Value', cell: (p) => <span className="es-mono">{p.ParameterValue ?? '—'}</span> },
        { id: 'resolved', header: 'Resolved value', cell: (p) => p.ResolvedValue ?? '—' },
      ]}
    />
  );
}

function Template({ instance, stack, tick }: { instance: Instance; stack: Stack; tick: number }) {
  const { read } = useService(instance, 'cloudformation');
  const [stage, setStage] = useState<'Original' | 'Processed'>('Original');
  const tpl = useAsync(() => read<{ TemplateBody?: unknown }>('GetTemplate', { StackName: stack.StackId, TemplateStage: stage }).then((r) => {
    const body = typeof r.TemplateBody === 'string' ? r.TemplateBody : JSON.stringify(r.TemplateBody ?? '', null, 2);
    if (!looksLikeJson(body)) return { body, json: false };
    try { return { body: JSON.stringify(JSON.parse(body), null, 2), json: true }; } catch { return { body, json: false }; }
  }), [read, stack.StackId, stage, tick]);
  return (
    <Container header={<Header variant="h2" description={tpl.data ? `${tpl.data.json ? 'JSON' : 'YAML'} · ${formatBytes(new Blob([tpl.data.body]).size)}` : undefined}
      actions={<Toggle checked={stage === 'Processed'} onChange={(e) => setStage(e.detail.checked ? 'Processed' : 'Original')}>View processed template</Toggle>}>Template</Header>}>
      {tpl.error ? <ErrorAlert error={tpl.error} onRetry={tpl.reload} /> : !tpl.data ? <StatusIndicator type="loading">Loading template</StatusIndicator> : (
        <Code content={tpl.data.body} language={tpl.data.json ? 'json' : 'text'} lineNumbers />
      )}
    </Container>
  );
}

// ---------------------------------------------------------------------------
// Create / update wizard

const EDITOR_I18N: CodeEditorProps.I18nStrings = {
  loadingState: 'Loading editor',
  errorState: 'The editor failed to load.',
  errorStateRecovery: 'Retry',
  editorGroupAriaLabel: 'Template editor',
  statusBarGroupAriaLabel: 'Status bar',
  cursorPosition: (row, column) => `Ln ${row}, Col ${column}`,
  errorsTab: 'Errors',
  warningsTab: 'Warnings',
  preferencesButtonAriaLabel: 'Editor preferences',
  paneCloseButtonAriaLabel: 'Close',
  preferencesModalHeader: 'Editor preferences',
  preferencesModalCancel: 'Cancel',
  preferencesModalConfirm: 'Confirm',
  preferencesModalWrapLines: 'Wrap lines',
  preferencesModalTheme: 'Theme',
  preferencesModalLightThemes: 'Light themes',
  preferencesModalDarkThemes: 'Dark themes',
};

function TemplateEditor({ value, onChange }: { value: string; onChange(v: string): void }) {
  const [ace, setAce] = useState<CodeEditorProps['ace']>();
  const [failed, setFailed] = useState(false);
  const [prefs, setPrefs] = useLocalStorage<CodeEditorProps.Preferences>('emulator-console.editor', { wrapLines: true, theme: 'cloud_editor' });
  const [height, setHeight] = useState(420);
  useEffect(() => {
    let alive = true;
    loadTemplateAce().then((a) => alive && setAce(a as CodeEditorProps['ace'])).catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, []);
  return (
    <CodeEditor
      ace={ace}
      loading={!ace && !failed}
      onRecoveryClick={() => { setFailed(false); loadTemplateAce().then((a) => setAce(a as CodeEditorProps['ace'])).catch(() => setFailed(true)); }}
      language={looksLikeJson(value) ? 'json' : 'yaml'}
      value={value}
      onDelayedChange={(e) => onChange(e.detail.value)}
      preferences={prefs}
      onPreferencesChange={(e) => setPrefs(e.detail)}
      editorContentHeight={height}
      onEditorContentResize={(e) => setHeight(e.detail.height)}
      i18nStrings={EDITOR_I18N}
      themes={{ light: ['cloud_editor'], dark: ['cloud_editor_dark'] }}
      ariaLabel="Template body"
    />
  );
}

type Source = 'current' | 'editor' | 'upload';
interface ParamState { value: string; previous?: string; noEcho?: boolean }

function StackWizard({ instance, model, updating }: Omit<ServiceViewProps, 'subpath'> & { updating?: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'cloudformation');
  const existing = useAsync(() => (updating
    ? read<{ Stacks?: Stack[] }>('DescribeStacks', { StackName: updating }).then((r) => r.Stacks?.[0])
    : Promise.resolve(undefined)), [read, updating]);
  const [step, setStep] = useState(0);
  const [source, setSource] = useState<Source>(updating ? 'current' : 'editor');
  const [body, setBody] = useState(updating ? '' : SAMPLE_TEMPLATES[0].body);
  const [files, setFiles] = useState<File[]>([]);
  const [summary, setSummary] = useState<TemplateSummary>();
  const [templateBody, setTemplateBody] = useState<string>();
  const [name, setName] = useState(updating ?? '');
  const [params, setParams] = useState<Record<string, ParamState>>({});
  const [tags, setTags] = useState<Tag[]>();
  const [disableRollback, setDisableRollback] = useState<boolean>();
  const [protection, setProtection] = useState(false);
  const [acks, setAcks] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [info, setInfo] = useState<string>();
  const [showErrors, setShowErrors] = useState(false);
  const stack = existing.data;
  const curTags = tags ?? stack?.Tags ?? [];
  const curRollback = disableRollback ?? Boolean(stack?.DisableRollback);
  const title = updating ? `Update stack ${updating}` : 'Create stack';

  const nameError = updating ? undefined : !name ? (showErrors ? 'Enter a stack name.' : undefined) : !STACK_NAME.test(name) ? 'Start with a letter. Use letters, numbers and hyphens, up to 128 characters.' : undefined;
  const paramErrors = Object.fromEntries((summary?.Parameters ?? []).map((p) => {
    const st = params[p.ParameterKey];
    const missing = !st?.value && p.DefaultValue === undefined && st?.previous === undefined;
    return [p.ParameterKey, showErrors && missing ? 'Enter a value.' : undefined];
  }));
  const detailsValid = (updating || (name && STACK_NAME.test(name))) && (summary?.Parameters ?? []).every((p) => {
    const st = params[p.ParameterKey];
    return Boolean(st?.value) || p.DefaultValue !== undefined || st?.previous !== undefined;
  });
  const tagsValid = curTags.every((t) => (t.Key || !t.Value) && !t.Key.startsWith('aws:'));
  const needed = summary?.Capabilities ?? [];
  const acked = needed.every((c) => acks.includes(c));

  /** Step 1 → 2: read the template and fetch its parameters. */
  const loadTemplate = async (): Promise<boolean> => {
    setError(undefined);
    let text: string | undefined;
    if (source === 'upload') {
      if (!files[0]) { setError('Choose a template file.'); return false; }
      text = await files[0].text();
    } else if (source === 'editor') {
      text = body;
    }
    if (source !== 'current' && !text?.trim()) { setError('Enter a template.'); return false; }
    if (text && new Blob([text]).size > 51_200) { setError('Template bodies can be up to 51,200 bytes. Split the template or use nested stacks.'); return false; }
    setBusy(true);
    try {
      const s = await read<TemplateSummary>('GetTemplateSummary', text !== undefined ? { TemplateBody: text } : { StackName: updating });
      setSummary(s);
      setTemplateBody(text);
      setParams((prev) => Object.fromEntries((s.Parameters ?? []).map((p) => {
        const old = stack?.Parameters?.find((x) => x.ParameterKey === p.ParameterKey);
        const kept = prev[p.ParameterKey];
        const value = kept?.value ?? (old ? (p.NoEcho ? '' : old.ParameterValue ?? '') : p.DefaultValue ?? '');
        return [p.ParameterKey, { value, previous: old ? old.ParameterValue : undefined, noEcho: p.NoEcho }];
      })));
      setAcks((a) => a.filter((c) => s.Capabilities?.includes(c)));
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const parameterInput = (): Array<Record<string, unknown>> => (summary?.Parameters ?? []).map((p) => {
    const st = params[p.ParameterKey];
    if (st?.previous !== undefined && (st.value === '' && st.noEcho || st.value === st.previous)) return { ParameterKey: p.ParameterKey, UsePreviousValue: true };
    return { ParameterKey: p.ParameterKey, ParameterValue: st?.value ?? p.DefaultValue ?? '' };
  }).filter((p) => p.UsePreviousValue || p.ParameterValue !== undefined);

  const submit = async () => {
    if (!acked) { setError('Acknowledge the required capabilities before you continue.'); return; }
    setBusy(true);
    setError(undefined);
    setInfo(undefined);
    const t = curTags.filter((x) => x.Key.trim()).map((x) => ({ Key: x.Key.trim(), Value: x.Value }));
    const common = {
      StackName: updating ?? name,
      Parameters: parameterInput(),
      Tags: t,
      Capabilities: needed.length ? needed : undefined,
      DisableRollback: curRollback,
    };
    try {
      if (updating) {
        await write('UpdateStack', { ...common, ...(templateBody !== undefined ? { TemplateBody: templateBody } : { UsePreviousTemplate: true }) }, `Updating stack ${updating}`);
        navigate(stackHref(updating, 'events'));
      } else {
        await write('CreateStack', { ...common, TemplateBody: templateBody, Tags: t.length ? t : undefined, EnableTerminationProtection: protection || undefined }, `Creating stack ${name}`);
        navigate(stackHref(name, 'events'));
      }
    } catch (e) {
      const msg = (e as Error).message;
      if (/No updates are to be performed/i.test(msg)) setInfo('No updates are to be performed. Change the template, parameters or tags and try again.');
      else setError(msg);
    } finally {
      setBusy(false);
    }
  };

  if (updating && existing.error) return <ErrorAlert error={existing.error} onRetry={existing.reload} header="Couldn't load the stack" />;
  if (updating && !stack) return <StatusIndicator type="loading">Loading stack</StatusIndicator>;

  const trail = updating
    ? [{ text: 'Stacks', href: BASE }, { text: updating, href: stackHref(updating) }, { text: 'Update', href: `${BASE}/stacks/${encodeURIComponent(updating)}/update` }]
    : [{ text: 'Stacks', href: BASE }, { text: 'Create stack', href: `${BASE}/create` }];

  return (
    <ContentLayout header={<ServiceHeader model={model} trail={trail} title={title} />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        <Wizard
          activeStepIndex={step}
          isLoadingNextStep={busy}
          submitButtonText={updating ? 'Update stack' : 'Submit'}
          onCancel={() => navigate(updating ? stackHref(updating) : BASE)}
          onSubmit={() => { if (!readOnly) void submit(); }}
          onNavigate={(e) => {
            const next = e.detail.requestedStepIndex;
            if (next <= step) { setError(undefined); setStep(next); return; }
            if (step === 0) { void loadTemplate().then((ok) => ok && setStep(next)); return; }
            if (step === 1 && !detailsValid) { setShowErrors(true); return; }
            if (step === 2 && !tagsValid) return;
            setError(undefined);
            setStep(next);
          }}
          i18nStrings={{
            stepNumberLabel: (n) => `Step ${n}`,
            collapsedStepsLabel: (n, total) => `Step ${n} of ${total}`,
            navigationAriaLabel: 'Steps',
            cancelButton: 'Cancel',
            previousButton: 'Previous',
            nextButton: 'Next',
            optional: 'optional',
          }}
          steps={[
            {
              title: 'Specify template',
              description: 'A template is a JSON or YAML file that describes your stack\'s resources and properties.',
              errorText: step === 0 ? error : undefined,
              content: (
                <Container header={<Header variant="h2">Template</Header>}>
                  <SpaceBetween size="l">
                    <FormField label="Template source" stretch>
                      <Tiles value={source} onChange={(e) => setSource(e.detail.value as Source)} columns={updating ? 3 : 2} items={[
                        ...(updating ? [{ value: 'current', label: 'Use current template', description: 'Change parameters, tags or options only.' }] : []),
                        { value: 'editor', label: updating ? 'Replace with template editor' : 'Template editor', description: 'Write or paste a template.' },
                        { value: 'upload', label: updating ? 'Replace with file' : 'Upload a template file', description: 'Choose a JSON or YAML file.' },
                      ]} />
                    </FormField>
                    {source === 'editor' && (
                      <SpaceBetween size="s">
                        <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                          <Box variant="awsui-key-label">Start from a sample</Box>
                          <ButtonDropdown variant="normal" items={SAMPLE_TEMPLATES.map((t) => ({ id: t.id, text: t.label, description: t.description }))}
                            onItemClick={(e) => setBody(SAMPLE_TEMPLATES.find((t) => t.id === e.detail.id)?.body ?? body)}>Sample templates</ButtonDropdown>
                          {updating && <Button onClick={() => void read<{ TemplateBody?: string }>('GetTemplate', { StackName: updating }).then((r) => setBody(String(r.TemplateBody ?? '')))}>Load current template</Button>}
                        </SpaceBetween>
                        <TemplateEditor value={body} onChange={setBody} />
                      </SpaceBetween>
                    )}
                    {source === 'upload' && (
                      <FormField label="Template file" constraintText="JSON or YAML, up to 51,200 bytes.">
                        <FileUpload
                          value={files}
                          onChange={(e) => setFiles(e.detail.value)}
                          accept=".json,.yaml,.yml,.template,.txt"
                          showFileSize
                          showFileLastModified
                          i18nStrings={{
                            uploadButtonText: () => 'Choose file',
                            dropzoneText: () => 'Drop a file to upload',
                            removeFileAriaLabel: (i) => `Remove file ${i + 1}`,
                            limitShowFewer: 'Show fewer files',
                            limitShowMore: 'Show more files',
                            errorIconAriaLabel: 'Error',
                            formatFileSize: (n) => formatBytes(n),
                            formatFileLastModified: (d) => formatDateTime(d.toISOString()),
                          }}
                        />
                      </FormField>
                    )}
                  </SpaceBetween>
                </Container>
              ),
            },
            {
              title: 'Specify stack details',
              content: (
                <SpaceBetween size="l">
                  <Container header={<Header variant="h2">Stack name</Header>}>
                    <FormField label="Stack name" constraintText="Start with a letter. Letters, numbers and hyphens, up to 128 characters." errorText={nameError}>
                      <Input value={name} disabled={Boolean(updating)} onChange={(e) => setName(e.detail.value.trim())} placeholder="my-stack" ariaRequired />
                    </FormField>
                  </Container>
                  <Container header={<Header variant="h2" description="Parameters are defined in your template and let you enter custom values when you create or update a stack.">Parameters</Header>}>
                    {!summary?.Parameters?.length ? <Box color="text-body-secondary">This template has no parameters.</Box> : (
                      <SpaceBetween size="l">
                        {summary.Parameters.map((p) => (
                          <ParameterField key={p.ParameterKey} p={p} state={params[p.ParameterKey]} error={paramErrors[p.ParameterKey]}
                            onChange={(value) => setParams((prev) => ({ ...prev, [p.ParameterKey]: { ...prev[p.ParameterKey], value } }))} />
                        ))}
                      </SpaceBetween>
                    )}
                  </Container>
                </SpaceBetween>
              ),
            },
            {
              title: 'Configure stack options',
              content: (
                <SpaceBetween size="l">
                  <Container header={<Header variant="h2" description="Tags are applied to the stack and propagated to resources that support them.">Tags <i>- optional</i></Header>}>
                    <AttributeEditor
                      items={curTags}
                      addButtonText="Add new tag"
                      removeButtonText="Remove"
                      empty="No tags associated with the stack."
                      onAddButtonClick={() => setTags([...curTags, { Key: '', Value: '' }])}
                      onRemoveButtonClick={(e) => setTags(curTags.filter((_t, i) => i !== e.detail.itemIndex))}
                      definition={[
                        { label: 'Key', control: (t, i) => <Input value={t.Key} placeholder="Enter key" onChange={(e) => setTags(curTags.map((x, j) => (j === i ? { ...x, Key: e.detail.value } : x)))} />, errorText: (t) => (t.Key.startsWith('aws:') ? 'Keys can\'t start with aws:.' : !t.Key && t.Value ? 'Enter a key.' : undefined) },
                        { label: <span>Value <i>- optional</i></span>, control: (t, i) => <Input value={t.Value} placeholder="Enter value" onChange={(e) => setTags(curTags.map((x, j) => (j === i ? { ...x, Value: e.detail.value } : x)))} /> },
                      ]}
                    />
                  </Container>
                  <Container header={<Header variant="h2">Stack failure options</Header>}>
                    <FormField label="Behavior on provisioning failure">
                      <RadioGroup value={curRollback ? 'preserve' : 'rollback'} onChange={(e) => setDisableRollback(e.detail.value === 'preserve')} items={[
                        { value: 'rollback', label: 'Roll back all stack resources', description: 'Roll back the stack to the last known stable state.' },
                        { value: 'preserve', label: 'Preserve successfully provisioned resources', description: 'Keep resources that were created or updated successfully. Failed resources are rolled back.' },
                      ]} />
                    </FormField>
                  </Container>
                  {!updating && (
                    <Container header={<Header variant="h2">Termination protection</Header>}>
                      <Toggle checked={protection} onChange={(e) => setProtection(e.detail.checked)}>Prevent the stack from being accidentally deleted</Toggle>
                    </Container>
                  )}
                </SpaceBetween>
              ),
            },
            {
              title: 'Review and submit',
              errorText: step === 3 ? error : undefined,
              content: (
                <SpaceBetween size="l">
                  {info && <Alert type="info">{info}</Alert>}
                  <Container header={<Header variant="h2" actions={<Button onClick={() => setStep(0)}>Edit</Button>}>Step 1: Specify template</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'Template', value: templateBody === undefined ? 'Current template' : source === 'upload' ? files[0]?.name ?? '—' : 'Template editor' },
                      { label: 'Description', value: summary?.Description || '—' },
                      { label: 'Resource types', value: summary?.ResourceTypes?.join(', ') || '—' },
                    ]} />
                  </Container>
                  <Container header={<Header variant="h2" actions={<Button onClick={() => setStep(1)}>Edit</Button>}>Step 2: Specify stack details</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'Stack name', value: updating ?? name },
                      ...(summary?.Parameters ?? []).map((p) => {
                        const st = params[p.ParameterKey];
                        const v = st?.value || p.DefaultValue || (st?.previous !== undefined ? '(use existing value)' : '');
                        return { label: p.ParameterKey, value: p.NoEcho && v ? '****' : v || '—' };
                      }),
                    ]} />
                  </Container>
                  <Container header={<Header variant="h2" actions={<Button onClick={() => setStep(2)}>Edit</Button>}>Step 3: Configure stack options</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'Tags', value: curTags.filter((t) => t.Key).map((t) => `${t.Key}=${t.Value}`).join(', ') || '—' },
                      { label: 'Behavior on provisioning failure', value: curRollback ? 'Preserve successfully provisioned resources' : 'Roll back all stack resources' },
                      ...(!updating ? [{ label: 'Termination protection', value: protection ? 'Activated' : 'Deactivated' }] : []),
                    ]} />
                  </Container>
                  {needed.length > 0 && (
                    <Container header={<Header variant="h2">Capabilities</Header>}>
                      <SpaceBetween size="s">
                        <Alert type="info" header="The following resource(s) require capabilities">
                          {summary?.CapabilitiesReason ?? 'This template contains Identity and Access Management (IAM) resources or macros.'} Check that you want to create each of these resources and that they have the minimum required permissions.
                        </Alert>
                        {needed.map((c) => (
                          <Checkbox key={c} checked={acks.includes(c)} onChange={(e) => setAcks(e.detail.checked ? [...acks, c] : acks.filter((x) => x !== c))}>
                            {c === 'CAPABILITY_AUTO_EXPAND'
                              ? 'I acknowledge that CloudFormation might require the following capability: CAPABILITY_AUTO_EXPAND'
                              : `I acknowledge that CloudFormation might create IAM resources${c === 'CAPABILITY_NAMED_IAM' ? ' with custom names' : ''}.`}
                          </Checkbox>
                        ))}
                      </SpaceBetween>
                    </Container>
                  )}
                </SpaceBetween>
              ),
            },
          ]}
        />
      </SpaceBetween>
    </ContentLayout>
  );
}

function ParameterField({ p, state, error, onChange }: { p: ParameterDeclaration; state?: ParamState; error?: string; onChange(v: string): void }) {
  const allowed = p.ParameterConstraints?.AllowedValues;
  const value = state?.value ?? '';
  const hint = p.NoEcho && state?.previous !== undefined ? 'Leave blank to keep the current value.' : p.DefaultValue !== undefined && !p.NoEcho ? `Default: ${p.DefaultValue || '(empty)'}` : undefined;
  return (
    <FormField label={p.ParameterKey} description={p.Description} constraintText={[p.ParameterType, hint].filter(Boolean).join(' · ')} errorText={error}>
      {allowed?.length ? (
        <Select
          selectedOption={value ? { value, label: value } : null}
          options={allowed.map((v) => ({ value: v, label: v }))}
          onChange={(e) => onChange(e.detail.selectedOption.value ?? '')}
          placeholder="Choose a value"
        />
      ) : (
        <Input value={value} type={p.NoEcho ? 'password' : 'text'} onChange={(e) => onChange(e.detail.value)} placeholder={p.NoEcho && state?.previous !== undefined ? '****' : 'Enter a value'} />
      )}
    </FormField>
  );
}
