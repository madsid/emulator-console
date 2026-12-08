import type { CallDetail, CallQuery, ReadinessReport, ReadinessRow } from '../shared/types.js';
import { cliSnippet } from '../shared/ops.js';
import { PROJECT_URL } from '../shared/constants.js';
import type { Catalog } from './catalog.js';
import type { TraceStore } from './trace-store.js';

function failureRate(f?: { pass: number; fail: number }): number {
  if (!f || f.pass + f.fail === 0) return 0;
  return f.fail / (f.pass + f.fail);
}

export function readiness(store: TraceStore, catalog: Catalog, q: CallQuery): ReadinessReport {
  const ops = store.operations({ ...q, source: q.source ?? 'proxy' });
  const rows: ReadinessRow[] = ops.map((o) => {
    const model = o.service ? catalog.model(o.service) : undefined;
    const op = o.operation ? model?.operations[o.operation] : undefined;
    const gaps = op?.gaps ?? [];
    let verdict: ReadinessRow['verdict'];
    if (!op) verdict = 'unknown';
    else if (op.stub || o.notImplemented > 0) verdict = 'not-implemented';
    else if (gaps.length > 0 || failureRate(op.fidelity) > 0.05) verdict = 'partial';
    else verdict = 'supported';
    return {
      service: o.service ?? 'unknown', operation: o.operation ?? 'unknown', calls: o.calls, errors: o.errors, notImplemented: o.notImplemented,
      lastStatus: o.lastStatus, lastErrorCode: o.lastErrorCode, verdict, stub: Boolean(op?.stub), fidelity: op?.fidelity, gaps, inCatalog: Boolean(op),
    };
  });
  const order = { 'not-implemented': 0, partial: 1, unknown: 2, supported: 3 } as const;
  rows.sort((a, b) => order[a.verdict] - order[b.verdict] || b.calls - a.calls);
  const count = (v: ReadinessRow['verdict']) => rows.filter((r) => r.verdict === v).length;
  return {
    instanceId: q.instanceId, since: q.since,
    totals: { operations: rows.length, supported: count('supported'), partial: count('partial'), notImplemented: count('not-implemented'), unknown: count('unknown'), calls: rows.reduce((a, r) => a + r.calls, 0) },
    rows,
  };
}

const INTERESTING_REQ_HEADERS = ['content-type', 'x-amz-target', 'content-encoding', 'x-amz-content-sha256', 'smithy-protocol', 'accept'];

function prettyBody(body: string | null, enc: string): string {
  if (!body) return '(empty)';
  if (enc === 'base64') return `(binary, ${Math.round((body.length * 3) / 4)} bytes)`;
  try { return JSON.stringify(JSON.parse(body), null, 2); } catch { /* not JSON */ }
  if (body.includes('&') && /^[\w.%-]+=/.test(body)) return decodeURIComponent(body.replace(/\+/g, ' ')).split('&').join('\n');
  return body;
}

function fence(lang: string, text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const f = '`'.repeat(longest + 1);
  return `${f}${lang}\n${text}\n${f}`;
}

/** Markdown in the shape the aws/aws-emulator issue template asks for. */
export function bugReport(call: CallDetail, catalog: Catalog, emulatorVersion?: string): string {
  const svc = call.service ? catalog.summary(call.service) : undefined;
  const model = call.service ? catalog.model(call.service) : undefined;
  const op = call.operation ? model?.operations[call.operation] : undefined;
  const reqHeaders = Object.entries(call.reqHeaders).filter(([k]) => INTERESTING_REQ_HEADERS.includes(k)).map(([k, v]) => `${k}: ${v}`).join('\n');
  const resHeaders = Object.entries(call.resHeaders).filter(([k]) => ['content-type', 'x-amzn-errortype', 'x-amzn-requestid', 'x-amz-request-id'].includes(k)).map(([k, v]) => `${k}: ${v}`).join('\n');
  const title = `${svc?.sdkId ?? call.service ?? 'unknown'} ${call.operation ?? call.path}: ${call.status === 501 ? 'returns 501 NotImplemented' : call.errorCode ? `returns ${call.status} ${call.errorCode}` : `unexpected ${call.status} response`}`;
  let input: Record<string, unknown> | undefined;
  if (call.reqBody && call.reqBodyEncoding === 'utf8') { try { input = JSON.parse(call.reqBody); } catch { /* not JSON */ } }
  const lines = [
    `## ${title}`,
    '',
    `**Service:** ${svc?.title ?? call.service ?? 'unknown'} (\`${svc?.shapeId ?? '?'}\`, ${svc?.protocol ?? '?'})  `,
    `**Operation:** \`${call.operation ?? 'unknown'}\`  `,
    `**Emulator version:** ${emulatorVersion ?? '<run `aws-emulator -v`>'}  `,
    `**Client:** ${call.client ?? call.userAgent ?? 'unknown'}`,
    '',
    '### Request',
    fence('http', `${call.method} ${call.path}${call.query ? `?${call.query}` : ''}\n${reqHeaders}`),
    fence(call.reqBody?.trimStart().startsWith('<') ? 'xml' : 'json', prettyBody(call.reqBody, call.reqBodyEncoding)),
    '',
    '### Emulator response',
    fence('http', `HTTP ${call.status}\n${resHeaders}`),
    fence(call.resBody?.trimStart().startsWith('<') ? 'xml' : 'json', prettyBody(call.resBody, call.resBodyEncoding)),
    '',
    '### Expected response (from AWS)',
    '<!-- Run the same request against AWS and paste the response here. -->',
    fence('json', '{\n  \n}'),
    '',
  ];
  if (call.service && call.operation && input) {
    lines.push('### Reproduce', fence('sh', cliSnippet({ serviceId: call.service, sdkId: svc?.sdkId ?? call.service, endpointPrefix: svc?.endpointPrefix, operation: call.operation, input })), '');
  }
  if (op?.stub || op?.gaps?.length) {
    lines.push('### Related known issues');
    if (op.stub) lines.push(`- \`${call.operation}\` is a scaffolded stub in this emulator build (always answers 501).`);
    for (const g of op.gaps ?? []) lines.push(`- [${g.title}](https://github.com/aws/aws-emulator/blob/main/issues/things-that-do-not-work/${g.file})`);
    lines.push('');
  }
  if (call.reqTruncated || call.resTruncated) lines.push('_Note: bodies were truncated by Emulator Console\'s capture limit._', '');
  lines.push(`_Captured with [Emulator Console](${PROJECT_URL}). Secrets in bodies are redacted._`);
  return lines.join('\n');
}
