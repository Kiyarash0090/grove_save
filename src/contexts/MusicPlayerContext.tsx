import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

export interface MusicTrack {
  id: string;
  url: string;
  title: string;
  artist: string;
  album?: string | null;
  artwork?: string | null;
  durationSeconds?: number | null;
  channelId?: string | null;
  channelVerified?: boolean;
  youtubeId?: string | null;
  directAudioUrl?: string | null;
  audioFormatId?: string | null;
  jobId?: string | null;
  source?: 'youtube_music' | 'youtube' | 'downloader' | 'history';
}

export type RepeatMode = 'off' | 'all' | 'one';

interface MusicPlayerContextValue {
  currentTrack: MusicTrack | null;
  queue: MusicTrack[];
  currentIndex: number;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  volume: number;
  isMuted: boolean;
  playbackRate: number;
  repeatMode: RepeatMode;
  shuffle: boolean;
  isExpanded: boolean;
  error: string | null;
  apiBase: string;
  canSwitchToVideo: boolean;
  playTrack: (
    track: MusicTrack,
    nextQueue?: MusicTrack[],
    options?: { expand?: boolean; startSeconds?: number; shuffle?: boolean }
  ) => void;
  togglePlayPause: () => void;
  pauseAudio: () => void;
  resumeAudioFromPosition: (seconds: number) => void;
  playNext: (fromEnded?: boolean) => void;
  playPrev: () => void;
  seekTo: (seconds: number) => void;
  skipBy: (deltaSeconds: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  setPlaybackRate: (rate: number) => void;
  cycleRepeatMode: () => void;
  toggleShuffle: () => void;
  playFromQueue: (index: number) => void;
  removeFromQueue: (trackId: string) => void;
  addToQueue: (track: MusicTrack) => void;
  openExpanded: () => void;
  minimizeExpanded: () => void;
  closePlayer: () => void;
  retryPlayback: () => void;
  switchToVideoMode: (() => void) | null;
}

const MusicPlayerContext = createContext<MusicPlayerContextValue | null>(null);

const VOLUME_STORAGE_KEY = 'grove_music_volume';
const PLAY_RATES = [0.75, 1, 1.25, 1.5] as const;

function loadSavedVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
    if (!raw) return 1;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
      return parsed;
    }
  } catch {
    // Ignore storage access errors
  }
  return 1;
}

function buildAudioStreamUrl(
  track: MusicTrack,
  apiBase: string,
  startSeconds = 0,
  retryNonce = 0
): string {
  if (track.directAudioUrl) {
    if (retryNonce > 0) {
      const joiner = track.directAudioUrl.includes('?') ? '&' : '?';
      return `${track.directAudioUrl}${joiner}_r=${retryNonce}`;
    }
    return track.directAudioUrl;
  }
  const params = new URLSearchParams();
  params.set('url', track.url);
  params.set('quality', 'audio');
  params.set('audio', '1');
  if (track.audioFormatId) {
    params.set('audioFormatId', track.audioFormatId);
  }
  if (track.jobId) {
    params.set('jobId', track.jobId);
  }
  if (startSeconds > 0) {
    params.set('start', String(Math.floor(startSeconds)));
  }
  if (retryNonce > 0) {
    params.set('_r', String(retryNonce));
  }
  return `${apiBase}/api/media/stream?${params.toString()}`;
}

function toAbsoluteArtworkUrl(src: string | null | undefined): string | null {
  if (!src || typeof window === 'undefined') return null;
  try {
    return new URL(src, window.location.origin).toString();
  } catch {
    return null;
  }
}

interface MusicPlayerProviderProps {
  apiBase: string;
  language: string;
  authToken?: string | null;
  isAuthenticated?: boolean;
  onRequestOpenVideo?: (track: MusicTrack) => void;
  onPushBackOverlay?: (onClose: () => void) => void;
  onPopBackOverlay?: () => void;
  children: React.ReactNode;
}

