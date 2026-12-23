import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://hhvmsnpzzctubrgggvrb.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY =
  'sb_publishable_DQ-YtS8YRIUDfEcUwmzBmg_jqgC7XWr';

function normalizeSupabaseProjectUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return DEFAULT_SUPABASE_URL;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return DEFAULT_SUPABASE_URL;
    }
    return parsed.origin;
  } catch {
    return DEFAULT_SUPABASE_URL;
  }
}

export function getSupabaseConfig(): {
  url: string;
  key: string;
  keyMode: 'service_role' | 'publishable';
} {
  const url = normalizeSupabaseProjectUrl(
    process.env.SUPABASE_URL ||
      process.env.VITE_SUPABASE_URL ||
      DEFAULT_SUPABASE_URL
  );
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (serviceRoleKey) {
    return { url, key: serviceRoleKey, keyMode: 'service_role' };
  }
  const publishableKey = (
    process.env.VITE_SUPABASE_PUBLIC_KEY || DEFAULT_SUPABASE_PUBLISHABLE_KEY
  ).trim();
  return { url, key: publishableKey, keyMode: 'publishable' };
}

let cachedServerClient: SupabaseClient | null = null;
let cachedConfigSignature = '';

export function getServerSupabaseClient(): SupabaseClient {
  const { url, key, keyMode } = getSupabaseConfig();
  const signature = `${url}|${keyMode}|${key.slice(0, 12)}`;
  if (!cachedServerClient || cachedConfigSignature !== signature) {
    cachedServerClient = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    cachedConfigSignature = signature;
  }
  return cachedServerClient;
}

export async function verifySupabaseConnection(): Promise<{
  ok: boolean;
  connected: boolean;
  url: string;
  keyMode: 'service_role' | 'publishable';
  emailAuthEnabled?: boolean;
  error?: string;
}> {
  const { url, key, keyMode } = getSupabaseConfig();
  try {
    const resp = await fetch(`${url}/auth/v1/settings`, {
      method: 'GET',
      headers: {
        apikey: key,
      },
    });
    if (!resp.ok) {
      return {
        ok: false,
        connected: false,
        url,
        keyMode,
        error: `Supabase responded with HTTP ${resp.status}`,
      };
    }
    const data = (await resp.json().catch(() => ({}))) as {
      external?: { email?: boolean };
    };
    return {
      ok: true,
      connected: true,
      url,
      keyMode,
      emailAuthEnabled: Boolean(data?.external?.email),
    };
  } catch (err: any) {
    return {
      ok: false,
      connected: false,
      url,
      keyMode,
      error: err?.message || 'Unable to reach Supabase project',
    };
  }
}
