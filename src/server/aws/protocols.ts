/**
 * Smithy-model-driven request serialization and response parsing for the AWS
 * protocols the emulator serves: awsJson1_0/1_1, restJson1, restXml, awsQuery,
 * ec2Query and rpcv2Cbor. Inputs and outputs use plain JSON values with the
 * model's member names (like the AWS CLI's --cli-input-json).
 *
 * Value conventions:
 *  - timestamps: ISO-8601 strings or epoch seconds on input; ISO-8601 strings on output.
 *  - blobs: UTF-8 text on input (prefix with "base64:" to send raw base64);
 *           on output, UTF-8 text when printable, otherwise "base64:<data>".
 */
import { XMLParser } from 'fast-xml-parser';
import * as cborg from 'cborg';
import type { OperationModel, ServiceModel, Shape, ShapeMemberRef } from '../../shared/types.js';
import { NUMERIC, effectiveTrait, members, resolve } from './shapes.js';

export interface WireRequest {
  method: string;
  path: string;
  query: Record<string, string | string[]>;
  headers: Record<string, string>;
  body?: Buffer;
}

export interface WireResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export interface ParsedError { code: string; message: string; type?: string }

export class ClientValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

// ---------------------------------------------------------------- helpers

function toBlob(v: unknown): Buffer {
  if (Buffer.isBuffer(v)) return v;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  if (s.startsWith('base64:')) return Buffer.from(s.slice(7), 'base64');
  return Buffer.from(s, 'utf8');
}

export function blobToDisplay(buf: Buffer): string {
  const text = buf.toString('utf8');
  // Printable UTF-8 (allow tab/newline/CR) round-trips; anything else stays base64.
  if (Buffer.from(text, 'utf8').equals(buf) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f�]/.test(text)) return text;
  return `base64:${buf.toString('base64')}`;
}

function toDate(v: unknown): Date {
  if (v instanceof Date) return v;
  if (typeof v === 'number') return new Date(v * 1000);
  if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v)) return new Date(Number(v) * 1000);
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new ClientValidationError(`Invalid timestamp: ${String(v)}`);
  return d;
}

function formatTimestamp(v: unknown, format: string): string | number {
  const d = toDate(v);
  if (format === 'epoch-seconds') return Math.round(d.getTime()) / 1000;
  if (format === 'http-date') return d.toUTCString();
  return d.toISOString().replace(/\.000Z$/, 'Z');
}

function parseTimestamp(v: unknown): string | unknown {
  if (v === null || v === undefined || v === '') return v;
  if (typeof v === 'number') return new Date(v * 1000).toISOString();
  if (typeof v === 'string') {
    if (/^\d+(\.\d+)?$/.test(v)) return new Date(Number(v) * 1000).toISOString();
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? v : d.toISOString();
  }
  if (v instanceof Date) return v.toISOString();
  return v;
}

function scalarToString(model: ServiceModel, ref: ShapeMemberRef, v: unknown, defaultTs: string): string {
  const shape = resolve(model, ref.target);
  if (shape.type === 'timestamp') {
    return String(formatTimestamp(v, effectiveTrait<string>(model, ref, 'timestampFormat') ?? defaultTs));
  }
  if (shape.type === 'blob') return toBlob(v).toString('base64');
  if (typeof v === 'object' && v !== null) return JSON.stringify(v);
  return String(v);
}

function coerceNumber(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw new ClientValidationError(`Expected a number, got ${JSON.stringify(v)}`);
  return n;
}

function coerceBoolean(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  throw new ClientValidationError(`Expected a boolean, got ${JSON.stringify(v)}`);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && !Buffer.isBuffer(v);
}

// ---------------------------------------------------------------- JSON body

