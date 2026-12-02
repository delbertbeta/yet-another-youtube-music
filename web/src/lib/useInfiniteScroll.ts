import { useEffect, useRef } from 'react';

interface UseInfiniteScrollOptions {
  enabled: boolean;
  loading: boolean;
  onLoadMore: () => void | Promise<void>;
  rootMargin?: string;
  /** Change this value after each page/chunk renders so the observer cleanly re-arms */
  resetKey?: string | number;
}

/**
 * Triggers `onLoadMore` automatically when the sentinel element approaches the viewport.
 * Safe against duplicate triggers and re-checks when a previous load finishes.
 */
export function useInfiniteScroll({
  enabled,
  loading,
  onLoadMore,
  rootMargin = '280px 0px',
  resetKey,
}: UseInfiniteScrollOptions) {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !enabled || loading) return;

    let triggered = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (triggered) return;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            triggered = true;
            void onLoadMoreRef.current();
            break;
          }
        }
      },
      { root: null, rootMargin, threshold: 0.01 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, loading, rootMargin, resetKey]);

  return sentinelRef;
}
