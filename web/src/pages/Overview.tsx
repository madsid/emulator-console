import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Cards from '@cloudscape-design/components/cards';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Grid from '@cloudscape-design/components/grid';
import Header from '@cloudscape-design/components/header';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import BarChart from '@cloudscape-design/components/bar-chart';
import Link from '@cloudscape-design/components/link';
import Badge from '@cloudscape-design/components/badge';
import type { CallSummary, InstanceInfo, InstanceStats } from '../../../src/shared/types';
import { Layout } from '../components/Layout';
import { Code, EmptyState, HttpStatus, InstanceStatus, InternalLink } from '../components/common';
import { ConnectModal } from '../components/ConnectModal';
import { useApp, useInventory } from '../lib/app-context';
import { api } from '../lib/api';
import { duration, formatNumber, formatTime, relativeTime } from '../lib/format';
import { useInterval, useNow } from '../lib/hooks';
import { CATEGORIES, POPULAR } from '../console/categories';
import { useFavorites, useRecentServices } from '../console/recents';

function useStats(instances: InstanceInfo[]) {
  const { onCall } = useApp();
  const [stats, setStats] = useState<Record<string, InstanceStats>>({});
  const ids = instances.map((i) => i.id).join(',');
  const dirty = useRef(true);
  const load = () => {
    if (!dirty.current) return;
    dirty.current = false;
    Promise.all(instances.map((i) => api.stats(i.id).then((s) => [i.id, s] as const).catch(() => undefined)))
      .then((all) => setStats(Object.fromEntries(all.filter((x): x is readonly [string, InstanceStats] => Boolean(x)))));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { dirty.current = true; load(); }, [ids]);
  useEffect(() => onCall(() => { dirty.current = true; }), [onCall]);
  useInterval(() => { load(); }, 2000);
  useInterval(() => { dirty.current = true; }, 30000); // refresh per-minute buckets as time moves
  return stats;
}

function Sparkline({ stats }: { stats?: InstanceStats }) {
  const series = useMemo(() => {
    const buckets = stats?.perMinute.slice(-15) ?? [];
    return [
      { title: 'OK', type: 'bar' as const, data: buckets.map((b) => ({ x: new Date(b.t), y: b.calls - b.errors })) },
      { title: 'Errors', type: 'bar' as const, data: buckets.map((b) => ({ x: new Date(b.t), y: b.errors })) },
    ];
  }, [stats]);
  if (!stats || stats.perMinute.slice(-15).every((b) => b.calls === 0)) {
    return <Box color="text-body-secondary" fontSize="body-s">No calls in the last 15 minutes</Box>;
  }
  const max = Math.max(1, ...(stats.perMinute.slice(-15).map((b) => b.calls)));
  return (
    <Box padding={{ top: 's' }}>
    <BarChart
      series={series}
      stackedBars
      yDomain={[0, max]}
      height={70}
      hideFilter
      hideLegend
      xScaleType="categorical"
      xTickFormatter={(d) => new Date(d).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })}
      ariaLabel="Calls per minute, last 15 minutes"
      i18nStrings={{ xTickFormatter: () => '' }}
      emphasizeBaselineAxis={false}
      empty={<Box>No calls</Box>}
    />
    </Box>
  );
}

function ServiceLinks({ ids, empty }: { ids: string[]; empty: string }) {
  const navigate = useNavigate();
  const { catalog } = useApp();
  const titles = new Map(catalog?.services.map((s) => [s.id, s.title]) ?? []);
  const known = ids.filter((id) => titles.has(id));
  if (known.length === 0) return <Box color="text-body-secondary">{empty}</Box>;
  return (
    <SpaceBetween size="xs">
      {known.map((id) => (
        <Link key={id} href={`/services/${id}`} onFollow={(e) => { e.preventDefault(); navigate(`/services/${id}`); }}>{titles.get(id)}</Link>
      ))}
    </SpaceBetween>
  );
}

