import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import Toggle from '@cloudscape-design/components/toggle';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, JsonField, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable, parseJson } from './_shared';
import { cellText, isItem, keyOf, unmarshallItem, type Item } from './_dynamo';
import { EmptyState, ErrorAlert, JsonCode, useConfirm } from '../components/common';
import { useAsync } from '../lib/hooks';
import { formatBytes, formatDateTime, formatNumber } from '../lib/format';

interface KeyElement { AttributeName: string; KeyType: 'HASH' | 'RANGE' }
interface TableDescription {
  TableName: string;
  TableStatus?: string;
  ItemCount?: number;
  TableSizeBytes?: number;
  KeySchema?: KeyElement[];
  AttributeDefinitions?: Array<{ AttributeName: string; AttributeType: 'S' | 'N' | 'B' }>;
  BillingModeSummary?: { BillingMode?: string };
  CreationDateTime?: string;
  TableArn?: string;
  GlobalSecondaryIndexes?: Array<{ IndexName: string }>;
  StreamSpecification?: { StreamEnabled?: boolean; StreamViewType?: string };
}

const TABLE_NAME = /^[a-zA-Z0-9_.-]{3,255}$/;

function statusType(s?: string) {
  if (s === 'ACTIVE') return 'success' as const;
  if (s === 'CREATING' || s === 'UPDATING') return 'in-progress' as const;
  if (s === 'DELETING') return 'pending' as const;
  return 'info' as const;
}

function keyText(t: TableDescription): string {
  const hash = t.KeySchema?.find((k) => k.KeyType === 'HASH')?.AttributeName;
  const range = t.KeySchema?.find((k) => k.KeyType === 'RANGE')?.AttributeName;
  const type = (n?: string) => t.AttributeDefinitions?.find((a) => a.AttributeName === n)?.AttributeType;
  return [hash && `${hash} (${type(hash)})`, range && `${range} (${type(range)})`].filter(Boolean).join(', ');
}

export default function DynamoDBView({ instance, model, subpath }: ServiceViewProps) {
  const table = decodeURIComponent(subpath.split('/')[0] ?? '');
  return table ? <TableDetail instance={instance} model={model} table={table} /> : <Tables instance={instance} model={model} subpath="" />;
}

