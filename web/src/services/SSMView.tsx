import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import RadioGroup from '@cloudscape-design/components/radio-group';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Textarea from '@cloudscape-design/components/textarea';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable, SecretValue } from './_shared';
import { Code, ErrorAlert, useConfirm } from '../components/common';
import { useAsync } from '../lib/hooks';
import { formatDateTime } from '../lib/format';

type ParamType = 'String' | 'StringList' | 'SecureString';
interface ParamMeta { Name: string; ARN?: string; Type: ParamType; Version?: number; LastModifiedDate?: string; LastModifiedUser?: string; Description?: string; Tier?: string; KeyId?: string; DataType?: string }
interface Param { Name: string; Type: ParamType; Value: string; Version?: number }

type Write = ReturnType<typeof useService>['write'];

const PARAM_NAME = /^\/?[a-zA-Z0-9_.\-/]{1,2048}$/;
const detailHref = (name: string) => `/services/ssm/parameter?name=${encodeURIComponent(name)}`;

export default function SSMView({ instance, model, subpath }: ServiceViewProps) {
  const [params] = useSearchParams();
  const name = params.get('name');
  return subpath === 'parameter' && name ? <ParameterDetail instance={instance} model={model} name={name} /> : <Parameters instance={instance} model={model} subpath="" />;
}

