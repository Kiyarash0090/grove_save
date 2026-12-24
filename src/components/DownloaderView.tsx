import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDownToLine,
  Captions,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  CloudDownload,
  Copy,
  Eye,
  EyeOff,
  FileDown,
  Film,
  Image as ImageIcon,
  Link2,
  Loader2,
  MoreVertical,
  Music,
  Package,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  Star,
  Terminal,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { TranslationDict } from '../i18n';
import { CustomVideoPlayer } from './CustomVideoPlayer';
import { useMusicPlayer, type MusicTrack } from '../contexts/MusicPlayerContext';
import { LottieIcon } from './LottieIcon';
import {
  LOTTIE_ANALYZING_ORBIT,
  LOTTIE_DOWNLOAD_PULSE,
  LOTTIE_EMPTY_MEDIA,
  LOTTIE_SUCCESS_CHECK,
} from '../utils/lottieAnimations';
import {
  AnimeProgressNumber,
  AnimeProgressRing,
  AnimeStaggerStrip,
} from './AnimeVisuals';

export interface MediaAudioTrack {
  formatId: string;
  language: string;
  label: string;
  ext: string;
  abr: number | null;
  isDefault: boolean;
}

export interface MediaSubtitleTrack {
  lang: string;
  label: string;
  isAuto: boolean;
}

export interface GooglePlayAppVersion {
  versionId: string;
  versionName: string;
  versionCode: string;
  fileType: 'APK' | 'XAPK';
  availableFormats?: Array<'APK' | 'XAPK'>;
  sizeBytes: number | null;
  sizeLabel?: string | null;
  minAndroid?: string | null;
  arch?: string | null;
  releaseDate?: string | null;
  tag?: string | null;
  whatsNew?: string | null;
}

export interface GooglePlayAppInfo {
  packageId: string;
  developer: string;
  category?: string | null;
  rating?: string | null;
  ratingCount?: string | null;
  contentRating?: string | null;
  price?: string | null;
  summary?: string | null;
  updatedAt?: string | null;
  minAndroid?: string | null;
  targetSdk?: string | null;
  abi?: string | null;
  downloadsLabel?: string | null;
  storeUrl: string;
}

export type ProviderGlow =
  | 'default'
  | 'red'
  | 'ytmusic'
  | 'instagram'
  | 'tiktok'
  | 'x'
  | 'pinterest'
  | 'aparat'
  | 'googleplay';

export interface MediaMetadata {
  url: string;
  title: string;
  author: string;
  durationSeconds: number | null;
  thumbnail: string | null;
  previewImages?: string[];
  providerGlow: ProviderGlow;
  isVertical?: boolean;
  mediaKind?: string;
  hasVideo?: boolean;
  fileExt?: string;
  mimeType?: string;
  itemCount?: number;
  qualities: string[];
  qualitySizes?: Record<string, number>;
  appInfo?: GooglePlayAppInfo;
  apkVersions?: GooglePlayAppVersion[];
  engineMode?: 'live' | 'preview';
  audioTracks?: MediaAudioTrack[];
  manualSubtitles?: MediaSubtitleTrack[];
  autoSubtitles?: MediaSubtitleTrack[];
}

export interface SavedItem {
  id: string;
  jobId?: string;
  fileId?: string;
  mimeType?: string;
  fileName?: string;
  url: string;
  title: string;
  author: string;
  quality: string;
  sizeBytes: number;
  thumbnail: string | null;
  savedAt: string;
}

interface ReadyJob {
  jobId: string;
  url: string;
  title: string;
  author: string;
  quality: string;
  sizeBytes: number;
  thumbnail: string | null;
  fileId?: string | null;
  downloadPath?: string;
}

interface AdminLogEntry {
  id: number;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  source: string;
  message: string;
}

interface DownloaderViewProps {
  t: TranslationDict;
  apiBase: string;
  defaultQuality: string;
  history: SavedItem[];
  onAddHistory: (item: SavedItem) => void;
  onDeleteHistoryItem?: (itemId: string) => void;
  onProviderGlowChange: (glow: ProviderGlow) => void;
  isGuest?: boolean;
  isAdmin?: boolean;
  authToken?: string | null;
  userTelegramId?: string | null;
  onOpenSettings?: () => void;
  onPushBackOverlay?: (onClose: () => void) => void;
  onPopBackOverlay?: () => void;
  externalUrlRequest?: { url: string; nonce: number } | null;
  onExternalUrlConsumed?: () => void;
  isActiveTab?: boolean;
  onDownloadStateChange?: (state: {
    active: boolean;
    progress: number;
    stage: 'idle' | 'downloading' | 'processing' | 'ready';
  }) => void;
}

export function extractClientYouTubeId(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim().startsWith('http') ? raw.trim() : `https://${raw.trim()}`);
    const host = parsed.hostname.toLowerCase();
    if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
      const parts = parsed.pathname.split('/').filter(Boolean);
      const id =
        (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live' || parts[0] === 'v' || parts[0] === 'vi') &&
        parts[1]
          ? parts[1]
          : parts[0];
      return id && /^[a-zA-Z0-9_-]{6,15}$/.test(id) ? id : null;
    }
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      const v = parsed.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{6,15}$/.test(v)) return v;
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (
        (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live' || parts[0] === 'v' || parts[0] === 'vi') &&
        parts[1]
      ) {
        return /^[a-zA-Z0-9_-]{6,15}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function isYouTubeShortsUrlString(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim().startsWith('http') ? raw.trim() : `https://${raw.trim()}`);
    const host = parsed.hostname.toLowerCase();
    if (
      !host.includes('youtube.com') &&
      !host.includes('youtube-nocookie.com') &&
      host !== 'youtu.be' &&
      !host.endsWith('.youtu.be')
    ) {
      return false;
    }
    const parts = parsed.pathname.split('/').filter(Boolean);
    return parts[0] === 'shorts' && Boolean(parts[1]);
  } catch {
    return /(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\/shorts\//i.test(raw);
  }
}

export function isYouTubeMusicUrlString(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  if (!lower) return false;
  try {
    const parsed = new URL(lower.startsWith('http') ? lower : `https://${lower}`);
    const h = parsed.hostname;
    return h === 'music.youtube.com' || h.endsWith('.music.youtube.com');
  } catch {
    return /music\.youtube\.com/.test(lower);
  }
}

export function isYouTubeUrlString(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  if (!lower) return false;
  try {
    const parsed = new URL(lower.startsWith('http') ? lower : `https://${lower}`);
    const h = parsed.hostname;
    return (
      h === 'youtu.be' ||
      h.endsWith('.youtu.be') ||
      h === 'youtube.com' ||
      h.endsWith('.youtube.com') ||
      h.endsWith('.youtube-nocookie.com')
    );
  } catch {
    return /(?:youtube\.com|youtu\.be|youtube-nocookie\.com)/.test(lower);
  }
}

export function isInstagramUrlString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const embedded = trimmed.match(/https?:\/\/\S+/i);
  const candidate = (embedded ? embedded[0] : trimmed).replace(/[.,!?)\]'"»]+$/, '');
  const lower = candidate.toLowerCase();
  try {
    const parsed = new URL(lower.startsWith('http') ? lower : `https://${lower}`);
    const h = parsed.hostname;
    return (
      h === 'instagram.com' ||
      h === 'www.instagram.com' ||
      h === 'm.instagram.com' ||
      h === 'instagr.am' ||
      h.endsWith('.instagram.com')
    );
  } catch {
    return /(?:instagram\.com|instagr\.am)/.test(lower);
  }
}

export function isTikTokUrlString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const embedded = trimmed.match(/https?:\/\/\S+/i);
  const candidate = (embedded ? embedded[0] : trimmed).replace(/[.,!?)\]'"»]+$/, '');
  const lower = candidate.toLowerCase();
  try {
    const parsed = new URL(lower.startsWith('http') ? lower : `https://${lower}`);
    const h = parsed.hostname;
    return h === 'tiktok.com' || h.endsWith('.tiktok.com');
  } catch {
    return /tiktok\.com/.test(lower);
  }
}

export function isXUrlString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const embedded = trimmed.match(/https?:\/\/\S+/i);
  const candidate = (embedded ? embedded[0] : trimmed).replace(/[.,!?)\]'"»]+$/, '');
  const lower = candidate.toLowerCase();
  try {
    const parsed = new URL(lower.startsWith('http') ? lower : `https://${lower}`);
    const h = parsed.hostname;
    return (
      h === 'x.com' ||
      h.endsWith('.x.com') ||
      h === 'twitter.com' ||
      h.endsWith('.twitter.com') ||
      h === 'fxtwitter.com' ||
      h === 'vxtwitter.com' ||
      h === 'fixupx.com' ||
      h === 't.co'
    );
  } catch {
    return /(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com|t\.co)/.test(lower);
  }
}

export function isPinterestUrlString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const embedded = trimmed.match(/https?:\/\/\S+/i);
  const candidate = (embedded ? embedded[0] : trimmed).replace(/[.,!?)\]'"»]+$/, '');
  const lower = candidate.toLowerCase();
  try {
    const parsed = new URL(lower.startsWith('http') ? lower : `https://${lower}`);
    const h = parsed.hostname;
    if (h === 'pin.it' || h.endsWith('.pin.it')) return true;
    if (h === 'pinterest.com' || h.endsWith('.pinterest.com')) return true;
    return /^(?:[a-z]{2,3}\.)?pinterest\.(?:com|co\.[a-z]{2}|[a-z]{2,3})$/i.test(h);
  } catch {
    return /(?:pinterest\.[a-z]{2,3}|pin\.it)/.test(lower);
  }
}

export function isAparatUrlString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const embedded = trimmed.match(/https?:\/\/\S+/i);
  const candidate = (embedded ? embedded[0] : trimmed).replace(/[.,!?)\]'"»]+$/, '');
  const lower = candidate.toLowerCase();
  try {
    const parsed = new URL(lower.startsWith('http') ? lower : `https://${lower}`);
    const h = parsed.hostname;
    return h === 'aparat.com' || h.endsWith('.aparat.com');
  } catch {
    return /(?:^|[\s/])(?:www\.|m\.)?aparat\.com(?:\/|$)/i.test(lower);
  }
}

export function isGooglePlayUrlString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^market:\/\/details\?/i.test(trimmed)) return true;
  const embedded = trimmed.match(/https?:\/\/\S+/i);
  const candidate = (embedded ? embedded[0] : trimmed).replace(/[.,!?)\]'"»]+$/, '');
  const lower = candidate.toLowerCase();
  try {
    const parsed = new URL(lower.startsWith('http') ? lower : `https://${lower}`);
    const h = parsed.hostname;
    if (h === 'play.app.goo.gl') return true;
    return (h === 'play.google.com' || h.endsWith('.play.google.com')) && parsed.pathname.startsWith('/store/apps');
  } catch {
    return /play\.google\.com\/store\/apps|play\.app\.goo\.gl/.test(lower);
  }
}

function formatHistoryQualityBadge(quality: string, t: TranslationDict): string {
  const vcMatch = quality.match(/^vc:([0-9]+):(apk|xapk)$/i);
  if (vcMatch) {
    return `${vcMatch[2].toUpperCase()} · #${vcMatch[1]}`;
  }
  const latestMatch = quality.match(/^latest:(apk|xapk)$/i);
  if (latestMatch) {
    return latestMatch[1].toUpperCase();
  }
  if (/^aptoide:[0-9]+$/i.test(quality)) {
    return 'APK';
  }
  return t.qualityLabels[quality]?.label || quality;
}

const TECHNICAL_ERROR_RE =
  /(proxy|xray|server|socks|cookie|po\s*token|bgutil|yt-dlp|ytdl|ffmpeg|econn|etimedout|enotfound|connect\s|telegram|mtproto|bot\s*api|server disk|\bip\b|rate-limit|confirm you.?re not a bot|sign in to confirm|login_required|http\s*[45]\d\d|backend|پروکسی|سرور|کوکی|تلگرام)/i;

function formatUserSafeError(detail: string | null | undefined, fallback: string, isAdmin?: boolean): string {
  const trimmed = typeof detail === 'string' ? detail.trim() : '';
  if (!trimmed) return fallback;
  if (isAdmin) return trimmed;
  if (TECHNICAL_ERROR_RE.test(trimmed)) return fallback;
  return trimmed;
}

function formatDuration(sec: number | null): string | null {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) return null;
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function sanitizePreviewImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/media/thumbnail')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return `/api/media/thumbnail?url=${encodeURIComponent(trimmed)}`;
    }
  } catch {
    return null;
  }
  return null;
}

function resolveHistoryThumbSrc(item: SavedItem, apiBase: string): string | null {
  const ytMatch = item.url.match(
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{6,15})/i
  );
  const rawThumb =
    item.thumbnail || (ytMatch?.[1] ? `https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg` : null);
  let sanitized = sanitizePreviewImageUrl(rawThumb);
  if (!sanitized && item.url) {
    const params = new URLSearchParams();
    params.set('sourceUrl', item.url);
    if (item.fileId) params.set('fileId', item.fileId);
    sanitized = `/api/media/thumbnail?${params.toString()}`;
  } else if (
    sanitized &&
    sanitized.startsWith('/api/media/thumbnail?') &&
    !sanitized.includes('sourceUrl=') &&
    item.url
  ) {
    const extra = new URLSearchParams({ sourceUrl: item.url });
    if (item.fileId) extra.set('fileId', item.fileId);
    sanitized = `${sanitized}&${extra.toString()}`;
  }
  if (!sanitized) return null;
  return sanitized.startsWith('/') ? `${apiBase}${sanitized}` : sanitized;
}

