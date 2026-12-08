import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import Checkbox from '@cloudscape-design/components/checkbox';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import RadioGroup from '@cloudscape-design/components/radio-group';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Table from '@cloudscape-design/components/table';
import Tabs from '@cloudscape-design/components/tabs';
import Toggle from '@cloudscape-design/components/toggle';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable, SecretValue } from './_shared';
import { EmptyState, ErrorAlert, JsonCode, useConfirm } from '../components/common';
import { useAsync } from '../lib/hooks';
import { formatDateTime } from '../lib/format';
import {
  AUTH_FLOWS, attr, generatePassword, passwordSummary, signInLabel, statusLabel,
  type Client, type ClientSummary, type Group, type PoolSummary, type User, type UserPool,
} from './_cognito';

type Svc = ReturnType<typeof useService>;

const SVC = 'cognito-identity-provider';
const BASE = `/services/${SVC}`;
const POOL_NAME = /^[\w\s+=,.@-]{1,128}$/;
const GROUP_NAME = /^[\p{L}\p{M}\p{S}\p{N}\p{P}]{1,128}$/u;

export default function CognitoView({ instance, model, subpath }: ServiceViewProps) {
  const [poolId, section, name] = subpath.split('/').map((s) => decodeURIComponent(s));
  if (poolId && section === 'users' && name) return <UserDetail instance={instance} model={model} poolId={poolId} username={name} />;
  if (poolId) return <PoolDetail instance={instance} model={model} poolId={poolId} />;
  return <Pools instance={instance} model={model} />;
}

function LinkTo({ to, children }: { to: string; children: string }) {
  const navigate = useNavigate();
  return <Link href={to} onFollow={(e) => { e.preventDefault(); navigate(to); }}>{children}</Link>;
}

function Optional({ children }: { children: string }) {
  return <span>{children} <i>- optional</i></span>;
}

const userHref = (poolId: string, username: string) => `${BASE}/${encodeURIComponent(poolId)}/users/${encodeURIComponent(username)}`;
const poolHref = (poolId: string) => `${BASE}/${encodeURIComponent(poolId)}`;

// ---------------------------------------------------------------------------
// User pools

