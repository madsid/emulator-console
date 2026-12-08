// Console pages for any inferred resource type: list, details, create, edit and actions.
import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown, { type ButtonDropdownProps } from '@cloudscape-design/components/button-dropdown';
import Container from '@cloudscape-design/components/container';
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import Modal from '@cloudscape-design/components/modal';
import SegmentedControl from '@cloudscape-design/components/segmented-control';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Spinner from '@cloudscape-design/components/spinner';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import Tabs, { type TabsProps } from '@cloudscape-design/components/tabs';
import type { InstanceInfo, ServiceModel } from '../../../src/shared/types';
import { isReadOnlyOperation } from '../../../src/shared/ops';
import { EmptyState, ErrorAlert, JsonCode, useConfirm } from '../components/common';
import { JsonEditor, parseJsonObject } from '../components/JsonEditor';
import { useAsync } from '../lib/hooks';
import { formatDateTime } from '../lib/format';
import { rankColumns, resolveShape, scalarMembers } from '../lib/shapes';
import { ResourceTable, READ_ONLY_HINT } from '../services/_shared';
import { useService } from '../services/useService';
import { ServiceHeader } from '../services/ServiceHeader';
import { humanize, lowerLabel } from './naming';
import { itemId, itemName, requiredMembers, unwrapOutput, type ResourceType, type ServiceResources } from './resources';
import { ShapeForm, toApiInput, validate, type FormErrors, type FormValue } from './ShapeForm';

export const base = (model: ServiceModel) => `/services/${model.id}`;
export const listHref = (model: ServiceModel, t: ResourceType, parent: Record<string, string> = {}) =>
  `${base(model)}/resources/${t.noun}${qs(parent)}`;
export const detailHref = (model: ServiceModel, t: ResourceType, id: string, parent: Record<string, string> = {}) =>
  `${base(model)}/resources/${t.noun}/detail${qs({ ...parent, id })}`;

function qs(p: Record<string, string>): string {
  const s = new URLSearchParams(Object.entries(p).filter(([, v]) => v)).toString();
  return s ? `?${s}` : '';
}

/** Parent identifiers (e.g. Bucket) carried in the query string. */
function useParentParams(t: ResourceType): [Record<string, string>, (k: string, v: string) => void] {
  const [params, setParams] = useSearchParams();
  const values = Object.fromEntries(t.parentParams.map((p) => [p, params.get(p) ?? '']));
  return [values, (k, v) => setParams((prev) => { const n = new URLSearchParams(prev); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true })];
}

function cellValue(v: unknown): ReactNode {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number') return v.toLocaleString();
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return formatDateTime(v);
    if (/^(ACTIVE|AVAILABLE|ENABLED|RUNNING|READY|SUCCEEDED|COMPLETE|CREATE_COMPLETE|UPDATE_COMPLETE|InService|Active|Available|Enabled|Running|Ready)$/.test(v)) return <StatusIndicator type="success">{v}</StatusIndicator>;
    if (/(CREATING|UPDATING|DELETING|PENDING|IN_PROGRESS|Creating|Updating|Deleting|Pending|InProgress)$/.test(v)) return <StatusIndicator type="in-progress">{v}</StatusIndicator>;
    if (/^(FAILED|ERROR|DISABLED|STOPPED|INACTIVE|Failed|Error|Disabled|Stopped|Inactive)$|_FAILED$/.test(v)) return <StatusIndicator type={/DISABLED|STOPPED|INACTIVE|Disabled|Stopped|Inactive/.test(v) ? 'stopped' : 'error'}>{v}</StatusIndicator>;
    return <span className="es-truncate" title={v}>{v}</span>;
  }
  return <span className="es-truncate es-mono">{JSON.stringify(v)}</span>;
}

