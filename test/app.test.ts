/**
 * Console + proxy behavior against a fake upstream (no emulator binary needed).
 * Everything listens on 127.0.0.1 with ephemeral ports.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/server/app';
import { readProxyState } from '../src/server/proxy-state';

async function waitFor<T>(fn: () => T | undefined | Promise<T | undefined>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

describe('console and proxy', () => {
  let tmp: string;
  let app: App;
  let upstream: http.Server;
  let upstreamPort: number;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'emulator-console-app-'));
    fs.mkdirSync(path.join(tmp, 'data'), { mode: 0o755 });
    fs.chmodSync(path.join(tmp, 'data'), 0o755);
    upstream = http.createServer((req, res) => {
      if (req.url === '/broken') {
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
        res.write('{"partial":');
        setTimeout(() => res.destroy(), 50);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    upstreamPort = (upstream.address() as AddressInfo).port;
    app = await createApp({
      host: '127.0.0.1', port: 0, emulatorHome: path.join(tmp, 'emulator'), dataDir: path.join(tmp, 'data'), allowOtherUsers: true,
    });
  });

  afterAll(async () => {
    await app?.close();
    await new Promise((r) => upstream?.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('makes the data dir and database owner-only', () => {
    if (process.platform === 'win32') return;
    expect(fs.statSync(path.join(tmp, 'data')).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(tmp, 'data', 'traces.db')).mode & 0o777).toBe(0o600);
  });

  it('ignores non-numeric paging parameters', async () => {
    const r = await app.fastify.inject({ method: 'GET', url: '/api/calls?limit=abc&beforeId=x&epoch=NaN', headers: { host: '127.0.0.1' } });
    expect(r.statusCode).toBe(200);
    const e = await app.fastify.inject({ method: 'GET', url: '/api/export/calls?limit=lots', headers: { host: '127.0.0.1' } });
    expect(e.statusCode).toBe(200);
  });

  it('records the bound proxy endpoint and does not hang when the upstream dies mid-response', async () => {
    const info = app.registry.addManual({ label: 'fake', endpoint: `http://127.0.0.1:${upstreamPort}`, auth: 'none' });
    const inst = await waitFor(() => app.registry.info(info.id)?.proxyEndpoint ? app.registry.info(info.id) : undefined);
    const state = readProxyState(path.join(tmp, 'data'))!;
    expect(state.pid).toBe(process.pid);
    expect(state.proxies.find((p) => p.instanceId === info.id)?.endpoint).toBe(inst!.proxyEndpoint);
    if (process.platform !== 'win32') expect(fs.statSync(path.join(tmp, 'data', 'proxies.json')).mode & 0o777).toBe(0o600);

    const ok = await fetch(`${inst!.proxyEndpoint}/fine`);
    expect(await ok.json()).toEqual({ ok: true });

    const outcome = await Promise.race([
      fetch(`${inst!.proxyEndpoint}/broken`).then((r) => r.text()).then(() => 'completed', () => 'errored'),
      new Promise((r) => setTimeout(() => r('hung'), 3000)),
    ]);
    expect(outcome).toBe('errored');
    const calls = await waitFor(() => { const l = app.store.list({ instanceId: info.id }); return l.length >= 2 ? l : undefined; });
    expect(calls[0].errorCode).toBe('UpstreamAborted');
  });

  it('lets a stale emulator directory be dismissed and keeps it hidden', async () => {
    const dir = path.join(tmp, 'emulator', '1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config'), '[default]\nregion = us-east-1\nendpoint_url = https://127.0.0.1:1\n');
    await waitFor(() => app.registry.get('p1'));
    const r = await app.fastify.inject({ method: 'DELETE', url: '/api/instances/p1', headers: { host: '127.0.0.1' } });
    expect(r.statusCode).toBe(204);
    await app.registry.scan();
    expect(app.registry.get('p1')).toBeUndefined();
  });
});
