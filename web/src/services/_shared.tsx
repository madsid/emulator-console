import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Form from '@cloudscape-design/components/form';
import Header from '@cloudscape-design/components/header';
import Modal from '@cloudscape-design/components/modal';
import Pagination from '@cloudscape-design/components/pagination';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import TextFilter from '@cloudscape-design/components/text-filter';
import Textarea from '@cloudscape-design/components/textarea';
import FormField from '@cloudscape-design/components/form-field';
import { EmptyState, ErrorAlert } from '../components/common';

export const READ_ONLY_HINT = 'Read-only mode is on. Turn it off in Settings to make changes.';

/** Searchable, paginated resource table with refresh, loading and error states. */
export function ResourceTable<T>({
  title, description, items, loading, error, onRefresh, columns, trackBy, actions, selectionType, selectedItems, onSelectionChange,
  emptyTitle, emptyBody, emptyAction, filterPlaceholder, pageSize = 25, variant = 'full-page', onRowClick, getText,
}: {
  title: string;
  description?: ReactNode;
  items: T[] | undefined;
  loading: boolean;
  error?: Error;
  onRefresh(): void;
  columns: TableProps.ColumnDefinition<T>[];
  trackBy: TableProps.TrackBy<T>;
  actions?: ReactNode;
  selectionType?: 'single' | 'multi';
  selectedItems?: T[];
  onSelectionChange?(items: T[]): void;
  emptyTitle: string;
  emptyBody?: ReactNode;
  emptyAction?: ReactNode;
  filterPlaceholder: string;
  pageSize?: number;
  variant?: TableProps.Variant;
  onRowClick?(item: T): void;
  /** Text used for filtering; defaults to JSON of the item. */
  getText?(item: T): string;
}) {
  const all = items ?? [];
  const clearFilter = useRef<() => void>(() => undefined);
  const { items: page, collectionProps, filterProps, paginationProps, filteredItemsCount, actions: collection } = useCollection(all, {
    filtering: {
      empty: error ? <ErrorAlert error={error} onRetry={onRefresh} /> : <EmptyState title={emptyTitle} action={emptyAction}>{emptyBody}</EmptyState>,
      noMatch: <EmptyState title="No matches" action={<Button onClick={() => clearFilter.current()}>Clear filter</Button>}>Nothing matches this filter.</EmptyState>,
      filteringFunction: (item, text) => (getText ? getText(item) : JSON.stringify(item)).toLowerCase().includes(text.toLowerCase()),
    },
    pagination: { pageSize },
    sorting: {},
  });
  useEffect(() => { clearFilter.current = () => collection.setFiltering(''); });
  const counter = selectedItems?.length ? `(${selectedItems.length}/${all.length})` : `(${all.length})`;
  return (
    <Table
      {...collectionProps}
      variant={variant}
      stickyHeader={variant === 'full-page'}
      resizableColumns
      loading={loading && !items}
      loadingText="Loading"
      items={page}
      trackBy={trackBy}
      columnDefinitions={columns}
      selectionType={selectionType}
      selectedItems={selectedItems}
      onSelectionChange={onSelectionChange ? (e) => onSelectionChange(e.detail.selectedItems) : undefined}
      onRowClick={onRowClick ? (e) => onRowClick(e.detail.item) : undefined}
      ariaLabels={selectionType ? { itemSelectionLabel: (_d, item) => `Select ${String(typeof trackBy === 'function' ? trackBy(item) : (item as Record<string, unknown>)[trackBy as string])}`, allItemsSelectionLabel: () => 'Select all', selectionGroupLabel: title } : undefined}
      header={
        <Header
          variant={variant === 'full-page' ? 'awsui-h1-sticky' : 'h2'}
          counter={items ? counter : undefined}
          description={description}
          actions={<SpaceBetween direction="horizontal" size="xs"><Button iconName="refresh" ariaLabel={`Refresh ${title.toLowerCase()}`} loading={loading && Boolean(items)} onClick={onRefresh} />{actions}</SpaceBetween>}
        >
          {title}
        </Header>
      }
      filter={<TextFilter {...filterProps} filteringPlaceholder={filterPlaceholder} filteringAriaLabel={filterPlaceholder} countText={filterProps.filteringText ? `${filteredItemsCount ?? 0} matches` : undefined} />}
      pagination={<Pagination {...paginationProps} />}
      empty={collectionProps.empty}
    />
  );
}

