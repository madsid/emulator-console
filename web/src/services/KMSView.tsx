import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Alert from '@cloudscape-design/components/alert';
import AttributeEditor from '@cloudscape-design/components/attribute-editor';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown, { type ButtonDropdownProps } from '@cloudscape-design/components/button-dropdown';
import Checkbox from '@cloudscape-design/components/checkbox';
import CollectionPreferences from '@cloudscape-design/components/collection-preferences';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import Pagination from '@cloudscape-design/components/pagination';
import RadioGroup from '@cloudscape-design/components/radio-group';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import TextFilter from '@cloudscape-design/components/text-filter';
import Textarea from '@cloudscape-design/components/textarea';
import Tiles from '@cloudscape-design/components/tiles';
import Toggle from '@cloudscape-design/components/toggle';
import Wizard from '@cloudscape-design/components/wizard';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, JsonField, READ_ONLY_HINT, ReadOnlyAlert, jsonIsObject } from './_shared';
import {
  KEY_SPECS, USAGE_LABEL, aliasError, base64Input, blobToBase64, blobToText, defaultKeyPolicy, isBase64, isSymmetric,
  keyStateOf, keyTypeLabel, shortAlias, type AliasEntry, type KeyMetadata, type KeyRow, type Tag,
} from './_kms';
import { Code, EmptyState, ErrorAlert, useConfirm } from '../components/common';
import { useAsync, useLocalStorage } from '../lib/hooks';
import { useApp } from '../lib/app-context';
import { formatDateTime } from '../lib/format';

type Svc = ReturnType<typeof useService>;
type Write = Svc['write'];
type Instance = ServiceViewProps['instance'];

const BASE = '/services/kms';
const keyHref = (id: string) => `${BASE}/keys/${encodeURIComponent(id)}`;

export default function KMSView({ instance, model, subpath }: ServiceViewProps) {
  const [section, id] = subpath.split('/').map((s) => decodeURIComponent(s));
  if (section === 'create') return <CreateKeyPage instance={instance} model={model} />;
  if (section === 'keys' && id) return <KeyDetail instance={instance} model={model} keyId={id} />;
  return <Overview instance={instance} model={model} tab={section === 'aws-managed' ? 'aws-managed' : 'customer-managed'} />;
}

// ---------------------------------------------------------------------------
// Shared bits

function LinkTo({ to, children }: { to: string; children: ReactNode }) {
  const navigate = useNavigate();
  return <Link href={to} onFollow={(e) => { e.preventDefault(); navigate(to); }}>{children}</Link>;
}

function KeyState({ state }: { state?: string }) {
  const s = keyStateOf(state);
  return <StatusIndicator type={s.type}>{s.label}</StatusIndicator>;
}

async function loadKeyRows(svc: Pick<Svc, 'read' | 'readAll'>): Promise<KeyRow[]> {
  const [keys, aliases] = await Promise.all([
    svc.readAll<{ KeyId: string }>('ListKeys', {}, 'Keys', 'Marker', 'NextMarker'),
    svc.readAll<AliasEntry>('ListAliases', {}, 'Aliases', 'Marker', 'NextMarker'),
  ]);
  const byKey = new Map<string, string[]>();
  for (const a of aliases) if (a.TargetKeyId) byKey.set(a.TargetKeyId, [...(byKey.get(a.TargetKeyId) ?? []), a.AliasName]);
  const rows = await Promise.all(keys.map((k) => svc.read<{ KeyMetadata: KeyMetadata }>('DescribeKey', { KeyId: k.KeyId })
    .then((r) => r.KeyMetadata)
    .catch((): KeyMetadata => ({ KeyId: k.KeyId, Arn: '' }))));
  return rows.map((k) => ({ ...k, aliases: (byKey.get(k.KeyId) ?? []).sort() }));
}

interface Prefs { pageSize: number; wrapLines: boolean; stripedRows: boolean; visibleContent: string[] }

