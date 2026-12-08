import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

/**
 * The console records the proxy endpoints it actually bound in
 * <dataDir>/proxies.json so `emulator-console env` and the MCP server never have to
 * guess a port (the preferred port may be busy, or beyond 65535).
 */
export interface ProxyEntry {
  instanceId: string;
  emulatorPort?: number;
  emulatorEndpoint: string;
  endpoint: string;
  host: string;
  port: number;
}

export interface ProxyState {
  pid: number;
  updatedAt: string;
  proxies: ProxyEntry[];
}

export const PROXY_STATE_FILE = 'proxies.json';

export function proxyStatePath(dir: string): string {
  return path.join(dir, PROXY_STATE_FILE);
}

/** Atomic, owner-only write. */
export function writeProxyState(dir: string, proxies: ProxyEntry[]) {
  const file = proxyStatePath(dir);
  const tmp = `${file}.${process.pid}.tmp`;
  const state: ProxyState = { pid: process.pid, updatedAt: new Date().toISOString(), proxies };
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

/** Removes the state file if this process wrote it. */
export function removeProxyState(dir: string) {
  const file = proxyStatePath(dir);
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8')) as ProxyState;
    if (state.pid === process.pid) fs.rmSync(file, { force: true });
  } catch { /* missing or unreadable */ }
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // EPERM: alive but owned by another user, which is not a console we should trust.
    return false;
  }
}

/** The recorded proxies of a console that is still running, or undefined. Never creates the data dir. */
export function readProxyState(dir: string): ProxyState | undefined {
  let state: ProxyState;
  try { state = JSON.parse(fs.readFileSync(proxyStatePath(dir), 'utf8')) as ProxyState; } catch { return undefined; }
  if (!state || !Array.isArray(state.proxies) || !pidAlive(state.pid)) return undefined;
  return state;
}

export function portOpen(host: string, port: number, timeoutMs = 750): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (ok: boolean) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** Recorded proxies that accept connections right now. */
export async function liveProxies(dir: string): Promise<ProxyEntry[]> {
  const state = readProxyState(dir);
  if (!state) return [];
  const checks = await Promise.all(state.proxies.map(async (p) => ((await portOpen(p.host, p.port)) ? p : undefined)));
  return checks.filter((p): p is ProxyEntry => Boolean(p));
}
