// Service-level console: home page, side navigation, operations list and routing to resource pages.
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Badge from '@cloudscape-design/components/badge';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import Link from '@cloudscape-design/components/link';
import Pagination from '@cloudscape-design/components/pagination';
import SideNavigation, { type SideNavigationProps } from '@cloudscape-design/components/side-navigation';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import TextFilter from '@cloudscape-design/components/text-filter';
import type { InstanceInfo, ServiceModel } from '../../../src/shared/types';
import { isReadOnlyOperation } from '../../../src/shared/ops';
import { EmptyState, HttpStatus } from '../components/common';
import { api } from '../lib/api';
import { useApp, useInventory } from '../lib/app-context';
import { formatNumber, formatTime } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { ServiceHeader } from '../services/ServiceHeader';
import { READ_ONLY_HINT } from '../services/_shared';
import { humanize, lowerLabel } from './naming';
import { base, createHint, listHref, ResourceDetailPage, ResourceFormPage, ResourceListPage } from './ResourcePages';
import { inferResources, type ServiceResources } from './resources';

export function useServiceResources(model?: ServiceModel): ServiceResources | undefined {
  return useMemo(() => (model ? inferResources(model) : undefined), [model]);
}

/** True when the sub-path belongs to the generic console rather than a dedicated view. */
export function isGenericPath(subpath: string): boolean {
  return subpath === 'operations' || subpath === 'resources' || subpath.startsWith('resources/');
}

// Console names where the SDK id reads poorly as a heading.
const SHORT_NAMES: Record<string, string> = {
  sfn: 'Step Functions', 'cognito-identity-provider': 'Cognito user pools', 'api-gateway': 'API Gateway', 'route-53': 'Route 53',
  'elastic-load-balancing-v2': 'Load balancing', 'secrets-manager': 'Secrets Manager', ssm: 'Systems Manager',
};

export function ServiceNavigation({ model, resources, dedicated, dedicatedNav, activeHref }: {
  model: ServiceModel; resources: ServiceResources; dedicated: boolean;
  dedicatedNav?: Array<{ text: string; subpath: string }>; activeHref: string;
}) {
  const navigate = useNavigate();
  const top = resources.types.filter((t) => !t.parent && t.parentParams.length === 0);
  const nested = resources.types.filter((t) => t.parent || t.parentParams.length > 0);
  const resourceLinks: SideNavigationProps.Item[] = top.map((t) => ({ type: 'link', text: t.pluralLabel, href: listHref(model, t) }));
  const items: SideNavigationProps.Item[] = [
    ...(dedicatedNav?.length
      ? dedicatedNav.map((n): SideNavigationProps.Item => ({ type: 'link', text: n.text, href: `${base(model)}${n.subpath ? `/${n.subpath}` : ''}` }))
      : [{ type: 'link', text: dedicated ? 'Overview' : 'Dashboard', href: base(model) } as SideNavigationProps.Item]),
    ...(resourceLinks.length
      ? [dedicated
        ? { type: 'expandable-link-group', text: 'All resource types', href: `${base(model)}/resources`, items: resourceLinks } as SideNavigationProps.Item
        : { type: 'section', text: 'Resources', items: resourceLinks, defaultExpanded: true } as SideNavigationProps.Item]
      : []),
    ...(nested.length && !dedicated
      ? [{ type: 'section', text: 'Nested resources', defaultExpanded: false, items: nested.map((t): SideNavigationProps.Item => ({ type: 'link', text: t.pluralLabel, href: listHref(model, t) })) } as SideNavigationProps.Item]
      : []),
    { type: 'divider' },
    { type: 'link', text: `Operations (${Object.keys(model.operations).length})`, href: `${base(model)}/operations` },
    { type: 'link', text: 'Requests', href: `/calls?service=${model.id}` },
    { type: 'link', text: 'API explorer', href: `/explorer?service=${model.id}` },
    { type: 'divider' },
    { type: 'link', text: 'All services', href: '/services' },
    { type: 'link', text: 'Console home', href: '/' },
  ];
  return (
    <SideNavigation
      header={{ text: SHORT_NAMES[model.id] ?? (model.sdkId.length <= 28 ? model.sdkId : model.title), href: base(model) }}
      activeHref={activeHref}
      items={items}
      onFollow={(e) => { e.preventDefault(); navigate(e.detail.href); }}
    />
  );
}

