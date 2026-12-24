import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import {
  ArrowDownToLine,
  CheckCircle2,
  ChevronDown,
  ListMusic,
  Loader2,
  Music,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCw,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  Tv,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { TranslationDict } from '../i18n';
import { useMusicPlayer, type MusicTrack } from '../contexts/MusicPlayerContext';
import { YouTubeMusicIcon } from './YouTubeView';
import { AnimeAudioSpectrum } from './AnimeVisuals';
import { LottieIcon } from './LottieIcon';
import { LOTTIE_ANALYZING_ORBIT } from '../utils/lottieAnimations';
import { CustomVideoPlayer } from './CustomVideoPlayer';

interface MusicPlayerShellProps {
  t: TranslationDict;
  hidden?: boolean;
  onOpenInDownloader: (url: string) => void;
  onOpenArtistChannel?: (track: MusicTrack) => void;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5] as const;

function formatTrackTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export const MusicPlayerShell: React.FC<MusicPlayerShellProps> = ({
  t,
  hidden = false,
  onOpenInDownloader,
  onOpenArtistChannel,
}) => {
  const {
    currentTrack,
    queue,
    currentIndex,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    bufferedEnd,
    volume,
    isMuted,
    playbackRate,
    repeatMode,
    shuffle,
    isExpanded,
    error,
    apiBase,
    canSwitchToVideo,
    togglePlayPause,
    pauseAudio,
    resumeAudioFromPosition,
    playNext,
    playPrev,
    seekTo,
    setVolume,
    toggleMute,
    setPlaybackRate,
    cycleRepeatMode,
    toggleShuffle,
    playFromQueue,
    removeFromQueue,
    openExpanded,
    minimizeExpanded,
    closePlayer,
    retryPlayback,
  } = useMusicPlayer();

  const [mobileShowQueue, setMobileShowQueue] = useState(false);
  const [failedArtworkIds, setFailedArtworkIds] = useState<Record<string, boolean>>({});
  const [scrubFraction, setScrubFraction] = useState<number | null>(null);
  const scrubberRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);

  const [isVideoMode, setIsVideoMode] = useState(false);
  const [videoStartSeconds, setVideoStartSeconds] = useState(0);
  const [videoQuality, setVideoQuality] = useState('720p');
  const [videoRetryNonce, setVideoRetryNonce] = useState(0);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [useVideoEmbed, setUseVideoEmbed] = useState(false);
  const videoPosRef = useRef(0);

  // Reset mobile queue toggle & video overlay when sheet closes
  useEffect(() => {
    if (!isExpanded) {
      setMobileShowQueue(false);
      setIsVideoMode(false);
      setVideoError(null);
      setUseVideoEmbed(false);
    }
  }, [isExpanded]);

  useEffect(() => {
    const miniActive = Boolean(currentTrack) && !isExpanded && !hidden;
    if (miniActive) {
      document.documentElement.setAttribute('data-mini-player', 'true');
    } else {
      document.documentElement.removeAttribute('data-mini-player');
    }
    return () => {
      document.documentElement.removeAttribute('data-mini-player');
    };
  }, [currentTrack, isExpanded, hidden]);

  // Reset inline video start position when switching to a different track while in video mode
  const currentTrackId = currentTrack?.id ?? null;
  useEffect(() => {
    setVideoStartSeconds(0);
    videoPosRef.current = 0;
    setVideoRetryNonce(0);
    setVideoError(null);
    setUseVideoEmbed(false);
  }, [currentTrackId]);

  const handleEnterVideoMode = useCallback(() => {
    if (!currentTrack || currentTrack.source === 'history') return;
    const startSec = Math.max(0, Math.floor(currentTime));
    pauseAudio();
    videoPosRef.current = startSec;
    setVideoStartSeconds(startSec);
    setVideoRetryNonce(0);
    setVideoError(null);
    setUseVideoEmbed(false);
    setIsVideoMode(true);
  }, [currentTime, currentTrack, pauseAudio]);

  const handleExitVideoMode = useCallback(() => {
    const resumeSec = Math.max(0, Math.floor(videoPosRef.current));
    setIsVideoMode(false);
    setVideoError(null);
    setUseVideoEmbed(false);
    resumeAudioFromPosition(resumeSec);
  }, [resumeAudioFromPosition]);

  const handleTrackStep = useCallback(
    (action: () => void) => {
      if (isVideoMode) {
        action();
        // Ensure background audio stays paused while browsing tracks in video mode
        setTimeout(() => pauseAudio(), 0);
      } else {
        action();
      }
    },
    [isVideoMode, pauseAudio]
  );

  // Escape minimizes expanded studio sheet
  useEffect(() => {
    if (!isExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        minimizeExpanded();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isExpanded, minimizeExpanded]);

  const computeFractionFromClientX = useCallback((clientX: number): number => {
    const el = scrubberRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }, []);

  const handleScrubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    e.preventDefault();
    scrubbingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Fallback for synthetic environments
    }
    setScrubFraction(computeFractionFromClientX(e.clientX));
  };

  const handleScrubPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    setScrubFraction(computeFractionFromClientX(e.clientX));
  };

  const handleScrubPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    const frac = computeFractionFromClientX(e.clientX);
    setScrubFraction(null);
    if (duration > 0) {
      seekTo(frac * duration);
    }
  };

  const handleCycleSpeed = () => {
    const idx = SPEED_OPTIONS.indexOf(playbackRate as (typeof SPEED_OPTIONS)[number]);
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    setPlaybackRate(next);
  };

  if (!currentTrack || hidden) return null;

  const progressFraction =
    scrubFraction !== null
      ? scrubFraction
      : duration > 0
        ? Math.max(0, Math.min(1, currentTime / duration))
        : 0;
  const bufferedFraction =
    duration > 0 ? Math.max(0, Math.min(1, bufferedEnd / duration)) : 0;
  const displayedTime = scrubFraction !== null ? scrubFraction * duration : currentTime;

  const artworkFailed = Boolean(
    !currentTrack.artwork || failedArtworkIds[`${currentTrack.id}:${currentTrack.artwork}`]
  );

  const repeatTitle =
    repeatMode === 'one'
      ? t.musicRepeatOneLabel
      : repeatMode === 'all'
        ? t.musicRepeatAllLabel
        : t.musicRepeatOffLabel;

  const canOpenArtist = Boolean(
    onOpenArtistChannel &&
      currentTrack.source !== 'history' &&
      (currentTrack.channelId || currentTrack.youtubeId)
  );

  const renderFallbackArt = (size: 'sm' | 'lg') => (
    <div className="w-full h-full bg-gradient-to-br from-rose-600/85 via-zinc-900 to-black flex items-center justify-center text-white">
      {currentTrack.source === 'youtube_music' || currentTrack.youtubeId ? (
        <YouTubeMusicIcon className={size === 'lg' ? 'w-16 h-16 text-white/90' : 'w-5 h-5 text-white/90'} />
      ) : (
        <Music className={size === 'lg' ? 'w-14 h-14 text-white/85' : 'w-4 h-4 text-white/85'} />
      )}
    </div>
  );

  const renderQueuePanel = (compactPadding = false) => (
    <div
      className={`flex flex-col min-h-0 ${
        compactPadding ? '' : 'rounded-3xl bg-black/[0.04] dark:bg-white/[0.05] border border-black/10 dark:border-white/12 p-4'
      }`}
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-black/10 dark:border-white/10 shrink-0">
        <div className="flex items-center gap-2 text-sm font-bold text-black dark:text-white min-w-0">
          <ListMusic className="w-4 h-4 text-rose-500 shrink-0" />
          <span className="truncate">{t.musicQueueBtn}</span>
          {currentTrack.source === 'history' && (
            <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 truncate">
              · {t.recentSaves}
            </span>
          )}
        </div>
        <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400 tabular-nums shrink-0">
          {queue.length} {t.musicQueueTracksCount}
        </span>
      </div>

      {queue.length === 0 ? (
        <div className="py-10 text-center text-xs text-zinc-500 dark:text-zinc-400">
          {t.musicQueueEmpty}
        </div>
      ) : (
        <div className="mt-2.5 space-y-1.5 overflow-y-auto overscroll-contain max-h-[54vh] lg:max-h-[430px] pe-1">
          {queue.map((item, idx) => {
            const isCurrent = idx === currentIndex;
            const thumbFailed = Boolean(
              !item.artwork || failedArtworkIds[`${item.id}:${item.artwork}`]
            );
            return (
              <div
                key={`${item.id}-${idx}`}
                className={`group flex items-center gap-2.5 p-2 rounded-2xl transition ${
                  isCurrent
                    ? 'bg-rose-600/12 dark:bg-rose-500/18 border border-rose-500/30'
                    : 'border border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleTrackStep(() => playFromQueue(idx))}
                  className="flex-1 min-w-0 flex items-center gap-2.5 text-start cursor-pointer min-h-[44px]"
                >
                  <div className="relative w-11 h-11 rounded-xl overflow-hidden bg-zinc-200 dark:bg-zinc-900 shrink-0 border border-black/10 dark:border-white/10">
                    {!thumbFailed && item.artwork ? (
                      <img
                        src={item.artwork}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setFailedArtworkIds((prev) => ({
                            ...prev,
                            [`${item.id}:${item.artwork}`]: true,
                          }))
                        }
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full bg-gradient-to-br from-rose-600/80 to-zinc-900 flex items-center justify-center text-white">
                        <Music className="w-4 h-4" />
                      </div>
                    )}
                    {isCurrent && (
                      <span className="absolute inset-0 bg-black/50 flex items-center justify-center text-white">
                        {isBuffering ? (
                          <LottieIcon animationData={LOTTIE_ANALYZING_ORBIT} className="w-5 h-5" />
                        ) : isPlaying ? (
                          <AnimeAudioSpectrum
                            isPlaying={isPlaying}
                            bars={4}
                            className="h-4 flex items-end justify-center gap-[2px]"
                            barClassName="w-[2.5px] h-full rounded-full bg-white"
                          />
                        ) : (
                          <Play className="w-4 h-4 fill-current ms-0.5" />
                        )}
                      </span>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-xs sm:text-sm font-semibold truncate ${
                        isCurrent ? 'text-rose-600 dark:text-rose-400' : 'text-black dark:text-white'
                      }`}
                    >
                      {item.title}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                      <span className="truncate">{item.artist}</span>
                      {item.durationSeconds && item.durationSeconds > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums shrink-0">
                            {formatTrackTime(item.durationSeconds)}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </button>

                {queue.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeFromQueue(item.id)}
                    aria-label={t.close}
                    className="min-h-[38px] min-w-[38px] rounded-xl flex items-center justify-center text-zinc-400 hover:text-red-500 hover:bg-red-500/10 transition shrink-0 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <LayoutGroup id="music-player-shell">
      {/* Persistent Floating Mini Player Bar */}
      <AnimatePresence>
        {!isExpanded && (
          <motion.aside
            key="floating-mini-player"
            aria-label={t.musicPlayerTitle}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="grove-mini-player fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom,0px))] inset-x-3 mx-auto max-w-md md:bottom-5 md:inset-x-auto md:end-5 md:w-[372px] md:mx-0 z-[38]"
          >
            <div className="relative rounded-2xl overflow-hidden backdrop-blur-2xl backdrop-saturate-150 bg-white/86 dark:bg-zinc-950/88 border border-black/12 dark:border-white/20 ring-1 ring-inset ring-black/[0.04] dark:ring-white/[0.08] shadow-[0_14px_40px_rgba(0,0,0,0.18),inset_0_1px_0_rgba(255,255,255,0.85)] dark:shadow-[0_16px_44px_rgba(0,0,0,0.72),inset_0_1px_0_rgba(255,255,255,0.14)]">
              {/* Micro Top Scrubber Progress Strip */}
              <div
                dir="ltr"
                aria-hidden="true"
                className="h-[2.5px] w-full bg-black/10 dark:bg-white/10 overflow-hidden"
              >
                <div
                  className="h-full w-full origin-left bg-gradient-to-r from-rose-600 to-red-500 transition-transform duration-150 ease-linear will-change-transform"
                  style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressFraction))})` }}
                />
              </div>

              <div className="min-h-[58px] px-2.5 py-1.5 flex items-center gap-2">
                {/* Clickable Artwork + Track Info -> Expand Studio Music Player */}
                <button
                  type="button"
                  onClick={openExpanded}
                  aria-label={t.musicExpandBtn}
                  className="flex-1 min-w-0 min-h-[44px] flex items-center gap-2.5 text-start rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] px-1 transition-colors cursor-pointer"
                >
                  <motion.div
                    layoutId="player-cover"
                    transition={{ type: 'spring', stiffness: 360, damping: 32, mass: 0.85 }}
                    className="relative w-10 h-10 rounded-xl overflow-hidden shrink-0 bg-zinc-200 dark:bg-zinc-900 border border-black/10 dark:border-white/15 shadow-sm"
                  >
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.div
                        key={currentTrack.id}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                        className="w-full h-full"
                      >
                        {!artworkFailed && currentTrack.artwork ? (
                          <img
                            src={currentTrack.artwork}
                            alt={currentTrack.title}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setFailedArtworkIds((prev) => ({
                                ...prev,
                                [`${currentTrack.id}:${currentTrack.artwork}`]: true,
                              }))
                            }
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          renderFallbackArt('sm')
                        )}
                      </motion.div>
                    </AnimatePresence>
                  </motion.div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-xs sm:text-sm font-bold text-black dark:text-white truncate leading-tight">
                        {currentTrack.title}
                      </span>
                      {isPlaying && !isBuffering && !error && (
                        <AnimeAudioSpectrum
                          isPlaying={isPlaying}
                          bars={4}
                          className="h-3 flex items-end gap-[2px] shrink-0"
                          barClassName="w-[2px] h-full rounded-full bg-rose-500"
                        />
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400 truncate mt-0.5 tabular-nums">
                      <span className="truncate">
                        {error ? t.musicStreamError : currentTrack.artist}
                      </span>
                      {duration > 0 && !error && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono shrink-0">{formatTrackTime(currentTime)}</span>
                        </>
                      )}
                    </div>
                  </div>
                </button>

                {/* Compact Floating Controls */}
                <div className="flex items-center gap-0.5 shrink-0">
                  <motion.button
                    whileTap={{ scale: 0.94 }}
                    transition={{ duration: 0.15 }}
                    type="button"
                    onClick={playPrev}
                    aria-label={t.musicPrevBtn}
                    title={t.musicPrevBtn}
                    className="hidden sm:flex min-h-[40px] min-w-[38px] items-center justify-center rounded-xl text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    <SkipBack className="w-4 h-4 fill-current" />
                  </motion.button>

                  <motion.button
                    whileTap={{ scale: 0.94 }}
                    transition={{ duration: 0.15 }}
                    type="button"
                    onClick={error ? retryPlayback : togglePlayPause}
                    aria-label={isPlaying ? t.musicPauseBtn : t.musicPlayBtn}
                    title={isPlaying ? t.musicPauseBtn : t.musicPlayBtn}
                    className="min-h-[42px] min-w-[42px] rounded-full bg-gradient-to-tr from-rose-600 to-red-500 text-white flex items-center justify-center shadow-md shadow-rose-600/30 hover:brightness-110 transition-all cursor-pointer"
                  >
                    {error ? (
                      <RotateCw className="w-4 h-4" />
                    ) : isBuffering ? (
                      <LottieIcon animationData={LOTTIE_ANALYZING_ORBIT} className="w-5 h-5" />
                    ) : isPlaying ? (
                      <Pause className="w-4 h-4 fill-current" />
                    ) : (
                      <Play className="w-4 h-4 fill-current ms-0.5" />
                    )}
                  </motion.button>

                  <motion.button
                    whileTap={{ scale: 0.94 }}
                    transition={{ duration: 0.15 }}
                    type="button"
                    onClick={() => playNext(false)}
                    aria-label={t.musicNextBtn}
                    title={t.musicNextBtn}
                    className="min-h-[40px] min-w-[38px] flex items-center justify-center rounded-xl text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    <SkipForward className="w-4 h-4 fill-current" />
                  </motion.button>

                  <motion.button
                    whileTap={{ scale: 0.94 }}
                    transition={{ duration: 0.15 }}
                    type="button"
                    onClick={closePlayer}
                    aria-label={t.musicCloseBtn}
                    title={t.musicCloseBtn}
                    className="min-h-[40px] min-w-[36px] flex items-center justify-center rounded-xl text-zinc-500 dark:text-zinc-400 hover:text-black dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </motion.button>
                </div>
              </div>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      {/* Expanded Studio Music Player Overlay */}
      <AnimatePresence>
        {isExpanded && (
          <motion.div
            key="expanded-music-player"
            role="dialog"
            aria-modal="true"
            aria-label={t.musicPlayerTitle}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="fixed inset-0 z-[60] flex flex-col bg-white/95 dark:bg-zinc-950/95 backdrop-blur-3xl overflow-hidden"
          >
            {/* Soft Ambient Blurred Artwork Backdrop */}
            {!artworkFailed && currentTrack.artwork && (
              <div aria-hidden="true" className="absolute inset-0 pointer-events-none overflow-hidden">
                <img
                  src={currentTrack.artwork}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover scale-125 blur-3xl opacity-25 dark:opacity-35"
                />
                <div className="absolute inset-0 bg-gradient-to-b from-white/75 via-white/85 to-white/95 dark:from-zinc-950/60 dark:via-zinc-950/80 dark:to-zinc-950/95" />
              </div>
            )}

            {/* Top Studio Header */}
            <header className="relative z-10 shrink-0 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-3 sm:pt-5 pb-2 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={minimizeExpanded}
                aria-label={t.musicMinimizeBtn}
                title={t.musicMinimizeBtn}
                className="min-h-[44px] min-w-[44px] rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.06] text-black dark:text-white flex items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12] active:scale-95 transition cursor-pointer"
              >
                <ChevronDown className="w-5 h-5" />
              </button>

              <div className="min-w-0 text-center">
                <div className="text-xs sm:text-sm font-bold text-black dark:text-white truncate">
                  {t.musicPlayerTitle}
                </div>
                {queue.length > 1 && (
                  <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {currentIndex + 1} / {queue.length} · {queue.length} {t.musicQueueTracksCount}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setMobileShowQueue((v) => !v)}
                  aria-label={t.musicQueueBtn}
                  title={t.musicQueueBtn}
                  className={`lg:hidden min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center active:scale-95 transition cursor-pointer ${
                    mobileShowQueue
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.06] text-black dark:text-white hover:bg-black/[0.08] dark:hover:bg-white/[0.12]'
                  }`}
                >
                  <ListMusic className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={closePlayer}
                  aria-label={t.musicCloseBtn}
                  title={t.musicCloseBtn}
                  className="min-h-[44px] min-w-[44px] rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.06] text-zinc-600 dark:text-zinc-300 hover:text-black dark:hover:text-white hover:bg-black/[0.08] dark:hover:bg-white/[0.12] flex items-center justify-center active:scale-95 transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </header>

            {/* Studio Body */}
            <div className="relative z-10 flex-1 min-h-0 max-w-5xl w-full mx-auto px-5 sm:px-8 pb-6 pt-2 overflow-y-auto overscroll-contain flex flex-col justify-center">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center w-full my-auto">
                {/* Main Now-Playing Face (Hidden on Mobile only when Queue tab toggled open) */}
                <div
                  className={`lg:col-span-7 space-y-5 ${
                    mobileShowQueue ? 'hidden lg:block' : 'block'
                  }`}
                >
                  {/* Visual Stage: Inline Video Version OR Square Album Artwork + Live Spectrum */}
                  {isVideoMode && canSwitchToVideo ? (
                    (() => {
                      const ytId = currentTrack.youtubeId || null;
                      const videoMediaUrl = ytId
                        ? `https://www.youtube.com/watch?v=${ytId}`
                        : currentTrack.url;
                      const videoStreamSrc = `${apiBase}/api/media/stream?url=${encodeURIComponent(
                        videoMediaUrl
                      )}&quality=${encodeURIComponent(videoQuality)}${
                        videoRetryNonce > 0 ? `&_r=${videoRetryNonce}` : ''
                      }`;
                      return (
                        <motion.div
                          key="inline-music-video-stage"
                          initial={{ opacity: 0, scale: 0.96 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                          className="w-full max-w-md sm:max-w-lg mx-auto space-y-2.5"
                        >
                          <div className="relative w-full aspect-video rounded-3xl overflow-hidden bg-black/90 backdrop-blur-2xl border border-black/15 dark:border-white/20 ring-1 ring-inset ring-white/15 shadow-[0_22px_58px_rgba(0,0,0,0.42)] dark:shadow-[0_26px_68px_rgba(0,0,0,0.82)]">
                            {useVideoEmbed && ytId ? (
                              <iframe
                                key={`music-yt-embed-${ytId}`}
                                src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(
                                  ytId
                                )}?autoplay=1&rel=0${
                                  videoStartSeconds > 0 ? `&start=${videoStartSeconds}` : ''
                                }`}
                                title={currentTrack.title}
                                allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                                allowFullScreen
                                className="w-full h-full border-0 block bg-black"
                              />
                            ) : (
                              <CustomVideoPlayer
                                key={`music-video-${currentTrack.id}-${videoRetryNonce}`}
                                src={videoStreamSrc}
                                poster={currentTrack.artwork || undefined}
                                title={currentTrack.title}
                                durationSeconds={
                                  currentTrack.durationSeconds ?? (duration > 0 ? duration : null)
                                }
                                initialStartSeconds={videoStartSeconds}
                                qualityOptions={['360p', '480p', '720p', '1080p']}
                                selectedQuality={videoQuality}
                                onQualityChange={(nextQ) => {
                                  setVideoStartSeconds(Math.max(0, Math.floor(videoPosRef.current)));
                                  setVideoQuality(nextQ);
                                  setVideoError(null);
                                }}
                                qualityLabel={t.youtubeQualityLabel}
                                qualitySubLabels={t.qualityLabels}
                                apiBase={apiBase}
                                mediaUrl={videoMediaUrl}
                                onLoadedData={() => setVideoError(null)}
                                onCanPlay={() => setVideoError(null)}
                                onError={() => setVideoError(t.streamFailed)}
                                onTimePositionChange={(sec) => {
                                  videoPosRef.current = sec;
                                }}
                              />
                            )}
                          </div>

                          {videoError && !useVideoEmbed && (
                            <div className="rounded-2xl backdrop-blur-xl bg-amber-500/12 border border-amber-500/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-200">
                              <span className="truncate">{videoError}</span>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setVideoError(null);
                                    setVideoStartSeconds(Math.max(0, Math.floor(videoPosRef.current)));
                                    setVideoRetryNonce((n) => n + 1);
                                  }}
                                  className="min-h-[32px] px-2.5 rounded-xl bg-black/10 dark:bg-white/15 font-semibold hover:opacity-85 transition cursor-pointer"
                                >
                                  {t.retryPlayback}
                                </button>
                                {ytId && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setVideoError(null);
                                      setVideoStartSeconds(Math.max(0, Math.floor(videoPosRef.current)));
                                      setUseVideoEmbed(true);
                                    }}
                                    className="min-h-[32px] px-2.5 rounded-xl bg-rose-600 text-white font-semibold hover:bg-rose-700 transition cursor-pointer"
                                  >
                                    {t.youtubeUseEmbedBtn}
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </motion.div>
                      );
                    })()
                  ) : (
                    <div className="flex flex-col items-center gap-3.5">
                      <motion.div
                        layoutId="player-cover"
                        transition={{ type: 'spring', stiffness: 360, damping: 32, mass: 0.85 }}
                        className="w-full max-w-[260px] sm:max-w-[320px] aspect-square rounded-3xl overflow-hidden border border-black/10 dark:border-white/15 ring-1 ring-inset ring-white/15 shadow-[0_22px_58px_rgba(0,0,0,0.28)] dark:shadow-[0_26px_68px_rgba(0,0,0,0.75)]"
                      >
                        <motion.div
                          animate={{ scale: isPlaying && !isBuffering ? 1 : 0.96 }}
                          transition={{ type: 'spring', stiffness: 300, damping: 24 }}
                          className="w-full h-full"
                        >
                          {!artworkFailed && currentTrack.artwork ? (
                            <img
                              src={currentTrack.artwork}
                              alt={currentTrack.title}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setFailedArtworkIds((prev) => ({
                                  ...prev,
                                  [`${currentTrack.id}:${currentTrack.artwork}`]: true,
                                }))
                              }
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            renderFallbackArt('lg')
                          )}
                        </motion.div>
                      </motion.div>

                      <AnimeAudioSpectrum
                        isPlaying={isPlaying}
                        isBuffering={isBuffering}
                        bars={16}
                        className="h-5 flex items-end justify-center gap-[3px]"
                        barClassName="w-[3px] h-full rounded-full bg-rose-500 dark:bg-rose-400"
                      />
                    </div>
                  )}

                  {/* Track Title & Artist */}
                  <div className="max-w-md mx-auto text-center space-y-1.5">
                    <h2 className="text-lg sm:text-2xl font-bold text-black dark:text-white line-clamp-2 leading-snug text-balance">
                      {currentTrack.title}
                    </h2>

                    <div className="flex items-center justify-center gap-1.5 text-sm text-zinc-600 dark:text-zinc-300 min-w-0">
                      {canOpenArtist ? (
                        <button
                          type="button"
                          onClick={() => onOpenArtistChannel?.(currentTrack)}
                          className="inline-flex items-center gap-1 font-semibold hover:text-rose-600 dark:hover:text-rose-400 hover:underline truncate max-w-full cursor-pointer"
                        >
                          <span className="truncate">{currentTrack.artist}</span>
                          {currentTrack.channelVerified && (
                            <CheckCircle2 className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                          )}
                        </button>
                      ) : (
                        <span className="font-semibold truncate">{currentTrack.artist}</span>
                      )}
                      {currentTrack.album && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate opacity-80">{currentTrack.album}</span>
                        </>
                      )}
                    </div>

                    {error && (
                      <div className="pt-1 flex items-center justify-center gap-2 text-xs text-amber-700 dark:text-amber-300">
                        <span>{t.musicStreamError}</span>
                        <button
                          type="button"
                          onClick={retryPlayback}
                          className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 font-semibold transition cursor-pointer"
                        >
                          {t.retryPlayback}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Interactive Audio Scrubber & Transport Controls (hidden while video player provides its own controls) */}
                  {!isVideoMode && (
                    <>
                      <div className="max-w-md mx-auto space-y-1.5">
                        <div
                          ref={scrubberRef}
                          dir="ltr"
                          role="slider"
                          aria-label={t.musicPlayerTitle}
                          aria-valuemin={0}
                          aria-valuemax={Math.round(duration || 0)}
                          aria-valuenow={Math.round(displayedTime || 0)}
                          tabIndex={0}
                          onPointerDown={handleScrubPointerDown}
                          onPointerMove={handleScrubPointerMove}
                          onPointerUp={handleScrubPointerUp}
                          onPointerCancel={handleScrubPointerUp}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowRight') {
                              e.preventDefault();
                              seekTo(currentTime + 5);
                            } else if (e.key === 'ArrowLeft') {
                              e.preventDefault();
                              seekTo(currentTime - 5);
                            }
                          }}
                          className="relative h-8 flex items-center cursor-pointer touch-none select-none group"
                        >
                          <div className="relative w-full h-1.5 rounded-full bg-black/15 dark:bg-white/15 overflow-hidden">
                            <div
                              className="absolute inset-y-0 left-0 bg-black/15 dark:bg-white/20 rounded-full"
                              style={{ width: `${Math.round(bufferedFraction * 1000) / 10}%` }}
                            />
                            <div
                              className="absolute inset-y-0 left-0 bg-gradient-to-r from-rose-600 to-red-500 rounded-full"
                              style={{ width: `${Math.round(progressFraction * 1000) / 10}%` }}
                            />
                          </div>
                          <span
                            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-rose-600 dark:bg-white ring-2 ring-white dark:ring-rose-500 shadow-md transition-transform group-hover:scale-125 pointer-events-none"
                            style={{ left: `${Math.round(progressFraction * 1000) / 10}%` }}
                          />
                        </div>

                        <div
                          dir="ltr"
                          className="flex items-center justify-between text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400"
                        >
                          <span>{formatTrackTime(displayedTime)}</span>
                          {isBuffering && (
                            <span className="font-sans text-[11px] text-rose-500 dark:text-rose-400">
                              {t.musicLoadingAudio}
                            </span>
                          )}
                          <span>{duration > 0 ? formatTrackTime(duration) : '--:--'}</span>
                        </div>
                      </div>

                      <div className="max-w-md mx-auto flex items-center justify-between gap-2 pt-1">
                        <motion.button
                          whileTap={{ scale: 0.94 }}
                          transition={{ duration: 0.15 }}
                          type="button"
                          onClick={toggleShuffle}
                          aria-label={t.musicShuffleLabel}
                          title={t.musicShuffleLabel}
                          aria-pressed={shuffle}
                          className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                            shuffle
                              ? 'text-rose-600 dark:text-rose-400 bg-rose-600/12 dark:bg-rose-500/15'
                              : 'text-zinc-500 dark:text-zinc-400 hover:text-black dark:hover:text-white'
                          }`}
                        >
                          <Shuffle className="w-4 h-4" />
                        </motion.button>

                        <motion.button
                          whileTap={{ scale: 0.94 }}
                          transition={{ duration: 0.15 }}
                          type="button"
                          onClick={playPrev}
                          aria-label={t.musicPrevBtn}
                          title={t.musicPrevBtn}
                          className="min-h-[48px] min-w-[48px] rounded-2xl flex items-center justify-center text-black dark:text-white hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                        >
                          <SkipBack className="w-6 h-6 fill-current" />
                        </motion.button>

                        <motion.button
                          whileTap={{ scale: 0.94 }}
                          transition={{ duration: 0.15 }}
                          type="button"
                          onClick={error ? retryPlayback : togglePlayPause}
                          aria-label={isPlaying ? t.musicPauseBtn : t.musicPlayBtn}
                          title={isPlaying ? t.musicPauseBtn : t.musicPlayBtn}
                          className="w-16 h-16 rounded-full bg-gradient-to-tr from-rose-600 to-red-500 text-white flex items-center justify-center shadow-[0_12px_30px_rgba(225,29,72,0.44)] hover:brightness-110 transition-all cursor-pointer shrink-0"
                        >
                          {error ? (
                            <RotateCw className="w-6 h-6" />
                          ) : isBuffering ? (
                            <LottieIcon animationData={LOTTIE_ANALYZING_ORBIT} className="w-7 h-7" />
                          ) : isPlaying ? (
                            <Pause className="w-7 h-7 fill-current" />
                          ) : (
                            <Play className="w-7 h-7 fill-current ms-0.5" />
                          )}
                        </motion.button>

                        <motion.button
                          whileTap={{ scale: 0.94 }}
                          transition={{ duration: 0.15 }}
                          type="button"
                          onClick={() => playNext(false)}
                          aria-label={t.musicNextBtn}
                          title={t.musicNextBtn}
                          className="min-h-[48px] min-w-[48px] rounded-2xl flex items-center justify-center text-black dark:text-white hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                        >
                          <SkipForward className="w-6 h-6 fill-current" />
                        </motion.button>

                        <motion.button
                          whileTap={{ scale: 0.94 }}
                          transition={{ duration: 0.15 }}
                          type="button"
                          onClick={cycleRepeatMode}
                          aria-label={repeatTitle}
                          title={repeatTitle}
                          aria-pressed={repeatMode !== 'off'}
                          className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                            repeatMode !== 'off'
                              ? 'text-rose-600 dark:text-rose-400 bg-rose-600/12 dark:bg-rose-500/15'
                              : 'text-zinc-500 dark:text-zinc-400 hover:text-black dark:hover:text-white'
                          }`}
                        >
                          {repeatMode === 'one' ? (
                            <Repeat1 className="w-4 h-4" />
                          ) : (
                            <Repeat className="w-4 h-4" />
                          )}
                        </motion.button>
                      </div>
                    </>
                  )}

                  {/* Minimal Glassmorphic Utility Strip */}
                  <div className="max-w-md mx-auto pt-1 flex flex-wrap items-center justify-center gap-2">
                    {isVideoMode ? (
                      <>
                        <button
                          type="button"
                          onClick={() => handleTrackStep(playPrev)}
                          aria-label={t.musicPrevBtn}
                          title={t.musicPrevBtn}
                          className="min-h-[40px] min-w-[40px] rounded-xl backdrop-blur-xl border border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.06] ring-1 ring-inset ring-white/10 text-black dark:text-white flex items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12] active:scale-95 transition cursor-pointer"
                        >
                          <SkipBack className="w-4 h-4 fill-current" />
                        </button>

                        <button
                          type="button"
                          onClick={handleExitVideoMode}
                          className="min-h-[40px] px-3.5 rounded-xl backdrop-blur-xl border border-rose-500/35 bg-rose-500/15 text-rose-700 dark:text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-rose-500/25 active:scale-95 transition cursor-pointer"
                        >
                          <Music className="w-3.5 h-3.5" />
                          <span>{t.musicSwitchToAudio}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleTrackStep(() => playNext(false))}
                          aria-label={t.musicNextBtn}
                          title={t.musicNextBtn}
                          className="min-h-[40px] min-w-[40px] rounded-xl backdrop-blur-xl border border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.06] ring-1 ring-inset ring-white/10 text-black dark:text-white flex items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12] active:scale-95 transition cursor-pointer"
                        >
                          <SkipForward className="w-4 h-4 fill-current" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={handleCycleSpeed}
                          title={t.musicSpeedLabel}
                          className="min-h-[40px] px-3 rounded-xl backdrop-blur-xl border border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.06] ring-1 ring-inset ring-white/10 text-xs font-bold font-mono tabular-nums text-black dark:text-white hover:bg-black/[0.08] dark:hover:bg-white/[0.12] active:scale-95 transition cursor-pointer"
                        >
                          {playbackRate}x
                        </button>

                        <div className="flex items-center gap-1.5 min-h-[40px] px-2.5 rounded-xl backdrop-blur-xl border border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.06] ring-1 ring-inset ring-white/10">
                          <button
                            type="button"
                            onClick={toggleMute}
                            aria-label={isMuted ? 'Unmute' : 'Mute'}
                            className="text-zinc-700 dark:text-zinc-200 hover:text-black dark:hover:text-white transition cursor-pointer p-1"
                          >
                            {isMuted || volume === 0 ? (
                              <VolumeX className="w-4 h-4" />
                            ) : (
                              <Volume2 className="w-4 h-4" />
                            )}
                          </button>
                          <input
                            dir="ltr"
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={isMuted ? 0 : volume}
                            onChange={(e) => setVolume(Number(e.target.value))}
                            aria-label="Volume"
                            className="hidden sm:block w-20 accent-rose-600 cursor-pointer"
                          />
                        </div>

                        {currentTrack.source !== 'history' && canSwitchToVideo && (
                          <button
                            type="button"
                            onClick={handleEnterVideoMode}
                            className="min-h-[40px] px-3 rounded-xl backdrop-blur-xl border border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.06] ring-1 ring-inset ring-white/10 text-xs font-semibold text-black dark:text-white inline-flex items-center gap-1.5 hover:bg-black/[0.08] dark:hover:bg-white/[0.12] active:scale-95 transition cursor-pointer"
                          >
                            <Tv className="w-3.5 h-3.5" />
                            <span>{t.musicSwitchToVideo}</span>
                          </button>
                        )}
                      </>
                    )}

                    {currentTrack.source !== 'history' && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsVideoMode(false);
                          minimizeExpanded();
                          const targetUrl =
                            currentTrack.source === 'youtube_music' &&
                            currentTrack.youtubeId &&
                            !/music\.youtube\.com/i.test(currentTrack.url)
                              ? `https://music.youtube.com/watch?v=${currentTrack.youtubeId}`
                              : currentTrack.url;
                          onOpenInDownloader(targetUrl);
                        }}
                        className="min-h-[40px] px-3.5 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 active:scale-95 transition cursor-pointer shadow-sm"
                      >
                        <ArrowDownToLine className="w-3.5 h-3.5" />
                        <span>{t.youtubeDownloadBtn}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Desktop Side-by-Side Queue OR Mobile Toggled Queue */}
                <div
                  className={`lg:col-span-5 ${
                    mobileShowQueue ? 'block' : 'hidden lg:block'
                  }`}
                >
                  {renderQueuePanel(mobileShowQueue)}
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </LayoutGroup>
  );
};
