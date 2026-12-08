import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Modal from '@cloudscape-design/components/modal';
import SegmentedControl from '@cloudscape-design/components/segmented-control';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator, { type StatusIndicatorProps } from '@cloudscape-design/components/status-indicator';
import Tabs from '@cloudscape-design/components/tabs';
import Textarea from '@cloudscape-design/components/textarea';
import Tiles from '@cloudscape-design/components/tiles';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, base64ToText } from './_shared';
import { ListTable, type ListColumn } from './_events';
import { Code, ErrorAlert, InternalLink, useConfirm } from '../components/common';
import { useAsync, useInterval } from '../lib/hooks';
import { formatBytes, formatDateTime, formatNumber } from '../lib/format';

type Instance = ServiceViewProps['instance'];
type Write = ReturnType<typeof useService>['write'];
type PageProps = Omit<ServiceViewProps, 'subpath'>;

interface StreamSummary {
  StreamName: string;
  StreamARN: string;
  StreamStatus: string;
  StreamModeDetails?: { StreamMode?: 'ON_DEMAND' | 'PROVISIONED' };
  RetentionPeriodHours?: number;
  StreamCreationTimestamp?: string;
  EncryptionType?: string;
  KeyId?: string;
  OpenShardCount?: number;
  ConsumerCount?: number;
  MaxRecordSizeInKiB?: number;
  EnhancedMonitoring?: Array<{ ShardLevelMetrics?: string[] }>;
}
interface Shard {
  ShardId: string;
  ParentShardId?: string;
  AdjacentParentShardId?: string;
  HashKeyRange: { StartingHashKey: string; EndingHashKey: string };
  SequenceNumberRange: { StartingSequenceNumber: string; EndingSequenceNumber?: string };
}
interface StreamRecord { SequenceNumber: string; ApproximateArrivalTimestamp?: string; Data?: string; PartitionKey: string; EncryptionType?: string }
interface Consumer { ConsumerName: string; ConsumerARN: string; ConsumerStatus: string; ConsumerCreationTimestamp?: string }

const STREAM_NAME = /^[a-zA-Z0-9_.-]{1,128}$/;
const ITERATOR_TYPES = [
  { value: 'TRIM_HORIZON', label: 'Trim horizon', description: 'Oldest record in the shard' },
  { value: 'LATEST', label: 'Latest', description: 'Only records added after now' },
  { value: 'AT_TIMESTAMP', label: 'At timestamp', description: 'Records from a point in time' },
  { value: 'AT_SEQUENCE_NUMBER', label: 'At sequence number' },
  { value: 'AFTER_SEQUENCE_NUMBER', label: 'After sequence number' },
];

function streamStatusType(s?: string): StatusIndicatorProps.Type {
  if (s === 'ACTIVE') return 'success';
  if (s === 'CREATING' || s === 'UPDATING') return 'in-progress';
  if (s === 'DELETING') return 'pending';
  return 'info';
}

function titleCase(s?: string) {
  if (!s) return '—';
  const t = s.replace(/_/g, ' ').toLowerCase();
  return t[0].toUpperCase() + t.slice(1);
}

function modeLabel(m?: string) {
  return m === 'ON_DEMAND' ? 'On-demand' : 'Provisioned';
}

function StreamStatus({ status }: { status?: string }) {
  return <StatusIndicator type={streamStatusType(status)}>{titleCase(status)}</StatusIndicator>;
}

function streamPath(name: string) {
  return `/services/kinesis/${encodeURIComponent(name)}`;
}

/** Blob output is UTF-8 text when printable, else "base64:<data>". */
function decodeData(data?: string): { text: string; binary: boolean; base64?: string } {
  if (data === undefined) return { text: '', binary: false };
  if (data.startsWith('base64:')) return { text: base64ToText(data.slice(7)), binary: true, base64: data.slice(7) };
  return { text: data, binary: false };
}

function textToBase64(text: string): string {
  return btoa(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join(''));
}

function asJson(text: string): string | undefined {
  const t = text.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return undefined;
  try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return undefined; }
}

export default function KinesisView({ instance, model, subpath }: ServiceViewProps) {
  const name = decodeURIComponent(subpath.split('/')[0] ?? '');
  if (!name) return <Streams instance={instance} model={model} />;
  if (name === 'create' && !subpath.includes('/')) return <CreateStream instance={instance} model={model} />;
  return <StreamDetail instance={instance} model={model} name={name} />;
}

// ---------- List ----------

