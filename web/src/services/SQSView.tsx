import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Checkbox from '@cloudscape-design/components/checkbox';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import Textarea from '@cloudscape-design/components/textarea';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable } from './_shared';
import { Code, EmptyState, ErrorAlert, JsonCode, useConfirm } from '../components/common';
import { useAsync } from '../lib/hooks';
import { formatDateTime, formatNumber, prettyBody } from '../lib/format';

interface Queue { url: string; name: string; attrs: Record<string, string> }
interface Message { MessageId: string; ReceiptHandle: string; Body?: string; Attributes?: Record<string, string>; MessageAttributes?: Record<string, { StringValue?: string; DataType: string }> }

const QUEUE_NAME = /^[a-zA-Z0-9_-]{1,80}$/;

function queueName(url: string) {
  return url.split('/').pop() ?? url;
}

function epochToIso(v?: string) {
  if (!v) return undefined;
  const n = Number(v);
  return new Date(n > 1e11 ? n : n * 1000).toISOString();
}

export default function SQSView({ instance, model, subpath }: ServiceViewProps) {
  const name = decodeURIComponent(subpath.split('/')[0] ?? '');
  return name ? <QueueDetail instance={instance} model={model} name={name} /> : <Queues instance={instance} model={model} subpath="" />;
}

function Queues({ instance, model }: ServiceViewProps) {
  const navigate = useNavigate();
  const { read, readAll, write, readOnly } = useService(instance, 'sqs');
  const [selected, setSelected] = useState<Queue[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const queues = useAsync(async () => {
    const urls = await readAll<string>('ListQueues', { MaxResults: 1000 }, 'QueueUrls');
    return Promise.all(urls.map(async (url) => {
      const r = await read<{ Attributes?: Record<string, string> }>('GetQueueAttributes', { QueueUrl: url, AttributeNames: ['All'] }).catch(() => ({ Attributes: {} }));
      return { url, name: queueName(url), attrs: r.Attributes ?? {} };
    }));
  }, [read, readAll]);
  const open = (q: Queue) => navigate(`/services/sqs/${encodeURIComponent(q.name)}`);

  return (
    <ContentLayout header={<ServiceHeader model={model} description="Queues and messages in this emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ResourceTable<Queue>
          variant="container"
          title="Queues"
          items={queues.data}
          loading={queues.loading}
          error={queues.error}
          onRefresh={queues.reload}
          trackBy="url"
          selectionType="single"
          selectedItems={selected}
          onSelectionChange={setSelected}
          filterPlaceholder="Find queues"
          getText={(q) => q.name}
          emptyTitle="No queues"
          emptyBody="Create a queue here or with aws sqs create-queue."
          emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create queue</Button>}
          actions={
            <>
              <Button disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
                title: `Delete queue ${selected[0].name}?`, body: 'The queue and every message in it are deleted.',
                onConfirm: async () => { await write('DeleteQueue', { QueueUrl: selected[0].url }, `Deleted queue ${selected[0].name}`); setSelected([]); queues.reload(); },
              })}>Delete</Button>
              <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create queue</Button>
            </>
          }
          columns={[
            { id: 'name', header: 'Name', sortingField: 'name', cell: (q) => <Link href={`/services/sqs/${encodeURIComponent(q.name)}`} onFollow={(e) => { e.preventDefault(); open(q); }}>{q.name}</Link> },
            { id: 'type', header: 'Type', cell: (q) => (q.attrs.FifoQueue === 'true' ? 'FIFO' : 'Standard') },
            { id: 'available', header: 'Messages available', cell: (q) => formatNumber(Number(q.attrs.ApproximateNumberOfMessages ?? 0)) },
            { id: 'inflight', header: 'In flight', cell: (q) => formatNumber(Number(q.attrs.ApproximateNumberOfMessagesNotVisible ?? 0)) },
            { id: 'delayed', header: 'Delayed', cell: (q) => formatNumber(Number(q.attrs.ApproximateNumberOfMessagesDelayed ?? 0)) },
            { id: 'created', header: 'Created', cell: (q) => formatDateTime(epochToIso(q.attrs.CreatedTimestamp)) },
          ]}
        />
        {creating && <CreateQueueModal write={write} onClose={() => setCreating(false)} onDone={queues.reload} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function CreateQueueModal({ write, onClose, onDone }: { write: ReturnType<typeof useService>['write']; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const [fifo, setFifo] = useState(false);
  const base = fifo ? name.replace(/\.fifo$/, '') : name;
  const full = fifo ? `${base}.fifo` : name;
  const error = name && !QUEUE_NAME.test(base) ? 'Up to 80 characters: letters, numbers, hyphens and underscores.' : undefined;
  return (
    <FormModal title="Create queue" submitLabel="Create queue" disabled={!name || Boolean(error)} onClose={onClose}
      onSubmit={async () => {
        await write('CreateQueue', { QueueName: full, Attributes: fifo ? { FifoQueue: 'true', ContentBasedDeduplication: 'true' } : undefined }, `Created queue ${full}`);
        onDone();
      }}>
      <FormField label="Queue name" errorText={error} constraintText={fifo ? `Will be created as ${full || '<name>.fifo'}` : undefined}>
        <Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="jobs" autoFocus ariaRequired />
      </FormField>
      <Checkbox checked={fifo} onChange={(e) => setFifo(e.detail.checked)} description="Exactly-once, ordered delivery. Content-based deduplication is turned on.">FIFO queue</Checkbox>
    </FormModal>
  );
}

function QueueDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'sqs');
  const [confirmNode, confirm] = useConfirm();
  const queue = useAsync(async () => {
    const { QueueUrl } = await read<{ QueueUrl: string }>('GetQueueUrl', { QueueName: name });
    const r = await read<{ Attributes?: Record<string, string> }>('GetQueueAttributes', { QueueUrl, AttributeNames: ['All'] });
    return { url: QueueUrl, name, attrs: r.Attributes ?? {} } satisfies Queue;
  }, [read, name]);
  const [messages, setMessages] = useState<Message[]>();
  const [polling, setPolling] = useState(false);
  const [pollError, setPollError] = useState<Error>();
  const [sending, setSending] = useState(false);
  const [selected, setSelected] = useState<Message[]>([]);
  const q = queue.data;
  const fifo = q?.attrs.FifoQueue === 'true';

  const poll = async () => {
    if (!q) return;
    setPolling(true);
    setPollError(undefined);
    try {
      // VisibilityTimeout 0 keeps messages visible to your consumers, so peeking doesn't change their behaviour
      // (it does increase ApproximateReceiveCount).
      const seen = new Map<string, Message>();
      for (let i = 0; i < 3; i++) {
        const r = await read<{ Messages?: Message[] }>('ReceiveMessage', { QueueUrl: q.url, MaxNumberOfMessages: 10, VisibilityTimeout: 0, WaitTimeSeconds: 0, MessageSystemAttributeNames: ['All'], MessageAttributeNames: ['All'] });
        for (const m of r.Messages ?? []) if (!seen.has(m.MessageId)) seen.set(m.MessageId, m);
        if (!r.Messages?.length) break;
      }
      setMessages([...seen.values()]);
      setSelected([]);
    } catch (e) {
      setPollError(e as Error);
    } finally {
      setPolling(false);
    }
  };

  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: name, href: `/services/sqs/${encodeURIComponent(name)}` }]} title={name} description={q?.url}
        actions={
          <>
            <Button disabled={readOnly || !q} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
              title: `Purge ${name}?`, body: 'Every message in the queue is deleted. The queue itself stays.', confirmLabel: 'Purge',
              onConfirm: async () => { await write('PurgeQueue', { QueueUrl: q!.url }, `Purged ${name}`); setMessages([]); queue.reload(); },
            })}>Purge</Button>
            <Button disabled={readOnly || !q} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
              title: `Delete queue ${name}?`, body: 'The queue and every message in it are deleted.',
              onConfirm: async () => { await write('DeleteQueue', { QueueUrl: q!.url }, `Deleted queue ${name}`); navigate('/services/sqs'); },
            })}>Delete</Button>
            <Button variant="primary" disabled={readOnly || !q} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => setSending(true)}>Send message</Button>
          </>
        } />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        <ReadOnlyAlert readOnly={readOnly} />
        {queue.error && <ErrorAlert error={queue.error} onRetry={queue.reload} />}
        {q && (
          <Container header={<Header variant="h2" actions={<Button iconName="refresh" ariaLabel="Refresh attributes" onClick={queue.reload} />}>Details</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'Type', value: fifo ? 'FIFO' : 'Standard' },
              { label: 'Messages available', value: formatNumber(Number(q.attrs.ApproximateNumberOfMessages ?? 0)) },
              { label: 'In flight', value: formatNumber(Number(q.attrs.ApproximateNumberOfMessagesNotVisible ?? 0)) },
              { label: 'Delayed', value: formatNumber(Number(q.attrs.ApproximateNumberOfMessagesDelayed ?? 0)) },
              { label: 'Visibility timeout', value: `${q.attrs.VisibilityTimeout ?? '30'} s` },
              { label: 'Retention', value: `${Math.round(Number(q.attrs.MessageRetentionPeriod ?? 345600) / 3600)} h` },
              { label: 'Dead-letter queue', value: q.attrs.RedrivePolicy ? JSON.parse(q.attrs.RedrivePolicy).deadLetterTargetArn?.split(':').pop() ?? 'Yes' : 'None' },
              { label: 'ARN', value: <span className="es-mono">{q.attrs.QueueArn}</span> },
            ]} />
            <ExpandableSection headerText="All attributes"><JsonCode value={q.attrs} /></ExpandableSection>
          </Container>
        )}
        <Table
          variant="container"
          items={messages ?? []}
          trackBy="MessageId"
          loading={polling && !messages}
          loadingText="Polling"
          selectionType="multi"
          selectedItems={selected}
          onSelectionChange={(e) => setSelected(e.detail.selectedItems)}
          ariaLabels={{ itemSelectionLabel: (_d, m) => `Select message ${m.MessageId}`, allItemsSelectionLabel: () => 'Select all messages', selectionGroupLabel: 'Messages' }}
          header={
            <Header variant="h2" counter={messages ? `(${messages.length})` : undefined}
              description="Peeks at up to 30 messages with a visibility timeout of 0, so they stay available to your consumers. Each peek counts as a receive."
              actions={
                <SpaceBetween direction="horizontal" size="xs">
                  <Button disabled={readOnly || selected.length === 0} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
                    title: `Delete ${selected.length} message${selected.length === 1 ? '' : 's'}?`, body: 'Deleted messages are gone for good.', confirmLabel: 'Delete',
                    onConfirm: async () => {
                      const r = await write<{ Failed?: Array<{ Message?: string; Code?: string }> }>('DeleteMessageBatch', { QueueUrl: q!.url, Entries: selected.map((m, i) => ({ Id: String(i), ReceiptHandle: m.ReceiptHandle })) });
                      if (r.Failed?.length) throw new Error(`${r.Failed.length} message(s) could not be deleted: ${r.Failed[0].Message ?? r.Failed[0].Code ?? 'unknown error'}`);
                      void poll();
                    },
                  })}>Delete</Button>
                  <Button variant="primary" loading={polling} disabled={!q} onClick={() => void poll()}>Poll for messages</Button>
                </SpaceBetween>
              }
            >
              Messages
            </Header>
          }
          columnDefinitions={[
            { id: 'id', header: 'Message ID', cell: (m) => <span className="es-mono">{m.MessageId}</span>, width: 300 },
            { id: 'body', header: 'Body', cell: (m) => <span className="es-truncate" title={m.Body}>{m.Body}</span> },
            { id: 'sent', header: 'Sent', cell: (m) => formatDateTime(epochToIso(m.Attributes?.SentTimestamp)) },
            { id: 'count', header: 'Receive count', cell: (m) => m.Attributes?.ApproximateReceiveCount ?? '—' },
            ...(fifo ? [{ id: 'group', header: 'Group', cell: (m: Message) => m.Attributes?.MessageGroupId ?? '—' }] : []),
          ]}
          empty={pollError ? <ErrorAlert error={pollError} onRetry={() => void poll()} /> : (
            <EmptyState title={messages ? 'No messages available' : 'Not polled yet'}>{messages ? 'The queue is empty, or every message is in flight.' : 'Poll to see what is waiting in the queue.'}</EmptyState>
          )}
        />
        {selected.length === 1 && (
          <Container header={<Header variant="h2">Message {selected[0].MessageId}</Header>}>
            <SpaceBetween size="m">
              <MessageBody body={selected[0].Body} />
              {selected[0].MessageAttributes && <ExpandableSection headerText="Message attributes"><JsonCode value={selected[0].MessageAttributes} /></ExpandableSection>}
              <ExpandableSection headerText="System attributes"><JsonCode value={selected[0].Attributes ?? {}} /></ExpandableSection>
            </SpaceBetween>
          </Container>
        )}
        {sending && q && <SendModal queue={q} fifo={fifo} write={write} onClose={() => setSending(false)} onDone={() => { queue.reload(); if (messages) void poll(); }} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function MessageBody({ body }: { body?: string }) {
  if (!body) return <Box color="text-body-secondary">Empty body</Box>;
  const p = prettyBody(body);
  return <Code content={p.text} language={p.language === 'text' ? 'text' : p.language} />;
}

function SendModal({ queue, fifo, write, onClose, onDone }: { queue: Queue; fifo: boolean; write: ReturnType<typeof useService>['write']; onClose(): void; onDone(): void }) {
  const [body, setBody] = useState('');
  const [group, setGroup] = useState('default');
  const [delay, setDelay] = useState('0');
  const delayN = Number(delay);
  const delayError = !Number.isInteger(delayN) || delayN < 0 || delayN > 900 ? 'Whole seconds from 0 to 900.' : undefined;
  return (
    <FormModal title={`Send message to ${queue.name}`} submitLabel="Send" disabled={!body || Boolean(delayError) || (fifo && !group)} onClose={onClose}
      onSubmit={async () => {
        await write('SendMessage', { QueueUrl: queue.url, MessageBody: body, DelaySeconds: fifo ? undefined : delayN, MessageGroupId: fifo ? group : undefined, MessageDeduplicationId: fifo ? crypto.randomUUID() : undefined }, 'Message sent');
        onDone();
      }}>
      <FormField label="Body" stretch><Textarea value={body} onChange={(e) => setBody(e.detail.value)} rows={8} placeholder='{"orderId": 42}' ariaRequired /></FormField>
      {fifo
        ? <FormField label="Message group ID"><Input value={group} onChange={(e) => setGroup(e.detail.value)} /></FormField>
        : <FormField label="Delivery delay (seconds)" errorText={delayError}><Input type="number" value={delay} onChange={(e) => setDelay(e.detail.value)} /></FormField>}
    </FormModal>
  );
}
