import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { LyricsResponse, TrackItem } from '../../../shared/types';
import {
  getCachedLyricsClient,
  getLyrics,
  getNextQueue,
  getStreamUrl,
  invalidateClientLyricsCache,
  preheatStream,
  preloadLyrics,
  recordHistory,
  setLike,
} from '../lib/api';
import {
  bindMediaSessionHandlers,
  updateMediaSessionMetadata,
  updateMediaSessionPlaybackState,
  updateMediaSessionPosition,
} from '../lib/mediaSession';
import { formatArtists } from '../lib/format';
import {
  cacheAudioFromStream,
  deleteCachedAudioBlob,
  getCachedAudioBlob,
} from '../lib/localCache';

export type RepeatMode = 'off' | 'all' | 'one';

interface PersistedPlayerState {
  queue: TrackItem[];
  currentIndex: number;
  shuffle: boolean;
  repeat: RepeatMode;
}

const STORAGE_KEY = 'ym_car_player_state_v1';
const MAX_RETRIES = 5;
const STALL_TIMEOUT_MS = 12_000;

function loadPersistedState(): PersistedPlayerState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { queue: [], currentIndex: -1, shuffle: false, repeat: 'all' };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedPlayerState>;
    const queue = Array.isArray(parsed.queue) ? parsed.queue : [];
    const currentIndex =
      typeof parsed.currentIndex === 'number' &&
      parsed.currentIndex >= 0 &&
      parsed.currentIndex < queue.length
        ? parsed.currentIndex
        : queue.length > 0
          ? 0
          : -1;
    const shuffle = Boolean(parsed.shuffle);
    const repeat: RepeatMode = parsed.repeat === 'one' ? 'one' : 'all';
    return { queue, currentIndex, shuffle, repeat };
  } catch {
    return { queue: [], currentIndex: -1, shuffle: false, repeat: 'all' };
  }
}

export interface PlayerContextValue {
  queue: TrackItem[];
  currentIndex: number;
  currentTrack: TrackItem | null;
  isPlaying: boolean;
  isBuffering: boolean;
  error: string | null;
  reconnecting: boolean;
  reconnectAttempt: number;
  currentTime: number;
  duration: number;
  shuffle: boolean;
  repeat: RepeatMode;
  isFullPlayerOpen: boolean;
  isQueueOpen: boolean;
  lyrics: LyricsResponse | null;
  lyricsLoading: boolean;
  radioLoading: boolean;
  lastSeekAt: number;

  playTrack: (track: TrackItem, queue?: TrackItem[], startIndex?: number) => void;
  takeOverPlayback: (
    incomingQueue: TrackItem[],
    index: number,
    seekSec: number,
    autoPlay: boolean
  ) => void;
  startRadio: (track: TrackItem) => Promise<number>;
  togglePlay: () => void;
  retryCurrent: () => void;
  next: () => void;
  prev: () => void;
  seek: (sec: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  cyclePlayMode: () => 'all' | 'one' | 'shuffle';
  toggleLike: (track: TrackItem) => Promise<boolean>;
  removeFromQueue: (idx: number) => void;
  jumpToQueueIndex: (idx: number) => void;
  refreshLyricsSilently: (videoId: string) => void;
  openFullPlayer: () => void;
  closeFullPlayer: () => void;
  openQueue: () => void;
  closeQueue: () => void;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const initial = useMemo(() => loadPersistedState(), []);

  const [queue, setQueue] = useState<TrackItem[]>(initial.queue);
  const [currentIndex, setCurrentIndex] = useState<number>(initial.currentIndex);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffle, setShuffle] = useState(initial.shuffle);
  const [repeat, setRepeat] = useState<RepeatMode>(initial.repeat);
  const [isFullPlayerOpen, setIsFullPlayerOpen] = useState(false);
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [lyrics, setLyrics] = useState<LyricsResponse | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [radioLoading, setRadioLoading] = useState(false);
  const [lastSeekAt, setLastSeekAt] = useState(0);

  const currentTrack = useMemo(
    () => (currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null),
    [queue, currentIndex]
  );

