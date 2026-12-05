import zlib from 'node:zlib';
import * as OpenCC from 'opencc-js';
import type { LyricLine, LyricSource, LyricsResponse } from '../../shared/types.js';
import { getCachedLyrics, getSettings, setCachedLyrics } from '../db.js';
import { maybeScheduleFurigana } from './furigana.js';
import { proxiedFetch } from './http.js';
import {
  getActiveJevConfig,
  type LyricsCandidateForJev,
  scoreLyricsCandidatesWithJev,
} from './jev.js';
import { getActiveLlmConfig, normalizeTrackMetadataWithLlm } from './llm.js';
import { getNativeLyrics } from './ytm.js';

const CACHE_HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const CACHE_MISS_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 days
const NORMALIZE_CACHE_MAX = 500;
const SOURCE_STRAGGLER_GRACE_MS = 1400;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const convertTradToSimp = OpenCC.Converter({ from: 't', to: 'cn' });
const JP_KANA_RE = /[\u3040-\u30FF]/;

function toSimplifiedIfChinese(text: string, isJapaneseContext: boolean): string {
  if (!text || isJapaneseContext || JP_KANA_RE.test(text)) return text;
  return convertTradToSimp(text);
}

// --- Title & Artist Normalization ---

const VERSION_BRACKET_RE =
  /(?:\b(?:ver\.?|version|acoustic|live|unplugged|piano|orchestra|tv\s*size|movie|film|full\s*ver\.?|short\s*ver\.?|remix|mix|radio\s*edit|special|chinese|japanese|korean|english|cantonese|mandarin|the\s*first\s*take|first\s*take|instrumental|off\s*vocal|\d{4}\s*(?:ver\.?|version|mix|remaster))\b|中文版|日文版|韩文版|英文版|粤语版|国语版|合唱版|独唱版|现场版|不插电|交响版|钢琴版|纯音乐|伴奏)/i;

const NOISE_BRACKET_RE =
  /(?:official|music\s*video|\bmv\b|\bpv\b|lyric\s*video|lyrics|audio|hq|hd|4k|8k|1080p|explicit|prod\.?|feat\.?|ft\.?|cover|full\s*cover|翻唱|合作音乐人|合作|电视剧|電視劇|电影|電影|网剧|網劇|动漫|動漫|动画|動畫|游戏|遊戲|主题曲|主題曲|主題歌|片头曲|片頭曲|片尾曲|插曲|挿入歌|推广曲|推廣曲|宣传曲|宣傳曲|印象曲|概念|创作集|創作集|作品|联名|聯名|专辑|專輯|单曲|單曲|\bop\b|\bed\b|\bost\b|完整版|高音质|高音質|无损|無損|动态歌词|動態歌詞|官方)/i;

const TIE_IN_AFTER_QUOTE_RE =
  /^\s*(?:主題歌|主题曲|主題曲|片頭曲|片头曲|片尾曲|插曲|挿入歌|オープニング|エンディング|イメージソング|CMソング|\bOP\b|\bED\b|\bOST\b)/i;

const CJK_CHAR_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;
const LATIN_ONLY_RE = /^[A-Za-z0-9\s\-_'`.,!?&/:~+]+$/;

const COVER_NOISE_RE = /(?:cover|翻唱|dj版|\bdj\b|remix|伴奏|纯音乐|karaoke|ktv|off\s*vocal|instrumental|铃声|片段)/i;
const LIVE_NOISE_RE = /(?:\blive\b|现场|演唱会|concert|first\s*take)/i;
const INSTRUMENTAL_TARGET_RE = /(?:instrumental|纯音乐|伴奏|off\s*vocal)/i;
const INSTRUMENTAL_LINE_RE =
  /(?:纯音乐[，,。\s]*请欣赏|没有填词的纯音乐|此歌曲为没有填词|该歌曲为纯音乐|纯音乐[，,。\s]*敬请欣赏|^instrumental$)/i;

export interface NormalizedTrackQuery {
  rawTitle: string;
  rawArtist: string;
  title: string;
  baseTitle: string;
  artist: string;
  version?: string;
  altTitle?: string;
  altArtist?: string;
  usedLlm: boolean;
}

const normalizedQueryCache = new Map<string, NormalizedTrackQuery>();
const inFlightLyricsByVideoId = new Map<string, Promise<LyricsResponse>>();

export function clearLyricsMetaCache(): void {
  normalizedQueryCache.clear();
}

export function normalizeArtistName(rawArtist: string): string {
  let cleaned = rawArtist
    .trim()
    .replace(/\s*[-–—]\s*Topic$/i, '')
    .replace(/\s*(?:Official\s*Channel|Official\s*Artist|VEVO)$/i, '');

  // Strip pure-Latin parenthetical alias after CJK artist name, e.g. "盧廣仲 (Crowd Lu)" -> "盧廣仲"
  cleaned = cleaned.replace(/\s*[(\[【（]([^)\]}】）]+)[)\]】）]/g, (full, inner, offset, src) => {
    const content = String(inner).trim();
    const before = String(src).slice(0, Number(offset));
    if (CJK_CHAR_RE.test(before) && LATIN_ONLY_RE.test(content)) {
      return '';
    }
    return full;
  });

  return cleaned.replace(/\s+/g, ' ').trim();
}

function parseCoverSlashTitle(rawTitle: string): { songTitle?: string; originalArtist?: string } {
  // Strip tie-in quote suffix like "No.1/西野カナ『掟上今日子の備忘録』主題歌（Full Cover by ...）"
  const stripped = rawTitle
    .replace(/\s*[(\[【（][^)\]}】）]*(?:cover|翻唱)[^)\]}】）]*[)\]】）]/gi, '')
    .replace(/[『「][^』」]+[』」]\s*(?:主題歌|主题曲|主題曲|片頭曲|片头曲|片尾曲|插曲|挿入歌|OP|ED|OST).*$/i, '')
    .trim();
  const slashMatch = stripped.match(/^([^/／]{1,80})\s*[/／]\s*([^/／]{1,60})$/);
  if (slashMatch) {
    return {
      songTitle: slashMatch[1].trim(),
      originalArtist: slashMatch[2].trim(),
    };
  }
  return {};
}