function Streams({ instance, model }: PageProps) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'kinesis');
  const [selected, setSelected] = useState<StreamSummary[]>([]);
  const [putting, setPutting] = useState<string>();
  const [confirmNode, confirm] = useConfirm();
  const streams = useAsync(async () => {
    const out: StreamSummary[] = [];
    let token: string | undefined;
    for (let i = 0; i < 20; i++) {
      const r = await read<{ StreamSummaries?: StreamSummary[]; HasMoreStreams?: boolean; NextToken?: string }>('ListStreams', { NextToken: token });
      out.push(...(r.StreamSummaries ?? []));
      if (!r.HasMoreStreams || !r.NextToken) break;
      token = r.NextToken;
    }
    return Promise.all(out.map(async (s) => {
      const d = await read<{ StreamDescriptionSummary: StreamSummary }>('DescribeStreamSummary', { StreamName: s.StreamName }).catch(() => undefined);
      return d?.StreamDescriptionSummary ?? s;
    }));
  }, [read]);
  const busy = (streams.data ?? []).some((s) => s.StreamStatus !== 'ACTIVE');
  useInterval(() => { if (!streams.loading) streams.reload(); }, busy ? 2000 : null);
  const one = selected.length === 1 ? selected[0] : undefined;

  const columns: ListColumn<StreamSummary>[] = [
    { id: 'name', header: 'Data stream name', sortingField: 'StreamName', cell: (s) => <InternalLink to={streamPath(s.StreamName)}>{s.StreamName}</InternalLink> },
    { id: 'status', header: 'Status', sortingField: 'StreamStatus', cell: (s) => <StreamStatus status={s.StreamStatus} /> },
    { id: 'mode', header: 'Capacity mode', cell: (s) => modeLabel(s.StreamModeDetails?.StreamMode) },
    { id: 'shards', header: 'Open shards', cell: (s) => formatNumber(s.OpenShardCount) },
    { id: 'retention', header: 'Data retention', cell: (s) => (s.RetentionPeriodHours ? retentionText(s.RetentionPeriodHours) : '—') },
    { id: 'consumers', header: 'Consumers', cell: (s) => formatNumber(s.ConsumerCount ?? 0), hidden: true },
    { id: 'encryption', header: 'Encryption', cell: (s) => (s.EncryptionType === 'KMS' ? 'KMS' : 'Disabled'), hidden: true },
    { id: 'created', header: 'Creation time', sortingField: 'StreamCreationTimestamp', cell: (s) => formatDateTime(s.StreamCreationTimestamp) },
    { id: 'arn', header: 'ARN', cell: (s) => <span className="es-mono">{s.StreamARN}</span>, hidden: true },
  ];

  return (
    <ContentLayout header={<ServiceHeader model={model} description="Data streams in this emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ListTable<StreamSummary>
          prefsKey="kinesis.streams"
          title="Data streams"
          items={streams.data}
          loading={streams.loading}
          error={streams.error}
          onRefresh={streams.reload}
          trackBy="StreamARN"
          selectionType="single"
          selectedItems={selected}
          onSelectionChange={setSelected}
          filterPlaceholder="Find data streams"
          getText={(s) => `${s.StreamName} ${s.StreamStatus}`}
          columns={columns}
          emptyTitle="No data streams"
          emptyBody="Create one here or with aws kinesis create-stream."
          emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate('/services/kinesis/create')}>Create data stream</Button>}
          actions={
            <>
              <ButtonDropdown
                disabled={!one}
                items={[
                  { id: 'view', text: 'View details' },
                  { id: 'put', text: 'Put records', disabled: readOnly || one?.StreamStatus !== 'ACTIVE', disabledReason: readOnly ? READ_ONLY_HINT : 'The stream must be active' },
                  { id: 'delete', text: 'Delete', disabled: readOnly, disabledReason: READ_ONLY_HINT },
                ]}
                onItemClick={(e) => {
                  if (!one) return;
                  if (e.detail.id === 'view') navigate(streamPath(one.StreamName));
                  if (e.detail.id === 'put') setPutting(one.StreamName);
                  if (e.detail.id === 'delete') confirmDelete(confirm, write, one, () => { setSelected([]); streams.reload(); });
                }}
              >Actions</ButtonDropdown>
              <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate('/services/kinesis/create')}>Create data stream</Button>
            </>
          }
        />
        {putting && <PutRecordsModal stream={putting} write={write} onClose={() => setPutting(undefined)} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function retentionText(hours: number) {
  if (hours % 24 === 0) return `${hours / 24} day${hours === 24 ? '' : 's'}`;
  return `${hours} hours`;
}

function confirmDelete(confirm: ReturnType<typeof useConfirm>[1], write: Write, s: StreamSummary, done: () => void) {
  const consumers = s.ConsumerCount ?? 0;
  confirm({
    title: `Delete data stream ${s.StreamName}?`,
    body: consumers
      ? `The stream, its records and its ${consumers} registered consumer${consumers === 1 ? '' : 's'} are deleted.`
      : 'The stream and all of its records are deleted.',
    onConfirm: async () => {
      await write('DeleteStream', { StreamName: s.StreamName, EnforceConsumerDeletion: consumers > 0 ? true : undefined }, `Deleting data stream ${s.StreamName}`);
      done();
    },
  });
}

// ---------- Create ----------

function CreateStream({ instance, model }: PageProps) {
  const navigate = useNavigate();
  const { write, readOnly } = useService(instance, 'kinesis');
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'ON_DEMAND' | 'PROVISIONED'>('ON_DEMAND');
  const [shards, setShards] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const shardN = Number(shards);
  const nameError = name && !STREAM_NAME.test(name) ? 'Up to 128 characters: letters, numbers, hyphens, underscores and periods.' : undefined;
  const shardError = mode === 'PROVISIONED' && (!Number.isInteger(shardN) || shardN < 1 || shardN > 500) ? 'Whole number from 1 to 500.' : undefined;
  const valid = Boolean(name) && !nameError && !shardError;

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await write('CreateStream', { StreamName: name, StreamModeDetails: { StreamMode: mode }, ShardCount: mode === 'PROVISIONED' ? shardN : undefined }, `Creating data stream ${name}`);
      navigate(streamPath(name));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Create data stream', href: '/services/kinesis/create' }]} title="Create data stream" />}>
      <form onSubmit={(e) => { e.preventDefault(); if (valid) void submit(); }}>
        <Form errorText={error}
          actions={<SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" formAction="none" onClick={() => navigate('/services/kinesis')}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!valid || readOnly} disabledReason={readOnly ? READ_ONLY_HINT : undefined}>Create data stream</Button>
          </SpaceBetween>}>
          <SpaceBetween size="l">
            <ReadOnlyAlert readOnly={readOnly} />
            <Container header={<Header variant="h2">Data stream configuration</Header>}>
              <FormField label="Data stream name" errorText={nameError} constraintText="Up to 128 characters: letters, numbers, hyphens, underscores and periods.">
                <Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="my-stream" autoFocus ariaRequired />
              </FormField>
            </Container>
            <Container header={<Header variant="h2">Data stream capacity</Header>}>
              <SpaceBetween size="l">
                <FormField label="Capacity mode">
                  <Tiles value={mode} onChange={(e) => setMode(e.detail.value as 'ON_DEMAND' | 'PROVISIONED')} columns={2} items={[
                    { value: 'ON_DEMAND', label: 'On-demand', description: 'Scales automatically with traffic. Best for unpredictable workloads.' },
                    { value: 'PROVISIONED', label: 'Provisioned', description: 'You choose the number of shards. Each shard takes 1 MB/s in and 2 MB/s out.' },
                  ]} />
                </FormField>
                {mode === 'PROVISIONED' && (
                  <FormField label="Provisioned shards" errorText={shardError}
                    constraintText={!shardError ? `Write capacity ${shardN} MiB/s, ${formatNumber(shardN * 1000)} records/s. Read capacity ${shardN * 2} MiB/s.` : undefined}>
                    <Input type="number" value={shards} onChange={(e) => setShards(e.detail.value)} ariaLabel="Provisioned shards" />
                  </FormField>
                )}
              </SpaceBetween>
            </Container>
          </SpaceBetween>
        </Form>
      </form>
    </ContentLayout>
  );
}

