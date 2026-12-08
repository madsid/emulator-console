import { Command } from 'commander';
import { DEFAULT_UI_PORT, PRODUCT_NAME } from '../shared/constants.js';
import { dataDir, emulatorHome, packageVersion } from './paths.js';
import { peerCheckSupported } from './peer-uid.js';

// node:sqlite is stable enough for us but still prints an ExperimentalWarning on
// some Node versions. Drop only that one; every other warning is still shown.
const emitWarning = process.emitWarning.bind(process) as (...args: unknown[]) => void;
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const message = typeof warning === 'string' ? warning : warning?.message ?? '';
  const type = typeof rest[0] === 'string' ? rest[0] : (rest[0] as { type?: string } | undefined)?.type ?? (warning instanceof Error ? warning.name : undefined);
  if (type === 'ExperimentalWarning' && /sqlite/i.test(message)) return;
  emitWarning(warning, ...rest);
}) as typeof process.emitWarning;

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

const program = new Command();
program
  .name('emulator-console')
  .description(`${PRODUCT_NAME}: a local console and request tracer for AWS Emulator.`)
  .version(packageVersion());

program
  .command('start', { isDefault: true })
  .description('Start the console, discover emulators and run a recording proxy for each one')
  .option('-p, --ui-port <port>', 'port for the web console', String(process.env.EMULATOR_CONSOLE_PORT ?? DEFAULT_UI_PORT))
  .option('--host <address>', 'loopback address to bind (127.0.0.1 or ::1)', process.env.EMULATOR_CONSOLE_HOST ?? '127.0.0.1')
  .option('--read-only', 'block console actions that change emulator state')
  .option('--emulator-home <dir>', 'where emulators write their per-port files (default ~/.aws/emulator)')
  .option('--data-dir <dir>', 'where Emulator Console keeps settings and the request log')
  .option('--no-open', 'do not open a browser')
  .option('--allow-browser-origins', 'let web pages send requests through the recording proxy')
  .option('--allow-other-users', 'accept console and proxy connections from other local OS users (shared hosts)')
  .option('--verbose', 'log HTTP requests')
  .action(async (o) => {
    const host = o.host === 'localhost' ? '127.0.0.1' : o.host;
    if (!LOOPBACK.has(host)) {
      // The console can call the emulator with its keys, so it must not be reachable
      // from other machines. Use an SSH tunnel for remote access instead.
      console.error(`Refusing to bind ${host}: ${PRODUCT_NAME} only listens on loopback (127.0.0.1 or ::1).\n` +
        'To reach it from another machine, use an SSH tunnel, e.g. ssh -L 4590:127.0.0.1:4590 <host>.');
      process.exit(2);
    }
    const port = Number(o.uiPort);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(`Invalid --ui-port ${o.uiPort}: use a number from 0 to 65535.`);
      process.exit(2);
    }
    const { createApp } = await import('./app.js');
    let app: Awaited<ReturnType<typeof createApp>>;
    try {
      app = await createApp({
        host, port, readOnly: Boolean(o.readOnly), emulatorHome: o.emulatorHome, dataDir: o.dataDir,
        allowBrowserOrigins: Boolean(o.allowBrowserOrigins), allowOtherUsers: Boolean(o.allowOtherUsers), logger: Boolean(o.verbose),
      });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE') console.error(`Port ${port} is in use — is ${PRODUCT_NAME} already running? Use -p to pick another port.`);
      else if (code === 'EADDRNOTAVAIL') console.error(`Can't bind ${host}: that address isn't available on this machine.`);
      else console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    }
    console.log(`\n  ${PRODUCT_NAME} ${packageVersion()} is running at ${app.url}\n`);
    console.log(`  Watching ${o.emulatorHome ?? emulatorHome()} for emulators`);
    if (!peerCheckSupported() && !o.allowOtherUsers) {
      console.log('  Note: per-user connection checks need Linux /proc; on this OS any local user can reach the console port.');
    }
    console.log('  Point your SDK at an emulator through its recording proxy: open the console and pick "Connect".\n');
    if (o.open !== false && process.stdout.isTTY) {
      const open = (await import('open')).default;
      open(app.url).catch(() => undefined);
    }
    let closing = false;
    const shutdown = async () => {
      if (closing) process.exit(1);
      closing = true;
      await app.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });

