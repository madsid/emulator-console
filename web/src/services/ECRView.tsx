import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Alert from '@cloudscape-design/components/alert';
import AttributeEditor from '@cloudscape-design/components/attribute-editor';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown, { type ButtonDropdownProps } from '@cloudscape-design/components/button-dropdown';
import Checkbox from '@cloudscape-design/components/checkbox';
import CollectionPreferences, { type CollectionPreferencesProps } from '@cloudscape-design/components/collection-preferences';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import Modal from '@cloudscape-design/components/modal';
import Pagination from '@cloudscape-design/components/pagination';
import RadioGroup from '@cloudscape-design/components/radio-group';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import TextFilter from '@cloudscape-design/components/text-filter';
import Toggle from '@cloudscape-design/components/toggle';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, JsonField, READ_ONLY_HINT, ReadOnlyAlert, jsonIsObject } from './_shared';
import { Code, EmptyState, ErrorAlert, InternalLink, JsonCode, useConfirm } from '../components/common';
import { useAsync, useLocalStorage } from '../lib/hooks';
import { useApp } from '../lib/app-context';
import { formatBytes, formatDateTime } from '../lib/format';

type Instance = ServiceViewProps['instance'];
type Svc = ReturnType<typeof useService>;
const BASE = '/services/ecr';

interface Repository {
  repositoryArn: string;
  registryId?: string;
  repositoryName: string;
  repositoryUri: string;
  createdAt?: string;
  imageTagMutability?: string;
  imageScanningConfiguration?: { scanOnPush?: boolean };
  encryptionConfiguration?: { encryptionType?: string; kmsKey?: string };
}

interface ImageDetail {
  registryId?: string;
  repositoryName?: string;
  imageDigest: string;
  imageTags?: string[];
  imageSizeInBytes?: number;
  imagePushedAt?: string;
  imageManifestMediaType?: string;
  artifactMediaType?: string;
  lastRecordedPullTime?: string;
  imageScanStatus?: { status?: string; description?: string };
  imageStatus?: string;
}

interface Tag { Key: string; Value?: string }

