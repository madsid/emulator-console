import type { ServiceModel, Shape, ShapeMemberRef } from '../../../src/shared/types';

const PRELUDE: Record<string, string> = {
  String: 'string', Boolean: 'boolean', PrimitiveBoolean: 'boolean', Integer: 'integer', PrimitiveInteger: 'integer', Long: 'long',
  PrimitiveLong: 'long', Float: 'float', PrimitiveFloat: 'float', Double: 'double', PrimitiveDouble: 'double', Short: 'short',
  PrimitiveShort: 'short', Byte: 'byte', PrimitiveByte: 'byte', BigInteger: 'bigInteger', BigDecimal: 'bigDecimal', Timestamp: 'timestamp',
  Blob: 'blob', Document: 'document', Unit: 'structure',
};

export function resolveShape(model: ServiceModel, target?: string): Shape {
  if (!target) return { type: 'structure', members: {} };
  return model.shapes[target] ?? { type: PRELUDE[target] ?? 'string' };
}

export function enumValuesOf(shape: Shape): string[] | undefined {
  if (shape.type === 'enum' || shape.type === 'intEnum') return Object.entries(shape.members ?? {}).map(([n, m]) => String(m.traits?.enumValue ?? n));
  return (shape.traits?.enum as Array<{ value: string }> | undefined)?.map((e) => e.value);
}

export function isRequired(m: ShapeMemberRef): boolean {
  return m.traits?.required !== undefined && m.traits?.default === undefined && m.traits?.idempotencyToken === undefined;
}

/** A short human type label, e.g. "string", "list<Tag>", "map<string, string>", "enum". */
export function typeLabel(model: ServiceModel, target: string): string {
  const s = resolveShape(model, target);
  if (enumValuesOf(s)) return 'enum';
  if (s.type === 'list' || s.type === 'set') return `list<${typeLabel(model, s.member!.target)}>`;
  if (s.type === 'map') return `map<${typeLabel(model, s.key!.target)}, ${typeLabel(model, s.value!.target)}>`;
  if (s.type === 'structure' || s.type === 'union') return target;
  return s.type;
}

function placeholder(model: ServiceModel, target: string, depth: number, onlyRequired: boolean): unknown {
  const s = resolveShape(model, target);
  const enums = enumValuesOf(s);
  if (enums?.length) return enums[0];
  switch (s.type) {
    case 'structure':
    case 'union': {
      if (depth > 4) return {};
      const out: Record<string, unknown> = {};
      const entries = Object.entries(s.members ?? {});
      const pick = s.type === 'union' ? entries.slice(0, 1) : entries.filter(([, m]) => !onlyRequired || isRequired(m));
      for (const [name, m] of pick) out[name] = placeholder(model, m.target, depth + 1, onlyRequired);
      return out;
    }
    case 'list':
    case 'set':
      return depth > 4 ? [] : [placeholder(model, s.member!.target, depth + 1, onlyRequired)];
    case 'map':
      return depth > 4 ? {} : { key: placeholder(model, s.value!.target, depth + 1, onlyRequired) };
    case 'boolean': return false;
    case 'timestamp': return new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    case 'blob': return 'text, or base64:<data>';
    case 'document': return {};
    case 'string': return '';
    default: return 0;
  }
}

/** Input skeleton for an operation: required members only, or every member. */
export function inputSkeleton(model: ServiceModel, operation: string, all = false): Record<string, unknown> {
  const op = model.operations[operation];
  if (!op?.input) return {};
  return placeholder(model, op.input, 0, !all) as Record<string, unknown>;
}

export interface MemberDoc { name: string; type: string; required: boolean; doc?: string; enumValues?: string[]; location?: string }

export function inputMembers(model: ServiceModel, operation: string): MemberDoc[] {
  const op = model.operations[operation];
  const shape = resolveShape(model, op?.input);
  return Object.entries(shape.members ?? {}).map(([name, m]) => {
    const t = m.traits ?? {};
    const location = t.httpLabel !== undefined ? 'path' : t.httpQuery !== undefined ? `query: ${String(t.httpQuery)}` : t.httpHeader !== undefined ? `header: ${String(t.httpHeader)}` : t.httpPayload !== undefined ? 'body (payload)' : undefined;
    return { name, type: typeLabel(model, m.target), required: isRequired(m), doc: m.doc, enumValues: enumValuesOf(resolveShape(model, m.target)), location };
  }).sort((a, b) => Number(b.required) - Number(a.required) || a.name.localeCompare(b.name));
}

/** The top-level list member of an operation's output (what a list view should show). */
export function outputListMember(model: ServiceModel, operation: string): { name: string; itemTarget: string } | undefined {
  const op = model.operations[operation];
  if (!op) return undefined;
  if (op.paginated?.items && !op.paginated.items.includes('.')) {
    const m = resolveShape(model, op.output).members?.[op.paginated.items];
    const s = m && resolveShape(model, m.target);
    if (s?.member) return { name: op.paginated.items, itemTarget: s.member.target };
  }
  for (const [name, m] of Object.entries(resolveShape(model, op.output).members ?? {})) {
    if (m.traits?.httpHeader !== undefined) continue;
    const s = resolveShape(model, m.target);
    if ((s.type === 'list' || s.type === 'set') && s.member) return { name, itemTarget: s.member.target };
  }
  return undefined;
}

/** Scalar members of a structure, used to pick table columns for generic lists. */
export function scalarMembers(model: ServiceModel, target: string): string[] {
  const s = resolveShape(model, target);
  if (s.type !== 'structure') return [];
  return Object.entries(s.members ?? {}).filter(([, m]) => {
    const t = resolveShape(model, m.target).type;
    return !['structure', 'union', 'list', 'set', 'map', 'document', 'blob'].includes(t);
  }).map(([n]) => n);
}

/** Orders columns so identifiers and states come first. */
export function rankColumns(names: string[]): string[] {
  const score = (n: string) => (/Name$/.test(n) ? 0 : /(Id|ID)$/.test(n) ? 1 : /(Status|State)$/.test(n) ? 2 : /(Arn|ARN)$/.test(n) ? 5 : /(Time|Date|At)$/.test(n) ? 4 : 3);
  return [...names].sort((a, b) => score(a) - score(b));
}

export function displayValue(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
