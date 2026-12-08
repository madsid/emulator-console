// KMS helpers: key metadata types, labels and blob conversion for the KMS view.

export interface KeyMetadata {
  KeyId: string;
  Arn: string;
  AWSAccountId?: string;
  CreationDate?: string;
  Enabled?: boolean;
  Description?: string;
  KeyUsage?: string;
  KeyState?: string;
  DeletionDate?: string;
  PendingDeletionWindowInDays?: number;
  Origin?: string;
  KeyManager?: 'AWS' | 'CUSTOMER';
  KeySpec?: string;
  EncryptionAlgorithms?: string[];
  SigningAlgorithms?: string[];
  MacAlgorithms?: string[];
  KeyAgreementAlgorithms?: string[];
  MultiRegion?: boolean;
}

export interface AliasEntry { AliasName: string; AliasArn?: string; TargetKeyId?: string; CreationDate?: string; LastUpdatedDate?: string }
export interface Tag { TagKey: string; TagValue: string }

/** A key with its aliases, as shown in the key tables. */
export interface KeyRow extends KeyMetadata { aliases: string[] }

export const KEY_STATE: Record<string, { type: 'success' | 'stopped' | 'pending' | 'in-progress' | 'error' | 'warning'; label: string }> = {
  Enabled: { type: 'success', label: 'Enabled' },
  Disabled: { type: 'stopped', label: 'Disabled' },
  PendingDeletion: { type: 'pending', label: 'Pending deletion' },
  PendingImport: { type: 'pending', label: 'Pending import' },
  PendingReplicaDeletion: { type: 'pending', label: 'Pending replica deletion' },
  Creating: { type: 'in-progress', label: 'Creating' },
  Updating: { type: 'in-progress', label: 'Updating' },
  Unavailable: { type: 'error', label: 'Unavailable' },
};

export function keyStateOf(state?: string) {
  return KEY_STATE[state ?? ''] ?? { type: 'warning' as const, label: state ?? 'Unknown' };
}

export const USAGE_LABEL: Record<string, string> = {
  ENCRYPT_DECRYPT: 'Encrypt and decrypt',
  SIGN_VERIFY: 'Sign and verify',
  GENERATE_VERIFY_MAC: 'Generate and verify MAC',
  KEY_AGREEMENT: 'Key agreement',
};

export function isSymmetric(k: Pick<KeyMetadata, 'KeySpec'>): boolean {
  return k.KeySpec === 'SYMMETRIC_DEFAULT';
}

export function keyTypeLabel(k: Pick<KeyMetadata, 'KeySpec'>): string {
  return k.KeySpec === 'SYMMETRIC_DEFAULT' || k.KeySpec?.startsWith('HMAC') ? 'Symmetric' : 'Asymmetric';
}

/** Key specs offered by the create key wizard, by key type and usage. */
export const KEY_SPECS: Record<string, Array<{ value: string; label: string; description?: string }>> = {
  'symmetric:ENCRYPT_DECRYPT': [{ value: 'SYMMETRIC_DEFAULT', label: 'SYMMETRIC_DEFAULT', description: 'AES-256-GCM' }],
  'symmetric:GENERATE_VERIFY_MAC': ['HMAC_224', 'HMAC_256', 'HMAC_384', 'HMAC_512'].map((v) => ({ value: v, label: v })),
  'asymmetric:ENCRYPT_DECRYPT': ['RSA_2048', 'RSA_3072', 'RSA_4096'].map((v) => ({ value: v, label: v })),
  'asymmetric:SIGN_VERIFY': ['RSA_2048', 'RSA_3072', 'RSA_4096', 'ECC_NIST_P256', 'ECC_NIST_P384', 'ECC_NIST_P521', 'ECC_SECG_P256K1'].map((v) => ({ value: v, label: v })),
  'asymmetric:KEY_AGREEMENT': ['ECC_NIST_P256', 'ECC_NIST_P384', 'ECC_NIST_P521'].map((v) => ({ value: v, label: v })),
};

export function defaultKeyPolicy(account: string): string {
  return JSON.stringify({
    Version: '2012-10-17',
    Id: 'key-default-1',
    Statement: [{
      Sid: 'Enable IAM User Permissions',
      Effect: 'Allow',
      Principal: { AWS: `arn:aws:iam::${account}:root` },
      Action: 'kms:*',
      Resource: '*',
    }],
  }, null, 2);
}

export const ALIAS_PATTERN = /^[a-zA-Z0-9/_-]+$/;

/** Validates an alias name without the alias/ prefix. */
export function aliasError(name: string): string | undefined {
  if (!name) return undefined;
  if (name.startsWith('aws/')) return 'Aliases that begin with aws/ are reserved for AWS managed keys.';
  if (!ALIAS_PATTERN.test(name)) return 'Letters, numbers, and / _ - only.';
  if (name.length > 250) return 'Up to 250 characters.';
  return undefined;
}

/** Strips the "alias/" prefix for display. */
export function shortAlias(a: string): string {
  return a.startsWith('alias/') ? a.slice(6) : a;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * Console blobs come back as UTF-8 text when printable, otherwise "base64:<data>".
 * Returns standard base64 either way.
 */
export function blobToBase64(v: unknown): string {
  const s = typeof v === 'string' ? v : '';
  return s.startsWith('base64:') ? s.slice(7) : utf8ToBase64(s);
}

/** Returns the blob as text, or undefined when it isn't valid UTF-8. */
export function blobToText(v: unknown): string | undefined {
  const s = typeof v === 'string' ? v : '';
  if (!s.startsWith('base64:')) return s;
  try {
    const bin = atob(s.slice(7));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

/** Wraps user-entered base64 so the console sends it as raw bytes. */
export function base64Input(b64: string): string {
  return `base64:${b64.replace(/\s+/g, '')}`;
}

export function isBase64(s: string): boolean {
  const t = s.replace(/\s+/g, '');
  return t.length > 0 && t.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(t);
}
