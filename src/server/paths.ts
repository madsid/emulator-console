import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Walks up from this file to the package root (works from src/ and dist/). */
export function packageRoot(): string {
  let dir = here;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'catalog'))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error('Could not locate the Emulator Console package root (catalog/ missing).');
}

export function emulatorHome(): string {
  if (process.env.EMULATOR_CONSOLE_EMULATOR_HOME) return process.env.EMULATOR_CONSOLE_EMULATOR_HOME;
  return path.join(os.homedir(), '.aws', 'emulator');
}

export function dataDir(): string {
  if (process.env.EMULATOR_CONSOLE_DATA_DIR) return process.env.EMULATOR_CONSOLE_DATA_DIR;
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'emulator-console');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'emulator-console');
  return path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'), 'emulator-console');
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const ownedByMe = (st: fs.Stats) => process.getuid === undefined || st.uid === process.getuid();

/**
 * Creates the data dir and makes it owner-only (0700), also when it already
 * existed with wider permissions. Directories owned by someone else are left alone.
 */
export function ensurePrivateDir(dir: string): string {
  ensureDir(dir);
  if (process.platform === 'win32') return dir;
  try {
    const st = fs.statSync(dir);
    if (ownedByMe(st) && (st.mode & 0o077) !== 0) fs.chmodSync(dir, 0o700);
  } catch { /* best effort */ }
  return dir;
}

/** chmod 0600 for files we own (ignores missing files). */
export function restrictFiles(...files: string[]) {
  if (process.platform === 'win32') return;
  for (const f of files) {
    try {
      const st = fs.statSync(f);
      if (ownedByMe(st) && (st.mode & 0o077) !== 0) fs.chmodSync(f, 0o600);
    } catch { /* missing */ }
  }
}

export function packageVersion(): string {
  try {
    return JSON.parse(fs.readFileSync(path.join(packageRoot(), 'package.json'), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}
