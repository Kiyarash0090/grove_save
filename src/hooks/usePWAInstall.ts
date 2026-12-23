import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return isOnline;
}

export const CLIENT_BUILD_ID =
  typeof __APP_BUILD_ID__ !== 'undefined' ? __APP_BUILD_ID__ : 'dev';
export const CLIENT_BUILD_TIME =
  typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : '';

const STATIC_ASSET_CACHE_NAME = 'grove-static-assets';
const STATIC_ASSET_URL_RE = /\.(?:woff2?|ttf|otf|eot|png|jpe?g|webp|svg|ico|gif)(?:\?.*)?$/i;

export interface ServerBuildInfo {
  ok: boolean;
  buildId?: string;
  buildTime?: string;
}

export interface AppVersionSyncState {
  clientBuildId: string;
  clientBuildTime: string;
  serverBuildId: string | null;
  serverBuildTime: string | null;
  hasUpdate: boolean;
  checking: boolean;
  syncState: 'idle' | 'syncing' | 'done' | 'error';
  checkForUpdate: (force?: boolean) => Promise<void>;
  syncNow: () => Promise<void>;
}

async function fetchServerBuildInfo(apiBase = ''): Promise<ServerBuildInfo> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${apiBase}/api/health?t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'X-Requested-With': 'GroveSave' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false };
    }
    const data = (await res.json().catch(() => null)) as {
      buildId?: unknown;
      buildTime?: unknown;
    } | null;
    return {
      ok: true,
      buildId: typeof data?.buildId === 'string' ? data.buildId : undefined,
      buildTime: typeof data?.buildTime === 'string' ? data.buildTime : undefined,
    };
  } catch {
    return { ok: false };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

async function purgeCodeCachesPreservingAssets(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const keys = await caches.keys();
    await Promise.all(
      keys.map(async (key) => {
        if (key === STATIC_ASSET_CACHE_NAME) {
          return;
        }
        try {
          const cache = await caches.open(key);
          const requests = await cache.keys();
          let deletedAll = true;
          await Promise.all(
            requests.map(async (req) => {
              let pathname = '';
              try {
                pathname = new URL(req.url).pathname;
              } catch {
                pathname = req.url;
              }
              if (STATIC_ASSET_URL_RE.test(pathname)) {
                deletedAll = false;
                return;
              }
              await cache.delete(req).catch(() => false);
            })
          );
          if (deletedAll && requests.length === 0) {
            await caches.delete(key).catch(() => false);
          }
        } catch {
          await caches.delete(key).catch(() => false);
        }
      })
    );
  } catch {}
}

export async function syncAppWithServer(apiBase = ''): Promise<ServerBuildInfo> {
  const info = await fetchServerBuildInfo(apiBase);
  if (!info.ok) {
    return { ok: false };
  }

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        regs.map(async (reg) => {
          try {
            await reg.update();
            if (reg.waiting) {
              reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            }
          } catch {}
        })
      );
      await Promise.all(regs.map((reg) => reg.unregister().catch(() => false)));
    } catch {}
  }

  await purgeCodeCachesPreservingAssets();

  return info;
}

export function useAppVersionSync(apiBase = ''): AppVersionSyncState {
  const [serverBuildId, setServerBuildId] = useState<string | null>(null);
  const [serverBuildTime, setServerBuildTime] = useState<string | null>(null);
  const [swWaiting, setSwWaiting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'done' | 'error'>('idle');
  const lastCheckRef = useState(() => ({ time: 0 }))[0];

  const checkForUpdate = async (force = false) => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const now = Date.now();
    if (!force && now - lastCheckRef.time < 90_000) return;
    lastCheckRef.time = now;

    setChecking(true);
    try {
      const info = await fetchServerBuildInfo(apiBase);
      if (info.ok) {
        if (info.buildId) setServerBuildId(info.buildId);
        if (info.buildTime) setServerBuildTime(info.buildTime);
      }

      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) {
            if (reg.waiting) setSwWaiting(true);
            if (force) {
              await reg.update().catch(() => {});
              if (reg.waiting) setSwWaiting(true);
            }
          }
        } catch {}
      }
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    let activeReg: ServiceWorkerRegistration | undefined;

    const watchInstalling = (worker: ServiceWorker | null) => {
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (!cancelled && worker.state === 'installed' && navigator.serviceWorker.controller) {
          setSwWaiting(true);
        }
      });
    };

    const onUpdateFound = () => {
      if (activeReg?.installing) {
        watchInstalling(activeReg.installing);
      }
    };

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (cancelled || !reg) return;
          activeReg = reg;
          if (reg.waiting) setSwWaiting(true);
          if (reg.installing) watchInstalling(reg.installing);
          reg.addEventListener('updatefound', onUpdateFound);
        })
        .catch(() => {});
    }

    const initialTimer = window.setTimeout(() => {
      void checkForUpdate(true);
    }, 2200);

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdate(false);
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      activeReg?.removeEventListener('updatefound', onUpdateFound);
    };
  }, [apiBase]);

  const syncNow = async () => {
    if (syncState === 'syncing' || syncState === 'done') return;
    setSyncState('syncing');
    const result = await syncAppWithServer(apiBase);
    if (!result.ok) {
      setSyncState('error');
      window.setTimeout(() => {
        setSyncState((prev) => (prev === 'error' ? 'idle' : prev));
      }, 2800);
      return;
    }
    if (result.buildId) setServerBuildId(result.buildId);
    if (result.buildTime) setServerBuildTime(result.buildTime);
    setSyncState('done');
    window.setTimeout(() => {
      window.location.reload();
    }, 380);
  };

  const hasUpdate = Boolean(
    swWaiting || (serverBuildId && CLIENT_BUILD_ID !== 'dev' && serverBuildId !== CLIENT_BUILD_ID)
  );

  return {
    clientBuildId: CLIENT_BUILD_ID,
    clientBuildTime: CLIENT_BUILD_TIME,
    serverBuildId,
    serverBuildTime,
    hasUpdate,
    checking,
    syncState,
    checkForUpdate,
    syncNow,
  };
}
