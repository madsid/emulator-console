import { useState, type ReactNode } from 'react';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import Modal from '@cloudscape-design/components/modal';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator, { type StatusIndicatorProps } from '@cloudscape-design/components/status-indicator';
import Alert from '@cloudscape-design/components/alert';
import Link from '@cloudscape-design/components/link';
import Input from '@cloudscape-design/components/input';
import FormField from '@cloudscape-design/components/form-field';
import CodeView from '@cloudscape-design/code-view/code-view';
import jsonHighlight from '@cloudscape-design/code-view/highlight/json';
import xmlHighlight from '@cloudscape-design/code-view/highlight/xml';
import shHighlight from '@cloudscape-design/code-view/highlight/sh';
import pythonHighlight from '@cloudscape-design/code-view/highlight/python';
import jsHighlight from '@cloudscape-design/code-view/highlight/javascript';
import markdownHighlight from '@cloudscape-design/code-view/highlight/markdown';
import { useNavigate } from 'react-router-dom';
import type { InstanceInfo } from '../../../src/shared/types';
import { statusType } from '../lib/format';
import { useApp } from '../lib/app-context';

const HIGHLIGHT = { json: jsonHighlight, xml: xmlHighlight, sh: shHighlight, python: pythonHighlight, javascript: jsHighlight, markdown: markdownHighlight } as const;

export type CodeLanguage = keyof typeof HIGHLIGHT | 'text';

const MAX_HIGHLIGHT = 60_000;

/** Read-only code block with copy button. Skips syntax highlighting for very large content. */
export function Code({ content, language = 'text', lineNumbers = false, copy = true, label }: { content: string; language?: CodeLanguage; lineNumbers?: boolean; copy?: boolean; label?: string }) {
  const highlight = language !== 'text' && content.length < MAX_HIGHLIGHT ? HIGHLIGHT[language] : undefined;
  return (
    <div className="es-code" aria-label={label}>
      <CodeView
        content={content || ' '}
        highlight={highlight}
        lineNumbers={lineNumbers}
        wrapLines
        actions={copy ? <CopyToClipboard variant="icon" textToCopy={content} copySuccessText="Copied" copyErrorText="Copy failed" /> : undefined}
      />
    </div>
  );
}

export function JsonCode({ value, label }: { value: unknown; label?: string }) {
  return <Code content={JSON.stringify(value, null, 2) ?? 'null'} language="json" label={label} />;
}

export function HttpStatus({ status, errorCode }: { status: number; errorCode?: string | null }) {
  const type = statusType(status);
  const text = status === 0 ? errorCode ?? 'No response' : errorCode ? `${status} ${errorCode}` : String(status);
  return <StatusIndicator type={type === 'stopped' ? 'stopped' : type}>{text}</StatusIndicator>;
}

const INSTANCE_STATUS: Record<InstanceInfo['status'], [StatusIndicatorProps.Type, string]> = {
  running: ['success', 'Running'],
  starting: ['pending', 'Starting'],
  unreachable: ['error', 'Unreachable'],
  stopped: ['stopped', 'Stopped'],
};

export function InstanceStatus({ status }: { status: InstanceInfo['status'] }) {
  const [type, label] = INSTANCE_STATUS[status];
  return <StatusIndicator type={type}>{label}</StatusIndicator>;
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <Box textAlign="center" color="inherit" padding={{ vertical: 'l' }}>
      <SpaceBetween size="xs">
        <Box variant="strong" color="inherit">{title}</Box>
        {children && <Box variant="p" color="text-body-secondary">{children}</Box>}
        {action}
      </SpaceBetween>
    </Box>
  );
}

export function ErrorAlert({ error, onRetry, header = 'Something went wrong' }: { error: unknown; onRetry?: () => void; header?: string }) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <Alert type="error" header={header} action={onRetry ? <Button onClick={onRetry}>Retry</Button> : undefined}>
      {message}
    </Alert>
  );
}

export interface ConfirmOptions {
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  /** Require the user to type this text before confirming (for destructive actions). */
  typeToConfirm?: string;
  onConfirm(): Promise<void> | void;
}

/** Confirmation modal for destructive actions. */
export function useConfirm(): [ReactNode, (o: ConfirmOptions) => void] {
  const [opts, setOpts] = useState<ConfirmOptions>();
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const close = () => { setOpts(undefined); setTyped(''); setError(undefined); };
  const node = opts ? (
    <Modal
      visible
      onDismiss={close}
      header={opts.title}
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={close}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={opts.typeToConfirm !== undefined && typed !== opts.typeToConfirm}
              onClick={async () => {
                setBusy(true);
                try { await opts.onConfirm(); close(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
              }}
            >
              {opts.confirmLabel ?? 'Delete'}
            </Button>
          </SpaceBetween>
        </Box>
      }
    >
      <SpaceBetween size="m">
        <div>{opts.body}</div>
        {opts.typeToConfirm !== undefined && (
          <ConfirmInput expected={opts.typeToConfirm} value={typed} onChange={setTyped} />
        )}
        {error && <Alert type="error">{error}</Alert>}
      </SpaceBetween>
    </Modal>
  ) : null;
  return [node, setOpts];
}


function ConfirmInput({ expected, value, onChange }: { expected: string; value: string; onChange(v: string): void }) {
  return (
    <FormField label={<span>To confirm, type <b>{expected}</b></span>}>
      <Input value={value} onChange={(e) => onChange(e.detail.value)} placeholder={expected} ariaRequired autoFocus />
    </FormField>
  );
}

/** Shown on pages that need an emulator when none is selected or it isn't running. */
export function RequireInstance({ children }: { children: (instance: InstanceInfo) => ReactNode }) {
  const { instance, instances, connected } = useApp();
  const navigate = useNavigate();
  if (!connected && instances.length === 0) {
    return <Box padding="l"><StatusIndicator type="loading">Connecting to Emulator Console…</StatusIndicator></Box>;
  }
  if (!instance) {
    return (
      <EmptyState
        title="No emulator found"
        action={<Button onClick={() => navigate('/instances')}>Set up an emulator</Button>}
      >
        Start one with <code>aws-emulator</code> and it appears here automatically, or add an endpoint manually.
      </EmptyState>
    );
  }
  if (instance.status !== 'running') {
    return (
      <Alert type={instance.status === 'stopped' ? 'info' : 'warning'} header={`${instance.label} is ${instance.status}`}>
        {instance.status === 'stopped'
          ? 'This emulator has shut down; its resources were in memory and are gone. Its recorded calls are still in the request log. Start it again or pick another instance from the selector at the top.'
          : `Emulator Console can't reach ${instance.endpoint}. It retries every few seconds.`}
      </Alert>
    );
  }
  return <>{children(instance)}</>;
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} external target="_blank" rel="noopener noreferrer">{children}</Link>;
}

export function InternalLink({ to, children }: { to: string; children: ReactNode }) {
  const navigate = useNavigate();
  return (
    <Link href={to} onFollow={(e) => { e.preventDefault(); navigate(to); }}>{children}</Link>
  );
}
