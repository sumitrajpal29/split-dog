const url = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim();
const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();

export const supabaseConfig = /^https:\/\/[^/\s]+\/?$/.test(url ?? '') && publishableKey?.startsWith('sb_publishable_')
  ? { url: url.replace(/\/$/, ''), publishableKey }
  : null;

export async function getSupabaseStatus(signal) {
  if (!url || !publishableKey) return 'Database setup needed';
  if (!supabaseConfig) {
    return 'Check the Supabase URL and publishable key';
  }
  try {
    const response = await fetch(supabaseConfig.url + '/rest/v1/rpc/split_dog_status', {
      method: 'POST',
      headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
      body: '{}',
      signal,
    });
    if (response.status === 404) return 'Database migration needed';
    if (response.status === 401 || response.status === 403) return 'Check the Supabase URL and publishable key';
    if (!response.ok) return 'Could not check the database connection';
    return await response.json() === 'split-dog-v1'
      ? 'Database connected'
      : 'Unexpected database response';
  } catch {
    return 'Could not reach Supabase';
  }
}
