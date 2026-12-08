import { useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Select from '@cloudscape-design/components/select';
import { CATEGORIES, OTHER, categoryOf } from '../console/categories';
import { useFavorites } from '../console/recents';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Badge from '@cloudscape-design/components/badge';
import Button from '@cloudscape-design/components/button';
import CollectionPreferences from '@cloudscape-design/components/collection-preferences';
import Header from '@cloudscape-design/components/header';
import Link from '@cloudscape-design/components/link';
import Pagination from '@cloudscape-design/components/pagination';
import ProgressBar from '@cloudscape-design/components/progress-bar';
import SegmentedControl from '@cloudscape-design/components/segmented-control';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table from '@cloudscape-design/components/table';
import TextFilter from '@cloudscape-design/components/text-filter';
import type { CatalogServiceSummary } from '../../../src/shared/types';
import { Layout } from '../components/Layout';
import { EmptyState } from '../components/common';
import { useApp, useInventory } from '../lib/app-context';
import { useLocalStorage } from '../lib/hooks';
import { formatNumber, relativeTime } from '../lib/format';
import { DEDICATED_VIEWS } from '../services/registry';

interface Row extends CatalogServiceSummary {
  resources: number | null;
  implemented: number;
  passRate: number | null;
  category: { id: string; title: string };
  dedicated: boolean;
}

const COLUMNS = [
  { id: 'fav', label: 'Favorite' },
  { id: 'title', label: 'Service' },
  { id: 'category', label: 'Category' },
  { id: 'id', label: 'ID' },
  { id: 'resources', label: 'Resources' },
  { id: 'implemented', label: 'Operations implemented' },
  { id: 'pass', label: 'Fidelity tests passing' },
  { id: 'gaps', label: 'Known gaps' },
  { id: 'protocol', label: 'Protocol' },
];

export default function Services() {
  const { catalog, instance } = useApp();
  const { snapshot, loading, rescan } = useInventory(instance?.status === 'running' ? instance.id : undefined);
  const navigate = useNavigate();
  const [prefs, setPrefs] = useLocalStorage<{ visible: string[] }>('emulator-console.services.prefs', { visible: ['fav', 'title', 'category', 'resources', 'implemented', 'pass'] });
  const [params, setParams] = useSearchParams();
  const category = params.get('category') ?? '';
  const [favorites, toggleFavorite] = useFavorites();
  const [show, setShow] = useLocalStorage<'all' | 'resources' | 'dedicated'>('emulator-console.services.show', 'all');

  const rows = useMemo<Row[]>(() => {
    const counts = new Map(snapshot?.services.map((s) => [s.service, s.total]) ?? []);
    return (catalog?.services ?? []).map((s) => {
      const f = s.fidelity;
      const total = f ? f.wirePass + f.wireFail + f.behavioralPass + f.behavioralFail : 0;
      return {
        ...s,
        resources: snapshot ? counts.get(s.id) ?? 0 : null,
        implemented: s.opCount ? (s.opCount - s.stubCount) / s.opCount : 0,
        passRate: total ? (f!.wirePass + f!.behavioralPass) / total : null,
        dedicated: s.id in DEDICATED_VIEWS,
        category: categoryOf(s.id),
      };
    });
  }, [catalog, snapshot]);

  const filtered = useMemo(() => rows.filter((r) => (show === 'resources' ? (r.resources ?? 0) > 0 : show === 'dedicated' ? r.dedicated : true) && (!category || r.category.id === category)), [rows, show, category]);

  const { items, collectionProps, filterProps, paginationProps, filteredItemsCount } = useCollection(filtered, {
    filtering: {
      filteringFunction: (r, text) => {
        const t = text.toLowerCase();
        return r.title.toLowerCase().includes(t) || r.id.includes(t) || r.sdkId.toLowerCase().includes(t);
      },
      empty: <EmptyState title="No services" />,
      noMatch: <EmptyState title="No matching services">Try a different name, for example "queue" or "dynamo".</EmptyState>,
    },
    sorting: { defaultState: { sortingColumn: { sortingField: 'resources' }, isDescending: true } },
    pagination: { pageSize: 50 },
  });

  const open = (id: string) => navigate(`/services/${id}`);

  return (
    <Layout contentType="table">
      <Table
        {...collectionProps}
        variant="full-page"
        stickyHeader
        items={items}
        trackBy="id"
        loading={!catalog}
        loadingText="Loading catalog"
        onRowClick={(e) => open(e.detail.item.id)}
        header={
          <Header
            variant="awsui-h1-sticky"
            counter={`(${filteredItemsCount ?? filtered.length})`}
            description={snapshot
              ? `Every service the emulator serves. Resource counts are for ${instance?.label}, scanned ${relativeTime(snapshot.scannedAt)}; built-in resources are excluded.`
              : 'Every service the emulator serves, generated from the same API models as the AWS SDKs.'}
            actions={<Button iconName="refresh" loading={loading} disabled={!instance || instance.status !== 'running'} onClick={() => void rescan()}>Rescan resources</Button>}
          >
            Services
          </Header>
        }
        filter={
          <SpaceBetween direction="horizontal" size="s" alignItems="center">
            <div data-shortcut-filter style={{ minWidth: 280 }}>
              <TextFilter {...filterProps} filteringPlaceholder="Find a service" filteringAriaLabel="Find a service" countText={`${filteredItemsCount ?? 0} matches`} />
            </div>
            <SegmentedControl
              selectedId={show}
              onChange={(e) => setShow(e.detail.selectedId as typeof show)}
              label="Show"
              options={[{ id: 'all', text: 'All' }, { id: 'resources', text: 'With resources' }, { id: 'dedicated', text: 'Rich views' }]}
            />
            <div style={{ minWidth: 240 }}>
              <Select
                ariaLabel="Category"
                selectedOption={{ value: category, label: category ? ([...CATEGORIES, OTHER].find((c) => c.id === category)?.title ?? category) : 'All categories' }}
                options={[{ value: '', label: 'All categories' }, ...[...CATEGORIES, OTHER].map((c) => ({ value: c.id, label: c.title }))]}
                onChange={(e) => setParams((p) => { const n = new URLSearchParams(p); if (e.detail.selectedOption.value) n.set('category', e.detail.selectedOption.value); else n.delete('category'); return n; }, { replace: true })}
              />
            </div>
          </SpaceBetween>
        }
        pagination={<Pagination {...paginationProps} />}
        columnDisplay={prefs.visible.map((id) => ({ id, visible: true }))}
        preferences={
          <CollectionPreferences
            title="Preferences"
            confirmLabel="Apply"
            cancelLabel="Cancel"
            preferences={{ contentDisplay: COLUMNS.map((c) => ({ id: c.id, visible: prefs.visible.includes(c.id) })) }}
            onConfirm={(e) => setPrefs({ visible: (e.detail.contentDisplay ?? []).filter((c) => c.visible).map((c) => c.id) })}
            contentDisplayPreference={{ title: 'Columns', options: COLUMNS.map((c) => ({ id: c.id, label: c.label, alwaysVisible: c.id === 'title' })) }}
          />
        }
        columnDefinitions={[
          {
            id: 'fav', header: '', width: 52, cell: (r) => (
              <Button variant="icon" iconName={favorites.includes(r.id) ? 'star-filled' : 'star'} ariaLabel={favorites.includes(r.id) ? `Remove ${r.title} from favorites` : `Add ${r.title} to favorites`} onClick={() => toggleFavorite(r.id)} />
            ),
          },
          { id: 'category', header: 'Category', sortingComparator: (a, b) => a.category.title.localeCompare(b.category.title), cell: (r) => r.category.title },
          {
            id: 'title', header: 'Service', sortingField: 'title', cell: (r) => (
              <SpaceBetween direction="horizontal" size="xs">
                <Link href={`/services/${r.id}`} onFollow={(e) => { e.preventDefault(); open(r.id); }}>{r.title}</Link>
                {r.dedicated && <Badge color="grey">Rich view</Badge>}
              </SpaceBetween>
            ),
          },
          { id: 'id', header: 'ID', sortingField: 'id', cell: (r) => <span className="es-mono">{r.id}</span> },
          { id: 'resources', header: 'Resources', sortingField: 'resources', cell: (r) => (r.resources === null ? '—' : r.resources ? <b>{formatNumber(r.resources)}</b> : '0'), width: 120 },
          {
            id: 'implemented', header: 'Operations implemented', sortingField: 'implemented', minWidth: 200, cell: (r) => (
              <ProgressBar value={Math.round(r.implemented * 100)} additionalInfo={`${r.opCount - r.stubCount} of ${r.opCount}`} ariaLabel={`${r.title} operations implemented`} />
            ),
          },
          { id: 'pass', header: 'Fidelity tests passing', sortingField: 'passRate', cell: (r) => (r.passRate === null ? '—' : `${Math.round(r.passRate * 100)}%`), width: 170 },
          { id: 'gaps', header: 'Known gaps', sortingField: 'gapCount', cell: (r) => formatNumber(r.gapCount), width: 120 },
          { id: 'protocol', header: 'Protocol', sortingField: 'protocol', cell: (r) => r.protocol },
        ]}
      />
    </Layout>
  );
}
