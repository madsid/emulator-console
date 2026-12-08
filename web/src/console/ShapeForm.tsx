// A form generated from an API input shape: the console-style alternative to typing JSON.
import { useState, type ReactNode } from 'react';
import AttributeEditor from '@cloudscape-design/components/attribute-editor';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import FileUpload from '@cloudscape-design/components/file-upload';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Textarea from '@cloudscape-design/components/textarea';
import Toggle from '@cloudscape-design/components/toggle';
import type { ServiceModel, Shape, ShapeMemberRef } from '../../../src/shared/types';
import { enumValuesOf, isRequired, resolveShape } from '../lib/shapes';
import { humanize } from './naming';

export type FormValue = Record<string, unknown>;
export type FormErrors = Record<string, string>;

const NUMERIC = new Set(['integer', 'long', 'float', 'double', 'short', 'byte', 'bigInteger', 'bigDecimal', 'intEnum']);
const LONG_TEXT = /(Policy|Document|Template|TemplateBody|Definition|Body|Code|Script|Content|Message|Expression|Json|Pattern|Query|Detail|Description|UserData|Input|Payload|Configuration|Schema)$/i;
/** Plumbing members the console fills or that rarely matter; shown under "Advanced" only. */
const PLUMBING = /^(ClientToken|ClientRequestToken|IdempotencyToken|DryRun|ExpectedBucketOwner|RequestPayer|ContentMD5|ChecksumAlgorithm|Checksum[A-Z0-9]+|ExpectedSourceBucketOwner|NextToken|Marker|MaxResults|MaxItems|Limit)$/;

function memberDoc(m: ShapeMemberRef): string | undefined {
  if (!m.doc) return undefined;
  return m.doc.length > 220 ? `${m.doc.slice(0, 219)}…` : m.doc;
}

function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v as object).length === 0;
  return false;
}

/** Drops empty strings, empty lists/objects and unset optional values before calling the API. */
export function prune(v: unknown): unknown {
  if (Array.isArray(v)) {
    const out = v.map(prune).filter((x) => !isEmpty(x));
    return out;
  }
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const p = prune(x);
      if (!isEmpty(p)) out[k] = p;
    }
    return out;
  }
  return v;
}

/** Required-member and type checks. Paths look like "Tags[0].Key". */
export function validate(model: ServiceModel, target: string | undefined, value: unknown, path = '', errors: FormErrors = {}, depth = 0): FormErrors {
  const s = resolveShape(model, target);
  if (depth > 6) return errors;
  if (s.type === 'structure' && value && typeof value === 'object') {
    for (const [name, m] of Object.entries(s.members ?? {})) {
      const p = path ? `${path}.${name}` : name;
      const v = (value as Record<string, unknown>)[name];
      if (isRequired(m) && isEmpty(v) && m.traits?.idempotencyToken === undefined) errors[p] = 'Required';
      else if (!isEmpty(v)) validate(model, m.target, v, p, errors, depth + 1);
    }
  } else if ((s.type === 'list' || s.type === 'set') && Array.isArray(value)) {
    value.forEach((v, i) => validate(model, s.member!.target, v, `${path}[${i}]`, errors, depth + 1));
  } else if (NUMERIC.has(s.type) && value !== undefined && typeof value !== 'number') {
    errors[path] = 'Enter a number';
  } else if (s.type === 'timestamp' && typeof value === 'string' && value && Number.isNaN(Date.parse(value)) && !/^\d+$/.test(value)) {
    errors[path] = 'Use ISO 8601, for example 2026-01-31T12:00:00Z';
  } else if (s.type === 'document' && typeof value === 'string') {
    try { JSON.parse(value); } catch { errors[path] = 'Enter valid JSON'; }
  }
  return errors;
}

interface FieldProps {
  model: ServiceModel;
  target: string;
  name: string;
  member?: ShapeMemberRef;
  value: unknown;
  onChange(v: unknown): void;
  path: string;
  errors: FormErrors;
  depth: number;
  optional?: boolean;
  disabled?: boolean;
}

function label(name: string, optional?: boolean): ReactNode {
  return optional ? <>{humanize(name)} <i>- optional</i></> : humanize(name);
}

