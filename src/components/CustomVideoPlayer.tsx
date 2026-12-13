import React, { useRef, useState, useEffect, useCallback } from 'react';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  RotateCcw,
  RotateCw,
  PictureInPicture2,
  Subtitles as SubtitlesIcon,
  SlidersHorizontal,
  Check,
  Loader2,
} from 'lucide-react';
import {
  detectTelegramMiniApp,
  isEmbeddedWebViewOrStandalone,
} from '../utils/googleOAuth';

const isIOS = typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent);
const isMobile = typeof navigator !== 'undefined' && /Mobi|Android/i.test(navigator.userAgent);

interface CustomVideoPlayerProps {
  src: string;
  poster?: string;
  title: string;
  durationSeconds?: number | null;
  initialStartSeconds?: number;
  isVertical?: boolean;
  crossOrigin?: '' | 'anonymous' | 'use-credentials';
  selectedSubtitle?: { lang: string; isAuto: boolean; label: string } | null;
  qualityOptions?: string[];
  qualitiesLoading?: boolean;
  selectedQuality?: string;
  onQualityChange?: (quality: string) => void;
  qualityLabel?: string;
  qualitySubLabels?: Record<string, { label: string; sub: string }>;
  apiBase: string;
  mediaUrl: string;
  onLoadedData?: () => void;
  onCanPlay?: () => void;
  onError?: () => void;
  onResumeInit?: (video: HTMLVideoElement) => void;
  onTimePositionChange?: (seconds: number) => void;
  onFullscreenChange?: (isFullscreen: boolean) => void;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function buildStreamSrcWithStart(baseSrc: string, startSec: number): string {
  if (!baseSrc.includes('/api/media/stream')) return baseSrc;
  try {
    const isAbsolute = /^https?:\/\//i.test(baseSrc);
    const urlObj = new URL(baseSrc, window.location.origin);
    if (startSec > 0) {
      urlObj.searchParams.set('start', String(Math.floor(startSec)));
    } else {
      urlObj.searchParams.delete('start');
    }
    return isAbsolute ? urlObj.toString() : `${urlObj.pathname}${urlObj.search}`;
  } catch {
    return baseSrc;
  }
}

export const CustomVideoPlayer: React.FC<CustomVideoPlayerProps> = ({
  src,
  poster,
  title,
  durationSeconds,
  initialStartSeconds = 0,
  isVertical = false,
  crossOrigin,
  selectedSubtitle,
  qualityOptions,
  qualitiesLoading = false,
  selectedQuality,
  onQualityChange,
  qualityLabel = 'Quality',
  qualitySubLabels,
  apiBase,
  mediaUrl,
  onLoadedData,
  onCanPlay,
  onError,
  onResumeInit,
  onTimePositionChange,
  onFullscreenChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);

  const normalizedInitialOffset =
    initialStartSeconds > 0 && src.includes('/api/media/stream') ? Math.floor(initialStartSeconds) : 0;

  const [streamStartOffset, setStreamStartOffset] = useState<number>(normalizedInitialOffset);
  const [activeSrc, setActiveSrc] = useState<string>(() =>
    normalizedInitialOffset > 0 ? buildStreamSrcWithStart(src, normalizedInitialOffset) : src
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [videoDuration, setVideoDuration] = useState(durationSeconds || 0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isInAppFullscreen, setIsInAppFullscreen] = useState(false);
  const isFullscreen = isNativeFullscreen || isInAppFullscreen;
  const [showControls, setShowControls] = useState(true);
  const [isBuffering, setIsBuffering] = useState(false);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [showQualityMenu, setShowQualityMenu] = useState(false);

  const controlsTimeoutRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);
  const pendingSeekRef = useRef<{ targetAbsolute: number; prevLocal: number; ts: number } | null>(null);
  const prevActiveSrcRef = useRef<string>(activeSrc);
  const switchingSrcRef = useRef(false);
  const resumePlayAfterReloadRef = useRef(false);
  const userPausedRef = useRef(false);
  const lastPointerTypeRef = useRef<string>('mouse');
  const controlsHiddenOnPointerDownRef = useRef(false);
  const pendingNativeFsRef = useRef(false);
  const onFullscreenChangeRef = useRef(onFullscreenChange);
  onFullscreenChangeRef.current = onFullscreenChange;

  useEffect(() => {
    const nextOffset =
      initialStartSeconds > 0 && src.includes('/api/media/stream') ? Math.floor(initialStartSeconds) : 0;
    const nextActiveSrc = nextOffset > 0 ? buildStreamSrcWithStart(src, nextOffset) : src;
    setStreamStartOffset(nextOffset);
    setActiveSrc(nextActiveSrc);
    setCurrentTime(0);
    setBufferedEnd(0);
    setScrubTime(null);
    setVideoDuration(durationSeconds || 0);
    setIsBuffering(true);
    pendingSeekRef.current = null;
  }, [src, initialStartSeconds]);

  useEffect(() => {
    if (prevActiveSrcRef.current === activeSrc) return;
    prevActiveSrcRef.current = activeSrc;
    const vid = videoRef.current;
    if (!vid) return;
    switchingSrcRef.current = true;
    resumePlayAfterReloadRef.current = !userPausedRef.current;
    vid.src = activeSrc;
    vid.load();
    if (resumePlayAfterReloadRef.current) {
      void vid.play().catch(() => {});
    }
  }, [activeSrc]);

  useEffect(() => {
    if (durationSeconds && durationSeconds > 0) {
      setVideoDuration((prev) => Math.max(prev, durationSeconds));
    }
  }, [durationSeconds]);

  // Always keep inline playback on iOS so native player never hijacks custom fullscreen & quality controls
  useEffect(() => {
    const vid = videoRef.current;
    if (vid && isIOS) {
      (vid as HTMLVideoElement & { webkitPlaysInline?: boolean }).webkitPlaysInline = true;
    }
  }, []);

  const rawVidDuration =
    videoRef.current && Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0;
  const actualCurrentTime = scrubTime !== null ? scrubTime : streamStartOffset + currentTime;
  const actualBufferedEnd = streamStartOffset + bufferedEnd;
  const effectiveDuration = Math.max(
    videoDuration || 0,
    durationSeconds || 0,
    rawVidDuration > 0 ? streamStartOffset + rawVidDuration : 0,
    actualCurrentTime || 0
  );

  const triggerServerSeek = useCallback(
    (targetAbsolute: number) => {
      if (!src.includes('/api/media/stream')) return;
      const seekSec = Math.max(0, Math.floor(targetAbsolute));
      pendingSeekRef.current = null;
      setStreamStartOffset(seekSec);
      setCurrentTime(0);
      setBufferedEnd(0);
      setIsBuffering(true);
      setActiveSrc(buildStreamSrcWithStart(src, seekSec));
      if (onTimePositionChange) onTimePositionChange(seekSec);
    },
    [src, onTimePositionChange]
  );

  const seekToTime = useCallback(
    (rawTarget: number) => {
      const vid = videoRef.current;
      if (!vid) return;
      const maxDur = effectiveDuration > 0 ? effectiveDuration : Math.max(rawTarget, 0);
      const target = Math.max(0, Math.min(maxDur, rawTarget));
      const localTarget = target - streamStartOffset;

      let canNativeSeek = false;
      if (!activeSrc.includes('/api/media/stream')) {
        canNativeSeek = true;
      } else if (localTarget >= 0 && vid.seekable && vid.seekable.length > 0) {
        for (let i = 0; i < vid.seekable.length; i++) {
          const start = vid.seekable.start(i);
          const end = vid.seekable.end(i);
          if (localTarget >= start && localTarget <= end + 0.5) {
            canNativeSeek = true;
            break;
          }
        }
      }

      if (canNativeSeek) {
        pendingSeekRef.current = {
          targetAbsolute: target,
          prevLocal: vid.currentTime,
          ts: Date.now(),
        };
        try {
          vid.currentTime = Math.max(0, localTarget);
          setCurrentTime(Math.max(0, localTarget));
          if (onTimePositionChange) onTimePositionChange(target);
        } catch {
          pendingSeekRef.current = null;
          triggerServerSeek(target);
        }
        return;
      }

      triggerServerSeek(target);
    },
    [effectiveDuration, streamStartOffset, activeSrc, onTimePositionChange, triggerServerSeek]
  );

  const scheduleHideControls = useCallback(
    (delayMs = isFullscreen && isMobile ? 5000 : 3000) => {
      if (controlsTimeoutRef.current) {
        window.clearTimeout(controlsTimeoutRef.current);
        controlsTimeoutRef.current = null;
      }
      if (isPlaying && !isDraggingRef.current && !showQualityMenu && !showSpeedMenu) {
        controlsTimeoutRef.current = window.setTimeout(() => {
          setShowControls(false);
          setShowSpeedMenu(false);
          setShowQualityMenu(false);
        }, delayMs);
      }
    },
    [isPlaying, isFullscreen, showQualityMenu, showSpeedMenu]
  );

  const handleMouseMove = () => {
    if (lastPointerTypeRef.current === 'touch') return;
    setShowControls(true);
    scheduleHideControls();
  };

  const handlePointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    lastPointerTypeRef.current = e.pointerType || 'mouse';
    controlsHiddenOnPointerDownRef.current = !showControls;
    if (e.pointerType === 'touch' && showControls) {
      scheduleHideControls();
    }
  };

