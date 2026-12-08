import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { CatalogIndex, CatalogServiceSummary, ServiceModel } from '../shared/types.js';
import { packageRoot } from './paths.js';

/**
 * Read-only access to the bundled service catalog (generated from the emulator's
 * Smithy models by scripts/build-catalog.ts). Service models are loaded lazily.
 */
export class Catalog {
  readonly dir: string;
  readonly index: CatalogIndex;
  private byId = new Map<string, CatalogServiceSummary>();
  private byTarget = new Map<string, CatalogServiceSummary>();
  private bySigning = new Map<string, CatalogServiceSummary[]>();
  /** Parsed models, least recently used first; some models are several MB parsed. */
  private models = new Map<string, ServiceModel>();
  static readonly MODEL_CACHE_SIZE = 40;

  constructor(dir = path.join(packageRoot(), 'catalog')) {
    this.dir = dir;
    this.index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    for (const s of this.index.services) {
      this.byId.set(s.id, s);
      this.byTarget.set(s.targetPrefix, s);
      const list = this.bySigning.get(s.signingName) ?? [];
      list.push(s);
      this.bySigning.set(s.signingName, list);
    }
  }

  get services(): CatalogServiceSummary[] {
    return this.index.services;
  }

  summary(id: string): CatalogServiceSummary | undefined {
    return this.byId.get(id);
  }

  byTargetPrefix(prefix: string): CatalogServiceSummary | undefined {
    return this.byTarget.get(prefix);
  }

  bySigningName(name: string): CatalogServiceSummary[] {
    return this.bySigning.get(name) ?? [];
  }

  /** Raw gzipped model bytes, served as-is to the browser. */
  rawModel(id: string): Buffer | undefined {
    if (!this.byId.has(id)) return undefined;
    return fs.readFileSync(path.join(this.dir, 'services', `${id}.json.gz`));
  }

  model(id: string): ServiceModel | undefined {
    const cached = this.models.get(id);
    if (cached) {
      this.models.delete(id);
      this.models.set(id, cached);
      return cached;
    }
    const raw = this.rawModel(id);
    if (!raw) return undefined;
    const model = JSON.parse(zlib.gunzipSync(raw).toString('utf8')) as ServiceModel;
    this.models.set(id, model);
    if (this.models.size > Catalog.MODEL_CACHE_SIZE) this.models.delete(this.models.keys().next().value!);
    return model;
  }

  get operationCount(): number {
    return this.index.services.reduce((a, s) => a + s.opCount, 0);
  }
}
