import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronRight,
  ChevronLeft,
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  Globe,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Megaphone,
  Moon,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Send,
  Server,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import type { AppLanguage, AppTheme, TranslationDict } from '../i18n';
import { isDarkTheme, THEME_LIST } from '../themes';
import type { AuthUser } from './AuthModal';
import type { AnnouncementItem } from './InfoView';
import { AdminStatsView, type AdminStatsPayload } from './AdminStatsView';
import {
  CLIENT_BUILD_ID,
  syncAppWithServer,
  usePWAInstall,
  type AppVersionSyncState,
} from '../hooks/usePWAInstall';

export type AdminPage = 'main' | 'stats' | 'xray' | 'pot' | 'engine' | 'telegram' | 'announcements';

interface SettingsViewProps {
  t: TranslationDict;
  theme: AppTheme;
  onThemeChange: (next: AppTheme) => void;
  language: AppLanguage;
  onLanguageChange: (next: AppLanguage) => void;
  defaultQuality: string;
  onDefaultQualityChange: (next: string) => void;
  historyCount: number;
  onClearHistory: () => void;
  user: AuthUser | null;
  authToken: string | null;
  onOpenAuth: () => void;
  onSignOut: () => void;
  onUpdateDisplayName: (nextName: string) => Promise<{ ok: boolean; error?: string }>;
  onUpdateTelegramId: (nextTelegramId: string) => Promise<{
    ok: boolean;
    error?: string;
    avatarFound?: boolean;
    avatarReason?: 'ok' | 'telegram_not_configured' | 'bot_needs_start' | 'no_photo';
    botUsername?: string | null;
  }>;
  onRefreshTelegramAvatar: () => Promise<{
    ok: boolean;
    avatarFound?: boolean;
    avatarReason?: 'ok' | 'telegram_not_configured' | 'bot_needs_start' | 'no_photo';
    botUsername?: string | null;
  }>;
  onUpdatePassword: (currentPassword: string, newPassword: string) => Promise<{ ok: boolean; error?: string }>;
  apiBase: string;
  announcements: AnnouncementItem[];
  onAnnouncementsChange: (items: AnnouncementItem[]) => void;
  adminPage?: AdminPage;
  onAdminPageChange?: (page: AdminPage) => void;
  showIOSGuide?: boolean;
  onShowIOSGuideChange?: (open: boolean) => void;
  appVersionSync?: AppVersionSyncState;
}

const LANGUAGES: { code: AppLanguage; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'fa', label: 'فارسی' },
  { code: 'ru', label: 'Русский' },
  { code: 'zh', label: '中文' },
];

const DEFAULT_QUALITIES = ['2160p', '1080p', '720p', '480p', '360p'] as const;

