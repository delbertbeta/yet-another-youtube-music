import type {
  FuriganaTestResponse,
  LyricLine,
  LyricRubySegment,
  LyricsResponse,
} from '../../shared/types.js';
import {
  getCachedLyrics,
  getFuriganaApiKey,
  getSettings,
  setCachedLyrics,
} from '../db.js';
import { proxiedFetch } from './http.js';
import { broadcastLyricsUpdated } from './sync.js';

const CACHE_HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const REQUEST_TIMEOUT_MS = 45_000;
const FAILED_COOLDOWN_MS = 5 * 60 * 1000; // Retry failed track after 5 min
const MAX_UNIQUE_LINES_PER_BATCH = 60;

const HIRAGANA_RE = /[\u3040-\u309F]/g;
const KATAKANA_RE = /[\u30A0-\u30FF]/g;
const KANJI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF々ヶ]/g;
const SINGLE_KANJI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF々ヶ]/;
const VALID_RUBY_RE = /^[\u3040-\u309F\u30FC・\s]+$/;

const inFlightByVideoId = new Map<string, Promise<void>>();
const recentFailedAtByVideoId = new Map<string, number>();

export interface FuriganaRuntimeConfig {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  useProxy: boolean;
}

export function resolveResponsesEndpoint(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return 'https://api.openai.com/v1/responses';
  }
  if (/\/responses$/i.test(trimmed)) {
    return trimmed;
  }
  if (/\/v1$/i.test(trimmed)) {
    return `${trimmed}/responses`;
  }
  return `${trimmed}/v1/responses`;
}

export function containsJapaneseForFurigana(lines: Array<{ text: string }>): boolean {
  let kanaCount = 0;
  let kanjiCount = 0;
  let effectiveChars = 0;

  for (const line of lines) {
    const text = line.text || '';
    if (!text) continue;
    const hira = text.match(HIRAGANA_RE);
    const kata = text.match(KATAKANA_RE);
    const kanji = text.match(KANJI_RE);
    if (hira) kanaCount += hira.length;
    if (kata) kanaCount += kata.length;
    if (kanji) kanjiCount += kanji.length;
    effectiveChars += text.replace(/\s+/g, '').length;
  }

  if (kanjiCount < 2) return false;
  if (kanaCount >= 6) return true;
  if (effectiveChars > 0 && kanaCount >= 2 && kanaCount / effectiveChars >= 0.08) {
    return true;
  }
  return false;
}

export function lineHasKanji(text: string): boolean {
  return SINGLE_KANJI_RE.test(text);
}

function katakanaToHiragana(input: string): string {
  return input.replace(/[\u30A1-\u30F6]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60),
  );
}

export function normalizeAndValidateSegments(
  originalText: string,
  rawSegments: unknown,
): LyricRubySegment[] | undefined {
  if (!Array.isArray(rawSegments) || rawSegments.length === 0) return undefined;

  const parsed: LyricRubySegment[] = [];
  let joined = '';

  for (const raw of rawSegments) {
    if (!raw || typeof raw !== 'object') return undefined;
    const obj = raw as Record<string, unknown>;
    const text =
      typeof obj.t === 'string'
        ? obj.t
        : typeof obj.text === 'string'
          ? obj.text
          : null;
    if (text === null) return undefined;
    if (!text) continue;

    joined += text;

    const rawRuby =
      typeof obj.r === 'string'
        ? obj.r
        : typeof obj.ruby === 'string'
          ? obj.ruby
          : '';
    const cleanedRuby = katakanaToHiragana(rawRuby.trim());

    const shouldKeepRuby =
      SINGLE_KANJI_RE.test(text) &&
      cleanedRuby.length > 0 &&
      cleanedRuby !== text &&
      VALID_RUBY_RE.test(cleanedRuby);

    if (shouldKeepRuby) {
      parsed.push({ text, ruby: cleanedRuby });
    } else {
      const prev = parsed[parsed.length - 1];
      if (prev && !prev.ruby) {
        prev.text += text;
      } else {
        parsed.push({ text });
      }
    }
  }

  // Strict verbatim integrity check: never alter a single character of the original lyric line
  if (joined !== originalText) {
    return undefined;
  }

  const hasAnyRuby = parsed.some((seg) => Boolean(seg.ruby));
  return hasAnyRuby ? parsed : undefined;
}

