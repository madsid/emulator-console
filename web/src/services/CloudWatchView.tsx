import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Alert from '@cloudscape-design/components/alert';
import AttributeEditor from '@cloudscape-design/components/attribute-editor';
import Autosuggest from '@cloudscape-design/components/autosuggest';
import Box from '@cloudscape-design/components/box';
import BreadcrumbGroup from '@cloudscape-design/components/breadcrumb-group';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown, { type ButtonDropdownProps } from '@cloudscape-design/components/button-dropdown';
import Checkbox from '@cloudscape-design/components/checkbox';
import CollectionPreferences from '@cloudscape-design/components/collection-preferences';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import DateRangePicker, { type DateRangePickerProps } from '@cloudscape-design/components/date-range-picker';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Grid from '@cloudscape-design/components/grid';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import LineChart from '@cloudscape-design/components/line-chart';
import Link from '@cloudscape-design/components/link';
import Pagination from '@cloudscape-design/components/pagination';
import RadioGroup from '@cloudscape-design/components/radio-group';
import Select, { type SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import TextFilter from '@cloudscape-design/components/text-filter';
import Textarea from '@cloudscape-design/components/textarea';
import Tiles from '@cloudscape-design/components/tiles';
import TokenGroup from '@cloudscape-design/components/token-group';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, JsonField, READ_ONLY_HINT, ReadOnlyAlert, jsonIsObject } from './_shared';
import {
  ALARM_NAME, COMPARISONS, DASHBOARD_NAME, DATE_RANGE_I18N, DEFAULT_RANGE, PERIODS, RELATIVE_OPTIONS, STATE, STATISTICS, TREAT_MISSING, UNITS,
  autoPeriod, conditionText, dimSetKey, dimsText, metricKey, periodLabel, rangeOf, sampleDashboard, validRange, widgetQueries,
  type AlarmHistoryItem, type DashboardEntry, type Dimension, type Metric, type MetricAlarm, type Widget, type WidgetQuery,
} from './_cw';
import { Code, EmptyState, ErrorAlert, useConfirm } from '../components/common';
import { useAsync, useLocalStorage } from '../lib/hooks';
import { formatBytes, formatDateTime } from '../lib/format';

type Svc = ReturnType<typeof useService>;
type Instance = ServiceViewProps['instance'];

const BASE = '/services/cloudwatch';
const alarmHref = (name: string) => `${BASE}/alarms/${encodeURIComponent(name)}`;
const dashboardHref = (name: string) => `${BASE}/dashboards/${encodeURIComponent(name)}`;
const TABS = ['metrics', 'alarms', 'dashboards'] as const;
type Tab = typeof TABS[number];

export default function CloudWatchView({ instance, model, subpath }: ServiceViewProps) {
  const [section, name, action] = subpath.split('/').map((s) => decodeURIComponent(s));
  if (section === 'alarms' && name === 'create') return <AlarmForm key="create" instance={instance} model={model} />;
  if (section === 'alarms' && name && action === 'edit') return <AlarmForm key={`edit-${name}`} instance={instance} model={model} editing={name} />;
  if (section === 'alarms' && name) return <AlarmDetail key={name} instance={instance} model={model} name={name} />;
  if (section === 'dashboards' && name) return <DashboardDetail key={name} instance={instance} model={model} name={name} />;
  return <Overview instance={instance} model={model} tab={(TABS as readonly string[]).includes(section) ? section as Tab : 'metrics'} />;
}

// ---------------------------------------------------------------------------
// Shared bits

function LinkTo({ to, children }: { to: string; children: ReactNode }) {
  const navigate = useNavigate();
  return <Link href={to} onFollow={(e) => { e.preventDefault(); navigate(to); }}>{children}</Link>;
}

function AlarmState({ state }: { state?: string }) {
  const s = STATE[state ?? ''] ?? { type: 'info' as const, label: state ?? 'Unknown' };
  return <StatusIndicator type={s.type}>{s.label}</StatusIndicator>;
}

interface Prefs { pageSize: number; wrapLines: boolean; stripedRows: boolean; visibleContent: string[] }

/** Container table with filtering, sorting, pagination and saved preferences. */
function ListTable<T>({ id, title, description, items, loading, error, onRefresh, columns, defaultVisible, trackBy, actions, selectionType, selectedItems, onSelectionChange, emptyTitle, emptyBody, emptyAction, filterPlaceholder, filterExtra, unit = 'items', defaultSort, variant = 'container', isItemDisabled }: {
  id: string;
  title: string;
  description?: ReactNode;
  items?: T[];
  loading: boolean;
  error?: Error;
  onRefresh?(): void;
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
  variant?: TableProps.Variant;
  isItemDisabled?(item: T): boolean;
}) {
  const [prefs, setPrefs] = useLocalStorage<Prefs>(`emulator-console.cw.${id}`, { pageSize: 25, wrapLines: false, stripedRows: false, visibleContent: defaultVisible ?? columns.map((c) => c.id) });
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
  // Columns can change (metric dimension columns), so drop stale ids.
  const visible = columns.filter((c) => prefs.visibleContent.includes(c.id) || !defaultVisible);
  return (
    <Table
      {...collectionProps}
      variant={variant}
      resizableColumns
      wrapLines={prefs.wrapLines}
      stripedRows={prefs.stripedRows}
      loading={loading && !items}
      loadingText="Loading"
      items={page}
      trackBy={trackBy}
      columnDefinitions={columns}
      columnDisplay={defaultVisible ? columns.map((c) => ({ id: c.id, visible: visible.includes(c) })) : undefined}
      selectionType={selectionType}
      selectedItems={selectedItems}
      isItemDisabled={isItemDisabled}
      onSelectionChange={onSelectionChange ? (e) => onSelectionChange(e.detail.selectedItems) : undefined}
      ariaLabels={selectionType ? { itemSelectionLabel: (_d, it) => `Select ${String(typeof trackBy === 'function' ? trackBy(it) : (it as Record<string, unknown>)[trackBy])}`, allItemsSelectionLabel: () => 'Select all', selectionGroupLabel: title } : undefined}
      header={
        <Header
          variant="h2"
          counter={items ? (selectedItems?.length ? `(${selectedItems.length}/${total})` : `(${total})`) : undefined}
          description={description}
          actions={<SpaceBetween direction="horizontal" size="xs">{onRefresh && <Button iconName="refresh" ariaLabel={`Refresh ${title.toLowerCase()}`} loading={loading && Boolean(items)} onClick={onRefresh} />}{actions}</SpaceBetween>}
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
          preferences={{ pageSize: prefs.pageSize, wrapLines: prefs.wrapLines, stripedRows: prefs.stripedRows, contentDisplay: defaultVisible ? columns.map((c) => ({ id: c.id, visible: visible.includes(c) })) : undefined }}
          onConfirm={(e) => setPrefs({
            pageSize: e.detail.pageSize ?? 25,
            wrapLines: Boolean(e.detail.wrapLines),
            stripedRows: Boolean(e.detail.stripedRows),
            visibleContent: e.detail.contentDisplay ? e.detail.contentDisplay.filter((c) => c.visible).map((c) => c.id) : prefs.visibleContent,
          })}
          pageSizePreference={{ title: 'Page size', options: [10, 25, 50, 100].map((v) => ({ value: v, label: `${v} ${unit}` })) }}
          wrapLinesPreference={{ label: 'Wrap lines', description: 'Show full cell content.' }}
          stripedRowsPreference={{ label: 'Striped rows' }}
          contentDisplayPreference={defaultVisible ? { title: 'Column preferences', options: columns.map((c) => ({ id: c.id, label: c.header, alwaysVisible: c.id === columns[0].id })) } : undefined}
        />
      }
    />
  );
}

