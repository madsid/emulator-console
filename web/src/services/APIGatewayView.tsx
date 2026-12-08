import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import FormField from '@cloudscape-design/components/form-field';
import Grid from '@cloudscape-design/components/grid';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import Textarea from '@cloudscape-design/components/textarea';
import Tiles from '@cloudscape-design/components/tiles';
import Toggle from '@cloudscape-design/components/toggle';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable } from './_shared';
import { Code, EmptyState, ErrorAlert, JsonCode, useConfirm } from '../components/common';
import { useAsync, type AsyncState } from '../lib/hooks';
import { formatDateTime, formatMs, prettyBody } from '../lib/format';
import {
  HTTP_METHODS, accountFromArn, awsInvokeUrl, functionFromUri, functionName, ignoreConflict, integrationLabel, invokeUrl, lambdaIntegrationUri, parseHeaders,
  type Method, type Resource, type RestApi, type RestStage, type TestInvokeResult, type V2Api, type V2Integration, type V2Route, type V2Stage,
} from './_apigw';

type Instance = ServiceViewProps['instance'];
type Svc = ReturnType<typeof useService>;

const BASE = '/services/api-gateway';
const STAGE_NAME = /^[a-zA-Z0-9_-]{1,128}$/;

export default function APIGatewayView({ instance, model, subpath }: ServiceViewProps) {
  const [kind, id] = subpath.split('/').map((s) => decodeURIComponent(s));
  if (kind === 'rest' && id) return <RestApiView instance={instance} model={model} apiId={id} />;
  if (kind === 'v2' && id) return <V2ApiView instance={instance} model={model} apiId={id} />;
  return <ApiList instance={instance} model={model} />;
}

function LinkTo({ to, children }: { to: string; children: string }) {
  const navigate = useNavigate();
  return <Link href={to} onFollow={(e) => { e.preventDefault(); navigate(to); }}>{children}</Link>;
}

function Optional({ children }: { children: string }) {
  return <span>{children} <i>- optional</i></span>;
}

// ---------------------------------------------------------------------------
// APIs list

interface ApiRow { key: string; id: string; name: string; protocol: 'REST' | 'HTTP' | 'WebSocket'; description?: string; endpointType: string; created?: string }

function endpointTypeLabel(t?: string) {
  if (t === 'EDGE') return 'Edge';
  if (t === 'PRIVATE') return 'Private';
  return 'Regional';
}

function apiHref(r: Pick<ApiRow, 'protocol' | 'id'>) {
  return `${BASE}/${r.protocol === 'REST' ? 'rest' : 'v2'}/${r.id}`;
}