export function normalizeTrackTitle(rawTitle: string): string {
  let cleaned = rawTitle.trim();

  // First handle Japanese quote patterns carefully:
  // Case A (tie-in drama/anime title): "No.1/西野カナ『掟上今日子の備忘録』主題歌（Full Cover...）"
  //   -> 『...』 is the drama/anime name, NOT the song title; take text BEFORE 『...』.
  // Case B (wrapped song title): "米津玄師『アイネクライネ』Full Cover by Lefty Hand Cream"
  //   -> 『...』 IS the song title.
  const jpQuoteMatch = cleaned.match(/^(.+?)[『「]([^』」]{2,})[』」](.*)$/);
  if (jpQuoteMatch) {
    const before = jpQuoteMatch[1].trim();
    const inside = jpQuoteMatch[2].trim();
    const after = jpQuoteMatch[3].trim();
    if (TIE_IN_AFTER_QUOTE_RE.test(after)) {
      const slashInfo = parseCoverSlashTitle(cleaned);
      cleaned = slashInfo.songTitle || before;
    } else if (
      inside &&
      (!after ||
        /cover|ver\.?|version|special|live|acoustic|mv|music\s*video|official|by\s+|合作|翻唱/i.test(
          after,
        ))
    ) {
      const versionAfter = after.match(
        /((?:special|acoustic|live|movie|piano|orchestra|tv\s*size|chinese|japanese)\s*(?:ver\.?|version))/i,
      );
      cleaned = versionAfter ? `${inside} (${versionAfter[1].trim()})` : inside;
    }
  }

  // Evaluate each bracketed segment: KEEP version brackets like "(Acoustic Version)" / "(Movie ver.)",
  // STRIP MV/official/tie-in noise brackets and redundant pure-Latin romaji/translation brackets after CJK titles.
  cleaned = cleaned.replace(/\s*([(\[【（])([^)\]}】）]+)([)\]】）])/g, (full, _open, inner, _close, offset, src) => {
    const content = String(inner).trim();
    if (!content) return '';
    if (VERSION_BRACKET_RE.test(content)) {
      return ` (${content})`;
    }
    if (NOISE_BRACKET_RE.test(content)) {
      return '';
    }
    const before = String(src).slice(0, Number(offset));
    if (CJK_CHAR_RE.test(before) && LATIN_ONLY_RE.test(content)) {
      // Likely redundant romaji or English translation after CJK title, e.g. "アイドル (Idol)" or "残響散歌 (Zankyosanka)"
      return '';
    }
    return full;
  });

  // Strip trailing " - <Romaji/English>" after a CJK title when it's not a version tag (e.g. "烏 - Raven", "結び - musubi")
  const dashSplit = cleaned.match(/^(.+?)\s+[-–—]\s+([A-Za-z0-9\s'`.,!?&/:~+]+)$/);
  if (dashSplit && CJK_CHAR_RE.test(dashSplit[1]) && !VERSION_BRACKET_RE.test(dashSplit[2])) {
    cleaned = dashSplit[1].trim();
  }

  cleaned = cleaned
    .replace(/\s*[-–—]\s*(?:official\s*(?:music\s*video|video|audio|mv)|mv|lyric\s*video).*$/i, '')
    .replace(/\s+(?:feat\.?|ft\.?)\s+.+$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned || rawTitle.trim();
}

function extractVersionAndBaseTitle(cleanTitle: string): { baseTitle: string; version?: string } {
  let version: string | undefined;
  const baseTitle = cleanTitle
    .replace(/\s*[(\[【（]([^)\]}】）]+)[)\]】）]/g, (full, inner) => {
      const content = String(inner).trim();
      if (VERSION_BRACKET_RE.test(content)) {
        if (!version) version = content;
        return '';
      }
      return full;
    })
    .replace(/\s+/g, ' ')
    .trim();

  return {
    baseTitle: baseTitle || cleanTitle,
    version,
  };
}

export function normalizeTrackQueryFallback(
  rawTitle: string,
  rawArtist: string,
): NormalizedTrackQuery {
  const isJapanese = JP_KANA_RE.test(rawTitle) || JP_KANA_RE.test(rawArtist);
  const rawCleanedTitle = normalizeTrackTitle(rawTitle) || rawTitle.trim();
  const rawCleanedArtist = normalizeArtistName(rawArtist);
  const slashCover = parseCoverSlashTitle(rawTitle);

  const title = toSimplifiedIfChinese(rawCleanedTitle, isJapanese);
  const { baseTitle, version } = extractVersionAndBaseTitle(title);
  const artist = toSimplifiedIfChinese(rawCleanedArtist, isJapanese);

  const altTitle = rawCleanedTitle !== title ? rawCleanedTitle : undefined;
  const altArtist =
    slashCover.originalArtist && slashCover.originalArtist !== artist
      ? slashCover.originalArtist
      : rawCleanedArtist !== artist
        ? rawCleanedArtist
        : undefined;

  return {
    rawTitle: rawTitle.trim(),
    rawArtist: rawArtist.trim(),
    title,
    baseTitle,
    artist,
    version,
    altTitle,
    altArtist,
    usedLlm: false,
  };
}

export async function resolveNormalizedQuery(params: {
  rawTitle: string;
  rawArtist: string;
  album?: string;
  forceRefresh?: boolean;
}): Promise<NormalizedTrackQuery> {
  const rawTitle = params.rawTitle.trim();
  const rawArtist = params.rawArtist.trim();
  const fallback = normalizeTrackQueryFallback(rawTitle, rawArtist);

  if (!rawTitle) return fallback;

  const settings = getSettings();
  const llmCfg = settings.lyricsLlmNormalizeEnabled ? getActiveLlmConfig() : null;
  if (!llmCfg) {
    return fallback;
  }

  const cacheKey = `${rawTitle}\0${rawArtist}\0${params.album || ''}\0${llmCfg.model}`;
  if (!params.forceRefresh) {
    const cached = normalizedQueryCache.get(cacheKey);
    if (cached) return cached;
  }

  try {
    const llmResult = await normalizeTrackMetadataWithLlm(
      { title: rawTitle, artist: rawArtist, album: params.album },
      llmCfg,
    );
    if (llmResult) {
      const resolved: NormalizedTrackQuery = {
        rawTitle,
        rawArtist,
        title: llmResult.title,
        baseTitle: llmResult.baseTitle,
        artist: llmResult.artist,
        version: llmResult.version,
        altTitle: llmResult.altTitle,
        altArtist: llmResult.altArtist,
        usedLlm: true,
      };
      if (normalizedQueryCache.size >= NORMALIZE_CACHE_MAX) {
        const firstKey = normalizedQueryCache.keys().next().value;
        if (firstKey !== undefined) normalizedQueryCache.delete(firstKey);
      }
      normalizedQueryCache.set(cacheKey, resolved);
      return resolved;
    }
  } catch (err) {
    console.warn('[lyrics] LLM track normalization failed, falling back to rules:', err);
  }

  return fallback;
}

// --- Similarity & Heuristic Scoring ---