// ---------- Detail ----------

function StreamDetail({ instance, model, name }: PageProps & { name: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { read, write, readOnly } = useService(instance, 'kinesis');
  const [confirmNode, confirm] = useConfirm();
  const [putting, setPutting] = useState(false);
  const summary = useAsync(async () => (await read<{ StreamDescriptionSummary: StreamSummary }>('DescribeStreamSummary', { StreamName: name })).StreamDescriptionSummary, [read, name]);
  const s = summary.data;
  const active = s?.StreamStatus === 'ACTIVE';
  useInterval(() => { if (!summary.loading) summary.reload(); }, s && !active ? 2000 : null);
  const tab = params.get('tab') ?? 'viewer';

  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: name, href: streamPath(name) }]} title={name}
        description={s ? <StreamStatus status={s.StreamStatus} /> : undefined}
        actions={<>
          <Button disabled={readOnly || !s} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => s && confirmDelete(confirm, write, s, () => navigate('/services/kinesis'))}>Delete</Button>
          <Button variant="primary" disabled={readOnly || !active} disabledReason={readOnly ? READ_ONLY_HINT : 'The stream must be active'} onClick={() => setPutting(true)}>Put records</Button>
        </>} />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        <ReadOnlyAlert readOnly={readOnly} />
        {summary.error && <ErrorAlert error={summary.error} onRetry={summary.reload} />}
        {s && (
          <Container header={<Header variant="h2" actions={<Button iconName="refresh" ariaLabel="Refresh stream summary" onClick={summary.reload} />}>Data stream summary</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'Status', value: <StreamStatus status={s.StreamStatus} /> },
              { label: 'Capacity mode', value: modeLabel(s.StreamModeDetails?.StreamMode) },
              { label: 'Open shards', value: formatNumber(s.OpenShardCount) },
              { label: 'Data retention period', value: s.RetentionPeriodHours ? retentionText(s.RetentionPeriodHours) : '—' },
              { label: 'ARN', value: <span className="es-mono">{s.StreamARN}</span> },
              { label: 'Creation time', value: formatDateTime(s.StreamCreationTimestamp) },
              { label: 'Encryption', value: s.EncryptionType === 'KMS' ? `KMS (${s.KeyId ?? 'key'})` : 'Disabled' },
              { label: 'Maximum record size', value: s.MaxRecordSizeInKiB ? formatBytes(s.MaxRecordSizeInKiB * 1024) : '1 MB' },
            ]} />
          </Container>
        )}
        {s && (
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            { id: 'viewer', label: 'Data viewer', content: <DataViewer instance={instance} stream={s} /> },
            { id: 'config', label: 'Configuration', content: <Configuration stream={s} write={write} readOnly={readOnly} onChanged={summary.reload} /> },
            { id: 'shards', label: 'Shards', content: <Shards instance={instance} stream={s} /> },
            { id: 'consumers', label: 'Enhanced fan-out', content: <Consumers instance={instance} stream={s} onChanged={summary.reload} /> },
          ]} />
        )}
        {putting && <PutRecordsModal stream={name} write={write} onClose={() => setPutting(false)} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function useShards(instance: Instance, stream: StreamSummary) {
  const { read } = useService(instance, 'kinesis');
  return useAsync(async () => {
    if (stream.StreamStatus === 'CREATING') return [] as Shard[];
    // ListShards rejects StreamName together with NextToken, so later pages pass only the token.
    const out: Shard[] = [];
    let input: Record<string, unknown> = { StreamName: stream.StreamName };
    for (let i = 0; i < 50; i++) {
      const r = await read<{ Shards?: Shard[]; NextToken?: string }>('ListShards', input);
      out.push(...(r.Shards ?? []));
      if (!r.NextToken) break;
      input = { NextToken: r.NextToken };
    }
    return out;
  }, [read, stream.StreamName, stream.StreamStatus]);
}

function Shards({ instance, stream }: { instance: Instance; stream: StreamSummary }) {
  const shards = useShards(instance, stream);
  const columns: ListColumn<Shard>[] = [
    { id: 'id', header: 'Shard ID', sortingField: 'ShardId', cell: (s) => <span className="es-mono">{s.ShardId}</span> },
    { id: 'status', header: 'Status', cell: (s) => (s.SequenceNumberRange.EndingSequenceNumber ? <StatusIndicator type="stopped">Closed</StatusIndicator> : <StatusIndicator type="success">Open</StatusIndicator>) },
    { id: 'parent', header: 'Parent shard', cell: (s) => (s.ParentShardId ? <span className="es-mono">{s.ParentShardId}{s.AdjacentParentShardId ? `, ${s.AdjacentParentShardId}` : ''}</span> : '—') },
    { id: 'start', header: 'Starting hash key', cell: (s) => <span className="es-mono">{s.HashKeyRange.StartingHashKey}</span> },
    { id: 'end', header: 'Ending hash key', cell: (s) => <span className="es-mono">{s.HashKeyRange.EndingHashKey}</span> },
    { id: 'seq', header: 'Starting sequence number', cell: (s) => <span className="es-mono">{s.SequenceNumberRange.StartingSequenceNumber}</span>, hidden: true },
    { id: 'endseq', header: 'Ending sequence number', cell: (s) => <span className="es-mono">{s.SequenceNumberRange.EndingSequenceNumber ?? '—'}</span>, hidden: true },
  ];
  return (
    <ListTable<Shard>
      prefsKey="kinesis.shards"
      title="Shards"
      description="Closed shards were split or merged; they keep their records until retention expires."
      items={shards.data}
      loading={shards.loading}
      error={shards.error}
      onRefresh={shards.reload}
      trackBy="ShardId"
      filterPlaceholder="Find shards"
      getText={(s) => s.ShardId}
      columns={columns}
      emptyTitle={stream.StreamStatus === 'CREATING' ? 'Stream is being created' : 'No shards'}
    />
  );
}

// ---------- Data viewer ----------

function DataViewer({ instance, stream }: { instance: Instance; stream: StreamSummary }) {
  const { read } = useService(instance, 'kinesis');
  const shards = useShards(instance, stream);
  const [shardId, setShardId] = useState('');
  const [iteratorType, setIteratorType] = useState('TRIM_HORIZON');
  const [timestamp, setTimestamp] = useState('');
  const [sequence, setSequence] = useState('');
  const [records, setRecords] = useState<StreamRecord[]>();
  const [next, setNext] = useState<string>();
  const [behind, setBehind] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [selected, setSelected] = useState<StreamRecord[]>([]);
  const shardList = shards.data ?? [];
  const shard = shardId || shardList.find((s) => !s.SequenceNumberRange.EndingSequenceNumber)?.ShardId || shardList[0]?.ShardId || '';
  const needsTs = iteratorType === 'AT_TIMESTAMP';
  const needsSeq = iteratorType.endsWith('SEQUENCE_NUMBER');
  const tsError = needsTs && timestamp && Number.isNaN(Date.parse(timestamp)) ? 'Use ISO 8601, for example 2024-05-01T12:00:00Z.' : undefined;
  const canGet = Boolean(shard) && stream.StreamStatus !== 'CREATING' && (!needsTs || (Boolean(timestamp) && !tsError)) && (!needsSeq || Boolean(sequence));

  const fetchPage = async (iterator: string, append: boolean) => {
    const r = await read<{ Records?: StreamRecord[]; NextShardIterator?: string; MillisBehindLatest?: number }>('GetRecords', { ShardIterator: iterator, Limit: 25 });
    setRecords((prev) => (append ? [...(prev ?? []), ...(r.Records ?? [])] : r.Records ?? []));
    setNext(r.NextShardIterator);
    setBehind(r.MillisBehindLatest);
  };

  const run = async (append: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      if (append && next) {
        await fetchPage(next, true);
      } else {
        const it = await read<{ ShardIterator: string }>('GetShardIterator', {
          StreamName: stream.StreamName, ShardId: shard, ShardIteratorType: iteratorType,
          Timestamp: needsTs ? new Date(timestamp).toISOString() : undefined,
          StartingSequenceNumber: needsSeq ? sequence : undefined,
        });
        setSelected([]);
        await fetchPage(it.ShardIterator, false);
      }
    } catch (e) { setError(e as Error); } finally { setBusy(false); }
  };

  const columns: ListColumn<StreamRecord>[] = [
    { id: 'seq', header: 'Sequence number', cell: (r) => <span className="es-mono">{r.SequenceNumber}</span>, width: 300 },
    { id: 'key', header: 'Partition key', sortingField: 'PartitionKey', cell: (r) => r.PartitionKey },
    { id: 'data', header: 'Data', cell: (r) => { const d = decodeData(r.Data); return <span className="es-truncate" title={d.text}>{d.binary ? <Box variant="span" color="text-body-secondary">(binary) </Box> : null}{d.text}</span>; } },
    { id: 'arrival', header: 'Approximate arrival', sortingField: 'ApproximateArrivalTimestamp', cell: (r) => formatDateTime(r.ApproximateArrivalTimestamp) },
  ];

  return (
    <SpaceBetween size="l">
      <Container header={<Header variant="h2" description="Reads records from one shard with GetShardIterator and GetRecords. Reading doesn't change the stream.">Data viewer</Header>}>
        <SpaceBetween size="m">
          <SpaceBetween direction="horizontal" size="m">
            <FormField label="Shard" errorText={shards.error?.message}>
              <Select selectedOption={shard ? { value: shard, label: shard } : null}
                options={shardList.map((s) => ({ value: s.ShardId, label: s.ShardId, description: s.SequenceNumberRange.EndingSequenceNumber ? 'Closed' : 'Open' }))}
                onChange={(e) => setShardId(e.detail.selectedOption.value ?? '')} statusType={shards.loading ? 'loading' : 'finished'} placeholder="Choose a shard" ariaLabel="Shard" />
            </FormField>
            <FormField label="Starting position">
              <Select selectedOption={ITERATOR_TYPES.find((t) => t.value === iteratorType) ?? null} options={ITERATOR_TYPES}
                onChange={(e) => setIteratorType(e.detail.selectedOption.value ?? 'TRIM_HORIZON')} ariaLabel="Starting position" />
            </FormField>
            {needsTs && (
              <FormField label="Start timestamp" errorText={tsError}>
                <Input value={timestamp} onChange={(e) => setTimestamp(e.detail.value)} placeholder="2024-05-01T12:00:00Z" ariaLabel="Start timestamp" />
              </FormField>
            )}
            {needsSeq && (
              <FormField label="Sequence number">
                <Input value={sequence} onChange={(e) => setSequence(e.detail.value.trim())} ariaLabel="Sequence number" />
              </FormField>
            )}
          </SpaceBetween>
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="primary" loading={busy && !records} disabled={!canGet} onClick={() => void run(false)}>Get records</Button>
            <Button disabled={!next || busy} loading={busy && Boolean(records)} onClick={() => void run(true)}>Next records</Button>
          </SpaceBetween>
          {error && <ErrorAlert header="Couldn't read records" error={error} />}
        </SpaceBetween>
      </Container>
      {records && (
        <ListTable<StreamRecord>
          prefsKey="kinesis.records"
          title="Records"
          description={behind !== undefined ? `${behind === 0 ? 'Caught up with the latest record.' : `${formatNumber(behind)} ms behind the latest record.`} Next records continues from where this read stopped.` : undefined}
          items={records}
          loading={busy}
          trackBy="SequenceNumber"
          selectionType="single"
          selectedItems={selected}
          onSelectionChange={setSelected}
          filterPlaceholder="Find records"
          getText={(r) => `${r.PartitionKey} ${r.SequenceNumber} ${decodeData(r.Data).text}`}
          columns={columns}
          emptyTitle="No records"
          emptyBody={iteratorType === 'LATEST' ? 'Only records put after the iterator was created appear. Put records, then choose Next records.' : 'No records in this range yet.'}
        />
      )}
      {selected.length === 1 && <RecordDetail record={selected[0]} />}
    </SpaceBetween>
  );
}

