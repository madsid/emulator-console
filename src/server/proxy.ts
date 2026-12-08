import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream';
import type { AddressInfo } from 'node:net';
import type { Catalog } from './catalog.js';
import type { InstanceRegistry } from './instances.js';
import type { Recorder } from './recorder.js';
import type { SettingsStore } from './settings.js';
import { classifyRequest } from './classify.js';
import { restrictToCurrentUser } from './peer-uid.js';
import { removeProxyState, writeProxyState, type ProxyEntry } from './proxy-state.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'upgrade']);

export function isLoopbackHostHeader(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return LOOPBACK_HOSTS.has(name.toLowerCase());
}

class Capture {
  chunks: Buffer[] = [];
  size = 0;
  total = 0;
  constructor(private limit: number) {}
  push(c: Buffer) {
    this.total += c.length;
    if (this.size >= this.limit) return;
    const room = this.limit - this.size;
    const part = c.length > room ? c.subarray(0, room) : c;
    this.chunks.push(part);
    this.size += part.length;
  }
  get buffer(): Buffer | null {
    return this.total ? Buffer.concat(this.chunks) : null;
  }
  get truncated() {
    return this.total > this.size;
  }
}

/**
 * One loopback HTTP listener per emulator. Requests are forwarded byte-for-byte
 * (the SigV4 signature covers the client's Host header, which is preserved), so
 * clients keep using the emulator's own credentials file.
 */
export class ProxyManager {
  private servers = new Map<string, http.Server>();
  private agents = new Map<string, https.Agent>();
  private bound = new Map<string, ProxyEntry>();

  /** stateDir: where proxies.json is kept for `emulator-console env` and MCP (omit to skip). */
  constructor(private registry: InstanceRegistry, private recorder: Recorder, private catalog: Catalog, private settings: SettingsStore,
    private opts: { host: string; allowBrowserOrigins: boolean; allowOtherUsers?: boolean; stateDir?: string }) {}

  private publish() {
    if (!this.opts.stateDir) return;
    try { writeProxyState(this.opts.stateDir, [...this.bound.values()]); } catch (e) {
      console.error('[emulator-console] could not write proxy endpoints file:', (e as Error).message);
    }
  }

