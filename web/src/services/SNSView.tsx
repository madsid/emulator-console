import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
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
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Textarea from '@cloudscape-design/components/textarea';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable, lastSegment } from './_shared';
import { ErrorAlert, JsonCode, useConfirm } from '../components/common';
import { useAsync } from '../lib/hooks';

interface Topic { TopicArn: string; name: string }
interface Subscription { SubscriptionArn: string; Protocol: string; Endpoint: string; TopicArn?: string; Owner?: string }

type Write = ReturnType<typeof useService>['write'];

const TOPIC_NAME = /^[a-zA-Z0-9_-]{1,256}$/;
const PROTOCOLS = ['sqs', 'lambda', 'http', 'https', 'email', 'email-json', 'sms', 'application', 'firehose'];

export default function SNSView({ instance, model, subpath }: ServiceViewProps) {
  const name = decodeURIComponent(subpath.split('/')[0] ?? '');
  return name ? <TopicDetail instance={instance} model={model} name={name} /> : <Topics instance={instance} model={model} subpath="" />;
}

function topicArn(instance: ServiceViewProps['instance'], name: string) {
  return `arn:aws:sns:${instance.region}:000000000000:${name}`;
}

function Topics({ instance, model }: ServiceViewProps) {
  const navigate = useNavigate();
  const { readAll, write, readOnly } = useService(instance, 'sns');
  const [selected, setSelected] = useState<Topic[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const topics = useAsync(() => readAll<{ TopicArn: string }>('ListTopics', {}, 'Topics').then((t) => t.map((x) => ({ TopicArn: x.TopicArn, name: lastSegment(x.TopicArn) }))), [readAll]);
  return (
    <ContentLayout header={<ServiceHeader model={model} description="Topics and their subscriptions in this emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ResourceTable<Topic> variant="container" title="Topics" items={topics.data} loading={topics.loading} error={topics.error} onRefresh={topics.reload}
          trackBy="TopicArn" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find topics"
          emptyTitle="No topics" emptyBody="Create a topic here or with aws sns create-topic." emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create topic</Button>}
          actions={<>
            <Button disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
              title: `Delete topic ${selected[0].name}?`, body: 'The topic and its subscriptions are deleted.',
              onConfirm: async () => { await write('DeleteTopic', { TopicArn: selected[0].TopicArn }, `Deleted topic ${selected[0].name}`); setSelected([]); topics.reload(); },
            })}>Delete</Button>
            <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create topic</Button>
          </>}
          columns={[
            { id: 'name', header: 'Name', sortingField: 'name', cell: (t) => <Link href={`/services/sns/${encodeURIComponent(t.name)}`} onFollow={(e) => { e.preventDefault(); navigate(`/services/sns/${encodeURIComponent(t.name)}`); }}>{t.name}</Link> },
            { id: 'type', header: 'Type', cell: (t) => (t.name.endsWith('.fifo') ? 'FIFO' : 'Standard') },
            { id: 'arn', header: 'ARN', cell: (t) => <span className="es-mono">{t.TopicArn}</span> },
          ]} />
        {creating && <CreateTopicModal write={write} onClose={() => setCreating(false)} onDone={topics.reload} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function CreateTopicModal({ write, onClose, onDone }: { write: Write; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const [fifo, setFifo] = useState(false);
  const base = name.replace(/\.fifo$/, '');
  const full = fifo ? `${base}.fifo` : name;
  const error = name && !TOPIC_NAME.test(base) ? 'Letters, numbers, hyphens and underscores only.' : undefined;
  return (
    <FormModal title="Create topic" submitLabel="Create topic" disabled={!name || Boolean(error)} onClose={onClose}
      onSubmit={async () => { await write('CreateTopic', { Name: full, Attributes: fifo ? { FifoTopic: 'true', ContentBasedDeduplication: 'true' } : undefined }, `Created topic ${full}`); onDone(); }}>
      <FormField label="Topic name" errorText={error}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="orders" autoFocus ariaRequired /></FormField>
      <Checkbox checked={fifo} onChange={(e) => setFifo(e.detail.checked)} description="Ordered delivery to FIFO SQS queues.">FIFO topic</Checkbox>
    </FormModal>
  );
}

function TopicDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const arn = topicArn(instance, name);
  const { read, readAll, write, readOnly } = useService(instance, 'sns');
  const [confirmNode, confirm] = useConfirm();
  const attrs = useAsync(() => read<{ Attributes?: Record<string, string> }>('GetTopicAttributes', { TopicArn: arn }).then((r) => r.Attributes ?? {}), [read, arn]);
  const subs = useAsync(() => readAll<Subscription>('ListSubscriptionsByTopic', { TopicArn: arn }, 'Subscriptions'), [readAll, arn]);
  const [selected, setSelected] = useState<Subscription[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const fifo = attrs.data?.FifoTopic === 'true';

  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: name, href: `/services/sns/${encodeURIComponent(name)}` }]} title={name} description={arn}
        actions={<>
          <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => confirm({
            title: `Delete topic ${name}?`, body: 'The topic and its subscriptions are deleted.',
            onConfirm: async () => { await write('DeleteTopic', { TopicArn: arn }, `Deleted topic ${name}`); navigate('/services/sns'); },
          })}>Delete</Button>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setPublishing(true)}>Publish message</Button>
        </>} />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        <ReadOnlyAlert readOnly={readOnly} />
        {attrs.error ? <ErrorAlert error={attrs.error} onRetry={attrs.reload} /> : (
          <Container header={<Header variant="h2">Details</Header>}>
            <KeyValuePairs columns={4} items={[
              { label: 'Type', value: fifo ? 'FIFO' : 'Standard' },
              { label: 'Confirmed subscriptions', value: attrs.data?.SubscriptionsConfirmed ?? '—' },
              { label: 'Pending subscriptions', value: attrs.data?.SubscriptionsPending ?? '—' },
              { label: 'Display name', value: attrs.data?.DisplayName || '—' },
            ]} />
            {attrs.data && <ExpandableSection headerText="All attributes"><JsonCode value={attrs.data} /></ExpandableSection>}
          </Container>
        )}
        <ResourceTable<Subscription> variant="container" title="Subscriptions" items={subs.data} loading={subs.loading} error={subs.error} onRefresh={subs.reload}
          trackBy="SubscriptionArn" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find subscriptions"
          emptyTitle="No subscriptions" emptyBody="Subscribe an SQS queue to see published messages arrive there."
          actions={<>
            <Button disabled={readOnly || selected.length !== 1 || !selected[0].SubscriptionArn.startsWith('arn:')} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
              title: 'Delete subscription?', body: `${selected[0].Protocol} → ${selected[0].Endpoint} stops receiving messages.`, confirmLabel: 'Unsubscribe',
              onConfirm: async () => { await write('Unsubscribe', { SubscriptionArn: selected[0].SubscriptionArn }, 'Subscription deleted'); setSelected([]); subs.reload(); },
            })}>Unsubscribe</Button>
            <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setSubscribing(true)}>Create subscription</Button>
          </>}
          columns={[
            { id: 'protocol', header: 'Protocol', sortingField: 'Protocol', cell: (s) => s.Protocol },
            { id: 'endpoint', header: 'Endpoint', cell: (s) => <span className="es-mono">{s.Endpoint}</span> },
            { id: 'arn', header: 'Subscription', cell: (s) => <span className="es-mono">{s.SubscriptionArn.startsWith('arn:') ? lastSegment(s.SubscriptionArn) : s.SubscriptionArn}</span> },
          ]} />
        {publishing && <PublishModal arn={arn} fifo={fifo} write={write} onClose={() => setPublishing(false)} />}
        {subscribing && <SubscribeModal instance={instance} arn={arn} write={write} onClose={() => setSubscribing(false)} onDone={subs.reload} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function PublishModal({ arn, fifo, write, onClose }: { arn: string; fifo: boolean; write: Write; onClose(): void }) {
  const [message, setMessage] = useState('');
  const [subject, setSubject] = useState('');
  const [group, setGroup] = useState('default');
  return (
    <FormModal title="Publish message" submitLabel="Publish" disabled={!message || (fifo && !group)} onClose={onClose}
      onSubmit={async () => {
        await write('Publish', {
          TopicArn: arn, Message: message, Subject: subject || undefined,
          MessageGroupId: fifo ? group : undefined, MessageDeduplicationId: fifo ? crypto.randomUUID() : undefined,
        }, 'Message published');
      }}>
      <FormField label={<span>Subject <i>- optional</i></span>}><Input value={subject} onChange={(e) => setSubject(e.detail.value)} /></FormField>
      <FormField label="Message" stretch><Textarea value={message} onChange={(e) => setMessage(e.detail.value)} rows={8} ariaRequired /></FormField>
      {fifo && <FormField label="Message group ID"><Input value={group} onChange={(e) => setGroup(e.detail.value)} /></FormField>}
    </FormModal>
  );
}

function SubscribeModal({ instance, arn, write, onClose, onDone }: { instance: ServiceViewProps['instance']; arn: string; write: Write; onClose(): void; onDone(): void }) {
  const sqs = useService(instance, 'sqs');
  const [protocol, setProtocol] = useState('sqs');
  const [endpoint, setEndpoint] = useState('');
  const [raw, setRaw] = useState(false);
  const queues = useAsync(async () => {
    if (protocol !== 'sqs') return [];
    const urls = await sqs.readAll<string>('ListQueues', {}, 'QueueUrls');
    return Promise.all(urls.map((url) => sqs.read<{ Attributes?: Record<string, string> }>('GetQueueAttributes', { QueueUrl: url, AttributeNames: ['QueueArn'] }).then((r) => r.Attributes?.QueueArn ?? '')));
  }, [protocol, sqs.read, sqs.readAll]);
  return (
    <FormModal title="Create subscription" submitLabel="Subscribe" disabled={!endpoint} onClose={onClose}
      onSubmit={async () => {
        await write('Subscribe', { TopicArn: arn, Protocol: protocol, Endpoint: endpoint, Attributes: raw ? { RawMessageDelivery: 'true' } : undefined, ReturnSubscriptionArn: true }, 'Subscribed');
        onDone();
      }}>
      <FormField label="Protocol">
        <Select selectedOption={{ value: protocol, label: protocol }} options={PROTOCOLS.map((p) => ({ value: p, label: p }))} onChange={(e) => { setProtocol(e.detail.selectedOption.value!); setEndpoint(''); }} />
      </FormField>
      {protocol === 'sqs' ? (
        <FormField label="Queue">
          <Select selectedOption={endpoint ? { value: endpoint, label: lastSegment(endpoint), description: endpoint } : null} placeholder="Choose a queue"
            options={(queues.data ?? []).filter(Boolean).map((a) => ({ value: a, label: lastSegment(a), description: a }))} statusType={queues.loading ? 'loading' : 'finished'}
            onChange={(e) => setEndpoint(e.detail.selectedOption.value!)} empty="No queues" />
        </FormField>
      ) : (
        <FormField label="Endpoint" description={protocol === 'lambda' ? 'Function ARN' : protocol.startsWith('http') ? 'URL' : 'Address or ARN'}>
          <Input value={endpoint} onChange={(e) => setEndpoint(e.detail.value.trim())} ariaRequired />
        </FormField>
      )}
      {(protocol === 'sqs' || protocol.startsWith('http') || protocol === 'firehose') && (
        <Checkbox checked={raw} onChange={(e) => setRaw(e.detail.checked)} description="Deliver the message body as-is instead of wrapped in an SNS JSON envelope.">Raw message delivery</Checkbox>
      )}
    </FormModal>
  );
}
