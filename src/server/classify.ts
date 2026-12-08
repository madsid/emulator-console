import type { ServiceModel } from '../shared/types.js';
import type { Catalog } from './catalog.js';
import * as cborg from 'cborg';
import { members, resolve } from './aws/shapes.js';

export interface Classified { service: string | null; operation: string | null }

interface RestMatcher {
  operation: string;
  method: string;
  segments: Array<{ kind: 'literal'; value: string } | { kind: 'label'; greedy: boolean }>;
  queryLiterals: Array<{ key: string; value?: string; optional: boolean }>;
  requiredQuery: string[];
  requiredHeaders: string[];
  literalCount: number;
}

const restCache = new Map<string, RestMatcher[]>();

function compile(model: ServiceModel): RestMatcher[] {
  const cached = restCache.get(model.id);
  if (cached) return cached;
  const out: RestMatcher[] = [];
  for (const [name, op] of Object.entries(model.operations)) {
    if (!op.http) continue;
    const [p, q] = op.http.uri.split('?');
    const segments = p.split('/').filter(Boolean).map((s) => {
      const m = s.match(/^\{(\w+)(\+?)\}$/);
      return m ? { kind: 'label' as const, greedy: m[2] === '+' } : { kind: 'literal' as const, value: s };
    });
    const queryLiterals = (q ?? '').split('&').filter(Boolean).map((part) => {
      const [key, value] = part.split('=');
      return { key, value, optional: key === 'x-id' };
    });
    const input = resolve(model, op.input);
    const required = members(input).filter(([, m]) => m.traits?.required !== undefined);
    const requiredQuery = required.map(([, m]) => m.traits?.httpQuery as string | undefined).filter((x): x is string => Boolean(x));
    const requiredHeaders = required.map(([, m]) => (m.traits?.httpHeader as string | undefined)?.toLowerCase()).filter((x): x is string => Boolean(x));
    out.push({ operation: name, method: op.http.method.toUpperCase(), segments, queryLiterals, requiredQuery, requiredHeaders, literalCount: segments.filter((s) => s.kind === 'literal').length });
  }
  restCache.set(model.id, out);
  return out;
}

function matchScore(m: RestMatcher, method: string, segs: string[], query: URLSearchParams, headers: Record<string, string | string[] | undefined>): number {
  if (m.method !== method) return -1;
  for (const q of m.requiredQuery) if (!query.has(q)) return -1;
  for (const h of m.requiredHeaders) if (headers[h] === undefined) return -1;
  let i = 0;
  for (let k = 0; k < m.segments.length; k++) {
    const s = m.segments[k];
    if (s.kind === 'label' && s.greedy) {
      if (i >= segs.length) return -1;
      i = segs.length;
      continue;
    }
    if (i >= segs.length) return -1;
    if (s.kind === 'literal' && s.value !== segs[i]) return -1;
    i++;
  }
  if (i !== segs.length) return -1;
  let score = m.literalCount * 10 + (m.segments.some((s) => s.kind === 'label' && s.greedy) ? 0 : 1) + (m.requiredQuery.length + m.requiredHeaders.length) * 20;
  for (const ql of m.queryLiterals) {
    const has = query.has(ql.key) && (ql.value === undefined || query.get(ql.key) === ql.value);
    if (!has && !ql.optional) return -1;
    if (has) score += ql.optional ? 50 : 100;
  }
  return score;
}

export function signingNameOf(headers: Record<string, string | string[] | undefined>, query: URLSearchParams): string | undefined {
  const auth = headers.authorization;
  const a = Array.isArray(auth) ? auth[0] : auth;
  const cred = a?.match(/Credential=[^/]+\/\d{8}\/[^/]+\/([^/]+)\/aws4_request/)?.[1] ?? query.get('X-Amz-Credential')?.split('/')[3];
  return cred;
}