/** Container table with filtering, sorting, pagination and saved preferences. */
function ListTable<T>({ id, title, description, items, loading, error, onRefresh, columns, defaultVisible, trackBy, actions, selectionType, selectedItems, onSelectionChange, emptyTitle, emptyBody, emptyAction, filterPlaceholder }: {
  id: string;
  title: string;
  description?: ReactNode;
  items?: T[];
  loading: boolean;
  error?: Error;
  onRefresh(): void;
  columns: Array<TableProps.ColumnDefinition<T> & { id: string; header: string }>;
  defaultVisible?: string[];
  trackBy: TableProps.TrackBy<T>;
  actions?: ReactNode;
  selectionType?: 'single' | 'multi';
  selectedItems?: T[];
  onSelectionChange?(items: T[]): void;
  emptyTitle: string;
  emptyBody?: ReactNode;
  emptyAction?: ReactNode;
  filterPlaceholder: string;
}) {
  const [prefs, setPrefs] = useLocalStorage<Prefs>(`emulator-console.kms.${id}`, { pageSize: 25, wrapLines: false, stripedRows: false, visibleContent: defaultVisible ?? columns.map((c) => c.id) });
  const clearFilter = useRef<() => void>(() => undefined);
  const { items: page, collectionProps, filterProps, paginationProps, filteredItemsCount, actions: coll } = useCollection(items ?? [], {
    filtering: {
      empty: error ? <ErrorAlert error={error} onRetry={onRefresh} /> : <EmptyState title={emptyTitle} action={emptyAction}>{emptyBody}</EmptyState>,
      noMatch: <EmptyState title="No matches" action={<Button onClick={() => clearFilter.current()}>Clear filter</Button>}>Nothing matches this filter.</EmptyState>,
      filteringFunction: (item, text) => JSON.stringify(item).toLowerCase().includes(text.toLowerCase()),
    },
    pagination: { pageSize: prefs.pageSize },
    sorting: {},
  });
  useEffect(() => { clearFilter.current = () => coll.setFiltering(''); });
  const total = items?.length ?? 0;
  return (
    <Table
      {...collectionProps}
      variant="container"
      resizableColumns
      wrapLines={prefs.wrapLines}
      stripedRows={prefs.stripedRows}
      loading={loading && !items}
      loadingText="Loading"
      items={page}
      trackBy={trackBy}
      columnDefinitions={columns}
      columnDisplay={columns.map((c) => ({ id: c.id, visible: prefs.visibleContent.includes(c.id) }))}
      selectionType={selectionType}
      selectedItems={selectedItems}
      onSelectionChange={onSelectionChange ? (e) => onSelectionChange(e.detail.selectedItems) : undefined}
      ariaLabels={selectionType ? { itemSelectionLabel: (_d, it) => `Select ${String(typeof trackBy === 'function' ? trackBy(it) : (it as Record<string, unknown>)[trackBy])}`, allItemsSelectionLabel: () => 'Select all', selectionGroupLabel: title } : undefined}
      header={
        <Header
          variant="h2"
          counter={items ? (selectedItems?.length ? `(${selectedItems.length}/${total})` : `(${total})`) : undefined}
          description={description}
          actions={<SpaceBetween direction="horizontal" size="xs"><Button iconName="refresh" ariaLabel={`Refresh ${title.toLowerCase()}`} loading={loading && Boolean(items)} onClick={onRefresh} />{actions}</SpaceBetween>}
        >
          {title}
        </Header>
      }
      filter={<TextFilter {...filterProps} filteringPlaceholder={filterPlaceholder} filteringAriaLabel={filterPlaceholder} countText={filterProps.filteringText ? `${filteredItemsCount ?? 0} matches` : undefined} />}
      pagination={<Pagination {...paginationProps} />}
      preferences={
        <CollectionPreferences
          title="Preferences"
          confirmLabel="Confirm"
          cancelLabel="Cancel"
          preferences={{ pageSize: prefs.pageSize, wrapLines: prefs.wrapLines, stripedRows: prefs.stripedRows, contentDisplay: columns.map((c) => ({ id: c.id, visible: prefs.visibleContent.includes(c.id) })) }}
          onConfirm={(e) => setPrefs({
            pageSize: e.detail.pageSize ?? 25,
            wrapLines: Boolean(e.detail.wrapLines),
            stripedRows: Boolean(e.detail.stripedRows),
            visibleContent: (e.detail.contentDisplay ?? []).filter((c) => c.visible).map((c) => c.id),
          })}
          pageSizePreference={{ title: 'Page size', options: [10, 25, 50, 100].map((v) => ({ value: v, label: `${v} items` })) }}
          wrapLinesPreference={{ label: 'Wrap lines', description: 'Show full cell content.' }}
          stripedRowsPreference={{ label: 'Striped rows' }}
          contentDisplayPreference={{ title: 'Column preferences', options: columns.map((c) => ({ id: c.id, label: c.header, alwaysVisible: c.id === columns[0].id })) }}
        />
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Key lists

function Overview({ instance, model, tab }: Omit<ServiceViewProps, 'subpath'> & { tab: 'customer-managed' | 'aws-managed' }) {
  const { readOnly } = useService(instance, 'kms');
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: tab === 'aws-managed' ? 'AWS managed keys' : 'Customer managed keys', href: '#' }]} description="Create and manage encryption keys, and try them out with Encrypt, Decrypt and GenerateDataKey." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {tab === 'aws-managed' ? <AwsKeys instance={instance} /> : <CustomerKeys instance={instance} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function aliasCell(k: KeyRow) {
  if (!k.aliases.length) return <LinkTo to={keyHref(k.KeyId)}>—</LinkTo>;
  return <LinkTo to={keyHref(k.KeyId)}>{shortAlias(k.aliases[0])}{k.aliases.length > 1 ? ` (+${k.aliases.length - 1})` : ''}</LinkTo>;
}

function CustomerKeys({ instance }: { instance: Instance }) {
  const navigate = useNavigate();
  const svc = useService(instance, 'kms');
  const { write, readOnly } = svc;
  const keys = useAsync(() => loadKeyRows(svc).then((r) => r.filter((k) => k.KeyManager !== 'AWS')), [svc.read, svc.readAll]);
  const [selected, setSelected] = useState<KeyRow[]>([]);
  const [scheduling, setScheduling] = useState<KeyRow[]>();
  const [confirmNode, confirm] = useConfirm();
  const [actionError, setActionError] = useState<Error>();
  const { notify } = useApp();
  const notifyDone = (content: string) => notify({ type: 'success', content, autoDismissMs: 4000 });
  const reload = () => { setSelected([]); keys.reload(); };

  const anyIn = (state: string) => selected.some((k) => k.KeyState === state);
  const allIn = (...states: string[]) => selected.length > 0 && selected.every((k) => states.includes(k.KeyState ?? ''));
  const items: ButtonDropdownProps.Item[] = [
    { id: 'enable', text: 'Enable', disabled: readOnly || !allIn('Disabled'), disabledReason: readOnly ? READ_ONLY_HINT : 'Select disabled keys.' },
    { id: 'disable', text: 'Disable', disabled: readOnly || !allIn('Enabled'), disabledReason: readOnly ? READ_ONLY_HINT : 'Select enabled keys.' },
    { id: 'schedule', text: 'Schedule key deletion', disabled: readOnly || !selected.length || anyIn('PendingDeletion'), disabledReason: readOnly ? READ_ONLY_HINT : 'Select keys that are not already pending deletion.' },
    { id: 'cancel', text: 'Cancel key deletion', disabled: readOnly || !allIn('PendingDeletion'), disabledReason: readOnly ? READ_ONLY_HINT : 'Select keys that are pending deletion.' },
  ];
  const names = (ks: KeyRow[]) => ks.map((k) => (k.aliases[0] ? shortAlias(k.aliases[0]) : k.KeyId)).join(', ');
  const onAction = (id: string) => {
    const ks = selected;
    if (id === 'schedule') { setScheduling(ks); return; }
    if (id === 'enable') {
      void Promise.all(ks.map((k) => write('EnableKey', { KeyId: k.KeyId }))).then(
        () => { notifyDone(ks.length === 1 ? `Enabled key ${names(ks)}` : `Enabled ${ks.length} keys`); reload(); },
        (e: Error) => { setActionError(e); reload(); });
      return;
    }
    if (id === 'disable') {
      confirm({
        title: ks.length === 1 ? `Disable key ${names(ks)}?` : `Disable ${ks.length} keys?`,
        body: <>Disabled keys can't be used for cryptographic operations until you enable them again. {ks.length > 1 && <>Keys: {names(ks)}</>}</>,
        confirmLabel: 'Disable key',
        onConfirm: async () => { for (const k of ks) await write('DisableKey', { KeyId: k.KeyId }, `Disabled key ${k.aliases[0] ? shortAlias(k.aliases[0]) : k.KeyId}`); reload(); },
      });
      return;
    }
    if (id === 'cancel') {
      confirm({
        title: ks.length === 1 ? `Cancel deletion of ${names(ks)}?` : `Cancel deletion of ${ks.length} keys?`,
        body: 'The keys stay disabled after you cancel deletion. Enable them to use them again.',
        confirmLabel: 'Cancel key deletion',
        onConfirm: async () => { for (const k of ks) await write('CancelKeyDeletion', { KeyId: k.KeyId }, 'Canceled key deletion'); reload(); },
      });
    }
  };

  return (
    <SpaceBetween size="m">
      {confirmNode}
      {actionError && <Alert type="error" dismissible onDismiss={() => setActionError(undefined)}>{actionError.message}</Alert>}
      <ListTable<KeyRow>
        id="customer"
        title="Customer managed keys"
        items={keys.data}
        loading={keys.loading}
        error={keys.error}
        onRefresh={reload}
        trackBy="KeyId"
        selectionType="multi"
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Filter keys by alias, ID or property"
        emptyTitle="No customer managed keys"
        emptyBody="Create a key here or with aws kms create-key."
        emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/create`)}>Create key</Button>}
        actions={<>
          <ButtonDropdown items={items} disabled={!selected.length} onItemClick={(e) => { setActionError(undefined); onAction(e.detail.id); }}>Key actions</ButtonDropdown>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${BASE}/create`)}>Create key</Button>
        </>}
        defaultVisible={['alias', 'id', 'status', 'spec', 'usage', 'created']}
        columns={[
          { id: 'alias', header: 'Aliases', cell: aliasCell, sortingComparator: (a, b) => (a.aliases[0] ?? '~').localeCompare(b.aliases[0] ?? '~') },
          { id: 'id', header: 'Key ID', sortingField: 'KeyId', cell: (k) => <LinkTo to={keyHref(k.KeyId)}><span className="es-mono">{k.KeyId}</span></LinkTo> },
          { id: 'status', header: 'Status', sortingField: 'KeyState', cell: (k) => <KeyState state={k.KeyState} /> },
          { id: 'spec', header: 'Key spec', sortingField: 'KeySpec', cell: (k) => k.KeySpec ?? '—' },
          { id: 'usage', header: 'Key usage', sortingField: 'KeyUsage', cell: (k) => USAGE_LABEL[k.KeyUsage ?? ''] ?? k.KeyUsage ?? '—' },
          { id: 'type', header: 'Key type', cell: (k) => keyTypeLabel(k) },
          { id: 'description', header: 'Description', cell: (k) => k.Description || '—' },
          { id: 'created', header: 'Creation date', sortingField: 'CreationDate', cell: (k) => formatDateTime(k.CreationDate) },
        ]}
      />
      {scheduling && <ScheduleDeletionModal keys={scheduling} write={write} onClose={() => setScheduling(undefined)} onDone={reload} />}
    </SpaceBetween>
  );
}

