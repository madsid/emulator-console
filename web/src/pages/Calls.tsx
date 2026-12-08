import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import Header from '@cloudscape-design/components/header';
import SegmentedControl from '@cloudscape-design/components/segmented-control';
import Select, { type SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import SplitPanel from '@cloudscape-design/components/split-panel';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import TextFilter from '@cloudscape-design/components/text-filter';
import Toggle from '@cloudscape-design/components/toggle';
import TokenGroup from '@cloudscape-design/components/token-group';
import Badge from '@cloudscape-design/components/badge';
import CollectionPreferences from '@cloudscape-design/components/collection-preferences';
import type { CallQuery, CallSummary } from '../../../src/shared/types';
import { Layout } from '../components/Layout';
import { EmptyState, ErrorAlert, HttpStatus, useConfirm } from '../components/common';
import { useApp } from '../lib/app-context';
import { api } from '../lib/api';
import { formatBytes, formatMs, formatTime } from '../lib/format';
import { useLocalStorage } from '../lib/hooks';
import { CallDetailPanel } from './CallDetail';

const PAGE = 200;
const MAX_ROWS = 2000;

type StatusFilter = NonNullable<CallQuery['status']>;

function matches(c: CallSummary, q: CallQuery): boolean {
  if (q.instanceId && c.instanceId !== q.instanceId) return false;
  if (q.service && c.service !== q.service) return false;
  if (q.operation && c.operation !== q.operation) return false;
  if (q.source && q.source !== 'all' && c.source !== q.source) return false;
  switch (q.status) {
    case 'ok': if (!(c.status >= 200 && c.status < 400)) return false; break;
    case 'error': if (!(c.status >= 400 || c.status === 0)) return false; break;
    case '4xx': if (!(c.status >= 400 && c.status < 500)) return false; break;
    case '5xx': if (!(c.status >= 500 || c.status === 0)) return false; break;
    case '501': if (c.status !== 501) return false; break;
    default: break;
  }
  if (q.q) {
    const needle = q.q.toLowerCase();
    const hay = [c.service, c.operation, c.path, c.errorCode, c.errorMessage, c.client].filter(Boolean).join(' ').toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
}

export default function Calls() {
  const { instance, instances, onCall, catalog, callsVersion, notify } = useApp();
  const [params, setParams] = useSearchParams();
  const [scope, setScope] = useLocalStorage<'instance' | 'all'>('emulator-console.calls.scope', 'instance');
  const [source, setSource] = useLocalStorage<'all' | 'proxy' | 'console'>('emulator-console.calls.source', 'all');
  const [prefs, setPrefs] = useLocalStorage<{ visible: string[]; wrap: boolean }>('emulator-console.calls.prefs', { visible: ['time', 'client', 'op', 'status', 'duration', 'size'], wrap: false });
  const [live, setLive] = useState(true);
  const [text, setText] = useState(params.get('q') ?? '');
  const [debounced, setDebounced] = useState(text);
  const [calls, setCalls] = useState<CallSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<Error>();
  const [panelSize, setPanelSize] = useLocalStorage('emulator-console.calls.panel', 420);
  const [confirmNode, confirm] = useConfirm();
  const pending = useRef<CallSummary[]>([]);
  const loadSeq = useRef(0);

  const status = (params.get('status') as StatusFilter) ?? 'all';
  const service = params.get('service') ?? undefined;
  const operation = params.get('operation') ?? undefined;
  const selectedId = params.get('call') ? Number(params.get('call')) : undefined;

  useEffect(() => { const t = setTimeout(() => setDebounced(text), 250); return () => clearTimeout(t); }, [text]);

  const query = useMemo<CallQuery>(() => ({
    instanceId: scope === 'instance' ? instance?.id : undefined, status, service, operation, source, q: debounced || undefined,
  }), [scope, instance?.id, status, service, operation, source, debounced]);

  const setParam = useCallback((k: string, v?: string) => {
    setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  }, [setParams]);

  const load = useCallback(() => {
    setLoading(true);
    setError(undefined);
    pending.current = [];
    setBuffered(0);
    const seq = ++loadSeq.current; // ignore responses that arrive after a newer load started
    api.calls({ ...query, limit: PAGE })
      .then((r) => { if (seq === loadSeq.current) { setCalls(r.calls); setTotal(r.total); } })
      .catch((e) => { if (seq === loadSeq.current) setError(e); })
      .finally(() => { if (seq === loadSeq.current) setLoading(false); });
  }, [query]);

  const hasInstance = Boolean(instance);
  useEffect(() => { if (scope === 'all' || hasInstance) load(); }, [load, scope, hasInstance, callsVersion]);

  // Live updates: prepend matching calls, or buffer them while paused.
  const liveRef = useRef(live);
  liveRef.current = live;
  useEffect(() => onCall((c) => {
    if (!matches(c, query)) return;
    if (liveRef.current) {
      setCalls((prev) => [c, ...prev].slice(0, MAX_ROWS));
      setTotal((t) => t + 1);
    } else {
      pending.current.unshift(c);
      if (pending.current.length > MAX_ROWS) pending.current.length = MAX_ROWS;
      setBuffered(pending.current.length);
    }
  }), [onCall, query]);

  const resume = () => {
    setCalls((prev) => [...pending.current, ...prev].slice(0, MAX_ROWS));
    setTotal((t) => t + pending.current.length);
    pending.current = [];
    setBuffered(0);
    setLive(true);
  };

  const loadMore = () => {
    const last = calls[calls.length - 1];
    if (!last) return;
    setLoadingMore(true);
    api.calls({ ...query, limit: PAGE, beforeId: last.id }).then((r) => setCalls((prev) => [...prev, ...r.calls])).catch(setError).finally(() => setLoadingMore(false));
  };

  // j / k to move through calls.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA'].includes(t.tagName) || e.metaKey || e.ctrlKey) return;
      if (e.key !== 'j' && e.key !== 'k' && e.key !== 'Escape') return;
      if (e.key === 'Escape') { setParam('call'); return; }
      const idx = calls.findIndex((c) => c.id === selectedId);
      const next = e.key === 'j' ? calls[Math.min(calls.length - 1, idx + 1)] : calls[Math.max(0, idx - 1)];
      if (next) setParam('call', String(next.id));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [calls, selectedId, setParam]);

  const serviceOptions: SelectProps.Option[] = useMemo(() => [{ value: '', label: 'All services' }, ...(catalog?.services ?? []).map((s) => ({ value: s.id, label: s.title, description: s.id }))], [catalog]);
  const epochs = useMemo(() => new Map(instances.map((i) => [i.id, i.epoch])), [instances]);
  const labels = useMemo(() => new Map(instances.map((i) => [i.id, i.label])), [instances]);
  const selected = calls.find((c) => c.id === selectedId);

  const columns: TableProps.ColumnDefinition<CallSummary>[] = [
    { id: 'time', header: 'Time', cell: (c) => <span className="es-nowrap es-mono">{formatTime(c.ts)}</span>, width: 130 },
    { id: 'instance', header: 'Emulator', cell: (c) => labels.get(c.instanceId) ?? c.instanceId },
    { id: 'client', header: 'Client', cell: (c) => (c.source === 'console' ? <Badge>console</Badge> : c.client ?? '—'), width: 120 },
    {
      id: 'op', header: 'Operation', cell: (c) => (
        <SpaceBetween direction="horizontal" size="xxs">
          <span className="es-mono">{c.service ?? '?'}.{c.operation ?? `${c.method} ${c.path}`}</span>
          {(epochs.get(c.instanceId) ?? c.epoch) > c.epoch && <Badge color="grey">stale</Badge>}
        </SpaceBetween>
      ),
      width: 290,
    },
    { id: 'status', header: 'Status', cell: (c) => <HttpStatus status={c.status} errorCode={c.errorCode} />, width: 270 },
    { id: 'message', header: 'Error message', cell: (c) => <span className="es-truncate" title={c.errorMessage ?? ''}>{c.errorMessage ?? ''}</span>, width: 320 },
    { id: 'duration', header: 'Duration', cell: (c) => formatMs(c.durationMs), width: 110 },
    { id: 'size', header: 'Sent / received', cell: (c) => `${formatBytes(c.reqBytes)} / ${formatBytes(c.resBytes)}`, width: 140 },
    { id: 'path', header: 'HTTP', cell: (c) => <span className="es-mono">{c.method} {c.path}</span> },
  ];
  const showErrors = status === 'error' || status === '501';
  const visibleColumns = [
    ...(scope === 'all' && !prefs.visible.includes('instance') ? ['instance'] : []),
    ...prefs.visible,
  ].flatMap((id) => (id === 'status' && showErrors && !prefs.visible.includes('message') ? [id, 'message'] : [id]));
  const filtered = Boolean(debounced || status !== 'all' || service || operation || source !== 'all');
  const clearFilters = () => { setText(''); setSource('all'); setParams((p) => { const n = new URLSearchParams(p); for (const k of ['status', 'service', 'operation', 'q']) n.delete(k); return n; }, { replace: true }); };

  const exportMenu = (
    <ButtonDropdown
      items={[{ id: 'json', text: 'Export as JSON' }, { id: 'csv', text: 'Export as CSV' }, { id: 'clear', text: scope === 'instance' ? 'Clear this emulator\'s log' : 'Clear the whole log' }]}
      onItemClick={(e) => {
        if (e.detail.id === 'clear') {
          confirm({
            title: 'Clear request log?',
            typeToConfirm: scope === 'instance' ? undefined : 'clear',
            body: `This permanently deletes ${scope === 'instance' ? `all recorded calls for ${instance?.label}` : 'every recorded call for every emulator'}. Emulator state is not affected.`,
            confirmLabel: 'Clear log',
            onConfirm: async () => { await api.clearCalls(scope === 'instance' ? instance?.id : undefined); setCalls([]); setTotal(0); notify({ type: 'success', content: 'Request log cleared', autoDismissMs: 3000 }); },
          });
        } else {
          window.location.href = api.exportUrl(query, e.detail.id as 'json' | 'csv');
        }
      }}
    >Actions</ButtonDropdown>
  );

  return (
    <Layout
      contentType="table"
      splitPanelOpen={Boolean(selectedId)}
      onSplitPanelToggle={(open) => { if (!open) setParam('call'); }}
      splitPanelSize={panelSize}
      onSplitPanelResize={setPanelSize}
      splitPanel={selectedId ? (
        <SplitPanel header={selected ? `${selected.service ?? '?'}.${selected.operation ?? selected.path}` : `Call ${selectedId}`} closeBehavior="hide" hidePreferencesButton>
          <CallDetailPanel id={selectedId} />
        </SplitPanel>
      ) : undefined}
    >
      {confirmNode}
      <Table
        variant="full-page"
        stickyHeader
        resizableColumns
        wrapLines={prefs.wrap}
        loading={loading}
        loadingText="Loading calls"
        items={calls}
        trackBy="id"
        selectionType="single"
        selectedItems={selected ? [selected] : []}
        onSelectionChange={(e) => setParam('call', String(e.detail.selectedItems[0]?.id ?? ''))}
        onRowClick={(e) => setParam('call', String(e.detail.item.id))}
        ariaLabels={{ itemSelectionLabel: (_d, c) => `Call ${c.id}`, selectionGroupLabel: 'Calls', allItemsSelectionLabel: () => 'all' }}
        columnDefinitions={columns}
        columnDisplay={visibleColumns.map((id) => ({ id, visible: true }))}
        header={
          <Header
            variant="awsui-h1-sticky"
            counter={`(${total.toLocaleString()})`}
            description="Every API call your code sent through the Emulator Console proxy. Errors and 501 Not Implemented responses are highlighted."
            actions={
              <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                <Toggle checked={live} onChange={(e) => (e.detail.checked ? resume() : setLive(false))}>Live</Toggle>
                {buffered > 0 && <Button onClick={resume}>{buffered} new</Button>}
                <Button iconName="refresh" ariaLabel="Reload" onClick={load} />
                {exportMenu}
              </SpaceBetween>
            }
          >
            Request log
          </Header>
        }
        filter={
          <SpaceBetween direction="horizontal" size="s" alignItems="center">
            <div data-shortcut-filter style={{ minWidth: 220 }}>
              <TextFilter filteringText={text} filteringPlaceholder="Find calls" filteringAriaLabel="Filter calls by operation, error, path or client" countText={loading ? undefined : `${total.toLocaleString()} matches`} onChange={(e) => setText(e.detail.filteringText)} />
            </div>
            <SegmentedControl
              selectedId={status === 'all' || status === 'ok' || status === 'error' || status === '501' ? status : 'all'}
              onChange={(e) => setParam('status', e.detail.selectedId === 'all' ? undefined : e.detail.selectedId)}
              label="Status"
              options={[{ id: 'all', text: 'All' }, { id: 'ok', text: 'OK' }, { id: 'error', text: 'Errors' }, { id: '501', text: '501 only' }]}
            />
            <div style={{ minWidth: 170 }}>
              <Select
                selectedOption={serviceOptions.find((o) => o.value === (service ?? '')) ?? serviceOptions[0]}
                onChange={(e) => { setParam('service', e.detail.selectedOption.value || undefined); setParam('operation'); }}
                options={serviceOptions}
                filteringType="auto"
                ariaLabel="Service"
                virtualScroll
              />
            </div>
            <Select
              selectedOption={{ value: source, label: source === 'all' ? 'All sources' : source === 'proxy' ? 'Your code' : 'Console' }}
              onChange={(e) => setSource(e.detail.selectedOption.value as 'all' | 'proxy' | 'console')}
              options={[{ value: 'all', label: 'All sources' }, { value: 'proxy', label: 'Your code', description: 'Calls through the proxy' }, { value: 'console', label: 'Console', description: 'Calls made from Emulator Console' }]}
              ariaLabel="Source"
            />
            <Select
              selectedOption={{ value: scope, label: scope === 'instance' ? `Only ${instance?.label ?? 'this emulator'}` : 'All emulators' }}
              onChange={(e) => setScope(e.detail.selectedOption.value as 'instance' | 'all')}
              options={[{ value: 'instance', label: `Only ${instance?.label ?? 'this emulator'}` }, { value: 'all', label: 'All emulators' }]}
              ariaLabel="Emulator scope"
            />
            {operation && (
              <TokenGroup
                items={[{ label: `Operation = ${operation}`, dismissLabel: `Remove filter for ${operation}` }]}
                onDismiss={() => setParam('operation')}
              />
            )}
          </SpaceBetween>
        }
        preferences={
          <CollectionPreferences
            title="Preferences"
            confirmLabel="Apply"
            cancelLabel="Cancel"
            preferences={{ contentDisplay: columns.map((c) => ({ id: c.id!, visible: prefs.visible.includes(c.id!) })), wrapLines: prefs.wrap }}
            onConfirm={(e) => setPrefs({ visible: (e.detail.contentDisplay ?? []).filter((c) => c.visible).map((c) => c.id), wrap: Boolean(e.detail.wrapLines) })}
            contentDisplayPreference={{ title: 'Columns', options: columns.map((c) => ({ id: c.id!, label: String(c.header) })) }}
            wrapLinesPreference={{ label: 'Wrap lines' }}
          />
        }
        footer={calls.length >= PAGE && calls.length < total ? (
          <Box textAlign="center"><Button loading={loadingMore} onClick={loadMore}>Load older calls</Button></Box>
        ) : undefined}
        empty={error ? <ErrorAlert error={error} onRetry={load} /> : (
          <EmptyState title={filtered ? 'No matching calls' : 'No calls recorded yet'} action={filtered ? <Button onClick={clearFilters}>Clear filters</Button> : undefined}>
            {filtered
              ? 'No recorded calls match these filters.'
              : <>Point your code at the proxy (<code>{instance?.proxyEndpoint ?? 'see Connect on the overview'}</code>) and calls appear here live.</>}
          </EmptyState>
        )}
      />
    </Layout>
  );
}
