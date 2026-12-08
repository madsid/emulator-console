import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Autosuggest from '@cloudscape-design/components/autosuggest';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, JsonField, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable, decodePolicy, jsonIsObject } from './_shared';
import { Code, EmptyState, ErrorAlert, useConfirm } from '../components/common';
import { useAsync } from '../lib/hooks';
import { invokeAll } from '../lib/api';
import { formatDateTime } from '../lib/format';

interface User { UserName: string; UserId: string; Arn: string; CreateDate?: string; Path?: string }
interface Role { RoleName: string; RoleId: string; Arn: string; CreateDate?: string; Path?: string; Description?: string; AssumeRolePolicyDocument?: string; MaxSessionDuration?: number }
interface Policy { PolicyName: string; Arn: string; DefaultVersionId?: string; AttachmentCount?: number; CreateDate?: string; Description?: string }
interface Group { GroupName: string; GroupId: string; Arn: string; CreateDate?: string }
interface Attached { PolicyName: string; PolicyArn: string }

type Write = ReturnType<typeof useService>['write'];

const IAM_NAME = /^[\w+=,.@-]{1,64}$/;
const LAMBDA_TRUST = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] }, null, 2);
const EMPTY_POLICY = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['s3:GetObject'], Resource: '*' }] }, null, 2);

const TABS = ['users', 'roles', 'policies', 'groups'] as const;
type Tab = typeof TABS[number];

export default function IAMView({ instance, model, subpath }: ServiceViewProps) {
  const [section, name] = subpath.split('/').map((s) => decodeURIComponent(s));
  if (section === 'roles' && name) return <RoleDetail instance={instance} model={model} name={name} />;
  if (section === 'users' && name) return <UserDetail instance={instance} model={model} name={name} />;
  if (section === 'policies' && name) return <PolicyDetail instance={instance} model={model} arn={name} />;
  return <Overview instance={instance} model={model} tab={(TABS as readonly string[]).includes(section) ? (section as Tab) : 'users'} />;
}

function Overview({ instance, model, tab }: Omit<ServiceViewProps, 'subpath'> & { tab: Tab }) {
  const { readOnly } = useService(instance, 'iam');
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: { users: 'Users', roles: 'Roles', policies: 'Policies', groups: 'User groups' }[tab], href: '#' }]} description="Users, roles, customer-managed policies and groups. AWS service-linked roles and managed policies that every emulator starts with are hidden." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {tab === 'users' ? <Users instance={instance} /> : tab === 'policies' ? <Policies instance={instance} /> : tab === 'groups' ? <Groups instance={instance} /> : <Roles instance={instance} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function LinkTo({ to, children }: { to: string; children: string }) {
  const navigate = useNavigate();
  return <Link href={to} onFollow={(e) => { e.preventDefault(); navigate(to); }}>{children}</Link>;
}

function Users({ instance }: { instance: ServiceViewProps['instance'] }) {
  const { readAll, write, readOnly } = useService(instance, 'iam');
  const users = useAsync(() => readAll<User>('ListUsers', {}, 'Users', 'Marker', 'Marker'), [readAll]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<User[]>([]);
  const [confirmNode, confirm] = useConfirm();
  return (
    <>
      {confirmNode}
      <ResourceTable<User> variant="container" title="Users" items={users.data} loading={users.loading} error={users.error} onRefresh={users.reload}
        trackBy="UserName" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find users"
        emptyTitle="No users" emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create user</Button>}
        actions={<>
          <Button disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
            title: `Delete user ${selected[0].UserName}?`, body: 'Attached policies, inline policies and access keys are removed first.',
            onConfirm: async () => { await deleteUser(instance, write, selected[0].UserName); setSelected([]); users.reload(); },
          })}>Delete</Button>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create user</Button>
        </>}
        columns={[
          { id: 'name', header: 'User name', sortingField: 'UserName', cell: (u) => <LinkTo to={`/services/iam/users/${encodeURIComponent(u.UserName)}`}>{u.UserName}</LinkTo> },
          { id: 'arn', header: 'ARN', cell: (u) => <span className="es-mono">{u.Arn}</span> },
          { id: 'created', header: 'Created', sortingField: 'CreateDate', cell: (u) => formatDateTime(u.CreateDate) },
        ]} />
      {creating && (
        <FormModal title="Create user" submitLabel="Create user" disabled={!IAM_NAME.test(name)} onClose={() => { setCreating(false); setName(''); }}
          onSubmit={async () => { await write('CreateUser', { UserName: name }, `Created user ${name}`); users.reload(); }}>
          <FormField label="User name" errorText={name && !IAM_NAME.test(name) ? 'Up to 64 characters: letters, numbers and +=,.@_-' : undefined}>
            <Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired />
          </FormField>
        </FormModal>
      )}
    </>
  );
}