function ScalarField({ model, target, name, member, value, onChange, path, errors, optional, disabled }: FieldProps) {
  const s = resolveShape(model, target);
  const enums = enumValuesOf(s);
  const common = { label: label(name, optional), description: member ? memberDoc(member) : undefined, errorText: errors[path], stretch: false };
  if (enums) {
    const options = [...(optional ? [{ value: '', label: 'Not set' }] : []), ...enums.map((e) => ({ value: e, label: e }))];
    const selected = options.find((o) => o.value === String(value ?? '')) ?? (optional ? options[0] : null);
    return (
      <FormField {...common}>
        <Select
          selectedOption={selected}
          placeholder="Choose a value"
          options={options}
          filteringType={enums.length > 8 ? 'auto' : 'none'}
          disabled={disabled}
          onChange={(e) => {
            const v = e.detail.selectedOption.value ?? '';
            onChange(v === '' ? undefined : s.type === 'intEnum' ? Number(v) : v);
          }}
        />
      </FormField>
    );
  }
  if (s.type === 'boolean') {
    if (optional) {
      const options = [{ value: '', label: 'Not set (service default)' }, { value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }];
      return (
        <FormField {...common}>
          <Select selectedOption={options.find((o) => o.value === (value === undefined ? '' : String(value)))!} options={options} disabled={disabled}
            onChange={(e) => onChange(e.detail.selectedOption.value === '' ? undefined : e.detail.selectedOption.value === 'true')} />
        </FormField>
      );
    }
    return <FormField {...common}><Toggle checked={Boolean(value)} disabled={disabled} onChange={(e) => onChange(e.detail.checked)}>{value ? 'Yes' : 'No'}</Toggle></FormField>;
  }
  if (NUMERIC.has(s.type)) {
    return (
      <FormField {...common}>
        <Input type="number" inputMode="decimal" disabled={disabled} value={value === undefined ? '' : String(value)}
          onChange={(e) => onChange(e.detail.value === '' ? undefined : Number(e.detail.value))} />
      </FormField>
    );
  }
  if (s.type === 'timestamp') {
    return (
      <FormField {...common} constraintText="ISO 8601, for example 2026-01-31T12:00:00Z">
        <Input value={String(value ?? '')} disabled={disabled} placeholder="YYYY-MM-DDThh:mm:ssZ" onChange={(e) => onChange(e.detail.value || undefined)} />
      </FormField>
    );
  }
  if (s.type === 'blob') return <BlobField {...common} value={value} onChange={onChange} disabled={disabled} />;
  if (s.type === 'document') {
    const text = typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value, null, 2);
    return <FormField {...common} constraintText="JSON"><Textarea rows={6} value={text} disabled={disabled} onChange={(e) => onChange(e.detail.value || undefined)} /></FormField>;
  }
  const sensitive = s.traits?.sensitive !== undefined || member?.traits?.sensitive !== undefined;
  if (LONG_TEXT.test(name) && !sensitive) {
    return <FormField {...common} stretch><Textarea rows={name.match(/Policy|Document|Template|Definition|Body|Code|Schema/i) ? 10 : 3} value={String(value ?? '')} disabled={disabled} onChange={(e) => onChange(e.detail.value)} /></FormField>;
  }
  return (
    <FormField {...common}>
      <Input type={sensitive ? 'password' : 'text'} value={String(value ?? '')} disabled={disabled} onChange={(e) => onChange(e.detail.value)} />
    </FormField>
  );
}

function BlobField({ value, onChange, disabled, ...common }: { label: ReactNode; description?: string; errorText?: string; value: unknown; onChange(v: unknown): void; disabled?: boolean }) {
  const [files, setFiles] = useState<File[]>([]);
  return (
    <FormField {...common} constraintText="Text, or upload a file" stretch>
      <SpaceBetween size="xs">
        <Textarea rows={3} value={typeof value === 'string' && !value.startsWith('base64:') ? value : ''} disabled={disabled || files.length > 0}
          placeholder={files.length ? `Using ${files[0].name}` : 'Text content'} onChange={(e) => onChange(e.detail.value)} />
        <FileUpload
          value={files}
          onChange={async (e) => {
            setFiles(e.detail.value);
            const f = e.detail.value[0];
            if (!f) { onChange(undefined); return; }
            const bytes = new Uint8Array(await f.arrayBuffer());
            let bin = '';
            for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            onChange(`base64:${btoa(bin)}`);
          }}
          i18nStrings={{ uploadButtonText: () => 'Choose file', dropzoneText: () => 'Drop file to upload', removeFileAriaLabel: () => 'Remove file', limitShowFewer: 'Show fewer', limitShowMore: 'Show more', errorIconAriaLabel: 'Error' }}
        />
      </SpaceBetween>
    </FormField>
  );
}