function normalizeForCompare(str: string): string {
  return convertTradToSimp(str)
    .toLowerCase()
    .replace(/[\s\-_'"`.,!?()\[\]{}【】（）《》·•/\\]+/g, '')
    .trim();
}

function similarityScore(a: string, b: string): number {
  const na = normalizeForCompare(a);
  const nb = normalizeForCompare(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1.0;
  if (na.includes(nb) || nb.includes(na)) {
    return 0.85 * (Math.min(na.length, nb.length) / Math.max(na.length, nb.length));
  }
  // Character bigram Dice coefficient (works well for both CJK and Latin)
  const bigrams = (s: string) => {
    const set = new Map<string, number>();
    if (s.length < 2) {
      set.set(s, 1);
      return set;
    }
    for (let i = 0; i < s.length - 1; i++) {
      const bg = s.slice(i, i + 2);
      set.set(bg, (set.get(bg) || 0) + 1);
    }
    return set;
  };
  const ba = bigrams(na);
  const bb = bigrams(nb);
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const count of ba.values()) totalA += count;
  for (const count of bb.values()) totalB += count;
  for (const [bg, countA] of ba) {
    const countB = bb.get(bg) || 0;
    overlap += Math.min(countA, countB);
  }
  return (2 * overlap) / (totalA + totalB);
}

function bestTitleSimilarity(query: NormalizedTrackQuery, candidateTitle: string): number {
  if (!candidateTitle.trim()) return 0;
  const targets = [query.title, query.baseTitle, query.rawTitle, query.altTitle].filter(
    (t): t is string => Boolean(t && t.trim()),
  );
  const candBase = extractVersionAndBaseTitle(normalizeTrackTitle(candidateTitle)).baseTitle;
  let best = 0;
  for (const target of targets) {
    best = Math.max(best, similarityScore(target, candidateTitle), similarityScore(target, candBase));
  }
  return best;
}

function bestArtistSimilarity(query: NormalizedTrackQuery, candidateArtist: string): number {
  const targets = [query.artist, query.rawArtist, query.altArtist].filter((a): a is string =>
    Boolean(a && a.trim()),
  );
  if (targets.length === 0) return 0.5;
  if (!candidateArtist.trim()) return 0.15;

  // Also compare individual artist tokens (e.g. "米津玄師 / 菅田将暉")
  const candParts = candidateArtist
    .split(/[,/&、，]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  let best = 0;
  for (const target of targets) {
    best = Math.max(best, similarityScore(target, candidateArtist));
    for (const part of candParts) {
      best = Math.max(best, similarityScore(target, part));
    }
  }
  return best;
}

function versionAlignmentAdjustment(
  query: NormalizedTrackQuery,
  candTitle: string,
  candArtist: string,
): number {
  const targetCombined = `${query.rawTitle} ${query.title} ${query.version || ''}`;
  const candCombined = `${candTitle} ${candArtist}`;
  let delta = 0;

  if (COVER_NOISE_RE.test(candCombined) && !COVER_NOISE_RE.test(targetCombined)) {
    delta -= 0.28;
  }
  if (LIVE_NOISE_RE.test(candCombined) && !LIVE_NOISE_RE.test(targetCombined)) {
    delta -= 0.15;
  }

  if (query.version) {
    const tokens = query.version
      .toLowerCase()
      .split(/[\s\-_/]+/)
      .filter((t) => t.length >= 2 && t !== 'ver' && t !== 'version');
    const candLower = candCombined.toLowerCase();
    const matched = tokens.some((tok) => candLower.includes(tok));
    delta += matched ? 0.16 : -0.06;
  }

  return delta;
}

function durationAdjustment(targetSec?: number, candSec?: number): number {
  if (!targetSec || !candSec || targetSec <= 0 || candSec <= 0) return 0;
  const diff = Math.abs(targetSec - candSec);
  if (diff <= 3) return 0.22;
  if (diff <= 8) return 0.12;
  if (diff <= 15) return 0.04;
  if (diff > 60) return -0.35;
  if (diff > 30) return -0.22;
  return 0;
}

function isInstrumentalLyrics(lines: LyricLine[], plainText?: string): boolean {
  if (lines.length > 0) {
    if (lines.length > 4) return false;
    const meaningful = lines.filter(
      (l) => !/^(?:作词|作曲|编曲|制作人|词|曲|演唱|歌手|混音|母带)\s*[:：]/.test(l.text.trim()),
    );
    if (meaningful.length === 0) return true;
    return meaningful.every((l) => INSTRUMENTAL_LINE_RE.test(l.text.trim()));
  }
  if (plainText) {
    const nonEmpty = plainText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (nonEmpty.length === 0) return true;
    if (nonEmpty.length <= 3 && nonEmpty.every((l) => INSTRUMENTAL_LINE_RE.test(l))) {
      return true;
    }
  }
  return false;
}

function buildLyricsPreview(lines: LyricLine[], plainText?: string): string {
  if (lines.length > 0) {
    // Skip leading metadata credit lines when possible so Jev sees actual sung lyrics
    const contentLines = lines.filter(
      (l) => !/^(?:作词|作曲|编曲|制作人|词|曲|演唱|混音|母带|Lyricist|Composer)\s*[:：]/i.test(l.text.trim()),
    );
    const sample = (contentLines.length >= 2 ? contentLines : lines).slice(0, 4);
    return sample
      .map((l) => (l.translation ? `${l.text} (${l.translation})` : l.text))
      .join(' / ')
      .slice(0, 220);
  }
  if (plainText) {
    return plainText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 4)
      .join(' / ')
      .slice(0, 220);
  }
  return '';
}

function buildSearchQueries(query: NormalizedTrackQuery): string[] {
  const list: string[] = [];
  const pushUnique = (q: string) => {
    const cleaned = q.replace(/\s+/g, ' ').trim();
    if (cleaned && !list.includes(cleaned)) {
      list.push(cleaned);
    }
  };

  if (query.artist) {
    pushUnique(`${query.title} ${query.artist}`);
  } else {
    pushUnique(query.title);
  }

  if (query.baseTitle !== query.title) {
    pushUnique(query.artist ? `${query.baseTitle} ${query.artist}` : query.baseTitle);
  }

  if (query.altTitle || query.altArtist) {
    const t = query.altTitle || query.baseTitle;
    const a = query.altArtist || query.artist;
    pushUnique(a ? `${t} ${a}` : t);
  }

  if (query.artist && query.rawTitle !== query.title && query.rawTitle !== query.baseTitle) {
    pushUnique(query.baseTitle);
  } else if (query.artist) {
    pushUnique(query.baseTitle);
  }

  return list.slice(0, 3);
}

// --- LRC Parsing & Translation Merging ---

const LRC_TIME_REGEX = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

export function parseLrc(lrcText: string): LyricLine[] {
  if (!lrcText || typeof lrcText !== 'string') return [];

  const parsed: LyricLine[] = [];
  const rawLines = lrcText.split(/\r?\n/);

  for (const rawLine of rawLines) {
    LRC_TIME_REGEX.lastIndex = 0;
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = LRC_TIME_REGEX.exec(rawLine)) !== null) {
      const mins = Number.parseInt(match[1], 10);
      const secs = Number.parseInt(match[2], 10);
      const fracRaw = match[3] || '0';
      const ms =
        fracRaw.length === 1
          ? Number.parseInt(fracRaw, 10) * 100
          : fracRaw.length === 2
            ? Number.parseInt(fracRaw, 10) * 10
            : Number.parseInt(fracRaw.slice(0, 3), 10);
      timestamps.push(mins * 60_000 + secs * 1000 + ms);
    }

    if (timestamps.length === 0) continue;

    const text = rawLine.replace(LRC_TIME_REGEX, '').trim();
    if (!text) continue;

    for (const timeMs of timestamps) {
      parsed.push({ timeMs, text });
    }
  }

  parsed.sort((a, b) => a.timeMs - b.timeMs);

  const deduped: LyricLine[] = [];
  for (const line of parsed) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.timeMs === line.timeMs && prev.text === line.text) {
      continue;
    }
    deduped.push(line);
  }

  return deduped;
}

export function mergeTranslatedLrc(mainLines: LyricLine[], tlyricText?: string): LyricLine[] {
  if (!tlyricText || mainLines.length === 0) return mainLines;
  const transLines = parseLrc(tlyricText);
  if (transLines.length === 0) return mainLines;

  return mainLines.map((line) => {
    let closest: LyricLine | null = null;
    let minDiff = 501; // within ±500ms
    for (const t of transLines) {
      const diff = Math.abs(t.timeMs - line.timeMs);
      if (diff < minDiff) {
        minDiff = diff;
        closest = t;
      }
      if (t.timeMs - line.timeMs > 500) break;
    }
    if (closest && closest.text && closest.text !== line.text) {
      return { ...line, translation: closest.text };
    }
    return line;
  });
}