function ConsoleWidgets() {
  const recent = useRecentServices();
  const [favorites] = useFavorites();
  const navigate = useNavigate();
  return (
    <Grid gridDefinition={[{ colspan: { default: 12, m: 4 } }, { colspan: { default: 12, m: 4 } }, { colspan: { default: 12, m: 4 } }]}>
      <Container fitHeight header={<Header variant="h2">Recently visited</Header>}
        footer={<Box textAlign="center"><Link href="/services" onFollow={(e) => { e.preventDefault(); navigate('/services'); }}>View all services</Link></Box>}>
        <ServiceLinks ids={recent.slice(0, 6)} empty="Services you open show up here." />
      </Container>
      <Container fitHeight header={<Header variant="h2" description="Star a service on its page to pin it">Favorites</Header>}>
        <ServiceLinks ids={favorites} empty="No favorites yet." />
      </Container>
      <Container fitHeight header={<Header variant="h2">Popular services</Header>}>
        <ServiceLinks ids={POPULAR.slice(0, 6)} empty="Loading" />
      </Container>
    </Grid>
  );
}

function ExploreByCategory() {
  const navigate = useNavigate();
  const { catalog } = useApp();
  const ids = new Set(catalog?.services.map((s) => s.id) ?? []);
  const titles = new Map(catalog?.services.map((s) => [s.id, s.title]) ?? []);
  const cats = CATEGORIES.map((c) => ({ ...c, services: c.services.filter((s) => ids.has(s)) })).filter((c) => c.services.length);
  return (
    <Container header={<Header variant="h2" description="Every service the emulator serves, grouped like the AWS console" actions={<Button onClick={() => navigate('/services')}>All services</Button>}>Explore services</Header>}>
      <ColumnLayout columns={4} variant="text-grid">
        {cats.map((c) => (
          <SpaceBetween key={c.id} size="xxs">
            <Box variant="h3">{c.title}</Box>
            {c.services.slice(0, 6).map((id) => (
              <Link key={id} href={`/services/${id}`} onFollow={(e) => { e.preventDefault(); navigate(`/services/${id}`); }}>{titles.get(id)}</Link>
            ))}
            {c.services.length > 6 && (
              <Link variant="secondary" href={`/services?category=${c.id}`} onFollow={(e) => { e.preventDefault(); navigate(`/services?category=${c.id}`); }}>{c.services.length - 6} more</Link>
            )}
          </SpaceBetween>
        ))}
      </ColumnLayout>
    </Container>
  );
}

function GettingStarted() {
  return (
    <Container header={<Header variant="h2" description="Emulator Console finds emulators automatically. It watches ~/.aws/emulator for running instances.">Get started</Header>}>
      <ColumnLayout columns={3} variant="text-grid">
        <SpaceBetween size="xs">
          <Box variant="h3">1. Start an emulator</Box>
          <Code language="sh" content="aws-emulator" />
          <Box variant="small">Run several on different ports (<code>aws-emulator -p 9300</code>), one per agent or test suite. Each one shows up here.</Box>
        </SpaceBetween>
        <SpaceBetween size="xs">
          <Box variant="h3">2. Route your SDK through Emulator Console</Box>
          <Code language="sh" content={'eval "$(emulator-console env)"'} />
          <Box variant="small">Points <code>AWS_ENDPOINT_URL</code> at the recording proxy so every call lands in the request log.</Box>
        </SpaceBetween>
        <SpaceBetween size="xs">
          <Box variant="h3">3. Run your code</Box>
          <Code language="sh" content={'export AWS_SDK_UA_APP_ID=agent-a\npytest'} />
          <Box variant="small">An app ID labels calls per agent or job. Then watch the <InternalLink to="/calls">request log</InternalLink>.</Box>
        </SpaceBetween>
      </ColumnLayout>
    </Container>
  );
}

