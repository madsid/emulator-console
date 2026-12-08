import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Spinner from '@cloudscape-design/components/spinner';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Tabs from '@cloudscape-design/components/tabs';
import Table from '@cloudscape-design/components/table';
import Alert from '@cloudscape-design/components/alert';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import type { CallDetail as Detail, OperationModel } from '../../../src/shared/types';
import { cliSnippet } from '../../../src/shared/ops';
import { EMULATOR_REPO_URL } from '../../../src/shared/constants';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { formatBytes, formatDateTime, formatMs, prettyBody } from '../lib/format';
import { Code, ErrorAlert, ExternalLink, HttpStatus } from '../components/common';

function Headers({ headers }: { headers: Record<string, string> }) {
  const items = Object.entries(headers).sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => ({ name, value }));
  return (
    <Table
      variant="embedded"
      wrapLines
      items={items}
      trackBy="name"
      empty="No headers"
      columnDefinitions={[
        { id: 'n', header: 'Header', cell: (h) => <span className="es-mono">{h.name}</span>, width: 240 },
        { id: 'v', header: 'Value', cell: (h) => <span className="es-mono">{h.value}</span> },
      ]}
    />
  );
}

function Body({ body, encoding, contentType, truncated, total }: { body: string | null; encoding: string; contentType?: string; truncated: boolean; total: number }) {
  if (!body) return <Box color="text-body-secondary">No body</Box>;
  if (encoding === 'base64') return <Box color="text-body-secondary">Binary body ({formatBytes(total)}), not shown.</Box>;
  const p = prettyBody(body, contentType);
  return (
    <SpaceBetween size="xs">
      {truncated && <Alert type="info">Showing the first {formatBytes(body.length)} of {formatBytes(total)}. Raise the capture limit in Settings to keep more.</Alert>}
      <Code content={p.text} language={p.language === 'text' ? 'text' : p.language} />
    </SpaceBetween>
  );
}

function FidelityInfo({ op }: { op?: OperationModel }) {
  if (!op) return <Box color="text-body-secondary">This request didn't match an operation in the catalog.</Box>;
  return (
    <SpaceBetween size="s">
      {op.stub
        ? <StatusIndicator type="warning">Scaffolded stub: this emulator build answers 501 Not Implemented for this operation.</StatusIndicator>
        : <StatusIndicator type="success">Implemented in this emulator build</StatusIndicator>}
      {op.fidelity && (
        <Box variant="small">Fidelity tests: {op.fidelity.pass} passing and {op.fidelity.fail} failing steps compared with AWS.</Box>
      )}
      {op.gaps && op.gaps.length > 0 && (
        <ExpandableSection headerText={`Known gaps (${op.gaps.length})`} defaultExpanded={op.gaps.length <= 3}>
          <ul style={{ margin: 0, paddingInlineStart: 18 }}>
            {op.gaps.map((g) => (
              <li key={g.file}><ExternalLink href={`${EMULATOR_REPO_URL}/blob/main/issues/things-that-do-not-work/${g.file}`}>{g.title}</ExternalLink></li>
            ))}
          </ul>
        </ExpandableSection>
      )}
    </SpaceBetween>
  );
}

