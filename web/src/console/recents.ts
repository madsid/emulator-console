// Recently visited and favorite services, kept in localStorage and shared across components.
import { useCallback, useSyncExternalStore } from 'react';

const RECENT_KEY = 'emulator-console.recentServices';
const FAV_KEY = 'emulator-console.favoriteServices';
const listeners = new Set<() => void>();
const cache = new Map<string, { raw: string | null; value: string[] }>();

function readList(key: string): string[] {
  const raw = localStorage.getItem(key);
  const hit = cache.get(key);
  if (hit && hit.raw === raw) return hit.value;
  let value: string[] = [];
  try { const v = raw ? JSON.parse(raw) : []; if (Array.isArray(v)) value = v.filter((x) => typeof x === 'string'); } catch { /* ignore corrupt value */ }
  cache.set(key, { raw, value });
  return value;
}

function writeList(key: string, list: string[]) {
  localStorage.setItem(key, JSON.stringify(list));
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => { if (e.key === RECENT_KEY || e.key === FAV_KEY) l(); };
  window.addEventListener('storage', onStorage);
  return () => { listeners.delete(l); window.removeEventListener('storage', onStorage); };
}

export function recordServiceVisit(id: string) {
  const list = readList(RECENT_KEY);
  if (list[0] === id) return;
  writeList(RECENT_KEY, [id, ...list.filter((x) => x !== id)].slice(0, 12));
}

export function useRecentServices(): string[] {
  return useSyncExternalStore(subscribe, () => readList(RECENT_KEY));
}

export function useFavorites(): [string[], (id: string) => void] {
  const favs = useSyncExternalStore(subscribe, () => readList(FAV_KEY));
  const toggle = useCallback((id: string) => {
    const list = readList(FAV_KEY);
    writeList(FAV_KEY, list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  }, []);
  return [favs, toggle];
}
