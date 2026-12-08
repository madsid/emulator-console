import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import https from 'node:https';
import http from 'node:http';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import type { InstanceInfo, InstanceStatus, ManualInstanceInput } from '../shared/types.js';
import type { Credentials, Target } from './aws/client.js';
import type { SettingsStore } from './settings.js';

/** Live, server-side view of one emulator. Credentials never leave the server. */
export interface Instance {
  info: InstanceInfo;
  target: Target;
  fingerprint: string;
  /** When this console (re)discovered the current epoch; drives the "starting" grace period. */
  seenAt: number;
}

interface EpochRecord { fp: string; epoch: number; restarts: number }

/** Start time of the emulator run: its credentials file is rewritten (new keys) on every start. */
function startedAt(dir: string | undefined): string | undefined {
  if (!dir) return undefined;
  for (const f of ['emulator_credentials', 'config']) {
    try { return fs.statSync(path.join(dir, f)).mtime.toISOString(); } catch { /* try the next one */ }
  }
  return undefined;
}

export function parseIni(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let section = '';
  let lastKey = '';
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*[#;]/.test(raw) || !raw.trim()) continue;
    const sec = raw.match(/^\s*\[([^\]]+)\]\s*$/);
    if (sec) { section = sec[1].trim().replace(/^profile\s+/, ''); out[section] = out[section] ?? {}; continue; }
    if (/^\s+/.test(raw) && lastKey && section) {
      // nested (e.g. "s3 =\n  signature_version = s3v4") — keep as "parent.child"
      const kv = raw.match(/^\s*([^=]+?)\s*=\s*(.*)$/);
      if (kv) out[section][`${lastKey}.${kv[1]}`] = kv[2];
      continue;
    }
    const kv = raw.match(/^\s*([^=]+?)\s*=\s*(.*)$/);
    if (kv && section) { out[section][kv[1]] = kv[2]; lastKey = kv[1]; }
  }
  return out;
}

function readIf(file: string): string | undefined {
  try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; }
}

