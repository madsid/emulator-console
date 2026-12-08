import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import type { AppInfo, CallQuery, InvokeRequest, InvokeResult, LiveEvent, ManualInstanceInput, Settings } from '../shared/types.js';
import { cliSnippet, isReadOnlyOperation, isSafeReadOperation } from '../shared/ops.js';
import { Catalog } from './catalog.js';
import { InstanceRegistry } from './instances.js';
import { InventoryManager } from './inventory-manager.js';
import { ProxyManager, isLoopbackHostHeader } from './proxy.js';
import { Recorder } from './recorder.js';
import { SettingsStore } from './settings.js';
import { TraceStore } from './trace-store.js';
import { bugReport, readiness } from './reports.js';
import { callOperation, sendWire } from './aws/client.js';
import { serializeRequest } from './aws/protocols.js';
import { dataDir, emulatorHome, ensurePrivateDir, packageRoot, packageVersion } from './paths.js';
import { restrictToCurrentUser } from './peer-uid.js';
import { envScript } from './env.js';

export interface AppOptions {
  host: string;
  port: number;
  readOnly?: boolean;
  emulatorHome?: string;
  dataDir?: string;
  allowBrowserOrigins?: boolean;
  allowOtherUsers?: boolean;
  memoryStore?: boolean;
  logger?: boolean;
  inventoryPeriodMs?: number;
}