function AwsKeys({ instance }: { instance: Instance }) {
  const svc = useService(instance, 'kms');
  const keys = useAsync(() => loadKeyRows(svc).then((r) => r.filter((k) => k.KeyManager === 'AWS')), [svc.read, svc.readAll]);
  return (
    <ListTable<KeyRow>
      id="aws"
      title="AWS managed keys"
      description="Keys that AWS services create in your account to protect your data. You can't change them."
      items={keys.data}
      loading={keys.loading}
      error={keys.error}
      onRefresh={keys.reload}
      trackBy="KeyId"
      filterPlaceholder="Filter keys by alias or ID"
      emptyTitle="No AWS managed keys"
      emptyBody="Services such as SSM and Secrets Manager create these the first time they encrypt data."
      columns={[
        { id: 'alias', header: 'Aliases', cell: aliasCell, sortingComparator: (a, b) => (a.aliases[0] ?? '~').localeCompare(b.aliases[0] ?? '~') },
        { id: 'id', header: 'Key ID', sortingField: 'KeyId', cell: (k) => <LinkTo to={keyHref(k.KeyId)}><span className="es-mono">{k.KeyId}</span></LinkTo> },
        { id: 'status', header: 'Status', sortingField: 'KeyState', cell: (k) => <KeyState state={k.KeyState} /> },
        { id: 'created', header: 'Creation date', sortingField: 'CreationDate', cell: (k) => formatDateTime(k.CreationDate) },
      ]}
    />
  );
}

