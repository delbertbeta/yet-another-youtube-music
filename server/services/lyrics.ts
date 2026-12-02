import zlib from 'node:zlib';
import type { LyricLine, LyricSource, LyricsResponse } from '../../shared/types.js';
import { getCachedLyrics, getSettings, setCachedLyrics } from '../db.js';
import { maybeScheduleFurigana } from './furigana.js';
import { proxiedFetch } from './http.js';
import { getNativeLyrics } from './ytm.js';

const CACHE_HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const CACHE_MISS_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 days

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// --- Title Normalization & Matching ---

export function normalizeTrackTitle(rawTitle: string): string {
  let cleaned = rawTitle.trim();

  // Extract core title from Japanese cover/release wrappers such as:
  // "米津玄師『アイネクライネ』Full Cover by Lefty Hand Cream" or "大橋卓弥「ありがとう」Special version"
  const jpQuoteMatch = cleaned.match(/^.+?[『「]([^』」]{2,})[』」](.*)$/);
  if (jpQuoteMatch) {
    const inside = jpQuoteMatch[1].trim();
    const after = jpQuoteMatch[2].trim();
    if (
      inside &&
      (!after ||
        /cover|ver\.?|version|special|live|acoustic|mv|music\s*video|official|by\s+|合作|翻唱|主题曲|片尾曲|插曲/i.test(
          after,
        ))
    ) {
      cleaned = inside;
    }
  }

  cleaned = cleaned
    .replace(
      /\s*[\(\[【（][^)\]}】）]*(?:official|music\s*video|mv|lyric|audio|remaster|live|ver\.?|version|feat\.?|ft\.?|explicit|hq|hd|4k|prod\.?|cover|acoustic|special|single|合作音乐人|合作|电视剧|电影|网剧|动漫|动画|游戏|主题曲|片头曲|片尾曲|插曲|推广曲|宣传曲|翻唱)[^)\]}】）]*[\)\]】）]/gi,
      '',
    )
    .replace(/\s*[-–—]\s*(?:official|remaster|single|radio\s*edit|acoustic|live|special\s*version).*$/i, '')
    .replace(/\s+(?:feat\.?|ft\.?)\s+.+$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned || rawTitle.trim();
}

function normalizeForCompare(str: string): string {
  return str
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
    return 0.8 * (Math.min(na.length, nb.length) / Math.max(na.length, nb.length));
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
    // Skip pure metadata tags or empty lines
    if (!text) continue;

    for (const timeMs of timestamps) {
      parsed.push({ timeMs, text });
    }
  }

  parsed.sort((a, b) => a.timeMs - b.timeMs);

  // Deduplicate identical timestamp + text entries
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