function ApiList({ instance, model }: Omit<ServiceViewProps, 'subpath'>) {
  const rest = useService(instance, 'api-gateway');
  const v2 = useService(instance, 'apigatewayv2');
  const [selected, setSelected] = useState<ApiRow[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const apis = useAsync(async () => {
    const [r, h] = await Promise.allSettled([
      rest.readAll<RestApi>('GetRestApis', { limit: 500 }, 'items', 'position', 'position'),
      v2.readAll<V2Api>('GetApis', {}, 'Items', 'NextToken', 'NextToken'),
    ]);
    if (r.status === 'rejected' && h.status === 'rejected') throw r.reason;
    const rows: ApiRow[] = [
      ...(r.status === 'fulfilled' ? r.value : []).map((a): ApiRow => ({ key: `rest:${a.id}`, id: a.id, name: a.name, protocol: 'REST', description: a.description, endpointType: endpointTypeLabel(a.endpointConfiguration?.types?.[0]), created: a.createdDate })),
      ...(h.status === 'fulfilled' ? h.value : []).map((a): ApiRow => ({ key: `v2:${a.ApiId}`, id: a.ApiId, name: a.Name, protocol: a.ProtocolType === 'WEBSOCKET' ? 'WebSocket' : 'HTTP', description: a.Description, endpointType: 'Regional', created: a.CreatedDate })),
    ];
    const failed = r.status === 'rejected' ? `REST APIs: ${(r.reason as Error).message}` : h.status === 'rejected' ? `HTTP and WebSocket APIs: ${(h.reason as Error).message}` : undefined;
    return { rows, failed };
  }, [rest.readAll, v2.readAll]);
  const api = selected[0];
  return (
    <ContentLayout header={<ServiceHeader model={model} description="REST, HTTP and WebSocket APIs in this emulator. Deployed stages are served by the emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={rest.readOnly} />
        {confirmNode}
        {apis.data?.failed && <Alert type="warning" header="Some APIs couldn't be listed">{apis.data.failed}</Alert>}
        <ResourceTable<ApiRow>
          variant="container" title="APIs" items={apis.data?.rows} loading={apis.loading} error={apis.error} onRefresh={apis.reload}
          trackBy="key" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
          filterPlaceholder="Find APIs" emptyTitle="No APIs" emptyBody="Create a REST, HTTP or WebSocket API."
          getText={(r) => `${r.name} ${r.id} ${r.protocol} ${r.description ?? ''}`}
          emptyAction={<Button disabled={rest.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create API</Button>}
          actions={
            <>
              <Button disabled={rest.readOnly || !api} disabledReason={rest.readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
                title: `Delete API ${api.name}?`, body: `The ${api.protocol} API ${api.id}, its stages and deployments are deleted.`,
                onConfirm: async () => {
                  if (api.protocol === 'REST') await rest.write('DeleteRestApi', { restApiId: api.id }, `Deleted ${api.name}`);
                  else await v2.write('DeleteApi', { ApiId: api.id }, `Deleted ${api.name}`);
                  setSelected([]);
                  apis.reload();
                },
              })}>Delete</Button>
              <Button variant="primary" disabled={rest.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create API</Button>
            </>
          }
          columns={[
            { id: 'name', header: 'Name', sortingField: 'name', cell: (r) => <LinkTo to={apiHref(r)}>{r.name}</LinkTo> },
            { id: 'description', header: 'Description', cell: (r) => r.description || '—' },
            { id: 'id', header: 'ID', cell: (r) => <span className="es-mono">{r.id}</span> },
            { id: 'protocol', header: 'Protocol', sortingField: 'protocol', cell: (r) => r.protocol },
            { id: 'endpoint', header: 'API endpoint type', sortingField: 'endpointType', cell: (r) => r.endpointType },
            { id: 'created', header: 'Created', sortingField: 'created', cell: (r) => formatDateTime(r.created) },
          ]}
        />
        {creating && <CreateApiModal instance={instance} rest={rest} v2={v2} onClose={() => setCreating(false)} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function useFunctions(instance: Instance) {
  const lambda = useService(instance, 'lambda');
  const fns = useAsync(() => lambda.readAll<{ FunctionName: string; FunctionArn: string; Runtime?: string }>('ListFunctions', {}, 'Functions', 'Marker', 'NextMarker'), [lambda.readAll]);
  const options = (fns.data ?? []).map((f) => ({ value: f.FunctionArn, label: f.FunctionName, description: f.Runtime }));
  return { lambda, fns, options };
}

function FunctionSelect({ fnState, value, onChange, label = 'Lambda function', description }: { fnState: ReturnType<typeof useFunctions>; value: string; onChange(v: string): void; label?: ReactNode; description?: string }) {
  const { fns, options } = fnState;
  const current = options.find((o) => o.value === value) ?? (value ? { value, label: functionName(value) } : null);
  return (
    <FormField label={label} errorText={fns.error?.message} description={!fns.loading && options.length === 0 ? 'No functions yet. Create one in Lambda first.' : description}>
      <Select selectedOption={current} options={options} onChange={(e) => onChange(e.detail.selectedOption.value!)} placeholder="Choose a function"
        statusType={fns.loading ? 'loading' : 'finished'} filteringType="auto" empty="No functions" />
    </FormField>
  );
}

/** Lets API Gateway invoke the function, like the console does when you pick a Lambda integration. */
async function grantInvoke(lambda: Svc, functionArn: string, apiId: string, region: string, scope: string) {
  await ignoreConflict(lambda.write('AddPermission', {
    FunctionName: functionArn,
    StatementId: `emulator-console-${apiId}-${Date.now().toString(36)}`,
    Action: 'lambda:InvokeFunction',
    Principal: 'apigateway.amazonaws.com',
    SourceArn: `arn:aws:execute-api:${region}:${accountFromArn(functionArn)}:${apiId}/${scope}`,
  }));
}

function CreateApiModal({ instance, rest, v2, onClose }: { instance: Instance; rest: Svc; v2: Svc; onClose(): void }) {
  const navigate = useNavigate();
  const fnState = useFunctions(instance);
  const [protocol, setProtocol] = useState<'REST' | 'HTTP' | 'WEBSOCKET'>('HTTP');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [endpointType, setEndpointType] = useState('REGIONAL');
  const [fn, setFn] = useState('');
  const [routeExpr, setRouteExpr] = useState('$request.body.action');
  return (
    <FormModal title="Create API" submitLabel="Create API" size="large" onClose={onClose} disabled={!name || (protocol === 'WEBSOCKET' && !routeExpr)}
      onSubmit={async () => {
        if (protocol === 'REST') {
          const out = await rest.write<RestApi>('CreateRestApi', { name, description: description || undefined, endpointConfiguration: { types: [endpointType] } }, `Created REST API ${name}`);
          navigate(`${BASE}/rest/${out.id}`);
          return;
        }
        const out = await v2.write<V2Api>('CreateApi', {
          Name: name, ProtocolType: protocol, Description: description || undefined,
          ...(protocol === 'HTTP' && fn ? { Target: fn } : {}),
          ...(protocol === 'WEBSOCKET' ? { RouteSelectionExpression: routeExpr } : {}),
        }, `Created ${protocol === 'HTTP' ? 'HTTP' : 'WebSocket'} API ${name}`);
        if (protocol === 'HTTP' && fn) await grantInvoke(fnState.lambda, fn, out.ApiId, instance.region, '*');
        navigate(`${BASE}/v2/${out.ApiId}`);
      }}>
      <FormField label="API type">
        <Tiles value={protocol} onChange={(e) => setProtocol(e.detail.value as typeof protocol)} columns={3} items={[
          { value: 'HTTP', label: 'HTTP API', description: 'Low-latency APIs with Lambda or HTTP backends.' },
          { value: 'REST', label: 'REST API', description: 'Resources, methods and integrations you define one by one.' },
          { value: 'WEBSOCKET', label: 'WebSocket API', description: 'Persistent connections with route selection.' },
        ]} />
      </FormField>
      <FormField label="API name"><Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus ariaRequired /></FormField>
      <FormField label={<Optional>Description</Optional>}><Input value={description} onChange={(e) => setDescription(e.detail.value)} /></FormField>
      {protocol === 'REST' && (
        <FormField label="API endpoint type">
          <Select selectedOption={{ value: endpointType, label: endpointTypeLabel(endpointType) }} onChange={(e) => setEndpointType(e.detail.selectedOption.value!)}
            options={[{ value: 'REGIONAL', label: 'Regional' }, { value: 'EDGE', label: 'Edge' }, { value: 'PRIVATE', label: 'Private' }]} />
        </FormField>
      )}
      {protocol === 'HTTP' && (
        <>
          <FunctionSelect fnState={fnState} value={fn} onChange={setFn} label={<Optional>Lambda integration</Optional>}
            description="Adds a $default route to this function and an auto-deployed $default stage. API Gateway is allowed to invoke the function." />
          {fn && <Button variant="inline-link" formAction="none" onClick={() => setFn('')}>Clear function</Button>}
        </>
      )}
      {protocol === 'WEBSOCKET' && (
        <FormField label="Route selection expression" description="Picks a route from each message, for example $request.body.action.">
          <Input value={routeExpr} onChange={(e) => setRouteExpr(e.detail.value)} />
        </FormField>
      )}
    </FormModal>
  );
}

function DeleteApiButton({ svc, label, op, input }: { svc: Svc; label: string; op: string; input: Record<string, unknown> }) {
  const navigate = useNavigate();
  const [confirmNode, confirm] = useConfirm();
  return (
    <>
      {confirmNode}
      <Button disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => confirm({
        title: `Delete API ${label}?`, body: 'The API, its stages and deployments are deleted.',
        onConfirm: async () => { await svc.write(op, input, `Deleted ${label}`); navigate(BASE); },
      })}>Delete API</Button>
    </>
  );
}

function InvokeUrl({ url }: { url: string }) {
  return <CopyToClipboard variant="inline" textToCopy={url} copyButtonAriaLabel="Copy invoke URL" copySuccessText="Invoke URL copied" copyErrorText="Couldn't copy" />;
}

// ---------------------------------------------------------------------------
// REST API detail

function RestApiView({ instance, model, apiId }: Omit<ServiceViewProps, 'subpath'> & { apiId: string }) {
  const [params, setParams] = useSearchParams();
  const svc = useService(instance, 'api-gateway');
  const api = useAsync(() => svc.read<RestApi>('GetRestApi', { restApiId: apiId }), [svc.read, apiId]);
  const tab = params.get('tab') ?? 'resources';
  const title = api.data?.name ?? apiId;
  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: 'APIs', href: BASE }, { text: title, href: `${BASE}/rest/${apiId}` }]} title={title}
        description={api.data ? `REST API · ${apiId} · ${endpointTypeLabel(api.data.endpointConfiguration?.types?.[0])}` : undefined}
        actions={<DeleteApiButton svc={svc} label={title} op="DeleteRestApi" input={{ restApiId: apiId }} />} />
    }>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={svc.readOnly} />
        {api.error ? <ErrorAlert error={api.error} onRetry={api.reload} /> : (
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            { id: 'resources', label: 'Resources', content: <RestResources instance={instance} svc={svc} apiId={apiId} /> },
            { id: 'stages', label: 'Stages', content: <RestStages instance={instance} svc={svc} apiId={apiId} /> },
            {
              id: 'settings', label: 'API settings', content: api.data && (
                <SpaceBetween size="l">
                  <Container header={<Header variant="h2">API details</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'Name', value: api.data.name },
                      { label: 'API ID', value: <span className="es-mono">{api.data.id}</span> },
                      { label: 'Description', value: api.data.description || '—' },
                      { label: 'API endpoint type', value: endpointTypeLabel(api.data.endpointConfiguration?.types?.[0]) },
                      { label: 'API key source', value: api.data.apiKeySource ?? '—' },
                      { label: 'Default endpoint', value: api.data.disableExecuteApiEndpoint ? 'Inactive' : 'Active' },
                      { label: 'Root resource ID', value: <span className="es-mono">{api.data.rootResourceId}</span> },
                      { label: 'Created', value: formatDateTime(api.data.createdDate) },
                    ]} />
                  </Container>
                  <ExpandableSection headerText="Raw API" variant="container"><JsonCode value={api.data} /></ExpandableSection>
                </SpaceBetween>
              ),
            },
          ]} />
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

interface TreeNode { key: string; resource: Resource; method?: string; children: TreeNode[] }

function buildTree(resources: Resource[]): TreeNode[] {
  const byParent = new Map<string, Resource[]>();
  for (const r of resources) {
    const p = r.parentId ?? '';
    byParent.set(p, [...(byParent.get(p) ?? []), r]);
  }
  const make = (r: Resource): TreeNode => ({
    key: r.id,
    resource: r,
    children: [
      ...Object.keys(r.resourceMethods ?? {}).sort().map((m) => ({ key: `${r.id}:${m}`, resource: r, method: m, children: [] })),
      ...(byParent.get(r.id) ?? []).sort((a, b) => a.path.localeCompare(b.path)).map(make),
    ],
  });
  const ids = new Set(resources.map((r) => r.id));
  return resources.filter((r) => !r.parentId || !ids.has(r.parentId)).sort((a, b) => a.path.localeCompare(b.path)).map(make);
}

function flatten(nodes: TreeNode[]): TreeNode[] {
  return nodes.flatMap((n) => [n, ...flatten(n.children)]);
}