/** Key/value lists like Tags: [{Key, Value}] or maps of string to string. */
function isPairStruct(s: Shape, model: ServiceModel): [string, string] | undefined {
  if (s.type !== 'structure') return undefined;
  const names = Object.keys(s.members ?? {});
  if (names.length !== 2) return undefined;
  const scalar = names.every((n) => !['structure', 'list', 'set', 'map', 'union'].includes(resolveShape(model, s.members![n].target).type));
  if (!scalar) return undefined;
  const key = names.find((n) => /^(Key|Name|key|name|TagKey)$/.test(n));
  const val = names.find((n) => n !== key);
  return key && val ? [key, val] : undefined;
}

function PairsEditor({ title, description, errorText, keyLabel, valueLabel, items, onChange, disabled }: {
  title: ReactNode; description?: string; errorText?: string; keyLabel: string; valueLabel: string;
  items: Array<{ k: string; v: string }>; onChange(items: Array<{ k: string; v: string }>): void; disabled?: boolean;
}) {
  return (
    <FormField label={title} description={description} errorText={errorText} stretch>
      <AttributeEditor
        items={items}
        addButtonText="Add new item"
        removeButtonText="Remove"
        disableAddButton={disabled}
        empty="No items"
        onAddButtonClick={() => onChange([...items, { k: '', v: '' }])}
        onRemoveButtonClick={(e) => onChange(items.filter((_, i) => i !== e.detail.itemIndex))}
        definition={[
          { label: keyLabel, control: (it, i) => <Input value={it.k} disabled={disabled} onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, k: e.detail.value } : x)))} /> },
          { label: valueLabel, control: (it, i) => <Input value={it.v} disabled={disabled} onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, v: e.detail.value } : x)))} /> },
        ]}
      />
    </FormField>
  );
}

function ListField(p: FieldProps) {
  const { model, target, name, member, value, onChange, path, errors, depth, optional, disabled } = p;
  const s = resolveShape(model, target);
  const itemTarget = s.member!.target;
  const item = resolveShape(model, itemTarget);
  const items = Array.isArray(value) ? value : [];
  const pair = isPairStruct(item, model);
  if (pair) {
    const [k, v] = pair;
    return (
      <PairsEditor title={label(name, optional)} description={member ? memberDoc(member) : undefined} errorText={errors[path]} keyLabel={humanize(k)} valueLabel={humanize(v)} disabled={disabled}
        items={items.map((x) => ({ k: String((x as FormValue)?.[k] ?? ''), v: String((x as FormValue)?.[v] ?? '') }))}
        onChange={(next) => onChange(next.map((x) => ({ [k]: x.k, [v]: x.v })))} />
    );
  }
  const scalar = !['structure', 'union', 'list', 'set', 'map'].includes(item.type);
  if (scalar) {
    const enums = enumValuesOf(item);
    return (
      <FormField label={label(name, optional)} description={member ? memberDoc(member) : undefined} errorText={errors[path]} stretch>
        <AttributeEditor
          items={items.map((x) => ({ v: x }))}
          addButtonText="Add value"
          removeButtonText="Remove"
          disableAddButton={disabled}
          empty="No values"
          onAddButtonClick={() => onChange([...items, enums ? enums[0] : NUMERIC.has(item.type) ? 0 : ''])}
          onRemoveButtonClick={(e) => onChange(items.filter((_, i) => i !== e.detail.itemIndex))}
          definition={[{
            label: 'Value',
            errorText: (_it, i) => errors[`${path}[${i}]`],
            control: (it, i) => enums ? (
              <Select selectedOption={{ value: String(it.v), label: String(it.v) }} options={enums.map((e) => ({ value: e, label: e }))} disabled={disabled}
                onChange={(e) => onChange(items.map((x, j) => (j === i ? e.detail.selectedOption.value : x)))} />
            ) : (
              <Input value={String(it.v ?? '')} type={NUMERIC.has(item.type) ? 'number' : 'text'} disabled={disabled}
                onChange={(e) => onChange(items.map((x, j) => (j === i ? (NUMERIC.has(item.type) ? Number(e.detail.value) : e.detail.value) : x)))} />
            ),
          }]}
        />
      </FormField>
    );
  }
  if (depth > 3) return <JsonFallback {...p} />;
  return (
    <FormField label={label(name, optional)} description={member ? memberDoc(member) : undefined} errorText={errors[path]} stretch>
      <SpaceBetween size="s">
        {items.map((x, i) => (
          <Container key={i} header={<Header variant="h3" actions={<Button disabled={disabled} onClick={() => onChange(items.filter((_, j) => j !== i))}>Remove</Button>}>{humanize(name)} {i + 1}</Header>}>
            <Field model={model} target={itemTarget} name={`${name} ${i + 1}`} value={x} path={`${path}[${i}]`} errors={errors} depth={depth + 1} disabled={disabled}
              onChange={(v) => onChange(items.map((y, j) => (j === i ? v : y)))} bare />
          </Container>
        ))}
        <Button iconName="add-plus" disabled={disabled} onClick={() => onChange([...items, {}])}>Add {humanize(name).toLowerCase().replace(/s$/, '')}</Button>
      </SpaceBetween>
    </FormField>
  );
}