async function fetchJsonWithTimeout(url: string, headers: Record<string, string>, useProxy = false): Promise<any> {
  const fetcher = useProxy ? proxiedFetch : globalThis.fetch;
  const res = await fetcher(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

// --- Source 1: Netease Cloud Music (网易云音乐) ---

async function fetchFromNetease(
  title: string,
  artist: string,
  durationSec?: number,
): Promise<{ synced: boolean; lines: LyricLine[]; plainText?: string } | null> {
  try {
    const keyword = artist ? `${title} ${artist}` : title;
    const baseHeaders = {
      Referer: 'https://music.163.com/',
      'User-Agent': BROWSER_UA,
      Accept: 'application/json',
      'X-Real-IP': '118.88.80.88',
      'X-Forwarded-For': '118.88.80.88',
    };

    const formBody = new URLSearchParams({
      s: keyword,
      type: '1',
      limit: '6',
    }).toString();

    const searchRes = await globalThis.fetch('https://music.163.com/api/cloudsearch/pc', {
      method: 'POST',
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody,
      signal: AbortSignal.timeout(8000),
    });
    if (!searchRes.ok) return null;

    const searchData = (await searchRes.json()) as any;
    const songs: any[] = searchData?.result?.songs ?? [];
    if (songs.length === 0) return null;

    // Score candidates by title similarity + artist match + duration closeness
    let bestSong: any = null;
    let bestScore = -1;
    for (const song of songs) {
      const sTitle = String(song?.name || '');
      const rawArtists = Array.isArray(song?.ar)
        ? song.ar
        : Array.isArray(song?.artists)
          ? song.artists
          : [];
      const sArtists = rawArtists.map((a: any) => String(a?.name || '')).join(' ');
      const rawDurationMs =
        typeof song?.dt === 'number'
          ? song.dt
          : typeof song?.duration === 'number'
            ? song.duration
            : undefined;
      const sDurationSec = rawDurationMs ? rawDurationMs / 1000 : undefined;

      const titleScore = similarityScore(title, sTitle);
      const artistScore = artist ? similarityScore(artist, sArtists) : 0.5;
      let durationBonus = 0;
      if (durationSec && sDurationSec) {
        const diff = Math.abs(durationSec - sDurationSec);
        if (diff <= 3) durationBonus = 0.25;
        else if (diff <= 8) durationBonus = 0.12;
        else if (diff > 30) durationBonus = -0.25;
      }

      const total = titleScore * 0.65 + artistScore * 0.35 + durationBonus;
      if (total > bestScore) {
        bestScore = total;
        bestSong = song;
      }
    }

    if (!bestSong?.id || bestScore < 0.3) return null;

    const lyricUrl = `https://music.163.com/api/song/lyric?id=${bestSong.id}&lv=-1&tv=-1&os=pc`;
    const lyricData = await fetchJsonWithTimeout(lyricUrl, baseHeaders, false);
    const rawLrc = typeof lyricData?.lrc?.lyric === 'string' ? lyricData.lrc.lyric : '';
    const rawTrans = typeof lyricData?.tlyric?.lyric === 'string' ? lyricData.tlyric.lyric : '';

    if (!rawLrc.trim()) return null;

    const lines = mergeTranslatedLrc(parseLrc(rawLrc), rawTrans);
    if (lines.length >= 2) {
      return { synced: true, lines };
    }

    // Plain lyrics fallback
    const plain = rawLrc.replace(LRC_TIME_REGEX, '').trim();
    if (plain) {
      return { synced: false, lines: [], plainText: plain };
    }
    return null;
  } catch {
    return null;
  }
}

// --- Source 2: Kugou Music (酷狗音乐 — KRC with bilingual translations + LRC fallback) ---

const KUGOU_KRC_KEY = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];

function parseKugouKrc(b64Content: string): LyricLine[] {
  const raw = Buffer.from(b64Content, 'base64');
  if (raw.length <= 4) return [];

  // Skip 4-byte "krc1" header and XOR-decrypt payload
  const encrypted = Buffer.alloc(raw.length - 4);
  for (let i = 0; i < encrypted.length; i++) {
    encrypted[i] = raw[i + 4] ^ KUGOU_KRC_KEY[i % 16];
  }
  const text = zlib.inflateSync(encrypted).toString('utf8');

  // Extract optional bilingual Chinese translation array from [language:<base64>]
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

  // 1. Prefer KRC format (contains both word-accurate timing and bilingual Chinese translations)
  try {
    const krcUrl = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${idEncoded}&accesskey=${keyEncoded}&fmt=krc&charset=utf8`;
    const krcData = await fetchJsonWithTimeout(krcUrl, headers, false);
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

  // 2. Fallback to standard LRC format
  const dlUrl = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${idEncoded}&accesskey=${keyEncoded}&fmt=lrc&charset=utf8`;
  const dlData = await fetchJsonWithTimeout(dlUrl, headers, false);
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

async function searchKugouSongHash(
  title: string,
  artist: string,
  durationSec: number | undefined,
  headers: Record<string, string>,
): Promise<{ hash: string; durationMs: number; keyword: string } | null> {
  const queries = artist ? [`${title} ${artist}`, title] : [title];
  let bestSong: any = null;
  let bestScore = -1;

  for (const q of queries) {
    try {
      const url = `http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(q)}&page=1&pagesize=8`;
      const data = await fetchJsonWithTimeout(url, headers, false);
      const list: any[] = data?.data?.info ?? [];
      for (const item of list) {
        const sTitle = String(item?.songname || '');
        const sArtist = String(item?.singername || '');
        const titleSim = similarityScore(title, sTitle);
        if (titleSim < 0.45) continue;

        const artistSim = artist ? similarityScore(artist, sArtist) : 0.5;
        let durBonus = 0;
        const itemDur = typeof item?.duration === 'number' ? item.duration : 0;
        if (durationSec && itemDur > 0) {
          const diff = Math.abs(durationSec - itemDur);
          if (diff <= 5) durBonus = 0.25;
          else if (diff <= 12) durBonus = 0.12;
          else if (diff > 35) durBonus = -0.25;
        }
        const total = titleSim * 0.65 + artistSim * 0.35 + durBonus;
        if (total > bestScore && item?.hash) {
          bestScore = total;
          bestSong = item;
        }
      }
      // If first query already found a high-confidence match, skip broader title-only search
      if (bestScore >= 0.72) break;
    } catch {
      // Ignore mobilecdn transient error and try next query / fallback
    }
  }

  if (!bestSong?.hash || bestScore < 0.48) return null;

  const songDurSec = typeof bestSong.duration === 'number' && bestSong.duration > 0 ? bestSong.duration : durationSec || 0;
  const singer = String(bestSong.singername || artist || '').trim();
  const songName = String(bestSong.songname || title).trim();
  return {
    hash: String(bestSong.hash),
    durationMs: Math.round(songDurSec * 1000),
    keyword: singer ? `${singer} - ${songName}` : songName,
  };
}

async function fetchFromKugou(
  title: string,
  artist: string,
  durationSec?: number,
): Promise<{ synced: boolean; lines: LyricLine[]; plainText?: string } | null> {
  try {
    const headers = {
      'User-Agent': BROWSER_UA,
      Accept: 'application/json',
    };

    const durationMs = durationSec && durationSec > 0 ? Math.round(durationSec * 1000) : 0;
    let candidates: any[] = [];
    let matchedViaHash = false;

    // Stage 1: Song catalog search -> MD5 hash lookup (unlocks KuGou's official bilingual KRC lyrics)
    const songHit = await searchKugouSongHash(title, artist, durationSec, headers);
    if (songHit) {
      const hashUrl =
        `https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&hash=${encodeURIComponent(songHit.hash)}` +
        (songHit.durationMs > 0 ? `&duration=${songHit.durationMs}` : '') +
        `&keyword=${encodeURIComponent(songHit.keyword)}`;
      const hashData = await fetchJsonWithTimeout(hashUrl, headers, false).catch(() => null);
      if (Array.isArray(hashData?.candidates) && hashData.candidates.length > 0) {
        candidates = hashData.candidates;
        matchedViaHash = true;
      }
    }

    // Stage 2: Direct keyword fallback on lyrics.kugou.com/search
    if (candidates.length === 0) {
      const primaryKw = artist ? `${artist} - ${title}` : title;
      const fallbackUrls: string[] = [];
      if (durationMs > 0) {
        fallbackUrls.push(
          `https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(primaryKw)}&duration=${durationMs}`,
        );
      }
      fallbackUrls.push(
        `https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(primaryKw)}`,
      );
      if (artist) {
        fallbackUrls.push(
          `https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(title)}`,
        );
      }

      for (const url of fallbackUrls) {
        const searchData = await fetchJsonWithTimeout(url, headers, false).catch(() => null);
        if (Array.isArray(searchData?.candidates) && searchData.candidates.length > 0) {
          candidates = searchData.candidates;
          break;
        }
      }
    }

    if (candidates.length === 0) return null;

    // Score & sort candidates, preferring official recommended KRC (krctype=1) + strong title/artist match
    const scored = candidates
      .slice(0, 8)
      .map((cand) => {
        const cTitle = String(cand?.song || '');
        const cArtist = String(cand?.singer || '');
        const titleSim = similarityScore(title, cTitle);
        const artistSim = artist ? similarityScore(artist, cArtist) : 0.5;
        const officialBonus =
          (cand?.krctype === 1 ? 0.14 : 0) + (cand?.product_from === '官方推荐歌词' ? 0.12 : 0);
        const score =
          titleSim * 0.58 + artistSim * 0.25 + (Number(cand?.score) || 0) / 500 + officialBonus;
        return { cand, titleSim, score };
      })
      .filter((item) => matchedViaHash || item.titleSim >= 0.45)
      .sort((a, b) => b.score - a.score);

    if (scored.length === 0) return null;

    let firstSynced: { synced: boolean; lines: LyricLine[]; plainText?: string } | null = null;
    for (const item of scored.slice(0, 2)) {
      const result = await downloadKugouCandidate(item.cand, headers);
      if (!result) continue;
      if (result.synced && result.hasTranslation) {
        return { synced: true, lines: result.lines };
      }
      if (!firstSynced) {
        firstSynced = { synced: result.synced, lines: result.lines, plainText: result.plainText };
      }
    }

    return firstSynced;
  } catch {
    return null;
  }
}

// --- Source 3: LRCLIB ---

async function fetchFromLrclib(
  title: string,
  artist: string,
  album?: string,
  durationSec?: number,
): Promise<{ synced: boolean; lines: LyricLine[]; plainText?: string } | null> {
  const headers = {
    'User-Agent': 'yet-another-youtube-music/1.0.0 (https://github.com/delbertbeta/yet-another-youtube-music)',
    Accept: 'application/json',
  };

  // Attempt exact /api/get first when artist is known
  if (artist) {
    try {
      const params = new URLSearchParams({
        track_name: title,
        artist_name: artist,
      });
      if (album) params.set('album_name', album);
      if (durationSec && durationSec > 0) params.set('duration', String(Math.round(durationSec)));

      const exact = await fetchJsonWithTimeout(`https://lrclib.net/api/get?${params.toString()}`, headers, true);
      if (typeof exact?.syncedLyrics === 'string' && exact.syncedLyrics.trim()) {
        const lines = parseLrc(exact.syncedLyrics);
        if (lines.length >= 2) return { synced: true, lines };
      }
      if (typeof exact?.plainLyrics === 'string' && exact.plainLyrics.trim()) {
        return { synced: false, lines: [], plainText: exact.plainLyrics.trim() };
      }
    } catch {
      // Fall through to /api/search
    }
  }

  // Fallback to /api/search
  try {
    const q = artist ? `${title} ${artist}` : title;
    const results = await fetchJsonWithTimeout(
      `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
      headers,
      true,
    );
    if (!Array.isArray(results) || results.length === 0) return null;

    let bestItem: any = null;
    let bestScore = -1;
    for (const item of results.slice(0, 8)) {
      const titleSim = similarityScore(title, String(item?.trackName || ''));
      const artistSim = artist ? similarityScore(artist, String(item?.artistName || '')) : 0.5;
      const syncedBonus = item?.syncedLyrics ? 0.2 : 0;
      let durBonus = 0;
      if (durationSec && typeof item?.duration === 'number') {
        const diff = Math.abs(durationSec - item.duration);
        if (diff <= 4) durBonus = 0.2;
        else if (diff > 25) durBonus = -0.2;
      }
      const score = titleSim * 0.6 + artistSim * 0.3 + syncedBonus + durBonus;
      if (score > bestScore) {
        bestScore = score;
        bestItem = item;
      }
    }

    if (!bestItem || bestScore < 0.35) return null;

    if (typeof bestItem.syncedLyrics === 'string' && bestItem.syncedLyrics.trim()) {
      const lines = parseLrc(bestItem.syncedLyrics);
      if (lines.length >= 2) return { synced: true, lines };
    }
    if (typeof bestItem.plainLyrics === 'string' && bestItem.plainLyrics.trim()) {
      return { synced: false, lines: [], plainText: bestItem.plainLyrics.trim() };
    }
    return null;
  } catch {
    return null;
  }
}

// --- Source 4: YouTube Music Native Lyrics ---

async function fetchFromYtm(
  videoId: string,
): Promise<{ synced: boolean; lines: LyricLine[]; plainText?: string } | null> {
  const plain = await getNativeLyrics(videoId);
  if (!plain) return null;
  return { synced: false, lines: [], plainText: plain };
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
  const cleanTitle = normalizeTrackTitle(rawTitle) || rawTitle;
  const artist = (params.artist || '').trim();

  if (!forceRefresh) {
    const cached = getCachedLyrics(videoId);
    if (cached) {
      const pending = maybeScheduleFurigana(cached, { title: cleanTitle, artist });
      return pending ? { ...cached, furiganaStatus: 'pending' } : cached;
    }
  }

  const album = (params.album || '').trim() || undefined;
  const durationSec =
    typeof params.durationSec === 'number' && Number.isFinite(params.durationSec) && params.durationSec > 0
      ? params.durationSec
      : undefined;

  const priority = getSettings().lyricsPriority;
  let plainFallback: LyricsResponse | null = null;

  for (const source of priority) {
    if (source === 'none') continue;
    let hit: { synced: boolean; lines: LyricLine[]; plainText?: string } | null = null;

    if (source === 'netease' && cleanTitle) {
      hit = await fetchFromNetease(cleanTitle, artist, durationSec);
    } else if (source === 'kugou' && cleanTitle) {
      hit = await fetchFromKugou(cleanTitle, artist, durationSec);
    } else if (source === 'lrclib' && cleanTitle) {
      hit = await fetchFromLrclib(cleanTitle, artist, album, durationSec);
    } else if (source === 'ytm') {
      hit = await fetchFromYtm(videoId);
    }

    if (!hit) continue;

    if (hit.synced && hit.lines.length > 0) {
      const response: LyricsResponse = {
        videoId,
        synced: true,
        source: source as LyricSource,
        lines: hit.lines,
        cached: false,
      };
      setCachedLyrics(videoId, response, CACHE_HIT_TTL_MS);
      const pending = maybeScheduleFurigana(response, { title: cleanTitle, artist });
      return pending ? { ...response, furiganaStatus: 'pending' } : response;
    }

    if (!plainFallback && hit.plainText) {
      plainFallback = {
        videoId,
        synced: false,
        source: source as LyricSource,
        lines: [],
        plainText: hit.plainText,
        cached: false,
      };
    }
  }

  if (plainFallback) {
    setCachedLyrics(videoId, plainFallback, CACHE_HIT_TTL_MS);
    return plainFallback;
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