function Roles({ instance }: { instance: ServiceViewProps['instance'] }) {
  const { readAll, write, readOnly } = useService(instance, 'iam');
  const roles = useAsync(() => readAll<Role>('ListRoles', {}, 'Roles', 'Marker', 'Marker').then((r) => r.filter((x) => !x.Path?.startsWith('/aws-service-role/'))), [readAll]);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Role[]>([]);
  const [confirmNode, confirm] = useConfirm();
  return (
    <>
      {confirmNode}
      <ResourceTable<Role> variant="container" title="Roles" items={roles.data} loading={roles.loading} error={roles.error} onRefresh={roles.reload}
        trackBy="RoleName" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find roles"
        emptyTitle="No roles" emptyBody="Service-linked roles are hidden." emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create role</Button>}
        actions={<>
          <Button disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
            title: `Delete role ${selected[0].RoleName}?`, body: 'Attached and inline policies are removed first.',
            onConfirm: async () => { await deleteRole(instance, write, selected[0].RoleName); setSelected([]); roles.reload(); },
          })}>Delete</Button>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create role</Button>
        </>}
        columns={[
          { id: 'name', header: 'Role name', sortingField: 'RoleName', cell: (r) => <LinkTo to={`/services/iam/roles/${encodeURIComponent(r.RoleName)}`}>{r.RoleName}</LinkTo> },
          { id: 'trusted', header: 'Trusted entities', cell: (r) => trustedEntities(r.AssumeRolePolicyDocument) },
          { id: 'created', header: 'Created', sortingField: 'CreateDate', cell: (r) => formatDateTime(r.CreateDate) },
        ]} />
      {creating && <CreateRoleModal write={write} onClose={() => setCreating(false)} onDone={roles.reload} />}
    </>
  );
}

function trustedEntities(doc?: string): string {
  try {
    const p = JSON.parse(decodePolicy(doc)) as { Statement?: Array<{ Principal?: Record<string, string | string[]> | string }> };
    const out = new Set<string>();
    for (const s of p.Statement ?? []) {
      if (typeof s.Principal === 'string') out.add(s.Principal);
      else for (const v of Object.values(s.Principal ?? {})) for (const x of Array.isArray(v) ? v : [v]) out.add(x);
    }
    return [...out].join(', ') || '—';
  } catch {
    return '—';
  }
}