export function classifyRequest(catalog: Catalog, method: string, rawPath: string, headers: Record<string, string | string[] | undefined>, body: Buffer | null): Classified {
  const url = new URL(rawPath, 'http://x');
  const query = url.searchParams;
  const h = (k: string) => { const v = headers[k]; return Array.isArray(v) ? v[0] : v; };

  const target = h('x-amz-target');
  if (target && target.includes('.')) {
    const idx = target.lastIndexOf('.');
    const svc = catalog.byTargetPrefix(target.slice(0, idx));
    return { service: svc?.id ?? null, operation: target.slice(idx + 1) };
  }

  const cbor = url.pathname.match(/^\/service\/([^/]+)\/operation\/([^/]+)$/);
  if (cbor) {
    const svc = catalog.byTargetPrefix(decodeURIComponent(cbor[1]));
    return { service: svc?.id ?? null, operation: decodeURIComponent(cbor[2]) };
  }

  const signing = signingNameOf(headers, query);
  const candidates = signing ? catalog.bySigningName(signing) : [];

  const ct = h('content-type') ?? '';
  let action = query.get('Action');
  if (!action && body && ct.includes('x-www-form-urlencoded')) action = new URLSearchParams(body.toString('utf8')).get('Action');
  if (action) {
    const svc = candidates.find((s) => s.protocol === 'awsQuery' || s.protocol === 'ec2Query' || s.protocols.includes('awsQuery')) ?? candidates[0];
    return { service: svc?.id ?? signing ?? null, operation: action };
  }

  const segs = url.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  const restCandidates = (candidates.length ? candidates : catalog.services.filter((s) => s.id === 's3'))
    .filter((s) => s.protocol === 'restJson1' || s.protocol === 'restXml');
  let best: { service: string; operation: string; score: number } | undefined;
  for (const s of restCandidates) {
    const model = catalog.model(s.id);
    if (!model) continue;
    for (const m of compile(model)) {
      const score = matchScore(m, method.toUpperCase(), segs, query, headers);
      if (score >= 0 && (!best || score > best.score)) best = { service: s.id, operation: m.operation, score };
    }
  }
  if (best) return { service: best.service, operation: best.operation };
  return { service: candidates[0]?.id ?? signing ?? null, operation: null };
}

/** Summarizes an SDK user agent: an explicit app id (AWS_SDK_UA_APP_ID) wins. */
export function clientOf(userAgent: string | undefined): string | null {
  if (!userAgent) return null;
  const app = userAgent.match(/(?:^|\s)app\/([^\s]+)/)?.[1];
  if (app) return app;
  const patterns: Array<[RegExp, string]> = [
    [/aws-cli\/([\d.]+)/, 'aws-cli'], [/Boto3\/([\d.]+)/, 'boto3'], [/botocore\/([\d.]+)/, 'botocore'],
    [/aws-sdk-js\/([\d.]+)/, 'sdk-js'], [/aws-sdk-java\/([\d.]+)/, 'sdk-java'], [/aws-sdk-go-v2\/([\d.]+)/, 'sdk-go-v2'],
    [/aws-sdk-go\/([\d.]+)/, 'sdk-go'], [/aws-sdk-rust\/([\d.]+)/, 'sdk-rust'], [/aws-sdk-dotnet[^/]*\/([\d.]+)/, 'sdk-dotnet'],
    [/aws-sdk-php\/([\d.]+)/, 'sdk-php'], [/aws-sdk-ruby3?\/([\d.]+)/, 'sdk-ruby'], [/aws-sdk-kotlin\/([\d.]+)/, 'sdk-kotlin'],
    [/aws-sdk-swift\/([\d.]+)/, 'sdk-swift'], [/aws-sdk-cpp\/([\d.]+)/, 'sdk-cpp'], [/terraform/i, 'terraform'], [/emulator-console\/([\d.]+)/, 'emulator-console'],
  ];
  for (const [re, name] of patterns) {
    const m = userAgent.match(re);
    if (m) return m[1] ? `${name} ${m[1]}` : name;
  }
  return userAgent.split(/\s/)[0].slice(0, 40);
}

// ---------------------------------------------------------------- redaction

const ALWAYS_SENSITIVE = new Set(['password', 'secretstring', 'secretbinary', 'secretaccesskey', 'sessiontoken', 'privatekey',
  'clientsecret', 'newpassword', 'previouspassword', 'proposedpassword', 'masteruserpassword', 'authtoken', 'refreshtoken',
  'accesstoken', 'idtoken', 'certificateprivatekey', 'plaintext', 'secret']);

const sensitiveCache = new Map<string, Set<string>>();

