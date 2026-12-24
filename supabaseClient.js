import { clearPhotoCache } from './spendPhotos';
import { UserError } from './errors.js';
import 'react-native-url-polyfill/auto';
import './authCrypto';
import { createClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Platform } from 'react-native';
import { supabaseConfig } from './supabaseStatus';

export const supabase = supabaseConfig ? createClient(supabaseConfig.url, supabaseConfig.publishableKey, {
  auth: {
    ...(Platform.OS !== 'web' ? { storage: AsyncStorage, autoRefreshToken: false } : {}),
    flowType: 'pkce',
    persistSession: true,
    detectSessionInUrl: false,
  },
}) : null;

export function watchSession(onChange) {
  if (!supabase) return;
  const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
    clearPhotoCache();
    onChange(session);
  });
  let appStateSubscription;
  if (Platform.OS !== 'web') {
    const syncRefresh = state => {
      if (state === 'active') void supabase.auth.startAutoRefresh();
      else void supabase.auth.stopAutoRefresh();
    };
    appStateSubscription = AppState.addEventListener('change', syncRefresh);
    syncRefresh(AppState.currentState);
  }
  return () => {
    subscription.unsubscribe();
    if (appStateSubscription) {
      appStateSubscription.remove();
      void supabase.auth.stopAutoRefresh();
    }
  };
}

// Pin mutations started by one account to its token throughout the operation.
export async function clientForAccount(owner) {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!owner || session?.user.id !== owner) throw new UserError('Sign in to the original account to continue.');
  return createClient(supabaseConfig.url, supabaseConfig.publishableKey, {
    accessToken: async () => session.access_token,
  });
}