function Pools({ instance, model }: Omit<ServiceViewProps, 'subpath'>) {
  const svc = useService(instance, SVC);
  const pools = useAsync(() => svc.readAll<PoolSummary>('ListUserPools', { MaxResults: 60 }, 'UserPools'), [svc.readAll]);
  const [selected, setSelected] = useState<PoolSummary[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const pool = selected[0];
  return (
    <ContentLayout header={<ServiceHeader model={model} description="User pools, users, groups and app clients in this emulator. No email or SMS messages are sent." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={svc.readOnly} />
        {confirmNode}
        <ResourceTable<PoolSummary>
          variant="container" title="User pools" items={pools.data} loading={pools.loading} error={pools.error} onRefresh={pools.reload}
          trackBy="Id" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
          filterPlaceholder="Find user pools" emptyTitle="No user pools" emptyBody="A user pool is a directory of users who can sign in to your app."
          getText={(p) => `${p.Name} ${p.Id}`}
          emptyAction={<Button disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create user pool</Button>}
          actions={
            <>
              <Button disabled={svc.readOnly || !pool} disabledReason={svc.readOnly ? READ_ONLY_HINT : undefined} onClick={() => confirm({
                title: `Delete user pool ${pool.Name}?`, body: <>The user pool <b>{pool.Id}</b>, its users, groups and app clients are deleted. Pools with deletion protection on can't be deleted.</>,
                onConfirm: async () => { await svc.write('DeleteUserPool', { UserPoolId: pool.Id }, `Deleted user pool ${pool.Name}`); setSelected([]); pools.reload(); },
              })}>Delete</Button>
              <Button variant="primary" disabled={svc.readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create user pool</Button>
            </>
          }
          columns={[
            { id: 'name', header: 'User pool name', sortingField: 'Name', cell: (p) => <LinkTo to={poolHref(p.Id)}>{p.Name}</LinkTo> },
            { id: 'id', header: 'User pool ID', sortingField: 'Id', cell: (p) => <span className="es-mono">{p.Id}</span> },
            { id: 'created', header: 'Created time', sortingField: 'CreationDate', cell: (p) => formatDateTime(p.CreationDate) },
            { id: 'modified', header: 'Last updated time', sortingField: 'LastModifiedDate', cell: (p) => formatDateTime(p.LastModifiedDate) },
          ]}
        />
        {creating && <CreatePoolModal svc={svc} onClose={() => setCreating(false)} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function CreatePoolModal({ svc, onClose }: { svc: Svc; onClose(): void }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [signIn, setSignIn] = useState<'username' | 'email' | 'both'>('email');
  const [policy, setPolicy] = useState<'default' | 'custom'>('default');
  const [minLength, setMinLength] = useState('8');
  const [upper, setUpper] = useState(true);
  const [lower, setLower] = useState(true);
  const [numbers, setNumbers] = useState(true);
  const [symbols, setSymbols] = useState(true);
  const [tempDays, setTempDays] = useState('7');
  const [mfa, setMfa] = useState<'OFF' | 'OPTIONAL'>('OFF');
  const nameError = name && !POOL_NAME.test(name) ? 'Up to 128 letters, numbers, spaces and + = , . @ - _' : undefined;
  const lenError = policy === 'custom' && (!/^\d+$/.test(minLength) || Number(minLength) < 6 || Number(minLength) > 99) ? 'Enter 6 to 99.' : undefined;
  const daysError = policy === 'custom' && (!/^\d+$/.test(tempDays) || Number(tempDays) < 0 || Number(tempDays) > 365) ? 'Enter 0 to 365.' : undefined;
  return (
    <FormModal title="Create user pool" submitLabel="Create user pool" size="large" onClose={onClose} disabled={!name || Boolean(nameError || lenError || daysError)}
      onSubmit={async () => {
        const out = await svc.write<{ UserPool: UserPool }>('CreateUserPool', {
          PoolName: name,
          ...(signIn === 'email' ? { UsernameAttributes: ['email'] } : signIn === 'both' ? { AliasAttributes: ['email'] } : {}),
          ...(signIn !== 'username' ? { AutoVerifiedAttributes: ['email'] } : {}),
          MfaConfiguration: 'OFF',
          ...(policy === 'custom' ? {
            Policies: { PasswordPolicy: { MinimumLength: Number(minLength), RequireUppercase: upper, RequireLowercase: lower, RequireNumbers: numbers, RequireSymbols: symbols, TemporaryPasswordValidityDays: Number(tempDays) } },
          } : {}),
        }, `Created user pool ${name}`);
        const id = out.UserPool.Id;
        if (mfa === 'OPTIONAL') await svc.write('SetUserPoolMfaConfig', { UserPoolId: id, MfaConfiguration: 'OPTIONAL', SoftwareTokenMfaConfiguration: { Enabled: true } });
        navigate(poolHref(id));
      }}>
      <FormField label="User pool name" errorText={nameError}><Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus ariaRequired /></FormField>
      <FormField label="Sign-in identifiers" description="What users type to sign in. This can't be changed later.">
        <RadioGroup value={signIn} onChange={(e) => setSignIn(e.detail.value as typeof signIn)} items={[
          { value: 'email', label: 'Email', description: 'Users sign in with their email address.' },
          { value: 'username', label: 'Username', description: 'Users pick a username.' },
          { value: 'both', label: 'Username or email', description: 'Users pick a username and can also sign in with email.' },
        ]} />
      </FormField>
      <FormField label="Password policy">
        <RadioGroup value={policy} onChange={(e) => setPolicy(e.detail.value as typeof policy)} items={[
          { value: 'default', label: 'Cognito defaults', description: 'At least 8 characters with uppercase, lowercase, numbers and symbols.' },
          { value: 'custom', label: 'Custom' },
        ]} />
      </FormField>
      {policy === 'custom' && (
        <ColumnLayout columns={2}>
          <SpaceBetween size="s">
            <FormField label="Minimum length" errorText={lenError}><Input type="number" value={minLength} onChange={(e) => setMinLength(e.detail.value)} /></FormField>
            <FormField label="Temporary passwords expire after (days)" errorText={daysError}><Input type="number" value={tempDays} onChange={(e) => setTempDays(e.detail.value)} /></FormField>
          </SpaceBetween>
          <FormField label="Password requirements">
            <SpaceBetween size="xxs">
              <Checkbox checked={numbers} onChange={(e) => setNumbers(e.detail.checked)}>Contains at least 1 number</Checkbox>
              <Checkbox checked={symbols} onChange={(e) => setSymbols(e.detail.checked)}>Contains at least 1 special character</Checkbox>
              <Checkbox checked={upper} onChange={(e) => setUpper(e.detail.checked)}>Contains at least 1 uppercase letter</Checkbox>
              <Checkbox checked={lower} onChange={(e) => setLower(e.detail.checked)}>Contains at least 1 lowercase letter</Checkbox>
            </SpaceBetween>
          </FormField>
        </ColumnLayout>
      )}
      <FormField label="Multi-factor authentication">
        <RadioGroup value={mfa} onChange={(e) => setMfa(e.detail.value as typeof mfa)} items={[
          { value: 'OFF', label: 'No MFA' },
          { value: 'OPTIONAL', label: 'Optional MFA', description: 'Users can add an authenticator app.' },
        ]} />
      </FormField>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Pool detail

function PoolDetail({ instance, model, poolId }: Omit<ServiceViewProps, 'subpath'> & { poolId: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const svc = useService(instance, SVC);
  const [confirmNode, confirm] = useConfirm();
  const pool = useAsync(async () => (await svc.read<{ UserPool: UserPool }>('DescribeUserPool', { UserPoolId: poolId })).UserPool, [svc.read, poolId]);
  const tab = params.get('tab') ?? 'overview';
  const p = pool.data;
  const title = p?.Name ?? poolId;
  const protectedPool = p?.DeletionProtection === 'ACTIVE';
  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: 'User pools', href: BASE }, { text: title, href: poolHref(poolId) }]} title={title} description={poolId}
        actions={<Button disabled={svc.readOnly || !p || protectedPool} disabledReason={svc.readOnly ? READ_ONLY_HINT : protectedPool ? 'Deletion protection is on for this pool.' : undefined} onClick={() => confirm({
          title: `Delete user pool ${title}?`, body: 'The user pool, its users, groups and app clients are deleted.',
          onConfirm: async () => { await svc.write('DeleteUserPool', { UserPoolId: poolId }, `Deleted user pool ${title}`); navigate(BASE); },
        })}>Delete user pool</Button>} />
    }>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={svc.readOnly} />
        {confirmNode}
        {pool.error ? <ErrorAlert error={pool.error} onRetry={pool.reload} /> : p && (
          <Tabs activeTabId={tab} onChange={(e) => setParams({ tab: e.detail.activeTabId }, { replace: true })} tabs={[
            { id: 'overview', label: 'Overview', content: <PoolOverview svc={svc} pool={p} /> },
            { id: 'users', label: 'Users', content: <Users svc={svc} pool={p} onChange={pool.reload} /> },
            { id: 'groups', label: 'Groups', content: <Groups svc={svc} poolId={poolId} /> },
            { id: 'clients', label: 'App clients', content: <Clients svc={svc} poolId={poolId} /> },
          ]} />
        )}
      </SpaceBetween>
    </ContentLayout>
  );
}

function PoolOverview({ svc, pool }: { svc: Svc; pool: UserPool }) {
  const mfa = useAsync(() => svc.read<{ MfaConfiguration?: string; SoftwareTokenMfaConfiguration?: { Enabled?: boolean } }>('GetUserPoolMfaConfig', { UserPoolId: pool.Id }), [svc.read, pool.Id]);
  const mfaValue = mfa.data?.MfaConfiguration ?? pool.MfaConfiguration ?? 'OFF';
  const pw = pool.Policies?.PasswordPolicy;
  return (
    <SpaceBetween size="l">
      <Container header={<Header variant="h2">User pool overview</Header>}>
        <KeyValuePairs columns={3} items={[
          { label: 'User pool name', value: pool.Name },
          { label: 'User pool ID', value: <span className="es-mono">{pool.Id}</span> },
          { label: 'ARN', value: <span className="es-mono">{pool.Arn ?? '—'}</span> },
          { label: 'Estimated number of users', value: String(pool.EstimatedNumberOfUsers ?? 0) },
          { label: 'Created time', value: formatDateTime(pool.CreationDate) },
          { label: 'Last updated time', value: formatDateTime(pool.LastModifiedDate) },
          { label: 'Token issuer', value: <span className="es-mono">{`https://cognito-idp.${pool.Id.split('_')[0]}.amazonaws.com/${pool.Id}`}</span> },
          { label: 'Feature plan', value: pool.UserPoolTier ?? '—' },
          { label: 'Deletion protection', value: pool.DeletionProtection === 'ACTIVE' ? <StatusIndicator>Active</StatusIndicator> : <StatusIndicator type="stopped">Inactive</StatusIndicator> },
        ]} />
      </Container>
      <Container header={<Header variant="h2">Sign-in</Header>}>
        <KeyValuePairs columns={3} items={[
          { label: 'Sign-in identifiers', value: signInLabel(pool) },
          { label: 'Auto-verified attributes', value: pool.AutoVerifiedAttributes?.join(', ') || 'None' },
          { label: 'Multi-factor authentication', value: mfaValue === 'OFF' ? 'No MFA' : mfaValue === 'ON' ? 'Required' : `Optional${mfa.data?.SoftwareTokenMfaConfiguration?.Enabled ? ' (authenticator apps)' : ''}` },
          { label: 'Password policy', value: passwordSummary(pw).join(', ') },
          { label: 'Temporary passwords expire after', value: pw?.TemporaryPasswordValidityDays !== undefined ? `${pw.TemporaryPasswordValidityDays} days` : '—' },
        ]} />
      </Container>
      <ExpandableSection headerText="Raw user pool" variant="container"><JsonCode value={pool} /></ExpandableSection>
    </SpaceBetween>
  );
}

// ---------------------------------------------------------------------------
// Users

function statusIndicator(u: User) {
  const s = u.UserStatus;
  const type = s === 'CONFIRMED' ? 'success' : s === 'FORCE_CHANGE_PASSWORD' || s === 'RESET_REQUIRED' ? 'pending' : s === 'COMPROMISED' ? 'error' : 'info';
  return <StatusIndicator type={type}>{statusLabel(s)}</StatusIndicator>;
}

function Users({ svc, pool, onChange }: { svc: Svc; pool: UserPool; onChange(): void }) {
  const users = useAsync(() => svc.readAll<User>('ListUsers', { UserPoolId: pool.Id }, 'Users', 'PaginationToken', 'PaginationToken'), [svc.readAll, pool.Id]);
  const [selected, setSelected] = useState<User[]>([]);
  const [creating, setCreating] = useState(false);
  const reload = () => { users.reload(); onChange(); };
  const user = selected[0];
  const ro = svc.readOnly;
  return (
    <>
      <ResourceTable<User>
        variant="container" title="Users" items={users.data} loading={users.loading} error={users.error} onRefresh={users.reload}
        trackBy="Username" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
        filterPlaceholder="Find users by username, email or status" emptyTitle="No users" emptyBody="Create a user here or with your app's sign-up flow."
        getText={(u) => `${u.Username} ${attr(u, 'email') ?? ''} ${attr(u, 'phone_number') ?? ''} ${u.UserStatus ?? ''}`}
        emptyAction={<Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create user</Button>}
        actions={
          <>
            <UserActions svc={svc} poolId={pool.Id} user={user} onDone={() => { setSelected([]); reload(); }} />
            <Button variant="primary" disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create user</Button>
          </>
        }
        columns={[
          { id: 'username', header: 'User name', sortingField: 'Username', cell: (u) => <LinkTo to={userHref(pool.Id, u.Username)}>{u.Username}</LinkTo> },
          { id: 'email', header: 'Email address', cell: (u) => attr(u, 'email') ?? '—' },
          { id: 'verified', header: 'Email verified', cell: (u) => (attr(u, 'email') ? (attr(u, 'email_verified') === 'true' ? 'Yes' : 'No') : '—') },
          { id: 'phone', header: 'Phone number', cell: (u) => attr(u, 'phone_number') ?? '—' },
          { id: 'status', header: 'Confirmation status', sortingField: 'UserStatus', cell: statusIndicator },
          { id: 'enabled', header: 'Status', cell: (u) => (u.Enabled === false ? <StatusIndicator type="stopped">Disabled</StatusIndicator> : <StatusIndicator>Enabled</StatusIndicator>) },
          { id: 'created', header: 'Created', sortingField: 'UserCreateDate', cell: (u) => formatDateTime(u.UserCreateDate) },
        ]}
      />
      {creating && <CreateUserModal svc={svc} pool={pool} onClose={() => setCreating(false)} onDone={reload} />}
    </>
  );
}

function UserActions({ svc, poolId, user, onDone, onDeleted }: { svc: Svc; poolId: string; user?: User; onDone(): void; onDeleted?(): void }) {
  const [confirmNode, confirm] = useConfirm();
  const [settingPassword, setSettingPassword] = useState(false);
  const ro = svc.readOnly;
  const enabled = user?.Enabled !== false;
  const target = user ? { UserPoolId: poolId, Username: user.Username } : {};
  return (
    <>
      {confirmNode}
      <ButtonDropdown disabled={ro || !user} disabledReason={ro ? READ_ONLY_HINT : undefined}
        items={[
          { id: 'reset', text: 'Reset password', disabled: !enabled, disabledReason: 'Enable the user first.' },
          { id: 'set', text: 'Set password' },
          enabled ? { id: 'disable', text: 'Disable user access' } : { id: 'enable', text: 'Enable user access' },
          { id: 'delete', text: 'Delete user' },
        ]}
        onItemClick={(e) => {
          if (!user) return;
          const name = user.Username;
          switch (e.detail.id) {
            case 'reset':
              confirm({
                title: `Reset password for ${name}?`, confirmLabel: 'Reset password',
                body: 'The user must set a new password with a confirmation code the next time they sign in. The user needs a verified email or phone number.',
                onConfirm: async () => { await svc.write('AdminResetUserPassword', target, `Reset password for ${name}`); onDone(); },
              });
              break;
            case 'set': setSettingPassword(true); break;
            case 'disable':
              confirm({
                title: `Disable ${name}?`, confirmLabel: 'Disable', body: 'The user can no longer sign in. Their tokens stop working.',
                onConfirm: async () => { await svc.write('AdminDisableUser', target, `Disabled ${name}`); onDone(); },
              });
              break;
            case 'enable':
              confirm({
                title: `Enable ${name}?`, confirmLabel: 'Enable', body: 'The user can sign in again.',
                onConfirm: async () => { await svc.write('AdminEnableUser', target, `Enabled ${name}`); onDone(); },
              });
              break;
            case 'delete':
              confirm({
                title: `Delete user ${name}?`, body: 'The user and their attributes are deleted.',
                onConfirm: async () => { await svc.write('AdminDeleteUser', target, `Deleted ${name}`); (onDeleted ?? onDone)(); },
              });
              break;
          }
        }}>Actions</ButtonDropdown>
      {settingPassword && user && <SetPasswordModal svc={svc} poolId={poolId} username={user.Username} onClose={() => setSettingPassword(false)} onDone={onDone} />}
    </>
  );
}

function PasswordField({ label, value, onChange, description }: { label: string; value: string; onChange(v: string): void; description?: string }) {
  const [show, setShow] = useState(false);
  return (
    <FormField label={label} description={description}>
      <SpaceBetween direction="horizontal" size="xs">
        <Input type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.detail.value)} autoComplete={false} />
        <Button formAction="none" iconName={show ? 'lock-private' : 'unlocked'} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</Button>
        <Button formAction="none" onClick={() => { onChange(generatePassword()); setShow(true); }}>Generate</Button>
      </SpaceBetween>
    </FormField>
  );
}

function SetPasswordModal({ svc, poolId, username, onClose, onDone }: { svc: Svc; poolId: string; username: string; onClose(): void; onDone(): void }) {
  const [password, setPassword] = useState('');
  const [permanent, setPermanent] = useState(true);
  return (
    <FormModal title={`Set password for ${username}`} submitLabel="Set password" onClose={onClose} disabled={!password}
      onSubmit={async () => {
        await svc.write('AdminSetUserPassword', { UserPoolId: poolId, Username: username, Password: password, Permanent: permanent }, `Set password for ${username}`);
        onDone();
      }}>
      <PasswordField label="New password" value={password} onChange={setPassword} description="Must meet the user pool's password policy." />
      <Toggle checked={permanent} onChange={(e) => setPermanent(e.detail.checked)} description="Off: the user must change it at next sign-in.">Permanent password</Toggle>
    </FormModal>
  );
}

function CreateUserModal({ svc, pool, onClose, onDone }: { svc: Svc; pool: UserPool; onClose(): void; onDone(): void }) {
  const emailIsUsername = pool.UsernameAttributes?.includes('email');
  const phoneIsUsername = pool.UsernameAttributes?.includes('phone_number');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [verified, setVerified] = useState(true);
  const [password, setPassword] = useState('');
  const emailError = email && !/^[^\s@]+@[^\s@]+$/.test(email) ? 'Enter an email address.' : undefined;
  const phoneError = phone && !/^\+\d{4,15}$/.test(phone) ? 'Use E.164 format, like +12065551212.' : undefined;
  const name = emailIsUsername ? email : phoneIsUsername ? phone : username;
  return (
    <FormModal title="Create user" submitLabel="Create user" onClose={onClose} disabled={!name || Boolean(emailError || phoneError)}
      description="The user is created with status Force change password. No invitation message is sent."
      onSubmit={async () => {
        const attrs = [
          ...(email ? [{ Name: 'email', Value: email }, ...(verified ? [{ Name: 'email_verified', Value: 'true' }] : [])] : []),
          ...(phone ? [{ Name: 'phone_number', Value: phone }, ...(verified ? [{ Name: 'phone_number_verified', Value: 'true' }] : [])] : []),
        ];
        await svc.write('AdminCreateUser', {
          UserPoolId: pool.Id, Username: name, UserAttributes: attrs, MessageAction: 'SUPPRESS',
          ...(password ? { TemporaryPassword: password } : {}),
        }, `Created user ${name}`);
        onDone();
      }}>
      {!emailIsUsername && !phoneIsUsername && (
        <FormField label="User name"><Input value={username} onChange={(e) => setUsername(e.detail.value.trim())} autoFocus ariaRequired /></FormField>
      )}
      <FormField label={emailIsUsername ? 'Email address' : <Optional>Email address</Optional>} errorText={emailError}>
        <Input type="email" value={email} onChange={(e) => setEmail(e.detail.value.trim())} autoFocus={emailIsUsername} />
      </FormField>
      <FormField label={phoneIsUsername ? 'Phone number' : <Optional>Phone number</Optional>} errorText={phoneError}>
        <Input value={phone} onChange={(e) => setPhone(e.detail.value.trim())} placeholder="+12065551212" />
      </FormField>
      <Checkbox checked={verified} onChange={(e) => setVerified(e.detail.checked)}>Mark email address and phone number as verified</Checkbox>
      <PasswordField label="Temporary password" value={password} onChange={setPassword} description="Leave blank to let Cognito generate one. The user must change it at first sign-in." />
    </FormModal>
  );
}

function UserDetail({ instance, model, poolId, username }: Omit<ServiceViewProps, 'subpath'> & { poolId: string; username: string }) {
  const navigate = useNavigate();
  const svc = useService(instance, SVC);
  const pool = useAsync(async () => (await svc.read<{ UserPool: UserPool }>('DescribeUserPool', { UserPoolId: poolId })).UserPool, [svc.read, poolId]);
  const user = useAsync(() => svc.read<User>('AdminGetUser', { UserPoolId: poolId, Username: username }), [svc.read, poolId, username]);
  const groups = useAsync(() => svc.readAll<Group>('AdminListGroupsForUser', { UserPoolId: poolId, Username: username }, 'Groups'), [svc.readAll, poolId, username]);
  const [adding, setAdding] = useState(false);
  const [selectedGroups, setSelectedGroups] = useState<Group[]>([]);
  const [confirmNode, confirm] = useConfirm();
  const u = user.data;
  const attrs = u?.UserAttributes ?? [];
  const poolName = pool.data?.Name ?? poolId;
  const ro = svc.readOnly;
  return (
    <ContentLayout header={
      <ServiceHeader model={model} title={username}
        trail={[{ text: 'User pools', href: BASE }, { text: poolName, href: poolHref(poolId) }, { text: 'Users', href: `${poolHref(poolId)}?tab=users` }, { text: username, href: userHref(poolId, username) }]}
        actions={<UserActions svc={svc} poolId={poolId} user={u} onDone={user.reload} onDeleted={() => navigate(`${poolHref(poolId)}?tab=users`)} />} />
    }>
      <SpaceBetween size="l">
        <ReadOnlyAlert readOnly={ro} />
        {confirmNode}
        {user.error ? <ErrorAlert error={user.error} onRetry={user.reload} /> : u && (
          <SpaceBetween size="l">
            <Container header={<Header variant="h2">User information</Header>}>
              <KeyValuePairs columns={3} items={[
                { label: 'User name', value: <span className="es-mono">{u.Username}</span> },
                { label: 'User ID (sub)', value: <span className="es-mono">{attr(u, 'sub') ?? '—'}</span> },
                { label: 'Confirmation status', value: statusIndicator(u) },
                { label: 'Status', value: u.Enabled === false ? <StatusIndicator type="stopped">Disabled</StatusIndicator> : <StatusIndicator>Enabled</StatusIndicator> },
                { label: 'Created', value: formatDateTime(u.UserCreateDate) },
                { label: 'Last updated', value: formatDateTime(u.UserLastModifiedDate) },
              ]} />
            </Container>
            <Table variant="container" items={attrs} trackBy="Name"
              header={<Header variant="h2" counter={`(${attrs.length})`}>User attributes</Header>}
              empty={<EmptyState title="No attributes" />}
              columnDefinitions={[
                { id: 'name', header: 'Attribute name', cell: (a) => <span className="es-mono">{a.Name}</span> },
                { id: 'value', header: 'Value', cell: (a) => <span className="es-mono">{a.Value ?? ''}</span> },
              ]} />
          </SpaceBetween>
        )}
        <ResourceTable<Group>
          variant="container" title="Group memberships" items={groups.data} loading={groups.loading} error={groups.error} onRefresh={groups.reload}
          trackBy="GroupName" selectionType="single" selectedItems={selectedGroups} onSelectionChange={setSelectedGroups}
          filterPlaceholder="Find groups" emptyTitle="Not in any groups"
          emptyAction={<Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setAdding(true)}>Add user to group</Button>}
          actions={
            <>
              <Button disabled={ro || !selectedGroups.length} disabledReason={ro ? READ_ONLY_HINT : undefined} onClick={() => confirm({
                title: `Remove ${username} from ${selectedGroups[0].GroupName}?`, confirmLabel: 'Remove', body: 'The group itself isn\'t deleted.',
                onConfirm: async () => { await svc.write('AdminRemoveUserFromGroup', { UserPoolId: poolId, Username: username, GroupName: selectedGroups[0].GroupName }, `Removed from ${selectedGroups[0].GroupName}`); setSelectedGroups([]); groups.reload(); },
              })}>Remove from group</Button>
              <Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setAdding(true)}>Add user to group</Button>
            </>
          }
          columns={[
            { id: 'name', header: 'Group name', sortingField: 'GroupName', cell: (g) => g.GroupName },
            { id: 'description', header: 'Description', cell: (g) => g.Description || '—' },
            { id: 'precedence', header: 'Precedence', cell: (g) => g.Precedence ?? '—' },
          ]}
        />
        {adding && <AddToGroupModal svc={svc} poolId={poolId} username={username} member={groups.data ?? []} onClose={() => setAdding(false)} onDone={groups.reload} />}
        {u && <ExpandableSection headerText="Raw user" variant="container"><JsonCode value={u} /></ExpandableSection>}
      </SpaceBetween>
    </ContentLayout>
  );
}