function Tables({ instance, model }: ServiceViewProps) {
  const navigate = useNavigate();
  const { read, readAll, write, readOnly } = useService(instance, 'dynamodb');
  const [selected, setSelected] = useState<TableDescription[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const tables = useAsync(async () => {
    const names = await readAll<string>('ListTables', {}, 'TableNames', 'ExclusiveStartTableName', 'LastEvaluatedTableName');
    return Promise.all(names.map((n) => read<{ Table: TableDescription }>('DescribeTable', { TableName: n }).then((r) => r.Table).catch((): TableDescription => ({ TableName: n }))));
  }, [read, readAll]);

  // Tables start in CREATING; poll until they settle.
  const settling = tables.data?.some((t) => t.TableStatus === 'CREATING' || t.TableStatus === 'DELETING');
  useEffect(() => {
    if (!settling) return;
    const t = setTimeout(tables.reload, 1500);
    return () => clearTimeout(t);
  }, [settling, tables.reload, tables.data]);

  return (
    <ContentLayout header={<ServiceHeader model={model} description="Tables and items in this emulator." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        <ResourceTable<TableDescription>
          variant="container"
          title="Tables"
          items={tables.data}
          loading={tables.loading}
          error={tables.error}
          onRefresh={tables.reload}
          trackBy="TableName"
          selectionType="single"
          selectedItems={selected}
          onSelectionChange={setSelected}
          filterPlaceholder="Find tables"
          emptyTitle="No tables"
          emptyBody="Create a table here or with aws dynamodb create-table."
          emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create table</Button>}
          actions={
            <>
              <Button disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
                title: `Delete table ${selected[0].TableName}?`, body: 'The table and all of its items are deleted.',
                onConfirm: async () => { await write('DeleteTable', { TableName: selected[0].TableName }, `Deleting table ${selected[0].TableName}`); setSelected([]); tables.reload(); },
              })}>Delete</Button>
              <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create table</Button>
            </>
          }
          columns={[
            { id: 'name', header: 'Name', sortingField: 'TableName', cell: (t) => <Link href={`/services/dynamodb/${encodeURIComponent(t.TableName)}`} onFollow={(e) => { e.preventDefault(); navigate(`/services/dynamodb/${encodeURIComponent(t.TableName)}`); }}>{t.TableName}</Link> },
            { id: 'status', header: 'Status', cell: (t) => <StatusIndicator type={statusType(t.TableStatus)}>{t.TableStatus ?? 'Unknown'}</StatusIndicator> },
            { id: 'keys', header: 'Keys', cell: keyText },
            { id: 'items', header: 'Items', sortingField: 'ItemCount', cell: (t) => formatNumber(t.ItemCount) },
            { id: 'size', header: 'Size', cell: (t) => formatBytes(t.TableSizeBytes) },
            { id: 'billing', header: 'Capacity mode', cell: (t) => (t.BillingModeSummary?.BillingMode === 'PAY_PER_REQUEST' ? 'On-demand' : 'Provisioned') },
          ]}
        />
        {creating && <CreateTableModal write={write} onClose={() => setCreating(false)} onDone={tables.reload} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

const TYPE_OPTIONS = [{ value: 'S', label: 'String' }, { value: 'N', label: 'Number' }, { value: 'B', label: 'Binary' }];

function CreateTableModal({ write, onClose, onDone }: { write: ReturnType<typeof useService>['write']; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const [pk, setPk] = useState('pk');
  const [pkType, setPkType] = useState('S');
  const [sk, setSk] = useState('');
  const [skType, setSkType] = useState('S');
  const nameError = name && !TABLE_NAME.test(name) ? '3–255 characters: letters, numbers, underscore, hyphen and dot.' : undefined;
  return (
    <FormModal title="Create table" submitLabel="Create table" disabled={!name || Boolean(nameError) || !pk || sk === pk} onClose={onClose}
      description="Creates an on-demand table. Add indexes and streams with the API explorer."
      onSubmit={async () => {
        const defs = [{ AttributeName: pk, AttributeType: pkType }, ...(sk ? [{ AttributeName: sk, AttributeType: skType }] : [])];
        const keys = [{ AttributeName: pk, KeyType: 'HASH' }, ...(sk ? [{ AttributeName: sk, KeyType: 'RANGE' }] : [])];
        await write('CreateTable', { TableName: name, AttributeDefinitions: defs, KeySchema: keys, BillingMode: 'PAY_PER_REQUEST' }, `Creating table ${name}`);
        onDone();
      }}>
      <FormField label="Table name" errorText={nameError}>
        <Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="orders" autoFocus ariaRequired />
      </FormField>
      <ColumnLayout columns={2}>
        <FormField label="Partition key"><Input value={pk} onChange={(e) => setPk(e.detail.value.trim())} ariaRequired /></FormField>
        <FormField label="Type"><Select selectedOption={TYPE_OPTIONS.find((o) => o.value === pkType)!} options={TYPE_OPTIONS} onChange={(e) => setPkType(e.detail.selectedOption.value!)} /></FormField>
        <FormField label={<span>Sort key <i>- optional</i></span>} errorText={sk && sk === pk ? 'Must differ from the partition key.' : undefined}>
          <Input value={sk} onChange={(e) => setSk(e.detail.value.trim())} placeholder="sk" />
        </FormField>
        <FormField label="Type"><Select disabled={!sk} selectedOption={TYPE_OPTIONS.find((o) => o.value === skType)!} options={TYPE_OPTIONS} onChange={(e) => setSkType(e.detail.selectedOption.value!)} /></FormField>
      </ColumnLayout>
    </FormModal>
  );
}

function TableDetail({ instance, model, table }: Omit<ServiceViewProps, 'subpath'> & { table: string }) {
  const [params, setParams] = useSearchParams();
  const { read } = useService(instance, 'dynamodb');
  const desc = useAsync(() => read<{ Table: TableDescription }>('DescribeTable', { TableName: table }).then((r) => r.Table), [read, table]);
  const tab = params.get('tab') ?? 'items';
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: table, href: `/services/dynamodb/${encodeURIComponent(table)}` }]} title={table}
      description={desc.data ? <>Keys: {keyText(desc.data)} · <StatusIndicator type={statusType(desc.data.TableStatus)}>{desc.data.TableStatus}</StatusIndicator></> : undefined} />}>
      {desc.error ? <ErrorAlert error={desc.error} onRetry={desc.reload} /> : (
        <Tabs
          activeTabId={tab}
          onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })}
          tabs={[
            { id: 'items', label: 'Items', content: desc.data ? <Items instance={instance} table={desc.data} /> : <Box>Loading…</Box> },
            {
              id: 'details', label: 'Details', content: desc.data && (
                <SpaceBetween size="l">
                  <Container header={<Header variant="h2">Overview</Header>}>
                    <KeyValuePairs columns={3} items={[
                      { label: 'Items', value: formatNumber(desc.data.ItemCount) },
                      { label: 'Size', value: formatBytes(desc.data.TableSizeBytes) },
                      { label: 'Capacity mode', value: desc.data.BillingModeSummary?.BillingMode ?? 'PROVISIONED' },
                      { label: 'Created', value: formatDateTime(desc.data.CreationDateTime) },
                      { label: 'Indexes', value: String(desc.data.GlobalSecondaryIndexes?.length ?? 0) },
                      { label: 'Stream', value: desc.data.StreamSpecification?.StreamEnabled ? desc.data.StreamSpecification.StreamViewType : 'Off' },
                      { label: 'ARN', value: <span className="es-mono">{desc.data.TableArn}</span> },
                    ]} />
                  </Container>
                  <Container header={<Header variant="h2" description="DescribeTable response">Raw description</Header>}><JsonCode value={desc.data} /></Container>
                </SpaceBetween>
              ),
            },
          ]}
        />
      )}
    </ContentLayout>
  );
}

