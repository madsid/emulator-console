import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import Checkbox from '@cloudscape-design/components/checkbox';
import Container from '@cloudscape-design/components/container';
import ContentLayout from '@cloudscape-design/components/content-layout';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Link from '@cloudscape-design/components/link';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Textarea from '@cloudscape-design/components/textarea';
import Tiles from '@cloudscape-design/components/tiles';
import Toggle from '@cloudscape-design/components/toggle';
import type { ServiceViewProps } from './registry';
import { ServiceHeader } from './ServiceHeader';
import { useService } from './useService';
import { FormModal, READ_ONLY_HINT, ReadOnlyAlert, ResourceTable } from './_shared';
import { ErrorAlert, JsonCode, useConfirm } from '../components/common';
import { useAsync } from '../lib/hooks';
import {
  ALIAS_TYPES, RECORD_HINTS, RECORD_TYPES, bareId, decodeName, displayName, fullRecordName, healthCheckEndpoint, isDefaultRecord, listAllRecords, recordKey, routingPolicy,
  type HealthCheck, type HostedZone, type RecordSet,
} from './_r53';

type Instance = ServiceViewProps['instance'];
type Svc = ReturnType<typeof useService>;

const BASE = '/services/route-53';
const DOMAIN = /^(?=.{1,253}\.?$)(\*\.)?([a-zA-Z0-9_](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9_])?\.)*[a-zA-Z0-9_-]{1,63}\.?$/;

interface ZoneDetail { HostedZone: HostedZone; DelegationSet?: { NameServers?: string[] }; VPCs?: Array<{ VPCRegion?: string; VPCId?: string }> }

export default function Route53View({ instance, model, subpath }: ServiceViewProps) {
  const [section, id] = subpath.split('/').map((s) => decodeURIComponent(s));
  if (section === 'zones' && id) return <ZoneView instance={instance} model={model} zoneId={id} />;
  return <Overview instance={instance} model={model} tab={section === 'health-checks' ? 'health-checks' : 'zones'} />;
}

function Overview({ instance, model, tab }: Omit<ServiceViewProps, 'subpath'> & { tab: string }) {
  const { readOnly } = useService(instance, 'route-53');
  return (
    <ContentLayout header={<ServiceHeader model={model} trail={[{ text: tab === 'health-checks' ? 'Health checks' : 'Hosted zones', href: '#' }]} description="Hosted zones, DNS records and health checks in this emulator. Records aren't served over DNS." />}>
      <SpaceBetween size="m">
        <ReadOnlyAlert readOnly={readOnly} />
        {tab === 'health-checks' ? <HealthChecks instance={instance} /> : <Zones instance={instance} />}
      </SpaceBetween>
    </ContentLayout>
  );
}

function LinkTo({ to, children }: { to: string; children: string }) {
  const navigate = useNavigate();
  return <Link href={to} onFollow={(e) => { e.preventDefault(); navigate(to); }}>{children}</Link>;
}

const DELETE_ZONE_BODY = 'You can delete a hosted zone only when it has just the default NS and SOA records. Delete other records first.';

