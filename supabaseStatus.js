const url = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim();
const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();

export const supabaseConfig = /^https:\/\/[^/\s]+\/?$/.test(url ?? '') && publishableKey?.startsWith('sb_publishable_')
  ? { url: url.replace(/\/$/, ''), publishableKey }
  : null;

export async function getSupabaseStatus(signal) {
  if (!url || !publishableKey) return 'Cloud sync is unavailable in this version.';
  if (!supabaseConfig) {
    return 'Cloud sync is unavailable. Try again later.';
  }
  try {
    const response = await fetch(supabaseConfig.url + '/rest/v1/rpc/split_dog_status', {
      method: 'POST',
      headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
      body: '{}',
      signal,
    });
    if (response.status === 404) return 'Cloud sync is temporarily unavailable. Try again later.';
    if (response.status === 401 || response.status === 403) return 'Cloud sync is unavailable. Try again later.';
    if (!response.ok) return 'Couldn’t check the connection. Try again later.';
    return await response.json() === 'split-dog-v1'
      ? 'Connected to Split Dog.'
      : 'Couldn’t confirm the connection. Try again later.';
  } catch {
    return 'Couldn’t connect. Check your internet connection and try again.';
  }
}