function ScheduleDeletionModal({ keys, write, onClose, onDone }: { keys: KeyRow[] | KeyMetadata[]; write: Write; onClose(): void; onDone(): void }) {
  const [days, setDays] = useState('30');
  const [ack, setAck] = useState(false);
  const n = Number(days);
  const daysError = days && (!Number.isInteger(n) || n < 7 || n > 30) ? 'Enter a whole number from 7 to 30.' : undefined;
  const label = (k: KeyRow | KeyMetadata) => ('aliases' in k && k.aliases[0] ? shortAlias(k.aliases[0]) : k.KeyId);
  return (
    <FormModal title="Schedule key deletion" submitLabel="Schedule deletion" disabled={!days || Boolean(daysError) || !ack} onClose={onClose}
      onSubmit={async () => {
        for (const k of keys) await write('ScheduleKeyDeletion', { KeyId: k.KeyId, PendingWindowInDays: n }, `Scheduled deletion of ${label(k)}`);
        onDone();
      }}>
      <Alert type="warning">
        After the waiting period ends, KMS deletes the key{keys.length === 1 ? '' : 's'} and all associated metadata. Data encrypted under {keys.length === 1 ? 'it' : 'them'} becomes unrecoverable. The key{keys.length === 1 ? ' is' : 's are'} disabled during the waiting period.
      </Alert>
      <FormField label={keys.length === 1 ? 'Key' : 'Keys'}>
        <SpaceBetween size="xxs">{keys.map((k) => <span key={k.KeyId} className="es-mono">{label(k)}{label(k) !== k.KeyId ? ` (${k.KeyId})` : ''}</span>)}</SpaceBetween>
      </FormField>
      <FormField label="Waiting period (in days)" description="Enter a value from 7 to 30 days." errorText={daysError}>
        <Input type="number" inputMode="numeric" value={days} onChange={(e) => setDays(e.detail.value)} />
      </FormField>
      <Checkbox checked={ack} onChange={(e) => setAck(e.detail.checked)}>
        Confirm that you want to schedule {keys.length === 1 ? 'this key' : 'these keys'} for deletion after a {daysError || !days ? '' : `${n}-day `}waiting period.
      </Checkbox>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Create key wizard

function TagEditor({ tags, onChange }: { tags: Tag[]; onChange(t: Tag[]): void }) {
  return (
    <AttributeEditor
      items={tags}
      addButtonText="Add tag"
      removeButtonText="Remove"
      onAddButtonClick={() => onChange([...tags, { TagKey: '', TagValue: '' }])}
      onRemoveButtonClick={(e) => onChange(tags.filter((_t, i) => i !== e.detail.itemIndex))}
      empty="No tags associated with the resource."
      definition={[
        {
          label: 'Key',
          control: (t, i) => <Input value={t.TagKey} placeholder="Enter key" onChange={(e) => onChange(tags.map((x, j) => (j === i ? { ...x, TagKey: e.detail.value } : x)))} />,
          errorText: (t) => (t.TagKey.startsWith('aws:') ? 'Keys can\'t start with aws:.' : !t.TagKey && t.TagValue ? 'Enter a key.' : undefined),
        },
        {
          label: <span>Value <i>- optional</i></span>,
          control: (t, i) => <Input value={t.TagValue} placeholder="Enter value" onChange={(e) => onChange(tags.map((x, j) => (j === i ? { ...x, TagValue: e.detail.value } : x)))} />,
        },
      ]}
    />
  );
}

const cleanTags = (tags: Tag[]) => tags.filter((t) => t.TagKey.trim()).map((t) => ({ TagKey: t.TagKey.trim(), TagValue: t.TagValue }));
const tagsValid = (tags: Tag[]) => tags.every((t) => !t.TagKey.startsWith('aws:') && (t.TagKey || !t.TagValue));

function CreateKeyPage({ instance, model }: Omit<ServiceViewProps, 'subpath'>) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'kms');
  const sts = useService(instance, 'sts');
  const [step, setStep] = useState(0);
  const [type, setType] = useState<'symmetric' | 'asymmetric'>('symmetric');
  const [usage, setUsage] = useState('ENCRYPT_DECRYPT');
  const [spec, setSpec] = useState('SYMMETRIC_DEFAULT');
  const [alias, setAlias] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<Tag[]>([]);
  const [policy, setPolicy] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [showErrors, setShowErrors] = useState(false);

  const existing = useAsync(() => read<{ Aliases?: AliasEntry[] }>('ListAliases', { Limit: 1000 }).then((r) => new Set((r.Aliases ?? []).map((a) => a.AliasName))), [read]);
  const account = useAsync(() => sts.read<{ Account?: string }>('GetCallerIdentity').then((r) => r.Account ?? '000000000000').catch(() => '000000000000'), [sts.read]);
  useEffect(() => { if (account.data && policy === undefined) setPolicy(defaultKeyPolicy(account.data)); }, [account.data, policy]);

  const usages = type === 'symmetric'
    ? [{ value: 'ENCRYPT_DECRYPT', label: 'Encrypt and decrypt', description: 'Use the key only to encrypt and decrypt data.' },
      { value: 'GENERATE_VERIFY_MAC', label: 'Generate and verify MAC', description: 'Use the key only to generate and verify hash-based message authentication codes (HMAC).' }]
    : [{ value: 'ENCRYPT_DECRYPT', label: 'Encrypt and decrypt', description: 'Use the key pair for public key encryption.' },
      { value: 'SIGN_VERIFY', label: 'Sign and verify', description: 'Use the key pair for digital signing.' },
      { value: 'KEY_AGREEMENT', label: 'Key agreement', description: 'Use the key pair to derive shared secrets.' }];
  const specs = KEY_SPECS[`${type}:${usage}`] ?? [];
  const setTypeUsage = (t: 'symmetric' | 'asymmetric', u: string) => {
    const valid = (t === 'symmetric' ? ['ENCRYPT_DECRYPT', 'GENERATE_VERIFY_MAC'] : ['ENCRYPT_DECRYPT', 'SIGN_VERIFY', 'KEY_AGREEMENT']).includes(u) ? u : 'ENCRYPT_DECRYPT';
    setType(t);
    setUsage(valid);
    setSpec((KEY_SPECS[`${t}:${valid}`] ?? [])[t === 'symmetric' && valid === 'GENERATE_VERIFY_MAC' ? 1 : 0]?.value ?? '');
  };

  const aliasErr = !alias ? (showErrors ? 'Enter an alias.' : undefined) : aliasError(alias) ?? (existing.data?.has(`alias/${alias}`) ? 'An alias with this name already exists.' : undefined);
  const labelsValid = Boolean(alias) && !aliasError(alias) && !existing.data?.has(`alias/${alias}`) && tagsValid(tags) && description.length <= 8192;
  const policyValid = policy !== undefined && jsonIsObject(policy);

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const t = cleanTags(tags);
      const r = await write<{ KeyMetadata: KeyMetadata }>('CreateKey', {
        KeySpec: spec, KeyUsage: usage, Description: description || undefined, Tags: t.length ? t : undefined,
        Policy: JSON.stringify(JSON.parse(policy ?? '{}')),
      });
      await write('CreateAlias', { AliasName: `alias/${alias}`, TargetKeyId: r.KeyMetadata.KeyId }, `Created key ${alias}`);
      navigate(keyHref(r.KeyMetadata.KeyId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Customer managed keys', href: `${BASE}/customer-managed` }, { text: 'Create key', href: `${BASE}/create` }]} title="Create key" />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        <Wizard
          activeStepIndex={step}
          isLoadingNextStep={busy}
          submitButtonText="Create key"
          onCancel={() => navigate(`${BASE}/customer-managed`)}
          onSubmit={() => { if (!readOnly) void submit(); }}
          onNavigate={(e) => {
            const next = e.detail.requestedStepIndex;
            if (next > step && step === 1 && !labelsValid) { setShowErrors(true); return; }
            if (next > step && step === 2 && !policyValid) return;
            setStep(next);
          }}
          i18nStrings={{
            stepNumberLabel: (n) => `Step ${n}`,
            collapsedStepsLabel: (n, total) => `Step ${n} of ${total}`,
            navigationAriaLabel: 'Steps',
            cancelButton: 'Cancel',
            previousButton: 'Previous',
            nextButton: 'Next',
            optional: 'optional',
          }}
          steps={[
            {
              title: 'Configure key',
              content: (
                <Container header={<Header variant="h2">Configure key</Header>}>
                  <SpaceBetween size="l">
                    <FormField label="Key type" stretch>
                      <Tiles value={type} onChange={(e) => setTypeUsage(e.detail.value as 'symmetric' | 'asymmetric', usage)} items={[
                        { value: 'symmetric', label: 'Symmetric', description: 'A single key used for encrypting and decrypting data or generating and verifying HMAC codes.' },
                        { value: 'asymmetric', label: 'Asymmetric', description: 'A public and private key pair used for encrypting and decrypting data, signing and verifying messages, or deriving shared secrets.' },
                      ]} />
                    </FormField>
                    <FormField label="Key usage">
                      <RadioGroup value={usage} onChange={(e) => setTypeUsage(type, e.detail.value)} items={usages} />
                    </FormField>
                    {(type === 'asymmetric' || usage === 'GENERATE_VERIFY_MAC') && (
                      <FormField label="Key spec">
                        <RadioGroup value={spec} onChange={(e) => setSpec(e.detail.value)} items={specs} />
                      </FormField>
                    )}
                    <ExpandableSection headerText="Advanced options">
                      <KeyValuePairs columns={2} items={[
                        { label: 'Key material origin', value: 'KMS' },
                        { label: 'Regionality', value: 'Single-Region key' },
                      ]} />
                    </ExpandableSection>
                  </SpaceBetween>
                </Container>
              ),
            },
            {
              title: 'Add labels',
              content: (
                <SpaceBetween size="l">
                  <Container header={<Header variant="h2">Alias</Header>}>
                    <SpaceBetween size="l">
                      <FormField label="Alias" description="You can change the alias at any time." constraintText="Letters, numbers, and / _ - only. Don't include the alias/ prefix." errorText={aliasErr}>
                        <Input value={alias} onChange={(e) => setAlias(e.detail.value.trim().replace(/^alias\//, ''))} placeholder="my-app-key" ariaRequired autoFocus />
                      </FormField>
                      <FormField label={<span>Description <i>- optional</i></span>} description="Describe the purpose of the key.">
                        <Textarea value={description} onChange={(e) => setDescription(e.detail.value)} rows={3} placeholder="Encrypts application secrets" />
                      </FormField>
                    </SpaceBetween>
                  </Container>
                  <Container header={<Header variant="h2" description="Tags are key-value pairs that you can use to organize your keys.">Tags <i>- optional</i></Header>}>
                    <TagEditor tags={tags} onChange={setTags} />
                  </Container>
                </SpaceBetween>
              ),
            },
            {
              title: 'Define key policy',
              content: (
                <Container header={<Header variant="h2" description="The default policy gives the account root full access, so IAM policies control who can use the key. The emulator stores key policies but doesn't evaluate them.">Key policy</Header>}>
                  {policy === undefined ? <StatusIndicator type="loading">Loading default policy</StatusIndicator> : (
                    <SpaceBetween size="s">
                      <JsonField label="Key policy" value={policy} onChange={setPolicy} rows={18} />
                      <Button onClick={() => setPolicy(defaultKeyPolicy(account.data ?? '000000000000'))}>Reset to default</Button>
                    </SpaceBetween>
                  )}
                </Container>
              ),
            },
            {
              title: 'Review',
              content: (
                <SpaceBetween size="l">
                  {error && <Alert type="error" header="Couldn't create the key">{error}</Alert>}
                  <Container header={<Header variant="h2" actions={<Button onClick={() => setStep(0)}>Edit</Button>}>Step 1: Key configuration</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'Key type', value: type === 'symmetric' ? 'Symmetric' : 'Asymmetric' },
                      { label: 'Key usage', value: USAGE_LABEL[usage] },
                      { label: 'Key spec', value: spec },
                      { label: 'Origin', value: 'AWS_KMS' },
                      { label: 'Regionality', value: 'Single-Region key' },
                    ]} />
                  </Container>
                  <Container header={<Header variant="h2" actions={<Button onClick={() => setStep(1)}>Edit</Button>}>Step 2: Labels</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'Alias', value: alias ? `alias/${alias}` : '—' },
                      { label: 'Description', value: description || '—' },
                      { label: 'Tags', value: cleanTags(tags).length ? cleanTags(tags).map((t) => `${t.TagKey}=${t.TagValue}`).join(', ') : '—' },
                    ]} />
                  </Container>
                  <Container header={<Header variant="h2" actions={<Button onClick={() => setStep(2)}>Edit</Button>}>Step 3: Key policy</Header>}>
                    <Code content={policy ?? ''} language="json" />
                  </Container>
                </SpaceBetween>
              ),
            },
          ]}
        />
      </SpaceBetween>
    </ContentLayout>
  );
}

// ---------------------------------------------------------------------------
// Key detail

const DETAIL_TABS = ['config', 'policy', 'aliases', 'rotation', 'tags', 'try'] as const;