function RestResources({ instance, svc, apiId }: { instance: Instance; svc: Svc; apiId: string }) {
  const resources = useAsync(() => svc.readAll<Resource>('GetResources', { restApiId: apiId, embed: ['methods'], limit: 500 }, 'items', 'position', 'position'), [svc.readAll, apiId]);
  const tree = useMemo(() => buildTree(resources.data ?? []), [resources.data]);
  const all = useMemo(() => flatten(tree), [tree]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selectedKey, setSelectedKey] = useState<string>();
  const [modal, setModal] = useState<'resource' | 'method' | 'integration'>();
  const [confirmNode, confirm] = useConfirm();
  const selected = all.find((n) => n.key === selectedKey) ?? all[0];
  const resource = selected?.resource;
  const method = selected?.method ? resource?.resourceMethods?.[selected.method] : undefined;
  const isRoot = resource && !resource.parentId;
  const ro = svc.readOnly;

  const deleteSelected = () => {
    if (!resource) return;
    if (selected.method) {
      confirm({
        title: `Delete method ${selected.method} ${resource.path}?`, body: 'The method, its integration and responses are deleted. Deploy the API to apply the change to a stage.',
        onConfirm: async () => { await svc.write('DeleteMethod', { restApiId: apiId, resourceId: resource.id, httpMethod: selected.method }, `Deleted ${selected.method} ${resource.path}`); setSelectedKey(resource.id); resources.reload(); },
      });
    } else {
      confirm({
        title: `Delete resource ${resource.path}?`, body: 'The resource, its methods and all child resources are deleted.',
        onConfirm: async () => { await svc.write('DeleteResource', { restApiId: apiId, resourceId: resource.id }, `Deleted ${resource.path}`); setSelectedKey(resource.parentId); resources.reload(); },
      });
    }
  };

  return (
    <>
      {confirmNode}
      {resources.error ? <ErrorAlert error={resources.error} onRetry={resources.reload} /> : (
        <Grid gridDefinition={[{ colspan: { default: 12, m: 4 } }, { colspan: { default: 12, m: 8 } }]}>
          <Table<TreeNode>
            variant="container" items={tree} trackBy="key" loading={resources.loading && !resources.data} loadingText="Loading resources"
            selectionType="single" selectedItems={selected ? [selected] : []} onSelectionChange={(e) => setSelectedKey(e.detail.selectedItems[0]?.key)}
            onRowClick={(e) => setSelectedKey(e.detail.item.key)}
            ariaLabels={{ itemSelectionLabel: (_d, n) => `Select ${n.method ?? n.resource.path}`, selectionGroupLabel: 'Resources' }}
            expandableRows={{
              getItemChildren: (n) => n.children,
              isItemExpandable: (n) => n.children.length > 0,
              expandedItems: all.filter((n) => n.children.length > 0 && !collapsed.has(n.key)),
              onExpandableItemToggle: (e) => setCollapsed((prev) => {
                const next = new Set(prev);
                if (e.detail.expanded) next.delete(e.detail.item.key); else next.add(e.detail.item.key);
                return next;
              }),
            }}
            header={
              <Header variant="h2" actions={
                <SpaceBetween direction="horizontal" size="xs">
                  <Button iconName="refresh" ariaLabel="Refresh resources" loading={resources.loading && Boolean(resources.data)} onClick={resources.reload} />
                  <Button variant="primary" disabled={ro || !resource} disabledReason={ro ? READ_ONLY_HINT : undefined} onClick={() => setModal('resource')}>Create resource</Button>
                </SpaceBetween>
              }>Resources</Header>
            }
            columnDefinitions={[{
              id: 'path', header: 'Path', cell: (n) => (n.method
                ? <Box fontWeight="bold" color="text-status-info">{n.method}</Box>
                : <span className="es-mono">{n.resource.parentId ? `/${n.resource.pathPart}` : '/'}</span>),
            }]}
            empty={<EmptyState title="No resources" />}
          />
          <div>
            {resource && !selected.method && (
              <ResourcePanel resource={resource} isRoot={Boolean(isRoot)} ro={ro} onDelete={deleteSelected} onCreateMethod={() => setModal('method')} onSelectMethod={(m) => setSelectedKey(`${resource.id}:${m}`)} />
            )}
            {resource && selected.method && method && (
              <MethodPanel instance={instance} svc={svc} apiId={apiId} resource={resource} method={method} onDelete={deleteSelected} onEdit={() => setModal('integration')} />
            )}
          </div>
        </Grid>
      )}
      {modal === 'resource' && resource && (
        <CreateResourceModal svc={svc} apiId={apiId} parent={resource} onClose={() => setModal(undefined)} onDone={(id) => { setSelectedKey(id); resources.reload(); }} />
      )}
      {(modal === 'method' || modal === 'integration') && resource && (
        <MethodModal instance={instance} svc={svc} apiId={apiId} resource={resource} existing={modal === 'integration' ? method : undefined}
          onClose={() => setModal(undefined)} onDone={(m) => { setSelectedKey(`${resource.id}:${m}`); resources.reload(); }} />
      )}
    </>
  );
}

function ResourcePanel({ resource, isRoot, ro, onDelete, onCreateMethod, onSelectMethod }: { resource: Resource; isRoot: boolean; ro: boolean; onDelete(): void; onCreateMethod(): void; onSelectMethod(m: string): void }) {
  const methods = Object.values(resource.resourceMethods ?? {});
  return (
    <SpaceBetween size="l">
      <Container header={
        <Header variant="h2" actions={
          <SpaceBetween direction="horizontal" size="xs">
            <Button disabled={ro || isRoot} disabledReason={ro ? READ_ONLY_HINT : 'The root resource can\'t be deleted.'} onClick={onDelete}>Delete resource</Button>
          </SpaceBetween>
        }>Resource details</Header>
      }>
        <KeyValuePairs columns={3} items={[
          { label: 'Path', value: <span className="es-mono">{resource.path}</span> },
          { label: 'Resource ID', value: <span className="es-mono">{resource.id}</span> },
          { label: 'Parent ID', value: <span className="es-mono">{resource.parentId ?? '—'}</span> },
        ]} />
      </Container>
      <Table<Method>
        variant="container" items={methods} trackBy="httpMethod"
        header={<Header variant="h2" counter={`(${methods.length})`} actions={<Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={onCreateMethod}>Create method</Button>}>Methods</Header>}
        empty={<EmptyState title="No methods" action={<Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={onCreateMethod}>Create method</Button>}>Add a method to handle requests to this path.</EmptyState>}
        columnDefinitions={[
          { id: 'method', header: 'Method', cell: (m) => <Link onFollow={(e) => { e.preventDefault(); onSelectMethod(m.httpMethod); }}>{m.httpMethod}</Link> },
          { id: 'integration', header: 'Integration type', cell: (m) => integrationLabel(m.methodIntegration?.type) },
          { id: 'target', header: 'Target', cell: (m) => integrationTarget(m) },
          { id: 'auth', header: 'Authorization', cell: (m) => m.authorizationType ?? 'NONE' },
          { id: 'key', header: 'API key', cell: (m) => (m.apiKeyRequired ? 'Required' : 'Not required') },
        ]}
      />
    </SpaceBetween>
  );
}

function integrationTarget(m: Method): string {
  const i = m.methodIntegration;
  if (!i) return '—';
  const fn = functionFromUri(i.uri);
  if (fn) return functionName(fn);
  if (i.type === 'MOCK') return 'Mock response';
  return i.uri ?? '—';
}

function CreateResourceModal({ svc, apiId, parent, onClose, onDone }: { svc: Svc; apiId: string; parent: Resource; onClose(): void; onDone(id: string): void }) {
  const [part, setPart] = useState('');
  const error = part && !/^(\{[a-zA-Z0-9._-]+\+?\}|[a-zA-Z0-9._~-]+)$/.test(part) ? 'Use letters, numbers and - . _ ~, or a {parameter} or {proxy+}.' : undefined;
  const prefix = parent.path === '/' ? '/' : `${parent.path}/`;
  return (
    <FormModal title="Create resource" submitLabel="Create resource" onClose={onClose} disabled={!part || Boolean(error)}
      onSubmit={async () => {
        const out = await svc.write<Resource>('CreateResource', { restApiId: apiId, parentId: parent.id, pathPart: part }, `Created ${prefix}${part}`);
        onDone(out.id);
      }}>
      <FormField label="Resource path" description="The parent path. Select another resource to nest under it."><Input value={prefix} disabled /></FormField>
      <FormField label="Resource name" errorText={error} description="Use {name} for a path parameter or {proxy+} for a catch-all.">
        <Input value={part} onChange={(e) => setPart(e.detail.value.trim())} placeholder="pets" autoFocus ariaRequired />
      </FormField>
      <Button variant="inline-link" formAction="none" onClick={() => setPart('{proxy+}')}>Use a proxy resource ({'{proxy+}'})</Button>
    </FormModal>
  );
}

