import { supabase } from '../supabaseClient';
import type {
  AIEmployee,
  BotLogEntry,
  ClientLead,
  HumanAgent,
  LeadQualificationConfig,
  LeadReminder,
  PropertyListing,
  ScheduledMeetingRecord,
  VoiceCallRecord,
} from '../types/brokerage';

// ============================================================================
// AUTH HELPERS (Required for auth.uid() Row-Level Security)
// ============================================================================

export async function getCurrentSupabaseUser() {
  const { data, error } = await supabase.auth.getUser();
  if (error) return null;
  return data.user ?? null;
}

export async function signInWithSupabaseEmail(email: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw error;
  return data;
}

export async function signUpWithSupabaseEmail(email: string, password: string) {
  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
  });
  if (error) throw error;
  return data;
}

export async function signOutSupabase() {
  await supabase.auth.signOut();
}

export async function saveDiscoveryToSupabaseUser(params: {
  discoverySource: string;
  discoveryDetail?: string;
}) {
  const { data, error } = await supabase.auth.updateUser({
    data: {
      discovery_source: params.discoverySource,
      discovery_detail: params.discoveryDetail || '',
      discovery_answered_at: new Date().toISOString(),
    },
  });
  if (error) throw error;
  return data;
}

// ============================================================================
// ROW MAPPERS (Postgres snake_case <-> TypeScript camelCase)
// ============================================================================

function mapPropertyFromDb(row: any): PropertyListing {
  const rawImages: string[] = Array.isArray(row.images)
    ? row.images.filter((v: any) => typeof v === 'string' && v.trim())
    : [];
  const primaryImage = row.image || rawImages[0] || '';
  const mergedImages =
    rawImages.length > 0
      ? rawImages.slice(0, 4)
      : primaryImage
      ? [primaryImage]
      : [];
  return {
    id: String(row.id),
    title: row.title || '',
    address: row.address || '',
    neighborhood: row.neighborhood || '',
    price: Number(row.price) || 0,
    priceFormatted: row.price_formatted || '',
    beds: Number(row.beds) || 0,
    baths: Number(row.baths) || 0,
    sqft: row.sqft || '',
    status: row.status || 'Active',
    image: primaryImage,
    images: mergedImages,
    video: row.video || '',
    HighlightTag: row.highlight_tag || '',
    showingSlots: Array.isArray(row.showing_slots) ? row.showing_slots : [],
  };
}

function mapHumanAgentFromDb(row: any): HumanAgent {
  return {
    id: String(row.id),
    name: row.name || '',
    role: row.role || '',
    email: row.email || '',
    phone: row.phone || '',
    whatsapp: row.whatsapp || '',
    specialty: row.specialty || '',
    avatarInitials: row.avatar_initials || 'HA',
    calendarId: row.calendar_id || '',
    calendarConnected: Boolean(row.calendar_connected),
    calendarSyncMode: row.calendar_sync_mode || undefined,
    availability: row.availability || '',
    activeListingsCount: Number(row.active_listings_count) || 0,
    lastContactedByAi: row.last_contacted_by_ai || undefined,
  };
}

function mapLeadFromDb(row: any): ClientLead {
  return {
    id: String(row.id),
    name: row.name || '',
    email: row.email || '',
    phone: row.phone || '',
    source: row.source || 'Manual',
    budget: row.budget || '',
    timeline: row.timeline || '',
    propertyInterest: row.property_interest || '',
    qualificationScore: Number(row.qualification_score) || 80,
    tags: Array.isArray(row.tags) ? row.tags : [],
    matchedRuleReasons: Array.isArray(row.matched_rule_reasons)
      ? row.matched_rule_reasons
      : [],
    status: row.status || 'AI Qualified',
    assignedEmployeeId: row.assigned_employee_id || 'elena',
    assignedHumanAgentId: row.assigned_human_agent_id || undefined,
    lastContacted: row.last_contacted || 'Added just now',
    notes: row.notes || '',
    aiAnalysis: row.ai_analysis || undefined,
    matchedProperties: Array.isArray(row.matched_properties)
      ? row.matched_properties
      : undefined,
    suggestedReply: row.suggested_reply || undefined,
  };
}