export function CallDetailPanel({ id }: { id: number }) {
  const { instances, notify } = useApp();
  const navigate = useNavigate();
  const [call, setCall] = useState<Detail>();
  const [error, setError] = useState<Error>();
  const [op, setOp] = useState<OperationModel>();
  const [sdk, setSdk] = useState<{ sdkId: string; endpointPrefix: string }>();
  const [tab, setTab] = useState('overview');
  const [report, setReport] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    setCall(undefined); setError(undefined); setOp(undefined); setReport(undefined);
    api.call(id).then((c) => {
      if (cancelled) return;
      setCall(c);
      if (c.service) {
        api.model(c.service).then((m) => {
          if (cancelled) return;
          setSdk({ sdkId: m.sdkId, endpointPrefix: m.endpointPrefix });
          if (c.operation) setOp(m.operations[c.operation]);
        }).catch(() => undefined);
      }
    }).catch((e: Error) => { if (!cancelled) setError(e); });
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    if (tab === 'report' && !report) api.bugReport(id).then(setReport).catch((e: Error) => setReport(`Could not build report: ${e.message}`));
  }, [tab, id, report]);

  const input = useMemo(() => {
    if (!call?.reqBody || call.reqBodyEncoding !== 'utf8') return undefined;
    try { return JSON.parse(call.reqBody) as Record<string, unknown>; } catch { return undefined; }
  }, [call]);

  if (error) return <ErrorAlert error={error} />;
  if (!call) return <Box padding="l" textAlign="center"><Spinner /></Box>;

  const inst = instances.find((i) => i.id === call.instanceId);
  const stale = inst && call.epoch < inst.epoch;
  const cli = call.service && call.operation && sdk && input ? cliSnippet({ serviceId: call.service, sdkId: sdk.sdkId, endpointPrefix: sdk.endpointPrefix, operation: call.operation, input }) : undefined;

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify({ type: 'success', content: `${what} copied to clipboard`, autoDismissMs: 3000 });
    } catch {
      notify({ type: 'error', content: 'Clipboard access was blocked by the browser.' });
    }
  };

  const openIssue = async () => {
    const md = report ?? (await api.bugReport(id));
    const title = md.split('\n')[0].replace(/^## /, '');
    const body = md.length > 6000 ? `${md.slice(0, 6000)}\n\n…(truncated; paste the full report from Emulator Console)` : md;
    window.open(`${EMULATOR_REPO_URL}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`, '_blank', 'noopener,noreferrer');
  };

  return (
    <SpaceBetween size="m">
      {stale && <Alert type="info">This call was made before the emulator last restarted. The resources it touched no longer exist.</Alert>}
      <SpaceBetween direction="horizontal" size="xs">
        <Button iconName="copy" onClick={async () => copy(report ?? (await api.bugReport(id)), 'Bug report')}>Copy as bug report</Button>
        {cli && <Button iconName="script" onClick={() => copy(cli, 'AWS CLI command')}>Copy as CLI</Button>}
        <ButtonDropdown
          items={[
            { id: 'explorer', text: 'Open in API explorer', disabled: !call.service || !call.operation },
            { id: 'issue', text: 'Open an issue upstream', external: true },
            { id: 'similar', text: 'Show calls to this operation', disabled: !call.operation },
          ]}
          onItemClick={(e) => {
            if (e.detail.id === 'explorer') {
              sessionStorage.setItem('emulator-console.explorer.input', JSON.stringify(input ?? {}));
              navigate(`/explorer?service=${call.service}&operation=${call.operation}`);
            } else if (e.detail.id === 'issue') void openIssue();
            else if (e.detail.id === 'similar') navigate(`/calls?service=${call.service}&operation=${call.operation}`);
          }}
        >More</ButtonDropdown>
      </SpaceBetween>
      <Tabs
        activeTabId={tab}
        onChange={(e) => setTab(e.detail.activeTabId)}
        tabs={[
          {
            id: 'overview', label: 'Overview', content: (
              <SpaceBetween size="l">
                <KeyValuePairs
                  columns={4}
                  items={[
                    { label: 'Operation', value: <span className="es-mono">{call.service ?? '?'}.{call.operation ?? '?'}</span> },
                    { label: 'Status', value: <HttpStatus status={call.status} errorCode={call.errorCode} /> },
                    { label: 'Duration', value: formatMs(call.durationMs) },
                    { label: 'Time', value: formatDateTime(call.ts) },
                    { label: 'Request', value: `${call.method} ${call.path}${call.query ? '?…' : ''}` },
                    { label: 'Sizes', value: `${formatBytes(call.reqBytes)} sent · ${formatBytes(call.resBytes)} received` },
                    { label: 'Client', value: call.client ?? '—' },
                    { label: 'Emulator', value: `${inst?.label ?? call.instanceId}${stale ? ' (before restart)' : ''}` },
                  ]}
                />
                {call.errorMessage && <Alert type={call.status === 501 ? 'warning' : 'error'} header={call.errorCode ?? 'Error'}>{call.errorMessage}</Alert>}
                <SpaceBetween size="xs">
                  <Box variant="h4">Emulator support</Box>
                  <FidelityInfo op={op} />
                </SpaceBetween>
              </SpaceBetween>
            ),
          },
          {
            id: 'request', label: 'Request', content: (
              <SpaceBetween size="m">
                <Code language="text" content={`${call.method} ${call.path}${call.query ? `?${call.query}` : ''}`} />
                <ExpandableSection headerText={`Headers (${Object.keys(call.reqHeaders).length})`}><Headers headers={call.reqHeaders} /></ExpandableSection>
                <Body body={call.reqBody} encoding={call.reqBodyEncoding} contentType={call.reqHeaders['content-type']} truncated={call.reqTruncated} total={call.reqBytes} />
              </SpaceBetween>
            ),
          },
          {
            id: 'response', label: 'Response', content: (
              <SpaceBetween size="m">
                <ExpandableSection headerText={`Headers (${Object.keys(call.resHeaders).length})`}><Headers headers={call.resHeaders} /></ExpandableSection>
                <Body body={call.resBody} encoding={call.resBodyEncoding} contentType={call.resHeaders['content-type']} truncated={call.resTruncated} total={call.resBytes} />
              </SpaceBetween>
            ),
          },
          {
            id: 'report', label: 'Bug report', content: report
              ? <SpaceBetween size="xs"><Box variant="small">Formatted for the <ExternalLink href={`${EMULATOR_REPO_URL}/issues`}>aws-emulator issue tracker</ExternalLink>. Add the response you get from real AWS before filing.</Box><Code language="markdown" content={report} /></SpaceBetween>
              : <Spinner />,
          },
        ]}
      />
    </SpaceBetween>
  );
}
