/**
 * Records the resources a *fresh* emulator already contains (default VPC, AWS
 * managed policies, ...) so Emulator Console can show only what your code created.
 *
 *   npm run baseline -- --emulator /usr/bin/aws-emulator
 *
 * Starts two throwaway emulators on free ports with telemetry off, scans every
 * service, and keeps item identities that are identical in both runs.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Catalog } from '../src/server/catalog.js';
import { parseIni } from '../src/server/instances.js';
import { itemIdentity, listAll, scanPlan } from '../src/server/inventory.js';
import type { Target } from '../src/server/aws/client.js';

const args = process.argv.slice(2);
const emulator = args[args.indexOf('--emulator') + 1] ?? 'aws-emulator';
const catalog = new Catalog(path.resolve('catalog'));

async function startEmulator(home: string): Promise<{ proc: ChildProcess; target: Target }> {
  const proc = spawn(emulator, ['--telemetry', 'off', '-p', '0'], { env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('emulator did not start')), 30_000);
    let buf = '';
    proc.stdout!.on('data', (c) => {
      buf += c.toString();
      const m = buf.match(/"endpoint_url":"https:\/\/127\.0\.0\.1:(\d+)"/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    proc.on('exit', (code) => reject(new Error(`emulator exited ${code}`)));
  });
  const dir = path.join(home, '.aws', 'emulator', String(port));
  const creds = parseIni(fs.readFileSync(path.join(dir, 'emulator_credentials'), 'utf8')).default;
  return {
    proc,
    target: {
      endpoint: `https://127.0.0.1:${port}`, region: 'us-east-1', ca: fs.readFileSync(path.join(dir, 'ca.pem')),
      credentials: { accessKeyId: creds.aws_access_key_id, secretAccessKey: creds.aws_secret_access_key },
    },
  };
}

interface ScanResult { ids: Record<string, Record<string, string[]>>; errors: Set<string> }

async function scan(target: Target): Promise<ScanResult> {
  const out: Record<string, Record<string, string[]>> = {};
  const errors = new Set<string>();
  const jobs = catalog.services.flatMap((s) => { const m = catalog.model(s.id)!; return scanPlan(m).map((e) => ({ m, e })); });
  let next = 0;
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (next < jobs.length) {
      const { m, e } = jobs[next++];
      const { items, error } = await listAll(target, m, e, 50);
      if (error) errors.add(`${m.id}.${e.operation}`);
      if (items.length) (out[m.id] ??= {})[e.operation] = items.map(itemIdentity);
    }
  }));
  console.log(`  scanned ${jobs.length} list operations (${errors.size} need parameters)`);
  return { ids: out, errors };
}

async function main() {
  const runs: ScanResult[] = [];
  for (let i = 0; i < 2; i++) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'emulator-console-baseline-'));
    const { proc, target } = await startEmulator(home);
    try {
      console.log(`run ${i + 1}: ${target.endpoint}`);
      runs.push(await scan(target));
    } finally {
      proc.kill('SIGTERM');
      await new Promise((r) => proc.once('exit', r));
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
  const items: Record<string, Record<string, string[]>> = {};
  const unstableCounts: Record<string, Record<string, number>> = {};
  let total = 0;
  let unstable = 0;
  for (const [svc, ops] of Object.entries(runs[0].ids)) {
    for (const [op, ids] of Object.entries(ops)) {
      const other = new Set(runs[1].ids[svc]?.[op] ?? []);
      const stable = ids.filter((id) => other.has(id));
      const n = Math.min(ids.length, runs[1].ids[svc]?.[op]?.length ?? 0) - stable.length;
      if (n > 0) { (unstableCounts[svc] ??= {})[op] = n; unstable += n; }
      if (stable.length) { (items[svc] ??= {})[op] = [...new Set(stable)].sort(); total += stable.length; }
    }
  }
  const skip = [...runs[0].errors].filter((k) => runs[1].errors.has(k)).sort();
  const version = (await new Promise<string>((resolve) => {
    const p = spawn(emulator, ['-v']);
    let s = '';
    p.stdout.on('data', (c) => (s += c));
    p.on('exit', () => resolve(s.match(/Version: (\S+)/)?.[1] ?? 'unknown'));
  }));
  fs.writeFileSync(path.join('catalog', 'baseline.json'), JSON.stringify({ generatedWith: version, items, unstableCounts, skip }));
  console.log(`Wrote ${total} built-in items across ${Object.keys(items).length} services (${unstable} with run-specific ids counted as built-in, ${skip.length} list ops skipped).`);
}

main().catch((e) => { console.error(e); process.exit(1); });
