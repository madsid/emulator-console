import { useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, JsonField, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable, base64ToText, fileToBase64, parseJson } from './_shared';
import { Code, EmptyState, ErrorAlert, JsonCode, useConfirm } from '../components/common';
import { useAsync, useLocalStorage } from '../lib/hooks';
import { formatBytes, formatDateTime, formatMs, prettyBody } from '../lib/format';

interface FunctionConfig {
  FunctionName: string;
  FunctionArn?: string;
  Runtime?: string;
  Handler?: string;
  Role?: string;
  MemorySize?: number;
  Timeout?: number;
  CodeSize?: number;
  LastModified?: string;
  State?: string;
  StateReason?: string;
  Description?: string;
  PackageType?: string;
  Architectures?: string[];
  Environment?: { Variables?: Record<string, string> };
}

interface InvokeOutput { StatusCode?: number; FunctionError?: string; LogResult?: string; Payload?: string; ExecutedVersion?: string }

const RUNTIMES = ['python3.13', 'python3.12', 'python3.11', 'nodejs22.x', 'nodejs20.x', 'java21', 'provided.al2023'];
const FUNCTION_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

function stateType(s?: string) {
  if (s === 'Active') return 'success' as const;
  if (s === 'Pending') return 'pending' as const;
  if (s === 'Failed') return 'error' as const;
  return 'info' as const;
}

export default function LambdaView({ instance, model, subpath }: ServiceViewProps) {
  const name = decodeURIComponent(subpath.split('/')[0] ?? '');
  return name ? <FunctionDetail instance={instance} model={model} name={name} /> : <Functions instance={instance} model={model} subpath="" />;
}