function extractOutputText(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const root = data as Record<string, unknown>;
  if (typeof root.output_text === 'string' && root.output_text.trim()) {
    return root.output_text.trim();
  }

  const output = root.output;
  if (Array.isArray(output)) {
    const chunks: string[] = [];
    for (const item of output) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      if (obj.type === 'message' && Array.isArray(obj.content)) {
        for (const part of obj.content) {
          if (!part || typeof part !== 'object') continue;
          const p = part as Record<string, unknown>;
          if (
            (p.type === 'output_text' || p.type === 'text') &&
            typeof p.text === 'string'
          ) {
            chunks.push(p.text);
          }
        }
      }
    }
    if (chunks.length > 0) {
      return chunks.join('').trim();
    }
  }

  return '';
}

function parseJsonLoose(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('模型返回内容不是有效的 JSON');
  }
}

const FURIGANA_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['i', 's'],
        properties: {
          i: { type: 'integer' },
          s: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['t', 'r'],
              properties: {
                t: { type: 'string' },
                r: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
} as const;

const FURIGANA_INSTRUCTIONS = [
  'You are a Japanese lyrics furigana annotator for singing.',
  'For each numbered Japanese lyric line in the input, split the exact original text into contiguous segments so that concatenating all `t` values reproduces the original line verbatim.',
  'Rules:',
  '1. Only kanji (and kanji compounds / 々) get a hiragana reading in `r`. Keep okurigana and kana outside the kanji segment whenever possible (e.g. 忘(わす)れた, 思(おも)い出(で)).',
  '2. For non-kanji segments (hiragana, katakana, Latin letters, numbers, punctuation, spaces), set `r` to "".',
  '3. Use the accurate singing reading in the context of the song title, artist, and surrounding lyrics (including common song-specific readings / ateji).',
  '4. Never add, omit, translate, or modify any character from the original text.',
  '5. Return ONLY JSON matching: {"items":[{"i":0,"s":[{"t":"夢","r":"ゆめ"},{"t":"ならば","r":""}]}]}.',
].join('\n');

async function requestFuriganaBatch(
  uniqueTexts: string[],
  context: { title?: string; artist?: string },
  cfg: FuriganaRuntimeConfig,
): Promise<Map<string, LyricRubySegment[]>> {
  const endpoint = resolveResponsesEndpoint(cfg.apiBaseUrl);
  const fetcher = cfg.useProxy ? proxiedFetch : globalThis.fetch;

  const inputPayload = {
    ...(context.title ? { title: context.title } : {}),
    ...(context.artist ? { artist: context.artist } : {}),
    lines: uniqueTexts.map((text, idx) => ({ i: idx, text })),
  };

  const res = await fetcher(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: cfg.model,
      instructions: FURIGANA_INSTRUCTIONS,
      input: JSON.stringify(inputPayload),
      text: {
        format: {
          type: 'json_schema',
          name: 'japanese_lyrics_furigana',
          strict: true,
          schema: FURIGANA_SCHEMA,
        },
      },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Responses API HTTP ${res.status}: ${errText.slice(0, 240) || res.statusText}`);
  }

  const json = (await res.json()) as unknown;
  const outputText = extractOutputText(json);
  if (!outputText) {
    throw new Error('Responses API 未返回文本内容');
  }

  const parsed = parseJsonLoose(outputText) as Record<string, unknown>;
  const rawItems = Array.isArray(parsed?.items)
    ? parsed.items
    : Array.isArray(parsed?.lines)
      ? parsed.lines
      : [];

  const result = new Map<string, LyricRubySegment[]>();

  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const idx = typeof obj.i === 'number' && Number.isInteger(obj.i) ? obj.i : -1;
    if (idx < 0 || idx >= uniqueTexts.length) continue;

    const originalText = uniqueTexts[idx];
    const rawSegs = obj.s ?? obj.segments;
    const validated = normalizeAndValidateSegments(originalText, rawSegs);
    if (validated) {
      result.set(originalText, validated);
    }
  }

  return result;
}

export async function annotateUniqueLines(
  texts: string[],
  context: { title?: string; artist?: string },
  cfg: FuriganaRuntimeConfig,
): Promise<Map<string, LyricRubySegment[]>> {
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const t of texts) {
    if (!t || !lineHasKanji(t) || seen.has(t)) continue;
    seen.add(t);
    deduped.push(t);
  }

  const merged = new Map<string, LyricRubySegment[]>();
  if (deduped.length === 0) return merged;

  for (let offset = 0; offset < deduped.length; offset += MAX_UNIQUE_LINES_PER_BATCH) {
    const batch = deduped.slice(offset, offset + MAX_UNIQUE_LINES_PER_BATCH);
    const batchMap = await requestFuriganaBatch(batch, context, cfg);
    for (const [key, val] of batchMap) {
      merged.set(key, val);
    }
  }

  return merged;
}

export function getActiveFuriganaConfig(): FuriganaRuntimeConfig | null {
  const settings = getSettings();
  if (!settings.furiganaEnabled) return null;
  const apiKey = getFuriganaApiKey();
  if (!apiKey) return null;
  return {
    apiBaseUrl: settings.furiganaApiBaseUrl,
    apiKey,
    model: settings.furiganaModel,
    useProxy: settings.furiganaUseProxy,
  };
}

export function clearFuriganaFailureCache(): void {
  recentFailedAtByVideoId.clear();
}

export function isFuriganaPending(videoId: string): boolean {
  return inFlightByVideoId.has(videoId);
}

/**
 * Triggers non-blocking background furigana annotation for synced Japanese lyrics.
 * Returns true if annotation is now running (or already in-flight) so caller can
 * mark `furiganaStatus: 'pending'`.
 */
export function maybeScheduleFurigana(
  lyrics: LyricsResponse,
  context: { title?: string; artist?: string },
): boolean {
  if (!lyrics.synced || lyrics.lines.length === 0) return false;
  if (lyrics.furiganaStatus === 'ready') return false;
  if (lyrics.lines.some((l) => Boolean(l.segments && l.segments.length > 0))) return false;

  const cfg = getActiveFuriganaConfig();
  if (!cfg) return false;

  if (!containsJapaneseForFurigana(lyrics.lines)) return false;

  const videoId = lyrics.videoId;
  if (inFlightByVideoId.has(videoId)) {
    return true;
  }

  const lastFailedAt = recentFailedAtByVideoId.get(videoId);
  if (lastFailedAt && Date.now() - lastFailedAt < FAILED_COOLDOWN_MS) {
    return false;
  }

  const task = (async () => {
    try {
      const segMap = await annotateUniqueLines(
        lyrics.lines.map((l) => l.text),
        context,
        cfg,
      );

      if (segMap.size === 0) {
        recentFailedAtByVideoId.set(videoId, Date.now());
        return;
      }

      // Re-read cache in case lyrics were refreshed/cleared while LLM was running
      const latestCached = getCachedLyrics(videoId);
      const base = latestCached && latestCached.synced && latestCached.lines.length > 0
        ? latestCached
        : lyrics;

      const enrichedLines: LyricLine[] = base.lines.map((line) => {
        const segments = segMap.get(line.text);
        return segments ? { ...line, segments } : line;
      });

      const updated: LyricsResponse = {
        ...base,
        lines: enrichedLines,
        furiganaStatus: 'ready',
      };

      setCachedLyrics(videoId, updated, CACHE_HIT_TTL_MS);
      recentFailedAtByVideoId.delete(videoId);
      broadcastLyricsUpdated(videoId);
    } catch (err) {
      recentFailedAtByVideoId.set(videoId, Date.now());
      console.error(`[furigana] Failed to annotate lyrics for ${videoId}:`, err);
    } finally {
      inFlightByVideoId.delete(videoId);
    }
  })();

  inFlightByVideoId.set(videoId, task);
  return true;
}

export async function testFuriganaAnnotation(params: {
  text?: string;
  title?: string;
  artist?: string;
  apiBaseUrl?: string;
  apiKey?: string;
  model?: string;
  useProxy?: boolean;
}): Promise<FuriganaTestResponse> {
  const startedAt = Date.now();
  const settings = getSettings();

  const apiKey = params.apiKey?.trim() || getFuriganaApiKey() || '';
  const apiBaseUrl = params.apiBaseUrl?.trim() || settings.furiganaApiBaseUrl;
  const model = params.model?.trim() || settings.furiganaModel;
  const useProxy =
    typeof params.useProxy === 'boolean' ? params.useProxy : settings.furiganaUseProxy;

  if (!apiKey) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: '请先填写并保存 API Key（或在测试前输入 API Key）',
    };
  }

  const rawText = (
    params.text?.trim() ||
    '夢ならばどれほどよかったでしょう\n未だにあなたのことを夢にみる'
  ).trim();
  const inputLines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 12);

  if (inputLines.length === 0) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: '请输入至少一行日文歌词',
    };
  }

  try {
    const segMap = await annotateUniqueLines(
      inputLines,
      { title: params.title?.trim() || undefined, artist: params.artist?.trim() || undefined },
      { apiBaseUrl, apiKey, model, useProxy },
    );

    return {
      ok: true,
      model,
      latencyMs: Date.now() - startedAt,
      lines: inputLines.map((text) => ({
        text,
        segments: segMap.get(text),
      })),
    };
  } catch (err) {
    return {
      ok: false,
      model,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : '调用 Responses API 失败',
    };
  }
}
