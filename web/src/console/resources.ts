// Infers console resource types (tables, queues, functions…) from a service's API model,
// the way the AWS console groups operations: list, view, create, edit, delete, plus actions.
import type { OperationModel, ServiceModel } from '../../../src/shared/types';
import { isReadOnlyOperation } from '../../../src/shared/ops';
import { isRequired, outputListMember, resolveShape } from '../lib/shapes';
import { humanize, isPlural, plural, singular } from './naming';

export interface ResourceType {
  /** Singular PascalCase noun, e.g. "Table", "LogGroup". Used in URLs. */
  noun: string;
  plural: string;
  label: string;
  pluralLabel: string;
  listOp?: string;
  /** Output member holding the list, and its item shape. */
  listMember?: { name: string; itemTarget: string };
  getOp?: string;
  createOp?: string;
  updateOp?: string;
  deleteOp?: string;
  /** Input member that identifies one resource, e.g. "TableName", "QueueUrl". */
  idMember?: string;
  /** Required list inputs that come from a parent resource, e.g. ["Bucket"] for objects. */
  parentParams: string[];
  /** Noun of the parent resource, when parentParams map to one. */
  parent?: string;
  /** Other operations that act on one resource (need idMember). */
  actions: string[];
  /** Child resource nouns listed per resource (their parent is this). */
  children: string[];
}

export interface ServiceResources {
  types: ResourceType[];
  byNoun: Map<string, ResourceType>;
  tags?: { list?: string; tag?: string; untag?: string; arnMember?: string };
}

const VERBS: Array<{ re: RegExp; kind: 'list' | 'get' | 'create' | 'update' | 'delete' | 'describe' }> = [
  { re: /^List/, kind: 'list' },
  { re: /^Describe/, kind: 'describe' },
  { re: /^Get/, kind: 'get' },
  { re: /^(Create|Register|Allocate|Run)/, kind: 'create' },
  { re: /^Put/, kind: 'create' },
  { re: /^(Update|Modify)/, kind: 'update' },
  { re: /^(Delete|Remove|Deregister|Terminate|Release)/, kind: 'delete' },
];

const TAG_OPS = /^(ListTags(ForResource)?|TagResource|UntagResource|ListTagsOfResource|TagResources|UntagResources)$/;

function split(name: string): { verb: string; kind: (typeof VERBS)[number]['kind']; noun: string } | undefined {
  for (const v of VERBS) {
    const m = name.match(v.re);
    if (m && name.length > m[0].length && /^[A-Z]/.test(name.slice(m[0].length))) {
      // ListObjectsV2 -> Objects
      const noun = name.slice(m[0].length).replace(/V\d+$/, '');
      return { verb: m[0], kind: v.kind, noun };
    }
  }
  return undefined;
}

export function requiredMembers(model: ServiceModel, op?: OperationModel): string[] {
  if (!op) return [];
  return Object.entries(resolveShape(model, op.input).members ?? {}).filter(([, m]) => isRequired(m)).map(([n]) => n);
}

const ID_SUFFIX = /(Name|Id|ID|Arn|ARN|Url|URL|Identifier|Key)$/;

function pickId(model: ServiceModel, noun: string, ops: Array<OperationModel | undefined>, exclude: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const op of ops) {
    for (const r of requiredMembers(model, op)) if (!exclude.includes(r)) counts.set(r, (counts.get(r) ?? 0) + 1);
  }
  if (counts.size === 0) {
    // Newer models make the identifier optional (StreamName or StreamARN): take the noun-named one.
    for (const op of ops) {
      for (const m of Object.keys(resolveShape(model, op?.input).members ?? {})) {
        if (!exclude.includes(m) && m.toLowerCase().startsWith(noun.toLowerCase()) && ID_SUFFIX.test(m)) counts.set(m, (counts.get(m) ?? 0) + 1);
      }
    }
  }
  const candidates = [...counts.keys()];
  const lower = noun.toLowerCase();
  const score = (c: string) => {
    let s = counts.get(c)! * 2;
    if (c.toLowerCase().startsWith(lower)) s += 4;
    if (ID_SUFFIX.test(c)) s += 3;
    if (c.toLowerCase() === lower) s += 2; // S3 "Bucket"
    return s;
  };
  return candidates.sort((a, b) => score(b) - score(a))[0];
}

