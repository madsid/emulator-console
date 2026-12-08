import http from 'node:http';
import https from 'node:https';
import { SignatureV4 } from '@smithy/signature-v4';
import { Sha256 } from '@aws-crypto/sha256-js';
import type { ServiceModel } from '../../shared/types.js';
import { ClientValidationError, parseResponse, serializeRequest, type ParsedError, type WireRequest, type WireResponse } from './protocols.js';

export interface Credentials { accessKeyId: string; secretAccessKey: string; sessionToken?: string }

export interface Target {
  endpoint: string;
  region: string;
  credentials?: Credentials;
  ca?: Buffer;
  insecureSkipVerify?: boolean;
}

export interface CallOutcome {
  ok: boolean;
  status: number;
  durationMs: number;
  output?: unknown;
  error?: ParsedError;
  request: WireRequest;
  response?: WireResponse;
}

const MAX_RESPONSE = 64 * 1024 * 1024;

/** Sends a raw wire request to an endpoint, signing it when credentials are given. */
export async function sendWire(target: Target, signingName: string, req: WireRequest, opts: { unsignedPayload?: boolean; timeoutMs?: number } = {}): Promise<WireResponse> {
  const url = new URL(target.endpoint);
  const basePath = url.pathname.replace(/\/$/, '');
  const headers: Record<string, string> = { ...req.headers, host: url.host };
  if (req.body) headers['content-length'] = String(req.body.length);
  let signed = { method: req.method, headers, path: basePath + req.path, query: req.query, body: req.body };
  if (target.credentials) {
    if (signingName === 's3' || opts.unsignedPayload) {
      headers['x-amz-content-sha256'] = opts.unsignedPayload ? 'UNSIGNED-PAYLOAD' : await sha256Hex(req.body ?? Buffer.alloc(0));
    }
    const signer = new SignatureV4({
      credentials: target.credentials,
      region: target.region,
      service: signingName,
      sha256: Sha256,
      uriEscapePath: signingName !== 's3',
      applyChecksum: signingName !== 's3',
    });
    const result = await signer.sign({
      method: req.method, protocol: url.protocol, hostname: url.hostname, port: url.port ? Number(url.port) : undefined,
      path: basePath + req.path, query: req.query, headers, body: req.body,
    });
    signed = { ...signed, headers: result.headers as Record<string, string> };
  }
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(signed.query)) for (const x of Array.isArray(v) ? v : [v]) qs.append(k, x);
  const query = qs.toString().replace(/\+/g, '%20');
  const fullPath = (signed.path || '/') + (query ? `?${query}` : '');

  return new Promise<WireResponse>((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const r = mod.request({
      method: req.method, hostname: url.hostname, port: url.port || (url.protocol === 'https:' ? 443 : 80), path: fullPath,
      headers: signed.headers, ca: target.ca, rejectUnauthorized: !target.insecureSkipVerify, timeout: opts.timeoutMs ?? 30_000,
      agent: false,
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_RESPONSE) { res.destroy(new Error('Response too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        const h: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
        resolve({ status: res.statusCode ?? 0, headers: h, body: Buffer.concat(chunks) });
      });
      res.on('error', reject);
    });
    r.on('timeout', () => r.destroy(new Error(`Request timed out after ${opts.timeoutMs ?? 30_000} ms`)));
    r.on('error', reject);
    if (req.body) r.end(req.body); else r.end();
  });
}

async function sha256Hex(body: Buffer): Promise<string> {
  const h = new Sha256();
  h.update(body);
  return Buffer.from(await h.digest()).toString('hex');
}

/** Serializes, signs, sends and parses one modeled operation. Never throws for service errors. */
export async function callOperation(target: Target, model: ServiceModel, operation: string, input: Record<string, unknown> = {}, opts: { timeoutMs?: number } = {}): Promise<CallOutcome> {
  const started = performance.now();
  let request: WireRequest;
  try {
    request = serializeRequest(model, operation, input);
  } catch (e) {
    const err = e as Error;
    return {
      ok: false, status: 0, durationMs: 0, request: { method: 'POST', path: '/', query: {}, headers: {} },
      error: { code: err instanceof ClientValidationError ? 'ClientValidationError' : 'SerializationError', message: err.message },
    };
  }
  try {
    const op = model.operations[operation];
    const response = await sendWire(target, model.signingName, request, { unsignedPayload: op.unsignedPayload, timeoutMs: opts.timeoutMs });
    const durationMs = Math.round(performance.now() - started);
    const parsed = parseResponse(model, operation, response);
    return { ok: !parsed.error, status: response.status, durationMs, output: parsed.output, error: parsed.error, request, response };
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    return {
      ok: false, status: 0, durationMs: Math.round(performance.now() - started), request,
      error: { code: err.code === 'ECONNREFUSED' ? 'EmulatorUnreachable' : (err.code ?? 'NetworkError'), message: err.message },
    };
  }
}
