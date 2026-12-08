import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Autosuggest, { type AutosuggestProps } from '@cloudscape-design/components/autosuggest';
import { useApp } from '../lib/app-context';
import { categoryOf, POPULAR } from '../console/categories';
import { useRecentServices } from '../console/recents';

const PAGES = [
  { href: '/calls', label: 'Request log', description: 'Every call your code made' },
  { href: '/readiness', label: 'Readiness', description: 'Which operations the emulator supports for your app' },
  { href: '/usage', label: 'Usage & cost', description: 'Estimated AWS cost of your traffic' },
  { href: '/explorer', label: 'API explorer', description: 'Call any operation' },
  { href: '/instances', label: 'Emulators', description: 'Running emulators and endpoints' },
  { href: '/settings', label: 'Settings', description: 'Read-only mode, log retention' },
];

/** Top navigation search: jump to any service or console page, like the AWS console search bar. */
export function ServiceSearch() {
  const navigate = useNavigate();
  const { catalog } = useApp();
  const recent = useRecentServices();
  const [value, setValue] = useState('');

  const options = useMemo<AutosuggestProps.Options>(() => {
    const services = [...(catalog?.services ?? [])];
    const rank = (id: string) => { const r = recent.indexOf(id); if (r >= 0) return r; const p = POPULAR.indexOf(id); return p >= 0 ? 100 + p : 1000; };
    services.sort((a, b) => rank(a.id) - rank(b.id) || a.title.localeCompare(b.title));
    return [
      {
        label: 'Services',
        options: services.map((s) => ({
          value: `/services/${s.id}`,
          label: s.title,
          description: s.sdkId !== s.title ? s.sdkId : undefined,
          tags: [categoryOf(s.id).title],
          filteringTags: [s.id, s.sdkId, s.signingName ?? '', s.endpointPrefix ?? ''],
        })),
      },
      { label: 'Console', options: PAGES.map((p) => ({ value: p.href, label: p.label, description: p.description })) },
    ];
  }, [catalog, recent]);

  return (
    <Autosuggest
      value={value}
      onChange={(e) => setValue(e.detail.value)}
      onSelect={(e) => { if (e.detail.value.startsWith('/')) { navigate(e.detail.value); setValue(''); } }}
      options={options}
      placeholder="Search services, for example S3 or lambda"
      ariaLabel="Search services"
      enteredTextLabel={(v) => `Search for "${v}"`}
      empty="No matching services"
      filteringType="auto"
      virtualScroll
      expandToViewport
    />
  );
}