program
  .command('mcp')
  .description('Run a Model Context Protocol server on stdio so coding agents can inspect emulators and their request logs')
  .option('--emulator-home <dir>', 'where emulators write their per-port files (default ~/.aws/emulator)')
  .option('--data-dir <dir>', 'where Emulator Console keeps settings and the request log')
  .option('--allow-writes', 'let agents call operations that change emulator state')
  .action(async (o) => {
    const { runMcp } = await import('./mcp.js');
    await runMcp({ emulatorHome: o.emulatorHome, dataDir: o.dataDir, allowWrites: Boolean(o.allowWrites) });
  });

program
  .command('env [port]')
  .description('Print shell exports that send AWS SDK/CLI traffic for an emulator through the Emulator Console proxy')
  .option('--shell <shell>', 'posix | fish | powershell', 'posix')
  .option('--direct', 'point at the emulator itself instead of the recording proxy')
  .option('--emulator-home <dir>', 'where emulators write their per-port files (default ~/.aws/emulator)')
  .option('--data-dir <dir>', 'data dir of the running console (to find its proxy endpoints)')
  .action(async (port: string | undefined, o) => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { envScript, safeRegion } = await import('./env.js');
    const { parseIni } = await import('./instances.js');
    const { liveProxies, proxyStatePath } = await import('./proxy-state.js');
    const home = o.emulatorHome ?? emulatorHome();
    let ports: string[] = [];
    try { ports = fs.readdirSync(home).filter((d) => /^\d+$/.test(d) && fs.existsSync(path.join(home, d, 'config'))); } catch { /* none */ }
    const pick = port ?? (ports.length === 1 ? ports[0] : undefined);
    if (!pick || !ports.includes(pick)) {
      console.error(ports.length === 0 ? `No running emulator found in ${home}. Start one with \`aws-emulator\`.`
        : port ? `No emulator on port ${port}. Running: ${ports.join(', ')}.` : `Several emulators are running (${ports.join(', ')}). Run \`emulator-console env <port>\`.`);
      process.exit(1);
    }
    const dir = path.join(home, pick);
    const profile = (() => { const ini = parseIni(fs.readFileSync(path.join(dir, 'config'), 'utf8')); return ini.default ?? Object.values(ini)[0] ?? {}; })();
    const region = safeRegion(profile.region);
    const direct = (profile.endpoint_url ?? `https://127.0.0.1:${pick}`).replace(/\/$/, '');
    let proxy: string | undefined;
    if (!o.direct) {
      // The console records the ports it actually bound; never guess.
      const data = o.dataDir ?? dataDir();
      proxy = (await liveProxies(data)).find((p) => p.emulatorPort === Number(pick))?.endpoint;
      if (!proxy) {
        console.error(`No ${PRODUCT_NAME} recording proxy is running for the emulator on port ${pick} (checked ${proxyStatePath(data)}).\n` +
          `Start the console with \`emulator-console\` (pass the same --data-dir if you use one), or run \`emulator-console env ${pick} --direct\` to talk to the emulator without recording.`);
        process.exit(1);
      }
    }
    const hasCreds = fs.existsSync(path.join(dir, 'emulator_credentials'));
    const shell = o.shell === 'fish' || o.shell === 'powershell' ? o.shell : 'posix';
    console.log(envScript({ proxyEndpoint: proxy, endpoint: direct, homeDir: dir, region, authMode: hasCreds ? 'sigv4' : 'none' }, shell));
  });

program.parseAsync().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
