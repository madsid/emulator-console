import { useState } from 'react';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import Modal from '@cloudscape-design/components/modal';
import RadioGroup from '@cloudscape-design/components/radio-group';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import Checkbox from '@cloudscape-design/components/checkbox';
import Badge from '@cloudscape-design/components/badge';
import type { InstanceInfo, ManualInstanceInput } from '../../../src/shared/types';
import { Layout } from '../components/Layout';
import { Code, EmptyState, InstanceStatus, useConfirm } from '../components/common';
import { ConnectModal } from '../components/ConnectModal';
import { useApp } from '../lib/app-context';
import { api } from '../lib/api';
import { duration, formatDateTime } from '../lib/format';
import { useNow } from '../lib/hooks';

function AddEndpointModal({ onClose }: { onClose(): void }) {
  const { notify, setInstanceId } = useApp();
  const [form, setForm] = useState<ManualInstanceInput>({ label: '', endpoint: 'https://127.0.0.1:9297', region: 'us-east-1', auth: 'static' });
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const set = (patch: Partial<ManualInstanceInput>) => setForm((f) => ({ ...f, ...patch }));
  let urlError: string | undefined;
  try { const u = new URL(form.endpoint); if (!['http:', 'https:'].includes(u.protocol)) urlError = 'Use http:// or https://'; } catch { urlError = 'Enter a URL such as https://127.0.0.1:9297'; }
  const remote = !urlError && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(form.endpoint).hostname);
  const errors = {
    label: !form.label.trim() ? 'Give this endpoint a name' : undefined,
    endpoint: urlError,
    keys: form.auth === 'static' && (!form.accessKeyId || !form.secretAccessKey) ? 'Both keys are required' : undefined,
  };
  const submit = async () => {
    setSubmitted(true);
    if (Object.values(errors).some(Boolean)) return;
    setBusy(true);
    setError(undefined);
    try {
      const added = await api.addInstance(form);
      notify({ type: 'success', content: `Added ${added.label}`, autoDismissMs: 4000 });
      setInstanceId(added.id);
      onClose();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal visible onDismiss={onClose} header="Add an endpoint" size="medium">
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Form
          errorText={error}
          actions={<SpaceBetween direction="horizontal" size="xs"><Button formAction="none" variant="link" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy}>Add endpoint</Button></SpaceBetween>}
        >
          <SpaceBetween size="m">
            <Box variant="small" color="text-body-secondary">Use this for emulators Emulator Console can't discover, such as one in a container without a shared <code>~/.aws/emulator</code> folder.</Box>
            <FormField label="Name" errorText={submitted && errors.label}>
              <Input value={form.label} onChange={(e) => set({ label: e.detail.value })} placeholder="ci-runner" autoFocus />
            </FormField>
            <FormField label="Endpoint URL" errorText={submitted && errors.endpoint} warningText={remote ? 'This endpoint is not on this machine. Emulator Console will send its keys to it.' : undefined}>
              <Input value={form.endpoint} onChange={(e) => set({ endpoint: e.detail.value })} inputMode="url" />
            </FormField>
            <FormField label="Region"><Input value={form.region ?? ''} onChange={(e) => set({ region: e.detail.value })} /></FormField>
            <FormField label="Authentication">
              <RadioGroup value={form.auth} onChange={(e) => set({ auth: e.detail.value as ManualInstanceInput['auth'] })} items={[
                { value: 'static', label: 'Access keys', description: 'From the emulator\'s emulator_credentials file' },
                { value: 'none', label: 'None', description: 'For emulators started with --auth off' },
              ]} />
            </FormField>
            {form.auth === 'static' && (
              <ColumnLayout columns={2}>
                <FormField label="Access key ID" errorText={submitted && errors.keys}><Input value={form.accessKeyId ?? ''} onChange={(e) => set({ accessKeyId: e.detail.value })} /></FormField>
                <FormField label="Secret access key"><Input type="password" value={form.secretAccessKey ?? ''} onChange={(e) => set({ secretAccessKey: e.detail.value })} /></FormField>
              </ColumnLayout>
            )}
            <FormField label="CA certificate file" description="Path to the emulator's ca.pem, for https endpoints" constraintText="Optional">
              <Input value={form.caFile ?? ''} onChange={(e) => set({ caFile: e.detail.value })} placeholder="~/emulator/ca.pem" />
            </FormField>
            <Checkbox checked={Boolean(form.insecureSkipVerify)} onChange={(e) => set({ insecureSkipVerify: e.detail.checked })} description="Only for local testing when you don't have the certificate.">
              Skip certificate verification
            </Checkbox>
          </SpaceBetween>
        </Form>
      </form>
    </Modal>
  );
}

function RenameModal({ instance, onClose }: { instance: InstanceInfo; onClose(): void }) {
  const [label, setLabel] = useState(instance.label);
  const [busy, setBusy] = useState(false);
  const { refreshInstances } = useApp();
  const save = async () => {
    setBusy(true);
    try { await api.renameInstance(instance.id, label); await refreshInstances(); onClose(); } finally { setBusy(false); }
  };
  return (
    <Modal visible onDismiss={onClose} header="Rename emulator"
      footer={<Box float="right"><SpaceBetween direction="horizontal" size="xs"><Button variant="link" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void save()}>Save</Button></SpaceBetween></Box>}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <FormField label="Label" description="For example the agent, test suite or pull request using it." constraintText="Leave empty to use the port. Up to 64 characters.">
          <Input value={label} onChange={(e) => setLabel(e.detail.value)} autoFocus />
        </FormField>
      </form>
    </Modal>
  );
}