  // Refs for audio element & resilient timers/state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const queueRef = useRef(queue);
  const currentIndexRef = useRef(currentIndex);
  const currentTrackRef = useRef(currentTrack);
  const shuffleRef = useRef(shuffle);
  const repeatRef = useRef(repeat);
  const shouldPlayRef = useRef(false);
  const lastKnownTimeRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const stallTimerRef = useRef<number | null>(null);
  const preheatedForVideoRef = useRef<string | null>(null);
  const loadedVideoIdRef = useRef<string | null>(null);
  const lyricsRequestIdRef = useRef(0);
  const autoRadioInFlightRef = useRef(false);
  const nextShuffleIndexRef = useRef<number | null>(null);
  const activeBlobUrlRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  const bgCacheTimerRef = useRef<number | null>(null);
  const bgCacheAbortRef = useRef<AbortController | null>(null);
  const bgCachedVideoRef = useRef<string | null>(null);

  queueRef.current = queue;
  currentIndexRef.current = currentIndex;
  currentTrackRef.current = currentTrack;
  shuffleRef.current = shuffle;
  repeatRef.current = repeat;

  // Sync document.title for Car OS / browser tabs / system media controls
  useEffect(() => {
    document.title = currentTrack
      ? `${currentTrack.title} - ${formatArtists(currentTrack.artists)} · Yet Another YouTube Music`
      : 'Yet Another YouTube Music';
  }, [currentTrack]);

  // Persist queue & playback modes
  useEffect(() => {
    try {
      const payload: PersistedPlayerState = {
        queue: queue.slice(0, 120),
        currentIndex: currentIndex < 120 ? currentIndex : 0,
        shuffle,
        repeat,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [queue, currentIndex, shuffle, repeat]);

  const clearTimers = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    if (bgCacheTimerRef.current !== null) {
      window.clearTimeout(bgCacheTimerRef.current);
      bgCacheTimerRef.current = null;
    }
  }, []);

  const revokeActiveBlobUrl = useCallback(() => {
    if (activeBlobUrlRef.current) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }
  }, []);

  const cancelBgAudioCache = useCallback(() => {
    if (bgCacheTimerRef.current !== null) {
      window.clearTimeout(bgCacheTimerRef.current);
      bgCacheTimerRef.current = null;
    }
    if (bgCacheAbortRef.current) {
      bgCacheAbortRef.current.abort();
      bgCacheAbortRef.current = null;
    }
  }, []);

  const fetchLyricsForTrack = useCallback((track: TrackItem | null) => {
    const reqId = ++lyricsRequestIdRef.current;
    if (!track) {
      setLyrics(null);
      setLyricsLoading(false);
      return;
    }

    // Instant 0ms display when lyrics were already preloaded into client memory cache
    const cached = getCachedLyricsClient(track.videoId);
    if (cached) {
      setLyrics(cached);
      setLyricsLoading(false);
      return;
    }

    setLyrics(null);
    setLyricsLoading(true);
    getLyrics(track)
      .then((res) => {
        if (lyricsRequestIdRef.current === reqId) {
          setLyrics(res);
        }
      })
      .catch(() => {
        if (lyricsRequestIdRef.current === reqId) {
          setLyrics({
            videoId: track.videoId,
            synced: false,
            source: 'none',
            lines: [],
          });
        }
      })
      .finally(() => {
        if (lyricsRequestIdRef.current === reqId) {
          setLyricsLoading(false);
        }
      });
  }, []);

  const refreshLyricsSilently = useCallback((videoId: string) => {
    invalidateClientLyricsCache(videoId);
    const active = currentTrackRef.current;
    if (!active || active.videoId !== videoId) return;
    const reqId = ++lyricsRequestIdRef.current;
    getLyrics(active, { bypassCache: true })
      .then((res) => {
        if (
          lyricsRequestIdRef.current === reqId &&
          currentTrackRef.current?.videoId === videoId
        ) {
          setLyrics(res);
        }
      })
      .catch(() => {
        // Ignore transient errors on background furigana refresh
      });
  }, []);