function RecordDetail({ record }: { record: StreamRecord }) {
  const d = decodeData(record.Data);
  const json = asJson(d.text);
  const [view, setView] = useState<'auto' | 'text' | 'base64'>('auto');
  const content = view === 'base64' ? d.base64 ?? textToBase64(d.text) : view === 'auto' && json ? json : d.text;
  return (
    <Container header={
      <Header variant="h2" actions={
        <SegmentedControl selectedId={view} onChange={(e) => setView(e.detail.selectedId as 'auto' | 'text' | 'base64')} label="Data format"
          options={[{ id: 'auto', text: json ? 'JSON' : 'Text' }, { id: 'text', text: 'Raw' }, { id: 'base64', text: 'Base64' }]} />
      }>
        Record {record.SequenceNumber}
      </Header>
    }>
      <SpaceBetween size="m">
        <KeyValuePairs columns={3} items={[
          { label: 'Partition key', value: record.PartitionKey },
          { label: 'Approximate arrival', value: formatDateTime(record.ApproximateArrivalTimestamp) },
          { label: 'Size', value: formatBytes(d.base64 ? Math.floor(d.base64.length * 3 / 4) : new TextEncoder().encode(d.text).length) },
        ]} />
        {d.binary && view !== 'base64' && <Alert type="info">This record isn't UTF-8 text. The decoded view may show replacement characters.</Alert>}
        <Code content={content} language={view === 'auto' && json ? 'json' : 'text'} label="Record data" />
      </SpaceBetween>
    </Container>
  );
}

// ---------- Configuration ----------

function Configuration({ stream, write, readOnly, onChanged }: { stream: StreamSummary; write: Write; readOnly: boolean; onChanged(): void }) {
  const [editing, setEditing] = useState<'retention' | 'capacity'>();
  const active = stream.StreamStatus === 'ACTIVE';
  const disabledReason = readOnly ? READ_ONLY_HINT : 'The stream must be active';
  return (
    <SpaceBetween size="l">
      <Container header={<Header variant="h2" actions={<Button disabled={readOnly || !active} disabledReason={disabledReason} onClick={() => setEditing('capacity')}>Edit</Button>}>Capacity</Header>}>
        <KeyValuePairs columns={3} items={[
          { label: 'Capacity mode', value: modeLabel(stream.StreamModeDetails?.StreamMode) },
          { label: 'Open shards', value: formatNumber(stream.OpenShardCount) },
          { label: 'Write capacity', value: stream.StreamModeDetails?.StreamMode === 'ON_DEMAND' ? 'Scales automatically' : `${stream.OpenShardCount ?? 0} MiB/s` },
        ]} />
      </Container>
      <Container header={<Header variant="h2" actions={<Button disabled={readOnly || !active} disabledReason={disabledReason} onClick={() => setEditing('retention')}>Edit</Button>}>Data retention</Header>}>
        <KeyValuePairs columns={3} items={[{ label: 'Data retention period', value: stream.RetentionPeriodHours ? retentionText(stream.RetentionPeriodHours) : '—' }]} />
      </Container>
      <Container header={<Header variant="h2">Encryption and monitoring</Header>}>
        <KeyValuePairs columns={3} items={[
          { label: 'Server-side encryption', value: stream.EncryptionType === 'KMS' ? 'Enabled' : 'Disabled' },
          { label: 'KMS key', value: stream.KeyId ?? '—' },
          { label: 'Shard-level metrics', value: stream.EnhancedMonitoring?.[0]?.ShardLevelMetrics?.length ? stream.EnhancedMonitoring[0].ShardLevelMetrics.join(', ') : 'Disabled' },
        ]} />
      </Container>
      {editing === 'retention' && <RetentionModal stream={stream} write={write} onClose={() => setEditing(undefined)} onDone={onChanged} />}
      {editing === 'capacity' && <CapacityModal stream={stream} write={write} onClose={() => setEditing(undefined)} onDone={onChanged} />}
    </SpaceBetween>
  );
}

function RetentionModal({ stream, write, onClose, onDone }: { stream: StreamSummary; write: Write; onClose(): void; onDone(): void }) {
  const current = stream.RetentionPeriodHours ?? 24;
  const [unit, setUnit] = useState<'hours' | 'days'>(current % 24 === 0 ? 'days' : 'hours');
  const [value, setValue] = useState(String(current % 24 === 0 ? current / 24 : current));
  const hours = unit === 'days' ? Number(value) * 24 : Number(value);
  const error = !Number.isInteger(hours) || hours < 24 || hours > 8760 ? 'From 24 hours (1 day) to 8,760 hours (365 days).' : undefined;
  return (
    <FormModal title="Edit data retention" submitLabel="Save changes" disabled={Boolean(error) || hours === current} onClose={onClose}
      description="Records older than the retention period are no longer readable."
      onSubmit={async () => {
        await write(hours > current ? 'IncreaseStreamRetentionPeriod' : 'DecreaseStreamRetentionPeriod', { StreamName: stream.StreamName, RetentionPeriodHours: hours }, `Retention set to ${retentionText(hours)}`);
        onDone();
      }}>
      <FormField label="Data retention period" errorText={error}>
        <SpaceBetween direction="horizontal" size="xs">
          <Input type="number" value={value} onChange={(e) => setValue(e.detail.value)} ariaLabel="Retention period" />
          <Select selectedOption={{ value: unit, label: unit === 'days' ? 'Days' : 'Hours' }} options={[{ value: 'hours', label: 'Hours' }, { value: 'days', label: 'Days' }]}
            onChange={(e) => setUnit(e.detail.selectedOption.value as 'hours' | 'days')} ariaLabel="Retention unit" />
        </SpaceBetween>
      </FormField>
    </FormModal>
  );
}

function CapacityModal({ stream, write, onClose, onDone }: { stream: StreamSummary; write: Write; onClose(): void; onDone(): void }) {
  const currentMode = stream.StreamModeDetails?.StreamMode ?? 'PROVISIONED';
  const [mode, setMode] = useState(currentMode);
  const [shards, setShards] = useState(String(stream.OpenShardCount ?? 1));
  const n = Number(shards);
  const current = stream.OpenShardCount ?? 1;
  const shardError = mode === 'PROVISIONED' && (!Number.isInteger(n) || n < 1 || n > current * 2 || n < Math.ceil(current / 2))
    ? `Whole number from ${Math.max(1, Math.ceil(current / 2))} to ${current * 2} (half to double the current count).` : undefined;
  const changed = mode !== currentMode || (mode === 'PROVISIONED' && n !== current);
  return (
    <FormModal title="Edit capacity" submitLabel="Save changes" disabled={!changed || Boolean(shardError)} onClose={onClose}
      onSubmit={async () => {
        if (mode !== currentMode) {
          await write('UpdateStreamMode', { StreamARN: stream.StreamARN, StreamModeDetails: { StreamMode: mode } }, `Switching to ${modeLabel(mode).toLowerCase()} mode`);
        } else {
          await write('UpdateShardCount', { StreamName: stream.StreamName, TargetShardCount: n, ScalingType: 'UNIFORM_SCALING' }, `Scaling to ${n} shards`);
        }
        onDone();
      }}>
      <FormField label="Capacity mode" description={mode !== currentMode ? 'Switching mode and changing shard count are separate updates.' : undefined}>
        <Tiles value={mode} onChange={(e) => setMode(e.detail.value as 'ON_DEMAND' | 'PROVISIONED')} columns={2} items={[
          { value: 'ON_DEMAND', label: 'On-demand' },
          { value: 'PROVISIONED', label: 'Provisioned' },
        ]} />
      </FormField>
      {mode === 'PROVISIONED' && currentMode === 'PROVISIONED' && (
        <FormField label="Provisioned shards" errorText={shardError} description={`Currently ${current} open shard${current === 1 ? '' : 's'}.`}>
          <Input type="number" value={shards} onChange={(e) => setShards(e.detail.value)} ariaLabel="Provisioned shards" />
        </FormField>
      )}
    </FormModal>
  );
}

// ---------- Consumers ----------

function Consumers({ instance, stream, onChanged }: { instance: Instance; stream: StreamSummary; onChanged(): void }) {
  const { readAll, write, readOnly } = useService(instance, 'kinesis');
  const [selected, setSelected] = useState<Consumer[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const consumers = useAsync(() => readAll<Consumer>('ListStreamConsumers', { StreamARN: stream.StreamARN }, 'Consumers', 'NextToken'), [readAll, stream.StreamARN]);
  const pending = (consumers.data ?? []).some((c) => c.ConsumerStatus !== 'ACTIVE');
  useInterval(() => { if (!consumers.loading) consumers.reload(); }, pending ? 2000 : null);
  const one = selected.length === 1 ? selected[0] : undefined;
  const columns: ListColumn<Consumer>[] = [
    { id: 'name', header: 'Consumer name', sortingField: 'ConsumerName', cell: (c) => c.ConsumerName },
    { id: 'status', header: 'Status', cell: (c) => <StreamStatus status={c.ConsumerStatus} /> },
    { id: 'created', header: 'Registration time', sortingField: 'ConsumerCreationTimestamp', cell: (c) => formatDateTime(c.ConsumerCreationTimestamp) },
    { id: 'arn', header: 'ARN', cell: (c) => <span className="es-mono">{c.ConsumerARN}</span> },
  ];
  return (
    <>
      {confirmNode}
      <ListTable<Consumer>
        prefsKey="kinesis.consumers"
        title="Consumers using enhanced fan-out"
        description="Each registered consumer gets its own 2 MB/s read throughput per shard."
        items={consumers.data}
        loading={consumers.loading}
        error={consumers.error}
        onRefresh={consumers.reload}
        trackBy="ConsumerARN"
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Find consumers"
        getText={(c) => c.ConsumerName}
        columns={columns}
        emptyTitle="No consumers"
        emptyBody="Register a consumer to read with SubscribeToShard."
        emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Register consumer</Button>}
        actions={<>
          <Button disabled={readOnly || !one} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => one && confirm({
            title: `Deregister consumer ${one.ConsumerName}?`,
            body: 'Applications using this consumer stop receiving records through it.',
            confirmLabel: 'Deregister',
            onConfirm: async () => { await write('DeregisterStreamConsumer', { ConsumerARN: one.ConsumerARN }, `Deregistered ${one.ConsumerName}`); setSelected([]); consumers.reload(); onChanged(); },
          })}>Deregister</Button>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Register consumer</Button>
        </>}
      />
      {creating && <RegisterConsumerModal stream={stream} write={write} onClose={() => setCreating(false)} onDone={() => { consumers.reload(); onChanged(); }} />}
    </>
  );
}