function CreateRoleModal({ write, onClose, onDone }: { write: Write; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const [trust, setTrust] = useState(LAMBDA_TRUST);
  return (
    <FormModal size="large" title="Create role" submitLabel="Create role" disabled={!IAM_NAME.test(name) || !jsonIsObject(trust)} onClose={onClose}
      onSubmit={async () => { await write('CreateRole', { RoleName: name, AssumeRolePolicyDocument: JSON.stringify(JSON.parse(trust)) }, `Created role ${name}`); onDone(); }}>
      <FormField label="Role name" errorText={name && !IAM_NAME.test(name) ? 'Up to 64 characters: letters, numbers and +=,.@_-' : undefined}>
        <Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired />
      </FormField>
      <JsonField label="Trust policy" description="Who can assume this role. The default lets Lambda functions use it." value={trust} onChange={setTrust} rows={12} />
    </FormModal>
  );
}

function Policies({ instance }: { instance: ServiceViewProps['instance'] }) {
  const { readAll, write, readOnly } = useService(instance, 'iam');
  const policies = useAsync(() => readAll<Policy>('ListPolicies', { Scope: 'Local' }, 'Policies', 'Marker', 'Marker'), [readAll]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [doc, setDoc] = useState(EMPTY_POLICY);
  const [selected, setSelected] = useState<Policy[]>([]);
  const [confirmNode, confirm] = useConfirm();
  return (
    <>
      {confirmNode}
      <ResourceTable<Policy> variant="container" title="Customer-managed policies" items={policies.data} loading={policies.loading} error={policies.error} onRefresh={policies.reload}
        trackBy="Arn" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find policies"
        emptyTitle="No customer-managed policies" emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create policy</Button>}
        actions={<>
          <Button disabled={readOnly || selected.length !== 1 || (selected[0].AttachmentCount ?? 0) > 0} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
            title: `Delete policy ${selected[0].PolicyName}?`, body: 'Detach it from every user, role and group first.',
            onConfirm: async () => { await write('DeletePolicy', { PolicyArn: selected[0].Arn }, `Deleted policy ${selected[0].PolicyName}`); setSelected([]); policies.reload(); },
          })}>Delete</Button>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create policy</Button>
        </>}
        columns={[
          { id: 'name', header: 'Policy name', sortingField: 'PolicyName', cell: (p) => <LinkTo to={`/services/iam/policies/${encodeURIComponent(p.Arn)}`}>{p.PolicyName}</LinkTo> },
          { id: 'attached', header: 'Attachments', sortingField: 'AttachmentCount', cell: (p) => String(p.AttachmentCount ?? 0) },
          { id: 'version', header: 'Default version', cell: (p) => p.DefaultVersionId ?? '—' },
          { id: 'created', header: 'Created', sortingField: 'CreateDate', cell: (p) => formatDateTime(p.CreateDate) },
        ]} />
      {creating && (
        <FormModal size="large" title="Create policy" submitLabel="Create policy" disabled={!IAM_NAME.test(name) || !jsonIsObject(doc)} onClose={() => setCreating(false)}
          description="The emulator stores policies but doesn't enforce them on API calls, the same as signing with its single root identity."
          onSubmit={async () => { await write('CreatePolicy', { PolicyName: name, PolicyDocument: JSON.stringify(JSON.parse(doc)) }, `Created policy ${name}`); policies.reload(); }}>
          <FormField label="Policy name"><Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired /></FormField>
          <JsonField label="Policy document" value={doc} onChange={setDoc} rows={14} />
        </FormModal>
      )}
    </>
  );
}

function Groups({ instance }: { instance: ServiceViewProps['instance'] }) {
  const { readAll, write, readOnly } = useService(instance, 'iam');
  const groups = useAsync(() => readAll<Group>('ListGroups', {}, 'Groups', 'Marker', 'Marker'), [readAll]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<Group[]>([]);
  const [confirmNode, confirm] = useConfirm();
  return (
    <>
      {confirmNode}
      <ResourceTable<Group> variant="container" title="Groups" items={groups.data} loading={groups.loading} error={groups.error} onRefresh={groups.reload}
        trackBy="GroupName" selectionType="single" selectedItems={selected} onSelectionChange={setSelected} filterPlaceholder="Find groups"
        emptyTitle="No groups" emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create group</Button>}
        actions={<>
          <Button disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
            title: `Delete group ${selected[0].GroupName}?`, body: 'The group must have no members or attached policies.',
            onConfirm: async () => { await write('DeleteGroup', { GroupName: selected[0].GroupName }, `Deleted group ${selected[0].GroupName}`); setSelected([]); groups.reload(); },
          })}>Delete</Button>
          <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create group</Button>
        </>}
        columns={[
          { id: 'name', header: 'Group name', sortingField: 'GroupName', cell: (g) => g.GroupName },
          { id: 'arn', header: 'ARN', cell: (g) => <span className="es-mono">{g.Arn}</span> },
          { id: 'created', header: 'Created', sortingField: 'CreateDate', cell: (g) => formatDateTime(g.CreateDate) },
        ]} />
      {creating && (
        <FormModal title="Create group" submitLabel="Create group" disabled={!IAM_NAME.test(name)} onClose={() => { setCreating(false); setName(''); }}
          onSubmit={async () => { await write('CreateGroup', { GroupName: name }, `Created group ${name}`); groups.reload(); }}>
          <FormField label="Group name"><Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired /></FormField>
        </FormModal>
      )}
    </>
  );
}

