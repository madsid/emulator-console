import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import Header from '@cloudscape-design/components/header';
import Link from '@cloudscape-design/components/link';
import ProgressBar from '@cloudscape-design/components/progress-bar';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import type { InstanceInfo } from '../../../src/shared/types';
import { Layout } from '../components/Layout';
import { Code } from '../components/common';
import { useApp } from '../lib/app-context';
import { api, invokeOrThrow } from '../lib/api';
import { useLocalStorage } from '../lib/hooks';

type CheckResult = { ok: boolean; detail?: string };
type CheckFn = (instance: InstanceInfo) => Promise<CheckResult>;

interface Step { id: string; title: string; command: string; hint?: ReactNode; check: CheckFn }
interface Lesson { id: string; title: string; summary: string; steps: Step[]; next?: { text: string; href: string } }

const BUCKET = 'my-first-bucket';
const TABLE = 'lesson-orders';
const QUEUE = 'lesson-queue';
const APP_ID = 'lesson-agent';

const read = <T,>(i: InstanceInfo, service: string, op: string, input: Record<string, unknown> = {}) => invokeOrThrow<T>(i.id, service, op, input, false);

async function queueUrl(i: InstanceInfo): Promise<string | undefined> {
  const r = await api.invoke(i.id, 'sqs', 'GetQueueUrl', { QueueName: QUEUE }, false);
  return r.ok ? (r.output as { QueueUrl?: string }).QueueUrl : undefined;
}

