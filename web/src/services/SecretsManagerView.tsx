import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Checkbox from '@cloudscape-design/components/checkbox';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Textarea from '@cloudscape-design/components/textarea';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable, SecretValue } from './_shared';
import { ErrorAlert, useConfirm } from '../components/common';
import { useAsync } from '../lib/hooks';
import { formatDateTime } from '../lib/format';

interface Secret { Name: string; ARN: string; Description?: string; LastChangedDate?: string; LastAccessedDate?: string; CreatedDate?: string; DeletedDate?: string; KmsKeyId?: string; RotationEnabled?: boolean; Tags?: Array<{ Key: string; Value: string }> }

type Write = ReturnType<typeof useService>['write'];

const SECRET_NAME = /^[\w/+=.@-]{1,512}$/;

export default function SecretsManagerView({ instance, model, subpath }: ServiceViewProps) {
  const name = decodeURIComponent(subpath);
  return name ? <SecretDetail instance={instance} model={model} name={name} /> : <Secrets instance={instance} model={model} subpath="" />;
}

function useDeleteSecret(write: Write, onDone: () => void) {
  const [confirmNode, confirm] = useConfirm();
  const forceRef = useRef(false);
  const ask = (name: string) => { forceRef.current = false; confirm({
    title: `Delete secret ${name}?`,
    body: <DeleteToggle onChange={(v) => { forceRef.current = v; }} />,
    onConfirm: async () => {
      await write('DeleteSecret', forceRef.current ? { SecretId: name, ForceDeleteWithoutRecovery: true } : { SecretId: name, RecoveryWindowInDays: 7 },
        forceRef.current ? `Deleted ${name}` : `${name} is scheduled for deletion in 7 days`);
      onDone();
    },
  }); };
  return [confirmNode, ask] as const;
}

function DeleteToggle({ onChange }: { onChange(v: boolean): void }) {
  const [force, setForce] = useState(false);
  return (
    <SpaceBetween size="s">
      <Box>By default the secret is scheduled for deletion after a 7-day recovery window and can be restored until then.</Box>
      <Checkbox checked={force} onChange={(e) => { setForce(e.detail.checked); onChange(e.detail.checked); }} description="Deletes immediately with no way to recover it.">Delete without recovery</Checkbox>
    </SpaceBetween>
  );
}

