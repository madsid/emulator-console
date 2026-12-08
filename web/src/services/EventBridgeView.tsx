import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import Autosuggest from '@cloudscape-design/components/autosuggest';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import DatePicker from '@cloudscape-design/components/date-picker';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import RadioGroup from '@cloudscape-design/components/radio-group';
import SegmentedControl from '@cloudscape-design/components/segmented-control';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator, { type StatusIndicatorProps } from '@cloudscape-design/components/status-indicator';
import Textarea from '@cloudscape-design/components/textarea';
import Tiles from '@cloudscape-design/components/tiles';
import TimeInput from '@cloudscape-design/components/time-input';
import Toggle from '@cloudscape-design/components/toggle';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, JsonField, READ_ONLY_HINT, ReadOnlyAlert, jsonIsObject, parseJson } from './_shared';
import {
  ListTable, RolePicker, TargetPicker, arnResourceName, prettyJsonText, targetHref, targetKindLabel, targetKindOf, targetNeedsRole,
  type ListColumn, type TargetKind,
} from './_events';
import { Code, EmptyState, ErrorAlert, InternalLink, useConfirm } from '../components/common';
import { JsonEditor } from '../components/JsonEditor';
import { useAsync, useInterval } from '../lib/hooks';
import { useApp } from '../lib/app-context';
import { formatBytes, formatDateTime, formatNumber } from '../lib/format';

type Instance = ServiceViewProps['instance'];
type Write = ReturnType<typeof useService>['write'];
type Confirm = ReturnType<typeof useConfirm>[1];
type PageProps = Omit<ServiceViewProps, 'subpath'>;

interface EventBus { Name: string; Arn: string; Description?: string; Policy?: string; CreationTime?: string; LastModifiedTime?: string }
interface Rule {
  Name: string;
  Arn: string;
  EventPattern?: string;
  ScheduleExpression?: string;
  State: 'ENABLED' | 'DISABLED' | 'ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS';
  Description?: string;
  EventBusName?: string;
  ManagedBy?: string;
  CreatedBy?: string;
  RoleArn?: string;
}
interface Target { Id: string; Arn: string; RoleArn?: string; Input?: string; InputPath?: string; InputTransformer?: unknown; [k: string]: unknown }
interface Archive { ArchiveName: string; EventSourceArn: string; State: string; StateReason?: string; RetentionDays?: number; SizeBytes?: number; EventCount?: number; CreationTime?: string; Description?: string }
interface Replay { ReplayName: string; EventSourceArn: string; State: string; StateReason?: string; EventStartTime?: string; EventEndTime?: string; EventLastReplayedTime?: string; ReplayStartTime?: string; ReplayEndTime?: string }
interface ScheduleGroup { Name: string; Arn: string; State?: string; CreationDate?: string; LastModificationDate?: string }
interface ScheduleSummary { Name: string; GroupName: string; Arn: string; State: 'ENABLED' | 'DISABLED'; CreationDate?: string; LastModificationDate?: string; Target?: { Arn: string } }
interface Schedule {
  Name: string;
  GroupName: string;
  Arn: string;
  Description?: string;
  ScheduleExpression: string;
  ScheduleExpressionTimezone?: string;
  StartDate?: string;
  EndDate?: string;
  State: 'ENABLED' | 'DISABLED';
  FlexibleTimeWindow: { Mode: 'OFF' | 'FLEXIBLE'; MaximumWindowInMinutes?: number };
  Target: { Arn: string; RoleArn: string; Input?: string; RetryPolicy?: { MaximumEventAgeInSeconds?: number; MaximumRetryAttempts?: number }; DeadLetterConfig?: { Arn?: string }; [k: string]: unknown };
  ActionAfterCompletion?: 'NONE' | 'DELETE';
  KmsKeyArn?: string;
  CreationDate?: string;
  LastModificationDate?: string;
}

const BASE = '/services/eventbridge';
const RULE_NAME = /^[.\-_A-Za-z0-9]{1,64}$/;
const BUS_NAME = /^[/.\-_A-Za-z0-9]{1,256}$/;
const ARCHIVE_NAME = /^[.\-_A-Za-z0-9]{1,48}$/;
const SCHEDULE_NAME = /^[0-9a-zA-Z\-_.]{1,64}$/;

const TABS = [
  { id: 'buses', label: 'Event buses' },
  { id: 'rules', label: 'Rules' },
  { id: 'schedules', label: 'Schedules' },
  { id: 'schedule-groups', label: 'Schedule groups' },
  { id: 'archives', label: 'Archives' },
  { id: 'replays', label: 'Replays' },
] as const;
type TabId = typeof TABS[number]['id'];

function enc(s: string) { return encodeURIComponent(s); }
function rulePath(bus: string, name: string) { return `${BASE}/rules/${enc(bus)}/${enc(name)}`; }
function schedulePath(group: string, name: string) { return `${BASE}/schedules/${enc(group)}/${enc(name)}`; }

function stateType(s?: string): StatusIndicatorProps.Type {
  switch (s) {
    case 'ENABLED': case 'ACTIVE': case 'COMPLETED': return 'success';
    case 'DISABLED': case 'CANCELLED': return 'stopped';
    case 'CREATING': case 'UPDATING': case 'STARTING': case 'RUNNING': case 'CANCELLING': return 'in-progress';
    case 'DELETING': return 'pending';
    case 'FAILED': case 'CREATE_FAILED': case 'UPDATE_FAILED': return 'error';
    default: return 'info';
  }
}

function titleCase(s?: string) {
  if (!s) return '—';
  const t = s.replace(/_/g, ' ').toLowerCase();
  return t[0].toUpperCase() + t.slice(1);
}

function State({ state }: { state?: string }) {
  return <StatusIndicator type={stateType(state)}>{titleCase(state)}</StatusIndicator>;
}

function TargetLink({ arn }: { arn: string }) {
  const href = targetHref(arn);
  const name = arnResourceName(arn);
  return href ? <InternalLink to={href}>{name}</InternalLink> : <span className="es-mono">{arn}</span>;
}

function busNameFromArn(arn: string) {
  return arn.split('event-bus/').pop() ?? arn;
}

/** Each EventBridge target has a type, a resource ARN, an optional role and optional constant input. */
interface TargetDraft { key: string; Id: string; kind: TargetKind; arn: string; role: string; inputMode: 'event' | 'constant'; input: string; extra: Record<string, unknown> }

function newTargetId() {
  return `Target-${crypto.randomUUID().slice(0, 8)}`;
}

function draftFromTarget(t: Target): TargetDraft {
  const { Id, Arn, RoleArn, Input, ...extra } = t;
  return { key: Id, Id, kind: targetKindOf(Arn), arn: Arn, role: RoleArn ?? '', inputMode: Input !== undefined ? 'constant' : 'event', input: Input !== undefined ? prettyJsonText(Input) : '{}', extra };
}

function emptyDraft(): TargetDraft {
  const id = newTargetId();
  return { key: id, Id: id, kind: 'lambda', arn: '', role: '', inputMode: 'event', input: '{}', extra: {} };
}

// ---------- Routing ----------

export default function EventBridgeView({ instance, model, subpath }: ServiceViewProps) {
  const parts = subpath.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  const [section, a, b, c] = parts;
  if (section === 'buses' && a) return <BusDetail instance={instance} model={model} name={a} />;
  if (section === 'rules' && a === 'create') return <RuleCreate instance={instance} model={model} />;
  if (section === 'rules' && a && b) return c === 'edit' ? <RuleEdit instance={instance} model={model} bus={a} name={b} /> : <RuleDetail instance={instance} model={model} bus={a} name={b} />;
  if (section === 'send') return <SendEvents instance={instance} model={model} />;
  if (section === 'schedules' && a === 'create') return <ScheduleCreate instance={instance} model={model} />;
  if (section === 'schedules' && a && b) return c === 'edit' ? <ScheduleEdit instance={instance} model={model} group={a} name={b} /> : <ScheduleDetail instance={instance} model={model} group={a} name={b} />;
  const tab = (TABS.some((t) => t.id === section) ? section : 'buses') as TabId;
  return <Home instance={instance} model={model} tab={tab} />;
}

