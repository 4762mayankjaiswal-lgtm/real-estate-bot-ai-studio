import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase, SUPABASE_URL } from '../supabaseClient';

export function getSupabaseClient(): SupabaseClient {
  return supabase;
}

export function getSupabaseProjectUrl(): string {
  return SUPABASE_URL;
}

export async function verifySupabaseClientSession(): Promise<{
  connected: boolean;
  hasSession: boolean;
}> {
  try {
    const { error, data } = await supabase.auth.getSession();
    if (error) {
      return { connected: false, hasSession: false };
    }
    return { connected: true, hasSession: Boolean(data?.session) };
  } catch {
    return { connected: false, hasSession: false };
  }
}
