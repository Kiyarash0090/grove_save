import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDownToLine,
  Captions,
  Check,
  ChevronDown,
  CloudDownload,
  Film,
  Link2,
  Loader2,
  Music,
  Send,
  Volume2,
  X,
} from 'lucide-react';
import type { TranslationDict } from '../i18n';
import type {
  MediaAudioTrack,
  MediaSubtitleTrack,
  SavedItem,
} from './DownloaderView';
import { LottieIcon } from './LottieIcon';
import {
  LOTTIE_ANALYZING_ORBIT,
  LOTTIE_DOWNLOAD_PULSE,
  LOTTIE_SUCCESS_CHECK,
} from '../utils/lottieAnimations';
import { AnimeProgressNumber, AnimeProgressRing } from './AnimeVisuals';

export interface YouTubeDownloadTarget {
  url: string;
  id?: string | null;
  title: string;
  author: string;
  thumbnail: string | null;
  durationSeconds?: number | null;
  durationText?: string | null;
  isMusic?: boolean;
  isShort?: boolean;
  initialQualities?: string[] | null;
  initialQuality?: string | null;
  audioFormatId?: string | null;
  nonce: number;
}

interface YouTubeDownloadModalProps {
  target: YouTubeDownloadTarget | null;
  onClose: () => void;
  t: TranslationDict;
  apiBase: string;
  defaultQuality: string;
  isAdmin?: boolean;
  onAddHistory: (item: SavedItem) => void;
}

interface ReadyYouTubeJob {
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

const DEFAULT_YT_QUALITIES = ['1080p', '720p', '480p', '360p'];
const TECHNICAL_ERROR_RE =
  /(proxy|xray|server|socks|cookie|po\s*token|bgutil|yt-dlp|ytdl|ffmpeg|econn|etimedout|enotfound|connect\s|telegram|mtproto|bot\s*api|server disk|\bip\b|rate-limit|confirm you.?re not a bot|sign in to confirm|login_required|http\s*[45]\d\d|backend|پروکسی|سرور|کوکی|تلگرام)/i;

function formatUserSafeError(
  detail: string | null | undefined,
  fallback: string,
  isAdmin?: boolean
): string {
  const trimmed = typeof detail === 'string' ? detail.trim() : '';
  if (!trimmed) return fallback;
  if (isAdmin) return trimmed;
  if (TECHNICAL_ERROR_RE.test(trimmed)) return fallback;
  return trimmed;
}

function formatDuration(sec: number | null | undefined): string | null {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec <= 0) return null;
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

function sanitizeThumbnail(raw: string | null | undefined, apiBase: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/media/thumbnail')) {
    return `${apiBase}${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${apiBase}/api/media/thumbnail?url=${encodeURIComponent(trimmed)}`;
    }
  } catch {
    return null;
  }
  return null;
}

