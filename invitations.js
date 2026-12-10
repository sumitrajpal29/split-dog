const codePattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function inviteCode(input) {
  const value = input.trim();
  if (codePattern.test(value)) return value.toLowerCase();
  try {
    const url = new URL(value);
    const code = url.searchParams.get('invite') ?? '';
    if (codePattern.test(code)) return code.toLowerCase();
  } catch { /* The field also accepts a plain invitation code. */ }
  return null;
}

export function invitationLink(code) {
  const origin = globalThis.window?.location?.origin;
  const base = origin?.startsWith('https://') ? origin + '/' : 'com.splitdog.app://join';
  return base + '?invite=' + encodeURIComponent(code);
}
