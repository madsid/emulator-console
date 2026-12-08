/**
 * Shared building blocks for the EventBridge, Step Functions and Kinesis views:
 * a table with collection preferences, target pickers for event-driven targets,
 * an IAM role picker, and a read-only state machine graph.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Badge from '@cloudscape-design/components/badge';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import CollectionPreferences, { type CollectionPreferencesProps } from '@cloudscape-design/components/collection-preferences';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import Pagination from '@cloudscape-design/components/pagination';
import Select, { type SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import TextFilter from '@cloudscape-design/components/text-filter';
import * as tokens from '@cloudscape-design/design-tokens';
import type { InstanceInfo } from '../../../src/shared/types';
import { EmptyState, ErrorAlert } from '../components/common';
import { useAsync, useLocalStorage } from '../lib/hooks';
import { useService } from './useService';
import { decodePolicy } from './_shared';

// ---------- Table with preferences ----------

export interface ListColumn<T> extends TableProps.ColumnDefinition<T> {
  id: string;
  header: string;
  /** Hidden until turned on in preferences. */
  hidden?: boolean;
}

interface TablePrefs {
  pageSize: number;
  wrapLines: boolean;
  stripedRows: boolean;
  contentDisplay: ReadonlyArray<CollectionPreferencesProps.ContentDisplayItem>;
}

const PAGE_SIZES = [10, 25, 50, 100].map((value) => ({ value, label: `${value} items` }));

/** Searchable, paginated table with refresh, preferences (page size, columns, wrap, stripes), loading and error states. */
export function ListTable<T>({
  prefsKey, title, description, items, loading, error, onRefresh, columns, trackBy, actions, selectionType, selectedItems, onSelectionChange,
  emptyTitle, emptyBody, emptyAction, filterPlaceholder, variant = 'container', getText, filterSlot, loadingText = 'Loading', headerVariant,
}: {
  prefsKey: string;
  title: string;
  description?: ReactNode;
  items: T[] | undefined;
  loading: boolean;
  error?: Error;
  onRefresh?(): void;
  columns: ListColumn<T>[];
  trackBy: TableProps.TrackBy<T>;
  actions?: ReactNode;
  selectionType?: 'single' | 'multi';
  selectedItems?: T[];
  onSelectionChange?(items: T[]): void;
  emptyTitle: string;
  emptyBody?: ReactNode;
  emptyAction?: ReactNode;
  filterPlaceholder: string;
  variant?: TableProps.Variant;
  getText?(item: T): string;
  /** Extra controls shown next to the text filter (for example a status select). */
  filterSlot?: ReactNode;
  loadingText?: string;
  headerVariant?: 'h2' | 'h3';
}) {
  const defaults: TablePrefs = { pageSize: 25, wrapLines: false, stripedRows: false, contentDisplay: columns.map((c) => ({ id: c.id, visible: !c.hidden })) };
  const [stored, setStored] = useLocalStorage<Partial<TablePrefs>>(`emulator-console.${prefsKey}.table`, {});
  const storedDisplay = (stored.contentDisplay ?? []).filter((d) => columns.some((c) => c.id === d.id));
  const prefs: TablePrefs = {
    ...defaults,
    ...stored,
    contentDisplay: [...storedDisplay, ...defaults.contentDisplay.filter((d) => !storedDisplay.some((s) => s.id === d.id))],
  };
  const all = items ?? [];
  const clearFilter = useRef<() => void>(() => undefined);
  const { items: page, collectionProps, filterProps, paginationProps, filteredItemsCount, actions: collection } = useCollection(all, {
    filtering: {
      empty: error ? <ErrorAlert error={error} onRetry={onRefresh} /> : <EmptyState title={emptyTitle} action={emptyAction}>{emptyBody}</EmptyState>,
      noMatch: <EmptyState title="No matches" action={<Button onClick={() => clearFilter.current()}>Clear filter</Button>}>Nothing matches this filter.</EmptyState>,
      filteringFunction: (item, text) => (getText ? getText(item) : JSON.stringify(item)).toLowerCase().includes(text.toLowerCase()),
    },
    pagination: { pageSize: prefs.pageSize },
    sorting: {},
  });
  useEffect(() => { clearFilter.current = () => collection.setFiltering(''); });
  const counter = selectedItems?.length ? `(${selectedItems.length}/${all.length})` : `(${all.length})`;
  const fullPage = variant === 'full-page';
  const filter = <TextFilter {...filterProps} filteringPlaceholder={filterPlaceholder} filteringAriaLabel={filterPlaceholder} countText={filterProps.filteringText ? `${filteredItemsCount ?? 0} matches` : undefined} />;
  return (
    <Table
      {...collectionProps}
      variant={variant}
      stickyHeader={fullPage}
      resizableColumns
      wrapLines={prefs.wrapLines}
      stripedRows={prefs.stripedRows}
      columnDisplay={prefs.contentDisplay}
      loading={loading && !items}
      loadingText={loadingText}
      items={page}
      trackBy={trackBy}
      columnDefinitions={columns}
      selectionType={selectionType}
      selectedItems={selectedItems}
      onSelectionChange={onSelectionChange ? (e) => onSelectionChange(e.detail.selectedItems) : undefined}
      ariaLabels={selectionType ? {
        itemSelectionLabel: (_d, item) => `Select ${String(typeof trackBy === 'function' ? trackBy(item) : (item as Record<string, unknown>)[trackBy as string])}`,
        allItemsSelectionLabel: () => 'Select all',
        selectionGroupLabel: title,
      } : undefined}
      header={
        <Header
          variant={fullPage ? 'awsui-h1-sticky' : headerVariant ?? 'h2'}
          counter={items ? counter : undefined}
          description={description}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              {onRefresh && <Button iconName="refresh" ariaLabel={`Refresh ${title.toLowerCase()}`} loading={loading && Boolean(items)} onClick={onRefresh} />}
              {actions}
            </SpaceBetween>
          }
        >
          {title}
        </Header>
      }
      filter={filterSlot ? <SpaceBetween direction="horizontal" size="xs" alignItems="center">{filter}{filterSlot}</SpaceBetween> : filter}
      pagination={<Pagination {...paginationProps} />}
      preferences={
        <CollectionPreferences
          title="Preferences"
          confirmLabel="Confirm"
          cancelLabel="Cancel"
          preferences={prefs}
          pageSizePreference={{ title: 'Page size', options: PAGE_SIZES }}
          wrapLinesPreference={{ label: 'Wrap lines', description: 'Show long values on multiple lines.' }}
          stripedRowsPreference={{ label: 'Striped rows', description: 'Add shading to alternate rows.' }}
          contentDisplayPreference={{ title: 'Column preferences', options: columns.map((c) => ({ id: c.id, label: c.header, alwaysVisible: c.id === columns[0].id })) }}
          onConfirm={(e) => setStored({
            pageSize: e.detail.pageSize ?? prefs.pageSize,
            wrapLines: e.detail.wrapLines ?? prefs.wrapLines,
            stripedRows: e.detail.stripedRows ?? prefs.stripedRows,
            contentDisplay: e.detail.contentDisplay ?? prefs.contentDisplay,
          })}
        />
      }
      empty={collectionProps.empty}
    />
  );
}