function KeyDetail({ instance, model, keyId }: Omit<ServiceViewProps, 'subpath'> & { keyId: string }) {
  const [params, setParams] = useSearchParams();
  const { read, write, readOnly } = useService(instance, 'kms');
  const key = useAsync(() => read<{ KeyMetadata: KeyMetadata }>('DescribeKey', { KeyId: keyId }).then((r) => r.KeyMetadata), [read, keyId]);
  const aliases = useAsync(() => read<{ Aliases?: AliasEntry[] }>('ListAliases', { KeyId: keyId }).then((r) => r.Aliases ?? []), [read, keyId]);
  const [scheduling, setScheduling] = useState(false);
  const [editingDescription, setEditingDescription] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const k = key.data;
  const customer = k?.KeyManager !== 'AWS';
  const title = aliases.data?.[0] ? shortAlias(aliases.data[0].AliasName) : keyId;
  const rotatable = Boolean(k && customer && isSymmetric(k) && k.KeyUsage === 'ENCRYPT_DECRYPT' && k.Origin === 'AWS_KMS');
  const tabs = DETAIL_TABS.filter((t) => (t === 'rotation' ? rotatable : t === 'tags' ? customer : true));
  const tab = (tabs as readonly string[]).includes(params.get('tab') ?? '') ? params.get('tab')! : 'config';
  const trail = [{ text: customer ? 'Customer managed keys' : 'AWS managed keys', href: `${BASE}/${customer ? 'customer-managed' : 'aws-managed'}` }, { text: title, href: keyHref(keyId) }];

  const actionItems: ButtonDropdownProps.Item[] = k ? [
    { id: 'enable', text: 'Enable', disabled: readOnly || k.KeyState !== 'Disabled', disabledReason: readOnly ? READ_ONLY_HINT : 'The key is not disabled.' },
    { id: 'disable', text: 'Disable', disabled: readOnly || k.KeyState !== 'Enabled', disabledReason: readOnly ? READ_ONLY_HINT : 'The key is not enabled.' },
    { id: 'schedule', text: 'Schedule key deletion', disabled: readOnly || k.KeyState === 'PendingDeletion', disabledReason: readOnly ? READ_ONLY_HINT : 'The key is already pending deletion.' },
    { id: 'cancel', text: 'Cancel key deletion', disabled: readOnly || k.KeyState !== 'PendingDeletion', disabledReason: readOnly ? READ_ONLY_HINT : 'The key is not pending deletion.' },
  ] : [];
  const onAction = (id: string) => {
    if (!k) return;
    if (id === 'schedule') setScheduling(true);
    else if (id === 'enable') void write('EnableKey', { KeyId: k.KeyId }, `Enabled key ${title}`).then(key.reload, (e: Error) => confirm({ title: 'Couldn\'t enable the key', body: e.message, confirmLabel: 'OK', onConfirm: () => undefined }));
    else if (id === 'disable') confirm({ title: `Disable key ${title}?`, body: 'A disabled key can\'t be used for cryptographic operations until you enable it again.', confirmLabel: 'Disable key', onConfirm: async () => { await write('DisableKey', { KeyId: k.KeyId }, `Disabled key ${title}`); key.reload(); } });
    else if (id === 'cancel') confirm({ title: `Cancel deletion of ${title}?`, body: 'The key stays disabled after you cancel deletion. Enable it to use it again.', confirmLabel: 'Cancel key deletion', onConfirm: async () => { await write('CancelKeyDeletion', { KeyId: k.KeyId }, 'Canceled key deletion'); key.reload(); } });
  };

  return (
    <ContentLayout header={<ServiceHeader model={model} trail={trail} title={title}
      actions={customer && k ? <ButtonDropdown items={actionItems} onItemClick={(e) => onAction(e.detail.id)}>Key actions</ButtonDropdown> : undefined} />}>
      {confirmNode}
      {key.error ? <ErrorAlert error={key.error} onRetry={key.reload} header="Couldn't load the key" /> : !k ? <StatusIndicator type="loading">Loading key</StatusIndicator> : (
        <SpaceBetween size="l">
          <ReadOnlyAlert readOnly={readOnly} />
          {k.KeyState === 'PendingDeletion' && (
            <Alert type="warning" header="This key is scheduled for deletion"
              action={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => onAction('cancel')}>Cancel key deletion</Button>}>
              KMS deletes it on {formatDateTime(k.DeletionDate)}. You can't use the key while deletion is pending.
            </Alert>
          )}
          <Container header={<Header variant="h2" actions={customer ? <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setEditingDescription(true)}>Edit description</Button> : undefined}>General configuration</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Alias', value: aliases.data?.length ? aliases.data.map((a) => a.AliasName).join(', ') : '—' },
              { label: 'Status', value: <KeyState state={k.KeyState} /> },
              { label: 'Creation date', value: formatDateTime(k.CreationDate) },
              { label: 'ARN', value: <span className="es-mono">{k.Arn}</span> },
              { label: 'Description', value: k.Description || '—' },
              { label: 'Regionality', value: k.MultiRegion ? 'Multi-Region' : 'Single Region' },
            ]} />
          </Container>
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            { id: 'config', label: 'Cryptographic configuration', content: <CryptoConfig k={k} /> },
            { id: 'policy', label: 'Key policy', content: <KeyPolicy instance={instance} k={k} editable={customer} /> },
            { id: 'aliases', label: 'Aliases', content: <Aliases instance={instance} k={k} aliases={aliases} editable={customer} /> },
            ...(rotatable ? [{ id: 'rotation', label: 'Key rotation', content: <Rotation instance={instance} k={k} /> }] : []),
            ...(customer ? [{ id: 'tags', label: 'Tags', content: <Tags instance={instance} k={k} /> }] : []),
            { id: 'try', label: 'Try it', content: <TryIt instance={instance} k={k} /> },
          ]} />
          {scheduling && <ScheduleDeletionModal keys={[k]} write={write} onClose={() => setScheduling(false)} onDone={key.reload} />}
          {editingDescription && <DescriptionModal k={k} write={write} onClose={() => setEditingDescription(false)} onDone={key.reload} />}
        </SpaceBetween>
      )}
    </ContentLayout>
  );
}

function DescriptionModal({ k, write, onClose, onDone }: { k: KeyMetadata; write: Write; onClose(): void; onDone(): void }) {
  const [text, setText] = useState(k.Description ?? '');
  return (
    <FormModal title="Edit description" submitLabel="Save changes" onClose={onClose}
      onSubmit={async () => { await write('UpdateKeyDescription', { KeyId: k.KeyId, Description: text }, 'Description updated'); onDone(); }}>
      <FormField label="Description" stretch>
        <Textarea value={text} onChange={(e) => setText(e.detail.value)} rows={4} autoFocus />
      </FormField>
    </FormModal>
  );
}

function CryptoConfig({ k }: { k: KeyMetadata }) {
  const algos = k.EncryptionAlgorithms ?? k.SigningAlgorithms ?? k.MacAlgorithms ?? k.KeyAgreementAlgorithms;
  const algoLabel = k.EncryptionAlgorithms ? 'Encryption algorithms' : k.SigningAlgorithms ? 'Signing algorithms' : k.MacAlgorithms ? 'MAC algorithms' : 'Key agreement algorithms';
  return (
    <Container header={<Header variant="h2">Cryptographic configuration</Header>}>
      <KeyValuePairs columns={3} items={[
        { label: 'Key type', value: keyTypeLabel(k) },
        { label: 'Key spec', value: k.KeySpec ?? '—' },
        { label: 'Key usage', value: USAGE_LABEL[k.KeyUsage ?? ''] ?? k.KeyUsage ?? '—' },
        { label: 'Origin', value: k.Origin === 'AWS_KMS' ? 'AWS KMS' : k.Origin ?? '—' },
        { label: 'Key manager', value: k.KeyManager === 'AWS' ? 'AWS' : 'Customer' },
        { label: algoLabel, value: algos?.length ? algos.join(', ') : '—' },
      ]} />
    </Container>
  );
}

function prettyPolicy(p?: string): string {
  if (!p) return '';
  try { return JSON.stringify(JSON.parse(p), null, 2); } catch { return p; }
}