const PAGE_SIZE = 50;

function Items({ instance, table }: { instance: ServiceViewProps['instance']; table: TableDescription }) {
  const { read, write, readOnly } = useService(instance, 'dynamodb');
  const [confirmNode, confirm] = useConfirm();
  const keyNames = useMemo(() => [...(table.KeySchema ?? [])].sort((a) => (a.KeyType === 'HASH' ? -1 : 1)).map((k) => k.AttributeName), [table]);
  const hashKey = keyNames[0];
  const hashType = table.AttributeDefinitions?.find((a) => a.AttributeName === hashKey)?.AttributeType ?? 'S';
  const [items, setItems] = useState<Item[]>();
  const [lastKey, setLastKey] = useState<Item>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error>();
  const [queryValue, setQueryValue] = useState('');
  const [activeQuery, setActiveQuery] = useState<string>();
  const [raw, setRaw] = useState(false);
  const [selected, setSelected] = useState<Item[]>([]);
  const [editing, setEditing] = useState<{ item?: Item }>();

  const fetchPage = useCallback(async (start?: Item, q?: string) => {
    setLoading(true);
    setError(undefined);
    try {
      const input: Record<string, unknown> = { TableName: table.TableName, Limit: PAGE_SIZE, ExclusiveStartKey: start };
      const r = q !== undefined
        ? await read<{ Items?: Item[]; LastEvaluatedKey?: Item }>('Query', { ...input, KeyConditionExpression: '#k = :v', ExpressionAttributeNames: { '#k': hashKey }, ExpressionAttributeValues: { ':v': { [hashType]: q } } })
        : await read<{ Items?: Item[]; LastEvaluatedKey?: Item }>('Scan', input);
      setItems((prev) => (start ? [...(prev ?? []), ...(r.Items ?? [])] : r.Items ?? []));
      setLastKey(r.LastEvaluatedKey && Object.keys(r.LastEvaluatedKey).length ? r.LastEvaluatedKey : undefined);
    } catch (e) {
      setError(e as Error);
    } finally {
      setLoading(false);
    }
  }, [read, table.TableName, hashKey, hashType]);

  useEffect(() => { void fetchPage(undefined, activeQuery); }, [fetchPage, activeQuery]);
  const reload = () => { setSelected([]); void fetchPage(undefined, activeQuery); };

  const columns = useMemo(() => {
    const names = new Set<string>(keyNames);
    for (const it of items ?? []) for (const k of Object.keys(it)) names.add(k);
    return [...names].slice(0, 12);
  }, [items, keyNames]);

  const rowKey = (it: Item) => JSON.stringify(keyOf(it, keyNames));

  return (
    <SpaceBetween size="m">
      {confirmNode}
      <Container>
        <form onSubmit={(e) => { e.preventDefault(); setActiveQuery(queryValue ? queryValue : undefined); }}>
          <SpaceBetween direction="horizontal" size="xs" alignItems="end">
            <FormField label={`Query by ${hashKey}`} description="Leave empty to scan the whole table.">
              <Input value={queryValue} onChange={(e) => setQueryValue(e.detail.value)} placeholder={`${hashKey} value`} type={hashType === 'N' ? 'number' : 'text'} />
            </FormField>
            <Button formAction="submit" variant="primary">{queryValue ? 'Query' : 'Scan'}</Button>
            {activeQuery !== undefined && <Button onClick={() => { setQueryValue(''); setActiveQuery(undefined); }}>Clear</Button>}
            <Toggle checked={raw} onChange={(e) => setRaw(e.detail.checked)}>Show DynamoDB JSON</Toggle>
          </SpaceBetween>
        </form>
      </Container>
      <Table
        variant="container"
        items={items ?? []}
        loading={loading && !items}
        loadingText="Scanning"
        trackBy={rowKey}
        selectionType="multi"
        selectedItems={selected}
        onSelectionChange={(e) => setSelected(e.detail.selectedItems)}
        ariaLabels={{ itemSelectionLabel: (_d, it) => `Select ${rowKey(it)}`, allItemsSelectionLabel: () => 'Select all items', selectionGroupLabel: 'Items' }}
        resizableColumns
        wrapLines={false}
        onRowClick={(e) => setEditing({ item: e.detail.item })}
        header={
          <Header variant="h2" counter={items ? `(${items.length}${lastKey ? '+' : ''})` : undefined}
            description={activeQuery !== undefined ? `Items where ${hashKey} = ${activeQuery}` : 'All items (scan)'}
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                <Button iconName="refresh" ariaLabel="Refresh items" loading={loading && Boolean(items)} onClick={reload} />
                <Button disabled={readOnly || selected.length === 0} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
                  title: `Delete ${selected.length} item${selected.length === 1 ? '' : 's'}?`, body: `The selected item${selected.length === 1 ? ' is' : 's are'} permanently removed from ${table.TableName}.`, confirmLabel: 'Delete',
                  onConfirm: async () => {
                    for (const it of selected) await write('DeleteItem', { TableName: table.TableName, Key: keyOf(it, keyNames) });
                    reload();
                  },
                })}>Delete</Button>
                <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setEditing({})}>Create item</Button>
              </SpaceBetween>
            }
          >
            Items
          </Header>
        }
        columnDefinitions={raw
          ? [{ id: 'json', header: 'Item', cell: (it) => <span className="es-mono">{JSON.stringify(it)}</span> }]
          : columns.map((c) => ({ id: c, header: keyNames.includes(c) ? `${c} (key)` : c, cell: (it: Item) => <span className="es-truncate" title={cellText(it[c])}>{cellText(it[c])}</span> }))}
        empty={error ? <ErrorAlert error={error} onRetry={reload} /> : <EmptyState title="No items">{activeQuery !== undefined ? 'No items match this key.' : 'This table is empty.'}</EmptyState>}
        footer={lastKey ? <Box textAlign="center"><Button loading={loading} onClick={() => void fetchPage(lastKey, activeQuery)}>Load more</Button></Box> : undefined}
      />
      {editing && <ItemEditor table={table} keyNames={keyNames} item={editing.item} readOnly={readOnly} write={write} onClose={() => setEditing(undefined)} onDone={reload} />}
    </SpaceBetween>
  );
}