export interface App {
  fastify: FastifyInstance;
  registry: InstanceRegistry;
  store: TraceStore;
  catalog: Catalog;
  settings: SettingsStore;
  inventory: InventoryManager;
  proxies: ProxyManager;
  url: string;
  close(): Promise<void>;
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function parseQuery(q: Record<string, string | undefined>): CallQuery {
  // Non-numeric values are ignored rather than reaching SQL as NaN.
  const num = (v?: string) => {
    if (v === undefined || v === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : undefined;
  };
  return {
    instanceId: q.instanceId || undefined, service: q.service || undefined, operation: q.operation || undefined,
    status: (q.status as CallQuery['status']) || undefined, source: (q.source as CallQuery['source']) || undefined, q: q.q || undefined,
    since: q.since || undefined, beforeId: num(q.beforeId), limit: num(q.limit), epoch: num(q.epoch),
  };
}

function csvEscape(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function createApp(opts: AppOptions): Promise<App> {
  const dir = ensurePrivateDir(opts.dataDir ?? dataDir());
  const settings = new SettingsStore(opts.readOnly ? { readOnly: true } : {}, dir);
  const catalog = new Catalog();
  const store = new TraceStore(dir, { memory: opts.memoryStore });
  const home = opts.emulatorHome ?? emulatorHome();
  const registry = new InstanceRegistry(home, settings, dir);
  const recorder = new Recorder(store, catalog, settings);
  const proxies = new ProxyManager(registry, recorder, catalog, settings, {
    host: opts.host, allowBrowserOrigins: Boolean(opts.allowBrowserOrigins), allowOtherUsers: Boolean(opts.allowOtherUsers), stateDir: dir,
  });
  const inventory = new InventoryManager(catalog, registry, opts.inventoryPeriodMs);

  const fastify = Fastify({ logger: opts.logger ? { level: 'info' } : false, bodyLimit: 20 * 1024 * 1024 });
  if (!opts.allowOtherUsers) {
    restrictToCurrentUser(fastify.server, (uid) => console.warn(`[emulator-console] refused a connection from local user uid=${uid}; start with --allow-other-users to permit.`));
  }
  await fastify.register(fastifyWebsocket);

  // --- Request guards: loopback Host only (DNS rebinding), same-origin for writes and WebSockets (CSRF).
  fastify.addHook('onRequest', async (req, reply) => {
    if (!isLoopbackHostHeader(req.headers.host)) {
      return reply.code(403).send({ error: 'Emulator Console only answers requests addressed to localhost.' });
    }
    const origin = req.headers.origin;
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.headers.upgrade?.toLowerCase() === 'websocket';
    if (unsafe && origin && origin !== `http://${req.headers.host}`) {
      return reply.code(403).send({ error: 'Cross-origin request blocked.' });
    }
    if (req.url.startsWith('/api/') && unsafe && req.headers.upgrade === undefined && req.method !== 'DELETE' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
      return reply.code(415).send({ error: 'Use Content-Type: application/json.' });
    }
  });
  fastify.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'");
    return payload;
  });
  fastify.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    const status = err instanceof HttpError ? err.status : err.statusCode ?? 500;
    if (status >= 500) console.error('[emulator-console]', err);
    reply.code(status).send({ error: err.message });
  });

  // --- Live events
  const sockets = new Set<WebSocket>();
  const broadcast = (e: LiveEvent) => {
    const msg = JSON.stringify(e);
    for (const s of sockets) if (s.readyState === 1) s.send(msg);
  };
  registry.on('change', (instances) => broadcast({ type: 'instances', instances }));
  registry.on('restarted', (instanceId: string, epoch: number) => broadcast({ type: 'instance-restarted', instanceId, epoch }));
  registry.on('added', (id: string) => void proxies.ensure(id));
  registry.on('removed', (id: string) => void proxies.close(id));
  recorder.on('call', (call) => { broadcast({ type: 'call', call }); inventory.onCall(call); });
  inventory.on('snapshot', (snapshot) => broadcast({ type: 'inventory', snapshot }));
  settings.on('change', (s: Settings) => broadcast({ type: 'settings', settings: s }));

  fastify.get('/api/live', { websocket: true }, (socket) => {
    sockets.add(socket);
    socket.send(JSON.stringify({ type: 'instances', instances: registry.list() } satisfies LiveEvent));
    socket.on('close', () => sockets.delete(socket));
  });

  const instance = (id: string) => {
    const i = registry.get(id);
    if (!i) throw new HttpError(404, `No emulator instance "${id}"`);
    return i;
  };

  // --- Meta
  let url = '';
  fastify.get('/api/info', async (): Promise<AppInfo> => ({
    version: packageVersion(),
    catalog: { emulatorVersion: catalog.index.emulatorVersion, generatedAt: catalog.index.generatedAt, services: catalog.services.length, operations: catalog.operationCount },
    dataDir: dir, emulatorHome: home, uiUrl: url,
  }));
  fastify.get('/api/settings', async () => settings.settings);
  fastify.put<{ Body: Partial<Settings> }>('/api/settings', async (req) => settings.update(req.body ?? {}));

  // --- Instances
  fastify.get('/api/instances', async () => registry.list());
  fastify.post<{ Body: ManualInstanceInput }>('/api/instances', async (req) => {
    const b = req.body;
    if (!b?.endpoint || !b?.label) throw new HttpError(400, 'label and endpoint are required');
    if (b.auth === 'static' && (!b.accessKeyId || !b.secretAccessKey)) throw new HttpError(400, 'Static credentials need an access key ID and secret');
    try { return registry.addManual(b); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
  fastify.patch<{ Params: { id: string }; Body: { label?: string } }>('/api/instances/:id', async (req) => {
    instance(req.params.id);
    if (req.body?.label !== undefined) settings.setLabel(req.params.id, String(req.body.label));
    registry.emit('change', registry.list());
    return registry.info(req.params.id);
  });
  fastify.delete<{ Params: { id: string } }>('/api/instances/:id', async (req, reply) => {
    instance(req.params.id);
    if (!registry.dismiss(req.params.id)) throw new HttpError(409, 'This emulator is running. Stop it before removing it from the list.');
    return reply.code(204).send();
  });
  fastify.get<{ Params: { id: string }; Querystring: { shell?: string } }>('/api/instances/:id/env', async (req) => {
    const i = instance(req.params.id);
    const shell = req.query.shell === 'powershell' ? 'powershell' : req.query.shell === 'fish' ? 'fish' : 'posix';
    return { shell, script: envScript(i.info, shell) };
  });
  fastify.get<{ Params: { id: string } }>('/api/instances/:id/stats', async (req) => store.stats(instance(req.params.id).info.id));

  // --- Catalog
  fastify.get('/api/catalog', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return catalog.index;
  });
  fastify.get<{ Params: { service: string } }>('/api/catalog/:service', async (req, reply) => {
    const raw = catalog.rawModel(req.params.service);
    if (!raw) throw new HttpError(404, `Unknown service ${req.params.service}`);
    reply.header('content-type', 'application/json').header('content-encoding', 'gzip').header('cache-control', 'public, max-age=300');
    return reply.send(raw);
  });

  // --- Invoke (model-driven client)
  fastify.post<{ Params: { id: string }; Body: InvokeRequest }>('/api/instances/:id/invoke', async (req): Promise<InvokeResult> => {
    const i = instance(req.params.id);
    const { service, operation, input } = req.body ?? ({} as InvokeRequest);
    const model = catalog.model(service);
    if (!model) throw new HttpError(404, `Unknown service ${service}`);
    const op = model.operations[operation];
    if (!op) throw new HttpError(404, `Unknown operation ${service}.${operation}`);
    if (settings.settings.readOnly && !isSafeReadOperation(operation, op.readonly)) {
      throw new HttpError(403, `Read-only mode is on: ${operation} would change emulator state. Turn read-only mode off in Settings to run it.`);
    }
    const r = await callOperation(i.target, model, operation, (input ?? {}) as Record<string, unknown>);
    const record = req.body.record ?? settings.settings.recordConsoleCalls;
    let callId: number | undefined;
    if (record && r.error?.code !== 'ClientValidationError' && r.error?.code !== 'SerializationError') {
      callId = recorder.recordConsole(i.info.id, i.info.epoch, service, operation, r.request, r.response, r.status, r.durationMs, r.error).id;
    }
    if (r.ok && !isReadOnlyOperation(operation, op.readonly)) inventory.touch(i.info.id, service);
    return {
      ok: r.ok, status: r.status, durationMs: r.durationMs, output: r.output, error: r.error, callId,
      requestId: r.response?.headers['x-amzn-requestid'] ?? r.response?.headers['x-amz-request-id'],
      raw: r.ok ? undefined : r.response?.body.subarray(0, 64 * 1024).toString('utf8'),
    };
  });

  // Streams an object body (S3 GetObject and similar blob payloads) for download.
  fastify.get<{ Params: { id: string }; Querystring: { bucket: string; key: string } }>('/api/instances/:id/s3/object', async (req, reply) => {
    const i = instance(req.params.id);
    const model = catalog.model('s3')!;
    const wire = serializeRequest(model, 'GetObject', { Bucket: req.query.bucket, Key: req.query.key });
    const res = await sendWire(i.target, 's3', wire);
    if (res.status >= 300) throw new HttpError(res.status, `GetObject failed with HTTP ${res.status}`);
    const name = req.query.key.split('/').pop() || 'object';
    reply.header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    return reply.send(res.body);
  });

  // --- Inventory
  fastify.get<{ Params: { id: string } }>('/api/instances/:id/inventory', async (req) => {
    const i = instance(req.params.id);
    return inventory.get(i.info.id) ?? (i.info.status === 'running' ? await inventory.fullScan(i.info.id) : null) ?? null;
  });
  fastify.post<{ Params: { id: string } }>('/api/instances/:id/inventory/scan', async (req) => (await inventory.fullScan(instance(req.params.id).info.id)) ?? null);

  // --- Calls
  fastify.get<{ Querystring: Record<string, string> }>('/api/calls', async (req) => {
    const q = parseQuery(req.query);
    return { calls: store.list(q), total: store.count({ ...q, beforeId: undefined }) };
  });
  fastify.get<{ Params: { id: string } }>('/api/calls/:id', async (req) => {
    const c = store.get(Number(req.params.id));
    if (!c) throw new HttpError(404, 'Call not found (it may have been pruned).');
    return c;
  });
  fastify.get<{ Params: { id: string } }>('/api/calls/:id/bug-report', async (req, reply) => {
    const c = store.get(Number(req.params.id));
    if (!c) throw new HttpError(404, 'Call not found');
    reply.header('content-type', 'text/markdown; charset=utf-8');
    return bugReport(c, catalog, catalog.index.emulatorVersion);
  });
  fastify.delete<{ Querystring: { instanceId?: string } }>('/api/calls', async (req, reply) => {
    store.clear(req.query.instanceId || undefined);
    broadcast({ type: 'calls-cleared' });
    return reply.code(204).send();
  });
  fastify.get<{ Querystring: Record<string, string> }>('/api/export/calls', async (req, reply) => {
    const q = parseQuery(req.query);
    q.limit = Math.min(q.limit ?? 5000, 5000);
    const calls = store.list(q);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    if (req.query.format === 'csv') {
      const cols = ['id', 'ts', 'instanceId', 'epoch', 'source', 'service', 'operation', 'method', 'path', 'status', 'errorCode', 'errorMessage', 'durationMs', 'reqBytes', 'resBytes', 'client'] as const;
      const body = [cols.join(','), ...calls.map((c) => cols.map((k) => csvEscape(c[k])).join(','))].join('\n');
      reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="emulator-console-calls-${stamp}.csv"`);
      return body;
    }
    reply.header('content-type', 'application/json').header('content-disposition', `attachment; filename="emulator-console-calls-${stamp}.json"`);
    return JSON.stringify(calls, null, 2);
  });

  // --- Reports
  fastify.get<{ Querystring: Record<string, string> }>('/api/readiness', async (req) => readiness(store, catalog, parseQuery(req.query)));
  fastify.get<{ Querystring: Record<string, string> }>('/api/usage', async (req) => {
    const q = parseQuery(req.query);
    return { instanceId: q.instanceId, since: q.since, ...store.usage({ ...q, source: q.source ?? 'proxy' }) };
  });
  fastify.get('/api/pricing', async () => JSON.parse(fs.readFileSync(path.join(catalog.dir, 'pricing.json'), 'utf8')));
  fastify.post<{ Body: { service: string; operation: string; input?: Record<string, unknown> } }>('/api/snippet', async (req) => {
    const svc = catalog.summary(req.body.service);
    if (!svc) throw new HttpError(404, 'Unknown service');
    return { cli: cliSnippet({ serviceId: svc.id, sdkId: svc.sdkId, endpointPrefix: svc.endpointPrefix, operation: req.body.operation, input: req.body.input ?? {} }) };
  });

  fastify.all('/api/*', async () => { throw new HttpError(404, 'Not found'); });

  // --- UI (built by Vite into dist/web)
  const webDir = path.join(packageRoot(), 'dist', 'web');
  if (fs.existsSync(path.join(webDir, 'index.html'))) {
    await fastify.register(fastifyStatic, {
      root: webDir, prefix: '/', wildcard: false, cacheControl: false,
      // Vite content-hashes everything under assets/; other files may change between releases.
      setHeaders: (reply, file) => reply.header('cache-control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
    // Client-side routes get the app shell; missing files (e.g. a stale asset hash) get a real 404.
    fastify.get('/*', async (req: FastifyRequest, reply: FastifyReply) => {
      const p = req.url.split('?')[0];
      if (p.startsWith('/assets/') || /\.[a-z0-9]+$/i.test(p)) return reply.code(404).send({ message: 'Not found' });
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    });
  } else {
    fastify.get('/', async () => ({ message: 'Emulator Console API is running. Build the UI with `npm run build:web`, or use `npm run dev`.' }));
  }

  // Bind the console port before discovery starts, so a busy port fails fast
  // without leaving recording proxies open.
  try {
    await fastify.listen({ host: opts.host, port: opts.port });
  } catch (e) {
    await fastify.close().catch(() => undefined);
    store.close();
    throw e;
  }
  registry.start();
  inventory.start();
  const addr = fastify.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;
  url = `http://${opts.host.includes(':') ? `[${opts.host}]` : opts.host}:${port}`;

  return {
    fastify, registry, store, catalog, settings, inventory, proxies, url,
    async close() {
      registry.stop();
      inventory.stop();
      for (const s of sockets) s.close();
      await proxies.closeAll();
      await fastify.close();
      store.close();
    },
  };
}
