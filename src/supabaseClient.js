import { createClient } from "@supabase/supabase-js";

// Paste your Supabase Project URL below (Settings -> Data API -> Project URL, without /rest/v1/)
export const SUPABASE_URL =
  import.meta.env.VITE_SUPABASE_URL || "https://hhvmsnpzzctubrgggvrb.supabase.co";

// Paste your Supabase Publishable / Anon Public Key below (Settings -> API Keys)
export const SUPABASE_PUBLIC_KEY =
  import.meta.env.VITE_SUPABASE_PUBLIC_KEY ||
  "sb_publishable_DQ-YtS8YRIUDfEcUwmzBmg_jqgC7XWr";

// Single reusable Supabase client for the project
export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLIC_KEY);
