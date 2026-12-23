import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import {
  resolveRequestTenant,
  loadTenantVault,
  saveTenantVault,
  getTenantSecretPlain,
  loadTenantWorkspace,
  saveTenantWorkspace,
  getTenantIsolationSummary,
} from './tenantStore.ts';
import type { LeadIntakeRouterDeps } from './leadIntakeWhatsappRouter.ts';
import {
  fetchUniversalInboxMessages,
  sendUniversalEmailMessage,
  type UniversalEmailConfig,
} from './universalEmailService.ts';
import {
  getTenantNangoEmailConnection,
  getTenantNangoInstagramConnection,
  getTenantNangoFacebookConnection,
  getTenantNangoConnections,
  fetchInboxViaNangoProxy,
  sendEmailViaNangoProxy,
  fetchInstagramInboxViaNangoProxy,
  fetchInstagramMediaViaNangoProxy,
  sendInstagramDmViaNangoProxy,
  replyInstagramCommentViaNangoProxy,
  fetchFacebookConversationsViaNangoProxy,
  fetchFacebookPostsViaNangoProxy,
  fetchFacebookLeadAdsViaNangoProxy,
  sendFacebookMessengerViaNangoProxy,
  replyFacebookCommentViaNangoProxy,
  fetchCalendarBookingsViaNangoProxy,
} from './nangoRouter.ts';
import { getWhatsAppQrState } from './whatsappQrService.ts';
import {
  classifyMessagesBatch,
  type ClassifyMessageInput,
} from './messageClassifier.ts';
import {
  normalizeQualificationConfig,
  evaluateQualificationRules,
} from './leadQualificationRules.ts';
import {
  buildPropertyContextForPrompt,
  ensureReplyIncludesPropertyDetails,
  formatFullPropertyDossierText,
  isPropertyInquiryMessage,
  matchPropertiesWithFullDetails,
  selectPropertiesForInquiry,
} from './propertyDetailsHelper.ts';

const GRAPH_BASE = 'https://graph.facebook.com/v21.0';
const BASELINE_WINDOW_MS = 60 * 60 * 1000;
const SENDER_COOLDOWN_MS = 15 * 1000;
const STALE_SYNC_LOCK_MS = 35 * 1000;
const TOTAL_SYNC_CEILING_MS = 28 * 1000;
const LLM_REPLY_TIMEOUT_MS = 6500;

export interface AutopilotEvent {
  id: string;
  channel: 'Gmail' | 'WhatsApp' | 'Instagram' | 'Facebook' | 'Calendar';
  type: 'received_lead' | 'auto_replied' | 'booking_captured';
  sender: string;
  summary: string;
  timestamp: string;
}

export interface AutopilotSettings {
  enabled: boolean;
  autoReplyEmail: boolean;
  autoReplyInstagram: boolean;
  autoReplyFacebook: boolean;
  autoCaptureBookings: boolean;
  activatedAt: string;
  lastSyncedAt: string;
  seenIds: string[];
  repliedIds: string[];
  seededChannels: Record<string, boolean>;
  senderCooldowns: Record<string, number>;
  recentEvents: AutopilotEvent[];
}

export interface AutopilotSyncResult {
  ok: boolean;
  skipped?: boolean;
  leadsCaptured: number;
  repliesSent: number;
  bookingsCaptured: number;
  errors: string[];
}

interface UpsertLeadInput {
  id: string;
  name: string;
  email: string;
  phone: string;
  source: string;
  budget: string;
  propertyInterest: string;
  score: number;
  tags?: string[];
  matchedRuleReasons?: string[];
  lastContacted: string;
  notes: string;
  matchedProperties: any[];
  suggestedReply?: string;
}

interface ChannelSyncDelta {
  leadsToUpsert: UpsertLeadInput[];
  meetingsToAdd: any[];
  events: AutopilotEvent[];
  seenAdds: string[];
  repliedAdds: string[];
  seededUpdates: Record<string, boolean>;
  cooldownUpdates: Record<string, number>;
  leadsCaptured: number;
  repliesSent: number;
  bookingsCaptured: number;
  error?: string;
}

const activeTenantSyncs = new Map<
  string,
  { promise: Promise<AutopilotSyncResult>; startedAt: number }
>();
let daemonStarted = false;

function emptyChannelDelta(): ChannelSyncDelta {
  return {
    leadsToUpsert: [],
    meetingsToAdd: [],
    events: [],
    seenAdds: [],
    repliedAdds: [],
    seededUpdates: {},
    cooldownUpdates: {},
    leadsCaptured: 0,
    repliesSent: 0,
    bookingsCaptured: 0,
  };
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout: () => T
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(onTimeout()), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
      }
    }
  );
  await Promise.all(runners);
  return results;
}

