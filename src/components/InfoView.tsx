import React, { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  Globe,
  Layers,
  Link2,
  Megaphone,
  Music,
  Palette,
  Play,
  Send,
  UserCheck,
  Youtube,
} from 'lucide-react';
import type { AppLanguage, TranslationDict } from '../i18n';
import { LottieIcon } from './LottieIcon';
import { LOTTIE_DOWNLOAD_PULSE, LOTTIE_EMPTY_MEDIA } from '../utils/lottieAnimations';
import { AnimeStaggerStrip } from './AnimeVisuals';

const PLATFORM_ICON_COLORS: Record<string, string> = {
  youtube: 'text-red-500',
  instagram: 'text-[#dd2a7b]',
  tiktok: 'text-cyan-400',
  x: 'text-sky-400',
  pinterest: 'text-[#e60023]',
  aparat: 'text-[#ed145b]',
  googleplay: 'text-emerald-500',
  telegram: 'text-[#0088cc]',
};

const BOT_ACCENTS: Record<
  TelegramBotEntry['icon'],
  { icon: string; badge: string; glow: string }
> = {
  media: {
    icon: 'text-[#0088cc]',
    badge: 'bg-[#0088cc]/10 dark:bg-[#0088cc]/15 border-[#0088cc]/25',
    glow: 'from-[#0088cc]/12',
  },
  music: {
    icon: 'text-[#1db954]',
    badge: 'bg-[#1db954]/10 dark:bg-[#1db954]/15 border-[#1db954]/25',
    glow: 'from-[#1db954]/12',
  },
  youtube: {
    icon: 'text-red-500',
    badge: 'bg-red-500/10 dark:bg-red-500/15 border-red-500/25',
    glow: 'from-red-500/12',
  },
  video: {
    icon: 'text-[#ff6b35]',
    badge: 'bg-[#ff6b35]/10 dark:bg-[#ff6b35]/15 border-[#ff6b35]/25',
    glow: 'from-[#ff6b35]/12',
  },
};

export interface AnnouncementItem {
  id: string;
  title: string;
  body: string;
  authorName: string;
  createdAt: number;
}

interface InfoViewProps {
  t: TranslationDict;
  language: AppLanguage;
  announcements: AnnouncementItem[];
}

interface TelegramBotEntry {
  brandTitle: string;
  subtitleKey: 'infoBotMediaDesc' | 'infoBotMusicDesc' | 'infoBotYoutubeDesc' | 'infoBotPhDesc';
  handle: string;
  url: string;
  icon: 'media' | 'music' | 'youtube' | 'video';
}

const CREATOR_CHANNEL_URL = 'https://t.me/GROVE_STREET_BOT1';
const CREATOR_CHANNEL_HANDLE = '@GROVE_STREET_BOT1';

const TELEGRAM_BOTS: TelegramBotEntry[] = [
  {
    brandTitle: 'Grove Media',
    subtitleKey: 'infoBotMediaDesc',
    handle: '@Groove_media_dl_bot',
    url: 'https://t.me/Groove_media_dl_bot',
    icon: 'media',
  },
  {
    brandTitle: 'Grove Music',
    subtitleKey: 'infoBotMusicDesc',
    handle: '@grove_SpotifyDl_bot',
    url: 'https://t.me/grove_SpotifyDl_bot',
    icon: 'music',
  },
  {
    brandTitle: 'Grove YouTube',
    subtitleKey: 'infoBotYoutubeDesc',
    handle: '@Grove_YoutubeDl_bot',
    url: 'https://t.me/Grove_YoutubeDl_bot',
    icon: 'youtube',
  },
  {
    brandTitle: 'Grove PH',
    subtitleKey: 'infoBotPhDesc',
    handle: '@Grove_phdl_bot',
    url: 'https://t.me/Grove_phdl_bot',
    icon: 'video',
  },
];