function jsonSerialize(model: ServiceModel, target: string, v: unknown, useJsonName: boolean, ref?: ShapeMemberRef): unknown {
  if (v === null || v === undefined) return v;
  const shape = resolve(model, target);
  switch (shape.type) {
    case 'structure':
    case 'union': {
      if (!isRecord(v)) throw new ClientValidationError(`Expected an object for ${target}`);
      const out: Record<string, unknown> = {};
      for (const [name, m] of members(shape)) {
        if (!(name in v)) continue;
        const key = useJsonName ? (m.traits?.jsonName as string) ?? name : name;
        out[key] = jsonSerialize(model, m.target, v[name], useJsonName, m);
      }
      return out;
    }
    case 'list':
    case 'set': {
      const arr = Array.isArray(v) ? v : [v];
      return arr.map((x) => jsonSerialize(model, shape.member!.target, x, useJsonName, shape.member));
    }
    case 'map': {
      if (!isRecord(v)) throw new ClientValidationError(`Expected an object map for ${target}`);
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = jsonSerialize(model, shape.value!.target, x, useJsonName, shape.value);
      return out;
    }
    case 'timestamp':
      return formatTimestamp(v, (ref && effectiveTrait<string>(model, ref, 'timestampFormat')) ?? shape.traits?.timestampFormat ?? 'epoch-seconds');
    case 'blob':
      return toBlob(v).toString('base64');
    case 'boolean':
      return coerceBoolean(v);
    case 'document':
      return v;
    default:
      if (NUMERIC.has(shape.type)) return coerceNumber(v);
      return typeof v === 'string' ? v : String(v);
  }
}

function jsonDeserialize(model: ServiceModel, target: string, v: unknown, useJsonName: boolean): unknown {
  if (v === null || v === undefined) return v;
  const shape = resolve(model, target);
  switch (shape.type) {
    case 'structure':
    case 'union': {
      if (!isRecord(v)) return v;
      const out: Record<string, unknown> = {};
      for (const [name, m] of members(shape)) {
        const key = useJsonName ? (m.traits?.jsonName as string) ?? name : name;
        if (key in v) out[name] = jsonDeserialize(model, m.target, v[key], useJsonName);
      }
      return out;
    }
    case 'list':
    case 'set':
      return Array.isArray(v) ? v.map((x) => jsonDeserialize(model, shape.member!.target, x, useJsonName)) : v;
    case 'map': {
      if (!isRecord(v)) return v;
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = jsonDeserialize(model, shape.value!.target, x, useJsonName);
      return out;
    }
    case 'timestamp':
      return parseTimestamp(v);
    case 'blob':
      return typeof v === 'string' ? blobToDisplay(Buffer.from(v, 'base64')) : v;
    default:
      return v;
  }
}

// ---------------------------------------------------------------- query (awsQuery / ec2Query)

function queryName(m: ShapeMemberRef, name: string, ec2: boolean): string {
  if (ec2) {
    const q = m.traits?.['aws.ec2QueryName'] as string | undefined;
    if (q) return q;
    const x = m.traits?.xmlName as string | undefined;
    const base = x ?? name;
    return base.charAt(0).toUpperCase() + base.slice(1);
  }
  return (m.traits?.xmlName as string) ?? name;
}