function Zones({ instance }: { instance: Instance }) {
  const svc = useService(instance, 'route-53');
  const { readAll, write, readOnly } = svc;
  const zones = useAsync(() => readAll<HostedZone>('ListHostedZones', {}, 'HostedZones', 'Marker', 'NextMarker'), [readAll]);
  const [selected, setSelected] = useState<HostedZone[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const zone = selected[0];
  const hasRecords = (zone?.ResourceRecordSetCount ?? 0) > 2;
  return (
    <>
      {confirmNode}
      <ResourceTable<HostedZone>
        variant="container" title="Hosted zones" items={zones.data} loading={zones.loading} error={zones.error} onRefresh={zones.reload}
        trackBy="Id" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
        filterPlaceholder="Find hosted zones" emptyTitle="No hosted zones" emptyBody="A hosted zone holds the DNS records for a domain."
        emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create hosted zone</Button>}
        getText={(z) => `${z.Name} ${bareId(z.Id)} ${z.Config?.Comment ?? ''}`}
        actions={
          <>
            <Button disabled={readOnly || !zone || hasRecords} disabledReason={readOnly ? READ_ONLY_HINT : hasRecords ? DELETE_ZONE_BODY : undefined} onClick={() => confirm({
              title: `Delete hosted zone ${displayName(zone.Name)}?`, body: 'The hosted zone and its NS and SOA records are deleted.',
              onConfirm: async () => { await write('DeleteHostedZone', { Id: bareId(zone.Id) }, `Deleted hosted zone ${displayName(zone.Name)}`); setSelected([]); zones.reload(); },
            })}>Delete</Button>
            <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create hosted zone</Button>
          </>
        }
        columns={[
          { id: 'name', header: 'Hosted zone name', sortingField: 'Name', cell: (z) => <LinkTo to={`${BASE}/zones/${bareId(z.Id)}`}>{displayName(z.Name)}</LinkTo> },
          { id: 'type', header: 'Type', sortingComparator: (a, b) => Number(Boolean(a.Config?.PrivateZone)) - Number(Boolean(b.Config?.PrivateZone)), cell: (z) => (z.Config?.PrivateZone ? 'Private' : 'Public') },
          { id: 'records', header: 'Record count', sortingField: 'ResourceRecordSetCount', cell: (z) => z.ResourceRecordSetCount ?? '—' },
          { id: 'comment', header: 'Description', cell: (z) => z.Config?.Comment || '—' },
          { id: 'id', header: 'Hosted zone ID', cell: (z) => <span className="es-mono">{bareId(z.Id)}</span> },
        ]}
      />
      {creating && <CreateZoneModal instance={instance} svc={svc} onClose={() => setCreating(false)} onDone={zones.reload} />}
    </>
  );
}

function CreateZoneModal({ instance, svc, onClose, onDone }: { instance: Instance; svc: Svc; onClose(): void; onDone(): void }) {
  const navigate = useNavigate();
  const ec2 = useService(instance, 'ec2');
  const [name, setName] = useState('');
  const [comment, setComment] = useState('');
  const [type, setType] = useState<'public' | 'private'>('public');
  const [vpc, setVpc] = useState('');
  const vpcs = useAsync(() => (type === 'private' ? ec2.read<{ Vpcs?: Array<{ VpcId: string; CidrBlock?: string; IsDefault?: boolean; Tags?: Array<{ Key: string; Value: string }> }> }>('DescribeVpcs') : Promise.resolve({ Vpcs: [] })), [ec2.read, type]);
  const vpcOptions = (vpcs.data?.Vpcs ?? []).map((v) => {
    const tagName = v.Tags?.find((t) => t.Key === 'Name')?.Value;
    return { value: v.VpcId, label: tagName ? `${v.VpcId} (${tagName})` : v.VpcId, description: [v.CidrBlock, v.IsDefault ? 'Default VPC' : ''].filter(Boolean).join(' · ') };
  });
  const nameError = name && !DOMAIN.test(name) ? 'Enter a domain name, like example.com.' : undefined;
  return (
    <FormModal title="Create hosted zone" submitLabel="Create hosted zone" onClose={onClose}
      disabled={!name || Boolean(nameError) || (type === 'private' && !vpc)}
      onSubmit={async () => {
        const out = await svc.write<{ HostedZone: HostedZone }>('CreateHostedZone', {
          Name: name, CallerReference: `emulator-console-${Date.now()}`,
          HostedZoneConfig: { Comment: comment || undefined, PrivateZone: type === 'private' },
          ...(type === 'private' ? { VPC: { VPCRegion: instance.region, VPCId: vpc } } : {}),
        }, `Created hosted zone ${name}`);
        onDone();
        navigate(`${BASE}/zones/${bareId(out.HostedZone.Id)}`);
      }}>
      <FormField label="Domain name" description="The domain to route traffic for." errorText={nameError}>
        <Input value={name} onChange={(e) => setName(e.detail.value.trim())} placeholder="example.com" autoFocus ariaRequired />
      </FormField>
      <FormField label={<span>Description <i>- optional</i></span>}><Input value={comment} onChange={(e) => setComment(e.detail.value)} /></FormField>
      <FormField label="Type">
        <Tiles value={type} onChange={(e) => setType(e.detail.value as 'public' | 'private')} items={[
          { value: 'public', label: 'Public hosted zone', description: 'Routes traffic on the internet.' },
          { value: 'private', label: 'Private hosted zone', description: 'Routes traffic within one or more VPCs.' },
        ]} />
      </FormField>
      {type === 'private' && (
        <FormField label="VPC" description={`Region ${instance.region}`} errorText={vpcs.error?.message}>
          <Select selectedOption={vpcOptions.find((o) => o.value === vpc) ?? null} options={vpcOptions} onChange={(e) => setVpc(e.detail.selectedOption.value!)}
            placeholder="Choose a VPC" statusType={vpcs.loading ? 'loading' : 'finished'} empty="No VPCs" filteringType="auto" />
        </FormField>
      )}
    </FormModal>
  );
}

