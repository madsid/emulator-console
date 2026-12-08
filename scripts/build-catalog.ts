/**
 * Builds Emulator Console's service catalog from an AWS Emulator source checkout and a
 * release fidelity report (scores.json[.gz]).
 *
 *   npm run catalog -- --emulator-src ../aws-emulator --scores ./scores.json.gz
 *
 * Output (committed to the repo so users don't need the 2 GB emulator checkout):
 *   catalog/index.json              service list + per-service fidelity summary
 *   catalog/services/<id>.json.gz   operations, compact shapes, stubs, known gaps
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

type Json = Record<string, any>;

const args = process.argv.slice(2);
function arg(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}
const SRC = path.resolve(arg('emulator-src') ?? '../emulator-src/aws-emulator');
const SCORES = arg('scores');
const OUT = path.resolve(arg('out') ?? 'catalog');

const KEEP_MEMBER_TRAITS = new Set([
  'smithy.api#required', 'smithy.api#httpLabel', 'smithy.api#httpQuery', 'smithy.api#httpQueryParams',
  'smithy.api#httpHeader', 'smithy.api#httpPrefixHeaders', 'smithy.api#httpPayload', 'smithy.api#httpResponseCode',
  'smithy.api#jsonName', 'smithy.api#xmlName', 'smithy.api#xmlFlattened', 'smithy.api#xmlAttribute',
  'smithy.api#xmlNamespace', 'smithy.api#timestampFormat', 'smithy.api#idempotencyToken', 'smithy.api#default',
  'smithy.api#hostLabel', 'aws.protocols#ec2QueryName', 'smithy.api#enumValue', 'smithy.api#sensitive',
]);
const KEEP_SHAPE_TRAITS = new Set([
  'smithy.api#enum', 'smithy.api#error', 'smithy.api#httpError', 'smithy.api#sensitive', 'smithy.api#streaming',
  'smithy.api#timestampFormat', 'smithy.api#xmlName', 'smithy.api#xmlNamespace', 'smithy.api#xmlFlattened',
  'aws.protocols#awsQueryError', 'smithy.api#mediaType', 'smithy.api#sparse', 'smithy.api#jsonName',
]);
function stripHtml(s: string | undefined, max = 280): string | undefined {
  if (!s) return undefined;
  const text = s.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  const sentence = text.match(/^(.+?[.!?])(\s|$)/)?.[1] ?? text;
  return sentence.length > max ? sentence.slice(0, max - 1) + '…' : sentence;
}

function serviceSlug(sdkId: string): string {
  return sdkId.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function readJsonMaybeGz(file: string): Json {
  const buf = fs.readFileSync(file);
  return JSON.parse((file.endsWith('.gz') ? zlib.gunzipSync(buf) : buf).toString('utf8'));
}

function stubbedOps(serviceDir: string): Set<string> {
  const dir = path.join(serviceDir, 'src', 'ops');
  const stubs = new Set<string>();
  if (!fs.existsSync(dir)) return stubs;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.rs')) continue;
    const head = fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 800);
    if (/^\/\/! SCAFFOLDED, NOT IMPLEMENTED/m.test(head)) {
      const op = head.match(/^\/\/! @op (\w+)/m)?.[1];
      if (op) stubs.add(op);
    }
  }
  return stubs;
}

interface Gap { title: string; file: string; severity?: string; kind: string }

function loadGaps(): Map<string, Map<string, Gap[]>> {
  // shapeId -> op -> gaps
  const out = new Map<string, Map<string, Gap[]>>();
  const dir = path.join(SRC, 'issues', 'things-that-do-not-work');
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.md')) continue;
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const head = text.slice(0, 4000);
    const shapeId = head.match(/^Issue-Shape-Id: (\S+)/m)?.[1];
    const keys = [...head.matchAll(/^Issue-Key: (.+)$/gm)].map((m) => m[1].split('|'));
    const title = head.match(/^# (.+)$/m)?.[1]?.trim() ?? f;
    const severity = head.match(/^Issue-Severity: (\S+)/m)?.[1];
    if (!shapeId || keys.length === 0) continue;
    const ops = new Set(keys.map((k) => k[1]).filter(Boolean));
    const kind = keys[0][2] ?? 'unknown';
    const byOp = out.get(shapeId) ?? new Map<string, Gap[]>();
    for (const op of ops) {
      const list = byOp.get(op) ?? [];
      list.push({ title, file: f, severity, kind });
      byOp.set(op, list);
    }
    out.set(shapeId, byOp);
  }
  return out;
}

interface OpScore { pass: number; fail: number }
interface ServiceScore { wirePass: number; wireFail: number; behavioralPass: number; behavioralFail: number; ops: Map<string, OpScore> }

function loadScores(): { meta: Json; byService: Map<string, ServiceScore> } {
  const byService = new Map<string, ServiceScore>();
  if (!SCORES) return { meta: {}, byService };
  const data = readJsonMaybeGz(SCORES);
  const get = (id: string) => {
    let s = byService.get(id);
    if (!s) { s = { wirePass: 0, wireFail: 0, behavioralPass: 0, behavioralFail: 0, ops: new Map() }; byService.set(id, s); }
    return s;
  };
  for (const u of data.units as Json[]) {
    if (u.outcome === 'skipped') continue;
    const pass = u.outcome === 'pass';
    for (const svc of u.services as string[]) {
      const s = get(svc);
      if (u.kind === 'wire') {
        if (pass) s.wirePass++; else s.wireFail++;
        // Only single-service traces can be attributed per operation.
        if (u.services.length === 1) {
          for (const step of (u.detail?.steps ?? []) as Json[]) {
            const op = s.ops.get(step.operation) ?? { pass: 0, fail: 0 };
            if (step.outcome === 'pass') op.pass++; else if (step.outcome === 'mismatch') op.fail++;
            s.ops.set(step.operation, op);
          }
        }
      } else if (pass) s.behavioralPass++; else s.behavioralFail++;
    }
  }
  return { meta: { commit: data.commit, scoredAt: data.scoredAt }, byService };
}

function collectOperations(model: Json, serviceShape: Json): string[] {
  const ops = new Set<string>(((serviceShape.operations ?? []) as Json[]).map((o) => o.target));
  const visit = (resId: string) => {
    const r = model.shapes[resId];
    if (!r) return;
    for (const k of ['create', 'put', 'read', 'update', 'delete', 'list']) if (r[k]) ops.add(r[k].target);
    for (const o of [...(r.operations ?? []), ...(r.collectionOperations ?? [])]) ops.add(o.target);
    for (const child of r.resources ?? []) visit(child.target);
  };
  for (const r of serviceShape.resources ?? []) visit(r.target);
  return [...ops];
}

function compactTraits(traits: Json | undefined, keep: Set<string>): Json | undefined {
  if (!traits) return undefined;
  const out: Json = {};
  for (const [k, v] of Object.entries(traits)) {
    if (keep.has(k)) out[k.replace(/^smithy\.api#/, '').replace(/^aws\.protocols#/, 'aws.')] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function shortId(id: string): string {
  if (id.startsWith('smithy.api#')) return id.slice('smithy.api#'.length);
  return id.split('#')[1] ?? id;
}

function buildShapes(model: Json, roots: string[]): Json {
  const shapes: Json = {};
  const queue = [...roots];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (id.startsWith('smithy.api#')) continue;
    const s = model.shapes[id];
    if (!s) continue;
    const name = shortId(id);
    const out: Json = { type: s.type };
    const traits = compactTraits(s.traits, KEEP_SHAPE_TRAITS);
    if (traits) out.traits = traits;
    const doc = stripHtml(s.traits?.['smithy.api#documentation'], 200);
    if (doc && (s.type === 'structure' || s.type === 'union')) out.doc = doc;
    const ref = (t: string) => { queue.push(t); return shortId(t); };
    if (s.members) {
      out.members = {};
      for (const [m, def] of Object.entries(s.members as Json)) {
        const md: Json = { target: ref(def.target) };
        const mt = compactTraits(def.traits, KEEP_MEMBER_TRAITS);
        if (mt) md.traits = mt;
        if (s.type === 'structure' || s.type === 'union') {
          const mdoc = stripHtml(def.traits?.['smithy.api#documentation'], 160);
          if (mdoc) md.doc = mdoc;
        }
        out.members[m] = md;
      }
    }
    if (s.member) out.member = { target: ref(s.member.target), traits: compactTraits(s.member.traits, KEEP_MEMBER_TRAITS) };
    if (s.key) out.key = { target: ref(s.key.target), traits: compactTraits(s.key.traits, KEEP_MEMBER_TRAITS) };
    if (s.value) out.value = { target: ref(s.value.target), traits: compactTraits(s.value.traits, KEEP_MEMBER_TRAITS) };
    shapes[name] = out;
  }
  return shapes;
}

function main() {
  if (!fs.existsSync(path.join(SRC, 'services'))) {
    console.error(`No emulator checkout at ${SRC}. Pass --emulator-src <path to aws/aws-emulator clone>.`);
    process.exit(1);
  }
  let emulatorCommit: string | undefined;
  try { emulatorCommit = execFileSync('git', ['-C', SRC, 'rev-parse', 'HEAD']).toString().trim(); } catch { /* not a git checkout */ }
  const gaps = loadGaps();
  const { meta: scoreMeta, byService } = loadScores();

  fs.rmSync(path.join(OUT, 'services'), { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'services'), { recursive: true });

  const index: Json[] = [];
  const seenIds = new Map<string, string>();
  const dirs = fs.readdirSync(path.join(SRC, 'services')).filter((d) => d.startsWith('service-')).sort();
  let totalBytes = 0;

  for (const dir of dirs) {
    const serviceDir = path.join(SRC, 'services', dir);
    const modelDir = path.join(serviceDir, 'smithy-model');
    if (!fs.existsSync(modelDir)) continue;
    const modelFile = fs.readdirSync(modelDir).find((f) => f.endsWith('.json'));
    if (!modelFile) continue;
    const model = readJsonMaybeGz(path.join(modelDir, modelFile));
    const entry = Object.entries(model.shapes as Json).find(([, v]) => v.type === 'service');
    if (!entry) continue;
    const [shapeId, svc] = entry;
    const t = svc.traits ?? {};
    const api = t['aws.api#service'] ?? {};
    const sdkId: string = api.sdkId ?? shortId(shapeId);
    let id = serviceSlug(sdkId);
    if (seenIds.has(id)) id = `${id}-${dir.replace(/^service-com-amazonaws-/, '')}`;
    seenIds.set(id, dir);

    const protocols = Object.keys(t).filter((k) => k.startsWith('aws.protocols#') || k.startsWith('smithy.protocols#'))
      .map((k) => k.split('#')[1]).filter((p) => p !== 'awsQueryCompatible');
    const order = ['awsJson1_0', 'awsJson1_1', 'restJson1', 'restXml', 'awsQuery', 'ec2Query', 'rpcv2Cbor'];
    protocols.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const protocol = protocols[0] ?? 'unknown';
    const opIds = collectOperations(model, svc);
    const stubs = stubbedOps(serviceDir);
    const svcGaps = gaps.get(shapeId) ?? new Map();
    const score = byService.get(shapeId);

    const operations: Json = {};
    const roots: string[] = [];
    for (const opId of opIds) {
      const op = model.shapes[opId];
      if (!op) continue;
      const name = shortId(opId);
      const ot = op.traits ?? {};
      const o: Json = {};
      if (op.input) { o.input = shortId(op.input.target); roots.push(op.input.target); }
      if (op.output) { o.output = shortId(op.output.target); roots.push(op.output.target); }
      if (op.errors?.length) { o.errors = op.errors.map((e: Json) => { roots.push(e.target); return shortId(e.target); }); }
      if (ot['smithy.api#http']) o.http = ot['smithy.api#http'];
      if (ot['smithy.api#readonly']) o.readonly = true;
      if (ot['smithy.api#idempotent']) o.idempotent = true;
      if (ot['smithy.api#paginated']) o.paginated = { ...(t['smithy.api#paginated'] ?? {}), ...ot['smithy.api#paginated'] };
      if (ot['smithy.api#deprecated']) o.deprecated = true;
      if (ot['smithy.api#endpoint']) o.hostPrefix = ot['smithy.api#endpoint'].hostPrefix;
      if (ot['aws.auth#unsignedPayload']) o.unsignedPayload = true;
      const doc = stripHtml(ot['smithy.api#documentation']);
      if (doc) o.doc = doc;
      if (stubs.has(name)) o.stub = true;
      const sc = score?.ops.get(name);
      if (sc) o.fidelity = sc;
      const g = svcGaps.get(name);
      if (g) o.gaps = g.slice(0, 10);
      operations[name] = o;
    }

    const opNames = Object.keys(operations);
    const stubCount = opNames.filter((n) => operations[n].stub).length;
    const service: Json = {
      id, sdkId, shapeId, title: t['smithy.api#title'] ?? sdkId, version: svc.version,
      protocol, protocols, signingName: t['aws.auth#sigv4']?.name ?? api.endpointPrefix,
      endpointPrefix: api.endpointPrefix, arnNamespace: api.arnNamespace, cfnName: api.cloudFormationName,
      targetPrefix: shortId(shapeId), xmlNamespace: t['smithy.api#xmlNamespace']?.uri,
      operations, shapes: buildShapes(model, roots),
    };
    const gz = zlib.gzipSync(JSON.stringify(service), { level: 9 });
    totalBytes += gz.length;
    fs.writeFileSync(path.join(OUT, 'services', `${id}.json.gz`), gz);
    index.push({
      id, sdkId, title: service.title, shapeId, protocol, protocols, signingName: service.signingName,
      endpointPrefix: service.endpointPrefix, targetPrefix: service.targetPrefix, version: svc.version,
      opCount: opNames.length, stubCount, gapCount: new Set([...svcGaps.values()].flat().map((g) => g.file)).size,
      fidelity: score ? { wirePass: score.wirePass, wireFail: score.wireFail, behavioralPass: score.behavioralPass, behavioralFail: score.behavioralFail } : undefined,
    });
  }

  index.sort((a, b) => a.id.localeCompare(b.id));
  const emulatorVersion = arg('emulator-version');
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({
    schemaVersion: 1, generatedAt: new Date().toISOString(), emulatorCommit, emulatorVersion,
    scores: scoreMeta, services: index,
  }));
  console.log(`Wrote ${index.length} services (${(totalBytes / 1e6).toFixed(1)} MB gzipped) to ${OUT}`);
}

main();