function querySerialize(model: ServiceModel, ref: ShapeMemberRef, v: unknown, prefix: string, out: Record<string, string>, ec2: boolean) {
  if (v === null || v === undefined) return;
  const shape = resolve(model, ref.target);
  switch (shape.type) {
    case 'structure':
    case 'union': {
      if (!isRecord(v)) throw new ClientValidationError(`Expected an object for ${prefix || ref.target}`);
      for (const [name, m] of members(shape)) {
        if (!(name in v)) continue;
        const key = queryName(m, name, ec2);
        querySerialize(model, m, v[name], prefix ? `${prefix}.${key}` : key, out, ec2);
      }
      return;
    }
    case 'list':
    case 'set': {
      const arr = Array.isArray(v) ? v : [v];
      const flattened = ec2 || effectiveTrait(model, ref, 'xmlFlattened') !== undefined;
      if (arr.length === 0) { if (!ec2) out[prefix] = ''; return; }
      const memberName = flattened ? '' : `.${(shape.member?.traits?.xmlName as string) ?? 'member'}`;
      arr.forEach((x, i) => querySerialize(model, shape.member!, x, `${prefix}${memberName}.${i + 1}`, out, ec2));
      return;
    }
    case 'map': {
      if (!isRecord(v)) throw new ClientValidationError(`Expected an object map for ${prefix}`);
      const flattened = effectiveTrait(model, ref, 'xmlFlattened') !== undefined;
      const keyName = (shape.key?.traits?.xmlName as string) ?? 'key';
      const valName = (shape.value?.traits?.xmlName as string) ?? 'value';
      Object.entries(v).forEach(([k, x], i) => {
        const base = flattened ? `${prefix}.${i + 1}` : `${prefix}.entry.${i + 1}`;
        out[`${base}.${keyName}`] = k;
        querySerialize(model, shape.value!, x, `${base}.${valName}`, out, ec2);
      });
      return;
    }
    case 'boolean':
      out[prefix] = String(coerceBoolean(v));
      return;
    default:
      out[prefix] = scalarToString(model, ref, v, 'date-time');
  }
}

// ---------------------------------------------------------------- XML

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  // Leaf text is significant (an S3 key may be "report "), so values are not
  // trimmed; whitespace-only text between child elements is dropped below.
  trimValues: false,
  processEntities: true,
  htmlEntities: true,
});

const isBlank = (v: unknown) => typeof v === 'string' && v.trim() === '';

function dropIndentation(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(dropIndentation);
  if (!isRecord(node)) return node;
  const out: Record<string, unknown> = {};
  const hasChildren = Object.keys(node).some((k) => k !== '#text' && !k.startsWith('@_'));
  for (const [k, v] of Object.entries(node)) {
    if (k === '#text' && hasChildren && isBlank(v)) continue;
    out[k] = k.startsWith('@_') ? v : dropIndentation(v);
  }
  return out;
}

export function parseXml(text: string): Record<string, unknown> {
  return dropIndentation(xmlParser.parse(text)) as Record<string, unknown>;
}

function asArray<T>(v: T | T[] | undefined): T[] {
  if (v === undefined || v === null || v === '') return [];
  return Array.isArray(v) ? v : [v];
}

function xmlText(v: unknown): string {
  if (isRecord(v)) return String(v['#text'] ?? '');
  return v === undefined || v === null ? '' : String(v);
}

function xmlScalar(shape: Shape, v: unknown): unknown {
  const raw = xmlText(v);
  const t = raw.trim();
  if (shape.type === 'boolean') return t === 'true';
  if (NUMERIC.has(shape.type)) return t === '' ? undefined : Number(t);
  if (shape.type === 'timestamp') return parseTimestamp(t);
  if (shape.type === 'blob') return blobToDisplay(Buffer.from(t, 'base64'));
  return raw;
}

function xmlMemberName(m: ShapeMemberRef, name: string): string {
  return (m.traits?.xmlName as string) ?? name;
}

function xmlDeserialize(model: ServiceModel, target: string, node: unknown): unknown {
  const shape = resolve(model, target);
  switch (shape.type) {
    case 'structure':
    case 'union': {
      // An element with only indentation inside (<Owner>\n</Owner>) is an empty structure.
      if (!isRecord(node)) return node === undefined || isBlank(node) ? {} : xmlText(node);
      const out: Record<string, unknown> = {};
      for (const [name, m] of members(shape)) {
        if (m.traits?.httpHeader !== undefined || m.traits?.httpResponseCode !== undefined || m.traits?.httpPrefixHeaders !== undefined) continue;
        const elName = xmlMemberName(m, name);
        if (m.traits?.xmlAttribute !== undefined) {
          const a = node[`@_${elName}`];
          if (a !== undefined) out[name] = xmlScalar(resolve(model, m.target), a);
          continue;
        }
        const ms = resolve(model, m.target);
        const flattened = effectiveTrait(model, m, 'xmlFlattened') !== undefined;
        if ((ms.type === 'list' || ms.type === 'set') && flattened) {
          if (node[elName] !== undefined) out[name] = asArray(node[elName]).map((x) => xmlDeserialize(model, ms.member!.target, x));
          continue;
        }
        if (ms.type === 'map' && flattened) {
          if (node[elName] !== undefined) out[name] = xmlMap(model, ms, asArray(node[elName]));
          continue;
        }
        if (node[elName] === undefined) continue;
        out[name] = xmlDeserialize(model, m.target, node[elName]);
      }
      return out;
    }
    case 'list':
    case 'set': {
      const memberName = (shape.member?.traits?.xmlName as string) ?? 'member';
      const items = isRecord(node) ? asArray(node[memberName]) : [];
      return items.map((x) => xmlDeserialize(model, shape.member!.target, x));
    }
    case 'map': {
      const entries = isRecord(node) ? asArray(node.entry as unknown) : [];
      return xmlMap(model, shape, entries);
    }
    default:
      return xmlScalar(shape, node);
  }
}

