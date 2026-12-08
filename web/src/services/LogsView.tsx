import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ContentLayout from '@cloudscape-design/components/content-layout';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import Link from '@cloudscape-design/components/link';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable } from './_shared';
import { EmptyState, ErrorAlert, useConfirm } from '../components/common';
import { useAsync } from '../lib/hooks';
import { formatBytes, formatDateTime } from '../lib/format';

interface LogGroup { logGroupName: string; arn?: string; creationTime?: number; retentionInDays?: number; storedBytes?: number; metricFilterCount?: number }
interface LogStream { logStreamName: string; creationTime?: number; firstEventTimestamp?: number; lastEventTimestamp?: number; storedBytes?: number }
interface LogEvent { timestamp?: number; message?: string; ingestionTime?: number; logStreamName?: string; eventId?: string }

type Write = ReturnType<typeof useService>['write'];

const GROUP_NAME = /^[\w\-/.#]{1,512}$/;
const RETENTION = [1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653];
const BASE = '/services/cloudwatch-logs';
const groupHref = (g: string) => `${BASE}/group?name=${encodeURIComponent(g)}`;
const eventsHref = (g: string, s?: string) => `${BASE}/events?group=${encodeURIComponent(g)}${s ? `&stream=${encodeURIComponent(s)}` : ''}`;
const ms = (t?: number) => (t ? formatDateTime(new Date(t).toISOString()) : '—');

export default function LogsView({ instance, model, subpath }: ServiceViewProps) {
  const [params] = useSearchParams();
  const name = params.get('name');
  const group = params.get('group');
  if (subpath === 'group' && name) return <GroupDetail instance={instance} model={model} name={name} />;
  if (subpath === 'events' && group) return <Events instance={instance} model={model} group={group} stream={params.get('stream') ?? undefined} />;
  return <Groups instance={instance} model={model} subpath="" />;
}

function useNavLink() {
  const navigate = useNavigate();
  return (href: string, text: string) => <Link href={href} onFollow={(e) => { e.preventDefault(); navigate(href); }}><span className="es-mono">{text}</span></Link>;
}

function Groups({ instance, model }: ServiceViewProps) {
  const link = useNavLink();
  const { readAll, write, readOnly } = useService(instance, 'cloudwatch-logs');
  const groups = useAsync(() => readAll<LogGroup>('DescribeLogGroups', {}, 'logGroups', 'nextToken'), [readAll]);
  const [selected, setSelected] = useState<LogGroup[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  return (
    <ContentLayout header={<ServiceHeader model={model} description="Log groups, streams and events in this emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ResourceTable<LogGroup> variant="container" title="Log groups" items={groups.data} loading={groups.loading} error={groups.error} onRefresh={groups.reload}
          trackBy="logGroupName" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find log groups"
          getText={(g) => g.logGroupName}
          emptyTitle="No log groups" emptyBody="Log groups appear here when your code calls CreateLogGroup or PutLogEvents against the emulator."
          emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create log group</Button>}
          actions={<>
            <Button disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
              title: `Delete log group ${selected[0].logGroupName}?`, body: 'All streams and events in the group are permanently deleted.',
              onConfirm: async () => { await write('DeleteLogGroup', { logGroupName: selected[0].logGroupName }, `Deleted ${selected[0].logGroupName}`); setSelected([]); groups.reload(); },
            })}>Delete</Button>
            <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create log group</Button>
          </>}
          columns={[
            { id: 'name', header: 'Log group', sortingField: 'logGroupName', cell: (g) => link(groupHref(g.logGroupName), g.logGroupName) },
            { id: 'retention', header: 'Retention', cell: (g) => (g.retentionInDays ? `${g.retentionInDays} days` : 'Never expire') },
            { id: 'stored', header: 'Stored bytes', sortingField: 'storedBytes', cell: (g) => formatBytes(g.storedBytes) },
            { id: 'created', header: 'Created', sortingField: 'creationTime', cell: (g) => ms(g.creationTime) },
          ]} />
        {creating && <CreateGroupModal write={write} onClose={() => setCreating(false)} onDone={groups.reload} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function CreateGroupModal({ write, onClose, onDone }: { write: Write; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const [retention, setRetention] = useState<number>();
  const error = name && !GROUP_NAME.test(name) ? 'Letters, numbers and _-/.# only.' : undefined;
  const options = [{ value: '', label: 'Never expire' }, ...RETENTION.map((d) => ({ value: String(d), label: `${d} days` }))];
  return (
    <FormModal title="Create log group" submitLabel="Create" disabled={!name || Boolean(error)} onClose={onClose}
      onSubmit={async () => {
        await write('CreateLogGroup', { logGroupName: name }, `Created ${name}`);
        if (retention) await write('PutRetentionPolicy', { logGroupName: name, retentionInDays: retention });
        onDone();
      }}>
      <FormField label="Log group name" errorText={error}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="/myapp/api" autoFocus ariaRequired /></FormField>
      <FormField label="Retention">
        <Select selectedOption={options.find((o) => o.value === String(retention ?? '')) ?? options[0]} options={options} onChange={(e) => setRetention(e.detail.selectedOption.value ? Number(e.detail.selectedOption.value) : undefined)} />
      </FormField>
    </FormModal>
  );
}

function GroupDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const link = useNavLink();
  const { readAll, write, readOnly } = useService(instance, 'cloudwatch-logs');
  const [confirmNode, confirm] = useConfirm();
  const streams = useAsync(() => readAll<LogStream>('DescribeLogStreams', { logGroupName: name, orderBy: 'LastEventTime', descending: true }, 'logStreams', 'nextToken'), [readAll, name]);
  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: name, href: groupHref(name) }]} title={name}
        actions={<>
          <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => confirm({
            title: `Delete log group ${name}?`, body: 'All streams and events in the group are permanently deleted.',
            onConfirm: async () => { await write('DeleteLogGroup', { logGroupName: name }, `Deleted ${name}`); navigate(BASE); },
          })}>Delete</Button>
          <Button variant="primary" onClick={() => navigate(eventsHref(name))}>Search log group</Button>
        </>} />
    }>
      {confirmNode}
      <ResourceTable<LogStream> variant="container" title="Log streams" description="Most recent activity first." items={streams.data} loading={streams.loading} error={streams.error} onRefresh={streams.reload}
        trackBy="logStreamName" filterPlaceholder="Find log streams" getText={(s) => s.logStreamName}
        emptyTitle="No log streams" emptyBody="This group has no streams yet."
        columns={[
          { id: 'name', header: 'Log stream', sortingField: 'logStreamName', cell: (s) => link(eventsHref(name, s.logStreamName), s.logStreamName) },
          { id: 'last', header: 'Last event', sortingField: 'lastEventTimestamp', cell: (s) => ms(s.lastEventTimestamp) },
          { id: 'first', header: 'First event', sortingField: 'firstEventTimestamp', cell: (s) => ms(s.firstEventTimestamp) },
          { id: 'created', header: 'Created', sortingField: 'creationTime', cell: (s) => ms(s.creationTime) },
        ]} />
    </ContentLayout>
  );
}

