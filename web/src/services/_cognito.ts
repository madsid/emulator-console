// Cognito user pool shapes and small helpers.

export interface PoolSummary { Id: string; Name: string; CreationDate?: string; LastModifiedDate?: string }

export interface PasswordPolicy {
  MinimumLength?: number;
  RequireUppercase?: boolean;
  RequireLowercase?: boolean;
  RequireNumbers?: boolean;
  RequireSymbols?: boolean;
  TemporaryPasswordValidityDays?: number;
}

export interface UserPool extends PoolSummary {
  Arn?: string;
  Policies?: { PasswordPolicy?: PasswordPolicy };
  MfaConfiguration?: 'OFF' | 'ON' | 'OPTIONAL';
  UsernameAttributes?: string[];
  AliasAttributes?: string[];
  AutoVerifiedAttributes?: string[];
  EstimatedNumberOfUsers?: number;
  DeletionProtection?: 'ACTIVE' | 'INACTIVE';
  UserPoolTier?: string;
  Domain?: string;
  SchemaAttributes?: Array<{ Name: string; AttributeDataType?: string; Required?: boolean; Mutable?: boolean }>;
}

export interface Attr { Name: string; Value?: string }

export interface User {
  Username: string;
  Attributes?: Attr[];
  UserAttributes?: Attr[];
  UserCreateDate?: string;
  UserLastModifiedDate?: string;
  Enabled?: boolean;
  UserStatus?: string;
}

export interface Group { GroupName: string; Description?: string; Precedence?: number; RoleArn?: string; CreationDate?: string; LastModifiedDate?: string }

export interface ClientSummary { ClientId: string; ClientName: string; UserPoolId: string }
export interface Client extends ClientSummary {
  ClientSecret?: string;
  ExplicitAuthFlows?: string[];
  CreationDate?: string;
  LastModifiedDate?: string;
  RefreshTokenValidity?: number;
  AccessTokenValidity?: number;
  IdTokenValidity?: number;
  AllowedOAuthFlows?: string[];
  CallbackURLs?: string[];
}

export const AUTH_FLOWS = [
  { value: 'ALLOW_USER_SRP_AUTH', label: 'Secure remote password (SRP)' },
  { value: 'ALLOW_USER_PASSWORD_AUTH', label: 'Username and password' },
  { value: 'ALLOW_ADMIN_USER_PASSWORD_AUTH', label: 'Admin username and password' },
  { value: 'ALLOW_CUSTOM_AUTH', label: 'Lambda triggers (custom auth)' },
  { value: 'ALLOW_REFRESH_TOKEN_AUTH', label: 'Refresh tokens' },
];

export function attr(u: User, name: string): string | undefined {
  return (u.Attributes ?? u.UserAttributes ?? []).find((a) => a.Name === name)?.Value;
}

export function statusLabel(s?: string): string {
  switch (s) {
    case 'CONFIRMED': return 'Confirmed';
    case 'UNCONFIRMED': return 'Unconfirmed';
    case 'FORCE_CHANGE_PASSWORD': return 'Force change password';
    case 'RESET_REQUIRED': return 'Reset required';
    case 'EXTERNAL_PROVIDER': return 'External provider';
    case 'ARCHIVED': return 'Archived';
    case 'COMPROMISED': return 'Compromised';
    default: return s ?? 'Unknown';
  }
}

export function signInLabel(p: Pick<UserPool, 'UsernameAttributes' | 'AliasAttributes'>): string {
  const parts: string[] = [];
  if (p.UsernameAttributes?.length) parts.push(...p.UsernameAttributes);
  else parts.push('username', ...(p.AliasAttributes ?? []));
  return parts.map((x) => (x === 'phone_number' ? 'phone number' : x === 'preferred_username' ? 'preferred username' : x)).join(', ');
}

export function passwordSummary(p?: PasswordPolicy): string[] {
  if (!p) return ['Cognito defaults'];
  return [
    `At least ${p.MinimumLength ?? 8} characters`,
    ...(p.RequireUppercase ? ['an uppercase letter'] : []),
    ...(p.RequireLowercase ? ['a lowercase letter'] : []),
    ...(p.RequireNumbers ? ['a number'] : []),
    ...(p.RequireSymbols ? ['a symbol'] : []),
  ];
}

/** A random password that meets the strictest policy (for temporary passwords). */
export function generatePassword(length = 14): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*-_=+'];
  const all = sets.join('');
  const rand = (n: number) => {
    const a = new Uint32Array(1);
    crypto.getRandomValues(a);
    return a[0] % n;
  };
  const chars = sets.map((s) => s[rand(s.length)]);
  while (chars.length < length) chars.push(all[rand(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