export function inferResources(model: ServiceModel): ServiceResources {
  type Draft = { list?: string; describeList?: string; get?: string; create?: string; put?: string; update?: string; del?: string };
  const drafts = new Map<string, Draft>();
  const draft = (n: string) => { let d = drafts.get(n); if (!d) { d = {}; drafts.set(n, d); } return d; };
  const tags: ServiceResources['tags'] = {};

  for (const [name, op] of Object.entries(model.operations)) {
    if (op.stub) continue;
    if (TAG_OPS.test(name)) {
      if (/^List/.test(name)) tags.list = name; else if (/^Untag/.test(name)) tags.untag = name; else tags.tag = name;
      continue;
    }
    const s = split(name);
    if (!s) continue;
    const pluralNoun = isPlural(s.noun);
    const one = pluralNoun ? singular(s.noun) : s.noun;
    const d = draft(one);
    switch (s.kind) {
      case 'list': if (outputListMember(model, name)) d.list ??= name; break;
      case 'describe':
        if (pluralNoun && outputListMember(model, name)) d.describeList ??= name;
        else if (!pluralNoun) d.get ??= name;
        break;
      case 'get': if (!pluralNoun) d.get ??= name; else if (outputListMember(model, name)) d.describeList ??= name; break;
      case 'create': if (s.verb === 'Put') d.put ??= name; else if (!pluralNoun || s.verb === 'Run') d.create ??= name; break;
      case 'update': if (!pluralNoun) d.update ??= name; break;
      case 'delete': if (!pluralNoun) d.del ??= name; break;
    }
  }

  const types: ResourceType[] = [];
  for (const [noun, d] of drafts) {
    const listOp = d.list ?? d.describeList;
    if (!listOp) continue;
    const createOp = d.create ?? (d.put && !d.update ? d.put : undefined);
    const updateOp = d.update ?? (d.put && d.create ? d.put : undefined);
    if (!d.get && !createOp && !d.del) continue; // only a list: not a manageable resource
    const listMember = outputListMember(model, listOp);
    const listOpModel = model.operations[listOp];
    const pag = listOpModel.paginated;
    const parentParams = requiredMembers(model, listOpModel).filter((m) => m !== pag?.inputToken);
    const idMember = pickId(model, noun, [d.get, d.del, updateOp].map((o) => (o ? model.operations[o] : undefined)), parentParams);
    const pluralNoun = listOp.replace(/^(List|Describe|Get)/, '').replace(/V\d+$/, '');
    types.push({
      noun, plural: isPlural(pluralNoun) ? pluralNoun : plural(noun),
      label: humanize(noun), pluralLabel: humanize(isPlural(pluralNoun) ? pluralNoun : plural(noun)),
      listOp, listMember, getOp: d.get, createOp, updateOp, deleteOp: d.del, idMember, parentParams, actions: [], children: [],
    });
  }

  // Implicit parents: a list whose parent filter is optional in the model (DescribeLogStreams'
  // logGroupName) but whose get/delete require it is still scoped to that parent.
  const ownerOf = (r: string, t: ResourceType) => types.find((p) => p !== t && p.parentParams.length === 0 && p.idMember === r && r.toLowerCase().startsWith(p.noun.toLowerCase()));
  for (const t of types) {
    if (t.parentParams.length) continue;
    const listInput = resolveShape(model, model.operations[t.listOp!].input).members ?? {};
    const needed = [...new Set([t.getOp, t.deleteOp].flatMap((o) => requiredMembers(model, o ? model.operations[o] : undefined)))];
    const parents = needed.filter((r) => r in listInput && ownerOf(r, t));
    if (!parents.length) continue;
    if (t.idMember && parents.includes(t.idMember)) {
      // The id we picked is really the parent's (DeleteMetricFilter: logGroupName + filterName).
      const rest = needed.filter((r) => !parents.includes(r));
      if (rest.length !== 1) continue;
      t.idMember = rest[0];
    }
    t.parentParams.push(...parents);
  }

  // Parents: a list that needs "Bucket" belongs to the resource identified by "Bucket".
  const byId = new Map<string, ResourceType>();
  for (const t of types) if (t.idMember && t.parentParams.length === 0 && t.idMember.toLowerCase().startsWith(t.noun.toLowerCase())) byId.set(t.idMember, t);
  for (const t of types) if (t.idMember && t.parentParams.length === 0 && !byId.has(t.idMember)) byId.set(t.idMember, t);
  for (const t of types) {
    if (t.parentParams.length !== 1) continue;
    const parent = byId.get(t.parentParams[0]) ?? types.find((p) => p !== t && p.idMember && p.idMember.toLowerCase() === t.parentParams[0].toLowerCase());
    if (parent && parent !== t) { t.parent = parent.noun; parent.children.push(t.noun); }
  }

  // Actions: any other operation that needs the resource's identifier.
  const claimed = new Set<string>();
  for (const t of types) for (const o of [t.listOp, t.getOp, t.createOp, t.updateOp, t.deleteOp]) if (o) claimed.add(o);
  for (const [name, op] of Object.entries(model.operations)) {
    if (op.stub || claimed.has(name) || TAG_OPS.test(name)) continue;
    const req = requiredMembers(model, op);
    if (req.length === 0) continue;
    // Most specific owner: a child whose id and parent params are all present wins over its parent.
    const owners = types.filter((t) => t.idMember && req.includes(t.idMember) && t.parentParams.every((p) => req.includes(p)));
    const owner = owners.sort((a, b) => b.parentParams.length - a.parentParams.length)[0];
    if (owner) owner.actions.push(name);
  }
  for (const t of types) t.actions.sort((a, b) => Number(isReadOnlyOperation(a)) - Number(isReadOnlyOperation(b)) || a.localeCompare(b));

  if (tags.list || tags.tag) {
    const op = model.operations[tags.list ?? tags.tag!];
    tags.arnMember = requiredMembers(model, op).find((m) => /arn|resource/i.test(m)) ?? requiredMembers(model, op)[0];
  }

  // Main resources first: top-level, then by how many operations mention the noun.
  const opNames = Object.keys(model.operations);
  const weight = (t: ResourceType) => opNames.filter((n) => n.includes(t.noun)).length + (t.createOp ? 2 : 0) + (t.deleteOp ? 2 : 0) + (t.idMember ? 0 : -5);
  const w = new Map(types.map((t) => [t, weight(t)]));
  types.sort((a, b) => Number(Boolean(a.parent) || a.parentParams.length > 0) - Number(Boolean(b.parent) || b.parentParams.length > 0)
    || w.get(b)! - w.get(a)! || a.noun.localeCompare(b.noun));
  return { types, byNoun: new Map(types.map((t) => [t.noun, t])), tags: tags.list || tags.tag ? tags : undefined };
}