/** Lower-cased member names marked @sensitive anywhere in the operation's input/output closure. */
function sensitiveNames(model: ServiceModel | undefined, operation: string | null): Set<string> {
  if (!model || !operation) return ALWAYS_SENSITIVE;
  const key = `${model.id}.${operation}`;
  const cached = sensitiveCache.get(key);
  if (cached) return cached;
  const names = new Set(ALWAYS_SENSITIVE);
  const op = model.operations[operation];
  const seen = new Set<string>();
  const visit = (target?: string) => {
    if (!target || seen.has(target)) return;
    seen.add(target);
    const shape = resolve(model, target);
    for (const [n, m] of members(shape)) {
      if (m.traits?.sensitive !== undefined || resolve(model, m.target).traits?.sensitive !== undefined) names.add(n.toLowerCase());
      visit(m.target);
    }
    if (shape.member) visit(shape.member.target);
    if (shape.value) visit(shape.value.target);
  };
  visit(op?.input);
  visit(op?.output);
  sensitiveCache.set(key, names);
  return names;
}

const REDACTED = '«redacted»';

/** Stored instead of a body that may hold secrets but could not be parsed to redact them. */
export function unparseablePlaceholder(bytes: number, why = 'could not be parsed for redaction'): Buffer {
  return Buffer.from(`[body not stored: ${why}, ${bytes} bytes]`);
}

function isPlainContainer(v: unknown): v is Record<string, unknown> | unknown[] {
  return Array.isArray(v) || (typeof v === 'object' && v !== null && !(v instanceof Uint8Array) && Object.getPrototypeOf(v) === Object.prototype);
}

function redactValue(v: unknown, names: Set<string>): unknown {
  if (Array.isArray(v)) return v.map((x) => redactValue(x, names));
  if (isPlainContainer(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = names.has(k.toLowerCase()) && x !== null && !isPlainContainer(x) ? REDACTED : redactValue(x, names);
    return out;
  }
  return v;
}

/**
 * Redacts a JSON document that JSON.parse rejected (normally because it was cut
 * at the capture limit) by lexing it: string/number/literal values that follow a
 * sensitive key are replaced, an unterminated last value included. Returns
 * undefined when the text is not a JSON prefix at all.
 */
export function redactJsonPrefix(text: string, names: Set<string>): string | undefined {
  let out = '';
  let i = 0;
  let pendingKey: string | undefined; // the key whose value comes next
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const closed = j < n;
      const literal = text.slice(i, closed ? j + 1 : n);
      let k = closed ? j + 1 : n;
      while (k < n && /\s/.test(text[k])) k++;
      if (closed && text[k] === ':') {
        let key: string;
        try { key = JSON.parse(literal) as string; } catch { key = literal.slice(1, -1); }
        out += literal;
        pendingKey = key.toLowerCase();
      } else {
        out += pendingKey !== undefined && names.has(pendingKey) ? `"${REDACTED}"` : literal;
        pendingKey = undefined;
      }
      i = closed ? j + 1 : n;
      continue;
    }
    if (/[-0-9a-z]/i.test(c)) {
      let j = i;
      while (j < n && /[-+.0-9a-z]/i.test(text[j])) j++;
      const token = text.slice(i, j);
      if (!/^(-?\d[-+.0-9eE]*|-|true|false|null|t|tr|tru|f|fa|fal|fals|n|nu|nul)$/.test(token)) return undefined;
      out += pendingKey !== undefined && names.has(pendingKey) && token !== 'null' ? `"${REDACTED}"` : token;
      pendingKey = undefined;
      i = j;
      continue;
    }
    if (!/[\s{}[\],:]/.test(c)) return undefined;
    if (c !== ':' && !/\s/.test(c)) pendingKey = undefined;
    out += c;
    i++;
  }
  return out;
}

// Elements, with optional namespace prefix and attributes, whose content is text
// or CDATA. The second pattern catches a last element cut off at the capture limit.
const XML_ELEMENT = /<((?:[\w.-]+:)?([\w.-]+))(\s[^<>]*)?>((?:<!\[CDATA\[[\s\S]*?\]\]>|[^<])*)<\/\1\s*>/g;
const XML_TRAILING = /<((?:[\w.-]+:)?([\w.-]+))(\s[^<>]*)?>((?:<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|[^<])*)$/;