function Functions({ instance, model }: ServiceViewProps) {
  const navigate = useNavigate();
  const { readAll, write, readOnly } = useService(instance, 'lambda');
  const [selected, setSelected] = useState<FunctionConfig[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const fns = useAsync(() => readAll<FunctionConfig>('ListFunctions', {}, 'Functions', 'Marker', 'NextMarker'), [readAll]);

  return (
    <ContentLayout header={<ServiceHeader model={model} description="Functions in this emulator. Invoking runs your code locally." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ResourceTable<FunctionConfig>
          variant="container"
          title="Functions"
          items={fns.data}
          loading={fns.loading}
          error={fns.error}
          onRefresh={fns.reload}
          trackBy="FunctionName"
          selectionType="single"
          selectedItems={selected}
          onSelectionChange={setSelected}
          filterPlaceholder="Find functions"
          emptyTitle="No functions"
          emptyBody="Create one from a .zip here, or deploy with your usual tooling pointed at the emulator."
          emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create function</Button>}
          actions={
            <>
              <Button disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
                title: `Delete function ${selected[0].FunctionName}?`, body: 'The function and its versions are deleted.',
                onConfirm: async () => { await write('DeleteFunction', { FunctionName: selected[0].FunctionName }, `Deleted ${selected[0].FunctionName}`); setSelected([]); fns.reload(); },
              })}>Delete</Button>
              <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create function</Button>
            </>
          }
          columns={[
            { id: 'name', header: 'Name', sortingField: 'FunctionName', cell: (f) => <Link href={`/services/lambda/${encodeURIComponent(f.FunctionName)}`} onFollow={(e) => { e.preventDefault(); navigate(`/services/lambda/${encodeURIComponent(f.FunctionName)}`); }}>{f.FunctionName}</Link> },
            { id: 'runtime', header: 'Runtime', sortingField: 'Runtime', cell: (f) => f.Runtime ?? f.PackageType ?? '—' },
            { id: 'handler', header: 'Handler', cell: (f) => f.Handler ?? '—' },
            { id: 'memory', header: 'Memory', cell: (f) => (f.MemorySize ? `${f.MemorySize} MB` : '—') },
            { id: 'timeout', header: 'Timeout', cell: (f) => (f.Timeout ? `${f.Timeout} s` : '—') },
            { id: 'modified', header: 'Last modified', sortingField: 'LastModified', cell: (f) => formatDateTime(f.LastModified) },
          ]}
        />
        {creating && <CreateFunctionModal instance={instance} write={write} onClose={() => setCreating(false)} onDone={fns.reload} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function CreateFunctionModal({ instance, write, onClose, onDone }: { instance: ServiceViewProps['instance']; write: ReturnType<typeof useService>['write']; onClose(): void; onDone(): void }) {
  const iam = useService(instance, 'iam');
  const roles = useAsync(() => iam.readAll<{ RoleName: string; Arn: string }>('ListRoles', {}, 'Roles', 'Marker', 'Marker'), [iam.readAll]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [runtime, setRuntime] = useState('python3.12');
  const [handler, setHandler] = useState('app.handler');
  const [role, setRole] = useState('');
  const [file, setFile] = useState<File>();
  const nameError = name && !FUNCTION_NAME.test(name) ? 'Up to 64 characters: letters, numbers, hyphens and underscores.' : undefined;
  const roleOptions = (roles.data ?? []).filter((r) => !r.Arn.includes(':role/aws-service-role/')).map((r) => ({ value: r.Arn, label: r.RoleName, description: r.Arn }));
  return (
    <FormModal title="Create function" submitLabel="Create function" disabled={!name || Boolean(nameError) || !file || !role || !handler} onClose={onClose}
      description="Upload a .zip deployment package. The role must trust lambda.amazonaws.com."
      onSubmit={async () => {
        const zip = await fileToBase64(file!);
        await write('CreateFunction', { FunctionName: name, Runtime: runtime, Handler: handler, Role: role, Code: { ZipFile: `base64:${zip}` } }, `Created function ${name}`);
        onDone();
      }}>
      <FormField label="Function name" errorText={nameError}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired /></FormField>
      <FormField label="Runtime">
        <Select selectedOption={{ value: runtime, label: runtime }} options={RUNTIMES.map((r) => ({ value: r, label: r }))} onChange={(e) => setRuntime(e.detail.selectedOption.value!)} />
      </FormField>
      <FormField label="Handler" description="For Python, file.function, for example app.handler."><Input value={handler} onChange={(e) => setHandler(e.detail.value.trim())} /></FormField>
      <FormField label="Execution role" errorText={roles.error?.message} description={roleOptions.length === 0 && !roles.loading ? 'No roles yet. Create one in IAM with a trust policy for lambda.amazonaws.com.' : undefined}>
        <Select selectedOption={roleOptions.find((o) => o.value === role) ?? null} options={roleOptions} onChange={(e) => setRole(e.detail.selectedOption.value!)}
          placeholder="Choose a role" statusType={roles.loading ? 'loading' : 'finished'} filteringType="auto" empty="No roles" />
      </FormField>
      <FormField label="Deployment package (.zip)">
        <SpaceBetween direction="horizontal" size="xs" alignItems="center">
          <Button iconName="upload" onClick={() => fileInput.current?.click()}>Choose .zip</Button>
          <Box>{file ? `${file.name} (${formatBytes(file.size)})` : 'No file chosen'}</Box>
        </SpaceBetween>
        <input ref={fileInput} type="file" accept=".zip,application/zip" hidden aria-label="Deployment package" onChange={(e) => setFile(e.target.files?.[0])} />
      </FormField>
    </FormModal>
  );
}

function FunctionDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { read, write, readOnly } = useService(instance, 'lambda');
  const [confirmNode, confirm] = useConfirm();
  const cfg = useAsync(() => read<FunctionConfig>('GetFunctionConfiguration', { FunctionName: name }), [read, name]);
  const tab = params.get('tab') ?? 'test';
  const env = Object.entries(cfg.data?.Environment?.Variables ?? {}).map(([key, value]) => ({ key, value }));

  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: name, href: `/services/lambda/${encodeURIComponent(name)}` }]} title={name}
        description={cfg.data ? <>{cfg.data.Runtime} · {cfg.data.Handler} · <StatusIndicator type={stateType(cfg.data.State)}>{cfg.data.State ?? 'Unknown'}</StatusIndicator></> : undefined}
        actions={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => confirm({
          title: `Delete function ${name}?`, body: 'The function and its versions are deleted.',
          onConfirm: async () => { await write('DeleteFunction', { FunctionName: name }, `Deleted ${name}`); navigate('/services/lambda'); },
        })}>Delete</Button>} />
    }>
      {confirmNode}
      {cfg.error ? <ErrorAlert error={cfg.error} onRetry={cfg.reload} /> : (
        <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
          { id: 'test', label: 'Test', content: <TestInvoke instance={instance} name={name} readOnly={readOnly} /> },
          {
            id: 'config', label: 'Configuration', content: cfg.data && (
              <SpaceBetween size="l">
                <Container header={<Header variant="h2">General</Header>}>
                  <KeyValuePairs columns={3} items={[
                    { label: 'Runtime', value: cfg.data.Runtime ?? '—' },
                    { label: 'Handler', value: cfg.data.Handler ?? '—' },
                    { label: 'Memory', value: `${cfg.data.MemorySize ?? 128} MB` },
                    { label: 'Timeout', value: `${cfg.data.Timeout ?? 3} s` },
                    { label: 'Code size', value: formatBytes(cfg.data.CodeSize) },
                    { label: 'Architecture', value: cfg.data.Architectures?.join(', ') ?? 'x86_64' },
                    { label: 'Last modified', value: formatDateTime(cfg.data.LastModified) },
                    { label: 'Role', value: <span className="es-mono">{cfg.data.Role}</span> },
                    { label: 'ARN', value: <span className="es-mono">{cfg.data.FunctionArn}</span> },
                  ]} />
                  {cfg.data.StateReason && <Alert type="warning">{cfg.data.StateReason}</Alert>}
                </Container>
                <Table variant="container" items={env} trackBy="key" header={<Header variant="h2" counter={`(${env.length})`}>Environment variables</Header>}
                  empty={<EmptyState title="No environment variables" />}
                  columnDefinitions={[{ id: 'k', header: 'Key', cell: (v) => <span className="es-mono">{v.key}</span> }, { id: 'v', header: 'Value', cell: (v) => <span className="es-mono">{v.value}</span> }]} />
                <Container header={<Header variant="h2" description="GetFunctionConfiguration response">Raw configuration</Header>}><JsonCode value={cfg.data} /></Container>
              </SpaceBetween>
            ),
          },
        ]} />
      )}
    </ContentLayout>
  );
}

