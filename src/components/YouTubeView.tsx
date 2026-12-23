import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Disc3,
  Film,
  History,
  Loader2,
  LogIn,
  Music,
  Play,
  RefreshCw,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Tv,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type { AppLanguage, TranslationDict } from '../i18n';
import { CustomVideoPlayer } from './CustomVideoPlayer';
import { useMusicPlayer, type MusicTrack } from '../contexts/MusicPlayerContext';
import { LottieIcon } from './LottieIcon';
import { LOTTIE_ANALYZING_ORBIT, LOTTIE_EMPTY_MEDIA } from '../utils/lottieAnimations';

export interface YouTubeVideoItem {
  id: string;
  url: string;
  title: string;
  channelId?: string | null;
  channelName: string;
  channelAvatar: string | null;
  channelVerified: boolean;
  durationText: string | null;
  durationSeconds?: number | null;
  viewCountText: string | null;
  publishedText: string | null;
  thumbnail: string;
  isShort: boolean;
  isLive: boolean;
}

interface YouTubeWatchDetails {
  id: string;
  title: string;
  channelId?: string | null;
  channelName: string;
  channelAvatar: string | null;
  subscriberCountText: string | null;
  viewCountText: string | null;
  publishedText: string | null;
  durationSeconds?: number | null;
  availableQualities?: string[];
  description: string | null;
}

interface YouTubeChannelSummary {
  channelId: string;
  channelName: string;
  channelHandle: string | null;
  channelAvatar: string | null;
  channelVerified: boolean;
  subscriberCountText: string | null;
}

interface YouTubeChannelInfo extends YouTubeChannelSummary {
  channelUrl: string;
  channelBanner: string | null;
  videoCountText: string | null;
  description: string | null;
  isFollowed: boolean;
}

interface FollowedYouTubeChannel extends YouTubeChannelSummary {
  id: string;
  followedAt: number;
}

interface ChannelSeed {
  channelId?: string | null;
  videoId?: string | null;
  channelName: string;
  channelHandle?: string | null;
  channelAvatar?: string | null;
  channelVerified?: boolean;
  subscriberCountText?: string | null;
}

interface MusicReleaseItem {
  id: string;
  title: string;
  subtitle: string | null;
  artwork: string | null;
  kind: 'album' | 'single' | 'playlist';
  year: string | null;
}

function parseDurationTextToSeconds(text: string | null | undefined): number | null {
  if (!text || typeof text !== 'string') return null;
  const normalized = text
    .trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  if (!/^\d{1,3}(?::\d{1,2}){1,2}$/.test(normalized)) return null;
  const parts = normalized.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  let total = 0;
  for (const part of parts) {
    total = total * 60 + part;
  }
  return total > 0 ? total : null;
}

export type YouTubePlatformMode = 'youtube' | 'music';

type CategoryId =
  | 'all'
  | 'followed'
  | 'trending'
  | 'persian'
  | 'music'
  | 'gaming'
  | 'tech'
  | 'news'
  | 'sports'
  | 'learning'
  | 'movies'
  | 'pop'
  | 'hiphop'
  | 'electronic'
  | 'rock'
  | 'lofi'
  | 'classical';

type SearchFilterId = 'all' | 'videos' | 'shorts' | 'live' | 'songs';
type ChannelTabId = 'songs' | 'albums' | 'videos' | 'shorts' | 'live';

const YOUTUBE_ONLY_CATEGORIES = new Set<CategoryId>([
  'gaming',
  'tech',
  'news',
  'sports',
  'learning',
  'movies',
]);

const MUSIC_ONLY_CATEGORIES = new Set<CategoryId>([
  'pop',
  'hiphop',
  'electronic',
  'rock',
  'lofi',
  'classical',
]);

interface YouTubeViewProps {
  t: TranslationDict;
  language: AppLanguage;
  apiBase: string;
  defaultQuality: string;
  platformMode?: YouTubePlatformMode;
  isAuthenticated?: boolean;
  isAdmin?: boolean;
  authLoading?: boolean;
  authToken?: string | null;
  onOpenAuth?: () => void;
  onOpenInDownloader: (url: string) => void;
  onPushBackOverlay?: (onClose: () => void) => void;
  onPopBackOverlay?: () => void;
  externalWatchRequest?: { video: YouTubeVideoItem; nonce: number } | null;
  onExternalWatchConsumed?: () => void;
  externalChannelRequest?: {
    channelId?: string | null;
    videoId?: string | null;
    channelName: string;
    channelVerified?: boolean;
    nonce: number;
  } | null;
  onExternalChannelConsumed?: () => void;
}

const RECENT_SEARCHES_KEY = 'grove_yt_recent_searches';
const STREAM_QUALITY_KEY = 'grove_yt_stream_quality';
const ALLOWED_YT_QUALITIES = ['4320p', '2160p', '1440p', '1080p', '720p', '480p', '360p', '240p', '144p'];

function loadSavedStreamQuality(fallbackDefault: string): string {
  try {
    const saved = localStorage.getItem(STREAM_QUALITY_KEY);
    if (saved && ALLOWED_YT_QUALITIES.includes(saved)) return saved;
  } catch {
    // Ignore storage errors
  }
  if (fallbackDefault && ALLOWED_YT_QUALITIES.includes(fallbackDefault)) {
    return fallbackDefault === '2160p' || fallbackDefault === '1440p' ? '1080p' : fallbackDefault;
  }
  return '720p';
}

function loadRecentSearches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 8);
  } catch {
    return [];
  }
}

function saveRecentSearches(items: string[]): void {
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(items.slice(0, 8)));
  } catch {
    // Ignore private mode storage errors
  }
}

function mergeUniqueVideos(prev: YouTubeVideoItem[], incoming: YouTubeVideoItem[]): YouTubeVideoItem[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return prev;
  const seen = new Set(prev.map((v) => v.id));
  const next = [...prev];
  for (const item of incoming) {
    if (item && item.id && !seen.has(item.id)) {
      seen.add(item.id);
      next.push(item);
    }
  }
  return next;
}

export const YouTubeIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
  </svg>
);

export const YouTubeMusicIcon: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M12 1.25A10.75 10.75 0 1 0 12 22.75A10.75 10.75 0 1 0 12 1.25ZM12 5.25A6.75 6.75 0 1 0 12 18.75A6.75 6.75 0 1 0 12 5.25ZM12 6.55A5.45 5.45 0 1 0 12 17.45A5.45 5.45 0 1 0 12 6.55ZM10.1 8.85L15.65 12L10.1 15.15V8.85Z"
    />
  </svg>
);