function RecentProblems({ instanceId }: { instanceId: string }) {
  const { onCall, callsVersion } = useApp();
  const [items, setItems] = useState<CallSummary[]>([]);
  const navigate = useNavigate();
  useEffect(() => {
    api.calls({ instanceId, status: 'error', limit: 8, source: 'proxy' }).then((r) => setItems(r.calls)).catch(() => undefined);
  }, [instanceId, callsVersion]);
  useEffect(() => onCall((c) => {
    if (c.instanceId === instanceId && (c.status >= 400 || c.status === 0) && c.source === 'proxy') setItems((prev) => [c, ...prev].slice(0, 8));
  }), [onCall, instanceId]);
  return (
    <Table
      variant="container"
      header={<Header variant="h2" counter={items.length ? `(${items.length})` : undefined} actions={<Button onClick={() => navigate('/calls?status=error')}>View all errors</Button>}
        description="Most recent failed calls from your code">Recent errors</Header>}
      items={items}
      trackBy="id"
      onRowClick={(e) => navigate(`/calls?call=${e.detail.item.id}`)}
      empty={<EmptyState title="No errors">Failed calls and 501 Not Implemented responses show up here.</EmptyState>}
      columnDefinitions={[
        { id: 'time', header: 'Time', cell: (c) => <span className="es-nowrap">{formatTime(c.ts)}</span>, width: 120 },
        { id: 'op', header: 'Operation', cell: (c) => <Link href={`/calls?call=${c.id}`} onFollow={(e) => { e.preventDefault(); navigate(`/calls?call=${c.id}`); }}>{c.service}.{c.operation ?? c.path}</Link> },
        { id: 'status', header: 'Status', cell: (c) => <HttpStatus status={c.status} errorCode={c.errorCode} /> },
      ]}
    />
  );
}

function ResourceSummary({ instanceId }: { instanceId: string }) {
  const { snapshot, loading, rescan } = useInventory(instanceId);
  const { catalog } = useApp();
  const navigate = useNavigate();
  const titles = useMemo(() => new Map(catalog?.services.map((s) => [s.id, s.title]) ?? []), [catalog]);
  const nonEmpty = snapshot?.services.filter((s) => s.total > 0) ?? [];
  const total = nonEmpty.reduce((a, s) => a + s.total, 0);
  return (
    <Table
      variant="container"
      loading={loading && !snapshot}
      loadingText="Scanning every service"
      header={
        <Header variant="h2" counter={snapshot ? `(${formatNumber(total)})` : undefined}
          description={snapshot ? `Resources your code created · scanned ${relativeTime(snapshot.scannedAt)} in ${snapshot.durationMs} ms` : 'Resources your code created'}
          actions={<SpaceBetween direction="horizontal" size="xs"><Button iconName="refresh" ariaLabel="Rescan" loading={loading} onClick={() => void rescan()} /><Button onClick={() => navigate('/services')}>All services</Button></SpaceBetween>}>
          Resources
        </Header>
      }
      items={nonEmpty.slice(0, 10)}
      trackBy="service"
      onRowClick={(e) => navigate(`/services/${e.detail.item.service}`)}
      empty={<EmptyState title="No resources yet">Built-in resources of a fresh emulator (default VPC, managed policies…) are not counted.</EmptyState>}
      columnDefinitions={[
        { id: 'svc', header: 'Service', cell: (s) => <Link href={`/services/${s.service}`} onFollow={(e) => { e.preventDefault(); navigate(`/services/${s.service}`); }}>{titles.get(s.service) ?? s.service}</Link> },
        { id: 'detail', header: 'Breakdown', cell: (s) => s.items.filter((i) => i.count - i.builtIn > 0).map((i) => `${i.operation.replace(/^(List|Describe)/, '')} ${i.count - i.builtIn}`).join(' · ') },
        { id: 'n', header: 'Count', cell: (s) => <b>{formatNumber(s.total)}</b>, width: 90 },
      ]}
    />
  );
}