function MapField(p: FieldProps) {
  const { model, target, name, member, value, onChange, path, errors, optional, disabled } = p;
  const s = resolveShape(model, target);
  const valueShape = resolveShape(model, s.value!.target);
  if (['structure', 'union', 'list', 'set', 'map'].includes(valueShape.type)) return <JsonFallback {...p} />;
  const obj = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const items = Object.entries(obj).map(([k, v]) => ({ k, v: String(v ?? '') }));
  return (
    <PairsEditor title={label(name, optional)} description={member ? memberDoc(member) : undefined} errorText={errors[path]} keyLabel="Key" valueLabel="Value" disabled={disabled}
      items={items} onChange={(next) => onChange(Object.fromEntries(next.map((x) => [x.k, NUMERIC.has(valueShape.type) ? Number(x.v) : valueShape.type === 'boolean' ? x.v === 'true' : x.v])))} />
  );
}

function JsonFallback({ name, member, value, onChange, path, errors, optional, disabled }: FieldProps) {
  const [text, setText] = useState(() => (value === undefined ? '' : JSON.stringify(value, null, 2)));
  const [err, setErr] = useState<string>();
  return (
    <FormField label={label(name, optional)} description={member ? memberDoc(member) : undefined} constraintText="JSON" errorText={err ?? errors[path]} stretch>
      <Textarea rows={6} value={text} disabled={disabled} onChange={(e) => {
        setText(e.detail.value);
        if (!e.detail.value.trim()) { setErr(undefined); onChange(undefined); return; }
        try { onChange(JSON.parse(e.detail.value)); setErr(undefined); } catch { setErr('Enter valid JSON'); }
      }} />
    </FormField>
  );
}

function UnionField(p: FieldProps) {
  const { model, target, name, member, value, onChange, path, errors, depth, optional, disabled } = p;
  const s = resolveShape(model, target);
  const choices = Object.keys(s.members ?? {});
  const current = value && typeof value === 'object' ? Object.keys(value as object)[0] : undefined;
  return (
    <SpaceBetween size="s">
      <FormField label={label(name, optional)} description={member ? memberDoc(member) : undefined} errorText={errors[path]}>
        <Select selectedOption={current ? { value: current, label: humanize(current) } : null} placeholder="Choose a type" disabled={disabled}
          options={choices.map((c) => ({ value: c, label: humanize(c) }))} onChange={(e) => onChange({ [e.detail.selectedOption.value!]: undefined })} />
      </FormField>
      {current && (
        <Field model={model} target={s.members![current].target} member={s.members![current]} name={current} path={`${path}.${current}`} errors={errors} depth={depth + 1} disabled={disabled}
          value={(value as FormValue)[current]} onChange={(v) => onChange({ [current]: v })} />
      )}
    </SpaceBetween>
  );
}

function Field(p: FieldProps & { bare?: boolean }) {
  const s = resolveShape(p.model, p.target);
  if (s.type === 'structure') {
    if (p.depth > 4) return <JsonFallback {...p} />;
    const fields = <StructureFields {...p} value={(p.value as FormValue) ?? {}} />;
    if (p.bare) return fields;
    const filled = !isEmpty(prune(p.value));
    return (
      <ExpandableSection headerText={humanize(p.name)} headerDescription={p.member ? memberDoc(p.member) : undefined} defaultExpanded={!p.optional || filled} variant="default">
        <Box padding={{ left: 'l' }}>{fields}</Box>
      </ExpandableSection>
    );
  }
  if (s.type === 'union') return <UnionField {...p} />;
  if (s.type === 'list' || s.type === 'set') return <ListField {...p} />;
  if (s.type === 'map') return <MapField {...p} />;
  return <ScalarField {...p} />;
}