export function OperationsPage({ model }: { model: ServiceModel }) {
  const navigate = useNavigate();
  const ops = useMemo(() => Object.entries(model.operations).map(([name, op]) => ({ name, ...op, gapCount: op.gaps?.length ?? 0, write: !isReadOnlyOperation(name, op.readonly) })), [model]);
  const { items, collectionProps, filterProps, paginationProps, filteredItemsCount } = useCollection(ops, {
    filtering: { filteringFunction: (o, t) => o.name.toLowerCase().includes(t.toLowerCase()) || (o.doc ?? '').toLowerCase().includes(t.toLowerCase()), noMatch: <EmptyState title="No matching operations" /> },
    sorting: { defaultState: { sortingColumn: { sortingField: 'name' } } },
    pagination: { pageSize: 50 },
  });
  return (
    <SpaceBetween size="l">
      <ServiceHeader model={model} trail={[{ text: 'Operations', href: '#' }]} crumbsOnly />
      <Table
        {...collectionProps}
        variant="full-page"
        stickyHeader
        items={items}
        trackBy="name"
        header={<Header variant="awsui-h1-sticky" counter={`(${ops.length})`} description="Every API operation, with emulator support. Choose one to call it in the API explorer.">Operations</Header>}
        filter={<TextFilter {...filterProps} filteringPlaceholder="Find an operation" countText={`${filteredItemsCount ?? 0} matches`} />}
        pagination={<Pagination {...paginationProps} />}
        columnDefinitions={[
          { id: 'name', header: 'Operation', sortingField: 'name', cell: (o) => <Link onFollow={(e) => { e.preventDefault(); navigate(`/explorer?service=${model.id}&operation=${o.name}`); }} href={`/explorer?service=${model.id}&operation=${o.name}`}>{o.name}</Link> },
          { id: 'support', header: 'Emulator support', sortingField: 'stub', cell: (o) => (o.stub ? <StatusIndicator type="warning">Not implemented (501)</StatusIndicator> : o.gapCount ? <StatusIndicator type="info">Known gaps ({o.gapCount})</StatusIndicator> : <StatusIndicator type="success">Implemented</StatusIndicator>) },
          { id: 'fidelity', header: 'Fidelity steps', cell: (o) => (o.fidelity ? `${o.fidelity.pass} pass / ${o.fidelity.fail} fail` : '—') },
          { id: 'kind', header: 'Kind', sortingField: 'write', cell: (o) => (o.write ? <Badge>write</Badge> : <Badge color="green">read</Badge>), width: 90 },
          { id: 'doc', header: 'Description', cell: (o) => <span className="es-truncate" title={o.doc}>{o.doc ?? ''}</span> },
        ]}
      />
    </SpaceBetween>
  );
}

function RecentRequests({ instance, model }: { instance: InstanceInfo; model: ServiceModel }) {
  const navigate = useNavigate();
  const { callsVersion } = useApp();
  const calls = useAsync(() => api.calls({ instanceId: instance.id, service: model.id, limit: 8 }), [instance.id, model.id, callsVersion]);
  return (
    <Table
      variant="container"
      loading={calls.loading && !calls.data}
      items={calls.data?.calls ?? []}
      header={<Header variant="h2" counter={calls.data ? `(${formatNumber(calls.data.total)})` : undefined} description="Recent calls to this service from your code and the console"
        actions={<Button onClick={() => navigate(`/calls?service=${model.id}`)}>View all</Button>}>Recent requests</Header>}
      empty={<EmptyState title="No requests yet">Calls your code makes to {model.title} through the proxy show up here.</EmptyState>}
      onRowClick={(e) => navigate(`/calls?service=${model.id}&call=${e.detail.item.id}`)}
      columnDefinitions={[
        { id: 'time', header: 'Time', cell: (c) => <span className="es-mono">{formatTime(c.ts)}</span>, width: 130 },
        { id: 'op', header: 'Operation', cell: (c) => c.operation ?? c.path },
        { id: 'status', header: 'Status', cell: (c) => <HttpStatus status={c.status} errorCode={c.errorCode} /> },
        { id: 'client', header: 'Client', cell: (c) => (c.source === 'console' ? 'Console' : c.client ?? '—') },
      ]}
    />
  );
}