  // Load lyrics for restored track on initial mount
  useEffect(() => {
    if (initial.queue[initial.currentIndex]) {
      fetchLyricsForTrack(initial.queue[initial.currentIndex]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadAndPlayTrack = useCallback(
    (track: TrackItem, autoPlay: boolean, resumeFromSec = 0) => {
      const audio = audioRef.current;
      if (!audio) return;

      const seq = ++loadSeqRef.current;
      clearTimers();
      cancelBgAudioCache();
      revokeActiveBlobUrl();
      retryCountRef.current = 0;
      setReconnectAttempt(0);
      setReconnecting(false);
      setError(null);
      preheatedForVideoRef.current = null;
      bgCachedVideoRef.current = null;
      loadedVideoIdRef.current = track.videoId;
      lastKnownTimeRef.current = resumeFromSec;
      pendingSeekRef.current = resumeFromSec > 0 ? resumeFromSec : null;
      shouldPlayRef.current = autoPlay;

      setCurrentTime(resumeFromSec);
      setDuration(track.durationSec ?? 0);

      updateMediaSessionMetadata(track);
      fetchLyricsForTrack(track);

      if (autoPlay) {
        setIsBuffering(true);
        recordHistory(track).catch(() => {});
      }

      const startPlaybackWithSrc = (src: string, isBlob: boolean) => {
        if (loadSeqRef.current !== seq) {
          if (isBlob) URL.revokeObjectURL(src);
          return;
        }
        if (isBlob) {
          activeBlobUrlRef.current = src;
        }
        audio.src = src;
        audio.load();

        if (autoPlay) {
          const playPromise = audio.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch((err) => {
              if (err && err.name === 'AbortError') return;
              // Autoplay might be blocked before user gesture
              setIsPlaying(false);
              setIsBuffering(false);
            });
          }
        }
      };

      // Check local IndexedDB LRU cache first for instant 0ms playback; fall back to network stream on miss
      void getCachedAudioBlob(track.videoId)
        .then((blob) => {
          if (loadSeqRef.current !== seq) return;
          if (blob) {
            const blobUrl = URL.createObjectURL(blob);
            startPlaybackWithSrc(blobUrl, true);
          } else {
            startPlaybackWithSrc(getStreamUrl(track.videoId, 0), false);
          }
        })
        .catch(() => {
          startPlaybackWithSrc(getStreamUrl(track.videoId, 0), false);
        });
    },
    [cancelBgAudioCache, clearTimers, fetchLyricsForTrack, revokeActiveBlobUrl]
  );

  const scheduleReconnect = useCallback(
    (reason: string) => {
      const track = currentTrackRef.current;
      const audio = audioRef.current;
      if (!track || !audio || !shouldPlayRef.current) return;
      if (retryTimerRef.current !== null) return;

      const nextAttempt = retryCountRef.current + 1;
      if (nextAttempt > MAX_RETRIES) {
        clearTimers();
        setReconnecting(false);
        setIsBuffering(false);
        setIsPlaying(false);
        shouldPlayRef.current = false;
        setError(`网络中断 (${reason})，已自动重试 ${MAX_RETRIES} 次失败`);
        return;
      }

      retryCountRef.current = nextAttempt;
      setReconnectAttempt(nextAttempt);
      setReconnecting(true);
      setIsBuffering(true);
      setError(null);

      const delayMs = nextAttempt * 2000;
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = null;
        const latestTrack = currentTrackRef.current;
        const el = audioRef.current;
        if (!latestTrack || !el || !shouldPlayRef.current) return;

        pendingSeekRef.current = lastKnownTimeRef.current > 1 ? lastKnownTimeRef.current : null;
        el.src = getStreamUrl(latestTrack.videoId, nextAttempt);
        el.load();
        const p = el.play();
        if (p && typeof p.catch === 'function') {
          p.catch((err) => {
            if (err && err.name === 'AbortError') return;
          });
        }
      }, delayMs);
    },
    [clearTimers]
  );

  const peekNextIndex = useCallback((): number | null => {
    const q = queueRef.current;
    const idx = currentIndexRef.current;
    if (q.length === 0) return null;

    if (shuffleRef.current && q.length > 1) {
      const preselected = nextShuffleIndexRef.current;
      if (
        preselected !== null &&
        preselected >= 0 &&
        preselected < q.length &&
        preselected !== idx
      ) {
        return preselected;
      }
      let candidate = Math.floor(Math.random() * q.length);
      if (candidate === idx) {
        candidate = (idx + 1) % q.length;
      }
      nextShuffleIndexRef.current = candidate;
      return candidate;
    }

    if (idx + 1 < q.length) {
      return idx + 1;
    }

    if (repeatRef.current === 'all') {
      return 0;
    }

    return null;
  }, []);

  const pickNextIndex = useCallback((): number | null => {
    const nextIdx = peekNextIndex();
    nextShuffleIndexRef.current = null;
    return nextIdx;
  }, [peekNextIndex]);

  const queueTrackSignature = useMemo(
    () => queue.map((t) => t.videoId).join(','),
    [queue]
  );

  // Reset preselected shuffle target when track/queue order/mode changes and preload upcoming track lyrics
  useEffect(() => {
    nextShuffleIndexRef.current = null;
    if (queueRef.current.length <= 1 || currentIndex < 0) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const q = queueRef.current;
      const curIdx = currentIndexRef.current;
      const curId = q[curIdx]?.videoId;
      const targets: TrackItem[] = [];

      const nextIdx = peekNextIndex();
      if (nextIdx !== null && q[nextIdx] && q[nextIdx].videoId !== curId) {
        targets.push(q[nextIdx]);
      }

      // In sequential playback (not shuffle / single-loop), also warm up the track after next
      if (!shuffleRef.current && repeatRef.current !== 'one' && nextIdx !== null) {
        const secondIdx =
          nextIdx + 1 < q.length
            ? nextIdx + 1
            : repeatRef.current === 'all' && q.length > 2
              ? 0
              : null;
        if (
          secondIdx !== null &&
          secondIdx !== curIdx &&
          secondIdx !== nextIdx &&
          q[secondIdx] &&
          q[secondIdx].videoId !== curId
        ) {
          targets.push(q[secondIdx]);
        }
      }

      if (targets.length === 0) return;

      void (async () => {
        for (const t of targets) {
          if (cancelled) break;
          await preloadLyrics(t);
        }
      })();
    }, 650);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [currentTrack?.videoId, currentIndex, queueTrackSignature, shuffle, repeat, peekNextIndex]);