export const MusicPlayerProvider: React.FC<MusicPlayerProviderProps> = ({
  apiBase,
  language,
  authToken = null,
  isAuthenticated = false,
  onRequestOpenVideo,
  onPushBackOverlay,
  onPopBackOverlay,
  children,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [queue, setQueue] = useState<MusicTrack[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [localTime, setLocalTime] = useState(0);
  const [streamOffset, setStreamOffset] = useState(0);
  const [measuredDuration, setMeasuredDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolumeState] = useState<number>(() => loadSavedVolume());
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRateState] = useState<number>(1);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [shuffle, setShuffle] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const currentTrack =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const currentIndexRef = useRef(currentIndex);
  currentIndexRef.current = currentIndex;
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const repeatModeRef = useRef(repeatMode);
  repeatModeRef.current = repeatMode;
  const shuffleRef = useRef(shuffle);
  shuffleRef.current = shuffle;
  const streamOffsetRef = useRef(streamOffset);
  streamOffsetRef.current = streamOffset;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;
  const userPausedRef = useRef(false);
  const pendingSeekRef = useRef<{ targetAbsolute: number; prevLocal: number; ts: number } | null>(
    null
  );
  const relatedFetchedIdsRef = useRef<Set<string>>(new Set());

  const currentTime = streamOffset + localTime;
  const effectiveDuration = Math.max(
    measuredDuration || 0,
    currentTrack?.durationSeconds || 0,
    currentTime || 0
  );
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  const effectiveDurationRef = useRef(effectiveDuration);
  effectiveDurationRef.current = effectiveDuration;

  // Synchronize source and kick off playback synchronously on the persistent <audio> element
  const startAudioElement = useCallback(
    (track: MusicTrack, startSeconds = 0, nonce = 0) => {
      const audio = audioRef.current;
      if (!audio) return;
      const src = buildAudioStreamUrl(track, apiBase, startSeconds, nonce);
      pendingSeekRef.current = null;
      userPausedRef.current = false;
      setStreamOffset(startSeconds > 0 && !track.directAudioUrl ? Math.floor(startSeconds) : 0);
      setLocalTime(0);
      setBufferedEnd(0);
      setMeasuredDuration(track.durationSeconds || 0);
      setError(null);
      setIsBuffering(true);
      audio.src = src;
      audio.playbackRate = playbackRateRef.current;
      audio.volume = volumeRef.current;
      audio.muted = isMutedRef.current;
      audio.load();
      void audio.play().catch(() => {
        // Browser may require gesture on initial cold auto-play edge cases; state updates on play/error
      });
    },
    [apiBase]
  );

  // Automatically top up the queue with related YouTube Music tracks when playing near the end
  useEffect(() => {
    const track = currentTrack;
    if (!track || !track.youtubeId || !isAuthenticated || track.source === 'history') return;
    if (queue.length - 1 - currentIndex > 2) return;
    if (relatedFetchedIdsRef.current.has(track.youtubeId)) return;
    relatedFetchedIdsRef.current.add(track.youtubeId);

    const ctrl = new AbortController();
    const headers: Record<string, string> = { 'X-Requested-With': 'GroveSave' };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;

    fetch(
      `${apiBase}/api/youtube/related?videoId=${encodeURIComponent(
        track.youtubeId
      )}&hl=${encodeURIComponent(language)}`,
      {
        signal: ctrl.signal,
        credentials: 'include',
        headers,
      }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            items?: Array<{
              id: string;
              url: string;
              title: string;
              channelId?: string | null;
              channelName: string;
              channelVerified?: boolean;
              durationSeconds?: number | null;
              thumbnail: string;
            }>;
          } | null
        ) => {
          if (!data || !Array.isArray(data.items) || data.items.length === 0) return;
          const incoming: MusicTrack[] = data.items.map((item) => ({
            id: item.id,
            url: item.url,
            title: item.title,
            artist: item.channelName,
            artwork: item.thumbnail,
            durationSeconds: item.durationSeconds ?? null,
            channelId: item.channelId ?? null,
            channelVerified: Boolean(item.channelVerified),
            youtubeId: item.id,
            source: track.source || 'youtube_music',
          }));
          setQueue((prev) => {
            const seen = new Set(prev.map((q) => q.id));
            const additions = incoming.filter((t) => t.id && !seen.has(t.id)).slice(0, 12);
            return additions.length > 0 ? [...prev, ...additions] : prev;
          });
        }
      )
      .catch(() => {});

    return () => ctrl.abort();
  }, [apiBase, authToken, currentIndex, currentTrack, isAuthenticated, language, queue.length]);

  const minimizeExpanded = useCallback(() => {
    setIsExpanded(false);
    onPopBackOverlay?.();
  }, [onPopBackOverlay]);

  const openExpanded = useCallback(() => {
    if (!currentTrackRef.current) return;
    setIsExpanded((prev) => {
      if (!prev) {
        onPushBackOverlay?.(() => setIsExpanded(false));
      }
      return true;
    });
  }, [onPushBackOverlay]);

  const playTrack = useCallback(
    (
      track: MusicTrack,
      nextQueue?: MusicTrack[],
      options?: { expand?: boolean; startSeconds?: number; shuffle?: boolean }
    ) => {
      let targetQueue: MusicTrack[];
      let targetIndex = 0;

      if (nextQueue && nextQueue.length > 0) {
        const seen = new Set<string>();
        const deduped: MusicTrack[] = [];
        for (const item of nextQueue) {
          if (item && item.id && !seen.has(item.id)) {
            seen.add(item.id);
            deduped.push(item);
          }
        }
        const existingIdx = deduped.findIndex((item) => item.id === track.id);
        if (existingIdx >= 0) {
          deduped[existingIdx] = track;
          targetQueue = deduped;
          targetIndex = existingIdx;
        } else {
          targetQueue = [track, ...deduped];
          targetIndex = 0;
        }
      } else {
        const existing = queueRef.current;
        const foundIdx = existing.findIndex((item) => item.id === track.id);
        if (foundIdx >= 0) {
          const copy = [...existing];
          copy[foundIdx] = track;
          targetQueue = copy;
          targetIndex = foundIdx;
        } else {
          targetQueue = [track, ...existing];
          targetIndex = 0;
        }
      }

      if (typeof options?.shuffle === 'boolean') {
        setShuffle(options.shuffle);
      }

      setQueue(targetQueue);
      setCurrentIndex(targetIndex);
      setRetryNonce(0);
      startAudioElement(track, options?.startSeconds ?? 0, 0);

      if (options?.expand) {
        setIsExpanded((prev) => {
          if (!prev) {
            onPushBackOverlay?.(() => setIsExpanded(false));
          }
          return true;
        });
      }
    },
    [onPushBackOverlay, startAudioElement]
  );

  const playFromQueue = useCallback(
    (index: number) => {
      const q = queueRef.current;
      if (index < 0 || index >= q.length) return;
      const track = q[index];
      setCurrentIndex(index);
      setRetryNonce(0);
      startAudioElement(track, 0, 0);
    },
    [startAudioElement]
  );

  const playNext = useCallback(
    (fromEnded = false) => {
      const q = queueRef.current;
      const idx = currentIndexRef.current;
      const cur = currentTrackRef.current;
      if (!cur || q.length === 0) return;

      if (fromEnded && repeatModeRef.current === 'one') {
        startAudioElement(cur, 0, 0);
        return;
      }

      let nextIdx = idx + 1;
      if (shuffleRef.current && q.length > 1) {
        const candidates = q.map((_, i) => i).filter((i) => i !== idx);
        nextIdx = candidates[Math.floor(Math.random() * candidates.length)];
      } else if (nextIdx >= q.length) {
        if (repeatModeRef.current === 'all' || !fromEnded) {
          nextIdx = 0;
        } else {
          setIsPlaying(false);
          return;
        }
      }

      const nextTrack = q[nextIdx];
      if (!nextTrack) return;
      setCurrentIndex(nextIdx);
      setRetryNonce(0);
      startAudioElement(nextTrack, 0, 0);
    },
    [startAudioElement]
  );

  const playPrev = useCallback(() => {
    const audio = audioRef.current;
    const q = queueRef.current;
    const idx = currentIndexRef.current;
    const cur = currentTrackRef.current;
    if (!cur || q.length === 0) return;

    // Restart current track if more than 3 seconds elapsed
    if (currentTimeRef.current > 3) {
      if (streamOffsetRef.current > 0 && !cur.directAudioUrl) {
        startAudioElement(cur, 0, 0);
      } else if (audio) {
        audio.currentTime = 0;
        setLocalTime(0);
        void audio.play().catch(() => {});
      }
      return;
    }

    let prevIdx = idx - 1;
    if (prevIdx < 0) {
      prevIdx = q.length - 1;
    }
    const prevTrack = q[prevIdx];
    if (!prevTrack) return;
    setCurrentIndex(prevIdx);
    setRetryNonce(0);
    startAudioElement(prevTrack, 0, 0);
  }, [startAudioElement]);

  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    const cur = currentTrackRef.current;
    if (!audio || !cur) return;
    if (!audio.src) {
      startAudioElement(cur, currentTimeRef.current, retryNonce);
      return;
    }
    if (audio.paused) {
      userPausedRef.current = false;
      setError(null);
      void audio.play().catch(() => {});
    } else {
      userPausedRef.current = true;
      audio.pause();
    }
  }, [retryNonce, startAudioElement]);

  const pauseAudio = useCallback(() => {
    const audio = audioRef.current;
    userPausedRef.current = true;
    if (audio && !audio.paused) {
      audio.pause();
    }
  }, []);

  const resumeAudioFromPosition = useCallback(
    (seconds: number) => {
      const cur = currentTrackRef.current;
      if (!cur) return;
      const safeSec = Math.max(0, Math.floor(seconds));
      const audio = audioRef.current;
      if (audio && audio.src) {
        const localTarget = safeSec - streamOffsetRef.current;
        let canLocal = Boolean(cur.directAudioUrl);
        if (!canLocal && localTarget >= 0 && audio.seekable && audio.seekable.length > 0) {
          for (let i = 0; i < audio.seekable.length; i++) {
            const s = audio.seekable.start(i);
            const e = audio.seekable.end(i);
            if (localTarget >= s && localTarget <= e + 0.5) {
              canLocal = true;
              break;
            }
          }
        }
        if (canLocal) {
          try {
            audio.currentTime = Math.max(0, localTarget);
            setLocalTime(Math.max(0, localTarget));
            userPausedRef.current = false;
            setError(null);
            void audio.play().catch(() => {});
            return;
          } catch {
            // Fall back to server seek below
          }
        }
      }
      startAudioElement(cur, safeSec, retryNonce);
    },
    [retryNonce, startAudioElement]
  );

  const triggerServerSeek = useCallback(
    (targetAbsolute: number) => {
      const cur = currentTrackRef.current;
      if (!cur || cur.directAudioUrl) return;
      const safeSec = Math.max(0, Math.floor(targetAbsolute));
      startAudioElement(cur, safeSec, retryNonce);
    },
    [retryNonce, startAudioElement]
  );

  const seekTo = useCallback(
    (rawTarget: number) => {
      const audio = audioRef.current;
      const cur = currentTrackRef.current;
      if (!audio || !cur) return;
      const maxDur =
        effectiveDurationRef.current > 0
          ? effectiveDurationRef.current
          : Math.max(rawTarget, 0);
      const target = Math.max(0, Math.min(maxDur, rawTarget));
      const localTarget = target - streamOffsetRef.current;

      let canNativeSeek = false;
      if (cur.directAudioUrl) {
        canNativeSeek = true;
      } else if (localTarget >= 0 && audio.seekable && audio.seekable.length > 0) {
        for (let i = 0; i < audio.seekable.length; i++) {
          const s = audio.seekable.start(i);
          const e = audio.seekable.end(i);
          if (localTarget >= s && localTarget <= e + 0.5) {
            canNativeSeek = true;
            break;
          }
        }
      }

      if (canNativeSeek) {
        pendingSeekRef.current = {
          targetAbsolute: target,
          prevLocal: audio.currentTime,
          ts: Date.now(),
        };
        try {
          audio.currentTime = Math.max(0, localTarget);
          setLocalTime(Math.max(0, localTarget));
        } catch {
          pendingSeekRef.current = null;
          triggerServerSeek(target);
        }
        return;
      }

      triggerServerSeek(target);
    },
    [triggerServerSeek]
  );

  const skipBy = useCallback(
    (deltaSeconds: number) => {
      seekTo(currentTimeRef.current + deltaSeconds);
    },
    [seekTo]
  );

  const setVolume = useCallback((nextVol: number) => {
    const clamped = Math.max(0, Math.min(1, nextVol));
    setVolumeState(clamped);
    setIsMuted(clamped === 0);
    if (audioRef.current) {
      audioRef.current.volume = clamped;
      audioRef.current.muted = clamped === 0;
    }
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
    } catch {}
  }, []);

  const toggleMute = useCallback(() => {
    const audio = audioRef.current;
    const nextMuted = !isMutedRef.current;
    setIsMuted(nextMuted);
    if (audio) {
      audio.muted = nextMuted;
      if (!nextMuted && volumeRef.current === 0) {
        audio.volume = 0.8;
        setVolumeState(0.8);
      }
    }
  }, []);

  const setPlaybackRate = useCallback((rate: number) => {
    if (!PLAY_RATES.includes(rate as (typeof PLAY_RATES)[number])) return;
    setPlaybackRateState(rate);
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  }, []);

  const cycleRepeatMode = useCallback(() => {
    setRepeatMode((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
  }, []);

  const toggleShuffle = useCallback(() => {
    setShuffle((prev) => !prev);
  }, []);

  const removeFromQueue = useCallback((trackId: string) => {
    setQueue((prev) => {
      const idx = prev.findIndex((t) => t.id === trackId);
      if (idx < 0) return prev;
      const next = prev.filter((t) => t.id !== trackId);
      setCurrentIndex((currIdx) => {
        if (next.length === 0) return -1;
        if (idx < currIdx) return currIdx - 1;
        if (idx === currIdx) return Math.min(currIdx, next.length - 1);
        return currIdx;
      });
      return next;
    });
  }, []);

  const addToQueue = useCallback((track: MusicTrack) => {
    setQueue((prev) => {
      if (prev.some((t) => t.id === track.id)) return prev;
      return [...prev, track];
    });
  }, []);

  const closePlayer = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    if (isExpanded) {
      onPopBackOverlay?.();
    }
    setIsExpanded(false);
    setIsPlaying(false);
    setIsBuffering(false);
    setQueue([]);
    setCurrentIndex(-1);
    setLocalTime(0);
    setStreamOffset(0);
    setMeasuredDuration(0);
    setError(null);
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'none';
      } catch {}
    }
  }, [isExpanded, onPopBackOverlay]);

  const retryPlayback = useCallback(() => {
    const cur = currentTrackRef.current;
    if (!cur) return;
    const nextNonce = retryNonce + 1;
    setRetryNonce(nextNonce);
    startAudioElement(cur, currentTimeRef.current, nextNonce);
  }, [retryNonce, startAudioElement]);

  const switchToVideoMode = useMemo(() => {
    if (!currentTrack || !onRequestOpenVideo) return null;
    if (currentTrack.source === 'history') {
      return null;
    }
    return () => {
      const track = currentTrackRef.current;
      if (!track) return;
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        userPausedRef.current = true;
        audio.pause();
      }
      if (isExpanded) {
        onPopBackOverlay?.();
      }
      setIsExpanded(false);
      onRequestOpenVideo(track);
    };
  }, [currentTrack, isExpanded, onPopBackOverlay, onRequestOpenVideo]);

  // W3C Media Session API integration for background playback, lock-screen controls & hardware media keys
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;

    if (!currentTrack) {
      try {
        ms.metadata = null;
        ms.playbackState = 'none';
      } catch {}
      return;
    }

    const absArt = toAbsoluteArtworkUrl(currentTrack.artwork);
    try {
      if (typeof MediaMetadata !== 'undefined') {
        ms.metadata = new MediaMetadata({
          title: currentTrack.title,
          artist: currentTrack.artist || 'YouTube Music',
          album: currentTrack.album || 'Grove Music',
          artwork: absArt
            ? [
                { src: absArt, sizes: '192x192', type: 'image/jpeg' },
                { src: absArt, sizes: '512x512', type: 'image/jpeg' },
              ]
            : [{ src: `${window.location.origin}/pwa-512x512.png`, sizes: '512x512', type: 'image/png' }],
        });
      }
    } catch {}

    const safeHandler = (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        // Browser may not support specific action
      }
    };

    safeHandler('play', () => {
      const audio = audioRef.current;
      if (audio && audio.paused) {
        userPausedRef.current = false;
        void audio.play().catch(() => {});
      }
    });
    safeHandler('pause', () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        userPausedRef.current = true;
        audio.pause();
      }
    });
    safeHandler('previoustrack', () => playPrev());
    safeHandler('nexttrack', () => playNext(false));
    safeHandler('seekbackward', (details) => {
      skipBy(-(details?.seekOffset || 10));
    });
    safeHandler('seekforward', (details) => {
      skipBy(details?.seekOffset || 10);
    });
    safeHandler('seekto', (details) => {
      if (typeof details?.seekTime === 'number') {
        seekTo(details.seekTime);
      }
    });
    safeHandler('stop', () => closePlayer());

    return () => {
      safeHandler('play', null);
      safeHandler('pause', null);
      safeHandler('previoustrack', null);
      safeHandler('nexttrack', null);
      safeHandler('seekbackward', null);
      safeHandler('seekforward', null);
      safeHandler('seekto', null);
      safeHandler('stop', null);
    };
  }, [closePlayer, currentTrack, playNext, playPrev, seekTo, skipBy]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      ms.playbackState = currentTrack ? (isPlaying ? 'playing' : 'paused') : 'none';
    } catch {}
    if (currentTrack && typeof ms.setPositionState === 'function') {
      const dur = effectiveDuration;
      const pos = Math.min(Math.max(0, currentTime), dur > 0 ? dur : 0);
      if (dur > 0 && Number.isFinite(dur) && Number.isFinite(pos)) {
        try {
          ms.setPositionState({
            duration: dur,
            playbackRate,
            position: pos,
          });
        } catch {}
      }
    }
  }, [currentTrack, currentTime, effectiveDuration, isPlaying, playbackRate]);

  // Keep page document title synced while music is playing for desktop tab recognition
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!currentTrack || !isPlaying) return;
    const prevTitle = document.title;
    document.title = `${currentTrack.title} — ${currentTrack.artist}`;
    return () => {
      document.title = prevTitle;
    };
  }, [currentTrack, isPlaying]);

  const value: MusicPlayerContextValue = useMemo(
    () => ({
      currentTrack,
      queue,
      currentIndex,
      isPlaying,
      isBuffering,
      currentTime,
      duration: effectiveDuration,
      bufferedEnd: streamOffset + bufferedEnd,
      volume,
      isMuted,
      playbackRate,
      repeatMode,
      shuffle,
      isExpanded,
      error,
      apiBase,
      canSwitchToVideo: Boolean(
        currentTrack && currentTrack.source !== 'history' && (currentTrack.youtubeId || currentTrack.url)
      ),
      playTrack,
      togglePlayPause,
      pauseAudio,
      resumeAudioFromPosition,
      playNext,
      playPrev,
      seekTo,
      skipBy,
      setVolume,
      toggleMute,
      setPlaybackRate,
      cycleRepeatMode,
      toggleShuffle,
      playFromQueue,
      removeFromQueue,
      addToQueue,
      openExpanded,
      minimizeExpanded,
      closePlayer,
      retryPlayback,
      switchToVideoMode,
    }),
    [
      currentTrack,
      queue,
      currentIndex,
      isPlaying,
      isBuffering,
      currentTime,
      effectiveDuration,
      streamOffset,
      bufferedEnd,
      volume,
      isMuted,
      playbackRate,
      repeatMode,
      shuffle,
      isExpanded,
      error,
      apiBase,
      switchToVideoMode,
      playTrack,
      togglePlayPause,
      pauseAudio,
      resumeAudioFromPosition,
      playNext,
      playPrev,
      seekTo,
      skipBy,
      setVolume,
      toggleMute,
      setPlaybackRate,
      cycleRepeatMode,
      toggleShuffle,
      playFromQueue,
      removeFromQueue,
      addToQueue,
      openExpanded,
      minimizeExpanded,
      closePlayer,
      retryPlayback,
    ]
  );

  return (
    <MusicPlayerContext.Provider value={value}>
      {children}

      {/* Permanent Root HTML5 Audio Element so background playback persists across tabs & outside the app */}
      <audio
        ref={audioRef}
        preload="auto"
        playsInline
        onLoadedMetadata={() => {
          const audio = audioRef.current;
          if (!audio) return;
          audio.playbackRate = playbackRateRef.current;
          audio.volume = volumeRef.current;
          audio.muted = isMutedRef.current;
          if (audio.duration && Number.isFinite(audio.duration)) {
            setMeasuredDuration((prev) =>
              Math.max(prev, currentTrackRef.current?.durationSeconds || 0, streamOffsetRef.current + audio.duration)
            );
          }
        }}
        onLoadedData={() => {
          setIsBuffering(false);
          setError(null);
        }}
        onCanPlay={() => {
          setIsBuffering(false);
          setError(null);
        }}
        onPlaying={() => {
          setIsBuffering(false);
          setIsPlaying(true);
          setError(null);
        }}
        onPlay={() => {
          userPausedRef.current = false;
          setIsPlaying(true);
        }}
        onPause={() => {
          setIsPlaying(false);
        }}
        onWaiting={() => setIsBuffering(true)}
        onTimeUpdate={() => {
          const audio = audioRef.current;
          if (!audio) return;
          const pending = pendingSeekRef.current;
          if (pending) {
            const elapsed = Date.now() - pending.ts;
            const targetLocal = pending.targetAbsolute - streamOffsetRef.current;
            if (Math.abs(audio.currentTime - targetLocal) <= 2.5) {
              pendingSeekRef.current = null;
            } else if (
              elapsed > 550 ||
              (audio.readyState >= 2 &&
                audio.currentTime < 1 &&
                targetLocal > 3 &&
                audio.currentTime <= pending.prevLocal + 0.5)
            ) {
              const fallbackTarget = pending.targetAbsolute;
              pendingSeekRef.current = null;
              triggerServerSeek(fallbackTarget);
              return;
            }
          }
          setLocalTime(audio.currentTime);
          if (audio.duration && Number.isFinite(audio.duration)) {
            setMeasuredDuration((prev) =>
              Math.max(prev, currentTrackRef.current?.durationSeconds || 0, streamOffsetRef.current + audio.duration)
            );
          }
          if (audio.buffered.length > 0) {
            setBufferedEnd(audio.buffered.end(audio.buffered.length - 1));
          }
        }}
        onSeeked={() => {
          const audio = audioRef.current;
          const pending = pendingSeekRef.current;
          if (!audio || !pending) return;
          const targetLocal = pending.targetAbsolute - streamOffsetRef.current;
          if (Math.abs(audio.currentTime - targetLocal) > 3 && !currentTrackRef.current?.directAudioUrl) {
            const fallbackTarget = pending.targetAbsolute;
            pendingSeekRef.current = null;
            triggerServerSeek(fallbackTarget);
          } else {
            pendingSeekRef.current = null;
            setLocalTime(audio.currentTime);
          }
        }}
        onEnded={() => {
          setIsPlaying(false);
          playNext(true);
        }}
        onError={() => {
          setIsBuffering(false);
          setIsPlaying(false);
          setError('stream_error');
        }}
        className="hidden"
        aria-hidden="true"
      />
    </MusicPlayerContext.Provider>
  );
};

export function useMusicPlayer(): MusicPlayerContextValue {
  const ctx = useContext(MusicPlayerContext);
  if (!ctx) {
    throw new Error('useMusicPlayer must be used inside MusicPlayerProvider');
  }
  return ctx;
}