function StructureFields({ model, target, value, onChange, path, errors, depth, disabled, hidden = [], locked = [] }: FieldProps & { hidden?: string[]; locked?: string[] }) {
  const s = resolveShape(model, target);
  const obj = (value as FormValue) ?? {};
  const entries = Object.entries(s.members ?? {}).filter(([n, m]) => !hidden.includes(n) && m.traits?.idempotencyToken === undefined);
  const set = (n: string, v: unknown) => onChange({ ...obj, [n]: v });
  const render = ([n, m]: [string, ShapeMemberRef], optional: boolean) => (
    <Field key={n} model={model} target={m.target} member={m} name={n} value={obj[n]} onChange={(v) => set(n, v)} optional={optional}
      path={path ? `${path}.${n}` : n} errors={errors} depth={depth + 1} disabled={disabled || locked.includes(n)} />
  );
  const required = entries.filter(([, m]) => isRequired(m));
  const optional = entries.filter(([n, m]) => !isRequired(m) && !PLUMBING.test(n));
  const plumbing = entries.filter(([n, m]) => !isRequired(m) && PLUMBING.test(n));
  if (depth > 0) {
    return <SpaceBetween size="m">{required.map((e) => render(e, false))}{optional.map((e) => render(e, true))}</SpaceBetween>;
  }
  return (
    <SpaceBetween size="l">
      {required.length > 0 && <SpaceBetween size="m">{required.map((e) => render(e, false))}</SpaceBetween>}
      {optional.length > 0 && (
        required.length === 0 || optional.length <= 3
          ? <SpaceBetween size="m">{optional.map((e) => render(e, true))}</SpaceBetween>
          : (
            <ExpandableSection headerText="Additional settings" headerCounter={`(${optional.length})`} variant="footer"
              defaultExpanded={optional.some(([n]) => !isEmpty(prune(obj[n])))}>
              <SpaceBetween size="m">{optional.map((e) => render(e, true))}</SpaceBetween>
            </ExpandableSection>
          )
      )}
      {plumbing.length > 0 && (
        <ExpandableSection headerText="Advanced" variant="footer">
          <SpaceBetween size="m">{plumbing.map((e) => render(e, true))}</SpaceBetween>
        </ExpandableSection>
      )}
      {entries.length === 0 && <Box color="text-body-secondary">This operation takes no input.</Box>}
    </SpaceBetween>
  );
}

/**
 * Form for an operation input shape. `hidden` members are omitted (filled by the page, e.g. the
 * resource identifier); `locked` members are shown but not editable.
 */
export function ShapeForm({ model, target, value, onChange, errors = {}, hidden, locked, disabled }: {
  model: ServiceModel; target?: string; value: FormValue; onChange(v: FormValue): void; errors?: FormErrors;
  hidden?: string[]; locked?: string[]; disabled?: boolean;
}) {
  if (!target) return <Box color="text-body-secondary">This operation takes no input.</Box>;
  return (
    <StructureFields model={model} target={target} name="" value={value} onChange={(v) => onChange(v as FormValue)}
      path="" errors={errors} depth={0} hidden={hidden} locked={locked} disabled={disabled} />
  );
}

/** Converts form values to API input: prunes empties and parses JSON document strings. */
export function toApiInput(model: ServiceModel, target: string | undefined, value: FormValue): FormValue {
  const walk = (t: string | undefined, v: unknown, depth: number): unknown => {
    const s = resolveShape(model, t);
    if (depth > 8) return v;
    if (s.type === 'document' && typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } }
    if (s.type === 'structure' && v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as FormValue).map(([k, x]) => [k, walk(s.members?.[k]?.target, x, depth + 1)]));
    }
    if ((s.type === 'list' || s.type === 'set') && Array.isArray(v)) return v.map((x) => walk(s.member?.target, x, depth + 1));
    return v;
  };
  return (prune(walk(target, value, 0)) ?? {}) as FormValue;
}