  const triggerAutoRadioAndAdvance = useCallback(async () => {
    const track = currentTrackRef.current;
    if (!track || autoRadioInFlightRef.current) return;

    autoRadioInFlightRef.current = true;
    setIsBuffering(true);
    try {
      const res = await getNextQueue(track.videoId, track.playlistId);
      const existingIds = new Set(queueRef.current.map((t) => t.videoId));
      const fresh = res.tracks.filter((t) => t.videoId && !existingIds.has(t.videoId));
      if (fresh.length > 0) {
        const nextIdx = queueRef.current.length;
        const updatedQueue = [...queueRef.current, ...fresh];
        queueRef.current = updatedQueue;
        currentIndexRef.current = nextIdx;
        setQueue(updatedQueue);
        setCurrentIndex(nextIdx);
        loadAndPlayTrack(fresh[0], true, 0);
      } else {
        setIsPlaying(false);
        setIsBuffering(false);
        shouldPlayRef.current = false;
      }
    } catch {
      setIsPlaying(false);
      setIsBuffering(false);
      shouldPlayRef.current = false;
    } finally {
      autoRadioInFlightRef.current = false;
    }
  }, [loadAndPlayTrack]);

  const next = useCallback(() => {
    const q = queueRef.current;
    if (q.length === 0) return;

    const nextIdx = pickNextIndex();
    if (nextIdx !== null) {
      currentIndexRef.current = nextIdx;
      setCurrentIndex(nextIdx);
      loadAndPlayTrack(q[nextIdx], true, 0);
    } else {
      void triggerAutoRadioAndAdvance();
    }
  }, [loadAndPlayTrack, pickNextIndex, triggerAutoRadioAndAdvance]);