/** Home page of a service without a dedicated view: its resource types, support and recent requests. */
export function ServiceHome({ instance, model, resources }: { instance: InstanceInfo; model: ServiceModel; resources: ServiceResources }) {
  const navigate = useNavigate();
  const { catalog, settings } = useApp();
  const readOnly = Boolean(settings?.readOnly);
  const { snapshot } = useInventory(instance.id);
  const summary = catalog?.services.find((s) => s.id === model.id);
  const scanned = snapshot?.services.find((s) => s.service === model.id);
  const counts = new Map(scanned?.items.map((i) => [i.operation, Math.max(0, i.count - i.builtIn)]) ?? []);
  const top = resources.types.filter((t) => !t.parent && t.parentParams.length === 0);
  const creatable = resources.types.filter((t) => t.createOp && !t.parent && t.parentParams.length === 0);
  const f = summary?.fidelity;
  const total = f ? f.wirePass + f.wireFail + f.behavioralPass + f.behavioralFail : 0;
  const sorted = [...top].sort((a, b) => (counts.get(b.listOp!) ?? -1) - (counts.get(a.listOp!) ?? -1));

  return (
    <SpaceBetween size="l">
      <ServiceHeader
        model={model}
        description={<>{model.sdkId} · <span className="es-mono">{model.id}</span> · {model.protocol}</>}
        actions={creatable.length > 0 && (
          <ButtonDropdown variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT}
            items={creatable.map((t) => ({ id: t.noun, text: t.label, description: createHint(model, t) }))}
            onItemClick={(e) => navigate(`${base(model)}/resources/${e.detail.id}/create`)}>Create resource</ButtonDropdown>
        )}
      />
      <Container header={<Header variant="h2">Emulator support</Header>}>
        <ColumnLayout columns={4} variant="text-grid">
          <div><Box variant="awsui-key-label">Resources in this emulator</Box><Box variant="awsui-value-large">{scanned ? formatNumber(Math.max(0, scanned.total)) : '—'}</Box></div>
          <div><Box variant="awsui-key-label">Operations implemented</Box><Box variant="awsui-value-large">{summary ? `${summary.opCount - summary.stubCount}/${summary.opCount}` : '—'}</Box></div>
          <div><Box variant="awsui-key-label">Fidelity tests passing</Box><Box variant="awsui-value-large">{total ? `${Math.round(((f!.wirePass + f!.behavioralPass) / total) * 100)}%` : '—'}</Box></div>
          <div><Box variant="awsui-key-label">Known gaps</Box><Box variant="awsui-value-large">{summary ? formatNumber(summary.gapCount) : '—'}</Box></div>
        </ColumnLayout>
      </Container>
      <Table
        variant="container"
        items={sorted}
        header={<Header variant="h2" counter={`(${top.length})`} description="Resource types in this API. Counts come from the latest scan of this emulator.">Resources</Header>}
        empty={<EmptyState title="No resource types found">This API has no list operations. Use <Link onFollow={(e) => { e.preventDefault(); navigate(`${base(model)}/operations`); }} href={`${base(model)}/operations`}>Operations</Link> or the API explorer.</EmptyState>}
        columnDefinitions={[
          { id: 'type', header: 'Resource type', cell: (t) => <Link href={listHref(model, t)} onFollow={(e) => { e.preventDefault(); navigate(listHref(model, t)); }}>{t.pluralLabel}</Link> },
          { id: 'count', header: 'Count', width: 110, cell: (t) => { const c = counts.get(t.listOp!); return c === undefined ? '—' : c ? <b>{formatNumber(c)}</b> : '0'; } },
          { id: 'ops', header: 'You can', cell: (t) => [t.createOp && 'create', t.getOp && 'view', t.updateOp && 'edit', t.deleteOp && 'delete', t.actions.length && `${t.actions.length} more actions`].filter(Boolean).join(', ') },
          { id: 'children', header: 'Contains', cell: (t) => t.children.map((c) => resources.byNoun.get(c)?.pluralLabel).filter(Boolean).join(', ') || '—' },
          {
            id: 'create', header: '', width: 160,
            cell: (t) => t.createOp && <Button variant="inline-link" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${base(model)}/resources/${t.noun}/create`)}>Create {lowerLabel(t.noun)}</Button>,
          },
        ]}
      />
      <RecentRequests instance={instance} model={model} />
    </SpaceBetween>
  );
}

function AllResources({ model, resources }: { model: ServiceModel; resources: ServiceResources }) {
  const navigate = useNavigate();
  return (
    <SpaceBetween size="l">
      <ServiceHeader model={model} trail={[{ text: 'Resource types', href: '#' }]} title="Resource types" hideServiceButtons
        description="Every resource type in this API, including ones the rich view doesn't cover." />
      <Table
        variant="container"
        items={resources.types}
        columnDefinitions={[
          { id: 'type', header: 'Resource type', cell: (t) => <Link href={listHref(model, t)} onFollow={(e) => { e.preventDefault(); navigate(listHref(model, t)); }}>{t.pluralLabel}</Link> },
          { id: 'parent', header: 'Belongs to', cell: (t) => (t.parent ? resources.byNoun.get(t.parent)?.label : t.parentParams.map(humanize).join(', ')) || '—' },
          { id: 'list', header: 'Listed with', cell: (t) => <span className="es-mono">{t.listOp}</span> },
        ]}
      />
    </SpaceBetween>
  );
}

/** Renders a generic console page for /services/<id>/<subpath>, or undefined if the path isn't generic. */
export function GenericPage({ instance, model, resources, subpath }: { instance: InstanceInfo; model: ServiceModel; resources: ServiceResources; subpath: string }) {
  if (subpath === 'operations') return <OperationsPage model={model} />;
  if (subpath === 'resources') return <AllResources model={model} resources={resources} />;
  const [, noun, page] = subpath.split('/');
  const t = resources.byNoun.get(noun ?? '');
  if (!t) return <ServiceHome instance={instance} model={model} resources={resources} />;
  const key = `${instance.id}:${t.noun}`;
  if (page === 'detail') return <ResourceDetailPage key={key} instance={instance} model={model} resources={resources} t={t} />;
  if (page === 'create' && t.createOp) return <ResourceFormPage key={`${key}:c`} instance={instance} model={model} resources={resources} t={t} mode="create" />;
  if (page === 'edit' && t.updateOp) return <ResourceFormPage key={`${key}:e`} instance={instance} model={model} resources={resources} t={t} mode="edit" />;
  return <ResourceListPage key={key} instance={instance} model={model} resources={resources} t={t} />;
}