  useEffect(() => {
    if (showQualityMenu || showSpeedMenu) {
      setShowControls(true);
      if (controlsTimeoutRef.current) {
        window.clearTimeout(controlsTimeoutRef.current);
        controlsTimeoutRef.current = null;
      }
    } else if (isPlaying && !isDraggingRef.current) {
      scheduleHideControls();
    }
  }, [showQualityMenu, showSpeedMenu, isPlaying, scheduleHideControls]);

  useEffect(() => {
    if (isFullscreen && isMobile && isPlaying && !showQualityMenu && !showSpeedMenu) {
      setShowControls(true);
      scheduleHideControls(5000);
    }
  }, [isFullscreen, isPlaying, showQualityMenu, showSpeedMenu, scheduleHideControls]);

  const togglePlay = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      userPausedRef.current = false;
      void vid.play().catch(() => {});
    } else {
      userPausedRef.current = true;
      vid.pause();
    }
  }, []);

  const handleTimeUpdate = () => {
    const vid = videoRef.current;
    if (!vid) return;

    const pending = pendingSeekRef.current;
    if (pending) {
      const elapsed = Date.now() - pending.ts;
      const targetLocal = pending.targetAbsolute - streamStartOffset;
      if (Math.abs(vid.currentTime - targetLocal) <= 2.5) {
        pendingSeekRef.current = null;
      } else if (
        elapsed > 500 ||
        (vid.readyState >= 2 && vid.currentTime < 1 && targetLocal > 3 && vid.currentTime <= pending.prevLocal + 0.5)
      ) {
        const fallbackTarget = pending.targetAbsolute;
        pendingSeekRef.current = null;
        if (src.includes('/api/media/stream')) {
          triggerServerSeek(fallbackTarget);
          return;
        }
      }
    }

    if (!isDraggingRef.current) {
      setCurrentTime(vid.currentTime);
      if (onTimePositionChange) {
        onTimePositionChange(streamStartOffset + vid.currentTime);
      }
    }

    if (vid.duration && Number.isFinite(vid.duration)) {
      const totalFromVid = streamStartOffset + vid.duration;
      setVideoDuration((prev) => Math.max(prev, durationSeconds || 0, totalFromVid));
    }

    if (vid.buffered.length > 0) {
      setBufferedEnd(vid.buffered.end(vid.buffered.length - 1));
    }
  };

  const computeTimeFromClientX = useCallback(
    (clientX: number): number => {
      const bar = progressRef.current;
      if (!bar) return 0;
      const rect = bar.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const pos = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return pos * (effectiveDuration || 1);
    },
    [effectiveDuration]
  );

  const handleProgressPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();

    isDraggingRef.current = true;
    setShowControls(true);
    const initialTarget = computeTimeFromClientX(e.clientX);
    setScrubTime(initialTarget);

    let latestTarget = initialTarget;
    const onPointerMove = (moveEvent: PointerEvent) => {
      latestTarget = computeTimeFromClientX(moveEvent.clientX);
      setScrubTime(latestTarget);
    };

    const finishDrag = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      isDraggingRef.current = false;
      setScrubTime(null);
      seekToTime(latestTarget);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
  };

  const handleVolumeChange = (newVol: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    setVolume(newVol);
    setIsMuted(newVol === 0);
    vid.volume = newVol;
    vid.muted = newVol === 0;
  };

  const toggleMute = useCallback(() => {
    const vid = videoRef.current;
    if (!vid) return;
    if (isMuted) {
      vid.muted = false;
      setIsMuted(false);
      vid.volume = volume || 1;
    } else {
      vid.muted = true;
      setIsMuted(true);
    }
  }, [isMuted, volume]);

  const changePlaybackRate = (rate: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.playbackRate = rate;
    setPlaybackRate(rate);
    setShowSpeedMenu(false);
  };

  const lockOrientationForVideo = useCallback(() => {
    if (!isMobile || typeof screen === 'undefined' || !screen.orientation || !('lock' in screen.orientation)) {
      return;
    }
    const targetOrientation = isVertical ? 'portrait' : 'landscape';
    void (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> })
      .lock?.(targetOrientation)
      .catch(() => {});
  }, [isVertical]);

  const unlockOrientation = useCallback(() => {
    if (!isMobile || typeof screen === 'undefined' || !screen.orientation || !('unlock' in screen.orientation)) {
      return;
    }
    try {
      screen.orientation.unlock();
    } catch {}
  }, []);

  const exitFullscreen = useCallback(() => {
    pendingNativeFsRef.current = false;
    setIsInAppFullscreen(false);
    setIsNativeFullscreen(false);
    const docWithWebkit = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => void;
    };
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (docWithWebkit.webkitFullscreenElement && typeof docWithWebkit.webkitExitFullscreen === 'function') {
      try {
        docWithWebkit.webkitExitFullscreen();
      } catch {}
    }
    unlockOrientation();
  }, [unlockOrientation]);

  const enterFullscreen = useCallback(async () => {
    const container = containerRef.current;
    if (!container) return;

    // Telegram Mini Apps & embedded WebViews often report document.fullscreenElement
    // without visually resizing <div> elements, so always use our dedicated viewport-fixed player there.
    if (isIOS || detectTelegramMiniApp() || isEmbeddedWebViewOrStandalone()) {
      try {
        window.Telegram?.WebApp?.expand?.();
      } catch {}
      setIsNativeFullscreen(false);
      setIsInAppFullscreen(true);
      return;
    }

    // Always request fullscreen on the container (never the raw <video>) so our custom controls & quality selector stay mounted
    const elWithWebkit = container as HTMLDivElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    const docWithWebkit = document as Document & {
      webkitFullscreenElement?: Element | null;
    };

    const isContainerNativeFullscreen = () => {
      const fsEl = document.fullscreenElement || docWithWebkit.webkitFullscreenElement || null;
      return Boolean(fsEl && (fsEl === container || container.contains(fsEl)));
    };

    const verifyExpandedOrFallback = () => {
      window.setTimeout(() => {
        const el = containerRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const coversViewport =
          rect.width >= window.innerWidth * 0.85 && rect.height >= window.innerHeight * 0.85;
        if (!coversViewport) {
          pendingNativeFsRef.current = false;
          setIsNativeFullscreen(false);
          if (document.fullscreenElement) {
            void document.exitFullscreen().catch(() => {});
          }
          setIsInAppFullscreen(true);
        }
      }, 180);
    };

    pendingNativeFsRef.current = true;
    try {
      if (typeof container.requestFullscreen === 'function') {
        try {
          await container.requestFullscreen({ navigationUI: 'hide' });
        } catch (err) {
          if (err instanceof TypeError) {
            await container.requestFullscreen();
          } else {
            throw err;
          }
        }
        if (isContainerNativeFullscreen()) {
          pendingNativeFsRef.current = false;
          setIsNativeFullscreen(true);
          lockOrientationForVideo();
          verifyExpandedOrFallback();
          return;
        }
      } else if (typeof elWithWebkit.webkitRequestFullscreen === 'function') {
        await elWithWebkit.webkitRequestFullscreen();
        if (isContainerNativeFullscreen()) {
          pendingNativeFsRef.current = false;
          setIsNativeFullscreen(true);
          lockOrientationForVideo();
          verifyExpandedOrFallback();
          return;
        }
      }
    } catch {
      // Fall through to dedicated in-app custom fullscreen mode
    }
    pendingNativeFsRef.current = false;
    setIsInAppFullscreen(true);
  }, [lockOrientationForVideo]);

  const toggleFullscreen = useCallback(() => {
    setShowControls(true);
    if (isFullscreen) {
      exitFullscreen();
    } else {
      void enterFullscreen();
    }
  }, [isFullscreen, exitFullscreen, enterFullscreen]);

  useEffect(() => {
    const onFsChange = () => {
      const docWithWebkit = document as Document & { webkitFullscreenElement?: Element | null };
      const fsEl = document.fullscreenElement || docWithWebkit.webkitFullscreenElement || null;
      const active = Boolean(fsEl && containerRef.current && (fsEl === containerRef.current || containerRef.current.contains(fsEl)));
      if (active) {
        pendingNativeFsRef.current = false;
      }
      setIsNativeFullscreen(active);
      if (!active) {
        unlockOrientation();
      }
    };
    const onFsError = () => {
      if (pendingNativeFsRef.current) {
        pendingNativeFsRef.current = false;
        setIsNativeFullscreen(false);
        setIsInAppFullscreen(true);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    document.addEventListener('fullscreenerror', onFsError);
    document.addEventListener('webkitfullscreenerror', onFsError);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      document.removeEventListener('fullscreenerror', onFsError);
      document.removeEventListener('webkitfullscreenerror', onFsError);
    };
  }, [unlockOrientation]);

  const actualCurrentTimeRef = useRef(actualCurrentTime);
  actualCurrentTimeRef.current = actualCurrentTime;
  const seekToTimeRef = useRef(seekToTime);
  seekToTimeRef.current = seekToTime;
  const toggleMuteRef = useRef(toggleMute);
  toggleMuteRef.current = toggleMute;

  useEffect(() => {
    const inAppActive = isInAppFullscreen && !isNativeFullscreen;
    onFullscreenChangeRef.current?.(isFullscreen);
    window.dispatchEvent(
      new CustomEvent('grove:video-fullscreen', {
        detail: { active: isFullscreen, inApp: inAppActive },
      })
    );

    if (!isFullscreen) {
      document.documentElement.classList.remove('grove-fs-lock');
      return;
    }

    document.documentElement.classList.add('grove-fs-lock');
    const onExitRequest = () => {
      exitFullscreen();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape' && isInAppFullscreen) {
        e.preventDefault();
        exitFullscreen();
      } else if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        toggleMuteRef.current();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekToTimeRef.current(actualCurrentTimeRef.current - 10);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekToTimeRef.current(actualCurrentTimeRef.current + 10);
      }
    };
    window.addEventListener('grove:exit-video-fullscreen', onExitRequest);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.documentElement.classList.remove('grove-fs-lock');
      window.removeEventListener('grove:exit-video-fullscreen', onExitRequest);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen, isInAppFullscreen, isNativeFullscreen, exitFullscreen, toggleFullscreen, togglePlay]);

  useEffect(() => {
    const container = containerRef.current;
    return () => {
      if (controlsTimeoutRef.current) {
        window.clearTimeout(controlsTimeoutRef.current);
        controlsTimeoutRef.current = null;
      }
      document.documentElement.classList.remove('grove-fs-lock');
      onFullscreenChangeRef.current?.(false);
      window.dispatchEvent(new CustomEvent('grove:video-fullscreen', { detail: { active: false, inApp: false } }));
      if (
        container &&
        document.fullscreenElement &&
        (document.fullscreenElement === container || container.contains(document.fullscreenElement))
      ) {
        void document.exitFullscreen().catch(() => {});
      }
      unlockOrientation();
    };
  }, [unlockOrientation]);

  const togglePiP = async () => {
    const vid = videoRef.current;
    if (!vid) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await vid.requestPictureInPicture();
      }
    } catch {}
  };

  const skipTime = (delta: number) => {
    seekToTime(actualCurrentTime + delta);
  };

  const progressPercent =
    effectiveDuration > 0 ? Math.min(100, Math.max(0, (actualCurrentTime / effectiveDuration) * 100)) : 0;
  const bufferedPercent =
    effectiveDuration > 0 ? Math.min(100, Math.max(0, (actualBufferedEnd / effectiveDuration) * 100)) : 0;

  return (
    <div
      ref={containerRef}
      dir="ltr"
      onMouseMove={handleMouseMove}
      onMouseLeave={() => {
        if (isPlaying && !isDraggingRef.current && !showQualityMenu && !showSpeedMenu) {
          setShowControls(false);
          setShowSpeedMenu(false);
          setShowQualityMenu(false);
        }
      }}
      onPointerDownCapture={handlePointerDownCapture}
      className={`grove-player-container group overflow-hidden bg-black select-none ${
        isNativeFullscreen
          ? 'relative w-full h-full flex items-center justify-center'
          : isInAppFullscreen
            ? 'fixed inset-0 z-[9999] w-screen h-[100dvh] flex items-center justify-center'
            : isVertical
              ? 'relative w-full max-h-[72vh] flex items-center justify-center'
              : 'relative w-full aspect-video'
      }`}
    >
      <video
        ref={videoRef}
        src={activeSrc}
        poster={poster}
        playsInline
        autoPlay
        crossOrigin={crossOrigin}
        onLoadedData={() => {
          setIsBuffering(false);
          if (onLoadedData) onLoadedData();
        }}
        onCanPlay={() => {
          setIsBuffering(false);
          switchingSrcRef.current = false;
          if (resumePlayAfterReloadRef.current) {
            resumePlayAfterReloadRef.current = false;
            const vid = videoRef.current;
            if (vid && vid.paused) {
              void vid.play().catch(() => {});
            }
          }
          if (onCanPlay) onCanPlay();
        }}
        onLoadedMetadata={() => {
          const vid = videoRef.current;
          if (!vid) return;
          vid.playbackRate = playbackRate;
          vid.volume = volume;
          vid.muted = isMuted;
          if (vid.duration && Number.isFinite(vid.duration)) {
            const totalFromVid = streamStartOffset + vid.duration;
            setVideoDuration((prev) => Math.max(prev, durationSeconds || 0, totalFromVid));
          }
          if (onResumeInit) {
            onResumeInit(vid);
          }
          if (selectedSubtitle && vid.textTracks[0]) {
            vid.textTracks[0].mode = 'showing';
          }
        }}
        onTimeUpdate={handleTimeUpdate}
        onSeeked={() => {
          const vid = videoRef.current;
          const pending = pendingSeekRef.current;
          if (!vid || !pending) return;
          const targetLocal = pending.targetAbsolute - streamStartOffset;
          if (Math.abs(vid.currentTime - targetLocal) > 3 && src.includes('/api/media/stream')) {
            const fallbackTarget = pending.targetAbsolute;
            pendingSeekRef.current = null;
            triggerServerSeek(fallbackTarget);
          } else {
            pendingSeekRef.current = null;
            setCurrentTime(vid.currentTime);
          }
        }}
        onPlay={() => {
          switchingSrcRef.current = false;
          userPausedRef.current = false;
          setIsPlaying(true);
        }}
        onPause={() => {
          if (!switchingSrcRef.current && videoRef.current && !videoRef.current.ended) {
            userPausedRef.current = true;
          }
          setIsPlaying(false);
        }}
        onWaiting={() => setIsBuffering(true)}
        onPlaying={() => {
          switchingSrcRef.current = false;
          resumePlayAfterReloadRef.current = false;
          setIsBuffering(false);
        }}
        onEnded={() => setIsPlaying(false)}
        onError={() => {
          setIsBuffering(false);
          if (onError) onError();
        }}
        onClick={() => {
          if (showSpeedMenu || showQualityMenu) {
            setShowSpeedMenu(false);
            setShowQualityMenu(false);
            return;
          }
          if (lastPointerTypeRef.current === 'touch') {
            if (controlsHiddenOnPointerDownRef.current || !showControls) {
              controlsHiddenOnPointerDownRef.current = false;
              setShowControls(true);
              scheduleHideControls();
              return;
            }
            if (isPlaying) {
              setShowControls(false);
              return;
            }
          }
          togglePlay();
        }}
        onDoubleClick={() => {
          if (lastPointerTypeRef.current === 'touch') return;
          toggleFullscreen();
        }}
        className={
          isFullscreen
            ? 'w-full h-full object-contain cursor-pointer'
            : isVertical
              ? 'w-full max-h-[72vh] object-contain cursor-pointer'
              : 'w-full aspect-video object-contain cursor-pointer'
        }
      >
        {selectedSubtitle && (
          <track
            key={`${selectedSubtitle.lang}-${selectedSubtitle.isAuto ? 'a' : 'm'}`}
            kind="subtitles"
            srcLang={selectedSubtitle.lang}
            label={selectedSubtitle.label}
            src={`${apiBase}/api/media/subtitle?url=${encodeURIComponent(mediaUrl)}&lang=${encodeURIComponent(
              selectedSubtitle.lang
            )}&auto=${selectedSubtitle.isAuto ? '1' : '0'}`}
            default
          />
        )}
      </video>

      {/* Buffering Spinner */}
      {isBuffering && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none bg-black/25">
          <div className="w-12 h-12 rounded-full border-4 border-white/20 border-t-white animate-spin" />
        </div>
      )}

      {/* Center Play Overlay on Pause */}
      {!isPlaying && !isBuffering && (
        <div
          onClick={() => {
            if (lastPointerTypeRef.current === 'touch' && (controlsHiddenOnPointerDownRef.current || !showControls)) {
              controlsHiddenOnPointerDownRef.current = false;
              setShowControls(true);
              scheduleHideControls();
              return;
            }
            togglePlay();
          }}
          className="absolute inset-0 flex items-center justify-center bg-black/30 cursor-pointer transition group-hover:bg-black/40"
        >
          <div className="w-16 h-16 rounded-full bg-white/95 dark:bg-white/90 text-black flex items-center justify-center shadow-2xl transform transition hover:scale-105 active:scale-95">
            <Play className="w-7 h-7 fill-current ms-1" />
          </div>
        </div>
      )}

      {/* Mobile Center Pause Button when Controls are Visible */}
      {isPlaying && !isBuffering && isMobile && showControls && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
          aria-label="Pause"
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-10 w-14 h-14 rounded-full bg-black/50 backdrop-blur-md border border-white/20 text-white flex items-center justify-center shadow-xl active:scale-95 transition"
        >
          <Pause className="w-6 h-6 fill-current" />
        </button>
      )}

      {/* Dedicated Fullscreen Top Bar */}
      {isFullscreen && (
        <div
          onClick={() => {
            setShowSpeedMenu(false);
            setShowQualityMenu(false);
          }}
          className={`absolute inset-x-0 top-0 z-20 transition-opacity duration-300 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-4 sm:px-6 pt-3 pb-8 flex items-center justify-between gap-3 ${
            showControls || !isPlaying ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
          style={{
            paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
            paddingLeft: 'max(1rem, env(safe-area-inset-left))',
            paddingRight: 'max(1rem, env(safe-area-inset-right))',
          }}
        >
          <div className="min-w-0 flex-1 flex items-center gap-2.5">
            <h2 className="text-sm sm:text-base font-semibold text-white truncate drop-shadow">
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              exitFullscreen();
            }}
            aria-label="Exit Fullscreen"
            className="min-h-[40px] min-w-[40px] px-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white inline-flex items-center justify-center gap-1.5 text-xs font-semibold transition cursor-pointer shrink-0"
          >
            <Minimize className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Custom Control Bar Overlay */}
      <div
        onClick={() => {
          setShowSpeedMenu(false);
          setShowQualityMenu(false);
        }}
        className={`absolute inset-x-0 bottom-0 z-20 transition-opacity duration-300 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-3 sm:px-4 pt-10 pb-3 flex flex-col gap-2.5 ${
          showControls || !isPlaying ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        style={{
          ...(isFullscreen && {
            paddingBottom: isMobile
              ? 'calc(1.25rem + env(safe-area-inset-bottom))'
              : 'max(1rem, env(safe-area-inset-bottom))',
            paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
            paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
          }),
        }}
      >
        {/* Progress Bar */}
        <div
          ref={progressRef}
          onPointerDown={handleProgressPointerDown}
          onClick={(e) => e.stopPropagation()}
          className="relative py-2 -my-2 w-full cursor-pointer group/progress flex items-center touch-none"
        >
          <div className="relative h-2 sm:h-2.5 w-full bg-white/20 rounded-full flex items-center">
            {scrubTime !== null && (
              <div
                className="absolute -top-8 -translate-x-1/2 px-2 py-0.5 rounded-md bg-black/90 border border-white/15 text-[11px] font-mono tabular-nums text-white pointer-events-none shadow-lg"
                style={{ left: `${progressPercent}%` }}
              >
                {formatTime(scrubTime)}
              </div>
            )}
            {/* Buffered Bar */}
            <div
              className="absolute left-0 h-full bg-white/30 rounded-full pointer-events-none transition-all"
              style={{ width: `${bufferedPercent}%` }}
            />
            {/* Progress Fill */}
            <div
              className="absolute left-0 h-full bg-red-600 rounded-full pointer-events-none flex items-center justify-end"
              style={{ width: `${progressPercent}%` }}
            >
              <div className="w-3.5 h-3.5 -mr-1.5 bg-white rounded-full shadow-md transform scale-75 group-hover/progress:scale-100 transition" />
            </div>
          </div>
        </div>

        {/* Controls Row */}
        <div className="flex items-center justify-between gap-1.5 sm:gap-2 text-white text-xs sm:text-sm min-w-0">
          <div className="flex items-center gap-1 sm:gap-2.5 min-w-0">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="p-1.5 rounded-lg hover:bg-white/20 active:scale-95 transition shrink-0"
            >
              {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current" />}
            </button>

            <button
              type="button"
              onClick={() => skipTime(-10)}
              aria-label="Rewind 10s"
              className={`${
                isFullscreen ? 'hidden min-[400px]:flex' : 'hidden sm:flex'
              } p-1.5 rounded-lg hover:bg-white/20 active:scale-95 transition text-white/80 hover:text-white shrink-0`}
              title="Rewind 10s"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => skipTime(10)}
              aria-label="Forward 10s"
              className={`${
                isFullscreen ? 'hidden min-[400px]:flex' : 'hidden sm:flex'
              } p-1.5 rounded-lg hover:bg-white/20 active:scale-95 transition text-white/80 hover:text-white shrink-0`}
              title="Forward 10s"
            >
              <RotateCw className="w-4 h-4" />
            </button>

            {/* Volume Control */}
            <div className="flex items-center gap-1.5 sm:gap-2 group/vol shrink-0">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={isMuted ? 'Unmute' : 'Mute'}
                className="p-1.5 rounded-lg hover:bg-white/20 active:scale-95 transition"
              >
                {isMuted || volume === 0 ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
              </button>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={isMuted ? 0 : volume}
                onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
                aria-label="Volume"
                className="hidden min-[420px]:block w-14 sm:w-20 accent-red-600 h-1 bg-white/20 rounded-lg cursor-pointer"
              />
            </div>

            {/* Time Readout */}
            <div className="text-[11px] sm:text-xs font-mono text-white/90 tabular-nums select-none whitespace-nowrap">
              <span>{formatTime(actualCurrentTime)}</span>
              <span className="mx-1 text-white/50">/</span>
              <span>{formatTime(effectiveDuration)}</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 relative shrink-0">
            {selectedSubtitle && (
              <div
                title={selectedSubtitle.label}
                className="hidden sm:flex items-center gap-1 px-2 py-1 rounded-md bg-white/10 text-xs text-white/90"
              >
                <SubtitlesIcon className="w-3.5 h-3.5 text-red-400" />
                <span className="max-w-[80px] truncate">{selectedSubtitle.lang.toUpperCase()}</span>
              </div>
            )}

            {/* Quality Selector Menu */}
            {onQualityChange && ((qualityOptions && qualityOptions.length > 0) || qualitiesLoading) && (
              <div className="relative">
                <button
                  type="button"
                  disabled={!qualityOptions || qualityOptions.length === 0}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!qualityOptions || qualityOptions.length === 0) return;
                    setShowSpeedMenu(false);
                    setShowQualityMenu((v) => !v);
                  }}
                  aria-label={qualityLabel}
                  title={qualityLabel}
                  className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 font-mono text-xs font-semibold transition inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-75 disabled:cursor-wait"
                >
                  {(!qualityOptions || qualityOptions.length === 0) && qualitiesLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-white/80" />
                  ) : (
                    <SlidersHorizontal className="w-3.5 h-3.5 text-white/80" />
                  )}
                  <span>
                    {qualityOptions && qualityOptions.length > 0
                      ? selectedQuality || qualityOptions[0]
                      : '...'}
                  </span>
                </button>

                {showQualityMenu && qualityOptions && qualityOptions.length > 0 && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className={`absolute right-0 bottom-full mb-2 w-44 ${
                      isFullscreen ? 'max-h-[48dvh]' : 'max-h-[124px] sm:max-h-60'
                    } overflow-y-auto touch-pan-y py-1 rounded-xl bg-zinc-950/95 backdrop-blur-xl border border-white/15 shadow-2xl z-40 flex flex-col`}
                  >
                    <div className="px-3 py-1.5 text-[10px] font-semibold text-zinc-400 border-b border-white/10">
                      {qualityLabel}
                    </div>
                    {qualityOptions.map((q) => {
                      const active = selectedQuality === q;
                      const badge =
                        q === '4320p'
                          ? '8K'
                          : q === '2160p'
                            ? '4K'
                            : q === '1440p'
                              ? '2K'
                              : q === '1080p'
                                ? 'FHD'
                                : q === '720p'
                                  ? 'HD'
                                  : qualitySubLabels?.[q]?.sub;
                      return (
                        <button
                          key={q}
                          type="button"
                          onClick={() => {
                            setShowQualityMenu(false);
                            if (q !== selectedQuality) {
                              onQualityChange(q);
                            }
                          }}
                          className={`px-3 ${
                            isFullscreen ? 'min-h-[38px] py-2' : 'py-1.5'
                          } text-left text-xs transition flex items-center justify-between gap-2 cursor-pointer ${
                            active
                              ? 'bg-red-600 text-white font-bold'
                              : 'text-zinc-200 hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          <span className="font-mono tabular-nums">{q}</span>
                          <span className="inline-flex items-center gap-1 text-[10px] opacity-80">
                            {badge && <span>{badge}</span>}
                            {active && <Check className="w-3 h-3" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Speed Menu Toggle */}
            <div className="relative">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowQualityMenu(false);
                  setShowSpeedMenu((v) => !v);
                }}
                aria-label="Playback Speed"
                className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 font-mono text-xs font-semibold transition whitespace-nowrap shrink-0 cursor-pointer"
              >
                {playbackRate}x
              </button>

              {showSpeedMenu && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className={`absolute right-0 bottom-full mb-2 w-28 ${
                    isFullscreen ? 'max-h-[48dvh]' : 'max-h-[124px] sm:max-h-60'
                  } overflow-y-auto touch-pan-y py-1 rounded-xl bg-zinc-900/95 backdrop-blur-md border border-white/15 shadow-2xl z-30 flex flex-col`}
                >
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => changePlaybackRate(rate)}
                      className={`px-3 py-1.5 text-left text-xs transition font-mono cursor-pointer ${
                        playbackRate === rate
                          ? 'bg-red-600 text-white font-bold'
                          : 'text-zinc-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      {rate}x
                    </button>
                  ))}
                </div>
              )}
            </div>

            {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
              <button
                type="button"
                onClick={togglePiP}
                aria-label="Picture-in-Picture"
                className="hidden sm:flex p-1.5 rounded-lg hover:bg-white/20 transition text-white/80 hover:text-white"
                title="Picture-in-Picture"
              >
                <PictureInPicture2 className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              className="p-1.5 rounded-lg hover:bg-white/20 transition text-white/80 hover:text-white"
            >
              {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