const PAGE = 200;

function Events({ instance, model, group, stream }: Omit<ServiceViewProps, 'subpath'> & { group: string; stream?: string }) {
  const [params, setParams] = useSearchParams();
  const { read } = useService(instance, 'cloudwatch-logs');
  const pattern = params.get('filter') ?? '';
  const [draft, setDraft] = useState(pattern);
  const [events, setEvents] = useState<LogEvent[]>([]);
  const [token, setToken] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error>();
  const useFilter = Boolean(pattern) || !stream;

  const fetchPage = useCallback(async (next?: string) => {
    if (useFilter) {
      const r = await read<{ events?: LogEvent[]; nextToken?: string }>('FilterLogEvents', {
        logGroupName: group, logStreamNames: stream ? [stream] : undefined, filterPattern: pattern || undefined, limit: PAGE, nextToken: next,
      });
      return { items: r.events ?? [], next: r.events?.length ? r.nextToken : undefined };
    }
    const r = await read<{ events?: LogEvent[]; nextForwardToken?: string }>('GetLogEvents', {
      logGroupName: group, logStreamName: stream, startFromHead: true, limit: PAGE, nextToken: next,
    });
    // GetLogEvents returns the same forward token once the end of the stream is reached.
    return { items: r.events ?? [], next: r.events?.length && r.nextForwardToken !== next ? r.nextForwardToken : undefined };
  }, [read, group, stream, pattern, useFilter]);

  const load = useCallback(async (append: boolean) => {
    setLoading(true);
    setError(undefined);
    try {
      const page = await fetchPage(append ? token : undefined);
      setEvents((prev) => (append ? [...prev, ...page.items] : page.items));
      setToken(page.next);
    } catch (e) {
      setError(e as Error);
    } finally {
      setLoading(false);
    }
  }, [fetchPage, token]);

  // Reload from the start whenever the query changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(false); }, [fetchPage]);

  const apply = () => {
    const next = new URLSearchParams(params);
    if (draft.trim()) next.set('filter', draft.trim()); else next.delete('filter');
    setParams(next, { replace: true });
  };

  const trail = [{ text: group, href: groupHref(group) }, ...(stream ? [{ text: stream, href: eventsHref(group, stream) }] : [{ text: 'Search', href: eventsHref(group) }])];
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={trail} title={stream ?? `Search ${group}`} description={stream ? `Log stream in ${group}` : 'Events across all streams in this group'} />}>
      <Table
        variant="container"
        wrapLines
        items={events}
        loading={loading && events.length === 0}
        loadingText="Loading events"
        trackBy={(e) => e.eventId ?? `${e.logStreamName ?? ''}:${e.timestamp}:${e.ingestionTime}:${e.message?.slice(0, 40)}`}
        header={
          <Header variant="h2" counter={`(${events.length}${token ? '+' : ''})`} actions={<Button iconName="refresh" ariaLabel="Refresh" loading={loading} onClick={() => void load(false)} />}>Log events</Header>
        }
        filter={
          <form onSubmit={(e) => { e.preventDefault(); apply(); }}>
            <SpaceBetween direction="horizontal" size="xs">
              <div style={{ minWidth: 360 }}>
                <Input type="search" value={draft} onChange={(e) => setDraft(e.detail.value)} placeholder='Filter pattern, for example ERROR or { $.level = "error" }' ariaLabel="Filter pattern" />
              </div>
              <Button formAction="submit">Search</Button>
              {pattern && <Button variant="link" onClick={() => { setDraft(''); const next = new URLSearchParams(params); next.delete('filter'); setParams(next, { replace: true }); }}>Clear</Button>}
            </SpaceBetween>
          </form>
        }
        empty={error ? <ErrorAlert error={error} onRetry={() => void load(false)} /> : <EmptyState title="No events">{pattern ? 'No events match this filter pattern.' : 'Nothing has been logged yet.'}</EmptyState>}
        columnDefinitions={[
          { id: 'time', header: 'Timestamp', cell: (e) => <span className="es-mono">{ms(e.timestamp)}</span>, width: 200 },
          ...(stream ? [] : [{ id: 'stream', header: 'Log stream', cell: (e: LogEvent) => <span className="es-mono">{e.logStreamName ?? '—'}</span>, width: 200 }]),
          { id: 'message', header: 'Message', cell: (e) => <span className="es-mono" style={{ whiteSpace: 'pre-wrap' }}>{e.message}</span> },
        ]}
        footer={token || (error && events.length > 0) ? (
          <Box textAlign="center">
            {error && events.length > 0 ? <ErrorAlert error={error} onRetry={() => void load(true)} /> : <Button loading={loading} onClick={() => void load(true)}>Load more</Button>}
          </Box>
        ) : undefined}
      />
    </ContentLayout>
  );
}
