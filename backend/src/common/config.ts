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
  };
}

export const CONFIG = Symbol('CONFIG');
