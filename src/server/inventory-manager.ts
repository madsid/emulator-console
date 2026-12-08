import { EventEmitter } from 'node:events';
import type { CallSummary, InventorySnapshot } from '../shared/types.js';
import { isReadOnlyOperation } from '../shared/ops.js';
import type { Catalog } from './catalog.js';
import type { InstanceRegistry } from './instances.js';
import { loadBaseline, scanServices, type Baseline } from './inventory.js';

/**
 * Keeps a resource inventory per running emulator: a full scan when it comes up
 * (or restarts) and on manual "Rescan", a targeted rescan of a service shortly
 * after any mutating call to it, and a periodic rescan of only the services that
 * hold resources or saw calls since the last pass. The periodic pass slows down
 * (5x) while no calls are being recorded.
 */
export class InventoryManager extends EventEmitter {
  private snapshots = new Map<string, InventorySnapshot>();
  private pending = new Map<string, { services: Set<string>; timer: NodeJS.Timeout }>();
  private scanning = new Map<string, Promise<InventorySnapshot | undefined>>();
  private periodic?: NodeJS.Timeout;
  private baseline: Baseline;
  private seen = new Map<string, Set<string>>(); // services with recorded calls since the last periodic pass
  private lastCallAt = 0;
  private stopped = false;

  constructor(private catalog: Catalog, private registry: InstanceRegistry, private periodMs = 60_000) {
    super();
    this.baseline = loadBaseline(catalog.dir);
  }

  start() {
    this.registry.on('running', (id: string) => void this.fullScan(id));
    this.registry.on('restarted', (id: string) => { this.snapshots.delete(id); this.seen.delete(id); });
    this.registry.on('removed', (id: string) => { this.snapshots.delete(id); this.seen.delete(id); });
    this.stopped = false;
    this.schedule();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.periodic);
    for (const p of this.pending.values()) clearTimeout(p.timer);
  }

  private schedule() {
    if (this.stopped) return;
    const idle = Date.now() - this.lastCallAt > 5 * this.periodMs;
    this.periodic = setTimeout(() => { this.periodicPass(); this.schedule(); }, idle ? 5 * this.periodMs : this.periodMs);
    this.periodic.unref?.();
  }

  private periodicPass() {
    for (const i of this.registry.all()) {
      if (i.info.status !== 'running') continue;
      const id = i.info.id;
      const snap = this.snapshots.get(id);
      if (!snap || snap.epoch !== i.info.epoch) { void this.fullScan(id); continue; }
      const services = new Set(this.seen.get(id) ?? []);
      for (const s of snap.services) if (s.total > 0) services.add(s.service);
      this.seen.delete(id);
      if (services.size) void this.partialScan(id, [...services]);
    }
  }

  get(id: string): InventorySnapshot | undefined {
    return this.snapshots.get(id);
  }

  onCall(call: CallSummary) {
    this.lastCallAt = Date.now();
    if (call.service && this.catalog.summary(call.service)) {
      let set = this.seen.get(call.instanceId);
      if (!set) { set = new Set(); this.seen.set(call.instanceId, set); }
      set.add(call.service);
    }
    if (!call.service || !call.operation || call.status >= 400 || call.status === 0) return;
    const op = this.catalog.model(call.service)?.operations[call.operation];
    if (isReadOnlyOperation(call.operation, op?.readonly)) return;
    this.touch(call.instanceId, call.service);
  }

  /** Schedules a debounced rescan of one service after a state change. */
  touch(instanceId: string, service: string) {
    const p = this.pending.get(instanceId);
    if (p) { p.services.add(service); return; }
    const entry = {
      services: new Set([service]),
      timer: setTimeout(() => {
        this.pending.delete(instanceId);
        void this.partialScan(instanceId, [...entry.services]);
      }, 750),
    };
    this.pending.set(instanceId, entry);
  }

  async fullScan(id: string): Promise<InventorySnapshot | undefined> {
    const running = this.scanning.get(id);
    if (running) return running;
    const p = this.doScan(id, this.catalog.services.map((s) => s.id), true).finally(() => this.scanning.delete(id));
    this.scanning.set(id, p);
    return p;
  }

  private async partialScan(id: string, services: string[]) {
    await this.scanning.get(id);
    await this.doScan(id, services, false);
  }

  private async doScan(id: string, services: string[], full: boolean): Promise<InventorySnapshot | undefined> {
    const inst = this.registry.get(id);
    if (!inst || inst.info.status !== 'running') return undefined;
    const epoch = inst.info.epoch;
    const started = Date.now();
    const result = await scanServices(this.catalog, this.baseline, inst.target, services, 12);
    if (this.registry.get(id)?.info.epoch !== epoch) return undefined; // restarted mid-scan
    const prev = this.snapshots.get(id);
    let merged = result;
    if (!full && prev && prev.epoch === epoch) {
      const replaced = new Set(result.map((r) => r.service));
      merged = [...prev.services.filter((s) => !replaced.has(s.service)), ...result].sort((a, b) => b.total - a.total || a.service.localeCompare(b.service));
    }
    const snapshot: InventorySnapshot = { instanceId: id, epoch, scannedAt: new Date().toISOString(), durationMs: Date.now() - started, services: merged };
    this.snapshots.set(id, snapshot);
    this.emit('snapshot', snapshot);
    return snapshot;
  }
}
