import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import type {
  CollectionItem,
  SearchFilter,
  SearchResponse,
} from '../../../shared/types';
import { getSuggestions, searchMusic } from '../lib/api';
import { usePlayer } from '../store/player';
import type { SearchTrigger } from '../store/navigation';
import { CardShelf } from '../components/CardShelf';
import { TrackRow } from '../components/TrackRow';

interface SearchPageProps {
  onOpenCollection: (collection: CollectionItem) => void;
  externalSearch?: SearchTrigger | null;
}

const FILTER_OPTIONS: Array<{ value: SearchFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'songs', label: '歌曲' },
  { value: 'artists', label: '歌手' },
  { value: 'albums', label: '专辑' },
  { value: 'playlists', label: '歌单' },
];

export function SearchPage({ onOpenCollection, externalSearch }: SearchPageProps) {
  const { currentTrack, isPlaying, playTrack, startRadio, toggleLike } =
    usePlayer();

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SearchFilter>('all');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const searchSeqRef = useRef(0);
  const lastExternalSeqRef = useRef(0);

  const executeSearch = useCallback(
    async (q: string, activeFilter: SearchFilter) => {
      const trimmed = q.trim();
      if (!trimmed) return;
      const seq = ++searchSeqRef.current;
      setShowSuggestions(false);
      setLoading(true);
      setError(null);
      try {
        const res = await searchMusic(trimmed, activeFilter);
        if (searchSeqRef.current === seq) {
          setResult(res);
        }
      } catch (err) {
        if (searchSeqRef.current === seq) {
          setError(err instanceof Error ? err.message : '搜索失败，请稍后重试');
        }
      } finally {
        if (searchSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    []
  );

  // Respond to programmatic searches (e.g. clicking an artist/album without browseId)
  useEffect(() => {
    if (!externalSearch || externalSearch.seq === lastExternalSeqRef.current) return;
    lastExternalSeqRef.current = externalSearch.seq;
    const nextFilter = externalSearch.filter ?? 'all';
    setQuery(externalSearch.query);
    setFilter(nextFilter);
    void executeSearch(externalSearch.query, nextFilter);
  }, [externalSearch, executeSearch]);

  // Debounced live suggestions
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSuggestions([]);
      return;
    }
    const timer = window.setTimeout(() => {
      getSuggestions(trimmed)
        .then((items) => setSuggestions(items.slice(0, 8)))
        .catch(() => setSuggestions([]));
    }, 260);
    return () => window.clearTimeout(timer);
  }, [query]);

  const handleFilterChange = (nextFilter: SearchFilter) => {
    setFilter(nextFilter);
    if (query.trim()) {
      void executeSearch(query, nextFilter);
    }
  };

  return (
    <div className="space-y-4 md:space-y-6 pb-2 md:pb-6">
      {/* Clean Borderless Soft Search Input & Pure Text Filter Pills */}
      <div className="space-y-3 md:space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeSearch(query, filter);
          }}
          className="flex items-center gap-2 md:gap-3"
        >
          <div className="relative flex-1">
            <Search className="w-4.5 h-4.5 text-[var(--text-muted)] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onFocus={() => setShowSuggestions(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setShowSuggestions(true);
              }}
              placeholder="搜索歌曲、歌手、专辑或歌单"
              className="w-full h-12 pl-11 pr-11 rounded-xl bg-[var(--bg-nav-active)] focus:outline-none text-[var(--text-primary)] text-[15px] placeholder:text-[var(--text-muted)] transition-shadow"
              style={{ boxShadow: 'var(--nav-active-shadow)' }}
            />
            {query && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => {
                  setQuery('');
                  setSuggestions([]);
                  setResult(null);
                  setError(null);
                }}
                className="w-9 h-9 text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 transition-colors cursor-pointer"
              >
                <X className="w-4.5 h-4.5" />
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="h-12 px-6 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.97] font-semibold text-[15px] shrink-0 transition-all cursor-pointer disabled:opacity-40"
          >
            搜索
          </button>
        </form>

        {/* Clean Borderless Suggestion Chips */}
        {showSuggestions && suggestions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => {
                  setQuery(s);
                  void executeSearch(s, filter);
                }}
                className="h-9 px-3.5 rounded-xl bg-[var(--bg-search-pill)] hover:bg-[var(--bg-nav-active)] active:scale-[0.97] text-[var(--text-primary)] text-sm font-medium flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                <span className="truncate max-w-[260px]">{s}</span>
              </button>
            ))}
          </div>
        )}

        {/* Pure Text Filter Bar — Crisp Floating Active Pill, ZERO Borders */}
        <div className="flex items-center gap-2">
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => handleFilterChange(opt.value)}
                className={`h-9 px-4 rounded-xl text-[14.5px] transition-all cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-nav-active)] text-[var(--text-primary)] font-semibold'
                    : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                }`}
                style={
                  active ? { boxShadow: 'var(--nav-active-shadow)' } : undefined
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Loading / Error / Results */}
      {loading ? (
        <div className="min-h-[260px] flex flex-col items-center justify-center gap-3 text-[var(--text-secondary)]">
          <Loader2 className="w-8 h-8 animate-spin text-[var(--accent-brand)]" />
          <p className="text-[15px] font-medium">正在搜索「{query}」...</p>
        </div>
      ) : error ? (
        <div
          className="rounded-2xl p-4 text-sm font-medium"
          style={{
            backgroundColor: 'var(--accent-danger-bg)',
            color: 'var(--accent-danger-text)',
          }}
        >
          {error}
        </div>
      ) : result ? (
        <div className="space-y-8">
          {result.tracks.length === 0 && result.collections.length === 0 ? (
            <div className="py-16 text-center text-[var(--text-secondary)] text-base">
              未找到与「{result.query}」相关的内容
            </div>
          ) : (
            <>
              {result.collections.some((c) => c.type === 'artist') && (
                <CardShelf
                  title="歌手"
                  items={result.collections.filter((c) => c.type === 'artist')}
                  onSelect={onOpenCollection}
                />
              )}

              {result.tracks.length > 0 && (
                <section className="space-y-3">
                  <h2 className="text-[18px] font-bold text-[var(--text-primary)] tracking-tight">
                    歌曲
                  </h2>
                  <div className="@container">
                    <div className="grid grid-cols-1 @[760px]:grid-cols-2 gap-x-4 gap-y-1">
                      {result.tracks.map((track, idx) => (
                        <TrackRow
                          key={`${track.videoId}-${idx}`}
                          track={track}
                          compact
                          isCurrent={track.videoId === currentTrack?.videoId}
                          isPlaying={isPlaying}
                          onPlay={(t) => playTrack(t, result.tracks, idx)}
                          onRadio={(t) => void startRadio(t)}
                          onToggleLike={(t) => void toggleLike(t)}
                        />
                      ))}
                    </div>
                  </div>
                </section>
              )}

              {result.collections.some((c) => c.type !== 'artist') && (
                <CardShelf
                  title="歌单与专辑"
                  items={result.collections.filter((c) => c.type !== 'artist')}
                  onSelect={onOpenCollection}
                />
              )}
            </>
          )}
        </div>
      ) : (
        <div className="py-20 text-center space-y-2">
          <Search className="w-10 h-10 text-[var(--text-muted)] opacity-40 mx-auto" />
          <p className="text-base font-medium text-[var(--text-secondary)]">
            输入歌名、歌手或专辑开始搜索
          </p>
        </div>
      )}
    </div>
  );
}