function Home({ instance, model, tab }: PageProps & { tab: TabId }) {
  const navigate = useNavigate();
  const { readOnly } = useService(instance, 'eventbridge');
  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: TABS.find((t) => t.id === tab)!.label, href: '#' }]} description="Event buses, rules, schedules and archives in this emulator."
        actions={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/send`)}>Send events</Button>} />
    }>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {tab === 'buses' ? <BusesTable instance={instance} />
          : tab === 'rules' ? <RulesTab instance={instance} />
            : tab === 'schedules' ? <SchedulesTable instance={instance} />
              : tab === 'schedule-groups' ? <ScheduleGroupsTable instance={instance} />
                : tab === 'archives' ? <ArchivesTable instance={instance} />
                  : <ReplaysTable instance={instance} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function useBuses(instance: Instance) {
  const { readAll } = useService(instance, 'eventbridge');
  return useAsync(() => readAll<EventBus>('ListEventBuses', {}, 'EventBuses'), [readAll]);
}

function BusSelect({ buses, value, onChange, disabled }: { buses: EventBus[] | undefined; value: string; onChange(v: string): void; disabled?: boolean }) {
  const options = (buses ?? []).map((b) => ({ value: b.Name, label: b.Name }));
  return (
    <Select selectedOption={options.find((o) => o.value === value) ?? (value ? { value, label: value } : null)} options={options} disabled={disabled}
      onChange={(e) => onChange(e.detail.selectedOption.value ?? 'default')} statusType={buses ? 'finished' : 'loading'} filteringType="auto" ariaLabel="Event bus" />
  );
}

// ---------- Event buses ----------

function BusesTable({ instance }: { instance: Instance }) {
  const navigate = useNavigate();
  const { write, readOnly } = useService(instance, 'eventbridge');
  const buses = useBuses(instance);
  const [selected, setSelected] = useState<EventBus[]>([]);
  const [creating, setCreating] = useState(false);
  const [policyFor, setPolicyFor] = useState<EventBus>();
  const [confirmNode, confirm] = useConfirm();
  const one = selected.length === 1 ? selected[0] : undefined;
  const columns: ListColumn<EventBus>[] = [
    { id: 'name', header: 'Name', sortingField: 'Name', cell: (b) => <InternalLink to={`${BASE}/buses/${enc(b.Name)}`}>{b.Name}</InternalLink> },
    { id: 'arn', header: 'ARN', cell: (b) => <span className="es-mono">{b.Arn}</span> },
    { id: 'description', header: 'Description', cell: (b) => b.Description ?? '—' },
    { id: 'policy', header: 'Resource policy', cell: (b) => (b.Policy ? 'Yes' : 'None'), hidden: true },
    { id: 'created', header: 'Creation time', sortingField: 'CreationTime', cell: (b) => formatDateTime(b.CreationTime) },
  ];
  return (
    <>
      {confirmNode}
      <ListTable<EventBus>
        prefsKey="eventbridge.buses"
        title="Event buses"
        description="The default bus receives events from AWS services. Custom buses receive events from your applications."
        items={buses.data}
        loading={buses.loading}
        error={buses.error}
        onRefresh={buses.reload}
        trackBy="Name"
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Find event buses"
        getText={(b) => `${b.Name} ${b.Description ?? ''}`}
        columns={columns}
        emptyTitle="No event buses"
        actions={<>
          <ButtonDropdown disabled={!one} items={[
            { id: 'view', text: 'View details' },
            { id: 'send', text: 'Send events', disabled: readOnly, disabledReason: READ_ONLY_HINT },
            { id: 'policy', text: 'Edit permissions', disabled: readOnly, disabledReason: READ_ONLY_HINT },
            { id: 'delete', text: 'Delete', disabled: readOnly || one?.Name === 'default', disabledReason: readOnly ? READ_ONLY_HINT : 'The default event bus can\'t be deleted' },
          ]} onItemClick={(e) => {
            if (!one) return;
            if (e.detail.id === 'view') navigate(`${BASE}/buses/${enc(one.Name)}`);
            if (e.detail.id === 'send') navigate(`${BASE}/send?bus=${enc(one.Name)}`);
            if (e.detail.id === 'policy') setPolicyFor(one);
            if (e.detail.id === 'delete') confirmDeleteBus(confirm, write, one.Name, () => { setSelected([]); buses.reload(); });
          }}>Actions</ButtonDropdown>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create event bus</Button>
        </>}
      />
      {creating && <CreateBusModal write={write} onClose={() => setCreating(false)} onDone={buses.reload} />}
      {policyFor && <PolicyModal bus={policyFor} write={write} onClose={() => setPolicyFor(undefined)} onDone={buses.reload} />}
    </>
  );
}

function confirmDeleteBus(confirm: Confirm, write: Write, name: string, done: () => void) {
  confirm({
    title: `Delete event bus ${name}?`,
    body: 'The event bus is deleted. Delete its rules first; EventBridge refuses to delete a bus that still has rules.',
    onConfirm: async () => { await write('DeleteEventBus', { Name: name }, `Deleted event bus ${name}`); done(); },
  });
}

function CreateBusModal({ write, onClose, onDone }: { write: Write; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const error = name && (!BUS_NAME.test(name) || name.startsWith('aws.') || name === 'default') ? 'Up to 256 characters: letters, numbers and . - _ /. Can\'t be "default" or start with "aws.".' : undefined;
  return (
    <FormModal title="Create event bus" submitLabel="Create" disabled={!name || Boolean(error)} onClose={onClose}
      onSubmit={async () => { await write('CreateEventBus', { Name: name, Description: description || undefined }, `Created event bus ${name}`); onDone(); }}>
      <FormField label="Name" errorText={error}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="orders" autoFocus ariaRequired /></FormField>
      <FormField label={<span>Description <i>- optional</i></span>}><Input value={description} onChange={(e) => setDescription(e.detail.value)} /></FormField>
    </FormModal>
  );
}

function samplePolicy(bus: EventBus) {
  return JSON.stringify({
    Version: '2012-10-17',
    Statement: [{ Sid: 'AllowAccountToPutEvents', Effect: 'Allow', Principal: { AWS: `arn:aws:iam::${bus.Arn.split(':')[4] ?? '000000000000'}:root` }, Action: 'events:PutEvents', Resource: bus.Arn }],
  }, null, 2);
}

function PolicyModal({ bus, write, onClose, onDone }: { bus: EventBus; write: Write; onClose(): void; onDone(): void }) {
  const [policy, setPolicy] = useState(() => (bus.Policy ? prettyJsonText(bus.Policy) : samplePolicy(bus)));
  const parsed = parseJson(policy);
  return (
    <FormModal title={`Edit permissions: ${bus.Name}`} submitLabel="Save" size="large" disabled={Boolean(parsed.error)} onClose={onClose}
      description="A resource-based policy controls which accounts and services can send events to this bus."
      onSubmit={async () => { await write('PutPermission', { EventBusName: bus.Name, Policy: JSON.stringify(parsed.value) }, `Saved the policy for ${bus.Name}`); onDone(); }}>
      <FormField label="Resource-based policy" stretch errorText={policy.trim() ? parsed.error : undefined}>
        <JsonEditor value={policy} onChange={setPolicy} height={320} ariaLabel="Event bus policy" />
      </FormField>
    </FormModal>
  );
}

function BusDetail({ instance, model, name }: PageProps & { name: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'eventbridge');
  const [confirmNode, confirm] = useConfirm();
  const [editing, setEditing] = useState(false);
  const bus = useAsync(() => read<EventBus>('DescribeEventBus', { Name: name }), [read, name]);
  const b = bus.data;
  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: 'Event buses', href: `${BASE}/buses` }, { text: name, href: `${BASE}/buses/${enc(name)}` }]} title={name} description={b?.Description}
        actions={<>
          <Button disabled={readOnly || name === 'default'} disabledReason={readOnly ? READ_ONLY_HINT : 'The default event bus can\'t be deleted'}
            onClick={() => confirmDeleteBus(confirm, write, name, () => navigate(`${BASE}/buses`))}>Delete</Button>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/send?bus=${enc(name)}`)}>Send events</Button>
        </>} />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        <ReadOnlyAlert readOnly={readOnly} />
        {bus.error && <ErrorAlert error={bus.error} onRetry={bus.reload} />}
        {b && (
          <Container header={<Header variant="h2">Event bus detail</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Name', value: b.Name },
              { label: 'ARN', value: <span className="es-mono">{b.Arn}</span> },
              { label: 'Description', value: b.Description ?? '—' },
              { label: 'Creation time', value: formatDateTime(b.CreationTime) },
              { label: 'Last modified', value: formatDateTime(b.LastModifiedTime) },
            ]} />
          </Container>
        )}
        {b && (
          <Container header={
            <Header variant="h2" description="Who can send events to this bus besides this account."
              actions={<SpaceBetween direction="horizontal" size="xs">
                <Button disabled={readOnly || !b.Policy} disabledReason={readOnly ? READ_ONLY_HINT : 'No policy to remove'} onClick={() => confirm({
                  title: `Remove the policy from ${name}?`, body: 'Other accounts and services lose permission to send events to this bus.', confirmLabel: 'Remove',
                  onConfirm: async () => { await write('RemovePermission', { EventBusName: name, RemoveAllPermissions: true }, `Removed the policy from ${name}`); bus.reload(); },
                })}>Remove</Button>
                <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setEditing(true)}>{b.Policy ? 'Edit' : 'Add policy'}</Button>
              </SpaceBetween>}>
              Resource-based policy
            </Header>
          }>
            {b.Policy ? <Code content={prettyJsonText(b.Policy)} language="json" label="Event bus policy" /> : <EmptyState title="No policy">Only this account can send events to the bus.</EmptyState>}
          </Container>
        )}
        {b && <RulesTable instance={instance} bus={name} />}
        {editing && b && <PolicyModal bus={b} write={write} onClose={() => setEditing(false)} onDone={bus.reload} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

// ---------- Rules ----------

function RulesTab({ instance }: { instance: Instance }) {
  const [params, setParams] = useSearchParams();
  const buses = useBuses(instance);
  const bus = params.get('bus') ?? 'default';
  return (
    <SpaceBetween size="m">
      <FormField label="Event bus" description="Rules belong to one event bus.">
        <BusSelect buses={buses.data} value={bus} onChange={(v) => setParams({ bus: v }, { replace: true })} />
      </FormField>
      <RulesTable key={bus} instance={instance} bus={bus} />
    </SpaceBetween>
  );
}

async function setRuleState(write: Write, rule: Rule, bus: string, enable: boolean) {
  await write(enable ? 'EnableRule' : 'DisableRule', { Name: rule.Name, EventBusName: bus }, `${enable ? 'Enabled' : 'Disabled'} rule ${rule.Name}`);
}

function confirmDeleteRule(confirm: Confirm, instanceRead: ReturnType<typeof useService>['read'], write: Write, bus: string, name: string, done: () => void) {
  confirm({
    title: `Delete rule ${name}?`,
    body: 'The rule and its targets are removed. Events stop being routed by this rule.',
    onConfirm: async () => {
      const t = await instanceRead<{ Targets?: Target[] }>('ListTargetsByRule', { Rule: name, EventBusName: bus });
      if (t.Targets?.length) await write('RemoveTargets', { Rule: name, EventBusName: bus, Ids: t.Targets.map((x) => x.Id) });
      await write('DeleteRule', { Name: name, EventBusName: bus }, `Deleted rule ${name}`);
      done();
    },
  });
}

function RulesTable({ instance, bus }: { instance: Instance; bus: string }) {
  const navigate = useNavigate();
  const { read, readAll, write, readOnly } = useService(instance, 'eventbridge');
  const rules = useAsync(() => readAll<Rule>('ListRules', { EventBusName: bus }, 'Rules'), [readAll, bus]);
  const [selected, setSelected] = useState<Rule[]>([]);
  const [confirmNode, confirm] = useConfirm();
  const [error, setError] = useState<Error>();
  const one = selected.length === 1 ? selected[0] : undefined;
  const columns: ListColumn<Rule>[] = [
    { id: 'name', header: 'Name', sortingField: 'Name', cell: (r) => <InternalLink to={rulePath(bus, r.Name)}>{r.Name}</InternalLink> },
    { id: 'status', header: 'Status', sortingField: 'State', cell: (r) => <State state={r.State === 'DISABLED' ? 'DISABLED' : 'ENABLED'} /> },
    { id: 'type', header: 'Type', cell: (r) => (r.ScheduleExpression ? 'Scheduled' : 'Standard') },
    { id: 'description', header: 'Description', cell: (r) => r.Description ?? '—' },
    { id: 'schedule', header: 'Schedule', cell: (r) => r.ScheduleExpression ?? '—', hidden: true },
    { id: 'arn', header: 'ARN', cell: (r) => <span className="es-mono">{r.Arn}</span>, hidden: true },
  ];
  const run = async (fn: () => Promise<void>) => {
    setError(undefined);
    try { await fn(); rules.reload(); } catch (e) { setError(e as Error); }
  };
  return (
    <SpaceBetween size="s">
      {confirmNode}
      {error && <ErrorAlert error={error} />}
      <ListTable<Rule>
        prefsKey="eventbridge.rules"
        title="Rules"
        description={<>Rules on the <b>{bus}</b> event bus.</>}
        items={rules.data}
        loading={rules.loading}
        error={rules.error}
        onRefresh={rules.reload}
        trackBy="Name"
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Find rules"
        getText={(r) => `${r.Name} ${r.Description ?? ''} ${r.State}`}
        columns={columns}
        emptyTitle="No rules"
        emptyBody="Rules match incoming events or run on a schedule and send them to targets."
        emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/rules/create?bus=${enc(bus)}`)}>Create rule</Button>}
        actions={<>
          <ButtonDropdown disabled={!one} items={[
            { id: 'view', text: 'View details' },
            { id: 'enable', text: 'Enable', disabled: readOnly || one?.State !== 'DISABLED', disabledReason: readOnly ? READ_ONLY_HINT : 'Already enabled' },
            { id: 'disable', text: 'Disable', disabled: readOnly || one?.State === 'DISABLED', disabledReason: readOnly ? READ_ONLY_HINT : 'Already disabled' },
            { id: 'edit', text: 'Edit', disabled: readOnly, disabledReason: READ_ONLY_HINT },
            { id: 'delete', text: 'Delete', disabled: readOnly, disabledReason: READ_ONLY_HINT },
          ]} onItemClick={(e) => {
            if (!one) return;
            if (e.detail.id === 'view') navigate(rulePath(bus, one.Name));
            if (e.detail.id === 'edit') navigate(`${rulePath(bus, one.Name)}/edit`);
            if (e.detail.id === 'enable' || e.detail.id === 'disable') void run(() => setRuleState(write, one, bus, e.detail.id === 'enable'));
            if (e.detail.id === 'delete') confirmDeleteRule(confirm, read, write, bus, one.Name, () => { setSelected([]); rules.reload(); });
          }}>Actions</ButtonDropdown>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/rules/create?bus=${enc(bus)}`)}>Create rule</Button>
        </>}
      />
    </SpaceBetween>
  );
}

