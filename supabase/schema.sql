-- ============================================================================
-- Estate Flow Ai — Supabase PostgreSQL Schema & Row-Level Security (RLS)
-- Run this entire script in: Supabase Dashboard -> SQL Editor -> New Query
-- ============================================================================

create extension if not exists pgcrypto;

-- Auto-update `updated_at` timestamp on row changes
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 1. PROPERTIES (Real Estate Listings Portfolio)
-- ----------------------------------------------------------------------------
create table if not exists public.properties (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  title text not null,
  address text not null default '',
  neighborhood text not null default '',
  price numeric not null default 0,
  price_formatted text not null default '',
  beds integer not null default 0,
  baths numeric not null default 0,
  sqft text not null default '',
  status text not null default 'Active',
  image text not null default '',
  images jsonb not null default '[]'::jsonb,
  video text not null default '',
  highlight_tag text not null default '',
  showing_slots jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.properties add column if not exists images jsonb not null default '[]'::jsonb;
alter table public.properties add column if not exists video text not null default '';

create index if not exists idx_properties_user_created
  on public.properties (user_id, created_at desc);

drop trigger if exists trg_properties_updated_at on public.properties;
create trigger trg_properties_updated_at
  before update on public.properties
  for each row execute function public.set_updated_at();

alter table public.properties enable row level security;

drop policy if exists "properties_select_own" on public.properties;
create policy "properties_select_own"
  on public.properties for select
  using (auth.uid() = user_id);

drop policy if exists "properties_insert_own" on public.properties;
create policy "properties_insert_own"
  on public.properties for insert
  with check (auth.uid() = user_id);

drop policy if exists "properties_update_own" on public.properties;
create policy "properties_update_own"
  on public.properties for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "properties_delete_own" on public.properties;
create policy "properties_delete_own"
  on public.properties for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 2. HUMAN AGENTS (Brokerage Field Agents & Calendar Contacts)
-- ----------------------------------------------------------------------------
create table if not exists public.human_agents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text not null,
  role text not null default '',
  email text not null default '',
  phone text not null default '',
  whatsapp text not null default '',
  specialty text not null default '',
  avatar_initials text not null default 'HA',
  calendar_id text not null default '',
  calendar_connected boolean not null default false,
  calendar_sync_mode text,
  availability text not null default '',
  active_listings_count integer not null default 0,
  last_contacted_by_ai text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_human_agents_user_created
  on public.human_agents (user_id, created_at desc);

drop trigger if exists trg_human_agents_updated_at on public.human_agents;
create trigger trg_human_agents_updated_at
  before update on public.human_agents
  for each row execute function public.set_updated_at();

alter table public.human_agents enable row level security;

drop policy if exists "human_agents_select_own" on public.human_agents;
create policy "human_agents_select_own"
  on public.human_agents for select
  using (auth.uid() = user_id);

drop policy if exists "human_agents_insert_own" on public.human_agents;
create policy "human_agents_insert_own"
  on public.human_agents for insert
  with check (auth.uid() = user_id);

drop policy if exists "human_agents_update_own" on public.human_agents;
create policy "human_agents_update_own"
  on public.human_agents for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "human_agents_delete_own" on public.human_agents;
create policy "human_agents_delete_own"
  on public.human_agents for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 3. LEADS (Clients, Pipeline Stages, AI Scoring & Tags)
-- ----------------------------------------------------------------------------
create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text not null,
  email text not null default '',
  phone text not null default '',
  source text not null default 'Manual',
  budget text not null default '',
  timeline text not null default '',
  property_interest text not null default '',
  qualification_score integer not null default 80,
  tags jsonb not null default '[]'::jsonb,
  matched_rule_reasons jsonb not null default '[]'::jsonb,
  status text not null default 'AI Qualified',
  assigned_employee_id text not null default 'elena',
  assigned_human_agent_id text,
  last_contacted text not null default 'Added just now',
  notes text not null default '',
  ai_analysis jsonb,
  matched_properties jsonb,
  suggested_reply text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_leads_user_created
  on public.leads (user_id, created_at desc);

drop trigger if exists trg_leads_updated_at on public.leads;
create trigger trg_leads_updated_at
  before update on public.leads
  for each row execute function public.set_updated_at();

alter table public.leads enable row level security;

drop policy if exists "leads_select_own" on public.leads;
create policy "leads_select_own"
  on public.leads for select
  using (auth.uid() = user_id);

drop policy if exists "leads_insert_own" on public.leads;
create policy "leads_insert_own"
  on public.leads for insert
  with check (auth.uid() = user_id);

drop policy if exists "leads_update_own" on public.leads;
create policy "leads_update_own"
  on public.leads for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "leads_delete_own" on public.leads;
create policy "leads_delete_own"
  on public.leads for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 4. REMINDERS (Scheduled Follow-Up Tasks)
-- ----------------------------------------------------------------------------
create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  lead_id text not null default '',
  lead_name text not null,
  lead_email text not null default '',
  property_interest text not null default '',
  task_title text not null,
  due_at timestamptz not null default now(),
  due_label text not null default '',
  channel text not null default 'Email',
  assigned_employee_id text not null default 'elena',
  completed boolean not null default false,
  notified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_reminders_user_created
  on public.reminders (user_id, created_at desc);

drop trigger if exists trg_reminders_updated_at on public.reminders;
create trigger trg_reminders_updated_at
  before update on public.reminders
  for each row execute function public.set_updated_at();

alter table public.reminders enable row level security;

drop policy if exists "reminders_select_own" on public.reminders;
create policy "reminders_select_own"
  on public.reminders for select
  using (auth.uid() = user_id);

drop policy if exists "reminders_insert_own" on public.reminders;
create policy "reminders_insert_own"
  on public.reminders for insert
  with check (auth.uid() = user_id);

drop policy if exists "reminders_update_own" on public.reminders;
create policy "reminders_update_own"
  on public.reminders for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "reminders_delete_own" on public.reminders;
create policy "reminders_delete_own"
  on public.reminders for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 5. SCHEDULED MEETINGS (Property Tours & Agent Calendar Bookings)
-- ----------------------------------------------------------------------------
create table if not exists public.scheduled_meetings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  title text not null,
  start_iso timestamptz not null,
  end_iso timestamptz not null,
  duration_minutes integer not null default 45,
  agent_id text not null default '',
  agent_name text not null default '',
  agent_email text not null default '',
  calendar_id text not null default '',
  lead_id text,
  lead_name text not null default '',
  lead_email text not null default '',
  property_title text not null default '',
  source text not null default 'CRM Tour Schedule',
  html_link text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_scheduled_meetings_user_start
  on public.scheduled_meetings (user_id, start_iso asc);

drop trigger if exists trg_scheduled_meetings_updated_at on public.scheduled_meetings;
create trigger trg_scheduled_meetings_updated_at
  before update on public.scheduled_meetings
  for each row execute function public.set_updated_at();

alter table public.scheduled_meetings enable row level security;

drop policy if exists "scheduled_meetings_select_own" on public.scheduled_meetings;
create policy "scheduled_meetings_select_own"
  on public.scheduled_meetings for select
  using (auth.uid() = user_id);

drop policy if exists "scheduled_meetings_insert_own" on public.scheduled_meetings;
create policy "scheduled_meetings_insert_own"
  on public.scheduled_meetings for insert
  with check (auth.uid() = user_id);

drop policy if exists "scheduled_meetings_update_own" on public.scheduled_meetings;
create policy "scheduled_meetings_update_own"
  on public.scheduled_meetings for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "scheduled_meetings_delete_own" on public.scheduled_meetings;
create policy "scheduled_meetings_delete_own"
  on public.scheduled_meetings for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 6. AI EMPLOYEES (Custom & Configured AI Staff Personas)
-- ----------------------------------------------------------------------------
create table if not exists public.ai_employees (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  bot_key text not null,
  name text not null,
  role text not null,
  title text not null,
  specialty text not null default '',
  avatar_initials text not null default 'AI',
  accent_color text not null default '#0F172A',
  status text not null default 'active',
  current_action text not null default 'Ready for instructions',
  metrics jsonb not null default '{"actionsToday":0,"responseTime":"0.8s"}'::jsonb,
  connected_tools jsonb not null default '[]'::jsonb,
  sample_prompts jsonb not null default '[]'::jsonb,
  system_prompt text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, bot_key)
);

