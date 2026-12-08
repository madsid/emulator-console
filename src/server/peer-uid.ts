import fs from 'node:fs';
import type net from 'node:net';

/**
 * Finds the OS user that owns the *client* end of a loopback TCP connection by
 * reading the kernel's socket tables (/proc/net/tcp{,6}). This is the TCP
 * analogue of SO_PEERCRED: the kernel, not the client, reports the owner.
 *
 * Returns undefined when the platform has no /proc (macOS, Windows) or the
 * socket can't be found.
 */
export function peerUid(socket: net.Socket): number | undefined {
  if (process.platform !== 'linux') return undefined;
  const remotePort = socket.remotePort;
  const localPort = socket.localPort;
  if (!remotePort || !localPort) return undefined;
  const hexPort = (p: number) => p.toString(16).toUpperCase().padStart(4, '0');
  const clientLocal = hexPort(remotePort);
  const serverPort = hexPort(localPort);
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of text.split('\n').slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 8) continue;
      const [, local, remote] = cols;
      // The client's own socket: local port = our peer's port, remote port = our listening port.
      if (local.endsWith(`:${clientLocal}`) && remote.endsWith(`:${serverPort}`)) return Number(cols[7]);
    }
  }
  return undefined;
}

export function peerCheckSupported(): boolean {
  return process.platform === 'linux' && fs.existsSync('/proc/net/tcp');
}

/** Drops connections from other local OS users (shared dev hosts). */
export function restrictToCurrentUser(server: net.Server, onReject?: (uid: number) => void) {
  const me = process.getuid?.();
  if (me === undefined || !peerCheckSupported()) return;
  server.on('connection', (socket: net.Socket) => {
    const uid = peerUid(socket);
    if (uid !== undefined && uid !== me) {
      onReject?.(uid);
      socket.destroy();
    }
  });
}