type IntegrationKind = 'LAMBDA' | 'HTTP' | 'MOCK';
const MOCK_BODY = '{\n  "message": "Hello from a mock integration"\n}';

function MethodModal({ instance, svc, apiId, resource, existing, onClose, onDone }: {
  instance: Instance; svc: Svc; apiId: string; resource: Resource; existing?: Method; onClose(): void; onDone(method: string): void;
}) {
  const fnState = useFunctions(instance);
  const integ = existing?.methodIntegration;
  const existingFn = functionFromUri(integ?.uri);
  const taken = new Set(Object.keys(resource.resourceMethods ?? {}));
  const firstFree = HTTP_METHODS.find((m) => !taken.has(m)) ?? 'GET';
  const [httpMethod, setHttpMethod] = useState(existing?.httpMethod ?? (taken.has('GET') ? firstFree : 'GET'));
  const [kind, setKind] = useState<IntegrationKind>(existingFn ? 'LAMBDA' : integ?.type?.startsWith('HTTP') ? 'HTTP' : integ?.type === 'MOCK' ? 'MOCK' : 'LAMBDA');
  const [fn, setFn] = useState(existingFn ?? '');
  const [proxy, setProxy] = useState(integ ? integ.type === 'AWS_PROXY' || integ.type === 'HTTP_PROXY' : true);
  const [url, setUrl] = useState(integ?.type?.startsWith('HTTP') ? integ.uri ?? '' : '');
  const [endpointMethod, setEndpointMethod] = useState(integ?.type?.startsWith('HTTP') ? integ.httpMethod ?? 'GET' : 'GET');
  const [mockBody, setMockBody] = useState(integ?.integrationResponses?.['200']?.responseTemplates?.['application/json'] ?? MOCK_BODY);
  const urlError = url && !/^https?:\/\/\S+$/.test(url) ? 'Enter an http:// or https:// URL.' : undefined;
  const ready = kind === 'LAMBDA' ? Boolean(fn) : kind === 'HTTP' ? Boolean(url) && !urlError : true;
  const label = `${httpMethod} ${resource.path}`;
  return (
    <FormModal title={existing ? `Edit integration: ${label}` : 'Create method'} submitLabel={existing ? 'Save' : 'Create method'} size="large" onClose={onClose}
      disabled={!ready || (!existing && taken.has(httpMethod))}
      description={`Resource ${resource.path}. Deploy the API to a stage to apply changes there.`}
      onSubmit={async () => {
        const base = { restApiId: apiId, resourceId: resource.id, httpMethod };
        if (!existing) await svc.write('PutMethod', { ...base, authorizationType: 'NONE' });
        const msg = existing ? `Saved integration for ${label}` : `Created ${label}`;
        const type = kind === 'LAMBDA' ? (proxy ? 'AWS_PROXY' : 'AWS') : kind === 'HTTP' ? (proxy ? 'HTTP_PROXY' : 'HTTP') : 'MOCK';
        const isProxy = type === 'AWS_PROXY' || type === 'HTTP_PROXY';
        const done = isProxy ? msg : undefined;
        if (kind === 'LAMBDA') {
          await svc.write('PutIntegration', { ...base, type, integrationHttpMethod: 'POST', uri: lambdaIntegrationUri(instance.region, fn) }, done);
          const path = resource.path.replace(/\{[^}]+\}/g, '*');
          await grantInvoke(fnState.lambda, fn, apiId, instance.region, `*/${httpMethod === 'ANY' ? '*' : httpMethod}${path}`);
        } else if (kind === 'HTTP') {
          await svc.write('PutIntegration', { ...base, type, integrationHttpMethod: endpointMethod, uri: url }, done);
        } else {
          await svc.write('PutIntegration', { ...base, type, requestTemplates: { 'application/json': '{"statusCode": 200}' } });
        }
        if (!isProxy) {
          await ignoreConflict(svc.write('PutMethodResponse', { ...base, statusCode: '200' }));
          await svc.write('PutIntegrationResponse', { ...base, statusCode: '200', ...(type === 'MOCK' ? { responseTemplates: { 'application/json': mockBody } } : {}) }, msg);
        }
        onDone(httpMethod);
      }}>
      {!existing && (
        <FormField label="Method type" errorText={taken.has(httpMethod) ? `${httpMethod} already exists on this resource.` : undefined}>
          <Select selectedOption={{ value: httpMethod, label: httpMethod }} onChange={(e) => setHttpMethod(e.detail.selectedOption.value!)}
            options={HTTP_METHODS.map((m) => ({ value: m, label: m, disabled: taken.has(m) }))} />
        </FormField>
      )}
      <FormField label="Integration type">
        <Tiles value={kind} onChange={(e) => setKind(e.detail.value as IntegrationKind)} columns={3} items={[
          { value: 'LAMBDA', label: 'Lambda function', description: 'Invoke a function in this emulator.' },
          { value: 'HTTP', label: 'HTTP', description: 'Forward the request to an HTTP endpoint.' },
          { value: 'MOCK', label: 'Mock', description: 'Return a fixed response.' },
        ]} />
      </FormField>
      {kind === 'LAMBDA' && (
        <>
          <Toggle checked={proxy} onChange={(e) => setProxy(e.detail.checked)} description="Send the whole request to the function and return its response as is.">Lambda proxy integration</Toggle>
          <FunctionSelect fnState={fnState} value={fn} onChange={setFn} />
          <Box color="text-body-secondary" fontSize="body-s">API Gateway is given permission to invoke the function.</Box>
        </>
      )}
      {kind === 'HTTP' && (
        <>
          <Toggle checked={proxy} onChange={(e) => setProxy(e.detail.checked)} description="Pass the request and response through unchanged.">HTTP proxy integration</Toggle>
          <FormField label="HTTP method">
            <Select selectedOption={{ value: endpointMethod, label: endpointMethod }} onChange={(e) => setEndpointMethod(e.detail.selectedOption.value!)} options={HTTP_METHODS.map((m) => ({ value: m, label: m }))} />
          </FormField>
          <FormField label="Endpoint URL" errorText={urlError} description="The emulator can only reach endpoints it serves itself. Other URLs fail with a configuration error.">
            <Input value={url} onChange={(e) => setUrl(e.detail.value.trim())} placeholder="https://example.com/{proxy}" />
          </FormField>
        </>
      )}
      {kind === 'MOCK' && (
        <FormField label="Response body" description="Returned with status 200 for application/json requests." stretch>
          <div className="es-json-editor"><Textarea value={mockBody} onChange={(e) => setMockBody(e.detail.value)} rows={5} spellcheck={false} ariaLabel="Mock response body" /></div>
        </FormField>
      )}
    </FormModal>
  );
}

