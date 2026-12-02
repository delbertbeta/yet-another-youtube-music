import type { ArtistRef, LyricSource } from '../../../shared/types';

export function formatTime(seconds: number | undefined | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const sStr = s < 10 ? `0${s}` : String(s);
  if (h > 0) {
    const mStr = m < 10 ? `0${m}` : String(m);
    return `${h}:${mStr}:${sStr}`;
  }
  return `${m}:${sStr}`;
}

export function formatArtists(artists: ArtistRef[] | undefined): string {
  if (!artists || artists.length === 0) {
    return '未知歌手';
  }
  return artists.map((a) => a.name).filter(Boolean).join(' / ') || '未知歌手';
}

export function formatUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0 分钟';
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  parts.push(`${mins} 分钟`);
  return parts.join(' ');
}

export function formatDateTime(iso: string | undefined): string {
  if (!iso) return '未知';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function lyricSourceLabel(source: LyricSource): string {
  switch (source) {
    case 'netease':
      return '网易云';
    case 'kugou':
      return '酷狗';
    case 'lrclib':
      return 'LRCLIB';
    case 'ytm':
      return 'YM 原生';
    default:
      return '无';
  }
}
