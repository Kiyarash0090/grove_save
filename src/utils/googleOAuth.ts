const TG_WEBAPP_SESSION_KEY = 'grove_tg_webapp';
const GOOGLE_OAUTH_STATE_KEY = 'grove_google_oauth_state';

export interface TelegramWebAppHandle {
  initData?: string;
  platform?: string;
  ready?: () => void;
  expand?: () => void;
  openLink?: (url: string, options?: { try_instant_view?: boolean }) => void;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppHandle;
    };
    TelegramWebviewProxy?: {
      postEvent?: (eventType: string, eventData?: string) => void;
    };
  }
}

export function isInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function detectTelegramMiniApp(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    const hasTgParams = /tgWebAppData=|tgWebAppPlatform=|tgWebAppVersion=/i.test(`${hash}&${search}`);
    const hasProxy = Boolean(window.TelegramWebviewProxy || window.Telegram?.WebApp?.initData);
    const hasTgPlatform = Boolean(
      window.Telegram?.WebApp?.platform && window.Telegram.WebApp.platform !== 'unknown'
    );
    const hasTgUa = /Telegram/i.test(navigator.userAgent || '');

    if (hasTgParams || hasProxy || hasTgPlatform || hasTgUa) {
      try {
        sessionStorage.setItem(TG_WEBAPP_SESSION_KEY, '1');
      } catch {
        // Ignore storage errors in strict WebViews
      }
      return true;
    }

    return sessionStorage.getItem(TG_WEBAPP_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

export function initTelegramMiniAppShell(): void {
  if (typeof window === 'undefined' || !detectTelegramMiniApp()) return;

  const notifyReady = () => {
    try {
      window.Telegram?.WebApp?.ready?.();
      window.Telegram?.WebApp?.expand?.();
    } catch {
      // Ignore WebApp bridge errors
    }
  };

  if (window.Telegram?.WebApp) {
    notifyReady();
    return;
  }

  const existing = document.querySelector<HTMLScriptElement>(
    'script[src="https://telegram.org/js/telegram-web-app.js"]'
  );
  if (existing) {
    existing.addEventListener('load', notifyReady, { once: true });
    return;
  }

  const script = document.createElement('script');
  script.src = 'https://telegram.org/js/telegram-web-app.js';
  script.async = true;
  script.onload = notifyReady;
  document.head.appendChild(script);
}

export function isEmbeddedWebViewOrStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isWebView =
    /\bwv\b|FBAN|FBAV|Instagram|Line|MicroMessenger|Telegram|WebView/i.test(ua) ||
    (/iPhone|iPad|iPod/i.test(ua) && !/Safari/i.test(ua));
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return isWebView || isStandalone;
}

export function shouldUseGoogleRedirectFlow(): boolean {
  if (typeof window === 'undefined') return false;
  if (isInIframe()) {
    // Google blocks accounts.google.com inside iframes via X-Frame-Options: DENY.
    return false;
  }
  return detectTelegramMiniApp() || isEmbeddedWebViewOrStandalone();
}

export function resolveGoogleRedirectUri(configuredRedirectUri?: string | null): string {
  if (configuredRedirectUri && configuredRedirectUri.trim()) {
    try {
      const parsed = new URL(configuredRedirectUri.trim());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch {
      // Fall back to current origin
    }
  }
  return `${window.location.origin}/`;
}

function generateOAuthStateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function startGoogleRedirectAuth(
  clientId: string,
  configuredRedirectUri?: string | null
): void {
  const state = generateOAuthStateNonce();
  try {
    sessionStorage.setItem(GOOGLE_OAUTH_STATE_KEY, state);
  } catch {
    // Proceed even if sessionStorage is restricted; callback will still check state if stored
  }

  const redirectUri = resolveGoogleRedirectUri(configuredRedirectUri);
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'token');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('include_granted_scopes', 'true');
  authUrl.searchParams.set('prompt', 'select_account');
  authUrl.searchParams.set('state', state);

  window.location.assign(authUrl.toString());
}

export interface GoogleRedirectResult {
  accessToken?: string;
  error?: string;
}

export function consumeGoogleOAuthRedirectResult(): GoogleRedirectResult | null {
  if (typeof window === 'undefined') return null;

  const rawHash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
  const hashParams = new URLSearchParams(rawHash);
  const searchParams = new URLSearchParams(window.location.search);

  const accessToken = hashParams.get('access_token');
  const hashError = hashParams.get('error');
  const queryError = searchParams.get('error');
  const returnedState = hashParams.get('state') || searchParams.get('state');

  const isGoogleOAuthCallback =
    Boolean(accessToken) ||
    (Boolean(hashError) && Boolean(returnedState)) ||
    (Boolean(queryError) && Boolean(returnedState));

  if (!isGoogleOAuthCallback) {
    return null;
  }

  let expectedState: string | null = null;
  try {
    expectedState = sessionStorage.getItem(GOOGLE_OAUTH_STATE_KEY);
    sessionStorage.removeItem(GOOGLE_OAUTH_STATE_KEY);
  } catch {
    expectedState = null;
  }

  // Strip OAuth tokens/errors from URL bar immediately while preserving any non-OAuth query params
  const cleanSearch = new URLSearchParams(window.location.search);
  cleanSearch.delete('error');
  cleanSearch.delete('state');
  const nextSearch = cleanSearch.toString();
  const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`;
  window.history.replaceState(window.history.state, '', cleanUrl);

  if (!expectedState || !returnedState || expectedState !== returnedState) {
    return { error: 'Google sign-in session could not be verified. Please try again.' };
  }

  const oauthError = hashError || queryError;
  if (oauthError) {
    if (oauthError === 'access_denied') {
      return { error: '' };
    }
    return { error: `Google sign-in failed (${oauthError}).` };
  }

  if (accessToken) {
    return { accessToken };
  }

  return null;
}