/** Time range + period controls shared by the graphs. */
function useTimeRange(storageKey: string) {
  const [value, setValue] = useLocalStorage<DateRangePickerProps.Value | null>(`emulator-console.cw.range.${storageKey}`, DEFAULT_RANGE);
  const [period, setPeriod] = useState<string>('auto');
  const [now, setNow] = useState(() => Date.now());
  const { start, end } = useMemo(() => rangeOf(value, now), [value, now]);
  const effectivePeriod = period === 'auto' ? autoPeriod(start, end) : Number(period);
  const refresh = () => setNow(Date.now());
  const controls = (
    <SpaceBetween direction="horizontal" size="xs">
      <DateRangePicker
        value={value}
        onChange={(e) => { setValue(e.detail.value); setNow(Date.now()); }}
        relativeOptions={RELATIVE_OPTIONS}
        isValidRange={validRange}
        i18nStrings={DATE_RANGE_I18N}
        placeholder="Choose a time range"
        rangeSelectorMode="default"
        expandToViewport
      />
      <Select
        selectedOption={period === 'auto' ? { value: 'auto', label: `Auto (${periodLabel(effectivePeriod)})` } : PERIODS.find((p) => p.value === period) ?? null}
        options={[{ value: 'auto', label: 'Auto' }, ...PERIODS]}
        onChange={(e) => setPeriod(e.detail.selectedOption.value ?? 'auto')}
        ariaLabel="Period"
        expandToViewport
      />
      <Button iconName="refresh" ariaLabel="Refresh graph" onClick={refresh} />
    </SpaceBetween>
  );
  return { start, end, period: effectivePeriod, controls, refresh, now };
}

const seriesLabel = (q: WidgetQuery) => q.label ?? `${q.metric.MetricName}${q.metric.Dimensions?.length ? ` (${dimsText(q.metric.Dimensions)})` : ''}`;

