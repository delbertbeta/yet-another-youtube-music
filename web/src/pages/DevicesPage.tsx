import React, { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  Check,
  Edit3,
  ListMusic,
  MonitorSmartphone,
  Music2,
  Radio,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { SyncDeviceState } from '../../../shared/types';
import { formatArtists, formatTime } from '../lib/format';
import { useSync } from '../store/sync';

function formatRelativeAgo(timestampMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export function DevicesPage() {
  const {
    deviceName,
    setDeviceName,
    otherDevices,
    connected,
    getInterpolatedTime,
    openFollowMode,
    refreshDevices,
    removeDevice,
    takeOverDevice,
  } = useSync();

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(deviceName);
  const [refreshing, setRefreshing] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    setNameDraft(deviceName);
  }, [deviceName]);

  // Smoothly animate live progress bars while any remote device is playing
  const anyPlaying = otherDevices.some((d) => d.online && d.isPlaying);
  useEffect(() => {
    const interval = anyPlaying ? 500 : 15_000;
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
    }, interval);
    return () => window.clearInterval(timer);
  }, [anyPlaying]);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshDevices();
    } catch {
      // Ignore refresh failure
    } finally {
      setRefreshing(false);
    }
  };

  const handleSaveName = (e: React.FormEvent) => {
    e.preventDefault();
    setDeviceName(nameDraft);
    setEditingName(false);
  };

  const renderStatusPill = (device: SyncDeviceState) => {
    if (device.online && device.isPlaying) {
      return (
        <span
          className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold shrink-0"
          style={{
            backgroundColor: 'var(--accent-success-bg)',
            color: 'var(--accent-success-text)',
          }}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
          正在播放
        </span>
      );
    }
    if (device.online) {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-muted)]" />
          已暂停
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--bg-surface-elevated)] text-[var(--text-muted)] shrink-0">
        离线 · {formatRelativeAgo(device.updatedAt, nowTick)}
      </span>
    );
  };

  return (
    <div className="space-y-4 md:space-y-6 pb-2 md:pb-8">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 md:gap-3">
        <div className="flex items-center gap-2.5 md:gap-3 min-w-0">
          <h1 className="text-[20px] md:text-[1.375rem] font-bold text-[var(--text-primary)] tracking-tight">
            来自其他设备
          </h1>
          <span
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            style={{ boxShadow: 'var(--card-shadow)' }}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                connected ? 'bg-emerald-500' : 'bg-amber-400'
              }`}
            />
            {connected ? '实时同步已连接' : '正在重连...'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Inline Editable Local Device Name Pill */}
          {editingName ? (
            <form
              onSubmit={handleSaveName}
              className="flex items-center gap-1.5 h-10 px-2.5 rounded-xl bg-[var(--bg-surface)]"
              style={{ boxShadow: 'var(--card-shadow)' }}
            >
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                maxLength={40}
                autoFocus
                placeholder="输入本机名称..."
                className="w-36 sm:w-44 h-7 px-2 rounded-lg bg-[var(--bg-input)] text-xs font-medium text-[var(--text-primary)] focus:outline-none"
              />
              <button
                type="submit"
                aria-label="保存名称"
                className="w-7 h-7 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="取消"
                onClick={() => {
                  setNameDraft(deviceName);
                  setEditingName(false);
                }}
                className="w-7 h-7 rounded-lg bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setEditingName(true)}
              className="h-10 px-3.5 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] text-xs sm:text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-2 transition-colors cursor-pointer"
              style={{ boxShadow: 'var(--card-shadow)' }}
            >
              <span className="truncate max-w-[12rem]">
                本机：<strong className="text-[var(--text-primary)] font-semibold">{deviceName}</strong>
              </span>
              <span className="inline-flex items-center gap-1 text-xs text-[var(--accent-brand)] font-semibold shrink-0">
                <Edit3 className="w-3.5 h-3.5" />
                改名
              </span>
            </button>
          )}

          {/* Refresh Button */}
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="h-10 px-3.5 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] active:scale-[0.97] text-xs sm:text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
            style={{ boxShadow: 'var(--card-shadow)' }}
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
        </div>
      </div>

      {/* Device List or Clean Empty State */}
      {otherDevices.length === 0 ? (
        <div
          className="rounded-3xl bg-[var(--bg-surface)] px-6 py-14 sm:py-16 flex flex-col items-center justify-center text-center gap-4"
          style={{ boxShadow: 'var(--card-shadow)' }}
        >
          <div className="w-16 h-16 rounded-2xl bg-[var(--bg-surface-elevated)] flex items-center justify-center text-[var(--text-secondary)]">
            <MonitorSmartphone className="w-8 h-8" />
          </div>
          <div className="space-y-1.5 max-w-md">
            <h2 className="text-lg font-bold text-[var(--text-primary)]">
              暂未发现其他播放设备
            </h2>
            <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
              在手机、电脑或另一块车机屏幕上登录同一账号播放音乐，即可在这里实时同步进度、歌词与歌单并远程控制
            </p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {otherDevices.map((device) => {
            const track = device.currentTrack;
            const liveTime = getInterpolatedTime(device, nowTick);
            const maxDur =
              device.duration > 0 ? device.duration : track?.durationSec ?? 0;
            const pct =
              maxDur > 0
                ? Math.min(100, Math.max(0, (liveTime / maxDur) * 100))
                : 0;
            const queueCount = device.queue?.length ?? 0;

            return (
              <div
                key={device.deviceId}
                className="rounded-3xl bg-[var(--bg-surface)] p-5 flex flex-col gap-4 transition-all"
                style={{ boxShadow: 'var(--card-shadow)' }}
              >
                {/* Header: Device Name + Platform + Status + Delete */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)] truncate">
                      {device.deviceName}
                    </h2>
                    <span className="px-2 py-0.5 rounded-md bg-[var(--bg-surface-elevated)] text-[11px] font-medium text-[var(--text-muted)] shrink-0">
                      {device.platform}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {renderStatusPill(device)}
                    {!device.online && (
                      <button
                        type="button"
                        onClick={() => void removeDevice(device.deviceId)}
                        title="移除离线设备记录"
                        aria-label={`移除 ${device.deviceName}`}
                        className="w-8 h-8 rounded-xl text-[var(--text-muted)] hover:text-[var(--accent-danger-text)] hover:bg-[var(--accent-danger-bg)] flex items-center justify-center transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Track Preview + Live Progress */}
                <div className="flex items-center gap-4 min-w-0">
                  <div className="w-[4.5rem] h-[4.5rem] rounded-xl overflow-hidden bg-[var(--bg-surface-elevated)] shrink-0 flex items-center justify-center relative">
                    {track?.thumbnail ? (
                      <img
                        src={track.thumbnail}
                        alt={track.title}
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Music2 className="w-7 h-7 text-[var(--text-muted)]" />
                    )}
                    {device.online && device.isPlaying && (
                      <div className="absolute bottom-1.5 right-1.5 px-1.5 py-1 rounded-md bg-black/55 backdrop-blur-sm flex items-end gap-[2px] h-5">
                        <span className="w-[2px] h-3 bg-white rounded-full eq-bar" />
                        <span className="w-[2px] h-3 bg-white rounded-full eq-bar eq-bar-2" />
                        <span className="w-[2px] h-3 bg-white rounded-full eq-bar eq-bar-3" />
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="min-w-0">
                      <p className="text-base font-semibold text-[var(--text-primary)] truncate leading-snug">
                        {track ? track.title : '暂无播放中的歌曲'}
                      </p>
                      <p className="text-xs sm:text-sm text-[var(--text-secondary)] truncate mt-0.5">
                        {track
                          ? formatArtists(track.artists)
                          : '等待该设备开始播放'}
                      </p>
                    </div>

                    {/* Progress Bar + Time + Queue Count */}
                    <div className="space-y-1">
                      <div className="w-full h-1.5 rounded-full bg-[var(--bg-surface-elevated)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
                        <span>
                          {formatTime(liveTime)} / {formatTime(maxDur)}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <ListMusic className="w-3.5 h-3.5" />
                          队列 {queueCount} 首
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Action Pills */}
                <div className="flex items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => openFollowMode(device.deviceId)}
                    className="flex-1 h-11 px-4 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.98] font-semibold text-sm inline-flex items-center justify-center gap-2 transition-all cursor-pointer"
                  >
                    <Radio className="w-4 h-4" />
                    <span>进入跟随模式</span>
                  </button>

                  <button
                    type="button"
                    disabled={!track && queueCount === 0}
                    onClick={() => takeOverDevice(device, { openFullPlayer: true })}
                    className="flex-1 h-11 px-4 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] active:scale-[0.98] text-[var(--text-primary)] font-semibold text-sm inline-flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-40"
                  >
                    <ArrowDownToLine className="w-4 h-4" />
                    <span>接力到本机</span>
                  </button>

                  {device.online && (
                    <button
                      type="button"
                      onClick={() => void removeDevice(device.deviceId)}
                      title="移除设备记录"
                      aria-label={`移除 ${device.deviceName}`}
                      className="w-11 h-11 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--accent-danger-bg)] text-[var(--text-muted)] hover:text-[var(--accent-danger-text)] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
