import Box from '@cloudscape-design/components/box';
import Modal from '@cloudscape-design/components/modal';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Tabs from '@cloudscape-design/components/tabs';
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import type { InstanceInfo } from '../../../src/shared/types';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { Code } from './common';

function ShellTab({ id, shell }: { id: string; shell: 'posix' | 'fish' | 'powershell' }) {
  const env = useAsync(() => api.env(id, shell), [id, shell]);
  return <Code language={shell === 'powershell' ? 'text' : 'sh'} content={env.data?.script ?? 'Loading…'} />;
}

/** Shows how to point an SDK or the AWS CLI at an emulator through the recording proxy. */
export function ConnectModal({ instance, onClose }: { instance: InstanceInfo; onClose(): void }) {
  const port = instance.emulatorPort ? ` ${instance.emulatorPort}` : '';
  return (
    <Modal visible onDismiss={onClose} size="large" header={`Connect to ${instance.label}`}
      footer={<Box float="right"><Button variant="primary" onClick={onClose}>Done</Button></Box>}>
      <SpaceBetween size="m">
        <Box>
          Send your SDK or CLI traffic through the console's recording proxy at <b className="es-mono">{instance.proxyEndpoint ?? '…'}</b>.
          It forwards each request unchanged to the emulator and records it in the request log. Your code still signs with the emulator's own keys.
        </Box>
        {!instance.proxyEndpoint && <Alert type="warning">The proxy for this emulator isn't running{instance.proxyError ? `: ${instance.proxyError}` : '.'}</Alert>}
        <Tabs
          tabs={[
            { id: 'eval', label: 'One line', content: <SpaceBetween size="xs"><Code language="sh" content={`eval "$(emulator-console env${port})"`} /><Box variant="small">Run this in the shell that runs your code or tests. Needs Emulator Console running.</Box></SpaceBetween> },
            { id: 'bash', label: 'bash / zsh', content: <ShellTab id={instance.id} shell="posix" /> },
            { id: 'fish', label: 'fish', content: <ShellTab id={instance.id} shell="fish" /> },
            { id: 'ps', label: 'PowerShell', content: <ShellTab id={instance.id} shell="powershell" /> },
          ]}
        />
        <Alert type="info" header="Label calls per agent or job">
          Set <code>AWS_SDK_UA_APP_ID</code> (for example <code>agent-a</code> or <code>pr-123</code>) and the request log shows it in the Client column.
        </Alert>
        <Box variant="small" color="text-body-secondary">
          The emulator writes new keys every time it starts. These variables point at its files, so they keep working after a restart.
          JavaScript SDK users who connect to the emulator directly (not through the proxy) also need <code>NODE_EXTRA_CA_CERTS</code> set to its <code>ca.pem</code>.
        </Box>
      </SpaceBetween>
    </Modal>
  );
}