function MethodPanel({ instance, svc, apiId, resource, method, onDelete, onEdit }: { instance: Instance; svc: Svc; apiId: string; resource: Resource; method: Method; onDelete(): void; onEdit(): void }) {
  const [tab, setTab] = useState('details');
  const i = method.methodIntegration;
  const fn = functionFromUri(i?.uri);
  const ro = svc.readOnly;
  return (
    <SpaceBetween size="m">
      <Header variant="h2" actions={
        <SpaceBetween direction="horizontal" size="xs">
          <Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={onDelete}>Delete method</Button>
          <Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={onEdit}>Edit integration</Button>
        </SpaceBetween>
      }>{method.httpMethod} {resource.path}</Header>
      <Tabs activeTabId={tab} onChange={(e) => setTab(e.detail.activeTabId)} tabs={[
        {
          id: 'details', label: 'Method details', content: (
            <SpaceBetween size="l">
              <Container header={<Header variant="h3">Method request</Header>}>
                <KeyValuePairs columns={3} items={[
                  { label: 'Authorization', value: method.authorizationType ?? 'NONE' },
                  { label: 'API key required', value: method.apiKeyRequired ? 'True' : 'False' },
                  { label: 'Method responses', value: Object.keys(method.methodResponses ?? {}).join(', ') || '—' },
                ]} />
              </Container>
              <Container header={<Header variant="h3">Integration request</Header>}>
                {i ? (
                  <KeyValuePairs columns={3} items={[
                    { label: 'Integration type', value: integrationLabel(i.type) },
                    fn
                      ? { label: 'Lambda function', value: <LinkTo to={`/services/lambda/${encodeURIComponent(functionName(fn))}`}>{functionName(fn)}</LinkTo> }
                      : { label: 'Endpoint', value: <span className="es-mono">{i.uri ?? (i.type === 'MOCK' ? 'Mock' : '—')}</span> },
                    { label: 'HTTP method', value: i.httpMethod ?? '—' },
                    { label: 'Timeout', value: i.timeoutInMillis ? `${i.timeoutInMillis} ms` : '—' },
                    { label: 'Passthrough behavior', value: i.passthroughBehavior ?? '—' },
                    { label: 'Integration responses', value: Object.keys(i.integrationResponses ?? {}).join(', ') || (i.type?.endsWith('_PROXY') ? 'Proxy' : '—') },
                  ]} />
                ) : <Alert type="warning" action={<Button onClick={onEdit} disabled={ro}>Set up integration</Button>}>This method has no integration, so requests to it fail.</Alert>}
              </Container>
              <ExpandableSection headerText="Raw method" variant="container"><JsonCode value={method} /></ExpandableSection>
            </SpaceBetween>
          ),
        },
        { id: 'test', label: 'Test', content: <TestMethod key={`${resource.id}:${method.httpMethod}`} instance={instance} svc={svc} apiId={apiId} resource={resource} method={method.httpMethod} /> },
      ]} />
    </SpaceBetween>
  );
}

function TestMethod({ svc, apiId, resource, method }: { instance: Instance; svc: Svc; apiId: string; resource: Resource; method: string }) {
  const [path, setPath] = useState(resource.path);
  const [query, setQuery] = useState('');
  const [headers, setHeaders] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [result, setResult] = useState<TestInvokeResult>();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const q = query.trim().replace(/^\?/, '');
      setResult(await svc.write<TestInvokeResult>('TestInvokeMethod', {
        restApiId: apiId, resourceId: resource.id, httpMethod: method,
        pathWithQueryString: `${path || '/'}${q ? `?${q}` : ''}`,
        headers: parseHeaders(headers),
        ...(hasBody && body ? { body } : {}),
      }));
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(false);
    }
  };
  const pretty = result?.body ? prettyBody(result.body, result.headers?.['Content-Type'] ?? result.headers?.['content-type'] ?? '') : undefined;
  return (
    <SpaceBetween size="l">
      <Container header={<Header variant="h3" description="Calls the method with TestInvokeMethod, without deploying. Stage variables and authorizers are skipped."
        actions={<Button variant="primary" loading={busy} disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => void run()}>Test</Button>}>Test request</Header>}>
        <SpaceBetween size="m">
          <FormField label="Path" description={/\{/.test(resource.path) ? 'Replace each {parameter} with a value.' : undefined}>
            <Input value={path} onChange={(e) => setPath(e.detail.value)} />
          </FormField>
          <FormField label="Query string" description="For example, name=value&other=1"><Input value={query} onChange={(e) => setQuery(e.detail.value)} /></FormField>
          <FormField label="Headers" description="One header per line, as name: value." stretch>
            <div className="es-json-editor"><Textarea value={headers} onChange={(e) => setHeaders(e.detail.value)} rows={3} spellcheck={false} placeholder="content-type: application/json" ariaLabel="Request headers" /></div>
          </FormField>
          {hasBody && (
            <FormField label="Request body" stretch>
              <div className="es-json-editor"><Textarea value={body} onChange={(e) => setBody(e.detail.value)} rows={5} spellcheck={false} ariaLabel="Request body" /></div>
            </FormField>
          )}
        </SpaceBetween>
      </Container>
      {error && <ErrorAlert header="Test failed" error={error} />}
      {result && (
        <Container header={<Header variant="h3">Response</Header>}>
          <SpaceBetween size="m">
            <KeyValuePairs columns={2} items={[
              { label: 'Status', value: <StatusIndicator type={(result.status ?? 0) < 400 ? 'success' : 'error'}>{String(result.status ?? '—')}</StatusIndicator> },
              { label: 'Latency', value: formatMs(result.latency) },
            ]} />
            <FormField label="Response body" stretch>
              {pretty ? <Code content={pretty.text} language={pretty.language === 'text' ? 'text' : pretty.language} /> : <Box color="text-body-secondary">No body</Box>}
            </FormField>
            <ExpandableSection headerText="Response headers"><JsonCode value={result.headers ?? {}} /></ExpandableSection>
            <ExpandableSection headerText="Log" defaultExpanded>{result.log ? <Code content={result.log} /> : <Box color="text-body-secondary">No log</Box>}</ExpandableSection>
          </SpaceBetween>
        </Container>
      )}
    </SpaceBetween>
  );
}

function RestStages({ instance, svc, apiId }: { instance: Instance; svc: Svc; apiId: string }) {
  const stages = useAsync(async () => (await svc.read<{ item?: RestStage[] }>('GetStages', { restApiId: apiId })).item ?? [], [svc.read, apiId]);
  const [selected, setSelected] = useState<RestStage[]>([]);
  const [deploying, setDeploying] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const stage = selected[0] && stages.data?.find((s) => s.stageName === selected[0].stageName);
  const ro = svc.readOnly;
  return (
    <SpaceBetween size="l">
      {confirmNode}
      <ResourceTable<RestStage>
        variant="container" title="Stages" items={stages.data} loading={stages.loading} error={stages.error} onRefresh={stages.reload}
        trackBy="stageName" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
        filterPlaceholder="Find stages" emptyTitle="No stages" emptyBody="Deploy the API to create a stage and get an invoke URL."
        emptyAction={<Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setDeploying(true)}>Deploy API</Button>}
        actions={
          <>
            <Button disabled={ro || !stage} disabledReason={ro ? READ_ONLY_HINT : undefined} onClick={() => confirm({
              title: `Delete stage ${stage!.stageName}?`, body: 'The stage stops serving requests. Its deployments are kept.',
              onConfirm: async () => { await svc.write('DeleteStage', { restApiId: apiId, stageName: stage!.stageName }, `Deleted stage ${stage!.stageName}`); setSelected([]); stages.reload(); },
            })}>Delete</Button>
            <Button variant="primary" disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setDeploying(true)}>Deploy API</Button>
          </>
        }
        columns={[
          { id: 'name', header: 'Stage name', sortingField: 'stageName', cell: (s) => s.stageName },
          { id: 'deployment', header: 'Deployment', cell: (s) => <span className="es-mono">{s.deploymentId ?? '—'}</span> },
          { id: 'description', header: 'Description', cell: (s) => s.description || '—' },
          { id: 'url', header: 'Invoke URL', cell: (s) => <span className="es-mono">{invokeUrl(instance, apiId, s.stageName)}</span> },
          { id: 'updated', header: 'Last updated', sortingField: 'lastUpdatedDate', cell: (s) => formatDateTime(s.lastUpdatedDate ?? s.createdDate) },
        ]}
      />
      {stage ? <StageDetails instance={instance} apiId={apiId} stage={stage.stageName} details={[
        { label: 'Deployment ID', value: <span className="es-mono">{stage.deploymentId ?? '—'}</span> },
        { label: 'Created', value: formatDateTime(stage.createdDate) },
        { label: 'Stage variables', value: Object.keys(stage.variables ?? {}).length ? <JsonCode value={stage.variables} /> : '—' },
      ]} raw={stage} /> : stages.data?.length ? <Box color="text-body-secondary">Select a stage to see its invoke URL.</Box> : null}
      {deploying && <DeployModal svc={svc} apiId={apiId} stages={stages.data ?? []} onClose={() => setDeploying(false)} onDone={(name) => { stages.reload(); setSelected([{ stageName: name }]); }} />}
    </SpaceBetween>
  );
}

