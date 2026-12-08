/**
 * End-to-end: a real AWS Emulator → Emulator Console discovery → recording proxy → request log.
 * Runs only when AWS_EMULATOR_BIN points at an aws-emulator binary.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/server/app';
import { parseIni } from '../src/server/instances';
import { sendWire } from '../src/server/aws/client';
import { serializeRequest } from '../src/server/aws/protocols';

const BIN = process.env.AWS_EMULATOR_BIN;
const run = BIN ? describe : describe.skip;

async function waitFor<T>(fn: () => T | undefined | Promise<T | undefined>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('timed out');
}

run('emulator integration', () => {
  let home: string;
  let emu: ChildProcess;
  let app: App;
  let port: number;

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'emulator-console-it-'));
    emu = spawn(BIN!, ['--telemetry', 'off', '-p', '0'], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    port = await new Promise<number>((resolve, reject) => {
      let buf = '';
      emu.stdout!.on('data', (c) => { buf += c; const m = buf.match(/"endpoint_url":"https:\/\/127\.0\.0\.1:(\d+)"/); if (m) resolve(Number(m[1])); });
      emu.on('exit', (c) => reject(new Error(`emulator exited ${c}`)));
    });
    app = await createApp({ host: '127.0.0.1', port: 0, emulatorHome: path.join(home, '.aws', 'emulator'), dataDir: path.join(home, 'emulator-console'), memoryStore: true, allowOtherUsers: true });
  });

  afterAll(async () => {
    await app?.close();
    emu?.kill('SIGTERM');
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('discovers the emulator and records calls through the proxy', async () => {
    const inst = await waitFor(() => app.registry.list().find((i) => i.status === 'running' && i.proxyEndpoint));
    expect(inst.emulatorPort).toBe(port);
    const dir = path.join(home, '.aws', 'emulator', String(port));
    const c = parseIni(fs.readFileSync(path.join(dir, 'emulator_credentials'), 'utf8')).default;
    const credentials = { accessKeyId: c.aws_access_key_id, secretAccessKey: c.aws_secret_access_key };
    const model = app.catalog.model('sqs')!;
    const res = await sendWire({ endpoint: inst.proxyEndpoint!, region: 'us-east-1', credentials }, 'sqs', serializeRequest(model, 'CreateQueue', { QueueName: 'it-queue' }));
    expect(res.status).toBe(200);
    const missing = await sendWire({ endpoint: inst.proxyEndpoint!, region: 'us-east-1', credentials }, 'sqs', serializeRequest(model, 'GetQueueUrl', { QueueName: 'nope' }));
    expect(missing.status).toBe(400);
    const calls = await waitFor(() => { const l = app.store.list({ instanceId: inst.id }); return l.length >= 2 ? l : undefined; });
    expect(calls.map((x) => x.operation)).toEqual(['GetQueueUrl', 'CreateQueue']);
    expect(calls[0].errorCode).toMatch(/NonExistentQueue|QueueDoesNotExist/);
  });

  it('counts created resources but not built-in ones', async () => {
    const inst = app.registry.list()[0];
    const snap = await waitFor(async () => {
      const s = await app.inventory.fullScan(inst.id);
      return s?.services.find((x) => x.service === 'sqs' && x.total === 1) ? s : undefined;
    });
    expect(snap.services.filter((s) => s.total > 0).map((s) => s.service)).toEqual(['sqs']);
  });

  it('rejects non-loopback Host headers', async () => {
    const r = await app.fastify.inject({ method: 'GET', url: '/api/instances', headers: { host: 'evil.example' } });
    expect(r.statusCode).toBe(403);
    const ok = await app.fastify.inject({ method: 'GET', url: '/api/instances', headers: { host: '127.0.0.1' } });
    expect(ok.statusCode).toBe(200);
  });

  it('enforces read-only mode for console writes', async () => {
    const inst = app.registry.list()[0];
    app.settings.update({ readOnly: true });
    const r = await app.fastify.inject({ method: 'POST', url: `/api/instances/${inst.id}/invoke`, headers: { host: '127.0.0.1', 'content-type': 'application/json' }, payload: { service: 'sqs', operation: 'CreateQueue', input: { QueueName: 'x' } } });
    expect(r.statusCode).toBe(403);
    const read = await app.fastify.inject({ method: 'POST', url: `/api/instances/${inst.id}/invoke`, headers: { host: '127.0.0.1', 'content-type': 'application/json' }, payload: { service: 'sqs', operation: 'ListQueues', input: {} } });
    expect(read.json().ok).toBe(true);
    app.settings.update({ readOnly: false });
  });
});