function mapReminderFromDb(row: any): LeadReminder {
  return {
    id: String(row.id),
    leadId: row.lead_id || '',
    leadName: row.lead_name || '',
    leadEmail: row.lead_email || '',
    propertyInterest: row.property_interest || '',
    taskTitle: row.task_title || '',
    dueAt: row.due_at || new Date().toISOString(),
    dueLabel: row.due_label || '',
    channel: row.channel || 'Email',
    assignedEmployeeId: row.assigned_employee_id || 'elena',
    completed: Boolean(row.completed),
    notified: Boolean(row.notified),
    createdAt: row.created_at || new Date().toISOString(),
  };
}

function mapMeetingFromDb(row: any): ScheduledMeetingRecord {
  return {
    id: String(row.id),
    title: row.title || '',
    startIso: row.start_iso,
    endIso: row.end_iso,
    durationMinutes: Number(row.duration_minutes) || 45,
    agentId: row.agent_id || '',
    agentName: row.agent_name || '',
    agentEmail: row.agent_email || '',
    calendarId: row.calendar_id || '',
    leadId: row.lead_id || undefined,
    leadName: row.lead_name || '',
    leadEmail: row.lead_email || '',
    propertyTitle: row.property_title || '',
    source: row.source || 'CRM Tour Schedule',
    htmlLink: row.html_link || undefined,
  };
}

function mapAiEmployeeFromDb(row: any): AIEmployee {
  return {
    id: row.bot_key || String(row.id),
    name: row.name || '',
    role: row.role || '',
    title: row.title || row.role || '',
    specialty: row.specialty || '',
    avatarInitials: row.avatar_initials || 'AI',
    accentColor: row.accent_color || '#0F172A',
    status: row.status || 'active',
    currentAction: row.current_action || 'Ready for instructions',
    metrics: row.metrics || { actionsToday: 0, responseTime: '0.8s' },
    connectedTools: Array.isArray(row.connected_tools)
      ? row.connected_tools
      : [],
    samplePrompts: Array.isArray(row.sample_prompts) ? row.sample_prompts : [],
    systemPrompt: row.system_prompt || '',
  };
}

// ============================================================================
// 1. LOAD USER DATA (Scoped by user_id & RLS auth.uid())
// ============================================================================

export async function loadUserCrmData(userId: string) {
  const [
    propertiesRes,
    humanAgentsRes,
    leadsRes,
    remindersRes,
    meetingsRes,
    employeesRes,
  ] = await Promise.all([
    supabase
      .from('properties')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase
      .from('human_agents')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase
      .from('leads')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase
      .from('reminders')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase
      .from('scheduled_meetings')
      .select('*')
      .eq('user_id', userId)
      .order('start_iso', { ascending: true }),
    supabase
      .from('ai_employees')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true }),
  ]);

  const errors = [
    propertiesRes.error,
    humanAgentsRes.error,
    leadsRes.error,
    remindersRes.error,
    meetingsRes.error,
    employeesRes.error,
  ].filter(Boolean);

  if (errors.length > 0) {
    throw errors[0];
  }

  return {
    properties: (propertiesRes.data || []).map(mapPropertyFromDb),
    humanAgents: (humanAgentsRes.data || []).map(mapHumanAgentFromDb),
    leads: (leadsRes.data || []).map(mapLeadFromDb),
    reminders: (remindersRes.data || []).map(mapReminderFromDb),
    scheduledMeetings: (meetingsRes.data || []).map(mapMeetingFromDb),
    employees: (employeesRes.data || []).map(mapAiEmployeeFromDb),
  };
}

// ============================================================================
// 2. PROPERTIES CRUD
// ============================================================================

