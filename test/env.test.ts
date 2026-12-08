import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { envScript, safeRegion, shellLiteral } from '../src/server/env';

const nasty = `/tmp/it's "$(touch /tmp/pwned)" \`id\` $HOME \\ end`;

describe('envScript quoting', () => {
  it('single-quotes POSIX values so nothing is expanded', () => {
    const script = envScript({ endpoint: 'http://127.0.0.1:1', homeDir: nasty, region: 'us-west-2', authMode: 'sigv4' }, 'posix');
    expect(script).toContain(`export AWS_REGION='us-west-2'`);
    const out = execFileSync('sh', ['-c', `${script}\nprintf %s "$AWS_CONFIG_FILE"`], { encoding: 'utf8' });
    expect(out).toBe(`${nasty}/config`);
  });
  it('escapes backslashes and quotes for fish', () => {
    expect(shellLiteral(`a'b\\c`, 'fish')).toBe(`'a\\'b\\\\c'`);
    expect(envScript({ endpoint: 'http://x', region: 'r', authMode: 'none' }, 'fish')).toContain(`set -gx AWS_ENDPOINT_URL 'http://x'`);
  });
  it('doubles single quotes (including typographic ones) for PowerShell', () => {
    expect(shellLiteral(`it's $env:X`, 'powershell')).toBe(`'it''s $env:X'`);
    expect(shellLiteral('a’b', 'powershell')).toBe(`'a’’b'`);
    expect(envScript({ endpoint: 'http://x', region: 'r', authMode: 'none' }, 'powershell')).toContain(`$env:AWS_ENDPOINT_URL = 'http://x'`);
  });
  it('accepts only plain region names', () => {
    expect(safeRegion('eu-central-1')).toBe('eu-central-1');
    expect(safeRegion('us-east-1"; rm -rf ~; "')).toBe('us-east-1');
    expect(safeRegion(undefined)).toBe('us-east-1');
    expect(envScript({ endpoint: 'http://x', region: '$(id)', authMode: 'none' }, 'posix')).toContain(`export AWS_REGION='us-east-1'`);
  });
});