function ItemEditor({ table, keyNames, item, readOnly, write, onClose, onDone }: {
  table: TableDescription;
  keyNames: string[];
  item?: Item;
  readOnly: boolean;
  write: ReturnType<typeof useService>['write'];
  onClose(): void;
  onDone(): void;
}) {
  const template = useMemo(() => {
    if (item) return JSON.stringify(item, null, 2);
    const t: Item = {};
    for (const k of keyNames) {
      const type = table.AttributeDefinitions?.find((a) => a.AttributeName === k)?.AttributeType ?? 'S';
      t[k] = type === 'N' ? { N: '0' } : type === 'B' ? { B: '' } : { S: '' };
    }
    return JSON.stringify(t, null, 2);
  }, [item, keyNames, table]);
  const [text, setText] = useState(template);
  const parsed = parseJson(text);
  const valid = !parsed.error && isItem(parsed.value) && keyNames.every((k) => (parsed.value as Item)[k]);
  const plain = valid ? unmarshallItem(parsed.value as Item) : undefined;
  return (
    <FormModal size="large" title={item ? 'Edit item' : 'Create item'} submitLabel={item ? 'Save item' : 'Create item'} disabled={readOnly || !valid} onClose={onClose}
      description={readOnly ? READ_ONLY_HINT : 'Uses DynamoDB JSON: every value is wrapped in its type, for example {"S": "text"} or {"N": "42"}. Saving replaces the whole item (PutItem).'}
      onSubmit={async () => {
        await write('PutItem', { TableName: table.TableName, Item: parsed.value }, item ? 'Item saved' : 'Item created');
        onDone();
      }}>
      <JsonField label="Item" value={text} onChange={setText} rows={16} />
      {!parsed.error && !valid && <Alert type="warning">The item must be DynamoDB JSON and include the key attribute{keyNames.length > 1 ? 's' : ''} {keyNames.join(', ')}.</Alert>}
      {plain && <FormField label="As plain JSON" stretch><JsonCode value={plain} /></FormField>}
    </FormModal>
  );
}