export function Overview() {
  const { instances, instance, setInstanceId, info } = useApp();
  const stats = useStats(instances);
  const now = useNow(5000);
  const [connect, setConnect] = useState<InstanceInfo>();
  const navigate = useNavigate();
  const visible = instances.filter((i) => i.status !== 'stopped' || stats[i.id]?.calls);

  return (
    <Layout>
      <ContentLayout
        header={
          <Header variant="h1" description="Manage your emulators' resources like in the AWS console, and see what your code called and what broke.">
            Console home
          </Header>
        }
      >
        <SpaceBetween size="l">
          {instances.length === 0 && <GettingStarted />}
          <ConsoleWidgets />
          {instances.length > 0 && (
            <Cards
              items={visible}
              trackBy="id"
              selectionType="single"
              selectedItems={instance ? [instance] : []}
              onSelectionChange={(e) => e.detail.selectedItems[0] && setInstanceId(e.detail.selectedItems[0].id)}
              ariaLabels={{ itemSelectionLabel: (_e, i) => `Select ${i.label}`, selectionGroupLabel: 'Selected emulator' }}
              cardsPerRow={[{ cards: 1 }, { minWidth: 700, cards: 2 }, { minWidth: 1200, cards: 3 }]}
              header={<Header variant="h2" counter={`(${visible.length})`} description="Select one to see its calls, resources and readiness. Each card is one emulator: one agent, test suite or branch."
                actions={<Button onClick={() => navigate('/instances')}>Manage</Button>}>Emulators</Header>}
              cardDefinition={{
                header: (i) => (
                  <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                    <span>{i.label}</span>
                    {i.restartCount > 0 && <Badge color="blue">restarted {i.restartCount}×</Badge>}
                  </SpaceBetween>
                ),
                sections: [
                  {
                    id: 'kv',
                    content: (i) => {
                      const s = stats[i.id];
                      const errRate = s && s.calls ? Math.round((s.errors / s.calls) * 1000) / 10 : 0;
                      return (
                        <KeyValuePairs
                          columns={3}
                          items={[
                            { label: 'Status', value: <InstanceStatus status={i.status} /> },
                            { label: 'Up for', value: i.status === 'running' ? duration(i.epochStartedAt, now) : '—' },
                            { label: 'Last call', value: relativeTime(s?.lastCallAt, now) },
                            { label: 'Calls', value: formatNumber(s?.calls ?? 0) },
                            { label: 'Error rate', value: s?.calls ? <StatusIndicator type={errRate > 10 ? 'error' : errRate > 0 ? 'warning' : 'success'}>{errRate}%</StatusIndicator> : '—' },
                            { label: 'Not implemented', value: s?.notImplemented ? <StatusIndicator type="warning">{s.notImplemented}</StatusIndicator> : '0' },
                          ]}
                        />
                      );
                    },
                  },
                  { id: 'chart', header: 'Calls per minute', content: (i) => <Sparkline stats={stats[i.id]} /> },
                  {
                    id: 'endpoint',
                    content: (i) => (
                      <SpaceBetween size="xxs">
                        <Box variant="small">Proxy <span className="es-mono">{i.proxyEndpoint ?? (i.proxyError ? `unavailable: ${i.proxyError}` : 'starting…')}</span></Box>
                        <Box variant="small">Emulator <span className="es-mono">{i.endpoint}</span></Box>
                      </SpaceBetween>
                    ),
                  },
                  { id: 'actions', content: (i) => <Button iconName="script" onClick={() => setConnect(i)} disabled={i.status === 'stopped'}>Connect your SDK</Button> },
                ],
              }}
            />
          )}
          {instance && instance.status === 'running' && (
            <Grid gridDefinition={[{ colspan: { default: 12, l: 6 } }, { colspan: { default: 12, l: 6 } }]}>
              <RecentProblems instanceId={instance.id} />
              <ResourceSummary instanceId={instance.id} />
            </Grid>
          )}
          <ExploreByCategory />
          {info && (
            <Box variant="small" color="text-body-secondary" textAlign="center">
              Service catalog from AWS Emulator {info.catalog.emulatorVersion ?? ''} · {formatNumber(info.catalog.services)} services · {formatNumber(info.catalog.operations)} operations.
              {' '}Emulator Console is an independent open-source project, not affiliated with Amazon Web Services.
            </Box>
          )}
        </SpaceBetween>
      </ContentLayout>
      {connect && <ConnectModal instance={connect} onClose={() => setConnect(undefined)} />}
    </Layout>
  );
}