function RuleDetail({ instance, model, bus, name }: PageProps & { bus: string; name: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'eventbridge');
  const [confirmNode, confirm] = useConfirm();
  const [error, setError] = useState<Error>();
  const rule = useAsync(() => read<Rule>('DescribeRule', { Name: name, EventBusName: bus }), [read, name, bus]);
  const targets = useAsync(async () => (await read<{ Targets?: Target[] }>('ListTargetsByRule', { Rule: name, EventBusName: bus })).Targets ?? [], [read, name, bus]);
  const r = rule.data;
  const enabled = r && r.State !== 'DISABLED';
  const trail = [{ text: 'Rules', href: `${BASE}/rules?bus=${enc(bus)}` }, { text: name, href: rulePath(bus, name) }];
  const toggle = async () => {
    if (!r) return;
    setError(undefined);
    try { await setRuleState(write, r, bus, !enabled); rule.reload(); } catch (e) { setError(e as Error); }
  };
  const columns: ListColumn<Target>[] = [
    { id: 'name', header: 'Target name', cell: (t) => <TargetLink arn={t.Arn} /> },
    { id: 'type', header: 'Type', cell: (t) => targetKindLabel(t.Arn) },
    { id: 'arn', header: 'ARN', cell: (t) => <span className="es-mono">{t.Arn}</span> },
    { id: 'input', header: 'Input', cell: (t) => (t.Input !== undefined ? 'Constant' : t.InputPath ? `Part of the event (${t.InputPath})` : t.InputTransformer ? 'Input transformer' : 'Matched event') },
    { id: 'role', header: 'Role', cell: (t) => (t.RoleArn ? <span className="es-mono">{t.RoleArn.split('/').pop()}</span> : '—') },
    { id: 'id', header: 'Target ID', cell: (t) => t.Id, hidden: true },
  ];
  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={trail} title={name} description={r?.Description}
        actions={<>
          <Button disabled={readOnly || !r} disabledReason={readOnly ? READ_ONLY_HINT : undefined}
            onClick={() => confirmDeleteRule(confirm, read, write, bus, name, () => navigate(`${BASE}/rules?bus=${enc(bus)}`))}>Delete</Button>
          <Button disabled={readOnly || !r} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => void toggle()}>{enabled ? 'Disable' : 'Enable'}</Button>
          <Button variant="primary" disabled={readOnly || !r} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => navigate(`${rulePath(bus, name)}/edit`)}>Edit</Button>
        </>} />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        <ReadOnlyAlert readOnly={readOnly} />
        {error && <ErrorAlert error={error} />}
        {rule.error && <ErrorAlert error={rule.error} onRetry={rule.reload} />}
        {r && (
          <Container header={<Header variant="h2">Rule details</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Rule name', value: r.Name },
              { label: 'Status', value: <State state={enabled ? 'ENABLED' : 'DISABLED'} /> },
              { label: 'Type', value: r.ScheduleExpression ? 'Scheduled' : 'Standard' },
              { label: 'Event bus', value: <InternalLink to={`${BASE}/buses/${enc(bus)}`}>{bus}</InternalLink> },
              { label: 'Description', value: r.Description ?? '—' },
              { label: 'Rule ARN', value: <span className="es-mono">{r.Arn}</span> },
              ...(r.ManagedBy ? [{ label: 'Managed by', value: r.ManagedBy }] : []),
              ...(r.CreatedBy ? [{ label: 'Created by', value: r.CreatedBy }] : []),
            ]} />
          </Container>
        )}
        {r && (
          <Container header={<Header variant="h2">{r.ScheduleExpression ? 'Schedule' : 'Event pattern'}</Header>}>
            {r.ScheduleExpression
              ? <KeyValuePairs columns={2} items={[{ label: 'Schedule expression', value: <span className="es-mono">{r.ScheduleExpression}</span> }]} />
              : r.EventPattern ? <Code content={prettyJsonText(r.EventPattern)} language="json" label="Event pattern" /> : <Box color="text-body-secondary">No event pattern.</Box>}
          </Container>
        )}
        <ListTable<Target>
          prefsKey="eventbridge.targets"
          title="Targets"
          description="Where matched events are sent."
          items={targets.data}
          loading={targets.loading}
          error={targets.error}
          onRefresh={targets.reload}
          trackBy="Id"
          filterPlaceholder="Find targets"
          columns={columns}
          emptyTitle="No targets"
          emptyBody="Matched events go nowhere until you add a target."
          emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${rulePath(bus, name)}/edit`)}>Add target</Button>}
        />
      </SpaceBetween>
    </ContentLayout>
  );
}

function RuleCreate({ instance, model }: PageProps) {
  const [params] = useSearchParams();
  const bus = params.get('bus') ?? 'default';
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Rules', href: `${BASE}/rules?bus=${enc(bus)}` }, { text: 'Create rule', href: `${BASE}/rules/create` }]} title="Create rule" />}>
      <RuleEditor instance={instance} initialBus={bus} />
    </ContentLayout>
  );
}

function RuleEdit({ instance, model, bus, name }: PageProps & { bus: string; name: string }) {
  const { read } = useService(instance, 'eventbridge');
  const data = useAsync(async () => {
    const [rule, t] = await Promise.all([
      read<Rule>('DescribeRule', { Name: name, EventBusName: bus }),
      read<{ Targets?: Target[] }>('ListTargetsByRule', { Rule: name, EventBusName: bus }),
    ]);
    return { rule, targets: t.Targets ?? [] };
  }, [read, name, bus]);
  const trail = [{ text: 'Rules', href: `${BASE}/rules?bus=${enc(bus)}` }, { text: name, href: rulePath(bus, name) }, { text: 'Edit', href: `${rulePath(bus, name)}/edit` }];
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={trail} title={`Edit ${name}`} />}>
      {data.error ? <ErrorAlert error={data.error} onRetry={data.reload} />
        : !data.data ? <StatusIndicator type="loading">Loading</StatusIndicator>
          : <RuleEditor instance={instance} initialBus={bus} existing={data.data} />}
    </ContentLayout>
  );
}

function buildPattern(current: string, source: string, detailType: string): string {
  const parsed = parseJson(current);
  const base = !parsed.error && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value) ? { ...(parsed.value as Record<string, unknown>) } : {};
  const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
  if (list(source).length) base.source = list(source); else delete base.source;
  if (list(detailType).length) base['detail-type'] = list(detailType); else delete base['detail-type'];
  return JSON.stringify(base, null, 2);
}

function patternField(pattern: string, key: string): string {
  try {
    const v = (JSON.parse(pattern) as Record<string, unknown>)[key];
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : '';
  } catch { return ''; }
}

function RuleEditor({ instance, initialBus, existing }: { instance: Instance; initialBus: string; existing?: { rule: Rule; targets: Target[] } }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'eventbridge');
  const { notify } = useApp();
  const buses = useBuses(instance);
  const r = existing?.rule;
  const [name, setName] = useState(r?.Name ?? '');
  const [description, setDescription] = useState(r?.Description ?? '');
  const [bus, setBus] = useState(r?.EventBusName ?? initialBus);
  const [kind, setKind] = useState<'pattern' | 'schedule'>(r?.ScheduleExpression ? 'schedule' : 'pattern');
  const [enabled, setEnabled] = useState(r ? r.State !== 'DISABLED' : true);
  const initialPattern = r?.EventPattern ? prettyJsonText(r.EventPattern) : '{\n  "source": ["my.application"],\n  "detail-type": ["Order placed"]\n}';
  const [pattern, setPattern] = useState(initialPattern);
  const [source, setSource] = useState(() => patternField(initialPattern, 'source'));
  const [detailType, setDetailType] = useState(() => patternField(initialPattern, 'detail-type'));
  const [schedule, setSchedule] = useState(r?.ScheduleExpression ?? 'rate(5 minutes)');
  const [targets, setTargets] = useState<TargetDraft[]>(() => (existing ? existing.targets.map(draftFromTarget) : [emptyDraft()]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [testEvent, setTestEvent] = useState<string>();
  const [testResult, setTestResult] = useState<{ ok?: boolean; error?: string }>();

  const nameError = name && !RULE_NAME.test(name) ? 'Up to 64 characters: letters, numbers and . - _' : undefined;
  const patternError = kind === 'pattern' ? (!jsonIsObject(pattern) ? 'Enter a JSON object, like {"source": ["my.app"]}.' : undefined) : undefined;
  const scheduleError = kind === 'schedule' && !/^(rate|cron)\(.+\)$/.test(schedule.trim()) ? 'Use rate(5 minutes) or cron(0 12 * * ? *).' : undefined;
  const targetErrors = targets.map((t) => {
    if (!t.arn) return 'Choose a target.';
    if (targetNeedsRole(t.kind) && !t.role) return 'This target type needs a role that trusts events.amazonaws.com.';
    if (t.inputMode === 'constant' && parseJson(t.input).error) return 'Constant input must be valid JSON.';
    return undefined;
  });
  const valid = Boolean(name) && !nameError && !patternError && !scheduleError && targetErrors.every((e) => !e);

  const updateTarget = (key: string, patch: Partial<TargetDraft>) => setTargets((ts) => ts.map((t) => (t.key === key ? { ...t, ...patch } : t)));
  const sampleEvent = () => JSON.stringify({
    version: '0', id: '00000000-0000-0000-0000-000000000000', 'detail-type': detailType.split(',')[0]?.trim() || 'Example',
    source: source.split(',')[0]?.trim() || 'my.application', account: '000000000000',
    time: '2024-01-01T00:00:00Z', region: instance.region, resources: [], detail: {},
  }, null, 2);

  const test = async () => {
    setTestResult(undefined);
    try {
      const out = await read<{ Result: boolean }>('TestEventPattern', { EventPattern: pattern, Event: testEvent ?? sampleEvent() });
      setTestResult({ ok: out.Result });
    } catch (e) { setTestResult({ error: (e as Error).message }); }
  };

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await write('PutRule', {
        Name: name, EventBusName: bus, Description: description || undefined, State: enabled ? 'ENABLED' : 'DISABLED',
        EventPattern: kind === 'pattern' ? JSON.stringify(JSON.parse(pattern)) : undefined,
        ScheduleExpression: kind === 'schedule' ? schedule.trim() : undefined,
      });
      const removed = (existing?.targets ?? []).filter((t) => !targets.some((d) => d.Id === t.Id)).map((t) => t.Id);
      if (removed.length) await write('RemoveTargets', { Rule: name, EventBusName: bus, Ids: removed });
      if (targets.length) {
        const out = await write<{ FailedEntryCount?: number; FailedEntries?: Array<{ TargetId?: string; ErrorMessage?: string; ErrorCode?: string }> }>('PutTargets', {
          Rule: name, EventBusName: bus,
          Targets: targets.map((t) => ({
            ...t.extra, Id: t.Id, Arn: t.arn, RoleArn: t.role || undefined,
            Input: t.inputMode === 'constant' ? JSON.stringify(JSON.parse(t.input)) : undefined,
          })),
        });
        if (out.FailedEntryCount) throw new Error(`The rule was saved, but ${out.FailedEntryCount} target(s) failed: ${out.FailedEntries?.map((f) => `${f.TargetId}: ${f.ErrorMessage ?? f.ErrorCode}`).join('; ')}`);
      }
      notify({ type: 'success', content: existing ? `Saved rule ${name}` : `Created rule ${name}`, autoDismissMs: 4000 });
      navigate(rulePath(bus, name));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (valid) void submit(); }}>
      <Form errorText={error}
        actions={<SpaceBetween direction="horizontal" size="xs">
          <Button variant="link" formAction="none" onClick={() => navigate(existing ? rulePath(bus, name) : `${BASE}/rules?bus=${enc(bus)}`)}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!valid || readOnly} disabledReason={readOnly ? READ_ONLY_HINT : undefined}>{existing ? 'Save' : 'Create rule'}</Button>
        </SpaceBetween>}>
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={readOnly} />
          <Container header={<Header variant="h2">Rule detail</Header>}>
            <SpaceBetween size="l">
              <FormField label="Name" errorText={nameError} constraintText="Up to 64 characters: letters, numbers and . - _">
                <Input value={name} disabled={Boolean(existing)} onChange={(e) => setName(e.detail.value.trim())} placeholder="order-placed" autoFocus={!existing} ariaRequired />
              </FormField>
              <FormField label={<span>Description <i>- optional</i></span>}>
                <Input value={description} onChange={(e) => setDescription(e.detail.value)} />
              </FormField>
              <FormField label="Event bus">
                <BusSelect buses={buses.data} value={bus} disabled={Boolean(existing)} onChange={(v) => { setBus(v); if (v !== 'default') setKind('pattern'); }} />
              </FormField>
              <Toggle checked={enabled} onChange={(e) => setEnabled(e.detail.checked)} description="Disabled rules don't match events or run.">Enable the rule on the selected event bus</Toggle>
              <FormField label="Rule type">
                <Tiles value={kind} onChange={(e) => setKind(e.detail.value as 'pattern' | 'schedule')} columns={2} items={[
                  { value: 'pattern', label: 'Rule with an event pattern', description: 'Runs when an event matches the pattern.', disabled: Boolean(existing?.rule.ScheduleExpression) },
                  { value: 'schedule', label: 'Schedule', description: bus === 'default' ? 'Runs on a regular schedule. For one-time or time-zone aware schedules, use EventBridge Scheduler.' : 'Schedules only run on the default event bus.', disabled: bus !== 'default' || Boolean(existing && !existing.rule.ScheduleExpression) },
                ]} />
              </FormField>
            </SpaceBetween>
          </Container>

          {kind === 'pattern' ? (
            <Container header={<Header variant="h2" description="EventBridge matches each field in the pattern against the event. Arrays match any value.">Event pattern</Header>}>
              <SpaceBetween size="l">
                <ColumnLayout columns={3}>
                  <FormField label="Event source" description="Comma-separated, for example my.application.">
                    <Input value={source} onChange={(e) => setSource(e.detail.value)} placeholder="my.application" ariaLabel="Event source" />
                  </FormField>
                  <FormField label="Detail type" description="Comma-separated, for example Order placed.">
                    <Input value={detailType} onChange={(e) => setDetailType(e.detail.value)} placeholder="Order placed" ariaLabel="Detail type" />
                  </FormField>
                  <FormField label="Pattern builder" description="Writes these values into the pattern.">
                    <Button formAction="none" onClick={() => setPattern(buildPattern(pattern, source, detailType))}>Apply to pattern</Button>
                  </FormField>
                </ColumnLayout>
                <FormField label="Event pattern" stretch errorText={patternError}>
                  <JsonEditor value={pattern} onChange={setPattern} height={220} ariaLabel="Event pattern" />
                </FormField>
                <ExpandableSection headerText="Test the pattern" headerDescription="Runs TestEventPattern against a sample event.">
                  <SpaceBetween size="s">
                    <FormField label="Sample event" stretch>
                      <JsonEditor value={testEvent ?? sampleEvent()} onChange={setTestEvent} height={200} ariaLabel="Sample event" />
                    </FormField>
                    <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                      <Button formAction="none" disabled={Boolean(patternError)} onClick={() => void test()}>Test pattern</Button>
                      {testResult?.ok === true && <StatusIndicator type="success">The sample event matches the pattern.</StatusIndicator>}
                      {testResult?.ok === false && <StatusIndicator type="warning">The sample event doesn't match the pattern.</StatusIndicator>}
                      {testResult?.error && <StatusIndicator type="error">{testResult.error}</StatusIndicator>}
                    </SpaceBetween>
                  </SpaceBetween>
                </ExpandableSection>
              </SpaceBetween>
            </Container>
          ) : (
            <Container header={<Header variant="h2">Schedule pattern</Header>}>
              <FormField label="Schedule expression" errorText={scheduleError} description="rate(value unit) or cron(minutes hours day-of-month month day-of-week year), in UTC.">
                <Input value={schedule} onChange={(e) => setSchedule(e.detail.value)} placeholder="rate(5 minutes)" ariaLabel="Schedule expression" />
              </FormField>
            </Container>
          )}

          <Container header={<Header variant="h2" counter={`(${targets.length}/5)`} description="Up to five targets receive each matched event."
            actions={<Button formAction="none" iconName="add-plus" disabled={targets.length >= 5} onClick={() => setTargets((ts) => [...ts, emptyDraft()])}>Add another target</Button>}>Targets</Header>}>
            <SpaceBetween size="l">
              {targets.length === 0 && <Box color="text-body-secondary">No targets. Matched events aren't sent anywhere.</Box>}
              {targets.map((t, i) => (
                <Container key={t.key} header={<Header variant="h3" actions={<Button formAction="none" onClick={() => setTargets((ts) => ts.filter((x) => x.key !== t.key))}>Remove</Button>}>Target {i + 1}</Header>}>
                  <SpaceBetween size="m">
                    <TargetPicker instance={instance} kind={t.kind} onKindChange={(k) => updateTarget(t.key, { kind: k })} arn={t.arn} onArnChange={(arn) => updateTarget(t.key, { arn })}
                      errorText={t.arn ? undefined : targetErrors[i]} />
                    {(targetNeedsRole(t.kind) || t.role) && (
                      <RolePicker instance={instance} value={t.role} onChange={(role) => updateTarget(t.key, { role })} principal="events.amazonaws.com"
                        optional={!targetNeedsRole(t.kind)} errorText={t.arn && targetNeedsRole(t.kind) && !t.role ? targetErrors[i] : undefined}
                        description="EventBridge assumes this role to send events to the target." />
                    )}
                    <FormField label="Input to the target">
                      <RadioGroup value={t.inputMode} onChange={(e) => updateTarget(t.key, { inputMode: e.detail.value as 'event' | 'constant' })} items={[
                        { value: 'event', label: 'Matched event', description: 'The whole event is passed to the target.' },
                        { value: 'constant', label: 'Constant (JSON text)', description: 'The same JSON is sent every time.' },
                      ]} />
                    </FormField>
                    {t.inputMode === 'constant' && <JsonField label="Constant input" value={t.input} onChange={(v) => updateTarget(t.key, { input: v })} rows={5} objectOnly={false} />}
                  </SpaceBetween>
                </Container>
              ))}
            </SpaceBetween>
          </Container>
        </SpaceBetween>
      </Form>
    </form>
  );
}

// ---------- Send events ----------

interface SentEntry { key: string; time: string; bus: string; source: string; detailType: string; eventId?: string; errorCode?: string; errorMessage?: string }

function SendEvents({ instance, model }: PageProps) {
  const [params] = useSearchParams();
  const { write, readOnly } = useService(instance, 'eventbridge');
  const buses = useBuses(instance);
  const [bus, setBus] = useState(params.get('bus') ?? 'default');
  const [source, setSource] = useState('my.application');
  const [detailType, setDetailType] = useState('Order placed');
  const [detail, setDetail] = useState('{\n  "orderId": "1234",\n  "amount": 42\n}');
  const [resources, setResources] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState<SentEntry[]>([]);
  const detailOk = jsonIsObject(detail);
  const valid = Boolean(source.trim()) && Boolean(detailType.trim()) && detailOk;

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const out = await write<{ FailedEntryCount?: number; Entries?: Array<{ EventId?: string; ErrorCode?: string; ErrorMessage?: string }> }>('PutEvents', {
        Entries: [{
          EventBusName: bus, Source: source.trim(), DetailType: detailType.trim(), Detail: JSON.stringify(JSON.parse(detail)),
          Resources: resources.split('\n').map((x) => x.trim()).filter(Boolean),
        }],
      });
      const e = out.Entries?.[0] ?? {};
      const time = new Date().toISOString();
      setSent((prev) => [{ key: `${time}-${prev.length}`, time, bus, source: source.trim(), detailType: detailType.trim(), eventId: e.EventId, errorCode: e.ErrorCode, errorMessage: e.ErrorMessage }, ...prev]);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const columns: ListColumn<SentEntry>[] = [
    { id: 'result', header: 'Result', cell: (s) => (s.eventId ? <StatusIndicator type="success">Sent</StatusIndicator> : <StatusIndicator type="error">{s.errorCode ?? 'Failed'}</StatusIndicator>) },
    { id: 'id', header: 'Event ID', cell: (s) => (s.eventId ? <span className="es-mono">{s.eventId}</span> : s.errorMessage ?? '—') },
    { id: 'bus', header: 'Event bus', cell: (s) => s.bus },
    { id: 'source', header: 'Source', cell: (s) => s.source },
    { id: 'type', header: 'Detail type', cell: (s) => s.detailType },
    { id: 'time', header: 'Sent at', cell: (s) => formatDateTime(s.time) },
  ];

  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Send events', href: `${BASE}/send` }]} title="Send events" description="Sends a custom event with PutEvents. Rules on the bus route it to their targets." />}>
      <SpaceBetween size="l">
        <ReadOnlyAlert readOnly={readOnly} />
        <form onSubmit={(e) => { e.preventDefault(); if (valid) void submit(); }}>
          <Form errorText={error} actions={<Button variant="primary" loading={busy} disabled={!valid || readOnly} disabledReason={readOnly ? READ_ONLY_HINT : undefined}>Send</Button>}>
            <Container header={<Header variant="h2">Event entry</Header>}>
              <SpaceBetween size="l">
                <FormField label="Event bus"><BusSelect buses={buses.data} value={bus} onChange={setBus} /></FormField>
                <ColumnLayout columns={2}>
                  <FormField label="Event source" description="Identifies the sender, for example my.application.">
                    <Input value={source} onChange={(e) => setSource(e.detail.value)} ariaRequired />
                  </FormField>
                  <FormField label="Detail type" description="Describes the kind of event.">
                    <Input value={detailType} onChange={(e) => setDetailType(e.detail.value)} ariaRequired />
                  </FormField>
                </ColumnLayout>
                <FormField label="Event detail" description="A JSON object." stretch errorText={detail.trim() && !detailOk ? 'Enter a JSON object, like {"key": "value"}.' : undefined}>
                  <JsonEditor value={detail} onChange={setDetail} height={200} ariaLabel="Event detail" onRun={() => valid && void submit()} />
                </FormField>
                <FormField label={<span>Resources <i>- optional</i></span>} description="ARNs the event concerns, one per line." stretch>
                  <Textarea value={resources} onChange={(e) => setResources(e.detail.value)} rows={2} spellcheck={false} ariaLabel="Resources" />
                </FormField>
              </SpaceBetween>
            </Container>
          </Form>
        </form>
        {sent.length > 0 && (
          <ListTable<SentEntry> prefsKey="eventbridge.sent" title="Sent events" description="Events sent from this page since it was opened." items={sent} loading={false}
            trackBy="key" filterPlaceholder="Find sent events" columns={columns} emptyTitle="No events sent" />
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

// ---------- Archives and replays ----------

function ArchivesTable({ instance }: { instance: Instance }) {
  const navigate = useNavigate();
  const { readAll, write, readOnly } = useService(instance, 'eventbridge');
  const archives = useAsync(() => readAll<Archive>('ListArchives', {}, 'Archives'), [readAll]);
  const [selected, setSelected] = useState<Archive[]>([]);
  const [creating, setCreating] = useState(false);
  const [replaying, setReplaying] = useState<Archive>();
  const [confirmNode, confirm] = useConfirm();
  const one = selected.length === 1 ? selected[0] : undefined;
  const columns: ListColumn<Archive>[] = [
    { id: 'name', header: 'Name', sortingField: 'ArchiveName', cell: (a) => a.ArchiveName },
    { id: 'source', header: 'Source', cell: (a) => <InternalLink to={`${BASE}/buses/${enc(busNameFromArn(a.EventSourceArn))}`}>{busNameFromArn(a.EventSourceArn)}</InternalLink> },
    { id: 'state', header: 'Status', cell: (a) => <State state={a.State} /> },
    { id: 'events', header: 'Events', cell: (a) => formatNumber(a.EventCount ?? 0) },
    { id: 'size', header: 'Size', cell: (a) => formatBytes(a.SizeBytes ?? 0) },
    { id: 'retention', header: 'Retention', cell: (a) => (a.RetentionDays ? `${a.RetentionDays} days` : 'Indefinite') },
    { id: 'created', header: 'Creation time', sortingField: 'CreationTime', cell: (a) => formatDateTime(a.CreationTime) },
  ];
  return (
    <>
      {confirmNode}
      <ListTable<Archive>
        prefsKey="eventbridge.archives"
        title="Archives"
        description="Archives keep copies of events from a bus so you can replay them."
        items={archives.data}
        loading={archives.loading}
        error={archives.error}
        onRefresh={archives.reload}
        trackBy="ArchiveName"
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Find archives"
        getText={(a) => `${a.ArchiveName} ${a.EventSourceArn}`}
        columns={columns}
        emptyTitle="No archives"
        emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create archive</Button>}
        actions={<>
          <ButtonDropdown disabled={!one} items={[
            { id: 'replay', text: 'Start replay', disabled: readOnly, disabledReason: READ_ONLY_HINT },
            { id: 'delete', text: 'Delete', disabled: readOnly, disabledReason: READ_ONLY_HINT },
          ]} onItemClick={(e) => {
            if (!one) return;
            if (e.detail.id === 'replay') setReplaying(one);
            if (e.detail.id === 'delete') confirm({
              title: `Delete archive ${one.ArchiveName}?`, body: 'The archive and the events in it are deleted. You can\'t replay them afterwards.',
              onConfirm: async () => { await write('DeleteArchive', { ArchiveName: one.ArchiveName }, `Deleted archive ${one.ArchiveName}`); setSelected([]); archives.reload(); },
            });
          }}>Actions</ButtonDropdown>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create archive</Button>
        </>}
      />
      {creating && <CreateArchiveModal instance={instance} write={write} onClose={() => setCreating(false)} onDone={archives.reload} />}
      {replaying && <StartReplayModal archive={replaying} write={write} onClose={() => setReplaying(undefined)} onDone={() => navigate(`${BASE}/replays`)} />}
    </>
  );
}

function CreateArchiveModal({ instance, write, onClose, onDone }: { instance: Instance; write: Write; onClose(): void; onDone(): void }) {
  const buses = useBuses(instance);
  const [name, setName] = useState('');
  const [bus, setBus] = useState('default');
  const [description, setDescription] = useState('');
  const [retention, setRetention] = useState('0');
  const [pattern, setPattern] = useState('');
  const days = Number(retention);
  const nameError = name && !ARCHIVE_NAME.test(name) ? 'Up to 48 characters: letters, numbers and . - _' : undefined;
  const retentionError = !Number.isInteger(days) || days < 0 ? 'Whole days, or 0 to keep events indefinitely.' : undefined;
  const patternError = pattern.trim() && !jsonIsObject(pattern) ? 'Enter a JSON object, or leave empty to archive every event.' : undefined;
  const busArn = buses.data?.find((b) => b.Name === bus)?.Arn;
  return (
    <FormModal title="Create archive" submitLabel="Create archive" size="large" disabled={!name || !busArn || Boolean(nameError || retentionError || patternError)} onClose={onClose}
      onSubmit={async () => {
        await write('CreateArchive', {
          ArchiveName: name, EventSourceArn: busArn, Description: description || undefined, RetentionDays: days,
          EventPattern: pattern.trim() ? JSON.stringify(JSON.parse(pattern)) : undefined,
        }, `Created archive ${name}`);
        onDone();
      }}>
      <FormField label="Name" errorText={nameError}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired /></FormField>
      <FormField label={<span>Description <i>- optional</i></span>}><Input value={description} onChange={(e) => setDescription(e.detail.value)} /></FormField>
      <FormField label="Source event bus"><BusSelect buses={buses.data} value={bus} onChange={setBus} /></FormField>
      <FormField label="Retention period (days)" errorText={retentionError} description="0 keeps events indefinitely.">
        <Input type="number" value={retention} onChange={(e) => setRetention(e.detail.value)} />
      </FormField>
      <JsonField label="Event pattern - optional" description="Only matching events are archived. Leave empty to archive every event." value={pattern} onChange={setPattern} rows={5} />
    </FormModal>
  );
}

function StartReplayModal({ archive, write, onClose, onDone }: { archive: Archive; write: Write; onClose(): void; onDone(): void }) {
  const [name, setName] = useState(`${archive.ArchiveName}-replay`.slice(0, 64));
  const [start, setStart] = useState(archive.CreationTime ?? '');
  const [end, setEnd] = useState(() => new Date().toISOString());
  const nameError = name && !ARCHIVE_NAME.test(name) ? 'Up to 64 characters: letters, numbers and . - _' : undefined;
  const startError = start && Number.isNaN(Date.parse(start)) ? 'Use ISO 8601, for example 2024-05-01T12:00:00Z.' : undefined;
  const endError = end && (Number.isNaN(Date.parse(end)) ? 'Use ISO 8601, for example 2024-05-01T12:00:00Z.' : Date.parse(end) <= Date.parse(start) ? 'Must be after the start time.' : undefined);
  const archiveArn = archive.EventSourceArn.replace(/:event-bus\/.*$/, `:archive/${archive.ArchiveName}`);
  return (
    <FormModal title={`Start replay from ${archive.ArchiveName}`} submitLabel="Start replay" disabled={!name || !start || !end || Boolean(nameError || startError || endError)} onClose={onClose}
      description={`Archived events in the time range are sent again to ${busNameFromArn(archive.EventSourceArn)}.`}
      onSubmit={async () => {
        await write('StartReplay', {
          ReplayName: name, EventSourceArn: archiveArn, EventStartTime: new Date(start).toISOString(), EventEndTime: new Date(end).toISOString(),
          Destination: { Arn: archive.EventSourceArn },
        }, `Started replay ${name}`);
        onDone();
      }}>
      <FormField label="Replay name" errorText={nameError}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} ariaRequired /></FormField>
      <ColumnLayout columns={2}>
        <FormField label="Start time" errorText={startError}><Input value={start} onChange={(e) => setStart(e.detail.value.trim())} placeholder="2024-05-01T00:00:00Z" /></FormField>
        <FormField label="End time" errorText={endError}><Input value={end} onChange={(e) => setEnd(e.detail.value.trim())} placeholder="2024-05-02T00:00:00Z" /></FormField>
      </ColumnLayout>
    </FormModal>
  );
}

function ReplaysTable({ instance }: { instance: Instance }) {
  const { readAll, write, readOnly } = useService(instance, 'eventbridge');
  const replays = useAsync(() => readAll<Replay>('ListReplays', {}, 'Replays'), [readAll]);
  const [selected, setSelected] = useState<Replay[]>([]);
  const [confirmNode, confirm] = useConfirm();
  const active = (s?: string) => s === 'STARTING' || s === 'RUNNING';
  const anyActive = (replays.data ?? []).some((r) => active(r.State) || r.State === 'CANCELLING');
  useInterval(() => { if (!replays.loading) replays.reload(); }, anyActive ? 3000 : null);
  const one = selected.length === 1 ? selected[0] : undefined;
  const columns: ListColumn<Replay>[] = [
    { id: 'name', header: 'Name', sortingField: 'ReplayName', cell: (r) => r.ReplayName },
    { id: 'state', header: 'Status', cell: (r) => <State state={r.State} /> },
    { id: 'archive', header: 'Source archive', cell: (r) => r.EventSourceArn.split('archive/').pop() },
    { id: 'from', header: 'Event start time', cell: (r) => formatDateTime(r.EventStartTime) },
    { id: 'to', header: 'Event end time', cell: (r) => formatDateTime(r.EventEndTime) },
    { id: 'started', header: 'Replay start', sortingField: 'ReplayStartTime', cell: (r) => formatDateTime(r.ReplayStartTime) },
    { id: 'ended', header: 'Replay end', cell: (r) => (r.ReplayEndTime ? formatDateTime(r.ReplayEndTime) : '—'), hidden: true },
    { id: 'reason', header: 'Reason', cell: (r) => r.StateReason ?? '—', hidden: true },
  ];
  return (
    <>
      {confirmNode}
      <ListTable<Replay>
        prefsKey="eventbridge.replays"
        title="Replays"
        description="Start a replay from an archive."
        items={replays.data}
        loading={replays.loading}
        error={replays.error}
        onRefresh={replays.reload}
        trackBy="ReplayName"
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Find replays"
        getText={(r) => `${r.ReplayName} ${r.State}`}
        columns={columns}
        emptyTitle="No replays"
        emptyBody="Choose an archive on the Archives tab and start a replay."
        actions={
          <Button disabled={readOnly || !one || !active(one.State)} disabledReason={readOnly ? READ_ONLY_HINT : 'Only starting or running replays can be cancelled'} onClick={() => one && confirm({
            title: `Cancel replay ${one.ReplayName}?`, body: 'Events already replayed stay delivered. The rest are not sent.', confirmLabel: 'Cancel replay',
            onConfirm: async () => { await write('CancelReplay', { ReplayName: one.ReplayName }, `Cancelling replay ${one.ReplayName}`); replays.reload(); },
          })}>Cancel replay</Button>
        }
      />
    </>
  );
}

// ---------- Scheduler ----------

function useGroups(instance: Instance) {
  const { readAll } = useService(instance, 'scheduler');
  return useAsync(() => readAll<ScheduleGroup>('ListScheduleGroups', {}, 'ScheduleGroups'), [readAll]);
}

function scheduleUpdate(s: Schedule, patch: Partial<Schedule>): Record<string, unknown> {
  const merged = { ...s, ...patch };
  return {
    Name: merged.Name, GroupName: merged.GroupName, Description: merged.Description, ScheduleExpression: merged.ScheduleExpression,
    ScheduleExpressionTimezone: merged.ScheduleExpressionTimezone, StartDate: merged.StartDate, EndDate: merged.EndDate, State: merged.State,
    FlexibleTimeWindow: merged.FlexibleTimeWindow, Target: merged.Target, ActionAfterCompletion: merged.ActionAfterCompletion, KmsKeyArn: merged.KmsKeyArn,
  };
}

async function setScheduleState(read: ReturnType<typeof useService>['read'], write: Write, group: string, name: string, state: 'ENABLED' | 'DISABLED') {
  const s = await read<Schedule>('GetSchedule', { Name: name, GroupName: group });
  await write('UpdateSchedule', scheduleUpdate(s, { State: state }), `${state === 'ENABLED' ? 'Enabled' : 'Disabled'} schedule ${name}`);
}

function confirmDeleteSchedule(confirm: Confirm, write: Write, group: string, name: string, done: () => void) {
  confirm({
    title: `Delete schedule ${name}?`, body: 'The schedule stops invoking its target and is deleted.',
    onConfirm: async () => { await write('DeleteSchedule', { Name: name, GroupName: group }, `Deleted schedule ${name}`); done(); },
  });
}

function SchedulesTable({ instance }: { instance: Instance }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { read, readAll, write, readOnly } = useService(instance, 'scheduler');
  const groups = useGroups(instance);
  const group = params.get('group') ?? '';
  const schedules = useAsync(() => readAll<ScheduleSummary>('ListSchedules', { GroupName: group || undefined }, 'Schedules'), [readAll, group]);
  const [selected, setSelected] = useState<ScheduleSummary[]>([]);
  const [confirmNode, confirm] = useConfirm();
  const [error, setError] = useState<Error>();
  const one = selected.length === 1 ? selected[0] : undefined;
  const columns: ListColumn<ScheduleSummary>[] = [
    { id: 'name', header: 'Schedule name', sortingField: 'Name', cell: (s) => <InternalLink to={schedulePath(s.GroupName, s.Name)}>{s.Name}</InternalLink> },
    { id: 'group', header: 'Schedule group', sortingField: 'GroupName', cell: (s) => s.GroupName },
    { id: 'state', header: 'Status', sortingField: 'State', cell: (s) => <State state={s.State} /> },
    { id: 'targetType', header: 'Target type', cell: (s) => (s.Target ? targetKindLabel(s.Target.Arn) : '—') },
    { id: 'target', header: 'Target', cell: (s) => (s.Target ? <TargetLink arn={s.Target.Arn} /> : '—') },
    { id: 'modified', header: 'Last modified', sortingField: 'LastModificationDate', cell: (s) => formatDateTime(s.LastModificationDate) },
    { id: 'created', header: 'Creation date', sortingField: 'CreationDate', cell: (s) => formatDateTime(s.CreationDate), hidden: true },
    { id: 'arn', header: 'ARN', cell: (s) => <span className="es-mono">{s.Arn}</span>, hidden: true },
  ];
  const groupOptions = [{ value: '', label: 'All schedule groups' }, ...(groups.data ?? []).map((g) => ({ value: g.Name, label: g.Name }))];
  return (
    <SpaceBetween size="s">
      {confirmNode}
      {error && <ErrorAlert error={error} />}
      <ListTable<ScheduleSummary>
        prefsKey="scheduler.schedules"
        title="Schedules"
        description="EventBridge Scheduler invokes a target once or on a recurring schedule."
        items={schedules.data}
        loading={schedules.loading}
        error={schedules.error}
        onRefresh={schedules.reload}
        trackBy="Arn"
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Find schedules"
        getText={(s) => `${s.Name} ${s.GroupName} ${s.State} ${s.Target?.Arn ?? ''}`}
        columns={columns}
        filterSlot={<Select selectedOption={groupOptions.find((o) => o.value === group) ?? groupOptions[0]} options={groupOptions}
          onChange={(e) => { setParams(e.detail.selectedOption.value ? { group: e.detail.selectedOption.value } : {}, { replace: true }); setSelected([]); }} ariaLabel="Schedule group" />}
        emptyTitle="No schedules"
        emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/schedules/create${group ? `?group=${enc(group)}` : ''}`)}>Create schedule</Button>}
        actions={<>
          <ButtonDropdown disabled={!one} items={[
            { id: 'view', text: 'View details' },
            { id: 'enable', text: 'Enable', disabled: readOnly || one?.State === 'ENABLED', disabledReason: readOnly ? READ_ONLY_HINT : 'Already enabled' },
            { id: 'disable', text: 'Disable', disabled: readOnly || one?.State === 'DISABLED', disabledReason: readOnly ? READ_ONLY_HINT : 'Already disabled' },
            { id: 'edit', text: 'Edit', disabled: readOnly, disabledReason: READ_ONLY_HINT },
            { id: 'delete', text: 'Delete', disabled: readOnly, disabledReason: READ_ONLY_HINT },
          ]} onItemClick={(e) => {
            if (!one) return;
            const id = e.detail.id;
            if (id === 'view') navigate(schedulePath(one.GroupName, one.Name));
            if (id === 'edit') navigate(`${schedulePath(one.GroupName, one.Name)}/edit`);
            if (id === 'enable' || id === 'disable') {
              setError(undefined);
              setScheduleState(read, write, one.GroupName, one.Name, id === 'enable' ? 'ENABLED' : 'DISABLED').then(schedules.reload, (err: Error) => setError(err));
            }
            if (id === 'delete') confirmDeleteSchedule(confirm, write, one.GroupName, one.Name, () => { setSelected([]); schedules.reload(); });
          }}>Actions</ButtonDropdown>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/schedules/create${group ? `?group=${enc(group)}` : ''}`)}>Create schedule</Button>
        </>}
      />
    </SpaceBetween>
  );
}

function ScheduleGroupsTable({ instance }: { instance: Instance }) {
  const navigate = useNavigate();
  const { write, readOnly } = useService(instance, 'scheduler');
  const groups = useGroups(instance);
  const [selected, setSelected] = useState<ScheduleGroup[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const one = selected.length === 1 ? selected[0] : undefined;
  const columns: ListColumn<ScheduleGroup>[] = [
    { id: 'name', header: 'Name', sortingField: 'Name', cell: (g) => <InternalLink to={`${BASE}/schedules?group=${enc(g.Name)}`}>{g.Name}</InternalLink> },
    { id: 'state', header: 'Status', cell: (g) => <State state={g.State} /> },
    { id: 'created', header: 'Creation date', sortingField: 'CreationDate', cell: (g) => formatDateTime(g.CreationDate) },
    { id: 'modified', header: 'Last modified', sortingField: 'LastModificationDate', cell: (g) => formatDateTime(g.LastModificationDate) },
    { id: 'arn', header: 'ARN', cell: (g) => <span className="es-mono">{g.Arn}</span>, hidden: true },
  ];
  return (
    <>
      {confirmNode}
      <ListTable<ScheduleGroup>
        prefsKey="scheduler.groups"
        title="Schedule groups"
        description="Groups organize schedules. Every account has a default group."
        items={groups.data}
        loading={groups.loading}
        error={groups.error}
        onRefresh={groups.reload}
        trackBy="Name"
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Find schedule groups"
        getText={(g) => g.Name}
        columns={columns}
        emptyTitle="No schedule groups"
        actions={<>
          <ButtonDropdown disabled={!one} items={[
            { id: 'schedules', text: 'View schedules' },
            { id: 'delete', text: 'Delete', disabled: readOnly || one?.Name === 'default', disabledReason: readOnly ? READ_ONLY_HINT : 'The default group can\'t be deleted' },
          ]} onItemClick={(e) => {
            if (!one) return;
            if (e.detail.id === 'schedules') navigate(`${BASE}/schedules?group=${enc(one.Name)}`);
            if (e.detail.id === 'delete') confirm({
              title: `Delete schedule group ${one.Name}?`, body: 'Every schedule in the group is deleted too.',
              onConfirm: async () => { await write('DeleteScheduleGroup', { Name: one.Name }, `Deleted schedule group ${one.Name}`); setSelected([]); groups.reload(); },
            });
          }}>Actions</ButtonDropdown>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create schedule group</Button>
        </>}
      />
      {creating && <CreateGroupModal write={write} onClose={() => setCreating(false)} onDone={groups.reload} />}
    </>
  );
}

function CreateGroupModal({ write, onClose, onDone }: { write: Write; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const error = name && !SCHEDULE_NAME.test(name) ? 'Up to 64 characters: letters, numbers and . - _' : undefined;
  return (
    <FormModal title="Create schedule group" submitLabel="Create" disabled={!name || Boolean(error)} onClose={onClose}
      onSubmit={async () => { await write('CreateScheduleGroup', { Name: name }, `Created schedule group ${name}`); onDone(); }}>
      <FormField label="Name" errorText={error}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired /></FormField>
    </FormModal>
  );
}

function ScheduleDetail({ instance, model, group, name }: PageProps & { group: string; name: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'scheduler');
  const [confirmNode, confirm] = useConfirm();
  const [error, setError] = useState<Error>();
  const sched = useAsync(() => read<Schedule>('GetSchedule', { Name: name, GroupName: group }), [read, name, group]);
  const s = sched.data;
  const trail = [{ text: 'Schedules', href: `${BASE}/schedules` }, { text: name, href: schedulePath(group, name) }];
  const toggle = async () => {
    if (!s) return;
    setError(undefined);
    try {
      const state = s.State === 'ENABLED' ? 'DISABLED' : 'ENABLED';
      await write('UpdateSchedule', scheduleUpdate(s, { State: state }), `${state === 'ENABLED' ? 'Enabled' : 'Disabled'} schedule ${name}`);
      sched.reload();
    } catch (e) { setError(e as Error); }
  };
  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={trail} title={name} description={s?.Description}
        actions={<>
          <Button disabled={readOnly || !s} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirmDeleteSchedule(confirm, write, group, name, () => navigate(`${BASE}/schedules`))}>Delete</Button>
          <Button disabled={readOnly || !s} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => void toggle()}>{s?.State === 'ENABLED' ? 'Disable' : 'Enable'}</Button>
          <Button variant="primary" disabled={readOnly || !s} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => navigate(`${schedulePath(group, name)}/edit`)}>Edit</Button>
        </>} />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        <ReadOnlyAlert readOnly={readOnly} />
        {error && <ErrorAlert error={error} />}
        {sched.error && <ErrorAlert error={sched.error} onRetry={sched.reload} />}
        {s && (
          <Container header={<Header variant="h2">Schedule detail</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Status', value: <State state={s.State} /> },
              { label: 'Schedule group', value: <InternalLink to={`${BASE}/schedules?group=${enc(s.GroupName)}`}>{s.GroupName}</InternalLink> },
              { label: 'Schedule expression', value: <span className="es-mono">{s.ScheduleExpression}</span> },
              { label: 'Time zone', value: s.ScheduleExpressionTimezone ?? 'UTC' },
              { label: 'Flexible time window', value: s.FlexibleTimeWindow.Mode === 'FLEXIBLE' ? `${s.FlexibleTimeWindow.MaximumWindowInMinutes} minutes` : 'Off' },
              { label: 'Action after completion', value: s.ActionAfterCompletion === 'DELETE' ? 'Delete' : 'None' },
              { label: 'Start date', value: s.StartDate ? formatDateTime(s.StartDate) : '—' },
              { label: 'End date', value: s.EndDate ? formatDateTime(s.EndDate) : '—' },
              { label: 'ARN', value: <span className="es-mono">{s.Arn}</span> },
              { label: 'Creation date', value: formatDateTime(s.CreationDate) },
              { label: 'Last modified', value: formatDateTime(s.LastModificationDate) },
            ]} />
          </Container>
        )}
        {s && (
          <Container header={<Header variant="h2">Target</Header>}>
            <SpaceBetween size="m">
              <KeyValuePairs columns={3} items={[
                { label: 'Target type', value: targetKindLabel(s.Target.Arn) },
                { label: 'Target', value: <TargetLink arn={s.Target.Arn} /> },
                { label: 'Execution role', value: <span className="es-mono">{s.Target.RoleArn}</span> },
                { label: 'Retry attempts', value: String(s.Target.RetryPolicy?.MaximumRetryAttempts ?? 185) },
                { label: 'Maximum event age', value: `${Math.round((s.Target.RetryPolicy?.MaximumEventAgeInSeconds ?? 86400) / 3600)} hours` },
                { label: 'Dead-letter queue', value: s.Target.DeadLetterConfig?.Arn ? <TargetLink arn={s.Target.DeadLetterConfig.Arn} /> : 'None' },
              ]} />
              <FormField label="Input" stretch>
                {s.Target.Input !== undefined ? <Code content={prettyJsonText(s.Target.Input)} language="json" label="Target input" /> : <Box color="text-body-secondary">No input.</Box>}
              </FormField>
            </SpaceBetween>
          </Container>
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

function ScheduleCreate({ instance, model }: PageProps) {
  const [params] = useSearchParams();
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Schedules', href: `${BASE}/schedules` }, { text: 'Create schedule', href: `${BASE}/schedules/create` }]} title="Create schedule" />}>
      <ScheduleEditor instance={instance} initialGroup={params.get('group') ?? 'default'} />
    </ContentLayout>
  );
}

function ScheduleEdit({ instance, model, group, name }: PageProps & { group: string; name: string }) {
  const { read } = useService(instance, 'scheduler');
  const sched = useAsync(() => read<Schedule>('GetSchedule', { Name: name, GroupName: group }), [read, name, group]);
  const trail = [{ text: 'Schedules', href: `${BASE}/schedules` }, { text: name, href: schedulePath(group, name) }, { text: 'Edit', href: `${schedulePath(group, name)}/edit` }];
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={trail} title={`Edit ${name}`} />}>
      {sched.error ? <ErrorAlert error={sched.error} onRetry={sched.reload} />
        : !sched.data ? <StatusIndicator type="loading">Loading</StatusIndicator>
          : <ScheduleEditor instance={instance} initialGroup={group} existing={sched.data} />}
    </ContentLayout>
  );
}

const WINDOWS = [
  { value: '0', label: 'Off' }, { value: '1', label: '1 minute' }, { value: '5', label: '5 minutes' }, { value: '10', label: '10 minutes' },
  { value: '15', label: '15 minutes' }, { value: '30', label: '30 minutes' }, { value: '60', label: '1 hour' }, { value: '120', label: '2 hours' },
  { value: '240', label: '4 hours' },
];
const RATE_UNITS = [{ value: 'minutes', label: 'Minutes' }, { value: 'hours', label: 'Hours' }, { value: 'days', label: 'Days' }];

function timeZones(): string[] {
  try { return ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')]; } catch { return ['UTC']; }
}

interface ParsedExpression { pattern: 'recurring' | 'once'; recurring: 'rate' | 'cron'; rateValue: string; rateUnit: string; cron: string; date: string; time: string }

function parseExpression(expr?: string): ParsedExpression {
  const out: ParsedExpression = { pattern: 'recurring', recurring: 'rate', rateValue: '5', rateUnit: 'minutes', cron: '0 12 * * ? *', date: '', time: '12:00:00' };
  if (!expr) return out;
  let m = /^rate\((\d+)\s+(minute|minutes|hour|hours|day|days)\)$/.exec(expr);
  if (m) return { ...out, rateValue: m[1], rateUnit: m[2].endsWith('s') ? m[2] : `${m[2]}s` };
  m = /^cron\((.+)\)$/.exec(expr);
  if (m) return { ...out, recurring: 'cron', cron: m[1] };
  m = /^at\((\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})\)$/.exec(expr);
  if (m) return { ...out, pattern: 'once', date: m[1], time: m[2] };
  return { ...out, recurring: 'cron', cron: expr };
}

function ScheduleEditor({ instance, initialGroup, existing }: { instance: Instance; initialGroup: string; existing?: Schedule }) {
  const navigate = useNavigate();
  const { write, readOnly } = useService(instance, 'scheduler');
  const groups = useGroups(instance);
  const initial = useMemo(() => parseExpression(existing?.ScheduleExpression), [existing]);
  const zones = useMemo(() => timeZones().map((z) => ({ value: z })), []);
  const [name, setName] = useState(existing?.Name ?? '');
  const [description, setDescription] = useState(existing?.Description ?? '');
  const [group, setGroup] = useState(existing?.GroupName ?? initialGroup);
  const [pattern, setPattern] = useState(initial.pattern);
  const [recurring, setRecurring] = useState(initial.recurring);
  const [rateValue, setRateValue] = useState(initial.rateValue);
  const [rateUnit, setRateUnit] = useState(initial.rateUnit);
  const [cron, setCron] = useState(initial.cron);
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [timezone, setTimezone] = useState(existing?.ScheduleExpressionTimezone ?? 'UTC');
  const [windowMin, setWindowMin] = useState(existing?.FlexibleTimeWindow.Mode === 'FLEXIBLE' ? String(existing.FlexibleTimeWindow.MaximumWindowInMinutes ?? 15) : '0');
  const [enabled, setEnabled] = useState(existing ? existing.State === 'ENABLED' : true);
  const [afterCompletion, setAfterCompletion] = useState<'NONE' | 'DELETE'>(existing?.ActionAfterCompletion ?? 'NONE');
  const [kind, setKind] = useState<TargetKind>(existing ? targetKindOf(existing.Target.Arn) : 'lambda');
  const [arn, setArn] = useState(existing?.Target.Arn ?? '');
  const [role, setRole] = useState(existing?.Target.RoleArn ?? '');
  const [input, setInput] = useState(existing?.Target.Input !== undefined ? prettyJsonText(existing.Target.Input) : '{}');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const rateN = Number(rateValue);
  const unit = rateN === 1 ? rateUnit.replace(/s$/, '') : rateUnit;
  const expression = pattern === 'once' ? `at(${date}T${time || '00:00:00'})` : recurring === 'rate' ? `rate(${rateValue} ${unit})` : `cron(${cron.trim()})`;
  const nameError = name && !SCHEDULE_NAME.test(name) ? 'Up to 64 characters: letters, numbers and . - _' : undefined;
  const rateError = pattern === 'recurring' && recurring === 'rate' && (!Number.isInteger(rateN) || rateN < 1) ? 'A whole number of 1 or more.' : undefined;
  const cronError = pattern === 'recurring' && recurring === 'cron' && cron.trim().split(/\s+/).length !== 6 ? 'Six fields: minutes hours day-of-month month day-of-week year.' : undefined;
  const dateError = pattern === 'once' && !/^\d{4}-\d{2}-\d{2}$/.test(date) ? 'Choose a date.' : undefined;
  const inputError = input.trim() && parseJson(input).error ? 'Enter valid JSON, or leave empty.' : undefined;
  const valid = Boolean(name) && !nameError && !rateError && !cronError && !dateError && !inputError && Boolean(arn) && Boolean(role);

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const window = Number(windowMin);
      const body = {
        Name: name, GroupName: group, Description: description || undefined, ScheduleExpression: expression, ScheduleExpressionTimezone: timezone || undefined,
        State: enabled ? 'ENABLED' : 'DISABLED',
        FlexibleTimeWindow: window ? { Mode: 'FLEXIBLE', MaximumWindowInMinutes: window } : { Mode: 'OFF' },
        Target: {
          ...(existing && existing.Target.Arn === arn ? existing.Target : {}),
          Arn: arn, RoleArn: role, Input: input.trim() ? input : undefined,
        },
        ActionAfterCompletion: pattern === 'once' ? afterCompletion : 'NONE',
        StartDate: existing?.StartDate, EndDate: existing?.EndDate, KmsKeyArn: existing?.KmsKeyArn,
      };
      await write(existing ? 'UpdateSchedule' : 'CreateSchedule', body, existing ? `Saved schedule ${name}` : `Created schedule ${name}`);
      navigate(schedulePath(group, name));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (valid) void submit(); }}>
      <Form errorText={error}
        actions={<SpaceBetween direction="horizontal" size="xs">
          <Button variant="link" formAction="none" onClick={() => navigate(existing ? schedulePath(group, name) : `${BASE}/schedules`)}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!valid || readOnly} disabledReason={readOnly ? READ_ONLY_HINT : undefined}>{existing ? 'Save' : 'Create schedule'}</Button>
        </SpaceBetween>}>
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={readOnly} />
          <Container header={<Header variant="h2">Schedule name and description</Header>}>
            <SpaceBetween size="l">
              <FormField label="Schedule name" errorText={nameError} constraintText="Up to 64 characters: letters, numbers and . - _">
                <Input value={name} disabled={Boolean(existing)} onChange={(e) => setName(e.detail.value.trim())} placeholder="nightly-report" autoFocus={!existing} ariaRequired />
              </FormField>
              <FormField label={<span>Description <i>- optional</i></span>}>
                <Input value={description} onChange={(e) => setDescription(e.detail.value)} />
              </FormField>
              <FormField label="Schedule group">
                <Select disabled={Boolean(existing)} selectedOption={{ value: group, label: group }}
                  options={(groups.data ?? []).map((g) => ({ value: g.Name, label: g.Name }))} statusType={groups.loading ? 'loading' : 'finished'}
                  onChange={(e) => setGroup(e.detail.selectedOption.value ?? 'default')} ariaLabel="Schedule group" />
              </FormField>
            </SpaceBetween>
          </Container>

          <Container header={<Header variant="h2">Schedule pattern</Header>}>
            <SpaceBetween size="l">
              <FormField label="Occurrence">
                <Tiles value={pattern} onChange={(e) => setPattern(e.detail.value as 'recurring' | 'once')} columns={2} items={[
                  { value: 'once', label: 'One-time schedule', description: 'Runs once at a date and time.' },
                  { value: 'recurring', label: 'Recurring schedule', description: 'Runs at a regular rate or on a cron expression.' },
                ]} />
              </FormField>
              {pattern === 'once' ? (
                <ColumnLayout columns={2}>
                  <FormField label="Date" errorText={date ? dateError : undefined}>
                    <DatePicker value={date} onChange={(e) => setDate(e.detail.value)} placeholder="YYYY/MM/DD" ariaLabel="Date" />
                  </FormField>
                  <FormField label="Time" description="24-hour hh:mm:ss.">
                    <TimeInput value={time} onChange={(e) => setTime(e.detail.value)} format="hh:mm:ss" placeholder="hh:mm:ss" ariaLabel="Time" />
                  </FormField>
                </ColumnLayout>
              ) : (
                <SpaceBetween size="m">
                  <SegmentedControl selectedId={recurring} onChange={(e) => setRecurring(e.detail.selectedId as 'rate' | 'cron')} label="Schedule type"
                    options={[{ id: 'rate', text: 'Rate-based' }, { id: 'cron', text: 'Cron-based' }]} />
                  {recurring === 'rate' ? (
                    <FormField label="Rate expression" errorText={rateError} description="Runs every value units, starting when the schedule is created.">
                      <SpaceBetween direction="horizontal" size="xs">
                        <Input type="number" value={rateValue} onChange={(e) => setRateValue(e.detail.value)} ariaLabel="Rate value" />
                        <Select selectedOption={RATE_UNITS.find((u) => u.value === rateUnit) ?? RATE_UNITS[0]} options={RATE_UNITS}
                          onChange={(e) => setRateUnit(e.detail.selectedOption.value ?? 'minutes')} ariaLabel="Rate unit" />
                      </SpaceBetween>
                    </FormField>
                  ) : (
                    <FormField label="Cron expression" errorText={cronError} description="minutes hours day-of-month month day-of-week year, for example 0 12 * * ? * for noon every day.">
                      <Input value={cron} onChange={(e) => setCron(e.detail.value)} ariaLabel="Cron expression" />
                    </FormField>
                  )}
                </SpaceBetween>
              )}
              <ColumnLayout columns={2}>
                <FormField label="Time zone">
                  <Autosuggest value={timezone} onChange={(e) => setTimezone(e.detail.value)} options={zones} enteredTextLabel={(v) => `Use: ${v}`} ariaLabel="Time zone" empty="No matching time zones" />
                </FormField>
                <FormField label="Flexible time window" description="Invokes the target at any point within the window.">
                  <Select selectedOption={WINDOWS.find((w) => w.value === windowMin) ?? WINDOWS[0]} options={WINDOWS} onChange={(e) => setWindowMin(e.detail.selectedOption.value ?? '0')} ariaLabel="Flexible time window" />
                </FormField>
              </ColumnLayout>
              <Box fontSize="body-s" color="text-body-secondary">Expression: <span className="es-mono">{expression}</span></Box>
            </SpaceBetween>
          </Container>

          <Container header={<Header variant="h2">Target</Header>}>
            <SpaceBetween size="l">
              <TargetPicker instance={instance} kind={kind} onKindChange={setKind} arn={arn} onArnChange={setArn} />
              <JsonField label="Input - optional" description="JSON sent to the target on every invocation." value={input} onChange={setInput} rows={6} objectOnly={false} />
              <RolePicker instance={instance} value={role} onChange={setRole} principal="scheduler.amazonaws.com"
                description="EventBridge Scheduler assumes this role to invoke the target. It must trust scheduler.amazonaws.com." />
            </SpaceBetween>
          </Container>

          <Container header={<Header variant="h2">Settings</Header>}>
            <SpaceBetween size="l">
              <Toggle checked={enabled} onChange={(e) => setEnabled(e.detail.checked)}>Enable schedule</Toggle>
              {pattern === 'once' && (
                <FormField label="Action after schedule completion">
                  <RadioGroup value={afterCompletion} onChange={(e) => setAfterCompletion(e.detail.value as 'NONE' | 'DELETE')} items={[
                    { value: 'NONE', label: 'None', description: 'Keep the schedule after it runs.' },
                    { value: 'DELETE', label: 'Delete', description: 'Delete the schedule after it runs.' },
                  ]} />
                </FormField>
              )}
              {existing && <Alert type="info">Retry policy, dead-letter queue and other target settings are kept as they are.</Alert>}
            </SpaceBetween>
          </Container>
        </SpaceBetween>
      </Form>
    </form>
  );
}
