import { useMemo } from 'react';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import type { InstanceInfo } from '../../../src/shared/types';
import { useLocalStorage } from '../lib/hooks';

export type WindowId = 'all' | 'epoch' | '15m' | '1h';
export type ScopeId = 'instance' | 'all';

const WINDOW_LABELS: Record<WindowId, string> = {
  all: 'All time',
  epoch: 'Since the emulator last started',
  '15m': 'Last 15 minutes',
  '1h': 'Last hour',
};

export function windowSince(w: WindowId, instance?: InstanceInfo): string | undefined {
  if (w === 'epoch') return instance?.epochStartedAt;
  if (w === '15m') return new Date(Date.now() - 15 * 60_000).toISOString();
  if (w === '1h') return new Date(Date.now() - 60 * 60_000).toISOString();
  return undefined;
}

/** Shared time-window + emulator-scope selection for report pages (persisted per page). */
export function useReportWindow(key: string) {
  const [win, setWin] = useLocalStorage<WindowId>(`emulator-console.${key}.window`, 'epoch');
  const [scope, setScope] = useLocalStorage<ScopeId>(`emulator-console.${key}.scope`, 'instance');
  return { win, setWin, scope, setScope };
}

export function WindowControls({ win, setWin, scope, setScope, instance }: {
  win: WindowId; setWin(w: WindowId): void; scope: ScopeId; setScope(s: ScopeId): void; instance?: InstanceInfo;
}) {
  const windowOptions = useMemo(() => (Object.keys(WINDOW_LABELS) as WindowId[]).map((id) => ({ value: id, label: WINDOW_LABELS[id] })), []);
  const scopeLabel = (s: ScopeId) => (s === 'instance' ? `Only ${instance?.label ?? 'this emulator'}` : 'All emulators');
  return (
    <SpaceBetween direction="horizontal" size="xs">
      <Select
        ariaLabel="Time window"
        selectedOption={{ value: win, label: WINDOW_LABELS[win] }}
        options={windowOptions}
        onChange={(e) => setWin(e.detail.selectedOption.value as WindowId)}
      />
      <Select
        ariaLabel="Emulator scope"
        selectedOption={{ value: scope, label: scopeLabel(scope) }}
        options={[{ value: 'instance', label: scopeLabel('instance') }, { value: 'all', label: scopeLabel('all') }]}
        onChange={(e) => setScope(e.detail.selectedOption.value as ScopeId)}
      />
    </SpaceBetween>
  );
}