function Parameters({ instance, model }: ServiceViewProps) {
  const navigate = useNavigate();
  const { readAll, write, readOnly } = useService(instance, 'ssm');
  const params = useAsync(() => readAll<ParamMeta>('DescribeParameters', { MaxResults: 50 }, 'Parameters'), [readAll]);
  const [selected, setSelected] = useState<ParamMeta[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  return (
    <ContentLayout header={<ServiceHeader model={model} description="Parameter Store parameters in this emulator. Use slashes in names to build a hierarchy." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ResourceTable<ParamMeta> variant="container" title="My parameters" items={params.data} loading={params.loading} error={params.error} onRefresh={params.reload}
          trackBy="Name" selectionType="multi" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find parameters by name or path"
          getText={(p) => `${p.Name} ${p.Type} ${p.Description ?? ''}`}
          emptyTitle="No parameters" emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create parameter</Button>}
          actions={<>
            <Button disabled={readOnly || selected.length === 0} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => {
              const names = selected.map((p) => p.Name);
              confirm({
                title: names.length === 1 ? `Delete ${names[0]}?` : `Delete ${names.length} parameters?`,
                body: names.length === 1 ? 'The parameter and all its versions are deleted.' : <Box>These parameters and all their versions are deleted:<ul>{names.map((n) => <li key={n} className="es-mono">{n}</li>)}</ul></Box>,
                onConfirm: async () => {
                  const invalid: string[] = [];
                  for (let i = 0; i < names.length; i += 10) {
                    const r = await write<{ InvalidParameters?: string[] }>('DeleteParameters', { Names: names.slice(i, i + 10) });
                    invalid.push(...(r.InvalidParameters ?? []));
                  }
                  setSelected([]);
                  params.reload();
                  if (invalid.length) throw new Error(`Not found: ${invalid.join(', ')}`);
                },
              });
            }}>Delete</Button>
            <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create parameter</Button>
          </>}
          columns={[
            { id: 'name', header: 'Name', sortingField: 'Name', cell: (p) => <Link href={detailHref(p.Name)} onFollow={(e) => { e.preventDefault(); navigate(detailHref(p.Name)); }}><span className="es-mono">{p.Name}</span></Link> },
            { id: 'type', header: 'Type', sortingField: 'Type', cell: (p) => p.Type },
            { id: 'tier', header: 'Tier', cell: (p) => p.Tier ?? 'Standard' },
            { id: 'version', header: 'Version', sortingField: 'Version', cell: (p) => p.Version ?? '—' },
            { id: 'modified', header: 'Last modified', sortingField: 'LastModifiedDate', cell: (p) => formatDateTime(p.LastModifiedDate) },
          ]} />
        {creating && <PutParameterModal write={write} onClose={() => setCreating(false)} onDone={params.reload} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function PutParameterModal({ write, existing, onClose, onDone }: { write: Write; existing?: { name: string; type: ParamType }; onClose(): void; onDone(): void }) {
  const [name, setName] = useState(existing?.name ?? '');
  const [type, setType] = useState<ParamType>(existing?.type ?? 'String');
  const [value, setValue] = useState('');
  const [description, setDescription] = useState('');
  const nameError = name && (!PARAM_NAME.test(name) || /^\/?aws|^\/?ssm/i.test(name)) ? 'Letters, numbers and _.-/ only; can\'t start with aws or ssm.' : undefined;
  return (
    <FormModal title={existing ? `Edit ${existing.name}` : 'Create parameter'} submitLabel={existing ? 'Save new version' : 'Create parameter'} disabled={!name || !value || Boolean(nameError)} onClose={onClose}
      description={existing ? 'Saving overwrites the value and increments the version.' : undefined}
      onSubmit={async () => {
        await write('PutParameter', { Name: name, Value: value, Type: type, Overwrite: existing ? true : undefined, Description: description || undefined }, existing ? `Updated ${name}` : `Created ${name}`);
        onDone();
      }}>
      {!existing && (
        <FormField label="Name" errorText={nameError} constraintText="For a hierarchy, use a path such as /myapp/dev/db-url.">
          <Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="/myapp/dev/db-url" autoFocus ariaRequired />
        </FormField>
      )}
      <FormField label="Type">
        <RadioGroup value={type} onChange={(e) => setType(e.detail.value as ParamType)} items={[
          { value: 'String', label: 'String', description: 'Any text.' },
          { value: 'StringList', label: 'StringList', description: 'Comma-separated values.' },
          { value: 'SecureString', label: 'SecureString', description: 'Encrypted with the aws/ssm key. Hidden until revealed.' },
        ]} />
      </FormField>
      <FormField label="Value" stretch>
        <Textarea value={value} onChange={(e) => setValue(e.detail.value)} rows={4} spellcheck={false} ariaRequired autoFocus={Boolean(existing)} />
      </FormField>
      <FormField label={<span>Description <i>- optional</i></span>}><Input value={description} onChange={(e) => setDescription(e.detail.value)} /></FormField>
    </FormModal>
  );
}

function ParameterDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'ssm');
  const [confirmNode, confirm] = useConfirm();
  const [editing, setEditing] = useState(false);
  const [version, setVersion] = useState(0);
  const meta = useAsync(() => read<{ Parameters?: ParamMeta[] }>('DescribeParameters', { ParameterFilters: [{ Key: 'Name', Option: 'Equals', Values: [name] }] })
    .then((r) => {
      const p = r.Parameters?.find((x) => x.Name === name);
      if (!p) throw new Error(`Parameter ${name} not found.`);
      return p;
    }), [read, name, version]);
  const secure = meta.data?.Type === 'SecureString';
  const plain = useAsync(async () => (meta.data && !secure ? read<{ Parameter: Param }>('GetParameter', { Name: name }).then((r) => r.Parameter.Value) : undefined), [read, name, meta.data, secure]);

  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: name, href: detailHref(name) }]} title={name} description={meta.data?.Description || meta.data?.ARN}
        actions={<>
          <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => confirm({
            title: `Delete ${name}?`, body: 'The parameter and all its versions are deleted.',
            onConfirm: async () => { await write('DeleteParameter', { Name: name }, `Deleted ${name}`); navigate('/services/ssm'); },
          })}>Delete</Button>
          <Button variant="primary" disabled={readOnly || !meta.data} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => setEditing(true)}>Edit</Button>
        </>} />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        {meta.error ? <ErrorAlert error={meta.error} onRetry={meta.reload} /> : (
          <Container header={<Header variant="h2">Details</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Type', value: meta.data?.Type ?? '—' },
              { label: 'Version', value: meta.data?.Version ?? '—' },
              { label: 'Tier', value: meta.data?.Tier ?? 'Standard' },
              { label: 'Data type', value: meta.data?.DataType ?? 'text' },
              { label: 'Last modified', value: formatDateTime(meta.data?.LastModifiedDate) },
              { label: 'Last modified by', value: <span className="es-mono">{meta.data?.LastModifiedUser ?? '—'}</span> },
              ...(secure ? [{ label: 'KMS key', value: meta.data?.KeyId ?? 'alias/aws/ssm' }] : []),
            ]} />
          </Container>
        )}
        {meta.data && (
          <Container header={<Header variant="h2">Value</Header>}>
            {secure
              ? <SecretValue key={version} label="SecureString value" load={() => read<{ Parameter: Param }>('GetParameter', { Name: name, WithDecryption: true }).then((r) => r.Parameter.Value)} />
              : plain.error ? <ErrorAlert error={plain.error} onRetry={plain.reload} />
              : plain.data === undefined ? <Box color="text-body-secondary">Loading…</Box>
              : meta.data.Type === 'StringList'
                ? <SpaceBetween size="xxs">{plain.data.split(',').map((v, i) => <span key={i} className="es-mono">{v}</span>)}</SpaceBetween>
                : <Code content={plain.data} />}
          </Container>
        )}
        {editing && meta.data && (
          <PutParameterModal write={write} existing={{ name, type: meta.data.Type }} onClose={() => setEditing(false)} onDone={() => setVersion((v) => v + 1)} />
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}
