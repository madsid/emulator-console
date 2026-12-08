import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import FormField from '@cloudscape-design/components/form-field';
import Grid from '@cloudscape-design/components/grid';
import Header from '@cloudscape-design/components/header';
import Select, { type SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import Badge from '@cloudscape-design/components/badge';
import Link from '@cloudscape-design/components/link';
import type { InvokeResult, ServiceModel } from '../../../src/shared/types';
import { cliSnippet, isReadOnlyOperation, jsSnippet, pythonSnippet } from '../../../src/shared/ops';
import { EMULATOR_REPO_URL } from '../../../src/shared/constants';
import { Layout } from '../components/Layout';
import { Code, ErrorAlert, ExternalLink, HttpStatus, InternalLink, JsonCode, useConfirm } from '../components/common';
import { JsonEditor, parseJsonObject } from '../components/JsonEditor';
import { useApp } from '../lib/app-context';
import { api } from '../lib/api';
import { formatMs } from '../lib/format';
import { useAsync, useLocalStorage } from '../lib/hooks';
import SegmentedControl from '@cloudscape-design/components/segmented-control';
import { ShapeForm, toApiInput, type FormValue } from '../console/ShapeForm';
import { inputMembers, inputSkeleton } from '../lib/shapes';

const PREFILL_KEY = 'emulator-console.explorer.input';

function OperationInfo({ model, operation }: { model: ServiceModel; operation: string }) {
  const op = model.operations[operation];
  const members = useMemo(() => inputMembers(model, operation), [model, operation]);
  return (
    <SpaceBetween size="s">
      {op.doc && <Box>{op.doc}</Box>}
      <SpaceBetween direction="horizontal" size="xs">
        {op.stub ? <StatusIndicator type="warning">Not implemented (answers 501)</StatusIndicator> : <StatusIndicator type="success">Implemented</StatusIndicator>}
        {isReadOnlyOperation(operation, op.readonly) ? <Badge color="green">read</Badge> : <Badge color="red">changes state</Badge>}
        {op.fidelity && <Badge>{op.fidelity.pass} pass / {op.fidelity.fail} fail fidelity steps</Badge>}
        {op.http && <Badge>{op.http.method} {op.http.uri}</Badge>}
      </SpaceBetween>
      {op.gaps && op.gaps.length > 0 && (
        <ExpandableSection headerText={`Known gaps (${op.gaps.length})`}>
          <ul style={{ margin: 0, paddingInlineStart: 18 }}>
            {op.gaps.map((g) => <li key={g.file}><ExternalLink href={`${EMULATOR_REPO_URL}/blob/main/issues/things-that-do-not-work/${g.file}`}>{g.title}</ExternalLink></li>)}
          </ul>
        </ExpandableSection>
      )}
      <ExpandableSection headerText={`Parameters (${members.length})`} defaultExpanded={members.length > 0 && members.length <= 8}>
        <Table
          variant="embedded"
          wrapLines
          items={members}
          trackBy="name"
          empty="This operation takes no parameters."
          columnDefinitions={[
            { id: 'name', header: 'Name', cell: (m) => <SpaceBetween direction="horizontal" size="xxs"><span className="es-mono">{m.name}</span>{m.required && <Badge color="blue">required</Badge>}</SpaceBetween>, minWidth: 160 },
            { id: 'type', header: 'Type', cell: (m) => <span className="es-mono">{m.type}</span>, minWidth: 90 },
            { id: 'doc', header: 'Description', cell: (m) => <>{m.doc}{m.enumValues && <Box variant="small" color="text-body-secondary">One of: {m.enumValues.slice(0, 12).join(', ')}{m.enumValues.length > 12 ? '…' : ''}</Box>}</> },
          ]}
        />
      </ExpandableSection>
    </SpaceBetween>
  );
}

export default function Explorer() {
  const { catalog, instance, settings } = useApp();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const service = params.get('service') ?? 's3';
  const operation = params.get('operation') ?? undefined;
  const model = useAsync(() => api.model(service), [service]);
  const [text, setText] = useState('{}');
  const [mode, setMode] = useLocalStorage<'form' | 'json'>('emulator-console.explorer.mode', 'form');
  const [formValue, setFormValue] = useState<FormValue>({});
  const baseline = useRef('{}');
  const [confirmNode, confirm] = useConfirm();
  const [result, setResult] = useState<InvokeResult>();
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<Error>();

  const ops = useMemo(() => Object.keys(model.data?.operations ?? {}).sort(), [model.data]);
  const op = operation && model.data?.operations[operation] ? operation : undefined;

  // Pick a default operation, and a starting input (prefill from "Open in explorer", else required members).
  useEffect(() => {
    if (!model.data) return;
    if (!op) {
      const first = ops.find((o) => /^List/.test(o) && !model.data!.operations[o].stub) ?? ops[0];
      if (first) setParams((p) => { const n = new URLSearchParams(p); n.set('operation', first); return n; }, { replace: true });
      return;
    }
    const prefill = sessionStorage.getItem(PREFILL_KEY);
    sessionStorage.removeItem(PREFILL_KEY);
    const initialText = prefill ? JSON.stringify(JSON.parse(prefill), null, 2) : JSON.stringify(inputSkeleton(model.data, op), null, 2);
    baseline.current = initialText;
    setText(initialText);
    setFormValue(JSON.parse(initialText) as FormValue);
    setResult(undefined);
    setRunError(undefined);
  }, [model.data, op, ops, setParams]);

  const parsed = parseJsonObject(text);
  const writes = op && model.data ? !isReadOnlyOperation(op, model.data.operations[op].readonly) : false;
  const blocked = writes && settings?.readOnly;

  const run = async () => {
    if (!instance || !op || !parsed.value || blocked) return;
    setRunning(true);
    setRunError(undefined);
    try { setResult(await api.invoke(instance.id, service, op, parsed.value)); } catch (e) { setRunError(e as Error); setResult(undefined); } finally { setRunning(false); }
  };

  const serviceOptions: SelectProps.Option[] = useMemo(() => (catalog?.services ?? []).map((s) => ({ value: s.id, label: s.title, description: s.id, tags: [`${s.opCount} ops`] })), [catalog]);
  const opOptions: SelectProps.Option[] = useMemo(() => ops.map((o) => {
    const m = model.data!.operations[o];
    return { value: o, label: o, tags: m.stub ? ['501'] : undefined, description: m.doc?.slice(0, 90) };
  }), [ops, model.data]);

  const snippetCtx = model.data && op ? { serviceId: model.data.id, sdkId: model.data.sdkId, endpointPrefix: model.data.endpointPrefix, operation: op, input: parsed.value ?? {} } : undefined;

  return (
    <Layout>
      {confirmNode}
      <ContentLayout header={<Header variant="h1" description="Call any operation the emulator serves. Input uses the API's member names, the same JSON as the AWS CLI's --cli-input-json.">API explorer</Header>}>
        <SpaceBetween size="l">
          <Container>
            <Grid gridDefinition={[{ colspan: { default: 12, s: 5 } }, { colspan: { default: 12, s: 7 } }]}>
              <FormField label="Service">
                <Select
                  selectedOption={serviceOptions.find((o) => o.value === service) ?? null}
                  onChange={(e) => setParams({ service: e.detail.selectedOption.value! })}
                  options={serviceOptions}
                  filteringType="auto"
                  virtualScroll
                  placeholder="Choose a service"
                  loadingText="Loading services"
                  statusType={catalog ? 'finished' : 'loading'}
                />
              </FormField>
              <FormField label="Operation">
                <Select
                  selectedOption={opOptions.find((o) => o.value === op) ?? null}
                  onChange={(e) => setParams({ service, operation: e.detail.selectedOption.value! })}
                  options={opOptions}
                  filteringType="auto"
                  virtualScroll
                  placeholder="Choose an operation"
                  statusType={model.loading ? 'loading' : 'finished'}
                  loadingText="Loading operations"
                />
              </FormField>
            </Grid>
          </Container>
          {model.error && <ErrorAlert error={model.error} onRetry={model.reload} />}
          {model.data && op && (
            <Grid gridDefinition={[{ colspan: { default: 12, m: 6 } }, { colspan: { default: 12, m: 6 } }]}>
              <SpaceBetween size="l">
                <Container header={<Header variant="h2">{op}</Header>}>
                  <OperationInfo model={model.data} operation={op} />
                </Container>
                <Container
                  header={
                    <Header
                      variant="h2"
                      actions={
                        <SpaceBetween direction="horizontal" size="xs">
                          <SegmentedControl selectedId={mode} label="Input mode" options={[{ id: 'form', text: 'Form' }, { id: 'json', text: 'JSON' }]}
                            onChange={(e) => {
                              const next = e.detail.selectedId as 'form' | 'json';
                              if (next === 'form' && parsed.value) setFormValue(parsed.value);
                              setMode(next);
                            }} />
                          <ButtonDropdown
                            items={[
                              { id: 'required', text: 'Required parameters only' },
                              { id: 'all', text: 'All parameters' },
                            ]}
                            onItemClick={(e) => {
                              const next = JSON.stringify(inputSkeleton(model.data!, op, e.detail.id === 'all'), null, 2);
                              const apply = () => { baseline.current = next; setText(next); setFormValue(JSON.parse(next) as FormValue); };
                              if (text === baseline.current || text.trim() === '{}') { apply(); return; }
                              confirm({
                                title: 'Replace your input?',
                                body: 'Your edits to the input are replaced with a new skeleton.',
                                confirmLabel: 'Replace input',
                                onConfirm: apply,
                              });
                            }}
                          >Reset input</ButtonDropdown>
                          {mode === 'json' && <Button disabled={!parsed.value} onClick={() => setText(JSON.stringify(parsed.value, null, 2))}>Format</Button>}
                        </SpaceBetween>
                      }
                    >
                      Input
                    </Header>
                  }
                  footer={
                    <SpaceBetween direction="horizontal" size="s" alignItems="center">
                      <Button variant="primary" loading={running} disabled={!instance || instance.status !== 'running' || !parsed.value || Boolean(blocked)} onClick={() => void run()}>
                        Run {op}
                      </Button>
                      <Box variant="small" color="text-body-secondary">
                        {blocked ? <>Read-only mode blocks this operation. <InternalLink to="/settings">Change in settings</InternalLink></>
                          : !instance ? 'No emulator selected' : <>Runs on <b>{instance.label}</b> · <kbd>Ctrl</kbd>+<kbd>Enter</kbd></>}
                      </Box>
                    </SpaceBetween>
                  }
                >
                  <SpaceBetween size="xs">
                    {mode === 'form' ? (
                      <ShapeForm model={model.data} target={model.data.operations[op].input} value={formValue}
                        onChange={(v) => { setFormValue(v); setText(JSON.stringify(toApiInput(model.data!, model.data!.operations[op].input, v), null, 2)); }} />
                    ) : (
                      <>
                        <JsonEditor value={text} onChange={setText} onRun={() => void run()} />
                        {parsed.error && <StatusIndicator type="error">{parsed.error}</StatusIndicator>}
                        <Box variant="small" color="text-body-secondary">Timestamps: ISO-8601 or epoch seconds. Binary values: plain text, or <code>base64:&lt;data&gt;</code>.</Box>
                      </>
                    )}
                  </SpaceBetween>
                </Container>
              </SpaceBetween>
              <SpaceBetween size="l">
                <Container header={<Header variant="h2" description={result ? <>{formatMs(result.durationMs)}{result.requestId ? ` · request ${result.requestId}` : ''}{result.callId ? <> · <Link href={`/calls?call=${result.callId}`} onFollow={(e) => { e.preventDefault(); navigate(`/calls?call=${result.callId}`); }}>view in request log</Link></> : null}</> : undefined}>Response</Header>}>
                  {runError && <ErrorAlert error={runError} />}
                  {!result && !runError && <Box color="text-body-secondary">Run the operation to see its response.</Box>}
                  {result && (
                    <SpaceBetween size="s">
                      <HttpStatus status={result.status} errorCode={result.error?.code} />
                      {result.error && (
                        <Alert type={result.status === 501 ? 'warning' : 'error'} header={result.error.code}>
                          {result.error.message || 'No message'}
                          {result.status === 501 && <Box variant="small">The emulator doesn't implement this operation yet. Copy a bug report from the request log to tell the maintainers.</Box>}
                        </Alert>
                      )}
                      {result.ok && <JsonCode value={result.output ?? {}} label="Response" />}
                      {!result.ok && result.raw && <ExpandableSection headerText="Raw response body"><Code content={result.raw} /></ExpandableSection>}
                    </SpaceBetween>
                  )}
                </Container>
                {snippetCtx && (
                  <Container header={<Header variant="h2" description="Equivalent code for the same call. Run it in a shell set up with emulator-console env.">Code</Header>}>
                    <Tabs
                      tabs={[
                        { id: 'cli', label: 'AWS CLI', content: <Code language="sh" content={cliSnippet(snippetCtx)} /> },
                        { id: 'py', label: 'Python (boto3)', content: <Code language="python" content={pythonSnippet(snippetCtx)} /> },
                        { id: 'js', label: 'JavaScript (v3)', content: <Code language="javascript" content={jsSnippet(snippetCtx)} /> },
                      ]}
                    />
                  </Container>
                )}
              </SpaceBetween>
            </Grid>
          )}
        </SpaceBetween>
      </ContentLayout>
    </Layout>
  );
}