function xmlMap(model: ServiceModel, shape: Shape, entries: unknown[]): Record<string, unknown> {
  const keyName = (shape.key?.traits?.xmlName as string) ?? 'key';
  const valName = (shape.value?.traits?.xmlName as string) ?? 'value';
  const out: Record<string, unknown> = {};
  for (const e of entries) {
    if (!isRecord(e)) continue;
    out[xmlText(e[keyName])] = xmlDeserialize(model, shape.value!.target, e[valName]);
  }
  return out;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function xmlSerialize(model: ServiceModel, ref: ShapeMemberRef, v: unknown, elName: string, ns?: string): string {
  if (v === null || v === undefined) return '';
  const shape = resolve(model, ref.target);
  const nsTrait = (ref.traits?.xmlNamespace ?? shape.traits?.xmlNamespace) as { uri: string } | undefined;
  const nsAttr = nsTrait ? ` xmlns="${escapeXml(nsTrait.uri)}"` : ns ? ` xmlns="${escapeXml(ns)}"` : '';
  switch (shape.type) {
    case 'structure':
    case 'union': {
      if (!isRecord(v)) throw new ClientValidationError(`Expected an object for ${elName}`);
      let attrs = '';
      let inner = '';
      for (const [name, m] of members(shape)) {
        if (!(name in v)) continue;
        const child = xmlMemberName(m, name);
        if (m.traits?.xmlAttribute !== undefined) {
          attrs += ` ${child}="${escapeXml(String(v[name]))}"`;
          continue;
        }
        const ms = resolve(model, m.target);
        if ((ms.type === 'list' || ms.type === 'set') && effectiveTrait(model, m, 'xmlFlattened') !== undefined) {
          for (const x of asArray(v[name] as unknown)) inner += xmlSerialize(model, ms.member!, x, child);
          continue;
        }
        inner += xmlSerialize(model, m, v[name], child);
      }
      return `<${elName}${nsAttr}${attrs}>${inner}</${elName}>`;
    }
    case 'list':
    case 'set': {
      const memberName = (shape.member?.traits?.xmlName as string) ?? 'member';
      const inner = asArray(v as unknown).map((x) => xmlSerialize(model, shape.member!, x, memberName)).join('');
      return `<${elName}${nsAttr}>${inner}</${elName}>`;
    }
    case 'map': {
      if (!isRecord(v)) throw new ClientValidationError(`Expected an object map for ${elName}`);
      const keyName = (shape.key?.traits?.xmlName as string) ?? 'key';
      const valName = (shape.value?.traits?.xmlName as string) ?? 'value';
      const inner = Object.entries(v).map(([k, x]) => `<entry><${keyName}>${escapeXml(k)}</${keyName}>${xmlSerialize(model, shape.value!, x, valName)}</entry>`).join('');
      return `<${elName}${nsAttr}>${inner}</${elName}>`;
    }
    case 'boolean':
      return `<${elName}${nsAttr}>${coerceBoolean(v)}</${elName}>`;
    default:
      return `<${elName}${nsAttr}>${escapeXml(scalarToString(model, ref, v, 'date-time'))}</${elName}>`;
  }
}

// ---------------------------------------------------------------- REST bindings

function encodeLabel(v: string, greedy: boolean): string {
  if (greedy) return v.split('/').map((s) => encodeURIComponent(s)).join('/');
  return encodeURIComponent(v);
}

function restSerialize(model: ServiceModel, opName: string, op: OperationModel, input: Record<string, unknown>, xml: boolean): WireRequest {
  if (!op.http) throw new ClientValidationError(`${opName} has no HTTP binding in the model`);
  const [rawPath, rawQuery] = op.http.uri.split('?');
  const query: Record<string, string | string[]> = {};
  if (rawQuery) {
    for (const part of rawQuery.split('&')) {
      const [k, val] = part.split('=');
      if (k) query[decodeURIComponent(k)] = val === undefined ? '' : decodeURIComponent(val);
    }
  }
  const headers: Record<string, string> = {};
  const shape = resolve(model, op.input);
  const bodyMembers: Record<string, unknown> = {};
  let payload: { ref: ShapeMemberRef; name: string; value: unknown } | undefined;
  let path = rawPath;
  const ts = (m: ShapeMemberRef, v: unknown, def: string) => scalarToString(model, m, v, def);

  for (const [name, m] of members(shape)) {
    const v = input[name];
    const t = m.traits ?? {};
    if (t.httpLabel !== undefined) {
      if (v === undefined || v === null || v === '') throw new ClientValidationError(`Missing required path parameter: ${name}`);
      const value = ts(m, v, 'date-time');
      path = path.replace(new RegExp(`\\{${name}(\\+?)\\}`), (_s, plus) => encodeLabel(value, plus === '+'));
      continue;
    }
    if (v === undefined || v === null) continue;
    if (t.httpQuery !== undefined) {
      const qs = resolve(model, m.target);
      if (qs.type === 'list' || qs.type === 'set') query[t.httpQuery as string] = asArray(v as unknown).map((x) => ts(qs.member!, x, 'date-time'));
      else query[t.httpQuery as string] = ts(m, v, 'date-time');
    } else if (t.httpQueryParams !== undefined) {
      if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (!(k in query)) query[k] = Array.isArray(x) ? x.map(String) : String(x);
    } else if (t.httpHeader !== undefined) {
      const hs = resolve(model, m.target);
      if (hs.type === 'list' || hs.type === 'set') headers[(t.httpHeader as string).toLowerCase()] = asArray(v as unknown).map((x) => ts(hs.member!, x, 'http-date')).join(', ');
      else if (hs.type === 'string' && hs.traits?.mediaType) headers[(t.httpHeader as string).toLowerCase()] = Buffer.from(String(v)).toString('base64');
      else headers[(t.httpHeader as string).toLowerCase()] = ts(m, v, 'http-date');
    } else if (t.httpPrefixHeaders !== undefined) {
      if (isRecord(v)) for (const [k, x] of Object.entries(v)) headers[`${t.httpPrefixHeaders as string}${k}`.toLowerCase()] = String(x);
    } else if (t.httpPayload !== undefined) {
      payload = { ref: m, name, value: v };
    } else {
      bodyMembers[name] = v;
    }
  }
  const unresolved = path.match(/\{(\w+)\+?\}/);
  if (unresolved) throw new ClientValidationError(`Missing required path parameter: ${unresolved[1]}`);

  let body: Buffer | undefined;
  if (payload) {
    const ps = resolve(model, payload.ref.target);
    if (ps.type === 'blob') {
      body = toBlob(payload.value);
      headers['content-type'] ??= (ps.traits?.mediaType as string) ?? 'application/octet-stream';
    } else if (ps.type === 'string' || ps.type === 'enum') {
      body = Buffer.from(String(payload.value), 'utf8');
      headers['content-type'] ??= (ps.traits?.mediaType as string) ?? 'text/plain';
    } else if (xml) {
      const el = (payload.ref.traits?.xmlName as string) ?? (ps.traits?.xmlName as string) ?? payload.ref.target;
      body = Buffer.from(xmlSerialize(model, payload.ref, payload.value, el, model.xmlNamespace), 'utf8');
      headers['content-type'] ??= 'application/xml';
    } else {
      body = Buffer.from(JSON.stringify(jsonSerialize(model, payload.ref.target, payload.value, true)), 'utf8');
      headers['content-type'] ??= 'application/json';
    }
  } else if (Object.keys(bodyMembers).length > 0) {
    if (xml) {
      const root = (shape.traits?.xmlName as string) ?? (op.input ?? `${opName}Request`);
      const ref: ShapeMemberRef = { target: op.input! };
      const filtered: Record<string, unknown> = bodyMembers;
      body = Buffer.from(xmlSerialize(model, ref, filtered, root, model.xmlNamespace), 'utf8');
      headers['content-type'] = 'application/xml';
    } else {
      const full = jsonSerialize(model, op.input!, bodyMembers, true) as Record<string, unknown>;
      body = Buffer.from(JSON.stringify(full), 'utf8');
      headers['content-type'] = 'application/json';
    }
  } else if (!xml && ['POST', 'PUT', 'PATCH'].includes(op.http.method) && op.input && members(shape).length > 0) {
    body = Buffer.from('{}');
    headers['content-type'] = 'application/json';
  }
  return { method: op.http.method, path, query, headers, body };
}

function restDeserialize(model: ServiceModel, op: OperationModel, res: WireResponse, xml: boolean): Record<string, unknown> {
  const shape = resolve(model, op.output);
  const out: Record<string, unknown> = {};
  let payloadHandled = false;
  for (const [name, m] of members(shape)) {
    const t = m.traits ?? {};
    if (t.httpHeader !== undefined) {
      const h = res.headers[(t.httpHeader as string).toLowerCase()];
      if (h === undefined) continue;
      const hs = resolve(model, m.target);
      if (hs.type === 'list' || hs.type === 'set') out[name] = h.split(',').map((s) => s.trim());
      else if (hs.type === 'string' && hs.traits?.mediaType) out[name] = Buffer.from(h, 'base64').toString('utf8');
      else out[name] = xmlScalar(hs, h);
    } else if (t.httpPrefixHeaders !== undefined) {
      const prefix = (t.httpPrefixHeaders as string).toLowerCase();
      const map: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) if (k.startsWith(prefix)) map[k.slice(prefix.length)] = v;
      if (Object.keys(map).length) out[name] = map;
    } else if (t.httpResponseCode !== undefined) {
      out[name] = res.status;
    } else if (t.httpPayload !== undefined) {
      payloadHandled = true;
      const ps = resolve(model, m.target);
      if (res.body.length === 0) continue;
      if (ps.type === 'blob') out[name] = blobToDisplay(res.body);
      else if (ps.type === 'string' || ps.type === 'enum') out[name] = res.body.toString('utf8');
      else if (xml) {
        const doc = parseXml(res.body.toString('utf8'));
        const root = Object.keys(doc).find((k) => !k.startsWith('?'));
        out[name] = xmlDeserialize(model, m.target, root ? doc[root] : doc);
      } else out[name] = jsonDeserialize(model, m.target, safeJson(res.body), true);
    }
  }
  if (!payloadHandled && res.body.length > 0) {
    let parsed: Record<string, unknown>;
    if (xml) {
      const doc = parseXml(res.body.toString('utf8'));
      const root = Object.keys(doc).find((k) => !k.startsWith('?'));
      parsed = (xmlDeserialize(model, op.output!, root ? doc[root] : doc) as Record<string, unknown>) ?? {};
    } else {
      parsed = (jsonDeserialize(model, op.output!, safeJson(res.body), true) as Record<string, unknown>) ?? {};
    }
    for (const [k, v] of Object.entries(parsed)) if (!(k in out)) out[k] = v;
  }
  return out;
}