/** Modal form with a submit button that shows server errors inline. */
export function FormModal({ title, submitLabel, onSubmit, onClose, children, disabled, size = 'medium', description }: {
  title: string;
  submitLabel: string;
  /** Throw to show an error; resolve to close. */
  onSubmit(): Promise<void>;
  onClose(): void;
  children: ReactNode;
  disabled?: boolean;
  size?: 'small' | 'medium' | 'large';
  description?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal visible size={size} onDismiss={onClose} header={title}
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={onClose}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={disabled} onClick={() => void submit()}>{submitLabel}</Button>
          </SpaceBetween>
        </Box>
      }
    >
      {/* Enter in a field submits. Buttons inside the form (Cloudscape defaults them to type=submit) must not. */}
      <form onSubmit={(e) => { e.preventDefault(); if (!disabled && !(e.nativeEvent as SubmitEvent).submitter) void submit(); }}>
        <Form errorText={error}>
          <SpaceBetween size="m">
            {description && <Box color="text-body-secondary">{description}</Box>}
            {children}
          </SpaceBetween>
        </Form>
      </form>
    </Modal>
  );
}

/** Parses JSON text; returns the value or an error message. */
export function parseJson(text: string): { value?: unknown; error?: string } {
  if (!text.trim()) return { error: 'Enter a JSON value.' };
  try {
    return { value: JSON.parse(text) };
  } catch (e) {
    return { error: `Not valid JSON: ${(e as Error).message}` };
  }
}

/** Monospace JSON text area with live validation. */
export function JsonField({ label, value, onChange, description, rows = 10, objectOnly = true }: {
  label: string;
  value: string;
  onChange(v: string): void;
  description?: ReactNode;
  rows?: number;
  objectOnly?: boolean;
}) {
  const parsed = parseJson(value);
  const error = value.trim() === '' ? undefined
    : parsed.error ?? (objectOnly && (typeof parsed.value !== 'object' || parsed.value === null || Array.isArray(parsed.value)) ? 'Enter a JSON object, like {"key": "value"}.' : undefined);
  return (
    <FormField label={label} description={description} errorText={error} stretch>
      <div className="es-json-editor">
        <Textarea value={value} onChange={(e) => onChange(e.detail.value)} rows={rows} spellcheck={false} ariaLabel={label} />
      </div>
    </FormField>
  );
}

export function jsonIsObject(text: string): boolean {
  const p = parseJson(text);
  return !p.error && typeof p.value === 'object' && p.value !== null && !Array.isArray(p.value);
}

/** A sensitive value that stays hidden until the user reveals it. */
export function SecretValue({ load, label = 'value' }: { load(): Promise<string>; label?: string }) {
  const [value, setValue] = useState<string>();
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  if (error) return <ErrorAlert error={error} onRetry={() => { setError(undefined); }} />;
  if (value === undefined) {
    return (
      <SpaceBetween direction="horizontal" size="xs" alignItems="center">
        <Box color="text-body-secondary">••••••••</Box>
        <Button iconName="unlocked" loading={busy} onClick={async () => {
          setBusy(true);
          try { setValue(await load()); } catch (e) { setError(e as Error); } finally { setBusy(false); }
        }}>Reveal {label}</Button>
      </SpaceBetween>
    );
  }
  let pretty = value;
  try { pretty = JSON.stringify(JSON.parse(value), null, 2); } catch { /* not JSON */ }
  return (
    <SpaceBetween size="xs">
      <PreBlock text={pretty} />
      <Button iconName="lock-private" onClick={() => setValue(undefined)}>Hide {label}</Button>
    </SpaceBetween>
  );
}

function PreBlock({ text }: { text: string }) {
  return <pre className="es-mono" style={{ margin: 0, whiteSpace: 'pre-wrap', maxHeight: '40vh', overflow: 'auto' }}>{text}</pre>;
}

export function ReadOnlyAlert({ readOnly }: { readOnly: boolean }) {
  if (!readOnly) return null;
  return <Alert type="info">{READ_ONLY_HINT}</Alert>;
}

/** Reads a browser File as base64 (for blob members). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve(s.slice(s.indexOf(',') + 1));
    };
    r.onerror = () => reject(r.error ?? new Error('Could not read the file'));
    r.readAsDataURL(file);
  });
}

/** Decodes base64 to UTF-8 text (for LogResult and similar string fields). */
export function base64ToText(b64: string): string {
  try {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return b64;
  }
}

export function lastSegment(arn: string): string {
  return arn.split(/[:/]/).pop() ?? arn;
}

/** IAM returns policy documents URL-encoded. */
export function decodePolicy(doc: string | undefined): string {
  if (!doc) return '';
  let text = doc;
  try { text = decodeURIComponent(doc); } catch { /* already decoded */ }
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

export const NAME_PATTERN_HELP = 'Letters, numbers, and - _ . only.';