export async function createPropertyInSupabase(
  userId: string,
  item: Omit<PropertyListing, 'id'> & { id?: string }
): Promise<PropertyListing> {
  const isUuid =
    typeof item.id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      item.id
    );
  const cleanImages = Array.isArray(item.images)
    ? item.images.filter(Boolean).slice(0, 4)
    : item.image
    ? [item.image]
    : [];
  const primaryImage = item.image || cleanImages[0] || '';
  const { data, error } = await supabase
    .from('properties')
    .insert({
      ...(isUuid ? { id: item.id } : {}),
      user_id: userId,
      title: item.title,
      address: item.address,
      neighborhood: item.neighborhood,
      price: item.price,
      price_formatted: item.priceFormatted,
      beds: item.beds,
      baths: item.baths,
      sqft: item.sqft,
      status: item.status,
      image: primaryImage,
      images: cleanImages,
      video: item.video || '',
      highlight_tag: item.HighlightTag,
      showing_slots: item.showingSlots,
    })
    .select()
    .single();
  if (error) throw error;
  return mapPropertyFromDb(data);
}

export async function updatePropertyInSupabase(
  userId: string,
  id: string,
  patch: Partial<PropertyListing>
): Promise<PropertyListing> {
  const payload: Record<string, any> = {};
  if (patch.title !== undefined) payload.title = patch.title;
  if (patch.address !== undefined) payload.address = patch.address;
  if (patch.neighborhood !== undefined) payload.neighborhood = patch.neighborhood;
  if (patch.price !== undefined) payload.price = patch.price;
  if (patch.priceFormatted !== undefined) payload.price_formatted = patch.priceFormatted;
  if (patch.beds !== undefined) payload.beds = patch.beds;
  if (patch.baths !== undefined) payload.baths = patch.baths;
  if (patch.sqft !== undefined) payload.sqft = patch.sqft;
  if (patch.status !== undefined) payload.status = patch.status;
  if (patch.image !== undefined) payload.image = patch.image;
  if (patch.images !== undefined) {
    const clean = patch.images.filter(Boolean).slice(0, 4);
    payload.images = clean;
    if (patch.image === undefined) {
      payload.image = clean[0] || '';
    }
  }
  if (patch.video !== undefined) payload.video = patch.video;
  if (patch.HighlightTag !== undefined) payload.highlight_tag = patch.HighlightTag;
  if (patch.showingSlots !== undefined) payload.showing_slots = patch.showingSlots;

  const { data, error } = await supabase
    .from('properties')
    .update(payload)
    .eq('id', id)
    .eq('user_id', userId)
    .select()
    .single();
  if (error) throw error;
  return mapPropertyFromDb(data);
}

export async function deletePropertyInSupabase(userId: string, id: string) {
  const { error } = await supabase
    .from('properties')
    .delete()
    .eq('id', id)
    .eq('user_id', userId);
  if (error) throw error;
}

// ============================================================================
// 3. LEADS CRUD
// ============================================================================

export async function createLeadInSupabase(
  userId: string,
  item: Omit<ClientLead, 'id'>
): Promise<ClientLead> {
  const { data, error } = await supabase
    .from('leads')
    .insert({
      user_id: userId,
      name: item.name,
      email: item.email,
      phone: item.phone,
      source: item.source,
      budget: item.budget,
      timeline: item.timeline,
      property_interest: item.propertyInterest,
      qualification_score: item.qualificationScore,
      tags: item.tags || [],
      matched_rule_reasons: item.matchedRuleReasons || [],
      status: item.status,
      assigned_employee_id: item.assignedEmployeeId,
      assigned_human_agent_id: item.assignedHumanAgentId || null,
      last_contacted: item.lastContacted,
      notes: item.notes,
      ai_analysis: item.aiAnalysis || null,
      matched_properties: item.matchedProperties || null,
      suggested_reply: item.suggestedReply || null,
    })
    .select()
    .single();
  if (error) throw error;
  return mapLeadFromDb(data);
}