function sanitizeText(val: unknown, maxLen = 600): string {
  return String(val ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function parseEmailSender(fromHeader: string): { name: string; email: string } {
  const raw = sanitizeText(fromHeader, 240);
  const angleMatch = raw.match(/^(.*?)<([^>]+)>$/);
  if (angleMatch) {
    const cleanName = angleMatch[1].replace(/^["'\s]+|["'\s]+$/g, '').trim();
    const cleanEmail = angleMatch[2].trim().toLowerCase();
    return {
      name: cleanName || cleanEmail.split('@')[0] || 'Email Buyer',
      email: cleanEmail,
    };
  }
  const emailMatch = raw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const email = emailMatch ? emailMatch[0].toLowerCase() : '';
  return {
    name: email ? email.split('@')[0] : raw || 'Email Buyer',
    email,
  };
}

function isAutomatedEmailSender(email: string, selfEmail: string): boolean {
  const e = email.toLowerCase().trim();
  if (!e || !e.includes('@')) return true;
  if (selfEmail && e === selfEmail.toLowerCase().trim()) return true;
  return (
    e.includes('noreply') ||
    e.includes('no-reply') ||
    e.includes('donotreply') ||
    e.includes('do-not-reply') ||
    e.includes('mailer-daemon') ||
    e.includes('postmaster') ||
    e.startsWith('notifications@') ||
    e.startsWith('notification@') ||
    e.startsWith('newsletter@') ||
    e.startsWith('updates@') ||
    e.startsWith('bounce@') ||
    e.endsWith('@accounts.google.com') ||
    e.endsWith('@facebookmail.com') ||
    e.endsWith('@mail.instagram.com') ||
    e.includes('calendar-notification@')
  );
}

function parseTimestampMs(raw: string): number {
  if (!raw) return 0;
  const ms = new Date(raw).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function sortMessagesNewestFirst(msgs: any[]): any[] {
  return [...msgs].sort((a, b) => {
    const ta = parseTimestampMs(String(a?.createdTime || ''));
    const tb = parseTimestampMs(String(b?.createdTime || ''));
    return tb - ta;
  });
}

function getDefaultAutopilotState(vault: any): AutopilotSettings {
  const raw = vault.configs?.autopilot || {};
  const emailSettings = vault.configs?.universal_email_settings || {};
  const igSettings = vault.configs?.instagram_settings || {};
  const fbSettings = vault.configs?.facebook_settings || {};

  return {
    enabled: raw.enabled !== false,
    autoReplyEmail:
      typeof raw.autoReplyEmail === 'boolean'
        ? raw.autoReplyEmail
        : typeof emailSettings.autoReplyEnabled === 'boolean'
        ? emailSettings.autoReplyEnabled
        : true,
    autoReplyInstagram:
      typeof raw.autoReplyInstagram === 'boolean'
        ? raw.autoReplyInstagram
        : typeof igSettings.autoReplyEnabled === 'boolean'
        ? igSettings.autoReplyEnabled
        : true,
    autoReplyFacebook:
      typeof raw.autoReplyFacebook === 'boolean'
        ? raw.autoReplyFacebook
        : typeof fbSettings.autoReplyEnabled === 'boolean'
        ? fbSettings.autoReplyEnabled
        : true,
    autoCaptureBookings: raw.autoCaptureBookings !== false,
    activatedAt: String(raw.activatedAt || new Date().toISOString()),
    lastSyncedAt: String(raw.lastSyncedAt || ''),
    seenIds: Array.isArray(raw.seenIds) ? raw.seenIds.slice(-400) : [],
    repliedIds: Array.isArray(raw.repliedIds) ? raw.repliedIds.slice(-300) : [],
    seededChannels:
      raw.seededChannels && typeof raw.seededChannels === 'object'
        ? { ...raw.seededChannels }
        : {},
    senderCooldowns:
      raw.senderCooldowns && typeof raw.senderCooldowns === 'object'
        ? { ...raw.senderCooldowns }
        : {},
    recentEvents: Array.isArray(raw.recentEvents) ? raw.recentEvents.slice(0, 40) : [],
  };
}

function resolveAiCredentials(
  tenantId: string,
  deps: LeadIntakeRouterDeps
): { provider: string; model: string; apiKey: string; customBaseUrl: string } | null {
  const tenantVault = loadTenantVault(tenantId);
  const tenantKey = getTenantSecretPlain(tenantId, 'CUSTOM_LLM_API_KEY');
  if (tenantKey) {
    const rawModel = tenantVault.llmModel || 'gpt-4o-mini';
    const normalizedModel =
      rawModel === 'gemini-2.5-flash' || rawModel === 'gemini-3-flash-preview'
        ? 'gemini-3.5-flash-lite'
        : rawModel;
    return {
      provider: tenantVault.llmProvider || 'openai',
      model: normalizedModel,
      apiKey: tenantKey,
      customBaseUrl: tenantVault.llmBaseUrl || '',
    };
  }
  if (tenantId === 'admin_default' && deps.getLegacyAdminLlm) {
    const legacy = deps.getLegacyAdminLlm();
    if (legacy?.apiKey) {
      return {
        provider: legacy.provider || 'openai',
        model: legacy.model || 'gpt-4o-mini',
        apiKey: legacy.apiKey,
        customBaseUrl: legacy.baseUrl || '',
      };
    }
  }
  const serverGeminiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (serverGeminiKey) {
    return {
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      apiKey: serverGeminiKey,
      customBaseUrl: '',
    };
  }
  return null;
}

function matchTopProperties(queryText: string, properties: any[]) {
  return matchPropertiesWithFullDetails(queryText, properties, '', 3);
}

async function generateChannelAutoReply(params: {
  tenantId: string;
  channel: 'email' | 'instagram_dm' | 'instagram_comment' | 'facebook_dm' | 'facebook_comment';
  senderName: string;
  subject?: string;
  incomingText: string;
  agencyName: string;
  assistantPrompt?: string;
  properties: any[];
  deps: LeadIntakeRouterDeps;
}): Promise<{
  replyText: string;
  score: number;
  tags: string[];
  matchedRuleReasons: string[];
  summary: string;
  matchedProperties: any[];
}> {
  const combinedQuery = `${params.subject || ''} ${params.incomingText}`.trim();
  const matchedProperties = matchTopProperties(combinedQuery, params.properties);
  const targets = selectPropertiesForInquiry(combinedQuery, matchedProperties);
  const top = targets[0];
  const askingProperty =
    isPropertyInquiryMessage(combinedQuery, params.properties) ||
    matchedProperties.length > 0;
  const first = (params.senderName || 'there').replace(/^@/, '').split(/\s+/)[0] || 'there';

  const tenantVault = loadTenantVault(params.tenantId) as any;
  const qualConfig = normalizeQualificationConfig(
    tenantVault?.configs?.lead_form?.qualificationConfig
  );
  const ruleEval = evaluateQualificationRules(
    {
      name: params.senderName,
      propertyInterest: combinedQuery,
      notes: params.incomingText,
    },
    qualConfig
  );

  const dossierBlock = targets
    .map((prop) => formatFullPropertyDossierText(prop, { includeMediaUrls: true }))
    .join('\n\n');

  const fallbackReply =
    params.channel === 'instagram_comment' || params.channel === 'facebook_comment'
      ? `Thanks for reaching out, ${first}! ${
          top
            ? `${top.title} (${[top.address, top.neighborhood].filter(Boolean).join(', ')}) — ${top.priceFormatted}${
                top.beds ? `, ${top.beds}bd/${top.baths}ba` : ''
              }${top.sqft ? `, ${top.sqft} sqft` : ''} is currently ${top.status}.`
            : 'Our latest listings are available for private tours.'
        } Send us a quick DM and we will share all photos, walkthrough video, and tour times right away!`
      : params.channel === 'email'
      ? [
          `Hi ${first},`,
          '',
          params.subject
            ? `Thank you for your email regarding "${params.subject}".`
            : `Thank you for contacting ${params.agencyName}.`,
          dossierBlock
            ? `Here are the complete details, photos, and walkthrough video for ${
                targets.length === 1 ? targets[0].title : 'our matching properties'
              }:\n\n${dossierBlock}`
            : `I would be glad to share our matching properties tailored to your preferences.`,
          '',
          'Would you like to schedule a quick call or private viewing this week?',
          '',
          `Best regards,\n${params.agencyName} Advisory Team`,
        ].join('\n')
      : `Hi ${first}! Thanks for messaging ${params.agencyName}. ${
          dossierBlock
            ? `Here are all details, photos, and walkthrough video for ${
                targets.length === 1 ? targets[0].title : 'our matching properties'
              }:\n\n${dossierBlock}\n\nWould you like to book a viewing slot?`
            : `What budget and preferred neighborhood are you looking at so I can share full property details, photos, and video?`
        }`;

  const fallbackScore = Math.max(ruleEval.score, params.incomingText.length > 20 ? 78 : 68);
  const fallbackSummary = `Inbound inquiry on ${params.channel.replace('_', ' ')}: "${params.incomingText.slice(0, 100)}"`;

  const aiCreds = resolveAiCredentials(params.tenantId, params.deps);
  if (!aiCreds || !params.deps.callLlmJson) {
    return {
      replyText: fallbackReply,
      score: fallbackScore,
      tags: ruleEval.tags,
      matchedRuleReasons: ruleEval.matchedRuleReasons,
      summary: fallbackSummary,
      matchedProperties,
    };
  }

  try {
    const inventorySummary = buildPropertyContextForPrompt(params.properties, 10);

    const channelRules =
      params.channel === 'email'
        ? `Write a concise, polite email reply in plain text (no markdown asterisks). Whenever the buyer asks about any property, include ALL details (title, highlight tag, status, full address, neighborhood, price, beds, baths, sqft, available tour slots) plus all photo URLs and the walkthrough video URL. Sign off cleanly as "${params.agencyName} Advisory Team".`
        : params.channel.includes('comment')
        ? `Write a brief, warm public comment reply (1-2 sentences max) sharing key specs/price of the property and inviting them to DM for all photos, video, and tour slots.`
        : `Write a natural, friendly DM reply (plain text). Whenever the buyer asks about any property, include ALL details of the property (title, address, neighborhood, price, beds, baths, sqft, status, showing slots) plus all photo URLs and walkthrough video URL, and ask one easy next-step question.`;

    const availableTagNames = qualConfig.availableTags.map((t) => t.name);
    const systemInstruction = [
      `You are an AI real estate advisor at ${params.agencyName} responding automatically to a buyer inquiry.`,
      channelRules,
      qualConfig.customAiCriteria
        ? `Qualification Criteria: ${qualConfig.customAiCriteria}`
        : '',
      availableTagNames.length > 0
        ? `Allowed Lead Tags: ${availableTagNames.join(', ')}`
        : '',
      params.assistantPrompt ? `Brokerage Instructions: ${params.assistantPrompt}` : '',
      `Return ONLY valid JSON: { "reply": string, "score": number, "tags": string[], "summary": string }`,
    ]
      .filter(Boolean)
      .join('\n');

    const userPrompt = [
      `Buyer Name: ${params.senderName}`,
      params.subject ? `Subject: ${params.subject}` : '',
      `Message: ${params.incomingText || 'Interested in available listings'}`,
      `Active Listings (full specs, photos & video):\n${
        inventorySummary.length > 0
          ? JSON.stringify(inventorySummary)
          : 'Portfolio ready upon request.'
      }`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const llmOutcome = await withTimeout(
      params.deps
        .callLlmJson({
          provider: aiCreds.provider,
          model: aiCreds.model,
          apiKey: aiCreds.apiKey,
          customBaseUrl: aiCreds.customBaseUrl,
          systemInstruction,
          userPrompt,
        })
        .catch(() => null),
      LLM_REPLY_TIMEOUT_MS,
      () => null
    );

    const data = llmOutcome?.data;
    const rawReply = sanitizeText(data?.reply, 2600);
    const isComment = params.channel.includes('comment');
    const reply =
      rawReply.length >= 10
        ? !isComment && askingProperty && matchedProperties.length > 0
          ? ensureReplyIncludesPropertyDetails(
              rawReply,
              matchedProperties,
              combinedQuery,
              { includeMediaUrls: true }
            )
          : rawReply
        : fallbackReply;

    const score =
      typeof data?.score === 'number' && data.score >= 1 && data.score <= 100
        ? Math.round(data.score)
        : fallbackScore;
    const summary = sanitizeText(data?.summary, 220) || fallbackSummary;
    const tagSet = new Set<string>(ruleEval.tags);
    if (Array.isArray(data?.tags)) {
      for (const rawTag of data.tags.slice(0, 6)) {
        const clean = sanitizeText(rawTag, 32);
        if (clean) tagSet.add(clean);
      }
    }

    return {
      replyText: reply,
      score,
      tags: Array.from(tagSet).slice(0, 8),
      matchedRuleReasons: ruleEval.matchedRuleReasons,
      summary,
      matchedProperties,
    };
  } catch {
    return {
      replyText: fallbackReply,
      score: fallbackScore,
      tags: ruleEval.tags,
      matchedRuleReasons: ruleEval.matchedRuleReasons,
      summary: fallbackSummary,
      matchedProperties,
    };
  }
}

function loadUniversalEmailConfigDirect(tenantId: string): UniversalEmailConfig | null {
  const vault = loadTenantVault(tenantId) as any;
  const cfg = vault.configs?.universal_email;
  if (!cfg || !cfg.connected || !cfg.email) return null;
  const password = getTenantSecretPlain(tenantId, 'UNIVERSAL_EMAIL_PASSWORD');
  if (!password) return null;
  return {
    preset: cfg.preset || 'gmail',
    email: String(cfg.email),
    password,
    imapHost: String(cfg.imapHost || 'imap.gmail.com'),
    imapPort: Number(cfg.imapPort || 993),
    smtpHost: String(cfg.smtpHost || 'smtp.gmail.com'),
    smtpPort: Number(cfg.smtpPort || 465),
  };
}

function getDirectInstagramCreds(tenantId: string) {
  const vault = loadTenantVault(tenantId) as any;
  const cfg = vault.configs?.instagram;
  const accessToken = getTenantSecretPlain(tenantId, 'INSTAGRAM_ACCESS_TOKEN');
  if (!accessToken || !cfg?.verified) return null;
  return {
    accessToken,
    igAccountId:
      getTenantSecretPlain(tenantId, 'INSTAGRAM_ACCOUNT_ID') ||
      String(cfg.metaAssetId || ''),
    pageId: String(cfg.metaPageId || ''),
    accountHandle: String(cfg.accountHandle || ''),
  };
}

function getDirectFacebookCreds(tenantId: string) {
  const vault = loadTenantVault(tenantId) as any;
  const cfg = vault.configs?.facebook;
  const accessToken =
    getTenantSecretPlain(tenantId, 'FACEBOOK_PAGE_ACCESS_TOKEN') ||
    getTenantSecretPlain(tenantId, 'FACEBOOK_PAGE_TOKEN');
  if (!accessToken || !cfg?.verified) return null;
  const pageId =
    getTenantSecretPlain(tenantId, 'FACEBOOK_PAGE_ID') ||
    String(cfg.metaPageId || cfg.metaAssetId || '');
  if (!pageId) return null;
  return {
    accessToken,
    pageId,
    pageName: String(cfg.accountHandle || 'Facebook Page'),
  };
}

function mergeLeadsIntoWorkspace(
  leads: any[],
  incomingLeads: UpsertLeadInput[],
  humanAgents: any[]
): any[] {
  const out = [...leads];
  for (const leadPayload of incomingLeads) {
    const emailLower =
      leadPayload.email && leadPayload.email.includes('@')
        ? leadPayload.email.toLowerCase().trim()
        : '';
    const phoneClean =
      leadPayload.phone && leadPayload.phone !== 'Not provided'
        ? leadPayload.phone.trim()
        : '';

    const idx = out.findIndex((l: any) => {
      if (!l) return false;
      if (l.id === leadPayload.id) return true;
      if (emailLower && String(l.email || '').toLowerCase().trim() === emailLower) {
        return true;
      }
      if (
        phoneClean &&
        phoneClean.length >= 4 &&
        String(l.phone || '').toLowerCase().trim() === phoneClean.toLowerCase()
      ) {
        return true;
      }
      return false;
    });

    if (idx >= 0) {
      const prev = out[idx];
      const mergedTags = Array.from(
        new Set([
          ...(Array.isArray(prev.tags) ? prev.tags : []),
          ...(Array.isArray(leadPayload.tags) ? leadPayload.tags : []),
        ])
      ).slice(0, 8);
      out[idx] = {
        ...prev,
        name: prev.name || leadPayload.name,
        qualificationScore: Math.max(
          Number(prev.qualificationScore || 0),
          leadPayload.score
        ),
        tags: mergedTags,
        matchedRuleReasons:
          leadPayload.matchedRuleReasons && leadPayload.matchedRuleReasons.length > 0
            ? leadPayload.matchedRuleReasons
            : prev.matchedRuleReasons,
        matchedProperties:
          leadPayload.matchedProperties.length > 0
            ? leadPayload.matchedProperties
            : prev.matchedProperties,
        suggestedReply: leadPayload.suggestedReply || prev.suggestedReply,
        lastContacted: leadPayload.lastContacted,
        notes: leadPayload.notes,
        serverAutoCaptured: true,
      };
    } else {
      out.unshift({
        id: leadPayload.id,
        name: leadPayload.name,
        email: leadPayload.email || 'Not provided',
        phone: leadPayload.phone || 'Not provided',
        source: leadPayload.source,
        budget: leadPayload.budget,
        timeline: 'Within 30 Days',
        propertyInterest: leadPayload.propertyInterest,
        qualificationScore: leadPayload.score,
        tags: Array.isArray(leadPayload.tags) ? leadPayload.tags : [],
        matchedRuleReasons: Array.isArray(leadPayload.matchedRuleReasons)
          ? leadPayload.matchedRuleReasons
          : [],
        status: 'AI Qualified',
        assignedEmployeeId: 'marcus',
        assignedHumanAgentId: humanAgents[0]?.id || undefined,
        lastContacted: leadPayload.lastContacted,
        notes: leadPayload.notes,
        matchedProperties: leadPayload.matchedProperties,
        suggestedReply: leadPayload.suggestedReply,
        serverAutoCaptured: true,
        createdAt: new Date().toISOString(),
      });
    }
  }
  return out;
}

interface SharedSyncContext {
  tenantId: string;
  initialVault: any;
  state: AutopilotSettings;
  properties: any[];
  existingLeadEmails: Set<string>;
  existingLeadPhones: Set<string>;
  agencyName: string;
  nowMs: number;
  seenSet: Set<string>;
  repliedSet: Set<string>;
  deps: LeadIntakeRouterDeps;
  forceManual?: boolean;
}

function isSenderInBurstCooldown(state: AutopilotSettings, senderKey: string, nowMs: number): boolean {
  if (!senderKey) return false;
  const last = Number(state.senderCooldowns[senderKey] || 0);
  return nowMs - last < SENDER_COOLDOWN_MS;
}

async function syncEmailChannel(ctx: SharedSyncContext): Promise<ChannelSyncDelta> {
  const delta = emptyChannelDelta();
  try {
    const imapCfg = loadUniversalEmailConfigDirect(ctx.tenantId);
    const nangoEmail = !imapCfg ? getTenantNangoEmailConnection(ctx.tenantId) : null;
    if (!imapCfg && !nangoEmail) return delta;

    const emailAssistantPrompt = String(
      ctx.initialVault.configs?.universal_email_settings?.assistantPrompt || ''
    );
    const selfEmail = imapCfg?.email || nangoEmail?.email || nangoEmail?.accountHandle || '';

    const inboxRes = imapCfg
      ? await fetchUniversalInboxMessages(imapCfg, { limit: 25 })
      : await fetchInboxViaNangoProxy(ctx.tenantId, {
          limit: 25,
          skipListCache: Boolean(ctx.forceManual),
        });

    const inboxOk = 'ok' in inboxRes ? Boolean(inboxRes.ok) : true;
    const inboxMessages = Array.isArray(inboxRes.messages) ? inboxRes.messages : [];
    const wasRateLimited = 'rateLimited' in inboxRes && Boolean(inboxRes.rateLimited);
    if (!inboxOk) {
      if (wasRateLimited) {
        if (ctx.forceManual && 'error' in inboxRes && inboxRes.error) {
          delta.error = `Email sync: ${inboxRes.error}`;
        }
        return delta;
      }
      if ('error' in inboxRes && inboxRes.error) {
        delta.error = `Email sync: ${inboxRes.error}`;
      }
      return delta;
    }

    const isSeeded = Boolean(ctx.state.seededChannels.email);
    const candidateEmails: Array<{
      msg: any;
      key: string;
      parsed: { name: string; email: string };
      isRecent: boolean;
    }> = [];

    for (const msg of inboxMessages) {
      const key = `email:${msg.id}`;
      if (ctx.seenSet.has(key)) continue;

      const parsed = parseEmailSender(msg.from || '');
      if (
        !parsed.email ||
        (selfEmail && parsed.email.toLowerCase().trim() === selfEmail.toLowerCase().trim())
      ) {
        delta.seenAdds.push(key);
        continue;
      }

      const msgMs = parseTimestampMs(msg.date || '');
      const isRecent = msgMs > 0 && ctx.nowMs - msgMs <= BASELINE_WINDOW_MS;
      delta.seenAdds.push(key);
      candidateEmails.push({ msg, key, parsed, isRecent });
    }

    const emailClassifications =
      candidateEmails.length > 0
        ? await classifyMessagesBatch({
            tenantId: ctx.tenantId,
            items: candidateEmails.map(({ msg, parsed }) => ({
              id: String(msg.id || ''),
              channel: 'email' as const,
              senderName: parsed.name,
              senderAddress: parsed.email,
              subject: msg.subject,
              body: msg.snippet,
              labelIds: Array.isArray(msg.labelIds) ? msg.labelIds : undefined,
              hasListUnsubscribe: Boolean(msg.hasListUnsubscribe),
              isBulkPrecedence: Boolean(msg.isBulkPrecedence),
              isExistingLeadThread: ctx.existingLeadEmails.has(
                parsed.email.toLowerCase()
              ),
            })),
            deps: ctx.deps,
            timeoutMs: 6500,
          })
        : [];

    const toProcessForReply: any[] = [];
    let baselineLeadsAdded = 0;
    let firstSeedRepliesAllowed = 3;

    for (let i = 0; i < candidateEmails.length; i++) {
      const { msg, key, parsed, isRecent } = candidateEmails[i];
      const cls = emailClassifications[i];
      if (!cls || cls.category !== 'LEAD') {
        // Normal daily messages and promotional emails are skipped cleanly
        continue;
      }

      if (!isSeeded && !isRecent) {
        if (baselineLeadsAdded < 10) {
          baselineLeadsAdded += 1;
          const matched = matchTopProperties(`${msg.subject} ${msg.snippet}`, ctx.properties);
          delta.leadsToUpsert.push({
            id: `gmail_auto_${crypto.randomBytes(4).toString('hex')}`,
            name: parsed.name,
            email: parsed.email,
            phone: 'Not provided',
            source: 'Gmail',
            budget: 'Inquired via Gmail',
            propertyInterest:
              matched[0]?.title || sanitizeText(msg.subject, 80) || 'Email Inquiry',
            score: Math.max(78, cls.confidence || 80),
            lastContacted: 'Received in Gmail inbox',
            notes: `[Gmail · ${cls.reason}] ${sanitizeText(msg.subject, 90)} — ${sanitizeText(msg.snippet, 120)}`,
            matchedProperties: matched,
          });
          delta.leadsCaptured += 1;
          delta.events.push({
            id: `ev_em_${msg.id}`,
            channel: 'Gmail',
            type: 'received_lead',
            sender: parsed.name,
            summary: `Lead email classified: "${sanitizeText(msg.subject, 80)}"`,
            timestamp: new Date().toISOString(),
          });
        }
        continue;
      }

      if (!isSeeded && isRecent) {
        if (firstSeedRepliesAllowed <= 0) continue;
        firstSeedRepliesAllowed -= 1;
      }

      toProcessForReply.push({ msg, key, parsed });
    }

    const handledSendersThisBatch = new Set<string>();
    await mapWithConcurrency(toProcessForReply, 4, async ({ msg, key, parsed }) => {
      const ai = await generateChannelAutoReply({
        tenantId: ctx.tenantId,
        channel: 'email',
        senderName: parsed.name,
        subject: msg.subject,
        incomingText: msg.snippet || msg.subject,
        agencyName: ctx.agencyName,
        assistantPrompt: emailAssistantPrompt,
        properties: ctx.properties,
        deps: ctx.deps,
      });

      delta.leadsToUpsert.push({
        id: `gmail_auto_${crypto.randomBytes(4).toString('hex')}`,
        name: parsed.name,
        email: parsed.email,
        phone: 'Not provided',
        source: 'Gmail',
        budget: 'Inquired via Gmail',
        propertyInterest:
          ai.matchedProperties[0]?.title ||
          sanitizeText(msg.subject, 80) ||
          'Email Inquiry',
        score: ai.score,
        lastContacted: 'Received on Gmail just now',
        notes: `${ai.summary} (Subject: "${sanitizeText(msg.subject, 90)}")`,
        matchedProperties: ai.matchedProperties,
        suggestedReply: ai.replyText,
        tags: ai.tags,
        matchedRuleReasons: ai.matchedRuleReasons,
      });
      delta.leadsCaptured += 1;
      delta.events.push({
        id: `ev_em_${msg.id}`,
        channel: 'Gmail',
        type: 'received_lead',
        sender: parsed.name,
        summary: `New email inquiry: "${sanitizeText(msg.subject, 80)}"`,
        timestamp: new Date().toISOString(),
      });

      const senderKey = `email:${parsed.email}`;
      if (
        ctx.state.enabled &&
        ctx.state.autoReplyEmail &&
        !ctx.repliedSet.has(key) &&
        !isSenderInBurstCooldown(ctx.state, senderKey, ctx.nowMs) &&
        !handledSendersThisBatch.has(senderKey)
      ) {
        handledSendersThisBatch.add(senderKey);
        delta.repliedAdds.push(key);
        const replySubj = String(msg.subject || '').toLowerCase().startsWith('re:')
          ? String(msg.subject)
          : `Re: ${msg.subject || 'Your Property Inquiry'}`;

        const sendRes = imapCfg
          ? await sendUniversalEmailMessage(imapCfg, {
              to: parsed.email,
              subject: replySubj,
              body: ai.replyText,
              inReplyTo: (msg as any).messageId,
            })
              .then((r) => ({ ok: true, id: r.id }))
              .catch((e: any) => ({ ok: false, error: e?.message }))
          : await sendEmailViaNangoProxy(ctx.tenantId, {
              to: parsed.email,
              subject: replySubj,
              body: ai.replyText,
              inReplyTo: (msg as any).messageId,
              threadId: (msg as any).threadId,
            });

        if (sendRes.ok) {
          delta.repliesSent += 1;
          delta.cooldownUpdates[senderKey] = Date.now();
          delta.events.push({
            id: `ev_em_re_${msg.id}`,
            channel: 'Gmail',
            type: 'auto_replied',
            sender: parsed.email,
            summary: `Auto-replied to ${parsed.name} regarding "${sanitizeText(msg.subject, 65)}"`,
            timestamp: new Date().toISOString(),
          });
        }
      }
    });

    delta.seededUpdates.email = true;
  } catch (err: any) {
    delta.error = `Email sync: ${err?.message || 'error'}`;
  }
  return delta;
}

async function syncInstagramChannel(ctx: SharedSyncContext): Promise<ChannelSyncDelta> {
  const delta = emptyChannelDelta();
  try {
    const igDirect = getDirectInstagramCreds(ctx.tenantId);
    const hasNangoIg = Boolean(
      getTenantNangoInstagramConnection(ctx.tenantId) ||
        getTenantNangoFacebookConnection(ctx.tenantId) ||
        ctx.initialVault.configs?.nango_instagram?.verified
    );
    if (!igDirect && !hasNangoIg) return delta;

    const igSettings = ctx.initialVault.configs?.instagram_settings || {};
    const igPrompt = String(igSettings.assistantPrompt || '');

    // Fetch DMs & media comments concurrently
    const [dmFetch, mediaFetch] = await Promise.all([
      (async () => {
        if (igDirect) {
          const targetNode = igDirect.pageId || 'me';
          const res = await fetch(
            `${GRAPH_BASE}/${encodeURIComponent(
              targetNode
            )}/conversations?platform=instagram&limit=25&fields=id,updated_time,participants,messages.limit(20){id,message,from,created_time}&access_token=${encodeURIComponent(
              igDirect.accessToken
            )}`,
            { signal: AbortSignal.timeout(9000) }
          );
          const data = (await res.json().catch(() => ({}))) as any;
          if (!res.ok || !Array.isArray(data?.data)) return [];
          const selfLower = igDirect.accountHandle.replace(/^@/, '').toLowerCase();
          return data.data.map((conv: any) => {
            const parts = Array.isArray(conv?.participants?.data)
              ? conv.participants.data
              : [];
            const other =
              parts.find(
                (p: any) =>
                  String(p?.id || '') !== igDirect.igAccountId &&
                  String(p?.id || '') !== igDirect.pageId &&
                  String(p?.username || '').toLowerCase() !== selfLower
              ) || parts[0];
            const msgs = sortMessagesNewestFirst(
              (Array.isArray(conv?.messages?.data) ? conv.messages.data : []).map(
                (m: any) => ({
                  id: String(m.id || ''),
                  text: String(m.message || ''),
                  fromId: String(m.from?.id || ''),
                  isFromMe:
                    String(m.from?.id || '') === igDirect.igAccountId ||
                    String(m.from?.id || '') === igDirect.pageId,
                  createdTime: String(m.created_time || ''),
                })
              )
            );
            return {
              conversationId: String(conv.id || ''),
              participantId: String(other?.id || ''),
              participantName: String(other?.name || other?.username || 'Instagram Buyer'),
              participantUsername: other?.username
                ? `@${String(other.username).replace(/^@/, '')}`
                : '',
              updatedTime: String(conv.updated_time || ''),
              messages: msgs,
            };
          });
        }
        const nangoIg = await fetchInstagramInboxViaNangoProxy(ctx.tenantId);
        return nangoIg.ok ? nangoIg.conversations : [];
      })(),
      (async () => {
        if (igDirect?.igAccountId) {
          const mRes = await fetch(
            `${GRAPH_BASE}/${encodeURIComponent(
              igDirect.igAccountId
            )}/media?limit=15&fields=id,caption,comments.limit(15){id,text,username,timestamp}&access_token=${encodeURIComponent(
              igDirect.accessToken
            )}`,
            { signal: AbortSignal.timeout(9000) }
          );
          const mData = (await mRes.json().catch(() => ({}))) as any;
          if (!mRes.ok || !Array.isArray(mData?.data)) return [];
          return mData.data.map((it: any) => ({
            id: String(it.id || ''),
            comments: (Array.isArray(it.comments?.data) ? it.comments.data : []).map(
              (c: any) => ({
                id: String(c.id || ''),
                text: String(c.text || ''),
                username: c.username ? `@${String(c.username).replace(/^@/, '')}` : '',
                timestamp: String(c.timestamp || ''),
              })
            ),
          }));
        }
        const nangoMedia = await fetchInstagramMediaViaNangoProxy(ctx.tenantId);
        return nangoMedia.ok ? nangoMedia.media : [];
      })(),
    ]);

    const isIgDmSeeded = Boolean(ctx.state.seededChannels.instagram_dms);
    const dmCandidates: any[] = [];
    for (const conv of dmFetch) {
      const sortedMsgs = sortMessagesNewestFirst(
        Array.isArray(conv.messages) ? conv.messages : []
      );
      const latest = sortedMsgs.find((m: any) => m?.text) || sortedMsgs[0];
      if (!latest || !latest.text || latest.isFromMe) continue;
      const key = `ig_dm:${latest.id || conv.conversationId}`;
      if (ctx.seenSet.has(key)) continue;

      const msgMs = parseTimestampMs(latest.createdTime || conv.updatedTime || '');
      const isRecent = msgMs > 0 && ctx.nowMs - msgMs <= BASELINE_WINDOW_MS;
      delta.seenAdds.push(key);
      if (!isIgDmSeeded && !isRecent) continue;

      dmCandidates.push({ conv, latest, key });
    }

    const dmClassifications =
      dmCandidates.length > 0
        ? await classifyMessagesBatch({
            tenantId: ctx.tenantId,
            items: dmCandidates.map(({ conv, latest }): ClassifyMessageInput => {
              const handle = conv.participantUsername || conv.participantName || conv.participantId;
              return {
                id: String(latest.id || ''),
                channel: 'instagram_dm',
                senderName: conv.participantName || handle,
                senderAddress: handle,
                body: latest.text,
                isExistingLeadThread:
                  (Array.isArray(conv.messages) && conv.messages.length > 1) ||
                  ctx.existingLeadPhones.has(String(handle).toLowerCase()),
              };
            }),
            deps: ctx.deps,
            timeoutMs: 5500,
          })
        : [];
    const dmTargets = dmCandidates.filter(
      (_item, idx) => dmClassifications[idx]?.category === 'LEAD'
    );

    await mapWithConcurrency(dmTargets, 4, async ({ conv, latest, key }) => {
      const label = conv.participantUsername || conv.participantName || conv.participantId;
      const ai = await generateChannelAutoReply({
        tenantId: ctx.tenantId,
        channel: 'instagram_dm',
        senderName: conv.participantName || label,
        incomingText: latest.text,
        agencyName: ctx.agencyName,
        assistantPrompt: igPrompt,
        properties: ctx.properties,
        deps: ctx.deps,
      });

      delta.leadsToUpsert.push({
        id: `ig_auto_${crypto.randomBytes(4).toString('hex')}`,
        name: conv.participantName || label,
        email: 'Not provided',
        phone: label,
        source: 'Instagram DM',
        budget: 'Inquired on Instagram',
        propertyInterest:
          ai.matchedProperties[0]?.title || sanitizeText(latest.text, 80),
        score: ai.score,
        lastContacted: 'Instagram DM just now',
        notes: `${ai.summary} (${label}: "${sanitizeText(latest.text, 120)}")`,
        matchedProperties: ai.matchedProperties,
        suggestedReply: ai.replyText,
        tags: ai.tags,
        matchedRuleReasons: ai.matchedRuleReasons,
      });
      delta.leadsCaptured += 1;
      delta.events.push({
        id: `ev_igdm_${latest.id}`,
        channel: 'Instagram',
        type: 'received_lead',
        sender: label,
        summary: `New Instagram DM: "${sanitizeText(latest.text, 85)}"`,
        timestamp: new Date().toISOString(),
      });

      const senderKey = `ig:${conv.participantId}`;
      if (
        ctx.state.enabled &&
        ctx.state.autoReplyInstagram &&
        conv.participantId &&
        !ctx.repliedSet.has(key) &&
        !isSenderInBurstCooldown(ctx.state, senderKey, ctx.nowMs)
      ) {
        delta.repliedAdds.push(key);
        let sentOk = false;
        if (igDirect) {
          const targetNode = igDirect.pageId || 'me';
          const gRes = await fetch(
            `${GRAPH_BASE}/${encodeURIComponent(targetNode)}/messages`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${igDirect.accessToken}`,
              },
              body: JSON.stringify({
                recipient: { id: conv.participantId },
                messaging_type: 'RESPONSE',
                message: { text: ai.replyText },
              }),
              signal: AbortSignal.timeout(9000),
            }
          );
          sentOk = gRes.ok;
        } else {
          const r = await sendInstagramDmViaNangoProxy(ctx.tenantId, {
            recipientId: conv.participantId,
            message: ai.replyText,
          });
          sentOk = r.ok;
        }
        if (sentOk) {
          delta.repliesSent += 1;
          delta.cooldownUpdates[senderKey] = Date.now();
          delta.events.push({
            id: `ev_igdm_re_${latest.id}`,
            channel: 'Instagram',
            type: 'auto_replied',
            sender: label,
            summary: `Auto-replied to ${label} on Instagram DM`,
            timestamp: new Date().toISOString(),
          });
        }
      }
    });
    delta.seededUpdates.instagram_dms = true;

    // Instagram Reel / Post Comments
    const isIgCmtSeeded = Boolean(ctx.state.seededChannels.instagram_comments);
    const ownHandleLower = (igDirect?.accountHandle || '').replace(/^@/, '').toLowerCase();
    const commentCandidates: any[] = [];
    for (const post of mediaFetch) {
      for (const c of Array.isArray(post.comments) ? post.comments : []) {
        if (!c.id || !c.text) continue;
        if (ownHandleLower && c.username.replace(/^@/, '').toLowerCase() === ownHandleLower) {
          continue;
        }
        const key = `ig_cmt:${c.id}`;
        if (ctx.seenSet.has(key)) continue;
        const cMs = parseTimestampMs(c.timestamp || '');
        const isRecent = cMs > 0 && ctx.nowMs - cMs <= BASELINE_WINDOW_MS;
        delta.seenAdds.push(key);
        if (!isIgCmtSeeded && !isRecent) continue;
        commentCandidates.push({ c, key });
      }
    }

    const commentClassifications =
      commentCandidates.length > 0
        ? await classifyMessagesBatch({
            tenantId: ctx.tenantId,
            items: commentCandidates.map(({ c }): ClassifyMessageInput => ({
              id: String(c.id || ''),
              channel: 'instagram_comment',
              senderName: c.username || 'Instagram Commenter',
              senderAddress: c.username || '',
              body: c.text,
            })),
            deps: ctx.deps,
            timeoutMs: 5500,
          })
        : [];
    const commentTargets = commentCandidates.filter(
      (_item, idx) => commentClassifications[idx]?.category === 'LEAD'
    );

    await mapWithConcurrency(commentTargets, 4, async ({ c, key }) => {
      const ai = await generateChannelAutoReply({
        tenantId: ctx.tenantId,
        channel: 'instagram_comment',
        senderName: c.username || 'Instagram Commenter',
        incomingText: c.text,
        agencyName: ctx.agencyName,
        assistantPrompt: igPrompt,
        properties: ctx.properties,
        deps: ctx.deps,
      });
      delta.leadsToUpsert.push({
        id: `ig_cmt_${crypto.randomBytes(4).toString('hex')}`,
        name: c.username || 'Instagram Commenter',
        email: 'Not provided',
        phone: c.username || 'Instagram',
        source: 'Instagram Reel Comment',
        budget: 'Inquired on Instagram',
        propertyInterest: ai.matchedProperties[0]?.title || sanitizeText(c.text, 80),
        score: ai.score,
        lastContacted: 'Commented on Instagram just now',
        notes: `${ai.summary} (Comment: "${sanitizeText(c.text, 120)}")`,
        matchedProperties: ai.matchedProperties,
        suggestedReply: ai.replyText,
        tags: ai.tags,
        matchedRuleReasons: ai.matchedRuleReasons,
      });
      delta.leadsCaptured += 1;
      delta.events.push({
        id: `ev_igcmt_${c.id}`,
        channel: 'Instagram',
        type: 'received_lead',
        sender: c.username || 'Commenter',
        summary: `New Reel/post comment: "${sanitizeText(c.text, 85)}"`,
        timestamp: new Date().toISOString(),
      });

      if (ctx.state.enabled && ctx.state.autoReplyInstagram && !ctx.repliedSet.has(key)) {
        delta.repliedAdds.push(key);
        let ok = false;
        if (igDirect) {
          const gRes = await fetch(
            `${GRAPH_BASE}/${encodeURIComponent(c.id)}/replies`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${igDirect.accessToken}`,
              },
              body: JSON.stringify({ message: ai.replyText }),
              signal: AbortSignal.timeout(9000),
            }
          );
          ok = gRes.ok;
        } else {
          const r = await replyInstagramCommentViaNangoProxy(ctx.tenantId, {
            commentId: c.id,
            message: ai.replyText,
          });
          ok = r.ok;
        }
        if (ok) {
          delta.repliesSent += 1;
          delta.events.push({
            id: `ev_igcmt_re_${c.id}`,
            channel: 'Instagram',
            type: 'auto_replied',
            sender: c.username || 'Commenter',
            summary: `Auto-replied to comment by ${c.username || 'buyer'}`,
            timestamp: new Date().toISOString(),
          });
        }
      }
    });
    delta.seededUpdates.instagram_comments = true;
  } catch (err: any) {
    delta.error = `Instagram sync: ${err?.message || 'error'}`;
  }
  return delta;
}

async function syncFacebookChannel(ctx: SharedSyncContext): Promise<ChannelSyncDelta> {
  const delta = emptyChannelDelta();
  try {
    const fbDirect = getDirectFacebookCreds(ctx.tenantId);
    const hasNangoFb = Boolean(
      getTenantNangoFacebookConnection(ctx.tenantId) ||
        ctx.initialVault.configs?.nango_facebook?.verified
    );
    if (!fbDirect && !hasNangoFb) return delta;

    const fbSettings = ctx.initialVault.configs?.facebook_settings || {};
    const fbPrompt = String(fbSettings.assistantPrompt || '');

    const [fbConvos, forms, fbPosts] = await Promise.all([
      (async () => {
        if (fbDirect) {
          const res = await fetch(
            `${GRAPH_BASE}/${encodeURIComponent(
              fbDirect.pageId
            )}/conversations?platform=messenger&fields=id,updated_time,participants,messages.limit(20){id,message,from,created_time}&limit=25&access_token=${encodeURIComponent(
              fbDirect.accessToken
            )}`,
            { signal: AbortSignal.timeout(9000) }
          );
          const data = (await res.json().catch(() => ({}))) as any;
          if (!res.ok || !Array.isArray(data?.data)) return [];
          return data.data.map((conv: any) => {
            const parts = Array.isArray(conv?.participants?.data)
              ? conv.participants.data
              : [];
            const other =
              parts.find((p: any) => String(p.id) !== fbDirect.pageId) || parts[0] || {};
            const msgs = sortMessagesNewestFirst(
              (Array.isArray(conv?.messages?.data) ? conv.messages.data : []).map(
                (m: any) => ({
                  id: String(m.id || ''),
                  text: String(m.message || ''),
                  fromId: String(m.from?.id || ''),
                  isFromMe: String(m.from?.id || '') === fbDirect.pageId,
                  createdTime: String(m.created_time || ''),
                })
              )
            );
            return {
              conversationId: String(conv.id || ''),
              participantId: String(other.id || ''),
              participantName: String(other.name || 'Facebook Buyer'),
              updatedTime: String(conv.updated_time || ''),
              messages: msgs,
            };
          });
        }
        const nangoFb = await fetchFacebookConversationsViaNangoProxy(ctx.tenantId);
        return nangoFb.ok ? nangoFb.conversations : [];
      })(),
      (async () => {
        if (fbDirect) {
          const lRes = await fetch(
            `${GRAPH_BASE}/${encodeURIComponent(
              fbDirect.pageId
            )}/leadgen_forms?fields=id,name,leads.limit(15){id,created_time,field_data}&limit=10&access_token=${encodeURIComponent(
              fbDirect.accessToken
            )}`,
            { signal: AbortSignal.timeout(9000) }
          );
          const lData = (await lRes.json().catch(() => ({}))) as any;
          if (!lRes.ok || !Array.isArray(lData?.data)) return [];
          return lData.data.map((f: any) => ({
            id: String(f.id || ''),
            name: String(f.name || 'Lead Form'),
            leads: (Array.isArray(f?.leads?.data) ? f.leads.data : []).map((ld: any) => {
              const fields: Record<string, string> = {};
              for (const item of Array.isArray(ld?.field_data) ? ld.field_data : []) {
                const k = String(item?.name || '').toLowerCase();
                const v = Array.isArray(item?.values) ? String(item.values[0] || '') : '';
                if (k && v) fields[k] = v;
              }
              return {
                id: String(ld.id || ''),
                createdTime: String(ld.created_time || ''),
                fullName:
                  fields.full_name ||
                  [fields.first_name, fields.last_name].filter(Boolean).join(' ') ||
                  'Facebook Lead',
                email: fields.email || '',
                phone: fields.phone_number || fields.phone || '',
                summary: Object.entries(fields)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join(' · '),
              };
            }),
          }));
        }
        const nangoForms = await fetchFacebookLeadAdsViaNangoProxy(ctx.tenantId);
        return nangoForms.ok ? nangoForms.forms : [];
      })(),
      (async () => {
        if (fbDirect) {
          const pRes = await fetch(
            `${GRAPH_BASE}/${encodeURIComponent(
              fbDirect.pageId
            )}/posts?fields=id,message,comments.limit(15){id,message,from,created_time}&limit=10&access_token=${encodeURIComponent(
              fbDirect.accessToken
            )}`,
            { signal: AbortSignal.timeout(9000) }
          );
          const pData = (await pRes.json().catch(() => ({}))) as any;
          if (!pRes.ok || !Array.isArray(pData?.data)) return [];
          return pData.data.map((p: any) => ({
            id: String(p.id || ''),
            comments: (Array.isArray(p?.comments?.data) ? p.comments.data : []).map(
              (c: any) => ({
                id: String(c.id || ''),
                text: String(c.message || ''),
                fromName: String(c.from?.name || 'Facebook User'),
                fromId: String(c.from?.id || ''),
                isFromMe: String(c.from?.id || '') === fbDirect.pageId,
                createdTime: String(c.created_time || ''),
              })
            ),
          }));
        }
        const nangoPosts = await fetchFacebookPostsViaNangoProxy(ctx.tenantId);
        return nangoPosts.ok ? nangoPosts.posts : [];
      })(),
    ]);

    // Messenger DMs
    const isFbDmSeeded = Boolean(ctx.state.seededChannels.facebook_messenger);
    const fbDmCandidates: any[] = [];
    for (const conv of fbConvos) {
      const sortedMsgs = sortMessagesNewestFirst(
        Array.isArray(conv.messages) ? conv.messages : []
      );
      const latest = sortedMsgs.find((m: any) => m?.text) || sortedMsgs[0];
      if (!latest || !latest.text || latest.isFromMe) continue;
      const key = `fb_dm:${latest.id || conv.conversationId}`;
      if (ctx.seenSet.has(key)) continue;

      const msgMs = parseTimestampMs(latest.createdTime || conv.updatedTime || '');
      const isRecent = msgMs > 0 && ctx.nowMs - msgMs <= BASELINE_WINDOW_MS;
      delta.seenAdds.push(key);
      if (!isFbDmSeeded && !isRecent) continue;

      fbDmCandidates.push({ conv, latest, key });
    }

    const fbDmClassifications =
      fbDmCandidates.length > 0
        ? await classifyMessagesBatch({
            tenantId: ctx.tenantId,
            items: fbDmCandidates.map(({ conv, latest }): ClassifyMessageInput => ({
              id: String(latest.id || ''),
              channel: 'facebook_dm',
              senderName: conv.participantName || 'Facebook User',
              senderAddress: String(conv.participantId || ''),
              body: latest.text,
              isExistingLeadThread:
                (Array.isArray(conv.messages) && conv.messages.length > 1) ||
                ctx.existingLeadPhones.has(String(conv.participantId || '').toLowerCase()),
            })),
            deps: ctx.deps,
            timeoutMs: 5500,
          })
        : [];
    const fbDmTargets = fbDmCandidates.filter(
      (_item, idx) => fbDmClassifications[idx]?.category === 'LEAD'
    );

    await mapWithConcurrency(fbDmTargets, 4, async ({ conv, latest, key }) => {
      const ai = await generateChannelAutoReply({
        tenantId: ctx.tenantId,
        channel: 'facebook_dm',
        senderName: conv.participantName,
        incomingText: latest.text,
        agencyName: ctx.agencyName,
        assistantPrompt: fbPrompt,
        properties: ctx.properties,
        deps: ctx.deps,
      });
      delta.leadsToUpsert.push({
        id: `fb_auto_${crypto.randomBytes(4).toString('hex')}`,
        name: conv.participantName,
        email: 'Not provided',
        phone: conv.participantId || 'Messenger',
        source: 'Facebook (Messenger DM)',
        budget: 'Inquired on Messenger',
        propertyInterest:
          ai.matchedProperties[0]?.title || sanitizeText(latest.text, 80),
        score: ai.score,
        lastContacted: 'Messenger DM just now',
        notes: `${ai.summary} (Messenger: "${sanitizeText(latest.text, 120)}")`,
        matchedProperties: ai.matchedProperties,
        suggestedReply: ai.replyText,
        tags: ai.tags,
        matchedRuleReasons: ai.matchedRuleReasons,
      });
      delta.leadsCaptured += 1;
      delta.events.push({
        id: `ev_fb_${latest.id}`,
        channel: 'Facebook',
        type: 'received_lead',
        sender: conv.participantName,
        summary: `New Messenger inquiry: "${sanitizeText(latest.text, 85)}"`,
        timestamp: new Date().toISOString(),
      });

      const senderKey = `fb:${conv.participantId}`;
      if (
        ctx.state.enabled &&
        ctx.state.autoReplyFacebook &&
        /^[0-9]{4,40}$/.test(String(conv.participantId || '')) &&
        !ctx.repliedSet.has(key) &&
        !isSenderInBurstCooldown(ctx.state, senderKey, ctx.nowMs)
      ) {
        delta.repliedAdds.push(key);
        let sentOk = false;
        if (fbDirect) {
          const gRes = await fetch(
            `${GRAPH_BASE}/${encodeURIComponent(
              fbDirect.pageId
            )}/messages?access_token=${encodeURIComponent(fbDirect.accessToken)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                recipient: { id: conv.participantId },
                messaging_type: 'RESPONSE',
                message: { text: ai.replyText },
              }),
              signal: AbortSignal.timeout(9000),
            }
          );
          sentOk = gRes.ok;
        } else {
          const r = await sendFacebookMessengerViaNangoProxy(ctx.tenantId, {
            recipientId: conv.participantId,
            message: ai.replyText,
          });
          sentOk = r.ok;
        }
        if (sentOk) {
          delta.repliesSent += 1;
          delta.cooldownUpdates[senderKey] = Date.now();
          delta.events.push({
            id: `ev_fb_re_${latest.id}`,
            channel: 'Facebook',
            type: 'auto_replied',
            sender: conv.participantName,
            summary: `Auto-replied to ${conv.participantName} on Messenger`,
            timestamp: new Date().toISOString(),
          });
        }
      }
    });
    delta.seededUpdates.facebook_messenger = true;

    // Facebook Page Post Comments
    const isFbCmtSeeded = Boolean(ctx.state.seededChannels.facebook_comments);
    const fbCommentCandidates: any[] = [];
    for (const post of fbPosts) {
      for (const c of Array.isArray(post.comments) ? post.comments : []) {
        if (!c.id || !c.text || c.isFromMe) continue;
        const key = `fb_cmt:${c.id}`;
        if (ctx.seenSet.has(key)) continue;
        const cMs = parseTimestampMs(c.createdTime || '');
        const isRecent = cMs > 0 && ctx.nowMs - cMs <= BASELINE_WINDOW_MS;
        delta.seenAdds.push(key);
        if (!isFbCmtSeeded && !isRecent) continue;
        fbCommentCandidates.push({ c, key });
      }
    }

    const fbCommentClassifications =
      fbCommentCandidates.length > 0
        ? await classifyMessagesBatch({
            tenantId: ctx.tenantId,
            items: fbCommentCandidates.map(({ c }): ClassifyMessageInput => ({
              id: String(c.id || ''),
              channel: 'facebook_comment',
              senderName: c.fromName || 'Facebook User',
              senderAddress: String(c.fromId || ''),
              body: c.text,
            })),
            deps: ctx.deps,
            timeoutMs: 5500,
          })
        : [];
    const fbCommentTargets = fbCommentCandidates.filter(
      (_item, idx) => fbCommentClassifications[idx]?.category === 'LEAD'
    );

    await mapWithConcurrency(fbCommentTargets, 4, async ({ c, key }) => {
      const ai = await generateChannelAutoReply({
        tenantId: ctx.tenantId,
        channel: 'facebook_comment',
        senderName: c.fromName || 'Facebook Commenter',
        incomingText: c.text,
        agencyName: ctx.agencyName,
        assistantPrompt: fbPrompt,
        properties: ctx.properties,
        deps: ctx.deps,
      });
      delta.leadsToUpsert.push({
        id: `fb_cmt_${crypto.randomBytes(4).toString('hex')}`,
        name: c.fromName || 'Facebook Commenter',
        email: 'Not provided',
        phone: c.fromId || 'Facebook',
        source: 'Facebook Post Comment',
        budget: 'Inquired on Facebook',
        propertyInterest: ai.matchedProperties[0]?.title || sanitizeText(c.text, 80),
        score: ai.score,
        lastContacted: 'Commented on Facebook just now',
        notes: `${ai.summary} (Comment: "${sanitizeText(c.text, 120)}")`,
        matchedProperties: ai.matchedProperties,
        suggestedReply: ai.replyText,
        tags: ai.tags,
        matchedRuleReasons: ai.matchedRuleReasons,
      });
      delta.leadsCaptured += 1;
      delta.events.push({
        id: `ev_fbcmt_${c.id}`,
        channel: 'Facebook',
        type: 'received_lead',
        sender: c.fromName || 'Commenter',
        summary: `New Facebook comment: "${sanitizeText(c.text, 85)}"`,
        timestamp: new Date().toISOString(),
      });

      if (ctx.state.enabled && ctx.state.autoReplyFacebook && !ctx.repliedSet.has(key)) {
        delta.repliedAdds.push(key);
        let ok = false;
        if (fbDirect) {
          const gRes = await fetch(
            `${GRAPH_BASE}/${encodeURIComponent(
              c.id
            )}/comments?access_token=${encodeURIComponent(fbDirect.accessToken)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ message: ai.replyText }),
              signal: AbortSignal.timeout(9000),
            }
          );
          ok = gRes.ok;
        } else {
          const r = await replyFacebookCommentViaNangoProxy(ctx.tenantId, {
            commentId: c.id,
            message: ai.replyText,
          });
          ok = r.ok;
        }
        if (ok) {
          delta.repliesSent += 1;
          delta.events.push({
            id: `ev_fbcmt_re_${c.id}`,
            channel: 'Facebook',
            type: 'auto_replied',
            sender: c.fromName || 'Commenter',
            summary: `Auto-replied to Facebook comment by ${c.fromName || 'buyer'}`,
            timestamp: new Date().toISOString(),
          });
        }
      }
    });
    delta.seededUpdates.facebook_comments = true;

    // Facebook Lead Ads capture
    const isLeadAdSeeded = Boolean(ctx.state.seededChannels.facebook_lead_ads);
    for (const form of forms) {
      for (const ld of Array.isArray(form.leads) ? form.leads : []) {
        if (!ld.id) continue;
        const key = `fb_leadad:${ld.id}`;
        if (ctx.seenSet.has(key)) continue;
        const lMs = parseTimestampMs(ld.createdTime || '');
        const isRecent = lMs > 0 && ctx.nowMs - lMs <= BASELINE_WINDOW_MS;
        delta.seenAdds.push(key);
        if (!isLeadAdSeeded && !isRecent) continue;

        const matched = matchTopProperties(`${form.name} ${ld.summary}`, ctx.properties);
        delta.leadsToUpsert.push({
          id: `fbad_${ld.id}`,
          name: ld.fullName,
          email: ld.email || 'Not provided',
          phone: ld.phone || 'Not provided',
          source: 'Facebook (Lead Ad)',
          budget: 'Inquired via Lead Ad',
          propertyInterest: matched[0]?.title || form.name,
          score: 88,
          lastContacted: 'Lead Ad received just now',
          notes: `[FB Lead Ad: ${form.name}] ${ld.summary}`,
          matchedProperties: matched,
        });
        delta.leadsCaptured += 1;
        delta.events.push({
          id: `ev_fbad_${ld.id}`,
          channel: 'Facebook',
          type: 'received_lead',
          sender: ld.fullName,
          summary: `Captured Facebook Lead Ad (${form.name})`,
          timestamp: new Date().toISOString(),
        });
      }
    }
    delta.seededUpdates.facebook_lead_ads = true;
  } catch (err: any) {
    delta.error = `Facebook sync: ${err?.message || 'error'}`;
  }
  return delta;
}

async function syncCalendarChannel(ctx: SharedSyncContext): Promise<ChannelSyncDelta> {
  const delta = emptyChannelDelta();
  try {
    if (!ctx.state.autoCaptureBookings) return delta;
    const bookings = await fetchCalendarBookingsViaNangoProxy(ctx.tenantId);
    const isCalSeeded = Boolean(ctx.state.seededChannels.calendars);
    const currentWs = loadTenantWorkspace(ctx.tenantId) || {};
    const existingMeetings = Array.isArray(currentWs.scheduledMeetings)
      ? currentWs.scheduledMeetings
      : [];
    const existingMeetingIds = new Set(
      existingMeetings.map((m: any) => String(m?.id || ''))
    );

    for (const b of bookings) {
      const key = `cal:${b.id}`;
      if (ctx.seenSet.has(key) || existingMeetingIds.has(b.id)) {
        delta.seenAdds.push(key);
        continue;
      }
      delta.seenAdds.push(key);

      const matched = matchTopProperties(`${b.title} ${b.notes || ''}`, ctx.properties);
      delta.meetingsToAdd.push({
        id: b.id,
        leadId: `cal_lead_${b.id}`,
        leadName: b.clientName,
        leadEmail: b.clientEmail || 'Not provided',
        propertyId: matched[0]?.id || '',
        propertyTitle: matched[0]?.title || b.title,
        scheduledFor: b.startTime || new Date().toISOString(),
        meetingType: b.meetingLink ? 'Video Call' : 'Property Tour',
        meetingLink: b.meetingLink || undefined,
        assignedEmployeeId: 'elena',
        status: 'Confirmed',
        notes: `[${b.source}] ${b.notes || b.title}`.slice(0, 200),
        serverAutoCaptured: true,
        createdAt: new Date().toISOString(),
      });
      delta.bookingsCaptured += 1;

      if (b.clientEmail && !isAutomatedEmailSender(b.clientEmail, '')) {
        delta.leadsToUpsert.push({
          id: `cal_lead_${b.id}`,
          name: b.clientName,
          email: b.clientEmail,
          phone: 'Not provided',
          source: b.source,
          budget: 'Booked Showing',
          propertyInterest: matched[0]?.title || b.title,
          score: 90,
          lastContacted: `Booked ${b.source} session`,
          notes: `Booked "${b.title}" (${b.startTime})`,
          matchedProperties: matched,
        });
        delta.leadsCaptured += 1;
      }

      if (isCalSeeded || delta.bookingsCaptured <= 5) {
        delta.events.push({
          id: `ev_cal_${b.id}`,
          channel: 'Calendar',
          type: 'booking_captured',
          sender: b.clientName,
          summary: `Captured ${b.source} booking: "${b.title}"`,
          timestamp: new Date().toISOString(),
        });
      }
    }
    delta.seededUpdates.calendars = true;
  } catch (err: any) {
    delta.error = `Calendar sync: ${err?.message || 'error'}`;
  }
  return delta;
}

async function runTenantSyncInternal(
  tenantId: string,
  deps: LeadIntakeRouterDeps,
  forceManual: boolean
): Promise<AutopilotSyncResult> {
  const initialVault = loadTenantVault(tenantId) as any;
  const state = getDefaultAutopilotState(initialVault);
  if (!state.enabled && !forceManual) {
    return {
      ok: true,
      skipped: true,
      leadsCaptured: 0,
      repliesSent: 0,
      bookingsCaptured: 0,
      errors: [],
    };
  }

  const ws = loadTenantWorkspace(tenantId) || {};
  const properties = Array.isArray(ws.properties) ? ws.properties : [];
  const existingLeads = Array.isArray(ws.leads) ? ws.leads : [];
  const existingLeadEmails = new Set<string>(
    existingLeads
      .map((l: any) => String(l?.email || '').trim().toLowerCase())
      .filter((e: string) => e.includes('@'))
  );
  const existingLeadPhones = new Set<string>(
    existingLeads
      .map((l: any) => String(l?.phone || '').trim().toLowerCase())
      .filter((p: string) => p && p !== 'not provided')
  );
  const agencyName = initialVault.configs?.lead_form?.agencyName || 'Estate Flow Ai';
  const ctx: SharedSyncContext = {
    tenantId,
    initialVault,
    state,
    properties,
    existingLeadEmails,
    existingLeadPhones,
    agencyName,
    nowMs: Date.now(),
    seenSet: new Set<string>(state.seenIds),
    repliedSet: new Set<string>(state.repliedIds),
    deps,
    forceManual,
  };

  // Run all channels concurrently with hard timeout protection per channel
  const channelResults = await Promise.all([
    withTimeout(syncEmailChannel(ctx), 22000, () => ({
      ...emptyChannelDelta(),
      error: 'Email sync timed out — will retry next cycle.',
    })),
    withTimeout(syncInstagramChannel(ctx), 22000, () => ({
      ...emptyChannelDelta(),
      error: 'Instagram sync timed out — will retry next cycle.',
    })),
    withTimeout(syncFacebookChannel(ctx), 22000, () => ({
      ...emptyChannelDelta(),
      error: 'Facebook sync timed out — will retry next cycle.',
    })),
    withTimeout(syncCalendarChannel(ctx), 18000, () => ({
      ...emptyChannelDelta(),
      error: 'Calendar sync timed out — will retry next cycle.',
    })),
  ]);

  let leadsCaptured = 0;
  let repliesSent = 0;
  let bookingsCaptured = 0;
  const errors: string[] = [];
  const allLeadsToUpsert: UpsertLeadInput[] = [];
  const allMeetingsToAdd: any[] = [];
  const allEvents: AutopilotEvent[] = [];
  const allSeenAdds: string[] = [];
  const allRepliedAdds: string[] = [];
  const allSeededUpdates: Record<string, boolean> = {};
  const allCooldownUpdates: Record<string, number> = {};

  for (const d of channelResults) {
    leadsCaptured += d.leadsCaptured;
    repliesSent += d.repliesSent;
    bookingsCaptured += d.bookingsCaptured;
    if (d.error) errors.push(d.error);
    allLeadsToUpsert.push(...d.leadsToUpsert);
    allMeetingsToAdd.push(...d.meetingsToAdd);
    allEvents.push(...d.events);
    allSeenAdds.push(...d.seenAdds);
    allRepliedAdds.push(...d.repliedAdds);
    Object.assign(allSeededUpdates, d.seededUpdates);
    Object.assign(allCooldownUpdates, d.cooldownUpdates);
  }

  // Persist CRM leads & calendar meetings cleanly in a single workspace write
  if (allLeadsToUpsert.length > 0 || allMeetingsToAdd.length > 0) {
    const freshWs = loadTenantWorkspace(tenantId) || {};
    const humanAgents = Array.isArray(freshWs.humanAgents) ? freshWs.humanAgents : [];
    const currentLeads = Array.isArray(freshWs.leads) ? freshWs.leads : [];
    const currentMeetings = Array.isArray(freshWs.scheduledMeetings)
      ? freshWs.scheduledMeetings
      : [];

    const nextLeads =
      allLeadsToUpsert.length > 0
        ? mergeLeadsIntoWorkspace(currentLeads, allLeadsToUpsert, humanAgents)
        : currentLeads;

    const existingMeetingIds = new Set(
      currentMeetings.map((m: any) => String(m?.id || ''))
    );
    const dedupNewMeetings = allMeetingsToAdd.filter(
      (m) => m?.id && !existingMeetingIds.has(String(m.id))
    );
    const nextMeetings =
      dedupNewMeetings.length > 0
        ? [...dedupNewMeetings, ...currentMeetings].slice(0, 100)
        : currentMeetings;

    saveTenantWorkspace(tenantId, {
      ...freshWs,
      leads: nextLeads,
      scheduledMeetings: nextMeetings,
    });
  }

  // Persist updated ledger cleanly onto freshest vault copy
  const latestVault = loadTenantVault(tenantId) as any;
  latestVault.configs = latestVault.configs || {};
  const prevLatest = getDefaultAutopilotState(latestVault);
  const mergedSeen = Array.from(
    new Set([...prevLatest.seenIds, ...allSeenAdds])
  ).slice(-400);
  const mergedReplied = Array.from(
    new Set([...prevLatest.repliedIds, ...allRepliedAdds])
  ).slice(-300);
  const mergedEvents = [...allEvents, ...prevLatest.recentEvents]
    .filter((ev, idx, arr) => arr.findIndex((x) => x.id === ev.id) === idx)
    .slice(0, 40);

  latestVault.configs.autopilot = {
    ...prevLatest,
    lastSyncedAt: new Date().toISOString(),
    seenIds: mergedSeen,
    repliedIds: mergedReplied,
    seededChannels: { ...prevLatest.seededChannels, ...allSeededUpdates },
    senderCooldowns: { ...prevLatest.senderCooldowns, ...allCooldownUpdates },
    recentEvents: mergedEvents,
  };
  saveTenantVault(tenantId, latestVault);

  return {
    ok: true,
    leadsCaptured,
    repliesSent,
    bookingsCaptured,
    errors,
  };
}

export async function syncTenantAutopilot(
  tenantId: string,
  deps: LeadIntakeRouterDeps,
  forceManual = false
): Promise<AutopilotSyncResult> {
  const existing = activeTenantSyncs.get(tenantId);
  if (existing) {
    const ageMs = Date.now() - existing.startedAt;
    if (ageMs < STALE_SYNC_LOCK_MS) {
      if (forceManual) {
        return withTimeout(existing.promise, 18000, () => ({
          ok: true,
          leadsCaptured: 0,
          repliesSent: 0,
          bookingsCaptured: 0,
          errors: ['Sync is finishing in the background.'],
        }));
      }
      return {
        ok: true,
        skipped: true,
        leadsCaptured: 0,
        repliesSent: 0,
        bookingsCaptured: 0,
        errors: [],
      };
    }
    activeTenantSyncs.delete(tenantId);
  }

  const syncPromise = withTimeout(
    runTenantSyncInternal(tenantId, deps, forceManual),
    TOTAL_SYNC_CEILING_MS,
    () => ({
      ok: true,
      leadsCaptured: 0,
      repliesSent: 0,
      bookingsCaptured: 0,
      errors: ['Channel sync hit time ceiling and will resume next cycle.'],
    })
  ).finally(() => {
    const curr = activeTenantSyncs.get(tenantId);
    if (curr?.promise === syncPromise) {
      activeTenantSyncs.delete(tenantId);
    }
  });

  activeTenantSyncs.set(tenantId, {
    promise: syncPromise,
    startedAt: Date.now(),
  });

  return syncPromise;
}

export function getTenantAutopilotStatusSummary(tenantId: string) {
  const vault = loadTenantVault(tenantId) as any;
  const state = getDefaultAutopilotState(vault);
  const waCfg = vault.configs?.whatsapp_clean || {};
  const waState = getWhatsAppQrState(tenantId);
  const imapCfg = vault.configs?.universal_email || {};
  const hasImapPwd = Boolean(getTenantSecretPlain(tenantId, 'UNIVERSAL_EMAIL_PASSWORD'));
  const nangoEmail = getTenantNangoEmailConnection(tenantId);
  const nangoIg = getTenantNangoInstagramConnection(tenantId);
  const nangoFb = getTenantNangoFacebookConnection(tenantId);
  const nangoConns = getTenantNangoConnections(tenantId);
  const calConnected = nangoConns.some((c) => {
    const k = `${c.providerConfigKey} ${c.provider}`.toLowerCase();
    return k.includes('calendar') || k.includes('calendly');
  });

  const igConnected = Boolean(
    (vault.configs?.instagram?.verified && getTenantSecretPlain(tenantId, 'INSTAGRAM_ACCESS_TOKEN')) ||
      nangoIg ||
      vault.configs?.nango_instagram?.verified
  );
  const fbConnected = Boolean(
    (vault.configs?.facebook?.verified &&
      (getTenantSecretPlain(tenantId, 'FACEBOOK_PAGE_ACCESS_TOKEN') ||
        getTenantSecretPlain(tenantId, 'FACEBOOK_PAGE_TOKEN'))) ||
      nangoFb ||
      vault.configs?.nango_facebook?.verified
  );
  const emailConnected = Boolean(
    (imapCfg.connected && imapCfg.email && hasImapPwd) || nangoEmail
  );

  return {
    enabled: state.enabled,
    autoReplyEmail: state.autoReplyEmail,
    autoReplyWhatsapp: Boolean(waCfg.autoReplyEnabled),
    autoReplyInstagram: state.autoReplyInstagram,
    autoReplyFacebook: state.autoReplyFacebook,
    autoCaptureBookings: state.autoCaptureBookings,
    lastSyncedAt: state.lastSyncedAt || null,
    syncing: activeTenantSyncs.has(tenantId),
    recentEvents: state.recentEvents.slice(0, 20),
    connectedChannels: {
      email: emailConnected,
      whatsapp: waState.connected,
      instagram: igConnected,
      facebook: fbConnected,
      calendar: calConnected,
    },
  };
}

export function registerAutopilotRoutes(
  app: Express,
  deps: LeadIntakeRouterDeps
): void {
  app.get('/api/autopilot/status', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const summary = getTenantAutopilotStatusSummary(tenant.tenantId);

    // Trigger non-blocking background sync if enabled and stale (>25s)
    if (summary.enabled && !activeTenantSyncs.has(tenant.tenantId)) {
      const lastMs = summary.lastSyncedAt ? Date.parse(summary.lastSyncedAt) : 0;
      if (!lastMs || Number.isNaN(lastMs) || Date.now() - lastMs > 25000) {
        void syncTenantAutopilot(tenant.tenantId, deps, false);
      }
    }

    res.json({
      ok: true,
      autopilot: summary,
    });
  });

  app.post('/api/autopilot/settings', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const vault = loadTenantVault(tenant.tenantId) as any;
    vault.configs = vault.configs || {};
    const prev = getDefaultAutopilotState(vault);
    const body = req.body || {};

    const nextEnabled =
      typeof body.enabled === 'boolean' ? body.enabled : prev.enabled;
    const nextEmail =
      typeof body.autoReplyEmail === 'boolean'
        ? body.autoReplyEmail
        : prev.autoReplyEmail;
    const nextIg =
      typeof body.autoReplyInstagram === 'boolean'
        ? body.autoReplyInstagram
        : prev.autoReplyInstagram;
    const nextFb =
      typeof body.autoReplyFacebook === 'boolean'
        ? body.autoReplyFacebook
        : prev.autoReplyFacebook;
    const nextCal =
      typeof body.autoCaptureBookings === 'boolean'
        ? body.autoCaptureBookings
        : prev.autoCaptureBookings;

    vault.configs.autopilot = {
      ...prev,
      enabled: nextEnabled,
      autoReplyEmail: nextEmail,
      autoReplyInstagram: nextIg,
      autoReplyFacebook: nextFb,
      autoCaptureBookings: nextCal,
      updatedAt: new Date().toISOString(),
    };

    if (typeof body.autoReplyWhatsapp === 'boolean') {
      vault.configs.whatsapp_clean = {
        ...(vault.configs.whatsapp_clean || {}),
        autoReplyEnabled: body.autoReplyWhatsapp,
        updatedAt: new Date().toISOString(),
      };
    }

    vault.configs.universal_email_settings = {
      ...(vault.configs.universal_email_settings || {}),
      autoReplyEnabled: nextEmail,
      updatedAt: new Date().toISOString(),
    };
    vault.configs.instagram_settings = {
      ...(vault.configs.instagram_settings || {}),
      autoReplyEnabled: nextIg,
      updatedAt: new Date().toISOString(),
    };
    vault.configs.facebook_settings = {
      ...(vault.configs.facebook_settings || {}),
      autoReplyEnabled: nextFb,
      updatedAt: new Date().toISOString(),
    };

    saveTenantVault(tenant.tenantId, vault);

    if (nextEnabled) {
      void syncTenantAutopilot(tenant.tenantId, deps, false);
    }

    res.json({
      ok: true,
      autopilot: getTenantAutopilotStatusSummary(tenant.tenantId),
    });
  });

  app.post('/api/autopilot/sync-now', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const result = await syncTenantAutopilot(tenant.tenantId, deps, true);
    res.json({
      ok: true,
      result,
      autopilot: getTenantAutopilotStatusSummary(tenant.tenantId),
    });
  });
}

export function startAutopilotDaemon(deps: LeadIntakeRouterDeps): void {
  if (daemonStarted) return;
  daemonStarted = true;

  const runCycle = async () => {
    try {
      const summary = getTenantIsolationSummary();
      const tenantIds = Array.from(
        new Set<string>([
          'admin_default',
          ...(Array.isArray(summary.isolatedVaultDirs) ? summary.isolatedVaultDirs : []),
        ])
      );
      await mapWithConcurrency(tenantIds, 4, async (tenantId) => {
        const vault = loadTenantVault(tenantId) as any;
        const state = getDefaultAutopilotState(vault);
        if (!state.enabled) return;
        await syncTenantAutopilot(tenantId, deps, false);
      });
    } catch (err) {
      console.warn('[Autopilot Daemon] Cycle warning:', err);
    }
  };

  setTimeout(() => {
    void runCycle();
  }, 3000);

  setInterval(() => {
    void runCycle();
  }, 20000);
}