create index if not exists idx_ai_employees_user_created
  on public.ai_employees (user_id, created_at asc);

drop trigger if exists trg_ai_employees_updated_at on public.ai_employees;
create trigger trg_ai_employees_updated_at
  before update on public.ai_employees
  for each row execute function public.set_updated_at();

alter table public.ai_employees enable row level security;

drop policy if exists "ai_employees_select_own" on public.ai_employees;
create policy "ai_employees_select_own"
  on public.ai_employees for select
  using (auth.uid() = user_id);

drop policy if exists "ai_employees_insert_own" on public.ai_employees;
create policy "ai_employees_insert_own"
  on public.ai_employees for insert
  with check (auth.uid() = user_id);

drop policy if exists "ai_employees_update_own" on public.ai_employees;
create policy "ai_employees_update_own"
  on public.ai_employees for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "ai_employees_delete_own" on public.ai_employees;
create policy "ai_employees_delete_own"
  on public.ai_employees for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 7. LEAD QUALIFICATION CONFIGS (Client AI Scoring Rules & Custom Tags)
-- ----------------------------------------------------------------------------
create table if not exists public.lead_qualification_configs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  base_score integer not null default 55,
  hot_threshold integer not null default 80,
  warm_threshold integer not null default 55,
  custom_ai_criteria text not null default '',
  rules jsonb not null default '[]'::jsonb,
  available_tags jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id)
);

