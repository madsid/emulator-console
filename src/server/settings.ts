import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { ManualInstanceInput, Settings } from '../shared/types.js';
import { dataDir, ensureDir, restrictFiles } from './paths.js';

export const DEFAULT_SETTINGS: Settings = {
  readOnly: false,
  retention: 50_000,
  maxBodyBytes: 256 * 1024,
  recordConsoleCalls: true,
  proxyPortOffset: 10_000,
  labels: {},
};

interface StoredConfig {
  settings: Partial<Settings>;
  manualInstances: Array<ManualInstanceInput & { id: string }>;
}

/**
 * Persists user settings and manually added endpoints in <dataDir>/config.json.
 * Static keys for manual endpoints are stored with 0600 permissions; discovered
 * emulators never have their keys copied here (they are read from ~/.aws/emulator).
 */
export class SettingsStore extends EventEmitter {
  private file: string;
  private config: StoredConfig;
  private overrides: Partial<Settings>;

  constructor(overrides: Partial<Settings> = {}, dir = dataDir()) {
    super();
    ensureDir(dir);
    this.file = path.join(dir, 'config.json');
    this.overrides = overrides;
    this.config = { settings: {}, manualInstances: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.config = { settings: raw.settings ?? {}, manualInstances: raw.manualInstances ?? [] };
    } catch {
      /* first run */
    }
    restrictFiles(this.file); // it can hold static keys for manual endpoints
  }

  get settings(): Settings {
    return { ...DEFAULT_SETTINGS, ...this.config.settings, ...this.overrides, labels: { ...DEFAULT_SETTINGS.labels, ...this.config.settings.labels } };
  }

  update(patch: Partial<Settings>): Settings {
    const next: Partial<Settings> = { ...this.config.settings };
    if (patch.readOnly !== undefined) {
      next.readOnly = Boolean(patch.readOnly);
      delete this.overrides.readOnly; // an explicit toggle wins over the CLI flag for this session
    }
    if (patch.retention !== undefined) next.retention = clampInt(patch.retention, 100, 5_000_000);
    if (patch.maxBodyBytes !== undefined) next.maxBodyBytes = clampInt(patch.maxBodyBytes, 0, 50 * 1024 * 1024);
    if (patch.recordConsoleCalls !== undefined) next.recordConsoleCalls = Boolean(patch.recordConsoleCalls);
    if (patch.proxyPortOffset !== undefined) next.proxyPortOffset = clampInt(patch.proxyPortOffset, 1, 50_000);
    if (patch.labels) next.labels = { ...(this.config.settings.labels ?? {}), ...patch.labels };
    this.config.settings = next;
    this.save();
    this.emit('change', this.settings);
    return this.settings;
  }

  setLabel(instanceId: string, label: string) {
    const labels = { ...(this.config.settings.labels ?? {}) };
    if (label.trim()) labels[instanceId] = label.trim().slice(0, 64);
    else delete labels[instanceId];
    this.config.settings.labels = labels;
    this.save();
  }

  get manualInstances() {
    return this.config.manualInstances;
  }

  addManual(input: ManualInstanceInput & { id: string }) {
    this.config.manualInstances = [...this.config.manualInstances.filter((m) => m.id !== input.id), input];
    this.save();
  }

  removeManual(id: string) {
    this.config.manualInstances = this.config.manualInstances.filter((m) => m.id !== id);
    this.save();
  }

  private save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), { mode: 0o600 });
    restrictFiles(tmp); // mode only applies when the file is created
    fs.renameSync(tmp, this.file);
  }
}

function clampInt(v: unknown, min: number, max: number): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}