export default function Instances() {
  const { instances, instance: focused, setInstanceId, notify, info } = useApp();
  const [selected, setSelected] = useState<InstanceInfo[]>([]);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<InstanceInfo>();
  const [connect, setConnect] = useState<InstanceInfo>();
  const [confirmNode, confirm] = useConfirm();
  const now = useNow(5000);
  const sel = selected[0] ? instances.find((i) => i.id === selected[0].id) : undefined;
  const removable = sel && (sel.source === 'manual' || sel.status === 'stopped');

  return (
    <Layout>
      {confirmNode}
      <ContentLayout header={<Header variant="h1" description="Every emulator Emulator Console knows about. Running emulators are found automatically; each gets its own recording proxy.">Emulators</Header>}>
        <SpaceBetween size="l">
          <Table
            items={instances}
            trackBy="id"
            selectionType="single"
            selectedItems={sel ? [sel] : []}
            onSelectionChange={(e) => setSelected(e.detail.selectedItems)}
            ariaLabels={{ itemSelectionLabel: (_d, i) => i.label, selectionGroupLabel: 'Emulators', allItemsSelectionLabel: () => 'all' }}
            header={
              <Header
                counter={`(${instances.length})`}
                actions={
                  <SpaceBetween direction="horizontal" size="xs">
                    <Button disabled={!sel || sel.id === focused?.id} onClick={() => sel && setInstanceId(sel.id)}>Select</Button>
                    <Button disabled={!sel} onClick={() => setRenaming(sel)}>Rename</Button>
                    <Button disabled={!sel || sel.status === 'stopped'} onClick={() => setConnect(sel)}>Connect</Button>
                    <Button disabled={!removable} onClick={() => sel && confirm({
                      title: `Remove ${sel.label}?`,
                      body: sel.source === 'manual' ? 'Emulator Console forgets this endpoint. Its recorded calls stay in the request log.' : 'This hides the stopped emulator. Its recorded calls stay in the request log.',
                      confirmLabel: 'Remove',
                      onConfirm: async () => { await api.removeInstance(sel.id); setSelected([]); notify({ type: 'success', content: `Removed ${sel.label}`, autoDismissMs: 3000 }); },
                    })}>Remove</Button>
                    <Button variant="primary" onClick={() => setAdding(true)}>Add endpoint</Button>
                  </SpaceBetween>
                }
              >
                Emulators
              </Header>
            }
            empty={<EmptyState title="No emulators yet" action={<Button onClick={() => setAdding(true)}>Add endpoint</Button>}>Start one with <code>aws-emulator</code>; it appears here within a couple of seconds.</EmptyState>}
            columnDefinitions={[
              { id: 'label', header: 'Name', cell: (i) => <SpaceBetween direction="horizontal" size="xs"><b>{i.label}</b>{i.id === focused?.id && <Badge color="blue">selected</Badge>}</SpaceBetween> },
              { id: 'status', header: 'Status', cell: (i) => <InstanceStatus status={i.status} /> },
              { id: 'endpoint', header: 'Emulator endpoint', cell: (i) => <span className="es-mono">{i.endpoint}</span> },
              { id: 'proxy', header: 'Recording proxy', cell: (i) => (i.proxyEndpoint ? <span className="es-mono">{i.proxyEndpoint}</span> : <Box color="text-status-error">{i.proxyError ?? 'starting…'}</Box>) },
              { id: 'uptime', header: 'Up for', cell: (i) => (i.status === 'running' ? duration(i.epochStartedAt, now) : '—') },
              { id: 'restarts', header: 'Restarts', cell: (i) => i.restartCount },
              { id: 'auth', header: 'Auth', cell: (i) => (i.authMode === 'sigv4' ? 'SigV4' : 'None') },
              { id: 'source', header: 'Found by', cell: (i) => (i.source === 'discovered' ? 'Discovery' : 'Added manually') },
            ]}
          />
          <Container header={<Header variant="h2">Run one emulator per agent or test suite</Header>}>
            <ColumnLayout columns={2} variant="text-grid">
              <SpaceBetween size="xs">
                <Box variant="p">Each emulator has its own port, keys and state. Start as many as you need; Emulator Console picks each one up and gives it a proxy on <i>emulator port + {10000}</i>.</Box>
                <Code language="sh" content={'aws-emulator -p 9300 &\naws-emulator -p 9301 &\neval "$(emulator-console env 9300)"   # in agent A\'s shell'} />
              </SpaceBetween>
              <SpaceBetween size="xs">
                <Box variant="p">Restarts are detected from the new keys the emulator writes. Calls made before a restart are marked <b>stale</b> because the resources they touched are gone.</Box>
                <Box variant="small" color="text-body-secondary">Watching <span className="es-mono">{info?.emulatorHome ?? '~/.aws/emulator'}</span>. Last checked {formatDateTime(new Date(now).toISOString())}.</Box>
              </SpaceBetween>
            </ColumnLayout>
          </Container>
          {instances.some((i) => i.authMode === 'none') && <Alert type="warning" header="An emulator runs without authentication">Any program on this machine can change its state. Prefer the default <code>--auth on</code>.</Alert>}
        </SpaceBetween>
      </ContentLayout>
      {adding && <AddEndpointModal onClose={() => setAdding(false)} />}
      {renaming && <RenameModal instance={renaming} onClose={() => setRenaming(undefined)} />}
      {connect && <ConnectModal instance={connect} onClose={() => setConnect(undefined)} />}
    </Layout>
  );
}