function KeyPolicy({ instance, k, editable }: { instance: Instance; k: KeyMetadata; editable: boolean }) {
  const { read, write, readOnly } = useService(instance, 'kms');
  const policy = useAsync(() => read<{ Policy?: string }>('GetKeyPolicy', { KeyId: k.KeyId, PolicyName: 'default' }).then((r) => prettyPolicy(r.Policy)), [read, k.KeyId]);
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await write('PutKeyPolicy', { KeyId: k.KeyId, PolicyName: 'default', Policy: JSON.stringify(JSON.parse(draft ?? '{}')) }, 'Key policy saved');
      setDraft(undefined);
      policy.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Container header={<Header variant="h2" description={editable ? 'The emulator stores the policy but doesn\'t evaluate it.' : 'AWS managed key policies can\'t be changed.'}
      actions={editable && draft === undefined ? <Button disabled={readOnly || !policy.data} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => setDraft(policy.data)}>Edit</Button> : undefined}>Key policy</Header>}>
      {policy.error ? <ErrorAlert error={policy.error} onRetry={policy.reload} /> : policy.data === undefined ? <StatusIndicator type="loading">Loading policy</StatusIndicator> : draft === undefined ? (
        <Code content={policy.data} language="json" lineNumbers />
      ) : (
        <SpaceBetween size="s">
          <JsonField label="Policy document" value={draft} onChange={setDraft} rows={20} />
          {error && <Alert type="error">{error}</Alert>}
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={() => { setDraft(undefined); setError(undefined); }}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!jsonIsObject(draft)} onClick={() => void save()}>Save changes</Button>
          </SpaceBetween>
        </SpaceBetween>
      )}
    </Container>
  );
}

function Aliases({ instance, k, aliases, editable }: { instance: Instance; k: KeyMetadata; aliases: ReturnType<typeof useAsync<AliasEntry[]>>; editable: boolean }) {
  const { write, readOnly } = useService(instance, 'kms');
  const [selected, setSelected] = useState<AliasEntry[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [confirmNode, confirm] = useConfirm();
  const reload = () => { setSelected([]); aliases.reload(); };
  return (
    <>
      {confirmNode}
      <ListTable<AliasEntry>
        id="aliases"
        title="Aliases"
        description="Friendly names that refer to this key. Use them in place of the key ID, for example alias/my-key."
        items={aliases.data}
        loading={aliases.loading}
        error={aliases.error}
        onRefresh={reload}
        trackBy="AliasName"
        selectionType={editable ? 'multi' : undefined}
        selectedItems={selected}
        onSelectionChange={setSelected}
        filterPlaceholder="Filter aliases"
        emptyTitle="No aliases"
        emptyAction={editable ? <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create alias</Button> : undefined}
        actions={editable ? <>
          <Button disabled={readOnly || !selected.length} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
            title: selected.length === 1 ? `Delete alias ${selected[0].AliasName}?` : `Delete ${selected.length} aliases?`,
            body: <>Applications that refer to {selected.length === 1 ? 'this alias' : 'these aliases'} can no longer find the key. The key itself isn't affected.</>,
            onConfirm: async () => { for (const a of selected) await write('DeleteAlias', { AliasName: a.AliasName }, `Deleted alias ${a.AliasName}`); reload(); },
          })}>Delete</Button>
          <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create alias</Button>
        </> : undefined}
        columns={[
          { id: 'name', header: 'Alias name', sortingField: 'AliasName', cell: (a) => a.AliasName },
          { id: 'arn', header: 'Alias ARN', cell: (a) => <span className="es-mono">{a.AliasArn ?? '—'}</span> },
          { id: 'created', header: 'Creation date', sortingField: 'CreationDate', cell: (a) => formatDateTime(a.CreationDate) },
        ]}
      />
      {creating && (
        <FormModal title="Create alias" submitLabel="Create alias" disabled={!name || Boolean(aliasError(name))} onClose={() => { setCreating(false); setName(''); }}
          onSubmit={async () => { await write('CreateAlias', { AliasName: `alias/${name}`, TargetKeyId: k.KeyId }, `Created alias alias/${name}`); setName(''); reload(); }}>
          <FormField label="Alias name" constraintText="Letters, numbers, and / _ - only." errorText={aliasError(name)}>
            <Input value={name} onChange={(e) => setName(e.detail.value.trim().replace(/^alias\//, ''))} autoFocus ariaRequired placeholder="my-app-key" />
          </FormField>
        </FormModal>
      )}
    </>
  );
}

interface RotationStatus { KeyRotationEnabled?: boolean; RotationPeriodInDays?: number; NextRotationDate?: string; OnDemandRotationStartDate?: string }
interface RotationEntry { KeyId?: string; RotationDate?: string; RotationType?: string; KeyMaterialId?: string }

function Rotation({ instance, k }: { instance: Instance; k: KeyMetadata }) {
  const { read, readAll, write, readOnly } = useService(instance, 'kms');
  const status = useAsync(() => read<RotationStatus>('GetKeyRotationStatus', { KeyId: k.KeyId }), [read, k.KeyId]);
  const rotations = useAsync(() => readAll<RotationEntry>('ListKeyRotations', { KeyId: k.KeyId }, 'Rotations', 'Marker', 'NextMarker'), [readAll, k.KeyId]);
  const [enabled, setEnabled] = useState<boolean>();
  const [period, setPeriod] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmNode, confirm] = useConfirm();
  const curEnabled = enabled ?? Boolean(status.data?.KeyRotationEnabled);
  const curPeriod = period ?? String(status.data?.RotationPeriodInDays ?? 365);
  const n = Number(curPeriod);
  const periodError = curEnabled && (!Number.isInteger(n) || n < 90 || n > 2560) ? 'Enter a whole number from 90 to 2560.' : undefined;
  const dirty = status.data && (curEnabled !== Boolean(status.data.KeyRotationEnabled) || (curEnabled && n !== (status.data.RotationPeriodInDays ?? 365)));
  const usable = k.KeyState === 'Enabled';
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (curEnabled) await write('EnableKeyRotation', { KeyId: k.KeyId, RotationPeriodInDays: n }, 'Automatic key rotation enabled');
      else await write('DisableKeyRotation', { KeyId: k.KeyId }, 'Automatic key rotation disabled');
      setEnabled(undefined);
      setPeriod(undefined);
      status.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SpaceBetween size="l">
      {confirmNode}
      <Container header={<Header variant="h2" description="KMS generates new key material on a schedule. Old material stays available to decrypt existing ciphertext.">Automatic key rotation</Header>}>
        {status.error ? <ErrorAlert error={status.error} onRetry={status.reload} /> : !status.data ? <StatusIndicator type="loading">Loading</StatusIndicator> : (
          <SpaceBetween size="m">
            {!usable && <Alert type="info">The key must be enabled to change rotation settings.</Alert>}
            <Toggle checked={curEnabled} disabled={readOnly || !usable} onChange={(e) => setEnabled(e.detail.checked)}>Automatically rotate this KMS key</Toggle>
            {curEnabled && (
              <FormField label="Rotation period (in days)" constraintText="From 90 to 2560 days." errorText={periodError}>
                <Input type="number" inputMode="numeric" value={curPeriod} disabled={readOnly || !usable} onChange={(e) => setPeriod(e.detail.value)} />
              </FormField>
            )}
            <KeyValuePairs columns={3} items={[
              { label: 'Status', value: status.data.KeyRotationEnabled ? <StatusIndicator type="success">Enabled</StatusIndicator> : <StatusIndicator type="stopped">Disabled</StatusIndicator> },
              { label: 'Rotation period', value: status.data.KeyRotationEnabled ? `${status.data.RotationPeriodInDays ?? 365} days` : '—' },
              { label: 'Next rotation date', value: formatDateTime(status.data.NextRotationDate) },
            ]} />
            {error && <Alert type="error">{error}</Alert>}
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="primary" loading={busy} disabled={readOnly || !dirty || Boolean(periodError)} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => void save()}>Save</Button>
              <Button disabled={readOnly || !usable} disabledReason={readOnly ? READ_ONLY_HINT : 'The key must be enabled.'} onClick={() => confirm({
                title: 'Rotate key now?', body: 'KMS generates new key material immediately. Existing ciphertext can still be decrypted.', confirmLabel: 'Rotate key',
                onConfirm: async () => { await write('RotateKeyOnDemand', { KeyId: k.KeyId }, 'Key rotation started'); status.reload(); rotations.reload(); },
              })}>Rotate now</Button>
            </SpaceBetween>
          </SpaceBetween>
        )}
      </Container>
      <ListTable<RotationEntry>
        id="rotations"
        title="Key rotations"
        items={rotations.data}
        loading={rotations.loading}
        error={rotations.error}
        onRefresh={rotations.reload}
        trackBy={(r) => `${r.RotationDate}-${r.KeyMaterialId}`}
        filterPlaceholder="Filter rotations"
        emptyTitle="No rotations"
        emptyBody="The key hasn't been rotated yet."
        columns={[
          { id: 'date', header: 'Date', sortingField: 'RotationDate', cell: (r) => formatDateTime(r.RotationDate) },
          { id: 'type', header: 'Rotation type', cell: (r) => (r.RotationType === 'ON_DEMAND' ? 'On demand' : r.RotationType === 'AUTOMATIC' ? 'Automatic' : r.RotationType ?? '—') },
          { id: 'material', header: 'Key material ID', cell: (r) => <span className="es-mono">{r.KeyMaterialId ?? '—'}</span> },
        ]}
      />
    </SpaceBetween>
  );
}