const REPO_NAME = /^(?=.{2,256}$)(?:[a-z0-9]+(?:[._-][a-z0-9]+)*\/)*[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const REPO_NAME_HELP = '2–256 lowercase letters, numbers, hyphens, underscores, periods and forward slashes. Start with a letter or number.';

const repoHref = (name: string) => `${BASE}/repositories/${name.split('/').map(encodeURIComponent).join('/')}`;

export default function ECRView({ instance, model, subpath }: ServiceViewProps) {
  const parts = subpath.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  if (parts[0] === 'repositories' && parts.length > 1) return <RepositoryDetail instance={instance} model={model} name={parts.slice(1).join('/')} />;
  return <Repositories instance={instance} model={model} />;
}

// ---------------------------------------------------------------------------
// Shared bits

function Mono({ children }: { children: ReactNode }) {
  return <span className="es-mono">{children}</span>;
}

function Copyable({ text, display }: { text?: string; display?: string }) {
  if (!text) return <>—</>;
  return <CopyToClipboard variant="inline" textToCopy={text} textToDisplay={display} copySuccessText="Copied" copyErrorText="Copy failed" />;
}

function notFound(e: unknown, code: string) {
  return e instanceof Error && e.message.startsWith(code);
}

function shortDigest(d: string) {
  return `${d.slice(0, 19)}…`;
}

function artifactType(i: ImageDetail) {
  const m = i.imageManifestMediaType ?? '';
  if (m.includes('index') || m.includes('manifest.list')) return 'Image Index';
  if (i.artifactMediaType && !i.artifactMediaType.includes('container.image') && !i.artifactMediaType.includes('image.config')) return 'Artifact';
  return 'Image';
}

interface Col<T> { id: string; header: string; cell(item: T): ReactNode; sortingField?: string; sortingComparator?(a: T, b: T): number }

/** Table with filtering, sorting, pagination and preferences. */
function ConsoleTable<T>({
  title, description, items, loading, error, onRefresh, columns, trackBy, selectionType, selectedItems, onSelectionChange, actions,
  emptyTitle, emptyBody, emptyAction, filterPlaceholder, prefsKey, getText, variant = 'container',
}: {
  title: string;
  description?: ReactNode;
  items?: T[];
  loading: boolean;
  error?: Error;
  onRefresh(): void;
  columns: Col<T>[];
  trackBy: (item: T) => string;
  selectionType?: 'single' | 'multi';
  selectedItems?: T[];
  onSelectionChange?(items: T[]): void;
  actions?: ReactNode;
  emptyTitle: string;
  emptyBody?: ReactNode;
  emptyAction?: ReactNode;
  filterPlaceholder: string;
  prefsKey: string;
  getText(item: T): string;
  variant?: TableProps.Variant;
}) {
  const [prefs, setPrefs] = useLocalStorage<CollectionPreferencesProps.Preferences>(`emulator-console.ecr.${prefsKey}`, { pageSize: 25, wrapLines: false, stripedRows: false, contentDensity: 'comfortable' });
  const display = useMemo(() => {
    const saved = (prefs.contentDisplay ?? []) as Array<{ id: string; visible: boolean }>;
    const known = saved.filter((d) => columns.some((c) => c.id === d.id));
    return [...known, ...columns.filter((c) => !known.some((d) => d.id === c.id)).map((c) => ({ id: c.id, visible: true }))];
  }, [prefs.contentDisplay, columns]);
  const clear = useRef<() => void>(() => undefined);
  const all = items ?? [];
  const { items: page, collectionProps, filterProps, paginationProps, filteredItemsCount, actions: coll } = useCollection(all, {
    filtering: {
      empty: error ? <ErrorAlert error={error} onRetry={onRefresh} /> : <EmptyState title={emptyTitle} action={emptyAction}>{emptyBody}</EmptyState>,
      noMatch: <EmptyState title="No matches" action={<Button onClick={() => clear.current()}>Clear filter</Button>}>Nothing matches this filter.</EmptyState>,
      filteringFunction: (item, text) => getText(item).toLowerCase().includes(text.toLowerCase()),
    },
    pagination: { pageSize: prefs.pageSize ?? 25 },
    sorting: {},
  });
  useEffect(() => { clear.current = () => coll.setFiltering(''); });
  const counter = selectedItems?.length ? `(${selectedItems.length}/${all.length})` : `(${all.length})`;
  return (
    <Table
      {...collectionProps}
      variant={variant}
      resizableColumns
      wrapLines={prefs.wrapLines}
      stripedRows={prefs.stripedRows}
      contentDensity={prefs.contentDensity}
      loading={loading && !items}
      loadingText="Loading"
      items={page}
      trackBy={trackBy}
      columnDefinitions={columns.map((c) => ({ id: c.id, header: c.header, cell: c.cell, sortingField: c.sortingField, sortingComparator: c.sortingComparator }))}
      columnDisplay={display}
      selectionType={selectionType}
      selectedItems={selectedItems}
      onSelectionChange={onSelectionChange ? (e) => onSelectionChange(e.detail.selectedItems) : undefined}
      ariaLabels={selectionType ? { itemSelectionLabel: (_d, item) => `Select ${trackBy(item)}`, allItemsSelectionLabel: () => 'Select all', selectionGroupLabel: title } : undefined}
      header={
        <Header variant="h2" counter={items ? counter : undefined} description={description}
          actions={<SpaceBetween direction="horizontal" size="xs"><Button iconName="refresh" ariaLabel={`Refresh ${title.toLowerCase()}`} loading={loading && Boolean(items)} onClick={onRefresh} />{actions}</SpaceBetween>}>
          {title}
        </Header>
      }
      filter={<TextFilter {...filterProps} filteringPlaceholder={filterPlaceholder} filteringAriaLabel={filterPlaceholder} countText={filterProps.filteringText ? `${filteredItemsCount ?? 0} matches` : undefined} />}
      pagination={<Pagination {...paginationProps} />}
      preferences={
        <CollectionPreferences
          title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel"
          preferences={{ ...prefs, contentDisplay: display }}
          onConfirm={(e) => setPrefs(e.detail)}
          pageSizePreference={{ title: 'Page size', options: [10, 25, 50, 100].map((n) => ({ value: n, label: `${n} resources` })) }}
          wrapLinesPreference={{ label: 'Wrap lines', description: 'Show all text in each cell.' }}
          stripedRowsPreference={{ label: 'Striped rows', description: 'Shade every other row.' }}
          contentDensityPreference={{ label: 'Compact mode', description: 'Show more rows on the screen.' }}
          contentDisplayPreference={{ title: 'Column preferences', options: columns.map((c, i) => ({ id: c.id, label: c.header, alwaysVisible: i === 0 })) }}
        />
      }
      empty={collectionProps.empty}
    />
  );
}

// ---------------------------------------------------------------------------
// Repositories

function Repositories({ instance, model }: Omit<ServiceViewProps, 'subpath'>) {
  const svc = useService(instance, 'ecr');
  const repos = useAsync(() => svc.readAll<Repository>('DescribeRepositories', {}, 'repositories', 'nextToken', 'nextToken'), [svc.readAll]);
  const [selected, setSelected] = useState<Repository[]>([]);
  const [dialog, setDialog] = useState<'create' | 'edit' | 'delete' | 'push'>();
  const sel = selected[0] && repos.data?.find((r) => r.repositoryArn === selected[0].repositoryArn);
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  const items: ButtonDropdownProps.Item[] = [
    { id: 'edit', text: 'Edit', disabled: Boolean(ro) || !sel, disabledReason: ro ?? 'Select a repository.' },
    { id: 'delete', text: 'Delete', disabled: Boolean(ro) || !sel, disabledReason: ro ?? 'Select a repository.' },
  ];
  return (
    <ContentLayout header={<ServiceHeader model={model} title="Private repositories" description="Container image repositories in this emulator's registry." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={svc.readOnly} />
        <ConsoleTable<Repository>
          title="Private repositories"
          prefsKey="repositories"
          items={repos.data}
          loading={repos.loading}
          error={repos.error}
          onRefresh={repos.reload}
          trackBy={(r) => r.repositoryArn}
          selectionType="single"
          selectedItems={sel ? [sel] : []}
          onSelectionChange={setSelected}
          filterPlaceholder="Find repositories"
          getText={(r) => `${r.repositoryName} ${r.repositoryUri}`}
          emptyTitle="No repositories"
          emptyBody="Create a repository to store container images."
          emptyAction={<Button disabled={Boolean(ro)} disabledReason={ro} onClick={() => setDialog('create')}>Create repository</Button>}
          actions={<>
            <Button disabled={!sel} onClick={() => setDialog('push')}>View push commands</Button>
            <ButtonDropdown items={items} onItemClick={(e) => setDialog(e.detail.id as 'edit' | 'delete')}>Actions</ButtonDropdown>
            <Button variant="primary" disabled={Boolean(ro)} disabledReason={ro} onClick={() => setDialog('create')}>Create repository</Button>
          </>}
          columns={[
            { id: 'name', header: 'Repository name', sortingField: 'repositoryName', cell: (r) => <InternalLink to={repoHref(r.repositoryName)}>{r.repositoryName}</InternalLink> },
            { id: 'uri', header: 'URI', cell: (r) => <Copyable text={r.repositoryUri} /> },
            { id: 'created', header: 'Created at', sortingField: 'createdAt', cell: (r) => formatDateTime(r.createdAt) },
            { id: 'mutability', header: 'Tag immutability', cell: (r) => (r.imageTagMutability?.startsWith('IMMUTABLE') ? 'Immutable' : 'Mutable') },
            { id: 'scan', header: 'Scan frequency', cell: (r) => (r.imageScanningConfiguration?.scanOnPush ? 'Scan on push' : 'Manual') },
            { id: 'encryption', header: 'Encryption type', cell: (r) => (r.encryptionConfiguration?.encryptionType === 'KMS' ? 'AWS KMS' : 'AES-256') },
          ]}
        />
      </SpaceBetween>
      {dialog === 'create' && <CreateRepositoryModal write={svc.write} onClose={() => setDialog(undefined)} onDone={repos.reload} />}
      {sel && dialog === 'edit' && <EditRepositoryModal write={svc.write} repo={sel} onClose={() => setDialog(undefined)} onDone={repos.reload} />}
      {sel && dialog === 'delete' && <DeleteRepositoryModal svc={svc} repo={sel} onClose={() => setDialog(undefined)} onDone={() => { setSelected([]); repos.reload(); }} />}
      {sel && dialog === 'push' && <PushCommandsModal instance={instance} repo={sel} onClose={() => setDialog(undefined)} />}
    </ContentLayout>
  );
}

function CreateRepositoryModal({ write, onClose, onDone }: { write: Svc['write']; onClose(): void; onDone(): void }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [mutability, setMutability] = useState('MUTABLE');
  const [scan, setScan] = useState(false);
  const [enc, setEnc] = useState('AES256');
  const [kmsKey, setKmsKey] = useState('');
  const error = name && !REPO_NAME.test(name) ? REPO_NAME_HELP : undefined;
  return (
    <FormModal title="Create repository" submitLabel="Create" size="large" onClose={onClose} disabled={!name || Boolean(error)}
      onSubmit={async () => {
        await write('CreateRepository', {
          repositoryName: name, imageTagMutability: mutability, imageScanningConfiguration: { scanOnPush: scan },
          encryptionConfiguration: enc === 'KMS' ? { encryptionType: 'KMS', kmsKey: kmsKey || undefined } : { encryptionType: 'AES256' },
        }, `Created repository ${name}`);
        onDone();
        navigate(repoHref(name));
      }}>
      <FormField label="Repository name" description="A namespace is optional, for example team/app." constraintText={REPO_NAME_HELP} errorText={error}>
        <Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="namespace/repo-name" autoFocus />
      </FormField>
      <FormField label="Image tag mutability">
        <RadioGroup value={mutability} onChange={(e) => setMutability(e.detail.value)} items={[
          { value: 'MUTABLE', label: 'Mutable', description: 'Image tags can be overwritten.' },
          { value: 'IMMUTABLE', label: 'Immutable', description: 'Pushing an existing tag fails.' },
        ]} />
      </FormField>
      <FormField label="Image scan settings">
        <Toggle checked={scan} onChange={(e) => setScan(e.detail.checked)} description="Scan each image after it's pushed.">Scan on push</Toggle>
      </FormField>
      <FormField label="Encryption settings" description="Can't be changed after the repository is created.">
        <RadioGroup value={enc} onChange={(e) => setEnc(e.detail.value)} items={[{ value: 'AES256', label: 'AES-256' }, { value: 'KMS', label: 'AWS KMS' }]} />
      </FormField>
      {enc === 'KMS' && <FormField label={<span>KMS key <i>- optional</i></span>} description="Leave empty for the AWS managed key."><Input value={kmsKey} onChange={(e) => setKmsKey(e.detail.value.trim())} placeholder="arn:aws:kms:…" /></FormField>}
    </FormModal>
  );
}

function EditRepositoryModal({ write, repo, onClose, onDone }: { write: Svc['write']; repo: Repository; onClose(): void; onDone(): void }) {
  const [mutability, setMutability] = useState(repo.imageTagMutability?.startsWith('IMMUTABLE') ? 'IMMUTABLE' : 'MUTABLE');
  const [scan, setScan] = useState(Boolean(repo.imageScanningConfiguration?.scanOnPush));
  return (
    <FormModal title={`Edit ${repo.repositoryName}`} submitLabel="Save" onClose={onClose}
      onSubmit={async () => {
        if (mutability !== (repo.imageTagMutability?.startsWith('IMMUTABLE') ? 'IMMUTABLE' : 'MUTABLE')) await write('PutImageTagMutability', { repositoryName: repo.repositoryName, imageTagMutability: mutability });
        if (scan !== Boolean(repo.imageScanningConfiguration?.scanOnPush)) await write('PutImageScanningConfiguration', { repositoryName: repo.repositoryName, imageScanningConfiguration: { scanOnPush: scan } });
        onDone();
      }}>
      <FormField label="Image tag mutability">
        <RadioGroup value={mutability} onChange={(e) => setMutability(e.detail.value)} items={[
          { value: 'MUTABLE', label: 'Mutable', description: 'Image tags can be overwritten.' },
          { value: 'IMMUTABLE', label: 'Immutable', description: 'Pushing an existing tag fails.' },
        ]} />
      </FormField>
      <Toggle checked={scan} onChange={(e) => setScan(e.detail.checked)} description="Scan each image after it's pushed.">Scan on push</Toggle>
    </FormModal>
  );
}

function DeleteRepositoryModal({ svc, repo, onClose, onDone }: { svc: Svc; repo: Repository; onClose(): void; onDone(): void }) {
  const images = useAsync(() => svc.readAll<{ imageDigest?: string }>('ListImages', { repositoryName: repo.repositoryName }, 'imageIds', 'nextToken', 'nextToken'), [svc.readAll, repo.repositoryName]);
  const count = new Set(images.data?.map((i) => i.imageDigest)).size;
  const [force, setForce] = useState(false);
  return (
    <FormModal title={`Delete repository ${repo.repositoryName}?`} submitLabel="Delete" onClose={onClose} disabled={images.loading || (count > 0 && !force)}
      onSubmit={async () => {
        await svc.write('DeleteRepository', { repositoryName: repo.repositoryName, force: force || undefined }, `Deleted ${repo.repositoryName}`);
        onDone();
      }}>
      <Box>The repository and its policies are deleted.</Box>
      {images.loading ? <StatusIndicator type="loading">Counting images</StatusIndicator> : count > 0 && (
        <Checkbox checked={force} onChange={(e) => setForce(e.detail.checked)} description="ECR refuses to delete a repository that still has images.">
          Also delete {count} image{count === 1 ? '' : 's'} (force)
        </Checkbox>
      )}
    </FormModal>
  );
}

function PushCommandsModal({ instance, repo, onClose }: { instance: Instance; repo: Repository; onClose(): void }) {
  const { read } = useService(instance, 'ecr');
  const token = useAsync(() => read<{ authorizationData?: Array<{ proxyEndpoint?: string; expiresAt?: string }> }>('GetAuthorizationToken', {}).then((r) => r.authorizationData?.[0]), [read]);
  const registry = repo.repositoryUri.split('/')[0];
  const local = repo.repositoryName.split('/').pop() ?? repo.repositoryName;
  const port = instance.emulatorPort ? ` ${instance.emulatorPort}` : '';
  const tokenHost = token.data?.proxyEndpoint?.replace(/^https?:\/\//, '');
  const steps: Array<{ text: ReactNode; cmd: string }> = [
    { text: <>Point the AWS CLI at this emulator. Run once per shell; it needs Emulator Console running.</>, cmd: `eval "$(emulator-console env${port})"` },
    { text: <>Get a token and log Docker in to the registry.</>, cmd: `aws ecr get-login-password --region ${instance.region} | docker login --username AWS --password-stdin ${registry}` },
    { text: <>Build your image. Skip this if it's already built.</>, cmd: `docker build -t ${local} .` },
    { text: <>Tag the image so you can push it to this repository.</>, cmd: `docker tag ${local}:latest ${repo.repositoryUri}:latest` },
    { text: <>Push the image.</>, cmd: `docker push ${repo.repositoryUri}:latest` },
  ];
  return (
    <Modal visible size="large" onDismiss={onClose} header={`Push commands for ${repo.repositoryName}`}
      footer={<Box float="right"><Button variant="primary" onClick={onClose}>Close</Button></Box>}>
      <SpaceBetween size="m">
        <Alert type="warning" header="This emulator's registry doesn't accept docker push">
          Docker login and pull work, but uploads fail with "unsupported: the operation is unsupported" because the registry only serves GET and HEAD.
          To add images, use the ECR API instead: InitiateLayerUpload, UploadLayerPart, CompleteLayerUpload, then PutImage.
        </Alert>
        {token.error && <ErrorAlert header="GetAuthorizationToken failed" error={token.error} onRetry={token.reload} />}
        {token.data && (
          <KeyValuePairs columns={3} items={[
            { label: 'Registry', value: <Copyable text={registry} /> },
            { label: 'Token endpoint', value: token.data.proxyEndpoint ? <Mono>{token.data.proxyEndpoint}</Mono> : '—' },
            { label: 'Token expires', value: formatDateTime(token.data.expiresAt) },
          ]} />
        )}
        {tokenHost && tokenHost !== registry && (
          <Box variant="small" color="text-body-secondary">The token's endpoint differs from the repository URI host. Log in to {registry}, the host in the repository URI.</Box>
        )}
        <ol style={{ margin: 0, paddingInlineStart: 20 }}>
          {steps.map((s, i) => (
            <li key={i} style={{ marginBlockEnd: 12 }}>
              <SpaceBetween size="xxs"><Box>{s.text}</Box><Code language="sh" content={s.cmd} /></SpaceBetween>
            </li>
          ))}
        </ol>
        <Box variant="h4">Pull</Box>
        <Code language="sh" content={`docker pull ${repo.repositoryUri}:latest`} />
        <Box variant="small" color="text-body-secondary">Docker treats 127.0.0.1 registries as insecure, so no certificate setup is needed for local hosts.</Box>
      </SpaceBetween>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Repository detail

function RepositoryDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const svc = useService(instance, 'ecr');
  const desc = useAsync(() => svc.read<{ repositories?: Repository[] }>('DescribeRepositories', { repositoryNames: [name] }).then((r) => r.repositories![0]), [svc.read, name]);
  const [dialog, setDialog] = useState<'edit' | 'delete' | 'push'>();
  const repo = desc.data;
  const tab = params.get('tab') ?? 'images';
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  return (
    <ContentLayout header={<ServiceHeader model={model} title={name} trail={[{ text: 'Private repositories', href: BASE }, { text: name, href: repoHref(name) }]}
      actions={repo && <>
        <Button onClick={() => setDialog('push')}>View push commands</Button>
        <Button disabled={Boolean(ro)} disabledReason={ro} onClick={() => setDialog('delete')}>Delete</Button>
        <Button disabled={Boolean(ro)} disabledReason={ro} onClick={() => setDialog('edit')}>Edit</Button>
      </>} />}>
      {desc.error ? <ErrorAlert error={desc.error} onRetry={desc.reload} /> : !repo ? <Box padding="l"><StatusIndicator type="loading">Loading</StatusIndicator></Box> : (
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={svc.readOnly} />
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            { id: 'images', label: 'Images', content: <Images instance={instance} repo={repo} /> },
            { id: 'lifecycle', label: 'Lifecycle policy', content: <LifecyclePolicy instance={instance} repo={repo} /> },
            { id: 'permissions', label: 'Permissions', content: <RepositoryPolicy instance={instance} repo={repo} /> },
            {
              id: 'details', label: 'Details', content: (
                <SpaceBetween size="l">
                  <Container header={<Header variant="h2">General information</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'URI', value: <Copyable text={repo.repositoryUri} /> },
                      { label: 'ARN', value: <Copyable text={repo.repositoryArn} /> },
                      { label: 'Registry ID', value: repo.registryId ?? '—' },
                      { label: 'Created at', value: formatDateTime(repo.createdAt) },
                      { label: 'Tag immutability', value: repo.imageTagMutability?.startsWith('IMMUTABLE') ? 'Immutable' : 'Mutable' },
                      { label: 'Scan on push', value: repo.imageScanningConfiguration?.scanOnPush ? 'Enabled' : 'Disabled' },
                      { label: 'Encryption type', value: repo.encryptionConfiguration?.encryptionType === 'KMS' ? 'AWS KMS' : 'AES-256' },
                      ...(repo.encryptionConfiguration?.kmsKey ? [{ label: 'KMS key', value: <Mono>{repo.encryptionConfiguration.kmsKey}</Mono> }] : []),
                    ]} />
                  </Container>
                  <TagsPanel instance={instance} arn={repo.repositoryArn} />
                </SpaceBetween>
              ),
            },
          ]} />
        </SpaceBetween>
      )}
      {repo && dialog === 'edit' && <EditRepositoryModal write={svc.write} repo={repo} onClose={() => setDialog(undefined)} onDone={desc.reload} />}
      {repo && dialog === 'delete' && <DeleteRepositoryModal svc={svc} repo={repo} onClose={() => setDialog(undefined)} onDone={() => navigate(BASE)} />}
      {repo && dialog === 'push' && <PushCommandsModal instance={instance} repo={repo} onClose={() => setDialog(undefined)} />}
    </ContentLayout>
  );
}

function Images({ instance, repo }: { instance: Instance; repo: Repository }) {
  const svc = useService(instance, 'ecr');
  const { notify } = useApp();
  const [confirmNode, confirm] = useConfirm();
  const [selected, setSelected] = useState<ImageDetail[]>([]);
  const [viewing, setViewing] = useState<ImageDetail>();
  const images = useAsync(() => svc.readAll<ImageDetail>('DescribeImages', { repositoryName: repo.repositoryName }, 'imageDetails', 'nextToken', 'nextToken')
    .then((l) => l.sort((a, b) => (b.imagePushedAt ?? '').localeCompare(a.imagePushedAt ?? ''))), [svc.readAll, repo.repositoryName]);
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  const uri = (i: ImageDetail) => (i.imageTags?.length ? `${repo.repositoryUri}:${i.imageTags[0]}` : `${repo.repositoryUri}@${i.imageDigest}`);
  return (
    <>
      {confirmNode}
      <ConsoleTable<ImageDetail>
        title="Images"
        prefsKey="images"
        items={images.data}
        loading={images.loading}
        error={images.error}
        onRefresh={images.reload}
        trackBy={(i) => i.imageDigest}
        selectionType="multi"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Find images"
        getText={(i) => `${i.imageTags?.join(' ') ?? ''} ${i.imageDigest}`}
        emptyTitle="No images"
        emptyBody="Images you add to this repository appear here. See View push commands."
        actions={<>
          <Button disabled={Boolean(ro) || selected.length === 0} disabledReason={ro} onClick={() => confirm({
            title: `Delete ${selected.length} image${selected.length === 1 ? '' : 's'}?`,
            body: <>Deletes {selected.map((i) => (i.imageTags?.length ? i.imageTags.join(', ') : shortDigest(i.imageDigest))).join('; ')} from {repo.repositoryName}, including every tag that points at {selected.length === 1 ? 'it' : 'them'}.</>,
            onConfirm: async () => {
              const r = await svc.write<{ failures?: Array<{ failureReason?: string; imageId?: { imageDigest?: string } }> }>('BatchDeleteImage', { repositoryName: repo.repositoryName, imageIds: selected.map((i) => ({ imageDigest: i.imageDigest })) }, `Deleted ${selected.length} image${selected.length === 1 ? '' : 's'}`);
              setSelected([]);
              images.reload();
              if (r.failures?.length) throw new Error(r.failures.map((f) => f.failureReason ?? 'Failed').join('; '));
            },
          })}>Delete</Button>
          <Button disabled={Boolean(ro) || selected.length !== 1} disabledReason={ro} onClick={async () => {
            try { await svc.write('StartImageScan', { repositoryName: repo.repositoryName, imageId: { imageDigest: selected[0].imageDigest } }, 'Scan started'); images.reload(); } catch (e) { notify({ type: 'error', content: (e as Error).message }); }
          }}>Scan</Button>
        </>}
        columns={[
          { id: 'tags', header: 'Image tag', cell: (i) => (i.imageTags?.length ? i.imageTags.join(', ') : <Box color="text-status-inactive">&lt;untagged&gt;</Box>) },
          { id: 'type', header: 'Artifact type', cell: artifactType },
          { id: 'pushed', header: 'Pushed at', sortingField: 'imagePushedAt', cell: (i) => formatDateTime(i.imagePushedAt) },
          { id: 'size', header: 'Size', sortingField: 'imageSizeInBytes', cell: (i) => formatBytes(i.imageSizeInBytes) },
          { id: 'uri', header: 'Image URI', cell: (i) => <Copyable text={uri(i)} display="Copy URI" /> },
          { id: 'digest', header: 'Digest', cell: (i) => <Link onFollow={() => setViewing(i)}><Mono>{shortDigest(i.imageDigest)}</Mono></Link> },
          { id: 'pulled', header: 'Last recorded pull time', cell: (i) => formatDateTime(i.lastRecordedPullTime) },
          { id: 'scan', header: 'Scan status', cell: (i) => i.imageScanStatus?.status ?? '—' },
        ]}
      />
      {viewing && <ImageModal svc={svc} repo={repo} image={viewing} onClose={() => setViewing(undefined)} />}
    </>
  );
}

function ImageModal({ svc, repo, image, onClose }: { svc: Svc; repo: Repository; image: ImageDetail; onClose(): void }) {
  const manifest = useAsync(() => svc.read<{ images?: Array<{ imageManifest?: string }> }>('BatchGetImage', { repositoryName: repo.repositoryName, imageIds: [{ imageDigest: image.imageDigest }] })
    .then((r) => { const m = r.images?.[0]?.imageManifest; try { return m ? JSON.parse(m) as unknown : undefined; } catch { return m; } }), [svc.read, repo.repositoryName, image.imageDigest]);
  return (
    <Modal visible size="large" onDismiss={onClose} header={image.imageTags?.length ? `${repo.repositoryName}:${image.imageTags[0]}` : shortDigest(image.imageDigest)}
      footer={<Box float="right"><Button variant="primary" onClick={onClose}>Close</Button></Box>}>
      <SpaceBetween size="m">
        <KeyValuePairs columns={2} items={[
          { label: 'Digest', value: <Copyable text={image.imageDigest} /> },
          { label: 'Tags', value: image.imageTags?.join(', ') || '<untagged>' },
          { label: 'Pushed at', value: formatDateTime(image.imagePushedAt) },
          { label: 'Size', value: formatBytes(image.imageSizeInBytes) },
          { label: 'Manifest media type', value: image.imageManifestMediaType ?? '—' },
          { label: 'Artifact media type', value: image.artifactMediaType ?? '—' },
        ]} />
        <Box variant="h4">Manifest</Box>
        {manifest.error ? <ErrorAlert error={manifest.error} onRetry={manifest.reload} /> : manifest.loading ? <StatusIndicator type="loading">Loading</StatusIndicator> : <JsonCode value={manifest.data ?? null} />}
      </SpaceBetween>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Policies

const LIFECYCLE_TEMPLATE = JSON.stringify({
  rules: [{ rulePriority: 1, description: 'Expire untagged images older than 14 days', selection: { tagStatus: 'untagged', countType: 'sinceImagePushed', countUnit: 'days', countNumber: 14 }, action: { type: 'expire' } }],
}, null, 2);

const REPO_POLICY_TEMPLATE = (account: string) => JSON.stringify({
  Version: '2012-10-17',
  Statement: [{ Sid: 'AllowPull', Effect: 'Allow', Principal: { AWS: `arn:aws:iam::${account}:root` }, Action: ['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer'] }],
}, null, 2);

interface LifecycleRule { rulePriority?: number; description?: string; selection?: { tagStatus?: string; tagPrefixList?: string[]; tagPatternList?: string[]; countType?: string; countUnit?: string; countNumber?: number }; action?: { type?: string } }

function pretty(text: string) {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

function LifecyclePolicy({ instance, repo }: { instance: Instance; repo: Repository }) {
  const svc = useService(instance, 'ecr');
  const [confirmNode, confirm] = useConfirm();
  const [editing, setEditing] = useState(false);
  const policy = useAsync(() => svc.read<{ lifecyclePolicyText?: string; lastEvaluatedAt?: string }>('GetLifecyclePolicy', { repositoryName: repo.repositoryName })
    .catch((e: unknown) => { if (notFound(e, 'LifecyclePolicyNotFoundException')) return null; throw e; }), [svc.read, repo.repositoryName]);
  const text = policy.data?.lifecyclePolicyText;
  const rules = useMemo(() => { try { return ((text ? JSON.parse(text) : {}) as { rules?: LifecycleRule[] }).rules ?? []; } catch { return []; } }, [text]);
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  return (
    <>
      {confirmNode}
      {policy.error ? <ErrorAlert error={policy.error} onRetry={policy.reload} /> : (
        <SpaceBetween size="l">
          <Table variant="container" items={rules} trackBy={(r) => String(r.rulePriority)} loading={policy.loading && policy.data === undefined} loadingText="Loading lifecycle policy"
            header={<Header variant="h2" counter={policy.data !== undefined ? `(${rules.length})` : undefined} description="Rules that expire images automatically."
              actions={<SpaceBetween direction="horizontal" size="xs">
                <Button iconName="refresh" ariaLabel="Refresh lifecycle policy" loading={policy.loading} onClick={policy.reload} />
                <Button disabled={Boolean(ro) || !text} disabledReason={ro} onClick={() => confirm({
                  title: 'Delete lifecycle policy?', body: `Images in ${repo.repositoryName} stop expiring automatically.`,
                  onConfirm: async () => { await svc.write('DeleteLifecyclePolicy', { repositoryName: repo.repositoryName }, 'Lifecycle policy deleted'); policy.reload(); },
                })}>Delete</Button>
                <Button variant="primary" disabled={Boolean(ro)} disabledReason={ro} onClick={() => setEditing(true)}>{text ? 'Edit' : 'Create rule'}</Button>
              </SpaceBetween>}>Lifecycle policy rules</Header>}
            empty={<EmptyState title="No lifecycle policy">Add rules to clean up old or untagged images.</EmptyState>}
            columnDefinitions={[
              { id: 'p', header: 'Priority', cell: (r) => String(r.rulePriority ?? '—') },
              { id: 'd', header: 'Description', cell: (r) => r.description ?? '—' },
              { id: 't', header: 'Image status', cell: (r) => `${r.selection?.tagStatus ?? 'any'}${r.selection?.tagPrefixList?.length ? ` (${r.selection.tagPrefixList.join(', ')})` : ''}${r.selection?.tagPatternList?.length ? ` (${r.selection.tagPatternList.join(', ')})` : ''}` },
              { id: 'm', header: 'Match criteria', cell: (r) => (r.selection?.countType === 'sinceImagePushed' ? `Pushed more than ${r.selection.countNumber} ${r.selection.countUnit ?? 'days'} ago` : `More than ${r.selection?.countNumber ?? '?'} images`) },
              { id: 'a', header: 'Action', cell: (r) => r.action?.type ?? '—' },
            ]} />
          {text && <Container header={<Header variant="h2">Policy JSON</Header>}><Code language="json" content={pretty(text)} /></Container>}
        </SpaceBetween>
      )}
      {editing && <PolicyModal title="Lifecycle policy" initial={text ? pretty(text) : LIFECYCLE_TEMPLATE} onClose={() => setEditing(false)}
        description="ECR applies the rule with the lowest priority first. Each rule needs rulePriority, selection and action."
        onSave={async (t) => { await svc.write('PutLifecyclePolicy', { repositoryName: repo.repositoryName, lifecyclePolicyText: t }, 'Lifecycle policy saved'); policy.reload(); }} />}
    </>
  );
}

function RepositoryPolicy({ instance, repo }: { instance: Instance; repo: Repository }) {
  const svc = useService(instance, 'ecr');
  const [confirmNode, confirm] = useConfirm();
  const [editing, setEditing] = useState(false);
  const policy = useAsync(() => svc.read<{ policyText?: string }>('GetRepositoryPolicy', { repositoryName: repo.repositoryName })
    .catch((e: unknown) => { if (notFound(e, 'RepositoryPolicyNotFoundException')) return null; throw e; }), [svc.read, repo.repositoryName]);
  const text = policy.data?.policyText;
  const ro = svc.readOnly ? READ_ONLY_HINT : undefined;
  const account = repo.registryId ?? repo.repositoryArn.split(':')[4] ?? '000000000000';
  return (
    <>
      {confirmNode}
      {policy.error ? <ErrorAlert error={policy.error} onRetry={policy.reload} /> : (
        <Container header={<Header variant="h2" description="Who can push and pull images in this repository."
          actions={<SpaceBetween direction="horizontal" size="xs">
            <Button iconName="refresh" ariaLabel="Refresh permissions" loading={policy.loading} onClick={policy.reload} />
            <Button disabled={Boolean(ro) || !text} disabledReason={ro} onClick={() => confirm({
              title: 'Delete repository policy?', body: `Only IAM policies control access to ${repo.repositoryName} afterwards.`,
              onConfirm: async () => { await svc.write('DeleteRepositoryPolicy', { repositoryName: repo.repositoryName }, 'Repository policy deleted'); policy.reload(); },
            })}>Delete</Button>
            <Button variant="primary" disabled={Boolean(ro)} disabledReason={ro} onClick={() => setEditing(true)}>Edit policy JSON</Button>
          </SpaceBetween>}>Permissions</Header>}>
          {policy.loading && policy.data === undefined ? <StatusIndicator type="loading">Loading</StatusIndicator>
            : text ? <Code language="json" content={pretty(text)} />
              : <EmptyState title="No repository policy">Access is controlled by IAM policies only.</EmptyState>}
        </Container>
      )}
      {editing && <PolicyModal title="Repository policy" initial={text ? pretty(text) : REPO_POLICY_TEMPLATE(account)} onClose={() => setEditing(false)}
        description="A resource-based IAM policy document."
        onSave={async (t) => { await svc.write('SetRepositoryPolicy', { repositoryName: repo.repositoryName, policyText: t }, 'Repository policy saved'); policy.reload(); }} />}
    </>
  );
}

function PolicyModal({ title, initial, description, onSave, onClose }: { title: string; initial: string; description: string; onSave(text: string): Promise<void>; onClose(): void }) {
  const [text, setText] = useState(initial);
  return (
    <FormModal title={`Edit ${title.toLowerCase()}`} submitLabel="Save" size="large" onClose={onClose} disabled={!jsonIsObject(text)} description={description} onSubmit={() => onSave(text)}>
      <JsonField label={title} value={text} onChange={setText} rows={20} />
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Tags

function TagsPanel({ instance, arn }: { instance: Instance; arn: string }) {
  const { read, write, readOnly } = useService(instance, 'ecr');
  const tags = useAsync(() => read<{ tags?: Tag[] }>('ListTagsForResource', { resourceArn: arn }).then((r) => r.tags ?? []), [read, arn]);
  const [editing, setEditing] = useState(false);
  return (
    <>
      <Table variant="container" items={tags.data ?? []} loading={tags.loading && !tags.data} loadingText="Loading tags" trackBy="Key"
        header={<Header variant="h2" counter={tags.data ? `(${tags.data.length})` : undefined}
          actions={<Button disabled={readOnly || !tags.data} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => setEditing(true)}>Manage tags</Button>}>Tags</Header>}
        empty={tags.error ? <ErrorAlert error={tags.error} onRetry={tags.reload} /> : <EmptyState title="No tags">No tags are associated with this repository.</EmptyState>}
        columnDefinitions={[{ id: 'k', header: 'Key', cell: (t) => t.Key }, { id: 'v', header: 'Value', cell: (t) => t.Value || '—' }]} />
      {editing && tags.data && <ManageTagsModal initial={tags.data} onClose={() => setEditing(false)}
        onSave={async (next) => {
          const removed = tags.data!.filter((t) => !next.some((n) => n.Key === t.Key)).map((t) => t.Key);
          const changed = next.filter((n) => !tags.data!.some((t) => t.Key === n.Key && (t.Value ?? '') === (n.Value ?? '')));
          if (removed.length) await write('UntagResource', { resourceArn: arn, tagKeys: removed });
          if (changed.length) await write('TagResource', { resourceArn: arn, tags: changed });
          tags.reload();
        }} />}
    </>
  );
}

function ManageTagsModal({ initial, onSave, onClose }: { initial: Tag[]; onSave(tags: Tag[]): Promise<void>; onClose(): void }) {
  const [items, setItems] = useState<Tag[]>(initial.map((t) => ({ Key: t.Key, Value: t.Value ?? '' })));
  const update = (i: number, patch: Partial<Tag>) => setItems((prev) => prev.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const dupe = (k: string) => items.filter((t) => t.Key === k).length > 1;
  return (
    <FormModal title="Manage tags" submitLabel="Save changes" size="large" onClose={onClose} disabled={items.some((t) => !t.Key.trim() || dupe(t.Key))}
      onSubmit={() => onSave(items.map((t) => ({ Key: t.Key.trim(), Value: t.Value })))}>
      <AttributeEditor
        items={items}
        addButtonText="Add new tag"
        removeButtonText="Remove"
        empty="No tags associated with the resource."
        onAddButtonClick={() => setItems((prev) => [...prev, { Key: '', Value: '' }])}
        onRemoveButtonClick={(e) => setItems((prev) => prev.filter((_, i) => i !== e.detail.itemIndex))}
        definition={[
          { label: 'Key', control: (t, i) => <Input value={t.Key} onChange={(e) => update(i, { Key: e.detail.value })} placeholder="Enter key" />, errorText: (t) => (dupe(t.Key) ? 'Keys must be unique.' : undefined) },
          { label: <span>Value <i>- optional</i></span>, control: (t, i) => <Input value={t.Value ?? ''} onChange={(e) => update(i, { Value: e.detail.value })} placeholder="Enter value" /> },
        ]}
      />
    </FormModal>
  );
}
