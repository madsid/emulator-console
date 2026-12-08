import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FlashbarProps } from '@cloudscape-design/components/flashbar';
import type { AppInfo, CallSummary, CatalogIndex, InstanceInfo, InventorySnapshot, LiveEvent, Settings } from '../../../src/shared/types';
import { api } from './api';

type Notice = FlashbarProps.MessageDefinition & { id: string };
type CallListener = (call: CallSummary) => void;

interface AppState {
  info?: AppInfo;
  catalog?: CatalogIndex;
  settings?: Settings;
  instances: InstanceInfo[];
  /** The instance the console is focused on (persisted). */
  instanceId?: string;
  instance?: InstanceInfo;
  setInstanceId(id: string): void;
  inventory: Record<string, InventorySnapshot | undefined>;
  connected: boolean;
  notices: Notice[];
  notify(n: Omit<Notice, 'id' | 'onDismiss' | 'dismissible'> & { id?: string; autoDismissMs?: number }): void;
  dismiss(id: string): void;
  onCall(listener: CallListener): () => void;
  updateSettings(patch: Partial<Settings>): Promise<void>;
  refreshInstances(): Promise<void>;
  /** Bumped whenever the request log is cleared. */
  callsVersion: number;
}

const Ctx = createContext<AppState | null>(null);

const STORAGE_KEY = 'emulator-console.instance';

export function AppProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<AppInfo>();
  const [catalog, setCatalog] = useState<CatalogIndex>();
  const [settings, setSettings] = useState<Settings>();
  const [instances, setInstances] = useState<InstanceInfo[]>([]);
  const [instanceId, setInstanceIdState] = useState<string | undefined>(() => localStorage.getItem(STORAGE_KEY) ?? undefined);
  const [inventory, setInventory] = useState<Record<string, InventorySnapshot | undefined>>({});
  const [connected, setConnected] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [callsVersion, setCallsVersion] = useState(0);
  const listeners = useRef(new Set<CallListener>());
  const seenRestart = useRef(new Map<string, number>());

  const dismiss = useCallback((id: string) => setNotices((n) => n.filter((x) => x.id !== id)), []);
  const notify = useCallback<AppState['notify']>(({ id, autoDismissMs, ...n }) => {
    const key = id ?? Math.random().toString(36).slice(2);
    setNotices((prev) => [...prev.filter((x) => x.id !== key), { ...n, id: key, dismissible: true, onDismiss: () => dismiss(key) }].slice(-4));
    if (autoDismissMs) setTimeout(() => dismiss(key), autoDismissMs);
  }, [dismiss]);

  const setInstanceId = useCallback((id: string) => {
    localStorage.setItem(STORAGE_KEY, id);
    setInstanceIdState(id);
  }, []);

  useEffect(() => {
    api.info().then(setInfo).catch(() => undefined);
    api.catalog().then(setCatalog).catch(() => undefined);
    api.settings().then(setSettings).catch(() => undefined);
  }, []);

  // Live event stream with reconnect + backoff.
  useEffect(() => {
    let ws: WebSocket | undefined;
    let stopped = false;
    let delay = 500;
    let opened = false;
    let timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/api/live`);
      ws.onopen = () => {
        setConnected(true); delay = 500;
        api.settings().then(setSettings).catch(() => undefined);
        // Calls may have been recorded while we were disconnected: make views reload.
        if (opened) setCallsVersion((v) => v + 1);
        opened = true;
      };
      ws.onclose = () => {
        setConnected(false);
        if (!stopped) timer = setTimeout(connect, (delay = Math.min(delay * 2, 8000)));
      };
      ws.onmessage = (m) => {
        const e = JSON.parse(m.data as string) as LiveEvent;
        switch (e.type) {
          case 'instances': setInstances(e.instances); break;
          case 'call': for (const l of listeners.current) l(e.call); break;
          case 'inventory': setInventory((prev) => ({ ...prev, [e.snapshot.instanceId]: e.snapshot })); break;
          case 'settings': setSettings(e.settings); break;
          case 'calls-cleared': setCallsVersion((v) => v + 1); break;
          case 'instance-restarted': {
            if (seenRestart.current.get(e.instanceId) === e.epoch) break;
            seenRestart.current.set(e.instanceId, e.epoch);
            setInventory((prev) => ({ ...prev, [e.instanceId]: undefined }));
            notify({
              id: `restart-${e.instanceId}`, type: 'info', autoDismissMs: 15000,
              header: 'Emulator restarted',
              content: `Instance ${e.instanceId} came back with new keys and empty state. Earlier calls are marked as stale.`,
            });
            break;
          }
        }
      };
    };
    connect();
    return () => { stopped = true; clearTimeout(timer); ws?.close(); };
  }, [notify]);

  // Focus a sensible instance: the stored one if present, else the first running one.
  useEffect(() => {
    if (instances.length === 0) return;
    if (instanceId && instances.some((i) => i.id === instanceId)) return;
    const next = instances.find((i) => i.status === 'running') ?? instances[0];
    setInstanceIdState(next.id);
  }, [instances, instanceId]);

  const onCall = useCallback((l: CallListener) => {
    listeners.current.add(l);
    return () => { listeners.current.delete(l); };
  }, []);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    setSettings(await api.updateSettings(patch));
  }, []);

  const refreshInstances = useCallback(async () => setInstances(await api.instances()), []);

  const value = useMemo<AppState>(() => ({
    info, catalog, settings, instances, instanceId, instance: instances.find((i) => i.id === instanceId), setInstanceId, inventory, connected,
    notices, notify, dismiss, onCall, updateSettings, refreshInstances, callsVersion,
  }), [info, catalog, settings, instances, instanceId, setInstanceId, inventory, connected, notices, notify, dismiss, onCall, updateSettings, refreshInstances, callsVersion]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

/** Inventory for an instance: live snapshot, fetched on first use. */
export function useInventory(instanceId?: string): { snapshot?: InventorySnapshot; loading: boolean; rescan(): Promise<void> } {
  const { inventory, instance } = useApp();
  const [loading, setLoading] = useState(false);
  const [local, setLocal] = useState<InventorySnapshot | null>();
  const snap = instanceId ? inventory[instanceId] ?? (local?.instanceId === instanceId ? local : undefined) : undefined;
  const running = instance?.id === instanceId ? instance?.status === 'running' : true;
  useEffect(() => {
    if (!instanceId || snap || !running) return;
    let cancelled = false;
    setLoading(true);
    api.inventory(instanceId).then((s) => { if (!cancelled) setLocal(s); }).catch(() => undefined).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [instanceId, snap, running]);
  const rescan = useCallback(async () => {
    if (!instanceId) return;
    setLoading(true);
    try { setLocal(await api.rescan(instanceId)); } finally { setLoading(false); }
  }, [instanceId]);
  return { snapshot: snap ?? undefined, loading, rescan };
}
