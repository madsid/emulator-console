import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import AppLayout, { type AppLayoutProps } from '@cloudscape-design/components/app-layout';
import TopNavigation from '@cloudscape-design/components/top-navigation';
import SideNavigation, { type SideNavigationProps } from '@cloudscape-design/components/side-navigation';
import Flashbar from '@cloudscape-design/components/flashbar';
import Badge from '@cloudscape-design/components/badge';
import { applyMode, applyDensity, Mode, Density } from '@cloudscape-design/global-styles';
import { useApp } from '../lib/app-context';
import { useLocalStorage } from '../lib/hooks';
import { PROJECT_URL } from '../../../src/shared/constants';
import { KeyboardShortcuts } from './KeyboardShortcuts';
import { ServiceSearch } from './ServiceSearch';
import Icon from '@cloudscape-design/components/icon';
import { useFavorites, useRecentServices } from '../console/recents';
import logo from '../logo.svg';

const STATUS_ICON = { running: 'status-positive', starting: 'status-pending', unreachable: 'status-warning', stopped: 'status-stopped' } as const;

export function Layout({ children, navigation, splitPanel, splitPanelOpen, onSplitPanelToggle, splitPanelSize, onSplitPanelResize, contentType = 'default' }: {
  children: ReactNode;
  /** Replaces the global side navigation, e.g. with a service's own navigation. */
  navigation?: ReactNode;
  splitPanel?: ReactNode;
  splitPanelOpen?: boolean;
  onSplitPanelToggle?(open: boolean): void;
  splitPanelSize?: number;
  onSplitPanelResize?(size: number): void;
  contentType?: AppLayoutProps.ContentType;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { instances, instance, setInstanceId, settings, connected, notices, info, catalog } = useApp();
  const [mode, setMode] = useLocalStorage<'light' | 'dark' | 'system'>('emulator-console.mode', 'system');
  const [compact, setCompact] = useLocalStorage('emulator-console.compact', false);
  const [navOpen, setNavOpen] = useLocalStorage('emulator-console.nav', true);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => applyMode(mode === 'dark' || (mode === 'system' && media.matches) ? Mode.Dark : Mode.Light);
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [mode]);
  useEffect(() => { applyDensity(compact ? Density.Compact : Density.Comfortable); }, [compact]);

  const follow = (e: CustomEvent<{ href: string; external?: boolean }>) => {
    if (e.detail.external) return;
    e.preventDefault();
    navigate(e.detail.href);
  };

  const running = instances.filter((i) => i.status === 'running').length;
  const [favorites] = useFavorites();
  const recent = useRecentServices();
  const titleOf = (id: string) => catalog?.services.find((s) => s.id === id)?.title ?? id;
  const pinned = [...favorites, ...recent.filter((r) => !favorites.includes(r))].slice(0, 6);
  const recentNav: SideNavigationProps.ExpandableLinkGroup[] = pinned.length
    ? [{ type: 'expandable-link-group' as const, text: 'Favorites and recent', href: '/services', defaultExpanded: true, items: pinned.map((id) => ({ type: 'link' as const, text: titleOf(id), href: `/services/${id}`, info: favorites.includes(id) ? <Icon name="star-filled" size="small" /> : undefined })) }]
    : [];
  const navItems: SideNavigationProps.Item[] = [
    { type: 'link', text: 'Console home', href: '/' },
    {
      type: 'section-group', title: 'Manage', items: [
        { type: 'link', text: 'All services', href: '/services' },
        ...recentNav,
        { type: 'link', text: 'API explorer', href: '/explorer' },
      ],
    },
    {
      type: 'section-group', title: 'Observe', items: [
        { type: 'link', text: 'Request log', href: '/calls' },
        { type: 'link', text: 'Readiness', href: '/readiness' },
        { type: 'link', text: 'Usage & cost', href: '/usage' },
      ],
    },
    { type: 'divider' },
    { type: 'link', text: 'Emulators', href: '/instances', info: <Badge color={running ? 'green' : 'grey'}>{running}</Badge> },
    { type: 'link', text: 'Get started', href: '/learn' },
    { type: 'link', text: 'Settings', href: '/settings' },
    { type: 'divider' },
    { type: 'link', text: 'Documentation', href: `${PROJECT_URL}#readme`, external: true },
  ];

  const activeHref = (() => {
    const p = location.pathname;
    if (p.startsWith('/services')) return '/services';
    for (const href of ['/calls', '/readiness', '/usage', '/explorer', '/instances', '/learn', '/settings']) if (p.startsWith(href)) return href;
    return '/';
  })();

  const selectorText = instance ? instance.label : 'No emulator';

  return (
    <>
      <div id="top-nav" style={{ position: 'sticky', top: 0, zIndex: 1002 }}>
        <TopNavigation
          search={<ServiceSearch />}
          identity={{ href: '/', title: 'Emulator Console', logo: { src: logo, alt: 'Emulator Console' }, onFollow: (e) => { e.preventDefault(); navigate('/'); } }}
          utilities={[
            ...(settings?.readOnly ? [{ type: 'button' as const, text: 'Read-only', iconName: 'lock-private' as const, title: 'Read-only mode: console actions that change state are blocked', onClick: () => navigate('/settings') }] : []),
            ...(!connected ? [{ type: 'button' as const, text: 'Reconnecting…', iconName: 'status-pending' as const, title: 'Lost connection to the Emulator Console server' }] : []),
            {
              type: 'menu-dropdown',
              text: selectorText,
              description: instance ? `${instance.endpoint}${instance.epoch > 1 ? ` · restarted ${instance.restartCount}×` : ''}` : 'Start aws-emulator to begin',
              title: 'Selected emulator',
              iconName: instance ? STATUS_ICON[instance.status] : 'status-stopped',
              items: [
                ...instances.map((i) => ({
                  id: i.id,
                  text: i.label,
                  secondaryText: `${i.endpoint} · ${i.status}`,
                  checked: i.id === instance?.id,
                  itemType: 'checkbox' as const,
                })),
                { id: '__manage', text: 'Manage emulators…' },
              ],
              onItemClick: (e) => (e.detail.id === '__manage' ? navigate('/instances') : setInstanceId(e.detail.id)),
            },
            {
              type: 'menu-dropdown',
              iconName: 'ellipsis',
              ariaLabel: 'Preferences',
              title: 'Preferences',
              items: [
                { id: 'mode', text: 'Theme', items: [
                  { id: 'mode:system', text: 'Match system', itemType: 'checkbox', checked: mode === 'system' },
                  { id: 'mode:light', text: 'Light', itemType: 'checkbox', checked: mode === 'light' },
                  { id: 'mode:dark', text: 'Dark', itemType: 'checkbox', checked: mode === 'dark' },
                ] },
                { id: 'compact', text: 'Compact density', itemType: 'checkbox', checked: compact },
                { id: 'shortcuts', text: 'Keyboard shortcuts' },
                { id: 'about', text: `About Emulator Console ${info?.version ?? ''}`.trim(), href: PROJECT_URL, external: true },
              ],
              onItemClick: (e) => {
                const id = e.detail.id;
                if (id.startsWith('mode:')) setMode(id.slice(5) as 'light' | 'dark' | 'system');
                else if (id === 'compact') setCompact(!compact);
                else if (id === 'shortcuts') setHelpOpen(true);
              },
            },
          ]}
        />
      </div>
      <AppLayout
        headerSelector="#top-nav"
        navigationOpen={navOpen}
        onNavigationChange={(e) => setNavOpen(e.detail.open)}
        navigation={navigation ?? <SideNavigation activeHref={activeHref} items={navItems} onFollow={follow} header={{ text: 'Emulator Console', href: '/' }} />}
        notifications={notices.length ? <Flashbar items={notices} stackItems={notices.length > 2} /> : undefined}
        toolsHide
        contentType={contentType}
        splitPanel={splitPanel}
        splitPanelOpen={splitPanelOpen}
        onSplitPanelToggle={onSplitPanelToggle ? (e) => onSplitPanelToggle(e.detail.open) : undefined}
        splitPanelSize={splitPanelSize}
        onSplitPanelResize={onSplitPanelResize ? (e) => onSplitPanelResize(e.detail.size) : undefined}
        splitPanelPreferences={{ position: 'bottom' }}
        content={children}
      />
      <KeyboardShortcuts open={helpOpen} onClose={() => setHelpOpen(false)} onOpen={() => setHelpOpen(true)} />
    </>
  );
}