/** Reads every page of a list operation (up to a cap). */
async function listAll(read: (op: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>, model: ServiceModel, t: ResourceType, input: Record<string, unknown>) {
  const op = model.operations[t.listOp!];
  const out: unknown[] = [];
  let more = false;
  let req = { ...input };
  for (let i = 0; i < 20; i++) {
    const page = await read(t.listOp!, req);
    const items = t.listMember ? page[t.listMember.name] : undefined;
    if (Array.isArray(items)) out.push(...items);
    const token = op.paginated?.outputToken ? page[op.paginated.outputToken.split('.').pop()!] : undefined;
    if (!token || !op.paginated?.inputToken) { more = false; break; }
    req = { ...req, [op.paginated.inputToken]: token };
    more = true;
  }
  return { items: out, more };
}

function ParentPicker({ instance, model, resources, t, values, set }: {
  instance: InstanceInfo; model: ServiceModel; resources: ServiceResources; t: ResourceType; values: Record<string, string>; set(k: string, v: string): void;
}) {
  const parent = t.parent ? resources.byNoun.get(t.parent) : undefined;
  const { read } = useService(instance, model.id);
  const options = useAsync(async () => {
    if (!parent?.listOp) return [];
    const { items } = await listAll(read, model, parent, {});
    return items.map((i) => itemId(parent, i)).filter((x): x is string => Boolean(x));
  }, [parent?.noun, instance.id]);
  return (
    <Container header={<Header variant="h2" description={`${t.pluralLabel} belong to a ${parent ? lowerLabel(parent.noun) : 'parent resource'}. Choose one to list them.`}>Scope</Header>}>
      <SpaceBetween direction="horizontal" size="l">
        {t.parentParams.map((p) => (
          <FormField key={p} label={humanize(p)}>
            <div style={{ minWidth: 320 }}>
              {parent && p === t.parentParams[0] && (options.data?.length ?? 0) > 0 ? (
                <Select selectedOption={values[p] ? { value: values[p], label: values[p] } : null} placeholder={`Choose a ${lowerLabel(parent.noun)}`}
                  filteringType="auto" options={(options.data ?? []).map((o) => ({ value: o, label: o }))} onChange={(e) => set(p, e.detail.selectedOption.value!)} />
              ) : (
                <Input value={values[p]} placeholder={humanize(p)} onChange={(e) => set(p, e.detail.value)} />
              )}
            </div>
          </FormField>
        ))}
      </SpaceBetween>
    </Container>
  );
}

export function ResourceListPage({ instance, model, resources, t, embedded, parentValues }: {
  instance: InstanceInfo; model: ServiceModel; resources: ServiceResources; t: ResourceType; embedded?: boolean; parentValues?: Record<string, string>;
}) {
  const navigate = useNavigate();
  const [urlParents, setParent] = useParentParams(t);
  const parents = parentValues ?? urlParents;
  const ready = t.parentParams.every((p) => parents[p]);
  const { read, write, readOnly } = useService(instance, model.id);
  const data = useAsync(async () => (ready ? listAll(read, model, t, parents) : { items: [], more: false }), [t.noun, instance.id, JSON.stringify(parents)]);
  const [selected, setSelected] = useState<unknown[]>([]);
  const [confirmNode, confirm] = useConfirm();
  const [action, setAction] = useState<{ op: string; id: string }>();

  const columns = useMemo(() => {
    if (!t.listMember) return [];
    const item = resolveShape(model, t.listMember.itemTarget);
    if (item.type !== 'structure') return ['value'];
    return rankColumns(scalarMembers(model, t.listMember.itemTarget)).slice(0, 7);
  }, [model, t]);
  const nameCol = columns.find((c) => /Name$/.test(c)) ?? columns[0];
  const canOpen = Boolean(t.getOp || t.actions.length || t.deleteOp || t.children.length || resources.tags);
  const idOf = (item: unknown) => itemId(t, item) ?? '';
  const one = selected.length === 1 ? idOf(selected[0]) : undefined;

  const remove = () => {
    const ids = selected.map(idOf).filter(Boolean);
    confirm({
      title: ids.length === 1 ? `Delete ${lowerLabel(t.noun)} ${ids[0]}?` : `Delete ${ids.length} ${lowerLabel(t.plural)}?`,
      body: <>{ids.length === 1 ? <b>{ids[0]}</b> : <ul>{ids.map((i) => <li key={i}>{i}</li>)}</ul>} will be permanently deleted from this emulator.</>,
      confirmLabel: 'Delete',
      onConfirm: async () => {
        for (const id of ids) await write(t.deleteOp!, { ...parents, [t.idMember!]: id });
        setSelected([]);
        data.reload();
      },
    });
  };

  const actionItems: ButtonDropdownProps.ItemOrGroup[] = [
    ...(t.updateOp ? [{ id: '__edit', text: 'Edit', disabled: !one || readOnly, disabledReason: readOnly ? READ_ONLY_HINT : 'Select one item' }] : []),
    ...t.actions.map((a) => ({ id: a, text: humanize(a), disabled: !one || (readOnly && !isReadOnlyOperation(a)), disabledReason: !one ? 'Select one item' : READ_ONLY_HINT })),
  ];

  const table = (
    <ResourceTable<unknown>
      title={t.pluralLabel}
      variant={embedded ? 'container' : 'full-page'}
      description={embedded ? undefined : model.operations[t.listOp!].doc}
      items={ready ? data.data?.items : []}
      loading={data.loading}
      error={data.error}
      onRefresh={data.reload}
      trackBy={(i) => idOf(i) || JSON.stringify(i)}
      selectionType={t.deleteOp || t.actions.length || t.updateOp ? 'multi' : undefined}
      selectedItems={selected}
      onSelectionChange={setSelected}
      filterPlaceholder={`Find ${lowerLabel(t.plural)}`}
      emptyTitle={ready ? `No ${lowerLabel(t.plural)}` : `Choose a ${lowerLabel(t.parentParams[0] ?? 'parent')}`}
      emptyBody={ready ? `This emulator has no ${lowerLabel(t.plural)} yet.` : undefined}
      emptyAction={ready && t.createOp ? <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${base(model)}/resources/${t.noun}/create${qs(parents)}`)}>Create {lowerLabel(t.noun)}</Button> : undefined}
      actions={
        <>
          {canOpen && <Button disabled={!one} onClick={() => one && navigate(detailHref(model, t, one, parents))}>View details</Button>}
          {t.deleteOp && <Button disabled={selected.length === 0 || readOnly} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={remove}>Delete</Button>}
          {actionItems.length > 0 && (
            <ButtonDropdown items={actionItems} onItemClick={(e) => {
              if (!one) return;
              if (e.detail.id === '__edit') navigate(`${base(model)}/resources/${t.noun}/edit${qs({ ...parents, id: one })}`);
              else setAction({ op: e.detail.id, id: one });
            }}>Actions</ButtonDropdown>
          )}
          {t.createOp && <Button variant="primary" disabled={readOnly || !ready} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => navigate(`${base(model)}/resources/${t.noun}/create${qs(parents)}`)}>Create {lowerLabel(t.noun)}</Button>}
        </>
      }
      columns={columns.map((c): TableProps.ColumnDefinition<unknown> => ({
        id: c,
        header: c === 'value' ? t.label : humanize(c),
        sortingComparator: c === 'value' ? undefined : (a, b) => String((a as FormValue)[c] ?? '').localeCompare(String((b as FormValue)[c] ?? '')),
        cell: (item) => {
          const v = c === 'value' ? item : (item as FormValue)[c];
          if (c === nameCol && canOpen && idOf(item)) {
            { const href = detailHref(model, t, idOf(item), parents); return <Link href={href} onFollow={(e) => { e.preventDefault(); navigate(href); }}>{String(v ?? idOf(item))}</Link>; }
          }
          return cellValue(v);
        },
      }))}
    />
  );

  return (
    <SpaceBetween size="l">
      {confirmNode}
      {!embedded && <Breadcrumbs model={model} trail={[{ text: t.pluralLabel, href: listHref(model, t) }]} />}
      {!embedded && t.parentParams.length > 0 && <ParentPicker instance={instance} model={model} resources={resources} t={t} values={parents} set={setParent} />}
      {data.data?.more && <Alert type="info">Showing the first 20 pages. Use the API explorer for the rest.</Alert>}
      {table}
      {action && <ActionModal instance={instance} model={model} t={t} op={action.op} id={action.id} parents={parents} onClose={(changed) => { setAction(undefined); if (changed) data.reload(); }} />}
    </SpaceBetween>
  );
}

function Breadcrumbs({ model, trail }: { model: ServiceModel; trail: Array<{ text: string; href: string }> }) {
  // ServiceHeader renders breadcrumbs plus the h1; list pages use the table header as h1, so only crumbs here.
  return <ServiceHeader model={model} trail={trail} crumbsOnly />;
}

/** Runs any operation against one resource, with the identifier filled in. */
export function ActionModal({ instance, model, t, op, id, parents, onClose }: {
  instance: InstanceInfo; model: ServiceModel; t: ResourceType; op: string; id: string; parents: Record<string, string>; onClose(changed: boolean): void;
}) {
  const { read, write, readOnly } = useService(instance, model.id);
  const opModel = model.operations[op];
  const fixed = { ...parents, ...(t.idMember ? { [t.idMember]: id } : {}) };
  const [value, setValue] = useState<FormValue>({});
  const [errors, setErrors] = useState<FormErrors>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<unknown>();
  const readOp = isReadOnlyOperation(op, opModel.readonly);
  const run = async () => {
    const input = { ...toApiInput(model, opModel.input, value), ...fixed };
    const errs = validate(model, opModel.input, input);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true); setError(undefined);
    try {
      const out = readOp ? await read(op, input) : await write(op, input, `${humanize(op)} succeeded`);
      setResult(out);
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const hasFields = Object.keys(resolveShape(model, opModel.input).members ?? {}).some((m) => !(m in fixed));
  return (
    <Modal visible size="large" onDismiss={() => onClose(result !== undefined && !readOp)} header={`${humanize(op)}: ${id}`}
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={() => onClose(result !== undefined && !readOp)}>{result !== undefined ? 'Close' : 'Cancel'}</Button>
            <Button variant="primary" loading={busy} disabled={readOnly && !readOp} disabledReason={READ_ONLY_HINT} onClick={() => void run()}>{result !== undefined ? 'Run again' : humanize(op)}</Button>
          </SpaceBetween>
        </Box>
      }
    >
      <SpaceBetween size="l">
        {opModel.doc && <Box color="text-body-secondary">{opModel.doc}</Box>}
        {hasFields && <ShapeForm model={model} target={opModel.input} value={value} onChange={setValue} errors={errors} hidden={Object.keys(fixed)} />}
        {error !== undefined && <ErrorAlert header={`${op} failed`} error={error} />}
        {result !== undefined && <Container header={<Header variant="h3">Response</Header>}><JsonCode value={result} /></Container>}
      </SpaceBetween>
    </Modal>
  );
}

function DetailsKV({ data }: { data: FormValue }) {
  const scalars = Object.entries(data).filter(([, v]) => v === null || typeof v !== 'object');
  if (scalars.length === 0) return <Box color="text-body-secondary">No scalar properties.</Box>;
  return (
    <KeyValuePairs
      columns={3}
      items={rankColumns(scalars.map(([k]) => k)).map((k) => {
        const v = data[k];
        const copy = typeof v === 'string' && /(Arn|ARN|Id|Url|URL|Endpoint|Uri)$/.test(k);
        return {
          label: humanize(k),
          value: copy
            ? <CopyToClipboard variant="inline" textToCopy={v as string} copyButtonAriaLabel={`Copy ${humanize(k)}`} copySuccessText="Copied" copyErrorText="Couldn't copy" />
            : cellValue(v),
        };
      })}
    />
  );
}

function NestedValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) {
    if (value.length === 0) return <Box color="text-body-secondary">None</Box>;
    if (value.every((v) => v && typeof v === 'object' && !Array.isArray(v))) {
      const cols = [...new Set(value.flatMap((v) => Object.keys(v as object)))].filter((k) => value.some((v) => typeof (v as FormValue)[k] !== 'object')).slice(0, 8);
      if (cols.length === 0) return <JsonCode value={value} />;
      return (
        <Table<FormValue> variant="embedded" items={value as FormValue[]} columnDefinitions={cols.map((c) => ({ id: c, header: humanize(c), cell: (r: FormValue) => cellValue(r[c]) }))}
          empty={<Box>None</Box>} wrapLines />
      );
    }
    return <ul style={{ margin: 0 }}>{value.map((v, i) => <li key={i}><span className="es-mono">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span></li>)}</ul>;
  }
  if (value && typeof value === 'object') {
    const obj = value as FormValue;
    const nested = Object.entries(obj).filter(([, v]) => v && typeof v === 'object');
    return (
      <SpaceBetween size="m">
        <DetailsKV data={obj} />
        {nested.map(([k, v]) => <Container key={k} header={<Header variant="h3">{humanize(k)}</Header>}><NestedValue value={v} /></Container>)}
      </SpaceBetween>
    );
  }
  return <span>{String(value)}</span>;
}

function TagsPanel({ instance, model, resources, arn }: { instance: InstanceInfo; model: ServiceModel; resources: ServiceResources; arn: string }) {
  const tags = resources.tags!;
  const { read, write, readOnly } = useService(instance, model.id);
  const arnMember = tags.arnMember ?? 'ResourceArn';
  const data = useAsync(async () => {
    if (!tags.list) return [];
    const out = await read(tags.list, { [arnMember]: arn });
    const raw = out.Tags ?? out.tags ?? out.TagList ?? out.ResourceTags ?? Object.values(out).find((v) => typeof v === 'object');
    if (Array.isArray(raw)) return raw.map((t) => ({ key: String((t as FormValue).Key ?? (t as FormValue).key ?? ''), value: String((t as FormValue).Value ?? (t as FormValue).value ?? '') }));
    if (raw && typeof raw === 'object') return Object.entries(raw as FormValue).map(([key, value]) => ({ key, value: String(value) }));
    return [];
  }, [arn]);
  const [adding, setAdding] = useState(false);
  const [k, setK] = useState('');
  const [v, setV] = useState('');
  const tagShape = tags.tag ? resolveShape(model, model.operations[tags.tag].input) : undefined;
  const tagsMember = Object.entries(tagShape?.members ?? {}).find(([n]) => n !== arnMember);
  const isMap = tagsMember ? resolveShape(model, tagsMember[1].target).type === 'map' : false;
  const add = async () => {
    if (!tags.tag || !tagsMember) return;
    await write(tags.tag, { [arnMember]: arn, [tagsMember[0]]: isMap ? { [k]: v } : [{ Key: k, Value: v }] }, 'Tag added');
    setAdding(false); setK(''); setV(''); data.reload();
  };
  const untagMember = tags.untag ? Object.keys(resolveShape(model, model.operations[tags.untag].input).members ?? {}).find((n) => n !== arnMember) : undefined;
  const remove = async (key: string) => {
    if (!tags.untag || !untagMember) return;
    await write(tags.untag, { [arnMember]: arn, [untagMember]: [key] }, 'Tag removed');
    data.reload();
  };
  return (
    <Table
      variant="embedded"
      loading={data.loading}
      items={data.data ?? []}
      empty={data.error ? <ErrorAlert error={data.error} onRetry={data.reload} /> : <EmptyState title="No tags" />}
      header={<Header counter={data.data ? `(${data.data.length})` : undefined} actions={tags.tag && <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setAdding(true)}>Add tag</Button>}>Tags</Header>}
      columnDefinitions={[
        { id: 'key', header: 'Key', cell: (t) => t.key },
        { id: 'value', header: 'Value', cell: (t) => t.value || '—' },
        { id: 'remove', header: '', width: 100, cell: (t) => tags.untag && <Button variant="inline-link" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => void remove(t.key)}>Remove</Button> },
      ]}
      footer={adding && (
        <SpaceBetween direction="horizontal" size="xs" alignItems="end">
          <FormField label="Key"><Input value={k} onChange={(e) => setK(e.detail.value)} /></FormField>
          <FormField label="Value"><Input value={v} onChange={(e) => setV(e.detail.value)} /></FormField>
          <Button variant="primary" disabled={!k} onClick={() => void add()}>Add</Button>
          <Button variant="link" onClick={() => setAdding(false)}>Cancel</Button>
        </SpaceBetween>
      )}
    />
  );
}

export function ResourceDetailPage({ instance, model, resources, t }: { instance: InstanceInfo; model: ServiceModel; resources: ServiceResources; t: ResourceType }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const id = params.get('id') ?? '';
  const parents = Object.fromEntries(t.parentParams.map((p) => [p, params.get(p) ?? '']));
  const { read, write, readOnly } = useService(instance, model.id);
  const [confirmNode, confirm] = useConfirm();
  const [action, setAction] = useState<string>();
  const data = useAsync(async () => {
    if (t.getOp && t.idMember) {
      const out = await read(t.getOp, { ...parents, [t.idMember]: id });
      return unwrapOutput(model, t.getOp, out);
    }
    const { items } = await listAll(read, model, t, parents);
    const found = items.find((i) => itemId(t, i) === id);
    if (found === undefined) throw new Error(`${t.label} ${id} was not found`);
    return (typeof found === 'object' ? found : { [t.idMember ?? 'Value']: found }) as FormValue;
  }, [t.noun, id, instance.id, JSON.stringify(parents)]);

  const d = data.data;
  const arn = d ? (Object.entries(d).find(([k, v]) => /arn$/i.test(k) && typeof v === 'string')?.[1] as string | undefined) ?? (/^arn:/.test(id) ? id : undefined) : undefined;
  const name = d ? itemName(t, d) || id : id;

  const remove = () => confirm({
    title: `Delete ${lowerLabel(t.noun)} ${name}?`,
    body: <><b>{name}</b> will be permanently deleted from this emulator.</>,
    confirmLabel: 'Delete',
    onConfirm: async () => { await write(t.deleteOp!, { ...parents, [t.idMember!]: id }, `Deleted ${name}`); navigate(listHref(model, t, parents)); },
  });

  const tabs: TabsProps.Tab[] = [];
  if (d) {
    for (const [k, v] of Object.entries(d)) {
      if (v && typeof v === 'object' && !(Array.isArray(v) && v.length === 0)) tabs.push({ id: `f:${k}`, label: humanize(k), content: <NestedValue value={v} /> });
    }
  }
  for (const child of t.children.map((c) => resources.byNoun.get(c)!).filter(Boolean)) {
    tabs.push({
      id: `c:${child.noun}`, label: child.pluralLabel,
      content: <ResourceListPage instance={instance} model={model} resources={resources} t={child} embedded parentValues={{ [child.parentParams[0]]: id }} />,
    });
  }
  if (resources.tags && arn) tabs.push({ id: 'tags', label: 'Tags', content: <TagsPanel instance={instance} model={model} resources={resources} arn={arn} /> });
  if (d) tabs.push({ id: 'json', label: 'JSON', content: <JsonCode value={d} /> });

  return (
    <SpaceBetween size="l">
      {confirmNode}
      <ServiceHeader
        model={model}
        trail={[{ text: t.pluralLabel, href: listHref(model, t, parents) }, { text: name, href: '#' }]}
        title={name}
        description={t.getOp ? undefined : `From ${t.listOp}; this service has no describe operation for ${lowerLabel(t.plural)}.`}
        actions={
          <>
            {t.actions.length > 0 && (
              <ButtonDropdown items={t.actions.map((a) => ({ id: a, text: humanize(a), disabled: readOnly && !isReadOnlyOperation(a), disabledReason: READ_ONLY_HINT }))} onItemClick={(e) => setAction(e.detail.id)}>Actions</ButtonDropdown>
            )}
            {t.deleteOp && <Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={remove}>Delete</Button>}
            {t.updateOp && <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => navigate(`${base(model)}/resources/${t.noun}/edit${qs({ ...parents, id })}`)}>Edit</Button>}
          </>
        }
        hideServiceButtons
      />
      {data.error ? <ErrorAlert error={data.error} onRetry={data.reload} /> : !d ? <Box textAlign="center" padding="xxl"><Spinner size="large" /></Box> : (
        <>
          <Container header={<Header variant="h2" actions={<Button iconName="refresh" ariaLabel="Refresh" onClick={data.reload} />}>Details</Header>}>
            <DetailsKV data={d} />
          </Container>
          {tabs.length > 0 && <Tabs tabs={tabs} variant="container" />}
        </>
      )}
      {action && <ActionModal instance={instance} model={model} t={t} op={action} id={id} parents={parents} onClose={(changed) => { setAction(undefined); if (changed) data.reload(); }} />}
    </SpaceBetween>
  );
}

/** Create and edit pages: a full-page form generated from the operation's input. */
export function ResourceFormPage({ instance, model, t, mode }: { instance: InstanceInfo; model: ServiceModel; resources: ServiceResources; t: ResourceType; mode: 'create' | 'edit' }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const id = params.get('id') ?? '';
  const parents = Object.fromEntries(t.parentParams.map((p) => [p, params.get(p) ?? '']));
  const op = mode === 'create' ? t.createOp! : t.updateOp!;
  const opModel = model.operations[op];
  const { read, write, readOnly } = useService(instance, model.id);
  const fixed: Record<string, string> = { ...parents, ...(mode === 'edit' && t.idMember ? { [t.idMember]: id } : {}) };
  const inputMembers = Object.keys(resolveShape(model, opModel.input).members ?? {});
  const [value, setValue] = useState<FormValue>({});
  const [errors, setErrors] = useState<FormErrors>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [tab, setTab] = useState<'form' | 'json'>('form');
  const [json, setJson] = useState('{}');

  // Edit: prefill matching members from the current resource.
  const current = useAsync(async () => {
    if (mode !== 'edit' || !t.getOp || !t.idMember) return undefined;
    const out = unwrapOutput(model, t.getOp, await read(t.getOp, { ...parents, [t.idMember]: id }));
    const pre: FormValue = {};
    const inputShape = resolveShape(model, opModel.input);
    for (const m of inputMembers) {
      if (m in fixed) continue;
      if (out[m] !== undefined) { pre[m] = out[m]; continue; }
      // Nested input such as DatabaseInput: copy the current values of its members.
      const sub = resolveShape(model, inputShape.members?.[m]?.target);
      if (sub.type === 'structure') {
        const picked = Object.fromEntries(Object.keys(sub.members ?? {}).filter((k) => out[k] !== undefined).map((k) => [k, out[k]]));
        if (Object.keys(picked).length) pre[m] = picked;
      }
    }
    setValue(pre);
    return out;
  }, [mode, id]);

  const submit = async () => {
    let input: FormValue;
    if (tab === 'json') {
      const parsed = parseJsonObject(json);
      if (parsed.error) { setError(new Error(parsed.error)); return; }
      input = { ...parsed.value, ...fixed };
    } else {
      input = { ...toApiInput(model, opModel.input, value), ...fixed };
    }
    const errs = validate(model, opModel.input, input);
    setErrors(errs);
    if (Object.keys(errs).length) { setError(new Error(`Fill in the required fields: ${Object.keys(errs).map(humanize).join(', ')}`)); return; }
    setBusy(true); setError(undefined);
    try {
      const out = await write(op, input, mode === 'create' ? `Created ${lowerLabel(t.noun)}` : `Saved ${lowerLabel(t.noun)}`);
      const newId = mode === 'edit' ? id : idFromInput(t, input) ?? itemId(t, unwrapOutput(model, op, out));
      if (newId && (t.getOp || t.actions.length || t.deleteOp)) navigate(detailHref(model, t, newId, parents));
      else navigate(listHref(model, t, parents));
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  const title = mode === 'create' ? `Create ${lowerLabel(t.noun)}` : `Edit ${id}`;
  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Form
        header={
          <ServiceHeader model={model} hideServiceButtons
            trail={[{ text: t.pluralLabel, href: listHref(model, t, parents) }, ...(mode === 'edit' ? [{ text: id, href: detailHref(model, t, id, parents) }] : []), { text: mode === 'create' ? 'Create' : 'Edit', href: '#' }]}
            title={title}
            description={opModel.doc}
            actions={
              <SegmentedControl selectedId={tab} label="Input mode" options={[{ id: 'form', text: 'Form' }, { id: 'json', text: 'JSON' }]}
                onChange={(e) => {
                  const next = e.detail.selectedId as 'form' | 'json';
                  if (next === 'json') setJson(JSON.stringify(toApiInput(model, opModel.input, value), null, 2));
                  else { const p = parseJsonObject(json); if (p.value) setValue(p.value); }
                  setTab(next);
                }} />
            }
          />
        }
        errorText={error !== undefined ? <ErrorText error={error} /> : undefined}
        actions={
          <SpaceBetween direction="horizontal" size="xs">
            <Button formAction="none" variant="link" onClick={() => navigate(-1)}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={readOnly} disabledReason={READ_ONLY_HINT}>{mode === 'create' ? `Create ${lowerLabel(t.noun)}` : 'Save changes'}</Button>
          </SpaceBetween>
        }
      >
        <SpaceBetween size="l">
          {Object.keys(fixed).length > 0 && (
            <Container><KeyValuePairs columns={3} items={Object.entries(fixed).map(([k, v]) => ({ label: humanize(k), value: <span className="es-mono">{v}</span> }))} /></Container>
          )}
          {current.loading ? <Box textAlign="center"><Spinner /></Box> : (
            <Container header={<Header variant="h2" description={`Fields from the ${op} API.`}>{humanize(t.noun)} settings</Header>}>
              {tab === 'form'
                ? <ShapeForm model={model} target={opModel.input} value={value} onChange={setValue} errors={errors} hidden={Object.keys(fixed)} />
                : <JsonEditor value={json} onChange={setJson} height={360} ariaLabel={`${op} input`} />}
            </Container>
          )}
        </SpaceBetween>
      </Form>
    </form>
  );
}

/** The new resource's identifier from create input: top level, or one level down (DatabaseInput.Name). */
function idFromInput(t: ResourceType, input: FormValue): string | undefined {
  if (!t.idMember) return undefined;
  const top = input[t.idMember];
  if (typeof top === 'string') return top;
  for (const v of Object.values(input)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const nested = (v as FormValue)[t.idMember];
      if (typeof nested === 'string') return nested;
    }
  }
  return undefined;
}

function ErrorText({ error }: { error: unknown }) {
  return <>{error instanceof Error ? error.message : String(error)}</>;
}

/** Required members of the create operation, used for "what you need" hints. */
export function createHint(model: ServiceModel, t: ResourceType): string | undefined {
  if (!t.createOp) return undefined;
  const req = requiredMembers(model, model.operations[t.createOp]).filter((m) => !t.parentParams.includes(m));
  return req.length ? `Needs ${req.map(lowerLabel).join(', ')}` : undefined;
}
