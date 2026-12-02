import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { AuthStatusResponse } from '../../shared/types';
import { carLogout, getAuthStatus } from './lib/api';
import { NavigationProvider, useNavigation } from './store/navigation';
import { PlayerProvider } from './store/player';
import { SyncProvider } from './store/sync';
import { ThemeProvider } from './store/theme';
import { CarLogin } from './components/CarLogin';
import { DeviceSettingsModal } from './components/DeviceSettingsModal';
import { FollowPlayer } from './components/FollowPlayer';
import { Layout, type NavTab } from './components/Layout';
import { PlayerFull } from './components/PlayerFull';
import { ArtistPage } from './pages/ArtistPage';
import { DevicesPage } from './pages/DevicesPage';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { HistoryPage } from './pages/HistoryPage';
import { PlaylistPage } from './pages/PlaylistPage';
import { SearchPage } from './pages/SearchPage';
import { AdminPage } from './pages/AdminPage';

const DEVICE_UI_SCALE_STORAGE_KEY = 'ym_car_device_ui_scale_v1';

function getIsAdminPath(): boolean {
  return window.location.pathname.startsWith('/admin');
}

function clampUiScale(scale: number | undefined): number {
  if (typeof scale !== 'number' || !Number.isFinite(scale)) return 1;
  return Math.round(Math.min(4.0, Math.max(0.5, scale)) * 100) / 100;
}

function loadDeviceUiScales(): { uiScale: number; uiScaleFullscreen: number } {
  try {
    const raw = localStorage.getItem(DEVICE_UI_SCALE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        uiScale?: unknown;
        uiScaleFullscreen?: unknown;
      };
      const uiScale =
        typeof parsed.uiScale === 'number' ? clampUiScale(parsed.uiScale) : 1;
      const uiScaleFullscreen =
        typeof parsed.uiScaleFullscreen === 'number'
          ? clampUiScale(parsed.uiScaleFullscreen)
          : uiScale;
      return { uiScale, uiScaleFullscreen };
    }
  } catch {
    // Ignore storage read errors
  }
  return { uiScale: 1, uiScaleFullscreen: 1 };
}