function StageDetails({ instance, apiId, stage, details, raw, websocketEndpoint }: {
  instance: Instance; apiId: string; stage: string; details: Array<{ label: string; value: ReactNode }>; raw: unknown; websocketEndpoint?: string;
}) {
  const url = websocketEndpoint ? `${websocketEndpoint.replace(/\/$/, '')}/${stage}` : invokeUrl(instance, apiId, stage);
  const curl = websocketEndpoint ? `# wscat --no-check -c ${url}` : `curl -i ${url}/`;
  return (
    <Container header={<Header variant="h2" description={websocketEndpoint ? 'The emulator serves this WebSocket API on its own port.' : 'The emulator serves deployed stages at this URL through the Emulator Console proxy. No signing is needed.'}>Stage details: {stage}</Header>}>
      <SpaceBetween size="l">
        <KeyValuePairs columns={2} items={[
          { label: 'Invoke URL', value: <InvokeUrl url={url} /> },
          { label: 'URL in AWS', value: <span className="es-mono">{awsInvokeUrl(instance.region, apiId, stage, Boolean(websocketEndpoint))}</span> },
          ...details,
        ]} />
        <FormField label="Try it" stretch><Code content={curl} language="sh" /></FormField>
        <ExpandableSection headerText="Raw stage"><JsonCode value={raw} /></ExpandableSection>
      </SpaceBetween>
    </Container>
  );
}

const NEW_STAGE = '__new__';

function DeployModal({ svc, apiId, stages, onClose, onDone }: { svc: Svc; apiId: string; stages: RestStage[]; onClose(): void; onDone(stage: string): void }) {
  const [target, setTarget] = useState(stages[0]?.stageName ?? NEW_STAGE);
  const [name, setName] = useState(stages.length ? '' : 'dev');
  const [description, setDescription] = useState('');
  const stageName = target === NEW_STAGE ? name : target;
  const nameError = target === NEW_STAGE && name && !STAGE_NAME.test(name) ? 'Letters, numbers, - and _ only.' : target === NEW_STAGE && stages.some((s) => s.stageName === name) ? 'A stage with this name exists. Choose it above.' : undefined;
  return (
    <FormModal title="Deploy API" submitLabel="Deploy" onClose={onClose} disabled={!stageName || Boolean(nameError)}
      description="Creates a deployment, a snapshot of the API, and points the stage at it."
      onSubmit={async () => {
        await svc.write('CreateDeployment', { restApiId: apiId, stageName, description: description || undefined }, `Deployed to ${stageName}`);
        onDone(stageName);
      }}>
      <FormField label="Stage">
        <Select selectedOption={target === NEW_STAGE ? { value: NEW_STAGE, label: 'New stage' } : { value: target, label: target }} onChange={(e) => setTarget(e.detail.selectedOption.value!)}
          options={[...stages.map((s) => ({ value: s.stageName, label: s.stageName })), { value: NEW_STAGE, label: 'New stage' }]} />
      </FormField>
      {target === NEW_STAGE && <FormField label="Stage name" errorText={nameError}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="dev" autoFocus /></FormField>}
      <FormField label={<Optional>Deployment description</Optional>}><Input value={description} onChange={(e) => setDescription(e.detail.value)} /></FormField>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// HTTP and WebSocket API detail

function V2ApiView({ instance, model, apiId }: Omit<ServiceViewProps, 'subpath'> & { apiId: string }) {
  const [params, setParams] = useSearchParams();
  const svc = useService(instance, 'apigatewayv2');
  const api = useAsync(() => svc.read<V2Api>('GetApi', { ApiId: apiId }), [svc.read, apiId]);
  const integrations = useAsync(() => svc.readAll<V2Integration>('GetIntegrations', { ApiId: apiId }, 'Items', 'NextToken', 'NextToken'), [svc.readAll, apiId]);
  const tab = params.get('tab') ?? 'routes';
  const title = api.data?.Name ?? apiId;
  const ws = api.data?.ProtocolType === 'WEBSOCKET';
  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: 'APIs', href: BASE }, { text: title, href: `${BASE}/v2/${apiId}` }]} title={title}
        description={api.data ? `${ws ? 'WebSocket' : 'HTTP'} API · ${apiId}` : undefined}
        actions={<DeleteApiButton svc={svc} label={title} op="DeleteApi" input={{ ApiId: apiId }} />} />
    }>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={svc.readOnly} />
        {api.error ? <ErrorAlert error={api.error} onRetry={api.reload} /> : api.data && (
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            { id: 'routes', label: 'Routes', content: <V2Routes svc={svc} api={api.data} integrations={integrations.data ?? []} /> },
            { id: 'integrations', label: 'Integrations', content: <V2Integrations instance={instance} svc={svc} api={api.data} integrations={integrations} /> },
            { id: 'stages', label: 'Stages', content: <V2Stages instance={instance} svc={svc} api={api.data} /> },
            {
              id: 'settings', label: 'API settings', content: (
                <SpaceBetween size="l">
                  <Container header={<Header variant="h2">API details</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'Name', value: api.data.Name },
                      { label: 'API ID', value: <span className="es-mono">{api.data.ApiId}</span> },
                      { label: 'Protocol', value: ws ? 'WebSocket' : 'HTTP' },
                      { label: 'Description', value: api.data.Description || '—' },
                      { label: 'Route selection expression', value: <span className="es-mono">{api.data.RouteSelectionExpression ?? '—'}</span> },
                      { label: 'Default endpoint', value: api.data.DisableExecuteApiEndpoint ? 'Inactive' : <span className="es-mono">{api.data.ApiEndpoint ?? '—'}</span> },
                      { label: 'Created', value: formatDateTime(api.data.CreatedDate) },
                    ]} />
                  </Container>
                  <ExpandableSection headerText="Raw API" variant="container"><JsonCode value={api.data} /></ExpandableSection>
                </SpaceBetween>
              ),
            },
          ]} />
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

function v2Target(i?: V2Integration): string {
  if (!i) return '—';
  const fn = functionFromUri(i.IntegrationUri);
  return fn ? functionName(fn) : i.IntegrationUri ?? i.IntegrationType;
}

function V2Routes({ svc, api, integrations }: { svc: Svc; api: V2Api; integrations: V2Integration[] }) {
  const routes = useAsync(() => svc.readAll<V2Route>('GetRoutes', { ApiId: api.ApiId }, 'Items', 'NextToken', 'NextToken'), [svc.readAll, api.ApiId]);
  const [selected, setSelected] = useState<V2Route[]>([]);
  const [modal, setModal] = useState<'create' | 'attach'>();
  const [confirmNode, confirm] = useConfirm();
  const byId = new Map(integrations.map((i) => [i.IntegrationId, i]));
  const route = selected[0];
  const ro = svc.readOnly;
  return (
    <>
      {confirmNode}
      <ResourceTable<V2Route>
        variant="container" title="Routes" items={routes.data} loading={routes.loading} error={routes.error} onRefresh={routes.reload}
        trackBy="RouteId" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
        filterPlaceholder="Find routes" emptyTitle="No routes"
        emptyBody={api.ProtocolType === 'WEBSOCKET' ? 'Add $connect, $disconnect, $default or custom routes.' : 'Add a route like GET /pets, or $default to catch everything.'}
        emptyAction={<Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setModal('create')}>Create route</Button>}
        actions={
          <>
            <ButtonDropdown disabled={ro || !route} disabledReason={ro ? READ_ONLY_HINT : undefined} onItemClick={(e) => {
              if (e.detail.id === 'attach') setModal('attach');
              if (e.detail.id === 'delete') confirm({
                title: `Delete route ${route.RouteKey}?`, body: 'Requests that matched this route stop being handled by it. Stages with auto-deploy pick up the change.',
                onConfirm: async () => { await svc.write('DeleteRoute', { ApiId: api.ApiId, RouteId: route.RouteId }, `Deleted route ${route.RouteKey}`); setSelected([]); routes.reload(); },
              });
            }} items={[{ id: 'attach', text: 'Attach integration' }, { id: 'delete', text: 'Delete' }]}>Actions</ButtonDropdown>
            <Button variant="primary" disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setModal('create')}>Create route</Button>
          </>
        }
        columns={[
          { id: 'key', header: 'Route', sortingField: 'RouteKey', cell: (r) => <span className="es-mono">{r.RouteKey}</span> },
          { id: 'integration', header: 'Integration', cell: (r) => { const i = byId.get(r.Target?.replace('integrations/', '') ?? ''); return i ? `${integrationLabel(i.IntegrationType)}: ${v2Target(i)}` : r.Target ?? 'None'; } },
          { id: 'auth', header: 'Authorization', cell: (r) => r.AuthorizationType ?? 'NONE' },
          { id: 'id', header: 'Route ID', cell: (r) => <span className="es-mono">{r.RouteId}</span> },
          { id: 'managed', header: 'Managed', cell: (r) => (r.ApiGatewayManaged ? 'Quick create' : '—') },
        ]}
      />
      {modal && (
        <RouteModal svc={svc} api={api} integrations={integrations} existing={modal === 'attach' ? route : undefined}
          onClose={() => setModal(undefined)} onDone={() => { setSelected([]); routes.reload(); }} />
      )}
    </>
  );
}