export async function updateLeadInSupabase(
  userId: string,
  id: string,
  patch: Partial<ClientLead>
): Promise<ClientLead> {
  const payload: Record<string, any> = {};
  if (patch.name !== undefined) payload.name = patch.name;
  if (patch.email !== undefined) payload.email = patch.email;
  if (patch.phone !== undefined) payload.phone = patch.phone;
  if (patch.source !== undefined) payload.source = patch.source;
  if (patch.budget !== undefined) payload.budget = patch.budget;
  if (patch.timeline !== undefined) payload.timeline = patch.timeline;
  if (patch.propertyInterest !== undefined)
    payload.property_interest = patch.propertyInterest;
  if (patch.qualificationScore !== undefined)
    payload.qualification_score = patch.qualificationScore;
  if (patch.tags !== undefined) payload.tags = patch.tags;
  if (patch.matchedRuleReasons !== undefined)
    payload.matched_rule_reasons = patch.matchedRuleReasons;
  if (patch.status !== undefined) payload.status = patch.status;
  if (patch.assignedEmployeeId !== undefined)
    payload.assigned_employee_id = patch.assignedEmployeeId;
  if (patch.assignedHumanAgentId !== undefined)
    payload.assigned_human_agent_id = patch.assignedHumanAgentId;
  if (patch.lastContacted !== undefined)
    payload.last_contacted = patch.lastContacted;
  if (patch.notes !== undefined) payload.notes = patch.notes;
  if (patch.aiAnalysis !== undefined) payload.ai_analysis = patch.aiAnalysis;
  if (patch.matchedProperties !== undefined)
    payload.matched_properties = patch.matchedProperties;
  if (patch.suggestedReply !== undefined)
    payload.suggested_reply = patch.suggestedReply;

  const { data, error } = await supabase
    .from('leads')
    .update(payload)
    .eq('id', id)
    .eq('user_id', userId)
    .select()
    .single();
  if (error) throw error;
  return mapLeadFromDb(data);
}

export async function bulkUpdateLeadsInSupabase(
  userId: string,
  ids: string[],
  patch: Partial<ClientLead>
) {
  if (ids.length === 0) return;
  const payload: Record<string, any> = {};
  if (patch.status !== undefined) payload.status = patch.status;
  if (patch.assignedHumanAgentId !== undefined)
    payload.assigned_human_agent_id = patch.assignedHumanAgentId;
  if (patch.assignedEmployeeId !== undefined)
    payload.assigned_employee_id = patch.assignedEmployeeId;
  if (patch.lastContacted !== undefined)
    payload.last_contacted = patch.lastContacted;

  const { error } = await supabase
    .from('leads')
    .update(payload)
    .in('id', ids)
    .eq('user_id', userId);
  if (error) throw error;
}

export async function deleteLeadInSupabase(userId: string, id: string) {
  const { error } = await supabase
    .from('leads')
    .delete()
    .eq('id', id)
    .eq('user_id', userId);
  if (error) throw error;
}

export async function bulkDeleteLeadsInSupabase(userId: string, ids: string[]) {
  if (ids.length === 0) return;
  const { error } = await supabase
    .from('leads')
    .delete()
    .in('id', ids)
    .eq('user_id', userId);
  if (error) throw error;
}

// ============================================================================
// 4. REMINDERS CRUD
// ============================================================================

export async function createReminderInSupabase(
  userId: string,
  item: Omit<LeadReminder, 'id'>
): Promise<LeadReminder> {
  const { data, error } = await supabase
    .from('reminders')
    .insert({
      user_id: userId,
      lead_id: item.leadId,
      lead_name: item.leadName,
      lead_email: item.leadEmail,
      property_interest: item.propertyInterest,
      task_title: item.taskTitle,
      due_at: item.dueAt,
      due_label: item.dueLabel,
      channel: item.channel,
      assigned_employee_id: item.assignedEmployeeId,
      completed: item.completed,
      notified: item.notified,
    })
    .select()
    .single();
  if (error) throw error;
  return mapReminderFromDb(data);
}

export async function updateReminderInSupabase(
  userId: string,
  id: string,
  patch: Partial<LeadReminder>
): Promise<LeadReminder> {
  const payload: Record<string, any> = {};
  if (patch.completed !== undefined) payload.completed = patch.completed;
  if (patch.notified !== undefined) payload.notified = patch.notified;
  if (patch.taskTitle !== undefined) payload.task_title = patch.taskTitle;
  if (patch.dueAt !== undefined) payload.due_at = patch.dueAt;
  if (patch.dueLabel !== undefined) payload.due_label = patch.dueLabel;

  const { data, error } = await supabase
    .from('reminders')
    .update(payload)
    .eq('id', id)
    .eq('user_id', userId)
    .select()
    .single();
  if (error) throw error;
  return mapReminderFromDb(data);
}