  const prev = useCallback(() => {
    const audio = audioRef.current;
    const q = queueRef.current;
    const idx = currentIndexRef.current;
    if (q.length === 0) return;

    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      lastKnownTimeRef.current = 0;
      setCurrentTime(0);
      return;
    }

    let prevIdx = idx - 1;
    if (prevIdx < 0) {
      prevIdx = repeatRef.current === 'all' ? q.length - 1 : 0;
    }
    currentIndexRef.current = prevIdx;
    setCurrentIndex(prevIdx);
    loadAndPlayTrack(q[prevIdx], true, 0);
  }, [loadAndPlayTrack]);

  const seek = useCallback((sec: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const safeSec = Math.max(0, Number.isFinite(sec) ? sec : 0);
    if (audio.readyState >= 1) {
      const target =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? Math.min(safeSec, audio.duration)
          : safeSec;
      audio.currentTime = target;
      lastKnownTimeRef.current = target;
      setCurrentTime(target);
      updateMediaSessionPosition(audio.duration || duration, target, audio.playbackRate || 1);
    } else {
      pendingSeekRef.current = safeSec;
      lastKnownTimeRef.current = safeSec;
      setCurrentTime(safeSec);
    }
    setLastSeekAt(Date.now());
  }, [duration]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    const track = currentTrackRef.current;
    if (!audio || !track) return;

    // If audio hasn't been loaded for the restored track yet, load and play it
    if (loadedVideoIdRef.current !== track.videoId || !audio.src) {
      loadAndPlayTrack(track, true, lastKnownTimeRef.current);
      return;
    }

    if (audio.paused) {
      shouldPlayRef.current = true;
      setError(null);
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          scheduleReconnect('播放失败');
        });
      }
    } else {
      shouldPlayRef.current = false;
      clearTimers();
      setReconnecting(false);
      audio.pause();
    }
  }, [clearTimers, loadAndPlayTrack, scheduleReconnect]);

  const retryCurrent = useCallback(() => {
    const track = currentTrackRef.current;
    if (!track) return;
    loadAndPlayTrack(track, true, lastKnownTimeRef.current);
  }, [loadAndPlayTrack]);

  const playTrack = useCallback(
    (track: TrackItem, incomingQueue?: TrackItem[], startIndex?: number) => {
      if (incomingQueue && incomingQueue.length > 0) {
        const resolvedIdx =
          typeof startIndex === 'number' &&
          startIndex >= 0 &&
          startIndex < incomingQueue.length
            ? startIndex
            : Math.max(
                0,
                incomingQueue.findIndex((t) => t.videoId === track.videoId)
              );
        queueRef.current = incomingQueue;
        currentIndexRef.current = resolvedIdx;
        setQueue(incomingQueue);
        setCurrentIndex(resolvedIdx);
        loadAndPlayTrack(incomingQueue[resolvedIdx] ?? track, true, 0);
        return;
      }

      // Playing a single track without explicit queue: start immediately & hydrate radio queue in background
      const singleQueue = [track];
      queueRef.current = singleQueue;
      currentIndexRef.current = 0;
      setQueue(singleQueue);
      setCurrentIndex(0);
      loadAndPlayTrack(track, true, 0);

      getNextQueue(track.videoId, track.playlistId)
        .then((res) => {
          // Only append if user is still on this single-track queue
          if (
            currentTrackRef.current?.videoId === track.videoId &&
            queueRef.current.length === 1
          ) {
            const extras = res.tracks.filter(
              (t) => t.videoId && t.videoId !== track.videoId
            );
            if (extras.length > 0) {
              const nextQueue = [track, ...extras];
              queueRef.current = nextQueue;
              setQueue(nextQueue);
            }
          }
        })
        .catch(() => {});
    },
    [loadAndPlayTrack]
  );

  const takeOverPlayback = useCallback(
    (incomingQueue: TrackItem[], index: number, seekSec: number, autoPlay: boolean) => {
      if (!incomingQueue || incomingQueue.length === 0) return;
      const safeIdx = Math.min(
        Math.max(0, Math.floor(index)),
        incomingQueue.length - 1
      );
      const targetTrack = incomingQueue[safeIdx];
      if (!targetTrack) return;

      queueRef.current = incomingQueue;
      currentIndexRef.current = safeIdx;
      setQueue(incomingQueue);
      setCurrentIndex(safeIdx);
      loadAndPlayTrack(targetTrack, autoPlay, Math.max(0, Number.isFinite(seekSec) ? seekSec : 0));
      setLastSeekAt(Date.now());
    },
    [loadAndPlayTrack]
  );

  const startRadio = useCallback(
    async (track: TrackItem): Promise<number> => {
      setRadioLoading(true);
      const alreadyPlayingThis = currentTrackRef.current?.videoId === track.videoId;
      try {
        // Always omit old playlistId so YouTube Music starts a fresh song-seeded Radio Automix
        const res = await getNextQueue(track.videoId);
        const others = res.tracks.filter(
          (t) => t.videoId && t.videoId !== track.videoId
        );
        const seedTrack: TrackItem = { ...track, playlistId: res.playlistId };
        const radioQueue = [seedTrack, ...others];
        queueRef.current = radioQueue;
        currentIndexRef.current = 0;
        setQueue(radioQueue);
        setCurrentIndex(0);

        if (!alreadyPlayingThis) {
          loadAndPlayTrack(seedTrack, true, 0);
        }
        return others.length;
      } catch {
        if (!alreadyPlayingThis) {
          playTrack(track);
        }
        return 0;
      } finally {
        setRadioLoading(false);
      }
    },
    [loadAndPlayTrack, playTrack]
  );

  const toggleShuffle = useCallback(() => {
    setShuffle((prevVal) => !prevVal);
  }, []);

  const cycleRepeat = useCallback(() => {
    setRepeat((prevVal) => (prevVal === 'one' ? 'all' : 'one'));
  }, []);

  // Clean 3-state automotive play mode cycler:
  // List Loop (Repeat) -> Single Loop (Repeat1) -> Shuffle (Shuffle) -> List Loop
  const cyclePlayMode = useCallback((): 'all' | 'one' | 'shuffle' => {
    if (shuffleRef.current) {
      shuffleRef.current = false;
      repeatRef.current = 'all';
      setShuffle(false);
      setRepeat('all');
      return 'all';
    }
    if (repeatRef.current === 'one') {
      shuffleRef.current = true;
      repeatRef.current = 'all';
      setShuffle(true);
      setRepeat('all');
      return 'shuffle';
    }
    shuffleRef.current = false;
    repeatRef.current = 'one';
    setShuffle(false);
    setRepeat('one');
    return 'one';
  }, []);

  const toggleLike = useCallback(async (track: TrackItem): Promise<boolean> => {
    const nextLiked = !track.isLiked;
    const nextStatus = nextLiked ? 'like' : 'indifferent';

    // Optimistic update across queue & ref
    setQueue((prevQueue) => {
      const updated = prevQueue.map((item) =>
        item.videoId === track.videoId ? { ...item, isLiked: nextLiked } : item
      );
      queueRef.current = updated;
      return updated;
    });

    try {
      await setLike(track.videoId, nextStatus);
      return nextLiked;
    } catch (err) {
      // Rollback on failure
      setQueue((prevQueue) => {
        const reverted = prevQueue.map((item) =>
          item.videoId === track.videoId ? { ...item, isLiked: !nextLiked } : item
        );
        queueRef.current = reverted;
        return reverted;
      });
      throw err;
    }
  }, []);

  const removeFromQueue = useCallback(
    (idx: number) => {
      const q = queueRef.current;
      const cur = currentIndexRef.current;
      if (idx < 0 || idx >= q.length) return;

      const updated = q.filter((_, i) => i !== idx);
      if (updated.length === 0) {
        const audio = audioRef.current;
        if (audio) {
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
        }
        clearTimers();
        cancelBgAudioCache();
        revokeActiveBlobUrl();
        shouldPlayRef.current = false;
        loadedVideoIdRef.current = null;
        queueRef.current = [];
        currentIndexRef.current = -1;
        setQueue([]);
        setCurrentIndex(-1);
        setIsPlaying(false);
        setIsBuffering(false);
        setCurrentTime(0);
        setDuration(0);
        setLyrics(null);
        updateMediaSessionMetadata(null);
        return;
      }

      if (idx < cur) {
        const nextIdx = cur - 1;
        queueRef.current = updated;
        currentIndexRef.current = nextIdx;
        setQueue(updated);
        setCurrentIndex(nextIdx);
      } else if (idx === cur) {
        const nextIdx = Math.min(idx, updated.length - 1);
        queueRef.current = updated;
        currentIndexRef.current = nextIdx;
        setQueue(updated);
        setCurrentIndex(nextIdx);
        loadAndPlayTrack(updated[nextIdx], shouldPlayRef.current, 0);
      } else {
        queueRef.current = updated;
        setQueue(updated);
      }
    },
    [cancelBgAudioCache, clearTimers, loadAndPlayTrack, revokeActiveBlobUrl]
  );

  const jumpToQueueIndex = useCallback(
    (idx: number) => {
      const q = queueRef.current;
      if (idx < 0 || idx >= q.length) return;
      currentIndexRef.current = idx;
      setCurrentIndex(idx);
      loadAndPlayTrack(q[idx], true, 0);
    },
    [loadAndPlayTrack]
  );

  const openFullPlayer = useCallback(() => setIsFullPlayerOpen(true), []);
  const closeFullPlayer = useCallback(() => {
    setIsFullPlayerOpen(false);
    setIsQueueOpen(false);
  }, []);
  const openQueue = useCallback(() => setIsQueueOpen(true), []);
  const closeQueue = useCallback(() => setIsQueueOpen(false), []);

  // Wire up the DOM-mounted HTMLAudioElement so Car OS / Android / Linux MPRIS reliably binds Media Session
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const clearStallWatch = () => {
      if (stallTimerRef.current !== null) {
        window.clearTimeout(stallTimerRef.current);
        stallTimerRef.current = null;
      }
    };

    const startStallWatch = () => {
      if (!shouldPlayRef.current) return;
      if (stallTimerRef.current !== null) return;
      stallTimerRef.current = window.setTimeout(() => {
        stallTimerRef.current = null;
        if (shouldPlayRef.current && !audio.paused && audio.readyState < 3) {
          scheduleReconnect('缓冲超时');
        }
      }, STALL_TIMEOUT_MS);
    };

    const syncMediaSessionNow = (playing: boolean) => {
      const track = currentTrackRef.current;
      updateMediaSessionMetadata(track);
      updateMediaSessionPlaybackState(playing);
      const dur =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : track?.durationSec ?? 0;
      if (dur > 0) {
        updateMediaSessionPosition(dur, audio.currentTime || 0, audio.playbackRate || 1);
      }
    };

    const onLoadedMetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
      if (pendingSeekRef.current !== null) {
        const target = pendingSeekRef.current;
        pendingSeekRef.current = null;
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          audio.currentTime = Math.min(target, Math.max(0, audio.duration - 0.5));
        } else {
          audio.currentTime = target;
        }
      }
      syncMediaSessionNow(!audio.paused);
    };

    const onPlay = () => {
      syncMediaSessionNow(!audio.paused);
    };

    const onPlaying = () => {
      clearStallWatch();
      retryCountRef.current = 0;
      setReconnectAttempt(0);
      setReconnecting(false);
      setIsBuffering(false);
      setIsPlaying(true);
      setError(null);
      syncMediaSessionNow(true);

      // Once streaming steadily (not already from local cache), cache the track into local LRU in background
      const track = currentTrackRef.current;
      if (
        track &&
        !activeBlobUrlRef.current &&
        bgCachedVideoRef.current !== track.videoId &&
        bgCacheTimerRef.current === null
      ) {
        const targetTrack = track;
        bgCacheTimerRef.current = window.setTimeout(() => {
          bgCacheTimerRef.current = null;
          if (currentTrackRef.current?.videoId !== targetTrack.videoId) return;
          bgCachedVideoRef.current = targetTrack.videoId;
          const controller = new AbortController();
          bgCacheAbortRef.current = controller;
          void cacheAudioFromStream(
            targetTrack,
            getStreamUrl(targetTrack.videoId, 0),
            controller.signal
          );
        }, 1500);
      }
    };

    const onPause = () => {
      clearStallWatch();
      setIsPlaying(false);
      setIsBuffering(false);
      updateMediaSessionPlaybackState(false);
    };

    const onWaiting = () => {
      if (shouldPlayRef.current) {
        setIsBuffering(true);
        startStallWatch();
      }
    };

    const onStalled = () => {
      if (shouldPlayRef.current) {
        setIsBuffering(true);
        startStallWatch();
      }
    };

    const onCanPlay = () => {
      clearStallWatch();
      setIsBuffering(false);
    };

    const onTimeUpdate = () => {
      const ct = audio.currentTime || 0;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : currentTrackRef.current?.durationSec ?? 0;

      lastKnownTimeRef.current = ct;
      setCurrentTime(ct);
      if (dur > 0) {
        setDuration(dur);
        updateMediaSessionPosition(dur, ct, audio.playbackRate || 1);
      }

      // Next-track stream & lyrics preheat when < 20s remaining or > 75% played
      if (dur > 10 && (dur - ct < 20 || ct / dur > 0.75)) {
        const q = queueRef.current;
        const nextIdx = repeatRef.current === 'one' ? null : peekNextIndex();
        const nextTrack = nextIdx !== null ? q[nextIdx] : null;
        const currentId = currentTrackRef.current?.videoId;
        if (
          nextTrack &&
          nextTrack.videoId !== currentId &&
          preheatedForVideoRef.current !== nextTrack.videoId
        ) {
          preheatedForVideoRef.current = nextTrack.videoId;
          void preloadLyrics(nextTrack);
          preheatStream(nextTrack.videoId)
            .then(() => {
              // Warm next track's audio into local LRU cache so track transition starts in 0ms
              void cacheAudioFromStream(nextTrack, getStreamUrl(nextTrack.videoId, 0));
            })
            .catch(() => {});
        }
      }
    };

    const onEnded = () => {
      clearStallWatch();
      if (repeatRef.current === 'one') {
        audio.currentTime = 0;
        lastKnownTimeRef.current = 0;
        setCurrentTime(0);
        const p = audio.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
        return;
      }

      const nextIdx = pickNextIndex();
      if (nextIdx !== null) {
        const q = queueRef.current;
        currentIndexRef.current = nextIdx;
        setCurrentIndex(nextIdx);
        loadAndPlayTrack(q[nextIdx], true, 0);
      } else {
        // Endless driving auto-radio
        void triggerAutoRadioAndAdvance();
      }
    };

    const onError = () => {
      clearStallWatch();
      const track = currentTrackRef.current;
      if (!audio.src || !track) return;

      // If a cached local blob failed to decode, evict it and fall back seamlessly to network stream
      if (activeBlobUrlRef.current) {
        revokeActiveBlobUrl();
        void deleteCachedAudioBlob(track.videoId);
        pendingSeekRef.current = lastKnownTimeRef.current > 1 ? lastKnownTimeRef.current : null;
        audio.src = getStreamUrl(track.videoId, 0);
        audio.load();
        if (shouldPlayRef.current) {
          const p = audio.play();
          if (p && typeof p.catch === 'function') {
            p.catch((err) => {
              if (err && err.name === 'AbortError') return;
              scheduleReconnect('音频流错误');
            });
          }
        }
        return;
      }

      if (shouldPlayRef.current) {
        scheduleReconnect('音频流错误');
      } else {
        setIsBuffering(false);
        setIsPlaying(false);
      }
    };

    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('stalled', onStalled);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      clearTimers();
      cancelBgAudioCache();
      revokeActiveBlobUrl();
      audio.pause();
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('stalled', onStalled);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
  }, [
    cancelBgAudioCache,
    clearTimers,
    loadAndPlayTrack,
    peekNextIndex,
    pickNextIndex,
    revokeActiveBlobUrl,
    scheduleReconnect,
    triggerAutoRadioAndAdvance,
  ]);

  // Bind car steering wheel / hardware media buttons
  useEffect(() => {
    return bindMediaSessionHandlers({
      onPlay: () => {
        const audio = audioRef.current;
        if (audio && audio.paused) togglePlay();
      },
      onPause: () => {
        const audio = audioRef.current;
        if (audio && !audio.paused) togglePlay();
      },
      onStop: () => {
        const audio = audioRef.current;
        if (audio && !audio.paused) togglePlay();
      },
      onPrev: () => prev(),
      onNext: () => next(),
      onSeekTo: (timeSec) => seek(timeSec),
      onSeekBackward: (offsetSec) => {
        const audio = audioRef.current;
        const base = audio ? audio.currentTime : lastKnownTimeRef.current;
        seek(Math.max(0, base - offsetSec));
      },
      onSeekForward: (offsetSec) => {
        const audio = audioRef.current;
        const base = audio ? audio.currentTime : lastKnownTimeRef.current;
        seek(base + offsetSec);
      },
    });
  }, [next, prev, seek, togglePlay]);

  const value = useMemo<PlayerContextValue>(
    () => ({
      queue,
      currentIndex,
      currentTrack,
      isPlaying,
      isBuffering,
      error,
      reconnecting,
      reconnectAttempt,
      currentTime,
      duration,
      shuffle,
      repeat,
      isFullPlayerOpen,
      isQueueOpen,
      lyrics,
      lyricsLoading,
      radioLoading,
      lastSeekAt,
      playTrack,
      takeOverPlayback,
      startRadio,
      togglePlay,
      retryCurrent,
      next,
      prev,
      seek,
      toggleShuffle,
      cycleRepeat,
      cyclePlayMode,
      toggleLike,
      removeFromQueue,
      jumpToQueueIndex,
      refreshLyricsSilently,
      openFullPlayer,
      closeFullPlayer,
      openQueue,
      closeQueue,
    }),
    [
      queue,
      currentIndex,
      currentTrack,
      isPlaying,
      isBuffering,
      error,
      reconnecting,
      reconnectAttempt,
      currentTime,
      duration,
      shuffle,
      repeat,
      isFullPlayerOpen,
      isQueueOpen,
      lyrics,
      lyricsLoading,
      radioLoading,
      lastSeekAt,
      playTrack,
      takeOverPlayback,
      startRadio,
      togglePlay,
      retryCurrent,
      next,
      prev,
      seek,
      toggleShuffle,
      cycleRepeat,
      cyclePlayMode,
      toggleLike,
      removeFromQueue,
      jumpToQueueIndex,
      refreshLyricsSilently,
      openFullPlayer,
      closeFullPlayer,
      openQueue,
      closeQueue,
    ]
  );

  return (
    <PlayerContext.Provider value={value}>
      <audio ref={audioRef} preload="auto" playsInline className="hidden" />
      {children}
    </PlayerContext.Provider>
  );
}

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) {
    throw new Error('usePlayer must be used within PlayerProvider');
  }
  return ctx;
}