function saveDeviceUiScales(uiScale: number, uiScaleFullscreen: number): void {
  try {
    localStorage.setItem(
      DEVICE_UI_SCALE_STORAGE_KEY,
      JSON.stringify({
        uiScale: clampUiScale(uiScale),
        uiScaleFullscreen: clampUiScale(uiScaleFullscreen),
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

function clampLyricsOffsetMs(offsetMs: number | undefined): number {
  if (typeof offsetMs !== 'number' || !Number.isFinite(offsetMs)) return 0;
  return Math.min(500, Math.max(-500, Math.round(offsetMs)));
}

function isDocumentFullscreen(): boolean {
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

function CarShellInner({
  authStatus,
  accountRevision,
  lyricsOffsetMs,
  furiganaEnabled,
  uiScale,
  uiScaleFullscreen,
  isFullscreen,
  onUiScaleChange,
  onUiScaleFullscreenChange,
  onGoogleAuthChanged,
  onLogout,
  onOpenAdmin,
}: {
  authStatus: AuthStatusResponse;
  accountRevision: number;
  lyricsOffsetMs: number;
  furiganaEnabled: boolean;
  uiScale: number;
  uiScaleFullscreen: number;
  isFullscreen: boolean;
  onUiScaleChange: (scale: number) => void;
  onUiScaleFullscreenChange: (scale: number) => void;
  onGoogleAuthChanged: () => Promise<void>;
  onLogout: () => void;
  onOpenAdmin: () => void;
}) {
  const {
    activeTab,
    currentDetail,
    searchTrigger,
    selectTab,
    openCollection,
    openHistory,
    goBack,
  } = useNavigation();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const layoutTab: NavTab = currentDetail ? 'detail' : activeTab;

  return (
    <>
      <Layout
        activeTab={layoutTab}
        onSelectTab={selectTab}
        googleConfigured={authStatus.googleConfigured}
        onOpenAdmin={onOpenAdmin}
      >
        {/* Top-of-stack detail page (Album / Playlist / Artist / History) */}
        {currentDetail?.kind === 'collection' && (
          <PlaylistPage
            key={`${accountRevision}-${currentDetail.type}-${currentDetail.id}`}
            id={currentDetail.id}
            type={currentDetail.type}
            fallbackTitle={currentDetail.title}
            onBack={goBack}
          />
        )}
        {currentDetail?.kind === 'artist' && (
          <ArtistPage
            key={`${accountRevision}-artist-${currentDetail.id}`}
            id={currentDetail.id}
            fallbackName={currentDetail.name}
            onBack={goBack}
            onOpenCollection={openCollection}
          />
        )}
        {currentDetail?.kind === 'history' && (
          <HistoryPage key={`${accountRevision}-history`} onBack={goBack} />
        )}

        {/* Keep main tab views mounted (hidden while a detail page is active) so Search query/results & scroll state persist across Back navigation */}
        <div className={currentDetail ? 'hidden' : ''}>
          {activeTab === 'home' && (
            <HomePage
              key={`${accountRevision}-home`}
              onOpenCollection={openCollection}
            />
          )}
          {activeTab === 'mine' && (
            <LibraryPage
              key={`${accountRevision}-mine`}
              onOpenCollection={openCollection}
              onOpenHistory={openHistory}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}
          {activeTab === 'devices' && <DevicesPage />}
        </div>
        <div className={currentDetail || activeTab !== 'search' ? 'hidden' : ''}>
          <SearchPage
            key={`${accountRevision}-search`}
            onOpenCollection={openCollection}
            externalSearch={searchTrigger}
          />
        </div>
      </Layout>
      <DeviceSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        uiScale={uiScale}
        uiScaleFullscreen={uiScaleFullscreen}
        isFullscreen={isFullscreen}
        onUiScaleChange={onUiScaleChange}
        onUiScaleFullscreenChange={onUiScaleFullscreenChange}
        googleAccount={authStatus.googleAccount}
        googleAuthSource={authStatus.googleAuthSource}
        serverGoogleConfigured={authStatus.serverGoogleConfigured}
        serverGoogleAccount={authStatus.serverGoogleAccount}
        onGoogleAuthChanged={onGoogleAuthChanged}
        onLogout={onLogout}
      />
      <PlayerFull lyricsOffsetMs={lyricsOffsetMs} furiganaEnabled={furiganaEnabled} />
      <FollowPlayer lyricsOffsetMs={lyricsOffsetMs} furiganaEnabled={furiganaEnabled} />
    </>
  );
}

function CarShell({
  authStatus,
  accountRevision,
  lyricsOffsetMs,
  furiganaEnabled,
  uiScale,
  uiScaleFullscreen,
  isFullscreen,
  onGoogleAuthChanged,
  onLogout,
  onOpenAdmin,
  onUiScaleChange,
  onUiScaleFullscreenChange,
  onLyricsOffsetChange,
  onFuriganaEnabledChange,
}: {
  authStatus: AuthStatusResponse;
  accountRevision: number;
  lyricsOffsetMs: number;
  furiganaEnabled: boolean;
  uiScale: number;
  uiScaleFullscreen: number;
  isFullscreen: boolean;
  onGoogleAuthChanged: () => Promise<void>;
  onLogout: () => void;
  onOpenAdmin: () => void;
  onUiScaleChange: (scale: number) => void;
  onUiScaleFullscreenChange: (scale: number) => void;
  onLyricsOffsetChange: (offsetMs: number) => void;
  onFuriganaEnabledChange: (enabled: boolean) => void;
}) {
  return (
    <PlayerProvider>
      <SyncProvider
        onLyricsOffsetChange={onLyricsOffsetChange}
        onFuriganaEnabledChange={onFuriganaEnabledChange}
      >
        <NavigationProvider>
          <CarShellInner
            authStatus={authStatus}
            accountRevision={accountRevision}
            lyricsOffsetMs={lyricsOffsetMs}
            furiganaEnabled={furiganaEnabled}
            uiScale={uiScale}
            uiScaleFullscreen={uiScaleFullscreen}
            isFullscreen={isFullscreen}
            onUiScaleChange={onUiScaleChange}
            onUiScaleFullscreenChange={onUiScaleFullscreenChange}
            onGoogleAuthChanged={onGoogleAuthChanged}
            onLogout={onLogout}
            onOpenAdmin={onOpenAdmin}
          />
        </NavigationProvider>
      </SyncProvider>
    </PlayerProvider>
  );
}

function AppContent() {
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(getIsAdminPath);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [deviceScales, setDeviceScales] = useState<{
    uiScale: number;
    uiScaleFullscreen: number;
  }>(loadDeviceUiScales);
  const { uiScale, uiScaleFullscreen } = deviceScales;
  const [lyricsOffsetMs, setLyricsOffsetMs] = useState<number>(0);
  const [furiganaEnabled, setFuriganaEnabled] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(isDocumentFullscreen);
  const [accountRevision, setAccountRevision] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const handleUiScaleChange = useCallback((nextScale: number) => {
    const clamped = clampUiScale(nextScale);
    setDeviceScales((prev) => {
      saveDeviceUiScales(clamped, prev.uiScaleFullscreen);
      return { ...prev, uiScale: clamped };
    });
  }, []);

  const handleUiScaleFullscreenChange = useCallback((nextScale: number) => {
    const clamped = clampUiScale(nextScale);
    setDeviceScales((prev) => {
      saveDeviceUiScales(prev.uiScale, clamped);
      return { ...prev, uiScaleFullscreen: clamped };
    });
  }, []);

  const handleLyricsOffsetChange = useCallback((nextOffsetMs: number) => {
    setLyricsOffsetMs(clampLyricsOffsetMs(nextOffsetMs));
  }, []);

  const handleFuriganaEnabledChange = useCallback((nextEnabled: boolean) => {
    setFuriganaEnabled(Boolean(nextEnabled));
  }, []);

  const fetchAuth = useCallback(async () => {
    setLoadError(null);
    try {
      const status = await getAuthStatus();
      setAuthStatus(status);
      setLyricsOffsetMs(clampLyricsOffsetMs(status.lyricsOffsetMs));
      setFuriganaEnabled(Boolean(status.furiganaEnabled));
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : '无法连接到服务器，请检查网络'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAuth();
  }, [fetchAuth]);

  useEffect(() => {
    const syncFs = () => setIsFullscreen(isDocumentFullscreen());
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
    };
  }, []);

  // Apply true DPI scaling via CSS zoom on Car UI (separate scale for windowed vs fullscreen);
  // keep /admin comfortably at 100%.
  useEffect(() => {
    const targetScale = isFullscreen ? uiScaleFullscreen : uiScale;
    const clamped = clampUiScale(targetScale);
    const scaleValue = isAdminRoute ? 1 : clamped;
    const rootStyle = document.documentElement.style as CSSStyleDeclaration & {
      zoom?: string;
    };
    rootStyle.fontSize = '16px';
    rootStyle.zoom = String(scaleValue);
    rootStyle.setProperty('--ui-scale', String(scaleValue));
  }, [isAdminRoute, isFullscreen, uiScale, uiScaleFullscreen]);

  useEffect(() => {
    const onPopState = () => setIsAdminRoute(getIsAdminPath());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (path: string) => {
    if (window.location.pathname !== path) {
      window.history.pushState(null, '', path);
    }
    setIsAdminRoute(path.startsWith('/admin'));
  };

  const handleGoogleAuthChanged = useCallback(async () => {
    await fetchAuth();
    setAccountRevision((rev) => rev + 1);
  }, [fetchAuth]);

  const handleCarLogout = async () => {
    await carLogout().catch(() => {});
    await fetchAuth();
  };

  if (loading) {
    return (
      <div className="min-h-full cockpit-canvas flex flex-col items-center justify-center gap-3.5 text-[var(--text-secondary)]">
        <Loader2 className="w-8 h-8 animate-spin text-[var(--accent-brand)]" />
        <p className="text-[15px] font-medium tracking-wide">正在连接座舱音乐服务...</p>
      </div>
    );
  }

  if (loadError || !authStatus) {
    return (
      <div className="min-h-full cockpit-canvas flex flex-col items-center justify-center gap-5 p-6 text-center">
        <div
          className="rounded-3xl bg-[var(--bg-surface)] px-8 py-9 max-w-md w-full space-y-5"
          style={{ boxShadow: 'var(--float-shadow)' }}
        >
          <p className="text-lg text-[var(--accent-danger-text)] font-semibold">
            {loadError || '服务状态加载失败'}
          </p>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void fetchAuth();
            }}
            className="w-full h-12 px-6 rounded-xl bg-[var(--accent-primary)] text-[var(--accent-primary-fg)] hover:opacity-90 active:scale-[0.98] font-semibold flex items-center justify-center gap-2 transition-all cursor-pointer"
          >
            <RefreshCw className="w-4.5 h-4.5" />
            重新连接
          </button>
        </div>
      </div>
    );
  }

  if (isAdminRoute) {
    return (
      <AdminPage
        authStatus={authStatus}
        onRefreshAuth={fetchAuth}
        onGoCar={() => navigate('/')}
      />
    );
  }

  if (authStatus.needsAdminSetup || !authStatus.carAuthenticated) {
    return (
      <CarLogin
        needsAdminSetup={authStatus.needsAdminSetup}
        carPinMode={authStatus.carPinMode}
        onSuccess={() => void fetchAuth()}
        onOpenAdmin={() => navigate('/admin')}
      />
    );
  }

  return (
    <CarShell
      authStatus={authStatus}
      accountRevision={accountRevision}
      lyricsOffsetMs={lyricsOffsetMs}
      furiganaEnabled={furiganaEnabled}
      uiScale={uiScale}
      uiScaleFullscreen={uiScaleFullscreen}
      isFullscreen={isFullscreen}
      onGoogleAuthChanged={handleGoogleAuthChanged}
      onLogout={() => void handleCarLogout()}
      onOpenAdmin={() => navigate('/admin')}
      onUiScaleChange={handleUiScaleChange}
      onUiScaleFullscreenChange={handleUiScaleFullscreenChange}
      onLyricsOffsetChange={handleLyricsOffsetChange}
      onFuriganaEnabledChange={handleFuriganaEnabledChange}
    />
  );
}

export function App() {
  return (
    <ThemeProvider>
      <AppContent />
    </ThemeProvider>
  );
}

export default App;