drop trigger if exists trg_lead_qualification_configs_updated_at on public.lead_qualification_configs;
create trigger trg_lead_qualification_configs_updated_at
  before update on public.lead_qualification_configs
  for each row execute function public.set_updated_at();

alter table public.lead_qualification_configs enable row level security;

drop policy if exists "lead_qualification_configs_select_own" on public.lead_qualification_configs;
create policy "lead_qualification_configs_select_own"
  on public.lead_qualification_configs for select
  using (auth.uid() = user_id);

drop policy if exists "lead_qualification_configs_insert_own" on public.lead_qualification_configs;
create policy "lead_qualification_configs_insert_own"
  on public.lead_qualification_configs for insert
  with check (auth.uid() = user_id);

drop policy if exists "lead_qualification_configs_update_own" on public.lead_qualification_configs;
create policy "lead_qualification_configs_update_own"
  on public.lead_qualification_configs for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "lead_qualification_configs_delete_own" on public.lead_qualification_configs;
create policy "lead_qualification_configs_delete_own"
  on public.lead_qualification_configs for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 8. VOICE CALLS (AI Buyer Qualification & Negotiation Calls)
-- ----------------------------------------------------------------------------
create table if not exists public.voice_calls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  lead_id text not null default '',
  lead_name text not null default '',
  lead_phone text not null default '',
  property_title text not null default '',
  list_price numeric not null default 0,
  call_mode text not null default 'Browser Voice Call',
  status text not null default 'Completed',
  external_call_id text,
  trigger_source text,
  transcript jsonb not null default '[]'::jsonb,
  extraction jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_voice_calls_user_created
  on public.voice_calls (user_id, created_at desc);

drop trigger if exists trg_voice_calls_updated_at on public.voice_calls;
create trigger trg_voice_calls_updated_at
  before update on public.voice_calls
  for each row execute function public.set_updated_at();