export const SettingsView: React.FC<SettingsViewProps> = ({
  t,
  theme,
  onThemeChange,
  language,
  onLanguageChange,
  defaultQuality,
  onDefaultQualityChange,
  historyCount,
  onClearHistory,
  user,
  authToken,
  onOpenAuth,
  onSignOut,
  onUpdateDisplayName,
  onUpdateTelegramId,
  onRefreshTelegramAvatar,
  onUpdatePassword,
  apiBase,
  announcements,
  onAnnouncementsChange,
  adminPage: controlledAdminPage,
  onAdminPageChange,
  showIOSGuide: controlledShowIOSGuide,
  onShowIOSGuideChange,
  appVersionSync,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [internalShowIOSGuide, setInternalShowIOSGuide] = useState(false);
  const showIOSGuide = controlledShowIOSGuide ?? internalShowIOSGuide;
  const setShowIOSGuide = onShowIOSGuideChange ?? setInternalShowIOSGuide;
  const [clearedFeedback, setClearedFeedback] = useState(false);
  const [localSyncState, setLocalSyncState] = useState<'idle' | 'syncing' | 'done' | 'error'>('idle');
  const appSyncState = appVersionSync?.syncState ?? localSyncState;
  const clientBuildId = appVersionSync?.clientBuildId ?? CLIENT_BUILD_ID;
  const serverBuildId = appVersionSync?.serverBuildId ?? null;
  const hasAppUpdate = appVersionSync?.hasUpdate ?? false;

  const handleSyncAppVersion = async () => {
    if (appVersionSync) {
      await appVersionSync.syncNow();
      return;
    }
    if (localSyncState === 'syncing' || localSyncState === 'done') return;
    setLocalSyncState('syncing');
    const result = await syncAppWithServer(apiBase);
    if (!result.ok) {
      setLocalSyncState('error');
      window.setTimeout(() => {
        setLocalSyncState((prev) => (prev === 'error' ? 'idle' : prev));
      }, 2800);
      return;
    }
    setLocalSyncState('done');
    window.setTimeout(() => {
      window.location.reload();
    }, 380);
  };

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [nameSaving, setNameSaving] = useState(false);
  const [nameFeedback, setNameFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [editingPassword, setEditingPassword] = useState(false);
  const [currentPasswordDraft, setCurrentPasswordDraft] = useState('');
  const [newPasswordDraft, setNewPasswordDraft] = useState('');
  const [confirmPasswordDraft, setConfirmPasswordDraft] = useState('');
  const [showPasswordInputs, setShowPasswordInputs] = useState(false);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordFeedback, setPasswordFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [editingTelegramId, setEditingTelegramId] = useState(false);
  const [telegramIdDraft, setTelegramIdDraft] = useState('');
  const [telegramIdSaving, setTelegramIdSaving] = useState(false);
  const [avatarRefreshing, setAvatarRefreshing] = useState(false);
  const [settingsAvatarFailed, setSettingsAvatarFailed] = useState(false);
  const [telegramIdFeedback, setTelegramIdFeedback] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
    botUsername?: string | null;
  } | null>(null);

  useEffect(() => {
    setSettingsAvatarFailed(false);
  }, [user?.telegramAvatarUrl]);

  const [internalAdminPage, setInternalAdminPage] = useState<AdminPage>('main');
  const adminPage = controlledAdminPage ?? internalAdminPage;
  const setAdminPage = onAdminPageChange ?? setInternalAdminPage;
  const [adminStats, setAdminStats] = useState<AdminStatsPayload | null>(null);
  const [adminStatsLoading, setAdminStatsLoading] = useState(false);
  const [adminStatsError, setAdminStatsError] = useState<string | null>(null);
  const [announcementTitle, setAnnouncementTitle] = useState('');
  const [announcementBody, setAnnouncementBody] = useState('');
  const [announcementBusy, setAnnouncementBusy] = useState(false);
  const [announcementMessage, setAnnouncementMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Admin-only YouTube Cookies state (PO Token is handled automatically by bgutil-ytdlp-pot-provider)
  const [youtubeCookies, setYoutubeCookies] = useState('');
  const [youtubeLoading, setYoutubeLoading] = useState(false);
  const [youtubeMessage, setYoutubeMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Admin-only Xray VPN state
  interface XrayProfileItem {
    id: string;
    name: string;
    protocol: string;
    address: string;
    configInput: string;
    lastTest?: {
      ok: boolean;
      testedAt: number;
      latencyMs?: number;
      downloadedBytes?: number;
      title?: string;
      exitIp?: string | null;
      error?: string;
    };
  }
  const [xrayEnabled, setXrayEnabled] = useState(false);
  const [xrayConfigInput, setXrayConfigInput] = useState('');
  const [xrayProfiles, setXrayProfiles] = useState<XrayProfileItem[]>([]);
  const [xrayActiveProfileId, setXrayActiveProfileId] = useState<string | null>(null);
  const [xrayTestYoutubeUrl, setXrayTestYoutubeUrl] = useState('https://www.youtube.com/watch?v=jNQXAC9IVRw');
  const [xrayTestConcurrency, setXrayTestConcurrency] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('grovesave_xray_concurrency'));
      if (Number.isFinite(saved) && saved >= 1 && saved <= 20) return Math.floor(saved);
    } catch {}
    return 3;
  });
  const [xrayTestingProfileIds, setXrayTestingProfileIds] = useState<string[]>([]);
  const [xraySingleTesting, setXraySingleTesting] = useState(false);
  const [xrayTestingAll, setXrayTestingAll] = useState(false);
  const [xrayTestProgress, setXrayTestProgress] = useState<{ done: number; total: number } | null>(null);
  const xrayTestAbortControllersRef = useRef<Set<AbortController>>(new Set());
  const xrayTestCancelledRef = useRef(false);
  const xrayTestBatchIdRef = useRef<string | null>(null);
  const [xrayRunning, setXrayRunning] = useState(false);
  const [xrayBinaryInstalled, setXrayBinaryInstalled] = useState(true);
  const [xrayPorts, setXrayPorts] = useState<{ socks: number; http: number }>({ socks: 10808, http: 10809 });
  const [xrayLoading, setXrayLoading] = useState(false);
  const [xrayMessage, setXrayMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Admin-only bgutil-ytdlp-pot-provider state
  const [potEnabled, setPotEnabled] = useState(true);
  const [potMode, setPotMode] = useState<'managed' | 'external'>('managed');
  const [potBaseUrl, setPotBaseUrl] = useState('http://127.0.0.1:4416');
  const [potPort, setPotPort] = useState(4416);
  const [potInstalled, setPotInstalled] = useState(true);
  const [potPluginInstalled, setPotPluginInstalled] = useState(true);
  const [potRunning, setPotRunning] = useState(false);
  const [potVersion, setPotVersion] = useState<string | null>(null);
  const [potJsRuntime, setPotJsRuntime] = useState<'deno' | 'node'>('node');
  const [potEjsRemoteComponents, setPotEjsRemoteComponents] = useState(true);
  const [denoInstalled, setDenoInstalled] = useState(false);
  const [denoVersion, setDenoVersion] = useState<string | null>(null);
  const [nodeVersion, setNodeVersion] = useState<string | null>(null);
  const [installingDeno, setInstallingDeno] = useState(false);
  const [potLoading, setPotLoading] = useState(false);
  const [potMessage, setPotMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Admin-only YouTube Download Engine state
  type YouTubeEngineMode = 'auto' | 'youtubei' | 'yt-dlp' | 'ytdl-core';
  type YouTubeAutoPrimary = 'youtubei' | 'yt-dlp';
  type YoutubeiClientPref = 'AUTO' | 'TV' | 'MWEB' | 'WEB' | 'ANDROID' | 'IOS' | 'ANDROID_VR' | 'WEB_EMBEDDED';
  const [ytEngineMode, setYtEngineMode] = useState<YouTubeEngineMode>('auto');
  const [ytPrimaryInAuto, setYtPrimaryInAuto] = useState<YouTubeAutoPrimary>('youtubei');
  const [ytYoutubeiClient, setYtYoutubeiClient] = useState<YoutubeiClientPref>('AUTO');
  const [ytAllowBotFallback, setYtAllowBotFallback] = useState(true);
  const [ytDlpAvailable, setYtDlpAvailable] = useState(true);
  const [ytEngineLoading, setYtEngineLoading] = useState(false);
  const [ytEngineTesting, setYtEngineTesting] = useState(false);
  const [ytEngineTestUrl, setYtEngineTestUrl] = useState('https://www.youtube.com/watch?v=jNQXAC9IVRw');
  const [ytEngineMessage, setYtEngineMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [ytEngineTestResult, setYtEngineTestResult] = useState<{
    engineUsed?: string;
    clientUsed?: string | null;
    fallbackReason?: string | null;
    title?: string;
    qualities?: string[];
    latencyMs?: number;
  } | null>(null);

  // Admin-only Telegram storage state
  interface TelegramStatus {
    enabled: boolean;
    uploadEnabled: boolean;
    mode: 'user' | 'bot';
    channel: string;
    apiId: number | null;
    hasApiHash: boolean;
    apiHashMasked: string;
    hasBotToken: boolean;
    hasSession: boolean;
    signedIn: boolean;
    account: string | null;
    lastError: string | null;
    pendingLogin: boolean;
    uploadsActive?: boolean;
    needsChannel?: boolean;
  }
  const [tgStatus, setTgStatus] = useState<TelegramStatus | null>(null);
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgUploadEnabled, setTgUploadEnabled] = useState(false);
  const [tgMode, setTgMode] = useState<'user' | 'bot'>('user');
  const [tgApiId, setTgApiId] = useState('');
  const [tgApiHash, setTgApiHash] = useState('');
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChannel, setTgChannel] = useState('');
  const [tgPhone, setTgPhone] = useState('');
  const [tgCode, setTgCode] = useState('');
  const [tgPassword, setTgPassword] = useState('');
  const [tgNeedsPassword, setTgNeedsPassword] = useState(false);
  const [tgLoading, setTgLoading] = useState(false);
  const [tgMessage, setTgMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [tgFiles, setTgFiles] = useState<
    Array<{ id: string; title: string; file_name: string | null; size_bytes: number; created_at: number; user_email: string | null }>
  >([]);
  const [tgFileCount, setTgFileCount] = useState(0);
  const [tgTotalBytes, setTgTotalBytes] = useState(0);
  const [cachePurgeBusy, setCachePurgeBusy] = useState(false);
  const [cachePurgeMessage, setCachePurgeMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Admin-only database backup stats
  const [dbStats, setDbStats] = useState<{
    sizeBytes: number;
    users: number;
    history: number;
    telegramFiles: number;
  } | null>(null);
  const [dbBackups, setDbBackups] = useState<
    Array<{ fileName: string; sizeBytes: number; createdAt: number }>
  >([]);
  const [dbBackupBusy, setDbBackupBusy] = useState(false);
  const [dbBackupMessage, setDbBackupMessage] = useState<string | null>(null);

  // Admin-only DB auto-backup to Telegram channel
  const [dbTgEnabled, setDbTgEnabled] = useState(false);
  const [dbTgChannel, setDbTgChannel] = useState('');
  const [dbTgConfigured, setDbTgConfigured] = useState(false);
  const [dbTgLastSentAt, setDbTgLastSentAt] = useState<number | null>(null);
  const [dbTgLastFileName, setDbTgLastFileName] = useState<string | null>(null);
  const [dbTgLastSizeBytes, setDbTgLastSizeBytes] = useState<number | null>(null);
  const [dbTgLastError, setDbTgLastError] = useState<string | null>(null);
  const [dbTgBusy, setDbTgBusy] = useState(false);
  const [dbTgSending, setDbTgSending] = useState(false);
  const [dbTgFeedback, setDbTgFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [dbTgChats, setDbTgChats] = useState<
    Array<{ id: string; title: string; username: string | null; isChannel: boolean }>
  >([]);
  const [dbTgChatsLoading, setDbTgChatsLoading] = useState(false);
  const [dbTgShowChats, setDbTgShowChats] = useState(false);

  const isAdmin = user?.role === 'admin';

  const getAuthHeaders = (withJson = false): Record<string, string> => {
    const headers: Record<string, string> = {
      'X-Requested-With': 'GroveSave',
    };
    if (withJson) {
      headers['Content-Type'] = 'application/json';
    }
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return headers;
  };

  const fetchYouTubeAuth = async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch(`${apiBase}/api/admin/youtube-auth`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as { youtubeCookies?: string };
        setYoutubeCookies(data.youtubeCookies || '');
      }
    } catch {}
  };

  const fetchXrayStatus = async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch(`${apiBase}/api/admin/xray`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          enabled?: boolean;
          configInput?: string;
          activeProfileId?: string | null;
          profiles?: typeof xrayProfiles;
          testYoutubeUrl?: string;
          testConcurrency?: number;
          running?: boolean;
          binaryInstalled?: boolean;
          socksPort?: number;
          httpPort?: number;
          lastError?: string | null;
        };
        setXrayEnabled(Boolean(data.enabled));
        setXrayConfigInput(data.configInput || '');
        setXrayActiveProfileId(data.activeProfileId || null);
        if (Array.isArray(data.profiles)) setXrayProfiles(data.profiles);
        if (data.testYoutubeUrl) setXrayTestYoutubeUrl(data.testYoutubeUrl);
        if (typeof data.testConcurrency === 'number' && Number.isFinite(data.testConcurrency)) {
          const clamped = Math.max(1, Math.min(20, Math.floor(data.testConcurrency)));
          setXrayTestConcurrency(clamped);
          try {
            localStorage.setItem('grovesave_xray_concurrency', String(clamped));
          } catch {}
        }
        setXrayRunning(Boolean(data.running));
        setXrayBinaryInstalled(Boolean(data.binaryInstalled));
        if (data.socksPort && data.httpPort) {
          setXrayPorts({ socks: data.socksPort, http: data.httpPort });
        }
        if (data.lastError && data.enabled && !data.running) {
          setXrayMessage({ type: 'error', text: data.lastError });
        }
      }
    } catch {}
  };

  const saveYouTubeAuth = async () => {
    if (!isAdmin) return;
    setYoutubeLoading(true);
    setYoutubeMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/youtube-auth`, {
        method: 'PUT',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({ youtubeCookies }),
      });
      if (res.ok) {
        setYoutubeMessage({ type: 'success', text: t.youtubeSaved });
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setYoutubeMessage({ type: 'error', text: err.error || 'Failed to save' });
      }
    } catch {
      setYoutubeMessage({ type: 'error', text: 'Failed to save' });
    } finally {
      setYoutubeLoading(false);
    }
  };

  const testYouTubeAuth = async () => {
    if (!isAdmin) return;
    setYoutubeLoading(true);
    setYoutubeMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/youtube-auth/test`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({ youtubeCookies }),
      });
      const data = (await res.json()) as { success?: boolean; title?: string; error?: string };
      if (data.success) {
        setYoutubeMessage({
          type: 'success',
          text: data.title ? `${t.youtubeTestSuccess} (${data.title})` : t.youtubeTestSuccess,
        });
      } else {
        setYoutubeMessage({ type: 'error', text: `${t.youtubeTestFailed}: ${data.error || ''}` });
      }
    } catch {
      setYoutubeMessage({ type: 'error', text: t.youtubeTestFailed });
    } finally {
      setYoutubeLoading(false);
    }
  };

  const saveXrayConfig = async (overrideEnabled?: boolean) => {
    if (!isAdmin) return;
    const nextEnabled = overrideEnabled !== undefined ? overrideEnabled : xrayEnabled;
    setXrayLoading(true);
    setXrayMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/xray`, {
        method: 'PUT',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({
          enabled: nextEnabled,
          configInput: xrayConfigInput,
          testYoutubeUrl: xrayTestYoutubeUrl,
          testConcurrency: Math.max(1, Math.min(20, Math.floor(xrayTestConcurrency) || 3)),
        }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        enabled?: boolean;
        configInput?: string;
        activeProfileId?: string | null;
        profiles?: typeof xrayProfiles;
        testYoutubeUrl?: string;
        testConcurrency?: number;
        running?: boolean;
        binaryInstalled?: boolean;
        lastError?: string | null;
        error?: string;
      };
      if (!res.ok) {
        setXrayMessage({ type: 'error', text: data.error || t.xrayTestFailed });
      } else {
        setXrayEnabled(Boolean(data.enabled));
        if (typeof data.configInput === 'string') setXrayConfigInput(data.configInput);
        setXrayActiveProfileId(data.activeProfileId || null);
        if (Array.isArray(data.profiles)) setXrayProfiles(data.profiles);
        if (data.testYoutubeUrl) setXrayTestYoutubeUrl(data.testYoutubeUrl);
        if (typeof data.testConcurrency === 'number' && Number.isFinite(data.testConcurrency)) {
          const clamped = Math.max(1, Math.min(20, Math.floor(data.testConcurrency)));
          setXrayTestConcurrency(clamped);
          try {
            localStorage.setItem('grovesave_xray_concurrency', String(clamped));
          } catch {}
        }
        setXrayRunning(Boolean(data.running));
        setXrayBinaryInstalled(Boolean(data.binaryInstalled));
        if (data.lastError && data.enabled && !data.running) {
          setXrayMessage({ type: 'error', text: data.lastError });
        } else {
          setXrayMessage({ type: 'success', text: t.xraySavedMsg });
        }
      }
    } catch {
      setXrayMessage({ type: 'error', text: t.xrayTestFailed });
    } finally {
      setXrayLoading(false);
    }
  };

  const importXrayProfiles = async () => {
    if (!isAdmin || !xrayConfigInput.trim()) return;
    setXrayLoading(true);
    setXrayMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/xray/profiles/import`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({ rawConfigs: xrayConfigInput }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        addedCount?: number;
        errors?: string[];
        activeProfileId?: string | null;
        profiles?: typeof xrayProfiles;
        configInput?: string;
        error?: string;
      };
      if (!res.ok) {
        setXrayMessage({ type: 'error', text: data.error || 'Import failed' });
      } else {
        if (Array.isArray(data.profiles)) setXrayProfiles(data.profiles);
        setXrayActiveProfileId(data.activeProfileId || null);
        if (typeof data.configInput === 'string') setXrayConfigInput(data.configInput);
        const note = data.errors?.length ? ` (${data.errors.length} skipped)` : '';
        setXrayMessage({
          type: 'success',
          text: `${t.xrayImportMsg}: +${data.addedCount || 0}${note}`,
        });
      }
    } catch {
      setXrayMessage({ type: 'error', text: 'Import failed' });
    } finally {
      setXrayLoading(false);
    }
  };

  const activateXrayProfile = async (profileId: string) => {
    if (!isAdmin) return;
    setXrayLoading(true);
    setXrayMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/xray/profiles/${encodeURIComponent(profileId)}/activate`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json()) as {
        success?: boolean;
        enabled?: boolean;
        configInput?: string;
        activeProfileId?: string | null;
        profiles?: typeof xrayProfiles;
        running?: boolean;
        binaryInstalled?: boolean;
        lastError?: string | null;
        error?: string;
      };
      if (!res.ok) {
        setXrayMessage({ type: 'error', text: data.error || 'Activation failed' });
      } else {
        setXrayEnabled(Boolean(data.enabled));
        if (typeof data.configInput === 'string') setXrayConfigInput(data.configInput);
        setXrayActiveProfileId(data.activeProfileId || null);
        if (Array.isArray(data.profiles)) setXrayProfiles(data.profiles);
        setXrayRunning(Boolean(data.running));
        setXrayBinaryInstalled(Boolean(data.binaryInstalled));
        if (data.lastError && data.enabled && !data.running) {
          setXrayMessage({ type: 'error', text: data.lastError });
        } else {
          setXrayMessage({ type: 'success', text: t.xraySavedMsg });
        }
      }
    } catch {
      setXrayMessage({ type: 'error', text: 'Activation failed' });
    } finally {
      setXrayLoading(false);
    }
  };

  const deleteXrayProfile = async (profileId: string) => {
    if (!isAdmin) return;
    setXrayLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/admin/xray/profiles/${encodeURIComponent(profileId)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json()) as {
        enabled?: boolean;
        activeProfileId?: string | null;
        configInput?: string;
        profiles?: typeof xrayProfiles;
        running?: boolean;
      };
      if (res.ok) {
        setXrayEnabled(Boolean(data.enabled));
        setXrayActiveProfileId(data.activeProfileId || null);
        if (typeof data.configInput === 'string') setXrayConfigInput(data.configInput);
        if (Array.isArray(data.profiles)) setXrayProfiles(data.profiles);
        setXrayRunning(Boolean(data.running));
      }
    } catch {} finally {
      setXrayLoading(false);
    }
  };

  const installXrayCore = async () => {
    if (!isAdmin) return;
    setXrayLoading(true);
    setXrayMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/xray/install`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json()) as { success?: boolean; running?: boolean; error?: string };
      if (res.ok && data.success) {
        setXrayBinaryInstalled(true);
        setXrayRunning(Boolean(data.running));
        setXrayMessage({ type: 'success', text: t.xrayInstalledMsg });
      } else {
        setXrayMessage({ type: 'error', text: data.error || 'Install failed' });
      }
    } catch {
      setXrayMessage({ type: 'error', text: 'Install failed' });
    } finally {
      setXrayLoading(false);
    }
  };

  const updateXrayConcurrency = (rawVal: number) => {
    const next = Number.isFinite(rawVal) ? Math.max(1, Math.min(20, Math.floor(rawVal))) : 1;
    setXrayTestConcurrency(next);
    try {
      localStorage.setItem('grovesave_xray_concurrency', String(next));
    } catch {}
  };

  const cancelXrayTests = async () => {
    xrayTestCancelledRef.current = true;
    const batchId = xrayTestBatchIdRef.current;
    for (const ctrl of xrayTestAbortControllersRef.current) {
      try {
        ctrl.abort();
      } catch {}
    }
    xrayTestAbortControllersRef.current.clear();
    setXrayTestingProfileIds([]);
    setXraySingleTesting(false);
    setXrayTestingAll(false);
    setXrayTestProgress(null);
    setXrayMessage({ type: 'error', text: t.xrayTestCancelledMsg });
    try {
      await fetch(`${apiBase}/api/admin/xray/test/cancel`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({ batchId }),
      });
    } catch {}
  };

  const testXrayVpn = async (profileId?: string) => {
    if (!isAdmin) return;
    xrayTestCancelledRef.current = false;
    const batchId = `single-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    xrayTestBatchIdRef.current = batchId;
    const controller = new AbortController();
    xrayTestAbortControllersRef.current.add(controller);

    if (profileId) {
      setXrayTestingProfileIds((prev) => (prev.includes(profileId) ? prev : [...prev, profileId]));
    } else {
      setXraySingleTesting(true);
    }
    setXrayMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/xray/test`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(true),
        signal: controller.signal,
        body: JSON.stringify({
          ...(profileId ? { profileId } : { configInput: xrayConfigInput }),
          youtubeUrl: xrayTestYoutubeUrl,
          batchId,
        }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        cancelled?: boolean;
        downloadedBytes?: number;
        title?: string;
        exitIp?: string | null;
        latencyMs?: number;
        error?: string;
        profileId?: string | null;
        lastTest?: XrayProfileItem['lastTest'] | null;
      };
      if (data.cancelled || xrayTestCancelledRef.current) {
        setXrayMessage({ type: 'error', text: t.xrayTestCancelledMsg });
        return;
      }
      if (data.profileId && data.lastTest) {
        setXrayProfiles((prev) =>
          prev.map((p) => (p.id === data.profileId ? { ...p, lastTest: data.lastTest || undefined } : p))
        );
      }
      if (data.success) {
        const parts = [t.xrayTestSuccess];
        if (typeof data.downloadedBytes === 'number') {
          parts.push(`${Math.max(1, Math.round(data.downloadedBytes / 1024))} KB`);
        }
        if (typeof data.latencyMs === 'number') parts.push(`${(data.latencyMs / 1000).toFixed(1)}s`);
        if (data.exitIp) parts.push(`IP: ${data.exitIp}`);
        if (data.title) parts.push(data.title);
        setXrayMessage({ type: 'success', text: parts.join(' · ') });
      } else {
        setXrayMessage({ type: 'error', text: `${t.xrayTestFailed}: ${data.error || ''}` });
      }
    } catch (err) {
      if ((err instanceof DOMException && err.name === 'AbortError') || xrayTestCancelledRef.current) {
        setXrayMessage({ type: 'error', text: t.xrayTestCancelledMsg });
      } else {
        setXrayMessage({ type: 'error', text: t.xrayTestFailed });
      }
    } finally {
      xrayTestAbortControllersRef.current.delete(controller);
      if (profileId) {
        setXrayTestingProfileIds((prev) => prev.filter((id) => id !== profileId));
      } else {
        setXraySingleTesting(false);
      }
    }
  };

  const testAllXrayProfiles = async () => {
    if (!isAdmin || xrayProfiles.length === 0) return;
    xrayTestCancelledRef.current = false;
    const batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    xrayTestBatchIdRef.current = batchId;

    const queue = [...xrayProfiles];
    const total = queue.length;
    const concurrency = Math.max(1, Math.min(total, Math.min(20, Math.floor(xrayTestConcurrency) || 3)));

    setXrayTestingAll(true);
    setXrayTestProgress({ done: 0, total });
    setXrayMessage(null);

    let nextIdx = 0;
    let doneCount = 0;
    let passCount = 0;

    const runWorker = async () => {
      while (!xrayTestCancelledRef.current) {
        const idx = nextIdx;
        nextIdx += 1;
        if (idx >= queue.length) break;
        const profile = queue[idx];

        const controller = new AbortController();
        xrayTestAbortControllersRef.current.add(controller);
        setXrayTestingProfileIds((prev) => (prev.includes(profile.id) ? prev : [...prev, profile.id]));

        try {
          const res = await fetch(`${apiBase}/api/admin/xray/test`, {
            method: 'POST',
            credentials: 'include',
            headers: getAuthHeaders(true),
            signal: controller.signal,
            body: JSON.stringify({
              profileId: profile.id,
              youtubeUrl: xrayTestYoutubeUrl,
              batchId,
            }),
          });
          const data = (await res.json()) as {
            success?: boolean;
            cancelled?: boolean;
            profileId?: string | null;
            lastTest?: XrayProfileItem['lastTest'] | null;
          };
          if (!data.cancelled && !xrayTestCancelledRef.current) {
            if (data.success) passCount += 1;
            if (data.profileId && data.lastTest) {
              setXrayProfiles((prev) =>
                prev.map((p) => (p.id === data.profileId ? { ...p, lastTest: data.lastTest || undefined } : p))
              );
            }
          }
        } catch {
          // Aborted or failed request
        } finally {
          xrayTestAbortControllersRef.current.delete(controller);
          setXrayTestingProfileIds((prev) => prev.filter((id) => id !== profile.id));
          if (!xrayTestCancelledRef.current) {
            doneCount += 1;
            setXrayTestProgress({ done: doneCount, total });
          }
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
      if (xrayTestCancelledRef.current) {
        setXrayMessage({
          type: 'error',
          text: `${t.xrayTestCancelledMsg} (${doneCount}/${total})`,
        });
      } else {
        setXrayMessage({
          type: passCount > 0 ? 'success' : 'error',
          text: `${passCount}/${total} ${t.xrayTestedPass}`,
        });
      }
    } finally {
      setXrayTestingProfileIds([]);
      setXrayTestingAll(false);
      setXrayTestProgress(null);
    }
  };

  const fetchPotProviderStatus = async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch(`${apiBase}/api/admin/pot-provider`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          enabled?: boolean;
          mode?: 'managed' | 'external';
          baseUrl?: string;
          port?: number;
          jsRuntime?: 'auto' | 'deno' | 'node';
          ejsRemoteComponents?: boolean;
          denoInstalled?: boolean;
          denoVersion?: string | null;
          nodeVersion?: string | null;
          installed?: boolean;
          pluginInstalled?: boolean;
          running?: boolean;
          pingVersion?: string | null;
          lastError?: string | null;
        };
        setPotEnabled(Boolean(data.enabled));
        setPotMode(data.mode === 'external' ? 'external' : 'managed');
        if (data.baseUrl) setPotBaseUrl(data.baseUrl);
        if (typeof data.port === 'number') setPotPort(data.port);
        if (data.jsRuntime === 'deno' || data.jsRuntime === 'node') {
          setPotJsRuntime(data.jsRuntime);
        } else if (data.jsRuntime === 'auto') {
          setPotJsRuntime('node');
        }
        if (typeof data.ejsRemoteComponents === 'boolean') {
          setPotEjsRemoteComponents(data.ejsRemoteComponents);
        }
        setDenoInstalled(Boolean(data.denoInstalled));
        setDenoVersion(data.denoVersion || null);
        setNodeVersion(data.nodeVersion || null);
        setPotInstalled(Boolean(data.installed));
        setPotPluginInstalled(Boolean(data.pluginInstalled));
        setPotRunning(Boolean(data.running));
        setPotVersion(data.pingVersion || null);
        if (data.lastError && data.enabled && data.mode !== 'external' && !data.running) {
          setPotMessage({ type: 'error', text: data.lastError });
        }
      }
    } catch {}
  };

  const savePotProviderConfig = async (
    overrideEnabled?: boolean,
    overrideJsRuntime?: 'deno' | 'node',
    overrideEjsRemoteComponents?: boolean
  ) => {
    if (!isAdmin) return;
    const nextEnabled = overrideEnabled !== undefined ? overrideEnabled : potEnabled;
    const nextJsRuntime = overrideJsRuntime !== undefined ? overrideJsRuntime : potJsRuntime;
    const nextEjsRemoteComponents =
      overrideEjsRemoteComponents !== undefined ? overrideEjsRemoteComponents : potEjsRemoteComponents;
    setPotLoading(true);
    setPotMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/pot-provider`, {
        method: 'PUT',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({
          enabled: nextEnabled,
          mode: potMode,
          baseUrl: potBaseUrl,
          port: Number(potPort) || 4416,
          jsRuntime: nextJsRuntime,
          ejsRemoteComponents: nextEjsRemoteComponents,
        }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        enabled?: boolean;
        mode?: 'managed' | 'external';
        baseUrl?: string;
        port?: number;
        jsRuntime?: 'auto' | 'deno' | 'node';
        ejsRemoteComponents?: boolean;
        denoInstalled?: boolean;
        denoVersion?: string | null;
        nodeVersion?: string | null;
        installed?: boolean;
        pluginInstalled?: boolean;
        running?: boolean;
        pingVersion?: string | null;
        lastError?: string | null;
        error?: string;
      };
      if (!res.ok) {
        setPotMessage({ type: 'error', text: data.error || t.potTestFailed });
      } else {
        setPotEnabled(Boolean(data.enabled));
        setPotMode(data.mode === 'external' ? 'external' : 'managed');
        if (data.baseUrl) setPotBaseUrl(data.baseUrl);
        if (typeof data.port === 'number') setPotPort(data.port);
        if (data.jsRuntime === 'deno' || data.jsRuntime === 'node') {
          setPotJsRuntime(data.jsRuntime);
        } else if (data.jsRuntime === 'auto') {
          setPotJsRuntime('node');
        }
        if (typeof data.ejsRemoteComponents === 'boolean') {
          setPotEjsRemoteComponents(data.ejsRemoteComponents);
        }
        setDenoInstalled(Boolean(data.denoInstalled));
        setDenoVersion(data.denoVersion || null);
        setNodeVersion(data.nodeVersion || null);
        setPotInstalled(Boolean(data.installed));
        setPotPluginInstalled(Boolean(data.pluginInstalled));
        setPotRunning(Boolean(data.running));
        setPotVersion(data.pingVersion || null);
        if (data.lastError && data.enabled && data.mode !== 'external' && !data.running) {
          setPotMessage({ type: 'error', text: data.lastError });
        } else {
          setPotMessage({ type: 'success', text: t.potSavedMsg });
        }
      }
    } catch {
      setPotMessage({ type: 'error', text: t.potTestFailed });
    } finally {
      setPotLoading(false);
    }
  };

  const installDenoRuntime = async () => {
    if (!isAdmin) return;
    setInstallingDeno(true);
    setPotMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/pot-provider/install-deno`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json()) as {
        success?: boolean;
        denoInstalled?: boolean;
        denoVersion?: string | null;
        error?: string;
      };
      if (res.ok && data.success) {
        setDenoInstalled(Boolean(data.denoInstalled));
        setDenoVersion(data.denoVersion || null);
        setPotMessage({
          type: 'success',
          text: data.denoVersion ? `${t.potDenoInstalledMsg} (v${data.denoVersion})` : t.potDenoInstalledMsg,
        });
      } else {
        setPotMessage({ type: 'error', text: data.error || 'Deno install failed' });
      }
    } catch {
      setPotMessage({ type: 'error', text: 'Deno install failed' });
    } finally {
      setInstallingDeno(false);
    }
  };

  const installPotProvider = async () => {
    if (!isAdmin) return;
    setPotLoading(true);
    setPotMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/pot-provider/install`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json()) as {
        success?: boolean;
        installed?: boolean;
        pluginInstalled?: boolean;
        running?: boolean;
        error?: string;
      };
      if (res.ok && data.success) {
        setPotInstalled(Boolean(data.installed));
        setPotPluginInstalled(Boolean(data.pluginInstalled));
        setPotRunning(Boolean(data.running));
        setPotMessage({ type: 'success', text: t.potInstalledMsg });
      } else {
        setPotMessage({ type: 'error', text: data.error || 'Install failed' });
      }
    } catch {
      setPotMessage({ type: 'error', text: 'Install failed' });
    } finally {
      setPotLoading(false);
    }
  };

  const testPotProvider = async () => {
    if (!isAdmin) return;
    setPotLoading(true);
    setPotMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/pot-provider/test`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json()) as {
        success?: boolean;
        version?: string | null;
        latencyMs?: number;
        tokenPreview?: string;
        error?: string;
      };
      if (data.success) {
        if (data.version) setPotVersion(data.version);
        const parts = [t.potTestSuccess];
        if (data.version) parts.push(`v${data.version}`);
        if (typeof data.latencyMs === 'number') parts.push(`${data.latencyMs}ms`);
        if (data.tokenPreview) parts.push(data.tokenPreview);
        setPotMessage({ type: 'success', text: parts.join(' · ') });
      } else {
        setPotMessage({ type: 'error', text: `${t.potTestFailed}: ${data.error || ''}` });
      }
    } catch {
      setPotMessage({ type: 'error', text: t.potTestFailed });
    } finally {
      setPotLoading(false);
    }
  };

  const fetchYoutubeEngineConfig = async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch(`${apiBase}/api/admin/youtube-engine`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          mode?: YouTubeEngineMode;
          primaryInAuto?: YouTubeAutoPrimary;
          youtubeiClient?: YoutubeiClientPref;
          allowBotFallback?: boolean;
          ytDlpAvailable?: boolean;
        };
        if (data.mode) setYtEngineMode(data.mode);
        if (data.primaryInAuto) setYtPrimaryInAuto(data.primaryInAuto);
        if (data.youtubeiClient) setYtYoutubeiClient(data.youtubeiClient);
        if (typeof data.allowBotFallback === 'boolean') setYtAllowBotFallback(data.allowBotFallback);
        if (typeof data.ytDlpAvailable === 'boolean') setYtDlpAvailable(data.ytDlpAvailable);
      }
    } catch {}
  };

  const saveYoutubeEngineConfig = async (overrides?: {
    mode?: YouTubeEngineMode;
    primaryInAuto?: YouTubeAutoPrimary;
    youtubeiClient?: YoutubeiClientPref;
    allowBotFallback?: boolean;
  }) => {
    if (!isAdmin) return;
    setYtEngineLoading(true);
    setYtEngineMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/youtube-engine`, {
        method: 'PUT',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({
          mode: overrides?.mode ?? ytEngineMode,
          primaryInAuto: overrides?.primaryInAuto ?? ytPrimaryInAuto,
          youtubeiClient: overrides?.youtubeiClient ?? ytYoutubeiClient,
          allowBotFallback: overrides?.allowBotFallback ?? ytAllowBotFallback,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        mode?: YouTubeEngineMode;
        primaryInAuto?: YouTubeAutoPrimary;
        youtubeiClient?: YoutubeiClientPref;
        allowBotFallback?: boolean;
        ytDlpAvailable?: boolean;
        error?: string;
      };
      if (res.ok && data.success) {
        if (data.mode) setYtEngineMode(data.mode);
        if (data.primaryInAuto) setYtPrimaryInAuto(data.primaryInAuto);
        if (data.youtubeiClient) setYtYoutubeiClient(data.youtubeiClient);
        if (typeof data.allowBotFallback === 'boolean') setYtAllowBotFallback(data.allowBotFallback);
        if (typeof data.ytDlpAvailable === 'boolean') setYtDlpAvailable(data.ytDlpAvailable);
        setYtEngineMessage({ type: 'success', text: t.youtubeEngineSavedMsg });
      } else {
        setYtEngineMessage({ type: 'error', text: data.error || 'Failed to save engine settings' });
      }
    } catch {
      setYtEngineMessage({ type: 'error', text: 'Failed to save engine settings' });
    } finally {
      setYtEngineLoading(false);
    }
  };

  const testYoutubeEngineConfig = async () => {
    if (!isAdmin) return;
    setYtEngineTesting(true);
    setYtEngineMessage(null);
    setYtEngineTestResult(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/youtube-engine/test`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({
          url: ytEngineTestUrl.trim() || undefined,
          mode: ytEngineMode,
          primaryInAuto: ytPrimaryInAuto,
          youtubeiClient: ytYoutubeiClient,
          allowBotFallback: ytAllowBotFallback,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        engineUsed?: string;
        clientUsed?: string | null;
        fallbackReason?: string | null;
        title?: string;
        qualities?: string[];
        latencyMs?: number;
        error?: string;
      };
      if (data.success) {
        setYtEngineTestResult({
          engineUsed: data.engineUsed,
          clientUsed: data.clientUsed,
          fallbackReason: data.fallbackReason,
          title: data.title,
          qualities: data.qualities,
          latencyMs: data.latencyMs,
        });
        const parts = [t.youtubeEngineTestSuccess];
        if (data.engineUsed) parts.push(data.engineUsed);
        if (data.clientUsed) parts.push(data.clientUsed);
        if (typeof data.latencyMs === 'number') parts.push(`${data.latencyMs}ms`);
        setYtEngineMessage({ type: 'success', text: parts.join(' · ') });
      } else {
        setYtEngineMessage({
          type: 'error',
          text: `${t.youtubeEngineTestFailed}${data.error ? `: ${data.error}` : ''}`,
        });
      }
    } catch {
      setYtEngineMessage({ type: 'error', text: t.youtubeEngineTestFailed });
    } finally {
      setYtEngineTesting(false);
    }
  };

  const applyTelegramStatus = (data: Partial<TelegramStatus>) => {
    setTgStatus(data as TelegramStatus);
    if (typeof data.enabled === 'boolean') setTgEnabled(data.enabled);
    if (typeof data.uploadEnabled === 'boolean') setTgUploadEnabled(data.uploadEnabled);
    if (data.mode === 'user' || data.mode === 'bot') setTgMode(data.mode);
    if (typeof data.channel === 'string') setTgChannel(data.channel);
    if (typeof data.apiId === 'number') setTgApiId(String(data.apiId));
  };

  const fetchTelegramStatus = async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch(`${apiBase}/api/admin/telegram`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        applyTelegramStatus((await res.json()) as TelegramStatus);
      }
    } catch {}
  };

  const fetchTelegramFiles = async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch(`${apiBase}/api/admin/telegram/files?limit=20`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          items?: typeof tgFiles;
          count?: number;
          totalBytes?: number;
        };
        setTgFiles(Array.isArray(data.items) ? data.items : []);
        setTgFileCount(typeof data.count === 'number' ? data.count : 0);
        setTgTotalBytes(typeof data.totalBytes === 'number' ? data.totalBytes : 0);
      }
    } catch {}
  };

  const fetchAdminStats = async () => {
    if (!isAdmin) return;
    setAdminStatsLoading(true);
    setAdminStatsError(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/stats`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setAdminStatsError(err.error || t.statsLoadError);
      } else {
        const data = (await res.json()) as AdminStatsPayload;
        setAdminStats(data);
      }
    } catch {
      setAdminStatsError(t.statsLoadError);
    } finally {
      setAdminStatsLoading(false);
    }
  };

  const fetchDbStats = async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch(`${apiBase}/api/admin/db/stats`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          sizeBytes?: number;
          users?: number;
          history?: number;
          telegramFiles?: number;
        };
        setDbStats({
          sizeBytes: data.sizeBytes || 0,
          users: data.users || 0,
          history: data.history || 0,
          telegramFiles: data.telegramFiles || 0,
        });
      }
    } catch {}
  };

  const fetchDbBackups = async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch(`${apiBase}/api/admin/db/backups`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          items?: Array<{ fileName: string; sizeBytes: number; createdAt: number }>;
        };
        setDbBackups(Array.isArray(data.items) ? data.items : []);
      }
    } catch {}
  };

  const applyDbTelegramStatus = (data: {
    enabled?: boolean;
    channel?: string;
    telegramConfigured?: boolean;
    lastSentAt?: number | null;
    lastSentFileName?: string | null;
    lastSentSizeBytes?: number | null;
    lastError?: string | null;
  }) => {
    if (typeof data.enabled === 'boolean') setDbTgEnabled(data.enabled);
    if (typeof data.channel === 'string') setDbTgChannel(data.channel);
    if (typeof data.telegramConfigured === 'boolean') setDbTgConfigured(data.telegramConfigured);
    if (data.lastSentAt !== undefined) setDbTgLastSentAt(data.lastSentAt ?? null);
    if (data.lastSentFileName !== undefined) setDbTgLastFileName(data.lastSentFileName ?? null);
    if (data.lastSentSizeBytes !== undefined) setDbTgLastSizeBytes(data.lastSentSizeBytes ?? null);
    if (data.lastError !== undefined) setDbTgLastError(data.lastError ?? null);
  };

  const fetchDbTelegramBackup = async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch(`${apiBase}/api/admin/db/telegram-backup`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as Parameters<typeof applyDbTelegramStatus>[0];
        applyDbTelegramStatus(data);
      }
    } catch {}
  };

  const saveDbTelegramBackup = async (overrides: { enabled?: boolean; channel?: string } = {}) => {
    if (!isAdmin || dbTgBusy) return;
    setDbTgBusy(true);
    setDbTgFeedback(null);
    const prevEnabled = dbTgEnabled;
    try {
      const targetChannel = (overrides.channel ?? dbTgChannel).trim();
      const targetEnabled = overrides.enabled ?? dbTgEnabled;
      const res = await fetch(`${apiBase}/api/admin/db/telegram-backup`, {
        method: 'PUT',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({
          enabled: targetEnabled,
          channel: targetChannel,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Parameters<typeof applyDbTelegramStatus>[0] & {
        success?: boolean;
        error?: string;
      };
      if (res.ok && data.success) {
        applyDbTelegramStatus(data);
        setDbTgFeedback({ type: 'success', text: t.dbTgSavedMsg });
      } else {
        setDbTgEnabled(prevEnabled);
        setDbTgFeedback({ type: 'error', text: data.error || 'Could not save channel settings.' });
      }
    } catch {
      setDbTgEnabled(prevEnabled);
      setDbTgFeedback({ type: 'error', text: 'Could not save channel settings.' });
    } finally {
      setDbTgBusy(false);
    }
  };

  const sendDbBackupNowToTelegram = async () => {
    if (!isAdmin || dbTgSending) return;
    setDbTgSending(true);
    setDbTgFeedback(null);
    try {
      const trimmedChannel = dbTgChannel.trim();
      const res = await fetch(`${apiBase}/api/admin/db/telegram-backup/send`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify(trimmedChannel ? { channel: trimmedChannel } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as Parameters<typeof applyDbTelegramStatus>[0] & {
        success?: boolean;
        error?: string;
      };
      applyDbTelegramStatus(data);
      if (res.ok && data.success) {
        setDbTgFeedback({ type: 'success', text: t.dbTgSentMsg });
      } else {
        setDbTgFeedback({ type: 'error', text: data.error || 'Failed to send database backup.' });
      }
    } catch {
      setDbTgFeedback({ type: 'error', text: 'Failed to send database backup.' });
    } finally {
      setDbTgSending(false);
    }
  };

  const loadDbTelegramChats = async () => {
    if (!isAdmin || dbTgChatsLoading) return;
    if (dbTgShowChats) {
      setDbTgShowChats(false);
      return;
    }
    setDbTgChatsLoading(true);
    setDbTgFeedback(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/telegram/chats`, {
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        chats?: Array<{ id: string; title: string; username: string | null; isChannel: boolean }>;
        error?: string;
      };
      if (res.ok && data.success && Array.isArray(data.chats)) {
        setDbTgChats(data.chats);
        setDbTgShowChats(true);
      } else {
        setDbTgFeedback({ type: 'error', text: data.error || 'Could not load Telegram chats.' });
      }
    } catch {
      setDbTgFeedback({ type: 'error', text: 'Could not load Telegram chats.' });
    } finally {
      setDbTgChatsLoading(false);
    }
  };

  const createDbBackupOnServer = async () => {
    if (!isAdmin || dbBackupBusy) return;
    setDbBackupBusy(true);
    setDbBackupMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/db/backup`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(true),
      });
      const data = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (res.ok && data.success) {
        setDbBackupMessage(t.dbBackupCreatedMsg);
        void fetchDbBackups();
        void fetchDbStats();
      } else {
        setDbBackupMessage(data.error || 'Backup failed');
      }
    } catch {
      setDbBackupMessage('Backup failed');
    } finally {
      setDbBackupBusy(false);
    }
  };

  const restoreDbBackup = async (file: File) => {
    if (!isAdmin || dbBackupBusy) return;
    if (!confirm('بازیابی دیتابیس تمام اطلاعات فعلی را جایگزین می‌کند. آیا مطمئن هستید؟')) return;
    setDbBackupBusy(true);
    setDbBackupMessage(null);
    try {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const base64 = (reader.result as string).split(',')[1] || '';
          const res = await fetch(`${apiBase}/api/admin/db/restore`, {
            method: 'POST',
            credentials: 'include',
            headers: getAuthHeaders(true),
            body: JSON.stringify({ fileBase64: base64 }),
          });
          const data = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string };
          if (res.ok && data.success) {
            setDbBackupMessage(t.dbBackupRestoredMsg);
            setTimeout(() => {
              window.location.reload();
            }, 1500);
          } else {
            setDbBackupMessage(data.error || 'Restore failed');
          }
        } catch {
          setDbBackupMessage('Restore failed');
        } finally {
          setDbBackupBusy(false);
        }
      };
      reader.onerror = () => {
        setDbBackupMessage('Could not read backup file');
        setDbBackupBusy(false);
      };
      reader.readAsDataURL(file);
    } catch {
      setDbBackupMessage('Restore failed');
      setDbBackupBusy(false);
    }
  };

  const saveTelegramSettings = async (overrides: Record<string, unknown> = {}) => {
    if (!isAdmin) return;
    setTgLoading(true);
    setTgMessage(null);
    try {
      const body: Record<string, unknown> = {
        enabled: tgEnabled,
        uploadEnabled: tgUploadEnabled,
        mode: tgMode,
        channel: tgChannel,
        apiId: tgApiId ? Number(tgApiId) : null,
        ...overrides,
      };
      // Only send secrets when the admin actually typed something new.
      if (tgApiHash.trim()) body.apiHash = tgApiHash.trim();
      if (tgBotToken.trim()) body.botToken = tgBotToken.trim();

      const res = await fetch(`${apiBase}/api/admin/telegram`, {
        method: 'PUT',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as Partial<TelegramStatus> & { error?: string };
      if (res.ok) {
        applyTelegramStatus(data);
        setTgApiHash('');
        setTgBotToken('');
        setTgMessage({ type: 'success', text: t.telegramSavedMsg });
        void fetchDbStats();
        void fetchDbTelegramBackup();
      } else {
        setTgMessage({ type: 'error', text: data.error || t.telegramTestFailed });
      }
    } catch {
      setTgMessage({ type: 'error', text: t.telegramTestFailed });
    } finally {
      setTgLoading(false);
    }
  };

  const testTelegramChannel = async () => {
    if (!isAdmin) return;
    setTgLoading(true);
    setTgMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/telegram/test`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json()) as { success?: boolean; channel?: string; account?: string; error?: string };
      if (data.success) {
        const parts = [t.telegramTestSuccess];
        if (data.channel) parts.push(data.channel);
        if (data.account) parts.push(data.account);
        setTgMessage({ type: 'success', text: parts.join(' · ') });
      } else {
        setTgMessage({ type: 'error', text: `${t.telegramTestFailed}: ${data.error || ''}` });
      }
    } catch {
      setTgMessage({ type: 'error', text: t.telegramTestFailed });
    } finally {
      setTgLoading(false);
    }
  };

  const sendTelegramCode = async () => {
    if (!isAdmin) return;
    if (!tgPhone.trim()) {
      setTgMessage({ type: 'error', text: t.telegramPhoneLabel });
      return;
    }
    setTgLoading(true);
    setTgMessage(null);
    try {
      // Persist the API credentials first so the sign-in step can reuse them.
      const body: Record<string, unknown> = { apiId: tgApiId ? Number(tgApiId) : null };
      if (tgApiHash.trim()) body.apiHash = tgApiHash.trim();
      await fetch(`${apiBase}/api/admin/telegram`, {
        method: 'PUT',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify(body),
      });

      const res = await fetch(`${apiBase}/api/admin/telegram/send-code`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({
          phoneNumber: tgPhone.trim(),
          apiId: tgApiId ? Number(tgApiId) : undefined,
          apiHash: tgApiHash.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { success?: boolean; error?: string };
      if (data.success) {
        setTgMessage({ type: 'success', text: t.telegramCodeSent });
      } else {
        setTgMessage({ type: 'error', text: data.error || t.telegramTestFailed });
      }
    } catch {
      setTgMessage({ type: 'error', text: t.telegramTestFailed });
    } finally {
      setTgLoading(false);
    }
  };

  const signInTelegram = async () => {
    if (!isAdmin) return;
    if (!tgCode.trim()) {
      setTgMessage({ type: 'error', text: t.telegramCodeLabel });
      return;
    }
    setTgLoading(true);
    setTgMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/telegram/sign-in`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({ code: tgCode.trim(), password: tgPassword }),
      });
      const data = (await res.json()) as Partial<TelegramStatus> & {
        success?: boolean;
        needsPassword?: boolean;
        error?: string;
      };
      if (data.needsPassword) {
        setTgNeedsPassword(true);
        setTgMessage({ type: 'error', text: t.telegramNeedPassword });
      } else if (data.success) {
        applyTelegramStatus(data);
        setTgNeedsPassword(false);
        setTgCode('');
        setTgPassword('');
        setTgApiHash('');
        setTgMessage({ type: 'success', text: t.telegramSignedInMsg });
        void fetchDbTelegramBackup();
      } else {
        setTgMessage({ type: 'error', text: data.error || t.telegramTestFailed });
      }
    } catch {
      setTgMessage({ type: 'error', text: t.telegramTestFailed });
    } finally {
      setTgLoading(false);
    }
  };

  const disconnectTelegram = async () => {
    if (!isAdmin) return;
    setTgLoading(true);
    setTgMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/telegram/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json()) as Partial<TelegramStatus>;
      applyTelegramStatus(data);
      setTgNeedsPassword(false);
      setTgMessage({ type: 'success', text: t.telegramSavedMsg });
      void fetchDbTelegramBackup();
    } catch {
      setTgMessage({ type: 'error', text: t.telegramTestFailed });
    } finally {
      setTgLoading(false);
    }
  };

  const purgeServerCache = async () => {
    if (!isAdmin) return;
    if (!window.confirm(t.cachePurgeConfirm)) return;
    setCachePurgeBusy(true);
    setCachePurgeMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/storage/purge`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json()) as {
        success?: boolean;
        removedEntries?: number;
        freedBytes?: number;
        failures?: string[];
        error?: string;
      };
      if (res.ok && data.success) {
        const count = data.removedEntries || 0;
        setCachePurgeMessage({
          type: 'success',
          text: `${t.cachePurgeDone} (${count} · ${formatBytes(data.freedBytes || 0)})`,
        });
        void fetchTelegramFiles();
      } else {
        setCachePurgeMessage({
          type: 'error',
          text: data.error || t.cachePurgeFailed,
        });
      }
    } catch {
      setCachePurgeMessage({ type: 'error', text: t.cachePurgeFailed });
    } finally {
      setCachePurgeBusy(false);
    }
  };

  const formatBytes = (bytes: number): string => {
    if (!bytes || bytes < 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
  };

  // Load admin-only configurations strictly when authenticated user is admin
  useEffect(() => {
    if (isAdmin) {
      void fetchAdminStats();
      void fetchYouTubeAuth();
      void fetchXrayStatus();
      void fetchPotProviderStatus();
      void fetchYoutubeEngineConfig();
      void fetchTelegramStatus();
      void fetchTelegramFiles();
      void fetchDbStats();
      void fetchDbBackups();
      void fetchDbTelegramBackup();
    } else if (adminPage !== 'main') {
      setAdminPage('main');
    }
  }, [isAdmin, authToken]);

  // Refresh the Telegram inventory, Engine status, or Admin stats whenever their subpages open
  useEffect(() => {
    if (isAdmin && adminPage === 'stats') {
      void fetchAdminStats();
    } else if (isAdmin && adminPage === 'engine') {
      void fetchYoutubeEngineConfig();
      void fetchXrayStatus();
      void fetchPotProviderStatus();
    } else if (isAdmin && adminPage === 'telegram') {
      void fetchTelegramStatus();
      void fetchTelegramFiles();
      void fetchDbStats();
      void fetchDbBackups();
      void fetchDbTelegramBackup();
    }
  }, [isAdmin, adminPage]);

  const ChevronIcon = ChevronRight;
  const BackArrowIcon = ArrowLeft;
  const themeScrollRef = useRef<HTMLDivElement | null>(null);
  const tgFilesScrollRef = useRef<HTMLUListElement | null>(null);

  const getThemeLabel = (id: AppTheme): string => {
    switch (id) {
      case 'dark':
        return t.themeBlack;
      case 'light':
        return t.themeWhite;
      case 'spring':
        return t.themeSpring;
      case 'summer':
        return t.themeSummer;
      case 'autumn':
        return t.themeAutumn;
      case 'winter':
        return t.themeWinter;
      case 'shiraz':
        return t.themeShiraz;
      case 'pastelDark':
        return t.themePastelDark;
      case 'olive':
        return t.themeOlive;
    }
  };

  const scrollThemes = (direction: 'prev' | 'next') => {
    const el = themeScrollRef.current;
    if (!el) return;
    const step = Math.max(220, Math.round(el.clientWidth * 0.65));
    const delta = direction === 'next' ? step : -step;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  };

  const scrollTgFiles = (direction: 'prev' | 'next') => {
    const el = tgFilesScrollRef.current;
    if (!el) return;
    const step = Math.max(240, Math.round(el.clientWidth * 0.7));
    const delta = direction === 'next' ? step : -step;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  };

  const openAdminPage = (page: AdminPage) => {
    setAdminPage(page);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handlePublishAnnouncement = async () => {
    if (!isAdmin || announcementBusy) return;
    const body = announcementBody.trim();
    if (!body) return;
    setAnnouncementBusy(true);
    setAnnouncementMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/announcements`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(true),
        body: JSON.stringify({
          title: announcementTitle.trim(),
          body,
        }),
      });
      const data = (await res.json().catch(() => null)) as { items?: AnnouncementItem[]; error?: string } | null;
      if (!res.ok) {
        setAnnouncementMessage({ type: 'error', text: data?.error || t.downloadFailed });
      } else {
        if (Array.isArray(data?.items)) {
          onAnnouncementsChange(data.items);
        }
        setAnnouncementTitle('');
        setAnnouncementBody('');
        setAnnouncementMessage({ type: 'success', text: t.announcementPublishedMsg });
      }
    } catch {
      setAnnouncementMessage({ type: 'error', text: t.downloadFailed });
    } finally {
      setAnnouncementBusy(false);
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    if (!isAdmin || announcementBusy) return;
    setAnnouncementBusy(true);
    setAnnouncementMessage(null);
    try {
      const res = await fetch(`${apiBase}/api/admin/announcements/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: getAuthHeaders(),
      });
      const data = (await res.json().catch(() => null)) as { items?: AnnouncementItem[]; error?: string } | null;
      if (!res.ok) {
        setAnnouncementMessage({ type: 'error', text: data?.error || t.downloadFailed });
      } else {
        if (Array.isArray(data?.items)) {
          onAnnouncementsChange(data.items);
        }
        setAnnouncementMessage({ type: 'success', text: t.announcementDeletedMsg });
      }
    } catch {
      setAnnouncementMessage({ type: 'error', text: t.downloadFailed });
    } finally {
      setAnnouncementBusy(false);
    }
  };

  useEffect(() => {
    setEditingName(false);
    setNameFeedback(null);
    setEditingPassword(false);
    setCurrentPasswordDraft('');
    setNewPasswordDraft('');
    setConfirmPasswordDraft('');
    setShowPasswordInputs(false);
    setPasswordFeedback(null);
  }, [user?.id]);

  const startEditingName = () => {
    if (!user) return;
    setNameDraft(user.displayName);
    setNameFeedback(null);
    setEditingName(true);
  };

  const cancelEditingName = () => {
    setEditingName(false);
    setNameDraft('');
    setNameFeedback(null);
  };

  const submitNameChange = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!user || nameSaving) return;
    const trimmed = nameDraft.replace(/\s+/g, ' ').trim().slice(0, 48);
    if (!trimmed) {
      setNameFeedback({ type: 'error', text: t.displayNameRequiredError });
      return;
    }
    if (trimmed === user.displayName) {
      setEditingName(false);
      return;
    }
    setNameSaving(true);
    setNameFeedback(null);
    const result = await onUpdateDisplayName(trimmed);
    setNameSaving(false);
    if (result.ok) {
      setEditingName(false);
      setNameFeedback({ type: 'success', text: t.displayNameSaved });
      setTimeout(() => {
        setNameFeedback((prev) => (prev?.type === 'success' ? null : prev));
      }, 2400);
    } else {
      setNameFeedback({ type: 'error', text: result.error || t.displayNameUpdateFailed });
    }
  };

  const startEditingPassword = () => {
    if (!user) return;
    setCurrentPasswordDraft('');
    setNewPasswordDraft('');
    setConfirmPasswordDraft('');
    setShowPasswordInputs(false);
    setPasswordFeedback(null);
    setEditingPassword(true);
  };

  const cancelEditingPassword = () => {
    setEditingPassword(false);
    setCurrentPasswordDraft('');
    setNewPasswordDraft('');
    setConfirmPasswordDraft('');
    setShowPasswordInputs(false);
    setPasswordFeedback(null);
  };

  const submitPasswordChange = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!user || passwordSaving) return;
    setPasswordFeedback(null);

    if (newPasswordDraft.length < 6) {
      setPasswordFeedback({ type: 'error', text: t.passwordTooShortError });
      return;
    }
    if (newPasswordDraft !== confirmPasswordDraft) {
      setPasswordFeedback({ type: 'error', text: t.passwordMismatchError });
      return;
    }

    setPasswordSaving(true);
    const result = await onUpdatePassword(
      user.hasPassword ? currentPasswordDraft : '',
      newPasswordDraft
    );
    setPasswordSaving(false);
    if (result.ok) {
      setEditingPassword(false);
      setCurrentPasswordDraft('');
      setNewPasswordDraft('');
      setConfirmPasswordDraft('');
      setShowPasswordInputs(false);
      setPasswordFeedback({ type: 'success', text: t.passwordSavedMsg });
      setTimeout(() => {
        setPasswordFeedback((prev) => (prev?.type === 'success' ? null : prev));
      }, 2600);
    } else {
      setPasswordFeedback({ type: 'error', text: result.error || t.passwordUpdateFailed });
    }
  };

  const startEditingTelegramId = () => {
    if (!user) return;
    setTelegramIdDraft(user.telegramId || '');
    setTelegramIdFeedback(null);
    setEditingTelegramId(true);
  };

  const cancelEditingTelegramId = () => {
    setEditingTelegramId(false);
    setTelegramIdDraft('');
    setTelegramIdFeedback(null);
  };

  const formatMissingAvatarFeedback = (
    avatarReason?: 'ok' | 'telegram_not_configured' | 'bot_needs_start' | 'no_photo',
    botUsername?: string | null
  ): { type: 'info'; text: string; botUsername?: string | null } => {
    if (avatarReason === 'bot_needs_start') {
      return {
        type: 'info',
        text: t.telegramAvatarNeedsBotStart,
        botUsername: botUsername ?? null,
      };
    }
    if (avatarReason === 'telegram_not_configured') {
      return { type: 'info', text: t.telegramAvatarNeedsAdmin };
    }
    return { type: 'info', text: t.telegramAvatarNotFound };
  };

  const submitTelegramIdChange = async (e?: React.FormEvent, clear = false) => {
    if (e) e.preventDefault();
    if (!user || telegramIdSaving) return;
    const raw = clear ? '' : telegramIdDraft.trim();
    if (
      !clear &&
      raw &&
      !/^(?:https?:\/\/(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/)?(?:@?[a-zA-Z][a-zA-Z0-9_]{3,31}|-?\d{5,20})\/?$/i.test(
        raw
      )
    ) {
      setTelegramIdFeedback({ type: 'error', text: t.telegramIdInvalid });
      return;
    }
    setTelegramIdSaving(true);
    setTelegramIdFeedback(null);
    const result = await onUpdateTelegramId(raw);
    setTelegramIdSaving(false);
    if (result.ok) {
      setEditingTelegramId(false);
      if (!raw) {
        setTelegramIdFeedback({ type: 'success', text: t.telegramIdCleared });
        setTimeout(() => {
          setTelegramIdFeedback((prev) => (prev?.type === 'success' ? null : prev));
        }, 2600);
      } else if (result.avatarFound) {
        setTelegramIdFeedback({ type: 'success', text: t.telegramIdSaved });
        setTimeout(() => {
          setTelegramIdFeedback((prev) => (prev?.type === 'success' ? null : prev));
        }, 2600);
      } else {
        setTelegramIdFeedback(formatMissingAvatarFeedback(result.avatarReason, result.botUsername));
      }
    } else {
      setTelegramIdFeedback({ type: 'error', text: result.error || t.telegramIdUpdateFailed });
    }
  };

  const handleRefreshAvatar = async () => {
    if (!user || avatarRefreshing) return;
    setAvatarRefreshing(true);
    const result = await onRefreshTelegramAvatar();
    setAvatarRefreshing(false);
    if (result.ok && result.avatarFound) {
      setTelegramIdFeedback({ type: 'success', text: t.telegramIdSaved });
      setTimeout(() => {
        setTelegramIdFeedback((prev) => (prev?.type === 'success' ? null : prev));
      }, 2600);
    } else if (result.ok) {
      setTelegramIdFeedback(formatMissingAvatarFeedback(result.avatarReason, result.botUsername));
    }
  };

  const handleClear = () => {
    onClearHistory();
    setClearedFeedback(true);
    setTimeout(() => setClearedFeedback(false), 1800);
  };

  if (isAdmin && adminPage === 'xray') {
    return (
      <div className="max-w-3xl mx-auto pb-2 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <button
            type="button"
            onClick={() => openAdminPage('main')}
            className="theme-surface min-h-[44px] px-3.5 rounded-xl border border-black/10 dark:border-white/15 text-black dark:text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
          >
            <BackArrowIcon className="w-4 h-4 shrink-0" />
            <span>{t.backToSettings}</span>
          </button>
        </div>

        <div className="px-1">
          <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
            {t.sectionAdmin}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-black dark:text-white flex items-center gap-2.5">
            <Shield className="w-6 h-6 shrink-0" />
            <span>{t.sectionXray}</span>
          </h1>
        </div>

        <section aria-label={t.sectionXray}>
          <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
            <div className="px-4 py-4 flex items-center justify-between gap-4 border-b border-black/10 dark:border-white/10">
              <div className="min-w-0">
                <div className="text-sm font-medium text-black dark:text-white">
                  {t.xrayEnableLabel}
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                  {t.xrayEnableDesc}
                </p>
                <div className="mt-1.5 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                  {!xrayBinaryInstalled
                    ? t.xrayStatusNotInstalled
                    : xrayRunning
                      ? `${t.xrayStatusConnected} · SOCKS5 :${xrayPorts.socks} / HTTP :${xrayPorts.http}`
                      : t.xrayStatusStopped}
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={xrayEnabled}
                aria-label={t.xrayEnableLabel}
                disabled={xrayLoading}
                onClick={() => {
                  const next = !xrayEnabled;
                  setXrayEnabled(next);
                  if (xrayConfigInput.trim()) {
                    void saveXrayConfig(next);
                  }
                }}
                className={`relative inline-flex h-8 w-14 min-h-[44px] min-w-[56px] shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-50 ${
                  xrayEnabled
                    ? 'bg-black text-white dark:bg-white dark:text-black'
                    : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                }`}
              >
                <span className="text-xs font-bold">{xrayEnabled ? 'ON' : 'OFF'}</span>
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-5">
              {!xrayBinaryInstalled && (
                <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-white/55 dark:bg-white/[0.04] backdrop-blur-none border border-black/10 dark:border-white/15">
                  <span className="text-xs text-zinc-600 dark:text-zinc-300">
                    {t.xrayStatusNotInstalled}
                  </span>
                  <button
                    type="button"
                    onClick={installXrayCore}
                    disabled={xrayLoading}
                    className="min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold whitespace-nowrap disabled:opacity-50"
                  >
                    {t.xrayInstallBtn}
                  </button>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  {t.xrayTestUrlLabel}
                </label>
                <input
                  dir="ltr"
                  type="url"
                  value={xrayTestYoutubeUrl}
                  onChange={(e) => setXrayTestYoutubeUrl(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=jNQXAC9IVRw"
                  className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                />
                <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-300">{t.xrayTestUrlDesc}</p>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  {t.xrayConfigLabel}
                </label>
                <textarea
                  dir="ltr"
                  value={xrayConfigInput}
                  onChange={(e) => setXrayConfigInput(e.target.value)}
                  placeholder={t.xrayConfigPlaceholder}
                  rows={5}
                  className="w-full px-3 py-2.5 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                />
                <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-300">{t.xrayConfigDesc}</p>
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={importXrayProfiles}
                  disabled={xrayLoading || !xrayConfigInput.trim()}
                  className="min-h-[44px] px-4 rounded-xl border border-black/15 dark:border-white/20 bg-white dark:bg-black text-black dark:text-white text-sm font-semibold whitespace-nowrap flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  <span>{t.xrayImportBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => saveXrayConfig()}
                  disabled={xrayLoading}
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm font-semibold whitespace-nowrap flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {xrayLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{t.xraySaveBtn}</span>
                </button>
                {xraySingleTesting ? (
                  <button
                    type="button"
                    onClick={cancelXrayTests}
                    className="min-h-[44px] px-4 rounded-xl border border-red-300 dark:border-red-800/70 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-sm font-semibold whitespace-nowrap flex items-center gap-1.5"
                  >
                    <X className="w-4 h-4" />
                    <span>{t.xrayCancelTestBtn}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => testXrayVpn()}
                    disabled={xrayLoading || xrayTestingAll || !xrayConfigInput.trim()}
                    className="min-h-[44px] px-4 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-black text-black dark:text-white text-sm font-semibold whitespace-nowrap disabled:opacity-50"
                  >
                    {t.xrayTestBtn}
                  </button>
                )}
              </div>

              {xrayMessage && (
                <div
                  className={`text-xs p-3 rounded-xl flex items-start gap-2 ${
                    xrayMessage.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                      : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/60'
                  }`}
                >
                  {xrayMessage.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span className="break-words min-w-0 font-mono">{xrayMessage.text}</span>
                </div>
              )}

              <div className="pt-3 border-t border-black/10 dark:border-white/10 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 tabular-nums">
                    {t.xrayProfilesTitle} ({xrayProfiles.length})
                  </div>
                  {xrayProfiles.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                        <span>{t.xrayTestConcurrencyLabel}</span>
                        <input
                          dir="ltr"
                          type="number"
                          min={1}
                          max={20}
                          value={xrayTestConcurrency}
                          disabled={xrayTestingAll}
                          onChange={(e) => updateXrayConcurrency(Number(e.target.value))}
                          className="w-16 min-h-[40px] px-2 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-center text-black dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20 disabled:opacity-50"
                        />
                      </label>
                      {xrayTestingAll ? (
                        <button
                          type="button"
                          onClick={cancelXrayTests}
                          className="min-h-[40px] px-3 rounded-xl border border-red-300 dark:border-red-800/70 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-xs font-semibold whitespace-nowrap flex items-center gap-1.5 tabular-nums"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>
                            {t.xrayCancelTestBtn}
                            {xrayTestProgress ? ` (${xrayTestProgress.done}/${xrayTestProgress.total})` : ''}
                          </span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={testAllXrayProfiles}
                          disabled={xrayTestingProfileIds.length > 0 || xraySingleTesting || xrayLoading}
                          className="min-h-[40px] px-3 rounded-xl border border-black/15 dark:border-white/20 bg-white dark:bg-black text-black dark:text-white text-xs font-semibold whitespace-nowrap flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>{t.xrayTestAllBtn}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {xrayProfiles.length === 0 ? (
                  <p className="text-xs text-zinc-600 dark:text-zinc-300 py-2">
                    {t.xrayProfilesEmpty}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {xrayProfiles.map((profile) => {
                      const isActive = profile.id === xrayActiveProfileId;
                      const isTesting = xrayTestingProfileIds.includes(profile.id);
                      return (
                        <div
                          key={profile.id}
                          className={`p-3 rounded-xl border backdrop-blur-none transition-colors ${
                            isActive
                              ? 'bg-white/70 dark:bg-white/[0.09] border-black dark:border-white'
                              : 'bg-white/45 dark:bg-white/[0.04] border-black/10 dark:border-white/15'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold text-black dark:text-white break-words">
                                {profile.name}
                              </div>
                              <div className="mt-0.5 text-[11px] font-mono text-zinc-600 dark:text-zinc-300 tabular-nums">
                                {profile.protocol.toUpperCase()} · {profile.address}
                                {isActive ? ` · ${t.xrayActiveLabel}` : ''}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {isTesting && !xrayTestingAll ? (
                                <button
                                  type="button"
                                  onClick={cancelXrayTests}
                                  className="min-h-[40px] px-3 rounded-lg border border-red-300 dark:border-red-800/70 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-xs font-semibold whitespace-nowrap flex items-center gap-1.5"
                                >
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  <span>{t.xrayCancelTestBtn}</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => testXrayVpn(profile.id)}
                                  disabled={isTesting || xrayTestingAll}
                                  className="min-h-[40px] px-3 rounded-lg border border-black/10 dark:border-white/15 bg-zinc-50 dark:bg-zinc-900 text-black dark:text-white text-xs font-semibold whitespace-nowrap flex items-center gap-1.5 disabled:opacity-50"
                                >
                                  {isTesting ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Play className="w-3.5 h-3.5" />
                                  )}
                                  <span>{t.xrayTestProfileBtn}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => activateXrayProfile(profile.id)}
                                disabled={xrayLoading || isActive}
                                className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap disabled:opacity-50 ${
                                  isActive
                                    ? 'bg-black text-white dark:bg-white dark:text-black'
                                    : 'border border-black/10 dark:border-white/15 bg-white dark:bg-black text-black dark:text-white'
                                }`}
                              >
                                {isActive ? t.xrayActiveLabel : t.xrayActivateBtn}
                              </button>
                              <button
                                type="button"
                                aria-label={t.xrayDeleteBtn}
                                onClick={() => deleteXrayProfile(profile.id)}
                                disabled={xrayLoading || isTesting}
                                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-black/10 dark:border-white/15 text-zinc-500 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {profile.lastTest && (
                            <div
                              className={`mt-2 pt-2 border-t border-black/5 dark:border-white/10 text-[11px] font-mono flex items-start gap-1.5 ${
                                profile.lastTest.ok
                                  ? 'text-emerald-700 dark:text-emerald-300'
                                  : 'text-red-700 dark:text-red-300'
                              }`}
                            >
                              {profile.lastTest.ok ? (
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                              ) : (
                                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                              )}
                              <span className="break-words min-w-0">
                                {profile.lastTest.ok
                                  ? [
                                      t.xrayTestedPass,
                                      typeof profile.lastTest.downloadedBytes === 'number'
                                        ? `${Math.max(1, Math.round(profile.lastTest.downloadedBytes / 1024))} KB`
                                        : null,
                                      typeof profile.lastTest.latencyMs === 'number'
                                        ? `${(profile.lastTest.latencyMs / 1000).toFixed(1)}s`
                                        : null,
                                      profile.lastTest.exitIp ? `IP ${profile.lastTest.exitIp}` : null,
                                      profile.lastTest.title || null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')
                                  : `${t.xrayTestedFail}: ${profile.lastTest.error || ''}`}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (isAdmin && adminPage === 'pot') {
    return (
      <div className="max-w-3xl mx-auto pb-2 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <button
            type="button"
            onClick={() => openAdminPage('main')}
            className="theme-surface min-h-[44px] px-3.5 rounded-xl border border-black/10 dark:border-white/15 text-black dark:text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
          >
            <BackArrowIcon className="w-4 h-4 shrink-0" />
            <span>{t.backToSettings}</span>
          </button>
        </div>

        <div className="px-1">
          <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
            {t.sectionAdmin}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-black dark:text-white flex items-center gap-2.5">
            <Server className="w-6 h-6 shrink-0" />
            <span>{t.sectionPotProvider}</span>
          </h1>
        </div>

        <section aria-label={t.sectionPotProvider}>
          <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
            <div className="px-4 py-4 flex items-center justify-between gap-4 border-b border-black/10 dark:border-white/10">
              <div className="min-w-0">
                <div className="text-sm font-medium text-black dark:text-white">
                  {t.potEnableLabel}
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                  {t.potEnableDesc}
                </p>
                <div className="mt-1.5 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                  {potMode === 'managed' && !potInstalled
                    ? t.potStatusNotInstalled
                    : potRunning
                      ? `${t.potStatusRunning}${potVersion ? ` v${potVersion}` : ''} · ${potMode === 'managed' ? `127.0.0.1:${potPort}` : potBaseUrl}`
                      : t.potStatusStopped}
                  {' · '}
                  {potPluginInstalled ? t.potPluginReady : t.potPluginMissing}
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={potEnabled}
                aria-label={t.potEnableLabel}
                disabled={potLoading}
                onClick={() => {
                  const next = !potEnabled;
                  setPotEnabled(next);
                  void savePotProviderConfig(next);
                }}
                className={`relative inline-flex h-8 w-14 min-h-[44px] min-w-[56px] shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-50 ${
                  potEnabled
                    ? 'bg-black text-white dark:bg-white dark:text-black'
                    : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                }`}
              >
                <span className="text-xs font-bold">{potEnabled ? 'ON' : 'OFF'}</span>
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              {potMode === 'managed' && (!potInstalled || !potPluginInstalled) && (
                <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-white/55 dark:bg-white/[0.04] backdrop-blur-none border border-black/10 dark:border-white/15">
                  <span className="text-xs text-zinc-600 dark:text-zinc-300">
                    {!potInstalled ? t.potStatusNotInstalled : t.potPluginMissing}
                  </span>
                  <button
                    type="button"
                    onClick={installPotProvider}
                    disabled={potLoading}
                    className="min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold whitespace-nowrap disabled:opacity-50"
                  >
                    {t.potInstallBtn}
                  </button>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  {t.potModeLabel}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPotMode('managed')}
                    className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold border transition-colors ${
                      potMode === 'managed'
                        ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                        : 'bg-white text-black border-black/10 dark:bg-black dark:text-white dark:border-white/15'
                    }`}
                  >
                    {t.potModeManaged}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPotMode('external')}
                    className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold border transition-colors ${
                      potMode === 'external'
                        ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                        : 'bg-white text-black border-black/10 dark:bg-black dark:text-white dark:border-white/15'
                    }`}
                  >
                    {t.potModeExternal}
                  </button>
                </div>
              </div>

              {potMode === 'managed' ? (
                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                    {t.potPortLabel}
                  </label>
                  <input
                    dir="ltr"
                    type="number"
                    min={1025}
                    max={65534}
                    value={potPort}
                    onChange={(e) => setPotPort(Number(e.target.value) || 4416)}
                    className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                    {t.potBaseUrlLabel}
                  </label>
                  <input
                    dir="ltr"
                    type="url"
                    value={potBaseUrl}
                    onChange={(e) => setPotBaseUrl(e.target.value)}
                    placeholder="http://127.0.0.1:4416"
                    className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                  />
                </div>
              )}

              <div className="pt-2 border-t border-black/10 dark:border-white/10 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Cpu className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-black dark:text-white">
                        {t.potJsRuntimeSection}
                      </div>
                      <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                        {t.potJsRuntimeDesc}
                      </p>
                      <div className="mt-1.5 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                        {denoInstalled
                          ? `${t.potDenoReady}${denoVersion ? ` v${denoVersion}` : ''}`
                          : t.potDenoMissing}
                        {' · '}
                        {`${t.potNodeReady}${nodeVersion ? ` v${nodeVersion}` : ''}`}
                      </div>
                    </div>
                  </div>

                  {!denoInstalled && (
                    <button
                      type="button"
                      onClick={installDenoRuntime}
                      disabled={installingDeno || potLoading}
                      className="min-h-[38px] px-3 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                    >
                      {installingDeno ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>{t.potInstallDenoBtn}</span>
                    </button>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                    {t.potJsRuntimeModeLabel}
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(
                      [
                        { id: 'node', label: t.potJsRuntimeNode },
                        { id: 'deno', label: t.potJsRuntimeDeno },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPotJsRuntime(opt.id)}
                        className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold border transition-colors ${
                          potJsRuntime === opt.id
                            ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                            : 'bg-white text-black border-black/10 dark:bg-black dark:text-white dark:border-white/15'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 pt-1">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-black dark:text-white">
                      {t.potEjsRemoteLabel}
                    </div>
                    <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                      {t.potEjsRemoteDesc}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={potEjsRemoteComponents}
                    aria-label={t.potEjsRemoteLabel}
                    disabled={potLoading}
                    onClick={() => {
                      const next = !potEjsRemoteComponents;
                      setPotEjsRemoteComponents(next);
                      void savePotProviderConfig(undefined, undefined, next);
                    }}
                    className={`relative inline-flex h-8 w-14 min-h-[44px] min-w-[56px] shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-50 ${
                      potEjsRemoteComponents
                        ? 'bg-black text-white dark:bg-white dark:text-black'
                        : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                    }`}
                  >
                    <span className="text-xs font-bold">{potEjsRemoteComponents ? 'ON' : 'OFF'}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => savePotProviderConfig()}
                  disabled={potLoading}
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm font-semibold whitespace-nowrap flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {potLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{t.potSaveBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={testPotProvider}
                  disabled={potLoading}
                  className="flex-1 min-h-[44px] px-4 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-black text-black dark:text-white text-sm font-semibold whitespace-nowrap disabled:opacity-50"
                >
                  {t.potTestBtn}
                </button>
              </div>

              {potMessage && (
                <div
                  className={`text-xs p-3 rounded-xl flex items-start gap-2 ${
                    potMessage.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                      : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/60'
                  }`}
                >
                  {potMessage.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span className="break-words min-w-0 font-mono">{potMessage.text}</span>
                </div>
              )}
            </div>

            <div className="h-px bg-black/10 dark:bg-white/10" />

            {/* Moved YouTube Cookies section (PO Token field removed) */}
            <div className="p-4 sm:p-5 space-y-4">
              <div className="flex items-start gap-3">
                <KeyRound className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-black dark:text-white">
                    {t.youtubeCookiesSection}
                  </h2>
                  <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                    {t.youtubeCookiesDesc}
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  {t.youtubeCookiesLabel}
                </label>
                <textarea
                  dir="ltr"
                  value={youtubeCookies}
                  onChange={(e) => setYoutubeCookies(e.target.value)}
                  placeholder={t.youtubeCookiesPlaceholder}
                  rows={5}
                  className="w-full px-3 py-2.5 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                />
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={saveYouTubeAuth}
                  disabled={youtubeLoading}
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm font-semibold whitespace-nowrap flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {youtubeLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{t.youtubeSaveCookiesBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={testYouTubeAuth}
                  disabled={youtubeLoading}
                  className="flex-1 min-h-[44px] px-4 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-black text-black dark:text-white text-sm font-semibold whitespace-nowrap disabled:opacity-50"
                >
                  {t.youtubeTestBtn}
                </button>
              </div>

              {youtubeMessage && (
                <div
                  className={`text-xs p-3 rounded-xl flex items-start gap-2 ${
                    youtubeMessage.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                      : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/60'
                  }`}
                >
                  {youtubeMessage.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span className="break-words min-w-0">{youtubeMessage.text}</span>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (isAdmin && adminPage === 'engine') {
    const engineModes: Array<{ id: YouTubeEngineMode; label: string }> = [
      { id: 'auto', label: t.youtubeEngineModeAuto },
      { id: 'youtubei', label: t.youtubeEngineModeYoutubei },
      { id: 'yt-dlp', label: t.youtubeEngineModeYtDlp },
      { id: 'ytdl-core', label: t.youtubeEngineModeYtdlCore },
    ];
    const primaryEngines: Array<{ id: YouTubeAutoPrimary; label: string }> = [
      { id: 'youtubei', label: 'youtubei.js' },
      { id: 'yt-dlp', label: 'yt-dlp' },
    ];
    const youtubeiClients: Array<{ id: YoutubeiClientPref; label: string }> = [
      { id: 'AUTO', label: t.youtubeEngineClientAuto },
      { id: 'TV', label: 'TV' },
      { id: 'MWEB', label: 'MWEB' },
      { id: 'ANDROID_VR', label: 'ANDROID_VR' },
      { id: 'ANDROID', label: 'ANDROID' },
      { id: 'IOS', label: 'IOS' },
      { id: 'WEB', label: 'WEB' },
      { id: 'WEB_EMBEDDED', label: 'WEB_EMBEDDED' },
    ];

    return (
      <div className="max-w-3xl mx-auto pb-2 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <button
            type="button"
            onClick={() => openAdminPage('main')}
            className="theme-surface min-h-[44px] px-3.5 rounded-xl border border-black/10 dark:border-white/15 text-black dark:text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
          >
            <BackArrowIcon className="w-4 h-4 shrink-0" />
            <span>{t.backToSettings}</span>
          </button>
        </div>

        <div className="px-1">
          <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">{t.sectionAdmin}</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-black dark:text-white flex items-center gap-2.5">
            <SlidersHorizontal className="w-6 h-6 shrink-0" />
            <span>{t.sectionYoutubeEngine}</span>
          </h1>
          <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-1">{t.youtubeEngineDesc}</p>
        </div>

        <section aria-label={t.sectionYoutubeEngine}>
          <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
            <div className="px-4 py-3.5 border-b border-black/10 dark:border-white/10 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
              <span>youtubei.js: {t.statsActive}</span>
              <span>yt-dlp: {ytDlpAvailable ? t.statsActive : t.statsInactive}</span>
              <span>Xray: {xrayRunning ? t.statsActive : t.statsInactive}</span>
              <span>POT: {potRunning ? t.statsActive : t.statsInactive}</span>
              <span>Cookies: {youtubeCookies.trim() ? t.statsConfigured : t.statsNotConfigured}</span>
            </div>

            <div className="p-4 sm:p-5 space-y-5">
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-2">
                  {t.youtubeEngineModeLabel}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {engineModes.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setYtEngineMode(opt.id)}
                      className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold border transition-colors ${
                        ytEngineMode === opt.id
                          ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                          : 'bg-white text-black border-black/10 dark:bg-black dark:text-white dark:border-white/15'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {ytEngineMode === 'auto' && (
                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-2">
                    {t.youtubeEnginePrimaryLabel}
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {primaryEngines.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setYtPrimaryInAuto(opt.id)}
                        className={`min-h-[44px] px-3 rounded-xl text-xs font-mono font-semibold border transition-colors ${
                          ytPrimaryInAuto === opt.id
                            ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                            : 'bg-white text-black border-black/10 dark:bg-black dark:text-white dark:border-white/15'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(ytEngineMode === 'auto' || ytEngineMode === 'youtubei') && (
                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
                    {t.youtubeEngineClientLabel}
                  </label>
                  <p className="text-xs text-zinc-600 dark:text-zinc-300 mb-2">
                    {t.youtubeEngineClientDesc}
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {youtubeiClients.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setYtYoutubeiClient(opt.id)}
                        className={`min-h-[42px] px-2.5 rounded-xl text-xs font-mono font-semibold border transition-colors truncate ${
                          ytYoutubeiClient === opt.id
                            ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                            : 'bg-white text-black border-black/10 dark:bg-black dark:text-white dark:border-white/15'
                        }`}
                        title={opt.label}
                      >
                        {opt.id === 'AUTO' ? opt.label : opt.id}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {ytEngineMode === 'auto' && (
                <div className="flex items-center justify-between gap-4 pt-1 border-t border-black/10 dark:border-white/10">
                  <div className="min-w-0 pt-3">
                    <div className="text-xs font-medium text-black dark:text-white">
                      {t.youtubeEngineBotFallbackLabel}
                    </div>
                    <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                      {t.youtubeEngineBotFallbackDesc}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={ytAllowBotFallback}
                    aria-label={t.youtubeEngineBotFallbackLabel}
                    disabled={ytEngineLoading}
                    onClick={() => {
                      const next = !ytAllowBotFallback;
                      setYtAllowBotFallback(next);
                      void saveYoutubeEngineConfig({ allowBotFallback: next });
                    }}
                    className={`mt-3 relative inline-flex h-8 w-14 min-h-[44px] min-w-[56px] shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-50 ${
                      ytAllowBotFallback
                        ? 'bg-black text-white dark:bg-white dark:text-black'
                        : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                    }`}
                  >
                    <span className="text-xs font-bold">{ytAllowBotFallback ? 'ON' : 'OFF'}</span>
                  </button>
                </div>
              )}

              <div className="pt-2 border-t border-black/10 dark:border-white/10">
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  {t.youtubeEngineTestUrlLabel}
                </label>
                <input
                  dir="ltr"
                  type="url"
                  value={ytEngineTestUrl}
                  onChange={(e) => setYtEngineTestUrl(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=jNQXAC9IVRw"
                  className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-500 dark:placeholder-zinc-300/75 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                />
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => saveYoutubeEngineConfig()}
                  disabled={ytEngineLoading || ytEngineTesting}
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm font-semibold whitespace-nowrap flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {ytEngineLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{t.youtubeEngineSaveBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={testYoutubeEngineConfig}
                  disabled={ytEngineLoading || ytEngineTesting}
                  className="flex-1 min-h-[44px] px-4 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-black text-black dark:text-white text-sm font-semibold whitespace-nowrap flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {ytEngineTesting && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{t.youtubeEngineTestBtn}</span>
                </button>
              </div>

              {ytEngineMessage && (
                <div
                  className={`text-xs p-3 rounded-xl flex items-start gap-2 ${
                    ytEngineMessage.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                      : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/60'
                  }`}
                >
                  {ytEngineMessage.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span className="break-words min-w-0 font-mono">{ytEngineMessage.text}</span>
                </div>
              )}

              {ytEngineTestResult && (
                <div className="p-3.5 rounded-xl bg-white/55 dark:bg-white/[0.04] border border-black/10 dark:border-white/15 space-y-1.5 text-xs">
                  {ytEngineTestResult.title && (
                    <div className="font-semibold text-black dark:text-white truncate" dir="auto">
                      {ytEngineTestResult.title}
                    </div>
                  )}
                  <div className="font-mono text-zinc-600 dark:text-zinc-300 flex flex-wrap gap-x-3 gap-y-1">
                    {ytEngineTestResult.engineUsed && (
                      <span>
                        {t.youtubeEngineUsedLabel}: {ytEngineTestResult.engineUsed}
                      </span>
                    )}
                    {ytEngineTestResult.clientUsed && (
                      <span>
                        {t.youtubeEngineClientUsedLabel}: {ytEngineTestResult.clientUsed}
                      </span>
                    )}
                    {typeof ytEngineTestResult.latencyMs === 'number' && (
                      <span>{ytEngineTestResult.latencyMs}ms</span>
                    )}
                  </div>
                  {ytEngineTestResult.qualities && ytEngineTestResult.qualities.length > 0 && (
                    <div className="font-mono text-zinc-600 dark:text-zinc-300">
                      {t.youtubeEngineQualitiesLabel}: {ytEngineTestResult.qualities.join(', ')}
                    </div>
                  )}
                  {ytEngineTestResult.fallbackReason && (
                    <div className="font-mono text-amber-600 dark:text-amber-400 break-words">
                      {ytEngineTestResult.fallbackReason}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (isAdmin && adminPage === 'telegram') {
    const connected = Boolean(tgStatus?.signedIn);
    const statusLabel = connected ? t.telegramConnected : t.telegramNotConnected;

    return (
      <div className="max-w-3xl mx-auto pb-2 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <button
            type="button"
            onClick={() => openAdminPage('main')}
            className="theme-surface min-h-[44px] px-3.5 rounded-xl border border-black/10 dark:border-white/15 text-black dark:text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
          >
            <BackArrowIcon className="w-4 h-4 shrink-0" />
            <span>{t.backToSettings}</span>
          </button>
        </div>

        <div className="px-1">
          <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">{t.sectionAdmin}</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-black dark:text-white flex items-center gap-2.5">
            <Send className="w-6 h-6 shrink-0" />
            <span>{t.sectionTelegram}</span>
          </h1>
        </div>

        <section aria-label={t.sectionTelegram}>
          <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
            <div className="px-4 py-4 flex items-center justify-between gap-4 border-b border-black/10 dark:border-white/10">
              <div className="min-w-0">
                <div className="text-sm font-medium text-black dark:text-white">{t.telegramEnableLabel}</div>
                <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">{t.telegramEnableDesc}</p>
                <div className="mt-1.5 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                  {statusLabel}
                  {connected && tgStatus?.account ? ` · ${tgStatus.account}` : ''}
                  {tgChannel ? ` · ${tgChannel}` : ''}
                </div>
                {tgStatus?.uploadsActive ? (
                  <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">{t.telegramDisklessActive}</p>
                ) : tgStatus?.needsChannel ? (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{t.telegramNeedsChannel}</p>
                ) : connected ? (
                  <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">{t.telegramDisklessInactiveHint}</p>
                ) : null}
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={tgEnabled}
                aria-label={t.telegramEnableLabel}
                disabled={tgLoading}
                onClick={() => {
                  const next = !tgEnabled;
                  setTgEnabled(next);
                  void saveTelegramSettings({ enabled: next });
                }}
                className={`relative inline-flex h-8 w-14 min-h-[44px] min-w-[56px] shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-50 ${
                  tgEnabled
                    ? 'bg-black text-white dark:bg-white dark:text-black'
                    : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                }`}
              >
                <span className="text-xs font-bold">{tgEnabled ? 'ON' : 'OFF'}</span>
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-black dark:text-white">{t.telegramUploadLabel}</div>
                  <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">{t.telegramUploadDesc}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={tgUploadEnabled}
                  aria-label={t.telegramUploadLabel}
                  disabled={tgLoading}
                  onClick={() => {
                    const next = !tgUploadEnabled;
                    setTgUploadEnabled(next);
                    void saveTelegramSettings({ uploadEnabled: next });
                  }}
                  className={`relative inline-flex h-8 w-14 min-h-[44px] min-w-[56px] shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-50 ${
                    tgUploadEnabled
                      ? 'bg-black text-white dark:bg-white dark:text-black'
                      : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                  }`}
                >
                  <span className="text-xs font-bold">{tgUploadEnabled ? 'ON' : 'OFF'}</span>
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  {t.telegramModeLabel}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setTgMode('user')}
                    className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold border transition-colors ${
                      tgMode === 'user'
                        ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                        : 'bg-white text-black border-black/10 dark:bg-black dark:text-white dark:border-white/15'
                    }`}
                  >
                    {t.telegramModeUser}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTgMode('bot')}
                    className={`min-h-[44px] px-3 rounded-xl text-xs font-semibold border transition-colors ${
                      tgMode === 'bot'
                        ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                        : 'bg-white text-black border-black/10 dark:bg-black dark:text-white dark:border-white/15'
                    }`}
                  >
                    {t.telegramModeBot}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                    {t.telegramApiIdLabel}
                  </label>
                  <input
                    dir="ltr"
                    type="number"
                    value={tgApiId}
                    onChange={(e) => setTgApiId(e.target.value)}
                    placeholder="12345678"
                    className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-500 dark:placeholder-zinc-300/75 tabular-nums focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                    {t.telegramApiHashLabel}
                  </label>
                  <input
                    dir="ltr"
                    type="password"
                    value={tgApiHash}
                    onChange={(e) => setTgApiHash(e.target.value)}
                    placeholder={tgStatus?.hasApiHash ? tgStatus.apiHashMasked : '0123456789abcdef0123456789abcdef'}
                    autoComplete="new-password"
                    className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-500 dark:placeholder-zinc-300/75 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                  />
                </div>
              </div>
              <p className="text-[11px] text-zinc-600 dark:text-zinc-300">{t.telegramApiIdDesc}</p>

              {tgMode === 'bot' && (
                <div>
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                    {t.telegramBotTokenLabel}
                  </label>
                  <input
                    dir="ltr"
                    type="password"
                    value={tgBotToken}
                    onChange={(e) => setTgBotToken(e.target.value)}
                    placeholder={tgStatus?.hasBotToken ? '••••••••••••' : '123456789:AA...'}
                    autoComplete="new-password"
                    className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-500 dark:placeholder-zinc-300/75 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  {t.telegramChannelLabel}
                </label>
                <input
                  dir="ltr"
                  type="text"
                  value={tgChannel}
                  onChange={(e) => setTgChannel(e.target.value)}
                  placeholder={t.telegramChannelPlaceholder}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-500 dark:placeholder-zinc-300/75 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                />
              </div>

              <p className="text-[11px] text-zinc-600 dark:text-zinc-300">{t.telegramSecretsHint}</p>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => saveTelegramSettings()}
                  disabled={tgLoading}
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm font-semibold whitespace-nowrap flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {tgLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{t.telegramSaveBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={testTelegramChannel}
                  disabled={tgLoading}
                  className="flex-1 min-h-[44px] px-4 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-black text-black dark:text-white text-sm font-semibold whitespace-nowrap disabled:opacity-50"
                >
                  {t.telegramTestBtn}
                </button>
              </div>

              {tgMessage && (
                <div
                  className={`text-xs p-3 rounded-xl flex items-start gap-2 ${
                    tgMessage.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                      : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/60'
                  }`}
                >
                  {tgMessage.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span className="break-words min-w-0 font-mono">{tgMessage.text}</span>
                </div>
              )}
            </div>

            {tgMode === 'user' && (
              <>
                <div className="h-px bg-black/10 dark:bg-white/10" />
                <div className="p-4 sm:p-5 space-y-4">
                  <div className="flex items-start gap-3">
                    <Smartphone className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-black dark:text-white">{t.telegramAccountLabel}</h2>
                      <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                        {statusLabel}
                        {tgStatus?.account ? ` · ${tgStatus.account}` : ''}
                      </p>
                    </div>
                  </div>

                  {!connected && (
                    <>
                      <div>
                        <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                          {t.telegramPhoneLabel}
                        </label>
                        <input
                          dir="ltr"
                          type="tel"
                          value={tgPhone}
                          onChange={(e) => setTgPhone(e.target.value)}
                          placeholder={t.telegramPhonePlaceholder}
                          autoComplete="tel"
                          className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-500 dark:placeholder-zinc-300/75 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                        />
                      </div>

                      <button
                        type="button"
                        onClick={sendTelegramCode}
                        disabled={tgLoading}
                        className="w-full min-h-[44px] px-4 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-black text-black dark:text-white text-sm font-semibold disabled:opacity-50"
                      >
                        {t.telegramSendCodeBtn}
                      </button>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                            {t.telegramCodeLabel}
                          </label>
                          <input
                            dir="ltr"
                            type="text"
                            inputMode="numeric"
                            value={tgCode}
                            onChange={(e) => setTgCode(e.target.value)}
                            placeholder={t.telegramCodePlaceholder}
                            autoComplete="one-time-code"
                            className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-500 dark:placeholder-zinc-300/75 tabular-nums focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                            {t.telegramPasswordLabel}
                          </label>
                          <input
                            dir="ltr"
                            type="password"
                            value={tgPassword}
                            onChange={(e) => setTgPassword(e.target.value)}
                            placeholder={t.telegramPasswordPlaceholder}
                            autoComplete="current-password"
                            className={`w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border font-mono text-xs text-black dark:text-white placeholder-zinc-500 dark:placeholder-zinc-300/75 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20 ${
                              tgNeedsPassword
                                ? 'border-red-400 dark:border-red-700'
                                : 'border-black/10 dark:border-white/15'
                            }`}
                          />
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={signInTelegram}
                        disabled={tgLoading}
                        className="w-full min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        {tgLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                        <span>{t.telegramSignInBtn}</span>
                      </button>
                    </>
                  )}

                  {connected && (
                    <button
                      type="button"
                      onClick={disconnectTelegram}
                      disabled={tgLoading}
                      className="w-full min-h-[44px] px-4 rounded-xl border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 text-sm font-semibold disabled:opacity-50"
                    >
                      {t.telegramLogoutBtn}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </section>

        {/* Stored files inventory */}
        <section aria-label={t.telegramStorageTitle}>
          <div className="px-4 pb-2 flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
              {t.telegramStorageTitle}
            </h2>
            {tgFiles.length > 0 && (
              <div className="hidden sm:flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => scrollTgFiles('prev')}
                  aria-label={t.previousPage}
                  className="w-7 h-7 rounded-lg border border-black/10 dark:border-white/15 bg-white/60 dark:bg-white/[0.05] text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white hover:border-black/25 dark:hover:border-white/30 flex items-center justify-center transition cursor-pointer active:scale-95"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => scrollTgFiles('next')}
                  aria-label={t.nextPage}
                  className="w-7 h-7 rounded-lg border border-black/10 dark:border-white/15 bg-white/60 dark:bg-white/[0.05] text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white hover:border-black/25 dark:hover:border-white/30 flex items-center justify-center transition cursor-pointer active:scale-95"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
          <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
            <div className="p-4 sm:p-5 space-y-3">
              <p className="text-xs text-zinc-600 dark:text-zinc-300">{t.telegramStorageDesc}</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                <span>
                  {tgFileCount} {t.telegramFilesCount}
                </span>
                <span>{formatBytes(tgTotalBytes)}</span>
              </div>

              {tgFiles.length === 0 ? (
                <p className="text-xs text-zinc-600 dark:text-zinc-300">{t.telegramNoFiles}</p>
              ) : (
                <ul
                  ref={tgFilesScrollRef}
                  className="-mx-4 sm:-mx-5 px-4 sm:px-5 py-1 flex items-stretch gap-2.5 overflow-x-auto no-scrollbar snap-x snap-mandatory scroll-smooth"
                >
                  {tgFiles.map((file) => (
                    <li
                      key={file.id}
                      className="shrink-0 snap-start w-[225px] sm:w-[245px] rounded-xl border border-black/10 dark:border-white/15 bg-white/55 dark:bg-white/[0.04] p-3 flex flex-col justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <span
                          className="block text-xs font-semibold text-black dark:text-white line-clamp-2 leading-snug"
                          dir="auto"
                        >
                          {file.title || file.file_name || file.id}
                        </span>
                        <span className="block text-[11px] text-zinc-600 dark:text-zinc-300 truncate font-mono tabular-nums">
                          {formatBytes(file.size_bytes)}
                          {file.user_email ? ` · ${file.user_email}` : ''}
                        </span>
                      </div>
                      <a
                        href={`${apiBase}/api/download/${encodeURIComponent(file.id)}`}
                        className="w-full min-h-[36px] px-3 rounded-lg border border-black/10 dark:border-white/15 bg-white/70 dark:bg-white/[0.05] text-[11px] font-semibold inline-flex items-center justify-center text-black dark:text-white hover:bg-black/5 dark:hover:bg-white/10 transition whitespace-nowrap"
                      >
                        {t.telegramOpenFileBtn}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>

        {/* Server disk / cache purge */}
        <section aria-label={t.cachePurgeTitle}>
          <h2 className="px-4 pb-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
            {t.cachePurgeTitle}
          </h2>
          <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
            <div className="px-4 py-4 flex items-start gap-3 border-b border-black/10 dark:border-white/10">
              <HardDrive className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-black dark:text-white">{t.cachePurgeTitle}</h3>
                <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">{t.cachePurgeDesc}</p>
              </div>
            </div>
            <div className="p-4 sm:p-5 space-y-3">
              <button
                type="button"
                onClick={() => void purgeServerCache()}
                disabled={cachePurgeBusy}
                className="w-full min-h-[44px] px-4 rounded-xl border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {cachePurgeBusy ? (
                  <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                ) : (
                  <Trash2 className="w-4 h-4 shrink-0" />
                )}
                <span>{t.cachePurgeBtn}</span>
              </button>
              {cachePurgeMessage && (
                <p
                  className={`text-xs ${
                    cachePurgeMessage.type === 'success'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {cachePurgeMessage.text}
                </p>
              )}
            </div>
          </div>
        </section>

        {/* Database backup */}
        <section aria-label={t.dbBackupSection}>
          <h2 className="px-4 pb-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
            {t.dbBackupSection}
          </h2>
          <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
            <div className="px-4 py-4 flex items-start gap-3 border-b border-black/10 dark:border-white/10">
              <Database className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-black dark:text-white">{t.dbBackupSection}</h3>
                <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">{t.dbBackupDesc}</p>
              </div>
            </div>
            <div className="p-4 sm:p-5 space-y-4">
              {dbStats && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { label: t.dbBackupUsers, value: dbStats.users },
                    { label: t.dbBackupHistory, value: dbStats.history },
                    { label: t.dbBackupTelegram, value: dbStats.telegramFiles },
                    { label: t.dbBackupSize, value: formatBytes(dbStats.sizeBytes) },
                  ].map((stat) => (
                    <div
                      key={stat.label}
                      className="rounded-xl bg-white/50 dark:bg-white/[0.04] backdrop-blur-none border border-black/10 dark:border-white/15 px-3 py-2.5"
                    >
                      <div className="text-[11px] text-zinc-600 dark:text-zinc-300 truncate">{stat.label}</div>
                      <div className="text-sm font-semibold text-black dark:text-white font-mono tabular-nums mt-0.5">
                        {stat.value}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <a
                  href={`${apiBase}/api/admin/db/backup`}
                  download
                  className="w-full min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>{t.dbBackupBtn}</span>
                </a>
                <button
                  type="button"
                  onClick={() => void createDbBackupOnServer()}
                  disabled={dbBackupBusy}
                  className="w-full min-h-[44px] px-4 rounded-xl bg-white dark:bg-black border border-black/15 dark:border-white/20 text-black dark:text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <Database className="w-4 h-4 shrink-0" />
                  <span>{dbBackupBusy ? '...' : t.dbBackupCreateBtn}</span>
                </button>
                <label className="w-full min-h-[44px] px-4 rounded-xl bg-white dark:bg-black border border-black/15 dark:border-white/20 text-black dark:text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer hover:bg-zinc-100 dark:hover:bg-zinc-900 transition-colors">
                  <Upload className="w-4 h-4 shrink-0" />
                  <span>{dbBackupBusy ? '...' : t.dbBackupRestoreBtn}</span>
                  <input
                    type="file"
                    accept=".db"
                    className="hidden"
                    disabled={dbBackupBusy}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        void restoreDbBackup(file);
                        e.target.value = '';
                      }
                    }}
                  />
                </label>
              </div>

              {dbBackupMessage && (
                <p className="text-xs text-zinc-600 dark:text-zinc-300">{dbBackupMessage}</p>
              )}

              <div>
                <div className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-300 mb-1.5">
                  {t.dbBackupServerTitle}
                </div>
                {dbBackups.length === 0 ? (
                  <p className="text-xs text-zinc-600 dark:text-zinc-300">{t.dbBackupEmpty}</p>
                ) : (
                  <ul className="space-y-1">
                    {dbBackups.slice(0, 8).map((item) => (
                      <li key={item.fileName}>
                        <a
                          href={`${apiBase}/api/admin/db/backups/${encodeURIComponent(item.fileName)}`}
                          className="flex items-center gap-2 rounded-lg px-3 py-2 bg-white/50 dark:bg-white/[0.04] backdrop-blur-none border border-black/10 dark:border-white/15 text-xs hover:bg-white/70 dark:hover:bg-white/[0.08] transition-colors"
                        >
                          <Download className="w-3.5 h-3.5 shrink-0 text-zinc-500" />
                          <span className="font-mono truncate flex-1 text-black dark:text-white">
                            {item.fileName}
                          </span>
                          <span className="text-zinc-600 dark:text-zinc-300 tabular-nums shrink-0">
                            {formatBytes(item.sizeBytes)}
                          </span>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* Auto-backup to Telegram channel */}
            <div className="h-px bg-black/10 dark:bg-white/10" />
            <div className="p-4 sm:p-5 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3 min-w-0">
                  <Send className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <h4 className="text-sm font-semibold text-black dark:text-white">{t.dbTgTitle}</h4>
                    <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">{t.dbTgDesc}</p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={dbTgEnabled}
                  aria-label={t.dbTgEnableLabel}
                  disabled={dbTgBusy || dbTgSending}
                  onClick={() => {
                    const next = !dbTgEnabled;
                    setDbTgEnabled(next);
                    void saveDbTelegramBackup({ enabled: next });
                  }}
                  className={`relative inline-flex h-8 w-14 min-h-[44px] min-w-[56px] shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-50 ${
                    dbTgEnabled
                      ? 'bg-black text-white dark:bg-white dark:text-black'
                      : 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                  }`}
                >
                  <span className="text-xs font-bold">{dbTgEnabled ? 'ON' : 'OFF'}</span>
                </button>
              </div>

              {!dbTgConfigured && (
                <div className="text-xs p-3 rounded-xl flex items-start gap-2 bg-amber-50 dark:bg-amber-950/35 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{t.dbTgNotConnectedWarn}</span>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    {t.dbTgChannelLabel}
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {tgChannel && tgChannel.trim() !== dbTgChannel.trim() && (
                      <button
                        type="button"
                        onClick={() => setDbTgChannel(tgChannel.trim())}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-black/5 dark:bg-white/10 text-zinc-700 dark:text-zinc-200 hover:bg-black/10 dark:hover:bg-white/15 transition-colors"
                      >
                        {t.dbTgUseStorageChannelBtn}
                      </button>
                    )}
                    {tgMode === 'user' && Boolean(tgStatus?.signedIn) && (
                      <button
                        type="button"
                        onClick={() => void loadDbTelegramChats()}
                        disabled={dbTgChatsLoading}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-black/5 dark:bg-white/10 text-zinc-700 dark:text-zinc-200 hover:bg-black/10 dark:hover:bg-white/15 transition-colors inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        {dbTgChatsLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                        <span>{t.dbTgPickChannelBtn}</span>
                      </button>
                    )}
                  </div>
                </div>
                <input
                  dir="ltr"
                  type="text"
                  value={dbTgChannel}
                  onChange={(e) => setDbTgChannel(e.target.value)}
                  placeholder={t.dbTgChannelPlaceholder}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 font-mono text-xs text-black dark:text-white placeholder-zinc-500 dark:placeholder-zinc-300/75 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                />

                {dbTgShowChats && dbTgChats.length > 0 && (
                  <div className="max-h-44 overflow-y-auto rounded-xl border border-black/10 dark:border-white/15 bg-white/80 dark:bg-black/60 divide-y divide-black/10 dark:divide-white/10">
                    {dbTgChats.map((chat) => {
                      const targetValue = chat.username ? `@${chat.username}` : chat.id;
                      const selected = dbTgChannel.trim() === targetValue;
                      return (
                        <button
                          key={chat.id}
                          type="button"
                          onClick={() => {
                            setDbTgChannel(targetValue);
                            setDbTgShowChats(false);
                          }}
                          className="w-full px-3 py-2 text-start flex items-center justify-between gap-2 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-black dark:text-white truncate">
                              {chat.title || targetValue}
                            </div>
                            <div className="text-[11px] font-mono text-zinc-600 dark:text-zinc-300 truncate">
                              {targetValue}
                            </div>
                          </div>
                          {selected && <Check className="w-3.5 h-3.5 shrink-0 text-emerald-500" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void saveDbTelegramBackup()}
                  disabled={dbTgBusy || dbTgSending}
                  className="w-full min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {dbTgBusy && <Loader2 className="w-4 h-4 shrink-0 animate-spin" />}
                  <span>{t.dbTgSaveBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void sendDbBackupNowToTelegram()}
                  disabled={dbTgSending || dbTgBusy || !dbTgConfigured || !dbTgChannel.trim()}
                  className="w-full min-h-[44px] px-4 rounded-xl bg-white dark:bg-black border border-black/15 dark:border-white/20 text-black dark:text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {dbTgSending ? (
                    <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4 shrink-0" />
                  )}
                  <span>{t.dbTgSendNowBtn}</span>
                </button>
              </div>

              <div className="rounded-xl bg-white/50 dark:bg-white/[0.04] border border-black/10 dark:border-white/15 px-3 py-2.5 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-zinc-600 dark:text-zinc-300">{t.dbTgLastSentLabel}</span>
                  {dbTgLastSentAt ? (
                    <span className="font-mono tabular-nums text-black dark:text-white">
                      {new Date(dbTgLastSentAt).toLocaleString()}
                      {dbTgLastSizeBytes ? ` · ${formatBytes(dbTgLastSizeBytes)}` : ''}
                    </span>
                  ) : (
                    <span className="text-zinc-600 dark:text-zinc-300">{t.dbTgNeverSent}</span>
                  )}
                </div>
                {dbTgLastFileName && (
                  <div className="text-[11px] font-mono text-zinc-600 dark:text-zinc-300 truncate" dir="ltr">
                    {dbTgLastFileName}
                  </div>
                )}
                {dbTgLastError && !dbTgFeedback && (
                  <p className="text-[11px] font-mono text-red-600 dark:text-red-400 break-words">
                    {dbTgLastError}
                  </p>
                )}
              </div>

              {dbTgFeedback && (
                <div
                  className={`text-xs p-3 rounded-xl flex items-start gap-2 ${
                    dbTgFeedback.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                      : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/60'
                  }`}
                >
                  {dbTgFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span className="break-words min-w-0 font-mono">{dbTgFeedback.text}</span>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (isAdmin && adminPage === 'stats') {
    return (
      <AdminStatsView
        t={t}
        stats={adminStats}
        loading={adminStatsLoading}
        error={adminStatsError}
        onBack={() => openAdminPage('main')}
        onRefresh={() => void fetchAdminStats()}
      />
    );
  }

  if (isAdmin && adminPage === 'announcements') {
    return (
      <div className="max-w-3xl mx-auto pb-2 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <button
            type="button"
            onClick={() => openAdminPage('main')}
            className="theme-surface min-h-[44px] px-3.5 rounded-xl border border-black/10 dark:border-white/15 text-black dark:text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
          >
            <BackArrowIcon className="w-4 h-4 shrink-0" />
            <span>{t.backToSettings}</span>
          </button>
        </div>

        <div className="px-1">
          <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">{t.sectionAdmin}</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-black dark:text-white flex items-center gap-2.5">
            <Megaphone className="w-6 h-6 shrink-0" />
            <span>{t.adminAnnouncementsSection}</span>
          </h1>
          <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-1">{t.adminAnnouncementsDesc}</p>
        </div>

        <section aria-label={t.adminAnnouncementsSection}>
          <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 p-4 space-y-4 transition-colors duration-300">
            <div className="space-y-1.5">
              <label
                htmlFor="admin-announcement-title"
                className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300"
              >
                {t.announcementTitleLabel}
              </label>
              <input
                id="admin-announcement-title"
                type="text"
                maxLength={160}
                value={announcementTitle}
                onChange={(e) => setAnnouncementTitle(e.target.value)}
                placeholder={t.announcementTitlePlaceholder}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-white dark:bg-black border border-black/15 dark:border-white/20 text-sm text-black dark:text-white placeholder:text-zinc-500 dark:placeholder:text-zinc-300/75 outline-none focus:border-black dark:focus:border-white"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="admin-announcement-body"
                className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300"
              >
                {t.announcementBodyLabel}
              </label>
              <textarea
                id="admin-announcement-body"
                rows={4}
                maxLength={2000}
                value={announcementBody}
                onChange={(e) => setAnnouncementBody(e.target.value)}
                placeholder={t.announcementBodyPlaceholder}
                className="w-full p-3.5 rounded-xl bg-white dark:bg-black border border-black/15 dark:border-white/20 text-sm text-black dark:text-white placeholder:text-zinc-500 dark:placeholder:text-zinc-300/75 outline-none focus:border-black dark:focus:border-white resize-y"
              />
            </div>

            <button
              type="button"
              onClick={() => void handlePublishAnnouncement()}
              disabled={announcementBusy || !announcementBody.trim()}
              className="w-full min-h-[46px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {announcementBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Megaphone className="w-4 h-4" />
              )}
              <span>{t.announcementPublishBtn}</span>
            </button>

            {announcementMessage && (
              <div
                className={`rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2 ${
                  announcementMessage.type === 'success'
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                    : 'bg-red-500/10 text-red-700 dark:text-red-300 border border-red-500/25'
                }`}
              >
                {announcementMessage.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                <span className="break-words min-w-0">{announcementMessage.text}</span>
              </div>
            )}
          </div>
        </section>

        <section aria-label={t.announcementsTitle}>
          <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
            {announcements.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-zinc-600 dark:text-zinc-300">
                {t.announcementEmptyAdmin}
              </div>
            ) : (
              <div className="divide-y divide-black/10 dark:divide-white/10">
                {announcements.map((item) => (
                  <div key={item.id} className="p-4 flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-sm font-semibold text-black dark:text-white truncate">
                        {item.title || t.announcementsTitle}
                      </div>
                      <p className="text-xs text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap break-words leading-relaxed">
                        {item.body}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteAnnouncement(item.id)}
                      disabled={announcementBusy}
                      aria-label={t.announcementDeleteBtn}
                      className="min-h-[36px] px-3 rounded-lg border border-red-500/25 text-red-600 dark:text-red-400 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-red-500/10 transition shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{t.announcementDeleteBtn}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto pb-2 space-y-6">
      <div className="px-1">
        <h1 className="text-2xl font-bold tracking-tight text-black dark:text-white">
          {t.settingsTitle}
        </h1>
      </div>

      {/* Section 1: Telegram-style Account */}
      <section aria-labelledby="settings-account">
        <h2
          id="settings-account"
          className="px-4 pb-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300"
        >
          {t.sectionAccount}
        </h2>
        <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
          <div className="p-4 flex items-center gap-4">
            <div className="relative w-12 h-12 rounded-full bg-black text-white dark:bg-white dark:text-black flex items-center justify-center shrink-0 font-bold text-lg overflow-hidden ring-2 ring-black/10 dark:ring-white/20 shadow-sm">
              {user?.telegramAvatarUrl && !settingsAvatarFailed ? (
                <img
                  src={`${apiBase}${user.telegramAvatarUrl}`}
                  alt={user.displayName}
                  onError={() => setSettingsAvatarFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : user ? (
                user.displayName.charAt(0).toUpperCase()
              ) : (
                <User className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-base font-semibold text-black dark:text-white truncate flex items-center gap-2" dir="auto">
                <span className="truncate">{user ? user.displayName : t.guestName}</span>
                {user?.telegramId && (
                  <span
                    dir="ltr"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-500/12 text-sky-600 dark:text-sky-300 border border-sky-500/20 backdrop-blur-md shrink-0"
                  >
                    <Send className="w-2.5 h-2.5" />
                    <span className="max-w-[110px] truncate">{user.telegramId}</span>
                  </span>
                )}
              </div>
              <div className="text-xs text-zinc-600 dark:text-zinc-300 truncate mt-0.5">
                {user ? `${t.signedInAs} · ${user.email}` : t.guestSubtitle}
              </div>
            </div>
            {user && !editingName && (
              <button
                type="button"
                onClick={startEditingName}
                aria-label={t.editDisplayName}
                title={t.editDisplayName}
                className="min-h-[44px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-black text-black dark:text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition whitespace-nowrap shrink-0"
              >
                <Pencil className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">{t.editDisplayName}</span>
              </button>
            )}
          </div>

          {user && editingName && (
            <>
              <div className="h-px bg-black/10 dark:bg-white/10 ms-16" />
              <form onSubmit={submitNameChange} className="p-4 space-y-2.5 bg-black/[0.02] dark:bg-white/[0.02]">
                <label
                  htmlFor="account-display-name-input"
                  className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
                >
                  {t.displayNameLabel}
                </label>
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <input
                    id="account-display-name-input"
                    type="text"
                    dir="auto"
                    autoFocus
                    maxLength={48}
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEditingName();
                      }
                    }}
                    placeholder={t.displayNamePlaceholder}
                    disabled={nameSaving}
                    className="flex-1 min-w-0 w-full sm:w-auto min-h-[44px] px-3.5 rounded-xl bg-white dark:bg-black border border-black/15 dark:border-white/20 text-sm text-black dark:text-white placeholder:text-zinc-500 dark:placeholder:text-zinc-300/75 focus:outline-none focus:border-black dark:focus:border-white"
                  />
                  <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                    <button
                      type="submit"
                      disabled={nameSaving || !nameDraft.trim()}
                      className="flex-1 sm:flex-initial min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-90 active:scale-95 transition disabled:opacity-50 whitespace-nowrap"
                    >
                      {nameSaving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <Check className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{t.saveNameBtn}</span>
                    </button>
                    <button
                      type="button"
                      onClick={cancelEditingName}
                      disabled={nameSaving}
                      className="flex-1 sm:flex-initial min-h-[44px] px-3.5 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-black text-zinc-700 dark:text-zinc-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition disabled:opacity-50 whitespace-nowrap"
                    >
                      <X className="w-3.5 h-3.5 shrink-0" />
                      <span>{t.cancelBtn}</span>
                    </button>
                  </div>
                </div>
              </form>
            </>
          )}

          {user && nameFeedback && (
            <div
              className={`mx-4 mb-3 rounded-xl px-3.5 py-2 text-xs flex items-center gap-2 ${
                nameFeedback.type === 'success'
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                  : 'bg-red-500/10 text-red-700 dark:text-red-300 border border-red-500/25'
              }`}
            >
              {nameFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span className="min-w-0 break-words">{nameFeedback.text}</span>
            </div>
          )}

          <div className="h-px bg-black/10 dark:bg-white/10 ms-16" />

          {user && (
            <>
              <button
                type="button"
                onClick={() => (editingPassword ? cancelEditingPassword() : startEditingPassword())}
                className="w-full min-h-[52px] px-4 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-black dark:text-white">
                  <KeyRound className="w-4 h-4 shrink-0 text-zinc-500" />
                  <span>{user.hasPassword ? t.changePasswordLabel : t.setPasswordLabel}</span>
                </span>
                <span className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
                  <span className="font-mono">
                    {user.hasPassword ? '••••••' : t.passwordNotSetLabel}
                  </span>
                  <ChevronIcon className="w-4 h-4 text-zinc-400" />
                </span>
              </button>

              {editingPassword && (
                <>
                  <div className="h-px bg-black/10 dark:bg-white/10 ms-11" />
                  <form
                    onSubmit={submitPasswordChange}
                    className="p-4 space-y-3 bg-black/[0.02] dark:bg-white/[0.02]"
                  >
                    {user.hasPassword && (
                      <label className="block">
                        <span className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                          {t.currentPasswordLabel}
                        </span>
                        <div className="relative">
                          <Lock className="w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 start-3.5" />
                          <input
                            type={showPasswordInputs ? 'text' : 'password'}
                            dir="ltr"
                            autoComplete="current-password"
                            required
                            value={currentPasswordDraft}
                            onChange={(e) => setCurrentPasswordDraft(e.target.value)}
                            disabled={passwordSaving}
                            placeholder="••••••"
                            className="w-full min-h-[44px] ps-10 pe-11 rounded-xl bg-white dark:bg-black border border-black/15 dark:border-white/20 text-sm text-black dark:text-white placeholder:text-zinc-500 dark:placeholder:text-zinc-300/75 focus:outline-none focus:border-black dark:focus:border-white"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPasswordInputs((v) => !v)}
                            aria-label={showPasswordInputs ? 'Hide password' : 'Show password'}
                            className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-400 hover:text-black dark:hover:text-white absolute top-1/2 -translate-y-1/2 end-1.5 transition-colors"
                          >
                            {showPasswordInputs ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </label>
                    )}

                    <label className="block">
                      <span className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                        {t.newPasswordLabel}
                      </span>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 start-3.5" />
                        <input
                          type={showPasswordInputs ? 'text' : 'password'}
                          dir="ltr"
                          autoComplete="new-password"
                          required
                          minLength={6}
                          maxLength={128}
                          value={newPasswordDraft}
                          onChange={(e) => setNewPasswordDraft(e.target.value)}
                          disabled={passwordSaving}
                          placeholder="••••••"
                          className="w-full min-h-[44px] ps-10 pe-11 rounded-xl bg-white dark:bg-black border border-black/15 dark:border-white/20 text-sm text-black dark:text-white placeholder:text-zinc-500 dark:placeholder:text-zinc-300/75 focus:outline-none focus:border-black dark:focus:border-white"
                        />
                        {!user.hasPassword && (
                          <button
                            type="button"
                            onClick={() => setShowPasswordInputs((v) => !v)}
                            aria-label={showPasswordInputs ? 'Hide password' : 'Show password'}
                            className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-400 hover:text-black dark:hover:text-white absolute top-1/2 -translate-y-1/2 end-1.5 transition-colors"
                          >
                            {showPasswordInputs ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        )}
                      </div>
                    </label>

                    <label className="block">
                      <span className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                        {t.confirmPasswordLabel}
                      </span>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 start-3.5" />
                        <input
                          type={showPasswordInputs ? 'text' : 'password'}
                          dir="ltr"
                          autoComplete="new-password"
                          required
                          minLength={6}
                          maxLength={128}
                          value={confirmPasswordDraft}
                          onChange={(e) => setConfirmPasswordDraft(e.target.value)}
                          disabled={passwordSaving}
                          placeholder="••••••"
                          className="w-full min-h-[44px] ps-10 pe-3.5 rounded-xl bg-white dark:bg-black border border-black/15 dark:border-white/20 text-sm text-black dark:text-white placeholder:text-zinc-500 dark:placeholder:text-zinc-300/75 focus:outline-none focus:border-black dark:focus:border-white"
                        />
                      </div>
                    </label>

                    <div className="flex items-center gap-2 pt-0.5">
                      <button
                        type="submit"
                        disabled={passwordSaving || !newPasswordDraft || !confirmPasswordDraft}
                        className="flex-1 sm:flex-initial min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-90 active:scale-95 transition disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        {passwordSaving ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        ) : (
                          <Check className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{t.savePasswordBtn}</span>
                      </button>
                      <button
                        type="button"
                        onClick={cancelEditingPassword}
                        disabled={passwordSaving}
                        className="flex-1 sm:flex-initial min-h-[44px] px-3.5 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-black text-zinc-700 dark:text-zinc-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5 shrink-0" />
                        <span>{t.cancelBtn}</span>
                      </button>
                    </div>
                  </form>
                </>
              )}

              <div className="h-px bg-black/10 dark:bg-white/10 ms-11" />

              <button
                type="button"
                onClick={() => (editingTelegramId ? cancelEditingTelegramId() : startEditingTelegramId())}
                className="w-full min-h-[52px] px-4 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-black dark:text-white">
                  <Send className="w-4 h-4 shrink-0 text-sky-500" />
                  <span>{t.telegramIdLabel}</span>
                </span>
                <span className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
                  <span dir="ltr" className="font-mono max-w-[140px] truncate">
                    {user.telegramId || t.telegramIdNotSet}
                  </span>
                  <ChevronIcon className="w-4 h-4 text-zinc-400" />
                </span>
              </button>

              {editingTelegramId && (
                <>
                  <div className="h-px bg-black/10 dark:bg-white/10 ms-11" />
                  <form
                    onSubmit={(e) => void submitTelegramIdChange(e, false)}
                    className="p-4 space-y-3 bg-white/40 dark:bg-white/[0.03] backdrop-blur-xl"
                  >
                    <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                      {t.telegramIdHint}
                    </p>
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                      <input
                        type="text"
                        dir="ltr"
                        autoFocus
                        maxLength={64}
                        value={telegramIdDraft}
                        onChange={(e) => setTelegramIdDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelEditingTelegramId();
                          }
                        }}
                        placeholder={t.telegramIdPlaceholder}
                        disabled={telegramIdSaving}
                        className="flex-1 min-w-0 w-full sm:w-auto min-h-[44px] px-3.5 rounded-xl bg-white/80 dark:bg-black/60 backdrop-blur-md border border-black/15 dark:border-white/20 text-sm text-black dark:text-white placeholder:text-zinc-500 dark:placeholder:text-zinc-300/75 focus:outline-none focus:border-sky-500 dark:focus:border-sky-400"
                      />
                      <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                        <button
                          type="submit"
                          disabled={telegramIdSaving || !telegramIdDraft.trim()}
                          className="flex-1 sm:flex-initial min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-90 active:scale-95 transition disabled:opacity-50 whitespace-nowrap cursor-pointer"
                        >
                          {telegramIdSaving ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                          ) : (
                            <Check className="w-3.5 h-3.5 shrink-0" />
                          )}
                          <span>{t.saveNameBtn}</span>
                        </button>
                        {user.telegramId && (
                          <button
                            type="button"
                            onClick={() => void handleRefreshAvatar()}
                            disabled={avatarRefreshing || telegramIdSaving}
                            title={t.telegramRefreshAvatar}
                            className="min-h-[44px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-white/70 dark:bg-white/[0.06] text-zinc-700 dark:text-zinc-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition disabled:opacity-50 whitespace-nowrap cursor-pointer"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${avatarRefreshing ? 'animate-spin' : ''}`} />
                          </button>
                        )}
                        {user.telegramId && (
                          <button
                            type="button"
                            onClick={() => void submitTelegramIdChange(undefined, true)}
                            disabled={telegramIdSaving}
                            className="min-h-[44px] px-3 rounded-xl border border-red-500/25 bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-semibold inline-flex items-center justify-center gap-1 hover:bg-red-500/15 active:scale-95 transition disabled:opacity-50 whitespace-nowrap cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5 shrink-0" />
                            <span>{t.telegramRemoveIdBtn}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={cancelEditingTelegramId}
                          disabled={telegramIdSaving}
                          className="min-h-[44px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-white/70 dark:bg-black/40 text-zinc-700 dark:text-zinc-300 text-xs font-semibold inline-flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition disabled:opacity-50 whitespace-nowrap cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5 shrink-0" />
                        </button>
                      </div>
                    </div>
                  </form>
                </>
              )}

              {telegramIdFeedback && (
                <div
                  className={`mx-4 my-2.5 rounded-xl px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                    telegramIdFeedback.type === 'success'
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                      : telegramIdFeedback.type === 'info'
                        ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/25'
                        : 'bg-red-500/10 text-red-700 dark:text-red-300 border border-red-500/25'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    {telegramIdFeedback.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0" />
                    )}
                    <span className="min-w-0 break-words">{telegramIdFeedback.text}</span>
                  </div>
                  {telegramIdFeedback.type === 'info' && (
                    <div className="flex items-center gap-2 shrink-0">
                      {telegramIdFeedback.botUsername && (
                        <a
                          href={`https://t.me/${telegramIdFeedback.botUsername.replace(/^@/, '')}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[32px] px-2.5 rounded-lg bg-sky-500 text-white font-semibold inline-flex items-center gap-1 hover:bg-sky-600 transition-colors"
                        >
                          <Send className="w-3 h-3" />
                          <span>{t.sendToTelegramOpenBot}</span>
                        </a>
                      )}
                      {user.telegramId && (
                        <button
                          type="button"
                          onClick={() => void handleRefreshAvatar()}
                          disabled={avatarRefreshing}
                          className="min-h-[32px] px-2.5 rounded-lg border border-sky-500/30 bg-white/70 dark:bg-white/10 font-semibold inline-flex items-center gap-1 hover:opacity-85 transition-opacity disabled:opacity-50 cursor-pointer"
                        >
                          <RefreshCw className={`w-3 h-3 ${avatarRefreshing ? 'animate-spin' : ''}`} />
                          <span>{t.telegramRefreshAvatar}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {passwordFeedback && (
                <div
                  className={`mx-4 my-3 rounded-xl px-3.5 py-2 text-xs flex items-center gap-2 ${
                    passwordFeedback.type === 'success'
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                      : 'bg-red-500/10 text-red-700 dark:text-red-300 border border-red-500/25'
                  }`}
                >
                  {passwordFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0" />
                  )}
                  <span className="min-w-0 break-words">{passwordFeedback.text}</span>
                </div>
              )}

              <div className="h-px bg-black/10 dark:bg-white/10 ms-11" />
            </>
          )}

          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              className="w-full min-h-[52px] px-4 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <span className="flex items-center gap-3 text-sm font-medium text-red-600 dark:text-red-400">
                <LogOut className="w-4 h-4 shrink-0" />
                <span>{t.signOut}</span>
              </span>
              <ChevronIcon className="w-4 h-4 text-zinc-400" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="w-full min-h-[52px] px-4 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <span className="flex items-center gap-3 text-sm font-medium text-black dark:text-white">
                <LogIn className="w-4 h-4 shrink-0" />
                <span>{t.signInOrCreate}</span>
              </span>
              <ChevronIcon className="w-4 h-4 text-zinc-400" />
            </button>
          )}
        </div>
      </section>

      {/* Section 2: Appearance & Language */}
      <section aria-labelledby="settings-appearance">
        <h2
          id="settings-appearance"
          className="px-4 pb-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300"
        >
          {t.sectionAppearance}
        </h2>
        <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
          <div className="px-4 py-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-3 text-sm font-medium text-black dark:text-white">
                {isDarkTheme(theme) ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                <span>{t.themeLabel}</span>
              </span>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                  {getThemeLabel(theme)}
                </span>
                <div className="hidden sm:flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => scrollThemes('prev')}
                    aria-label={t.previousPage}
                    className="w-7 h-7 rounded-lg border border-black/10 dark:border-white/15 bg-white/60 dark:bg-white/[0.05] text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white hover:border-black/25 dark:hover:border-white/30 flex items-center justify-center transition cursor-pointer active:scale-95"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => scrollThemes('next')}
                    aria-label={t.nextPage}
                    className="w-7 h-7 rounded-lg border border-black/10 dark:border-white/15 bg-white/60 dark:bg-white/[0.05] text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white hover:border-black/25 dark:hover:border-white/30 flex items-center justify-center transition cursor-pointer active:scale-95"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            <div
              ref={themeScrollRef}
              className="-mx-4 px-4 py-1.5 flex items-stretch gap-2.5 overflow-x-auto no-scrollbar snap-x snap-mandatory scroll-smooth"
            >
              {THEME_LIST.map((item) => {
                const active = theme === item.id;
                const label = getThemeLabel(item.id);

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={(e) => {
                      onThemeChange(item.id);
                      e.currentTarget.scrollIntoView({
                        behavior: 'smooth',
                        inline: 'center',
                        block: 'nearest',
                      });
                    }}
                    aria-pressed={active}
                    className={`group shrink-0 snap-start w-[108px] sm:w-[116px] rounded-2xl overflow-hidden border transition-all duration-200 flex flex-col text-start cursor-pointer active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-white ${
                      active
                        ? 'border-black dark:border-white shadow-sm'
                        : 'border-black/10 dark:border-white/15 hover:border-black/30 dark:hover:border-white/35'
                    }`}
                    style={
                      active && item.id !== 'dark' && item.id !== 'light'
                        ? {
                            borderColor: item.ringPrimary,
                            boxShadow: `0 0 0 1px ${item.ringPrimary}, 0 8px 20px -8px ${item.ringSecondary}99`,
                          }
                        : undefined
                    }
                  >
                    <div
                      aria-hidden="true"
                      className="relative h-[58px] w-full p-2 flex flex-col justify-between overflow-hidden"
                      style={{
                        backgroundColor: item.swatchBg,
                        backgroundImage: `radial-gradient(circle at 18% 20%, ${item.ringPrimary}40, transparent 58%), radial-gradient(circle at 86% 82%, ${item.ringSecondary}36, transparent 55%)`,
                      }}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className="h-1 w-5 rounded-full opacity-90"
                          style={{
                            background: `linear-gradient(90deg, ${item.ringPrimary}, ${item.ringSecondary})`,
                          }}
                        />
                        <AnimatePresence>
                          {active && (
                            <motion.span
                              initial={{ scale: 0.4, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              exit={{ scale: 0.4, opacity: 0 }}
                              transition={{ type: 'spring', stiffness: 520, damping: 28 }}
                              className={`w-4 h-4 rounded-full flex items-center justify-center shadow-xs ${
                                item.isDark ? 'bg-white text-black' : 'bg-black text-white'
                              }`}
                            >
                              <Check className="w-2.5 h-2.5" strokeWidth={3} />
                            </motion.span>
                          )}
                        </AnimatePresence>
                      </div>

                      <div
                        className={`w-full rounded-lg px-2 py-1.5 border flex items-center justify-between gap-1.5 transition-transform duration-200 group-hover:translate-y-[-1px] ${
                          item.isDark
                            ? 'bg-white/[0.08] border-white/15'
                            : 'bg-white/75 border-black/10'
                        }`}
                      >
                        <div className="space-y-1 min-w-0">
                          <span
                            className={`block h-1.5 w-8 rounded-full ${
                              item.isDark ? 'bg-white/80' : 'bg-zinc-900/80'
                            }`}
                          />
                          <span
                            className={`block h-1 w-5 rounded-full ${
                              item.isDark ? 'bg-white/30' : 'bg-zinc-900/25'
                            }`}
                          />
                        </div>
                        <span
                          className="w-3 h-3 rounded-[4px] shrink-0"
                          style={{
                            background: `linear-gradient(135deg, ${item.ringPrimary}, ${item.ringSecondary})`,
                          }}
                        />
                      </div>
                    </div>

                    <div
                      className={`px-2.5 py-2 flex items-center justify-between gap-1.5 transition-colors ${
                        active
                          ? 'bg-black text-white dark:bg-white dark:text-black'
                          : 'bg-white/75 dark:bg-white/[0.04] text-zinc-800 dark:text-zinc-200 border-t border-black/[0.06] dark:border-white/[0.08]'
                      }`}
                    >
                      <span className="text-[11px] font-semibold truncate leading-tight whitespace-nowrap">
                        {label}
                      </span>
                      {item.isDark ? (
                        <Moon className="w-3 h-3 shrink-0 opacity-65" />
                      ) : (
                        <Sun className="w-3 h-3 shrink-0 opacity-65" />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="h-px bg-black/10 dark:bg-white/10 ms-11" />

          <div className="px-4 py-3.5 space-y-3">
            <div className="flex items-center gap-3 text-sm font-medium text-black dark:text-white">
              <Globe className="w-4 h-4" />
              <span>{t.languageLabel}</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {LANGUAGES.map((item) => {
                const active = language === item.code;
                return (
                  <motion.button
                    key={item.code}
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    onClick={() => onLanguageChange(item.code)}
                    className={`relative min-h-[44px] px-3 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'text-white dark:text-black border-transparent'
                        : 'bg-white/55 dark:bg-white/[0.04] backdrop-blur-none text-zinc-700 dark:text-zinc-300 border-black/10 dark:border-white/15 hover:border-black/30 dark:hover:border-white/35'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-lang-pill"
                        transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                        className="absolute inset-0 rounded-xl bg-black dark:bg-white shadow-sm"
                      />
                    )}
                    <span className="relative z-10">{item.label}</span>
                  </motion.button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Section 3: Downloads & Storage */}
      <section aria-labelledby="settings-downloads">
        <h2
          id="settings-downloads"
          className="px-4 pb-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300"
        >
          {t.sectionDownloads}
        </h2>
        <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
          <div className="px-4 py-3.5 space-y-2.5">
            <div className="flex items-center gap-3 text-sm font-medium text-black dark:text-white">
              <Download className="w-4 h-4 text-zinc-500" />
              <span>{t.defaultQualityLabel}</span>
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {DEFAULT_QUALITIES.map((q) => {
                const active = defaultQuality === q;
                return (
                  <motion.button
                    key={q}
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    onClick={() => onDefaultQualityChange(q)}
                    className={`relative min-h-[40px] px-2 rounded-xl text-xs font-mono font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'text-white dark:text-black border-transparent'
                        : 'bg-white/55 dark:bg-white/[0.04] backdrop-blur-none text-zinc-700 dark:text-zinc-300 border-black/10 dark:border-white/15 hover:border-black/30 dark:hover:border-white/35'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-quality-pill"
                        transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                        className="absolute inset-0 rounded-xl bg-black dark:bg-white shadow-sm"
                      />
                    )}
                    <span className="relative z-10">{q}</span>
                  </motion.button>
                );
              })}
            </div>
          </div>

          <div className="h-px bg-black/10 dark:bg-white/10 ms-11" />

          <button
            type="button"
            onClick={handleClear}
            className="w-full min-h-[52px] px-4 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          >
            <span className="flex items-center gap-3 text-sm font-medium text-black dark:text-white">
              <Trash2 className="w-4 h-4 text-zinc-500" />
              <span>{t.clearHistoryLabel}</span>
            </span>
            <span className="text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
              {clearedFeedback ? t.clearHistoryDone : `${historyCount} ${t.itemsCount}`}
            </span>
          </button>
        </div>
      </section>

      {/* Section 4: App (visible to all users for version sync, plus install action when installable) */}
      <section aria-labelledby="settings-engine">
        <h2
          id="settings-engine"
          className="px-4 pb-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300"
        >
          {t.sectionAppServer}
        </h2>
        <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
          <motion.button
            type="button"
            whileTap={{ scale: 0.99 }}
            disabled={appSyncState === 'syncing' || appSyncState === 'done'}
            onClick={() => void handleSyncAppVersion()}
            className="w-full min-h-[58px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer disabled:opacity-80"
          >
            <span className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                <RefreshCw
                  className={`w-4 h-4 text-black dark:text-white ${
                    appSyncState === 'syncing' ? 'animate-spin' : ''
                  }`}
                />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-black dark:text-white truncate">
                  {t.syncAppVersionLabel}
                </span>
                <span
                  className={`block text-xs truncate mt-0.5 ${
                    appSyncState === 'error'
                      ? 'text-red-600 dark:text-red-400'
                      : appSyncState === 'done'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-zinc-600 dark:text-zinc-300'
                  }`}
                >
                  {appSyncState === 'syncing'
                    ? t.syncAppVersionSyncing
                    : appSyncState === 'done'
                      ? t.syncAppVersionDone
                      : appSyncState === 'error'
                        ? t.syncAppVersionError
                        : t.syncAppVersionDesc}
                </span>
                <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                  <span>
                    {t.syncClientVersion}: {clientBuildId}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t.syncServerVersion}: {serverBuildId ?? '…'}
                  </span>
                  {(hasAppUpdate || serverBuildId) && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          hasAppUpdate
                            ? 'font-sans font-semibold text-emerald-600 dark:text-emerald-400'
                            : 'font-sans text-zinc-600 dark:text-zinc-300'
                        }
                      >
                        {hasAppUpdate ? t.syncUpdateAvailable : t.syncUpToDate}
                      </span>
                    </>
                  )}
                </span>
              </span>
            </span>
            <span className="min-h-[34px] px-3 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 shadow-xs">
              {appSyncState === 'done' ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <RefreshCw className={`w-3.5 h-3.5 ${appSyncState === 'syncing' ? 'animate-spin' : ''}`} />
              )}
              <span>
                {appSyncState === 'syncing'
                  ? t.syncAppVersionSyncing
                  : appSyncState === 'done'
                    ? t.clearHistoryDone
                    : t.syncAppVersionAction}
              </span>
            </span>
          </motion.button>

          {!isInstalled && (isInstallable || isIOS) && (
            <>
              <div className="h-px bg-black/10 dark:bg-white/10 ms-16" />
              <button
                type="button"
                onClick={() => (isInstallable ? install() : setShowIOSGuide(true))}
                className="w-full min-h-[52px] px-4 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-black dark:text-white">
                  <Smartphone className="w-4 h-4" />
                  <span>{t.installAppLabel}</span>
                </span>
                <span className="flex items-center gap-1.5 text-xs font-semibold text-black dark:text-white">
                  <Download className="w-3.5 h-3.5" />
                  <span>{isInstallable ? t.installAppAction : t.installIOSAction}</span>
                </span>
              </button>
            </>
          )}
        </div>
      </section>

      {/* Admin-Only Navigation Buttons (Hidden completely from guests and standard users; open full pages, never popups) */}
      {isAdmin && (
        <section aria-labelledby="settings-admin-panel">
          <h2
            id="settings-admin-panel"
            className="px-4 pb-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300"
          >
            {t.sectionAdmin}
          </h2>
          <div className="theme-surface rounded-2xl border border-black/10 dark:border-white/15 overflow-hidden transition-colors duration-300">
            <button
              type="button"
              onClick={() => openAdminPage('stats')}
              className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                  <BarChart3 className="w-4 h-4 text-black dark:text-white" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-black dark:text-white truncate">
                    {t.sectionAdmin} · {t.adminStatsSection}
                  </span>
                  <span className="block text-xs text-zinc-600 dark:text-zinc-300 truncate mt-0.5 tabular-nums">
                    {adminStats
                      ? `${adminStats.overview.totalUsers} ${t.statsUsersTotal} · ${adminStats.overview.totalSavedHistoryItems + adminStats.overview.downloadsCompleted} ${t.statsCompletedCount}`
                      : dbStats
                        ? `${dbStats.users} ${t.statsUsersTotal} · ${dbStats.history} ${t.statsSavedDownloads}`
                        : t.adminStatsDesc}
                  </span>
                </span>
              </span>
              <ChevronIcon className="w-4 h-4 text-zinc-400 shrink-0" />
            </button>

            <div className="h-px bg-black/10 dark:bg-white/10 ms-16" />

            <button
              type="button"
              onClick={() => openAdminPage('xray')}
              className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                  <Shield className="w-4 h-4 text-black dark:text-white" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-black dark:text-white truncate">
                    {t.sectionAdmin} · {t.sectionXray}
                  </span>
                  <span className="block text-xs text-zinc-600 dark:text-zinc-300 truncate mt-0.5">
                    {xrayRunning
                      ? `${t.xrayStatusConnected} · ${xrayProfiles.length} ${t.itemsCount}`
                      : `${t.xrayNavDesc}`}
                  </span>
                </span>
              </span>
              <ChevronIcon className="w-4 h-4 text-zinc-400 shrink-0" />
            </button>

            <div className="h-px bg-black/10 dark:bg-white/10 ms-16" />

            <button
              type="button"
              onClick={() => openAdminPage('pot')}
              className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                  <Server className="w-4 h-4 text-black dark:text-white" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-black dark:text-white truncate">
                    {t.sectionAdmin} · {t.sectionPotProvider}
                  </span>
                  <span className="block text-xs text-zinc-600 dark:text-zinc-300 truncate mt-0.5">
                    {potRunning
                      ? `${t.potStatusRunning} · ${potPluginInstalled ? t.potPluginReady : t.potPluginMissing}`
                      : t.potNavDesc}
                  </span>
                </span>
              </span>
              <ChevronIcon className="w-4 h-4 text-zinc-400 shrink-0" />
            </button>

            <div className="h-px bg-black/10 dark:bg-white/10 ms-16" />

            <button
              type="button"
              onClick={() => openAdminPage('engine')}
              className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                  <SlidersHorizontal className="w-4 h-4 text-black dark:text-white" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-black dark:text-white truncate">
                    {t.sectionAdmin} · {t.sectionYoutubeEngine}
                  </span>
                  <span className="block text-xs text-zinc-600 dark:text-zinc-300 truncate mt-0.5 font-mono">
                    {ytEngineMode === 'auto'
                      ? `${ytEngineMode} (${ytPrimaryInAuto}) · ${ytYoutubeiClient}`
                      : ytEngineMode === 'youtubei'
                        ? `youtubei.js · ${ytYoutubeiClient}`
                        : ytEngineMode}
                  </span>
                </span>
              </span>
              <ChevronIcon className="w-4 h-4 text-zinc-400 shrink-0" />
            </button>

            <div className="h-px bg-black/10 dark:bg-white/10 ms-16" />

            <button
              type="button"
              onClick={() => openAdminPage('telegram')}
              className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                  <Send className="w-4 h-4 text-black dark:text-white" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-black dark:text-white truncate">
                    {t.sectionAdmin} · {t.sectionTelegram}
                  </span>
                  <span className="block text-xs text-zinc-600 dark:text-zinc-300 truncate mt-0.5">
                    {tgStatus?.signedIn && tgEnabled
                      ? `${t.telegramConnected} · ${tgFileCount} ${t.telegramFilesCount}`
                      : t.telegramNavDesc}
                  </span>
                </span>
              </span>
              <ChevronIcon className="w-4 h-4 text-zinc-400 shrink-0" />
            </button>

            <div className="h-px bg-black/10 dark:bg-white/10 ms-16" />

            <button
              type="button"
              onClick={() => openAdminPage('announcements')}
              className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              <span className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-xl bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                  <Megaphone className="w-4 h-4 text-black dark:text-white" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-black dark:text-white truncate">
                    {t.sectionAdmin} · {t.adminAnnouncementsSection}
                  </span>
                  <span className="block text-xs text-zinc-600 dark:text-zinc-300 truncate mt-0.5">
                    {announcements.length > 0
                      ? `${announcements.length} ${t.itemsCount}`
                      : t.adminAnnouncementsDesc}
                  </span>
                </span>
              </span>
              <ChevronIcon className="w-4 h-4 text-zinc-400 shrink-0" />
            </button>
          </div>
        </section>
      )}

      <AnimatePresence>
        {showIOSGuide && (
          <motion.div
            key="ios-guide-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
            onClick={() => setShowIOSGuide(false)}
          >
            <motion.div
              key="ios-guide-card"
              initial={{ opacity: 0, y: 20, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 16, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32, mass: 0.8 }}
              className="w-full max-w-sm rounded-2xl backdrop-blur-2xl backdrop-saturate-150 bg-white/80 dark:bg-zinc-950/75 border border-black/15 dark:border-white/20 p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-base font-bold text-black dark:text-white">
                {t.installIOSGuideTitle}
              </h3>
              <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">
                {t.installIOSGuideBody}
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full min-h-[44px] rounded-xl bg-black text-white dark:bg-white dark:text-black text-sm font-semibold active:scale-[0.98] transition cursor-pointer"
              >
                {t.close}
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