function TestInvoke({ instance, name, readOnly }: { instance: ServiceViewProps['instance']; name: string; readOnly: boolean }) {
  const { write } = useService(instance, 'lambda');
  const [payload, setPayload] = useLocalStorage(`emulator-console.lambda.payload.${name}`, '{\n  "hello": "world"\n}');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [result, setResult] = useState<{ out: InvokeOutput; ms: number }>();
  const parsed = parseJson(payload);
  const logs = useMemo(() => (result?.out.LogResult ? base64ToText(result.out.LogResult) : ''), [result]);
  const response = result?.out.Payload ? prettyBody(result.out.Payload) : undefined;

  const run = async () => {
    setBusy(true);
    setError(undefined);
    const started = performance.now();
    try {
      const out = await write<InvokeOutput>('Invoke', { FunctionName: name, Payload: payload, LogType: 'Tail', InvocationType: 'RequestResponse' });
      setResult({ out, ms: performance.now() - started });
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SpaceBetween size="l">
      <Container header={<Header variant="h2" description="Invokes the function synchronously with this event and shows the result and log tail."
        actions={<Button variant="primary" loading={busy} disabled={readOnly || Boolean(parsed.error)} disabledReason={readOnly ? READ_ONLY_HINT : 'Enter valid JSON'} onClick={() => void run()}>Invoke</Button>}>Test event</Header>}>
        <JsonField label="Event JSON" value={payload} onChange={setPayload} rows={8} objectOnly={false} />
      </Container>
      {error && <ErrorAlert header="Invoke failed" error={error} />}
      {result && (
        <Container header={<Header variant="h2">Result</Header>}>
          <SpaceBetween size="m">
            {result.out.FunctionError
              ? <Alert type="error" header={`Function error: ${result.out.FunctionError}`}>The function ran but threw. The response payload has the error details.</Alert>
              : <StatusIndicator type="success">Succeeded</StatusIndicator>}
            <KeyValuePairs columns={3} items={[
              { label: 'Status code', value: String(result.out.StatusCode ?? '—') },
              { label: 'Round trip', value: formatMs(result.ms) },
              { label: 'Version', value: result.out.ExecutedVersion ?? '—' },
            ]} />
            <FormField label="Response payload" stretch>
              {response ? <Code content={response.text} language={response.language === 'text' ? 'text' : response.language} /> : <Box color="text-body-secondary">No payload</Box>}
            </FormField>
            <ExpandableSection headerText="Log output (last 4 KB)" defaultExpanded>
              {logs ? <Code content={logs} /> : <Box color="text-body-secondary">No log output</Box>}
            </ExpandableSection>
          </SpaceBetween>
        </Container>
      )}
    </SpaceBetween>
  );
}