// --- Fetch helper with timeout ---

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
  useProxy = false,
  timeoutMs = 5500,
): Promise<any> {
  const fetcher = useProxy ? proxiedFetch : globalThis.fetch;
  const res = await fetcher(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

export interface LyricsCandidate {
  source: LyricSource;
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  synced: boolean;
  lines: LyricLine[];
  plainText?: string;
  hasTranslation: boolean;
  titleSim: number;
  artistSim: number;
  heuristicScore: number;
  isInstrumentalPlaceholder: boolean;
}

function finalizeCandidate(params: {
  source: LyricSource;
  query: NormalizedTrackQuery;
  targetDurationSec?: number;
  candTitle: string;
  candArtist: string;
  candAlbum?: string;
  candDurationSec?: number;
  synced: boolean;
  lines: LyricLine[];
  plainText?: string;
  extraBonus?: number;
}): LyricsCandidate {
  const titleSim = bestTitleSimilarity(params.query, params.candTitle);
  const artistSim = bestArtistSimilarity(params.query, params.candArtist);
  const durAdj = durationAdjustment(params.targetDurationSec, params.candDurationSec);
  const verAdj = versionAlignmentAdjustment(params.query, params.candTitle, params.candArtist);
  const hasTranslation = params.lines.some((l) => Boolean(l.translation));
  const isInstrumentalPlaceholder = isInstrumentalLyrics(params.lines, params.plainText);

  const syncedAdj = params.synced ? (params.lines.length >= 4 ? 0.18 : -0.1) : 0;
  const transAdj = hasTranslation ? 0.1 : 0;

  const heuristicScore =
    titleSim * 0.55 +
    artistSim * 0.3 +
    durAdj +
    verAdj +
    syncedAdj +
    transAdj +
    (params.extraBonus ?? 0);

  return {
    source: params.source,
    title: params.candTitle,
    artist: params.candArtist,
    album: params.candAlbum,
    durationSec: params.candDurationSec,
    synced: params.synced,
    lines: params.lines,
    plainText: params.plainText,
    hasTranslation,
    titleSim,
    artistSim,
    heuristicScore,
    isInstrumentalPlaceholder,
  };
}

// --- Source 1: Netease Cloud Music (网易云音乐) ---

async function fetchNeteaseCandidates(
  query: NormalizedTrackQuery,
  durationSec?: number,
): Promise<LyricsCandidate[]> {
  try {
    const baseHeaders = {
      Referer: 'https://music.163.com/',
      'User-Agent': BROWSER_UA,
      Accept: 'application/json',
      'X-Real-IP': '118.88.80.88',
      'X-Forwarded-For': '118.88.80.88',
    };

    const searchQueries = buildSearchQueries(query);
    const seenSongIds = new Set<string>();
    const preScoredSongs: Array<{
      song: any;
      sTitle: string;
      sArtist: string;
      sAlbum?: string;
      sDurationSec?: number;
      preScore: number;
    }> = [];

    for (let qi = 0; qi < searchQueries.length; qi++) {
      const keyword = searchQueries[qi];
      const formBody = new URLSearchParams({
        s: keyword,
        type: '1',
        limit: '8',
      }).toString();

      try {
        const searchRes = await globalThis.fetch('https://music.163.com/api/cloudsearch/pc', {
          method: 'POST',
          headers: {
            ...baseHeaders,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: formBody,
          signal: AbortSignal.timeout(5500),
        });
        if (!searchRes.ok) continue;

        const searchData = (await searchRes.json()) as any;
        const songs: any[] = searchData?.result?.songs ?? [];

        for (let si = 0; si < songs.length; si++) {
          const song = songs[si];
          const id = song?.id ? String(song.id) : '';
          if (!id || seenSongIds.has(id)) continue;
          seenSongIds.add(id);

          const sTitle = String(song?.name || '');
          const rawArtists = Array.isArray(song?.ar)
            ? song.ar
            : Array.isArray(song?.artists)
              ? song.artists
              : [];
          const sArtist = rawArtists.map((a: any) => String(a?.name || '')).join(' / ');
          const sAlbum = song?.al?.name
            ? String(song.al.name)
            : song?.album?.name
              ? String(song.album.name)
              : undefined;
          const rawDurationMs =
            typeof song?.dt === 'number'
              ? song.dt
              : typeof song?.duration === 'number'
                ? song.duration
                : undefined;
          const sDurationSec = rawDurationMs ? rawDurationMs / 1000 : undefined;

          const titleSim = bestTitleSimilarity(query, sTitle);
          const artistSim = bestArtistSimilarity(query, sArtist);
          const durAdj = durationAdjustment(durationSec, sDurationSec);
          const verAdj = versionAlignmentAdjustment(query, sTitle, sArtist);
          const preScore = titleSim * 0.58 + artistSim * 0.32 + durAdj + verAdj;
          const closeDurTopHit =
            si < 2 &&
            (!durationSec || !sDurationSec || Math.abs(durationSec - sDurationSec) <= 20);

          if (preScore >= 0.25 || titleSim >= 0.35 || closeDurTopHit) {
            preScoredSongs.push({ song, sTitle, sArtist, sAlbum, sDurationSec, preScore });
          }
        }

        // If first query already found strong matches, skip extra queries to keep latency low
        const topNow = preScoredSongs.reduce((m, s) => Math.max(m, s.preScore), -1);
        if (qi === 0 && topNow >= 0.82 && preScoredSongs.length >= 2) {
          break;
        }
      } catch {
        // Ignore single search attempt error
      }
    }

    if (preScoredSongs.length === 0) return [];

    preScoredSongs.sort((a, b) => b.preScore - a.preScore);
    const topSongs = preScoredSongs.slice(0, 3);

    const downloaded = await Promise.allSettled(
      topSongs.map(async (item): Promise<LyricsCandidate | null> => {
        const lyricUrl = `https://music.163.com/api/song/lyric?id=${item.song.id}&lv=-1&tv=-1&os=pc`;
        const lyricData = await fetchJsonWithTimeout(lyricUrl, baseHeaders, false, 5000);
        const rawLrc = typeof lyricData?.lrc?.lyric === 'string' ? lyricData.lrc.lyric : '';
        const rawTrans = typeof lyricData?.tlyric?.lyric === 'string' ? lyricData.tlyric.lyric : '';

        if (!rawLrc.trim()) return null;

        const lines = mergeTranslatedLrc(parseLrc(rawLrc), rawTrans);
        if (lines.length >= 1) {
          return finalizeCandidate({
            source: 'netease',
            query,
            targetDurationSec: durationSec,
            candTitle: item.sTitle,
            candArtist: item.sArtist,
            candAlbum: item.sAlbum,
            candDurationSec: item.sDurationSec,
            synced: lines.length >= 2,
            lines: lines.length >= 2 ? lines : [],
            plainText: lines.length < 2 ? rawLrc.replace(LRC_TIME_REGEX, '').trim() : undefined,
          });
        }

        const plain = rawLrc.replace(LRC_TIME_REGEX, '').trim();
        if (!plain) return null;

        return finalizeCandidate({
          source: 'netease',
          query,
          targetDurationSec: durationSec,
          candTitle: item.sTitle,
          candArtist: item.sArtist,
          candAlbum: item.sAlbum,
          candDurationSec: item.sDurationSec,
          synced: false,
          lines: [],
          plainText: plain,
        });
      }),
    );

    const results: LyricsCandidate[] = [];
    for (const r of downloaded) {
      if (r.status === 'fulfilled' && r.value) {
        results.push(r.value);
      }
    }
    return results;
  } catch {
    return [];
  }
}

// --- Source 2: Kugou Music (酷狗音乐 — KRC with bilingual translations + LRC fallback) ---

const KUGOU_KRC_KEY = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];

function parseKugouKrc(b64Content: string): LyricLine[] {
  const raw = Buffer.from(b64Content, 'base64');
  if (raw.length <= 4) return [];

  const encrypted = Buffer.alloc(raw.length - 4);
  for (let i = 0; i < encrypted.length; i++) {
    encrypted[i] = raw[i + 4] ^ KUGOU_KRC_KEY[i % 16];
  }
  const text = zlib.inflateSync(encrypted).toString('utf8');

  let translations: string[][] = [];
  const langMatch = text.match(/\[language:([^\]]+)\]/);
  if (langMatch?.[1]) {
    try {
      const langJson = JSON.parse(Buffer.from(langMatch[1], 'base64').toString('utf8')) as {
        content?: Array<{ type?: number; lyricContent?: string[][] }>;
      };
      const transEntry = langJson?.content?.find((item) => item?.type === 1);
      if (Array.isArray(transEntry?.lyricContent)) {
        translations = transEntry.lyricContent;
      }
    } catch {
      // Ignore malformed translation metadata
    }
  }

  const lines: LyricLine[] = [];
  const rawLines = text.split(/\r?\n/);
  let lyricRowIdx = 0;

  for (const rawLine of rawLines) {
    const lineMatch = rawLine.match(/^\[(\d+),(\d+)\](.*)$/);
    if (!lineMatch) continue;

    const timeMs = Number.parseInt(lineMatch[1], 10);
    const cleanedText = lineMatch[3].replace(/<\d+,\d+,\d+>/g, '').trim();
    const rawTrans = Array.isArray(translations[lyricRowIdx])
      ? translations[lyricRowIdx].join('').trim()
      : '';
    lyricRowIdx += 1;

    if (!cleanedText) continue;

    const isCopyrightNotice = /TME享有本翻译|版权所有|著作权|以下歌词翻译由|大模型提供/.test(rawTrans);
    const translation =
      rawTrans && !isCopyrightNotice && rawTrans !== cleanedText ? rawTrans : undefined;

    lines.push(translation ? { timeMs, text: cleanedText, translation } : { timeMs, text: cleanedText });
  }

  return lines;
}

async function downloadKugouCandidate(
  candidate: any,
  headers: Record<string, string>,
): Promise<{ synced: boolean; lines: LyricLine[]; plainText?: string; hasTranslation?: boolean } | null> {
  if (!candidate?.id || !candidate?.accesskey) return null;

  const idEncoded = encodeURIComponent(String(candidate.id));
  const keyEncoded = encodeURIComponent(String(candidate.accesskey));

  try {
    const krcUrl = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${idEncoded}&accesskey=${keyEncoded}&fmt=krc&charset=utf8`;
    const krcData = await fetchJsonWithTimeout(krcUrl, headers, false, 4500);
    const krcB64 = typeof krcData?.content === 'string' ? krcData.content : '';
    if (krcB64) {
      const krcLines = parseKugouKrc(krcB64);
      if (krcLines.length >= 2) {
        const hasTranslation = krcLines.some((l) => Boolean(l.translation));
        return { synced: true, lines: krcLines, hasTranslation };
      }
    }
  } catch {
    // Fallback to LRC format below
  }

  const dlUrl = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${idEncoded}&accesskey=${keyEncoded}&fmt=lrc&charset=utf8`;
  const dlData = await fetchJsonWithTimeout(dlUrl, headers, false, 4500);
  const b64Content = typeof dlData?.content === 'string' ? dlData.content : '';
  if (!b64Content) return null;

  const decoded = Buffer.from(b64Content, 'base64').toString('utf8');
  const lines = parseLrc(decoded);
  if (lines.length >= 2) {
    return { synced: true, lines, hasTranslation: false };
  }

  const plain = decoded.replace(LRC_TIME_REGEX, '').trim();
  if (plain) {
    return { synced: false, lines: [], plainText: plain, hasTranslation: false };
  }
  return null;
}

interface KugouSongHit {
  hash: string;
  durationSec: number;
  durationMs: number;
  keyword: string;
  songName: string;
  singerName: string;
  albumName?: string;
  preScore: number;
}

async function searchKugouSongHashes(
  query: NormalizedTrackQuery,
  durationSec: number | undefined,
  headers: Record<string, string>,
): Promise<KugouSongHit[]> {
  const queries = buildSearchQueries(query);
  const seenHashes = new Set<string>();
  const hits: KugouSongHit[] = [];

  for (let qi = 0; qi < queries.length; qi++) {
    const q = queries[qi];
    try {
      const url = `http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(q)}&page=1&pagesize=8`;
      const data = await fetchJsonWithTimeout(url, headers, false, 4500);
      const list: any[] = data?.data?.info ?? [];
      for (let li = 0; li < list.length; li++) {
        const item = list[li];
        const hash = item?.hash ? String(item.hash) : '';
        if (!hash || seenHashes.has(hash)) continue;
        seenHashes.add(hash);

        const sTitle = String(item?.songname || '');
        const sArtist = String(item?.singername || '');
        const titleSim = bestTitleSimilarity(query, sTitle);
        const artistSim = bestArtistSimilarity(query, sArtist);
        const itemDur = typeof item?.duration === 'number' && item.duration > 0 ? item.duration : undefined;
        const durAdj = durationAdjustment(durationSec, itemDur);
        const verAdj = versionAlignmentAdjustment(query, sTitle, sArtist);
        const preScore = titleSim * 0.58 + artistSim * 0.32 + durAdj + verAdj;
        const closeDurTopHit =
          li < 2 && (!durationSec || !itemDur || Math.abs(durationSec - itemDur) <= 20);

        if ((titleSim >= 0.35 && preScore >= 0.32) || closeDurTopHit) {
          const songDurSec = itemDur ?? durationSec ?? 0;
          hits.push({
            hash,
            durationSec: songDurSec,
            durationMs: Math.round(songDurSec * 1000),
            keyword: sArtist ? `${sArtist} - ${sTitle}` : sTitle,
            songName: sTitle,
            singerName: sArtist,
            albumName: item?.album_name ? String(item.album_name) : undefined,
            preScore,
          });
        }
      }

      const topNow = hits.reduce((m, h) => Math.max(m, h.preScore), -1);
      if (qi === 0 && topNow >= 0.8 && hits.length >= 2) {
        break;
      }
    } catch {
      // Ignore mobilecdn transient error
    }
  }

  hits.sort((a, b) => b.preScore - a.preScore);
  return hits.slice(0, 2);
}

async function fetchKugouCandidates(
  query: NormalizedTrackQuery,
  durationSec?: number,
): Promise<LyricsCandidate[]> {
  try {
    const headers = {
      'User-Agent': BROWSER_UA,
      Accept: 'application/json',
    };

    const durationMs = durationSec && durationSec > 0 ? Math.round(durationSec * 1000) : 0;
    const rawPool: Array<{
      cand: any;
      fallbackTitle: string;
      fallbackArtist: string;
      fallbackAlbum?: string;
      fallbackDurationSec?: number;
      matchedViaHash: boolean;
      score: number;
    }> = [];
    const seenIds = new Set<string>();

    // Stage 1: Song catalog search -> MD5 hash lookup (unlocks KuGou's official bilingual KRC lyrics)
    const songHits = await searchKugouSongHashes(query, durationSec, headers);
    if (songHits.length > 0) {
      const hashResults = await Promise.allSettled(
        songHits.map(async (hit) => {
          const hashUrl =
            `https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&hash=${encodeURIComponent(hit.hash)}` +
            (hit.durationMs > 0 ? `&duration=${hit.durationMs}` : '') +
            `&keyword=${encodeURIComponent(hit.keyword)}`;
          const hashData = await fetchJsonWithTimeout(hashUrl, headers, false, 4500);
          return { hit, candidates: Array.isArray(hashData?.candidates) ? hashData.candidates : [] };
        }),
      );

      for (const res of hashResults) {
        if (res.status !== 'fulfilled') continue;
        const { hit, candidates } = res.value;
        for (const cand of candidates.slice(0, 3)) {
          const id = cand?.id ? String(cand.id) : '';
          if (!id || seenIds.has(id)) continue;
          seenIds.add(id);

          const cTitle = String(cand?.song || hit.songName || '');
          const cArtist = String(cand?.singer || hit.singerName || '');
          const officialBonus =
            (cand?.krctype === 1 ? 0.12 : 0) + (cand?.product_from === '官方推荐歌词' ? 0.1 : 0);
          const score =
            hit.preScore + (Number(cand?.score) || 0) / 500 + officialBonus;

          rawPool.push({
            cand,
            fallbackTitle: cTitle,
            fallbackArtist: cArtist,
            fallbackAlbum: hit.albumName,
            fallbackDurationSec:
              typeof cand?.duration === 'number' && cand.duration > 0
                ? cand.duration / 1000
                : hit.durationSec || undefined,
            matchedViaHash: true,
            score,
          });
        }
      }
    }

    // Stage 2: Direct keyword fallback if Stage 1 yielded few candidates
    if (rawPool.length < 2) {
      const primaryKw = query.artist ? `${query.artist} - ${query.title}` : query.title;
      const fallbackUrls: string[] = [];
      if (durationMs > 0) {
        fallbackUrls.push(
          `https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(primaryKw)}&duration=${durationMs}`,
        );
      }
      fallbackUrls.push(
        `https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(primaryKw)}`,
      );
      if (query.baseTitle !== query.title) {
        const baseKw = query.artist ? `${query.artist} - ${query.baseTitle}` : query.baseTitle;
        fallbackUrls.push(
          `https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(baseKw)}`,
        );
      }

      for (const url of fallbackUrls.slice(0, 2)) {
        const searchData = await fetchJsonWithTimeout(url, headers, false, 4500).catch(() => null);
        const list = Array.isArray(searchData?.candidates) ? searchData.candidates : [];
        for (const cand of list.slice(0, 5)) {
          const id = cand?.id ? String(cand.id) : '';
          if (!id || seenIds.has(id)) continue;
          seenIds.add(id);

          const cTitle = String(cand?.song || '');
          const cArtist = String(cand?.singer || '');
          const titleSim = bestTitleSimilarity(query, cTitle);
          if (titleSim < 0.35) continue;
          const artistSim = bestArtistSimilarity(query, cArtist);
          const candDurSec =
            typeof cand?.duration === 'number' && cand.duration > 0 ? cand.duration / 1000 : undefined;
          const durAdj = durationAdjustment(durationSec, candDurSec);
          const verAdj = versionAlignmentAdjustment(query, cTitle, cArtist);
          const officialBonus =
            (cand?.krctype === 1 ? 0.12 : 0) + (cand?.product_from === '官方推荐歌词' ? 0.1 : 0);

          rawPool.push({
            cand,
            fallbackTitle: cTitle,
            fallbackArtist: cArtist,
            fallbackDurationSec: candDurSec,
            matchedViaHash: false,
            score: titleSim * 0.55 + artistSim * 0.28 + durAdj + verAdj + (Number(cand?.score) || 0) / 500 + officialBonus,
          });
        }
        if (rawPool.length >= 3) break;
      }
    }

    if (rawPool.length === 0) return [];

    rawPool.sort((a, b) => b.score - a.score);
    const toDownload = rawPool.slice(0, 3);

    const downloaded = await Promise.allSettled(
      toDownload.map(async (item): Promise<LyricsCandidate | null> => {
        const dl = await downloadKugouCandidate(item.cand, headers);
        if (!dl) return null;
        const officialBonus =
          (item.cand?.krctype === 1 ? 0.05 : 0) + (item.cand?.product_from === '官方推荐歌词' ? 0.05 : 0);
        return finalizeCandidate({
          source: 'kugou',
          query,
          targetDurationSec: durationSec,
          candTitle: item.fallbackTitle || query.title,
          candArtist: item.fallbackArtist || query.artist,
          candAlbum: item.fallbackAlbum,
          candDurationSec: item.fallbackDurationSec,
          synced: dl.synced,
          lines: dl.lines,
          plainText: dl.plainText,
          extraBonus: officialBonus,
        });
      }),
    );

    const results: LyricsCandidate[] = [];
    for (const r of downloaded) {
      if (r.status === 'fulfilled' && r.value) {
        results.push(r.value);
      }
    }
    return results;
  } catch {
    return [];
  }
}

// --- Source 3: LRCLIB ---

async function fetchLrclibCandidates(
  query: NormalizedTrackQuery,
  album?: string,
  durationSec?: number,
): Promise<LyricsCandidate[]> {
  const headers = {
    'User-Agent': 'yet-another-youtube-music/1.0.0 (https://github.com/delbertbeta/yet-another-youtube-music)',
    Accept: 'application/json',
  };

  const results: LyricsCandidate[] = [];
  const seenKeys = new Set<string>();

  const pushLrclibItem = (item: any, extraBonus = 0) => {
    if (!item || typeof item !== 'object') return;
    const key = String(item.id ?? `${item.trackName || ''}|${item.artistName || ''}|${item.duration || ''}`);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const candTitle = String(item.trackName || query.title);
    const candArtist = String(item.artistName || query.artist);
    const candAlbum = typeof item.albumName === 'string' ? item.albumName : undefined;
    const candDur = typeof item.duration === 'number' && item.duration > 0 ? item.duration : undefined;

    if (typeof item.syncedLyrics === 'string' && item.syncedLyrics.trim()) {
      const lines = parseLrc(item.syncedLyrics);
      if (lines.length >= 2) {
        results.push(
          finalizeCandidate({
            source: 'lrclib',
            query,
            targetDurationSec: durationSec,
            candTitle,
            candArtist,
            candAlbum,
            candDurationSec: candDur,
            synced: true,
            lines,
            extraBonus,
          }),
        );
        return;
      }
    }
    if (typeof item.plainLyrics === 'string' && item.plainLyrics.trim()) {
      results.push(
        finalizeCandidate({
          source: 'lrclib',
          query,
          targetDurationSec: durationSec,
          candTitle,
          candArtist,
          candAlbum,
          candDurationSec: candDur,
          synced: false,
          lines: [],
          plainText: item.plainLyrics.trim(),
          extraBonus,
        }),
      );
    }
  };

  const tasks: Array<Promise<void>> = [];

  // Exact /api/get when artist is known
  if (query.artist) {
    tasks.push(
      (async () => {
        try {
          const params = new URLSearchParams({
            track_name: query.title,
            artist_name: query.artist,
          });
          if (album) params.set('album_name', album);
          if (durationSec && durationSec > 0) params.set('duration', String(Math.round(durationSec)));
          const exact = await fetchJsonWithTimeout(
            `https://lrclib.net/api/get?${params.toString()}`,
            headers,
            true,
            4500,
          );
          pushLrclibItem(exact, 0.08);
        } catch {
          // Ignore miss
        }
      })(),
    );
  }

  // Broad /api/search
  const searchKw = query.artist ? `${query.baseTitle} ${query.artist}` : query.baseTitle;
  tasks.push(
    (async () => {
      try {
        const items = await fetchJsonWithTimeout(
          `https://lrclib.net/api/search?q=${encodeURIComponent(searchKw)}`,
          headers,
          true,
          4500,
        );
        if (Array.isArray(items)) {
          for (const item of items.slice(0, 8)) {
            pushLrclibItem(item, 0);
          }
        }
      } catch {
        // Ignore search error
      }
    })(),
  );

  await Promise.allSettled(tasks);

  results.sort((a, b) => b.heuristicScore - a.heuristicScore);
  return results.slice(0, 2);
}

// --- Source 4: YouTube Music Native Lyrics ---

async function fetchYtmCandidate(
  videoId: string,
  query: NormalizedTrackQuery,
  durationSec?: number,
): Promise<LyricsCandidate | null> {
  try {
    const plain = await getNativeLyrics(videoId);
    if (!plain) return null;
    return finalizeCandidate({
      source: 'ytm',
      query,
      targetDurationSec: durationSec,
      candTitle: query.title,
      candArtist: query.artist,
      candDurationSec: durationSec,
      synced: false,
      lines: [],
      plainText: plain,
      extraBonus: 0.05,
    });
  } catch {
    return null;
  }
}

// --- Smart Parallel Collection with Straggler Cutoff ---

async function collectCandidatesAcrossSources(
  sources: LyricSource[],
  query: NormalizedTrackQuery,
  album: string | undefined,
  durationSec: number | undefined,
): Promise<LyricsCandidate[]> {
  const activeSources = sources.filter((s) => s !== 'none' && s !== 'ytm');
  if (activeSources.length === 0 || !query.title) return [];

  const collected: LyricsCandidate[] = [];
  let remaining = activeSources.length;
  let hasGoodSynced = false;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;

  return new Promise<LyricsCandidate[]>((resolve) => {
    const finish = () => {
      if (settled) return;
      settled = true;
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      resolve(collected);
    };

    for (const source of activeSources) {
      const task =
        source === 'netease'
          ? fetchNeteaseCandidates(query, durationSec)
          : source === 'kugou'
            ? fetchKugouCandidates(query, durationSec)
            : source === 'lrclib'
              ? fetchLrclibCandidates(query, album, durationSec)
              : Promise.resolve<LyricsCandidate[]>([]);

      task
        .then((items) => {
          if (settled) return;
          for (const item of items) {
            collected.push(item);
            if (item.synced && !item.isInstrumentalPlaceholder && item.heuristicScore >= 0.65) {
              hasGoodSynced = true;
            }
          }
        })
        .catch(() => {
          // Ignore source failure
        })
        .finally(() => {
          remaining -= 1;
          if (remaining <= 0) {
            finish();
          } else if (hasGoodSynced && !graceTimer && !settled) {
            // Once a healthy source already returned strong synced candidates, cap wait for slow/blocked stragglers
            graceTimer = setTimeout(finish, SOURCE_STRAGGLER_GRACE_MS);
            graceTimer.unref?.();
          }
        });
    }
  });
}

// --- Candidate Selection (Jev Scoring + Graceful Heuristic Fallback) ---

function selectBestCandidateHeuristically(
  candidates: LyricsCandidate[],
  query: NormalizedTrackQuery,
  priority: LyricSource[],
): LyricsCandidate | null {
  const wantsInstrumental = INSTRUMENTAL_TARGET_RE.test(`${query.rawTitle} ${query.title}`);
  const usable = candidates.filter((c) => wantsInstrumental || !c.isInstrumentalPlaceholder);
  if (usable.length === 0) return null;

  const priorityIndex = (src: LyricSource) => {
    const idx = priority.indexOf(src);
    return idx >= 0 ? idx : priority.length;
  };

  const ranked = usable
    .map((cand) => {
      const pBonus = (priority.length - priorityIndex(cand.source)) * 0.03;
      return { cand, total: cand.heuristicScore + pBonus };
    })
    .sort((a, b) => b.total - a.total);

  // Prefer synced candidate meeting quality bar
  const bestSynced = ranked.find(
    (r) =>
      r.cand.synced &&
      r.cand.lines.length >= 2 &&
      r.cand.titleSim >= 0.35 &&
      r.cand.heuristicScore >= 0.42,
  );
  if (bestSynced) return bestSynced.cand;

  // Fallback to plain text candidate meeting quality bar
  const bestPlain = ranked.find(
    (r) =>
      Boolean(r.cand.plainText) &&
      (r.cand.source === 'ytm' || (r.cand.titleSim >= 0.35 && r.cand.heuristicScore >= 0.35)),
  );
  return bestPlain ? bestPlain.cand : null;
}

function shortlistForJev(
  candidates: LyricsCandidate[],
  priority: LyricSource[],
  maxTotal = 8,
): LyricsCandidate[] {
  const picked: LyricsCandidate[] = [];
  const used = new Set<LyricsCandidate>();

  // Guarantee representation from each source (top 2 per source) before filling remaining slots
  for (const src of priority) {
    const bySource = candidates
      .filter((c) => c.source === src)
      .sort((a, b) => b.heuristicScore - a.heuristicScore);
    for (const c of bySource.slice(0, 2)) {
      if (picked.length >= maxTotal) break;
      picked.push(c);
      used.add(c);
    }
  }

  if (picked.length < maxTotal) {
    const rest = candidates
      .filter((c) => !used.has(c))
      .sort((a, b) => b.heuristicScore - a.heuristicScore);
    for (const c of rest) {
      if (picked.length >= maxTotal) break;
      picked.push(c);
    }
  }

  return picked;
}

async function selectBestCandidateWithJev(
  candidates: LyricsCandidate[],
  query: NormalizedTrackQuery,
  album: string | undefined,
  durationSec: number | undefined,
  priority: LyricSource[],
): Promise<{ decided: boolean; winner: LyricsCandidate | null }> {
  const jevCfg = getActiveJevConfig();
  if (!jevCfg || candidates.length === 0) {
    return { decided: false, winner: null };
  }

  const shortlisted = shortlistForJev(candidates, priority, 8);
  const priorityRankOf = (src: LyricSource) => {
    const idx = priority.indexOf(src);
    return idx >= 0 ? idx + 1 : priority.length + 1;
  };

  const jevCandidates: LyricsCandidateForJev[] = shortlisted.map((c, idx) => ({
    id: `c${idx}`,
    source: c.source,
    sourcePriorityRank: priorityRankOf(c.source),
    title: c.title,
    artist: c.artist,
    album: c.album,
    durationSec: c.durationSec,
    synced: c.synced,
    lineCount: c.lines.length,
    hasTranslation: c.hasTranslation,
    preview: buildLyricsPreview(c.lines, c.plainText),
  }));

  try {
    const res = await scoreLyricsCandidatesWithJev(
      {
        rawTitle: query.rawTitle,
        rawArtist: query.rawArtist,
        normalizedTitle: query.title,
        normalizedArtist: query.artist,
        version: query.version,
        album,
        durationSec,
        priority,
      },
      jevCandidates,
      jevCfg,
    );

    if (!res) {
      return { decided: false, winner: null };
    }

    const noneProb = res.choiceProbabilities.none ?? 0;
    let maxScore = -1;
    for (const jc of jevCandidates) {
      const s = res.scores[jc.id]?.score ?? 0;
      if (s > maxScore) maxScore = s;
    }

    // If Jev explicitly says none of the candidates match and individual scores are low, reject all
    if (res.bestChoice === 'none' && (maxScore < 1.8 || (noneProb >= 0.7 && maxScore < 2.2))) {
      return { decided: true, winner: null };
    }

    const wantsInstrumental = INSTRUMENTAL_TARGET_RE.test(`${query.rawTitle} ${query.title}`);

    let bestCandidate: LyricsCandidate | null = null;
    let bestRankScore = -Infinity;

    for (let i = 0; i < shortlisted.length; i++) {
      const cand = shortlisted[i];
      if (!wantsInstrumental && cand.isInstrumentalPlaceholder) continue;

      const id = `c${i}`;
      const jevScore = res.scores[id]?.score ?? 0;
      const choiceProb = res.choiceProbabilities[id] ?? 0;
      const isChosen = res.bestChoice === id;

      // Minimum acceptance gate so Jev never picks a clearly wrong song
      if (jevScore < 1.5 && !(isChosen && jevScore >= 1.2)) continue;

      const pRank = priorityRankOf(cand.source);
      const rankScore =
        jevScore +
        choiceProb * 1.2 +
        (cand.synced ? 0.25 : 0) +
        (cand.hasTranslation ? 0.15 : 0) -
        pRank * 0.03;

      if (rankScore > bestRankScore) {
        bestRankScore = rankScore;
        bestCandidate = cand;
      }
    }

    return { decided: true, winner: bestCandidate };
  } catch (err) {
    console.warn('[lyrics] Jev scoring failed, falling back to heuristic selection:', err);
    return { decided: false, winner: null };
  }
}

// --- Main Orchestrator ---

export interface LyricsLookupParams {
  videoId: string;
  title?: string;
  artist?: string;
  album?: string;
  durationSec?: number;
  forceRefresh?: boolean;
}

export async function getLyricsForTrack(params: LyricsLookupParams): Promise<LyricsResponse> {
  const { videoId, forceRefresh } = params;
  const rawTitle = (params.title || '').trim();
  const rawArtist = (params.artist || '').trim();

  if (!forceRefresh) {
    const cached = getCachedLyrics(videoId);
    if (cached) {
      const cleanTitle = normalizeTrackTitle(rawTitle) || rawTitle;
      const pending = maybeScheduleFurigana(cached, {
        title: cleanTitle,
        artist: normalizeArtistName(rawArtist),
      });
      return pending ? { ...cached, furiganaStatus: 'pending' } : cached;
    }

    const existing = inFlightLyricsByVideoId.get(videoId);
    if (existing) {
      return existing;
    }
  }

  const task = computeLyricsForTrack(params);
  if (!forceRefresh) {
    inFlightLyricsByVideoId.set(videoId, task);
  }
  try {
    return await task;
  } finally {
    if (!forceRefresh && inFlightLyricsByVideoId.get(videoId) === task) {
      inFlightLyricsByVideoId.delete(videoId);
    }
  }
}

async function computeLyricsForTrack(params: LyricsLookupParams): Promise<LyricsResponse> {
  const { videoId, forceRefresh } = params;
  const rawTitle = (params.title || '').trim();
  const rawArtist = (params.artist || '').trim();
  const album = (params.album || '').trim() || undefined;
  const durationSec =
    typeof params.durationSec === 'number' && Number.isFinite(params.durationSec) && params.durationSec > 0
      ? params.durationSec
      : undefined;

  const priority = getSettings().lyricsPriority;

  // Step 1: Normalize track title & artist (via general LLM when configured, else rule-based fallback)
  const query = await resolveNormalizedQuery({
    rawTitle,
    rawArtist,
    album,
    forceRefresh,
  });

  // Step 2: Gather candidate lyrics across enabled search sources in parallel
  const candidates = await collectCandidatesAcrossSources(priority, query, album, durationSec);

  // If YTM is explicitly prioritized first and we have no synced candidates, include it right away
  const ytmAllowed = priority.includes('ytm');
  if (ytmAllowed && priority[0] === 'ytm') {
    const ytmCand = await fetchYtmCandidate(videoId, query, durationSec);
    if (ytmCand) candidates.push(ytmCand);
  }

  // Step 3: Score & choose best candidate via Jev (if configured & enabled), else graceful heuristic fallback
  let winner: LyricsCandidate | null = null;
  const jevDecision = await selectBestCandidateWithJev(
    candidates,
    query,
    album,
    durationSec,
    priority,
  );

  if (jevDecision.decided) {
    winner = jevDecision.winner;
  } else {
    winner = selectBestCandidateHeuristically(candidates, query, priority);
  }

  // Step 4: Fallback to YouTube Music native lyrics if no search candidate won
  if (!winner && ytmAllowed && priority[0] !== 'ytm') {
    winner = await fetchYtmCandidate(videoId, query, durationSec);
  }

  if (winner && winner.synced && winner.lines.length > 0) {
    const response: LyricsResponse = {
      videoId,
      synced: true,
      source: winner.source,
      lines: winner.lines,
      cached: false,
    };
    setCachedLyrics(videoId, response, CACHE_HIT_TTL_MS);
    const pending = maybeScheduleFurigana(response, {
      title: query.title,
      artist: query.artist,
    });
    return pending ? { ...response, furiganaStatus: 'pending' } : response;
  }

  if (winner && winner.plainText) {
    const plainResponse: LyricsResponse = {
      videoId,
      synced: false,
      source: winner.source,
      lines: [],
      plainText: winner.plainText,
      cached: false,
    };
    setCachedLyrics(videoId, plainResponse, CACHE_HIT_TTL_MS);
    return plainResponse;
  }

  const miss: LyricsResponse = {
    videoId,
    synced: false,
    source: 'none',
    lines: [],
    cached: false,
  };
  setCachedLyrics(videoId, miss, CACHE_MISS_TTL_MS);
  return miss;
}