export async function deleteReminderInSupabase(userId: string, id: string) {
  const { error } = await supabase
    .from('reminders')
    .delete()
    .eq('id', id)
    .eq('user_id', userId);
  if (error) throw error;
}

// ============================================================================
// 5. HUMAN AGENTS CRUD
// ============================================================================

export async function createHumanAgentInSupabase(
  userId: string,
  item: Omit<HumanAgent, 'id'>
): Promise<HumanAgent> {
  const { data, error } = await supabase
    .from('human_agents')
    .insert({
      user_id: userId,
      name: item.name,
      role: item.role,
      email: item.email,
      phone: item.phone,
      whatsapp: item.whatsapp,
      specialty: item.specialty,
      avatar_initials: item.avatarInitials,
      calendar_id: item.calendarId,
      calendar_connected: item.calendarConnected,
      calendar_sync_mode: item.calendarSyncMode || null,
      availability: item.availability,
      active_listings_count: item.activeListingsCount,
      last_contacted_by_ai: item.lastContactedByAi || null,
    })
    .select()
    .single();
  if (error) throw error;
  return mapHumanAgentFromDb(data);
}

export async function updateHumanAgentInSupabase(
  userId: string,
  id: string,
  patch: Partial<HumanAgent>
): Promise<HumanAgent> {
  const payload: Record<string, any> = {};
  if (patch.name !== undefined) payload.name = patch.name;
  if (patch.role !== undefined) payload.role = patch.role;
  if (patch.email !== undefined) payload.email = patch.email;
  if (patch.phone !== undefined) payload.phone = patch.phone;
  if (patch.whatsapp !== undefined) payload.whatsapp = patch.whatsapp;
  if (patch.specialty !== undefined) payload.specialty = patch.specialty;
  if (patch.avatarInitials !== undefined)
    payload.avatar_initials = patch.avatarInitials;
  if (patch.calendarId !== undefined) payload.calendar_id = patch.calendarId;
  if (patch.calendarConnected !== undefined)
    payload.calendar_connected = patch.calendarConnected;
  if (patch.calendarSyncMode !== undefined)
    payload.calendar_sync_mode = patch.calendarSyncMode;
  if (patch.availability !== undefined) payload.availability = patch.availability;
  if (patch.activeListingsCount !== undefined)
    payload.active_listings_count = patch.activeListingsCount;
  if (patch.lastContactedByAi !== undefined)
    payload.last_contacted_by_ai = patch.lastContactedByAi;

  const { data, error } = await supabase
    .from('human_agents')
    .update(payload)
    .eq('id', id)
    .eq('user_id', userId)
    .select()
    .single();
  if (error) throw error;
  return mapHumanAgentFromDb(data);
}

export async function deleteHumanAgentInSupabase(userId: string, id: string) {
  const { error } = await supabase
    .from('human_agents')
    .delete()
    .eq('id', id)
    .eq('user_id', userId);
  if (error) throw error;
}

// ============================================================================
// 6. SCHEDULED MEETINGS CRUD
// ============================================================================

export async function createScheduledMeetingInSupabase(
  userId: string,
  item: Omit<ScheduledMeetingRecord, 'id'>
): Promise<ScheduledMeetingRecord> {
  const { data, error } = await supabase
    .from('scheduled_meetings')
    .insert({
      user_id: userId,
      title: item.title,
      start_iso: item.startIso,
      end_iso: item.endIso,
      duration_minutes: item.durationMinutes,
      agent_id: item.agentId,
      agent_name: item.agentName,
      agent_email: item.agentEmail,
      calendar_id: item.calendarId,
      lead_id: item.leadId || null,
      lead_name: item.leadName,
      lead_email: item.leadEmail,
      property_title: item.propertyTitle,
      source: item.source,
      html_link: item.htmlLink || null,
    })
    .select()
    .single();
  if (error) throw error;
  return mapMeetingFromDb(data);
}

// ============================================================================
// 7. AI EMPLOYEES CRUD
// ============================================================================

