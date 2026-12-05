import { getLlmApiKey, getSettings } from '../db.js';
import { proxiedFetch } from './http.js';

export interface LlmRuntimeConfig {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  useProxy: boolean;
}

export interface NormalizedTrackMetadata {
  title: string;
  baseTitle: string;
  artist: string;
  version?: string;
  altTitle?: string;
  altArtist?: string;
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

export function getActiveLlmConfig(): LlmRuntimeConfig | null {
  const apiKey = getLlmApiKey();
  if (!apiKey) return null;
  const settings = getSettings();
  return {
    apiBaseUrl: settings.llmApiBaseUrl,
    apiKey,
    model: settings.llmModel,
    useProxy: settings.llmUseProxy,
  };
}

export function extractResponsesOutputText(data: unknown): string {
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

  // Fallback for gateways returning Chat Completions-shaped payloads
  const choices = root.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0] as Record<string, unknown> | undefined;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (typeof msg?.content === 'string' && msg.content.trim()) {
      return msg.content.trim();
    }
  }

  return '';
}

export function parseJsonLoose(rawText: string): unknown {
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

export async function callLlmResponsesJson<T>(options: {
  instructions: string;
  input: string;
  schemaName: string;
  schema: Record<string, unknown>;
  timeoutMs?: number;
  cfg: LlmRuntimeConfig;
}): Promise<T> {
  const { instructions, input, schemaName, schema, timeoutMs = 30_000, cfg } = options;
  const endpoint = resolveResponsesEndpoint(cfg.apiBaseUrl);
  const fetcher = cfg.useProxy ? proxiedFetch : globalThis.fetch;

  const res = await fetcher(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: cfg.model,
      instructions,
      input,
      text: {
        format: {
          type: 'json_schema',
          name: schemaName,
          strict: true,
          schema,
        },
      },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Responses API HTTP ${res.status}: ${errText.slice(0, 240) || res.statusText}`);
  }

  const json = (await res.json()) as unknown;
  const outputText = extractResponsesOutputText(json);
  if (!outputText) {
    throw new Error('Responses API 未返回文本内容');
  }

  return parseJsonLoose(outputText) as T;
}

const TRACK_NORMALIZE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'baseTitle', 'artist', 'version', 'altTitle', 'altArtist'],
  properties: {
    title: { type: 'string' },
    baseTitle: { type: 'string' },
    artist: { type: 'string' },
    version: { type: 'string' },
    altTitle: { type: 'string' },
    altArtist: { type: 'string' },
  },
} as const;

const TRACK_NORMALIZE_INSTRUCTIONS = [
  'You normalize YouTube Music song titles and artist names for searching lyrics databases (NetEase Cloud Music, KuGou, LRCLIB).',
  'Follow these rules strictly:',
  '1. Chinese songs & artists: Convert Traditional Chinese to Simplified Chinese (e.g. "愛人錯過" -> "爱人错过", "周杰倫" -> "周杰伦", "陳奕迅" -> "陈奕迅", "鄧紫棋" -> "邓紫棋").',
  '2. Japanese songs & artists: Keep canonical Japanese kanji/kana (do NOT simplify Japanese kanji into Chinese if the song is Japanese). Convert romanized Japanese artist names to their official Japanese kanji/kana names (e.g. "Kenshi Yonezu" -> "米津玄師", "Yorushika" -> "ヨルシカ", "Fujii Kaze" -> "藤井風", "Official HIGE DANdism" -> "Official髭男dism", "Hikaru Utada" -> "宇多田ヒカル", "Aimyon" -> "あいみょん", "King Gnu" -> "King Gnu"). Keep artists whose canonical name is Latin/English as-is (e.g. "YOASOBI", "Aimer", "Vaundy", "RADWIMPS", "Ado", "LiSA", "milet"). Also convert romanized Chinese artist names to Simplified Chinese (e.g. "Jay Chou" -> "周杰伦", "Eason Chan" -> "陈奕迅").',
  '3. Remove redundant noise: strip YouTube suffixes (" - Topic", "VEVO", "Official"), redundant romaji/pinyin readings, bilingual parenthetical translations (e.g. "アイドル (Idol)" -> "アイドル", "告白氣球 (Love Confession)" -> "告白气球", "残響散歌 (Zankyosanka)" -> "残響散歌"), MV/Audio/Lyric Video/HD/4K/HQ/Explicit tags, and movie/anime/drama tie-in descriptions (e.g. "《xxx》主题曲", "TV Anime OP").',
  '4. PRESERVE meaningful version/edition parentheses in `title`! Examples to KEEP: "(Acoustic Version)", "(Movie ver.)", "(TV Size)", "(Live Version)", "(Chinese Version)", "(Japanese ver.)", "(Piano Version)", "(Orchestra ver.)", "(Special Version)", "(Remix)", "(THE FIRST TAKE)", "(2022 Mix)", "(中文版)", "(日文版)".',
  '5. Extract the clean version tag (without outer brackets) into `version` (or "" if standard studio version), and put the title without any version brackets into `baseTitle`.',
  '6. If the title itself is pure romaji for a famous Japanese song (e.g. "Shinunoga E-Wa" -> "死ぬのがいいわ", "Yoru ni Kakeru" -> "夜に駆ける"), put the canonical Japanese title in `title`/`baseTitle` and the romaji in `altTitle`. Otherwise set `altTitle` to "" unless another official script title is commonly indexed.',
  '7. Put an alternate commonly indexed artist spelling in `altArtist` only if useful (e.g., Simplified Chinese or romanized fallback), otherwise "".',
  '8. If the title wraps artist + song + cover (e.g. "米津玄師『アイネクライネ』Full Cover by Lefty Hand Cream"), extract the song title ("アイネクライネ") and performing artist ("Lefty Hand Cream").',
  '9. Never hallucinate or replace with a different song. When uncertain, keep the cleaned original string.',
].join('\n');

const NORMALIZE_TIMEOUT_MS = 10_000;

export async function normalizeTrackMetadataWithLlm(
  params: { title: string; artist?: string; album?: string },
  cfgOverride?: LlmRuntimeConfig,
): Promise<NormalizedTrackMetadata | null> {
  const cfg = cfgOverride ?? getActiveLlmConfig();
  if (!cfg) return null;

  const rawTitle = params.title.trim();
  if (!rawTitle) return null;

  const payload = {
    title: rawTitle,
    artist: (params.artist || '').trim(),
    ...(params.album?.trim() ? { album: params.album.trim() } : {}),
  };

  const parsed = await callLlmResponsesJson<Record<string, unknown>>({
    instructions: TRACK_NORMALIZE_INSTRUCTIONS,
    input: JSON.stringify(payload),
    schemaName: 'normalized_track_metadata',
    schema: TRACK_NORMALIZE_SCHEMA,
    timeoutMs: NORMALIZE_TIMEOUT_MS,
    cfg,
  });

  const title = typeof parsed?.title === 'string' ? parsed.title.trim() : '';
  const baseTitle = typeof parsed?.baseTitle === 'string' ? parsed.baseTitle.trim() : '';
  const artist = typeof parsed?.artist === 'string' ? parsed.artist.trim() : '';
  const version = typeof parsed?.version === 'string' ? parsed.version.trim() : '';
  const altTitle = typeof parsed?.altTitle === 'string' ? parsed.altTitle.trim() : '';
  const altArtist = typeof parsed?.altArtist === 'string' ? parsed.altArtist.trim() : '';

  if (!title && !baseTitle) return null;

  return {
    title: title || baseTitle || rawTitle,
    baseTitle: baseTitle || title || rawTitle,
    artist: artist || (params.artist || '').trim(),
    version: version || undefined,
    altTitle: altTitle && altTitle !== title && altTitle !== baseTitle ? altTitle : undefined,
    altArtist: altArtist && altArtist !== artist ? altArtist : undefined,
  };
}
