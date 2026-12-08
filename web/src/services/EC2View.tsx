import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Alert from '@cloudscape-design/components/alert';
import AttributeEditor from '@cloudscape-design/components/attribute-editor';
import Autosuggest from '@cloudscape-design/components/autosuggest';
import Badge from '@cloudscape-design/components/badge';
import Box from '@cloudscape-design/components/box';
import BreadcrumbGroup from '@cloudscape-design/components/breadcrumb-group';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown, { type ButtonDropdownProps } from '@cloudscape-design/components/button-dropdown';
import Checkbox from '@cloudscape-design/components/checkbox';
import CollectionPreferences from '@cloudscape-design/components/collection-preferences';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Grid from '@cloudscape-design/components/grid';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import Modal from '@cloudscape-design/components/modal';
import Multiselect from '@cloudscape-design/components/multiselect';
import Pagination from '@cloudscape-design/components/pagination';
import RadioGroup from '@cloudscape-design/components/radio-group';
import Select, { type SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import TextFilter from '@cloudscape-design/components/text-filter';
import Textarea from '@cloudscape-design/components/textarea';
import type { InstanceInfo, ServiceModel } from '../../../src/shared/types';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert } from './_shared';
import { Code, EmptyState, ErrorAlert, useConfirm } from '../components/common';
import { useApp } from '../lib/app-context';
import { useAsync, useLocalStorage } from '../lib/hooks';
import { downloadText, formatDateTime, pluralize } from '../lib/format';
import {
  NOT_SUPPORTED, RULE_TYPES, TRANSITIONAL, VOLUME_TYPES, diffTags, draftErrors, draftFromRule, instanceState, ipVersion, isCidr4, memoryText,
  nameOf, newDraft, planRuleChanges, portRangeText, protocolLabel, resourceState, routeDestination, routeTarget, ruleSource, ruleTypeOf,
  supported, tagSpec, toBase64,
  type Address, type AvailabilityZone, type Image, type Instance, type InstanceStatusInfo, type InstanceTypeInfo, type InternetGateway,
  type KeyPair, type Reservation, type Route, type RouteTable, type RuleDraft, type SecurityGroup, type SgRule, type Subnet, type Tag, type Tagged,
  type Volume, type Vpc,
} from './_ec2';

const BASE = '/services/ec2';

interface PageProps { instance: InstanceInfo; model: ServiceModel }

// ============================================================ Router

export default function EC2View({ instance, model, subpath }: ServiceViewProps) {
  const parts = subpath.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  const [section = '', id, action] = parts;
  const p = { instance, model };
  switch (section) {
    case 'instances':
      if (id === 'launch') return <LaunchInstance {...p} />;
      return id ? <InstanceDetail {...p} id={id} /> : <InstancesPage {...p} />;
    case 'vpcs':
      return id ? <VpcDetail {...p} id={id} /> : <VpcsPage {...p} />;
    case 'subnets':
      return <SubnetsPage {...p} />;
    case 'security-groups':
      if (id && (action === 'edit-inbound' || action === 'edit-outbound')) return <EditRules {...p} id={id} egress={action === 'edit-outbound'} />;
      return id ? <SecurityGroupDetail {...p} id={id} /> : <SecurityGroupsPage {...p} />;
    case 'key-pairs':
      return <KeyPairsPage {...p} />;
    case 'volumes':
      return <VolumesPage {...p} />;
    case 'amis':
      return <AmisPage {...p} />;
    case 'elastic-ips':
      return <ElasticIpsPage {...p} />;
    case 'internet-gateways':
      return <InternetGatewaysPage {...p} />;
    case 'route-tables':
      return id ? <RouteTableDetail {...p} id={id} /> : <RouteTablesPage {...p} />;
    default:
      return <Dashboard {...p} />;
  }
}

// ============================================================ Data access

function useEc2(instance: InstanceInfo) {
  const svc = useService(instance, 'ec2');
  const { notify } = useApp();
  const { read, readAll } = svc;
  const api = useMemo(() => ({
    instances: (input: Record<string, unknown> = {}) => readAll<Reservation>('DescribeInstances', input, 'Reservations').then((rs) => rs.flatMap((r) => r.Instances ?? [])),
    vpcs: (input: Record<string, unknown> = {}) => readAll<Vpc>('DescribeVpcs', input, 'Vpcs'),
    subnets: (input: Record<string, unknown> = {}) => readAll<Subnet>('DescribeSubnets', input, 'Subnets'),
    securityGroups: (input: Record<string, unknown> = {}) => readAll<SecurityGroup>('DescribeSecurityGroups', input, 'SecurityGroups'),
    rules: (groupIds: string[]) => groupIds.length ? readAll<SgRule>('DescribeSecurityGroupRules', { Filters: [{ Name: 'group-id', Values: groupIds }] }, 'SecurityGroupRules') : Promise.resolve([]),
    keyPairs: () => readAll<KeyPair>('DescribeKeyPairs', {}, 'KeyPairs'),
    volumes: (input: Record<string, unknown> = {}) => readAll<Volume>('DescribeVolumes', input, 'Volumes'),
    images: (input: Record<string, unknown> = {}) => readAll<Image>('DescribeImages', input, 'Images'),
    addresses: () => readAll<Address>('DescribeAddresses', {}, 'Addresses'),
    igws: (input: Record<string, unknown> = {}) => readAll<InternetGateway>('DescribeInternetGateways', input, 'InternetGateways'),
    routeTables: (input: Record<string, unknown> = {}) => readAll<RouteTable>('DescribeRouteTables', input, 'RouteTables'),
    zones: () => readAll<AvailabilityZone>('DescribeAvailabilityZones', {}, 'AvailabilityZones'),
    types: (input: Record<string, unknown> = {}) => readAll<InstanceTypeInfo>('DescribeInstanceTypes', input, 'InstanceTypes'),
  }), [readAll]);
  /** Runs an action and shows failures as an error flash. */
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) { notify({ type: 'error', content: (e as Error).message, autoDismissMs: 10000 }); }
  }, [notify]);
  const flash = useCallback((content: string) => notify({ type: 'success', content, autoDismissMs: 4000 }), [notify]);
  return { ...svc, read, api, run, flash };
}

type Ec2 = ReturnType<typeof useEc2>;

const vpcFilter = (vpcId: string) => ({ Filters: [{ Name: 'vpc-id', Values: [vpcId] }] });

/** Reloads every 2 s while `active` is true. */
function usePoll(active: boolean | undefined, reload: () => void, data: unknown) {
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(reload, 2000);
    return () => clearTimeout(t);
  }, [active, reload, data]);
}

/** Props for a button or menu item that may be blocked by read-only mode or a precondition. */
function gate(readOnly: boolean, problem?: string | false): { disabled: boolean; disabledReason?: string } {
  if (readOnly) return { disabled: true, disabledReason: READ_ONLY_HINT };
  if (problem) return { disabled: true, disabledReason: problem };
  return { disabled: false };
}

// ============================================================ Shared UI

function useGo() {
  const navigate = useNavigate();
  return useCallback((to: string) => navigate(to ? `${BASE}/${to}` : BASE), [navigate]);
}

function Ec2Link({ to, children }: { to: string; children: ReactNode }) {
  const go = useGo();
  return <Link href={`${BASE}/${to}`} onFollow={(e) => { e.preventDefault(); go(to); }}>{children}</Link>;
}

/** Link for an ID that may be missing. */
function IdLink({ to, id }: { to: string; id?: string }) {
  if (!id) return <>–</>;
  return <Ec2Link to={`${to}/${encodeURIComponent(id)}`}>{id}</Ec2Link>;
}

function Crumbs({ model, trail }: { model: ServiceModel; trail: Array<{ text: string; to: string }> }) {
  const navigate = useNavigate();
  const items = [{ text: 'Services', href: '/services' }, { text: model.title, href: BASE }, ...trail.map((t) => ({ text: t.text, href: `${BASE}/${t.to}` }))];
  return <BreadcrumbGroup items={items} ariaLabel="Breadcrumbs" onFollow={(e) => { e.preventDefault(); navigate(e.detail.href); }} />;
}

function State({ value, instance }: { value?: string; instance?: boolean }) {
  const [type, label] = instance ? instanceState(value) : resourceState(value);
  return <StatusIndicator type={type}>{label}</StatusIndicator>;
}

function NameCell({ item, isDefault }: { item: Tagged; isDefault?: boolean }) {
  return (
    <SpaceBetween direction="horizontal" size="xs" alignItems="center">
      <span>{nameOf(item) ?? '–'}</span>
      {isDefault && <Badge color="blue">Default</Badge>}
    </SpaceBetween>
  );
}

const yesNo = (v: boolean | undefined) => (v ? 'Yes' : 'No');

interface Column<T> extends TableProps.ColumnDefinition<T> {
  id: string;
  header: string;
  /** Hidden until the user turns it on in preferences. */
  hidden?: boolean;
}

interface TablePrefs {
  pageSize: number;
  wrapLines: boolean;
  stripedRows: boolean;
  contentDisplay?: Array<{ id: string; visible: boolean }>;
}

const PAGE_SIZES = [10, 25, 50, 100].map((v) => ({ value: v, label: `${v} resources` }));

/** Full-page or container table with text filter, sorting, pagination and saved preferences. */
function Ec2Table<T>({
  prefsKey, title, description, items, loading, error, onRefresh, columns, trackBy, selectionType = 'multi', selectedItems, onSelectionChange,
  actions, emptyTitle, emptyBody, emptyAction, filterPlaceholder, variant = 'full-page', defaultFilter, filterExtra, getText,
}: {
  prefsKey: string;
  title: string;
  description?: ReactNode;
  items: T[] | undefined;
  loading: boolean;
  error?: Error;
  onRefresh(): void;
  columns: Column<T>[];
  trackBy: string;
  selectionType?: 'single' | 'multi' | 'none';
  selectedItems?: T[];
  onSelectionChange?(items: T[]): void;
  actions?: ReactNode;
  emptyTitle: string;
  emptyBody?: ReactNode;
  emptyAction?: ReactNode;
  filterPlaceholder: string;
  variant?: TableProps.Variant;
  defaultFilter?: string;
  filterExtra?: ReactNode;
  getText?(item: T): string;
}) {
  const [prefs, setPrefs] = useLocalStorage<TablePrefs>(`emulator-console.ec2.${prefsKey}`, { pageSize: 25, wrapLines: false, stripedRows: false });
  const contentDisplay = useMemo(() => {
    const known = new Set(columns.map((c) => c.id));
    const saved = (prefs.contentDisplay ?? []).filter((c) => known.has(c.id));
    const seen = new Set(saved.map((c) => c.id));
    return [...saved, ...columns.filter((c) => !seen.has(c.id)).map((c) => ({ id: c.id, visible: !c.hidden }))];
  }, [columns, prefs.contentDisplay]);
  const all = items ?? [];
  const clearFilter = useRef<() => void>(() => undefined);
  const { items: page, collectionProps, filterProps, paginationProps, filteredItemsCount, actions: collection } = useCollection(all, {
    filtering: {
      defaultFilteringText: defaultFilter,
      empty: error ? <ErrorAlert error={error} onRetry={onRefresh} /> : <EmptyState title={emptyTitle} action={emptyAction}>{emptyBody}</EmptyState>,
      noMatch: <EmptyState title="No matches" action={<Button onClick={() => clearFilter.current()}>Clear filter</Button>}>We can't find a match.</EmptyState>,
      filteringFunction: (item, text) => (getText ? getText(item) : JSON.stringify(item)).toLowerCase().includes(text.trim().toLowerCase()),
    },
    pagination: { pageSize: prefs.pageSize },
    sorting: {},
  });
  useEffect(() => { clearFilter.current = () => collection.setFiltering(''); });
  const selected = selectedItems ?? [];
  const counter = items ? (selected.length ? `(${selected.length}/${all.length})` : `(${all.length})`) : undefined;
  const idOf = (item: T) => String((item as Record<string, unknown>)[trackBy]);
  const filter = <TextFilter {...filterProps} filteringPlaceholder={filterPlaceholder} filteringAriaLabel={filterPlaceholder} countText={filterProps.filteringText ? pluralize(filteredItemsCount ?? 0, 'match', 'matches') : undefined} />;
  return (
    <Table
      {...collectionProps}
      variant={variant}
      stickyHeader={variant === 'full-page'}
      resizableColumns
      enableKeyboardNavigation
      wrapLines={prefs.wrapLines}
      stripedRows={prefs.stripedRows}
      columnDisplay={contentDisplay}
      loading={loading && !items}
      loadingText={`Loading ${title.toLowerCase()}`}
      items={page}
      trackBy={trackBy}
      columnDefinitions={columns}
      selectionType={selectionType === 'none' ? undefined : selectionType}
      selectedItems={selected}
      onSelectionChange={onSelectionChange ? (e) => onSelectionChange(e.detail.selectedItems) : undefined}
      ariaLabels={{
        itemSelectionLabel: (_d, item) => `Select ${idOf(item)}`,
        allItemsSelectionLabel: () => 'Select all',
        selectionGroupLabel: `${title} selection`,
      }}
      renderAriaLive={({ firstIndex, lastIndex, totalItemsCount }) => `Displaying items ${firstIndex} to ${lastIndex} of ${totalItemsCount}`}
      header={
        <Header
          variant={variant === 'full-page' ? 'awsui-h1-sticky' : 'h2'}
          counter={counter}
          description={description}
          actions={<SpaceBetween direction="horizontal" size="xs"><Button iconName="refresh" ariaLabel={`Refresh ${title.toLowerCase()}`} loading={loading && Boolean(items)} onClick={onRefresh} />{actions}</SpaceBetween>}
        >
          {title}
        </Header>
      }
      filter={filterExtra ? <SpaceBetween direction="horizontal" size="xs"><div style={{ minWidth: 320 }}>{filter}</div>{filterExtra}</SpaceBetween> : filter}
      pagination={<Pagination {...paginationProps} />}
      preferences={
        <CollectionPreferences
          title="Preferences"
          confirmLabel="Confirm"
          cancelLabel="Cancel"
          preferences={{ pageSize: prefs.pageSize, wrapLines: prefs.wrapLines, stripedRows: prefs.stripedRows, contentDisplay }}
          pageSizePreference={{ title: 'Page size', options: PAGE_SIZES }}
          wrapLinesPreference={{ label: 'Wrap lines', description: 'Show full cell content on multiple lines.' }}
          stripedRowsPreference={{ label: 'Striped rows', description: 'Add alternating shading to rows.' }}
          contentDisplayPreference={{ title: 'Column preferences', options: columns.map((c, i) => ({ id: c.id, label: c.header, alwaysVisible: i === 0 })) }}
          onConfirm={({ detail }) => setPrefs({
            pageSize: detail.pageSize ?? prefs.pageSize,
            wrapLines: detail.wrapLines ?? false,
            stripedRows: detail.stripedRows ?? false,
            contentDisplay: detail.contentDisplay ? [...detail.contentDisplay] : prefs.contentDisplay,
          })}
        />
      }
    />
  );
}

/** Page wrapper for list pages: breadcrumbs, read-only notice, then the full-page table. */
function ListPage({ model, crumb, readOnly, children }: { model: ServiceModel; crumb: { text: string; to: string }; readOnly: boolean; children: ReactNode }) {
  return (
    <SpaceBetween size="m">
      <Crumbs model={model} trail={[crumb]} />
      <ReadOnlyAlert readOnly={readOnly} />
      {children}
    </SpaceBetween>
  );
}

function Actions({ items, onItemClick, text = 'Actions', variant }: { items: ButtonDropdownProps.Items; onItemClick(id: string): void; text?: string; variant?: ButtonDropdownProps.Variant }) {
  return <ButtonDropdown items={items} variant={variant} onItemClick={(e) => onItemClick(e.detail.id)} expandToViewport>{text}</ButtonDropdown>;
}

// ---------------------------------------------------------------- Tags

interface TagDraft { key: string; value: string }

function TagsModal({ ec2, resourceId, tags, onClose, onDone }: { ec2: Ec2; resourceId: string; tags: Tag[]; onClose(): void; onDone(): void }) {
  const [items, setItems] = useState<TagDraft[]>(() => tags.map((t) => ({ key: t.Key, value: t.Value })));
  const errors = items.map((t, i) => {
    const k = t.key.trim();
    if (!k) return 'Enter a key.';
    if (k.toLowerCase().startsWith('aws:')) return 'Keys can\'t start with "aws:".';
    if (k.length > 128) return 'Up to 128 characters.';
    if (items.findIndex((x) => x.key.trim() === k) !== i) return 'Keys must be unique.';
    return undefined;
  });
  const valid = errors.every((e) => !e) && items.every((t) => t.value.length <= 256);
  return (
    <FormModal size="large" title="Manage tags" submitLabel="Save" disabled={!valid} onClose={onClose}
      description={<>Tags for <b>{resourceId}</b>. A tag with the key <code>Name</code> sets the name shown in tables.</>}
      onSubmit={async () => {
        const { create, remove } = diffTags(tags, items.map((t) => ({ Key: t.key.trim(), Value: t.value })));
        if (remove.length) await ec2.write('DeleteTags', { Resources: [resourceId], Tags: remove }, create.length ? undefined : `Saved tags for ${resourceId}`);
        if (create.length) await ec2.write('CreateTags', { Resources: [resourceId], Tags: create }, `Saved tags for ${resourceId}`);
        onDone();
      }}>
      <AttributeEditor
        items={items}
        addButtonText="Add new tag"
        removeButtonText="Remove"
        disableAddButton={items.length >= 50}
        additionalInfo={`You can add ${50 - items.length} more tags.`}
        empty="No tags associated with the resource."
        onAddButtonClick={() => setItems([...items, { key: '', value: '' }])}
        onRemoveButtonClick={({ detail }) => setItems(items.filter((_t, i) => i !== detail.itemIndex))}
        definition={[
          {
            label: 'Key', errorText: (_t, i) => (items[i].key ? errors[i] : undefined),
            control: (t, i) => <Input value={t.key} placeholder="Enter key" onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, key: e.detail.value } : x)))} />,
          },
          {
            label: 'Value - optional', errorText: (t) => (t.value.length > 256 ? 'Up to 256 characters.' : undefined),
            control: (t, i) => <Input value={t.value} placeholder="Enter value" onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, value: e.detail.value } : x)))} />,
          },
        ]}
      />
    </FormModal>
  );
}

function TagsTab({ ec2, resourceId, tags, onDone }: { ec2: Ec2; resourceId: string; tags: Tag[]; onDone(): void }) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <Table variant="container" items={tags} trackBy="Key"
        header={<Header variant="h2" counter={`(${tags.length})`} actions={<Button {...gate(ec2.readOnly)} onClick={() => setEditing(true)}>Manage tags</Button>}>Tags</Header>}
        empty={<EmptyState title="No tags">No tags are associated with this resource.</EmptyState>}
        columnDefinitions={[
          { id: 'key', header: 'Key', cell: (t) => t.Key, sortingField: 'Key' },
          { id: 'value', header: 'Value', cell: (t) => t.Value || '–' },
        ]} />
      {editing && <TagsModal ec2={ec2} resourceId={resourceId} tags={tags} onClose={() => setEditing(false)} onDone={onDone} />}
    </>
  );
}

/** Opens the tags modal for whichever single resource is selected. */
function useTagEditor(ec2: Ec2, onDone: () => void): [ReactNode, (resourceId: string, tags?: Tag[]) => void] {
  const [target, setTarget] = useState<{ id: string; tags: Tag[] }>();
  const node = target ? <TagsModal ec2={ec2} resourceId={target.id} tags={target.tags} onClose={() => setTarget(undefined)} onDone={onDone} /> : null;
  return [node, (id, tags = []) => setTarget({ id, tags })];
}

// ---------------------------------------------------------------- Option helpers

function vpcOption(v: Vpc): SelectProps.Option {
  return { value: v.VpcId, label: nameOf(v) ? `${v.VpcId} (${nameOf(v)})` : v.VpcId, description: v.CidrBlock, labelTag: v.IsDefault ? 'Default' : undefined };
}

function subnetOption(s: Subnet): SelectProps.Option {
  return { value: s.SubnetId, label: nameOf(s) ? `${s.SubnetId} (${nameOf(s)})` : s.SubnetId, description: `${s.AvailabilityZone ?? ''} · ${s.CidrBlock ?? ''}`, labelTag: s.DefaultForAz ? 'Default' : undefined };
}

function instanceOption(i: Instance): SelectProps.Option {
  return { value: i.InstanceId, label: nameOf(i) ? `${i.InstanceId} (${nameOf(i)})` : i.InstanceId, description: `${instanceState(i.State.Name)[1]} · ${i.Placement?.AvailabilityZone ?? ''}` };
}

function pick(options: SelectProps.Option[], value: string | undefined): SelectProps.Option | null {
  return options.find((o) => o.value === value) ?? null;
}

