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

export function createProxiedFetch(overrideProxy?: string): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const dispatcher = getProxyAgent(overrideProxy) ?? directAgent;

    // Always route through undici's fetch with enlarged maxHeaderSize (and ProxyAgent when configured).
    // Convert standard Request if passed, preserving method/headers/body/signal.
    let target: string | URL;
    const undiciInit: Record<string, unknown> = {
      dispatcher,
    };

    if (input instanceof Request) {
      target = input.url;
      undiciInit.method = init?.method ?? input.method;
      const mergedHeaders = new Headers(input.headers);
      if (init?.headers) {
        const extra = new Headers(init.headers);
        extra.forEach((v, k) => mergedHeaders.set(k, v));
      }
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
        if (init.headers) undiciInit.headers = init.headers;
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
