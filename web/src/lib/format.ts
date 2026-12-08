export function formatBytes(n: number | undefined | null): string {
  if (n === undefined || n === null || Number.isNaN(n)) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function formatNumber(n: number | undefined | null): string {
  if (n === undefined || n === null) return '—';
  return n.toLocaleString();
}

export function formatMs(n: number | undefined | null): string {
  if (n === undefined || n === null) return '—';
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(n < 10_000 ? 2 : 1)} s`;
}

export function formatMoney(n: number, currency = 'USD'): string {
  const abs = Math.abs(n);
  const digits = abs === 0 ? 2 : abs < 0.01 ? 6 : abs < 1 ? 4 : 2;
  return new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}

export function relativeTime(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const diff = Math.round((now - Date.parse(iso)) / 1000);
  if (diff < 5) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function formatTime(iso: string | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) + `.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

export function formatDateTime(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function duration(fromIso: string | undefined, now = Date.now()): string {
  if (!fromIso) return '—';
  const s = Math.max(0, Math.round((now - Date.parse(fromIso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  const h = Math.floor(s / 3600);
  return `${h}h ${Math.floor((s % 3600) / 60)}m`;
}

export function prettyJson(v: unknown): string {
  return JSON.stringify(v, null, 2) ?? '';
}

/** Pretty-prints a body string when it's JSON, XML or form-encoded; otherwise returns it unchanged. */
export function prettyBody(body: string | null | undefined, contentType = ''): { text: string; language: 'json' | 'xml' | 'text' } {
  if (!body) return { text: '', language: 'text' };
  const t = body.trimStart();
  if (t.startsWith('{') || t.startsWith('[')) {
    try { return { text: JSON.stringify(JSON.parse(body), null, 2), language: 'json' }; } catch { /* truncated */ }
    return { text: body, language: 'json' };
  }
  if (t.startsWith('<')) return { text: indentXml(body), language: 'xml' };
  if (contentType.includes('x-www-form-urlencoded') || /^[\w.%-]+=[^&]*(&[\w.%-]+=[^&]*)*$/.test(t.slice(0, 2000))) {
    try {
      return { text: [...new URLSearchParams(body)].map(([k, v]) => `${k} = ${v}`).join('\n'), language: 'text' };
    } catch { /* fallthrough */ }
  }
  return { text: body, language: 'text' };
}

function indentXml(xml: string): string {
  if (xml.length > 200_000 || /\n\s*</.test(xml)) return xml;
  let depth = 0;
  return xml.replace(/>\s*</g, '><').split(/(?=<)/).map((part) => {
    if (part.startsWith('</')) depth = Math.max(0, depth - 1);
    const line = '  '.repeat(depth) + part;
    if (part.startsWith('<') && !part.startsWith('</') && !part.startsWith('<?') && !part.endsWith('/>') && !/<\/[^>]+>$/.test(part)) depth++;
    return line;
  }).join('\n');
}

export function statusType(status: number): 'success' | 'error' | 'warning' | 'stopped' {
  if (status === 0) return 'error';
  if (status === 501) return 'warning';
  if (status >= 500) return 'error';
  if (status >= 400) return 'error';
  return 'success';
}

export function downloadText(filename: string, text: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}
