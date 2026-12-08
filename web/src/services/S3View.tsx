import { useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Icon from '@cloudscape-design/components/icon';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable, fileToBase64 } from './_shared';
import { Code, ErrorAlert, useConfirm } from '../components/common';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatBytes, formatDateTime, prettyBody } from '../lib/format';

interface Bucket { Name: string; CreationDate?: string }
interface S3Object { Key: string; Size?: number; LastModified?: string; StorageClass?: string; ETag?: string }
interface Row { kind: 'folder' | 'object'; key: string; name: string; size?: number; modified?: string; storageClass?: string }

const PREVIEW_LIMIT = 256 * 1024;
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

export default function S3View({ instance, model, subpath }: ServiceViewProps) {
  const [params] = useSearchParams();
  const bucket = decodeURIComponent(subpath.split('/')[0] ?? '');
  const key = params.get('key');
  if (bucket && key) return <ObjectDetail instance={instance} model={model} bucket={bucket} objectKey={key} />;
  if (bucket) return <Objects instance={instance} model={model} bucket={bucket} prefix={params.get('prefix') ?? ''} />;
  return <Buckets instance={instance} model={model} subpath="" />;
}

function Buckets({ instance, model }: ServiceViewProps) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 's3');
  const buckets = useAsync(() => read<{ Buckets?: Bucket[] }>('ListBuckets').then((r) => r.Buckets ?? []), [read]);
  const [selected, setSelected] = useState<Bucket[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [confirmNode, confirm] = useConfirm();
  const nameError = name && !BUCKET_NAME.test(name) ? '3–63 characters: lowercase letters, numbers, dots and hyphens; start and end with a letter or number.' : undefined;

  const [checking, setChecking] = useState(false);

  const remove = async (b: Bucket) => {
    setChecking(true);
    const nonEmpty = await bucketHasObjects(read, b.Name).finally(() => setChecking(false));
    confirm({
      title: `Delete bucket ${b.Name}?`,
      body: nonEmpty
        ? <><b>{b.Name}</b> is not empty. <b>Empty and delete</b> permanently deletes every object in it (including old versions and delete markers), then deletes the bucket.</>
        : <><b>{b.Name}</b> is permanently deleted from this emulator.</>,
      confirmLabel: nonEmpty ? 'Empty and delete' : 'Delete',
      onConfirm: async () => {
        const removed = nonEmpty ? await emptyBucket(read, write, b.Name) : 0;
        await write('DeleteBucket', { Bucket: b.Name }, removed
          ? `Deleted ${removed} object${removed === 1 ? '' : 's'} and bucket ${b.Name}`
          : `Deleted bucket ${b.Name}`);
        setSelected([]);
        buckets.reload();
      },
    });
  };

  return (
    <ContentLayout header={<ServiceHeader model={model} description="Buckets and objects in this emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ResourceTable<Bucket>
          variant="container"
          title="Buckets"
          items={buckets.data}
          loading={buckets.loading}
          error={buckets.error}
          onRefresh={buckets.reload}
          trackBy="Name"
          selectionType="single"
          selectedItems={selected}
          onSelectionChange={setSelected}
          filterPlaceholder="Find buckets"
          emptyTitle="No buckets"
          emptyBody="Create a bucket here, or with aws s3 mb s3://my-bucket."
          emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create bucket</Button>}
          actions={
            <>
              <Button loading={checking} disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => void remove(selected[0])}>Delete</Button>
              <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create bucket</Button>
            </>
          }
          columns={[
            { id: 'name', header: 'Name', sortingField: 'Name', cell: (b) => <Link href={`/services/s3/${encodeURIComponent(b.Name)}`} onFollow={(e) => { e.preventDefault(); navigate(`/services/s3/${encodeURIComponent(b.Name)}`); }}>{b.Name}</Link> },
            { id: 'created', header: 'Created', sortingField: 'CreationDate', cell: (b) => formatDateTime(b.CreationDate) },
          ]}
        />
        {creating && (
          <FormModal title="Create bucket" submitLabel="Create bucket" disabled={!name || Boolean(nameError)} onClose={() => { setCreating(false); setName(''); }}
            onSubmit={async () => { await write('CreateBucket', { Bucket: name }, `Created bucket ${name}`); buckets.reload(); }}>
            <FormField label="Bucket name" errorText={nameError} constraintText="Bucket names are global in AWS; in the emulator they only need to be unique here.">
              <Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="my-bucket" autoFocus ariaRequired />
            </FormField>
          </FormModal>
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

type S3Read = ReturnType<typeof useService>['read'];
type S3Write = ReturnType<typeof useService>['write'];
interface ObjectId { Key: string; VersionId?: string }
interface ListVersionsOutput {
  Versions?: ObjectId[]; DeleteMarkers?: ObjectId[]; IsTruncated?: boolean; NextKeyMarker?: string; NextVersionIdMarker?: string;
}

/** True when the bucket holds any object, version or delete marker. Unknown (lookup failed) counts as empty. */
async function bucketHasObjects(read: S3Read, bucket: string): Promise<boolean> {
  try {
    const r = await read<{ Contents?: S3Object[]; KeyCount?: number }>('ListObjectsV2', { Bucket: bucket, MaxKeys: 1 });
    if ((r.KeyCount ?? r.Contents?.length ?? 0) > 0) return true;
  } catch { return false; }
  try {
    const v = await read<ListVersionsOutput>('ListObjectVersions', { Bucket: bucket, MaxKeys: 1 });
    return (v.Versions?.length ?? 0) + (v.DeleteMarkers?.length ?? 0) > 0;
  } catch { return false; }
}

async function deleteBatch(write: S3Write, bucket: string, objects: ObjectId[]): Promise<number> {
  if (objects.length === 0) return 0;
  const r = await write<{ Errors?: Array<{ Key?: string; Code?: string; Message?: string }> }>(
    'DeleteObjects', { Bucket: bucket, Delete: { Objects: objects, Quiet: true } });
  if (r.Errors?.length) {
    const e = r.Errors[0];
    throw new Error(`${r.Errors.length} object(s) could not be deleted; first: ${e.Key ?? '?'}: ${e.Message ?? e.Code ?? 'unknown error'}`);
  }
  return objects.length;
}

/** Deletes every version and delete marker, then any remaining current objects, in batches of 1000. Returns the number deleted. */
async function emptyBucket(read: S3Read, write: S3Write, bucket: string): Promise<number> {
  let deleted = 0;
  let KeyMarker: string | undefined;
  let VersionIdMarker: string | undefined;
  for (;;) {
    let r: ListVersionsOutput;
    // ListObjectVersions unsupported or failing: fall back to current objects only.
    try { r = await read<ListVersionsOutput>('ListObjectVersions', { Bucket: bucket, MaxKeys: 1000, KeyMarker, VersionIdMarker }); } catch { break; }
    const ids = [...(r.Versions ?? []), ...(r.DeleteMarkers ?? [])]
      .map((o) => (o.VersionId && o.VersionId !== 'null' ? { Key: o.Key, VersionId: o.VersionId } : { Key: o.Key }));
    for (let i = 0; i < ids.length; i += 1000) deleted += await deleteBatch(write, bucket, ids.slice(i, i + 1000));
    if (!r.IsTruncated || !r.NextKeyMarker) break;
    KeyMarker = r.NextKeyMarker;
    VersionIdMarker = r.NextVersionIdMarker;
  }
  // Current objects (also catches anything ListObjectVersions missed). Re-list from the start since each pass deletes the page.
  for (let pass = 0; pass < 10000; pass++) {
    const r = await read<{ Contents?: S3Object[] }>('ListObjectsV2', { Bucket: bucket, MaxKeys: 1000 });
    const keys = (r.Contents ?? []).map((o) => ({ Key: o.Key }));
    if (keys.length === 0) break;
    deleted += await deleteBatch(write, bucket, keys);
  }
  return deleted;
}

function prefixTrail(bucket: string, prefix: string) {
  const parts = prefix.split('/').filter(Boolean);
  const trail = [{ text: bucket, href: `/services/s3/${encodeURIComponent(bucket)}` }];
  let acc = '';
  for (const p of parts) {
    acc += `${p}/`;
    trail.push({ text: p, href: `/services/s3/${encodeURIComponent(bucket)}?prefix=${encodeURIComponent(acc)}` });
  }
  return trail;
}

function Objects({ instance, model, bucket, prefix }: Omit<ServiceViewProps, 'subpath'> & { bucket: string; prefix: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 's3');
  const [selected, setSelected] = useState<Row[]>([]);
  const [uploading, setUploading] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const base = `/services/s3/${encodeURIComponent(bucket)}`;

  const rows = useAsync(async () => {
    const out: Row[] = [];
    let token: string | undefined;
    for (let page = 0; page < 10; page++) {
      const r = await read<{ Contents?: S3Object[]; CommonPrefixes?: Array<{ Prefix: string }>; NextContinuationToken?: string; IsTruncated?: boolean }>(
        'ListObjectsV2', { Bucket: bucket, Prefix: prefix || undefined, Delimiter: '/', ContinuationToken: token });
      for (const p of r.CommonPrefixes ?? []) out.push({ kind: 'folder', key: p.Prefix, name: p.Prefix.slice(prefix.length) });
      for (const o of r.Contents ?? []) {
        if (o.Key === prefix) continue; // folder placeholder object
        out.push({ kind: 'object', key: o.Key, name: o.Key.slice(prefix.length), size: o.Size, modified: o.LastModified, storageClass: o.StorageClass });
      }
      if (!r.IsTruncated || !r.NextContinuationToken) break;
      token = r.NextContinuationToken;
    }
    return out;
  }, [read, bucket, prefix]);

  const openRow = (r: Row) => navigate(r.kind === 'folder' ? `${base}?prefix=${encodeURIComponent(r.key)}` : `${base}?key=${encodeURIComponent(r.key)}`);
  const objects = selected.filter((r) => r.kind === 'object');

  const removeSelected = () => confirm({
    title: objects.length === 1 ? `Delete ${objects[0].name}?` : `Delete ${objects.length} objects?`,
    body: 'Deleted objects cannot be recovered (versioning is not shown here).',
    confirmLabel: 'Delete',
    onConfirm: async () => {
      await write('DeleteObjects', { Bucket: bucket, Delete: { Objects: objects.map((o) => ({ Key: o.key })), Quiet: true } }, `Deleted ${objects.length} object${objects.length === 1 ? '' : 's'}`);
      setSelected([]);
      rows.reload();
    },
  });

  return (
    <ContentLayout header={<ServiceHeader model={model} trail={prefixTrail(bucket, prefix)} title={prefix ? prefix : bucket} description={prefix ? `In bucket ${bucket}` : 'Objects in this bucket'} />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ResourceTable<Row>
          variant="container"
          title="Objects"
          items={rows.data}
          loading={rows.loading}
          error={rows.error}
          onRefresh={rows.reload}
          trackBy="key"
          selectionType="multi"
          selectedItems={selected}
          onSelectionChange={setSelected}
          filterPlaceholder="Find objects by name"
          getText={(r) => r.name}
          emptyTitle={prefix ? 'This folder is empty' : 'No objects'}
          emptyBody="Upload a file, or copy one with aws s3 cp."
          emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setUploading(true)}>Upload</Button>}
          actions={
            <>
              {prefix && <Button iconName="arrow-left" onClick={() => {
                const up = prefix.split('/').filter(Boolean).slice(0, -1).join('/');
                navigate(up ? `${base}?prefix=${encodeURIComponent(`${up}/`)}` : base);
              }}>Up</Button>}
              <Button disabled={readOnly || objects.length === 0} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={removeSelected}>Delete</Button>
              <Button variant="primary" iconName="upload" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setUploading(true)}>Upload</Button>
            </>
          }
          columns={[
            {
              id: 'name', header: 'Name', sortingField: 'name', cell: (r) => (
                <SpaceBetween direction="horizontal" size="xxs" alignItems="center">
                  <Icon name={r.kind === 'folder' ? 'folder' : 'file'} />
                  <Link href={r.kind === 'folder' ? `${base}?prefix=${encodeURIComponent(r.key)}` : `${base}?key=${encodeURIComponent(r.key)}`} onFollow={(e) => { e.preventDefault(); openRow(r); }}>{r.name}</Link>
                </SpaceBetween>
              ),
            },
            { id: 'size', header: 'Size', sortingField: 'size', cell: (r) => (r.kind === 'folder' ? '—' : formatBytes(r.size)) },
            { id: 'modified', header: 'Last modified', sortingField: 'modified', cell: (r) => formatDateTime(r.modified) },
            { id: 'class', header: 'Storage class', cell: (r) => r.storageClass ?? '—' },
          ]}
        />
        {uploading && <UploadModal bucket={bucket} prefix={prefix} write={write} onClose={() => setUploading(false)} onDone={rows.reload} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function UploadModal({ bucket, prefix, write, onClose, onDone }: {
  bucket: string;
  prefix: string;
  write: ReturnType<typeof useService>['write'];
  onClose(): void;
  onDone(): void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [key, setKey] = useState(prefix);
  return (
    <FormModal title="Upload object" submitLabel="Upload" disabled={!file || !key || key.endsWith('/')} onClose={onClose}
      description={`Uploads to s3://${bucket}/. Files over a few MB are better copied with the AWS CLI.`}
      onSubmit={async () => {
        if (!file) return;
        const body = await fileToBase64(file);
        await write('PutObject', { Bucket: bucket, Key: key, Body: `base64:${body}`, ContentType: file.type || 'application/octet-stream' }, `Uploaded ${key}`);
        onDone();
      }}>
      <FormField label="File">
        <SpaceBetween direction="horizontal" size="xs" alignItems="center">
          <Button iconName="upload" onClick={() => fileInput.current?.click()}>Choose file</Button>
          <Box>{file ? `${file.name} (${formatBytes(file.size)})` : 'No file chosen'}</Box>
        </SpaceBetween>
        <input ref={fileInput} type="file" hidden aria-label="File to upload" onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) { setFile(f); setKey(`${prefix}${f.name}`); }
        }} />
      </FormField>
      <FormField label="Object key" description="The full path of the object in the bucket.">
        <Input value={key} onChange={(e) => setKey(e.detail.value)} ariaRequired />
      </FormField>
    </FormModal>
  );
}

interface Head { ContentLength?: number; ContentType?: string; LastModified?: string; ETag?: string; StorageClass?: string; Metadata?: Record<string, string>; ServerSideEncryption?: string }

function ObjectDetail({ instance, model, bucket, objectKey }: Omit<ServiceViewProps, 'subpath'> & { bucket: string; objectKey: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 's3');
  const [confirmNode, confirm] = useConfirm();
  const head = useAsync(() => read<Head>('HeadObject', { Bucket: bucket, Key: objectKey }), [read, bucket, objectKey]);
  const size = head.data?.ContentLength ?? 0;
  const previewable = head.data && size <= PREVIEW_LIMIT;
  const body = useAsync(async () => {
    if (!previewable) return undefined;
    const r = await read<{ Body?: string }>('GetObject', { Bucket: bucket, Key: objectKey });
    return r.Body ?? '';
  }, [read, bucket, objectKey, previewable]);

  const folder = objectKey.includes('/') ? objectKey.slice(0, objectKey.lastIndexOf('/') + 1) : '';
  const name = objectKey.slice(folder.length);
  const trail = [...prefixTrail(bucket, folder), { text: name, href: `/services/s3/${encodeURIComponent(bucket)}?key=${encodeURIComponent(objectKey)}` }];
  const preview = useMemo(() => {
    if (body.data === undefined) return undefined;
    if (body.data.startsWith('base64:')) return { binary: true as const };
    return { binary: false as const, ...prettyBody(body.data, head.data?.ContentType) };
  }, [body.data, head.data?.ContentType]);

  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={trail} title={name} description={`s3://${bucket}/${objectKey}`}
        actions={
          <>
            <Button iconName="download" href={api.objectUrl(instance.id, bucket, objectKey)} download={name}>Download</Button>
            <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => confirm({
              title: `Delete ${name}?`, body: 'This object will be removed from the bucket.',
              onConfirm: async () => {
                await write('DeleteObject', { Bucket: bucket, Key: objectKey }, `Deleted ${name}`);
                navigate(`/services/s3/${encodeURIComponent(bucket)}${folder ? `?prefix=${encodeURIComponent(folder)}` : ''}`);
              },
            })}>Delete</Button>
          </>
        } />
    }>
      <SpaceBetween size="l">
        {confirmNode}
        {head.error ? <ErrorAlert error={head.error} onRetry={head.reload} /> : (
          <Container header={<Header variant="h2">Properties</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Size', value: head.data ? formatBytes(head.data.ContentLength) : '…' },
              { label: 'Content type', value: head.data?.ContentType ?? '—' },
              { label: 'Last modified', value: formatDateTime(head.data?.LastModified) },
              { label: 'ETag', value: <span className="es-mono">{head.data?.ETag ?? '—'}</span> },
              { label: 'Storage class', value: head.data?.StorageClass ?? 'STANDARD' },
              { label: 'Encryption', value: head.data?.ServerSideEncryption ?? '—' },
              ...Object.entries(head.data?.Metadata ?? {}).map(([k, v]) => ({ label: `x-amz-meta-${k}`, value: v })),
            ]} />
          </Container>
        )}
        <Container header={<Header variant="h2">Preview</Header>}>
          {head.data && !previewable && <Alert type="info">Objects larger than {formatBytes(PREVIEW_LIMIT)} aren't previewed. Download it instead.</Alert>}
          {body.error && <ErrorAlert error={body.error} onRetry={body.reload} />}
          {body.loading && previewable && <Box color="text-body-secondary">Loading…</Box>}
          {preview?.binary && <Box color="text-body-secondary">This object is binary. Download it to view.</Box>}
          {preview && !preview.binary && (preview.text ? <Code content={preview.text} language={preview.language === 'text' ? 'text' : preview.language} /> : <Box color="text-body-secondary">Empty object</Box>)}
        </Container>
      </SpaceBetween>
    </ContentLayout>
  );
}
