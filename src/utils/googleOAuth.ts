export function consumeGoogleOAuthRedirectResult(): { accessToken?: string; error?: string } | null {
  return null;
}

export function initTelegramMiniAppShell(): void {}

export function isInIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function shouldUseGoogleRedirectFlow(): boolean {
  return false;
}

export function startGoogleRedirectAuth(_clientId?: string | null, _redirectUri?: string | null): void {}


