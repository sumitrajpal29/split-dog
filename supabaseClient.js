import 'react-native-url-polyfill/auto';
import { createClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Platform } from 'react-native';
import { supabaseConfig } from './supabaseStatus';

export const supabase = supabaseConfig ? createClient(supabaseConfig.url, supabaseConfig.publishableKey, {
  auth: {
    ...(Platform.OS !== 'web' ? { storage: AsyncStorage, autoRefreshToken: false } : {}),
    persistSession: true,
    detectSessionInUrl: false,
  },
}) : null;

export function watchSession(onChange) {
  if (!supabase) return;
  const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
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