alter table public.voice_calls enable row level security;

drop policy if exists "voice_calls_select_own" on public.voice_calls;
create policy "voice_calls_select_own"
  on public.voice_calls for select
  using (auth.uid() = user_id);

drop policy if exists "voice_calls_insert_own" on public.voice_calls;
create policy "voice_calls_insert_own"
  on public.voice_calls for insert
  with check (auth.uid() = user_id);

drop policy if exists "voice_calls_update_own" on public.voice_calls;
create policy "voice_calls_update_own"
  on public.voice_calls for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "voice_calls_delete_own" on public.voice_calls;
create policy "voice_calls_delete_own"
  on public.voice_calls for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 9. BOT LOGS (AI Workforce Activity Feed)
-- ----------------------------------------------------------------------------
create table if not exists public.bot_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  employee_id text not null default 'clara',
  employee_name text not null default '',
  employee_role text not null default '',
  category text not null default 'AI_TASK',
  status text not null default 'SUCCESS',
  title text not null,
  detail text not null default '',
  channel_or_tool text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_bot_logs_user_created
  on public.bot_logs (user_id, created_at desc);

drop trigger if exists trg_bot_logs_updated_at on public.bot_logs;
create trigger trg_bot_logs_updated_at
  before update on public.bot_logs
  for each row execute function public.set_updated_at();

alter table public.bot_logs enable row level security;

drop policy if exists "bot_logs_select_own" on public.bot_logs;
create policy "bot_logs_select_own"
  on public.bot_logs for select
  using (auth.uid() = user_id);

drop policy if exists "bot_logs_insert_own" on public.bot_logs;
create policy "bot_logs_insert_own"
  on public.bot_logs for insert
  with check (auth.uid() = user_id);

drop policy if exists "bot_logs_update_own" on public.bot_logs;
create policy "bot_logs_update_own"
  on public.bot_logs for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "bot_logs_delete_own" on public.bot_logs;
create policy "bot_logs_delete_own"
  on public.bot_logs for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 10. ADMIN: B2B CLIENT LICENSES (Client Keys, Plans & Permissions)
-- ----------------------------------------------------------------------------
create table if not exists public.b2b_licenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  agency_name text not null,
  client_name text not null default '',
  client_email text not null default '',
  license_key text not null,
  plan_tier text not null default 'Growth',
  billing_cycle text not null default 'Monthly',
  status text not null default 'ACTIVE',
  expires_at timestamptz,
  last_login_at timestamptz,
  notes text not null default '',
  permissions jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_b2b_licenses_user_created
  on public.b2b_licenses (user_id, created_at desc);

drop trigger if exists trg_b2b_licenses_updated_at on public.b2b_licenses;
create trigger trg_b2b_licenses_updated_at
  before update on public.b2b_licenses
  for each row execute function public.set_updated_at();

alter table public.b2b_licenses enable row level security;

drop policy if exists "b2b_licenses_select_own" on public.b2b_licenses;
create policy "b2b_licenses_select_own"
  on public.b2b_licenses for select
  using (auth.uid() = user_id);

drop policy if exists "b2b_licenses_insert_own" on public.b2b_licenses;
create policy "b2b_licenses_insert_own"
  on public.b2b_licenses for insert
  with check (auth.uid() = user_id);

drop policy if exists "b2b_licenses_update_own" on public.b2b_licenses;
create policy "b2b_licenses_update_own"
  on public.b2b_licenses for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "b2b_licenses_delete_own" on public.b2b_licenses;
create policy "b2b_licenses_delete_own"
  on public.b2b_licenses for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 11. ADMIN: B2B WEBSITE ENQUIRIES (Landing Page Licensing Leads)