// ---------- ARNs ----------

export function arnService(arn: string): string {
  return arn.split(':')[2] ?? '';
}

/** Resource name from an ARN: arn:aws:sqs:r:a:name, arn:aws:states:r:a:stateMachine:name, arn:aws:kinesis:r:a:stream/name. */
export function arnResourceName(arn: string): string {
  const parts = arn.split(':');
  if (parts.length < 6) return arn;
  const svc = parts[2];
  const rest = parts.slice(5).join(':');
  if (svc === 'lambda') return parts[6] ?? rest;
  if (svc === 'states') return parts[6] ?? rest;
  if (rest.includes('/')) return rest.split('/').slice(1).join('/');
  return rest;
}

/** Converts an SQS queue URL (https://host/<account>/<name>) to an ARN. */
export function sqsArnFromUrl(url: string, region: string): string {
  const [account, name] = url.replace(/^https?:\/\/[^/]+\//, '').split('/');
  return `arn:aws:sqs:${region}:${account}:${name}`;
}

// ---------- Targets ----------

export type TargetKind = 'lambda' | 'sqs' | 'sns' | 'sfn' | 'kinesis' | 'arn';

export const TARGET_KINDS: Array<{ value: TargetKind; label: string }> = [
  { value: 'lambda', label: 'Lambda function' },
  { value: 'sqs', label: 'SQS queue' },
  { value: 'sns', label: 'SNS topic' },
  { value: 'sfn', label: 'Step Functions state machine' },
  { value: 'kinesis', label: 'Kinesis data stream' },
  { value: 'arn', label: 'Other (enter an ARN)' },
];

const KIND_BY_SERVICE: Record<string, TargetKind> = { lambda: 'lambda', sqs: 'sqs', sns: 'sns', states: 'sfn', kinesis: 'kinesis' };

export function targetKindOf(arn: string): TargetKind {
  return KIND_BY_SERVICE[arnService(arn)] ?? 'arn';
}

export function targetKindLabel(arn: string): string {
  const kind = targetKindOf(arn);
  return kind === 'arn' ? arnService(arn) || 'Other' : TARGET_KINDS.find((k) => k.value === kind)!.label;
}

/** Console link for a target resource, when Emulator Console has a dedicated view for it. */
export function targetHref(arn: string): string | undefined {
  const name = encodeURIComponent(arnResourceName(arn));
  switch (targetKindOf(arn)) {
    case 'lambda': return `/services/lambda/${name}`;
    case 'sqs': return `/services/sqs/${name}`;
    case 'sns': return `/services/sns/${name}`;
    case 'sfn': return `/services/sfn/${name}`;
    case 'kinesis': return `/services/kinesis/${name}`;
    default: return undefined;
  }
}

/** Targets that EventBridge rules invoke through an IAM role. */
export function targetNeedsRole(kind: TargetKind): boolean {
  return kind === 'sfn' || kind === 'kinesis';
}

const TARGET_SERVICE: Record<Exclude<TargetKind, 'arn'>, string> = { lambda: 'lambda', sqs: 'sqs', sns: 'sns', sfn: 'sfn', kinesis: 'kinesis' };

/** Select listing resources of one kind (functions, queues, topics, state machines, streams); value is the ARN. */
function ResourceSelect({ instance, kind, value, onChange }: { instance: InstanceInfo; kind: Exclude<TargetKind, 'arn'>; value: string; onChange(arn: string): void }) {
  const { readAll, read } = useService(instance, TARGET_SERVICE[kind]);
  const options = useAsync<SelectProps.Option[]>(async () => {
    switch (kind) {
      case 'lambda': {
        const fns = await readAll<{ FunctionName: string; FunctionArn: string; Runtime?: string }>('ListFunctions', {}, 'Functions', 'Marker', 'NextMarker');
        return fns.map((f) => ({ value: f.FunctionArn, label: f.FunctionName, description: f.Runtime }));
      }
      case 'sqs': {
        const urls = await readAll<string>('ListQueues', { MaxResults: 1000 }, 'QueueUrls');
        return urls.map((u) => { const arn = sqsArnFromUrl(u, instance.region); return { value: arn, label: arnResourceName(arn) }; });
      }
      case 'sns': {
        const topics = await readAll<{ TopicArn: string }>('ListTopics', {}, 'Topics');
        return topics.map((t) => ({ value: t.TopicArn, label: arnResourceName(t.TopicArn) }));
      }
      case 'sfn': {
        const sms = await readAll<{ stateMachineArn: string; name: string; type: string }>('ListStateMachines', {}, 'stateMachines', 'nextToken');
        return sms.map((s) => ({ value: s.stateMachineArn, label: s.name, description: s.type === 'EXPRESS' ? 'Express' : 'Standard' }));
      }
      case 'kinesis': {
        const r = await read<{ StreamSummaries?: Array<{ StreamName: string; StreamARN: string; StreamStatus?: string }> }>('ListStreams', {});
        return (r.StreamSummaries ?? []).map((s) => ({ value: s.StreamARN, label: s.StreamName, description: s.StreamStatus }));
      }
    }
  }, [kind, readAll, read, instance.region]);
  const list = options.data ?? [];
  const selected = list.find((o) => o.value === value) ?? (value ? { value, label: arnResourceName(value), description: value } : null);
  const noun = TARGET_KINDS.find((k) => k.value === kind)!.label.toLowerCase();
  return (
    <Select
      selectedOption={selected}
      options={list}
      onChange={(e) => onChange(e.detail.selectedOption.value ?? '')}
      placeholder={`Choose a ${noun}`}
      filteringType="auto"
      statusType={options.loading ? 'loading' : options.error ? 'error' : 'finished'}
      loadingText="Loading"
      errorText={options.error?.message}
      recoveryText="Retry"
      onLoadItems={options.error ? () => options.reload() : undefined}
      empty={`No ${noun}s in this emulator`}
      ariaLabel={`Target ${noun}`}
    />
  );
}

/** Target type + resource picker. Emits the target ARN. */
export function TargetPicker({ instance, kind, onKindChange, arn, onArnChange, kinds = TARGET_KINDS.map((k) => k.value), errorText }: {
  instance: InstanceInfo;
  kind: TargetKind;
  onKindChange(k: TargetKind): void;
  arn: string;
  onArnChange(arn: string): void;
  kinds?: TargetKind[];
  errorText?: string;
}) {
  const options = TARGET_KINDS.filter((k) => kinds.includes(k.value));
  return (
    <SpaceBetween size="s">
      <FormField label="Target type">
        <Select selectedOption={options.find((o) => o.value === kind) ?? null} options={options}
          onChange={(e) => { onKindChange(e.detail.selectedOption.value as TargetKind); onArnChange(''); }} ariaLabel="Target type" />
      </FormField>
      <FormField label={kind === 'arn' ? 'Target ARN' : TARGET_KINDS.find((k) => k.value === kind)!.label} errorText={errorText}>
        {kind === 'arn'
          ? <Input value={arn} onChange={(e) => onArnChange(e.detail.value.trim())} placeholder="arn:aws:service:region:account:resource" ariaLabel="Target ARN" />
          : <ResourceSelect instance={instance} kind={kind} value={arn} onChange={onArnChange} />}
      </FormField>
    </SpaceBetween>
  );
}

// ---------- IAM roles ----------

interface Role { RoleName: string; Arn: string; AssumeRolePolicyDocument?: string }

/** IAM role select. Roles that trust `principal` are listed first and labelled. */
export function RolePicker({ instance, value, onChange, principal, label = 'Execution role', description, optional, errorText }: {
  instance: InstanceInfo;
  value: string;
  onChange(arn: string): void;
  principal: string;
  label?: string;
  description?: ReactNode;
  optional?: boolean;
  errorText?: string;
}) {
  const iam = useService(instance, 'iam');
  const roles = useAsync(() => iam.readAll<Role>('ListRoles', {}, 'Roles', 'Marker', 'Marker'), [iam.readAll]);
  const list = (roles.data ?? []).filter((r) => !r.Arn.includes(':role/aws-service-role/'))
    .map((r) => ({ role: r, trusts: decodePolicy(r.AssumeRolePolicyDocument).includes(principal) }))
    .sort((a, b) => Number(b.trusts) - Number(a.trusts) || a.role.RoleName.localeCompare(b.role.RoleName));
  const options: SelectProps.Option[] = [
    ...(optional ? [{ value: '', label: 'No role' }] : []),
    ...list.map(({ role, trusts }) => ({ value: role.Arn, label: role.RoleName, description: role.Arn, tags: trusts ? [`Trusts ${principal}`] : undefined })),
  ];
  const selected = options.find((o) => o.value === value) ?? (value ? { value, label: value.split('/').pop() ?? value, description: value } : null);
  const hint = !roles.loading && list.length === 0 ? `No roles yet. Create one in IAM that trusts ${principal}.` : undefined;
  return (
    <FormField label={optional ? <span>{label} <i>- optional</i></span> : label} description={description ?? hint} errorText={errorText ?? roles.error?.message}>
      <Select selectedOption={selected} options={options} onChange={(e) => onChange(e.detail.selectedOption.value ?? '')}
        placeholder="Choose a role" filteringType="auto" statusType={roles.loading ? 'loading' : 'finished'} loadingText="Loading roles" empty="No roles" ariaLabel={label} />
    </FormField>
  );
}

// ---------- State machine graph ----------

export interface AslState {
  Type?: string;
  Next?: string;
  End?: boolean;
  Default?: string;
  Choices?: Array<{ Next?: string }>;
  Catch?: Array<{ Next?: string; ErrorEquals?: string[] }>;
  Branches?: AslMachine[];
  Iterator?: AslMachine;
  ItemProcessor?: AslMachine;
  Comment?: string;
  Resource?: string;
}

export interface AslMachine { StartAt?: string; States?: Record<string, AslState>; Comment?: string }

export type StateRunStatus = 'succeeded' | 'failed' | 'running' | 'caught';

const TYPE_COLOR: Record<string, 'blue' | 'grey' | 'green' | 'red' | 'severity-medium'> = {
  Task: 'blue', Pass: 'grey', Choice: 'severity-medium', Wait: 'grey', Succeed: 'green', Fail: 'red', Parallel: 'blue', Map: 'blue',
};

/** Orders states by walking transitions from StartAt (breadth first), then appends unreachable states. */
export function orderStates(machine: AslMachine): string[] {
  const states = machine.States ?? {};
  const seen: string[] = [];
  const queue = machine.StartAt ? [machine.StartAt] : [];
  while (queue.length) {
    const name = queue.shift()!;
    if (seen.includes(name) || !(name in states)) continue;
    seen.push(name);
    for (const t of transitions(states[name])) queue.push(t.to);
  }
  return [...seen, ...Object.keys(states).filter((n) => !seen.includes(n))];
}

function transitions(s: AslState): Array<{ to: string; label?: string }> {
  const out: Array<{ to: string; label?: string }> = [];
  s.Choices?.forEach((c, i) => c.Next && out.push({ to: c.Next, label: `Rule ${i + 1}` }));
  if (s.Default) out.push({ to: s.Default, label: 'Default' });
  if (s.Next) out.push({ to: s.Next });
  s.Catch?.forEach((c) => c.Next && out.push({ to: c.Next, label: `Catch ${(c.ErrorEquals ?? []).join(', ')}` }));
  return out;
}

const RUN_BORDER: Record<StateRunStatus, string> = {
  succeeded: tokens.colorTextStatusSuccess,
  failed: tokens.colorTextStatusError,
  running: tokens.colorTextStatusInfo,
  caught: tokens.colorTextStatusWarning,
};

/** Read-only visual of a state machine: ordered state cards with type badges and their transitions. */
export function StateGraph({ machine, status, depth = 0 }: { machine: AslMachine; status?: Record<string, StateRunStatus>; depth?: number }) {
  const states = machine.States ?? {};
  const order = orderStates(machine);
  if (!order.length) return <Box color="text-body-secondary">No states.</Box>;
  return (
    <SpaceBetween size="xs">
      {depth === 0 && <Box fontSize="body-s" color="text-body-secondary">Start at <b>{machine.StartAt ?? '—'}</b></Box>}
      {order.map((name) => {
        const s = states[name];
        const run = status?.[name];
        const trans = transitions(s);
        const nested = s.Branches ?? (s.ItemProcessor ? [s.ItemProcessor] : s.Iterator ? [s.Iterator] : []);
        return (
          <div key={name} style={{
            border: `${run ? 2 : 1}px solid ${run ? RUN_BORDER[run] : tokens.colorBorderDividerDefault}`,
            borderRadius: tokens.borderRadiusContainer,
            padding: `${tokens.spaceScaledXs} ${tokens.spaceScaledS}`,
            background: tokens.colorBackgroundContainerContent,
          }}>
            <SpaceBetween size="xxs">
              <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                <Box variant="strong">{name}</Box>
                <Badge color={TYPE_COLOR[s.Type ?? ''] ?? 'grey'}>{s.Type ?? 'Unknown'}</Badge>
                {name === machine.StartAt && <Badge color="green">Start</Badge>}
                {run && <Box fontSize="body-s" color={run === 'failed' ? 'text-status-error' : run === 'running' ? 'text-status-info' : 'text-status-success'}>{run === 'caught' ? 'Failed, caught' : run[0].toUpperCase() + run.slice(1)}</Box>}
              </SpaceBetween>
              {s.Resource && <Box fontSize="body-s" color="text-body-secondary"><span className="es-mono">{s.Resource}</span></Box>}
              {s.Comment && <Box fontSize="body-s" color="text-body-secondary">{s.Comment}</Box>}
              <Box fontSize="body-s">
                {trans.length > 0
                  ? trans.map((t, i) => <span key={i} style={{ marginRight: 12 }}>{'→'} {t.to}{t.label ? <Box variant="span" color="text-body-secondary"> ({t.label})</Box> : null}</span>)
                  : s.End || s.Type === 'Succeed' || s.Type === 'Fail' ? <Box variant="span" color="text-body-secondary">End</Box> : null}
              </Box>
              {nested.length > 0 && (
                <div style={{ paddingLeft: tokens.spaceScaledM, borderLeft: `2px solid ${tokens.colorBorderDividerDefault}` }}>
                  <SpaceBetween size="s">
                    {nested.map((b, i) => (
                      <SpaceBetween key={i} size="xxs">
                        <Box fontSize="body-s" color="text-body-secondary">{s.Type === 'Parallel' ? `Branch ${i + 1}` : 'Item processor'} · starts at {b.StartAt ?? '—'}</Box>
                        <StateGraph machine={b} status={status} depth={depth + 1} />
                      </SpaceBetween>
                    ))}
                  </SpaceBetween>
                </div>
              )}
            </SpaceBetween>
          </div>
        );
      })}
    </SpaceBetween>
  );
}

/** Parses an ASL definition string for the graph; undefined when not an object with States. */
export function parseMachine(text: string | undefined): AslMachine | undefined {
  if (!text) return undefined;
  try {
    const v = JSON.parse(text) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v) && 'States' in v) return v as AslMachine;
  } catch { /* not JSON */ }
  return undefined;
}

export function prettyJsonText(text: string | undefined): string {
  if (text === undefined) return '';
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}
