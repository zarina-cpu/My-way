import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
// Linking used in parseOAuthCallbackUrl

import { API_URL } from './api';

WebBrowser.maybeCompleteAuthSession();

/** Standalone / dev build: must match backend MOBILE_OAUTH_REDIRECT (myway://oauth). */
const APP_OAUTH_REDIRECT =
  process.env.EXPO_PUBLIC_OAUTH_REDIRECT || 'myway://oauth';

export function getAppOAuthRedirectUri(): string {
  return APP_OAUTH_REDIRECT;
}

export async function startOAuthLogin(provider: string): Promise<{ type: string; url?: string }> {
  const authUrl = `${API_URL}/api/auth/${provider}?return_to=app`;
  return WebBrowser.openAuthSessionAsync(authUrl, APP_OAUTH_REDIRECT);
}

export function parseOAuthCallbackUrl(url: string): {
  token?: string;
  error?: string;
} {
  const parsed = Linking.parse(url);
  const token =
    (parsed.queryParams?.oauth_token as string) ||
    (parsed.queryParams?.token as string) ||
    undefined;
  const error = (parsed.queryParams?.oauth_error as string) || undefined;
  return { token, error };
}