// ============================================================ Dashboard

function Dashboard({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const go = useGo();
  const { api } = ec2;
  const counts = useAsync(async () => {
    const settle = async <T,>(p: Promise<T[]>) => p.then((r) => r, () => undefined);
    const [instances, vpcs, subnets, sgs, keys, volumes, amis, eips, igws, rts] = await Promise.all([
      settle(api.instances()), settle(api.vpcs()), settle(api.subnets()), settle(api.securityGroups()), settle(api.keyPairs()),
      settle(api.volumes()), settle(api.images({ Owners: ['self'] })), settle(api.addresses()), settle(api.igws()), settle(api.routeTables()),
    ]);
    return { instances, vpcs, subnets, sgs, keys, volumes, amis, eips, igws, rts };
  }, [api]);
  const zones = useAsync(() => api.zones(), [api]);
  const d = counts.data;
  const n = (list?: unknown[]) => (list ? String(list.length) : '–');
  const resources: Array<{ label: string; to: string; value: string }> = [
    { label: 'Instances (running)', to: 'instances', value: d?.instances ? String(d.instances.filter((i) => i.State.Name === 'running').length) : '–' },
    { label: 'Instances (stopped)', to: 'instances', value: d?.instances ? String(d.instances.filter((i) => i.State.Name === 'stopped').length) : '–' },
    { label: 'Instances (all states)', to: 'instances', value: n(d?.instances) },
    { label: 'VPCs', to: 'vpcs', value: n(d?.vpcs) },
    { label: 'Subnets', to: 'subnets', value: n(d?.subnets) },
    { label: 'Security groups', to: 'security-groups', value: n(d?.sgs) },
    { label: 'Key pairs', to: 'key-pairs', value: n(d?.keys) },
    { label: 'Volumes', to: 'volumes', value: n(d?.volumes) },
    { label: 'AMIs (owned by me)', to: 'amis', value: n(d?.amis) },
    { label: 'Elastic IPs', to: 'elastic-ips', value: n(d?.eips) },
    { label: 'Internet gateways', to: 'internet-gateways', value: n(d?.igws) },
    { label: 'Route tables', to: 'route-tables', value: n(d?.rts) },
  ];
  return (
    <ContentLayout header={<ServiceHeader model={model} title="EC2 dashboard" description={`Instances, networking and storage in ${instance.region}.`} />}>
      <SpaceBetween size="l">
        <ReadOnlyAlert readOnly={ec2.readOnly} />
        <Container header={<Header variant="h2" description={`Amazon EC2 resources in ${instance.region}.`}
          actions={<Button iconName="refresh" ariaLabel="Refresh resources" loading={counts.loading} onClick={counts.reload} />}>Resources</Header>}>
          {counts.error ? <ErrorAlert error={counts.error} onRetry={counts.reload} /> : (
            <ColumnLayout columns={4} variant="text-grid" minColumnWidth={170}>
              {resources.map((r) => (
                <div key={r.label}>
                  <Box variant="awsui-key-label">{r.label}</Box>
                  <Link variant="awsui-value-large" href={`${BASE}/${r.to}`} ariaLabel={`${r.label}: ${r.value}`} onFollow={(e) => { e.preventDefault(); go(r.to); }}>{counts.loading && !d ? '…' : r.value}</Link>
                </div>
              ))}
            </ColumnLayout>
          )}
        </Container>
        <ColumnLayout columns={2}>
          <Container header={<Header variant="h2">Launch instance</Header>}>
            <SpaceBetween size="m">
              <Box variant="p">Launch an Amazon EC2 instance, a virtual server in the emulator. Instances move through the same lifecycle states as on AWS.</Box>
              <Box><Button variant="primary" {...gate(ec2.readOnly)} onClick={() => go('instances/launch')}>Launch instance</Button></Box>
            </SpaceBetween>
          </Container>
          <Table variant="container" items={zones.data ?? []} loading={zones.loading && !zones.data} loadingText="Loading zones" trackBy="ZoneName"
            header={<Header variant="h2" counter={zones.data ? `(${zones.data.length})` : undefined}>Availability Zones</Header>}
            empty={zones.error ? <ErrorAlert error={zones.error} onRetry={zones.reload} /> : <EmptyState title="No zones" />}
            columnDefinitions={[
              { id: 'zone', header: 'Zone', cell: (z) => z.ZoneName },
              { id: 'id', header: 'Zone ID', cell: (z) => z.ZoneId ?? '–' },
              { id: 'status', header: 'Status', cell: (z) => <StatusIndicator type={z.State === 'available' ? 'success' : 'warning'}>{z.State === 'available' ? 'Zone is operating normally' : z.State}</StatusIndicator> },
            ]} />
        </ColumnLayout>
      </SpaceBetween>
    </ContentLayout>
  );
}

// ============================================================ Instances

type StateAction = 'start' | 'stop' | 'reboot' | 'terminate';

const STATE_ACTIONS: Record<StateAction, { op: string; label: string; verb: string; allowed: (s: string) => boolean; none: string }> = {
  start: { op: 'StartInstances', label: 'Start instance', verb: 'Starting', allowed: (s) => s === 'stopped', none: 'Select a stopped instance.' },
  stop: { op: 'StopInstances', label: 'Stop instance', verb: 'Stopping', allowed: (s) => s === 'running' || s === 'pending', none: 'Select a running instance.' },
  reboot: { op: 'RebootInstances', label: 'Reboot instance', verb: 'Rebooting', allowed: (s) => s === 'running', none: 'Select a running instance.' },
  terminate: { op: 'TerminateInstances', label: 'Terminate (delete) instance', verb: 'Terminating', allowed: (s) => s !== 'terminated' && s !== 'shutting-down', none: 'Select an instance that isn\'t terminated.' },
};

/** Instance state menu items and the handler that confirms and runs them. */
function useInstanceStateActions(ec2: Ec2, model: ServiceModel, onDone: () => void) {
  const [confirmNode, confirm] = useConfirm();
  const items = (selected: Instance[]): ButtonDropdownProps.Items => (Object.keys(STATE_ACTIONS) as StateAction[]).map((a) => {
    const def = STATE_ACTIONS[a];
    const applicable = selected.filter((i) => def.allowed(i.State.Name));
    return { id: a, text: def.label, ...gate(ec2.readOnly, !supported(model, def.op) ? NOT_SUPPORTED : !selected.length ? 'Select an instance.' : !applicable.length && def.none) };
  });
  const perform = (action: string, selected: Instance[]) => {
    const def = STATE_ACTIONS[action as StateAction];
    const ids = selected.filter((i) => def.allowed(i.State.Name)).map((i) => i.InstanceId);
    if (!ids.length) return;
    const message = `${def.verb} ${ids.join(', ')}`;
    const exec = async () => { await ec2.write(def.op, { InstanceIds: ids }, message); onDone(); };
    if (action === 'start') { void ec2.run(exec); return; }
    const many = ids.length > 1;
    const bodies: Record<string, ReactNode> = {
      stop: <>Stopped instances keep their EBS volumes and private IP addresses. The public IP address is released unless it's an Elastic IP.</>,
      reboot: <>The instance restarts and keeps its public DNS name and IP addresses.</>,
      terminate: <>Terminated instances can't be started again. EBS volumes that are set to delete on termination are deleted too.</>,
    };
    confirm({
      title: action === 'terminate' ? `Terminate (delete) ${many ? `${ids.length} instances` : 'instance'}?` : `${action === 'stop' ? 'Stop' : 'Reboot'} ${many ? `${ids.length} instances` : 'instance'}?`,
      body: <SpaceBetween size="s"><Box>{bodies[action]}</Box><Box variant="code">{ids.join(', ')}</Box></SpaceBetween>,
      confirmLabel: action === 'terminate' ? 'Terminate (delete)' : action === 'stop' ? 'Stop' : 'Reboot',
      onConfirm: exec,
    });
  };
  return { confirmNode, items, perform };
}

function instanceText(i: Instance): string {
  return [nameOf(i), i.InstanceId, i.State.Name, i.InstanceType, i.Placement?.AvailabilityZone, i.PrivateIpAddress, i.PublicIpAddress, i.VpcId, i.SubnetId, i.ImageId, i.KeyName, ...(i.Tags ?? []).map((t) => `${t.Key}=${t.Value}`)].filter(Boolean).join(' ');
}

function InstancesPage({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const go = useGo();
  const list = useAsync(() => ec2.api.instances(), [ec2.api]);
  const [selected, setSelected] = useState<Instance[]>([]);
  const [modal, setModal] = useState<'image' | 'type'>();
  const reload = list.reload;
  usePoll(list.data?.some((i) => TRANSITIONAL.has(i.State.Name)), reload, list.data);
  // Keep the selection in sync with fresh data so state actions see current states.
  const current = useMemo(() => selected.map((s) => list.data?.find((i) => i.InstanceId === s.InstanceId) ?? s), [selected, list.data]);
  const state = useInstanceStateActions(ec2, model, reload);
  const [tagsNode, editTags] = useTagEditor(ec2, reload);
  const one = current.length === 1 ? current[0] : undefined;
  return (
    <ListPage model={model} crumb={{ text: 'Instances', to: 'instances' }} readOnly={ec2.readOnly}>
      {state.confirmNode}
      {tagsNode}
      {modal === 'image' && one && <CreateImageModal ec2={ec2} instance={one} onClose={() => setModal(undefined)} />}
      {modal === 'type' && one && <ChangeTypeModal ec2={ec2} instance={one} onClose={() => setModal(undefined)} onDone={reload} />}
      <Ec2Table<Instance>
        prefsKey="instances" title="Instances" items={list.data} loading={list.loading} error={list.error} onRefresh={reload}
        trackBy="InstanceId" selectedItems={current} onSelectionChange={setSelected} filterPlaceholder="Find instance by attribute or tag" getText={instanceText}
        emptyTitle="No instances" emptyBody="You don't have any instances in this emulator."
        emptyAction={<Button {...gate(ec2.readOnly)} onClick={() => go('instances/launch')}>Launch instances</Button>}
        actions={<>
          <Actions text="Instance state" items={state.items(current)} onItemClick={(id) => state.perform(id, current)} />
          <Actions items={[
            { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly, !one && 'Select one instance.') },
            { id: 'image', text: 'Create image', ...gate(ec2.readOnly, !supported(model, 'CreateImage') ? NOT_SUPPORTED : !one ? 'Select one instance.' : one.State.Name === 'terminated' && 'The instance is terminated.') },
            { id: 'type', text: 'Change instance type', ...gate(ec2.readOnly, !supported(model, 'ModifyInstanceAttribute') ? NOT_SUPPORTED : !one ? 'Select one instance.' : one.State.Name !== 'stopped' && 'Stop the instance first.') },
          ]} onItemClick={(id) => {
            if (!one) return;
            if (id === 'tags') editTags(one.InstanceId, one.Tags);
            else setModal(id as 'image' | 'type');
          }} />
          <Button variant="primary" {...gate(ec2.readOnly)} onClick={() => go('instances/launch')}>Launch instances</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', cell: (i) => nameOf(i) ?? '–', sortingComparator: (a, b) => (nameOf(a) ?? '').localeCompare(nameOf(b) ?? '') },
          { id: 'id', header: 'Instance ID', cell: (i) => <IdLink to="instances" id={i.InstanceId} />, sortingField: 'InstanceId' },
          { id: 'state', header: 'Instance state', cell: (i) => <State instance value={i.State.Name} />, sortingComparator: (a, b) => a.State.Name.localeCompare(b.State.Name) },
          { id: 'type', header: 'Instance type', cell: (i) => i.InstanceType ?? '–', sortingField: 'InstanceType' },
          { id: 'az', header: 'Availability Zone', cell: (i) => i.Placement?.AvailabilityZone ?? '–' },
          { id: 'public', header: 'Public IPv4 address', cell: (i) => i.PublicIpAddress ?? '–' },
          { id: 'private', header: 'Private IPv4 address', cell: (i) => i.PrivateIpAddress ?? '–' },
          { id: 'key', header: 'Key name', cell: (i) => i.KeyName ?? '–' },
          { id: 'launch', header: 'Launch time', cell: (i) => formatDateTime(i.LaunchTime), sortingField: 'LaunchTime' },
          { id: 'sgs', header: 'Security group name', cell: (i) => (i.SecurityGroups ?? []).map((g) => g.GroupName ?? g.GroupId).join(', ') || '–', hidden: true },
          { id: 'vpc', header: 'VPC ID', cell: (i) => <IdLink to="vpcs" id={i.VpcId} />, hidden: true },
          { id: 'subnet', header: 'Subnet ID', cell: (i) => i.SubnetId ?? '–', hidden: true },
          { id: 'ami', header: 'AMI ID', cell: (i) => i.ImageId ?? '–', hidden: true },
          { id: 'platform', header: 'Platform', cell: (i) => i.PlatformDetails ?? '–', hidden: true },
        ]}
      />
    </ListPage>
  );
}