function RouteModal({ svc, api, integrations, existing, onClose, onDone }: { svc: Svc; api: V2Api; integrations: V2Integration[]; existing?: V2Route; onClose(): void; onDone(): void }) {
  const ws = api.ProtocolType === 'WEBSOCKET';
  const [method, setMethod] = useState('GET');
  const [path, setPath] = useState('/');
  const [catchAll, setCatchAll] = useState(false);
  const [wsKey, setWsKey] = useState('$default');
  const [target, setTarget] = useState(existing?.Target?.replace('integrations/', '') ?? '');
  const routeKey = ws ? wsKey : catchAll ? '$default' : `${method} ${path}`;
  const pathError = !ws && !catchAll && !/^\/[\w{}+./~-]*$/.test(path) ? 'Start with / and use letters, numbers, {parameters} or {proxy+}.' : undefined;
  const options = [{ value: '', label: 'No integration' }, ...integrations.map((i) => ({ value: i.IntegrationId, label: `${integrationLabel(i.IntegrationType)}: ${v2Target(i)}`, description: i.IntegrationId }))];
  return (
    <FormModal title={existing ? `Attach integration: ${existing.RouteKey}` : 'Create route'} submitLabel={existing ? 'Save' : 'Create route'} onClose={onClose}
      disabled={!existing && (!routeKey.trim() || Boolean(pathError))}
      onSubmit={async () => {
        if (existing) {
          await svc.write('UpdateRoute', { ApiId: api.ApiId, RouteId: existing.RouteId, Target: target ? `integrations/${target}` : '' }, `Saved route ${existing.RouteKey}`);
        } else {
          await svc.write('CreateRoute', { ApiId: api.ApiId, RouteKey: routeKey, ...(target ? { Target: `integrations/${target}` } : {}) }, `Created route ${routeKey}`);
        }
        onDone();
      }}>
      {!existing && (ws ? (
        <FormField label="Route key" description="$connect, $disconnect, $default, or a value your route selection expression returns.">
          <Input value={wsKey} onChange={(e) => setWsKey(e.detail.value.trim())} autoFocus />
        </FormField>
      ) : (
        <>
          <Toggle checked={catchAll} onChange={(e) => setCatchAll(e.detail.checked)} description="Matches requests no other route matches.">$default route</Toggle>
          {!catchAll && (
            <SpaceBetween direction="horizontal" size="xs">
              <FormField label="Method">
                <Select selectedOption={{ value: method, label: method }} onChange={(e) => setMethod(e.detail.selectedOption.value!)} options={HTTP_METHODS.map((m) => ({ value: m, label: m }))} />
              </FormField>
              <FormField label="Path" errorText={pathError}><Input value={path} onChange={(e) => setPath(e.detail.value.trim())} placeholder="/pets/{id}" autoFocus /></FormField>
            </SpaceBetween>
          )}
        </>
      ))}
      <FormField label="Integration" description={integrations.length ? undefined : 'No integrations yet. Create one on the Integrations tab.'}>
        <Select selectedOption={options.find((o) => o.value === target) ?? options[0]} options={options} onChange={(e) => setTarget(e.detail.selectedOption.value ?? '')} />
      </FormField>
    </FormModal>
  );
}