function healthCheck(target: Target, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const url = new URL('/__admin/health', target.endpoint);
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.get(url, { ca: target.ca, rejectUnauthorized: !target.insecureSkipVerify, timeout: timeoutMs, agent: false }, (res) => {
      res.resume();
      // Non-emulator endpoints (e.g. other emulators) may not implement the admin
      // route; any HTTP answer means "reachable".
      resolve((res.statusCode ?? 0) > 0);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

/**
 * Discovers emulators by polling ~/.aws/emulator/<port>/ (fs.watch is unreliable
 * across platforms and Docker bind mounts), tracks restarts via a fingerprint of
 * the per-run keys and certificate, and merges manually configured endpoints.
 */
export class InstanceRegistry extends EventEmitter {
  private instances = new Map<string, Instance>();
  private timer?: NodeJS.Timeout;
  private healthTimer?: NodeJS.Timeout;
  private scanning = false;
  /** Discovered instances the user removed while their directory remains: id -> fingerprint. */
  private dismissed = new Map<string, string>();
  private epochs: Record<string, EpochRecord> = {};
  private epochFile?: string;

  /**
   * stateDir: where the last epoch per instance is kept (epochs.json), so a console
   * restart keeps numbering calls of the same emulator run with the same epoch.
   * persist=false reads it without writing (MCP server).
   */
  constructor(private home: string, private settings: SettingsStore, stateDir?: string, private persist = true) {
    super();
    if (stateDir) {
      this.epochFile = path.join(stateDir, 'epochs.json');
      try { this.epochs = JSON.parse(fs.readFileSync(this.epochFile, 'utf8')) as Record<string, EpochRecord>; } catch { /* first run */ }
    }
  }

  private static epochKey(fingerprint: string): string {
    return crypto.createHash('sha256').update(`emulator-console-epoch|${fingerprint}`).digest('hex').slice(0, 16);
  }

  private saveEpoch(id: string, inst: Instance) {
    if (!this.epochFile) return;
    this.epochs[id] = { fp: InstanceRegistry.epochKey(inst.fingerprint), epoch: inst.info.epoch, restarts: inst.info.restartCount };
    if (!this.persist) return;
    try {
      const tmp = `${this.epochFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.epochs), { mode: 0o600 });
      fs.renameSync(tmp, this.epochFile);
    } catch { /* best effort */ }
  }

  start() {
    void this.scan();
    this.timer = setInterval(() => void this.scan(), 1500);
    this.healthTimer = setInterval(() => void this.checkHealth(), 3000);
  }

  stop() {
    clearInterval(this.timer);
    clearInterval(this.healthTimer);
  }

  list(): InstanceInfo[] {
    return [...this.instances.values()].map((i) => ({ ...i.info, label: this.settings.settings.labels[i.info.id] ?? i.info.label }))
      .sort((a, b) => (a.source === b.source ? (a.emulatorPort ?? 0) - (b.emulatorPort ?? 0) || a.id.localeCompare(b.id) : a.source === 'discovered' ? -1 : 1));
  }

  get(id: string): Instance | undefined {
    return this.instances.get(id);
  }

  info(id: string): InstanceInfo | undefined {
    return this.list().find((i) => i.id === id);
  }

  all(): Instance[] {
    return [...this.instances.values()];
  }

  setProxy(id: string, proxyEndpoint: string | undefined, proxyError?: string) {
    const inst = this.instances.get(id);
    if (!inst) return;
    inst.info.proxyEndpoint = proxyEndpoint;
    inst.info.proxyError = proxyError;
    this.changed();
  }

  /**
   * Forget an instance that isn't running (its history stays in the trace store).
   * A discovered emulator killed without cleanup leaves its directory behind; it
   * stays hidden until that directory changes (a new emulator run on the port).
   */
  dismiss(id: string): boolean {
    const inst = this.instances.get(id);
    if (!inst) return false;
    if (inst.info.source === 'manual') this.settings.removeManual(id);
    else if (inst.info.status === 'running') return false;
    else this.dismissed.set(id, inst.fingerprint);
    this.instances.delete(id);
    this.emit('removed', id);
    this.changed();
    return true;
  }

  addManual(input: ManualInstanceInput): InstanceInfo {
    let endpoint: URL;
    try { endpoint = new URL(input.endpoint); } catch { throw new Error('Endpoint must be a URL such as https://127.0.0.1:9297'); }
    if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('Endpoint must use http or https');
    const id = `m-${crypto.createHash('sha1').update(`${input.endpoint}|${input.label}`).digest('hex').slice(0, 8)}`;
    this.settings.addManual({ ...input, id, endpoint: endpoint.origin });
    void this.scan();
    return this.info(id) ?? this.placeholder(id, input);
  }

  private placeholder(id: string, input: ManualInstanceInput): InstanceInfo {
    return {
      id, label: input.label, source: 'manual', endpoint: input.endpoint, region: input.region ?? 'us-east-1', status: 'starting',
      epoch: 1, epochStartedAt: new Date().toISOString(), authMode: input.auth === 'none' ? 'none' : 'sigv4', restartCount: 0,
    };
  }

  private changed() {
    this.emit('change', this.list());
  }

  async scan() {
    if (this.scanning) return;
    this.scanning = true;
    try {
      const seen = new Set<string>();
      let entries: string[] = [];
      try { entries = fs.readdirSync(this.home); } catch { /* no emulator home yet */ }
      for (const name of entries) {
        if (!/^\d+$/.test(name)) continue;
        const dir = path.join(this.home, name);
        const config = readIf(path.join(dir, 'config'));
        if (!config) continue;
        const id = `p${name}`;
        seen.add(id);
        const ini = parseIni(config);
        const profile = ini.default ?? Object.values(ini)[0] ?? {};
        const credsText = readIf(path.join(dir, 'emulator_credentials'));
        const ca = (() => { try { return fs.readFileSync(path.join(dir, 'ca.pem')); } catch { return undefined; } })();
        let credentials: Credentials | undefined;
        if (credsText) {
          const c = parseIni(credsText);
          const p = c.default ?? Object.values(c)[0] ?? {};
          if (p.aws_access_key_id && p.aws_secret_access_key) {
            credentials = { accessKeyId: p.aws_access_key_id, secretAccessKey: p.aws_secret_access_key, sessionToken: p.aws_session_token };
          }
        }
        const fingerprint = crypto.createHash('sha256').update(credsText ?? '').update(ca ?? Buffer.alloc(0)).digest('hex');
        const hidden = this.dismissed.get(id);
        if (hidden !== undefined) {
          if (hidden === fingerprint) continue;
          this.dismissed.delete(id);
        }
        // The config written inside a container holds container paths; the
        // endpoint is still the host-published URL in the usual setup.
        const endpoint = (profile.endpoint_url ?? `https://127.0.0.1:${name}`).replace(/\/$/, '');
        const region = profile.region ?? 'us-east-1';
        this.upsert(id, {
          source: 'discovered', endpoint, region, homeDir: dir, emulatorPort: Number(name),
          authMode: credentials ? 'sigv4' : 'none',
        }, { endpoint, region, credentials, ca }, fingerprint);
      }
      for (const m of this.settings.manualInstances) {
        seen.add(m.id);
        let credentials: Credentials | undefined;
        if (m.auth === 'static' && m.accessKeyId && m.secretAccessKey) credentials = { accessKeyId: m.accessKeyId, secretAccessKey: m.secretAccessKey };
        let ca: Buffer | undefined;
        if (m.caFile) { try { ca = fs.readFileSync(m.caFile.replace(/^~(?=$|\/)/, os.homedir())); } catch { /* reported via status */ } }
        const fingerprint = crypto.createHash('sha256').update(JSON.stringify([m.endpoint, m.auth, credentials?.accessKeyId, ca?.length])).digest('hex');
        this.upsert(m.id, { source: 'manual', endpoint: m.endpoint, region: m.region ?? 'us-east-1', authMode: credentials ? 'sigv4' : 'none', label: m.label },
          { endpoint: m.endpoint, region: m.region ?? 'us-east-1', credentials, ca, insecureSkipVerify: m.insecureSkipVerify }, fingerprint);
      }
      for (const id of [...this.dismissed.keys()]) if (!seen.has(id)) this.dismissed.delete(id);
      let dirty = false;
      for (const [id, inst] of this.instances) {
        if (seen.has(id)) continue;
        if (inst.info.source === 'manual') { this.instances.delete(id); this.emit('removed', id); dirty = true; continue; }
        if (inst.info.status !== 'stopped') {
          // The emulator deletes ~/.aws/emulator/<port>/ on clean shutdown.
          inst.info.status = 'stopped';
          dirty = true;
          this.emit('stopped', id);
        }
      }
      if (dirty) this.changed();
    } finally {
      this.scanning = false;
    }
  }

  private upsert(id: string, partial: Partial<InstanceInfo>, target: Target, fingerprint: string) {
    const existing = this.instances.get(id);
    const now = new Date().toISOString();
    if (!existing) {
      // Continue the epoch numbering of an earlier console session; the same
      // emulator run (same keys) keeps its epoch so its calls aren't marked stale.
      const prev = this.epochs[id];
      const same = prev?.fp === InstanceRegistry.epochKey(fingerprint);
      const info: InstanceInfo = {
        id, label: partial.label ?? (partial.emulatorPort ? `port ${partial.emulatorPort}` : id), source: partial.source ?? 'discovered',
        endpoint: partial.endpoint!, region: partial.region ?? 'us-east-1', status: 'starting',
        epoch: prev ? (same ? prev.epoch : prev.epoch + 1) : 1, epochStartedAt: startedAt(partial.homeDir) ?? now,
        authMode: partial.authMode ?? 'sigv4', homeDir: partial.homeDir, emulatorPort: partial.emulatorPort,
        restartCount: prev ? (same ? prev.restarts : prev.restarts + 1) : 0,
      };
      const inst = { info, target, fingerprint, seenAt: Date.now() };
      this.instances.set(id, inst);
      if (!same) this.saveEpoch(id, inst);
      this.emit('added', id);
      this.changed();
      void this.checkOne(id);
      return;
    }
    existing.target = target;
    Object.assign(existing.info, { endpoint: partial.endpoint, region: partial.region, authMode: partial.authMode, homeDir: partial.homeDir });
    if (partial.label && existing.info.source === 'manual') existing.info.label = partial.label;
    if (existing.fingerprint !== fingerprint || existing.info.status === 'stopped') {
      // New keys/certificate (or the directory came back): the emulator restarted
      // with empty state. Earlier calls and inventory belong to the old epoch.
      existing.fingerprint = fingerprint;
      existing.info.epoch += 1;
      existing.info.restartCount += 1;
      existing.info.epochStartedAt = startedAt(partial.homeDir) ?? now;
      existing.info.status = 'starting';
      existing.seenAt = Date.now();
      this.saveEpoch(id, existing);
      this.emit('restarted', id, existing.info.epoch);
      this.changed();
      void this.checkOne(id);
    }
  }

  private async checkOne(id: string) {
    const inst = this.instances.get(id);
    if (!inst || inst.info.status === 'stopped') return;
    const { epoch, status } = inst.info;
    const ok = await healthCheck(inst.target);
    // The instance may have stopped, restarted, been removed or been updated by a
    // concurrent check while we waited; this result is stale then.
    if (this.instances.get(id) !== inst || inst.info.epoch !== epoch || inst.info.status !== status) return;
    const next: InstanceStatus = ok ? 'running' : inst.info.status === 'starting' && Date.now() - inst.seenAt < 10_000 ? 'starting' : 'unreachable';
    if (ok) inst.info.lastSeenAt = new Date().toISOString();
    if (next !== inst.info.status) {
      inst.info.status = next;
      this.changed();
      if (next === 'running') this.emit('running', id);
    }
  }

  private async checkHealth() {
    await Promise.all([...this.instances.keys()].map((id) => this.checkOne(id)));
  }
}