function ZoneView({ instance, model, zoneId }: Omit<ServiceViewProps, 'subpath'> & { zoneId: string }) {
  const navigate = useNavigate();
  const svc = useService(instance, 'route-53');
  const { read, write, readOnly } = svc;
  const [confirmNode, confirm] = useConfirm();
  const zone = useAsync(() => read<ZoneDetail>('GetHostedZone', { Id: zoneId }), [read, zoneId]);
  const records = useAsync(() => listAllRecords(read, zoneId), [read, zoneId]);
  const [selected, setSelected] = useState<RecordSet[]>([]);
  const [editing, setEditing] = useState<RecordSet | 'new'>();
  const z = zone.data?.HostedZone;
  const zoneName = z ? decodeName(z.Name) : '';
  const title = z ? displayName(z.Name) : zoneId;
  const custom = (records.data ?? []).filter((r) => !isDefaultRecord(r, zoneName));
  const reload = () => { zone.reload(); records.reload(); };
  const deletable = selected.filter((r) => !isDefaultRecord(r, zoneName));

  const deleteRecords = () => confirm({
    title: deletable.length === 1 ? `Delete record ${displayName(deletable[0].Name)} (${deletable[0].Type})?` : `Delete ${deletable.length} records?`,
    body: deletable.length === 1 ? 'The record is removed from the hosted zone.' : <ul>{deletable.map((r) => <li key={recordKey(r)}>{displayName(r.Name)} ({r.Type})</li>)}</ul>,
    onConfirm: async () => {
      await write('ChangeResourceRecordSets', { HostedZoneId: zoneId, ChangeBatch: { Changes: deletable.map((r) => ({ Action: 'DELETE', ResourceRecordSet: r })) } },
        deletable.length === 1 ? `Deleted record ${displayName(deletable[0].Name)}` : `Deleted ${deletable.length} records`);
      setSelected([]);
      reload();
    },
  });

  return (
    <ContentLayout header={
      <ServiceHeader model={model} trail={[{ text: 'Hosted zones', href: BASE }, { text: title, href: `${BASE}/zones/${zoneId}` }]} title={title}
        description={z ? `${z.Config?.PrivateZone ? 'Private' : 'Public'} hosted zone · ${zoneId}` : undefined}
        actions={<Button disabled={readOnly || !z || custom.length > 0} disabledReason={readOnly ? READ_ONLY_HINT : custom.length > 0 ? DELETE_ZONE_BODY : undefined} onClick={() => confirm({
          title: `Delete hosted zone ${title}?`, body: 'The hosted zone and its NS and SOA records are deleted.',
          onConfirm: async () => { await write('DeleteHostedZone', { Id: zoneId }, `Deleted hosted zone ${title}`); navigate(BASE); },
        })}>Delete zone</Button>} />
    }>
      <SpaceBetween size="l">
        <ReadOnlyAlert readOnly={readOnly} />
        {confirmNode}
        {zone.error ? <ErrorAlert error={zone.error} onRetry={zone.reload} /> : (
          <Container header={<Header variant="h2">Hosted zone details</Header>}>
            {z && (
              <KeyValuePairs columns={3} items={[
                { label: 'Hosted zone name', value: title },
                { label: 'Hosted zone ID', value: <span className="es-mono">{zoneId}</span> },
                { label: 'Type', value: z.Config?.PrivateZone ? 'Private hosted zone' : 'Public hosted zone' },
                { label: 'Record count', value: String(z.ResourceRecordSetCount ?? '—') },
                { label: 'Description', value: z.Config?.Comment || '—' },
                z.Config?.PrivateZone
                  ? { label: 'VPCs', value: zone.data?.VPCs?.length ? <SpaceBetween size="xxs">{zone.data.VPCs.map((v) => <span key={v.VPCId} className="es-mono">{v.VPCId} ({v.VPCRegion})</span>)}</SpaceBetween> : '—' }
                  : { label: 'Name servers', value: <SpaceBetween size="xxs">{(zone.data?.DelegationSet?.NameServers ?? []).map((n) => <span key={n} className="es-mono">{n}</span>)}</SpaceBetween> },
              ]} />
            )}
          </Container>
        )}
        <ResourceTable<RecordSet>
          variant="container" title="Records" items={records.data} loading={records.loading} error={records.error} onRefresh={reload}
          trackBy={recordKey} selectionType="multi" selectedItems={selected} onSelectionChange={setSelected}
          filterPlaceholder="Find records by name, type or value" emptyTitle="No records"
          getText={(r) => `${decodeName(r.Name)} ${r.Type} ${(r.ResourceRecords ?? []).map((v) => v.Value).join(' ')} ${r.AliasTarget?.DNSName ?? ''}`}
          description="The NS and SOA records at the zone apex are created with the zone and can't be deleted."
          emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setEditing('new')}>Create record</Button>}
          actions={
            <>
              <Button disabled={readOnly || deletable.length === 0} disabledReason={readOnly ? READ_ONLY_HINT : selected.length ? 'Default NS and SOA records can\'t be deleted.' : undefined} onClick={deleteRecords}>Delete</Button>
              <Button disabled={readOnly || selected.length !== 1} disabledReason={readOnly ? READ_ONLY_HINT : undefined} onClick={() => setEditing(selected[0])}>Edit record</Button>
              <Button variant="primary" disabled={readOnly || !z} disabledReason={READ_ONLY_HINT} onClick={() => setEditing('new')}>Create record</Button>
            </>
          }
          columns={[
            { id: 'name', header: 'Record name', sortingField: 'Name', minWidth: 220, cell: (r) => displayName(r.Name) },
            { id: 'type', header: 'Type', sortingField: 'Type', cell: (r) => r.Type },
            { id: 'routing', header: 'Routing policy', cell: routingPolicy },
            { id: 'alias', header: 'Alias', cell: (r) => (r.AliasTarget ? 'Yes' : 'No') },
            {
              id: 'value', header: 'Value/Route traffic to', minWidth: 260, cell: (r) => (
                <div className="es-mono" style={{ whiteSpace: 'pre-wrap' }}>
                  {r.AliasTarget ? displayName(r.AliasTarget.DNSName) : (r.ResourceRecords ?? []).map((v) => v.Value).join('\n')}
                </div>
              ),
            },
            { id: 'ttl', header: 'TTL (seconds)', sortingField: 'TTL', cell: (r) => r.TTL ?? '—' },
            { id: 'setid', header: 'Record ID', cell: (r) => r.SetIdentifier ?? '—' },
          ]}
        />
        {z && editing && (
          <RecordModal svc={svc} zoneId={zoneId} zoneName={zoneName} existing={editing === 'new' ? undefined : editing}
            onClose={() => setEditing(undefined)} onDone={() => { setSelected([]); reload(); }} />
        )}
        {zone.data && <ExpandableSection headerText="Raw hosted zone" variant="container"><JsonCode value={zone.data} /></ExpandableSection>}
      </SpaceBetween>
    </ContentLayout>
  );
}