/** Value of a listed item that identifies it for get/delete/actions. */
export function itemId(t: ResourceType, item: unknown): string | undefined {
  if (item === null || item === undefined) return undefined;
  if (typeof item !== 'object') return String(item);
  const rec = item as Record<string, unknown>;
  const id = t.idMember;
  const pick = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined);
  if (id) {
    const direct = pick(rec[id]) ?? pick(Object.entries(rec).find(([k]) => k.toLowerCase() === id.toLowerCase())?.[1]);
    if (direct) return direct;
    // QueueUrl vs Url, FunctionName vs Name, KeyId vs Id
    const tail = id.match(ID_SUFFIX)?.[1];
    if (tail) {
      const v = pick(rec[tail]) ?? pick(rec[`${t.noun}${tail}`]) ?? pick(Object.entries(rec).find(([k]) => k.endsWith(tail))?.[1]);
      if (v) return v;
    }
  }
  return pick(rec[`${t.noun}Name`]) ?? pick(rec.Name) ?? pick(rec[`${t.noun}Id`]) ?? pick(rec.Id) ?? pick(rec.Arn);
}

/** Best display name for a listed item. */
export function itemName(t: ResourceType, item: unknown): string {
  if (typeof item !== 'object' || item === null) return String(item ?? '');
  const rec = item as Record<string, unknown>;
  const v = rec[`${t.noun}Name`] ?? rec.Name ?? rec.name;
  return typeof v === 'string' ? v : itemId(t, item) ?? '';
}

/** Unwraps {Table: {...}} style outputs to the resource itself. */
export function unwrapOutput(model: ServiceModel, op: string | undefined, out: Record<string, unknown>): Record<string, unknown> {
  if (!op) return out;
  const members = Object.entries(resolveShape(model, model.operations[op]?.output).members ?? {})
    .filter(([, m]) => m.traits?.httpHeader === undefined && m.traits?.httpResponseCode === undefined);
  const structs = members.filter(([, m]) => resolveShape(model, m.target).type === 'structure');
  if (members.length >= 1 && structs.length === 1 && members.length <= 2) {
    const v = out[structs[0][0]];
    if (v && typeof v === 'object' && !Array.isArray(v)) return { ...(v as Record<string, unknown>), ...Object.fromEntries(Object.entries(out).filter(([k]) => k !== structs[0][0])) };
  }
  return out;
}