export async function upsertAiEmployeeInSupabase(
  userId: string,
  emp: AIEmployee
): Promise<AIEmployee> {
  const { data, error } = await supabase
    .from('ai_employees')
    .upsert(
      {
        user_id: userId,
        bot_key: emp.id,
        name: emp.name,
        role: emp.role,
        title: emp.title,
        specialty: emp.specialty,
        avatar_initials: emp.avatarInitials,
        accent_color: emp.accentColor,
        status: emp.status,
        current_action: emp.currentAction,
        metrics: emp.metrics,
        connected_tools: emp.connectedTools,
        sample_prompts: emp.samplePrompts,
        system_prompt: emp.systemPrompt,
      },
      { onConflict: 'user_id,bot_key' }
    )
    .select()
    .single();
  if (error) throw error;
  return mapAiEmployeeFromDb(data);
}

export async function deleteAiEmployeeInSupabase(userId: string, botKey: string) {
  const { error } = await supabase
    .from('ai_employees')
    .delete()
    .eq('user_id', userId)
    .eq('bot_key', botKey);
  if (error) throw error;
}

// ============================================================================
// 8. LEAD QUALIFICATION CONFIGS (Client Scoring Rules & Tags)
// ============================================================================

export async function loadLeadQualificationConfigFromSupabase(
  userId: string
): Promise<LeadQualificationConfig | null> {
  const { data, error } = await supabase
    .from('lead_qualification_configs')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    baseScore: Number(data.base_score) || 55,
    hotThreshold: Number(data.hot_threshold) || 80,
    warmThreshold: Number(data.warm_threshold) || 55,
    customAiCriteria: data.custom_ai_criteria || '',
    rules: Array.isArray(data.rules) ? data.rules : [],
    availableTags: Array.isArray(data.available_tags) ? data.available_tags : [],
  };
}

export async function saveLeadQualificationConfigInSupabase(
  userId: string,
  cfg: LeadQualificationConfig
) {
  const { error } = await supabase
    .from('lead_qualification_configs')
    .upsert(
      {
        user_id: userId,
        base_score: cfg.baseScore,
        hot_threshold: cfg.hotThreshold,
        warm_threshold: cfg.warmThreshold,
        custom_ai_criteria: cfg.customAiCriteria,
        rules: cfg.rules,
        available_tags: cfg.availableTags,
      },
      { onConflict: 'user_id' }
    );
  if (error) throw error;
}

// ============================================================================
// 9. VOICE CALLS & BOT LOGS
// ============================================================================

