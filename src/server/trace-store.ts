/* eslint-disable @typescript-eslint/no-explicit-any -- node:sqlite returns untyped rows; they are mapped to typed objects here. */
import fs from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import path from 'node:path';
import type { CallDetail, CallQuery, CallSummary, InstanceStats, UsageRow } from '../shared/types.js';
import { ensureDir, restrictFiles } from './paths.js';

export interface NewCall {
  ts: string;
  instanceId: string;
  epoch: number;
  source: 'proxy' | 'console';
  service: string | null;
  operation: string | null;
  method: string;
  path: string;
  query: string;
  status: number;
  errorCode: string | null;
  errorMessage: string | null;
  durationMs: number;
  reqBytes: number;
  resBytes: number;
  userAgent: string | null;
  client: string | null;
  reqHeaders: Record<string, string>;
  resHeaders: Record<string, string>;
  reqBody: Buffer | null;
  resBody: Buffer | null;
  reqTruncated: boolean;
  resTruncated: boolean;
}

const SUMMARY_COLS = `id, ts, instance_id, epoch, source, service, operation, method, path, status, error_code, error_message,
  duration_ms, req_bytes, res_bytes, user_agent, client`;

function toSummary(r: Record<string, any>): CallSummary {
  return {
    id: Number(r.id), ts: r.ts, instanceId: r.instance_id, epoch: Number(r.epoch), source: r.source, service: r.service,
    operation: r.operation, method: r.method, path: r.path, status: Number(r.status), errorCode: r.error_code,
    errorMessage: r.error_message, durationMs: Number(r.duration_ms), reqBytes: Number(r.req_bytes), resBytes: Number(r.res_bytes),
    userAgent: r.user_agent, client: r.client,
  };
}

function encodeBody(buf: Uint8Array | null): { body: string | null; enc: 'utf8' | 'base64' | 'none' } {
  if (!buf || buf.length === 0) return { body: null, enc: 'none' };
  const b = Buffer.from(buf);
  const text = b.toString('utf8');
  if (Buffer.from(text, 'utf8').equals(b) && !/[\u0000-\u0008\u000e-\u001f]/.test(text)) return { body: text, enc: 'utf8' };
  return { body: b.toString('base64'), enc: 'base64' };
}

/** SQLite-backed request log. One writer (the console process); MCP opens it read-only. */
export class TraceStore {
  readonly db: DatabaseSync;
  private insertStmt?: StatementSync;
  private inserts = 0;

  constructor(dir: string, opts: { readOnly?: boolean; memory?: boolean } = {}) {
    const file = opts.memory ? ':memory:' : path.join(ensureDir(dir), 'traces.db');
    // Create the file owner-only up front: SQLite gives -wal/-shm the same mode as the database.
    if (!opts.memory && !opts.readOnly && !fs.existsSync(file)) fs.writeFileSync(file, '', { mode: 0o600, flag: 'a' });
    this.db = new DatabaseSync(file, { readOnly: opts.readOnly ?? false });
    if (!opts.readOnly) {
      this.migrate();
      if (!opts.memory) restrictFiles(file, `${file}-wal`, `${file}-shm`);
    }
  }

