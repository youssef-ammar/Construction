export interface Config {
  production: boolean;
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  appUrl: string;
  storageDir: string;
  smtpUrl: string | null;
  mailFrom: string;
  trustProxy: boolean;
  authRateLimit: number;
  /** Shared with the reverse proxy that reports the visitor's address. */
  proxySecret: string | null;
  s3: { endpoint: string; region: string; bucket: string; keyId: string; secret: string } | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`Missing environment variable ${name}`);
    return value;
  };
  const production = env.NODE_ENV === 'production';
  const jwtSecret = need('JWT_SECRET');
  if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
  if (production) need('SMTP_URL');
  const proxySecret = env.PROXY_SECRET || null;
  if (proxySecret && proxySecret.length < 32) throw new Error('PROXY_SECRET must be at least 32 characters');
  return {
    production,
    port: Number(env.PORT ?? 3000),
    databaseUrl: need('DATABASE_URL'),
    jwtSecret,
    appUrl: env.APP_URL ?? 'http://localhost:4300',
    storageDir: env.STORAGE_DIR ?? './storage',
    smtpUrl: env.SMTP_URL || null,
    mailFrom: env.MAIL_FROM ?? 'no-reply@erp.local',
    trustProxy: env.TRUST_PROXY === 'true',
    authRateLimit: Number(env.AUTH_RATE_LIMIT ?? 10),
    proxySecret,
    s3: env.S3_BUCKET
      ? { endpoint: need('S3_ENDPOINT'), region: need('S3_REGION'), bucket: env.S3_BUCKET, keyId: need('S3_KEY_ID'), secret: need('S3_SECRET') }
      : null,
  };
}

export const CONFIG = Symbol('CONFIG');
