import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { ArrowDownToLine, Check, Info, Moon, RefreshCw, Settings, Sun, User, WifiOff, X } from 'lucide-react';
import { LottieIcon } from './components/LottieIcon';
import { LOTTIE_DOWNLOAD_PULSE } from './utils/lottieAnimations';
import { AnimeProgressRing } from './components/AnimeVisuals';
import { TRANSLATIONS, type AppLanguage, type AppTheme } from './i18n';
import { getThemeMeta, isDarkTheme, normalizeAppTheme } from './themes';
import { DownloaderView, type ProviderGlow, type SavedItem } from './components/DownloaderView';
import {
  YouTubeView,
  YouTubeIcon,
  YouTubeMusicIcon,
  type YouTubePlatformMode,
  type YouTubeVideoItem,
} from './components/YouTubeView';
import { InfoView, type AnnouncementItem } from './components/InfoView';
import { SettingsView, type AdminPage } from './components/SettingsView';
import { AuthModal, type AuthUser } from './components/AuthModal';
import { SetPasswordModal } from './components/SetPasswordModal';
import { AmbientTwinkleDots } from './components/AmbientTwinkleDots';
import { MusicPlayerProvider, type MusicTrack } from './contexts/MusicPlayerContext';
import { MusicPlayerShell } from './components/MusicPlayerShell';
import { useAppVersionSync, useOnlineStatus } from './hooks/usePWAInstall';
import {
  consumeGoogleOAuthRedirectResult,
  initTelegramMiniAppShell,
} from './utils/googleOAuth';

type TabIndex = 0 | 1 | 2 | 3;

interface NavHistoryState {
  groveNav: true;
  tab: TabIndex;
  adminPage: AdminPage;
  authModal: boolean;
  iosGuide: boolean;
  subOverlay: boolean;
  videoFullscreen?: boolean;
  depth: number;
}

const GUEST_HISTORY_KEY = 'grove_guest_history';
const LEGACY_HISTORY_KEY = 'grove_history';
const SEEN_ANNOUNCEMENT_KEY = 'grove_seen_announcement';

// Guests do not keep a history: signed-out visitors always start with an empty
// list, and any entries left behind by an older build are dropped once.
function clearGuestHistory(): void {
  try {
    localStorage.removeItem(GUEST_HISTORY_KEY);
    localStorage.removeItem(LEGACY_HISTORY_KEY);
  } catch {
    // Storage can be unavailable (private mode); nothing to clean up then.
  }
}

function normalizeDefaultQuality(q: string | undefined): string {
  if (q && ['2160p', '1080p', '720p', '480p', '360p'].includes(q)) {
    return q;
  }
  return '1080p';
}

const TAB_TRANSITION = {
  duration: 0.16,
  ease: [0.16, 1, 0.3, 1] as const,
};

const TAB_VARIANTS = {
  enter: (dir: 1 | -1) => ({ opacity: 0, x: dir * 18, scale: 0.99 }),
  center: { opacity: 1, x: 0, scale: 1 },
  exit: (dir: 1 | -1) => ({ opacity: 0, x: dir * -14, scale: 0.99 }),
};

