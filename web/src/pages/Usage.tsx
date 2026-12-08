import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import BarChart from '@cloudscape-design/components/bar-chart';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import Link from '@cloudscape-design/components/link';
import SegmentedControl from '@cloudscape-design/components/segmented-control';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import TextFilter from '@cloudscape-design/components/text-filter';
import { useCollection } from '@cloudscape-design/collection-hooks';
import { Layout } from '../components/Layout';
import { EmptyState, ErrorAlert, ExternalLink } from '../components/common';
import { useApp } from '../lib/app-context';
import { api, type Pricing } from '../lib/api';
import { formatBytes, formatMoney, formatMs, formatNumber } from '../lib/format';
import { useAsync, useLocalStorage } from '../lib/hooks';
import { useReportWindow, WindowControls, windowSince } from './_window';
import { byService, costRows, ruleKey, type Assumptions, type CostedRow } from './_cost';

function NumberField({ label, value, onChange, description, min = 0, step }: { label: string; value: number; onChange(v: number): void; description?: string; min?: number; step?: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const n = Number(text);
  const invalid = text.trim() === '' || !Number.isFinite(n) || n < min;
  return (
    <FormField label={label} description={description} errorText={invalid ? `Enter a number of at least ${min}` : undefined}>
      <Input
        type="number"
        inputMode="decimal"
        step={step}
        value={text}
        ariaLabel={label}
        onChange={(e) => {
          setText(e.detail.value);
          const v = Number(e.detail.value);
          if (e.detail.value.trim() !== '' && Number.isFinite(v) && v >= min) onChange(v);
        }}
      />
    </FormField>
  );
}

function Totals({ windowCost, runsPerMonth, transactions, currency }: { windowCost: number; runsPerMonth: number; transactions: number; currency: string }) {
  return (
    <ColumnLayout columns={3} variant="text-grid">
      <SpaceBetween size="xxs"><Box variant="awsui-key-label">This window</Box><Box variant="awsui-value-large">{formatMoney(windowCost, currency)}</Box></SpaceBetween>
      <SpaceBetween size="xxs"><Box variant="awsui-key-label">Projected per month</Box><Box variant="awsui-value-large">{formatMoney(windowCost * runsPerMonth, currency)}</Box><Box variant="small" color="text-body-secondary">× {formatNumber(runsPerMonth)} runs</Box></SpaceBetween>
      <SpaceBetween size="xxs"><Box variant="awsui-key-label">Per transaction</Box><Box variant="awsui-value-large">{formatMoney(transactions > 0 ? windowCost / transactions : 0, currency)}</Box><Box variant="small" color="text-body-secondary">÷ {formatNumber(transactions)} transactions</Box></SpaceBetween>
    </ColumnLayout>
  );
}

function PriceEditor({ pricing, prices, setPrices }: { pricing: Pricing; prices: Record<string, number>; setPrices(p: Record<string, number>): void }) {
  const rules = pricing.rules.map((r) => ({ ...r, key: ruleKey(r) }));
  const edited = rules.filter((r) => prices[r.key] !== undefined).length;
  return (
    <div id="unit-prices">
    <ExpandableSection
      variant="container"
      headerText="Unit prices"
      headerCounter={edited ? `(${edited} edited)` : undefined}
      headerDescription="Check these against current AWS pricing for your Region and adjust them. Edits are saved in this browser."
      headerActions={<Button disabled={!edited} onClick={() => setPrices({})}>Reset to defaults</Button>}
    >
      <Table
        variant="borderless"
        items={rules}
        trackBy="key"
        wrapLines
        columnDefinitions={[
          { id: 'svc', header: 'Service', cell: (r) => <span className="es-mono">{r.service}</span>, width: 160 },
          { id: 'label', header: 'Charge', cell: (r) => r.label },
          { id: 'ops', header: 'Operations', cell: (r) => <span className="es-mono">{r.match}</span> },
          {
            id: 'price', header: `Price (${pricing.currency})`, width: 230,
            cell: (r) => (
              <SpaceBetween direction="horizontal" size="xxs" alignItems="center">
                <div style={{ width: 110 }}>
                  <Input
                    type="number"
                    step={0.0001}
                    value={String(prices[r.key] ?? r.price)}
                    ariaLabel={`Price for ${r.label}`}
                    onChange={(e) => {
                      const v = Number(e.detail.value);
                      const next = { ...prices };
                      if (e.detail.value.trim() === '' || !Number.isFinite(v) || v < 0 || v === r.price) delete next[r.key];
                      else next[r.key] = v;
                      setPrices(next);
                    }}
                  />
                </div>
                <Box variant="small">per {formatNumber(r.pricePer)} {r.unit.replace(/-/g, ' ')}{r.pricePer === 1 ? '' : 's'}</Box>
              </SpaceBetween>
            ),
          },
        ]}
      />
    </ExpandableSection>
    </div>
  );
}

export default function Usage() {
  const { instance, onCall, callsVersion, catalog } = useApp();
  const navigate = useNavigate();
  const { win, setWin, scope, setScope } = useReportWindow('usage');
  const [tick, setTick] = useState(0);
  const [runsPerMonth, setRunsPerMonth] = useLocalStorage('emulator-console.usage.runs', 30);
  const [transactions, setTransactions] = useLocalStorage('emulator-console.usage.transactions', 1);
  const [assumptionsStored, setAssumptions] = useLocalStorage<Partial<Assumptions>>('emulator-console.usage.assumptions', {});
  const [prices, setPrices] = useLocalStorage<Record<string, number>>('emulator-console.usage.prices', {});
  const [chartMetric, setChartMetric] = useState<'cost' | 'calls'>('cost');
  const instanceId = scope === 'instance' ? instance?.id : undefined;

  const pricing = useAsync(() => api.pricing(), []);
  const usage = useAsync(
    () => api.usage({ instanceId, since: windowSince(win, instance) }),
    [instanceId, win, instance?.epochStartedAt, tick, callsVersion],
  );

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => onCall((c) => {
    if (c.source !== 'proxy' || (instanceId && c.instanceId !== instanceId)) return;
    // Throttle (not debounce) so steady traffic still refreshes every few seconds.
    if (timer.current === undefined) timer.current = setTimeout(() => { timer.current = undefined; setTick((t) => t + 1); }, 1500);
  }), [onCall, instanceId]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const assumptions: Assumptions | undefined = pricing.data ? { ...pricing.data.defaults, ...assumptionsStored } : undefined;
  const rows = useMemo<CostedRow[]>(() => (pricing.data && usage.data && assumptions ? costRows(usage.data.rows, pricing.data, assumptions, prices) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pricing.data, usage.data, prices, assumptions?.lambdaMemoryMb, assumptions?.lambdaDurationMs, assumptions?.sfnTransitionsPerExecution]);
  const services = useMemo(() => byService(rows), [rows]);
  const titles = useMemo(() => new Map(catalog?.services.map((s) => [s.id, s.title]) ?? []), [catalog]);
  const windowCost = rows.reduce((s, r) => s + r.cost, 0);
  const unpriced = services.filter((s) => !s.priced);
  const controlPlane = rows.filter((r) => r.pricing === 'control-plane');
  const currency = pricing.data?.currency ?? 'USD';

  const ops = useCollection(rows, {
    filtering: {
      filteringFunction: (r, t) => `${r.service}.${r.operation}`.toLowerCase().includes(t.toLowerCase()),
      empty: <EmptyState title="No calls in this window">Calls your code sends through the Emulator Console proxy are counted here.</EmptyState>,
      noMatch: <EmptyState title="No matches">No operation matches this filter.</EmptyState>,
    },
    sorting: { defaultState: { sortingColumn: { sortingField: 'cost' }, isDescending: true } },
  });

  const chartData = services.slice(0, 12);
  const svcLink = (id: string) => (
    <Link href={`/calls?service=${encodeURIComponent(id)}`} onFollow={(e) => { e.preventDefault(); navigate(`/calls?service=${encodeURIComponent(id)}`); }}>{titles.get(id) ?? id}</Link>
  );
  const loading = (usage.loading && !usage.data) || (pricing.loading && !pricing.data);
  const error = usage.error ?? pricing.error;

  return (
    <Layout>
      <ContentLayout
        header={
          <Header
            variant="h1"
            description="What your code's calls would cost on AWS, projected from the request log."
            actions={<WindowControls win={win} setWin={setWin} scope={scope} setScope={setScope} instance={instance} />}
          >
            Usage &amp; cost
          </Header>
        }
      >
        <SpaceBetween size="l">
          {error && <ErrorAlert error={error} onRetry={() => { usage.reload(); pricing.reload(); }} />}
          {pricing.data && (
            <Alert type="info" header={`Rough estimate: ${pricing.data.region} list prices as of ${pricing.data.asOf}`}>
              Request charges only; no free tier, storage or data transfer. Check <ExternalLink href="https://aws.amazon.com/pricing/">AWS pricing</ExternalLink> before relying on it, and adjust the <Link href="#unit-prices" onFollow={(e) => { e.preventDefault(); document.getElementById('unit-prices')?.scrollIntoView({ behavior: 'smooth' }); }}>unit prices</Link> below.
            </Alert>
          )}
          <Container header={<Header variant="h2" description="Failed calls are counted too. Storage, data transfer and free tiers are not included.">Estimated cost</Header>}>
            <SpaceBetween size="l">
              <Totals windowCost={windowCost} runsPerMonth={runsPerMonth} transactions={transactions} currency={currency} />
              <ColumnLayout columns={2}>
                <NumberField label="Runs per month" description="How often this window's workload happens" value={runsPerMonth} onChange={setRunsPerMonth} />
                <NumberField label="Transactions in this window" description="e.g. orders or requests handled" value={transactions} onChange={setTransactions} min={1} />
              </ColumnLayout>
              {assumptions && (
                <ExpandableSection headerText="Assumptions" headerDescription="Used where the request log can't tell, such as Lambda duration">
                  <ColumnLayout columns={3}>
                    <NumberField label="Lambda memory (MB)" value={assumptions.lambdaMemoryMb} min={128} onChange={(v) => setAssumptions({ ...assumptionsStored, lambdaMemoryMb: v })} />
                    <NumberField label="Lambda duration (ms)" description="Average per invocation" value={assumptions.lambdaDurationMs} min={1} onChange={(v) => setAssumptions({ ...assumptionsStored, lambdaDurationMs: v })} />
                    <NumberField label="Step Functions transitions" description="Per standard execution" value={assumptions.sfnTransitionsPerExecution} min={1} onChange={(v) => setAssumptions({ ...assumptionsStored, sfnTransitionsPerExecution: v })} />
                  </ColumnLayout>
                </ExpandableSection>
              )}
            </SpaceBetween>
          </Container>

          <Container
            header={
              <Header variant="h2" actions={
                <SegmentedControl label="Chart metric" selectedId={chartMetric} onChange={(e) => setChartMetric(e.detail.selectedId as 'cost' | 'calls')}
                  options={[{ id: 'cost', text: 'Cost' }, { id: 'calls', text: 'Calls' }]} />
              }>
                By service
              </Header>
            }
          >
            <BarChart
              series={[{
                title: chartMetric === 'cost' ? 'Estimated cost' : 'Calls',
                type: 'bar',
                data: chartData.map((s) => ({ x: titles.get(s.service) ?? s.service, y: chartMetric === 'cost' ? s.cost : s.calls })),
                valueFormatter: (v) => (chartMetric === 'cost' ? formatMoney(v, currency) : formatNumber(v)),
              }]}
              horizontalBars
              hideFilter
              hideLegend
              height={Math.max(120, chartData.length * 32)}
              xScaleType="categorical"
              yTickFormatter={(v) => (chartMetric === 'cost' ? formatMoney(v, currency) : formatNumber(v))}
              ariaLabel={`${chartMetric === 'cost' ? 'Estimated cost' : 'Calls'} by service`}
              statusType={loading ? 'loading' : 'finished'}
              empty={<EmptyState title="No calls in this window" />}
            />
            <Table
              variant="embedded"
              items={services}
              trackBy="service"
              loading={loading}
              loadingText="Loading usage"
              columnDefinitions={[
                { id: 'svc', header: 'Service', cell: (s) => svcLink(s.service) },
                { id: 'calls', header: 'Calls', cell: (s) => formatNumber(s.calls) },
                { id: 'bytes', header: 'Sent / received', cell: (s) => `${formatBytes(s.reqBytes)} / ${formatBytes(s.resBytes)}` },
                {
                  id: 'cost', header: 'Estimated cost', cell: (s) => (s.priced
                    ? <>{formatMoney(s.cost, currency)}{s.unpricedCalls ? <Box variant="small" color="text-body-secondary">{formatNumber(s.unpricedCalls)} calls not priced</Box> : null}</>
                    : <StatusIndicator type="info">Not priced</StatusIndicator>),
                },
              ]}
              empty={<EmptyState title="No calls in this window">Send traffic through the proxy, or pick a wider time window.</EmptyState>}
            />
          </Container>

          {(unpriced.length > 0 || controlPlane.length > 0) && (
            <Alert type="info" header="Not everything is priced">
              <SpaceBetween size="xxs">
                {unpriced.length > 0 && <span>No pricing rule matches the calls to {unpriced.map((s) => titles.get(s.service) ?? s.service).join(', ')}. Add rules in <code>catalog/pricing.json</code> to include them.</span>}
                {controlPlane.length > 0 && <span>API Gateway is charged per API request your users make; the {formatNumber(controlPlane.reduce((s, r) => s + r.calls, 0))} management calls here are not estimated.</span>}
              </SpaceBetween>
            </Alert>
          )}

          <Table
            {...ops.collectionProps}
            variant="container"
            items={ops.items}
            trackBy={(r) => `${r.service}.${r.operation}`}
            loading={loading}
            loadingText="Loading usage"
            wrapLines
            header={<Header variant="h2" counter={`(${ops.filteredItemsCount ?? 0})`}>By operation</Header>}
            filter={<div data-shortcut-filter><TextFilter {...ops.filterProps} filteringPlaceholder="Find operation" filteringAriaLabel="Filter operations" /></div>}
            columnDefinitions={[
              { id: 'op', header: 'Operation', sortingField: 'operation', cell: (r) => <span className="es-mono">{r.service}.{r.operation}</span> },
              { id: 'calls', header: 'Calls', sortingField: 'calls', cell: (r) => formatNumber(r.calls) },
              { id: 'errors', header: 'Errors', sortingField: 'errors', cell: (r) => (r.errors ? <StatusIndicator type="error">{r.errors}</StatusIndicator> : '0') },
              { id: 'avg', header: 'Avg / p95', sortingField: 'avgMs', cell: (r) => `${formatMs(r.avgMs)} / ${formatMs(r.p95Ms)}` },
              { id: 'bytes', header: 'Sent / received', sortingField: 'reqBytes', cell: (r) => `${formatBytes(r.reqBytes)} / ${formatBytes(r.resBytes)}` },
              {
                id: 'rule', header: 'Charged as', cell: (r) => (r.charges.length
                  ? r.charges.map((c) => <div key={c.ruleIndex}>{c.rule.label} <Box variant="small" display="inline" color="text-body-secondary">({formatNumber(Math.round(c.quantity * 1e6) / 1e6)} {c.rule.unit.replace(/-/g, ' ')})</Box></div>)
                  : <Box color="text-body-secondary">{r.pricing === 'control-plane' ? 'Not estimated: management call' : 'No pricing rule'}</Box>),
              },
              { id: 'cost', header: 'Cost', sortingField: 'cost', cell: (r) => (r.charges.length ? formatMoney(r.cost, currency) : '—') },
            ]}
          />

          {pricing.data && <PriceEditor pricing={pricing.data} prices={prices} setPrices={setPrices} />}
        </SpaceBetween>
      </ContentLayout>
    </Layout>
  );
}