function RegisterConsumerModal({ stream, write, onClose, onDone }: { stream: StreamSummary; write: Write; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const error = name && !STREAM_NAME.test(name) ? 'Up to 128 characters: letters, numbers, hyphens, underscores and periods.' : undefined;
  return (
    <FormModal title="Register consumer" submitLabel="Register" disabled={!name || Boolean(error)} onClose={onClose}
      onSubmit={async () => { await write('RegisterStreamConsumer', { StreamARN: stream.StreamARN, ConsumerName: name }, `Registered consumer ${name}`); onDone(); }}>
      <FormField label="Consumer name" errorText={error}>
        <Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired />
      </FormField>
    </FormModal>
  );
}

// ---------- Put records ----------

function PutRecordsModal({ stream, write, onClose }: { stream: string; write: Write; onClose(): void }) {
  const [key, setKey] = useState('');
  const [data, setData] = useState('');
  const [explicitHash, setExplicitHash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState<Array<{ ShardId: string; SequenceNumber: string; key: string }>>([]);
  const keyError = key.length > 256 ? 'Up to 256 characters.' : undefined;
  const valid = Boolean(key) && !keyError && data.length > 0;

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await write<{ ShardId: string; SequenceNumber: string }>('PutRecord', { StreamName: stream, PartitionKey: key, Data: data, ExplicitHashKey: explicitHash || undefined });
      setSent((prev) => [{ ...r, key }, ...prev].slice(0, 10));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Modal visible size="large" onDismiss={onClose} header={`Put records into ${stream}`}
      footer={<Box float="right"><SpaceBetween direction="horizontal" size="xs">
        <Button variant="link" onClick={onClose}>{sent.length ? 'Done' : 'Cancel'}</Button>
        <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void submit()}>Put record</Button>
      </SpaceBetween></Box>}>
      <form onSubmit={(e) => { e.preventDefault(); if (valid) void submit(); }}>
        <Form errorText={error}>
          <SpaceBetween size="m">
            <Box color="text-body-secondary">Each record is written with PutRecord. Data is sent as UTF-8 text; prefix it with base64: to send raw bytes.</Box>
            <FormField label="Partition key" errorText={keyError} description="Records with the same key go to the same shard.">
              <Input value={key} onChange={(e) => setKey(e.detail.value)} placeholder="user-42" autoFocus ariaRequired />
            </FormField>
            <FormField label="Data" stretch>
              <Textarea value={data} onChange={(e) => setData(e.detail.value)} rows={6} placeholder='{"event": "click", "page": "/home"}' ariaLabel="Record data" spellcheck={false} />
            </FormField>
            <FormField label={<span>Explicit hash key <i>- optional</i></span>} description="Overrides the partition key hash to pick the shard.">
              <Input value={explicitHash} onChange={(e) => setExplicitHash(e.detail.value.trim())} ariaLabel="Explicit hash key" />
            </FormField>
            {sent.length > 0 && (
              <SpaceBetween size="xxs">
                <Box variant="h4">Records put</Box>
                {sent.map((r) => (
                  <Box key={r.SequenceNumber} fontSize="body-s">
                    <StatusIndicator type="success">{r.ShardId}</StatusIndicator> · key {r.key} · <span className="es-mono">{r.SequenceNumber}</span>
                  </Box>
                ))}
              </SpaceBetween>
            )}
          </SpaceBetween>
        </Form>
      </form>
    </Modal>
  );
}