function RecordModal({ svc, zoneId, zoneName, existing, onClose, onDone }: { svc: Svc; zoneId: string; zoneName: string; existing?: RecordSet; onClose(): void; onDone(): void }) {
  const apex = zoneName.replace(/\.$/, '');
  const existingName = existing ? decodeName(existing.Name) : '';
  const [sub, setSub] = useState(existing ? (existingName === zoneName ? '' : existingName.slice(0, -(zoneName.length + 1))) : '');
  const [type, setType] = useState<string>(existing?.Type ?? 'A');
  const [alias, setAlias] = useState(Boolean(existing?.AliasTarget));
  const [values, setValues] = useState((existing?.ResourceRecords ?? []).map((v) => v.Value).join('\n'));
  const [ttl, setTtl] = useState(String(existing?.TTL ?? 300));
  const [aliasZone, setAliasZone] = useState(existing?.AliasTarget?.HostedZoneId ?? zoneId);
  const [aliasName, setAliasName] = useState(existing?.AliasTarget ? displayName(existing.AliasTarget.DNSName) : '');
  const [evaluate, setEvaluate] = useState(existing?.AliasTarget?.EvaluateTargetHealth ?? false);
  const lines = values.split('\n').map((v) => v.trim()).filter(Boolean);
  const ttlNum = Number(ttl);
  const ttlError = !alias && (!/^\d+$/.test(ttl) || ttlNum > 2147483647) ? 'Enter a whole number of seconds.' : undefined;
  const subError = sub && !/^[a-zA-Z0-9_*.-]+$/.test(sub) ? 'Letters, numbers, -, _, * and . only.' : undefined;
  const single = type === 'CNAME' || type === 'SOA';
  const valuesError = !alias && single && lines.length > 1 ? `A ${type} record can have only one value.` : undefined;
  const canAlias = ALIAS_TYPES.has(type);
  const useAlias = alias && canAlias;
  const name = fullRecordName(sub, zoneName);
  const ready = useAlias ? Boolean(aliasName && aliasZone) : lines.length > 0 && !ttlError && !valuesError;
  return (
    <FormModal title={existing ? 'Edit record' : 'Create record'} submitLabel={existing ? 'Save' : 'Create record'} size="large" onClose={onClose}
      disabled={!ready || Boolean(subError)}
      description={existing ? 'Saves with an UPSERT change. To change the name or type, create a new record and delete this one.' : 'Creates or replaces the record with an UPSERT change.'}
      onSubmit={async () => {
        const base: RecordSet = existing ? { ...existing } : { Name: name, Type: type };
        delete base.TTL; delete base.ResourceRecords; delete base.AliasTarget;
        const rrset: RecordSet = useAlias
          ? { ...base, AliasTarget: { HostedZoneId: bareId(aliasZone.trim()), DNSName: aliasName.trim(), EvaluateTargetHealth: evaluate } }
          : { ...base, TTL: ttlNum, ResourceRecords: lines.map((Value) => ({ Value })) };
        await svc.write('ChangeResourceRecordSets', { HostedZoneId: zoneId, ChangeBatch: { Changes: [{ Action: 'UPSERT', ResourceRecordSet: rrset }] } },
          `${existing ? 'Saved' : 'Created'} record ${displayName(rrset.Name)} (${rrset.Type})`);
        onDone();
      }}>
      <SpaceBetween size="m" direction="horizontal">
        <FormField label="Record name" description={`Leave blank for the apex. Use * for a wildcard.`} errorText={subError}>
          <SpaceBetween direction="horizontal" size="xs" alignItems="center">
            <Input value={sub} onChange={(e) => setSub(e.detail.value.trim())} disabled={Boolean(existing)} placeholder="subdomain" autoFocus={!existing} />
            <Box>.{apex}</Box>
          </SpaceBetween>
        </FormField>
        <FormField label="Record type">
          <Select disabled={Boolean(existing)} selectedOption={{ value: type, label: type }} options={RECORD_TYPES.map((t) => ({ value: t, label: t }))} onChange={(e) => setType(e.detail.selectedOption.value!)} />
        </FormField>
      </SpaceBetween>
      {canAlias && <Toggle checked={alias} onChange={(e) => setAlias(e.detail.checked)} description="Route traffic to another record in Route 53 instead of fixed values.">Alias</Toggle>}
      {useAlias ? (
        <>
          <FormField label="Route traffic to" description="DNS name of the target, such as another record in this zone.">
            <Input value={aliasName} onChange={(e) => setAliasName(e.detail.value)} placeholder={`www.${apex}`} />
          </FormField>
          <FormField label="Target hosted zone ID" description="Defaults to this hosted zone.">
            <Input value={aliasZone} onChange={(e) => setAliasZone(e.detail.value)} />
          </FormField>
          <Checkbox checked={evaluate} onChange={(e) => setEvaluate(e.detail.checked)}>Evaluate target health</Checkbox>
        </>
      ) : (
        <>
          <FormField label="Value" description={RECORD_HINTS[type]} errorText={valuesError} stretch>
            <div className="es-json-editor"><Textarea value={values} onChange={(e) => setValues(e.detail.value)} rows={4} spellcheck={false} ariaLabel="Record values" /></div>
          </FormField>
          <FormField label="TTL (seconds)" errorText={ttlError} description="Recommended values: 60 to 172800 (two days).">
            <SpaceBetween direction="horizontal" size="xs">
              <Input type="number" value={ttl} onChange={(e) => setTtl(e.detail.value)} inputMode="numeric" />
              {[['1m', '60'], ['5m', '300'], ['1h', '3600'], ['1d', '86400']].map(([l, v]) => <Button key={l} formAction="none" onClick={() => setTtl(v)}>{l}</Button>)}
            </SpaceBetween>
          </FormField>
        </>
      )}
      {existing && routingPolicy(existing) !== 'Simple' && <Alert type="info">This record uses {routingPolicy(existing).toLowerCase()} routing. Its routing settings are kept as they are.</Alert>}
    </FormModal>
  );
}

