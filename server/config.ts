import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  adminPasswordEnv: string | undefined;
  carPasswordEnv: string | undefined;
  httpProxy: string;
  secretKey: Buffer;
  secretHex: string;
}

function resolveDataDir(): string {
  const raw = process.env.DATA_DIR?.trim() || './data';
  const resolved = path.resolve(process.cwd(), raw);
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

function loadOrCreateSecret(dataDir: string): { key: Buffer; hex: string } {
  const envSecret = process.env.APP_SECRET?.trim();
  if (envSecret) {
    const key = crypto.createHash('sha256').update(envSecret).digest();
    return { key, hex: key.toString('hex') };
  }

  const secretPath = path.join(dataDir, '.secret');
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(existing)) {
        return { key: Buffer.from(existing, 'hex'), hex: existing.toLowerCase() };
      }
      if (existing.length >= 16) {
        const key = crypto.createHash('sha256').update(existing).digest();
        return { key, hex: key.toString('hex') };
      }
    }
  } catch {
    // Fall through to generate a fresh secret file
  }

  const key = crypto.randomBytes(32);
  const hex = key.toString('hex');
  fs.writeFileSync(secretPath, `${hex}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(secretPath, 0o600);
  } catch {
    // Ignore chmod failures on filesystems that don't support POSIX modes
  }
  return { key, hex };
}

function parsePort(raw: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(raw || '', 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 65535 ? parsed : fallback;
}

const dataDir = resolveDataDir();
const { key: secretKey, hex: secretHex } = loadOrCreateSecret(dataDir);

export const config: AppConfig = {
  port: parsePort(process.env.PORT, 3000),
  host: process.env.HOST?.trim() || '0.0.0.0',
  dataDir,
  adminPasswordEnv: process.env.ADMIN_PASSWORD?.trim() || undefined,
  carPasswordEnv: process.env.CAR_PASSWORD?.trim() || undefined,
  httpProxy: (process.env.HTTP_PROXY || process.env.HTTPS_PROXY || '').trim(),
  secretKey,
  secretHex,
};
