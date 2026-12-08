import path from 'node:path';

export type Shell = 'posix' | 'powershell' | 'fish';

const REGION = /^[a-z0-9-]+$/;

/** A region safe to print into a shell script (falls back to us-east-1). */
export function safeRegion(region: string | undefined): string {
  return region && REGION.test(region) ? region : 'us-east-1';
}

/** Quotes a value as a single literal word for the given shell. */
export function shellLiteral(value: string, shell: Shell): string {
  if (shell === 'powershell') return `'${value.replace(/['‘’‚‛]/g, '$&$&')}'`;
  if (shell === 'fish') return `'${value.replace(/[\\']/g, '\\$&')}'`;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Shell exports that point the AWS CLI/SDKs at an emulator (through its proxy when available). */
export function envScript(info: { proxyEndpoint?: string; endpoint: string; homeDir?: string; region: string; authMode: string }, shell: Shell): string {
  const endpoint = info.proxyEndpoint ?? info.endpoint;
  const region = safeRegion(info.region);
  const vars: Array<[string, string]> = [['AWS_ENDPOINT_URL', endpoint]];
  if (info.homeDir) {
    if (info.authMode === 'sigv4') vars.push(['AWS_SHARED_CREDENTIALS_FILE', path.join(info.homeDir, 'emulator_credentials')]);
    vars.push(['AWS_CONFIG_FILE', path.join(info.homeDir, 'config')]);
    if (!info.proxyEndpoint) vars.push(['AWS_CA_BUNDLE', path.join(info.homeDir, 'ca.pem')]);
  }
  vars.push(['AWS_EC2_METADATA_DISABLED', 'true'], ['AWS_DISABLE_HOST_PREFIX_INJECTION', 'true'], ['AWS_REGION', region], ['AWS_DEFAULT_REGION', region]);
  const unset = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE'];
  const q = (v: string) => shellLiteral(v, shell);
  if (shell === 'powershell') {
    return [`Remove-Item ${unset.map((u) => `Env:${u}`).join(', ')} -ErrorAction SilentlyContinue`, ...vars.map(([k, v]) => `$env:${k} = ${q(v)}`)].join('\n');
  }
  if (shell === 'fish') return [`set -e ${unset.join(' ')}`, ...vars.map(([k, v]) => `set -gx ${k} ${q(v)}`)].join('\n');
  return [`unset ${unset.join(' ')}`, ...vars.map(([k, v]) => `export ${k}=${q(v)}`)].join('\n');
}
