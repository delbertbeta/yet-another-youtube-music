import type { JevTestResponse, LyricSource } from '../../shared/types.js';
import { getJevApiKey, getSettings } from '../db.js';
import { proxiedFetch } from './http.js';

const DEFAULT_JEV_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
const JEV_REQUEST_TIMEOUT_MS = 10_000;

export interface JevRuntimeConfig {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  useProxy: boolean;
}

export interface LyricsCandidateForJev {
  id: string;
  source: LyricSource;
  sourcePriorityRank: number;
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  synced: boolean;
  lineCount: number;
  hasTranslation: boolean;
  preview: string;
}

export interface JevScoringTarget {
  rawTitle: string;
  rawArtist: string;
  normalizedTitle: string;
  normalizedArtist: string;
  version?: string;
  album?: string;
  durationSec?: number;
  priority: LyricSource[];
}

export interface JevCandidateScore {
  score: number;
  confidence: number;
}

export interface JevScoringResult {
  model: string;
  bestChoice: string;
  bestConfidence: number;
  choiceProbabilities: Record<string, number>;
  scores: Record<string, JevCandidateScore>;
}

export function resolveJevEndpoint(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_JEV_ENDPOINT;
  if (/\/systemone$/i.test(trimmed)) return trimmed;
  if (/\/v1$/i.test(trimmed)) return `${trimmed}/systemone`;
  return `${trimmed}/v1/systemone`;
}

export function getActiveJevConfig(): JevRuntimeConfig | null {
  const settings = getSettings();
  if (!settings.jevEnabled) return null;
  const apiKey = getJevApiKey();
  if (!apiKey) return null;
  return {
    apiBaseUrl: settings.jevApiBaseUrl,
    apiKey,
    model: settings.jevModel || 'jev-latest',
    useProxy: settings.jevUseProxy,
  };
}

interface JevSystemOneResponse {
  model?: string;
  answers?: Record<
    string,
    {
      type?: string;
      choice?: string;
      score?: number;
      confidence?: number;
      probabilities?: Record<string, number>;
    }
  >;
}

async function callJevSystemOne(
  body: Record<string, unknown>,
  cfg: JevRuntimeConfig,
  timeoutMs = JEV_REQUEST_TIMEOUT_MS,
): Promise<JevSystemOneResponse> {
  const endpoint = resolveJevEndpoint(cfg.apiBaseUrl);
  const fetcher = cfg.useProxy ? proxiedFetch : globalThis.fetch;

  const res = await fetcher(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Jev API HTTP ${res.status}: ${errText.slice(0, 240) || res.statusText}`);
  }

  return (await res.json()) as JevSystemOneResponse;
}

const SCORE_RUBRIC = [
  'Completely wrong song, unauthorized cover, instrumental/no-lyrics placeholder, or mismatched junk',
  'Poor match: wrong artist, wrong version/cut (e.g. Live/Remix/TV Size mismatch), or severe duration mismatch',
  'Acceptable match: right song and artist, but unsynced plain lyrics or noticeable version/duration discrepancy',
  'Strong match: right song, right artist, right version, synced lyrics with close duration',
  'Ideal match: exact song, artist, version, accurate duration, and rich synced lyrics (with Chinese translation for foreign songs)',
];

function sanitizeOneLine(text: string, maxLen: number): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export async function scoreLyricsCandidatesWithJev(
  target: JevScoringTarget,
  candidates: LyricsCandidateForJev[],
  cfgOverride?: JevRuntimeConfig,
): Promise<JevScoringResult | null> {
  const cfg = cfgOverride ?? getActiveJevConfig();
  if (!cfg || candidates.length === 0) return null;

  const targetLines = [
    'Target Track:',
    `- Raw Title: ${sanitizeOneLine(target.rawTitle, 180)}`,
    `- Raw Artist: ${sanitizeOneLine(target.rawArtist || '(unknown)', 120)}`,
    `- Normalized Title: ${sanitizeOneLine(target.normalizedTitle, 180)}`,
    `- Normalized Artist: ${sanitizeOneLine(target.normalizedArtist || '(unknown)', 120)}`,
    ...(target.version ? [`- Target Version: ${sanitizeOneLine(target.version, 80)}`] : []),
    ...(target.album ? [`- Album: ${sanitizeOneLine(target.album, 120)}`] : []),
    ...(target.durationSec ? [`- Duration: ${Math.round(target.durationSec)}s`] : []),
    `- Preferred Source Order (tie-breaker only): ${target.priority.join(' > ')}`,
    '',
    'Lyrics Candidates:',
  ];

  const choiceCriteria: Record<string, string> = {};
  const questions: Record<string, unknown> = {};

  for (const cand of candidates) {
    const durInfo =
      typeof cand.durationSec === 'number' && cand.durationSec > 0
        ? target.durationSec
          ? `${Math.round(cand.durationSec)}s (diff ${Math.abs(Math.round(cand.durationSec - target.durationSec))}s)`
          : `${Math.round(cand.durationSec)}s`
        : 'unknown';

    targetLines.push(
      `[${cand.id}] source=${cand.source} (rank ${cand.sourcePriorityRank}) | ` +
        `title="${sanitizeOneLine(cand.title, 120)}" | ` +
        `artist="${sanitizeOneLine(cand.artist || '(unknown)', 100)}" | ` +
        `duration=${durInfo} | synced=${cand.synced} | lines=${cand.lineCount} | ` +
        `hasChineseTranslation=${cand.hasTranslation} | ` +
        `preview="${sanitizeOneLine(cand.preview, 220)}"`,
    );

    choiceCriteria[cand.id] =
      `Candidate ${cand.id} (${cand.source}: ${sanitizeOneLine(cand.title, 60)} - ${sanitizeOneLine(cand.artist || 'unknown', 40)}, ${cand.synced ? 'synced' : 'plain'}${cand.hasTranslation ? '+CN' : ''})`;

    questions[`score_${cand.id}`] = {
      type: 'score',
      instructions: `Rate how accurately and completely candidate [${cand.id}] matches the target track. Treat Simplified/Traditional Chinese, Japanese kanji/kana, and romanized aliases of the same song or artist as equivalent. If the target track itself is a Cover (e.g. "Full Cover by ..."), matching the original artist's lyrics for the same song is acceptable (score 2-3) when no cover-specific lyrics exist. Otherwise, heavily penalize unauthorized covers, instrumental placeholders (e.g. 纯音乐), or wrong versions.`,
      criteria: SCORE_RUBRIC,
    };
  }

  choiceCriteria.none =
    'None of the candidates genuinely match the target track (all are wrong songs, wrong covers, or instrumental placeholders)';

  questions.best = {
    type: 'choice',
    instructions:
      'Select the single best lyrics candidate for the target track. Priority rules: (1) Exact song + artist match (treat Simplified/Traditional/Japanese/Romaji aliases as equivalent; if the target itself is a Cover, the original artist\'s lyrics for the same song are acceptable when no cover-specific lyrics exist; otherwise reject wrong covers and instrumental placeholders), (2) Matching version (keep Acoustic/Live/Movie ver./TV Size aligned with target; if target is standard studio version, prefer studio version), (3) Close duration, (4) Synced lyrics over plain lyrics, original-script lyrics over romaji-only lyrics, and Chinese translation bonus for non-Chinese songs, (5) Preferred source order when match quality is tied. Select "none" if no candidate matches.',
    criteria: choiceCriteria,
  };

  const data = await callJevSystemOne(
    {
      model: cfg.model || 'jev-latest',
      state: targetLines.join('\n'),
      questions,
    },
    cfg,
  );

  const answers = data?.answers;
  if (!answers || typeof answers !== 'object') {
    throw new Error('Jev API 未返回 answers 字段');
  }

  const bestAns = answers.best;
  const bestChoice = typeof bestAns?.choice === 'string' ? bestAns.choice : 'none';
  const bestConfidence = typeof bestAns?.confidence === 'number' ? bestAns.confidence : 0;
  const choiceProbabilities: Record<string, number> = {};
  if (bestAns?.probabilities && typeof bestAns.probabilities === 'object') {
    for (const [k, v] of Object.entries(bestAns.probabilities)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        choiceProbabilities[k] = v;
      }
    }
  }

  const scores: Record<string, JevCandidateScore> = {};
  for (const cand of candidates) {
    const scoreAns = answers[`score_${cand.id}`];
    if (typeof scoreAns?.score === 'number' && Number.isFinite(scoreAns.score)) {
      scores[cand.id] = {
        score: scoreAns.score,
        confidence:
          typeof scoreAns.confidence === 'number' && Number.isFinite(scoreAns.confidence)
            ? scoreAns.confidence
            : 0,
      };
    }
  }

  return {
    model: typeof data?.model === 'string' ? data.model : cfg.model,
    bestChoice,
    bestConfidence,
    choiceProbabilities,
    scores,
  };
}

