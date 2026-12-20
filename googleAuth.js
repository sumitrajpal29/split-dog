import { UserError } from './errors.js';
import { Linking, Platform } from 'react-native';
import { isRunningInExpoGo } from 'expo';
import * as WebBrowser from 'expo-web-browser';
import { supabase } from './supabaseClient';

const nativeReturn = 'com.splitdog.app://auth/callback';
const returnUrl = () => Platform.OS === 'web' ? window.location.origin + '/' : nativeReturn;

async function finishGoogleSignIn(raw) {
  if (!raw) return;
  const url = new URL(raw);
  if (url.href.split(/[?#]/)[0] !== returnUrl()) return;
  const cancelled = url.searchParams.get('error') === 'access_denied';
  const issue = url.searchParams.get('error_description') || url.searchParams.get('error');
  const code = url.searchParams.get('code');
  if (!code && !issue) return;
  if (Platform.OS === 'web') {
    for (const key of ['code', 'error', 'error_code', 'error_description']) url.searchParams.delete(key);
    window.history.replaceState(window.history.state, '', url.pathname + url.search);
  }
  if (issue) throw new UserError(cancelled
    ? 'Google sign-in was cancelled. Try again when you’re ready.'
    : 'Google couldn’t finish signing you in. Start a new sign-in.');
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) throw error;
}

export async function resumeGoogleSignIn() {
  if (!supabase) return;
  const raw = Platform.OS === 'web' ? window.location.href : await Linking.getInitialURL();
  await finishGoogleSignIn(raw);
}

export async function signInWithGoogle() {
  const web = Platform.OS === 'web';
  if (!web && isRunningInExpoGo()) {
    throw new UserError('Use the Split Dog mobile build or web app for Google sign-in.');
  }
  const redirectTo = returnUrl();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google', options: { redirectTo, skipBrowserRedirect: !web },
  });
  if (error) throw error;
  if (!web) {
    const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
    if (result.type === 'success') await finishGoogleSignIn(result.url);
  }
}