function Tags({ instance, k }: { instance: Instance; k: KeyMetadata }) {
  const { readAll, write, readOnly } = useService(instance, 'kms');
  const tags = useAsync(() => readAll<Tag>('ListResourceTags', { KeyId: k.KeyId }, 'Tags', 'Marker', 'NextMarker'), [readAll, k.KeyId]);
  const [editing, setEditing] = useState<Tag[]>();
  return (
    <>
      <ListTable<Tag>
        id="tags"
        title="Tags"
        items={tags.data}
        loading={tags.loading}
        error={tags.error}
        onRefresh={tags.reload}
        trackBy="TagKey"
        filterPlaceholder="Filter tags"
        emptyTitle="No tags"
        emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setEditing([...(tags.data ?? [])])}>Manage tags</Button>}
        actions={<Button disabled={readOnly || !tags.data} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => setEditing([...(tags.data ?? [])])}>Manage tags</Button>}
        columns={[
          { id: 'key', header: 'Key', sortingField: 'TagKey', cell: (t) => t.TagKey },
          { id: 'value', header: 'Value', sortingField: 'TagValue', cell: (t) => t.TagValue || '—' },
        ]}
      />
      {editing && (
        <FormModal size="large" title="Manage tags" submitLabel="Save changes" disabled={!tagsValid(editing)} onClose={() => setEditing(undefined)}
          onSubmit={async () => {
            const next = cleanTags(editing);
            const removed = (tags.data ?? []).filter((t) => !next.some((n) => n.TagKey === t.TagKey)).map((t) => t.TagKey);
            if (removed.length) await write('UntagResource', { KeyId: k.KeyId, TagKeys: removed });
            if (next.length) await write('TagResource', { KeyId: k.KeyId, Tags: next });
            tags.reload();
          }}>
          <TagEditor tags={editing} onChange={setEditing} />
        </FormModal>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Try it

type TryOp = 'encrypt' | 'decrypt' | 'datakey' | 'mac' | 'sign';

function TryIt({ instance, k }: { instance: Instance; k: KeyMetadata }) {
  const ops = useMemo((): Array<{ value: TryOp; label: string }> => {
    if (k.KeyUsage === 'ENCRYPT_DECRYPT') return [{ value: 'encrypt', label: 'Encrypt' }, { value: 'decrypt', label: 'Decrypt' }, ...(isSymmetric(k) ? [{ value: 'datakey' as const, label: 'Generate data key' }] : [])];
    if (k.KeyUsage === 'GENERATE_VERIFY_MAC') return [{ value: 'mac', label: 'Generate MAC' }];
    if (k.KeyUsage === 'SIGN_VERIFY') return [{ value: 'sign', label: 'Sign' }];
    return [];
  }, [k]);
  const [op, setOp] = useState<TryOp | undefined>(ops[0]?.value);
  const [ciphertextFromEncrypt, setCiphertextFromEncrypt] = useState<string>();
  if (!ops.length || !op) return <Container><EmptyState title="Nothing to try">Try it supports encryption, MAC and signing keys.</EmptyState></Container>;
  return (
    <Container header={<Header variant="h2" description="Runs real calls against the emulator. Plaintext is UTF-8 text; ciphertext and binary values are base64.">Try it</Header>}>
      <SpaceBetween size="l">
        {k.KeyState !== 'Enabled' && <Alert type="warning">The key is {keyStateOf(k.KeyState).label.toLowerCase()}, so these calls fail with KMSInvalidStateException or DisabledException.</Alert>}
        <FormField label="Operation">
          <RadioGroup value={op} onChange={(e) => setOp(e.detail.value as TryOp)} items={ops} />
        </FormField>
        {op === 'encrypt' && <EncryptForm instance={instance} k={k} onCiphertext={(c) => setCiphertextFromEncrypt(c)} onDecrypt={() => setOp('decrypt')} />}
        {op === 'decrypt' && <DecryptForm instance={instance} k={k} initial={ciphertextFromEncrypt} />}
        {op === 'datakey' && <DataKeyForm instance={instance} k={k} />}
        {op === 'mac' && <MessageForm instance={instance} k={k} kind="mac" />}
        {op === 'sign' && <MessageForm instance={instance} k={k} kind="sign" />}
      </SpaceBetween>
    </Container>
  );
}

function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return { busy, error, run };
}

function contextError(text: string): string | undefined {
  if (!text.trim()) return undefined;
  if (!jsonIsObject(text)) return 'Enter a JSON object of string values, like {"purpose": "test"}.';
  const v = JSON.parse(text) as Record<string, unknown>;
  return Object.values(v).every((x) => typeof x === 'string') ? undefined : 'Every value must be a string.';
}

const parseContext = (text: string) => (text.trim() ? JSON.parse(text) as Record<string, string> : undefined);

function AlgorithmSelect({ options, value, onChange, label = 'Encryption algorithm' }: { options: string[]; value: string; onChange(v: string): void; label?: string }) {
  return (
    <FormField label={label}>
      <Select selectedOption={{ value, label: value }} options={options.map((o) => ({ value: o, label: o }))} onChange={(e) => onChange(e.detail.selectedOption.value!)} />
    </FormField>
  );
}

function Output({ label, value, description }: { label: string; value: string; description?: string }) {
  return <FormField label={label} description={description} stretch><Code content={value} /></FormField>;
}

function EncryptForm({ instance, k, onCiphertext, onDecrypt }: { instance: Instance; k: KeyMetadata; onCiphertext(c: string): void; onDecrypt(): void }) {
  const { write, readOnly } = useService(instance, 'kms');
  const [plaintext, setPlaintext] = useState('Hello from Emulator Console');
  const [context, setContext] = useState('');
  const algos = k.EncryptionAlgorithms ?? ['SYMMETRIC_DEFAULT'];
  const [algo, setAlgo] = useState(algos[algos.length - 1]);
  const [out, setOut] = useState<string>();
  const { busy, error, run } = useRun();
  const symmetric = isSymmetric(k);
  return (
    <SpaceBetween size="m">
      <FormField label="Plaintext" constraintText={symmetric ? 'Up to 4,096 bytes.' : 'Asymmetric keys accept small payloads only (for RSA_2048 with OAEP SHA-256, up to 190 bytes).'} stretch>
        <Textarea value={plaintext} onChange={(e) => setPlaintext(e.detail.value)} rows={4} />
      </FormField>
      {!symmetric && <AlgorithmSelect options={algos} value={algo} onChange={setAlgo} />}
      {symmetric && (
        <FormField label={<span>Encryption context <i>- optional</i></span>} description="JSON object. You must pass the same context to decrypt." errorText={contextError(context)} stretch>
          <Input value={context} onChange={(e) => setContext(e.detail.value)} placeholder='{"purpose": "test"}' />
        </FormField>
      )}
      {error && <Alert type="error">{error}</Alert>}
      <SpaceBetween direction="horizontal" size="xs">
        <Button variant="primary" loading={busy} disabled={readOnly || !plaintext || Boolean(contextError(context))} disabledReason={readOnly ? READ_ONLY_HINT : undefined}
          onClick={() => void run(async () => {
            const r = await write<{ CiphertextBlob?: string }>('Encrypt', { KeyId: k.KeyId, Plaintext: plaintext, EncryptionAlgorithm: symmetric ? undefined : algo, EncryptionContext: symmetric ? parseContext(context) : undefined });
            const c = blobToBase64(r.CiphertextBlob);
            setOut(c);
            onCiphertext(c);
          })}>Encrypt</Button>
        {out && <Button onClick={onDecrypt}>Decrypt this ciphertext</Button>}
      </SpaceBetween>
      {out && <Output label="Ciphertext (base64)" value={out} />}
    </SpaceBetween>
  );
}

function DecryptForm({ instance, k, initial }: { instance: Instance; k: KeyMetadata; initial?: string }) {
  const { write, readOnly } = useService(instance, 'kms');
  const [ciphertext, setCiphertext] = useState(initial ?? '');
  const [context, setContext] = useState('');
  const algos = k.EncryptionAlgorithms ?? ['SYMMETRIC_DEFAULT'];
  const [algo, setAlgo] = useState(algos[algos.length - 1]);
  const [out, setOut] = useState<{ text?: string; b64: string }>();
  const { busy, error, run } = useRun();
  const symmetric = isSymmetric(k);
  const ctErr = ciphertext && !isBase64(ciphertext) ? 'Enter base64-encoded ciphertext.' : undefined;
  return (
    <SpaceBetween size="m">
      <FormField label="Ciphertext (base64)" errorText={ctErr} stretch>
        <Textarea value={ciphertext} onChange={(e) => setCiphertext(e.detail.value)} rows={4} placeholder="AQICAHh..." />
      </FormField>
      {!symmetric && <AlgorithmSelect options={algos} value={algo} onChange={setAlgo} />}
      {symmetric && (
        <FormField label={<span>Encryption context <i>- optional</i></span>} errorText={contextError(context)} stretch>
          <Input value={context} onChange={(e) => setContext(e.detail.value)} placeholder='{"purpose": "test"}' />
        </FormField>
      )}
      {error && <Alert type="error">{error}</Alert>}
      <Box>
        <Button variant="primary" loading={busy} disabled={readOnly || !ciphertext || Boolean(ctErr) || Boolean(contextError(context))} disabledReason={readOnly ? READ_ONLY_HINT : undefined}
          onClick={() => void run(async () => {
            const r = await write<{ Plaintext?: string }>('Decrypt', {
              KeyId: k.KeyId, CiphertextBlob: base64Input(ciphertext),
              EncryptionAlgorithm: symmetric ? undefined : algo, EncryptionContext: symmetric ? parseContext(context) : undefined,
            });
            setOut({ text: blobToText(r.Plaintext), b64: blobToBase64(r.Plaintext) });
          })}>Decrypt</Button>
      </Box>
      {out && (out.text !== undefined ? <Output label="Plaintext" value={out.text} /> : <Output label="Plaintext (base64)" description="The plaintext isn't valid UTF-8 text." value={out.b64} />)}
    </SpaceBetween>
  );
}

function DataKeyForm({ instance, k }: { instance: Instance; k: KeyMetadata }) {
  const { write, readOnly } = useService(instance, 'kms');
  const [spec, setSpec] = useState('AES_256');
  const [out, setOut] = useState<{ plaintext: string; ciphertext: string }>();
  const { busy, error, run } = useRun();
  return (
    <SpaceBetween size="m">
      <FormField label="Data key spec" description="Returns a plaintext data key for local encryption and a copy encrypted under this KMS key.">
        <Select selectedOption={{ value: spec, label: spec }} options={[{ value: 'AES_256', label: 'AES_256' }, { value: 'AES_128', label: 'AES_128' }]} onChange={(e) => setSpec(e.detail.selectedOption.value!)} />
      </FormField>
      {error && <Alert type="error">{error}</Alert>}
      <Box>
        <Button variant="primary" loading={busy} disabled={readOnly} disabledReason={READ_ONLY_HINT}
          onClick={() => void run(async () => {
            const r = await write<{ Plaintext?: string; CiphertextBlob?: string }>('GenerateDataKey', { KeyId: k.KeyId, KeySpec: spec });
            setOut({ plaintext: blobToBase64(r.Plaintext), ciphertext: blobToBase64(r.CiphertextBlob) });
          })}>Generate data key</Button>
      </Box>
      {out && (
        <ColumnLayout columns={1}>
          <Output label="Plaintext data key (base64)" description="Use it, then discard it. Never store it." value={out.plaintext} />
          <Output label="Encrypted data key (base64)" description="Store this next to your data. Decrypt it with this KMS key when you need the plaintext key." value={out.ciphertext} />
        </ColumnLayout>
      )}
    </SpaceBetween>
  );
}

function MessageForm({ instance, k, kind }: { instance: Instance; k: KeyMetadata; kind: 'mac' | 'sign' }) {
  const { write, readOnly } = useService(instance, 'kms');
  const algos = (kind === 'mac' ? k.MacAlgorithms : k.SigningAlgorithms) ?? [];
  const [algo, setAlgo] = useState(algos[0] ?? '');
  const [message, setMessage] = useState('Hello from Emulator Console');
  const [out, setOut] = useState<string>();
  const { busy, error, run } = useRun();
  return (
    <SpaceBetween size="m">
      <FormField label="Message" stretch><Textarea value={message} onChange={(e) => setMessage(e.detail.value)} rows={4} /></FormField>
      <AlgorithmSelect label={kind === 'mac' ? 'MAC algorithm' : 'Signing algorithm'} options={algos} value={algo} onChange={setAlgo} />
      {error && <Alert type="error">{error}</Alert>}
      <Box>
        <Button variant="primary" loading={busy} disabled={readOnly || !message || !algo} disabledReason={readOnly ? READ_ONLY_HINT : undefined}
          onClick={() => void run(async () => {
            if (kind === 'mac') {
              const r = await write<{ Mac?: string }>('GenerateMac', { KeyId: k.KeyId, Message: message, MacAlgorithm: algo });
              setOut(blobToBase64(r.Mac));
            } else {
              const r = await write<{ Signature?: string }>('Sign', { KeyId: k.KeyId, Message: message, MessageType: 'RAW', SigningAlgorithm: algo });
              setOut(blobToBase64(r.Signature));
            }
          })}>{kind === 'mac' ? 'Generate MAC' : 'Sign'}</Button>
      </Box>
      {out && <Output label={kind === 'mac' ? 'MAC (base64)' : 'Signature (base64)'} value={out} />}
    </SpaceBetween>
  );
}
