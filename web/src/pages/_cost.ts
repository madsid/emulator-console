import type { UsageRow } from '../../../src/shared/types';
import type { Pricing, PricingRule } from '../lib/api';

export interface Assumptions { lambdaMemoryMb: number; lambdaDurationMs: number; sfnTransitionsPerExecution: number }

export interface RuleCharge {
  rule: PricingRule;
  ruleIndex: number;
  quantity: number;
  cost: number;
}

export interface CostedRow extends UsageRow {
  charges: RuleCharge[];
  cost: number;
  /** 'priced' (includes free), 'unpriced' (no rule), 'control-plane' (rule exists but only for data-plane traffic). */
  pricing: 'priced' | 'unpriced' | 'control-plane';
}

/** Stable key for a rule, so saved price edits survive reordering of pricing.json. */
export function ruleKey(r: PricingRule): string {
  return `${r.service}|${r.match}|${r.unit}`;
}

const CONTROL_PLANE_SERVICES = new Set(['api-gateway', 'apigatewayv2']);

function compile(match: string): RegExp | undefined {
  try { return new RegExp(match); } catch { return undefined; }
}

/** Quantity of a rule's billing unit for one usage row. */
export function quantityFor(rule: PricingRule, row: UsageRow, a: Assumptions): number {
  switch (rule.unit) {
    case 'gb-ingested': {
      const bytes = rule.bytes === 'response' ? row.resBytes : row.reqBytes;
      return bytes / 1e9;
    }
    case 'gb-second':
      return row.calls * (a.lambdaMemoryMb / 1024) * (a.lambdaDurationMs / 1000);
    case 'state-transition':
      return row.calls * (rule.transitionsAssumption ? a.sfnTransitionsPerExecution : 1);
    default: {
      if (rule.chunkBytes && row.calls > 0) {
        const avg = row.reqBytes / row.calls;
        return row.calls * Math.max(1, Math.ceil(avg / rule.chunkBytes));
      }
      return row.calls;
    }
  }
}

/** Prices each usage row with every matching rule. `prices` overrides rule prices by ruleKey. */
export function costRows(rows: UsageRow[], pricing: Pricing, a: Assumptions, prices: Record<string, number>): CostedRow[] {
  const compiled = pricing.rules.map((r) => compile(r.match));
  return rows.map((row) => {
    const charges: RuleCharge[] = [];
    let controlPlaneOnly = false;
    pricing.rules.forEach((rule, i) => {
      if (rule.service !== row.service || !compiled[i]?.test(row.operation)) return;
      if (rule.dataPlaneOnly && CONTROL_PLANE_SERVICES.has(row.service)) { controlPlaneOnly = true; return; }
      const price = prices[ruleKey(rule)] ?? rule.price;
      const quantity = quantityFor(rule, row, a);
      charges.push({ rule: { ...rule, price }, ruleIndex: i, quantity, cost: (quantity / rule.pricePer) * price });
    });
    const cost = charges.reduce((s, c) => s + c.cost, 0);
    return { ...row, charges, cost, pricing: charges.length ? 'priced' : controlPlaneOnly ? 'control-plane' : 'unpriced' };
  });
}

export interface ServiceCost { service: string; calls: number; errors: number; reqBytes: number; resBytes: number; cost: number; priced: boolean; unpricedCalls: number }

export function byService(rows: CostedRow[]): ServiceCost[] {
  const m = new Map<string, ServiceCost>();
  for (const r of rows) {
    const s = m.get(r.service) ?? { service: r.service, calls: 0, errors: 0, reqBytes: 0, resBytes: 0, cost: 0, priced: false, unpricedCalls: 0 };
    s.calls += r.calls; s.errors += r.errors; s.reqBytes += r.reqBytes; s.resBytes += r.resBytes; s.cost += r.cost;
    if (r.pricing === 'priced') s.priced = true; else s.unpricedCalls += r.calls;
    m.set(r.service, s);
  }
  return [...m.values()].sort((a, b) => b.cost - a.cost || b.calls - a.calls);
}