  async ensure(id: string) {
    if (this.servers.has(id)) return;
    const inst = this.registry.get(id);
    if (!inst) return;
    const server = http.createServer((req, res) => this.handle(id, req, res));
    if (!this.opts.allowOtherUsers) {
      restrictToCurrentUser(server, (uid) => console.warn(`[emulator-console] proxy refused a connection from local user uid=${uid}; start with --allow-other-users to permit.`));
    }
    server.keepAliveTimeout = 65_000;
    server.headersTimeout = 70_000;
    this.servers.set(id, server);
    const preferred = this.preferredPort(id);
    const listen = (port: number) => new Promise<number>((resolve, reject) => {
      const onError = (e: Error) => { server.off('listening', onListening); reject(e); };
      const onListening = () => { server.off('error', onError); resolve((server.address() as AddressInfo).port); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, this.opts.host);
    });
    try {
      let port: number;
      try {
        port = await listen(preferred);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || preferred === 0) throw e;
        port = await listen(0);
      }
      if (this.servers.get(id) !== server) { // closed while binding
        server.close();
        return;
      }
      const host = this.opts.host.includes(':') ? `[${this.opts.host}]` : this.opts.host;
      const endpoint = `http://${host}:${port}`;
      this.bound.set(id, { instanceId: id, emulatorPort: inst.info.emulatorPort, emulatorEndpoint: inst.info.endpoint, endpoint, host: this.opts.host, port });
      this.publish();
      this.registry.setProxy(id, endpoint, port !== preferred && preferred !== 0 ? `Port ${preferred} was busy; using ${port}` : undefined);
    } catch (e) {
      this.servers.delete(id);
      this.registry.setProxy(id, undefined, (e as Error).message);
    }
  }

  private preferredPort(id: string): number {
    const inst = this.registry.get(id)!;
    const offset = this.settings.settings.proxyPortOffset;
    if (inst.info.emulatorPort && inst.info.emulatorPort + offset <= 65535) return inst.info.emulatorPort + offset;
    if (inst.info.source === 'manual') return 30_000 + (parseInt(crypto.createHash('sha1').update(id).digest('hex').slice(0, 6), 16) % 10_000);
    return 0;
  }

  async close(id: string) {
    const s = this.servers.get(id);
    if (!s) return;
    this.servers.delete(id);
    if (this.bound.delete(id)) this.publish();
    this.agents.get(id)?.destroy();
    this.agents.delete(id);
    s.closeAllConnections();
    await new Promise((r) => s.close(() => r(undefined)));
  }

  async closeAll() {
    await Promise.all([...this.servers.keys()].map((id) => this.close(id)));
    if (this.opts.stateDir) removeProxyState(this.opts.stateDir);
  }

  private agent(id: string): https.Agent {
    let a = this.agents.get(id);
    if (!a) { a = new https.Agent({ keepAlive: true, maxSockets: 64 }); this.agents.set(id, a); }
    return a;
  }

  private reject(res: http.ServerResponse, status: number, code: string, message: string) {
    const body = JSON.stringify({ __type: code, message });
    res.writeHead(status, { 'content-type': 'application/json', 'x-amzn-errortype': code, 'content-length': Buffer.byteLength(body) });
    res.end(body);
  }

  private handle(id: string, req: http.IncomingMessage, res: http.ServerResponse) {
    // DNS-rebinding and drive-by protection: only loopback Host names, and no
    // browser-originated requests unless explicitly allowed.
    if (!isLoopbackHostHeader(req.headers.host)) return this.reject(res, 403, 'Emulator ConsoleForbiddenHost', 'Emulator Console proxy only accepts loopback Host headers.');
    if (!this.opts.allowBrowserOrigins && (req.headers.origin || req.headers['sec-fetch-site'] === 'cross-site')) {
      return this.reject(res, 403, 'Emulator ConsoleForbiddenOrigin', 'Browser requests are blocked. Start emulator-console with --allow-browser-origins to permit them.');
    }
    const inst = this.registry.get(id);
    if (!inst) return this.reject(res, 503, 'EmulatorUnavailable', 'This emulator is no longer registered.');
    const started = new Date();
    const t0 = performance.now();
    const limit = Math.max(this.settings.settings.maxBodyBytes, 64 * 1024);
    const reqCap = new Capture(limit);
    const resCap = new Capture(limit);
    const target = new URL(inst.target.endpoint);
    const epoch = inst.info.epoch;
    const url = req.url ?? '/';
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k)) headers[k] = v;

    const mod = target.protocol === 'https:' ? https : http;
    let finished = false;
    let upstreamFailed = false;
    let clientClosedFirst = false;
    const finish = (status: number, resHeaders: http.IncomingHttpHeaders, errorOverride?: { code: string; message: string }) => {
      if (finished) return;
      finished = true;
      const reqBody = reqCap.buffer;
      const q = url.indexOf('?');
      const pathOnly = q >= 0 ? url.slice(0, q) : url;
      const query = q >= 0 ? url.slice(q + 1) : '';
      let service: string | null = null;
      let operation: string | null = null;
      try { ({ service, operation } = classifyRequest(this.catalog, req.method ?? 'GET', url, req.headers, reqBody)); } catch { /* unclassifiable */ }
      try {
        this.recorder.record({
          instanceId: id, epoch, source: 'proxy', service, operation, method: req.method ?? 'GET', path: pathOnly, query,
          reqHeaders: req.headers, reqBody, reqBytes: reqCap.total, reqTruncated: reqCap.truncated, status, resHeaders,
          resBody: resCap.buffer, resBytes: resCap.total, resTruncated: resCap.truncated, durationMs: Math.round(performance.now() - t0),
          startedAt: started, errorOverride,
        });
      } catch (e) {
        console.error('[emulator-console] failed to record call:', (e as Error).message);
      }
    };

    const upstream = mod.request({
      method: req.method, hostname: target.hostname, port: target.port || (target.protocol === 'https:' ? 443 : 80), path: url, headers,
      ca: inst.target.ca, rejectUnauthorized: !inst.target.insecureSkipVerify, agent: target.protocol === 'https:' ? this.agent(id) : undefined,
    }, (up) => {
      const outHeaders: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(up.headers)) if (!HOP_BY_HOP.has(k)) outHeaders[k] = v;
      res.writeHead(up.statusCode ?? 502, up.statusMessage, outHeaders);
      up.on('data', (c: Buffer) => resCap.push(c));
      up.on('error', () => { if (!clientClosedFirst) upstreamFailed = true; });
      // pipeline destroys res if the emulator connection fails mid-body (so the
      // client sees the error instead of hanging) and destroys up if the client goes away.
      pipeline(up, res, (err) => {
        if (err) finish(up.statusCode ?? 0, up.headers, clientClosedFirst ? { code: 'ClientAborted', message: 'The client closed the connection before the response finished.' } : { code: 'UpstreamAborted', message: err.message });
        else finish(up.statusCode ?? 0, up.headers);
      });
    });
    upstream.on('error', (e: NodeJS.ErrnoException) => {
      if (!clientClosedFirst) upstreamFailed = true;
      if (finished) return;
      if (clientClosedFirst) return finish(0, {}, { code: 'ClientAborted', message: 'The client closed the connection before the emulator answered.' });
      const code = e.code === 'ECONNREFUSED' ? 'EmulatorUnreachable' : e.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || /certificate/i.test(e.message) ? 'EmulatorCertificateRejected' : 'EmulatorConnectionError';
      const message = code === 'EmulatorUnreachable' ? `Nothing is listening at ${inst.target.endpoint}. Is the emulator running?` : e.message;
      if (!res.headersSent && !res.destroyed) this.reject(res, 502, code, message); else res.destroy();
      finish(502, { 'content-type': 'application/json' }, { code, message });
    });
    req.on('data', (c: Buffer) => reqCap.push(c));
    // Client went away (or sent a broken body): stop the upstream request too.
    req.on('error', () => upstream.destroy());
    req.on('close', () => { if (!req.complete) upstream.destroy(); });
    res.on('close', () => {
      if (res.writableFinished) return;
      if (!upstreamFailed) clientClosedFirst = true;
      upstream.destroy();
    });
    req.pipe(upstream);
  }
}