export async function testJevConnection(params: {
  apiBaseUrl?: string;
  apiKey?: string;
  model?: string;
  useProxy?: boolean;
}): Promise<JevTestResponse> {
  const startedAt = Date.now();
  const settings = getSettings();

  const apiKey = params.apiKey?.trim() || getJevApiKey() || '';
  const apiBaseUrl = params.apiBaseUrl?.trim() || settings.jevApiBaseUrl;
  const model = params.model?.trim() || settings.jevModel || 'jev-latest';
  const useProxy =
    typeof params.useProxy === 'boolean' ? params.useProxy : settings.jevUseProxy;

  if (!apiKey) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: '请先填写并保存 Jev API Key（或在测试前输入 API Key）',
    };
  }

  try {
    const result = await scoreLyricsCandidatesWithJev(
      {
        rawTitle: 'Lemon (Official Music Video)',
        rawArtist: 'Kenshi Yonezu',
        normalizedTitle: 'Lemon',
        normalizedArtist: '米津玄師',
        durationSec: 255,
        priority: ['netease', 'kugou', 'lrclib', 'ytm'],
      },
      [
        {
          id: 'c0',
          source: 'netease',
          sourcePriorityRank: 1,
          title: 'Lemon',
          artist: '米津玄師',
          durationSec: 255,
          synced: true,
          lineCount: 48,
          hasTranslation: true,
          preview: '夢ならばどれほどよかったでしょう (如果这一切都是梦境该有多好)',
        },
        {
          id: 'c1',
          source: 'kugou',
          sourcePriorityRank: 2,
          title: 'Lemon (Cover)',
          artist: '某翻唱歌手',
          durationSec: 240,
          synced: true,
          lineCount: 42,
          hasTranslation: false,
          preview: '夢ならばどれほどよかったでしょう',
        },
      ],
      { apiBaseUrl, apiKey, model, useProxy },
    );

    if (!result) {
      return {
        ok: false,
        model,
        latencyMs: Date.now() - startedAt,
        error: 'Jev API 未返回有效打分结果',
      };
    }

    const pickedScore = result.scores[result.bestChoice]?.score;
    return {
      ok: true,
      model: result.model,
      choice: result.bestChoice,
      score: typeof pickedScore === 'number' ? Math.round(pickedScore * 100) / 100 : undefined,
      confidence: Math.round(result.bestConfidence * 100) / 100,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      model,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : '调用 Jev API 失败',
    };
  }
}