export default function App() {
  const [activeTab, setActiveTab] = useState<TabIndex>(1);
  const [swipeDir, setSwipeDir] = useState<1 | -1>(1);
  const [theme, setTheme] = useState<AppTheme>(() => {
    return normalizeAppTheme(localStorage.getItem('grove_theme'));
  });
  const [language, setLanguage] = useState<AppLanguage>(() => {
    const saved = localStorage.getItem('grove_lang');
    if (saved === 'fa' || saved === 'ru' || saved === 'zh' || saved === 'en') {
      return saved;
    }
    return 'en';
  });
  const [defaultQuality, setDefaultQuality] = useState<string>(() => {
    return normalizeDefaultQuality(localStorage.getItem('grove_quality') || undefined);
  });
  // Signed-in users get their history from the database on mount; guests never
  // get one, so the list always starts empty.
  const [history, setHistory] = useState<SavedItem[]>([]);

  // Auth token stays in React memory only; persistent reload sessions use HttpOnly cookie + DB
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [headerAvatarFailed, setHeaderAvatarFailed] = useState(false);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalError, setAuthModalError] = useState<string | null>(null);
  const [setPasswordModalOpen, setSetPasswordModalOpen] = useState(false);
  const [adminPage, setAdminPage] = useState<AdminPage>('main');
  const [iosGuideOpen, setIosGuideOpen] = useState(false);
  const [providerGlow, setProviderGlow] = useState<ProviderGlow>('default');
  const [pendingDownloadUrl, setPendingDownloadUrl] = useState<{ url: string; nonce: number } | null>(null);
  const [pendingWatchVideo, setPendingWatchVideo] = useState<{ video: YouTubeVideoItem; nonce: number } | null>(null);
  const [pendingChannelSeed, setPendingChannelSeed] = useState<{
    channelId?: string | null;
    videoId?: string | null;
    channelName: string;
    channelVerified?: boolean;
    nonce: number;
  } | null>(null);
  const [bgDownload, setBgDownload] = useState<{
    active: boolean;
    progress: number;
    stage: 'idle' | 'downloading' | 'processing' | 'ready';
  }>({ active: false, progress: 0, stage: 'idle' });
  const [bgReadySeen, setBgReadySeen] = useState(false);
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
  const [seenAnnouncementKey, setSeenAnnouncementKey] = useState<string | null>(() => {
    try {
      return localStorage.getItem(SEEN_ANNOUNCEMENT_KEY);
    } catch {
      return null;
    }
  });
  const authEpochRef = useRef(0);
  const activeTabRef = useRef<TabIndex>(1);
  activeTabRef.current = activeTab;
  const navDepthRef = useRef<number>(0);
  const pendingReplaceAfterPopRef = useRef<NavHistoryState | null>(null);
  const subOverlayCloseRef = useRef<(() => void) | null>(null);
  const [videoFullscreen, setVideoFullscreen] = useState(false);
  const videoFullscreenRef = useRef(false);
  const inAppVideoFsRef = useRef(false);

  const [youtubePlatformMode, setYoutubePlatformMode] = useState<YouTubePlatformMode>(() => {
    try {
      return localStorage.getItem('grove_yt_mode') === 'music' ? 'music' : 'youtube';
    } catch {
      return 'youtube';
    }
  });
  const [ytDrawerOpen, setYtDrawerOpen] = useState(false);
  const ytNavRef = useRef<HTMLElement | null>(null);
  const dockBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [dockPillGeom, setDockPillGeom] = useState<{ x: number; w: number; ready: boolean }>({
    x: 0,
    w: 56,
    ready: false,
  });
  const ytLongPressTimerRef = useRef<number | null>(null);
  const ytLongPressFiredRef = useRef(false);

  const tabScrollRef = useRef<Record<TabIndex, number>>({ 0: 0, 1: 0, 2: 0, 3: 0 });
  const restoringScrollRef = useRef(false);

  useEffect(() => {
    const onScroll = () => {
      if (restoringScrollRef.current || videoFullscreenRef.current) return;
      tabScrollRef.current[activeTabRef.current] = window.scrollY;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useLayoutEffect(() => {
    restoringScrollRef.current = true;
    const targetY = tabScrollRef.current[activeTab] ?? 0;
    const raf1 = window.requestAnimationFrame(() => {
      window.scrollTo(0, targetY);
      window.requestAnimationFrame(() => {
        restoringScrollRef.current = false;
      });
    });
    return () => window.cancelAnimationFrame(raf1);
  }, [activeTab]);

  useLayoutEffect(() => {
    if (videoFullscreen) return;
    const measure = () => {
      const btn = dockBtnRefs.current[activeTabRef.current];
      if (!btn) return;
      const x = btn.offsetLeft;
      const w = btn.offsetWidth;
      if (w <= 0) return;
      setDockPillGeom((prev) =>
        prev.ready && prev.x === x && prev.w === w ? prev : { x, w, ready: true }
      );
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [activeTab, videoFullscreen, language]);

  useEffect(() => {
    try {
      localStorage.setItem('grove_yt_mode', youtubePlatformMode);
    } catch {
      // Ignore storage errors
    }
  }, [youtubePlatformMode]);

  useEffect(() => {
    if (!ytDrawerOpen) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (ytNavRef.current && !ytNavRef.current.contains(e.target as Node)) {
        setYtDrawerOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setYtDrawerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [ytDrawerOpen]);

  useEffect(() => {
    return () => {
      if (ytLongPressTimerRef.current) window.clearTimeout(ytLongPressTimerRef.current);
    };
  }, []);

  const cancelYtLongPress = useCallback(() => {
    if (ytLongPressTimerRef.current) {
      window.clearTimeout(ytLongPressTimerRef.current);
      ytLongPressTimerRef.current = null;
    }
  }, []);

  const handleSelectYouTubePlatform = useCallback(
    (mode: YouTubePlatformMode) => {
      cancelYtLongPress();
      setYoutubePlatformMode(mode);
      setYtDrawerOpen(false);
      if (activeTabRef.current !== 0) {
        setSwipeDir(-1);
        activeTabRef.current = 0;
        setActiveTab(0);
        setAdminPage('main');
        setIosGuideOpen(false);
        setAuthModalOpen(false);
        subOverlayCloseRef.current = null;
        pendingReplaceAfterPopRef.current = null;
        const nextSnap: NavHistoryState = {
          groveNav: true,
          tab: 0,
          adminPage: 'main',
          authModal: false,
          iosGuide: false,
          subOverlay: false,
          depth: 1,
        };
        if (navDepthRef.current === 0) {
          navDepthRef.current = 1;
          window.history.pushState(nextSnap, '');
        } else if (navDepthRef.current === 1) {
          window.history.replaceState(nextSnap, '');
        } else {
          const steps = navDepthRef.current - 1;
          navDepthRef.current = 1;
          pendingReplaceAfterPopRef.current = nextSnap;
          window.history.go(-steps);
        }
      }
    },
    [cancelYtLongPress]
  );

  useEffect(() => {
    const onFs = (ev: Event) => {
      const detail = (ev as CustomEvent<{ active?: boolean; inApp?: boolean }>).detail;
      const active = Boolean(detail?.active);
      const inApp = Boolean(detail?.active && detail?.inApp);
      videoFullscreenRef.current = active;
      inAppVideoFsRef.current = inApp;
      setVideoFullscreen(active);

      const curState = window.history.state as Partial<NavHistoryState> | null;
      if (inApp) {
        if (!curState?.videoFullscreen) {
          const nextDepth = navDepthRef.current + 1;
          navDepthRef.current = nextDepth;
          window.history.pushState(
            {
              groveNav: true,
              tab: curState?.tab ?? activeTabRef.current,
              adminPage: curState?.adminPage ?? 'main',
              authModal: Boolean(curState?.authModal),
              iosGuide: Boolean(curState?.iosGuide),
              subOverlay: Boolean(curState?.subOverlay),
              videoFullscreen: true,
              depth: nextDepth,
            } satisfies NavHistoryState,
            ''
          );
        }
      } else if (!active && curState?.groveNav && curState.videoFullscreen && navDepthRef.current > 0) {
        navDepthRef.current -= 1;
        window.history.back();
      }
    };
    window.addEventListener('grove:video-fullscreen', onFs);
    return () => window.removeEventListener('grove:video-fullscreen', onFs);
  }, []);

  const isOnline = useOnlineStatus();
  const t = TRANSLATIONS[language];
  const apiBase = '';
  const appVersionSync = useAppVersionSync(apiBase);
  const [dismissedUpdateKey, setDismissedUpdateKey] = useState<string | null>(null);
  const activeUpdateKey = appVersionSync.serverBuildId || 'sw-waiting';

  const buildAuthHeaders = useCallback(
    (withJson = false, tokenOverride?: string | null): Record<string, string> => {
      const headers: Record<string, string> = {
        'X-Requested-With': 'GroveSave',
      };
      if (withJson) {
        headers['Content-Type'] = 'application/json';
      }
      const activeToken = tokenOverride !== undefined ? tokenOverride : authToken;
      if (activeToken) {
        headers.Authorization = `Bearer ${activeToken}`;
      }
      return headers;
    },
    [authToken]
  );

  const applyUserPreferences = useCallback((authedUser: AuthUser) => {
    if (!authedUser.preferences) return;
    if (authedUser.preferences.theme) {
      setTheme(normalizeAppTheme(authedUser.preferences.theme));
    }
    if (
      authedUser.preferences.language === 'en' ||
      authedUser.preferences.language === 'fa' ||
      authedUser.preferences.language === 'ru' ||
      authedUser.preferences.language === 'zh'
    ) {
      setLanguage(authedUser.preferences.language);
    }
    if (authedUser.preferences.defaultQuality) {
      setDefaultQuality(normalizeDefaultQuality(authedUser.preferences.defaultQuality));
    }
  }, []);

  const loadUserHistoryFromDb = useCallback(
    async (tokenOverride?: string | null) => {
      try {
        const res = await fetch(`${apiBase}/api/user/history`, {
          credentials: 'include',
          headers: buildAuthHeaders(false, tokenOverride),
        });
        if (res.ok) {
          const data = (await res.json()) as { items?: SavedItem[] };
          if (Array.isArray(data.items)) {
            setHistory(data.items);
          }
        }
      } catch {
        // Ignore transient offline error
      }
    },
    [apiBase, buildAuthHeaders]
  );

  // Sync theme with <html>, data-theme, and <meta name="theme-color">
  useEffect(() => {
    const root = document.documentElement;
    const meta = getThemeMeta(theme);
    root.dataset.theme = theme;
    if (meta.isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('grove_theme', theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', meta.metaColor);
    }
  }, [theme]);

  // Sync language with <html> while keeping layout direction fixed (LTR) so button positions stay consistent
  useEffect(() => {
    const root = document.documentElement;
    root.lang = language;
    root.dir = 'ltr';
    localStorage.setItem('grove_lang', language);
  }, [language]);

  useEffect(() => {
    localStorage.setItem('grove_quality', defaultQuality);
  }, [defaultQuality]);

  // Drop any history an older build left in localStorage for signed-out visitors.
  useEffect(() => {
    if (!user) clearGuestHistory();
  }, [user]);

  useEffect(() => {
    setHeaderAvatarFailed(false);
  }, [user?.telegramAvatarUrl]);

  // Hydrate persistent HttpOnly cookie session (or complete Google OAuth redirect callback) on mount
  useEffect(() => {
    initTelegramMiniAppShell();

    try {
      localStorage.removeItem('grove_auth_token');
      localStorage.removeItem('grove_user');
    } catch {}

    let cancelled = false;
    const epochAtStart = authEpochRef.current;

    const redirectResult = consumeGoogleOAuthRedirectResult();
    if (redirectResult?.accessToken) {
      fetch(`${apiBase}/api/auth/google`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'GroveSave',
        },
        body: JSON.stringify({ accessToken: redirectResult.accessToken }),
      })
        .then(async (res) => {
          const data = (await res.json().catch(() => null)) as {
            token?: string;
            user?: AuthUser;
            error?: string;
          } | null;
          if (cancelled || authEpochRef.current !== epochAtStart) return;
          if (!res.ok || !data?.token || !data?.user) {
            setAuthModalError(data?.error || 'Google sign-in failed.');
            setAuthModalOpen(true);
            return;
          }
          authEpochRef.current += 1;
          setAuthToken(data.token);
          setUser(data.user);
          applyUserPreferences(data.user);
          void loadUserHistoryFromDb(data.token);
          if (data.user.provider === 'google' && data.user.hasPassword === false) {
            try {
              sessionStorage.removeItem('grove_pw_prompt_dismissed');
            } catch {}
            setSetPasswordModalOpen(true);
          }
        })
        .catch(() => {
          if (!cancelled && authEpochRef.current === epochAtStart) {
            setAuthModalError('Connection failed during Google sign-in.');
            setAuthModalOpen(true);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setAuthChecking(false);
          }
        });

      return () => {
        cancelled = true;
      };
    }

    if (redirectResult?.error) {
      setAuthModalError(redirectResult.error);
      setAuthModalOpen(true);
    }

    fetch(`${apiBase}/api/auth/me`, {
      credentials: 'include',
      headers: { 'X-Requested-With': 'GroveSave' },
    })
      .then(async (res) => {
        if (res.status === 401) return { unauthenticated: true as const };
        if (!res.ok) return null;
        return (await res.json()) as { user?: AuthUser };
      })
      .then((data) => {
        if (cancelled || !data || authEpochRef.current !== epochAtStart) return;
        if ('unauthenticated' in data) {
          setUser(null);
          setAuthToken(null);
          setHistory([]);
          clearGuestHistory();
          return;
        }
        if (data.user) {
          setUser(data.user);
          applyUserPreferences(data.user);
          void loadUserHistoryFromDb(null);
          if (data.user.provider === 'google' && data.user.hasPassword === false) {
            try {
              if (sessionStorage.getItem('grove_pw_prompt_dismissed') !== data.user.id) {
                setSetPasswordModalOpen(true);
              }
            } catch {
              setSetPasswordModalOpen(true);
            }
          }
        }
      })
      .catch(() => {
        // Keep current state when offline
      })
      .finally(() => {
        if (!cancelled && authEpochRef.current === epochAtStart) {
          setAuthChecking(false);
        }
      });

    return () => {
      cancelled = true;
    };
    // Intentionally run once on mount so login/logout state updates never re-trigger /api/auth/me without the new token
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep browser/device back button inside the app so navigating back from sub-tabs,
  // admin pages, or modals returns to the main page instead of exiting the app.
  useEffect(() => {
    const initialSnapshot: NavHistoryState = {
      groveNav: true,
      tab: 1,
      adminPage: 'main',
      authModal: false,
      iosGuide: false,
      subOverlay: false,
      depth: 0,
    };
    window.history.replaceState(initialSnapshot, '');

    const handlePopState = (event: PopStateEvent) => {
      if (pendingReplaceAfterPopRef.current) {
        const nextSnap = pendingReplaceAfterPopRef.current;
        pendingReplaceAfterPopRef.current = null;
        window.history.replaceState(nextSnap, '');
        return;
      }

      const state = event.state as Partial<NavHistoryState> | null;
      if (inAppVideoFsRef.current && !state?.videoFullscreen) {
        navDepthRef.current = typeof state?.depth === 'number' ? state.depth : navDepthRef.current;
        inAppVideoFsRef.current = false;
        window.dispatchEvent(new CustomEvent('grove:exit-video-fullscreen'));
        return;
      }

      if (state && state.groveNav) {
        const targetTab: TabIndex =
          state.tab === 0 || state.tab === 2 || state.tab === 3 ? state.tab : 1;
        const targetAdmin: AdminPage = targetTab === 2 && state.adminPage ? state.adminPage : 'main';

        navDepthRef.current = typeof state.depth === 'number' ? state.depth : 0;

        if (!state.subOverlay && subOverlayCloseRef.current) {
          const closeFn = subOverlayCloseRef.current;
          subOverlayCloseRef.current = null;
          closeFn();
        }

        const prevTab = activeTabRef.current;
        if (prevTab !== targetTab) {
          setSwipeDir(targetTab > prevTab ? 1 : -1);
        }
        activeTabRef.current = targetTab;
        setActiveTab(targetTab);
        setAdminPage(targetAdmin);
        setAuthModalOpen(Boolean(state.authModal));
        setIosGuideOpen(Boolean(state.iosGuide));
        return;
      }

      // Fallback: return cleanly to the main page (Download tab)
      navDepthRef.current = 0;
      if (subOverlayCloseRef.current) {
        const closeFn = subOverlayCloseRef.current;
        subOverlayCloseRef.current = null;
        closeFn();
      }
      const prevTab = activeTabRef.current;
      if (prevTab !== 1) {
        setSwipeDir(1 > prevTab ? 1 : -1);
      }
      activeTabRef.current = 1;
      setActiveTab(1);
      setAdminPage('main');
      setAuthModalOpen(false);
      setIosGuideOpen(false);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const loadAnnouncements = useCallback(async () => {
    try {
      const res = await fetch(`${apiBase}/api/announcements`, {
        headers: { 'X-Requested-With': 'GroveSave' },
      });
      if (!res.ok) return;
      const data = (await res.json()) as { items?: AnnouncementItem[] };
      if (Array.isArray(data.items)) {
        setAnnouncements(data.items);
      }
    } catch {
      // Ignore offline/transient announcement fetch errors
    }
  }, [apiBase]);

  useEffect(() => {
    void loadAnnouncements();
    const onFocus = () => {
      void loadAnnouncements();
    };
    window.addEventListener('focus', onFocus);
    const intervalId = window.setInterval(() => {
      void loadAnnouncements();
    }, 60_000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(intervalId);
    };
  }, [loadAnnouncements]);

  const latestAnnouncementKey =
    announcements.length > 0 ? `${announcements[0].id}:${announcements[0].createdAt}` : null;

  const hasUnreadAnnouncement = Boolean(
    latestAnnouncementKey && seenAnnouncementKey !== latestAnnouncementKey
  );

  useEffect(() => {
    if (activeTab === 3 && latestAnnouncementKey && seenAnnouncementKey !== latestAnnouncementKey) {
      setSeenAnnouncementKey(latestAnnouncementKey);
      try {
        localStorage.setItem(SEEN_ANNOUNCEMENT_KEY, latestAnnouncementKey);
      } catch {
        // Ignore private storage errors
      }
    }
  }, [activeTab, latestAnnouncementKey, seenAnnouncementKey]);

  const syncPreferencesToServer = async (
    nextTheme: AppTheme,
    nextLang: AppLanguage,
    nextQuality: string
  ) => {
    if (!user) return;
    try {
      await fetch(`${apiBase}/api/user/preferences`, {
        method: 'PUT',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({
          theme: nextTheme,
          language: nextLang,
          defaultQuality: normalizeDefaultQuality(nextQuality),
        }),
      });
    } catch {
      // Ignore transient network errors on preference sync
    }
  };

  const handleThemeChange = (next: AppTheme) => {
    setTheme(next);
    void syncPreferencesToServer(next, language, defaultQuality);
  };

  const handleLanguageChange = (next: AppLanguage) => {
    setLanguage(next);
    void syncPreferencesToServer(theme, next, defaultQuality);
  };

  const handleDefaultQualityChange = (next: string) => {
    const normalized = normalizeDefaultQuality(next);
    setDefaultQuality(normalized);
    void syncPreferencesToServer(theme, language, normalized);
  };

  const handleAuthenticated = (token: string, authedUser: AuthUser) => {
    authEpochRef.current += 1;
    setAuthToken(token);
    setUser(authedUser);
    applyUserPreferences(authedUser);
    void loadUserHistoryFromDb(token);
    if (authedUser.provider === 'google' && authedUser.hasPassword === false) {
      try {
        sessionStorage.removeItem('grove_pw_prompt_dismissed');
      } catch {}
      setSetPasswordModalOpen(true);
    }
  };

  // History belongs to signed-in accounts only: guests save nothing at all, and
  // signed-in users stay de-duplicated and capped at 50 entries.
  const handleAddHistory = (item: SavedItem) => {
    if (!user) return;

    setHistory((prev) => {
      const filtered = prev.filter((h) => !(h.url === item.url && h.quality === item.quality));
      return [item, ...filtered].slice(0, 50);
    });

    fetch(`${apiBase}/api/user/history`, {
      method: 'POST',
      credentials: 'include',
      headers: buildAuthHeaders(true),
      body: JSON.stringify(item),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { items?: SavedItem[] } | null) => {
        if (data?.items) {
          setHistory(data.items);
        }
      })
      .catch(() => {});
  };

  const handleClearHistory = () => {
    setHistory([]);
    if (user) {
      fetch(`${apiBase}/api/user/history`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildAuthHeaders(),
      }).catch(() => {});
    } else {
      clearGuestHistory();
    }
  };

  const handleDeleteHistoryItem = (itemId: string) => {
    setHistory((prev) => prev.filter((h) => h.id !== itemId));
    if (user) {
      fetch(`${apiBase}/api/user/history/${encodeURIComponent(itemId)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildAuthHeaders(),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { items?: SavedItem[] } | null) => {
          if (data?.items) {
            setHistory(data.items);
          }
        })
        .catch(() => {});
    }
  };

  const handleSignOut = async () => {
    authEpochRef.current += 1;
    try {
      await fetch(`${apiBase}/api/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(),
      });
    } catch {}
    setAuthToken(null);
    setUser(null);
    setSetPasswordModalOpen(false);
    // Signing out drops the stored history too: guests never see one.
    setHistory([]);
    clearGuestHistory();
  };

  const handleUpdateDisplayName = async (
    nextName: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!user) return { ok: false, error: t.displayNameUpdateFailed };
    const cleanName = nextName.replace(/\s+/g, ' ').trim().slice(0, 48);
    if (!cleanName) {
      return { ok: false, error: t.displayNameRequiredError };
    }
    try {
      const res = await fetch(`${apiBase}/api/user/profile`, {
        method: 'PUT',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({ displayName: cleanName }),
      });
      const data = (await res.json().catch(() => null)) as { user?: AuthUser; error?: string } | null;
      if (!res.ok || !data?.user) {
        return { ok: false, error: data?.error || t.displayNameUpdateFailed };
      }
      setUser(data.user);
      return { ok: true };
    } catch {
      return { ok: false, error: t.displayNameUpdateFailed };
    }
  };

  const handleUpdateTelegramId = async (
    nextTelegramId: string
  ): Promise<{
    ok: boolean;
    error?: string;
    avatarFound?: boolean;
    avatarReason?: 'ok' | 'telegram_not_configured' | 'bot_needs_start' | 'no_photo';
    botUsername?: string | null;
  }> => {
    if (!user) return { ok: false, error: t.telegramIdUpdateFailed };
    try {
      const res = await fetch(`${apiBase}/api/user/telegram`, {
        method: 'PUT',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({ telegramId: nextTelegramId }),
      });
      const data = (await res.json().catch(() => null)) as {
        user?: AuthUser;
        avatarFound?: boolean;
        avatarReason?: 'ok' | 'telegram_not_configured' | 'bot_needs_start' | 'no_photo';
        botUsername?: string | null;
        error?: string;
      } | null;
      if (!res.ok || !data?.user) {
        return { ok: false, error: data?.error || t.telegramIdUpdateFailed };
      }
      setUser(data.user);
      return {
        ok: true,
        avatarFound: data.avatarFound,
        avatarReason: data.avatarReason,
        botUsername: data.botUsername ?? null,
      };
    } catch {
      return { ok: false, error: t.telegramIdUpdateFailed };
    }
  };

  const handleRefreshTelegramAvatar = async (): Promise<{
    ok: boolean;
    avatarFound?: boolean;
    avatarReason?: 'ok' | 'telegram_not_configured' | 'bot_needs_start' | 'no_photo';
    botUsername?: string | null;
  }> => {
    if (!user) return { ok: false };
    try {
      const res = await fetch(`${apiBase}/api/user/telegram/refresh-avatar`, {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(),
      });
      const data = (await res.json().catch(() => null)) as {
        user?: AuthUser;
        avatarFound?: boolean;
        avatarReason?: 'ok' | 'telegram_not_configured' | 'bot_needs_start' | 'no_photo';
        botUsername?: string | null;
      } | null;
      if (!res.ok || !data?.user) return { ok: false };
      setUser(data.user);
      return {
        ok: true,
        avatarFound: data.avatarFound,
        avatarReason: data.avatarReason,
        botUsername: data.botUsername ?? null,
      };
    } catch {
      return { ok: false };
    }
  };

  const handleUpdatePassword = async (
    currentPassword: string,
    newPassword: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!user) return { ok: false, error: t.passwordUpdateFailed };
    if (newPassword.length < 6) {
      return { ok: false, error: t.passwordTooShortError };
    }
    try {
      const res = await fetch(`${apiBase}/api/user/password`, {
        method: 'PUT',
        credentials: 'include',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = (await res.json().catch(() => null)) as { user?: AuthUser; error?: string } | null;
      if (!res.ok || !data?.user) {
        return { ok: false, error: data?.error || t.passwordUpdateFailed };
      }
      setUser(data.user);
      return { ok: true };
    } catch {
      return { ok: false, error: t.passwordUpdateFailed };
    }
  };

  const handleAdminPageChange = (nextPage: AdminPage) => {
    if (nextPage === adminPage) return;
    setAdminPage(nextPage);
    if (nextPage !== 'main') {
      if (adminPage === 'main') {
        const nextDepth = navDepthRef.current + 1;
        navDepthRef.current = nextDepth;
        window.history.pushState(
          {
            groveNav: true,
            tab: 2,
            adminPage: nextPage,
            authModal: false,
            iosGuide: false,
            subOverlay: false,
            depth: nextDepth,
          } satisfies NavHistoryState,
          ''
        );
      } else {
        window.history.replaceState(
          {
            groveNav: true,
            tab: 2,
            adminPage: nextPage,
            authModal: false,
            iosGuide: false,
            subOverlay: false,
            depth: navDepthRef.current,
          } satisfies NavHistoryState,
          ''
        );
      }
    } else {
      const state = window.history.state as Partial<NavHistoryState> | null;
      if (state?.groveNav && state.adminPage !== 'main' && navDepthRef.current > 1) {
        navDepthRef.current -= 1;
        window.history.back();
      }
    }
  };

  const openAuthModal = () => {
    if (authModalOpen) return;
    setAuthModalError(null);
    setAuthModalOpen(true);
    const nextDepth = navDepthRef.current + 1;
    navDepthRef.current = nextDepth;
    window.history.pushState(
      {
        groveNav: true,
        tab: activeTab,
        adminPage,
        authModal: true,
        iosGuide: iosGuideOpen,
        subOverlay: Boolean(subOverlayCloseRef.current),
        depth: nextDepth,
      } satisfies NavHistoryState,
      ''
    );
  };

  const closeAuthModal = () => {
    if (!authModalOpen) return;
    setAuthModalOpen(false);
    setAuthModalError(null);
    const state = window.history.state as Partial<NavHistoryState> | null;
    if (state?.groveNav && state.authModal && navDepthRef.current > 0) {
      navDepthRef.current -= 1;
      window.history.back();
    }
  };

  const handleIosGuideChange = (open: boolean) => {
    if (open === iosGuideOpen) return;
    setIosGuideOpen(open);
    if (open) {
      const nextDepth = navDepthRef.current + 1;
      navDepthRef.current = nextDepth;
      window.history.pushState(
        {
          groveNav: true,
          tab: activeTab,
          adminPage,
          authModal: authModalOpen,
          iosGuide: true,
          subOverlay: false,
          depth: nextDepth,
        } satisfies NavHistoryState,
        ''
      );
    } else {
      const state = window.history.state as Partial<NavHistoryState> | null;
      if (state?.groveNav && state.iosGuide && navDepthRef.current > 0) {
        navDepthRef.current -= 1;
        window.history.back();
      }
    }
  };

  const handlePushBackOverlay = useCallback((onClose: () => void) => {
    subOverlayCloseRef.current = onClose;
    const state = window.history.state as Partial<NavHistoryState> | null;
    if (state?.groveNav && state.subOverlay) return;
    const nextDepth = navDepthRef.current + 1;
    navDepthRef.current = nextDepth;
    window.history.pushState(
      {
        groveNav: true,
        tab: activeTabRef.current,
        adminPage: 'main',
        authModal: false,
        iosGuide: false,
        subOverlay: true,
        depth: nextDepth,
      } satisfies NavHistoryState,
      ''
    );
  }, []);

  const handlePopBackOverlay = useCallback(() => {
    subOverlayCloseRef.current = null;
    const state = window.history.state as Partial<NavHistoryState> | null;
    if (state?.groveNav && state.subOverlay && navDepthRef.current > 0) {
      navDepthRef.current -= 1;
      window.history.back();
    }
  }, []);

  const switchTab = (next: TabIndex) => {
    if (next !== 0) {
      setYtDrawerOpen(false);
    }
    if (next === activeTab) {
      if (next === 2 && adminPage !== 'main') {
        handleAdminPageChange('main');
      }
      return;
    }
    setSwipeDir(next > activeTab ? 1 : -1);
    activeTabRef.current = next;
    setActiveTab(next);
    setAdminPage('main');
    setIosGuideOpen(false);
    setAuthModalOpen(false);
    subOverlayCloseRef.current = null;
    pendingReplaceAfterPopRef.current = null;

    if (next === 1) {
      if (navDepthRef.current > 0) {
        const steps = navDepthRef.current;
        navDepthRef.current = 0;
        window.history.go(-steps);
      }
      return;
    }

    const nextSnap: NavHistoryState = {
      groveNav: true,
      tab: next,
      adminPage: 'main',
      authModal: false,
      iosGuide: false,
      subOverlay: false,
      depth: 1,
    };

    if (navDepthRef.current === 0) {
      navDepthRef.current = 1;
      window.history.pushState(nextSnap, '');
    } else if (navDepthRef.current === 1) {
      window.history.replaceState(nextSnap, '');
    } else {
      const steps = navDepthRef.current - 1;
      navDepthRef.current = 1;
      pendingReplaceAfterPopRef.current = nextSnap;
      window.history.go(-steps);
    }
  };

  // Finger / Touch swipe navigation across pages
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const onTouchStart = (e: React.TouchEvent) => {
    if (videoFullscreenRef.current || e.touches.length !== 1) {
      touchStartRef.current = null;
      return;
    }
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('.overflow-x-auto') || targetEl?.closest('.grove-player-container')) {
      touchStartRef.current = null;
      return;
    }
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    };
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    if (videoFullscreenRef.current || !touchStartRef.current || e.changedTouches.length !== 1) {
      touchStartRef.current = null;
      return;
    }
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    touchStartRef.current = null;

    // Require clear horizontal swipe (> 56px and horizontal dominant)
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.25) return;

    const goForward = dx < 0;
    if (goForward) {
      if (activeTab === 0) switchTab(1);
      else if (activeTab === 1) switchTab(2);
      else if (activeTab === 2) switchTab(3);
    } else {
      if (activeTab === 3) switchTab(2);
      else if (activeTab === 2) switchTab(1);
      else if (activeTab === 1) switchTab(0);
    }
  };

  const handleOpenInDownloader = useCallback((url: string) => {
    setPendingDownloadUrl({ url, nonce: Date.now() });
    switchTab(1);
  }, [activeTab, adminPage]);

  const handleOpenArtistChannel = useCallback((track: MusicTrack) => {
    if (!track.channelId && !track.youtubeId) return;
    setPendingChannelSeed({
      channelId: track.channelId ?? null,
      videoId: track.youtubeId ?? null,
      channelName: track.artist || 'YouTube',
      channelVerified: Boolean(track.channelVerified),
      nonce: Date.now(),
    });
    switchTab(0);
  }, []);

  const handleDownloadStateChange = useCallback(
    (next: { active: boolean; progress: number; stage: 'idle' | 'downloading' | 'processing' | 'ready' }) => {
      setBgDownload(next);
      if (next.stage === 'ready' && activeTab !== 1) {
        setBgReadySeen(true);
      } else if (next.stage !== 'ready') {
        setBgReadySeen(false);
      }
    },
    [activeTab]
  );

  useEffect(() => {
    if (activeTab === 1 && bgReadySeen) {
      setBgReadySeen(false);
    }
  }, [activeTab, bgReadySeen]);

  const effectiveGlow: ProviderGlow =
    activeTab === 0
      ? youtubePlatformMode === 'music'
        ? 'ytmusic'
        : 'red'
      : activeTab === 1
        ? providerGlow
        : 'default';

  const darkSurface = isDarkTheme(theme);

  return (
    <MotionConfig reducedMotion="user">
    <MusicPlayerProvider
      apiBase={apiBase}
      language={language}
      authToken={authToken}
      isAuthenticated={Boolean(user)}
      onPushBackOverlay={handlePushBackOverlay}
      onPopBackOverlay={handlePopBackOverlay}
    >
    <div
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      style={{ backgroundImage: 'var(--app-bg-gradient, none)' }}
      className="relative min-h-dvh bg-[var(--app-bg)] text-black dark:text-white transition-colors duration-300 overflow-x-clip"
    >
      {/* Animated Radiant Background Glow */}
      <div aria-hidden="true" className="fixed inset-0 pointer-events-none overflow-hidden z-0">
        <div
          style={
            effectiveGlow === 'default'
              ? { backgroundColor: 'var(--app-glow-top)' }
              : undefined
          }
          className={`animate-radiant-float absolute top-[-140px] left-1/2 w-[560px] sm:w-[760px] h-[360px] rounded-full blur-[110px] transition-all duration-700 ${
            effectiveGlow === 'red'
              ? 'bg-red-500/25 dark:bg-red-600/30'
              : effectiveGlow === 'ytmusic'
                ? 'bg-gradient-to-r from-rose-600/32 via-red-500/30 to-pink-500/26 dark:from-rose-600/34 dark:via-red-500/32 dark:to-pink-500/28'
                : effectiveGlow === 'instagram'
                  ? 'bg-gradient-to-r from-[#f58529]/30 via-[#dd2a7b]/35 to-[#8134af]/30 dark:from-[#f58529]/30 dark:via-[#dd2a7b]/35 dark:to-[#8134af]/32'
                  : effectiveGlow === 'pinterest'
                    ? 'bg-gradient-to-r from-[#e60023]/28 via-[#bd081c]/30 to-[#ff4d5a]/25 dark:from-[#e60023]/30 dark:via-[#bd081c]/32 dark:to-[#ff4d5a]/25'
                    : effectiveGlow === 'aparat'
                      ? 'bg-gradient-to-r from-[#ed145b]/28 via-[#ff2e73]/32 to-[#c80b49]/25 dark:from-[#ed145b]/30 dark:via-[#ff2e73]/34 dark:to-[#c80b49]/25'
                      : effectiveGlow === 'googleplay'
                        ? 'bg-gradient-to-r from-[#01875f]/28 via-[#00c853]/30 to-[#00b0ff]/25 dark:from-[#01875f]/30 dark:via-[#10b981]/34 dark:to-[#06b6d4]/25'
                        : ''
          }`}
        />
        <div
          style={
            effectiveGlow === 'default'
              ? { backgroundColor: 'var(--app-glow-bottom)' }
              : undefined
          }
          className={`absolute bottom-[-160px] left-1/2 -translate-x-1/2 w-[480px] h-[280px] rounded-full blur-[120px] transition-all duration-700 ${
            effectiveGlow === 'red'
              ? 'bg-red-500/15 dark:bg-red-600/15'
              : effectiveGlow === 'ytmusic'
                ? 'bg-gradient-to-r from-pink-500/20 via-rose-600/22 to-red-500/18 dark:from-pink-500/22 dark:via-rose-600/24 dark:to-red-500/18'
                : effectiveGlow === 'instagram'
                  ? 'bg-gradient-to-r from-[#8134af]/20 via-[#dd2a7b]/22 to-[#f58529]/18 dark:from-[#8134af]/22 dark:via-[#dd2a7b]/24 dark:to-[#f58529]/18'
                  : effectiveGlow === 'pinterest'
                    ? 'bg-gradient-to-r from-[#bd081c]/20 via-[#e60023]/22 to-[#ff4d5a]/16 dark:from-[#bd081c]/22 dark:via-[#e60023]/24 dark:to-[#ff4d5a]/18'
                    : effectiveGlow === 'aparat'
                      ? 'bg-gradient-to-r from-[#c80b49]/20 via-[#ed145b]/22 to-[#ff3b7f]/16 dark:from-[#c80b49]/22 dark:via-[#ed145b]/24 dark:to-[#ff3b7f]/18'
                      : effectiveGlow === 'googleplay'
                        ? 'bg-gradient-to-r from-[#01875f]/20 via-[#10b981]/22 to-[#06b6d4]/16 dark:from-[#01875f]/22 dark:via-[#10b981]/24 dark:to-[#06b6d4]/18'
                        : ''
          }`}
        />
      </div>

      {/* Slow Twinkling Luminous Background Dots */}
      <AmbientTwinkleDots providerGlow={effectiveGlow} />

      {/* Floating Frosted Glass Header */}
      <header
        className={`sticky top-0 pt-2.5 sm:pt-3.5 px-3 sm:px-6 pointer-events-none ${
          videoFullscreen ? 'z-0 opacity-0 invisible' : 'z-30'
        }`}
      >
        <div
          aria-hidden="true"
          className="fixed inset-x-0 top-0 h-16 bg-gradient-to-b from-[var(--app-bg)]/85 via-[var(--app-bg)]/45 to-transparent pointer-events-none -z-10"
        />
        <div
          style={{
            backgroundColor: 'var(--app-header-bg)',
            borderColor: 'var(--app-header-border)',
          }}
          className="pointer-events-auto max-w-6xl mx-auto h-14 sm:h-[60px] px-3 sm:px-4 rounded-2xl backdrop-blur-2xl backdrop-saturate-150 border shadow-[0_8px_28px_rgba(0,0,0,0.07),inset_0_1px_0_rgba(255,255,255,0.78)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.14)] flex items-center justify-between gap-3 transition-colors duration-300"
        >
          <button
            type="button"
            onClick={() => switchTab(1)}
            className="group min-h-[42px] px-1.5 py-1 rounded-xl flex items-center gap-2.5 select-none whitespace-nowrap shrink-0 cursor-pointer transition-all duration-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:scale-[0.98]"
          >
            <span className="w-9 h-9 rounded-xl bg-gradient-to-b from-zinc-800 to-black dark:from-white dark:to-zinc-200 text-white dark:text-black flex items-center justify-center shrink-0 shadow-[0_4px_12px_rgba(0,0,0,0.22),inset_0_1px_0_rgba(255,255,255,0.28)] dark:shadow-[0_4px_14px_rgba(255,255,255,0.22),inset_0_1px_0_rgba(255,255,255,0.9)] transition-transform duration-200 group-hover:scale-105">
              {bgDownload.active ? (
                <LottieIcon animationData={LOTTIE_DOWNLOAD_PULSE} className="w-5 h-5" />
              ) : (
                <svg
                  className="w-4 h-4 transition-transform duration-200 group-hover:translate-y-0.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 4v11" />
                  <path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
                  <path d="M5 19h14" />
                </svg>
              )}
            </span>
            <span className="flex flex-col items-start text-start gap-0.5">
              <span className="grove-wordmark text-base sm:text-lg font-bold text-black dark:text-white tracking-tight">
                Grove Save
              </span>
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={`${activeTab}-${activeTab === 0 ? youtubePlatformMode : 'std'}`}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="text-[10px] font-medium text-zinc-600 dark:text-zinc-300 leading-none"
                >
                  {activeTab === 0
                    ? youtubePlatformMode === 'music'
                      ? t.tabYoutubeMusicLabel
                      : t.tabYoutubeLabel
                    : activeTab === 1
                      ? t.tabDownloadLabel
                      : activeTab === 2
                        ? t.tabSettingsLabel
                        : t.tabInfoLabel}
                </motion.span>
              </AnimatePresence>
            </span>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={() => handleThemeChange(darkSurface ? 'light' : 'dark')}
              aria-label={darkSurface ? t.themeWhite : t.themeBlack}
              title={darkSurface ? t.themeWhite : t.themeBlack}
              className="group w-10 h-10 rounded-full flex items-center justify-center border border-black/10 dark:border-white/15 bg-white/65 dark:bg-white/[0.08] text-zinc-800 dark:text-zinc-100 shadow-[0_2px_10px_rgba(0,0,0,0.05),inset_0_1px_0_rgba(255,255,255,0.85)] dark:shadow-[0_4px_14px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.16)] hover:bg-white dark:hover:bg-white/[0.15] hover:border-black/20 dark:hover:border-white/30 hover:scale-105 transition-colors duration-200 cursor-pointer overflow-hidden"
            >
              <AnimatePresence mode="wait" initial={false}>
                {darkSurface ? (
                  <motion.span
                    key="sun"
                    initial={{ opacity: 0, rotate: -65, scale: 0.6 }}
                    animate={{ opacity: 1, rotate: 0, scale: 1 }}
                    exit={{ opacity: 0, rotate: 65, scale: 0.6 }}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    className="inline-flex items-center justify-center"
                  >
                    <Sun className="w-4 h-4 transition-colors duration-200 group-hover:text-amber-400" />
                  </motion.span>
                ) : (
                  <motion.span
                    key="moon"
                    initial={{ opacity: 0, rotate: 65, scale: 0.6 }}
                    animate={{ opacity: 1, rotate: 0, scale: 1 }}
                    exit={{ opacity: 0, rotate: -65, scale: 0.6 }}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    className="inline-flex items-center justify-center"
                  >
                    <Moon className="w-4 h-4 transition-colors duration-200 group-hover:text-indigo-600" />
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>

            <button
              type="button"
              onClick={() => (user ? switchTab(2) : openAuthModal())}
              aria-label={t.sectionAccount}
              className={`group h-10 flex items-center justify-center gap-2 rounded-full transition-all duration-200 active:scale-95 whitespace-nowrap shrink-0 cursor-pointer ${
                user
                  ? 'ps-1.5 pe-3 sm:pe-3.5 border border-black/10 dark:border-white/15 bg-white/65 dark:bg-white/[0.08] text-black dark:text-white shadow-[0_2px_10px_rgba(0,0,0,0.05),inset_0_1px_0_rgba(255,255,255,0.85)] dark:shadow-[0_4px_14px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.16)] hover:bg-white dark:hover:bg-white/[0.15] hover:border-black/20 dark:hover:border-white/30'
                  : 'px-3.5 sm:px-4 bg-gradient-to-b from-zinc-800 to-black dark:from-white dark:to-zinc-200 text-white dark:text-black text-xs font-semibold shadow-[0_4px_14px_rgba(0,0,0,0.18),inset_0_1px_0_rgba(255,255,255,0.22)] dark:shadow-[0_4px_16px_rgba(255,255,255,0.22),inset_0_1px_0_rgba(255,255,255,0.9)] hover:brightness-110 dark:hover:brightness-95 hover:scale-[1.02]'
              }`}
            >
              {user ? (
                <>
                  <span className="relative w-7 h-7 rounded-full bg-gradient-to-br from-zinc-800 to-black dark:from-white dark:to-zinc-300 text-white dark:text-black text-xs font-bold flex items-center justify-center shrink-0 shadow-sm ring-1 ring-black/10 dark:ring-white/30">
                    {user.telegramAvatarUrl && !headerAvatarFailed ? (
                      <img
                        src={`${apiBase}${user.telegramAvatarUrl}`}
                        alt={user.displayName}
                        onError={() => setHeaderAvatarFailed(true)}
                        className="w-full h-full rounded-full object-cover"
                      />
                    ) : (
                      user.displayName.charAt(0).toUpperCase()
                    )}
                    <span
                      aria-hidden="true"
                      className={`absolute -bottom-0.5 -end-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-white dark:ring-zinc-900 ${
                        user.role === 'admin' ? 'bg-amber-400' : 'bg-emerald-500'
                      }`}
                    />
                  </span>
                  <span className="text-xs font-semibold max-w-[96px] sm:max-w-[130px] truncate">
                    {user.displayName}
                  </span>
                </>
              ) : (
                <>
                  <User className="w-3.5 h-3.5 shrink-0" />
                  <span>{t.modeSignIn}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Swipeable Viewport */}
      <main className={`grove-main-viewport relative px-4 sm:px-6 pt-4 sm:pt-5 ${videoFullscreen ? 'z-[100]' : 'z-10'}`}>
        {/* Keep DownloaderView mounted across tab switches so active downloads never stop or reset, while collapsing layout immediately when inactive */}
        <div className={activeTab === 1 ? 'block' : 'hidden'} aria-hidden={activeTab !== 1}>
          <motion.div
            initial={false}
            animate={
              activeTab === 1
                ? { opacity: 1, x: 0, scale: 1 }
                : { opacity: 0, x: swipeDir * -14, scale: 0.99 }
            }
            transition={TAB_TRANSITION}
            transformTemplate={videoFullscreen && activeTab === 1 ? () => 'none' : undefined}
            style={videoFullscreen && activeTab === 1 ? { transform: 'none' } : undefined}
          >
            <DownloaderView
              t={t}
              apiBase={apiBase}
              defaultQuality={defaultQuality}
              history={history}
              onAddHistory={handleAddHistory}
              onDeleteHistoryItem={handleDeleteHistoryItem}
              onProviderGlowChange={setProviderGlow}
              isGuest={!user}
              isAdmin={user?.role === 'admin'}
              authToken={authToken}
              userTelegramId={user?.telegramId ?? null}
              onOpenSettings={() => switchTab(2)}
              onPushBackOverlay={handlePushBackOverlay}
              onPopBackOverlay={handlePopBackOverlay}
              externalUrlRequest={pendingDownloadUrl}
              onExternalUrlConsumed={() => setPendingDownloadUrl(null)}
              isActiveTab={activeTab === 1}
              onDownloadStateChange={handleDownloadStateChange}
            />
          </motion.div>
        </div>

        <AnimatePresence mode="wait" custom={swipeDir} initial={false}>
          {activeTab === 0 ? (
            <motion.div
              key="tab-youtube"
              custom={swipeDir}
              variants={TAB_VARIANTS}
              initial="enter"
              animate="center"
              transition={TAB_TRANSITION}
              transformTemplate={videoFullscreen ? () => 'none' : undefined}
              style={videoFullscreen ? { transform: 'none' } : undefined}
            >
              <YouTubeView
                t={t}
                language={language}
                apiBase={apiBase}
                defaultQuality={defaultQuality}
                platformMode={youtubePlatformMode}
                isAuthenticated={Boolean(user)}
                isAdmin={user?.role === 'admin'}
                authLoading={authChecking}
                authToken={authToken}
                onOpenAuth={openAuthModal}
                onOpenInDownloader={handleOpenInDownloader}
                onPushBackOverlay={handlePushBackOverlay}
                onPopBackOverlay={handlePopBackOverlay}
                externalWatchRequest={pendingWatchVideo}
                onExternalWatchConsumed={() => setPendingWatchVideo(null)}
                externalChannelRequest={pendingChannelSeed}
                onExternalChannelConsumed={() => setPendingChannelSeed(null)}
              />
            </motion.div>
          ) : activeTab === 2 ? (
            <motion.div
              key="tab-settings"
              custom={swipeDir}
              variants={TAB_VARIANTS}
              initial="enter"
              animate="center"
              transition={TAB_TRANSITION}
            >
              <SettingsView
                t={t}
                theme={theme}
                onThemeChange={handleThemeChange}
                language={language}
                onLanguageChange={handleLanguageChange}
                defaultQuality={defaultQuality}
                onDefaultQualityChange={handleDefaultQualityChange}
                historyCount={history.length}
                onClearHistory={handleClearHistory}
                user={user}
                authToken={authToken}
                onOpenAuth={openAuthModal}
                onSignOut={handleSignOut}
                onUpdateDisplayName={handleUpdateDisplayName}
                onUpdateTelegramId={handleUpdateTelegramId}
                onRefreshTelegramAvatar={handleRefreshTelegramAvatar}
                onUpdatePassword={handleUpdatePassword}
                apiBase={apiBase}
                announcements={announcements}
                onAnnouncementsChange={setAnnouncements}
                adminPage={adminPage}
                onAdminPageChange={handleAdminPageChange}
                showIOSGuide={iosGuideOpen}
                onShowIOSGuideChange={handleIosGuideChange}
                appVersionSync={appVersionSync}
              />
            </motion.div>
          ) : activeTab === 3 ? (
            <motion.div
              key="tab-info"
              custom={swipeDir}
              variants={TAB_VARIANTS}
              initial="enter"
              animate="center"
              transition={TAB_TRANSITION}
            >
              <InfoView
                t={t}
                language={language}
                announcements={announcements}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </main>

      {/* Offline Indicator */}
      <AnimatePresence>
        {!isOnline && !videoFullscreen && (
          <motion.div
            key="offline-banner"
            initial={{ opacity: 0, y: -12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            className="fixed top-20 left-1/2 -translate-x-1/2 z-40 rounded-xl bg-black/90 text-white dark:bg-white/90 dark:text-black backdrop-blur-xl px-3.5 py-2 text-xs font-medium flex items-center gap-2 shadow-lg border border-white/15 dark:border-black/15"
          >
            <WifiOff className="w-3.5 h-3.5" />
            <span>{t.offlineBanner}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Subtle Glass Update Available Banner */}
      <AnimatePresence>
        {appVersionSync.hasUpdate &&
          isOnline &&
          !videoFullscreen &&
          dismissedUpdateKey !== activeUpdateKey && (
            <motion.div
              key="app-update-banner"
              initial={{ opacity: 0, y: -14, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -12, scale: 0.97 }}
              transition={{ type: 'spring', stiffness: 400, damping: 30 }}
              role="status"
              aria-live="polite"
              className="fixed top-20 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-2rem)] max-w-md rounded-2xl bg-white/75 dark:bg-zinc-900/75 backdrop-blur-2xl backdrop-saturate-150 border border-black/10 dark:border-white/20 ring-1 ring-inset ring-white/40 dark:ring-white/10 shadow-[0_12px_36px_rgba(0,0,0,0.16)] px-3.5 py-2.5 flex items-center justify-between gap-2.5"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 shadow-[0_0_8px_rgba(16,185,129,0.7)]" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-black dark:text-white truncate">
                    {t.syncUpdateBannerTitle}
                  </p>
                  {appVersionSync.serverBuildId && (
                    <p className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400 truncate">
                      {appVersionSync.serverBuildId}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.95 }}
                  disabled={appVersionSync.syncState === 'syncing' || appVersionSync.syncState === 'done'}
                  onClick={() => void appVersionSync.syncNow()}
                  className="min-h-[30px] px-2.5 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-75"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${appVersionSync.syncState === 'syncing' ? 'animate-spin' : ''}`}
                  />
                  <span>
                    {appVersionSync.syncState === 'syncing'
                      ? t.syncAppVersionSyncing
                      : t.syncUpdateBannerAction}
                  </span>
                </motion.button>
                <button
                  type="button"
                  onClick={() => setDismissedUpdateKey(activeUpdateKey)}
                  aria-label={t.close}
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-500 hover:text-black dark:text-zinc-400 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </motion.div>
          )}
      </AnimatePresence>

      {/* Floating White-Neon Footer Dock (YouTube/Music Tab + Download Tab + Settings Tab + Info Tab) */}
      <nav
        ref={ytNavRef}
        aria-label="Primary Navigation"
        className={`fixed bottom-[calc(1rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 h-14 px-2.5 rounded-full bg-white/65 dark:bg-zinc-950/75 backdrop-blur-2xl backdrop-saturate-150 border border-white/75 dark:border-white/20 ring-1 ring-inset ring-black/[0.04] dark:ring-white/[0.1] neon-dock flex items-center gap-1.5 sm:gap-2 ${
          videoFullscreen ? 'hidden' : 'z-40'
        }`}
      >
        {dockPillGeom.ready && (
          <motion.span
            aria-hidden="true"
            initial={false}
            animate={{ x: dockPillGeom.x, width: dockPillGeom.w }}
            transition={{ type: 'spring', stiffness: 460, damping: 34, mass: 0.72 }}
            className={`pointer-events-none absolute left-0 top-[5px] bottom-[5px] rounded-full transition-colors duration-200 ${
              activeTab === 0
                ? youtubePlatformMode === 'music'
                  ? 'bg-gradient-to-tr from-rose-600 to-red-500 shadow-[0_0_22px_rgba(225,29,72,0.5)]'
                  : 'bg-red-600 shadow-[0_0_20px_rgba(220,38,38,0.48)]'
                : 'bg-black dark:bg-white shadow-[0_0_20px_rgba(255,255,255,0.45)]'
            }`}
          />
        )}

        <motion.button
          ref={(el) => {
            dockBtnRefs.current[0] = el;
          }}
          type="button"
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.9 }}
          transition={{ type: 'spring', stiffness: 520, damping: 28 }}
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            ytLongPressFiredRef.current = false;
            cancelYtLongPress();
            ytLongPressTimerRef.current = window.setTimeout(() => {
              ytLongPressFiredRef.current = true;
              ytLongPressTimerRef.current = null;
              setYtDrawerOpen(true);
              try {
                navigator.vibrate?.(12);
              } catch {}
            }, 550);
          }}
          onPointerUp={cancelYtLongPress}
          onPointerCancel={cancelYtLongPress}
          onPointerLeave={cancelYtLongPress}
          onContextMenu={(e) => e.preventDefault()}
          onClick={() => {
            if (ytLongPressFiredRef.current) {
              ytLongPressFiredRef.current = false;
              return;
            }
            if (ytDrawerOpen) {
              setYtDrawerOpen(false);
              return;
            }
            switchTab(0);
          }}
          aria-label={youtubePlatformMode === 'music' ? t.tabYoutubeMusicLabel : t.tabYoutubeLabel}
          aria-expanded={ytDrawerOpen}
          aria-haspopup="menu"
          aria-current={activeTab === 0 ? 'page' : undefined}
          className={`relative z-10 min-h-[44px] min-w-[56px] rounded-full flex items-center justify-center transition-colors duration-200 select-none touch-manipulation cursor-pointer ${
            activeTab === 0
              ? 'text-white'
              : 'text-zinc-600 dark:text-zinc-300 hover:text-red-600 dark:hover:text-red-400'
          }`}
        >
          <motion.span
            key={youtubePlatformMode}
            initial={{ scale: 0.8, opacity: 0.6 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 480, damping: 26 }}
            className="relative z-10 inline-flex items-center justify-center"
          >
            {youtubePlatformMode === 'music' ? (
              <YouTubeMusicIcon className="w-5 h-5" />
            ) : (
              <YouTubeIcon className="w-5 h-5" />
            )}
          </motion.span>
          <span
            aria-hidden="true"
            className={`absolute z-10 top-1 left-1/2 -translate-x-1/2 w-3 h-[2.5px] rounded-full transition-all duration-200 ${
              ytDrawerOpen
                ? 'w-4 bg-white dark:bg-white opacity-95'
                : activeTab === 0
                  ? 'bg-white/65'
                  : 'bg-current opacity-35'
            }`}
          />
        </motion.button>

        <motion.button
          ref={(el) => {
            dockBtnRefs.current[1] = el;
          }}
          type="button"
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.9 }}
          transition={{ type: 'spring', stiffness: 520, damping: 28 }}
          onClick={() => switchTab(1)}
          aria-label={t.tabDownloadLabel}
          aria-current={activeTab === 1 ? 'page' : undefined}
          className={`relative z-10 min-h-[44px] min-w-[56px] rounded-full flex items-center justify-center transition-colors duration-200 cursor-pointer ${
            activeTab === 1
              ? 'text-white dark:text-black'
              : 'text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white'
          }`}
        >
          <span className="relative z-10 inline-flex items-center justify-center">
            {activeTab !== 1 && bgDownload.active ? (
              <AnimeProgressRing progress={bgDownload.progress} size={32} strokeWidth={2.5} className="text-black dark:text-white">
                <LottieIcon animationData={LOTTIE_DOWNLOAD_PULSE} className="w-4 h-4" />
              </AnimeProgressRing>
            ) : (
              <motion.span
                animate={activeTab === 1 ? { y: [0, 2, 0] } : { y: 0 }}
                transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                className="inline-flex"
              >
                <ArrowDownToLine className="w-5 h-5" />
              </motion.span>
            )}
          </span>
          <AnimatePresence>
            {activeTab !== 1 && bgDownload.active && (
              <motion.span
                key="dock-dl-pct"
                initial={{ opacity: 0, scale: 0.6 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.6 }}
                transition={{ type: 'spring', stiffness: 460, damping: 26 }}
                aria-hidden="true"
                className="absolute z-10 -top-1 end-0.5 px-1 min-w-[16px] h-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-[9px] font-mono font-bold tabular-nums flex items-center justify-center shadow"
              >
                {Math.round(bgDownload.progress)}%
              </motion.span>
            )}
          </AnimatePresence>
          <AnimatePresence>
            {activeTab !== 1 && !bgDownload.active && bgReadySeen && (
              <motion.span
                key="dock-dl-ready"
                initial={{ opacity: 0, scale: 0.4 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.4 }}
                transition={{ type: 'spring', stiffness: 500, damping: 24 }}
                aria-hidden="true"
                className="absolute z-10 top-2 end-3 w-2 h-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.9)]"
              />
            )}
          </AnimatePresence>
        </motion.button>

        <motion.button
          ref={(el) => {
            dockBtnRefs.current[2] = el;
          }}
          type="button"
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.9 }}
          transition={{ type: 'spring', stiffness: 520, damping: 28 }}
          onClick={() => switchTab(2)}
          aria-label={t.tabSettingsLabel}
          aria-current={activeTab === 2 ? 'page' : undefined}
          className={`relative z-10 min-h-[44px] min-w-[56px] rounded-full flex items-center justify-center transition-colors duration-200 cursor-pointer ${
            activeTab === 2
              ? 'text-white dark:text-black'
              : 'text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white'
          }`}
        >
          <motion.span
            animate={{ rotate: activeTab === 2 ? 45 : 0 }}
            transition={{ type: 'spring', stiffness: 360, damping: 24 }}
            className="relative z-10 inline-flex"
          >
            <Settings className="w-5 h-5" />
          </motion.span>
        </motion.button>

        <motion.button
          ref={(el) => {
            dockBtnRefs.current[3] = el;
          }}
          type="button"
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.9 }}
          transition={{ type: 'spring', stiffness: 520, damping: 28 }}
          onClick={() => switchTab(3)}
          aria-label={t.tabInfoLabel}
          aria-current={activeTab === 3 ? 'page' : undefined}
          className={`relative z-10 min-h-[44px] min-w-[56px] rounded-full flex items-center justify-center transition-colors duration-200 cursor-pointer ${
            activeTab === 3
              ? 'text-white dark:text-black'
              : 'text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white'
          }`}
        >
          <motion.span
            animate={activeTab === 3 ? { scale: [1, 1.12, 1] } : { scale: 1 }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 inline-flex"
          >
            <Info className="w-5 h-5" />
          </motion.span>
          <AnimatePresence>
            {hasUnreadAnnouncement && (
              <motion.span
                key="dock-unread"
                initial={{ opacity: 0, scale: 0.4 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.4 }}
                transition={{ type: 'spring', stiffness: 500, damping: 24 }}
                aria-hidden="true"
                className="absolute z-10 top-2 end-3 w-2 h-2 rounded-full bg-black dark:bg-white shadow-[0_0_6px_rgba(0,0,0,0.45)] dark:shadow-[0_0_8px_rgba(255,255,255,0.9)]"
              />
            )}
          </AnimatePresence>
        </motion.button>

        {/* Animated Frosted-Glass Platform Switcher Drawer (YouTube <-> YouTube Music) */}
        <AnimatePresence>
          {ytDrawerOpen && (
            <motion.div
              role="menu"
              aria-label={t.tabYoutubeLabel}
              initial={{ opacity: 0, y: 10, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.94 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32, mass: 0.7 }}
              className="absolute bottom-full pb-3 start-0 z-50 ltr:origin-bottom-left rtl:origin-bottom-right"
            >
              <div className="min-w-[204px] p-1.5 rounded-2xl backdrop-blur-2xl backdrop-saturate-150 bg-white/88 dark:bg-zinc-950/88 border border-white/85 dark:border-white/20 ring-1 ring-inset ring-black/[0.06] dark:ring-white/[0.1] shadow-[0_14px_40px_rgba(0,0,0,0.18),inset_0_1px_0_rgba(255,255,255,0.85)] dark:shadow-[0_18px_46px_rgba(0,0,0,0.72),inset_0_1px_0_rgba(255,255,255,0.16)] flex flex-col gap-1">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={youtubePlatformMode === 'youtube'}
                  onClick={() => handleSelectYouTubePlatform('youtube')}
                  className={`w-full min-h-[44px] px-2.5 py-2 rounded-xl flex items-center justify-between gap-3 text-start transition-all duration-150 active:scale-[0.98] cursor-pointer ${
                    youtubePlatformMode === 'youtube'
                      ? 'bg-red-600/12 dark:bg-red-500/20 text-black dark:text-white'
                      : 'text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-xl bg-red-600 text-white flex items-center justify-center shadow-sm shadow-red-600/35 shrink-0">
                      <YouTubeIcon className="w-4 h-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-semibold truncate">{t.tabYoutubeLabel}</span>
                  </span>
                  {youtubePlatformMode === 'youtube' && (
                    <Check className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                  )}
                </button>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={youtubePlatformMode === 'music'}
                  onClick={() => handleSelectYouTubePlatform('music')}
                  className={`w-full min-h-[44px] px-2.5 py-2 rounded-xl flex items-center justify-between gap-3 text-start transition-all duration-150 active:scale-[0.98] cursor-pointer ${
                    youtubePlatformMode === 'music'
                      ? 'bg-rose-600/12 dark:bg-rose-500/20 text-black dark:text-white'
                      : 'text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-xl bg-gradient-to-tr from-rose-600 to-red-500 text-white flex items-center justify-center shadow-sm shadow-rose-600/35 shrink-0">
                      <YouTubeMusicIcon className="w-4 h-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-semibold truncate">{t.tabYoutubeMusicLabel}</span>
                  </span>
                  {youtubePlatformMode === 'music' && (
                    <Check className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                  )}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </nav>

      {/* Persistent Floating Mini Player & Expanded Studio Music Player */}
      <MusicPlayerShell
        t={t}
        hidden={videoFullscreen}
        onOpenInDownloader={handleOpenInDownloader}
        onOpenArtistChannel={handleOpenArtistChannel}
      />

      {/* Account Auth Modal (Google + Email/Password + Guest) */}
      <AuthModal
        open={authModalOpen}
        onClose={closeAuthModal}
        t={t}
        apiBase={apiBase}
        initialError={authModalError}
        onAuthenticated={handleAuthenticated}
      />

      <SetPasswordModal
        open={setPasswordModalOpen && Boolean(user)}
        email={user?.email || ''}
        t={t}
        onClose={() => {
          if (user) {
            try {
              sessionStorage.setItem('grove_pw_prompt_dismissed', user.id);
            } catch {}
          }
          setSetPasswordModalOpen(false);
        }}
        onSavePassword={(newPassword) => handleUpdatePassword('', newPassword)}
      />
    </div>
    </MusicPlayerProvider>
    </MotionConfig>
  );
}