export const YouTubeDownloadModal: React.FC<YouTubeDownloadModalProps> = ({
  target,
  onClose,
  t,
  apiBase,
  defaultQuality,
  isAdmin = false,
  onAddHistory,
}) => {
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [resolvedTitle, setResolvedTitle] = useState('');
  const [resolvedAuthor, setResolvedAuthor] = useState('');
  const [resolvedThumb, setResolvedThumb] = useState<string | null>(null);
  const [resolvedDurationSec, setResolvedDurationSec] = useState<number | null>(null);
  const [qualities, setQualities] = useState<string[]>(DEFAULT_YT_QUALITIES);
  const [qualitySizes, setQualitySizes] = useState<Record<string, number>>({});
  const [audioTracks, setAudioTracks] = useState<MediaAudioTrack[]>([]);
  const [manualSubtitles, setManualSubtitles] = useState<MediaSubtitleTrack[]>([]);
  const [autoSubtitles, setAutoSubtitles] = useState<MediaSubtitleTrack[]>([]);

  const [downloadMode, setDownloadMode] = useState<'video' | 'audio'>('video');
  const [selectedQuality, setSelectedQuality] = useState<string>('1080p');
  const [selectedAudioFormatId, setSelectedAudioFormatId] = useState<string>('');
  const [subFilter, setSubFilter] = useState('');
  const [showSubtitlesSection, setShowSubtitlesSection] = useState(false);
  const [showAutoSubs, setShowAutoSubs] = useState(false);

  const [jobStage, setJobStage] = useState<'idle' | 'downloading' | 'processing' | 'ready'>('idle');
  const [jobProgress, setJobProgress] = useState(0);
  const [jobBytes, setJobBytes] = useState(0);
  const [readyJob, setReadyJob] = useState<ReadyYouTubeJob | null>(null);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [cancellingJob, setCancellingJob] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const pollTimerRef = useRef<number | null>(null);
  const activeJobIdRef = useRef<string | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopPolling();
    };
  }, []);

  // Reset and inspect whenever target changes
  useEffect(() => {
    stopPolling();
    activeJobIdRef.current = null;

    if (!target) return;

    const initialMode: 'video' | 'audio' = target.isMusic ? 'audio' : 'video';
    const initialList =
      target.initialQualities && target.initialQualities.length > 0
        ? target.initialQualities.filter((q) => q !== 'audio' && q !== 'best')
        : DEFAULT_YT_QUALITIES;
    const normalizedInitialList = initialList.length > 0 ? initialList : DEFAULT_YT_QUALITIES;
    const preferredQuality =
      target.initialQuality && normalizedInitialList.includes(target.initialQuality)
        ? target.initialQuality
        : normalizedInitialList.includes(defaultQuality)
          ? defaultQuality
          : normalizedInitialList[0];

    setInspecting(true);
    setInspectError(null);
    setResolvedTitle(target.title);
    setResolvedAuthor(target.author);
    setResolvedThumb(sanitizeThumbnail(target.thumbnail, apiBase));
    setResolvedDurationSec(target.durationSeconds ?? null);
    setQualities(normalizedInitialList);
    setQualitySizes({});
    setAudioTracks([]);
    setManualSubtitles([]);
    setAutoSubtitles([]);
    setDownloadMode(initialMode);
    setSelectedQuality(preferredQuality);
    setSelectedAudioFormatId(target.audioFormatId || '');
    setSubFilter('');
    setShowSubtitlesSection(false);
    setShowAutoSubs(false);
    setJobStage('idle');
    setJobProgress(0);
    setJobBytes(0);
    setReadyJob(null);
    setSavedConfirmed(false);
    setLinkCopied(false);
    setCancellingJob(false);
    setErrorMsg(null);
    setImgFailed(false);

    const ctrl = new AbortController();

    fetch(`${apiBase}/api/media/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: target.url }),
      signal: ctrl.signal,
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as {
          title?: string;
          author?: string;
          durationSeconds?: number | null;
          thumbnail?: string | null;
          qualities?: string[];
          qualitySizes?: Record<string, unknown>;
          audioTracks?: MediaAudioTrack[];
          manualSubtitles?: MediaSubtitleTrack[];
          autoSubtitles?: MediaSubtitleTrack[];
          error?: string;
        } | null;

        if (!res.ok || !data) {
          setInspectError(formatUserSafeError(data?.error, t.inspectFailed, isAdmin));
          return;
        }

        if (typeof data.title === 'string' && data.title.trim()) {
          setResolvedTitle(data.title.trim());
        }
        if (typeof data.author === 'string' && data.author.trim()) {
          setResolvedAuthor(data.author.trim());
        }
        if (typeof data.durationSeconds === 'number' && Number.isFinite(data.durationSeconds)) {
          setResolvedDurationSec(data.durationSeconds);
        }
        if (typeof data.thumbnail === 'string' && data.thumbnail.trim()) {
          const cleanThumb = sanitizeThumbnail(data.thumbnail, apiBase);
          if (cleanThumb) setResolvedThumb(cleanThumb);
        }

        const rawQualities = Array.isArray(data.qualities)
          ? data.qualities.filter((q) => q !== 'audio' && q !== 'best')
          : [];
        if (rawQualities.length > 0) {
          setQualities(rawQualities);
          setSelectedQuality((curr) =>
            rawQualities.includes(curr)
              ? curr
              : rawQualities.includes(defaultQuality)
                ? defaultQuality
                : rawQualities[0]
          );
        }

        if (data.qualitySizes && typeof data.qualitySizes === 'object') {
          const cleanSizes = Object.fromEntries(
            Object.entries(data.qualitySizes).filter(
              ([, v]) => typeof v === 'number' && Number.isFinite(v) && v > 0
            ) as Array<[string, number]>
          );
          setQualitySizes(cleanSizes);
        }

        const tracks = Array.isArray(data.audioTracks) ? data.audioTracks : [];
        setAudioTracks(tracks);
        if (tracks.length > 0) {
          setSelectedAudioFormatId((curr) => {
            if (curr && tracks.some((tr) => tr.formatId === curr)) return curr;
            const def = tracks.find((tr) => tr.isDefault) || tracks[0];
            return def ? def.formatId : '';
          });
        }

        const manualSubs = Array.isArray(data.manualSubtitles) ? data.manualSubtitles : [];
        const autoSubs = Array.isArray(data.autoSubtitles) ? data.autoSubtitles : [];
        setManualSubtitles(manualSubs);
        setAutoSubtitles(autoSubs);
        setShowAutoSubs(manualSubs.length === 0 && autoSubs.length > 0);
      })
      .catch((err: unknown) => {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setInspectError(t.inspectFailed);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) {
          setInspecting(false);
        }
      });

    return () => {
      ctrl.abort();
    };
  }, [apiBase, defaultQuality, isAdmin, t.inspectFailed, target]);

  // Escape key closes modal
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        stopPolling();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, target]);

  const isBusy = jobStage === 'downloading' || jobStage === 'processing';
  const isMusicAccent = Boolean(target?.isMusic);

  const handleClose = () => {
    stopPolling();
    onClose();
  };

  const handleSelectMode = (mode: 'video' | 'audio') => {
    if (isBusy || mode === downloadMode) return;
    setDownloadMode(mode);
    setErrorMsg(null);
    if (readyJob) {
      setJobStage('idle');
      setReadyJob(null);
      setSavedConfirmed(false);
    }
  };

  const handleSelectQuality = (q: string) => {
    if (isBusy) return;
    setDownloadMode('video');
    setSelectedQuality(q);
    setErrorMsg(null);
    if (readyJob && readyJob.quality !== q) {
      setJobStage('idle');
      setReadyJob(null);
      setSavedConfirmed(false);
    }
  };

  const handleSelectAudioTrack = (formatId: string) => {
    if (isBusy) return;
    setSelectedAudioFormatId(formatId);
    setErrorMsg(null);
    if (readyJob) {
      setJobStage('idle');
      setReadyJob(null);
      setSavedConfirmed(false);
    }
  };

  const startDownload = async () => {
    if (!target) return;
    stopPolling();
    const effectiveQuality = downloadMode === 'audio' ? 'audio' : selectedQuality;
    setJobStage('downloading');
    setJobProgress(4);
    setJobBytes(0);
    setReadyJob(null);
    setSavedConfirmed(false);
    setLinkCopied(false);
    setErrorMsg(null);

    try {
      const res = await fetch(`${apiBase}/api/media/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: target.url,
          quality: effectiveQuality,
          title: resolvedTitle || target.title,
          author: resolvedAuthor || target.author,
          ...(selectedAudioFormatId ? { audioFormatId: selectedAudioFormatId } : {}),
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
            const completed: ReadyYouTubeJob = {
              jobId,
              url: target.url,
              title: resolvedTitle || target.title,
              author: resolvedAuthor || target.author,
              quality: effectiveQuality,
              sizeBytes: finalSize,
              thumbnail: resolvedThumb,
              fileId: job.fileId ?? null,
              downloadPath: job.downloadPath,
            };
            setReadyJob(completed);
            setJobProgress(100);
            setJobStage('ready');

            const newHistoryId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            onAddHistory({
              id: newHistoryId,
              jobId,
              ...(job.fileId ? { fileId: job.fileId } : {}),
              ...(job.mimeType ? { mimeType: job.mimeType } : {}),
              ...(job.fileName ? { fileName: job.fileName } : {}),
              url: target.url,
              title: resolvedTitle || target.title,
              author: resolvedAuthor || target.author,
              quality: effectiveQuality,
              sizeBytes: finalSize,
              thumbnail: resolvedThumb,
              savedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            });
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
    } catch (err: unknown) {
      activeJobIdRef.current = null;
      setJobStage('idle');
      const msg = err instanceof Error ? err.message : '';
      setErrorMsg(formatUserSafeError(msg, t.downloadFailed, isAdmin));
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
        // Reset cleanly
      }
    }
    setCancellingJob(false);
    setJobStage('idle');
    setJobProgress(0);
    setJobBytes(0);
    setReadyJob(null);
  };

  const triggerFileSave = async (jobId: string, fileId?: string | null) => {
    const href = fileId
      ? `${apiBase}/api/download/${encodeURIComponent(fileId)}`
      : `${apiBase}/api/media/files/${encodeURIComponent(jobId)}`;
    try {
      const probe = await fetch(href, { method: 'HEAD' });
      if (!probe.ok) {
        let detail = '';
        try {
          const failed = await fetch(href, { headers: { Range: 'bytes=0-0' } });
          const body = (await failed.json()) as { error?: string };
          if (typeof body?.error === 'string') detail = body.error;
        } catch {
          // ignore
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
  };

  const copyDownloadLink = async () => {
    if (!readyJob) return;
    const path = readyJob.downloadPath
      ? `${apiBase}${readyJob.downloadPath}`
      : readyJob.fileId
        ? `${apiBase}/api/download/${encodeURIComponent(readyJob.fileId)}`
        : `${apiBase}/api/media/files/${encodeURIComponent(readyJob.jobId)}`;
    const absolute = /^https?:\/\//i.test(path) ? path : `${window.location.origin}${path}`;

    let ok = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(absolute);
        ok = true;
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = absolute;
        textarea.setAttribute('readonly', '');
        textarea.className = 'fixed -top-[9999px] -left-[9999px] opacity-0 pointer-events-none';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        ok = document.execCommand('copy');
        textarea.remove();
      } catch {
        ok = false;
      }
    }

    if (ok) {
      setSavedConfirmed(true);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    } else {
      setErrorMsg(t.clipboardBlocked);
    }
  };

  const totalSubs = manualSubtitles.length + autoSubtitles.length;
  const qFilter = subFilter.trim().toLowerCase();
  const filteredManual = qFilter
    ? manualSubtitles.filter(
        (s) => s.label.toLowerCase().includes(qFilter) || s.lang.toLowerCase().includes(qFilter)
      )
    : manualSubtitles;
  const filteredAuto = qFilter
    ? autoSubtitles.filter(
        (s) => s.label.toLowerCase().includes(qFilter) || s.lang.toLowerCase().includes(qFilter)
      )
    : autoSubtitles;

  const durationFormatted = formatDuration(resolvedDurationSec) || target?.durationText || null;

  return (
    <AnimatePresence>
      {target && (
        <motion.div
          key={`yt-dl-backdrop-${target.nonce}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={() => {
            if (!isBusy) handleClose();
          }}
          className="fixed inset-0 z-[75] bg-black/55 dark:bg-black/75 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={isMusicAccent ? t.youtubeMusicDownloadTitle : t.youtubeDownloadTitle}
            initial={{ opacity: 0, y: 28, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 22, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 400, damping: 32, mass: 0.82 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-xl max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-white/95 dark:bg-zinc-950/95 backdrop-blur-2xl border border-black/12 dark:border-white/18 ring-1 ring-inset ring-black/[0.04] dark:ring-white/[0.08] shadow-[0_24px_70px_rgba(0,0,0,0.38)] overflow-hidden"
          >
            {/* Modal Header */}
            <div className="shrink-0 px-5 pt-4 pb-3 border-b border-black/10 dark:border-white/10 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`w-9 h-9 rounded-xl flex items-center justify-center text-white shrink-0 shadow-sm ${
                    isMusicAccent
                      ? 'bg-gradient-to-tr from-rose-600 to-red-500 shadow-rose-600/30'
                      : 'bg-red-600 shadow-red-600/30'
                  }`}
                >
                  {isMusicAccent ? (
                    <Music className="w-4 h-4" />
                  ) : (
                    <ArrowDownToLine className="w-4 h-4" />
                  )}
                </span>
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-bold text-black dark:text-white truncate">
                    {isMusicAccent ? t.youtubeMusicDownloadTitle : t.youtubeDownloadTitle}
                  </h2>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                    {jobStage === 'ready' ? t.readyInApp : t.readyToSave}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleClose}
                aria-label={t.close}
                className="min-h-[40px] min-w-[40px] rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.06] text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white hover:bg-black/[0.08] dark:hover:bg-white/[0.12] flex items-center justify-center transition active:scale-95 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 space-y-5">
              {/* Video / Track Preview Card */}
              <div className="flex items-start gap-3.5">
                <div
                  className={`relative shrink-0 overflow-hidden rounded-2xl bg-zinc-200 dark:bg-zinc-900 border border-black/10 dark:border-white/15 ${
                    isMusicAccent
                      ? 'w-20 h-20'
                      : target.isShort
                        ? 'w-16 aspect-[9/16]'
                        : 'w-28 sm:w-32 aspect-video'
                  }`}
                >
                  {resolvedThumb && !imgFailed ? (
                    <img
                      src={resolvedThumb}
                      alt={resolvedTitle}
                      referrerPolicy="no-referrer"
                      onError={() => setImgFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-red-600/80 to-zinc-950 text-white">
                      {isMusicAccent ? <Music className="w-6 h-6" /> : <Film className="w-6 h-6" />}
                    </div>
                  )}
                  {durationFormatted && (
                    <span className="absolute bottom-1 end-1 px-1.5 py-0.5 rounded-md bg-black/80 text-white text-[10px] font-mono tabular-nums leading-none">
                      {durationFormatted}
                    </span>
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <h3 className="text-sm sm:text-base font-bold text-black dark:text-white line-clamp-2 leading-snug">
                    {resolvedTitle}
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                    <span className="font-medium truncate max-w-[240px]">{resolvedAuthor}</span>
                    {target.isShort && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-red-600 dark:text-red-400 font-semibold">
                          {t.youtubeShortsBadge}
                        </span>
                      </>
                    )}
                  </div>
                  {inspecting && (
                    <div className="pt-1 flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                      <LottieIcon animationData={LOTTIE_ANALYZING_ORBIT} className="w-4 h-4 text-red-500 shrink-0" />
                      <span>{t.youtubeDownloadLoadingMeta}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Format Switcher: Video (MP4) vs Audio (MP3) */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] border border-black/10 dark:border-white/10">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleSelectMode('video')}
                  className={`min-h-[42px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-60 ${
                    downloadMode === 'video'
                      ? isMusicAccent
                        ? 'bg-gradient-to-tr from-rose-600 to-red-500 text-white shadow-sm'
                        : 'bg-red-600 text-white shadow-sm'
                      : 'text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white'
                  }`}
                >
                  <Film className="w-4 h-4 shrink-0" />
                  <span>{t.youtubeDownloadVideoTab}</span>
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleSelectMode('audio')}
                  className={`min-h-[42px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-60 ${
                    downloadMode === 'audio'
                      ? isMusicAccent
                        ? 'bg-gradient-to-tr from-rose-600 to-red-500 text-white shadow-sm'
                        : 'bg-red-600 text-white shadow-sm'
                      : 'text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white'
                  }`}
                >
                  <Music className="w-4 h-4 shrink-0" />
                  <span>{t.youtubeDownloadAudioTab}</span>
                </button>
              </div>

              {/* Video Quality Grid OR Audio Mode Summary */}
              {downloadMode === 'video' ? (
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                    {t.selectQuality}
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {qualities.map((q) => {
                      const meta = t.qualityLabels[q] || { label: q, sub: '' };
                      const sizeBytes = qualitySizes[q];
                      const sizeText =
                        sizeBytes && sizeBytes > 0 ? formatBytes(sizeBytes) : meta.sub;
                      const active = selectedQuality === q;
                      return (
                        <button
                          key={q}
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleSelectQuality(q)}
                          className={`min-h-[54px] px-2 py-2 rounded-xl border text-center flex flex-col items-center justify-center gap-0.5 transition active:scale-[0.97] cursor-pointer disabled:opacity-60 ${
                            active
                              ? isMusicAccent
                                ? 'bg-gradient-to-tr from-rose-600 to-red-500 text-white border-rose-600 shadow-[0_6px_18px_rgba(225,29,72,0.32)]'
                                : 'bg-red-600 text-white border-red-600 shadow-[0_6px_18px_rgba(220,38,38,0.32)]'
                              : 'bg-white dark:bg-zinc-900/70 text-black dark:text-white border-black/10 dark:border-white/15 hover:border-red-500/45'
                          }`}
                        >
                          <span className="text-xs font-bold font-mono tabular-nums whitespace-nowrap">
                            {meta.label}
                          </span>
                          <span
                            className={`text-[10px] tabular-nums whitespace-nowrap ${
                              active ? 'opacity-85' : 'text-zinc-500 dark:text-zinc-400'
                            }`}
                          >
                            {sizeText}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-rose-500/25 bg-rose-500/[0.06] dark:bg-rose-500/10 p-3.5 flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-rose-600/15 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                    <Music className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-bold text-black dark:text-white">
                      {t.audioOnlyLabel}
                    </div>
                    <p className="text-[11px] text-zinc-600 dark:text-zinc-300 leading-relaxed">
                      {t.audioOnlyDesc}
                    </p>
                  </div>
                </div>
              )}

              {/* Audio Tracks Selector (when multiple dubbed/original audio tracks exist) */}
              {audioTracks.length > 0 && (
                <div className="space-y-2.5 pt-1 border-t border-black/10 dark:border-white/10">
                  <div className="pt-2 text-xs font-semibold text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5">
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>{t.audioTracksSection}</span>
                    <span className="text-[11px] font-mono tabular-nums text-zinc-400">
                      ({audioTracks.length})
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-40 overflow-y-auto overscroll-contain pe-1">
                    {audioTracks.map((track) => {
                      const active = selectedAudioFormatId === track.formatId;
                      return (
                        <button
                          key={track.formatId}
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleSelectAudioTrack(track.formatId)}
                          className={`min-h-[44px] px-3 py-2 rounded-xl border text-start flex flex-col justify-center gap-0.5 transition active:scale-[0.98] cursor-pointer disabled:opacity-60 ${
                            active
                              ? 'bg-black text-white border-black dark:bg-white dark:text-black dark:border-white'
                              : 'bg-white dark:bg-zinc-900/70 text-black dark:text-white border-black/10 dark:border-white/15 hover:border-black/30 dark:hover:border-white/40'
                          }`}
                        >
                          <span className="text-xs font-semibold truncate w-full">
                            {track.label}
                          </span>
                          <span
                            className={`text-[10px] font-mono tabular-nums ${
                              active ? 'opacity-80' : 'text-zinc-500 dark:text-zinc-400'
                            }`}
                          >
                            {track.language.toUpperCase()}
                            {track.abr ? ` · ${track.abr}k` : ` · ${track.ext.toUpperCase()}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Subtitles Download Section */}
              {totalSubs > 0 && (
                <div className="space-y-2.5 pt-1 border-t border-black/10 dark:border-white/10">
                  <button
                    type="button"
                    onClick={() => setShowSubtitlesSection((v) => !v)}
                    className="w-full min-h-[40px] pt-1 flex items-center justify-between text-xs font-semibold text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white transition cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Captions className="w-3.5 h-3.5" />
                      <span>
                        {t.subtitlesSection} ({totalSubs})
                      </span>
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 transition-transform ${
                        showSubtitlesSection ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {showSubtitlesSection && (
                    <div className="space-y-2.5">
                      {totalSubs > 8 && (
                        <input
                          type="search"
                          value={subFilter}
                          onChange={(e) => setSubFilter(e.target.value)}
                          placeholder={t.filterLanguagesPlaceholder}
                          className="w-full min-h-[40px] px-3 rounded-xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/15 text-xs text-black dark:text-white placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-red-500/30"
                        />
                      )}

                      {manualSubtitles.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                            {t.manualSubtitlesLabel} ({filteredManual.length})
                          </div>
                          {filteredManual.length === 0 ? (
                            <p className="text-xs text-zinc-400">{t.noSubtitlesFound}</p>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto overscroll-contain pe-1">
                              {filteredManual.map((sub) => {
                                const subDownloadUrl = `${apiBase}/api/media/subtitle?url=${encodeURIComponent(
                                  target.url
                                )}&lang=${encodeURIComponent(sub.lang)}&auto=0&download=1`;
                                return (
                                  <a
                                    key={`yt-sub-m-${sub.lang}`}
                                    href={subDownloadUrl}
                                    download={`subtitle_${sub.lang}.vtt`}
                                    className="min-h-[40px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-zinc-900/70 text-black dark:text-white flex items-center justify-between gap-2 hover:border-red-500/40 transition"
                                  >
                                    <span className="text-xs font-medium truncate">
                                      {sub.label}
                                    </span>
                                    <span className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase text-zinc-500 dark:text-zinc-400 shrink-0">
                                      <span>{sub.lang}</span>
                                      <ArrowDownToLine className="w-3.5 h-3.5" />
                                    </span>
                                  </a>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      {autoSubtitles.length > 0 && (
                        <div className="space-y-1.5">
                          <button
                            type="button"
                            onClick={() => setShowAutoSubs((v) => !v)}
                            className="w-full min-h-[34px] px-1 flex items-center justify-between text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 hover:text-black dark:hover:text-white transition cursor-pointer"
                          >
                            <span>
                              {t.autoSubtitlesLabel} ({filteredAuto.length})
                            </span>
                            <ChevronDown
                              className={`w-3.5 h-3.5 transition-transform ${
                                showAutoSubs || qFilter.length > 0 ? 'rotate-180' : ''
                              }`}
                            />
                          </button>

                          {(showAutoSubs || qFilter.length > 0) &&
                            (filteredAuto.length === 0 ? (
                              <p className="text-xs text-zinc-400 px-1">{t.noSubtitlesFound}</p>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto overscroll-contain pe-1">
                                {filteredAuto.map((sub) => {
                                  const subDownloadUrl = `${apiBase}/api/media/subtitle?url=${encodeURIComponent(
                                    target.url
                                  )}&lang=${encodeURIComponent(sub.lang)}&auto=1&download=1`;
                                  return (
                                    <a
                                      key={`yt-sub-a-${sub.lang}`}
                                      href={subDownloadUrl}
                                      download={`subtitle_${sub.lang}.vtt`}
                                      className="min-h-[40px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-zinc-900/70 text-black dark:text-white flex items-center justify-between gap-2 hover:border-red-500/40 transition"
                                    >
                                      <span className="text-xs font-medium truncate">
                                        {sub.label}
                                      </span>
                                      <span className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase text-zinc-500 dark:text-zinc-400 shrink-0">
                                        <span>{sub.lang}</span>
                                        <ArrowDownToLine className="w-3.5 h-3.5" />
                                      </span>
                                    </a>
                                  );
                                })}
                              </div>
                            ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <AnimatePresence>
                {(errorMsg || inspectError) && (
                  <motion.div
                    key="yt-dl-error"
                    initial={{ opacity: 0, y: -6, scale: 0.985 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -6, scale: 0.985 }}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    className="rounded-xl border border-red-500/30 bg-red-500/10 backdrop-blur-md px-3.5 py-2.5 text-xs text-red-600 dark:text-red-300 leading-relaxed"
                  >
                    {errorMsg || inspectError}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Sticky Bottom Download Action Footer */}
            <div className="shrink-0 px-5 py-4 border-t border-black/10 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02] space-y-2.5">
              {jobStage === 'ready' && readyJob ? (
                <>
                  <button
                    type="button"
                    onClick={() => void triggerFileSave(readyJob.jobId, readyJob.fileId)}
                    className={`w-full min-h-[52px] px-5 rounded-2xl font-bold text-sm text-white flex items-center justify-center gap-2.5 transition active:scale-[0.98] cursor-pointer ${
                      isMusicAccent
                        ? 'bg-gradient-to-tr from-rose-600 to-red-500 shadow-[0_8px_28px_rgba(225,29,72,0.4)] hover:brightness-110'
                        : 'bg-red-600 shadow-[0_8px_28px_rgba(220,38,38,0.4)] hover:bg-red-500'
                    }`}
                  >
                    {savedConfirmed ? (
                      <LottieIcon animationData={LOTTIE_SUCCESS_CHECK} loop={false} className="w-5 h-5 shrink-0" />
                    ) : (
                      <ArrowDownToLine className="w-5 h-5" />
                    )}
                    <span>
                      {savedConfirmed ? t.savedToDevice : t.saveFromSite}
                      {readyJob.sizeBytes > 0 ? ` (${formatBytes(readyJob.sizeBytes)})` : ''}
                    </span>
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void copyDownloadLink()}
                      className="flex-1 min-h-[42px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-white dark:bg-zinc-900 text-black dark:text-white text-xs font-semibold inline-flex items-center justify-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 transition cursor-pointer"
                    >
                      {linkCopied ? (
                        <Check className="w-4 h-4 text-emerald-500 shrink-0" />
                      ) : (
                        <Link2 className="w-4 h-4 shrink-0" />
                      )}
                      <span>{linkCopied ? t.linkCopied : t.copyDownloadLink}</span>
                    </button>

                    {isAdmin && Boolean(readyJob.fileId) && (
                      <span className="min-h-[42px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.03] dark:bg-white/[0.05] text-[11px] font-medium text-zinc-600 dark:text-zinc-300 inline-flex items-center gap-1.5">
                        <Send className="w-3.5 h-3.5 shrink-0" />
                        <span>Telegram</span>
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex flex-col sm:flex-row items-stretch gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void startDownload()}
                    className={`flex-1 min-w-0 min-h-[52px] px-4 py-2.5 rounded-2xl font-bold text-xs sm:text-sm text-white flex items-center justify-center gap-2 transition active:scale-[0.98] disabled:opacity-80 cursor-pointer ${
                      isMusicAccent
                        ? 'bg-gradient-to-tr from-rose-600 to-red-500 shadow-[0_8px_28px_rgba(225,29,72,0.4)] hover:brightness-110'
                        : 'bg-red-600 shadow-[0_8px_28px_rgba(220,38,38,0.4)] hover:bg-red-500'
                    }`}
                  >
                    {isBusy ? (
                      <>
                        <AnimeProgressRing progress={jobProgress} size={26} strokeWidth={2.5} className="text-white shrink-0">
                          <LottieIcon animationData={LOTTIE_DOWNLOAD_PULSE} className="w-3.5 h-3.5" />
                        </AnimeProgressRing>
                        <span className="font-mono tabular-nums">
                          {jobStage === 'processing' ? t.processingMedia : t.downloadingToApp}{' '}
                          <AnimeProgressNumber value={jobProgress} />
                          {jobBytes > 0 ? ` · ${formatBytes(jobBytes)}` : ''}
                        </span>
                      </>
                    ) : (
                      <>
                        <CloudDownload className="w-5 h-5 shrink-0" />
                        <span>{t.prepareDownload}</span>
                      </>
                    )}
                  </button>

                  {isBusy && (
                    <button
                      type="button"
                      disabled={cancellingJob}
                      onClick={() => void cancelActiveDownload()}
                      aria-label={t.cancelDownload}
                      className="min-h-[44px] sm:min-h-[52px] px-4 rounded-2xl border border-red-500/35 bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 font-semibold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 shrink-0 transition active:scale-[0.98] disabled:opacity-60 cursor-pointer"
                    >
                      <X className="w-4 h-4 shrink-0" />
                      <span>{t.cancelDownload}</span>
                    </button>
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
                      isMusicAccent
                        ? 'bg-gradient-to-r from-rose-600 to-red-500'
                        : 'bg-red-600'
                    }`}
                  />
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
