import { EventEmitter } from 'node:events';
import zlib from 'node:zlib';
import type { CallSummary } from '../shared/types.js';
import type { Catalog } from './catalog.js';
import type { SettingsStore } from './settings.js';
import type { TraceStore } from './trace-store.js';
import { parseError, type WireRequest, type WireResponse } from './aws/protocols.js';
import { clientOf, redactBody, redactHeaders, redactQuery, unparseablePlaceholder } from './classify.js';

export interface RawExchange {
  instanceId: string;
  epoch: number;
  source: 'proxy' | 'console';
  service: string | null;
  operation: string | null;
  method: string;
  path: string;
  query: string;
  reqHeaders: Record<string, string | string[] | undefined>;
  reqBody: Buffer | null;
  reqBytes: number;
  reqTruncated: boolean;
  status: number;
  resHeaders: Record<string, string | string[] | undefined>;
  resBody: Buffer | null;
  resBytes: number;
  resTruncated: boolean;
  durationMs: number;
  startedAt: Date;
  errorOverride?: { code: string; message: string };
}

function header(h: Record<string, string | string[] | undefined>, k: string): string | undefined {
  const v = h[k];
  return Array.isArray(v) ? v[0] : v;
}

/**
 * Decodes a gzip/br/deflate body, tolerating a body that was cut at the capture
 * limit (partial output is returned) and refusing to inflate beyond maxOutput.
 * Returns undefined when the body can't be decoded.
 */
export function decodeBody(body: Buffer, encoding: string | undefined, maxOutput: number): Buffer | undefined {
  const enc = encoding?.toLowerCase().trim();
  if (!enc || enc === 'identity') return body;
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(body, { maxOutputLength: maxOutput, finishFlush: zlib.constants.Z_SYNC_FLUSH });
    if (enc === 'deflate') {
      try { return zlib.inflateSync(body, { maxOutputLength: maxOutput, finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw e;
        return zlib.inflateRawSync(body, { maxOutputLength: maxOutput, finishFlush: zlib.constants.Z_SYNC_FLUSH });
      }
    }
    if (enc === 'br') return zlib.brotliDecompressSync(body, { maxOutputLength: maxOutput, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH });
  } catch { /* corrupt, not actually compressed, or a decompression bomb */ }
  return undefined;
}

/** Turns raw exchanges into redacted, stored, broadcast call records. */
export class Recorder extends EventEmitter {
  constructor(private store: TraceStore, private catalog: Catalog, private settings: SettingsStore) {
    super();
  }

  record(x: RawExchange): CallSummary {
    const s = this.settings.settings;
    const model = x.service ? this.catalog.model(x.service) : undefined;
    const maxDecoded = Math.max(s.maxBodyBytes, 64 * 1024) * 4;
    const resEncoding = header(x.resHeaders, 'content-encoding');
    const resDecoded = x.resBody ? decodeBody(x.resBody, resEncoding, maxDecoded) : null;
    let errorCode: string | null = null;
    let errorMessage: string | null = null;
    if (x.errorOverride) {
      errorCode = x.errorOverride.code;
      errorMessage = x.errorOverride.message;
    } else if (x.status >= 400) {
      const flat: Record<string, string> = {};
      for (const [k, v] of Object.entries(x.resHeaders)) if (v !== undefined) flat[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
      const e = parseError({ status: x.status, headers: flat, body: resDecoded ?? Buffer.alloc(0) });
      errorCode = e.code;
      errorMessage = e.message || null;
    }
    const cap = (b: Buffer | null) => (b && b.length > s.maxBodyBytes ? b.subarray(0, s.maxBodyBytes) : b);
    // Bodies are decoded first so redaction sees the real content; anything that
    // can't be decoded is replaced by a placeholder, never stored raw.
    const prepare = (raw: Buffer | null, decoded: Buffer | null | undefined, ct: string) => {
      if (!raw || raw.length === 0) return { stored: raw, size: 0 };
      if (decoded === undefined) return { stored: unparseablePlaceholder(raw.length, 'compressed body could not be decoded for redaction'), size: 0 };
      return { stored: cap(redactBody(decoded, ct, model, x.operation)), size: decoded?.length ?? 0 };
    };
    const reqDecoded = x.reqBody ? decodeBody(x.reqBody, header(x.reqHeaders, 'content-encoding'), maxDecoded) : null;
    const req = prepare(x.reqBody, reqDecoded, header(x.reqHeaders, 'content-type') ?? '');
    const res = prepare(x.resBody, resDecoded, header(x.resHeaders, 'content-type') ?? '');
    const ua = header(x.reqHeaders, 'user-agent') ?? header(x.reqHeaders, 'x-amz-user-agent');
    const summary = this.store.insert({
      ts: x.startedAt.toISOString(), instanceId: x.instanceId, epoch: x.epoch, source: x.source, service: x.service, operation: x.operation,
      method: x.method, path: x.path, query: redactQuery(x.query, model, x.operation), status: x.status, errorCode, errorMessage: errorMessage?.slice(0, 2000) ?? null,
      durationMs: x.durationMs, reqBytes: x.reqBytes, resBytes: x.resBytes, userAgent: ua ?? null,
      client: x.source === 'console' ? 'emulator-console' : clientOf(ua), reqHeaders: redactHeaders(x.reqHeaders), resHeaders: redactHeaders(x.resHeaders),
      reqBody: req.stored, resBody: res.stored, reqTruncated: x.reqTruncated || req.size > s.maxBodyBytes,
      resTruncated: x.resTruncated || res.size > s.maxBodyBytes,
    }, s.retention);
    this.emit('call', summary);
    return summary;
  }

  recordConsole(instanceId: string, epoch: number, service: string, operation: string, req: WireRequest, res: WireResponse | undefined,
    status: number, durationMs: number, error?: { code: string; message: string }): CallSummary {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query)) for (const x of Array.isArray(v) ? v : [v]) qs.append(k, x);
    return this.record({
      instanceId, epoch, source: 'console', service, operation, method: req.method, path: req.path, query: qs.toString(),
      reqHeaders: { ...req.headers, 'user-agent': 'emulator-console' }, reqBody: req.body ?? null, reqBytes: req.body?.length ?? 0, reqTruncated: false,
      status, resHeaders: res?.headers ?? {}, resBody: res?.body ?? null, resBytes: res?.body.length ?? 0, resTruncated: false,
      durationMs, startedAt: new Date(Date.now() - durationMs), errorOverride: status === 0 && error ? error : undefined,
    });
  }
}
