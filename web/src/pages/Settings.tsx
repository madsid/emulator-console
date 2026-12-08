import { useEffect, useState } from 'react';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Toggle from '@cloudscape-design/components/toggle';
import type { Settings as SettingsT } from '../../../src/shared/types';
import { PROJECT_URL, EMULATOR_REPO_URL } from '../../../src/shared/constants';
import { Layout } from '../components/Layout';
import { ExternalLink, useConfirm } from '../components/common';
import { useApp } from '../lib/app-context';
import { api } from '../lib/api';
import { formatDateTime, formatNumber } from '../lib/format';

export default function Settings() {
  const { settings, updateSettings, info, notify } = useApp();
  const [draft, setDraft] = useState<{ retention: string; maxBodyKb: string; offset: string }>();
  const [saving, setSaving] = useState(false);
  const [confirmNode, confirm] = useConfirm();

  useEffect(() => {
    if (settings && !draft) setDraft({ retention: String(settings.retention), maxBodyKb: String(Math.round(settings.maxBodyBytes / 1024)), offset: String(settings.proxyPortOffset) });
  }, [settings, draft]);

  const toggle = async (patch: Partial<SettingsT>, message: string) => {
    try { await updateSettings(patch); notify({ type: 'success', content: message, autoDismissMs: 3000 }); } catch (e) { notify({ type: 'error', content: (e as Error).message }); }
  };

  const n = (v: string | undefined) => Number(v);
  const errors = draft ? {
    retention: !(n(draft.retention) >= 100) ? 'At least 100' : undefined,
    maxBodyKb: !(n(draft.maxBodyKb) >= 0 && n(draft.maxBodyKb) <= 51200) ? 'Between 0 and 51200 KB' : undefined,
    offset: !(n(draft.offset) >= 1 && n(draft.offset) <= 50000) ? 'Between 1 and 50000' : undefined,
  } : {};
  const dirty = settings && draft && (n(draft.retention) !== settings.retention || n(draft.maxBodyKb) * 1024 !== settings.maxBodyBytes || n(draft.offset) !== settings.proxyPortOffset);

  const save = async () => {
    if (!draft || Object.values(errors).some(Boolean)) return;
    setSaving(true);
    try {
      await updateSettings({ retention: n(draft.retention), maxBodyBytes: n(draft.maxBodyKb) * 1024, proxyPortOffset: n(draft.offset) });
      notify({ type: 'success', content: 'Settings saved', autoDismissMs: 3000 });
    } catch (e) { notify({ type: 'error', content: (e as Error).message }); } finally { setSaving(false); }
  };

  return (
    <Layout>
      {confirmNode}
      <ContentLayout header={<Header variant="h1" description="Stored on this machine only.">Settings</Header>}>
        <SpaceBetween size="l">
          <Container header={<Header variant="h2">Safety</Header>}>
            <SpaceBetween size="l">
              <FormField label="Read-only mode" description="Blocks actions in this console that would change emulator state, such as creating or deleting resources. Your own code is not affected: calls through the proxy always pass.">
                <Toggle checked={Boolean(settings?.readOnly)} onChange={(e) => void toggle({ readOnly: e.detail.checked }, e.detail.checked ? 'Read-only mode on' : 'Read-only mode off')}>
                  Block console changes
                </Toggle>
              </FormField>
              <FormField label="Record console actions" description="Add calls made from this console (explorer runs, creates, deletes) to the request log, marked as Console. Background reads are never recorded.">
                <Toggle checked={Boolean(settings?.recordConsoleCalls)} onChange={(e) => void toggle({ recordConsoleCalls: e.detail.checked }, 'Saved')}>
                  Record console actions
                </Toggle>
              </FormField>
            </SpaceBetween>
          </Container>
          {draft && (
            <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
              <Form actions={<Button variant="primary" loading={saving} disabled={!dirty}>Save changes</Button>}>
                <Container header={<Header variant="h2">Request log and proxy</Header>}>
                  <SpaceBetween size="l">
                    <FormField label="Calls to keep" description="Older calls are deleted automatically." errorText={errors.retention}>
                      <Input type="number" inputMode="numeric" value={draft.retention} onChange={(e) => setDraft({ ...draft, retention: e.detail.value })} />
                    </FormField>
                    <FormField label="Body capture limit (KB)" description="Request and response bodies longer than this are truncated in the log. Traffic itself is never truncated." errorText={errors.maxBodyKb}>
                      <Input type="number" inputMode="numeric" value={draft.maxBodyKb} onChange={(e) => setDraft({ ...draft, maxBodyKb: e.detail.value })} />
                    </FormField>
                    <FormField label="Proxy port offset" description="Each emulator's proxy listens on its port plus this number (9297 → 19297). Applies to emulators discovered after you save." errorText={errors.offset}>
                      <Input type="number" inputMode="numeric" value={draft.offset} onChange={(e) => setDraft({ ...draft, offset: e.detail.value })} />
                    </FormField>
                  </SpaceBetween>
                </Container>
              </Form>
            </form>
          )}
          <Container header={<Header variant="h2" description="Delete recorded calls. Emulator state is not affected.">Request log data</Header>}>
            <Button onClick={() => confirm({
              title: 'Clear the whole request log?',
              body: 'This permanently deletes every recorded call for every emulator. You can export the log first from the Request log page.',
              confirmLabel: 'Clear log',
              typeToConfirm: 'clear',
              onConfirm: async () => { await api.clearCalls(); notify({ type: 'success', content: 'Request log cleared', autoDismissMs: 3000 }); },
            })}>Clear request log</Button>
          </Container>
          <Container header={<Header variant="h2">About</Header>}>
            <SpaceBetween size="m">
              <KeyValuePairs
                columns={3}
                items={[
                  { label: 'Emulator Console version', value: info?.version ?? '—' },
                  { label: 'Catalog', value: info ? `AWS Emulator ${info.catalog.emulatorVersion ?? '?'} · ${formatNumber(info.catalog.services)} services · ${formatNumber(info.catalog.operations)} operations` : '—' },
                  { label: 'Catalog built', value: formatDateTime(info?.catalog.generatedAt) },
                  { label: 'Data folder', value: <span className="es-mono">{info?.dataDir ?? '—'}</span> },
                  { label: 'Emulator folder', value: <span className="es-mono">{info?.emulatorHome ?? '—'}</span> },
                  { label: 'Console', value: <span className="es-mono">{info?.uiUrl ?? '—'}</span> },
                ]}
              />
              <Box variant="small" color="text-body-secondary">
                Emulator Console is an independent open-source project and is not affiliated with or endorsed by Amazon Web Services.
                It only listens on this machine. <ExternalLink href={PROJECT_URL}>Source code</ExternalLink> · <ExternalLink href={EMULATOR_REPO_URL}>AWS Emulator</ExternalLink>
              </Box>
            </SpaceBetween>
          </Container>
        </SpaceBetween>
      </ContentLayout>
    </Layout>
  );
}
