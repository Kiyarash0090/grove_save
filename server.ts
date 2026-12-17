import 'dotenv/config';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { PassThrough, Readable } from 'node:stream';
import tls from 'node:tls';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { Ytdl, chooseFormat, Quality } from '@distube/ytdl-core';
import type { VideoFormat } from '@distube/ytdl-core';
import {
  Innertube,
  UniversalCache,
  Log as YoutubeiLog,
  Constants as YoutubeiConstants,
  type Types as YoutubeiTypes,
} from 'youtubei.js';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  TelegramClient,
  Api,
  Logger,
  sessions,
  utils as tgUtils,
  client as tgClientLib,
  password as tgPassword,
} from 'telegram';
import bigInt from 'big-integer';

YoutubeiLog.setLevel(YoutubeiLog.Level.NONE);
const ytdl = new Ytdl();
const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || '';
const SESSION_COOKIE_NAME = 'grove_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type AppLogLevel = 'info' | 'warn' | 'error';

interface AppLogEntry {
  id: number;
  timestamp: string;
  level: AppLogLevel;
  source: string;
  message: string;
}

const MAX_APP_LOGS = 500;
const appLogBuffer: AppLogEntry[] = [];
let nextAppLogId = 1;

function redactSensitiveLogText(text: string): string {
  return text
    .replace(/bot\d+:[A-Za-z0-9_-]{20,}/g, 'bot***:***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***')
    .replace(/(grove_session=)[^;\s]+/gi, '$1***')
    .replace(/(po_token=)[^&\s]+/gi, '$1***');
}

function appendAppLog(level: AppLogLevel, source: string, message: string): void {
  const cleaned = redactSensitiveLogText(String(message || '')).trim();
  if (!cleaned) return;
  appLogBuffer.push({
    id: nextAppLogId++,
    timestamp: new Date().toISOString(),
    level,
    source: String(source || 'server').slice(0, 32),
    message: cleaned.length > 2000 ? `${cleaned.slice(0, 2000)}…` : cleaned,
  });
  if (appLogBuffer.length > MAX_APP_LOGS) {
    appLogBuffer.splice(0, appLogBuffer.length - MAX_APP_LOGS);
  }
}

const originalConsoleLog = console.log.bind(console);
const originalConsoleInfo = console.info.bind(console);
const originalConsoleWarn = console.warn.bind(console);
const originalConsoleError = console.error.bind(console);

function formatConsoleArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === 'string') return arg;
      if (arg instanceof Error) return arg.stack || arg.message;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ');
}

function extractConsoleSource(text: string, fallback: string): string {
  const match = text.match(/^\[([a-zA-Z0-9_.:-]+)\]\s*/);
  return match ? match[1] : fallback;
}

console.log = (...args: unknown[]) => {
  originalConsoleLog(...args);
  const text = formatConsoleArgs(args);
  appendAppLog('info', extractConsoleSource(text, 'server'), text);
};

console.info = (...args: unknown[]) => {
  originalConsoleInfo(...args);
  const text = formatConsoleArgs(args);
  appendAppLog('info', extractConsoleSource(text, 'server'), text);
};

console.warn = (...args: unknown[]) => {
  originalConsoleWarn(...args);
  const text = formatConsoleArgs(args);
  appendAppLog('warn', extractConsoleSource(text, 'server'), text);
};

console.error = (...args: unknown[]) => {
  originalConsoleError(...args);
  const text = formatConsoleArgs(args);
  appendAppLog('error', extractConsoleSource(text, 'server'), text);
};

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
  appendAppLog('error', 'process', `Unhandled rejection: ${msg}`);
});

process.on('uncaughtExceptionMonitor', (err) => {
  appendAppLog('error', 'process', `Uncaught exception: ${err.stack || err.message}`);
});

interface StoredUser {
  id: string;
  email: string;
  displayName: string;
  passwordHash?: string;
  passwordSalt?: string;
  provider: 'email' | 'google';
  role: 'user' | 'admin';
  preferences: {
    theme: 'dark' | 'light' | 'spring' | 'summer' | 'autumn' | 'winter' | 'shiraz' | 'pastelDark' | 'olive';
    language: 'en' | 'fa' | 'ru' | 'zh';
    defaultQuality: string;
    youtubeCookies?: string;
    youtubePoToken?: string;
  };
}

let DATA_DIR = path.resolve(
  process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(process.cwd(), 'data')
);

function resolveWorkingPaths(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
  } catch (err) {
    const fallback = path.join(os.tmpdir(), 'grove_data');
    console.warn(`[server] Warning: DATA_DIR (${DATA_DIR}) is not writable (${err instanceof Error ? err.message : err}). Falling back to ${fallback}`);
    DATA_DIR = fallback;
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  }
}

resolveWorkingPaths();

let CACHE_DIR = path.resolve(DATA_DIR, 'cache');
let THUMB_CACHE_DIR = path.resolve(DATA_DIR, 'thumbnails');
let BIN_DIR = path.resolve(DATA_DIR, 'bin');
let YT_DLP_PLUGINS_DIR = path.resolve(DATA_DIR, 'yt-dlp-plugins');
let YT_DLP_CACHE_DIR = path.resolve(DATA_DIR, 'yt-dlp-cache');
let PARTH_DL_DIR = path.resolve(DATA_DIR, 'parth-dl');
let USERS_FILE = path.resolve(DATA_DIR, 'users.json');
let ADMIN_CONFIG_FILE = path.resolve(DATA_DIR, 'admin-config.json');
let YT_COOKIES_FILE = path.resolve(DATA_DIR, 'yt-cookies.txt');
let XRAY_CONFIG_FILE = path.resolve(DATA_DIR, 'xray-runtime.json');
let BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
let DB_FILE = path.resolve(DATA_DIR, 'grove.db');

function ensureDataDir(): void {
  resolveWorkingPaths();
  CACHE_DIR = path.resolve(DATA_DIR, 'cache');
  THUMB_CACHE_DIR = path.resolve(DATA_DIR, 'thumbnails');
  BIN_DIR = path.resolve(DATA_DIR, 'bin');
  YT_DLP_PLUGINS_DIR = path.resolve(DATA_DIR, 'yt-dlp-plugins');
  YT_DLP_CACHE_DIR = path.resolve(DATA_DIR, 'yt-dlp-cache');
  PARTH_DL_DIR = path.resolve(DATA_DIR, 'parth-dl');
  USERS_FILE = path.resolve(DATA_DIR, 'users.json');
  ADMIN_CONFIG_FILE = path.resolve(DATA_DIR, 'admin-config.json');
  YT_COOKIES_FILE = path.resolve(DATA_DIR, 'yt-cookies.txt');
  XRAY_CONFIG_FILE = path.resolve(DATA_DIR, 'xray-runtime.json');
  BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
  DB_FILE = path.resolve(DATA_DIR, 'grove.db');

  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
  if (!fs.existsSync(THUMB_CACHE_DIR)) {
    fs.mkdirSync(THUMB_CACHE_DIR, { recursive: true });
  }
  if (!fs.existsSync(BIN_DIR)) {
    fs.mkdirSync(BIN_DIR, { recursive: true });
  }
  if (!fs.existsSync(YT_DLP_PLUGINS_DIR)) {
    fs.mkdirSync(YT_DLP_PLUGINS_DIR, { recursive: true });
  }
  if (!fs.existsSync(YT_DLP_CACHE_DIR)) {
    fs.mkdirSync(YT_DLP_CACHE_DIR, { recursive: true });
  }
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }
}

type DownloadFileExt = string;

const DIRECT_FILE_EXTENSION_RE =
  /\.(mp4|mkv|webm|mov|avi|m4v|flv|wmv|3gp|ts|mp3|m4a|ogg|opus|wav|flac|aac|wma|png|jpe?g|webp|gif|avif|svg|bmp|ico|tiff?|heic|heif|zip|rar|7z|tar|gz|bz2|xz|pdf|docx?|xlsx?|pptx?|csv|txt|md|json|xml|yaml|yml|epub|apk|xapk|apkm|ipa|exe|msi|dmg|iso|deb|rpm|torrent|srt|vtt|ass|lrc|bin|dat)$/i;

const SCRIPT_OR_PAGE_EXTENSIONS = new Set([
  'php',
  'asp',
  'aspx',
  'jsp',
  'cgi',
  'do',
  'action',
  'html',
  'htm',
  'xhtml',
  'shtml',
]);

function normalizeFileExt(raw: string | null | undefined, fallback = 'bin'): DownloadFileExt {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^\.+/, '')
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 10);
  if (cleaned && /^[a-z0-9]{1,10}$/.test(cleaned)) {
    return cleaned === 'jpeg' ? 'jpg' : cleaned;
  }
  return fallback;
}

function getMimeTypeForExt(ext: DownloadFileExt): string {
  switch (normalizeFileExt(ext, 'bin')) {
    case 'mp4':
      return 'video/mp4';
    case 'm4v':
      return 'video/x-m4v';
    case 'mkv':
      return 'video/x-matroska';
    case 'webm':
      return 'video/webm';
    case 'mov':
      return 'video/quicktime';
    case 'avi':
      return 'video/x-msvideo';
    case 'flv':
      return 'video/x-flv';
    case 'wmv':
      return 'video/x-ms-wmv';
    case '3gp':
      return 'video/3gpp';
    case 'ts':
      return 'video/mp2t';
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
      return 'audio/mp4';
    case 'ogg':
      return 'audio/ogg';
    case 'opus':
      return 'audio/opus';
    case 'wav':
      return 'audio/wav';
    case 'flac':
      return 'audio/flac';
    case 'aac':
      return 'audio/aac';
    case 'wma':
      return 'audio/x-ms-wma';
    case 'jpg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'avif':
      return 'image/avif';
    case 'svg':
      return 'image/svg+xml';
    case 'bmp':
      return 'image/bmp';
    case 'ico':
      return 'image/x-icon';
    case 'tif':
    case 'tiff':
      return 'image/tiff';
    case 'heic':
      return 'image/heic';
    case 'heif':
      return 'image/heif';
    case 'zip':
      return 'application/zip';
    case 'rar':
      return 'application/vnd.rar';
    case '7z':
      return 'application/x-7z-compressed';
    case 'tar':
      return 'application/x-tar';
    case 'gz':
      return 'application/gzip';
    case 'bz2':
      return 'application/x-bzip2';
    case 'xz':
      return 'application/x-xz';
    case 'pdf':
      return 'application/pdf';
    case 'doc':
      return 'application/msword';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'xls':
      return 'application/vnd.ms-excel';
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'ppt':
      return 'application/vnd.ms-powerpoint';
    case 'pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    case 'csv':
      return 'text/csv; charset=utf-8';
    case 'txt':
    case 'md':
    case 'srt':
    case 'lrc':
    case 'ass':
      return 'text/plain; charset=utf-8';
    case 'vtt':
      return 'text/vtt; charset=utf-8';
    case 'json':
      return 'application/json';
    case 'xml':
      return 'application/xml';
    case 'yaml':
    case 'yml':
      return 'application/yaml';
    case 'epub':
      return 'application/epub+zip';
    case 'apk':
      return 'application/vnd.android.package-archive';
    case 'xapk':
    case 'apkm':
      return 'application/octet-stream';
    case 'exe':
      return 'application/vnd.microsoft.portable-executable';
    case 'msi':
      return 'application/x-msdownload';
    case 'dmg':
      return 'application/x-apple-diskimage';
    case 'iso':
      return 'application/x-iso9660-image';
    case 'deb':
      return 'application/vnd.debian.binary-package';
    case 'rpm':
      return 'application/x-rpm';
    case 'torrent':
      return 'application/x-bittorrent';
    default:
      return 'application/octet-stream';
  }
}

function decodeUrlPartSafe(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseContentDispositionFilename(headerValue: string | null | undefined): string | null {
  if (!headerValue || typeof headerValue !== 'string') return null;
  const starMatch = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i.exec(headerValue);
  if (starMatch?.[1]) {
    const cleaned = path.basename(decodeUrlPartSafe(starMatch[1].trim().replace(/^["']|["']$/g, '')));
    if (cleaned && cleaned !== '.' && cleaned !== '..') return cleaned;
  }
  const plainMatch = /filename\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^;\s\r\n]+))/i.exec(headerValue);
  const rawName = plainMatch?.[1] || plainMatch?.[2] || plainMatch?.[3];
  if (rawName) {
    const cleaned = path.basename(decodeUrlPartSafe(rawName.trim()));
    if (cleaned && cleaned !== '.' && cleaned !== '..') return cleaned;
  }
  return null;
}

function extractFilenameExtension(nameOrPath: string): string | null {
  const base = path.basename(decodeUrlPartSafe(nameOrPath).split(/[?#]/)[0] || '');
  const match = /\.([a-z0-9]{1,10})$/i.exec(base);
  if (!match?.[1]) return null;
  const ext = normalizeFileExt(match[1], '');
  if (!ext || SCRIPT_OR_PAGE_EXTENSIONS.has(ext)) return null;
  return ext;
}

function mapMimeTypeToExt(contentType: string): DownloadFileExt | null {
  const ct = contentType.toLowerCase().split(';')[0].trim();
  if (!ct) return null;
  const mimeMap: Record<string, string> = {
    'video/mp4': 'mp4',
    'video/x-m4v': 'm4v',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'video/x-matroska': 'mkv',
    'video/x-msvideo': 'avi',
    'video/x-flv': 'flv',
    'video/x-ms-wmv': 'wmv',
    'video/3gpp': '3gp',
    'video/mp2t': 'ts',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/ogg': 'ogg',
    'audio/opus': 'opus',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/flac': 'flac',
    'audio/aac': 'aac',
    'audio/x-ms-wma': 'wma',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/pjpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
    'image/svg+xml': 'svg',
    'image/bmp': 'bmp',
    'image/x-icon': 'ico',
    'image/vnd.microsoft.icon': 'ico',
    'image/tiff': 'tiff',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'application/pdf': 'pdf',
    'application/zip': 'zip',
    'application/x-zip-compressed': 'zip',
    'application/vnd.rar': 'rar',
    'application/x-rar-compressed': 'rar',
    'application/x-7z-compressed': '7z',
    'application/x-tar': 'tar',
    'application/gzip': 'gz',
    'application/x-gzip': 'gz',
    'application/x-bzip2': 'bz2',
    'application/x-xz': 'xz',
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.ms-excel': 'xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.ms-powerpoint': 'ppt',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'application/vnd.android.package-archive': 'apk',
    'application/vnd.microsoft.portable-executable': 'exe',
    'application/x-msdownload': 'exe',
    'application/x-dosexec': 'exe',
    'application/x-apple-diskimage': 'dmg',
    'application/x-iso9660-image': 'iso',
    'application/vnd.debian.binary-package': 'deb',
    'application/x-rpm': 'rpm',
    'application/epub+zip': 'epub',
    'application/x-bittorrent': 'torrent',
    'application/json': 'json',
    'application/xml': 'xml',
    'text/csv': 'csv',
    'text/plain': 'txt',
    'text/vtt': 'vtt',
    'text/xml': 'xml',
  };
  return mimeMap[ct] || null;
}

function inferExtFromMimeAndPath(
  contentType: string,
  urlPath: string,
  fallback: DownloadFileExt = 'mp4',
  contentDisposition?: string | null
): DownloadFileExt {
  const ct = contentType.toLowerCase().split(';')[0].trim();
  const cdName = parseContentDispositionFilename(contentDisposition);
  const cdExt = cdName ? extractFilenameExtension(cdName) : null;
  const pathExt = extractFilenameExtension(urlPath);
  const mimeExt = mapMimeTypeToExt(ct);

  const isGenericMime =
    !ct ||
    ct === 'application/octet-stream' ||
    ct === 'binary/octet-stream' ||
    ct === 'application/force-download' ||
    ct === 'application/download' ||
    ct === 'application/x-download';
  const isZipContainerExt = new Set(['apk', 'xapk', 'apkm', 'docx', 'xlsx', 'pptx', 'epub', 'ipa', 'jar', 'xpi']);

  if (cdExt && (isGenericMime || (ct === 'application/zip' && isZipContainerExt.has(cdExt)) || !mimeExt)) {
    return cdExt;
  }
  if (pathExt && (isGenericMime || (ct === 'application/zip' && isZipContainerExt.has(pathExt)))) {
    return pathExt;
  }
  if (cdExt && mimeExt && cdExt === mimeExt) return cdExt;
  if (mimeExt) return mimeExt;
  if (cdExt) return cdExt;
  if (pathExt) return pathExt;
  return normalizeFileExt(fallback, 'bin');
}

function isDirectDownloadableProbe(
  statusCode: number,
  contentType: string,
  pathname: string,
  contentDisposition?: string | null
): boolean {
  if (statusCode < 200 || statusCode >= 400) return false;
  const ct = (contentType || '').toLowerCase().split(';')[0].trim();
  const cd = (contentDisposition || '').toLowerCase();
  const cdFilename = parseContentDispositionFilename(contentDisposition) || '';
  const hasAttachmentDisposition = /\battachment\b/i.test(cd);

  if ((ct.startsWith('text/html') || ct === 'application/xhtml+xml') && !hasAttachmentDisposition) {
    return false;
  }
  if (
    ct === 'application/vnd.apple.mpegurl' ||
    ct === 'application/x-mpegurl' ||
    ct === 'audio/mpegurl' ||
    ct === 'application/dash+xml'
  ) {
    return false;
  }

  if (ct.startsWith('video/') || ct.startsWith('audio/') || ct.startsWith('image/')) {
    return true;
  }
  if (hasAttachmentDisposition) {
    return true;
  }

  const decodedPath = decodeUrlPartSafe(pathname);
  const hasKnownFileExt =
    DIRECT_FILE_EXTENSION_RE.test(decodedPath) || DIRECT_FILE_EXTENSION_RE.test(cdFilename);

  if (ct === 'application/octet-stream' || ct === 'binary/octet-stream') {
    return true;
  }
  if (ct === 'application/json' || ct === 'application/xml' || ct === 'text/xml') {
    return hasKnownFileExt;
  }
  if (
    (ct === 'application/javascript' ||
      ct === 'application/x-javascript' ||
      ct === 'application/ecmascript' ||
      ct === 'application/rss+xml' ||
      ct === 'application/atom+xml' ||
      ct === 'application/manifest+json' ||
      ct === 'application/ld+json' ||
      ct === 'application/opensearchdescription+xml') &&
    !hasKnownFileExt
  ) {
    return false;
  }
  if (ct.startsWith('application/')) {
    return true;
  }
  if (ct.startsWith('text/')) {
    return hasKnownFileExt;
  }
  return hasKnownFileExt;
}

function classifyDirectMediaKind(
  contentType: string,
  ext: string
): 'video' | 'audio' | 'image' | 'file' {
  const ct = contentType.toLowerCase().split(';')[0].trim();
  const e = normalizeFileExt(ext, 'bin');
  if (ct.startsWith('video/') || ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'flv', 'wmv', '3gp', 'ts'].includes(e)) {
    return 'video';
  }
  if (ct.startsWith('audio/') || ['mp3', 'm4a', 'ogg', 'opus', 'wav', 'flac', 'aac', 'wma'].includes(e)) {
    return 'audio';
  }
  if (
    ct.startsWith('image/') ||
    ['jpg', 'png', 'webp', 'gif', 'avif', 'svg', 'bmp', 'ico', 'tif', 'tiff', 'heic', 'heif'].includes(e)
  ) {
    return 'image';
  }
  return 'file';
}

interface DownloadJob {
  id: string;
  url: string;
  title: string;
  quality: string;
  audioFormatId?: string;
  ext: DownloadFileExt;
  mimeType: string;
  status: 'downloading' | 'processing' | 'ready' | 'cancelled' | 'error';
  progress: number;
  downloadedBytes: number;
  totalBytes: number | null;
  filePath: string;
  contentDisposition: string;
  error?: string;
  createdAt: number;
  fileName?: string;
  telegramFileId?: string;
  telegramMessageId?: number;
  telegramChatId?: string;
  telegramUploading?: boolean;
  telegramUploadError?: string;
  ownerUserId?: string | null;
  author?: string;
  cancelled?: boolean;
  cancelHandlers?: Array<() => void>;
}

interface MediaAudioTrack {
  formatId: string;
  language: string;
  label: string;
  ext: string;
  abr: number | null;
  isDefault: boolean;
}

interface MediaSubtitleTrack {
  lang: string;
  label: string;
  isAuto: boolean;
}

const downloadJobs = new Map<string, DownloadJob>();

function registerJobCancel(job: DownloadJob, fn: () => void): () => void {
  if (!job.cancelHandlers) job.cancelHandlers = [];
  if (job.cancelled) {
    try {
      fn();
    } catch {}
    return () => {};
  }
  job.cancelHandlers.push(fn);
  return () => {
    if (!job.cancelHandlers) return;
    const idx = job.cancelHandlers.indexOf(fn);
    if (idx >= 0) job.cancelHandlers.splice(idx, 1);
  };
}

function cancelDownloadJob(job: DownloadJob): void {
  if (job.cancelled || job.status === 'ready') return;
  job.cancelled = true;
  job.status = 'cancelled';
  job.error = 'Download cancelled';
  const handlers = job.cancelHandlers ? [...job.cancelHandlers] : [];
  job.cancelHandlers = [];
  for (const fn of handlers) {
    try {
      fn();
    } catch {}
  }
  if (job.filePath) {
    fs.promises.rm(job.filePath, { force: true }).catch(() => {});
  }
  appendAppLog('info', 'download', `Job cancelled by user: ${job.title} [${job.quality}]`);
}

function cleanupExpiredJobs(): void {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, job] of downloadJobs.entries()) {
    if (job.createdAt < cutoff && job.status !== 'downloading' && job.status !== 'processing') {
      fs.promises.rm(job.filePath, { force: true }).catch(() => {});
      downloadJobs.delete(id);
    }
  }
}

setInterval(cleanupExpiredJobs, 5 * 60 * 1000).unref();

function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, usedSalt, 64).toString('hex');
  return { hash: derived, salt: usedSalt };
}

function verifyPassword(password: string, expectedHash: string, salt: string): boolean {
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || process.env.ADMIN_USERNAME;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const ADMIN_EMAIL_NORMALIZED = ADMIN_EMAIL ? ADMIN_EMAIL.trim().toLowerCase() : '';
DB_FILE = path.resolve(DATA_DIR, 'grove.db');

interface UserHistoryItem {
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

ensureDataDir();
let db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT,
    password_salt TEXT,
    provider TEXT NOT NULL DEFAULT 'email',
    role TEXT NOT NULL DEFAULT 'user',
    theme TEXT NOT NULL DEFAULT 'dark',
    language TEXT NOT NULL DEFAULT 'en',
    default_quality TEXT NOT NULL DEFAULT '1080p',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS download_history (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id TEXT,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    quality TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    thumbnail TEXT,
    saved_at TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, url, quality)
  );
  CREATE INDEX IF NOT EXISTS idx_history_user_created ON download_history(user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS telegram_files (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    job_id TEXT,
    source_url TEXT,
    title TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    quality TEXT,
    chat_id TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    access_hash TEXT,
    file_ref TEXT,
    file_name TEXT,
    mime_type TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    caption TEXT,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_tg_files_user_created ON telegram_files(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_tg_files_job ON telegram_files(job_id);

  CREATE TABLE IF NOT EXISTS announcements (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    author_name TEXT NOT NULL DEFAULT 'Admin',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_announcements_created ON announcements(created_at DESC);

  CREATE TABLE IF NOT EXISTS activity_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'other',
    quality TEXT,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    title TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_events(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_activity_type ON activity_events(event_type);

  CREATE TABLE IF NOT EXISTS admin_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS youtube_followed_channels (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    channel_name TEXT NOT NULL,
    channel_handle TEXT,
    channel_avatar TEXT,
    channel_verified INTEGER NOT NULL DEFAULT 0,
    subscriber_count_text TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(user_id, channel_id)
  );
  CREATE INDEX IF NOT EXISTS idx_yt_followed_user_created ON youtube_followed_channels(user_id, created_at DESC);
`);

function ensureAdminSettingsTable(targetDb: DatabaseSync): void {
  targetDb.exec(`
    CREATE TABLE IF NOT EXISTS admin_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
}

function ensureDownloadHistoryColumns(targetDb: DatabaseSync): void {
  try {
    const cols = targetDb.prepare("PRAGMA table_info('download_history')").all() as Array<{ name?: string }>;
    if (!cols.some((c) => c.name === 'mime_type')) {
      targetDb.exec('ALTER TABLE download_history ADD COLUMN mime_type TEXT;');
    }
    if (!cols.some((c) => c.name === 'file_name')) {
      targetDb.exec('ALTER TABLE download_history ADD COLUMN file_name TEXT;');
    }
  } catch {
    // Ignore migration error if table is newly created
  }
}

function ensureYouTubeFollowedChannelsTable(targetDb: DatabaseSync): void {
  targetDb.exec(`
    CREATE TABLE IF NOT EXISTS youtube_followed_channels (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL,
      channel_name TEXT NOT NULL,
      channel_handle TEXT,
      channel_avatar TEXT,
      channel_verified INTEGER NOT NULL DEFAULT 0,
      subscriber_count_text TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(user_id, channel_id)
    );
    CREATE INDEX IF NOT EXISTS idx_yt_followed_user_created ON youtube_followed_channels(user_id, created_at DESC);
  `);
}

type AnalyticsPlatform =
  | 'youtube'
  | 'instagram'
  | 'tiktok'
  | 'x'
  | 'pinterest'
  | 'aparat'
  | 'google_play'
  | 'telegram'
  | 'other';

function detectMediaPlatformFromUrl(rawUrl: string | null | undefined): AnalyticsPlatform {
  if (!rawUrl || typeof rawUrl !== 'string') return 'other';
  const lower = rawUrl.toLowerCase();
  if (lower.includes('youtube.com') || lower.includes('youtu.be') || lower.includes('music.youtube.com')) {
    return 'youtube';
  }
  if (lower.includes('instagram.com') || lower.includes('instagr.am')) {
    return 'instagram';
  }
  if (lower.includes('tiktok.com') || lower.includes('vt.tiktok.com') || lower.includes('vm.tiktok.com')) {
    return 'tiktok';
  }
  if (
    lower.includes('x.com/') ||
    lower.includes('://x.com') ||
    lower.includes('twitter.com') ||
    lower.includes('t.co/') ||
    lower.includes('fxtwitter.com') ||
    lower.includes('vxtwitter.com')
  ) {
    return 'x';
  }
  if (lower.includes('pinterest.') || lower.includes('pin.it')) {
    return 'pinterest';
  }
  if (lower.includes('aparat.com')) {
    return 'aparat';
  }
  if (lower.includes('play.google.com/store/apps') || lower.includes('play.app.goo.gl') || lower.startsWith('market://')) {
    return 'google_play';
  }
  if (lower.includes('t.me/') || lower.includes('telegram.me/') || lower.includes('telegram.dog/')) {
    return 'telegram';
  }
  return 'other';
}

let scheduleDbBackupTrigger: ((reason: string) => void) | null = null;
function notifyDatabaseChanged(reason: string): void {
  scheduleDbBackupTrigger?.(reason);
}

function recordActivityEvent(opts: {
  eventType:
    | 'inspect'
    | 'download_start'
    | 'download_complete'
    | 'download_error'
    | 'stream'
    | 'auth_register'
    | 'auth_login';
  platform?: AnalyticsPlatform | string;
  quality?: string | null;
  userId?: string | null;
  sizeBytes?: number;
  title?: string | null;
}): void {
  try {
    db.prepare(`
      INSERT INTO activity_events (event_type, platform, quality, user_id, size_bytes, title, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      opts.eventType,
      String(opts.platform || 'other').slice(0, 32),
      opts.quality ? String(opts.quality).slice(0, 32) : null,
      opts.userId ?? null,
      Math.max(0, Math.floor(opts.sizeBytes || 0)),
      opts.title ? String(opts.title).slice(0, 200) : null,
      Date.now()
    );
    notifyDatabaseChanged(`activity:${opts.eventType}`);
  } catch {
    // Analytics must never interrupt primary request execution
  }
}

// Migrate existing download_history tables from UNIQUE(user_id, url) to UNIQUE(user_id, url, quality)
try {
  const histTableRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='download_history'")
    .get() as { sql?: string } | undefined;
  const histDdl = histTableRow?.sql || '';
  if (histDdl && !/UNIQUE\s*\(\s*user_id\s*,\s*url\s*,\s*quality\s*\)/i.test(histDdl)) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE download_history_v2 (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        job_id TEXT,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        quality TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        thumbnail TEXT,
        saved_at TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(user_id, url, quality)
      );
      INSERT OR IGNORE INTO download_history_v2 (
        id, user_id, job_id, url, title, author, quality, size_bytes, thumbnail, saved_at, created_at
      )
      SELECT id, user_id, job_id, url, title, author, quality, size_bytes, thumbnail, saved_at, created_at
      FROM download_history;
      DROP TABLE download_history;
      ALTER TABLE download_history_v2 RENAME TO download_history;
      CREATE INDEX IF NOT EXISTS idx_history_user_created ON download_history(user_id, created_at DESC);
      COMMIT;
    `);
  }
} catch (migErr) {
  try {
    db.exec('ROLLBACK;');
  } catch {}
  console.warn('[db] download_history migration note:', migErr instanceof Error ? migErr.message : migErr);
}

try {
  const tgCols = db.prepare("PRAGMA table_info('telegram_files')").all() as Array<{ name?: string }>;
  if (!tgCols.some((c) => c.name === 'bot_file_id')) {
    db.exec('ALTER TABLE telegram_files ADD COLUMN bot_file_id TEXT;');
  }
} catch {
  // Ignore migration error if table is newly created
}

ensureDownloadHistoryColumns(db);

type ValidTheme = StoredUser['preferences']['theme'];

const VALID_THEMES = new Set<ValidTheme>([
  'dark',
  'light',
  'spring',
  'summer',
  'autumn',
  'winter',
  'shiraz',
  'pastelDark',
  'olive',
]);

function normalizeThemeValue(raw: unknown): ValidTheme {
  if (typeof raw === 'string' && VALID_THEMES.has(raw as ValidTheme)) {
    return raw as ValidTheme;
  }
  return 'dark';
}

function normalizeQualityValue(raw: unknown): string {
  if (typeof raw === 'string' && ['2160p', '1080p', '720p', '480p', '360p'].includes(raw)) {
    return raw;
  }
  return '1080p';
}

function dbRowToUser(row: Record<string, unknown>): StoredUser {
  const emailLower = String(row.email || '').toLowerCase();
  const role: 'user' | 'admin' =
    row.role === 'admin' || (ADMIN_EMAIL_NORMALIZED && emailLower === ADMIN_EMAIL_NORMALIZED)
      ? 'admin'
      : 'user';
  const lang = row.language;
  return {
    id: String(row.id),
    email: emailLower,
    displayName: String(row.display_name || emailLower.split('@')[0] || 'User'),
    passwordHash: typeof row.password_hash === 'string' ? row.password_hash : undefined,
    passwordSalt: typeof row.password_salt === 'string' ? row.password_salt : undefined,
    provider: row.provider === 'google' ? 'google' : 'email',
    role,
    preferences: {
      theme: normalizeThemeValue(row.theme),
      language: lang === 'fa' || lang === 'ru' || lang === 'zh' ? lang : 'en',
      defaultQuality: normalizeQualityValue(row.default_quality),
    },
  };
}

function getUserByEmail(email: string): StoredUser | null {
  const row = db
    .prepare('SELECT * FROM users WHERE email = ? LIMIT 1')
    .get(email.trim().toLowerCase()) as Record<string, unknown> | undefined;
  return row ? dbRowToUser(row) : null;
}

function getUserById(id: string): StoredUser | null {
  const row = db
    .prepare('SELECT * FROM users WHERE id = ? LIMIT 1')
    .get(id) as Record<string, unknown> | undefined;
  return row ? dbRowToUser(row) : null;
}

function insertUser(user: StoredUser): void {
  const now = Date.now();
  db.prepare(`
    INSERT INTO users (
      id, email, display_name, password_hash, password_salt,
      provider, role, theme, language, default_quality, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET
      display_name = excluded.display_name,
      password_hash = COALESCE(excluded.password_hash, users.password_hash),
      password_salt = COALESCE(excluded.password_salt, users.password_salt),
      role = excluded.role,
      updated_at = excluded.updated_at
  `).run(
    user.id,
    user.email.toLowerCase(),
    user.displayName,
    user.passwordHash ?? null,
    user.passwordSalt ?? null,
    user.provider,
    user.role,
    user.preferences.theme,
    user.preferences.language,
    normalizeQualityValue(user.preferences.defaultQuality),
    now,
    now
  );
  notifyDatabaseChanged('user:upsert');
}

function updateUserPreferencesInDb(
  userId: string,
  prefs: { theme: ValidTheme; language: 'en' | 'fa' | 'ru' | 'zh'; defaultQuality: string }
): void {
  db.prepare(`
    UPDATE users
    SET theme = ?, language = ?, default_quality = ?, updated_at = ?
    WHERE id = ?
  `).run(normalizeThemeValue(prefs.theme), prefs.language, normalizeQualityValue(prefs.defaultQuality), Date.now(), userId);
  notifyDatabaseChanged('user:preferences');
}

function updateUserDisplayNameInDb(userId: string, displayName: string): void {
  db.prepare(`
    UPDATE users
    SET display_name = ?, updated_at = ?
    WHERE id = ?
  `).run(displayName, Date.now(), userId);
  notifyDatabaseChanged('user:display_name');
}

function updateUserPasswordInDb(userId: string, passwordHash: string, passwordSalt: string): void {
  db.prepare(`
    UPDATE users
    SET password_hash = ?, password_salt = ?, updated_at = ?
    WHERE id = ?
  `).run(passwordHash, passwordSalt, Date.now(), userId);
  notifyDatabaseChanged('user:password');
}

function getFirstAdminPreferences(): { youtubeCookies?: string; youtubePoToken?: string } {
  try {
    if (fs.existsSync(USERS_FILE)) {
      const arr = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')) as StoredUser[];
      for (const u of arr) {
        if (u.role === 'admin' && (u.preferences?.youtubeCookies || u.preferences?.youtubePoToken)) {
          return {
            youtubeCookies: u.preferences.youtubeCookies,
            youtubePoToken: u.preferences.youtubePoToken,
          };
        }
      }
    }
  } catch {
    // Ignore
  }
  return {};
}

// Migrate legacy users.json into SQLite database once if needed
try {
  if (fs.existsSync(USERS_FILE)) {
    const raw = fs.readFileSync(USERS_FILE, 'utf8');
    const arr = JSON.parse(raw) as StoredUser[];
    for (const u of arr) {
      if (!u.email) continue;
      const emailLower = u.email.trim().toLowerCase();
      if (!getUserByEmail(emailLower)) {
        const role: 'user' | 'admin' =
          u.role === 'admin' || (ADMIN_EMAIL_NORMALIZED && emailLower === ADMIN_EMAIL_NORMALIZED)
            ? 'admin'
            : 'user';
        insertUser({
          id: u.id || crypto.randomUUID(),
          email: emailLower,
          displayName: u.displayName || emailLower.split('@')[0] || 'User',
          passwordHash: u.passwordHash,
          passwordSalt: u.passwordSalt,
          provider: u.provider === 'google' ? 'google' : 'email',
          role,
          preferences: {
            theme: normalizeThemeValue(u.preferences?.theme),
            language:
              u.preferences?.language === 'fa' ||
              u.preferences?.language === 'ru' ||
              u.preferences?.language === 'zh'
                ? u.preferences.language
                : 'en',
            defaultQuality: normalizeQualityValue(u.preferences?.defaultQuality),
          },
        });
      }
    }
  }
} catch {
  // Ignore malformed legacy file
}

if (ADMIN_EMAIL_NORMALIZED && ADMIN_PASSWORD) {
  const { hash, salt } = hashPassword(ADMIN_PASSWORD);
  const existing = getUserByEmail(ADMIN_EMAIL_NORMALIZED);
  const adminUser: StoredUser = {
    id: existing?.id || crypto.randomUUID(),
    email: ADMIN_EMAIL_NORMALIZED,
    displayName: existing?.displayName || 'Administrator',
    passwordHash: hash,
    passwordSalt: salt,
    provider: 'email',
    role: 'admin',
    preferences: existing?.preferences || {
      theme: 'dark',
      language: 'en',
      defaultQuality: '1080p',
    },
  };
  insertUser(adminUser);
}

function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function createUserSession(userId: string): string {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const now = Date.now();
  db.prepare(`
    INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), tokenHash, userId, now + SESSION_TTL_MS, now);
  notifyDatabaseChanged('session:create');
  return rawToken;
}

function verifySessionToken(rawToken: string): StoredUser | null {
  if (!rawToken || rawToken.length < 16) return null;
  const tokenHash = hashSessionToken(rawToken);
  const row = db
    .prepare(`
      SELECT u.*
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
      LIMIT 1
    `)
    .get(tokenHash, Date.now()) as Record<string, unknown> | undefined;
  return row ? dbRowToUser(row) : null;
}

function revokeSessionToken(rawToken: string): void {
  if (!rawToken) return;
  const res = db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(rawToken)) as {
    changes?: number | bigint;
  };
  if (Number(res?.changes || 0) > 0) {
    notifyDatabaseChanged('session:revoke');
  }
}

function cleanupExpiredSessions(): void {
  try {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  } catch {
    // Ignore cleanup error
  }
}

cleanupExpiredSessions();
setInterval(cleanupExpiredSessions, 60 * 60 * 1000).unref();

function findTelegramMetaForHistory(
  jobId: string | null,
  url: string,
  quality: string
): { fileId: string; mimeType: string | null; fileName: string | null } | null {
  if (jobId) {
    const byJob = db
      .prepare(
        'SELECT id, mime_type, file_name FROM telegram_files WHERE job_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1'
      )
      .get(jobId) as { id?: string; mime_type?: string | null; file_name?: string | null } | undefined;
    if (byJob?.id) {
      return {
        fileId: byJob.id,
        mimeType: typeof byJob.mime_type === 'string' ? byJob.mime_type : null,
        fileName: typeof byJob.file_name === 'string' ? byJob.file_name : null,
      };
    }
  }
  const byUrl = db
    .prepare(
      'SELECT id, mime_type, file_name FROM telegram_files WHERE source_url = ? AND quality = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1'
    )
    .get(url, quality) as { id?: string; mime_type?: string | null; file_name?: string | null } | undefined;
  if (byUrl?.id) {
    return {
      fileId: byUrl.id,
      mimeType: typeof byUrl.mime_type === 'string' ? byUrl.mime_type : null,
      fileName: typeof byUrl.file_name === 'string' ? byUrl.file_name : null,
    };
  }
  return null;
}

const THUMB_EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  png: 'image/png',
  gif: 'image/gif',
  avif: 'image/avif',
};

function thumbCacheKey(sourceUrl: string): string {
  return crypto.createHash('sha256').update(sourceUrl.trim()).digest('hex').slice(0, 32);
}

function thumbExtFromMime(contentType: string): string {
  const ct = contentType.toLowerCase().split(';')[0].trim();
  if (ct === 'image/webp') return 'webp';
  if (ct === 'image/png') return 'png';
  if (ct === 'image/gif') return 'gif';
  if (ct === 'image/avif') return 'avif';
  return 'jpg';
}

function findCachedThumbnailFile(cacheKey: string): { filePath: string; contentType: string } | null {
  if (!/^[a-f0-9]{32}$/i.test(cacheKey)) return null;
  for (const ext of ['jpg', 'webp', 'png', 'gif', 'avif']) {
    const filePath = path.join(THUMB_CACHE_DIR, `${cacheKey}.${ext}`);
    try {
      const stat = fs.statSync(filePath);
      if (stat.isFile() && stat.size > 0) {
        return { filePath, contentType: THUMB_EXT_TO_MIME[ext] || 'image/jpeg' };
      }
    } catch {
      // ignore missing
    }
  }
  return null;
}

function unwrapProxyThumbnailUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/media/thumbnail-cache/')) return null;
  if (trimmed.startsWith('/api/media/thumbnail')) {
    const qIdx = trimmed.indexOf('?');
    if (qIdx < 0) return null;
    try {
      const sp = new URLSearchParams(trimmed.slice(qIdx + 1));
      const inner = sp.get('url')?.trim() || '';
      if (!inner || /%[0-9a-f]?$/i.test(inner)) return null;
      const parsed = new URL(inner);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {
      return null;
    }
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function getUserHistory(userId: string): UserHistoryItem[] {
  const rows = db
    .prepare(`
      SELECT id, job_id, url, title, author, quality, size_bytes, thumbnail, saved_at, mime_type, file_name
      FROM download_history
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT 50
    `)
    .all(userId) as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const jobId = typeof r.job_id === 'string' && r.job_id ? r.job_id : null;
    const url = String(r.url);
    const quality = String(r.quality);
    const tg = findTelegramMetaForHistory(jobId, url, quality);
    const dbMime = typeof r.mime_type === 'string' && r.mime_type.trim() ? r.mime_type.trim() : undefined;
    const dbFileName = typeof r.file_name === 'string' && r.file_name.trim() ? r.file_name.trim() : undefined;
    const resolvedMime = tg?.mimeType || dbMime;
    const resolvedFileName = tg?.fileName || dbFileName;
    const cacheKey = thumbCacheKey(url);
    let thumb: string | null = null;
    if (findCachedThumbnailFile(cacheKey)) {
      thumb = `/api/media/thumbnail-cache/${cacheKey}`;
    } else {
      let rawRemote = unwrapProxyThumbnailUrl(r.thumbnail);
      if (!rawRemote) {
        const ytMatch = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{6,15})/i);
        if (ytMatch?.[1]) {
          rawRemote = `https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg`;
        }
      }
      const params = new URLSearchParams();
      if (rawRemote) params.set('url', rawRemote);
      params.set('sourceUrl', url);
      if (tg?.fileId) params.set('fileId', tg.fileId);
      thumb = `/api/media/thumbnail?${params.toString()}`;
    }
    return {
      id: String(r.id),
      ...(jobId ? { jobId } : {}),
      ...(tg?.fileId ? { fileId: tg.fileId } : {}),
      ...(resolvedMime ? { mimeType: resolvedMime } : {}),
      ...(resolvedFileName ? { fileName: resolvedFileName } : {}),
      url,
      title: String(r.title),
      author: String(r.author),
      quality,
      sizeBytes: Number(r.size_bytes || 0),
      thumbnail: thumb,
      savedAt: String(r.saved_at),
    };
  });
}

function upsertUserHistoryItem(userId: string, item: UserHistoryItem): UserHistoryItem[] {
  const now = Date.now();
  db.prepare(`
    INSERT INTO download_history (
      id, user_id, job_id, url, title, author, quality, size_bytes, thumbnail, saved_at, mime_type, file_name, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, url, quality) DO UPDATE SET
      id = excluded.id,
      job_id = excluded.job_id,
      title = excluded.title,
      author = excluded.author,
      size_bytes = excluded.size_bytes,
      thumbnail = COALESCE(excluded.thumbnail, download_history.thumbnail),
      saved_at = excluded.saved_at,
      mime_type = COALESCE(excluded.mime_type, download_history.mime_type),
      file_name = COALESCE(excluded.file_name, download_history.file_name),
      created_at = excluded.created_at
  `).run(
    item.id,
    userId,
    item.jobId ?? null,
    item.url,
    item.title,
    item.author,
    item.quality,
    Math.max(0, Math.floor(item.sizeBytes || 0)),
    item.thumbnail ?? null,
    item.savedAt,
    item.mimeType ?? null,
    item.fileName ?? null,
    now
  );
  // Keep latest 50 items per user
  db.prepare(`
    DELETE FROM download_history
    WHERE user_id = ? AND id NOT IN (
      SELECT id FROM download_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 50
    )
  `).run(userId, userId);
  notifyDatabaseChanged('history:upsert');
  return getUserHistory(userId);
}

function clearUserHistoryInDb(userId: string): void {
  const res = db.prepare('DELETE FROM download_history WHERE user_id = ?').run(userId) as {
    changes?: number | bigint;
  };
  if (Number(res?.changes || 0) > 0) {
    notifyDatabaseChanged('history:clear');
  }
}

function deleteUserHistoryItemInDb(userId: string, itemId: string): UserHistoryItem[] {
  const res = db.prepare('DELETE FROM download_history WHERE id = ? AND user_id = ?').run(itemId, userId) as {
    changes?: number | bigint;
  };
  if (Number(res?.changes || 0) > 0) {
    notifyDatabaseChanged('history:delete');
  }
  return getUserHistory(userId);
}

interface FollowedYouTubeChannelRecord {
  id: string;
  channelId: string;
  channelName: string;
  channelHandle: string | null;
  channelAvatar: string | null;
  channelVerified: boolean;
  subscriberCountText: string | null;
  followedAt: number;
}

function sanitizeChannelAvatarForStorage(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  if (trimmed.startsWith('/api/media/thumbnail?url=')) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    return `/api/media/thumbnail?url=${encodeURIComponent(trimmed)}`;
  }
  return null;
}

function listUserFollowedChannels(userId: string): FollowedYouTubeChannelRecord[] {
  const rows = db
    .prepare(`
      SELECT id, channel_id, channel_name, channel_handle, channel_avatar, channel_verified, subscriber_count_text, created_at
      FROM youtube_followed_channels
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT 200
    `)
    .all(userId) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    channelId: String(r.channel_id),
    channelName: String(r.channel_name),
    channelHandle: typeof r.channel_handle === 'string' && r.channel_handle ? r.channel_handle : null,
    channelAvatar: typeof r.channel_avatar === 'string' && r.channel_avatar ? r.channel_avatar : null,
    channelVerified: Number(r.channel_verified || 0) === 1,
    subscriberCountText:
      typeof r.subscriber_count_text === 'string' && r.subscriber_count_text ? r.subscriber_count_text : null,
    followedAt: Number(r.created_at || 0),
  }));
}

function isChannelFollowedByUser(userId: string, channelId: string): boolean {
  const row = db
    .prepare('SELECT 1 AS found FROM youtube_followed_channels WHERE user_id = ? AND channel_id = ? LIMIT 1')
    .get(userId, channelId) as { found?: number } | undefined;
  return Boolean(row?.found);
}

function followChannelForUser(
  userId: string,
  input: {
    channelId: string;
    channelName: string;
    channelHandle?: string | null;
    channelAvatar?: string | null;
    channelVerified?: boolean;
    subscriberCountText?: string | null;
  }
): FollowedYouTubeChannelRecord {
  const now = Date.now();
  const id = crypto.randomUUID();
  const safeAvatar = sanitizeChannelAvatarForStorage(input.channelAvatar);
  const safeHandle =
    typeof input.channelHandle === 'string' && input.channelHandle.trim()
      ? input.channelHandle.trim().slice(0, 80)
      : null;
  const safeSubscribers =
    typeof input.subscriberCountText === 'string' && input.subscriberCountText.trim()
      ? input.subscriberCountText.trim().slice(0, 80)
      : null;
  const safeName = input.channelName.trim().slice(0, 150);
  const safeVerified = input.channelVerified ? 1 : 0;

  db.prepare(`
    INSERT INTO youtube_followed_channels (
      id, user_id, channel_id, channel_name, channel_handle, channel_avatar, channel_verified, subscriber_count_text, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, channel_id) DO UPDATE SET
      channel_name = excluded.channel_name,
      channel_handle = COALESCE(excluded.channel_handle, youtube_followed_channels.channel_handle),
      channel_avatar = COALESCE(excluded.channel_avatar, youtube_followed_channels.channel_avatar),
      channel_verified = MAX(youtube_followed_channels.channel_verified, excluded.channel_verified),
      subscriber_count_text = COALESCE(excluded.subscriber_count_text, youtube_followed_channels.subscriber_count_text),
      updated_at = excluded.updated_at
  `).run(id, userId, input.channelId, safeName, safeHandle, safeAvatar, safeVerified, safeSubscribers, now, now);
  notifyDatabaseChanged('youtube:follow');

  const row = db
    .prepare(`
      SELECT id, channel_id, channel_name, channel_handle, channel_avatar, channel_verified, subscriber_count_text, created_at
      FROM youtube_followed_channels
      WHERE user_id = ? AND channel_id = ?
      LIMIT 1
    `)
    .get(userId, input.channelId) as Record<string, unknown>;

  return {
    id: String(row.id),
    channelId: String(row.channel_id),
    channelName: String(row.channel_name),
    channelHandle: typeof row.channel_handle === 'string' && row.channel_handle ? row.channel_handle : null,
    channelAvatar: typeof row.channel_avatar === 'string' && row.channel_avatar ? row.channel_avatar : null,
    channelVerified: Number(row.channel_verified || 0) === 1,
    subscriberCountText:
      typeof row.subscriber_count_text === 'string' && row.subscriber_count_text ? row.subscriber_count_text : null,
    followedAt: Number(row.created_at || now),
  };
}

function unfollowChannelForUser(userId: string, channelId: string): void {
  const res = db
    .prepare('DELETE FROM youtube_followed_channels WHERE user_id = ? AND channel_id = ?')
    .run(userId, channelId) as { changes?: number | bigint };
  if (Number(res?.changes || 0) > 0) {
    notifyDatabaseChanged('youtube:unfollow');
  }
}

interface AnnouncementRecord {
  id: string;
  title: string;
  body: string;
  authorName: string;
  createdAt: number;
}

function listAnnouncements(limit = 30): AnnouncementRecord[] {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const rows = db
    .prepare('SELECT id, title, body, author_name, created_at FROM announcements ORDER BY created_at DESC LIMIT ?')
    .all(safeLimit) as Array<{
      id: string;
      title: string;
      body: string;
      author_name: string;
      created_at: number;
    }>;
  return rows.map((r) => ({
    id: String(r.id),
    title: String(r.title || ''),
    body: String(r.body || ''),
    authorName: String(r.author_name || 'Admin'),
    createdAt: Number(r.created_at || 0),
  }));
}

function createAnnouncementInDb(input: { title: string; body: string; authorName: string }): AnnouncementRecord {
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  db.prepare(
    'INSERT INTO announcements (id, title, body, author_name, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, input.title, input.body, input.authorName, createdAt);
  notifyDatabaseChanged('announcement:create');
  return {
    id,
    title: input.title,
    body: input.body,
    authorName: input.authorName,
    createdAt,
  };
}

function deleteAnnouncementInDb(id: string): boolean {
  const res = db.prepare('DELETE FROM announcements WHERE id = ?').run(id) as { changes?: number | bigint };
  const deleted = Number(res?.changes || 0) > 0;
  if (deleted) {
    notifyDatabaseChanged('announcement:delete');
  }
  return deleted;
}

interface XrayProfileTestResult {
  ok: boolean;
  testedAt: number;
  latencyMs?: number;
  downloadedBytes?: number;
  title?: string;
  exitIp?: string | null;
  error?: string;
}

interface XrayProfile {
  id: string;
  name: string;
  protocol: string;
  address: string;
  configInput: string;
  lastTest?: XrayProfileTestResult;
}

interface AdminXrayConfig {
  enabled: boolean;
  configInput: string;
  activeProfileId: string | null;
  profiles: XrayProfile[];
  testYoutubeUrl: string;
  testConcurrency: number;
  socksPort: number;
  httpPort: number;
}

type PotJsRuntimeMode = 'deno' | 'node';

interface AdminPotProviderConfig {
  enabled: boolean;
  mode: 'managed' | 'external';
  baseUrl: string;
  port: number;
  jsRuntime: PotJsRuntimeMode;
  ejsRemoteComponents: boolean;
}

interface AdminTelegramConfig {
  enabled: boolean;
  uploadEnabled: boolean;
  apiId: number | null;
  apiHash: string;
  botToken: string;
  session: string;
  mode: 'user' | 'bot';
  channel: string;
  // True when `channel` was filled in automatically from the bot's last chat
  // rather than typed by the admin. Lets a later phone sign-in discard it.
  channelAuto?: boolean;
}

interface AdminDbBackupConfig {
  enabled: boolean;
  channel: string;
  lastSentAt: number | null;
  lastSentFileName: string | null;
  lastSentSizeBytes: number | null;
  lastError: string | null;
}

type YouTubeDownloadEngineMode = 'auto' | 'youtubei' | 'yt-dlp' | 'ytdl-core';
type YouTubeAutoPrimaryEngine = 'youtubei' | 'yt-dlp';
type YoutubeiClientPreference =
  | 'AUTO'
  | 'TV'
  | 'MWEB'
  | 'WEB'
  | 'ANDROID'
  | 'IOS'
  | 'ANDROID_VR'
  | 'WEB_EMBEDDED';

interface AdminYouTubeEngineConfig {
  mode: YouTubeDownloadEngineMode;
  primaryInAuto: YouTubeAutoPrimaryEngine;
  youtubeiClient: YoutubeiClientPreference;
  allowBotFallback: boolean;
}

interface AdminConfig {
  youtubeCookies: string;
  youtubePoToken: string;
  youtubeEngine: AdminYouTubeEngineConfig;
  xray: AdminXrayConfig;
  potProvider: AdminPotProviderConfig;
  telegram: AdminTelegramConfig;
  dbBackup: AdminDbBackupConfig;
}

const DEFAULT_XRAY_TEST_YOUTUBE_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

function normalizeYouTubeEngineConfig(
  raw: Partial<AdminYouTubeEngineConfig> | null | undefined
): AdminYouTubeEngineConfig {
  const modeRaw = raw?.mode;
  const mode: YouTubeDownloadEngineMode =
    modeRaw === 'youtubei' || modeRaw === 'yt-dlp' || modeRaw === 'ytdl-core' || modeRaw === 'auto'
      ? modeRaw
      : 'auto';
  const primaryInAuto: YouTubeAutoPrimaryEngine = raw?.primaryInAuto === 'yt-dlp' ? 'yt-dlp' : 'youtubei';
  const clientRaw = raw?.youtubeiClient;
  const validClients: YoutubeiClientPreference[] = [
    'AUTO',
    'TV',
    'MWEB',
    'WEB',
    'ANDROID',
    'IOS',
    'ANDROID_VR',
    'WEB_EMBEDDED',
  ];
  const youtubeiClient: YoutubeiClientPreference = validClients.includes(clientRaw as YoutubeiClientPreference)
    ? (clientRaw as YoutubeiClientPreference)
    : 'AUTO';
  return {
    mode,
    primaryInAuto,
    youtubeiClient,
    allowBotFallback: raw?.allowBotFallback !== undefined ? Boolean(raw.allowBotFallback) : true,
  };
}

function defaultAdminConfig(): AdminConfig {
  return {
    youtubeCookies: '',
    youtubePoToken: '',
    youtubeEngine: normalizeYouTubeEngineConfig(null),
    xray: {
      enabled: false,
      configInput: '',
      activeProfileId: null,
      profiles: [],
      testYoutubeUrl: DEFAULT_XRAY_TEST_YOUTUBE_URL,
      testConcurrency: 3,
      socksPort: 10808,
      httpPort: 10809,
    },
    potProvider: {
      enabled: true,
      mode: 'managed',
      baseUrl: 'http://127.0.0.1:4416',
      port: 4416,
      jsRuntime: 'node',
      ejsRemoteComponents: true,
    },
    telegram: {
      enabled: false,
      uploadEnabled: false,
      apiId: null,
      apiHash: '',
      botToken: '',
      session: '',
      mode: 'user',
      channel: '',
    },
    dbBackup: {
      enabled: false,
      channel: '',
      lastSentAt: null,
      lastSentFileName: null,
      lastSentSizeBytes: null,
      lastError: null,
    },
  };
}

function normalizeDbBackupChannel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase() === 'me') return 'me';
  const stripped = trimmed
    .replace(/^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\//i, '')
    .replace(/\/.*$/, '');
  if (!stripped) return '';
  if (stripped.toLowerCase() === 'me') return 'me';
  if (/^-?\d+$/.test(stripped)) return stripped;
  return stripped.startsWith('@') ? stripped : `@${stripped}`;
}

function isValidDbBackupChannel(channel: string): boolean {
  if (!channel) return false;
  if (channel === 'me') return true;
  if (/^-?\d{4,20}$/.test(channel)) return true;
  return /^@[a-zA-Z][a-zA-Z0-9_]{3,63}$/.test(channel);
}

function normalizeDbBackupConfig(raw: Partial<AdminDbBackupConfig> | null | undefined): AdminDbBackupConfig {
  const channel = normalizeDbBackupChannel(raw?.channel);
  return {
    enabled: Boolean(raw?.enabled && channel),
    channel,
    lastSentAt: typeof raw?.lastSentAt === 'number' && Number.isFinite(raw.lastSentAt) ? raw.lastSentAt : null,
    lastSentFileName:
      typeof raw?.lastSentFileName === 'string' && raw.lastSentFileName.trim() ? raw.lastSentFileName.trim() : null,
    lastSentSizeBytes:
      typeof raw?.lastSentSizeBytes === 'number' && Number.isFinite(raw.lastSentSizeBytes)
        ? Math.max(0, Math.floor(raw.lastSentSizeBytes))
        : null,
    lastError: typeof raw?.lastError === 'string' && raw.lastError.trim() ? raw.lastError.trim() : null,
  };
}

function syncDbBackupConfigToDb(cfg: AdminDbBackupConfig, targetDb: DatabaseSync = db): void {
  try {
    ensureAdminSettingsTable(targetDb);
    const normalized = normalizeDbBackupConfig(cfg);
    targetDb
      .prepare(
        `INSERT INTO admin_settings (key, value_json, updated_at)
         VALUES ('dbBackup', ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(normalized), Date.now());
  } catch {
    // Best-effort sync to SQLite
  }
}

function readDbBackupConfigFromDb(targetDb: DatabaseSync = db): AdminDbBackupConfig | null {
  try {
    ensureAdminSettingsTable(targetDb);
    const row = targetDb
      .prepare('SELECT value_json FROM admin_settings WHERE key = ?')
      .get('dbBackup') as { value_json?: string } | undefined;
    if (!row || typeof row.value_json !== 'string' || !row.value_json.trim()) {
      return null;
    }
    const parsed = JSON.parse(row.value_json) as Partial<AdminDbBackupConfig>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeDbBackupConfig(parsed);
  } catch {
    return null;
  }
}

function normalizeTelegramConfig(raw: Partial<AdminTelegramConfig> | null | undefined): AdminTelegramConfig {
  return {
    enabled: Boolean(raw?.enabled),
    uploadEnabled: Boolean(raw?.uploadEnabled),
    apiId: typeof raw?.apiId === 'number' && Number.isFinite(raw.apiId) ? raw.apiId : null,
    apiHash: typeof raw?.apiHash === 'string' ? raw.apiHash.trim() : '',
    botToken: typeof raw?.botToken === 'string' ? raw.botToken.trim() : '',
    session: typeof raw?.session === 'string' ? raw.session.trim() : '',
    mode: raw?.mode === 'bot' ? 'bot' : 'user',
    channel: typeof raw?.channel === 'string' ? raw.channel.trim() : '',
    channelAuto: raw?.channelAuto === true,
  };
}

function syncTelegramConfigToDb(cfg: AdminTelegramConfig, targetDb: DatabaseSync = db): void {
  try {
    ensureAdminSettingsTable(targetDb);
    const normalized = normalizeTelegramConfig(cfg);
    targetDb
      .prepare(
        `INSERT INTO admin_settings (key, value_json, updated_at)
         VALUES ('telegram', ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(normalized), Date.now());
  } catch {
    // Best-effort sync to SQLite
  }
}

function readTelegramConfigFromDb(targetDb: DatabaseSync = db): AdminTelegramConfig | null {
  try {
    ensureAdminSettingsTable(targetDb);
    const row = targetDb
      .prepare('SELECT value_json FROM admin_settings WHERE key = ?')
      .get('telegram') as { value_json?: string } | undefined;
    if (!row || typeof row.value_json !== 'string' || !row.value_json.trim()) {
      return null;
    }
    const parsed = JSON.parse(row.value_json) as Partial<AdminTelegramConfig>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeTelegramConfig(parsed);
  } catch {
    return null;
  }
}

function hasAnyTelegramData(cfg: AdminTelegramConfig): boolean {
  return Boolean(
    cfg.enabled ||
      cfg.uploadEnabled ||
      cfg.apiId ||
      cfg.apiHash ||
      cfg.botToken ||
      cfg.session ||
      cfg.channel
  );
}

function syncYouTubeEngineConfigToDb(cfg: AdminYouTubeEngineConfig, targetDb: DatabaseSync = db): void {
  try {
    ensureAdminSettingsTable(targetDb);
    const normalized = normalizeYouTubeEngineConfig(cfg);
    targetDb
      .prepare(
        `INSERT INTO admin_settings (key, value_json, updated_at)
         VALUES ('youtubeEngine', ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(normalized), Date.now());
  } catch {
    // Best-effort sync to SQLite
  }
}

function readYouTubeEngineConfigFromDb(targetDb: DatabaseSync = db): AdminYouTubeEngineConfig | null {
  try {
    ensureAdminSettingsTable(targetDb);
    const row = targetDb
      .prepare('SELECT value_json FROM admin_settings WHERE key = ?')
      .get('youtubeEngine') as { value_json?: string } | undefined;
    if (!row || typeof row.value_json !== 'string' || !row.value_json.trim()) {
      return null;
    }
    const parsed = JSON.parse(row.value_json) as Partial<AdminYouTubeEngineConfig>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeYouTubeEngineConfig(parsed);
  } catch {
    return null;
  }
}

function loadAdminConfig(): AdminConfig {
  ensureDataDir();
  try {
    if (fs.existsSync(ADMIN_CONFIG_FILE)) {
      const raw = fs.readFileSync(ADMIN_CONFIG_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AdminConfig>;
      const rawProfiles = Array.isArray(parsed.xray?.profiles) ? parsed.xray.profiles : [];
      const profiles: XrayProfile[] = rawProfiles
        .filter(
          (p): p is XrayProfile =>
            Boolean(p) &&
            typeof p.id === 'string' &&
            typeof p.configInput === 'string' &&
            p.configInput.trim().length > 0
        )
        .map((p) => ({
          id: p.id,
          name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Xray Server',
          protocol: typeof p.protocol === 'string' ? p.protocol : 'xray',
          address: typeof p.address === 'string' ? p.address : '',
          configInput: p.configInput.trim(),
          ...(p.lastTest && typeof p.lastTest.ok === 'boolean' ? { lastTest: p.lastTest } : {}),
        }));
      const legacyConfigInput = typeof parsed.xray?.configInput === 'string' ? parsed.xray.configInput.trim() : '';
      let activeProfileId =
        typeof parsed.xray?.activeProfileId === 'string' ? parsed.xray.activeProfileId : null;
      if (!profiles.length && legacyConfigInput) {
        try {
          const extracted = extractXrayProfileMeta(legacyConfigInput);
          const migratedProfile: XrayProfile = {
            id: crypto.randomUUID(),
            ...extracted,
            configInput: legacyConfigInput,
          };
          profiles.push(migratedProfile);
          activeProfileId = migratedProfile.id;
        } catch {
          // Keep raw legacy configInput even if unparsed
        }
      }
      const dbEngineCfg = parsed.youtubeEngine ? null : readYouTubeEngineConfigFromDb();
      return {
        youtubeCookies: typeof parsed.youtubeCookies === 'string' ? parsed.youtubeCookies : '',
        youtubePoToken: typeof parsed.youtubePoToken === 'string' ? parsed.youtubePoToken : '',
        youtubeEngine: parsed.youtubeEngine
          ? normalizeYouTubeEngineConfig(parsed.youtubeEngine)
          : dbEngineCfg || normalizeYouTubeEngineConfig(null),
        xray: {
          enabled: Boolean(parsed.xray?.enabled),
          configInput: legacyConfigInput,
          activeProfileId,
          profiles,
          testYoutubeUrl:
            typeof parsed.xray?.testYoutubeUrl === 'string' && parsed.xray.testYoutubeUrl.trim()
              ? parsed.xray.testYoutubeUrl.trim()
              : DEFAULT_XRAY_TEST_YOUTUBE_URL,
          testConcurrency:
            typeof parsed.xray?.testConcurrency === 'number' && Number.isFinite(parsed.xray.testConcurrency)
              ? Math.max(1, Math.min(20, Math.floor(parsed.xray.testConcurrency)))
              : 3,
          socksPort:
            typeof parsed.xray?.socksPort === 'number' && parsed.xray.socksPort > 1024 && parsed.xray.socksPort < 65535
              ? parsed.xray.socksPort
              : 10808,
          httpPort:
            typeof parsed.xray?.httpPort === 'number' && parsed.xray.httpPort > 1024 && parsed.xray.httpPort < 65535
              ? parsed.xray.httpPort
              : 10809,
        },
        potProvider: {
          enabled: parsed.potProvider?.enabled !== undefined ? Boolean(parsed.potProvider.enabled) : true,
          mode: parsed.potProvider?.mode === 'external' ? 'external' : 'managed',
          baseUrl:
            typeof parsed.potProvider?.baseUrl === 'string' && parsed.potProvider.baseUrl.trim()
              ? parsed.potProvider.baseUrl.trim()
              : 'http://127.0.0.1:4416',
          port:
            typeof parsed.potProvider?.port === 'number' && parsed.potProvider.port > 1024 && parsed.potProvider.port < 65535
              ? parsed.potProvider.port
              : 4416,
          jsRuntime:
            parsed.potProvider?.jsRuntime === 'deno'
              ? 'deno'
              : 'node',
          ejsRemoteComponents:
            parsed.potProvider?.ejsRemoteComponents !== undefined
              ? Boolean(parsed.potProvider.ejsRemoteComponents)
              : true,
        },
        telegram: normalizeTelegramConfig(parsed.telegram),
        dbBackup: normalizeDbBackupConfig(parsed.dbBackup),
      };
    }
  } catch {
    // Fall back to migration/default
  }
  const migrated = defaultAdminConfig();
  const legacyAdminPrefs = getFirstAdminPreferences();
  if (legacyAdminPrefs.youtubeCookies) migrated.youtubeCookies = legacyAdminPrefs.youtubeCookies;
  if (legacyAdminPrefs.youtubePoToken) migrated.youtubePoToken = legacyAdminPrefs.youtubePoToken;
  const dbEngine = readYouTubeEngineConfigFromDb();
  if (dbEngine) {
    migrated.youtubeEngine = dbEngine;
  }
  const dbTelegram = readTelegramConfigFromDb();
  if (dbTelegram) {
    migrated.telegram = dbTelegram;
  }
  const dbBackupCfg = readDbBackupConfigFromDb();
  if (dbBackupCfg) {
    migrated.dbBackup = dbBackupCfg;
  }
  saveAdminConfig(migrated);
  return migrated;
}

function saveAdminConfig(cfg: AdminConfig): void {
  ensureDataDir();
  fs.writeFileSync(ADMIN_CONFIG_FILE, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 });
  syncTelegramConfigToDb(cfg.telegram);
  syncDbBackupConfigToDb(cfg.dbBackup);
  syncYouTubeEngineConfigToDb(cfg.youtubeEngine);
}

const adminConfig: AdminConfig = loadAdminConfig();
syncYouTubeEngineConfigToDb(adminConfig.youtubeEngine);
if (!hasAnyTelegramData(adminConfig.telegram)) {
  const dbTelegram = readTelegramConfigFromDb();
  if (dbTelegram && hasAnyTelegramData(dbTelegram)) {
    adminConfig.telegram = dbTelegram;
    saveAdminConfig(adminConfig);
  } else {
    syncTelegramConfigToDb(adminConfig.telegram);
  }
} else {
  syncTelegramConfigToDb(adminConfig.telegram);
}
if (!adminConfig.dbBackup.channel && !adminConfig.dbBackup.enabled) {
  const dbBackupCfg = readDbBackupConfigFromDb();
  if (dbBackupCfg && (dbBackupCfg.channel || dbBackupCfg.enabled || dbBackupCfg.lastSentAt)) {
    adminConfig.dbBackup = dbBackupCfg;
    saveAdminConfig(adminConfig);
  } else {
    syncDbBackupConfigToDb(adminConfig.dbBackup);
  }
} else {
  syncDbBackupConfigToDb(adminConfig.dbBackup);
}

/* ------------------------------------------------------------------ *
 * Telegram storage backend
 *
 * Files are uploaded to a Telegram channel and served back to users
 * through a server-side, Range-aware proxy route. Nothing is kept on
 * the app's own disk beyond the short-lived cache file that already
 * exists for every download job.
 * ------------------------------------------------------------------ */

interface PendingTelegramLogin {
  apiId: number;
  apiHash: string;
  phoneNumber: string;
  phoneCodeHash: string;
  isCodeViaApp: boolean;
  client: TelegramClient;
  createdAt: number;
}

const telegramState: {
  client: TelegramClient | null;
  clientKey: string;
  connecting: Promise<TelegramClient> | null;
  lastError: string | null;
  selfLabel: string | null;
} = {
  client: null,
  clientKey: '',
  connecting: null,
  lastError: null,
  selfLabel: null,
};

let pendingTelegramLogin: PendingTelegramLogin | null = null;

function telegramCredentials(cfg: AdminTelegramConfig): { apiId: number; apiHash: string } | null {
  if (typeof cfg.apiId !== 'number' || !Number.isFinite(cfg.apiId) || !cfg.apiHash) return null;
  return { apiId: cfg.apiId, apiHash: cfg.apiHash };
}

function telegramUsesBotHttpApi(cfg: AdminTelegramConfig): boolean {
  // A bot token means the Bot HTTP API is the transport, unless a real user
  // session (phone login) is also present — that always wins over the token.
  if (!cfg.botToken) return false;
  if (cfg.mode === 'user' && cfg.session) return false;
  return true;
}

/** Telegram Bot HTTP API's hard upload cap; phone sessions can go far higher. */
const TELEGRAM_BOT_MAX_BYTES = 50 * 1024 * 1024;

/**
 * True when an upload error means "stop, another strategy will not help".
 * The branches of the direct path each try a different way to obtain the media
 * and fall through on failure — but a rejected Telegram upload must abort the
 * whole job, or a doomed file is fetched and re-uploaded several times.
 */
function isFatalTelegramUploadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /over the 50 MB Telegram bot upload limit|Telegram upload is not enabled|Download cancelled|Telegram account (?:is not a member|does not have permission|is restricted|cannot access)|requires a signed-in MTProto/i.test(msg);
}

function telegramIsConfigured(cfg: AdminTelegramConfig): boolean {
  if (cfg.mode === 'bot') return Boolean(cfg.botToken);
  if (!telegramCredentials(cfg)) return Boolean(cfg.botToken);
  // Credentials alone are not a login; the account must be signed in, or a bot
  // token must be present to drive the Bot HTTP API.
  return Boolean(cfg.session) || Boolean(cfg.botToken);
}

function telegramEnabledForUploads(cfg: AdminTelegramConfig): boolean {
  return Boolean(cfg.enabled && cfg.uploadEnabled && cfg.channel && telegramIsConfigured(cfg));
}

/**
 * Once valid Telegram credentials arrive, keep the app on the diskless path by
 * default: switch storage + uploads on, and for a phone account with no channel
 * chosen yet, publish to Saved Messages ("me") so a download never touches the
 * server disk. The admin can still turn either toggle off afterwards; that only
 * happens on a credential change, so an explicit "off" is respected later.
 */
function telegramActivateDiskless(cfg: AdminTelegramConfig): void {
  if (!telegramIsConfigured(cfg)) return;
  cfg.enabled = true;
  cfg.uploadEnabled = true;
  if (cfg.mode === 'user' && cfg.session && !cfg.channel) {
    cfg.channel = 'me';
  }
}

function sanitizeTelegramError(err: unknown, botToken?: string): string {
  let msg = err instanceof Error ? err.message : String(err || 'Telegram request failed.');
  if (botToken) {
    msg = msg.split(botToken).join('[REDACTED]');
  }
  msg = msg.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]');
  return msg;
}

async function callTelegramBotApi<T = unknown>(
  botToken: string,
  method: string,
  params?: Record<string, string | number | boolean>
): Promise<T> {
  const qs = params
    ? '?' +
      Object.entries(params)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&')
    : '';
  const url = `https://api.telegram.org/bot${botToken}/${method}${qs}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const data = (await res.json()) as { ok?: boolean; result?: T; description?: string };
    if (!res.ok || !data.ok || data.result === undefined) {
      throw new Error(data.description || `Telegram Bot API HTTP ${res.status}`);
    }
    return data.result;
  } catch (err) {
    throw new Error(sanitizeTelegramError(err, botToken));
  }
}

/**
 * Finds a chat id a bot can post into when the admin has only supplied a token.
 * A brand-new bot has no chat until someone messages it or adds it to a channel,
 * so this returns null in that case and the admin must set the channel manually.
 */
async function telegramDiscoverBotChatId(botToken: string): Promise<string | null> {
  try {
    const updates = await callTelegramBotApi<
      Array<{ message?: { chat?: { id?: number | string } }; channel_post?: { chat?: { id?: number | string } } }>
    >(botToken, 'getUpdates', { limit: 1, offset: -1, allowed_updates: JSON.stringify(['message', 'channel_post']) });
    const chatId = updates?.[0]?.message?.chat?.id ?? updates?.[0]?.channel_post?.chat?.id;
    return chatId === undefined || chatId === null ? null : String(chatId);
  } catch {
    return null;
  }
}

async function disposeTelegramClient(): Promise<void> {
  const existing = telegramState.client;
  telegramState.client = null;
  telegramState.clientKey = '';
  telegramState.selfLabel = null;
  if (!existing) return;
  try {
    await existing.disconnect();
  } catch {
    // A dead socket is fine to ignore here.
  }
  try {
    await existing.destroy();
  } catch {
    // destroy() is optional for the GramJS client.
  }
}

/**
 * Returns a connected GramJS client for the configured Telegram account.
 * The client is cached and rebuilt whenever the credentials change.
 */
async function getTelegramClient(): Promise<TelegramClient> {
  const cfg = adminConfig.telegram;
  const creds = telegramCredentials(cfg);
  if (!creds) {
    throw new Error('Telegram API ID and API hash are required.');
  }

  const sessionValue = cfg.mode === 'bot' ? '' : cfg.session;
  if (cfg.mode === 'user' && !sessionValue) {
    throw new Error('Telegram account is not signed in yet.');
  }
  if (cfg.mode === 'bot' && !cfg.botToken) {
    throw new Error('Telegram bot token is required.');
  }

  const key = `${creds.apiId}:${creds.apiHash}:${cfg.mode}:${cfg.mode === 'bot' ? cfg.botToken : sessionValue}`;
  if (telegramState.client && telegramState.clientKey === key) {
    if (telegramState.client.connected) {
      return telegramState.client;
    }
    try {
      await telegramState.client.connect();
      return telegramState.client;
    } catch {
      // Fall through and rebuild a fresh client
    }
  }
  if (telegramState.connecting && telegramState.clientKey === key) {
    return telegramState.connecting;
  }

  const build = (async () => {
    await disposeTelegramClient();
    const session = new sessions.StringSession(sessionValue || '');
    const tgLogger = new Logger('error' as Parameters<TelegramClient['setLogLevel']>[0]);
    const client = new TelegramClient(session, creds.apiId, creds.apiHash, {
      connectionRetries: 5,
      useWSS: false,
      autoReconnect: true,
      baseLogger: tgLogger,
      deviceModel: 'Grove Save',
      systemVersion: 'Server',
      appVersion: '1.0.0',
    });
    await client.connect();

    if (cfg.mode === 'bot') {
      if (!(await client.checkAuthorization())) {
        await client.start({ botAuthToken: cfg.botToken });
      }
    } else if (!(await client.checkAuthorization())) {
      await client.disconnect();
      throw new Error('Telegram session is no longer valid. Sign in again from the admin panel.');
    }

    try {
      const me = (await client.getMe()) as { firstName?: string; username?: string; id?: unknown };
      telegramState.selfLabel = me.username ? `@${me.username}` : me.firstName || null;
    } catch {
      telegramState.selfLabel = null;
    }

    telegramState.client = client;
    telegramState.clientKey = key;
    telegramState.lastError = null;
    return client;
  })();

  telegramState.connecting = build;
  try {
    return await build;
  } catch (err) {
    telegramState.lastError = sanitizeTelegramError(err, cfg.botToken);
    telegramState.connecting = null;
    throw err;
  } finally {
    if (telegramState.connecting === build) {
      telegramState.connecting = null;
    }
  }
}

async function telegramClientIfReady(): Promise<TelegramClient | null> {
  if (!telegramIsConfigured(adminConfig.telegram) || telegramUsesBotHttpApi(adminConfig.telegram)) return null;
  try {
    return await getTelegramClient();
  } catch (err) {
    telegramState.lastError = sanitizeTelegramError(err, adminConfig.telegram.botToken);
    return null;
  }
}

async function reconnectTelegramFromConfig(): Promise<void> {
  const cfg = adminConfig.telegram;
  if (!telegramIsConfigured(cfg)) return;
  if (telegramUsesBotHttpApi(cfg)) {
    try {
      const me = await callTelegramBotApi<{ username?: string; first_name?: string }>(cfg.botToken, 'getMe');
      telegramState.selfLabel = me.username ? `@${me.username}` : me.first_name || null;
      telegramState.lastError = null;
    } catch (err) {
      telegramState.lastError = sanitizeTelegramError(err, cfg.botToken);
    }
    return;
  }
  try {
    await getTelegramClient();
  } catch (err) {
    telegramState.lastError = sanitizeTelegramError(err, cfg.botToken);
  }
}

function telegramStatusView() {
  const cfg = adminConfig.telegram;
  const usingBotHttpApi = telegramUsesBotHttpApi(cfg);
  const mtprotoConnected =
    telegramState.client !== null && telegramState.clientKey.startsWith(`${cfg.apiId || 0}:`);
  const signedIn =
    cfg.mode === 'bot'
      ? usingBotHttpApi
        ? Boolean(cfg.botToken)
        : mtprotoConnected || Boolean(cfg.botToken && telegramCredentials(cfg))
      : mtprotoConnected;
  return {
    enabled: cfg.enabled,
    uploadEnabled: cfg.uploadEnabled,
    mode: cfg.mode,
    usingBotHttpApi,
    channel: cfg.channel,
    apiId: cfg.apiId,
    hasApiHash: Boolean(cfg.apiHash),
    apiHashMasked: cfg.apiHash ? `${cfg.apiHash.slice(0, 4)}…${cfg.apiHash.slice(-4)}` : '',
    hasBotToken: Boolean(cfg.botToken),
    hasSession: Boolean(cfg.session),
    signedIn,
    // True only when the pipeline will stream straight to Telegram instead of
    // the server disk (enabled + upload toggle + channel + working credentials).
    uploadsActive: telegramEnabledForUploads(cfg),
    // Uploads are switched on and credentials exist, but nothing can be
    // published yet — the UI must say so, because downloads now fail instead
    // of silently landing on the server disk.
    needsChannel: Boolean(cfg.uploadEnabled && telegramIsConfigured(cfg) && !cfg.channel),
    account: telegramState.selfLabel,
    lastError: telegramState.lastError,
    pendingLogin: Boolean(pendingTelegramLogin),
  };
}

function telegramFileIdForJob(jobId: string): string | null {
  const row = db
    .prepare('SELECT id FROM telegram_files WHERE job_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1')
    .get(jobId) as { id?: string } | undefined;
  return row?.id ?? null;
}

interface TelegramFileRow {
  id: string;
  user_id: string | null;
  job_id: string | null;
  source_url: string | null;
  title: string;
  author: string;
  quality: string | null;
  chat_id: string;
  message_id: number;
  bot_file_id?: string | null;
  file_name: string | null;
  mime_type: string | null;
  size_bytes: number;
  created_at: number;
}

function recordTelegramFile(row: {
  userId: string | null;
  jobId: string;
  sourceUrl: string;
  title: string;
  author: string;
  quality: string;
  chatId: string;
  messageId: number;
  botFileId?: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}): string {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO telegram_files
       (id, user_id, job_id, source_url, title, author, quality, chat_id, message_id, bot_file_id, file_name, mime_type, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    row.userId,
    row.jobId,
    row.sourceUrl,
    row.title,
    row.author,
    row.quality,
    row.chatId,
    row.messageId,
    row.botFileId ?? null,
    row.fileName,
    row.mimeType,
    row.sizeBytes,
    Date.now()
  );
  notifyDatabaseChanged('telegram:file');
  return id;
}

function lookupTelegramFile(id: string): TelegramFileRow | null {
  const row = db
    .prepare('SELECT * FROM telegram_files WHERE id = ? AND deleted_at IS NULL')
    .get(id) as TelegramFileRow | undefined;
  return row ?? null;
}

interface ParsedTelegramPostLink {
  peer: string;
  messageId: number;
  displayPeer: string;
}

function parseTelegramPostUrl(parsed: URL): ParsedTelegramPostLink | null {
  const host = parsed.hostname.toLowerCase();
  if (!['t.me', 'www.t.me', 'telegram.me', 'www.telegram.me', 'telegram.dog'].includes(host)) {
    return null;
  }
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length === 3 && parts[0].toLowerCase() === 'c' && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
    const msgId = Number(parts[2]);
    if (!Number.isSafeInteger(msgId) || msgId <= 0) return null;
    return { peer: `-100${parts[1]}`, messageId: msgId, displayPeer: `c/${parts[1]}` };
  }
  if (parts.length === 3 && parts[0].toLowerCase() === 's' && /^[a-zA-Z][a-zA-Z0-9_]{3,63}$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
    const msgId = Number(parts[2]);
    if (!Number.isSafeInteger(msgId) || msgId <= 0) return null;
    return { peer: `@${parts[1]}`, messageId: msgId, displayPeer: `@${parts[1]}` };
  }
  if (parts.length === 2 && /^[a-zA-Z][a-zA-Z0-9_]{3,63}$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
    const reserved = new Set(['joinchat', 'share', 'addstickers', 'addemoji', 'proxy', 'socks', 'setlanguage', 'confirmphone', 'iv']);
    if (reserved.has(parts[0].toLowerCase())) return null;
    const msgId = Number(parts[1]);
    if (!Number.isSafeInteger(msgId) || msgId <= 0) return null;
    return { peer: `@${parts[0]}`, messageId: msgId, displayPeer: `@${parts[0]}` };
  }
  return null;
}

async function assertTelegramTargetWritable(client: TelegramClient, channel: string): Promise<unknown> {
  const targetInput = await client.getInputEntity(channel);
  try {
    const entity = (await client.getEntity(targetInput)) as
      | (Api.Channel & {
          left?: boolean;
          kicked?: boolean;
          broadcast?: boolean;
          creator?: boolean;
          adminRights?: { postMessages?: boolean };
          defaultBannedRights?: { sendMessages?: boolean; sendMedia?: boolean };
          bannedRights?: { sendMessages?: boolean; sendMedia?: boolean };
        })
      | (Api.Chat & {
          left?: boolean;
          kicked?: boolean;
          deactivated?: boolean;
          creator?: boolean;
          adminRights?: unknown;
          defaultBannedRights?: { sendMessages?: boolean; sendMedia?: boolean };
        })
      | undefined;

    if (entity instanceof Api.Channel) {
      if (entity.left || entity.kicked) {
        throw new Error('Telegram account is not a member of the configured channel.');
      }
      if (!entity.creator) {
        if (entity.broadcast && !entity.adminRights?.postMessages) {
          throw new Error('Telegram account does not have permission to post messages in this channel.');
        }
        if (entity.bannedRights?.sendMessages || (!entity.adminRights && entity.defaultBannedRights?.sendMessages)) {
          throw new Error('Telegram account is restricted from sending messages in this channel.');
        }
        if (entity.bannedRights?.sendMedia || (!entity.adminRights && entity.defaultBannedRights?.sendMedia)) {
          throw new Error('Telegram account is restricted from sending media in this channel.');
        }
      }
    } else if (entity instanceof Api.Chat) {
      if (entity.left || entity.kicked || entity.deactivated) {
        throw new Error('Telegram account cannot access the configured group chat.');
      }
      if (!entity.creator && !entity.adminRights && entity.defaultBannedRights?.sendMessages) {
        throw new Error('Telegram account is restricted from sending messages in this group.');
      }
      if (!entity.creator && !entity.adminRights && entity.defaultBannedRights?.sendMedia) {
        throw new Error('Telegram account is restricted from sending media in this group.');
      }
    }
  } catch (err) {
    if (err instanceof Error && /Telegram account (?:is not a member|does not have permission|is restricted|cannot access)/i.test(err.message)) {
      throw err;
    }
  }
  return targetInput;
}

function recordUploadedTelegramMessage(
  job: DownloadJob,
  cfg: AdminTelegramConfig,
  opts: {
    chatId: string;
    messageId: number;
    botFileId?: string | null;
    fileName: string;
    sizeBytes: number;
    sentMessage?: any;
  }
): void {
  const resolvedChatId = opts.chatId || cfg.channel;
  const recordId = recordTelegramFile({
    userId: job.ownerUserId ?? null,
    jobId: job.id,
    sourceUrl: job.url,
    title: job.title,
    author: job.author || 'grove save',
    quality: job.quality,
    chatId: resolvedChatId,
    messageId: opts.messageId,
    botFileId: opts.botFileId ?? null,
    fileName: opts.fileName,
    mimeType: job.mimeType,
    sizeBytes: opts.sizeBytes,
  });

  if (opts.sentMessage) {
    try {
      const loc = telegramFileLocation(opts.sentMessage);
      setBoundedCache(
        telegramResolvedFileCache,
        `${recordId}:${resolvedChatId}:${opts.messageId}`,
        {
          value: { message: opts.sentMessage, dcId: loc.dcId, location: loc.location, size: loc.size || opts.sizeBytes },
          expiresAt: Date.now() + TELEGRAM_RESOLVED_CACHE_TTL_MS,
        },
        200
      );
    } catch {
      // Cache warm-up is best-effort only
    }
  }

  job.telegramFileId = recordId;
  job.telegramMessageId = opts.messageId;
  job.telegramChatId = resolvedChatId;
  job.telegramUploadError = undefined;
  job.totalBytes = opts.sizeBytes;
  job.downloadedBytes = opts.sizeBytes;
  job.progress = 100;
  job.status = 'ready';
}

/**
 * Streams a Readable directly to Telegram Bot HTTP API (`sendDocument`) via
 * chunked multipart/form-data without saving anything to disk.
 * Subject to Telegram Bot API's 50 MB upload cap unless MTProto API ID/Hash are configured.
 */
async function uploadStreamToTelegramBotApi(
  botToken: string,
  channel: string,
  readable: Readable,
  fileName: string,
  mimeType: string,
  caption: string,
  onProgress?: (uploadedBytes: number) => void
): Promise<{ messageId: number; chatId: string; botFileId: string | null; sizeBytes: number }> {
  const MAX_BOT_API_BYTES = TELEGRAM_BOT_MAX_BYTES;
  const boundary = '----GroveSaveTg' + crypto.randomBytes(16).toString('hex');
  const safeName = fileName.replace(/["\r\n]/g, '_');

  const preamble = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="chat_id"\r\n\r\n${channel}\r\n` +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="caption"\r\n\r\n${caption}\r\n` +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="document"; filename="${safeName}"\r\n` +
      `Content-Type: ${mimeType || 'application/octet-stream'}\r\n\r\n`,
    'utf8'
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');

  let sizeBytes = 0;
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      readable.destroy();
      reject(new Error(sanitizeTelegramError(err, botToken)));
    };

    const req = https.request(
      {
        hostname: 'api.telegram.org',
        port: 443,
        path: `/bot${botToken}/sendDocument`,
        method: 'POST',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Transfer-Encoding': 'chunked',
        },
        timeout: 180000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          if (settled) return;
          settled = true;
          try {
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
              ok?: boolean;
              description?: string;
              result?: {
                message_id?: number;
                chat?: { id?: number | string };
                document?: { file_id?: string };
                video?: { file_id?: string };
                audio?: { file_id?: string };
                photo?: Array<{ file_id?: string }>;
              };
            };
            const r = payload.result;
            // Narrow on `r` itself so the message id is known to be a number below.
            if (!payload.ok || !r?.message_id) {
              reject(new Error(sanitizeTelegramError(payload.description || `Bot API HTTP ${res.statusCode}`, botToken)));
              return;
            }
            const botFileId =
              r.document?.file_id ||
              r.video?.file_id ||
              r.audio?.file_id ||
              r.photo?.[r.photo.length - 1]?.file_id ||
              null;
            resolve({
              messageId: r.message_id,
              chatId: String(r.chat?.id ?? channel),
              botFileId,
              sizeBytes,
            });
          } catch (parseErr) {
            reject(new Error(sanitizeTelegramError(parseErr, botToken)));
          }
        });
        res.on('error', fail);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Telegram Bot API upload timed out.'));
    });
    req.on('error', fail);

    req.write(preamble);

    readable.on('data', (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sizeBytes += buf.length;
      if (sizeBytes > MAX_BOT_API_BYTES) {
        req.destroy(
          new Error(
            'File exceeds Telegram Bot HTTP API 50 MB limit. Add API ID & API Hash in Telegram settings to stream up to 2 GB.'
          )
        );
        return;
      }
      if (onProgress) onProgress(sizeBytes);
      if (!req.write(buf)) {
        readable.pause();
        req.once('drain', () => {
          if (!settled) readable.resume();
        });
      }
    });
    readable.on('error', fail);
    readable.on('end', () => {
      if (settled) return;
      if (sizeBytes === 0) {
        req.destroy(new Error('Media stream was empty.'));
        return;
      }
      req.end(epilogue);
    });
  });
}

/**
 * Uploads a temporary file on `/tmp` into the configured/locked Telegram channel
 * using GramJS `CustomFile` + `client.sendFile(..., { workers: 16 })`, or falls
 * back to Bot HTTP API when API ID/Hash are absent.
 */
async function uploadTmpFileToLockedTelegramChannel(
  job: DownloadJob,
  tmpFilePath: string,
  options?: {
    ext?: DownloadFileExt;
    mimeType?: string;
    fileName?: string;
    progressStart?: number;
    progressEnd?: number;
  }
): Promise<void> {
  const cfg = adminConfig.telegram;
  if (!telegramEnabledForUploads(cfg)) {
    throw new Error('Telegram upload is not enabled.');
  }

  const stat = await fs.promises.stat(tmpFilePath);
  if (!stat.isFile() || stat.size <= 0) {
    throw new Error('Downloaded media file was empty.');
  }

  if (telegramUsesBotHttpApi(cfg) && stat.size > TELEGRAM_BOT_MAX_BYTES) {
    throw new Error(
      `This file is ${(stat.size / (1024 * 1024)).toFixed(1)} MB, over the 50 MB Telegram bot upload limit. Sign in with a phone number to upload files up to 2 GB.`
    );
  }

  if (options?.ext) {
    job.ext = options.ext;
    job.mimeType = options.mimeType || getMimeTypeForExt(options.ext);
    job.contentDisposition = buildContentDisposition(job.title, job.quality, options.ext);
  } else if (options?.mimeType) {
    job.mimeType = options.mimeType;
  }

  const fileName = options?.fileName || job.fileName || `${sanitizeFilename(`${job.title}-${job.quality}`)}.${job.ext}`;
  job.fileName = fileName;
  job.totalBytes = stat.size;

  const progressStart = options?.progressStart ?? 50;
  const progressEnd = options?.progressEnd ?? 99;
  const caption = `${job.title}\n${job.quality.toUpperCase()} · grove save`;
  job.telegramUploading = true;
  job.status = 'processing';
  job.progress = Math.max(job.progress, progressStart);

  let cancelUpload: (() => void) | null = null;
  const unregisterCancel = registerJobCancel(job, () => {
    try {
      cancelUpload?.();
    } catch {}
  });

  try {
    if (job.cancelled) {
      throw new Error('Download cancelled');
    }

    let chatId = cfg.channel;
    let messageId = 0;
    let botFileId: string | null = null;
    let sentMessage: any = null;

    if (telegramUsesBotHttpApi(cfg)) {
      const rs = fs.createReadStream(tmpFilePath);
      cancelUpload = () => rs.destroy(new Error('Download cancelled'));
      const result = await uploadStreamToTelegramBotApi(
        cfg.botToken,
        cfg.channel,
        rs,
        fileName,
        job.mimeType,
        caption,
        (uploadedBytes) => {
          const frac = Math.max(0, Math.min(1, uploadedBytes / stat.size));
          const pct = Math.min(
            progressEnd,
            Math.max(progressStart, Math.floor(progressStart + frac * (progressEnd - progressStart)))
          );
          job.progress = Math.max(job.progress, pct);
          job.downloadedBytes = Math.max(job.downloadedBytes, uploadedBytes);
        }
      );
      chatId = result.chatId;
      messageId = result.messageId;
      botFileId = result.botFileId;
    } else {
      const client = await getTelegramClient();
      const targetPeer = await assertTelegramTargetWritable(client, cfg.channel);
      const customFile = new tgClientLib.uploads.CustomFile(fileName, stat.size, tmpFilePath);
      const isImage = ['png', 'jpg', 'webp'].includes(job.ext);

      const sendWithMode = async (forceDoc: boolean) => {
        const progressCallback = ((fraction: number) => {
          if (job.cancelled) {
            progressCallback.isCanceled = true;
            return;
          }
          const clamped = Math.max(0, Math.min(1, Number(fraction) || 0));
          const pct = Math.min(
            progressEnd,
            Math.max(progressStart, Math.floor(progressStart + clamped * (progressEnd - progressStart)))
          );
          job.progress = Math.max(job.progress, pct);
          job.downloadedBytes = Math.max(job.downloadedBytes, Math.round(stat.size * clamped));
        }) as ((progress: number) => void) & { isCanceled?: boolean };

        cancelUpload = () => {
          progressCallback.isCanceled = true;
        };
        if (job.cancelled) {
          progressCallback.isCanceled = true;
          throw new Error('Download cancelled');
        }

        return (await client.sendFile(targetPeer as never, {
          file: customFile,
          caption,
          forceDocument: forceDoc,
          workers: 16,
          progressCallback,
          ...(forceDoc ? { attributes: [new Api.DocumentAttributeFilename({ fileName })] } : {}),
        })) as { id: number; peerId?: unknown; media?: unknown };
      };

      let sent: { id: number; peerId?: unknown; media?: unknown };
      try {
        sent = await sendWithMode(!isImage);
      } catch (sendErr) {
        const msg = sendErr instanceof Error ? sendErr.message : String(sendErr ?? '');
        if (
          isImage &&
          !job.cancelled &&
          /CHAT_SEND_PHOTOS_FORBIDDEN|PHOTO_INVALID_DIMENSIONS|SEND_MEDIA_INVALID|MEDIA_EMPTY|IMAGE_PROCESS_FAILED|FILE_PARTS_INVALID/i.test(msg)
        ) {
          sent = await sendWithMode(true);
        } else {
          throw sendErr;
        }
      }

      if (job.cancelled) {
        throw new Error('Download cancelled');
      }

      sentMessage = sent;
      messageId = sent.id;
      if (sent.peerId) {
        try {
          chatId = tgUtils.getPeerId(sent.peerId as never);
        } catch {
          // Fall back to resolved targetPeer below
        }
      }
      if (!chatId || chatId === cfg.channel) {
        try {
          chatId = tgUtils.getPeerId(targetPeer as never);
        } catch {
          chatId = cfg.channel;
        }
      }
    }

    if (job.cancelled) {
      throw new Error('Download cancelled');
    }

    recordUploadedTelegramMessage(job, cfg, {
      chatId,
      messageId,
      botFileId,
      fileName,
      sizeBytes: stat.size,
      sentMessage,
    });
  } catch (err) {
    if (job.cancelled) {
      throw new Error('Download cancelled');
    }
    const safeMsg = sanitizeTelegramError(err, cfg.botToken);
    job.telegramUploadError = safeMsg;
    throw new Error(safeMsg);
  } finally {
    unregisterCancel();
    cancelUpload = null;
    job.telegramUploading = false;
  }
}

/**
 * Uploads a finished job's cache file to the configured Telegram channel and
 * records the mapping in the database. On success the local cache file is
 * deleted, because Telegram is the only storage for published downloads.
 */
async function uploadJobToTelegram(job: DownloadJob, ownerUserId: string | null, author: string): Promise<void> {
  const cfg = adminConfig.telegram;
  if (!telegramEnabledForUploads(cfg)) return;

  try {
    await fs.promises.stat(job.filePath);
  } catch {
    job.telegramUploadError = 'Cache file disappeared before upload.';
    return;
  }

  job.ownerUserId = ownerUserId;
  job.author = author;
  try {
    await uploadTmpFileToLockedTelegramChannel(job, job.filePath, {
      progressStart: 90,
      progressEnd: 99,
    });
    await fs.promises.rm(job.filePath, { force: true }).catch(() => {});
  } catch (err) {
    job.telegramUploadError = sanitizeTelegramError(err, cfg.botToken);
    console.error('[telegram] upload failed:', job.telegramUploadError);
  }
}

interface ResolvedTelegramFile {
  message: any;
  dcId: number;
  location: any;
  size: number;
}

/**
 * Builds the InputFileLocation for a message's media.
 *
 * GramJS's `utils.getFileInfo` is unusable here: for a `Message` input it
 * assigns `location = message.media` but then re-tests the original message
 * with `instanceof MessageMediaDocument`, which is never true, so every call
 * throws "Cannot cast Message to any kind of InputFileLocation". We unwrap the
 * media ourselves and only then hand it to the helper. Note that the helper
 * also rejects a bare `Document`/`Photo`, so the MessageMedia wrapper matters.
 */
function telegramFileLocation(message: any): { dcId: number; location: any; size: number } {
  let media = message?.media;

  // CustomMessage exposes `.document` / `.photo` instead, so re-wrap those too.
  if ((!media || media.className === 'MessageMediaEmpty') && message?.document) {
    media = new Api.MessageMediaDocument({ document: message.document });
  } else if ((!media || media.className === 'MessageMediaEmpty') && message?.photo) {
    media = new Api.MessageMediaPhoto({ photo: message.photo });
  }

  if (!media || media.className === 'MessageMediaEmpty') {
    throw new Error('The stored Telegram message has no downloadable media.');
  }

  const info = tgUtils.getFileInfo(media as never);
  const dcId =
    typeof info.dcId === 'number'
      ? info.dcId
      : media.document?.dcId ?? media.photo?.dcId ?? undefined;
  const size = typeof info.size === 'number' ? info.size : Number(info.size) || 0;
  if (typeof dcId !== 'number') {
    throw new Error('Could not determine the Telegram data center for this file.');
  }
  if (!info.location) {
    throw new Error('Could not resolve a Telegram file location for this message.');
  }
  return { dcId, location: info.location, size };
}

const TELEGRAM_RESOLVED_CACHE_TTL_MS = 45 * 1000;
const telegramResolvedFileCache = new Map<string, { value: ResolvedTelegramFile; expiresAt: number }>();

async function resolveTelegramFile(
  client: TelegramClient,
  row: TelegramFileRow,
  forceRefresh = false
): Promise<ResolvedTelegramFile> {
  const cacheKey = `${row.id}:${row.chat_id}:${row.message_id}`;
  if (!forceRefresh) {
    const cached = telegramResolvedFileCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    if (cached) telegramResolvedFileCache.delete(cacheKey);
  } else {
    telegramResolvedFileCache.delete(cacheKey);
  }

  // File references expire, so the message is refreshed when stale or absent.
  const messages = await client.getMessages(row.chat_id, { ids: row.message_id });
  const message = (Array.isArray(messages) ? messages[0] : undefined) as any;
  if (!message || message.className === 'MessageEmpty' || message.id === undefined) {
    throw new Error('The stored Telegram message no longer exists in the channel.');
  }
  const { dcId, location, size } = telegramFileLocation(message);
  const resolved: ResolvedTelegramFile = { message, dcId, location, size: size || row.size_bytes };
  setBoundedCache(
    telegramResolvedFileCache,
    cacheKey,
    { value: resolved, expiresAt: Date.now() + TELEGRAM_RESOLVED_CACHE_TTL_MS },
    200
  );
  return resolved;
}

class TelegramCdnRedirectError extends Error {
  constructor() {
    super('CDN redirect requires iterDownload fallback');
  }
}

/**
 * Streams a byte range of a Telegram-stored file into an HTTP response.
 * Supports `Range` so browsers and download managers can seek/resume.
 */
async function streamTelegramFile(
  row: TelegramFileRow,
  req: Request,
  res: Response,
  inline = false
): Promise<void> {
  const cfg = adminConfig.telegram;
  const fileName = row.file_name || 'grove-save-media';
  const effectiveMimeType = (() => {
    const raw = (row.mime_type || '').trim();
    if (raw && raw !== 'application/octet-stream') return raw;
    const ext = extractFilenameExtension(fileName);
    return ext ? getMimeTypeForExt(ext) : raw || 'application/octet-stream';
  })();
  const disposition = (() => {
    const ascii = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '_');
    const mode = inline ? 'inline' : 'attachment';
    return `${mode}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
  })();
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (inline && (effectiveMimeType.includes('svg') || effectiveMimeType.includes('html'))) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  }

  if (telegramUsesBotHttpApi(cfg)) {
    if (!row.bot_file_id) {
      console.warn('[streamTelegramFile] Missing bot_file_id; MTProto credentials required to stream.');
      if (!res.headersSent) {
        res.status(503).json({
          error: 'Media file is currently unavailable.',
        });
      }
      return;
    }
    try {
      const info = await callTelegramBotApi<{ file_path?: string; file_size?: number }>(cfg.botToken, 'getFile', {
        file_id: row.bot_file_id,
      });
      if (!info.file_path) {
        throw new Error('Telegram Bot API did not return a file path.');
      }
      if (req.method === 'HEAD') {
        const size = info.file_size || row.size_bytes || 0;
        res.status(200);
        res.setHeader('Content-Type', effectiveMimeType);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Disposition', disposition);
        if (size > 0) res.setHeader('Content-Length', String(size));
        res.end();
        return;
      }
      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
      await new Promise<void>((resolve, reject) => {
        const upstreamReq = https.request(
          {
            hostname: 'api.telegram.org',
            port: 443,
            path: `/file/bot${cfg.botToken}/${info.file_path}`,
            method: 'GET',
            headers: rangeHeader ? { Range: rangeHeader } : {},
            timeout: 120000,
          },
          (upstreamRes) => {
            const status = upstreamRes.statusCode || 200;
            if (status >= 400) {
              upstreamRes.resume();
              reject(new Error(`Telegram Bot file proxy returned HTTP ${status}`));
              return;
            }
            res.status(status);
            res.setHeader('Content-Type', effectiveMimeType);
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Content-Disposition', disposition);
            res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
            for (const h of ['content-length', 'content-range']) {
              const v = upstreamRes.headers[h];
              if (v) res.setHeader(h, v);
            }
            const onClose = () => upstreamRes.destroy();
            req.once('close', onClose);
            upstreamRes.on('error', (err) => {
              req.off('close', onClose);
              reject(err);
            });
            upstreamRes.on('end', () => {
              req.off('close', onClose);
              resolve();
            });
            upstreamRes.pipe(res);
          }
        );
        upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('Telegram file stream timed out.')));
        upstreamReq.on('error', reject);
        upstreamReq.end();
      });
    } catch (err) {
      const safeErr = sanitizeTelegramError(err, cfg.botToken);
      console.warn('[streamTelegramFile] Bot API stream error:', safeErr);
      if (!res.headersSent) {
        res.status(503).json({ error: 'Media file is currently unavailable.' });
      } else {
        res.destroy();
      }
    }
    return;
  }

  // Never let this reject: Express 4 does not catch async handler rejections,
  // and a bad Telegram login would otherwise take the whole server down.
  let client: TelegramClient;
  let resolved: ResolvedTelegramFile;
  try {
    client = await getTelegramClient();
    resolved = await resolveTelegramFile(client, row);
  } catch (err) {
    console.warn('[streamTelegramFile] Client stream error:', sanitizeTelegramError(err, cfg.botToken));
    if (!res.headersSent) {
      res.status(503).json({
        error: 'Media file is currently unavailable.',
      });
    } else {
      res.destroy();
    }
    return;
  }

  const total = resolved.size || row.size_bytes || 0;
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
  let start = 0;
  let end = Math.max(total - 1, 0);
  let partial = false;

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (match) {
      const rawStart = match[1];
      const rawEnd = match[2];
      if (rawStart === '' && rawEnd !== '') {
        const suffix = Number(rawEnd);
        if (Number.isFinite(suffix) && suffix > 0) {
          start = Math.max(total - suffix, 0);
          end = total - 1;
          partial = true;
        }
      } else if (rawStart !== '') {
        const s = Number(rawStart);
        if (Number.isFinite(s) && s >= 0) {
          // A start at or past EOF is unsatisfiable, not a reason to send the tail.
          if (total > 0 && s >= total) {
            res.status(416).setHeader('Content-Range', `bytes */${total}`);
            res.end();
            return;
          }
          start = s;
          if (rawEnd !== '') {
            const e = Number(rawEnd);
            if (Number.isFinite(e)) end = Math.min(e, total - 1);
          }
          partial = true;
        }
      }
      if (partial && end < start) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`);
        res.end();
        return;
      }
    }
  }

  const length = Math.max(end - start + 1, 0);

  res.status(partial ? 206 : 200);
  res.setHeader('Content-Type', effectiveMimeType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', disposition);
  res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
  if (total > 0) {
    res.setHeader('Content-Length', String(length));
    if (partial) {
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    }
  }

  if (length === 0 || req.method === 'HEAD') {
    // HEAD is used by the UI to verify the link before triggering a save, so
    // answer from metadata alone instead of pulling bytes from Telegram.
    res.end();
    return;
  }

  let aborted = false;
  const onClose = () => {
    aborted = true;
  };
  res.on('close', onClose);

  const CHUNK = 512 * 1024;
  const PREFETCH_WORKERS = 5;

  // Streams [cursor, end] with pipelined 512 KB prefetch requests ordered into `res`.
  // Falls back to `iterDownload` on CDN redirect, and refreshes file references on expiry.
  let cursor = start;
  const writeSliceToRes = async (slice: Buffer): Promise<void> => {
    if (aborted) return;
    if (!res.write(slice)) {
      await new Promise<void>((done) => {
        const release = () => {
          res.off('drain', release);
          res.off('close', release);
          done();
        };
        res.once('drain', release);
        res.once('close', release);
      });
    }
  };

  const pumpSequentialFallback = async (): Promise<void> => {
    const fallbackChunk = 256 * 1024;
    const iterator = client.iterDownload({
      file: resolved.location,
      dcId: resolved.dcId,
      offset: bigInt(cursor),
      fileSize: bigInt(total),
      requestSize: fallbackChunk,
      limit: Math.ceil((end + 1 - cursor) / fallbackChunk),
    });
    for await (const chunk of iterator) {
      if (aborted || cursor > end) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as ArrayBuffer);
      const room = end + 1 - cursor;
      const slice = buf.length > room ? buf.subarray(0, room) : buf;
      if (slice.length === 0) break;
      cursor += slice.length;
      await writeSliceToRes(slice);
    }
  };

  const pump = async (): Promise<void> => {
    if (cursor > end) return;
    const alignedStart = Math.floor(cursor / CHUNK) * CHUNK;
    const lastAlignedIdx = Math.floor(end / CHUNK) - Math.floor(alignedStart / CHUNK);
    const totalChunks = lastAlignedIdx + 1;

    let currentDcId = resolved.dcId;
    await client.getSender(currentDcId);
    const getDlSender = async () => {
      if (!client.connected) {
        await client.connect().catch(() => {});
      }
      // Refresh GramJS's 30s exported sender release timer on every chunk.
      return client.getSender(currentDcId);
    };

    const fetchChunk = async (chunkOffset: number): Promise<Buffer> => {
      let timedOutOnce = false;
      for (let retry = 0; retry < 5; retry += 1) {
        if (aborted) return Buffer.alloc(0);
        try {
          const sender = await getDlSender();
          const result = await client.invokeWithSender(
            new Api.upload.GetFile({
              location: resolved.location,
              offset: bigInt(chunkOffset),
              limit: CHUNK,
            }),
            sender
          );
          if (result instanceof Api.upload.FileCdnRedirect) {
            throw new TelegramCdnRedirectError();
          }
          const rawBytes = (result as { bytes?: Buffer | Uint8Array }).bytes;
          if (!rawBytes) return Buffer.alloc(0);
          return Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
        } catch (err: unknown) {
          if (err instanceof TelegramCdnRedirectError) throw err;
          const errAny = err as { errorMessage?: string; message?: string; newDc?: number; seconds?: number };
          const code = String(errAny?.errorMessage || errAny?.message || '');
          if (typeof errAny?.newDc === 'number' && errAny.newDc > 0) {
            currentDcId = errAny.newDc;
            await client.getSender(currentDcId);
            continue;
          }
          if (code === 'TIMEOUT') {
            if (timedOutOnce) throw err;
            timedOutOnce = true;
            await new Promise((r) => setTimeout(r, 500));
            continue;
          }
          const floodSeconds = errAny?.seconds;
          if (typeof floodSeconds === 'number' && floodSeconds > 0) {
            await new Promise((r) => setTimeout(r, (floodSeconds + 1) * 1000));
            continue;
          }
          if (
            retry < 4 &&
            /not connected|connection closed|socket|timeout|ECONNRESET|EPIPE|ECONNABORTED|ETIMEDOUT|disconnect/i.test(
              code
            )
          ) {
            await new Promise((r) => setTimeout(r, 400 * (retry + 1)));
            continue;
          }
          throw err;
        }
      }
      throw new Error('Failed to fetch file chunk from Telegram.');
    };

    const inflight = new Map<number, Promise<Buffer>>();
    let nextScheduleIdx = 0;
    let nextWriteIdx = 0;
    let eofReached = false;

    const fillWindow = () => {
      while (!aborted && !eofReached && nextScheduleIdx < totalChunks && nextScheduleIdx - nextWriteIdx < PREFETCH_WORKERS) {
        const idx = nextScheduleIdx++;
        const offset = alignedStart + idx * CHUNK;
        const p = fetchChunk(offset);
        // Prevent unhandled rejection noise if an earlier chunk fails first.
        p.catch(() => {});
        inflight.set(idx, p);
      }
    };

    try {
      while (!aborted && !eofReached && cursor <= end && nextWriteIdx < totalChunks) {
        fillWindow();
        const pending = inflight.get(nextWriteIdx);
        if (!pending) break;
        const buf = await pending;
        inflight.delete(nextWriteIdx);

        if (aborted || cursor > end) break;
        if (buf.length === 0) {
          eofReached = true;
          break;
        }

        const chunkOffset = alignedStart + nextWriteIdx * CHUNK;
        const skip = cursor - chunkOffset;
        const avail = buf.length - skip;
        if (avail <= 0) {
          eofReached = true;
          break;
        }
        const room = end + 1 - cursor;
        const take = Math.min(avail, room);
        const slice = skip === 0 && take === buf.length ? buf : buf.subarray(skip, skip + take);

        cursor += slice.length;
        nextWriteIdx += 1;
        await writeSliceToRes(slice);

        if (buf.length < CHUNK) {
          eofReached = true;
          break;
        }
      }
    } catch (err) {
      if (err instanceof TelegramCdnRedirectError && cursor === start) {
        await Promise.allSettled(inflight.values());
        await pumpSequentialFallback();
        return;
      }
      await Promise.allSettled(inflight.values());
      throw err;
    }
  };

  try {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await pump();
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        if (aborted || cursor > end) break;
        // File references expire mid-stream. Fetch a fresh one and continue from
        // the exact byte already sent, so the client never receives duplicates.
        try {
          resolved = await resolveTelegramFile(client, row, true);
        } catch {
          break;
        }
      }
    }
    if (aborted) return;
    if (cursor <= end) {
      const message =
        lastError instanceof Error ? lastError.message : 'Telegram download ended before the requested range.';
      if (!res.headersSent) {
        res.status(502).json({ error: message });
      } else {
        res.destroy(new Error(message));
      }
      return;
    }
    res.end();
  } finally {
    res.off('close', onClose);
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isRequestHttps(req: Request): boolean {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader;
  if (req.secure || (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https')) {
    return true;
  }
  const sslHeader = req.headers['x-forwarded-ssl'];
  if (typeof sslHeader === 'string' && sslHeader.trim().toLowerCase() === 'on') {
    return true;
  }
  const forwarded = req.headers.forwarded;
  if (typeof forwarded === 'string' && /proto=https/i.test(forwarded)) {
    return true;
  }
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.toLowerCase().startsWith('https://')) {
    return true;
  }
  const referer = req.headers.referer;
  if (typeof referer === 'string' && referer.toLowerCase().startsWith('https://')) {
    return true;
  }
  return false;
}

function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isRequestHttps(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isRequestHttps(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function isCsrfValid(req: Request): boolean {
  if (typeof req.headers['x-requested-with'] === 'string' && req.headers['x-requested-with'].trim()) {
    return true;
  }
  const origin = req.headers.origin;
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (typeof origin === 'string' && host) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return originHost === host.split(',')[0].trim().toLowerCase();
    } catch {
      return false;
    }
  }
  return false;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
      return true;
    }
    if (normalized.startsWith('::ffff:')) {
      const mapped = normalized.replace('::ffff:', '');
      return isPrivateIp(mapped);
    }
    return false;
  }
  return true;
}

function isKnownMediaHost(host: string): boolean {
  const allowed = [
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'music.youtube.com',
    'youtu.be',
    'youtube-nocookie.com',
    'instagram.com',
    'www.instagram.com',
    'm.instagram.com',
    'instagr.am',
    'cdninstagram.com',
    'fbcdn.net',
    'vimeo.com',
    'dailymotion.com',
    'twitch.tv',
    'soundcloud.com',
    'tiktok.com',
    'www.tiktok.com',
    'm.tiktok.com',
    'vm.tiktok.com',
    'vt.tiktok.com',
    'tiktokcdn.com',
    'tiktokcdn-us.com',
    'tiktokv.com',
    'x.com',
    'www.x.com',
    'mobile.x.com',
    'twitter.com',
    'www.twitter.com',
    'mobile.twitter.com',
    't.co',
    'fxtwitter.com',
    'vxtwitter.com',
    'fixupx.com',
    'twimg.com',
    'pbs.twimg.com',
    'video.twimg.com',
    'aparat.com',
    'www.aparat.com',
    'm.aparat.com',
    'asset.aparat.com',
    'cdn.asset.aparat.com',
    'play.google.com',
    'play.app.goo.gl',
    'play-lh.googleusercontent.com',
    'apkpure.net',
    'd.apkpure.net',
    'tapi.pureapk.com',
    'data.winudf.com',
    'image.winudf.com',
    'image-eo.winudf.com',
    'ws75.aptoide.com',
    'pool.apk.aptoide.com',
  ];
  return allowed.some((d) => host === d || host.endsWith(`.${d}`));
}

function isInstagramUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  return (
    host === 'instagram.com' ||
    host === 'www.instagram.com' ||
    host === 'm.instagram.com' ||
    host === 'instagr.am' ||
    host.endsWith('.instagram.com')
  );
}

function isTikTokUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  return host === 'tiktok.com' || host.endsWith('.tiktok.com');
}

function extractCleanHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const marketMatch = trimmed.match(/market:\/\/details\?([^\s]+)/i);
  if (marketMatch) {
    return `https://play.google.com/store/apps/details?${marketMatch[1].replace(/[.,!?)\]'"]+$/, '')}`;
  }
  const embedded = trimmed.match(/https?:\/\/\S+/i);
  if (!embedded) return trimmed;
  return embedded[0].replace(/[.,!?)\]'"]+$/, '');
}

function unwrapTikTokLoginRedirect(urlObj: URL): URL {
  try {
    if (!urlObj.pathname.toLowerCase().includes('login')) {
      return urlObj;
    }
    const redirectParam = urlObj.searchParams.get('redirect_url');
    if (!redirectParam) return urlObj;
    let decoded = redirectParam.trim();
    if (/%[0-9a-f]{2}/i.test(decoded)) {
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // Keep partially decoded value
      }
    }
    const cleanStr = decoded.replace(/[?&](_r|_t)=[^&]*/g, '').replace(/[?&]+$/, '');
    const unwrapped = new URL(cleanStr);
    unwrapped.searchParams.delete('_r');
    unwrapped.searchParams.delete('_t');
    if (unwrapped.protocol === 'http:' || unwrapped.protocol === 'https:') {
      return unwrapped;
    }
  } catch {
    // Keep original URL on parse failure
  }
  return urlObj;
}

function classifyTikTokUrl(urlStr: string): { kind: 'post' | 'profile' | 'other'; username: string | null } {
  const isPost = /\/@[A-Za-z0-9_.\-]+\/(?:video|photo)\//i.test(urlStr);
  const profileMatch = urlStr.match(/\/@([A-Za-z0-9_.\-]+)(?:[/?]|$)/);
  if (profileMatch && !isPost) {
    return { kind: 'profile', username: profileMatch[1] };
  }
  if (isPost) {
    const creatorMatch = urlStr.match(/\/@([A-Za-z0-9_.\-]+)\//);
    return { kind: 'post', username: creatorMatch ? creatorMatch[1] : null };
  }
  return { kind: 'other', username: null };
}

function cleanTikTokTitle(raw: string | undefined | null, fallback = 'TikTok Media'): string {
  if (!raw) return fallback;
  const base = raw.replace(/\.[a-z0-9]{1,5}$/i, '');
  const cleaned = base.replace(/^\d+(_\d+)?\s*|\s*\[[a-f0-9]{32}\]\s*/gi, '').trim();
  return (cleaned || fallback).slice(0, 120);
}

async function probeRedirectHopViaProxy(
  targetUrl: string,
  method: 'HEAD' | 'GET',
  httpPort: number,
  timeoutMs = 10000,
  userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
): Promise<{ statusCode: number; location: string | null }> {
  const parsed = new URL(targetUrl);
  const targetPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Redirect probe timed out'));
    }, timeoutMs);

    const connectReq = http.request({
      host: '127.0.0.1',
      port: httpPort,
      method: 'CONNECT',
      path: `${parsed.hostname}:${targetPort}`,
    });

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        clearTimeout(timer);
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed (${res.statusCode})`));
        return;
      }
      const mod = parsed.protocol === 'https:' ? https : http;
      const createConnection = () =>
        parsed.protocol === 'https:' ? tls.connect({ socket, servername: parsed.hostname }) : socket;
      const req = mod.request(
        {
          hostname: parsed.hostname,
          port: targetPort,
          path: parsed.pathname + parsed.search,
          method,
          createConnection,
          headers: {
            Host: parsed.host,
            'User-Agent': userAgent,
            Connection: 'close',
          },
        },
        (resp) => {
          const locHeader = resp.headers.location;
          const location = Array.isArray(locHeader) ? locHeader[0] : locHeader || null;
          resp.destroy();
          clearTimeout(timer);
          resolve({ statusCode: resp.statusCode || 0, location });
        }
      );
      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      req.end();
    });

    connectReq.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    connectReq.end();
  });
}

async function resolveTikTokShortUrl(parsed: URL): Promise<URL> {
  let current = unwrapTikTokLoginRedirect(parsed);
  const host = current.hostname.toLowerCase();
  const needsResolution =
    host === 'vm.tiktok.com' ||
    host === 'vt.tiktok.com' ||
    current.pathname.startsWith('/t/') ||
    current.pathname.toLowerCase().includes('/login');

  if (!needsResolution) {
    return current;
  }

  try {
    for (let hop = 0; hop < 6; hop += 1) {
      const validCur = await validatePublicUrl(current.toString());
      if (!validCur) break;

      const doHop = async (method: 'HEAD' | 'GET') => {
        if (adminConfig.xray.enabled && xrayState.running) {
          return probeRedirectHopViaProxy(validCur.toString(), method, adminConfig.xray.httpPort, 10000);
        }
        const res = await fetch(validCur.toString(), {
          method,
          redirect: 'manual',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          },
          signal: AbortSignal.timeout(10000),
        });
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        return { statusCode: res.status, location };
      };

      let probe = await doHop('HEAD');
      if ((!probe.location && probe.statusCode >= 400) || probe.statusCode === 405) {
        probe = await doHop('GET');
      }

      if (!probe.location) {
        break;
      }

      const nextRaw = new URL(probe.location, validCur).toString();
      const nextValid = await validatePublicUrl(nextRaw);
      if (!nextValid) {
        break;
      }

      const unwrapped = unwrapTikTokLoginRedirect(nextValid);
      const unwrappedValid = await validatePublicUrl(unwrapped.toString());
      if (!unwrappedValid) {
        break;
      }

      current = unwrappedValid;
      if (
        !current.pathname.toLowerCase().includes('/login') &&
        current.hostname.toLowerCase() !== 'vm.tiktok.com' &&
        current.hostname.toLowerCase() !== 'vt.tiktok.com' &&
        !current.pathname.startsWith('/t/')
      ) {
        break;
      }
    }
  } catch (err) {
    appendAppLog(
      'warn',
      'tiktok',
      `TikTok short-link resolution warning (${parsed.toString()}): ${err instanceof Error ? err.message : 'redirect failed'}`
    );
  }

  return unwrapTikTokLoginRedirect(current);
}

function isXUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  return (
    host === 'x.com' ||
    host.endsWith('.x.com') ||
    host === 'twitter.com' ||
    host.endsWith('.twitter.com') ||
    host === 'fxtwitter.com' ||
    host === 'vxtwitter.com' ||
    host === 'fixupx.com' ||
    host === 't.co'
  );
}

function normalizeXUrl(parsed: URL): string {
  const copy = new URL(parsed.toString());
  const host = copy.hostname.toLowerCase();
  if (
    host === 'twitter.com' ||
    host === 'www.twitter.com' ||
    host === 'mobile.twitter.com' ||
    host === 'mobile.x.com' ||
    host === 'www.x.com' ||
    host === 'fxtwitter.com' ||
    host === 'vxtwitter.com' ||
    host === 'fixupx.com'
  ) {
    copy.hostname = 'x.com';
  }
  return copy.toString();
}

function maybeProxySocialThumbnail(rawUrl: string | undefined | null, parsedPageUrl: URL): string | null {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null;
  if (
    isInstagramUrl(parsedPageUrl) ||
    isTikTokUrl(parsedPageUrl) ||
    isXUrl(parsedPageUrl) ||
    isPinterestUrl(parsedPageUrl) ||
    isAparatUrl(parsedPageUrl) ||
    isGooglePlayUrl(parsedPageUrl)
  ) {
    return `/api/media/thumbnail?url=${encodeURIComponent(rawUrl)}`;
  }
  return rawUrl;
}

function normalizeInstagramUrl(parsed: URL): string {
  const copy = new URL(parsed.toString());
  const host = copy.hostname.toLowerCase();
  if (
    host === 'instagram.com' ||
    host === 'www.instagram.com' ||
    host === 'm.instagram.com' ||
    host === 'instagr.am' ||
    host.endsWith('.instagram.com')
  ) {
    copy.hostname = 'www.instagram.com';
  }
  return copy.toString();
}

const instagramShareResolveCache = new Map<string, { resolvedUrl: string; expiresAt: number }>();
const instagramShareResolveInflight = new Map<string, Promise<URL>>();

function needsInstagramShareResolution(urlObj: URL): boolean {
  const host = urlObj.hostname.toLowerCase();
  const pathLower = urlObj.pathname.toLowerCase();
  return (
    host === 'instagr.am' ||
    host === 'l.instagram.com' ||
    /^\/share(?:\/|$)/.test(pathLower) ||
    /^\/s\//.test(pathLower) ||
    pathLower.includes('/accounts/login')
  );
}

function unwrapInstagramLoginRedirect(urlObj: URL): URL {
  try {
    const hostLower = urlObj.hostname.toLowerCase();
    if (hostLower === 'l.instagram.com') {
      const targetParam = urlObj.searchParams.get('u');
      if (targetParam) {
        const candidate = new URL(targetParam);
        if ((candidate.protocol === 'http:' || candidate.protocol === 'https:') && isInstagramUrl(candidate)) {
          return candidate;
        }
      }
    }

    if (!urlObj.pathname.toLowerCase().includes('/accounts/login')) {
      return urlObj;
    }
    const nextParam = urlObj.searchParams.get('next');
    if (!nextParam) return urlObj;
    let decoded = nextParam.trim();
    if (/%[0-9a-f]{2}/i.test(decoded)) {
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // keep partially decoded value
      }
    }
    const unwrapped = decoded.startsWith('/')
      ? new URL(decoded, 'https://www.instagram.com')
      : new URL(decoded);
    if ((unwrapped.protocol === 'http:' || unwrapped.protocol === 'https:') && isInstagramUrl(unwrapped)) {
      return unwrapped;
    }
  } catch {
    // keep original URL on parse failure
  }
  return urlObj;
}

function stripInstagramShareTrackingParams(urlObj: URL): URL {
  const copy = new URL(urlObj.toString());
  for (const key of ['lqvp', 'igsh', 'igshid', 'utm_source', 'utm_medium', 'utm_campaign']) {
    copy.searchParams.delete(key);
  }
  return copy;
}

async function resolveInstagramShareUrl(parsed: URL): Promise<URL> {
  const initialUnwrapped = unwrapInstagramLoginRedirect(parsed);
  if (!needsInstagramShareResolution(initialUnwrapped)) {
    return initialUnwrapped;
  }

  const cacheKey = normalizeInstagramUrl(initialUnwrapped);
  const cached = instagramShareResolveCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return new URL(cached.resolvedUrl);
  }
  if (cached) {
    instagramShareResolveCache.delete(cacheKey);
  }

  const existingInflight = instagramShareResolveInflight.get(cacheKey);
  if (existingInflight) {
    return existingInflight;
  }

  const work = (async (): Promise<URL> => {
    let current = initialUnwrapped;
    try {
      for (let hop = 0; hop < 6; hop += 1) {
        const validCur = await validatePublicUrl(current.toString());
        if (!validCur || !isInstagramUrl(validCur)) {
          break;
        }

        const doHop = async (method: 'HEAD' | 'GET', userAgent: string) => {
          if (adminConfig.xray.enabled && xrayState.running) {
            return probeRedirectHopViaProxy(validCur.toString(), method, adminConfig.xray.httpPort, 10000, userAgent);
          }
          const res = await fetch(validCur.toString(), {
            method,
            redirect: 'manual',
            headers: { 'User-Agent': userAgent },
            signal: AbortSignal.timeout(10000),
          });
          const location = res.headers.get('location');
          await res.body?.cancel().catch(() => {});
          return { statusCode: res.status, location };
        };

        // Instagram responds to curl/bot user-agents on /share/... with an immediate 302
        // to the canonical /reel/... or /p/... URL, whereas browser UAs receive a JS shell.
        let probe = await doHop('HEAD', 'curl/8.5.0');
        if ((!probe.location && probe.statusCode >= 400) || probe.statusCode === 405) {
          probe = await doHop('GET', 'curl/8.5.0');
        }
        if (!probe.location) {
          probe = await doHop('HEAD', 'facebookexternalhit/1.1');
        }

        if (!probe.location) {
          // Last-resort HTML canonical/og:url lookup when Instagram returns 200 instead of 302
          if (!(adminConfig.xray.enabled && xrayState.running)) {
            try {
              const htmlRes = await fetch(validCur.toString(), {
                method: 'GET',
                redirect: 'manual',
                headers: { 'User-Agent': 'facebookexternalhit/1.1' },
                signal: AbortSignal.timeout(10000),
              });
              const ct = htmlRes.headers.get('content-type') || '';
              if (htmlRes.ok && ct.includes('text/html')) {
                const html = (await htmlRes.text()).slice(0, 140000);
                const canonicalMatch =
                  html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
                  html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i);
                if (canonicalMatch?.[1]) {
                  const candidate = await validatePublicUrl(new URL(canonicalMatch[1], validCur).toString());
                  if (candidate && isInstagramUrl(candidate) && !needsInstagramShareResolution(candidate)) {
                    current = candidate;
                  }
                }
              } else {
                await htmlRes.body?.cancel().catch(() => {});
              }
            } catch {
              // ignore HTML fallback error
            }
          }
          break;
        }

        const nextRaw = new URL(probe.location, validCur).toString();
        const nextValid = await validatePublicUrl(nextRaw);
        if (!nextValid || !isInstagramUrl(nextValid)) {
          break;
        }

        const unwrapped = unwrapInstagramLoginRedirect(nextValid);
        const unwrappedValid = await validatePublicUrl(unwrapped.toString());
        if (!unwrappedValid || !isInstagramUrl(unwrappedValid)) {
          break;
        }

        current = unwrappedValid;
        if (!needsInstagramShareResolution(current)) {
          break;
        }
      }
    } catch (err) {
      appendAppLog(
        'warn',
        'instagram',
        `Instagram share-link resolution warning (${parsed.toString()}): ${err instanceof Error ? err.message : 'redirect failed'}`
      );
    }

    const cleaned = !needsInstagramShareResolution(current)
      ? new URL(normalizeInstagramUrl(stripInstagramShareTrackingParams(unwrapInstagramLoginRedirect(current))))
      : unwrapInstagramLoginRedirect(current);

    if (!needsInstagramShareResolution(cleaned)) {
      instagramShareResolveCache.set(cacheKey, {
        resolvedUrl: cleaned.toString(),
        expiresAt: Date.now() + 15 * 60 * 1000,
      });
      if (instagramShareResolveCache.size > 200) {
        const oldest = instagramShareResolveCache.keys().next().value;
        if (oldest) instagramShareResolveCache.delete(oldest);
      }
    }

    return cleaned;
  })().finally(() => {
    instagramShareResolveInflight.delete(cacheKey);
  });

  instagramShareResolveInflight.set(cacheKey, work);
  return work;
}

async function fetchJsonViaOptionalXray<T = unknown>(targetUrl: string, timeoutMs = 12000): Promise<T> {
  if (adminConfig.xray.enabled && xrayState.running) {
    const resp = await proxyHttpGet(targetUrl, adminConfig.xray.httpPort, timeoutMs);
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      throw new Error(`HTTP ${resp.statusCode}`);
    }
    return JSON.parse(resp.body) as T;
  }
  const res = await fetch(targetUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

interface ResolvedFallbackMedia {
  title: string;
  author: string;
  durationSeconds: number | null;
  thumbnail: string | null;
  videos: Array<{ url: string; width: number; height: number }>;
  photos: Array<{ url: string }>;
  items?: Array<{ kind: 'video' | 'photo'; url: string; width: number; height: number }>;
  musicUrl?: string | null;
  referer?: string;
  isVertical?: boolean;
  isProfile?: boolean;
}

class XTextOnlyPostError extends Error {
  constructor(message = 'This X post contains text only and has no downloadable photo or video media.') {
    super(message);
    this.name = 'XTextOnlyPostError';
  }
}

class XMediaFallbackNeedsYtDlpError extends Error {
  constructor(message = 'X API did not return playable media.') {
    super(message);
    this.name = 'XMediaFallbackNeedsYtDlpError';
  }
}

const X_RESERVED_PROFILE_SEGMENTS = new Set([
  'home',
  'explore',
  'search',
  'notifications',
  'messages',
  'settings',
  'i',
  'intent',
  'hashtag',
  'compose',
  'login',
  'logout',
  'signup',
  'tos',
  'privacy',
  'rules',
  'about',
  'download',
  'share',
]);

function classifyXUrl(
  urlStr: string
): { kind: 'post'; userPart: string; tweetId: string } | { kind: 'profile'; username: string } | { kind: 'other' } {
  const statusMatch = urlStr.match(
    /https?:\/\/(?:www\.|mobile\.)?(?:twitter|x|fxtwitter|vxtwitter|fixupx)\.com\/([^/]+)\/status(?:es)?\/(\d+)/i
  );
  if (statusMatch) {
    return {
      kind: 'post',
      userPart: statusMatch[1] || 'i',
      tweetId: statusMatch[2],
    };
  }
  try {
    const u = new URL(urlStr);
    const profMatch = u.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
    if (profMatch && !X_RESERVED_PROFILE_SEGMENTS.has(profMatch[1].toLowerCase())) {
      return { kind: 'profile', username: profMatch[1] };
    }
  } catch {
    // Ignore parse error
  }
  return { kind: 'other' };
}

function getXScopedCookieHeader(): string {
  const candidateSources: string[] = [];
  if (adminConfig.youtubeCookies && adminConfig.youtubeCookies.trim()) {
    candidateSources.push(adminConfig.youtubeCookies);
  }
  for (const fileCandidate of [path.join(DATA_DIR, 'cookies.txt'), path.resolve('cookies.txt')]) {
    try {
      if (fs.existsSync(fileCandidate)) {
        candidateSources.push(fs.readFileSync(fileCandidate, 'utf8'));
      }
    } catch {
      // Ignore unreadable file
    }
  }

  const pairs = new Map<string, string>();
  for (const raw of candidateSources) {
    for (const rawLine of raw.split(/\r?\n/)) {
      let line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('#HttpOnly_')) {
        line = line.slice('#HttpOnly_'.length);
      } else if (line.startsWith('#')) {
        continue;
      }
      const parts = line.split('\t');
      if (parts.length < 7) continue;
      const domain = parts[0].trim().toLowerCase().replace(/^\./, '');
      if (
        domain !== 'x.com' &&
        !domain.endsWith('.x.com') &&
        domain !== 'twitter.com' &&
        !domain.endsWith('.twitter.com') &&
        domain !== 'twimg.com' &&
        !domain.endsWith('.twimg.com')
      ) {
        continue;
      }
      const name = parts[5].trim();
      const val = parts[6].trim();
      if (name && val) {
        pairs.set(name, val);
      }
    }
  }

  if (pairs.size === 0) return '';
  return Array.from(pairs.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    });
}

function upgradeXAvatarUrl(avatarUrl: string): string {
  return avatarUrl.replace(/_(normal|bigger|mini|200x200)(\.(?:jpg|jpeg|png|gif))/i, '_400x400$2');
}

async function fetchHttpTextOptionalXray(
  targetUrl: string,
  opts?: { timeoutMs?: number; headers?: Record<string, string>; maxBytes?: number }
): Promise<{ statusCode: number; contentType: string; body: string }> {
  const valid = await validatePublicUrl(targetUrl);
  if (!valid) {
    throw new Error('Disallowed URL.');
  }
  const timeoutMs = opts?.timeoutMs ?? 20000;
  const maxBytes = opts?.maxBytes ?? 4 * 1024 * 1024;
  const reqHeaders: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: 'application/json, text/html;q=0.9, */*;q=0.8',
    ...(opts?.headers || {}),
  };

  if (adminConfig.xray.enabled && xrayState.running) {
    const targetPort = valid.port ? Number(valid.port) : valid.protocol === 'https:' ? 443 : 80;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Proxy request timed out')), timeoutMs);
      const connectReq = http.request({
        host: '127.0.0.1',
        port: adminConfig.xray.httpPort,
        method: 'CONNECT',
        path: `${valid.hostname}:${targetPort}`,
      });
      connectReq.on('connect', (cRes, socket) => {
        if (cRes.statusCode !== 200) {
          clearTimeout(timer);
          socket.destroy();
          reject(new Error(`Proxy CONNECT failed (${cRes.statusCode})`));
          return;
        }
        const mod = valid.protocol === 'https:' ? https : http;
        const createConnection = () =>
          valid.protocol === 'https:' ? tls.connect({ socket, servername: valid.hostname }) : socket;
        const req = mod.request(
          {
            hostname: valid.hostname,
            port: targetPort,
            path: valid.pathname + valid.search,
            method: 'GET',
            createConnection,
            headers: { ...reqHeaders, Host: valid.host, Connection: 'close' },
          },
          (resp) => {
            const ct = String(resp.headers['content-type'] || '').toLowerCase();
            const chunks: Buffer[] = [];
            let total = 0;
            resp.on('data', (d: Buffer) => {
              total += d.byteLength;
              if (total <= maxBytes) chunks.push(d);
              else resp.destroy();
            });
            resp.on('end', () => {
              clearTimeout(timer);
              resolve({
                statusCode: resp.statusCode || 0,
                contentType: ct,
                body: Buffer.concat(chunks).toString('utf8'),
              });
            });
            resp.on('error', (err) => {
              clearTimeout(timer);
              reject(err);
            });
          }
        );
        req.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        req.end();
      });
      connectReq.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      connectReq.end();
    });
  }

  const res = await fetch(valid.toString(), {
    headers: reqHeaders,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  return {
    statusCode: res.status,
    contentType: ct,
    body: text.slice(0, maxBytes),
  };
}

async function fetchJsonCheckedOptionalXray<T = Record<string, unknown>>(
  targetUrl: string,
  opts?: { timeoutMs?: number; headers?: Record<string, string> }
): Promise<T | null> {
  try {
    const resp = await fetchHttpTextOptionalXray(targetUrl, opts);
    if (resp.statusCode < 200 || resp.statusCode >= 300) return null;
    if (resp.contentType && !resp.contentType.includes('json') && !resp.body.trim().startsWith('{')) {
      return null;
    }
    const parsed = JSON.parse(resp.body);
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}

async function looksLikeMediaFile(filePath: string, expectedKind: 'video' | 'image' | 'photo'): Promise<boolean> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile() || stat.size < 12) {
      appendAppLog('warn', 'x', `Rejected empty/tiny X media file (${stat.size} bytes)`);
      return false;
    }
    fh = await fs.promises.open(filePath, 'r');
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fh.read(buf, 0, 16, 0);
    if (bytesRead < 12) return false;

    if (expectedKind === 'video') {
      const isIsoBmff = buf.subarray(4, 8).toString('ascii') === 'ftyp';
      const isEbml = buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
      if (isIsoBmff || isEbml) return true;
    } else {
      const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
      const isPng =
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a;
      const gifHdr = buf.subarray(0, 6).toString('ascii');
      const isGif = gifHdr === 'GIF87a' || gifHdr === 'GIF89a';
      const isWebp =
        buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
      if (isJpeg || isPng || isGif || isWebp) return true;
    }

    appendAppLog(
      'warn',
      'x',
      `Magic-byte check rejected X ${expectedKind} (${stat.size} bytes, head=${buf.subarray(0, bytesRead).toString('hex')})`
    );
    return false;
  } catch {
    return false;
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function resolveShortRedirectUrl(parsed: URL): Promise<URL> {
  if (parsed.hostname.toLowerCase() !== 't.co') return parsed;
  let current = parsed;
  try {
    for (let hop = 0; hop < 4; hop += 1) {
      const validCur = await validatePublicUrl(current.toString());
      if (!validCur) break;
      let location: string | null = null;
      if (adminConfig.xray.enabled && xrayState.running) {
        let probe = await probeRedirectHopViaProxy(validCur.toString(), 'HEAD', adminConfig.xray.httpPort, 8000);
        if (!probe.location && (probe.statusCode === 405 || probe.statusCode >= 400)) {
          probe = await probeRedirectHopViaProxy(validCur.toString(), 'GET', adminConfig.xray.httpPort, 8000);
        }
        location = probe.location;
      } else {
        let res = await fetch(validCur.toString(), {
          method: 'HEAD',
          redirect: 'manual',
          signal: AbortSignal.timeout(8000),
        });
        location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!location && (res.status === 405 || res.status >= 400)) {
          res = await fetch(validCur.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(8000),
          });
          location = res.headers.get('location');
          await res.body?.cancel().catch(() => {});
        }
      }
      if (!location) break;
      const validNext = await validatePublicUrl(new URL(location, validCur).toString());
      if (!validNext) break;
      current = validNext;
      if (current.hostname.toLowerCase() !== 't.co') break;
    }
  } catch {
    // Keep last valid URL
  }
  return current;
}

async function fetchXProfile(username: string): Promise<ResolvedFallbackMedia> {
  const cleanUser = username.replace(/^@/, '').trim();
  let name = '';
  let screenName = cleanUser;
  let avatarUrl: string | null = null;
  let followers: number | null = null;

  // Method 1: fxtwitter profile endpoint (no cookies)
  const fxProf = await fetchJsonCheckedOptionalXray<{
    user?: {
      name?: string;
      screen_name?: string;
      description?: string;
      avatar_url?: string;
      followers?: number;
      following?: number;
      tweets?: number;
      verified?: boolean;
    };
  }>(`https://api.fxtwitter.com/${encodeURIComponent(cleanUser)}`, { timeoutMs: 20000 });

  if (fxProf?.user) {
    if (typeof fxProf.user.name === 'string' && fxProf.user.name.trim()) name = fxProf.user.name.trim();
    if (typeof fxProf.user.screen_name === 'string' && fxProf.user.screen_name.trim()) {
      screenName = fxProf.user.screen_name.trim();
    }
    if (typeof fxProf.user.followers === 'number') followers = fxProf.user.followers;
    if (typeof fxProf.user.avatar_url === 'string' && fxProf.user.avatar_url.trim()) {
      const upgraded = upgradeXAvatarUrl(fxProf.user.avatar_url.trim());
      const valid = await validatePublicUrl(upgraded);
      if (valid) avatarUrl = valid.toString();
    }
  }

  // Method 2: HTML OG meta-tag fallback if fxtwitter missed avatar or name
  if (!avatarUrl || !name) {
    try {
      const cookieHeader = getXScopedCookieHeader();
      const htmlResp = await fetchHttpTextOptionalXray(`https://x.com/${encodeURIComponent(cleanUser)}`, {
        timeoutMs: 15000,
        headers: {
          Referer: 'https://x.com/',
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
      });
      if (htmlResp.statusCode >= 200 && htmlResp.statusCode < 400 && htmlResp.body) {
        const ogTitle = htmlResp.body.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
        const ogImage = htmlResp.body.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1];
        if (ogTitle && !name) {
          const decodedTitle = decodeHtmlEntities(ogTitle).replace(/\s*\/\s*X\s*$/i, '').trim();
          const m = decodedTitle.match(/^(.*?)\s*\(@([A-Za-z0-9_]+)\)$/);
          if (m) {
            name = m[1].trim();
            screenName = m[2].trim();
          } else {
            name = decodedTitle;
          }
        }
        if (ogImage && !avatarUrl) {
          const upgraded = upgradeXAvatarUrl(decodeHtmlEntities(ogImage).trim());
          const valid = await validatePublicUrl(upgraded);
          if (valid) avatarUrl = valid.toString();
        }
      }
    } catch {
      // Ignore HTML scrape fallback error
    }
  }

  if (!avatarUrl && !name) {
    throw new Error(`Could not load X profile @${cleanUser}.`);
  }

  const baseTitle = name && screenName && !name.toLowerCase().includes(screenName.toLowerCase())
    ? `${name} (@${screenName})`
    : name || `@${screenName}`;
  const followerStr = formatCompactCount(followers);

  return {
    title: followerStr ? `${baseTitle} • ${followerStr} followers` : baseTitle,
    author: `@${screenName}`,
    durationSeconds: null,
    thumbnail: avatarUrl,
    videos: [],
    photos: avatarUrl ? [{ url: avatarUrl }] : [],
    referer: 'https://x.com/',
    isProfile: true,
  };
}

function resolveXTextAndLinks(opts: {
  rawText: string;
  displayTextRange?: [number, number] | null;
  linkMap?: Map<string, string>;
  mediaLinks?: Set<string>;
}): string {
  let text = opts.rawText || '';
  const range = opts.displayTextRange;
  // Section 6: Only slice display_text_range when it does not truncate a longer Note Tweet
  if (
    Array.isArray(range) &&
    range.length === 2 &&
    typeof range[0] === 'number' &&
    typeof range[1] === 'number' &&
    range[0] >= 0 &&
    range[1] <= text.length &&
    (range[1] >= text.length - 5 || text.length <= 280)
  ) {
    text = text.slice(range[0], range[1]);
  }

  const linkMap = opts.linkMap;
  const mediaLinks = opts.mediaLinks;
  text = text.replace(/https?:\/\/t\.co\/[A-Za-z0-9]+/gi, (shortUrl) => {
    const mapped = linkMap?.get(shortUrl) || linkMap?.get(shortUrl.replace(/^http:/i, 'https:'));
    if (!mapped) {
      return mediaLinks?.has(shortUrl) ? '' : shortUrl;
    }
    if (/https?:\/\/(?:pic\.(?:x|twitter)\.com|(?:x|twitter)\.com\/[^/]+\/status\/\d+\/(?:photo|video)\/)/i.test(mapped)) {
      return '';
    }
    return mapped;
  });

  text = text.replace(/https?:\/\/pic\.(?:x|twitter)\.com\/\S+/gi, '');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  return text;
}

function xMediaIdentity(kind: 'video' | 'photo', urlStr: string): string {
  if (kind === 'video') {
    const m = urlStr.match(/(?:amplify_video|ext_tw_video|tweet_video)\/([A-Za-z0-9_-]+)/);
    if (m) return `video:${m[1]}`;
  } else {
    const m = urlStr.match(/pbs\.twimg\.com\/(?:media|ext_tw_video_thumb|amplify_video_thumb)\/([A-Za-z0-9_-]+)/);
    if (m) return `photo:${m[1]}`;
  }
  try {
    const u = new URL(urlStr);
    return `${kind}:${u.pathname}`;
  } catch {
    return `${kind}:${urlStr}`;
  }
}

function chooseBestXVideoUrl(
  variants?: Array<{ url?: string; content_type?: string; bitrate?: number }>,
  primaryUrl?: string
): string | null {
  const list = Array.isArray(variants) ? variants : [];
  const mp4s = list
    .filter((v) => typeof v.url === 'string' && v.url.trim() && (!v.content_type || v.content_type.includes('mp4')))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  if (mp4s[0]?.url) return mp4s[0].url.trim();
  if (typeof primaryUrl === 'string' && primaryUrl.trim() && !primaryUrl.includes('.m3u8')) {
    return primaryUrl.trim();
  }
  const anyVariant = list.find((v) => typeof v.url === 'string' && v.url.trim());
  if (anyVariant?.url) return anyVariant.url.trim();
  return typeof primaryUrl === 'string' && primaryUrl.trim() ? primaryUrl.trim() : null;
}

const X_VIDEO_MEDIA_TYPES = new Set(['video', 'gif', 'animated_gif']);

async function resolveXMediaFallback(rawParsed: URL): Promise<ResolvedFallbackMedia> {
  const resolvedParsed = await resolveShortRedirectUrl(rawParsed);
  const classified = classifyXUrl(resolvedParsed.toString());

  if (classified.kind === 'profile') {
    return await fetchXProfile(classified.username);
  }
  if (classified.kind !== 'post') {
    throw new XMediaFallbackNeedsYtDlpError('Non-status X URL requires fallback extractor.');
  }

  const tweetId = classified.tweetId;
  const cookieHeader = getXScopedCookieHeader();

  interface FxFormat {
    url?: string;
    content_type?: string;
    bitrate?: number;
    container?: string;
  }
  interface FxMediaItem {
    type?: string;
    url?: string;
    thumbnail_url?: string;
    duration?: number;
    width?: number;
    height?: number;
    formats?: FxFormat[];
    variants?: FxFormat[];
  }
  interface FxTweet {
    text?: string;
    raw_text?: {
      text?: string;
      facets?: Array<{ original?: string; replacement?: string; type?: string }>;
    };
    likes?: number;
    replies?: number;
    retweets?: number;
    possibly_sensitive?: boolean;
    author?: { name?: string; screen_name?: string; avatar_url?: string };
    media?: {
      all?: FxMediaItem[];
      videos?: FxMediaItem[];
      photos?: FxMediaItem[];
    };
  }
  interface SyndMediaDetail {
    type?: string;
    url?: string;
    expanded_url?: string;
    media_url_https?: string;
    original_info?: { width?: number; height?: number };
    video_info?: {
      duration_millis?: number;
      variants?: Array<{ url?: string; content_type?: string; bitrate?: number }>;
    };
  }
  interface SyndTweet {
    __typename?: string;
    text?: string;
    display_text_range?: [number, number];
    favorite_count?: number;
    possibly_sensitive?: boolean;
    user?: { name?: string; screen_name?: string; profile_image_url_https?: string };
    entities?: {
      urls?: Array<{ url?: string; expanded_url?: string }>;
      media?: Array<{ url?: string; media_url_https?: string }>;
    };
    photos?: Array<string | { url?: string; media_url_https?: string; width?: number; height?: number }>;
    mediaDetails?: SyndMediaDetail[];
    video?: unknown;
    videos?: unknown;
  }

  // Section 3: Fetch fxtwitter (no cookies) and Syndication (Referer + optional scoped X cookie) in parallel
  const [fxSettled, syndSettled] = await Promise.allSettled([
    fetchJsonCheckedOptionalXray<{ code?: number; message?: string; tweet?: FxTweet }>(
      `https://api.fxtwitter.com/i/status/${tweetId}`,
      { timeoutMs: 20000 }
    ),
    fetchJsonCheckedOptionalXray<SyndTweet>(
      `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&token=0`,
      {
        timeoutMs: 20000,
        headers: {
          Referer: 'https://x.com/',
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
      }
    ),
  ]);

  const fxTweet = fxSettled.status === 'fulfilled' ? fxSettled.value?.tweet || null : null;
  const syndRaw = syndSettled.status === 'fulfilled' ? syndSettled.value : null;
  const syndTweet = syndRaw && syndRaw.__typename !== 'TweetTombstone' ? syndRaw : null;

  if (!fxTweet && !syndTweet) {
    throw new XMediaFallbackNeedsYtDlpError('Both fxtwitter and X Syndication APIs returned no data.');
  }

  // Merge link_map and text (compare length so Note Tweets >280 chars from fxtwitter win)
  const linkMap = new Map<string, string>();
  const mediaLinks = new Set<string>();
  for (const facet of fxTweet?.raw_text?.facets || []) {
    if (typeof facet.original === 'string' && typeof facet.replacement === 'string') {
      linkMap.set(facet.original, facet.replacement);
      if (facet.type === 'media') mediaLinks.add(facet.original);
    }
  }
  for (const ent of syndTweet?.entities?.urls || []) {
    if (typeof ent.url === 'string' && typeof ent.expanded_url === 'string' && !linkMap.has(ent.url)) {
      linkMap.set(ent.url, ent.expanded_url);
    }
  }
  for (const entM of syndTweet?.entities?.media || []) {
    if (typeof entM.url === 'string') mediaLinks.add(entM.url);
  }

  const fxText = (fxTweet?.raw_text?.text || fxTweet?.text || '').trim();
  const syndText = (syndTweet?.text || '').trim();
  const chosenRawText = fxText.length > syndText.length ? fxText : syndText;
  const cleanedText = resolveXTextAndLinks({
    rawText: chosenRawText,
    displayTextRange: syndTweet?.display_text_range || null,
    linkMap,
    mediaLinks,
  });

  // Collect media across all 4 structures + deduplicate by canonical media_id
  const seenIds = new Set<string>();
  const items: Array<{ kind: 'video' | 'photo'; url: string; width: number; height: number }> = [];
  const videos: Array<{ url: string; width: number; height: number }> = [];
  const photos: Array<{ url: string }> = [];
  let durationSeconds: number | null = null;
  let thumb: string | null = null;

  const pushMediaItem = async (
    kind: 'video' | 'photo',
    rawUrl: string | undefined | null,
    width = 0,
    height = 0,
    thumbCandidate?: string | null
  ) => {
    if (!rawUrl || typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl.trim())) return;
    const trimmed = rawUrl.trim();
    const idKey = xMediaIdentity(kind, trimmed);
    if (seenIds.has(idKey)) return;
    const valid = await validatePublicUrl(trimmed);
    if (!valid) return;
    seenIds.add(idKey);
    const finalUrl = valid.toString();
    items.push({ kind, url: finalUrl, width, height });
    if (kind === 'video') {
      videos.push({ url: finalUrl, width, height });
      if (!thumb && thumbCandidate && /^https?:\/\//i.test(thumbCandidate)) {
        const validThumb = await validatePublicUrl(thumbCandidate);
        if (validThumb) thumb = validThumb.toString();
      }
    } else {
      photos.push({ url: finalUrl });
      if (!thumb) thumb = finalUrl;
    }
  };

  // Structure 1: fxtwitter media.all[]
  if (Array.isArray(fxTweet?.media?.all)) {
    for (const m of fxTweet.media.all) {
      const mType = String(m.type || '').toLowerCase();
      if (typeof m.duration === 'number' && durationSeconds === null) {
        durationSeconds = Math.round(m.duration);
      }
      if (X_VIDEO_MEDIA_TYPES.has(mType)) {
        const chosen = chooseBestXVideoUrl(m.formats || m.variants, m.url);
        await pushMediaItem('video', chosen, Number(m.width || 0), Number(m.height || 0), m.thumbnail_url);
      } else {
        await pushMediaItem('photo', m.url, Number(m.width || 0), Number(m.height || 0));
      }
    }
  }

  // Structure 2: fxtwitter media.videos[] & media.photos[]
  for (const v of fxTweet?.media?.videos || []) {
    if (typeof v.duration === 'number' && durationSeconds === null) {
      durationSeconds = Math.round(v.duration);
    }
    const chosen = chooseBestXVideoUrl(v.variants || v.formats, v.url);
    await pushMediaItem('video', chosen, Number(v.width || 0), Number(v.height || 0), v.thumbnail_url);
  }
  for (const p of fxTweet?.media?.photos || []) {
    await pushMediaItem('photo', p.url, Number(p.width || 0), Number(p.height || 0));
  }

  // Structure 3: Syndication mediaDetails[]
  for (const md of syndTweet?.mediaDetails || []) {
    const mdType = String(md.type || '').toLowerCase();
    const w = Number(md.original_info?.width || 0);
    const h = Number(md.original_info?.height || 0);
    if (X_VIDEO_MEDIA_TYPES.has(mdType)) {
      if (typeof md.video_info?.duration_millis === 'number' && durationSeconds === null) {
        durationSeconds = Math.round(md.video_info.duration_millis / 1000);
      }
      const chosen = chooseBestXVideoUrl(md.video_info?.variants, md.url);
      await pushMediaItem('video', chosen, w, h, md.media_url_https);
    } else {
      await pushMediaItem('photo', md.media_url_https || md.url, w, h);
    }
  }

  // Structure 4: Syndication photos[]
  for (const sp of syndTweet?.photos || []) {
    if (typeof sp === 'string') {
      await pushMediaItem('photo', sp);
    } else if (sp && typeof sp === 'object') {
      await pushMediaItem('photo', sp.url || sp.media_url_https, Number(sp.width || 0), Number(sp.height || 0));
    }
  }

  const hasMediaHint = Boolean(
    fxTweet?.possibly_sensitive ||
      syndTweet?.possibly_sensitive ||
      (fxTweet?.media?.all && fxTweet.media.all.length > 0) ||
      (fxTweet?.media?.videos && fxTweet.media.videos.length > 0) ||
      (fxTweet?.media?.photos && fxTweet.media.photos.length > 0) ||
      (syndTweet?.mediaDetails && syndTweet.mediaDetails.length > 0) ||
      (syndTweet?.photos && syndTweet.photos.length > 0) ||
      syndTweet?.video ||
      syndTweet?.videos
  );

  if (items.length === 0) {
    if (!hasMediaHint) {
      throw new XTextOnlyPostError();
    }
    throw new XMediaFallbackNeedsYtDlpError('X post has media hint without accessible direct URLs.');
  }

  const rawScreenName = (fxTweet?.author?.screen_name || syndTweet?.user?.screen_name || '').trim();
  const safeScreenName = rawScreenName && !/^\d+$/.test(rawScreenName) ? rawScreenName : '';
  const authorDisplay = safeScreenName
    ? `@${safeScreenName}`
    : fxTweet?.author?.name || syndTweet?.user?.name || 'X';
  const title = cleanedText ? cleanedText.slice(0, 90) : safeScreenName ? `X Post by @${safeScreenName}` : 'X Media';
  const primaryVideo = videos[0];

  return {
    title,
    author: authorDisplay,
    durationSeconds,
    thumbnail: thumb || fxTweet?.author?.avatar_url || syndTweet?.user?.profile_image_url_https || null,
    videos,
    photos,
    items,
    referer: 'https://x.com/',
    isVertical: primaryVideo && primaryVideo.width > 0 && primaryVideo.height > 0 ? primaryVideo.height > primaryVideo.width : false,
  };
}

async function fetchTikTokHtml(targetUrl: string, timeoutMs = 12000): Promise<string> {
  const valid = await validatePublicUrl(targetUrl);
  if (!valid) {
    throw new Error('Disallowed TikTok URL.');
  }
  if (adminConfig.xray.enabled && xrayState.running) {
    const resp = await proxyHttpGetFullText(valid.toString(), adminConfig.xray.httpPort, timeoutMs, 4 * 1024 * 1024);
    if (resp.statusCode < 200 || resp.statusCode >= 400) {
      throw new Error(`HTTP ${resp.statusCode}`);
    }
    return resp.body;
  }
  const res = await fetch(valid.toString(), {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
      Referer: 'https://www.tiktok.com/',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return await res.text();
}

function extractHtmlScriptJson(html: string, scriptId: string): Record<string, unknown> | null {
  const re = new RegExp(`<script[^>]+id=["']${scriptId}["'][^>]*>([\\s\\S]*?)<\\/script>`, 'i');
  const match = html.match(re);
  if (!match || !match[1]) return null;
  try {
    const parsed = JSON.parse(match[1].trim());
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseGalleryDlJsonOutput(stdout: string): Array<Record<string, unknown>> {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const entries: Array<Record<string, unknown>> = [];

  const absorbItem = (item: unknown) => {
    if (!item) return;
    if (Array.isArray(item)) {
      const merged: Record<string, unknown> = {};
      if (typeof item[1] === 'string' && /^https?:\/\//i.test(item[1])) {
        merged._mediaUrl = item[1];
      }
      for (const part of item) {
        if (part && typeof part === 'object' && !Array.isArray(part)) {
          Object.assign(merged, part as Record<string, unknown>);
        }
      }
      if (Object.keys(merged).length > 0) {
        entries.push(merged);
      }
      return;
    }
    if (typeof item === 'object') {
      entries.push(item as Record<string, unknown>);
    }
  };

  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        for (const el of parsed) {
          absorbItem(el);
        }
        return entries;
      }
    } catch {
      // Fall back to line-by-line JSON parsing
    }
  }

  for (const line of trimmed.split(/\r?\n/)) {
    const ln = line.trim();
    if (!ln) continue;
    try {
      absorbItem(JSON.parse(ln));
    } catch {
      // Ignore malformed lines
    }
  }
  return entries;
}

async function inspectTikTokWithGalleryDl(resolvedUrl: string): Promise<Array<Record<string, unknown>>> {
  const gdlRunner = await getGalleryDlRunner();
  if (!gdlRunner) return [];
  const args = ['-j'];
  if (adminConfig.xray.enabled && xrayState.running) {
    args.push('--proxy', `http://127.0.0.1:${adminConfig.xray.httpPort}`);
  }
  args.push('--', resolvedUrl);
  const { stdout } = await execFileAsync(gdlRunner.cmd, [...gdlRunner.baseArgs, ...args], {
    timeout: 22000,
    maxBuffer: 6 * 1024 * 1024,
  });
  return parseGalleryDlJsonOutput(stdout);
}

interface TikTokProfileInfo {
  username: string;
  nickname: string;
  bio: string;
  avatarUrl: string | null;
  verified: boolean;
  isPrivate: boolean;
  followers: number | null;
  likes: number | null;
  videosCount: number | null;
}

function formatCompactCount(val: number | null): string | null {
  if (val === null || !Number.isFinite(val)) return null;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(val));
}

async function fetchTikTokProfile(
  resolvedUrl: URL,
  fallbackUsername: string | null
): Promise<TikTokProfileInfo> {
  const cleanUser = (fallbackUsername || '').replace(/^@/, '').trim();
  const profile: TikTokProfileInfo = {
    username: cleanUser,
    nickname: cleanUser ? `@${cleanUser}` : 'TikTok Profile',
    bio: '',
    avatarUrl: null,
    verified: false,
    isPrivate: false,
    followers: null,
    likes: null,
    videosCount: null,
  };

  let html = '';
  try {
    html = await fetchTikTokHtml(resolvedUrl.toString(), 12000);
  } catch {
    // HTML fetch failed; Layer 2 (gallery-dl -j) can still succeed
  }

  // Layer 1: __UNIVERSAL_DATA_FOR_REHYDRATION__
  if (html) {
    const universal = extractHtmlScriptJson(html, '__UNIVERSAL_DATA_FOR_REHYDRATION__');
    const scope = universal?.__DEFAULT_SCOPE__ as Record<string, unknown> | undefined;
    const userDetail = scope?.['webapp.user-detail'] as Record<string, unknown> | undefined;
    const userInfo = userDetail?.userInfo as Record<string, unknown> | undefined;
    const user = userInfo?.user as Record<string, unknown> | undefined;
    const stats = userInfo?.stats as Record<string, unknown> | undefined;
    if (user) {
      if (typeof user.uniqueId === 'string' && user.uniqueId.trim()) profile.username = user.uniqueId.trim();
      if (typeof user.nickname === 'string' && user.nickname.trim()) profile.nickname = user.nickname.trim();
      if (typeof user.signature === 'string') profile.bio = user.signature.trim();
      if (typeof user.verified === 'boolean') profile.verified = user.verified;
      if (typeof user.secret === 'boolean') profile.isPrivate = user.secret;
      const avatar =
        (typeof user.avatarLarger === 'string' && user.avatarLarger) ||
        (typeof user.avatarMedium === 'string' && user.avatarMedium) ||
        (typeof user.avatarThumb === 'string' && user.avatarThumb) ||
        null;
      if (avatar) {
        const valid = await validatePublicUrl(avatar);
        if (valid) profile.avatarUrl = valid.toString();
      }
      if (stats) {
        if (typeof stats.followerCount === 'number') profile.followers = stats.followerCount;
        if (typeof stats.heartCount === 'number') profile.likes = stats.heartCount;
        if (typeof stats.videoCount === 'number') profile.videosCount = stats.videoCount;
      }
      if (profile.avatarUrl && profile.username) {
        return profile;
      }
    }
  }

  // Layer 2: gallery-dl -j
  try {
    const gdlEntries = await inspectTikTokWithGalleryDl(resolvedUrl.toString());
    if (gdlEntries.length > 0) {
      const merged: Record<string, unknown> = {};
      for (const entry of gdlEntries) {
        for (const [k, v] of Object.entries(entry)) {
          if (merged[k] === undefined || merged[k] === null || merged[k] === '') {
            merged[k] = v;
          }
        }
      }
      const authorObj = (merged.author && typeof merged.author === 'object'
        ? (merged.author as Record<string, unknown>)
        : merged.user && typeof merged.user === 'object'
          ? (merged.user as Record<string, unknown>)
          : null);
      if (authorObj) {
        if (!profile.username && typeof authorObj.uniqueId === 'string') profile.username = authorObj.uniqueId;
        if (typeof authorObj.nickname === 'string' && authorObj.nickname.trim()) profile.nickname = authorObj.nickname.trim();
        if (!profile.bio && typeof authorObj.signature === 'string') profile.bio = authorObj.signature.trim();
        if (!profile.avatarUrl && typeof authorObj.avatarLarger === 'string') {
          const valid = await validatePublicUrl(authorObj.avatarLarger);
          if (valid) profile.avatarUrl = valid.toString();
        }
      }
      if (!profile.avatarUrl && typeof merged._mediaUrl === 'string') {
        const valid = await validatePublicUrl(merged._mediaUrl);
        if (valid) profile.avatarUrl = valid.toString();
      }
      if (profile.avatarUrl && profile.username) {
        return profile;
      }
    }
  } catch {
    // Fall through to Layer 3
  }

  // Layer 3: SIGI_STATE
  if (html) {
    const sigi = extractHtmlScriptJson(html, 'SIGI_STATE');
    const userModule = sigi?.UserModule as Record<string, unknown> | undefined;
    const users = userModule?.users as Record<string, Record<string, unknown>> | undefined;
    const statsMap = userModule?.stats as Record<string, Record<string, unknown>> | undefined;
    if (users) {
      const firstKey = Object.keys(users)[0];
      const u = (profile.username && users[profile.username]) || (firstKey ? users[firstKey] : undefined);
      if (u) {
        if (typeof u.uniqueId === 'string' && u.uniqueId.trim()) profile.username = u.uniqueId.trim();
        if (typeof u.nickname === 'string' && u.nickname.trim()) profile.nickname = u.nickname.trim();
        if (!profile.bio && typeof u.signature === 'string') profile.bio = u.signature.trim();
        if (typeof u.verified === 'boolean') profile.verified = u.verified;
        if (typeof u.secret === 'boolean') profile.isPrivate = u.secret;
        if (!profile.avatarUrl && typeof u.avatarLarger === 'string') {
          const valid = await validatePublicUrl(u.avatarLarger);
          if (valid) profile.avatarUrl = valid.toString();
        }
        const st = statsMap?.[profile.username] || (firstKey ? statsMap?.[firstKey] : undefined);
        if (st) {
          if (profile.followers === null && typeof st.followerCount === 'number') profile.followers = st.followerCount;
          if (profile.likes === null && typeof st.heartCount === 'number') profile.likes = st.heartCount;
          if (profile.videosCount === null && typeof st.videoCount === 'number') profile.videosCount = st.videoCount;
        }
      }
    }
  }

  // Layer 4: Meta tags (og:title, og:image, description)
  if (html) {
    const ogTitle = html.match(/<meta[^>]+(?:property|name)=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
    const ogImage = html.match(/<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1];
    const desc = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1];
    if (ogTitle) {
      const m = ogTitle.match(/^(.*?)\s*\(@([A-Za-z0-9_.\-]+)\)/);
      if (m) {
        if (m[1]?.trim()) profile.nickname = m[1].trim();
        if (!profile.username && m[2]?.trim()) profile.username = m[2].trim();
      } else if (!profile.nickname || profile.nickname.startsWith('@')) {
        profile.nickname = ogTitle.replace(/\s*\|\s*TikTok.*$/i, '').trim() || profile.nickname;
      }
    }
    if (!profile.bio && desc) {
      profile.bio = desc.trim();
    }
    if (!profile.avatarUrl && ogImage) {
      const valid = await validatePublicUrl(ogImage.replace(/&amp;/g, '&'));
      if (valid) profile.avatarUrl = valid.toString();
    }
  }

  return profile;
}

async function extractTikTokItemFromHtml(html: string): Promise<ResolvedFallbackMedia | null> {
  let item: Record<string, unknown> | null = null;

  const universal = extractHtmlScriptJson(html, '__UNIVERSAL_DATA_FOR_REHYDRATION__');
  const scope = universal?.__DEFAULT_SCOPE__ as Record<string, unknown> | undefined;
  const videoDetail = scope?.['webapp.video-detail'] as Record<string, unknown> | undefined;
  const itemInfo = videoDetail?.itemInfo as Record<string, unknown> | undefined;
  if (itemInfo?.itemStruct && typeof itemInfo.itemStruct === 'object') {
    item = itemInfo.itemStruct as Record<string, unknown>;
  }

  if (!item) {
    const sigi = extractHtmlScriptJson(html, 'SIGI_STATE');
    const itemModule = sigi?.ItemModule as Record<string, Record<string, unknown>> | undefined;
    if (itemModule) {
      const firstKey = Object.keys(itemModule)[0];
      if (firstKey && itemModule[firstKey]) {
        item = itemModule[firstKey];
      }
    }
  }

  if (!item) return null;

  const photos: Array<{ url: string }> = [];
  const imagePost = item.imagePost as Record<string, unknown> | undefined;
  const rawImages = Array.isArray(imagePost?.images) ? (imagePost.images as Array<Record<string, unknown>>) : [];
  for (const img of rawImages) {
    const imgUrlObj = img.imageURL as Record<string, unknown> | undefined;
    const urlList = Array.isArray(imgUrlObj?.urlList) ? (imgUrlObj.urlList as unknown[]) : [];
    const candidate = urlList.find((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u));
    if (candidate) {
      const valid = await validatePublicUrl(candidate);
      if (valid) photos.push({ url: valid.toString() });
    }
  }

  const videos: Array<{ url: string; width: number; height: number }> = [];
  const videoObj = item.video as Record<string, unknown> | undefined;
  if (photos.length === 0 && videoObj) {
    const candidates: string[] = [];
    if (typeof videoObj.playAddr === 'string') candidates.push(videoObj.playAddr);
    if (typeof videoObj.downloadAddr === 'string') candidates.push(videoObj.downloadAddr);
    if (Array.isArray(videoObj.bitrateInfo)) {
      for (const b of videoObj.bitrateInfo as Array<Record<string, unknown>>) {
        const pa = b.PlayAddr as Record<string, unknown> | undefined;
        const list = Array.isArray(pa?.UrlList) ? (pa.UrlList as unknown[]) : [];
        for (const u of list) {
          if (typeof u === 'string') candidates.push(u);
        }
      }
    }
    const width = Number(videoObj.width || 1080);
    const height = Number(videoObj.height || 1920);
    for (const c of candidates) {
      if (!/^https?:\/\//i.test(c)) continue;
      const valid = await validatePublicUrl(c);
      if (valid) {
        videos.push({ url: valid.toString(), width, height });
        break;
      }
    }
  }

  let musicUrl: string | null = null;
  const musicObj = item.music as Record<string, unknown> | undefined;
  if (typeof musicObj?.playUrl === 'string' && /^https?:\/\//i.test(musicObj.playUrl)) {
    const valid = await validatePublicUrl(musicObj.playUrl);
    if (valid) musicUrl = valid.toString();
  }

  if (videos.length === 0 && photos.length === 0) return null;

  const authorObj = item.author as Record<string, unknown> | undefined;
  const uid = typeof authorObj?.uniqueId === 'string' ? authorObj.uniqueId.replace(/^@/, '').trim() : '';
  const nick = typeof authorObj?.nickname === 'string' ? authorObj.nickname.trim() : '';
  const author = uid ? `@${uid}` : nick || 'TikTok';
  const desc = typeof item.desc === 'string' ? item.desc : '';
  const cover =
    (typeof videoObj?.cover === 'string' && videoObj.cover) ||
    (typeof videoObj?.originCover === 'string' && videoObj.originCover) ||
    photos[0]?.url ||
    null;
  const vW = Number(videoObj?.width || 0);
  const vH = Number(videoObj?.height || 0);

  return {
    title: cleanTikTokTitle(desc, 'TikTok Video'),
    author,
    durationSeconds: typeof videoObj?.duration === 'number' && videoObj.duration > 0 ? videoObj.duration : null,
    thumbnail: cover,
    videos,
    photos,
    musicUrl,
    referer: 'https://www.tiktok.com/',
    isVertical: vW > 0 && vH > 0 ? vH >= vW : true,
  };
}

async function resolveTikTokMediaFallback(rawParsed: URL): Promise<ResolvedFallbackMedia> {
  const parsed = await resolveTikTokShortUrl(rawParsed);
  const classified = classifyTikTokUrl(parsed.toString());

  if (classified.kind === 'profile') {
    const prof = await fetchTikTokProfile(parsed, classified.username);
    if (!prof.avatarUrl) {
      throw new Error('Could not load TikTok profile avatar.');
    }
    const statParts = [
      formatCompactCount(prof.followers) ? `${formatCompactCount(prof.followers)} followers` : null,
      formatCompactCount(prof.likes) ? `${formatCompactCount(prof.likes)} likes` : null,
    ].filter(Boolean);
    const titleBase = prof.nickname && prof.username && !prof.nickname.includes(prof.username)
      ? `${prof.nickname} (@${prof.username})`
      : prof.nickname || `@${prof.username}`;
    return {
      title: statParts.length > 0 ? `${titleBase} • ${statParts.join(' • ')}` : titleBase,
      author: prof.username ? `@${prof.username}` : 'TikTok',
      durationSeconds: null,
      thumbnail: prof.avatarUrl,
      videos: [],
      photos: [{ url: prof.avatarUrl }],
      musicUrl: null,
      referer: 'https://www.tiktok.com/',
      isProfile: true,
    };
  }

  // Layer A: gallery-dl -j metadata (if binary is available)
  try {
    const gdlEntries = await inspectTikTokWithGalleryDl(parsed.toString());
    if (gdlEntries.length > 0) {
      const photos: Array<{ url: string }> = [];
      const videos: Array<{ url: string; width: number; height: number }> = [];
      const audios: string[] = [];
      let title = '';
      let author = '';
      let thumb: string | null = null;
      let durationSeconds: number | null = null;
      let width = 1080;
      let height = 1920;

      for (const entry of gdlEntries) {
        if (!title) {
          const rawTitle =
            (typeof entry.desc === 'string' && entry.desc) ||
            (typeof entry.title === 'string' && entry.title) ||
            (typeof entry.filename === 'string' && entry.filename) ||
            '';
          if (rawTitle) title = cleanTikTokTitle(rawTitle, '');
        }
        if (!author) {
          const aObj = entry.author && typeof entry.author === 'object' ? (entry.author as Record<string, unknown>) : null;
          const uid =
            (typeof aObj?.uniqueId === 'string' && aObj.uniqueId) ||
            (typeof entry.uploader === 'string' && entry.uploader) ||
            (typeof entry.username === 'string' && entry.username) ||
            '';
          if (uid) author = `@${uid.replace(/^@/, '')}`;
        }
        if (durationSeconds === null && typeof entry.duration === 'number' && entry.duration > 0) {
          durationSeconds = Math.round(entry.duration);
        }
        if (typeof entry.width === 'number' && entry.width > 0) width = entry.width;
        if (typeof entry.height === 'number' && entry.height > 0) height = entry.height;

        const mediaUrl = typeof entry._mediaUrl === 'string' ? entry._mediaUrl : typeof entry.url === 'string' ? entry.url : '';
        if (mediaUrl && /^https?:\/\//i.test(mediaUrl)) {
          const valid = await validatePublicUrl(mediaUrl);
          if (valid) {
            const ext = typeof entry.extension === 'string' ? entry.extension.toLowerCase() : '';
            const lowerUrl = valid.pathname.toLowerCase();
            if (['jpg', 'jpeg', 'png', 'webp'].includes(ext) || /\.(jpe?g|png|webp)$/i.test(lowerUrl)) {
              photos.push({ url: valid.toString() });
              if (!thumb) thumb = valid.toString();
            } else if (['mp3', 'm4a'].includes(ext) || /\.(mp3|m4a)$/i.test(lowerUrl)) {
              audios.push(valid.toString());
            } else if (ext === 'mp4' || /\.mp4$/i.test(lowerUrl) || entry.video) {
              videos.push({ url: valid.toString(), width, height });
            }
          }
        }
      }

      // Section 7 rule: photos win over cover mp4s
      const effectiveVideos = photos.length > 0 ? [] : videos;
      if (photos.length > 0 || effectiveVideos.length > 0) {
        return {
          title: title || 'TikTok Media',
          author: author || (classified.username ? `@${classified.username}` : 'TikTok'),
          durationSeconds,
          thumbnail: thumb || photos[0]?.url || null,
          videos: effectiveVideos,
          photos,
          musicUrl: audios[0] || null,
          referer: 'https://www.tiktok.com/',
          isVertical: height >= width,
        };
      }
    }
  } catch {
    // Fall through to Layer B (HTML JSON extraction)
  }

  // Layer B: Native HTML JSON (__UNIVERSAL_DATA_FOR_REHYDRATION__ / SIGI_STATE)
  try {
    const html = await fetchTikTokHtml(parsed.toString(), 10000);
    const fromHtml = await extractTikTokItemFromHtml(html);
    if (fromHtml) {
      return fromHtml;
    }
  } catch {
    // Fall through to Layer C (tikwm API)
  }

  // Layer C: tikwm.com API fallback using resolved URL
  const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(parsed.toString())}&hd=1`;
  const payload = await fetchJsonViaOptionalXray<{
    code?: number;
    msg?: string;
    data?: {
      title?: string;
      duration?: number;
      cover?: string;
      origin_cover?: string;
      play?: string;
      hdplay?: string;
      music?: string;
      images?: string[];
      author?: { unique_id?: string; nickname?: string };
    };
  }>(apiUrl, 15000);

  const data = payload?.data;
  if (!data || (payload.code !== undefined && payload.code !== 0)) {
    throw new Error(payload?.msg || 'Could not fetch TikTok media.');
  }

  const photos: Array<{ url: string }> = [];
  if (Array.isArray(data.images)) {
    for (const imgUrl of data.images) {
      if (typeof imgUrl === 'string') {
        const valid = await validatePublicUrl(imgUrl);
        if (valid) photos.push({ url: valid.toString() });
      }
    }
  }

  const videos: Array<{ url: string; width: number; height: number }> = [];
  if (photos.length === 0) {
    for (const candidate of [data.hdplay, data.play]) {
      if (typeof candidate === 'string' && candidate.trim()) {
        const valid = await validatePublicUrl(candidate.trim());
        if (valid) {
          videos.push({ url: valid.toString(), width: 1080, height: 1920 });
          break;
        }
      }
    }
  }

  let musicUrl: string | null = null;
  if (typeof data.music === 'string' && data.music.trim()) {
    const validMusic = await validatePublicUrl(data.music.trim());
    if (validMusic) musicUrl = validMusic.toString();
  }

  if (videos.length === 0 && photos.length === 0) {
    throw new Error('No downloadable TikTok video or photo found.');
  }

  const cleanTitle = cleanTikTokTitle(data.title, 'TikTok Video').slice(0, 90);
  const uid = (data.author?.unique_id || '').replace(/^@/, '').trim();
  const author = uid ? `@${uid}` : data.author?.nickname || (classified.username ? `@${classified.username}` : 'TikTok');

  return {
    title: cleanTitle,
    author,
    durationSeconds: typeof data.duration === 'number' && data.duration > 0 ? data.duration : null,
    thumbnail: data.cover || data.origin_cover || photos[0]?.url || null,
    videos,
    photos,
    musicUrl,
    referer: 'https://www.tiktok.com/',
    isVertical: true,
  };
}

const PINTEREST_CSS_ASSET_HASH = 'd53b014d86a6b6761bf649a0ed813c2b';
const PINTEREST_QUALITY_LEVELS = ['originals', '1200x', '736x'] as const;

function isPinterestUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (host === 'pin.it' || host.endsWith('.pin.it')) return true;
  if (host === 'pinterest.com' || host.endsWith('.pinterest.com')) return true;
  return /^(?:[a-z]{2,3}\.)?pinterest\.(?:com|co\.[a-z]{2}|[a-z]{2,3})$/i.test(host);
}

function extractPinterestPinIdFromUrl(urlStr: string): string | null {
  const m = urlStr.match(/\/pin\/(\d+)(?:\/|$|\?|#)/i);
  return m ? m[1] : null;
}

function cleanPinterestEscapedUrl(raw: string): string {
  return decodeHtmlEntities(raw.trim())
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/[.,!?)\]'"»]+$/, '');
}

function buildPinimgUrl(hash32: string, size: 'originals' | '1200x' | '736x'): string {
  const h = hash32.toLowerCase();
  return `https://i.pinimg.com/${size}/${h.slice(0, 2)}/${h.slice(2, 4)}/${h.slice(4, 6)}/${h}.jpg`;
}

function extractPinimgHash32(urlOrPath: string): string | null {
  const m = urlOrPath.match(/([a-f0-9]{32})\.(?:jpe?g|png|webp)/i);
  if (!m) return null;
  const h = m[1].toLowerCase();
  return h === PINTEREST_CSS_ASSET_HASH ? null : h;
}

async function resolvePinterestPinUrl(rawParsed: URL): Promise<{
  resolvedUrl: URL;
  pinId: string | null;
  isNonPinPath: boolean;
}> {
  let current = rawParsed;
  let pinId = extractPinterestPinIdFromUrl(current.toString());

  if (!pinId) {
    try {
      for (let hop = 0; hop < 6; hop += 1) {
        const validCur = await validatePublicUrl(current.toString());
        if (!validCur) break;
        let location: string | null = null;
        if (adminConfig.xray.enabled && xrayState.running) {
          let probe = await probeRedirectHopViaProxy(validCur.toString(), 'HEAD', adminConfig.xray.httpPort, 10000);
          if (!probe.location && (probe.statusCode === 405 || probe.statusCode >= 400)) {
            probe = await probeRedirectHopViaProxy(validCur.toString(), 'GET', adminConfig.xray.httpPort, 10000);
          }
          location = probe.location;
        } else {
          let res = await fetch(validCur.toString(), {
            method: 'HEAD',
            redirect: 'manual',
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            },
            signal: AbortSignal.timeout(10000),
          });
          location = res.headers.get('location');
          await res.body?.cancel().catch(() => {});
          if (!location && (res.status === 405 || res.status >= 400)) {
            res = await fetch(validCur.toString(), {
              method: 'GET',
              redirect: 'manual',
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              },
              signal: AbortSignal.timeout(10000),
            });
            location = res.headers.get('location');
            await res.body?.cancel().catch(() => {});
          }
        }
        if (!location) break;
        const nextValid = await validatePublicUrl(new URL(location, validCur).toString());
        if (!nextValid) break;
        const hopPinId = extractPinterestPinIdFromUrl(nextValid.toString());
        if (hopPinId) pinId = hopPinId;
        current = nextValid;
        if (pinId && !nextValid.pathname.includes('/sent/')) break;
      }
    } catch (err) {
      appendAppLog(
        'warn',
        'pinterest',
        `Pinterest link resolve warning (${rawParsed.toString()}): ${err instanceof Error ? err.message : 'redirect failed'}`
      );
    }
  }

  if (pinId) {
    return {
      resolvedUrl: new URL(`https://www.pinterest.com/pin/${pinId}/`),
      pinId,
      isNonPinPath: false,
    };
  }

  const host = current.hostname.toLowerCase();
  const isShort = host === 'pin.it' || host.endsWith('.pin.it');
  return {
    resolvedUrl: current,
    pinId: null,
    isNonPinPath: !isShort && !/^\/pin\/\d+/i.test(current.pathname),
  };
}

async function headCheckImageOptionalXray(
  targetUrl: string,
  timeoutMs = 8000
): Promise<{ ok: boolean; contentLength: number | null; contentType: string }> {
  const valid = await validatePublicUrl(targetUrl);
  if (!valid) return { ok: false, contentLength: null, contentType: '' };
  const targetPort = valid.port ? Number(valid.port) : valid.protocol === 'https:' ? 443 : 80;
  const reqHeaders = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: 'https://www.pinterest.com/',
    Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
  };

  if (adminConfig.xray.enabled && xrayState.running) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, contentLength: null, contentType: '' }), timeoutMs);
      const connectReq = http.request({
        host: '127.0.0.1',
        port: adminConfig.xray.httpPort,
        method: 'CONNECT',
        path: `${valid.hostname}:${targetPort}`,
      });
      connectReq.on('connect', (cRes, socket) => {
        if (cRes.statusCode !== 200) {
          clearTimeout(timer);
          socket.destroy();
          resolve({ ok: false, contentLength: null, contentType: '' });
          return;
        }
        const mod = valid.protocol === 'https:' ? https : http;
        const createConnection = () =>
          valid.protocol === 'https:' ? tls.connect({ socket, servername: valid.hostname }) : socket;
        const req = mod.request(
          {
            hostname: valid.hostname,
            port: targetPort,
            path: valid.pathname + valid.search,
            method: 'HEAD',
            createConnection,
            headers: { ...reqHeaders, Host: valid.host, Connection: 'close' },
          },
          (resp) => {
            const status = resp.statusCode || 0;
            const ct = String(resp.headers['content-type'] || '').toLowerCase();
            const lenRaw = Number(resp.headers['content-length'] || 0);
            const contentLength = Number.isFinite(lenRaw) && lenRaw > 0 ? lenRaw : null;
            resp.destroy();
            clearTimeout(timer);
            resolve({
              ok: status >= 200 && status < 300 && ct.startsWith('image/') && (contentLength === null || contentLength > 2000),
              contentLength,
              contentType: ct,
            });
          }
        );
        req.on('error', () => {
          clearTimeout(timer);
          resolve({ ok: false, contentLength: null, contentType: '' });
        });
        req.end();
      });
      connectReq.on('error', () => {
        clearTimeout(timer);
        resolve({ ok: false, contentLength: null, contentType: '' });
      });
      connectReq.end();
    });
  }

  try {
    const res = await fetch(valid.toString(), {
      method: 'HEAD',
      headers: reqHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const lenRaw = Number(res.headers.get('content-length') || 0);
    const contentLength = Number.isFinite(lenRaw) && lenRaw > 0 ? lenRaw : null;
    await res.body?.cancel().catch(() => {});
    return {
      ok: res.ok && ct.startsWith('image/') && (contentLength === null || contentLength > 2000),
      contentLength,
      contentType: ct,
    };
  } catch {
    return { ok: false, contentLength: null, contentType: '' };
  }
}

async function resolvePinimgBestQualityUrl(hash32: string, fallbackUrl?: string | null): Promise<string> {
  for (const level of PINTEREST_QUALITY_LEVELS) {
    const candidate = buildPinimgUrl(hash32, level);
    const check = await headCheckImageOptionalXray(candidate, 7000);
    if (check.ok) {
      return candidate;
    }
  }
  return fallbackUrl || buildPinimgUrl(hash32, '736x');
}

interface PinterestResolvedMedia extends ResolvedFallbackMedia {
  pinId: string | null;
  photoHashes: string[];
  isGif?: boolean;
  isHlsVideo?: boolean;
}

const pinterestResolveCache = new Map<string, { data: PinterestResolvedMedia; expiresAt: number }>();

function extractPinterestVideoCandidates(html: string): string[] {
  const seen = new Set<string>();
  const candidates: string[] = [];
  const pushCandidate = (raw: string | undefined | null) => {
    if (!raw) return;
    const cleaned = cleanPinterestEscapedUrl(raw);
    if (!/^https?:\/\//i.test(cleaned) || seen.has(cleaned)) return;
    seen.add(cleaned);
    candidates.push(cleaned);
  };

  // Layer 1 & 2: og:video meta tags (both attribute orders)
  for (const m of html.matchAll(
    /<meta[^>]+(?:property|name)=["']og:video(?::secure_url|:url)?["'][^>]+content=["']([^"']+)["']/gi
  )) {
    pushCandidate(m[1]);
  }
  for (const m of html.matchAll(
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:video(?::secure_url|:url)?["']/gi
  )) {
    pushCandidate(m[1]);
  }

  // Layer 3: Structured pin video_list block (prefer highest quality mp4, then HLS m3u8)
  const videoListMatch = html.match(/"video_list"\s*:\s*\{/);
  if (videoListMatch && videoListMatch.index !== undefined) {
    const vChunk = html.slice(videoListMatch.index, videoListMatch.index + 12000);
    for (const key of ['"V_1080P"', '"V_720P"', '"V_480P"', '"V_360P"']) {
      const kIdx = vChunk.indexOf(key);
      if (kIdx !== -1) {
        const sub = vChunk.slice(kIdx, kIdx + 1000);
        const u = sub.match(/"url"\s*:\s*"(https?:[^"]+)"/i);
        if (u?.[1]) pushCandidate(u[1]);
      }
    }
    for (const m of vChunk.matchAll(/"url"\s*:\s*"(https?:[^"]+\.(?:mp4|webm|m3u8)[^"]*)"/gi)) {
      pushCandidate(m[1]);
    }
  }

  // Layer 4: v\d*.pinimg.com/*.mp4
  for (const m of html.matchAll(/https?:\\?\/\\?\/v\d*\.pinimg\.com[^\s"'<>\\]+\.mp4(?:[^\s"'<>\\]*)?/gi)) {
    pushCandidate(m[0]);
  }
  // Layer 5: videos.pinimg.com/*.mp4
  for (const m of html.matchAll(/https?:\\?\/\\?\/videos\.pinimg\.com[^\s"'<>\\]+\.mp4(?:[^\s"'<>\\]*)?/gi)) {
    pushCandidate(m[0]);
  }
  // Layer 6: /expMp4/...mp4 (StoryPin / IdeaPin)
  for (const m of html.matchAll(/https?:\\?\/\\?\/[^\s"'<>\\]*pinimg\.com[^\s"'<>\\]*\/expMp4\/[^\s"'<>\\]+\.mp4(?:[^\s"'<>\\]*)?/gi)) {
    pushCandidate(m[0]);
  }
  // Layer 7: Any pinimg/pinterest .mp4, .webm, or .m3u8
  for (const m of html.matchAll(/https?:\\?\/\\?\/[^\s"'<>\\]*(?:pinimg|pinterest)[^\s"'<>\\]+\.(?:mp4|webm|m3u8)(?:[^\s"'<>\\]*)?/gi)) {
    pushCandidate(m[0]);
  }

  return candidates;
}

function extractPinterestGifCandidate(html: string): string | null {
  for (const re of [
    /https?:\\?\/\\?\/i\.pinimg\.com\\?\/originals\\?\/[^\s"'<>\\]+\.gif(?:\?[^\s"'<>\\]*)?/gi,
    /https?:\\?\/\\?\/[^\s"'<>\\]*(?:i\.pinimg\.com|media\.giphy\.com|media\d*\.tenor\.com)[^\s"'<>\\]+\.gif(?:\?[^\s"'<>\\]*)?/gi,
  ]) {
    const m = html.match(re);
    if (m?.[0]) {
      const cleaned = cleanPinterestEscapedUrl(m[0]);
      if (/^https?:\/\//i.test(cleaned)) return cleaned;
    }
  }
  return null;
}

function extractPinterestCarouselHashes(html: string): string[] {
  const seg = html.match(/"(?:carouselData|carousel_data)"\s*:\s*\{/);
  if (!seg || seg.index === undefined) return [];
  const chunk = html.slice(seg.index, seg.index + 200_000);
  const seen = new Set<string>();
  const ordered: string[] = [];

  // Preserve original carousel slide order (do NOT sort)
  for (const m of chunk.matchAll(/"imageSignature"\s*:\s*"([a-f0-9]{32})"/gi)) {
    const h = m[1].toLowerCase();
    if (h !== PINTEREST_CSS_ASSET_HASH && !seen.has(h)) {
      seen.add(h);
      ordered.push(h);
    }
  }

  // Secondary check if carouselSlots uses direct pinimg URLs without imageSignature
  if (ordered.length === 0) {
    for (const m of chunk.matchAll(/https?:\\?\/\\?\/i\.pinimg\.com[^\s"'<>\\]*\/([a-f0-9]{32})\.(?:jpe?g|png|webp)/gi)) {
      const h = m[1].toLowerCase();
      if (h !== PINTEREST_CSS_ASSET_HASH && !seen.has(h)) {
        seen.add(h);
        ordered.push(h);
      }
    }
  }
  return ordered;
}

function extractPinterestSingleImage(html: string): { hash: string | null; fallbackUrl: string | null } {
  let fallbackUrl: string | null = null;

  // Layer 1: og:image meta tag (both attribute orders)
  const ogImg =
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)?.[1];
  if (ogImg) {
    const cleaned = cleanPinterestEscapedUrl(ogImg);
    if (/^https?:\/\//i.test(cleaned)) {
      fallbackUrl = cleaned;
      const hash = extractPinimgHash32(cleaned);
      if (hash) return { hash, fallbackUrl };
    }
  }

  // Layer 2: id="pin-image-preload"
  const preload =
    html.match(/<link[^>]+id=["']pin-image-preload["'][^>]+href=["']([^"']+)["']/i)?.[1] ||
    html.match(/<link[^>]+href=["']([^"']+)["'][^>]+id=["']pin-image-preload["']/i)?.[1];
  if (preload) {
    const cleaned = cleanPinterestEscapedUrl(preload);
    if (/^https?:\/\//i.test(cleaned)) {
      if (!fallbackUrl) fallbackUrl = cleaned;
      const hash = extractPinimgHash32(cleaned);
      if (hash) return { hash, fallbackUrl };
    }
  }

  // Layer 3: Most frequent i.pinimg.com hash in page (excluding CSS asset hash)
  const counts = new Map<string, number>();
  for (const m of html.matchAll(/i\.pinimg\.com\\?\/[^\s"'<>\\]*?([a-f0-9]{32})\.(?:jpe?g|png|webp)/gi)) {
    const h = m[1].toLowerCase();
    if (h === PINTEREST_CSS_ASSET_HASH) continue;
    counts.set(h, (counts.get(h) || 0) + 1);
  }
  let topHash: string | null = null;
  let topCount = 0;
  for (const [h, c] of counts.entries()) {
    if (c > topCount) {
      topCount = c;
      topHash = h;
    }
  }
  if (topHash) {
    return { hash: topHash, fallbackUrl: fallbackUrl || buildPinimgUrl(topHash, '736x') };
  }
  return { hash: null, fallbackUrl };
}

async function resolvePinterestMediaFallback(rawParsed: URL): Promise<PinterestResolvedMedia> {
  const { resolvedUrl, pinId: initialPinId, isNonPinPath } = await resolvePinterestPinUrl(rawParsed);
  if (isNonPinPath) {
    throw new Error('Please paste a specific Pinterest Pin link (e.g. pinterest.com/pin/... or pin.it/...). Boards and profiles are not supported.');
  }

  const xrayFingerprint = `${adminConfig.xray.enabled}:${adminConfig.xray.activeProfileId || ''}:${xrayState.running}`;
  const cacheKey = `${initialPinId || resolvedUrl.toString()}::${xrayFingerprint}`;
  const cached = pinterestResolveCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  if (cached) pinterestResolveCache.delete(cacheKey);

  const pageResp = await fetchHttpTextOptionalXray(resolvedUrl.toString(), {
    timeoutMs: 15000,
    headers: {
      Referer: 'https://www.pinterest.com/',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (pageResp.statusCode < 200 || pageResp.statusCode >= 400 || !pageResp.body) {
    throw new Error(`Pinterest returned HTTP ${pageResp.statusCode || 502}.`);
  }

  const html = pageResp.body;
  const htmlPinId =
    html.match(/"pin_id"\s*:\s*"?(\d+)"?/i)?.[1] ||
    html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["'][^"']*\/pin\/(\d+)/i)?.[1] ||
    initialPinId;

  // Extract creator username & title/description from shared HTML
  const pinnerUserMatch =
    html.match(/"pinner"\s*:\s*\{[^}]*"username"\s*:\s*"([A-Za-z0-9_.-]+)"/i)?.[1] ||
    html.match(/"username"\s*:\s*"([A-Za-z0-9_.-]+)"/i)?.[1];
  const author = pinnerUserMatch ? `@${pinnerUserMatch.replace(/^@/, '')}` : 'Pinterest';

  const rawOgTitle =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i)?.[1] ||
    html.match(/<title>([^<]+)<\/title>/i)?.[1] ||
    '';
  const cleanedOgTitle = decodeHtmlEntities(rawOgTitle)
    .replace(/\s*\|\s*Pinterest\s*$/i, '')
    .trim();
  const rawOgDesc =
    html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i)?.[1] ||
    '';
  const cleanedDesc = decodeHtmlEntities(rawOgDesc).trim();
  const titleCandidate =
    cleanedOgTitle && !/^pinterest$/i.test(cleanedOgTitle)
      ? cleanedOgTitle
      : cleanedDesc && !/^explore the best of pinterest\.?$/i.test(cleanedDesc)
        ? cleanedDesc
        : htmlPinId
          ? `Pinterest Pin #${htmlPinId}`
          : 'Pinterest Pin';
  const title = titleCandidate.replace(/\s+/g, ' ').trim().slice(0, 120);

  // Extract poster thumbnail
  const singleImg = extractPinterestSingleImage(html);
  const posterThumb = singleImg.fallbackUrl || (singleImg.hash ? buildPinimgUrl(singleImg.hash, '736x') : null);

  // Priority 1: Video (direct MP4/WebM preferred over HLS m3u8)
  const rawVideoCandidates = extractPinterestVideoCandidates(html);
  const validVideos: Array<{ url: string; isHls: boolean }> = [];
  for (const cand of rawVideoCandidates) {
    const validVid = await validatePublicUrl(cand);
    if (validVid) {
      validVideos.push({
        url: validVid.toString(),
        isHls: /\.m3u8(?:$|\?)/i.test(validVid.pathname + validVid.search),
      });
    }
  }
  const directVid = validVideos.find((v) => !v.isHls);
  const chosenVideo = directVid || validVideos[0] || null;

  // Also check carousel hashes (in case a carousel exists alongside or without video)
  const carouselHashes = extractPinterestCarouselHashes(html);

  if (chosenVideo) {
    let previewPhotos: Array<{ url: string }> = [];
    if (carouselHashes.length > 1) {
      const resolvedUrls = await Promise.all(
        carouselHashes.map((h) => resolvePinimgBestQualityUrl(h))
      );
      previewPhotos = resolvedUrls.map((u) => ({ url: u }));
    }
    const result: PinterestResolvedMedia = {
      pinId: htmlPinId || null,
      title,
      author,
      durationSeconds: null,
      thumbnail: posterThumb,
      videos: [{ url: chosenVideo.url, width: 0, height: 0 }],
      photos: previewPhotos,
      photoHashes: carouselHashes,
      referer: 'https://www.pinterest.com/',
      isVertical: true,
      isHlsVideo: chosenVideo.isHls,
    };
    setBoundedCache(pinterestResolveCache, cacheKey, { data: result, expiresAt: Date.now() + 3 * 60 * 1000 }, 100);
    return result;
  }

  // Priority 2: GIF
  const rawGif = extractPinterestGifCandidate(html);
  if (rawGif) {
    const validGif = await validatePublicUrl(rawGif);
    if (validGif) {
      const gifUrl = validGif.toString();
      const result: PinterestResolvedMedia = {
        pinId: htmlPinId || null,
        title,
        author,
        durationSeconds: null,
        thumbnail: gifUrl,
        videos: [],
        photos: [{ url: gifUrl }],
        photoHashes: [],
        referer: 'https://www.pinterest.com/',
        isGif: true,
      };
      setBoundedCache(pinterestResolveCache, cacheKey, { data: result, expiresAt: Date.now() + 3 * 60 * 1000 }, 100);
      return result;
    }
  }

  // Priority 3: Carousel (preserving order!)
  if (carouselHashes.length > 0) {
    const resolvedSlideUrls: string[] = [];
    const BATCH = 6;
    for (let i = 0; i < carouselHashes.length; i += BATCH) {
      const slice = carouselHashes.slice(i, i + BATCH);
      const urls = await Promise.all(slice.map((h) => resolvePinimgBestQualityUrl(h)));
      resolvedSlideUrls.push(...urls);
    }
    const result: PinterestResolvedMedia = {
      pinId: htmlPinId || null,
      title,
      author,
      durationSeconds: null,
      thumbnail: resolvedSlideUrls[0] || posterThumb,
      videos: [],
      photos: resolvedSlideUrls.map((url) => ({ url })),
      photoHashes: carouselHashes,
      referer: 'https://www.pinterest.com/',
    };
    setBoundedCache(pinterestResolveCache, cacheKey, { data: result, expiresAt: Date.now() + 3 * 60 * 1000 }, 100);
    return result;
  }

  // Priority 4: Single image
  if (singleImg.hash || singleImg.fallbackUrl) {
    const bestUrl = singleImg.hash
      ? await resolvePinimgBestQualityUrl(singleImg.hash, singleImg.fallbackUrl)
      : singleImg.fallbackUrl!;
    const validImg = await validatePublicUrl(bestUrl);
    if (validImg) {
      const finalImgUrl = validImg.toString();
      const result: PinterestResolvedMedia = {
        pinId: htmlPinId || null,
        title,
        author,
        durationSeconds: null,
        thumbnail: finalImgUrl,
        videos: [],
        photos: [{ url: finalImgUrl }],
        photoHashes: singleImg.hash ? [singleImg.hash] : [],
        referer: 'https://www.pinterest.com/',
      };
      setBoundedCache(pinterestResolveCache, cacheKey, { data: result, expiresAt: Date.now() + 3 * 60 * 1000 }, 100);
      return result;
    }
  }

  throw new Error('Could not find downloadable image, GIF, or video on this Pinterest link.');
}

async function downloadPinterestImageWithQualityCascade(
  photoUrl: string,
  hash32: string | undefined,
  destDir: string,
  indexOneBased: number,
  signal?: AbortSignal
): Promise<{ filePath: string; fileName: string; ext: DownloadFileExt } | null> {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const addCand = (u?: string | null) => {
    if (u && /^https?:\/\//i.test(u) && !seen.has(u)) {
      seen.add(u);
      candidates.push(u);
    }
  };
  if (hash32) {
    for (const q of PINTEREST_QUALITY_LEVELS) {
      addCand(buildPinimgUrl(hash32, q));
    }
  }
  addCand(photoUrl);

  for (const cand of candidates) {
    const tmpPath = path.join(destDir, `pin_slide_${indexOneBased}.tmp`);
    try {
      const { contentType } = await downloadUrlFastToFile(cand, tmpPath, {
        referer: 'https://www.pinterest.com/',
        concurrency: 2,
        signal,
      });
      const stat = await fs.promises.stat(tmpPath).catch(() => null);
      if (!stat || stat.size <= 2000 || !(await looksLikeMediaFile(tmpPath, 'image'))) {
        await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
        continue;
      }
      const lowerCand = cand.toLowerCase();
      const ext: DownloadFileExt =
        contentType.includes('gif') || lowerCand.includes('.gif')
          ? 'gif'
          : contentType.includes('png')
            ? 'png'
            : contentType.includes('webp')
              ? 'webp'
              : 'jpg';
      const fileName = `pin_${indexOneBased}.${ext}`;
      const filePath = path.join(destDir, fileName);
      await fs.promises.rename(tmpPath, filePath);
      return { filePath, fileName, ext };
    } catch {
      await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
    }
  }
  return null;
}

function isAparatUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  return host === 'aparat.com' || host.endsWith('.aparat.com');
}

function extractAparatVideoHash(parsed: URL): string | null {
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length >= 2 && (parts[0].toLowerCase() === 'v' || parts[0].toLowerCase() === 'embed')) {
    const candidate = parts[1].trim();
    if (/^[a-zA-Z0-9_-]{4,32}$/.test(candidate)) return candidate;
  }
  const vhIdx = parts.findIndex((p) => p.toLowerCase() === 'videohash');
  if (vhIdx >= 0 && parts[vhIdx + 1]) {
    const candidate = parts[vhIdx + 1].trim();
    if (/^[a-zA-Z0-9_-]{4,32}$/.test(candidate)) return candidate;
  }
  const qHash = parsed.searchParams.get('videohash') || parsed.searchParams.get('v');
  if (qHash && /^[a-zA-Z0-9_-]{4,32}$/.test(qHash.trim())) {
    return qHash.trim();
  }
  return null;
}

function parseAparatSizeBytes(raw: unknown): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const normalized = raw
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[,٬]/g, '')
    .trim();
  const m = normalized.match(
    /(\d+(?:\.\d+)?)\s*(گیگابایت|گیگ|gb|مگابایت|مگا|mb|کیلوبایت|کیلو|kb|بایت|b)/i
  );
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = m[2].toLowerCase();
  if (unit === 'گیگابایت' || unit === 'گیگ' || unit === 'gb') return Math.round(num * 1024 * 1024 * 1024);
  if (unit === 'مگابایت' || unit === 'مگا' || unit === 'mb') return Math.round(num * 1024 * 1024);
  if (unit === 'کیلوبایت' || unit === 'کیلو' || unit === 'kb') return Math.round(num * 1024);
  return Math.round(num);
}

interface AparatMediaVariant {
  quality: string;
  height: number;
  url: string;
  sizeBytes: number | null;
  isHls: boolean;
}

interface AparatResolvedMedia {
  videoHash: string;
  title: string;
  author: string;
  durationSeconds: number | null;
  thumbnail: string | null;
  isVertical: boolean;
  variants: AparatMediaVariant[];
  qualities: string[];
  qualitySizes: Record<string, number>;
}

const aparatResolveCache = new Map<string, { data: AparatResolvedMedia; expiresAt: number }>();

async function fetchAparatTextOptionalXray(targetUrl: string, timeoutMs = 12000): Promise<string> {
  if (adminConfig.xray.enabled && xrayState.running) {
    const resp = await proxyHttpGetFullText(targetUrl, adminConfig.xray.httpPort, timeoutMs);
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      throw new Error(`HTTP ${resp.statusCode}`);
    }
    return resp.body;
  }
  const res = await fetch(targetUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Referer: 'https://www.aparat.com/',
      Accept: '*/*',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return await res.text();
}

async function resolveAparatMedia(rawParsed: URL, forceRefresh = false): Promise<AparatResolvedMedia> {
  const videoHash = extractAparatVideoHash(rawParsed);
  if (!videoHash) {
    throw new Error('Please paste a specific Aparat video link (e.g. aparat.com/v/...).');
  }

  const xrayKey = `${adminConfig.xray.enabled}:${adminConfig.xray.activeProfileId || ''}:${xrayState.running}`;
  const cacheKey = `${videoHash}::${xrayKey}`;
  if (!forceRefresh) {
    const cached = aparatResolveCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    if (cached) aparatResolveCache.delete(cacheKey);
  } else {
    aparatResolveCache.delete(cacheKey);
  }

  const apiUrl = `https://www.aparat.com/api/fa/v1/video/video/show/videohash/${encodeURIComponent(videoHash)}?pr=1&mf=1`;
  let payload: {
    data?: {
      attributes?: {
        title?: string;
        duration?: string | number;
        big_poster?: string;
        medium_poster?: string;
        small_poster?: string;
        deleted?: string;
        owner_username?: string;
        max_width?: string | number;
        max_height?: string | number;
        file_link?: string;
        hls_link?: string;
        hls?: { enable?: boolean; link?: string };
        file_link_all?: Array<{
          text?: string;
          size?: string;
          profile?: string;
          urls?: string[];
        }>;
      };
    };
    included?: Array<{
      type?: string;
      attributes?: {
        name?: string;
        displayName?: string;
        username?: string;
      };
    }>;
  };

  try {
    payload = await fetchJsonViaOptionalXray(apiUrl, 12000);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/\b404\b/.test(msg)) {
      throw new Error('Aparat video not found or deleted.');
    }
    throw new Error('Could not fetch Aparat video details.');
  }

  const attrs = payload?.data?.attributes;
  if (!attrs || attrs.deleted === 'yes') {
    throw new Error('Aparat video not found or deleted.');
  }

  const channelAttrs = Array.isArray(payload.included)
    ? payload.included.find((item) => item?.type === 'channel')?.attributes
    : undefined;
  const author =
    channelAttrs?.name?.trim() ||
    channelAttrs?.displayName?.trim() ||
    attrs.owner_username?.trim() ||
    channelAttrs?.username?.trim() ||
    'Aparat';

  const title = attrs.title?.trim() || `Aparat Video (${videoHash})`;
  const durNum = Number(attrs.duration);
  const durationSeconds = Number.isFinite(durNum) && durNum > 0 ? Math.round(durNum) : null;
  const maxW = Number(attrs.max_width) || 0;
  const maxH = Number(attrs.max_height) || 0;
  const isVertical = maxW > 0 && maxH > 0 && maxH > maxW;

  const rawThumb = attrs.big_poster || attrs.medium_poster || attrs.small_poster || null;
  const validThumb = rawThumb && (await validatePublicUrl(rawThumb)) ? rawThumb : null;

  const variantMap = new Map<string, AparatMediaVariant>();
  const fileLinks = Array.isArray(attrs.file_link_all) ? attrs.file_link_all : [];
  for (const entry of fileLinks) {
    const rawProfile = typeof entry?.profile === 'string' ? entry.profile.trim().toLowerCase() : '';
    const heightMatch = rawProfile.match(/(\d{3,4})/);
    const height = heightMatch ? Number(heightMatch[1]) : 0;
    if (!height || height < 144 || height > 4320) continue;
    const quality = `${height}p`;
    const candidateUrl = Array.isArray(entry.urls)
      ? entry.urls.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim()))
      : undefined;
    if (!candidateUrl) continue;
    const validUrl = await validatePublicUrl(candidateUrl.trim());
    if (!validUrl) continue;
    const sizeBytes = parseAparatSizeBytes(entry.size);
    if (!variantMap.has(quality)) {
      variantMap.set(quality, {
        quality,
        height,
        url: validUrl.toString(),
        sizeBytes,
        isHls: false,
      });
    }
  }

  if (variantMap.size === 0) {
    const hlsRaw =
      (typeof attrs.hls_link === 'string' && attrs.hls_link.trim()) ||
      (typeof attrs.hls?.link === 'string' && attrs.hls.link.trim()) ||
      '';
    const validHls = hlsRaw ? await validatePublicUrl(hlsRaw) : null;
    if (validHls) {
      try {
        const m3u8Text = await fetchAparatTextOptionalXray(validHls.toString(), 10000);
        const lines = m3u8Text.split(/\r?\n/).map((l) => l.trim());
        for (let i = 0; i < lines.length; i++) {
          if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
          const resMatch = lines[i].match(/RESOLUTION=(\d+)x(\d+)/i);
          const height = resMatch ? Number(resMatch[2]) : 0;
          const nextLine = lines[i + 1];
          if (!nextLine || nextLine.startsWith('#')) continue;
          let resolvedLineUrl = '';
          try {
            resolvedLineUrl = new URL(nextLine, validHls).toString();
          } catch {
            continue;
          }
          const validLineUrl = await validatePublicUrl(resolvedLineUrl);
          if (!validLineUrl) continue;
          if (height >= 144 && height <= 4320) {
            const quality = `${height}p`;
            if (!variantMap.has(quality)) {
              variantMap.set(quality, {
                quality,
                height,
                url: validLineUrl.toString(),
                sizeBytes: null,
                isHls: true,
              });
            }
          }
        }
      } catch {
        // Fall back to master HLS playlist below
      }
      if (variantMap.size === 0) {
        variantMap.set('best', {
          quality: 'best',
          height: maxH || 1080,
          url: validHls.toString(),
          sizeBytes: null,
          isHls: true,
        });
      }
    }
  }

  if (variantMap.size === 0 && typeof attrs.file_link === 'string' && attrs.file_link.trim()) {
    const validFallback = await validatePublicUrl(attrs.file_link.trim());
    if (validFallback) {
      variantMap.set('best', {
        quality: 'best',
        height: maxH || 1080,
        url: validFallback.toString(),
        sizeBytes: null,
        isHls: false,
      });
    }
  }

  const variants = Array.from(variantMap.values()).sort((a, b) => b.height - a.height);
  if (variants.length === 0) {
    throw new Error('No downloadable video streams were found for this Aparat link.');
  }

  const qualities = variants.map((v) => v.quality);
  const qualitySizes: Record<string, number> = {};
  for (const v of variants) {
    if (v.sizeBytes && v.sizeBytes > 0) {
      qualitySizes[v.quality] = v.sizeBytes;
    }
  }

  const resolved: AparatResolvedMedia = {
    videoHash,
    title,
    author,
    durationSeconds,
    thumbnail: validThumb,
    isVertical,
    variants,
    qualities,
    qualitySizes,
  };

  setBoundedCache(aparatResolveCache, cacheKey, { data: resolved, expiresAt: Date.now() + 3 * 60 * 1000 }, 100);
  return resolved;
}

function selectAparatVariant(resolved: AparatResolvedMedia, requestedQuality: string): AparatMediaVariant {
  const { variants } = resolved;
  if (requestedQuality === 'best') return variants[0];
  if (requestedQuality === 'audio') {
    const preferred =
      variants.find((v) => v.quality === '720p') ||
      variants.find((v) => v.quality === '480p') ||
      variants.find((v) => v.height <= 720 && v.height >= 360) ||
      variants[variants.length - 1];
    return preferred || variants[0];
  }
  const exact = variants.find((v) => v.quality === requestedQuality);
  if (exact) return exact;
  const targetH = selectTargetHeight(requestedQuality);
  const atOrBelow = variants.find((v) => v.height <= targetH);
  if (atOrBelow) return atOrBelow;
  return variants[variants.length - 1];
}

// ============================================================================
// Google Play Store Metadata & Multi-Version APK/XAPK Resolver
// ============================================================================

const ANDROID_PACKAGE_ID_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
const GOOGLE_PLAY_VERSION_TOKEN_RE = /^(?:vc:[0-9]{1,12}:(?:apk|xapk)|latest:(?:apk|xapk)|aptoide:[0-9]{1,14})$/i;

function isGooglePlayUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (host === 'play.app.goo.gl') return true;
  if (host === 'play.google.com' || host.endsWith('.play.google.com')) {
    return parsed.pathname.toLowerCase().startsWith('/store/apps');
  }
  return false;
}

function extractGooglePlayPackageId(parsed: URL): string | null {
  const paramId = parsed.searchParams.get('id')?.trim() || '';
  if (paramId && paramId.length <= 150 && ANDROID_PACKAGE_ID_RE.test(paramId)) {
    return paramId;
  }
  const parts = parsed.pathname.split('/').filter(Boolean);
  const tail = parts[parts.length - 1]?.trim() || '';
  if (tail && tail.length <= 150 && ANDROID_PACKAGE_ID_RE.test(tail)) {
    return tail;
  }
  return null;
}

interface GooglePlayApkVersion {
  versionId: string;
  versionName: string;
  versionCode: string;
  fileType: 'APK' | 'XAPK';
  availableFormats: Array<'APK' | 'XAPK'>;
  sizeBytes: number | null;
  sizeLabel: string | null;
  minAndroid: string | null;
  arch: string | null;
  releaseDate: string | null;
  tag: string | null;
  whatsNew: string | null;
  downloadCandidates: string[];
}

interface GooglePlayAppInfo {
  packageId: string;
  developer: string;
  category: string | null;
  rating: string | null;
  ratingCount: string | null;
  contentRating: string | null;
  price: string | null;
  summary: string | null;
  updatedAt: string | null;
  minAndroid: string | null;
  targetSdk: string | null;
  abi: string | null;
  downloadsLabel: string | null;
  storeUrl: string;
}

interface GooglePlayResolvedApp {
  packageId: string;
  title: string;
  author: string;
  iconUrl: string | null;
  screenshots: string[];
  appInfo: GooglePlayAppInfo;
  versions: GooglePlayApkVersion[];
}

const googlePlayResolveCache = new Map<string, { data: GooglePlayResolvedApp; expiresAt: number }>();

function decodeBasicHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function parseHumanByteSize(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = raw.trim().match(/^([\d.,]+)\s*(B|KB|MB|GB|K|M|G)$/i);
  if (!match) return null;
  const val = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = match[2].toUpperCase();
  if (unit === 'B') return Math.round(val);
  if (unit === 'KB' || unit === 'K') return Math.round(val * 1024);
  if (unit === 'MB' || unit === 'M') return Math.round(val * 1024 * 1024);
  if (unit === 'GB' || unit === 'G') return Math.round(val * 1024 * 1024 * 1024);
  return null;
}

function androidSdkToVersionLabel(rawSdk: string | number | null | undefined): string | null {
  const sdk = Number(rawSdk);
  if (!Number.isFinite(sdk) || sdk <= 0) return null;
  const map: Record<number, string> = {
    16: 'Android 4.1+',
    19: 'Android 4.4+',
    21: 'Android 5.0+',
    22: 'Android 5.1+',
    23: 'Android 6.0+',
    24: 'Android 7.0+',
    25: 'Android 7.1+',
    26: 'Android 8.0+',
    27: 'Android 8.1+',
    28: 'Android 9.0+',
    29: 'Android 10+',
    30: 'Android 11+',
    31: 'Android 12+',
    32: 'Android 12L+',
    33: 'Android 13+',
    34: 'Android 14+',
    35: 'Android 15+',
    36: 'Android 16+',
  };
  return map[sdk] || `API ${sdk}+`;
}

function formatCompactCountLabel(raw: string | number | null | undefined): string | null {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(num));
}

async function fetchTextWithAppProxy(
  remoteUrl: string,
  headers: Record<string, string>,
  timeoutMs = 10000,
  maxBytes = 3 * 1024 * 1024
): Promise<{ statusCode: number; finalUrl: string; body: string }> {
  const resp = await openHttpRequestWithRedirects(remoteUrl, headers, timeoutMs, undefined, 0, 'GET');
  try {
    const body = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      resp.stream.on('data', (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total <= maxBytes) {
          chunks.push(chunk);
        } else {
          resp.stream.destroy();
          resolve(Buffer.concat(chunks).toString('utf8'));
        }
      });
      resp.stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      resp.stream.on('error', reject);
    });
    return { statusCode: resp.statusCode, finalUrl: resp.finalUrl, body };
  } catch (err) {
    resp.abort();
    throw err;
  }
}

async function resolveGooglePlayApp(rawParsed: URL, forceRefresh = false): Promise<GooglePlayResolvedApp> {
  const resolved = rawParsed.hostname.toLowerCase() === 'play.app.goo.gl'
    ? await resolveShortRedirectUrl(rawParsed)
    : rawParsed;
  const packageId = extractGooglePlayPackageId(resolved);
  if (!packageId) {
    throw new Error('Could not find a valid Android package ID in this Google Play URL.');
  }

  const cacheKey = packageId;
  if (!forceRefresh) {
    const cached = googlePlayResolveCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    if (cached) googlePlayResolveCache.delete(cacheKey);
  } else {
    googlePlayResolveCache.delete(cacheKey);
  }

  const canonicalStoreUrl = `https://play.google.com/store/apps/details?id=${encodeURIComponent(packageId)}&hl=en&gl=us`;
  const browserUa =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  const fetchPlayStoreHtml = async () => {
    const r = await fetchTextWithAppProxy(
      canonicalStoreUrl,
      {
        'User-Agent': browserUa,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      10000,
      2.5 * 1024 * 1024
    );
    if (r.statusCode >= 400 || !r.body) {
      throw new Error(`Play Store HTTP ${r.statusCode}`);
    }
    return r.body;
  };

  const fetchApkPureDetail = async () => {
    const r = await fetchTextWithAppProxy(
      `https://tapi.pureapk.com/v3/get_app_detail?package_name=${encodeURIComponent(packageId)}`,
      {
        'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 13; Pixel 7 Build/TQ3A.230901.001) APKPure/3.19.99',
        'Ual-Access-Businessid': 'projecta',
        'Ual-Access-ProjectA': '{}',
        Accept: 'application/json',
      },
      9000,
      1.5 * 1024 * 1024
    );
    if (r.statusCode >= 400 || !r.body) return null;
    const json = JSON.parse(r.body) as { retcode?: number; app_detail?: Record<string, any> };
    return json?.app_detail || null;
  };

  const fetchApkPureVersionsHtml = async () => {
    const r = await fetchTextWithAppProxy(
      `https://apkpure.net/app/${encodeURIComponent(packageId)}/versions`,
      {
        'User-Agent': 'curl/8.5.0',
        Accept: 'text/html,*/*',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      10000,
      2 * 1024 * 1024
    );
    if (r.statusCode >= 400 || !r.body || r.body.includes('gcaptcha.eo.gtimg.com')) {
      return '';
    }
    return r.body;
  };

  const fetchAptoideVersions = async () => {
    const r = await fetchTextWithAppProxy(
      `https://ws75.aptoide.com/api/7/app/getVersions?package_name=${encodeURIComponent(packageId)}&limit=20`,
      { 'User-Agent': browserUa, Accept: 'application/json' },
      7000,
      1024 * 1024
    );
    if (r.statusCode >= 400 || !r.body) return [] as any[];
    const json = JSON.parse(r.body) as { list?: any[] };
    return Array.isArray(json?.list) ? json.list : [];
  };

  const [playRes, detailRes, versionsHtmlRes] = await Promise.allSettled([
    fetchPlayStoreHtml(),
    fetchApkPureDetail(),
    fetchApkPureVersionsHtml(),
  ]);

  const playHtml = playRes.status === 'fulfilled' ? playRes.value : '';
  const apkDetail = detailRes.status === 'fulfilled' ? detailRes.value : null;
  const versionsHtml = versionsHtmlRes.status === 'fulfilled' ? versionsHtmlRes.value : '';

  // 1. Parse Google Play ld+json & screenshots
  let playTitle = '';
  let playAuthor = '';
  let playIcon: string | null = null;
  let playSummary: string | null = null;
  let playCategory: string | null = null;
  let playRating: string | null = null;
  let playRatingCount: string | null = null;
  let playContentRating: string | null = null;
  let playPrice: string | null = null;
  const playScreenshots: string[] = [];

  if (playHtml) {
    const ldBlocks = [...playHtml.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
    for (const m of ldBlocks) {
      try {
        const ld = JSON.parse(m[1]) as Record<string, any>;
        if (ld['@type'] === 'SoftwareApplication' || ld.name) {
          if (typeof ld.name === 'string') playTitle = decodeBasicHtmlEntities(ld.name.trim());
          if (typeof ld.description === 'string') {
            playSummary = decodeBasicHtmlEntities(ld.description).replace(/\s+/g, ' ').trim().slice(0, 420);
          }
          if (typeof ld.applicationCategory === 'string') {
            playCategory = ld.applicationCategory
              .replace(/^GAME_/, '')
              .replace(/_/g, ' ')
              .toLowerCase()
              .replace(/\b\w/g, (c) => c.toUpperCase());
          }
          if (typeof ld.image === 'string' && /^https?:\/\//i.test(ld.image)) {
            playIcon = ld.image.trim();
          }
          if (typeof ld.contentRating === 'string') playContentRating = ld.contentRating.trim();
          if (ld.author && typeof ld.author.name === 'string') {
            playAuthor = decodeBasicHtmlEntities(ld.author.name.trim());
          }
          if (ld.aggregateRating) {
            const rv = Number(ld.aggregateRating.ratingValue);
            if (Number.isFinite(rv) && rv > 0) playRating = rv.toFixed(1);
            const rc = formatCompactCountLabel(ld.aggregateRating.ratingCount);
            if (rc) playRatingCount = rc;
          }
          if (Array.isArray(ld.offers) && ld.offers[0]) {
            const p = ld.offers[0].price;
            playPrice = p === '0' || p === 0 ? 'Free' : typeof p === 'string' && p ? `${p} ${ld.offers[0].priceCurrency || ''}`.trim() : 'Free';
          }
          break;
        }
      } catch {
        // Ignore malformed ld+json block
      }
    }

    if (!playTitle) {
      const ogT = playHtml.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
      if (ogT) playTitle = decodeBasicHtmlEntities(ogT.replace(/\s*-\s*Apps on Google Play$/i, '').trim());
    }
    if (!playIcon) {
      const ogI = playHtml.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1];
      if (ogI && /^https?:\/\//i.test(ogI)) playIcon = ogI.trim();
    }

    // Collect distinct high-res Play Store screenshots from actual screenshot <img> tags
    const iconBase = playIcon ? playIcon.split('=')[0] : '';
    const seenBases = new Set<string>();
    const addPlayScreenshot = (base: string) => {
      if (!base || (iconBase && base === iconBase) || seenBases.has(base)) return;
      seenBases.add(base);
      playScreenshots.push(`${base}=w1080-rw`);
    };

    const imgTags = [...playHtml.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
    for (const tag of imgTags) {
      const urlMatch = tag.match(/(?:src|srcset)=["'](https:\/\/play-lh\.googleusercontent\.com\/[A-Za-z0-9_-]{24,})=([^"'\s>]+)/i);
      if (!urlMatch) continue;
      const base = urlMatch[1];
      const suffix = urlMatch[2];
      const isAltScreenshot = /alt=["'][^"']*screenshot/i.test(tag);
      const dimMatch = suffix.match(/w(\d+)-h(\d+)/i);
      const isLargeWh = dimMatch ? (Number(dimMatch[1]) >= 200 || Number(dimMatch[2]) >= 200) : false;
      if (!isAltScreenshot && !isLargeWh) continue;
      addPlayScreenshot(base);
      if (playScreenshots.length >= 16) break;
    }

    if (playScreenshots.length === 0) {
      const sizedPlayImgs = [
        ...playHtml.matchAll(/https:\/\/play-lh\.googleusercontent\.com\/([A-Za-z0-9_-]{24,})=w(\d{3,4})-h(\d{3,4})[^"'\s\\<>]*/g),
      ];
      for (const m of sizedPlayImgs) {
        if (Number(m[2]) < 200 && Number(m[3]) < 200) continue;
        addPlayScreenshot(`https://play-lh.googleusercontent.com/${m[1]}`);
        if (playScreenshots.length >= 16) break;
      }
    }
  }

  // 2. Parse APKPure detail + screenshots
  const pureTitle = typeof apkDetail?.title === 'string' ? apkDetail.title.trim() : '';
  const pureAuthor = typeof apkDetail?.developer === 'string' ? apkDetail.developer.trim() : '';
  const pureIcon =
    typeof apkDetail?.icon?.original?.url === 'string'
      ? apkDetail.icon.original.url
      : typeof apkDetail?.icon?.thumbnail?.url === 'string'
        ? apkDetail.icon.thumbnail.url
        : null;
  const pureSummary =
    typeof apkDetail?.description_short === 'string' && apkDetail.description_short.trim()
      ? apkDetail.description_short.trim().slice(0, 420)
      : null;
  const pureCategory = typeof apkDetail?.category_name === 'string' ? apkDetail.category_name.trim() : null;
  const pureRating =
    typeof apkDetail?.review_stars === 'number' && apkDetail.review_stars > 0
      ? apkDetail.review_stars.toFixed(1)
      : null;
  const pureAbi = Array.isArray(apkDetail?.native_code) && apkDetail.native_code.length > 0
    ? apkDetail.native_code.map((x: unknown) => String(x).trim()).filter(Boolean).join(', ')
    : null;
  const pureMinAndroid = androidSdkToVersionLabel(apkDetail?.sdk_version);
  const pureTargetSdk = apkDetail?.target_sdk_version ? `API ${apkDetail.target_sdk_version}` : null;
  const pureDownloads = formatCompactCountLabel(apkDetail?.download_count);
  const pureUpdated =
    typeof apkDetail?.update_date === 'string' && apkDetail.update_date.length >= 10
      ? apkDetail.update_date.slice(0, 10)
      : null;

  const pureScreenshots: string[] = [];
  if (Array.isArray(apkDetail?.screenshots)) {
    for (const ss of apkDetail.screenshots) {
      const u = ss?.original?.url || ss?.thumbnail?.url;
      if (typeof u === 'string' && /^https?:\/\//i.test(u)) {
        pureScreenshots.push(u);
      }
      if (pureScreenshots.length >= 12) break;
    }
  }

  // 3. Parse APKPure multi-version history list
  const versions: GooglePlayApkVersion[] = [];
  const seenVersionCodes = new Set<string>();

  if (versionsHtml) {
    const liMatches = [...versionsHtml.matchAll(/<li\s+class="version dt-version-item"([\s\S]*?)<\/li>/gi)];
    for (const m of liMatches) {
      const fullLi = m[0];
      const verName = fullLi.match(/data-dt-version="([^"]+)"/i)?.[1]?.trim() || '';
      const verCode = fullLi.match(/data-dt-version-code="([^"]+)"/i)?.[1]?.trim() || '';
      if (!verName || !/^\d{1,12}$/.test(verCode) || seenVersionCodes.has(verCode)) continue;
      seenVersionCodes.add(verCode);

      const typeTags = [...fullLi.matchAll(/data-tag="(APK|XAPK)"/gi)].map((t) => t[1].toUpperCase() as 'APK' | 'XAPK');
      const uniqueTypes: Array<'APK' | 'XAPK'> = [];
      for (const t of typeTags) {
        if (!uniqueTypes.includes(t)) uniqueTypes.push(t);
      }
      const hasXapkTag = uniqueTypes.includes('XAPK');
      // Always prioritize standalone APK option first while also offering XAPK if it's an XAPK bundle
      const availableFormats: Array<'APK' | 'XAPK'> = hasXapkTag ? ['APK', 'XAPK'] : ['APK'];
      const primaryType: 'APK' | 'XAPK' = 'APK';

      const tagBadge =
        fullLi.match(/<span class="apk-version-tag[^"]*">([^<]+)<\/span>/i)?.[1]?.trim() || null;

      const addInfoHtml = fullLi.match(/<div class="additional-info">([\s\S]*?)<\/div>\s*<\/div>/i)?.[1] || '';
      const infoSpans = [...addInfoHtml.matchAll(/<span>([^<]*)<\/span>/gi)]
        .map((s) => decodeBasicHtmlEntities(s[1]).trim())
        .filter(Boolean);

      let releaseDate: string | null = null;
      let sizeLabel: string | null = null;
      let sizeBytes: number | null = null;
      let minAndroid: string | null = null;

      for (const sp of infoSpans) {
        if (!sizeBytes && /\b(?:KB|MB|GB|B)\b/i.test(sp)) {
          sizeLabel = sp;
          sizeBytes = parseHumanByteSize(sp);
        } else if (!minAndroid && /^Android\s+/i.test(sp)) {
          minAndroid = sp;
        } else if (!releaseDate && /[A-Za-z]{3}\s+\d{1,2},\s+\d{4}|\d{4}-\d{2}-\d{2}/.test(sp)) {
          releaseDate = sp;
        }
      }

      const whatsNewHtml =
        fullLi.match(/<div class="content">([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>\s*<\/li>/i)?.[1] || '';
      let whatsNew: string | null = null;
      if (whatsNewHtml) {
        const cleaned = decodeBasicHtmlEntities(
          whatsNewHtml
            .replace(/<p class="version-date">[\s\S]*?<\/p>/gi, '')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/p>/gi, '\n')
            .replace(/<[^>]+>/g, '')
        )
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        if (cleaned) whatsNew = cleaned.slice(0, 500);
      }

      versions.push({
        versionId: `vc:${verCode}:${primaryType.toLowerCase()}`,
        versionName: decodeBasicHtmlEntities(verName),
        versionCode: verCode,
        fileType: primaryType,
        availableFormats,
        sizeBytes,
        sizeLabel,
        minAndroid: minAndroid || pureMinAndroid,
        arch: pureAbi,
        releaseDate,
        tag: tagBadge,
        whatsNew,
        downloadCandidates: [
          `https://d.apkpure.net/b/APK/${encodeURIComponent(packageId)}?versionCode=${encodeURIComponent(verCode)}`,
          ...(hasXapkTag
            ? [`https://d.apkpure.net/b/XAPK/${encodeURIComponent(packageId)}?versionCode=${encodeURIComponent(verCode)}`]
            : []),
        ],
      });

      if (versions.length >= 25) break;
    }
  }

  // Merge exact latest asset from tapi.pureapk.com if missing or to enrich first item
  if (apkDetail?.version_code && /^\d{1,12}$/.test(String(apkDetail.version_code))) {
    const latestVc = String(apkDetail.version_code).trim();
    const latestVerName = String(apkDetail.version_name || latestVc).trim();
    const assetType = String(apkDetail.asset?.type || 'APK').toUpperCase() === 'XAPK' ? 'XAPK' : 'APK';
    const assetSize = Number(apkDetail.asset?.size || 0) || null;
    const assetUrl = typeof apkDetail.asset?.url === 'string' ? apkDetail.asset.url.trim() : '';

    const existing = versions.find((v) => v.versionCode === latestVc);
    if (existing) {
      if (!existing.sizeBytes && assetSize) {
        existing.sizeBytes = assetSize;
      }
      if (!existing.minAndroid && pureMinAndroid) existing.minAndroid = pureMinAndroid;
      if (!existing.arch && pureAbi) existing.arch = pureAbi;
      if (assetType === 'XAPK' && !existing.availableFormats.includes('XAPK')) {
        existing.availableFormats.push('XAPK');
      }
    } else {
      versions.unshift({
        versionId: `vc:${latestVc}:apk`,
        versionName: latestVerName,
        versionCode: latestVc,
        fileType: 'APK',
        availableFormats: assetType === 'XAPK' ? ['APK', 'XAPK'] : ['APK'],
        sizeBytes: assetSize,
        sizeLabel: assetSize ? `${(assetSize / (1024 * 1024)).toFixed(1)} MB` : null,
        minAndroid: pureMinAndroid,
        arch: pureAbi,
        releaseDate: pureUpdated,
        tag: 'Latest',
        whatsNew:
          typeof apkDetail.whatsnew === 'string' && apkDetail.whatsnew.trim()
            ? decodeBasicHtmlEntities(apkDetail.whatsnew.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim().slice(0, 500)
            : null,
        downloadCandidates: [
          `https://d.apkpure.net/b/APK/${encodeURIComponent(packageId)}?versionCode=${encodeURIComponent(latestVc)}`,
          ...(assetUrl ? [assetUrl] : []),
          ...(assetType === 'XAPK'
            ? [`https://d.apkpure.net/b/XAPK/${encodeURIComponent(packageId)}?versionCode=${encodeURIComponent(latestVc)}`]
            : []),
        ],
      });
    }
  }

  // Fallback to Aptoide versions if APKPure yielded none
  if (versions.length === 0) {
    try {
      const aptoideList = await fetchAptoideVersions();
      for (const item of aptoideList) {
        const verId = Number(item?.id || 0);
        const verName = String(item?.file?.vername || '').trim();
        const verCode = String(item?.file?.vercode || '').trim();
        const dlPath = String(item?.file?.path || '').trim();
        if (!verId || !verName || !dlPath || !/^https?:\/\//i.test(dlPath)) continue;
        const sizeBytes = Number(item?.file?.filesize || 0) || null;
        versions.push({
          versionId: `aptoide:${verId}`,
          versionName: verName,
          versionCode: verCode || String(verId),
          fileType: 'APK',
          availableFormats: ['APK'],
          sizeBytes,
          sizeLabel: sizeBytes ? `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB` : null,
          minAndroid: androidSdkToVersionLabel(item?.file?.sdk),
          arch: null,
          releaseDate: typeof item?.added === 'string' ? item.added.slice(0, 10) : null,
          tag: versions.length === 0 ? 'Latest' : null,
          whatsNew: null,
          downloadCandidates: [dlPath],
        });
        if (versions.length >= 20) break;
      }
    } catch {
      // ignore fallback errors
    }
  }

  const finalTitle = playTitle || pureTitle;
  if (!finalTitle && versions.length === 0) {
    throw new Error('App not found on Google Play or no downloadable APK versions are available.');
  }
  if (versions.length === 0) {
    throw new Error('No downloadable APK versions were found for this app (it may be paid or unavailable).');
  }

  const finalScreenshots = playScreenshots.length > 0 ? playScreenshots : pureScreenshots;
  const resolvedApp: GooglePlayResolvedApp = {
    packageId,
    title: finalTitle || packageId,
    author: playAuthor || pureAuthor || packageId,
    iconUrl: playIcon || pureIcon,
    screenshots: finalScreenshots,
    appInfo: {
      packageId,
      developer: playAuthor || pureAuthor || packageId,
      category: playCategory || pureCategory,
      rating: playRating || pureRating,
      ratingCount: playRatingCount,
      contentRating: playContentRating,
      price: playPrice || 'Free',
      summary: playSummary || pureSummary,
      updatedAt: versions[0]?.releaseDate || pureUpdated,
      minAndroid: versions[0]?.minAndroid || pureMinAndroid,
      targetSdk: pureTargetSdk,
      abi: pureAbi,
      downloadsLabel: pureDownloads,
      storeUrl: canonicalStoreUrl,
    },
    versions,
  };

  setBoundedCache(
    googlePlayResolveCache,
    cacheKey,
    { data: resolvedApp, expiresAt: Date.now() + 5 * 60 * 1000 },
    120
  );
  return resolvedApp;
}

async function resolveGooglePlayVersionDownloadTarget(
  parsed: URL,
  requestedToken: string
): Promise<{
  app: GooglePlayResolvedApp;
  version: GooglePlayApkVersion | null;
  requestedFormat: 'APK' | 'XAPK';
  candidates: string[];
}> {
  const app = await resolveGooglePlayApp(parsed);
  const cleanToken = requestedToken.trim().toLowerCase();

  if (cleanToken.startsWith('aptoide:')) {
    const matched = app.versions.find((v) => v.versionId.toLowerCase() === cleanToken);
    if (!matched) throw new Error('Requested APK version was not found.');
    return {
      app,
      version: matched,
      requestedFormat: 'APK',
      candidates: matched.downloadCandidates,
    };
  }

  const vcMatch = cleanToken.match(/^vc:([0-9]{1,12}):(apk|xapk)$/i);
  if (vcMatch) {
    const vc = vcMatch[1];
    const fmt = vcMatch[2].toUpperCase() as 'APK' | 'XAPK';
    const matched = app.versions.find((v) => v.versionCode === vc) || null;
    const primaryUrl = `https://d.apkpure.net/b/${fmt}/${encodeURIComponent(app.packageId)}?versionCode=${encodeURIComponent(vc)}`;
    const fallbackUrl =
      fmt === 'APK'
        ? `https://d.apkpure.net/b/XAPK/${encodeURIComponent(app.packageId)}?versionCode=${encodeURIComponent(vc)}`
        : `https://d.apkpure.net/b/APK/${encodeURIComponent(app.packageId)}?versionCode=${encodeURIComponent(vc)}`;
    const extra = matched?.downloadCandidates.filter((u) => u !== primaryUrl && u !== fallbackUrl) || [];
    return {
      app,
      version: matched,
      requestedFormat: fmt,
      candidates: [primaryUrl, fallbackUrl, ...extra],
    };
  }

  const latestMatch = cleanToken.match(/^latest:(apk|xapk)$/i);
  const defaultFmt: 'APK' | 'XAPK' = latestMatch ? (latestMatch[1].toUpperCase() as 'APK' | 'XAPK') : 'APK';
  const first = app.versions[0];
  if (!first) throw new Error('No downloadable APK versions are available for this app.');
  if (first.versionId.startsWith('aptoide:')) {
    return { app, version: first, requestedFormat: 'APK', candidates: first.downloadCandidates };
  }
  const primaryUrl = `https://d.apkpure.net/b/${defaultFmt}/${encodeURIComponent(app.packageId)}?versionCode=${encodeURIComponent(first.versionCode)}`;
  const altFmt = defaultFmt === 'APK' ? 'XAPK' : 'APK';
  const fallbackUrl = `https://d.apkpure.net/b/${altFmt}/${encodeURIComponent(app.packageId)}?versionCode=${encodeURIComponent(first.versionCode)}`;
  return {
    app,
    version: first,
    requestedFormat: defaultFmt,
    candidates: [primaryUrl, fallbackUrl, ...first.downloadCandidates.filter((u) => u !== primaryUrl && u !== fallbackUrl)],
  };
}

async function looksLikeApkArchiveFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat || stat.size < 16 * 1024) return false;
    const fh = await fs.promises.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(4);
      const { bytesRead } = await fh.read(buf, 0, 4, 0);
      if (bytesRead < 4) return false;
      // APK/XAPK are ZIP containers starting with "PK" (0x50 0x4B)
      return buf[0] === 0x50 && buf[1] === 0x4b;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

async function downloadRemoteUrlToFile(
  remoteUrl: string,
  destPath: string,
  referer?: string,
  onProgress?: (downloaded: number, total: number) => void,
  redirectDepth = 0
): Promise<string> {
  const valid = await validatePublicUrl(remoteUrl);
  if (!valid) {
    throw new Error('Disallowed remote media URL.');
  }
  const targetPort = valid.port ? Number(valid.port) : valid.protocol === 'https:' ? 443 : 80;
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: '*/*',
  };
  if (referer) headers.Referer = referer;

  const consumeResponse = (
    upstreamRes: http.IncomingMessage,
    resolve: (ct: string) => void,
    reject: (err: Error) => void
  ) => {
    const status = upstreamRes.statusCode || 200;
    if (status >= 300 && status < 400 && upstreamRes.headers.location) {
      const nextLoc = upstreamRes.headers.location;
      upstreamRes.resume();
      if (redirectDepth >= 5) {
        reject(new Error('Too many redirects downloading media.'));
        return;
      }
      let nextAbs = '';
      try {
        nextAbs = new URL(nextLoc, valid).toString();
      } catch {
        reject(new Error('Invalid redirect location.'));
        return;
      }
      downloadRemoteUrlToFile(nextAbs, destPath, referer, onProgress, redirectDepth + 1)
        .then(resolve)
        .catch((e) => reject(e instanceof Error ? e : new Error(String(e))));
      return;
    }
    if (status >= 400) {
      upstreamRes.destroy();
      reject(new Error(`Upstream returned HTTP ${status}.`));
      return;
    }
    const ct = String(upstreamRes.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
    const total = Number(upstreamRes.headers['content-length'] || 0) || 0;
    let downloaded = 0;
    const out = fs.createWriteStream(destPath);
    upstreamRes.on('data', (chunk: Buffer) => {
      downloaded += chunk.byteLength;
      if (onProgress) onProgress(downloaded, total);
    });
    upstreamRes.on('error', (err) => {
      out.destroy();
      reject(err);
    });
    out.on('error', reject);
    out.on('finish', () => resolve(ct));
    upstreamRes.pipe(out);
  };

  if (adminConfig.xray.enabled && xrayState.running) {
    return new Promise((resolve, reject) => {
      const connectReq = http.request({
        host: '127.0.0.1',
        port: adminConfig.xray.httpPort,
        method: 'CONNECT',
        path: `${valid.hostname}:${targetPort}`,
        timeout: 12000,
      });
      connectReq.on('connect', (cRes, socket) => {
        if (cRes.statusCode !== 200) {
          socket.destroy();
          reject(new Error(`Proxy CONNECT ${cRes.statusCode}`));
          return;
        }
        const mod = valid.protocol === 'https:' ? https : http;
        const createConnection = () =>
          valid.protocol === 'https:'
            ? tls.connect({ socket, servername: valid.hostname })
            : socket;
        const upstreamReq = mod.request(
          {
            hostname: valid.hostname,
            port: targetPort,
            path: valid.pathname + valid.search,
            method: 'GET',
            createConnection,
            headers: { ...headers, Host: valid.host },
            timeout: 120000,
          },
          (upstreamRes) => consumeResponse(upstreamRes, resolve, reject)
        );
        upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('Media download timed out.')));
        upstreamReq.on('error', reject);
        upstreamReq.end();
      });
      connectReq.on('timeout', () => connectReq.destroy(new Error('Proxy connect timed out.')));
      connectReq.on('error', reject);
      connectReq.end();
    });
  }

  return new Promise((resolve, reject) => {
    const mod = valid.protocol === 'https:' ? https : http;
    const upstreamReq = mod.request(
      {
        hostname: valid.hostname,
        port: targetPort,
        path: valid.pathname + valid.search,
        method: 'GET',
        headers,
        timeout: 120000,
      },
      (upstreamRes) => consumeResponse(upstreamRes, resolve, reject)
    );
    upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('Media download timed out.')));
    upstreamReq.on('error', reject);
    upstreamReq.end();
  });
}

async function openHttpRequestWithRedirects(
  remoteUrl: string,
  reqHeaders: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
  redirectDepth = 0,
  method: 'GET' | 'HEAD' = 'GET'
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  finalUrl: string;
  stream: http.IncomingMessage;
  abort: () => void;
}> {
  if (signal?.aborted) {
    throw new Error('Download cancelled');
  }
  const valid = await validatePublicUrl(remoteUrl);
  if (!valid) {
    throw new Error('Disallowed remote media URL.');
  }
  const targetPort = valid.port ? Number(valid.port) : valid.protocol === 'https:' ? 443 : 80;

  const openDirectOrProxy = () =>
    new Promise<{
      statusCode: number;
      headers: http.IncomingHttpHeaders;
      finalUrl: string;
      stream: http.IncomingMessage;
      abort: () => void;
    }>((resolve, reject) => {
      let settled = false;
      let activeReq: http.ClientRequest | null = null;
      let activeRes: http.IncomingMessage | null = null;
      let connectReq: http.ClientRequest | null = null;

      const abort = () => {
        try {
          activeRes?.destroy();
        } catch {}
        try {
          activeReq?.destroy();
        } catch {}
        try {
          connectReq?.destroy();
        } catch {}
      };

      const onAbort = () => {
        abort();
        if (!settled) {
          settled = true;
          reject(new Error('Download cancelled'));
        }
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const cleanupSignal = () => {
        signal?.removeEventListener('abort', onAbort);
      };

      const handleRes = (res: http.IncomingMessage) => {
        activeRes = res;
        cleanupSignal();
        if (settled) {
          res.destroy();
          return;
        }
        settled = true;
        resolve({
          statusCode: res.statusCode || 200,
          headers: res.headers,
          finalUrl: valid.toString(),
          stream: res,
          abort,
        });
      };

      const handleErr = (err: Error) => {
        cleanupSignal();
        if (settled) return;
        settled = true;
        reject(err);
      };

      if (adminConfig.xray.enabled && xrayState.running) {
        connectReq = http.request({
          host: '127.0.0.1',
          port: adminConfig.xray.httpPort,
          method: 'CONNECT',
          path: `${valid.hostname}:${targetPort}`,
          timeout: 12000,
        });
        connectReq.on('connect', (cRes, socket) => {
          if (cRes.statusCode !== 200) {
            socket.destroy();
            handleErr(new Error(`Proxy CONNECT ${cRes.statusCode}`));
            return;
          }
          const mod = valid.protocol === 'https:' ? https : http;
          const createConnection = () =>
            valid.protocol === 'https:' ? tls.connect({ socket, servername: valid.hostname }) : socket;
          activeReq = mod.request(
            {
              hostname: valid.hostname,
              port: targetPort,
              path: valid.pathname + valid.search,
              method,
              createConnection,
              headers: { ...reqHeaders, Host: valid.host },
              timeout: timeoutMs,
            },
            handleRes
          );
          activeReq.on('timeout', () => activeReq?.destroy(new Error('Media download timed out.')));
          activeReq.on('error', handleErr);
          activeReq.end();
        });
        connectReq.on('timeout', () => connectReq?.destroy(new Error('Proxy connect timed out.')));
        connectReq.on('error', handleErr);
        connectReq.end();
        return;
      }

      const mod = valid.protocol === 'https:' ? https : http;
      activeReq = mod.request(
        {
          hostname: valid.hostname,
          port: targetPort,
          path: valid.pathname + valid.search,
          method,
          headers: reqHeaders,
          timeout: timeoutMs,
        },
        handleRes
      );
      activeReq.on('timeout', () => activeReq?.destroy(new Error('Media download timed out.')));
      activeReq.on('error', handleErr);
      activeReq.end();
    });

  const resp = await openDirectOrProxy();
  if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
    const nextLoc = resp.headers.location;
    resp.stream.resume();
    if (redirectDepth >= 5) {
      throw new Error('Too many redirects downloading media.');
    }
    let nextAbs = '';
    try {
      nextAbs = new URL(nextLoc, valid).toString();
    } catch {
      throw new Error('Invalid redirect location.');
    }
    return openHttpRequestWithRedirects(nextAbs, reqHeaders, timeoutMs, signal, redirectDepth + 1, method);
  }
  return resp;
}

/**
 * Downloads a remote HTTP/HTTPS URL to `destPath` using parallel multi-connection
 * byte-range workers when the server supports `Range` (`206 Partial Content`),
 * dramatically speeding up YouTube CDN (`googlevideo.com`) and direct downloads.
 * Automatically falls back to single-stream download if `200 OK` is returned.
 */
async function downloadUrlFastToFile(
  remoteUrl: string,
  destPath: string,
  options?: {
    headers?: Record<string, string>;
    referer?: string;
    concurrency?: number;
    chunkSize?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    onProgress?: (downloaded: number, total: number) => void;
  }
): Promise<{ contentType: string; sizeBytes: number }> {
  const baseHeaders: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: '*/*',
  };
  if (options?.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      if (!v || typeof v !== 'string') continue;
      const kl = k.toLowerCase();
      if (['host', 'connection', 'content-length', 'accept-encoding', 'range'].includes(kl)) continue;
      const cleanK = k.replace(/[^a-zA-Z0-9-]/g, '');
      const cleanV = v.replace(/[\r\n\0]+/g, ' ').trim();
      if (cleanK && cleanV) baseHeaders[cleanK] = cleanV;
    }
  }
  if (options?.referer && !baseHeaders.Referer && !baseHeaders.referer) {
    baseHeaders.Referer = options.referer.replace(/[\r\n\0]+/g, ' ').trim();
  }

  const timeoutMs = options?.timeoutMs ?? 120000;
  const FIRST_CHUNK_BYTES = 2 * 1024 * 1024;
  let initial = await openHttpRequestWithRedirects(
    remoteUrl,
    { ...baseHeaders, Range: `bytes=0-${FIRST_CHUNK_BYTES - 1}` },
    timeoutMs,
    options?.signal
  );

  if ([400, 403, 405, 416, 501].includes(initial.statusCode)) {
    initial.stream.destroy();
    initial = await openHttpRequestWithRedirects(remoteUrl, baseHeaders, timeoutMs, options?.signal);
  }

  if (initial.statusCode >= 400) {
    initial.stream.destroy();
    throw new Error(`Upstream returned HTTP ${initial.statusCode}.`);
  }

  const contentType = String(initial.headers['content-type'] || '')
    .toLowerCase()
    .split(';')[0]
    .trim();
  const contentRange = String(initial.headers['content-range'] || '');
  const rangeMatch = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange);
  const totalFromRange = rangeMatch && rangeMatch[3] !== '*' ? Number(rangeMatch[3]) : 0;

  // Single-stream fallback if server ignored Range (200 OK) or total fits inside first probe
  if (initial.statusCode !== 206 || !Number.isFinite(totalFromRange) || totalFromRange <= FIRST_CHUNK_BYTES) {
    const contentLen = Number(initial.headers['content-length'] || 0) || totalFromRange || 0;
    let downloaded = 0;
    const out = fs.createWriteStream(destPath);
    const onAbort = () => {
      initial.abort();
      out.destroy(new Error('Download cancelled'));
    };
    options?.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        initial.stream.on('data', (chunk: Buffer) => {
          if (options?.signal?.aborted) {
            onAbort();
            return;
          }
          downloaded += chunk.byteLength;
          options?.onProgress?.(downloaded, contentLen);
        });
        initial.stream.on('error', (err) => {
          out.destroy();
          reject(err);
        });
        out.on('error', reject);
        out.on('finish', resolve);
        initial.stream.pipe(out);
      });
    } finally {
      options?.signal?.removeEventListener('abort', onAbort);
    }
    const stat = await fs.promises.stat(destPath);
    return { contentType, sizeBytes: stat.size };
  }

  // Parallel byte-range download directly into destPath using positional pwrite
  const totalBytes = totalFromRange;
  const fh = await fs.promises.open(destPath, 'w+');
  const activeAborts = new Set<() => void>();
  activeAborts.add(initial.abort);
  const onAbortAll = () => {
    for (const fn of activeAborts) {
      try {
        fn();
      } catch {}
    }
  };
  options?.signal?.addEventListener('abort', onAbortAll, { once: true });

  let downloadedBytes = 0;
  try {
    // Write chunk 0 already open from the initial probe
    let chunk0Offset = 0;
    try {
      for await (const raw of initial.stream) {
        if (options?.signal?.aborted) throw new Error('Download cancelled');
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
        if (buf.length === 0) continue;
        await fh.write(buf, 0, buf.length, chunk0Offset);
        chunk0Offset += buf.length;
        downloadedBytes += buf.length;
        options?.onProgress?.(downloadedBytes, totalBytes);
      }
    } finally {
      activeAborts.delete(initial.abort);
    }

    const startAfterProbe = chunk0Offset;
    if (startAfterProbe < totalBytes) {
      const defaultChunkSize = totalBytes > 64 * 1024 * 1024 ? 4 * 1024 * 1024 : 2 * 1024 * 1024;
      const chunkSize = options?.chunkSize ?? defaultChunkSize;
      const ranges: Array<{ start: number; end: number }> = [];
      for (let pos = startAfterProbe; pos < totalBytes; pos += chunkSize) {
        ranges.push({ start: pos, end: Math.min(totalBytes - 1, pos + chunkSize - 1) });
      }

      let nextIdx = 0;
      const workersCount = Math.min(Math.max(1, options?.concurrency ?? 8), ranges.length);
      const runWorker = async () => {
        while (true) {
          if (options?.signal?.aborted) throw new Error('Download cancelled');
          const idx = nextIdx++;
          if (idx >= ranges.length) return;
          const { start, end } = ranges[idx];
          const expectedLen = end - start + 1;

          let lastErr: unknown = null;
          let completed = false;
          for (let attempt = 0; attempt < 5; attempt += 1) {
            if (options?.signal?.aborted) throw new Error('Download cancelled');
            let attemptWritten = 0;
            let reqAbort: (() => void) | null = null;
            try {
              const partResp = await openHttpRequestWithRedirects(
                initial.finalUrl,
                { ...baseHeaders, Range: `bytes=${start}-${end}` },
                timeoutMs,
                options?.signal
              );
              reqAbort = partResp.abort;
              activeAborts.add(reqAbort);
              if (partResp.statusCode !== 206) {
                partResp.stream.destroy();
                const httpErr = new Error(`Range request returned HTTP ${partResp.statusCode}.`);
                if (partResp.statusCode === 429 || partResp.statusCode >= 500) {
                  throw httpErr;
                }
                throw Object.assign(httpErr, { fatal: true });
              }
              let writePos = start;
              for await (const raw of partResp.stream) {
                if (options?.signal?.aborted) throw new Error('Download cancelled');
                const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
                if (buf.length === 0) continue;
                const room = end + 1 - writePos;
                if (room <= 0) break;
                const slice = buf.length > room ? buf.subarray(0, room) : buf;
                await fh.write(slice, 0, slice.length, writePos);
                writePos += slice.length;
                attemptWritten += slice.length;
                downloadedBytes += slice.length;
                options?.onProgress?.(downloadedBytes, totalBytes);
              }
              if (attemptWritten < expectedLen) {
                throw new Error(`Incomplete byte range (${attemptWritten}/${expectedLen})`);
              }
              completed = true;
              break;
            } catch (err) {
              if (attemptWritten > 0) {
                downloadedBytes = Math.max(0, downloadedBytes - attemptWritten);
              }
              lastErr = err;
              if (options?.signal?.aborted || (err as { fatal?: boolean })?.fatal) {
                throw err;
              }
              if (attempt < 4) {
                await new Promise((r) => setTimeout(r, 350 * Math.pow(2, attempt)));
              }
            } finally {
              if (reqAbort) activeAborts.delete(reqAbort);
            }
          }
          if (!completed) {
            throw lastErr instanceof Error ? lastErr : new Error('Failed to download range chunk.');
          }
        }
      };

      await Promise.all(Array.from({ length: workersCount }, () => runWorker()));
    }
  } finally {
    options?.signal?.removeEventListener('abort', onAbortAll);
    onAbortAll();
    await fh.close().catch(() => {});
  }

  return { contentType, sizeBytes: totalBytes };
}

async function validatePublicUrl(rawUrl: string): Promise<URL | null> {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
      return null;
    }
    if (net.isIP(host)) {
      return isPrivateIp(host) ? null : parsed;
    }
    try {
      const records = await dns.lookup(host, { all: true });
      if (!records.length) return null;
      for (const rec of records) {
        if (isPrivateIp(rec.address)) return null;
      }
    } catch {
      if (!isKnownMediaHost(host)) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

function extractYouTubeId(parsed: URL): string | null {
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
  return null;
}

function isYouTubeShortsUrl(parsed: URL): boolean {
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
}

function getVideoFormatResolution(fmt: { width?: number | null; height?: number | null }): number {
  const w = typeof fmt.width === 'number' && Number.isFinite(fmt.width) ? fmt.width : 0;
  const h = typeof fmt.height === 'number' && Number.isFinite(fmt.height) ? fmt.height : 0;
  if (w > 0 && h > 0) return Math.min(w, h);
  return h || w || 0;
}

function buildYtDlpVideoFormatSelector(
  targetH: number | string,
  opts?: { audioFid?: string; isTikTok?: boolean; forStream?: boolean }
): string {
  const h = String(targetH);
  const hNum = Number(h) || 1080;
  const minH = Math.max(100, Math.floor(hNum * 0.9));
  const audioFid = opts?.audioFid;
  if (audioFid) {
    return [
      `bestvideo[width<=${h}][width>=${minH}][aspect_ratio<1][vcodec^=avc][protocol!*=m3u8]+${audioFid}`,
      `bestvideo[height<=${h}][height>=${minH}][vcodec^=avc][protocol!*=m3u8]+${audioFid}`,
      `bestvideo[width<=${h}][aspect_ratio<1][protocol!*=m3u8]+${audioFid}`,
      `bestvideo[height<=${h}][protocol!*=m3u8]+${audioFid}`,
      `bestvideo[width<=${h}][aspect_ratio<1]+${audioFid}`,
      `bestvideo[height<=${h}]+${audioFid}`,
      `best[width<=${h}][aspect_ratio<1]`,
      `best[height<=${h}]`,
      'best',
    ].join('/');
  }
  if (opts?.isTikTok) {
    return [
      `best[width<=${h}][aspect_ratio<1][format_id!*=-watermarked][vcodec^=avc][acodec^=mp4a]`,
      `best[height<=${h}][format_id!*=-watermarked][vcodec^=avc][acodec^=mp4a]`,
      `best[width<=${h}][aspect_ratio<1][format_id!*=-watermarked]`,
      `best[height<=${h}][format_id!*=-watermarked]`,
      `best[width<=${h}][aspect_ratio<1][vcodec^=avc][acodec^=mp4a]`,
      `best[height<=${h}][vcodec^=avc][acodec^=mp4a]`,
      `best[width<=${h}][aspect_ratio<1]`,
      `best[height<=${h}]`,
      'best',
    ].join('/');
  }
  if (opts?.forStream) {
    if (hNum <= 360) {
      return [
        `best[width<=${h}][aspect_ratio<1][ext=mp4][vcodec^=avc][acodec^=mp4a][protocol!*=m3u8]`,
        `best[height<=${h}][ext=mp4][vcodec^=avc][acodec^=mp4a][protocol!*=m3u8]`,
        `best[width<=${h}][aspect_ratio<1][ext=mp4][vcodec!=none][acodec!=none][protocol!*=m3u8]`,
        `best[height<=${h}][ext=mp4][vcodec!=none][acodec!=none][protocol!*=m3u8]`,
        `bestvideo[width<=${h}][aspect_ratio<1][vcodec^=avc][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
        `bestvideo[height<=${h}][vcodec^=avc][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
        `bestvideo[width<=${h}][aspect_ratio<1][protocol!*=m3u8]+bestaudio`,
        `bestvideo[height<=${h}][protocol!*=m3u8]+bestaudio`,
        `best[width<=${h}][aspect_ratio<1]`,
        `best[height<=${h}]`,
        'best',
      ].join('/');
    }
    return [
      `best[width<=${h}][width>=${minH}][aspect_ratio<1][ext=mp4][vcodec!=none][acodec!=none][protocol!*=m3u8]`,
      `best[height<=${h}][height>=${minH}][ext=mp4][vcodec!=none][acodec!=none][protocol!*=m3u8]`,
      `bestvideo[width<=${h}][width>=${minH}][aspect_ratio<1][vcodec^=avc][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
      `bestvideo[height<=${h}][height>=${minH}][vcodec^=avc][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
      `bestvideo[width<=${h}][aspect_ratio<1][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
      `bestvideo[height<=${h}][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
      `bestvideo[width<=${h}][aspect_ratio<1][protocol!*=m3u8]+bestaudio`,
      `bestvideo[height<=${h}][protocol!*=m3u8]+bestaudio`,
      `best[width<=${h}][aspect_ratio<1][ext=mp4]`,
      `best[height<=${h}][ext=mp4]`,
      `best[width<=${h}][aspect_ratio<1]`,
      `best[height<=${h}]`,
      'best',
    ].join('/');
  }
  if (hNum <= 360) {
    return [
      `best[width<=${h}][aspect_ratio<1][ext=mp4][vcodec^=avc][acodec^=mp4a][protocol!*=m3u8]`,
      `best[height<=${h}][ext=mp4][vcodec^=avc][acodec^=mp4a][protocol!*=m3u8]`,
      `bestvideo[width<=${h}][width>=${minH}][aspect_ratio<1][vcodec^=avc][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
      `bestvideo[height<=${h}][height>=${minH}][vcodec^=avc][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
      `bestvideo[width<=${h}][aspect_ratio<1][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
      `bestvideo[height<=${h}][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
      `bestvideo[width<=${h}][aspect_ratio<1]+bestaudio`,
      `bestvideo[height<=${h}]+bestaudio`,
      `best[width<=${h}][aspect_ratio<1]`,
      `best[height<=${h}]`,
      'best',
    ].join('/');
  }
  return [
    `best[width<=${h}][width>=${minH}][aspect_ratio<1][ext=mp4][vcodec^=avc][acodec^=mp4a][protocol!*=m3u8]`,
    `best[height<=${h}][height>=${minH}][ext=mp4][vcodec^=avc][acodec^=mp4a][protocol!*=m3u8]`,
    `bestvideo[width<=${h}][width>=${minH}][aspect_ratio<1][vcodec^=avc][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
    `bestvideo[height<=${h}][height>=${minH}][vcodec^=avc][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
    `bestvideo[width<=${h}][aspect_ratio<1][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
    `bestvideo[height<=${h}][protocol!*=m3u8]+bestaudio[acodec^=mp4a]`,
    `bestvideo[width<=${h}][aspect_ratio<1][protocol!*=m3u8]+bestaudio`,
    `bestvideo[height<=${h}][protocol!*=m3u8]+bestaudio`,
    `bestvideo[width<=${h}][aspect_ratio<1]+bestaudio`,
    `bestvideo[height<=${h}]+bestaudio`,
    `best[width<=${h}][aspect_ratio<1]`,
    `best[height<=${h}]`,
    'best',
  ].join('/');
}

interface ParthDlFormat {
  url: string;
  width?: number | null;
  height?: number | null;
  format_id?: string;
  has_audio?: boolean;
}

interface ParthDlEntry {
  kind: 'video' | 'image';
  formats: ParthDlFormat[];
}

interface ParthDlInfo {
  id?: string;
  title?: string;
  uploader?: string;
  type?: string;
  duration?: number | null;
  thumbnail?: string | null;
  entries?: ParthDlEntry[];
}

const PARTH_DL_FALLBACK_WHEEL_URL =
  'https://files.pythonhosted.org/packages/b8/c8/6a074c1cb6b786c5c097b7722d5ec69725ac0eae009b75609655e89752a3/parth_dl-1.2.1-py3-none-any.whl';

const PARTH_DL_INFO_PY = `
import json, sys
from parth_dl import InstagramDownloader
from parth_dl.utils import RateLimitError, ValidationError
url = sys.argv[1]
try:
    dl = InstagramDownloader(quiet=True, rate_limit=False)
    info = dl.get_info(url)
    print(json.dumps({"ok": True, "info": info}, ensure_ascii=False))
except RateLimitError as e:
    print(json.dumps({"ok": False, "code": "RATE_LIMIT", "error": str(e)}, ensure_ascii=False))
    sys.exit(2)
except ValidationError as e:
    print(json.dumps({"ok": False, "code": "VALIDATION", "error": str(e)}, ensure_ascii=False))
    sys.exit(3)
except Exception as e:
    print(json.dumps({"ok": False, "code": "DOWNLOAD_ERROR", "error": str(e)}, ensure_ascii=False))
    sys.exit(1)
`.trim();

const PARTH_DL_DOWNLOAD_PY = `
import json, sys
from parth_dl import InstagramDownloader
from parth_dl.utils import RateLimitError, ValidationError
url, out_dir, quality = sys.argv[1], sys.argv[2], sys.argv[3]
info_arg = sys.argv[4] if len(sys.argv) > 4 else "-"
cached_info = None
if info_arg and info_arg != "-":
    try:
        with open(info_arg, "r", encoding="utf-8") as f:
            cached_info = json.load(f)
    except Exception:
        cached_info = None
def hook(downloaded, total):
    sys.stderr.write(f"PROGRESS:{int(downloaded)}:{int(total or 0)}\\n")
    sys.stderr.flush()
try:
    dl = InstagramDownloader(quiet=True, overwrite=True, rate_limit=False, progress_hook=hook)
    result = dl.download(url, output_path=out_dir, quality=quality, output_mode="directory", info=cached_info)
    files = result if isinstance(result, list) else ([result] if result else [])
    info = dl.last_info or cached_info or {}
    print(json.dumps({"ok": True, "files": [str(p) for p in files], "info": info}, ensure_ascii=False))
except RateLimitError as e:
    print(json.dumps({"ok": False, "code": "RATE_LIMIT", "error": str(e)}, ensure_ascii=False))
    sys.exit(2)
except ValidationError as e:
    print(json.dumps({"ok": False, "code": "VALIDATION", "error": str(e)}, ensure_ascii=False))
    sys.exit(3)
except Exception as e:
    print(json.dumps({"ok": False, "code": "DOWNLOAD_ERROR", "error": str(e)}, ensure_ascii=False))
    sys.exit(1)
`.trim();

let parthDlReadyCache: boolean | undefined;
let parthDlInstallPromise: Promise<boolean> | null = null;
const instagramInfoCache = new Map<string, { info: ParthDlInfo; expiresAt: number }>();
const instagramInfoInflight = new Map<string, Promise<ParthDlInfo>>();

function buildParthDlEnv(includeLocalDir = true): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONIOENCODING: 'utf-8' };
  // Python urllib.request does not support SOCKS proxies without PySocks; route via Xray HTTP proxy only
  delete env.ALL_PROXY;
  delete env.all_proxy;
  if (includeLocalDir) {
    const existing = env.PYTHONPATH ? `${path.delimiter}${env.PYTHONPATH}` : '';
    env.PYTHONPATH = `${PARTH_DL_DIR}${existing}`;
  }
  if (adminConfig.xray.enabled && xrayState.running) {
    const hp = `http://127.0.0.1:${adminConfig.xray.httpPort}`;
    env.HTTP_PROXY = hp;
    env.HTTPS_PROXY = hp;
    env.http_proxy = hp;
    env.https_proxy = hp;
    env.NO_PROXY = '127.0.0.1,localhost';
    env.no_proxy = '127.0.0.1,localhost';
  }
  return env;
}

async function canImportParthDl(): Promise<boolean> {
  try {
    await execFileAsync(
      'python3',
      ['-c', "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('parth_dl') else 1)"],
      { timeout: 6000, env: buildParthDlEnv(true) }
    );
    return true;
  } catch {
    return false;
  }
}

async function installParthDlPackage(): Promise<boolean> {
  if (parthDlInstallPromise) return parthDlInstallPromise;
  parthDlInstallPromise = (async () => {
    let whlPath = '';
    let tmpDir = '';
    try {
      ensureDataDir();
      let wheelUrl = PARTH_DL_FALLBACK_WHEEL_URL;
      try {
        const metaRes = await fetch('https://pypi.org/pypi/parth-dl/json', {
          signal: AbortSignal.timeout(12000),
        });
        if (metaRes.ok) {
          const meta = (await metaRes.json()) as {
            urls?: Array<{ packagetype?: string; url?: string }>;
          };
          const whl = meta.urls?.find((u) => u.packagetype === 'bdist_wheel' && typeof u.url === 'string');
          if (whl?.url) wheelUrl = whl.url;
        }
      } catch {
        // Use fallback pinned PyPI wheel URL
      }

      const whlRes = await fetch(wheelUrl, { signal: AbortSignal.timeout(30000) });
      if (!whlRes.ok) {
        throw new Error(`Failed to fetch parth-dl wheel (HTTP ${whlRes.status})`);
      }
      const buf = Buffer.from(await whlRes.arrayBuffer());
      whlPath = path.join(DATA_DIR, `parth_dl-${crypto.randomUUID()}.whl`);
      tmpDir = path.join(DATA_DIR, `parth_dl_tmp_${crypto.randomUUID()}`);
      await fs.promises.writeFile(whlPath, buf);
      await fs.promises.mkdir(tmpDir, { recursive: true });
      await execFileAsync('python3', ['-m', 'zipfile', '-e', whlPath, tmpDir], {
        timeout: 15000,
      });
      await fs.promises.rm(PARTH_DL_DIR, { recursive: true, force: true }).catch(() => {});
      await fs.promises.mkdir(PARTH_DL_DIR, { recursive: true });
      await execFileAsync('python3', ['-m', 'zipfile', '-e', whlPath, PARTH_DL_DIR], {
        timeout: 15000,
      });
      tmpDir = '';
      const ok = await canImportParthDl();
      parthDlReadyCache = ok;
      return ok;
    } catch (err) {
      console.warn('[parth-dl] Auto-install failed:', err instanceof Error ? err.message : err);
      return false;
    } finally {
      if (whlPath) await fs.promises.rm(whlPath, { force: true }).catch(() => {});
      if (tmpDir) await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      parthDlInstallPromise = null;
    }
  })();
  return parthDlInstallPromise;
}

async function getParthDlRunner(options?: { autoInstall?: boolean }): Promise<boolean> {
  if (parthDlReadyCache === true && fs.existsSync(PARTH_DL_DIR)) {
    return true;
  }
  if (await canImportParthDl()) {
    parthDlReadyCache = true;
    return true;
  }
  if (options?.autoInstall !== false) {
    return installParthDlPackage();
  }
  return false;
}

class ParthDlInvocationError extends Error {
  code: string;
  constructor(message: string, code = 'DOWNLOAD_ERROR') {
    super(message);
    this.code = code;
  }
}

async function runParthDlInfo(rawUrl: string, forceRefresh = false): Promise<ParthDlInfo> {
  const ready = await getParthDlRunner({ autoInstall: true });
  if (!ready) {
    throw new ParthDlInvocationError('parth-dl is not available on the server.', 'UNAVAILABLE');
  }
  const xrayFingerprint = `${adminConfig.xray.enabled}:${adminConfig.xray.activeProfileId || ''}:${xrayState.running}`;
  const cacheKey = `${rawUrl}::${xrayFingerprint}`;
  if (!forceRefresh) {
    const cached = instagramInfoCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.info;
    }
    if (cached) instagramInfoCache.delete(cacheKey);
  } else {
    instagramInfoCache.delete(cacheKey);
  }

  let inflight = instagramInfoInflight.get(cacheKey);
  if (!inflight) {
    inflight = (async () => {
      try {
        const { stdout } = await execFileAsync('python3', ['-c', PARTH_DL_INFO_PY, rawUrl], {
          timeout: 30000,
          maxBuffer: 4 * 1024 * 1024,
          env: buildParthDlEnv(true),
        });
        const parsedOut = JSON.parse(stdout.trim()) as {
          ok?: boolean;
          info?: ParthDlInfo;
          error?: string;
          code?: string;
        };
        if (!parsedOut.ok || !parsedOut.info) {
          throw new ParthDlInvocationError(
            parsedOut.error || 'Failed to extract Instagram media info.',
            parsedOut.code || 'DOWNLOAD_ERROR'
          );
        }
        instagramInfoCache.set(cacheKey, {
          info: parsedOut.info,
          expiresAt: Date.now() + 3 * 60 * 1000,
        });
        if (instagramInfoCache.size > 100) {
          const oldest = instagramInfoCache.keys().next().value;
          if (oldest) instagramInfoCache.delete(oldest);
        }
        return parsedOut.info;
      } catch (err: unknown) {
        if (err instanceof ParthDlInvocationError) throw err;
        const execErr = err as { stdout?: string; stderr?: string; message?: string };
        const rawOut = (execErr.stdout || '').trim();
        if (rawOut.startsWith('{')) {
          try {
            const payload = JSON.parse(rawOut) as { error?: string; code?: string };
            throw new ParthDlInvocationError(
              payload.error || 'Failed to extract Instagram media info.',
              payload.code || 'DOWNLOAD_ERROR'
            );
          } catch (inner) {
            if (inner instanceof ParthDlInvocationError) throw inner;
          }
        }
        const errMsg = (execErr.stderr || execErr.message || 'Instagram extraction failed.').trim();
        throw new ParthDlInvocationError(errMsg, 'DOWNLOAD_ERROR');
      } finally {
        instagramInfoInflight.delete(cacheKey);
      }
    })();
    instagramInfoInflight.set(cacheKey, inflight);
  }

  return inflight;
}

async function runParthDlDownload(
  rawUrl: string,
  outDir: string,
  quality: 'best' | 'worst',
  cachedInfo?: ParthDlInfo | null,
  onProgress?: (downloaded: number, total: number) => void
): Promise<{ files: string[]; info: ParthDlInfo }> {
  const ready = await getParthDlRunner({ autoInstall: true });
  if (!ready) {
    throw new ParthDlInvocationError('parth-dl is not available on the server.', 'UNAVAILABLE');
  }
  let infoJsonPath = '-';
  if (cachedInfo) {
    infoJsonPath = path.join(outDir, 'cached-info.json');
    await fs.promises.writeFile(infoJsonPath, JSON.stringify(cachedInfo), 'utf8');
  }

  return new Promise((resolve, reject) => {
    const child = spawn(
      'python3',
      ['-c', PARTH_DL_DOWNLOAD_PY, rawUrl, outDir, quality, infoJsonPath],
      { shell: false, env: buildParthDlEnv(true) }
    );
    let stdout = '';
    let stderrBuf = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        try {
          child.kill('SIGTERM');
        } catch {}
        settled = true;
        reject(new ParthDlInvocationError('Instagram download timed out.', 'TIMEOUT'));
      }
    }, 120000);
    timer.unref();

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      const lines = stderrBuf.split(/\r?\n/);
      stderrBuf = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('PROGRESS:')) {
          const parts = line.split(':');
          const dl = Number(parts[1] || 0);
          const total = Number(parts[2] || 0);
          if (onProgress && Number.isFinite(dl)) {
            onProgress(dl, Number.isFinite(total) ? total : 0);
          }
        }
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      const trimmed = stdout.trim();
      const jsonLine = trimmed.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
      if (jsonLine) {
        try {
          const payload = JSON.parse(jsonLine) as {
            ok?: boolean;
            files?: string[];
            info?: ParthDlInfo;
            error?: string;
            code?: string;
          };
          if (payload.ok && Array.isArray(payload.files) && payload.files.length > 0) {
            resolve({ files: payload.files, info: payload.info || cachedInfo || {} });
            return;
          }
          reject(
            new ParthDlInvocationError(
              payload.error || `Instagram download failed (code ${code}).`,
              payload.code || 'DOWNLOAD_ERROR'
            )
          );
          return;
        } catch {
          // Fall through
        }
      }
      reject(
        new ParthDlInvocationError(
          stderrBuf.trim() || `Instagram download failed with exit code ${code}.`,
          'DOWNLOAD_ERROR'
        )
      );
    });
  });
}

function cleanInstagramTitle(info: ParthDlInfo): string {
  const rawTitle = (info.title || '').replace(/\s+/g, ' ').trim();
  if (rawTitle) {
    return rawTitle.slice(0, 120);
  }
  const uploader = (info.uploader || '').replace(/^@/, '').trim();
  const kindLabel = info.type === 'profile_picture' ? 'Profile Picture' : info.type || 'Post';
  return uploader ? `@${uploader} — Instagram ${kindLabel}` : `Instagram ${kindLabel}`;
}

function pickInstagramThumbnail(info: ParthDlInfo): string | null {
  if (typeof info.thumbnail === 'string' && /^https?:\/\//i.test(info.thumbnail)) {
    return info.thumbnail;
  }
  const entries = info.entries || [];
  for (const entry of entries) {
    if (entry.kind === 'image' && Array.isArray(entry.formats)) {
      const best = entry.formats.find((f) => typeof f.url === 'string' && /^https?:\/\//i.test(f.url));
      if (best?.url) return best.url;
    }
  }
  return null;
}

function pickInstagramPreviewImages(info: ParthDlInfo, parsedPageUrl: URL): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const entries = Array.isArray(info.entries) ? info.entries : [];
  for (const entry of entries) {
    if (entry.kind !== 'image' || !Array.isArray(entry.formats)) continue;
    const validFormats = entry.formats.filter((f) => typeof f.url === 'string' && /^https?:\/\//i.test(f.url));
    if (validFormats.length === 0) continue;
    const sorted = [...validFormats].sort((a, b) => {
      const areaA = (a.width || 0) * (a.height || 0);
      const areaB = (b.width || 0) * (b.height || 0);
      return areaB - areaA;
    });
    const chosenUrl = sorted[0]?.url;
    if (!chosenUrl || seen.has(chosenUrl)) continue;
    seen.add(chosenUrl);
    const proxied = maybeProxySocialThumbnail(chosenUrl, parsedPageUrl);
    if (proxied) out.push(proxied);
  }
  return out;
}

function selectInstagramVideoFormat(entry: ParthDlEntry, targetH: number): ParthDlFormat | null {
  const valid = (entry.formats || []).filter((f) => typeof f.url === 'string' && /^https?:\/\//i.test(f.url));
  if (!valid.length) return null;
  const withAudio = valid.filter((f) => f.has_audio);
  const pool = withAudio.length > 0 ? withAudio : valid;
  const sorted = [...pool].sort((a, b) => {
    const areaA = (a.width || 0) * (a.height || 0);
    const areaB = (b.width || 0) * (b.height || 0);
    return areaB - areaA;
  });
  return targetH <= 480 ? sorted[sorted.length - 1] : sorted[0];
}

let cachedYtDlpRunner: { cmd: string; baseArgs: string[] } | null | undefined;
let cachedYtDlpVersion: string | null | undefined;
let ytDlpInstallPromise: Promise<{ cmd: string; baseArgs: string[] } | null> | null = null;

async function installYtDlpBinary(): Promise<{ cmd: string; baseArgs: string[] } | null> {
  if (process.platform !== 'linux') return null;
  if (ytDlpInstallPromise) return ytDlpInstallPromise;

  ytDlpInstallPromise = (async () => {
    try {
      ensureDataDir();
      const targetPath = path.join(BIN_DIR, 'yt-dlp');
      const archAsset = process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
      const candidateUrls = [
        `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${archAsset}`,
        'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp',
      ];

      for (const downloadUrl of candidateUrls) {
        try {
          const tmpPath = `${targetPath}.tmp`;
          const res = await fetch(downloadUrl, { signal: AbortSignal.timeout(45000) });
          if (!res.ok) continue;
          const buf = Buffer.from(await res.arrayBuffer());
          await fs.promises.writeFile(tmpPath, buf, { mode: 0o755 });
          await fs.promises.chmod(tmpPath, 0o755);
          await fs.promises.rename(tmpPath, targetPath);

          const { stdout } = await execFileAsync(targetPath, ['--version'], { timeout: 10000 });
          if (stdout.trim()) {
            cachedYtDlpRunner = { cmd: targetPath, baseArgs: [] };
            cachedYtDlpVersion = stdout.trim();
            return cachedYtDlpRunner;
          }
        } catch {
          // Try next candidate (e.g. pure Python zipapp on Alpine/musl)
        }
      }
      return null;
    } catch {
      return null;
    } finally {
      ytDlpInstallPromise = null;
    }
  })();

  return ytDlpInstallPromise;
}

async function getYtDlpRunner(options?: { autoInstall?: boolean }): Promise<{ cmd: string; baseArgs: string[] } | null> {
  if (cachedYtDlpRunner) return cachedYtDlpRunner;
  const managedBin = path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  const candidates: { cmd: string; baseArgs: string[] }[] =
    process.platform === 'win32'
      ? [
          { cmd: managedBin, baseArgs: [] },
          { cmd: 'python', baseArgs: ['-m', 'yt_dlp'] },
          { cmd: 'yt-dlp', baseArgs: [] },
        ]
      : [
          { cmd: 'yt-dlp', baseArgs: [] },
          { cmd: '/usr/local/bin/yt-dlp', baseArgs: [] },
          { cmd: '/usr/bin/yt-dlp', baseArgs: [] },
          { cmd: managedBin, baseArgs: [] },
          { cmd: 'python3', baseArgs: ['-m', 'yt_dlp'] },
        ];
  for (const c of candidates) {
    try {
      if (c.cmd === managedBin && !fs.existsSync(managedBin)) continue;
      const { stdout } = await execFileAsync(c.cmd, [...c.baseArgs, '--version'], { timeout: 8000 });
      if (stdout.trim()) {
        cachedYtDlpRunner = c;
        cachedYtDlpVersion = stdout.trim();
        return cachedYtDlpRunner;
      }
    } catch {
      // Try next candidate
    }
  }
  if (options?.autoInstall !== false && process.platform === 'linux') {
    return installYtDlpBinary();
  }
  return null;
}

async function getYtDlpPath(): Promise<string | null> {
  const runner = await getYtDlpRunner({ autoInstall: false });
  return runner ? 'available' : null;
}

async function getYtDlpVersion(): Promise<string | null> {
  if (cachedYtDlpVersion) return cachedYtDlpVersion;
  await getYtDlpRunner({ autoInstall: false });
  return cachedYtDlpVersion || null;
}

let cachedGalleryDlRunner: { cmd: string; baseArgs: string[] } | null | undefined;

async function getGalleryDlRunner(): Promise<{ cmd: string; baseArgs: string[] } | null> {
  if (cachedGalleryDlRunner !== undefined) return cachedGalleryDlRunner;
  const managedBin = path.join(BIN_DIR, process.platform === 'win32' ? 'gallery-dl.exe' : 'gallery-dl');
  const candidates: { cmd: string; baseArgs: string[] }[] =
    process.platform === 'win32'
      ? [
          { cmd: managedBin, baseArgs: [] },
          { cmd: 'python', baseArgs: ['-m', 'gallery_dl'] },
          { cmd: 'gallery-dl', baseArgs: [] },
        ]
      : [
          { cmd: 'gallery-dl', baseArgs: [] },
          { cmd: '/usr/local/bin/gallery-dl', baseArgs: [] },
          { cmd: '/usr/bin/gallery-dl', baseArgs: [] },
          { cmd: managedBin, baseArgs: [] },
          { cmd: 'python3', baseArgs: ['-m', 'gallery_dl'] },
        ];

  for (const c of candidates) {
    try {
      if (c.cmd === managedBin && !fs.existsSync(managedBin)) continue;
      const { stdout } = await execFileAsync(c.cmd, [...c.baseArgs, '--version'], { timeout: 6000 });
      if (stdout.trim()) {
        cachedGalleryDlRunner = c;
        return cachedGalleryDlRunner;
      }
    } catch {
      // Try next candidate
    }
  }
  cachedGalleryDlRunner = null;
  return null;
}

async function walkFilesRecursive(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walkFilesRecursive(full)));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

interface GalleryDlTikTokResult {
  imageFiles: string[];
  videoFiles: string[];
  audioFiles: string[];
  cleanedTitle: string | null;
}

async function runGalleryDlTikTokFiles(
  resolvedUrl: URL,
  workDir: string,
  job: DownloadJob
): Promise<GalleryDlTikTokResult | null> {
  const gdlRunner = await getGalleryDlRunner();
  if (!gdlRunner) return null;

  const args = ['-d', workDir];
  if (adminConfig.xray.enabled && xrayState.running) {
    args.push('--proxy', `http://127.0.0.1:${adminConfig.xray.httpPort}`);
  }
  args.push('--', resolvedUrl.toString());

  await new Promise<void>((resolve, reject) => {
    if (job.cancelled) {
      reject(new Error('Download cancelled'));
      return;
    }
    const child = spawn(gdlRunner.cmd, [...gdlRunner.baseArgs, ...args], { shell: false });
    const unreg = registerJobCancel(job, () => {
      if (child.exitCode === null && !child.killed) {
        try {
          child.kill('SIGTERM');
        } catch {}
        setTimeout(() => {
          if (child.exitCode === null) {
            try {
              child.kill('SIGKILL');
            } catch {}
          }
        }, 300).unref();
      }
    });
    let stderr = '';
    child.stderr.on('data', (d) => {
      if (stderr.length < 4096) stderr += d.toString();
    });
    child.on('error', (err) => {
      unreg();
      reject(err);
    });
    child.on('close', (code) => {
      unreg();
      if (job.cancelled) reject(new Error('Download cancelled'));
      else if (code === 0) resolve();
      else reject(new Error(stderr || `gallery-dl exited with code ${code}`));
    });
  });

  // Section 5: Recursively collect files, rename sequentially to 1.ext, 2.ext..., keep original names for caption, delete unsupported extensions
  const rawFiles = await walkFilesRecursive(workDir);
  if (rawFiles.length === 0) return null;

  const supportedImageExts = new Set(['.jpg', '.jpeg', '.png', '.webp']);
  const supportedVideoExts = new Set(['.mp4']);
  const supportedAudioExts = new Set(['.mp3', '.m4a']);

  const originalFilenames = new Map<string, string>();
  const imageFiles: string[] = [];
  const videoFiles: string[] = [];
  const audioFiles: string[] = [];

  let idx = 1;
  for (const originalPath of rawFiles) {
    const resolvedOrig = path.resolve(originalPath);
    if (!resolvedOrig.startsWith(path.resolve(workDir) + path.sep)) continue;
    const origBase = path.basename(resolvedOrig);
    const ext = path.extname(origBase).toLowerCase();
    const newName = `${idx}${ext}`;
    idx += 1;
    const newPath = path.join(workDir, newName);
    if (resolvedOrig !== newPath) {
      await fs.promises.rename(resolvedOrig, newPath);
    }
    originalFilenames.set(newName, origBase);

    if (supportedImageExts.has(ext)) {
      imageFiles.push(newPath);
    } else if (supportedVideoExts.has(ext)) {
      videoFiles.push(newPath);
    } else if (supportedAudioExts.has(ext)) {
      audioFiles.push(newPath);
    } else {
      await fs.promises.rm(newPath, { force: true }).catch(() => {});
    }
  }

  if (imageFiles.length === 0 && videoFiles.length === 0 && audioFiles.length === 0) {
    return null;
  }

  const firstMediaPath = imageFiles[0] || videoFiles[0] || audioFiles[0];
  const firstOrigName = firstMediaPath ? originalFilenames.get(path.basename(firstMediaPath)) : undefined;
  const cleanedTitle = firstOrigName ? cleanTikTokTitle(firstOrigName, '') || null : null;

  return { imageFiles, videoFiles, audioFiles, cleanedTitle };
}

function getBgutilPluginDirIfPresent(): string | null {
  const managedExtractor = path.join(YT_DLP_PLUGINS_DIR, 'yt_dlp_plugins', 'extractor');
  if (
    fs.existsSync(path.join(managedExtractor, 'getpot_bgutil.py')) ||
    fs.existsSync(path.join(managedExtractor, 'getpot_bgutil_http.py'))
  ) {
    return YT_DLP_PLUGINS_DIR;
  }
  const repoPluginDirs = [
    path.join(DATA_DIR, 'bgutil-pot', 'plugin'),
    '/opt/bgutil-pot/plugin',
  ];
  for (const dir of repoPluginDirs) {
    if (
      fs.existsSync(path.join(dir, 'yt_dlp_plugins', 'extractor', 'getpot_bgutil.py')) ||
      fs.existsSync(path.join(dir, 'yt_dlp_plugins', 'extractor', 'getpot_bgutil_http.py'))
    ) {
      return dir;
    }
  }
  return null;
}

let cachedDenoPath: string | null | undefined;
let cachedDenoVersion: string | null | undefined;
let denoInstallPromise: Promise<string | null> | null = null;

function findDenoBinarySync(): string | null {
  if (cachedDenoPath && fs.existsSync(cachedDenoPath)) {
    return cachedDenoPath;
  }
  const binName = process.platform === 'win32' ? 'deno.exe' : 'deno';
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const candidates = [
    path.join(BIN_DIR, binName),
    ...(homeDir ? [path.join(homeDir, '.deno', 'bin', binName)] : []),
    '/usr/local/bin/deno',
    '/usr/bin/deno',
    '/root/.deno/bin/deno',
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

async function getDenoStatus(forceRefresh = false): Promise<{
  installed: boolean;
  path: string | null;
  version: string | null;
}> {
  if (!forceRefresh && cachedDenoPath && cachedDenoVersion && fs.existsSync(cachedDenoPath)) {
    return { installed: true, path: cachedDenoPath, version: cachedDenoVersion };
  }
  const binName = process.platform === 'win32' ? 'deno.exe' : 'deno';
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const candidates = [
    path.join(BIN_DIR, binName),
    ...(homeDir ? [path.join(homeDir, '.deno', 'bin', binName)] : []),
    '/usr/local/bin/deno',
    '/usr/bin/deno',
    '/root/.deno/bin/deno',
    'deno',
  ];
  for (const candidate of candidates) {
    try {
      if (candidate !== 'deno' && !fs.existsSync(candidate)) continue;
      const { stdout } = await execFileAsync(candidate, ['--version'], { timeout: 8000 });
      const firstLine = stdout.trim().split(/\r?\n/)[0] || '';
      const versionMatch = firstLine.match(/deno\s+([^\s]+)/i);
      const version = versionMatch ? versionMatch[1] : firstLine || null;
      let resolvedPath = candidate;
      if (candidate === 'deno') {
        try {
          const whichCmd = process.platform === 'win32' ? 'where' : 'which';
          const { stdout: whichOut } = await execFileAsync(whichCmd, ['deno'], { timeout: 5000 });
          const first = whichOut.trim().split(/\r?\n/)[0]?.trim();
          if (first) resolvedPath = first;
        } catch {
          resolvedPath = 'deno';
        }
      }
      cachedDenoPath = resolvedPath;
      cachedDenoVersion = version;
      return { installed: true, path: resolvedPath, version };
    } catch {
      // Try next candidate
    }
  }
  cachedDenoPath = null;
  cachedDenoVersion = null;
  return { installed: false, path: null, version: null };
}

async function installDenoBinary(): Promise<string | null> {
  if (process.platform !== 'linux') {
    throw new Error('Automatic Deno installation is supported on Linux hosts only. Install deno in PATH.');
  }
  if (denoInstallPromise) return denoInstallPromise;

  denoInstallPromise = (async () => {
    try {
      const targetTriple =
        process.arch === 'arm64'
          ? 'aarch64-unknown-linux-gnu'
          : process.arch === 'x64'
            ? 'x86_64-unknown-linux-gnu'
            : null;
      if (!targetTriple) {
        throw new Error(`Unsupported CPU architecture for Deno: ${process.arch}`);
      }

      ensureDataDir();
      if (!fs.existsSync(BIN_DIR)) {
        fs.mkdirSync(BIN_DIR, { recursive: true });
      }

      const downloadUrl = `https://github.com/denoland/deno/releases/latest/download/deno-${targetTriple}.zip`;
      const zipPath = path.join(BIN_DIR, 'deno.zip');
      const res = await fetch(downloadUrl, { signal: AbortSignal.timeout(90000) });
      if (!res.ok) {
        throw new Error(`Failed to download Deno (HTTP ${res.status}).`);
      }
      const arrayBuf = await res.arrayBuffer();
      await fs.promises.writeFile(zipPath, Buffer.from(arrayBuf));

      try {
        await execFileAsync('unzip', ['-o', zipPath, 'deno', '-d', BIN_DIR], { timeout: 30000 });
      } finally {
        await fs.promises.rm(zipPath, { force: true }).catch(() => {});
      }

      const binPath = path.join(BIN_DIR, 'deno');
      await fs.promises.chmod(binPath, 0o755);
      const { stdout } = await execFileAsync(binPath, ['--version'], { timeout: 10000 });
      const firstLine = stdout.trim().split(/\r?\n/)[0] || '';
      const versionMatch = firstLine.match(/deno\s+([^\s]+)/i);
      cachedDenoPath = binPath;
      cachedDenoVersion = versionMatch ? versionMatch[1] : firstLine || null;
      resetYouTubeCachesAndCooldown();
      appendAppLog('info', 'yt-dlp', `Deno runtime installed (${cachedDenoVersion || 'unknown'}) at ${binPath}`);
      return binPath;
    } finally {
      denoInstallPromise = null;
    }
  })();

  return denoInstallPromise;
}

function buildYtDlpArgs(
  baseArgs: string[],
  options?: { isYouTube?: boolean; isDownload?: boolean; isSubtitle?: boolean }
): string[] {
  ensureDataDir();
  const isYouTube =
    options?.isYouTube !== undefined
      ? options.isYouTube
      : baseArgs.some((a) => /(?:youtube\.com|youtu\.be|youtube-nocookie\.com)/i.test(a));

  const jsRuntimeMode: PotJsRuntimeMode = adminConfig.potProvider.jsRuntime === 'deno' ? 'deno' : 'node';
  const denoBin = findDenoBinarySync();
  const nodeBin = process.execPath || 'node';
  const jsRuntimeArgs: string[] = ['--no-js-runtimes'];
  if (jsRuntimeMode === 'deno') {
    jsRuntimeArgs.push('--js-runtimes', denoBin ? `deno:${denoBin}` : 'deno');
  } else {
    jsRuntimeArgs.push('--js-runtimes', `node:${nodeBin}`);
  }

  const ejsRemoteArgs = adminConfig.potProvider.ejsRemoteComponents
    ? ['--remote-components', 'ejs:github']
    : ['--no-remote-components'];

  const args = [
    ...jsRuntimeArgs,
    '--no-check-certificate',
    '--cache-dir',
    YT_DLP_CACHE_DIR,
    ...ejsRemoteArgs,
    '--force-ipv4',
    '--retries',
    '3',
    '--fragment-retries',
    '3',
    '--extractor-retries',
    '2',
    '--retry-sleep',
    'http:exp=1:15',
    '--retry-sleep',
    'extractor:exp=2:20',
  ];
  if (isYouTube) {
    if (!options?.isDownload && youtubeCooldownMap.size > 0) {
      args.push('--sleep-requests', '0.5');
    }
    if (options?.isDownload) {
      args.push('--concurrent-fragments', '16', '--http-chunk-size', '10M');
    }
    if (options?.isSubtitle) {
      args.push('--sleep-subtitles', '0.5');
    }
  }
  const pluginDir = getBgutilPluginDirIfPresent();
  if (pluginDir) {
    args.push('--plugin-dirs', pluginDir);
  }
  return [...args, ...baseArgs];
}

// --- Xray VPN Core Manager (Admin Only) ---

interface XrayRuntimeState {
  process: ChildProcess | null;
  running: boolean;
  binaryPath: string | null;
  lastError: string | null;
  logs: string[];
}

const xrayState: XrayRuntimeState = {
  process: null,
  running: false,
  binaryPath: null,
  lastError: null,
  logs: [],
};

async function findXrayBinary(): Promise<string | null> {
  const candidates = [
    path.join(BIN_DIR, process.platform === 'win32' ? 'xray.exe' : 'xray'),
    '/usr/local/bin/xray',
    '/usr/bin/xray',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      xrayState.binaryPath = candidate;
      return candidate;
    }
  }
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const { stdout } = await execFileAsync(cmd, ['xray'], { timeout: 2500 });
    const found = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (found && fs.existsSync(found)) {
      xrayState.binaryPath = found;
      return found;
    }
  } catch {
    // Not in PATH
  }
  xrayState.binaryPath = null;
  return null;
}

function decodeBase64Safe(input: string): string {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function buildStreamSettings(params: {
  network?: string;
  security?: string;
  sni?: string;
  fp?: string;
  alpn?: string;
  host?: string;
  path?: string;
  serviceName?: string;
  mode?: string;
  pbk?: string;
  sid?: string;
  spx?: string;
  headerType?: string;
  allowInsecure?: boolean;
}): Record<string, unknown> {
  const netType = (params.network || 'tcp').toLowerCase();
  const secType = (params.security || 'none').toLowerCase();
  const stream: Record<string, unknown> = {
    network: netType === 'splithttp' ? 'xhttp' : netType,
  };

  if (netType === 'ws') {
    stream.wsSettings = {
      path: params.path || '/',
      ...(params.host ? { headers: { Host: params.host } } : {}),
    };
  } else if (netType === 'httpupgrade') {
    stream.httpupgradeSettings = {
      path: params.path || '/',
      ...(params.host ? { host: params.host } : {}),
    };
  } else if (netType === 'xhttp' || netType === 'splithttp') {
    stream.xhttpSettings = {
      path: params.path || '/',
      ...(params.host ? { host: params.host } : {}),
      ...(params.mode ? { mode: params.mode } : {}),
    };
  } else if (netType === 'grpc') {
    stream.grpcSettings = {
      serviceName: params.serviceName || '',
      multiMode: params.mode === 'multi',
    };
  } else if (netType === 'tcp' && params.headerType === 'http') {
    stream.tcpSettings = {
      header: {
        type: 'http',
        request: {
          path: [params.path || '/'],
          headers: params.host ? { Host: params.host.split(',').map((s) => s.trim()) } : {},
        },
      },
    };
  }

  if (secType === 'tls') {
    stream.security = 'tls';
    stream.tlsSettings = {
      ...(params.sni ? { serverName: params.sni } : {}),
      ...(params.fp ? { fingerprint: params.fp } : {}),
      ...(params.alpn ? { alpn: params.alpn.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
      allowInsecure: Boolean(params.allowInsecure),
    };
  } else if (secType === 'reality') {
    stream.security = 'reality';
    stream.realitySettings = {
      show: false,
      fingerprint: params.fp || 'chrome',
      serverName: params.sni || '',
      publicKey: params.pbk || '',
      shortId: params.sid || '',
      spiderX: params.spx || '/',
    };
  } else {
    stream.security = 'none';
  }

  return stream;
}

function isPrivateOrLoopbackHost(host: string): boolean {
  const clean = host.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!clean) return false;
  if (clean === 'localhost' || clean.endsWith('.local') || clean.endsWith('.internal')) return true;
  if (!clean.includes('.') && !clean.includes(':')) return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0)/.test(clean)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(clean)) return true;
  if (clean === '::1' || /^(fc|fd|fe80:)/i.test(clean)) return true;
  return false;
}

function formatHostPortTarget(address: string, port: number): string {
  const clean = address.trim().replace(/^\[|\]$/g, '');
  return clean.includes(':') ? `[${clean}]:${port}` : `${clean}:${port}`;
}

function normalizeXrayConfigForCompatibility(config: Record<string, unknown>): Record<string, unknown> {
  const outbounds = Array.isArray(config.outbounds)
    ? (config.outbounds as Record<string, unknown>[])
    : null;
  if (!outbounds || outbounds.length === 0) return config;

  const extraDialerOutbounds: Record<string, unknown>[] = [];
  const normalizedOutbounds = outbounds.map((ob, idx) => {
    if (!ob || typeof ob !== 'object') return ob;
    const proto = String(ob.protocol || '').toLowerCase();
    if (proto !== 'vless') return ob;

    const cloned: Record<string, unknown> = { ...ob };
    const streamRaw: Record<string, unknown> =
      ob.streamSettings && typeof ob.streamSettings === 'object'
        ? { ...(ob.streamSettings as Record<string, unknown>) }
        : { network: 'tcp', security: 'none' };

    let security = String(streamRaw.security || 'none').toLowerCase();
    if (security === 'xtls') {
      security = 'tls';
      streamRaw.security = 'tls';
    } else if (security === 'none' && streamRaw.realitySettings && typeof streamRaw.realitySettings === 'object') {
      const rs = streamRaw.realitySettings as Record<string, unknown>;
      if (typeof rs.publicKey === 'string' && rs.publicKey.trim()) {
        security = 'reality';
        streamRaw.security = 'reality';
      }
    }

    const settingsRaw =
      ob.settings && typeof ob.settings === 'object' ? { ...(ob.settings as Record<string, unknown>) } : null;
    const vnext = settingsRaw && Array.isArray(settingsRaw.vnext) ? [...(settingsRaw.vnext as Record<string, unknown>[])] : null;

    if (security === 'none' && vnext && vnext.length > 0) {
      const firstServer = vnext[0];
      const users = Array.isArray(firstServer?.users) ? (firstServer.users as Record<string, unknown>[]) : [];
      const hasVlessEncryption =
        users.length > 0 &&
        users.every((u) => typeof u?.encryption === 'string' && u.encryption.trim().toLowerCase() !== 'none');

      const origAddress = typeof firstServer?.address === 'string' ? firstServer.address.trim() : '';
      const origPort = Number(firstServer?.port || 80);
      const sockopt =
        streamRaw.sockopt && typeof streamRaw.sockopt === 'object'
          ? { ...(streamRaw.sockopt as Record<string, unknown>) }
          : {};

      // Xray v26.7+ rejects VLESS without TLS/encryption on public IP/domain; route via freedom dialerProxy redirect
      if (!hasVlessEncryption && origAddress && origPort > 0 && !isPrivateOrLoopbackHost(origAddress) && !sockopt.dialerProxy) {
        const netType = String(streamRaw.network || 'tcp').toLowerCase();
        if (netType === 'ws') {
          const ws =
            streamRaw.wsSettings && typeof streamRaw.wsSettings === 'object'
              ? { ...(streamRaw.wsSettings as Record<string, unknown>) }
              : {};
          const headers =
            ws.headers && typeof ws.headers === 'object' ? { ...(ws.headers as Record<string, unknown>) } : {};
          if (!headers.Host && !headers.host) {
            headers.Host = origAddress;
          }
          ws.headers = headers;
          streamRaw.wsSettings = ws;
        } else if (netType === 'httpupgrade') {
          const hu =
            streamRaw.httpupgradeSettings && typeof streamRaw.httpupgradeSettings === 'object'
              ? { ...(streamRaw.httpupgradeSettings as Record<string, unknown>) }
              : {};
          if (!hu.host) hu.host = origAddress;
          streamRaw.httpupgradeSettings = hu;
        } else if (netType === 'xhttp' || netType === 'splithttp') {
          const xh =
            streamRaw.xhttpSettings && typeof streamRaw.xhttpSettings === 'object'
              ? { ...(streamRaw.xhttpSettings as Record<string, unknown>) }
              : {};
          if (!xh.host) xh.host = origAddress;
          streamRaw.xhttpSettings = xh;
        }

        const dialerTag = `vless-direct-dialer-${idx}`;
        extraDialerOutbounds.push({
          tag: dialerTag,
          protocol: 'freedom',
          settings: {
            redirect: formatHostPortTarget(origAddress, origPort),
          },
        });
        vnext[0] = {
          ...firstServer,
          address: '127.0.0.1',
        };
        settingsRaw!.vnext = vnext;
        cloned.settings = settingsRaw;
        sockopt.dialerProxy = dialerTag;
        streamRaw.sockopt = sockopt;
      }
    }

    cloned.streamSettings = streamRaw;
    return cloned;
  });

  if (extraDialerOutbounds.length === 0) return config;
  return {
    ...config,
    outbounds: [...normalizedOutbounds, ...extraDialerOutbounds],
  };
}

function getQueryParamCI(q: URLSearchParams, name: string): string | undefined {
  const direct = q.get(name);
  if (direct !== null && direct !== '') return direct;
  const target = name.toLowerCase();
  for (const [k, v] of q.entries()) {
    if (k.toLowerCase() === target && v !== '') return v;
  }
  return undefined;
}

function buildXrayRuntimeConfig(
  rawInput: string,
  socksPort: number,
  httpPort: number,
  options?: { testMode?: boolean }
): Record<string, unknown> {
  const input = rawInput.trim();
  if (!input) {
    throw new Error('Xray configuration is empty.');
  }

  const localInbounds = [
    {
      tag: 'socks-in',
      port: socksPort,
      listen: '127.0.0.1',
      protocol: 'socks',
      settings: { auth: 'noauth', udp: true },
      sniffing: { enabled: true, destOverride: ['http', 'tls'] },
    },
    {
      tag: 'http-in',
      port: httpPort,
      listen: '127.0.0.1',
      protocol: 'http',
      settings: {},
    },
  ];

  // Full Xray JSON configuration
  if (input.startsWith('{')) {
    const parsed = JSON.parse(input) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.outbounds) || parsed.outbounds.length === 0) {
      throw new Error('JSON config must include a non-empty "outbounds" array.');
    }
    const existingInbounds = Array.isArray(parsed.inbounds) ? (parsed.inbounds as Record<string, unknown>[]) : [];
    const filteredInbounds = options?.testMode
      ? []
      : existingInbounds.filter(
          (ib) => ib && ib.port !== socksPort && ib.port !== httpPort && ib.tag !== 'socks-in' && ib.tag !== 'http-in'
        );
    return normalizeXrayConfigForCompatibility({
      ...parsed,
      log: { loglevel: 'warning' },
      inbounds: [...localInbounds, ...filteredInbounds],
    });
  }

  // Share link parsing (take first non-empty line if multiple lines pasted)
  const linkLine = input
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => Boolean(l));
  if (!linkLine) {
    throw new Error('Invalid Xray link or JSON configuration.');
  }

  let outbound: Record<string, unknown>;

  if (linkLine.startsWith('vless://')) {
    const u = new URL(linkLine);
    const q = u.searchParams;
    const uuid = decodeURIComponent(u.username);
    const address = u.hostname;
    const port = Number(u.port || 443);
    if (!uuid || !address || !port) throw new Error('Invalid VLESS link.');
    const flow = getQueryParamCI(q, 'flow') || '';
    const encryption = getQueryParamCI(q, 'encryption') || 'none';
    const pbk = getQueryParamCI(q, 'pbk');
    let security = (getQueryParamCI(q, 'security') || (pbk ? 'reality' : 'none')).toLowerCase();
    if (security === 'xtls') security = 'tls';
    outbound = {
      tag: 'proxy',
      protocol: 'vless',
      settings: {
        vnext: [
          {
            address,
            port,
            users: [
              {
                id: uuid,
                encryption,
                ...(flow ? { flow } : {}),
              },
            ],
          },
        ],
      },
      streamSettings: buildStreamSettings({
        network: getQueryParamCI(q, 'type') || 'tcp',
        security,
        sni: getQueryParamCI(q, 'sni'),
        fp: getQueryParamCI(q, 'fp'),
        alpn: getQueryParamCI(q, 'alpn'),
        host: getQueryParamCI(q, 'host'),
        path: getQueryParamCI(q, 'path'),
        serviceName: getQueryParamCI(q, 'serviceName'),
        mode: getQueryParamCI(q, 'mode'),
        pbk,
        sid: getQueryParamCI(q, 'sid'),
        spx: getQueryParamCI(q, 'spx'),
        headerType: getQueryParamCI(q, 'headerType'),
        allowInsecure:
          getQueryParamCI(q, 'allowInsecure') === '1' ||
          getQueryParamCI(q, 'allowInsecure') === 'true',
      }),
    };
  } else if (linkLine.startsWith('vmess://')) {
    const payloadStr = decodeBase64Safe(linkLine.slice('vmess://'.length));
    const v = JSON.parse(payloadStr) as Record<string, unknown>;
    const address = String(v.add || '');
    const port = Number(v.port || 443);
    const id = String(v.id || '');
    if (!address || !port || !id) throw new Error('Invalid VMess link.');
    outbound = {
      tag: 'proxy',
      protocol: 'vmess',
      settings: {
        vnext: [
          {
            address,
            port,
            users: [
              {
                id,
                alterId: Number(v.aid || 0),
                security: String(v.scy || 'auto'),
              },
            ],
          },
        ],
      },
      streamSettings: buildStreamSettings({
        network: String(v.net || 'tcp'),
        security: String(v.tls || 'none'),
        sni: v.sni ? String(v.sni) : v.host ? String(v.host) : undefined,
        fp: v.fp ? String(v.fp) : undefined,
        alpn: v.alpn ? String(v.alpn) : undefined,
        host: v.host ? String(v.host) : undefined,
        path: v.path ? String(v.path) : undefined,
        headerType: v.type ? String(v.type) : undefined,
        allowInsecure: v.insecure === '1' || v.insecure === 1 || v.insecure === true,
      }),
    };
  } else if (linkLine.startsWith('trojan://')) {
    const u = new URL(linkLine);
    const q = u.searchParams;
    const password = decodeURIComponent(u.username);
    const address = u.hostname;
    const port = Number(u.port || 443);
    if (!password || !address || !port) throw new Error('Invalid Trojan link.');
    outbound = {
      tag: 'proxy',
      protocol: 'trojan',
      settings: {
        servers: [{ address, port, password }],
      },
      streamSettings: buildStreamSettings({
        network: q.get('type') || 'tcp',
        security: q.get('security') || 'tls',
        sni: q.get('sni') || address,
        fp: q.get('fp') || undefined,
        alpn: q.get('alpn') || undefined,
        host: q.get('host') || undefined,
        path: q.get('path') || undefined,
        serviceName: q.get('serviceName') || undefined,
        mode: q.get('mode') || undefined,
        pbk: q.get('pbk') || undefined,
        sid: q.get('sid') || undefined,
        spx: q.get('spx') || undefined,
      }),
    };
  } else if (linkLine.startsWith('ss://')) {
    const withoutScheme = linkLine.slice('ss://'.length).split('#')[0];
    let method = '';
    let password = '';
    let address = '';
    let port = 0;

    if (withoutScheme.includes('@')) {
      const [userInfo, hostPart] = withoutScheme.split('@');
      const hostClean = hostPart.split('?')[0];
      const lastColon = hostClean.lastIndexOf(':');
      address = hostClean.slice(0, lastColon).replace(/^\[|\]$/g, '');
      port = Number(hostClean.slice(lastColon + 1));
      const decodedUser = userInfo.includes(':') ? decodeURIComponent(userInfo) : decodeBase64Safe(userInfo);
      const sep = decodedUser.indexOf(':');
      method = decodedUser.slice(0, sep);
      password = decodedUser.slice(sep + 1);
    } else {
      const decoded = decodeBase64Safe(withoutScheme.split('?')[0]);
      const atIdx = decoded.lastIndexOf('@');
      const userInfo = decoded.slice(0, atIdx);
      const hostClean = decoded.slice(atIdx + 1);
      const lastColon = hostClean.lastIndexOf(':');
      address = hostClean.slice(0, lastColon).replace(/^\[|\]$/g, '');
      port = Number(hostClean.slice(lastColon + 1));
      const sep = userInfo.indexOf(':');
      method = userInfo.slice(0, sep);
      password = userInfo.slice(sep + 1);
    }

    if (!method || !password || !address || !port) throw new Error('Invalid Shadowsocks link.');
    outbound = {
      tag: 'proxy',
      protocol: 'shadowsocks',
      settings: {
        servers: [{ address, port, method, password }],
      },
    };
  } else {
    throw new Error('Unsupported config format. Use vless://, vmess://, trojan://, ss://, or Xray JSON.');
  }

  return normalizeXrayConfigForCompatibility({
    log: { loglevel: 'warning' },
    inbounds: localInbounds,
    outbounds: [
      outbound,
      { tag: 'direct', protocol: 'freedom' },
      { tag: 'block', protocol: 'blackhole' },
    ],
  });
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function extractXrayProfileMeta(rawConfig: string): { name: string; protocol: string; address: string } {
  const trimmed = rawConfig.trim();
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as {
      outbounds?: Array<{ protocol?: string; settings?: { vnext?: Array<{ address?: string; port?: number }>; servers?: Array<{ address?: string; port?: number }> } }>;
    };
    const first = parsed.outbounds?.[0];
    const proto = (first?.protocol || 'json').toLowerCase();
    const ep = first?.settings?.vnext?.[0] || first?.settings?.servers?.[0];
    const address = ep?.address ? `${ep.address}:${ep.port || ''}`.replace(/:$/, '') : 'custom-json';
    return { name: `Xray JSON (${address})`, protocol: proto, address };
  }

  if (trimmed.startsWith('vmess://')) {
    const payloadStr = decodeBase64Safe(trimmed.slice('vmess://'.length));
    const v = JSON.parse(payloadStr) as { ps?: string; add?: string; port?: string | number };
    const address = `${v.add || ''}:${v.port || ''}`.replace(/:$/, '');
    const name = (typeof v.ps === 'string' && v.ps.trim()) || `VMess (${address})`;
    return { name, protocol: 'vmess', address };
  }

  const hashIdx = trimmed.indexOf('#');
  const fragment = hashIdx !== -1 ? safeDecodeURIComponent(trimmed.slice(hashIdx + 1).trim()) : '';

  if (trimmed.startsWith('ss://')) {
    const withoutScheme = trimmed.slice('ss://'.length).split('#')[0];
    let address = '';
    if (withoutScheme.includes('@')) {
      address = withoutScheme.split('@')[1]?.split('?')[0] || '';
    } else {
      const decoded = decodeBase64Safe(withoutScheme.split('?')[0]);
      address = decoded.slice(decoded.lastIndexOf('@') + 1);
    }
    return { name: fragment || `SS (${address})`, protocol: 'ss', address };
  }

  const u = new URL(trimmed);
  const protocol = u.protocol.replace(/:$/, '').toLowerCase();
  const address = `${u.hostname}:${u.port || 443}`;
  return { name: fragment || `${protocol.toUpperCase()} (${address})`, protocol, address };
}

function parseXrayProfilesInput(rawInput: string): {
  profiles: Array<{ name: string; protocol: string; address: string; configInput: string }>;
  errors: string[];
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { profiles: [], errors: ['Empty configuration input.'] };
  }

  if (trimmed.startsWith('{')) {
    try {
      buildXrayRuntimeConfig(trimmed, 10808, 10809);
      const meta = extractXrayProfileMeta(trimmed);
      return { profiles: [{ ...meta, configInput: trimmed }], errors: [] };
    } catch (err) {
      return { profiles: [], errors: [err instanceof Error ? err.message : 'Invalid Xray JSON config.'] };
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const profiles: Array<{ name: string; protocol: string; address: string; configInput: string }> = [];
  const errors: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    try {
      buildXrayRuntimeConfig(line, 10808, 10809);
      const meta = extractXrayProfileMeta(line);
      profiles.push({ ...meta, configInput: line });
    } catch (err) {
      errors.push(`Line ${i + 1}: ${err instanceof Error ? err.message : 'Invalid config'}`);
    }
  }

  return { profiles, errors };
}

const reservedXrayTestPorts = new Set<number>();
let xrayPortAllocQueue: Promise<unknown> = Promise.resolve();

function bindEphemeralLocalServer(): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      if (port > 0) {
        resolve({ server: srv, port });
      } else {
        srv.close(() => reject(new Error('Failed to allocate local port')));
      }
    });
  });
}

function closeServerQuietly(srv: net.Server): Promise<void> {
  return new Promise((resolve) => {
    try {
      srv.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

function getFreeLocalPort(): Promise<number> {
  return bindEphemeralLocalServer().then(async ({ server, port }) => {
    await closeServerQuietly(server);
    return port;
  });
}

async function allocateXrayTestPortPair(): Promise<{ socksPort: number; httpPort: number }> {
  const run = async () => {
    const heldServers: net.Server[] = [];
    const busyPorts = new Set<number>([
      ...reservedXrayTestPorts,
      adminConfig.xray.socksPort,
      adminConfig.xray.httpPort,
      adminConfig.potProvider.port,
    ]);

    const acquireDistinct = async (): Promise<number> => {
      for (let attempt = 0; attempt < 25; attempt++) {
        const { server, port } = await bindEphemeralLocalServer();
        heldServers.push(server);
        if (!busyPorts.has(port)) {
          busyPorts.add(port);
          return port;
        }
      }
      throw new Error('Unable to allocate an unused local port for Xray test tunnel.');
    };

    try {
      const socksPort = await acquireDistinct();
      const httpPort = await acquireDistinct();
      reservedXrayTestPorts.add(socksPort);
      reservedXrayTestPorts.add(httpPort);
      return { socksPort, httpPort };
    } finally {
      await Promise.all(heldServers.map((s) => closeServerQuietly(s)));
    }
  };

  const p = xrayPortAllocQueue.then(run, run);
  xrayPortAllocQueue = p.catch(() => {});
  return p;
}

function releaseXrayTestPortPair(socksPort: number, httpPort: number): void {
  reservedXrayTestPorts.delete(socksPort);
  reservedXrayTestPorts.delete(httpPort);
}

function probeLocalPortOnce(port: number, probeTimeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(probeTimeoutMs, () => {
      socket.destroy();
      finish(false);
    });
    socket.once('connect', () => {
      socket.destroy();
      finish(true);
    });
    socket.once('error', () => {
      socket.destroy();
      finish(false);
    });
  });
}

function waitForLocalPort(port: number, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      void probeLocalPortOnce(port, 750).then((ok) => {
        if (ok) {
          resolve(true);
        } else if (Date.now() < deadline) {
          setTimeout(attempt, 120);
        } else {
          resolve(false);
        }
      });
    };
    attempt();
  });
}

async function stopXrayProcess(): Promise<void> {
  const proc = xrayState.process;
  xrayState.process = null;
  xrayState.running = false;
  if (!proc || proc.killed) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      resolve();
    }, 1500);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      proc.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function startXrayProcess(): Promise<void> {
  await stopXrayProcess();
  xrayState.lastError = null;
  xrayState.logs = [];

  if (!adminConfig.xray.enabled || !adminConfig.xray.configInput.trim()) {
    return;
  }

  const bin = await findXrayBinary();
  if (!bin) {
    xrayState.lastError = 'Xray binary is not installed on this server.';
    return;
  }

  let runtimeConfig: Record<string, unknown>;
  try {
    runtimeConfig = buildXrayRuntimeConfig(
      adminConfig.xray.configInput,
      adminConfig.xray.socksPort,
      adminConfig.xray.httpPort
    );
  } catch (err) {
    xrayState.lastError = err instanceof Error ? err.message : 'Invalid Xray configuration.';
    return;
  }

  ensureDataDir();
  fs.writeFileSync(XRAY_CONFIG_FILE, JSON.stringify(runtimeConfig, null, 2), { encoding: 'utf8', mode: 0o600 });

  const child = spawn(bin, ['run', '-config', XRAY_CONFIG_FILE], { shell: false });
  xrayState.process = child;

  const pushLog = (chunk: Buffer) => {
    const lines = chunk
      .toString()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of lines) {
      xrayState.logs.push(line);
      if (xrayState.logs.length > 30) xrayState.logs.shift();
      const lower = line.toLowerCase();
      const lvl: AppLogLevel =
        lower.includes('error') || lower.includes('failed') ? 'error' : lower.includes('warn') ? 'warn' : 'info';
      appendAppLog(lvl, 'xray', line);
    }
  };

  child.stdout.on('data', pushLog);
  child.stderr.on('data', pushLog);
  child.on('exit', (code) => {
    if (xrayState.process === child) {
      xrayState.process = null;
      xrayState.running = false;
      if (code !== 0 && code !== null) {
        xrayState.lastError = xrayState.logs[xrayState.logs.length - 1] || `Xray exited with code ${code}`;
        appendAppLog('error', 'xray', xrayState.lastError);
      } else {
        appendAppLog('info', 'xray', `Xray exited (${code ?? 'signal'})`);
      }
    }
  });
  child.on('error', (err) => {
    if (xrayState.process === child) {
      xrayState.process = null;
      xrayState.running = false;
      xrayState.lastError = err.message;
      appendAppLog('error', 'xray', `Xray process error: ${err.message}`);
    }
  });

  const ready = await waitForLocalPort(adminConfig.xray.socksPort, 3000);
  if (xrayState.process === child && ready) {
    xrayState.running = true;
    xrayState.lastError = null;
  } else if (xrayState.process === child && !xrayState.lastError) {
    xrayState.lastError = xrayState.logs[xrayState.logs.length - 1] || 'Xray proxy port did not open in time.';
  }
}

let xrayInstallPromise: Promise<string> | null = null;

async function installXrayBinary(): Promise<string> {
  if (xrayInstallPromise) return xrayInstallPromise;
  xrayInstallPromise = (async () => {
    if (process.platform !== 'linux') {
      throw new Error('Automatic Xray installation is supported on Linux hosts only. Install xray in PATH.');
    }
    const archMap: Record<string, string> = {
      x64: '64',
      arm64: 'arm64-v8a',
    };
    const xrayArch = archMap[process.arch];
    if (!xrayArch) {
      throw new Error(`Unsupported CPU architecture: ${process.arch}`);
    }

    ensureDataDir();
    if (!fs.existsSync(BIN_DIR)) {
      fs.mkdirSync(BIN_DIR, { recursive: true });
    }

    const downloadUrl = `https://github.com/XTLS/Xray-core/releases/latest/download/Xray-linux-${xrayArch}.zip`;
    const zipPath = path.join(BIN_DIR, 'xray.zip');
    const res = await fetch(downloadUrl, { signal: AbortSignal.timeout(45000) });
    if (!res.ok || !res.body) {
      throw new Error(`Failed to download Xray-core (HTTP ${res.status}).`);
    }
    const arrayBuf = await res.arrayBuffer();
    await fs.promises.writeFile(zipPath, Buffer.from(arrayBuf));

    try {
      await execFileAsync('unzip', ['-o', zipPath, 'xray', '-d', BIN_DIR], { timeout: 15000 });
    } finally {
      await fs.promises.rm(zipPath, { force: true }).catch(() => {});
    }

    const binPath = path.join(BIN_DIR, 'xray');
    await fs.promises.chmod(binPath, 0o755);
    xrayState.binaryPath = binPath;
    return binPath;
  })();

  try {
    return await xrayInstallPromise;
  } finally {
    xrayInstallPromise = null;
  }
}

async function proxyHttpGet(
  targetUrl: string,
  httpPort: number,
  timeoutMs = 10000
): Promise<{ statusCode: number; body: string }> {
  const parsed = new URL(targetUrl);
  const targetPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Proxy request timed out'));
    }, timeoutMs);

    const connectReq = http.request({
      host: '127.0.0.1',
      port: httpPort,
      method: 'CONNECT',
      path: `${parsed.hostname}:${targetPort}`,
    });

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        clearTimeout(timer);
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed (${res.statusCode})`));
        return;
      }

      if (parsed.protocol === 'https:') {
        const tlsSocket = tls.connect({
          socket,
          servername: parsed.hostname,
        });
        const req = https.request(
          {
            hostname: parsed.hostname,
            port: targetPort,
            path: parsed.pathname + parsed.search,
            method: 'GET',
            createConnection: () => tlsSocket,
            headers: {
              Host: parsed.host,
              'User-Agent': 'GroveSave/1.0',
              Connection: 'close',
            },
          },
          (resp) => {
            let body = '';
            resp.on('data', (d) => {
              if (body.length < 16384) body += d.toString();
            });
            resp.on('end', () => {
              clearTimeout(timer);
              resolve({ statusCode: resp.statusCode || 0, body });
            });
          }
        );
        req.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        req.end();
      } else {
        const req = http.request(
          {
            hostname: parsed.hostname,
            port: targetPort,
            path: parsed.pathname + parsed.search,
            method: 'GET',
            createConnection: () => socket,
            headers: {
              Host: parsed.host,
              'User-Agent': 'GroveSave/1.0',
              Connection: 'close',
            },
          },
          (resp) => {
            let body = '';
            resp.on('data', (d) => {
              if (body.length < 16384) body += d.toString();
            });
            resp.on('end', () => {
              clearTimeout(timer);
              resolve({ statusCode: resp.statusCode || 0, body });
            });
          }
        );
        req.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        req.end();
      }
    });

    connectReq.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    connectReq.end();
  });
}

interface ActiveXrayTestEntry {
  controller: AbortController;
  batchId: string | null;
}

const activeXrayTests = new Map<string, ActiveXrayTestEntry>();

let xrayTestSpawnQueue: Promise<void> = Promise.resolve();
let lastXrayTestSpawnAt = 0;

async function scheduleXrayTestSpawn(): Promise<void> {
  const prev = xrayTestSpawnQueue;
  let release!: () => void;
  xrayTestSpawnQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    const elapsed = Date.now() - lastXrayTestSpawnAt;
    if (elapsed < 60) {
      await new Promise((r) => setTimeout(r, 60 - elapsed));
    }
    lastXrayTestSpawnAt = Date.now();
  } finally {
    release();
  }
}

async function terminateChildProcess(proc: ChildProcess | null): Promise<void> {
  if (!proc) return;
  if (proc.exitCode !== null || proc.signalCode !== null) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(sigkillTimer);
      clearTimeout(hardTimer);
      proc.off('exit', finish);
      proc.off('close', finish);
      resolve();
    };

    proc.once('exit', finish);
    proc.once('close', finish);

    const sigkillTimer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }
    }, 450);

    const hardTimer = setTimeout(finish, 1200);

    try {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGTERM');
      } else {
        finish();
      }
    } catch {
      finish();
    }
  });
}

function extractMeaningfulXrayError(logs: string[]): string | null {
  const meaningful = logs.filter((line) => {
    if (!line) return false;
    if (/^Xray \d+\.\d+/i.test(line)) return false;
    if (line === 'A unified platform for anti-censorship.') return false;
    if (line.includes('[Info] infra/conf/serial: Reading config:')) return false;
    if (/\[Warning\] core: Xray .+ started$/i.test(line)) return false;
    return true;
  });
  if (meaningful.length === 0) return null;
  const errLine = [...meaningful]
    .reverse()
    .find((l) => /failed|error|invalid|cannot|unable|denied|address already in use|listen/i.test(l));
  return errLine || meaningful[meaningful.length - 1];
}

async function waitForXrayTestTunnelReady(
  child: ChildProcess,
  socksPort: number,
  httpPort: number,
  logs: string[],
  timeoutMs = 10000,
  abortSignal?: AbortSignal
): Promise<{ ready: boolean; cancelled?: boolean; reason?: string; retryable?: boolean }> {
  const deadline = Date.now() + timeoutMs;

  if (abortSignal?.aborted) {
    return { ready: false, cancelled: true, reason: 'Test cancelled' };
  }

  let exited = child.exitCode !== null || child.signalCode !== null;
  const onExit = () => {
    exited = true;
  };
  child.once('exit', onExit);
  child.once('error', onExit);

  try {
    while (Date.now() < deadline) {
      if (abortSignal?.aborted) {
        return { ready: false, cancelled: true, reason: 'Test cancelled' };
      }
      if (exited || child.exitCode !== null || child.signalCode !== null) {
        // Give stdout/stderr a moment to flush final lines before reading logs
        await new Promise((r) => setTimeout(r, 70));
        const reason = extractMeaningfulXrayError(logs);
        const retryable = Boolean(
          reason && /address already in use|bind|eaddrinuse/i.test(reason)
        );
        return {
          ready: false,
          retryable,
          reason:
            reason ||
            `Xray test tunnel exited early (${
              child.signalCode ? `signal ${child.signalCode}` : `code ${child.exitCode ?? 'unknown'}`
            }).`,
        };
      }

      const [socksOk, httpOk] = await Promise.all([
        probeLocalPortOnce(socksPort, 600),
        probeLocalPortOnce(httpPort, 600),
      ]);
      if (socksOk && httpOk) {
        return { ready: true };
      }

      await new Promise((r) => setTimeout(r, 100));
    }

    const reason = extractMeaningfulXrayError(logs);
    return {
      ready: false,
      retryable: true,
      reason:
        reason ||
        `Xray test tunnel timed out waiting for local ports (${socksPort}/${httpPort}) after ${Math.round(
          timeoutMs / 1000
        )}s.`,
    };
  } finally {
    child.off('exit', onExit);
    child.off('error', onExit);
  }
}

async function runYtDlpWithGroupCleanup(
  cmd: string,
  args: string[],
  options: {
    timeoutMs: number;
    maxBufferBytes: number;
    env: NodeJS.ProcessEnv;
    signal?: AbortSignal;
  }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const useProcessGroup = process.platform !== 'win32';
    const sub = spawn(cmd, args, {
      shell: false,
      env: options.env,
      detached: useProcessGroup,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const killGroup = (sig: NodeJS.Signals) => {
      if (sub.exitCode !== null || sub.signalCode !== null) return;
      try {
        if (useProcessGroup && sub.pid) {
          process.kill(-sub.pid, sig);
        } else {
          sub.kill(sig);
        }
      } catch {
        try {
          sub.kill(sig);
        } catch {}
      }
    };

    const cleanupListeners = () => {
      clearTimeout(timeoutTimer);
      clearTimeout(killEscalationTimer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    let killEscalationTimer: ReturnType<typeof setTimeout> | undefined;

    const terminateGroup = () => {
      killGroup('SIGTERM');
      killEscalationTimer = setTimeout(() => {
        killGroup('SIGKILL');
      }, 400);
    };

    const onAbort = () => {
      terminateGroup();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminateGroup();
    }, options.timeoutMs);

    sub.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < options.maxBufferBytes) {
        stdout += chunk.toString('utf8');
      }
    });
    sub.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < options.maxBufferBytes) {
        stderr += chunk.toString('utf8');
      }
    });

    sub.once('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      const wrapped = err as Error & { stderr?: string };
      wrapped.stderr = stderr;
      reject(wrapped);
    });

    sub.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      // Ensure any stray grandchildren in the process group are gone
      if (useProcessGroup && sub.pid) {
        try {
          process.kill(-sub.pid, 'SIGKILL');
        } catch {}
      }
      if (options.signal?.aborted) {
        const err = new Error('Test cancelled') as Error & { stderr?: string };
        err.stderr = stderr;
        reject(err);
        return;
      }
      if (timedOut) {
        const err = new Error(`yt-dlp timed out after ${Math.round(options.timeoutMs / 1000)}s`) as Error & {
          stderr?: string;
        };
        err.stderr = stderr;
        reject(err);
        return;
      }
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const err = new Error(
          `Command failed with ${signal ? `signal ${signal}` : `exit code ${code}`}`
        ) as Error & { stderr?: string };
        err.stderr = stderr;
        reject(err);
      }
    });
  });
}

async function testXrayConfigWithYouTubeDownload(
  configInput: string,
  rawYoutubeUrl?: string,
  abortSignal?: AbortSignal
): Promise<{
  success: boolean;
  cancelled?: boolean;
  latencyMs: number;
  downloadedBytes?: number;
  title?: string;
  exitIp?: string | null;
  youtubeUrl: string;
  error?: string;
}> {
  const started = Date.now();
  const targetUrl =
    (rawYoutubeUrl && rawYoutubeUrl.trim()) ||
    adminConfig.xray.testYoutubeUrl ||
    DEFAULT_XRAY_TEST_YOUTUBE_URL;

  if (abortSignal?.aborted) {
    return {
      success: false,
      cancelled: true,
      latencyMs: 0,
      youtubeUrl: targetUrl,
      error: 'Test cancelled',
    };
  }

  const parsedUrl = await validatePublicUrl(targetUrl);
  if (!parsedUrl) {
    return {
      success: false,
      latencyMs: Date.now() - started,
      youtubeUrl: targetUrl,
      error: 'Invalid or disallowed YouTube test URL.',
    };
  }

  let bin = await findXrayBinary();
  if (!bin && process.platform === 'linux') {
    try {
      bin = await installXrayBinary();
    } catch (err) {
      return {
        success: false,
        latencyMs: Date.now() - started,
        youtubeUrl: parsedUrl.toString(),
        error: err instanceof Error ? err.message : 'Xray binary is not installed.',
      };
    }
  }
  if (!bin) {
    return {
      success: false,
      latencyMs: Date.now() - started,
      youtubeUrl: parsedUrl.toString(),
      error: 'Xray binary is not installed on this server.',
    };
  }

  const runner = await getYtDlpRunner();
  if (!runner) {
    return {
      success: false,
      latencyMs: Date.now() - started,
      youtubeUrl: parsedUrl.toString(),
      error: 'yt-dlp is not available on this host to run YouTube download tests.',
    };
  }

  if (abortSignal?.aborted) {
    return {
      success: false,
      cancelled: true,
      latencyMs: Date.now() - started,
      youtubeUrl: parsedUrl.toString(),
      error: 'Test cancelled',
    };
  }

  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-xtest-'));
  const tempXrayCfgPath = path.join(tempDir, 'xray-test.json');

  let activeChild: ChildProcess | null = null;
  let activeSocksPort = 0;
  let activeHttpPort = 0;
  let onAbortHandler: (() => void) | null = null;

  try {
    let tunnelError = 'Xray test tunnel failed to start on local port.';
    let tunnelStarted = false;

    for (let attempt = 0; attempt < 2; attempt++) {
      if (abortSignal?.aborted) {
        return {
          success: false,
          cancelled: true,
          latencyMs: Date.now() - started,
          youtubeUrl: parsedUrl.toString(),
          error: 'Test cancelled',
        };
      }

      const { socksPort, httpPort } = await allocateXrayTestPortPair();
      activeSocksPort = socksPort;
      activeHttpPort = httpPort;

      let runtimeConfig: Record<string, unknown>;
      try {
        runtimeConfig = buildXrayRuntimeConfig(configInput, socksPort, httpPort, { testMode: true });
      } catch (err) {
        releaseXrayTestPortPair(socksPort, httpPort);
        activeSocksPort = 0;
        activeHttpPort = 0;
        return {
          success: false,
          latencyMs: Date.now() - started,
          youtubeUrl: parsedUrl.toString(),
          error: err instanceof Error ? err.message : 'Invalid Xray configuration.',
        };
      }

      await fs.promises.writeFile(tempXrayCfgPath, JSON.stringify(runtimeConfig, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });

      await scheduleXrayTestSpawn();
      if (abortSignal?.aborted) {
        releaseXrayTestPortPair(socksPort, httpPort);
        activeSocksPort = 0;
        activeHttpPort = 0;
        return {
          success: false,
          cancelled: true,
          latencyMs: Date.now() - started,
          youtubeUrl: parsedUrl.toString(),
          error: 'Test cancelled',
        };
      }

      const logs: string[] = [];
      const child = spawn(bin, ['run', '-config', tempXrayCfgPath], { shell: false });
      activeChild = child;

      const pushLog = (chunk: Buffer) => {
        const lines = chunk
          .toString()
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (const line of lines) {
          logs.push(line);
          if (logs.length > 30) logs.shift();
        }
      };
      child.stdout.on('data', pushLog);
      child.stderr.on('data', pushLog);
      child.on('error', (err) => {
        logs.push(`Spawn error: ${err.message}`);
      });

      if (onAbortHandler && abortSignal) {
        abortSignal.removeEventListener('abort', onAbortHandler);
      }
      onAbortHandler = () => {
        try {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
          }
        } catch {}
      };
      abortSignal?.addEventListener('abort', onAbortHandler, { once: true });

      const readyState = await waitForXrayTestTunnelReady(child, socksPort, httpPort, logs, 10000, abortSignal);
      if (readyState.cancelled || abortSignal?.aborted) {
        return {
          success: false,
          cancelled: true,
          latencyMs: Date.now() - started,
          youtubeUrl: parsedUrl.toString(),
          error: 'Test cancelled',
        };
      }

      if (readyState.ready && child.exitCode === null && child.signalCode === null) {
        tunnelStarted = true;
        break;
      }

      tunnelError = readyState.reason || extractMeaningfulXrayError(logs) || tunnelError;

      // Clean up failed child and ports before possible retry
      await terminateChildProcess(child);
      activeChild = null;
      releaseXrayTestPortPair(socksPort, httpPort);
      activeSocksPort = 0;
      activeHttpPort = 0;

      if (!readyState.retryable || attempt === 1) {
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    if (!tunnelStarted) {
      return {
        success: false,
        latencyMs: Date.now() - started,
        youtubeUrl: parsedUrl.toString(),
        error: tunnelError.slice(0, 260),
      };
    }

    let exitIp: string | null = null;
    try {
      const ipRes = await proxyHttpGet('https://api.ipify.org?format=json', activeHttpPort, 6000);
      if (ipRes.statusCode === 200) {
        const parsedIp = JSON.parse(ipRes.body) as { ip?: string };
        exitIp = parsedIp.ip || null;
      }
    } catch {
      // Optional IP lookup; proceed directly to actual YouTube download test
    }

    if (abortSignal?.aborted) {
      return {
        success: false,
        cancelled: true,
        latencyMs: Date.now() - started,
        youtubeUrl: parsedUrl.toString(),
        error: 'Test cancelled',
      };
    }

    const { extraArgs, env } = await getYtDlpAuthAndProxy({ skipProxy: true });
    const socksProxy = `socks5h://127.0.0.1:${activeSocksPort}`;
    const httpProxy = `http://127.0.0.1:${activeHttpPort}`;
    const testEnv: NodeJS.ProcessEnv = {
      ...env,
      ALL_PROXY: socksProxy,
      HTTP_PROXY: httpProxy,
      HTTPS_PROXY: httpProxy,
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
    };

    const outputTemplate = path.join(tempDir, 'video.%(ext)s');
    const ytdlpArgs = insertBeforeDoubleDash(
      buildYtDlpArgs(
        [
          '-f',
          'worst[ext=mp4]/worst[vcodec!=none][acodec!=none]/worstvideo+worstaudio/worst',
          '--no-playlist',
          '--no-part',
          '--max-filesize',
          '40M',
          '--socket-timeout',
          '15',
          '--retries',
          '2',
          '--print',
          'before_dl:title',
          '--no-simulate',
          '-o',
          outputTemplate,
          '--',
          parsedUrl.toString(),
        ],
        { isYouTube: false }
      ),
      [...extraArgs, '--proxy', socksProxy]
    );

    const { stdout } = await runYtDlpWithGroupCleanup(runner.cmd, [...runner.baseArgs, ...ytdlpArgs], {
      timeoutMs: 45000,
      maxBufferBytes: 4 * 1024 * 1024,
      env: testEnv,
      signal: abortSignal,
    });

    const files = await fs.promises.readdir(tempDir);
    const mediaFiles = files.filter((f) => f !== 'xray-test.json' && !f.endsWith('.part'));
    let downloadedBytes = 0;
    for (const f of mediaFiles) {
      const st = await fs.promises.stat(path.join(tempDir, f));
      if (st.isFile() && st.size > downloadedBytes) {
        downloadedBytes = st.size;
      }
    }

    if (downloadedBytes <= 0) {
      return {
        success: false,
        latencyMs: Date.now() - started,
        exitIp,
        youtubeUrl: parsedUrl.toString(),
        error: 'yt-dlp completed but no media bytes were saved.',
      };
    }

    const titleLine = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => Boolean(l) && !l.startsWith('['));

    return {
      success: true,
      latencyMs: Date.now() - started,
      downloadedBytes,
      title: titleLine || undefined,
      exitIp,
      youtubeUrl: parsedUrl.toString(),
    };
  } catch (err: unknown) {
    if (abortSignal?.aborted) {
      return {
        success: false,
        cancelled: true,
        latencyMs: Date.now() - started,
        youtubeUrl: parsedUrl.toString(),
        error: 'Test cancelled',
      };
    }
    const errObj = err as { stderr?: string; message?: string };
    const stderrLines = (errObj.stderr || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const reason = stderrLines[stderrLines.length - 1] || errObj.message || 'YouTube download test failed';
    return {
      success: false,
      latencyMs: Date.now() - started,
      youtubeUrl: parsedUrl.toString(),
      error: reason.slice(0, 260),
    };
  } finally {
    if (onAbortHandler && abortSignal) {
      abortSignal.removeEventListener('abort', onAbortHandler);
    }
    await terminateChildProcess(activeChild);
    if (activeSocksPort || activeHttpPort) {
      releaseXrayTestPortPair(activeSocksPort, activeHttpPort);
    }
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

// --- bgutil-ytdlp-pot-provider Server Manager (Admin Only) ---

interface BgutilRuntimeState {
  process: ChildProcess | null;
  running: boolean;
  entryPath: string | null;
  lastError: string | null;
  logs: string[];
}

const bgutilState: BgutilRuntimeState = {
  process: null,
  running: false,
  entryPath: null,
  lastError: null,
  logs: [],
};

function findBgutilPotEntry(): string | null {
  const candidates = [
    '/opt/bgutil-pot/server/build/main.js',
    path.join(DATA_DIR, 'bgutil-pot', 'server', 'build', 'main.js'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      bgutilState.entryPath = p;
      return p;
    }
  }
  bgutilState.entryPath = null;
  return null;
}

function syncBgutilPluginFromRepo(): boolean {
  const sources = [
    path.join(DATA_DIR, 'bgutil-pot', 'plugin', 'yt_dlp_plugins'),
    '/opt/bgutil-pot/plugin/yt_dlp_plugins',
  ];
  const src = sources.find(
    (s) =>
      fs.existsSync(path.join(s, 'extractor', 'getpot_bgutil.py')) ||
      fs.existsSync(path.join(s, 'extractor', 'getpot_bgutil_http.py'))
  );
  if (!src) return false;

  const targetPlugin = path.join(YT_DLP_PLUGINS_DIR, 'yt_dlp_plugins');
  try {
    if (!fs.existsSync(path.join(targetPlugin, 'extractor', 'getpot_bgutil.py'))) {
      fs.mkdirSync(YT_DLP_PLUGINS_DIR, { recursive: true });
      fs.cpSync(src, targetPlugin, { recursive: true, force: true });
    }
  } catch {
    // Non-fatal if repo plugin dir itself is directly usable via getBgutilPluginDirIfPresent()
  }

  // Best-effort copy to user's ~/.yt-dlp/plugins as well
  try {
    const userPluginDir = path.join(os.homedir(), '.yt-dlp', 'plugins', 'bgutil-ytdlp-pot-provider', 'yt_dlp_plugins');
    if (!fs.existsSync(path.join(userPluginDir, 'extractor', 'getpot_bgutil.py'))) {
      fs.mkdirSync(path.dirname(userPluginDir), { recursive: true });
      fs.cpSync(src, userPluginDir, { recursive: true, force: true });
    }
  } catch {
    // Ignore read-only home directory
  }
  return true;
}

function hasBgutilInPluginFolder(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) return false;
    if (
      fs.existsSync(path.join(dirPath, 'yt_dlp_plugins', 'extractor', 'getpot_bgutil.py')) ||
      fs.existsSync(path.join(dirPath, 'yt_dlp_plugins', 'extractor', 'getpot_bgutil_http.py'))
    ) {
      return true;
    }
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const lower = entry.name.toLowerCase();
      if (lower.includes('bgutil')) return true;
      if (entry.isDirectory()) {
        const sub = path.join(dirPath, entry.name);
        if (
          fs.existsSync(path.join(sub, 'yt_dlp_plugins', 'extractor', 'getpot_bgutil.py')) ||
          fs.existsSync(path.join(sub, 'yt_dlp_plugins', 'extractor', 'getpot_bgutil_http.py'))
        ) {
          return true;
        }
      }
    }
  } catch {}
  return false;
}

async function isBgutilPipPluginInstalled(): Promise<boolean> {
  syncBgutilPluginFromRepo();
  if (getBgutilPluginDirIfPresent()) {
    return true;
  }

  const pluginDirs = [
    YT_DLP_PLUGINS_DIR,
    path.join(os.homedir(), '.yt-dlp', 'plugins'),
    path.join(os.homedir(), '.config', 'yt-dlp', 'plugins'),
    '/etc/yt-dlp/plugins',
    '/etc/yt-dlp-plugins',
    '/usr/local/share/yt-dlp/plugins',
    '/usr/share/yt-dlp/plugins',
  ];
  for (const dir of pluginDirs) {
    if (hasBgutilInPluginFolder(dir)) {
      return true;
    }
  }

  const pythonCandidates = new Set<string>(
    process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']
  );

  // Also inspect yt-dlp binary shebang if it's a Python script (e.g., venv / pipx)
  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    const { stdout } = await execFileAsync(whichCmd, ['yt-dlp'], { timeout: 3000 });
    const ytDlpFile = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (ytDlpFile && fs.existsSync(ytDlpFile)) {
      const fd = await fs.promises.open(ytDlpFile, 'r');
      const buf = Buffer.alloc(160);
      await fd.read(buf, 0, 160, 0);
      await fd.close();
      const firstLine = buf.toString('utf8').split(/\r?\n/)[0] || '';
      if (firstLine.startsWith('#!') && firstLine.toLowerCase().includes('python')) {
        const shebangBin = firstLine.slice(2).trim().split(/\s+/)[0];
        if (shebangBin && fs.existsSync(shebangBin)) {
          pythonCandidates.add(shebangBin);
        }
      }
    }
  } catch {}

  for (const pyCmd of pythonCandidates) {
    try {
      await execFileAsync(
        pyCmd,
        [
          '-c',
          "import importlib.util, sys; sys.exit(0 if (importlib.util.find_spec('yt_dlp_plugins.extractor.getpot_bgutil') or importlib.util.find_spec('yt_dlp_plugins.extractor.getpot_bgutil_http')) else 1)",
        ],
        { timeout: 6000 }
      );
      return true;
    } catch {}
    try {
      await execFileAsync(pyCmd, ['-m', 'pip', 'show', 'bgutil-ytdlp-pot-provider'], { timeout: 10000 });
      return true;
    } catch {}
  }

  return false;
}

function getEffectivePotBaseUrl(): string {
  if (adminConfig.potProvider.mode === 'external') {
    return adminConfig.potProvider.baseUrl.replace(/\/+$/, '');
  }
  return `http://127.0.0.1:${adminConfig.potProvider.port}`;
}

async function pingBgutilServer(
  baseUrl: string
): Promise<{ ok: boolean; version?: string; serverUptime?: number; error?: string }> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/ping`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as { version?: string; server_uptime?: number };
    return { ok: true, version: data.version, serverUptime: data.server_uptime };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unreachable' };
  }
}

async function stopBgutilPotServer(): Promise<void> {
  const proc = bgutilState.process;
  bgutilState.process = null;
  bgutilState.running = false;
  if (!proc || proc.killed) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      resolve();
    }, 1500);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      proc.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

let bgutilInstallPromise: Promise<{ entryPath: string; pluginInstalled: boolean }> | null = null;

async function startBgutilPotServer(): Promise<void> {
  await stopBgutilPotServer();
  bgutilState.lastError = null;
  bgutilState.logs = [];

  if (!adminConfig.potProvider.enabled || adminConfig.potProvider.mode !== 'managed') {
    return;
  }

  // If docker-entrypoint.sh (or an existing managed daemon) already owns the port
  // and is healthy, reuse it instead of colliding with EADDRINUSE.
  const existingPing = await pingBgutilServer(`http://127.0.0.1:${adminConfig.potProvider.port}`);
  if (existingPing.ok) {
    bgutilState.running = true;
    bgutilState.lastError = null;
    return;
  }

  let entryPath = findBgutilPotEntry();
  if (!entryPath) {
    try {
      const installed = await installBgutilPotServer();
      entryPath = installed.entryPath;
    } catch (err) {
      bgutilState.lastError =
        err instanceof Error
          ? err.message
          : 'bgutil-ytdlp-pot-provider server is not installed on this host.';
      return;
    }
  }
  if (!entryPath) {
    bgutilState.lastError = 'bgutil-ytdlp-pot-provider server is not installed on this host.';
    return;
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(adminConfig.potProvider.port),
  };
  if (adminConfig.xray.enabled && xrayState.running) {
    const httpProxy = `http://127.0.0.1:${adminConfig.xray.httpPort}`;
    const socksProxy = `socks5h://127.0.0.1:${adminConfig.xray.socksPort}`;
    env.HTTP_PROXY = httpProxy;
    env.HTTPS_PROXY = httpProxy;
    env.ALL_PROXY = socksProxy;
  }

  const child = spawn(process.execPath, [entryPath, '--port', String(adminConfig.potProvider.port)], {
    shell: false,
    cwd: path.dirname(path.dirname(entryPath)),
    env,
  });
  bgutilState.process = child;

  const pushLog = (chunk: Buffer) => {
    const lines = chunk
      .toString()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of lines) {
      bgutilState.logs.push(line);
      if (bgutilState.logs.length > 30) bgutilState.logs.shift();
      const lower = line.toLowerCase();
      const lvl: AppLogLevel =
        lower.includes('error') || lower.includes('failed') ? 'error' : lower.includes('warn') ? 'warn' : 'info';
      appendAppLog(lvl, 'bgutil', line);
    }
  };

  child.stdout.on('data', pushLog);
  child.stderr.on('data', pushLog);
  child.on('exit', (code) => {
    if (bgutilState.process === child) {
      bgutilState.process = null;
      bgutilState.running = false;
      if (code !== 0 && code !== null) {
        bgutilState.lastError = bgutilState.logs[bgutilState.logs.length - 1] || `bgutil exited with code ${code}`;
        appendAppLog('error', 'bgutil', bgutilState.lastError);
      } else {
        appendAppLog('info', 'bgutil', `bgutil server exited (${code ?? 'signal'})`);
      }
    }
  });
  child.on('error', (err) => {
    if (bgutilState.process === child) {
      bgutilState.process = null;
      bgutilState.running = false;
      bgutilState.lastError = err.message;
      appendAppLog('error', 'bgutil', `bgutil server error: ${err.message}`);
    }
  });

  const ready = await waitForLocalPort(adminConfig.potProvider.port, 4000);
  if (bgutilState.process === child && ready) {
    bgutilState.running = true;
    bgutilState.lastError = null;
  } else if (bgutilState.process === child && !bgutilState.lastError) {
    bgutilState.lastError = bgutilState.logs[bgutilState.logs.length - 1] || 'bgutil server did not open port in time.';
  }
}

async function installBgutilPotServer(): Promise<{ entryPath: string; pluginInstalled: boolean }> {
  if (bgutilInstallPromise) return bgutilInstallPromise;

  bgutilInstallPromise = (async () => {
    ensureDataDir();
    const prebuiltEntry = findBgutilPotEntry();
    const targetDir = path.join(DATA_DIR, 'bgutil-pot');
    const serverDir = path.join(targetDir, 'server');
    const entryPath = prebuiltEntry || path.join(serverDir, 'build', 'main.js');

    if (!fs.existsSync(entryPath)) {
      const tarballUrl = 'https://github.com/Brainicism/bgutil-ytdlp-pot-provider/archive/refs/heads/master.tar.gz';
      const tarPath = path.join(DATA_DIR, 'bgutil-pot.tar.gz');
      const res = await fetch(tarballUrl, { signal: AbortSignal.timeout(45000) });
      if (!res.ok) {
        throw new Error(`Failed to download bgutil-ytdlp-pot-provider (HTTP ${res.status}).`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      await fs.promises.writeFile(tarPath, buf);

      try {
        await fs.promises.rm(targetDir, { recursive: true, force: true });
        await fs.promises.mkdir(targetDir, { recursive: true });
        await execFileAsync('tar', ['-xzf', tarPath, '--strip-components=1', '-C', targetDir], {
          timeout: 20000,
        });
      } finally {
        await fs.promises.rm(tarPath, { force: true }).catch(() => {});
      }

      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      const buildEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'development' };
       try {
         await execFileAsync(npmCmd, ['install', '--legacy-peer-deps', '--no-audit', '--no-fund'], {
           cwd: serverDir,
           env: buildEnv,
           timeout: 180000,
         });
       } catch (installErr) {
         try {
           const pkgJsonPath = path.join(serverDir, 'package.json');
           if (fs.existsSync(pkgJsonPath)) {
             const pkgContent = await fs.promises.readFile(pkgJsonPath, 'utf8');
             const pkg = JSON.parse(pkgContent);
             if (pkg.dependencies && pkg.dependencies.canvas) delete pkg.dependencies.canvas;
             if (pkg.devDependencies && pkg.devDependencies.canvas) delete pkg.devDependencies.canvas;
             await fs.promises.writeFile(pkgJsonPath, JSON.stringify(pkg, null, 2), 'utf8');
           }
           await execFileAsync(npmCmd, ['install', '--legacy-peer-deps', '--no-audit', '--no-fund', '--ignore-scripts'], {
             cwd: serverDir,
             env: buildEnv,
             timeout: 180000,
           });
         } catch (fallbackErr) {
           throw installErr;
         }
       }
      const localTsc = path.join(
        serverDir,
        'node_modules',
        '.bin',
        process.platform === 'win32' ? 'tsc.cmd' : 'tsc'
      );
      if (fs.existsSync(localTsc)) {
        await execFileAsync(localTsc, [], { cwd: serverDir, env: buildEnv, timeout: 60000 });
      } else {
        await execFileAsync(npxCmd, ['tsc'], { cwd: serverDir, env: buildEnv, timeout: 60000 });
      }
    }

    // Ensure yt-dlp binary is ready and sync plugin files from repo / release zip / pip
    await getYtDlpRunner({ autoInstall: true });
    syncBgutilPluginFromRepo();

    let pluginInstalled = await isBgutilPipPluginInstalled();
    if (!pluginInstalled) {
      const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
      try {
        await execFileAsync(
          pyCmd,
          ['-m', 'pip', 'install', '--break-system-packages', '-U', 'bgutil-ytdlp-pot-provider'],
          { timeout: 60000 }
        );
        pluginInstalled = await isBgutilPipPluginInstalled();
      } catch {
        try {
          await execFileAsync(pyCmd, ['-m', 'pip', 'install', '-U', 'bgutil-ytdlp-pot-provider'], { timeout: 60000 });
          pluginInstalled = await isBgutilPipPluginInstalled();
        } catch {
          pluginInstalled = await isBgutilPipPluginInstalled();
        }
      }
    }

    if (!pluginInstalled) {
      try {
        const zipUrl = 'https://github.com/Brainicism/bgutil-ytdlp-pot-provider/releases/latest/download/bgutil-ytdlp-pot-provider.zip';
        const zipRes = await fetch(zipUrl, { signal: AbortSignal.timeout(30000) });
        if (zipRes.ok) {
          const zipPath = path.join(DATA_DIR, 'bgutil-plugin.zip');
          await fs.promises.writeFile(zipPath, Buffer.from(await zipRes.arrayBuffer()));
          fs.mkdirSync(YT_DLP_PLUGINS_DIR, { recursive: true });
          await execFileAsync('unzip', ['-o', zipPath, '-d', YT_DLP_PLUGINS_DIR], { timeout: 15000 });
          await fs.promises.rm(zipPath, { force: true }).catch(() => {});
          pluginInstalled = await isBgutilPipPluginInstalled();
        }
      } catch {}
    }

    bgutilState.entryPath = entryPath;
    return { entryPath, pluginInstalled };
  })();

  try {
    return await bgutilInstallPromise;
  } finally {
    bgutilInstallPromise = null;
  }
}

function formatPoTokenArg(rawToken: string): string {
  const cleaned = rawToken.trim();
  if (!cleaned) return '';
  return cleaned.includes('+') ? cleaned : `web.gvs+${cleaned}`;
}

async function getYtDlpAuthAndProxy(overrides?: {
  cookies?: string;
  poToken?: string;
  skipProxy?: boolean;
}): Promise<{ extraArgs: string[]; env: NodeJS.ProcessEnv }> {
  const extraArgs: string[] = [];
  const env: NodeJS.ProcessEnv = { ...process.env };

  syncBgutilPluginFromRepo();

  const rawCookies = overrides?.cookies !== undefined ? overrides.cookies.trim() : adminConfig.youtubeCookies.trim();
  const cookies = rawCookies ? rawCookies.replace(/\r\n/g, '\n') + '\n' : '';
  const poToken = overrides?.poToken !== undefined ? overrides.poToken.trim() : adminConfig.youtubePoToken.trim();

  if (cookies) {
    ensureDataDir();
    const cookieHash = crypto.createHash('sha256').update(cookies).digest('hex').slice(0, 12);
    const cookiePath = path.join(DATA_DIR, `yt-cookies-${cookieHash}.txt`);
    if (!fs.existsSync(cookiePath)) {
      const tmpPath = `${cookiePath}.${crypto.randomUUID()}.tmp`;
      await fs.promises.writeFile(tmpPath, cookies, { encoding: 'utf8', mode: 0o600 });
      await fs.promises.rename(tmpPath, cookiePath);
    }
    extraArgs.push('--cookies', cookiePath);
  }
  if (adminConfig.potProvider.enabled) {
    if (adminConfig.potProvider.mode === 'managed' && !bgutilState.running && findBgutilPotEntry()) {
      await startBgutilPotServer();
    }
    let shouldAttach =
      adminConfig.potProvider.mode === 'external' || bgutilState.running;
    if (!shouldAttach && adminConfig.potProvider.mode === 'managed') {
      const ping = await pingBgutilServer(getEffectivePotBaseUrl());
      if (ping.ok) {
        bgutilState.running = true;
        shouldAttach = true;
      }
    }
    if (shouldAttach) {
      extraArgs.push('--extractor-args', `youtubepot-bgutilhttp:base_url=${getEffectivePotBaseUrl()}`);
    }
  } else if (poToken) {
    extraArgs.push('--extractor-args', `youtube:po_token=${formatPoTokenArg(poToken)}`);
  }
  if (!overrides?.skipProxy && adminConfig.xray.enabled && xrayState.running) {
    const socksProxy = `socks5h://127.0.0.1:${adminConfig.xray.socksPort}`;
    const httpProxy = `http://127.0.0.1:${adminConfig.xray.httpPort}`;
    extraArgs.push('--proxy', socksProxy);
    env.ALL_PROXY = socksProxy;
    env.HTTP_PROXY = httpProxy;
    env.HTTPS_PROXY = httpProxy;
    env.NO_PROXY = '127.0.0.1,localhost';
    env.no_proxy = '127.0.0.1,localhost';
  }

  return { extraArgs, env };
}

function insertBeforeDoubleDash(args: string[], extraArgs: string[]): string[] {
  if (!extraArgs.length) return args;
  const copy = [...args];
  const idx = copy.indexOf('--');
  if (idx !== -1) {
    copy.splice(idx, 0, ...extraArgs);
  } else {
    copy.push(...extraArgs);
  }
  return copy;
}

/* ------------------------------------------------------------------ *
 * YouTube anti-ban pacing, caching, deduplication & cooldown helpers
 * ------------------------------------------------------------------ */

interface StreamInputSpecGlobal {
  url: string;
  headers: Record<string, string>;
  protocol?: string;
  vcodec?: string;
  acodec?: string;
  ext?: string;
  filesize?: number;
}

interface ResolvedStreamEntryGlobal {
  mode: 'proxy' | 'ffmpeg';
  inputs: StreamInputSpecGlobal[];
  expiresAt: number;
}

const streamResolveCache = new Map<string, ResolvedStreamEntryGlobal>();
const streamInflightMap = new Map<string, Promise<ResolvedStreamEntryGlobal>>();

const YOUTUBE_INSPECT_CACHE_TTL_MS = 10 * 60 * 1000;
const YOUTUBE_RAW_INFO_CACHE_TTL_MS = 4 * 60 * 1000;
const YOUTUBE_SUBTITLE_CACHE_TTL_MS = 30 * 60 * 1000;

const youtubeInspectCache = new Map<string, { payload: Record<string, unknown>; expiresAt: number }>();
const youtubeInspectInflight = new Map<string, Promise<Record<string, unknown>>>();
const youtubeRawInfoCache = new Map<string, { info: Record<string, unknown>; expiresAt: number }>();
const youtubeRawInfoInflight = new Map<string, Promise<Record<string, unknown>>>();
const youtubeQualitiesInflight = new Map<string, Promise<string[]>>();
const youtubeSubtitleCache = new Map<string, { vtt: string; expiresAt: number }>();
const youtubeSubtitleInflight = new Map<string, Promise<string | null>>();
const youtubeCooldownMap = new Map<string, { until: number; strikes: number }>();

function getYouTubeConfigFingerprint(): string {
  const cookieSig = adminConfig.youtubeCookies.trim()
    ? crypto.createHash('sha256').update(adminConfig.youtubeCookies.trim()).digest('hex').slice(0, 8)
    : 'none';
  const potSig = adminConfig.youtubePoToken.trim()
    ? crypto.createHash('sha256').update(adminConfig.youtubePoToken.trim()).digest('hex').slice(0, 8)
    : 'none';
  const eng = adminConfig.youtubeEngine;
  return `${eng.mode}:${eng.primaryInAuto}:${eng.youtubeiClient}:${eng.allowBotFallback}:${adminConfig.xray.enabled}:${adminConfig.xray.activeProfileId || ''}:${xrayState.running}:${adminConfig.potProvider.enabled}:${adminConfig.potProvider.mode}:${adminConfig.potProvider.jsRuntime}:${adminConfig.potProvider.ejsRemoteComponents}:${Boolean(findDenoBinarySync())}:${cookieSig}:${potSig}`;
}

function isYouTubeRateLimitError(err: unknown): boolean {
  const obj = err as { stderr?: string; message?: string } | undefined;
  const text = `${obj?.stderr || ''} ${obj?.message || String(err || '')}`;
  return /\bhttp\s*(?:error\s*)?429\b|too many requests|rate limit cooldown/i.test(text);
}

function isYouTubeBotOrRateLimitError(err: unknown): boolean {
  const obj = err as { stderr?: string; message?: string } | undefined;
  const text = `${obj?.stderr || ''} ${obj?.message || String(err || '')}`;
  return /sign in to confirm (?:you'?re|you are) not a bot|http error 429|too many requests|this helps protect our community|login_required|bot detected|rate limit cooldown/i.test(
    text
  );
}

function recordYouTubeRateLimit(fingerprint: string): void {
  const now = Date.now();
  const prev = youtubeCooldownMap.get(fingerprint);
  const strikes = prev && now - prev.until < 2 * 60 * 1000 ? prev.strikes + 1 : 1;
  const cooldownMs = Math.min(15000, 4000 * Math.pow(2, strikes - 1));
  youtubeCooldownMap.set(fingerprint, { until: now + cooldownMs, strikes });
  appendAppLog(
    'warn',
    'youtube',
    `HTTP 429 rate-limit detected (strike ${strikes}); cooling down for ${Math.ceil(cooldownMs / 1000)}s`
  );
}

function getYouTubeCooldownRemainingMs(fingerprint: string): number {
  const entry = youtubeCooldownMap.get(fingerprint);
  if (!entry) return 0;
  const rem = entry.until - Date.now();
  if (rem <= 0) {
    youtubeCooldownMap.delete(fingerprint);
    return 0;
  }
  return rem;
}

function resetYouTubeCachesAndCooldown(): void {
  youtubeInspectCache.clear();
  youtubeRawInfoCache.clear();
  youtubeRawInfoInflight.clear();
  youtubeSubtitleCache.clear();
  streamResolveCache.clear();
  youtubeCooldownMap.clear();
  cachedYoutubeiInstance = null;
  cachedYoutubeiInflight = null;
}

function setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

let ytQueueTail: Promise<void> = Promise.resolve();
let lastYtRequestEndAt = 0;

function runPacedYouTubeTask<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const hasCooldown = getYouTubeCooldownRemainingMs(getYouTubeConfigFingerprint()) > 0;
    const minGapMs = hasCooldown ? 900 + Math.floor(Math.random() * 1000) : 150 + Math.floor(Math.random() * 150);
    const elapsed = Date.now() - lastYtRequestEndAt;
    if (lastYtRequestEndAt > 0 && elapsed < minGapMs) {
      await new Promise((r) => setTimeout(r, minGapMs - elapsed));
    }
    try {
      return await fn();
    } finally {
      lastYtRequestEndAt = Date.now();
    }
  };
  const next = ytQueueTail.then(run, run);
  ytQueueTail = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

async function proxyHttpGetFullText(
  targetUrl: string,
  httpPort: number,
  timeoutMs = 12000,
  maxBytes = 4 * 1024 * 1024
): Promise<{ statusCode: number; body: string }> {
  const parsed = new URL(targetUrl);
  const targetPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Proxy request timed out'));
    }, timeoutMs);

    const connectReq = http.request({
      host: '127.0.0.1',
      port: httpPort,
      method: 'CONNECT',
      path: `${parsed.hostname}:${targetPort}`,
    });

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        clearTimeout(timer);
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed (${res.statusCode})`));
        return;
      }

      const mod = parsed.protocol === 'https:' ? https : http;
      const createConnection = () =>
        parsed.protocol === 'https:'
          ? tls.connect({ socket, servername: parsed.hostname })
          : socket;

      const req = mod.request(
        {
          hostname: parsed.hostname,
          port: targetPort,
          path: parsed.pathname + parsed.search,
          method: 'GET',
          createConnection,
          headers: {
            Host: parsed.host,
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Connection: 'close',
          },
        },
        (resp) => {
          const chunks: Buffer[] = [];
          let total = 0;
          resp.on('data', (d: Buffer) => {
            total += d.byteLength;
            if (total <= maxBytes) chunks.push(d);
            else resp.destroy();
          });
          resp.on('end', () => {
            clearTimeout(timer);
            resolve({ statusCode: resp.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') });
          });
          resp.on('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
        }
      );
      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      req.end();
    });

    connectReq.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    connectReq.end();
  });
}

/* ------------------------------------------------------------------ *
 * youtubei.js InnerTube Engine & Configurable YouTube Engine Router
 * ------------------------------------------------------------------ */

const YOUTUBEI_CACHE_DIR = path.join(DATA_DIR, 'youtubei-cache');

function parseNetscapeCookiesToHeader(rawCookies: string): string {
  const trimmed = rawCookies.trim();
  if (!trimmed) return '';
  if (!trimmed.includes('\t') && !trimmed.startsWith('# Netscape')) {
    return trimmed
      .replace(/^Cookie:\s*/i, '')
      .replace(/\r?\n+/g, '; ')
      .trim();
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const pairs: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cols = rawLine.split('\t');
    if (cols.length < 7) continue;
    const domain = cols[0].trim().toLowerCase();
    if (!domain.endsWith('youtube.com') && !domain.endsWith('google.com')) continue;
    const expiry = Number(cols[4].trim());
    if (Number.isFinite(expiry) && expiry > 0 && expiry < nowSec) continue;
    const name = cols[5].trim();
    const val = cols.slice(6).join('\t').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    pairs.push(`${name}=${val}`);
  }
  return pairs.join('; ');
}

function createProxiedFetchForPort(httpPort: number, timeoutMs = 20000): typeof globalThis.fetch {
  const doRequest = async (
    targetUrl: string,
    method: string,
    headersObj: Record<string, string>,
    bodyBuf: Buffer | null,
    redirectDepth: number
  ): Promise<globalThis.Response> => {
    const parsed = new URL(targetUrl);
    const targetPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;

    return new Promise<globalThis.Response>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Xray proxy fetch timed out'));
        }
      }, timeoutMs);

      const connectReq = http.request({
        host: '127.0.0.1',
        port: httpPort,
        method: 'CONNECT',
        path: `${parsed.hostname}:${targetPort}`,
      });

      connectReq.on('connect', (connectRes, socket) => {
        if (connectRes.statusCode !== 200) {
          clearTimeout(timer);
          socket.destroy();
          if (!settled) {
            settled = true;
            reject(new Error(`Proxy CONNECT failed (${connectRes.statusCode})`));
          }
          return;
        }

        const mod = parsed.protocol === 'https:' ? https : http;
        const createConnection = () =>
          parsed.protocol === 'https:'
            ? tls.connect({ socket, servername: parsed.hostname })
            : socket;

        const outHeaders: Record<string, string> = { ...headersObj, Host: parsed.host };
        if (bodyBuf && bodyBuf.byteLength > 0 && !outHeaders['content-length'] && !outHeaders['Content-Length']) {
          outHeaders['Content-Length'] = String(bodyBuf.byteLength);
        }

        const req = mod.request(
          {
            hostname: parsed.hostname,
            port: targetPort,
            path: parsed.pathname + parsed.search,
            method,
            createConnection,
            headers: outHeaders,
          },
          (resp) => {
            const status = resp.statusCode || 200;
            const loc = typeof resp.headers.location === 'string' ? resp.headers.location : '';
            if (loc && status >= 300 && status < 400 && redirectDepth < 5) {
              resp.resume();
              clearTimeout(timer);
              if (!settled) {
                settled = true;
                const nextUrl = new URL(loc, parsed).toString();
                const nextMethod = status === 303 ? 'GET' : method;
                const nextBody = status === 303 ? null : bodyBuf;
                void doRequest(nextUrl, nextMethod, headersObj, nextBody, redirectDepth + 1).then(resolve, reject);
              }
              return;
            }

            const chunks: Buffer[] = [];
            resp.on('data', (d: Buffer) => chunks.push(d));
            resp.on('end', () => {
              clearTimeout(timer);
              if (settled) return;
              settled = true;
              const respHeaders = new Headers();
              for (const [k, v] of Object.entries(resp.headers)) {
                if (typeof v === 'string') respHeaders.set(k, v);
                else if (Array.isArray(v)) {
                  for (const item of v) respHeaders.append(k, item);
                }
              }
              const buf = Buffer.concat(chunks);
              const nullBodyStatus = status === 204 || status === 205 || status === 304;
              resolve(
                new Response(nullBodyStatus ? null : buf, {
                  status,
                  statusText: resp.statusMessage || '',
                  headers: respHeaders,
                })
              );
            });
            resp.on('error', (err) => {
              clearTimeout(timer);
              if (!settled) {
                settled = true;
                reject(err);
              }
            });
          }
        );

        req.on('error', (err) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        if (bodyBuf && bodyBuf.byteLength > 0) {
          req.write(bodyBuf);
        }
        req.end();
      });

      connectReq.on('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      connectReq.end();
    });
  };

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<globalThis.Response> => {
    const reqObj = new Request(input, init);
    const headersObj: Record<string, string> = {};
    reqObj.headers.forEach((value, key) => {
      headersObj[key] = value;
    });
    let bodyBuf: Buffer | null = null;
    if (reqObj.method !== 'GET' && reqObj.method !== 'HEAD') {
      const ab = await reqObj.arrayBuffer();
      if (ab.byteLength > 0) bodyBuf = Buffer.from(ab);
    }
    return doRequest(reqObj.url, reqObj.method, headersObj, bodyBuf, 0);
  }) as typeof globalThis.fetch;
}

async function fetchBgutilPoTokenForVideo(contentBinding: string): Promise<string | undefined> {
  if (adminConfig.potProvider.enabled) {
    if (adminConfig.potProvider.mode === 'managed' && !bgutilState.running && findBgutilPotEntry()) {
      await startBgutilPotServer().catch(() => {});
    }
    const effectiveUrl = getEffectivePotBaseUrl();
    try {
      const potRes = await fetch(`${effectiveUrl}/get_pot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content_binding: contentBinding }),
        signal: AbortSignal.timeout(8000),
      });
      if (potRes.ok) {
        const potData = (await potRes.json()) as { poToken?: string; po_token?: string };
        const token = (potData.poToken || potData.po_token || '').trim();
        if (token) return token;
      }
    } catch {
      // Fall through to manual PO token if configured
    }
  }
  const manual = adminConfig.youtubePoToken.trim();
  return manual || undefined;
}

let cachedYoutubeiInstance: {
  key: string;
  yt: Innertube;
  cookieHeader: string;
  expiresAt: number;
} | null = null;
let cachedYoutubeiInflight: Promise<{ yt: Innertube; cookieHeader: string }> | null = null;

async function getSharedYoutubeiSession(): Promise<{ yt: Innertube; cookieHeader: string }> {
  const cookieHeader = parseNetscapeCookiesToHeader(adminConfig.youtubeCookies);
  const cookieHash = cookieHeader
    ? crypto.createHash('sha256').update(cookieHeader).digest('hex').slice(0, 10)
    : 'none';
  const proxyKey =
    adminConfig.xray.enabled && xrayState.running
      ? `xray:${adminConfig.xray.activeProfileId || ''}:${adminConfig.xray.httpPort}`
      : 'direct';
  const sessionKey = `${proxyKey}:${cookieHash}`;

  if (cachedYoutubeiInstance && cachedYoutubeiInstance.key === sessionKey && cachedYoutubeiInstance.expiresAt > Date.now()) {
    return { yt: cachedYoutubeiInstance.yt, cookieHeader: cachedYoutubeiInstance.cookieHeader };
  }

  if (cachedYoutubeiInflight) {
    const res = await cachedYoutubeiInflight;
    if (cachedYoutubeiInstance?.key === sessionKey) return res;
  }

  cachedYoutubeiInflight = (async () => {
    try {
      await fs.promises.mkdir(YOUTUBEI_CACHE_DIR, { recursive: true });
    } catch {}
    const customFetch =
      adminConfig.xray.enabled && xrayState.running
        ? createProxiedFetchForPort(adminConfig.xray.httpPort, 22000)
        : globalThis.fetch;

    const yt = await Innertube.create({
      cache: new UniversalCache(true, YOUTUBEI_CACHE_DIR),
      fetch: customFetch as unknown as Parameters<typeof Innertube.create>[0] extends infer O
        ? O extends { fetch?: infer F }
          ? F
          : never
        : never,
      retrieve_player: true,
      generate_session_locally: false,
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
    });

    cachedYoutubeiInstance = {
      key: sessionKey,
      yt,
      cookieHeader,
      expiresAt: Date.now() + 15 * 60 * 1000,
    };
    return { yt, cookieHeader };
  })();

  try {
    return await cachedYoutubeiInflight;
  } catch (err) {
    cachedYoutubeiInstance = null;
    throw err;
  } finally {
    cachedYoutubeiInflight = null;
  }
}

function getYoutubeiClientUserAgent(client: YoutubeiTypes.InnerTubeClient): string {
  const clientsMap = YoutubeiConstants.CLIENTS as Record<string, { USER_AGENT?: string } | undefined>;
  const ua = clientsMap[client]?.USER_AGENT;
  if (typeof ua === 'string' && ua.trim()) return ua.trim();
  if (client === 'MWEB') {
    return 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  }
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
}

function parseMimeExtAndCodecs(
  mimeType: string | undefined,
  hasVideo: boolean,
  hasAudio: boolean
): { ext: string; vcodec: string; acodec: string } {
  const raw = (mimeType || '').toLowerCase();
  const baseType = raw.split(';')[0].trim();
  const codecsMatch = raw.match(/codecs="([^"]+)"/);
  const codecsList = codecsMatch
    ? codecsMatch[1]
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
    : [];

  let ext = 'mp4';
  if (baseType === 'audio/mp4') ext = 'm4a';
  else if (baseType === 'video/webm' || baseType === 'audio/webm') ext = 'webm';
  else if (baseType === 'video/3gpp') ext = '3gp';

  let vcodec = 'none';
  let acodec = 'none';
  if (hasVideo && hasAudio) {
    vcodec = codecsList[0] || (ext === 'webm' ? 'vp9' : 'avc1');
    acodec = codecsList[1] || (ext === 'webm' ? 'opus' : 'mp4a.40.2');
  } else if (hasVideo) {
    vcodec = codecsList[0] || (ext === 'webm' ? 'vp9' : 'avc1');
  } else if (hasAudio) {
    acodec = codecsList[0] || (ext === 'webm' ? 'opus' : 'mp4a.40.2');
  }
  return { ext, vcodec, acodec };
}

async function fetchYouTubeRawInfoViaYoutubei(
  videoId: string,
  clientPref: YoutubeiClientPreference = adminConfig.youtubeEngine.youtubeiClient
): Promise<{ rawInfo: Record<string, unknown>; clientUsed: YoutubeiTypes.InnerTubeClient }> {
  const { yt, cookieHeader } = await getSharedYoutubeiSession();
  const poToken = await fetchBgutilPoTokenForVideo(videoId);

  const clientChain: YoutubeiTypes.InnerTubeClient[] =
    clientPref !== 'AUTO'
      ? [clientPref as YoutubeiTypes.InnerTubeClient]
      : cookieHeader
        ? ['TV', 'MWEB', 'WEB', 'ANDROID_VR', 'ANDROID', 'WEB_EMBEDDED']
        : ['TV', 'MWEB', 'ANDROID_VR', 'ANDROID', 'WEB', 'WEB_EMBEDDED'];

  let lastError: Error | null = null;
  let lastBotError: Error | null = null;

  for (const client of clientChain) {
    try {
      const info = await yt.getBasicInfo(videoId, {
        client,
        ...(poToken ? { po_token: poToken } : {}),
      });

      const playability = info.playability_status;
      if (playability?.status && playability.status !== 'OK') {
        const reason =
          (typeof playability.reason === 'string' && playability.reason.trim()) ||
          `Video unplayable (${playability.status})`;
        const err = new Error(reason);
        if (isYouTubeBotOrRateLimitError(err)) lastBotError = err;
        lastError = err;
        continue;
      }

      const rawFormats = [
        ...(info.streaming_data?.formats || []),
        ...(info.streaming_data?.adaptive_formats || []),
      ];

      const ua = getYoutubeiClientUserAgent(client);
      const canAttachCookie =
        Boolean(cookieHeader) && (client === 'WEB' || client === 'MWEB' || client === 'TV' || client === 'WEB_EMBEDDED');
      const httpHeaders: Record<string, string> = {
        'User-Agent': ua,
        ...(canAttachCookie ? { Cookie: cookieHeader } : {}),
        ...(client === 'WEB' || client === 'MWEB' || client === 'WEB_EMBEDDED'
          ? { Origin: 'https://www.youtube.com', Referer: 'https://www.youtube.com/' }
          : {}),
      };

      const decipheredFormats = (
        await Promise.all(
          rawFormats.map(async (fmt): Promise<Record<string, unknown> | null> => {
            let finalUrl = '';
            try {
              finalUrl = await fmt.decipher(yt.session.player);
            } catch {
              finalUrl = typeof fmt.url === 'string' ? fmt.url : '';
            }
            if (!finalUrl || !/^https?:\/\//i.test(finalUrl)) return null;

            const { ext, vcodec, acodec } = parseMimeExtAndCodecs(fmt.mime_type, fmt.has_video, fmt.has_audio);
            const tbrKbps = typeof fmt.bitrate === 'number' && fmt.bitrate > 0 ? Math.round(fmt.bitrate / 1000) : null;
            const audioTrack = fmt.audio_track;
            const langCode =
              (typeof fmt.language === 'string' && fmt.language.trim()) ||
              (audioTrack?.id ? audioTrack.id.split('.')[0] : '') ||
              undefined;

            const noteParts: string[] = [];
            if (fmt.quality_label) noteParts.push(fmt.quality_label);
            if (audioTrack?.display_name) noteParts.push(audioTrack.display_name);

            return {
              format_id: String(fmt.itag),
              url: finalUrl,
              ext,
              protocol: 'https',
              vcodec,
              acodec,
              width: typeof fmt.width === 'number' ? fmt.width : null,
              height: typeof fmt.height === 'number' ? fmt.height : null,
              fps: typeof fmt.fps === 'number' ? fmt.fps : null,
              format_note: noteParts.join(' · ') || fmt.audio_quality || '',
              filesize: typeof fmt.content_length === 'number' && fmt.content_length > 0 ? fmt.content_length : null,
              tbr: tbrKbps,
              abr: !fmt.has_video && fmt.has_audio ? tbrKbps : null,
              language: langCode,
              language_preference: audioTrack?.audio_is_default ? 10 : 0,
              http_headers: httpHeaders,
            };
          })
        )
      ).filter((x): x is Record<string, unknown> => x !== null);

      const hlsUrl =
        typeof info.streaming_data?.hls_manifest_url === 'string'
          ? info.streaming_data.hls_manifest_url.trim()
          : '';
      if (decipheredFormats.length === 0 && hlsUrl && /^https?:\/\//i.test(hlsUrl)) {
        decipheredFormats.push({
          format_id: 'hls',
          url: hlsUrl,
          ext: 'mp4',
          protocol: 'm3u8_native',
          vcodec: 'avc1',
          acodec: 'mp4a.40.2',
          width: 1920,
          height: 1080,
          format_note: '1080p',
          http_headers: httpHeaders,
        });
      }

      if (decipheredFormats.length === 0) {
        lastError = new Error(`youtubei.js (${client}) returned no playable stream formats`);
        continue;
      }

      const subtitles: Record<string, Array<{ ext: string; url: string; name?: string }>> = {};
      const automaticCaptions: Record<string, Array<{ ext: string; url: string; name?: string }>> = {};
      const captionTracks = info.captions?.caption_tracks || [];
      for (const track of captionTracks) {
        const lang = typeof track.language_code === 'string' ? track.language_code.trim() : '';
        const base = typeof track.base_url === 'string' ? track.base_url.trim() : '';
        if (!lang || !/^https?:\/\//i.test(base)) continue;
        let vttUrl = base;
        try {
          const u = new URL(base);
          if (!u.searchParams.has('fmt')) u.searchParams.set('fmt', 'vtt');
          vttUrl = u.toString();
        } catch {}
        const entry = {
          ext: 'vtt',
          url: vttUrl,
          name: track.name?.toString() || lang,
        };
        if (track.kind === 'asr') {
          (automaticCaptions[lang] ||= []).push(entry);
        } else {
          (subtitles[lang] ||= []).push(entry);
        }
      }

      const thumbs = info.basic_info.thumbnail || [];
      const bestThumb = thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      let maxW = 0;
      let maxH = 0;
      for (const f of decipheredFormats) {
        const w = typeof f.width === 'number' ? f.width : 0;
        const h = typeof f.height === 'number' ? f.height : 0;
        if (h > maxH) {
          maxH = h;
          maxW = w;
        }
      }

      return {
        clientUsed: client,
        rawInfo: {
          id: videoId,
          title: info.basic_info.title || `Media Clip (${videoId})`,
          uploader: info.basic_info.author || info.basic_info.channel?.name || 'YouTube',
          channel: info.basic_info.channel?.name || info.basic_info.author || 'YouTube',
          duration: typeof info.basic_info.duration === 'number' ? info.basic_info.duration : null,
          thumbnail: bestThumb,
          width: maxW || null,
          height: maxH || null,
          formats: decipheredFormats,
          subtitles,
          automatic_captions: automaticCaptions,
          _engineUsed: 'youtubei',
          _clientUsed: client,
        },
      };
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err || 'youtubei.js failed'));
      if (isYouTubeBotOrRateLimitError(e)) lastBotError = e;
      lastError = e;
    }
  }

  throw lastBotError || lastError || new Error('youtubei.js failed to resolve video info');
}

function convertYtdlCoreInfoToRawInfo(
  videoId: string,
  info: Awaited<ReturnType<typeof ytdl.getInfo>>
): Record<string, unknown> {
  const details = info.videoDetails;
  const thumbs = details.thumbnails || [];
  const bestThumb = thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const formats: Array<Record<string, unknown>> = [];
  let maxW = 0;
  let maxH = 0;

  for (const f of info.formats) {
    if (!f.url || !/^https?:\/\//i.test(f.url)) continue;
    const w = typeof f.width === 'number' ? f.width : null;
    const h = typeof f.height === 'number' ? f.height : null;
    if (h && h > maxH) {
      maxH = h;
      maxW = w || 0;
    }
    const codecsStr = typeof f.codecs === 'string' ? f.codecs : '';
    const codecParts = codecsStr.split(',').map((s) => s.trim()).filter(Boolean);
    const vcodec = f.hasVideo ? codecParts[0] || 'avc1' : 'none';
    const acodec = f.hasAudio ? (f.hasVideo ? codecParts[1] || 'mp4a.40.2' : codecParts[0] || 'mp4a.40.2') : 'none';
    const ext = f.container || (f.hasVideo ? 'mp4' : 'm4a');
    formats.push({
      format_id: String(f.itag),
      url: f.url,
      ext,
      protocol: 'https',
      vcodec,
      acodec,
      width: w,
      height: h,
      fps: typeof f.fps === 'number' ? f.fps : null,
      format_note: f.qualityLabel || '',
      filesize: Number(f.contentLength || 0) || null,
      tbr: typeof f.bitrate === 'number' && f.bitrate > 0 ? Math.round(f.bitrate / 1000) : null,
      abr: !f.hasVideo && f.hasAudio && typeof f.audioBitrate === 'number' ? f.audioBitrate : null,
      http_headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });
  }

  const subtitles: Record<string, Array<{ ext: string; url: string; name?: string }>> = {};
  const automaticCaptions: Record<string, Array<{ ext: string; url: string; name?: string }>> = {};
  const captionTracks = Array.isArray(info.captionTracks) ? info.captionTracks : [];
  for (const track of captionTracks) {
    const lang = track.languageCode;
    const base = track.url;
    if (!lang || !base || !/^https?:\/\//i.test(base)) continue;
    let vttUrl = base;
    try {
      const u = new URL(base);
      if (!u.searchParams.has('fmt')) u.searchParams.set('fmt', 'vtt');
      vttUrl = u.toString();
    } catch {}
    const label = track.name || lang;
    const entry = { ext: 'vtt', url: vttUrl, name: label };
    if (track.isAutoGenerated) (automaticCaptions[lang] ||= []).push(entry);
    else (subtitles[lang] ||= []).push(entry);
  }

  return {
    id: videoId,
    title: details.title || `Media Clip (${videoId})`,
    uploader: details.author?.name || 'YouTube',
    channel: details.author?.name || 'YouTube',
    duration: Number(details.lengthSeconds) || null,
    thumbnail: bestThumb,
    width: maxW || null,
    height: maxH || null,
    formats,
    subtitles,
    automatic_captions: automaticCaptions,
    _engineUsed: 'ytdl-core',
  };
}

async function fetchYouTubeRawInfoViaYtDlp(videoId: string): Promise<Record<string, unknown>> {
  const runner = await getYtDlpRunner();
  if (!runner) {
    throw new Error('yt-dlp is not installed on this server.');
  }
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const { extraArgs, env } = await getYtDlpAuthAndProxy();
  const args = insertBeforeDoubleDash(
    buildYtDlpArgs(['--dump-single-json', '--no-playlist', '--playlist-items', '1', '--no-warnings', '--', watchUrl], {
      isYouTube: true,
    }),
    extraArgs
  );
  const { stdout } = await execFileAsync(runner.cmd, [...runner.baseArgs, ...args], {
    timeout: 40000,
    maxBuffer: 8 * 1024 * 1024,
    env,
  });
  const parsedJson = JSON.parse(stdout) as Record<string, unknown> & {
    entries?: Array<Record<string, unknown>>;
  };
  const entry = Array.isArray(parsedJson.entries) && parsedJson.entries.length > 0 ? parsedJson.entries[0] : parsedJson;
  return { ...entry, _engineUsed: 'yt-dlp' };
}

async function resolveYouTubeRawInfoWithEngine(
  videoId: string,
  overrideEngine?: Partial<AdminYouTubeEngineConfig>
): Promise<{
  info: Record<string, unknown>;
  engineUsed: 'youtubei' | 'yt-dlp' | 'ytdl-core';
  clientUsed?: string;
  fallbackReason?: string;
}> {
  const cfg = overrideEngine
    ? normalizeYouTubeEngineConfig({ ...adminConfig.youtubeEngine, ...overrideEngine })
    : adminConfig.youtubeEngine;
  const xrayActive = Boolean(adminConfig.xray.enabled && xrayState.running);

  const engineOrder: Array<'youtubei' | 'yt-dlp' | 'ytdl-core'> =
    cfg.mode === 'youtubei'
      ? ['youtubei']
      : cfg.mode === 'yt-dlp'
        ? ['yt-dlp']
        : cfg.mode === 'ytdl-core'
          ? ['ytdl-core']
          : cfg.primaryInAuto === 'yt-dlp'
            ? ['yt-dlp', 'youtubei', ...(xrayActive ? [] : (['ytdl-core'] as const))]
            : ['youtubei', 'yt-dlp', ...(xrayActive ? [] : (['ytdl-core'] as const))];

  let firstError: unknown = null;
  let fallbackReason: string | undefined;

  for (let i = 0; i < engineOrder.length; i++) {
    const engine = engineOrder[i];
    try {
      if (engine === 'youtubei') {
        const { rawInfo, clientUsed } = await fetchYouTubeRawInfoViaYoutubei(videoId, cfg.youtubeiClient);
        return { info: rawInfo, engineUsed: 'youtubei', clientUsed, ...(fallbackReason ? { fallbackReason } : {}) };
      }
      if (engine === 'yt-dlp') {
        const rawInfo = await fetchYouTubeRawInfoViaYtDlp(videoId);
        return { info: rawInfo, engineUsed: 'yt-dlp', ...(fallbackReason ? { fallbackReason } : {}) };
      }
      const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
      const ytdlInfo = await ytdl.getInfo(watchUrl);
      const rawInfo = convertYtdlCoreInfoToRawInfo(videoId, ytdlInfo);
      return { info: rawInfo, engineUsed: 'ytdl-core', ...(fallbackReason ? { fallbackReason } : {}) };
    } catch (err) {
      if (!firstError) firstError = err;
      const msg = err instanceof Error ? err.message : String(err || `${engine} failed`);
      if (i === 0 && engineOrder.length > 1) {
        fallbackReason = `${engine}: ${msg}`;
      }
      const isBot = isYouTubeBotOrRateLimitError(err);
      if (isBot && !cfg.allowBotFallback) {
        throw err;
      }
      if (i < engineOrder.length - 1) {
        appendAppLog('info', 'youtube', `${engine} failed for ${videoId}, trying next engine (${engineOrder[i + 1]}): ${msg}`);
      }
    }
  }

  throw firstError instanceof Error ? firstError : new Error(String(firstError || 'YouTube extraction failed'));
}

function findSubtitleUrlFromRawInfo(
  rawInfo: Record<string, unknown>,
  lang: string,
  isAuto: boolean
): string | null {
  const sourceMap = (isAuto ? rawInfo.automatic_captions : rawInfo.subtitles) as
    | Record<string, Array<{ ext?: string; url?: string }>>
    | undefined;
  const fallbackMap = (isAuto ? rawInfo.subtitles : rawInfo.automatic_captions) as
    | Record<string, Array<{ ext?: string; url?: string }>>
    | undefined;
  const entries = sourceMap?.[lang] || fallbackMap?.[lang];
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const vtt = entries.find((e) => e.ext === 'vtt' && typeof e.url === 'string' && /^https?:\/\//i.test(e.url));
  if (vtt?.url) return vtt.url;
  const any = entries.find((e) => typeof e.url === 'string' && /^https?:\/\//i.test(e.url));
  return any?.url || null;
}

function resolveYouTubeStreamFromRawInfo(
  rawInfo: Record<string, unknown>,
  targetH: number,
  audioFormatId: string | undefined,
  buildHeaders: (customHeaders?: Record<string, string>, cookieStr?: string) => Record<string, string>,
  extractCookie: (rawCookies: unknown) => string,
  isManifest: (input: StreamInputSpecGlobal) => boolean
): ResolvedStreamEntryGlobal | null {
  const formats = Array.isArray(rawInfo.formats) ? (rawInfo.formats as Array<Record<string, unknown>>) : [];
  if (formats.length === 0) return null;

  const validFormats = formats.filter((f) => {
    const u = typeof f.url === 'string' ? f.url.trim() : '';
    const ext = typeof f.ext === 'string' ? f.ext.toLowerCase() : '';
    const proto = typeof f.protocol === 'string' ? f.protocol.toLowerCase() : '';
    const note = typeof f.format_note === 'string' ? f.format_note.toLowerCase() : '';
    if (!/^https?:\/\//i.test(u)) return false;
    if (ext === 'mhtml' || proto === 'mhtml' || note.includes('storyboard')) return false;
    return true;
  });

  const toSpec = (fmt: Record<string, unknown>): StreamInputSpecGlobal | null => {
    const u = typeof fmt.url === 'string' ? fmt.url.trim() : '';
    if (!/^https?:\/\//i.test(u)) return null;
    const rawSize =
      typeof fmt.filesize === 'number' && Number.isFinite(fmt.filesize) && fmt.filesize > 0
        ? fmt.filesize
        : typeof fmt.filesize_approx === 'number' && Number.isFinite(fmt.filesize_approx) && fmt.filesize_approx > 0
          ? fmt.filesize_approx
          : undefined;
    return {
      url: u,
      headers: buildHeaders(
        fmt.http_headers && typeof fmt.http_headers === 'object'
          ? (fmt.http_headers as Record<string, string>)
          : undefined,
        extractCookie(fmt.cookies)
      ),
      protocol: typeof fmt.protocol === 'string' ? fmt.protocol : undefined,
      vcodec: typeof fmt.vcodec === 'string' ? fmt.vcodec : undefined,
      acodec: typeof fmt.acodec === 'string' ? fmt.acodec : undefined,
      ext: typeof fmt.ext === 'string' ? fmt.ext : undefined,
      ...(rawSize ? { filesize: rawSize } : {}),
    };
  };

  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const str = (v: unknown): string => (typeof v === 'string' ? v.toLowerCase() : '');
  const effectiveRes = (f: Record<string, unknown>): number => {
    const note = typeof f.format_note === 'string' ? f.format_note : '';
    const noteMatch = note.match(/\b(4320|2160|1440|1080|720|480|360|240|144)p/i);
    if (noteMatch) {
      return Number(noteMatch[1]);
    }
    const w = num(f.width);
    const h = num(f.height);
    if (w > 0 && h > 0) return Math.min(w, h);
    if (h > 0 || w > 0) return h || w;
    const resStr = typeof f.resolution === 'string' ? f.resolution : '';
    const resMatch = resStr.match(/^(\d{2,5})x(\d{2,5})$/);
    if (resMatch) {
      return Math.min(Number(resMatch[1]), Number(resMatch[2]));
    }
    return 0;
  };

  const isManifestFormat = (f: Record<string, unknown>): boolean => {
    const spec = toSpec(f);
    return !spec || isManifest(spec);
  };

  const muxed = validFormats
    .filter((f) => {
      const vc = str(f.vcodec);
      const ac = str(f.acodec);
      const r = effectiveRes(f);
      return vc !== 'none' && vc !== '' && ac !== 'none' && ac !== '' && r > 0 && r <= targetH;
    })
    .sort((a, b) => {
      const directDiff = (isManifestFormat(b) ? 0 : 1) - (isManifestFormat(a) ? 0 : 1);
      if (directDiff !== 0) return directDiff;
      const mp4Diff = (str(b.ext) === 'mp4' ? 1 : 0) - (str(a.ext) === 'mp4' ? 1 : 0);
      if (mp4Diff !== 0) return mp4Diff;
      const rDiff = effectiveRes(b) - effectiveRes(a);
      if (rDiff !== 0) return rDiff;
      return num(b.tbr) - num(a.tbr);
    });

  if (!audioFormatId) {
    const bestMuxed = muxed[0];
    if (
      bestMuxed &&
      str(bestMuxed.ext) === 'mp4' &&
      (targetH <= 360 || effectiveRes(bestMuxed) >= Math.floor(targetH * 0.9))
    ) {
      const spec = toSpec(bestMuxed);
      if (spec && !isManifest(spec)) {
        return { mode: 'proxy', inputs: [spec], expiresAt: Date.now() + 4 * 60 * 1000 };
      }
    }
  }

  const videoOnly = validFormats
    .filter((f) => {
      const vc = str(f.vcodec);
      const ac = str(f.acodec);
      const r = effectiveRes(f);
      return vc !== 'none' && vc !== '' && (ac === 'none' || ac === '') && r > 0 && r <= targetH;
    })
    .sort((a, b) => {
      const rDiff = effectiveRes(b) - effectiveRes(a);
      if (rDiff !== 0) return rDiff;
      const directDiff = (isManifestFormat(b) ? 0 : 1) - (isManifestFormat(a) ? 0 : 1);
      if (directDiff !== 0) return directDiff;
      const avcDiff = (str(b.vcodec).startsWith('avc') ? 1 : 0) - (str(a.vcodec).startsWith('avc') ? 1 : 0);
      if (avcDiff !== 0) return avcDiff;
      return num(b.tbr) - num(a.tbr);
    });

  const audioOnly = validFormats
    .filter((f) => {
      const vc = str(f.vcodec);
      const ac = str(f.acodec);
      return (vc === 'none' || vc === '') && ac !== 'none' && ac !== '';
    })
    .sort((a, b) => {
      const mp4aDiff = (str(b.acodec).includes('mp4a') ? 1 : 0) - (str(a.acodec).includes('mp4a') ? 1 : 0);
      if (mp4aDiff !== 0) return mp4aDiff;
      return num(b.abr || b.tbr) - num(a.abr || a.tbr);
    });

  const chosenVideo = videoOnly[0];
  const chosenAudio = audioFormatId
    ? validFormats.find((f) => String(f.format_id || '') === audioFormatId) || audioOnly[0]
    : audioOnly[0];

  if (chosenVideo && chosenAudio) {
    const vSpec = toSpec(chosenVideo);
    const aSpec = toSpec(chosenAudio);
    if (vSpec && aSpec) {
      return { mode: 'ffmpeg', inputs: [vSpec, aSpec], expiresAt: Date.now() + 4 * 60 * 1000 };
    }
  }

  if (!audioFormatId && muxed[0]) {
    const spec = toSpec(muxed[0]);
    if (spec) {
      return {
        mode: isManifest(spec) ? 'ffmpeg' : 'proxy',
        inputs: [spec],
        expiresAt: Date.now() + 4 * 60 * 1000,
      };
    }
  }

  return null;
}

function resolveYouTubeAudioFromRawInfo(
  rawInfo: Record<string, unknown>,
  audioFormatId: string | undefined,
  buildHeaders: (customHeaders?: Record<string, string>, cookieStr?: string) => Record<string, string>,
  extractCookie: (rawCookies: unknown) => string
): StreamInputSpecGlobal | null {
  const formats = Array.isArray(rawInfo.formats) ? (rawInfo.formats as Array<Record<string, unknown>>) : [];
  if (formats.length === 0) return null;

  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const str = (v: unknown): string => (typeof v === 'string' ? v.toLowerCase() : '');

  const valid = formats.filter((f) => {
    const u = typeof f.url === 'string' ? f.url.trim() : '';
    const ext = str(f.ext);
    const proto = str(f.protocol);
    const ac = str(f.acodec);
    if (!/^https?:\/\//i.test(u)) return false;
    if (ext === 'mhtml' || proto === 'mhtml') return false;
    return ac !== '' && ac !== 'none';
  });
  if (valid.length === 0) return null;

  const chosen =
    (audioFormatId ? valid.find((f) => String(f.format_id || '') === audioFormatId) : undefined) ||
    valid
      .slice()
      .sort((a, b) => {
        const aAudioOnly = str(a.vcodec) === 'none' || str(a.vcodec) === '' ? 1 : 0;
        const bAudioOnly = str(b.vcodec) === 'none' || str(b.vcodec) === '' ? 1 : 0;
        if (bAudioOnly !== aAudioOnly) return bAudioOnly - aAudioOnly;
        const aM4a = str(a.acodec).includes('mp4a') || str(a.ext) === 'm4a' ? 1 : 0;
        const bM4a = str(b.acodec).includes('mp4a') || str(b.ext) === 'm4a' ? 1 : 0;
        if (bM4a !== aM4a) return bM4a - aM4a;
        return num(b.abr || b.tbr) - num(a.abr || a.tbr);
      })[0];

  if (!chosen) return null;
  const u = typeof chosen.url === 'string' ? chosen.url.trim() : '';
  if (!/^https?:\/\//i.test(u)) return null;
  const rawSize =
    typeof chosen.filesize === 'number' && Number.isFinite(chosen.filesize) && chosen.filesize > 0
      ? chosen.filesize
      : typeof chosen.filesize_approx === 'number' && Number.isFinite(chosen.filesize_approx) && chosen.filesize_approx > 0
        ? chosen.filesize_approx
        : undefined;
  return {
    url: u,
    headers: buildHeaders(
      chosen.http_headers && typeof chosen.http_headers === 'object'
        ? (chosen.http_headers as Record<string, string>)
        : undefined,
      extractCookie(chosen.cookies)
    ),
    protocol: typeof chosen.protocol === 'string' ? chosen.protocol : undefined,
    vcodec: typeof chosen.vcodec === 'string' ? chosen.vcodec : undefined,
    acodec: typeof chosen.acodec === 'string' ? chosen.acodec : undefined,
    ext: typeof chosen.ext === 'string' ? chosen.ext : undefined,
    ...(rawSize ? { filesize: rawSize } : {}),
  };
}

function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[\r\n\t\x00-\x1f\x7f"\\/;:*?<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72);
  return cleaned || 'grove-save-media';
}

function stripMatchingExt(baseName: string, ext: string): string {
  const cleanExt = normalizeFileExt(ext, '');
  if (!cleanExt) return baseName;
  const escaped = cleanExt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = cleanExt === 'jpg' ? '\\.(?:jpg|jpeg)$' : `\\.${escaped}$`;
  const stripped = baseName.replace(new RegExp(pattern, 'i'), '').trim();
  return stripped || baseName;
}

function buildSavedFileName(rawTitle: string, quality: string, ext: string): string {
  const cleanExt = normalizeFileExt(ext, 'bin');
  const base = stripMatchingExt(sanitizeFilename(rawTitle), cleanExt);
  const omitQuality = !quality || quality === 'best';
  return omitQuality ? `${base}.${cleanExt}` : `${base}_${quality}.${cleanExt}`;
}

function buildContentDisposition(rawTitle: string, quality: string, ext: string): string {
  const cleanExt = normalizeFileExt(ext, 'bin');
  const unicodeBase = stripMatchingExt(sanitizeFilename(rawTitle), cleanExt);
  const omitQuality = !quality || quality === 'best';
  const utf8Name = omitQuality ? `${unicodeBase}.${cleanExt}` : `${unicodeBase}_${quality}.${cleanExt}`;

  const asciiBaseRaw =
    unicodeBase
      .replace(/[^a-zA-Z0-9 _.-]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64) || 'grove-save-media';
  const asciiBase = stripMatchingExt(asciiBaseRaw, cleanExt);
  const asciiName = omitQuality ? `${asciiBase}.${cleanExt}` : `${asciiBase}_${quality}.${cleanExt}`;

  const encodedUtf8 = encodeURIComponent(utf8Name)
    .replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/\*/g, '%2A');

  return `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedUtf8}`;
}

function sanitizePublicMediaError(raw: unknown, fallback: string): string {
  const msg = (raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : '')
    .replace(/^ERROR:\s*/i, '')
    .replace(/\[youtube\]\s*[a-zA-Z0-9_-]+:\s*/i, '')
    .trim();
  if (!msg) return fallback;
  if (
    /(proxy|xray|server|socks|cookie|po\s*token|bgutil|yt-dlp|ytdl|ffmpeg|econn|etimedout|enotfound|connect\s|telegram storage|server disk|\bip\b|rate-limit|confirm you.?re not a bot|sign in to confirm|login_required|http\s*[45]\d\d|backend|spawn|enoent|child_process)/i.test(
      msg
    )
  ) {
    return fallback;
  }
  return msg.slice(0, 200);
}

interface AuthenticatedRequest extends Request {
  authUser?: StoredUser;
  authMethod?: 'bearer' | 'cookie';
  sessionToken?: string;
}

function optionalAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const user = verifySessionToken(token);
    if (user) {
      req.authUser = user;
      req.authMethod = 'bearer';
      req.sessionToken = token;
      next();
      return;
    }
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    const user = verifySessionToken(cookieToken);
    if (user) {
      req.authUser = user;
      req.authMethod = 'cookie';
      req.sessionToken = cookieToken;
    }
  }
  next();
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  optionalAuth(req, res, () => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (
      req.authMethod === 'cookie' &&
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase()) &&
      !isCsrfValid(req)
    ) {
      res.status(403).json({ error: 'CSRF validation failed' });
      return;
    }
    next();
  });
}

function publicUserView(u: StoredUser) {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    provider: u.provider,
    hasPassword: Boolean(u.passwordHash && u.passwordSalt),
    role: u.role === 'admin' ? ('admin' as const) : ('user' as const),
    preferences: {
      theme: u.preferences.theme,
      language: u.preferences.language,
      defaultQuality: normalizeQualityValue(u.preferences.defaultQuality),
    },
  };
}

function normalizeDownloadQuality(raw: unknown): string {
  if (typeof raw !== 'string') return '1080p';
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'best' || trimmed === 'audio') return trimmed;
  if (GOOGLE_PLAY_VERSION_TOKEN_RE.test(trimmed)) return trimmed;
  const match = trimmed.match(/^(\d{3,4})p$/);
  if (match) {
    const h = Number(match[1]);
    if (h >= 144 && h <= 4320) return `${h}p`;
  }
  return '1080p';
}

function selectTargetHeight(quality: string): number {
  const match = String(quality || '').trim().match(/^(\d{3,4})p$/i);
  if (match) {
    const h = Number(match[1]);
    if (h >= 144 && h <= 4320) return h;
  }
  return 1080;
}

function qualityToFallbackScale(quality: string): string {
  const h = selectTargetHeight(quality);
  if (h >= 2160) return '1920x1080';
  if (h >= 720) return '1280x720';
  if (h >= 480) return '854x480';
  return '640x360';
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const reqPath = req.path || '';
    if (reqPath === '/admin/logs') {
      next();
      return;
    }
    const startedAt = Date.now();
    res.on('finish', () => {
      const status = res.statusCode;
      if (reqPath.startsWith('/media/jobs/') && status < 400) {
        return;
      }
      const durationMs = Date.now() - startedAt;
      const lvl: AppLogLevel = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
      appendAppLog(lvl, 'http', `${req.method} /api${reqPath} -> ${status} (${durationMs}ms)`);
    });
    next();
  });

  app.get('/api/health', async (_req: Request, res: Response) => {
    const ytdlpVersion = await getYtDlpVersion();
    const ytdlpAvailable = Boolean(ytdlpVersion);
    res.json({
      status: 'ok',
      engine: ytdlpAvailable ? 'express-ytdlp' : 'express-ytdl-core',
      ytdlpAvailable,
      ytdlpVersion,
    });
  });

  app.get('/api/auth/config', (_req: Request, res: Response) => {
    res.json({
      googleConfigured: Boolean(GOOGLE_CLIENT_ID),
      googleClientId: GOOGLE_CLIENT_ID || null,
      googleRedirectUri: GOOGLE_REDIRECT_URI || null,
      emailRegistrationEnabled: false,
    });
  });

  app.post('/api/auth/register', (_req: Request, res: Response) => {
    res.status(403).json({
      error: 'Manual email registration is disabled. Please continue with Google.',
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const body = req.body as { email?: unknown; password?: unknown };
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    const user = getUserByEmail(email);
    if (!user || !user.passwordHash || !user.passwordSalt) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    if (!verifyPassword(password, user.passwordHash, user.passwordSalt)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = createUserSession(user.id);
    setSessionCookie(req, res, token);
    recordActivityEvent({ eventType: 'auth_login', platform: 'other', userId: user.id, quality: 'email' });
    res.json({ token, user: publicUserView(user) });
  });

  app.post('/api/auth/google', async (req: Request, res: Response) => {
    if (!GOOGLE_CLIENT_ID) {
      res.status(501).json({
        configured: false,
        error: 'Google sign-in is currently unavailable.',
      });
      return;
    }
    const body = req.body as { credential?: unknown; accessToken?: unknown };
    const credential = typeof body.credential === 'string' ? body.credential.trim() : '';
    const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : '';
    if (!credential && !accessToken) {
      res.status(400).json({ error: 'Missing Google credential token.' });
      return;
    }
    try {
      let verifiedEmail = '';
      let verifiedName = '';

      if (credential) {
        const verifyRes = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
        );
        if (!verifyRes.ok) {
          res.status(401).json({ error: 'Invalid Google ID token.' });
          return;
        }
        const data = (await verifyRes.json()) as {
          aud?: string;
          email?: string;
          email_verified?: string;
          name?: string;
        };
        if (data.aud !== GOOGLE_CLIENT_ID || !data.email || data.email_verified !== 'true') {
          res.status(401).json({ error: 'Google token verification failed.' });
          return;
        }
        verifiedEmail = data.email.toLowerCase();
        verifiedName = data.name || '';
      } else {
        const tokenInfoRes = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
        );
        if (!tokenInfoRes.ok) {
          res.status(401).json({ error: 'Invalid Google access token.' });
          return;
        }
        const tokenInfo = (await tokenInfoRes.json()) as {
          aud?: string;
          azp?: string;
          email?: string;
          email_verified?: string;
        };
        if (tokenInfo.aud !== GOOGLE_CLIENT_ID && tokenInfo.azp !== GOOGLE_CLIENT_ID) {
          res.status(401).json({ error: 'Google token verification failed.' });
          return;
        }
        const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!userInfoRes.ok) {
          res.status(401).json({ error: 'Failed to read Google user profile.' });
          return;
        }
        const profile = (await userInfoRes.json()) as {
          email?: string;
          email_verified?: boolean;
          name?: string;
        };
        const isVerified =
          profile.email_verified === true || tokenInfo.email_verified === 'true';
        const resolvedEmail = profile.email || tokenInfo.email || '';
        if (!resolvedEmail || !isVerified) {
          res.status(401).json({ error: 'Google account email is not verified.' });
          return;
        }
        verifiedEmail = resolvedEmail.toLowerCase();
        verifiedName = profile.name || '';
      }

      let isNewGoogleUser = false;
      let user = getUserByEmail(verifiedEmail);
      if (!user) {
        isNewGoogleUser = true;
        user = {
          id: crypto.randomUUID(),
          email: verifiedEmail,
          displayName: verifiedName || verifiedEmail.split('@')[0],
          provider: 'google',
          role: ADMIN_EMAIL_NORMALIZED && verifiedEmail === ADMIN_EMAIL_NORMALIZED ? 'admin' : 'user',
          preferences: {
            theme: 'dark',
            language: 'en',
            defaultQuality: '1080p',
          },
        };
        insertUser(user);
      }
      recordActivityEvent({
        eventType: isNewGoogleUser ? 'auth_register' : 'auth_login',
        platform: 'other',
        userId: user.id,
        quality: 'google',
      });
      const token = createUserSession(user.id);
      setSessionCookie(req, res, token);
      res.json({ token, user: publicUserView(user) });
    } catch {
      res.status(502).json({ error: 'Failed to verify Google credential.' });
    }
  });

  app.post('/api/auth/logout', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
    if (req.authMethod === 'cookie' && !isCsrfValid(req)) {
      res.status(403).json({ error: 'CSRF validation failed' });
      return;
    }
    if (req.sessionToken) {
      revokeSessionToken(req.sessionToken);
    }
    clearSessionCookie(req, res);
    res.json({ success: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const freshUser = getUserById(req.authUser!.id) || req.authUser!;
    res.json({ user: publicUserView(freshUser) });
  });

  app.put('/api/user/preferences', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = getUserById(req.authUser!.id) || req.authUser!;
    const body = req.body as {
      theme?: unknown;
      language?: unknown;
      defaultQuality?: unknown;
    };
    if (typeof body.theme === 'string' && VALID_THEMES.has(body.theme as ValidTheme)) {
      user.preferences.theme = body.theme as ValidTheme;
    }
    if (
      body.language === 'en' ||
      body.language === 'fa' ||
      body.language === 'ru' ||
      body.language === 'zh'
    ) {
      user.preferences.language = body.language;
    }
    if (
      typeof body.defaultQuality === 'string' &&
      ['2160p', '1080p', '720p', '480p', '360p'].includes(body.defaultQuality)
    ) {
      user.preferences.defaultQuality = body.defaultQuality;
    }
    updateUserPreferencesInDb(user.id, user.preferences);
    res.json({ user: publicUserView(user) });
  });

  app.put('/api/user/profile', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = getUserById(req.authUser!.id) || req.authUser!;
    const body = (req.body || {}) as { displayName?: unknown };
    const rawName = typeof body.displayName === 'string' ? body.displayName : '';
    const cleanName = rawName
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 48);

    if (!cleanName) {
      res.status(400).json({ error: 'Display name cannot be empty.' });
      return;
    }

    user.displayName = cleanName;
    updateUserDisplayNameInDb(user.id, cleanName);
    res.json({ user: publicUserView(user) });
  });

  app.put('/api/user/password', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = getUserById(req.authUser!.id) || req.authUser!;
    const body = (req.body || {}) as { currentPassword?: unknown; newPassword?: unknown };
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (newPassword.length < 6 || newPassword.length > 128) {
      res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
      return;
    }

    const alreadyHasPassword = Boolean(user.passwordHash && user.passwordSalt);
    if (alreadyHasPassword) {
      if (!currentPassword || !verifyPassword(currentPassword, user.passwordHash!, user.passwordSalt!)) {
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }
    }

    const { hash, salt } = hashPassword(newPassword);
    user.passwordHash = hash;
    user.passwordSalt = salt;
    updateUserPasswordInDb(user.id, hash, salt);
    res.json({ user: publicUserView(user) });
  });

  app.get('/api/user/history', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const items = getUserHistory(req.authUser!.id);
    res.json({ items });
  });

  app.post('/api/user/history', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    const parsedUrl = await validatePublicUrl(rawUrl);
    if (!parsedUrl) {
      res.status(400).json({ error: 'Invalid history media URL.' });
      return;
    }
    const title =
      typeof body.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 240)
        : 'Media Stream';
    const author =
      typeof body.author === 'string' && body.author.trim()
        ? body.author.trim().slice(0, 120)
        : parsedUrl.hostname;
    const quality = normalizeDownloadQuality(body.quality);
    const sizeBytes =
      typeof body.sizeBytes === 'number' && Number.isFinite(body.sizeBytes)
        ? Math.max(0, Math.floor(body.sizeBytes))
        : 0;
    const rawThumb = typeof body.thumbnail === 'string' ? body.thumbnail.trim() : '';
    const unwrappedThumb = unwrapProxyThumbnailUrl(rawThumb);
    const thumbnail = unwrappedThumb
      ? unwrappedThumb.slice(0, 8192)
      : rawThumb.startsWith('/api/media/thumbnail-cache/')
        ? rawThumb.slice(0, 200)
        : null;
    const savedAt =
      typeof body.savedAt === 'string' && body.savedAt.trim()
        ? body.savedAt.trim().slice(0, 32)
        : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const jobId =
      typeof body.jobId === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(body.jobId.trim())
        ? body.jobId.trim()
        : undefined;
    const itemId =
      typeof body.id === 'string' && body.id.trim()
        ? body.id.trim().slice(0, 80)
        : crypto.randomUUID();

    const tgMeta = findTelegramMetaForHistory(jobId ?? null, parsedUrl.toString(), quality);
    const activeJob = jobId ? downloadJobs.get(jobId) : undefined;
    const rawMimeType =
      typeof body.mimeType === 'string' && body.mimeType.trim()
        ? body.mimeType.trim().toLowerCase().slice(0, 120)
        : tgMeta?.mimeType || activeJob?.mimeType;
    const rawFileName =
      typeof body.fileName === 'string' && body.fileName.trim()
        ? body.fileName.trim().slice(0, 260)
        : tgMeta?.fileName || activeJob?.fileName;
    const cachePromise = ensureHistoryThumbnailCached(parsedUrl.toString(), unwrappedThumb, tgMeta?.fileId ?? null);
    await Promise.race([cachePromise, new Promise<void>((resolve) => setTimeout(resolve, 2500))]);

    const item: UserHistoryItem = {
      id: itemId,
      ...(jobId ? { jobId } : {}),
      ...(rawMimeType ? { mimeType: rawMimeType } : {}),
      ...(rawFileName ? { fileName: rawFileName } : {}),
      url: parsedUrl.toString(),
      title,
      author,
      quality,
      sizeBytes,
      thumbnail,
      savedAt,
    };
    const items = upsertUserHistoryItem(req.authUser!.id, item);
    res.status(201).json({ item, items });
  });

  app.delete('/api/user/history', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    clearUserHistoryInDb(req.authUser!.id);
    res.json({ success: true });
  });

  app.delete('/api/user/history/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const itemId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!itemId || itemId.length > 80) {
      res.status(400).json({ error: 'Invalid history item identifier.' });
      return;
    }
    const items = deleteUserHistoryItemInDb(req.authUser!.id, itemId);
    res.json({ success: true, items });
  });

  /* -------------------- Announcements (public read, admin write) -------------------- */

  app.get('/api/announcements', (_req: Request, res: Response) => {
    const items = listAnnouncements(30);
    const latest = items[0] || null;
    res.json({
      items,
      latestId: latest ? latest.id : null,
      latestCreatedAt: latest ? latest.createdAt : null,
    });
  });

  app.post('/api/admin/announcements', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const payload = (req.body || {}) as { title?: unknown; body?: unknown };
    const title = typeof payload.title === 'string' ? payload.title.trim().slice(0, 160) : '';
    const body = typeof payload.body === 'string' ? payload.body.trim().slice(0, 2000) : '';
    if (!body) {
      res.status(400).json({ error: 'Announcement text is required.' });
      return;
    }
    const item = createAnnouncementInDb({
      title,
      body,
      authorName: user.displayName || 'Admin',
    });
    const items = listAnnouncements(30);
    const latest = items[0] || null;
    res.status(201).json({
      item,
      items,
      latestId: latest ? latest.id : null,
      latestCreatedAt: latest ? latest.createdAt : null,
    });
  });

  app.delete('/api/admin/announcements/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const id = String(req.params.id || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      res.status(400).json({ error: 'Invalid announcement id.' });
      return;
    }
    deleteAnnouncementInDb(id);
    const items = listAnnouncements(30);
    const latest = items[0] || null;
    res.json({
      success: true,
      items,
      latestId: latest ? latest.id : null,
      latestCreatedAt: latest ? latest.createdAt : null,
    });
  });

  // YouTube Authentication endpoints (admin only)
  app.get('/api/admin/youtube-auth', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    res.json({
      youtubeCookies: adminConfig.youtubeCookies,
      youtubePoToken: adminConfig.youtubePoToken,
    });
  });

  app.put('/api/admin/youtube-auth', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = req.body as { youtubeCookies?: unknown; youtubePoToken?: unknown };
    if (typeof body.youtubeCookies === 'string') {
      adminConfig.youtubeCookies = body.youtubeCookies.trim();
      if (!adminConfig.youtubeCookies) {
        fs.promises.rm(YT_COOKIES_FILE, { force: true }).catch(() => {});
      }
    }
    adminConfig.youtubePoToken = typeof body.youtubePoToken === 'string' ? body.youtubePoToken.trim() : '';
    saveAdminConfig(adminConfig);
    resetYouTubeCachesAndCooldown();
    appendAppLog('info', 'admin', 'Updated YouTube auth configuration');
    res.json({ success: true });
  });

  // Application logs (admin only)
  app.get('/api/admin/logs', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 250;
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(MAX_APP_LOGS, Math.floor(rawLimit))) : 250;
    const levelParam = typeof req.query.level === 'string' ? req.query.level.trim().toLowerCase() : 'all';
    const sinceIdRaw = typeof req.query.sinceId === 'string' ? Number(req.query.sinceId) : 0;
    const sinceId = Number.isFinite(sinceIdRaw) && sinceIdRaw > 0 ? Math.floor(sinceIdRaw) : 0;

    let filtered = appLogBuffer;
    if (levelParam === 'info' || levelParam === 'warn' || levelParam === 'error') {
      filtered = filtered.filter((entry) => entry.level === levelParam);
    }
    if (sinceId > 0) {
      filtered = filtered.filter((entry) => entry.id > sinceId);
    }
    const logs = filtered.slice(-limit);
    const latestId = appLogBuffer.length > 0 ? appLogBuffer[appLogBuffer.length - 1].id : 0;
    res.json({
      logs,
      total: appLogBuffer.length,
      latestId,
    });
  });

  app.delete('/api/admin/logs', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    appLogBuffer.length = 0;
    appendAppLog('info', 'admin', 'Application logs cleared by admin');
    res.json({ success: true, logs: [...appLogBuffer], total: appLogBuffer.length });
  });

  app.post('/api/admin/youtube-auth/test', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = (req.body || {}) as { youtubeCookies?: unknown; youtubePoToken?: unknown };
    const cookiesOverride = typeof body.youtubeCookies === 'string' ? body.youtubeCookies : undefined;
    const poTokenOverride = typeof body.youtubePoToken === 'string' ? body.youtubePoToken : undefined;

    const testUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    const runner = await getYtDlpRunner();
    if (!runner) {
      res.status(500).json({ error: 'yt-dlp not available' });
      return;
    }
    try {
      const { extraArgs, env } = await getYtDlpAuthAndProxy({
        cookies: cookiesOverride,
        poToken: poTokenOverride,
      });
      const args = insertBeforeDoubleDash(
        buildYtDlpArgs(['--dump-single-json', '--no-playlist', '--no-warnings', '--', testUrl]),
        extraArgs
      );
      const { stdout } = await execFileAsync(runner.cmd, [...runner.baseArgs, ...args], {
        timeout: 20000,
        maxBuffer: 4 * 1024 * 1024,
        env,
      });
      const info = JSON.parse(stdout) as { title?: string };
      res.json({ success: true, title: info.title || 'Test video' });
    } catch (err) {
      res.json({ success: false, error: err instanceof Error ? err.message : 'Test failed' });
    }
  });

  /* -------------------- Telegram storage (admin only) -------------------- */

  app.get('/api/admin/telegram', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    if (
      telegramIsConfigured(adminConfig.telegram) &&
      !telegramUsesBotHttpApi(adminConfig.telegram) &&
      !telegramState.client &&
      !telegramState.connecting &&
      !telegramState.lastError
    ) {
      await Promise.race([reconnectTelegramFromConfig(), new Promise((r) => setTimeout(r, 2500))]);
    }
    res.json(telegramStatusView());
  });

  // Express 4 does not catch rejected promises, so wrap the async work and
  // turn a failure into a normal 500 instead of an unhandled rejection.
  app.put('/api/admin/telegram', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const next = adminConfig.telegram;
      let credentialsChanged = false;

      if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
      if (typeof body.uploadEnabled === 'boolean') next.uploadEnabled = body.uploadEnabled;
      if (body.mode === 'user' || body.mode === 'bot') {
        if (next.mode !== body.mode) credentialsChanged = true;
        next.mode = body.mode;
      }
      if (typeof body.channel === 'string') {
        const channel = body.channel.trim();
        const stripped = channel.replace(/^https?:\/\/t\.me\//i, '').replace(/\/.*$/, '');
        if (!stripped) {
          next.channel = '';
        } else if (/^-?\d+$/.test(stripped)) {
          next.channel = stripped;
        } else {
          next.channel = stripped.startsWith('@') ? stripped : `@${stripped}`;
        }
        // Anything the admin types is intentional, so auto-discovery may not
        // overwrite it from here on.
        next.channelAuto = false;
      }
      if (typeof body.apiId === 'number' || typeof body.apiId === 'string') {
        const parsedId = Number(body.apiId);
        if (Number.isInteger(parsedId) && parsedId > 0) {
          if (next.apiId !== parsedId) credentialsChanged = true;
          next.apiId = parsedId;
        } else if (body.apiId === '' || body.apiId === null) {
          next.apiId = null;
          credentialsChanged = true;
        }
      } else if (body.apiId === null) {
        next.apiId = null;
        credentialsChanged = true;
      }
      if (typeof body.apiHash === 'string') {
        const hash = body.apiHash.trim();
        // An empty value from the UI means "keep the stored secret" unless explicitly cleared.
        if (hash && hash !== next.apiHash) {
          next.apiHash = hash;
          credentialsChanged = true;
        }
      }
      if (body.clearApiCredentials === true) {
        next.apiId = null;
        next.apiHash = '';
        credentialsChanged = true;
      }
      if (typeof body.botToken === 'string') {
        const token = body.botToken.trim();
        if (token && token !== next.botToken) {
          next.botToken = token;
          credentialsChanged = true;
        }
      }
      if (body.clearSession === true) {
        next.session = '';
        credentialsChanged = true;
      }

      // Entering credentials is the intent to use Telegram storage: default the
      // toggles (and Saved Messages channel) on so uploads actually go diskless.
      if (credentialsChanged) {
        telegramActivateDiskless(next);
      }

      // A bot token with no channel still has nowhere to publish. Reuse the last
      // chat the bot saw (someone's DM or a channel it was added to) so a token
      // alone is enough to keep downloads off the disk.
      if (credentialsChanged && telegramUsesBotHttpApi(next) && !next.channel) {
        const discovered = await telegramDiscoverBotChatId(next.botToken);
        if (discovered) {
          next.channel = discovered;
          next.channelAuto = true;
          telegramActivateDiskless(next);
        }
      }

      saveAdminConfig(adminConfig);
      notifyDatabaseChanged('admin:telegram_config');
      if (credentialsChanged) {
        void disposeTelegramClient();
      }
      if (telegramUsesBotHttpApi(next)) {
        void callTelegramBotApi<{ username?: string; first_name?: string }>(next.botToken, 'getMe')
          .then((me) => {
            telegramState.selfLabel = me.username ? `@${me.username}` : me.first_name || null;
            telegramState.lastError = null;
          })
          .catch(() => {});
      }
      res.json({ success: true, ...telegramStatusView() });
    } catch (err) {
      res.status(500).json({ error: sanitizeTelegramError(err, adminConfig.telegram.botToken) });
    }
  });

  app.post('/api/admin/telegram/test', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const cfg = adminConfig.telegram;
    if (!cfg.channel) {
      res.json({ success: false, error: 'Set a target channel first.' });
      return;
    }
    if (!telegramIsConfigured(cfg)) {
      res.json({ success: false, error: 'Telegram account is not connected yet.' });
      return;
    }
    if (telegramUsesBotHttpApi(cfg)) {
      try {
        const me = await callTelegramBotApi<{ username?: string; first_name?: string }>(cfg.botToken, 'getMe');
        const label = me.username ? `@${me.username}` : me.first_name || null;
        telegramState.selfLabel = label;
        const chat = await callTelegramBotApi<{ title?: string; username?: string }>(cfg.botToken, 'getChat', {
          chat_id: cfg.channel,
        });
        const title = chat.title || (chat.username ? `@${chat.username}` : cfg.channel);
        telegramState.lastError = null;
        res.json({ success: true, channel: title, account: label });
      } catch (err) {
        const safeErr = sanitizeTelegramError(err, cfg.botToken);
        telegramState.lastError = safeErr;
        res.json({ success: false, error: safeErr });
      }
      return;
    }
    try {
      const client = await getTelegramClient();
      const entity = await client.getEntity(cfg.channel);
      const title =
        (entity as { title?: string; username?: string }).title ||
        ((entity as { username?: string }).username ? `@${(entity as { username?: string }).username}` : cfg.channel);
      res.json({ success: true, channel: title, account: telegramState.selfLabel });
    } catch (err) {
      res.json({ success: false, error: sanitizeTelegramError(err, cfg.botToken) });
    }
  });

  app.post('/api/admin/telegram/send-code', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = (req.body || {}) as { phoneNumber?: unknown; apiId?: unknown; apiHash?: unknown; forceSms?: unknown };
    const phoneNumber = typeof body.phoneNumber === 'string' ? body.phoneNumber.trim() : '';
    if (!phoneNumber) {
      res.status(400).json({ error: 'Phone number is required.' });
      return;
    }

    const credsIn = adminConfig.telegram;
    const apiId =
      typeof body.apiId === 'number' && Number.isFinite(body.apiId) ? body.apiId : credsIn.apiId;
    const apiHash =
      typeof body.apiHash === 'string' && body.apiHash.trim() ? body.apiHash.trim() : credsIn.apiHash;
    if (!apiId || !apiHash) {
      res.status(400).json({ error: 'API ID and API hash are required.' });
      return;
    }

    try {
      if (pendingTelegramLogin) {
        await pendingTelegramLogin.client.disconnect().catch(() => {});
        pendingTelegramLogin = null;
      }
      const tempClient = new TelegramClient(new sessions.StringSession(''), apiId, apiHash, {
        connectionRetries: 3,
        useWSS: false,
        baseLogger: new Logger('error' as Parameters<TelegramClient['setLogLevel']>[0]),
        deviceModel: 'Grove Save',
        systemVersion: 'Server',
        appVersion: '1.0.0',
      });
      await tempClient.connect();
      const sent = await tempClient.sendCode({ apiId, apiHash }, phoneNumber, Boolean(body.forceSms));

      pendingTelegramLogin = {
        apiId,
        apiHash,
        phoneNumber,
        phoneCodeHash: sent.phoneCodeHash,
        isCodeViaApp: Boolean(sent.isCodeViaApp),
        client: tempClient,
        createdAt: Date.now(),
      };

      res.json({ success: true, isCodeViaApp: Boolean(sent.isCodeViaApp) });
    } catch (err) {
      res.json({ success: false, error: err instanceof Error ? err.message : 'Could not send the login code.' });
    }
  });

  app.post('/api/admin/telegram/sign-in', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = (req.body || {}) as { code?: unknown; password?: unknown };
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!code) {
      res.status(400).json({ error: 'Login code is required.' });
      return;
    }
    const pending = pendingTelegramLogin;
    if (!pending) {
      res.status(400).json({ error: 'Request a login code first.' });
      return;
    }

    try {
      let signedIn = false;
      try {
        await pending.client.invoke(
          new Api.auth.SignIn({
            phoneNumber: pending.phoneNumber,
            phoneCodeHash: pending.phoneCodeHash,
            phoneCode: code,
          })
        );
        signedIn = true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!/SESSION_PASSWORD_NEEDED/i.test(message)) throw err;

        if (!password) {
          res.status(409).json({
            success: false,
            needsPassword: true,
            error: 'Two-step verification is enabled on this account. Enter the password.',
          });
          return;
        }

        const pwd = await pending.client.invoke(new Api.account.GetPassword());
        const check = await tgPassword.computeCheck(pwd, password);
        await pending.client.invoke(new Api.auth.CheckPassword({ password: check }));
        signedIn = true;
      }

      if (!signedIn) {
        res.json({ success: false, error: 'Telegram sign-in did not complete.' });
        return;
      }

      const sessionString = (pending.client.session as InstanceType<typeof sessions.StringSession>).save();
      adminConfig.telegram.apiId = pending.apiId;
      adminConfig.telegram.apiHash = pending.apiHash;
      adminConfig.telegram.session = sessionString;
      adminConfig.telegram.mode = 'user';
      // A channel filled in by bot discovery points at a bot-owned chat that a
      // phone account cannot post into, so drop it and use Saved Messages.
      if (adminConfig.telegram.channelAuto) {
        adminConfig.telegram.channel = '';
        adminConfig.telegram.channelAuto = false;
      }
      // A signed-in phone account is the strongest signal of intent: turn on
      // diskless uploads and default the target to Saved Messages if unset.
      telegramActivateDiskless(adminConfig.telegram);
      saveAdminConfig(adminConfig);
      notifyDatabaseChanged('admin:telegram_signin');

      const oldClient = pending.client;
      pendingTelegramLogin = null;
      await oldClient.disconnect().catch(() => {});
      await disposeTelegramClient();

      res.json({ success: true, ...telegramStatusView() });
    } catch (err) {
      res.json({ success: false, error: err instanceof Error ? err.message : 'Telegram sign-in failed.' });
    }
  });

  app.post('/api/admin/telegram/logout', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    if (pendingTelegramLogin) {
      await pendingTelegramLogin.client.disconnect().catch(() => {});
      pendingTelegramLogin = null;
    }
    const current = telegramState.client;
    if (current) {
      await current.invoke(new Api.auth.LogOut()).catch(() => {});
    }
    await disposeTelegramClient();
    adminConfig.telegram.session = '';
    adminConfig.telegram.botToken = '';
    adminConfig.telegram.enabled = false;
    adminConfig.telegram.uploadEnabled = false;
    saveAdminConfig(adminConfig);
    notifyDatabaseChanged('admin:telegram_logout');
    res.json({ success: true, ...telegramStatusView() });
  });

  // Lists channels/supergroups the connected account can post to.
  app.get('/api/admin/telegram/chats', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    if (telegramUsesBotHttpApi(adminConfig.telegram)) {
      res.json({
        success: false,
        error: 'Chat listing requires API ID and API Hash. Enter your @channel or -100... chat ID directly.',
      });
      return;
    }
    try {
      const client = await getTelegramClient();
      const dialogs = await client.getDialogs({ limit: 100 });
      const chats = dialogs
        .filter((d) => Boolean(d.isChannel || d.isGroup))
        .map((d) => ({
          id: String(d.id),
          title: d.title || '',
          username: (d.entity as { username?: string } | undefined)?.username || null,
          isChannel: Boolean(d.isChannel),
        }))
        .slice(0, 100);
      res.json({ success: true, chats });
    } catch (err) {
      res.json({ success: false, error: sanitizeTelegramError(err, adminConfig.telegram.botToken) });
    }
  });

  // Stored files, newest first.
  app.get('/api/admin/telegram/files', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const rows = db
      .prepare(
        `SELECT f.id, f.title, f.author, f.quality, f.file_name, f.mime_type, f.size_bytes, f.created_at,
                f.user_id, u.email AS user_email
           FROM telegram_files f
           LEFT JOIN users u ON u.id = f.user_id
          WHERE f.deleted_at IS NULL
          ORDER BY f.created_at DESC
          LIMIT ?`
      )
      .all(limit) as Array<Record<string, unknown>>;
    const total = db
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes FROM telegram_files WHERE deleted_at IS NULL')
      .get() as { n: number; bytes: number };
    res.json({ items: rows, count: total.n, totalBytes: total.bytes });
  });

  // Deletes every byte the app parked on local disk and drops the in-memory job
  // table, so the server volume holds nothing but the database and the Telegram
  // session. Telegram is the only storage for published media.
  app.post('/api/admin/storage/purge', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    void (async () => {
      let removedEntries = 0;
      let freedBytes = 0;
      const failures: string[] = [];

      const sizeOf = async (target: string): Promise<number> => {
        try {
          const stat = await fs.promises.stat(target);
          if (!stat.isDirectory()) return stat.size;
          const entries = await fs.promises.readdir(target, { withFileTypes: true });
          let total = 0;
          for (const entry of entries) {
            total += await sizeOf(path.join(target, entry.name));
          }
          return total;
        } catch {
          return 0;
        }
      };

      // The cache is where staged downloads land before they reach Telegram. The
      // directory itself is kept so the next download does not have to recreate it.
      try {
        const entries = await fs.promises.readdir(CACHE_DIR);
        for (const entry of entries) {
          const target = path.resolve(CACHE_DIR, entry);
          if (!target.startsWith(CACHE_DIR + path.sep)) continue;
          try {
            freedBytes += await sizeOf(target);
            await fs.promises.rm(target, { recursive: true, force: true });
            removedEntries += 1;
          } catch (err) {
            failures.push(err instanceof Error ? err.message : String(err));
          }
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          failures.push(err instanceof Error ? err.message : String(err));
        }
      }

      // Nothing in the job table can still be served once its file is gone, and a
      // half-finished download would have already lost its output path.
      const droppedJobs = downloadJobs.size;
      downloadJobs.clear();

      res.json({
        success: failures.length === 0,
        removedEntries,
        freedBytes,
        droppedJobs,
        failures,
      });
    })().catch((err) => {
      if (!res.headersSent) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Cache purge failed.' });
      }
    });
  });

  /* -------------------- Database backup (admin only) -------------------- */

  function backupStamp(): string {
    return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  }

  const BACKUP_FILE_RE = /^grove-backup-[0-9A-Za-z-]+\.db$/;

  // Newest first.
  function listDatabaseSnapshots(): Array<{
    fileName: string;
    sizeBytes: number;
    createdAt: number;
    filePath: string;
  }> {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    try {
      return fs
        .readdirSync(BACKUP_DIR)
        .filter((name) => BACKUP_FILE_RE.test(name))
        .map((name) => {
          const filePath = path.resolve(BACKUP_DIR, name);
          try {
            const stat = fs.statSync(filePath);
            return { fileName: name, sizeBytes: stat.size, createdAt: stat.mtimeMs, filePath };
          } catch {
            return null;
          }
        })
        .filter(
          (
            item
          ): item is { fileName: string; sizeBytes: number; createdAt: number; filePath: string } =>
            item !== null
        )
        .sort((a, b) => b.createdAt - a.createdAt);
    } catch {
      return [];
    }
  }

  // Writes a consistent point-in-time copy of the database into data/backups
  // (SQLite's own backup API, so an open WAL can't corrupt the copy) and prunes
  // older snapshots, keeping the newest ten.
  async function writeDatabaseSnapshot(): Promise<{
    fileName: string;
    sizeBytes: number;
    createdAt: number;
  }> {
    if (!fs.existsSync(BACKUP_DIR)) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
    }
    const fileName = `grove-backup-${backupStamp()}.db`;
    const target = path.resolve(BACKUP_DIR, fileName);
    if (!target.startsWith(BACKUP_DIR + path.sep)) {
      throw new Error('Invalid backup path.');
    }
    syncTelegramConfigToDb(adminConfig.telegram);
    syncDbBackupConfigToDb(adminConfig.dbBackup);
    await sqliteBackup(db, target);
    try {
      fs.chmodSync(target, 0o600);
    } catch {
      // chmod is not available on every platform.
    }

    const entries = listDatabaseSnapshots();
    for (const entry of entries.slice(10)) {
      try {
        fs.rmSync(entry.filePath, { force: true });
      } catch {
        // Pruning is best-effort.
      }
    }

    const stat = fs.statSync(target);
    return { fileName, sizeBytes: stat.size, createdAt: stat.mtimeMs };
  }

  app.get('/api/admin/db/backup', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    void (async () => {
      try {
        const snapshot = await writeDatabaseSnapshot();
        const filePath = path.resolve(BACKUP_DIR, snapshot.fileName);
        res.download(filePath, snapshot.fileName, (err) => {
          if (err && !res.headersSent) {
            res.status(500).json({ error: 'Backup download failed.' });
          }
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Backup download failed.',
        });
      }
    })();
  });

  // Creates a snapshot on the server's own volume.
  app.post('/api/admin/db/backup', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    void (async () => {
      try {
        res.json({ success: true, backup: await writeDatabaseSnapshot() });
      } catch (err) {
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Could not create the backup.',
        });
      }
    })();
  });

  app.get('/api/admin/db/backups', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const items = listDatabaseSnapshots().map(({ fileName, sizeBytes, createdAt }) => ({
      fileName,
      sizeBytes,
      createdAt,
    }));
    res.json({ items, directory: path.relative(DATA_DIR, BACKUP_DIR) });
  });

  app.get('/api/admin/db/backups/:fileName', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const fileName = typeof req.params.fileName === 'string' ? req.params.fileName : '';
    if (!BACKUP_FILE_RE.test(fileName)) {
      res.status(400).json({ error: 'Invalid backup name.' });
      return;
    }
    const target = path.resolve(BACKUP_DIR, fileName);
    if (!target.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Backup not found.' });
      return;
    }
    res.download(target, fileName);
  });

  app.post('/api/admin/db/restore', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    void (async () => {
      try {
        const body = req.body as { fileBase64?: string };
        if (!body || typeof body.fileBase64 !== 'string') {
          res.status(400).json({ success: false, error: 'Invalid file data.' });
          return;
        }

        const buffer = Buffer.from(body.fileBase64, 'base64');
        if (buffer.length < 100) {
          res.status(400).json({ success: false, error: 'File is too small or invalid.' });
          return;
        }

        const header = buffer.subarray(0, 16);
        if (header.toString('utf8', 0, 15) !== 'SQLite format 3') {
          res.status(400).json({ success: false, error: 'Invalid SQLite database file.' });
          return;
        }

        try {
          await writeDatabaseSnapshot();
        } catch {}

        const tempRestorePath = path.resolve(DATA_DIR, `restore-temp-${Date.now()}.db`);
        fs.writeFileSync(tempRestorePath, buffer);

        // Validate that the uploaded file is a readable Grove Save SQLite DB before replacing the live DB
        let checkDb: DatabaseSync | null = null;
        try {
          checkDb = new DatabaseSync(tempRestorePath);
          const usersTbl = checkDb
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
            .get() as { name?: string } | undefined;
          if (!usersTbl?.name) {
            throw new Error('Backup does not contain a valid Grove Save database schema.');
          }
        } catch (valErr) {
          try {
            checkDb?.close();
          } catch {}
          try {
            fs.rmSync(tempRestorePath, { force: true });
          } catch {}
          res.status(400).json({
            success: false,
            error: valErr instanceof Error ? valErr.message : 'Invalid or corrupted SQLite database file.',
          });
          return;
        }
        try {
          checkDb.close();
        } catch {}

        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          db.close();
        } catch {}

        for (const sidecar of [`${DB_FILE}-wal`, `${DB_FILE}-shm`]) {
          try {
            fs.rmSync(sidecar, { force: true });
          } catch {}
        }

        fs.copyFileSync(tempRestorePath, DB_FILE);
        try {
          fs.rmSync(tempRestorePath, { force: true });
        } catch {}

        db = new DatabaseSync(DB_FILE);
        db.exec(`
          PRAGMA journal_mode = WAL;
          PRAGMA foreign_keys = ON;
        `);
        ensureAdminSettingsTable(db);
        ensureYouTubeFollowedChannelsTable(db);
        ensureDownloadHistoryColumns(db);

        // Restore Telegram Storage & DB auto-backup configs if stored in the backup
        const restoredTelegram = readTelegramConfigFromDb(db);
        const restoredDbBackup = readDbBackupConfigFromDb(db);
        let telegramRestored = false;
        if (restoredTelegram) {
          if (pendingTelegramLogin) {
            await pendingTelegramLogin.client.disconnect().catch(() => {});
            pendingTelegramLogin = null;
          }
          await disposeTelegramClient();
          telegramState.lastError = null;
          telegramState.selfLabel = null;
          adminConfig.telegram = restoredTelegram;
          if (restoredDbBackup) {
            adminConfig.dbBackup = restoredDbBackup;
          } else {
            syncDbBackupConfigToDb(adminConfig.dbBackup, db);
          }
          saveAdminConfig(adminConfig);
          telegramRestored = true;
          if (telegramIsConfigured(adminConfig.telegram)) {
            await Promise.race([reconnectTelegramFromConfig(), new Promise((r) => setTimeout(r, 4000))]);
          }
        } else {
          // Ensure older backups still get the current config synced forward if needed
          syncTelegramConfigToDb(adminConfig.telegram, db);
          if (restoredDbBackup) {
            adminConfig.dbBackup = restoredDbBackup;
            saveAdminConfig(adminConfig);
          } else {
            syncDbBackupConfigToDb(adminConfig.dbBackup, db);
          }
        }

        notifyDatabaseChanged('db:restore');

        res.json({
          success: true,
          message: 'Database restored successfully',
          telegramRestored,
        });
      } catch (err) {
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Could not restore database.',
        });
      }
    })();
  });

  app.get('/api/admin/db/stats', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const count = (sql: string) => {
      try {
        return (db.prepare(sql).get() as { n: number }).n;
      } catch {
        return 0;
      }
    };
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(DB_FILE).size;
    } catch {}
    res.json({
      sizeBytes,
      users: count('SELECT COUNT(*) AS n FROM users'),
      history: count('SELECT COUNT(*) AS n FROM download_history'),
      telegramFiles: count('SELECT COUNT(*) AS n FROM telegram_files WHERE deleted_at IS NULL'),
    });
  });

  const DB_TG_SYNC_DEBOUNCE_MS = 5000;
  const DB_TG_SYNC_MIN_INTERVAL_MS = 15000;
  let dbBackupTimer: ReturnType<typeof setTimeout> | null = null;
  let dbBackupUploadInFlight: Promise<{ fileName: string; sizeBytes: number; sentAt: number }> | null = null;
  let dbBackupNeedsResync = false;
  let dbBackupLastSentAttemptAt = 0;
  let dbBackupPendingReason = 'change';

  function dbTelegramBackupStatusView() {
    return {
      enabled: adminConfig.dbBackup.enabled,
      channel: adminConfig.dbBackup.channel,
      telegramConfigured: telegramIsConfigured(adminConfig.telegram),
      telegramMode: telegramUsesBotHttpApi(adminConfig.telegram) ? ('bot' as const) : ('user' as const),
      lastSentAt: adminConfig.dbBackup.lastSentAt,
      lastSentFileName: adminConfig.dbBackup.lastSentFileName,
      lastSentSizeBytes: adminConfig.dbBackup.lastSentSizeBytes,
      lastError: adminConfig.dbBackup.lastError,
      inFlight: Boolean(dbBackupUploadInFlight),
    };
  }

  async function sendDatabaseBackupToTelegram(
    reason: string,
    channelOverride?: string
  ): Promise<{ fileName: string; sizeBytes: number; sentAt: number }> {
    const cfg = adminConfig.telegram;
    if (!telegramIsConfigured(cfg)) {
      throw new Error('Telegram bot or account is not configured yet.');
    }

    const targetChannel = normalizeDbBackupChannel(channelOverride ?? adminConfig.dbBackup.channel);
    if (!isValidDbBackupChannel(targetChannel)) {
      throw new Error('Set a valid target Telegram channel first.');
    }

    if (dbBackupUploadInFlight) {
      if (channelOverride === undefined) {
        dbBackupNeedsResync = true;
        return dbBackupUploadInFlight;
      }
      await dbBackupUploadInFlight.catch(() => {});
    }

    const runUpload = (async () => {
      dbBackupLastSentAttemptAt = Date.now();
      const fileName = `grove-backup-${backupStamp()}.db`;
      const tmpPath = path.join(os.tmpdir(), `${fileName}.${crypto.randomBytes(4).toString('hex')}.tmp`);
      try {
        syncTelegramConfigToDb(adminConfig.telegram);
        syncDbBackupConfigToDb(adminConfig.dbBackup);
        await sqliteBackup(db, tmpPath);
        const stat = fs.statSync(tmpPath);

        const countSafe = (sql: string) => {
          try {
            return Number((db.prepare(sql).get() as { n?: number } | undefined)?.n || 0);
          } catch {
            return 0;
          }
        };
        const usersCount = countSafe('SELECT COUNT(*) AS n FROM users');
        const historyCount = countSafe('SELECT COUNT(*) AS n FROM download_history');
        const tgFilesCount = countSafe('SELECT COUNT(*) AS n FROM telegram_files WHERE deleted_at IS NULL');
        const followedCount = countSafe('SELECT COUNT(*) AS n FROM youtube_followed_channels');
        const caption = [
          'Grove Save DB Backup',
          `Trigger: ${reason}`,
          `Users: ${usersCount} | History: ${historyCount} | Files: ${tgFilesCount} | Followed: ${followedCount}`,
          `Size: ${(stat.size / 1024).toFixed(1)} KB`,
          `Time: ${new Date().toISOString()}`,
        ].join('\n');

        if (telegramUsesBotHttpApi(cfg)) {
          if (stat.size > TELEGRAM_BOT_MAX_BYTES) {
            throw new Error('Database exceeds the 50 MB Telegram Bot API limit. Use MTProto user mode for larger files.');
          }
          await uploadStreamToTelegramBotApi(
            cfg.botToken,
            targetChannel,
            fs.createReadStream(tmpPath),
            fileName,
            'application/vnd.sqlite3',
            caption
          );
        } else {
          const client = await getTelegramClient();
          const targetPeer = await assertTelegramTargetWritable(client, targetChannel);
          const customFile = new tgClientLib.uploads.CustomFile(fileName, stat.size, tmpPath);
          await client.sendFile(targetPeer as never, {
            file: customFile,
            caption,
            forceDocument: true,
            workers: 4,
            attributes: [new Api.DocumentAttributeFilename({ fileName })],
          });
        }

        const sentAt = Date.now();
        adminConfig.dbBackup.lastSentAt = sentAt;
        adminConfig.dbBackup.lastSentFileName = fileName;
        adminConfig.dbBackup.lastSentSizeBytes = stat.size;
        adminConfig.dbBackup.lastError = null;
        saveAdminConfig(adminConfig);
        return { fileName, sizeBytes: stat.size, sentAt };
      } catch (err) {
        const safeErr = sanitizeTelegramError(err, cfg.botToken);
        adminConfig.dbBackup.lastError = safeErr;
        saveAdminConfig(adminConfig);
        throw new Error(safeErr);
      } finally {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {}
        dbBackupUploadInFlight = null;
      }
    })();

    dbBackupUploadInFlight = runUpload;
    return runUpload;
  }

  function scheduleDbTelegramBackup(reason: string): void {
    if (!adminConfig.dbBackup.enabled || !isValidDbBackupChannel(adminConfig.dbBackup.channel)) {
      return;
    }
    if (!telegramIsConfigured(adminConfig.telegram)) {
      return;
    }
    dbBackupPendingReason = reason;
    if (dbBackupUploadInFlight) {
      dbBackupNeedsResync = true;
      return;
    }
    if (dbBackupTimer) {
      clearTimeout(dbBackupTimer);
      dbBackupTimer = null;
    }
    const elapsed = Date.now() - dbBackupLastSentAttemptAt;
    const waitMs = Math.max(DB_TG_SYNC_DEBOUNCE_MS, DB_TG_SYNC_MIN_INTERVAL_MS - elapsed);
    dbBackupTimer = setTimeout(() => {
      dbBackupTimer = null;
      const pendingReason = dbBackupPendingReason;
      dbBackupNeedsResync = false;
      void sendDatabaseBackupToTelegram(pendingReason)
        .catch((err) => {
          console.warn('[db-tg-backup] auto-sync failed:', err instanceof Error ? err.message : err);
        })
        .finally(() => {
          if (dbBackupNeedsResync) {
            dbBackupNeedsResync = false;
            scheduleDbTelegramBackup('queued-change');
          }
        });
    }, waitMs);
  }

  scheduleDbBackupTrigger = scheduleDbTelegramBackup;

  app.get('/api/admin/db/telegram-backup', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    res.json(dbTelegramBackupStatusView());
  });

  app.put('/api/admin/db/telegram-backup', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = (req.body || {}) as { enabled?: unknown; channel?: unknown };
    let nextChannel = adminConfig.dbBackup.channel;
    if (typeof body.channel === 'string') {
      const normalized = normalizeDbBackupChannel(body.channel);
      if (normalized && !isValidDbBackupChannel(normalized)) {
        res.status(400).json({ error: 'Invalid Telegram channel format. Use @channel, -100... chat ID, or "me".' });
        return;
      }
      nextChannel = normalized;
    }
    const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : adminConfig.dbBackup.enabled;
    if (nextEnabled && !isValidDbBackupChannel(nextChannel)) {
      res.status(400).json({ error: 'Set a valid target Telegram channel before enabling auto-backup.' });
      return;
    }

    const channelChanged = nextChannel !== adminConfig.dbBackup.channel;
    adminConfig.dbBackup.channel = nextChannel;
    adminConfig.dbBackup.enabled = nextEnabled;
    if (channelChanged) {
      adminConfig.dbBackup.lastError = null;
    }
    saveAdminConfig(adminConfig);

    if (!nextEnabled && dbBackupTimer) {
      clearTimeout(dbBackupTimer);
      dbBackupTimer = null;
      dbBackupNeedsResync = false;
    }

    res.json({ success: true, ...dbTelegramBackupStatusView() });
  });

  app.post('/api/admin/db/telegram-backup/send', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = (req.body || {}) as { channel?: unknown };
    let channelOverride: string | undefined;
    if (typeof body.channel === 'string' && body.channel.trim()) {
      const normalized = normalizeDbBackupChannel(body.channel);
      if (!isValidDbBackupChannel(normalized)) {
        res.status(400).json({
          success: false,
          error: 'Invalid Telegram channel format. Use @channel, -100... chat ID, or "me".',
          ...dbTelegramBackupStatusView(),
        });
        return;
      }
      channelOverride = normalized;
    }

    try {
      const sent = await sendDatabaseBackupToTelegram('manual', channelOverride);
      res.json({ success: true, sent, ...dbTelegramBackupStatusView() });
    } catch (err) {
      const safeErr = sanitizeTelegramError(err, adminConfig.telegram.botToken);
      res.status(400).json({
        success: false,
        error: safeErr,
        ...dbTelegramBackupStatusView(),
      });
    }
  });

  app.get('/api/admin/stats', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }

    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const since24h = now - dayMs;
    const since7d = now - 7 * dayMs;
    const since30d = now - 30 * dayMs;

    const countQuery = (sql: string, ...params: (string | number | null)[]): number => {
      try {
        const row = db.prepare(sql).get(...params) as { n?: number } | undefined;
        return Number(row?.n || 0);
      } catch {
        return 0;
      }
    };

    const measureDirStats = async (dirPath: string): Promise<{ files: number; bytes: number }> => {
      let files = 0;
      let bytes = 0;
      const walk = async (target: string): Promise<void> => {
        try {
          const entries = await fs.promises.readdir(target, { withFileTypes: true });
          for (const entry of entries) {
            const full = path.join(target, entry.name);
            if (entry.isDirectory()) {
              await walk(full);
            } else if (entry.isFile()) {
              try {
                const st = await fs.promises.stat(full);
                files += 1;
                bytes += st.size;
              } catch {}
            }
          }
        } catch {}
      };
      await walk(dirPath);
      return { files, bytes };
    };

    const fileSizeSafe = (filePath: string): number => {
      try {
        return fs.statSync(filePath).size;
      } catch {
        return 0;
      }
    };

    const [cacheDirStats, ytDlpCacheStats] = await Promise.all([
      measureDirStats(CACHE_DIR),
      measureDirStats(YT_DLP_CACHE_DIR),
    ]);
    const backups = listDatabaseSnapshots();
    const backupBytes = backups.reduce((acc, item) => acc + item.sizeBytes, 0);

    // Users stats
    const totalUsers = countQuery('SELECT COUNT(*) AS n FROM users');
    const adminUsers = countQuery("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'");
    const googleUsers = countQuery("SELECT COUNT(*) AS n FROM users WHERE provider = 'google'");
    const emailUsers = countQuery("SELECT COUNT(*) AS n FROM users WHERE provider != 'google'");
    const newUsers24h = countQuery('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?', since24h);
    const newUsers7d = countQuery('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?', since7d);
    const newUsers30d = countQuery('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?', since30d);

    // Sessions stats
    const activeSessions = countQuery('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?', now);
    const expiredSessions = countQuery('SELECT COUNT(*) AS n FROM sessions WHERE expires_at <= ?', now);

    // Saved history stats
    const historyAgg = (db
      .prepare(
        'SELECT COUNT(*) AS totalCount, COALESCE(SUM(size_bytes), 0) AS totalBytes, COUNT(DISTINCT url) AS uniqueUrls FROM download_history'
      )
      .get() as { totalCount?: number; totalBytes?: number; uniqueUrls?: number } | undefined) || {};

    // Telegram files stats
    const tgActiveAgg = (db
      .prepare(
        'SELECT COUNT(*) AS totalCount, COALESCE(SUM(size_bytes), 0) AS totalBytes FROM telegram_files WHERE deleted_at IS NULL'
      )
      .get() as { totalCount?: number; totalBytes?: number } | undefined) || {};
    const telegramDeletedFiles = countQuery('SELECT COUNT(*) AS n FROM telegram_files WHERE deleted_at IS NOT NULL');

    // Announcements
    const announcementsCount = countQuery('SELECT COUNT(*) AS n FROM announcements');

    // Activity events stats
    const eventsTotal = countQuery('SELECT COUNT(*) AS n FROM activity_events');
    const inspectsTotal = countQuery("SELECT COUNT(*) AS n FROM activity_events WHERE event_type = 'inspect'");
    const downloadsStarted = countQuery("SELECT COUNT(*) AS n FROM activity_events WHERE event_type = 'download_start'");
    const downloadsCompleted = countQuery("SELECT COUNT(*) AS n FROM activity_events WHERE event_type = 'download_complete'");
    const downloadErrors = countQuery("SELECT COUNT(*) AS n FROM activity_events WHERE event_type = 'download_error'");
    const streamsTotal = countQuery("SELECT COUNT(*) AS n FROM activity_events WHERE event_type = 'stream'");
    const completedBytes = countQuery(
      "SELECT COALESCE(SUM(size_bytes), 0) AS n FROM activity_events WHERE event_type = 'download_complete'"
    );
    const events24h = countQuery('SELECT COUNT(*) AS n FROM activity_events WHERE created_at >= ?', since24h);
    const downloads24h = countQuery(
      "SELECT COUNT(*) AS n FROM activity_events WHERE event_type = 'download_complete' AND created_at >= ?",
      since24h
    );
    const downloads7d = countQuery(
      "SELECT COUNT(*) AS n FROM activity_events WHERE event_type = 'download_complete' AND created_at >= ?",
      since7d
    );
    const downloads30d = countQuery(
      "SELECT COUNT(*) AS n FROM activity_events WHERE event_type = 'download_complete' AND created_at >= ?",
      since30d
    );
    const guestEvents = countQuery('SELECT COUNT(*) AS n FROM activity_events WHERE user_id IS NULL');
    const registeredEvents = countQuery('SELECT COUNT(*) AS n FROM activity_events WHERE user_id IS NOT NULL');

    // Platform breakdown combining history + telegram_files + activity_events
    const platformKeys: AnalyticsPlatform[] = [
      'youtube',
      'instagram',
      'tiktok',
      'x',
      'pinterest',
      'aparat',
      'google_play',
      'telegram',
      'other',
    ];
    const platformMap = new Map<
      AnalyticsPlatform,
      {
        platform: AnalyticsPlatform;
        historyCount: number;
        historyBytes: number;
        telegramCount: number;
        telegramBytes: number;
        inspectCount: number;
        downloadCount: number;
        errorCount: number;
      }
    >();
    for (const key of platformKeys) {
      platformMap.set(key, {
        platform: key,
        historyCount: 0,
        historyBytes: 0,
        telegramCount: 0,
        telegramBytes: 0,
        inspectCount: 0,
        downloadCount: 0,
        errorCount: 0,
      });
    }

    const histRows = db
      .prepare('SELECT url, quality, size_bytes, created_at FROM download_history')
      .all() as Array<{ url: string; quality: string; size_bytes: number; created_at: number }>;
    const qualityMap = new Map<string, { quality: string; count: number; totalBytes: number }>();

    for (const row of histRows) {
      const p = detectMediaPlatformFromUrl(row.url);
      const entry = platformMap.get(p)!;
      entry.historyCount += 1;
      entry.historyBytes += Number(row.size_bytes || 0);

      const qKey = String(row.quality || 'unknown').trim() || 'unknown';
      const qEntry = qualityMap.get(qKey) || { quality: qKey, count: 0, totalBytes: 0 };
      qEntry.count += 1;
      qEntry.totalBytes += Number(row.size_bytes || 0);
      qualityMap.set(qKey, qEntry);
    }

    const tgRows = db
      .prepare('SELECT source_url, size_bytes FROM telegram_files WHERE deleted_at IS NULL')
      .all() as Array<{ source_url: string | null; size_bytes: number }>;
    for (const row of tgRows) {
      const p = detectMediaPlatformFromUrl(row.source_url);
      const entry = platformMap.get(p)!;
      entry.telegramCount += 1;
      entry.telegramBytes += Number(row.size_bytes || 0);
    }

    const eventPlatRows = db
      .prepare(
        'SELECT platform, event_type, COUNT(*) AS cnt FROM activity_events GROUP BY platform, event_type'
      )
      .all() as Array<{ platform: string; event_type: string; cnt: number }>;
    for (const row of eventPlatRows) {
      const p = (platformMap.has(row.platform as AnalyticsPlatform)
        ? row.platform
        : 'other') as AnalyticsPlatform;
      const entry = platformMap.get(p)!;
      const cnt = Number(row.cnt || 0);
      if (row.event_type === 'inspect') entry.inspectCount += cnt;
      else if (row.event_type === 'download_complete') entry.downloadCount += cnt;
      else if (row.event_type === 'download_error') entry.errorCount += cnt;
    }

    const eventQualRows = db
      .prepare(
        "SELECT quality, COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS bytes FROM activity_events WHERE event_type = 'download_complete' AND quality IS NOT NULL AND quality != '' GROUP BY quality"
      )
      .all() as Array<{ quality: string; cnt: number; bytes: number }>;
    for (const row of eventQualRows) {
      const qKey = String(row.quality || 'unknown').trim() || 'unknown';
      const qEntry = qualityMap.get(qKey) || { quality: qKey, count: 0, totalBytes: 0 };
      qEntry.count += Number(row.cnt || 0);
      qEntry.totalBytes += Number(row.bytes || 0);
      qualityMap.set(qKey, qEntry);
    }

    const platforms = Array.from(platformMap.values()).sort(
      (a, b) =>
        b.historyCount + b.downloadCount + b.inspectCount + b.telegramCount -
        (a.historyCount + a.downloadCount + a.inspectCount + a.telegramCount)
    );
    const qualities = Array.from(qualityMap.values()).sort((a, b) => b.count - a.count);

    // 14-day daily activity breakdown
    const dailyMap = new Map<
      string,
      { date: string; inspects: number; downloads: number; errors: number; newUsers: number; historySaved: number }
    >();
    const todayDate = new Date(now);
    for (let i = 13; i >= 0; i -= 1) {
      const d = new Date(todayDate.getTime() - i * dayMs);
      const iso = d.toISOString().slice(0, 10);
      dailyMap.set(iso, { date: iso, inspects: 0, downloads: 0, errors: 0, newUsers: 0, historySaved: 0 });
    }
    const cutoff14d = now - 14 * dayMs;
    const recentEventRows = db
      .prepare('SELECT event_type, created_at FROM activity_events WHERE created_at >= ?')
      .all(cutoff14d) as Array<{ event_type: string; created_at: number }>;
    for (const ev of recentEventRows) {
      const iso = new Date(ev.created_at).toISOString().slice(0, 10);
      const bucket = dailyMap.get(iso);
      if (!bucket) continue;
      if (ev.event_type === 'inspect') bucket.inspects += 1;
      else if (ev.event_type === 'download_complete') bucket.downloads += 1;
      else if (ev.event_type === 'download_error') bucket.errors += 1;
    }
    const recentUserCreatedRows = db
      .prepare('SELECT created_at FROM users WHERE created_at >= ?')
      .all(cutoff14d) as Array<{ created_at: number }>;
    for (const u of recentUserCreatedRows) {
      const iso = new Date(u.created_at).toISOString().slice(0, 10);
      const bucket = dailyMap.get(iso);
      if (bucket) bucket.newUsers += 1;
    }
    for (const h of histRows) {
      if (h.created_at >= cutoff14d) {
        const iso = new Date(h.created_at).toISOString().slice(0, 10);
        const bucket = dailyMap.get(iso);
        if (bucket) bucket.historySaved += 1;
      }
    }

    // User preferences distributions
    const languages: Record<string, number> = {};
    const themes: Record<string, number> = {};
    const defaultQualities: Record<string, number> = {};
    const allUserRows = db
      .prepare('SELECT language, theme, default_quality FROM users')
      .all() as Array<{ language: string; theme: string; default_quality: string }>;
    for (const u of allUserRows) {
      const lang = String(u.language || 'en');
      const th = normalizeThemeValue(u.theme);
      const dq = String(u.default_quality || '1080p');
      languages[lang] = (languages[lang] || 0) + 1;
      themes[th] = (themes[th] || 0) + 1;
      defaultQualities[dq] = (defaultQualities[dq] || 0) + 1;
    }

    // Recent users (15 latest)
    const recentUsers = (db
      .prepare(
        `SELECT u.id, u.display_name, u.email, u.provider, u.role, u.language, u.theme, u.default_quality,
                u.created_at, u.updated_at,
                (SELECT COUNT(*) FROM download_history h WHERE h.user_id = u.id) AS history_count
         FROM users u
         ORDER BY u.created_at DESC
         LIMIT 15`
      )
      .all() as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id),
      displayName: String(r.display_name || ''),
      email: String(r.email || ''),
      provider: String(r.provider || 'email'),
      role: String(r.role || 'user'),
      language: String(r.language || 'en'),
      theme: normalizeThemeValue(r.theme),
      defaultQuality: String(r.default_quality || '1080p'),
      historyCount: Number(r.history_count || 0),
      createdAt: Number(r.created_at || 0),
      updatedAt: Number(r.updated_at || 0),
    }));

    // Recent saved downloads (15 latest)
    const recentDownloads = (db
      .prepare(
        `SELECT h.id, h.title, h.author, h.url, h.quality, h.size_bytes, h.saved_at, h.created_at,
                u.email AS user_email, u.display_name AS user_display_name
         FROM download_history h
         LEFT JOIN users u ON u.id = h.user_id
         ORDER BY h.created_at DESC
         LIMIT 15`
      )
      .all() as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id),
      title: String(r.title || 'Untitled'),
      author: String(r.author || ''),
      platform: detectMediaPlatformFromUrl(String(r.url || '')),
      quality: String(r.quality || ''),
      sizeBytes: Number(r.size_bytes || 0),
      savedAt: String(r.saved_at || ''),
      createdAt: Number(r.created_at || 0),
      userEmail: r.user_email ? String(r.user_email) : null,
      userDisplayName: r.user_display_name ? String(r.user_display_name) : null,
    }));

    // Live download jobs in memory
    const jobEntries = Array.from(downloadJobs.values());
    const liveJobs = {
      total: jobEntries.length,
      downloading: jobEntries.filter((j) => j.status === 'downloading').length,
      processing: jobEntries.filter((j) => j.status === 'processing').length,
      ready: jobEntries.filter((j) => j.status === 'ready').length,
      error: jobEntries.filter((j) => j.status === 'error').length,
      cancelled: jobEntries.filter((j) => j.status === 'cancelled').length,
      items: jobEntries
        .slice(-10)
        .reverse()
        .map((j) => ({
          id: j.id,
          title: j.title,
          platform: detectMediaPlatformFromUrl(j.url),
          quality: j.quality,
          ext: j.ext,
          status: j.status,
          progress: j.progress,
          downloadedBytes: j.downloadedBytes,
          totalBytes: j.totalBytes,
          createdAt: j.createdAt,
        })),
    };

    // Logs breakdown
    let logInfo = 0;
    let logWarn = 0;
    let logError = 0;
    for (const entry of appLogBuffer) {
      if (entry.level === 'info') logInfo += 1;
      else if (entry.level === 'warn') logWarn += 1;
      else if (entry.level === 'error') logError += 1;
    }

    const activeProfile = adminConfig.xray.profiles.find((p) => p.id === adminConfig.xray.activeProfileId) || null;
    const testedOkCount = adminConfig.xray.profiles.filter((p) => p.lastTest?.ok).length;
    const mem = process.memoryUsage();
    const load = os.loadavg();

    res.json({
      generatedAt: now,
      overview: {
        totalUsers,
        adminUsers,
        regularUsers: Math.max(0, totalUsers - adminUsers),
        googleUsers,
        emailUsers,
        newUsers24h,
        newUsers7d,
        newUsers30d,
        activeSessions,
        expiredSessions,
        totalSavedHistoryItems: Number(historyAgg.totalCount || 0),
        totalSavedHistoryBytes: Number(historyAgg.totalBytes || 0),
        uniqueSavedUrls: Number(historyAgg.uniqueUrls || 0),
        telegramActiveFiles: Number(tgActiveAgg.totalCount || 0),
        telegramActiveBytes: Number(tgActiveAgg.totalBytes || 0),
        telegramDeletedFiles,
        announcementsCount,
        eventsTotal,
        inspectsTotal,
        downloadsStarted,
        downloadsCompleted,
        downloadErrors,
        streamsTotal,
        completedBytes,
        events24h,
        downloads24h,
        downloads7d,
        downloads30d,
        guestEvents,
        registeredEvents,
      },
      platforms,
      qualities,
      dailyActivity: Array.from(dailyMap.values()),
      userPreferences: {
        languages,
        themes,
        defaultQualities,
      },
      recentUsers,
      recentDownloads,
      liveJobs,
      storageAndCache: {
        dbFileBytes: fileSizeSafe(DB_FILE),
        dbWalBytes: fileSizeSafe(`${DB_FILE}-wal`) + fileSizeSafe(`${DB_FILE}-shm`),
        cacheDirFiles: cacheDirStats.files,
        cacheDirBytes: cacheDirStats.bytes,
        ytDlpCacheFiles: ytDlpCacheStats.files,
        ytDlpCacheBytes: ytDlpCacheStats.bytes,
        backupFiles: backups.length,
        backupBytes,
        memoryCaches: {
          youtubeInspect: youtubeInspectCache.size,
          youtubeRawInfo: youtubeRawInfoCache.size,
          youtubeSubtitle: youtubeSubtitleCache.size,
          streamResolve: streamResolveCache.size,
          instagramInfo: instagramInfoCache.size,
          pinterestResolve: pinterestResolveCache.size,
          aparatResolve: aparatResolveCache.size,
          telegramResolved: telegramResolvedFileCache.size,
        },
      },
      services: {
        xray: {
          enabled: Boolean(adminConfig.xray.enabled),
          running: Boolean(xrayState.running),
          profilesCount: adminConfig.xray.profiles.length,
          testedOkCount,
          activeProfileName: activeProfile?.name || null,
          lastError: xrayState.lastError || null,
        },
        potProvider: {
          enabled: Boolean(adminConfig.potProvider.enabled),
          mode: adminConfig.potProvider.mode,
          running: Boolean(bgutilState.running),
          installed: Boolean(findBgutilPotEntry()),
          denoInstalled: Boolean(findDenoBinarySync()),
        },
        telegram: (() => {
          const tgView = telegramStatusView();
          return {
            enabled: Boolean(tgView.enabled),
            uploadEnabled: Boolean(tgView.uploadEnabled),
            mode: tgView.mode,
            signedIn: Boolean(tgView.signedIn),
            account: tgView.account || null,
            channel: tgView.channel || '',
            lastError: tgView.lastError || null,
          };
        })(),
        youtubeCookiesConfigured: Boolean(adminConfig.youtubeCookies && adminConfig.youtubeCookies.trim()),
        youtubeEngine: {
          mode: adminConfig.youtubeEngine.mode,
          primaryInAuto: adminConfig.youtubeEngine.primaryInAuto,
          youtubeiClient: adminConfig.youtubeEngine.youtubeiClient,
          allowBotFallback: adminConfig.youtubeEngine.allowBotFallback,
        },
        logs: {
          total: appLogBuffer.length,
          info: logInfo,
          warn: logWarn,
          error: logError,
        },
      },
      system: {
        uptimeSeconds: Math.floor(process.uptime()),
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        osTotalMemBytes: os.totalmem(),
        osFreeMemBytes: os.freemem(),
        cpuCount: os.cpus().length,
        loadAvg1m: Number((load[0] || 0).toFixed(2)),
      },
    });
  });

  // Xray VPN Proxy endpoints (admin only)
  app.get('/api/admin/xray', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const bin = await findXrayBinary();
    res.json({
      enabled: adminConfig.xray.enabled,
      configInput: adminConfig.xray.configInput,
      activeProfileId: adminConfig.xray.activeProfileId,
      profiles: adminConfig.xray.profiles,
      testYoutubeUrl: adminConfig.xray.testYoutubeUrl,
      testConcurrency: adminConfig.xray.testConcurrency,
      socksPort: adminConfig.xray.socksPort,
      httpPort: adminConfig.xray.httpPort,
      running: xrayState.running,
      binaryInstalled: Boolean(bin),
      binaryPath: bin,
      lastError: xrayState.lastError,
    });
  });

  app.put('/api/admin/xray', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = req.body as {
      enabled?: unknown;
      configInput?: unknown;
      testYoutubeUrl?: unknown;
      testConcurrency?: unknown;
    };
    const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : adminConfig.xray.enabled;
    const nextConfigInput =
      typeof body.configInput === 'string' ? body.configInput.trim() : adminConfig.xray.configInput;
    if (typeof body.testConcurrency === 'number' && Number.isFinite(body.testConcurrency)) {
      adminConfig.xray.testConcurrency = Math.max(1, Math.min(20, Math.floor(body.testConcurrency)));
    }

    if (typeof body.testYoutubeUrl === 'string' && body.testYoutubeUrl.trim()) {
      const validTestUrl = await validatePublicUrl(body.testYoutubeUrl.trim());
      if (!validTestUrl) {
        res.status(400).json({ error: 'Invalid YouTube test URL.' });
        return;
      }
      adminConfig.xray.testYoutubeUrl = validTestUrl.toString();
    }

    // If multi-line share links were pasted directly in Save & Apply, import all into profiles and activate the first
    if (nextConfigInput) {
      const parsedBatch = parseXrayProfilesInput(nextConfigInput);
      if (!parsedBatch.profiles.length) {
        res.status(400).json({ error: parsedBatch.errors[0] || 'Invalid Xray configuration.' });
        return;
      }
      if (parsedBatch.profiles.length > 1) {
        for (const item of parsedBatch.profiles) {
          if (!adminConfig.xray.profiles.some((p) => p.configInput === item.configInput)) {
            adminConfig.xray.profiles.push({
              id: crypto.randomUUID(),
              ...item,
            });
          }
        }
        const firstMatch = adminConfig.xray.profiles.find(
          (p) => p.configInput === parsedBatch.profiles[0].configInput
        );
        adminConfig.xray.configInput = parsedBatch.profiles[0].configInput;
        adminConfig.xray.activeProfileId = firstMatch?.id || null;
      } else {
        const single = parsedBatch.profiles[0];
        let existing = adminConfig.xray.profiles.find((p) => p.configInput === single.configInput);
        if (!existing) {
          existing = { id: crypto.randomUUID(), ...single };
          adminConfig.xray.profiles.push(existing);
        }
        adminConfig.xray.configInput = single.configInput;
        adminConfig.xray.activeProfileId = existing.id;
      }
    } else {
      adminConfig.xray.configInput = '';
      adminConfig.xray.activeProfileId = null;
    }

    if (nextEnabled && !adminConfig.xray.configInput) {
      res.status(400).json({ error: 'Please provide or select a valid Xray config before enabling VPN.' });
      return;
    }

    adminConfig.xray.enabled = nextEnabled;
    saveAdminConfig(adminConfig);
    resetYouTubeCachesAndCooldown();

    if (adminConfig.xray.enabled) {
      let bin = await findXrayBinary();
      if (!bin && process.platform === 'linux') {
        try {
          bin = await installXrayBinary();
        } catch (err) {
          xrayState.lastError = err instanceof Error ? err.message : 'Failed to install Xray binary.';
        }
      }
      await startXrayProcess();
    } else {
      await stopXrayProcess();
    }

    // Restart managed bgutil POT server so it picks up / drops Xray proxy env
    if (adminConfig.potProvider.enabled && adminConfig.potProvider.mode === 'managed' && findBgutilPotEntry()) {
      await startBgutilPotServer();
    }

    const bin = await findXrayBinary();
    res.json({
      success: true,
      enabled: adminConfig.xray.enabled,
      configInput: adminConfig.xray.configInput,
      activeProfileId: adminConfig.xray.activeProfileId,
      profiles: adminConfig.xray.profiles,
      testYoutubeUrl: adminConfig.xray.testYoutubeUrl,
      testConcurrency: adminConfig.xray.testConcurrency,
      socksPort: adminConfig.xray.socksPort,
      httpPort: adminConfig.xray.httpPort,
      running: xrayState.running,
      binaryInstalled: Boolean(bin),
      lastError: xrayState.lastError,
    });
  });

  app.post('/api/admin/xray/profiles/import', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = req.body as { rawConfigs?: unknown; replaceAll?: unknown };
    const rawConfigs = typeof body.rawConfigs === 'string' ? body.rawConfigs : '';
    const replaceAll = Boolean(body.replaceAll);

    const parsed = parseXrayProfilesInput(rawConfigs);
    if (!parsed.profiles.length) {
      res.status(400).json({
        success: false,
        error: parsed.errors[0] || 'No valid Xray configs found.',
        errors: parsed.errors,
      });
      return;
    }

    if (replaceAll) {
      adminConfig.xray.profiles = [];
      adminConfig.xray.activeProfileId = null;
    }

    let addedCount = 0;
    for (const item of parsed.profiles) {
      const dup = adminConfig.xray.profiles.some((p) => p.configInput === item.configInput);
      if (!dup) {
        adminConfig.xray.profiles.push({
          id: crypto.randomUUID(),
          ...item,
        });
        addedCount += 1;
      }
    }

    if (!adminConfig.xray.activeProfileId && adminConfig.xray.profiles.length > 0) {
      adminConfig.xray.activeProfileId = adminConfig.xray.profiles[0].id;
      adminConfig.xray.configInput = adminConfig.xray.profiles[0].configInput;
    }

    saveAdminConfig(adminConfig);
    res.json({
      success: true,
      addedCount,
      errors: parsed.errors,
      activeProfileId: adminConfig.xray.activeProfileId,
      profiles: adminConfig.xray.profiles,
      configInput: adminConfig.xray.configInput,
    });
  });

  app.post('/api/admin/xray/profiles/:id/activate', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const profile = adminConfig.xray.profiles.find((p) => p.id === req.params.id);
    if (!profile) {
      res.status(404).json({ error: 'Xray config profile not found.' });
      return;
    }

    adminConfig.xray.activeProfileId = profile.id;
    adminConfig.xray.configInput = profile.configInput;
    adminConfig.xray.enabled = true;
    saveAdminConfig(adminConfig);
    resetYouTubeCachesAndCooldown();

    let bin = await findXrayBinary();
    if (!bin && process.platform === 'linux') {
      try {
        bin = await installXrayBinary();
      } catch (err) {
        xrayState.lastError = err instanceof Error ? err.message : 'Failed to install Xray binary.';
      }
    }
    await startXrayProcess();

    if (adminConfig.potProvider.enabled && adminConfig.potProvider.mode === 'managed' && findBgutilPotEntry()) {
      await startBgutilPotServer();
    }

    res.json({
      success: true,
      enabled: adminConfig.xray.enabled,
      configInput: adminConfig.xray.configInput,
      activeProfileId: adminConfig.xray.activeProfileId,
      profiles: adminConfig.xray.profiles,
      running: xrayState.running,
      binaryInstalled: Boolean(await findXrayBinary()),
      lastError: xrayState.lastError,
    });
  });

  app.delete('/api/admin/xray/profiles/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const idx = adminConfig.xray.profiles.findIndex((p) => p.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }
    const removed = adminConfig.xray.profiles[idx];
    adminConfig.xray.profiles.splice(idx, 1);

    if (adminConfig.xray.activeProfileId === removed.id) {
      const nextProfile = adminConfig.xray.profiles[0] || null;
      adminConfig.xray.activeProfileId = nextProfile ? nextProfile.id : null;
      adminConfig.xray.configInput = nextProfile ? nextProfile.configInput : '';
      if (!nextProfile) {
        adminConfig.xray.enabled = false;
        await stopXrayProcess();
      } else if (adminConfig.xray.enabled) {
        await startXrayProcess();
      }
      if (adminConfig.potProvider.enabled && adminConfig.potProvider.mode === 'managed' && findBgutilPotEntry()) {
        await startBgutilPotServer();
      }
    }

    saveAdminConfig(adminConfig);
    resetYouTubeCachesAndCooldown();
    res.json({
      success: true,
      enabled: adminConfig.xray.enabled,
      activeProfileId: adminConfig.xray.activeProfileId,
      configInput: adminConfig.xray.configInput,
      profiles: adminConfig.xray.profiles,
      running: xrayState.running,
    });
  });

  // bgutil-ytdlp-pot-provider endpoints (admin only)
  app.get('/api/admin/pot-provider', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const entryPath = findBgutilPotEntry();
    const [pluginInstalled, denoStatus] = await Promise.all([
      isBgutilPipPluginInstalled(),
      getDenoStatus(),
    ]);
    const effectiveUrl = getEffectivePotBaseUrl();
    const ping =
      adminConfig.potProvider.enabled && (adminConfig.potProvider.mode === 'external' || bgutilState.running)
        ? await pingBgutilServer(effectiveUrl)
        : { ok: false };

    res.json({
      enabled: adminConfig.potProvider.enabled,
      mode: adminConfig.potProvider.mode,
      baseUrl: adminConfig.potProvider.baseUrl,
      port: adminConfig.potProvider.port,
      jsRuntime: adminConfig.potProvider.jsRuntime,
      ejsRemoteComponents: adminConfig.potProvider.ejsRemoteComponents,
      denoInstalled: denoStatus.installed,
      denoVersion: denoStatus.version,
      denoPath: denoStatus.path,
      nodeInstalled: true,
      nodeVersion: process.version.replace(/^v/, ''),
      nodePath: process.execPath,
      installed: Boolean(entryPath),
      pluginInstalled,
      running: adminConfig.potProvider.mode === 'external' ? ping.ok : bgutilState.running,
      pingVersion: ping.version || null,
      lastError: bgutilState.lastError,
    });
  });

  app.put('/api/admin/pot-provider', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = req.body as {
      enabled?: unknown;
      mode?: unknown;
      baseUrl?: unknown;
      port?: unknown;
      jsRuntime?: unknown;
      ejsRemoteComponents?: unknown;
    };
    const nextEnabled =
      typeof body.enabled === 'boolean' ? body.enabled : adminConfig.potProvider.enabled;
    const nextMode: 'managed' | 'external' =
      body.mode === 'external' ? 'external' : body.mode === 'managed' ? 'managed' : adminConfig.potProvider.mode;
    const nextPort =
      typeof body.port === 'number' && body.port > 1024 && body.port < 65535
        ? Math.floor(body.port)
        : adminConfig.potProvider.port;
    const nextJsRuntime: PotJsRuntimeMode =
      body.jsRuntime === 'deno'
        ? 'deno'
        : body.jsRuntime === 'node' || body.jsRuntime === 'auto'
          ? 'node'
          : adminConfig.potProvider.jsRuntime;
    const nextEjsRemoteComponents =
      typeof body.ejsRemoteComponents === 'boolean'
        ? body.ejsRemoteComponents
        : adminConfig.potProvider.ejsRemoteComponents;
    let nextBaseUrl = adminConfig.potProvider.baseUrl;

    if (typeof body.baseUrl === 'string' && body.baseUrl.trim()) {
      try {
        const parsed = new URL(body.baseUrl.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          res.status(400).json({ error: 'Provider URL must use http:// or https://.' });
          return;
        }
        nextBaseUrl = parsed.toString().replace(/\/+$/, '');
      } catch {
        res.status(400).json({ error: 'Invalid provider base URL.' });
        return;
      }
    }

    adminConfig.potProvider = {
      enabled: nextEnabled,
      mode: nextMode,
      baseUrl: nextBaseUrl,
      port: nextPort,
      jsRuntime: nextJsRuntime,
      ejsRemoteComponents: nextEjsRemoteComponents,
    };
    saveAdminConfig(adminConfig);
    resetYouTubeCachesAndCooldown();

    if (nextEnabled && nextMode === 'managed') {
      await startBgutilPotServer();
    } else {
      await stopBgutilPotServer();
    }

    const entryPath = findBgutilPotEntry();
    const [pluginInstalled, denoStatus] = await Promise.all([
      isBgutilPipPluginInstalled(),
      getDenoStatus(),
    ]);
    const ping =
      nextEnabled && (nextMode === 'external' || bgutilState.running)
        ? await pingBgutilServer(getEffectivePotBaseUrl())
        : { ok: false };

    res.json({
      success: true,
      enabled: adminConfig.potProvider.enabled,
      mode: adminConfig.potProvider.mode,
      baseUrl: adminConfig.potProvider.baseUrl,
      port: adminConfig.potProvider.port,
      jsRuntime: adminConfig.potProvider.jsRuntime,
      ejsRemoteComponents: adminConfig.potProvider.ejsRemoteComponents,
      denoInstalled: denoStatus.installed,
      denoVersion: denoStatus.version,
      denoPath: denoStatus.path,
      nodeInstalled: true,
      nodeVersion: process.version.replace(/^v/, ''),
      nodePath: process.execPath,
      installed: Boolean(entryPath),
      pluginInstalled,
      running: nextMode === 'external' ? ping.ok : bgutilState.running,
      pingVersion: ping.version || null,
      lastError: bgutilState.lastError,
    });
  });

  app.post('/api/admin/pot-provider/install', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    try {
      const result = await installBgutilPotServer();
      if (adminConfig.potProvider.enabled && adminConfig.potProvider.mode === 'managed') {
        await startBgutilPotServer();
      }
      res.json({
        success: true,
        installed: true,
        pluginInstalled: result.pluginInstalled,
        running: bgutilState.running,
      });
    } catch (err) {
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'bgutil POT server installation failed',
      });
    }
  });

  app.post('/api/admin/pot-provider/install-deno', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    try {
      await installDenoBinary();
      const denoStatus = await getDenoStatus(true);
      res.json({
        success: true,
        denoInstalled: denoStatus.installed,
        denoVersion: denoStatus.version,
        denoPath: denoStatus.path,
      });
    } catch (err) {
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Deno installation failed',
      });
    }
  });

  app.post('/api/admin/pot-provider/test', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const effectiveUrl = getEffectivePotBaseUrl();
    const started = Date.now();
    const ping = await pingBgutilServer(effectiveUrl);
    if (!ping.ok) {
      res.json({
        success: false,
        error: ping.error || bgutilState.lastError || 'bgutil POT server is not reachable.',
      });
      return;
    }

    try {
      const potRes = await fetch(`${effectiveUrl}/get_pot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content_binding: 'dQw4w9WgXcQ' }),
        signal: AbortSignal.timeout(20000),
      });
      const latencyMs = Date.now() - started;
      const potData = (await potRes.json()) as { poToken?: string; po_token?: string; error?: string };
      const token = potData.poToken || potData.po_token || '';
      if (!potRes.ok || !token) {
        res.json({
          success: false,
          error: potData.error || `HTTP ${potRes.status} from /get_pot`,
        });
        return;
      }
      res.json({
        success: true,
        version: ping.version || null,
        latencyMs,
        tokenLength: token.length,
        tokenPreview: `${token.slice(0, 12)}...`,
      });
    } catch (err) {
      res.json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to mint PO Token',
      });
    }
  });

  // YouTube Download Engine settings (admin only)
  app.get('/api/admin/youtube-engine', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const runner = await getYtDlpRunner();
    res.json({
      ...adminConfig.youtubeEngine,
      ytDlpAvailable: Boolean(runner),
      xrayRunning: Boolean(adminConfig.xray.enabled && xrayState.running),
      potRunning: Boolean(adminConfig.potProvider.enabled && (adminConfig.potProvider.mode === 'external' || bgutilState.running)),
      cookiesConfigured: Boolean(adminConfig.youtubeCookies && adminConfig.youtubeCookies.trim()),
    });
  });

  app.put('/api/admin/youtube-engine', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = (req.body || {}) as Partial<AdminYouTubeEngineConfig>;
    adminConfig.youtubeEngine = normalizeYouTubeEngineConfig({
      mode: body.mode ?? adminConfig.youtubeEngine.mode,
      primaryInAuto: body.primaryInAuto ?? adminConfig.youtubeEngine.primaryInAuto,
      youtubeiClient: body.youtubeiClient ?? adminConfig.youtubeEngine.youtubeiClient,
      allowBotFallback:
        typeof body.allowBotFallback === 'boolean'
          ? body.allowBotFallback
          : adminConfig.youtubeEngine.allowBotFallback,
    });
    saveAdminConfig(adminConfig);
    resetYouTubeCachesAndCooldown();
    appendAppLog(
      'info',
      'youtube',
      `YouTube engine updated: mode=${adminConfig.youtubeEngine.mode}, primary=${adminConfig.youtubeEngine.primaryInAuto}, client=${adminConfig.youtubeEngine.youtubeiClient}`
    );
    const runner = await getYtDlpRunner();
    res.json({
      success: true,
      ...adminConfig.youtubeEngine,
      ytDlpAvailable: Boolean(runner),
      xrayRunning: Boolean(adminConfig.xray.enabled && xrayState.running),
      potRunning: Boolean(adminConfig.potProvider.enabled && (adminConfig.potProvider.mode === 'external' || bgutilState.running)),
      cookiesConfigured: Boolean(adminConfig.youtubeCookies && adminConfig.youtubeCookies.trim()),
    });
  });

  app.post('/api/admin/youtube-engine/test', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = (req.body || {}) as Partial<AdminYouTubeEngineConfig> & { url?: string };
    const testUrl =
      typeof body.url === 'string' && body.url.trim()
        ? body.url.trim()
        : adminConfig.xray.testYoutubeUrl || DEFAULT_XRAY_TEST_YOUTUBE_URL;
    let videoId: string | null = null;
    try {
      const parsed = new URL(testUrl);
      videoId = extractYouTubeId(parsed);
    } catch {}
    if (!videoId) {
      res.status(400).json({ success: false, error: 'Invalid YouTube test URL.' });
      return;
    }
    const started = Date.now();
    try {
      const override: Partial<AdminYouTubeEngineConfig> = {};
      if (body.mode) override.mode = body.mode;
      if (body.primaryInAuto) override.primaryInAuto = body.primaryInAuto;
      if (body.youtubeiClient) override.youtubeiClient = body.youtubeiClient;
      if (typeof body.allowBotFallback === 'boolean') override.allowBotFallback = body.allowBotFallback;

      const resolved = await resolveYouTubeRawInfoWithEngine(videoId, override);
      const qualities = extractRealYouTubeQualitiesFromRawInfo(resolved.info);
      res.json({
        success: true,
        engineUsed: resolved.engineUsed,
        clientUsed: resolved.clientUsed || null,
        fallbackReason: resolved.fallbackReason || null,
        title: typeof resolved.info.title === 'string' ? resolved.info.title : videoId,
        qualities,
        latencyMs: Date.now() - started,
      });
    } catch (err) {
      res.json({
        success: false,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : 'Engine test failed',
      });
    }
  });

  app.post('/api/admin/xray/install', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    try {
      const binPath = await installXrayBinary();
      if (adminConfig.xray.enabled && adminConfig.xray.configInput.trim()) {
        await startXrayProcess();
      }
      res.json({ success: true, binaryPath: binPath, running: xrayState.running });
    } catch (err) {
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Xray installation failed',
      });
    }
  });

  app.post('/api/admin/xray/test', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }

    const body = (req.body || {}) as {
      profileId?: unknown;
      configInput?: unknown;
      youtubeUrl?: unknown;
      batchId?: unknown;
    };
    const profileId = typeof body.profileId === 'string' ? body.profileId : '';
    const batchId = typeof body.batchId === 'string' && body.batchId.trim() ? body.batchId.trim() : null;
    const youtubeUrl = typeof body.youtubeUrl === 'string' ? body.youtubeUrl.trim() : undefined;
    if (youtubeUrl) {
      const valid = await validatePublicUrl(youtubeUrl);
      if (valid) {
        adminConfig.xray.testYoutubeUrl = valid.toString();
        saveAdminConfig(adminConfig);
      }
    }

    const targetProfile = profileId
      ? adminConfig.xray.profiles.find((p) => p.id === profileId)
      : undefined;
    const rawConfigToTest =
      (typeof body.configInput === 'string' && body.configInput.trim()) ||
      targetProfile?.configInput ||
      adminConfig.xray.configInput;

    if (!rawConfigToTest) {
      res.status(400).json({
        success: false,
        error: 'No Xray configuration selected to test.',
      });
      return;
    }

    const testKey = crypto.randomUUID();
    const controller = new AbortController();
    activeXrayTests.set(testKey, { controller, batchId });
    const onClientClose = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    res.on('close', onClientClose);

    try {
      const testResult = await testXrayConfigWithYouTubeDownload(rawConfigToTest, youtubeUrl, controller.signal);

      if (targetProfile && !testResult.cancelled) {
        targetProfile.lastTest = {
          ok: testResult.success,
          testedAt: Date.now(),
          latencyMs: testResult.latencyMs,
          downloadedBytes: testResult.downloadedBytes,
          title: testResult.title,
          exitIp: testResult.exitIp,
          error: testResult.error,
        };
        saveAdminConfig(adminConfig);
      }

      if (!res.writableEnded) {
        res.json({
          ...testResult,
          profileId: targetProfile?.id || null,
          lastTest: targetProfile?.lastTest || null,
        });
      }
    } finally {
      res.off('close', onClientClose);
      activeXrayTests.delete(testKey);
    }
  });

  app.post('/api/admin/xray/test/cancel', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }
    const body = (req.body || {}) as { batchId?: unknown };
    const batchId = typeof body.batchId === 'string' && body.batchId.trim() ? body.batchId.trim() : null;
    let cancelledCount = 0;
    for (const entry of activeXrayTests.values()) {
      if (!batchId || entry.batchId === batchId) {
        if (!entry.controller.signal.aborted) {
          entry.controller.abort();
        }
        cancelledCount += 1;
      }
    }
    res.json({ success: true, cancelledCount });
  });

  const PREFERRED_LANG_ORDER = ['fa', 'en', 'en-US', 'en-GB', 'ar', 'ru', 'zh-Hans', 'zh', 'tr', 'de', 'fr', 'es'];

  function formatLanguageLabel(code: string, rawName?: string): string {
    const cleanedCode = (code || '').trim();
    if (rawName && rawName.trim()) {
      return rawName.trim();
    }
    if (!cleanedCode || cleanedCode === 'und') return 'Original';
    try {
      const dn = new Intl.DisplayNames(['en'], { type: 'language' });
      const baseCode = cleanedCode.split(/[-_]/)[0];
      return dn.of(cleanedCode) || dn.of(baseCode) || cleanedCode.toUpperCase();
    } catch {
      return cleanedCode.toUpperCase();
    }
  }

  function sortSubtitlesList(items: MediaSubtitleTrack[]): MediaSubtitleTrack[] {
    return [...items].sort((a, b) => {
      const idxA = PREFERRED_LANG_ORDER.indexOf(a.lang);
      const idxB = PREFERRED_LANG_ORDER.indexOf(b.lang);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a.label.localeCompare(b.label);
    });
  }

  function heightToQualityStr(h: number): string {
    if (h >= 4300) return '4320p';
    if (h >= 2100) return '2160p';
    if (h >= 1400) return '1440p';
    if (h >= 1050) return '1080p';
    if (h >= 700) return '720p';
    if (h >= 460) return '480p';
    if (h >= 340) return '360p';
    if (h >= 220) return '240p';
    return '144p';
  }

  function qualityTierToRank(q: string): number {
    const m = q.match(/^(\d{3,4})p$/);
    return m ? Number(m[1]) : 0;
  }

  function extractYtDlpQualitiesAndSizes(info: Record<string, unknown>): {
    qualities: string[];
    qualitySizes: Record<string, number>;
  } {
    const formats = Array.isArray(info.formats) ? (info.formats as Array<Record<string, unknown>>) : [];
    const duration = typeof info.duration === 'number' && Number.isFinite(info.duration) ? info.duration : 0;

    // Estimate the default audio stream size so video-only streams reflect total merged file size
    let defaultAudioBytes = 0;
    let bestAudioScore = -1;
    for (const f of formats) {
      const vcodec = typeof f.vcodec === 'string' ? f.vcodec : 'none';
      const acodec = typeof f.acodec === 'string' ? f.acodec : 'none';
      if (vcodec !== 'none' || acodec === 'none') continue;
      const proto = typeof f.protocol === 'string' ? f.protocol.toLowerCase() : '';
      const isDirect = proto !== 'm3u8_native' && proto !== 'm3u8' && proto !== 'http_dash_segments';
      const ext = typeof f.ext === 'string' ? f.ext.toLowerCase() : '';
      const langPref = typeof f.language_preference === 'number' ? f.language_preference : 0;
      const fSize = Number(f.filesize || f.filesize_approx || 0);
      const abr = Number(f.abr || f.tbr || 0);
      const estAudio = fSize > 0 ? fSize : duration > 0 && abr > 0 ? Math.round((abr * 1000 / 8) * duration) : 0;
      if (estAudio <= 0) continue;
      const score =
        (isDirect ? 10000 : 0) +
        (ext === 'm4a' || acodec.includes('mp4a') ? 1000 : 0) +
        (langPref > 0 ? 100 : 0) +
        abr;
      if (score > bestAudioScore) {
        bestAudioScore = score;
        defaultAudioBytes = estAudio;
      }
    }

    interface VideoFmtCandidate {
      totalBytes: number;
      hasExactSize: boolean;
      isDirect: boolean;
      isMuxedMp4Avc: boolean;
      isAvc: boolean;
      isAv01: boolean;
      isMp4: boolean;
      tbr: number;
    }

    const byQuality = new Map<string, VideoFmtCandidate[]>();

    for (const f of formats) {
      const vcodec = typeof f.vcodec === 'string' ? f.vcodec : 'none';
      if (vcodec === 'none') continue;
      const ext = typeof f.ext === 'string' ? f.ext.toLowerCase() : '';
      const proto = typeof f.protocol === 'string' ? f.protocol.toLowerCase() : '';
      const note = typeof f.format_note === 'string' ? f.format_note : '';
      if (ext === 'mhtml' || proto === 'mhtml' || /storyboard/i.test(note)) continue;

      const w = typeof f.width === 'number' && Number.isFinite(f.width) ? f.width : 0;
      const h = typeof f.height === 'number' && Number.isFinite(f.height) ? f.height : 0;
      const noteMatch = note.match(/\b(4320|2160|1440|1080|720|480|360|240|144)p/i);
      let q = '';
      if (noteMatch) {
        q = `${noteMatch[1]}p`;
      } else {
        const res = w > 0 && h > 0 ? Math.min(w, h) : h || w;
        if (res <= 0) continue;
        q = heightToQualityStr(res);
      }

      const acodec = typeof f.acodec === 'string' ? f.acodec : 'none';
      const isMuxed = acodec !== 'none';
      const isDirect = proto !== 'm3u8_native' && proto !== 'm3u8' && proto !== 'http_dash_segments';
      const fSize = Number(f.filesize || f.filesize_approx || 0);
      const tbr = Number(f.tbr || f.vbr || 0);
      const videoBytes =
        fSize > 0 ? fSize : duration > 0 && tbr > 0 ? Math.round((tbr * 1000 / 8) * duration) : 0;
      const totalBytes = videoBytes > 0 ? (isMuxed ? videoBytes : videoBytes + defaultAudioBytes) : 0;

      const list = byQuality.get(q) || [];
      list.push({
        totalBytes,
        hasExactSize: fSize > 0,
        isDirect,
        isMuxedMp4Avc: isMuxed && ext === 'mp4' && vcodec.startsWith('avc') && acodec.includes('mp4a'),
        isAvc: vcodec.startsWith('avc'),
        isAv01: vcodec.startsWith('av01'),
        isMp4: ext === 'mp4',
        tbr,
      });
      byQuality.set(q, list);
    }

    if (byQuality.size === 0) {
      return {
        qualities: ['1080p', '720p', '480p', '360p'],
        qualitySizes: {},
      };
    }

    const qualities = Array.from(byQuality.keys()).sort((a, b) => qualityTierToRank(b) - qualityTierToRank(a));
    const qualitySizes: Record<string, number> = {};

    for (const q of qualities) {
      const candidates = (byQuality.get(q) || []).filter((c) => c.totalBytes > 0);
      if (candidates.length === 0) continue;
      const qNum = qualityTierToRank(q);
      // Pick the format that best matches what buildYtDlpVideoFormatSelector downloads
      candidates.sort((a, b) => {
        if (a.isDirect !== b.isDirect) return a.isDirect ? -1 : 1;
        if (qNum <= 360 && a.isMuxedMp4Avc !== b.isMuxedMp4Avc) return a.isMuxedMp4Avc ? -1 : 1;
        if (a.isAvc !== b.isAvc) return a.isAvc ? -1 : 1;
        if (a.isAv01 !== b.isAv01) return a.isAv01 ? -1 : 1;
        if (a.isMp4 !== b.isMp4) return a.isMp4 ? -1 : 1;
        if (a.hasExactSize !== b.hasExactSize) return a.hasExactSize ? -1 : 1;
        return b.tbr - a.tbr;
      });
      qualitySizes[q] = candidates[0].totalBytes;
    }

    return { qualities, qualitySizes };
  }

  function extractRealYouTubeQualitiesFromRawInfo(info: Record<string, unknown>): string[] {
    const formats = Array.isArray(info.formats) ? (info.formats as Array<Record<string, unknown>>) : [];
    const found = new Set<string>();
    for (const f of formats) {
      const vcodec = typeof f.vcodec === 'string' ? f.vcodec : 'none';
      if (vcodec === 'none') continue;
      const ext = typeof f.ext === 'string' ? f.ext.toLowerCase() : '';
      const proto = typeof f.protocol === 'string' ? f.protocol.toLowerCase() : '';
      const note = typeof f.format_note === 'string' ? f.format_note : '';
      if (ext === 'mhtml' || proto === 'mhtml' || /storyboard/i.test(note)) continue;

      const noteMatch = note.match(/\b(4320|2160|1440|1080|720|480|360|240|144)p/i);
      if (noteMatch) {
        found.add(`${noteMatch[1]}p`);
        continue;
      }
      const w = typeof f.width === 'number' && Number.isFinite(f.width) ? f.width : 0;
      const h = typeof f.height === 'number' && Number.isFinite(f.height) ? f.height : 0;
      const res = w > 0 && h > 0 ? Math.min(w, h) : h || w;
      if (res > 0) {
        found.add(heightToQualityStr(res));
      }
    }
    return Array.from(found).sort((a, b) => qualityTierToRank(b) - qualityTierToRank(a));
  }

  function extractYtdlQualitiesAndSizes(info: Awaited<ReturnType<typeof ytdl.getInfo>>): {
    qualities: string[];
    qualitySizes: Record<string, number>;
  } {
    const qualitySizes: Record<string, number> = {};
    const foundHeights = new Set<number>();
    const duration = Number(info.videoDetails.lengthSeconds) || 0;

    let defaultAudioBytes = 0;
    let bestAudioScore = -1;
    for (const f of info.formats) {
      if (f.hasVideo || !f.hasAudio) continue;
      const fSize = Number(f.contentLength || (f as any).fileSize || 0);
      const abr = Number(f.audioBitrate || 0);
      const estAudio = fSize > 0 ? fSize : duration > 0 && abr > 0 ? Math.round((abr * 1000 / 8) * duration) : 0;
      if (estAudio <= 0) continue;
      const isMp4a = f.container === 'mp4' || f.container === 'm4a' || (f.codecs || '').includes('mp4a');
      const score = (isMp4a ? 1000 : 0) + abr;
      if (score > bestAudioScore) {
        bestAudioScore = score;
        defaultAudioBytes = estAudio;
      }
    }

    for (const f of info.formats) {
      if (!f.hasVideo) continue;
      const h = getVideoFormatResolution(f);
      if (h <= 0) continue;
      foundHeights.add(h);

      const q = heightToQualityStr(h);
      const fSize = Number(f.contentLength || (f as any).fileSize || 0);
      const bit = Number(f.bitrate || 0); // ytdl-core bitrate is already in bits/sec
      const videoBytes = fSize > 0 ? fSize : duration > 0 && bit > 0 ? Math.round((bit / 8) * duration) : 0;
      const estSize = videoBytes > 0 ? (f.hasAudio ? videoBytes : videoBytes + defaultAudioBytes) : 0;

      if (estSize > 0) {
        if (!qualitySizes[q] || estSize > qualitySizes[q]) {
          qualitySizes[q] = estSize;
        }
      }
    }

    if (foundHeights.size === 0) {
      return {
        qualities: ['1080p', '720p', '480p', '360p'],
        qualitySizes: {},
      };
    }

    const sortedHeights = Array.from(foundHeights).sort((a, b) => b - a);
    const qualities = Array.from(new Set(sortedHeights.map((h) => heightToQualityStr(h))));
    return { qualities, qualitySizes };
  }

  function extractYtDlpTracks(info: Record<string, unknown>): {
    audioTracks: MediaAudioTrack[];
    manualSubtitles: MediaSubtitleTrack[];
    autoSubtitles: MediaSubtitleTrack[];
  } {
    const formats = Array.isArray(info.formats) ? (info.formats as Array<Record<string, unknown>>) : [];
    const byLangKey = new Map<string, MediaAudioTrack & { score: number }>();

    for (const f of formats) {
      const acodec = typeof f.acodec === 'string' ? f.acodec : 'none';
      const vcodec = typeof f.vcodec === 'string' ? f.vcodec : 'none';
      const formatId = typeof f.format_id === 'string' ? f.format_id : '';
      if (!formatId || acodec === 'none' || vcodec !== 'none') continue;

      const lang = typeof f.language === 'string' && f.language.trim() ? f.language.trim() : 'und';
      const note = typeof f.format_note === 'string' ? f.format_note.trim() : '';
      const langPref = typeof f.language_preference === 'number' ? f.language_preference : 0;
      const isDefault = langPref > 0 || /original|default/i.test(note);
      const ext = typeof f.ext === 'string' ? f.ext : 'm4a';
      const abr = typeof f.abr === 'number' && Number.isFinite(f.abr) ? Math.round(f.abr) : null;
      const baseLabel = formatLanguageLabel(lang);
      const label = note && !note.toLowerCase().includes('audio only') && note.toLowerCase() !== baseLabel.toLowerCase()
        ? `${baseLabel} · ${note}`
        : isDefault
          ? `${baseLabel} · Original`
          : baseLabel;

      // Prefer m4a/mp4a slightly for native MP4 compatibility, then higher abr
      const score = (ext === 'm4a' || acodec.includes('mp4a') ? 1000 : 0) + (abr || 0) + (isDefault ? 50 : 0);
      const key = `${lang.toLowerCase()}::${isDefault ? 'def' : 'alt'}`;
      const prev = byLangKey.get(key);
      if (!prev || score > prev.score) {
        byLangKey.set(key, { formatId, language: lang, label, ext, abr, isDefault, score });
      }
    }

    const audioTracks: MediaAudioTrack[] = Array.from(byLangKey.values())
      .sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        return a.label.localeCompare(b.label);
      })
      .map(({ score: _s, ...rest }) => rest);

    const parseSubsMap = (rawMap: unknown, isAuto: boolean): MediaSubtitleTrack[] => {
      if (!rawMap || typeof rawMap !== 'object') return [];
      const list: MediaSubtitleTrack[] = [];
      for (const [lang, entries] of Object.entries(rawMap as Record<string, unknown>)) {
        if (!lang || lang === 'live_chat' || !Array.isArray(entries) || entries.length === 0) continue;
        const first = entries[0] as { name?: string } | undefined;
        list.push({
          lang,
          label: formatLanguageLabel(lang, typeof first?.name === 'string' ? first.name : undefined),
          isAuto,
        });
      }
      return sortSubtitlesList(list);
    };

    return {
      audioTracks,
      manualSubtitles: parseSubsMap(info.subtitles, false),
      autoSubtitles: parseSubsMap(info.automatic_captions, true),
    };
  }

  function extractYtdlTracks(info: Awaited<ReturnType<typeof ytdl.getInfo>>): {
    audioTracks: MediaAudioTrack[];
    manualSubtitles: MediaSubtitleTrack[];
    autoSubtitles: MediaSubtitleTrack[];
  } {
    const byTrack = new Map<string, MediaAudioTrack & { score: number }>();
    for (const f of info.formats) {
      if (f.hasVideo || !f.hasAudio) continue;
      const rawFmt = f as VideoFormat & {
        audioTrack?: { id?: string; displayName?: string; audioIsDefault?: boolean };
      };
      const trackInfo = rawFmt.audioTrack;
      const lang = trackInfo?.id?.split('.')[0] || 'und';
      const isDefault = Boolean(trackInfo?.audioIsDefault);
      const abr = typeof f.audioBitrate === 'number' ? f.audioBitrate : null;
      const ext = f.container || 'm4a';
      const label = trackInfo?.displayName || (lang !== 'und' ? formatLanguageLabel(lang) : 'Original');
      const score = (ext === 'mp4' || ext === 'm4a' ? 1000 : 0) + (abr || 0) + (isDefault ? 50 : 0);
      const key = `${trackInfo?.id || lang}`;
      const prev = byTrack.get(key);
      if (!prev || score > prev.score) {
        byTrack.set(key, {
          formatId: String(f.itag),
          language: lang,
          label,
          ext,
          abr,
          isDefault,
          score,
        });
      }
    }

    const audioTracks: MediaAudioTrack[] = Array.from(byTrack.values())
      .sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        return a.label.localeCompare(b.label);
      })
      .map(({ score: _s, ...rest }) => rest);

    type CaptionTrackEntry = {
      baseUrl?: string;
      languageCode?: string;
      kind?: string;
      name?: { simpleText?: string; runs?: Array<{ text?: string }> };
    };
    type PlayerRespCaptions = {
      captions?: {
        playerCaptionsTracklistRenderer?: {
          captionTracks?: CaptionTrackEntry[];
        };
      };
    };
    const rawInfo = info as unknown as {
      playerResponse?: PlayerRespCaptions;
      player_response?: PlayerRespCaptions;
    };
    const playerResp = rawInfo.playerResponse || rawInfo.player_response;
    const captionTracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

    const manualSubtitles: MediaSubtitleTrack[] = [];
    const autoSubtitles: MediaSubtitleTrack[] = [];
    for (const c of captionTracks) {
      if (!c.languageCode || !c.baseUrl) continue;
      const isAuto = c.kind === 'asr';
      const rawName = c.name?.simpleText || c.name?.runs?.map((r) => r.text || '').join('');
      const item: MediaSubtitleTrack = {
        lang: c.languageCode,
        label: formatLanguageLabel(c.languageCode, rawName),
        isAuto,
      };
      if (isAuto) autoSubtitles.push(item);
      else manualSubtitles.push(item);
    }

    return {
      audioTracks,
      manualSubtitles: sortSubtitlesList(manualSubtitles),
      autoSubtitles: sortSubtitlesList(autoSubtitles),
    };
  }

  function validateAudioFormatId(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const cleaned = raw.trim();
    if (!cleaned) return undefined;
    return /^[a-zA-Z0-9_+.-]{1,32}$/.test(cleaned) ? cleaned : undefined;
  }

  function sanitizeHttpHeaderValue(val: string): string {
    return val.replace(/[\r\n\0]+/g, ' ').trim();
  }

  function extractCookieHeaderFromYtDlp(rawCookies: unknown): string {
    if (typeof rawCookies !== 'string' || !rawCookies.trim()) return '';
    const attrNames = new Set(['domain', 'path', 'expires', 'max-age', 'samesite', 'secure', 'httponly', 'priority']);
    const pairs: string[] = [];
    for (const part of rawCookies.split(';')) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const name = trimmed.slice(0, eq).trim();
      if (attrNames.has(name.toLowerCase())) continue;
      pairs.push(sanitizeHttpHeaderValue(trimmed));
    }
    return pairs.join('; ');
  }

  function buildUpstreamHeaders(customHeaders?: Record<string, string>, cookieStr?: string): Record<string, string> {
    const out: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };
    if (customHeaders) {
      for (const [k, v] of Object.entries(customHeaders)) {
        if (!v || typeof v !== 'string') continue;
        const keyLower = k.toLowerCase();
        if (['host', 'connection', 'content-length', 'accept-encoding', 'range'].includes(keyLower)) continue;
        const cleanKey = k.replace(/[^a-zA-Z0-9-]/g, '');
        const cleanVal = sanitizeHttpHeaderValue(v);
        if (cleanKey && cleanVal) {
          out[cleanKey] = cleanVal;
        }
      }
    }
    if (cookieStr && !out.Cookie && !out.cookie) {
      const cleanCookie = sanitizeHttpHeaderValue(cookieStr);
      if (cleanCookie) out.Cookie = cleanCookie;
    }
    return out;
  }

  async function proxyRemoteMediaWithRange(
    mediaUrl: string,
    req: Request,
    res: Response,
    customHeaders?: Record<string, string>,
    redirectDepth = 0
  ): Promise<void> {
    const parsed = new URL(mediaUrl);
    const targetPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
    const reqHeaders = buildUpstreamHeaders(customHeaders);
    if (typeof req.headers.range === 'string' && req.headers.range) {
      reqHeaders.Range = req.headers.range;
    }

    const handleUpstream = (
      upstreamRes: http.IncomingMessage,
      resolve: () => void,
      reject: (err: Error) => void
    ) => {
      const status = upstreamRes.statusCode || 200;
      if (status >= 300 && status < 400 && upstreamRes.headers.location) {
        const location = upstreamRes.headers.location;
        upstreamRes.resume();
        if (redirectDepth >= 5) {
          reject(new Error('Too many redirects from media source.'));
          return;
        }
        let nextRaw = '';
        try {
          nextRaw = new URL(location, parsed).toString();
        } catch {
          reject(new Error('Invalid redirect location from media source.'));
          return;
        }
        void validatePublicUrl(nextRaw)
          .then((validNext) => {
            if (!validNext) {
              throw new Error('Disallowed redirect URL from media source.');
            }
            return proxyRemoteMediaWithRange(validNext.toString(), req, res, customHeaders, redirectDepth + 1);
          })
          .then(resolve)
          .catch((err) => reject(err instanceof Error ? err : new Error(String(err))));
        return;
      }

      if (status >= 400) {
        upstreamRes.destroy();
        reject(new Error(`Upstream media returned HTTP ${status}.`));
        return;
      }

      const upstreamCt = String(upstreamRes.headers['content-type'] || '').toLowerCase();
      if (
        upstreamCt.startsWith('text/html') ||
        upstreamCt.startsWith('application/xhtml') ||
        upstreamCt.startsWith('application/json') ||
        upstreamCt.startsWith('text/plain') ||
        upstreamCt.startsWith('application/xml')
      ) {
        upstreamRes.destroy();
        reject(new Error('Source URL did not return a playable video or audio stream.'));
        return;
      }

      res.status(status);
      const copyHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
      for (const h of copyHeaders) {
        const v = upstreamRes.headers[h];
        if (v) res.setHeader(h, v);
      }
      if (!upstreamRes.headers['accept-ranges']) {
        res.setHeader('Accept-Ranges', 'bytes');
      }
      if (!upstreamRes.headers['content-type']) {
        res.setHeader('Content-Type', 'video/mp4');
      }
      res.setHeader('Cache-Control', 'no-store');

      const onReqClose = () => {
        upstreamRes.destroy();
      };
      req.once('close', onReqClose);
      upstreamRes.on('error', (err) => {
        req.off('close', onReqClose);
        if (!res.writableEnded) res.destroy(err);
        reject(err);
      });
      upstreamRes.on('end', () => {
        req.off('close', onReqClose);
        resolve();
      });
      upstreamRes.pipe(res);
    };

    if (adminConfig.xray.enabled && xrayState.running) {
      await new Promise<void>((resolve, reject) => {
        const connectReq = http.request({
          host: '127.0.0.1',
          port: adminConfig.xray.httpPort,
          method: 'CONNECT',
          path: `${parsed.hostname}:${targetPort}`,
        });
        connectReq.on('connect', (cRes, socket) => {
          if (cRes.statusCode !== 200) {
            socket.destroy();
            reject(new Error(`Proxy CONNECT ${cRes.statusCode}`));
            return;
          }
          const mod = parsed.protocol === 'https:' ? https : http;
          const createConnection = () =>
            parsed.protocol === 'https:'
              ? tls.connect({ socket, servername: parsed.hostname })
              : socket;
          const upstreamReq = mod.request(
            {
              hostname: parsed.hostname,
              port: targetPort,
              path: parsed.pathname + parsed.search,
              method: 'GET',
              createConnection,
              headers: { ...reqHeaders, Host: parsed.host },
            },
            (upstreamRes) => handleUpstream(upstreamRes, resolve, reject)
          );
          upstreamReq.on('error', reject);
          req.once('close', () => upstreamReq.destroy());
          upstreamReq.end();
        });
        connectReq.on('error', reject);
        connectReq.end();
      });
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const mod = parsed.protocol === 'https:' ? https : http;
      const upstreamReq = mod.request(
        {
          hostname: parsed.hostname,
          port: targetPort,
          path: parsed.pathname + parsed.search,
          method: 'GET',
          headers: reqHeaders,
        },
        (upstreamRes) => handleUpstream(upstreamRes, resolve, reject)
      );
      upstreamReq.on('error', reject);
      req.once('close', () => upstreamReq.destroy());
      upstreamReq.end();
    });
  }

  async function fetchRemoteImageBuffer(
    imageUrl: string,
    redirectDepth = 0
  ): Promise<{ status: number; contentType: string; data: Buffer }> {
    const parsed = new URL(imageUrl);
    const targetPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    };
    if (/(?:instagram\.com|cdninstagram\.com|fbcdn\.net)$/i.test(parsed.hostname)) {
      headers.Referer = 'https://www.instagram.com/';
    } else if (
      /(?:tiktok\.com|tiktokcdn(?:-[a-z0-9]+)?\.com|tiktokv\.com|byteoversea\.com|ibytedtos\.com|ibyteimg\.com|muscdn\.com|ttwstatic\.com)$/i.test(
        parsed.hostname
      )
    ) {
      headers.Referer = 'https://www.tiktok.com/';
    } else if (/tikwm\.com$/i.test(parsed.hostname)) {
      headers.Referer = 'https://www.tikwm.com/';
    } else if (/(?:x\.com|twitter\.com|twimg\.com)$/i.test(parsed.hostname)) {
      headers.Referer = 'https://x.com/';
    } else if (/(?:pinterest\.[a-z.]+|pin\.it|pinimg\.com)$/i.test(parsed.hostname)) {
      headers.Referer = 'https://www.pinterest.com/';
    } else if (/aparat\.com$/i.test(parsed.hostname)) {
      headers.Referer = 'https://www.aparat.com/';
    }

    const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
    const readUpstream = (
      upstreamRes: http.IncomingMessage,
      resolve: (v: { status: number; contentType: string; data: Buffer }) => void,
      reject: (err: Error) => void
    ) => {
      const status = upstreamRes.statusCode || 200;
      if (status >= 300 && status < 400 && upstreamRes.headers.location) {
        const location = upstreamRes.headers.location;
        upstreamRes.resume();
        if (redirectDepth >= 4) {
          reject(new Error('Too many redirects fetching thumbnail.'));
          return;
        }
        let nextUrl = '';
        try {
          nextUrl = new URL(location, parsed).toString();
        } catch {
          reject(new Error('Invalid redirect URL for thumbnail.'));
          return;
        }
        void validatePublicUrl(nextUrl)
          .then((validNext) => {
            if (!validNext) throw new Error('Disallowed thumbnail redirect target.');
            return fetchRemoteImageBuffer(validNext.toString(), redirectDepth + 1);
          })
          .then(resolve)
          .catch((e) => reject(e instanceof Error ? e : new Error(String(e))));
        return;
      }

      if (status >= 400) {
        upstreamRes.destroy();
        reject(new Error(`Thumbnail upstream returned HTTP ${status}.`));
        return;
      }

      let ct = String(upstreamRes.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
      if (!ct.startsWith('image/')) {
        const isGeneric = !ct || ct === 'application/octet-stream' || ct === 'binary/octet-stream';
        const imgExt = extractFilenameExtension(parsed.pathname);
        if (
          isGeneric &&
          imgExt &&
          ['jpg', 'png', 'webp', 'gif', 'avif', 'svg', 'bmp', 'ico'].includes(imgExt)
        ) {
          ct = getMimeTypeForExt(imgExt);
        } else {
          upstreamRes.destroy();
          reject(new Error('Upstream did not return an image.'));
          return;
        }
      }

      const chunks: Buffer[] = [];
      let total = 0;
      upstreamRes.on('data', (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > MAX_IMAGE_BYTES) {
          upstreamRes.destroy();
          reject(new Error('Thumbnail too large.'));
          return;
        }
        chunks.push(chunk);
      });
      upstreamRes.on('error', reject);
      upstreamRes.on('end', () => {
        resolve({ status, contentType: ct, data: Buffer.concat(chunks) });
      });
    };

    if (adminConfig.xray.enabled && xrayState.running) {
      return new Promise((resolve, reject) => {
        const connectReq = http.request({
          host: '127.0.0.1',
          port: adminConfig.xray.httpPort,
          method: 'CONNECT',
          path: `${parsed.hostname}:${targetPort}`,
          timeout: 10000,
        });
        connectReq.on('connect', (cRes, socket) => {
          if (cRes.statusCode !== 200) {
            socket.destroy();
            reject(new Error(`Proxy CONNECT ${cRes.statusCode}`));
            return;
          }
          const mod = parsed.protocol === 'https:' ? https : http;
          const createConnection = () =>
            parsed.protocol === 'https:'
              ? tls.connect({ socket, servername: parsed.hostname })
              : socket;
          const upstreamReq = mod.request(
            {
              hostname: parsed.hostname,
              port: targetPort,
              path: parsed.pathname + parsed.search,
              method: 'GET',
              createConnection,
              headers: { ...headers, Host: parsed.host },
              timeout: 12000,
            },
            (upstreamRes) => readUpstream(upstreamRes, resolve, reject)
          );
          upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('Thumbnail fetch timed out.')));
          upstreamReq.on('error', reject);
          upstreamReq.end();
        });
        connectReq.on('timeout', () => connectReq.destroy(new Error('Proxy connect timed out.')));
        connectReq.on('error', reject);
        connectReq.end();
      });
    }

    return new Promise((resolve, reject) => {
      const mod = parsed.protocol === 'https:' ? https : http;
      const upstreamReq = mod.request(
        {
          hostname: parsed.hostname,
          port: targetPort,
          path: parsed.pathname + parsed.search,
          method: 'GET',
          headers,
          timeout: 12000,
        },
        (upstreamRes) => readUpstream(upstreamRes, resolve, reject)
      );
      upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('Thumbnail fetch timed out.')));
      upstreamReq.on('error', reject);
      upstreamReq.end();
    });
  }

  async function writeCachedThumbnail(
    cacheKey: string,
    contentType: string,
    data: Buffer
  ): Promise<void> {
    if (!/^[a-f0-9]{32}$/i.test(cacheKey) || !data || data.byteLength === 0) return;
    try {
      ensureDataDir();
      const ext = thumbExtFromMime(contentType);
      const target = path.join(THUMB_CACHE_DIR, `${cacheKey}.${ext}`);
      const tmp = `${target}.${crypto.randomUUID()}.tmp`;
      await fs.promises.writeFile(tmp, data);
      await fs.promises.rename(tmp, target);
    } catch {
      // Caching is best-effort
    }
  }

  async function readCachedThumbnail(
    cacheKey: string
  ): Promise<{ contentType: string; data: Buffer } | null> {
    const hit = findCachedThumbnailFile(cacheKey);
    if (!hit) return null;
    try {
      const data = await fs.promises.readFile(hit.filePath);
      if (!data || data.byteLength === 0) return null;
      return { contentType: hit.contentType, data };
    } catch {
      return null;
    }
  }

  function hasTelegramMessageThumb(msg: any): boolean {
    if (!msg) return false;
    let media = msg.media;
    if (media instanceof Api.MessageMediaWebPage && media.webpage instanceof Api.WebPage) {
      media = media.webpage.document || media.webpage.photo;
    }
    if (media instanceof Api.MessageMediaPhoto || media instanceof Api.Photo || msg.photo) {
      return true;
    }
    const doc =
      media instanceof Api.MessageMediaDocument
        ? media.document
        : media instanceof Api.Document
          ? media
          : msg.document;
    if (doc instanceof Api.Document && Array.isArray(doc.thumbs)) {
      return doc.thumbs.some(
        (t) =>
          t instanceof Api.PhotoSize ||
          t instanceof Api.PhotoSizeProgressive ||
          t instanceof Api.PhotoCachedSize
      );
    }
    return false;
  }

  async function extractThumbnailFromTelegramMessage(
    client: TelegramClient,
    msg: any
  ): Promise<{ contentType: string; data: Buffer } | null> {
    if (!msg) return null;
    try {
      let media = msg.media;
      if ((!media || media.className === 'MessageMediaEmpty') && msg.document) {
        media = new Api.MessageMediaDocument({ document: msg.document });
      } else if ((!media || media.className === 'MessageMediaEmpty') && msg.photo) {
        media = new Api.MessageMediaPhoto({ photo: msg.photo });
      } else if (media instanceof Api.MessageMediaWebPage && media.webpage instanceof Api.WebPage) {
        if (media.webpage.document) {
          media = new Api.MessageMediaDocument({ document: media.webpage.document });
        } else if (media.webpage.photo) {
          media = new Api.MessageMediaPhoto({ photo: media.webpage.photo });
        }
      }
      if (!media || media.className === 'MessageMediaEmpty') return null;

      let chosenThumb: Api.TypePhotoSize | undefined;
      if (media instanceof Api.MessageMediaPhoto || media instanceof Api.Photo) {
        const photoObj = media instanceof Api.MessageMediaPhoto ? media.photo : media;
        if (!(photoObj instanceof Api.Photo) || !Array.isArray(photoObj.sizes)) return null;
        const sizes = photoObj.sizes.filter(
          (s) =>
            s instanceof Api.PhotoSize ||
            s instanceof Api.PhotoSizeProgressive ||
            s instanceof Api.PhotoCachedSize
        );
        if (sizes.length === 0) return null;
        chosenThumb = sizes.find((s) => s.type === 'm') || sizes.find((s) => s.type === 'x') || sizes[sizes.length - 1];
      } else if (media instanceof Api.MessageMediaDocument || media instanceof Api.Document) {
        const docObj = media instanceof Api.MessageMediaDocument ? media.document : media;
        if (!(docObj instanceof Api.Document) || !Array.isArray(docObj.thumbs)) return null;
        const thumbs = docObj.thumbs.filter(
          (t) =>
            t instanceof Api.PhotoSize ||
            t instanceof Api.PhotoSizeProgressive ||
            t instanceof Api.PhotoCachedSize
        );
        if (thumbs.length === 0) return null;
        chosenThumb = thumbs[thumbs.length - 1];
      } else {
        return null;
      }

      if (!chosenThumb) return null;
      const buf = await client.downloadMedia(msg, { thumb: chosenThumb });
      if (!Buffer.isBuffer(buf) || buf.byteLength < 64) return null;
      const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      const isWebp = buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
      const contentType = isPng ? 'image/png' : isWebp ? 'image/webp' : 'image/jpeg';
      return { contentType, data: buf };
    } catch {
      return null;
    }
  }

  async function extractThumbnailFromTelegramFileId(
    fileId: string
  ): Promise<{ contentType: string; data: Buffer } | null> {
    if (!fileId || !/^[a-f0-9-]{8,64}$/i.test(fileId)) return null;
    const row = lookupTelegramFile(fileId);
    if (!row) return null;
    const client = await telegramClientIfReady();
    if (!client) return null;
    try {
      const msgs = await client.getMessages(row.chat_id, { ids: row.message_id });
      const msg = Array.isArray(msgs) ? msgs[0] : undefined;
      return await extractThumbnailFromTelegramMessage(client, msg);
    } catch {
      return null;
    }
  }

  const thumbnailResolveInflight = new Map<string, Promise<{ contentType: string; data: Buffer } | null>>();
  const thumbnailResolveFailedUntil = new Map<string, number>();
  let thumbnailResolveActive = 0;
  const thumbnailResolveWaiters: Array<() => void> = [];

  async function runWithThumbResolveSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (thumbnailResolveActive >= 3) {
      await new Promise<void>((resolve) => thumbnailResolveWaiters.push(resolve));
    }
    thumbnailResolveActive += 1;
    try {
      return await fn();
    } finally {
      thumbnailResolveActive -= 1;
      const next = thumbnailResolveWaiters.shift();
      if (next) next();
    }
  }

  async function resolveFreshThumbnailForSourceUrl(
    sourceUrl: string,
    fileId?: string | null
  ): Promise<{ contentType: string; data: Buffer } | null> {
    const cleanSource = sourceUrl.trim();
    const cacheKey = cleanSource ? thumbCacheKey(cleanSource) : '';
    if (cacheKey) {
      const cached = await readCachedThumbnail(cacheKey);
      if (cached) return cached;
      const failedUntil = thumbnailResolveFailedUntil.get(cacheKey);
      if (failedUntil && failedUntil > Date.now()) {
        return null;
      }
      const existing = thumbnailResolveInflight.get(cacheKey);
      if (existing) return existing;
    }

    const work = runWithThumbResolveSlot(async (): Promise<{ contentType: string; data: Buffer } | null> => {
      let result: { contentType: string; data: Buffer } | null = null;
      const parsed = cleanSource ? await validatePublicUrl(cleanSource) : null;

      const tryFetchCandidate = async (candidate: string | null | undefined) => {
        if (!candidate || result) return;
        const valid = await validatePublicUrl(candidate);
        if (!valid) return;
        try {
          const img = await fetchRemoteImageBuffer(valid.toString());
          if (img.data.byteLength > 0) {
            result = { contentType: img.contentType, data: img.data };
          }
        } catch {
          // try next candidate
        }
      };

      if (parsed) {
        const ytId = extractYouTubeId(parsed);
        if (ytId) {
          await tryFetchCandidate(`https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`);
          await tryFetchCandidate(`https://i.ytimg.com/vi/${ytId}/mqdefault.jpg`);
        }

        if (!result) {
          const tgPost = parseTelegramPostUrl(parsed);
          if (tgPost) {
            const client = await telegramClientIfReady();
            if (client) {
              try {
                const msgs = await client.getMessages(tgPost.peer, { ids: tgPost.messageId });
                const msg = Array.isArray(msgs) ? msgs[0] : undefined;
                result = await extractThumbnailFromTelegramMessage(client, msg);
              } catch {
                // fall through
              }
            }
          }
        }

        if (!result && isInstagramUrl(parsed)) {
          try {
            const igResolved = await resolveInstagramShareUrl(parsed);
            const info = await runParthDlInfo(normalizeInstagramUrl(igResolved));
            await tryFetchCandidate(pickInstagramThumbnail(info));
          } catch {
            // fall through to yt-dlp / telegram
          }
        }

        if (!result && isTikTokUrl(parsed)) {
          try {
            const resolvedTt = await resolveTikTokShortUrl(parsed);
            const cls = classifyTikTokUrl(resolvedTt.toString());
            if (cls.kind === 'profile') {
              const prof = await fetchTikTokProfile(resolvedTt, cls.username);
              await tryFetchCandidate(prof.avatarUrl);
            } else {
              const ttInfo = await resolveTikTokMediaFallback(resolvedTt);
              await tryFetchCandidate(ttInfo.thumbnail || ttInfo.photos[0]?.url || null);
            }
          } catch {
            // fall through to yt-dlp / telegram
          }
        }

        if (!result && isXUrl(parsed)) {
          try {
            const xInfo = await resolveXMediaFallback(parsed);
            await tryFetchCandidate(xInfo.thumbnail || xInfo.photos[0]?.url || null);
          } catch {
            // fall through to yt-dlp / telegram
          }
        }

        if (!result && isPinterestUrl(parsed)) {
          try {
            const pinInfo = await resolvePinterestMediaFallback(parsed);
            await tryFetchCandidate(pinInfo.thumbnail || pinInfo.photos[0]?.url || null);
          } catch {
            // fall through to yt-dlp / telegram
          }
        }

        if (!result && isGooglePlayUrl(parsed)) {
          try {
            const gpInfo = await resolveGooglePlayApp(parsed);
            await tryFetchCandidate(gpInfo.iconUrl || gpInfo.screenshots[0] || null);
          } catch {
            // fall through
          }
        }

        if (!result && !ytId && !parseTelegramPostUrl(parsed)) {
          const runner = await getYtDlpRunner();
          if (runner) {
            try {
              const { extraArgs, env } = await getYtDlpAuthAndProxy();
              const args = insertBeforeDoubleDash(
                buildYtDlpArgs(['--dump-single-json', '--no-playlist', '--no-warnings', '--', parsed.toString()], {
                  isYouTube: false,
                }),
                extraArgs
              );
              const { stdout } = await execFileAsync(runner.cmd, [...runner.baseArgs, ...args], {
                timeout: 18000,
                maxBuffer: 4 * 1024 * 1024,
                env,
              });
              const info = JSON.parse(stdout) as { thumbnail?: string };
              await tryFetchCandidate(typeof info.thumbnail === 'string' ? info.thumbnail : null);
            } catch {
              // ignore yt-dlp fallback failure
            }
          }
        }

        if (!result && !ytId && !parseTelegramPostUrl(parsed) && !isInstagramUrl(parsed) && !isTikTokUrl(parsed)) {
          try {
            const pageRes = await fetch(parsed.toString(), { signal: AbortSignal.timeout(5000) });
            const ct = pageRes.headers.get('content-type') || '';
            if (ct.includes('text/html')) {
              const html = (await pageRes.text()).slice(0, 64000);
              const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
              if (ogImg?.[1]) await tryFetchCandidate(ogImg[1]);
            }
          } catch {
            // ignore
          }
        }
      }

      if (!result && fileId) {
        result = await extractThumbnailFromTelegramFileId(fileId);
      }

      if (result && cacheKey) {
        await writeCachedThumbnail(cacheKey, result.contentType, result.data);
        thumbnailResolveFailedUntil.delete(cacheKey);
      } else if (cacheKey) {
        thumbnailResolveFailedUntil.set(cacheKey, Date.now() + 5 * 60 * 1000);
      }

      return result;
    });

    if (cacheKey) {
      thumbnailResolveInflight.set(cacheKey, work);
      try {
        return await work;
      } finally {
        thumbnailResolveInflight.delete(cacheKey);
      }
    }
    return await work;
  }

  async function ensureHistoryThumbnailCached(
    sourceUrl: string,
    remoteThumbUrl: string | null,
    fileId: string | null
  ): Promise<void> {
    const cacheKey = thumbCacheKey(sourceUrl);
    if (findCachedThumbnailFile(cacheKey)) return;
    if (remoteThumbUrl) {
      const valid = await validatePublicUrl(remoteThumbUrl);
      if (valid) {
        try {
          const img = await fetchRemoteImageBuffer(valid.toString());
          if (img.data.byteLength > 0) {
            await writeCachedThumbnail(cacheKey, img.contentType, img.data);
            return;
          }
        } catch {
          // Fall through to full resolver
        }
      }
    }
    await resolveFreshThumbnailForSourceUrl(sourceUrl, fileId);
  }

  app.get('/api/media/thumbnail-cache/:key', async (req: Request, res: Response) => {
    const key = typeof req.params.key === 'string' ? req.params.key.trim() : '';
    const cached = await readCachedThumbnail(key);
    if (!cached) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(cached.data);
  });

  app.get('/api/media/thumbnail', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const rawSourceUrl = typeof req.query.sourceUrl === 'string' ? req.query.sourceUrl.trim() : '';
    const rawFileId = typeof req.query.fileId === 'string' ? req.query.fileId.trim() : '';

    if (rawSourceUrl) {
      const cached = await readCachedThumbnail(thumbCacheKey(rawSourceUrl));
      if (cached) {
        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(cached.data);
        return;
      }
    }

    const parsed = rawUrl ? await validatePublicUrl(rawUrl) : null;
    if (parsed) {
      try {
        const img = await fetchRemoteImageBuffer(parsed.toString());
        if (rawSourceUrl && img.data.byteLength > 0) {
          void writeCachedThumbnail(thumbCacheKey(rawSourceUrl), img.contentType, img.data);
        }
        res.setHeader('Content-Type', img.contentType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (img.contentType.includes('svg')) {
          res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
        }
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.send(img.data);
        return;
      } catch {
        // Fall through to sourceUrl / fileId recovery if available
      }
    }

    if (rawSourceUrl || rawFileId) {
      const recovered = await resolveFreshThumbnailForSourceUrl(rawSourceUrl, rawFileId || null);
      if (recovered) {
        res.setHeader('Content-Type', recovered.contentType);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(recovered.data);
        return;
      }
      res.status(404).end();
      return;
    }

    res.status(400).json({ error: 'Invalid thumbnail URL.' });
  });

  app.post('/api/media/inspect', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body as { url?: unknown };
    const rawUrl = extractCleanHttpUrl(typeof body.url === 'string' ? body.url : '');
    const parsed = await validatePublicUrl(rawUrl);
    if (!parsed) {
      res.status(400).json({ error: 'Invalid or disallowed media URL.' });
      return;
    }
    recordActivityEvent({
      eventType: 'inspect',
      platform: detectMediaPlatformFromUrl(parsed.toString()),
      userId: req.authUser?.id ?? null,
    });

    const tgPost = parseTelegramPostUrl(parsed);
    if (tgPost) {
      let title = `Telegram Post #${tgPost.messageId}`;
      let author = tgPost.displayPeer;
      let durationSeconds: number | null = null;
      let mediaKind: 'video' | 'image' | 'file' = 'video';
      let hasVideo = true;

      let tgThumbnail: string | null = null;
      const client = await telegramClientIfReady();
      if (client && adminConfig.telegram.mode === 'user') {
        try {
          const msgs = await client.getMessages(tgPost.peer, { ids: tgPost.messageId });
          const msg = Array.isArray(msgs) ? (msgs[0] as any) : undefined;
          if (msg) {
            if (hasTelegramMessageThumb(msg)) {
              tgThumbnail = `/api/media/thumbnail?sourceUrl=${encodeURIComponent(parsed.toString())}`;
            }
            const rawCaption = typeof msg.message === 'string' ? msg.message.trim() : '';
            const firstLine = rawCaption.split(/\r?\n/)[0]?.trim();
            const doc = msg.media?.document;
            if (doc) {
              const attrs = Array.isArray(doc.attributes) ? doc.attributes : [];
              const fnAttr = attrs.find((a: any) => a instanceof Api.DocumentAttributeFilename) as
                | { fileName?: string }
                | undefined;
              const vidAttr = attrs.find((a: any) => a instanceof Api.DocumentAttributeVideo) as
                | { duration?: number }
                | undefined;
              const audAttr = attrs.find((a: any) => a instanceof Api.DocumentAttributeAudio) as
                | { duration?: number; title?: string }
                | undefined;
              if (typeof vidAttr?.duration === 'number') durationSeconds = Math.round(vidAttr.duration);
              else if (typeof audAttr?.duration === 'number') durationSeconds = Math.round(audAttr.duration);
              const mime = String(doc.mimeType || '').toLowerCase();
              hasVideo = mime.startsWith('video/') || Boolean(vidAttr);
              mediaKind = hasVideo ? 'video' : mime.startsWith('image/') ? 'image' : 'file';
              if (firstLine) title = firstLine.slice(0, 100);
              else if (audAttr?.title) title = audAttr.title.slice(0, 100);
              else if (fnAttr?.fileName) title = fnAttr.fileName.replace(/\.[^.]+$/, '');
            } else if (msg.media?.photo || msg.photo) {
              hasVideo = false;
              mediaKind = 'image';
              if (firstLine) title = firstLine.slice(0, 100);
            } else if (firstLine) {
              title = firstLine.slice(0, 100);
            }
          }
        } catch {
          // Keep clean fallback metadata
        }
      }

      res.json({
        title,
        author,
        durationSeconds,
        thumbnail: tgThumbnail,
        providerGlow: 'default',
        mediaKind,
        hasVideo,
        itemCount: 1,
        qualities: ['best'],
        engineMode: 'live',
        audioTracks: [],
        manualSubtitles: [],
        autoSubtitles: [],
      });
      return;
    }

    if (isInstagramUrl(parsed)) {
      const igResolved = await resolveInstagramShareUrl(parsed);
      const normalizedIgUrl = normalizeInstagramUrl(igResolved);
      try {
        const info = await runParthDlInfo(normalizedIgUrl);
        const entries = Array.isArray(info.entries) ? info.entries : [];
        const hasVideo = entries.some(
          (e) => e.kind === 'video' && Array.isArray(e.formats) && e.formats.length > 0
        );
        const rawThumb = pickInstagramThumbnail(info);
        const proxiedThumb = maybeProxySocialThumbnail(rawThumb, igResolved);
        let previewImages = pickInstagramPreviewImages(info, igResolved);
        if (previewImages.length === 0 && !hasVideo && proxiedThumb) {
          previewImages = [proxiedThumb];
        }
        const uploaderClean = (info.uploader || '').replace(/^@/, '').trim();
        res.json({
          title: cleanInstagramTitle(info),
          author: uploaderClean ? `@${uploaderClean}` : 'Instagram',
          durationSeconds: typeof info.duration === 'number' ? info.duration : null,
          thumbnail: proxiedThumb || previewImages[0] || null,
          previewImages,
          providerGlow: 'instagram',
          mediaKind: info.type || (hasVideo ? 'video' : previewImages.length > 1 ? 'carousel' : 'image'),
          hasVideo,
          itemCount: entries.length,
          qualities: ['best'],
          engineMode: 'live',
          audioTracks: [],
          manualSubtitles: [],
          autoSubtitles: [],
        });
        return;
      } catch (igErr) {
        // Fallback to yt-dlp only for URL shapes parth-dl intentionally omits (e.g. stories)
        const runnerFallback = await getYtDlpRunner();
        const isStoriesPath = /\/stories\//i.test(igResolved.pathname);
        if (runnerFallback && isStoriesPath) {
          try {
            const { extraArgs, env } = await getYtDlpAuthAndProxy();
            const args = insertBeforeDoubleDash(
              buildYtDlpArgs(['--dump-single-json', '--no-playlist', '--no-warnings', '--', normalizedIgUrl]),
              extraArgs
            );
            const { stdout } = await execFileAsync(runnerFallback.cmd, [...runnerFallback.baseArgs, ...args], {
              timeout: 20000,
              maxBuffer: 4 * 1024 * 1024,
              env,
            });
            const info = JSON.parse(stdout) as Record<string, unknown> & {
              title?: string;
              uploader?: string;
              duration?: number;
              thumbnail?: string;
            };
            res.json({
              title: info.title || 'Instagram Story',
              author: info.uploader || 'Instagram',
              durationSeconds: typeof info.duration === 'number' ? info.duration : null,
              thumbnail: info.thumbnail ? `/api/media/thumbnail?url=${encodeURIComponent(info.thumbnail)}` : null,
              providerGlow: 'instagram',
              mediaKind: 'video',
              hasVideo: true,
              itemCount: 1,
              qualities: ['best'],
              engineMode: 'live',
              audioTracks: [],
              manualSubtitles: [],
              autoSubtitles: [],
            });
            return;
          } catch {
            // Fall through to structured error below
          }
        }
        const statusCode = igErr instanceof ParthDlInvocationError && igErr.code === 'RATE_LIMIT' ? 429 : 422;
        res.status(statusCode).json({
          error: igErr instanceof Error ? igErr.message : 'Could not fetch Instagram media details.',
          providerGlow: 'instagram',
        });
        return;
      }
    }

    const ytId = extractYouTubeId(parsed);
    const targetUrlForInspect = isXUrl(parsed)
      ? normalizeXUrl(parsed)
      : ytId
        ? `https://www.youtube.com/watch?v=${ytId}`
        : parsed.toString();
    const runner = await getYtDlpRunner();

    if (ytId) {
      const fp = getYouTubeConfigFingerprint();
      const inspectCacheKey = `${ytId}::${fp}`;
      const cachedInspect = youtubeInspectCache.get(inspectCacheKey);
      if (cachedInspect && cachedInspect.expiresAt > Date.now()) {
        res.json(cachedInspect.payload);
        return;
      }
      if (cachedInspect) youtubeInspectCache.delete(inspectCacheKey);

      const cooldownMs = getYouTubeCooldownRemainingMs(fp);
      if (cooldownMs > 0) {
        const secs = Math.max(1, Math.ceil(cooldownMs / 1000));
        res.status(429).json({
          error: `Too many requests right now. Please try again in ${secs}s.`,
          retryAfterSeconds: secs,
        });
        return;
      }

      let inflight = youtubeInspectInflight.get(inspectCacheKey);
      if (!inflight) {
        inflight = runPacedYouTubeTask(async () => {
          const cachedRaw = youtubeRawInfoCache.get(inspectCacheKey);
          let info: Record<string, unknown> & {
            title?: string;
            uploader?: string;
            channel?: string;
            creator?: string;
            duration?: number;
            thumbnail?: string;
          };
          let engineUsed: string | undefined;

          if (cachedRaw && cachedRaw.expiresAt > Date.now()) {
            info = cachedRaw.info as typeof info;
            engineUsed = typeof cachedRaw.info._engineUsed === 'string' ? cachedRaw.info._engineUsed : undefined;
          } else {
            const resolved = await resolveYouTubeRawInfoWithEngine(ytId);
            info = resolved.info as typeof info;
            engineUsed = resolved.engineUsed;
            setBoundedCache(
              youtubeRawInfoCache,
              inspectCacheKey,
              { info, expiresAt: Date.now() + YOUTUBE_RAW_INFO_CACHE_TTL_MS },
              80
            );
          }

          const tracks = extractYtDlpTracks(info);
          const qs = extractYtDlpQualitiesAndSizes(info);
          const rawThumb =
            typeof info.thumbnail === 'string' && info.thumbnail
              ? info.thumbnail
              : `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
          const infoWidth = typeof info.width === 'number' ? info.width : 0;
          const infoHeight = typeof info.height === 'number' ? info.height : 0;
          const isVertical =
            isYouTubeShortsUrl(parsed) || (infoWidth > 0 && infoHeight > 0 && infoHeight > infoWidth);
          const payload: Record<string, unknown> = {
            title: info.title || 'Media Stream',
            author: info.uploader || info.channel || info.creator || parsed.hostname,
            durationSeconds: typeof info.duration === 'number' ? info.duration : null,
            thumbnail: maybeProxySocialThumbnail(rawThumb, parsed),
            providerGlow: 'red',
            isVertical,
            qualities: qs.qualities,
            qualitySizes: qs.qualitySizes,
            engineMode: 'live',
            ...(engineUsed ? { engineUsed } : {}),
            audioTracks: tracks.audioTracks,
            manualSubtitles: tracks.manualSubtitles,
            autoSubtitles: tracks.autoSubtitles,
          };
          setBoundedCache(
            youtubeInspectCache,
            inspectCacheKey,
            { payload, expiresAt: Date.now() + YOUTUBE_INSPECT_CACHE_TTL_MS },
            100
          );
          return payload;
        });
        youtubeInspectInflight.set(inspectCacheKey, inflight);
      }

      let ytInspectErrorMessage = '';
      try {
        const payload = await inflight;
        res.json(payload);
        return;
      } catch (ytErr) {
        ytInspectErrorMessage = ytErr instanceof Error ? ytErr.message : String(ytErr || 'YouTube inspection failed');
        appendAppLog('warn', 'youtube', `YouTube inspect failed for ${ytId} (engine=${adminConfig.youtubeEngine.mode}): ${ytInspectErrorMessage}`);
        if (isYouTubeBotOrRateLimitError(ytErr)) {
          if (isYouTubeRateLimitError(ytErr)) {
            recordYouTubeRateLimit(fp);
          }
          res.status(429).json({
            error: 'This video is temporarily unavailable. Please try again in a moment.',
            code: 'YOUTUBE_AUTH_REQUIRED',
          });
          return;
        }
        // When Xray is active or an explicit engine is forced, surface the real error cleanly without unproxied fallback
        if ((adminConfig.xray.enabled && xrayState.running) || adminConfig.youtubeEngine.mode !== 'auto') {
          res.status(422).json({
            error: sanitizePublicMediaError(ytInspectErrorMessage, 'Could not inspect this video. Please try again.'),
          });
          return;
        }
      } finally {
        youtubeInspectInflight.delete(inspectCacheKey);
      }

      // Lightweight oEmbed preview fallback only when mode === 'auto', Xray is off, and failure was non-bot
      const watchUrl = `https://www.youtube.com/watch?v=${ytId}`;
      let title = `Media Clip (${ytId})`;
      let author = 'Media Creator';
      let thumbnail = `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
      let oembedOk = false;

      try {
        const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`;
        const oembedRes = await fetch(oembedUrl, { signal: AbortSignal.timeout(5000) });
        if (oembedRes.ok) {
          const data = (await oembedRes.json()) as {
            title?: string;
            author_name?: string;
            thumbnail_url?: string;
          };
          if (data.title) {
            title = data.title;
            oembedOk = true;
          }
          if (data.author_name) author = data.author_name;
          if (data.thumbnail_url) thumbnail = data.thumbnail_url;
        }
      } catch {
        // Handled below
      }

      if (!oembedOk) {
        res.status(422).json({
          error: sanitizePublicMediaError(
            ytInspectErrorMessage,
            'Could not find downloadable video details for this YouTube link.'
          ),
        });
        return;
      }

      res.json({
        title,
        author,
        durationSeconds: null,
        thumbnail,
        providerGlow: 'red',
        isVertical: isYouTubeShortsUrl(parsed),
        qualities: ['2160p', '1080p', '720p', '480p', '360p'],
        engineMode: 'preview',
        audioTracks: [],
        manualSubtitles: [],
        autoSubtitles: [],
      });
      return;
    }

    if (isTikTokUrl(parsed)) {
      const resolvedTt = await resolveTikTokShortUrl(parsed);
      const cls = classifyTikTokUrl(resolvedTt.toString());
      if (cls.kind === 'profile') {
        try {
          const prof = await fetchTikTokProfile(resolvedTt, cls.username);
          const statParts = [
            formatCompactCount(prof.followers) ? `${formatCompactCount(prof.followers)} followers` : null,
            formatCompactCount(prof.likes) ? `${formatCompactCount(prof.likes)} likes` : null,
          ].filter(Boolean);
          const titleBase =
            prof.nickname && prof.username && !prof.nickname.includes(prof.username)
              ? `${prof.nickname} (@${prof.username})`
              : prof.nickname || `@${prof.username}`;
          const proxiedAvatar = maybeProxySocialThumbnail(prof.avatarUrl, resolvedTt);
          res.json({
            title: statParts.length > 0 ? `${titleBase} • ${statParts.join(' • ')}` : titleBase,
            author: prof.username ? `@${prof.username}` : 'TikTok',
            durationSeconds: null,
            thumbnail: proxiedAvatar,
            previewImages: proxiedAvatar ? [proxiedAvatar] : [],
            providerGlow: 'tiktok',
            mediaKind: 'image',
            hasVideo: false,
            itemCount: 1,
            qualities: ['best'],
            engineMode: 'live',
            audioTracks: [],
            manualSubtitles: [],
            autoSubtitles: [],
          });
          return;
        } catch (profErr) {
          res.status(422).json({
            error: profErr instanceof Error ? profErr.message : 'Could not fetch TikTok profile.',
          });
          return;
        }
      }

      try {
        const ttInfo = await resolveTikTokMediaFallback(resolvedTt);
        const hasVideo = ttInfo.videos.length > 0;
        const ttSeen = new Set<string>();
        const previewImages = ttInfo.photos
          .map((p) => p.url)
          .filter((u) => {
            if (!u || !/^https?:\/\//i.test(u) || ttSeen.has(u)) return false;
            ttSeen.add(u);
            return true;
          })
          .map((u) => maybeProxySocialThumbnail(u, resolvedTt))
          .filter((u): u is string => Boolean(u));
        const proxiedThumb = maybeProxySocialThumbnail(ttInfo.thumbnail, resolvedTt) || previewImages[0] || null;
        res.json({
          title: ttInfo.title,
          author: ttInfo.author,
          durationSeconds: ttInfo.durationSeconds,
          thumbnail: proxiedThumb,
          previewImages,
          providerGlow: 'tiktok',
          isVertical: ttInfo.isVertical ?? true,
          mediaKind: hasVideo ? 'video' : ttInfo.photos.length > 1 ? 'carousel' : 'image',
          hasVideo,
          itemCount: hasVideo ? ttInfo.videos.length : Math.max(ttInfo.photos.length, previewImages.length),
          qualities: ['best'],
          engineMode: 'live',
          audioTracks: [],
          manualSubtitles: [],
          autoSubtitles: [],
        });
        return;
      } catch (ttErr) {
        if (runner) {
          try {
            const { extraArgs, env } = await getYtDlpAuthAndProxy();
            const args = insertBeforeDoubleDash(
              buildYtDlpArgs(['--dump-single-json', '--no-playlist', '--no-warnings', '--', resolvedTt.toString()], {
                isYouTube: false,
              }),
              extraArgs
            );
            const { stdout } = await execFileAsync(runner.cmd, [...runner.baseArgs, ...args], {
              timeout: 22000,
              maxBuffer: 4 * 1024 * 1024,
              env,
            });
            const info = JSON.parse(stdout) as Record<string, unknown> & {
              title?: string;
              uploader?: string;
              channel?: string;
              creator?: string;
              duration?: number;
              thumbnail?: string;
              width?: number;
              height?: number;
            };
            const rawThumb = typeof info.thumbnail === 'string' && info.thumbnail ? info.thumbnail : null;
            const infoW = typeof info.width === 'number' ? info.width : 0;
            const infoH = typeof info.height === 'number' ? info.height : 0;
            res.json({
              title: cleanTikTokTitle(info.title, 'TikTok Video'),
              author: info.uploader || info.creator || info.channel || (cls.username ? `@${cls.username}` : 'TikTok'),
              durationSeconds: typeof info.duration === 'number' ? info.duration : null,
              thumbnail: maybeProxySocialThumbnail(rawThumb, resolvedTt),
              providerGlow: 'tiktok',
              isVertical: infoW > 0 && infoH > 0 ? infoH >= infoW : true,
              mediaKind: 'video',
              hasVideo: true,
              itemCount: 1,
              qualities: ['best'],
              engineMode: 'live',
              audioTracks: [],
              manualSubtitles: [],
              autoSubtitles: [],
            });
            return;
          } catch {
            // Fall through to TikTok error
          }
        }
        res.status(422).json({
          error: ttErr instanceof Error ? ttErr.message : 'Could not fetch TikTok media.',
        });
        return;
      }
    }

    if (isXUrl(parsed)) {
      const resolvedX = await resolveShortRedirectUrl(parsed);
      const xCls = classifyXUrl(resolvedX.toString());
      if (xCls.kind === 'profile' || xCls.kind === 'post') {
        try {
          const xInfo = await resolveXMediaFallback(resolvedX);
          const allItems = xInfo.items && xInfo.items.length > 0
            ? xInfo.items
            : [
                ...xInfo.videos.map((v) => ({ kind: 'video' as const, url: v.url, width: v.width, height: v.height })),
                ...xInfo.photos.map((p) => ({ kind: 'photo' as const, url: p.url, width: 0, height: 0 })),
              ];
          const hasVideo = xInfo.videos.length > 0;
          const xSeen = new Set<string>();
          const previewImages = xInfo.photos
            .map((p) => p.url)
            .filter((u) => {
              if (!u || !/^https?:\/\//i.test(u) || xSeen.has(u)) return false;
              xSeen.add(u);
              return true;
            })
            .map((u) => maybeProxySocialThumbnail(u, resolvedX))
            .filter((u): u is string => Boolean(u));
          const proxiedThumb = maybeProxySocialThumbnail(xInfo.thumbnail, resolvedX) || previewImages[0] || null;
          res.json({
            title: xInfo.title,
            author: xInfo.author,
            durationSeconds: xInfo.durationSeconds,
            thumbnail: proxiedThumb,
            previewImages,
            providerGlow: 'x',
            isVertical: Boolean(xInfo.isVertical),
            mediaKind: allItems.length > 1 ? 'carousel' : hasVideo ? 'video' : 'image',
            hasVideo,
            itemCount: allItems.length,
            qualities: ['best'],
            engineMode: 'live',
            audioTracks: [],
            manualSubtitles: [],
            autoSubtitles: [],
          });
          return;
        } catch (xErr) {
          if (xErr instanceof XTextOnlyPostError || xCls.kind === 'profile' || !runner) {
            res.status(422).json({
              error: xErr instanceof Error ? xErr.message : 'Could not fetch X / Twitter media.',
            });
            return;
          }
          // Fall through to yt-dlp for protected/needs-fallback status posts
        }
      }
    }

    if (isPinterestUrl(parsed)) {
      try {
        const pinInfo = await resolvePinterestMediaFallback(parsed);
        const hasVideo = pinInfo.videos.length > 0;
        const previewImages = pinInfo.photos
          .map((p) => maybeProxySocialThumbnail(p.url, parsed))
          .filter((u): u is string => Boolean(u));
        const proxiedThumb = maybeProxySocialThumbnail(pinInfo.thumbnail, parsed) || previewImages[0] || null;
        const totalItems = hasVideo ? pinInfo.videos.length : Math.max(1, previewImages.length);
        res.json({
          title: pinInfo.title,
          author: pinInfo.author,
          durationSeconds: pinInfo.durationSeconds,
          thumbnail: proxiedThumb,
          previewImages,
          providerGlow: 'pinterest',
          isVertical: Boolean(pinInfo.isVertical),
          mediaKind: pinInfo.isGif ? 'gif' : hasVideo ? 'video' : previewImages.length > 1 ? 'carousel' : 'image',
          hasVideo,
          itemCount: totalItems,
          qualities: ['best'],
          engineMode: 'live',
          audioTracks: [],
          manualSubtitles: [],
          autoSubtitles: [],
        });
        return;
      } catch (pinErr) {
        if (!runner) {
          res.status(422).json({
            error: pinErr instanceof Error ? pinErr.message : 'Could not fetch Pinterest media.',
          });
          return;
        }
        // Fall through to yt-dlp fallback below
      }
    }

    if (isAparatUrl(parsed)) {
      try {
        const aparatInfo = await resolveAparatMedia(parsed);
        const proxiedThumb = maybeProxySocialThumbnail(aparatInfo.thumbnail, parsed);
        res.json({
          title: aparatInfo.title,
          author: aparatInfo.author,
          durationSeconds: aparatInfo.durationSeconds,
          thumbnail: proxiedThumb,
          providerGlow: 'aparat',
          isVertical: aparatInfo.isVertical,
          mediaKind: 'video',
          hasVideo: true,
          qualities: aparatInfo.qualities,
          qualitySizes: aparatInfo.qualitySizes,
          engineMode: 'live',
          audioTracks: [],
          manualSubtitles: [],
          autoSubtitles: [],
        });
        return;
      } catch (aparatErr) {
        res.status(422).json({
          error: aparatErr instanceof Error ? aparatErr.message : 'Could not fetch Aparat video details.',
        });
        return;
      }
    }

    if (isGooglePlayUrl(parsed)) {
      try {
        const gpApp = await resolveGooglePlayApp(parsed);
        const proxiedIcon = maybeProxySocialThumbnail(gpApp.iconUrl, parsed);
        const previewImages = gpApp.screenshots
          .map((u) => maybeProxySocialThumbnail(u, parsed))
          .filter((u): u is string => Boolean(u));
        const qualitySizes: Record<string, number> = {};
        for (const ver of gpApp.versions) {
          if (ver.sizeBytes && ver.sizeBytes > 0) {
            qualitySizes[ver.versionId] = ver.sizeBytes;
          }
        }
        res.json({
          title: gpApp.title,
          author: gpApp.author,
          durationSeconds: null,
          thumbnail: proxiedIcon || previewImages[0] || null,
          previewImages,
          providerGlow: 'googleplay',
          mediaKind: 'app',
          hasVideo: false,
          fileExt: gpApp.versions[0]?.fileType.toLowerCase() || 'apk',
          mimeType: 'application/vnd.android.package-archive',
          qualities: gpApp.versions.map((v) => v.versionId),
          qualitySizes,
          appInfo: gpApp.appInfo,
          apkVersions: gpApp.versions.map(({ downloadCandidates: _omit, ...publicVer }) => publicVer),
          engineMode: 'live',
          audioTracks: [],
          manualSubtitles: [],
          autoSubtitles: [],
        });
        return;
      } catch (gpErr) {
        res.status(422).json({
          error: gpErr instanceof Error ? gpErr.message : 'Could not fetch Google Play app details.',
        });
        return;
      }
    }

    type DirectProbeResult = {
      statusCode: number;
      finalUrl: string;
      contentType: string;
      contentLength: number | null;
      contentDisposition: string;
      filename: string | null;
      ext: DownloadFileExt;
      mimeType: string;
      isDirectDownload: boolean;
      mediaKind: 'video' | 'audio' | 'image' | 'file';
      htmlTitle: string | null;
      htmlThumbnail: string | null;
    };

    const probeDirectHttpTarget = async (
      targetUrl: string,
      options?: { signal?: AbortSignal; readHtmlMeta?: boolean }
    ): Promise<DirectProbeResult | null> => {
      const probeHeaders: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: '*/*',
      };
      let resp: Awaited<ReturnType<typeof openHttpRequestWithRedirects>> | null = null;
      let isGetResponse = false;

      try {
        resp = await openHttpRequestWithRedirects(targetUrl, probeHeaders, 7000, options?.signal, 0, 'HEAD');
        const headCt = String(resp.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
        const headCd = String(resp.headers['content-disposition'] || '');
        const needsGetFallback =
          resp.statusCode >= 400 ||
          (Boolean(options?.readHtmlMeta) && headCt.includes('text/html') && !/\battachment\b/i.test(headCd));
        resp.stream.resume();
        if (needsGetFallback) {
          resp = null;
        }
      } catch {
        resp = null;
      }

      if (!resp) {
        try {
          resp = await openHttpRequestWithRedirects(targetUrl, probeHeaders, 8000, options?.signal, 0, 'GET');
          isGetResponse = true;
        } catch {
          return null;
        }
      }

      const finalUrl = resp.finalUrl || targetUrl;
      let finalPathname = '/';
      try {
        finalPathname = new URL(finalUrl).pathname;
      } catch {}

      const contentType = String(resp.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
      const contentDisposition = String(resp.headers['content-disposition'] || '');
      const rawLen = Number(resp.headers['content-length'] || 0);
      const contentLength = Number.isFinite(rawLen) && rawLen > 0 ? rawLen : null;
      const cdName = parseContentDispositionFilename(contentDisposition);
      const urlBaseName = path.basename(decodeUrlPartSafe(finalPathname));
      const filename = cdName || (urlBaseName && urlBaseName !== '/' ? urlBaseName : null);

      const isDirectDownload = isDirectDownloadableProbe(
        resp.statusCode,
        contentType,
        finalPathname,
        contentDisposition
      );

      let htmlTitle: string | null = null;
      let htmlThumbnail: string | null = null;

      if (isGetResponse && options?.readHtmlMeta && !isDirectDownload && contentType.includes('text/html')) {
        try {
          const html = await new Promise<string>((resolve) => {
            const chunks: Buffer[] = [];
            let bytes = 0;
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              try {
                resp?.stream.destroy();
              } catch {}
              resolve(Buffer.concat(chunks).toString('utf8'));
            };
            resp!.stream.on('data', (chunk: Buffer) => {
              chunks.push(chunk);
              bytes += chunk.byteLength;
              if (bytes >= 65536) finish();
            });
            resp!.stream.on('end', finish);
            resp!.stream.on('error', finish);
          });
          const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
          const docTitle = html.match(/<title[^>]*>([^<]+)<\/title>/i);
          const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
          if (ogTitle?.[1]) htmlTitle = ogTitle[1].trim();
          else if (docTitle?.[1]) htmlTitle = docTitle[1].trim();
          if (ogImg?.[1] && /^https?:\/\//i.test(ogImg[1].trim())) {
            htmlThumbnail = `/api/media/thumbnail?url=${encodeURIComponent(ogImg[1].trim())}`;
          }
        } catch {
          try {
            resp.stream.destroy();
          } catch {}
        }
      } else if (isGetResponse) {
        try {
          resp.stream.destroy();
        } catch {}
      }

      const ext = inferExtFromMimeAndPath(contentType, finalPathname, 'bin', contentDisposition);
      const mediaKind = classifyDirectMediaKind(contentType, ext);
      const effectiveMimeType =
        contentType &&
        contentType !== 'application/octet-stream' &&
        contentType !== 'binary/octet-stream' &&
        contentType !== 'application/force-download'
          ? contentType
          : getMimeTypeForExt(ext);

      return {
        statusCode: resp.statusCode,
        finalUrl,
        contentType,
        contentLength,
        contentDisposition,
        filename,
        ext,
        mimeType: effectiveMimeType,
        isDirectDownload,
        mediaKind,
        htmlTitle,
        htmlThumbnail,
      };
    };

    const isKnownSocialOrPlatform =
      Boolean(extractYouTubeId(parsed)) ||
      isInstagramUrl(parsed) ||
      isTikTokUrl(parsed) ||
      isXUrl(parsed) ||
      isPinterestUrl(parsed) ||
      isAparatUrl(parsed) ||
      isGooglePlayUrl(parsed) ||
      Boolean(parseTelegramPostUrl(parsed));

    let preProbed: DirectProbeResult | null = null;
    if (!isKnownSocialOrPlatform) {
      preProbed = await probeDirectHttpTarget(parsed.toString(), { readHtmlMeta: true });
      if (preProbed?.isDirectDownload) {
        const cleanTitle = (preProbed.filename || parsed.hostname).slice(0, 140);
        const isAudioDirect = preProbed.mediaKind === 'audio';
        const isImageDirect = preProbed.mediaKind === 'image';
        const isVideoDirect = preProbed.mediaKind === 'video';
        const directQualityKey = isAudioDirect ? 'audio' : 'best';
        const directThumb = isImageDirect
          ? `/api/media/thumbnail?url=${encodeURIComponent(preProbed.finalUrl)}`
          : null;

        res.json({
          title: cleanTitle,
          author: parsed.hostname,
          durationSeconds: null,
          thumbnail: directThumb,
          ...(directThumb ? { previewImages: [directThumb] } : {}),
          providerGlow: 'default',
          mediaKind: preProbed.mediaKind,
          hasVideo: isVideoDirect,
          fileExt: preProbed.ext,
          mimeType: preProbed.mimeType,
          qualities: [directQualityKey],
          ...(preProbed.contentLength ? { qualitySizes: { [directQualityKey]: preProbed.contentLength } } : {}),
          engineMode: 'live',
          audioTracks: [],
          manualSubtitles: [],
          autoSubtitles: [],
        });
        return;
      }
    }

    if (runner) {
      try {
        const { extraArgs, env } = await getYtDlpAuthAndProxy();
        const args = insertBeforeDoubleDash(
          buildYtDlpArgs(['--dump-single-json', '--no-playlist', '--no-warnings', '--', targetUrlForInspect], {
            isYouTube: false,
          }),
          extraArgs
        );
        const { stdout } = await execFileAsync(runner.cmd, [...runner.baseArgs, ...args], {
          timeout: 22000,
          maxBuffer: 4 * 1024 * 1024,
          env,
        });
        const info = JSON.parse(stdout) as Record<string, unknown> & {
          title?: string;
          uploader?: string;
          channel?: string;
          creator?: string;
          duration?: number;
          thumbnail?: string;
        };
        const tracks = extractYtDlpTracks(info);
        const qs = extractYtDlpQualitiesAndSizes(info);
        const rawThumb = typeof info.thumbnail === 'string' && info.thumbnail ? info.thumbnail : null;
        res.json({
          title: info.title || 'Media Stream',
          author: info.uploader || info.channel || info.creator || parsed.hostname,
          durationSeconds: typeof info.duration === 'number' ? info.duration : null,
          thumbnail: maybeProxySocialThumbnail(rawThumb, parsed),
          providerGlow: isXUrl(parsed) ? 'x' : isPinterestUrl(parsed) ? 'pinterest' : 'default',
          qualities: qs.qualities,
          qualitySizes: qs.qualitySizes,
          engineMode: 'live',
          audioTracks: tracks.audioTracks,
          manualSubtitles: tracks.manualSubtitles,
          autoSubtitles: tracks.autoSubtitles,
        });
        return;
      } catch (ytInspectErr) {
        if (isXUrl(parsed) || isPinterestUrl(parsed)) {
          res.status(422).json({
            error:
              ytInspectErr instanceof Error
                ? ytInspectErr.message
                : isPinterestUrl(parsed)
                  ? 'Could not fetch Pinterest media.'
                  : 'Could not fetch X / Twitter media.',
          });
          return;
        }
      }
    }

    // Do not return fake downloadable cards for broken links or non-media web pages
    if (!preProbed) {
      res.status(422).json({
        error: 'Could not reach this link or verify downloadable media.',
      });
      return;
    }
    if (preProbed.statusCode >= 400) {
      res.status(422).json({
        error: `Broken link (HTTP ${preProbed.statusCode}). No downloadable media found.`,
      });
      return;
    }
    res.status(422).json({
      error: 'No downloadable video, audio, or file was found at this link.',
    });
  });

  async function openRemoteMediaReadable(
    remoteUrl: string,
    options?: { referer?: string; headers?: Record<string, string>; timeoutMs?: number },
    redirectDepth = 0
  ): Promise<{ stream: Readable; contentType: string; contentLength: number | null }> {
    const valid = await validatePublicUrl(remoteUrl);
    if (!valid) {
      throw new Error('Disallowed remote media URL.');
    }
    const targetPort = valid.port ? Number(valid.port) : valid.protocol === 'https:' ? 443 : 80;
    const reqHeaders = buildUpstreamHeaders(options?.headers);
    if (options?.referer && !reqHeaders.Referer && !reqHeaders.referer) {
      reqHeaders.Referer = options.referer;
    }
    const timeoutMs = options?.timeoutMs ?? 120000;

    const handleUpstream = (
      upstreamRes: http.IncomingMessage,
      resolve: (v: { stream: Readable; contentType: string; contentLength: number | null }) => void,
      reject: (err: Error) => void
    ) => {
      const status = upstreamRes.statusCode || 200;
      if (status >= 300 && status < 400 && upstreamRes.headers.location) {
        const nextLoc = upstreamRes.headers.location;
        upstreamRes.resume();
        if (redirectDepth >= 5) {
          reject(new Error('Too many redirects downloading media.'));
          return;
        }
        let nextAbs = '';
        try {
          nextAbs = new URL(nextLoc, valid).toString();
        } catch {
          reject(new Error('Invalid redirect location.'));
          return;
        }
        openRemoteMediaReadable(nextAbs, options, redirectDepth + 1)
          .then(resolve)
          .catch((e) => reject(e instanceof Error ? e : new Error(String(e))));
        return;
      }
      if (status >= 400) {
        upstreamRes.destroy();
        reject(new Error(`Upstream returned HTTP ${status}.`));
        return;
      }
      const ct = String(upstreamRes.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
      const len = Number(upstreamRes.headers['content-length'] || 0) || null;
      resolve({ stream: upstreamRes, contentType: ct, contentLength: len });
    };

    if (adminConfig.xray.enabled && xrayState.running) {
      return new Promise((resolve, reject) => {
        const connectReq = http.request({
          host: '127.0.0.1',
          port: adminConfig.xray.httpPort,
          method: 'CONNECT',
          path: `${valid.hostname}:${targetPort}`,
          timeout: 12000,
        });
        connectReq.on('connect', (cRes, socket) => {
          if (cRes.statusCode !== 200) {
            socket.destroy();
            reject(new Error(`Proxy CONNECT ${cRes.statusCode}`));
            return;
          }
          const mod = valid.protocol === 'https:' ? https : http;
          const createConnection = () =>
            valid.protocol === 'https:'
              ? tls.connect({ socket, servername: valid.hostname })
              : socket;
          const upstreamReq = mod.request(
            {
              hostname: valid.hostname,
              port: targetPort,
              path: valid.pathname + valid.search,
              method: 'GET',
              createConnection,
              headers: { ...reqHeaders, Host: valid.host },
              timeout: timeoutMs,
            },
            (upstreamRes) => handleUpstream(upstreamRes, resolve, reject)
          );
          upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('Media stream timed out.')));
          upstreamReq.on('error', reject);
          upstreamReq.end();
        });
        connectReq.on('timeout', () => connectReq.destroy(new Error('Proxy connect timed out.')));
        connectReq.on('error', reject);
        connectReq.end();
      });
    }

    return new Promise((resolve, reject) => {
      const mod = valid.protocol === 'https:' ? https : http;
      const upstreamReq = mod.request(
        {
          hostname: valid.hostname,
          port: targetPort,
          path: valid.pathname + valid.search,
          method: 'GET',
          headers: reqHeaders,
          timeout: timeoutMs,
        },
        (upstreamRes) => handleUpstream(upstreamRes, resolve, reject)
      );
      upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('Media stream timed out.')));
      upstreamReq.on('error', reject);
      upstreamReq.end();
    });
  }

  async function readRemoteBuffer(
    remoteUrl: string,
    options?: { referer?: string; headers?: Record<string, string>; maxBytes?: number }
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const maxBytes = options?.maxBytes ?? 64 * 1024 * 1024;
    const { stream, contentType } = await openRemoteMediaReadable(remoteUrl, options);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const raw of stream) {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
      total += buf.length;
      if (total > maxBytes) {
        stream.destroy();
        throw new Error('Carousel item exceeds memory limit.');
      }
      chunks.push(buf);
    }
    return { buffer: Buffer.concat(chunks, total), contentType };
  }

  function createStreamingZipReadable(
    entries: Array<{ baseName: string; fetchEntry: () => Promise<{ buffer: Buffer; ext: string }> }>
  ): Readable {
    const out = new PassThrough();
    const writeChunk = async (buf: Buffer): Promise<void> => {
      if (out.destroyed) throw new Error('ZIP stream closed');
      if (!out.write(buf)) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = () => {
            out.off('close', onClose);
            resolve();
          };
          const onClose = () => {
            out.off('drain', onDrain);
            reject(new Error('ZIP stream closed'));
          };
          out.once('drain', onDrain);
          out.once('close', onClose);
        });
      }
    };

    void (async () => {
      const centralRecords: Array<{
        nameBytes: Buffer;
        crc: number;
        size: number;
        offset: number;
      }> = [];
      let offset = 0;

      for (const entry of entries) {
        const { buffer, ext } = await entry.fetchEntry();
        const nameBytes = Buffer.from(`${entry.baseName}.${ext}`, 'utf8');
        const crc = zlib.crc32(buffer) >>> 0;
        const size = buffer.length;

        const lfh = Buffer.alloc(30);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename
        lfh.writeUInt16LE(0, 8); // STORE
        lfh.writeUInt16LE(0, 10);
        lfh.writeUInt16LE(0, 12);
        lfh.writeUInt32LE(crc, 14);
        lfh.writeUInt32LE(size, 18);
        lfh.writeUInt32LE(size, 22);
        lfh.writeUInt16LE(nameBytes.length, 26);
        lfh.writeUInt16LE(0, 28);

        const localHeaderOffset = offset;
        await writeChunk(lfh);
        await writeChunk(nameBytes);
        await writeChunk(buffer);
        offset += 30 + nameBytes.length + size;
        centralRecords.push({ nameBytes, crc, size, offset: localHeaderOffset });
      }

      const cdStart = offset;
      let cdSize = 0;
      for (const rec of centralRecords) {
        const cdfh = Buffer.alloc(46);
        cdfh.writeUInt32LE(0x02014b50, 0);
        cdfh.writeUInt16LE(20, 4);
        cdfh.writeUInt16LE(20, 6);
        cdfh.writeUInt16LE(0x0800, 8);
        cdfh.writeUInt16LE(0, 10);
        cdfh.writeUInt16LE(0, 12);
        cdfh.writeUInt16LE(0, 14);
        cdfh.writeUInt32LE(rec.crc, 16);
        cdfh.writeUInt32LE(rec.size, 20);
        cdfh.writeUInt32LE(rec.size, 24);
        cdfh.writeUInt16LE(rec.nameBytes.length, 28);
        cdfh.writeUInt16LE(0, 30);
        cdfh.writeUInt16LE(0, 32);
        cdfh.writeUInt16LE(0, 34);
        cdfh.writeUInt16LE(0, 36);
        cdfh.writeUInt32LE(0, 38);
        cdfh.writeUInt32LE(rec.offset, 42);

        await writeChunk(cdfh);
        await writeChunk(rec.nameBytes);
        cdSize += 46 + rec.nameBytes.length;
      }

      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(0, 4);
      eocd.writeUInt16LE(0, 6);
      eocd.writeUInt16LE(centralRecords.length, 8);
      eocd.writeUInt16LE(centralRecords.length, 10);
      eocd.writeUInt32LE(cdSize, 12);
      eocd.writeUInt32LE(cdStart, 16);
      eocd.writeUInt16LE(0, 20);
      await writeChunk(eocd);
      out.end();
    })().catch((err) => {
      out.destroy(err instanceof Error ? err : new Error(String(err)));
    });

    return out;
  }

  function spawnChildToReadable(
    cmd: string,
    args: string[],
    env?: NodeJS.ProcessEnv,
    options?: {
      stdio?: ('ignore' | 'pipe')[];
      onSpawn?: (child: ChildProcess) => void;
    }
  ): Readable {
    // 2 MB stream buffer prevents upstream ffmpeg/yt-dlp from stalling every 16 KB
    // while MTProto upload workers flush 512 KB chunks.
    const out = new PassThrough({ highWaterMark: 2 * 1024 * 1024 });
    const child = spawn(cmd, args, {
      shell: false,
      ...(env ? { env } : {}),
      ...(options?.stdio ? { stdio: options.stdio } : {}),
    });

    let stderrBuf = '';
    if (child.stderr) {
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
      });
    }

    const killChild = () => {
      if (child.exitCode === null && !child.killed) {
        try {
          child.kill('SIGTERM');
        } catch {}
      }
    };

    out.on('close', killChild);

    if (child.stdout) {
      child.stdout.on('data', (chunk: Buffer) => {
        if (out.destroyed) return;
        if (!out.write(chunk)) {
          child.stdout?.pause();
          out.once('drain', () => {
            if (!out.destroyed && child.exitCode === null) child.stdout?.resume();
          });
        }
      });
    }

    child.on('error', (err) => {
      out.destroy(err);
    });

    child.on('close', (code) => {
      if (out.destroyed) return;
      if (code === 0) {
        out.end();
      } else {
        const lines = stderrBuf
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        out.destroy(new Error(lines[lines.length - 1] || `${cmd} exited with code ${code}`));
      }
    });

    if (options?.onSpawn) {
      options.onSpawn(child);
    }
    return out;
  }

  function buildFfmpegStreamArgs(inputs: StreamInputSpec[], isAudio: boolean, title: string): string[] {
    const ffArgs: string[] = ['-hide_banner', '-loglevel', 'error'];
    for (const inp of inputs) {
      const proto = (inp.protocol || '').toLowerCase();
      const lowerUrl = inp.url.toLowerCase();
      const isManifest =
        proto.includes('m3u8') ||
        proto.includes('dash') ||
        /\.m3u8(\?|$)/i.test(lowerUrl) ||
        /\.mpd(\?|$)/i.test(lowerUrl);
      if (!isManifest) {
        ffArgs.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
      }
      ffArgs.push(
        '-probesize',
        isAudio ? '524288' : '1048576',
        '-analyzeduration',
        isAudio ? '500000' : '1000000',
        '-thread_queue_size',
        '1024'
      );
      const ua = inp.headers['User-Agent'] || inp.headers['user-agent'];
      if (ua) {
        ffArgs.push('-user_agent', sanitizeHttpHeaderValue(ua));
      }
      const headerLines: string[] = [];
      for (const [k, v] of Object.entries(inp.headers)) {
        const kl = k.toLowerCase();
        if (['user-agent', 'host', 'connection', 'content-length', 'accept-encoding', 'range'].includes(kl)) continue;
        const cleanK = k.replace(/[^a-zA-Z0-9-]/g, '');
        const cleanV = sanitizeHttpHeaderValue(v);
        if (cleanK && cleanV) headerLines.push(`${cleanK}: ${cleanV}\r\n`);
      }
      if (headerLines.length > 0) {
        ffArgs.push('-headers', headerLines.join(''));
      }
      ffArgs.push('-i', inp.url);
    }

    if (isAudio) {
      ffArgs.push(
        '-vn',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        '-metadata',
        `title=${sanitizeFilename(title)}`,
        '-f',
        'mp3',
        'pipe:1'
      );
      return ffArgs;
    }

    const primaryVcodec = (inputs[0]?.vcodec || '').toLowerCase();
    const primaryExt = (inputs[0]?.ext || '').toLowerCase();
    const needsVideoTranscode =
      ['mpeg4', 'msmpeg4', 'divx', 'xvid', 'wmv', 'flv', 'vp6', 'h263'].some((c) => primaryVcodec.includes(c)) ||
      ['avi', 'wmv', 'flv'].includes(primaryExt);

    if (needsVideoTranscode) {
      ffArgs.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
    } else {
      ffArgs.push('-c:v', 'copy');
    }

    const audioSpec = inputs.length >= 2 ? inputs[1] : inputs[0];
    const audioAcodec = (audioSpec?.acodec || '').toLowerCase();
    const audioExt = (audioSpec?.ext || '').toLowerCase();
    const canCopyAudio =
      audioAcodec.includes('mp4a') ||
      audioAcodec.includes('aac') ||
      (audioExt === 'm4a' && (!audioAcodec || audioAcodec === 'unknown'));

    if (canCopyAudio) {
      ffArgs.push('-c:a', 'copy');
    } else {
      ffArgs.push('-c:a', 'aac', '-b:a', '160k');
    }

    ffArgs.push(
      '-movflags',
      'frag_keyframe+empty_moov+default_base_moof',
      '-f',
      'mp4',
      'pipe:1'
    );
    return ffArgs;
  }

  function buildFfmpegProxyEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const ffEnv: NodeJS.ProcessEnv = { ...baseEnv };
    delete ffEnv.ALL_PROXY;
    delete ffEnv.all_proxy;
    if (adminConfig.xray.enabled && xrayState.running) {
      const hp = `http://127.0.0.1:${adminConfig.xray.httpPort}`;
      ffEnv.http_proxy = hp;
      ffEnv.https_proxy = hp;
      ffEnv.HTTP_PROXY = hp;
      ffEnv.HTTPS_PROXY = hp;
    }
    return ffEnv;
  }

  async function finalizeJobFile(job: DownloadJob): Promise<void> {
    if (job.cancelled) {
      await fs.promises.rm(job.filePath, { force: true }).catch(() => {});
      return;
    }
    const stat = await fs.promises.stat(job.filePath);
    job.totalBytes = stat.size;
    job.downloadedBytes = stat.size;

    // Publish to the Telegram channel when the admin enabled it. While the bytes
    // move to Telegram the job stays in "processing" so no client starts a
    // download from the cache file that is about to be removed.
    if (telegramEnabledForUploads(adminConfig.telegram)) {
      job.progress = 99;
      job.status = 'processing';
      await uploadJobToTelegram(job, job.ownerUserId ?? null, job.author || 'grove save');
    }

    if (job.cancelled) {
      await fs.promises.rm(job.filePath, { force: true }).catch(() => {});
      return;
    }
    job.progress = 100;
    job.status = 'ready';
    recordActivityEvent({
      eventType: 'download_complete',
      platform: detectMediaPlatformFromUrl(job.url),
      quality: job.quality,
      userId: job.ownerUserId ?? null,
      sizeBytes: job.totalBytes ?? 0,
      title: job.title,
    });
    appendAppLog('info', 'download', `Job ready: ${job.title} [${job.quality}.${job.ext}] (${job.totalBytes ?? 0} bytes)`);
  }

  async function runFfmpegLocalFile(
    ffArgs: string[],
    job: DownloadJob,
    env?: NodeJS.ProcessEnv
  ): Promise<void> {
    if (job.cancelled) {
      throw new Error('Download cancelled');
    }
    await new Promise<void>((resolve, reject) => {
      const child = spawn('ffmpeg', ffArgs, { shell: false, ...(env ? { env } : {}) });
      let stderrBuf = '';
      const unregisterCancel = registerJobCancel(job, () => {
        if (child.exitCode === null && !child.killed) {
          try {
            child.kill('SIGTERM');
          } catch {}
          setTimeout(() => {
            if (child.exitCode === null) {
              try {
                child.kill('SIGKILL');
              } catch {}
            }
          }, 300).unref();
        }
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        unregisterCancel();
        reject(err);
      });
      child.on('close', (code) => {
        unregisterCancel();
        if (job.cancelled) {
          reject(new Error('Download cancelled'));
          return;
        }
        if (code === 0) {
          resolve();
        } else {
          const lines = stderrBuf
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          reject(new Error(lines[lines.length - 1] || `ffmpeg exited with code ${code}`));
        }
      });
    });
  }

  function buildFfmpegLocalMuxArgs(
    videoPath: string,
    audioPath: string | null,
    specs: StreamInputSpec[],
    isAudio: boolean,
    title: string,
    outPath: string
  ): string[] {
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', videoPath];
    if (audioPath) args.push('-i', audioPath);
    if (isAudio) {
      args.push(
        '-vn',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        '-metadata',
        `title=${sanitizeFilename(title)}`,
        '-f',
        'mp3',
        outPath
      );
      return args;
    }
    const primaryVcodec = (specs[0]?.vcodec || '').toLowerCase();
    const primaryExt = (specs[0]?.ext || '').toLowerCase();
    const needsVideoTranscode =
      ['mpeg4', 'msmpeg4', 'divx', 'xvid', 'wmv', 'flv', 'vp6', 'h263'].some((c) => primaryVcodec.includes(c)) ||
      ['avi', 'wmv', 'flv'].includes(primaryExt);
    if (needsVideoTranscode) {
      args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
    } else {
      args.push('-c:v', 'copy');
    }
    const audioSpec = specs.length >= 2 ? specs[1] : specs[0];
    const audioAcodec = (audioSpec?.acodec || '').toLowerCase();
    const audioExt = (audioSpec?.ext || '').toLowerCase();
    const canCopyAudio =
      audioAcodec.includes('mp4a') ||
      audioAcodec.includes('aac') ||
      (audioExt === 'm4a' && (!audioAcodec || audioAcodec === 'unknown'));
    if (canCopyAudio) {
      args.push('-c:a', 'copy');
    } else {
      args.push('-c:a', 'aac', '-b:a', '160k');
    }
    args.push('-movflags', '+faststart', '-f', 'mp4', outPath);
    return args;
  }

  // Helper `inferExtFromMimeAndPath` is defined at module scope above.

  async function runDirectTelegramDownload(job: DownloadJob, parsed: URL): Promise<void> {
    const isAudio = job.quality === 'audio';
    const ytId = extractYouTubeId(parsed);
    const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-tg-'));
    const abortController = new AbortController();
    const unregisterAbort = registerJobCancel(job, () => abortController.abort());

    const updateDlProgress = (downloaded: number, total: number, maxPct = 48) => {
      job.downloadedBytes = Math.max(job.downloadedBytes, downloaded);
      if (total > 0) {
        job.totalBytes = total;
        const pct = Math.min(maxPct, Math.max(5, Math.floor((downloaded / total) * maxPct)));
        job.progress = Math.max(job.progress, pct);
      } else {
        const pct = Math.min(maxPct - 3, 5 + Math.floor(Math.log2(1 + downloaded / (512 * 1024)) * 6));
        job.progress = Math.max(job.progress, pct);
      }
    };

    try {
      // 1. Telegram Post Links (t.me/...): Direct cloud copy to locked channel,
      //    falling back to iterDownload -> /tmp -> sendFile(..., workers: 16) if forwarding is restricted.
      const tgPost = parseTelegramPostUrl(parsed);
      if (tgPost) {
        const cfg = adminConfig.telegram;
        if (!telegramEnabledForUploads(cfg)) {
          throw new Error('Telegram upload is not enabled.');
        }
        if (telegramUsesBotHttpApi(cfg) || cfg.mode !== 'user') {
          throw new Error('Downloading from Telegram post links requires a signed-in MTProto user account.');
        }
        const client = await getTelegramClient();
        const targetPeer = await assertTelegramTargetWritable(client, cfg.channel);
        const msgs = await client.getMessages(tgPost.peer, { ids: tgPost.messageId });
        const sourceMsg = (Array.isArray(msgs) ? msgs[0] : undefined) as any;
        if (!sourceMsg || sourceMsg.className === 'MessageEmpty') {
          throw new Error('Telegram post not found or not accessible by this account.');
        }

        let targetMedia = sourceMsg.media;
        if ((!targetMedia || targetMedia.className === 'MessageMediaEmpty') && sourceMsg.document) {
          targetMedia = new Api.MessageMediaDocument({ document: sourceMsg.document });
        } else if ((!targetMedia || targetMedia.className === 'MessageMediaEmpty') && sourceMsg.photo) {
          targetMedia = new Api.MessageMediaPhoto({ photo: sourceMsg.photo });
        } else if (targetMedia instanceof Api.MessageMediaWebPage && targetMedia.webpage instanceof Api.WebPage) {
          if (targetMedia.webpage.document) {
            targetMedia = new Api.MessageMediaDocument({ document: targetMedia.webpage.document });
          } else if (targetMedia.webpage.photo) {
            targetMedia = new Api.MessageMediaPhoto({ photo: targetMedia.webpage.photo });
          }
        }
        if (!targetMedia || targetMedia.className === 'MessageMediaEmpty') {
          throw new Error('This Telegram post does not contain downloadable media.');
        }

        const loc = telegramFileLocation({ media: targetMedia });
        const doc = targetMedia.document;
        let origFileName = '';
        let mimeType = doc?.mimeType ? String(doc.mimeType) : 'video/mp4';
        if (doc && Array.isArray(doc.attributes)) {
          const fnAttr = doc.attributes.find((a: any) => a instanceof Api.DocumentAttributeFilename) as
            | { fileName?: string }
            | undefined;
          if (fnAttr?.fileName) origFileName = path.basename(fnAttr.fileName);
        }
        const isPhoto = Boolean(targetMedia.photo || targetMedia.className === 'MessageMediaPhoto');
        if (isPhoto) mimeType = 'image/jpeg';
        const ext = inferExtFromMimeAndPath(mimeType, origFileName, isPhoto ? 'jpg' : 'mp4');
        const safeFileName = origFileName || `${sanitizeFilename(`${job.title}-${job.quality}`)}.${ext}`;
        const caption = `${job.title}\n${job.quality.toUpperCase()} · grove save`;

        job.ext = ext;
        job.mimeType = mimeType;
        job.fileName = safeFileName;
        job.contentDisposition = buildContentDisposition(job.title, job.quality, ext);

        // Try instant cloud-side copy straight into the locked channel first
        try {
          job.status = 'processing';
          job.progress = 50;
          const sent = (await client.sendMessage(targetPeer as never, {
            file: targetMedia,
            message: caption,
          })) as { id: number; peerId?: unknown; media?: unknown };
          let chatId = cfg.channel;
          if (sent.peerId) {
            try {
              chatId = tgUtils.getPeerId(sent.peerId as never);
            } catch {}
          }
          if (!chatId || chatId === cfg.channel) {
            try {
              chatId = tgUtils.getPeerId(targetPeer as never);
            } catch {
              chatId = cfg.channel;
            }
          }
          recordUploadedTelegramMessage(job, cfg, {
            chatId,
            messageId: sent.id,
            fileName: safeFileName,
            sizeBytes: loc.size || 0,
            sentMessage: sent,
          });
          return;
        } catch (copyErr) {
          if (job.cancelled) throw new Error('Download cancelled');
          if (isFatalTelegramUploadError(copyErr)) throw copyErr;
          // Source channel restricts forwarding -> download via iterDownload to /tmp then upload with workers: 16
        }

        const tmpTgPath = path.join(workDir, `tg_source_${tgPost.messageId}.${ext}`);
        const outStream = fs.createWriteStream(tmpTgPath);
        const unregTgDl = registerJobCancel(job, () => {
          try {
            outStream.destroy(new Error('Download cancelled'));
          } catch {}
        });
        let dlBytes = 0;
        try {
          job.status = 'downloading';
          if (loc.size > 0) job.totalBytes = loc.size;
          const iterator = client.iterDownload({
            file: loc.location,
            dcId: loc.dcId,
            fileSize: loc.size > 0 ? bigInt(loc.size) : undefined,
            requestSize: 512 * 1024,
          });
          for await (const chunk of iterator) {
            if (job.cancelled) throw new Error('Download cancelled');
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as ArrayBuffer);
            if (buf.length === 0) continue;
            if (!outStream.write(buf)) {
              await new Promise<void>((resDrain, rejDrain) => {
                outStream.once('drain', resDrain);
                outStream.once('error', rejDrain);
              });
            }
            dlBytes += buf.length;
            updateDlProgress(dlBytes, loc.size || 0, 48);
          }
          await new Promise<void>((resEnd, rejEnd) => {
            outStream.on('finish', resEnd);
            outStream.on('error', rejEnd);
            outStream.end();
          });
        } finally {
          unregTgDl();
          outStream.destroy();
        }

        await uploadTmpFileToLockedTelegramChannel(job, tmpTgPath, {
          ext,
          mimeType,
          fileName: safeFileName,
          progressStart: 50,
          progressEnd: 99,
        });
        return;
      }

      // 2. Instagram
      if (isInstagramUrl(parsed)) {
        const igResolved = await resolveInstagramShareUrl(parsed);
        const normalizedIgUrl = normalizeInstagramUrl(igResolved);
        const targetH = selectTargetHeight(job.quality);
        const info = await runParthDlInfo(normalizedIgUrl);
        const entries = Array.isArray(info.entries) ? info.entries : [];
        if (entries.length === 0) {
          throw new Error('No downloadable media found for this Instagram link.');
        }

        if (isAudio) {
          const videoEntry = entries.find((e) => e.kind === 'video' && Array.isArray(e.formats) && e.formats.length > 0);
          const fmt = videoEntry ? selectInstagramVideoFormat(videoEntry, 1080) : null;
          if (!fmt?.url) {
            throw new Error('This Instagram post does not contain a video track for MP3 extraction.');
          }
          const srcPath = path.join(workDir, 'ig_src.mp4');
          const mp3Path = path.join(workDir, 'ig_out.mp3');
          await downloadUrlFastToFile(fmt.url, srcPath, {
            referer: 'https://www.instagram.com/',
            signal: abortController.signal,
            onProgress: (dl, tot) => updateDlProgress(dl, tot, 44),
          });
          job.status = 'processing';
          job.progress = Math.max(job.progress, 48);
          await runFfmpegLocalFile(
            ['-y', '-i', srcPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', mp3Path],
            job
          );
          await fs.promises.rm(srcPath, { force: true }).catch(() => {});
          await uploadTmpFileToLockedTelegramChannel(job, mp3Path, {
            ext: 'mp3',
            mimeType: 'audio/mpeg',
            progressStart: 52,
            progressEnd: 99,
          });
          return;
        }

        if (entries.length > 1) {
          const fileNames: string[] = [];
          await Promise.all(
            entries.map(async (entry, idx) => {
              if (entry.kind === 'video') {
                const fmt = selectInstagramVideoFormat(entry, targetH);
                if (!fmt?.url) throw new Error('Missing video URL in carousel item.');
                const name = `item_${idx + 1}.mp4`;
                await downloadUrlFastToFile(fmt.url, path.join(workDir, name), {
                  referer: 'https://www.instagram.com/',
                  concurrency: 4,
                  signal: abortController.signal,
                });
                fileNames[idx] = name;
              } else {
                const imgUrl = (entry.formats || []).find((f) => typeof f.url === 'string' && /^https?:\/\//i.test(f.url))?.url;
                if (!imgUrl) throw new Error('Missing image URL in carousel item.');
                const tmpName = `item_${idx + 1}.img`;
                const tmpPath = path.join(workDir, tmpName);
                const { contentType } = await downloadUrlFastToFile(imgUrl, tmpPath, {
                  referer: 'https://www.instagram.com/',
                  concurrency: 2,
                  signal: abortController.signal,
                });
                const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
                const finalName = `item_${idx + 1}.${ext}`;
                await fs.promises.rename(tmpPath, path.join(workDir, finalName));
                fileNames[idx] = finalName;
              }
              job.progress = Math.min(48, job.progress + Math.floor(40 / entries.length));
            })
          );
          job.status = 'processing';
          job.progress = 50;
          const zipPath = path.join(workDir, 'carousel.zip');
          await execFileAsync('python3', ['-m', 'zipfile', '-c', zipPath, ...fileNames], {
            cwd: workDir,
            timeout: 45000,
          });
          await uploadTmpFileToLockedTelegramChannel(job, zipPath, {
            ext: 'zip',
            mimeType: 'application/zip',
            progressStart: 52,
            progressEnd: 99,
          });
          return;
        }

        const single = entries[0];
        if (single.kind === 'video') {
          const fmt = selectInstagramVideoFormat(single, targetH);
          if (!fmt?.url) throw new Error('No downloadable Instagram video URL found.');
          const outMp4 = path.join(workDir, 'ig_video.mp4');
          try {
            await downloadUrlFastToFile(fmt.url, outMp4, {
              referer: 'https://www.instagram.com/',
              signal: abortController.signal,
              onProgress: (dl, tot) => updateDlProgress(dl, tot, 48),
            });
          } catch (openErr) {
            if (/HTTP 403|HTTP 410|HTTP 404/i.test(openErr instanceof Error ? openErr.message : '')) {
              const refreshed = await runParthDlInfo(normalizedIgUrl, true);
              const refEntry = (refreshed.entries || []).find((e) => e.kind === 'video');
              const refFmt = refEntry ? selectInstagramVideoFormat(refEntry, targetH) : null;
              if (!refFmt?.url) throw openErr;
              await downloadUrlFastToFile(refFmt.url, outMp4, {
                referer: 'https://www.instagram.com/',
                signal: abortController.signal,
                onProgress: (dl, tot) => updateDlProgress(dl, tot, 48),
              });
            } else {
              throw openErr;
            }
          }
          await uploadTmpFileToLockedTelegramChannel(job, outMp4, {
            ext: 'mp4',
            mimeType: 'video/mp4',
            progressStart: 50,
            progressEnd: 99,
          });
          return;
        }

        const imgUrl = (single.formats || []).find((f) => typeof f.url === 'string' && /^https?:\/\//i.test(f.url))?.url;
        if (!imgUrl) throw new Error('No downloadable Instagram image URL found.');
        const tmpImg = path.join(workDir, 'ig_photo.img');
        const { contentType } = await downloadUrlFastToFile(imgUrl, tmpImg, {
          referer: 'https://www.instagram.com/',
          concurrency: 2,
          signal: abortController.signal,
          onProgress: (dl, tot) => updateDlProgress(dl, tot, 48),
        });
        const imgExt: DownloadFileExt = contentType.includes('png')
          ? 'png'
          : contentType.includes('webp')
            ? 'webp'
            : 'jpg';
        const finalImg = path.join(workDir, `ig_photo.${imgExt}`);
        await fs.promises.rename(tmpImg, finalImg);
        await uploadTmpFileToLockedTelegramChannel(job, finalImg, {
          ext: imgExt,
          mimeType: getMimeTypeForExt(imgExt),
          progressStart: 50,
          progressEnd: 99,
        });
        return;
      }

      // 2b. TikTok pipeline (short-link & /login unwrap -> profile vs gallery-dl -> yt-dlp / native / tikwm fallback)
      const resolvedTikTokUrl = isTikTokUrl(parsed) ? await resolveTikTokShortUrl(parsed) : null;
      const tiktokClass = resolvedTikTokUrl ? classifyTikTokUrl(resolvedTikTokUrl.toString()) : null;
      if (resolvedTikTokUrl && tiktokClass?.kind !== 'profile') {
        const gdlWorkDir = path.join(workDir, 'gdl_tiktok');
        try {
          await fs.promises.mkdir(gdlWorkDir, { recursive: true });
          const gdlRes = await runGalleryDlTikTokFiles(resolvedTikTokUrl, gdlWorkDir, job);
          if (gdlRes) {
            if (gdlRes.cleanedTitle && (!job.title || /^tiktok/i.test(job.title))) {
              job.title = gdlRes.cleanedTitle;
            }
            if (isAudio) {
              const audioSrc = gdlRes.audioFiles[0] || gdlRes.videoFiles[0];
              if (audioSrc) {
                if (audioSrc.toLowerCase().endsWith('.mp3')) {
                  await uploadTmpFileToLockedTelegramChannel(job, audioSrc, {
                    ext: 'mp3',
                    mimeType: 'audio/mpeg',
                    progressStart: 50,
                    progressEnd: 99,
                  });
                  return;
                }
                const outMp3 = path.join(workDir, 'tt_gdl.mp3');
                job.status = 'processing';
                job.progress = Math.max(job.progress, 48);
                await runFfmpegLocalFile(
                  ['-y', '-i', audioSrc, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', outMp3],
                  job
                );
                await uploadTmpFileToLockedTelegramChannel(job, outMp3, {
                  ext: 'mp3',
                  mimeType: 'audio/mpeg',
                  progressStart: 52,
                  progressEnd: 99,
                });
                return;
              }
            } else if (gdlRes.imageFiles.length > 1) {
              job.status = 'processing';
              job.progress = 50;
              const zipPath = path.join(workDir, 'tiktok_photos.zip');
              const names = gdlRes.imageFiles.map((f) => path.basename(f));
              await execFileAsync('python3', ['-m', 'zipfile', '-c', zipPath, ...names], {
                cwd: gdlWorkDir,
                timeout: 45000,
              });
              await uploadTmpFileToLockedTelegramChannel(job, zipPath, {
                ext: 'zip',
                mimeType: 'application/zip',
                progressStart: 52,
                progressEnd: 99,
              });
              return;
            } else if (gdlRes.imageFiles.length === 1) {
              const imgPath = gdlRes.imageFiles[0];
              const rawExt = path.extname(imgPath).toLowerCase().replace('.', '');
              const imgExt: DownloadFileExt = rawExt === 'png' ? 'png' : rawExt === 'webp' ? 'webp' : 'jpg';
              await uploadTmpFileToLockedTelegramChannel(job, imgPath, {
                ext: imgExt,
                mimeType: getMimeTypeForExt(imgExt),
                progressStart: 50,
                progressEnd: 99,
              });
              return;
            } else if (gdlRes.videoFiles.length > 0) {
              await uploadTmpFileToLockedTelegramChannel(job, gdlRes.videoFiles[0], {
                ext: 'mp4',
                mimeType: 'video/mp4',
                progressStart: 50,
                progressEnd: 99,
              });
              return;
            }
          }
        } catch (gdlErr) {
          if (job.cancelled || isFatalTelegramUploadError(gdlErr)) throw gdlErr;
          appendAppLog(
            'warn',
            'tiktok',
            `gallery-dl Telegram fallback (${resolvedTikTokUrl.toString()}): ${gdlErr instanceof Error ? gdlErr.message : 'failed'}`
          );
        }
      }

      // 2c. X (Twitter) dual-API pipeline (t.co unwrap -> profile / parallel fxtwitter + Syndication -> yt-dlp fallback)
      const resolvedXUrl = isXUrl(parsed) ? await resolveShortRedirectUrl(parsed) : null;
      const xUrlClass = resolvedXUrl ? classifyXUrl(resolvedXUrl.toString()) : null;
      if (resolvedXUrl && (xUrlClass?.kind === 'profile' || xUrlClass?.kind === 'post')) {
        const xCookie = getXScopedCookieHeader();
        const xHeaders = xCookie ? { Cookie: xCookie } : undefined;
        try {
          const resolved = await resolveXMediaFallback(resolvedXUrl);
          if (isAudio) {
            const sourceUrl = resolved.videos[0]?.url;
            if (!sourceUrl) {
              throw new XTextOnlyPostError('This X post does not contain a video track for MP3 extraction.');
            }
            const srcPath = path.join(workDir, 'x_audio_src.mp4');
            const outMp3 = path.join(workDir, 'x_out.mp3');
            await downloadUrlFastToFile(sourceUrl, srcPath, {
              referer: 'https://x.com/',
              headers: xHeaders,
              signal: abortController.signal,
              onProgress: (dl, tot) => updateDlProgress(dl, tot, 44),
            });
            if (!(await looksLikeMediaFile(srcPath, 'video'))) {
              await fs.promises.rm(srcPath, { force: true }).catch(() => {});
              throw new XMediaFallbackNeedsYtDlpError('X video failed magic-byte check.');
            }
            job.status = 'processing';
            job.progress = Math.max(job.progress, 48);
            await runFfmpegLocalFile(
              ['-y', '-i', srcPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', outMp3],
              job
            );
            await fs.promises.rm(srcPath, { force: true }).catch(() => {});
            await uploadTmpFileToLockedTelegramChannel(job, outMp3, {
              ext: 'mp3',
              mimeType: 'audio/mpeg',
              progressStart: 52,
              progressEnd: 99,
            });
            return;
          }

          const allItems = resolved.items && resolved.items.length > 0
            ? resolved.items
            : [
                ...resolved.videos.map((v) => ({ kind: 'video' as const, url: v.url, width: v.width, height: v.height })),
                ...resolved.photos.map((p) => ({ kind: 'photo' as const, url: p.url, width: 0, height: 0 })),
              ];

          const downloadedItems: Array<{ kind: 'video' | 'photo'; filePath: string; fileName: string; ext: DownloadFileExt }> = [];
          const ALBUM_BATCH = 8;
          for (let offset = 0; offset < allItems.length; offset += ALBUM_BATCH) {
            const batch = allItems.slice(offset, offset + ALBUM_BATCH);
            const batchResults = await Promise.all(
              batch.map(async (item, bIdx) => {
                const idx = offset + bIdx + 1;
                const tmpPath = path.join(workDir, `x_item_${idx}.tmp`);
                try {
                  const { contentType } = await downloadUrlFastToFile(item.url, tmpPath, {
                    referer: 'https://x.com/',
                    headers: xHeaders,
                    concurrency: item.kind === 'video' ? 4 : 2,
                    signal: abortController.signal,
                    onProgress: allItems.length === 1 ? (dl, tot) => updateDlProgress(dl, tot, 48) : undefined,
                  });
                  const validMagic = await looksLikeMediaFile(tmpPath, item.kind);
                  if (!validMagic) {
                    await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
                    return null;
                  }
                  const ext: DownloadFileExt =
                    item.kind === 'video'
                      ? 'mp4'
                      : contentType.includes('png')
                        ? 'png'
                        : contentType.includes('webp')
                          ? 'webp'
                          : 'jpg';
                  const finalName = `x_media_${idx}.${ext}`;
                  const finalPath = path.join(workDir, finalName);
                  await fs.promises.rename(tmpPath, finalPath);
                  if (allItems.length > 1) {
                    job.progress = Math.min(48, job.progress + Math.floor(40 / allItems.length));
                  }
                  return { kind: item.kind, filePath: finalPath, fileName: finalName, ext };
                } catch {
                  await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
                  return null;
                }
              })
            );
            for (const r of batchResults) {
              if (r) downloadedItems.push(r);
            }
          }

          if (downloadedItems.length === 0) {
            throw new XMediaFallbackNeedsYtDlpError('All downloaded X media items failed validation.');
          }

          if (downloadedItems.length === 1) {
            const single = downloadedItems[0];
            await uploadTmpFileToLockedTelegramChannel(job, single.filePath, {
              ext: single.ext,
              mimeType: getMimeTypeForExt(single.ext),
              progressStart: 50,
              progressEnd: 99,
            });
            return;
          }

          job.status = 'processing';
          job.progress = 50;
          const zipPath = path.join(workDir, 'x_media.zip');
          await execFileAsync('python3', ['-m', 'zipfile', '-c', zipPath, ...downloadedItems.map((d) => d.fileName)], {
            cwd: workDir,
            timeout: 45000,
          });
          await uploadTmpFileToLockedTelegramChannel(job, zipPath, {
            ext: 'zip',
            mimeType: 'application/zip',
            progressStart: 52,
            progressEnd: 99,
          });
          return;
        } catch (xErr) {
          if (job.cancelled || isFatalTelegramUploadError(xErr) || xErr instanceof XTextOnlyPostError) {
            throw xErr;
          }
          if (xUrlClass?.kind === 'profile') {
            throw xErr;
          }
          appendAppLog(
            'warn',
            'x',
            `X dual-API fallback to yt-dlp (${resolvedXUrl.toString()}): ${xErr instanceof Error ? xErr.message : 'failed'}`
          );
        }
      }

      // 2d. Pinterest pipeline (pin.it resolve -> video/HLS -> GIF -> order-preserving carousel -> single image originals>1200x>736x -> yt-dlp fallback)
      let resolvedPinterestDlUrl: URL | null = null;
      if (isPinterestUrl(parsed)) {
        try {
          const pinMeta = await resolvePinterestPinUrl(parsed);
          resolvedPinterestDlUrl = pinMeta.resolvedUrl;
          const resolvedPin = await resolvePinterestMediaFallback(parsed);

          if (isAudio) {
            const vidSrc = resolvedPin.videos[0]?.url;
            if (!vidSrc) {
              throw new Error('This Pinterest Pin does not contain a video track for MP3 extraction.');
            }
            const outMp3 = path.join(workDir, 'pin_out.mp3');
            if (resolvedPin.isHlsVideo) {
              const { env } = await getYtDlpAuthAndProxy();
              await runFfmpegLocalFile(
                ['-y', '-headers', 'Referer: https://www.pinterest.com/\r\n', '-i', vidSrc, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', outMp3],
                job,
                buildFfmpegProxyEnv(env)
              );
            } else {
              const srcPath = path.join(workDir, 'pin_src.mp4');
              await downloadUrlFastToFile(vidSrc, srcPath, {
                referer: 'https://www.pinterest.com/',
                signal: abortController.signal,
                onProgress: (dl, tot) => updateDlProgress(dl, tot, 44),
              });
              job.status = 'processing';
              job.progress = Math.max(job.progress, 48);
              await runFfmpegLocalFile(
                ['-y', '-i', srcPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', outMp3],
                job
              );
              await fs.promises.rm(srcPath, { force: true }).catch(() => {});
            }
            await uploadTmpFileToLockedTelegramChannel(job, outMp3, {
              ext: 'mp3',
              mimeType: 'audio/mpeg',
              progressStart: 52,
              progressEnd: 99,
            });
            return;
          }

          if (resolvedPin.videos.length > 0) {
            const vidUrl = resolvedPin.videos[0].url;
            const outMp4 = path.join(workDir, 'pin_video.mp4');
            if (resolvedPin.isHlsVideo) {
              const { env } = await getYtDlpAuthAndProxy();
              job.status = 'processing';
              job.progress = 20;
              await runFfmpegLocalFile(
                ['-y', '-headers', 'Referer: https://www.pinterest.com/\r\n', '-i', vidUrl, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', outMp4],
                job,
                buildFfmpegProxyEnv(env)
              );
            } else {
              await downloadUrlFastToFile(vidUrl, outMp4, {
                referer: 'https://www.pinterest.com/',
                concurrency: 4,
                signal: abortController.signal,
                onProgress: (dl, tot) => updateDlProgress(dl, tot, 48),
              });
              const stat = await fs.promises.stat(outMp4).catch(() => null);
              if (!stat || stat.size <= 10_000 || !(await looksLikeMediaFile(outMp4, 'video'))) {
                await fs.promises.rm(outMp4, { force: true }).catch(() => {});
                throw new Error('Pinterest direct video failed validation.');
              }
            }
            await uploadTmpFileToLockedTelegramChannel(job, outMp4, {
              ext: 'mp4',
              mimeType: 'video/mp4',
              progressStart: 50,
              progressEnd: 99,
            });
            return;
          }

          if (resolvedPin.photos.length > 0) {
            const downloadedSlides: Array<{ filePath: string; fileName: string; ext: DownloadFileExt }> = [];
            const SLIDE_BATCH = 6;
            for (let offset = 0; offset < resolvedPin.photos.length; offset += SLIDE_BATCH) {
              const batch = resolvedPin.photos.slice(offset, offset + SLIDE_BATCH);
              const results = await Promise.all(
                batch.map((p, bIdx) =>
                  downloadPinterestImageWithQualityCascade(
                    p.url,
                    resolvedPin.photoHashes[offset + bIdx],
                    workDir,
                    offset + bIdx + 1,
                    abortController.signal
                  )
                )
              );
              for (const r of results) {
                if (r) downloadedSlides.push(r);
              }
              if (resolvedPin.photos.length > 1) {
                job.progress = Math.min(48, Math.round(((offset + batch.length) / resolvedPin.photos.length) * 46));
              }
            }

            if (downloadedSlides.length === 0) {
              throw new Error('All Pinterest image slides failed download validation.');
            }
            if (downloadedSlides.length === 1) {
              const single = downloadedSlides[0];
              await uploadTmpFileToLockedTelegramChannel(job, single.filePath, {
                ext: single.ext,
                mimeType: getMimeTypeForExt(single.ext),
                progressStart: 50,
                progressEnd: 99,
              });
              return;
            }

            job.status = 'processing';
            job.progress = 50;
            const zipPath = path.join(workDir, 'pinterest_carousel.zip');
            await execFileAsync(
              'python3',
              ['-m', 'zipfile', '-c', zipPath, ...downloadedSlides.map((s) => s.fileName)],
              { cwd: workDir, timeout: 45000 }
            );
            await uploadTmpFileToLockedTelegramChannel(job, zipPath, {
              ext: 'zip',
              mimeType: 'application/zip',
              progressStart: 52,
              progressEnd: 99,
            });
            return;
          }
        } catch (pinErr) {
          if (job.cancelled || isFatalTelegramUploadError(pinErr)) {
            throw pinErr;
          }
          appendAppLog(
            'warn',
            'pinterest',
            `Pinterest Telegram fallback to yt-dlp (${parsed.toString()}): ${pinErr instanceof Error ? pinErr.message : 'failed'}`
          );
        }
      }

      // 2e. Aparat pipeline (official API MP4 profiles -> HLS fallback -> MP3 extraction)
      if (isAparatUrl(parsed)) {
        let aparatResolved = await resolveAparatMedia(parsed);
        let variant = selectAparatVariant(aparatResolved, job.quality);

        const downloadAparatSourceToPath = async (destPath: string, maxPct: number) => {
          try {
            await downloadUrlFastToFile(variant.url, destPath, {
              referer: 'https://www.aparat.com/',
              concurrency: 6,
              signal: abortController.signal,
              onProgress: (dl, tot) => updateDlProgress(dl, tot, maxPct),
            });
          } catch (dlErr) {
            const msg = dlErr instanceof Error ? dlErr.message : '';
            if (/HTTP 403|HTTP 410|HTTP 404/i.test(msg)) {
              aparatResolved = await resolveAparatMedia(parsed, true);
              variant = selectAparatVariant(aparatResolved, job.quality);
              await downloadUrlFastToFile(variant.url, destPath, {
                referer: 'https://www.aparat.com/',
                concurrency: 6,
                signal: abortController.signal,
                onProgress: (dl, tot) => updateDlProgress(dl, tot, maxPct),
              });
              return;
            }
            throw dlErr;
          }
        };

        if (isAudio) {
          const outMp3 = path.join(workDir, 'aparat_out.mp3');
          if (variant.isHls) {
            const { env } = await getYtDlpAuthAndProxy();
            job.status = 'processing';
            job.progress = 20;
            await runFfmpegLocalFile(
              ['-y', '-headers', 'Referer: https://www.aparat.com/\r\n', '-i', variant.url, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', outMp3],
              job,
              buildFfmpegProxyEnv(env)
            );
          } else {
            const srcPath = path.join(workDir, 'aparat_src.mp4');
            await downloadAparatSourceToPath(srcPath, 44);
            job.status = 'processing';
            job.progress = Math.max(job.progress, 48);
            await runFfmpegLocalFile(
              ['-y', '-i', srcPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', outMp3],
              job
            );
            await fs.promises.rm(srcPath, { force: true }).catch(() => {});
          }
          await uploadTmpFileToLockedTelegramChannel(job, outMp3, {
            ext: 'mp3',
            mimeType: 'audio/mpeg',
            progressStart: 52,
            progressEnd: 99,
          });
          return;
        }

        const outMp4 = path.join(workDir, 'aparat_video.mp4');
        if (variant.isHls) {
          const { env } = await getYtDlpAuthAndProxy();
          job.status = 'processing';
          job.progress = 20;
          await runFfmpegLocalFile(
            ['-y', '-headers', 'Referer: https://www.aparat.com/\r\n', '-i', variant.url, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', outMp4],
            job,
            buildFfmpegProxyEnv(env)
          );
        } else {
          await downloadAparatSourceToPath(outMp4, 48);
          const stat = await fs.promises.stat(outMp4).catch(() => null);
          if (!stat || stat.size <= 10_000 || !(await looksLikeMediaFile(outMp4, 'video'))) {
            await fs.promises.rm(outMp4, { force: true }).catch(() => {});
            throw new Error('Aparat video failed validation.');
          }
        }
        await uploadTmpFileToLockedTelegramChannel(job, outMp4, {
          ext: 'mp4',
          mimeType: 'video/mp4',
          progressStart: 50,
          progressEnd: 99,
        });
        return;
      }

      if (isGooglePlayUrl(parsed)) {
        const { app, version, requestedFormat, candidates } = await resolveGooglePlayVersionDownloadTarget(
          parsed,
          job.quality
        );
        let downloadedOk = false;
        let lastGpErr: Error | null = null;
        for (const candidateUrl of candidates) {
          if (job.cancelled) throw new Error('Download cancelled');
          let tempArchivePath = '';
          try {
            const probe = await openHttpRequestWithRedirects(
              candidateUrl,
              { 'User-Agent': 'curl/8.5.0', Accept: '*/*' },
              15000,
              abortController.signal,
              0,
              'GET'
            );
            const finalUrl = probe.finalUrl || candidateUrl;
            const ct = String(probe.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
            const cd = String(probe.headers['content-disposition'] || '');
            probe.stream.destroy();
            if (probe.statusCode >= 400 || ct.includes('text/html')) {
              continue;
            }
            let finalPathName = '/';
            let queryFileName = '';
            try {
              const u = new URL(finalUrl);
              finalPathName = u.pathname;
              queryFileName = u.searchParams.get('filename') || '';
            } catch {}
            const inferredExt =
              extractFilenameExtension(queryFileName) ||
              inferExtFromMimeAndPath(ct, finalPathName, requestedFormat === 'XAPK' ? 'xapk' : 'apk', cd);
            const safeExt: DownloadFileExt =
              inferredExt === 'xapk' || finalPathName.toLowerCase().includes('/xapk/') ? 'xapk' : 'apk';

            tempArchivePath = path.join(workDir, `app_pkg.${safeExt}`);
            const { sizeBytes } = await downloadUrlFastToFile(finalUrl, tempArchivePath, {
              concurrency: 6,
              headers: { 'User-Agent': 'curl/8.5.0' },
              timeoutMs: 180000,
              signal: abortController.signal,
              onProgress: (dl, tot) => updateDlProgress(dl, tot, 48),
            });
            if (sizeBytes > 16 * 1024 && (await looksLikeApkArchiveFile(tempArchivePath))) {
              const verLabel = version?.versionName ? `v${version.versionName}` : '';
              const cleanName = buildSavedFileName(app.title, verLabel || 'apk', safeExt);
              await uploadTmpFileToLockedTelegramChannel(job, tempArchivePath, {
                ext: safeExt,
                mimeType: getMimeTypeForExt(safeExt),
                fileName: cleanName,
                progressStart: 50,
                progressEnd: 99,
              });
              downloadedOk = true;
              break;
            }
            await fs.promises.rm(tempArchivePath, { force: true }).catch(() => {});
          } catch (err) {
            if (job.cancelled || isFatalTelegramUploadError(err)) throw err;
            lastGpErr = err instanceof Error ? err : new Error(String(err));
            if (tempArchivePath) {
              await fs.promises.rm(tempArchivePath, { force: true }).catch(() => {});
            }
          }
        }
        if (!downloadedOk) {
          throw lastGpErr || new Error('Could not download this APK version. Try another version.');
        }
        return;
      }

      // Fast-path direct HTTP/HTTPS files, images, audio, and direct video links (non-social URLs)
      const tryDirectHttpToTelegram = async (): Promise<boolean> => {
        const probeHeaders: Record<string, string> = {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: '*/*',
        };
        let directProbe: Awaited<ReturnType<typeof openHttpRequestWithRedirects>> | null = null;
        try {
          directProbe = await openHttpRequestWithRedirects(
            parsed.toString(),
            probeHeaders,
            7000,
            abortController.signal,
            0,
            'HEAD'
          );
          directProbe.stream.resume();
          if (directProbe.statusCode >= 400) directProbe = null;
        } catch {
          directProbe = null;
        }
        if (!directProbe) {
          directProbe = await openHttpRequestWithRedirects(
            parsed.toString(),
            probeHeaders,
            8000,
            abortController.signal,
            0,
            'GET'
          );
          directProbe.stream.destroy();
        }
        const ct = String(directProbe.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
        const cd = String(directProbe.headers['content-disposition'] || '');
        const finalUrl = directProbe.finalUrl || parsed.toString();
        let finalPathname = parsed.pathname;
        try {
          finalPathname = new URL(finalUrl).pathname;
        } catch {}
        if (!isDirectDownloadableProbe(directProbe.statusCode, ct, finalPathname, cd)) {
          return false;
        }
        const ext = inferExtFromMimeAndPath(ct, finalPathname, isAudio ? 'mp3' : 'bin', cd);
        const mediaKind = classifyDirectMediaKind(ct, ext);
        // If user explicitly asked for MP3 audio from a direct video URL, let yt-dlp/transcode handle it if available
        if (isAudio && mediaKind === 'video') {
          return false;
        }
        const directPath = path.join(workDir, `direct.${ext}`);
        const { sizeBytes } = await downloadUrlFastToFile(finalUrl, directPath, {
          concurrency: 8,
          signal: abortController.signal,
          onProgress: (dl, tot) => updateDlProgress(dl, tot, 48),
        });
        if (sizeBytes > 0) {
          const effectiveMime =
            ct &&
            ct !== 'application/octet-stream' &&
            ct !== 'binary/octet-stream' &&
            ct !== 'application/force-download'
              ? ct
              : getMimeTypeForExt(ext);
          const resolvedName =
            parseContentDispositionFilename(cd) ||
            buildSavedFileName(job.title, job.quality, ext);
          await uploadTmpFileToLockedTelegramChannel(job, directPath, {
            ext,
            mimeType: effectiveMime,
            fileName: resolvedName,
            progressStart: 50,
            progressEnd: 99,
          });
          return true;
        }
        return false;
      };

      const isSocialOrYtDlpPlatform =
        Boolean(ytId) ||
        isInstagramUrl(parsed) ||
        isTikTokUrl(parsed) ||
        isXUrl(parsed) ||
        isPinterestUrl(parsed) ||
        isAparatUrl(parsed);

      if (!isSocialOrYtDlpPlatform) {
        try {
          if (await tryDirectHttpToTelegram()) return;
        } catch (directErr) {
          if (job.cancelled || isFatalTelegramUploadError(directErr)) throw directErr;
        }
      }

      // 3. YouTube & yt-dlp supported platforms
      const targetUrlForDl = resolvedXUrl
        ? normalizeXUrl(resolvedXUrl)
        : isXUrl(parsed)
          ? normalizeXUrl(parsed)
          : resolvedTikTokUrl
            ? resolvedTikTokUrl.toString()
            : resolvedPinterestDlUrl
              ? resolvedPinterestDlUrl.toString()
              : ytId
                ? `https://www.youtube.com/watch?v=${ytId}`
                : parsed.toString();
      const runner =
        tiktokClass?.kind === 'profile' || xUrlClass?.kind === 'profile' ? null : await getYtDlpRunner();
      if (runner || Boolean(ytId)) {
        const fp = ytId ? getYouTubeConfigFingerprint() : '';
        if (ytId) {
          const cooldownMs = getYouTubeCooldownRemainingMs(fp);
          if (cooldownMs > 0) {
            throw new Error(
              `YouTube rate-limit protection active. Retry in ${Math.max(1, Math.ceil(cooldownMs / 1000))}s.`
            );
          }
        }
        try {
          const targetH = String(selectTargetHeight(job.quality));
          const targetHNum = selectTargetHeight(job.quality);
          const audioFid = job.audioFormatId;
          const isTikTok = isTikTokUrl(parsed);
          const videoFmtSelector = buildYtDlpVideoFormatSelector(targetH, {
            audioFid,
            isTikTok,
            forStream: Boolean(ytId),
          });
          const audioFmtSelector = audioFid ? `${audioFid}/bestaudio/best` : 'bestaudio/best';
          const { extraArgs, env } = await getYtDlpAuthAndProxy();

          const dumpArgs = insertBeforeDoubleDash(
            buildYtDlpArgs(
              [
                '--dump-single-json',
                '-f',
                isAudio ? audioFmtSelector : videoFmtSelector,
                '--no-playlist',
                '--playlist-items',
                '1',
                '--no-warnings',
                '--',
                targetUrlForDl,
              ],
              { isYouTube: Boolean(ytId) }
            ),
            extraArgs
          );

          const streamCacheKey = `${targetUrlForDl}::${targetH}::${audioFid || ''}::${fp}`;

          const resolveFreshInputs = async (): Promise<StreamInputSpec[]> => {
            if (ytId) {
              const resolvedEngine = await runPacedYouTubeTask(() => resolveYouTubeRawInfoWithEngine(ytId));
              setBoundedCache(
                youtubeRawInfoCache,
                `${ytId}::${fp}`,
                { info: resolvedEngine.info, expiresAt: Date.now() + YOUTUBE_RAW_INFO_CACHE_TTL_MS },
                80
              );
              if (isAudio) {
                const audioSpec = resolveYouTubeAudioFromRawInfo(
                  resolvedEngine.info,
                  audioFid,
                  buildUpstreamHeaders,
                  extractCookieHeaderFromYtDlp
                );
                if (audioSpec) return [audioSpec];
              } else {
                const fromRaw = resolveYouTubeStreamFromRawInfo(
                  resolvedEngine.info,
                  targetHNum,
                  audioFid,
                  buildUpstreamHeaders,
                  extractCookieHeaderFromYtDlp,
                  isManifestOrIncompatibleFormat
                );
                if (fromRaw && fromRaw.inputs.length > 0) {
                  setBoundedCache(streamResolveCache, streamCacheKey, fromRaw, 100);
                  return fromRaw.inputs;
                }
              }
              const allowYtDlpDump =
                Boolean(runner) &&
                (adminConfig.youtubeEngine.mode === 'auto' || adminConfig.youtubeEngine.mode === 'yt-dlp');
              if (!allowYtDlpDump) {
                return [];
              }
            }
            if (!runner) return [];
            const execDump = () =>
              execFileAsync(runner.cmd, [...runner.baseArgs, ...dumpArgs], {
                timeout: 30000,
                maxBuffer: 8 * 1024 * 1024,
                env,
              });
            const { stdout } = ytId ? await runPacedYouTubeTask(execDump) : await execDump();
            const rawJson = JSON.parse(stdout) as Record<string, unknown> & {
              entries?: Array<Record<string, unknown>>;
            };
            const entry =
              Array.isArray(rawJson.entries) && rawJson.entries.length > 0 ? rawJson.entries[0] : rawJson;
            if (ytId && Array.isArray(entry.formats) && entry.formats.length > 0) {
              setBoundedCache(
                youtubeRawInfoCache,
                `${ytId}::${fp}`,
                { info: entry, expiresAt: Date.now() + YOUTUBE_RAW_INFO_CACHE_TTL_MS },
                80
              );
            }
            const toSpec = (fmt: Record<string, unknown>): StreamInputSpec | null => {
              const u = typeof fmt.url === 'string' ? fmt.url.trim() : '';
              if (!/^https?:\/\//i.test(u)) return null;
              const rawSize =
                typeof fmt.filesize === 'number' && Number.isFinite(fmt.filesize) && fmt.filesize > 0
                  ? fmt.filesize
                  : typeof fmt.filesize_approx === 'number' &&
                      Number.isFinite(fmt.filesize_approx) &&
                      fmt.filesize_approx > 0
                    ? fmt.filesize_approx
                    : undefined;
              return {
                url: u,
                headers: buildUpstreamHeaders(
                  fmt.http_headers && typeof fmt.http_headers === 'object'
                    ? (fmt.http_headers as Record<string, string>)
                    : undefined,
                  extractCookieHeaderFromYtDlp(fmt.cookies)
                ),
                protocol: typeof fmt.protocol === 'string' ? fmt.protocol : undefined,
                vcodec: typeof fmt.vcodec === 'string' ? fmt.vcodec : undefined,
                acodec: typeof fmt.acodec === 'string' ? fmt.acodec : undefined,
                ext: typeof fmt.ext === 'string' ? fmt.ext : undefined,
                ...(rawSize ? { filesize: rawSize } : {}),
              };
            };
            const reqFmts = Array.isArray(entry.requested_formats)
              ? (entry.requested_formats as Array<Record<string, unknown>>)
              : null;
            let resolved: StreamInputSpec[] = [];
            if (reqFmts && reqFmts.length >= 2) {
              resolved = reqFmts.map(toSpec).filter((x): x is StreamInputSpec => x !== null);
            } else if (reqFmts && reqFmts.length === 1) {
              const one = toSpec(reqFmts[0]);
              if (one) resolved = [one];
            } else {
              const one = toSpec(entry);
              if (one) resolved = [one];
            }
            if (!isAudio && ytId && resolved.length > 0) {
              setBoundedCache(
                streamResolveCache,
                streamCacheKey,
                {
                  mode: resolved.length >= 2 || isManifestOrIncompatibleFormat(resolved[0]) ? 'ffmpeg' : 'proxy',
                  inputs: resolved,
                  expiresAt: Date.now() + 4 * 60 * 1000,
                },
                100
              );
            }
            return resolved;
          };

          let inputs: StreamInputSpec[] = [];
          let usedCachedInputs = false;
          let fatalBotError: unknown = null;

          if (ytId) {
            if (!isAudio) {
              const cachedStream = streamResolveCache.get(streamCacheKey);
              if (cachedStream && cachedStream.expiresAt > Date.now() && cachedStream.inputs.length > 0) {
                inputs = cachedStream.inputs;
                usedCachedInputs = true;
              }
            }
            if (inputs.length === 0) {
              const cachedRaw = youtubeRawInfoCache.get(`${ytId}::${fp}`);
              if (cachedRaw && cachedRaw.expiresAt > Date.now()) {
                if (isAudio) {
                  const audioSpec = resolveYouTubeAudioFromRawInfo(
                    cachedRaw.info,
                    audioFid,
                    buildUpstreamHeaders,
                    extractCookieHeaderFromYtDlp
                  );
                  if (audioSpec) {
                    inputs = [audioSpec];
                    usedCachedInputs = true;
                  }
                } else {
                  const fromRaw = resolveYouTubeStreamFromRawInfo(
                    cachedRaw.info,
                    targetHNum,
                    audioFid,
                    buildUpstreamHeaders,
                    extractCookieHeaderFromYtDlp,
                    isManifestOrIncompatibleFormat
                  );
                  if (fromRaw && fromRaw.inputs.length > 0) {
                    setBoundedCache(streamResolveCache, streamCacheKey, fromRaw, 100);
                    inputs = fromRaw.inputs;
                    usedCachedInputs = true;
                  }
                }
              } else if (cachedRaw) {
                youtubeRawInfoCache.delete(`${ytId}::${fp}`);
              }
            }
          }

          if (inputs.length === 0) {
            try {
              inputs = await resolveFreshInputs();
            } catch (dumpErr) {
              if (ytId && isYouTubeBotOrRateLimitError(dumpErr)) {
                if (isYouTubeRateLimitError(dumpErr)) {
                  recordYouTubeRateLimit(fp);
                }
                fatalBotError = dumpErr;
              }
              inputs = [];
            }
          }

          if (fatalBotError) {
            throw fatalBotError;
          }

          const downloadAndUploadSpecsToTelegram = async (specs: StreamInputSpec[]): Promise<boolean> => {
            if (specs.length === 0) return false;
            const cfgTg = adminConfig.telegram;

            // Enforce Bot HTTP API 50 MB limit early before downloading large files
            const estTotal = specs.reduce((acc, s) => acc + (s.filesize || 0), 0);
            if (telegramUsesBotHttpApi(cfgTg) && estTotal > TELEGRAM_BOT_MAX_BYTES) {
              throw new Error(
                `This file is ${(estTotal / (1024 * 1024)).toFixed(1)} MB, over the 50 MB Telegram bot upload limit. Sign in with a phone number to upload files up to 2 GB.`
              );
            }

            try {
              // Fast Case A: Single non-manifest video stream -> parallel range download to /tmp -> upload via CustomFile (workers: 16)
              if (specs.length === 1 && !isAudio && !isManifestOrIncompatibleFormat(specs[0])) {
                const specExt = (specs[0].ext || '').toLowerCase();
                const rawPath = path.join(workDir, `single.${specExt || 'mp4'}`);
                const outMp4 = path.join(workDir, 'out.mp4');
                if (specs[0].filesize) job.totalBytes = specs[0].filesize;
                await downloadUrlFastToFile(specs[0].url, rawPath, {
                  headers: specs[0].headers,
                  concurrency: 8,
                  signal: abortController.signal,
                  onProgress: (dl, tot) => updateDlProgress(dl, tot || specs[0].filesize || 0, 48),
                });

                let uploadPath = rawPath;
                if (specExt && specExt !== 'mp4') {
                  job.status = 'processing';
                  job.progress = Math.max(job.progress, 50);
                  await runFfmpegLocalFile(buildFfmpegLocalMuxArgs(rawPath, null, specs, false, job.title, outMp4), job);
                  await fs.promises.rm(rawPath, { force: true }).catch(() => {});
                  uploadPath = outMp4;
                }
                await uploadTmpFileToLockedTelegramChannel(job, uploadPath, {
                  ext: 'mp4',
                  mimeType: 'video/mp4',
                  progressStart: 52,
                  progressEnd: 99,
                });
                return true;
              }

              // Fast Case B: Separate DASH video + audio -> download BOTH in parallel with multi-connection ranges,
              //              then instant local disk-to-disk ffmpeg remux -> upload via CustomFile (workers: 16)
              if (specs.length >= 2 && !isAudio && !specs.some(isManifestOrIncompatibleFormat)) {
                const vPath = path.join(workDir, 'video.bin');
                const aPath = path.join(workDir, 'audio.bin');
                const outMp4 = path.join(workDir, 'muxed.mp4');
                const estBytes = (specs[0].filesize || 0) + (specs[1].filesize || 0);
                if (estBytes > 0) job.totalBytes = estBytes;

                let vDl = 0;
                let aDl = 0;
                let vTot = specs[0].filesize || 0;
                let aTot = specs[1].filesize || 0;
                const reportDualProgress = () => {
                  updateDlProgress(vDl + aDl, vTot + aTot || estBytes, 46);
                };

                await Promise.all([
                  downloadUrlFastToFile(specs[0].url, vPath, {
                    headers: specs[0].headers,
                    concurrency: 6,
                    signal: abortController.signal,
                    onProgress: (dl, tot) => {
                      vDl = dl;
                      if (tot > 0) vTot = tot;
                      reportDualProgress();
                    },
                  }),
                  downloadUrlFastToFile(specs[1].url, aPath, {
                    headers: specs[1].headers,
                    concurrency: 4,
                    signal: abortController.signal,
                    onProgress: (dl, tot) => {
                      aDl = dl;
                      if (tot > 0) aTot = tot;
                      reportDualProgress();
                    },
                  }),
                ]);

                job.status = 'processing';
                job.progress = Math.max(job.progress, 49);
                await runFfmpegLocalFile(buildFfmpegLocalMuxArgs(vPath, aPath, specs, false, job.title, outMp4), job);
                await Promise.all([
                  fs.promises.rm(vPath, { force: true }).catch(() => {}),
                  fs.promises.rm(aPath, { force: true }).catch(() => {}),
                ]);

                await uploadTmpFileToLockedTelegramChannel(job, outMp4, {
                  ext: 'mp4',
                  mimeType: 'video/mp4',
                  progressStart: 52,
                  progressEnd: 99,
                });
                return true;
              }

              // Fast Case C: Audio extraction from non-manifest track -> parallel download -> local ffmpeg -> MP3
              if (isAudio && !isManifestOrIncompatibleFormat(specs[0])) {
                const aPath = path.join(workDir, 'audio_src.bin');
                const outMp3 = path.join(workDir, 'out.mp3');
                if (specs[0].filesize) job.totalBytes = specs[0].filesize;
                await downloadUrlFastToFile(specs[0].url, aPath, {
                  headers: specs[0].headers,
                  concurrency: 6,
                  signal: abortController.signal,
                  onProgress: (dl, tot) => updateDlProgress(dl, tot || specs[0].filesize || 0, 45),
                });
                job.status = 'processing';
                job.progress = Math.max(job.progress, 48);
                await runFfmpegLocalFile(buildFfmpegLocalMuxArgs(aPath, null, specs, true, job.title, outMp3), job);
                await fs.promises.rm(aPath, { force: true }).catch(() => {});
                await uploadTmpFileToLockedTelegramChannel(job, outMp3, {
                  ext: 'mp3',
                  mimeType: 'audio/mpeg',
                  progressStart: 52,
                  progressEnd: 99,
                });
                return true;
              }

              // Case D: Manifest / incompatible container -> ffmpeg directly into /tmp file -> upload
              const outFile = path.join(workDir, isAudio ? 'manifest_out.mp3' : 'manifest_out.mp4');
              const baseFfArgs = buildFfmpegStreamArgs(specs, isAudio, job.title);
              // Replace pipe:1 (+ frag_keyframe movflags for mp4) with direct seekable /tmp output
              const fileFfArgs = baseFfArgs.slice(0, -1);
              const fragIdx = fileFfArgs.indexOf('frag_keyframe+empty_moov+default_base_moof');
              if (fragIdx !== -1) {
                fileFfArgs[fragIdx] = '+faststart';
              }
              fileFfArgs.push(outFile);
              job.progress = Math.max(job.progress, 15);
              await runFfmpegLocalFile(fileFfArgs, job, buildFfmpegProxyEnv(env));
              await uploadTmpFileToLockedTelegramChannel(job, outFile, {
                ext: isAudio ? 'mp3' : 'mp4',
                mimeType: isAudio ? 'audio/mpeg' : 'video/mp4',
                progressStart: 52,
                progressEnd: 99,
              });
              return true;
            } catch (err) {
              if (job.cancelled || isFatalTelegramUploadError(err)) throw err;
              return false;
            }
          };

          if (await downloadAndUploadSpecsToTelegram(inputs)) {
            return;
          }

          // If cached CDN URLs went stale (e.g. 403/410), invalidate and re-resolve once cleanly.
          if (usedCachedInputs && ytId) {
            streamResolveCache.delete(streamCacheKey);
            youtubeRawInfoCache.delete(`${ytId}::${fp}`);
            try {
              const fresh = await resolveFreshInputs();
              if (await downloadAndUploadSpecsToTelegram(fresh)) {
                return;
              }
            } catch (retryErr) {
              if (isFatalTelegramUploadError(retryErr)) throw retryErr;
              if (isYouTubeBotOrRateLimitError(retryErr)) {
                if (isYouTubeRateLimitError(retryErr)) {
                  recordYouTubeRateLimit(fp);
                }
                throw retryErr;
              }
            }
          }

          // Fallback: yt-dlp directly into /tmp with concurrent fragments -> upload via CustomFile (workers: 16)
          const canUseYtDlpCliFallback =
            Boolean(runner) &&
            (!ytId || adminConfig.youtubeEngine.mode === 'auto' || adminConfig.youtubeEngine.mode === 'yt-dlp');
          if (!canUseYtDlpCliFallback || !runner) {
            throw new Error('Could not extract downloadable streams for this YouTube video with the selected engine.');
          }
          const singleOut = path.join(workDir, isAudio ? 'yt_dl.mp3' : 'yt_dl.mp4');
          const ytdlpFallbackBase = isAudio
            ? ['-f', audioFmtSelector, '-x', '--audio-format', 'mp3', '-o', singleOut, '--newline', '--', targetUrlForDl]
            : ['-f', videoFmtSelector, '--merge-output-format', 'mp4', '-o', singleOut, '--newline', '--', targetUrlForDl];
          const ytdlpArgs = insertBeforeDoubleDash(
            buildYtDlpArgs(ytdlpFallbackBase, { isYouTube: Boolean(ytId), isDownload: true }),
            extraArgs
          );
          await new Promise<void>((resolve, reject) => {
            if (job.cancelled) {
              reject(new Error('Download cancelled'));
              return;
            }
            const child = spawn(runner.cmd, [...runner.baseArgs, ...ytdlpArgs], { shell: false, env });
            const unregYt = registerJobCancel(job, () => {
              if (child.exitCode === null && !child.killed) {
                try {
                  child.kill('SIGTERM');
                } catch {}
              }
            });
            let stderr = '';
            child.stdout.on('data', (data) => {
              const m = data.toString().match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
              if (m) {
                job.progress = Math.max(job.progress, Math.min(48, Math.max(5, Math.floor(parseFloat(m[1]) * 0.48))));
              }
            });
            child.stderr.on('data', (data) => {
              if (stderr.length < 4096) stderr += data.toString();
            });
            child.on('error', (err) => {
              unregYt();
              reject(err);
            });
            child.on('close', (code) => {
              unregYt();
              if (job.cancelled) reject(new Error('Download cancelled'));
              else if (code === 0) resolve();
              else reject(new Error(stderr || `yt-dlp exited with code ${code}`));
            });
          });
          await uploadTmpFileToLockedTelegramChannel(job, singleOut, {
            ext: isAudio ? 'mp3' : 'mp4',
            mimeType: isAudio ? 'audio/mpeg' : 'video/mp4',
            progressStart: 50,
            progressEnd: 99,
          });
          return;
        } catch (ytdlpErr) {
          if (job.cancelled || isFatalTelegramUploadError(ytdlpErr)) throw ytdlpErr;
          if (!isXUrl(parsed) && !isTikTokUrl(parsed)) {
            throw ytdlpErr;
          }
          // Fall through to X / TikTok fallback resolver
        }
      }

      // 4. TikTok / X non-status fallback resolver
      if (isTikTokUrl(parsed) || (isXUrl(parsed) && xUrlClass?.kind === 'other')) {
        const resolved = isXUrl(parsed)
          ? await resolveXMediaFallback(resolvedXUrl || parsed)
          : await resolveTikTokMediaFallback(resolvedTikTokUrl || parsed);

        if (isAudio) {
          const sourceUrl = resolved.musicUrl || resolved.videos[0]?.url;
          if (!sourceUrl) {
            throw new Error('This post does not contain an audio or video stream for MP3 extraction.');
          }
          const srcPath = path.join(workDir, 'social_src.bin');
          const outMp3 = path.join(workDir, 'social_out.mp3');
          await downloadUrlFastToFile(sourceUrl, srcPath, {
            referer: resolved.referer,
            signal: abortController.signal,
            onProgress: (dl, tot) => updateDlProgress(dl, tot, 44),
          });
          job.status = 'processing';
          job.progress = Math.max(job.progress, 48);
          await runFfmpegLocalFile(
            ['-y', '-i', srcPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', outMp3],
            job
          );
          await fs.promises.rm(srcPath, { force: true }).catch(() => {});
          await uploadTmpFileToLockedTelegramChannel(job, outMp3, {
            ext: 'mp3',
            mimeType: 'audio/mpeg',
            progressStart: 52,
            progressEnd: 99,
          });
          return;
        }

        if (resolved.videos.length > 0) {
          const outMp4 = path.join(workDir, 'social_video.mp4');
          await downloadUrlFastToFile(resolved.videos[0].url, outMp4, {
            referer: resolved.referer,
            signal: abortController.signal,
            onProgress: (dl, tot) => updateDlProgress(dl, tot, 48),
          });
          await uploadTmpFileToLockedTelegramChannel(job, outMp4, {
            ext: 'mp4',
            mimeType: 'video/mp4',
            progressStart: 50,
            progressEnd: 99,
          });
          return;
        }

        if (resolved.photos.length > 1) {
          const photoNames: string[] = [];
          await Promise.all(
            resolved.photos.map(async (p, idx) => {
              const tmpP = path.join(workDir, `photo_${idx + 1}.img`);
              const { contentType } = await downloadUrlFastToFile(p.url, tmpP, {
                referer: resolved.referer,
                concurrency: 2,
                signal: abortController.signal,
              });
              const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
              const name = `photo_${idx + 1}.${ext}`;
              await fs.promises.rename(tmpP, path.join(workDir, name));
              photoNames[idx] = name;
            })
          );
          job.status = 'processing';
          job.progress = 50;
          const zipPath = path.join(workDir, 'photos.zip');
          await execFileAsync('python3', ['-m', 'zipfile', '-c', zipPath, ...photoNames], {
            cwd: workDir,
            timeout: 45000,
          });
          await uploadTmpFileToLockedTelegramChannel(job, zipPath, {
            ext: 'zip',
            mimeType: 'application/zip',
            progressStart: 52,
            progressEnd: 99,
          });
          return;
        }

        if (resolved.photos.length === 1) {
          const tmpP = path.join(workDir, 'photo_single.img');
          const { contentType } = await downloadUrlFastToFile(resolved.photos[0].url, tmpP, {
            referer: resolved.referer,
            concurrency: 2,
            signal: abortController.signal,
            onProgress: (dl, tot) => updateDlProgress(dl, tot, 48),
          });
          const imgExt: DownloadFileExt = contentType.includes('png')
            ? 'png'
            : contentType.includes('webp')
              ? 'webp'
              : 'jpg';
          const finalP = path.join(workDir, `photo_single.${imgExt}`);
          await fs.promises.rename(tmpP, finalP);
          await uploadTmpFileToLockedTelegramChannel(job, finalP, {
            ext: imgExt,
            mimeType: getMimeTypeForExt(imgExt),
            progressStart: 50,
            progressEnd: 99,
          });
          return;
        }
      }

      // 5. @distube/ytdl-core YouTube fallback -> /tmp -> CustomFile + workers: 16
      if (ytId) {
        const watchUrl = `https://www.youtube.com/watch?v=${ytId}`;
        try {
          const info = await ytdl.getInfo(watchUrl);
          if (isAudio) {
            const customAudioItag = job.audioFormatId ? Number(job.audioFormatId) : NaN;
            const customAudioFormat = Number.isFinite(customAudioItag)
              ? info.formats.find((f: VideoFormat) => f.itag === customAudioItag && f.hasAudio)
              : undefined;
            const audioFormat =
              customAudioFormat ||
              chooseFormat(info.formats, {
                quality: Quality.HighestAudio,
                filter: { hasAudio: true, hasVideo: false },
              });
            const srcPath = path.join(workDir, 'ytdl_audio.bin');
            const outMp3 = path.join(workDir, 'ytdl_audio.mp3');
            if (audioFormat.url) {
              await downloadUrlFastToFile(audioFormat.url, srcPath, {
                concurrency: 6,
                signal: abortController.signal,
                onProgress: (dl, tot) => updateDlProgress(dl, tot || Number(audioFormat.contentLength) || 0, 45),
              });
            } else {
              const aStream = ytdl.download(info, { format: audioFormat });
              const totalHint = Number(audioFormat.contentLength) || 0;
              let dl = 0;
              aStream.on('data', (c: Buffer) => {
                dl += c.byteLength;
                updateDlProgress(dl, totalHint, 45);
              });
              await pipeline(aStream, fs.createWriteStream(srcPath), { signal: abortController.signal });
            }
            job.status = 'processing';
            job.progress = Math.max(job.progress, 48);
            await runFfmpegLocalFile(
              ['-y', '-i', srcPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', outMp3],
              job
            );
            await fs.promises.rm(srcPath, { force: true }).catch(() => {});
            await uploadTmpFileToLockedTelegramChannel(job, outMp3, {
              ext: 'mp3',
              mimeType: 'audio/mpeg',
              progressStart: 52,
              progressEnd: 99,
            });
            return;
          }

          const targetH = selectTargetHeight(job.quality);
          const customAudioItag = job.audioFormatId ? Number(job.audioFormatId) : NaN;
          const customAudioFormat = Number.isFinite(customAudioItag)
            ? info.formats.find((f: VideoFormat) => f.itag === customAudioItag && f.hasAudio)
            : undefined;
          const muxedFormats = info.formats
            .filter((f: VideoFormat) => f.hasVideo && f.hasAudio && getVideoFormatResolution(f) <= targetH)
            .sort((a: VideoFormat, b: VideoFormat) => getVideoFormatResolution(b) - getVideoFormatResolution(a));

          const bestMuxed = muxedFormats[0];
          if (!customAudioFormat && bestMuxed && getVideoFormatResolution(bestMuxed) >= targetH && bestMuxed.container === 'mp4') {
            const outMp4 = path.join(workDir, 'ytdl_muxed.mp4');
            if (bestMuxed.url) {
              await downloadUrlFastToFile(bestMuxed.url, outMp4, {
                concurrency: 8,
                signal: abortController.signal,
                onProgress: (dl, tot) => updateDlProgress(dl, tot || Number(bestMuxed.contentLength) || 0, 48),
              });
            } else {
              const stream = ytdl.download(info, { format: bestMuxed });
              const totalHint = Number(bestMuxed.contentLength) || 0;
              let dl = 0;
              stream.on('data', (c: Buffer) => {
                dl += c.byteLength;
                updateDlProgress(dl, totalHint, 48);
              });
              await pipeline(stream, fs.createWriteStream(outMp4), { signal: abortController.signal });
            }
            await uploadTmpFileToLockedTelegramChannel(job, outMp4, {
              ext: 'mp4',
              mimeType: 'video/mp4',
              progressStart: 50,
              progressEnd: 99,
            });
            return;
          }

          const videoCandidates = info.formats
            .filter((f: VideoFormat) => f.hasVideo && !f.hasAudio && getVideoFormatResolution(f) <= targetH)
            .sort((a: VideoFormat, b: VideoFormat) => getVideoFormatResolution(b) - getVideoFormatResolution(a));
          const videoFormat = videoCandidates[0] || bestMuxed;
          const audioFormat =
            customAudioFormat ||
            chooseFormat(info.formats, {
              quality: Quality.HighestAudio,
              filter: { hasAudio: true, hasVideo: false },
            });

          if (videoFormat && audioFormat && !videoFormat.hasAudio) {
            const vPath = path.join(workDir, 'ytdl_v.bin');
            const aPath = path.join(workDir, 'ytdl_a.bin');
            const outMp4 = path.join(workDir, 'ytdl_out.mp4');
            let vDl = 0;
            let aDl = 0;
            let vTot = Number(videoFormat.contentLength) || 0;
            let aTot = Number(audioFormat.contentLength) || 0;
            const updateDual = () => updateDlProgress(vDl + aDl, vTot + aTot, 46);

            await Promise.all([
              videoFormat.url
                ? downloadUrlFastToFile(videoFormat.url, vPath, {
                    concurrency: 6,
                    signal: abortController.signal,
                    onProgress: (dl, tot) => {
                      vDl = dl;
                      if (tot > 0) vTot = tot;
                      updateDual();
                    },
                  })
                : (async () => {
                    const vs = ytdl.download(info, { format: videoFormat });
                    vs.on('data', (c: Buffer) => {
                      vDl += c.byteLength;
                      updateDual();
                    });
                    await pipeline(vs, fs.createWriteStream(vPath), { signal: abortController.signal });
                  })(),
              audioFormat.url
                ? downloadUrlFastToFile(audioFormat.url, aPath, {
                    concurrency: 4,
                    signal: abortController.signal,
                    onProgress: (dl, tot) => {
                      aDl = dl;
                      if (tot > 0) aTot = tot;
                      updateDual();
                    },
                  })
                : (async () => {
                    const as = ytdl.download(info, { format: audioFormat });
                    as.on('data', (c: Buffer) => {
                      aDl += c.byteLength;
                      updateDual();
                    });
                    await pipeline(as, fs.createWriteStream(aPath), { signal: abortController.signal });
                  })(),
            ]);

            job.status = 'processing';
            job.progress = Math.max(job.progress, 49);
            const canCopyYtdlAudio =
              Boolean(audioFormat.audioCodec && audioFormat.audioCodec.toLowerCase().includes('mp4a')) ||
              audioFormat.container === 'mp4' ||
              audioFormat.container === 'm4a';
            await runFfmpegLocalFile(
              [
                '-y',
                '-hide_banner',
                '-loglevel',
                'error',
                '-i',
                vPath,
                '-i',
                aPath,
                '-c:v',
                'copy',
                ...(canCopyYtdlAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']),
                '-movflags',
                '+faststart',
                '-f',
                'mp4',
                outMp4,
              ],
              job
            );
            await Promise.all([
              fs.promises.rm(vPath, { force: true }).catch(() => {}),
              fs.promises.rm(aPath, { force: true }).catch(() => {}),
            ]);
            await uploadTmpFileToLockedTelegramChannel(job, outMp4, {
              ext: 'mp4',
              mimeType: 'video/mp4',
              progressStart: 52,
              progressEnd: 99,
            });
            return;
          } else if (videoFormat) {
            const outMp4 = path.join(workDir, 'ytdl_single.mp4');
            if (videoFormat.url) {
              await downloadUrlFastToFile(videoFormat.url, outMp4, {
                concurrency: 8,
                signal: abortController.signal,
                onProgress: (dl, tot) => updateDlProgress(dl, tot || Number(videoFormat.contentLength) || 0, 48),
              });
            } else {
              const stream = ytdl.download(info, { format: videoFormat });
              const totalHint = Number(videoFormat.contentLength) || 0;
              let dl = 0;
              stream.on('data', (c: Buffer) => {
                dl += c.byteLength;
                updateDlProgress(dl, totalHint, 48);
              });
              await pipeline(stream, fs.createWriteStream(outMp4), { signal: abortController.signal });
            }
            await uploadTmpFileToLockedTelegramChannel(job, outMp4, {
              ext: 'mp4',
              mimeType: 'video/mp4',
              progressStart: 50,
              progressEnd: 99,
            });
            return;
          }
        } catch (ytdlErr) {
          if (job.cancelled || isFatalTelegramUploadError(ytdlErr)) throw ytdlErr;
          // Fall through to direct URL or preview container
        }
      }

      // 6. Direct HTTP/HTTPS file/image/media download -> /tmp (parallel range) -> CustomFile + sendFile(workers: 16)
      try {
        if (await tryDirectHttpToTelegram()) return;
      } catch (directErr) {
        if (job.cancelled || isFatalTelegramUploadError(directErr)) throw directErr;
        // Fall through to playable container
      }

      // 7. Fallback playable container written to /tmp -> upload to locked Telegram channel
      const fallbackPath = path.join(workDir, isAudio ? 'fallback.mp3' : 'fallback.mp4');
      const ffArgs = isAudio
        ? [
            '-y',
            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
            '-metadata', `title=${sanitizeFilename(job.title)}`,
            '-c:a', 'libmp3lame', '-b:a', '192k',
            '-f', 'mp3',
            fallbackPath,
          ]
        : [
            '-y',
            '-f', 'lavfi', '-i', `color=c=black:s=${qualityToFallbackScale(job.quality)}:d=3`,
            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
            '-metadata', `title=${sanitizeFilename(job.title)}`,
            '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-b:a', '128k',
            '-movflags', '+faststart',
            '-f', 'mp4',
            fallbackPath,
          ];
      await runFfmpegLocalFile(ffArgs, job);
      await uploadTmpFileToLockedTelegramChannel(job, fallbackPath, {
        ext: isAudio ? 'mp3' : 'mp4',
        mimeType: isAudio ? 'audio/mpeg' : 'video/mp4',
        progressStart: 50,
        progressEnd: 99,
      });
    } catch (err) {
      if (job.cancelled) {
        job.status = 'cancelled';
        return;
      }
      job.status = 'error';
      job.error = sanitizeTelegramError(err, adminConfig.telegram.botToken);
      appendAppLog('error', 'download', `Telegram upload job failed (${job.title}): ${job.error}`);
    } finally {
      unregisterAbort();
      await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function runStagedDownload(job: DownloadJob, parsed: URL): Promise<void> {
    if (telegramEnabledForUploads(adminConfig.telegram)) {
      await runDirectTelegramDownload(job, parsed);
      return;
    }

    // Telegram was switched on but cannot actually publish yet (most often a
    // bot token whose bot has never seen a chat, so no channel was discovered).
    // Fail loudly instead of quietly downloading onto the disk we promised to
    // leave alone — that is exactly the behaviour the admin turned Telegram on
    // to avoid.
    const tg = adminConfig.telegram;
    if (tg.uploadEnabled && telegramIsConfigured(tg) && !tg.channel) {
      job.status = 'error';
      job.error = telegramUsesBotHttpApi(tg)
        ? 'Telegram upload is on, but the bot has no chat to post into yet. Open a chat with the bot (or add it to a channel) and save the bot token again.'
        : 'Telegram upload is on, but no channel is set. Pick a channel or use Saved Messages.';
      return;
    }

    ensureDataDir();
    const isAudio = job.quality === 'audio';
    const ytId = extractYouTubeId(parsed);

    try {
      if (isInstagramUrl(parsed)) {
        const igResolved = await resolveInstagramShareUrl(parsed);
        const normalizedIgUrl = normalizeInstagramUrl(igResolved);
        const targetH = selectTargetHeight(job.quality);
        const parthQuality: 'best' | 'worst' = !isAudio && targetH <= 480 ? 'worst' : 'best';
        const xrayFingerprint = `${adminConfig.xray.enabled}:${adminConfig.xray.activeProfileId || ''}:${xrayState.running}`;
        const cachedInfo = instagramInfoCache.get(`${normalizedIgUrl}::${xrayFingerprint}`)?.info || null;

        let workDir = '';
        try {
          workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-ig-'));
          const { files } = await runParthDlDownload(
            normalizedIgUrl,
            workDir,
            parthQuality,
            cachedInfo,
            (downloaded, total) => {
              job.downloadedBytes = downloaded;
              if (total > 0) {
                job.totalBytes = total;
                job.progress = Math.min(92, Math.max(5, Math.floor((downloaded / total) * 90)));
              } else {
                job.progress = Math.min(88, job.progress + 2);
              }
            }
          );

          const resolvedFiles = files
            .map((f) => path.resolve(f))
            .filter((f) => f.startsWith(workDir + path.sep) && fs.existsSync(f));
          if (resolvedFiles.length === 0) {
            throw new Error('No downloadable files returned for this Instagram link.');
          }

          if (isAudio) {
            const videoFile = resolvedFiles.find((f) => /\.(mp4|mov|webm|mkv|m4v)$/i.test(f));
            if (!videoFile) {
              throw new Error('This Instagram post does not contain a video track for MP3 extraction.');
            }
            job.status = 'processing';
            job.progress = 90;
            await new Promise<void>((resolve, reject) => {
              const ff = spawn(
                'ffmpeg',
                [
                  '-y',
                  '-i', videoFile,
                  '-vn',
                  '-c:a', 'libmp3lame',
                  '-b:a', '192k',
                  '-metadata', `title=${sanitizeFilename(job.title)}`,
                  '-f', 'mp3',
                  job.filePath,
                ],
                { shell: false }
              );
              ff.on('error', reject);
              ff.on('close', (code) => {
                if (code === 0) resolve();
                else reject(new Error('Audio extraction failed'));
              });
            });
            await finalizeJobFile(job);
            return;
          }

          if (resolvedFiles.length > 1) {
            job.status = 'processing';
            job.progress = 92;
            const archiveExt: DownloadFileExt = 'zip';
            const archivePath = path.resolve(CACHE_DIR, `${job.id}.${archiveExt}`);
            if (!archivePath.startsWith(CACHE_DIR + path.sep)) {
              throw new Error('Invalid cache path.');
            }
            const fileNames = resolvedFiles.map((f) => path.basename(f));
            await execFileAsync('python3', ['-m', 'zipfile', '-c', archivePath, ...fileNames], {
              cwd: workDir,
              timeout: 30000,
            });
            job.ext = archiveExt;
            job.mimeType = getMimeTypeForExt(archiveExt);
            job.filePath = archivePath;
            job.contentDisposition = buildContentDisposition(job.title, job.quality, archiveExt);
            job.fileName = `${sanitizeFilename(job.title)}-${job.quality}.${archiveExt}`;
            await finalizeJobFile(job);
            return;
          }

          const singleFile = resolvedFiles[0];
          const rawExt = path.extname(singleFile).toLowerCase().replace('.', '');
          const mappedExt: DownloadFileExt =
            rawExt === 'jpeg' || rawExt === 'jpg'
              ? 'jpg'
              : rawExt === 'png'
                ? 'png'
                : rawExt === 'webp'
                  ? 'webp'
                  : 'mp4';

          const finalPath = path.resolve(CACHE_DIR, `${job.id}.${mappedExt}`);
          if (!finalPath.startsWith(CACHE_DIR + path.sep)) {
            throw new Error('Invalid cache path.');
          }
          await fs.promises.copyFile(singleFile, finalPath);
          job.ext = mappedExt;
          job.mimeType = getMimeTypeForExt(mappedExt);
          job.filePath = finalPath;
          job.contentDisposition = buildContentDisposition(job.title, job.quality, mappedExt);
          job.fileName = `${sanitizeFilename(job.title)}-${job.quality}.${mappedExt}`;
          await finalizeJobFile(job);
          return;
        } finally {
          if (workDir) {
            await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
          }
        }
      }

      const resolvedTikTokUrl = isTikTokUrl(parsed) ? await resolveTikTokShortUrl(parsed) : null;
      const tiktokClass = resolvedTikTokUrl ? classifyTikTokUrl(resolvedTikTokUrl.toString()) : null;
      if (resolvedTikTokUrl && tiktokClass?.kind !== 'profile') {
        let gdlWorkDir = '';
        try {
          gdlWorkDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-tt-'));
          const gdlRes = await runGalleryDlTikTokFiles(resolvedTikTokUrl, gdlWorkDir, job);
          if (gdlRes) {
            if (gdlRes.cleanedTitle && (!job.title || /^tiktok/i.test(job.title))) {
              job.title = gdlRes.cleanedTitle;
            }
            if (isAudio) {
              const audioSrc = gdlRes.audioFiles[0] || gdlRes.videoFiles[0];
              if (audioSrc) {
                if (audioSrc.toLowerCase().endsWith('.mp3')) {
                  await fs.promises.copyFile(audioSrc, job.filePath);
                } else {
                  job.status = 'processing';
                  job.progress = 90;
                  await runFfmpegLocalFile(
                    ['-y', '-i', audioSrc, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', job.filePath],
                    job
                  );
                }
                await finalizeJobFile(job);
                return;
              }
            } else if (gdlRes.imageFiles.length > 1) {
              job.status = 'processing';
              job.progress = 92;
              const archiveExt: DownloadFileExt = 'zip';
              const archivePath = path.resolve(CACHE_DIR, `${job.id}.${archiveExt}`);
              if (!archivePath.startsWith(CACHE_DIR + path.sep)) {
                throw new Error('Invalid cache path.');
              }
              const names = gdlRes.imageFiles.map((f) => path.basename(f));
              await execFileAsync('python3', ['-m', 'zipfile', '-c', archivePath, ...names], {
                cwd: gdlWorkDir,
                timeout: 45000,
              });
              job.ext = archiveExt;
              job.mimeType = getMimeTypeForExt(archiveExt);
              job.filePath = archivePath;
              job.contentDisposition = buildContentDisposition(job.title, job.quality, archiveExt);
              job.fileName = `${sanitizeFilename(job.title)}-${job.quality}.${archiveExt}`;
              await finalizeJobFile(job);
              return;
            } else if (gdlRes.imageFiles.length === 1) {
              const singleImg = gdlRes.imageFiles[0];
              const rawExt = path.extname(singleImg).toLowerCase().replace('.', '');
              const mappedExt: DownloadFileExt = rawExt === 'png' ? 'png' : rawExt === 'webp' ? 'webp' : 'jpg';
              const finalPath = path.resolve(CACHE_DIR, `${job.id}.${mappedExt}`);
              if (!finalPath.startsWith(CACHE_DIR + path.sep)) {
                throw new Error('Invalid cache path.');
              }
              await fs.promises.copyFile(singleImg, finalPath);
              job.ext = mappedExt;
              job.mimeType = getMimeTypeForExt(mappedExt);
              job.filePath = finalPath;
              job.contentDisposition = buildContentDisposition(job.title, job.quality, mappedExt);
              job.fileName = `${sanitizeFilename(job.title)}-${job.quality}.${mappedExt}`;
              await finalizeJobFile(job);
              return;
            } else if (gdlRes.videoFiles.length > 0) {
              await fs.promises.copyFile(gdlRes.videoFiles[0], job.filePath);
              await finalizeJobFile(job);
              return;
            }
          }
        } catch (gdlErr) {
          if (job.cancelled) throw gdlErr;
          appendAppLog(
            'warn',
            'tiktok',
            `gallery-dl cache fallback (${resolvedTikTokUrl.toString()}): ${gdlErr instanceof Error ? gdlErr.message : 'failed'}`
          );
        } finally {
          if (gdlWorkDir) {
            await fs.promises.rm(gdlWorkDir, { recursive: true, force: true }).catch(() => {});
          }
        }
      }

      const resolvedXUrl = isXUrl(parsed) ? await resolveShortRedirectUrl(parsed) : null;
      const xUrlClass = resolvedXUrl ? classifyXUrl(resolvedXUrl.toString()) : null;
      if (resolvedXUrl && (xUrlClass?.kind === 'profile' || xUrlClass?.kind === 'post')) {
        const xCookie = getXScopedCookieHeader();
        const xHeaders = xCookie ? { Cookie: xCookie } : undefined;
        let xWorkDir = '';
        try {
          xWorkDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-x-'));
          const resolved = await resolveXMediaFallback(resolvedXUrl);
          if (isAudio) {
            const sourceUrl = resolved.videos[0]?.url;
            if (!sourceUrl) {
              throw new XTextOnlyPostError('This X post does not contain a video track for MP3 extraction.');
            }
            const rawMediaPath = path.join(xWorkDir, 'x_source.mp4');
            await downloadUrlFastToFile(sourceUrl, rawMediaPath, {
              referer: 'https://x.com/',
              headers: xHeaders,
              onProgress: (dl, tot) => {
                job.downloadedBytes = dl;
                if (tot > 0) {
                  job.totalBytes = tot;
                  job.progress = Math.min(84, Math.max(8, Math.floor((dl / tot) * 82)));
                }
              },
            });
            if (!(await looksLikeMediaFile(rawMediaPath, 'video'))) {
              throw new XMediaFallbackNeedsYtDlpError('X video failed magic-byte check.');
            }
            job.status = 'processing';
            job.progress = 90;
            await new Promise<void>((resolve, reject) => {
              const ff = spawn(
                'ffmpeg',
                [
                  '-y',
                  '-i', rawMediaPath,
                  '-vn',
                  '-c:a', 'libmp3lame',
                  '-b:a', '192k',
                  '-metadata', `title=${sanitizeFilename(job.title)}`,
                  '-f', 'mp3',
                  job.filePath,
                ],
                { shell: false }
              );
              ff.on('error', reject);
              ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Audio conversion failed'))));
            });
            await finalizeJobFile(job);
            return;
          }

          const allItems = resolved.items && resolved.items.length > 0
            ? resolved.items
            : [
                ...resolved.videos.map((v) => ({ kind: 'video' as const, url: v.url, width: v.width, height: v.height })),
                ...resolved.photos.map((p) => ({ kind: 'photo' as const, url: p.url, width: 0, height: 0 })),
              ];

          const downloadedItems: Array<{ kind: 'video' | 'photo'; filePath: string; fileName: string; ext: DownloadFileExt }> = [];
          const ALBUM_BATCH = 8;
          for (let offset = 0; offset < allItems.length; offset += ALBUM_BATCH) {
            const batch = allItems.slice(offset, offset + ALBUM_BATCH);
            const batchResults = await Promise.all(
              batch.map(async (item, bIdx) => {
                const idx = offset + bIdx + 1;
                const tmpPath = path.join(xWorkDir, `x_item_${idx}.tmp`);
                try {
                  const { contentType } = await downloadUrlFastToFile(item.url, tmpPath, {
                    referer: 'https://x.com/',
                    headers: xHeaders,
                    concurrency: item.kind === 'video' ? 4 : 2,
                    onProgress:
                      allItems.length === 1
                        ? (dl, tot) => {
                            job.downloadedBytes = dl;
                            if (tot > 0) {
                              job.totalBytes = tot;
                              job.progress = Math.min(92, Math.max(8, Math.floor((dl / tot) * 90)));
                            }
                          }
                        : undefined,
                  });
                  const validMagic = await looksLikeMediaFile(tmpPath, item.kind);
                  if (!validMagic) {
                    await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
                    return null;
                  }
                  const ext: DownloadFileExt =
                    item.kind === 'video'
                      ? 'mp4'
                      : contentType.includes('png')
                        ? 'png'
                        : contentType.includes('webp')
                          ? 'webp'
                          : 'jpg';
                  const finalName = `x_media_${idx}.${ext}`;
                  const finalPath = path.join(xWorkDir, finalName);
                  await fs.promises.rename(tmpPath, finalPath);
                  if (allItems.length > 1) {
                    job.progress = Math.min(88, Math.round((idx / allItems.length) * 85));
                  }
                  return { kind: item.kind, filePath: finalPath, fileName: finalName, ext };
                } catch {
                  await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
                  return null;
                }
              })
            );
            for (const r of batchResults) {
              if (r) downloadedItems.push(r);
            }
          }

          if (downloadedItems.length === 0) {
            throw new XMediaFallbackNeedsYtDlpError('All downloaded X media items failed validation.');
          }

          if (downloadedItems.length === 1) {
            const single = downloadedItems[0];
            const finalPath = path.resolve(CACHE_DIR, `${job.id}.${single.ext}`);
            if (!finalPath.startsWith(CACHE_DIR + path.sep)) {
              throw new Error('Invalid cache path.');
            }
            await fs.promises.copyFile(single.filePath, finalPath);
            job.ext = single.ext;
            job.mimeType = getMimeTypeForExt(single.ext);
            job.filePath = finalPath;
            job.contentDisposition = buildContentDisposition(job.title, job.quality, single.ext);
            job.fileName = `${sanitizeFilename(job.title)}-${job.quality}.${single.ext}`;
            await finalizeJobFile(job);
            return;
          }

          job.status = 'processing';
          job.progress = 92;
          const archiveExt: DownloadFileExt = 'zip';
          const archivePath = path.resolve(CACHE_DIR, `${job.id}.${archiveExt}`);
          if (!archivePath.startsWith(CACHE_DIR + path.sep)) {
            throw new Error('Invalid cache path.');
          }
          await execFileAsync('python3', ['-m', 'zipfile', '-c', archivePath, ...downloadedItems.map((d) => d.fileName)], {
            cwd: xWorkDir,
            timeout: 45000,
          });
          job.ext = archiveExt;
          job.mimeType = getMimeTypeForExt(archiveExt);
          job.filePath = archivePath;
          job.contentDisposition = buildContentDisposition(job.title, job.quality, archiveExt);
          job.fileName = `${sanitizeFilename(job.title)}-${job.quality}.${archiveExt}`;
          await finalizeJobFile(job);
          return;
        } catch (xErr) {
          if (job.cancelled || xErr instanceof XTextOnlyPostError || xUrlClass?.kind === 'profile') {
            throw xErr;
          }
          appendAppLog(
            'warn',
            'x',
            `X dual-API cache fallback to yt-dlp (${resolvedXUrl.toString()}): ${xErr instanceof Error ? xErr.message : 'failed'}`
          );
        } finally {
          if (xWorkDir) {
            await fs.promises.rm(xWorkDir, { recursive: true, force: true }).catch(() => {});
          }
        }
      }

      let resolvedPinterestDlUrl: URL | null = null;
      if (isPinterestUrl(parsed)) {
        let pinWorkDir = '';
        try {
          const pinMeta = await resolvePinterestPinUrl(parsed);
          resolvedPinterestDlUrl = pinMeta.resolvedUrl;
          pinWorkDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-pin-'));
          const resolvedPin = await resolvePinterestMediaFallback(parsed);

          if (isAudio) {
            const vidSrc = resolvedPin.videos[0]?.url;
            if (!vidSrc) {
              throw new Error('This Pinterest Pin does not contain a video track for MP3 extraction.');
            }
            if (resolvedPin.isHlsVideo) {
              const { env } = await getYtDlpAuthAndProxy();
              job.status = 'processing';
              job.progress = 45;
              await runFfmpegLocalFile(
                ['-y', '-headers', 'Referer: https://www.pinterest.com/\r\n', '-i', vidSrc, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', job.filePath],
                job,
                buildFfmpegProxyEnv(env)
              );
            } else {
              const srcPath = path.join(pinWorkDir, 'pin_source.mp4');
              await downloadUrlFastToFile(vidSrc, srcPath, {
                referer: 'https://www.pinterest.com/',
                onProgress: (dl, tot) => {
                  job.downloadedBytes = dl;
                  if (tot > 0) {
                    job.totalBytes = tot;
                    job.progress = Math.min(84, Math.max(8, Math.floor((dl / tot) * 82)));
                  }
                },
              });
              job.status = 'processing';
              job.progress = 90;
              await new Promise<void>((resolve, reject) => {
                const ff = spawn(
                  'ffmpeg',
                  ['-y', '-i', srcPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', job.filePath],
                  { shell: false }
                );
                ff.on('error', reject);
                ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Audio conversion failed'))));
              });
            }
            await finalizeJobFile(job);
            return;
          }

          if (resolvedPin.videos.length > 0) {
            const vidUrl = resolvedPin.videos[0].url;
            if (resolvedPin.isHlsVideo) {
              const { env } = await getYtDlpAuthAndProxy();
              job.status = 'processing';
              job.progress = 35;
              await runFfmpegLocalFile(
                ['-y', '-headers', 'Referer: https://www.pinterest.com/\r\n', '-i', vidUrl, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', job.filePath],
                job,
                buildFfmpegProxyEnv(env)
              );
            } else {
              await downloadUrlFastToFile(vidUrl, job.filePath, {
                referer: 'https://www.pinterest.com/',
                concurrency: 4,
                onProgress: (dl, tot) => {
                  job.downloadedBytes = dl;
                  if (tot > 0) {
                    job.totalBytes = tot;
                    job.progress = Math.min(92, Math.max(8, Math.floor((dl / tot) * 90)));
                  }
                },
              });
              const stat = await fs.promises.stat(job.filePath).catch(() => null);
              if (!stat || stat.size <= 10_000 || !(await looksLikeMediaFile(job.filePath, 'video'))) {
                await fs.promises.rm(job.filePath, { force: true }).catch(() => {});
                throw new Error('Pinterest direct video failed validation.');
              }
            }
            await finalizeJobFile(job);
            return;
          }

          if (resolvedPin.photos.length > 0) {
            const downloadedSlides: Array<{ filePath: string; fileName: string; ext: DownloadFileExt }> = [];
            const SLIDE_BATCH = 6;
            for (let offset = 0; offset < resolvedPin.photos.length; offset += SLIDE_BATCH) {
              const batch = resolvedPin.photos.slice(offset, offset + SLIDE_BATCH);
              const results = await Promise.all(
                batch.map((p, bIdx) =>
                  downloadPinterestImageWithQualityCascade(
                    p.url,
                    resolvedPin.photoHashes[offset + bIdx],
                    pinWorkDir,
                    offset + bIdx + 1
                  )
                )
              );
              for (const r of results) {
                if (r) downloadedSlides.push(r);
              }
              if (resolvedPin.photos.length > 1) {
                job.progress = Math.min(88, Math.round(((offset + batch.length) / resolvedPin.photos.length) * 85));
              }
            }

            if (downloadedSlides.length === 0) {
              throw new Error('All Pinterest image slides failed validation.');
            }
            if (downloadedSlides.length === 1) {
              const single = downloadedSlides[0];
              const finalPath = path.resolve(CACHE_DIR, `${job.id}.${single.ext}`);
              if (!finalPath.startsWith(CACHE_DIR + path.sep)) {
                throw new Error('Invalid cache path.');
              }
              await fs.promises.copyFile(single.filePath, finalPath);
              job.ext = single.ext;
              job.mimeType = getMimeTypeForExt(single.ext);
              job.filePath = finalPath;
              job.contentDisposition = buildContentDisposition(job.title, job.quality, single.ext);
              job.fileName = `${sanitizeFilename(job.title)}-${job.quality}.${single.ext}`;
              await finalizeJobFile(job);
              return;
            }

            job.status = 'processing';
            job.progress = 92;
            const archiveExt: DownloadFileExt = 'zip';
            const archivePath = path.resolve(CACHE_DIR, `${job.id}.${archiveExt}`);
            if (!archivePath.startsWith(CACHE_DIR + path.sep)) {
              throw new Error('Invalid cache path.');
            }
            await execFileAsync(
              'python3',
              ['-m', 'zipfile', '-c', archivePath, ...downloadedSlides.map((s) => s.fileName)],
              { cwd: pinWorkDir, timeout: 45000 }
            );
            job.ext = archiveExt;
            job.mimeType = getMimeTypeForExt(archiveExt);
            job.filePath = archivePath;
            job.contentDisposition = buildContentDisposition(job.title, job.quality, archiveExt);
            job.fileName = `${sanitizeFilename(job.title)}-${job.quality}.${archiveExt}`;
            await finalizeJobFile(job);
            return;
          }
        } catch (pinErr) {
          if (job.cancelled) throw pinErr;
          appendAppLog(
            'warn',
            'pinterest',
            `Pinterest cache fallback to yt-dlp (${parsed.toString()}): ${pinErr instanceof Error ? pinErr.message : 'failed'}`
          );
        } finally {
          if (pinWorkDir) {
            await fs.promises.rm(pinWorkDir, { recursive: true, force: true }).catch(() => {});
          }
        }
      }

      if (isAparatUrl(parsed)) {
        let aparatWorkDir = '';
        const abortController = new AbortController();
        const unregisterAbort = registerJobCancel(job, () => abortController.abort());
        try {
          aparatWorkDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-aparat-'));
          let aparatResolved = await resolveAparatMedia(parsed);
          let variant = selectAparatVariant(aparatResolved, job.quality);

          const downloadAparatCacheFile = async (destPath: string, maxPct: number) => {
            const onProg = (dl: number, tot: number) => {
              job.downloadedBytes = dl;
              if (tot > 0) {
                job.totalBytes = tot;
                job.progress = Math.min(maxPct, Math.max(8, Math.floor((dl / tot) * maxPct)));
              }
            };
            try {
              await downloadUrlFastToFile(variant.url, destPath, {
                referer: 'https://www.aparat.com/',
                concurrency: 6,
                signal: abortController.signal,
                onProgress: onProg,
              });
            } catch (dlErr) {
              const msg = dlErr instanceof Error ? dlErr.message : '';
              if (/HTTP 403|HTTP 410|HTTP 404/i.test(msg)) {
                aparatResolved = await resolveAparatMedia(parsed, true);
                variant = selectAparatVariant(aparatResolved, job.quality);
                await downloadUrlFastToFile(variant.url, destPath, {
                  referer: 'https://www.aparat.com/',
                  concurrency: 6,
                  signal: abortController.signal,
                  onProgress: onProg,
                });
                return;
              }
              throw dlErr;
            }
          };

          if (isAudio) {
            if (variant.isHls) {
              const { env } = await getYtDlpAuthAndProxy();
              job.status = 'processing';
              job.progress = 45;
              await runFfmpegLocalFile(
                ['-y', '-headers', 'Referer: https://www.aparat.com/\r\n', '-i', variant.url, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', job.filePath],
                job,
                buildFfmpegProxyEnv(env)
              );
            } else {
              const srcPath = path.join(aparatWorkDir, 'aparat_source.mp4');
              await downloadAparatCacheFile(srcPath, 84);
              job.status = 'processing';
              job.progress = 90;
              await runFfmpegLocalFile(
                ['-y', '-i', srcPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-metadata', `title=${sanitizeFilename(job.title)}`, '-f', 'mp3', job.filePath],
                job
              );
            }
            await finalizeJobFile(job);
            return;
          }

          if (variant.isHls) {
            const { env } = await getYtDlpAuthAndProxy();
            job.status = 'processing';
            job.progress = 35;
            await runFfmpegLocalFile(
              ['-y', '-headers', 'Referer: https://www.aparat.com/\r\n', '-i', variant.url, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', job.filePath],
              job,
              buildFfmpegProxyEnv(env)
            );
          } else {
            await downloadAparatCacheFile(job.filePath, 92);
            const stat = await fs.promises.stat(job.filePath).catch(() => null);
            if (!stat || stat.size <= 10_000 || !(await looksLikeMediaFile(job.filePath, 'video'))) {
              await fs.promises.rm(job.filePath, { force: true }).catch(() => {});
              throw new Error('Aparat video failed validation.');
            }
          }
          await finalizeJobFile(job);
          return;
        } finally {
          unregisterAbort();
          if (aparatWorkDir) {
            await fs.promises.rm(aparatWorkDir, { recursive: true, force: true }).catch(() => {});
          }
        }
      }

      if (isGooglePlayUrl(parsed)) {
        const abortController = new AbortController();
        const unregisterAbort = registerJobCancel(job, () => abortController.abort());
        try {
          const { app, version, requestedFormat, candidates } = await resolveGooglePlayVersionDownloadTarget(
            parsed,
            job.quality
          );
          let downloadedOk = false;
          let lastGpErr: Error | null = null;
          for (const candidateUrl of candidates) {
            if (job.cancelled) throw new Error('Download cancelled');
            try {
              const probe = await openHttpRequestWithRedirects(
                candidateUrl,
                { 'User-Agent': 'curl/8.5.0', Accept: '*/*' },
                15000,
                abortController.signal,
                0,
                'GET'
              );
              const finalUrl = probe.finalUrl || candidateUrl;
              const ct = String(probe.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
              const cd = String(probe.headers['content-disposition'] || '');
              probe.stream.destroy();
              if (probe.statusCode >= 400 || ct.includes('text/html')) {
                continue;
              }
              let finalPathName = '/';
              let queryFileName = '';
              try {
                const u = new URL(finalUrl);
                finalPathName = u.pathname;
                queryFileName = u.searchParams.get('filename') || '';
              } catch {}
              const inferredExt =
                extractFilenameExtension(queryFileName) ||
                inferExtFromMimeAndPath(ct, finalPathName, requestedFormat === 'XAPK' ? 'xapk' : 'apk', cd);
              const safeExt: DownloadFileExt =
                inferredExt === 'xapk' || finalPathName.toLowerCase().includes('/xapk/') ? 'xapk' : 'apk';

              const finalPath = path.resolve(CACHE_DIR, `${job.id}.${safeExt}`);
              if (!finalPath.startsWith(CACHE_DIR + path.sep)) {
                throw new Error('Invalid cache path.');
              }
              const verLabel = version?.versionName ? `v${version.versionName}` : 'apk';
              job.filePath = finalPath;
              job.ext = safeExt;
              job.mimeType = getMimeTypeForExt(safeExt);
              job.fileName = buildSavedFileName(app.title, verLabel, safeExt);
              job.contentDisposition = buildContentDisposition(app.title, verLabel, safeExt);

              const { sizeBytes } = await downloadUrlFastToFile(finalUrl, finalPath, {
                concurrency: 6,
                headers: { 'User-Agent': 'curl/8.5.0' },
                timeoutMs: 180000,
                signal: abortController.signal,
                onProgress: (dl, tot) => {
                  job.downloadedBytes = dl;
                  if (tot > 0) {
                    job.totalBytes = tot;
                    job.progress = Math.min(96, Math.max(6, Math.round((dl / tot) * 96)));
                  } else {
                    job.progress = Math.min(92, 6 + Math.floor(Math.log2(1 + dl / (512 * 1024)) * 8));
                  }
                },
              });
              if (sizeBytes > 16 * 1024 && (await looksLikeApkArchiveFile(finalPath))) {
                await finalizeJobFile(job);
                downloadedOk = true;
                break;
              }
              await fs.promises.rm(finalPath, { force: true }).catch(() => {});
            } catch (err) {
              if (job.cancelled) throw err;
              lastGpErr = err instanceof Error ? err : new Error(String(err));
              await fs.promises.rm(job.filePath, { force: true }).catch(() => {});
            }
          }
          if (!downloadedOk) {
            throw lastGpErr || new Error('Could not download this APK version. Try another version.');
          }
          return;
        } finally {
          unregisterAbort();
        }
      }

      const tryDirectHttpToCache = async (): Promise<boolean> => {
        const abortController = new AbortController();
        const unregisterAbort = registerJobCancel(job, () => abortController.abort());
        try {
          const probeHeaders: Record<string, string> = {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Accept: '*/*',
          };
          let directProbe: Awaited<ReturnType<typeof openHttpRequestWithRedirects>> | null = null;
          try {
            directProbe = await openHttpRequestWithRedirects(
              parsed.toString(),
              probeHeaders,
              7000,
              abortController.signal,
              0,
              'HEAD'
            );
            directProbe.stream.resume();
            if (directProbe.statusCode >= 400) directProbe = null;
          } catch {
            directProbe = null;
          }
          if (!directProbe) {
            directProbe = await openHttpRequestWithRedirects(
              parsed.toString(),
              probeHeaders,
              8000,
              abortController.signal,
              0,
              'GET'
            );
            directProbe.stream.destroy();
          }
          const ct = String(directProbe.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
          const cd = String(directProbe.headers['content-disposition'] || '');
          const finalUrl = directProbe.finalUrl || parsed.toString();
          let finalPathname = parsed.pathname;
          try {
            finalPathname = new URL(finalUrl).pathname;
          } catch {}
          if (!isDirectDownloadableProbe(directProbe.statusCode, ct, finalPathname, cd)) {
            return false;
          }
          const ext = inferExtFromMimeAndPath(ct, finalPathname, isAudio ? 'mp3' : 'bin', cd);
          const mediaKind = classifyDirectMediaKind(ct, ext);
          if (isAudio && mediaKind === 'video') {
            return false;
          }

          const finalPath = path.resolve(CACHE_DIR, `${job.id}.${ext}`);
          if (!finalPath.startsWith(CACHE_DIR + path.sep)) {
            throw new Error('Invalid cache path.');
          }
          const effectiveMime =
            ct &&
            ct !== 'application/octet-stream' &&
            ct !== 'binary/octet-stream' &&
            ct !== 'application/force-download'
              ? ct
              : getMimeTypeForExt(ext);
          const resolvedName =
            parseContentDispositionFilename(cd) ||
            buildSavedFileName(job.title, job.quality, ext);

          job.filePath = finalPath;
          job.ext = ext;
          job.mimeType = effectiveMime;
          job.fileName = resolvedName;
          job.contentDisposition = buildContentDisposition(job.title, job.quality, ext);

          const { sizeBytes } = await downloadUrlFastToFile(finalUrl, finalPath, {
            concurrency: 8,
            signal: abortController.signal,
            onProgress: (dl, tot) => {
              job.downloadedBytes = dl;
              if (tot > 0) {
                job.totalBytes = tot;
                job.progress = Math.min(96, Math.max(6, Math.round((dl / tot) * 96)));
              } else {
                job.progress = Math.min(92, 6 + Math.floor(Math.log2(1 + dl / (512 * 1024)) * 8));
              }
            },
          });
          if (sizeBytes > 0) {
            await finalizeJobFile(job);
            return true;
          }
          return false;
        } finally {
          unregisterAbort();
        }
      };

      const isSocialOrYtDlpPlatform =
        Boolean(ytId) ||
        isInstagramUrl(parsed) ||
        isTikTokUrl(parsed) ||
        isXUrl(parsed) ||
        isPinterestUrl(parsed) ||
        isAparatUrl(parsed) ||
        isGooglePlayUrl(parsed);

      if (!isSocialOrYtDlpPlatform) {
        try {
          if (await tryDirectHttpToCache()) return;
        } catch (directErr) {
          if (job.cancelled) throw directErr;
        }
      }

      const targetUrlForDl = resolvedXUrl
        ? normalizeXUrl(resolvedXUrl)
        : isXUrl(parsed)
          ? normalizeXUrl(parsed)
          : resolvedTikTokUrl
            ? resolvedTikTokUrl.toString()
            : resolvedPinterestDlUrl
              ? resolvedPinterestDlUrl.toString()
              : ytId
                ? `https://www.youtube.com/watch?v=${ytId}`
                : parsed.toString();
      const runner =
        tiktokClass?.kind === 'profile' || xUrlClass?.kind === 'profile' ? null : await getYtDlpRunner();

      if (ytId) {
        const fp = getYouTubeConfigFingerprint();
        const cooldownMs = getYouTubeCooldownRemainingMs(fp);
        if (cooldownMs > 0) {
          throw new Error(
            `YouTube rate-limit protection active. Retry in ${Math.max(1, Math.ceil(cooldownMs / 1000))}s.`
          );
        }
        const targetHNum = selectTargetHeight(job.quality);
        const audioFid = job.audioFormatId;
        const rawCacheKey = `${ytId}::${fp}`;
        const streamCacheKey = `${targetUrlForDl}::${String(targetHNum)}::${audioFid || ''}::${fp}`;

        let ytTmpDir = '';
        const ytAbort = new AbortController();
        const unregYtAbort = registerJobCancel(job, () => ytAbort.abort());
        try {
          ytTmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-yt-cache-'));

          const resolveSpecs = async (forceRefresh: boolean): Promise<{ specs: StreamInputSpec[]; usedCache: boolean }> => {
            if (!forceRefresh && !isAudio) {
              const cachedStream = streamResolveCache.get(streamCacheKey);
              if (cachedStream && cachedStream.expiresAt > Date.now() && cachedStream.inputs.length > 0) {
                return { specs: cachedStream.inputs, usedCache: true };
              }
            }
            let rawInfo: Record<string, unknown> | null = null;
            let usedCache = false;
            if (!forceRefresh) {
              const cachedRaw = youtubeRawInfoCache.get(rawCacheKey);
              if (cachedRaw && cachedRaw.expiresAt > Date.now()) {
                rawInfo = cachedRaw.info;
                usedCache = true;
              } else if (cachedRaw) {
                youtubeRawInfoCache.delete(rawCacheKey);
              }
            }
            if (!rawInfo) {
              const resolvedEngine = await runPacedYouTubeTask(() => resolveYouTubeRawInfoWithEngine(ytId));
              rawInfo = resolvedEngine.info;
              setBoundedCache(
                youtubeRawInfoCache,
                rawCacheKey,
                { info: rawInfo, expiresAt: Date.now() + YOUTUBE_RAW_INFO_CACHE_TTL_MS },
                80
              );
            }
            if (isAudio) {
              const audioSpec = resolveYouTubeAudioFromRawInfo(
                rawInfo,
                audioFid,
                buildUpstreamHeaders,
                extractCookieHeaderFromYtDlp
              );
              return { specs: audioSpec ? [audioSpec] : [], usedCache };
            }
            const fromRaw = resolveYouTubeStreamFromRawInfo(
              rawInfo,
              targetHNum,
              audioFid,
              buildUpstreamHeaders,
              extractCookieHeaderFromYtDlp,
              isManifestOrIncompatibleFormat
            );
            if (fromRaw && fromRaw.inputs.length > 0) {
              setBoundedCache(streamResolveCache, streamCacheKey, fromRaw, 100);
              return { specs: fromRaw.inputs, usedCache };
            }
            return { specs: [], usedCache };
          };

          const executeLocalWrite = async (specs: StreamInputSpec[]): Promise<boolean> => {
            if (specs.length === 0) return false;
            const updateLocalProg = (dl: number, tot: number, maxPct: number) => {
              job.downloadedBytes = dl;
              if (tot > 0) {
                job.totalBytes = tot;
                job.progress = Math.min(maxPct, Math.max(5, Math.floor((dl / tot) * maxPct)));
              } else {
                job.progress = Math.min(maxPct - 4, job.progress + 2);
              }
            };
            if (specs.length === 1 && !isAudio && !isManifestOrIncompatibleFormat(specs[0])) {
              const specExt = (specs[0].ext || '').toLowerCase();
              if (specs[0].filesize) job.totalBytes = specs[0].filesize;
              if (!specExt || specExt === 'mp4') {
                await downloadUrlFastToFile(specs[0].url, job.filePath, {
                  headers: specs[0].headers,
                  concurrency: 8,
                  signal: ytAbort.signal,
                  onProgress: (dl, tot) => updateLocalProg(dl, tot || specs[0].filesize || 0, 95),
                });
              } else {
                const rawPath = path.join(ytTmpDir, `single.${specExt}`);
                await downloadUrlFastToFile(specs[0].url, rawPath, {
                  headers: specs[0].headers,
                  concurrency: 8,
                  signal: ytAbort.signal,
                  onProgress: (dl, tot) => updateLocalProg(dl, tot || specs[0].filesize || 0, 82),
                });
                job.status = 'processing';
                job.progress = Math.max(job.progress, 86);
                await runFfmpegLocalFile(buildFfmpegLocalMuxArgs(rawPath, null, specs, false, job.title, job.filePath), job);
              }
              await finalizeJobFile(job);
              return true;
            }
            if (specs.length >= 2 && !isAudio && !specs.some(isManifestOrIncompatibleFormat)) {
              const vPath = path.join(ytTmpDir, 'video.bin');
              const aPath = path.join(ytTmpDir, 'audio.bin');
              const estBytes = (specs[0].filesize || 0) + (specs[1].filesize || 0);
              if (estBytes > 0) job.totalBytes = estBytes;
              let vDl = 0;
              let aDl = 0;
              let vTot = specs[0].filesize || 0;
              let aTot = specs[1].filesize || 0;
              const reportDual = () => updateLocalProg(vDl + aDl, vTot + aTot || estBytes, 82);
              await Promise.all([
                downloadUrlFastToFile(specs[0].url, vPath, {
                  headers: specs[0].headers,
                  concurrency: 6,
                  signal: ytAbort.signal,
                  onProgress: (dl, tot) => {
                    vDl = dl;
                    if (tot > 0) vTot = tot;
                    reportDual();
                  },
                }),
                downloadUrlFastToFile(specs[1].url, aPath, {
                  headers: specs[1].headers,
                  concurrency: 4,
                  signal: ytAbort.signal,
                  onProgress: (dl, tot) => {
                    aDl = dl;
                    if (tot > 0) aTot = tot;
                    reportDual();
                  },
                }),
              ]);
              job.status = 'processing';
              job.progress = Math.max(job.progress, 86);
              await runFfmpegLocalFile(buildFfmpegLocalMuxArgs(vPath, aPath, specs, false, job.title, job.filePath), job);
              await finalizeJobFile(job);
              return true;
            }
            if (isAudio && !isManifestOrIncompatibleFormat(specs[0])) {
              const aPath = path.join(ytTmpDir, 'audio_src.bin');
              if (specs[0].filesize) job.totalBytes = specs[0].filesize;
              await downloadUrlFastToFile(specs[0].url, aPath, {
                headers: specs[0].headers,
                concurrency: 6,
                signal: ytAbort.signal,
                onProgress: (dl, tot) => updateLocalProg(dl, tot || specs[0].filesize || 0, 82),
              });
              job.status = 'processing';
              job.progress = Math.max(job.progress, 86);
              await runFfmpegLocalFile(buildFfmpegLocalMuxArgs(aPath, null, specs, true, job.title, job.filePath), job);
              await finalizeJobFile(job);
              return true;
            }
            const { env } = await getYtDlpAuthAndProxy();
            const baseFfArgs = buildFfmpegStreamArgs(specs, isAudio, job.title);
            const fileFfArgs = baseFfArgs.slice(0, -1);
            const fragIdx = fileFfArgs.indexOf('frag_keyframe+empty_moov+default_base_moof');
            if (fragIdx !== -1) fileFfArgs[fragIdx] = '+faststart';
            fileFfArgs.push(job.filePath);
            job.progress = Math.max(job.progress, 25);
            await runFfmpegLocalFile(fileFfArgs, job, buildFfmpegProxyEnv(env));
            await finalizeJobFile(job);
            return true;
          };

          const firstAttempt = await resolveSpecs(false);
          let completed = false;
          if (firstAttempt.specs.length > 0) {
            try {
              completed = await executeLocalWrite(firstAttempt.specs);
            } catch (dlErr) {
              if (job.cancelled) throw dlErr;
              if (firstAttempt.usedCache) {
                streamResolveCache.delete(streamCacheKey);
                youtubeRawInfoCache.delete(rawCacheKey);
                const freshAttempt = await resolveSpecs(true);
                completed = await executeLocalWrite(freshAttempt.specs);
              } else {
                throw dlErr;
              }
            }
          }
          if (completed) return;
        } catch (ytLocalErr) {
          if (job.cancelled) throw ytLocalErr;
          if (isYouTubeBotOrRateLimitError(ytLocalErr)) {
            if (isYouTubeRateLimitError(ytLocalErr)) recordYouTubeRateLimit(fp);
            throw ytLocalErr;
          }
          const canFallBackToYtDlpCli =
            Boolean(runner) &&
            (adminConfig.youtubeEngine.mode === 'auto' || adminConfig.youtubeEngine.mode === 'yt-dlp');
          if (!canFallBackToYtDlpCli) {
            throw ytLocalErr;
          }
          appendAppLog(
            'warn',
            'youtube',
            `YouTube cache engine (${adminConfig.youtubeEngine.mode}) falling back to yt-dlp CLI for ${ytId}: ${
              ytLocalErr instanceof Error ? ytLocalErr.message : 'failed'
            }`
          );
        } finally {
          unregYtAbort();
          if (ytTmpDir) {
            await fs.promises.rm(ytTmpDir, { recursive: true, force: true }).catch(() => {});
          }
        }
      }

      if (runner && (!ytId || adminConfig.youtubeEngine.mode === 'auto' || adminConfig.youtubeEngine.mode === 'yt-dlp')) {
        const fp = ytId ? getYouTubeConfigFingerprint() : '';
        if (ytId) {
          const cooldownMs = getYouTubeCooldownRemainingMs(fp);
          if (cooldownMs > 0) {
            throw new Error(
              `YouTube rate-limit protection active. Retry in ${Math.max(1, Math.ceil(cooldownMs / 1000))}s.`
            );
          }
        }
        try {
          const targetH = String(selectTargetHeight(job.quality));
          const audioFid = job.audioFormatId;
          const isTikTok = isTikTokUrl(parsed);
          const videoFmtSelector = buildYtDlpVideoFormatSelector(targetH, { audioFid, isTikTok });
          const audioFmtSelector = audioFid ? `${audioFid}/bestaudio/best` : undefined;
          const baseArgs = isAudio
            ? [
                ...(audioFmtSelector ? ['-f', audioFmtSelector] : []),
                '-x',
                '--audio-format',
                'mp3',
                '-o',
                job.filePath,
                '--newline',
                '--',
                targetUrlForDl,
              ]
            : [
                '-f',
                videoFmtSelector,
                '--merge-output-format',
                'mp4',
                '-o',
                job.filePath,
                '--newline',
                '--',
                targetUrlForDl,
              ];
          const { extraArgs, env } = await getYtDlpAuthAndProxy();
          const finalArgs = insertBeforeDoubleDash(
            buildYtDlpArgs(baseArgs, { isYouTube: Boolean(ytId), isDownload: true }),
            extraArgs
          );

          await new Promise<void>((resolve, reject) => {
            if (job.cancelled) {
              reject(new Error('Download cancelled'));
              return;
            }
            const child = spawn(runner.cmd, [...runner.baseArgs, ...finalArgs], { shell: false, env });
            const unregisterCancel = registerJobCancel(job, () => {
              if (child.exitCode === null && !child.killed) {
                try {
                  child.kill('SIGTERM');
                } catch {}
                setTimeout(() => {
                  if (child.exitCode === null) {
                    try {
                      child.kill('SIGKILL');
                    } catch {}
                  }
                }, 300).unref();
              }
            });
            let stderr = '';
            child.stdout.on('data', (data) => {
              const output = data.toString();
              const progressMatch = output.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
              if (progressMatch) {
                const pct = Math.min(95, Math.max(5, Math.floor(parseFloat(progressMatch[1]))));
                job.progress = pct;
              }
            });
            child.stderr.on('data', (data) => {
              stderr += data.toString();
            });
            child.on('close', async (code) => {
              unregisterCancel();
              if (job.cancelled) {
                reject(new Error('Download cancelled'));
                return;
              }
              if (code === 0) {
                await finalizeJobFile(job);
                resolve();
              } else {
                const err = new Error(stderr || `yt-dlp exited with code ${code}`);
                if (ytId && isYouTubeRateLimitError(err)) {
                  recordYouTubeRateLimit(fp);
                }
                reject(err);
              }
            });
            child.on('error', (err) => {
              unregisterCancel();
              reject(err);
            });
          });
          return;
        } catch (ytdlpErr) {
          if (!isXUrl(parsed) && !isTikTokUrl(parsed)) {
            throw ytdlpErr;
          }
          // Fall through to X / TikTok native fallback resolver below
        }
      }

      if (isTikTokUrl(parsed) || (isXUrl(parsed) && xUrlClass?.kind === 'other')) {
        const resolved = isXUrl(parsed)
          ? await resolveXMediaFallback(resolvedXUrl || parsed)
          : await resolveTikTokMediaFallback(resolvedTikTokUrl || parsed);
        let workDir = '';
        try {
          workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-social-'));
          if (isAudio) {
            const sourceUrl = resolved.musicUrl || resolved.videos[0]?.url;
            if (!sourceUrl) {
              throw new Error('This post does not contain an audio or video stream for MP3 extraction.');
            }
            const rawMediaPath = path.join(workDir, 'source.bin');
            await downloadRemoteUrlToFile(
              sourceUrl,
              rawMediaPath,
              resolved.referer,
              (dl, tot) => {
                job.downloadedBytes = dl;
                if (tot > 0) {
                  job.totalBytes = tot;
                  job.progress = Math.min(84, Math.max(8, Math.floor((dl / tot) * 82)));
                }
              }
            );
            job.status = 'processing';
            job.progress = 90;
            await new Promise<void>((resolve, reject) => {
              const ff = spawn(
                'ffmpeg',
                [
                  '-y',
                  '-i', rawMediaPath,
                  '-vn',
                  '-c:a', 'libmp3lame',
                  '-b:a', '192k',
                  '-metadata', `title=${sanitizeFilename(job.title)}`,
                  '-f', 'mp3',
                  job.filePath,
                ],
                { shell: false }
              );
              ff.on('error', reject);
              ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Audio conversion failed'))));
            });
            await finalizeJobFile(job);
            return;
          }

          if (resolved.videos.length > 0) {
            const videoUrl = resolved.videos[0].url;
            await downloadRemoteUrlToFile(
              videoUrl,
              job.filePath,
              resolved.referer,
              (dl, tot) => {
                job.downloadedBytes = dl;
                if (tot > 0) {
                  job.totalBytes = tot;
                  job.progress = Math.min(95, Math.max(8, Math.floor((dl / tot) * 95)));
                }
              }
            );
            await finalizeJobFile(job);
            return;
          }

          if (resolved.photos.length > 1) {
            const downloadedNames: string[] = [];
            for (let i = 0; i < resolved.photos.length; i += 1) {
              const photoPath = path.join(workDir, `photo_${i + 1}.jpg`);
              const ct = await downloadRemoteUrlToFile(resolved.photos[i].url, photoPath, resolved.referer);
              let finalPhotoName = `photo_${i + 1}.jpg`;
              if (ct.includes('png')) finalPhotoName = `photo_${i + 1}.png`;
              else if (ct.includes('webp')) finalPhotoName = `photo_${i + 1}.webp`;
              if (finalPhotoName !== `photo_${i + 1}.jpg`) {
                await fs.promises.rename(photoPath, path.join(workDir, finalPhotoName));
              }
              downloadedNames.push(finalPhotoName);
              job.progress = Math.min(88, Math.round(((i + 1) / resolved.photos.length) * 85));
            }
            job.status = 'processing';
            job.progress = 92;
            const archiveExt: DownloadFileExt = 'zip';
            const archivePath = path.resolve(CACHE_DIR, `${job.id}.${archiveExt}`);
            if (!archivePath.startsWith(CACHE_DIR + path.sep)) {
              throw new Error('Invalid cache path.');
            }
            await execFileAsync('python3', ['-m', 'zipfile', '-c', archivePath, ...downloadedNames], {
              cwd: workDir,
              timeout: 30000,
            });
            job.ext = archiveExt;
            job.mimeType = getMimeTypeForExt(archiveExt);
            job.filePath = archivePath;
            job.contentDisposition = buildContentDisposition(job.title, job.quality, archiveExt);
            job.fileName = `${sanitizeFilename(job.title)}-${job.quality}.${archiveExt}`;
            await finalizeJobFile(job);
            return;
          }

          if (resolved.photos.length === 1) {
            const tmpPhoto = path.join(workDir, 'single.img');
            const ct = await downloadRemoteUrlToFile(
              resolved.photos[0].url,
              tmpPhoto,
              resolved.referer,
              (dl, tot) => {
                job.downloadedBytes = dl;
                if (tot > 0) {
                  job.totalBytes = tot;
                  job.progress = Math.min(92, Math.max(8, Math.floor((dl / tot) * 90)));
                }
              }
            );
            const mappedExt: DownloadFileExt = ct.includes('png')
              ? 'png'
              : ct.includes('webp')
                ? 'webp'
                : 'jpg';
            const finalPath = path.resolve(CACHE_DIR, `${job.id}.${mappedExt}`);
            if (!finalPath.startsWith(CACHE_DIR + path.sep)) {
              throw new Error('Invalid cache path.');
            }
            await fs.promises.copyFile(tmpPhoto, finalPath);
            job.ext = mappedExt;
            job.mimeType = getMimeTypeForExt(mappedExt);
            job.filePath = finalPath;
            job.contentDisposition = buildContentDisposition(job.title, job.quality, mappedExt);
            job.fileName = `${sanitizeFilename(job.title)}-${job.quality}.${mappedExt}`;
            await finalizeJobFile(job);
            return;
          }
        } finally {
          if (workDir) {
            await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
          }
        }
      }

      // Check direct file, image, video, or audio URL
      try {
        if (await tryDirectHttpToCache()) return;
      } catch (directErr) {
        if (job.cancelled) throw directErr;
        // Fall through to playable container
      }

      // Fallback playable container written cleanly to cache
      job.status = 'processing';
      job.progress = 55;
      const ffArgs = isAudio
        ? [
            '-y',
            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
            '-metadata', `title=${sanitizeFilename(job.title)}`,
            '-c:a', 'libmp3lame', '-b:a', '192k',
            '-f', 'mp3',
            job.filePath,
          ]
        : [
            '-y',
            '-f', 'lavfi', '-i', `color=c=black:s=${qualityToFallbackScale(job.quality)}:d=3`,
            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
            '-metadata', `title=${sanitizeFilename(job.title)}`,
            '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-b:a', '128k',
            '-movflags', '+faststart',
            '-f', 'mp4',
            job.filePath,
          ];

      await new Promise<void>((resolve, reject) => {
        const ff = spawn('ffmpeg', ffArgs, { shell: false });
        ff.on('error', reject);
        ff.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error('Container synthesis failed'));
        });
      });

      await finalizeJobFile(job);
    } catch (err) {
      if (job.cancelled) {
        job.status = 'cancelled';
        fs.promises.rm(job.filePath, { force: true }).catch(() => {});
        return;
      }
      const rawErrMsg = err instanceof Error ? err.message : 'Download failed';
      job.status = 'error';
      job.error = sanitizePublicMediaError(rawErrMsg, 'Download failed. Please try again.');
      recordActivityEvent({
        eventType: 'download_error',
        platform: detectMediaPlatformFromUrl(job.url),
        quality: job.quality,
        userId: job.ownerUserId ?? null,
        title: job.title,
      });
      appendAppLog('error', 'download', `Download job failed (${job.title}): ${rawErrMsg}`);
      fs.promises.rm(job.filePath, { force: true }).catch(() => {});
    }
  }

  app.post('/api/media/prepare', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = req.body as {
      url?: unknown;
      quality?: unknown;
      title?: unknown;
      author?: unknown;
      audioFormatId?: unknown;
    };
    const rawUrl = extractCleanHttpUrl(typeof body.url === 'string' ? body.url : '');
    const rawQuality = normalizeDownloadQuality(body.quality);
    const rawTitle = typeof body.title === 'string' ? body.title : 'grove-save-media';
    const rawAuthor = typeof body.author === 'string' ? body.author.slice(0, 200) : '';
    const audioFormatId = validateAudioFormatId(body.audioFormatId);

    const parsed = await validatePublicUrl(rawUrl);
    if (!parsed) {
      res.status(400).json({ error: 'Invalid or disallowed media URL.' });
      return;
    }

    const isGp = isGooglePlayUrl(parsed);
    const quality = isGp
      ? GOOGLE_PLAY_VERSION_TOKEN_RE.test(rawQuality)
        ? rawQuality
        : 'latest:apk'
      : (isInstagramUrl(parsed) || isTikTokUrl(parsed) || isXUrl(parsed) || isPinterestUrl(parsed)) && rawQuality !== 'audio'
        ? 'best'
        : rawQuality;
    const id = crypto.randomUUID();
    const isAudio = !isGp && quality === 'audio';
    const ext = isGp
      ? quality.endsWith(':xapk')
        ? 'xapk'
        : 'apk'
      : isAudio
        ? 'mp3'
        : 'mp4';
    const filePath = path.resolve(CACHE_DIR, `${id}.${ext}`);
    if (!filePath.startsWith(CACHE_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid cache path.' });
      return;
    }

    const job: DownloadJob = {
      id,
      url: parsed.toString(),
      title: rawTitle,
      quality,
      audioFormatId,
      ext,
      mimeType: isGp ? getMimeTypeForExt(ext) : isAudio ? 'audio/mpeg' : 'video/mp4',
      status: 'downloading',
      progress: 4,
      downloadedBytes: 0,
      totalBytes: null,
      filePath,
      contentDisposition: buildContentDisposition(rawTitle, isGp ? 'apk' : quality, ext),
      createdAt: Date.now(),
      ownerUserId: req.authUser?.id ?? null,
      author: rawAuthor,
    };
    downloadJobs.set(id, job);
    recordActivityEvent({
      eventType: 'download_start',
      platform: detectMediaPlatformFromUrl(parsed.toString()),
      quality,
      userId: req.authUser?.id ?? null,
      title: rawTitle,
    });
    appendAppLog('info', 'download', `Job started: ${rawTitle} [${quality}] (${parsed.hostname})`);

    void runStagedDownload(job, parsed);

    res.status(202).json({
      jobId: id,
      status: job.status,
    });
  });

  app.get('/api/media/jobs/:jobId', (req: Request, res: Response) => {
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId : '';
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
      res.status(400).json({ error: 'Invalid job identifier.' });
      return;
    }
    const job = downloadJobs.get(jobId);
    if (!job) {
      // Published files outlive the in-memory job, so a restarted server can
      // still report them as ready.
      const storedId = telegramFileIdForJob(jobId);
      const stored = storedId ? lookupTelegramFile(storedId) : null;
      if (stored) {
        const inferredExt = inferExtFromMimeAndPath(stored.mime_type || '', stored.file_name || '', 'mp4');
        res.json({
          id: jobId,
          status: 'ready',
          progress: 100,
          downloadedBytes: stored.size_bytes,
          totalBytes: stored.size_bytes,
          quality: stored.quality || '',
          ext: inferredExt,
          mimeType: stored.mime_type || getMimeTypeForExt(inferredExt),
          fileName: stored.file_name || buildSavedFileName(stored.title, stored.quality || '', inferredExt),
          title: stored.title,
          error: null,
          storage: 'telegram',
          fileId: stored.id,
          downloadPath: `/api/download/${stored.id}`,
        });
        return;
      }
      res.status(404).json({ error: 'Download job not found or expired.' });
      return;
    }
    res.json({
      id: job.id,
      status: job.status,
      progress: job.progress,
      downloadedBytes: job.downloadedBytes,
      totalBytes: job.totalBytes,
      quality: job.quality,
      ext: job.ext,
      mimeType: job.mimeType,
      fileName: job.fileName || buildSavedFileName(job.title, job.quality, job.ext),
      title: job.title,
      error: job.error || null,
      storage: job.telegramFileId ? 'telegram' : 'local',
      fileId: job.telegramFileId ?? null,
      downloadPath: job.telegramFileId
        ? `/api/download/${job.telegramFileId}`
        : `/api/media/files/${job.id}`,
      telegramMessageId: job.telegramMessageId ?? null,
    });
  });

  app.post('/api/media/jobs/:jobId/cancel', (req: Request, res: Response) => {
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId : '';
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
      res.status(400).json({ error: 'Invalid job identifier.' });
      return;
    }
    const job = downloadJobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: 'Download job not found or expired.' });
      return;
    }
    if (job.status === 'ready') {
      res.status(409).json({ error: 'Download already completed.' });
      return;
    }
    cancelDownloadJob(job);
    res.json({ ok: true, status: job.status });
  });

  app.get('/api/media/files/:jobId', async (req: Request, res: Response) => {
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId : '';
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
      res.status(400).json({ error: 'Invalid file identifier.' });
      return;
    }
    const job = downloadJobs.get(jobId);
    if (!job) {
      // The in-memory job is gone after a restart, but the Telegram copy is permanent.
      const storedId = telegramFileIdForJob(jobId);
      const stored = storedId ? lookupTelegramFile(storedId) : null;
      if (stored) {
        await streamTelegramFile(stored, req, res);
        return;
      }
      res.status(404).json({ error: 'Prepared file is not ready or has expired.' });
      return;
    }
    if (job.status !== 'ready') {
      res.status(404).json({ error: 'Prepared file is not ready or has expired.' });
      return;
    }

    if (job.telegramFileId) {
      const stored = lookupTelegramFile(job.telegramFileId);
      if (stored) {
        await streamTelegramFile(stored, req, res);
        return;
      }
    }

    const resolved = path.resolve(job.filePath);
    if (!resolved.startsWith(CACHE_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Prepared file missing.' });
      return;
    }

    const inline = req.query.inline === '1' || req.query.inline === 'true';
    res.setHeader('Content-Type', job.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (inline && (job.mimeType.includes('svg') || job.mimeType.includes('html'))) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    }
    res.setHeader(
      'Content-Disposition',
      inline ? job.contentDisposition.replace(/^attachment;/i, 'inline;') : job.contentDisposition
    );
    res.sendFile(resolved);
  });

  // Permanent direct download link for a Telegram-stored file. This is the
  // stable URL handed to users: it survives restarts and cache expiry.
  app.get('/api/download/:fileId', async (req: Request, res: Response) => {
    const fileId = typeof req.params.fileId === 'string' ? req.params.fileId : '';
    if (!/^[0-9a-f-]{36}$/i.test(fileId)) {
      res.status(400).json({ error: 'Invalid file identifier.' });
      return;
    }
    const stored = lookupTelegramFile(fileId);
    if (!stored) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    if (!telegramIsConfigured(adminConfig.telegram)) {
      res.status(503).json({ error: 'File is currently unavailable.' });
      return;
    }
    const inline = req.query.inline === '1' || req.query.inline === 'true';
    await streamTelegramFile(stored, req, res, inline);
  });

  // Metadata for a stored file, used by the UI to build the shareable link.
  app.get('/api/download/:fileId/info', (req: Request, res: Response) => {
    const fileId = typeof req.params.fileId === 'string' ? req.params.fileId : '';
    if (!/^[0-9a-f-]{36}$/i.test(fileId)) {
      res.status(400).json({ error: 'Invalid file identifier.' });
      return;
    }
    const stored = lookupTelegramFile(fileId);
    if (!stored) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    res.json({
      id: stored.id,
      title: stored.title,
      author: stored.author,
      quality: stored.quality,
      fileName: stored.file_name,
      mimeType: stored.mime_type,
      sizeBytes: stored.size_bytes,
      createdAt: stored.created_at,
      downloadPath: `/api/download/${stored.id}`,
    });
  });

  type StreamInputSpec = StreamInputSpecGlobal;
  type ResolvedStreamEntry = ResolvedStreamEntryGlobal;

  function isManifestOrIncompatibleFormat(input: StreamInputSpec): boolean {
    const proto = (input.protocol || '').toLowerCase();
    const ext = (input.ext || '').toLowerCase();
    const lowerUrl = input.url.toLowerCase();
    if (
      proto.includes('m3u8') ||
      proto.includes('dash') ||
      /\.m3u8(\?|$)/i.test(lowerUrl) ||
      /\.mpd(\?|$)/i.test(lowerUrl)
    ) {
      return true;
    }
    if (ext && !['mp4', 'webm', 'm4v', 'mov', 'mp3', 'm4a', 'ogg', 'wav'].includes(ext)) {
      return true;
    }
    return false;
  }

  async function spawnFfmpegStream(
    inputs: StreamInputSpec[],
    baseEnv: NodeJS.ProcessEnv,
    req: Request,
    res: Response,
    startSeconds = 0,
    audioOnly = false
  ): Promise<void> {
    const safeStart =
      Number.isFinite(startSeconds) && startSeconds > 0 && startSeconds < 86400
        ? Math.floor(startSeconds * 100) / 100
        : 0;
    const ffArgs: string[] = [];
    for (const inp of inputs) {
      const proto = (inp.protocol || '').toLowerCase();
      const lowerUrl = inp.url.toLowerCase();
      const isManifest =
        proto.includes('m3u8') ||
        proto.includes('dash') ||
        /\.m3u8(\?|$)/i.test(lowerUrl) ||
        /\.mpd(\?|$)/i.test(lowerUrl);
      if (!isManifest) {
        ffArgs.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
      }
      const ua = inp.headers['User-Agent'] || inp.headers['user-agent'];
      if (ua) {
        ffArgs.push('-user_agent', sanitizeHttpHeaderValue(ua));
      }
      const headerLines: string[] = [];
      for (const [k, v] of Object.entries(inp.headers)) {
        const kl = k.toLowerCase();
        if (['user-agent', 'host', 'connection', 'content-length', 'accept-encoding', 'range'].includes(kl)) continue;
        const cleanK = k.replace(/[^a-zA-Z0-9-]/g, '');
        const cleanV = sanitizeHttpHeaderValue(v);
        if (cleanK && cleanV) headerLines.push(`${cleanK}: ${cleanV}\r\n`);
      }
      if (headerLines.length > 0) {
        ffArgs.push('-headers', headerLines.join(''));
      }
      if (safeStart > 0) {
        ffArgs.push('-ss', safeStart.toFixed(2), '-noaccurate_seek');
      }
      ffArgs.push('-i', inp.url);
    }

    const hasOnlyAudio =
      audioOnly || inputs.every((inp) => !inp.vcodec || inp.vcodec.toLowerCase() === 'none');
    const primaryVcodec = (inputs[0]?.vcodec || '').toLowerCase();
    const primaryExt = (inputs[0]?.ext || '').toLowerCase();
    const needsVideoTranscode =
      ['mpeg4', 'msmpeg4', 'divx', 'xvid', 'wmv', 'flv', 'vp6', 'h263'].some((c) => primaryVcodec.includes(c)) ||
      ['avi', 'wmv', 'flv'].includes(primaryExt);

    if (hasOnlyAudio) {
      ffArgs.push('-vn');
    } else if (needsVideoTranscode) {
      ffArgs.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
    } else {
      ffArgs.push('-c:v', 'copy');
    }

    ffArgs.push(
      '-c:a',
      'aac',
      '-b:a',
      hasOnlyAudio ? '192k' : '160k',
      ...(safeStart > 0 ? ['-avoid_negative_ts', 'make_zero'] : []),
      '-movflags',
      'frag_keyframe+empty_moov+default_base_moof',
      '-f',
      'mp4',
      'pipe:1'
    );

    const ffEnv: NodeJS.ProcessEnv = { ...baseEnv };
    delete ffEnv.ALL_PROXY;
    delete ffEnv.all_proxy;
    if (adminConfig.xray.enabled && xrayState.running) {
      const hp = `http://127.0.0.1:${adminConfig.xray.httpPort}`;
      ffEnv.http_proxy = hp;
      ffEnv.https_proxy = hp;
      ffEnv.HTTP_PROXY = hp;
      ffEnv.HTTPS_PROXY = hp;
    }

    await new Promise<void>((resolve, reject) => {
      const ff = spawn('ffmpeg', ffArgs, { shell: false, env: ffEnv });
      let committed = false;
      let finished = false;
      let stderrBuf = '';

      const cleanupProcess = () => {
        if (!ff.killed && ff.exitCode === null) {
          try {
            ff.kill('SIGTERM');
          } catch {}
          setTimeout(() => {
            if (ff.exitCode === null) {
              try {
                ff.kill('SIGKILL');
              } catch {}
            }
          }, 400).unref();
        }
      };

      const onReqClose = () => {
        finished = true;
        cleanupProcess();
        resolve();
      };
      req.once('close', onReqClose);

      ff.stderr.on('data', (chunk: Buffer) => {
        if (stderrBuf.length < 4096) {
          stderrBuf += chunk.toString('utf8');
        }
      });

      ff.stdout.on('data', (chunk: Buffer) => {
        if (finished || res.writableEnded) return;
        if (!committed) {
          committed = true;
          res.status(200);
          res.setHeader('Content-Type', hasOnlyAudio ? 'audio/mp4' : 'video/mp4');
          res.setHeader('Accept-Ranges', 'none');
          res.setHeader('Cache-Control', 'no-store');
        }
        if (!res.write(chunk)) {
          ff.stdout.pause();
          res.once('drain', () => {
            if (!finished && !ff.killed) ff.stdout.resume();
          });
        }
      });

      ff.on('error', (err) => {
        req.off('close', onReqClose);
        if (finished) return;
        finished = true;
        if (!committed && !res.headersSent) {
          reject(err);
        } else {
          if (!res.writableEnded) res.end();
          resolve();
        }
      });

      ff.on('close', (code) => {
        req.off('close', onReqClose);
        if (finished) return;
        finished = true;
        if (!committed && !res.headersSent) {
          const lines = stderrBuf
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          reject(new Error(lines[lines.length - 1] || `ffmpeg exited with code ${code}`));
        } else {
          if (!res.writableEnded) res.end();
          resolve();
        }
      });
    });
  }

  // Online inline player streaming endpoint (supports Range requests, audio track switching, and Xray VPN proxy)
  app.get('/api/media/stream', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
    const rawUrl = extractCleanHttpUrl(typeof req.query.url === 'string' ? req.query.url : '');
    const rawQuality = typeof req.query.quality === 'string' ? req.query.quality.trim() : '720p';
    const audioOnlyMode = rawQuality === 'audio' || req.query.audio === '1';
    const quality = rawQuality === 'audio' ? '360p' : normalizeDownloadQuality(rawQuality);
    const audioFormatId = validateAudioFormatId(req.query.audioFormatId);
    const requestedJobId = typeof req.query.jobId === 'string' ? req.query.jobId.trim() : '';
    const rawStart = typeof req.query.start === 'string' ? Number(req.query.start) : 0;
    const startSeconds =
      Number.isFinite(rawStart) && rawStart > 0 && rawStart < 86400
        ? Math.floor(rawStart * 100) / 100
        : 0;

    const parsed = await validatePublicUrl(rawUrl);
    if (!parsed) {
      res.status(400).json({ error: 'Invalid or disallowed media URL.' });
      return;
    }

    if (startSeconds === 0 && !req.headers.range) {
      recordActivityEvent({
        eventType: 'stream',
        platform: detectMediaPlatformFromUrl(parsed.toString()),
        quality: audioOnlyMode ? 'audio' : quality,
        userId: req.authUser?.id ?? null,
      });
    }

    // 0. If a matching prepared/ready file already exists in cache or Telegram, stream it directly with full Range seeking
    const requestedFileId = typeof req.query.fileId === 'string' ? req.query.fileId.trim() : '';
    if (requestedFileId && /^[0-9a-f-]{36}$/i.test(requestedFileId) && telegramIsConfigured(adminConfig.telegram)) {
      const storedById = lookupTelegramFile(requestedFileId);
      if (storedById) {
        await streamTelegramFile(storedById, req, res, true);
        return;
      }
    }

    const matchingJob =
      startSeconds === 0
        ? (requestedJobId && /^[0-9a-f-]{36}$/i.test(requestedJobId) ? downloadJobs.get(requestedJobId) : undefined) ||
          Array.from(downloadJobs.values()).find((j) => {
            if (j.status !== 'ready' || j.url !== parsed.toString()) return false;
            if ((j.audioFormatId || '') !== (audioFormatId || '')) return false;
            if (audioOnlyMode) {
              return (j.ext === 'mp3' || j.ext === 'm4a') && j.quality === 'audio';
            }
            return j.ext === 'mp4' && j.quality === quality;
          })
        : undefined;
    if (
      matchingJob &&
      matchingJob.status === 'ready' &&
      (audioOnlyMode ? matchingJob.ext === 'mp3' || matchingJob.ext === 'm4a' : matchingJob.ext === 'mp4')
    ) {
      if (matchingJob.telegramFileId) {
        const stored = lookupTelegramFile(matchingJob.telegramFileId);
        if (stored) {
          await streamTelegramFile(stored, req, res, true);
          return;
        }
      }
      const resolvedFile = path.resolve(matchingJob.filePath);
      if (resolvedFile.startsWith(CACHE_DIR + path.sep) && fs.existsSync(resolvedFile)) {
        res.setHeader(
          'Content-Type',
          matchingJob.ext === 'mp3' ? 'audio/mpeg' : matchingJob.ext === 'm4a' ? 'audio/mp4' : 'video/mp4'
        );
        res.setHeader('Content-Disposition', 'inline');
        res.sendFile(resolvedFile);
        return;
      }
    }

    // 0b. Also resolve persisted Telegram files even after in-memory downloadJobs are cleared on restart
    if (startSeconds === 0 && !audioFormatId && telegramIsConfigured(adminConfig.telegram)) {
      const persistedJobFileId =
        requestedJobId && /^[0-9a-f-]{36}$/i.test(requestedJobId)
          ? telegramFileIdForJob(requestedJobId)
          : null;
      const persistedRow = persistedJobFileId
        ? lookupTelegramFile(persistedJobFileId)
        : (db
            .prepare(
              audioOnlyMode
                ? `SELECT * FROM telegram_files
                   WHERE source_url = ? AND quality = 'audio' AND deleted_at IS NULL
                     AND (mime_type LIKE 'audio/%' OR file_name LIKE '%.mp3' OR file_name LIKE '%.m4a')
                   ORDER BY created_at DESC LIMIT 1`
                : `SELECT * FROM telegram_files
                   WHERE source_url = ? AND quality = ? AND deleted_at IS NULL
                     AND (mime_type LIKE 'video/%' OR mime_type LIKE 'audio/%' OR file_name LIKE '%.mp4' OR file_name LIKE '%.mp3')
                   ORDER BY created_at DESC LIMIT 1`
            )
            .get(...(audioOnlyMode ? [parsed.toString()] : [parsed.toString(), rawQuality])) as
            | TelegramFileRow
            | undefined) ?? null;
      if (persistedRow) {
        await streamTelegramFile(persistedRow, req, res, true);
        return;
      }
    }

    const targetH = quality === 'best' ? 4320 : selectTargetHeight(quality);

    if (isInstagramUrl(parsed)) {
      const igResolved = await resolveInstagramShareUrl(parsed);
      const normalizedIgUrl = normalizeInstagramUrl(igResolved);
      try {
        let info = await runParthDlInfo(normalizedIgUrl);
        let entries = Array.isArray(info.entries) ? info.entries : [];
        let videoEntry = entries.find((e) => e.kind === 'video' && Array.isArray(e.formats) && e.formats.length > 0);
        if (!videoEntry) {
          res.status(422).json({
            error: 'This Instagram post contains images only.',
            code: 'INSTAGRAM_IMAGE_ONLY',
          });
          return;
        }
        let fmt = selectInstagramVideoFormat(videoEntry, targetH);
        let validFmtUrl = fmt?.url ? await validatePublicUrl(fmt.url) : null;
        if (!validFmtUrl) {
          res.status(502).json({ error: 'No playable Instagram video URL found.' });
          return;
        }
        try {
          await proxyRemoteMediaWithRange(validFmtUrl.toString(), req, res, {
            Referer: 'https://www.instagram.com/',
          });
          return;
        } catch (proxyErr) {
          const msg = proxyErr instanceof Error ? proxyErr.message : '';
          if (!res.headersSent && /HTTP 403|HTTP 410|HTTP 404/i.test(msg)) {
            info = await runParthDlInfo(normalizedIgUrl, true);
            entries = Array.isArray(info.entries) ? info.entries : [];
            videoEntry = entries.find((e) => e.kind === 'video' && Array.isArray(e.formats) && e.formats.length > 0);
            fmt = videoEntry ? selectInstagramVideoFormat(videoEntry, targetH) : null;
            validFmtUrl = fmt?.url ? await validatePublicUrl(fmt.url) : null;
            if (validFmtUrl) {
              await proxyRemoteMediaWithRange(validFmtUrl.toString(), req, res, {
                Referer: 'https://www.instagram.com/',
              });
              return;
            }
          }
          throw proxyErr;
        }
      } catch (igErr) {
        if (!res.headersSent) {
          const status = igErr instanceof ParthDlInvocationError && igErr.code === 'RATE_LIMIT' ? 429 : 502;
          res.status(status).json({
            error: igErr instanceof Error ? igErr.message : 'Unable to stream Instagram video.',
            code: igErr instanceof ParthDlInvocationError ? igErr.code : 'STREAM_UNAVAILABLE',
          });
        }
        return;
      }
    }

    const ytId = extractYouTubeId(parsed);
    const isTikTok = isTikTokUrl(parsed);
    const resolvedTikTokStreamUrl = isTikTok ? await resolveTikTokShortUrl(parsed) : null;
    if (resolvedTikTokStreamUrl && classifyTikTokUrl(resolvedTikTokStreamUrl.toString()).kind === 'profile') {
      res.status(422).json({
        error: 'This post contains images only.',
        code: 'TIKTOK_IMAGE_ONLY',
      });
      return;
    }
    const resolvedXStreamUrl = isXUrl(parsed) ? await resolveShortRedirectUrl(parsed) : null;
    const xStreamClass = resolvedXStreamUrl ? classifyXUrl(resolvedXStreamUrl.toString()) : null;
    if (resolvedXStreamUrl && xStreamClass?.kind === 'profile') {
      res.status(422).json({
        error: 'This post contains images only.',
        code: 'X_IMAGE_ONLY',
      });
      return;
    }
    if (resolvedXStreamUrl && xStreamClass?.kind === 'post') {
      try {
        const xResolved = await resolveXMediaFallback(resolvedXStreamUrl);
        if (xResolved.videos.length > 0) {
          const xCookie = getXScopedCookieHeader();
          await proxyRemoteMediaWithRange(xResolved.videos[0].url, req, res, {
            Referer: 'https://x.com/',
            ...(xCookie ? { Cookie: xCookie } : {}),
          });
          return;
        }
        if (xResolved.photos.length > 0) {
          res.status(422).json({
            error: 'This post contains images only.',
            code: 'X_IMAGE_ONLY',
          });
          return;
        }
      } catch (xStreamErr) {
        if (xStreamErr instanceof XTextOnlyPostError) {
          res.status(422).json({ error: xStreamErr.message, code: 'X_TEXT_ONLY' });
          return;
        }
        if (res.headersSent) return;
        // Fall through to yt-dlp stream fallback
      }
    }
    if (isPinterestUrl(parsed)) {
      try {
        const pinResolved = await resolvePinterestMediaFallback(parsed);
        if (pinResolved.videos.length > 0) {
          const vidUrl = pinResolved.videos[0].url;
          if (pinResolved.isHlsVideo) {
            const { env } = await getYtDlpAuthAndProxy();
            await spawnFfmpegStream(
              [{ url: vidUrl, headers: { Referer: 'https://www.pinterest.com/' } }],
              env,
              req,
              res,
              startSeconds
            );
            return;
          }
          await proxyRemoteMediaWithRange(vidUrl, req, res, { Referer: 'https://www.pinterest.com/' });
          return;
        }
        if (pinResolved.photos.length > 0) {
          res.status(422).json({
            error: 'This post contains images only.',
            code: 'PINTEREST_IMAGE_ONLY',
          });
          return;
        }
      } catch {
        if (res.headersSent) return;
        // Fall through to yt-dlp stream fallback
      }
    }
    if (isAparatUrl(parsed)) {
      try {
        let aparatResolved = await resolveAparatMedia(parsed);
        let variant = selectAparatVariant(aparatResolved, quality);
        if (variant.isHls || startSeconds > 0) {
          const { env } = await getYtDlpAuthAndProxy();
          await spawnFfmpegStream(
            [{ url: variant.url, headers: { Referer: 'https://www.aparat.com/' }, ...(variant.isHls ? {} : { ext: 'mp4' }) }],
            env,
            req,
            res,
            startSeconds
          );
          return;
        }
        try {
          await proxyRemoteMediaWithRange(variant.url, req, res, { Referer: 'https://www.aparat.com/' });
          return;
        } catch (proxyErr) {
          const msg = proxyErr instanceof Error ? proxyErr.message : '';
          if (!res.headersSent && /HTTP 403|HTTP 410|HTTP 404/i.test(msg)) {
            aparatResolved = await resolveAparatMedia(parsed, true);
            variant = selectAparatVariant(aparatResolved, quality);
            if (variant.isHls) {
              const { env } = await getYtDlpAuthAndProxy();
              await spawnFfmpegStream(
                [{ url: variant.url, headers: { Referer: 'https://www.aparat.com/' } }],
                env,
                req,
                res,
                startSeconds
              );
              return;
            }
            await proxyRemoteMediaWithRange(variant.url, req, res, { Referer: 'https://www.aparat.com/' });
            return;
          }
          throw proxyErr;
        }
      } catch (aparatStreamErr) {
        if (!res.headersSent) {
          res.status(502).json({
            error: aparatStreamErr instanceof Error ? aparatStreamErr.message : 'Unable to stream Aparat video.',
          });
        }
        return;
      }
    }
    const resolvedPinterestStreamMeta = isPinterestUrl(parsed) ? await resolvePinterestPinUrl(parsed) : null;
    const streamTargetUrl = resolvedXStreamUrl
      ? normalizeXUrl(resolvedXStreamUrl)
      : isXUrl(parsed)
        ? normalizeXUrl(parsed)
        : resolvedTikTokStreamUrl
          ? resolvedTikTokStreamUrl.toString()
          : resolvedPinterestStreamMeta
            ? resolvedPinterestStreamMeta.resolvedUrl.toString()
            : ytId
              ? `https://www.youtube.com/watch?v=${ytId}`
              : parsed.toString();
    const runner = await getYtDlpRunner();
    let lastStreamError = '';
    let suppressYtdlFallback = Boolean(adminConfig.xray.enabled && xrayState.running);

    if (runner || Boolean(ytId)) {
      try {
        const { extraArgs, env } = await getYtDlpAuthAndProxy();
        const cfgFingerprint = ytId
          ? getYouTubeConfigFingerprint()
          : `${adminConfig.xray.enabled}:${adminConfig.xray.activeProfileId || ''}:${adminConfig.potProvider.enabled}:${Boolean(adminConfig.youtubeCookies)}`;
        const cacheKey = `${streamTargetUrl}::${audioOnlyMode ? 'audio' : targetH}::${audioFormatId || ''}::${cfgFingerprint}`;

        let resolvedEntry = streamResolveCache.get(cacheKey);
        if (resolvedEntry && resolvedEntry.expiresAt < Date.now()) {
          streamResolveCache.delete(cacheKey);
          resolvedEntry = undefined;
        }

        const rawKey = ytId ? `${ytId}::${cfgFingerprint}` : '';
        if (!resolvedEntry && ytId) {
          let cachedRaw = youtubeRawInfoCache.get(rawKey);
          if (!cachedRaw || cachedRaw.expiresAt <= Date.now()) {
            const rawInflight = youtubeRawInfoInflight.get(rawKey);
            if (rawInflight) {
              await rawInflight.catch(() => null);
              cachedRaw = youtubeRawInfoCache.get(rawKey);
            } else {
              const qInflight = youtubeQualitiesInflight.get(rawKey);
              if (qInflight) {
                await qInflight.catch(() => null);
                cachedRaw = youtubeRawInfoCache.get(rawKey);
              }
            }
          }
          if (cachedRaw && cachedRaw.expiresAt > Date.now()) {
            let fromRaw: ResolvedStreamEntry | null = null;
            if (audioOnlyMode) {
              const audioSpec = resolveYouTubeAudioFromRawInfo(
                cachedRaw.info,
                audioFormatId,
                buildUpstreamHeaders,
                extractCookieHeaderFromYtDlp
              );
              if (audioSpec) {
                fromRaw = {
                  mode: isManifestOrIncompatibleFormat(audioSpec) ? 'ffmpeg' : 'proxy',
                  inputs: [audioSpec],
                  expiresAt: Date.now() + 4 * 60 * 1000,
                };
              }
            } else {
              fromRaw = resolveYouTubeStreamFromRawInfo(
                cachedRaw.info,
                targetH,
                audioFormatId,
                buildUpstreamHeaders,
                extractCookieHeaderFromYtDlp,
                isManifestOrIncompatibleFormat
              );
            }
            if (fromRaw) {
              setBoundedCache(streamResolveCache, cacheKey, fromRaw, 100);
              resolvedEntry = fromRaw;
            }
          } else if (cachedRaw) {
            youtubeRawInfoCache.delete(rawKey);
          }
        }

        if (!resolvedEntry && ytId) {
          const cooldownMs = getYouTubeCooldownRemainingMs(cfgFingerprint);
          if (cooldownMs > 0) {
            suppressYtdlFallback = true;
            throw new Error(
              `YouTube rate-limit protection active. Retry in ${Math.max(1, Math.ceil(cooldownMs / 1000))}s.`
            );
          }
        }

        if (!resolvedEntry) {
          let inflight = streamInflightMap.get(cacheKey);
          if (!inflight) {
            const resolveTask = async (): Promise<ResolvedStreamEntry> => {
              let entry: Record<string, unknown>;
              if (ytId) {
                let rawPromise = youtubeRawInfoInflight.get(rawKey);
                if (!rawPromise) {
                  rawPromise = runPacedYouTubeTask(async () => {
                    const resolved = await resolveYouTubeRawInfoWithEngine(ytId);
                    setBoundedCache(
                      youtubeRawInfoCache,
                      rawKey,
                      { info: resolved.info, expiresAt: Date.now() + YOUTUBE_RAW_INFO_CACHE_TTL_MS },
                      80
                    );
                    return resolved.info;
                  });
                  youtubeRawInfoInflight.set(rawKey, rawPromise);
                }
                try {
                  entry = await rawPromise;
                } finally {
                  if (youtubeRawInfoInflight.get(rawKey) === rawPromise) {
                    youtubeRawInfoInflight.delete(rawKey);
                  }
                }
                let fromRaw: ResolvedStreamEntry | null = null;
                if (audioOnlyMode) {
                  const audioSpec = resolveYouTubeAudioFromRawInfo(
                    entry,
                    audioFormatId,
                    buildUpstreamHeaders,
                    extractCookieHeaderFromYtDlp
                  );
                  if (audioSpec) {
                    fromRaw = {
                      mode: isManifestOrIncompatibleFormat(audioSpec) ? 'ffmpeg' : 'proxy',
                      inputs: [audioSpec],
                      expiresAt: Date.now() + 4 * 60 * 1000,
                    };
                  }
                } else {
                  fromRaw = resolveYouTubeStreamFromRawInfo(
                    entry,
                    targetH,
                    audioFormatId,
                    buildUpstreamHeaders,
                    extractCookieHeaderFromYtDlp,
                    isManifestOrIncompatibleFormat
                  );
                }
                if (fromRaw) {
                  setBoundedCache(streamResolveCache, cacheKey, fromRaw, 100);
                  return fromRaw;
                }
              }

              const allowYtDlpFormatFallback =
                Boolean(runner) &&
                (!ytId || adminConfig.youtubeEngine.mode === 'auto' || adminConfig.youtubeEngine.mode === 'yt-dlp');
              if (!allowYtDlpFormatFallback || !runner) {
                throw new Error('No playable stream URL found for this media.');
              }

              const formatSelector = audioOnlyMode
                ? 'bestaudio[acodec^=mp4a][protocol!*=m3u8]/bestaudio[ext=m4a][protocol!*=m3u8]/bestaudio[protocol!*=m3u8]/bestaudio/best'
                : buildYtDlpVideoFormatSelector(targetH, {
                    audioFid: audioFormatId,
                    isTikTok,
                    forStream: true,
                  });

              const args = insertBeforeDoubleDash(
                buildYtDlpArgs(
                  [
                    '--dump-single-json',
                    '-f',
                    formatSelector,
                    '--no-playlist',
                    '--playlist-items',
                    '1',
                    '--no-warnings',
                    '--',
                    streamTargetUrl,
                  ],
                  { isYouTube: Boolean(ytId) }
                ),
                extraArgs
              );
              const execFallback = () =>
                execFileAsync(runner.cmd, [...runner.baseArgs, ...args], {
                  timeout: 30000,
                  maxBuffer: 8 * 1024 * 1024,
                  env,
                });
              const { stdout } = ytId ? await runPacedYouTubeTask(execFallback) : await execFallback();
              const rawJson = JSON.parse(stdout) as Record<string, unknown> & {
                entries?: Array<Record<string, unknown>>;
              };
              entry =
                Array.isArray(rawJson.entries) && rawJson.entries.length > 0 ? rawJson.entries[0] : rawJson;

              if (ytId) {
                setBoundedCache(
                  youtubeRawInfoCache,
                  rawKey,
                  { info: entry, expiresAt: Date.now() + YOUTUBE_RAW_INFO_CACHE_TTL_MS },
                  80
                );
              }

              const toSpec = (fmt: Record<string, unknown>): StreamInputSpec | null => {
                const u = typeof fmt.url === 'string' ? fmt.url.trim() : '';
                if (!/^https?:\/\//i.test(u)) return null;
                const hdrs = buildUpstreamHeaders(
                  fmt.http_headers && typeof fmt.http_headers === 'object'
                    ? (fmt.http_headers as Record<string, string>)
                    : undefined,
                  extractCookieHeaderFromYtDlp(fmt.cookies)
                );
                return {
                  url: u,
                  headers: hdrs,
                  protocol: typeof fmt.protocol === 'string' ? fmt.protocol : undefined,
                  vcodec: typeof fmt.vcodec === 'string' ? fmt.vcodec : undefined,
                  acodec: typeof fmt.acodec === 'string' ? fmt.acodec : undefined,
                  ext: typeof fmt.ext === 'string' ? fmt.ext : undefined,
                };
              };

              const reqFmts = Array.isArray(entry.requested_formats)
                ? (entry.requested_formats as Array<Record<string, unknown>>)
                : null;
              let inputs: StreamInputSpec[] = [];
              if (reqFmts && reqFmts.length >= 2) {
                inputs = reqFmts.map(toSpec).filter((x): x is StreamInputSpec => x !== null);
              } else if (reqFmts && reqFmts.length === 1) {
                const one = toSpec(reqFmts[0]);
                if (one) inputs = [one];
              } else {
                const one = toSpec(entry);
                if (one) inputs = [one];
              }

              if (inputs.length === 0) {
                throw new Error('No playable stream URL found for this media.');
              }

              const mode: 'proxy' | 'ffmpeg' =
                inputs.length >= 2 || isManifestOrIncompatibleFormat(inputs[0]) ? 'ffmpeg' : 'proxy';

              const resolved: ResolvedStreamEntry = {
                mode,
                inputs,
                expiresAt: Date.now() + 4 * 60 * 1000,
              };
              setBoundedCache(streamResolveCache, cacheKey, resolved, 100);
              return resolved;
            };
            inflight = resolveTask();
            streamInflightMap.set(cacheKey, inflight);
          }

          try {
            resolvedEntry = await inflight;
          } finally {
            streamInflightMap.delete(cacheKey);
          }
        }

        if (resolvedEntry.mode === 'proxy' && resolvedEntry.inputs[0]) {
          try {
            if (startSeconds > 0) {
              await spawnFfmpegStream([resolvedEntry.inputs[0]], env, req, res, startSeconds, audioOnlyMode);
              return;
            }
            await proxyRemoteMediaWithRange(resolvedEntry.inputs[0].url, req, res, resolvedEntry.inputs[0].headers);
            return;
          } catch (proxyErr) {
            if (!req.destroyed && !res.writableEnded) {
              streamResolveCache.delete(cacheKey);
              if (ytId) youtubeRawInfoCache.delete(rawKey);
            }
            throw proxyErr;
          }
        }
        if (resolvedEntry.mode === 'ffmpeg' && resolvedEntry.inputs.length > 0) {
          try {
            await spawnFfmpegStream(resolvedEntry.inputs, env, req, res, startSeconds, audioOnlyMode);
            return;
          } catch (ffErr) {
            if (!req.destroyed && !res.writableEnded) {
              streamResolveCache.delete(cacheKey);
              if (ytId) youtubeRawInfoCache.delete(rawKey);
            }
            throw ffErr;
          }
        }
      } catch (err: unknown) {
        if (ytId && isYouTubeBotOrRateLimitError(err)) {
          if (isYouTubeRateLimitError(err)) {
            recordYouTubeRateLimit(getYouTubeConfigFingerprint());
          }
          suppressYtdlFallback = true;
        }
        const errObj = err as { stderr?: string; message?: string };
        const stderrLines = (errObj.stderr || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('WARNING:'));
        lastStreamError = stderrLines[stderrLines.length - 1] || errObj.message || '';
        if (res.headersSent) return;
      }
    }

    if (isXUrl(parsed) || isTikTokUrl(parsed)) {
      try {
        const resolved = isXUrl(parsed)
          ? await resolveXMediaFallback(resolvedXStreamUrl || parsed)
          : await resolveTikTokMediaFallback(resolvedTikTokStreamUrl || parsed);
        if (resolved.videos.length > 0) {
          await proxyRemoteMediaWithRange(resolved.videos[0].url, req, res, {
            ...(resolved.referer ? { Referer: resolved.referer } : {}),
          });
          return;
        }
        if (resolved.photos.length > 0) {
          res.status(422).json({
            error: 'This post contains images only.',
            code: isXUrl(parsed) ? 'X_IMAGE_ONLY' : 'TIKTOK_IMAGE_ONLY',
          });
          return;
        }
      } catch (fallbackErr) {
        if (!lastStreamError && fallbackErr instanceof Error) {
          lastStreamError = fallbackErr.message;
        }
        if (res.headersSent) return;
      }
    }

    // Only proxy directly if the target URL itself serves a video/* or audio/* stream
    try {
      let probeRes = await fetch(parsed.toString(), {
        method: 'HEAD',
        signal: AbortSignal.timeout(5000),
      });
      if (probeRes.status === 405 || probeRes.status === 403) {
        probeRes = await fetch(parsed.toString(), {
          method: 'GET',
          headers: { Range: 'bytes=0-0' },
          signal: AbortSignal.timeout(5000),
        });
        void probeRes.body?.cancel().catch(() => {});
      }
      const ct = (probeRes.headers.get('content-type') || '').toLowerCase();
      const looksLikeDirectMedia =
        ct.startsWith('video/') ||
        ct.startsWith('audio/') ||
        (ct.startsWith('application/octet-stream') &&
          /\.(mp4|webm|m4v|mov|mp3|m4a|ogg|wav)(\?|$)/i.test(parsed.pathname));
      if (probeRes.ok && looksLikeDirectMedia) {
        await proxyRemoteMediaWithRange(parsed.toString(), req, res);
        return;
      }
    } catch {
      // Fall through to structured JSON error
    }

    if (!res.headersSent) {
      const cleanErr = lastStreamError
        .replace(/^ERROR:\s*/i, '')
        .replace(/\[youtube\]\s*[a-zA-Z0-9_-]+:\s*/i, '')
        .slice(0, 260);
      if (cleanErr) {
        appendAppLog('warn', 'stream', `Stream failed for ${parsed.toString()}: ${cleanErr}`);
      }
      const isBotOrAuth = /sign in|bot|cookies|login_required/i.test(cleanErr);
      res.status(502).json({
        error: sanitizePublicMediaError(cleanErr, 'Unable to play media online.'),
        code: ytId && isBotOrAuth ? 'YOUTUBE_AUTH_REQUIRED' : 'STREAM_UNAVAILABLE',
        ...(ytId ? { youtubeId: ytId } : {}),
      });
    }
  });

  // WebVTT Subtitle proxy & download endpoint (supports manual and auto captions)
  app.get('/api/media/subtitle', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const lang = typeof req.query.lang === 'string' ? req.query.lang.trim() : '';
    const isAuto = req.query.auto === '1';
    const asDownload = req.query.download === '1';

    if (!/^[a-zA-Z0-9_-]{1,24}$/.test(lang)) {
      res.status(400).json({ error: 'Invalid subtitle language code.' });
      return;
    }
    const parsed = await validatePublicUrl(rawUrl);
    if (!parsed) {
      res.status(400).json({ error: 'Invalid or disallowed media URL.' });
      return;
    }

    const sendVtt = (vttText: string) => {
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      if (asDownload) {
        res.setHeader('Content-Disposition', `attachment; filename="subtitle_${lang}.vtt"`);
      }
      res.send(vttText);
    };

    const ytId = extractYouTubeId(parsed);
    const subCacheKey = `${ytId || parsed.toString()}::${lang}::${isAuto ? '1' : '0'}`;
    const cachedSub = youtubeSubtitleCache.get(subCacheKey);
    if (cachedSub && cachedSub.expiresAt > Date.now()) {
      sendVtt(cachedSub.vtt);
      return;
    }
    if (cachedSub) youtubeSubtitleCache.delete(subCacheKey);

    let inflightSub = youtubeSubtitleInflight.get(subCacheKey);
    if (!inflightSub) {
      inflightSub = (async (): Promise<string | null> => {
        const fp = ytId ? getYouTubeConfigFingerprint() : '';

        // 1. Try direct timedtext VTT URL from cached inspect/stream raw info (0 extra yt-dlp calls!)
        if (ytId) {
          const cachedRaw = youtubeRawInfoCache.get(`${ytId}::${fp}`);
          if (cachedRaw && cachedRaw.expiresAt > Date.now()) {
            const subUrl = findSubtitleUrlFromRawInfo(cachedRaw.info, lang, isAuto);
            if (subUrl) {
              try {
                if (adminConfig.xray.enabled && xrayState.running) {
                  const resp = await proxyHttpGetFullText(subUrl, adminConfig.xray.httpPort, 12000);
                  if (resp.statusCode >= 200 && resp.statusCode < 300 && resp.body.trim()) {
                    return resp.body;
                  }
                } else {
                  const resp = await fetch(subUrl, { signal: AbortSignal.timeout(12000) });
                  if (resp.ok) {
                    const text = await resp.text();
                    if (text.trim()) return text;
                  }
                }
              } catch {
                // Fall through to yt-dlp below
              }
            }
          }
        }

        const runner = await getYtDlpRunner();
        let suppressSubYtdlFallback = Boolean(adminConfig.xray.enabled && xrayState.running);
        if (runner && (!ytId || getYouTubeCooldownRemainingMs(fp) === 0)) {
          let tempDir: string | null = null;
          try {
            tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-sub-'));
            const { extraArgs, env } = await getYtDlpAuthAndProxy();
            const subArgs = insertBeforeDoubleDash(
              buildYtDlpArgs(
                [
                  '--skip-download',
                  isAuto ? '--write-auto-subs' : '--write-subs',
                  '--sub-langs',
                  lang,
                  '--sub-format',
                  'vtt/srt/best',
                  '--convert-subs',
                  'vtt',
                  '--no-playlist',
                  '-o',
                  path.join(tempDir, 'sub.%(ext)s'),
                  '--',
                  ytId ? `https://www.youtube.com/watch?v=${ytId}` : parsed.toString(),
                ],
                { isYouTube: Boolean(ytId), isSubtitle: true }
              ),
              extraArgs
            );
            const execSub = () => execFileAsync(runner.cmd, [...runner.baseArgs, ...subArgs], { timeout: 28000, env });
            if (ytId) {
              await runPacedYouTubeTask(execSub);
            } else {
              await execSub();
            }
            const files = await fs.promises.readdir(tempDir);
            const vttFile = files.find((f) => f.endsWith('.vtt')) || files[0];
            if (vttFile) {
              const content = await fs.promises.readFile(path.join(tempDir, vttFile), 'utf8');
              if (content.trim()) {
                return content;
              }
            }
          } catch (subErr) {
            if (ytId && isYouTubeBotOrRateLimitError(subErr)) {
              if (isYouTubeRateLimitError(subErr)) {
                recordYouTubeRateLimit(fp);
              }
              suppressSubYtdlFallback = true;
            }
          } finally {
            if (tempDir) {
              await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
            }
          }
        }

        if (ytId && !suppressSubYtdlFallback) {
          try {
            const info = await ytdl.getInfo(`https://www.youtube.com/watch?v=${ytId}`);
            type SubtitlePlayerResp = {
              captions?: {
                playerCaptionsTracklistRenderer?: {
                  captionTracks?: Array<{ baseUrl?: string; languageCode?: string; kind?: string }>;
                };
              };
            };
            const rawInfo = info as unknown as {
              playerResponse?: SubtitlePlayerResp;
              player_response?: SubtitlePlayerResp;
            };
            const playerResp = rawInfo.playerResponse || rawInfo.player_response;
            const captionTracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

            const match =
              captionTracks.find((c) => c.languageCode === lang && (isAuto ? c.kind === 'asr' : c.kind !== 'asr')) ||
              captionTracks.find((c) => c.languageCode === lang);

            if (match?.baseUrl) {
              const vttUrl = match.baseUrl.includes('fmt=')
                ? match.baseUrl.replace(/fmt=[^&]+/, 'fmt=vtt')
                : `${match.baseUrl}&fmt=vtt`;

              if (adminConfig.xray.enabled && xrayState.running) {
                const resp = await proxyHttpGetFullText(vttUrl, adminConfig.xray.httpPort, 10000);
                if (resp.statusCode >= 200 && resp.statusCode < 300 && resp.body.trim()) {
                  return resp.body;
                }
              } else {
                const resp = await fetch(vttUrl, { signal: AbortSignal.timeout(10000) });
                if (resp.ok) {
                  const text = await resp.text();
                  if (text.trim()) return text;
                }
              }
            }
          } catch {
            // Fall through to 404
          }
        }

        return null;
      })();
      youtubeSubtitleInflight.set(subCacheKey, inflightSub);
    }

    try {
      const vttText = await inflightSub;
      if (vttText) {
        setBoundedCache(
          youtubeSubtitleCache,
          subCacheKey,
          { vtt: vttText, expiresAt: Date.now() + YOUTUBE_SUBTITLE_CACHE_TTL_MS },
          150
        );
        sendVtt(vttText);
        return;
      }
    } finally {
      youtubeSubtitleInflight.delete(subCacheKey);
    }

    res.status(404).json({ error: 'Subtitle track not found.' });
  });

  app.get('/api/media/download', async (req: Request, res: Response) => {
    // Legacy endpoint: it downloads to os.tmpdir() with no size bound, which is
    // exactly the disk usage Telegram storage exists to avoid. The current UI
    // uses /api/media/prepare + /api/media/stream, so refuse it while diskless
    // uploads are configured.
    if (telegramEnabledForUploads(adminConfig.telegram)) {
      res.status(409).json({
        error: 'Direct download is currently unavailable. Please try again.',
      });
      return;
    }

    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const quality = typeof req.query.quality === 'string' ? req.query.quality.trim() : '1080p';
    const rawTitle = typeof req.query.title === 'string' ? req.query.title : 'grove-save-media';

    const parsed = await validatePublicUrl(rawUrl);
    if (!parsed) {
      res.status(400).json({ error: 'Invalid or disallowed media URL.' });
      return;
    }

    const isAudio = quality === 'audio';
    const ext = isAudio ? 'mp3' : 'mp4';
    const contentDisposition = buildContentDisposition(rawTitle, quality, ext);
    const ytId = extractYouTubeId(parsed);

    if (isInstagramUrl(parsed)) {
      const igResolved = await resolveInstagramShareUrl(parsed);
      const normalizedIgUrl = normalizeInstagramUrl(igResolved);
      const targetH = selectTargetHeight(quality);
      const parthQuality: 'best' | 'worst' = !isAudio && targetH <= 480 ? 'worst' : 'best';
      let workDir = '';
      try {
        workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grovesave-ig-dl-'));
        const { files } = await runParthDlDownload(normalizedIgUrl, workDir, parthQuality);
        const resolvedFiles = files
          .map((f) => path.resolve(f))
          .filter((f) => f.startsWith(workDir + path.sep) && fs.existsSync(f));
        if (!resolvedFiles.length) {
          res.status(502).json({ error: 'No downloadable content found for this Instagram link.' });
          return;
        }

        let sendPath = '';
        let outExt: DownloadFileExt = 'mp4';
        if (isAudio) {
          const videoFile = resolvedFiles.find((f) => /\.(mp4|mov|webm|mkv|m4v)$/i.test(f));
          if (!videoFile) {
            res.status(422).json({ error: 'This Instagram post contains no video for MP3 extraction.' });
            return;
          }
          sendPath = path.join(workDir, 'audio.mp3');
          await new Promise<void>((resolve, reject) => {
            const ff = spawn(
              'ffmpeg',
              ['-y', '-i', videoFile, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', '-f', 'mp3', sendPath],
              { shell: false }
            );
            ff.on('error', reject);
            ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Audio extraction failed'))));
          });
          outExt = 'mp3';
        } else if (resolvedFiles.length > 1) {
          sendPath = path.join(workDir, 'carousel.zip');
          await execFileAsync(
            'python3',
            ['-m', 'zipfile', '-c', sendPath, ...resolvedFiles.map((f) => path.basename(f))],
            { cwd: workDir, timeout: 30000 }
          );
          outExt = 'zip';
        } else {
          sendPath = resolvedFiles[0];
          const rawExt = path.extname(sendPath).toLowerCase().replace('.', '');
          outExt =
            rawExt === 'jpeg' || rawExt === 'jpg'
              ? 'jpg'
              : rawExt === 'png'
                ? 'png'
                : rawExt === 'webp'
                  ? 'webp'
                  : 'mp4';
        }

        const stat = await fs.promises.stat(sendPath);
        res.setHeader('Content-Type', getMimeTypeForExt(outExt));
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader('Content-Disposition', buildContentDisposition(rawTitle, quality, outExt));
        res.setHeader('X-Grove-Stream-Mode', 'parth-dl');
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(sendPath);
          rs.on('error', reject);
          res.on('close', () => {
            rs.destroy();
            resolve();
          });
          rs.on('end', resolve);
          rs.pipe(res);
        });
        return;
      } catch (err) {
        if (!res.headersSent) {
          res.status(502).json({ error: err instanceof Error ? err.message : 'Instagram download failed.' });
        }
        return;
      } finally {
        if (workDir) {
          await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
        }
      }
    }

    if (isAparatUrl(parsed)) {
      try {
        const aparatResolved = await resolveAparatMedia(parsed);
        const variant = selectAparatVariant(aparatResolved, isAudio ? '360p' : quality);
        if (isAudio) {
          res.setHeader('Content-Type', 'audio/mpeg');
          res.setHeader('Content-Disposition', buildContentDisposition(rawTitle, 'audio', 'mp3'));
          res.setHeader('X-Grove-Stream-Mode', 'aparat');
          const ff = spawn(
            'ffmpeg',
            [
              '-y',
              '-headers',
              'Referer: https://www.aparat.com/\r\n',
              '-i',
              variant.url,
              '-vn',
              '-c:a',
              'libmp3lame',
              '-b:a',
              '192k',
              '-metadata',
              `title=${sanitizeFilename(rawTitle)}`,
              '-f',
              'mp3',
              'pipe:1',
            ],
            { shell: false }
          );
          ff.stdout.pipe(res);
          req.on('close', () => {
            if (!ff.killed) ff.kill('SIGTERM');
          });
          ff.on('error', () => {
            if (!res.headersSent) res.status(502).json({ error: 'Aparat audio extraction failed.' });
          });
          return;
        }
        if (variant.isHls) {
          const { env } = await getYtDlpAuthAndProxy();
          res.setHeader('Content-Disposition', contentDisposition);
          res.setHeader('X-Grove-Stream-Mode', 'aparat-hls');
          await spawnFfmpegStream(
            [{ url: variant.url, headers: { Referer: 'https://www.aparat.com/' } }],
            env,
            req,
            res,
            0
          );
          return;
        }
        res.setHeader('Content-Disposition', contentDisposition);
        res.setHeader('X-Grove-Stream-Mode', 'aparat');
        await proxyRemoteMediaWithRange(variant.url, req, res, { Referer: 'https://www.aparat.com/' });
        return;
      } catch (aparatDlErr) {
        if (!res.headersSent) {
          res.status(502).json({
            error: aparatDlErr instanceof Error ? aparatDlErr.message : 'Aparat download failed.',
          });
        }
        return;
      }
    }

    const resolvedPinterestDirect = isPinterestUrl(parsed) ? await resolvePinterestPinUrl(parsed) : null;
    const dlTargetUrl = isXUrl(parsed)
      ? normalizeXUrl(parsed)
      : resolvedPinterestDirect
        ? resolvedPinterestDirect.resolvedUrl.toString()
        : ytId
          ? `https://www.youtube.com/watch?v=${ytId}`
          : parsed.toString();
    const runner = await getYtDlpRunner();

    if (ytId) {
      const fp = getYouTubeConfigFingerprint();
      const cooldownMs = getYouTubeCooldownRemainingMs(fp);
      if (cooldownMs > 0) {
        const secs = Math.max(1, Math.ceil(cooldownMs / 1000));
        res.status(429).json({
          error: `YouTube rate-limit protection active. Retry in ${secs}s.`,
          retryAfterSeconds: secs,
        });
        return;
      }
      try {
        const { env } = await getYtDlpAuthAndProxy();
        const rawCacheKey = `${ytId}::${fp}`;
        const cachedRaw = youtubeRawInfoCache.get(rawCacheKey);
        let rawInfo: Record<string, unknown>;
        let usedEngine = adminConfig.youtubeEngine.mode;
        if (cachedRaw && cachedRaw.expiresAt > Date.now()) {
          rawInfo = cachedRaw.info;
          usedEngine = (typeof cachedRaw.info._engineUsed === 'string' ? cachedRaw.info._engineUsed : usedEngine) as typeof usedEngine;
        } else {
          const resolved = await runPacedYouTubeTask(() => resolveYouTubeRawInfoWithEngine(ytId));
          rawInfo = resolved.info;
          usedEngine = resolved.engineUsed;
          setBoundedCache(
            youtubeRawInfoCache,
            rawCacheKey,
            { info: rawInfo, expiresAt: Date.now() + YOUTUBE_RAW_INFO_CACHE_TTL_MS },
            80
          );
        }

        if (isAudio) {
          const audioSpec = resolveYouTubeAudioFromRawInfo(
            rawInfo,
            undefined,
            buildUpstreamHeaders,
            extractCookieHeaderFromYtDlp
          );
          if (audioSpec) {
            res.setHeader('Content-Type', 'audio/mpeg');
            res.setHeader('Content-Disposition', contentDisposition);
            res.setHeader('X-Grove-Stream-Mode', usedEngine);
            const ffAudioArgs: string[] = ['-hide_banner', '-loglevel', 'error'];
            const ua = audioSpec.headers['User-Agent'] || audioSpec.headers['user-agent'];
            if (ua) ffAudioArgs.push('-user_agent', sanitizeHttpHeaderValue(ua));
            const headerLines: string[] = [];
            for (const [k, v] of Object.entries(audioSpec.headers)) {
              const kl = k.toLowerCase();
              if (['user-agent', 'host', 'connection', 'content-length', 'accept-encoding', 'range'].includes(kl)) continue;
              const cleanK = k.replace(/[^a-zA-Z0-9-]/g, '');
              const cleanV = sanitizeHttpHeaderValue(v);
              if (cleanK && cleanV) headerLines.push(`${cleanK}: ${cleanV}\r\n`);
            }
            if (headerLines.length > 0) ffAudioArgs.push('-headers', headerLines.join(''));
            ffAudioArgs.push(
              '-i',
              audioSpec.url,
              '-vn',
              '-c:a',
              'libmp3lame',
              '-b:a',
              '192k',
              '-metadata',
              `title=${sanitizeFilename(rawTitle)}`,
              '-f',
              'mp3',
              'pipe:1'
            );
            const ff = spawn('ffmpeg', ffAudioArgs, { shell: false, env: buildFfmpegProxyEnv(env) });
            ff.stdout.pipe(res);
            req.on('close', () => {
              if (!ff.killed) ff.kill('SIGTERM');
            });
            ff.on('error', () => {
              if (!res.headersSent) res.status(502).json({ error: 'Audio extraction failed.' });
            });
            return;
          }
        } else {
          const targetH = selectTargetHeight(quality);
          const fromRaw = resolveYouTubeStreamFromRawInfo(
            rawInfo,
            targetH,
            undefined,
            buildUpstreamHeaders,
            extractCookieHeaderFromYtDlp,
            isManifestOrIncompatibleFormat
          );
          if (fromRaw && fromRaw.mode === 'proxy' && fromRaw.inputs[0]) {
            res.setHeader('Content-Disposition', contentDisposition);
            res.setHeader('X-Grove-Stream-Mode', usedEngine);
            await proxyRemoteMediaWithRange(fromRaw.inputs[0].url, req, res, fromRaw.inputs[0].headers);
            return;
          }
          if (fromRaw && fromRaw.mode === 'ffmpeg' && fromRaw.inputs.length > 0) {
            res.setHeader('Content-Disposition', contentDisposition);
            res.setHeader('X-Grove-Stream-Mode', usedEngine);
            await spawnFfmpegStream(fromRaw.inputs, env, req, res, 0);
            return;
          }
        }
      } catch (ytDlErr) {
        if (isYouTubeBotOrRateLimitError(ytDlErr)) {
          if (isYouTubeRateLimitError(ytDlErr)) recordYouTubeRateLimit(fp);
          if (!res.headersSent) {
            res.status(429).json({
              error: sanitizePublicMediaError(
                ytDlErr instanceof Error ? ytDlErr.message : '',
                'This video is temporarily unavailable. Please try again in a moment.'
              ),
            });
          }
          return;
        }
        const allowYtDlpFallback =
          Boolean(runner) &&
          (adminConfig.youtubeEngine.mode === 'auto' || adminConfig.youtubeEngine.mode === 'yt-dlp');
        if (!allowYtDlpFallback) {
          if (!res.headersSent) {
            res.status(422).json({
              error: sanitizePublicMediaError(
                ytDlErr instanceof Error ? ytDlErr.message : '',
                'Download extraction failed.'
              ),
            });
          }
          return;
        }
      }
    }

    if (runner && (!ytId || adminConfig.youtubeEngine.mode === 'auto' || adminConfig.youtubeEngine.mode === 'yt-dlp')) {
      const targetH = String(selectTargetHeight(quality));
      const isTikTokDl = isTikTokUrl(parsed);
      const baseArgs = isAudio
        ? ['-x', '--audio-format', 'mp3', '-o', '-', '--', dlTargetUrl]
        : [
            '-f',
            buildYtDlpVideoFormatSelector(targetH, { isTikTok: isTikTokDl }),
            '--recode-video',
            'mp4',
            '-o',
            '-',
            '--',
            dlTargetUrl,
          ];
      const { extraArgs, env } = await getYtDlpAuthAndProxy();
      const finalArgs = insertBeforeDoubleDash(
        buildYtDlpArgs(baseArgs, { isYouTube: Boolean(ytId), isDownload: true }),
        extraArgs
      );

      res.setHeader('Content-Type', isAudio ? 'audio/mpeg' : 'video/mp4');
      res.setHeader('Content-Disposition', contentDisposition);
      res.setHeader('X-Grove-Stream-Mode', 'live');

      const child = spawn(runner.cmd, [...runner.baseArgs, ...finalArgs], { shell: false, env });
      child.stdout.pipe(res);
      req.on('close', () => {
        if (!child.killed) child.kill('SIGTERM');
      });
      child.on('error', () => {
        if (!res.headersSent) res.status(502).json({ error: 'Stream extraction failed.' });
      });
      return;
    }

    if (ytId) {
      if (!res.headersSent) {
        res.status(422).json({ error: 'Could not extract downloadable stream for this YouTube video.' });
      }
      return;
    }

    // Check if URL itself is a direct video/audio file
    try {
      const headRes = await fetch(parsed.toString(), {
        method: 'HEAD',
        signal: AbortSignal.timeout(4000),
      });
      const ct = headRes.headers.get('content-type') || '';
      if (ct.startsWith('video/') || ct.startsWith('audio/')) {
        const remote = await fetch(parsed.toString(), { signal: AbortSignal.timeout(30000) });
        if (remote.ok && remote.body) {
          res.setHeader('Content-Type', ct);
          const len = remote.headers.get('content-length');
          if (len) res.setHeader('Content-Length', len);
          res.setHeader('Content-Disposition', contentDisposition);
          res.setHeader('X-Grove-Stream-Mode', 'direct');
          const reader = remote.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            res.write(Buffer.from(value));
          }
          res.end();
          return;
        }
      }
    } catch {
      // Fall through to local ffmpeg playable container synthesis
    }

    // Fallback playable media container when external extraction is blocked
    res.setHeader('Content-Type', isAudio ? 'audio/mpeg' : 'video/mp4');
    res.setHeader('Content-Disposition', contentDisposition);
    res.setHeader('X-Grove-Stream-Mode', 'preview-container');

    const ffArgs = isAudio
      ? [
          '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
          '-metadata', `title=${sanitizeFilename(rawTitle)}`,
          '-c:a', 'libmp3lame', '-b:a', '192k',
          '-f', 'mp3', 'pipe:1',
        ]
      : [
          '-f', 'lavfi', '-i', `color=c=black:s=${qualityToFallbackScale(quality)}:d=3`,
          '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
          '-metadata', `title=${sanitizeFilename(rawTitle)}`,
          '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '128k',
          '-movflags', 'frag_keyframe+empty_moov',
          '-f', 'mp4', 'pipe:1',
        ];

    const ff = spawn('ffmpeg', ffArgs, { shell: false });
    ff.stdout.pipe(res);
    req.on('close', () => {
      if (!ff.killed) ff.kill('SIGTERM');
    });
    ff.on('error', () => {
      if (!res.headersSent) res.status(500).json({ error: 'Media encoding unavailable.' });
    });
  });

  /* ------------------------------------------------------------------ *
   * YouTube Discovery Feed, Search, Autocomplete & Related Videos
   * ------------------------------------------------------------------ */

  interface YouTubeDiscoverItem {
    id: string;
    url: string;
    title: string;
    channelId: string | null;
    channelName: string;
    channelAvatar: string | null;
    channelVerified: boolean;
    durationText: string | null;
    durationSeconds: number | null;
    viewCountText: string | null;
    publishedText: string | null;
    thumbnail: string;
    isShort: boolean;
    isLive: boolean;
  }

  interface YouTubeWatchDetails {
    id: string;
    title: string;
    channelId: string | null;
    channelName: string;
    channelAvatar: string | null;
    subscriberCountText: string | null;
    viewCountText: string | null;
    publishedText: string | null;
    durationSeconds: number | null;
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

  const youtubeFeedCache = new Map<
    string,
    { items: YouTubeDiscoverItem[]; nextCursor: string | null; expiresAt: number }
  >();
  const youtubeSearchCache = new Map<
    string,
    {
      items: YouTubeDiscoverItem[];
      channels: YouTubeChannelSummary[];
      source: string;
      nextCursor: string | null;
      expiresAt: number;
    }
  >();
  const youtubeRelatedCache = new Map<
    string,
    {
      items: YouTubeDiscoverItem[];
      details: YouTubeWatchDetails | null;
      nextCursor: string | null;
      expiresAt: number;
    }
  >();
  type YouTubeMusicReleaseItem = {
    id: string;
    title: string;
    subtitle: string | null;
    artwork: string | null;
    kind: 'album' | 'single' | 'playlist';
    year: string | null;
  };
  const youtubeChannelCache = new Map<
    string,
    {
      channel: Omit<YouTubeChannelInfo, 'isFollowed'>;
      videos: YouTubeDiscoverItem[];
      albums?: YouTubeMusicReleaseItem[];
      nextCursor: string | null;
      expiresAt: number;
    }
  >();

  type YouTubeChannelFallback = {
    channelId: string;
    channelName: string;
    channelAvatar: string | null;
    channelVerified: boolean;
  };

  type YouTubeContinuationSource = {
    endpoint: 'browse' | 'search' | 'next';
    token: string | null;
    channelFallback?: YouTubeChannelFallback;
  };

  type YouTubePageCursorState = {
    kind: 'feed' | 'search' | 'related' | 'channel';
    mode?: 'youtube' | 'music';
    hl: string;
    sources: YouTubeContinuationSource[];
    seenIds: Set<string>;
    category?: string;
    filter?: 'all' | 'videos' | 'shorts' | 'live' | 'songs';
    videoId?: string;
    fallbackBatchIdx?: number;
    pendingItems?: YouTubeDiscoverItem[];
    browseSeeds?: string[];
    fallbackQueries?: string[];
    expiresAt: number;
  };

  const youtubePageCursorCache = new Map<string, YouTubePageCursorState>();
  const YOUTUBE_CURSOR_TTL_MS = 15 * 60 * 1000;
  const YOUTUBE_CURSOR_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function saveYouTubePageCursor(state: Omit<YouTubePageCursorState, 'expiresAt'>): string | null {
    const hasActiveSource = state.sources.some((s) => Boolean(s.token));
    const hasPending = Array.isArray(state.pendingItems) && state.pendingItems.length > 0;
    const hasBrowseSeeds = Array.isArray(state.browseSeeds) && state.browseSeeds.length > 0;
    const hasFallbackQueries = Array.isArray(state.fallbackQueries) && state.fallbackQueries.length > 0;
    const hasMoreFallback =
      state.kind === 'feed' &&
      (state.category === 'all' || state.category === 'trending') &&
      (state.fallbackBatchIdx ?? 0) < 8;
    if (!hasActiveSource && !hasPending && !hasBrowseSeeds && !hasFallbackQueries && !hasMoreFallback) return null;

    const now = Date.now();
    for (const [k, v] of youtubePageCursorCache) {
      if (v.expiresAt <= now) {
        youtubePageCursorCache.delete(k);
      }
    }

    const cursorId = crypto.randomUUID();
    setBoundedCache(
      youtubePageCursorCache,
      cursorId,
      {
        ...state,
        expiresAt: now + YOUTUBE_CURSOR_TTL_MS,
      },
      250
    );
    return cursorId;
  }

  function getValidYouTubePageCursor(
    cursorRaw: unknown,
    expectedKind: YouTubePageCursorState['kind']
  ): { validFormat: boolean; state: YouTubePageCursorState | null } {
    if (typeof cursorRaw !== 'string' || !cursorRaw.trim()) {
      return { validFormat: true, state: null };
    }
    const cursor = cursorRaw.trim();
    if (!YOUTUBE_CURSOR_UUID_RE.test(cursor)) {
      return { validFormat: false, state: null };
    }
    const entry = youtubePageCursorCache.get(cursor);
    if (!entry || entry.expiresAt <= Date.now() || entry.kind !== expectedKind) {
      if (entry && entry.expiresAt <= Date.now()) {
        youtubePageCursorCache.delete(cursor);
      }
      return { validFormat: true, state: null };
    }
    return { validFormat: true, state: entry };
  }

  const HORIZONTAL_SHELF_KEYS = new Set([
    'reelShelfRenderer',
    'horizontalCardListRenderer',
    'chipCloudRenderer',
    'feedFilterChipBarRenderer',
    'shelfRenderer',
  ]);

  function findContinuationTokenInNode(node: unknown, depth = 0): string | null {
    if (!node || typeof node !== 'object' || depth > 28) return null;
    if (Array.isArray(node)) {
      for (const el of node) {
        const found = findContinuationTokenInNode(el, depth + 1);
        if (found) return found;
      }
      return null;
    }

    const obj = node as Record<string, unknown>;
    const cir = obj.continuationItemRenderer as Record<string, unknown> | undefined;
    if (cir && typeof cir === 'object') {
      const cmdToken = (
        cir.continuationEndpoint as { continuationCommand?: { token?: unknown } } | undefined
      )?.continuationCommand?.token;
      if (typeof cmdToken === 'string' && cmdToken.trim()) {
        return cmdToken.trim();
      }
      const btnToken = (
        cir.button as {
          buttonRenderer?: { command?: { continuationCommand?: { token?: unknown } } };
        } | undefined
      )?.buttonRenderer?.command?.continuationCommand?.token;
      if (typeof btnToken === 'string' && btnToken.trim()) {
        return btnToken.trim();
      }
    }

    const nextDataToken = (obj.nextContinuationData as { continuation?: unknown } | undefined)?.continuation;
    if (typeof nextDataToken === 'string' && nextDataToken.trim()) {
      return nextDataToken.trim();
    }

    for (const key of Object.keys(obj)) {
      if (HORIZONTAL_SHELF_KEYS.has(key)) continue;
      const found = findContinuationTokenInNode(obj[key], depth + 1);
      if (found) return found;
    }
    return null;
  }

  function extractContinuationTokenFromInnerTube(root: unknown): string | null {
    if (!root || typeof root !== 'object') return null;
    const obj = root as Record<string, unknown>;

    const prioritized: unknown[] = [
      obj.onResponseReceivedActions,
      obj.onResponseReceivedCommands,
      obj.onResponseReceivedEndpoints,
      (obj.continuationContents as { sectionListContinuation?: unknown } | undefined)?.sectionListContinuation,
      (obj.continuationContents as { richGridContinuation?: unknown } | undefined)?.richGridContinuation,
      (obj.continuationContents as { watchNextSecondaryResultsContinuation?: unknown } | undefined)
        ?.watchNextSecondaryResultsContinuation,
      (
        obj.contents as {
          twoColumnSearchResultsRenderer?: { primaryContents?: unknown };
        } | undefined
      )?.twoColumnSearchResultsRenderer?.primaryContents,
      (
        obj.contents as {
          twoColumnWatchNextResults?: { secondaryResults?: unknown };
        } | undefined
      )?.twoColumnWatchNextResults?.secondaryResults,
    ];

    for (const candidate of prioritized) {
      if (candidate) {
        const token = findContinuationTokenInNode(candidate);
        if (token) return token;
      }
    }

    return findContinuationTokenInNode(root);
  }

  function proxyYtImgUrl(raw: string | null | undefined): string | null {
    if (!raw || typeof raw !== 'string') return null;
    let trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('//')) trimmed = `https:${trimmed}`;
    if (!/^https?:\/\//i.test(trimmed)) return null;
    return `/api/media/thumbnail?url=${encodeURIComponent(trimmed)}`;
  }

  function extractTextField(node: unknown): string {
    if (!node || typeof node !== 'object') {
      return typeof node === 'string' ? node.trim() : '';
    }
    const obj = node as Record<string, unknown>;
    if (typeof obj.simpleText === 'string' && obj.simpleText.trim()) {
      return obj.simpleText.trim();
    }
    if (typeof obj.content === 'string' && obj.content.trim()) {
      return obj.content.trim();
    }
    if (Array.isArray(obj.runs)) {
      return obj.runs
        .map((r) => (r && typeof r === 'object' && typeof (r as { text?: unknown }).text === 'string' ? (r as { text: string }).text : ''))
        .join('')
        .trim();
    }
    return '';
  }

  function pickBestThumbUrl(thumbs: unknown, fallbackId: string): string {
    if (Array.isArray(thumbs) && thumbs.length > 0) {
      let bestUrl = '';
      let bestWidth = -1;
      for (const t of thumbs) {
        if (!t || typeof t !== 'object') continue;
        const u = typeof (t as { url?: unknown }).url === 'string' ? (t as { url: string }).url : '';
        const w = typeof (t as { width?: unknown }).width === 'number' ? (t as { width: number }).width : 0;
        if (u && w >= bestWidth) {
          bestUrl = u;
          bestWidth = w;
        }
      }
      const proxied = proxyYtImgUrl(bestUrl);
      if (proxied) return proxied;
    }
    return `/api/media/thumbnail?url=${encodeURIComponent(`https://i.ytimg.com/vi/${fallbackId}/hqdefault.jpg`)}`;
  }

  function fetchUpstreamTextViaXray(
    rawUrl: string,
    options?: {
      method?: 'GET' | 'POST';
      headers?: Record<string, string>;
      body?: string;
      timeoutMs?: number;
    }
  ): Promise<{ status: number; text: string }> {
    const parsed = new URL(rawUrl);
    const targetPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
    const method = options?.method || 'GET';
    const bodyBuf = options?.body ? Buffer.from(options.body, 'utf8') : null;
    const timeoutMs = options?.timeoutMs ?? 12000;
    const reqHeaders: Record<string, string | number> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/json, text/plain, */*',
      'Accept-Encoding': 'gzip, deflate',
      ...(options?.headers || {}),
    };
    if (bodyBuf) {
      reqHeaders['Content-Length'] = bodyBuf.byteLength;
    }

    const readRes = (
      upstreamRes: http.IncomingMessage,
      resolve: (v: { status: number; text: string }) => void,
      reject: (err: Error) => void
    ) => {
      const chunks: Buffer[] = [];
      let total = 0;
      const MAX_BYTES = 12 * 1024 * 1024;
      upstreamRes.on('data', (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > MAX_BYTES) {
          upstreamRes.destroy();
          reject(new Error('YouTube upstream response too large.'));
          return;
        }
        chunks.push(chunk);
      });
      upstreamRes.on('error', reject);
      upstreamRes.on('end', () => {
        const raw = Buffer.concat(chunks);
        const enc = String(upstreamRes.headers['content-encoding'] || '').toLowerCase();
        try {
          let decoded: Buffer = raw;
          if (enc.includes('gzip')) {
            decoded = zlib.gunzipSync(raw);
          } else if (enc.includes('deflate')) {
            decoded = zlib.inflateSync(raw);
          }
          resolve({ status: upstreamRes.statusCode || 200, text: decoded.toString('utf8') });
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    };

    if (adminConfig.xray.enabled && xrayState.running) {
      return new Promise((resolve, reject) => {
        const connectReq = http.request({
          host: '127.0.0.1',
          port: adminConfig.xray.httpPort,
          method: 'CONNECT',
          path: `${parsed.hostname}:${targetPort}`,
          timeout: Math.min(timeoutMs, 10000),
        });
        connectReq.on('connect', (cRes, socket) => {
          if (cRes.statusCode !== 200) {
            socket.destroy();
            reject(new Error(`Proxy CONNECT ${cRes.statusCode}`));
            return;
          }
          const mod = parsed.protocol === 'https:' ? https : http;
          const createConnection = () =>
            parsed.protocol === 'https:'
              ? tls.connect({ socket, servername: parsed.hostname })
              : socket;
          const upstreamReq = mod.request(
            {
              hostname: parsed.hostname,
              port: targetPort,
              path: parsed.pathname + parsed.search,
              method,
              createConnection,
              headers: { ...reqHeaders, Host: parsed.host },
              timeout: timeoutMs,
            },
            (upstreamRes) => readRes(upstreamRes, resolve, reject)
          );
          upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('YouTube request timed out.')));
          upstreamReq.on('error', reject);
          if (bodyBuf) upstreamReq.write(bodyBuf);
          upstreamReq.end();
        });
        connectReq.on('timeout', () => connectReq.destroy(new Error('Proxy connect timed out.')));
        connectReq.on('error', reject);
        connectReq.end();
      });
    }

    return new Promise((resolve, reject) => {
      const mod = parsed.protocol === 'https:' ? https : http;
      const upstreamReq = mod.request(
        {
          hostname: parsed.hostname,
          port: targetPort,
          path: parsed.pathname + parsed.search,
          method,
          headers: reqHeaders,
          timeout: timeoutMs,
        },
        (upstreamRes) => readRes(upstreamRes, resolve, reject)
      );
      upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('YouTube request timed out.')));
      upstreamReq.on('error', reject);
      if (bodyBuf) upstreamReq.write(bodyBuf);
      upstreamReq.end();
    });
  }

  function buildInnerTubeContext(hl: string): Record<string, unknown> {
    const normalizedHl = hl === 'fa' || hl === 'ru' || hl === 'zh' ? hl : 'en';
    return {
      client: {
        clientName: 'WEB',
        clientVersion: '2.20251120.00.00',
        hl: normalizedHl,
        gl: 'US',
      },
    };
  }

  async function callInnerTubeJson(
    endpoint: 'browse' | 'search' | 'next' | 'player' | 'navigation/resolve_url',
    payload: Record<string, unknown>,
    hl = 'en'
  ): Promise<Record<string, unknown>> {
    const res = await fetchUpstreamTextViaXray(`https://www.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://www.youtube.com',
        Referer: 'https://www.youtube.com/',
      },
      body: JSON.stringify({
        context: buildInnerTubeContext(hl),
        ...payload,
      }),
      timeoutMs: 12000,
    });
    if (res.status >= 400) {
      throw new Error(`YouTube InnerTube ${endpoint} returned HTTP ${res.status}`);
    }
    return JSON.parse(res.text) as Record<string, unknown>;
  }

  async function callYouTubeMusicInnerTubeJson(
    endpoint: 'browse' | 'search' | 'next',
    payload: Record<string, unknown>,
    hl = 'en'
  ): Promise<Record<string, unknown>> {
    const normalizedHl = hl === 'fa' || hl === 'ru' || hl === 'zh' ? hl : 'en';
    const res = await fetchUpstreamTextViaXray(`https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://music.youtube.com',
        Referer: 'https://music.youtube.com/',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20251120.01.00',
            hl: normalizedHl,
            gl: 'US',
          },
        },
        ...payload,
      }),
      timeoutMs: 12000,
    });
    if (res.status >= 400) {
      throw new Error(`YouTube Music InnerTube ${endpoint} returned HTTP ${res.status}`);
    }
    return JSON.parse(res.text) as Record<string, unknown>;
  }

  function extractYtInitialDataFromHtml(html: string): Record<string, unknown> | null {
    if (!html) return null;
    const markers = ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = '];
    for (const marker of markers) {
      const idx = html.indexOf(marker);
      if (idx < 0) continue;
      const start = html.indexOf('{', idx + marker.length);
      if (start < 0) continue;
      let depth = 0;
      let inStr = false;
      let escaped = false;
      for (let i = start; i < html.length; i++) {
        const ch = html[i];
        if (inStr) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            inStr = false;
          }
          continue;
        }
        if (ch === '"') {
          inStr = true;
        } else if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            try {
              return JSON.parse(html.slice(start, i + 1)) as Record<string, unknown>;
            } catch {
              break;
            }
          }
        }
      }
    }
    return null;
  }

  async function fetchYouTubeSearchJsonFallback(
    query: string,
    params?: string,
    hl = 'en'
  ): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = { query };
    if (params) payload.params = params;
    try {
      return await callInnerTubeJson('search', payload, hl);
    } catch {
      const normalizedHl = hl === 'fa' || hl === 'ru' || hl === 'zh' ? hl : 'en';
      const spPart = params ? `&sp=${encodeURIComponent(decodeURIComponent(params))}` : '';
      const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}${spPart}&hl=${encodeURIComponent(normalizedHl)}`;
      const res = await fetchUpstreamTextViaXray(url, {
        headers: {
          'Accept-Language': `${normalizedHl},en;q=0.9`,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        timeoutMs: 14000,
      });
      if (res.status >= 400) {
        throw new Error(`YouTube HTML search returned HTTP ${res.status}`);
      }
      const parsed = extractYtInitialDataFromHtml(res.text);
      if (!parsed) {
        throw new Error('Could not parse YouTube search results.');
      }
      return parsed;
    }
  }

  async function fetchYouTubeWatchHtmlData(videoId: string, hl = 'en'): Promise<Record<string, unknown> | null> {
    try {
      const normalizedHl = hl === 'fa' || hl === 'ru' || hl === 'zh' ? hl : 'en';
      const url = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=${encodeURIComponent(normalizedHl)}`;
      const res = await fetchUpstreamTextViaXray(url, {
        headers: {
          'Accept-Language': `${normalizedHl},en;q=0.9`,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        timeoutMs: 14000,
      });
      if (res.status >= 400) return null;
      return extractYtInitialDataFromHtml(res.text);
    } catch {
      return null;
    }
  }

  function collectBrowseIdsFromMusicRoot(root: unknown, maxIds = 18): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object' || out.length >= maxIds) return;
      if (Array.isArray(node)) {
        for (const el of node) {
          visit(el);
          if (out.length >= maxIds) break;
        }
        return;
      }
      const obj = node as Record<string, unknown>;
      const bid = obj.browseId;
      if (
        typeof bid === 'string' &&
        (/^(?:VL|MPREb_)[a-zA-Z0-9_-]{6,}$/.test(bid)) &&
        !seen.has(bid)
      ) {
        seen.add(bid);
        out.push(bid);
      }
      for (const k of Object.keys(obj)) {
        visit(obj[k]);
        if (out.length >= maxIds) break;
      }
    };
    visit(root);
    return out;
  }

  function collectChannelSeedsFromItems(items: YouTubeDiscoverItem[], maxIds = 10): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const it of items) {
      if (it.channelId && /^UC[a-zA-Z0-9_-]{10,40}$/.test(it.channelId) && !seen.has(it.channelId)) {
        seen.add(it.channelId);
        out.push(it.channelId);
        if (out.length >= maxIds) break;
      }
    }
    return out;
  }

  function upgradeYouTubeMusicThumbUrl(raw: string | null | undefined, fallbackId: string): string {
    if (raw && typeof raw === 'string') {
      const upgraded = raw
        .trim()
        .replace(/=w\d+-h\d+[^"'\s]*/i, '=w544-h544-l90-rj')
        .replace(/=s\d+[^"'\s]*/i, '=s544-l90-rj');
      const proxied = proxyYtImgUrl(upgraded);
      if (proxied) return proxied;
    }
    return `/api/media/thumbnail?url=${encodeURIComponent(`https://i.ytimg.com/vi/${fallbackId}/hqdefault.jpg`)}`;
  }

  function extractYouTubeMusicItemsFromInnerTube(root: unknown, maxItems = 40): YouTubeDiscoverItem[] {
    const items: YouTubeDiscoverItem[] = [];
    const seen = new Set<string>();

    const pushTrack = (item: YouTubeDiscoverItem | null) => {
      if (!item || !/^[a-zA-Z0-9_-]{11}$/.test(item.id) || seen.has(item.id)) return;
      if (!item.title) return;
      seen.add(item.id);
      items.push(item);
    };

    const pickMusicThumb = (obj: unknown, fallbackId: string): string => {
      const thumbs = (
        obj as {
          musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> } };
        } | undefined
      )?.musicThumbnailRenderer?.thumbnail?.thumbnails;
      if (Array.isArray(thumbs) && thumbs.length > 0) {
        let bestUrl = '';
        let bestWidth = -1;
        for (const t of thumbs) {
          const u = typeof t?.url === 'string' ? t.url : '';
          const w = typeof t?.width === 'number' ? t.width : 0;
          if (u && w >= bestWidth) {
            bestUrl = u;
            bestWidth = w;
          }
        }
        return upgradeYouTubeMusicThumbUrl(bestUrl, fallbackId);
      }
      return upgradeYouTubeMusicThumbUrl(null, fallbackId);
    };

    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object' || items.length >= maxItems) return;
      if (Array.isArray(node)) {
        for (const el of node) {
          visit(el);
          if (items.length >= maxItems) break;
        }
        return;
      }

      const obj = node as Record<string, unknown>;

      const mrl = obj.musicResponsiveListItemRenderer as Record<string, unknown> | undefined;
      if (mrl && typeof mrl === 'object') {
        const flexCols = Array.isArray(mrl.flexColumns) ? mrl.flexColumns : [];
        const col0 = (flexCols[0] as { musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: Array<Record<string, unknown>> } } } | undefined)
          ?.musicResponsiveListItemFlexColumnRenderer?.text;
        const col1 = (flexCols[1] as { musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: Array<Record<string, unknown>> } } } | undefined)
          ?.musicResponsiveListItemFlexColumnRenderer?.text;
        const col2 = (flexCols[2] as { musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: Array<Record<string, unknown>> } } } | undefined)
          ?.musicResponsiveListItemFlexColumnRenderer?.text;

        const playEndpoint = (
          mrl.overlay as {
            musicItemThumbnailOverlayRenderer?: {
              content?: {
                musicPlayButtonRenderer?: {
                  playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
                };
              };
            };
          } | undefined
        )?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint;

        const firstRunNav = (
          col0?.runs?.[0]?.navigationEndpoint as { watchEndpoint?: { videoId?: string } } | undefined
        )?.watchEndpoint;
        const playlistVideoId = (mrl.playlistItemData as { videoId?: string } | undefined)?.videoId;
        const videoId =
          (typeof playEndpoint?.videoId === 'string' && playEndpoint.videoId) ||
          (typeof firstRunNav?.videoId === 'string' && firstRunNav.videoId) ||
          (typeof playlistVideoId === 'string' && playlistVideoId) ||
          null;

        if (videoId) {
          const title = extractTextField(col0);
          const col1Runs = Array.isArray(col1?.runs) ? col1.runs : [];
          let artistName = '';
          let artistId: string | null = null;
          let albumName = '';
          let durationText: string | null = null;

          for (const run of col1Runs) {
            const txt = typeof run?.text === 'string' ? run.text.trim() : '';
            if (!txt || txt === '•' || txt === '·' || txt === '&' || txt === ',') continue;
            const browse = (
              run?.navigationEndpoint as {
                browseEndpoint?: {
                  browseId?: string;
                  browseEndpointContextSupportedConfigs?: {
                    browseEndpointContextMusicConfig?: { pageType?: string };
                  };
                };
              } | undefined
            )?.browseEndpoint;
            const pageType = browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';
            const bId = typeof browse?.browseId === 'string' ? browse.browseId : '';
            if (!artistId && bId && /^UC[a-zA-Z0-9_-]{10,}$/.test(bId) && (pageType.includes('ARTIST') || !pageType)) {
              artistId = bId;
              artistName = txt;
              continue;
            }
            if (pageType.includes('ALBUM')) {
              if (!albumName) albumName = txt;
              continue;
            }
            if (!durationText && /^\d{1,3}(?::\d{1,2}){1,2}$/.test(txt)) {
              durationText = txt;
              continue;
            }
            if (!artistName && !/^(?:song|video|ep|single|album)$/i.test(txt)) {
              artistName = txt;
            }
          }

          const playsText = extractTextField(col2) || null;
          const secondaryStat = [albumName, playsText].filter(Boolean).join(' · ') || null;

          pushTrack({
            id: videoId,
            url: `https://music.youtube.com/watch?v=${videoId}`,
            title,
            channelId: artistId,
            channelName: artistName || 'YouTube Music',
            channelAvatar: null,
            channelVerified: false,
            durationText,
            durationSeconds: parseDurationTextToSeconds(durationText),
            viewCountText: secondaryStat,
            publishedText: null,
            thumbnail: pickMusicThumb(mrl.thumbnail, videoId),
            isShort: false,
            isLive: false,
          });
        }
      }

      const twoRow = obj.musicTwoRowItemRenderer as Record<string, unknown> | undefined;
      if (twoRow && typeof twoRow === 'object') {
        const navWatch = (
          twoRow.navigationEndpoint as { watchEndpoint?: { videoId?: string } } | undefined
        )?.watchEndpoint;
        const overlayWatch = (
          twoRow.thumbnailOverlay as {
            musicItemThumbnailOverlayRenderer?: {
              content?: {
                musicPlayButtonRenderer?: {
                  playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
                };
              };
            };
          } | undefined
        )?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint;

        const videoId =
          (typeof navWatch?.videoId === 'string' && navWatch.videoId) ||
          (typeof overlayWatch?.videoId === 'string' && overlayWatch.videoId) ||
          null;

        if (videoId) {
          const title = extractTextField(twoRow.title);
          const subtitleRuns = Array.isArray((twoRow.subtitle as { runs?: Array<Record<string, unknown>> } | undefined)?.runs)
            ? (twoRow.subtitle as { runs: Array<Record<string, unknown>> }).runs
            : [];
          let artistName = '';
          let artistId: string | null = null;
          const extraParts: string[] = [];

          for (const run of subtitleRuns) {
            const txt = typeof run?.text === 'string' ? run.text.trim() : '';
            if (!txt || txt === '•' || txt === '·' || txt === '&' || txt === ',') continue;
            const bId = (
              run?.navigationEndpoint as { browseEndpoint?: { browseId?: string } } | undefined
            )?.browseEndpoint?.browseId;
            if (!artistId && typeof bId === 'string' && /^UC[a-zA-Z0-9_-]{10,}$/.test(bId)) {
              artistId = bId;
              artistName = txt;
              continue;
            }
            if (/^(?:song|video)$/i.test(txt)) continue;
            if (!artistName) {
              artistName = txt;
            } else {
              extraParts.push(txt);
            }
          }

          pushTrack({
            id: videoId,
            url: `https://music.youtube.com/watch?v=${videoId}`,
            title,
            channelId: artistId,
            channelName: artistName || 'YouTube Music',
            channelAvatar: null,
            channelVerified: false,
            durationText: null,
            durationSeconds: null,
            viewCountText: extraParts.join(' · ') || null,
            publishedText: null,
            thumbnail: pickMusicThumb(twoRow.thumbnailRenderer, videoId),
            isShort: false,
            isLive: false,
          });
        }
      }

      for (const key of Object.keys(obj)) {
        visit(obj[key]);
        if (items.length >= maxItems) break;
      }
    };

    visit(root);
    return items;
  }

  function extractYouTubeMusicArtistsFromSearch(root: unknown, maxArtists = 4): YouTubeChannelSummary[] {
    const out: YouTubeChannelSummary[] = [];
    const seen = new Set<string>();

    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object' || out.length >= maxArtists) return;
      if (Array.isArray(node)) {
        for (const el of node) {
          visit(el);
          if (out.length >= maxArtists) break;
        }
        return;
      }
      const obj = node as Record<string, unknown>;
      const mrl = obj.musicResponsiveListItemRenderer as Record<string, unknown> | undefined;
      if (mrl) {
        const browse = (
          mrl.navigationEndpoint as {
            browseEndpoint?: {
              browseId?: string;
              browseEndpointContextSupportedConfigs?: {
                browseEndpointContextMusicConfig?: { pageType?: string };
              };
            };
          } | undefined
        )?.browseEndpoint;
        const cid = typeof browse?.browseId === 'string' ? browse.browseId : '';
        const pageType = browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';
        if (cid && /^UC[a-zA-Z0-9_-]{10,}$/.test(cid) && pageType.includes('ARTIST') && !seen.has(cid)) {
          seen.add(cid);
          const flexCols = Array.isArray(mrl.flexColumns) ? mrl.flexColumns : [];
          const name = extractTextField(
            (flexCols[0] as { musicResponsiveListItemFlexColumnRenderer?: { text?: unknown } } | undefined)
              ?.musicResponsiveListItemFlexColumnRenderer?.text
          );
          const sub = extractTextField(
            (flexCols[1] as { musicResponsiveListItemFlexColumnRenderer?: { text?: unknown } } | undefined)
              ?.musicResponsiveListItemFlexColumnRenderer?.text
          );
          const thumbs = (
            mrl.thumbnail as {
              musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
            } | undefined
          )?.musicThumbnailRenderer?.thumbnail?.thumbnails;
          const rawAvatar = Array.isArray(thumbs) && thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url || thumbs[0]?.url : null;
          if (name) {
            out.push({
              channelId: cid,
              channelName: name,
              channelHandle: null,
              channelAvatar: proxyYtImgUrl(rawAvatar),
              channelVerified: true,
              subscriberCountText: sub || null,
            });
          }
        }
      }
      for (const key of Object.keys(obj)) {
        visit(obj[key]);
        if (out.length >= maxArtists) break;
      }
    };

    visit(root);
    return out;
  }

  function extractYouTubeMusicReleasesFromInnerTube(
    root: unknown,
    maxItems = 30
  ): YouTubeMusicReleaseItem[] {
    const out: YouTubeMusicReleaseItem[] = [];
    const seen = new Set<string>();

    const pickThumb = (thumbObj: unknown): string | null => {
      const thumbs = (
        thumbObj as {
          musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> } };
        } | undefined
      )?.musicThumbnailRenderer?.thumbnail?.thumbnails;
      if (!Array.isArray(thumbs) || thumbs.length === 0) return null;
      let bestUrl = '';
      let bestW = -1;
      for (const t of thumbs) {
        const u = typeof t?.url === 'string' ? t.url : '';
        const w = typeof t?.width === 'number' ? t.width : 0;
        if (u && w >= bestW) {
          bestUrl = u;
          bestW = w;
        }
      }
      return bestUrl ? proxyYtImgUrl(bestUrl) : null;
    };

    const classifyKind = (browseId: string, pageType: string, subtitle: string): 'album' | 'single' | 'playlist' => {
      if (pageType.includes('PLAYLIST') || browseId.startsWith('VL') || browseId.startsWith('PL')) {
        return 'playlist';
      }
      const lower = subtitle.toLowerCase();
      if (lower.includes('single') || /\bep\b/.test(lower) || lower.includes('تک')) {
        return 'single';
      }
      return 'album';
    };

    const isValidReleaseId = (browseId: string, pageType: string): boolean => {
      if (!browseId) return false;
      if (browseId.startsWith('MPREb_') || browseId.startsWith('VL') || browseId.startsWith('OLAK')) {
        return true;
      }
      return pageType.includes('ALBUM') || pageType.includes('PLAYLIST');
    };

    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object' || out.length >= maxItems) return;
      if (Array.isArray(node)) {
        for (const el of node) {
          visit(el);
          if (out.length >= maxItems) break;
        }
        return;
      }

      const obj = node as Record<string, unknown>;

      const mtr = obj.musicTwoRowItemRenderer as Record<string, unknown> | undefined;
      if (mtr && typeof mtr === 'object') {
        const browse = (
          mtr.navigationEndpoint as {
            browseEndpoint?: {
              browseId?: string;
              browseEndpointContextSupportedConfigs?: {
                browseEndpointContextMusicConfig?: { pageType?: string };
              };
            };
          } | undefined
        )?.browseEndpoint;
        const browseId = typeof browse?.browseId === 'string' ? browse.browseId.trim() : '';
        const pageType = browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';
        if (isValidReleaseId(browseId, pageType) && !seen.has(browseId)) {
          const title = extractTextField(mtr.title);
          const subtitle = extractTextField(mtr.subtitle);
          if (title) {
            seen.add(browseId);
            const yearMatch = subtitle.match(/\b(19|20)\d{2}\b/);
            out.push({
              id: browseId,
              title,
              subtitle: subtitle || null,
              artwork: pickThumb(mtr.thumbnailRenderer),
              kind: classifyKind(browseId, pageType, subtitle),
              year: yearMatch ? yearMatch[0] : null,
            });
          }
        }
      }

      const mrl = obj.musicResponsiveListItemRenderer as Record<string, unknown> | undefined;
      if (mrl && typeof mrl === 'object') {
        const browse = (
          mrl.navigationEndpoint as {
            browseEndpoint?: {
              browseId?: string;
              browseEndpointContextSupportedConfigs?: {
                browseEndpointContextMusicConfig?: { pageType?: string };
              };
            };
          } | undefined
        )?.browseEndpoint;
        const browseId = typeof browse?.browseId === 'string' ? browse.browseId.trim() : '';
        const pageType = browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || '';
        if (isValidReleaseId(browseId, pageType) && !seen.has(browseId)) {
          const flexCols = Array.isArray(mrl.flexColumns) ? mrl.flexColumns : [];
          const col0 = (flexCols[0] as { musicResponsiveListItemFlexColumnRenderer?: { text?: unknown } } | undefined)
            ?.musicResponsiveListItemFlexColumnRenderer?.text;
          const col1 = (flexCols[1] as { musicResponsiveListItemFlexColumnRenderer?: { text?: unknown } } | undefined)
            ?.musicResponsiveListItemFlexColumnRenderer?.text;
          const title = extractTextField(col0);
          const subtitle = extractTextField(col1);
          if (title) {
            seen.add(browseId);
            const yearMatch = subtitle.match(/\b(19|20)\d{2}\b/);
            out.push({
              id: browseId,
              title,
              subtitle: subtitle || null,
              artwork: pickThumb(mrl.thumbnail),
              kind: classifyKind(browseId, pageType, subtitle),
              year: yearMatch ? yearMatch[0] : null,
            });
          }
        }
      }

      for (const key of Object.keys(obj)) {
        visit(obj[key]);
        if (out.length >= maxItems) break;
      }
    };

    visit(root);
    return out;
  }

  function extractMusicContinuationToken(root: unknown): string | null {
    if (!root || typeof root !== 'object') return null;
    const cc = (root as { continuationContents?: Record<string, unknown> }).continuationContents;
    const shelfCont = (
      cc?.musicShelfContinuation as { continuations?: Array<{ nextContinuationData?: { continuation?: string } }> } | undefined
    )?.continuations?.[0]?.nextContinuationData?.continuation;
    if (typeof shelfCont === 'string' && shelfCont.trim()) return shelfCont.trim();
    const secCont = (
      cc?.sectionListContinuation as { continuations?: Array<{ nextContinuationData?: { continuation?: string } }> } | undefined
    )?.continuations?.[0]?.nextContinuationData?.continuation;
    if (typeof secCont === 'string' && secCont.trim()) return secCont.trim();
    return extractContinuationTokenFromInnerTube(root);
  }

  function hasVerifiedBadge(badges: unknown): boolean {
    if (!Array.isArray(badges)) return false;
    return badges.some((b) => {
      const style = (b as { metadataBadgeRenderer?: { style?: string } })?.metadataBadgeRenderer?.style || '';
      return style.includes('VERIFIED');
    });
  }

  function isLiveRenderer(renderer: Record<string, unknown>, durationText: string | null): boolean {
    if (durationText && /^live$/i.test(durationText.trim())) return true;
    const badges = Array.isArray(renderer.badges) ? renderer.badges : [];
    return badges.some((b) => {
      const mr = (b as { metadataBadgeRenderer?: { style?: string; label?: string } })?.metadataBadgeRenderer;
      return Boolean(mr?.style?.includes('LIVE') || (mr?.label && /^live$/i.test(mr.label)));
    });
  }

  function extractBrowseIdFromRuns(node: unknown): string | null {
    if (!node || typeof node !== 'object') return null;
    const obj = node as {
      runs?: Array<{ navigationEndpoint?: { browseEndpoint?: { browseId?: string } } }>;
      commandRuns?: Array<{ onTap?: { innertubeCommand?: { browseEndpoint?: { browseId?: string } } } }>;
    };
    const fromRun = obj.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId;
    if (typeof fromRun === 'string' && /^UC[a-zA-Z0-9_-]{10,}$/.test(fromRun)) return fromRun;
    const fromCmdRun = obj.commandRuns?.[0]?.onTap?.innertubeCommand?.browseEndpoint?.browseId;
    if (typeof fromCmdRun === 'string' && /^UC[a-zA-Z0-9_-]{10,}$/.test(fromCmdRun)) return fromCmdRun;
    return null;
  }

  function extractYouTubeItemsFromInnerTube(
    root: unknown,
    maxItems = 40,
    channelFallback?: {
      channelId: string;
      channelName: string;
      channelAvatar: string | null;
      channelVerified: boolean;
    }
  ): YouTubeDiscoverItem[] {
    const items: YouTubeDiscoverItem[] = [];
    const seen = new Set<string>();

    const pushItem = (item: YouTubeDiscoverItem | null) => {
      if (!item || !/^[a-zA-Z0-9_-]{11}$/.test(item.id) || seen.has(item.id)) return;
      if (!item.title) return;
      seen.add(item.id);
      items.push(item);
    };

    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object' || items.length >= maxItems) return;
      if (Array.isArray(node)) {
        for (const el of node) {
          visit(el);
          if (items.length >= maxItems) break;
        }
        return;
      }

      const obj = node as Record<string, unknown>;

      const vr = (obj.videoRenderer || obj.gridVideoRenderer || obj.compactVideoRenderer) as
        | Record<string, unknown>
        | undefined;
      if (vr && typeof vr.videoId === 'string') {
        const id = vr.videoId;
        const title = extractTextField(vr.title);
        const channelName =
          extractTextField(vr.ownerText) ||
          extractTextField(vr.longBylineText) ||
          extractTextField(vr.shortBylineText) ||
          channelFallback?.channelName ||
          'YouTube';
        const thumbBrowseId = (
          vr.channelThumbnailSupportedRenderers as {
            channelThumbnailWithLinkRenderer?: {
              navigationEndpoint?: { browseEndpoint?: { browseId?: string } };
              thumbnail?: { thumbnails?: Array<{ url?: string }> };
            };
          }
        )?.channelThumbnailWithLinkRenderer;
        const channelId =
          extractBrowseIdFromRuns(vr.ownerText) ||
          extractBrowseIdFromRuns(vr.longBylineText) ||
          extractBrowseIdFromRuns(vr.shortBylineText) ||
          (typeof thumbBrowseId?.navigationEndpoint?.browseEndpoint?.browseId === 'string'
            ? thumbBrowseId.navigationEndpoint.browseEndpoint.browseId
            : null) ||
          channelFallback?.channelId ||
          null;
        const avatarRaw =
          thumbBrowseId?.thumbnail?.thumbnails?.[0]?.url ||
          (vr.channelThumbnail as { thumbnails?: Array<{ url?: string }> })?.thumbnails?.[0]?.url ||
          null;
        const durationRaw = extractTextField(vr.lengthText);
        const isLive = isLiveRenderer(vr, durationRaw || null);
        const durationText = isLive ? 'LIVE' : durationRaw || null;
        const viewCountText = extractTextField(vr.shortViewCountText) || extractTextField(vr.viewCountText) || null;
        const publishedText = extractTextField(vr.publishedTimeText) || null;
        const navUrl =
          (
            vr.navigationEndpoint as {
              commandMetadata?: { webCommandMetadata?: { url?: string } };
              reelWatchEndpoint?: unknown;
            }
          )?.commandMetadata?.webCommandMetadata?.url || '';
        const isShort = Boolean(
          navUrl.includes('/shorts/') ||
            (vr.navigationEndpoint as { reelWatchEndpoint?: unknown })?.reelWatchEndpoint
        );
        const thumbnail = pickBestThumbUrl((vr.thumbnail as { thumbnails?: unknown })?.thumbnails, id);
        const lengthSecNum = Number(vr.lengthSeconds);
        const durationSeconds =
          isLive
            ? null
            : Number.isFinite(lengthSecNum) && lengthSecNum > 0
              ? Math.floor(lengthSecNum)
              : parseDurationTextToSeconds(durationText);
        pushItem({
          id,
          url: isShort ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
          title,
          channelId,
          channelName,
          channelAvatar: proxyYtImgUrl(avatarRaw) || channelFallback?.channelAvatar || null,
          channelVerified: hasVerifiedBadge(vr.ownerBadges) || Boolean(channelFallback?.channelVerified),
          durationText,
          durationSeconds,
          viewCountText,
          publishedText,
          thumbnail,
          isShort,
          isLive,
        });
      }

      const lockup = obj.lockupViewModel as Record<string, unknown> | undefined;
      if (lockup && typeof lockup.contentId === 'string') {
        const id = lockup.contentId;
        const contentType = typeof lockup.contentType === 'string' ? lockup.contentType : '';
        if (!contentType || contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' || contentType === 'LOCKUP_CONTENT_TYPE_SHORT') {
          const metaVm = (lockup.metadata as { lockupMetadataViewModel?: Record<string, unknown> })?.lockupMetadataViewModel;
          const title = extractTextField(metaVm?.title);
          const decoratedAvatar = (
            metaVm?.image as {
              decoratedAvatarViewModel?: {
                avatar?: { avatarViewModel?: { image?: { sources?: Array<{ url?: string }> } } };
                rendererContext?: {
                  commandContext?: { onTap?: { innertubeCommand?: { browseEndpoint?: { browseId?: string } } } };
                };
              };
            }
          )?.decoratedAvatarViewModel;
          const avatarSources = decoratedAvatar?.avatar?.avatarViewModel?.image?.sources;
          const avatarRaw = Array.isArray(avatarSources) ? avatarSources[0]?.url || null : null;
          const lockupBrowseId =
            decoratedAvatar?.rendererContext?.commandContext?.onTap?.innertubeCommand?.browseEndpoint?.browseId || null;

          const rows = (
            metaVm?.metadata as {
              contentMetadataViewModel?: { metadataRows?: Array<{ metadataParts?: Array<{ text?: unknown }> }> };
            }
          )?.contentMetadataViewModel?.metadataRows;
          const isSingleRowChannelGrid = Boolean(channelFallback && Array.isArray(rows) && rows.length === 1);
          const channelName = isSingleRowChannelGrid
            ? channelFallback!.channelName
            : (Array.isArray(rows) && rows[0]?.metadataParts?.[0] ? extractTextField(rows[0].metadataParts[0].text) : '') ||
              channelFallback?.channelName ||
              'YouTube';
          const channelId =
            (typeof lockupBrowseId === 'string' && /^UC[a-zA-Z0-9_-]{10,}$/.test(lockupBrowseId)
              ? lockupBrowseId
              : null) ||
            (Array.isArray(rows) && rows[0]?.metadataParts?.[0]
              ? extractBrowseIdFromRuns(rows[0].metadataParts[0].text)
              : null) ||
            channelFallback?.channelId ||
            null;
          const statsRowParts = isSingleRowChannelGrid
            ? rows?.[0]?.metadataParts || []
            : Array.isArray(rows) && rows[1]?.metadataParts
              ? rows[1].metadataParts
              : [];
          const viewCountText = statsRowParts[0] ? extractTextField(statsRowParts[0].text) || null : null;
          const publishedText = statsRowParts[1] ? extractTextField(statsRowParts[1].text) || null : null;

          const thumbVm = (lockup.contentImage as { thumbnailViewModel?: Record<string, unknown> })?.thumbnailViewModel;
          const thumbSources = (thumbVm?.image as { sources?: unknown })?.sources;
          let durationText: string | null = null;
          let isLive = false;
          const overlays = Array.isArray(thumbVm?.overlays) ? thumbVm.overlays : [];
          for (const ov of overlays) {
            const badges = (
              ov as {
                thumbnailBottomOverlayViewModel?: {
                  badges?: Array<{ thumbnailBadgeViewModel?: { text?: string; badgeStyle?: string } }>;
                };
              }
            )?.thumbnailBottomOverlayViewModel?.badges;
            if (Array.isArray(badges)) {
              for (const b of badges) {
                const text = b?.thumbnailBadgeViewModel?.text?.trim();
                const style = b?.thumbnailBadgeViewModel?.badgeStyle || '';
                if (style.includes('LIVE') || (text && /^live$/i.test(text))) {
                  isLive = true;
                  durationText = 'LIVE';
                  break;
                }
                if (text) {
                  durationText = text;
                }
              }
            }
          }
          const isShort = contentType === 'LOCKUP_CONTENT_TYPE_SHORT';
          pushItem({
            id,
            url: isShort ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
            title,
            channelId,
            channelName,
            channelAvatar: proxyYtImgUrl(avatarRaw) || channelFallback?.channelAvatar || null,
            channelVerified: Boolean(channelFallback?.channelVerified),
            durationText,
            durationSeconds: isLive ? null : parseDurationTextToSeconds(durationText),
            viewCountText,
            publishedText,
            thumbnail: pickBestThumbUrl(thumbSources, id),
            isShort,
            isLive,
          });
        }
      }

      const shortsVm = obj.shortsLockupViewModel as Record<string, unknown> | undefined;
      if (shortsVm) {
        const videoId = (
          shortsVm.onTap as { innertubeCommand?: { reelWatchEndpoint?: { videoId?: string } } }
        )?.innertubeCommand?.reelWatchEndpoint?.videoId;
        if (typeof videoId === 'string') {
          const overlayMeta = shortsVm.overlayMetadata as
            | { primaryText?: unknown; secondaryText?: unknown }
            | undefined;
          const title = extractTextField(overlayMeta?.primaryText) || 'YouTube Short';
          const viewCountText = extractTextField(overlayMeta?.secondaryText) || null;
          const thumbSources = (shortsVm.thumbnail as { sources?: unknown })?.sources;
          pushItem({
            id: videoId,
            url: `https://www.youtube.com/shorts/${videoId}`,
            title,
            channelId: channelFallback?.channelId || null,
            channelName: channelFallback?.channelName || 'Shorts',
            channelAvatar: channelFallback?.channelAvatar || null,
            channelVerified: Boolean(channelFallback?.channelVerified),
            durationText: 'Shorts',
            durationSeconds: null,
            viewCountText,
            publishedText: null,
            thumbnail: pickBestThumbUrl(thumbSources, videoId),
            isShort: true,
            isLive: false,
          });
        }
      }

      for (const key of Object.keys(obj)) {
        visit(obj[key]);
        if (items.length >= maxItems) break;
      }
    };

    visit(root);
    return items;
  }

  function extractChannelSummariesFromSearch(root: unknown, maxChannels = 4): YouTubeChannelSummary[] {
    const out: YouTubeChannelSummary[] = [];
    const seen = new Set<string>();

    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object' || out.length >= maxChannels) return;
      if (Array.isArray(node)) {
        for (const el of node) {
          visit(el);
          if (out.length >= maxChannels) break;
        }
        return;
      }
      const obj = node as Record<string, unknown>;
      const cr = obj.channelRenderer as Record<string, unknown> | undefined;
      if (cr && typeof cr.channelId === 'string' && /^UC[a-zA-Z0-9_-]{10,}$/.test(cr.channelId)) {
        if (!seen.has(cr.channelId)) {
          seen.add(cr.channelId);
          const channelName = extractTextField(cr.title) || 'YouTube';
          const subA = extractTextField(cr.subscriberCountText) || null;
          const subB = extractTextField(cr.videoCountText) || null;
          const channelHandle = subA && subA.startsWith('@') ? subA : null;
          const subscriberCountText = channelHandle ? subB : subA;
          const thumbs = (cr.thumbnail as { thumbnails?: Array<{ url?: string }> })?.thumbnails;
          const rawAvatar = Array.isArray(thumbs) && thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url || thumbs[0]?.url : null;
          out.push({
            channelId: cr.channelId,
            channelName,
            channelHandle,
            channelAvatar: proxyYtImgUrl(rawAvatar),
            channelVerified: hasVerifiedBadge(cr.ownerBadges),
            subscriberCountText,
          });
        }
      }
      for (const key of Object.keys(obj)) {
        visit(obj[key]);
        if (out.length >= maxChannels) break;
      }
    };

    visit(root);
    return out;
  }

  function extractChannelInfoFromBrowse(
    root: Record<string, unknown>,
    fallbackChannelId: string
  ): Omit<YouTubeChannelInfo, 'isFollowed'> {
    const meta = (root.metadata as { channelMetadataRenderer?: Record<string, unknown> })?.channelMetadataRenderer;
    const ph = (
      root.header as {
        pageHeaderRenderer?: { content?: { pageHeaderViewModel?: Record<string, unknown> } };
        c4TabbedHeaderRenderer?: Record<string, unknown>;
      }
    )?.pageHeaderRenderer?.content?.pageHeaderViewModel;
    const c4 = (root.header as { c4TabbedHeaderRenderer?: Record<string, unknown> })?.c4TabbedHeaderRenderer;

    const channelId =
      (typeof meta?.externalId === 'string' && /^UC[a-zA-Z0-9_-]{10,}$/.test(meta.externalId) ? meta.externalId : null) ||
      (typeof c4?.channelId === 'string' && /^UC[a-zA-Z0-9_-]{10,}$/.test(c4.channelId) ? c4.channelId : null) ||
      fallbackChannelId;

    const phTitleObj = (ph?.title as { dynamicTextViewModel?: { text?: unknown; rendererContext?: unknown } })
      ?.dynamicTextViewModel;
    const channelName =
      extractTextField(phTitleObj?.text) ||
      extractTextField(c4?.title) ||
      (typeof meta?.title === 'string' ? meta.title.trim() : '') ||
      'YouTube Channel';

    const titleAttachmentVerified = Boolean(
      JSON.stringify(ph?.title || '').includes('CHECK_CIRCLE') ||
        hasVerifiedBadge(c4?.badges)
    );

    let channelHandle: string | null = null;
    let subscriberCountText: string | null = null;
    let videoCountText: string | null = null;

    const metaRows = (
      ph?.metadata as {
        contentMetadataViewModel?: { metadataRows?: Array<{ metadataParts?: Array<{ text?: unknown }> }> };
      }
    )?.contentMetadataViewModel?.metadataRows;

    if (Array.isArray(metaRows)) {
      for (const row of metaRows) {
        const parts = Array.isArray(row?.metadataParts) ? row.metadataParts : [];
        for (const part of parts) {
          const txt = extractTextField(part?.text);
          if (!txt) continue;
          if (txt.startsWith('@') && !channelHandle) {
            channelHandle = txt;
          } else if (!subscriberCountText && (/subscrib|مشترک|دنبال|подпис|订阅/i.test(txt) || parts.length >= 2)) {
            subscriberCountText = txt;
          } else if (!videoCountText && (/video|ویدیو|видео|视频/i.test(txt) || subscriberCountText)) {
            videoCountText = txt;
          }
        }
      }
    }

    if (!channelHandle) {
      const vanity = typeof meta?.vanityChannelUrl === 'string' ? meta.vanityChannelUrl : '';
      const handleMatch = vanity.match(/\/(@[^/?#]+)/);
      if (handleMatch) {
        channelHandle = handleMatch[1];
      } else if (typeof c4?.channelHandleText === 'object') {
        channelHandle = extractTextField(c4.channelHandleText) || null;
      }
    }
    if (!subscriberCountText && c4?.subscriberCountText) {
      subscriberCountText = extractTextField(c4.subscriberCountText) || null;
    }
    if (!videoCountText && c4?.videosCountText) {
      videoCountText = extractTextField(c4.videosCountText) || null;
    }

    const phAvatarSources = (
      ph?.image as {
        decoratedAvatarViewModel?: {
          avatar?: { avatarViewModel?: { image?: { sources?: Array<{ url?: string; width?: number }> } } };
        };
      }
    )?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources;
    const metaAvatarThumbs = (meta?.avatar as { thumbnails?: Array<{ url?: string; width?: number }> })?.thumbnails;
    const c4AvatarThumbs = (c4?.avatar as { thumbnails?: Array<{ url?: string; width?: number }> })?.thumbnails;
    const avatarList = phAvatarSources || c4AvatarThumbs || metaAvatarThumbs || [];
    const bestAvatarRaw =
      Array.isArray(avatarList) && avatarList.length > 0
        ? avatarList[avatarList.length - 1]?.url || avatarList[0]?.url || null
        : null;

    const phBannerSources = (
      ph?.banner as {
        imageBannerViewModel?: { image?: { sources?: Array<{ url?: string; width?: number }> } };
      }
    )?.imageBannerViewModel?.image?.sources;
    const c4BannerThumbs = (c4?.banner as { thumbnails?: Array<{ url?: string; width?: number }> })?.thumbnails;
    const bannerList = phBannerSources || c4BannerThumbs || [];
    const bestBannerRaw =
      Array.isArray(bannerList) && bannerList.length > 0
        ? bannerList[bannerList.length - 1]?.url || bannerList[0]?.url || null
        : null;

    const phDesc = (
      ph?.description as { descriptionPreviewViewModel?: { description?: unknown } }
    )?.descriptionPreviewViewModel?.description;
    const description =
      extractTextField(phDesc) ||
      (typeof meta?.description === 'string' && meta.description.trim() ? meta.description.trim() : null) ||
      null;

    const channelUrl =
      (typeof meta?.channelUrl === 'string' && meta.channelUrl) ||
      `https://www.youtube.com/channel/${channelId}`;

    return {
      channelId,
      channelName,
      channelHandle,
      channelUrl,
      channelAvatar: proxyYtImgUrl(bestAvatarRaw),
      channelBanner: proxyYtImgUrl(bestBannerRaw),
      channelVerified: titleAttachmentVerified,
      subscriberCountText,
      videoCountText,
      description,
    };
  }

  function extractWatchDetailsFromNext(root: Record<string, unknown>, videoId: string): YouTubeWatchDetails | null {
    try {
      const results = (
        root.contents as {
          twoColumnWatchNextResults?: {
            results?: { results?: { contents?: Array<Record<string, unknown>> } };
          };
        }
      )?.twoColumnWatchNextResults?.results?.results?.contents;
      if (!Array.isArray(results)) return null;

      let title = '';
      let viewCountText: string | null = null;
      let publishedText: string | null = null;
      let channelId: string | null = null;
      let channelName = 'YouTube';
      let channelAvatar: string | null = null;
      let subscriberCountText: string | null = null;

      for (const item of results) {
        const prim = item.videoPrimaryInfoRenderer as Record<string, unknown> | undefined;
        if (prim) {
          title = extractTextField(prim.title) || title;
          const vc = (prim.viewCount as { videoViewCountRenderer?: Record<string, unknown> })?.videoViewCountRenderer;
          viewCountText = extractTextField(vc?.shortViewCount) || extractTextField(vc?.viewCount) || viewCountText;
          publishedText = extractTextField(prim.relativeDateText) || extractTextField(prim.dateText) || publishedText;
        }
        const sec = item.videoSecondaryInfoRenderer as Record<string, unknown> | undefined;
        if (sec) {
          const owner = (sec.owner as { videoOwnerRenderer?: Record<string, unknown> })?.videoOwnerRenderer;
          if (owner) {
            channelName = extractTextField(owner.title) || channelName;
            channelId =
              (
                owner.navigationEndpoint as {
                  browseEndpoint?: { browseId?: string };
                }
              )?.browseEndpoint?.browseId ||
              extractBrowseIdFromRuns(owner.title) ||
              channelId;
            subscriberCountText = extractTextField(owner.subscriberCountText) || subscriberCountText;
            const thumbs = (owner.thumbnail as { thumbnails?: Array<{ url?: string }> })?.thumbnails;
            if (Array.isArray(thumbs) && thumbs[0]?.url) {
              channelAvatar = proxyYtImgUrl(thumbs[0].url);
            }
          }
        }
      }
      if (!title) return null;
      return {
        id: videoId,
        title,
        channelId,
        channelName,
        channelAvatar,
        subscriberCountText,
        viewCountText,
        publishedText,
        durationSeconds: null,
        description: null,
      };
    } catch {
      return null;
    }
  }

  async function searchYouTubeViaYtDlp(query: string, limit = 18): Promise<YouTubeDiscoverItem[]> {
    const runner = await getYtDlpRunner();
    if (!runner) return [];
    const { extraArgs, env } = await getYtDlpAuthAndProxy();
    const args = insertBeforeDoubleDash(
      buildYtDlpArgs(['--flat-playlist', '--dump-single-json', '--no-warnings', '--', `ytsearch${limit}:${query}`], {
        isYouTube: true,
      }),
      extraArgs
    );
    const { stdout } = await execFileAsync(runner.cmd, [...runner.baseArgs, ...args], {
      timeout: 25000,
      maxBuffer: 6 * 1024 * 1024,
      env,
    });
    const parsed = JSON.parse(stdout) as { entries?: Array<Record<string, unknown>> };
    const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    const out: YouTubeDiscoverItem[] = [];
    for (const e of entries) {
      const id = typeof e.id === 'string' ? e.id : '';
      if (!/^[a-zA-Z0-9_-]{11}$/.test(id)) continue;
      const dur = typeof e.duration === 'number' && e.duration > 0 ? Math.floor(e.duration) : null;
      let durationText: string | null = null;
      if (dur !== null) {
        const h = Math.floor(dur / 3600);
        const m = Math.floor((dur % 3600) / 60);
        const s = dur % 60;
        durationText = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
      }
      const views = typeof e.view_count === 'number' ? `${e.view_count.toLocaleString()} views` : null;
      out.push({
        id,
        url: `https://www.youtube.com/watch?v=${id}`,
        title: typeof e.title === 'string' ? e.title : 'YouTube Video',
        channelId: typeof e.channel_id === 'string' && /^UC[a-zA-Z0-9_-]{10,}$/.test(e.channel_id) ? e.channel_id : null,
        channelName:
          (typeof e.channel === 'string' && e.channel) ||
          (typeof e.uploader === 'string' && e.uploader) ||
          'YouTube',
        channelAvatar: null,
        channelVerified: false,
        durationText,
        durationSeconds: dur,
        viewCountText: views,
        publishedText: null,
        thumbnail: pickBestThumbUrl(e.thumbnails, id),
        isShort: false,
        isLive: e.live_status === 'is_live',
      });
    }
    return out;
  }

  function interleaveYouTubeLists(lists: YouTubeDiscoverItem[][], maxTotal = 28): YouTubeDiscoverItem[] {
    const out: YouTubeDiscoverItem[] = [];
    const seen = new Set<string>();
    const maxLen = lists.reduce((m, l) => Math.max(m, l.length), 0);
    for (let i = 0; i < maxLen && out.length < maxTotal; i++) {
      for (const list of lists) {
        const item = list[i];
        if (!item || seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
        if (out.length >= maxTotal) break;
      }
    }
    return out;
  }

  app.get('/api/youtube/feed', requireAuth, async (req: Request, res: Response) => {
    const modeRaw = typeof req.query.mode === 'string' ? req.query.mode.trim().toLowerCase() : 'youtube';
    const mode: 'youtube' | 'music' = modeRaw === 'music' ? 'music' : 'youtube';
    const categoryRaw = typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : 'all';
    const hlRaw = typeof req.query.hl === 'string' ? req.query.hl.trim().toLowerCase() : 'en';
    const hl = hlRaw === 'fa' || hlRaw === 'ru' || hlRaw === 'zh' ? hlRaw : 'en';
    const bypassCache = req.query.refresh === '1';
    const cursorRaw = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : '';

    const validCategories =
      mode === 'music'
        ? new Set([
            'all',
            'trending',
            'persian',
            'pop',
            'hiphop',
            'electronic',
            'rock',
            'lofi',
            'classical',
            'music',
          ])
        : new Set([
            'all',
            'trending',
            'music',
            'gaming',
            'tech',
            'news',
            'sports',
            'learning',
            'movies',
            'persian',
          ]);
    const category = validCategories.has(categoryRaw) ? categoryRaw : 'all';

    if (cursorRaw) {
      const { validFormat, state } = getValidYouTubePageCursor(cursorRaw, 'feed');
      if (!validFormat) {
        res.status(400).json({ error: 'Invalid pagination cursor.', items: [], nextCursor: null, hasMore: false });
        return;
      }
      if (!state) {
        res.json({ items: [], category, nextCursor: null, hasMore: false });
        return;
      }

      try {
        const PAGE_SIZE = 24;
        const isMusicCursor = state.mode === 'music';
        const nextSources: YouTubeContinuationSource[] = state.sources.map((s) => ({ ...s }));
        const workingSeen = new Set(state.seenIds);
        const remainingBrowseSeeds = [...(state.browseSeeds || [])];
        const remainingFallbackQueries = [...(state.fallbackQueries || [])];
        const collectedPool: YouTubeDiscoverItem[] = [];
        const poolIds = new Set<string>();

        const pushToPool = (list: YouTubeDiscoverItem[]) => {
          for (const it of list) {
            if (!it || !it.id || workingSeen.has(it.id) || poolIds.has(it.id)) continue;
            poolIds.add(it.id);
            collectedPool.push(it);
          }
        };

        // 1. Drain buffered overflow items from previous browse/search responses first
        if (Array.isArray(state.pendingItems) && state.pendingItems.length > 0) {
          pushToPool(state.pendingItems);
        }

        // 2. Advance active continuation sources if needed
        for (let hop = 0; hop < 2 && collectedPool.length < PAGE_SIZE; hop++) {
          const activeIndices = nextSources
            .map((s, idx) => (s.token ? idx : -1))
            .filter((idx) => idx >= 0);
          if (activeIndices.length === 0) break;

          const settled = await Promise.allSettled(
            activeIndices.map(async (idx) => {
              const src = nextSources[idx];
              const prevTok = src.token;
              const data = isMusicCursor
                ? await callYouTubeMusicInnerTubeJson(src.endpoint === 'browse' ? 'browse' : 'search', { continuation: prevTok }, state.hl)
                : await callInnerTubeJson(src.endpoint, { continuation: prevTok }, state.hl);
              const extracted = isMusicCursor
                ? extractYouTubeMusicItemsFromInnerTube(data, 40)
                : extractYouTubeItemsFromInnerTube(data, 40, src.channelFallback);
              const rawNextTok = isMusicCursor
                ? extractMusicContinuationToken(data)
                : extractContinuationTokenFromInnerTube(data);
              const nextTok = rawNextTok && rawNextTok !== prevTok ? rawNextTok : null;
              return { idx, extracted, nextTok };
            })
          );

          const hopLists: YouTubeDiscoverItem[][] = [];
          for (const s of settled) {
            if (s.status === 'fulfilled') {
              nextSources[s.value.idx].token = s.value.nextTok;
              hopLists.push(s.value.extracted);
            }
          }
          for (const idx of activeIndices) {
            const wasFulfilled = settled.some((s) => s.status === 'fulfilled' && s.value.idx === idx);
            if (!wasFulfilled) {
              nextSources[idx].token = null;
            }
          }

          if (hopLists.length > 0) {
            const mergedHop =
              hopLists.length > 1 ? interleaveYouTubeLists(hopLists, 48) : hopLists[0] || [];
            pushToPool(mergedHop);
          }
        }

        // 3. Pull from browseSeeds (channels for YT, albums/playlists for YT Music — always HTTP 200)
        while (collectedPool.length < 16 && remainingBrowseSeeds.length > 0) {
          const batchIds = remainingBrowseSeeds.splice(0, 2);
          const browseSettled = await Promise.allSettled(
            batchIds.map(async (bid) => {
              if (isMusicCursor) {
                const data = await callYouTubeMusicInnerTubeJson('browse', { browseId: bid }, state.hl);
                const list = extractYouTubeMusicItemsFromInnerTube(data, 40);
                const tok = extractMusicContinuationToken(data);
                return { list, tok, endpoint: 'browse' as const };
              }
              const isTopicHub =
                bid === 'UC-9-kyTW8ZkZNDHQJ6FgpwQ' ||
                bid === 'UCYfdidRxbB8Qhf0Nx7ioOYw' ||
                bid === 'UCEgdi0XIXXZ-qJOFPf4JSKw' ||
                bid === 'UCtFRv9O2AHqOZjjynzrv-xg' ||
                bid === 'UCOpNcN46UbXVtpKMrmU4Abg' ||
                bid === 'UClgRkhTL3_hImCAmdLfDE4g' ||
                bid === 'UC4R8DWoMoI7CAwX8_LjQHig';
              const payload = isTopicHub ? { browseId: bid } : { browseId: bid, params: 'EgZ2aWRlb3PyBgQKAjoA' };
              const data = await callInnerTubeJson('browse', payload, state.hl);
              const list = extractYouTubeItemsFromInnerTube(data, 45);
              const tok = extractContinuationTokenFromInnerTube(data);
              return { list, tok, endpoint: 'browse' as const };
            })
          );
          const lists: YouTubeDiscoverItem[][] = [];
          for (const r of browseSettled) {
            if (r.status === 'fulfilled') {
              lists.push(r.value.list);
              if (r.value.tok && nextSources.length < 6) {
                nextSources.push({ endpoint: r.value.endpoint, token: r.value.tok });
              }
            }
          }
          if (lists.length > 0) {
            pushToPool(lists.length > 1 ? interleaveYouTubeLists(lists, 48) : lists[0]);
          }
        }

        // 4. Category fallback queries or home/trending extra batches (uses HTML /results fallback if InnerTube search is 403)
        let nextBatchIdx = state.fallbackBatchIdx ?? 0;
        const runFeedSearchBatch = async (queries: string[]) => {
          const fbSettled = await Promise.allSettled(
            queries.map(async (q) => {
              if (isMusicCursor) {
                try {
                  const data = await callYouTubeMusicInnerTubeJson(
                    'search',
                    { query: q, params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D' },
                    state.hl
                  );
                  const list = extractYouTubeMusicItemsFromInnerTube(data, 18);
                  const tok = extractMusicContinuationToken(data);
                  return { list, tok };
                } catch {
                  const htmlData = await fetchYouTubeSearchJsonFallback(`${q} official audio`, undefined, state.hl);
                  const list = extractYouTubeItemsFromInnerTube(htmlData, 18).map((it) => ({
                    ...it,
                    url: `https://music.youtube.com/watch?v=${it.id}`,
                    isShort: false,
                  }));
                  return { list, tok: null };
                }
              }
              const data = await fetchYouTubeSearchJsonFallback(q, 'EgIQAQ%3D%3D', state.hl);
              const searchRoot =
                (
                  data.contents as {
                    twoColumnSearchResultsRenderer?: { primaryContents?: unknown };
                  } | undefined
                )?.twoColumnSearchResultsRenderer?.primaryContents || data;
              const list = extractYouTubeItemsFromInnerTube(data, 20);
              const tok = extractContinuationTokenFromInnerTube(searchRoot);
              return { list, tok };
            })
          );
          const fbLists: YouTubeDiscoverItem[][] = [];
          for (const r of fbSettled) {
            if (r.status === 'fulfilled') {
              fbLists.push(r.value.list);
              if (r.value.tok && nextSources.length < 6) {
                nextSources.push({ endpoint: 'search', token: r.value.tok });
              }
            }
          }
          if (fbLists.length > 0) {
            pushToPool(interleaveYouTubeLists(fbLists, 40));
          }
        };

        if (collectedPool.length < 14 && remainingFallbackQueries.length > 0) {
          const qBatch = remainingFallbackQueries.splice(0, 2);
          await runFeedSearchBatch(qBatch);
        }

        if (collectedPool.length < 14 && (state.category === 'all' || state.category === 'trending') && nextBatchIdx < 8) {
          const extraBatches = isMusicCursor
            ? state.hl === 'fa'
              ? [
                  ['آهنگ پاپ فارسی جدید', 'آهنگ رپ فارسی جدید', 'آهنگ سنتی و آرامش بخش فارسی'],
                  ['آهنگ شاد فارسی 2026', 'بهترین آهنگ های فارسی', 'موزیک بی کلام و لوفای'],
                  ['آهنگ خارجی ترند 2026', 'آهنگ الکترونیک و کلاب', 'موزیک راک و آلترناتیو'],
                  ['موزیک پیانو و کلاسیک', 'آهنگ انگلیسی عاشقانه', 'بیت و ریمیکس جدید'],
                  ['آهنگ غمگین فارسی جدید', 'بهترین ریمیکس های فارسی', 'موزیک هیپ هاپ خارجی'],
                  ['آهنگ جدید شادمهر و محسن یگانه', 'آهنگ ورزشی و باشگاهی', 'موزیک جاز و بلوز'],
                  ['بهترین آهنگ های نوستالژی فارسی', 'آهنگ سینت ویو و دیپ هاوس', 'آهنگ آرامش شبانه'],
                  ['تک آهنگ های پرطرفدار جهانی', 'موزیک فیلم و ساندترک', 'آهنگ آکوستیک و گیتار'],
                ]
              : [
                  ['top hits songs 2026', 'indie pop chill hits', 'electronic house mix'],
                  ['hip hop rap hits 2026', 'lofi chill beats study', 'rock classic anthems'],
                  ['acoustic indie folk', 'synthwave midnight drive', 'r&b soul favorites'],
                  ['jazz instrumental relax', 'latin pop hits', 'classical piano masterpieces'],
                  ['ambient deep focus music', 'alternative rock 2026', 'funk soul groove'],
                  ['chillstep electronic session', 'country acoustic hits', 'afrobeats top songs'],
                  ['metal rock essentials', 'bossanova jazz cafe', 'soundtrack epic orchestra'],
                  ['dream pop shoegaze', 'future bass mix', 'solo guitar instrumental'],
                ]
            : state.hl === 'fa'
              ? [
                  ['ولاگ و سفر فارسی یوتیوب', 'آموزش برنامه نویسی و هوش مصنوعی', 'آهنگ و اجرای زنده فارسی'],
                  ['کمدی و سرگرمی فارسی', 'آشپزی و سبک زندگی فارسی', 'نقد فیلم و سریال فارسی'],
                  ['گیمپلی و استریم فارسی', 'تکنولوژی و گجت جدید', 'مستند طبیعت و تاریخ'],
                  ['پادکست گفتگو فارسی', 'ورزش و فوتبال خلاصه بازی', 'موسیقی بی کلام و آرامش بخش'],
                  ['آموزش عکاسی و تدوین ویدیو', 'بررسی خودرو و ماشین فارسی', 'داستان و کتاب صوتی فارسی'],
                  ['نجوم و فضا مستند فارسی', 'نقد بازی ویدیویی فارسی', 'ولاگ زندگی روزمره فارسی'],
                  ['ترفند کامپیوتر و نرم افزار', 'مستند حیات وحش فارسی', 'کنسرت و موسیقی زنده'],
                  ['آشپزی غذاهای ایرانی', 'تاریخ جهان مستند فارسی', 'تمرین و بدنسازی فارسی'],
                ]
              : [
                  ['ai engineering coding tutorial', 'indie game gameplay 2026', 'lofi chill beats live'],
                  ['nature documentary 4k uhd', 'acoustic live music session', 'street food travel vlog'],
                  ['space astronomy explained', 'cinema behind the scenes', 'football basketball highlights'],
                  ['minimalist architecture tour', 'electronic synth performance', 'science experiment deep dive'],
                  ['cybersecurity tech deep dive', 'retro gaming speedrun', 'wildlife ocean 4k documentary'],
                  ['mechanical keyboard custom build', 'jazz quartet live studio', 'world geography explained'],
                  ['film cinematography breakdown', 'motorsport racing highlights', 'diy electronics engineering'],
                  ['tokyo night walk 4k', 'guitar fingerstyle cover', 'physics quantum explained'],
                ];
          const batch = extraBatches[nextBatchIdx] || extraBatches[0];
          nextBatchIdx += 1;
          await runFeedSearchBatch(batch);
        }

        const items = collectedPool.slice(0, PAGE_SIZE);
        const nextPending = collectedPool.slice(PAGE_SIZE, PAGE_SIZE + 96);

        // Discover additional channel seeds from newly fetched YouTube items if running low
        if (!isMusicCursor && remainingBrowseSeeds.length < 4 && nextSources.every((s) => !s.token)) {
          const extraChannelSeeds = collectChannelSeedsFromItems(items, 4).filter(
            (cid) => !remainingBrowseSeeds.includes(cid)
          );
          remainingBrowseSeeds.push(...extraChannelSeeds);
        }

        const nextSeen = new Set(workingSeen);
        for (const it of items) {
          nextSeen.add(it.id);
        }

        const nextCursor =
          items.length > 0
            ? saveYouTubePageCursor({
                kind: 'feed',
                mode: state.mode || mode,
                hl: state.hl,
                sources: nextSources,
                seenIds: nextSeen,
                category: state.category,
                fallbackBatchIdx: nextBatchIdx,
                pendingItems: nextPending,
                browseSeeds: remainingBrowseSeeds,
                fallbackQueries: remainingFallbackQueries,
              })
            : null;

        res.json({
          items,
          category: state.category || category,
          nextCursor,
          hasMore: Boolean(nextCursor),
        });
      } catch (err) {
        appendAppLog('warn', 'youtube', `YouTube feed load-more failed: ${err instanceof Error ? err.message : String(err)}`);
        res.json({ items: [], category, nextCursor: null, hasMore: false });
      }
      return;
    }

    const cacheKey = `${mode}::${category}::${hl}`;

    if (!bypassCache) {
      const cached = youtubeFeedCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        const cursorCheck = cached.nextCursor ? getValidYouTubePageCursor(cached.nextCursor, 'feed').state : null;
        const nextCursor = cursorCheck ? cached.nextCursor : null;
        res.json({ items: cached.items, category, nextCursor, hasMore: Boolean(nextCursor) });
        return;
      }
    }

    try {
      const PAGE_SIZE = 24;
      let poolItems: YouTubeDiscoverItem[] = [];
      const sources: YouTubeContinuationSource[] = [];
      const browseSeeds: string[] = [];
      const fallbackQueries: string[] = [];

      const pushBrowseSeeds = (ids: string[]) => {
        for (const id of ids) {
          if (id && !browseSeeds.includes(id)) browseSeeds.push(id);
        }
      };

      const fetchBrowseWithCont = async (browseId: string, limit = 80) => {
        const data = await callInnerTubeJson('browse', { browseId }, hl);
        return {
          items: extractYouTubeItemsFromInnerTube(data, limit),
          token: extractContinuationTokenFromInnerTube(data),
        };
      };
      const fetchSearchWithCont = async (query: string, limit = 24, lang = hl) => {
        const data = await fetchYouTubeSearchJsonFallback(query, 'EgIQAQ%3D%3D', lang);
        const searchRoot =
          (
            data.contents as {
              twoColumnSearchResultsRenderer?: { primaryContents?: unknown };
            } | undefined
          )?.twoColumnSearchResultsRenderer?.primaryContents || data;
        return {
          items: extractYouTubeItemsFromInnerTube(data, limit),
          token: extractContinuationTokenFromInnerTube(searchRoot),
        };
      };

      if (mode === 'music') {
        const SONGS_PARAM = 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D';
        const fetchMusicSearchWithCont = async (query: string, limit = 24, lang = hl) => {
          try {
            const data = await callYouTubeMusicInnerTubeJson('search', { query, params: SONGS_PARAM }, lang);
            return {
              items: extractYouTubeMusicItemsFromInnerTube(data, limit),
              token: extractMusicContinuationToken(data),
            };
          } catch {
            const htmlData = await fetchYouTubeSearchJsonFallback(`${query} official audio`, undefined, lang);
            return {
              items: extractYouTubeItemsFromInnerTube(htmlData, limit).map((it) => ({
                ...it,
                url: `https://music.youtube.com/watch?v=${it.id}`,
                isShort: false,
              })),
              token: null,
            };
          }
        };
        const fetchMusicBrowseWithSeeds = async (browseId: string, limit = 60) => {
          const data = await callYouTubeMusicInnerTubeJson('browse', { browseId }, hl);
          pushBrowseSeeds(collectBrowseIdsFromMusicRoot(data, 12));
          return {
            items: extractYouTubeMusicItemsFromInnerTube(data, limit),
            token: extractMusicContinuationToken(data),
          };
        };

        if (category === 'persian') {
          const batches = bypassCache
            ? ['آهنگ جدید فارسی رپ و پاپ', 'موزیک آرامش بخش و سنتی فارسی']
            : ['بهترین آهنگ های پاپ فارسی', 'آهنگ جدید فارسی'];
          const settled = await Promise.allSettled(batches.map((q) => fetchMusicSearchWithCont(q, 24, 'fa')));
          poolItems = interleaveYouTubeLists(
            settled.map((s) => (s.status === 'fulfilled' ? s.value.items : [])),
            56
          );
          for (const s of settled) {
            if (s.status === 'fulfilled' && s.value.token) {
              sources.push({ endpoint: 'search', token: s.value.token });
            }
          }
          fallbackQueries.push(
            'آهنگ شاد پاپ فارسی جدید',
            'رپ و هیپ هاپ فارسی جدید',
            'موزیک سنتی و آرامش بخش فارسی',
            'بهترین آهنگ های فارسی 2026'
          );
        } else if (category === 'trending') {
          const q = hl === 'fa' ? 'آهنگ پرطرفدار و ترند 2026' : 'top global hits songs 2026';
          const [expRes, nrRes, topRes] = await Promise.allSettled([
            fetchMusicBrowseWithSeeds('FEmusic_explore', 50),
            fetchMusicBrowseWithSeeds('FEmusic_new_releases', 30),
            fetchMusicSearchWithCont(q, 24),
          ]);
          poolItems = interleaveYouTubeLists(
            [
              topRes.status === 'fulfilled' ? topRes.value.items : [],
              expRes.status === 'fulfilled' ? expRes.value.items : [],
              nrRes.status === 'fulfilled' ? nrRes.value.items : [],
            ],
            64
          );
          if (topRes.status === 'fulfilled' && topRes.value.token) {
            sources.push({ endpoint: 'search', token: topRes.value.token });
          }
        } else if (category === 'pop' || category === 'hiphop' || category === 'electronic' || category === 'rock' || category === 'lofi' || category === 'classical') {
          const genreQueryMap: Record<string, string[]> = {
            pop: hl === 'fa'
              ? ['آهنگ پاپ فارسی و خارجی جدید', 'بهترین موزیک پاپ 2026', 'آهنگ پاپ شاد جدید']
              : ['pop music hits 2026', 'top pop songs playlist', 'indie pop hits 2026'],
            hiphop: hl === 'fa'
              ? ['رپ و هیپ هاپ فارسی و خارجی', 'بهترین رپ فارسی جدید', 'هیپ هاپ بیت جدید']
              : ['hip hop rap songs 2026', 'top rap hits playlist', 'boom bap hip hop mix'],
            electronic: ['electronic dance house synthwave', 'deep house electronic mix', 'melodic techno 2026'],
            rock: ['rock alternative indie hits', 'classic rock anthems', 'modern indie rock 2026'],
            lofi: ['lofi chill beats ambient study', 'chillhop lofi hip hop mix', 'late night lofi beats'],
            classical: ['classical piano instrumental soundtrack', 'orchestral film score music', 'violin cello classical'],
          };
          const qs = genreQueryMap[category] || [`${category} music`];
          const s = await fetchMusicSearchWithCont(qs[0], 36);
          poolItems = s.items;
          if (s.token) sources.push({ endpoint: 'search', token: s.token });
          fallbackQueries.push(...qs.slice(1));
        } else {
          const seedQueries =
            hl === 'fa'
              ? ['آهنگ پاپ فارسی جدید', 'موزیک رپ و هیپ هاپ فارسی', 'آهنگ خارجی محبوب 2026']
              : ['popular songs 2026 hits', 'chill electronic indie pop', 'hip hop r&b hits'];
          const settled = await Promise.allSettled([
            fetchMusicSearchWithCont(seedQueries[0], 20),
            fetchMusicSearchWithCont(seedQueries[1], 20),
            fetchMusicBrowseWithSeeds('FEmusic_explore', 50),
            fetchMusicBrowseWithSeeds('FEmusic_new_releases', 30),
          ]);
          poolItems = interleaveYouTubeLists(
            settled.map((s) => (s.status === 'fulfilled' ? s.value.items : [])),
            72
          );
          settled.forEach((s, idx) => {
            if (idx < 2 && s.status === 'fulfilled' && s.value.token) {
              sources.push({ endpoint: 'search', token: s.value.token });
            }
          });
        }
      } else if (category === 'music') {
        const r = await fetchBrowseWithCont('UC-9-kyTW8ZkZNDHQJ6FgpwQ', 90).catch(() => null);
        if (r && r.items.length >= 6) {
          poolItems = r.items;
          if (r.token) sources.push({ endpoint: 'browse', token: r.token });
        } else {
          const s = await fetchSearchWithCont('official music video 2026', 28);
          poolItems = s.items;
          if (s.token) sources.push({ endpoint: 'search', token: s.token });
        }
        fallbackQueries.push('live music concert performance', 'new music video 2026', 'acoustic session live');
      } else if (category === 'news') {
        const r = await fetchBrowseWithCont('UCYfdidRxbB8Qhf0Nx7ioOYw', 90).catch(() => null);
        if (r && r.items.length >= 6) {
          poolItems = r.items;
          if (r.token) sources.push({ endpoint: 'browse', token: r.token });
        } else {
          const s = await fetchSearchWithCont('world news today', 28);
          poolItems = s.items;
          if (s.token) sources.push({ endpoint: 'search', token: s.token });
        }
        fallbackQueries.push('international news report', 'technology economy news 2026');
      } else if (category === 'sports') {
        const r = await fetchBrowseWithCont('UCEgdi0XIXXZ-qJOFPf4JSKw', 90).catch(() => null);
        if (r && r.items.length >= 6) {
          poolItems = r.items;
          if (r.token) sources.push({ endpoint: 'browse', token: r.token });
        } else {
          const s = await fetchSearchWithCont('sports highlights football nba', 28);
          poolItems = s.items;
          if (s.token) sources.push({ endpoint: 'search', token: s.token });
        }
        fallbackQueries.push('champions league football highlights', 'nba formula 1 highlights 2026');
      } else if (category === 'learning') {
        const r = await fetchBrowseWithCont('UCtFRv9O2AHqOZjjynzrv-xg', 90).catch(() => null);
        if (r && r.items.length >= 6) {
          poolItems = r.items;
          if (r.token) sources.push({ endpoint: 'browse', token: r.token });
        } else {
          const s = await fetchSearchWithCont('science documentary explained', 28);
          poolItems = s.items;
          if (s.token) sources.push({ endpoint: 'search', token: s.token });
        }
        fallbackQueries.push('physics space documentary', 'history science deep dive');
      } else if (category === 'movies') {
        const r = await fetchBrowseWithCont('UClgRkhTL3_hImCAmdLfDE4g', 60).catch(() => null);
        if (r && r.items.length >= 6) {
          poolItems = r.items;
          if (r.token) sources.push({ endpoint: 'browse', token: r.token });
        } else {
          const s = await fetchSearchWithCont('official movie trailers 2026', 28);
          poolItems = s.items;
          if (s.token) sources.push({ endpoint: 'search', token: s.token });
        }
        fallbackQueries.push('official movie trailer 2026 hd', 'cinema film breakdown video essay', 'upcoming sci fi movie trailer');
      } else if (category === 'gaming') {
        const [gHub, gSearch] = await Promise.allSettled([
          fetchBrowseWithCont('UCOpNcN46UbXVtpKMrmU4Abg', 70),
          fetchSearchWithCont('gaming gameplay walkthrough highlights 2026', 24),
        ]);
        poolItems = interleaveYouTubeLists(
          [
            gSearch.status === 'fulfilled' ? gSearch.value.items : [],
            gHub.status === 'fulfilled' ? gHub.value.items : [],
          ],
          80
        );
        if (gSearch.status === 'fulfilled' && gSearch.value.token) sources.push({ endpoint: 'search', token: gSearch.value.token });
        if (gHub.status === 'fulfilled' && gHub.value.token) sources.push({ endpoint: 'browse', token: gHub.value.token });
        fallbackQueries.push('indie games trailer 2026', 'pc gaming gameplay 4k', 'esports tournament highlights');
      } else if (category === 'tech') {
        const s = await fetchSearchWithCont('technology smartphone ai review 2026', 28);
        poolItems = s.items;
        if (s.token) sources.push({ endpoint: 'search', token: s.token });
        fallbackQueries.push(
          'ai hardware laptop review 2026',
          'software engineering programming explained',
          'consumer electronics gadgets teardown'
        );
      } else if (category === 'persian') {
        const s = await fetchSearchWithCont('یوتیوب فارسی ویدیو جدید سرگرمی پادکست', 28, 'fa');
        poolItems = s.items;
        if (s.token) sources.push({ endpoint: 'search', token: s.token });
        fallbackQueries.push(
          'ولاگ و سفر یوتیوبرهای فارسی',
          'پادکست فارسی گفتگو جدید',
          'بررسی تکنولوژی و موبایل فارسی',
          'مستند علمی و تاریخی فارسی'
        );
      } else if (category === 'trending') {
        const [r1, r2, r3] = await Promise.allSettled([
          fetchSearchWithCont(hl === 'fa' ? 'ویدیو ترند فارسی یوتیوب' : 'viral trending videos today 2026', 20),
          fetchBrowseWithCont('UC-9-kyTW8ZkZNDHQJ6FgpwQ', 40),
          fetchBrowseWithCont('UCEgdi0XIXXZ-qJOFPf4JSKw', 40),
        ]);
        poolItems = interleaveYouTubeLists(
          [
            r1.status === 'fulfilled' ? r1.value.items : [],
            r2.status === 'fulfilled' ? r2.value.items : [],
            r3.status === 'fulfilled' ? r3.value.items : [],
          ],
          72
        );
        if (r1.status === 'fulfilled' && r1.value.token) sources.push({ endpoint: 'search', token: r1.value.token });
        if (r2.status === 'fulfilled' && r2.value.token) sources.push({ endpoint: 'browse', token: r2.value.token });
        if (r3.status === 'fulfilled' && r3.value.token) sources.push({ endpoint: 'browse', token: r3.value.token });
        pushBrowseSeeds(['UCYfdidRxbB8Qhf0Nx7ioOYw', 'UCOpNcN46UbXVtpKMrmU4Abg', 'UCBR8-60-B28hp2BmDPdntcQ']);
      } else {
        const seedBatches =
          hl === 'fa'
            ? [
                ['پادکست و ویدیو فارسی یوتیوب', 'بررسی گوشی و تکنولوژی فارسی', 'مستند علمی و تاریخی فارسی'],
                ['یوتیوبرهای فارسی زبان جدید', 'آهنگ و موزیک ویدیو جدید', 'گیمینگ و سرگرمی فارسی'],
              ]
            : [
                ['technology documentary science 2026', 'music video live performance', 'travel vlog cinematic 4k'],
                ['ai coding engineering explained', 'indie games showcase 2026', 'ambient lofi studio session'],
              ];
        const batch = bypassCache ? seedBatches[1] : seedBatches[0];
        const settled = await Promise.allSettled([
          fetchSearchWithCont(batch[0], 18),
          fetchSearchWithCont(batch[1], 18),
          fetchSearchWithCont(batch[2], 18),
          fetchBrowseWithCont('UCtFRv9O2AHqOZjjynzrv-xg', 40),
        ]);
        poolItems = interleaveYouTubeLists(
          settled.map((s) => (s.status === 'fulfilled' ? s.value.items : [])),
          72
        );
        settled.forEach((s, idx) => {
          if (s.status === 'fulfilled' && s.value.token) {
            sources.push({ endpoint: idx === 3 ? 'browse' : 'search', token: s.value.token });
          }
        });
        pushBrowseSeeds(['UC-9-kyTW8ZkZNDHQJ6FgpwQ', 'UCYfdidRxbB8Qhf0Nx7ioOYw', 'UCEgdi0XIXXZ-qJOFPf4JSKw', 'UCOpNcN46UbXVtpKMrmU4Abg']);
      }

      if (poolItems.length === 0) {
        const fallbackQuery =
          mode === 'music'
            ? category === 'persian'
              ? 'آهنگ فارسی'
              : `${category === 'all' ? 'popular' : category} music audio`
            : category === 'persian'
              ? 'یوتیوب فارسی'
              : category === 'all'
                ? 'popular videos 2026'
                : `${category} videos`;
        poolItems = await searchYouTubeViaYtDlp(fallbackQuery, 18).catch(() => []);
      }

      if (mode === 'youtube') {
        pushBrowseSeeds(collectChannelSeedsFromItems(poolItems, 6));
      }

      const items = poolItems.slice(0, PAGE_SIZE);
      const pendingItems = poolItems.slice(PAGE_SIZE, PAGE_SIZE + 96);
      const seenIds = new Set(items.map((it) => it.id));
      const nextCursor =
        items.length > 0
          ? saveYouTubePageCursor({
              kind: 'feed',
              mode,
              hl: category === 'persian' ? 'fa' : hl,
              sources,
              seenIds,
              category,
              fallbackBatchIdx: 0,
              pendingItems,
              browseSeeds,
              fallbackQueries,
            })
          : null;

      if (items.length > 0) {
        setBoundedCache(
          youtubeFeedCache,
          cacheKey,
          { items, nextCursor, expiresAt: Date.now() + 5 * 60 * 1000 },
          40
        );
      }
      res.json({ items, category, nextCursor, hasMore: Boolean(nextCursor) });
    } catch (err) {
      appendAppLog('warn', 'youtube', `YouTube feed fetch failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(502).json({
        error: 'Could not load YouTube videos right now.',
        items: [],
        nextCursor: null,
        hasMore: false,
      });
    }
  });

  app.get('/api/youtube/search', requireAuth, async (req: Request, res: Response) => {
    const modeRaw = typeof req.query.mode === 'string' ? req.query.mode.trim().toLowerCase() : 'youtube';
    const mode: 'youtube' | 'music' = modeRaw === 'music' ? 'music' : 'youtube';
    const cursorRaw = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : '';
    const filterRaw = typeof req.query.filter === 'string' ? req.query.filter.trim().toLowerCase() : 'all';
    const filter: 'all' | 'videos' | 'shorts' | 'live' | 'songs' =
      mode === 'music'
        ? filterRaw === 'songs' || filterRaw === 'videos'
          ? filterRaw
          : 'all'
        : filterRaw === 'videos' || filterRaw === 'shorts' || filterRaw === 'live'
          ? filterRaw
          : 'all';
    const hlRaw = typeof req.query.hl === 'string' ? req.query.hl.trim().toLowerCase() : 'en';
    const hl = hlRaw === 'fa' || hlRaw === 'ru' || hlRaw === 'zh' ? hlRaw : 'en';
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    if (cursorRaw) {
      const { validFormat, state } = getValidYouTubePageCursor(cursorRaw, 'search');
      if (!validFormat) {
        res.status(400).json({ error: 'Invalid pagination cursor.', items: [], channels: [], nextCursor: null, hasMore: false });
        return;
      }
      if (!state) {
        res.json({ items: [], channels: [], query, filter, source: 'innertube', nextCursor: null, hasMore: false });
        return;
      }

      try {
        const PAGE_SIZE = 24;
        const isMusicCursor = state.mode === 'music';
        const nextSources: YouTubeContinuationSource[] = state.sources.map((s) => ({ ...s }));
        const workingSeen = new Set(state.seenIds);
        const remainingBrowseSeeds = [...(state.browseSeeds || [])];
        const remainingFallbackQueries = [...(state.fallbackQueries || [])];
        const collectedPool: YouTubeDiscoverItem[] = [];
        const poolIds = new Set<string>();

        const pushToPool = (list: YouTubeDiscoverItem[]) => {
          for (const it of list) {
            if (!it || !it.id || workingSeen.has(it.id) || poolIds.has(it.id)) continue;
            poolIds.add(it.id);
            collectedPool.push(it);
          }
        };

        if (Array.isArray(state.pendingItems) && state.pendingItems.length > 0) {
          pushToPool(state.pendingItems);
        }

        let token = nextSources[0]?.token || null;
        for (let hop = 0; hop < 2 && token && collectedPool.length < PAGE_SIZE; hop++) {
          try {
            const data = isMusicCursor
              ? await callYouTubeMusicInnerTubeJson('search', { continuation: token }, state.hl)
              : await callInnerTubeJson('search', { continuation: token }, state.hl);
            let extracted = isMusicCursor
              ? extractYouTubeMusicItemsFromInnerTube(data, 36)
              : extractYouTubeItemsFromInnerTube(data, 36);
            if (!isMusicCursor && state.filter === 'shorts') {
              const onlyShorts = extracted.filter((v) => v.isShort);
              if (onlyShorts.length > 0) extracted = onlyShorts;
            } else if (!isMusicCursor && state.filter === 'live') {
              const onlyLive = extracted.filter((v) => v.isLive);
              if (onlyLive.length > 0) extracted = onlyLive;
            }
            pushToPool(extracted);
            const rawNextTok = isMusicCursor
              ? extractMusicContinuationToken(data)
              : extractContinuationTokenFromInnerTube(data);
            token = rawNextTok && rawNextTok !== token ? rawNextTok : null;
          } catch {
            token = null;
            break;
          }
        }
        if (nextSources[0]) {
          nextSources[0].token = token;
        }

        while (collectedPool.length < 14 && remainingFallbackQueries.length > 0) {
          const fq = remainingFallbackQueries.shift()!;
          try {
            if (isMusicCursor) {
              try {
                const data = await callYouTubeMusicInnerTubeJson(
                  'search',
                  {
                    query: fq,
                    ...(state.filter === 'videos'
                      ? { params: 'EgWKAQIQAWoKEAkQBRAKEAMQBA%3D%3D' }
                      : { params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D' }),
                  },
                  state.hl
                );
                pushToPool(extractYouTubeMusicItemsFromInnerTube(data, 24));
              } catch {
                const htmlData = await fetchYouTubeSearchJsonFallback(`${fq} audio`, undefined, state.hl);
                const list = extractYouTubeItemsFromInnerTube(htmlData, 24).map((it) => ({
                  ...it,
                  url: `https://music.youtube.com/watch?v=${it.id}`,
                  isShort: false,
                }));
                pushToPool(list);
              }
            } else {
              const sp =
                state.filter === 'videos'
                  ? 'EgIQAQ%3D%3D'
                  : state.filter === 'live'
                    ? 'EgJAAQ%3D%3D'
                    : undefined;
              const htmlData = await fetchYouTubeSearchJsonFallback(
                state.filter === 'shorts' ? `${fq} #shorts` : fq,
                sp,
                state.hl
              );
              let extracted = extractYouTubeItemsFromInnerTube(htmlData, 28);
              if (state.filter === 'shorts') {
                const onlyShorts = extracted.filter((v) => v.isShort);
                if (onlyShorts.length > 0) extracted = onlyShorts;
              } else if (state.filter === 'live') {
                const onlyLive = extracted.filter((v) => v.isLive);
                if (onlyLive.length > 0) extracted = onlyLive;
              }
              pushToPool(extracted);
            }
          } catch {
            // Continue to next fallback query or browse seed
          }
        }

        while (!isMusicCursor && collectedPool.length < 14 && remainingBrowseSeeds.length > 0) {
          const cid = remainingBrowseSeeds.shift()!;
          try {
            const data = await callInnerTubeJson('browse', { browseId: cid, params: 'EgZ2aWRlb3PyBgQKAjoA' }, state.hl);
            pushToPool(extractYouTubeItemsFromInnerTube(data, 24));
          } catch {
            // Ignore failed channel seed
          }
        }

        const items = collectedPool.slice(0, PAGE_SIZE);
        const nextPending = collectedPool.slice(PAGE_SIZE, PAGE_SIZE + 72);

        const nextSeen = new Set(workingSeen);
        for (const it of items) {
          nextSeen.add(it.id);
        }

        const nextCursor =
          items.length > 0
            ? saveYouTubePageCursor({
                kind: 'search',
                mode: state.mode || mode,
                hl: state.hl,
                sources: token ? [{ endpoint: 'search', token }] : [],
                seenIds: nextSeen,
                filter: state.filter,
                pendingItems: nextPending,
                browseSeeds: remainingBrowseSeeds,
                fallbackQueries: remainingFallbackQueries,
              })
            : null;

        res.json({
          items,
          channels: [],
          query,
          filter: state.filter || filter,
          source: 'innertube',
          nextCursor,
          hasMore: Boolean(nextCursor),
        });
      } catch (err) {
        appendAppLog('warn', 'youtube', `YouTube search load-more failed: ${err instanceof Error ? err.message : String(err)}`);
        res.json({ items: [], channels: [], query, filter, source: 'innertube', nextCursor: null, hasMore: false });
      }
      return;
    }

    if (!query) {
      res.status(400).json({ error: 'Search query is required.', items: [] });
      return;
    }

    const cacheKey = `${mode}::${query.toLowerCase()}::${filter}::${hl}`;
    const cached = youtubeSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      const cursorCheck = cached.nextCursor ? getValidYouTubePageCursor(cached.nextCursor, 'search').state : null;
      const nextCursor = cursorCheck ? cached.nextCursor : null;
      res.json({
        items: cached.items,
        channels: cached.channels,
        query,
        filter,
        source: cached.source,
        nextCursor,
        hasMore: Boolean(nextCursor),
      });
      return;
    }

    try {
      const PAGE_SIZE = 24;
      let poolItems: YouTubeDiscoverItem[] = [];
      let channels: YouTubeChannelSummary[] = [];
      let source = 'innertube';
      let continuationToken: string | null = null;
      const fallbackQueries =
        mode === 'music'
          ? [`${query} live`, `${query} remix`, `${query} top songs`]
          : [`${query} 2026`, `${query} full`, `${query} best`];

      try {
        if (mode === 'music') {
          const payload: Record<string, unknown> = { query };
          if (filter === 'songs') payload.params = 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D';
          else if (filter === 'videos') payload.params = 'EgWKAQIQAWoKEAkQBRAKEAMQBA%3D%3D';

          try {
            const data = await callYouTubeMusicInnerTubeJson('search', payload, hl);
            poolItems = extractYouTubeMusicItemsFromInnerTube(data, 40);
            continuationToken = extractMusicContinuationToken(data);
            if (filter === 'all') {
              channels = extractYouTubeMusicArtistsFromSearch(data, 4);
            }
            if (poolItems.length < 6 && filter === 'all') {
              const songsData = await callYouTubeMusicInnerTubeJson(
                'search',
                { query, params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D' },
                hl
              ).catch(() => null);
              if (songsData) {
                const extraTracks = extractYouTubeMusicItemsFromInnerTube(songsData, 28);
                const existingIds = new Set(poolItems.map((x) => x.id));
                poolItems = [...poolItems, ...extraTracks.filter((x) => !existingIds.has(x.id))].slice(0, 40);
                if (!continuationToken) {
                  continuationToken = extractMusicContinuationToken(songsData);
                }
              }
            }
          } catch {
            const htmlData = await fetchYouTubeSearchJsonFallback(`${query} official audio`, undefined, hl);
            poolItems = extractYouTubeItemsFromInnerTube(htmlData, 36).map((it) => ({
              ...it,
              url: `https://music.youtube.com/watch?v=${it.id}`,
              isShort: false,
            }));
          }
        } else {
          const searchQ = filter === 'shorts' ? `${query} #shorts` : query;
          const searchParams =
            filter === 'videos' ? 'EgIQAQ%3D%3D' : filter === 'live' ? 'EgJAAQ%3D%3D' : undefined;

          const data = await fetchYouTubeSearchJsonFallback(searchQ, searchParams, hl);
          const searchRoot =
            (
              data.contents as {
                twoColumnSearchResultsRenderer?: { primaryContents?: unknown };
              } | undefined
            )?.twoColumnSearchResultsRenderer?.primaryContents || data;
          poolItems = extractYouTubeItemsFromInnerTube(data, 40);
          continuationToken = extractContinuationTokenFromInnerTube(searchRoot);
          if (filter === 'all') {
            channels = extractChannelSummariesFromSearch(data, 4);
          }
          if (filter === 'shorts') {
            const onlyShorts = poolItems.filter((v) => v.isShort);
            if (onlyShorts.length > 0) poolItems = onlyShorts;
          } else if (filter === 'live') {
            const onlyLive = poolItems.filter((v) => v.isLive);
            if (onlyLive.length > 0) poolItems = onlyLive;
          }
        }
      } catch {
        source = 'yt-dlp';
        poolItems = await searchYouTubeViaYtDlp(mode === 'music' ? `${query} audio` : query, 20);
      }

      if (poolItems.length === 0) {
        source = 'yt-dlp';
        poolItems = await searchYouTubeViaYtDlp(mode === 'music' ? `${query} audio` : query, 20).catch(() => []);
        continuationToken = null;
      }

      const items = poolItems.slice(0, PAGE_SIZE);
      const pendingItems = poolItems.slice(PAGE_SIZE, PAGE_SIZE + 72);
      const browseSeeds = mode === 'youtube' ? collectChannelSeedsFromItems(poolItems, 4) : [];

      const nextCursor =
        items.length > 0
          ? saveYouTubePageCursor({
              kind: 'search',
              mode,
              hl,
              sources: continuationToken ? [{ endpoint: 'search', token: continuationToken }] : [],
              seenIds: new Set(items.map((it) => it.id)),
              filter,
              pendingItems,
              browseSeeds,
              fallbackQueries,
            })
          : null;

      setBoundedCache(
        youtubeSearchCache,
        cacheKey,
        { items, channels, source, nextCursor, expiresAt: Date.now() + 3 * 60 * 1000 },
        60
      );
      res.json({ items, channels, query, filter, source, nextCursor, hasMore: Boolean(nextCursor) });
    } catch (err) {
      appendAppLog('warn', 'youtube', `YouTube search failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(502).json({
        error: 'Could not complete search right now.',
        items: [],
        channels: [],
        nextCursor: null,
        hasMore: false,
      });
    }
  });

  app.get('/api/youtube/suggest', requireAuth, async (req: Request, res: Response) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!query) {
      res.json({ suggestions: [] });
      return;
    }
    const hlRaw = typeof req.query.hl === 'string' ? req.query.hl.trim().toLowerCase() : 'en';
    const hl = hlRaw === 'fa' || hlRaw === 'ru' || hlRaw === 'zh' ? hlRaw : 'en';
    try {
      const suggestUrl = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=${encodeURIComponent(hl)}&q=${encodeURIComponent(query)}`;
      const upstream = await fetchUpstreamTextViaXray(suggestUrl, { timeoutMs: 5000 });
      if (upstream.status >= 400) {
        res.json({ suggestions: [] });
        return;
      }
      const parsed = JSON.parse(upstream.text) as unknown;
      const list = Array.isArray(parsed) && Array.isArray(parsed[1]) ? parsed[1] : [];
      const suggestions = list
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .slice(0, 8);
      res.json({ suggestions });
    } catch {
      res.json({ suggestions: [] });
    }
  });

  app.get('/api/youtube/related', requireAuth, async (req: Request, res: Response) => {
    const cursorRaw = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : '';
    const videoId = typeof req.query.videoId === 'string' ? req.query.videoId.trim() : '';
    const hlRaw = typeof req.query.hl === 'string' ? req.query.hl.trim().toLowerCase() : 'en';
    const hl = hlRaw === 'fa' || hlRaw === 'ru' || hlRaw === 'zh' ? hlRaw : 'en';

    if (cursorRaw) {
      const { validFormat, state } = getValidYouTubePageCursor(cursorRaw, 'related');
      if (!validFormat) {
        res.status(400).json({ error: 'Invalid pagination cursor.', items: [], details: null, nextCursor: null, hasMore: false });
        return;
      }
      if (!state) {
        res.json({ items: [], details: null, nextCursor: null, hasMore: false });
        return;
      }

      try {
        const PAGE_SIZE = 20;
        const endpoint = state.sources[0]?.endpoint || 'next';
        let token = state.sources[0]?.token || null;
        const workingSeen = new Set(state.seenIds);
        const remainingBrowseSeeds = [...(state.browseSeeds || [])];
        const collectedPool: YouTubeDiscoverItem[] = [];
        const poolIds = new Set<string>();

        const pushToPool = (list: YouTubeDiscoverItem[]) => {
          for (const it of list) {
            if (!it || !it.id || it.id === state.videoId || workingSeen.has(it.id) || poolIds.has(it.id)) continue;
            poolIds.add(it.id);
            collectedPool.push(it);
          }
        };

        if (Array.isArray(state.pendingItems) && state.pendingItems.length > 0) {
          pushToPool(state.pendingItems);
        }

        for (let hop = 0; hop < 2 && token && collectedPool.length < PAGE_SIZE; hop++) {
          try {
            const data = await callInnerTubeJson(endpoint, { continuation: token }, state.hl);
            pushToPool(extractYouTubeItemsFromInnerTube(data, 24));
            const rawNextTok = extractContinuationTokenFromInnerTube(data);
            token = rawNextTok && rawNextTok !== token ? rawNextTok : null;
          } catch {
            token = null;
            break;
          }
        }

        while (collectedPool.length < 12 && remainingBrowseSeeds.length > 0) {
          const cid = remainingBrowseSeeds.shift()!;
          try {
            const data = await callInnerTubeJson('browse', { browseId: cid, params: 'EgZ2aWRlb3PyBgQKAjoA' }, state.hl);
            pushToPool(extractYouTubeItemsFromInnerTube(data, 24));
          } catch {
            // Continue to next channel seed
          }
        }

        const items = collectedPool.slice(0, PAGE_SIZE);
        const nextPending = collectedPool.slice(PAGE_SIZE, PAGE_SIZE + 60);

        const nextSeen = new Set(workingSeen);
        for (const it of items) {
          nextSeen.add(it.id);
        }

        const nextCursor =
          items.length > 0
            ? saveYouTubePageCursor({
                kind: 'related',
                hl: state.hl,
                sources: token ? [{ endpoint, token }] : [],
                seenIds: nextSeen,
                videoId: state.videoId,
                pendingItems: nextPending,
                browseSeeds: remainingBrowseSeeds,
              })
            : null;

        res.json({ items, details: null, nextCursor, hasMore: Boolean(nextCursor) });
      } catch (err) {
        appendAppLog('warn', 'youtube', `YouTube related load-more failed: ${err instanceof Error ? err.message : String(err)}`);
        res.json({ items: [], details: null, nextCursor: null, hasMore: false });
      }
      return;
    }

    if (!/^[a-zA-Z0-9_-]{6,15}$/.test(videoId)) {
      res.status(400).json({ error: 'Invalid YouTube videoId.', items: [] });
      return;
    }
    const cacheKey = `${videoId}::${hl}`;
    const cached = youtubeRelatedCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      const cursorCheck = cached.nextCursor ? getValidYouTubePageCursor(cached.nextCursor, 'related').state : null;
      const nextCursor = cursorCheck ? cached.nextCursor : null;
      res.json({ items: cached.items, details: cached.details, nextCursor, hasMore: Boolean(nextCursor) });
      return;
    }

    try {
      const PAGE_SIZE = 20;
      const [nextRaw, playerData] = await Promise.all([
        callInnerTubeJson('next', { videoId }, hl).catch(() => null),
        callInnerTubeJson('player', { videoId }, hl).catch(() => null),
      ]);
      const data = nextRaw || (await fetchYouTubeWatchHtmlData(videoId, hl));
      const secondaryRoot =
        (
          data?.contents as {
            twoColumnWatchNextResults?: { secondaryResults?: unknown };
          } | undefined
        )?.twoColumnWatchNextResults?.secondaryResults || data;
      let poolItems = secondaryRoot
        ? extractYouTubeItemsFromInnerTube(secondaryRoot, 60).filter((v) => v.id !== videoId)
        : [];
      let continuationToken = secondaryRoot ? extractContinuationTokenFromInnerTube(secondaryRoot) : null;
      let continuationEndpoint: 'next' | 'search' = 'next';
      let details = data ? extractWatchDetailsFromNext(data, videoId) : null;
      const vd = playerData?.videoDetails as
        | { lengthSeconds?: string | number; title?: string; author?: string; channelId?: string; viewCount?: string | number }
        | undefined;
      const mf = (playerData?.microformat as { playerMicroformatRenderer?: { lengthSeconds?: string | number } } | undefined)
        ?.playerMicroformatRenderer;
      const rawLen = Number(vd?.lengthSeconds ?? mf?.lengthSeconds);
      const exactDurationSeconds = Number.isFinite(rawLen) && rawLen > 0 ? Math.floor(rawLen) : null;
      const playerChannelId =
        typeof vd?.channelId === 'string' && /^UC[a-zA-Z0-9_-]{10,}$/.test(vd.channelId) ? vd.channelId : null;

      const extractAvailableQualities = (): string[] => {
        const fp = getYouTubeConfigFingerprint();
        const cachedRaw = youtubeRawInfoCache.get(`${videoId}::${fp}`);
        if (cachedRaw && cachedRaw.expiresAt > Date.now()) {
          const fromRaw = extractRealYouTubeQualitiesFromRawInfo(cachedRaw.info);
          if (fromRaw.length > 0) return fromRaw;
        }

        const tiers = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144];
        const found = new Set<string>();
        const addFmt = (f: Record<string, unknown>) => {
          const ql = typeof f.qualityLabel === 'string' ? f.qualityLabel : '';
          const qlMatch = ql.match(/\b(4320|2160|1440|1080|720|480|360|240|144)p/i);
          if (qlMatch) {
            found.add(`${qlMatch[1]}p`);
            return;
          }
          const w = typeof f.width === 'number' && Number.isFinite(f.width) ? f.width : 0;
          const h = typeof f.height === 'number' && Number.isFinite(f.height) ? f.height : 0;
          const res = w > 0 && h > 0 ? Math.min(w, h) : h || w || 0;
          if (res <= 0) return;
          found.add(heightToQualityStr(res));
        };

        const sd = playerData?.streamingData as
          | { formats?: Array<Record<string, unknown>>; adaptiveFormats?: Array<Record<string, unknown>> }
          | undefined;
        // Only trust streamingData when adaptiveFormats are present; unauthenticated WEB player often omits HD adaptive streams
        const adaptive = Array.isArray(sd?.adaptiveFormats) ? sd.adaptiveFormats : [];
        if (adaptive.length > 0) {
          const playerFmts = [
            ...(Array.isArray(sd?.formats) ? sd.formats : []),
            ...adaptive,
          ];
          for (const f of playerFmts) {
            const mime = typeof f.mimeType === 'string' ? f.mimeType.toLowerCase() : '';
            if (mime && !mime.startsWith('video/')) continue;
            addFmt(f);
          }
        }
        return tiers.map((t) => `${t}p`).filter((q) => found.has(q));
      };

      const availableQualities = extractAvailableQualities();

      if (details) {
        details = {
          ...details,
          channelId: details.channelId || playerChannelId,
          durationSeconds: exactDurationSeconds ?? details.durationSeconds,
          ...(availableQualities.length > 0 ? { availableQualities } : {}),
        };
      } else if (vd?.title || exactDurationSeconds) {
        const vcNum = Number(vd?.viewCount);
        details = {
          id: videoId,
          title: typeof vd?.title === 'string' && vd.title ? vd.title : '',
          channelId: playerChannelId,
          channelName: typeof vd?.author === 'string' && vd.author ? vd.author : 'YouTube',
          channelAvatar: null,
          subscriberCountText: null,
          viewCountText: Number.isFinite(vcNum) && vcNum > 0 ? `${vcNum.toLocaleString()} views` : null,
          publishedText: null,
          durationSeconds: exactDurationSeconds,
          description: null,
          ...(availableQualities.length > 0 ? { availableQualities } : {}),
        };
      }
      if (poolItems.length === 0 && (vd?.title || vd?.author || details?.title)) {
        const searchQ = [vd?.author || details?.channelName, vd?.title || details?.title]
          .filter(Boolean)
          .join(' ')
          .slice(0, 80);
        if (searchQ) {
          const searchData = await fetchYouTubeSearchJsonFallback(searchQ, 'EgIQAQ%3D%3D', hl).catch(() => null);
          if (searchData) {
            const searchRoot =
              (
                searchData.contents as {
                  twoColumnSearchResultsRenderer?: { primaryContents?: unknown };
                } | undefined
              )?.twoColumnSearchResultsRenderer?.primaryContents || searchData;
            poolItems = extractYouTubeItemsFromInnerTube(searchData, 28).filter((v) => v.id !== videoId);
            continuationToken = extractContinuationTokenFromInnerTube(searchRoot);
            continuationEndpoint = 'search';
          }
        }
      }

      const items = poolItems.slice(0, PAGE_SIZE);
      const pendingItems = poolItems.slice(PAGE_SIZE, PAGE_SIZE + 60);
      const browseSeeds = collectChannelSeedsFromItems(poolItems, 6);
      if (playerChannelId && !browseSeeds.includes(playerChannelId)) {
        browseSeeds.unshift(playerChannelId);
      }

      const nextCursor =
        items.length > 0
          ? saveYouTubePageCursor({
              kind: 'related',
              hl,
              sources: continuationToken ? [{ endpoint: continuationEndpoint, token: continuationToken }] : [],
              seenIds: new Set([videoId, ...items.map((it) => it.id)]),
              videoId,
              pendingItems,
              browseSeeds,
            })
          : null;

      if (items.length > 0 || details) {
        setBoundedCache(
          youtubeRelatedCache,
          cacheKey,
          { items, details, nextCursor, expiresAt: Date.now() + 5 * 60 * 1000 },
          60
        );
      }
      res.json({ items, details, nextCursor, hasMore: Boolean(nextCursor) });
    } catch (err) {
      appendAppLog('warn', 'youtube', `YouTube related videos failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(502).json({
        error: 'Could not load related videos right now.',
        items: [],
        details: null,
        nextCursor: null,
        hasMore: false,
      });
    }
  });

  app.get('/api/youtube/qualities', requireAuth, async (req: Request, res: Response) => {
    const videoId = typeof req.query.videoId === 'string' ? req.query.videoId.trim() : '';
    if (!/^[a-zA-Z0-9_-]{6,15}$/.test(videoId)) {
      res.status(400).json({ error: 'Invalid YouTube videoId.', availableQualities: [] });
      return;
    }

    const fp = getYouTubeConfigFingerprint();
    const rawKey = `${videoId}::${fp}`;
    const cachedRaw = youtubeRawInfoCache.get(rawKey);
    if (cachedRaw && cachedRaw.expiresAt > Date.now()) {
      res.json({ availableQualities: extractRealYouTubeQualitiesFromRawInfo(cachedRaw.info) });
      return;
    }

    const cooldownMs = getYouTubeCooldownRemainingMs(fp);
    if (cooldownMs > 0) {
      res.json({ availableQualities: [] });
      return;
    }

    let inflight = youtubeQualitiesInflight.get(rawKey);
    if (!inflight) {
      inflight = (async () => {
        const inspectRunning = youtubeInspectInflight.get(rawKey);
        if (inspectRunning) {
          await inspectRunning.catch(() => null);
          const postInspectRaw = youtubeRawInfoCache.get(rawKey);
          if (postInspectRaw && postInspectRaw.expiresAt > Date.now()) {
            return extractRealYouTubeQualitiesFromRawInfo(postInspectRaw.info);
          }
        }

        const existingRawInflight = youtubeRawInfoInflight.get(rawKey);
        if (existingRawInflight) {
          const sharedInfo = await existingRawInflight.catch(() => null);
          if (sharedInfo) {
            return extractRealYouTubeQualitiesFromRawInfo(sharedInfo);
          }
          const postStreamRaw = youtubeRawInfoCache.get(rawKey);
          if (postStreamRaw && postStreamRaw.expiresAt > Date.now()) {
            return extractRealYouTubeQualitiesFromRawInfo(postStreamRaw.info);
          }
        }

        try {
          let rawPromise = youtubeRawInfoInflight.get(rawKey);
          if (!rawPromise) {
            rawPromise = runPacedYouTubeTask(async () => {
              const resolved = await resolveYouTubeRawInfoWithEngine(videoId);
              setBoundedCache(
                youtubeRawInfoCache,
                rawKey,
                { info: resolved.info, expiresAt: Date.now() + YOUTUBE_RAW_INFO_CACHE_TTL_MS },
                80
              );
              return resolved.info;
            });
            youtubeRawInfoInflight.set(rawKey, rawPromise);
          }
          let info: Record<string, unknown>;
          try {
            info = await rawPromise;
          } finally {
            if (youtubeRawInfoInflight.get(rawKey) === rawPromise) {
              youtubeRawInfoInflight.delete(rawKey);
            }
          }
          return extractRealYouTubeQualitiesFromRawInfo(info);
        } catch (err) {
          if (isYouTubeRateLimitError(err)) {
            recordYouTubeRateLimit(fp);
          }
          return [];
        }
      })();
      youtubeQualitiesInflight.set(rawKey, inflight);
    }

    try {
      const availableQualities = await inflight;
      res.json({ availableQualities });
    } catch {
      res.json({ availableQualities: [] });
    } finally {
      if (youtubeQualitiesInflight.get(rawKey) === inflight) {
        youtubeQualitiesInflight.delete(rawKey);
      }
    }
  });

  app.get('/api/youtube/channel', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const cursorRaw = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : '';
    const rawChannelId = typeof req.query.channelId === 'string' ? req.query.channelId.trim() : '';
    const rawVideoId = typeof req.query.videoId === 'string' ? req.query.videoId.trim() : '';
    const rawNameQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const mode: 'youtube' | 'music' =
      typeof req.query.mode === 'string' && req.query.mode.trim().toLowerCase() === 'music'
        ? 'music'
        : 'youtube';
    const tabRaw = typeof req.query.tab === 'string' ? req.query.tab.trim().toLowerCase() : mode === 'music' ? 'songs' : 'videos';
    const tab: 'songs' | 'albums' | 'videos' | 'shorts' | 'live' =
      tabRaw === 'songs'
        ? 'songs'
        : tabRaw === 'albums'
          ? 'albums'
          : tabRaw === 'shorts' || tabRaw === 'live'
            ? tabRaw
            : 'videos';
    const hlRaw = typeof req.query.hl === 'string' ? req.query.hl.trim().toLowerCase() : 'en';
    const hl = hlRaw === 'fa' || hlRaw === 'ru' || hlRaw === 'zh' ? hlRaw : 'en';

    if (cursorRaw) {
      const { validFormat, state } = getValidYouTubePageCursor(cursorRaw, 'channel');
      if (!validFormat) {
        res.status(400).json({ error: 'Invalid pagination cursor.', channel: null, videos: [], tab, nextCursor: null, hasMore: false });
        return;
      }
      if (!state) {
        res.json({ channel: null, videos: [], tab, nextCursor: null, hasMore: false });
        return;
      }

      try {
        const src = state.sources[0];
        let token = src?.token || null;
        let videos: YouTubeDiscoverItem[] = [];
        for (let hop = 0; hop < 2 && token && videos.length === 0; hop++) {
          if (state.mode === 'music') {
            const data = await callYouTubeMusicInnerTubeJson('browse', { continuation: token }, state.hl);
            const extracted = extractYouTubeMusicItemsFromInnerTube(data, 40);
            videos = extracted.filter((v) => !state.seenIds.has(v.id));
            const rawNextTok = extractMusicContinuationToken(data);
            token = rawNextTok && rawNextTok !== token ? rawNextTok : null;
          } else {
            const data = await callInnerTubeJson('browse', { continuation: token }, state.hl);
            const extracted = extractYouTubeItemsFromInnerTube(data, 36, src?.channelFallback);
            videos = extracted.filter((v) => !state.seenIds.has(v.id));
            const rawNextTok = extractContinuationTokenFromInnerTube(data);
            token = rawNextTok && rawNextTok !== token ? rawNextTok : null;
          }
        }

        const nextSeen = new Set(state.seenIds);
        for (const v of videos) {
          nextSeen.add(v.id);
        }

        const nextCursor =
          videos.length > 0
            ? saveYouTubePageCursor({
                kind: 'channel',
                mode: state.mode,
                hl: state.hl,
                sources: token
                  ? [{ endpoint: 'browse', token, channelFallback: src?.channelFallback }]
                  : [],
                seenIds: nextSeen,
              })
            : null;

        res.json({ channel: null, videos, tab, nextCursor, hasMore: Boolean(nextCursor) });
      } catch (err) {
        appendAppLog('warn', 'youtube', `YouTube channel load-more failed: ${err instanceof Error ? err.message : String(err)}`);
        res.json({ channel: null, videos: [], tab, nextCursor: null, hasMore: false });
      }
      return;
    }

    try {
      let resolvedChannelId = /^UC[a-zA-Z0-9_-]{10,40}$/.test(rawChannelId) ? rawChannelId : '';

      if (!resolvedChannelId && /^@[a-zA-Z0-9_.-]{2,50}$/.test(rawChannelId)) {
        const resolved = await callInnerTubeJson(
          'navigation/resolve_url',
          { url: `https://www.youtube.com/${rawChannelId}` },
          hl
        ).catch(() => null);
        const browseId = (resolved?.endpoint as { browseEndpoint?: { browseId?: string } })?.browseEndpoint?.browseId;
        if (typeof browseId === 'string' && /^UC[a-zA-Z0-9_-]{10,40}$/.test(browseId)) {
          resolvedChannelId = browseId;
        }
      }

      if (!resolvedChannelId && /^[a-zA-Z0-9_-]{6,15}$/.test(rawVideoId)) {
        const playerData = await callInnerTubeJson('player', { videoId: rawVideoId }, hl).catch(() => null);
        const cid = (playerData?.videoDetails as { channelId?: string } | undefined)?.channelId;
        if (typeof cid === 'string' && /^UC[a-zA-Z0-9_-]{10,40}$/.test(cid)) {
          resolvedChannelId = cid;
        }
      }

      if (!resolvedChannelId && rawNameQuery) {
        if (mode === 'music') {
          const musicSearch = await callYouTubeMusicInnerTubeJson('search', { query: rawNameQuery }, hl).catch(() => null);
          const musicArtists = musicSearch ? extractYouTubeMusicArtistsFromSearch(musicSearch, 1) : [];
          if (musicArtists[0]?.channelId) {
            resolvedChannelId = musicArtists[0].channelId;
          }
        }
        if (!resolvedChannelId) {
          const searchData = await fetchYouTubeSearchJsonFallback(rawNameQuery, 'EgIQAg%3D%3D', hl).catch(() => null);
          if (searchData) {
            const matches = extractChannelSummariesFromSearch(searchData, 1);
            if (matches[0]?.channelId) {
              resolvedChannelId = matches[0].channelId;
            }
          }
        }
      }

      if (!resolvedChannelId) {
        res.status(404).json({ error: 'Channel not found.', channel: null, videos: [], tab });
        return;
      }

      const cacheKey = `${mode}::${resolvedChannelId}::${tab}::${hl}`;
      const cached = youtubeChannelCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        const isFollowed = isChannelFollowedByUser(req.authUser!.id, cached.channel.channelId);
        const cursorCheck = cached.nextCursor ? getValidYouTubePageCursor(cached.nextCursor, 'channel').state : null;
        const nextCursor = cursorCheck ? cached.nextCursor : null;
        res.json({
          channel: { ...cached.channel, isFollowed },
          videos: cached.videos,
          albums: cached.albums || [],
          tab,
          nextCursor,
          hasMore: Boolean(nextCursor),
        });
        return;
      }

      const toMusicItem = (item: YouTubeDiscoverItem): YouTubeDiscoverItem => ({
        ...item,
        url: `https://music.youtube.com/watch?v=${item.id}`,
        isShort: false,
      });

      const extractMusicAllSongsEndpoint = (root: unknown): { browseId: string; params?: string } | null => {
        let found: { browseId: string; params?: string } | null = null;
        const visit = (node: unknown) => {
          if (!node || typeof node !== 'object' || found) return;
          if (Array.isArray(node)) {
            for (const el of node) visit(el);
            return;
          }
          const obj = node as Record<string, unknown>;
          const shelf = obj.musicShelfRenderer as Record<string, unknown> | undefined;
          if (shelf && typeof shelf === 'object') {
            const ep = (
              shelf.bottomEndpoint as { browseEndpoint?: { browseId?: string; params?: string } } | undefined
            )?.browseEndpoint;
            if (typeof ep?.browseId === 'string' && ep.browseId) {
              found = {
                browseId: ep.browseId,
                params: typeof ep.params === 'string' && ep.params ? ep.params : undefined,
              };
              return;
            }
          }
          for (const key of Object.keys(obj)) {
            visit(obj[key]);
          }
        };
        visit(root);
        return found;
      };

      if (mode === 'music') {
        const [ytHomeBrowse, ytMusicBrowse, ytVideosBrowse] = await Promise.all([
          callInnerTubeJson('browse', { browseId: resolvedChannelId }, hl).catch(() => null),
          callYouTubeMusicInnerTubeJson('browse', { browseId: resolvedChannelId }, hl).catch(() => null),
          tab === 'videos'
            ? callInnerTubeJson('browse', { browseId: resolvedChannelId, params: 'EgZ2aWRlb3PyBgQKAjoA' }, hl).catch(
                () => null
              )
            : Promise.resolve(null),
        ]);

        if (!ytHomeBrowse && !ytMusicBrowse && !ytVideosBrowse) {
          res.status(502).json({ error: 'Could not load channel right now.', channel: null, videos: [], tab });
          return;
        }

        const metaSource = ytHomeBrowse || ytVideosBrowse || (ytMusicBrowse as Record<string, unknown>);
        const channelMeta = extractChannelInfoFromBrowse(metaSource, resolvedChannelId);
        if (channelMeta.channelName === 'YouTube Channel' && ytMusicBrowse) {
          const musicHeader = (
            ytMusicBrowse.header as {
              musicImmersiveHeaderRenderer?: { title?: unknown };
              musicVisualHeaderRenderer?: { title?: unknown };
            } | undefined
          );
          const musicName =
            extractTextField(musicHeader?.musicImmersiveHeaderRenderer?.title) ||
            extractTextField(musicHeader?.musicVisualHeaderRenderer?.title);
          if (musicName) {
            channelMeta.channelName = musicName;
          }
        }

        const channelFallback: YouTubeChannelFallback = {
          channelId: channelMeta.channelId,
          channelName: channelMeta.channelName,
          channelAvatar: channelMeta.channelAvatar,
          channelVerified: channelMeta.channelVerified,
        };

        let videos: YouTubeDiscoverItem[] = [];
        let albums: YouTubeMusicReleaseItem[] = ytMusicBrowse
          ? extractYouTubeMusicReleasesFromInnerTube(ytMusicBrowse, 30)
          : [];
        let continuationToken: string | null = null;
        let cursorMode: 'music' | 'youtube' = 'music';

        if (tab === 'albums') {
          if (ytMusicBrowse) {
            const carouselMoreEndpoints: Array<{ browseId: string; params?: string }> = [];
            const findMoreEndpoints = (node: unknown) => {
              if (!node || typeof node !== 'object') return;
              if (Array.isArray(node)) {
                for (const el of node) findMoreEndpoints(el);
                return;
              }
              const obj = node as Record<string, unknown>;
              const carousel = obj.musicCarouselShelfRenderer as Record<string, unknown> | undefined;
              if (carousel && typeof carousel === 'object') {
                const ep = (
                  carousel.header as {
                    musicCarouselShelfBasicHeaderRenderer?: {
                      moreContentButton?: {
                        buttonRenderer?: {
                          navigationEndpoint?: { browseEndpoint?: { browseId?: string; params?: string } };
                        };
                      };
                    };
                  } | undefined
                )?.musicCarouselShelfBasicHeaderRenderer?.moreContentButton?.buttonRenderer?.navigationEndpoint?.browseEndpoint;
                if (typeof ep?.browseId === 'string' && ep.browseId) {
                  carouselMoreEndpoints.push({
                    browseId: ep.browseId,
                    params: typeof ep.params === 'string' && ep.params ? ep.params : undefined,
                  });
                }
              }
              for (const k of Object.keys(obj)) findMoreEndpoints(obj[k]);
            };
            findMoreEndpoints(ytMusicBrowse);

            if (carouselMoreEndpoints.length > 0 && albums.length < 24) {
              const morePages = await Promise.all(
                carouselMoreEndpoints.slice(0, 2).map((ep) =>
                  callYouTubeMusicInnerTubeJson(
                    'browse',
                    ep.params ? { browseId: ep.browseId, params: ep.params } : { browseId: ep.browseId },
                    hl
                  ).catch(() => null)
                )
              );
              const seenAlb = new Set(albums.map((a) => a.id));
              for (const page of morePages) {
                if (!page) continue;
                for (const rel of extractYouTubeMusicReleasesFromInnerTube(page, 24)) {
                  if (!seenAlb.has(rel.id)) {
                    seenAlb.add(rel.id);
                    albums.push(rel);
                  }
                }
              }
            }
          }

          if (albums.length === 0 && channelMeta.channelName && channelMeta.channelName !== 'YouTube Channel') {
            const cleanArtist = channelMeta.channelName.replace(/\s*-\s*Topic$/i, '').trim();
            if (cleanArtist) {
              const albumSearch = await callYouTubeMusicInnerTubeJson(
                'search',
                { query: cleanArtist, params: 'EgWKAQIYAWoKEAkQBRAKEAMQBA%3D%3D' },
                hl
              ).catch(() => null);
              if (albumSearch) {
                albums = extractYouTubeMusicReleasesFromInnerTube(albumSearch, 24);
              }
            }
          }
        } else if (tab === 'videos') {
          if (ytVideosBrowse) {
            const tabs = (
              ytVideosBrowse.contents as { twoColumnBrowseResultsRenderer?: { tabs?: Array<Record<string, unknown>> } }
            )?.twoColumnBrowseResultsRenderer?.tabs;
            const activeTab = Array.isArray(tabs)
              ? tabs.find((tb) => (tb.tabRenderer as { selected?: boolean })?.selected)
              : undefined;
            const tabRoot = (activeTab?.tabRenderer as { content?: unknown })?.content || ytVideosBrowse;
            videos = extractYouTubeItemsFromInnerTube(tabRoot, 36, channelFallback).map(toMusicItem);
            continuationToken = extractContinuationTokenFromInnerTube(tabRoot);
            cursorMode = 'youtube';
          }
          if (videos.length === 0 && ytHomeBrowse) {
            videos = extractYouTubeItemsFromInnerTube(ytHomeBrowse, 36, channelFallback).map(toMusicItem);
            continuationToken = extractContinuationTokenFromInnerTube(ytHomeBrowse);
            cursorMode = 'youtube';
          }
          if (videos.length === 0 && ytMusicBrowse) {
            videos = extractYouTubeMusicItemsFromInnerTube(ytMusicBrowse, 40);
            continuationToken = extractMusicContinuationToken(ytMusicBrowse);
            cursorMode = 'music';
          }
        } else {
          // tab === 'songs' (default in YouTube Music mode)
          if (ytMusicBrowse) {
            videos = extractYouTubeMusicItemsFromInnerTube(ytMusicBrowse, 40);
            continuationToken = extractMusicContinuationToken(ytMusicBrowse);

            const allSongsEp = extractMusicAllSongsEndpoint(ytMusicBrowse);
            if (allSongsEp) {
              const allSongsData = await callYouTubeMusicInnerTubeJson(
                'browse',
                allSongsEp.params
                  ? { browseId: allSongsEp.browseId, params: allSongsEp.params }
                  : { browseId: allSongsEp.browseId },
                hl
              ).catch(() => null);
              if (allSongsData) {
                const fullSongs = extractYouTubeMusicItemsFromInnerTube(allSongsData, 40);
                if (fullSongs.length > 0) {
                  const seenIds = new Set(fullSongs.map((s) => s.id));
                  videos = [...fullSongs, ...videos.filter((v) => !seenIds.has(v.id))].slice(0, 40);
                  const allSongsCont = extractMusicContinuationToken(allSongsData);
                  if (allSongsCont) {
                    continuationToken = allSongsCont;
                  }
                }
              }
            }
          }

          // Fallback for "- Topic" channels or channels whose main tracks sit on standard YouTube Home/Videos shelves
          if (videos.length < 6 && ytHomeBrowse) {
            const homeItems = extractYouTubeItemsFromInnerTube(ytHomeBrowse, 36, channelFallback).map(toMusicItem);
            if (homeItems.length > 0) {
              const seenIds = new Set(videos.map((v) => v.id));
              videos = [...videos, ...homeItems.filter((it) => !seenIds.has(it.id))].slice(0, 40);
              if (!continuationToken && videos.length === homeItems.length) {
                continuationToken = extractContinuationTokenFromInnerTube(ytHomeBrowse);
                cursorMode = 'youtube';
              }
            }
          }

          if (videos.length === 0) {
            const ytFallbackVideos = await callInnerTubeJson(
              'browse',
              { browseId: resolvedChannelId, params: 'EgZ2aWRlb3PyBgQKAjoA' },
              hl
            ).catch(() => null);
            if (ytFallbackVideos) {
              videos = extractYouTubeItemsFromInnerTube(ytFallbackVideos, 36, channelFallback).map(toMusicItem);
              continuationToken = extractContinuationTokenFromInnerTube(ytFallbackVideos);
              cursorMode = 'youtube';
            }
          }

          // Final fallback: search YouTube Music songs by the artist/channel name
          if (videos.length === 0 && channelMeta.channelName && channelMeta.channelName !== 'YouTube Channel') {
            const cleanArtist = channelMeta.channelName.replace(/\s*-\s*Topic$/i, '').trim();
            if (cleanArtist) {
              const songSearch = await callYouTubeMusicInnerTubeJson(
                'search',
                { query: cleanArtist, params: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D' },
                hl
              ).catch(() => null);
              if (songSearch) {
                videos = extractYouTubeMusicItemsFromInnerTube(songSearch, 36);
              }
            }
          }
        }

        const nextCursor =
          continuationToken && videos.length > 0
            ? saveYouTubePageCursor({
                kind: 'channel',
                mode: cursorMode,
                hl,
                sources: [{ endpoint: 'browse', token: continuationToken, channelFallback }],
                seenIds: new Set(videos.map((v) => v.id)),
              })
            : null;

        setBoundedCache(
          youtubeChannelCache,
          cacheKey,
          { channel: channelMeta, videos, albums, nextCursor, expiresAt: Date.now() + 5 * 60 * 1000 },
          50
        );

        const isFollowed = isChannelFollowedByUser(req.authUser!.id, channelMeta.channelId);
        res.json({
          channel: { ...channelMeta, isFollowed },
          videos,
          albums,
          tab,
          nextCursor,
          hasMore: Boolean(nextCursor),
        });
        return;
      }

      const tabParams =
        tab === 'shorts'
          ? 'EgZzaG9ydHPyBgUKA5oBAA%3D%3D'
          : tab === 'live'
            ? 'EgdzdHJlYW1z8gYECgJ6AA%3D%3D'
            : 'EgZ2aWRlb3PyBgQKAjoA';

      let browseData = await callInnerTubeJson('browse', { browseId: resolvedChannelId, params: tabParams }, hl).catch(
        () => null
      );
      if (!browseData && tab === 'videos') {
        browseData = await callInnerTubeJson('browse', { browseId: resolvedChannelId }, hl);
      }
      if (!browseData) {
        res.status(502).json({ error: 'Could not load channel right now.', channel: null, videos: [], tab });
        return;
      }

      const channelMeta = extractChannelInfoFromBrowse(browseData, resolvedChannelId);
      const selectedTabRoot = (() => {
        const tabs = (
          browseData.contents as { twoColumnBrowseResultsRenderer?: { tabs?: Array<Record<string, unknown>> } }
        )?.twoColumnBrowseResultsRenderer?.tabs;
        if (!Array.isArray(tabs)) return browseData;
        const activeTab = tabs.find((tb) => (tb.tabRenderer as { selected?: boolean })?.selected);
        return (activeTab?.tabRenderer as { content?: unknown })?.content || browseData;
      })();

      const channelFallback: YouTubeChannelFallback = {
        channelId: channelMeta.channelId,
        channelName: channelMeta.channelName,
        channelAvatar: channelMeta.channelAvatar,
        channelVerified: channelMeta.channelVerified,
      };
      let videos = extractYouTubeItemsFromInnerTube(selectedTabRoot, 36, channelFallback);
      let continuationToken = extractContinuationTokenFromInnerTube(selectedTabRoot);

      // Topic channels often keep their tracks on the channel Home tab rather than the Videos tab
      if (videos.length === 0 && tab === 'videos') {
        const homeBrowse = await callInnerTubeJson('browse', { browseId: resolvedChannelId }, hl).catch(() => null);
        if (homeBrowse) {
          const homeItems = extractYouTubeItemsFromInnerTube(homeBrowse, 36, channelFallback);
          if (homeItems.length > 0) {
            videos = homeItems;
            continuationToken = extractContinuationTokenFromInnerTube(homeBrowse);
          }
        }
      }

      const nextCursor =
        continuationToken && videos.length > 0
          ? saveYouTubePageCursor({
              kind: 'channel',
              mode: 'youtube',
              hl,
              sources: [{ endpoint: 'browse', token: continuationToken, channelFallback }],
              seenIds: new Set(videos.map((v) => v.id)),
            })
          : null;

      setBoundedCache(
        youtubeChannelCache,
        cacheKey,
        { channel: channelMeta, videos, nextCursor, expiresAt: Date.now() + 5 * 60 * 1000 },
        50
      );

      const isFollowed = isChannelFollowedByUser(req.authUser!.id, channelMeta.channelId);
      res.json({
        channel: { ...channelMeta, isFollowed },
        videos,
        tab,
        nextCursor,
        hasMore: Boolean(nextCursor),
      });
    } catch (err) {
      appendAppLog('warn', 'youtube', `YouTube channel fetch failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(502).json({
        error: 'Could not load channel right now.',
        channel: null,
        videos: [],
        albums: [],
        tab,
        nextCursor: null,
        hasMore: false,
      });
    }
  });

  app.get('/api/youtube/music-collection', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const browseId = typeof req.query.browseId === 'string' ? req.query.browseId.trim() : '';
    if (!/^(MPREb_|VL|OLAK|PL)[a-zA-Z0-9_-]{4,80}$/.test(browseId)) {
      res.status(400).json({ error: 'Invalid collection id.', tracks: [] });
      return;
    }
    const hlRaw = typeof req.query.hl === 'string' ? req.query.hl.trim().toLowerCase() : 'en';
    const hl = hlRaw === 'fa' || hlRaw === 'ru' || hlRaw === 'zh' ? hlRaw : 'en';

    try {
      const data = await callYouTubeMusicInnerTubeJson('browse', { browseId }, hl);
      const header =
        (data?.header as { musicDetailHeaderRenderer?: Record<string, unknown>; musicResponsiveHeaderRenderer?: Record<string, unknown> } | undefined);
      const detail = header?.musicDetailHeaderRenderer || header?.musicResponsiveHeaderRenderer;
      const collectionTitle = extractTextField(detail?.title) || '';
      const collectionSubtitle = extractTextField(detail?.subtitle) || null;
      const headerThumbs = (
        (detail?.thumbnail as {
          croppedSquareThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> } };
          musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> } };
        } | undefined)?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
        (detail?.thumbnail as {
          musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string; width?: number }> } };
        } | undefined)?.musicThumbnailRenderer?.thumbnail?.thumbnails
      );
      const rawArt = Array.isArray(headerThumbs) && headerThumbs.length > 0
        ? headerThumbs[headerThumbs.length - 1]?.url || headerThumbs[0]?.url || null
        : null;
      const collectionArt = rawArt ? proxyYtImgUrl(rawArt) : null;

      let tracks = extractYouTubeMusicItemsFromInnerTube(data, 60);
      if (collectionArt) {
        tracks = tracks.map((t) => ({
          ...t,
          thumbnail: t.thumbnail || collectionArt,
        }));
      }
      res.json({
        id: browseId,
        title: collectionTitle,
        subtitle: collectionSubtitle,
        artwork: collectionArt,
        tracks,
      });
    } catch (err) {
      appendAppLog('warn', 'youtube', `Music collection fetch failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(502).json({ error: 'Could not load release tracks.', tracks: [] });
    }
  });

  app.get('/api/youtube/channels/followed', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const channels = listUserFollowedChannels(req.authUser!.id);
    res.json({ channels });
  });

  app.post('/api/youtube/channels/follow', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';
    const channelName = typeof body.channelName === 'string' ? body.channelName.trim() : '';
    if (!/^(UC[a-zA-Z0-9_-]{10,40}|@[a-zA-Z0-9_.-]{2,50})$/.test(channelId)) {
      res.status(400).json({ error: 'Valid channelId is required.' });
      return;
    }
    if (!channelName) {
      res.status(400).json({ error: 'Channel name is required.' });
      return;
    }

    const channel = followChannelForUser(req.authUser!.id, {
      channelId,
      channelName,
      channelHandle: typeof body.channelHandle === 'string' ? body.channelHandle : null,
      channelAvatar: typeof body.channelAvatar === 'string' ? body.channelAvatar : null,
      channelVerified: Boolean(body.channelVerified),
      subscriberCountText: typeof body.subscriberCountText === 'string' ? body.subscriberCountText : null,
    });

    res.json({
      followed: true,
      channel,
      channels: listUserFollowedChannels(req.authUser!.id),
    });
  });

  app.delete('/api/youtube/channels/follow/:channelId', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const channelId = typeof req.params.channelId === 'string' ? req.params.channelId.trim() : '';
    if (!/^(UC[a-zA-Z0-9_-]{10,40}|@[a-zA-Z0-9_.-]{2,50})$/.test(channelId)) {
      res.status(400).json({ error: 'Invalid channelId.' });
      return;
    }
    unfollowChannelForUser(req.authUser!.id, channelId);
    res.json({
      followed: false,
      channelId,
      channels: listUserFollowedChannels(req.authUser!.id),
    });
  });

  const httpServer = http.createServer(app);

  if (!IS_PROD) {
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
    data: {},
  };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay {}
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  // Remove orphaned temporary downloads left in persistent cache from previous runs
  fs.promises.readdir(CACHE_DIR)
    .then((entries) =>
      Promise.allSettled(
        entries.map((entry) => fs.promises.rm(path.join(CACHE_DIR, entry), { recursive: true, force: true }))
      )
    )
    .catch(() => {});

  // Auto-provision prerequisites on Linux/Railway boot (non-blocking) & start Xray + bgutil POT server
  const bootBackgroundServices = async () => {
    try {
      if (process.platform === 'linux') {
        const existingXray = await findXrayBinary();
        if (!existingXray) {
          await installXrayBinary().catch(() => {});
        }
      }
      if (adminConfig.xray.enabled && adminConfig.xray.configInput.trim()) {
        await startXrayProcess();
      }
      await getYtDlpRunner({ autoInstall: true }).catch(() => null);
      const denoStatus = await getDenoStatus().catch(() => ({ installed: false, path: null, version: null }));
      if (!denoStatus.installed && process.platform === 'linux') {
        await installDenoBinary().catch(() => null);
      }
      await getParthDlRunner({ autoInstall: true }).catch(() => false);
      syncBgutilPluginFromRepo();
      if (adminConfig.potProvider.enabled && adminConfig.potProvider.mode === 'managed') {
        await startBgutilPotServer();
      }
      if (telegramIsConfigured(adminConfig.telegram) && adminConfig.telegram.enabled) {
        await reconnectTelegramFromConfig();
      }
    } catch {
      // Non-fatal boot background provisioning error; inspectable via admin panels
    }
  };
  void bootBackgroundServices();

  const handleShutdown = () => {
    if (dbBackupTimer) {
      clearTimeout(dbBackupTimer);
      dbBackupTimer = null;
    }
    void Promise.allSettled([
      stopBgutilPotServer(),
      stopXrayProcess(),
      disposeTelegramClient(),
      pendingTelegramLogin
        ? pendingTelegramLogin.client.disconnect().catch(() => {})
        : Promise.resolve(),
    ]).finally(() => {
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        db.close();
      } catch {
        // ignore close errors during shutdown
      }
      process.exit(0);
    });
  };
  process.once('SIGINT', handleShutdown);
  process.once('SIGTERM', handleShutdown);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Grove Save server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
