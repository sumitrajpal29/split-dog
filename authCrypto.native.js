// Supabase Auth uses Web Crypto for the PKCE verifier and SHA-256 challenge.
// Supply the operations missing from the native JavaScript runtime.
import { digest, getRandomValues } from 'expo-crypto';

const crypto = globalThis.crypto ?? (globalThis.crypto = {});
if (!crypto.getRandomValues) crypto.getRandomValues = getRandomValues;
if (!crypto.subtle) crypto.subtle = { digest };