  private migrate() {
    // Only takes effect on a new, empty database; existing ones keep their mode.
    this.db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        instance_id TEXT NOT NULL,
        epoch INTEGER NOT NULL,
        source TEXT NOT NULL,
        service TEXT,
        operation TEXT,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        query TEXT NOT NULL DEFAULT '',
        status INTEGER NOT NULL,
        error_code TEXT,
        error_message TEXT,
        duration_ms INTEGER NOT NULL,
        req_bytes INTEGER NOT NULL,
        res_bytes INTEGER NOT NULL,
        user_agent TEXT,
        client TEXT,
        req_headers TEXT NOT NULL,
        res_headers TEXT NOT NULL,
        req_body BLOB,
        res_body BLOB,
        req_truncated INTEGER NOT NULL DEFAULT 0,
        res_truncated INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS calls_instance ON calls(instance_id, id);
      CREATE INDEX IF NOT EXISTS calls_op ON calls(service, operation);
      CREATE INDEX IF NOT EXISTS calls_status ON calls(status);
      CREATE INDEX IF NOT EXISTS calls_ts ON calls(ts);
    `);
  }

  insert(c: NewCall, retention: number): CallSummary {
    this.insertStmt ??= this.db.prepare(`INSERT INTO calls (ts, instance_id, epoch, source, service, operation, method, path, query, status,
      error_code, error_message, duration_ms, req_bytes, res_bytes, user_agent, client, req_headers, res_headers, req_body, res_body,
      req_truncated, res_truncated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const r = this.insertStmt.run(c.ts, c.instanceId, c.epoch, c.source, c.service, c.operation, c.method, c.path, c.query, c.status,
      c.errorCode, c.errorMessage, c.durationMs, c.reqBytes, c.resBytes, c.userAgent, c.client, JSON.stringify(c.reqHeaders),
      JSON.stringify(c.resHeaders), c.reqBody, c.resBody, c.reqTruncated ? 1 : 0, c.resTruncated ? 1 : 0);
    if (++this.inserts % 500 === 0) this.prune(retention);
    return {
      id: Number(r.lastInsertRowid), ts: c.ts, instanceId: c.instanceId, epoch: c.epoch, source: c.source, service: c.service,
      operation: c.operation, method: c.method, path: c.path, status: c.status, errorCode: c.errorCode, errorMessage: c.errorMessage,
      durationMs: c.durationMs, reqBytes: c.reqBytes, resBytes: c.resBytes, userAgent: c.userAgent, client: c.client,
    };
  }

  prune(retention: number) {
    const r = this.db.prepare('DELETE FROM calls WHERE id <= (SELECT MAX(id) FROM calls) - ?').run(retention);
    if (Number(r.changes) > 0) this.reclaim();
  }

  /** Returns freed pages to the OS and truncates the WAL after large deletes. */
  private reclaim() {
    try {
      this.db.exec('PRAGMA incremental_vacuum');
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch { /* a reader holds the WAL; it is retried after the next prune */ }
  }

  private where(q: CallQuery): { sql: string; params: Array<string | number> } {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (q.instanceId) { clauses.push('instance_id = ?'); params.push(q.instanceId); }
    if (q.epoch !== undefined && Number.isFinite(q.epoch)) { clauses.push('epoch = ?'); params.push(Math.trunc(q.epoch)); }
    if (q.service) { clauses.push('service = ?'); params.push(q.service); }
    if (q.operation) { clauses.push('operation = ?'); params.push(q.operation); }
    if (q.source && q.source !== 'all') { clauses.push('source = ?'); params.push(q.source); }
    switch (q.status) {
      case 'ok': clauses.push('status BETWEEN 200 AND 399'); break;
      case 'error': clauses.push('(status >= 400 OR status = 0)'); break;
      case '4xx': clauses.push('status BETWEEN 400 AND 499'); break;
      case '5xx': clauses.push('(status >= 500 OR status = 0)'); break;
      case '501': clauses.push('status = 501'); break;
      default: break;
    }
    if (q.since) { clauses.push('ts >= ?'); params.push(q.since); }
    if (q.beforeId !== undefined && Number.isFinite(q.beforeId)) { clauses.push('id < ?'); params.push(Math.trunc(q.beforeId)); }
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
      clauses.push(`(operation LIKE ? ESCAPE '\\' OR service LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\' OR error_code LIKE ? ESCAPE '\\' OR error_message LIKE ? ESCAPE '\\' OR client LIKE ? ESCAPE '\\')`);
      params.push(like, like, like, like, like, like);
    }
    return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }

  list(q: CallQuery): CallSummary[] {
    const { sql, params } = this.where(q);
    const limit = Number.isFinite(q.limit) ? Math.min(Math.max(Math.trunc(q.limit!), 1), 5000) : 200;
    return this.db.prepare(`SELECT ${SUMMARY_COLS} FROM calls ${sql} ORDER BY id DESC LIMIT ${limit}`).all(...params).map(toSummary);
  }

  count(q: CallQuery): number {
    const { sql, params } = this.where(q);
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM calls ${sql}`).get(...params) as { n: number }).n);
  }

  get(id: number): CallDetail | undefined {
    const r = this.db.prepare('SELECT * FROM calls WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!r) return undefined;
    const req = encodeBody(r.req_body);
    const res = encodeBody(r.res_body);
    return {
      ...toSummary(r), query: r.query, reqHeaders: JSON.parse(r.req_headers), resHeaders: JSON.parse(r.res_headers),
      reqBody: req.body, resBody: res.body, reqBodyEncoding: req.enc, resBodyEncoding: res.enc,
      reqTruncated: Boolean(r.req_truncated), resTruncated: Boolean(r.res_truncated),
    };
  }

  clear(instanceId?: string) {
    if (instanceId) this.db.prepare('DELETE FROM calls WHERE instance_id = ?').run(instanceId);
    else this.db.exec('DELETE FROM calls');
    this.reclaim();
  }

  /** Distinct operations with outcome counts, for readiness reports. */
  operations(q: CallQuery): Array<{ service: string | null; operation: string | null; calls: number; errors: number; notImplemented: number; lastStatus: number; lastErrorCode: string | null }> {
    const { sql, params } = this.where({ ...q, status: undefined });
    return this.db.prepare(`
      WITH agg AS (
        SELECT service, operation, COUNT(*) AS calls,
          SUM(CASE WHEN status >= 400 OR status = 0 THEN 1 ELSE 0 END) AS errors,
          SUM(CASE WHEN status = 501 THEN 1 ELSE 0 END) AS not_impl,
          MAX(id) AS last_id
        FROM calls ${sql} GROUP BY service, operation)
      SELECT agg.*, c.status AS last_status, c.error_code AS last_error
      FROM agg JOIN calls c ON c.id = agg.last_id ORDER BY agg.calls DESC`).all(...params).map((r: any) => ({
      service: r.service, operation: r.operation, calls: Number(r.calls), errors: Number(r.errors), notImplemented: Number(r.not_impl),
      lastStatus: Number(r.last_status), lastErrorCode: r.last_error,
    }));
  }

  usage(q: CallQuery): { rows: UsageRow[]; windowStart?: string; windowEnd?: string } {
    const { sql, params } = this.where({ ...q, status: undefined });
    const rows = this.db.prepare(`
      SELECT service, operation, COUNT(*) AS calls, SUM(CASE WHEN status >= 400 OR status = 0 THEN 1 ELSE 0 END) AS errors,
        SUM(req_bytes) AS req_bytes, SUM(res_bytes) AS res_bytes, AVG(duration_ms) AS avg_ms
      FROM calls ${sql} GROUP BY service, operation ORDER BY calls DESC`).all(...params) as any[];
    const durations = this.db.prepare(`SELECT service, operation, duration_ms FROM calls ${sql} ORDER BY service, operation, duration_ms`).all(...params) as any[];
    const p95 = new Map<string, number>();
    let i = 0;
    while (i < durations.length) {
      let j = i;
      while (j < durations.length && durations[j].service === durations[i].service && durations[j].operation === durations[i].operation) j++;
      const idx = i + Math.min(j - i - 1, Math.floor((j - i) * 0.95));
      p95.set(`${durations[i].service}|${durations[i].operation}`, Number(durations[idx].duration_ms));
      i = j;
    }
    const w = this.db.prepare(`SELECT MIN(ts) AS a, MAX(ts) AS b FROM calls ${sql}`).get(...params) as any;
    return {
      windowStart: w?.a ?? undefined, windowEnd: w?.b ?? undefined,
      rows: rows.map((r) => ({
        service: r.service ?? 'unknown', operation: r.operation ?? 'unknown', calls: Number(r.calls), errors: Number(r.errors),
        reqBytes: Number(r.req_bytes), resBytes: Number(r.res_bytes), avgMs: Math.round(Number(r.avg_ms) * 10) / 10,
        p95Ms: p95.get(`${r.service}|${r.operation}`) ?? 0,
      })),
    };
  }

  stats(instanceId: string, minutes = 30): InstanceStats {
    const since = new Date(Date.now() - minutes * 60_000).toISOString();
    const t = this.db.prepare(`SELECT COUNT(*) AS calls, SUM(CASE WHEN status >= 400 OR status = 0 THEN 1 ELSE 0 END) AS errors,
      SUM(CASE WHEN status = 501 THEN 1 ELSE 0 END) AS ni, MAX(ts) AS last FROM calls WHERE instance_id = ?`).get(instanceId) as any;
    const buckets = this.db.prepare(`SELECT substr(ts, 1, 16) AS m, COUNT(*) AS calls, SUM(CASE WHEN status >= 400 OR status = 0 THEN 1 ELSE 0 END) AS errors
      FROM calls WHERE instance_id = ? AND ts >= ? GROUP BY m ORDER BY m`).all(instanceId, since) as any[];
    const byMinute = new Map(buckets.map((b) => [b.m, b]));
    const perMinute = [];
    const start = new Date(Date.now() - (minutes - 1) * 60_000);
    for (let k = 0; k < minutes; k++) {
      const key = new Date(start.getTime() + k * 60_000).toISOString().slice(0, 16);
      const b = byMinute.get(key);
      perMinute.push({ t: `${key}:00Z`, calls: b ? Number(b.calls) : 0, errors: b ? Number(b.errors) : 0 });
    }
    const top = this.db.prepare(`SELECT service, operation, COUNT(*) AS calls FROM calls WHERE instance_id = ? AND source = 'proxy'
      GROUP BY service, operation ORDER BY calls DESC LIMIT 5`).all(instanceId) as any[];
    return {
      instanceId, calls: Number(t?.calls ?? 0), errors: Number(t?.errors ?? 0), notImplemented: Number(t?.ni ?? 0), lastCallAt: t?.last ?? undefined,
      perMinute, topOperations: top.map((r) => ({ service: r.service ?? 'unknown', operation: r.operation ?? 'unknown', calls: Number(r.calls) })),
    };
  }

  close() {
    this.db.close();
  }
}