async function deleteRole(instance: ServiceViewProps['instance'], write: Write, name: string) {
  const attached = await invokeAll<Attached>(instance.id, 'iam', 'ListAttachedRolePolicies', { RoleName: name }, 'AttachedPolicies', 'Marker', 'Marker');
  for (const p of attached) await write('DetachRolePolicy', { RoleName: name, PolicyArn: p.PolicyArn });
  const inline = await invokeAll<string>(instance.id, 'iam', 'ListRolePolicies', { RoleName: name }, 'PolicyNames', 'Marker', 'Marker');
  for (const p of inline) await write('DeleteRolePolicy', { RoleName: name, PolicyName: p });
  const profiles = await invokeAll<{ InstanceProfileName: string }>(instance.id, 'iam', 'ListInstanceProfilesForRole', { RoleName: name }, 'InstanceProfiles', 'Marker', 'Marker');
  for (const p of profiles) await write('RemoveRoleFromInstanceProfile', { RoleName: name, InstanceProfileName: p.InstanceProfileName });
  await write('DeleteRole', { RoleName: name }, `Deleted role ${name}`);
}

async function deleteUser(instance: ServiceViewProps['instance'], write: Write, name: string) {
  const attached = await invokeAll<Attached>(instance.id, 'iam', 'ListAttachedUserPolicies', { UserName: name }, 'AttachedPolicies', 'Marker', 'Marker');
  for (const p of attached) await write('DetachUserPolicy', { UserName: name, PolicyArn: p.PolicyArn });
  const inline = await invokeAll<string>(instance.id, 'iam', 'ListUserPolicies', { UserName: name }, 'PolicyNames', 'Marker', 'Marker');
  for (const p of inline) await write('DeleteUserPolicy', { UserName: name, PolicyName: p });
  const keys = await invokeAll<{ AccessKeyId: string }>(instance.id, 'iam', 'ListAccessKeys', { UserName: name }, 'AccessKeyMetadata', 'Marker', 'Marker');
  for (const k of keys) await write('DeleteAccessKey', { UserName: name, AccessKeyId: k.AccessKeyId });
  const groups = await invokeAll<{ GroupName: string }>(instance.id, 'iam', 'ListGroupsForUser', { UserName: name }, 'Groups', 'Marker', 'Marker');
  for (const g of groups) await write('RemoveUserFromGroup', { UserName: name, GroupName: g.GroupName });
  await write('DeleteUser', { UserName: name }, `Deleted user ${name}`);
}