export async function createVoiceCallInSupabase(
  userId: string,
  call: Omit<VoiceCallRecord, 'id'>
) {
  const { data, error } = await supabase
    .from('voice_calls')
    .insert({
      user_id: userId,
      lead_id: call.leadId,
      lead_name: call.leadName,
      lead_phone: call.leadPhone,
      property_title: call.propertyTitle,
      list_price: call.listPrice,
      call_mode: call.callMode,
      status: call.status,
      external_call_id: call.externalCallId || null,
      trigger_source: call.triggerSource || null,
      transcript: call.transcript,
      extraction: call.extraction,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function createBotLogInSupabase(
  userId: string,
  entry: Omit<BotLogEntry, 'id' | 'timestamp' | 'isoTime'>
) {
  const { data, error } = await supabase
    .from('bot_logs')
    .insert({
      user_id: userId,
      employee_id: entry.employeeId,
      employee_name: entry.employeeName,
      employee_role: entry.employeeRole,
      category: entry.category,
      status: entry.status,
      title: entry.title,
      detail: entry.detail,
      channel_or_tool: entry.channelOrTool || null,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

// ============================================================================
// 10. ADMIN TABLES: LICENSES, ENQUIRIES & PORTAL SETTINGS
// ============================================================================

export async function loadAdminPortalDataFromSupabase(userId: string) {
  const [licensesRes, enquiriesRes, settingsRes] = await Promise.all([
    supabase
      .from('b2b_licenses')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase
      .from('b2b_enquiries')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase
      .from('b2b_portal_settings')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle(),
  ]);

  if (licensesRes.error) throw licensesRes.error;
  if (enquiriesRes.error) throw enquiriesRes.error;
  if (settingsRes.error) throw settingsRes.error;

  return {
    licenses: licensesRes.data || [],
    enquiries: enquiriesRes.data || [],
    settings: settingsRes.data || null,
  };
}

export async function upsertAdminLicenseInSupabase(
  userId: string,
  license: {
    id?: string;
    agencyName: string;
    clientName: string;
    clientEmail: string;
    licenseKey: string;
    planTier: string;
    billingCycle: string;
    status: string;
    expiresAt?: string;
    notes?: string;
    permissions?: Record<string, any>;
  }
) {
  const payload = {
    user_id: userId,
    agency_name: license.agencyName,
    client_name: license.clientName,
    client_email: license.clientEmail,
    license_key: license.licenseKey,
    plan_tier: license.planTier,
    billing_cycle: license.billingCycle,
    status: license.status,
    expires_at: license.expiresAt || null,
    notes: license.notes || '',
    permissions: license.permissions || {},
  };
  const { data, error } = license.id
    ? await supabase
        .from('b2b_licenses')
        .update(payload)
        .eq('id', license.id)
        .eq('user_id', userId)
        .select()
        .single()
    : await supabase.from('b2b_licenses').insert(payload).select().single();
  if (error) throw error;
  return data;
}

export async function deleteAdminLicenseInSupabase(userId: string, id: string) {
  const { error } = await supabase
    .from('b2b_licenses')
    .delete()
    .eq('id', id)
    .eq('user_id', userId);
  if (error) throw error;
}

export async function upsertAdminEnquiryInSupabase(
  userId: string,
  enquiry: {
    id?: string;
    agencyName: string;
    contactName: string;
    email: string;
    phone: string;
    teamSize?: string;
    monthlyLeads?: string;
    message?: string;
    source?: string;
    selectedPlan?: string;
    billingCycle?: string;
    status: string;
    issuedLicenseKey?: string;
    emailAlertStatus?: string;
  }
) {
  const payload = {
    user_id: userId,
    agency_name: enquiry.agencyName,
    contact_name: enquiry.contactName,
    email: enquiry.email,
    phone: enquiry.phone,
    team_size: enquiry.teamSize || '',
    monthly_leads: enquiry.monthlyLeads || '',
    message: enquiry.message || '',
    source: enquiry.source || 'Landing Page',
    selected_plan: enquiry.selectedPlan || null,
    billing_cycle: enquiry.billingCycle || null,
    status: enquiry.status,
    issued_license_key: enquiry.issuedLicenseKey || null,
    email_alert_status: enquiry.emailAlertStatus || null,
  };
  const { data, error } = enquiry.id
    ? await supabase
        .from('b2b_enquiries')
        .update(payload)
        .eq('id', enquiry.id)
        .eq('user_id', userId)
        .select()
        .single()
    : await supabase.from('b2b_enquiries').insert(payload).select().single();
  if (error) throw error;
  return data;
}

export async function deleteAdminEnquiryInSupabase(userId: string, id: string) {
  const { error } = await supabase
    .from('b2b_enquiries')
    .delete()
    .eq('id', id)
    .eq('user_id', userId);
  if (error) throw error;
}

export async function saveAdminPortalSettingsInSupabase(
  userId: string,
  settings: {
    brandName: string;
    tagline: string;
    whatsappNumber: string;
    calendlyUrl: string;
    notificationEmail: string;
    backendUrl: string;
    requireLicenseLock: boolean;
    autoEmailWebLeads?: boolean;
  }
) {
  const { data, error } = await supabase
    .from('b2b_portal_settings')
    .upsert(
      {
        user_id: userId,
        brand_name: settings.brandName,
        tagline: settings.tagline,
        whatsapp_number: settings.whatsappNumber,
        calendly_url: settings.calendlyUrl,
        notification_email: settings.notificationEmail,
        backend_url: settings.backendUrl,
        require_license_lock: settings.requireLicenseLock,
        auto_email_web_leads: settings.autoEmailWebLeads ?? true,
      },
      { onConflict: 'user_id' }
    )
    .select()
    .single();
  if (error) throw error;
  return data;
}