function formatTick(d: Date, spanMs: number): string {
  if (spanMs <= 86_400_000) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatValue(n: number): string {
  if (Math.abs(n) >= 1e9) return `${(n / 1e9).toFixed(1)}G`;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e3).toFixed(1)}k`;
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

interface MetricDataResult { Id: string; Label?: string; Timestamps?: string[]; Values?: number[]; StatusCode?: string }

/** Line chart (or latest values) for a set of metrics, from GetMetricData. */
function MetricChart({ instance, queries, start, end, period, height = 260, threshold, mode = 'line', emptyText = 'No data points in this time range.' }: {
  instance: Instance;
  queries: WidgetQuery[];
  start: Date;
  end: Date;
  period: number;
  height?: number;
  threshold?: { y: number; title: string };
  mode?: 'line' | 'single';
  emptyText?: string;
}) {
  const { read } = useService(instance, 'cloudwatch');
  const key = JSON.stringify([queries, start.getTime(), end.getTime(), period]);
  const data = useAsync(async () => {
    if (!queries.length) return [];
    const out: MetricDataResult[] = [];
    let token: string | undefined;
    for (let i = 0; i < 10; i++) {
      const r = await read<{ MetricDataResults?: MetricDataResult[]; NextToken?: string }>('GetMetricData', {
        StartTime: start.toISOString(),
        EndTime: end.toISOString(),
        ScanBy: 'TimestampAscending',
        NextToken: token,
        MetricDataQueries: queries.slice(0, 500).map((q, j) => ({
          Id: `m${j}`,
          Label: seriesLabel(q),
          ReturnData: true,
          MetricStat: { Metric: { Namespace: q.metric.Namespace, MetricName: q.metric.MetricName, Dimensions: q.metric.Dimensions ?? [] }, Period: q.period ?? period, Stat: q.stat },
        })),
      });
      for (const res of r.MetricDataResults ?? []) {
        const prev = out.find((o) => o.Id === res.Id);
        if (prev) { prev.Timestamps = [...(prev.Timestamps ?? []), ...(res.Timestamps ?? [])]; prev.Values = [...(prev.Values ?? []), ...(res.Values ?? [])]; } else out.push({ ...res });
      }
      token = r.NextToken;
      if (!token) break;
    }
    return out;
  }, [read, key]);

  const series = useMemo(() => (data.data ?? []).map((r) => {
    const points = (r.Timestamps ?? []).map((t, i) => ({ x: new Date(t), y: r.Values?.[i] ?? 0 })).sort((a, b) => a.x.getTime() - b.x.getTime());
    return { title: r.Label ?? r.Id, type: 'line' as const, data: points, valueFormatter: formatValue };
  }), [data.data]);
  const hasData = series.some((s) => s.data.length > 0);
  const span = end.getTime() - start.getTime();

  if (mode === 'single') {
    if (data.error) return <ErrorAlert error={data.error} onRetry={data.reload} />;
    if (!data.data) return <StatusIndicator type="loading">Loading</StatusIndicator>;
    return (
      <ColumnLayout columns={Math.min(Math.max(series.length, 1), 4)} variant="text-grid">
        {series.map((s) => (
          <div key={s.title}>
            <Box variant="awsui-key-label">{s.title}</Box>
            <Box fontSize="display-l" fontWeight="bold">{s.data.length ? formatValue(s.data[s.data.length - 1].y) : '—'}</Box>
          </div>
        ))}
      </ColumnLayout>
    );
  }

  const max = Math.max(0, ...series.flatMap((s) => s.data.map((p) => p.y)), threshold?.y ?? 0);
  const min = Math.min(0, ...series.flatMap((s) => s.data.map((p) => p.y)), threshold?.y ?? 0);
  return (
    <LineChart
      series={[...series, ...(threshold ? [{ title: threshold.title, type: 'threshold' as const, y: threshold.y, valueFormatter: formatValue }] : [])]}
      xDomain={[start, end]}
      yDomain={[min, max === min ? min + 1 : max * 1.1]}
      xScaleType="time"
      xTitle="Time"
      height={height}
      hideFilter={series.length < 2}
      statusType={data.error ? 'error' : data.loading && !data.data ? 'loading' : 'finished'}
      loadingText="Loading metric data"
      errorText={data.error?.message ?? 'Couldn\'t load metric data.'}
      recoveryText="Retry"
      onRecoveryClick={data.reload}
      empty={<EmptyState title="No data">{emptyText}</EmptyState>}
      noMatch={<EmptyState title="No matching series">Change the filter to see more series.</EmptyState>}
      ariaLabel="Metric graph"
      i18nStrings={{
        filterLabel: 'Filter displayed data',
        filterPlaceholder: 'Filter data',
        filterSelectedAriaLabel: 'selected',
        legendAriaLabel: 'Legend',
        chartAriaRoleDescription: 'line chart',
        detailPopoverDismissAriaLabel: 'Dismiss',
        xTickFormatter: (d) => formatTick(d, span),
        yTickFormatter: formatValue,
      }}
      {...(!hasData && !threshold ? { series: [] } : {})}
    />
  );
}

// ---------------------------------------------------------------------------
// Overview

function Overview({ instance, model, tab }: Omit<ServiceViewProps, 'subpath'> & { tab: Tab }) {
  const { readOnly } = useService(instance, 'cloudwatch');
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: tab === 'alarms' ? 'Alarms' : tab === 'dashboards' ? 'Dashboards' : 'Metrics', href: '#' }]} description="Metrics, alarms and dashboards in this emulator. Publish a test metric to try them out." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {tab === 'alarms' ? <Alarms instance={instance} /> : tab === 'dashboards' ? <Dashboards instance={instance} /> : <MetricsBrowser instance={instance} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

// ---------------------------------------------------------------------------
// Metrics

function useMetrics(svc: Pick<Svc, 'readAll'>) {
  return useAsync(() => svc.readAll<Metric>('ListMetrics', {}, 'Metrics'), [svc.readAll]);
}

interface NamespaceRow { namespace: string; count: number; custom: boolean }
interface DimSetRow { key: string; count: number }

function MetricsBrowser({ instance }: { instance: Instance }) {
  const navigate = useNavigate();
  const svc = useService(instance, 'cloudwatch');
  const metrics = useMetrics(svc);
  const [graphed, setGraphed] = useState<Metric[]>([]);
  const [stat, setStat] = useState('Average');
  const [ns, setNs] = useState<string>();
  const [dimSet, setDimSet] = useState<string>();
  const [publishing, setPublishing] = useState(false);
  const range = useTimeRange('metrics');

  const all = useMemo(() => metrics.data ?? [], [metrics.data]);
  const namespaces = useMemo((): NamespaceRow[] => {
    const m = new Map<string, number>();
    for (const x of all) m.set(x.Namespace, (m.get(x.Namespace) ?? 0) + 1);
    return [...m].map(([namespace, count]) => ({ namespace, count, custom: !namespace.startsWith('AWS/') })).sort((a, b) => Number(b.custom) - Number(a.custom) || a.namespace.localeCompare(b.namespace));
  }, [all]);
  const dimSets = useMemo((): DimSetRow[] => {
    const m = new Map<string, number>();
    for (const x of all) if (x.Namespace === ns) m.set(dimSetKey(x), (m.get(dimSetKey(x)) ?? 0) + 1);
    return [...m].map(([key, count]) => ({ key, count })).sort((a, b) => a.key.localeCompare(b.key));
  }, [all, ns]);
  const inSet = useMemo(() => all.filter((x) => x.Namespace === ns && dimSetKey(x) === dimSet), [all, ns, dimSet]);
  const dimNames = dimSet ? dimSet.split(', ').filter(Boolean) : [];
  const graphedKeys = new Set(graphed.map(metricKey));
  const selectedHere = inSet.filter((m) => graphedKeys.has(metricKey(m)));

  const crumbs = [{ text: 'All metrics', href: '#all' }, ...(ns ? [{ text: ns, href: '#ns' }] : []), ...(ns && dimSet !== undefined ? [{ text: dimSet || 'Metrics with no dimensions', href: '#set' }] : [])];
  const queries = graphed.map((m) => ({ metric: m, stat }));
  const alarmFor = (m: Metric) => {
    const q = new URLSearchParams({ namespace: m.Namespace, metric: m.MetricName, stat });
    for (const d of m.Dimensions ?? []) q.append('dim', `${d.Name}=${d.Value}`);
    navigate(`${BASE}/alarms/create?${q.toString()}`);
  };

  return (
    <SpaceBetween size="l">
      <Container header={
        <Header variant="h2" actions={
          <SpaceBetween direction="horizontal" size="xs">
            <Select selectedOption={{ value: stat, label: stat }} options={STATISTICS.map((s) => ({ value: s, label: s }))} onChange={(e) => setStat(e.detail.selectedOption.value!)} ariaLabel="Statistic" />
            {range.controls}
          </SpaceBetween>
        }>Graph</Header>
      }>
        <SpaceBetween size="m">
          {graphed.length ? (
            <MetricChart instance={instance} queries={queries} start={range.start} end={range.end} period={range.period} height={280} />
          ) : (
            <EmptyState title="No metrics graphed">Select metrics below to graph them.</EmptyState>
          )}
          {graphed.length > 0 && (
            <SpaceBetween size="xs">
              <TokenGroup
                items={graphed.map((m) => ({ label: m.MetricName, description: `${m.Namespace}${m.Dimensions?.length ? ` · ${dimsText(m.Dimensions)}` : ''}`, dismissLabel: `Remove ${m.MetricName}` }))}
                onDismiss={(e) => setGraphed(graphed.filter((_m, i) => i !== e.detail.itemIndex))}
                limit={8}
                i18nStrings={{ limitShowMore: 'Show more', limitShowFewer: 'Show fewer' }}
              />
              <SpaceBetween direction="horizontal" size="xs">
                <Button onClick={() => setGraphed([])}>Clear graph</Button>
                <Button disabled={graphed.length !== 1 || svc.readOnly} disabledReason={svc.readOnly ? READ_ONLY_HINT : 'Graph exactly one metric to create an alarm for it.'} onClick={() => alarmFor(graphed[0])}>Create alarm</Button>
              </SpaceBetween>
            </SpaceBetween>
          )}
        </SpaceBetween>
      </Container>

      <SpaceBetween size="s">
        <BreadcrumbGroup items={crumbs} ariaLabel="Metric browser" onFollow={(e) => {
          e.preventDefault();
          if (e.detail.href === '#all') { setNs(undefined); setDimSet(undefined); }
          if (e.detail.href === '#ns') setDimSet(undefined);
        }} />
        {!ns && (
          <ListTable<NamespaceRow>
            id="namespaces"
            title="Browse"
            description="Custom namespaces first, then AWS namespaces."
            unit="namespaces"
            items={metrics.data ? namespaces : undefined}
            loading={metrics.loading}
            error={metrics.error}
            onRefresh={metrics.reload}
            trackBy="namespace"
            filterPlaceholder="Search namespaces"
            emptyTitle="No metrics"
            emptyBody="Services publish metrics as you use them. You can also publish a test metric."
            emptyAction={<Button disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setPublishing(true)}>Publish a test metric</Button>}
            actions={<Button disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setPublishing(true)}>Publish a test metric</Button>}
            columns={[
              { id: 'namespace', header: 'Namespace', sortingField: 'namespace', cell: (r) => <Link onFollow={(e) => { e.preventDefault(); setNs(r.namespace); setDimSet(undefined); }} href="#">{r.namespace}</Link> },
              { id: 'type', header: 'Type', cell: (r) => (r.custom ? 'Custom' : 'AWS') },
              { id: 'count', header: 'Metrics', sortingField: 'count', cell: (r) => String(r.count) },
            ]}
          />
        )}
        {ns && dimSet === undefined && (
          <ListTable<DimSetRow>
            id="dimsets"
            title={ns}
            unit="dimension sets"
            items={dimSets}
            loading={metrics.loading}
            error={metrics.error}
            onRefresh={metrics.reload}
            trackBy="key"
            filterPlaceholder="Search dimensions"
            emptyTitle="No metrics in this namespace"
            columns={[
              { id: 'dims', header: 'Dimensions', sortingField: 'key', cell: (r) => <Link onFollow={(e) => { e.preventDefault(); setDimSet(r.key); }} href="#">{r.key || 'Metrics with no dimensions'}</Link> },
              { id: 'count', header: 'Metrics', sortingField: 'count', cell: (r) => String(r.count) },
            ]}
          />
        )}
        {ns && dimSet !== undefined && (
          <ListTable<Metric>
            key={`${ns}|${dimSet}`}
            id="metrics"
            title={`${ns} › ${dimSet || 'Metrics with no dimensions'}`}
            description="Select metrics to add them to the graph."
            unit="metrics"
            items={inSet}
            loading={metrics.loading}
            error={metrics.error}
            onRefresh={metrics.reload}
            trackBy={metricKey}
            selectionType="multi"
            selectedItems={selectedHere}
            onSelectionChange={(sel) => {
              const here = new Set(inSet.map(metricKey));
              setGraphed([...graphed.filter((m) => !here.has(metricKey(m))), ...sel]);
            }}
            filterPlaceholder="Search metrics"
            emptyTitle="No metrics"
            actions={<Button disabled={selectedHere.length !== 1 || svc.readOnly} disabledReason={svc.readOnly ? READ_ONLY_HINT : 'Select one metric.'} onClick={() => alarmFor(selectedHere[0])}>Create alarm</Button>}
            columns={[
              ...dimNames.map((d) => ({ id: `dim:${d}`, header: d, sortingComparator: (a: Metric, b: Metric) => (a.Dimensions?.find((x) => x.Name === d)?.Value ?? '').localeCompare(b.Dimensions?.find((x) => x.Name === d)?.Value ?? ''), cell: (m: Metric) => m.Dimensions?.find((x) => x.Name === d)?.Value ?? '—' })),
              { id: 'name', header: 'Metric name', sortingField: 'MetricName', cell: (m) => m.MetricName },
            ]}
          />
        )}
      </SpaceBetween>
      {publishing && <PublishMetricModal instance={instance} onClose={() => setPublishing(false)} onDone={(m) => {
        metrics.reload();
        setGraphed((g) => (g.some((x) => metricKey(x) === metricKey(m)) ? g : [...g, m]));
        range.refresh();
      }} />}
    </SpaceBetween>
  );
}

function DimensionsEditor({ dims, onChange, limit = 30 }: { dims: Dimension[]; onChange(d: Dimension[]): void; limit?: number }) {
  return (
    <AttributeEditor
      items={dims}
      addButtonText="Add dimension"
      removeButtonText="Remove"
      disableAddButton={dims.length >= limit}
      empty="No dimensions."
      onAddButtonClick={() => onChange([...dims, { Name: '', Value: '' }])}
      onRemoveButtonClick={(e) => onChange(dims.filter((_d, i) => i !== e.detail.itemIndex))}
      definition={[
        { label: 'Name', control: (d, i) => <Input value={d.Name} placeholder="InstanceId" onChange={(e) => onChange(dims.map((x, j) => (j === i ? { ...x, Name: e.detail.value } : x)))} />, errorText: (d) => (!d.Name && d.Value ? 'Enter a name.' : undefined) },
        { label: 'Value', control: (d, i) => <Input value={d.Value} placeholder="i-1234" onChange={(e) => onChange(dims.map((x, j) => (j === i ? { ...x, Value: e.detail.value } : x)))} />, errorText: (d) => (d.Name && !d.Value ? 'Enter a value.' : undefined) },
      ]}
    />
  );
}

const cleanDims = (d: Dimension[]) => d.filter((x) => x.Name.trim() && x.Value.trim()).map((x) => ({ Name: x.Name.trim(), Value: x.Value.trim() }));
const dimsValid = (d: Dimension[]) => d.every((x) => (Boolean(x.Name.trim()) === Boolean(x.Value.trim())));

function PublishMetricModal({ instance, onClose, onDone }: { instance: Instance; onClose(): void; onDone(m: Metric): void }) {
  const { write } = useService(instance, 'cloudwatch');
  const [namespace, setNamespace] = useState('EmulatorConsole/Test');
  const [name, setName] = useState('Latency');
  const [dims, setDims] = useState<Dimension[]>([{ Name: 'Api', Value: 'get' }]);
  const [value, setValue] = useState('42');
  const [unit, setUnit] = useState('Milliseconds');
  const [backfill, setBackfill] = useState(true);
  const n = Number(value);
  const nsError = namespace.startsWith('AWS/') ? 'Namespaces that start with AWS/ are reserved for AWS services.' : namespace && !/^[^:].{0,254}$/.test(namespace) ? 'Up to 255 characters, not starting with a colon.' : undefined;
  const valid = namespace && !nsError && name && value.trim() !== '' && Number.isFinite(n) && dimsValid(dims);
  return (
    <FormModal title="Publish a test metric" submitLabel="Publish" disabled={!valid} onClose={onClose} size="large"
      description="Sends PutMetricData so you can graph the metric and alarm on it."
      onSubmit={async () => {
        const Dimensions = cleanDims(dims);
        const now = Date.now();
        const point = (t: number, v: number) => ({ MetricName: name, Dimensions, Value: v, Unit: unit, Timestamp: new Date(t).toISOString() });
        const data = backfill
          ? Array.from({ length: 60 }, (_x, i) => point(now - (59 - i) * 60_000, Math.max(0, Math.round(n * (0.7 + Math.random() * 0.6) * 100) / 100)))
          : [point(now, n)];
        data[data.length - 1] = point(now, n);
        await write('PutMetricData', { Namespace: namespace, MetricData: data }, `Published ${data.length} data point${data.length === 1 ? '' : 's'} to ${namespace} ${name}`);
        onDone({ Namespace: namespace, MetricName: name, Dimensions });
      }}>
      <ColumnLayout columns={2}>
        <FormField label="Namespace" errorText={nsError}><Input value={namespace} onChange={(e) => setNamespace(e.detail.value.trim())} ariaRequired /></FormField>
        <FormField label="Metric name"><Input value={name} onChange={(e) => setName(e.detail.value.trim())} ariaRequired /></FormField>
        <FormField label="Value" errorText={value && !Number.isFinite(n) ? 'Enter a number.' : undefined}><Input type="number" value={value} onChange={(e) => setValue(e.detail.value)} ariaRequired /></FormField>
        <FormField label="Unit">
          <Select selectedOption={{ value: unit, label: unit }} options={UNITS.map((u) => ({ value: u, label: u }))} onChange={(e) => setUnit(e.detail.selectedOption.value!)} />
        </FormField>
      </ColumnLayout>
      <FormField label={<span>Dimensions <i>- optional</i></span>} stretch><DimensionsEditor dims={dims} onChange={setDims} /></FormField>
      <Checkbox checked={backfill} onChange={(e) => setBackfill(e.detail.checked)} description="Adds 59 random values around this value, one per minute, so the graph has a line to show.">
        Backfill the last hour
      </Checkbox>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Alarms

async function loadAlarms(read: Svc['read'], names?: string[]): Promise<MetricAlarm[]> {
  const out: MetricAlarm[] = [];
  let token: string | undefined;
  for (let i = 0; i < 20; i++) {
    const r = await read<{ MetricAlarms?: MetricAlarm[]; CompositeAlarms?: MetricAlarm[]; NextToken?: string }>('DescribeAlarms', {
      AlarmTypes: ['MetricAlarm', 'CompositeAlarm'], NextToken: token, ...(names ? { AlarmNames: names } : {}),
    });
    out.push(...(r.MetricAlarms ?? []).map((a) => ({ ...a, kind: 'metric' as const })), ...(r.CompositeAlarms ?? []).map((a) => ({ ...a, kind: 'composite' as const })));
    token = r.NextToken;
    if (!token) break;
  }
  return out;
}

const STATE_FILTERS = [
  { value: 'all', label: 'Any state' },
  { value: 'ALARM', label: 'In alarm' },
  { value: 'OK', label: 'OK' },
  { value: 'INSUFFICIENT_DATA', label: 'Insufficient data' },
];

function Alarms({ instance }: { instance: Instance }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'cloudwatch');
  const alarms = useAsync(() => loadAlarms(read), [read]);
  const [stateFilter, setStateFilter] = useState('all');
  const [selected, setSelected] = useState<MetricAlarm[]>([]);
  const [settingState, setSettingState] = useState<MetricAlarm>();
  const [confirmNode, confirm] = useConfirm();
  const [actionError, setActionError] = useState<string>();
  const items = useMemo(() => alarms.data?.filter((a) => stateFilter === 'all' || a.StateValue === stateFilter), [alarms.data, stateFilter]);
  const reload = () => { setSelected([]); alarms.reload(); };
  const ro = readOnly ? READ_ONLY_HINT : undefined;
  const actionItems: ButtonDropdownProps.Item[] = [
    { id: 'edit', text: 'Edit', disabled: readOnly || selected.length !== 1 || selected[0]?.kind === 'composite', disabledReason: ro ?? 'Select one metric alarm.' },
    { id: 'state', text: 'Set alarm state', disabled: readOnly || selected.length !== 1, disabledReason: ro ?? 'Select one alarm.' },
    { id: 'enable', text: 'Enable actions', disabled: readOnly || !selected.length, disabledReason: ro ?? 'Select alarms.' },
    { id: 'disable', text: 'Disable actions', disabled: readOnly || !selected.length, disabledReason: ro ?? 'Select alarms.' },
    { id: 'delete', text: 'Delete', disabled: readOnly || !selected.length, disabledReason: ro ?? 'Select alarms.' },
  ];
  const onAction = (id: string) => {
    setActionError(undefined);
    const names = selected.map((a) => a.AlarmName);
    if (id === 'edit') navigate(`${alarmHref(names[0])}/edit`);
    else if (id === 'state') setSettingState(selected[0]);
    else if (id === 'enable' || id === 'disable') {
      void write(id === 'enable' ? 'EnableAlarmActions' : 'DisableAlarmActions', { AlarmNames: names }, `Actions ${id}d for ${names.length === 1 ? names[0] : `${names.length} alarms`}`)
        .then(reload, (e: Error) => setActionError(e.message));
    } else if (id === 'delete') {
      confirm({
        title: names.length === 1 ? `Delete alarm ${names[0]}?` : `Delete ${names.length} alarms?`,
        body: names.length === 1 ? 'The alarm and its history are deleted.' : <>These alarms and their history are deleted: {names.join(', ')}</>,
        onConfirm: async () => { await write('DeleteAlarms', { AlarmNames: names }, names.length === 1 ? `Deleted alarm ${names[0]}` : `Deleted ${names.length} alarms`); reload(); },
      });
    }
  };
  return (
    <SpaceBetween size="m">
      {confirmNode}
      {actionError && <Alert type="error" dismissible onDismiss={() => setActionError(undefined)}>{actionError}</Alert>}
      <ListTable<MetricAlarm>
        id="alarms"
        title="Alarms"
        unit="alarms"
        items={items}
        loading={alarms.loading}
        error={alarms.error}
        onRefresh={reload}
        trackBy="AlarmName"
        selectionType="multi"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Search alarms"
        filterExtra={<Select selectedOption={STATE_FILTERS.find((f) => f.value === stateFilter)!} options={STATE_FILTERS} onChange={(e) => { setSelected([]); setStateFilter(e.detail.selectedOption.value!); }} ariaLabel="Filter by state" />}
        emptyTitle="No alarms"
        emptyBody="Alarms watch a metric and change state when it crosses a threshold."
        emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/alarms/create`)}>Create alarm</Button>}
        actions={<>
          <ButtonDropdown items={actionItems} disabled={!selected.length} onItemClick={(e) => onAction(e.detail.id)}>Actions</ButtonDropdown>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/alarms/create`)}>Create alarm</Button>
        </>}
        defaultVisible={['name', 'state', 'updated', 'conditions', 'actions']}
        columns={[
          { id: 'name', header: 'Name', sortingField: 'AlarmName', cell: (a) => <LinkTo to={alarmHref(a.AlarmName)}>{a.AlarmName}</LinkTo> },
          { id: 'state', header: 'State', sortingField: 'StateValue', cell: (a) => <AlarmState state={a.StateValue} /> },
          { id: 'updated', header: 'Last state update', sortingField: 'StateUpdatedTimestamp', cell: (a) => formatDateTime(a.StateUpdatedTimestamp) },
          { id: 'conditions', header: 'Conditions', cell: conditionText },
          { id: 'actions', header: 'Actions', cell: (a) => (a.ActionsEnabled === false ? <StatusIndicator type="stopped">Actions disabled</StatusIndicator> : (a.AlarmActions?.length || a.OKActions?.length || a.InsufficientDataActions?.length) ? <StatusIndicator type="success">Actions enabled</StatusIndicator> : 'No actions') },
          { id: 'type', header: 'Type', cell: (a) => (a.kind === 'composite' ? 'Composite alarm' : 'Metric alarm') },
          { id: 'namespace', header: 'Namespace', cell: (a) => a.Namespace ?? '—' },
          { id: 'description', header: 'Description', cell: (a) => a.AlarmDescription || '—' },
        ]}
      />
      {settingState && <SetStateModal instance={instance} alarm={settingState} onClose={() => setSettingState(undefined)} onDone={reload} />}
    </SpaceBetween>
  );
}

function SetStateModal({ instance, alarm, onClose, onDone }: { instance: Instance; alarm: MetricAlarm; onClose(): void; onDone(): void }) {
  const { write } = useService(instance, 'cloudwatch');
  const [state, setState] = useState(alarm.StateValue === 'ALARM' ? 'OK' : 'ALARM');
  const [reason, setReason] = useState('Testing from Emulator Console');
  return (
    <FormModal title={`Set state of ${alarm.AlarmName}`} submitLabel="Set state" disabled={!reason.trim()} onClose={onClose}
      description="Use this to test alarm actions. The alarm goes back to its actual state the next time it's evaluated."
      onSubmit={async () => { await write('SetAlarmState', { AlarmName: alarm.AlarmName, StateValue: state, StateReason: reason }, `Set ${alarm.AlarmName} to ${STATE[state]?.label ?? state}`); onDone(); }}>
      <FormField label="State">
        <RadioGroup value={state} onChange={(e) => setState(e.detail.value)} items={[
          { value: 'ALARM', label: 'In alarm' },
          { value: 'OK', label: 'OK' },
          { value: 'INSUFFICIENT_DATA', label: 'Insufficient data' },
        ]} />
      </FormField>
      <FormField label="Reason" stretch><Input value={reason} onChange={(e) => setReason(e.detail.value)} ariaRequired /></FormField>
    </FormModal>
  );
}

function AlarmDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const { read, readAll, write, readOnly } = useService(instance, 'cloudwatch');
  const alarm = useAsync(() => loadAlarms(read, [name]).then((r) => {
    if (!r[0]) throw new Error(`Alarm ${name} not found.`);
    return r[0];
  }), [read, name]);
  const history = useAsync(() => readAll<AlarmHistoryItem>('DescribeAlarmHistory', { AlarmName: name, ScanBy: 'TimestampDescending' }, 'AlarmHistoryItems'), [readAll, name]);
  const [settingState, setSettingState] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const range = useTimeRange('alarm');
  const a = alarm.data;
  const ro = readOnly ? READ_ONLY_HINT : undefined;
  const reloadAll = () => { alarm.reload(); history.reload(); range.refresh(); };
  const onAction = (id: string) => {
    if (!a) return;
    if (id === 'state') setSettingState(true);
    else if (id === 'enable' || id === 'disable') void write(id === 'enable' ? 'EnableAlarmActions' : 'DisableAlarmActions', { AlarmNames: [a.AlarmName] }, `Actions ${id}d`).then(reloadAll, () => undefined);
    else if (id === 'delete') confirm({
      title: `Delete alarm ${a.AlarmName}?`, body: 'The alarm and its history are deleted.',
      onConfirm: async () => { await write('DeleteAlarms', { AlarmNames: [a.AlarmName] }, `Deleted alarm ${a.AlarmName}`); navigate(`${BASE}/alarms`); },
    });
  };
  const query = a && a.kind === 'metric' && a.MetricName && a.Namespace
    ? [{ metric: { Namespace: a.Namespace, MetricName: a.MetricName, Dimensions: a.Dimensions }, stat: a.Statistic ?? a.ExtendedStatistic ?? 'Average', period: a.Period }]
    : undefined;
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Alarms', href: `${BASE}/alarms` }, { text: name, href: alarmHref(name) }]} title={name}
      description={a ? <AlarmState state={a.StateValue} /> : undefined}
      actions={a && <>
        <Button iconName="refresh" ariaLabel="Refresh alarm" onClick={reloadAll} />
        <ButtonDropdown items={[
          { id: 'state', text: 'Set alarm state', disabled: readOnly, disabledReason: ro },
          a.ActionsEnabled === false
            ? { id: 'enable', text: 'Enable actions', disabled: readOnly, disabledReason: ro }
            : { id: 'disable', text: 'Disable actions', disabled: readOnly, disabledReason: ro },
          { id: 'delete', text: 'Delete', disabled: readOnly, disabledReason: ro },
        ]} onItemClick={(e) => onAction(e.detail.id)}>Actions</ButtonDropdown>
        {a.kind === 'metric' && <Button variant="primary" disabled={readOnly} disabledReason={ro} onClick={() => navigate(`${alarmHref(name)}/edit`)}>Edit</Button>}
      </>} />}>
      {confirmNode}
      {alarm.error ? <ErrorAlert error={alarm.error} onRetry={alarm.reload} header="Couldn't load the alarm" /> : !a ? <StatusIndicator type="loading">Loading alarm</StatusIndicator> : (
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={readOnly} />
          {a.StateValue === 'ALARM' && <Alert type="error" header="In alarm">{a.StateReason}</Alert>}
          {query && (
            <Container header={<Header variant="h2" actions={range.controls}>Graph</Header>}>
              <MetricChart instance={instance} queries={query} start={range.start} end={range.end} period={a.Period ?? range.period}
                threshold={a.Threshold !== undefined ? { y: a.Threshold, title: `Threshold (${COMPARISONS.find((c) => c.value === a.ComparisonOperator)?.symbol ?? ''} ${a.Threshold})` } : undefined} />
            </Container>
          )}
          <Container header={<Header variant="h2">Details</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Name', value: a.AlarmName },
              { label: 'Type', value: a.kind === 'composite' ? 'Composite alarm' : 'Metric alarm' },
              { label: 'State', value: <AlarmState state={a.StateValue} /> },
              { label: 'State reason', value: a.StateReason || '—' },
              { label: 'Last state update', value: formatDateTime(a.StateUpdatedTimestamp) },
              { label: 'Description', value: a.AlarmDescription || '—' },
              ...(a.kind === 'composite' ? [{ label: 'Rule', value: <span className="es-mono">{a.AlarmRule}</span> }] : [
                { label: 'Conditions', value: conditionText(a) },
                { label: 'Namespace', value: a.Namespace ?? '—' },
                { label: 'Metric name', value: a.MetricName ?? '—' },
                { label: 'Dimensions', value: dimsText(a.Dimensions) || '—' },
                { label: 'Statistic', value: a.Statistic ?? a.ExtendedStatistic ?? '—' },
                { label: 'Period', value: periodLabel(a.Period) },
                { label: 'Datapoints to alarm', value: `${a.DatapointsToAlarm ?? a.EvaluationPeriods ?? 1} out of ${a.EvaluationPeriods ?? 1}` },
                { label: 'Missing data treatment', value: TREAT_MISSING.find((t) => t.value === (a.TreatMissingData ?? 'missing'))?.label ?? a.TreatMissingData ?? '—' },
              ]),
              { label: 'Actions', value: a.ActionsEnabled === false ? 'Disabled' : 'Enabled' },
              { label: 'Alarm actions', value: a.AlarmActions?.length ? a.AlarmActions.join(', ') : '—' },
              { label: 'ARN', value: <span className="es-mono">{a.AlarmArn ?? '—'}</span> },
            ]} />
          </Container>
          <ListTable<AlarmHistoryItem>
            id="history"
            title="History"
            unit="entries"
            items={history.data}
            loading={history.loading}
            error={history.error}
            onRefresh={history.reload}
            trackBy={(h) => `${h.Timestamp}|${h.HistoryItemType}|${h.HistorySummary}`}
            filterPlaceholder="Search history"
            emptyTitle="No history"
            defaultSort={{ id: 'time', descending: true }}
            columns={[
              { id: 'time', header: 'Date', sortingField: 'Timestamp', cell: (h) => formatDateTime(h.Timestamp) },
              { id: 'type', header: 'Type', sortingField: 'HistoryItemType', cell: (h) => h.HistoryItemType ?? '—' },
              { id: 'summary', header: 'Description', cell: (h) => h.HistorySummary ?? '—' },
            ]}
          />
          {settingState && <SetStateModal instance={instance} alarm={a} onClose={() => setSettingState(false)} onDone={reloadAll} />}
        </SpaceBetween>
      )}
    </ContentLayout>
  );
}

function AlarmForm({ instance, model, editing }: Omit<ServiceViewProps, 'subpath'> & { editing?: string }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const svc = useService(instance, 'cloudwatch');
  const { read, write, readOnly } = svc;
  const sns = useService(instance, 'sns');
  const metrics = useMetrics(svc);
  const topics = useAsync(() => sns.readAll<{ TopicArn: string }>('ListTopics', {}, 'Topics').catch(() => []), [sns.readAll]);
  const existing = useAsync(() => (editing ? loadAlarms(read, [editing]).then((r) => r[0]) : Promise.resolve(undefined)), [read, editing]);
  const [namespace, setNamespace] = useState(params.get('namespace') ?? '');
  const [metricName, setMetricName] = useState(params.get('metric') ?? '');
  const [dims, setDims] = useState<Dimension[]>(() => params.getAll('dim').map((d) => { const i = d.indexOf('='); return { Name: d.slice(0, i), Value: d.slice(i + 1) }; }));
  const [stat, setStat] = useState(params.get('stat') ?? 'Average');
  const [period, setPeriod] = useState('60');
  const [comparison, setComparison] = useState('GreaterThanThreshold');
  const [threshold, setThreshold] = useState('');
  const [evalPeriods, setEvalPeriods] = useState('1');
  const [datapoints, setDatapoints] = useState('1');
  const [missing, setMissing] = useState('missing');
  const [topic, setTopic] = useState('');
  const [name, setName] = useState(editing ?? '');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [showErrors, setShowErrors] = useState(false);
  const range = useTimeRange('alarm-form');

  // Prefill once when editing.
  const filled = useRef(false);
  useEffect(() => {
    const a = existing.data;
    if (!a || filled.current) return;
    filled.current = true;
    setNamespace(a.Namespace ?? '');
    setMetricName(a.MetricName ?? '');
    setDims(a.Dimensions ?? []);
    setStat(a.Statistic ?? 'Average');
    setPeriod(String(a.Period ?? 60));
    setComparison(a.ComparisonOperator ?? 'GreaterThanThreshold');
    setThreshold(a.Threshold !== undefined ? String(a.Threshold) : '');
    setEvalPeriods(String(a.EvaluationPeriods ?? 1));
    setDatapoints(String(a.DatapointsToAlarm ?? a.EvaluationPeriods ?? 1));
    setMissing(a.TreatMissingData ?? 'missing');
    setTopic(a.AlarmActions?.[0] ?? '');
    setDescription(a.AlarmDescription ?? '');
  }, [existing.data]);

  const metricOptions = useMemo((): SelectProps.Option[] => (metrics.data ?? []).map((m) => ({
    value: metricKey(m), label: `${m.Namespace} · ${m.MetricName}`, description: dimsText(m.Dimensions) || 'No dimensions',
  })), [metrics.data]);
  const pickMetric = (key: string) => {
    const m = metrics.data?.find((x) => metricKey(x) === key);
    if (!m) return;
    setNamespace(m.Namespace);
    setMetricName(m.MetricName);
    setDims(m.Dimensions ?? []);
  };
  const currentKey = metricKey({ Namespace: namespace, MetricName: metricName, Dimensions: cleanDims(dims) });
  const namespaces = useMemo(() => [...new Set((metrics.data ?? []).map((m) => m.Namespace))].sort().map((v) => ({ value: v })), [metrics.data]);
  const metricNames = useMemo(() => [...new Set((metrics.data ?? []).filter((m) => m.Namespace === namespace).map((m) => m.MetricName))].sort().map((v) => ({ value: v })), [metrics.data, namespace]);

  const t = Number(threshold);
  const n = Number(evalPeriods);
  const m = Number(datapoints);
  const errors = {
    namespace: showErrors && !namespace ? 'Enter a namespace.' : undefined,
    metric: showErrors && !metricName ? 'Enter a metric name.' : undefined,
    threshold: threshold === '' ? (showErrors ? 'Enter a threshold.' : undefined) : !Number.isFinite(t) ? 'Enter a number.' : undefined,
    eval: !Number.isInteger(n) || n < 1 ? 'Enter a whole number of 1 or more.' : undefined,
    datapoints: !Number.isInteger(m) || m < 1 || m > n ? `Enter a whole number from 1 to ${Number.isInteger(n) && n > 0 ? n : 'the evaluation periods'}.` : undefined,
    name: !name ? (showErrors ? 'Enter an alarm name.' : undefined) : !ALARM_NAME.test(name) ? 'Up to 255 characters, no control characters.' : undefined,
    topic: topic && !topic.startsWith('arn:') ? 'Enter an SNS topic ARN.' : undefined,
  };
  const valid = namespace && metricName && threshold !== '' && Number.isFinite(t) && !errors.eval && !errors.datapoints && name && !errors.name && !errors.topic && dimsValid(dims);

  const submit = async () => {
    setShowErrors(true);
    if (!valid) return;
    setBusy(true);
    setError(undefined);
    try {
      await write('PutMetricAlarm', {
        AlarmName: name,
        AlarmDescription: description || undefined,
        Namespace: namespace,
        MetricName: metricName,
        Dimensions: cleanDims(dims),
        Statistic: stat,
        Period: Number(period),
        EvaluationPeriods: n,
        DatapointsToAlarm: m,
        Threshold: t,
        ComparisonOperator: comparison,
        TreatMissingData: missing,
        AlarmActions: topic ? [topic] : [],
        ActionsEnabled: existing.data?.ActionsEnabled ?? true,
      }, editing ? `Updated alarm ${name}` : `Created alarm ${name}`);
      navigate(alarmHref(name));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (editing && existing.error) return <ErrorAlert error={existing.error} onRetry={existing.reload} header="Couldn't load the alarm" />;
  if (editing && existing.loading && !existing.data) return <StatusIndicator type="loading">Loading alarm</StatusIndicator>;
  const trail = editing
    ? [{ text: 'Alarms', href: `${BASE}/alarms` }, { text: editing, href: alarmHref(editing) }, { text: 'Edit', href: `${alarmHref(editing)}/edit` }]
    : [{ text: 'Alarms', href: `${BASE}/alarms` }, { text: 'Create alarm', href: `${BASE}/alarms/create` }];
  const previewQuery = namespace && metricName ? [{ metric: { Namespace: namespace, MetricName: metricName, Dimensions: cleanDims(dims) }, stat, period: Number(period) }] : [];

  return (
    <ContentLayout header={<ServiceHeader model={model} trail={trail} title={editing ? `Edit alarm ${editing}` : 'Create alarm'} />}>
      <form onSubmit={(e) => { e.preventDefault(); if (!readOnly) void submit(); }}>
        <Form
          errorText={error}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button formAction="none" variant="link" onClick={() => navigate(editing ? alarmHref(editing) : `${BASE}/alarms`)}>Cancel</Button>
              <Button variant="primary" loading={busy} disabled={readOnly} disabledReason={READ_ONLY_HINT}>{editing ? 'Update alarm' : 'Create alarm'}</Button>
            </SpaceBetween>
          }
        >
          <SpaceBetween size="l">
            <ReadOnlyAlert readOnly={readOnly} />
            <Container header={<Header variant="h2" description="Choose an existing metric or type its namespace, name and dimensions.">Metric</Header>}>
              <SpaceBetween size="l">
                <FormField label={<span>Select metric <i>- optional</i></span>} stretch>
                  <Select
                    selectedOption={metricOptions.find((o) => o.value === currentKey) ?? null}
                    options={metricOptions}
                    onChange={(e) => pickMetric(e.detail.selectedOption.value!)}
                    filteringType="auto"
                    placeholder="Choose a metric"
                    statusType={metrics.loading ? 'loading' : metrics.error ? 'error' : 'finished'}
                    loadingText="Loading metrics"
                    errorText="Couldn't load metrics."
                    empty="No metrics yet"
                  />
                </FormField>
                <ColumnLayout columns={2}>
                  <FormField label="Namespace" errorText={errors.namespace}>
                    <Autosuggest value={namespace} onChange={(e) => setNamespace(e.detail.value)} options={namespaces} enteredTextLabel={(v) => `Use "${v}"`} placeholder="EmulatorConsole/Test" empty="No namespaces" ariaRequired />
                  </FormField>
                  <FormField label="Metric name" errorText={errors.metric}>
                    <Autosuggest value={metricName} onChange={(e) => setMetricName(e.detail.value)} options={metricNames} enteredTextLabel={(v) => `Use "${v}"`} placeholder="Latency" empty="No metrics in this namespace" ariaRequired />
                  </FormField>
                  <FormField label="Statistic">
                    <Select selectedOption={{ value: stat, label: stat }} options={STATISTICS.map((s) => ({ value: s, label: s }))} onChange={(e) => setStat(e.detail.selectedOption.value!)} />
                  </FormField>
                  <FormField label="Period">
                    <Select selectedOption={PERIODS.find((p) => p.value === period) ?? { value: period, label: periodLabel(Number(period)) }} options={PERIODS} onChange={(e) => setPeriod(e.detail.selectedOption.value!)} />
                  </FormField>
                </ColumnLayout>
                <FormField label={<span>Dimensions <i>- optional</i></span>} stretch><DimensionsEditor dims={dims} onChange={setDims} /></FormField>
                {previewQuery.length > 0 && (
                  <FormField label="Preview" stretch secondaryControl={range.controls}>
                    <MetricChart instance={instance} queries={previewQuery} start={range.start} end={range.end} period={Number(period)} height={200}
                      threshold={threshold !== '' && Number.isFinite(t) ? { y: t, title: 'Threshold' } : undefined} emptyText="No data points for this metric in the time range." />
                  </FormField>
                )}
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h2">Conditions</Header>}>
              <SpaceBetween size="l">
                <FormField label="Threshold type" description="Anomaly detection isn't available in Emulator Console.">
                  <Tiles value="static" onChange={() => undefined} items={[{ value: 'static', label: 'Static', description: 'Use a value as a threshold' }]} />
                </FormField>
                <FormField label={`Whenever ${metricName || 'the metric'} is...`} stretch>
                  <Tiles value={comparison} onChange={(e) => setComparison(e.detail.value)} columns={4}
                    items={COMPARISONS.map((c) => ({ value: c.value, label: c.label, description: `${c.symbol} threshold` }))} />
                </FormField>
                <FormField label="than..." description="Define the threshold value." errorText={errors.threshold}>
                  <Input type="number" value={threshold} onChange={(e) => setThreshold(e.detail.value)} placeholder="100" ariaRequired />
                </FormField>
                <ColumnLayout columns={2}>
                  <FormField label="Datapoints to alarm" description="How many of the evaluation periods must breach to trigger the alarm." errorText={errors.datapoints}>
                    <Input type="number" value={datapoints} onChange={(e) => setDatapoints(e.detail.value)} />
                  </FormField>
                  <FormField label="Evaluation periods" description={`Out of how many periods of ${periodLabel(Number(period))}.`} errorText={errors.eval}>
                    <Input type="number" value={evalPeriods} onChange={(e) => setEvalPeriods(e.detail.value)} />
                  </FormField>
                </ColumnLayout>
                <FormField label="Missing data treatment">
                  <Select selectedOption={TREAT_MISSING.find((x) => x.value === missing) ?? null} options={TREAT_MISSING} onChange={(e) => setMissing(e.detail.selectedOption.value!)} />
                </FormField>
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h2" description="Send a notification to an SNS topic when the alarm goes into the In alarm state.">Notification <i>- optional</i></Header>}>
              <FormField label="SNS topic" errorText={errors.topic} stretch>
                <Autosuggest value={topic} onChange={(e) => setTopic(e.detail.value)} options={(topics.data ?? []).map((x) => ({ value: x.TopicArn }))}
                  enteredTextLabel={(v) => `Use "${v}"`} placeholder="arn:aws:sns:us-east-1:000000000000:alerts" empty="No topics" statusType={topics.loading ? 'loading' : 'finished'} loadingText="Loading topics" />
              </FormField>
            </Container>
            <Container header={<Header variant="h2">Name and description</Header>}>
              <SpaceBetween size="l">
                <FormField label="Alarm name" errorText={errors.name}>
                  <Input value={name} disabled={Boolean(editing)} onChange={(e) => setName(e.detail.value)} placeholder="high-latency" ariaRequired />
                </FormField>
                <FormField label={<span>Alarm description <i>- optional</i></span>} stretch>
                  <Textarea value={description} onChange={(e) => setDescription(e.detail.value)} rows={3} />
                </FormField>
              </SpaceBetween>
            </Container>
          </SpaceBetween>
        </Form>
      </form>
    </ContentLayout>
  );
}

// ---------------------------------------------------------------------------
// Dashboards

function Dashboards({ instance }: { instance: Instance }) {
  const { readAll, write, readOnly } = useService(instance, 'cloudwatch');
  const dashboards = useAsync(() => readAll<DashboardEntry>('ListDashboards', {}, 'DashboardEntries'), [readAll]);
  const [selected, setSelected] = useState<DashboardEntry[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const reload = () => { setSelected([]); dashboards.reload(); };
  return (
    <>
      {confirmNode}
      <ListTable<DashboardEntry>
        id="dashboards"
        title="Dashboards"
        unit="dashboards"
        items={dashboards.data}
        loading={dashboards.loading}
        error={dashboards.error}
        onRefresh={reload}
        trackBy="DashboardName"
        selectionType="multi"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Search dashboards"
        emptyTitle="No dashboards"
        emptyBody="Dashboards show graphs of your metrics in one place."
        emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create dashboard</Button>}
        actions={<>
          <Button disabled={readOnly || !selected.length} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => {
            const names = selected.map((d) => d.DashboardName);
            confirm({
              title: names.length === 1 ? `Delete dashboard ${names[0]}?` : `Delete ${names.length} dashboards?`,
              body: names.length === 1 ? 'The dashboard is deleted. Its metrics and alarms aren\'t affected.' : <>These dashboards are deleted: {names.join(', ')}. Their metrics and alarms aren&apos;t affected.</>,
              onConfirm: async () => { await write('DeleteDashboards', { DashboardNames: names }, names.length === 1 ? `Deleted dashboard ${names[0]}` : `Deleted ${names.length} dashboards`); reload(); },
            });
          }}>Delete</Button>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create dashboard</Button>
        </>}
        columns={[
          { id: 'name', header: 'Name', sortingField: 'DashboardName', cell: (d) => <LinkTo to={dashboardHref(d.DashboardName)}>{d.DashboardName}</LinkTo> },
          { id: 'modified', header: 'Last updated', sortingField: 'LastModified', cell: (d) => formatDateTime(d.LastModified) },
          { id: 'size', header: 'Size', sortingField: 'Size', cell: (d) => formatBytes(d.Size) },
        ]}
      />
      {creating && <CreateDashboardModal instance={instance} existing={dashboards.data?.map((d) => d.DashboardName) ?? []} onClose={() => setCreating(false)} />}
    </>
  );
}

function CreateDashboardModal({ instance, existing, onClose }: { instance: Instance; existing: string[]; onClose(): void }) {
  const navigate = useNavigate();
  const { readAll, write } = useService(instance, 'cloudwatch');
  const [name, setName] = useState('');
  const [start, setStart] = useState<'sample' | 'empty'>('sample');
  const nameError = !name ? undefined : !DASHBOARD_NAME.test(name) ? 'Letters, numbers, hyphens and underscores, up to 255 characters.' : existing.includes(name) ? 'A dashboard with this name already exists.' : undefined;
  return (
    <FormModal title="Create dashboard" submitLabel="Create dashboard" disabled={!name || Boolean(nameError)} onClose={onClose}
      onSubmit={async () => {
        let body = JSON.stringify({ widgets: [] });
        if (start === 'sample') {
          const ms = await readAll<Metric>('ListMetrics', {}, 'Metrics').catch(() => []);
          body = sampleDashboard(ms.find((m) => !m.Namespace.startsWith('AWS/')) ?? ms[0]);
        }
        const r = await write<{ DashboardValidationMessages?: Array<{ Message?: string }> }>('PutDashboard', { DashboardName: name, DashboardBody: body }, `Created dashboard ${name}`);
        if (r.DashboardValidationMessages?.length) throw new Error(r.DashboardValidationMessages.map((x) => x.Message).join(' '));
        navigate(dashboardHref(name));
      }}>
      <FormField label="Dashboard name" errorText={nameError}>
        <Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired placeholder="my-service" />
      </FormField>
      <FormField label="Start with">
        <RadioGroup value={start} onChange={(e) => setStart(e.detail.value as 'sample' | 'empty')} items={[
          { value: 'sample', label: 'A sample metric widget', description: 'Graphs one of your metrics, with a text widget next to it.' },
          { value: 'empty', label: 'An empty dashboard', description: 'Add widgets by editing the source.' },
        ]} />
      </FormField>
    </FormModal>
  );
}

function parseBody(body?: string): { widgets: Widget[]; error?: string } {
  if (!body) return { widgets: [] };
  try {
    const v = JSON.parse(body) as { widgets?: Widget[] };
    return { widgets: Array.isArray(v.widgets) ? v.widgets : [] };
  } catch (e) {
    return { widgets: [], error: (e as Error).message };
  }
}

function DashboardDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'cloudwatch');
  const dash = useAsync(() => read<{ DashboardBody?: string; DashboardArn?: string }>('GetDashboard', { DashboardName: name }), [read, name]);
  const [tab, setTab] = useState('widgets');
  const [editing, setEditing] = useState<string>();
  const [confirmNode, confirm] = useConfirm();
  const range = useTimeRange('dashboard');
  const parsed = useMemo(() => parseBody(dash.data?.DashboardBody), [dash.data]);
  const widgets = useMemo(() => [...parsed.widgets].sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0)), [parsed.widgets]);
  const pretty = useMemo(() => {
    try { return JSON.stringify(JSON.parse(dash.data?.DashboardBody ?? '{}'), null, 2); } catch { return dash.data?.DashboardBody ?? ''; }
  }, [dash.data]);
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Dashboards', href: `${BASE}/dashboards` }, { text: name, href: dashboardHref(name) }]} title={name}
      actions={dash.data && <>
        <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => confirm({
          title: `Delete dashboard ${name}?`, body: 'The dashboard is deleted. Its metrics and alarms aren\'t affected.',
          onConfirm: async () => { await write('DeleteDashboards', { DashboardNames: [name] }, `Deleted dashboard ${name}`); navigate(`${BASE}/dashboards`); },
        })}>Delete</Button>
        <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setEditing(pretty)}>Edit source</Button>
      </>} />}>
      {confirmNode}
      {dash.error ? <ErrorAlert error={dash.error} onRetry={dash.reload} header="Couldn't load the dashboard" /> : !dash.data ? <StatusIndicator type="loading">Loading dashboard</StatusIndicator> : (
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={readOnly} />
          <Tabs activeTabId={tab} onChange={(e) => setTab(e.detail.activeTabId)} tabs={[
            {
              id: 'widgets', label: 'Widgets', content: (
                <SpaceBetween size="m">
                  <Header variant="h2" actions={range.controls} counter={`(${widgets.length})`}>Widgets</Header>
                  {parsed.error && <Alert type="error" header="The dashboard body isn't valid JSON">{parsed.error}</Alert>}
                  {!widgets.length ? (
                    <Container><EmptyState title="No widgets" action={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setEditing(pretty)}>Edit source</Button>}>Add widgets to the dashboard body.</EmptyState></Container>
                  ) : (
                    <Grid gridDefinition={widgets.map((w) => ({ colspan: { default: 12, m: Math.min(12, Math.max(2, Math.round((w.width ?? 6) / 2))) } }))}>
                      {widgets.map((w, i) => <WidgetView key={i} instance={instance} widget={w} range={range} />)}
                    </Grid>
                  )}
                </SpaceBetween>
              ),
            },
            { id: 'source', label: 'Source', content: <Container header={<Header variant="h2" description={dash.data.DashboardArn}>Dashboard body</Header>}><Code content={pretty} language="json" lineNumbers /></Container> },
          ]} />
          {editing !== undefined && (
            <FormModal size="large" title="Edit dashboard source" submitLabel="Update" disabled={!jsonIsObject(editing)} onClose={() => setEditing(undefined)}
              description={<>The body uses the CloudWatch dashboard body structure, with a <code>widgets</code> array.</>}
              onSubmit={async () => {
                const r = await write<{ DashboardValidationMessages?: Array<{ DataPath?: string; Message?: string }> }>('PutDashboard', { DashboardName: name, DashboardBody: JSON.stringify(JSON.parse(editing)) }, `Updated dashboard ${name}`);
                dash.reload();
                if (r.DashboardValidationMessages?.length) throw new Error(r.DashboardValidationMessages.map((x) => `${x.DataPath ?? ''} ${x.Message ?? ''}`.trim()).join('; '));
              }}>
              <JsonField label="Dashboard body" value={editing} onChange={setEditing} rows={24} />
            </FormModal>
          )}
        </SpaceBetween>
      )}
    </ContentLayout>
  );
}

function WidgetView({ instance, widget, range }: { instance: Instance; widget: Widget; range: ReturnType<typeof useTimeRange> }) {
  const props = widget.properties ?? {};
  const title = typeof props.title === 'string' ? props.title : undefined;
  const height = Math.max(160, (widget.height ?? 6) * 40);
  if (widget.type === 'metric') {
    const { queries, skipped } = widgetQueries(props);
    const single = props.view === 'singleValue';
    return (
      <Container fitHeight header={<Header variant="h3" description={skipped ? `${skipped} metric math expression${skipped === 1 ? '' : 's'} not shown` : undefined}>{title ?? (queries[0]?.metric.MetricName ?? 'Metric')}</Header>}>
        {queries.length
          ? <MetricChart instance={instance} queries={queries} start={range.start} end={range.end} period={range.period} height={height - 100} mode={single ? 'single' : 'line'} />
          : <EmptyState title="No metrics">This widget has no metrics that Emulator Console can graph.</EmptyState>}
      </Container>
    );
  }
  if (widget.type === 'text') {
    const md = typeof props.markdown === 'string' ? props.markdown : '';
    return (
      <Container fitHeight>
        <SpaceBetween size="xs">
          {md.split('\n').filter((l) => l.trim()).map((line, i) => {
            const h = /^(#{1,6})\s+(.*)$/.exec(line);
            if (h) return <Box key={i} variant={h[1].length === 1 ? 'h2' : 'h3'}>{h[2]}</Box>;
            return <Box key={i} variant="p">{line.replace(/^[-*]\s+/, '• ')}</Box>;
          })}
        </SpaceBetween>
      </Container>
    );
  }
  return (
    <Container fitHeight header={<Header variant="h3">{title ?? widget.type ?? 'Widget'}</Header>}>
      <Box color="text-body-secondary">Widgets of type {widget.type ?? 'unknown'} aren&apos;t rendered here. See the Source tab.</Box>
    </Container>
  );
}
