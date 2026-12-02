import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici';
import { getSettings } from '../db.js';

const MAX_HTTP_HEADER_SIZE = 131_072; // 128 KiB (YouTube /iframe_api headers can exceed Node's 16 KiB default)

const directAgent = new Agent({
  maxHeaderSize: MAX_HTTP_HEADER_SIZE,
});

let cachedProxyUrl = '';
let cachedAgent: ProxyAgent | undefined;

export function getProxyAgent(overrideProxy?: string): ProxyAgent | undefined {
  const proxyUrl = (overrideProxy ?? getSettings().outboundProxy ?? '').trim();
  if (!proxyUrl) {
    if (cachedAgent) {
      void cachedAgent.close().catch(() => {});
      cachedAgent = undefined;
      cachedProxyUrl = '';
    }
    return undefined;
  }

  if (cachedAgent && cachedProxyUrl === proxyUrl) {
    return cachedAgent;
  }

  if (cachedAgent) {
    void cachedAgent.close().catch(() => {});
  }

  try {
    cachedAgent = new ProxyAgent({
      uri: proxyUrl,
      maxHeaderSize: MAX_HTTP_HEADER_SIZE,
    });
    cachedProxyUrl = proxyUrl;
    return cachedAgent;
  } catch (err) {
    console.error('[http] Invalid outbound proxy URL:', proxyUrl, err);
    cachedAgent = undefined;
    cachedProxyUrl = '';
    return undefined;
  }
}

function isRequestLike(input: unknown): input is Request {
  return (
    typeof input === 'object' &&
    input !== null &&
    !(input instanceof URL) &&
    typeof (input as { url?: unknown }).url === 'string'
  );
}

function appendHeaders(target: Record<string, string>, source?: HeadersInit | null): void {
  if (!source) return;
  if (typeof (source as Headers).forEach === 'function') {
    (source as Headers).forEach((value, key) => {
      target[key] = value;
    });
  } else if (Array.isArray(source)) {
    for (const [key, value] of source) {
      target[key] = value;
    }
  } else {
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined) {
        target[key] = String(value);
      }
    }
  }
}

export function createProxiedFetch(overrideProxy?: string): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const dispatcher = getProxyAgent(overrideProxy) ?? directAgent;

    // Always route through undici's fetch with enlarged maxHeaderSize (and ProxyAgent when configured).
    // Use structural detection instead of `instanceof Request` because `@hono/node-server` patches globalThis.Request.
    let target: string | URL;
    const undiciInit: Record<string, unknown> = {
      dispatcher,
    };

    if (isRequestLike(input)) {
      target = input.url;
      undiciInit.method = init?.method ?? input.method;
      const mergedHeaders: Record<string, string> = {};
      appendHeaders(mergedHeaders, input.headers);
      appendHeaders(mergedHeaders, init?.headers);
      undiciInit.headers = mergedHeaders;
      if (init?.body !== undefined) {
        undiciInit.body = init.body;
      } else if (input.body !== null && undiciInit.method !== 'GET' && undiciInit.method !== 'HEAD') {
        undiciInit.body = await input.arrayBuffer();
      }
      undiciInit.signal = init?.signal ?? input.signal;
      undiciInit.redirect = init?.redirect ?? input.redirect;
    } else {
      target = input;
      if (init) {
        if (init.method) undiciInit.method = init.method;
        if (init.headers) {
          const headers: Record<string, string> = {};
          appendHeaders(headers, init.headers);
          undiciInit.headers = headers;
        }
        if (init.body !== undefined) undiciInit.body = init.body;
        if (init.signal) undiciInit.signal = init.signal;
        if (init.redirect) undiciInit.redirect = init.redirect;
      }
    }

    const res = await undiciFetch(target, undiciInit as Parameters<typeof undiciFetch>[1]);
    return res as unknown as Response;
  };
}

export const proxiedFetch: typeof fetch = createProxiedFetch();