function AddToGroupModal({ svc, poolId, username, member, onClose, onDone }: { svc: Svc; poolId: string; username: string; member: Group[]; onClose(): void; onDone(): void }) {
  const groups = useAsync(() => svc.readAll<Group>('ListGroups', { UserPoolId: poolId }, 'Groups'), [svc.readAll, poolId]);
  const [group, setGroup] = useState('');
  const inGroup = new Set(member.map((g) => g.GroupName));
  const options = (groups.data ?? []).filter((g) => !inGroup.has(g.GroupName)).map((g) => ({ value: g.GroupName, label: g.GroupName, description: g.Description }));
  return (
    <FormModal title={`Add ${username} to a group`} submitLabel="Add" onClose={onClose} disabled={!group}
      onSubmit={async () => { await svc.write('AdminAddUserToGroup', { UserPoolId: poolId, Username: username, GroupName: group }, `Added to ${group}`); onDone(); }}>
      <FormField label="Group" errorText={groups.error?.message}>
        <Select selectedOption={options.find((o) => o.value === group) ?? null} options={options} onChange={(e) => setGroup(e.detail.selectedOption.value!)}
          placeholder="Choose a group" statusType={groups.loading ? 'loading' : 'finished'} empty="No other groups. Create one on the Groups tab." filteringType="auto" />
      </FormField>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// Groups

function Groups({ svc, poolId }: { svc: Svc; poolId: string }) {
  const groups = useAsync(() => svc.readAll<Group>('ListGroups', { UserPoolId: poolId }, 'Groups'), [svc.readAll, poolId]);
  const [selected, setSelected] = useState<Group[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const group = selected[0];
  const ro = svc.readOnly;
  return (
    <SpaceBetween size="l">
      {confirmNode}
      <ResourceTable<Group>
        variant="container" title="Groups" items={groups.data} loading={groups.loading} error={groups.error} onRefresh={groups.reload}
        trackBy="GroupName" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
        filterPlaceholder="Find groups" emptyTitle="No groups" emptyBody="Groups appear in the cognito:groups claim of a user's tokens."
        emptyAction={<Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create group</Button>}
        actions={
          <>
            <Button disabled={ro || !group} disabledReason={ro ? READ_ONLY_HINT : undefined} onClick={() => confirm({
              title: `Delete group ${group.GroupName}?`, body: 'Users in the group are kept but lose the membership.',
              onConfirm: async () => { await svc.write('DeleteGroup', { UserPoolId: poolId, GroupName: group.GroupName }, `Deleted group ${group.GroupName}`); setSelected([]); groups.reload(); },
            })}>Delete</Button>
            <Button variant="primary" disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create group</Button>
          </>
        }
        columns={[
          { id: 'name', header: 'Group name', sortingField: 'GroupName', cell: (g) => g.GroupName },
          { id: 'description', header: 'Description', cell: (g) => g.Description || '—' },
          { id: 'precedence', header: 'Precedence', sortingField: 'Precedence', cell: (g) => g.Precedence ?? '—' },
          { id: 'role', header: 'IAM role', cell: (g) => (g.RoleArn ? <span className="es-mono">{g.RoleArn}</span> : '—') },
          { id: 'created', header: 'Created', sortingField: 'CreationDate', cell: (g) => formatDateTime(g.CreationDate) },
        ]}
      />
      {group && <GroupMembers svc={svc} poolId={poolId} group={group.GroupName} />}
      {creating && <CreateGroupModal svc={svc} poolId={poolId} onClose={() => setCreating(false)} onDone={groups.reload} />}
    </SpaceBetween>
  );
}

function GroupMembers({ svc, poolId, group }: { svc: Svc; poolId: string; group: string }) {
  const members = useAsync(() => svc.readAll<User>('ListUsersInGroup', { UserPoolId: poolId, GroupName: group }, 'Users'), [svc.readAll, poolId, group]);
  return (
    <ResourceTable<User>
      variant="container" title={`Members of ${group}`} items={members.data} loading={members.loading} error={members.error} onRefresh={members.reload}
      trackBy="Username" filterPlaceholder="Find members" emptyTitle="No members" emptyBody="Add users to this group from the user's page."
      columns={[
        { id: 'username', header: 'User name', cell: (u) => <LinkTo to={userHref(poolId, u.Username)}>{u.Username}</LinkTo> },
        { id: 'email', header: 'Email address', cell: (u) => attr(u, 'email') ?? '—' },
        { id: 'status', header: 'Confirmation status', cell: statusIndicator },
      ]}
    />
  );
}

function CreateGroupModal({ svc, poolId, onClose, onDone }: { svc: Svc; poolId: string; onClose(): void; onDone(): void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [precedence, setPrecedence] = useState('');
  const nameError = name && !GROUP_NAME.test(name) ? 'Up to 128 characters without spaces.' : undefined;
  const precError = precedence && !/^\d+$/.test(precedence) ? 'Enter a whole number. Lower numbers take priority.' : undefined;
  return (
    <FormModal title="Create group" submitLabel="Create group" onClose={onClose} disabled={!name || Boolean(nameError || precError)}
      onSubmit={async () => {
        await svc.write('CreateGroup', { UserPoolId: poolId, GroupName: name, Description: description || undefined, ...(precedence ? { Precedence: Number(precedence) } : {}) }, `Created group ${name}`);
        onDone();
      }}>
      <FormField label="Group name" errorText={nameError}><Input value={name} onChange={(e) => setName(e.detail.value.trim())} autoFocus ariaRequired /></FormField>
      <FormField label={<Optional>Description</Optional>}><Input value={description} onChange={(e) => setDescription(e.detail.value)} /></FormField>
      <FormField label={<Optional>Precedence</Optional>} errorText={precError} description="When a user is in several groups, the lowest number wins."><Input type="number" value={precedence} onChange={(e) => setPrecedence(e.detail.value)} /></FormField>
    </FormModal>
  );
}

// ---------------------------------------------------------------------------
// App clients

function Clients({ svc, poolId }: { svc: Svc; poolId: string }) {
  const clients = useAsync(() => svc.readAll<ClientSummary>('ListUserPoolClients', { UserPoolId: poolId, MaxResults: 60 }, 'UserPoolClients'), [svc.readAll, poolId]);
  const [selected, setSelected] = useState<ClientSummary[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const client = selected[0];
  const ro = svc.readOnly;
  return (
    <SpaceBetween size="l">
      {confirmNode}
      <ResourceTable<ClientSummary>
        variant="container" title="App clients" items={clients.data} loading={clients.loading} error={clients.error} onRefresh={clients.reload}
        trackBy="ClientId" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
        filterPlaceholder="Find app clients" emptyTitle="No app clients" emptyBody="An app client lets your app call Cognito to sign users in."
        emptyAction={<Button disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create app client</Button>}
        actions={
          <>
            <Button disabled={ro || !client} disabledReason={ro ? READ_ONLY_HINT : undefined} onClick={() => confirm({
              title: `Delete app client ${client.ClientName}?`, body: 'Apps that use this client ID can no longer sign users in.',
              onConfirm: async () => { await svc.write('DeleteUserPoolClient', { UserPoolId: poolId, ClientId: client.ClientId }, `Deleted app client ${client.ClientName}`); setSelected([]); clients.reload(); },
            })}>Delete</Button>
            <Button variant="primary" disabled={ro} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create app client</Button>
          </>
        }
        columns={[
          { id: 'name', header: 'App client name', sortingField: 'ClientName', cell: (c) => c.ClientName },
          { id: 'id', header: 'Client ID', cell: (c) => <span className="es-mono">{c.ClientId}</span> },
        ]}
      />
      {client ? <ClientDetail key={client.ClientId} svc={svc} poolId={poolId} clientId={client.ClientId} /> : clients.data?.length ? <Box color="text-body-secondary">Select an app client to see its details.</Box> : null}
      {creating && <CreateClientModal svc={svc} poolId={poolId} onClose={() => setCreating(false)} onDone={(c) => { clients.reload(); setSelected([c]); }} />}
    </SpaceBetween>
  );
}

function ClientDetail({ svc, poolId, clientId }: { svc: Svc; poolId: string; clientId: string }) {
  const client = useAsync(async () => (await svc.read<{ UserPoolClient: Client }>('DescribeUserPoolClient', { UserPoolId: poolId, ClientId: clientId })).UserPoolClient, [svc.read, poolId, clientId]);
  const c = client.data;
  if (client.error) return <ErrorAlert error={client.error} onRetry={client.reload} />;
  return (
    <Container header={<Header variant="h2">App client: {c?.ClientName ?? clientId}</Header>}>
      {c && (
        <SpaceBetween size="l">
          <KeyValuePairs columns={2} items={[
            { label: 'Client ID', value: <span className="es-mono">{c.ClientId}</span> },
            {
              label: 'Client secret', value: c.ClientSecret
                ? <SecretValue label="client secret" load={async () => (await svc.read<{ UserPoolClient: Client }>('DescribeUserPoolClient', { UserPoolId: poolId, ClientId: clientId })).UserPoolClient.ClientSecret ?? ''} />
                : 'No secret',
            },
            { label: 'Authentication flows', value: c.ExplicitAuthFlows?.length ? <SpaceBetween size="xxs">{c.ExplicitAuthFlows.map((f) => <span key={f} className="es-mono">{f}</span>)}</SpaceBetween> : 'Defaults' },
            { label: 'Refresh token expiration', value: c.RefreshTokenValidity ? `${c.RefreshTokenValidity} days` : '—' },
            { label: 'Created', value: formatDateTime(c.CreationDate) },
            { label: 'Last updated', value: formatDateTime(c.LastModifiedDate) },
          ]} />
          <ExpandableSection headerText="Raw app client (secret hidden)"><JsonCode value={{ ...c, ClientSecret: c.ClientSecret ? '••••••••' : undefined }} /></ExpandableSection>
        </SpaceBetween>
      )}
    </Container>
  );
}

function CreateClientModal({ svc, poolId, onClose, onDone }: { svc: Svc; poolId: string; onClose(): void; onDone(c: ClientSummary): void }) {
  const [name, setName] = useState('');
  const [secret, setSecret] = useState(false);
  const [flows, setFlows] = useState<string[]>(['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']);
  const nameError = name && !/^[\w\s+=,.@-]{1,128}$/.test(name) ? 'Up to 128 letters, numbers, spaces and + = , . @ - _' : undefined;
  const toggle = (f: string, on: boolean) => setFlows((prev) => (on ? [...prev, f] : prev.filter((x) => x !== f)));
  return (
    <FormModal title="Create app client" submitLabel="Create app client" onClose={onClose} disabled={!name || Boolean(nameError) || flows.length === 0}
      onSubmit={async () => {
        const out = await svc.write<{ UserPoolClient: Client }>('CreateUserPoolClient', { UserPoolId: poolId, ClientName: name, GenerateSecret: secret, ExplicitAuthFlows: flows }, `Created app client ${name}`);
        onDone(out.UserPoolClient);
      }}>
      <FormField label="App client name" errorText={nameError}><Input value={name} onChange={(e) => setName(e.detail.value)} autoFocus ariaRequired /></FormField>
      <FormField label="Client secret" description="Use a secret for server-side apps only. Browser and mobile apps can't keep it private.">
        <RadioGroup value={secret ? 'yes' : 'no'} onChange={(e) => setSecret(e.detail.value === 'yes')} items={[
          { value: 'no', label: "Don't generate a client secret" },
          { value: 'yes', label: 'Generate a client secret' },
        ]} />
      </FormField>
      <FormField label="Authentication flows">
        <SpaceBetween size="xxs">
          {AUTH_FLOWS.map((f) => <Checkbox key={f.value} checked={flows.includes(f.value)} onChange={(e) => toggle(f.value, e.detail.checked)} description={f.value}>{f.label}</Checkbox>)}
        </SpaceBetween>
      </FormField>
    </FormModal>
  );
}
