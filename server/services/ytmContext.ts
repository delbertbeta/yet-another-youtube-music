import { AsyncLocalStorage } from 'node:async_hooks';
import type { GoogleAuthSource } from '../../shared/types.js';
import { getGoogleCookie } from '../db.js';

export interface YtmRequestContext {
  accountKey: string;
  cookie: string | null;
  source: GoogleAuthSource;
  deviceToken?: string;
}

const ytmContextStorage = new AsyncLocalStorage<YtmRequestContext>();

export function runWithYtmContext<T>(ctx: YtmRequestContext, fn: () => T): T {
  return ytmContextStorage.run(ctx, fn);
}

export function getYtmContext(): YtmRequestContext | undefined {
  return ytmContextStorage.getStore();
}

export function getActiveAccountKey(): string {
  return ytmContextStorage.getStore()?.accountKey ?? 'default';
}

export function getActiveGoogleCookie(): string | null {
  const ctx = ytmContextStorage.getStore();
  if (ctx) {
    return ctx.cookie;
  }
  return getGoogleCookie();
}
