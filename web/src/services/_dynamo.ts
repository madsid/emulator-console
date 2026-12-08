/** DynamoDB AttributeValue helpers (the wire format used by the API). */
export type AttributeValue =
  | { S: string } | { N: string } | { B: string } | { BOOL: boolean } | { NULL: boolean }
  | { SS: string[] } | { NS: string[] } | { BS: string[] }
  | { L: AttributeValue[] } | { M: Record<string, AttributeValue> };

export type Item = Record<string, AttributeValue>;

export function unmarshall(v: AttributeValue): unknown {
  if ('S' in v) return v.S;
  if ('N' in v) return Number(v.N);
  if ('B' in v) return `base64:${v.B}`;
  if ('BOOL' in v) return v.BOOL;
  if ('NULL' in v) return null;
  if ('SS' in v) return v.SS;
  if ('NS' in v) return v.NS.map(Number);
  if ('BS' in v) return v.BS;
  if ('L' in v) return v.L.map(unmarshall);
  if ('M' in v) return unmarshallItem(v.M);
  return v;
}

export function unmarshallItem(item: Item): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, unmarshall(v)]));
}

export function typeOf(v: AttributeValue): string {
  return Object.keys(v)[0] ?? '?';
}

/** Short cell text for an attribute value. */
export function cellText(v: AttributeValue | undefined): string {
  if (!v) return '';
  const u = unmarshall(v);
  if (typeof u === 'string') return u;
  return JSON.stringify(u);
}

export function keyOf(item: Item, keyNames: string[]): Item {
  return Object.fromEntries(keyNames.filter((k) => item[k]).map((k) => [k, item[k]]));
}

export function isItem(v: unknown): v is Item {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  return Object.values(v).every((x) => typeof x === 'object' && x !== null && !Array.isArray(x) && Object.keys(x).length === 1
    && ['S', 'N', 'B', 'BOOL', 'NULL', 'SS', 'NS', 'BS', 'L', 'M'].includes(Object.keys(x)[0]));
}