/** Attached managed policies with attach/detach. */
function AttachedPolicies({ instance, kind, name }: { instance: ServiceViewProps['instance']; kind: 'Role' | 'User'; name: string }) {
  const { readAll, write, readOnly } = useService(instance, 'iam');
  const key = kind === 'Role' ? 'RoleName' : 'UserName';
  const attached = useAsync(() => readAll<Attached>(`ListAttached${kind}Policies`, { [key]: name }, 'AttachedPolicies', 'Marker', 'Marker'), [readAll, kind, name]);
  const all = useAsync(() => readAll<Policy>('ListPolicies', { Scope: 'All' }, 'Policies', 'Marker', 'Marker'), [readAll]);
  const [arn, setArn] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<Attached[]>([]);
  const attach = async () => {
    setBusy(true); setError(undefined);
    try { await write(`Attach${kind}Policy`, { [key]: name, PolicyArn: arn }, 'Policy attached'); setArn(''); attached.reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Table variant="container" items={attached.data ?? []} loading={attached.loading && !attached.data} trackBy="PolicyArn"
      selectionType="single" selectedItems={selected} onSelectionChange={(e) => setSelected(e.detail.selectedItems)}
      ariaLabels={{ itemSelectionLabel: (_d, p) => `Select ${p.PolicyName}`, allItemsSelectionLabel: () => 'Select all', selectionGroupLabel: 'Attached policies' }}
      header={<Header variant="h2" counter={attached.data ? `(${attached.data.length})` : undefined}
        actions={<Button disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={async () => {
          await write(`Detach${kind}Policy`, { [key]: name, PolicyArn: selected[0].PolicyArn }, 'Policy detached'); setSelected([]); attached.reload();
        }}>Detach</Button>}>Attached policies</Header>}
      filter={!readOnly ? (
        <FormField errorText={error} stretch>
          <SpaceBetween direction="horizontal" size="xs">
            <div style={{ minWidth: 420 }}>
              <Autosuggest value={arn} onChange={(e) => setArn(e.detail.value)} placeholder="Policy ARN, e.g. arn:aws:iam::aws:policy/ReadOnlyAccess" ariaLabel="Policy to attach"
                options={(all.data ?? []).map((p) => ({ value: p.Arn, label: p.PolicyName, description: p.Arn }))} statusType={all.loading ? 'loading' : 'finished'} enteredTextLabel={(v) => `Use: ${v}`} empty="No policies" virtualScroll />
            </div>
            <Button loading={busy} disabled={!arn.startsWith('arn:')} onClick={() => void attach()}>Attach policy</Button>
          </SpaceBetween>
        </FormField>
      ) : undefined}
      empty={attached.error ? <ErrorAlert error={attached.error} onRetry={attached.reload} /> : <EmptyState title="No attached policies" />}
      columnDefinitions={[
        { id: 'name', header: 'Policy', cell: (p) => <LinkTo to={`/services/iam/policies/${encodeURIComponent(p.PolicyArn)}`}>{p.PolicyName}</LinkTo> },
        { id: 'arn', header: 'ARN', cell: (p) => <span className="es-mono">{p.PolicyArn}</span> },
      ]} />
  );
}

function RoleDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'iam');
  const [confirmNode, confirm] = useConfirm();
  const role = useAsync(() => read<{ Role: Role }>('GetRole', { RoleName: name }).then((r) => r.Role), [read, name]);
  const inline = useAsync(() => read<{ PolicyNames?: string[] }>('ListRolePolicies', { RoleName: name }).then((r) => r.PolicyNames ?? []), [read, name]);
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Roles', href: '/services/iam/roles' }, { text: name, href: `/services/iam/roles/${encodeURIComponent(name)}` }]} title={name} description={role.data?.Arn}
      actions={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => confirm({
        title: `Delete role ${name}?`, body: 'Attached and inline policies are removed first.',
        onConfirm: async () => { await deleteRole(instance, write, name); navigate('/services/iam/roles'); },
      })}>Delete</Button>} />}>
      <SpaceBetween size="l">
        {confirmNode}
        {role.error ? <ErrorAlert error={role.error} onRetry={role.reload} /> : (
          <Container header={<Header variant="h2">Summary</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Created', value: formatDateTime(role.data?.CreateDate) },
              { label: 'Max session', value: role.data?.MaxSessionDuration ? `${role.data.MaxSessionDuration / 3600} h` : '—' },
              { label: 'Path', value: role.data?.Path ?? '/' },
              { label: 'Inline policies', value: inline.data?.join(', ') || 'None' },
              { label: 'Description', value: role.data?.Description || '—' },
            ]} />
          </Container>
        )}
        <AttachedPolicies instance={instance} kind="Role" name={name} />
        {role.data && <Container header={<Header variant="h2" description="Who can assume this role">Trust policy</Header>}><Code language="json" content={decodePolicy(role.data.AssumeRolePolicyDocument)} /></Container>}
      </SpaceBetween>
    </ContentLayout>
  );
}