function safeJson(buf: Buffer): unknown {
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------- public API

export function serializeRequest(model: ServiceModel, opName: string, input: Record<string, unknown> = {}): WireRequest {
  const op = model.operations[opName];
  if (!op) throw new ClientValidationError(`Unknown operation ${model.id}.${opName}`);
  const shape = resolve(model, op.input);
  for (const [name, m] of members(shape)) {
    if (m.traits?.required !== undefined && (input[name] === undefined || input[name] === null) && m.traits?.idempotencyToken === undefined && m.traits?.default === undefined) {
      throw new ClientValidationError(`Missing required parameter: ${name}`);
    }
  }
  for (const [name, m] of members(shape)) {
    if (m.traits?.idempotencyToken !== undefined && input[name] === undefined) input = { ...input, [name]: crypto.randomUUID() };
  }
  switch (model.protocol) {
    case 'awsJson1_0':
    case 'awsJson1_1': {
      const body = op.input ? jsonSerialize(model, op.input, input, false) : {};
      return {
        method: 'POST', path: '/', query: {},
        headers: { 'content-type': `application/x-amz-json-${model.protocol === 'awsJson1_0' ? '1.0' : '1.1'}`, 'x-amz-target': `${model.targetPrefix}.${opName}` },
        body: Buffer.from(JSON.stringify(body ?? {}), 'utf8'),
      };
    }
    case 'awsQuery':
    case 'ec2Query': {
      const params: Record<string, string> = { Action: opName, Version: model.version };
      if (op.input) querySerialize(model, { target: op.input }, input, '', params, model.protocol === 'ec2Query');
      return {
        method: 'POST', path: '/', query: {},
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
        body: Buffer.from(new URLSearchParams(params).toString(), 'utf8'),
      };
    }
    case 'restJson1':
      return restSerialize(model, opName, op, input, false);
    case 'restXml':
      return restSerialize(model, opName, op, input, true);
    case 'rpcv2Cbor': {
      const body = op.input ? cborPrepare(model, op.input, input) : {};
      return {
        method: 'POST', path: `/service/${model.targetPrefix}/operation/${opName}`, query: {},
        headers: { 'content-type': 'application/cbor', accept: 'application/cbor', 'smithy-protocol': 'rpc-v2-cbor' },
        body: Buffer.from(cborg.encode(body)),
      };
    }
    default:
      throw new ClientValidationError(`Protocol ${model.protocol} is not supported yet`);
  }
}

function cborPrepare(model: ServiceModel, target: string, v: unknown): unknown {
  if (v === null || v === undefined) return v;
  const shape = resolve(model, target);
  switch (shape.type) {
    case 'structure':
    case 'union': {
      if (!isRecord(v)) return v;
      const out: Record<string, unknown> = {};
      for (const [name, m] of members(shape)) if (name in v) out[name] = cborPrepare(model, m.target, v[name]);
      return out;
    }
    case 'list':
    case 'set':
      return asArray(v as unknown).map((x) => cborPrepare(model, shape.member!.target, x));
    case 'map': {
      const out: Record<string, unknown> = {};
      if (isRecord(v)) for (const [k, x] of Object.entries(v)) out[k] = cborPrepare(model, shape.value!.target, x);
      return out;
    }
    case 'timestamp':
      // Smithy rpcv2Cbor: timestamps are tag 1 (epoch-based date/time) around epoch seconds.
      return new cborg.Tagged(1, toDate(v).getTime() / 1000);
    case 'blob':
      return new Uint8Array(toBlob(v));
    case 'boolean':
      return coerceBoolean(v);
    default:
      return NUMERIC.has(shape.type) ? coerceNumber(v) : v;
  }
}

function cborDecode(buf: Buffer): unknown {
  // cborg tag decoders receive a control function that decodes the tagged content.
  const tags: cborg.TagDecoder[] = [];
  tags[1] = (decode) => new Date(Number(decode()) * 1000).toISOString();
  return cborg.decode(new Uint8Array(buf), { tags, useMaps: false });
}

function fromCbor(model: ServiceModel, target: string, v: unknown): unknown {
  if (v instanceof Uint8Array) return blobToDisplay(Buffer.from(v));
  const shape = resolve(model, target);
  if (shape.type === 'timestamp') return parseTimestamp(v);
  if ((shape.type === 'structure' || shape.type === 'union') && isRecord(v)) {
    const out: Record<string, unknown> = {};
    for (const [name, m] of members(shape)) if (name in v) out[name] = fromCbor(model, m.target, v[name]);
    return out;
  }
  if ((shape.type === 'list' || shape.type === 'set') && Array.isArray(v)) return v.map((x) => fromCbor(model, shape.member!.target, x));
  if (shape.type === 'map' && isRecord(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = fromCbor(model, shape.value!.target, x);
    return out;
  }
  return v;
}

export function parseResponse(model: ServiceModel, opName: string, res: WireResponse): { output?: unknown; error?: ParsedError } {
  const op = model.operations[opName];
  if (res.status >= 300) return { error: parseError(res) };
  switch (model.protocol) {
    case 'awsJson1_0':
    case 'awsJson1_1':
      return { output: op.output ? jsonDeserialize(model, op.output, safeJson(res.body), false) : {} };
    case 'restJson1':
      return { output: restDeserialize(model, op, res, false) };
    case 'restXml':
      return { output: restDeserialize(model, op, res, true) };
    case 'awsQuery':
    case 'ec2Query': {
      if (!op.output || res.body.length === 0) return { output: {} };
      const doc = parseXml(res.body.toString('utf8'));
      const root = doc[`${opName}Response`] as Record<string, unknown> | undefined;
      const node = model.protocol === 'awsQuery' ? root?.[`${opName}Result`] : root;
      return { output: xmlDeserialize(model, op.output, node ?? {}) };
    }
    case 'rpcv2Cbor':
      return { output: op.output && res.body.length ? fromCbor(model, op.output, cborDecode(res.body)) : {} };
    default:
      return { output: safeJson(res.body) };
  }
}

function sanitizeCode(code: string): string {
  let c = code.trim();
  if (c.includes('#')) c = c.slice(c.lastIndexOf('#') + 1);
  if (c.includes(':')) c = c.slice(0, c.indexOf(':'));
  return c;
}

/** Protocol-agnostic error extraction; also used by the proxy to label calls. */
export function parseError(res: WireResponse): ParsedError {
  const headerType = res.headers['x-amzn-errortype'];
  const text = res.body.toString('utf8');
  const ct = res.headers['content-type'] ?? '';
  if (ct.includes('cbor') && res.body.length) {
    try {
      const d = cborDecode(res.body) as Record<string, unknown>;
      return { code: sanitizeCode(String(d.__type ?? headerType ?? `Http${res.status}`)), message: String(d.message ?? d.Message ?? '') };
    } catch { /* fall through */ }
  }
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    try {
      const d = JSON.parse(trimmed) as Record<string, unknown>;
      const code = (d.__type ?? d.code ?? d.Code ?? headerType) as string | undefined;
      return { code: sanitizeCode(code ?? `Http${res.status}`), message: String(d.message ?? d.Message ?? d.errorMessage ?? '') };
    } catch { /* fall through */ }
  }
  if (trimmed.startsWith('<')) {
    const code = trimmed.match(/<Code>([^<]*)<\/Code>/)?.[1];
    const message = trimmed.match(/<Message>([^<]*)<\/Message>/)?.[1];
    if (code) return { code: sanitizeCode(code), message: decodeXmlEntities(message ?? '') };
  }
  if (headerType) return { code: sanitizeCode(headerType), message: text.slice(0, 500) };
  return { code: res.status === 501 ? 'NotImplemented' : `Http${res.status}`, message: text.slice(0, 500) };
}

function decodeXmlEntities(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}