function CreateImageModal({ ec2, instance, onClose }: { ec2: Ec2; instance: Instance; onClose(): void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [noReboot, setNoReboot] = useState(false);
  const valid = /^[\w()[\]./'@-]{3,128}$/.test(name);
  return (
    <FormModal title="Create image" submitLabel="Create image" disabled={!valid} onClose={onClose}
      description={<>Creates an AMI from <b>{instance.InstanceId}</b>. It appears under AMIs owned by you.</>}
      onSubmit={async () => {
        const r = await ec2.write<{ ImageId?: string }>('CreateImage', { InstanceId: instance.InstanceId, Name: name, Description: description || undefined, NoReboot: noReboot });
        ec2.flash(`Creating image ${r.ImageId ?? name}`);
      }}>
      <FormField label="Image name" constraintText="3-128 characters: letters, numbers, ( ) [ ] . / - ' @ _" errorText={name && !valid ? 'Enter a valid image name.' : undefined}>
        <Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus ariaRequired />
      </FormField>
      <FormField label="Image description - optional"><Input value={description} onChange={(e) => setDescription(e.detail.value)} /></FormField>
      <Checkbox checked={noReboot} onChange={(e) => setNoReboot(e.detail.checked)} description="Skip the reboot that AWS uses to make the file system consistent.">No reboot</Checkbox>
    </FormModal>
  );
}

function useInstanceTypes(ec2: Ec2) {
  return useAsync(async () => (await ec2.api.types()).sort((a, b) => a.InstanceType.localeCompare(b.InstanceType, undefined, { numeric: true })), [ec2.api]);
}

function typeOption(t: InstanceTypeInfo): SelectProps.Option {
  return {
    value: t.InstanceType,
    label: t.InstanceType,
    description: `${t.VCpuInfo?.DefaultVCpus ?? '?'} vCPU · ${memoryText(t.MemoryInfo?.SizeInMiB)} memory · ${(t.ProcessorInfo?.SupportedArchitectures ?? []).join(', ')}`,
    labelTag: t.FreeTierEligible ? 'Free tier eligible' : undefined,
  };
}

function ChangeTypeModal({ ec2, instance, onClose, onDone }: { ec2: Ec2; instance: Instance; onClose(): void; onDone(): void }) {
  const types = useInstanceTypes(ec2);
  const [value, setValue] = useState(instance.InstanceType ?? '');
  const options = useMemo(() => (types.data ?? []).map(typeOption), [types.data]);
  return (
    <FormModal title="Change instance type" submitLabel="Apply" disabled={!value || value === instance.InstanceType} onClose={onClose}
      description={<>Current type of <b>{instance.InstanceId}</b>: {instance.InstanceType}</>}
      onSubmit={async () => { await ec2.write('ModifyInstanceAttribute', { InstanceId: instance.InstanceId, InstanceType: { Value: value } }, `Changed ${instance.InstanceId} to ${value}`); onDone(); }}>
      <FormField label="New instance type">
        <Select selectedOption={pick(options, value)} options={options} onChange={(e) => setValue(e.detail.selectedOption.value ?? '')} filteringType="auto" virtualScroll
          statusType={types.loading ? 'loading' : types.error ? 'error' : 'finished'} errorText={types.error?.message} loadingText="Loading instance types" placeholder="Choose an instance type" />
      </FormField>
    </FormModal>
  );
}

function InstanceDetail({ instance: emu, model, id }: PageProps & { id: string }) {
  const ec2 = useEc2(emu);
  const go = useGo();
  const inst = useAsync(async () => {
    const [i] = await ec2.api.instances({ InstanceIds: [id] });
    if (!i) throw new Error(`Instance ${id} doesn't exist.`);
    return i;
  }, [ec2.api, id]);
  const i = inst.data;
  usePoll(i && TRANSITIONAL.has(i.State.Name), inst.reload, i);
  const groupIds = useMemo(() => (i?.SecurityGroups ?? []).map((g) => g.GroupId), [i?.SecurityGroups]);
  const rules = useAsync(() => ec2.api.rules(groupIds), [ec2.api, groupIds.join(',')]);
  const volumeIds = (i?.BlockDeviceMappings ?? []).map((b) => b.Ebs?.VolumeId).filter((v): v is string => Boolean(v));
  const volumes = useAsync(() => (volumeIds.length ? ec2.api.volumes({ VolumeIds: volumeIds }) : Promise.resolve([])), [ec2.api, volumeIds.join(',')]);
  const status = useAsync(() => ec2.read<{ InstanceStatuses?: InstanceStatusInfo[] }>('DescribeInstanceStatus', { InstanceIds: [id], IncludeAllInstances: true }).then((r) => r.InstanceStatuses?.[0]), [ec2.read, id, i?.State.Name]);
  const state = useInstanceStateActions(ec2, model, inst.reload);
  const [tagsNode, editTags] = useTagEditor(ec2, inst.reload);
  const [modal, setModal] = useState<'image' | 'type'>();
  const name = i ? nameOf(i) : undefined;
  const header = (
    <SpaceBetween size="s">
      <Crumbs model={model} trail={[{ text: 'Instances', to: 'instances' }, { text: id, to: `instances/${id}` }]} />
      <Header variant="h1" description={name ? `Name: ${name}` : undefined}
        actions={i && (
          <SpaceBetween direction="horizontal" size="xs">
            <Button iconName="refresh" ariaLabel="Refresh instance" loading={inst.loading} onClick={inst.reload} />
            <Actions text="Instance state" items={state.items([i])} onItemClick={(a) => state.perform(a, [i])} />
            <Actions items={[
              { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly) },
              { id: 'image', text: 'Create image', ...gate(ec2.readOnly, !supported(model, 'CreateImage') ? NOT_SUPPORTED : i.State.Name === 'terminated' && 'The instance is terminated.') },
              { id: 'type', text: 'Change instance type', ...gate(ec2.readOnly, !supported(model, 'ModifyInstanceAttribute') ? NOT_SUPPORTED : i.State.Name !== 'stopped' && 'Stop the instance first.') },
            ]} onItemClick={(a) => (a === 'tags' ? editTags(i.InstanceId, i.Tags) : setModal(a as 'image' | 'type'))} />
          </SpaceBetween>
        )}>
        Instance summary for {id}
      </Header>
    </SpaceBetween>
  );
  if (inst.error) return <ContentLayout header={header}><ErrorAlert error={inst.error} onRetry={inst.reload} /></ContentLayout>;
  if (!i) return <ContentLayout header={header}><Container><StatusIndicator type="loading">Loading instance</StatusIndicator></Container></ContentLayout>;
  const eni = i.NetworkInterfaces ?? [];
  return (
    <ContentLayout header={header}>
      <SpaceBetween size="l">
        {state.confirmNode}
        {tagsNode}
        {modal === 'image' && <CreateImageModal ec2={ec2} instance={i} onClose={() => setModal(undefined)} />}
        {modal === 'type' && <ChangeTypeModal ec2={ec2} instance={i} onClose={() => setModal(undefined)} onDone={inst.reload} />}
        <ReadOnlyAlert readOnly={ec2.readOnly} />
        <Container header={<Header variant="h2">Instance summary</Header>}>
          <KeyValuePairs columns={3} items={[
            { label: 'Instance ID', value: <CopyText text={i.InstanceId} /> },
            { label: 'Public IPv4 address', value: i.PublicIpAddress ? <CopyText text={i.PublicIpAddress} /> : '–' },
            { label: 'Private IPv4 addresses', value: i.PrivateIpAddress ? <CopyText text={i.PrivateIpAddress} /> : '–' },
            { label: 'Instance state', value: <State instance value={i.State.Name} /> },
            { label: 'Public DNS', value: i.PublicDnsName || '–' },
            { label: 'Private IP DNS name (IPv4 only)', value: i.PrivateDnsName || '–' },
            { label: 'Instance type', value: i.InstanceType ?? '–' },
            { label: 'VPC ID', value: <IdLink to="vpcs" id={i.VpcId} /> },
            { label: 'Subnet ID', value: i.SubnetId ?? '–' },
          ]} />
        </Container>
        <Tabs tabs={[
          {
            id: 'details', label: 'Details', content: (
              <Container header={<Header variant="h2">Instance details</Header>}>
                <KeyValuePairs columns={3} items={[
                  { label: 'AMI ID', value: i.ImageId ?? '–' },
                  { label: 'Platform details', value: i.PlatformDetails ?? '–' },
                  { label: 'Architecture', value: i.Architecture ?? '–' },
                  { label: 'Key pair assigned at launch', value: i.KeyName ?? '–' },
                  { label: 'Launch time', value: formatDateTime(i.LaunchTime) },
                  { label: 'Availability Zone', value: i.Placement?.AvailabilityZone ?? '–' },
                  { label: 'Tenancy', value: i.Placement?.Tenancy ?? '–' },
                  { label: 'Monitoring', value: i.Monitoring?.State ?? '–' },
                  { label: 'Virtualization type', value: i.VirtualizationType ?? '–' },
                  { label: 'Boot mode', value: i.BootMode ?? '–' },
                  { label: 'vCPUs', value: i.CpuOptions?.CoreCount !== undefined ? String((i.CpuOptions.CoreCount ?? 1) * (i.CpuOptions.ThreadsPerCore ?? 1)) : '–' },
                  { label: 'IAM role', value: i.IamInstanceProfile?.Arn ?? '–' },
                  { label: 'IMDSv2', value: i.MetadataOptions?.HttpTokens === 'required' ? 'Required' : 'Optional' },
                  { label: 'State transition reason', value: i.StateTransitionReason || '–' },
                  { label: 'Source/destination check', value: i.SourceDestCheck === false ? 'Off' : 'On' },
                ]} />
              </Container>
            ),
          },
          {
            id: 'status', label: 'Status checks', content: (
              <Container header={<Header variant="h2" description="Reported by DescribeInstanceStatus.">Status checks</Header>}>
                {status.error ? <ErrorAlert error={status.error} onRetry={status.reload} /> : (
                  <KeyValuePairs columns={2} items={[
                    { label: 'System status checks', value: <CheckStatus value={status.data?.SystemStatus?.Status} loading={status.loading && !status.data} /> },
                    { label: 'Instance status checks', value: <CheckStatus value={status.data?.InstanceStatus?.Status} loading={status.loading && !status.data} /> },
                  ]} />
                )}
              </Container>
            ),
          },
          {
            id: 'networking', label: 'Networking', content: (
              <SpaceBetween size="l">
                <Container header={<Header variant="h2">Networking details</Header>}>
                  <KeyValuePairs columns={3} items={[
                    { label: 'Public IPv4 address', value: i.PublicIpAddress ?? '–' },
                    { label: 'Private IPv4 address', value: i.PrivateIpAddress ?? '–' },
                    { label: 'VPC ID', value: <IdLink to="vpcs" id={i.VpcId} /> },
                    { label: 'Subnet ID', value: i.SubnetId ?? '–' },
                    { label: 'Public DNS', value: i.PublicDnsName || '–' },
                    { label: 'Private DNS', value: i.PrivateDnsName || '–' },
                  ]} />
                </Container>
                <Table variant="container" items={eni} trackBy="NetworkInterfaceId"
                  header={<Header variant="h2" counter={`(${eni.length})`}>Network interfaces</Header>}
                  empty={<EmptyState title="No network interfaces" />}
                  columnDefinitions={[
                    { id: 'id', header: 'Interface ID', cell: (n) => n.NetworkInterfaceId },
                    { id: 'index', header: 'Device index', cell: (n) => String(n.Attachment?.DeviceIndex ?? '–') },
                    { id: 'private', header: 'Private IPv4 address', cell: (n) => n.PrivateIpAddress ?? '–' },
                    { id: 'public', header: 'Public IPv4 address', cell: (n) => n.Association?.PublicIp ?? '–' },
                    { id: 'subnet', header: 'Subnet ID', cell: (n) => n.SubnetId ?? '–' },
                    { id: 'mac', header: 'MAC address', cell: (n) => n.MacAddress ?? '–' },
                    { id: 'status', header: 'Status', cell: (n) => <State value={n.Status} /> },
                  ]} />
              </SpaceBetween>
            ),
          },
          {
            id: 'security', label: 'Security', content: (
              <SpaceBetween size="l">
                <Container header={<Header variant="h2">Security details</Header>}>
                  <KeyValuePairs columns={2} items={[
                    { label: 'Security groups', value: <SpaceBetween size="xxs">{(i.SecurityGroups ?? []).map((g) => <span key={g.GroupId}><IdLink to="security-groups" id={g.GroupId} />{g.GroupName ? ` (${g.GroupName})` : ''}</span>)}</SpaceBetween> },
                    { label: 'Key pair', value: i.KeyName ?? '–' },
                  ]} />
                </Container>
                <RulesTable title="Inbound rules" rules={rules.data?.filter((r) => !r.IsEgress)} loading={rules.loading} error={rules.error} onRefresh={rules.reload} showGroup />
                <RulesTable title="Outbound rules" rules={rules.data?.filter((r) => r.IsEgress)} loading={rules.loading} error={rules.error} onRefresh={rules.reload} showGroup />
              </SpaceBetween>
            ),
          },
          {
            id: 'storage', label: 'Storage', content: (
              <SpaceBetween size="l">
                <Container header={<Header variant="h2">Root device details</Header>}>
                  <KeyValuePairs columns={3} items={[
                    { label: 'Root device name', value: i.RootDeviceName ?? '–' },
                    { label: 'Root device type', value: i.RootDeviceType ?? '–' },
                    { label: 'EBS optimization', value: i.EbsOptimized ? 'Enabled' : 'Disabled' },
                  ]} />
                </Container>
                <Table variant="container" items={i.BlockDeviceMappings ?? []} trackBy="DeviceName" loading={volumes.loading && !volumes.data}
                  header={<Header variant="h2" counter={`(${(i.BlockDeviceMappings ?? []).length})`}>Block devices</Header>}
                  empty={<EmptyState title="No block devices" />}
                  columnDefinitions={[
                    { id: 'vol', header: 'Volume ID', cell: (b) => (b.Ebs?.VolumeId ? <Ec2Link to={`volumes?filter=${encodeURIComponent(b.Ebs.VolumeId)}`}>{b.Ebs.VolumeId}</Ec2Link> : '–') },
                    { id: 'device', header: 'Device name', cell: (b) => b.DeviceName },
                    { id: 'size', header: 'Volume size (GiB)', cell: (b) => String(volumes.data?.find((v) => v.VolumeId === b.Ebs?.VolumeId)?.Size ?? '–') },
                    { id: 'type', header: 'Volume type', cell: (b) => volumes.data?.find((v) => v.VolumeId === b.Ebs?.VolumeId)?.VolumeType ?? '–' },
                    { id: 'status', header: 'Attachment status', cell: (b) => <State value={b.Ebs?.Status} /> },
                    { id: 'time', header: 'Attachment time', cell: (b) => formatDateTime(b.Ebs?.AttachTime) },
                    { id: 'dot', header: 'Delete on termination', cell: (b) => yesNo(b.Ebs?.DeleteOnTermination) },
                  ]} />
              </SpaceBetween>
            ),
          },
          { id: 'tags', label: 'Tags', content: <TagsTab ec2={ec2} resourceId={i.InstanceId} tags={i.Tags ?? []} onDone={inst.reload} /> },
        ]} />
        {i.State.Name === 'terminated' && (
          <Alert type="info" action={<Button onClick={() => go('instances')}>View instances</Button>}>This instance is terminated. It stays visible for a while, like on AWS, and can't be started again.</Alert>
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

function CopyText({ text }: { text: string }) {
  return <CopyToClipboard variant="inline" textToCopy={text} copySuccessText={`Copied ${text}`} copyErrorText="Copy failed" />;
}

function CheckStatus({ value, loading }: { value?: string; loading: boolean }) {
  if (loading) return <StatusIndicator type="loading">Loading</StatusIndicator>;
  if (value === 'ok') return <StatusIndicator type="success">Checks passed</StatusIndicator>;
  if (value === 'impaired') return <StatusIndicator type="error">Check failed</StatusIndicator>;
  if (value === 'initializing') return <StatusIndicator type="pending">Initializing</StatusIndicator>;
  return <StatusIndicator type="stopped">{value === 'not-applicable' || !value ? 'Not applicable' : value}</StatusIndicator>;
}

// ---------------------------------------------------------------- Launch

interface LaunchForm {
  name: string;
  imageId: string;
  type: string;
  keyName: string;
  vpcId: string;
  subnetId: string;
  firewall: 'create' | 'existing';
  sgName: string;
  sgDescription: string;
  allowSsh: boolean;
  sshSource: string;
  allowHttps: boolean;
  allowHttp: boolean;
  groupIds: string[];
  volumeSize: string;
  volumeType: string;
  userData: string;
  count: string;
}

function defaultImage(images: Image[]): Image | undefined {
  const x86 = images.filter((i) => i.Architecture === 'x86_64' && i.State === 'available');
  return x86.find((i) => i.Name?.startsWith('al2023-ami-2023') && !i.Name.includes('minimal'))
    ?? x86.find((i) => i.Name?.startsWith('amzn2-ami-hvm') && i.Name.endsWith('gp2'))
    ?? x86[0] ?? images[0];
}

function typesFor(types: InstanceTypeInfo[] | undefined, arch: string): InstanceTypeInfo[] {
  return (types ?? []).filter((t) => !t.ProcessorInfo?.SupportedArchitectures || t.ProcessorInfo.SupportedArchitectures.includes(arch));
}

function LaunchInstance({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const go = useGo();
  const [params] = useSearchParams();
  const { api } = ec2;
  const images = useAsync(() => api.images(), [api]);
  const types = useInstanceTypes(ec2);
  const keys = useAsync(() => api.keyPairs(), [api]);
  const vpcs = useAsync(() => api.vpcs(), [api]);
  const subnets = useAsync(() => api.subnets(), [api]);
  const sgs = useAsync(() => api.securityGroups(), [api]);
  const [f, setF] = useState<LaunchForm>(() => ({
    name: '', imageId: params.get('ami') ?? '', type: '', keyName: '', vpcId: '', subnetId: '', firewall: 'create',
    sgName: `launch-wizard-${Math.floor(Math.random() * 900 + 100)}`, sgDescription: '', allowSsh: true, sshSource: '0.0.0.0/0', allowHttps: false, allowHttp: false,
    groupIds: [], volumeSize: '', volumeType: '', userData: '', count: '1',
  }));
  const set = (patch: Partial<LaunchForm>) => setF((prev) => ({ ...prev, ...patch }));
  const [creatingKey, setCreatingKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [submitted, setSubmitted] = useState(false);

  // Pick defaults once the data arrives.
  useEffect(() => { if (images.data && !f.imageId) set({ imageId: defaultImage(images.data)?.ImageId ?? '' }); }, [images.data, f.imageId]);
  useEffect(() => { if (vpcs.data && !f.vpcId) set({ vpcId: vpcs.data.find((v) => v.IsDefault)?.VpcId ?? vpcs.data[0]?.VpcId ?? '' }); }, [vpcs.data, f.vpcId]);

  const image = images.data?.find((i) => i.ImageId === f.imageId);
  const arch = image?.Architecture ?? 'x86_64';
  const typeList = typesFor(types.data, arch);
  useEffect(() => {
    const list = typesFor(types.data, arch);
    if (!list.length || list.some((t) => t.InstanceType === f.type)) return;
    const preferred = arch === 'arm64' ? 't4g.micro' : 't2.micro';
    set({ type: list.find((t) => t.InstanceType === preferred)?.InstanceType ?? list.find((t) => t.FreeTierEligible)?.InstanceType ?? list[0].InstanceType });
  }, [types.data, f.type, arch]);
  const rootEbs = image?.BlockDeviceMappings?.find((b) => b.DeviceName === image.RootDeviceName)?.Ebs;
  const minSize = rootEbs?.VolumeSize ?? 8;
  const size = f.volumeSize || String(minSize);
  const volumeType = f.volumeType || rootEbs?.VolumeType || 'gp3';

  const imageOptions = useMemo<SelectProps.OptionGroup[]>(() => {
    const all = images.data ?? [];
    const toOption = (i: Image): SelectProps.Option => ({
      value: i.ImageId, label: i.Name ?? i.ImageId, description: `${i.ImageId} · ${i.Architecture ?? ''} · ${i.PlatformDetails ?? ''} · ${i.RootDeviceType ?? ''}`,
      labelTag: i.FreeTierEligible ? 'Free tier eligible' : undefined, filteringTags: [i.Description ?? '', i.ImageOwnerAlias ?? ''],
    });
    const mine = all.filter((i) => !i.Public);
    const others = all.filter((i) => !mine.includes(i));
    return [
      ...(mine.length ? [{ label: 'My AMIs', options: mine.map(toOption) }] : []),
      { label: 'Quick Start AMIs', options: others.map(toOption) },
    ];
  }, [images.data]);
  const allImageOptions = imageOptions.flatMap((g) => g.options as SelectProps.Option[]);
  const typeOptions = typeList.map(typeOption);
  const keyOptions: SelectProps.Option[] = [{ value: '', label: 'Proceed without a key pair (Not recommended)' }, ...(keys.data ?? []).map((k) => ({ value: k.KeyName, label: k.KeyName, description: k.KeyType }))];
  const vpcOptions = (vpcs.data ?? []).map(vpcOption);
  const vpc = vpcs.data?.find((v) => v.VpcId === f.vpcId);
  const subnetOptions: SelectProps.Option[] = [
    ...(vpc?.IsDefault ? [{ value: '', label: 'No preference', description: 'Default subnet in any Availability Zone' }] : []),
    ...(subnets.data ?? []).filter((s) => s.VpcId === f.vpcId).map(subnetOption),
  ];
  const sgOptions = (sgs.data ?? []).filter((g) => g.VpcId === f.vpcId).map((g) => ({ value: g.GroupId, label: g.GroupName, description: g.GroupId, labelTag: g.GroupName === 'default' ? 'Default' : undefined }));
  const count = Number(f.count);

  const errors = {
    image: !f.imageId ? 'Choose an AMI.' : undefined,
    type: !f.type ? 'Choose an instance type.' : undefined,
    subnet: !vpc?.IsDefault && !f.subnetId ? 'Choose a subnet in this VPC.' : undefined,
    sgName: f.firewall === 'create' && !/^[\w .:/()#,@[\]+=&;{}!$*-]{1,255}$/.test(f.sgName) ? 'Enter a name, up to 255 characters.' : undefined,
    sshSource: f.firewall === 'create' && f.allowSsh && !isCidr4(f.sshSource) ? 'Enter an IPv4 CIDR block, like 203.0.113.0/24.' : undefined,
    groups: f.firewall === 'existing' && !f.groupIds.length ? 'Choose at least one security group.' : undefined,
    size: !/^\d+$/.test(size) || Number(size) < minSize || Number(size) > 16384 ? `Enter a size from ${minSize} to 16384 GiB.` : undefined,
    count: !Number.isInteger(count) || count < 1 || count > 50 ? 'Enter a number from 1 to 50.' : undefined,
  };
  const valid = Object.values(errors).every((e) => !e);
  const show = (e?: string) => (submitted ? e : undefined);

  const launch = async () => {
    setSubmitted(true);
    if (!valid) return;
    setBusy(true);
    setError(undefined);
    try {
      let groupIds = f.groupIds;
      if (f.firewall === 'create') {
        const sg = await ec2.write<{ GroupId: string }>('CreateSecurityGroup', {
          GroupName: f.sgName, Description: f.sgDescription.trim() || `${f.sgName} created ${new Date().toISOString()}`, VpcId: f.vpcId,
        });
        const perms = [
          ...(f.allowSsh ? [{ IpProtocol: 'tcp', FromPort: 22, ToPort: 22, IpRanges: [{ CidrIp: f.sshSource }] }] : []),
          ...(f.allowHttps ? [{ IpProtocol: 'tcp', FromPort: 443, ToPort: 443, IpRanges: [{ CidrIp: '0.0.0.0/0' }] }] : []),
          ...(f.allowHttp ? [{ IpProtocol: 'tcp', FromPort: 80, ToPort: 80, IpRanges: [{ CidrIp: '0.0.0.0/0' }] }] : []),
        ];
        if (perms.length) await ec2.write('AuthorizeSecurityGroupIngress', { GroupId: sg.GroupId, IpPermissions: perms });
        groupIds = [sg.GroupId];
      }
      const input: Record<string, unknown> = {
        ImageId: f.imageId, InstanceType: f.type, MinCount: count, MaxCount: count, SecurityGroupIds: groupIds,
        KeyName: f.keyName || undefined, SubnetId: f.subnetId || undefined,
        TagSpecifications: f.name.trim() ? [{ ResourceType: 'instance', Tags: [{ Key: 'Name', Value: f.name.trim() }] }, { ResourceType: 'volume', Tags: [{ Key: 'Name', Value: f.name.trim() }] }] : undefined,
        UserData: f.userData ? toBase64(f.userData) : undefined,
      };
      if (image?.RootDeviceType === 'ebs' && image.RootDeviceName) {
        input.BlockDeviceMappings = [{ DeviceName: image.RootDeviceName, Ebs: { VolumeSize: Number(size), VolumeType: volumeType, DeleteOnTermination: true } }];
      }
      const r = await ec2.write<{ Instances?: Instance[] }>('RunInstances', input);
      const ids = (r.Instances ?? []).map((x) => x.InstanceId);
      ec2.flash(`Launched ${ids.length === 1 ? `instance ${ids[0]}` : `${ids.length} instances`}`);
      go(ids.length === 1 ? `instances/${ids[0]}` : 'instances');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const selectStatus = (s: { loading: boolean; error?: Error }) => ({ statusType: (s.loading ? 'loading' : s.error ? 'error' : 'finished') as SelectProps['statusType'], errorText: s.error?.message, loadingText: 'Loading' });
  const selectedType = types.data?.find((t) => t.InstanceType === f.type);

  return (
    <ContentLayout header={
      <SpaceBetween size="s">
        <Crumbs model={model} trail={[{ text: 'Instances', to: 'instances' }, { text: 'Launch an instance', to: 'instances/launch' }]} />
        <Header variant="h1" description="Amazon EC2 lets you create virtual machines, or instances, that run in the emulator. Get started by following the steps below.">Launch an instance</Header>
      </SpaceBetween>
    }>
      {creatingKey && <CreateKeyPairModal ec2={ec2} onClose={() => setCreatingKey(false)} onCreated={(name) => { keys.reload(); set({ keyName: name }); }} />}
      <Grid gridDefinition={[{ colspan: { default: 12, m: 8 } }, { colspan: { default: 12, m: 4 } }]}>
        <form onSubmit={(e) => { e.preventDefault(); void launch(); }}>
          <SpaceBetween size="l">
            <ReadOnlyAlert readOnly={ec2.readOnly} />
            <Container header={<Header variant="h2">Name and tags</Header>}>
              <FormField label="Name" stretch>
                <Input value={f.name} onChange={(e) => set({ name: e.detail.value })} placeholder="e.g. My web server" />
              </FormField>
            </Container>
            <Container header={<Header variant="h2" description="An AMI contains the operating system and software needed to launch your instance.">Application and OS Images (Amazon Machine Image)</Header>}>
              <SpaceBetween size="m">
                <FormField label="Amazon Machine Image (AMI)" errorText={show(errors.image)} stretch>
                  <Select selectedOption={pick(allImageOptions, f.imageId)} options={imageOptions} onChange={(e) => set({ imageId: e.detail.selectedOption.value ?? '', type: '', volumeSize: '', volumeType: '' })}
                    filteringType="auto" filteringPlaceholder="Search AMIs by name or ID" placeholder="Choose an AMI" virtualScroll {...selectStatus(images)} />
                </FormField>
                {image && (
                  <KeyValuePairs columns={3} items={[
                    { label: 'Description', value: image.Description ?? '–' },
                    { label: 'Architecture', value: image.Architecture ?? '–' },
                    { label: 'AMI ID', value: image.ImageId },
                  ]} />
                )}
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h2">Instance type</Header>}>
              <FormField label="Instance type" errorText={show(errors.type)} description={`Showing types that support ${arch}.`} stretch>
                <Select selectedOption={pick(typeOptions, f.type)} options={typeOptions} onChange={(e) => set({ type: e.detail.selectedOption.value ?? '' })}
                  filteringType="auto" filteringPlaceholder="Find instance type" placeholder="Choose an instance type" virtualScroll {...selectStatus(types)} />
              </FormField>
            </Container>
            <Container header={<Header variant="h2" description="Use a key pair to connect to your instance securely.">Key pair (login)</Header>}>
              <SpaceBetween direction="horizontal" size="xs" alignItems="end">
                <div style={{ minWidth: 360 }}>
                  <FormField label="Key pair name">
                    <Select selectedOption={pick(keyOptions, f.keyName)} options={keyOptions} onChange={(e) => set({ keyName: e.detail.selectedOption.value ?? '' })} filteringType="auto" {...selectStatus(keys)} />
                  </FormField>
                </div>
                <Button iconName="refresh" ariaLabel="Refresh key pairs" onClick={keys.reload} />
                <Button {...gate(ec2.readOnly)} onClick={() => setCreatingKey(true)}>Create new key pair</Button>
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h2">Network settings</Header>}>
              <SpaceBetween size="m">
                <ColumnLayout columns={2}>
                  <FormField label="VPC">
                    <Select selectedOption={pick(vpcOptions, f.vpcId)} options={vpcOptions} onChange={(e) => set({ vpcId: e.detail.selectedOption.value ?? '', subnetId: '', groupIds: [] })} {...selectStatus(vpcs)} />
                  </FormField>
                  <FormField label="Subnet" errorText={show(errors.subnet)}>
                    <Select selectedOption={pick(subnetOptions, f.subnetId)} options={subnetOptions} onChange={(e) => set({ subnetId: e.detail.selectedOption.value ?? '' })} placeholder="Choose a subnet" empty="No subnets in this VPC" {...selectStatus(subnets)} />
                  </FormField>
                </ColumnLayout>
                <FormField label="Firewall (security groups)" description="A security group is a set of firewall rules that control the traffic to your instance.">
                  <RadioGroup value={f.firewall} onChange={(e) => set({ firewall: e.detail.value as LaunchForm['firewall'] })} items={[
                    { value: 'create', label: 'Create security group' },
                    { value: 'existing', label: 'Select existing security group' },
                  ]} />
                </FormField>
                {f.firewall === 'create' ? (
                  <SpaceBetween size="s">
                    <ColumnLayout columns={2}>
                      <FormField label="Security group name" errorText={show(errors.sgName)}><Input value={f.sgName} onChange={(e) => set({ sgName: e.detail.value })} /></FormField>
                      <FormField label="Description - optional"><Input value={f.sgDescription} onChange={(e) => set({ sgDescription: e.detail.value })} /></FormField>
                    </ColumnLayout>
                    <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                      <Checkbox checked={f.allowSsh} onChange={(e) => set({ allowSsh: e.detail.checked })}>Allow SSH traffic from</Checkbox>
                      {f.allowSsh && (
                        <FormField errorText={show(errors.sshSource)}>
                          <Autosuggest value={f.sshSource} onChange={(e) => set({ sshSource: e.detail.value })} ariaLabel="SSH source" options={[{ value: '0.0.0.0/0', label: 'Anywhere (0.0.0.0/0)' }]} enteredTextLabel={(v) => `Use: ${v}`} />
                        </FormField>
                      )}
                    </SpaceBetween>
                    <Checkbox checked={f.allowHttps} onChange={(e) => set({ allowHttps: e.detail.checked })}>Allow HTTPS traffic from the internet</Checkbox>
                    <Checkbox checked={f.allowHttp} onChange={(e) => set({ allowHttp: e.detail.checked })}>Allow HTTP traffic from the internet</Checkbox>
                  </SpaceBetween>
                ) : (
                  <FormField label="Common security groups" errorText={show(errors.groups)} stretch>
                    <Multiselect selectedOptions={sgOptions.filter((o) => f.groupIds.includes(o.value))} options={sgOptions} onChange={(e) => set({ groupIds: e.detail.selectedOptions.map((o) => o.value ?? '') })}
                      placeholder="Select security groups" filteringType="auto" empty="No security groups in this VPC" {...selectStatus(sgs)} />
                  </FormField>
                )}
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h2">Configure storage</Header>}>
              {image?.RootDeviceType === 'ebs' ? (
                <ColumnLayout columns={3}>
                  <FormField label="Root volume size (GiB)" errorText={errors.size}><Input type="number" inputMode="numeric" value={size} onChange={(e) => set({ volumeSize: e.detail.value })} /></FormField>
                  <FormField label="Volume type">
                    <Select selectedOption={pick(VOLUME_TYPES, volumeType)} options={VOLUME_TYPES} onChange={(e) => set({ volumeType: e.detail.selectedOption.value ?? '' })} />
                  </FormField>
                  <FormField label="Device name"><Box padding={{ top: 'xs' }}>{image.RootDeviceName}</Box></FormField>
                </ColumnLayout>
              ) : <Box color="text-body-secondary">{image ? 'This AMI uses an instance store root device. No EBS settings apply.' : 'Choose an AMI first.'}</Box>}
            </Container>
            <ExpandableSection variant="container" headerText="Advanced details">
              <FormField label="User data - optional" description="Script or cloud-init config. It's base64-encoded for you. The emulator stores it but doesn't run it." stretch>
                <Textarea value={f.userData} onChange={(e) => set({ userData: e.detail.value })} rows={6} spellcheck={false} placeholder="#!/bin/bash" />
              </FormField>
            </ExpandableSection>
          </SpaceBetween>
        </form>
        <Container header={<Header variant="h2">Summary</Header>}>
          <SpaceBetween size="m">
            <FormField label="Number of instances" errorText={errors.count}>
              <Input type="number" inputMode="numeric" value={f.count} onChange={(e) => set({ count: e.detail.value })} />
            </FormField>
            <KeyValuePairs columns={1} items={[
              { label: 'Software image (AMI)', value: image ? <SpaceBetween size="xxxs"><span>{image.Name}</span><Box variant="small">{image.ImageId}</Box></SpaceBetween> : '–' },
              { label: 'Virtual server type (instance type)', value: f.type ? `${f.type}${selectedType ? ` (${selectedType.VCpuInfo?.DefaultVCpus ?? '?'} vCPU, ${memoryText(selectedType.MemoryInfo?.SizeInMiB)})` : ''}` : '–' },
              { label: 'Firewall (security group)', value: f.firewall === 'create' ? `New security group: ${f.sgName}` : sgOptions.filter((o) => f.groupIds.includes(o.value)).map((o) => o.label).join(', ') || '–' },
              { label: 'Storage (volumes)', value: image?.RootDeviceType === 'ebs' ? `1 volume - ${size} GiB ${volumeType}` : 'Instance store' },
            ]} />
            {error && <Alert type="error" header="Launch failed">{error}</Alert>}
            {submitted && !valid && <Alert type="warning">Fix the highlighted fields to continue.</Alert>}
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => go('instances')}>Cancel</Button>
              <Button variant="primary" loading={busy} {...gate(ec2.readOnly, !supported(model, 'RunInstances') && NOT_SUPPORTED)} onClick={() => void launch()}>Launch instance</Button>
            </SpaceBetween>
          </SpaceBetween>
        </Container>
      </Grid>
    </ContentLayout>
  );
}

// ============================================================ Security groups

function RulesTable({ title, rules, loading, error, onRefresh, actions, showGroup }: {
  title: string; rules?: SgRule[]; loading: boolean; error?: Error; onRefresh(): void; actions?: ReactNode; showGroup?: boolean;
}) {
  const egress = title.startsWith('Outbound');
  const columns: Column<SgRule>[] = [
    { id: 'id', header: 'Security group rule ID', cell: (r) => r.SecurityGroupRuleId, sortingField: 'SecurityGroupRuleId' },
    ...(showGroup ? [{ id: 'group', header: 'Security group', cell: (r: SgRule) => <IdLink to="security-groups" id={r.GroupId} /> }] : []),
    { id: 'ip', header: 'IP version', cell: ipVersion },
    { id: 'type', header: 'Type', cell: (r) => ruleTypeOf(r.IpProtocol, r.FromPort, r.ToPort).label },
    { id: 'protocol', header: 'Protocol', cell: (r) => protocolLabel(r.IpProtocol) },
    { id: 'ports', header: 'Port range', cell: (r) => portRangeText(r.IpProtocol, r.FromPort, r.ToPort) },
    { id: 'source', header: egress ? 'Destination' : 'Source', cell: (r) => (r.ReferencedGroupInfo?.GroupId ? <IdLink to="security-groups" id={r.ReferencedGroupInfo.GroupId} /> : ruleSource(r)) },
    { id: 'desc', header: 'Description', cell: (r) => r.Description || '–' },
  ];
  return (
    <Ec2Table<SgRule> prefsKey={`rules-${egress ? 'out' : 'in'}${showGroup ? '-inst' : ''}`} variant="container" title={title} items={rules} loading={loading} error={error} onRefresh={onRefresh}
      trackBy="SecurityGroupRuleId" selectionType="none" filterPlaceholder="Filter rules" emptyTitle={`No ${title.toLowerCase()}`}
      emptyBody={egress ? 'This security group has no outbound rules, so it blocks all outbound traffic.' : 'This security group has no inbound rules, so it blocks all inbound traffic.'}
      actions={actions} columns={columns} />
  );
}

function sgText(g: SecurityGroup): string {
  return [nameOf(g), g.GroupId, g.GroupName, g.VpcId, g.Description].filter(Boolean).join(' ');
}

function SecurityGroupsPage({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const go = useGo();
  const [params] = useSearchParams();
  const list = useAsync(() => ec2.api.securityGroups(), [ec2.api]);
  const [selected, setSelected] = useState<SecurityGroup[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, list.reload);
  const one = selected.length === 1 ? selected[0] : undefined;
  const defaults = selected.filter((g) => g.GroupName === 'default');
  return (
    <ListPage model={model} crumb={{ text: 'Security groups', to: 'security-groups' }} readOnly={ec2.readOnly}>
      {confirmNode}
      {tagsNode}
      {creating && <CreateSecurityGroupModal ec2={ec2} onClose={() => setCreating(false)} onCreated={(id) => go(`security-groups/${id}`)} />}
      <Ec2Table<SecurityGroup>
        prefsKey="security-groups" title="Security groups" items={list.data} loading={list.loading} error={list.error} onRefresh={list.reload}
        trackBy="GroupId" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find security groups" getText={sgText} defaultFilter={params.get('filter') ?? undefined}
        emptyTitle="No security groups" emptyAction={<Button {...gate(ec2.readOnly)} onClick={() => setCreating(true)}>Create security group</Button>}
        actions={<>
          <Actions items={[
            { id: 'inbound', text: 'Edit inbound rules', disabled: !one, disabledReason: 'Select one security group.' },
            { id: 'outbound', text: 'Edit outbound rules', disabled: !one, disabledReason: 'Select one security group.' },
            { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly, !one && 'Select one security group.') },
            { id: 'delete', text: 'Delete security groups', ...gate(ec2.readOnly, !selected.length ? 'Select a security group.' : defaults.length > 0 && 'Default security groups can\'t be deleted.') },
          ]} onItemClick={(id) => {
            if (id === 'inbound' && one) go(`security-groups/${one.GroupId}/edit-inbound`);
            else if (id === 'outbound' && one) go(`security-groups/${one.GroupId}/edit-outbound`);
            else if (id === 'tags' && one) editTags(one.GroupId, one.Tags);
            else if (id === 'delete') {
              const ids = selected.map((g) => g.GroupId);
              confirm({
                title: `Delete ${ids.length === 1 ? `security group ${selected[0].GroupName}` : `${ids.length} security groups`}?`,
                body: <SpaceBetween size="s"><Box>Security groups that are in use by instances or referenced by other groups can't be deleted.</Box><Box variant="code">{ids.join(', ')}</Box></SpaceBetween>,
                onConfirm: async () => {
                  for (const g of ids) await ec2.write('DeleteSecurityGroup', { GroupId: g }, `Deleted security group ${g}`);
                  setSelected([]);
                  list.reload();
                },
              });
            }
          }} />
          <Button variant="primary" {...gate(ec2.readOnly)} onClick={() => setCreating(true)}>Create security group</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', cell: (g) => <NameCell item={g} isDefault={g.GroupName === 'default'} /> },
          { id: 'id', header: 'Security group ID', cell: (g) => <IdLink to="security-groups" id={g.GroupId} />, sortingField: 'GroupId' },
          { id: 'groupName', header: 'Security group name', cell: (g) => g.GroupName, sortingField: 'GroupName' },
          { id: 'vpc', header: 'VPC ID', cell: (g) => <IdLink to="vpcs" id={g.VpcId} />, sortingField: 'VpcId' },
          { id: 'desc', header: 'Description', cell: (g) => g.Description || '–' },
          { id: 'owner', header: 'Owner', cell: (g) => g.OwnerId ?? '–' },
          { id: 'in', header: 'Inbound rules count', cell: (g) => pluralize(g.IpPermissions?.length ?? 0, 'permission entry', 'permission entries') },
          { id: 'out', header: 'Outbound rules count', cell: (g) => pluralize(g.IpPermissionsEgress?.length ?? 0, 'permission entry', 'permission entries') },
        ]}
      />
    </ListPage>
  );
}

function CreateSecurityGroupModal({ ec2, onClose, onCreated, vpcId: initialVpc }: { ec2: Ec2; onClose(): void; onCreated(id: string): void; vpcId?: string }) {
  const vpcs = useAsync(() => ec2.api.vpcs(), [ec2.api]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [vpcId, setVpcId] = useState(initialVpc ?? '');
  useEffect(() => { if (!vpcId && vpcs.data) setVpcId(vpcs.data.find((v) => v.IsDefault)?.VpcId ?? vpcs.data[0]?.VpcId ?? ''); }, [vpcs.data, vpcId]);
  const options = (vpcs.data ?? []).map(vpcOption);
  const nameOk = /^[\w .:/()#,@[\]+=&;{}!$*-]{1,255}$/.test(name) && !name.toLowerCase().startsWith('sg-');
  const descOk = /^[\w .:/()#,@[\]+=&;{}!$*-]{1,255}$/.test(description);
  return (
    <FormModal title="Create security group" submitLabel="Create security group" disabled={!nameOk || !descOk || !vpcId} onClose={onClose}
      description="Add inbound and outbound rules after you create it. New groups allow all outbound traffic."
      onSubmit={async () => {
        const r = await ec2.write<{ GroupId: string }>('CreateSecurityGroup', { GroupName: name, Description: description, VpcId: vpcId }, `Created security group ${name}`);
        onCreated(r.GroupId);
      }}>
      <FormField label="Security group name" constraintText="Up to 255 characters. Can't start with sg-." errorText={name && !nameOk ? 'Enter a valid name.' : undefined}>
        <Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus ariaRequired placeholder="MySecurityGroup" />
      </FormField>
      <FormField label="Description" errorText={description && !descOk ? 'Use letters, numbers, spaces and ._-:/()#,@[]+=&;{}!$*' : undefined}>
        <Input value={description} onChange={(e) => setDescription(e.detail.value)} ariaRequired placeholder="Allows SSH access to developers" />
      </FormField>
      <FormField label="VPC">
        <Select selectedOption={pick(options, vpcId)} options={options} onChange={(e) => setVpcId(e.detail.selectedOption.value ?? '')} statusType={vpcs.loading ? 'loading' : 'finished'} />
      </FormField>
    </FormModal>
  );
}

function SecurityGroupDetail({ instance, model, id }: PageProps & { id: string }) {
  const ec2 = useEc2(instance);
  const go = useGo();
  const sg = useAsync(async () => {
    const [g] = await ec2.api.securityGroups({ GroupIds: [id] });
    if (!g) throw new Error(`Security group ${id} doesn't exist.`);
    return g;
  }, [ec2.api, id]);
  const rules = useAsync(() => ec2.api.rules([id]), [ec2.api, id]);
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, sg.reload);
  const g = sg.data;
  const isDefault = g?.GroupName === 'default';
  const reload = () => { sg.reload(); rules.reload(); };
  const inbound = rules.data?.filter((r) => !r.IsEgress);
  const outbound = rules.data?.filter((r) => r.IsEgress);
  return (
    <ContentLayout header={
      <SpaceBetween size="s">
        <Crumbs model={model} trail={[{ text: 'Security groups', to: 'security-groups' }, { text: id, to: `security-groups/${id}` }]} />
        <Header variant="h1" description={g?.Description}
          actions={g && (
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh security group" loading={sg.loading || rules.loading} onClick={reload} />
              <Actions items={[
                { id: 'inbound', text: 'Edit inbound rules' },
                { id: 'outbound', text: 'Edit outbound rules' },
                { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly) },
                { id: 'delete', text: 'Delete security group', ...gate(ec2.readOnly, isDefault && 'Default security groups can\'t be deleted.') },
              ]} onItemClick={(a) => {
                if (a === 'inbound') go(`security-groups/${id}/edit-inbound`);
                else if (a === 'outbound') go(`security-groups/${id}/edit-outbound`);
                else if (a === 'tags') editTags(id, g.Tags);
                else confirm({
                  title: `Delete security group ${g.GroupName}?`,
                  body: <>Delete <b>{id}</b>? Groups that are in use by instances or referenced by other groups can't be deleted.</>,
                  onConfirm: async () => { await ec2.write('DeleteSecurityGroup', { GroupId: id }, `Deleted security group ${g.GroupName}`); go('security-groups'); },
                });
              }} />
            </SpaceBetween>
          )}>
          <SpaceBetween direction="horizontal" size="xs" alignItems="center"><span>{id} - {g?.GroupName ?? '…'}</span>{isDefault && <Badge color="blue">Default</Badge>}</SpaceBetween>
        </Header>
      </SpaceBetween>
    }>
      <SpaceBetween size="l">
        {confirmNode}
        {tagsNode}
        <ReadOnlyAlert readOnly={ec2.readOnly} />
        {sg.error ? <ErrorAlert error={sg.error} onRetry={sg.reload} /> : (
          <Container header={<Header variant="h2">Details</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Security group name', value: g?.GroupName ?? '…' },
              { label: 'Security group ID', value: id },
              { label: 'Description', value: g?.Description || '–' },
              { label: 'VPC ID', value: <IdLink to="vpcs" id={g?.VpcId} /> },
              { label: 'Owner', value: g?.OwnerId ?? '–' },
              { label: 'Inbound rules count', value: inbound ? pluralize(inbound.length, 'permission entry', 'permission entries') : '…' },
              { label: 'Outbound rules count', value: outbound ? pluralize(outbound.length, 'permission entry', 'permission entries') : '…' },
            ]} />
          </Container>
        )}
        {g && (
          <Tabs tabs={[
            { id: 'in', label: 'Inbound rules', content: <RulesTable title="Inbound rules" rules={inbound} loading={rules.loading} error={rules.error} onRefresh={rules.reload} actions={<Button {...gate(ec2.readOnly)} onClick={() => go(`security-groups/${id}/edit-inbound`)}>Edit inbound rules</Button>} /> },
            { id: 'out', label: 'Outbound rules', content: <RulesTable title="Outbound rules" rules={outbound} loading={rules.loading} error={rules.error} onRefresh={rules.reload} actions={<Button {...gate(ec2.readOnly)} onClick={() => go(`security-groups/${id}/edit-outbound`)}>Edit outbound rules</Button>} /> },
            { id: 'tags', label: 'Tags', content: <TagsTab ec2={ec2} resourceId={id} tags={g.Tags ?? []} onDone={sg.reload} /> },
          ]} />
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

const RULE_TYPE_OPTIONS: SelectProps.Option[] = RULE_TYPES.map((t) => ({ value: t.id, label: t.label }));

function EditRules({ instance, model, id, egress }: PageProps & { id: string; egress: boolean }) {
  const ec2 = useEc2(instance);
  const go = useGo();
  const data = useAsync(async () => {
    const [g] = await ec2.api.securityGroups({ GroupIds: [id] });
    if (!g) throw new Error(`Security group ${id} doesn't exist.`);
    const [rules, peers] = await Promise.all([ec2.api.rules([id]), g.VpcId ? ec2.api.securityGroups(vpcFilter(g.VpcId)) : Promise.resolve([])]);
    return { group: g, rules: rules.filter((r) => r.IsEgress === egress), peers };
  }, [ec2.api, id, egress]);
  const [drafts, setDrafts] = useState<RuleDraft[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [submitted, setSubmitted] = useState(false);
  // Reset the editor whenever fresh rules arrive (first load, or the reload after a failed save).
  const [loaded, setLoaded] = useState<unknown>();
  useEffect(() => {
    if (data.data && data.data !== loaded) { setLoaded(data.data); setDrafts(data.data.rules.map(draftFromRule)); }
  }, [data.data, loaded]);
  const items = drafts ?? [];
  const errors = items.map(draftErrors);
  const valid = errors.every((e) => !e.ports && !e.source && !e.protocol);
  const direction = egress ? 'outbound' : 'inbound';
  const back = () => go(`security-groups/${id}`);
  const update = (i: number, patch: Partial<RuleDraft>) => setDrafts(items.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const sourceOptions = [
    { value: '0.0.0.0/0', label: '0.0.0.0/0', description: 'Anywhere-IPv4' },
    { value: '::/0', label: '::/0', description: 'Anywhere-IPv6' },
    ...(data.data?.peers ?? []).map((g) => ({ value: g.GroupId, label: g.GroupId, description: g.GroupName })),
  ];

  const save = async () => {
    setSubmitted(true);
    if (!valid || !data.data) return;
    const { revoke, authorize } = planRuleChanges(data.data.rules, items);
    if (!revoke.length && !authorize.length) { back(); return; }
    setBusy(true);
    setError(undefined);
    const suffix = egress ? 'Egress' : 'Ingress';
    try {
      if (revoke.length) await ec2.write(`RevokeSecurityGroup${suffix}`, { GroupId: id, SecurityGroupRuleIds: revoke }, authorize.length ? undefined : `Saved ${direction} rules for ${id}`);
      if (authorize.length) await ec2.write(`AuthorizeSecurityGroup${suffix}`, { GroupId: id, IpPermissions: authorize }, `Saved ${direction} rules for ${id}`);
      back();
    } catch (e) {
      setError(`${(e as Error).message}${revoke.length ? ' Some rules may already have been removed; review the security group.' : ''}`);
      data.reload();
    } finally {
      setBusy(false);
    }
  };

  const title = `Edit ${direction} rules`;
  return (
    <ContentLayout header={
      <SpaceBetween size="s">
        <Crumbs model={model} trail={[{ text: 'Security groups', to: 'security-groups' }, { text: id, to: `security-groups/${id}` }, { text: title, to: `security-groups/${id}/edit-${direction}` }]} />
        <Header variant="h1" description={`${egress ? 'Outbound' : 'Inbound'} rules control the ${egress ? 'outgoing traffic that\'s allowed to leave' : 'incoming traffic that\'s allowed to reach'} the instance.`}>{title}</Header>
      </SpaceBetween>
    }>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Form errorText={error}
          actions={<SpaceBetween direction="horizontal" size="xs">
            <Button formAction="none" variant="link" onClick={back}>Cancel</Button>
            <Button variant="primary" loading={busy} {...gate(ec2.readOnly, !data.data && 'Loading rules.')} onClick={() => void save()}>Save rules</Button>
          </SpaceBetween>}>
          <SpaceBetween size="l">
            <ReadOnlyAlert readOnly={ec2.readOnly} />
            {data.error ? <ErrorAlert error={data.error} onRetry={data.reload} /> : (
              <Container header={<Header variant="h2" description={data.data ? `${data.data.group.GroupName} (${id})` : undefined}>{egress ? 'Outbound rules' : 'Inbound rules'}</Header>}>
                {!drafts ? <StatusIndicator type="loading">Loading rules</StatusIndicator> : (
                  <SpaceBetween size="m">
                    <AttributeEditor
                      items={items}
                      addButtonText="Add rule"
                      removeButtonText="Delete"
                      empty={`This security group has no ${direction} rules.`}
                      onAddButtonClick={() => setDrafts([...items, newDraft(egress)])}
                      onRemoveButtonClick={({ detail }) => setDrafts(items.filter((_d, i) => i !== detail.itemIndex))}
                      definition={[
                        { label: 'Security group rule ID', control: (d) => <Box padding={{ top: 'xs' }} color="text-body-secondary">{d.ruleId ?? '–'}</Box> },
                        {
                          label: 'Type',
                          control: (d, i) => (
                            <Select selectedOption={pick(RULE_TYPE_OPTIONS, d.type)} options={RULE_TYPE_OPTIONS} filteringType="auto" expandToViewport
                              onChange={(e) => {
                                const t = RULE_TYPES.find((x) => x.id === e.detail.selectedOption.value) ?? RULE_TYPES[0];
                                update(i, { type: t.id, protocol: t.id === 'custom-protocol' ? '' : t.protocol, ports: t.ports ? '' : d.ports });
                              }} />
                          ),
                        },
                        {
                          label: 'Protocol', errorText: (_d, i) => (submitted ? errors[i].protocol : undefined),
                          control: (d, i) => (d.type === 'custom-protocol'
                            ? <Input value={d.protocol} onChange={(e) => update(i, { protocol: e.detail.value })} placeholder="Protocol number" inputMode="numeric" />
                            : <Box padding={{ top: 'xs' }}>{protocolLabel(RULE_TYPES.find((t) => t.id === d.type)?.protocol ?? d.protocol)}</Box>),
                        },
                        {
                          label: 'Port range', errorText: (_d, i) => (submitted || items[i].ports ? errors[i].ports : undefined),
                          control: (d, i) => {
                            const t = RULE_TYPES.find((x) => x.id === d.type);
                            if (t?.ports) return <Input value={t.ports[0] === -1 ? 'All' : t.ports[0] === t.ports[1] ? String(t.ports[0]) : `${t.ports[0]} - ${t.ports[1]}`} disabled onChange={() => undefined} />;
                            return <Input value={d.ports} onChange={(e) => update(i, { ports: e.detail.value })} placeholder="0 - 65535" />;
                          },
                        },
                        {
                          label: egress ? 'Destination' : 'Source', errorText: (_d, i) => (submitted || items[i].source ? errors[i].source : undefined),
                          control: (d, i) => (
                            <Autosuggest value={d.source} onChange={(e) => update(i, { source: e.detail.value })} options={sourceOptions} expandToViewport
                              placeholder="CIDR, IP or security group" ariaLabel={egress ? 'Destination' : 'Source'} enteredTextLabel={(v) => `Use: ${v}`} empty="No matches" />
                          ),
                        },
                        { label: 'Description - optional', control: (d, i) => <Input value={d.description} onChange={(e) => update(i, { description: e.detail.value })} /> },
                      ]}
                    />
                    <Alert type="info">Rules you change are removed and added again, so they get new rule IDs.</Alert>
                  </SpaceBetween>
                )}
              </Container>
            )}
          </SpaceBetween>
        </Form>
      </form>
    </ContentLayout>
  );
}

// ============================================================ VPCs

function vpcText(v: Vpc): string {
  return [nameOf(v), v.VpcId, v.CidrBlock, v.State, v.IsDefault ? 'default' : '', ...(v.Tags ?? []).map((t) => `${t.Key}=${t.Value}`)].filter(Boolean).join(' ');
}

/** Deletes a VPC and the subnets, gateways, route tables and security groups in it. */
async function deleteVpc(ec2: Ec2, vpcId: string) {
  const f = vpcFilter(vpcId);
  const live = (await ec2.api.instances(f)).filter((i) => i.State.Name !== 'terminated');
  if (live.length) throw new Error(`Terminate the ${pluralize(live.length, 'instance')} in this VPC first: ${live.map((i) => i.InstanceId).join(', ')}.`);
  const [subnets, igws, rts, sgs] = await Promise.all([
    ec2.api.subnets(f), ec2.api.igws({ Filters: [{ Name: 'attachment.vpc-id', Values: [vpcId] }] }), ec2.api.routeTables(f), ec2.api.securityGroups(f),
  ]);
  for (const rt of rts) {
    if (rt.Associations?.some((a) => a.Main)) continue;
    for (const a of rt.Associations ?? []) if (a.RouteTableAssociationId) await ec2.write('DisassociateRouteTable', { AssociationId: a.RouteTableAssociationId });
    await ec2.write('DeleteRouteTable', { RouteTableId: rt.RouteTableId });
  }
  for (const g of igws) {
    await ec2.write('DetachInternetGateway', { InternetGatewayId: g.InternetGatewayId, VpcId: vpcId });
    await ec2.write('DeleteInternetGateway', { InternetGatewayId: g.InternetGatewayId });
  }
  for (const s of subnets) await ec2.write('DeleteSubnet', { SubnetId: s.SubnetId });
  for (const g of sgs) if (g.GroupName !== 'default') await ec2.write('DeleteSecurityGroup', { GroupId: g.GroupId });
  await ec2.write('DeleteVpc', { VpcId: vpcId }, `Deleted VPC ${vpcId}`);
}

function confirmDeleteVpc(confirm: ReturnType<typeof useConfirm>[1], ec2: Ec2, v: Vpc, onDone: () => void) {
  confirm({
    title: `Delete VPC ${nameOf(v) ?? v.VpcId}?`,
    body: <SpaceBetween size="s"><Box>This also deletes the subnets, security groups, custom route tables and internet gateways in <b>{v.VpcId}</b>. Terminate its instances first.</Box></SpaceBetween>,
    confirmLabel: 'Delete VPC',
    onConfirm: async () => { await deleteVpc(ec2, v.VpcId); onDone(); },
  });
}

function VpcsPage({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const list = useAsync(() => ec2.api.vpcs(), [ec2.api]);
  const [selected, setSelected] = useState<Vpc[]>([]);
  const [modal, setModal] = useState<'create' | 'settings'>();
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, list.reload);
  const one = selected.length === 1 ? selected[0] : undefined;
  const go = useGo();
  return (
    <ListPage model={model} crumb={{ text: 'Your VPCs', to: 'vpcs' }} readOnly={ec2.readOnly}>
      {confirmNode}
      {tagsNode}
      {modal === 'create' && <CreateVpcModal ec2={ec2} onClose={() => setModal(undefined)} onCreated={(id) => go(`vpcs/${id}`)} />}
      {modal === 'settings' && one && <VpcSettingsModal ec2={ec2} vpcId={one.VpcId} onClose={() => setModal(undefined)} />}
      <Ec2Table<Vpc>
        prefsKey="vpcs" title="Your VPCs" items={list.data} loading={list.loading} error={list.error} onRefresh={list.reload}
        trackBy="VpcId" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find VPCs" getText={vpcText}
        emptyTitle="No VPCs" emptyAction={<Button {...gate(ec2.readOnly)} onClick={() => setModal('create')}>Create VPC</Button>}
        actions={<>
          <Actions items={[
            { id: 'settings', text: 'Edit VPC settings', ...gate(ec2.readOnly, !supported(model, 'ModifyVpcAttribute') ? NOT_SUPPORTED : !one && 'Select a VPC.') },
            { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly, !one && 'Select a VPC.') },
            { id: 'delete', text: 'Delete VPC', ...gate(ec2.readOnly, !one ? 'Select a VPC.' : one.IsDefault && 'The default VPC can\'t be deleted here.') },
          ]} onItemClick={(a) => {
            if (!one) return;
            if (a === 'settings') setModal('settings');
            else if (a === 'tags') editTags(one.VpcId, one.Tags);
            else confirmDeleteVpc(confirm, ec2, one, () => { setSelected([]); list.reload(); });
          }} />
          <Button variant="primary" {...gate(ec2.readOnly)} onClick={() => setModal('create')}>Create VPC</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', cell: (v) => <NameCell item={v} isDefault={v.IsDefault} /> },
          { id: 'id', header: 'VPC ID', cell: (v) => <IdLink to="vpcs" id={v.VpcId} />, sortingField: 'VpcId' },
          { id: 'state', header: 'State', cell: (v) => <State value={v.State} /> },
          { id: 'cidr', header: 'IPv4 CIDR', cell: (v) => v.CidrBlock ?? '–', sortingField: 'CidrBlock' },
          { id: 'ipv6', header: 'IPv6 CIDR', cell: (v) => v.Ipv6CidrBlockAssociationSet?.map((a) => a.Ipv6CidrBlock).join(', ') || '–', hidden: true },
          { id: 'dhcp', header: 'DHCP option set', cell: (v) => v.DhcpOptionsId ?? '–' },
          { id: 'tenancy', header: 'Tenancy', cell: (v) => v.InstanceTenancy ?? '–' },
          { id: 'default', header: 'Default VPC', cell: (v) => yesNo(v.IsDefault) },
          { id: 'owner', header: 'Owner ID', cell: (v) => v.OwnerId ?? '–' },
        ]}
      />
    </ListPage>
  );
}

function CreateVpcModal({ ec2, onClose, onCreated }: { ec2: Ec2; onClose(): void; onCreated(id: string): void }) {
  const [name, setName] = useState('');
  const [cidr, setCidr] = useState('10.0.0.0/16');
  const [tenancy, setTenancy] = useState('default');
  const prefix = Number(cidr.split('/')[1]);
  const ok = isCidr4(cidr) && prefix >= 16 && prefix <= 28;
  const tenancyOptions = [{ value: 'default', label: 'Default' }, { value: 'dedicated', label: 'Dedicated' }];
  return (
    <FormModal title="Create VPC" submitLabel="Create VPC" disabled={!ok} onClose={onClose}
      onSubmit={async () => {
        const r = await ec2.write<{ Vpc: Vpc }>('CreateVpc', { CidrBlock: cidr, InstanceTenancy: tenancy, TagSpecifications: tagSpec('vpc', name) }, `Created VPC ${name || cidr}`);
        onCreated(r.Vpc.VpcId);
      }}>
      <FormField label="Name tag - optional"><Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus placeholder="my-vpc-01" /></FormField>
      <FormField label="IPv4 CIDR" constraintText="CIDR block size must be between /16 and /28." errorText={cidr && !ok ? 'Enter a CIDR block between /16 and /28, like 10.0.0.0/16.' : undefined}>
        <Input value={cidr} onChange={(e) => setCidr(e.detail.value.trim())} ariaRequired />
      </FormField>
      <FormField label="Tenancy"><Select selectedOption={pick(tenancyOptions, tenancy)} options={tenancyOptions} onChange={(e) => setTenancy(e.detail.selectedOption.value ?? 'default')} /></FormField>
    </FormModal>
  );
}

function VpcSettingsModal({ ec2, vpcId, onClose, onDone }: { ec2: Ec2; vpcId: string; onClose(): void; onDone?(): void }) {
  const attrs = useAsync(async () => {
    const [support, hostnames] = await Promise.all([
      ec2.read<{ EnableDnsSupport?: { Value?: boolean } }>('DescribeVpcAttribute', { VpcId: vpcId, Attribute: 'enableDnsSupport' }),
      ec2.read<{ EnableDnsHostnames?: { Value?: boolean } }>('DescribeVpcAttribute', { VpcId: vpcId, Attribute: 'enableDnsHostnames' }),
    ]);
    return { support: Boolean(support.EnableDnsSupport?.Value), hostnames: Boolean(hostnames.EnableDnsHostnames?.Value) };
  }, [ec2.read, vpcId]);
  const [support, setSupport] = useState<boolean>();
  const [hostnames, setHostnames] = useState<boolean>();
  const s = support ?? attrs.data?.support ?? false;
  const h = hostnames ?? attrs.data?.hostnames ?? false;
  return (
    <FormModal title="Edit VPC settings" submitLabel="Save" disabled={!attrs.data} onClose={onClose} description={<>DNS settings for <b>{vpcId}</b>.</>}
      onSubmit={async () => {
        if (s !== attrs.data?.support) await ec2.write('ModifyVpcAttribute', { VpcId: vpcId, EnableDnsSupport: { Value: s } });
        if (h !== attrs.data?.hostnames) await ec2.write('ModifyVpcAttribute', { VpcId: vpcId, EnableDnsHostnames: { Value: h } });
        ec2.flash(`Saved settings for ${vpcId}`);
        onDone?.();
      }}>
      {attrs.error && <ErrorAlert error={attrs.error} onRetry={attrs.reload} />}
      <Checkbox checked={s} onChange={(e) => setSupport(e.detail.checked)} description="Resolve DNS names through the Amazon-provided DNS server.">Enable DNS resolution</Checkbox>
      <Checkbox checked={h} onChange={(e) => setHostnames(e.detail.checked)} description="Give instances with public IP addresses public DNS hostnames.">Enable DNS hostnames</Checkbox>
    </FormModal>
  );
}

function VpcDetail({ instance, model, id }: PageProps & { id: string }) {
  const ec2 = useEc2(instance);
  const go = useGo();
  const data = useAsync(async () => {
    const [v] = await ec2.api.vpcs({ VpcIds: [id] });
    if (!v) throw new Error(`VPC ${id} doesn't exist.`);
    return v;
  }, [ec2.api, id]);
  const related = useAsync(async () => {
    const f = vpcFilter(id);
    const [subnets, rts, sgs, igws, support, hostnames] = await Promise.all([
      ec2.api.subnets(f), ec2.api.routeTables(f), ec2.api.securityGroups(f), ec2.api.igws({ Filters: [{ Name: 'attachment.vpc-id', Values: [id] }] }),
      ec2.read<{ EnableDnsSupport?: { Value?: boolean } }>('DescribeVpcAttribute', { VpcId: id, Attribute: 'enableDnsSupport' }).catch(() => ({ EnableDnsSupport: undefined })),
      ec2.read<{ EnableDnsHostnames?: { Value?: boolean } }>('DescribeVpcAttribute', { VpcId: id, Attribute: 'enableDnsHostnames' }).catch(() => ({ EnableDnsHostnames: undefined })),
    ]);
    return { subnets, rts, sgs, igws, dnsSupport: support.EnableDnsSupport?.Value, dnsHostnames: hostnames.EnableDnsHostnames?.Value };
  }, [ec2.api, ec2.read, id]);
  const [modal, setModal] = useState<'settings'>();
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, data.reload);
  const v = data.data;
  const r = related.data;
  const main = r?.rts.find((t) => t.Associations?.some((a) => a.Main));
  const enabled = (b?: boolean) => (b === undefined ? '–' : b ? 'Enabled' : 'Disabled');
  return (
    <ContentLayout header={
      <SpaceBetween size="s">
        <Crumbs model={model} trail={[{ text: 'Your VPCs', to: 'vpcs' }, { text: id, to: `vpcs/${id}` }]} />
        <Header variant="h1"
          actions={v && (
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh VPC" loading={data.loading || related.loading} onClick={() => { data.reload(); related.reload(); }} />
              <Actions items={[
                { id: 'settings', text: 'Edit VPC settings', ...gate(ec2.readOnly, !supported(model, 'ModifyVpcAttribute') && NOT_SUPPORTED) },
                { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly) },
                { id: 'delete', text: 'Delete VPC', ...gate(ec2.readOnly, v.IsDefault && 'The default VPC can\'t be deleted here.') },
              ]} onItemClick={(a) => {
                if (a === 'settings') setModal('settings');
                else if (a === 'tags') editTags(id, v.Tags);
                else confirmDeleteVpc(confirm, ec2, v, () => go('vpcs'));
              }} />
            </SpaceBetween>
          )}>
          <SpaceBetween direction="horizontal" size="xs" alignItems="center"><span>{id}{v && nameOf(v) ? ` / ${nameOf(v)}` : ''}</span>{v?.IsDefault && <Badge color="blue">Default</Badge>}</SpaceBetween>
        </Header>
      </SpaceBetween>
    }>
      <SpaceBetween size="l">
        {confirmNode}
        {tagsNode}
        {modal === 'settings' && <VpcSettingsModal ec2={ec2} vpcId={id} onClose={() => setModal(undefined)} onDone={related.reload} />}
        <ReadOnlyAlert readOnly={ec2.readOnly} />
        {data.error ? <ErrorAlert error={data.error} onRetry={data.reload} /> : (
          <Container header={<Header variant="h2">Details</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'VPC ID', value: id },
              { label: 'State', value: <State value={v?.State} /> },
              { label: 'IPv4 CIDR', value: v?.CidrBlock ?? '–' },
              { label: 'Default VPC', value: yesNo(v?.IsDefault) },
              { label: 'DNS resolution', value: enabled(r?.dnsSupport) },
              { label: 'DNS hostnames', value: enabled(r?.dnsHostnames) },
              { label: 'Tenancy', value: v?.InstanceTenancy ?? '–' },
              { label: 'DHCP option set', value: v?.DhcpOptionsId ?? '–' },
              { label: 'Main route table', value: main ? <IdLink to="route-tables" id={main.RouteTableId} /> : '–' },
              { label: 'Owner ID', value: v?.OwnerId ?? '–' },
            ]} />
          </Container>
        )}
        {v && (
          <Tabs tabs={[
            {
              id: 'subnets', label: 'Subnets', content: (
                <Ec2Table<Subnet> prefsKey="vpc-subnets" variant="container" title="Subnets" items={r?.subnets} loading={related.loading} error={related.error} onRefresh={related.reload}
                  trackBy="SubnetId" selectionType="none" filterPlaceholder="Find subnets" emptyTitle="No subnets"
                  actions={<Button onClick={() => go(`subnets?filter=${encodeURIComponent(id)}`)}>Manage subnets</Button>}
                  columns={[
                    { id: 'name', header: 'Name', cell: (s) => <NameCell item={s} isDefault={s.DefaultForAz} /> },
                    { id: 'id', header: 'Subnet ID', cell: (s) => s.SubnetId },
                    { id: 'cidr', header: 'IPv4 CIDR', cell: (s) => s.CidrBlock ?? '–' },
                    { id: 'az', header: 'Availability Zone', cell: (s) => s.AvailabilityZone ?? '–' },
                    { id: 'ips', header: 'Available IPv4 addresses', cell: (s) => String(s.AvailableIpAddressCount ?? '–') },
                  ]} />
              ),
            },
            {
              id: 'rts', label: 'Route tables', content: (
                <Ec2Table<RouteTable> prefsKey="vpc-rts" variant="container" title="Route tables" items={r?.rts} loading={related.loading} error={related.error} onRefresh={related.reload}
                  trackBy="RouteTableId" selectionType="none" filterPlaceholder="Find route tables" emptyTitle="No route tables"
                  columns={[
                    { id: 'name', header: 'Name', cell: (t) => nameOf(t) ?? '–' },
                    { id: 'id', header: 'Route table ID', cell: (t) => <IdLink to="route-tables" id={t.RouteTableId} /> },
                    { id: 'main', header: 'Main', cell: (t) => yesNo(t.Associations?.some((a) => a.Main)) },
                    { id: 'routes', header: 'Routes', cell: (t) => String(t.Routes?.length ?? 0) },
                  ]} />
              ),
            },
            {
              id: 'sgs', label: 'Security groups', content: (
                <Ec2Table<SecurityGroup> prefsKey="vpc-sgs" variant="container" title="Security groups" items={r?.sgs} loading={related.loading} error={related.error} onRefresh={related.reload}
                  trackBy="GroupId" selectionType="none" filterPlaceholder="Find security groups" emptyTitle="No security groups"
                  columns={[
                    { id: 'id', header: 'Security group ID', cell: (g) => <IdLink to="security-groups" id={g.GroupId} /> },
                    { id: 'name', header: 'Security group name', cell: (g) => <SpaceBetween direction="horizontal" size="xs"><span>{g.GroupName}</span>{g.GroupName === 'default' && <Badge color="blue">Default</Badge>}</SpaceBetween> },
                    { id: 'desc', header: 'Description', cell: (g) => g.Description || '–' },
                  ]} />
              ),
            },
            {
              id: 'igws', label: 'Internet gateways', content: (
                <Ec2Table<InternetGateway> prefsKey="vpc-igws" variant="container" title="Internet gateways" items={r?.igws} loading={related.loading} error={related.error} onRefresh={related.reload}
                  trackBy="InternetGatewayId" selectionType="none" filterPlaceholder="Find internet gateways" emptyTitle="No internet gateway" emptyBody="Attach one so resources in public subnets can reach the internet."
                  actions={<Button onClick={() => go('internet-gateways')}>Manage internet gateways</Button>}
                  columns={[
                    { id: 'name', header: 'Name', cell: (g) => nameOf(g) ?? '–' },
                    { id: 'id', header: 'Internet gateway ID', cell: (g) => g.InternetGatewayId },
                    { id: 'state', header: 'State', cell: (g) => <State value={g.Attachments?.find((a) => a.VpcId === id)?.State === 'available' ? 'attached' : g.Attachments?.[0]?.State} /> },
                  ]} />
              ),
            },
            { id: 'tags', label: 'Tags', content: <TagsTab ec2={ec2} resourceId={id} tags={v.Tags ?? []} onDone={data.reload} /> },
          ]} />
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

// ============================================================ Subnets

function SubnetsPage({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const [params] = useSearchParams();
  const list = useAsync(() => ec2.api.subnets(), [ec2.api]);
  const [selected, setSelected] = useState<Subnet[]>([]);
  const [modal, setModal] = useState<'create' | 'settings'>();
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, list.reload);
  const one = selected.length === 1 ? selected[0] : undefined;
  return (
    <ListPage model={model} crumb={{ text: 'Subnets', to: 'subnets' }} readOnly={ec2.readOnly}>
      {confirmNode}
      {tagsNode}
      {modal === 'create' && <CreateSubnetModal ec2={ec2} vpcId={params.get('filter')?.startsWith('vpc-') ? params.get('filter') ?? undefined : undefined} onClose={() => setModal(undefined)} onDone={list.reload} />}
      {modal === 'settings' && one && <SubnetSettingsModal ec2={ec2} subnet={one} onClose={() => setModal(undefined)} onDone={list.reload} />}
      <Ec2Table<Subnet>
        prefsKey="subnets" title="Subnets" items={list.data} loading={list.loading} error={list.error} onRefresh={list.reload}
        trackBy="SubnetId" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find subnets" defaultFilter={params.get('filter') ?? undefined}
        getText={(s) => [nameOf(s), s.SubnetId, s.VpcId, s.CidrBlock, s.AvailabilityZone, s.State].filter(Boolean).join(' ')}
        emptyTitle="No subnets" emptyAction={<Button {...gate(ec2.readOnly)} onClick={() => setModal('create')}>Create subnet</Button>}
        actions={<>
          <Actions items={[
            { id: 'settings', text: 'Edit subnet settings', ...gate(ec2.readOnly, !supported(model, 'ModifySubnetAttribute') ? NOT_SUPPORTED : !one && 'Select a subnet.') },
            { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly, !one && 'Select a subnet.') },
            { id: 'delete', text: 'Delete subnet', ...gate(ec2.readOnly, !one && 'Select a subnet.') },
          ]} onItemClick={(a) => {
            if (!one) return;
            if (a === 'settings') setModal('settings');
            else if (a === 'tags') editTags(one.SubnetId, one.Tags);
            else confirm({
              title: `Delete subnet ${nameOf(one) ?? one.SubnetId}?`,
              body: <>Delete <b>{one.SubnetId}</b> ({one.CidrBlock})? Subnets with running instances or network interfaces can't be deleted.</>,
              onConfirm: async () => { await ec2.write('DeleteSubnet', { SubnetId: one.SubnetId }, `Deleted subnet ${one.SubnetId}`); setSelected([]); list.reload(); },
            });
          }} />
          <Button variant="primary" {...gate(ec2.readOnly)} onClick={() => setModal('create')}>Create subnet</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', cell: (s) => <NameCell item={s} isDefault={s.DefaultForAz} /> },
          { id: 'id', header: 'Subnet ID', cell: (s) => s.SubnetId, sortingField: 'SubnetId' },
          { id: 'state', header: 'State', cell: (s) => <State value={s.State} /> },
          { id: 'vpc', header: 'VPC', cell: (s) => <IdLink to="vpcs" id={s.VpcId} />, sortingField: 'VpcId' },
          { id: 'cidr', header: 'IPv4 CIDR', cell: (s) => s.CidrBlock ?? '–', sortingField: 'CidrBlock' },
          { id: 'ips', header: 'Available IPv4 addresses', cell: (s) => String(s.AvailableIpAddressCount ?? '–'), sortingField: 'AvailableIpAddressCount' },
          { id: 'az', header: 'Availability Zone', cell: (s) => s.AvailabilityZone ?? '–', sortingField: 'AvailabilityZone' },
          { id: 'azid', header: 'Availability Zone ID', cell: (s) => s.AvailabilityZoneId ?? '–', hidden: true },
          { id: 'default', header: 'Default subnet', cell: (s) => yesNo(s.DefaultForAz) },
          { id: 'public', header: 'Auto-assign public IPv4 address', cell: (s) => yesNo(s.MapPublicIpOnLaunch) },
          { id: 'owner', header: 'Owner ID', cell: (s) => s.OwnerId ?? '–', hidden: true },
        ]}
      />
    </ListPage>
  );
}

function CreateSubnetModal({ ec2, vpcId: initialVpc, onClose, onDone }: { ec2: Ec2; vpcId?: string; onClose(): void; onDone(): void }) {
  const vpcs = useAsync(() => ec2.api.vpcs(), [ec2.api]);
  const zones = useAsync(() => ec2.api.zones(), [ec2.api]);
  const [vpcId, setVpcId] = useState(initialVpc ?? '');
  const [name, setName] = useState('');
  const [az, setAz] = useState('');
  const [cidr, setCidr] = useState('');
  useEffect(() => { if (!vpcId && vpcs.data) setVpcId(vpcs.data.find((v) => !v.IsDefault)?.VpcId ?? vpcs.data[0]?.VpcId ?? ''); }, [vpcs.data, vpcId]);
  const vpcOptions = (vpcs.data ?? []).map(vpcOption);
  const azOptions: SelectProps.Option[] = [{ value: '', label: 'No preference' }, ...(zones.data ?? []).map((z) => ({ value: z.ZoneName, label: z.ZoneName, description: z.ZoneId }))];
  const vpc = vpcs.data?.find((v) => v.VpcId === vpcId);
  const ok = isCidr4(cidr);
  return (
    <FormModal title="Create subnet" submitLabel="Create subnet" disabled={!vpcId || !ok} onClose={onClose}
      onSubmit={async () => {
        await ec2.write('CreateSubnet', { VpcId: vpcId, CidrBlock: cidr, AvailabilityZone: az || undefined, TagSpecifications: tagSpec('subnet', name) }, `Created subnet ${name || cidr}`);
        onDone();
      }}>
      <FormField label="VPC ID"><Select selectedOption={pick(vpcOptions, vpcId)} options={vpcOptions} onChange={(e) => setVpcId(e.detail.selectedOption.value ?? '')} statusType={vpcs.loading ? 'loading' : 'finished'} /></FormField>
      <FormField label="Subnet name - optional"><Input value={name} onChange={(e) => setName(e.detail.value)} placeholder="my-subnet-01" /></FormField>
      <FormField label="Availability Zone"><Select selectedOption={pick(azOptions, az)} options={azOptions} onChange={(e) => setAz(e.detail.selectedOption.value ?? '')} statusType={zones.loading ? 'loading' : 'finished'} /></FormField>
      <FormField label="IPv4 subnet CIDR block" description={vpc?.CidrBlock ? `Must be within the VPC CIDR ${vpc.CidrBlock}.` : undefined} errorText={cidr && !ok ? 'Enter a CIDR block, like 10.0.1.0/24.' : undefined}>
        <Input value={cidr} onChange={(e) => setCidr(e.detail.value.trim())} placeholder="10.0.1.0/24" ariaRequired />
      </FormField>
    </FormModal>
  );
}

function SubnetSettingsModal({ ec2, subnet, onClose, onDone }: { ec2: Ec2; subnet: Subnet; onClose(): void; onDone(): void }) {
  const [map, setMap] = useState(Boolean(subnet.MapPublicIpOnLaunch));
  return (
    <FormModal title="Edit subnet settings" submitLabel="Save" disabled={map === Boolean(subnet.MapPublicIpOnLaunch)} onClose={onClose} description={<>Settings for <b>{subnet.SubnetId}</b>.</>}
      onSubmit={async () => { await ec2.write('ModifySubnetAttribute', { SubnetId: subnet.SubnetId, MapPublicIpOnLaunch: { Value: map } }, `Saved settings for ${subnet.SubnetId}`); onDone(); }}>
      <Checkbox checked={map} onChange={(e) => setMap(e.detail.checked)} description="Give instances launched in this subnet a public IPv4 address.">Enable auto-assign public IPv4 address</Checkbox>
    </FormModal>
  );
}

// ============================================================ Key pairs

function CreateKeyPairModal({ ec2, onClose, onCreated }: { ec2: Ec2; onClose(): void; onCreated?(name: string): void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState('rsa');
  const [format, setFormat] = useState('pem');
  const [created, setCreated] = useState<{ name: string; material: string }>();
  const ok = /^[\x20-\x7e]{1,255}$/.test(name);
  if (created) return <PrivateKeyModal name={created.name} material={created.material} format={format} onClose={onClose} />;
  return (
    <FormModal title="Create key pair" submitLabel="Create key pair" disabled={!ok} onClose={onClose}
      description="A key pair, consisting of a private key and a public key, is a set of security credentials that you use to prove your identity when connecting to an instance."
      onSubmit={async () => {
        const r = await ec2.write<{ KeyMaterial?: string; KeyName: string }>('CreateKeyPair', { KeyName: name, KeyType: type, KeyFormat: format }, `Created key pair ${name}`);
        onCreated?.(r.KeyName);
        setCreated({ name: r.KeyName, material: r.KeyMaterial ?? '' });
        // Keep the modal open to show the private key: FormModal closes on resolve, so we throw a sentinel it ignores.
        throw new KeepOpen();
      }}>
      <FormField label="Name" constraintText="Up to 255 ASCII characters. Can't include leading or trailing spaces." errorText={name && !ok ? 'Enter a valid name.' : undefined}>
        <Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus ariaRequired placeholder="Enter key pair name" />
      </FormField>
      <FormField label="Key pair type">
        <RadioGroup value={type} onChange={(e) => setType(e.detail.value)} items={[{ value: 'rsa', label: 'RSA', description: 'RSA encrypted private and public key pair' }, { value: 'ed25519', label: 'ED25519', description: 'ED25519 encrypted private and public key pair' }]} />
      </FormField>
      <FormField label="Private key file format">
        <RadioGroup value={format} onChange={(e) => setFormat(e.detail.value)} items={[{ value: 'pem', label: '.pem', description: 'For use with OpenSSH' }, { value: 'ppk', label: '.ppk', description: 'For use with PuTTY' }]} />
      </FormField>
    </FormModal>
  );
}

/** Thrown from a FormModal submit to keep it open without showing an error. */
class KeepOpen extends Error {
  constructor() { super(''); }
}

function PrivateKeyModal({ name, material, format, onClose }: { name: string; material: string; format: string; onClose(): void }) {
  const download = () => downloadText(`${name}.${format}`, material, 'application/x-pem-file');
  return (
    <Modal visible size="large" onDismiss={onClose} header={`Key pair ${name} created`}
      footer={<Box float="right"><SpaceBetween direction="horizontal" size="xs"><Button onClick={download} iconName="download">Download {format === 'ppk' ? '.ppk' : '.pem'} file</Button><Button variant="primary" onClick={onClose}>Done</Button></SpaceBetween></Box>}>
      <SpaceBetween size="m">
        <Alert type="warning" header="Save the private key now">This is the only time you can see or download it. Store it in a secure place.</Alert>
        <Code content={material} label="Private key" />
      </SpaceBetween>
    </Modal>
  );
}

function ImportKeyPairModal({ ec2, onClose, onDone }: { ec2: Ec2; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const ok = /^[\x20-\x7e]{1,255}$/.test(name) && /^(ssh-rsa|ssh-ed25519|ecdsa-sha2-\S+) \S+/.test(key.trim());
  return (
    <FormModal size="large" title="Import key pair" submitLabel="Import key pair" disabled={!ok} onClose={onClose}
      onSubmit={async () => { await ec2.write('ImportKeyPair', { KeyName: name, PublicKeyMaterial: toBase64(key.trim()) }, `Imported key pair ${name}`); onDone(); }}>
      <FormField label="Name"><Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus ariaRequired /></FormField>
      <FormField label="Public key contents" description="Paste an OpenSSH public key, like the contents of ~/.ssh/id_ed25519.pub." stretch>
        <Textarea value={key} onChange={(e) => setKey(e.detail.value)} rows={5} spellcheck={false} placeholder="ssh-ed25519 AAAA... user@host" />
      </FormField>
    </FormModal>
  );
}

function KeyPairsPage({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const list = useAsync(() => ec2.api.keyPairs(), [ec2.api]);
  const [selected, setSelected] = useState<KeyPair[]>([]);
  const [modal, setModal] = useState<'create' | 'import'>();
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, list.reload);
  const one = selected.length === 1 ? selected[0] : undefined;
  return (
    <ListPage model={model} crumb={{ text: 'Key pairs', to: 'key-pairs' }} readOnly={ec2.readOnly}>
      {confirmNode}
      {tagsNode}
      {modal === 'create' && <CreateKeyPairModal ec2={ec2} onClose={() => setModal(undefined)} onCreated={list.reload} />}
      {modal === 'import' && <ImportKeyPairModal ec2={ec2} onClose={() => setModal(undefined)} onDone={list.reload} />}
      <Ec2Table<KeyPair>
        prefsKey="key-pairs" title="Key pairs" items={list.data} loading={list.loading} error={list.error} onRefresh={list.reload}
        trackBy="KeyName" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find key pairs"
        emptyTitle="No key pairs" emptyAction={<Button {...gate(ec2.readOnly)} onClick={() => setModal('create')}>Create key pair</Button>}
        actions={<>
          <Actions items={[
            { id: 'import', text: 'Import key pair', ...gate(ec2.readOnly, !supported(model, 'ImportKeyPair') && NOT_SUPPORTED) },
            { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly, !one?.KeyPairId && 'Select one key pair.') },
            { id: 'delete', text: 'Delete', ...gate(ec2.readOnly, !selected.length && 'Select a key pair.') },
          ]} onItemClick={(a) => {
            if (a === 'import') setModal('import');
            else if (a === 'tags' && one?.KeyPairId) editTags(one.KeyPairId, one.Tags);
            else if (a === 'delete') {
              const names = selected.map((k) => k.KeyName);
              confirm({
                title: names.length === 1 ? `Delete key pair ${names[0]}?` : `Delete ${names.length} key pairs?`,
                body: <SpaceBetween size="s"><Box>Instances launched with {names.length === 1 ? 'this key pair keep it' : 'these key pairs keep them'}, but you can't launch new instances with {names.length === 1 ? 'it' : 'them'}.</Box><Box variant="code">{names.join(', ')}</Box></SpaceBetween>,
                onConfirm: async () => {
                  for (const k of names) await ec2.write('DeleteKeyPair', { KeyName: k }, `Deleted key pair ${k}`);
                  setSelected([]);
                  list.reload();
                },
              });
            }
          }} />
          <Button variant="primary" {...gate(ec2.readOnly)} onClick={() => setModal('create')}>Create key pair</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', cell: (k) => k.KeyName, sortingField: 'KeyName' },
          { id: 'type', header: 'Type', cell: (k) => k.KeyType ?? '–' },
          { id: 'created', header: 'Created', cell: (k) => formatDateTime(k.CreateTime), sortingField: 'CreateTime' },
          { id: 'fingerprint', header: 'Fingerprint', cell: (k) => <span className="es-mono">{k.KeyFingerprint ?? '–'}</span> },
          { id: 'id', header: 'ID', cell: (k) => k.KeyPairId ?? '–' },
        ]}
      />
    </ListPage>
  );
}

// ============================================================ Volumes

function VolumesPage({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const [params] = useSearchParams();
  const list = useAsync(() => ec2.api.volumes(), [ec2.api]);
  const [selected, setSelected] = useState<Volume[]>([]);
  const [modal, setModal] = useState<'create' | 'attach'>();
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, list.reload);
  usePoll(list.data?.some((v) => ['creating', 'deleting'].includes(v.State ?? '') || v.Attachments?.some((a) => a.State === 'attaching' || a.State === 'detaching')), list.reload, list.data);
  const current = useMemo(() => selected.map((s) => list.data?.find((v) => v.VolumeId === s.VolumeId) ?? s), [selected, list.data]);
  const one = current.length === 1 ? current[0] : undefined;
  return (
    <ListPage model={model} crumb={{ text: 'Volumes', to: 'volumes' }} readOnly={ec2.readOnly}>
      {confirmNode}
      {tagsNode}
      {modal === 'create' && <CreateVolumeModal ec2={ec2} onClose={() => setModal(undefined)} onDone={list.reload} />}
      {modal === 'attach' && one && <AttachVolumeModal ec2={ec2} volume={one} onClose={() => setModal(undefined)} onDone={list.reload} />}
      <Ec2Table<Volume>
        prefsKey="volumes" title="Volumes" items={list.data} loading={list.loading} error={list.error} onRefresh={list.reload}
        trackBy="VolumeId" selectionType="single" selectedItems={current} onSelectionChange={setSelected} filterPlaceholder="Find volumes" defaultFilter={params.get('filter') ?? undefined}
        getText={(v) => [nameOf(v), v.VolumeId, v.VolumeType, v.State, v.AvailabilityZone, v.SnapshotId, ...(v.Attachments ?? []).map((a) => a.InstanceId)].filter(Boolean).join(' ')}
        emptyTitle="No volumes" emptyAction={<Button {...gate(ec2.readOnly)} onClick={() => setModal('create')}>Create volume</Button>}
        actions={<>
          <Actions items={[
            { id: 'attach', text: 'Attach volume', ...gate(ec2.readOnly, !one ? 'Select a volume.' : one.State !== 'available' && 'Only available volumes can be attached.') },
            { id: 'detach', text: 'Detach volume', ...gate(ec2.readOnly, !one ? 'Select a volume.' : !one.Attachments?.length && 'The volume isn\'t attached.') },
            { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly, !one && 'Select a volume.') },
            { id: 'delete', text: 'Delete volume', ...gate(ec2.readOnly, !one ? 'Select a volume.' : one.State === 'in-use' && 'Detach the volume first.') },
          ]} onItemClick={(a) => {
            if (!one) return;
            if (a === 'attach') setModal('attach');
            else if (a === 'tags') editTags(one.VolumeId, one.Tags);
            else if (a === 'detach') {
              const att = one.Attachments?.[0];
              confirm({
                title: `Detach volume ${one.VolumeId}?`,
                body: <>Detach <b>{one.VolumeId}</b> from <b>{att?.InstanceId}</b> ({att?.Device})? Unmount it in the operating system first to avoid data loss.</>,
                confirmLabel: 'Detach',
                onConfirm: async () => { await ec2.write('DetachVolume', { VolumeId: one.VolumeId }, `Detaching ${one.VolumeId}`); list.reload(); },
              });
            } else confirm({
              title: `Delete volume ${nameOf(one) ?? one.VolumeId}?`,
              body: <>Delete <b>{one.VolumeId}</b> ({one.Size} GiB)? Its data is lost.</>,
              onConfirm: async () => { await ec2.write('DeleteVolume', { VolumeId: one.VolumeId }, `Deleted volume ${one.VolumeId}`); setSelected([]); list.reload(); },
            });
          }} />
          <Button variant="primary" {...gate(ec2.readOnly)} onClick={() => setModal('create')}>Create volume</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', cell: (v) => nameOf(v) ?? '–' },
          { id: 'id', header: 'Volume ID', cell: (v) => v.VolumeId, sortingField: 'VolumeId' },
          { id: 'type', header: 'Type', cell: (v) => v.VolumeType ?? '–', sortingField: 'VolumeType' },
          { id: 'size', header: 'Size', cell: (v) => (v.Size !== undefined ? `${v.Size} GiB` : '–'), sortingField: 'Size' },
          { id: 'iops', header: 'IOPS', cell: (v) => String(v.Iops ?? '–') },
          { id: 'throughput', header: 'Throughput', cell: (v) => (v.Throughput ? `${v.Throughput} MiB/s` : '–') },
          { id: 'snapshot', header: 'Snapshot ID', cell: (v) => v.SnapshotId || '–' },
          { id: 'created', header: 'Created', cell: (v) => formatDateTime(v.CreateTime), sortingField: 'CreateTime' },
          { id: 'az', header: 'Availability Zone', cell: (v) => v.AvailabilityZone ?? '–' },
          { id: 'state', header: 'Volume state', cell: (v) => <State value={v.State} /> },
          { id: 'attached', header: 'Attached resources', cell: (v) => (v.Attachments?.length ? <SpaceBetween size="xxxs">{v.Attachments.map((a) => <span key={a.InstanceId}><IdLink to="instances" id={a.InstanceId} />: {a.Device} ({a.State})</span>)}</SpaceBetween> : '–') },
          { id: 'encrypted', header: 'Encryption', cell: (v) => (v.Encrypted ? 'Encrypted' : 'Not encrypted'), hidden: true },
        ]}
      />
    </ListPage>
  );
}

function CreateVolumeModal({ ec2, onClose, onDone }: { ec2: Ec2; onClose(): void; onDone(): void }) {
  const zones = useAsync(() => ec2.api.zones(), [ec2.api]);
  const [type, setType] = useState('gp3');
  const [size, setSize] = useState('100');
  const [iops, setIops] = useState('3000');
  const [throughput, setThroughput] = useState('125');
  const [az, setAz] = useState('');
  const [snapshot, setSnapshot] = useState('');
  const [name, setName] = useState('');
  useEffect(() => { if (!az && zones.data?.[0]) setAz(zones.data[0].ZoneName); }, [zones.data, az]);
  const azOptions = (zones.data ?? []).map((z) => ({ value: z.ZoneName, label: z.ZoneName, description: z.ZoneId }));
  const hasIops = ['gp3', 'io1', 'io2'].includes(type);
  const sizeOk = /^\d+$/.test(size) && Number(size) >= 1 && Number(size) <= 65536;
  const iopsOk = !hasIops || /^\d+$/.test(iops);
  const tpOk = type !== 'gp3' || /^\d+$/.test(throughput);
  return (
    <FormModal title="Create volume" submitLabel="Create volume" disabled={!sizeOk || !iopsOk || !tpOk || !az} onClose={onClose}
      onSubmit={async () => {
        const r = await ec2.write<{ VolumeId: string }>('CreateVolume', {
          VolumeType: type, Size: Number(size), AvailabilityZone: az, SnapshotId: snapshot.trim() || undefined,
          Iops: hasIops ? Number(iops) : undefined, Throughput: type === 'gp3' ? Number(throughput) : undefined, TagSpecifications: tagSpec('volume', name),
        });
        ec2.flash(`Created volume ${r.VolumeId}`);
        onDone();
      }}>
      <FormField label="Volume type"><Select selectedOption={pick(VOLUME_TYPES, type)} options={VOLUME_TYPES} onChange={(e) => setType(e.detail.selectedOption.value ?? 'gp3')} /></FormField>
      <ColumnLayout columns={hasIops ? (type === 'gp3' ? 3 : 2) : 1}>
        <FormField label="Size (GiB)" errorText={!sizeOk ? 'Enter 1-65536.' : undefined}><Input type="number" value={size} onChange={(e) => setSize(e.detail.value)} /></FormField>
        {hasIops && <FormField label="IOPS" errorText={!iopsOk ? 'Enter a number.' : undefined}><Input type="number" value={iops} onChange={(e) => setIops(e.detail.value)} /></FormField>}
        {type === 'gp3' && <FormField label="Throughput (MiB/s)" errorText={!tpOk ? 'Enter a number.' : undefined}><Input type="number" value={throughput} onChange={(e) => setThroughput(e.detail.value)} /></FormField>}
      </ColumnLayout>
      <FormField label="Availability Zone"><Select selectedOption={pick(azOptions, az)} options={azOptions} onChange={(e) => setAz(e.detail.selectedOption.value ?? '')} statusType={zones.loading ? 'loading' : 'finished'} /></FormField>
      <FormField label="Snapshot ID - optional"><Input value={snapshot} onChange={(e) => setSnapshot(e.detail.value)} placeholder="snap-0123456789abcdef0" /></FormField>
      <FormField label="Name tag - optional"><Input value={name} onChange={(e) => setName(e.detail.value)} /></FormField>
    </FormModal>
  );
}

function AttachVolumeModal({ ec2, volume, onClose, onDone }: { ec2: Ec2; volume: Volume; onClose(): void; onDone(): void }) {
  const instances = useAsync(() => ec2.api.instances({ Filters: [{ Name: 'availability-zone', Values: [volume.AvailabilityZone ?? ''] }] }), [ec2.api, volume.AvailabilityZone]);
  const [instanceId, setInstanceId] = useState('');
  const [device, setDevice] = useState('/dev/sdf');
  const options = (instances.data ?? []).filter((i) => i.State.Name === 'running' || i.State.Name === 'stopped').map(instanceOption);
  return (
    <FormModal title="Attach volume" submitLabel="Attach volume" disabled={!instanceId || !/^\/dev\/[a-z0-9]+$|^xvd[a-z]+$/.test(device)} onClose={onClose}
      description={<>Attach <b>{volume.VolumeId}</b> to an instance in {volume.AvailabilityZone}.</>}
      onSubmit={async () => { await ec2.write('AttachVolume', { VolumeId: volume.VolumeId, InstanceId: instanceId, Device: device }, `Attaching ${volume.VolumeId} to ${instanceId}`); onDone(); }}>
      <FormField label="Instance" description="Only running and stopped instances in the same Availability Zone are shown.">
        <Select selectedOption={pick(options, instanceId)} options={options} onChange={(e) => setInstanceId(e.detail.selectedOption.value ?? '')} placeholder="Choose an instance" empty="No instances in this Availability Zone" filteringType="auto" statusType={instances.loading ? 'loading' : 'finished'} />
      </FormField>
      <FormField label="Device name" constraintText="Recommended for data volumes: /dev/sd[f-p]."><Input value={device} onChange={(e) => setDevice(e.detail.value.trim())} /></FormField>
    </FormModal>
  );
}

// ============================================================ AMIs

function AmisPage({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const go = useGo();
  const [owner, setOwner] = useState<'self' | 'public'>('self');
  const list = useAsync(() => (owner === 'self' ? ec2.api.images({ Owners: ['self'] }) : ec2.api.images().then((all) => all.filter((i) => i.Public))), [ec2.api, owner]);
  const [selected, setSelected] = useState<Image[]>([]);
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, list.reload);
  usePoll(list.data?.some((i) => i.State === 'pending'), list.reload, list.data);
  const one = selected.length === 1 ? selected[0] : undefined;
  const ownerOptions = [{ value: 'self', label: 'Owned by me' }, { value: 'public', label: 'Public images' }];
  const mine = owner === 'self';
  return (
    <ListPage model={model} crumb={{ text: 'AMIs', to: 'amis' }} readOnly={ec2.readOnly}>
      {confirmNode}
      {tagsNode}
      <Ec2Table<Image>
        prefsKey="amis" title="Amazon Machine Images (AMIs)" items={list.data} loading={list.loading} error={list.error} onRefresh={list.reload}
        trackBy="ImageId" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find AMI by attribute or tag"
        getText={(i) => [nameOf(i), i.ImageId, i.Name, i.Description, i.Architecture, i.PlatformDetails, i.State].filter(Boolean).join(' ')}
        filterExtra={<Select selectedOption={pick(ownerOptions, owner)} options={ownerOptions} onChange={(e) => { setOwner(e.detail.selectedOption.value as 'self' | 'public'); setSelected([]); }} ariaLabel="Owner" />}
        emptyTitle={mine ? 'No AMIs owned by you' : 'No public AMIs'} emptyBody={mine ? 'Create one from an instance with Actions, Create image.' : undefined}
        emptyAction={mine ? <Button onClick={() => go('instances')}>View instances</Button> : undefined}
        actions={<>
          <Actions items={[
            { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly, !one ? 'Select an AMI.' : !mine && 'You can only tag AMIs you own.') },
            { id: 'deregister', text: 'Deregister AMI', ...gate(ec2.readOnly, !supported(model, 'DeregisterImage') ? NOT_SUPPORTED : !one ? 'Select an AMI.' : !mine && 'You can only deregister AMIs you own.') },
          ]} onItemClick={(a) => {
            if (!one) return;
            if (a === 'tags') editTags(one.ImageId, one.Tags);
            else confirm({
              title: `Deregister AMI ${one.Name ?? one.ImageId}?`,
              body: <>You can't launch new instances from <b>{one.ImageId}</b> after it's deregistered. Running instances and its snapshots aren't affected.</>,
              confirmLabel: 'Deregister AMI',
              onConfirm: async () => { await ec2.write('DeregisterImage', { ImageId: one.ImageId }, `Deregistered ${one.ImageId}`); setSelected([]); list.reload(); },
            });
          }} />
          <Button variant="primary" {...gate(ec2.readOnly, !one ? 'Select an AMI.' : one.State !== 'available' && 'The AMI isn\'t available yet.')} onClick={() => one && go(`instances/launch?ami=${encodeURIComponent(one.ImageId)}`)}>Launch instance from AMI</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', cell: (i) => nameOf(i) ?? '–' },
          { id: 'id', header: 'AMI ID', cell: (i) => i.ImageId, sortingField: 'ImageId' },
          { id: 'amiName', header: 'AMI name', cell: (i) => i.Name ?? '–', sortingField: 'Name' },
          { id: 'source', header: 'Source', cell: (i) => i.ImageLocation ?? '–', hidden: true },
          { id: 'owner', header: 'Owner', cell: (i) => i.ImageOwnerAlias ?? i.OwnerId ?? '–' },
          { id: 'visibility', header: 'Visibility', cell: (i) => (i.Public ? 'Public' : 'Private') },
          { id: 'status', header: 'Status', cell: (i) => <State value={i.State} /> },
          { id: 'created', header: 'Creation date', cell: (i) => formatDateTime(i.CreationDate), sortingField: 'CreationDate' },
          { id: 'arch', header: 'Architecture', cell: (i) => i.Architecture ?? '–' },
          { id: 'platform', header: 'Platform', cell: (i) => i.PlatformDetails ?? '–' },
          { id: 'root', header: 'Root device type', cell: (i) => i.RootDeviceType ?? '–' },
          { id: 'virt', header: 'Virtualization', cell: (i) => i.VirtualizationType ?? '–', hidden: true },
        ]}
      />
    </ListPage>
  );
}

// ============================================================ Elastic IPs

function ElasticIpsPage({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const list = useAsync(() => ec2.api.addresses(), [ec2.api]);
  const [selected, setSelected] = useState<Address[]>([]);
  const [modal, setModal] = useState<'allocate' | 'associate'>();
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, list.reload);
  const one = selected.length === 1 ? selected[0] : undefined;
  return (
    <ListPage model={model} crumb={{ text: 'Elastic IP addresses', to: 'elastic-ips' }} readOnly={ec2.readOnly}>
      {confirmNode}
      {tagsNode}
      {modal === 'allocate' && <AllocateAddressModal ec2={ec2} region={instance.region} onClose={() => setModal(undefined)} onDone={list.reload} />}
      {modal === 'associate' && one && <AssociateAddressModal ec2={ec2} address={one} onClose={() => setModal(undefined)} onDone={list.reload} />}
      <Ec2Table<Address>
        prefsKey="elastic-ips" title="Elastic IP addresses" items={list.data} loading={list.loading} error={list.error} onRefresh={list.reload}
        trackBy="AllocationId" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find Elastic IP addresses"
        emptyTitle="No Elastic IP addresses" emptyBody="Allocate a static public IPv4 address and associate it with an instance."
        emptyAction={<Button {...gate(ec2.readOnly)} onClick={() => setModal('allocate')}>Allocate Elastic IP address</Button>}
        actions={<>
          <Actions items={[
            { id: 'associate', text: 'Associate Elastic IP address', ...gate(ec2.readOnly, !one && 'Select an Elastic IP address.') },
            { id: 'disassociate', text: 'Disassociate Elastic IP address', ...gate(ec2.readOnly, !one ? 'Select an Elastic IP address.' : !one.AssociationId && 'The address isn\'t associated.') },
            { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly, !one && 'Select an Elastic IP address.') },
            { id: 'release', text: 'Release Elastic IP addresses', ...gate(ec2.readOnly, !one ? 'Select an Elastic IP address.' : one.AssociationId && 'Disassociate the address first.') },
          ]} onItemClick={(a) => {
            if (!one?.AllocationId) return;
            if (a === 'associate') setModal('associate');
            else if (a === 'tags') editTags(one.AllocationId, one.Tags);
            else if (a === 'disassociate') confirm({
              title: `Disassociate ${one.PublicIp}?`,
              body: <>Disassociate <b>{one.PublicIp}</b> from <b>{one.InstanceId ?? one.NetworkInterfaceId}</b>? The address stays allocated to your account.</>,
              confirmLabel: 'Disassociate',
              onConfirm: async () => { await ec2.write('DisassociateAddress', { AssociationId: one.AssociationId }, `Disassociated ${one.PublicIp}`); list.reload(); },
            });
            else confirm({
              title: `Release ${one.PublicIp}?`,
              body: <>Release <b>{one.PublicIp}</b> ({one.AllocationId})? You might not get the same address back.</>,
              confirmLabel: 'Release',
              onConfirm: async () => { await ec2.write('ReleaseAddress', { AllocationId: one.AllocationId }, `Released ${one.PublicIp}`); setSelected([]); list.reload(); },
            });
          }} />
          <Button variant="primary" {...gate(ec2.readOnly)} onClick={() => setModal('allocate')}>Allocate Elastic IP address</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', cell: (a) => nameOf(a) ?? '–' },
          { id: 'ip', header: 'Allocated IPv4 address', cell: (a) => a.PublicIp ?? '–', sortingField: 'PublicIp' },
          { id: 'type', header: 'Type', cell: () => 'Public IP' },
          { id: 'alloc', header: 'Allocation ID', cell: (a) => a.AllocationId ?? '–' },
          { id: 'instance', header: 'Associated instance ID', cell: (a) => <IdLink to="instances" id={a.InstanceId} /> },
          { id: 'private', header: 'Private IP address', cell: (a) => a.PrivateIpAddress ?? '–' },
          { id: 'assoc', header: 'Association ID', cell: (a) => a.AssociationId ?? '–' },
          { id: 'eni', header: 'Network interface ID', cell: (a) => a.NetworkInterfaceId ?? '–', hidden: true },
          { id: 'border', header: 'Network border group', cell: (a) => a.NetworkBorderGroup ?? '–' },
          { id: 'pool', header: 'Public IPv4 pool', cell: (a) => a.PublicIpv4Pool ?? '–', hidden: true },
        ]}
      />
    </ListPage>
  );
}

function AllocateAddressModal({ ec2, region, onClose, onDone }: { ec2: Ec2; region: string; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  return (
    <FormModal title="Allocate Elastic IP address" submitLabel="Allocate" onClose={onClose}
      description="Allocate a static public IPv4 address from Amazon's pool."
      onSubmit={async () => {
        const r = await ec2.write<{ PublicIp?: string }>('AllocateAddress', { Domain: 'vpc', TagSpecifications: tagSpec('elastic-ip', name) });
        ec2.flash(`Allocated ${r.PublicIp ?? 'Elastic IP address'}`);
        onDone();
      }}>
      <FormField label="Network border group"><Box padding={{ top: 'xs' }}>{region}</Box></FormField>
      <FormField label="Public IPv4 address pool"><Box padding={{ top: 'xs' }}>Amazon's pool of IPv4 addresses</Box></FormField>
      <FormField label="Name tag - optional"><Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus /></FormField>
    </FormModal>
  );
}

function AssociateAddressModal({ ec2, address, onClose, onDone }: { ec2: Ec2; address: Address; onClose(): void; onDone(): void }) {
  const instances = useAsync(() => ec2.api.instances(), [ec2.api]);
  const [instanceId, setInstanceId] = useState('');
  const [reassoc, setReassoc] = useState(false);
  const options = (instances.data ?? []).filter((i) => i.State.Name === 'running' || i.State.Name === 'stopped' || i.State.Name === 'pending').map(instanceOption);
  const inst = instances.data?.find((i) => i.InstanceId === instanceId);
  return (
    <FormModal title="Associate Elastic IP address" submitLabel="Associate" disabled={!instanceId} onClose={onClose}
      description={<>Choose the instance to associate with <b>{address.PublicIp}</b>.</>}
      onSubmit={async () => {
        await ec2.write('AssociateAddress', { AllocationId: address.AllocationId, InstanceId: instanceId, AllowReassociation: reassoc }, `Associated ${address.PublicIp} with ${instanceId}`);
        onDone();
      }}>
      {address.AssociationId && <Alert type="warning">This address is associated with {address.InstanceId ?? address.NetworkInterfaceId}. Allow reassociation to move it.</Alert>}
      <FormField label="Instance">
        <Select selectedOption={pick(options, instanceId)} options={options} onChange={(e) => setInstanceId(e.detail.selectedOption.value ?? '')} placeholder="Choose an instance" filteringType="auto" empty="No running or stopped instances" statusType={instances.loading ? 'loading' : 'finished'} />
      </FormField>
      {inst && <FormField label="Private IP address"><Box padding={{ top: 'xs' }}>{inst.PrivateIpAddress ?? '–'}</Box></FormField>}
      <Checkbox checked={reassoc} onChange={(e) => setReassoc(e.detail.checked)} description="Move the address even if it's already associated with another resource.">Allow this Elastic IP address to be reassociated</Checkbox>
    </FormModal>
  );
}

// ============================================================ Internet gateways

function InternetGatewaysPage({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const list = useAsync(() => ec2.api.igws(), [ec2.api]);
  const [selected, setSelected] = useState<InternetGateway[]>([]);
  const [modal, setModal] = useState<'create' | 'attach'>();
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, list.reload);
  const one = selected.length === 1 ? selected[0] : undefined;
  const attachedVpc = one?.Attachments?.[0]?.VpcId;
  return (
    <ListPage model={model} crumb={{ text: 'Internet gateways', to: 'internet-gateways' }} readOnly={ec2.readOnly}>
      {confirmNode}
      {tagsNode}
      {modal === 'create' && <CreateIgwModal ec2={ec2} onClose={() => setModal(undefined)} onDone={list.reload} />}
      {modal === 'attach' && one && <AttachIgwModal ec2={ec2} igw={one} onClose={() => setModal(undefined)} onDone={list.reload} />}
      <Ec2Table<InternetGateway>
        prefsKey="igws" title="Internet gateways" items={list.data} loading={list.loading} error={list.error} onRefresh={list.reload}
        trackBy="InternetGatewayId" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find internet gateways"
        emptyTitle="No internet gateways" emptyAction={<Button {...gate(ec2.readOnly)} onClick={() => setModal('create')}>Create internet gateway</Button>}
        actions={<>
          <Actions items={[
            { id: 'attach', text: 'Attach to VPC', ...gate(ec2.readOnly, !one ? 'Select an internet gateway.' : attachedVpc && 'The gateway is already attached.') },
            { id: 'detach', text: 'Detach from VPC', ...gate(ec2.readOnly, !one ? 'Select an internet gateway.' : !attachedVpc && 'The gateway isn\'t attached.') },
            { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly, !one && 'Select an internet gateway.') },
            { id: 'delete', text: 'Delete internet gateway', ...gate(ec2.readOnly, !one ? 'Select an internet gateway.' : attachedVpc && 'Detach it from its VPC first.') },
          ]} onItemClick={(a) => {
            if (!one) return;
            if (a === 'attach') setModal('attach');
            else if (a === 'tags') editTags(one.InternetGatewayId, one.Tags);
            else if (a === 'detach') confirm({
              title: `Detach ${one.InternetGatewayId}?`,
              body: <>Detach <b>{one.InternetGatewayId}</b> from <b>{attachedVpc}</b>? Resources in its public subnets lose internet access.</>,
              confirmLabel: 'Detach internet gateway',
              onConfirm: async () => { await ec2.write('DetachInternetGateway', { InternetGatewayId: one.InternetGatewayId, VpcId: attachedVpc }, `Detached ${one.InternetGatewayId}`); list.reload(); },
            });
            else confirm({
              title: `Delete internet gateway ${nameOf(one) ?? one.InternetGatewayId}?`,
              body: <>Delete <b>{one.InternetGatewayId}</b>?</>,
              onConfirm: async () => { await ec2.write('DeleteInternetGateway', { InternetGatewayId: one.InternetGatewayId }, `Deleted ${one.InternetGatewayId}`); setSelected([]); list.reload(); },
            });
          }} />
          <Button variant="primary" {...gate(ec2.readOnly)} onClick={() => setModal('create')}>Create internet gateway</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', cell: (g) => nameOf(g) ?? '–' },
          { id: 'id', header: 'Internet gateway ID', cell: (g) => g.InternetGatewayId, sortingField: 'InternetGatewayId' },
          { id: 'state', header: 'State', cell: (g) => (g.Attachments?.length ? <StatusIndicator type="success">Attached</StatusIndicator> : <StatusIndicator type="stopped">Detached</StatusIndicator>) },
          { id: 'vpc', header: 'VPC ID', cell: (g) => <IdLink to="vpcs" id={g.Attachments?.[0]?.VpcId} /> },
          { id: 'owner', header: 'Owner', cell: (g) => g.OwnerId ?? '–' },
        ]}
      />
    </ListPage>
  );
}

function CreateIgwModal({ ec2, onClose, onDone }: { ec2: Ec2; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  return (
    <FormModal title="Create internet gateway" submitLabel="Create internet gateway" onClose={onClose}
      description="An internet gateway connects a VPC to the internet. Attach it to a VPC after you create it."
      onSubmit={async () => {
        const r = await ec2.write<{ InternetGateway: InternetGateway }>('CreateInternetGateway', { TagSpecifications: tagSpec('internet-gateway', name) });
        ec2.flash(`Created ${r.InternetGateway.InternetGatewayId}`);
        onDone();
      }}>
      <FormField label="Name tag - optional"><Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus placeholder="my-internet-gateway-01" /></FormField>
    </FormModal>
  );
}

function AttachIgwModal({ ec2, igw, onClose, onDone }: { ec2: Ec2; igw: InternetGateway; onClose(): void; onDone(): void }) {
  const data = useAsync(async () => {
    const [vpcs, igws] = await Promise.all([ec2.api.vpcs(), ec2.api.igws()]);
    const taken = new Set(igws.flatMap((g) => (g.Attachments ?? []).map((a) => a.VpcId)));
    return vpcs.filter((v) => !taken.has(v.VpcId));
  }, [ec2.api]);
  const [vpcId, setVpcId] = useState('');
  const options = (data.data ?? []).map(vpcOption);
  return (
    <FormModal title="Attach to VPC" submitLabel="Attach internet gateway" disabled={!vpcId} onClose={onClose} description={<>Attach <b>{igw.InternetGatewayId}</b> to a VPC.</>}
      onSubmit={async () => { await ec2.write('AttachInternetGateway', { InternetGatewayId: igw.InternetGatewayId, VpcId: vpcId }, `Attached ${igw.InternetGatewayId} to ${vpcId}`); onDone(); }}>
      <FormField label="Available VPCs" description="VPCs that already have an internet gateway aren't shown.">
        <Select selectedOption={pick(options, vpcId)} options={options} onChange={(e) => setVpcId(e.detail.selectedOption.value ?? '')} placeholder="Choose a VPC" empty="Every VPC already has an internet gateway" statusType={data.loading ? 'loading' : 'finished'} />
      </FormField>
    </FormModal>
  );
}

// ============================================================ Route tables

function RouteTablesPage({ instance, model }: PageProps) {
  const ec2 = useEc2(instance);
  const go = useGo();
  const list = useAsync(() => ec2.api.routeTables(), [ec2.api]);
  const [selected, setSelected] = useState<RouteTable[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, list.reload);
  const one = selected.length === 1 ? selected[0] : undefined;
  const isMain = (t: RouteTable) => Boolean(t.Associations?.some((a) => a.Main));
  const explicit = (t: RouteTable) => (t.Associations ?? []).filter((a) => a.SubnetId);
  return (
    <ListPage model={model} crumb={{ text: 'Route tables', to: 'route-tables' }} readOnly={ec2.readOnly}>
      {confirmNode}
      {tagsNode}
      {creating && <CreateRouteTableModal ec2={ec2} onClose={() => setCreating(false)} onCreated={(id) => go(`route-tables/${id}`)} />}
      <Ec2Table<RouteTable>
        prefsKey="route-tables" title="Route tables" items={list.data} loading={list.loading} error={list.error} onRefresh={list.reload}
        trackBy="RouteTableId" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find route tables"
        emptyTitle="No route tables" emptyAction={<Button {...gate(ec2.readOnly)} onClick={() => setCreating(true)}>Create route table</Button>}
        actions={<>
          <Actions items={[
            { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly, !one && 'Select a route table.') },
            { id: 'delete', text: 'Delete route table', ...gate(ec2.readOnly, !one ? 'Select a route table.' : isMain(one) ? 'The main route table can\'t be deleted.' : explicit(one).length > 0 && 'Disassociate its subnets first.') },
          ]} onItemClick={(a) => {
            if (!one) return;
            if (a === 'tags') editTags(one.RouteTableId, one.Tags);
            else confirm({
              title: `Delete route table ${nameOf(one) ?? one.RouteTableId}?`,
              body: <>Delete <b>{one.RouteTableId}</b> and its routes?</>,
              onConfirm: async () => { await ec2.write('DeleteRouteTable', { RouteTableId: one.RouteTableId }, `Deleted ${one.RouteTableId}`); setSelected([]); list.reload(); },
            });
          }} />
          <Button variant="primary" {...gate(ec2.readOnly)} onClick={() => setCreating(true)}>Create route table</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', cell: (t) => <NameCell item={t} isDefault={isMain(t)} /> },
          { id: 'id', header: 'Route table ID', cell: (t) => <IdLink to="route-tables" id={t.RouteTableId} />, sortingField: 'RouteTableId' },
          { id: 'explicit', header: 'Explicit subnet associations', cell: (t) => explicit(t).map((a) => a.SubnetId).join(', ') || '–' },
          { id: 'main', header: 'Main', cell: (t) => yesNo(isMain(t)) },
          { id: 'vpc', header: 'VPC', cell: (t) => <IdLink to="vpcs" id={t.VpcId} />, sortingField: 'VpcId' },
          { id: 'routes', header: 'Routes', cell: (t) => String(t.Routes?.length ?? 0) },
          { id: 'owner', header: 'Owner ID', cell: (t) => t.OwnerId ?? '–' },
        ]}
      />
    </ListPage>
  );
}

function CreateRouteTableModal({ ec2, onClose, onCreated }: { ec2: Ec2; onClose(): void; onCreated(id: string): void }) {
  const vpcs = useAsync(() => ec2.api.vpcs(), [ec2.api]);
  const [name, setName] = useState('');
  const [vpcId, setVpcId] = useState('');
  useEffect(() => { if (!vpcId && vpcs.data) setVpcId(vpcs.data.find((v) => !v.IsDefault)?.VpcId ?? vpcs.data[0]?.VpcId ?? ''); }, [vpcs.data, vpcId]);
  const options = (vpcs.data ?? []).map(vpcOption);
  return (
    <FormModal title="Create route table" submitLabel="Create route table" disabled={!vpcId} onClose={onClose}
      description="A route table specifies how packets are forwarded between the subnets in your VPC, the internet and other networks."
      onSubmit={async () => {
        const r = await ec2.write<{ RouteTable: RouteTable }>('CreateRouteTable', { VpcId: vpcId, TagSpecifications: tagSpec('route-table', name) }, `Created route table ${name || ''}`.trim());
        onCreated(r.RouteTable.RouteTableId);
      }}>
      <FormField label="Name - optional"><Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus /></FormField>
      <FormField label="VPC"><Select selectedOption={pick(options, vpcId)} options={options} onChange={(e) => setVpcId(e.detail.selectedOption.value ?? '')} statusType={vpcs.loading ? 'loading' : 'finished'} /></FormField>
    </FormModal>
  );
}

function RouteTableDetail({ instance, model, id }: PageProps & { id: string }) {
  const ec2 = useEc2(instance);
  const go = useGo();
  const data = useAsync(async () => {
    const [t] = await ec2.api.routeTables({ RouteTableIds: [id] });
    if (!t) throw new Error(`Route table ${id} doesn't exist.`);
    return t;
  }, [ec2.api, id]);
  const t = data.data;
  const [routeSel, setRouteSel] = useState<Array<{ key: string; route: ReturnType<typeof routeRow> }>>([]);
  const [modal, setModal] = useState<'route' | 'assoc'>();
  const [confirmNode, confirm] = useConfirm();
  const [tagsNode, editTags] = useTagEditor(ec2, data.reload);
  const isMain = Boolean(t?.Associations?.some((a) => a.Main));
  const routes = (t?.Routes ?? []).map((r) => ({ key: routeDestination(r), route: routeRow(r) }));
  const explicit = (t?.Associations ?? []).filter((a) => a.SubnetId);
  const sel = routeSel[0]?.route;
  return (
    <ContentLayout header={
      <SpaceBetween size="s">
        <Crumbs model={model} trail={[{ text: 'Route tables', to: 'route-tables' }, { text: id, to: `route-tables/${id}` }]} />
        <Header variant="h1"
          actions={t && (
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh route table" loading={data.loading} onClick={data.reload} />
              <Actions items={[
                { id: 'tags', text: 'Manage tags', ...gate(ec2.readOnly) },
                { id: 'delete', text: 'Delete route table', ...gate(ec2.readOnly, isMain ? 'The main route table can\'t be deleted.' : explicit.length > 0 && 'Disassociate its subnets first.') },
              ]} onItemClick={(a) => {
                if (a === 'tags') editTags(id, t.Tags);
                else confirm({
                  title: `Delete route table ${nameOf(t) ?? id}?`, body: <>Delete <b>{id}</b> and its routes?</>,
                  onConfirm: async () => { await ec2.write('DeleteRouteTable', { RouteTableId: id }, `Deleted ${id}`); go('route-tables'); },
                });
              }} />
            </SpaceBetween>
          )}>
          <SpaceBetween direction="horizontal" size="xs" alignItems="center"><span>{id}{t && nameOf(t) ? ` / ${nameOf(t)}` : ''}</span>{isMain && <Badge color="blue">Main</Badge>}</SpaceBetween>
        </Header>
      </SpaceBetween>
    }>
      <SpaceBetween size="l">
        {confirmNode}
        {tagsNode}
        {modal === 'route' && t && <AddRouteModal ec2={ec2} table={t} onClose={() => setModal(undefined)} onDone={data.reload} />}
        {modal === 'assoc' && t && <EditAssociationsModal ec2={ec2} table={t} onClose={() => setModal(undefined)} onDone={data.reload} />}
        <ReadOnlyAlert readOnly={ec2.readOnly} />
        {data.error ? <ErrorAlert error={data.error} onRetry={data.reload} /> : (
          <Container header={<Header variant="h2">Details</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'Route table ID', value: id },
              { label: 'Main', value: yesNo(isMain) },
              { label: 'Explicit subnet associations', value: explicit.map((a) => a.SubnetId).join(', ') || '–' },
              { label: 'VPC', value: <IdLink to="vpcs" id={t?.VpcId} /> },
              { label: 'Owner ID', value: t?.OwnerId ?? '–' },
            ]} />
          </Container>
        )}
        {t && (
          <Tabs tabs={[
            {
              id: 'routes', label: 'Routes', content: (
                <Table variant="container" items={routes} trackBy="key" selectionType="single" selectedItems={routeSel} onSelectionChange={(e) => setRouteSel(e.detail.selectedItems)}
                  ariaLabels={{ itemSelectionLabel: (_d, r) => `Select route ${r.key}`, allItemsSelectionLabel: () => 'Select all', selectionGroupLabel: 'Routes' }}
                  header={<Header variant="h2" counter={`(${routes.length})`} actions={<SpaceBetween direction="horizontal" size="xs">
                    <Button {...gate(ec2.readOnly, !sel ? 'Select a route.' : sel.target === 'local' && 'The local route can\'t be deleted.')} onClick={() => sel && confirm({
                      title: `Delete route ${sel.destination}?`, body: <>Delete the route to <b>{sel.destination}</b> through <b>{sel.target}</b>?</>,
                      onConfirm: async () => {
                        const key = sel.raw.DestinationIpv6CidrBlock ? { DestinationIpv6CidrBlock: sel.raw.DestinationIpv6CidrBlock } : sel.raw.DestinationPrefixListId ? { DestinationPrefixListId: sel.raw.DestinationPrefixListId } : { DestinationCidrBlock: sel.raw.DestinationCidrBlock };
                        await ec2.write('DeleteRoute', { RouteTableId: id, ...key }, `Deleted route ${sel.destination}`);
                        setRouteSel([]);
                        data.reload();
                      },
                    })}>Delete route</Button>
                    <Button {...gate(ec2.readOnly)} onClick={() => setModal('route')}>Add route</Button>
                  </SpaceBetween>}>Routes</Header>}
                  empty={<EmptyState title="No routes" />}
                  columnDefinitions={[
                    { id: 'dest', header: 'Destination', cell: (r) => r.route.destination },
                    { id: 'target', header: 'Target', cell: (r) => r.route.target },
                    { id: 'status', header: 'Status', cell: (r) => <State value={r.route.raw.State} /> },
                    { id: 'origin', header: 'Origin', cell: (r) => r.route.raw.Origin ?? '–' },
                    { id: 'propagated', header: 'Propagated', cell: (r) => yesNo(r.route.raw.Origin === 'EnableVgwRoutePropagation') },
                  ]} />
              ),
            },
            {
              id: 'assoc', label: 'Subnet associations', content: (
                <Table variant="container" items={explicit} trackBy="RouteTableAssociationId"
                  header={<Header variant="h2" counter={`(${explicit.length})`} description={isMain ? 'Subnets without an explicit association use this main route table.' : undefined}
                    actions={<Button {...gate(ec2.readOnly, !supported(model, 'AssociateRouteTable') && NOT_SUPPORTED)} onClick={() => setModal('assoc')}>Edit subnet associations</Button>}>Explicit subnet associations</Header>}
                  empty={<EmptyState title="No explicit subnet associations" />}
                  columnDefinitions={[
                    { id: 'subnet', header: 'Subnet ID', cell: (a) => a.SubnetId ?? '–' },
                    { id: 'assoc', header: 'Association ID', cell: (a) => a.RouteTableAssociationId ?? '–' },
                    { id: 'state', header: 'State', cell: (a) => <State value={a.AssociationState?.State} /> },
                  ]} />
              ),
            },
            { id: 'tags', label: 'Tags', content: <TagsTab ec2={ec2} resourceId={id} tags={t.Tags ?? []} onDone={data.reload} /> },
          ]} />
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

function routeRow(r: Route) {
  return { destination: routeDestination(r), target: routeTarget(r), raw: r };
}

function AddRouteModal({ ec2, table, onClose, onDone }: { ec2: Ec2; table: RouteTable; onClose(): void; onDone(): void }) {
  const targets = useAsync(async () => {
    const vpc = table.VpcId ?? '';
    const [igws, instances] = await Promise.all([ec2.api.igws({ Filters: [{ Name: 'attachment.vpc-id', Values: [vpc] }] }), ec2.api.instances(vpcFilter(vpc))]);
    return [
      ...igws.map((g) => ({ value: `igw:${g.InternetGatewayId}`, label: g.InternetGatewayId, description: 'Internet gateway' })),
      ...instances.filter((i) => i.State.Name !== 'terminated').map((i) => ({ value: `i:${i.InstanceId}`, label: i.InstanceId, description: `Instance${nameOf(i) ? ` · ${nameOf(i)}` : ''}` })),
    ];
  }, [ec2.api, table.VpcId]);
  const [dest, setDest] = useState('0.0.0.0/0');
  const [target, setTarget] = useState('');
  const options = targets.data ?? [];
  const ok = isCidr4(dest);
  return (
    <FormModal title="Add route" submitLabel="Add route" disabled={!ok || !target} onClose={onClose} description={<>Add a route to <b>{table.RouteTableId}</b>.</>}
      onSubmit={async () => {
        const [kind, value] = target.split(':');
        await ec2.write('CreateRoute', { RouteTableId: table.RouteTableId, DestinationCidrBlock: dest, ...(kind === 'igw' ? { GatewayId: value } : { InstanceId: value }) }, `Added route ${dest}`);
        onDone();
      }}>
      <FormField label="Destination" errorText={dest && !ok ? 'Enter an IPv4 CIDR block.' : undefined}><Input value={dest} onChange={(e) => setDest(e.detail.value.trim())} /></FormField>
      <FormField label="Target" description="Internet gateways attached to this VPC and instances in it.">
        <Select selectedOption={pick(options, target)} options={options} onChange={(e) => setTarget(e.detail.selectedOption.value ?? '')} placeholder="Choose a target" empty="No targets in this VPC" statusType={targets.loading ? 'loading' : 'finished'} />
      </FormField>
    </FormModal>
  );
}

function EditAssociationsModal({ ec2, table, onClose, onDone }: { ec2: Ec2; table: RouteTable; onClose(): void; onDone(): void }) {
  const data = useAsync(async () => {
    const f = vpcFilter(table.VpcId ?? '');
    const [subnets, rts] = await Promise.all([ec2.api.subnets(f), ec2.api.routeTables(f)]);
    return { subnets, rts };
  }, [ec2.api, table.VpcId]);
  const current = (table.Associations ?? []).filter((a) => a.SubnetId);
  const [chosen, setChosen] = useState<string[]>(() => current.map((a) => a.SubnetId!));
  const owner = (subnetId: string) => data.data?.rts.find((t) => t.RouteTableId !== table.RouteTableId && t.Associations?.some((a) => a.SubnetId === subnetId));
  const options = (data.data?.subnets ?? []).map((s) => {
    const other = owner(s.SubnetId);
    return { ...subnetOption(s), tags: other ? [`Associated with ${other.RouteTableId}`] : undefined };
  });
  return (
    <FormModal size="large" title="Edit subnet associations" submitLabel="Save associations" onClose={onClose}
      description={<>Choose the subnets that use <b>{table.RouteTableId}</b>. Subnets associated with another route table move to this one.</>}
      onSubmit={async () => {
        const before = new Set(current.map((a) => a.SubnetId));
        const after = new Set(chosen);
        for (const a of current) if (!after.has(a.SubnetId ?? '')) await ec2.write('DisassociateRouteTable', { AssociationId: a.RouteTableAssociationId });
        for (const s of chosen) {
          if (before.has(s)) continue;
          const other = owner(s)?.Associations?.find((a) => a.SubnetId === s);
          if (other?.RouteTableAssociationId) await ec2.write('ReplaceRouteTableAssociation', { AssociationId: other.RouteTableAssociationId, RouteTableId: table.RouteTableId });
          else await ec2.write('AssociateRouteTable', { RouteTableId: table.RouteTableId, SubnetId: s });
        }
        ec2.flash(`Saved subnet associations for ${table.RouteTableId}`);
        onDone();
      }}>
      <FormField label="Subnets" stretch>
        <Multiselect selectedOptions={options.filter((o) => chosen.includes(o.value ?? ''))} options={options} onChange={(e) => setChosen(e.detail.selectedOptions.map((o) => o.value ?? ''))}
          placeholder="Choose subnets" filteringType="auto" empty="No subnets in this VPC" statusType={data.loading ? 'loading' : 'finished'} />
      </FormField>
    </FormModal>
  );
}