export const YouTubeView: React.FC<YouTubeViewProps> = ({
  t,
  language,
  apiBase,
  defaultQuality,
  platformMode = 'youtube',
  isAuthenticated = false,
  isAdmin = false,
  authLoading = false,
  authToken = null,
  onOpenAuth,
  onOpenInDownloader,
  onPushBackOverlay,
  onPopBackOverlay,
  externalWatchRequest = null,
  onExternalWatchConsumed,
  externalChannelRequest = null,
  onExternalChannelConsumed,
}) => {
  const isMusicMode = platformMode === 'music';
  const prevPlatformModeRef = useRef<YouTubePlatformMode>(platformMode);
  const {
    currentTrack: activeMusicTrack,
    isPlaying: isMusicPlaying,
    playTrack: playMusicTrack,
    openExpanded: openMusicPlayerExpanded,
    togglePlayPause: toggleMusicPlayPause,
  } = useMusicPlayer();
  const [category, setCategory] = useState<CategoryId>('all');
  const [feedItems, setFeedItems] = useState<YouTubeVideoItem[]>([]);
  const [feedLoading, setFeedLoading] = useState(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [feedCursor, setFeedCursor] = useState<string | null>(null);
  const [feedHasMore, setFeedHasMore] = useState(false);
  const [feedLoadingMore, setFeedLoadingMore] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState<string | null>(null);
  const [searchFilter, setSearchFilter] = useState<SearchFilterId>('all');
  const [searchItems, setSearchItems] = useState<YouTubeVideoItem[]>([]);
  const [searchChannels, setSearchChannels] = useState<YouTubeChannelSummary[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchCursor, setSearchCursor] = useState<string | null>(null);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);

  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);

  const [watchingVideo, setWatchingVideo] = useState<YouTubeVideoItem | null>(null);
  const [watchDetails, setWatchDetails] = useState<YouTubeWatchDetails | null>(null);
  const [relatedVideos, setRelatedVideos] = useState<YouTubeVideoItem[]>([]);
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [relatedCursor, setRelatedCursor] = useState<string | null>(null);
  const [relatedHasMore, setRelatedHasMore] = useState(false);
  const [relatedLoadingMore, setRelatedLoadingMore] = useState(false);
  const [useYoutubeEmbed, setUseYoutubeEmbed] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [streamRetryNonce, setStreamRetryNonce] = useState(0);
  const [selectedStreamQuality, setSelectedStreamQuality] = useState<string>(() =>
    loadSavedStreamQuality(defaultQuality)
  );
  const [streamSrcQuality, setStreamSrcQuality] = useState<string>(() =>
    loadSavedStreamQuality(defaultQuality)
  );
  const [resolvedQualities, setResolvedQualities] = useState<string[] | null>(null);
  const [qualitiesLoading, setQualitiesLoading] = useState(false);
  const [qualitySwitchStartSec, setQualitySwitchStartSec] = useState<number>(0);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [isPlayerFullscreen, setIsPlayerFullscreen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Channel detail view state
  const [activeChannelSeed, setActiveChannelSeed] = useState<ChannelSeed | null>(null);
  const [channelTab, setChannelTab] = useState<ChannelTabId>('videos');
  const [channelInfo, setChannelInfo] = useState<YouTubeChannelInfo | null>(null);
  const [channelVideos, setChannelVideos] = useState<YouTubeVideoItem[]>([]);
  const [channelAlbums, setChannelAlbums] = useState<MusicReleaseItem[]>([]);
  const [selectedRelease, setSelectedRelease] = useState<MusicReleaseItem | null>(null);
  const [releaseTracks, setReleaseTracks] = useState<YouTubeVideoItem[]>([]);
  const [releaseLoading, setReleaseLoading] = useState(false);
  const [channelLoading, setChannelLoading] = useState(false);
  const [channelError, setChannelError] = useState<string | null>(null);
  const [channelCursor, setChannelCursor] = useState<string | null>(null);
  const [channelHasMore, setChannelHasMore] = useState(false);
  const [channelLoadingMore, setChannelLoadingMore] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);

  // Followed channels state (persisted in SQLite per user)
  const [followedChannels, setFollowedChannels] = useState<FollowedYouTubeChannel[]>([]);
  const [followedLoading, setFollowedLoading] = useState(false);
  const [followBusyIds, setFollowBusyIds] = useState<Record<string, boolean>>({});

  const [failedThumbs, setFailedThumbs] = useState<Record<string, boolean>>({});
  const [failedAvatars, setFailedAvatars] = useState<Record<string, boolean>>({});
  const [failedBanner, setFailedBanner] = useState(false);

  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const qualityMenuRef = useRef<HTMLDivElement | null>(null);
  const currentWatchPosRef = useRef<number>(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const suggestAbortRef = useRef<AbortController | null>(null);

  const feedReqSeqRef = useRef(0);
  const searchReqSeqRef = useRef(0);
  const channelReqSeqRef = useRef(0);
  const relatedReqSeqRef = useRef(0);
  const followedReqSeqRef = useRef(0);

  const feedLoadingMoreRef = useRef(false);
  const searchLoadingMoreRef = useRef(false);
  const channelLoadingMoreRef = useRef(false);
  const relatedLoadingMoreRef = useRef(false);

  const feedAutoPausedRef = useRef(false);
  const searchAutoPausedRef = useRef(false);
  const channelAutoPausedRef = useRef(false);
  const relatedAutoPausedRef = useRef(false);

  const feedItemsRef = useRef<YouTubeVideoItem[]>(feedItems);
  feedItemsRef.current = feedItems;
  const searchItemsRef = useRef<YouTubeVideoItem[]>(searchItems);
  searchItemsRef.current = searchItems;
  const channelVideosRef = useRef<YouTubeVideoItem[]>(channelVideos);
  channelVideosRef.current = channelVideos;
  const relatedVideosRef = useRef<YouTubeVideoItem[]>(relatedVideos);
  relatedVideosRef.current = relatedVideos;

  const feedOrSearchSentinelRef = useRef<HTMLDivElement | null>(null);
  const channelSentinelRef = useRef<HTMLDivElement | null>(null);
  const relatedSentinelRef = useRef<HTMLDivElement | null>(null);

  const followedChannelIds = useMemo(
    () => new Set(followedChannels.map((c) => c.channelId)),
    [followedChannels]
  );

  const categoriesList: Array<{ id: CategoryId; label: string }> = isMusicMode
    ? language === 'fa'
      ? [
          { id: 'all', label: t.youtubeCategories.all },
          { id: 'followed', label: t.youtubeFollowedTab },
          { id: 'persian', label: t.youtubeCategories.persian },
          { id: 'trending', label: t.youtubeCategories.trending },
          { id: 'pop', label: t.youtubeMusicCategories.pop },
          { id: 'hiphop', label: t.youtubeMusicCategories.hiphop },
          { id: 'electronic', label: t.youtubeMusicCategories.electronic },
          { id: 'rock', label: t.youtubeMusicCategories.rock },
          { id: 'lofi', label: t.youtubeMusicCategories.lofi },
          { id: 'classical', label: t.youtubeMusicCategories.classical },
        ]
      : [
          { id: 'all', label: t.youtubeCategories.all },
          { id: 'followed', label: t.youtubeFollowedTab },
          { id: 'trending', label: t.youtubeCategories.trending },
          { id: 'pop', label: t.youtubeMusicCategories.pop },
          { id: 'hiphop', label: t.youtubeMusicCategories.hiphop },
          { id: 'electronic', label: t.youtubeMusicCategories.electronic },
          { id: 'rock', label: t.youtubeMusicCategories.rock },
          { id: 'lofi', label: t.youtubeMusicCategories.lofi },
          { id: 'classical', label: t.youtubeMusicCategories.classical },
          { id: 'persian', label: t.youtubeCategories.persian },
        ]
    : language === 'fa'
      ? [
          { id: 'all', label: t.youtubeCategories.all },
          { id: 'followed', label: t.youtubeFollowedTab },
          { id: 'persian', label: t.youtubeCategories.persian },
          { id: 'trending', label: t.youtubeCategories.trending },
          { id: 'music', label: t.youtubeCategories.music },
          { id: 'tech', label: t.youtubeCategories.tech },
          { id: 'gaming', label: t.youtubeCategories.gaming },
          { id: 'news', label: t.youtubeCategories.news },
          { id: 'sports', label: t.youtubeCategories.sports },
          { id: 'learning', label: t.youtubeCategories.learning },
          { id: 'movies', label: t.youtubeCategories.movies },
        ]
      : [
          { id: 'all', label: t.youtubeCategories.all },
          { id: 'followed', label: t.youtubeFollowedTab },
          { id: 'trending', label: t.youtubeCategories.trending },
          { id: 'music', label: t.youtubeCategories.music },
          { id: 'gaming', label: t.youtubeCategories.gaming },
          { id: 'tech', label: t.youtubeCategories.tech },
          { id: 'news', label: t.youtubeCategories.news },
          { id: 'sports', label: t.youtubeCategories.sports },
          { id: 'learning', label: t.youtubeCategories.learning },
          { id: 'movies', label: t.youtubeCategories.movies },
          { id: 'persian', label: t.youtubeCategories.persian },
        ];

  const buildAuthHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = {
      'X-Requested-With': 'GroveSave',
    };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return headers;
  }, [authToken]);

  const fetchFollowedChannels = useCallback(async () => {
    const seq = ++followedReqSeqRef.current;
    if (!isAuthenticated) {
      setFollowedChannels([]);
      setFollowedLoading(false);
      return;
    }
    setFollowedLoading(true);
    try {
      const res = await fetch(
        `${apiBase}/api/youtube/channels/followed?mode=${encodeURIComponent(platformMode)}`,
        {
          credentials: 'include',
          headers: buildAuthHeaders(),
        }
      );
      if (seq !== followedReqSeqRef.current) return;
      if (!res.ok) return;
      const data = (await res.json()) as { channels?: FollowedYouTubeChannel[] };
      if (seq !== followedReqSeqRef.current) return;
      if (Array.isArray(data.channels)) {
        setFollowedChannels(data.channels);
      }
    } catch {
      // Ignore silent background load error
    } finally {
      if (seq === followedReqSeqRef.current) {
        setFollowedLoading(false);
      }
    }
  }, [apiBase, buildAuthHeaders, isAuthenticated, platformMode]);

  const fetchFeed = useCallback(
    async (cat: CategoryId, refresh = false) => {
      if (!isAuthenticated || cat === 'followed') {
        setFeedLoading(false);
        setFeedCursor(null);
        setFeedHasMore(false);
        return;
      }
      const seq = ++feedReqSeqRef.current;
      feedLoadingMoreRef.current = false;
      feedAutoPausedRef.current = false;
      setFeedLoadingMore(false);
      setFeedCursor(null);
      setFeedHasMore(false);
      setFeedLoading(true);
      setFeedError(null);
      const loadErrMsg = isMusicMode ? t.youtubeMusicLoadError : t.youtubeLoadError;
      try {
        const res = await fetch(
          `${apiBase}/api/youtube/feed?category=${encodeURIComponent(cat)}&mode=${encodeURIComponent(
            platformMode
          )}&hl=${encodeURIComponent(language)}${refresh ? '&refresh=1' : ''}`,
          {
            credentials: 'include',
            headers: buildAuthHeaders(),
          }
        );
        const data = (await res.json()) as {
          items?: YouTubeVideoItem[];
          nextCursor?: string | null;
          hasMore?: boolean;
          error?: string;
        };
        if (seq !== feedReqSeqRef.current) return;
        if (!res.ok) {
          throw new Error(data.error || loadErrMsg);
        }
        setFeedItems(Array.isArray(data.items) ? data.items : []);
        const nextCur = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
        setFeedCursor(nextCur);
        setFeedHasMore(Boolean(data.hasMore && nextCur));
      } catch {
        if (seq !== feedReqSeqRef.current) return;
        setFeedError(loadErrMsg);
      } finally {
        if (seq === feedReqSeqRef.current) {
          setFeedLoading(false);
        }
      }
    },
    [
      apiBase,
      buildAuthHeaders,
      isAuthenticated,
      isMusicMode,
      language,
      platformMode,
      t.youtubeLoadError,
      t.youtubeMusicLoadError,
    ]
  );

  const loadMoreFeed = useCallback(async (manual = false) => {
    if (!isAuthenticated || category === 'followed' || !feedCursor || !feedHasMore || feedLoadingMoreRef.current) {
      return;
    }
    if (!manual && feedAutoPausedRef.current) {
      return;
    }
    if (manual) {
      feedAutoPausedRef.current = false;
    }
    const seq = feedReqSeqRef.current;
    feedLoadingMoreRef.current = true;
    setFeedLoadingMore(true);
    try {
      const res = await fetch(
        `${apiBase}/api/youtube/feed?category=${encodeURIComponent(category)}&mode=${encodeURIComponent(
          platformMode
        )}&hl=${encodeURIComponent(language)}&cursor=${encodeURIComponent(feedCursor)}`,
        {
          credentials: 'include',
          headers: buildAuthHeaders(),
        }
      );
      if (!res.ok) {
        if (seq === feedReqSeqRef.current) {
          setFeedHasMore(false);
          setFeedCursor(null);
        }
        return;
      }
      const data = (await res.json()) as {
        items?: YouTubeVideoItem[];
        nextCursor?: string | null;
        hasMore?: boolean;
      };
      if (seq !== feedReqSeqRef.current) return;
      const incoming = Array.isArray(data.items) ? data.items : [];
      const existingIds = new Set(feedItemsRef.current.map((v) => v.id));
      const newUnique = incoming.filter((v) => v && v.id && !existingIds.has(v.id));
      if (newUnique.length > 0) {
        setFeedItems((prev) => mergeUniqueVideos(prev, newUnique));
      }
      const nextCur = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
      const hasNext = Boolean(data.hasMore && nextCur && newUnique.length > 0);
      setFeedCursor(hasNext ? nextCur : null);
      setFeedHasMore(hasNext);
    } catch {
      // Pause auto-observer on transient network error; user can retry via Load More button
      if (seq === feedReqSeqRef.current) {
        feedAutoPausedRef.current = true;
      }
    } finally {
      feedLoadingMoreRef.current = false;
      if (seq === feedReqSeqRef.current) {
        setFeedLoadingMore(false);
      }
    }
  }, [apiBase, buildAuthHeaders, category, feedCursor, feedHasMore, isAuthenticated, language, platformMode]);

  useEffect(() => {
    if (!isAuthenticated) {
      feedReqSeqRef.current += 1;
      searchReqSeqRef.current += 1;
      channelReqSeqRef.current += 1;
      relatedReqSeqRef.current += 1;
      feedLoadingMoreRef.current = false;
      searchLoadingMoreRef.current = false;
      channelLoadingMoreRef.current = false;
      relatedLoadingMoreRef.current = false;
      feedAutoPausedRef.current = false;
      searchAutoPausedRef.current = false;
      channelAutoPausedRef.current = false;
      relatedAutoPausedRef.current = false;
      setFeedItems([]);
      setFeedCursor(null);
      setFeedHasMore(false);
      setFeedLoadingMore(false);
      setSearchItems([]);
      setSearchChannels([]);
      setSearchCursor(null);
      setSearchHasMore(false);
      setSearchLoadingMore(false);
      setActiveQuery(null);
      setWatchingVideo(null);
      setRelatedVideos([]);
      setRelatedCursor(null);
      setRelatedHasMore(false);
      setRelatedLoadingMore(false);
      setActiveChannelSeed(null);
      setChannelInfo(null);
      setChannelVideos([]);
      setChannelCursor(null);
      setChannelHasMore(false);
      setChannelLoadingMore(false);
      setFollowedChannels([]);
      setFeedError(null);
      setSearchError(null);
      setChannelError(null);
      setFeedLoading(false);
      return;
    }
    void fetchFollowedChannels();
  }, [isAuthenticated, fetchFollowedChannels]);

  // Reset active browse/search state cleanly when switching between YouTube and YouTube Music
  useEffect(() => {
    if (prevPlatformModeRef.current === platformMode) return;
    prevPlatformModeRef.current = platformMode;
    feedReqSeqRef.current += 1;
    searchReqSeqRef.current += 1;
    channelReqSeqRef.current += 1;
    relatedReqSeqRef.current += 1;
    feedLoadingMoreRef.current = false;
    searchLoadingMoreRef.current = false;
    channelLoadingMoreRef.current = false;
    relatedLoadingMoreRef.current = false;
    feedAutoPausedRef.current = false;
    searchAutoPausedRef.current = false;
    channelAutoPausedRef.current = false;
    relatedAutoPausedRef.current = false;
    setActiveQuery(null);
    setSearchInput('');
    setSearchItems([]);
    setSearchChannels([]);
    setSearchCursor(null);
    setSearchHasMore(false);
    setSearchLoadingMore(false);
    setSearchError(null);
    setFeedItems([]);
    setFeedCursor(null);
    setFeedHasMore(false);
    setFeedLoadingMore(false);
    setFeedError(null);
    setWatchingVideo(null);
    setActiveChannelSeed(null);
    setFollowedChannels([]);
    setFollowBusyIds({});
    setDropdownOpen(false);
    setCategory('all');
    setSearchFilter('all');
  }, [platformMode]);

  useEffect(() => {
    if (!isAuthenticated) return;
    if ((isMusicMode && YOUTUBE_ONLY_CATEGORIES.has(category)) || (!isMusicMode && MUSIC_ONLY_CATEGORIES.has(category))) {
      return;
    }
    if (category === 'followed') {
      setFeedLoading(false);
      setFeedError(null);
      setFeedCursor(null);
      setFeedHasMore(false);
      void fetchFollowedChannels();
      return;
    }
    void fetchFeed(category, false);
  }, [category, fetchFeed, fetchFollowedChannels, isAuthenticated, isMusicMode]);

  const fetchChannelPage = useCallback(
    async (seed: ChannelSeed, tab: ChannelTabId) => {
      if (!isAuthenticated) return;
      const seq = ++channelReqSeqRef.current;
      channelLoadingMoreRef.current = false;
      channelAutoPausedRef.current = false;
      setChannelLoadingMore(false);
      setChannelCursor(null);
      setChannelHasMore(false);
      setChannelLoading(true);
      setChannelError(null);
      setFailedBanner(false);
      try {
        const params = new URLSearchParams();
        if (seed.channelId) params.set('channelId', seed.channelId);
        if (seed.videoId) params.set('videoId', seed.videoId);
        if (!seed.channelId && seed.channelName) params.set('q', seed.channelName);
        params.set('mode', isMusicMode ? 'music' : 'youtube');
        params.set('tab', tab);
        params.set('hl', language);

        const res = await fetch(`${apiBase}/api/youtube/channel?${params.toString()}`, {
          credentials: 'include',
          headers: buildAuthHeaders(),
        });
        const data = (await res.json()) as {
          channel?: YouTubeChannelInfo | null;
          videos?: YouTubeVideoItem[];
          albums?: MusicReleaseItem[];
          nextCursor?: string | null;
          hasMore?: boolean;
          error?: string;
        };
        if (seq !== channelReqSeqRef.current) return;
        if (!res.ok || !data.channel) {
          throw new Error(data.error || t.youtubeChannelLoadError);
        }
        setChannelInfo(data.channel);
        setChannelVideos(Array.isArray(data.videos) ? data.videos : []);
        if (Array.isArray(data.albums) && (tab === 'albums' || data.albums.length > 0)) {
          setChannelAlbums(data.albums);
        } else if (tab === 'albums') {
          setChannelAlbums([]);
        }
        const nextCur = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
        setChannelCursor(nextCur);
        setChannelHasMore(Boolean(data.hasMore && nextCur));
      } catch {
        if (seq !== channelReqSeqRef.current) return;
        setChannelError(t.youtubeChannelLoadError);
      } finally {
        if (seq === channelReqSeqRef.current) {
          setChannelLoading(false);
        }
      }
    },
    [apiBase, buildAuthHeaders, isAuthenticated, isMusicMode, language, t.youtubeChannelLoadError]
  );

  const loadMoreChannel = useCallback(async (manual = false) => {
    if (!isAuthenticated || !channelCursor || !channelHasMore || channelLoadingMoreRef.current) {
      return;
    }
    if (!manual && channelAutoPausedRef.current) {
      return;
    }
    if (manual) {
      channelAutoPausedRef.current = false;
    }
    const seq = channelReqSeqRef.current;
    channelLoadingMoreRef.current = true;
    setChannelLoadingMore(true);
    try {
      const res = await fetch(
        `${apiBase}/api/youtube/channel?mode=${isMusicMode ? 'music' : 'youtube'}&tab=${encodeURIComponent(
          channelTab
        )}&hl=${encodeURIComponent(language)}&cursor=${encodeURIComponent(channelCursor)}`,
        {
          credentials: 'include',
          headers: buildAuthHeaders(),
        }
      );
      if (!res.ok) {
        if (seq === channelReqSeqRef.current) {
          setChannelHasMore(false);
          setChannelCursor(null);
        }
        return;
      }
      const data = (await res.json()) as {
        videos?: YouTubeVideoItem[];
        nextCursor?: string | null;
        hasMore?: boolean;
      };
      if (seq !== channelReqSeqRef.current) return;
      const incoming = Array.isArray(data.videos) ? data.videos : [];
      const existingIds = new Set(channelVideosRef.current.map((v) => v.id));
      const newUnique = incoming.filter((v) => v && v.id && !existingIds.has(v.id));
      if (newUnique.length > 0) {
        setChannelVideos((prev) => mergeUniqueVideos(prev, newUnique));
      }
      const nextCur = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
      const hasNext = Boolean(data.hasMore && nextCur && newUnique.length > 0);
      setChannelCursor(hasNext ? nextCur : null);
      setChannelHasMore(hasNext);
    } catch {
      if (seq === channelReqSeqRef.current) {
        channelAutoPausedRef.current = true;
      }
    } finally {
      channelLoadingMoreRef.current = false;
      if (seq === channelReqSeqRef.current) {
        setChannelLoadingMore(false);
      }
    }
  }, [apiBase, buildAuthHeaders, channelCursor, channelHasMore, channelTab, isAuthenticated, isMusicMode, language]);

  const openChannelView = useCallback(
    (seed: ChannelSeed) => {
      if (!isAuthenticated) return;
      const wasInChannel = Boolean(activeChannelSeed);
      const nextSeed: ChannelSeed = {
        channelId: seed.channelId || null,
        videoId: seed.videoId || null,
        channelName: seed.channelName || 'YouTube',
        channelHandle: seed.channelHandle || null,
        channelAvatar: seed.channelAvatar || null,
        channelVerified: Boolean(seed.channelVerified),
        subscriberCountText: seed.subscriberCountText || null,
      };
      setWatchingVideo(null);
      setActiveChannelSeed(nextSeed);
      setChannelInfo(null);
      setChannelVideos([]);
      setChannelAlbums([]);
      setSelectedRelease(null);
      setReleaseTracks([]);
      setChannelCursor(null);
      setChannelHasMore(false);
      setChannelLoadingMore(false);
      const initialTab: ChannelTabId = isMusicMode ? 'songs' : 'videos';
      setChannelTab(initialTab);
      setDescExpanded(false);
      if (!wasInChannel) {
        onPushBackOverlay?.(() => {
          channelReqSeqRef.current += 1;
          channelLoadingMoreRef.current = false;
          setActiveChannelSeed(null);
          setChannelInfo(null);
          setChannelVideos([]);
          setChannelAlbums([]);
          setSelectedRelease(null);
          setReleaseTracks([]);
          setChannelCursor(null);
          setChannelHasMore(false);
          setChannelLoadingMore(false);
          setChannelError(null);
        });
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
      void fetchChannelPage(nextSeed, initialTab);
    },
    [activeChannelSeed, fetchChannelPage, isAuthenticated, isMusicMode, onPushBackOverlay]
  );

  const closeChannelView = useCallback(() => {
    channelReqSeqRef.current += 1;
    channelLoadingMoreRef.current = false;
    setActiveChannelSeed(null);
    setChannelInfo(null);
    setChannelVideos([]);
    setChannelAlbums([]);
    setSelectedRelease(null);
    setReleaseTracks([]);
    setChannelCursor(null);
    setChannelHasMore(false);
    setChannelLoadingMore(false);
    setChannelError(null);
    onPopBackOverlay?.();
  }, [onPopBackOverlay]);

  const openMusicRelease = useCallback(
    async (release: MusicReleaseItem) => {
      if (!isAuthenticated) return;
      setSelectedRelease(release);
      setReleaseTracks([]);
      setReleaseLoading(true);
      try {
        const res = await fetch(
          `${apiBase}/api/youtube/music-collection?browseId=${encodeURIComponent(
            release.id
          )}&hl=${encodeURIComponent(language)}`,
          {
            credentials: 'include',
            headers: buildAuthHeaders(),
          }
        );
        const data = (await res.json()) as { tracks?: YouTubeVideoItem[] };
        setReleaseTracks(Array.isArray(data.tracks) ? data.tracks : []);
      } catch {
        setReleaseTracks([]);
      } finally {
        setReleaseLoading(false);
      }
    },
    [apiBase, buildAuthHeaders, isAuthenticated, language]
  );

  const toggleFollowChannel = useCallback(
    async (target: {
      channelId: string;
      channelName: string;
      channelHandle?: string | null;
      channelAvatar?: string | null;
      channelVerified?: boolean;
      subscriberCountText?: string | null;
    }) => {
      if (!isAuthenticated || !target.channelId) return;
      const cid = target.channelId;
      const reqMode = platformMode;
      if (followBusyIds[cid]) return;

      const currentlyFollowed = followedChannelIds.has(cid);
      setFollowBusyIds((prev) => ({ ...prev, [cid]: true }));

      try {
        if (currentlyFollowed) {
          const res = await fetch(
            `${apiBase}/api/youtube/channels/follow/${encodeURIComponent(cid)}?mode=${encodeURIComponent(reqMode)}`,
            {
              method: 'DELETE',
              credentials: 'include',
              headers: buildAuthHeaders(),
            }
          );
          if (!res.ok) throw new Error('Unfollow failed');
          const data = (await res.json()) as { channels?: FollowedYouTubeChannel[] };
          if (prevPlatformModeRef.current === reqMode) {
            if (Array.isArray(data.channels)) {
              setFollowedChannels(data.channels);
            } else {
              setFollowedChannels((prev) => prev.filter((c) => c.channelId !== cid));
            }
            setChannelInfo((prev) => (prev && prev.channelId === cid ? { ...prev, isFollowed: false } : prev));
          }
        } else {
          const res = await fetch(`${apiBase}/api/youtube/channels/follow`, {
            method: 'POST',
            credentials: 'include',
            headers: {
              ...buildAuthHeaders(),
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              mode: reqMode,
              channelId: cid,
              channelName: target.channelName,
              channelHandle: target.channelHandle || null,
              channelAvatar: target.channelAvatar || null,
              channelVerified: Boolean(target.channelVerified),
              subscriberCountText: target.subscriberCountText || null,
            }),
          });
          if (!res.ok) throw new Error('Follow failed');
          const data = (await res.json()) as { channels?: FollowedYouTubeChannel[] };
          if (prevPlatformModeRef.current === reqMode) {
            if (Array.isArray(data.channels)) {
              setFollowedChannels(data.channels);
            }
            setChannelInfo((prev) => (prev && prev.channelId === cid ? { ...prev, isFollowed: true } : prev));
          }
        }
      } catch {
        // Refresh from server to stay consistent
        void fetchFollowedChannels();
      } finally {
        setFollowBusyIds((prev) => {
          const next = { ...prev };
          delete next[cid];
          return next;
        });
      }
    },
    [apiBase, buildAuthHeaders, fetchFollowedChannels, followBusyIds, followedChannelIds, isAuthenticated, platformMode]
  );

  const executeSearch = useCallback(
    async (rawQuery: string, filter: SearchFilterId = 'all') => {
      if (!isAuthenticated) return;
      const q = rawQuery.trim();
      if (!q) {
        searchReqSeqRef.current += 1;
        searchLoadingMoreRef.current = false;
        searchAutoPausedRef.current = false;
        setActiveQuery(null);
        setSearchChannels([]);
        setSearchCursor(null);
        setSearchHasMore(false);
        setSearchLoadingMore(false);
        return;
      }
      const seq = ++searchReqSeqRef.current;
      searchLoadingMoreRef.current = false;
      searchAutoPausedRef.current = false;
      setSearchLoadingMore(false);
      setSearchCursor(null);
      setSearchHasMore(false);
      setSearchInput(q);
      setActiveQuery(q);
      setSearchFilter(filter);
      setDropdownOpen(false);
      setHighlightedIdx(-1);
      setWatchingVideo(null);
      setActiveChannelSeed(null);

      setRecentSearches((prev) => {
        const next = [q, ...prev.filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(0, 8);
        saveRecentSearches(next);
        return next;
      });

      setSearchLoading(true);
      setSearchError(null);
      const searchErrMsg = isMusicMode ? t.youtubeMusicLoadError : t.youtubeLoadError;
      try {
        const res = await fetch(
          `${apiBase}/api/youtube/search?q=${encodeURIComponent(q)}&filter=${encodeURIComponent(
            filter
          )}&mode=${encodeURIComponent(platformMode)}&hl=${encodeURIComponent(language)}`,
          {
            credentials: 'include',
            headers: buildAuthHeaders(),
          }
        );
        const data = (await res.json()) as {
          items?: YouTubeVideoItem[];
          channels?: YouTubeChannelSummary[];
          nextCursor?: string | null;
          hasMore?: boolean;
          error?: string;
        };
        if (seq !== searchReqSeqRef.current) return;
        if (!res.ok) {
          throw new Error(data.error || searchErrMsg);
        }
        setSearchItems(Array.isArray(data.items) ? data.items : []);
        setSearchChannels(Array.isArray(data.channels) ? data.channels : []);
        const nextCur = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
        setSearchCursor(nextCur);
        setSearchHasMore(Boolean(data.hasMore && nextCur));
      } catch {
        if (seq !== searchReqSeqRef.current) return;
        setSearchError(searchErrMsg);
      } finally {
        if (seq === searchReqSeqRef.current) {
          setSearchLoading(false);
        }
      }
    },
    [
      apiBase,
      buildAuthHeaders,
      isAuthenticated,
      isMusicMode,
      language,
      platformMode,
      t.youtubeLoadError,
      t.youtubeMusicLoadError,
    ]
  );

  const loadMoreSearch = useCallback(async (manual = false) => {
    if (!isAuthenticated || !activeQuery || !searchCursor || !searchHasMore || searchLoadingMoreRef.current) {
      return;
    }
    if (!manual && searchAutoPausedRef.current) {
      return;
    }
    if (manual) {
      searchAutoPausedRef.current = false;
    }
    const seq = searchReqSeqRef.current;
    searchLoadingMoreRef.current = true;
    setSearchLoadingMore(true);
    try {
      const res = await fetch(
        `${apiBase}/api/youtube/search?q=${encodeURIComponent(activeQuery)}&filter=${encodeURIComponent(
          searchFilter
        )}&mode=${encodeURIComponent(platformMode)}&hl=${encodeURIComponent(language)}&cursor=${encodeURIComponent(
          searchCursor
        )}`,
        {
          credentials: 'include',
          headers: buildAuthHeaders(),
        }
      );
      if (!res.ok) {
        if (seq === searchReqSeqRef.current) {
          setSearchHasMore(false);
          setSearchCursor(null);
        }
        return;
      }
      const data = (await res.json()) as {
        items?: YouTubeVideoItem[];
        nextCursor?: string | null;
        hasMore?: boolean;
      };
      if (seq !== searchReqSeqRef.current) return;
      const incoming = Array.isArray(data.items) ? data.items : [];
      const existingIds = new Set(searchItemsRef.current.map((v) => v.id));
      const newUnique = incoming.filter((v) => v && v.id && !existingIds.has(v.id));
      if (newUnique.length > 0) {
        setSearchItems((prev) => mergeUniqueVideos(prev, newUnique));
      }
      const nextCur = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
      const hasNext = Boolean(data.hasMore && nextCur && newUnique.length > 0);
      setSearchCursor(hasNext ? nextCur : null);
      setSearchHasMore(hasNext);
    } catch {
      if (seq === searchReqSeqRef.current) {
        searchAutoPausedRef.current = true;
      }
    } finally {
      searchLoadingMoreRef.current = false;
      if (seq === searchReqSeqRef.current) {
        setSearchLoadingMore(false);
      }
    }
  }, [
    activeQuery,
    apiBase,
    buildAuthHeaders,
    isAuthenticated,
    language,
    platformMode,
    searchCursor,
    searchFilter,
    searchHasMore,
  ]);

  // Live autocomplete suggestions
  useEffect(() => {
    const q = searchInput.trim();
    if (!isAuthenticated || !dropdownOpen || !q) {
      setSuggestions([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      suggestAbortRef.current?.abort();
      const ctrl = new AbortController();
      suggestAbortRef.current = ctrl;
      try {
        const res = await fetch(
          `${apiBase}/api/youtube/suggest?q=${encodeURIComponent(q)}&hl=${encodeURIComponent(language)}`,
          {
            signal: ctrl.signal,
            credentials: 'include',
            headers: buildAuthHeaders(),
          }
        );
        if (!res.ok) return;
        const data = (await res.json()) as { suggestions?: string[] };
        if (!ctrl.signal.aborted && Array.isArray(data.suggestions)) {
          setSuggestions(data.suggestions);
          setHighlightedIdx(-1);
        }
      } catch {
        // Ignore abort/network errors on live autocomplete
      }
    }, 180);

    return () => {
      window.clearTimeout(timer);
    };
  }, [searchInput, dropdownOpen, apiBase, language, isAuthenticated, buildAuthHeaders]);

  // Close autocomplete & quality menus on outside click
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
      if (qualityMenuRef.current && !qualityMenuRef.current.contains(e.target as Node)) {
        setQualityMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  // Load related videos + rich watch details + real available qualities when watching a video
  useEffect(() => {
    if (!isAuthenticated || !watchingVideo) {
      relatedReqSeqRef.current += 1;
      relatedLoadingMoreRef.current = false;
      relatedAutoPausedRef.current = false;
      setWatchDetails(null);
      setResolvedQualities(null);
      setQualitiesLoading(false);
      setRelatedVideos([]);
      setRelatedCursor(null);
      setRelatedHasMore(false);
      setRelatedLoadingMore(false);
      setIsPlayerFullscreen(false);
      return;
    }
    let cancelled = false;
    const seq = ++relatedReqSeqRef.current;
    relatedLoadingMoreRef.current = false;
    relatedAutoPausedRef.current = false;
    setRelatedLoadingMore(false);
    setRelatedCursor(null);
    setRelatedHasMore(false);
    setRelatedLoading(true);
    setWatchDetails(null);
    setResolvedQualities(null);
    setQualitiesLoading(true);
    setStreamSrcQuality(loadSavedStreamQuality(defaultQuality));
    setStreamError(null);
    setUseYoutubeEmbed(false);
    setStreamRetryNonce(0);
    setQualitySwitchStartSec(0);
    setQualityMenuOpen(false);
    setIsPlayerFullscreen(false);
    currentWatchPosRef.current = 0;

    let hasQualitiesFromRelated = false;

    fetch(
      `${apiBase}/api/youtube/related?videoId=${encodeURIComponent(watchingVideo.id)}&hl=${encodeURIComponent(language)}`,
      {
        credentials: 'include',
        headers: buildAuthHeaders(),
      }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            items?: YouTubeVideoItem[];
            details?: YouTubeWatchDetails | null;
            nextCursor?: string | null;
            hasMore?: boolean;
          } | null
        ) => {
          if (cancelled || seq !== relatedReqSeqRef.current || !data) return;
          if (Array.isArray(data.items)) setRelatedVideos(data.items);
          if (data.details) {
            setWatchDetails(data.details);
            const fromRelated = Array.isArray(data.details.availableQualities)
              ? data.details.availableQualities.filter((q) => ALLOWED_YT_QUALITIES.includes(q))
              : [];
            if (fromRelated.length > 0) {
              hasQualitiesFromRelated = true;
              setResolvedQualities(fromRelated);
              setQualitiesLoading(false);
            }
          }
          const nextCur = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
          setRelatedCursor(nextCur);
          setRelatedHasMore(Boolean(data.hasMore && nextCur));
        }
      )
      .catch(() => {})
      .finally(() => {
        if (!cancelled && seq === relatedReqSeqRef.current) setRelatedLoading(false);
      });

    fetch(
      `${apiBase}/api/youtube/qualities?videoId=${encodeURIComponent(watchingVideo.id)}`,
      {
        credentials: 'include',
        headers: buildAuthHeaders(),
      }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { availableQualities?: string[] } | null) => {
        if (cancelled || seq !== relatedReqSeqRef.current) return;
        const real = Array.isArray(data?.availableQualities)
          ? data.availableQualities.filter((q) => ALLOWED_YT_QUALITIES.includes(q))
          : [];
        if (real.length > 0) {
          setResolvedQualities(real);
        } else if (!hasQualitiesFromRelated) {
          setResolvedQualities([]);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled && seq === relatedReqSeqRef.current) setQualitiesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [watchingVideo?.id, apiBase, language, isAuthenticated, buildAuthHeaders, defaultQuality]);

  const loadMoreRelated = useCallback(async (manual = false) => {
    if (!isAuthenticated || !watchingVideo || !relatedCursor || !relatedHasMore || relatedLoadingMoreRef.current) {
      return;
    }
    if (!manual && relatedAutoPausedRef.current) {
      return;
    }
    if (manual) {
      relatedAutoPausedRef.current = false;
    }
    const seq = relatedReqSeqRef.current;
    relatedLoadingMoreRef.current = true;
    setRelatedLoadingMore(true);
    try {
      const res = await fetch(
        `${apiBase}/api/youtube/related?videoId=${encodeURIComponent(watchingVideo.id)}&hl=${encodeURIComponent(
          language
        )}&cursor=${encodeURIComponent(relatedCursor)}`,
        {
          credentials: 'include',
          headers: buildAuthHeaders(),
        }
      );
      if (!res.ok) {
        if (seq === relatedReqSeqRef.current) {
          setRelatedHasMore(false);
          setRelatedCursor(null);
        }
        return;
      }
      const data = (await res.json()) as {
        items?: YouTubeVideoItem[];
        nextCursor?: string | null;
        hasMore?: boolean;
      };
      if (seq !== relatedReqSeqRef.current) return;
      const incoming = Array.isArray(data.items) ? data.items : [];
      const existingIds = new Set(relatedVideosRef.current.map((v) => v.id));
      const newUnique = incoming.filter((v) => v && v.id && !existingIds.has(v.id));
      if (newUnique.length > 0) {
        setRelatedVideos((prev) => mergeUniqueVideos(prev, newUnique));
      }
      const nextCur = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
      const hasNext = Boolean(data.hasMore && nextCur && newUnique.length > 0);
      setRelatedCursor(hasNext ? nextCur : null);
      setRelatedHasMore(hasNext);
    } catch {
      if (seq === relatedReqSeqRef.current) {
        relatedAutoPausedRef.current = true;
      }
    } finally {
      relatedLoadingMoreRef.current = false;
      if (seq === relatedReqSeqRef.current) {
        setRelatedLoadingMore(false);
      }
    }
  }, [apiBase, buildAuthHeaders, isAuthenticated, language, relatedCursor, relatedHasMore, watchingVideo]);

  const getDownloadUrlForVideo = useCallback(
    (video: YouTubeVideoItem) => {
      if (isMusicMode && video.id && !/music\.youtube\.com/i.test(video.url)) {
        return `https://music.youtube.com/watch?v=${video.id}`;
      }
      return video.url;
    },
    [isMusicMode]
  );

  const toMusicTrack = useCallback(
    (video: YouTubeVideoItem): MusicTrack => ({
      id: video.id,
      url: getDownloadUrlForVideo(video),
      title: video.title,
      artist: video.channelName || 'YouTube Music',
      artwork: video.thumbnail,
      durationSeconds: video.durationSeconds ?? parseDurationTextToSeconds(video.durationText),
      channelId: video.channelId ?? null,
      channelVerified: Boolean(video.channelVerified),
      youtubeId: video.id,
      source: isMusicMode ? 'youtube_music' : 'youtube',
    }),
    [getDownloadUrlForVideo, isMusicMode]
  );

  const openInlineVideoStage = useCallback(
    (video: YouTubeVideoItem) => {
      const wasWatching = Boolean(watchingVideo);
      const savedQ = loadSavedStreamQuality(defaultQuality);
      setSelectedStreamQuality(savedQ);
      setStreamSrcQuality(savedQ);
      setStreamError(null);
      setUseYoutubeEmbed(false);
      setStreamRetryNonce(0);
      setQualitySwitchStartSec(0);
      setQualityMenuOpen(false);
      currentWatchPosRef.current = 0;
      setWatchingVideo(video);
      if (!wasWatching) {
        onPushBackOverlay?.(() => setWatchingVideo(null));
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [defaultQuality, onPushBackOverlay, watchingVideo]
  );

  const openWatchVideo = (video: YouTubeVideoItem, queueSource?: YouTubeVideoItem[]) => {
    if (isMusicMode) {
      if (activeMusicTrack?.id === video.id) {
        openMusicPlayerExpanded();
        if (!isMusicPlaying) {
          toggleMusicPlayPause();
        }
        return;
      }
      const list =
        queueSource && queueSource.length > 0
          ? queueSource
          : activeChannelSeed
            ? channelVideos
            : activeQuery
              ? searchItems
              : feedItems;
      const queueTracks = list.filter((v) => !v.isLive).map(toMusicTrack);
      playMusicTrack(toMusicTrack(video), queueTracks, { expand: true });
      return;
    }
    openInlineVideoStage(video);
  };

  useEffect(() => {
    if (!externalWatchRequest) return;
    openInlineVideoStage(externalWatchRequest.video);
    onExternalWatchConsumed?.();
  }, [externalWatchRequest, onExternalWatchConsumed, openInlineVideoStage]);

  useEffect(() => {
    if (!externalChannelRequest || !isAuthenticated) return;
    openChannelView({
      channelId: externalChannelRequest.channelId ?? null,
      videoId: externalChannelRequest.videoId ?? null,
      channelName: externalChannelRequest.channelName,
      channelVerified: Boolean(externalChannelRequest.channelVerified),
    });
    onExternalChannelConsumed?.();
  }, [externalChannelRequest, isAuthenticated, onExternalChannelConsumed, openChannelView]);

  const closeWatchVideo = () => {
    setWatchingVideo(null);
    onPopBackOverlay?.();
  };

  const handleBackToHome = () => {
    searchReqSeqRef.current += 1;
    searchLoadingMoreRef.current = false;
    searchAutoPausedRef.current = false;
    setActiveQuery(null);
    setSearchChannels([]);
    setSearchCursor(null);
    setSearchHasMore(false);
    setSearchLoadingMore(false);
    setSearchInput('');
    setSearchError(null);
    setDropdownOpen(false);
    if (watchingVideo) {
      closeWatchVideo();
    }
    if (activeChannelSeed) {
      closeChannelView();
    }
  };

  const handleCopyVideoLink = async (video: YouTubeVideoItem) => {
    try {
      await navigator.clipboard.writeText(video.url);
      setCopiedId(video.id);
      window.setTimeout(() => setCopiedId((curr) => (curr === video.id ? null : curr)), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const dropdownItems = searchInput.trim() ? suggestions : recentSearches;
  const showingRecent = !searchInput.trim() && recentSearches.length > 0;

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!dropdownOpen || dropdownItems.length === 0) {
      if (e.key === 'Escape') {
        setDropdownOpen(false);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev + 1 < dropdownItems.length ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev > 0 ? prev - 1 : dropdownItems.length - 1));
    } else if (e.key === 'Enter' && highlightedIdx >= 0 && dropdownItems[highlightedIdx]) {
      e.preventDefault();
      void executeSearch(dropdownItems[highlightedIdx], searchFilter);
    } else if (e.key === 'Escape') {
      setDropdownOpen(false);
    }
  };

  const displayedItems = activeQuery ? searchItems : feedItems;
  const isLoading = activeQuery ? searchLoading : feedLoading;
  const currentError = activeQuery ? searchError : feedError;
  const currentHasMore = activeQuery ? searchHasMore : feedHasMore;
  const currentLoadingMore = activeQuery ? searchLoadingMore : feedLoadingMore;

  // Automatic infinite scroll observer for Feed & Search grid
  useEffect(() => {
    if (
      !isAuthenticated ||
      watchingVideo ||
      activeChannelSeed ||
      (!activeQuery && category === 'followed') ||
      isLoading ||
      currentLoadingMore ||
      displayedItems.length === 0 ||
      !currentHasMore
    ) {
      return;
    }
    const el = feedOrSearchSentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    let observer: IntersectionObserver | null = null;
    const timer = window.setTimeout(() => {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            if (activeQuery) {
              void loadMoreSearch(false);
            } else {
              void loadMoreFeed(false);
            }
          }
        },
        { rootMargin: '220px 0px' }
      );
      observer.observe(el);
    }, 350);
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [
    isAuthenticated,
    watchingVideo,
    activeChannelSeed,
    activeQuery,
    category,
    isLoading,
    currentLoadingMore,
    displayedItems.length,
    currentHasMore,
    loadMoreFeed,
    loadMoreSearch,
  ]);

  // Automatic infinite scroll observer for Channel videos grid
  useEffect(() => {
    if (
      !isAuthenticated ||
      watchingVideo ||
      !activeChannelSeed ||
      channelLoading ||
      channelLoadingMore ||
      channelVideos.length === 0 ||
      !channelHasMore
    ) {
      return;
    }
    const el = channelSentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    let observer: IntersectionObserver | null = null;
    const timer = window.setTimeout(() => {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            void loadMoreChannel(false);
          }
        },
        { rootMargin: '220px 0px' }
      );
      observer.observe(el);
    }, 350);
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [
    isAuthenticated,
    watchingVideo,
    activeChannelSeed,
    channelLoading,
    channelLoadingMore,
    channelVideos.length,
    channelHasMore,
    loadMoreChannel,
  ]);

  // Automatic infinite scroll observer for Watch Next / Related videos list
  useEffect(() => {
    if (
      !isAuthenticated ||
      !watchingVideo ||
      relatedLoading ||
      relatedLoadingMore ||
      relatedVideos.length === 0 ||
      !relatedHasMore
    ) {
      return;
    }
    const el = relatedSentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    let observer: IntersectionObserver | null = null;
    const timer = window.setTimeout(() => {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            void loadMoreRelated(false);
          }
        },
        { rootMargin: '220px 0px' }
      );
      observer.observe(el);
    }, 350);
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [
    isAuthenticated,
    watchingVideo,
    relatedLoading,
    relatedLoadingMore,
    relatedVideos.length,
    relatedHasMore,
    loadMoreRelated,
  ]);

  const availableQualityOptions = useMemo(() => {
    if (resolvedQualities && resolvedQualities.length > 0) {
      return resolvedQualities.filter((q) => ALLOWED_YT_QUALITIES.includes(q));
    }
    const fromDetails = watchDetails?.availableQualities?.filter((q) => ALLOWED_YT_QUALITIES.includes(q));
    if (fromDetails && fromDetails.length > 0) {
      return fromDetails;
    }
    return [];
  }, [resolvedQualities, watchDetails?.availableQualities]);

  const effectiveStreamQuality = useMemo(() => {
    if (availableQualityOptions.length === 0) {
      return selectedStreamQuality;
    }
    if (availableQualityOptions.includes(selectedStreamQuality)) {
      return selectedStreamQuality;
    }
    const desiredH = parseInt(selectedStreamQuality, 10) || 720;
    const sorted = [...availableQualityOptions].sort((a, b) => (parseInt(b, 10) || 0) - (parseInt(a, 10) || 0));
    const lowerOrEqual = sorted.find((q) => (parseInt(q, 10) || 0) <= desiredH);
    return lowerOrEqual || sorted[sorted.length - 1] || '720p';
  }, [availableQualityOptions, selectedStreamQuality]);

  const handleSelectStreamQuality = useCallback(
    (nextQuality: string) => {
      if (!ALLOWED_YT_QUALITIES.includes(nextQuality)) return;
      setQualityMenuOpen(false);
      if (nextQuality === effectiveStreamQuality) {
        setSelectedStreamQuality(nextQuality);
        try {
          localStorage.setItem(STREAM_QUALITY_KEY, nextQuality);
        } catch {}
        return;
      }
      setStreamError(null);
      setQualitySwitchStartSec(Math.max(0, Math.floor(currentWatchPosRef.current)));
      setSelectedStreamQuality(nextQuality);
      setStreamSrcQuality(nextQuality);
      try {
        localStorage.setItem(STREAM_QUALITY_KEY, nextQuality);
      } catch {}
    },
    [effectiveStreamQuality]
  );

  const renderVideoGrid = (videos: YouTubeVideoItem[], hideChannelClick = false) => (
    <div
      className={
        isMusicMode
          ? 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-x-4 gap-y-6'
          : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-x-4 gap-y-7'
      }
    >
      {videos.map((video) => {
        const isCurrentMusicTrack = isMusicMode && activeMusicTrack?.id === video.id;
        return (
        <article
          key={video.id}
          onClick={() => openWatchVideo(video, videos)}
          className="group cursor-pointer flex flex-col"
        >
          {/* Thumbnail */}
          <div
            className={`relative ${
              isMusicMode ? 'aspect-square' : 'aspect-video'
            } w-full rounded-xl overflow-hidden bg-zinc-200 dark:bg-zinc-900 border ${
              isCurrentMusicTrack
                ? 'border-rose-500 ring-2 ring-rose-500/45 shadow-md shadow-rose-500/20'
                : 'border-black/8 dark:border-white/10'
            }`}
          >
            {!failedThumbs[video.id] ? (
              <img
                src={video.thumbnail}
                alt={video.title}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setFailedThumbs((prev) => ({ ...prev, [video.id]: true }))}
                className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-zinc-800 to-zinc-950 text-white/60">
                {isMusicMode ? (
                  <YouTubeMusicIcon className="w-8 h-8 text-rose-500/80" />
                ) : (
                  <YouTubeIcon className="w-7 h-7 text-red-500/80" />
                )}
              </div>
            )}

            {/* Subtle Hover Play Overlay or Active Track Indicator */}
            <div
              className={`absolute inset-0 transition-colors flex items-center justify-center pointer-events-none ${
                isCurrentMusicTrack
                  ? 'bg-black/35'
                  : 'bg-black/0 group-hover:bg-black/25'
              }`}
            >
              <span
                className={`w-11 h-11 rounded-full flex items-center justify-center transition-all duration-200 shadow-lg ${
                  isCurrentMusicTrack
                    ? 'bg-gradient-to-tr from-rose-600 to-red-500 text-white opacity-100 scale-100'
                    : 'bg-black/75 text-white opacity-0 group-hover:opacity-100 scale-90 group-hover:scale-100'
                }`}
              >
                {isCurrentMusicTrack && isMusicPlaying ? (
                  <YouTubeMusicIcon className="w-5 h-5" />
                ) : (
                  <Play className="w-5 h-5 fill-current ms-0.5" />
                )}
              </span>
            </div>

            {/* Quick Download Action Button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenInDownloader(getDownloadUrlForVideo(video));
              }}
              aria-label={t.youtubeDownloadBtn}
              title={t.youtubeDownloadBtn}
              className="absolute top-2 end-2 min-h-[34px] min-w-[34px] px-2 rounded-lg bg-black/70 hover:bg-red-600 text-white backdrop-blur-md flex items-center justify-center gap-1 text-[11px] font-semibold opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-all active:scale-95"
            >
              <ArrowDownToLine className="w-3.5 h-3.5" />
            </button>

            {/* Duration / Live / Shorts Indicator */}
            {(video.durationText || video.isLive || video.isShort) && (
              <span
                className={`absolute bottom-2 end-2 px-1.5 py-0.5 rounded-md text-[11px] font-semibold tabular-nums leading-none flex items-center gap-1 ${
                  video.isLive
                    ? 'bg-red-600 text-white'
                    : 'bg-black/80 text-white backdrop-blur-sm'
                }`}
              >
                {video.isLive ? (
                  t.youtubeLiveBadge
                ) : video.isShort ? (
                  t.youtubeShortsBadge
                ) : (
                  <>
                    <Clock className="w-2.5 h-2.5 opacity-80 hidden" />
                    <span>{video.durationText}</span>
                  </>
                )}
              </span>
            )}
          </div>

          {/* Card Details (Channel Avatar + Title + Unboxed Metadata) */}
          <div className="flex items-start gap-3 mt-3 px-0.5">
            {!hideChannelClick && (
              <button
                type="button"
                aria-label={`${t.youtubeOpenChannelLabel}: ${video.channelName}`}
                title={t.youtubeOpenChannelLabel}
                onClick={(e) => {
                  e.stopPropagation();
                  openChannelView({
                    channelId: video.channelId,
                    videoId: video.id,
                    channelName: video.channelName,
                    channelAvatar: video.channelAvatar,
                    channelVerified: video.channelVerified,
                  });
                }}
                className="shrink-0 mt-0.5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 transition-transform hover:scale-105 cursor-pointer"
              >
                {video.channelAvatar && !failedAvatars[`${video.id}::${video.channelAvatar}`] ? (
                  <img
                    src={video.channelAvatar}
                    alt={video.channelName}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setFailedAvatars((prev) => ({ ...prev, [`${video.id}::${video.channelAvatar}`]: true }))
                    }
                    className="w-9 h-9 rounded-full object-cover bg-zinc-200 dark:bg-zinc-800"
                  />
                ) : (
                  <div className="w-9 h-9 rounded-full bg-red-600/12 text-red-600 dark:text-red-400 text-xs font-bold flex items-center justify-center">
                    {(video.channelName || 'Y').charAt(0).toUpperCase()}
                  </div>
                )}
              </button>
            )}

            <div className="min-w-0 flex-1 space-y-1">
              <h3 className="text-sm font-semibold text-black dark:text-white line-clamp-2 leading-snug group-hover:text-red-600 dark:group-hover:text-red-400 transition-colors">
                {video.title}
              </h3>
              {!hideChannelClick && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openChannelView({
                      channelId: video.channelId,
                      videoId: video.id,
                      channelName: video.channelName,
                      channelAvatar: video.channelAvatar,
                      channelVerified: video.channelVerified,
                    });
                  }}
                  className="flex items-center gap-1 text-xs text-zinc-600 dark:text-zinc-400 hover:text-black dark:hover:text-white transition-colors truncate max-w-full text-start cursor-pointer"
                >
                  <span className="truncate hover:underline">{video.channelName}</span>
                  {video.channelVerified && (
                    <CheckCircle2 className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                  )}
                </button>
              )}
              {(video.viewCountText || video.publishedText) && (
                <div className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums truncate">
                  {video.viewCountText && <span className="truncate">{video.viewCountText}</span>}
                  {video.viewCountText && video.publishedText && <span aria-hidden="true">·</span>}
                  {video.publishedText && <span className="truncate">{video.publishedText}</span>}
                </div>
              )}
            </div>
          </div>
        </article>
        );
      })}
    </div>
  );

  const renderLoadMoreFooter = (
    loadingMore: boolean,
    hasMore: boolean,
    onLoadMore: () => void,
    sentinelRef: React.RefObject<HTMLDivElement | null>,
    compact = false
  ) => (
    <div className="pt-2 [overflow-anchor:none]">
      {loadingMore && (
        <div className="space-y-4 pt-2">
          {compact ? (
            <div className="space-y-3">
              {Array.from({ length: 3 }).map((_, idx) => (
                <div key={idx} className="flex gap-3 animate-pulse">
                  <div
                    className={`${
                      isMusicMode ? 'w-20 aspect-square' : 'w-40 aspect-video'
                    } rounded-xl bg-zinc-200 dark:bg-zinc-800 shrink-0`}
                  />
                  <div className="flex-1 space-y-2 py-1">
                    <div className="h-3.5 w-full rounded bg-zinc-200 dark:bg-zinc-800" />
                    <div className="h-3 w-2/3 rounded bg-zinc-200 dark:bg-zinc-800" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div
              className={
                isMusicMode
                  ? 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-x-4 gap-y-6'
                  : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-x-4 gap-y-6'
              }
            >
              {Array.from({ length: isMusicMode ? 5 : 4 }).map((_, idx) => (
                <div key={idx} className="space-y-3 animate-pulse">
                  <div
                    className={`${
                      isMusicMode ? 'aspect-square' : 'aspect-video'
                    } w-full rounded-xl bg-zinc-200 dark:bg-zinc-800/80`}
                  />
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-full bg-zinc-200 dark:bg-zinc-800/80 shrink-0" />
                    <div className="flex-1 space-y-2 py-0.5">
                      <div className="h-3.5 w-11/12 rounded bg-zinc-200 dark:bg-zinc-800/80" />
                      <div className="h-3 w-2/3 rounded bg-zinc-200 dark:bg-zinc-800/80" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center justify-center gap-2 py-2 text-xs font-medium text-zinc-500 dark:text-zinc-400">
            <LottieIcon animationData={LOTTIE_ANALYZING_ORBIT} className="w-5 h-5 text-red-500" />
            <span>{isMusicMode ? t.youtubeMusicLoadingMore : t.youtubeLoadingMore}</span>
          </div>
        </div>
      )}
      {!loadingMore && hasMore && (
        <div className="flex justify-center pt-4">
          <button
            type="button"
            onClick={onLoadMore}
            className="min-h-[40px] px-5 rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.06] hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-xs font-semibold text-black dark:text-white inline-flex items-center gap-2 active:scale-95 transition cursor-pointer"
          >
            <span>{isMusicMode ? t.youtubeMusicLoadMoreBtn : t.youtubeLoadMoreBtn}</span>
          </button>
        </div>
      )}
      <div ref={sentinelRef} className="h-1 w-full" aria-hidden="true" />
    </div>
  );

  if (!isAuthenticated) {
    if (authLoading) {
      return (
        <div className="max-w-xl mx-auto pb-28 pt-10 flex items-center justify-center">
          <div className="theme-surface w-full rounded-3xl border p-8 flex flex-col items-center justify-center gap-3">
            <LottieIcon animationData={LOTTIE_ANALYZING_ORBIT} className="w-9 h-9 text-red-500" />
          </div>
        </div>
      );
    }

    return (
      <div className="max-w-xl mx-auto pb-28 pt-6 sm:pt-12">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
          className="theme-surface neon-red-box rounded-3xl border p-7 sm:p-10 text-center space-y-5"
        >
          <div
            className={`mx-auto w-14 h-14 rounded-2xl text-white flex items-center justify-center ${
              isMusicMode
                ? 'bg-gradient-to-tr from-rose-600 to-red-500 shadow-[0_8px_24px_rgba(225,29,72,0.42)]'
                : 'bg-red-600 shadow-[0_8px_24px_rgba(220,38,38,0.38)]'
            }`}
          >
            {isMusicMode ? <YouTubeMusicIcon className="w-7 h-7" /> : <YouTubeIcon className="w-7 h-7" />}
          </div>

          <div className="space-y-2">
            <h1 className="text-lg sm:text-xl font-bold text-black dark:text-white tracking-tight">
              {t.youtubeAuthTitle}
            </h1>
            <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed max-w-md mx-auto">
              {t.youtubeAuthDesc}
            </p>
          </div>

          <div className="pt-1 flex justify-center">
            <button
              type="button"
              onClick={() => onOpenAuth?.()}
              className="min-h-[46px] px-6 rounded-full bg-gradient-to-b from-red-500 to-red-600 hover:from-red-500 hover:to-red-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_6px_20px_rgba(220,38,38,0.35),inset_0_1px_0_rgba(255,255,255,0.28)] active:scale-95 transition-all cursor-pointer"
            >
              <LogIn className="w-4 h-4 shrink-0" />
              <span>{t.youtubeAuthBtn}</span>
            </button>
          </div>
        </motion.div>
      </div>
    );
  }

  const activeWatchChannelId = watchDetails?.channelId || watchingVideo?.channelId || null;
  const activeWatchChannelFollowed = activeWatchChannelId
    ? followedChannelIds.has(activeWatchChannelId)
    : false;
  const currentChannelId = channelInfo?.channelId || activeChannelSeed?.channelId || null;
  const currentChannelFollowed = currentChannelId
    ? followedChannelIds.has(currentChannelId) || Boolean(channelInfo?.isFollowed)
    : false;

  return (
    <div className="max-w-7xl mx-auto pb-28 space-y-5">
      {/* Top YouTube Search & Brand Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={handleBackToHome}
            className="min-h-[44px] px-2 -ms-2 rounded-xl flex items-center gap-2.5 text-black dark:text-white hover:bg-black/5 dark:hover:bg-white/10 transition active:scale-[0.98] whitespace-nowrap shrink-0"
          >
            <span
              className={`w-8 h-8 rounded-xl text-white flex items-center justify-center shrink-0 ${
                isMusicMode
                  ? 'bg-gradient-to-tr from-rose-600 to-red-500 shadow-sm shadow-rose-600/35'
                  : 'bg-red-600 shadow-sm shadow-red-600/30'
              }`}
            >
              {isMusicMode ? <YouTubeMusicIcon className="w-4 h-4" /> : <YouTubeIcon className="w-4 h-4" />}
            </span>
            <span className="text-lg font-bold tracking-tight">
              {isMusicMode ? t.tabYoutubeMusicLabel : 'YouTube'}
            </span>
          </button>

          {!activeQuery && !watchingVideo && !activeChannelSeed && category !== 'followed' && (
            <button
              type="button"
              onClick={() => void fetchFeed(category, true)}
              disabled={feedLoading}
              aria-label={t.youtubeRefreshFeed}
              title={t.youtubeRefreshFeed}
              className="sm:hidden min-h-[44px] min-w-[44px] rounded-xl border border-black/10 dark:border-white/12 bg-black/[0.03] dark:bg-white/[0.05] text-black dark:text-white flex items-center justify-center hover:bg-black/[0.07] dark:hover:bg-white/[0.1] active:scale-95 transition disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${feedLoading ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>

        {/* Search Input with Live Autocomplete */}
        <div ref={searchBoxRef} className="relative flex-1 min-w-0">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void executeSearch(searchInput, searchFilter);
            }}
            className="relative flex items-center rounded-2xl backdrop-blur-2xl backdrop-saturate-150 bg-white/70 dark:bg-white/[0.06] border border-black/12 dark:border-white/15 focus-within:border-red-500/60 dark:focus-within:border-red-500/60 shadow-sm transition-colors"
          >
            <Search className="w-4 h-4 text-zinc-400 ms-3.5 shrink-0 pointer-events-none" />
            <input
              ref={inputRef}
              type="search"
              value={searchInput}
              onFocus={() => setDropdownOpen(true)}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setDropdownOpen(true);
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder={isMusicMode ? t.youtubeMusicSearchPlaceholder : t.youtubeSearchPlaceholder}
              aria-label={isMusicMode ? t.youtubeMusicSearchPlaceholder : t.youtubeSearchPlaceholder}
              className="flex-1 min-w-0 min-h-[44px] px-3 bg-transparent text-sm sm:text-base text-black dark:text-white placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  inputRef.current?.focus();
                }}
                aria-label={t.clear}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-zinc-500 hover:text-black dark:hover:text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <button
              type="submit"
              disabled={!searchInput.trim()}
              aria-label={t.youtubeSearchBtn}
              className="min-h-[38px] m-1 px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold flex items-center gap-1.5 hover:opacity-90 active:scale-95 transition disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Search className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t.youtubeSearchBtn}</span>
            </button>
          </form>

          {/* Autocomplete / Recent Searches Dropdown */}
          <AnimatePresence>
            {dropdownOpen && dropdownItems.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 4 }}
                transition={{ duration: 0.14 }}
                className="absolute left-0 right-0 top-full mt-1.5 z-30 rounded-2xl backdrop-blur-2xl bg-white/95 dark:bg-zinc-950/95 border border-black/12 dark:border-white/15 shadow-xl overflow-hidden py-1.5"
              >
                {showingRecent && (
                  <div className="px-3.5 py-1.5 flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    <span>{t.youtubeRecentSearches}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setRecentSearches([]);
                        saveRecentSearches([]);
                      }}
                      className="hover:text-black dark:hover:text-white transition"
                    >
                      {t.youtubeClearRecentSearches}
                    </button>
                  </div>
                )}
                {dropdownItems.map((item, idx) => (
                  <button
                    key={`${item}-${idx}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      void executeSearch(item, searchFilter);
                    }}
                    className={`w-full min-h-[42px] px-3.5 flex items-center gap-3 text-start text-sm transition ${
                      highlightedIdx === idx
                        ? 'bg-black/8 dark:bg-white/12 text-black dark:text-white'
                        : 'text-zinc-800 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/[0.07]'
                    }`}
                  >
                    {showingRecent ? (
                      <History className="w-4 h-4 text-zinc-400 shrink-0" />
                    ) : (
                      <Search className="w-4 h-4 text-zinc-400 shrink-0" />
                    )}
                    <span className="truncate flex-1">{item}</span>
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Desktop Refresh / Back to Feed button */}
        <div className="hidden sm:flex items-center gap-2 shrink-0">
          {activeQuery || watchingVideo || activeChannelSeed ? (
            <button
              type="button"
              onClick={handleBackToHome}
              className="min-h-[44px] px-3.5 rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.03] dark:bg-white/[0.05] text-black dark:text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-black/[0.07] dark:hover:bg-white/[0.1] active:scale-95 transition whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{t.youtubeBackHome}</span>
            </button>
          ) : category !== 'followed' ? (
            <button
              type="button"
              onClick={() => void fetchFeed(category, true)}
              disabled={feedLoading}
              aria-label={t.youtubeRefreshFeed}
              title={t.youtubeRefreshFeed}
              className="min-h-[44px] px-3.5 rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.03] dark:bg-white/[0.05] text-black dark:text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-black/[0.07] dark:hover:bg-white/[0.1] active:scale-95 transition disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${feedLoading ? 'animate-spin' : ''}`} />
              <span>{t.youtubeRefreshFeed}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Inline Video Watch Stage */}
      {watchingVideo ? (
        <motion.div
          key={`watch-${watchingVideo.id}`}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          transformTemplate={isPlayerFullscreen ? () => 'none' : undefined}
          style={isPlayerFullscreen ? { transform: 'none' } : undefined}
          className="space-y-5"
        >
          <div className="flex items-center justify-between gap-2 min-w-0">
            <button
              type="button"
              onClick={closeWatchVideo}
              className="min-h-[40px] max-w-[54vw] sm:max-w-[300px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.03] dark:bg-white/[0.05] backdrop-blur-md text-black dark:text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-black/[0.07] dark:hover:bg-white/[0.1] active:scale-95 transition min-w-0 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span className="truncate">
                {activeChannelSeed ? activeChannelSeed.channelName : activeQuery ? t.youtubeResultsFor : t.youtubeBackHome}
              </span>
            </button>

            <div className="flex items-center gap-2 shrink-0 justify-end">
              {!watchingVideo.isLive && (
                <button
                  type="button"
                  onClick={() => {
                    const startPos = Math.max(0, Math.floor(currentWatchPosRef.current));
                    const track = toMusicTrack(watchingVideo);
                    const queueTracks = [track, ...relatedVideos.filter((v) => !v.isLive).map(toMusicTrack)];
                    setWatchingVideo(null);
                    onPopBackOverlay?.();
                    playMusicTrack(track, queueTracks, { expand: true, startSeconds: startPos });
                  }}
                  className="min-h-[40px] px-3 rounded-xl border border-rose-500/30 bg-rose-500/10 backdrop-blur-md text-rose-600 dark:text-rose-400 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-rose-500/20 active:scale-95 transition whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <YouTubeMusicIcon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{t.musicListenAudio}</span>
                </button>
              )}

              {/* Split Glassmorphic Download + Compact Copy Link Button */}
              <div
                className={`inline-flex items-stretch rounded-xl overflow-hidden backdrop-blur-xl ring-1 ring-inset ring-white/25 transition-shadow shrink-0 ${
                  isMusicMode
                    ? 'bg-gradient-to-b from-rose-500 to-rose-600 shadow-[0_6px_20px_rgba(225,29,72,0.32),inset_0_1px_0_rgba(255,255,255,0.28)]'
                    : 'bg-gradient-to-b from-red-500 to-red-600 shadow-[0_6px_20px_rgba(220,38,38,0.32),inset_0_1px_0_rgba(255,255,255,0.28)]'
                }`}
              >
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => onOpenInDownloader(getDownloadUrlForVideo(watchingVideo))}
                  className="min-h-[40px] ps-3.5 pe-3 text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-white/10 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <ArrowDownToLine className="w-4 h-4 shrink-0" />
                  <span>{t.youtubeDownloadBtn}</span>
                </motion.button>

                <span aria-hidden="true" className="w-px my-2 bg-white/25 shrink-0" />

                <motion.button
                  type="button"
                  whileTap={{ scale: 0.9 }}
                  onClick={() => void handleCopyVideoLink(watchingVideo)}
                  aria-label={copiedId === watchingVideo.id ? t.linkCopied : t.youtubeCopyLinkBtn}
                  title={copiedId === watchingVideo.id ? t.linkCopied : t.youtubeCopyLinkBtn}
                  className={`min-h-[40px] min-w-[40px] px-2.5 text-white inline-flex items-center justify-center transition-colors cursor-pointer ${
                    copiedId === watchingVideo.id
                      ? 'bg-emerald-500/85'
                      : 'bg-black/15 hover:bg-black/25'
                  }`}
                >
                  <AnimatePresence mode="wait" initial={false}>
                    {copiedId === watchingVideo.id ? (
                      <motion.span
                        key="copied"
                        initial={{ scale: 0.5, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0.5, opacity: 0 }}
                        transition={{ type: 'spring', stiffness: 520, damping: 26 }}
                        className="inline-flex"
                      >
                        <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                      </motion.span>
                    ) : (
                      <motion.span
                        key="copy"
                        initial={{ scale: 0.8, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0.8, opacity: 0 }}
                        transition={{ duration: 0.14 }}
                        className="inline-flex"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </motion.span>
                    )}
                  </AnimatePresence>
                </motion.button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Main Player + Info */}
            <div className="lg:col-span-8 space-y-4">
              <div
                className={
                  isPlayerFullscreen
                    ? 'relative z-[9999] bg-black'
                    : 'relative z-10 rounded-2xl overflow-hidden bg-black border border-black/15 dark:border-white/15 shadow-lg'
                }
              >
                {useYoutubeEmbed ? (
                  <iframe
                    key={`yt-embed-${watchingVideo.id}`}
                    src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(watchingVideo.id)}?autoplay=1&rel=0`}
                    title={watchDetails?.title || watchingVideo.title}
                    allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                    allowFullScreen
                    className={
                      watchingVideo.isShort
                        ? 'w-full max-w-[360px] mx-auto aspect-[9/16] max-h-[72vh] bg-black border-0 block'
                        : 'w-full aspect-video bg-black border-0 block'
                    }
                  />
                ) : (
                  <CustomVideoPlayer
                    key={`yt-stream-${watchingVideo.id}-${streamRetryNonce}`}
                    src={`${apiBase}/api/media/stream?url=${encodeURIComponent(
                      watchingVideo.url
                    )}&quality=${encodeURIComponent(streamSrcQuality)}${
                      streamRetryNonce > 0 ? `&_r=${streamRetryNonce}` : ''
                    }`}
                    poster={watchingVideo.thumbnail}
                    title={watchDetails?.title || watchingVideo.title}
                    durationSeconds={
                      watchingVideo.isLive
                        ? null
                        : (watchDetails?.durationSeconds ??
                          watchingVideo.durationSeconds ??
                          parseDurationTextToSeconds(watchingVideo.durationText))
                    }
                    initialStartSeconds={qualitySwitchStartSec}
                    isVertical={watchingVideo.isShort}
                    qualityOptions={availableQualityOptions}
                    qualitiesLoading={qualitiesLoading}
                    selectedQuality={effectiveStreamQuality}
                    onQualityChange={handleSelectStreamQuality}
                    qualityLabel={t.youtubeQualityLabel}
                    qualitySubLabels={t.qualityLabels}
                    apiBase={apiBase}
                    mediaUrl={watchingVideo.url}
                    onLoadedData={() => setStreamError(null)}
                    onCanPlay={() => setStreamError(null)}
                    onError={async () => {
                      let detail = '';
                      try {
                        const probeUrl = `${apiBase}/api/media/stream?url=${encodeURIComponent(
                          watchingVideo.url
                        )}&quality=${encodeURIComponent(streamSrcQuality)}${
                          streamRetryNonce > 0 ? `&_r=${streamRetryNonce}` : ''
                        }`;
                        const probe = await fetch(probeUrl, {
                          credentials: 'include',
                          headers: { ...buildAuthHeaders(), Range: 'bytes=0-0' },
                        });
                        const ct = (probe.headers.get('content-type') || '').toLowerCase();
                        if (!probe.ok || ct.includes('application/json')) {
                          const body = (await probe.json()) as { error?: string };
                          if (typeof body?.error === 'string' && body.error.trim()) {
                            detail = body.error.trim();
                          }
                        } else {
                          void probe.body?.cancel().catch(() => {});
                        }
                      } catch {
                        // Fall back to generic message
                      }
                      const safeDetail = isAdmin ? detail : '';
                      setStreamError(safeDetail ? `${t.streamFailed} (${safeDetail})` : t.streamFailed);
                    }}
                    onTimePositionChange={(sec) => {
                      currentWatchPosRef.current = sec;
                    }}
                    onFullscreenChange={setIsPlayerFullscreen}
                  />
                )}
              </div>

              {streamError && !useYoutubeEmbed && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-800 dark:text-amber-200">
                  <span>{streamError}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setStreamError(null);
                        setStreamRetryNonce((n) => n + 1);
                      }}
                      className="min-h-[34px] px-3 rounded-lg bg-black/10 dark:bg-white/15 font-semibold hover:opacity-85 transition"
                    >
                      {t.retryPlayback}
                    </button>
                    <button
                      type="button"
                      onClick={() => setUseYoutubeEmbed(true)}
                      className="min-h-[34px] px-3 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700 transition"
                    >
                      {t.youtubeUseEmbedBtn}
                    </button>
                  </div>
                </div>
              )}

              <div className="relative z-30 theme-surface rounded-2xl p-4 sm:p-5 border border-black/10 dark:border-white/15 space-y-4">
                <h1 className="text-base sm:text-xl font-bold text-black dark:text-white leading-snug text-balance">
                  {watchDetails?.title || watchingVideo.title}
                </h1>

                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      openChannelView({
                        channelId: activeWatchChannelId,
                        videoId: watchingVideo.id,
                        channelName: watchDetails?.channelName || watchingVideo.channelName,
                        channelAvatar: watchDetails?.channelAvatar || watchingVideo.channelAvatar,
                        channelVerified: watchingVideo.channelVerified,
                        subscriberCountText: watchDetails?.subscriberCountText || null,
                      })
                    }
                    aria-label={t.youtubeOpenChannelLabel}
                    className="w-full sm:w-auto sm:flex-1 flex items-center gap-3 min-w-0 text-start group cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                  >
                    {(watchDetails?.channelAvatar || watchingVideo.channelAvatar) &&
                    !failedAvatars[
                      `watch-${watchingVideo.id}::${watchDetails?.channelAvatar || watchingVideo.channelAvatar}`
                    ] ? (
                      <img
                        src={watchDetails?.channelAvatar || watchingVideo.channelAvatar || ''}
                        alt={watchDetails?.channelName || watchingVideo.channelName}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setFailedAvatars((prev) => ({
                            ...prev,
                            [`watch-${watchingVideo.id}::${watchDetails?.channelAvatar || watchingVideo.channelAvatar}`]: true,
                          }))
                        }
                        className="w-10 h-10 rounded-full object-cover bg-zinc-200 dark:bg-zinc-800 shrink-0 group-hover:scale-105 transition-transform"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-red-600/15 text-red-600 dark:text-red-400 font-bold text-sm flex items-center justify-center shrink-0">
                        {(watchDetails?.channelName || watchingVideo.channelName || 'Y').charAt(0).toUpperCase()}
                      </div>
                    )}

                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5 text-sm font-bold text-black dark:text-white min-w-0">
                        <span className="truncate group-hover:underline">
                          {watchDetails?.channelName || watchingVideo.channelName}
                        </span>
                        {watchingVideo.channelVerified && (
                          <CheckCircle2 className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                        {watchDetails?.subscriberCountText && (
                          <span className="whitespace-nowrap">{watchDetails.subscriberCountText}</span>
                        )}
                        {(watchDetails?.viewCountText || watchingVideo.viewCountText) && (
                          <>
                            {watchDetails?.subscriberCountText && <span aria-hidden="true">·</span>}
                            <span className="whitespace-nowrap">
                              {watchDetails?.viewCountText || watchingVideo.viewCountText}
                            </span>
                          </>
                        )}
                        {(watchDetails?.publishedText || watchingVideo.publishedText) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="whitespace-nowrap">
                              {watchDetails?.publishedText || watchingVideo.publishedText}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto sm:justify-end shrink-0">
                    {activeWatchChannelId && (
                      <button
                        type="button"
                        disabled={Boolean(followBusyIds[activeWatchChannelId])}
                        onClick={() =>
                          void toggleFollowChannel({
                            channelId: activeWatchChannelId,
                            channelName: watchDetails?.channelName || watchingVideo.channelName,
                            channelAvatar: watchDetails?.channelAvatar || watchingVideo.channelAvatar,
                            channelVerified: watchingVideo.channelVerified,
                            subscriberCountText: watchDetails?.subscriberCountText || null,
                          })
                        }
                        className={`min-h-[40px] px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 active:scale-95 transition whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                          activeWatchChannelFollowed
                            ? 'border border-black/15 dark:border-white/20 bg-black/[0.06] dark:bg-white/[0.1] text-black dark:text-white hover:bg-black/[0.1] dark:hover:bg-white/[0.15]'
                            : 'bg-red-600 hover:bg-red-700 text-white shadow-sm shadow-red-600/25'
                        }`}
                      >
                        {followBusyIds[activeWatchChannelId] ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : activeWatchChannelFollowed ? (
                          <UserCheck className="w-3.5 h-3.5" />
                        ) : (
                          <UserPlus className="w-3.5 h-3.5" />
                        )}
                        <span>{activeWatchChannelFollowed ? t.youtubeFollowingBtn : t.youtubeFollowBtn}</span>
                      </button>
                    )}

                    {!useYoutubeEmbed && (availableQualityOptions.length > 0 || qualitiesLoading) && (
                      <div ref={qualityMenuRef} className="relative shrink-0">
                        <button
                          type="button"
                          disabled={availableQualityOptions.length === 0}
                          onClick={() => {
                            if (availableQualityOptions.length === 0) return;
                            setQualityMenuOpen((v) => !v);
                          }}
                          aria-expanded={qualityMenuOpen}
                          aria-label={t.youtubeQualityLabel}
                          className="min-h-[40px] px-3 rounded-xl border border-black/12 dark:border-white/15 bg-black/[0.03] dark:bg-white/[0.05] text-xs font-semibold text-black dark:text-white inline-flex items-center gap-1.5 hover:bg-black/[0.08] dark:hover:bg-white/[0.1] active:scale-95 transition whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-65 disabled:cursor-wait"
                        >
                          {availableQualityOptions.length === 0 && qualitiesLoading ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500 dark:text-zinc-400" />
                          ) : (
                            <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
                          )}
                          <span className="tabular-nums">
                            {availableQualityOptions.length > 0 ? effectiveStreamQuality : '...'}
                          </span>
                          {availableQualityOptions.length > 0 && (
                            <ChevronDown className={`w-3.5 h-3.5 opacity-70 transition-transform ${qualityMenuOpen ? 'rotate-180' : ''}`} />
                          )}
                        </button>

                        {qualityMenuOpen && availableQualityOptions.length > 0 && (
                          <div className="absolute start-0 sm:start-auto sm:end-0 top-full mt-2 w-48 max-h-56 overflow-y-auto py-1.5 rounded-2xl border border-black/12 dark:border-white/15 bg-white dark:bg-zinc-900 shadow-2xl z-50">
                            <div className="px-3.5 py-1.5 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 border-b border-black/10 dark:border-white/10">
                              {t.youtubeQualityLabel}
                            </div>
                            {availableQualityOptions.map((q) => {
                              const active = q === effectiveStreamQuality;
                              const metaSub = t.qualityLabels?.[q]?.sub;
                              return (
                                <button
                                  key={q}
                                  type="button"
                                  onClick={() => handleSelectStreamQuality(q)}
                                  className={`w-full min-h-[38px] px-3.5 py-2 text-xs flex items-center justify-between gap-2 transition cursor-pointer ${
                                    active
                                      ? 'bg-red-600/12 text-red-600 dark:text-red-400 font-bold'
                                      : 'text-black dark:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
                                  }`}
                                >
                                  <span className="font-mono tabular-nums">{q}</span>
                                  <span className="inline-flex items-center gap-1.5 text-[11px] opacity-75">
                                    {metaSub && <span>{metaSub}</span>}
                                    {active && <Check className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setStreamError(null);
                        setQualityMenuOpen(false);
                        setUseYoutubeEmbed((v) => !v);
                      }}
                      className="min-h-[40px] px-3 rounded-xl border border-black/12 dark:border-white/15 bg-black/[0.03] dark:bg-white/[0.05] text-xs font-semibold text-black dark:text-white inline-flex items-center gap-1.5 hover:bg-black/[0.08] dark:hover:bg-white/[0.1] transition whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Tv className="w-3.5 h-3.5" />
                      <span>{useYoutubeEmbed ? t.youtubeUseServerStreamBtn : t.youtubeUseEmbedBtn}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Up Next / Related Videos Column */}
            <div className="lg:col-span-4 space-y-3">
              <h2 className="text-sm font-bold text-black dark:text-white px-1">
                {isMusicMode ? t.youtubeMusicUpNextTitle : t.youtubeUpNextTitle}
              </h2>
              {relatedLoading ? (
                <div className="space-y-3">
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div key={idx} className="flex gap-3 animate-pulse">
                      <div
                        className={`${
                          isMusicMode ? 'w-20 aspect-square' : 'w-40 aspect-video'
                        } rounded-xl bg-zinc-200 dark:bg-zinc-800 shrink-0`}
                      />
                      <div className="flex-1 space-y-2 py-1">
                        <div className="h-3.5 w-full rounded bg-zinc-200 dark:bg-zinc-800" />
                        <div className="h-3 w-2/3 rounded bg-zinc-200 dark:bg-zinc-800" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {relatedVideos.map((rel) => (
                    <div
                      key={rel.id}
                      onClick={() => openWatchVideo(rel)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          openWatchVideo(rel);
                        }
                      }}
                      className="group flex gap-3 p-1.5 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition cursor-pointer"
                    >
                      <div
                        className={`relative ${
                          isMusicMode ? 'w-20 aspect-square' : 'w-40 aspect-video'
                        } rounded-xl overflow-hidden bg-zinc-200 dark:bg-zinc-900 shrink-0`}
                      >
                        {!failedThumbs[rel.id] ? (
                          <img
                            src={rel.thumbnail}
                            alt={rel.title}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() => setFailedThumbs((prev) => ({ ...prev, [rel.id]: true }))}
                            className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-200"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center bg-zinc-800 text-white/60">
                            <Film className="w-5 h-5" />
                          </div>
                        )}
                        {rel.durationText && (
                          <span
                            className={`absolute bottom-1 end-1 px-1.5 py-0.5 rounded text-[10px] font-semibold tabular-nums leading-none ${
                              rel.isLive ? 'bg-red-600 text-white' : 'bg-black/80 text-white'
                            }`}
                          >
                            {rel.isLive ? t.youtubeLiveBadge : rel.durationText}
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1 flex flex-col justify-between py-0.5">
                        <div>
                          <h3 className="text-xs font-semibold text-black dark:text-white line-clamp-2 leading-snug">
                            {rel.title}
                          </h3>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openChannelView({
                                channelId: rel.channelId,
                                videoId: rel.id,
                                channelName: rel.channelName,
                                channelAvatar: rel.channelAvatar,
                                channelVerified: rel.channelVerified,
                              });
                            }}
                            className="text-[11px] text-zinc-600 dark:text-zinc-400 hover:text-black dark:hover:text-white hover:underline truncate mt-1 block max-w-full text-start cursor-pointer"
                          >
                            {rel.channelName}
                          </button>
                          {(rel.viewCountText || rel.publishedText) && (
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate tabular-nums">
                              {[rel.viewCountText, rel.publishedText].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </div>
                        <div className="flex justify-end mt-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenInDownloader(getDownloadUrlForVideo(rel));
                            }}
                            aria-label={t.youtubeDownloadBtn}
                            title={t.youtubeDownloadBtn}
                            className="min-h-[30px] px-2 rounded-lg text-[11px] font-semibold text-zinc-600 dark:text-zinc-300 hover:bg-black/10 dark:hover:bg-white/15 inline-flex items-center gap-1 transition"
                          >
                            <ArrowDownToLine className="w-3 h-3" />
                            <span>{t.youtubeDownloadBtn}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                  {renderLoadMoreFooter(
                    relatedLoadingMore,
                    relatedHasMore,
                    () => void loadMoreRelated(true),
                    relatedSentinelRef,
                    true
                  )}
                </div>
              )}
            </div>
          </div>
        </motion.div>
      ) : activeChannelSeed ? (
        /* Channel Profile & Videos View */
        <motion.div
          key={`channel-${activeChannelSeed.channelId || activeChannelSeed.channelName}`}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          className="space-y-5"
        >
          {/* Channel Top Navigation Bar */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={closeChannelView}
              className="min-h-[40px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.03] dark:bg-white/[0.05] text-black dark:text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-black/[0.07] dark:hover:bg-white/[0.1] active:scale-95 transition whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{t.youtubeBackHome}</span>
            </button>
          </div>

          {/* Channel Hero Card */}
          <div className="theme-surface rounded-3xl border border-black/10 dark:border-white/15 overflow-hidden">
            {/* Banner */}
            {channelInfo?.channelBanner && !failedBanner ? (
              <div className="relative h-28 sm:h-44 w-full bg-zinc-200 dark:bg-zinc-900 overflow-hidden">
                <img
                  src={channelInfo.channelBanner}
                  alt={channelInfo.channelName}
                  referrerPolicy="no-referrer"
                  onError={() => setFailedBanner(true)}
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent" />
              </div>
            ) : (
              <div className="h-20 sm:h-28 w-full bg-gradient-to-r from-red-600/20 via-rose-500/10 to-zinc-500/10 dark:from-red-900/30 dark:via-zinc-900/60 dark:to-zinc-950/60" />
            )}

            <div className="p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4 min-w-0 flex-1">
                  {(channelInfo?.channelAvatar || activeChannelSeed.channelAvatar) &&
                  !failedAvatars[
                    `ch-${currentChannelId || activeChannelSeed.channelName}::${channelInfo?.channelAvatar || activeChannelSeed.channelAvatar}`
                  ] ? (
                    <img
                      src={channelInfo?.channelAvatar || activeChannelSeed.channelAvatar || ''}
                      alt={channelInfo?.channelName || activeChannelSeed.channelName}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setFailedAvatars((prev) => ({
                          ...prev,
                          [`ch-${currentChannelId || activeChannelSeed.channelName}::${channelInfo?.channelAvatar || activeChannelSeed.channelAvatar}`]: true,
                        }))
                      }
                      className="w-16 h-16 sm:w-20 sm:h-20 rounded-full object-cover bg-zinc-200 dark:bg-zinc-800 border-2 border-white/80 dark:border-zinc-900 shadow-md shrink-0"
                    />
                  ) : (
                    <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-red-600/15 text-red-600 dark:text-red-400 text-2xl font-bold flex items-center justify-center border-2 border-white/80 dark:border-zinc-900 shrink-0">
                      {(channelInfo?.channelName || activeChannelSeed.channelName || 'Y').charAt(0).toUpperCase()}
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <h1 className="text-lg sm:text-2xl font-bold text-black dark:text-white truncate text-balance">
                        {channelInfo?.channelName || activeChannelSeed.channelName}
                      </h1>
                      {(channelInfo?.channelVerified || activeChannelSeed.channelVerified) && (
                        <CheckCircle2 className="w-4 h-4 sm:w-5 sm:h-5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-sm text-zinc-600 dark:text-zinc-400 tabular-nums">
                      {(channelInfo?.channelHandle || activeChannelSeed.channelHandle) && (
                        <span className="whitespace-nowrap">{channelInfo?.channelHandle || activeChannelSeed.channelHandle}</span>
                      )}
                      {(channelInfo?.subscriberCountText || activeChannelSeed.subscriberCountText) && (
                        <>
                          {(channelInfo?.channelHandle || activeChannelSeed.channelHandle) && (
                            <span aria-hidden="true">·</span>
                          )}
                          <span className="whitespace-nowrap">
                            {channelInfo?.subscriberCountText || activeChannelSeed.subscriberCountText}
                          </span>
                        </>
                      )}
                      {channelInfo?.videoCountText && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="whitespace-nowrap">{channelInfo.videoCountText}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Header Action Buttons: Play All, Shuffle (in Music Mode) + Follow / Following */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {isMusicMode && channelVideos.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const tracks = channelVideos.filter((v) => !v.isLive).map(toMusicTrack);
                          if (tracks.length === 0) return;
                          playMusicTrack(tracks[0], tracks, { expand: true, shuffle: false });
                        }}
                        className="min-h-[42px] px-4 rounded-full backdrop-blur-xl bg-rose-600/90 hover:bg-rose-600 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 shadow-[0_6px_20px_rgba(225,29,72,0.34)] active:scale-95 transition whitespace-nowrap cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>{t.youtubeChannelPlayAll}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const tracks = channelVideos.filter((v) => !v.isLive).map(toMusicTrack);
                          if (tracks.length === 0) return;
                          const randIdx = Math.floor(Math.random() * tracks.length);
                          playMusicTrack(tracks[randIdx], tracks, { expand: true, shuffle: true });
                        }}
                        className="min-h-[42px] px-4 rounded-full backdrop-blur-xl border border-black/12 dark:border-white/20 bg-black/[0.05] dark:bg-white/[0.08] ring-1 ring-inset ring-white/10 text-black dark:text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-black/[0.09] dark:hover:bg-white/[0.14] active:scale-95 transition whitespace-nowrap cursor-pointer"
                      >
                        <Shuffle className="w-3.5 h-3.5" />
                        <span>{t.youtubeChannelShuffle}</span>
                      </button>
                    </>
                  )}

                  {currentChannelId && (
                    <button
                      type="button"
                      disabled={Boolean(followBusyIds[currentChannelId])}
                      onClick={() =>
                        void toggleFollowChannel({
                          channelId: currentChannelId,
                          channelName: channelInfo?.channelName || activeChannelSeed.channelName,
                          channelHandle: channelInfo?.channelHandle || activeChannelSeed.channelHandle || null,
                          channelAvatar: channelInfo?.channelAvatar || activeChannelSeed.channelAvatar || null,
                          channelVerified: Boolean(
                            channelInfo?.channelVerified || activeChannelSeed.channelVerified
                          ),
                          subscriberCountText:
                            channelInfo?.subscriberCountText || activeChannelSeed.subscriberCountText || null,
                        })
                      }
                      className={`min-h-[42px] px-5 rounded-full text-sm font-semibold inline-flex items-center justify-center gap-2 active:scale-95 transition whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                        currentChannelFollowed
                          ? 'border border-black/15 dark:border-white/20 bg-black/[0.06] dark:bg-white/[0.1] text-black dark:text-white hover:bg-black/[0.1] dark:hover:bg-white/[0.16]'
                          : 'bg-red-600 hover:bg-red-700 text-white shadow-[0_4px_16px_rgba(220,38,38,0.3)]'
                      }`}
                    >
                      {followBusyIds[currentChannelId] ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : currentChannelFollowed ? (
                        <UserCheck className="w-4 h-4" />
                      ) : (
                        <UserPlus className="w-4 h-4" />
                      )}
                      <span>{currentChannelFollowed ? t.youtubeFollowingBtn : t.youtubeFollowBtn}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Channel Description */}
              {channelInfo?.description && (
                <div className="space-y-1.5 pt-1 border-t border-black/8 dark:border-white/10">
                  <p
                    className={`text-xs sm:text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed whitespace-pre-line ${
                      descExpanded ? '' : 'line-clamp-2'
                    }`}
                  >
                    {channelInfo.description}
                  </p>
                  {channelInfo.description.length > 120 && (
                    <button
                      type="button"
                      onClick={() => setDescExpanded((v) => !v)}
                      className="text-xs font-semibold text-black dark:text-white hover:underline cursor-pointer"
                    >
                      {descExpanded ? t.youtubeShowLess : t.youtubeShowMore}
                    </button>
                  )}
                </div>
              )}

              {/* Channel Tabs (Songs / Albums & Singles / Videos in Music Mode, Videos / Shorts / Live in Video Mode) */}
              <div className="flex items-center gap-1.5 pt-1 overflow-x-auto">
                {(isMusicMode
                  ? ([
                      { id: 'songs', label: t.youtubeSearchFilters.songs },
                      { id: 'albums', label: t.youtubeChannelAlbumsTab },
                      { id: 'videos', label: t.youtubeChannelVideosTab },
                    ] as const)
                  : ([
                      { id: 'videos', label: t.youtubeChannelVideosTab },
                      { id: 'shorts', label: t.youtubeChannelShortsTab },
                      { id: 'live', label: t.youtubeChannelLiveTab },
                    ] as const)
                ).map((tb) => {
                  const active = channelTab === tb.id;
                  return (
                    <button
                      key={tb.id}
                      type="button"
                      onClick={() => {
                        setChannelTab(tb.id);
                        setSelectedRelease(null);
                        setReleaseTracks([]);
                        void fetchChannelPage(
                          {
                            ...activeChannelSeed,
                            channelId: channelInfo?.channelId || activeChannelSeed.channelId,
                          },
                          tb.id
                        );
                      }}
                      className={`min-h-[38px] px-4 rounded-xl text-xs sm:text-sm font-semibold transition whitespace-nowrap shrink-0 cursor-pointer backdrop-blur-xl ${
                        active
                          ? 'bg-black text-white dark:bg-white dark:text-black shadow-sm'
                          : 'border border-black/8 dark:border-white/12 bg-black/[0.05] dark:bg-white/[0.07] text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.09] dark:hover:bg-white/[0.12]'
                      }`}
                    >
                      {tb.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Channel Videos Error */}
          {channelError && !channelLoading && (
            <div className="theme-surface rounded-2xl p-6 border border-red-500/25 text-center space-y-3">
              <div className="text-sm font-semibold text-red-600 dark:text-red-400">{channelError}</div>
              <button
                type="button"
                onClick={() => void fetchChannelPage(activeChannelSeed, channelTab)}
                className="min-h-[40px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center gap-2 hover:opacity-90 active:scale-95 transition"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{t.youtubeRetryBtn}</span>
              </button>
            </div>
          )}

          {/* Channel Loading Skeleton */}
          {channelLoading && (
            <div
              className={
                isMusicMode
                  ? 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-x-4 gap-y-6'
                  : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-x-4 gap-y-6'
              }
            >
              {Array.from({ length: 8 }).map((_, idx) => (
                <div key={idx} className="space-y-3 animate-pulse">
                  <div
                    className={`${
                      isMusicMode ? 'aspect-square' : 'aspect-video'
                    } w-full rounded-xl bg-zinc-200 dark:bg-zinc-800/80`}
                  />
                  <div className="space-y-2 py-0.5">
                    <div className="h-3.5 w-11/12 rounded bg-zinc-200 dark:bg-zinc-800/80" />
                    <div className="h-3 w-2/3 rounded bg-zinc-200 dark:bg-zinc-800/80" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Albums & Singles Tab (YouTube Music Mode) */}
          {!channelLoading && !channelError && isMusicMode && channelTab === 'albums' && (
            selectedRelease ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl backdrop-blur-2xl bg-white/75 dark:bg-white/[0.04] border border-black/10 dark:border-white/15 ring-1 ring-inset ring-white/10 p-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedRelease(null);
                        setReleaseTracks([]);
                      }}
                      className="min-h-[38px] px-3 rounded-xl border border-black/10 dark:border-white/15 bg-black/[0.04] dark:bg-white/[0.07] text-xs font-semibold text-black dark:text-white inline-flex items-center gap-1.5 hover:bg-black/[0.08] dark:hover:bg-white/[0.12] transition cursor-pointer shrink-0"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>{t.youtubeChannelBackToAlbums}</span>
                    </button>
                    {selectedRelease.artwork && (
                      <img
                        src={selectedRelease.artwork}
                        alt={selectedRelease.title}
                        referrerPolicy="no-referrer"
                        className="w-12 h-12 rounded-xl object-cover border border-black/10 dark:border-white/15 shrink-0"
                      />
                    )}
                    <div className="min-w-0">
                      <h3 className="text-sm sm:text-base font-bold text-black dark:text-white truncate">
                        {selectedRelease.title}
                      </h3>
                      {selectedRelease.subtitle && (
                        <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                          {selectedRelease.subtitle}
                        </div>
                      )}
                    </div>
                  </div>

                  {releaseTracks.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const tracks = releaseTracks.map(toMusicTrack);
                        playMusicTrack(tracks[0], tracks, { expand: true, shuffle: false });
                      }}
                      className="min-h-[38px] px-4 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm shadow-rose-600/30 active:scale-95 transition cursor-pointer shrink-0"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>{t.youtubeChannelPlayAll}</span>
                    </button>
                  )}
                </div>

                {releaseLoading ? (
                  <div className="rounded-2xl backdrop-blur-2xl bg-white/70 dark:bg-white/[0.04] border border-black/10 dark:border-white/15 p-8 flex items-center justify-center">
                    <Loader2 className="w-5 h-5 animate-spin text-rose-500" />
                  </div>
                ) : releaseTracks.length === 0 ? (
                  <div className="theme-surface backdrop-blur-2xl rounded-2xl p-8 border border-black/10 dark:border-white/15 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    {t.youtubeChannelEmptySongs}
                  </div>
                ) : (
                  <div className="rounded-2xl backdrop-blur-2xl bg-white/75 dark:bg-white/[0.04] border border-black/10 dark:border-white/15 ring-1 ring-inset ring-white/10 p-2 space-y-1">
                    {releaseTracks.map((track, idx) => {
                      const isPlayingThis = activeMusicTrack?.id === track.id;
                      return (
                        <button
                          key={track.id}
                          type="button"
                          onClick={() => openWatchVideo(track, releaseTracks)}
                          className={`w-full flex items-center gap-3 p-2 rounded-xl text-start transition cursor-pointer ${
                            isPlayingThis
                              ? 'bg-rose-500/14 border border-rose-500/30'
                              : 'border border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                          }`}
                        >
                          <span
                            className={`w-6 text-center text-xs font-mono tabular-nums shrink-0 ${
                              isPlayingThis ? 'text-rose-500 font-bold' : 'text-zinc-400 dark:text-zinc-500'
                            }`}
                          >
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <img
                            src={track.thumbnail || selectedRelease.artwork || ''}
                            alt={track.title}
                            referrerPolicy="no-referrer"
                            className="w-10 h-10 rounded-lg object-cover bg-zinc-200 dark:bg-zinc-900 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-xs sm:text-sm font-semibold truncate ${
                                isPlayingThis ? 'text-rose-600 dark:text-rose-400' : 'text-black dark:text-white'
                              }`}
                            >
                              {track.title}
                            </div>
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                              {track.channelName || channelInfo?.channelName || activeChannelSeed.channelName}
                            </div>
                          </div>
                          {track.durationText && (
                            <span className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0 pe-1">
                              {track.durationText}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : channelAlbums.length === 0 ? (
              <div className="theme-surface backdrop-blur-2xl rounded-2xl p-10 border border-black/10 dark:border-white/15 text-center space-y-2">
                <div className="w-12 h-12 rounded-2xl bg-rose-600/12 text-rose-600 dark:text-rose-400 mx-auto flex items-center justify-center">
                  <Disc3 className="w-6 h-6" />
                </div>
                <div className="text-base font-bold text-black dark:text-white">{t.youtubeEmptyTitle}</div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm mx-auto">
                  {t.youtubeChannelEmptyAlbums}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
                {channelAlbums.map((release) => (
                  <button
                    key={release.id}
                    type="button"
                    onClick={() => void openMusicRelease(release)}
                    className="group text-start flex flex-col cursor-pointer rounded-2xl p-2 backdrop-blur-xl bg-white/60 dark:bg-white/[0.03] border border-black/8 dark:border-white/10 hover:bg-white/85 dark:hover:bg-white/[0.07] transition"
                  >
                    <div className="relative aspect-square w-full rounded-xl overflow-hidden bg-zinc-200 dark:bg-zinc-900 border border-black/8 dark:border-white/10">
                      {release.artwork ? (
                        <img
                          src={release.artwork}
                          alt={release.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-zinc-400">
                          <Disc3 className="w-8 h-8" />
                        </div>
                      )}
                      {release.year && (
                        <span className="absolute bottom-2 end-2 px-2 py-0.5 rounded-lg bg-black/65 backdrop-blur-md text-[10px] font-mono font-semibold text-white">
                          {release.year}
                        </span>
                      )}
                    </div>
                    <div className="pt-2.5 px-0.5 space-y-0.5 min-w-0 w-full">
                      <div className="text-xs sm:text-sm font-semibold text-black dark:text-white line-clamp-2 leading-snug">
                        {release.title}
                      </div>
                      {release.subtitle && (
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                          {release.subtitle}
                        </div>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )
          )}

          {/* Channel Empty Tracks / Videos */}
          {!channelLoading && !channelError && channelTab !== 'albums' && channelVideos.length === 0 && (
            <div className="theme-surface backdrop-blur-2xl rounded-2xl p-10 border border-black/10 dark:border-white/15 text-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-rose-600/12 text-rose-600 dark:text-rose-400 mx-auto flex items-center justify-center">
                {isMusicMode ? <Music className="w-6 h-6" /> : <Film className="w-6 h-6" />}
              </div>
              <div className="text-base font-bold text-black dark:text-white">{t.youtubeEmptyTitle}</div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm mx-auto">
                {isMusicMode && channelTab === 'songs' ? t.youtubeChannelEmptySongs : t.youtubeChannelEmptyVideos}
              </p>
            </div>
          )}

          {/* Channel Songs / Videos Content */}
          {!channelLoading && channelTab !== 'albums' && channelVideos.length > 0 && (
            <>
              {isMusicMode && channelTab === 'songs' ? (
                <div className="space-y-6">
                  {/* Top Songs Ranked Compact Glass List */}
                  <div className="rounded-2xl backdrop-blur-2xl bg-white/75 dark:bg-white/[0.04] border border-black/10 dark:border-white/15 ring-1 ring-inset ring-white/10 p-3 sm:p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 px-1">
                      <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-black dark:text-white">
                        <Music className="w-4 h-4 text-rose-500" />
                        <span>{t.youtubeChannelTopSongs}</span>
                      </div>
                      <span className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                        {Math.min(5, channelVideos.length)} / {channelVideos.length}
                      </span>
                    </div>

                    <div className="space-y-1">
                      {channelVideos.slice(0, 5).map((song, idx) => {
                        const isPlayingThis = activeMusicTrack?.id === song.id;
                        return (
                          <div
                            key={song.id}
                            className={`group flex items-center gap-2.5 sm:gap-3 p-1.5 sm:p-2 rounded-xl transition ${
                              isPlayingThis
                                ? 'bg-rose-500/14 border border-rose-500/30'
                                : 'border border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => openWatchVideo(song, channelVideos)}
                              className="flex-1 min-w-0 flex items-center gap-2.5 sm:gap-3 text-start cursor-pointer"
                            >
                              <span
                                className={`w-6 text-center text-xs font-mono tabular-nums shrink-0 ${
                                  isPlayingThis
                                    ? 'text-rose-500 font-bold'
                                    : 'text-zinc-400 dark:text-zinc-500'
                                }`}
                              >
                                {String(idx + 1).padStart(2, '0')}
                              </span>
                              <div className="relative w-11 h-11 rounded-xl overflow-hidden bg-zinc-200 dark:bg-zinc-900 border border-black/8 dark:border-white/10 shrink-0">
                                <img
                                  src={song.thumbnail}
                                  alt={song.title}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover"
                                />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div
                                  className={`text-xs sm:text-sm font-semibold truncate ${
                                    isPlayingThis
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-black dark:text-white'
                                  }`}
                                >
                                  {song.title}
                                </div>
                                <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                                  <span className="truncate">{song.channelName}</span>
                                  {song.viewCountText && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="truncate">{song.viewCountText}</span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </button>

                            {song.durationText && (
                              <span className="hidden sm:inline text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0">
                                {song.durationText}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => onOpenInDownloader(getDownloadUrlForVideo(song))}
                              aria-label={t.youtubeDownloadBtn}
                              title={t.youtubeDownloadBtn}
                              className="min-h-[34px] min-w-[34px] rounded-lg flex items-center justify-center text-zinc-500 dark:text-zinc-400 hover:text-black dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/[0.1] transition cursor-pointer shrink-0"
                            >
                              <ArrowDownToLine className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Remaining Tracks in Square Artwork Grid */}
                  {channelVideos.length > 5 && renderVideoGrid(channelVideos.slice(5), true)}
                </div>
              ) : (
                renderVideoGrid(channelVideos, true)
              )}
              {renderLoadMoreFooter(
                channelLoadingMore,
                channelHasMore,
                () => void loadMoreChannel(true),
                channelSentinelRef
              )}
            </>
          )}
        </motion.div>
      ) : (
        <>
          {/* Category Chips OR Search Filter Chips */}
          {activeQuery ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-300 min-w-0">
                <button
                  type="button"
                  onClick={handleBackToHome}
                  className="sm:hidden min-h-[38px] min-w-[38px] rounded-xl border border-black/10 dark:border-white/15 flex items-center justify-center text-black dark:text-white shrink-0"
                  aria-label={t.youtubeBackHome}
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <span className="truncate">
                  {t.youtubeResultsFor}{' '}
                  <strong className="text-black dark:text-white font-semibold">“{activeQuery}”</strong>
                </span>
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                {(isMusicMode
                  ? ([
                      { id: 'all', label: t.youtubeSearchFilters.all },
                      { id: 'songs', label: t.youtubeSearchFilters.songs },
                      { id: 'videos', label: t.youtubeSearchFilters.videos },
                    ] as const)
                  : ([
                      { id: 'all', label: t.youtubeSearchFilters.all },
                      { id: 'videos', label: t.youtubeSearchFilters.videos },
                      { id: 'shorts', label: t.youtubeSearchFilters.shorts },
                      { id: 'live', label: t.youtubeSearchFilters.live },
                    ] as const)
                ).map((f) => {
                  const active = searchFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => void executeSearch(activeQuery, f.id)}
                      className={`relative min-h-[36px] px-3.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'text-white dark:text-black'
                          : 'bg-black/[0.05] dark:bg-white/[0.07] text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.09] dark:hover:bg-white/[0.12]'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="yt-search-filter-pill"
                          transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                          className="absolute inset-0 rounded-xl bg-black dark:bg-white shadow-sm"
                        />
                      )}
                      <span className="relative z-10">{f.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 overflow-x-auto pb-1 -mx-1 px-1">
              {categoriesList.map((cat) => {
                const active = category === cat.id;
                const isFollowedTab = cat.id === 'followed';
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setCategory(cat.id)}
                    className={`relative min-h-[38px] px-4 rounded-xl text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 active:scale-[0.98] inline-flex items-center gap-1.5 cursor-pointer ${
                      active
                        ? 'text-white dark:text-black'
                        : 'bg-black/[0.05] dark:bg-white/[0.07] text-zinc-700 dark:text-zinc-300 hover:bg-black/[0.1] dark:hover:bg-white/[0.13]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="yt-category-pill"
                        transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                        className="absolute inset-0 rounded-xl bg-black dark:bg-white shadow-sm"
                      />
                    )}
                    <span className="relative z-10 inline-flex items-center gap-1.5">
                      {isFollowedTab && <BookmarkCheck className="w-3.5 h-3.5 shrink-0" />}
                      <span>{cat.label}</span>
                      {isFollowedTab && followedChannels.length > 0 && (
                        <span className="tabular-nums opacity-75">({followedChannels.length})</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Followed Channels Dedicated Section View */}
          {!activeQuery && category === 'followed' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm font-bold text-black dark:text-white">
                  <Users className="w-4 h-4 text-red-600 dark:text-red-500" />
                  <span>{t.youtubeFollowedTitle}</span>
                  {followedChannels.length > 0 && (
                    <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400 tabular-nums">
                      ({followedChannels.length})
                    </span>
                  )}
                </div>
              </div>

              {followedLoading && followedChannels.length === 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="theme-surface rounded-2xl p-4 border border-black/10 dark:border-white/15 flex items-center gap-3 animate-pulse"
                    >
                      <div className="w-12 h-12 rounded-full bg-zinc-200 dark:bg-zinc-800 shrink-0" />
                      <div className="flex-1 space-y-2">
                        <div className="h-3.5 w-2/3 rounded bg-zinc-200 dark:bg-zinc-800" />
                        <div className="h-3 w-1/2 rounded bg-zinc-200 dark:bg-zinc-800" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : followedChannels.length === 0 ? (
                <div className="theme-surface rounded-2xl p-10 border border-black/10 dark:border-white/15 text-center space-y-2.5">
                  <div className="w-12 h-12 rounded-2xl bg-red-600/10 text-red-600 dark:text-red-400 mx-auto flex items-center justify-center">
                    <LottieIcon animationData={LOTTIE_EMPTY_MEDIA} className="w-9 h-9" />
                  </div>
                  <div className="text-base font-bold text-black dark:text-white">{t.youtubeFollowedEmptyTitle}</div>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm mx-auto">
                    {t.youtubeFollowedEmptyDesc}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {followedChannels.map((ch) => (
                    <div
                      key={ch.channelId}
                      onClick={() => openChannelView(ch)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          openChannelView(ch);
                        }
                      }}
                      className="theme-surface rounded-2xl p-4 border border-black/10 dark:border-white/15 hover:border-red-500/40 dark:hover:border-red-500/40 transition flex items-center justify-between gap-3 cursor-pointer group"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        {ch.channelAvatar && !failedAvatars[`fol-${ch.channelId}::${ch.channelAvatar}`] ? (
                          <img
                            src={ch.channelAvatar}
                            alt={ch.channelName}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setFailedAvatars((prev) => ({ ...prev, [`fol-${ch.channelId}::${ch.channelAvatar}`]: true }))
                            }
                            className="w-12 h-12 rounded-full object-cover bg-zinc-200 dark:bg-zinc-800 shrink-0 group-hover:scale-105 transition-transform"
                          />
                        ) : (
                          <div className="w-12 h-12 rounded-full bg-red-600/15 text-red-600 dark:text-red-400 text-base font-bold flex items-center justify-center shrink-0">
                            {(ch.channelName || 'Y').charAt(0).toUpperCase()}
                          </div>
                        )}

                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-sm font-bold text-black dark:text-white truncate group-hover:text-red-600 dark:group-hover:text-red-400 transition-colors">
                              {ch.channelName}
                            </span>
                            {ch.channelVerified && (
                              <CheckCircle2 className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                            )}
                          </div>
                          {(ch.channelHandle || ch.subscriberCountText) && (
                            <div className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums truncate">
                              {ch.channelHandle && <span className="truncate">{ch.channelHandle}</span>}
                              {ch.channelHandle && ch.subscriberCountText && <span aria-hidden="true">·</span>}
                              {ch.subscriberCountText && <span className="truncate">{ch.subscriberCountText}</span>}
                            </div>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={Boolean(followBusyIds[ch.channelId])}
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleFollowChannel(ch);
                        }}
                        className="min-h-[38px] px-3.5 rounded-full border border-black/15 dark:border-white/20 bg-black/[0.04] dark:bg-white/[0.08] hover:bg-red-600/10 hover:text-red-600 dark:hover:text-red-400 hover:border-red-500/35 text-xs font-semibold text-black dark:text-white inline-flex items-center gap-1.5 active:scale-95 transition whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                      >
                        {followBusyIds[ch.channelId] ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <UserCheck className="w-3.5 h-3.5" />
                        )}
                        <span>{t.youtubeFollowingBtn}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Quick Followed Channels Strip on Home Feed */}
              {!activeQuery && category === 'all' && followedChannels.length > 0 && (
                <div className="theme-surface rounded-2xl p-3.5 sm:p-4 border border-black/10 dark:border-white/15 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-black dark:text-white">
                      <Users className="w-4 h-4 text-red-600 dark:text-red-500" />
                      <span>{t.youtubeFollowedTitle}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCategory('followed')}
                      className="text-xs font-semibold text-red-600 dark:text-red-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {t.youtubeFollowedViewAll}
                    </button>
                  </div>

                  <div className="flex items-center gap-3 overflow-x-auto pb-1">
                    {followedChannels.map((ch) => (
                      <button
                        key={ch.channelId}
                        type="button"
                        onClick={() => openChannelView(ch)}
                        className="min-w-[82px] max-w-[96px] flex flex-col items-center gap-1.5 p-2 rounded-xl hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition shrink-0 cursor-pointer group"
                      >
                        {ch.channelAvatar && !failedAvatars[`strip-${ch.channelId}::${ch.channelAvatar}`] ? (
                          <img
                            src={ch.channelAvatar}
                            alt={ch.channelName}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setFailedAvatars((prev) => ({ ...prev, [`strip-${ch.channelId}::${ch.channelAvatar}`]: true }))
                            }
                            className="w-11 h-11 rounded-full object-cover bg-zinc-200 dark:bg-zinc-800 ring-2 ring-red-500/35 group-hover:scale-105 transition-transform"
                          />
                        ) : (
                          <div className="w-11 h-11 rounded-full bg-red-600/15 text-red-600 dark:text-red-400 text-sm font-bold flex items-center justify-center ring-2 ring-red-500/35">
                            {(ch.channelName || 'Y').charAt(0).toUpperCase()}
                          </div>
                        )}
                        <span className="text-[11px] font-semibold text-zinc-800 dark:text-zinc-200 truncate w-full text-center">
                          {ch.channelName}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Matching Channels in Search Results */}
              {activeQuery && !searchLoading && searchChannels.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold text-zinc-600 dark:text-zinc-400">
                    <Users className="w-3.5 h-3.5 text-red-600 dark:text-red-500" />
                    <span>{t.youtubeMatchingChannelsTitle}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {searchChannels.map((ch) => {
                      const isFol = followedChannelIds.has(ch.channelId);
                      return (
                        <div
                          key={ch.channelId}
                          onClick={() => openChannelView(ch)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              openChannelView(ch);
                            }
                          }}
                          className="theme-surface rounded-2xl p-3.5 border border-black/10 dark:border-white/15 hover:border-red-500/40 transition flex items-center justify-between gap-3 cursor-pointer group"
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            {ch.channelAvatar && !failedAvatars[`sc-${ch.channelId}::${ch.channelAvatar}`] ? (
                              <img
                                src={ch.channelAvatar}
                                alt={ch.channelName}
                                referrerPolicy="no-referrer"
                                onError={() =>
                                  setFailedAvatars((prev) => ({ ...prev, [`sc-${ch.channelId}::${ch.channelAvatar}`]: true }))
                                }
                                className="w-11 h-11 rounded-full object-cover bg-zinc-200 dark:bg-zinc-800 shrink-0"
                              />
                            ) : (
                              <div className="w-11 h-11 rounded-full bg-red-600/15 text-red-600 dark:text-red-400 text-sm font-bold flex items-center justify-center shrink-0">
                                {(ch.channelName || 'Y').charAt(0).toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1 min-w-0">
                                <span className="text-sm font-semibold text-black dark:text-white truncate group-hover:text-red-600 dark:group-hover:text-red-400">
                                  {ch.channelName}
                                </span>
                                {ch.channelVerified && (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                                )}
                              </div>
                              {(ch.channelHandle || ch.subscriberCountText) && (
                                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums truncate">
                                  {[ch.channelHandle, ch.subscriberCountText].filter(Boolean).join(' · ')}
                                </div>
                              )}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={Boolean(followBusyIds[ch.channelId])}
                            onClick={(e) => {
                              e.stopPropagation();
                              void toggleFollowChannel(ch);
                            }}
                            className={`min-h-[36px] px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 active:scale-95 transition whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                              isFol
                                ? 'border border-black/15 dark:border-white/20 bg-black/[0.05] dark:bg-white/[0.1] text-black dark:text-white'
                                : 'bg-red-600 hover:bg-red-700 text-white'
                            }`}
                          >
                            {followBusyIds[ch.channelId] ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : isFol ? (
                              <UserCheck className="w-3.5 h-3.5" />
                            ) : (
                              <UserPlus className="w-3.5 h-3.5" />
                            )}
                            <span>{isFol ? t.youtubeFollowingBtn : t.youtubeFollowBtn}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Section Title for Recommended Feed */}
              {!activeQuery && (
                <div className="flex items-center justify-between pt-0.5">
                  <div className="flex items-center gap-2 text-sm font-bold text-black dark:text-white">
                    <Sparkles className="w-4 h-4 text-red-600 dark:text-red-500" />
                    <span>{isMusicMode ? t.youtubeMusicRecommendedTitle : t.youtubeRecommendedTitle}</span>
                  </div>
                </div>
              )}

              {/* Error State */}
              {currentError && !isLoading && (
                <div className="theme-surface rounded-2xl p-6 border border-red-500/25 text-center space-y-3">
                  <div className="text-sm font-semibold text-red-600 dark:text-red-400">{currentError}</div>
                  <button
                    type="button"
                    onClick={() =>
                      activeQuery ? void executeSearch(activeQuery, searchFilter) : void fetchFeed(category, true)
                    }
                    className="min-h-[40px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center gap-2 hover:opacity-90 active:scale-95 transition"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{t.youtubeRetryBtn}</span>
                  </button>
                </div>
              )}

              {/* Loading Skeleton Grid */}
              {isLoading && (
                <div
                  className={
                    isMusicMode
                      ? 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-x-4 gap-y-6'
                      : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-x-4 gap-y-6'
                  }
                >
                  {Array.from({ length: isMusicMode ? 15 : 12 }).map((_, idx) => (
                    <div key={idx} className="space-y-3 animate-pulse">
                      <div
                        className={`${
                          isMusicMode ? 'aspect-square' : 'aspect-video'
                        } w-full rounded-xl bg-zinc-200 dark:bg-zinc-800/80`}
                      />
                      <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-full bg-zinc-200 dark:bg-zinc-800/80 shrink-0" />
                        <div className="flex-1 space-y-2 py-0.5">
                          <div className="h-3.5 w-11/12 rounded bg-zinc-200 dark:bg-zinc-800/80" />
                          <div className="h-3.5 w-3/4 rounded bg-zinc-200 dark:bg-zinc-800/80" />
                          <div className="h-3 w-1/2 rounded bg-zinc-200 dark:bg-zinc-800/80" />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Empty State */}
              {!isLoading && !currentError && displayedItems.length === 0 && (
                <div className="theme-surface rounded-2xl p-10 border border-black/10 dark:border-white/15 text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-red-600/10 text-red-600 dark:text-red-400 mx-auto flex items-center justify-center">
                    <LottieIcon animationData={LOTTIE_EMPTY_MEDIA} className="w-9 h-9" />
                  </div>
                  <div className="text-base font-bold text-black dark:text-white">
                    {isMusicMode ? t.youtubeMusicEmptyTitle : t.youtubeEmptyTitle}
                  </div>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-sm mx-auto">{t.youtubeEmptyDesc}</p>
                </div>
              )}

              {/* YouTube Video Grid */}
              {!isLoading && displayedItems.length > 0 && (
                <>
                  {renderVideoGrid(displayedItems)}
                  {renderLoadMoreFooter(
                    currentLoadingMore,
                    currentHasMore,
                    () => void (activeQuery ? loadMoreSearch(true) : loadMoreFeed(true)),
                    feedOrSearchSentinelRef
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};
