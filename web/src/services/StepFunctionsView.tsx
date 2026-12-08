import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Grid from '@cloudscape-design/components/grid';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Modal from '@cloudscape-design/components/modal';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator, { type StatusIndicatorProps } from '@cloudscape-design/components/status-indicator';
import Tabs from '@cloudscape-design/components/tabs';
import Tiles from '@cloudscape-design/components/tiles';
import Toggle from '@cloudscape-design/components/toggle';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { READ_ONLY_HINT, ReadOnlyAlert, parseJson } from './_shared';
import { ListTable, RolePicker, StateGraph, parseMachine, prettyJsonText, type ListColumn, type StateRunStatus } from './_events';
import { Code, EmptyState, ErrorAlert, InternalLink, JsonCode, useConfirm } from '../components/common';
import { JsonEditor } from '../components/JsonEditor';
import { useAsync, useInterval, useLocalStorage, useNow } from '../lib/hooks';
import { formatDateTime, formatMs } from '../lib/format';

type Instance = ServiceViewProps['instance'];
type Write = ReturnType<typeof useService>['write'];

interface MachineSummary { stateMachineArn: string; name: string; type: 'STANDARD' | 'EXPRESS'; creationDate?: string }
interface Machine extends MachineSummary {
  status?: string;
  definition: string;
  roleArn: string;
  description?: string;
  revisionId?: string;
  loggingConfiguration?: { level?: string; includeExecutionData?: boolean };
  tracingConfiguration?: { enabled?: boolean };
  encryptionConfiguration?: { type?: string };
}
interface ExecutionItem { executionArn: string; name: string; status: string; startDate?: string; stopDate?: string; redriveCount?: number }
interface Execution extends ExecutionItem {
  stateMachineArn: string;
  input?: string;
  output?: string;
  error?: string;
  cause?: string;
  redriveStatus?: string;
}
interface HistoryEvent {
  id: number;
  previousEventId?: number;
  type: string;
  timestamp: string;
  [details: string]: unknown;
}

const NAME_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'TIMED_OUT', 'ABORTED', 'PENDING_REDRIVE'];

const HELLO_WORLD = `{
  "Comment": "A Hello World example using Pass, Wait and Choice states",
  "StartAt": "Hello",
  "States": {
    "Hello": {
      "Type": "Pass",
      "Result": { "greeting": "Hello" },
      "Next": "Wait 3 seconds"
    },
    "Wait 3 seconds": {
      "Type": "Wait",
      "Seconds": 3,
      "Next": "Is it hello?"
    },
    "Is it hello?": {
      "Type": "Choice",
      "Choices": [
        { "Variable": "$.greeting", "StringEquals": "Hello", "Next": "World" }
      ],
      "Default": "Fail"
    },
    "World": {
      "Type": "Pass",
      "Result": "Hello, World!",
      "End": true
    },
    "Fail": {
      "Type": "Fail",
      "Error": "NotHello",
      "Cause": "The greeting was not Hello."
    }
  }
}`;

function execStatusType(s?: string): StatusIndicatorProps.Type {
  switch (s) {
    case 'RUNNING': return 'in-progress';
    case 'SUCCEEDED': return 'success';
    case 'FAILED': case 'TIMED_OUT': return 'error';
    case 'ABORTED': return 'stopped';
    case 'PENDING_REDRIVE': return 'pending';
    default: return 'info';
  }
}

function statusLabel(s?: string): string {
  if (!s) return 'Unknown';
  const t = s.replace(/_/g, ' ').toLowerCase();
  return t[0].toUpperCase() + t.slice(1);
}

function ExecStatus({ status }: { status?: string }) {
  return <StatusIndicator type={execStatusType(status)}>{statusLabel(status)}</StatusIndicator>;
}

function typeLabel(t?: string) {
  return t === 'EXPRESS' ? 'Express' : 'Standard';
}

function durationText(start?: string, stop?: string, now?: number): string {
  if (!start) return '—';
  const end = stop ? Date.parse(stop) : now;
  if (end === undefined) return '—';
  return formatMs(Math.max(0, end - Date.parse(start)));
}

function machinePath(name: string) {
  return `/services/sfn/${encodeURIComponent(name)}`;
}

