import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { CallQuery } from '../shared/types.js';
import { isSafeReadOperation } from '../shared/ops.js';
import { Catalog } from './catalog.js';
import { InstanceRegistry, type Instance } from './instances.js';
import { loadBaseline, scanServices } from './inventory.js';
import { SettingsStore } from './settings.js';
import { TraceStore } from './trace-store.js';
import { bugReport, readiness } from './reports.js';
import { callOperation } from './aws/client.js';
import { members, resolve } from './aws/shapes.js';
import { dataDir, emulatorHome, packageVersion } from './paths.js';
import { liveProxies } from './proxy-state.js';

export interface McpOptions { emulatorHome?: string; dataDir?: string; allowWrites: boolean }

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
const fail = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

/**
 * MCP server over the same core as the console. It discovers emulators itself
 * and reads the console's request log (read-only) when the console has run.
 */
export async function runMcp(opts: McpOptions) {
  const dir = opts.dataDir ?? dataDir();
  const catalog = new Catalog();
  const settings = new SettingsStore({}, dir);
  const registry = new InstanceRegistry(opts.emulatorHome ?? emulatorHome(), settings, dir, false);
  const baseline = loadBaseline(catalog.dir);
  const dbFile = path.join(dir, 'traces.db');
  const store = () => (fs.existsSync(dbFile) ? new TraceStore(dir, { readOnly: true }) : undefined);
  registry.start();

  const ready = async () => {
    await registry.scan();
    await new Promise((r) => setTimeout(r, 50));
  };

  const pick = async (id?: string): Promise<Instance> => {
    await ready();
    const all = registry.all();
    if (id) {
      const found = all.find((i) => i.info.id === id || String(i.info.emulatorPort) === id || i.info.label === id || settings.settings.labels[i.info.id] === id);
      if (!found) throw new Error(`No emulator "${id}". Known: ${all.map((i) => i.info.id).join(', ') || 'none'}`);
      return found;
    }
    const running = all.filter((i) => i.info.status !== 'stopped');
    if (running.length === 1) return running[0];
    if (running.length === 0) throw new Error('No emulator is running. Start one with `aws-emulator`.');
    throw new Error(`Several emulators are running; pass instance (one of: ${running.map((i) => `${i.info.id} [${settings.settings.labels[i.info.id] ?? i.info.label}]`).join(', ')}).`);
  };

  const withStore = <T>(fn: (s: TraceStore) => T): T | string => {
    const s = store();
    if (!s) return 'No request log yet. Start the Emulator Console (`emulator-console`) and send SDK traffic through its proxy (`eval "$(emulator-console env)"`).';
    try { return fn(s); } finally { s.close(); }
  };

  const sinceOf = (minutes?: number) => (minutes ? new Date(Date.now() - minutes * 60_000).toISOString() : undefined);

  const server = new McpServer({ name: 'emulator-console', version: packageVersion() });

  server.registerTool('list_instances', {
    title: 'List emulators',
    description: 'List local AWS Emulator instances with status, endpoint, label, restart count and the Emulator Console recording-proxy endpoint.',
    annotations: { readOnlyHint: true },
  }, async () => {
    await ready();
    await new Promise((r) => setTimeout(r, 300));
    // Proxy endpoints come from the running console (proxies.json), never guessed.
    const proxies = await liveProxies(dir);
    return text(registry.list().map((i) => {
      const p = proxies.find((x) => x.instanceId === i.id);
      return {
        id: i.id, label: i.label, status: i.status, endpoint: i.endpoint, region: i.region, restarts: i.restartCount,
        proxyEndpoint: p?.endpoint ?? 'none (start the Emulator Console to record calls through a proxy)',
        credentialsDir: i.homeDir,
      };
    }));
  });

  server.registerTool('list_resources', {
    title: 'List resources',
    description: 'Count resources in an emulator by calling each service\'s List/Describe operations. Built-in resources of a fresh emulator are excluded. Optionally limit to services.',
    inputSchema: { instance: z.string().optional().describe('Instance id, port, or label; optional when one emulator runs'), services: z.array(z.string()).optional().describe('Service ids such as s3, dynamodb, sqs') },
    annotations: { readOnlyHint: true },
  }, async ({ instance, services }) => {
    try {
      const inst = await pick(instance);
      const ids = services?.length ? services : catalog.services.map((s) => s.id);
      const res = await scanServices(catalog, baseline, inst.target, ids, 12);
      const nonEmpty = res.filter((s) => s.total > 0 || services?.length).map((s) => ({
        service: s.service, total: s.total,
        byOperation: Object.fromEntries(s.items.filter((i) => i.count - i.builtIn > 0 || i.error).map((i) => [i.operation, i.error ? `error: ${i.error}` : i.count - i.builtIn])),
      }));
      return text({ instance: inst.info.id, services: nonEmpty, note: nonEmpty.length ? undefined : 'No user-created resources found.' });
    } catch (e) { return fail((e as Error).message); }
  });

  server.registerTool('recent_calls', {
    title: 'Recent API calls',
    description: 'Recent AWS API calls recorded by the Emulator Console proxy, newest first. Use status="error" for failures or "501" for operations the emulator does not implement.',
    inputSchema: {
      instance: z.string().optional(), service: z.string().optional(), operation: z.string().optional(),
      status: z.enum(['all', 'ok', 'error', '4xx', '5xx', '501']).optional(), sinceMinutes: z.number().optional(), limit: z.number().int().min(1).max(500).optional(),
    },
    annotations: { readOnlyHint: true },
  }, async (a) => {
    try {
      const inst = a.instance ? await pick(a.instance) : undefined;
      const q: CallQuery = { instanceId: inst?.info.id, service: a.service, operation: a.operation, status: a.status, since: sinceOf(a.sinceMinutes), limit: a.limit ?? 25 };
      return text(withStore((s) => s.list(q).map((c) => ({
        id: c.id, ts: c.ts, instance: c.instanceId, call: `${c.service ?? '?'}.${c.operation ?? `${c.method} ${c.path}`}`, status: c.status,
        error: c.errorCode ? `${c.errorCode}: ${c.errorMessage ?? ''}`.slice(0, 300) : undefined, ms: c.durationMs, client: c.client,
      }))));
    } catch (e) { return fail((e as Error).message); }
  });

  server.registerTool('get_call', {
    title: 'Get call detail',
    description: 'Full request and response (headers and bodies, secrets redacted) for one recorded call.',
    inputSchema: { id: z.number().int() },
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    const r = withStore((s) => s.get(id));
    if (!r) return fail(`Call ${id} not found.`);
    if (typeof r === 'string') return text(r);
    const clip = (b: string | null) => (b && b.length > 16_000 ? `${b.slice(0, 16_000)}… [truncated]` : b);
    return text({ ...r, reqBody: clip(r.reqBody), resBody: clip(r.resBody) });
  });

  server.registerTool('readiness_report', {
    title: 'Emulator readiness',
    description: 'Which operations your code called, and whether the emulator fully supports them, has known gaps, or does not implement them (501).',
    inputSchema: { instance: z.string().optional(), sinceMinutes: z.number().optional() },
    annotations: { readOnlyHint: true },
  }, async (a) => {
    try {
      const inst = a.instance ? await pick(a.instance) : undefined;
      return text(withStore((s) => {
        const r = readiness(s, catalog, { instanceId: inst?.info.id, since: sinceOf(a.sinceMinutes) });
        return {
          summary: `Your code called ${r.totals.operations} operations: ${r.totals.supported} supported, ${r.totals.partial} with known gaps, ${r.totals.notImplemented} not implemented, ${r.totals.unknown} unrecognized.`,
          rows: r.rows.map((x) => ({ op: `${x.service}.${x.operation}`, verdict: x.verdict, calls: x.calls, errors: x.errors, knownGaps: x.gaps.map((g) => g.title).slice(0, 3) })),
        };
      }));
    } catch (e) { return fail((e as Error).message); }
  });

  server.registerTool('describe_operation', {
    title: 'Describe an operation',
    description: 'Emulator support for one AWS operation (implemented or 501 stub, fidelity test results, known gaps) plus its input members.',
    inputSchema: { service: z.string().describe('Service id, e.g. dynamodb'), operation: z.string().describe('Operation name, e.g. PutItem') },
    annotations: { readOnlyHint: true },
  }, async ({ service, operation }) => {
    const model = catalog.model(service);
    const op = model?.operations[operation];
    if (!model || !op) return fail(`Unknown operation ${service}.${operation}. Try search_operations.`);
    const input = resolve(model, op.input);
    return text({
      service: model.id, sdkId: model.sdkId, operation, protocol: model.protocol, doc: op.doc,
      supported: op.stub ? 'no — scaffolded stub that returns 501 NotImplemented' : 'yes',
      fidelity: op.fidelity ? `${op.fidelity.pass} passing / ${op.fidelity.fail} failing wire-test steps` : 'no wire-test data',
      knownGaps: (op.gaps ?? []).map((g) => g.title),
      input: members(input).map(([n, m]) => ({ name: n, type: m.target, required: m.traits?.required !== undefined || undefined })),
    });
  });

  server.registerTool('search_operations', {
    title: 'Search operations',
    description: 'Find services and operations in the emulator catalog by name.',
    inputSchema: { query: z.string(), limit: z.number().int().optional() },
    annotations: { readOnlyHint: true },
  }, async ({ query, limit }) => {
    const q = query.toLowerCase();
    const out: string[] = [];
    for (const s of catalog.services) {
      const model = catalog.model(s.id)!;
      for (const [name, op] of Object.entries(model.operations)) {
        if (`${s.id}.${name}`.toLowerCase().includes(q) || name.toLowerCase().includes(q)) out.push(`${s.id}.${name}${op.stub ? ' (501 stub)' : ''}`);
        if (out.length >= (limit ?? 40)) return text(out);
      }
    }
    return text(out.length ? out : `No operations match "${query}".`);
  });

  server.registerTool('call_api', {
    title: 'Call an AWS API on the emulator',
    description: `Run one operation against an emulator and return the parsed output. ${opts.allowWrites ? 'Writes are allowed.' : 'Only read operations are allowed (start with --allow-writes to permit changes).'}`,
    inputSchema: { instance: z.string().optional(), service: z.string(), operation: z.string(), input: z.record(z.string(), z.unknown()).optional() },
    annotations: { readOnlyHint: !opts.allowWrites, destructiveHint: opts.allowWrites },
  }, async (a) => {
    try {
      const inst = await pick(a.instance);
      const model = catalog.model(a.service);
      const op = model?.operations[a.operation];
      if (!model || !op) return fail(`Unknown operation ${a.service}.${a.operation}.`);
      if (!opts.allowWrites && !isSafeReadOperation(a.operation, op.readonly)) return fail(`${a.operation} is not a known read-only operation (only @readonly operations and Get*, List*, Describe*, Head*, BatchGet*, Query, Scan and FilterLogEvents are allowed); this MCP server is read-only. Restart it with \`emulator-console mcp --allow-writes\` to permit it.`);
      const r = await callOperation(inst.target, model, a.operation, a.input ?? {});
      return r.ok ? text({ status: r.status, ms: r.durationMs, output: r.output }) : fail(JSON.stringify({ status: r.status, error: r.error }, null, 2));
    } catch (e) { return fail((e as Error).message); }
  });

  server.registerTool('bug_report', {
    title: 'Bug report for a call',
    description: 'Markdown bug report for a recorded call in the format the aws/aws-emulator issue tracker asks for.',
    inputSchema: { id: z.number().int() },
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    const r = withStore((s) => s.get(id));
    if (!r) return fail(`Call ${id} not found.`);
    if (typeof r === 'string') return text(r);
    return text(bugReport(r, catalog, catalog.index.emulatorVersion));
  });

  await server.connect(new StdioServerTransport());

  // The registry's timers would keep the process alive after the client goes away.
  let exiting = false;
  const shutdown = () => {
    if (exiting) return;
    exiting = true;
    registry.stop();
    void server.close().catch(() => undefined).finally(() => process.exit(0));
  };
  process.stdin.once('end', shutdown);
  process.stdin.once('close', shutdown);
}