const NON_PLAYABLE_FILE_EXT_RE =
  /\.(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|cab|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|csv|tsv|txt|md|log|json|xml|ya?ml|ini|conf|sql|db|sqlite|epub|mobi|azw3|apk|xapk|aab|ipa|exe|msi|msix|appx|bat|cmd|sh|ps1|dmg|pkg|iso|img|vhd|vhdx|deb|rpm|appimage|snap|flatpak|jar|war|class|pyc|dll|so|dylib|torrent|bin|dat|raw|hex|elf|rom|nes|gba|psp|nsp|xci|psd|ai|eps|indd|sketch|fig|blend|obj|stl|fbx|glb|gltf|dwg|dxf|woff2?|ttf|otf|eot|ics|vcf|eml|msg)(\?|$|#)/i;

function isHistoryItemNonPlayable(item: SavedItem): boolean {
  if (item.quality === 'audio') return false;
  const mime = (item.mimeType || '').toLowerCase();
  if (
    (mime.startsWith('application/') &&
      !mime.includes('mp4') &&
      !mime.includes('ogg') &&
      !mime.includes('mpegurl')) ||
    mime.startsWith('text/')
  ) {
    return true;
  }
  const candidates = [item.fileName, item.url];
  for (const c of candidates) {
    if (!c) continue;
    if (NON_PLAYABLE_FILE_EXT_RE.test(c.trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

const HistoryThumbnail: React.FC<{
  item: SavedItem;
  apiBase: string;
  className?: string;
  iconClassName?: string;
}> = ({
  item,
  apiBase,
  className = 'w-14 h-10 rounded-lg overflow-hidden bg-zinc-200 dark:bg-zinc-900 shrink-0 flex items-center justify-center',
  iconClassName = 'w-4 h-4 text-zinc-500',
}) => {
  const src = resolveHistoryThumbSrc(item, apiBase);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const mime = (item.mimeType || '').toLowerCase();
  const nameOrUrl = (item.fileName || item.url || '').toLowerCase();
  const isAudio = item.quality === 'audio' || mime.startsWith('audio/');
  const isImage =
    mime.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|avif|svg|bmp|ico)(\?|$)/i.test(nameOrUrl);
  const isGenericFile = isHistoryItemNonPlayable(item);

  return (
    <div className={className}>
      {src && !failed ? (
        <img
          src={src}
          alt={item.title}
          referrerPolicy="no-referrer"
          loading="lazy"
          className="w-full h-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : isAudio ? (
        <Music className={iconClassName} />
      ) : isGenericFile ? (
        <FileDown className={iconClassName} />
      ) : isImage ? (
        <ImageIcon className={iconClassName} />
      ) : (
        <Film className={iconClassName} />
      )}
    </div>
  );
};

export const DownloaderView: React.FC<DownloaderViewProps> = ({
  t,
  apiBase,
  defaultQuality,
  history,
  onAddHistory,
  onDeleteHistoryItem,
  onProviderGlowChange,
  isGuest = false,
  isAdmin = false,
  authToken = null,
  userTelegramId = null,
  onOpenSettings,
  onPushBackOverlay,
  onPopBackOverlay,
  externalUrlRequest = null,
  onExternalUrlConsumed,
  isActiveTab = true,
  onDownloadStateChange,
}) => {
  const {
    currentTrack: activeMusicTrack,
    isPlaying: isMusicPlaying,
    playTrack: playMusicTrack,
    togglePlayPause: toggleMusicPlayPause,
    removeFromQueue: removeMusicFromQueue,
  } = useMusicPlayer();
  const [urlInput, setUrlInput] = useState(externalUrlRequest?.url || '');
  const [selectedQuality, setSelectedQuality] = useState(defaultQuality);
  const [inspecting, setInspecting] = useState(false);
  const [media, setMedia] = useState<MediaMetadata | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [jobStage, setJobStage] = useState<'idle' | 'downloading' | 'processing' | 'ready'>('idle');
  const [jobProgress, setJobProgress] = useState<number>(0);
  const [jobBytes, setJobBytes] = useState<number>(0);
  const [readyJob, setReadyJob] = useState<ReadyJob | null>(null);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [copiedHistoryId, setCopiedHistoryId] = useState<string | null>(null);
  const [copyingHistoryId, setCopyingHistoryId] = useState<string | null>(null);
  const historyCopyTimerRef = useRef<number | null>(null);

  const [readyTgSending, setReadyTgSending] = useState(false);
  const [readyTgSent, setReadyTgSent] = useState(false);
  const [readyTgNotice, setReadyTgNotice] = useState<{
    type: 'error' | 'info';
    text: string;
    needsSettings?: boolean;
    botUsername?: string | null;
  } | null>(null);
  const [sendingHistoryTgId, setSendingHistoryTgId] = useState<string | null>(null);
  const [sentHistoryTgId, setSentHistoryTgId] = useState<string | null>(null);
  const [historyTgNotice, setHistoryTgNotice] = useState<{
    type: 'error' | 'info';
    text: string;
    needsSettings?: boolean;
    botUsername?: string | null;
  } | null>(null);

  useEffect(() => {
    setReadyTgSent(false);
    setReadyTgNotice(null);
  }, [readyJob?.jobId]);

  const [imgFailed, setImgFailed] = useState(false);
  const [showPlayer, setShowPlayer] = useState(false);
  const [imagePageIdx, setImagePageIdx] = useState(0);
  const [failedGalleryIndices, setFailedGalleryIndices] = useState<Record<number, boolean>>({});
  const [previewTab, setPreviewTab] = useState<'video' | 'photos'>('video');
  const galleryTouchStartXRef = useRef<number | null>(null);
  const galleryThumbRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [audioOnlyMode, setAudioOnlyMode] = useState(false);
  const [selectedAudioFormatId, setSelectedAudioFormatId] = useState<string>('');
  const [selectedSubtitle, setSelectedSubtitle] = useState<MediaSubtitleTrack | null>(null);
  const [subFilter, setSubFilter] = useState('');
  const [showAutoSubs, setShowAutoSubs] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [playerRetryNonce, setPlayerRetryNonce] = useState(0);
  const [useYoutubeEmbed, setUseYoutubeEmbed] = useState(false);
  const [embedYoutubeId, setEmbedYoutubeId] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playbackPositionRef = useRef<number>(0);
  const [resumeStartSeconds, setResumeStartSeconds] = useState<number>(0);
  const [isMainPlayerFullscreen, setIsMainPlayerFullscreen] = useState(false);
  const [isHistoryPlayerFullscreen, setIsHistoryPlayerFullscreen] = useState(false);
  const [showAllApkVersions, setShowAllApkVersions] = useState(false);
  const [expandedWhatsNewCode, setExpandedWhatsNewCode] = useState<string | null>(null);

  const lastInspectedRef = useRef<string>('');
  const pollTimerRef = useRef<number | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  const [cancellingJob, setCancellingJob] = useState(false);
  const [pasteShineActive, setPasteShineActive] = useState(false);
  const pasteShineTimerRef = useRef<number | null>(null);

  const triggerPasteShine = () => {
    if (pasteShineTimerRef.current !== null) {
      window.clearTimeout(pasteShineTimerRef.current);
    }
    setPasteShineActive(false);
    window.requestAnimationFrame(() => {
      setPasteShineActive(true);
      pasteShineTimerRef.current = window.setTimeout(() => {
        setPasteShineActive(false);
        pasteShineTimerRef.current = null;
      }, 850);
    });
  };

  useEffect(() => {
    return () => {
      if (pasteShineTimerRef.current !== null) {
        window.clearTimeout(pasteShineTimerRef.current);
      }
    };
  }, []);

  const [historyPlayer, setHistoryPlayer] = useState<{
    item: SavedItem;
    src: string;
    kind: 'video' | 'audio' | 'image';
    fromTelegram: boolean;
    loading: boolean;
    error: string | null;
  } | null>(null);
  const [historyMenuItem, setHistoryMenuItem] = useState<SavedItem | null>(null);
  const historyMenuCloseTimerRef = useRef<number | null>(null);

  const openHistoryMenu = (item: SavedItem) => {
    if (historyMenuCloseTimerRef.current !== null) {
      window.clearTimeout(historyMenuCloseTimerRef.current);
      historyMenuCloseTimerRef.current = null;
    }
    if (!historyMenuItem) {
      onPushBackOverlay?.(() => setHistoryMenuItem(null));
    }
    setHistoryMenuItem(item);
  };

  const closeHistoryMenu = () => {
    if (historyMenuCloseTimerRef.current !== null) {
      window.clearTimeout(historyMenuCloseTimerRef.current);
      historyMenuCloseTimerRef.current = null;
    }
    if (historyMenuItem) {
      setHistoryMenuItem(null);
      onPopBackOverlay?.();
    }
  };

  useEffect(() => {
    if (!historyMenuItem) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeHistoryMenu();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyMenuItem]);

  useEffect(() => {
    if (!isActiveTab && historyMenuItem) {
      closeHistoryMenu();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActiveTab]);

  useEffect(() => {
    return () => {
      if (historyMenuCloseTimerRef.current !== null) {
        window.clearTimeout(historyMenuCloseTimerRef.current);
      }
    };
  }, []);

  const [adminLogs, setAdminLogs] = useState<AdminLogEntry[]>([]);
  const [adminLogLevel, setAdminLogLevel] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [adminLogsPaused, setAdminLogsPaused] = useState(false);
  const [adminLogsLoading, setAdminLogsLoading] = useState(false);
  const [adminLogsCopied, setAdminLogsCopied] = useState(false);
  const [adminLogsHidden, setAdminLogsHidden] = useState<boolean>(() => {
    try {
      return localStorage.getItem('grove_admin_logs_hidden') === '1';
    } catch {
      return false;
    }
  });
  const adminLogBoxRef = useRef<HTMLDivElement | null>(null);
  const adminLogStickBottomRef = useRef<boolean>(true);

  const toggleAdminLogsHidden = () => {
    setAdminLogsHidden((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('grove_admin_logs_hidden', next ? '1' : '0');
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  const buildAdminHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = {
      'X-Requested-With': 'GroveSave',
    };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return headers;
  };

  const fetchAdminLogs = async (silent = false) => {
    if (!isAdmin) return;
    if (!silent) setAdminLogsLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/admin/logs?limit=250`, {
        method: 'GET',
        credentials: 'include',
        headers: buildAdminHeaders(),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { logs?: AdminLogEntry[] };
      if (Array.isArray(data.logs)) {
        setAdminLogs(data.logs);
      }
    } catch {
      // ignore transient network errors on background log polling
    } finally {
      if (!silent) setAdminLogsLoading(false);
    }
  };

  useEffect(() => {
    if (!isAdmin) {
      setAdminLogs([]);
      return;
    }
    if (adminLogsHidden || !isActiveTab) return;
    void fetchAdminLogs(false);
    if (adminLogsPaused) return;
    const intervalId = window.setInterval(() => {
      void fetchAdminLogs(true);
    }, 3000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [isAdmin, isActiveTab, authToken, apiBase, adminLogsPaused, adminLogsHidden]);

  const filteredAdminLogs =
    adminLogLevel === 'all'
      ? adminLogs
      : adminLogs.filter((entry) => entry.level === adminLogLevel);

  useEffect(() => {
    const box = adminLogBoxRef.current;
    if (!box || !adminLogStickBottomRef.current) return;
    box.scrollTop = box.scrollHeight;
  }, [filteredAdminLogs.length, adminLogLevel]);

  const handleAdminLogScroll = () => {
    const box = adminLogBoxRef.current;
    if (!box) return;
    const distanceFromBottom = box.scrollHeight - box.scrollTop - box.clientHeight;
    adminLogStickBottomRef.current = distanceFromBottom < 32;
  };

  const handleClearAdminLogs = async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch(`${apiBase}/api/admin/logs`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildAdminHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as { logs?: AdminLogEntry[] };
        setAdminLogs(Array.isArray(data.logs) ? data.logs : []);
      }
    } catch {
      // ignore
    }
  };

  const handleCopyAdminLogs = async () => {
    if (filteredAdminLogs.length === 0) return;
    const text = filteredAdminLogs
      .map((entry) => {
        const time = entry.timestamp.slice(11, 19);
        return `${time} [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}`;
      })
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setAdminLogsCopied(true);
      window.setTimeout(() => setAdminLogsCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const providerGlow: ProviderGlow =
    isYouTubeMusicUrlString(urlInput) ||
    media?.providerGlow === 'ytmusic' ||
    (media ? isYouTubeMusicUrlString(media.url) : false)
      ? 'ytmusic'
      : isYouTubeUrlString(urlInput) || media?.providerGlow === 'red'
        ? 'red'
        : isInstagramUrlString(urlInput) || media?.providerGlow === 'instagram'
          ? 'instagram'
          : isTikTokUrlString(urlInput) || media?.providerGlow === 'tiktok'
            ? 'tiktok'
            : isXUrlString(urlInput) || media?.providerGlow === 'x'
              ? 'x'
              : isPinterestUrlString(urlInput) || media?.providerGlow === 'pinterest'
                ? 'pinterest'
                : isAparatUrlString(urlInput) || media?.providerGlow === 'aparat'
                  ? 'aparat'
                  : isGooglePlayUrlString(urlInput) || media?.providerGlow === 'googleplay'
                    ? 'googleplay'
                    : 'default';

  useEffect(() => {
    onProviderGlowChange(providerGlow);
  }, [providerGlow, onProviderGlowChange]);

  useEffect(() => {
    setSelectedQuality(defaultQuality === 'audio' ? '1080p' : defaultQuality);
  }, [defaultQuality]);

  useEffect(() => {
    const activeThumb = galleryThumbRefs.current[imagePageIdx];
    if (activeThumb) {
      activeThumb.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [imagePageIdx, showPlayer, previewTab]);

  useEffect(() => {
    if (!isActiveTab && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }
  }, [isActiveTab]);

  useEffect(() => {
    onDownloadStateChange?.({
      active: jobStage === 'downloading' || jobStage === 'processing',
      progress: jobProgress,
      stage: jobStage,
    });
  }, [jobStage, jobProgress, onDownloadStateChange]);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }
      if (historyCopyTimerRef.current !== null) {
        window.clearTimeout(historyCopyTimerRef.current);
      }
    };
  }, []);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const inspectUrl = async (targetRaw: string, force = false) => {
    const trimmed = targetRaw.trim();
    if (!trimmed) return;
    const marketMatch = trimmed.match(/market:\/\/details\?([^\s]+)/i);
    const preNormalized = marketMatch
      ? `https://play.google.com/store/apps/details?${marketMatch[1].replace(/[.,!?)\]'"»]+$/, '')}`
      : trimmed;
    const embeddedMatch = preNormalized.match(/https?:\/\/\S+/i);
    let normalized = (embeddedMatch ? embeddedMatch[0] : preNormalized).replace(/[.,!?)\]'"»]+$/, '');
    if (!/^https?:\/\//i.test(normalized)) {
      normalized = `https://${normalized}`;
    }
    try {
      const check = new URL(normalized);
      if (check.protocol !== 'http:' && check.protocol !== 'https:') {
        setErrorMsg(t.invalidUrlError);
        return;
      }
      normalized = check.toString();
      if ((embeddedMatch || marketMatch) && normalized !== urlInput) {
        setUrlInput(normalized);
      }
    } catch {
      setErrorMsg(t.invalidUrlError);
      return;
    }

    if (!force && lastInspectedRef.current === normalized && (media || inspecting)) return;
    lastInspectedRef.current = normalized;

    stopPolling();
    setInspecting(true);
    setErrorMsg(null);
    setJobStage('idle');
    setReadyJob(null);
    setSavedConfirmed(false);
    setImgFailed(false);
    setShowPlayer(false);
    setIsMainPlayerFullscreen(false);
    setImagePageIdx(0);
    setFailedGalleryIndices({});
    setPreviewTab('video');
    setAudioOnlyMode(false);
    setPlayerError(null);
    setUseYoutubeEmbed(false);
    setEmbedYoutubeId(null);
    setSelectedAudioFormatId('');
    setSelectedSubtitle(null);
    setSubFilter('');
    setShowAutoSubs(false);
    setShowAllApkVersions(false);
    setExpandedWhatsNewCode(null);
    playbackPositionRef.current = 0;
    setResumeStartSeconds(0);

    try {
      const res = await fetch(`${apiBase}/api/media/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: normalized }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(formatUserSafeError(data.error, t.inspectFailed, isAdmin));
        setMedia(null);
        lastInspectedRef.current = '';
      } else {
        const audioTracks: MediaAudioTrack[] = Array.isArray(data.audioTracks) ? data.audioTracks : [];
        const manualSubtitles: MediaSubtitleTrack[] = Array.isArray(data.manualSubtitles)
          ? data.manualSubtitles
          : [];
        const autoSubtitles: MediaSubtitleTrack[] = Array.isArray(data.autoSubtitles) ? data.autoSubtitles : [];
        const defaultTrack = audioTracks.find((tr) => tr.isDefault) || audioTracks[0];
        setSelectedAudioFormatId(defaultTrack ? defaultTrack.formatId : '');
        setShowAutoSubs(manualSubtitles.length === 0 && autoSubtitles.length > 0);
        const rawQualities = Array.isArray(data.qualities) ? (data.qualities as string[]) : [];
        const isYtMusic = isYouTubeMusicUrlString(normalized);
        const isDirectAudioOnly =
          data.mediaKind === 'audio' ||
          (rawQualities.length === 1 && rawQualities[0] === 'audio');
        if (isDirectAudioOnly || isYtMusic) {
          setAudioOnlyMode(true);
        }
        const filteredQualities = isDirectAudioOnly
          ? ['audio']
          : rawQualities.length > 0
            ? rawQualities.filter((q) => q !== 'audio')
            : ['2160p', '1080p', '720p', '480p', '360p'];
        const normalizedQualities = filteredQualities.length
          ? filteredQualities
          : ['1080p', '720p', '480p', '360p'];
        const qualitySizes: Record<string, number> | undefined =
          data.qualitySizes && typeof data.qualitySizes === 'object'
            ? Object.fromEntries(
                Object.entries(data.qualitySizes as Record<string, unknown>).filter(
                  ([, v]) => typeof v === 'number' && Number.isFinite(v) && v > 0
                ) as Array<[string, number]>
              )
            : undefined;
        const nextGlow: ProviderGlow = isYtMusic
          ? 'ytmusic'
          : data.providerGlow === 'red'
            ? 'red'
            : data.providerGlow === 'instagram'
              ? 'instagram'
              : data.providerGlow === 'tiktok'
                ? 'tiktok'
                : data.providerGlow === 'x'
                  ? 'x'
                  : data.providerGlow === 'pinterest'
                    ? 'pinterest'
                    : data.providerGlow === 'aparat'
                      ? 'aparat'
                      : data.providerGlow === 'googleplay'
                        ? 'googleplay'
                        : 'default';
        const safeThumb = sanitizePreviewImageUrl(data.thumbnail);
        const rawPreviewImages: unknown[] = Array.isArray(data.previewImages) ? data.previewImages : [];
        const previewSeen = new Set<string>();
        const previewImages: string[] = [];
        for (const candidate of rawPreviewImages) {
          const clean = sanitizePreviewImageUrl(candidate);
          if (clean && !previewSeen.has(clean)) {
            previewSeen.add(clean);
            previewImages.push(clean);
          }
        }
        const resolvedHasVideo = typeof data.hasVideo === 'boolean' ? data.hasVideo : true;
        if (!resolvedHasVideo && data.mediaKind === 'image' && previewImages.length === 0 && safeThumb) {
          previewImages.push(safeThumb);
        }
        const apkVersions: GooglePlayAppVersion[] | undefined = Array.isArray(data.apkVersions)
          ? (data.apkVersions as GooglePlayAppVersion[])
          : undefined;
        const appInfo: GooglePlayAppInfo | undefined =
          data.appInfo && typeof data.appInfo === 'object' ? (data.appInfo as GooglePlayAppInfo) : undefined;
        setSelectedQuality((prev) => (normalizedQualities.includes(prev) ? prev : normalizedQualities[0]));
        setMedia({
          url: normalized,
          title: data.title,
          author: data.author,
          durationSeconds: data.durationSeconds,
          thumbnail: safeThumb || previewImages[0] || null,
          previewImages,
          providerGlow: nextGlow,
          isVertical: Boolean(data.isVertical) || isYouTubeShortsUrlString(normalized),
          mediaKind: typeof data.mediaKind === 'string' ? data.mediaKind : undefined,
          hasVideo: resolvedHasVideo,
          fileExt: typeof data.fileExt === 'string' ? data.fileExt : undefined,
          mimeType: typeof data.mimeType === 'string' ? data.mimeType : undefined,
          itemCount: typeof data.itemCount === 'number' ? data.itemCount : undefined,
          qualities: normalizedQualities,
          qualitySizes,
          appInfo,
          apkVersions,
          engineMode: data.engineMode,
          audioTracks,
          manualSubtitles,
          autoSubtitles,
        });
        if (data.mediaKind !== 'app' && !resolvedHasVideo && (previewImages.length > 0 || safeThumb)) {
          setShowPlayer(true);
        }
      }
    } catch {
      setErrorMsg(t.inspectFailed);
      setMedia(null);
      lastInspectedRef.current = '';
    } finally {
      setInspecting(false);
    }
  };

  useEffect(() => {
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setMedia(null);
      setErrorMsg(null);
      setJobStage('idle');
      setReadyJob(null);
      lastInspectedRef.current = '';
      stopPolling();
      return;
    }
    if (!/https?:\/\/[^\s.]+\.[^\s]+/i.test(trimmed) && !/^market:\/\/details\?/i.test(trimmed)) return;
    if (lastInspectedRef.current === trimmed) return;
    const timer = setTimeout(() => {
      inspectUrl(trimmed);
    }, 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlInput]);

  const handledExternalNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!externalUrlRequest?.url) return;
    if (handledExternalNonceRef.current === externalUrlRequest.nonce) return;
    handledExternalNonceRef.current = externalUrlRequest.nonce;
    setUrlInput(externalUrlRequest.url);
    void inspectUrl(externalUrlRequest.url, true);
    onExternalUrlConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalUrlRequest]);

  const handlePaste = async () => {
    setErrorMsg(null);
    try {
      const text = await navigator.clipboard.readText();
      const trimmed = text?.trim();
      if (trimmed) {
        setUrlInput(trimmed);
        triggerPasteShine();
        await inspectUrl(trimmed);
      }
    } catch {
      setErrorMsg(t.clipboardBlocked);
    }
  };

  const handleClear = () => {
    stopPolling();
    setUrlInput('');
    setMedia(null);
    setErrorMsg(null);
    setJobStage('idle');
    setReadyJob(null);
    setSavedConfirmed(false);
    lastInspectedRef.current = '';
  };

  const handleQualitySelect = (q: string) => {
    if (showPlayer) {
      const pos = Math.max(playbackPositionRef.current || 0, videoRef.current?.currentTime || 0);
      setResumeStartSeconds(Math.floor(pos));
    }
    setPlayerError(null);
    setUseYoutubeEmbed(false);
    setAudioOnlyMode(false);
    setSelectedQuality(q);
    if (readyJob && readyJob.quality !== q) {
      setJobStage('idle');
      setReadyJob(null);
      setSavedConfirmed(false);
    }
  };

  const handleAudioTrackSelect = (formatId: string) => {
    if (showPlayer) {
      const pos = Math.max(playbackPositionRef.current || 0, videoRef.current?.currentTime || 0);
      setResumeStartSeconds(Math.floor(pos));
    }
    setPlayerError(null);
    setUseYoutubeEmbed(false);
    setSelectedAudioFormatId(formatId);
    if (readyJob) {
      setJobStage('idle');
      setReadyJob(null);
      setSavedConfirmed(false);
    }
  };

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !showPlayer) return;
    const tracks = vid.textTracks;
    for (let i = 0; i < tracks.length; i++) {
      tracks[i].mode = selectedSubtitle ? 'showing' : 'disabled';
    }
  }, [selectedSubtitle, showPlayer]);

  const startAppDownload = async (
    targetUrl: string,
    title: string,
    quality: string,
    thumb: string | null,
    author: string,
    audioFormatId?: string,
    autoCopyOnReady = false
  ) => {
    stopPolling();
    setJobStage('downloading');
    setJobProgress(4);
    setJobBytes(0);
    setReadyJob(null);
    setSavedConfirmed(false);
    setErrorMsg(null);

    try {
      const res = await fetch(`${apiBase}/api/media/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: targetUrl,
          quality,
          title,
          author,
          ...(audioFormatId ? { audioFormatId } : {}),
        }),
      });
      const data = (await res.json()) as { jobId?: string; error?: string };
      if (!res.ok || !data.jobId) {
        throw new Error(data.error || 'Prepare failed');
      }

      const jobId = data.jobId;
      activeJobIdRef.current = jobId;
      pollTimerRef.current = window.setInterval(async () => {
        try {
          const statusRes = await fetch(`${apiBase}/api/media/jobs/${encodeURIComponent(jobId)}`);
          if (!statusRes.ok) {
            throw new Error('Status failed');
          }
          const job = (await statusRes.json()) as {
            status: 'downloading' | 'processing' | 'ready' | 'cancelled' | 'error';
            progress: number;
            downloadedBytes: number;
            totalBytes: number | null;
            error?: string;
            fileId?: string | null;
            downloadPath?: string;
            mimeType?: string;
            fileName?: string;
          };

          setJobProgress(job.progress || 0);
          setJobBytes(job.downloadedBytes || 0);

          if (job.status === 'processing') {
            setJobStage('processing');
          } else if (job.status === 'downloading') {
            setJobStage('downloading');
          } else if (job.status === 'ready') {
            stopPolling();
            activeJobIdRef.current = null;
            const finalSize = job.totalBytes || job.downloadedBytes || 0;
            const completed: ReadyJob = {
              jobId,
              url: targetUrl,
              title,
              author,
              quality,
              sizeBytes: finalSize,
              thumbnail: thumb,
              fileId: job.fileId ?? null,
              downloadPath: job.downloadPath,
            };
            setReadyJob(completed);
            setJobProgress(100);
            setJobStage('ready');
            navigator.vibrate?.(30);

            // Prevent duplicate history entries - only add if not already in history
            const fallbackMime =
              job.mimeType ||
              (media?.url === targetUrl
                ? media.mimeType || (media.fileExt === 'zip' ? 'application/zip' : undefined)
                : undefined);
            const newHistoryId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            onAddHistory({
              id: newHistoryId,
              jobId,
              ...(job.fileId ? { fileId: job.fileId } : {}),
              ...(fallbackMime ? { mimeType: fallbackMime } : {}),
              ...(job.fileName ? { fileName: job.fileName } : {}),
              url: targetUrl,
              title,
              author,
              quality,
              sizeBytes: finalSize,
              thumbnail: thumb,
              savedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            });

            if (autoCopyOnReady) {
              const path = completed.downloadPath
                ? `${apiBase}${completed.downloadPath}`
                : completed.fileId
                  ? `${apiBase}/api/download/${encodeURIComponent(completed.fileId)}`
                  : `${apiBase}/api/media/files/${encodeURIComponent(jobId)}`;
              const absolute = toAbsoluteUrl(path);
              void copyTextToClipboard(absolute).then((ok) => {
                if (ok) {
                  setLinkCopied(true);
                  window.setTimeout(() => setLinkCopied(false), 2000);
                  markHistoryCopied(newHistoryId);
                }
              });
            }
          } else if (job.status === 'cancelled') {
            stopPolling();
            activeJobIdRef.current = null;
            setCancellingJob(false);
            setJobStage('idle');
            setJobProgress(0);
            setJobBytes(0);
          } else if (job.status === 'error') {
            stopPolling();
            activeJobIdRef.current = null;
            setJobStage('idle');
            setErrorMsg(formatUserSafeError(job.error, t.downloadFailed, isAdmin));
          }
        } catch {
          stopPolling();
          activeJobIdRef.current = null;
          setJobStage('idle');
          setErrorMsg(t.downloadFailed);
        }
      }, 350);
    } catch {
      activeJobIdRef.current = null;
      setJobStage('idle');
      setErrorMsg(t.downloadFailed);
    }
  };

  const cancelActiveDownload = async () => {
    const currentJobId = activeJobIdRef.current;
    setCancellingJob(true);
    stopPolling();
    activeJobIdRef.current = null;
    if (currentJobId) {
      try {
        await fetch(`${apiBase}/api/media/jobs/${encodeURIComponent(currentJobId)}/cancel`, {
          method: 'POST',
        });
      } catch {
        // Reset UI cleanly even if request fails
      }
    }
    setCancellingJob(false);
    setJobStage('idle');
    setJobProgress(0);
    setJobBytes(0);
    setReadyJob(null);
  };

  const isTelegramReady = Boolean(readyJob?.fileId);

  const triggerFileSaveFromSite = async (jobId: string, fileId?: string | null) => {
    const href = fileId
      ? `${apiBase}/api/download/${encodeURIComponent(fileId)}`
      : `${apiBase}/api/media/files/${encodeURIComponent(jobId)}`;
    // The endpoint answers failures with JSON. Triggering the save blindly would
    // make the browser store that error document as `<uuid>.json`, so check the
    // link first and surface the real message instead.
    try {
      const probe = await fetch(href, { method: 'HEAD' });
      if (!probe.ok) {
        // Errors are JSON, so a one-byte range request reads the reason without
        // pulling the media itself.
        let detail = '';
        try {
          const failed = await fetch(href, { headers: { Range: 'bytes=0-0' } });
          const body = (await failed.json()) as { error?: string };
          if (typeof body?.error === 'string') detail = body.error;
        } catch {
          // Not JSON or not reachable: fall back to the generic message.
        }
        setErrorMsg(formatUserSafeError(detail, t.downloadFailed, isAdmin));
        return;
      }
    } catch {
      setErrorMsg(t.downloadFailed);
      return;
    }
    const link = document.createElement('a');
    link.href = href;
    link.download = '';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setSavedConfirmed(true);
    navigator.vibrate?.(30);
  };

  const toAbsoluteUrl = (path: string): string =>
    /^https?:\/\//i.test(path) ? path : `${window.location.origin}${path}`;

  const copyTextToClipboard = async (text: string): Promise<boolean> => {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback
      }
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.className = 'fixed -top-[9999px] -left-[9999px] opacity-0 pointer-events-none';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, textarea.value.length);
      const ok = document.execCommand('copy');
      textarea.remove();
      return ok;
    } catch {
      return false;
    }
  };

  const markHistoryCopied = (itemId: string) => {
    setCopiedHistoryId(itemId);
    if (historyCopyTimerRef.current !== null) {
      window.clearTimeout(historyCopyTimerRef.current);
    }
    historyCopyTimerRef.current = window.setTimeout(() => {
      setCopiedHistoryId((curr) => (curr === itemId ? null : curr));
      historyCopyTimerRef.current = null;
    }, 2000);
  };

  const copyReadyDownloadLink = async () => {
    if (!readyJob) return;
    const path = readyJob.downloadPath
      ? `${apiBase}${readyJob.downloadPath}`
      : `${apiBase}/api/media/files/${encodeURIComponent(readyJob.jobId)}`;
    const absolute = toAbsoluteUrl(path);
    const ok = await copyTextToClipboard(absolute);
    if (ok) {
      setSavedConfirmed(true);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    } else {
      setErrorMsg(t.clipboardBlocked);
    }
  };

  const postTelegramSend = async (payload: {
    jobId?: string;
    fileId?: string | null;
    historyItemId?: string;
  }): Promise<{
    ok: boolean;
    error?: string;
    code?: string;
    botUsername?: string | null;
  }> => {
    try {
      const res = await fetch(`${apiBase}/api/user/telegram-send`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'GroveSave',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({
          ...(payload.jobId ? { jobId: payload.jobId } : {}),
          ...(payload.fileId ? { fileId: payload.fileId } : {}),
          ...(payload.historyItemId ? { historyItemId: payload.historyItemId } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        error?: string;
        code?: string;
        botUsername?: string | null;
      } | null;
      if (!res.ok || !data?.success) {
        return {
          ok: false,
          error: data?.error || t.sendToTelegramFailed,
          code: data?.code,
          botUsername: data?.botUsername ?? null,
        };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: t.sendToTelegramFailed };
    }
  };

  const handleSendReadyToTelegram = async () => {
    if (!readyJob || readyTgSending || isGuest) return;
    setReadyTgNotice(null);
    if (!userTelegramId) {
      setReadyTgNotice({ type: 'info', text: t.sendToTelegramNoId, needsSettings: true });
      return;
    }
    setReadyTgSending(true);
    const res = await postTelegramSend({
      jobId: readyJob.jobId,
      fileId: readyJob.fileId ?? null,
    });
    setReadyTgSending(false);
    if (res.ok) {
      setReadyTgSent(true);
      window.setTimeout(() => setReadyTgSent(false), 3000);
    } else {
      setReadyTgNotice({
        type: res.code === 'NO_TELEGRAM_ID' ? 'info' : 'error',
        text: res.code === 'NO_TELEGRAM_ID' ? t.sendToTelegramNoId : res.error || t.sendToTelegramFailed,
        needsSettings: res.code === 'NO_TELEGRAM_ID',
        botUsername: res.botUsername ?? null,
      });
    }
  };

  const handleSendHistoryToTelegram = async (item: SavedItem): Promise<boolean> => {
    if (sendingHistoryTgId || isGuest) return false;
    setHistoryTgNotice(null);
    if (!userTelegramId) {
      setHistoryTgNotice({ type: 'info', text: t.sendToTelegramNoId, needsSettings: true });
      return false;
    }
    setSendingHistoryTgId(item.id);
    const res = await postTelegramSend({
      historyItemId: item.id,
      jobId: item.jobId,
      fileId: item.fileId ?? null,
    });
    setSendingHistoryTgId(null);
    if (res.ok) {
      setSentHistoryTgId(item.id);
      window.setTimeout(() => {
        setSentHistoryTgId((curr) => (curr === item.id ? null : curr));
      }, 3000);
      return true;
    }
    setHistoryTgNotice({
      type: res.code === 'NO_TELEGRAM_ID' ? 'info' : 'error',
      text: res.code === 'NO_TELEGRAM_ID' ? t.sendToTelegramNoId : res.error || t.sendToTelegramFailed,
      needsSettings: res.code === 'NO_TELEGRAM_ID',
      botUsername: res.botUsername ?? null,
    });
    return false;
  };

  const handleHistoryCopyLink = async (item: SavedItem): Promise<boolean> => {
    setErrorMsg(null);
    if (item.fileId) {
      const absolute = toAbsoluteUrl(`${apiBase}/api/download/${encodeURIComponent(item.fileId)}`);
      const ok = await copyTextToClipboard(absolute);
      if (ok) {
        markHistoryCopied(item.id);
        return true;
      }
      setErrorMsg(t.clipboardBlocked);
      return false;
    }

    if (item.jobId && readyJob?.jobId === item.jobId) {
      const path = readyJob.downloadPath
        ? `${apiBase}${readyJob.downloadPath}`
        : `${apiBase}/api/media/files/${encodeURIComponent(readyJob.jobId)}`;
      const ok = await copyTextToClipboard(toAbsoluteUrl(path));
      if (ok) {
        markHistoryCopied(item.id);
        return true;
      }
      setErrorMsg(t.clipboardBlocked);
      return false;
    }

    if (item.jobId) {
      setCopyingHistoryId(item.id);
      try {
        const check = await fetch(`${apiBase}/api/media/jobs/${encodeURIComponent(item.jobId)}`);
        if (check.ok) {
          const data = (await check.json()) as {
            status?: string;
            fileId?: string | null;
            downloadPath?: string;
          };
          if (data.status === 'ready') {
            const path = data.downloadPath
              ? `${apiBase}${data.downloadPath}`
              : data.fileId
                ? `${apiBase}/api/download/${encodeURIComponent(data.fileId)}`
                : `${apiBase}/api/media/files/${encodeURIComponent(item.jobId)}`;
            const ok = await copyTextToClipboard(toAbsoluteUrl(path));
            if (ok) {
              markHistoryCopied(item.id);
              return true;
            }
            setErrorMsg(t.clipboardBlocked);
            return false;
          }
        }
      } catch {
        // Re-prepare below if expired
      } finally {
        setCopyingHistoryId((curr) => (curr === item.id ? null : curr));
      }
    }

    const nextQuality =
      item.quality === 'audio' || item.quality === 'best'
        ? defaultQuality === 'audio'
          ? '1080p'
          : defaultQuality
        : item.quality;
    setUrlInput(item.url);
    setSelectedQuality(nextQuality);
    setAudioOnlyMode(item.quality === 'audio');
    void startAppDownload(item.url, item.title, item.quality, item.thumbnail, item.author, undefined, true);
    return false;
  };

  const handleHistoryDownload = async (item: SavedItem) => {
    if (item.jobId) {
      try {
        const check = await fetch(`${apiBase}/api/media/jobs/${encodeURIComponent(item.jobId)}`);
        if (check.ok) {
          const data = (await check.json()) as { status?: string; fileId?: string | null };
          if (data.status === 'ready') {
            triggerFileSaveFromSite(item.jobId, data.fileId);
            return;
          }
        }
      } catch {
        // Re-prepare below if expired
      }
    }
    const nextQuality =
      item.quality === 'audio' || item.quality === 'best'
        ? defaultQuality === 'audio'
          ? '1080p'
          : defaultQuality
        : item.quality;
    setUrlInput(item.url);
    setSelectedQuality(nextQuality);
    setAudioOnlyMode(item.quality === 'audio');
    startAppDownload(item.url, item.title, item.quality, item.thumbnail, item.author);
  };

  const closeHistoryPlayer = () => {
    setHistoryPlayer(null);
    onPopBackOverlay?.();
  };

  const buildHistoryMusicTrack = (entry: SavedItem, directAudioUrl?: string | null): MusicTrack => ({
    id: entry.id,
    url: entry.url,
    title: entry.title,
    artist: entry.author || t.recentSaves,
    artwork: resolveHistoryThumbSrc(entry, apiBase),
    youtubeId: extractClientYouTubeId(entry.url),
    directAudioUrl: directAudioUrl || null,
    jobId: entry.jobId || null,
    source: 'history',
  });

  const isSavedItemLikelyAudio = (entry: SavedItem): boolean => {
    const mime = (entry.mimeType || '').toLowerCase();
    const nameOrUrl = (entry.fileName || entry.url).toLowerCase();
    return (
      mime.startsWith('audio/') ||
      /\.(mp3|m4a|ogg|opus|wav|flac|aac)(\?|$|#)/i.test(nameOrUrl) ||
      entry.quality === 'audio'
    );
  };

  const handleHistoryPlay = async (item: SavedItem) => {
    if (activeMusicTrack?.id === item.id) {
      toggleMusicPlayPause();
      return;
    }

    const buildAudioQueueImmediate = (currentItemDirectUrl?: string | null): MusicTrack[] => {
      return history
        .filter(
          (entry) =>
            entry.id === item.id ||
            (!isHistoryItemNonPlayable(entry) && isSavedItemLikelyAudio(entry))
        )
        .map((entry) => {
          if (entry.id === item.id) {
            return buildHistoryMusicTrack(entry, currentItemDirectUrl);
          }
          const siblingDirect = entry.fileId
            ? `${apiBase}/api/download/${encodeURIComponent(entry.fileId)}?inline=1`
            : null;
          return buildHistoryMusicTrack(entry, siblingDirect);
        });
    };

    if (!isHistoryItemNonPlayable(item) && isSavedItemLikelyAudio(item)) {
      if (historyPlayer) {
        closeHistoryPlayer();
      }
      const directAudioUrl = item.fileId
        ? `${apiBase}/api/download/${encodeURIComponent(item.fileId)}?inline=1`
        : null;
      playMusicTrack(
        buildHistoryMusicTrack(item, directAudioUrl),
        buildAudioQueueImmediate(directAudioUrl),
        { expand: false }
      );
      return;
    }

    if (historyPlayer?.item.id === item.id && !historyPlayer.error) {
      closeHistoryPlayer();
      return;
    }

    const hadInlinePlayer = Boolean(historyPlayer);
    if (!hadInlinePlayer) {
      onPushBackOverlay?.(() => setHistoryPlayer(null));
    }

    setHistoryPlayer({
      item,
      src: '',
      kind: item.quality === 'audio' ? 'audio' : 'video',
      fromTelegram: Boolean(item.fileId),
      loading: true,
      error: null,
    });

    try {
      let resolvedFileId = item.fileId || null;
      let resolvedMime = (item.mimeType || '').toLowerCase();
      let resolvedName = (item.fileName || '').toLowerCase();
      let localJobReadyPath: string | null = null;

      if (item.jobId) {
        try {
          const check = await fetch(`${apiBase}/api/media/jobs/${encodeURIComponent(item.jobId)}`);
          if (check.ok) {
            const data = (await check.json()) as {
              status?: string;
              fileId?: string | null;
              mimeType?: string;
              fileName?: string;
              downloadPath?: string;
            };
            if (!resolvedFileId && typeof data.fileId === 'string' && data.fileId) {
              resolvedFileId = data.fileId;
            }
            if (!resolvedMime && typeof data.mimeType === 'string') {
              resolvedMime = data.mimeType.toLowerCase();
            }
            if (!resolvedName && typeof data.fileName === 'string') {
              resolvedName = data.fileName.toLowerCase();
            }
            if (data.status === 'ready' && typeof data.downloadPath === 'string' && data.downloadPath.startsWith('/api/media/files/')) {
              localJobReadyPath = `${apiBase}${data.downloadPath}?inline=1`;
            }
          }
        } catch {
          // Continue to stream fallback
        }
      }

      if (resolvedFileId) {
        try {
          const infoRes = await fetch(`${apiBase}/api/download/${encodeURIComponent(resolvedFileId)}/info`);
          if (infoRes.ok) {
            const info = (await infoRes.json()) as { mimeType?: string; fileName?: string };
            if (typeof info.mimeType === 'string') resolvedMime = info.mimeType.toLowerCase();
            if (typeof info.fileName === 'string') resolvedName = info.fileName.toLowerCase();
          }
        } catch {
          // Keep existing metadata
        }
      }

      const nameOrUrl = resolvedName || item.url.toLowerCase();
      const isZipFile = resolvedMime === 'application/zip' || /\.zip(\?|$|#)/i.test(nameOrUrl);
      const isNonStreamableFile = isHistoryItemNonPlayable({
        ...item,
        mimeType: resolvedMime || item.mimeType,
        fileName: resolvedName || item.fileName,
      });

      if (isNonStreamableFile) {
        setHistoryPlayer({
          item,
          src: '',
          kind: 'video',
          fromTelegram: Boolean(resolvedFileId),
          loading: false,
          error: isZipFile ? t.historyZipUnsupported : t.historyFileUnsupported,
        });
        return;
      }

      const classifyPlayableKind = (): 'video' | 'audio' | 'image' => {
        if (
          resolvedMime.startsWith('image/') ||
          /\.(png|jpe?g|webp|gif|avif|svg|bmp|ico)(\?|$)/i.test(nameOrUrl)
        ) {
          return 'image';
        }
        if (
          resolvedMime.startsWith('audio/') ||
          /\.(mp3|m4a|ogg|opus|wav|flac|aac)(\?|$)/i.test(nameOrUrl) ||
          item.quality === 'audio'
        ) {
          return 'audio';
        }
        return 'video';
      };

      const detectedKind = classifyPlayableKind();
      const buildAudioQueue = (currentItemDirectUrl?: string | null): MusicTrack[] => {
        const audioSiblings = history
          .filter(
            (entry) =>
              entry.id === item.id ||
              (!isHistoryItemNonPlayable(entry) && isSavedItemLikelyAudio(entry))
          )
          .map((entry) => {
            if (entry.id === item.id) {
              return buildHistoryMusicTrack(entry, currentItemDirectUrl);
            }
            const siblingDirect = entry.fileId
              ? `${apiBase}/api/download/${encodeURIComponent(entry.fileId)}?inline=1`
              : null;
            return buildHistoryMusicTrack(entry, siblingDirect);
          });
        return audioSiblings;
      };

      if (resolvedFileId || localJobReadyPath) {
        const streamUrl = resolvedFileId
          ? `${apiBase}/api/download/${encodeURIComponent(resolvedFileId)}?inline=1`
          : (localJobReadyPath as string);
        const probe = await fetch(streamUrl, { method: 'HEAD' });
        if (!probe.ok) {
          let detail = '';
          try {
            const failed = await fetch(streamUrl, { headers: { Range: 'bytes=0-0' } });
            const body = (await failed.json()) as { error?: string };
            if (typeof body?.error === 'string') detail = body.error;
          } catch {
            // ignore
          }
          setHistoryPlayer({
            item,
            src: '',
            kind: 'video',
            fromTelegram: Boolean(resolvedFileId),
            loading: false,
            error: formatUserSafeError(detail, t.historyStreamError, isAdmin),
          });
          return;
        }

        if (detectedKind === 'audio') {
          setHistoryPlayer(null);
          if (!hadInlinePlayer) {
            onPopBackOverlay?.();
          }
          playMusicTrack(
            buildHistoryMusicTrack(item, streamUrl),
            buildAudioQueue(streamUrl),
            { expand: false }
          );
          return;
        }

        setHistoryPlayer({
          item,
          src: streamUrl,
          kind: detectedKind,
          fromTelegram: Boolean(resolvedFileId),
          loading: false,
          error: null,
        });
        return;
      }

      if (detectedKind === 'image') {
        setHistoryPlayer({
          item,
          src: `${apiBase}/api/media/thumbnail?url=${encodeURIComponent(item.url)}`,
          kind: 'image',
          fromTelegram: false,
          loading: false,
          error: null,
        });
        return;
      }

      if (detectedKind === 'audio') {
        setHistoryPlayer(null);
        if (!hadInlinePlayer) {
          onPopBackOverlay?.();
        }
        playMusicTrack(
          buildHistoryMusicTrack(item, null),
          buildAudioQueue(null),
          { expand: false }
        );
        return;
      }

      // Fallback when fileId is not directly attached: /api/media/stream also checks persisted Telegram files by jobId or URL+quality
      const streamQuality = item.quality === 'audio' ? '360p' : item.quality;
      const fallbackUrl = `${apiBase}/api/media/stream?url=${encodeURIComponent(
        item.url
      )}&quality=${encodeURIComponent(streamQuality)}${
        item.jobId ? `&jobId=${encodeURIComponent(item.jobId)}` : ''
      }`;
      setHistoryPlayer({
        item,
        src: fallbackUrl,
        kind: 'video',
        fromTelegram: false,
        loading: false,
        error: null,
      });
    } catch {
      setHistoryPlayer({
        item,
        src: '',
        kind: 'video',
        fromTelegram: Boolean(item.fileId),
        loading: false,
        error: t.historyStreamError,
      });
    }
  };

  const handleHistoryDelete = (item: SavedItem) => {
    if (historyPlayer?.item.id === item.id) {
      closeHistoryPlayer();
    }
    if (activeMusicTrack?.source === 'history' && activeMusicTrack.id !== item.id) {
      removeMusicFromQueue(item.id);
    }
    onDeleteHistoryItem?.(item.id);
  };

  const handleSubmitInspect = (e: React.FormEvent) => {
    e.preventDefault();
    inspectUrl(urlInput, true);
  };

  const isSocialMedia = Boolean(
    media &&
      (['instagram', 'tiktok', 'x', 'pinterest'].includes(media.providerGlow) ||
        isInstagramUrlString(media.url) ||
        isTikTokUrlString(media.url) ||
        isXUrlString(media.url) ||
        isPinterestUrlString(media.url))
  ) ||
    isInstagramUrlString(urlInput) ||
    isTikTokUrlString(urlInput) ||
    isXUrlString(urlInput) ||
    isPinterestUrlString(urlInput);

  const isGooglePlayApp = Boolean(media?.mediaKind === 'app' && media.appInfo);
  const isYouTubeMusicTrack = Boolean(
    media && (media.providerGlow === 'ytmusic' || isYouTubeMusicUrlString(media.url))
  );
  const availableQualities = (media?.qualities || ['2160p', '1080p', '720p', '480p', '360p']).filter(
    (q) => q !== 'audio' && q !== 'best'
  );
  const effectiveDownloadQuality = isGooglePlayApp
    ? selectedQuality
    : audioOnlyMode
      ? 'audio'
      : isSocialMedia || availableQualities.length === 0
        ? 'best'
        : selectedQuality;
  const isBusy = jobStage === 'downloading' || jobStage === 'processing';

  return (
    <div className="max-w-6xl mx-auto pb-2 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
      {/* Main Downloader Column */}
      <div className="lg:col-span-7 space-y-6">
        <div className="space-y-2 pt-1">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-black dark:text-white text-balance">
            {t.heroTitle}
          </h1>
          <p className="text-sm text-zinc-700 dark:text-zinc-300 leading-relaxed max-w-xl">
            {t.heroSubtitle}
          </p>
        </div>

        {/* Link Input Card with Dynamic White / Red / YTMusic / Instagram Neon Aura */}
        <form onSubmit={handleSubmitInspect} className="relative">
          <div
            aria-hidden="true"
            className={`absolute -inset-2 rounded-3xl blur-2xl transition-all duration-500 pointer-events-none ${
              providerGlow === 'red'
                ? 'bg-red-600/35 dark:bg-red-600/45 opacity-100 scale-[1.01]'
                : providerGlow === 'ytmusic'
                  ? 'bg-gradient-to-r from-rose-600/45 via-red-500/50 to-pink-500/45 dark:from-rose-600/50 dark:via-red-500/55 dark:to-pink-500/50 opacity-100 scale-[1.01]'
                  : providerGlow === 'instagram'
                    ? 'bg-gradient-to-r from-[#f58529]/45 via-[#dd2a7b]/50 to-[#8134af]/45 dark:from-[#f58529]/50 dark:via-[#dd2a7b]/55 dark:to-[#8134af]/50 opacity-100 scale-[1.01]'
                    : providerGlow === 'tiktok'
                      ? 'bg-gradient-to-r from-[#25f4ee]/45 via-[#fe2c55]/50 to-[#25f4ee]/45 dark:from-[#25f4ee]/50 dark:via-[#fe2c55]/55 dark:to-[#25f4ee]/50 opacity-100 scale-[1.01]'
                      : providerGlow === 'x'
                        ? 'bg-gradient-to-r from-[#1da1f2]/45 via-[#00b4d8]/50 to-[#1da1f2]/45 dark:from-[#1da1f2]/50 dark:via-[#00b4d8]/55 dark:to-[#1da1f2]/50 opacity-100 scale-[1.01]'
                        : providerGlow === 'pinterest'
                          ? 'bg-gradient-to-r from-[#e60023]/45 via-[#bd081c]/50 to-[#ff4d5a]/45 dark:from-[#e60023]/50 dark:via-[#bd081c]/55 dark:to-[#ff4d5a]/50 opacity-100 scale-[1.01]'
                          : providerGlow === 'aparat'
                            ? 'bg-gradient-to-r from-[#ed145b]/45 via-[#ff3b7f]/50 to-[#ed145b]/45 dark:from-[#ed145b]/50 dark:via-[#ff3b7f]/55 dark:to-[#ed145b]/50 opacity-100 scale-[1.01]'
                            : providerGlow === 'googleplay'
                              ? 'bg-gradient-to-r from-[#01875f]/45 via-[#10b981]/50 to-[#06b6d4]/45 dark:from-[#01875f]/50 dark:via-[#10b981]/55 dark:to-[#06b6d4]/50 opacity-100 scale-[1.01]'
                              : 'bg-black/5 dark:bg-white/20 opacity-85'
            }`}
          />

          <div
            className={`relative rounded-2xl p-3 backdrop-blur-2xl backdrop-saturate-150 bg-white/60 dark:bg-white/[0.06] border border-white/75 dark:border-white/15 ring-1 ring-inset ring-black/[0.04] dark:ring-white/[0.08] transition-colors duration-300 ${
              pasteShineActive ? 'shine ' : ''
            }${
              providerGlow === 'red'
                ? 'neon-red-box'
                : providerGlow === 'ytmusic'
                  ? 'neon-ytmusic-box'
                  : providerGlow === 'instagram'
                    ? 'neon-instagram-box'
                    : providerGlow === 'tiktok'
                      ? 'neon-tiktok-box'
                      : providerGlow === 'x'
                        ? 'neon-x-box'
                        : providerGlow === 'pinterest'
                          ? 'neon-pinterest-box'
                          : providerGlow === 'aparat'
                            ? 'neon-aparat-box'
                            : providerGlow === 'googleplay'
                              ? 'neon-googleplay-box'
                              : 'neon-white-box'
            }`}
          >
            <div className="flex items-center gap-2">
              <input
                type="url"
                dir={urlInput ? 'ltr' : t.dir}
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                onPaste={() => triggerPasteShine()}
                placeholder={t.linkPlaceholder}
                aria-label={t.linkPlaceholder}
                className="flex-1 min-w-0 min-h-[48px] px-3 bg-transparent text-left text-sm sm:text-base text-black dark:text-white placeholder:text-zinc-500 dark:placeholder:text-zinc-300/75 focus:outline-none"
              />

              {urlInput ? (
                <motion.button
                  whileTap={{ scale: 0.94 }}
                  transition={{ duration: 0.15 }}
                  type="button"
                  onClick={handleClear}
                  aria-label={t.clear}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-500 hover:text-black dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                >
                  <X className="w-4 h-4" />
                </motion.button>
              ) : (
                <motion.button
                  whileTap={{ scale: 0.94 }}
                  transition={{ duration: 0.15 }}
                  type="button"
                  onClick={handlePaste}
                  className="min-h-[44px] px-3.5 rounded-xl bg-zinc-100 dark:bg-zinc-900 text-black dark:text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  <span>{t.paste}</span>
                </motion.button>
              )}

              <motion.button
                whileTap={{ scale: 0.94 }}
                transition={{ duration: 0.15 }}
                type="submit"
                disabled={inspecting || !urlInput.trim()}
                aria-label={t.analyze}
                className="min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold flex items-center gap-1.5 hover:opacity-90 transition-opacity disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                {inspecting ? (
                  <LottieIcon animationData={LOTTIE_ANALYZING_ORBIT} className="w-4 h-4" />
                ) : (
                  <Search className="w-4 h-4" />
                )}
                <span className="hidden sm:inline">{inspecting ? t.analyzing : t.analyze}</span>
              </motion.button>
            </div>
          </div>
        </form>

        {/* Subtle theme-matched monochrome supported platform icons */}
        <AnimeStaggerStrip
          triggerKey={providerGlow}
          className="flex items-center justify-center gap-2.5 sm:gap-3 pt-0.5 text-black/60 dark:text-white/65 select-none"
        >
          <span
            data-anime-item
            title="YouTube"
            className={`inline-flex items-center transition-colors duration-200 cursor-pointer ${
              (isYouTubeUrlString(urlInput) && !isYouTubeMusicUrlString(urlInput)) ||
              (media?.providerGlow === 'red' && !isYouTubeMusicTrack)
                ? 'text-red-500 scale-110'
                : 'hover:text-red-500 dark:hover:text-red-400'
            }`}
          >
            <svg
              className="w-4 h-4 transition-transform duration-200"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
            </svg>
          </span>
          <span className="w-1 h-1 rounded-full bg-current opacity-50" aria-hidden="true" />
          <span
            data-anime-item
            title="YouTube Music"
            className={`inline-flex items-center transition-colors duration-200 cursor-pointer ${
              isYouTubeMusicUrlString(urlInput) || isYouTubeMusicTrack
                ? 'text-rose-500 scale-110'
                : 'hover:text-rose-500 dark:hover:text-rose-400'
            }`}
          >
            <svg
              className="w-4 h-4 transition-transform duration-200"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M12 1.25A10.75 10.75 0 1 0 12 22.75A10.75 10.75 0 1 0 12 1.25ZM12 5.25A6.75 6.75 0 1 0 12 18.75A6.75 6.75 0 1 0 12 5.25ZM12 6.55A5.45 5.45 0 1 0 12 17.45A5.45 5.45 0 1 0 12 6.55ZM10.1 8.85L15.65 12L10.1 15.15V8.85Z"
              />
            </svg>
          </span>
          <span className="w-1 h-1 rounded-full bg-current opacity-50" aria-hidden="true" />
          <span
            data-anime-item
            title="Instagram"
            className={`inline-flex items-center transition-colors duration-200 cursor-pointer ${
              isInstagramUrlString(urlInput) || media?.providerGlow === 'instagram'
                ? 'text-[#dd2a7b] scale-110'
                : 'hover:text-[#dd2a7b] dark:hover:text-[#f43f5e]'
            }`}
          >
            <svg
              className="w-3.5 h-3.5 transition-transform duration-200"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
              <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
              <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
            </svg>
          </span>
          <span className="w-1 h-1 rounded-full bg-current opacity-50" aria-hidden="true" />
          <span
            data-anime-item
            title="TikTok"
            className={`inline-flex items-center transition-colors duration-200 cursor-pointer ${
              isTikTokUrlString(urlInput)
                ? 'text-cyan-400 scale-110'
                : 'hover:text-cyan-400 dark:hover:text-cyan-300'
            }`}
          >
            <svg
              className="w-3.5 h-3.5 transition-transform duration-200"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1v-3.5a6.37 6.37 0 0 0-.79-.05A6.34 6.34 0 0 0 3.15 15a6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.34-6.34V8.87a8.16 8.16 0 0 0 4.76 1.52v-3.4a4.85 4.85 0 0 1-1-.3z" />
            </svg>
          </span>
          <span className="w-1 h-1 rounded-full bg-current opacity-50" aria-hidden="true" />
          <span
            data-anime-item
            title="X"
            className={`inline-flex items-center transition-colors duration-200 cursor-pointer ${
              isXUrlString(urlInput)
                ? 'text-sky-400 scale-110'
                : 'hover:text-sky-400 dark:hover:text-sky-300'
            }`}
          >
            <svg
              className="w-3.5 h-3.5 transition-transform duration-200"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
            </svg>
          </span>
          <span className="w-1 h-1 rounded-full bg-current opacity-50" aria-hidden="true" />
          <span
            data-anime-item
            title="Pinterest"
            className={`inline-flex items-center transition-colors duration-200 cursor-pointer ${
              isPinterestUrlString(urlInput) || media?.providerGlow === 'pinterest'
                ? 'text-[#e60023] scale-110'
                : 'hover:text-[#e60023] dark:hover:text-rose-400'
            }`}
          >
            <svg
              className="w-3.5 h-3.5 transition-transform duration-200"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M12.017 2C6.486 2 2 6.486 2 12.017c0 4.249 2.64 7.878 6.364 9.338-.087-.793-.166-2.012.035-2.879.181-.781 1.169-4.956 1.169-4.956s-.298-.597-.298-1.48c0-1.387.804-2.422 1.805-2.422.851 0 1.262.639 1.262 1.405 0 .856-.545 2.136-.826 3.321-.235.993.498 1.803 1.477 1.803 1.773 0 3.136-1.87 3.136-4.568 0-2.388-1.716-4.058-4.167-4.058-2.838 0-4.504 2.129-4.504 4.33 0 .858.33 1.778.742 2.279.082.099.093.186.069.286-.076.313-.244.993-.277 1.132-.044.183-.145.222-.335.134-1.249-.581-2.03-2.407-2.03-3.874 0-3.154 2.292-6.052 6.608-6.052 3.469 0 6.165 2.473 6.165 5.776 0 3.447-2.173 6.22-5.19 6.22-1.013 0-1.965-.527-2.291-1.148l-.623 2.378c-.226.869-.835 1.958-1.244 2.621.937.29 1.931.446 2.962.446 5.531 0 10.017-4.486 10.017-10.017C22.034 6.486 17.548 2 12.017 2z" />
            </svg>
          </span>
          <span className="w-1 h-1 rounded-full bg-current opacity-50" aria-hidden="true" />
          <span
            data-anime-item
            title="Aparat"
            className={`inline-flex items-center transition-colors duration-200 cursor-pointer ${
              isAparatUrlString(urlInput) || media?.providerGlow === 'aparat'
                ? 'text-[#ed145b] scale-110'
                : 'hover:text-[#ed145b] dark:hover:text-[#ff4d88]'
            }`}
          >
            <svg
              className="w-3.5 h-3.5 transition-transform duration-200"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                fillRule="evenodd"
                d="M4.40 12.00a7.60 7.60 0 1 0 15.20 0a7.60 7.60 0 1 0 -15.20 0ZM10.95 12.00a1.05 1.05 0 1 0 2.10 0a1.05 1.05 0 1 0 -2.10 0ZM11.70 15.49a2.15 2.15 0 1 0 4.30 0a2.15 2.15 0 1 0 -4.30 0ZM6.36 13.85a2.15 2.15 0 1 0 4.30 0a2.15 2.15 0 1 0 -4.30 0ZM8.00 8.51a2.15 2.15 0 1 0 4.30 0a2.15 2.15 0 1 0 -4.30 0ZM13.34 10.15a2.15 2.15 0 1 0 4.30 0a2.15 2.15 0 1 0 -4.30 0Z"
              />
              <path
                opacity="0.72"
                d="M19.54 16.24L18.77 18.77A3.95 3.95 0 0 1 13.83 21.40L11.30 20.62A8.65 8.65 0 0 0 19.54 16.24ZM7.76 19.54L5.23 18.77A3.95 3.95 0 0 1 2.60 13.83L3.38 11.30A8.65 8.65 0 0 0 7.76 19.54ZM4.46 7.76L5.23 5.23A3.95 3.95 0 0 1 10.17 2.60L12.70 3.38A8.65 8.65 0 0 0 4.46 7.76ZM16.24 4.46L18.77 5.23A3.95 3.95 0 0 1 21.40 10.17L20.62 12.70A8.65 8.65 0 0 0 16.24 4.46Z"
              />
            </svg>
          </span>
          <span className="w-1 h-1 rounded-full bg-current opacity-50" aria-hidden="true" />
          <span
            data-anime-item
            title="Google Play"
            className={`inline-flex items-center transition-colors duration-200 cursor-pointer ${
              isGooglePlayUrlString(urlInput) || media?.providerGlow === 'googleplay'
                ? 'text-emerald-500 scale-110'
                : 'hover:text-emerald-500 dark:hover:text-emerald-400'
            }`}
          >
            <svg
              className="w-3.5 h-3.5 transition-transform duration-200"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M3.61 1.814L13.793 12 3.61 22.186a.996.996 0 0 1-.61-.92V2.734a1 1 0 0 1 .61-.92zm10.89 10.893l2.302 2.302-10.937 6.333 8.635-8.635zm3.199-3.198l2.807 1.626a1 1 0 0 1 0 1.73l-2.808 1.626L15.206 12l2.493-2.491zM5.864 2.658L16.8 8.99l-2.302 2.302-8.634-8.634z" />
            </svg>
          </span>
        </AnimeStaggerStrip>

        <AnimatePresence>
          {errorMsg && (
            <motion.div
              key="downloader-error"
              initial={{ opacity: 0, y: -6, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.985 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs font-medium text-red-700 dark:text-red-300"
            >
              {errorMsg}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Loading Shimmer */}
        <AnimatePresence mode="wait">
          {inspecting && !media && (
            <motion.div
              key="skeleton"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
              className="theme-surface rounded-2xl p-4 border border-black/10 dark:border-white/15 space-y-4 animate-pulse"
            >
              <div className="flex gap-4">
                <div className="w-28 h-20 rounded-xl bg-zinc-200 dark:bg-zinc-800 shrink-0" />
                <div className="flex-1 space-y-2.5 py-1">
                  <div className="h-4 w-3/4 rounded bg-zinc-200 dark:bg-zinc-800" />
                  <div className="h-3 w-1/2 rounded bg-zinc-200 dark:bg-zinc-800" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="h-12 rounded-xl bg-zinc-200 dark:bg-zinc-800" />
                <div className="h-12 rounded-xl bg-zinc-200 dark:bg-zinc-800" />
                <div className="h-12 rounded-xl bg-zinc-200 dark:bg-zinc-800" />
              </div>
            </motion.div>
          )}

          {media && (() => {
            const isDirectFile = media.mediaKind === 'file';
            const isDirectAudio = media.mediaKind === 'audio';
            const galleryImages =
              media.previewImages && media.previewImages.length > 0
                ? media.previewImages
                : media.hasVideo === false && !isDirectFile && !isDirectAudio && media.thumbnail
                  ? [media.thumbnail]
                  : [];
            const hasMultiImages = galleryImages.length > 1;
            const isMixedCarousel = media.hasVideo !== false && galleryImages.length > 0;
            const canTogglePreview = media.hasVideo !== false || galleryImages.length > 0;
            const showPhotoGallery =
              showPlayer &&
              galleryImages.length > 0 &&
              (media.hasVideo === false || previewTab === 'photos');
            const showVideoStage =
              showPlayer &&
              media.hasVideo !== false &&
              (!isMixedCarousel || previewTab === 'video');
            const safePageIdx = Math.min(imagePageIdx, Math.max(0, galleryImages.length - 1));
            const activeImageSrc = galleryImages[safePageIdx] || media.thumbnail || '';
            const directSizeBytes =
              media.qualitySizes?.best || media.qualitySizes?.audio || 0;
            const goPrevPage = () => {
              if (galleryImages.length <= 1) return;
              setImagePageIdx((prev) => (prev > 0 ? prev - 1 : galleryImages.length - 1));
            };
            const goNextPage = () => {
              if (galleryImages.length <= 1) return;
              setImagePageIdx((prev) => (prev + 1 < galleryImages.length ? prev + 1 : 0));
            };

            return (
            <motion.div
              key={media.url}
              initial={{ opacity: 0, y: 14, scale: 0.99 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.26, ease: [0.16, 1, 0.3, 1] }}
              transformTemplate={isMainPlayerFullscreen ? () => 'none' : undefined}
              style={isMainPlayerFullscreen ? { transform: 'none' } : undefined}
              className="rounded-2xl p-4 sm:p-5 bg-white/80 dark:bg-white/[0.055] border border-black/10 dark:border-white/15 shadow-[0_8px_28px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.75)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.52),inset_0_1px_0_rgba(255,255,255,0.16)] space-y-5"
            >
              {isGooglePlayApp && media.appInfo ? (
                <div className="space-y-3">
                  <div className="flex items-start gap-3.5 sm:gap-4">
                    <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl overflow-hidden bg-zinc-200 dark:bg-zinc-900 border border-black/10 dark:border-white/15 shrink-0 flex items-center justify-center shadow-sm">
                      {media.thumbnail && !imgFailed ? (
                        <img
                          src={media.thumbnail}
                          alt={media.title}
                          referrerPolicy="no-referrer"
                          onError={() => setImgFailed(true)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Package className="w-7 h-7 text-emerald-500" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <h2 className="text-base sm:text-lg font-bold text-black dark:text-white line-clamp-2 leading-snug">
                        {media.title}
                      </h2>

                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300">
                        <span className="font-medium text-emerald-600 dark:text-emerald-400 truncate max-w-[200px]">
                          {media.appInfo.developer}
                        </span>
                        {media.appInfo.category && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{media.appInfo.category}</span>
                          </>
                        )}
                        {media.appInfo.rating && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-0.5 font-mono tabular-nums">
                              <Star className="w-3 h-3 text-amber-500 fill-amber-500" />
                              <span>{media.appInfo.rating}</span>
                            </span>
                          </>
                        )}
                        {media.appInfo.price && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{media.appInfo.price}</span>
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                        <span dir="ltr" className="font-mono truncate max-w-full">
                          {media.appInfo.packageId}
                        </span>
                        {media.appInfo.minAndroid && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{media.appInfo.minAndroid}</span>
                          </>
                        )}
                        {media.appInfo.abi && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span dir="ltr" className="font-mono">
                              {media.appInfo.abi}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {media.appInfo.summary && (
                    <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed line-clamp-3">
                      {media.appInfo.summary}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    {galleryImages.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowPlayer((v) => !v)}
                        className={`min-h-[38px] px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 transition active:scale-[0.98] ${
                          showPlayer
                            ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                            : 'bg-white/75 dark:bg-white/[0.06] text-black dark:text-white border-black/15 dark:border-white/20 hover:border-black/40 dark:hover:border-white/40'
                        }`}
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                        <span>
                          {showPlayer
                            ? t.googlePlayHideScreenshots
                            : `${t.googlePlayViewScreenshots} (${galleryImages.length})`}
                        </span>
                      </button>
                    )}
                    <span className="text-xs text-zinc-600 dark:text-zinc-300">
                      {jobStage === 'ready' ? t.readyInApp : t.readyToSave}
                    </span>
                  </div>
                </div>
              ) : isYouTubeMusicTrack ? (
                <div className="space-y-4">
                  <div className="flex items-start gap-4">
                    <button
                      type="button"
                      onClick={() => {
                        setShowPlayer(false);
                        const ytId = extractClientYouTubeId(media.url);
                        const trackId = ytId || media.url;
                        if (activeMusicTrack?.id === trackId) {
                          toggleMusicPlayPause();
                        } else {
                          playMusicTrack(
                            {
                              id: trackId,
                              url: media.url,
                              title: media.title,
                              artist: media.author || 'YouTube Music',
                              artwork: media.thumbnail || null,
                              durationSeconds: media.durationSeconds,
                              youtubeId: ytId,
                              audioFormatId: selectedAudioFormatId || null,
                              source: 'youtube_music',
                            },
                            undefined,
                            { expand: true }
                          );
                        }
                      }}
                      aria-label={t.musicListenAudio}
                      className="group relative w-24 h-24 sm:w-28 sm:h-28 rounded-2xl overflow-hidden bg-zinc-200 dark:bg-zinc-900 border border-rose-500/30 dark:border-rose-400/30 shadow-[0_8px_24px_rgba(225,29,72,0.2)] shrink-0 flex items-center justify-center cursor-pointer"
                    >
                      {media.thumbnail && !imgFailed ? (
                        <img
                          src={media.thumbnail}
                          alt={media.title}
                          referrerPolicy="no-referrer"
                          onError={() => setImgFailed(true)}
                          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-rose-600 to-red-700 text-white">
                          <Music className="w-8 h-8" />
                        </div>
                      )}
                      <span className="absolute inset-0 bg-black/25 group-hover:bg-black/45 transition flex items-center justify-center">
                        <span className="w-10 h-10 rounded-full bg-gradient-to-tr from-rose-600 to-red-500 text-white flex items-center justify-center shadow-lg shadow-rose-600/40 transition-transform group-hover:scale-110">
                          {activeMusicTrack?.id === (extractClientYouTubeId(media.url) || media.url) &&
                          isMusicPlaying ? (
                            <Pause className="w-4 h-4 fill-current" />
                          ) : (
                            <Play className="w-4 h-4 fill-current ms-0.5" />
                          )}
                        </span>
                      </span>
                    </button>

                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-rose-600 dark:text-rose-400">
                        <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <path
                            fillRule="evenodd"
                            clipRule="evenodd"
                            d="M12 1.25A10.75 10.75 0 1 0 12 22.75A10.75 10.75 0 1 0 12 1.25ZM12 5.25A6.75 6.75 0 1 0 12 18.75A6.75 6.75 0 1 0 12 5.25ZM12 6.55A5.45 5.45 0 1 0 12 17.45A5.45 5.45 0 1 0 12 6.55ZM10.1 8.85L15.65 12L10.1 15.15V8.85Z"
                          />
                        </svg>
                        <span>{t.youtubeMusicDedicatedLabel}</span>
                      </div>

                      <div>
                        <h2 className="text-base sm:text-lg font-bold text-black dark:text-white line-clamp-2 leading-snug">
                          {media.title}
                        </h2>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300 mt-1">
                          <span className="font-medium text-rose-600 dark:text-rose-400 truncate max-w-[190px]">
                            {media.author}
                          </span>
                          {formatDuration(media.durationSeconds) && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {formatDuration(media.durationSeconds)}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="text-zinc-600 dark:text-zinc-300">
                            {jobStage === 'ready' ? t.readyInApp : t.readyToSave}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setShowPlayer(false);
                            const ytId = extractClientYouTubeId(media.url);
                            playMusicTrack(
                              {
                                id: ytId || media.url,
                                url: media.url,
                                title: media.title,
                                artist: media.author || 'YouTube Music',
                                artwork: media.thumbnail || null,
                                durationSeconds: media.durationSeconds,
                                youtubeId: ytId,
                                audioFormatId: selectedAudioFormatId || null,
                                source: 'youtube_music',
                              },
                              undefined,
                              { expand: true }
                            );
                          }}
                          className="min-h-[38px] px-3.5 rounded-xl bg-gradient-to-r from-rose-600 to-red-500 text-white text-xs font-semibold inline-flex items-center gap-2 shadow-sm shadow-rose-600/30 hover:brightness-110 transition active:scale-[0.98] cursor-pointer"
                        >
                          <Music className="w-3.5 h-3.5" />
                          <span>{t.musicListenAudio}</span>
                        </button>

                        {media.hasVideo !== false && (
                          <button
                            type="button"
                            onClick={() => {
                              setPlayerError(null);
                              setUseYoutubeEmbed(false);
                              setShowPlayer((v) => !v);
                            }}
                            className={`min-h-[38px] px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 transition active:scale-[0.98] cursor-pointer ${
                              showPlayer
                                ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                                : 'bg-white/75 dark:bg-white/[0.06] text-black dark:text-white border-black/15 dark:border-white/20 hover:border-black/40 dark:hover:border-white/40'
                            }`}
                          >
                            <Film className="w-3.5 h-3.5" />
                            <span>{showPlayer ? t.hidePlayer : t.youtubeMusicVideoTab}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {media.hasVideo !== false && (
                    <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/10 dark:border-white/15">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setAudioOnlyMode(true);
                          if (readyJob && readyJob.quality !== 'audio') {
                            setJobStage('idle');
                            setReadyJob(null);
                            setSavedConfirmed(false);
                          }
                        }}
                        className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-2 transition disabled:opacity-60 cursor-pointer ${
                          audioOnlyMode
                            ? 'bg-gradient-to-r from-rose-600 to-red-500 text-white shadow-sm shadow-rose-600/30'
                            : 'text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white'
                        }`}
                      >
                        <Music className="w-3.5 h-3.5" />
                        <span>{t.youtubeMusicAudioTab}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setAudioOnlyMode(false);
                          if (readyJob && readyJob.quality === 'audio') {
                            setJobStage('idle');
                            setReadyJob(null);
                            setSavedConfirmed(false);
                          }
                        }}
                        className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-2 transition disabled:opacity-60 cursor-pointer ${
                          !audioOnlyMode
                            ? 'bg-black text-white dark:bg-white dark:text-black shadow-sm'
                            : 'text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white'
                        }`}
                      >
                        <Film className="w-3.5 h-3.5" />
                        <span>{t.youtubeMusicVideoTab}</span>
                      </button>
                    </div>
                  )}

                  {audioOnlyMode && (
                    <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.07] dark:bg-rose-500/[0.1] px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-8 h-8 rounded-lg bg-gradient-to-tr from-rose-600 to-red-500 text-white flex items-center justify-center shrink-0">
                          <Music className="w-4 h-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-black dark:text-white truncate">
                            {t.qualityLabels.audio?.label || 'Audio'} · {t.qualityLabels.audio?.sub || 'MP3 320k'}
                          </div>
                          <div className="text-[11px] text-zinc-600 dark:text-zinc-300 truncate">
                            {t.youtubeMusicAudioFormatNote}
                          </div>
                        </div>
                      </div>
                      {media.qualitySizes?.audio && media.qualitySizes.audio > 0 && (
                        <span className="text-xs font-mono font-bold tabular-nums text-rose-600 dark:text-rose-400 shrink-0">
                          {formatBytes(media.qualitySizes.audio)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ) : (
              <div className="flex items-start gap-4">
                {canTogglePreview ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPlayerError(null);
                      setShowPlayer((v) => !v);
                    }}
                    aria-label={
                      media.hasVideo === false
                        ? showPlayer
                          ? hasMultiImages
                            ? t.hidePhotos
                            : t.hideImage
                          : hasMultiImages
                            ? t.viewPhotos
                            : t.viewImage
                        : showPlayer
                          ? t.hidePlayer
                          : t.watchOnline
                    }
                    className="group relative w-28 sm:w-32 aspect-video rounded-xl overflow-hidden bg-zinc-200 dark:bg-zinc-900 border border-black/10 dark:border-white/10 shrink-0 flex items-center justify-center"
                  >
                    {media.thumbnail && !imgFailed ? (
                      <img
                        src={media.thumbnail}
                        alt={media.title}
                        referrerPolicy="no-referrer"
                        onError={() => setImgFailed(true)}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-zinc-800 to-black text-white/70">
                        {media.hasVideo === false ? <ImageIcon className="w-6 h-6" /> : <Film className="w-6 h-6" />}
                      </div>
                    )}
                    <span className="absolute inset-0 bg-black/35 group-hover:bg-black/50 transition flex items-center justify-center">
                      <span className="w-9 h-9 rounded-full bg-white/90 text-black flex items-center justify-center shadow">
                        {media.hasVideo === false ? (
                          <ImageIcon className="w-4 h-4" />
                        ) : (
                          <Play className="w-4 h-4 fill-current ms-0.5" />
                        )}
                      </span>
                    </span>
                    {hasMultiImages && (
                      <span className="absolute bottom-1 end-1 px-1.5 py-0.5 rounded-md bg-black/75 text-white text-[10px] font-mono tabular-nums leading-none">
                        {galleryImages.length}
                      </span>
                    )}
                  </button>
                ) : (
                  <div className="w-24 sm:w-28 aspect-video rounded-xl overflow-hidden bg-gradient-to-br from-zinc-800 to-black text-white/85 border border-black/10 dark:border-white/10 shrink-0 flex flex-col items-center justify-center gap-1">
                    {isDirectAudio ? (
                      <Music className="w-6 h-6" />
                    ) : (
                      <FileDown className="w-6 h-6" />
                    )}
                    {media.fileExt && (
                      <span className="text-[10px] font-mono uppercase tracking-wider text-white/70">
                        {media.fileExt}
                      </span>
                    )}
                  </div>
                )}

                <div className="min-w-0 flex-1 space-y-2">
                  <div>
                    <h2 className="text-sm sm:text-base font-bold text-black dark:text-white line-clamp-2 leading-snug">
                      {media.title}
                    </h2>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300 mt-1">
                      <span className="truncate max-w-[180px]">{media.author}</span>
                      {formatDuration(media.durationSeconds) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {formatDuration(media.durationSeconds)}
                          </span>
                        </>
                      )}
                      {isDirectFile ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {t.filePostLabel}
                            {media.fileExt ? ` (${media.fileExt.toUpperCase()})` : ''}
                          </span>
                        </>
                      ) : isDirectAudio ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {t.qualityLabels.audio?.label || 'Audio'}
                            {media.fileExt ? ` (${media.fileExt.toUpperCase()})` : ''}
                          </span>
                        </>
                      ) : media.hasVideo === false && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{t.imagePostLabel}</span>
                        </>
                      )}
                      {media.itemCount && media.itemCount > 1 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {media.itemCount} {t.carouselZipLabel}
                          </span>
                        </>
                      )}
                      {directSizeBytes > 0 && !media.qualities.some((q) => q !== 'best' && q !== 'audio') && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{formatBytes(directSizeBytes)}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{jobStage === 'ready' ? t.readyInApp : t.readyToSave}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canTogglePreview && (
                      <button
                        type="button"
                        onClick={() => {
                          setPlayerError(null);
                          setUseYoutubeEmbed(false);
                          setShowPlayer((v) => !v);
                        }}
                        className={`min-h-[40px] px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 transition active:scale-[0.98] ${
                          showPlayer
                            ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                            : 'bg-white dark:bg-black text-black dark:text-white border-black/15 dark:border-white/20 hover:border-black/40 dark:hover:border-white/40'
                        }`}
                      >
                        {media.hasVideo === false ? (
                          <ImageIcon className="w-3.5 h-3.5" />
                        ) : (
                          <Play className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {media.hasVideo === false
                            ? showPlayer
                              ? hasMultiImages
                                ? `${t.hidePhotos} (${galleryImages.length})`
                                : t.hideImage
                              : hasMultiImages
                                ? `${t.viewPhotos} (${galleryImages.length})`
                                : t.viewImage
                            : showPlayer
                              ? t.hidePlayer
                              : t.watchOnline}
                        </span>
                      </button>
                    )}

                    {(isDirectAudio || audioOnlyMode || /music\.youtube\.com/i.test(media.url)) && !isDirectFile && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowPlayer(false);
                          const ytId = extractClientYouTubeId(media.url);
                          playMusicTrack(
                            {
                              id: ytId || media.url,
                              url: media.url,
                              title: media.title,
                              artist: media.author || 'Audio',
                              artwork: media.thumbnail || null,
                              durationSeconds: media.durationSeconds,
                              youtubeId: ytId,
                              audioFormatId: selectedAudioFormatId || null,
                              source: /music\.youtube\.com/i.test(media.url) ? 'youtube_music' : 'downloader',
                            },
                            undefined,
                            { expand: true }
                          );
                        }}
                        className="min-h-[40px] px-3.5 rounded-xl border border-rose-500/35 bg-rose-500/12 text-rose-600 dark:text-rose-400 text-xs font-semibold inline-flex items-center gap-2 hover:bg-rose-500/20 transition active:scale-[0.98] cursor-pointer"
                      >
                        <Music className="w-3.5 h-3.5" />
                        <span>{t.musicListenAudio}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
              )}

              {/* Mixed carousel Video / Photos switcher */}
              {showPlayer && isMixedCarousel && (
                <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-black/5 dark:bg-white/10 border border-black/10 dark:border-white/15">
                  <button
                    type="button"
                    onClick={() => setPreviewTab('video')}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                      previewTab === 'video'
                        ? 'bg-black text-white dark:bg-white dark:text-black shadow-sm'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white'
                    }`}
                  >
                    <Film className="w-3.5 h-3.5" />
                    <span>{t.videoTab}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTab('photos')}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                      previewTab === 'photos'
                        ? 'bg-black text-white dark:bg-white dark:text-black shadow-sm'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white'
                    }`}
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>
                      {t.photosTab} ({galleryImages.length})
                    </span>
                  </button>
                </div>
              )}

              {/* Inline Paginated Image Viewer (single or multi-page carousel) */}
              {showPhotoGallery && (
                <div
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (galleryImages.length <= 1) return;
                    if (e.key === 'ArrowLeft') {
                      e.preventDefault();
                      goPrevPage();
                    } else if (e.key === 'ArrowRight') {
                      e.preventDefault();
                      goNextPage();
                    }
                  }}
                  onTouchStart={(e) => {
                    galleryTouchStartXRef.current = e.touches[0]?.clientX ?? null;
                  }}
                  onTouchEnd={(e) => {
                    const startX = galleryTouchStartXRef.current;
                    galleryTouchStartXRef.current = null;
                    if (startX === null || galleryImages.length <= 1) return;
                    const endX = e.changedTouches[0]?.clientX ?? startX;
                    const dx = endX - startX;
                    if (Math.abs(dx) < 40) return;
                    if (dx < 0) goNextPage();
                    else goPrevPage();
                  }}
                  className="space-y-2.5 focus:outline-none"
                >
                  <div className="relative rounded-xl overflow-hidden bg-black/95 border border-black/15 dark:border-white/20 flex items-center justify-center min-h-[220px] max-h-[480px] select-none">
                    {activeImageSrc && !failedGalleryIndices[safePageIdx] ? (
                      <img
                        key={`${media.url}-slide-${safePageIdx}`}
                        src={activeImageSrc}
                        alt={`${media.title} (${safePageIdx + 1}/${galleryImages.length})`}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setFailedGalleryIndices((prev) => ({ ...prev, [safePageIdx]: true }))
                        }
                        className="w-full max-h-[480px] object-contain"
                      />
                    ) : (
                      <div className="py-16 px-4 flex flex-col items-center justify-center gap-2 text-white/70">
                        <ImageIcon className="w-8 h-8" />
                        <span className="text-xs font-mono tabular-nums">
                          {safePageIdx + 1} / {galleryImages.length}
                        </span>
                      </div>
                    )}

                    {hasMultiImages && (
                      <>
                        <div className="absolute top-2.5 end-2.5 px-2.5 py-1 rounded-lg bg-black/75 backdrop-blur-md text-white text-xs font-mono tabular-nums border border-white/15">
                          {safePageIdx + 1} / {galleryImages.length}
                        </div>

                        <button
                          type="button"
                          onClick={goPrevPage}
                          aria-label={t.previousPage}
                          className="absolute left-2.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/65 hover:bg-black/85 text-white border border-white/20 backdrop-blur-md flex items-center justify-center transition active:scale-95"
                        >
                          <ChevronLeft className="w-5 h-5" />
                        </button>

                        <button
                          type="button"
                          onClick={goNextPage}
                          aria-label={t.nextPage}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/65 hover:bg-black/85 text-white border border-white/20 backdrop-blur-md flex items-center justify-center transition active:scale-95"
                        >
                          <ChevronRight className="w-5 h-5" />
                        </button>
                      </>
                    )}
                  </div>

                  {hasMultiImages && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={goPrevPage}
                          className="min-h-[38px] px-3 rounded-xl border border-black/15 dark:border-white/20 bg-white dark:bg-black text-black dark:text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:border-black/40 dark:hover:border-white/40 transition active:scale-[0.98]"
                        >
                          <ChevronLeft className="w-4 h-4" />
                          <span>{t.previousPage}</span>
                        </button>

                        <span className="text-xs font-semibold font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                          {t.pageLabel} {safePageIdx + 1} / {galleryImages.length}
                        </span>

                        <button
                          type="button"
                          onClick={goNextPage}
                          className="min-h-[38px] px-3 rounded-xl border border-black/15 dark:border-white/20 bg-white dark:bg-black text-black dark:text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:border-black/40 dark:hover:border-white/40 transition active:scale-[0.98]"
                        >
                          <span>{t.nextPage}</span>
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="flex items-center gap-2 overflow-x-auto pb-1">
                        {galleryImages.map((imgUrl, idx) => {
                          const active = idx === safePageIdx;
                          return (
                            <button
                              key={`${media.url}-thumb-${idx}`}
                              ref={(el) => {
                                galleryThumbRefs.current[idx] = el;
                              }}
                              type="button"
                              onClick={() => setImagePageIdx(idx)}
                              aria-label={`${t.pageLabel} ${idx + 1}`}
                              className={`relative w-12 h-12 rounded-lg overflow-hidden shrink-0 border-2 transition ${
                                active
                                  ? 'border-black dark:border-white scale-[1.03] shadow-md'
                                  : 'border-black/10 dark:border-white/15 opacity-65 hover:opacity-100'
                              }`}
                            >
                              {!failedGalleryIndices[idx] ? (
                                <img
                                  src={imgUrl}
                                  alt={`${idx + 1}`}
                                  loading="lazy"
                                  referrerPolicy="no-referrer"
                                  onError={() =>
                                    setFailedGalleryIndices((prev) => ({ ...prev, [idx]: true }))
                                  }
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full bg-zinc-200 dark:bg-zinc-800 flex items-center justify-center">
                                  <ImageIcon className="w-4 h-4 text-zinc-500" />
                                </div>
                              )}
                              <span
                                className={`absolute bottom-0.5 end-0.5 px-1 rounded text-[9px] font-mono tabular-nums leading-tight ${
                                  active
                                    ? 'bg-black text-white dark:bg-white dark:text-black font-bold'
                                    : 'bg-black/75 text-white'
                                }`}
                              >
                                {idx + 1}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {showVideoStage && (() => {
                const effectiveStreamQuality = isInstagramUrlString(media.url)
                  ? 'best'
                  : selectedQuality === 'audio'
                    ? '360p'
                    : selectedQuality;
                const matchingReadyJobId =
                  readyJob &&
                  readyJob.url === media.url &&
                  readyJob.quality === effectiveStreamQuality
                    ? readyJob.jobId
                    : '';
                const streamSrc = `${apiBase}/api/media/stream?url=${encodeURIComponent(
                  media.url
                )}&quality=${encodeURIComponent(effectiveStreamQuality)}${
                  selectedAudioFormatId ? `&audioFormatId=${encodeURIComponent(selectedAudioFormatId)}` : ''
                }${matchingReadyJobId ? `&jobId=${encodeURIComponent(matchingReadyJobId)}` : ''}${
                  playerRetryNonce > 0 ? `&_r=${playerRetryNonce}` : ''
                }`;
                const ytFallbackId = embedYoutubeId || extractClientYouTubeId(media.url);

                const handleVideoError = async () => {
                  let detail = '';
                  let ytIdFromServer: string | null = null;
                  try {
                    const probe = await fetch(streamSrc, {
                      headers: { Range: 'bytes=0-0' },
                    });
                    const ct = (probe.headers.get('content-type') || '').toLowerCase();
                    if (!probe.ok || ct.includes('application/json')) {
                      const body = (await probe.json()) as { error?: string; youtubeId?: string };
                      if (typeof body?.error === 'string' && body.error.trim()) {
                        detail = body.error.trim();
                      }
                      if (typeof body?.youtubeId === 'string' && /^[a-zA-Z0-9_-]{6,15}$/.test(body.youtubeId)) {
                        ytIdFromServer = body.youtubeId;
                      }
                    } else {
                      void probe.body?.cancel().catch(() => {});
                    }
                  } catch {
                    // Fall back to generic streamFailed message
                  }
                  if (ytIdFromServer) setEmbedYoutubeId(ytIdFromServer);
                  const safeDetail = isAdmin ? detail : '';
                  setPlayerError(safeDetail ? `${t.streamFailed} (${safeDetail})` : t.streamFailed);
                };

                const isVerticalVideo = Boolean(media.isVertical) || isYouTubeShortsUrlString(media.url);

                const playerQualityOptions = !isInstagramUrlString(media.url)
                  ? media.qualities?.filter((q) => q !== 'audio' && q !== 'best')
                  : undefined;

                return (
                  <div
                    className={
                      isMainPlayerFullscreen
                        ? 'relative z-[9999] bg-black'
                        : 'rounded-xl overflow-hidden bg-black border border-black/15 dark:border-white/20'
                    }
                  >
                    {useYoutubeEmbed && ytFallbackId ? (
                      <iframe
                        key={`yt-embed-${ytFallbackId}`}
                        src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(ytFallbackId)}?autoplay=1&rel=0`}
                        title={media.title}
                        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                        allowFullScreen
                        className={
                          isVerticalVideo
                            ? 'w-full max-w-[360px] mx-auto aspect-[9/16] max-h-[72vh] bg-black border-0 block'
                            : 'w-full aspect-video bg-black border-0'
                        }
                      />
                    ) : (
                      <CustomVideoPlayer
                        key={`${media.url}|${selectedAudioFormatId}|${playerRetryNonce}`}
                        src={streamSrc}
                        poster={media.thumbnail || undefined}
                        title={media.title}
                        durationSeconds={media.durationSeconds}
                        initialStartSeconds={resumeStartSeconds}
                        isVertical={isVerticalVideo}
                        crossOrigin={selectedSubtitle ? 'anonymous' : undefined}
                        selectedSubtitle={selectedSubtitle}
                        qualityOptions={
                          playerQualityOptions && playerQualityOptions.length > 0
                            ? playerQualityOptions
                            : undefined
                        }
                        selectedQuality={effectiveStreamQuality}
                        onQualityChange={handleQualitySelect}
                        qualityLabel={t.selectQuality}
                        qualitySubLabels={t.qualityLabels}
                        apiBase={apiBase}
                        mediaUrl={media.url}
                        onLoadedData={() => setPlayerError(null)}
                        onCanPlay={() => setPlayerError(null)}
                        onTimePositionChange={(sec) => {
                          playbackPositionRef.current = sec;
                        }}
                        onResumeInit={(vid) => {
                          videoRef.current = vid;
                          setPlayerError(null);
                        }}
                        onFullscreenChange={setIsMainPlayerFullscreen}
                        onError={() => void handleVideoError()}
                      />
                    )}
                    {playerError && !useYoutubeEmbed && (
                      <div className="px-3 py-2.5 text-xs text-red-300 bg-red-950/60 border-t border-red-900/50 flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 flex-1 leading-relaxed">{playerError}</span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setPlayerError(null);
                              setPlayerRetryNonce((n) => n + 1);
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white font-semibold transition"
                          >
                            {t.retryPlayback}
                          </button>
                          {ytFallbackId && (
                            <button
                              type="button"
                              onClick={() => {
                                setPlayerError(null);
                                setUseYoutubeEmbed(true);
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold transition"
                            >
                              {t.youtubeEmbedFallback}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Downloadable APK Versions Selector (Google Play Apps) */}
              {isGooglePlayApp && media.apkVersions && media.apkVersions.length > 0 && (() => {
                const versions = media.apkVersions;
                const visibleVersions = showAllApkVersions ? versions : versions.slice(0, 6);
                return (
                  <div className="space-y-2.5 pt-1 border-t border-black/10 dark:border-white/10">
                    <div className="flex items-center justify-between gap-2 pt-2">
                      <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                        {t.googlePlayVersionsSection} ({versions.length})
                      </span>
                      {versions.length > 6 && (
                        <button
                          type="button"
                          onClick={() => setShowAllApkVersions((v) => !v)}
                          className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
                        >
                          {showAllApkVersions ? t.googlePlayShowLessVersions : t.googlePlayShowAllVersions}
                        </button>
                      )}
                    </div>

                    <div className="space-y-2 max-h-[340px] overflow-y-auto overscroll-contain pe-1">
                      {visibleVersions.map((ver) => {
                        const isAptoide = ver.versionId.startsWith('aptoide:');
                        const formats = ver.availableFormats && ver.availableFormats.length > 0
                          ? ver.availableFormats
                          : [ver.fileType];
                        const apkToken = isAptoide ? ver.versionId : `vc:${ver.versionCode}:apk`;
                        const xapkToken = `vc:${ver.versionCode}:xapk`;
                        const isApkSelected = selectedQuality === apkToken;
                        const isXapkSelected = selectedQuality === xapkToken;
                        const isSelectedRow = isApkSelected || isXapkSelected;
                        const sizeDisplay =
                          ver.sizeBytes && ver.sizeBytes > 0
                            ? formatBytes(ver.sizeBytes)
                            : ver.sizeLabel || '—';
                        const isNotesOpen = expandedWhatsNewCode === ver.versionCode;

                        return (
                          <div
                            key={ver.versionId}
                            className={`rounded-xl border transition ${
                              isSelectedRow
                                ? 'bg-emerald-500/10 dark:bg-emerald-500/15 border-emerald-500/45 shadow-sm'
                                : 'bg-white/55 dark:bg-white/[0.03] border-black/10 dark:border-white/12 hover:border-black/25 dark:hover:border-white/25'
                            }`}
                          >
                            <div className="p-2.5 sm:p-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleQualitySelect(apkToken)}
                                className="flex-1 min-w-0 text-start space-y-1 disabled:opacity-60"
                              >
                                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                  <span dir="ltr" className="text-xs sm:text-sm font-bold font-mono tabular-nums text-black dark:text-white">
                                    v{ver.versionName}
                                  </span>
                                  {ver.versionCode && (
                                    <span className="text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                                      ({ver.versionCode})
                                    </span>
                                  )}
                                  {ver.tag && (
                                    <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                                      · {ver.tag}
                                    </span>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                                  <span className="font-mono tabular-nums">{sizeDisplay}</span>
                                  {ver.minAndroid && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>{ver.minAndroid}</span>
                                    </>
                                  )}
                                  {ver.releaseDate && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>{ver.releaseDate}</span>
                                    </>
                                  )}
                                </div>
                              </button>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {ver.whatsNew && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedWhatsNewCode((curr) =>
                                        curr === ver.versionCode ? null : ver.versionCode
                                      )
                                    }
                                    className="min-h-[34px] px-2.5 rounded-lg border border-black/10 dark:border-white/15 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10 transition"
                                  >
                                    {t.googlePlayReleaseNotes}
                                  </button>
                                )}
                                {formats.map((fmt) => {
                                  const token = fmt === 'XAPK' ? xapkToken : apkToken;
                                  const activeFmt = selectedQuality === token;
                                  return (
                                    <button
                                      key={fmt}
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleQualitySelect(token)}
                                      className={`min-h-[34px] min-w-[52px] px-2.5 rounded-lg border text-[11px] font-bold font-mono transition active:scale-95 disabled:opacity-60 ${
                                        activeFmt
                                          ? 'bg-emerald-600 text-white border-emerald-600 dark:bg-emerald-500 dark:border-emerald-500 shadow-sm'
                                          : 'bg-white dark:bg-black/60 text-black dark:text-white border-black/15 dark:border-white/20 hover:border-emerald-500/50'
                                      }`}
                                    >
                                      {fmt}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            {ver.whatsNew && isNotesOpen && (
                              <div className="px-3 pb-3 pt-1 border-t border-black/5 dark:border-white/10 text-[11px] text-zinc-600 dark:text-zinc-300 whitespace-pre-line leading-relaxed">
                                {ver.whatsNew}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {/* Quality Selection (Video Resolutions Only - hidden for Social media, Google Play apps, & YouTube Music audio mode) */}
              {!isGooglePlayApp && !isSocialMedia && (!isYouTubeMusicTrack || !audioOnlyMode) && availableQualities.length > 0 && (
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                  {t.selectQuality}
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                  {availableQualities.map((q) => {
                    const meta = t.qualityLabels[q] || { label: q, sub: '' };
                    const sizeBytes = media?.qualitySizes?.[q];
                    const sizeText = sizeBytes && sizeBytes > 0 ? formatBytes(sizeBytes) : meta.sub;
                    const active = !audioOnlyMode && selectedQuality === q;
                    return (
                      <button
                        key={q}
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleQualitySelect(q)}
                        className={`min-h-[52px] px-2 py-2 rounded-xl border text-center flex flex-col items-center justify-center gap-0.5 transition active:scale-[0.97] disabled:opacity-60 ${
                          active
                            ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white shadow-[0_0_18px_rgba(255,255,255,0.28)]'
                            : 'bg-white dark:bg-black text-black dark:text-white border-black/10 dark:border-white/15 hover:border-black/30 dark:hover:border-white/40'
                        }`}
                      >
                        <span className="text-xs font-bold font-mono tabular-nums whitespace-nowrap">
                          {meta.label}
                        </span>
                        <span
                          className={`text-[10px] whitespace-nowrap ${
                            active ? 'opacity-80' : 'text-zinc-600 dark:text-zinc-300'
                          }`}
                        >
                          {sizeText}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              )}

              {/* Sectioned Audio Tracks & Audio-Only (MP3) Mode */}
              {!isGooglePlayApp &&
                (!isYouTubeMusicTrack || (media.audioTracks && media.audioTracks.length > 0)) &&
                (media.hasVideo !== false || (media.audioTracks && media.audioTracks.length > 0)) && (
              <div className="space-y-2.5 pt-1 border-t border-black/10 dark:border-white/10">
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 flex items-center gap-1.5">
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>{t.audioTracksSection}</span>
                    {media.audioTracks && media.audioTracks.length > 0 && (
                      <span className="text-[11px] font-mono tabular-nums text-zinc-400">
                        ({media.audioTracks.length})
                      </span>
                    )}
                  </div>

                  {!isYouTubeMusicTrack && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setAudioOnlyMode((prev) => !prev);
                        if (readyJob) {
                          setJobStage('idle');
                          setReadyJob(null);
                          setSavedConfirmed(false);
                        }
                      }}
                      className={`min-h-[38px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition active:scale-[0.98] disabled:opacity-60 ${
                        audioOnlyMode
                          ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                          : 'bg-white dark:bg-black text-black dark:text-white border-black/15 dark:border-white/20 hover:border-black/40 dark:hover:border-white/40'
                      }`}
                    >
                      <Music className="w-3.5 h-3.5" />
                      <span>{t.audioOnlyLabel}</span>
                    </button>
                  )}
                </div>

                {audioOnlyMode && !isYouTubeMusicTrack && (
                  <p className="text-[11px] text-zinc-600 dark:text-zinc-300">
                    {t.audioOnlyDesc}
                  </p>
                )}

                {media.audioTracks && media.audioTracks.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-44 overflow-y-auto overscroll-contain pe-1">
                    {media.audioTracks.map((track) => {
                      const active = selectedAudioFormatId === track.formatId;
                      return (
                        <button
                          key={track.formatId}
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleAudioTrackSelect(track.formatId)}
                          className={`min-h-[44px] px-3 py-2 rounded-xl border text-start flex flex-col justify-center gap-0.5 transition active:scale-[0.98] disabled:opacity-60 ${
                            active
                              ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                              : 'bg-white dark:bg-black text-black dark:text-white border-black/10 dark:border-white/15 hover:border-black/30 dark:hover:border-white/40'
                          }`}
                        >
                          <span className="text-xs font-semibold truncate w-full">{track.label}</span>
                          <span
                            className={`text-[10px] font-mono tabular-nums ${
                              active ? 'opacity-80' : 'text-zinc-600 dark:text-zinc-300'
                            }`}
                          >
                            {track.language.toUpperCase()}
                            {track.abr ? ` · ${track.abr}k` : ` · ${track.ext.toUpperCase()}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              )}

              {/* Sectioned Subtitles (Manual Subtitles & Auto-Generated Captions) */}
              {((media.manualSubtitles && media.manualSubtitles.length > 0) ||
                (media.autoSubtitles && media.autoSubtitles.length > 0)) && (() => {
                const manualList = media.manualSubtitles || [];
                const autoList = media.autoSubtitles || [];
                const qFilter = subFilter.trim().toLowerCase();
                const filteredManual = qFilter
                  ? manualList.filter(
                      (s) => s.label.toLowerCase().includes(qFilter) || s.lang.toLowerCase().includes(qFilter)
                    )
                  : manualList;
                const filteredAuto = qFilter
                  ? autoList.filter(
                      (s) => s.label.toLowerCase().includes(qFilter) || s.lang.toLowerCase().includes(qFilter)
                    )
                  : autoList;
                const totalSubs = manualList.length + autoList.length;

                return (
                  <div className="space-y-3 pt-1 border-t border-black/10 dark:border-white/10">
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                      <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 flex items-center gap-1.5">
                        <Captions className="w-3.5 h-3.5" />
                        <span>
                          {t.subtitlesSection} ({totalSubs})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedSubtitle(null)}
                        className={`min-h-[36px] px-3 rounded-lg border text-xs font-semibold transition ${
                          selectedSubtitle === null
                            ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                            : 'bg-white dark:bg-black text-zinc-600 dark:text-zinc-300 border-black/10 dark:border-white/15'
                        }`}
                      >
                        {t.subtitlesOff}
                      </button>
                    </div>

                    {totalSubs > 8 && (
                      <input
                        type="search"
                        value={subFilter}
                        onChange={(e) => setSubFilter(e.target.value)}
                        placeholder={t.filterLanguagesPlaceholder}
                        className="w-full min-h-[44px] px-3 rounded-xl bg-white dark:bg-black border border-black/10 dark:border-white/15 text-xs text-black dark:text-white placeholder:text-zinc-500 dark:placeholder:text-zinc-300/75 focus:outline-none focus:ring-2 focus:ring-black/20 dark:focus:ring-white/20"
                      />
                    )}

                    {/* Manual / Official Subtitles Sub-section */}
                    {manualList.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-300">
                          {t.manualSubtitlesLabel} ({filteredManual.length})
                        </div>
                        {filteredManual.length === 0 ? (
                          <p className="text-xs text-zinc-400">{t.noSubtitlesFound}</p>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto overscroll-contain pe-1">
                            {filteredManual.map((sub) => {
                              const active =
                                selectedSubtitle?.lang === sub.lang && !selectedSubtitle.isAuto;
                              const subDownloadUrl = `${apiBase}/api/media/subtitle?url=${encodeURIComponent(
                                media.url
                              )}&lang=${encodeURIComponent(sub.lang)}&auto=0&download=1`;
                              return (
                                <div
                                  key={`m-${sub.lang}`}
                                  className={`flex items-center rounded-xl border overflow-hidden transition ${
                                    active
                                      ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                                      : 'bg-white dark:bg-black text-black dark:text-white border-black/10 dark:border-white/15'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedSubtitle(sub);
                                      if (!showPlayer) setShowPlayer(true);
                                    }}
                                    className="flex-1 min-w-0 min-h-[44px] px-3 text-start flex items-center justify-between gap-2"
                                  >
                                    <span className="text-xs font-medium truncate">{sub.label}</span>
                                    <span
                                      className={`text-[10px] font-mono uppercase shrink-0 ${
                                        active ? 'opacity-80' : 'text-zinc-400'
                                      }`}
                                    >
                                      {sub.lang}
                                    </span>
                                  </button>
                                  <a
                                    href={subDownloadUrl}
                                    download={`subtitle_${sub.lang}.vtt`}
                                    aria-label={`${t.downloadSubtitle} (${sub.label})`}
                                    title={t.downloadSubtitle}
                                    className={`min-h-[44px] min-w-[44px] flex items-center justify-center border-s transition ${
                                      active
                                        ? 'border-white/20 dark:border-black/20 hover:bg-white/10 dark:hover:bg-black/10'
                                        : 'border-black/10 dark:border-white/10 hover:bg-black/5 dark:hover:bg-white/10'
                                    }`}
                                  >
                                    <ArrowDownToLine className="w-3.5 h-3.5" />
                                  </a>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Auto-Generated Captions Sub-section */}
                    {autoList.length > 0 && (
                      <div className="space-y-2">
                        <button
                          type="button"
                          onClick={() => setShowAutoSubs((v) => !v)}
                          className="w-full min-h-[40px] px-2 rounded-lg flex items-center justify-between text-[11px] font-semibold text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/5 transition"
                        >
                          <span>
                            {t.autoSubtitlesLabel} ({filteredAuto.length})
                          </span>
                          <ChevronDown
                            className={`w-4 h-4 transition-transform ${
                              showAutoSubs || qFilter.length > 0 ? 'rotate-180' : ''
                            }`}
                          />
                        </button>

                        {(showAutoSubs || qFilter.length > 0) && (
                          filteredAuto.length === 0 ? (
                            <p className="text-xs text-zinc-400 px-2">{t.noSubtitlesFound}</p>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto overscroll-contain pe-1">
                              {filteredAuto.map((sub) => {
                                const active =
                                  selectedSubtitle?.lang === sub.lang && selectedSubtitle.isAuto;
                                const subDownloadUrl = `${apiBase}/api/media/subtitle?url=${encodeURIComponent(
                                  media.url
                                )}&lang=${encodeURIComponent(sub.lang)}&auto=1&download=1`;
                                return (
                                  <div
                                    key={`a-${sub.lang}`}
                                    className={`flex items-center rounded-xl border overflow-hidden transition ${
                                      active
                                        ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                                        : 'bg-white dark:bg-black text-black dark:text-white border-black/10 dark:border-white/15'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedSubtitle(sub);
                                        if (!showPlayer) setShowPlayer(true);
                                      }}
                                      className="flex-1 min-w-0 min-h-[44px] px-3 text-start flex items-center justify-between gap-2"
                                    >
                                      <span className="text-xs font-medium truncate">{sub.label}</span>
                                      <span
                                        className={`text-[10px] font-mono uppercase shrink-0 ${
                                          active ? 'opacity-80' : 'text-zinc-400'
                                        }`}
                                      >
                                        {sub.lang}
                                      </span>
                                    </button>
                                    <a
                                      href={subDownloadUrl}
                                      download={`subtitle_${sub.lang}.vtt`}
                                      aria-label={`${t.downloadSubtitle} (${sub.label})`}
                                      title={t.downloadSubtitle}
                                      className={`min-h-[44px] min-w-[44px] flex items-center justify-center border-s transition ${
                                        active
                                          ? 'border-white/20 dark:border-black/20 hover:bg-white/10 dark:hover:bg-black/10'
                                          : 'border-black/10 dark:border-white/10 hover:bg-black/5 dark:hover:bg-white/10'
                                      }`}
                                    >
                                      <ArrowDownToLine className="w-3.5 h-3.5" />
                                    </a>
                                  </div>
                                );
                              })}
                            </div>
                          )
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Step 1 -> Step 2 Action Area */}
              <div className="space-y-2.5">
                {jobStage === 'ready' && readyJob ? (
                  <motion.button
                    whileTap={{ scale: 0.94 }}
                    transition={{ duration: 0.15 }}
                    type="button"
                    onClick={() => triggerFileSaveFromSite(readyJob.jobId, readyJob.fileId)}
                    className={`w-full min-h-[54px] px-6 rounded-2xl font-bold text-sm sm:text-base flex items-center justify-center gap-2.5 transition-opacity ${
                      providerGlow === 'red'
                        ? 'bg-red-600 text-white shadow-[0_0_28px_rgba(220,38,38,0.45)] hover:bg-red-500'
                        : providerGlow === 'ytmusic'
                          ? 'bg-gradient-to-r from-rose-600 via-red-500 to-rose-500 text-white shadow-[0_0_28px_rgba(225,29,72,0.48)] hover:brightness-110'
                          : providerGlow === 'instagram'
                            ? 'bg-gradient-to-r from-[#f58529] via-[#dd2a7b] to-[#8134af] text-white shadow-[0_0_28px_rgba(221,42,123,0.45)] hover:brightness-110'
                            : providerGlow === 'tiktok'
                              ? 'bg-gradient-to-r from-[#25f4ee] via-[#fe2c55] to-[#25f4ee] text-black dark:text-white shadow-[0_0_28px_rgba(37,244,238,0.45)] hover:brightness-110'
                              : providerGlow === 'x'
                                ? 'bg-gradient-to-r from-[#1da1f2] via-[#00b4d8] to-[#1da1f2] text-white shadow-[0_0_28px_rgba(29,161,242,0.45)] hover:brightness-110'
                                : providerGlow === 'pinterest'
                                  ? 'bg-gradient-to-r from-[#e60023] via-[#bd081c] to-[#ff4d5a] text-white shadow-[0_0_28px_rgba(230,0,35,0.45)] hover:brightness-110'
                                  : providerGlow === 'aparat'
                                    ? 'bg-gradient-to-r from-[#ed145b] via-[#ff2e73] to-[#c80b49] text-white shadow-[0_0_28px_rgba(237,20,91,0.45)] hover:brightness-110'
                                    : providerGlow === 'googleplay'
                                      ? 'bg-gradient-to-r from-[#01875f] via-[#10b981] to-[#06b6d4] text-white shadow-[0_0_28px_rgba(16,185,129,0.45)] hover:brightness-110'
                                      : 'bg-black text-white dark:bg-white dark:text-black shadow-[0_0_24px_rgba(255,255,255,0.35)] hover:opacity-90'
                    }`}
                  >
                    {savedConfirmed ? (
                      <LottieIcon animationData={LOTTIE_SUCCESS_CHECK} loop={false} className="w-5 h-5 shrink-0" />
                    ) : (
                      <LottieIcon animationData={LOTTIE_DOWNLOAD_PULSE} className="w-5 h-5 shrink-0" />
                    )}
                    <span>
                      {savedConfirmed ? t.savedToDevice : t.saveFromSite}
                      {readyJob.sizeBytes > 0 ? ` (${formatBytes(readyJob.sizeBytes)})` : ''}
                    </span>
                  </motion.button>
                ) : (
                  <div className="flex flex-col sm:flex-row items-stretch gap-2">
                    <motion.button
                      whileTap={{ scale: 0.94 }}
                      transition={{ duration: 0.15 }}
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        startAppDownload(
                          media.url,
                          media.title,
                          effectiveDownloadQuality,
                          media.thumbnail,
                          media.author,
                          selectedAudioFormatId || undefined
                        )
                      }
                      className={`flex-1 min-w-0 min-h-[54px] px-3.5 sm:px-5 py-2.5 rounded-2xl font-bold text-xs sm:text-base flex items-center justify-center gap-2 sm:gap-2.5 text-center leading-snug transition-opacity disabled:opacity-80 ${
                        providerGlow === 'red'
                          ? 'bg-red-600 text-white shadow-[0_0_28px_rgba(220,38,38,0.45)] hover:bg-red-500'
                          : providerGlow === 'ytmusic'
                            ? 'bg-gradient-to-r from-rose-600 via-red-500 to-rose-500 text-white shadow-[0_0_28px_rgba(225,29,72,0.48)] hover:brightness-110'
                            : providerGlow === 'instagram'
                              ? 'bg-gradient-to-r from-[#f58529] via-[#dd2a7b] to-[#8134af] text-white shadow-[0_0_28px_rgba(221,42,123,0.45)] hover:brightness-110'
                              : providerGlow === 'tiktok'
                                ? 'bg-gradient-to-r from-[#25f4ee] via-[#fe2c55] to-[#25f4ee] text-black dark:text-white shadow-[0_0_28px_rgba(37,244,238,0.45)] hover:brightness-110'
                                : providerGlow === 'x'
                                  ? 'bg-gradient-to-r from-[#1da1f2] via-[#00b4d8] to-[#1da1f2] text-white shadow-[0_0_28px_rgba(29,161,242,0.45)] hover:brightness-110'
                                  : providerGlow === 'pinterest'
                                    ? 'bg-gradient-to-r from-[#e60023] via-[#bd081c] to-[#ff4d5a] text-white shadow-[0_0_28px_rgba(230,0,35,0.45)] hover:brightness-110'
                                    : providerGlow === 'aparat'
                                      ? 'bg-gradient-to-r from-[#ed145b] via-[#ff2e73] to-[#c80b49] text-white shadow-[0_0_28px_rgba(237,20,91,0.45)] hover:brightness-110'
                                      : providerGlow === 'googleplay'
                                        ? 'bg-gradient-to-r from-[#01875f] via-[#10b981] to-[#06b6d4] text-white shadow-[0_0_28px_rgba(16,185,129,0.45)] hover:brightness-110'
                                        : 'bg-black text-white dark:bg-white dark:text-black shadow-[0_0_24px_rgba(255,255,255,0.3)] hover:opacity-90'
                      }`}
                    >
                      {isBusy ? (
                        <>
                          <AnimeProgressRing progress={jobProgress} size={28} strokeWidth={2.5} className="shrink-0">
                            <LottieIcon animationData={LOTTIE_DOWNLOAD_PULSE} className="w-4 h-4" />
                          </AnimeProgressRing>
                          <span className="font-mono tabular-nums whitespace-normal break-words">
                            {jobStage === 'processing' ? t.processingMedia : t.downloadingToApp}{' '}
                            <AnimeProgressNumber value={jobProgress} />
                            {jobBytes > 0 ? ` · ${formatBytes(jobBytes)}` : ''}
                          </span>
                        </>
                      ) : (
                        <>
                          {isYouTubeMusicTrack && audioOnlyMode ? (
                            <Music className="w-5 h-5 shrink-0" />
                          ) : (
                            <CloudDownload className="w-5 h-5 shrink-0" />
                          )}
                          <span className="whitespace-normal break-words">
                            {isGooglePlayApp
                              ? t.googlePlayPrepareApk
                              : isYouTubeMusicTrack && audioOnlyMode
                                ? t.youtubeMusicPrepareAudio
                                : t.prepareDownload}
                          </span>
                        </>
                      )}
                    </motion.button>

                    {isBusy && (
                      <motion.button
                        whileTap={{ scale: 0.94 }}
                        transition={{ duration: 0.15 }}
                        type="button"
                        disabled={cancellingJob}
                        onClick={() => void cancelActiveDownload()}
                        aria-label={t.cancelDownload}
                        className="min-h-[46px] sm:min-h-[54px] px-4 rounded-2xl border border-red-500/35 bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 font-semibold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors disabled:opacity-60"
                      >
                        <X className="w-4 h-4 shrink-0" />
                        <span>{t.cancelDownload}</span>
                      </motion.button>
                    )}
                  </div>
                )}

                {jobStage === 'ready' && readyJob && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <motion.button
                        whileTap={{ scale: 0.94 }}
                        transition={{ duration: 0.15 }}
                        type="button"
                        onClick={copyReadyDownloadLink}
                        className="flex-1 min-w-[140px] min-h-[44px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-white/75 dark:bg-white/[0.06] backdrop-blur-xl text-black dark:text-white text-xs font-semibold inline-flex items-center justify-center gap-2 hover:bg-black/5 dark:hover:bg-white/12 transition-colors"
                      >
                        {linkCopied ? <Check className="w-4 h-4 shrink-0" /> : <Link2 className="w-4 h-4 shrink-0" />}
                        <span>{linkCopied ? t.linkCopied : t.copyDownloadLink}</span>
                      </motion.button>

                      {!isGuest && (
                        <motion.button
                          whileTap={{ scale: 0.94 }}
                          transition={{ duration: 0.15 }}
                          type="button"
                          disabled={readyTgSending}
                          onClick={() => void handleSendReadyToTelegram()}
                          className={`flex-1 min-w-[150px] min-h-[44px] px-3.5 rounded-xl border backdrop-blur-xl text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60 ${
                            readyTgSent
                              ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'border-sky-500/25 dark:border-sky-400/25 bg-sky-500/10 dark:bg-sky-400/10 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 dark:hover:bg-sky-400/20'
                          }`}
                        >
                          {readyTgSending ? (
                            <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                          ) : readyTgSent ? (
                            <Check className="w-4 h-4 shrink-0" />
                          ) : (
                            <Send className="w-4 h-4 shrink-0" />
                          )}
                          <span>
                            {readyTgSending
                              ? t.sendingToTelegram
                              : readyTgSent
                                ? t.sentToTelegram
                                : t.sendToTelegramBtn}
                          </span>
                        </motion.button>
                      )}

                      {isAdmin && isTelegramReady && (
                        <span className="min-h-[44px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.03] dark:bg-white/[0.05] text-[11px] font-medium text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1.5">
                          <Send className="w-3.5 h-3.5 shrink-0" />
                          <span>Telegram</span>
                        </span>
                      )}
                    </div>

                    {readyTgNotice && (
                      <div
                        className={`rounded-xl px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 backdrop-blur-xl border ${
                          readyTgNotice.type === 'info'
                            ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25'
                            : 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/25'
                        }`}
                      >
                        <span className="min-w-0 flex-1 break-words">{readyTgNotice.text}</span>
                        {readyTgNotice.needsSettings && onOpenSettings && (
                          <button
                            type="button"
                            onClick={onOpenSettings}
                            className="px-2.5 py-1 rounded-lg bg-sky-600 text-white text-[11px] font-semibold hover:bg-sky-500 transition shrink-0"
                          >
                            {t.sendToTelegramGoSettings}
                          </button>
                        )}
                        {readyTgNotice.botUsername && (
                          <a
                            href={`https://t.me/${readyTgNotice.botUsername.replace(/^@/, '')}?start=connect`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-2.5 py-1 rounded-lg bg-sky-600 text-white text-[11px] font-semibold hover:bg-sky-500 transition shrink-0"
                          >
                            {t.sendToTelegramOpenBot}
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {isBusy && (
                  <div className="h-1.5 w-full rounded-full bg-black/10 dark:bg-white/15 overflow-hidden">
                    <motion.div
                      initial={{ scaleX: 0.04 }}
                      animate={{ scaleX: Math.max(0.04, Math.min(1, jobProgress / 100)) }}
                      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                      style={{ transformOrigin: 'left' }}
                      className={`h-full w-full rounded-full will-change-transform ${
                        providerGlow === 'red'
                          ? 'bg-red-500'
                          : providerGlow === 'ytmusic'
                            ? 'bg-gradient-to-r from-rose-600 via-red-500 to-pink-500'
                            : providerGlow === 'instagram'
                              ? 'bg-gradient-to-r from-[#f58529] via-[#dd2a7b] to-[#8134af]'
                              : providerGlow === 'tiktok'
                                ? 'bg-gradient-to-r from-[#25f4ee] via-[#fe2c55] to-[#25f4ee]'
                                : providerGlow === 'x'
                                  ? 'bg-gradient-to-r from-[#1da1f2] via-[#00b4d8] to-[#1da1f2]'
                                  : providerGlow === 'pinterest'
                                    ? 'bg-gradient-to-r from-[#e60023] via-[#bd081c] to-[#ff4d5a]'
                                    : providerGlow === 'aparat'
                                      ? 'bg-gradient-to-r from-[#ed145b] via-[#ff2e73] to-[#c80b49]'
                                      : providerGlow === 'googleplay'
                                        ? 'bg-gradient-to-r from-[#01875f] via-[#10b981] to-[#06b6d4]'
                                        : 'bg-black dark:bg-white'
                      }`}
                    />
                  </div>
                )}
              </div>
            </motion.div>
            );
          })()}
        </AnimatePresence>
      </div>

      {/* Right Column: Admin Logs (above History) + Saved History */}
      <div className="lg:col-span-5 space-y-6">
        {isAdmin && (
          <div className="rounded-2xl bg-white/80 dark:bg-white/[0.055] border border-black/10 dark:border-white/15 shadow-[0_8px_28px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.75)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.52),inset_0_1px_0_rgba(255,255,255,0.16)] p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-7 h-7 rounded-lg bg-black/5 dark:bg-white/10 flex items-center justify-center text-black dark:text-white shrink-0">
                  <Terminal className="w-4 h-4" />
                </div>
                <h2 className="text-sm font-bold text-black dark:text-white truncate">
                  {t.adminLogsTitle}
                </h2>
                <span className="text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-300 shrink-0">
                  ({filteredAdminLogs.length})
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {!adminLogsHidden && (
                  <>
                    <button
                      type="button"
                      onClick={() => setAdminLogsPaused((prev) => !prev)}
                      title={adminLogsPaused ? t.adminLogsResume : t.adminLogsPause}
                      aria-label={adminLogsPaused ? t.adminLogsResume : t.adminLogsPause}
                      className={`h-8 px-2 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 border transition active:scale-95 ${
                        adminLogsPaused
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
                          : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {adminLogsPaused ? (
                        <Play className="w-3 h-3" />
                      ) : (
                        <Pause className="w-3 h-3" />
                      )}
                      <span>{adminLogsPaused ? t.adminLogsPause : t.adminLogsResume}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyAdminLogs}
                      disabled={filteredAdminLogs.length === 0}
                      title={adminLogsCopied ? t.adminLogsCopied : t.adminLogsCopy}
                      aria-label={adminLogsCopied ? t.adminLogsCopied : t.adminLogsCopy}
                      className="h-8 w-8 rounded-lg flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40 transition active:scale-95"
                    >
                      {adminLogsCopied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void fetchAdminLogs(false)}
                      title={t.adminLogsRefresh}
                      aria-label={t.adminLogsRefresh}
                      className="h-8 w-8 rounded-lg flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10 transition active:scale-95"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${adminLogsLoading ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleClearAdminLogs()}
                      title={t.adminLogsClear}
                      aria-label={t.adminLogsClear}
                      className="h-8 w-8 rounded-lg flex items-center justify-center text-red-600 dark:text-red-400 hover:bg-red-500/10 transition active:scale-95"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={toggleAdminLogsHidden}
                  title={adminLogsHidden ? t.adminLogsShow : t.adminLogsHide}
                  aria-label={adminLogsHidden ? t.adminLogsShow : t.adminLogsHide}
                  className="h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-[11px] font-semibold text-zinc-700 dark:text-zinc-200 bg-black/[0.04] dark:bg-white/[0.08] hover:bg-black/10 dark:hover:bg-white/15 transition active:scale-95"
                >
                  {adminLogsHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  {adminLogsHidden && <span>{t.adminLogsShow}</span>}
                </button>
              </div>
            </div>

            {!adminLogsHidden && (
              <>
                <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-black/[0.04] dark:bg-white/[0.04] border border-black/5 dark:border-white/10">
                  {(
                    [
                      { id: 'all', label: t.adminLogsAll },
                      { id: 'info', label: t.adminLogsInfo },
                      { id: 'warn', label: t.adminLogsWarn },
                      { id: 'error', label: t.adminLogsError },
                    ] as const
                  ).map((tab) => {
                    const active = adminLogLevel === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setAdminLogLevel(tab.id)}
                        className={`h-7 rounded-lg text-[11px] font-semibold transition ${
                          active
                            ? 'bg-black text-white dark:bg-white dark:text-black shadow-sm'
                            : 'text-zinc-600 dark:text-zinc-400 hover:text-black dark:hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <div
                  ref={adminLogBoxRef}
                  onScroll={handleAdminLogScroll}
                  dir="ltr"
                  className="h-64 overflow-y-auto rounded-xl bg-zinc-950/90 dark:bg-black/60 border border-black/15 dark:border-white/10 p-3 font-mono text-[11px] leading-relaxed text-zinc-200 space-y-1.5 text-left"
                >
                  {filteredAdminLogs.length === 0 ? (
                    <div className="h-full flex items-center justify-center text-zinc-500 text-xs font-sans">
                      {t.adminLogsEmpty}
                    </div>
                  ) : (
                    filteredAdminLogs.map((entry) => {
                      const timeStr = entry.timestamp.length >= 19 ? entry.timestamp.slice(11, 19) : entry.timestamp;
                      const levelCls =
                        entry.level === 'error'
                          ? 'text-red-400 bg-red-500/15 border-red-500/30'
                          : entry.level === 'warn'
                            ? 'text-amber-300 bg-amber-500/15 border-amber-500/30'
                            : 'text-sky-300 bg-sky-500/15 border-sky-500/30';
                      return (
                        <div
                          key={entry.id}
                          className="flex items-start gap-2 border-b border-white/[0.05] pb-1 last:border-b-0 last:pb-0 break-words"
                        >
                          <span className="text-zinc-500 tabular-nums shrink-0">{timeStr}</span>
                          <span
                            className={`px-1.5 py-0.2 rounded border text-[9px] font-bold uppercase tracking-wider shrink-0 ${levelCls}`}
                          >
                            {entry.level}
                          </span>
                          <span className="text-zinc-400 shrink-0">[{entry.source}]</span>
                          <span
                            className={`min-w-0 flex-1 whitespace-pre-wrap break-all ${
                              entry.level === 'error'
                                ? 'text-red-200'
                                : entry.level === 'warn'
                                  ? 'text-amber-100'
                                  : 'text-zinc-200'
                            }`}
                          >
                            {entry.message}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        )}

        <div className="rounded-2xl bg-white/80 dark:bg-white/[0.055] border border-black/10 dark:border-white/15 shadow-[0_8px_28px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.75)] dark:shadow-[0_12px_32px_rgba(0,0,0,0.52),inset_0_1px_0_rgba(255,255,255,0.16)] p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-black dark:text-white">
              {t.recentSaves}
            </h2>
            <span className="text-xs font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
              {history.length} {t.itemsCount}
            </span>
          </div>

          <AnimatePresence initial={false}>
            {historyPlayer && (
              <motion.div
                key={`history-player-${historyPlayer.item.id}`}
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.2 }}
                transformTemplate={isHistoryPlayerFullscreen ? () => 'none' : undefined}
                style={isHistoryPlayerFullscreen ? { transform: 'none' } : undefined}
                className={
                  isHistoryPlayerFullscreen
                    ? 'relative z-[9999] bg-black'
                    : 'rounded-xl overflow-hidden bg-black/95 border border-black/15 dark:border-white/20'
                }
              >
                <div className="px-3 py-2 bg-zinc-900/90 border-b border-white/10 flex items-center justify-between gap-2">
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="text-xs font-semibold text-white truncate">
                      {historyPlayer.item.title}
                    </span>
                    {historyPlayer.fromTelegram && isAdmin && (
                      <span className="px-1.5 py-0.5 rounded-md bg-white/10 text-[10px] font-medium text-zinc-200 inline-flex items-center gap-1 shrink-0">
                        <Send className="w-2.5 h-2.5" />
                        <span>{t.historyTelegramStream}</span>
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={closeHistoryPlayer}
                    aria-label={t.close}
                    className="min-h-[32px] min-w-[32px] rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {historyPlayer.loading ? (
                  <div className="py-10 px-4 flex flex-col items-center justify-center gap-2 text-zinc-300 text-xs">
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>{t.historyStreamLoading}</span>
                  </div>
                ) : historyPlayer.error ? (
                  <div className="px-4 py-4 text-xs text-red-300 bg-red-950/50 flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 leading-relaxed">{historyPlayer.error}</span>
                    <button
                      type="button"
                      onClick={() => void handleHistoryPlay(historyPlayer.item)}
                      className="px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white font-semibold shrink-0 transition"
                    >
                      {t.retryPlayback}
                    </button>
                  </div>
                ) : historyPlayer.kind === 'image' ? (
                  <div className="flex items-center justify-center max-h-[360px] bg-black">
                    <img
                      src={historyPlayer.src}
                      alt={historyPlayer.item.title}
                      className="w-full max-h-[360px] object-contain"
                    />
                  </div>
                ) : historyPlayer.kind === 'audio' ? (
                  <div className="p-3 bg-zinc-950 flex items-center gap-3">
                    <HistoryThumbnail
                      item={historyPlayer.item}
                      apiBase={apiBase}
                      className="w-12 h-12 rounded-lg overflow-hidden bg-white/10 flex items-center justify-center text-white shrink-0"
                      iconClassName="w-5 h-5 text-white"
                    />
                    <audio
                      key={historyPlayer.src}
                      controls
                      autoPlay
                      src={historyPlayer.src}
                      onError={() =>
                        setHistoryPlayer((prev) =>
                          prev ? { ...prev, error: t.historyStreamError } : prev
                        )
                      }
                      className="w-full min-w-0"
                    />
                  </div>
                ) : (
                  <CustomVideoPlayer
                    key={historyPlayer.src}
                    src={historyPlayer.src}
                    poster={resolveHistoryThumbSrc(historyPlayer.item, apiBase) || undefined}
                    title={historyPlayer.item.title}
                    apiBase={apiBase}
                    mediaUrl={historyPlayer.item.url}
                    onFullscreenChange={setIsHistoryPlayerFullscreen}
                    onError={() =>
                      setHistoryPlayer((prev) =>
                        prev ? { ...prev, error: t.historyStreamError } : prev
                      )
                    }
                  />
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {historyTgNotice && (
            <div
              className={`mb-3 rounded-xl px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 backdrop-blur-xl border ${
                historyTgNotice.type === 'info'
                  ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25'
                  : 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/25'
              }`}
            >
              <span className="min-w-0 flex-1 break-words">{historyTgNotice.text}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                {historyTgNotice.needsSettings && onOpenSettings && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="px-2.5 py-1 rounded-lg bg-sky-600 text-white text-[11px] font-semibold hover:bg-sky-500 transition"
                  >
                    {t.sendToTelegramGoSettings}
                  </button>
                )}
                {historyTgNotice.botUsername && (
                  <a
                    href={`https://t.me/${historyTgNotice.botUsername.replace(/^@/, '')}?start=connect`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1 rounded-lg bg-sky-600 text-white text-[11px] font-semibold hover:bg-sky-500 transition"
                  >
                    {t.sendToTelegramOpenBot}
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setHistoryTgNotice(null)}
                  aria-label={t.close}
                  className="p-1 rounded-lg hover:bg-black/10 dark:hover:bg-white/10"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {history.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-black/5 dark:bg-white/10 mx-auto flex items-center justify-center text-zinc-600 dark:text-zinc-300">
                <LottieIcon animationData={LOTTIE_EMPTY_MEDIA} className="w-9 h-9" />
              </div>
              <div className="text-sm font-semibold text-black dark:text-white">
                {t.emptySavesTitle}
              </div>
              <p className="text-xs text-zinc-600 dark:text-zinc-300 max-w-xs mx-auto leading-relaxed">
                {isGuest ? t.emptySavesDescGuest : t.emptySavesDesc}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-black/10 dark:divide-white/10 max-h-[312px] overflow-y-auto overscroll-contain pe-1">
              {history.map((item, index) => {
                const isPlayingThis =
                  historyPlayer?.item.id === item.id || activeMusicTrack?.id === item.id;
                const isPlayable = !isHistoryItemNonPlayable(item);
                return (
                  <motion.div
                    key={item.id}
                    initial={index < 7 ? { opacity: 0, y: 12 } : false}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                      duration: 0.22,
                      delay: Math.min(index, 6) * 0.04,
                      ease: [0.16, 1, 0.3, 1],
                    }}
                    className="py-3 first:pt-0 last:pb-0 flex items-center gap-2 sm:gap-3"
                  >
                    <HistoryThumbnail
                      item={item}
                      apiBase={apiBase}
                      className="w-12 h-9 sm:w-14 sm:h-10 rounded-lg overflow-hidden bg-zinc-200 dark:bg-zinc-900 shrink-0 flex items-center justify-center"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-black dark:text-white truncate">
                        {item.title}
                      </div>
                      <div className="text-[11px] text-zinc-600 dark:text-zinc-300 font-mono tabular-nums mt-0.5 flex items-center gap-1.5 truncate">
                        <span>{formatHistoryQualityBadge(item.quality, t)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatBytes(item.sizeBytes)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.savedAt}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
                      {/* Desktop / Windows inline actions */}
                      <div className="hidden sm:flex items-center gap-1">
                        {isPlayable && (
                          <button
                            type="button"
                            onClick={() => void handleHistoryPlay(item)}
                            aria-label={
                              activeMusicTrack?.id === item.id && isMusicPlaying
                                ? t.musicPauseBtn
                                : t.historyPlay
                            }
                            title={
                              activeMusicTrack?.id === item.id && isMusicPlaying
                                ? t.musicPauseBtn
                                : t.historyPlay
                            }
                            className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl active:scale-95 transition ${
                              isPlayingThis
                                ? 'bg-black text-white dark:bg-white dark:text-black'
                                : 'text-black dark:text-white hover:bg-black/5 dark:hover:bg-white/10'
                            }`}
                          >
                            {activeMusicTrack?.id === item.id && isMusicPlaying ? (
                              <Pause className="w-4 h-4 fill-current" />
                            ) : (
                              <Play className={`w-4 h-4 ${isPlayingThis ? 'fill-current' : ''}`} />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleHistoryCopyLink(item)}
                          disabled={copyingHistoryId === item.id}
                          aria-label={copiedHistoryId === item.id ? t.linkCopied : t.copyDownloadLink}
                          title={copiedHistoryId === item.id ? t.linkCopied : t.copyDownloadLink}
                          className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl active:scale-95 transition disabled:opacity-60 ${
                            copiedHistoryId === item.id
                              ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                              : 'text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10'
                          }`}
                        >
                          {copyingHistoryId === item.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : copiedHistoryId === item.id ? (
                            <Check className="w-4 h-4" />
                          ) : (
                            <Link2 className="w-4 h-4" />
                          )}
                        </button>
                        {!isGuest && (
                          <button
                            type="button"
                            onClick={() => void handleSendHistoryToTelegram(item)}
                            disabled={sendingHistoryTgId === item.id}
                            aria-label={sentHistoryTgId === item.id ? t.sentToTelegram : t.sendToTelegramBtn}
                            title={sentHistoryTgId === item.id ? t.sentToTelegram : t.sendToTelegramBtn}
                            className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl active:scale-95 transition disabled:opacity-60 ${
                              sentHistoryTgId === item.id
                                ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                                : 'text-sky-600 dark:text-sky-400 hover:bg-sky-500/10'
                            }`}
                          >
                            {sendingHistoryTgId === item.id ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : sentHistoryTgId === item.id ? (
                              <Check className="w-4 h-4" />
                            ) : (
                              <Send className="w-4 h-4" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleHistoryDownload(item)}
                          aria-label={t.reDownload}
                          title={t.reDownload}
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition"
                        >
                          <ArrowDownToLine className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleHistoryDelete(item)}
                          aria-label={t.historyDelete}
                          title={t.historyDelete}
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-zinc-600 dark:text-zinc-300 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 active:scale-95 transition"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Android / Mobile compact actions + 3-dots menu */}
                      <div className="flex sm:hidden items-center gap-0.5">
                        {isPlayable && (
                          <button
                            type="button"
                            onClick={() => void handleHistoryPlay(item)}
                            aria-label={
                              activeMusicTrack?.id === item.id && isMusicPlaying
                                ? t.musicPauseBtn
                                : t.historyPlay
                            }
                            title={
                              activeMusicTrack?.id === item.id && isMusicPlaying
                                ? t.musicPauseBtn
                                : t.historyPlay
                            }
                            className={`min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl active:scale-95 transition ${
                              isPlayingThis
                                ? 'bg-black text-white dark:bg-white dark:text-black'
                                : 'text-black dark:text-white hover:bg-black/5 dark:hover:bg-white/10'
                            }`}
                          >
                            {activeMusicTrack?.id === item.id && isMusicPlaying ? (
                              <Pause className="w-4 h-4 fill-current" />
                            ) : (
                              <Play className={`w-4 h-4 ${isPlayingThis ? 'fill-current' : ''}`} />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openHistoryMenu(item)}
                          aria-label={t.historyMoreOptions}
                          title={t.historyMoreOptions}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition"
                        >
                          <MoreVertical className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {historyMenuItem && (() => {
              const menuItem = historyMenuItem;
              const menuPlayable = !isHistoryItemNonPlayable(menuItem);
              const menuIsPlaying =
                activeMusicTrack?.id === menuItem.id && isMusicPlaying;
              const menuIsActivePlayer =
                historyPlayer?.item.id === menuItem.id || activeMusicTrack?.id === menuItem.id;
              const menuIsCopying = copyingHistoryId === menuItem.id;
              const menuIsCopied = copiedHistoryId === menuItem.id;

              return (
                <motion.div
                  key="history-item-menu-backdrop"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16 }}
                  onClick={closeHistoryMenu}
                  className="fixed inset-0 z-[85] bg-black/55 dark:bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
                >
                  <motion.div
                    role="dialog"
                    aria-modal="true"
                    aria-label={menuItem.title}
                    initial={{ y: '100%', opacity: 0.9 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: '100%', opacity: 0.9 }}
                    transition={{ type: 'spring', damping: 30, stiffness: 360 }}
                    onClick={(e) => e.stopPropagation()}
                    className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-white/95 dark:bg-zinc-950/95 backdrop-blur-2xl border-t sm:border border-black/10 dark:border-white/15 ring-1 ring-inset ring-black/[0.04] dark:ring-white/[0.08] shadow-[0_-12px_48px_rgba(0,0,0,0.35)] overflow-hidden pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-4"
                  >
                    <div className="pt-2.5 pb-1 flex justify-center sm:hidden">
                      <div className="w-10 h-1 rounded-full bg-black/15 dark:bg-white/20" />
                    </div>

                    <div className="px-4 py-3 border-b border-black/10 dark:border-white/10 flex items-center gap-3">
                      <HistoryThumbnail
                        item={menuItem}
                        apiBase={apiBase}
                        className="w-12 h-9 rounded-lg overflow-hidden bg-zinc-200 dark:bg-zinc-900 shrink-0 flex items-center justify-center"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold text-black dark:text-white truncate">
                          {menuItem.title}
                        </div>
                        <div className="text-[11px] text-zinc-600 dark:text-zinc-300 font-mono tabular-nums mt-0.5 flex items-center gap-1.5 truncate">
                          <span>{formatHistoryQualityBadge(menuItem.quality, t)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatBytes(menuItem.sizeBytes)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{menuItem.savedAt}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={closeHistoryMenu}
                        aria-label={t.close}
                        className="min-h-[36px] min-w-[36px] rounded-xl flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10 transition shrink-0"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="p-3 space-y-1.5">
                      {menuPlayable && (
                        <button
                          type="button"
                          onClick={() => {
                            const target = menuItem;
                            closeHistoryMenu();
                            window.setTimeout(() => {
                              void handleHistoryPlay(target);
                            }, 40);
                          }}
                          className={`w-full min-h-[48px] px-3.5 rounded-2xl flex items-center gap-3 text-sm font-semibold transition active:scale-[0.99] ${
                            menuIsActivePlayer
                              ? 'bg-black text-white dark:bg-white dark:text-black'
                              : 'bg-black/[0.04] dark:bg-white/[0.06] text-black dark:text-white hover:bg-black/10 dark:hover:bg-white/12'
                          }`}
                        >
                          {menuIsPlaying ? (
                            <Pause className="w-4 h-4 shrink-0 fill-current" />
                          ) : (
                            <Play className={`w-4 h-4 shrink-0 ${menuIsActivePlayer ? 'fill-current' : ''}`} />
                          )}
                          <span className="flex-1 text-start truncate">
                            {menuIsPlaying ? t.musicPauseBtn : t.historyPlay}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={menuIsCopying}
                        onClick={async () => {
                          const target = menuItem;
                          const copiedNow = await handleHistoryCopyLink(target);
                          if (copiedNow) {
                            historyMenuCloseTimerRef.current = window.setTimeout(() => {
                              closeHistoryMenu();
                            }, 550);
                          } else {
                            closeHistoryMenu();
                          }
                        }}
                        className={`w-full min-h-[48px] px-3.5 rounded-2xl flex items-center gap-3 text-sm font-semibold transition active:scale-[0.99] disabled:opacity-60 ${
                          menuIsCopied
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                            : 'bg-black/[0.04] dark:bg-white/[0.06] text-black dark:text-white hover:bg-black/10 dark:hover:bg-white/12'
                        }`}
                      >
                        {menuIsCopying ? (
                          <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                        ) : menuIsCopied ? (
                          <Check className="w-4 h-4 shrink-0" />
                        ) : (
                          <Link2 className="w-4 h-4 shrink-0" />
                        )}
                        <span className="flex-1 text-start truncate">
                          {menuIsCopied ? t.linkCopied : t.copyDownloadLink}
                        </span>
                      </button>

                      {!isGuest && (
                        <button
                          type="button"
                          disabled={sendingHistoryTgId === menuItem.id}
                          onClick={async () => {
                            const target = menuItem;
                            const ok = await handleSendHistoryToTelegram(target);
                            if (ok) {
                              historyMenuCloseTimerRef.current = window.setTimeout(() => {
                                closeHistoryMenu();
                              }, 550);
                            } else {
                              closeHistoryMenu();
                            }
                          }}
                          className={`w-full min-h-[48px] px-3.5 rounded-2xl flex items-center gap-3 text-sm font-semibold transition active:scale-[0.99] disabled:opacity-60 ${
                            sentHistoryTgId === menuItem.id
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                              : 'bg-sky-500/10 dark:bg-sky-400/10 text-sky-700 dark:text-sky-300 border border-sky-500/20 hover:bg-sky-500/15'
                          }`}
                        >
                          {sendingHistoryTgId === menuItem.id ? (
                            <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                          ) : sentHistoryTgId === menuItem.id ? (
                            <Check className="w-4 h-4 shrink-0" />
                          ) : (
                            <Send className="w-4 h-4 shrink-0" />
                          )}
                          <span className="flex-1 text-start truncate">
                            {sendingHistoryTgId === menuItem.id
                              ? t.sendingToTelegram
                              : sentHistoryTgId === menuItem.id
                                ? t.sentToTelegram
                                : t.sendToTelegramBtn}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          const target = menuItem;
                          closeHistoryMenu();
                          void handleHistoryDownload(target);
                        }}
                        className="w-full min-h-[48px] px-3.5 rounded-2xl flex items-center gap-3 text-sm font-semibold bg-black/[0.04] dark:bg-white/[0.06] text-black dark:text-white hover:bg-black/10 dark:hover:bg-white/12 transition active:scale-[0.99]"
                      >
                        <ArrowDownToLine className="w-4 h-4 shrink-0" />
                        <span className="flex-1 text-start truncate">{t.reDownload}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const target = menuItem;
                          closeHistoryMenu();
                          handleHistoryDelete(target);
                        }}
                        className="w-full min-h-[48px] px-3.5 rounded-2xl flex items-center gap-3 text-sm font-semibold bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/15 transition active:scale-[0.99]"
                      >
                        <Trash2 className="w-4 h-4 shrink-0" />
                        <span className="flex-1 text-start truncate">{t.historyDelete}</span>
                      </button>
                    </div>
                  </motion.div>
                </motion.div>
              );
            })()}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
};