export default function StepFunctionsView({ instance, model, subpath }: ServiceViewProps) {
  const parts = subpath.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  if (parts.length === 0) return <StateMachines instance={instance} model={model} />;
  if (parts[0] === 'create' && parts.length === 1) return <CreateMachine instance={instance} model={model} />;
  if (parts[1] === 'edit') return <EditMachine instance={instance} model={model} name={parts[0]} />;
  if (parts[1] === 'executions' && parts[2]) return <ExecutionDetail instance={instance} model={model} name={parts[0]} execution={parts[2]} />;
  return <MachineDetail instance={instance} model={model} name={parts[0]} />;
}

type PageProps = Omit<ServiceViewProps, 'subpath'>;

/** Resolves a state machine by name and describes it. */
function useMachine(instance: Instance, name: string) {
  const { read, readAll } = useService(instance, 'sfn');
  return useAsync(async () => {
    const all = await readAll<MachineSummary>('ListStateMachines', {}, 'stateMachines', 'nextToken');
    const found = all.find((m) => m.name === name);
    if (!found) throw new Error(`State machine ${name} was not found.`);
    return read<Machine>('DescribeStateMachine', { stateMachineArn: found.stateMachineArn });
  }, [read, readAll, name]);
}

// ---------- List ----------

function StateMachines({ instance, model }: PageProps) {
  const navigate = useNavigate();
  const { readAll, write, readOnly } = useService(instance, 'sfn');
  const [selected, setSelected] = useState<MachineSummary[]>([]);
  const [starting, setStarting] = useState<MachineSummary>();
  const [confirmNode, confirm] = useConfirm();
  const machines = useAsync(() => readAll<MachineSummary>('ListStateMachines', {}, 'stateMachines', 'nextToken'), [readAll]);
  const one = selected.length === 1 ? selected[0] : undefined;

  const columns: ListColumn<MachineSummary>[] = [
    { id: 'name', header: 'Name', sortingField: 'name', cell: (m) => <InternalLink to={machinePath(m.name)}>{m.name}</InternalLink> },
    { id: 'type', header: 'Type', sortingField: 'type', cell: (m) => typeLabel(m.type) },
    { id: 'created', header: 'Creation date', sortingField: 'creationDate', cell: (m) => formatDateTime(m.creationDate) },
    { id: 'arn', header: 'ARN', cell: (m) => <span className="es-mono">{m.stateMachineArn}</span>, hidden: true },
  ];

  return (
    <ContentLayout header={<ServiceHeader model={model} description="State machines and their executions in this emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ListTable<MachineSummary>
          prefsKey="sfn.machines"
          title="State machines"
          items={machines.data}
          loading={machines.loading}
          error={machines.error}
          onRefresh={machines.reload}
          trackBy="stateMachineArn"
          selectionType="single"
          selectedItems={selected}
          onSelectionChange={setSelected}
          filterPlaceholder="Find state machines"
          getText={(m) => `${m.name} ${m.type}`}
          columns={columns}
          emptyTitle="No state machines"
          emptyBody="Create one here or deploy it with your usual tooling."
          emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate('/services/sfn/create')}>Create state machine</Button>}
          actions={
            <>
              <ButtonDropdown
                disabled={!one}
                items={[
                  { id: 'start', text: 'Start execution', disabled: readOnly, disabledReason: READ_ONLY_HINT },
                  { id: 'view', text: 'View details' },
                  { id: 'edit', text: 'Edit', disabled: readOnly, disabledReason: READ_ONLY_HINT },
                  { id: 'delete', text: 'Delete', disabled: readOnly, disabledReason: READ_ONLY_HINT },
                ]}
                onItemClick={(e) => {
                  if (!one) return;
                  if (e.detail.id === 'start') setStarting(one);
                  if (e.detail.id === 'view') navigate(machinePath(one.name));
                  if (e.detail.id === 'edit') navigate(`${machinePath(one.name)}/edit`);
                  if (e.detail.id === 'delete') confirm({
                    title: `Delete state machine ${one.name}?`,
                    body: 'The state machine is deleted. Its executions and their history are no longer available.',
                    onConfirm: async () => { await write('DeleteStateMachine', { stateMachineArn: one.stateMachineArn }, `Deleted state machine ${one.name}`); setSelected([]); machines.reload(); },
                  });
                }}
              >Actions</ButtonDropdown>
              <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate('/services/sfn/create')}>Create state machine</Button>
            </>
          }
        />
        {starting && <StartExecutionModal machine={starting} write={write} onClose={() => setStarting(undefined)}
          onStarted={(arn) => navigate(`${machinePath(starting.name)}/executions/${encodeURIComponent(arn.split(':').pop() ?? '')}`)} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

// ---------- Create / edit ----------

function DefinitionEditor({ instance, definition, onChange }: { instance: Instance; definition: string; onChange(v: string): void }) {
  const { read } = useService(instance, 'sfn');
  const [validating, setValidating] = useState(false);
  const [result, setResult] = useState<{ result: string; diagnostics?: Array<{ severity: string; code: string; message: string; location?: string }> }>();
  const [error, setError] = useState<Error>();
  const machine = useMemo(() => parseMachine(definition), [definition]);
  const parsed = parseJson(definition);

  const validate = async () => {
    setValidating(true);
    setError(undefined);
    try { setResult(await read('ValidateStateMachineDefinition', { definition })); } catch (e) { setError(e as Error); } finally { setValidating(false); }
  };

  return (
    <Container header={
      <Header variant="h2" description="Amazon States Language (ASL) JSON. The preview updates as you type."
        actions={<SpaceBetween direction="horizontal" size="xs">
          <Button onClick={() => { onChange(HELLO_WORLD); setResult(undefined); }}>Use Hello World template</Button>
          <Button loading={validating} disabled={Boolean(parsed.error)} onClick={() => void validate()}>Validate</Button>
        </SpaceBetween>}>
        Definition
      </Header>
    }>
      <SpaceBetween size="m">
        {error && <ErrorAlert header="Validation failed to run" error={error} />}
        {result && (result.result === 'OK'
          ? <Alert type="success" dismissible onDismiss={() => setResult(undefined)}>The definition is valid.</Alert>
          : <Alert type="error" header="The definition has problems" dismissible onDismiss={() => setResult(undefined)}>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {(result.diagnostics ?? []).map((d, i) => <li key={i}><b>{d.code}</b>: {d.message}{d.location ? ` (at ${d.location})` : ''}</li>)}
            </ul>
          </Alert>)}
        <Grid gridDefinition={[{ colspan: { default: 12, l: 7 } }, { colspan: { default: 12, l: 5 } }]}>
          <FormField label="Definition JSON" stretch errorText={definition.trim() ? parsed.error : 'Enter a definition.'}>
            <JsonEditor value={definition} onChange={onChange} height={420} ariaLabel="State machine definition" />
          </FormField>
          <FormField label="Preview" stretch>
            {machine ? <StateGraph machine={machine} /> : <Box color="text-body-secondary">Enter a JSON definition with States to see a preview.</Box>}
          </FormField>
        </Grid>
      </SpaceBetween>
    </Container>
  );
}

function CreateMachine({ instance, model }: PageProps) {
  const navigate = useNavigate();
  const { write, readOnly } = useService(instance, 'sfn');
  const [name, setName] = useState('');
  const [type, setType] = useState<'STANDARD' | 'EXPRESS'>('STANDARD');
  const [role, setRole] = useState('');
  const [definition, setDefinition] = useState(HELLO_WORLD);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const nameError = name && !NAME_RE.test(name) ? 'Up to 80 characters: letters, numbers, hyphens and underscores.' : undefined;
  const valid = Boolean(name) && !nameError && Boolean(role) && !parseJson(definition).error;

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await write('CreateStateMachine', { name, type, roleArn: role, definition }, `Created state machine ${name}`);
      navigate(machinePath(name));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Create state machine', href: '/services/sfn/create' }]} title="Create state machine" />}>
      <form onSubmit={(e) => { e.preventDefault(); if (valid) void submit(); }}>
        <Form errorText={error}
          actions={<SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" formAction="none" onClick={() => navigate('/services/sfn')}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!valid || readOnly} disabledReason={readOnly ? READ_ONLY_HINT : undefined}>Create state machine</Button>
          </SpaceBetween>}>
          <SpaceBetween size="l">
            <ReadOnlyAlert readOnly={readOnly} />
            <Container header={<Header variant="h2">Details</Header>}>
              <SpaceBetween size="l">
                <FormField label="State machine name" errorText={nameError} constraintText="Up to 80 characters: letters, numbers, hyphens and underscores.">
                  <Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="MyStateMachine" autoFocus ariaRequired />
                </FormField>
                <FormField label="Type" description="The type can't be changed after creation.">
                  <Tiles value={type} onChange={(e) => setType(e.detail.value as 'STANDARD' | 'EXPRESS')} columns={2} items={[
                    { value: 'STANDARD', label: 'Standard', description: 'Durable, auditable workflows that run for up to a year. Execution history is kept.' },
                    { value: 'EXPRESS', label: 'Express', description: 'High-volume, short workflows (up to 5 minutes). Start them synchronously.' },
                  ]} />
                </FormField>
                <RolePicker instance={instance} value={role} onChange={setRole} principal="states.amazonaws.com"
                  description="Step Functions assumes this role to call other services." />
              </SpaceBetween>
            </Container>
            <DefinitionEditor instance={instance} definition={definition} onChange={setDefinition} />
          </SpaceBetween>
        </Form>
      </form>
    </ContentLayout>
  );
}