const HC_TYPES = ['HTTP', 'HTTPS', 'HTTP_STR_MATCH', 'HTTPS_STR_MATCH', 'TCP'];

function HealthChecks({ instance }: { instance: Instance }) {
  const svc = useService(instance, 'route-53');
  const { readAll, write, readOnly } = svc;
  const checks = useAsync(() => readAll<HealthCheck>('ListHealthChecks', {}, 'HealthChecks', 'Marker', 'NextMarker'), [readAll]);
  const [selected, setSelected] = useState<HealthCheck[]>([]);
  const [creating, setCreating] = useState(false);
  const [confirmNode, confirm] = useConfirm();
  const hc = selected[0];
  return (
    <>
      {confirmNode}
      <ResourceTable<HealthCheck>
        variant="container" title="Health checks" items={checks.data} loading={checks.loading} error={checks.error} onRefresh={checks.reload}
        description="Health check configuration only. The emulator doesn't probe endpoints."
        trackBy="Id" selectionType="single" selectedItems={selected} onSelectionChange={setSelected}
        filterPlaceholder="Find health checks" emptyTitle="No health checks"
        emptyAction={<Button disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create health check</Button>}
        actions={
          <>
            <ButtonDropdown disabled={readOnly || !hc} disabledReason={readOnly ? READ_ONLY_HINT : undefined} items={[{ id: 'delete', text: 'Delete' }]} onItemClick={() => confirm({
              title: `Delete health check ${hc.Id}?`, body: 'Records that use this health check stop failing over.',
              onConfirm: async () => { await write('DeleteHealthCheck', { HealthCheckId: hc.Id }, 'Deleted health check'); setSelected([]); checks.reload(); },
            })}>Actions</ButtonDropdown>
            <Button variant="primary" disabled={readOnly} disabledReason={READ_ONLY_HINT} onClick={() => setCreating(true)}>Create health check</Button>
          </>
        }
        columns={[
          { id: 'id', header: 'ID', cell: (c) => <span className="es-mono">{c.Id}</span> },
          { id: 'type', header: 'Type', cell: (c) => c.HealthCheckConfig.Type },
          { id: 'endpoint', header: 'Endpoint', cell: (c) => <span className="es-mono">{healthCheckEndpoint(c.HealthCheckConfig)}</span> },
          { id: 'interval', header: 'Interval', cell: (c) => `${c.HealthCheckConfig.RequestInterval ?? 30} s` },
          { id: 'threshold', header: 'Failure threshold', cell: (c) => c.HealthCheckConfig.FailureThreshold ?? 3 },
          { id: 'disabled', header: 'Status', cell: (c) => (c.HealthCheckConfig.Disabled ? 'Disabled' : 'Enabled') },
        ]}
      />
      {creating && <CreateHealthCheckModal svc={svc} onClose={() => setCreating(false)} onDone={checks.reload} />}
    </>
  );
}