function Secrets({ instance, model }: ServiceViewProps) {
  const navigate = useNavigate();
  const { readAll, write, readOnly } = useService(instance, 'secrets-manager');
  const secrets = useAsync(() => readAll<Secret>('ListSecrets', { IncludePlannedDeletion: true }, 'SecretList'), [readAll]);
  const [selected, setSelected] = useState<Secret[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, askDelete] = useDeleteSecret(write, () => { setSelected([]); secrets.reload(); });
  return (
    <ContentLayout header={<ServiceHeader model={model} description="Secrets stored in this emulator. Values stay hidden until you reveal them." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ResourceTable<Secret> variant="container" title="Secrets" items={secrets.data} loading={secrets.loading} error={secrets.error} onRefresh={secrets.reload}
          trackBy="ARN" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find secrets"
          getText={(s) => `${s.Name} ${s.Description ?? ''}`}
          emptyTitle="No secrets" emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Store a new secret</Button>}
          actions={<>
            <Button disabled={readOnly || selected.length !== 1 || Boolean(selected[0].DeletedDate)} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => askDelete(selected[0].Name)}>Delete</Button>
            <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Store a new secret</Button>
          </>}
          columns={[
            { id: 'name', header: 'Name', sortingField: 'Name', cell: (s) => <Link href={`/services/secrets-manager/${encodeURIComponent(s.Name)}`} onFollow={(e) => { e.preventDefault(); navigate(`/services/secrets-manager/${encodeURIComponent(s.Name)}`); }}>{s.Name}</Link> },
            { id: 'status', header: 'Status', cell: (s) => (s.DeletedDate ? <StatusIndicator type="stopped">Scheduled for deletion</StatusIndicator> : <StatusIndicator type="success">Active</StatusIndicator>) },
            { id: 'desc', header: 'Description', cell: (s) => s.Description || '—' },
            { id: 'changed', header: 'Last changed', sortingField: 'LastChangedDate', cell: (s) => formatDateTime(s.LastChangedDate) },
          ]} />
        {creating && <CreateSecretModal write={write} onClose={() => setCreating(false)} onDone={secrets.reload} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function CreateSecretModal({ write, onClose, onDone }: { write: Write; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [description, setDescription] = useState('');
  const error = name && !SECRET_NAME.test(name) ? 'Letters, numbers and /_+=.@- only.' : undefined;
  return (
    <FormModal title="Store a new secret" submitLabel="Store secret" disabled={!name || !value || Boolean(error)} onClose={onClose}
      onSubmit={async () => { await write('CreateSecret', { Name: name, SecretString: value, Description: description || undefined }, `Stored ${name}`); onDone(); }}>
      <FormField label="Secret name" errorText={error} constraintText="Use slashes to organize, for example prod/db/password."><Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired /></FormField>
      <FormField label="Secret value" description='Plain text or JSON, for example {"username": "app", "password": "…"}.' stretch>
        <Textarea value={value} onChange={(e) => setValue(e.detail.value)} rows={5} spellcheck={false} ariaRequired />
      </FormField>
      <FormField label={<span>Description <i>- optional</i></span>}><Input value={description} onChange={(e) => setDescription(e.detail.value)} /></FormField>
    </FormModal>
  );
}

function SecretDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'secrets-manager');
  const secret = useAsync(() => read<Secret>('DescribeSecret', { SecretId: name }), [read, name]);
  const [editing, setEditing] = useState(false);
  const [revealKey, setRevealKey] = useState(0);
  const [confirmNode, askDelete] = useDeleteSecret(write, () => navigate('/services/secrets-manager'));
  const deleted = Boolean(secret.data?.DeletedDate);
  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: name, href: `/services/secrets-manager/${encodeURIComponent(name)}` }]} title={name} description={secret.data?.ARN}
        actions={<>
          {deleted
            ? <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={async () => { await write('RestoreSecret', { SecretId: name }, `Restored ${name}`); secret.reload(); }}>Cancel deletion</Button>
            : <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => askDelete(name)}>Delete</Button>}
          <Button variant="primary" disabled={readOnly || deleted} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => setEditing(true)}>Update value</Button>
        </>} />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        {secret.error ? <ErrorAlert error={secret.error} onRetry={secret.reload} /> : (
          <Container header={<Header variant="h2">Details</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Status', value: deleted ? <StatusIndicator type="stopped">Scheduled for deletion (requested {formatDateTime(secret.data?.DeletedDate)})</StatusIndicator> : <StatusIndicator type="success">Active</StatusIndicator> },
              { label: 'Created', value: formatDateTime(secret.data?.CreatedDate) },
              { label: 'Last changed', value: formatDateTime(secret.data?.LastChangedDate) },
              { label: 'Encryption key', value: secret.data?.KmsKeyId ?? 'aws/secretsmanager' },
              { label: 'Rotation', value: secret.data?.RotationEnabled ? 'On' : 'Off' },
              { label: 'Description', value: secret.data?.Description || '—' },
              { label: 'Tags', value: secret.data?.Tags?.map((t) => `${t.Key}=${t.Value}`).join(', ') || '—' },
            ]} />
          </Container>
        )}
        <Container header={<Header variant="h2" description="Retrieving the value is recorded as a GetSecretValue call only if console calls are recorded.">Secret value</Header>}>
          {deleted ? <Box color="text-body-secondary">Secrets scheduled for deletion can't be read.</Box> : (
            <SecretValue key={revealKey} load={() => read<{ SecretString?: string; SecretBinary?: string }>('GetSecretValue', { SecretId: name }).then((r) => r.SecretString ?? r.SecretBinary ?? '')} />
          )}
        </Container>
        {editing && (
          <UpdateValueModal name={name} write={write} onClose={() => setEditing(false)} onDone={() => { setRevealKey((k) => k + 1); secret.reload(); }} />
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

function UpdateValueModal({ name, write, onClose, onDone }: { name: string; write: Write; onClose(): void; onDone(): void }) {
  const [value, setValue] = useState('');
  return (
    <FormModal title={`Update ${name}`} submitLabel="Save new version" disabled={!value} onClose={onClose}
      description="Creates a new version labelled AWSCURRENT. The previous one becomes AWSPREVIOUS."
      onSubmit={async () => { await write('PutSecretValue', { SecretId: name, SecretString: value }, 'Secret updated'); onDone(); }}>
      <FormField label="New secret value" stretch><Textarea value={value} onChange={(e) => setValue(e.detail.value)} rows={5} spellcheck={false} autoFocus ariaRequired /></FormField>
    </FormModal>
  );
}