function UserDetail({ instance, model, name }: Omit<ServiceViewProps, 'subpath'> & { name: string }) {
  const navigate = useNavigate();
  const { read, write, readOnly } = useService(instance, 'iam');
  const [confirmNode, confirm] = useConfirm();
  const user = useAsync(() => read<{ User: User }>('GetUser', { UserName: name }).then((r) => r.User), [read, name]);
  const keys = useAsync(() => read<{ AccessKeyMetadata?: Array<{ AccessKeyId: string; Status: string; CreateDate?: string }> }>('ListAccessKeys', { UserName: name }).then((r) => r.AccessKeyMetadata ?? []), [read, name]);
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Users', href: '/services/iam/users' }, { text: name, href: `/services/iam/users/${encodeURIComponent(name)}` }]} title={name} description={user.data?.Arn}
      actions={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => confirm({
        title: `Delete user ${name}?`, body: 'Attached policies, inline policies and access keys are removed first.',
        onConfirm: async () => { await deleteUser(instance, write, name); navigate('/services/iam/users'); },
      })}>Delete</Button>} />}>
      <SpaceBetween size="l">
        {confirmNode}
        {user.error ? <ErrorAlert error={user.error} onRetry={user.reload} /> : (
          <Container header={<Header variant="h2">Summary</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'User ID', value: <span className="es-mono">{user.data?.UserId}</span> },
              { label: 'Created', value: formatDateTime(user.data?.CreateDate) },
              { label: 'Access keys', value: keys.data ? keys.data.map((k) => `${k.AccessKeyId} (${k.Status})`).join(', ') || 'None' : '…' },
            ]} />
          </Container>
        )}
        <AttachedPolicies instance={instance} kind="User" name={name} />
      </SpaceBetween>
    </ContentLayout>
  );
}

function PolicyDetail({ instance, model, arn }: Omit<ServiceViewProps, 'subpath'> & { arn: string }) {
  const { read } = useService(instance, 'iam');
  const policy = useAsync(async () => {
    const { Policy: p } = await read<{ Policy: Policy }>('GetPolicy', { PolicyArn: arn });
    const v = await read<{ PolicyVersion?: { Document?: string } }>('GetPolicyVersion', { PolicyArn: arn, VersionId: p.DefaultVersionId ?? 'v1' });
    return { policy: p, document: decodePolicy(v.PolicyVersion?.Document) };
  }, [read, arn]);
  const name = policy.data?.policy.PolicyName ?? arn.split('/').pop() ?? arn;
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: 'Policies', href: '/services/iam/policies' }, { text: name, href: `/services/iam/policies/${encodeURIComponent(arn)}` }]} title={name} description={arn} />}>
      {policy.error ? <ErrorAlert error={policy.error} onRetry={policy.reload} /> : (
        <SpaceBetween size="l">
          <Container header={<Header variant="h2">Summary</Header>}>
            <KeyValuePairs columns={3} items={[
              { label: 'Attachments', value: String(policy.data?.policy.AttachmentCount ?? '—') },
              { label: 'Default version', value: policy.data?.policy.DefaultVersionId ?? '—' },
              { label: 'Created', value: formatDateTime(policy.data?.policy.CreateDate) },
            ]} />
          </Container>
          <Container header={<Header variant="h2">Policy document</Header>}>{policy.data ? <Code language="json" content={policy.data.document} /> : 'Loading…'}</Container>
        </SpaceBetween>
      )}
    </ContentLayout>
  );
}