function CreateHealthCheckModal({ svc, onClose, onDone }: { svc: Svc; onClose(): void; onDone(): void }) {
  const [type, setType] = useState('HTTPS');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('443');
  const [path, setPath] = useState('/');
  const [search, setSearch] = useState('');
  const isIp = /^[\d.]+$|:/.test(host);
  const http = type !== 'TCP';
  const portError = !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535 ? 'Enter a port from 1 to 65535.' : undefined;
  return (
    <FormModal title="Create health check" submitLabel="Create health check" onClose={onClose}
      disabled={!host || Boolean(portError) || (type.endsWith('STR_MATCH') && !search)}
      onSubmit={async () => {
        await svc.write('CreateHealthCheck', {
          CallerReference: `emulator-console-${Date.now()}`,
          HealthCheckConfig: {
            Type: type, Port: Number(port), ...(isIp ? { IPAddress: host } : { FullyQualifiedDomainName: host }),
            ...(http ? { ResourcePath: path || '/' } : {}), ...(type.endsWith('STR_MATCH') ? { SearchString: search } : {}),
          },
        }, 'Created health check');
        onDone();
      }}>
      <FormField label="Protocol">
        <Select selectedOption={{ value: type, label: type }} options={HC_TYPES.map((t) => ({ value: t, label: t }))} onChange={(e) => {
          const t = e.detail.selectedOption.value!;
          setType(t);
          setPort(t.startsWith('HTTPS') ? '443' : t === 'TCP' ? port : '80');
        }} />
      </FormField>
      <FormField label="Domain name or IP address"><Input value={host} onChange={(e) => setHost(e.detail.value.trim())} placeholder="example.com" autoFocus /></FormField>
      <FormField label="Port" errorText={portError}><Input type="number" value={port} onChange={(e) => setPort(e.detail.value)} /></FormField>
      {http && <FormField label="Path"><Input value={path} onChange={(e) => setPath(e.detail.value)} /></FormField>}
      {type.endsWith('STR_MATCH') && <FormField label="Search string" description="Healthy when the response body contains this text."><Input value={search} onChange={(e) => setSearch(e.detail.value)} /></FormField>}
    </FormModal>
  );
}