function formatAnnouncementDate(ts: number, language: AppLanguage): string {
  if (!ts) return '';
  try {
    const locale =
      language === 'fa'
        ? 'fa-IR'
        : language === 'ru'
          ? 'ru-RU'
          : language === 'zh'
            ? 'zh-CN'
            : 'en-US';
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleDateString();
  }
}

export const InfoView: React.FC<InfoViewProps> = ({ t, language, announcements }) => {
  const [showFeatures, setShowFeatures] = useState(false);
  const [featureFilter, setFeatureFilter] = useState<'all' | 'platforms' | 'general'>('all');

  const renderBotIcon = (kind: TelegramBotEntry['icon']) => {
    const colorClass = BOT_ACCENTS[kind].icon;
    switch (kind) {
      case 'music':
        return <Music className={`w-4 h-4 ${colorClass}`} />;
      case 'youtube':
        return <Youtube className={`w-4 h-4 ${colorClass}`} />;
      case 'video':
        return (
          <svg
            className={`w-5 h-5 ${colorClass}`}
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="2"
              y="4"
              width="20"
              height="16"
              rx="4.5"
              stroke="currentColor"
              strokeWidth="1.9"
            />
            <text
              x="12"
              y="15.2"
              textAnchor="middle"
              fill="currentColor"
              fontSize="9.5"
              fontWeight="800"
              fontFamily="'Grove Sans', system-ui, -apple-system, sans-serif"
              direction="ltr"
            >
              +18
            </text>
          </svg>
        );
      default:
        return <Bot className={`w-4 h-4 ${colorClass}`} />;
    }
  };

  const renderPlatformIcon = (
    id: TranslationDict['infoFeaturesPlatforms'][number]['id']
  ) => {
    const colorClass = PLATFORM_ICON_COLORS[id] || 'text-black dark:text-white';
    switch (id) {
      case 'youtube':
        return (
          <svg
            className={`w-4 h-4 ${colorClass}`}
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
          </svg>
        );
      case 'instagram':
        return (
          <svg
            className={`w-4 h-4 ${colorClass}`}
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
        );
      case 'tiktok':
        return (
          <svg
            className={`w-4 h-4 ${colorClass}`}
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1v-3.5a6.37 6.37 0 0 0-.79-.05A6.34 6.34 0 0 0 3.15 15a6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.34-6.34V8.87a8.16 8.16 0 0 0 4.76 1.52v-3.4a4.85 4.85 0 0 1-1-.3z" />
          </svg>
        );
      case 'x':
        return (
          <svg
            className={`w-4 h-4 ${colorClass}`}
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
          </svg>
        );
      case 'pinterest':
        return (
          <svg
            className={`w-4 h-4 ${colorClass}`}
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M12.017 2C6.486 2 2 6.486 2 12.017c0 4.249 2.64 7.878 6.364 9.338-.087-.793-.166-2.012.035-2.879.181-.781 1.169-4.956 1.169-4.956s-.298-.597-.298-1.48c0-1.387.804-2.422 1.805-2.422.851 0 1.262.639 1.262 1.405 0 .856-.545 2.136-.826 3.321-.235.993.498 1.803 1.477 1.803 1.773 0 3.136-1.87 3.136-4.568 0-2.388-1.716-4.058-4.167-4.058-2.838 0-4.504 2.129-4.504 4.33 0 .858.33 1.778.742 2.279.082.099.093.186.069.286-.076.313-.244.993-.277 1.132-.044.183-.145.222-.335.134-1.249-.581-2.03-2.407-2.03-3.874 0-3.154 2.292-6.052 6.608-6.052 3.469 0 6.165 2.473 6.165 5.776 0 3.447-2.173 6.22-5.19 6.22-1.013 0-1.965-.527-2.291-1.148l-.623 2.378c-.226.869-.835 1.958-1.244 2.621.937.29 1.931.446 2.962.446 5.531 0 10.017-4.486 10.017-10.017C22.034 6.486 17.548 2 12.017 2z" />
          </svg>
        );
      case 'aparat':
        return (
          <svg
            className="w-4 h-4"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              className={colorClass}
              fillRule="evenodd"
              d="M4.40 12.00a7.60 7.60 0 1 0 15.20 0a7.60 7.60 0 1 0 -15.20 0ZM10.95 12.00a1.05 1.05 0 1 0 2.10 0a1.05 1.05 0 1 0 -2.10 0ZM11.70 15.49a2.15 2.15 0 1 0 4.30 0a2.15 2.15 0 1 0 -4.30 0ZM6.36 13.85a2.15 2.15 0 1 0 4.30 0a2.15 2.15 0 1 0 -4.30 0ZM8.00 8.51a2.15 2.15 0 1 0 4.30 0a2.15 2.15 0 1 0 -4.30 0ZM13.34 10.15a2.15 2.15 0 1 0 4.30 0a2.15 2.15 0 1 0 -4.30 0Z"
            />
            <path
              className="text-zinc-800 dark:text-zinc-200"
              d="M19.54 16.24L18.77 18.77A3.95 3.95 0 0 1 13.83 21.40L11.30 20.62A8.65 8.65 0 0 0 19.54 16.24ZM7.76 19.54L5.23 18.77A3.95 3.95 0 0 1 2.60 13.83L3.38 11.30A8.65 8.65 0 0 0 7.76 19.54ZM4.46 7.76L5.23 5.23A3.95 3.95 0 0 1 10.17 2.60L12.70 3.38A8.65 8.65 0 0 0 4.46 7.76ZM16.24 4.46L18.77 5.23A3.95 3.95 0 0 1 21.40 10.17L20.62 12.70A8.65 8.65 0 0 0 16.24 4.46Z"
            />
          </svg>
        );
      case 'googleplay':
        return (
          <svg
            className={`w-4 h-4 ${colorClass}`}
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M3.61 1.814L13.793 12 3.61 22.186a.996.996 0 0 1-.61-.92V2.734a1 1 0 0 1 .61-.92zm10.89 10.893l2.302 2.302-10.937 6.333 8.635-8.635zm3.199-3.198l2.807 1.626a1 1 0 0 1 0 1.73l-2.808 1.626L15.206 12l2.493-2.491zM5.864 2.658L16.8 8.99l-2.302 2.302-8.634-8.634z" />
          </svg>
        );
      case 'telegram':
        return (
          <svg
            className={`w-4 h-4 ${colorClass}`}
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
          </svg>
        );
      default:
        return <Globe className={`w-4 h-4 ${colorClass}`} />;
    }
  };

  const renderGeneralIcon = (id: string) => {
    switch (id) {
      case 'download-flow':
        return <Link2 className="w-4 h-4 text-black dark:text-white" />;
      case 'player-tools':
        return <Play className="w-4 h-4 text-black dark:text-white" />;
      case 'account-history':
        return <UserCheck className="w-4 h-4 text-black dark:text-white" />;
      default:
        return <Palette className="w-4 h-4 text-black dark:text-white" />;
    }
  };

  const handleOpenPlatformFeatures = () => {
    setFeatureFilter('platforms');
    setShowFeatures(true);
  };

  return (
    <div className="max-w-4xl mx-auto pb-2 space-y-7">
      <div className="px-1 flex items-baseline justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-black dark:text-white">
          {t.infoTitle}
        </h1>
      </div>

      {/* Section 1: Hero Brand & Capabilities Showcase */}
      <section aria-labelledby="info-about">
        <div className="theme-surface rounded-3xl border relative overflow-hidden p-5 sm:p-6 space-y-5 transition-colors duration-300">
          <div
            aria-hidden="true"
            style={{
              background:
                'radial-gradient(circle at 12% 10%, var(--app-glow-top), transparent 55%), radial-gradient(circle at 88% 90%, var(--app-glow-bottom), transparent 55%)',
            }}
            className="pointer-events-none absolute inset-0 opacity-70"
          />

          <div className="relative space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <span className="w-12 h-12 rounded-2xl bg-gradient-to-b from-zinc-800 to-black dark:from-white dark:to-zinc-200 text-white dark:text-black flex items-center justify-center shrink-0 shadow-[0_6px_18px_rgba(0,0,0,0.22),inset_0_1px_0_rgba(255,255,255,0.28)] dark:shadow-[0_6px_20px_rgba(255,255,255,0.22),inset_0_1px_0_rgba(255,255,255,0.9)]">
                  <LottieIcon animationData={LOTTIE_DOWNLOAD_PULSE} className="w-7 h-7" />
                </span>
                <div className="min-w-0 space-y-0.5">
                  <h2
                    id="info-about"
                    className="grove-wordmark text-xl sm:text-2xl font-bold text-black dark:text-white tracking-tight"
                  >
                    Grove Save
                  </h2>
                  <p className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                    {t.aboutValue}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowFeatures((prev) => !prev)}
                aria-expanded={showFeatures}
                className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center justify-between sm:justify-center gap-2.5 hover:opacity-90 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap shrink-0"
              >
                <span className="inline-flex items-center gap-2">
                  <Layers className="w-3.5 h-3.5" />
                  <span>{t.infoFeaturesBtn}</span>
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform duration-200 ${
                    showFeatures ? 'rotate-180' : ''
                  }`}
                />
              </button>
            </div>

            <p className="text-xs sm:text-sm text-zinc-700 dark:text-zinc-300 leading-relaxed max-w-2xl">
              {t.infoAboutBody}
            </p>

            {/* Horizontal Scrollable Supported Platforms Strip */}
            <div className="pt-1">
              <AnimeStaggerStrip
                triggerKey="info-platforms"
                className="overflow-x-auto no-scrollbar snap-x snap-mandatory flex items-center gap-2.5 pb-1"
              >
                {t.infoFeaturesPlatforms.map((platform) => (
                  <button
                    key={platform.id}
                    type="button"
                    data-anime-item
                    onClick={handleOpenPlatformFeatures}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl border border-black/10 dark:border-white/12 bg-black/[0.03] dark:bg-white/[0.04] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] hover:border-black/20 dark:hover:border-white/25 flex items-center gap-2.5 shrink-0 snap-start transition-colors cursor-pointer whitespace-nowrap active:scale-[0.97]"
                  >
                    {renderPlatformIcon(platform.id)}
                    <span className="text-xs font-semibold text-black dark:text-white">
                      {platform.name}
                    </span>
                  </button>
                ))}
              </AnimeStaggerStrip>
            </div>
          </div>

          <AnimatePresence initial={false}>
            {showFeatures && (
              <motion.div
                key="app-features-panel"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.24, ease: 'easeOut' }}
                className="relative overflow-hidden"
              >
                <div className="pt-5 mt-1 border-t border-black/10 dark:border-white/10 space-y-6">
                  {/* Category Filter Segmented Control */}
                  <div
                    role="tablist"
                    aria-label={t.infoFeaturesBtn}
                    className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-black/[0.05] dark:bg-white/[0.06] max-w-md"
                  >
                    {(
                      [
                        { id: 'all', label: t.infoFeaturesTabAll },
                        { id: 'platforms', label: t.infoFeaturesTabPlatforms },
                        { id: 'general', label: t.infoFeaturesTabGeneral },
                      ] as const
                    ).map((tab) => {
                      const active = featureFilter === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setFeatureFilter(tab.id)}
                          className={`relative min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap truncate ${
                            active
                              ? 'text-white dark:text-black'
                              : 'text-zinc-600 dark:text-zinc-400 hover:text-black dark:hover:text-white'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="info-feature-tab-pill"
                              transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                              className="absolute inset-0 rounded-lg bg-black dark:bg-white shadow-xs"
                            />
                          )}
                          <span className="relative z-10">{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={featureFilter}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                      className="space-y-6"
                    >
                      {/* Section A: Supported Platforms */}
                      {(featureFilter === 'all' || featureFilter === 'platforms') && (
                        <div className="space-y-3">
                          <h3 className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                            {t.infoFeaturesPlatformsTitle}
                          </h3>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6">
                        {t.infoFeaturesPlatforms.map((platform) => (
                          <div
                            key={platform.id}
                            className="pt-4 border-t border-black/[0.08] dark:border-white/[0.08] space-y-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span className="w-9 h-9 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] flex items-center justify-center shrink-0">
                                {renderPlatformIcon(platform.id)}
                              </span>
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-black dark:text-white truncate">
                                  {platform.name}
                                </div>
                                <div className="text-[11px] text-zinc-600 dark:text-zinc-300 truncate">
                                  {platform.badge}
                                </div>
                              </div>
                            </div>
                            <ul className="space-y-1.5">
                              {platform.items.map((item, idx) => (
                                <li
                                  key={idx}
                                  className="flex items-start gap-2.5 text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed"
                                >
                                  <Check
                                    className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-400 mt-0.5 shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span>{item}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Section B: General Public Features */}
                  {(featureFilter === 'all' || featureFilter === 'general') && (
                    <div className="space-y-3">
                      <h3 className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                        {t.infoFeaturesGeneralTitle}
                      </h3>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6">
                        {t.infoFeaturesGeneral.map((group) => (
                          <div
                            key={group.id}
                            className="pt-4 border-t border-black/[0.08] dark:border-white/[0.08] space-y-3"
                          >
                            <div className="flex items-center gap-3">
                              <span className="w-9 h-9 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] flex items-center justify-center shrink-0">
                                {renderGeneralIcon(group.id)}
                              </span>
                              <div className="text-sm font-bold text-black dark:text-white">
                                {group.title}
                              </div>
                            </div>
                            <ul className="space-y-1.5">
                              {group.items.map((item, idx) => (
                                <li
                                  key={idx}
                                  className="flex items-start gap-2.5 text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed"
                                >
                                  <Check
                                    className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-400 mt-0.5 shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span>{item}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                        </div>
                      )}
                    </motion.div>
                  </AnimatePresence>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </section>

      {/* Section 2: Announcements Feed */}
      <section aria-labelledby="info-announcements">
        <div className="px-2 pb-2.5 flex items-center justify-between gap-2">
          <h2
            id="info-announcements"
            className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 flex items-center gap-2"
          >
            <Megaphone className="w-3.5 h-3.5" />
            <span>{t.announcementsTitle}</span>
          </h2>
          {announcements.length > 0 && (
            <span className="text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
              {announcements.length}
            </span>
          )}
        </div>

        <div className="theme-surface rounded-2xl border overflow-hidden transition-colors duration-300">
          {announcements.length === 0 ? (
            <div className="px-6 py-8 flex flex-col items-center justify-center gap-2 text-center">
              <LottieIcon animationData={LOTTIE_EMPTY_MEDIA} className="w-12 h-12 text-zinc-400 dark:text-zinc-400" />
              <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-300">
                {t.announcementsEmpty}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-black/10 dark:divide-white/10">
              {announcements.map((item) => (
                <article
                  key={item.id}
                  className="p-4 sm:p-5 space-y-2 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <h3 className="text-sm sm:text-[15px] font-semibold text-black dark:text-white">
                      {item.title || t.announcementsTitle}
                    </h3>
                    <time
                      dateTime={new Date(item.createdAt).toISOString()}
                      className="text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-300 shrink-0"
                    >
                      {formatAnnouncementDate(item.createdAt, language)}
                    </time>
                  </div>
                  <p className="text-xs sm:text-sm text-zinc-700 dark:text-zinc-300 leading-relaxed whitespace-pre-wrap break-words">
                    {item.body}
                  </p>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Section 3: Creator Team Telegram Channel */}
      <section aria-labelledby="info-channel">
        <h2
          id="info-channel"
          className="px-2 pb-2.5 text-xs font-semibold text-zinc-600 dark:text-zinc-300"
        >
          {t.infoChannelTitle}
        </h2>
        <motion.a
          href={CREATOR_CHANNEL_URL}
          target="_blank"
          rel="noopener noreferrer"
          whileHover={{ y: -2 }}
          whileTap={{ scale: 0.985 }}
          transition={{ type: 'spring', stiffness: 440, damping: 30 }}
          className="theme-surface group relative block rounded-2xl border p-4 sm:p-5 overflow-hidden hover:border-black/25 dark:hover:border-white/30 transition-colors duration-200"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#0088cc]/10 via-transparent to-transparent opacity-80 group-hover:opacity-100 transition-opacity"
          />
          <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3.5 min-w-0">
              <span className="w-12 h-12 rounded-2xl bg-[#0088cc]/12 dark:bg-[#0088cc]/20 border border-[#0088cc]/25 text-[#0088cc] flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105">
                <Send className="w-5 h-5" />
              </span>
              <div className="min-w-0 space-y-1">
                <div className="text-sm sm:text-base font-bold text-black dark:text-white truncate">
                  {t.infoChannelTitle}
                </div>
                <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed">
                  {t.infoChannelDesc}
                </p>
                <div
                  dir="ltr"
                  className="text-xs font-mono text-[#0088cc] dark:text-sky-400 text-start"
                >
                  {CREATOR_CHANNEL_HANDLE}
                </div>
              </div>
            </div>

            <span className="min-h-[44px] px-4 rounded-xl bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 group-hover:opacity-90 transition-opacity self-start sm:self-center">
              <span>{t.infoOpenTelegram}</span>
              <ArrowUpRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
            </span>
          </div>
        </motion.a>
      </section>

      {/* Section 4: Telegram Bots Grid */}
      <section aria-labelledby="info-bots">
        <div className="px-2 pb-2.5 space-y-0.5">
          <h2
            id="info-bots"
            className="text-xs font-semibold text-zinc-600 dark:text-zinc-300"
          >
            {t.infoBotsTitle}
          </h2>
          <p className="text-xs text-zinc-600 dark:text-zinc-300">
            {t.infoBotsDesc}
          </p>
        </div>

        <AnimeStaggerStrip triggerKey="info-bots" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {TELEGRAM_BOTS.map((bot) => {
            const accent = BOT_ACCENTS[bot.icon];
            return (
              <motion.a
                key={bot.url}
                data-anime-item
                href={bot.url}
                target="_blank"
                rel="noopener noreferrer"
                whileHover={{ y: -2 }}
                whileTap={{ scale: 0.985 }}
                transition={{ type: 'spring', stiffness: 460, damping: 30 }}
                className="theme-surface group relative rounded-2xl border p-4 min-h-[82px] flex items-center justify-between gap-3 overflow-hidden hover:border-black/25 dark:hover:border-white/30 transition-colors duration-200"
              >
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${accent.glow} via-transparent to-transparent opacity-60 group-hover:opacity-100 transition-opacity`}
                />
                <span className="relative flex items-center gap-3.5 min-w-0">
                  <span
                    className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105 ${accent.badge}`}
                  >
                    {renderBotIcon(bot.icon)}
                  </span>
                  <span className="min-w-0 space-y-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span
                        dir="ltr"
                        className="grove-wordmark text-sm font-bold text-black dark:text-white tracking-tight"
                      >
                        {bot.brandTitle}
                      </span>
                      <span
                        className="text-zinc-300 dark:text-zinc-700 text-xs"
                        aria-hidden="true"
                      >
                        •
                      </span>
                      <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
                        {t[bot.subtitleKey]}
                      </span>
                    </span>
                    <span
                      dir="ltr"
                      className="block text-[11px] font-mono text-zinc-600 dark:text-zinc-300 truncate text-start"
                    >
                      {bot.handle}
                    </span>
                  </span>
                </span>
                <ArrowUpRight className="relative w-4 h-4 text-zinc-500 dark:text-zinc-300 group-hover:text-black dark:group-hover:text-white transition-all duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 shrink-0" />
              </motion.a>
            );
          })}
        </AnimeStaggerStrip>
      </section>
    </div>
  );
};