function EditMachine({ instance, model, name }: PageProps & { name: string }) {
  const machine = useMachine(instance, name);
  const trail = [{ text: name, href: machinePath(name) }, { text: 'Edit', href: `${machinePath(name)}/edit` }];
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={trail} title={`Edit ${name}`} />}>
      {machine.error ? <ErrorAlert error={machine.error} onRetry={machine.reload} />
        : !machine.data ? <StatusIndicator type="loading">Loading</StatusIndicator>
          : <EditForm key={machine.data.revisionId ?? machine.data.stateMachineArn} instance={instance} machine={machine.data} />}
    </ContentLayout>
  );
}

function EditForm({ instance, machine }: { instance: Instance; machine: Machine }) {
  const navigate = useNavigate();
  const { write, readOnly } = useService(instance, 'sfn');
  const [definition, setDefinition] = useState(() => prettyJsonText(machine.definition));
  const [role, setRole] = useState(machine.roleArn);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const valid = Boolean(role) && !parseJson(definition).error;

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await write('UpdateStateMachine', { stateMachineArn: machine.stateMachineArn, definition, roleArn: role !== machine.roleArn ? role : undefined }, `Saved ${machine.name}`);
      navigate(`${machinePath(machine.name)}?tab=definition`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (valid) void submit(); }}>
      <Form errorText={error}
        actions={<SpaceBetween direction="horizontal" size="xs">
          <Button variant="link" formAction="none" onClick={() => navigate(machinePath(machine.name))}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!valid || readOnly} disabledReason={readOnly ? READ_ONLY_HINT : undefined}>Save</Button>
        </SpaceBetween>}>
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={readOnly} />
          <Container header={<Header variant="h2">Permissions</Header>}>
            <RolePicker instance={instance} value={role} onChange={setRole} principal="states.amazonaws.com" />
          </Container>
          <DefinitionEditor instance={instance} definition={definition} onChange={setDefinition} />
        </SpaceBetween>
      </Form>
    </form>
  );
}