const LESSONS: Lesson[] = [
  {
    id: 's3', title: 'Store a file in S3', summary: 'Create a bucket, upload an object, then browse it under Services › S3.', next: { text: 'Open S3', href: '/services/s3' },
    steps: [
      {
        id: 'bucket', title: 'Create a bucket', command: `aws s3 mb s3://${BUCKET}`,
        check: async (i) => {
          const r = await read<{ Buckets?: Array<{ Name?: string }> }>(i, 's3', 'ListBuckets');
          return (r.Buckets ?? []).some((b) => b.Name === BUCKET) ? { ok: true } : { ok: false, detail: `No bucket named ${BUCKET} yet.` };
        },
      },
      {
        id: 'object', title: 'Upload an object', command: `echo "hello, emulator" > hello.txt\naws s3 cp hello.txt s3://${BUCKET}/hello.txt`,
        check: async (i) => {
          const r = await api.invoke(i.id, 's3', 'ListObjectsV2', { Bucket: BUCKET }, false);
          if (!r.ok) return { ok: false, detail: 'Create the bucket first.' };
          const n = (r.output as { KeyCount?: number }).KeyCount ?? 0;
          return n > 0 ? { ok: true, detail: `${n} object${n === 1 ? '' : 's'} in ${BUCKET}` } : { ok: false, detail: 'The bucket is empty.' };
        },
      },
    ],
  },
  {
    id: 'dynamodb', title: 'Your first DynamoDB table', summary: 'Create a table, write an item, and inspect it in the table view.', next: { text: 'Open DynamoDB', href: '/services/dynamodb' },
    steps: [
      {
        id: 'table', title: 'Create a table',
        command: `aws dynamodb create-table --table-name ${TABLE} \\\n  --attribute-definitions AttributeName=pk,AttributeType=S \\\n  --key-schema AttributeName=pk,KeyType=HASH \\\n  --billing-mode PAY_PER_REQUEST`,
        check: async (i) => {
          const r = await api.invoke(i.id, 'dynamodb', 'DescribeTable', { TableName: TABLE }, false);
          if (!r.ok) return { ok: false, detail: `No table named ${TABLE} yet.` };
          const status = (r.output as { Table?: { TableStatus?: string } }).Table?.TableStatus;
          return status === 'ACTIVE' ? { ok: true } : { ok: false, detail: `Table status is ${status ?? 'unknown'}; check again in a moment.` };
        },
      },
      {
        id: 'item', title: 'Write an item',
        command: `aws dynamodb put-item --table-name ${TABLE} \\\n  --item '{"pk": {"S": "order-1"}, "total": {"N": "42"}}'`,
        check: async (i) => {
          const r = await api.invoke(i.id, 'dynamodb', 'Scan', { TableName: TABLE, Select: 'COUNT' }, false);
          if (!r.ok) return { ok: false, detail: 'Create the table first.' };
          const n = (r.output as { Count?: number }).Count ?? 0;
          return n > 0 ? { ok: true, detail: `${n} item${n === 1 ? '' : 's'} in ${TABLE}` } : { ok: false, detail: 'The table is empty.' };
        },
      },
    ],
  },
  {
    id: 'sqs', title: 'Queue a message with SQS', summary: 'Create a queue and send a message to it.', next: { text: 'Open SQS', href: '/services/sqs' },
    steps: [
      {
        id: 'queue', title: 'Create a queue', command: `aws sqs create-queue --queue-name ${QUEUE}`,
        check: async (i) => ((await queueUrl(i)) ? { ok: true } : { ok: false, detail: `No queue named ${QUEUE} yet.` }),
      },
      {
        id: 'message', title: 'Send a message',
        command: `aws sqs send-message --message-body "hello" \\\n  --queue-url "$(aws sqs get-queue-url --queue-name ${QUEUE} --query QueueUrl --output text)"`,
        check: async (i) => {
          const url = await queueUrl(i);
          if (!url) return { ok: false, detail: 'Create the queue first.' };
          const r = await read<{ Attributes?: Record<string, string> }>(i, 'sqs', 'GetQueueAttributes', { QueueUrl: url, AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'] });
          const n = Number(r.Attributes?.ApproximateNumberOfMessages ?? 0) + Number(r.Attributes?.ApproximateNumberOfMessagesNotVisible ?? 0);
          return n > 0 ? { ok: true, detail: `${n} message${n === 1 ? '' : 's'} waiting` } : { ok: false, detail: 'The queue has no messages.' };
        },
      },
    ],
  },
  {
    id: 'unsupported', title: 'Find unsupported calls', summary: 'Call an operation this emulator build does not implement, and see how Emulator Console flags it.', next: { text: 'Open readiness', href: '/readiness' },
    steps: [
      {
        id: '501', title: 'Call an unimplemented operation',
        command: 'aws accessanalyzer get-finding-recommendation \\\n  --analyzer-arn arn:aws:access-analyzer:us-east-1:000000000000:analyzer/a --id x',
        hint: 'The CLI prints a NotImplemented error. That is expected.',
        check: async (i) => {
          const r = await api.calls({ instanceId: i.id, status: '501', limit: 1 });
          return r.calls.length ? { ok: true, detail: `Recorded: ${r.calls[0].service}.${r.calls[0].operation}` } : { ok: false, detail: 'No 501 responses recorded yet. Is your shell using the proxy?' };
        },
      },
    ],
  },
  {
    id: 'label', title: 'Label your agents', summary: 'Tag each agent or test job so its calls are easy to tell apart in the request log.', next: { text: 'Open the request log', href: `/calls?q=${APP_ID}` },
    steps: [
      {
        id: 'app-id', title: 'Make a call with an app ID', command: `AWS_SDK_UA_APP_ID=${APP_ID} aws sts get-caller-identity`,
        hint: <>Every SDK reads <code>AWS_SDK_UA_APP_ID</code>. It shows up in the Client column.</>,
        check: async (i) => {
          const r = await api.calls({ instanceId: i.id, q: APP_ID, source: 'proxy', limit: 5 });
          return r.calls.some((c) => c.client === APP_ID) ? { ok: true } : { ok: false, detail: `No calls from client ${APP_ID} yet.` };
        },
      },
    ],
  },
];

type Progress = Record<string, CheckResult | undefined>;

function SetupItem({ done, pending, title, children }: { done: boolean; pending?: boolean; title: string; children?: ReactNode }) {
  return (
    <SpaceBetween size="xs">
      <StatusIndicator type={done ? 'success' : pending ? 'pending' : 'stopped'}>{title}</StatusIndicator>
      {!done && children}
    </SpaceBetween>
  );
}

function Setup({ instance }: { instance?: InstanceInfo }) {
  const { onCall } = useApp();
  const [firstCall, setFirstCall] = useState<boolean>();
  useEffect(() => {
    if (!instance) return;
    let cancelled = false;
    api.calls({ instanceId: instance.id, source: 'proxy', limit: 1 }).then((r) => { if (!cancelled) setFirstCall(r.calls.length > 0); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [instance]);
  useEffect(() => onCall((c) => { if (c.instanceId === instance?.id && c.source === 'proxy') setFirstCall(true); }), [onCall, instance?.id]);

  const running = instance?.status === 'running';
  const proxy = Boolean(instance?.proxyEndpoint);
  const port = instance?.emulatorPort ? ` ${instance.emulatorPort}` : '';
  return (
    <Container header={<Header variant="h2" description="Three things need to be true before calls show up in Emulator Console.">Setup</Header>}>
      <SpaceBetween size="l">
        <SetupItem done={running} pending={instance?.status === 'starting'} title={running ? `Emulator running: ${instance?.label}` : 'Start an emulator'}>
          <Code language="sh" content="aws-emulator" />
        </SetupItem>
        <SetupItem done={running && proxy} title={proxy ? `Recording proxy ready at ${instance?.proxyEndpoint}` : 'Recording proxy'}>
          <Box variant="small" color="text-body-secondary">{instance?.proxyError ?? 'The proxy starts automatically when Emulator Console finds the emulator.'}</Box>
        </SetupItem>
        <SetupItem done={Boolean(firstCall)} pending={firstCall === undefined && running} title={firstCall ? 'First call recorded' : 'Send a call through the proxy'}>
          <Code language="sh" content={`eval "$(emulator-console env${port})"\naws sts get-caller-identity`} />
          <Box variant="small" color="text-body-secondary">Run the lesson commands below in this same shell.</Box>
        </SetupItem>
      </SpaceBetween>
    </Container>
  );
}

function LessonSection({ lesson, instance, progress, setResult, autoCheck }: {
  lesson: Lesson; instance?: InstanceInfo; progress: Progress; setResult(stepId: string, r: CheckResult): void; autoCheck: number;
}) {
  const navigate = useNavigate();
  const [checking, setChecking] = useState<Record<string, boolean>>({});
  const done = lesson.steps.filter((s) => progress[`${lesson.id}.${s.id}`]?.ok).length;
  const complete = done === lesson.steps.length;

  const run = useCallback(async (step: Step) => {
    if (!instance || instance.status !== 'running') return;
    setChecking((c) => ({ ...c, [step.id]: true }));
    try { setResult(`${lesson.id}.${step.id}`, await step.check(instance)); }
    catch (e) { setResult(`${lesson.id}.${step.id}`, { ok: false, detail: (e as Error).message }); }
    finally { setChecking((c) => ({ ...c, [step.id]: false })); }
  }, [instance, lesson.id, setResult]);

  // Re-check unfinished steps automatically when new calls arrive.
  useEffect(() => {
    if (autoCheck === 0) return;
    for (const s of lesson.steps) if (!progress[`${lesson.id}.${s.id}`]?.ok) void run(s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCheck]);

  return (
    <ExpandableSection
      variant="container"
      headerText={lesson.title}
      headerDescription={lesson.summary}
      headerCounter={`(${done}/${lesson.steps.length})`}
      headerActions={complete ? <StatusIndicator type="success">Done</StatusIndicator> : undefined}
      defaultExpanded={!complete}
    >
      <SpaceBetween size="l">
        {lesson.steps.map((step, n) => {
          const r = progress[`${lesson.id}.${step.id}`];
          return (
            <SpaceBetween key={step.id} size="xs">
              <Box variant="h4">{n + 1}. {step.title}</Box>
              <Code language="sh" content={step.command} />
              {step.hint && <Box variant="small" color="text-body-secondary">{step.hint}</Box>}
              <SpaceBetween direction="horizontal" size="s" alignItems="center">
                <Button onClick={() => void run(step)} loading={checking[step.id]} disabled={instance?.status !== 'running'} ariaLabel={`Check step: ${step.title}`}>Check</Button>
                {r && <StatusIndicator type={r.ok ? 'success' : 'warning'}>{r.ok ? r.detail ?? 'Done' : r.detail ?? 'Not yet'}</StatusIndicator>}
              </SpaceBetween>
            </SpaceBetween>
          );
        })}
        {complete && lesson.next && (
          <Link href={lesson.next.href} onFollow={(e) => { e.preventDefault(); navigate(lesson.next!.href); }}>{lesson.next.text}</Link>
        )}
      </SpaceBetween>
    </ExpandableSection>
  );
}

export default function Learn() {
  const { instance } = useApp();
  // Progress belongs to one emulator run: a restart wipes the resources the checks look at.
  const key = instance ? `emulator-console.learn.${instance.id}.${instance.epoch}` : 'emulator-console.learn.none';
  return <LearnContent key={key} storageKey={key} instance={instance} />;
}

function LearnContent({ storageKey, instance }: { storageKey: string; instance?: InstanceInfo }) {
  const { onCall } = useApp();
  const [progress, setProgress] = useLocalStorage<Progress>(storageKey, {});
  const [autoCheck, setAutoCheck] = useState(0);
  const progressRef = useRef(progress);
  progressRef.current = progress;

  const setResult = useCallback((id: string, r: CheckResult) => {
    const prev = progressRef.current[id];
    // A passed step stays passed for this emulator run.
    const next = prev?.ok && !r.ok ? prev : r;
    progressRef.current = { ...progressRef.current, [id]: next };
    setProgress(progressRef.current);
  }, [setProgress]);

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => onCall((c) => {
    if (c.instanceId !== instance?.id || c.source !== 'proxy') return;
    // Throttle (not debounce) so steady traffic still refreshes every few seconds.
    if (timer.current === undefined) timer.current = setTimeout(() => { timer.current = undefined; setAutoCheck((n) => n + 1); }, 1200);
  }), [onCall, instance?.id]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const total = LESSONS.reduce((s, l) => s + l.steps.length, 0);
  const done = useMemo(() => LESSONS.reduce((s, l) => s + l.steps.filter((st) => progress[`${l.id}.${st.id}`]?.ok).length, 0), [progress]);

  return (
    <Layout>
      <ContentLayout
        header={
          <Header
            variant="h1"
            description="Set up Emulator Console, then try a few short lessons. Each step checks the emulator's live state, so you can see your changes land."
            actions={<Button disabled={done === 0} onClick={() => { progressRef.current = {}; setProgress({}); }}>Reset progress</Button>}
          >
            Get started
          </Header>
        }
      >
        <SpaceBetween size="l">
          <Setup instance={instance} />
          <Container header={<Header variant="h2" description="Each step checks the emulator's live state.">Lessons</Header>}>
            <ProgressBar value={total ? Math.round((done / total) * 100) : 0} ariaLabel="Lesson progress" additionalInfo={`${done} of ${total} steps done for ${instance?.label ?? 'this emulator'}`} />
          </Container>
          {LESSONS.map((l) => (
            <LessonSection key={l.id} lesson={l} instance={instance} progress={progress} setResult={setResult} autoCheck={autoCheck} />
          ))}
          <Box variant="small" color="text-body-secondary">
            Checks only read emulator state; they are not added to the request log. Progress resets when the emulator restarts.
          </Box>
        </SpaceBetween>
      </ContentLayout>
    </Layout>
  );
}
