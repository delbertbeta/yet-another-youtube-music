import { useCallback, useLayoutEffect, useRef } from 'react';

interface RectSnapshot {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface MorphSnapshot {
  cover: RectSnapshot | null;
  meta: RectSnapshot | null;
  lyrics: RectSnapshot | null;
}

const MORPH_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const MORPH_DURATION = 420;

function readRect(el: HTMLElement | null): RectSnapshot | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function getEffectiveZoom(el: HTMLElement, rect: RectSnapshot): number {
  if (el.offsetWidth > 0) {
    const ratio = rect.width / el.offsetWidth;
    if (Number.isFinite(ratio) && ratio > 0.2 && ratio < 8) {
      return ratio;
    }
  }
  return 1;
}

/**
 * Shared-element FLIP morph between the Split-Mode big left cover + title
 * and the Fullscreen-Lyrics top-left mini vinyl disc + title.
 *
 * Works accurately at any CSS `zoom` level (50%–400%) and supports mid-flight
 * reversal on rapid toggles.
 */
export function usePlayerLayoutMorph(showLyrics: boolean) {
  const headerCoverRef = useRef<HTMLDivElement | null>(null);
  const headerMetaRef = useRef<HTMLDivElement | null>(null);
  const bigCoverRef = useRef<HTMLDivElement | null>(null);
  const bigMetaRef = useRef<HTMLDivElement | null>(null);
  const lyricsWrapRef = useRef<HTMLDivElement | null>(null);

  const pendingSnapshotRef = useRef<MorphSnapshot | null>(null);
  const activeAnimsRef = useRef<Animation[]>([]);

  const cancelRunning = useCallback(() => {
    for (const anim of activeAnimsRef.current) {
      try {
        anim.cancel();
      } catch {
        // Ignore already-finished animations
      }
    }
    activeAnimsRef.current = [];
  }, []);

  /**
   * Call immediately BEFORE flipping `showLyrics` state to capture the
   * current on-screen bounding boxes of the visible cover, metadata, and lyrics.
   */
  const captureBeforeToggle = useCallback(() => {
    const fromCoverEl = showLyrics ? headerCoverRef.current : bigCoverRef.current;
    const fromMetaEl = showLyrics ? headerMetaRef.current : bigMetaRef.current;
    pendingSnapshotRef.current = {
      cover: readRect(fromCoverEl),
      meta: readRect(fromMetaEl),
      lyrics: readRect(lyricsWrapRef.current),
    };
    cancelRunning();
  }, [showLyrics, cancelRunning]);

  useLayoutEffect(() => {
    const snap = pendingSnapshotRef.current;
    if (!snap) return;
    pendingSnapshotRef.current = null;

    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }

    const anims: Animation[] = [];

    // 1. Shared-element Cover Morph: Big rounded square <-> Header mini circle
    const targetCoverEl = showLyrics ? headerCoverRef.current : bigCoverRef.current;
    if (snap.cover && targetCoverEl && typeof targetCoverEl.animate === 'function') {
      const targetRect = readRect(targetCoverEl);
      if (targetRect) {
        const zoom = getEffectiveZoom(targetCoverEl, targetRect);
        const dx = (snap.cover.left - targetRect.left) / zoom;
        const dy = (snap.cover.top - targetRect.top) / zoom;
        const sx = snap.cover.width / targetRect.width;
        const sy = snap.cover.height / targetRect.height;

        // Morph corner radius cleanly in sync with scale:
        // - Big cover (~260px) has 22px radius (~8.5%), Header disc has 50% (circle)
        const fromRadius = showLyrics ? '9%' : '50%';
        const toRadius = showLyrics ? '50%' : '22px';

        const anim = targetCoverEl.animate(
          [
            {
              transformOrigin: 'top left',
              transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`,
              borderRadius: fromRadius,
            },
            {
              transformOrigin: 'top left',
              transform: 'translate3d(0, 0, 0) scale(1, 1)',
              borderRadius: toRadius,
            },
          ],
          {
            duration: MORPH_DURATION,
            easing: MORPH_EASING,
          },
        );
        anims.push(anim);
      }
    }

    // 2. Shared-element Title + Artist Glide
    const targetMetaEl = showLyrics ? headerMetaRef.current : bigMetaRef.current;
    if (snap.meta && targetMetaEl && typeof targetMetaEl.animate === 'function') {
      const targetRect = readRect(targetMetaEl);
      if (targetRect) {
        const zoom = getEffectiveZoom(targetMetaEl, targetRect);
        const fromCenterX = snap.meta.left + snap.meta.width / 2;
        const targetCenterX = targetRect.left + targetRect.width / 2;
        const dx = (fromCenterX - targetCenterX) / zoom;
        const dy = (snap.meta.top - targetRect.top) / zoom;
        const startScale = showLyrics ? 1.06 : 0.94;

        const anim = targetMetaEl.animate(
          [
            {
              transformOrigin: 'center top',
              transform: `translate3d(${dx}px, ${dy}px, 0) scale(${startScale})`,
              opacity: 0.35,
            },
            {
              transformOrigin: 'center top',
              transform: 'translate3d(0, 0, 0) scale(1)',
              opacity: 1,
            },
          ],
          {
            duration: MORPH_DURATION,
            easing: MORPH_EASING,
          },
        );
        anims.push(anim);
      }
    }

    // 3. Gentle Lyrics Column Horizontal Glide
    const lyricsEl = lyricsWrapRef.current;
    if (snap.lyrics && lyricsEl && typeof lyricsEl.animate === 'function') {
      const targetRect = readRect(lyricsEl);
      if (targetRect) {
        const zoom = getEffectiveZoom(lyricsEl, targetRect);
        const fromCenterX = snap.lyrics.left + snap.lyrics.width / 2;
        const targetCenterX = targetRect.left + targetRect.width / 2;
        const dx = ((fromCenterX - targetCenterX) / zoom) * 0.45;

        const anim = lyricsEl.animate(
          [
            {
              transform: `translate3d(${dx}px, 0, 0)`,
              opacity: 0.68,
            },
            {
              transform: 'translate3d(0, 0, 0)',
              opacity: 1,
            },
          ],
          {
            duration: 380,
            easing: MORPH_EASING,
          },
        );
        anims.push(anim);
      }
    }

    activeAnimsRef.current = anims;
    return () => {
      // Let animations finish naturally unless a new toggle interrupts them
    };
  }, [showLyrics]);

  return {
    headerCoverRef,
    headerMetaRef,
    bigCoverRef,
    bigMetaRef,
    lyricsWrapRef,
    captureBeforeToggle,
  };
}