function redactXml(text: string, names: Set<string>): string {
  const swap = (m: string, qname: string, local: string, attrs: string | undefined, closing: boolean) =>
    (names.has(local.toLowerCase()) ? `<${qname}${attrs ?? ''}>${REDACTED}${closing ? `</${qname}>` : ''}` : m);
  return text
    .replace(XML_ELEMENT, (m, qname: string, local: string, attrs: string | undefined) => swap(m, qname, local, attrs, true))
    .replace(XML_TRAILING, (m, qname: string, local: string, attrs: string | undefined) => swap(m, qname, local, attrs, false));
}

function decodeCbor(body: Buffer): unknown {
  // Keep tagged values (timestamps etc.) as their inner value; unknown tags must not throw.
  const passThrough: cborg.TagDecoder = (decode) => decode();
  const tags = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^\d+$/.test(k) ? passThrough : Reflect.get(t, k)) });
  return cborg.decode(new Uint8Array(body), { tags: tags as Record<number, cborg.TagDecoder>, useMaps: false });
}

/**
 * Redacts secrets in a (decoded) request or response body before it is stored.
 * Fails closed: a JSON, XML-ish, form or CBOR body that can't be parsed is replaced
 * by a placeholder rather than stored raw. Other payloads (S3 objects, binary
 * blobs) are kept as-is.
 */
export function redactBody(body: Buffer | null, contentType: string, model: ServiceModel | undefined, operation: string | null): Buffer | null {
  if (!body || body.length === 0) return body;
  const names = sensitiveNames(model, operation);
  const ct = contentType.toLowerCase();
  if (ct.includes('cbor') || (model?.protocol === 'rpcv2Cbor' && !ct)) {
    try { return Buffer.from(cborg.encode(redactValue(decodeCbor(body), names) as object)); } catch { return unparseablePlaceholder(body.length); }
  }
  const text = body.toString('utf8');
  if (ct.includes('json') || /^\s*[{[]/.test(text)) {
    try { return Buffer.from(JSON.stringify(redactValue(JSON.parse(text), names))); } catch { /* truncated or malformed */ }
    const partial = redactJsonPrefix(text, names);
    return partial === undefined ? unparseablePlaceholder(body.length) : Buffer.from(partial);
  }
  if (ct.includes('x-www-form-urlencoded')) {
    const p = new URLSearchParams(text);
    for (const [k] of [...p]) {
      const last = k.split('.').filter((x) => !/^\d+$/.test(x) && x !== 'member').pop() ?? k;
      if (names.has(last.toLowerCase())) p.set(k, REDACTED);
    }
    return Buffer.from(p.toString());
  }
  if (ct.includes('xml') || text.trimStart().startsWith('<')) return Buffer.from(redactXml(text, names));
  return body;
}

const SENSITIVE_QUERY = new Set(['x-amz-signature', 'x-amz-security-token', 'signature']);

/** Redacts presigned-URL signatures, session tokens and @sensitive query members in a raw query string. */
export function redactQuery(query: string, model?: ServiceModel, operation?: string | null): string {
  if (!query) return query;
  const names = sensitiveNames(model, operation ?? null);
  return query.split('&').map((part) => {
    const eq = part.indexOf('=');
    if (eq < 0) return part;
    let key = part.slice(0, eq);
    try { key = decodeURIComponent(key.replace(/\+/g, ' ')); } catch { /* keep raw */ }
    const lower = key.toLowerCase();
    return SENSITIVE_QUERY.has(lower) || names.has(lower) ? `${part.slice(0, eq)}=${encodeURIComponent(REDACTED)}` : part;
  }).join('&');
}

const SENSITIVE_HEADERS = new Set(['x-amz-security-token', 'cookie', 'set-cookie', 'proxy-authorization',
  'x-amz-server-side-encryption-customer-key', 'x-amz-server-side-encryption-customer-key-md5',
  'x-amz-copy-source-server-side-encryption-customer-key', 'x-amz-copy-source-server-side-encryption-customer-key-md5']);

export function redactHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    const key = k.toLowerCase();
    const val = Array.isArray(v) ? v.join(', ') : v;
    if (key === 'authorization') out[key] = /^AWS4-/i.test(val) ? val.replace(/Signature=[0-9a-f]*/gi, `Signature=${REDACTED}`) : REDACTED;
    else if (SENSITIVE_HEADERS.has(key)) out[key] = REDACTED;
    else out[key] = val;
  }
  return out;
}
