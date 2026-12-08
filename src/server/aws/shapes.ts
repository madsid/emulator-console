import type { ServiceModel, Shape, ShapeMemberRef } from '../../shared/types.js';

const PRELUDE: Record<string, string> = {
  String: 'string', Boolean: 'boolean', PrimitiveBoolean: 'boolean', Integer: 'integer', PrimitiveInteger: 'integer',
  Long: 'long', PrimitiveLong: 'long', Float: 'float', PrimitiveFloat: 'float', Double: 'double', PrimitiveDouble: 'double',
  Short: 'short', PrimitiveShort: 'short', Byte: 'byte', PrimitiveByte: 'byte', BigInteger: 'bigInteger',
  BigDecimal: 'bigDecimal', Timestamp: 'timestamp', Blob: 'blob', Document: 'document', Unit: 'structure',
};

export const NUMERIC = new Set(['integer', 'long', 'float', 'double', 'short', 'byte', 'bigInteger', 'bigDecimal', 'intEnum']);

export function resolve(model: ServiceModel, target: string | undefined): Shape {
  if (!target) return { type: 'structure', members: {} };
  const s = model.shapes[target];
  if (s) return s;
  return { type: PRELUDE[target] ?? 'string' };
}

export function memberTrait<T = unknown>(ref: ShapeMemberRef | undefined, name: string): T | undefined {
  return ref?.traits?.[name] as T | undefined;
}

/** A member trait, falling back to the same trait on the target shape. */
export function effectiveTrait<T = unknown>(model: ServiceModel, ref: ShapeMemberRef | undefined, name: string): T | undefined {
  const own = memberTrait<T>(ref, name);
  if (own !== undefined) return own;
  if (!ref) return undefined;
  return resolve(model, ref.target).traits?.[name] as T | undefined;
}

export function isSensitive(model: ServiceModel, ref: ShapeMemberRef | undefined): boolean {
  return effectiveTrait(model, ref, 'sensitive') !== undefined;
}

export function members(shape: Shape): Array<[string, ShapeMemberRef]> {
  return Object.entries(shape.members ?? {});
}

export function enumValues(shape: Shape): string[] | undefined {
  if (shape.type === 'enum' || shape.type === 'intEnum') {
    return members(shape).map(([name, m]) => String(m.traits?.enumValue ?? name));
  }
  const legacy = shape.traits?.enum as Array<{ value: string }> | undefined;
  return legacy?.map((e) => e.value);
}

export function requiredMembers(shape: Shape): string[] {
  return members(shape).filter(([, m]) => m.traits?.required !== undefined).map(([n]) => n);
}