-- ----------------------------------------------------------------------------
create table if not exists public.b2b_enquiries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  agency_name text not null,
  contact_name text not null default '',
  email text not null default '',
  phone text not null default '',
  team_size text not null default '',
  monthly_leads text not null default '',
  message text not null default '',
  source text not null default 'Landing Page',
  selected_plan text,
  billing_cycle text,
  status text not null default 'NEW',
  issued_license_key text,
  email_alert_status text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_b2b_enquiries_user_created
  on public.b2b_enquiries (user_id, created_at desc);

drop trigger if exists trg_b2b_enquiries_updated_at on public.b2b_enquiries;
create trigger trg_b2b_enquiries_updated_at
  before update on public.b2b_enquiries
  for each row execute function public.set_updated_at();

alter table public.b2b_enquiries enable row level security;

drop policy if exists "b2b_enquiries_select_own" on public.b2b_enquiries;
create policy "b2b_enquiries_select_own"
  on public.b2b_enquiries for select
  using (auth.uid() = user_id);

drop policy if exists "b2b_enquiries_insert_own" on public.b2b_enquiries;
create policy "b2b_enquiries_insert_own"
  on public.b2b_enquiries for insert
  with check (auth.uid() = user_id);

drop policy if exists "b2b_enquiries_update_own" on public.b2b_enquiries;
create policy "b2b_enquiries_update_own"
  on public.b2b_enquiries for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "b2b_enquiries_delete_own" on public.b2b_enquiries;
create policy "b2b_enquiries_delete_own"
  on public.b2b_enquiries for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 12. ADMIN: B2B PORTAL SETTINGS (Branding, Calendly, Enquiry Mailbox)
-- ----------------------------------------------------------------------------
create table if not exists public.b2b_portal_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  brand_name text not null default 'Estate Flow Ai',
  tagline text not null default '',
  whatsapp_number text not null default '',
  calendly_url text not null default '',
  notification_email text not null default '',
  backend_url text not null default '',
  require_license_lock boolean not null default true,
  auto_email_web_leads boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id)
);

drop trigger if exists trg_b2b_portal_settings_updated_at on public.b2b_portal_settings;
create trigger trg_b2b_portal_settings_updated_at
  before update on public.b2b_portal_settings
  for each row execute function public.set_updated_at();

alter table public.b2b_portal_settings enable row level security;

drop policy if exists "b2b_portal_settings_select_own" on public.b2b_portal_settings;
create policy "b2b_portal_settings_select_own"
  on public.b2b_portal_settings for select
  using (auth.uid() = user_id);

drop policy if exists "b2b_portal_settings_insert_own" on public.b2b_portal_settings;
create policy "b2b_portal_settings_insert_own"
  on public.b2b_portal_settings for insert
  with check (auth.uid() = user_id);

drop policy if exists "b2b_portal_settings_update_own" on public.b2b_portal_settings;
create policy "b2b_portal_settings_update_own"
  on public.b2b_portal_settings for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "b2b_portal_settings_delete_own" on public.b2b_portal_settings;
create policy "b2b_portal_settings_delete_own"
  on public.b2b_portal_settings for delete
  using (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 13. STORAGE BUCKET & RLS POLICIES FOR PRIVATE VIDEOS ("app-videos")
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('app-videos', 'app-videos', false)
on conflict (id) do nothing;

drop policy if exists "Users can view own videos" on storage.objects;
create policy "Users can view own videos"
on storage.objects for select
to authenticated
using (
  bucket_id = 'app-videos'
  and name like (auth.uid()::text || '/%')
);

drop policy if exists "Users can upload videos to own folder" on storage.objects;
create policy "Users can upload videos to own folder"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'app-videos'
  and name like (auth.uid()::text || '/%')
);

drop policy if exists "Users can update own videos" on storage.objects;
create policy "Users can update own videos"
on storage.objects for update
to authenticated
using (
  bucket_id = 'app-videos'
  and name like (auth.uid()::text || '/%')
);

drop policy if exists "Users can delete own videos" on storage.objects;
create policy "Users can delete own videos"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'app-videos'
  and name like (auth.uid()::text || '/%')
);