function V2Integrations({ instance, svc, api, integrations }: { instance: Instance; svc: Svc; api: V2Api; integrations: AsyncState<V2Integration[]> }) {
  const [selected, setSelected] = useState<V2Integration[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const integ = selected[0];
  const ro = svc.readOnly;
  return (
    <>
      {confirmNode}
      <ResourceTable<V2Integration>
        variant="container" title="Integrations" items={integrations.data} loading={integrations.loading} error={integrations.error} onRefresh={integrations.reload}
        trackBy="IntegrationId" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
        filterPlaceholder="Find integrations" emptyTitle="No integrations" emptyBody="An integration connects routes to a Lambda function or an HTTP endpoint."
        emptyAction={<Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create integration</Button>}
        actions={
          <>
            <Button disabled={ro || !integ} disabledReason={ro ? READ_ONLY_HINT : undefined} onClick={() => confirm({
              title: `Delete integration ${integ.IntegrationId}?`, body: 'Detach it from all routes first. Deleting an integration that a route still uses fails.',
              onConfirm: async () => { await svc.write('DeleteIntegration', { ApiId: api.ApiId, IntegrationId: integ.IntegrationId }, `Deleted integration ${integ.IntegrationId}`); setSelected([]); integrations.reload(); },
            })}>Delete</Button>
            <Button variant="primary" disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create integration</Button>
          </>
        }
        columns={[
          { id: 'id', header: 'Integration ID', cell: (i) => <span className="es-mono">{i.IntegrationId}</span> },
          { id: 'type', header: 'Type', sortingField: 'IntegrationType', cell: (i) => integrationLabel(i.IntegrationType) },
          {
            id: 'target', header: 'Target', cell: (i) => {
              const fn = functionFromUri(i.IntegrationUri);
              return fn ? <LinkTo to={`/services/lambda/${encodeURIComponent(functionName(fn))}`}>{functionName(fn)}</LinkTo> : <span className="es-mono">{i.IntegrationUri ?? '—'}</span>;
            },
          },
          { id: 'method', header: 'Method', cell: (i) => i.IntegrationMethod ?? '—' },
          { id: 'payload', header: 'Payload format', cell: (i) => i.PayloadFormatVersion ?? '—' },
          { id: 'timeout', header: 'Timeout', cell: (i) => (i.TimeoutInMillis ? `${i.TimeoutInMillis} ms` : '—') },
        ]}
      />
      {creating && <CreateV2IntegrationModal instance={instance} svc={svc} api={api} onClose={() => setCreating(false)} onDone={integrations.reload} />}
    </>
  );
}

function CreateV2IntegrationModal({ instance, svc, api, onClose, onDone }: { instance: Instance; svc: Svc; api: V2Api; onClose(): void; onDone(): void }) {
  const ws = api.ProtocolType === 'WEBSOCKET';
  const fnState = useFunctions(instance);
  const [kind, setKind] = useState<'LAMBDA' | 'HTTP' | 'MOCK'>('LAMBDA');
  const [fn, setFn] = useState('');
  const [url, setUrl] = useState('');
  const [method, setMethod] = useState('ANY');
  const [payload, setPayload] = useState('2.0');
  const urlError = url && !/^https?:\/\/\S+$/.test(url) ? 'Enter an http:// or https:// URL.' : undefined;
  const ready = kind === 'LAMBDA' ? Boolean(fn) : kind === 'HTTP' ? Boolean(url) && !urlError : true;
  return (
    <FormModal title="Create integration" submitLabel="Create integration" size="large" onClose={onClose} disabled={!ready}
      onSubmit={async () => {
        let input: Record<string, unknown>;
        if (kind === 'LAMBDA') {
          input = ws
            ? { IntegrationType: 'AWS_PROXY', IntegrationUri: lambdaIntegrationUri(instance.region, fn), IntegrationMethod: 'POST' }
            : { IntegrationType: 'AWS_PROXY', IntegrationUri: fn, PayloadFormatVersion: payload };
        } else if (kind === 'HTTP') {
          input = { IntegrationType: 'HTTP_PROXY', IntegrationUri: url, IntegrationMethod: method, ...(ws ? {} : { PayloadFormatVersion: '1.0' }) };
        } else {
          input = { IntegrationType: 'MOCK' };
        }
        await svc.write('CreateIntegration', { ApiId: api.ApiId, ...input }, 'Created integration');
        if (kind === 'LAMBDA') await grantInvoke(fnState.lambda, fn, api.ApiId, instance.region, '*');
        onDone();
      }}>
      <FormField label="Integration type">
        <Tiles value={kind} onChange={(e) => setKind(e.detail.value as typeof kind)} columns={ws ? 3 : 2} items={[
          { value: 'LAMBDA', label: 'Lambda function', description: 'Invoke a function in this emulator.' },
          { value: 'HTTP', label: 'HTTP URI', description: 'Forward requests to an HTTP endpoint.' },
          ...(ws ? [{ value: 'MOCK', label: 'Mock', description: 'Respond without a backend.' }] : []),
        ]} />
      </FormField>
      {kind === 'LAMBDA' && (
        <>
          <FunctionSelect fnState={fnState} value={fn} onChange={setFn} />
          {!ws && (
            <FormField label="Payload format version">
              <Select selectedOption={{ value: payload, label: payload }} onChange={(e) => setPayload(e.detail.selectedOption.value!)} options={[{ value: '2.0', label: '2.0' }, { value: '1.0', label: '1.0' }]} />
            </FormField>
          )}
          <Box color="text-body-secondary" fontSize="body-s">API Gateway is given permission to invoke the function.</Box>
        </>
      )}
      {kind === 'HTTP' && (
        <>
          <FormField label="HTTP method">
            <Select selectedOption={{ value: method, label: method }} onChange={(e) => setMethod(e.detail.selectedOption.value!)} options={HTTP_METHODS.map((m) => ({ value: m, label: m }))} />
          </FormField>
          <FormField label="URL" errorText={urlError} description="The emulator can only reach endpoints it serves itself.">
            <Input value={url} onChange={(e) => setUrl(e.detail.value.trim())} placeholder="https://example.com" />
          </FormField>
        </>
      )}
      <Box color="text-body-secondary" fontSize="body-s">Attach the integration to a route on the Routes tab.</Box>
    </FormModal>
  );
}

function V2Stages({ instance, svc, api }: { instance: Instance; svc: Svc; api: V2Api }) {
  const stages = useAsync(() => svc.readAll<V2Stage>('GetStages', { ApiId: api.ApiId }, 'Items', 'NextToken', 'NextToken'), [svc.readAll, api.ApiId]);
  const [selected, setSelected] = useState<V2Stage[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const [deploying, setDeploying] = useState(false);
  const [deployError, setDeployError] = useState<Error>();
  const ws = api.ProtocolType === 'WEBSOCKET';
  const stage = selected[0] && stages.data?.find((s) => s.StageName === selected[0].StageName);
  const ro = svc.readOnly;
  return (
    <SpaceBetween size="l">
      {confirmNode}
      {deployError && <ErrorAlert header="Deploy failed" error={deployError} />}
      <ResourceTable<V2Stage>
        variant="container" title="Stages" items={stages.data} loading={stages.loading} error={stages.error} onRefresh={stages.reload}
        trackBy="StageName" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
        filterPlaceholder="Find stages" emptyTitle="No stages" emptyBody="Create a stage to serve the API."
        emptyAction={<Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create stage</Button>}
        actions={
          <>
            <Button disabled={ro || !stage} disabledReason={ro ? READ_ONLY_HINT : undefined} onClick={() => confirm({
              title: `Delete stage ${stage!.StageName}?`, body: 'The stage stops serving requests.',
              onConfirm: async () => { await svc.write('DeleteStage', { ApiId: api.ApiId, StageName: stage!.StageName }, `Deleted stage ${stage!.StageName}`); setSelected([]); stages.reload(); },
            })}>Delete</Button>
            <Button loading={deploying} disabled={ro || !stage || stage.AutoDeploy} disabledReason={ro ? READ_ONLY_HINT : stage?.AutoDeploy ? 'This stage deploys changes automatically.' : 'Select a stage.'} onClick={async () => {
              setDeploying(true);
              setDeployError(undefined);
              try { await svc.write('CreateDeployment', { ApiId: api.ApiId, StageName: stage!.StageName }, `Deployed to ${stage!.StageName}`); } catch (e) { setDeployError(e as Error); } finally { setDeploying(false); }
              stages.reload();
            }}>Deploy</Button>
            <Button variant="primary" disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create stage</Button>
          </>
        }
        columns={[
          { id: 'name', header: 'Stage name', sortingField: 'StageName', cell: (s) => <span className="es-mono">{s.StageName}</span> },
          { id: 'auto', header: 'Auto-deploy', cell: (s) => (s.AutoDeploy ? 'Enabled' : 'Disabled') },
          { id: 'deployment', header: 'Deployment', cell: (s) => <span className="es-mono">{s.DeploymentId ?? '—'}</span> },
          { id: 'url', header: 'Invoke URL', cell: (s) => <span className="es-mono">{ws ? `${api.ApiEndpoint ?? ''}/${s.StageName}` : invokeUrl(instance, api.ApiId, s.StageName)}</span> },
          { id: 'updated', header: 'Last updated', sortingField: 'LastUpdatedDate', cell: (s) => formatDateTime(s.LastUpdatedDate ?? s.CreatedDate) },
        ]}
      />
      {stage ? <StageDetails instance={instance} apiId={api.ApiId} stage={stage.StageName} websocketEndpoint={ws ? api.ApiEndpoint : undefined} raw={stage} details={[
        { label: 'Auto-deploy', value: stage.AutoDeploy ? 'Enabled' : 'Disabled' },
        { label: 'Deployment ID', value: <span className="es-mono">{stage.DeploymentId ?? '—'}</span> },
        { label: 'Last deployment status', value: stage.LastDeploymentStatusMessage ?? '—' },
      ]} /> : stages.data?.length ? <Box color="text-body-secondary">Select a stage to see its invoke URL.</Box> : null}
      {creating && <CreateV2StageModal svc={svc} api={api} onClose={() => setCreating(false)} onDone={(n) => { stages.reload(); setSelected([{ StageName: n }]); }} />}
    </SpaceBetween>
  );
}

function CreateV2StageModal({ svc, api, onClose, onDone }: { svc: Svc; api: V2Api; onClose(): void; onDone(name: string): void }) {
  const [name, setName] = useState(api.ProtocolType === 'HTTP' ? '$default' : 'production');
  const [auto, setAuto] = useState(true);
  const error = name && name !== '$default' && !STAGE_NAME.test(name) ? 'Letters, numbers, - and _ only, or $default.' : undefined;
  return (
    <FormModal title="Create stage" submitLabel="Create stage" onClose={onClose} disabled={!name || Boolean(error)}
      onSubmit={async () => {
        await svc.write('CreateStage', { ApiId: api.ApiId, StageName: name, AutoDeploy: auto }, `Created stage ${name}`);
        onDone(name);
      }}>
      <FormField label="Stage name" errorText={error} description={api.ProtocolType === 'HTTP' ? '$default serves the API at the base URL with no stage prefix.' : undefined}>
        <Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus />
      </FormField>
      <Toggle checked={auto} onChange={(e) => setAuto(e.detail.checked)} description="Deploy every change to routes and integrations automatically.">Automatic deployment</Toggle>
    </FormModal>
  );
}