// ---------- Detail ----------

function MachineDetail({ instance, model, name }: PageProps & { name: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { write, readOnly } = useService(instance, 'sfn');
  const [confirmNode, confirm] = useConfirm();
  const machine = useMachine(instance, name);
  const [starting, setStarting] = useState(false);
  const m = machine.data;
  const tab = params.get('tab') ?? 'executions';
  const graph = useMemo(() => parseMachine(m?.definition), [m?.definition]);

  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: name, href: machinePath(name) }]} title={name} description={m?.stateMachineArn}
        actions={<>
          <Button disabled={readOnly || !m} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
            title: `Delete state machine ${name}?`,
            body: 'The state machine is deleted. Its executions and their history are no longer available.',
            onConfirm: async () => { await write('DeleteStateMachine', { stateMachineArn: m!.stateMachineArn }, `Deleted state machine ${name}`); navigate('/services/sfn'); },
          })}>Delete</Button>
          <Button disabled={readOnly || !m} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => navigate(`${machinePath(name)}/edit`)}>Edit</Button>
          <Button variant="primary" disabled={readOnly || !m} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => setStarting(true)}>Start execution</Button>
        </>} />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        <ReadOnlyAlert readOnly={readOnly} />
        {machine.error && <ErrorAlert error={machine.error} onRetry={machine.reload} />}
        {m && (
          <>
            <Container header={<Header variant="h2">Details</Header>}>
              <KeyValuePairs columns={4} items={[
                { label: 'Type', value: typeLabel(m.type) },
                { label: 'Status', value: <StatusIndicator type={m.status === 'ACTIVE' ? 'success' : 'pending'}>{statusLabel(m.status)}</StatusIndicator> },
                { label: 'Creation date', value: formatDateTime(m.creationDate) },
                { label: 'Logging', value: statusLabel(m.loggingConfiguration?.level ?? 'OFF') },
                { label: 'IAM role', value: <InternalLink to={`/services/iam/roles/${encodeURIComponent(m.roleArn.split('/').pop() ?? '')}`}><span className="es-mono">{m.roleArn}</span></InternalLink> },
                { label: 'ARN', value: <span className="es-mono">{m.stateMachineArn}</span> },
                { label: 'X-Ray tracing', value: m.tracingConfiguration?.enabled ? 'On' : 'Off' },
                { label: 'Encryption', value: m.encryptionConfiguration?.type === 'CUSTOMER_MANAGED_KMS_KEY' ? 'Customer managed key' : 'AWS owned key' },
              ]} />
            </Container>
            <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
              { id: 'executions', label: 'Executions', content: <Executions instance={instance} machine={m} /> },
              {
                id: 'definition', label: 'Definition', content: (
                  <Grid gridDefinition={[{ colspan: { default: 12, l: 7 } }, { colspan: { default: 12, l: 5 } }]}>
                    <Container header={<Header variant="h2" actions={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${machinePath(name)}/edit`)}>Edit</Button>}>Definition</Header>}>
                      <Code content={prettyJsonText(m.definition)} language="json" lineNumbers label="State machine definition" />
                    </Container>
                    <Container header={<Header variant="h2" description="States in transition order.">Graph</Header>}>
                      {graph ? <StateGraph machine={graph} /> : <Box color="text-body-secondary">The definition couldn't be parsed.</Box>}
                    </Container>
                  </Grid>
                ),
              },
            ]} />
          </>
        )}
        {starting && m && <StartExecutionModal machine={m} write={write} onClose={() => setStarting(false)}
          onStarted={(arn) => { navigate(`${machinePath(name)}/executions/${encodeURIComponent(arn.split(':').pop() ?? '')}`); }} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function Executions({ instance, machine }: { instance: Instance; machine: Machine }) {
  const { readAll, write, readOnly } = useService(instance, 'sfn');
  const [status, setStatus] = useState('');
  const [auto, setAuto] = useLocalStorage('emulator-console.sfn.autoRefresh', true);
  const [selected, setSelected] = useState<ExecutionItem[]>([]);
  const [confirmNode, confirm] = useConfirm();
  const now = useNow(1000);
  const express = machine.type === 'EXPRESS';
  const executions = useAsync(
    () => (express ? Promise.resolve([]) : readAll<ExecutionItem>('ListExecutions', { stateMachineArn: machine.stateMachineArn, statusFilter: status || undefined }, 'executions', 'nextToken')),
    [readAll, machine.stateMachineArn, status, express],
  );
  const anyRunning = (executions.data ?? []).some((e) => e.status === 'RUNNING');
  useInterval(() => { if (!executions.loading) executions.reload(); }, auto && !express ? (anyRunning ? 2000 : 5000) : null);
  const running = selected.filter((e) => e.status === 'RUNNING');
  const execPath = (e: ExecutionItem) => `${machinePath(machine.name)}/executions/${encodeURIComponent(e.name)}`;

  if (express) {
    return (
      <Container header={<Header variant="h2">Executions</Header>}>
        <Alert type="info">Express workflows don't keep execution history, so they aren't listed. Use <b>Start execution</b> to run one synchronously and see its result.</Alert>
      </Container>
    );
  }

  const columns: ListColumn<ExecutionItem>[] = [
    { id: 'name', header: 'Name', sortingField: 'name', cell: (e) => <InternalLink to={execPath(e)}>{e.name}</InternalLink> },
    { id: 'status', header: 'Status', sortingField: 'status', cell: (e) => <ExecStatus status={e.status} /> },
    { id: 'started', header: 'Started', sortingField: 'startDate', cell: (e) => formatDateTime(e.startDate) },
    { id: 'ended', header: 'End time', sortingField: 'stopDate', cell: (e) => (e.stopDate ? formatDateTime(e.stopDate) : '—') },
    { id: 'duration', header: 'Duration', cell: (e) => durationText(e.startDate, e.stopDate, now) },
    { id: 'redrives', header: 'Redrive count', cell: (e) => String(e.redriveCount ?? 0), hidden: true },
    { id: 'arn', header: 'Execution ARN', cell: (e) => <span className="es-mono">{e.executionArn}</span>, hidden: true },
  ];

  return (
    <>
      {confirmNode}
      <ListTable<ExecutionItem>
        prefsKey="sfn.executions"
        title="Executions"
        items={executions.data}
        loading={executions.loading}
        error={executions.error}
        onRefresh={executions.reload}
        trackBy="executionArn"
        selectionType="multi"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Find executions"
        getText={(e) => `${e.name} ${e.status}`}
        columns={columns}
        emptyTitle={status ? `No ${statusLabel(status).toLowerCase()} executions` : 'No executions'}
        emptyBody={status ? 'Try another status.' : 'Start an execution to see it here.'}
        filterSlot={
          <>
            <Select
              selectedOption={status ? { value: status, label: statusLabel(status) } : { value: '', label: 'Any status' }}
              options={[{ value: '', label: 'Any status' }, ...STATUSES.map((s) => ({ value: s, label: statusLabel(s) }))]}
              onChange={(e) => { setStatus(e.detail.selectedOption.value ?? ''); setSelected([]); }}
              ariaLabel="Filter by status"
            />
            <Toggle checked={auto} onChange={(e) => setAuto(e.detail.checked)}>Auto-refresh</Toggle>
          </>
        }
        actions={
          <Button disabled={readOnly || running.length === 0} disabledReason={readOnly ? READ_ONLY_HINT : 'Select running executions'} onClick={() => confirm({
            title: running.length === 1 ? `Stop execution ${running[0].name}?` : `Stop ${running.length} executions?`,
            body: 'Stopped executions end with status Aborted. They can\'t be resumed.',
            confirmLabel: 'Stop',
            onConfirm: async () => {
              for (const e of running) await write('StopExecution', { executionArn: e.executionArn }, running.length === 1 ? `Stopped ${e.name}` : undefined);
              setSelected([]);
              executions.reload();
            },
          })}>Stop execution</Button>
        }
      />
    </>
  );
}

// ---------- Start execution ----------

function StartExecutionModal({ machine, write, onClose, onStarted }: { machine: MachineSummary; write: Write; onClose(): void; onStarted(executionArn: string): void }) {
  const [name, setName] = useState<string>(() => crypto.randomUUID());
  const [input, setInput] = useState('{\n  "Comment": "Insert your JSON here"\n}');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [syncResult, setSyncResult] = useState<Execution & { status: string }>();
  const express = machine.type === 'EXPRESS';
  const parsed = parseJson(input);
  const nameError = name && !NAME_RE.test(name) ? 'Up to 80 characters: letters, numbers, hyphens and underscores.' : undefined;
  const valid = !parsed.error && !nameError;

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (express) {
        setSyncResult(await write<Execution>('StartSyncExecution', { stateMachineArn: machine.stateMachineArn, name: name || undefined, input }));
      } else {
        const r = await write<{ executionArn: string }>('StartExecution', { stateMachineArn: machine.stateMachineArn, name: name || undefined, input }, `Started execution ${name}`);
        onClose();
        onStarted(r.executionArn);
      }
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Modal visible size="large" onDismiss={onClose} header={`Start execution: ${machine.name}`}
      footer={<Box float="right"><SpaceBetween direction="horizontal" size="xs">
        <Button variant="link" onClick={onClose}>{syncResult ? 'Close' : 'Cancel'}</Button>
        <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void submit()}>{syncResult ? 'Run again' : 'Start execution'}</Button>
      </SpaceBetween></Box>}>
      <Form errorText={error}>
        <SpaceBetween size="m">
          {express && <Box color="text-body-secondary">Express workflows run synchronously here; the result appears below.</Box>}
          <FormField label={<span>Name <i>- optional</i></span>} errorText={nameError} constraintText="Must be unique for this state machine for 90 days.">
            <Input value={name} onChange={(e) => setName(e.detail.value.trim())} ariaLabel="Execution name" />
          </FormField>
          <FormField label="Input" description="JSON passed to the first state." stretch errorText={input.trim() ? parsed.error : 'Enter JSON input, for example {}.'}>
            <JsonEditor value={input} onChange={setInput} height={200} ariaLabel="Execution input" onRun={() => valid && void submit()} />
          </FormField>
          {syncResult && (
            <Container header={<Header variant="h3">Result</Header>}>
              <SpaceBetween size="s">
                <KeyValuePairs columns={3} items={[
                  { label: 'Status', value: <ExecStatus status={syncResult.status} /> },
                  { label: 'Duration', value: durationText(syncResult.startDate, syncResult.stopDate) },
                  { label: 'Name', value: syncResult.name },
                ]} />
                {syncResult.error && <Alert type="error" header={syncResult.error}>{syncResult.cause}</Alert>}
                {syncResult.output !== undefined && <FormField label="Output" stretch><Code content={prettyJsonText(syncResult.output)} language="json" /></FormField>}
              </SpaceBetween>
            </Container>
          )}
        </SpaceBetween>
      </Form>
    </Modal>
  );
}

// ---------- Execution detail ----------

function eventDetails(e: HistoryEvent): Record<string, unknown> | undefined {
  const key = Object.keys(e).find((k) => k.endsWith('EventDetails'));
  return key ? (e[key] as Record<string, unknown>) : undefined;
}

function eventStatusType(type: string): StatusIndicatorProps.Type | undefined {
  if (/(Failed|TimedOut|Aborted)$/.test(type)) return 'error';
  if (/(Succeeded)$/.test(type)) return 'success';
  if (/Started$/.test(type)) return 'in-progress';
  return undefined;
}

/** Derives a per-state run status from history for the graph. */
function stateStatuses(events: HistoryEvent[], execStatus?: string): Record<string, StateRunStatus> {
  const out: Record<string, StateRunStatus> = {};
  let current: string | undefined;
  for (const e of events) {
    const d = eventDetails(e);
    const stateName = typeof d?.name === 'string' ? d.name : undefined;
    if (e.type.endsWith('StateEntered') && stateName) { current = stateName; out[stateName] = 'running'; }
    else if (e.type.endsWith('StateExited') && stateName) { out[stateName] = out[stateName] === 'failed' ? 'caught' : 'succeeded'; }
    else if (/(Failed|TimedOut)$/.test(e.type) && current && !e.type.startsWith('Execution')) out[current] = 'failed';
  }
  if (execStatus && execStatus !== 'RUNNING') {
    for (const [k, v] of Object.entries(out)) if (v === 'running') out[k] = execStatus === 'SUCCEEDED' ? 'succeeded' : 'failed';
  }
  return out;
}

function ExecutionDetail({ instance, model, name, execution }: PageProps & { name: string; execution: string }) {
  const navigate = useNavigate();
  const { read, readAll, write, readOnly } = useService(instance, 'sfn');
  const [confirmNode, confirm] = useConfirm();
  const [selectedEvents, setSelectedEvents] = useState<HistoryEvent[]>([]);
  const [rerun, setRerun] = useState(false);
  const now = useNow(1000);
  const machine = useMachine(instance, name);
  const executionArn = machine.data ? `${machine.data.stateMachineArn.replace(':stateMachine:', ':execution:')}:${execution}` : undefined;
  const exec = useAsync(async () => (executionArn ? read<Execution>('DescribeExecution', { executionArn }) : undefined), [read, executionArn]);
  const history = useAsync(async () => (executionArn ? readAll<HistoryEvent>('GetExecutionHistory', { executionArn, maxResults: 1000 }, 'events', 'nextToken') : undefined), [readAll, executionArn]);
  const x = exec.data;
  const runningNow = x?.status === 'RUNNING';
  useInterval(() => { exec.reload(); history.reload(); }, runningNow ? 2000 : null);
  const events = history.data;
  const graph = useMemo(() => parseMachine(machine.data?.definition), [machine.data?.definition]);
  const runStatus = useMemo(() => stateStatuses(events ?? [], x?.status), [events, x?.status]);
  const startMs = events?.[0] ? Date.parse(events[0].timestamp) : undefined;
  const trail = [
    { text: name, href: machinePath(name) },
    { text: execution, href: `${machinePath(name)}/executions/${encodeURIComponent(execution)}` },
  ];

  const columns: ListColumn<HistoryEvent>[] = [
    { id: 'id', header: 'ID', sortingField: 'id', cell: (e) => String(e.id), width: 80 },
    { id: 'type', header: 'Type', sortingField: 'type', cell: (e) => { const t = eventStatusType(e.type); return t ? <StatusIndicator type={t}>{e.type}</StatusIndicator> : e.type; } },
    { id: 'step', header: 'Step', cell: (e) => { const n = eventDetails(e)?.name; return typeof n === 'string' ? n : '—'; } },
    { id: 'resource', header: 'Resource', cell: (e) => { const d = eventDetails(e); const r = d?.resource ?? d?.resourceType; return typeof r === 'string' ? <span className="es-mono">{r}</span> : '—'; } },
    { id: 'elapsed', header: 'Started after', cell: (e) => (startMs === undefined ? '—' : formatMs(Date.parse(e.timestamp) - startMs)) },
    { id: 'time', header: 'Timestamp', sortingField: 'timestamp', cell: (e) => formatDateTime(e.timestamp) },
  ];

  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={trail} title={execution} description={x ? <ExecStatus status={x.status} /> : undefined}
        actions={<>
          <Button disabled={!machine.data || readOnly} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => setRerun(true)}>New execution</Button>
          <Button disabled={readOnly || !runningNow} disabledReason={readOnly ? READ_ONLY_HINT : 'Only running executions can be stopped'} onClick={() => confirm({
            title: `Stop execution ${execution}?`,
            body: 'The execution ends with status Aborted. It can\'t be resumed.',
            confirmLabel: 'Stop',
            onConfirm: async () => { await write('StopExecution', { executionArn: executionArn! }, `Stopped ${execution}`); exec.reload(); history.reload(); },
          })}>Stop execution</Button>
        </>} />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        <ReadOnlyAlert readOnly={readOnly} />
        {machine.error && <ErrorAlert error={machine.error} onRetry={machine.reload} />}
        {exec.error && <ErrorAlert error={exec.error} onRetry={exec.reload} />}
        {x && (
          <Container header={<Header variant="h2" actions={<Button iconName="refresh" ariaLabel="Refresh execution" onClick={() => { exec.reload(); history.reload(); }} />}>Details</Header>}>
            <SpaceBetween size="m">
              <KeyValuePairs columns={4} items={[
                { label: 'Status', value: <ExecStatus status={x.status} /> },
                { label: 'Start time', value: formatDateTime(x.startDate) },
                { label: 'End time', value: x.stopDate ? formatDateTime(x.stopDate) : '—' },
                { label: 'Duration', value: durationText(x.startDate, x.stopDate, now) },
                { label: 'State machine', value: <InternalLink to={machinePath(name)}>{name}</InternalLink> },
                { label: 'Execution ARN', value: <span className="es-mono">{x.executionArn}</span> },
                { label: 'Redrive count', value: String(x.redriveCount ?? 0) },
                { label: 'Redrive status', value: x.redriveStatus ? statusLabel(x.redriveStatus) : '—' },
              ]} />
              {(x.error || x.cause) && <Alert type="error" header={x.error ?? 'Failed'}>{x.cause}</Alert>}
            </SpaceBetween>
          </Container>
        )}
        {x && (
          <Grid gridDefinition={[{ colspan: { default: 12, m: 6 } }, { colspan: { default: 12, m: 6 } }]}>
            <Container header={<Header variant="h2">Input</Header>}>
              <Code content={prettyJsonText(x.input ?? '')} language="json" label="Execution input" />
            </Container>
            <Container header={<Header variant="h2">Output</Header>}>
              {x.output !== undefined ? <Code content={prettyJsonText(x.output)} language="json" label="Execution output" />
                : <Box color="text-body-secondary">{runningNow ? 'Available when the execution finishes.' : 'No output.'}</Box>}
            </Container>
          </Grid>
        )}
        {graph && events && (
          <Container header={<Header variant="h2" description="States this execution entered are outlined by result.">Graph</Header>}>
            <StateGraph machine={graph} status={runStatus} />
          </Container>
        )}
        <ListTable<HistoryEvent>
          prefsKey="sfn.history"
          title="Events"
          items={events}
          loading={history.loading || (!events && !history.error)}
          error={history.error}
          onRefresh={history.reload}
          trackBy="id"
          selectionType="single"
          selectedItems={selectedEvents}
          onSelectionChange={setSelectedEvents}
          filterPlaceholder="Find events"
          getText={(e) => `${e.type} ${String(eventDetails(e)?.name ?? '')}`}
          columns={columns}
          emptyTitle="No events"
        />
        {selectedEvents.length === 1 && (
          <Container header={<Header variant="h2">Event {selectedEvents[0].id}: {selectedEvents[0].type}</Header>}>
            <EventDetail event={selectedEvents[0]} />
          </Container>
        )}
        {rerun && machine.data && <StartExecutionModal machine={machine.data} write={write} onClose={() => setRerun(false)}
          onStarted={(arn) => navigate(`${machinePath(name)}/executions/${encodeURIComponent(arn.split(':').pop() ?? '')}`)} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function EventDetail({ event }: { event: HistoryEvent }) {
  const d = eventDetails(event);
  if (!d) return <EmptyState title="No details">This event has no details.</EmptyState>;
  const parsedValues = Object.fromEntries(Object.entries(d).map(([k, v]) => {
    if ((k === 'input' || k === 'output' || k === 'parameters' || k === 'cause') && typeof v === 'string') {
      try { return [k, JSON.parse(v) as unknown]; } catch { return [k, v]; }
    }
    return [k, v];
  }));
  return (
    <SpaceBetween size="s">
      <Box fontSize="body-s" color="text-body-secondary">Previous event {String(event.previousEventId ?? '—')} · {formatDateTime(event.timestamp)}</Box>
      <JsonCode value={parsedValues} label="Event details" />
    </SpaceBetween>
  );
}
