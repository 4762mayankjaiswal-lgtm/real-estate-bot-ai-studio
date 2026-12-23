import type { Express, Request, Response } from 'express';
import crypto from 'crypto';
import {
  resolveRequestTenant,
  loadTenantVault,
  saveTenantVault,
  getTenantSecretPlain,
  setTenantSecretPlain,
  loadTenantWorkspace,
  saveTenantWorkspace,
  appendLeadToTenantWorkspace,
  registerAssetRoute,
  findTenantByMetaAsset,
  getTenantIsolationSummary,
} from './tenantStore.ts';
import {
  startWhatsAppQrSession,
  requestWhatsAppPairingCode,
  getWhatsAppQrState,
  ensureRestoredIfPaired,
  sendWhatsAppQrMessage,
  sendWhatsAppQrMediaMessages,
  disconnectWhatsAppQrSession,
  type IncomingWhatsAppQrMessage,
} from './whatsappQrService.ts';
import {
  buildPropertyContextForPrompt,
  collectMediaForProperties,
  ensureReplyIncludesPropertyDetails,
  formatFullPropertyDossierText,
  isPropertyInquiryMessage,
  matchPropertiesWithFullDetails,
  selectPropertiesForInquiry,
  type EnrichedPropertyMatch,
} from './propertyDetailsHelper.ts';
import {
  resolveEmailConfigInput,
  verifyUniversalEmailConnection,
  fetchUniversalInboxMessages,
  sendUniversalEmailMessage,
  type UniversalEmailConfig,
} from './universalEmailService.ts';
import {
  getTenantNangoEmailConnection,
  sendEmailViaNangoProxy,
  fetchInboxViaNangoProxy,
  disconnectTenantNangoByProvider,
} from './nangoRouter.ts';
import {
  classifyMessagesBatch,
  classifySingleMessage,
  type ClassifyMessageInput,
} from './messageClassifier.ts';
import {
  normalizeQualificationConfig,
  evaluateQualificationRules,
  type LeadQualificationConfig,
} from './leadQualificationRules.ts';

export type MatchedPropertyResult = EnrichedPropertyMatch;

export interface LeadQualificationResult {
  score: number;
  tier: 'Hot' | 'Warm' | 'Cold';
  tags: string[];
  matchedRuleReasons: string[];
  summary: string;
  matchedProperties: MatchedPropertyResult[];
  suggestedReply: string;
  usedAiModel?: string;
}

export interface LeadIntakeRouterDeps {
  callLlmJson?: (params: {
    provider: string;
    model: string;
    apiKey: string;
    customBaseUrl?: string;
    systemInstruction: string;
    userPrompt: string;
  }) => Promise<{ data: any; usedProvider: string; usedModel: string }>;
  getLegacyAdminLlm?: () => {
    provider: string;
    model: string;
    baseUrl: string;
    apiKey: string;
  };
  onPublicLeadCaptured?: (params: {
    tenantId: string;
    lead: any;
    agencyName: string;
    rawBody: any;
  }) => Promise<void> | void;
}

function maskToken(val: string): string {
  const clean = String(val || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

function parsePriceNumber(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const text = String(raw || '')
    .toLowerCase()
    .replace(/,/g, '')
    .trim();
  if (!text) return 0;

  const crMatch = text.match(/([\d.]+)\s*(cr|crore)/i);
  if (crMatch) return Math.round(parseFloat(crMatch[1]) * 10_000_000);

  const lacMatch = text.match(/([\d.]+)\s*(l|lac|lakh)/i);
  if (lacMatch) return Math.round(parseFloat(lacMatch[1]) * 100_000);

  const mMatch = text.match(/([\d.]+)\s*m\b/i);
  if (mMatch) return Math.round(parseFloat(mMatch[1]) * 1_000_000);

  const kMatch = text.match(/([\d.]+)\s*k\b/i);
  if (kMatch) return Math.round(parseFloat(kMatch[1]) * 1_000);

  const digits = text.match(/[\d.]+/);
  return digits ? Math.round(parseFloat(digits[0])) : 0;
}

function sanitizeText(val: unknown, maxLen = 400): string {
  return String(val ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function normalizePhoneDigits(raw: string): string {
  return String(raw || '').replace(/[^\d]/g, '');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getOrCreateLeadFormToken(tenantId: string, agencyName?: string): string {
  const vault = loadTenantVault(tenantId) as any;
  vault.configs = vault.configs || {};
  let token = String(vault.configs.lead_form?.token || '').trim();
  if (!token) {
    token = `lf_${crypto.randomBytes(12).toString('hex')}`;
    vault.configs.lead_form = {
      ...(vault.configs.lead_form || {}),
      token,
      agencyName: agencyName || 'Estate Flow Ai',
      autoQualifyEnabled: true,
      autoReplyWhatsapp: false,
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault(tenantId, vault);
  }

  const assetKey = `lead_form:${token}`;
  const existing = findTenantByMetaAsset('facebook', assetKey);
  if (!existing || existing.tenantId !== tenantId) {
    registerAssetRoute({
      assetId: assetKey,
      channelId: 'facebook',
      tenantId,
      agencyName:
        vault.configs.lead_form?.agencyName || agencyName || 'Estate Flow Ai',
      accountHandle: token,
      displayName: `Website Lead Form (${tenantId})`,
      connectedAt: new Date().toISOString(),
    });
  }
  return token;
}

function getOrCreateWhatsAppWebhookTokens(
  tenantId: string,
  agencyName?: string
): { webhookToken: string; verifyToken: string } {
  const vault = loadTenantVault(tenantId) as any;
  vault.configs = vault.configs || {};
  const existingCfg = vault.configs.whatsapp_clean || {};
  let webhookToken = String(existingCfg.webhookToken || '').trim();
  let verifyToken = String(existingCfg.verifyToken || '').trim();
  let changed = false;

  if (!webhookToken) {
    webhookToken = `wa_${crypto.randomBytes(12).toString('hex')}`;
    changed = true;
  }
  if (!verifyToken) {
    verifyToken = `verify_${crypto.randomBytes(8).toString('hex')}`;
    changed = true;
  }

  if (changed) {
    vault.configs.whatsapp_clean = {
      ...existingCfg,
      webhookToken,
      verifyToken,
      autoReplyEnabled: Boolean(existingCfg.autoReplyEnabled),
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault(tenantId, vault);
  }

  const assetKey = `wa_webhook:${webhookToken}`;
  const route = findTenantByMetaAsset('whatsapp', assetKey);
  if (!route || route.tenantId !== tenantId) {
    registerAssetRoute({
      assetId: assetKey,
      channelId: 'whatsapp',
      tenantId,
      agencyName: agencyName || 'Estate Flow Ai',
      accountHandle: existingCfg.displayPhoneNumber || 'WhatsApp Business',
      displayName: `WhatsApp Webhook (${tenantId})`,
      connectedAt: new Date().toISOString(),
    });
  }

  return { webhookToken, verifyToken };
}

function runDeterministicQualificationAndMatch(
  lead: {
    name?: string;
    email?: string;
    phone?: string;
    budget?: string;
    timeline?: string;
    propertyInterest?: string;
    notes?: string;
  },
  properties: any[],
  agencyName: string,
  qualificationConfig?: LeadQualificationConfig
): LeadQualificationResult {
  const interestLower = `${lead.propertyInterest || ''} ${lead.notes || ''}`.toLowerCase();

  const resolvedConfig = qualificationConfig || normalizeQualificationConfig(null);
  const evalRes = evaluateQualificationRules(lead, resolvedConfig);
  const score = evalRes.score;
  const tier = evalRes.tier;

  const scoredProps: MatchedPropertyResult[] = matchPropertiesWithFullDetails(
    `${lead.propertyInterest || ''} ${lead.notes || ''}`,
    properties,
    lead.budget || '',
    3
  );

  const buyerFirst = (lead.name || 'there').trim().split(/\s+/)[0];
  const primaryMatches = selectPropertiesForInquiry(interestLower, scoredProps);
  const listingsText =
    primaryMatches.length > 0
      ? primaryMatches
          .map((m) => formatFullPropertyDossierText(m, { includeMediaUrls: true }))
          .join('\n\n')
      : 'We have several exclusive properties that match your criteria.';

  const suggestedReply = `Hi ${buyerFirst}, thank you for reaching out to ${agencyName}! Based on your criteria${
    lead.budget ? ` (${lead.budget})` : ''
  }, here are the full details, photos, and video for the best matching ${
    primaryMatches.length === 1 ? 'property' : 'properties'
  }:\n\n${listingsText}\n\nWould you like to schedule a private viewing this week?`;

  const summary = `${tier} buyer (${score}/100)${
    lead.budget ? ` · Budget ${lead.budget}` : ''
  }${lead.timeline ? ` · Timeline ${lead.timeline}` : ''}${
    scoredProps.length > 0
      ? ` · Top match: ${scoredProps[0].title}`
      : ''
  }`;

  return {
    score,
    tier,
    tags: evalRes.tags,
    matchedRuleReasons: evalRes.matchedRuleReasons,
    summary,
    matchedProperties: scoredProps,
    suggestedReply,
  };
}

function resolveAiCredentials(
  tenantId: string,
  deps: LeadIntakeRouterDeps,
  headerOverrides?: {
    provider?: string;
    model?: string;
    apiKey?: string;
    baseUrl?: string;
  }
): { provider: string; model: string; apiKey: string; customBaseUrl: string } | null {
  const tenantVault = loadTenantVault(tenantId);
  const legacy =
    tenantId === 'admin_default' && deps.getLegacyAdminLlm
      ? deps.getLegacyAdminLlm()
      : null;

  const explicitKey = (headerOverrides?.apiKey || '').trim();
  if (explicitKey) {
    return {
      provider: headerOverrides?.provider || tenantVault.llmProvider || 'openai',
      model: headerOverrides?.model || tenantVault.llmModel || 'gpt-4o-mini',
      apiKey: explicitKey,
      customBaseUrl: headerOverrides?.baseUrl || tenantVault.llmBaseUrl || '',
    };
  }

  const tenantKey = getTenantSecretPlain(tenantId, 'CUSTOM_LLM_API_KEY');
  if (tenantKey) {
    return {
      provider: tenantVault.llmProvider || 'openai',
      model: tenantVault.llmModel || 'gpt-4o-mini',
      apiKey: tenantKey,
      customBaseUrl: tenantVault.llmBaseUrl || '',
    };
  }

  if (legacy?.apiKey) {
    return {
      provider: legacy.provider || 'openai',
      model: legacy.model || 'gpt-4o-mini',
      apiKey: legacy.apiKey,
      customBaseUrl: legacy.baseUrl || '',
    };
  }

  const serverGeminiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (serverGeminiKey) {
    return {
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
      apiKey: serverGeminiKey,
      customBaseUrl: '',
    };
  }

  return null;
}

async function qualifyAndMatchWithOptionalAi(
  tenantId: string,
  lead: {
    name?: string;
    email?: string;
    phone?: string;
    budget?: string;
    timeline?: string;
    propertyInterest?: string;
    notes?: string;
  },
  properties: any[],
  agencyName: string,
  deps: LeadIntakeRouterDeps,
  headerOverrides?: {
    provider?: string;
    model?: string;
    apiKey?: string;
    baseUrl?: string;
  }
): Promise<LeadQualificationResult> {
  const vault = loadTenantVault(tenantId) as any;
  const qualConfig = normalizeQualificationConfig(
    vault?.configs?.lead_form?.qualificationConfig
  );
  const baseResult = runDeterministicQualificationAndMatch(
    lead,
    properties,
    agencyName,
    qualConfig
  );

  if (!deps.callLlmJson) return baseResult;

  const aiCreds = resolveAiCredentials(tenantId, deps, headerOverrides);
  if (!aiCreds) return baseResult;

  try {
    const activeRulesSummary = qualConfig.rules
      .filter((r) => r.enabled)
      .map(
        (r) =>
          `- ${r.label} (${r.points >= 0 ? `+${r.points}` : r.points} pts${
            r.tag ? `, tag: "${r.tag}"` : ''
          })`
      )
      .join('\n');
    const availableTagNames = qualConfig.availableTags.map((t) => t.name);

    const systemInstruction = `You are a concise real estate lead qualification assistant for ${agencyName}.
Apply this brokerage's custom scoring thresholds and criteria:
- Base score: ${qualConfig.baseScore}/100 | Hot >= ${qualConfig.hotThreshold} | Warm >= ${qualConfig.warmThreshold} | Cold < ${qualConfig.warmThreshold}
${qualConfig.customAiCriteria ? `- Custom Brokerage Criteria: ${qualConfig.customAiCriteria}` : ''}
${activeRulesSummary ? `- Configured Scoring Rules:\n${activeRulesSummary}` : ''}
- Deterministic Rule Baseline Already Evaluated: ${baseResult.score}/100 (${baseResult.matchedRuleReasons.join(', ') || 'No rules matched yet'})
- Allowed Lead Tags: ${availableTagNames.length > 0 ? availableTagNames.join(', ') : 'VIP Budget, Urgent, Cash / Pre-Approved, Investor, Nurture'}

Return ONLY valid JSON:
{
  "score": 85,
  "tier": "Hot" | "Warm" | "Cold",
  "tags": ["Tag1", "Tag2"],
  "summary": "1 concise sentence summarizing buyer readiness and best fit",
  "suggestedReply": "Warm, complete WhatsApp/email reply including ALL details of the matching property/properties (title, address, neighborhood, price, beds, baths, sqft, status, highlightTag, showingSlots), all available photo URLs and video URL, and offering to book a private viewing."
}`;

    const userPrompt = `Lead Details:
${JSON.stringify(lead)}

Top Matched Properties From Inventory (with full specs, photos, and video):
${JSON.stringify(baseResult.matchedProperties)}`;

    const { data, usedProvider, usedModel } = await deps.callLlmJson({
      provider: aiCreds.provider,
      model: aiCreds.model,
      apiKey: aiCreds.apiKey,
      customBaseUrl: aiCreds.customBaseUrl,
      systemInstruction,
      userPrompt,
    });

    const aiScore =
      typeof data?.score === 'number' && data.score >= 1 && data.score <= 100
        ? Math.min(99, Math.max(15, Math.round(data.score)))
        : baseResult.score;
    const aiTier: 'Hot' | 'Warm' | 'Cold' =
      aiScore >= qualConfig.hotThreshold
        ? 'Hot'
        : aiScore >= qualConfig.warmThreshold
        ? 'Warm'
        : 'Cold';

    const allowedTagLookup = new Map(
      availableTagNames.map((n) => [n.toLowerCase(), n])
    );
    const mergedTags = new Set<string>(baseResult.tags);
    if (Array.isArray(data?.tags)) {
      for (const rawTag of data.tags.slice(0, 6)) {
        const clean = sanitizeText(rawTag, 40);
        if (!clean) continue;
        const canonical = allowedTagLookup.get(clean.toLowerCase());
        if (canonical) {
          mergedTags.add(canonical);
        } else if (clean.length <= 28) {
          mergedTags.add(clean);
        }
      }
    }

    const rawAiReply = sanitizeText(data?.suggestedReply, 2600);
    const enrichedReply = rawAiReply
      ? ensureReplyIncludesPropertyDetails(
          rawAiReply,
          baseResult.matchedProperties,
          `${lead.propertyInterest || ''} ${lead.notes || ''}`,
          { includeMediaUrls: true }
        )
      : baseResult.suggestedReply;

    return {
      ...baseResult,
      score: aiScore,
      tier: aiTier,
      tags: Array.from(mergedTags).slice(0, 8),
      summary: sanitizeText(data?.summary, 240) || baseResult.summary,
      suggestedReply: enrichedReply,
      usedAiModel: `${usedProvider} · ${usedModel}`,
    };
  } catch {
    return baseResult;
  }
}

interface ConversationTurn {
  role: 'buyer' | 'agent';
  text: string;
  timestamp: string;
}

function buildSmartFallbackWhatsAppReply(params: {
  senderName: string;
  agencyName: string;
  latestMessage: string;
  history: ConversationTurn[];
  matchedProperties: MatchedPropertyResult[];
  allProperties: any[];
}): string {
  const first = (params.senderName || 'there').trim().split(/\s+/)[0];
  const lower = params.latestMessage.toLowerCase();
  const prevAgentTurns = params.history.filter((t) => t.role === 'agent').length;
  const targets = selectPropertiesForInquiry(
    params.latestMessage,
    params.matchedProperties
  );
  const top = targets[0];
  const askingProperty = isPropertyInquiryMessage(
    params.latestMessage,
    params.allProperties
  );

  if (askingProperty && targets.length > 0) {
    const dossiers = targets
      .map((prop) =>
        formatFullPropertyDossierText(prop, { includeMediaUrls: false })
      )
      .join('\n\n');
    return `Hi ${first}! Here are all the details for ${
      targets.length === 1 ? targets[0].title : 'our matching properties'
    }:\n\n${dossiers}\n\nSending the property photos and walkthrough video right below — would you like to book a viewing slot?`;
  }

  if (/^(hi|hello|hey|hii+|namaste|good\s*(morning|afternoon|evening))\b/.test(lower)) {
    return prevAgentTurns === 0
      ? `Hi ${first}! Welcome to ${params.agencyName}. What kind of property are you looking for—and do you have a preferred area or budget in mind?`
      : `Hey ${first}! How can I help you next? Feel free to ask about any property and I will send full details, photos, and the walkthrough video.`;
  }

  if (/(visit|viewing|tour|schedule|book|tomorrow|today|weekend|saturday|sunday|call)/.test(lower)) {
    return top
      ? `Great, ${first}! I can arrange a private viewing for ${top.title} (${top.neighborhood}). What day and time works best for you?`
      : `I'd be happy to set up a viewing or quick call, ${first}. What day and time works best for you?`;
  }

  if (/(thanks|thank you|ok|okay|sure|great|perfect|sounds good)/.test(lower)) {
    return `You're welcome, ${first}! Just reply here anytime if you'd like details, photos, or video of another listing, or to lock in a viewing time.`;
  }

  if (targets.length > 0 && prevAgentTurns === 0) {
    const dossiers = targets
      .map((prop) =>
        formatFullPropertyDossierText(prop, { includeMediaUrls: false })
      )
      .join('\n\n');
    return `Got your message, ${first}! Here is a property that may interest you:\n\n${dossiers}\n\nSharing the photos and video below as well — let me know your preferred budget or neighborhood to tailor further!`;
  }

  return `Got your message, ${first} — let me check on "${params.latestMessage.slice(0, 60)}" for you. Feel free to share a property name, neighborhood, or budget and I will send full details with photos and video right away.`;
}

async function generateWhatsAppConversationReply(params: {
  tenantId: string;
  senderName: string;
  fromPhone: string;
  latestMessage: string;
  history: ConversationTurn[];
  properties: any[];
  agencyName: string;
  assistantPrompt?: string;
  deps: LeadIntakeRouterDeps;
}): Promise<{
  replyText: string;
  score: number;
  tags: string[];
  matchedRuleReasons: string[];
  summary: string;
  extractedBudget?: string;
  extractedInterest?: string;
  extractedTimeline?: string;
  matchedProperties: MatchedPropertyResult[];
  mediaToSend: {
    images: Array<{ url: string; caption: string; propertyTitle: string }>;
    videos: Array<{ url: string; caption: string; propertyTitle: string }>;
  };
  usedAiModel?: string;
}> {
  const combinedBuyerContext = [
    ...params.history.filter((t) => t.role === 'buyer').map((t) => t.text),
    params.latestMessage,
  ].join(' | ');

  const vault = loadTenantVault(params.tenantId) as any;
  const qualConfig = normalizeQualificationConfig(
    vault?.configs?.lead_form?.qualificationConfig
  );

  const baseMatch = runDeterministicQualificationAndMatch(
    {
      name: params.senderName,
      phone: params.fromPhone,
      propertyInterest: params.latestMessage || combinedBuyerContext,
      notes: combinedBuyerContext,
    },
    params.properties,
    params.agencyName,
    qualConfig
  );

  const inquiryMatches = matchPropertiesWithFullDetails(
    params.latestMessage || combinedBuyerContext,
    params.properties,
    '',
    3
  );
  const effectiveMatches =
    inquiryMatches.length > 0 ? inquiryMatches : baseMatch.matchedProperties;
  const isAskingProperty = isPropertyInquiryMessage(
    params.latestMessage,
    params.properties
  );
  const mediaTargets = isAskingProperty
    ? selectPropertiesForInquiry(params.latestMessage, effectiveMatches)
    : [];
  const mediaToSend = collectMediaForProperties(mediaTargets);

  const fallbackReply = buildSmartFallbackWhatsAppReply({
    senderName: params.senderName,
    agencyName: params.agencyName,
    latestMessage: params.latestMessage,
    history: params.history,
    matchedProperties: effectiveMatches,
    allProperties: params.properties,
  });

  if (!params.deps.callLlmJson) {
    return {
      replyText: fallbackReply,
      score: baseMatch.score,
      tags: baseMatch.tags,
      matchedRuleReasons: baseMatch.matchedRuleReasons,
      summary: baseMatch.summary,
      matchedProperties: effectiveMatches,
      mediaToSend,
    };
  }

  const aiCreds = resolveAiCredentials(params.tenantId, params.deps);
  if (!aiCreds) {
    return {
      replyText: fallbackReply,
      score: baseMatch.score,
      tags: baseMatch.tags,
      matchedRuleReasons: baseMatch.matchedRuleReasons,
      summary: baseMatch.summary,
      matchedProperties: effectiveMatches,
      mediaToSend,
    };
  }

  try {
    const activeListings = buildPropertyContextForPrompt(params.properties, 12);

    const customRules = sanitizeText(params.assistantPrompt, 600);
    const availableTagNames = qualConfig.availableTags.map((t) => t.name);
    const systemInstruction = `You are a real human-sounding real estate advisor chatting live on WhatsApp for ${params.agencyName}.
Rules:
1. Read the full conversation history and respond DIRECTLY to the buyer's latest message.
2. NEVER repeat a greeting or message you already sent earlier in the conversation.
3. Match the buyer's language and tone (for example, if they message in Hindi/Hinglish, reply naturally in the same style).
4. WHENEVER the buyer asks about ANY property (or details, price, location, specs, photos, video, or options), share ALL available details of that property from Active Agency Listings (Title, Highlight Tag, Status, Full Address, Neighborhood, Price, Beds, Baths, Sq Ft, Available Tour Slots) clearly, and tell them you are sending the property photos and walkthrough video right below.
5. Only use facts from the Active Agency Listings below; do NOT invent listings or prices that aren't provided.
6. If the buyer hasn't mentioned budget, preferred area, or bedrooms yet (and isn't just asking for a specific listing), ask ONE natural follow-up question.
${qualConfig.customAiCriteria ? `\nLead Qualification Criteria:\n${qualConfig.customAiCriteria}\n` : ''}
${availableTagNames.length > 0 ? `Allowed Tags: ${availableTagNames.join(', ')}\n` : ''}
${customRules ? `\nAgency Custom Instructions:\n${customRules}\n` : ''}
Return ONLY valid JSON:
{
  "reply": "Your WhatsApp reply text including full property details when the buyer asks about a property",
  "score": 75,
  "tags": ["Tag1"],
  "summary": "1 short sentence updating the CRM note on what this buyer wants",
  "extractedBudget": "budget if mentioned in conversation, else empty string",
  "extractedInterest": "property type/area/listing if mentioned, else empty string",
  "extractedTimeline": "timeline if mentioned, else empty string"
}`;

    const transcript = params.history
      .slice(-10)
      .map((t) => `${t.role === 'buyer' ? 'Buyer' : 'Agent'}: ${t.text}`)
      .join('\n');

    const userPrompt = `Buyer Name: ${params.senderName}
Active Agency Listings (complete inventory details):
${activeListings.length > 0 ? JSON.stringify(activeListings) : 'No specific listings synced yet — ask about their requirements and offer to send curated options.'}

Conversation History So Far:
${transcript || '(First message from this buyer)'}

Buyer's Latest Message:
${params.latestMessage}`;

    const { data, usedProvider, usedModel } = await params.deps.callLlmJson({
      provider: aiCreds.provider,
      model: aiCreds.model,
      apiKey: aiCreds.apiKey,
      customBaseUrl: aiCreds.customBaseUrl,
      systemInstruction,
      userPrompt,
    });

    const rawAiReply = sanitizeText(data?.reply, 2800);
    const aiReply = rawAiReply
      ? isAskingProperty && effectiveMatches.length > 0
        ? ensureReplyIncludesPropertyDetails(
            rawAiReply,
            effectiveMatches,
            params.latestMessage,
            { includeMediaUrls: false }
          )
        : rawAiReply
      : fallbackReply;

    const extractedBudget = sanitizeText(data?.extractedBudget, 60) || undefined;
    const extractedInterest = sanitizeText(data?.extractedInterest, 140) || undefined;
    const extractedTimeline = sanitizeText(data?.extractedTimeline, 60) || undefined;

    const refinedEval = evaluateQualificationRules(
      {
        name: params.senderName,
        phone: params.fromPhone,
        budget: extractedBudget,
        timeline: extractedTimeline,
        propertyInterest: extractedInterest || combinedBuyerContext,
        notes: combinedBuyerContext,
      },
      qualConfig
    );

    const aiScore =
      typeof data?.score === 'number' && data.score >= 1 && data.score <= 100
        ? Math.round(data.score)
        : refinedEval.score;

    const tagSet = new Set<string>(refinedEval.tags);
    if (Array.isArray(data?.tags)) {
      for (const rawTag of data.tags.slice(0, 6)) {
        const clean = sanitizeText(rawTag, 32);
        if (clean) tagSet.add(clean);
      }
    }

    return {
      replyText: aiReply || fallbackReply,
      score: Math.max(aiScore, refinedEval.score),
      tags: Array.from(tagSet).slice(0, 8),
      matchedRuleReasons: refinedEval.matchedRuleReasons,
      summary: sanitizeText(data?.summary, 240) || baseMatch.summary,
      extractedBudget,
      extractedInterest,
      extractedTimeline,
      matchedProperties: effectiveMatches,
      mediaToSend,
      usedAiModel: `${usedProvider} · ${usedModel}`,
    };
  } catch {
    return {
      replyText: fallbackReply,
      score: baseMatch.score,
      tags: baseMatch.tags,
      matchedRuleReasons: baseMatch.matchedRuleReasons,
      summary: baseMatch.summary,
      matchedProperties: effectiveMatches,
      mediaToSend,
    };
  }
}

async function sendWhatsAppCloudMessage(
  tenantId: string,
  toPhoneRaw: string,
  textBody: string,
  media?: {
    images?: Array<{ url: string; caption?: string }>;
    videos?: Array<{ url: string; caption?: string }>;
  }
): Promise<{
  ok: boolean;
  messageId?: string;
  error?: string;
  to: string;
  imagesSent?: number;
  videosSent?: number;
}> {
  // Primary path: live QR-connected WhatsApp session
  const qrState = getWhatsAppQrState(tenantId);
  if (qrState.connected) {
    const textRes = await sendWhatsAppQrMessage(tenantId, toPhoneRaw, textBody);
    if (
      textRes.ok &&
      media &&
      ((media.images && media.images.length > 0) ||
        (media.videos && media.videos.length > 0))
    ) {
      const mediaRes = await sendWhatsAppQrMediaMessages({
        tenantId,
        toPhoneRaw,
        images: media.images,
        videos: media.videos,
      });
      return {
        ...textRes,
        imagesSent: mediaRes.imagesSent,
        videosSent: mediaRes.videosSent,
      };
    }
    return textRes;
  }

  const toDigits = normalizePhoneDigits(toPhoneRaw);
  if (toDigits.length < 7) {
    return {
      ok: false,
      to: toPhoneRaw,
      error: 'Enter a valid WhatsApp phone number with country code (e.g. +13105550199).',
    };
  }

  const vault = loadTenantVault(tenantId) as any;
  const phoneNumberId = String(
    vault.configs?.whatsapp_clean?.phoneNumberId ||
      getTenantSecretPlain(tenantId, 'WHATSAPP_PHONE_NUMBER_ID') ||
      ''
  ).trim();
  const accessToken = getTenantSecretPlain(tenantId, 'WHATSAPP_ACCESS_TOKEN');

  if (!phoneNumberId || !accessToken) {
    return {
      ok: false,
      to: `+${toDigits}`,
      error: 'WhatsApp is not connected yet. Scan the QR code in the WhatsApp tab first.',
    };
  }

  try {
    const resp = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          type: 'text',
          text: {
            preview_url: true,
            body: sanitizeText(textBody, 3500),
          },
        }),
      }
    );
    const data: any = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const metaErr =
        data?.error?.message ||
        `Meta WhatsApp API returned HTTP ${resp.status}`;
      return { ok: false, to: toDigits, error: metaErr };
    }
    const messageId = data?.messages?.[0]?.id || `wamid_${Date.now()}`;

    let imagesSent = 0;
    let videosSent = 0;
    const endpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`;

    for (const img of (media?.images || []).slice(0, 4)) {
      if (!img?.url) continue;
      const mResp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          type: 'image',
          image: {
            link: img.url,
            ...(img.caption ? { caption: img.caption.slice(0, 900) } : {}),
          },
        }),
      }).catch(() => null);
      if (mResp?.ok) imagesSent += 1;
    }

    for (const vid of (media?.videos || []).slice(0, 2)) {
      if (!vid?.url) continue;
      const vResp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: toDigits,
          type: 'video',
          video: {
            link: vid.url,
            ...(vid.caption ? { caption: vid.caption.slice(0, 900) } : {}),
          },
        }),
      }).catch(() => null);
      if (vResp?.ok) videosSent += 1;
    }

    return { ok: true, messageId, to: toDigits, imagesSent, videosSent };
  } catch (err: any) {
    return {
      ok: false,
      to: toDigits,
      error: err?.message || 'Network error reaching Meta WhatsApp Cloud API.',
    };
  }
}

export async function handleIncomingQrMessageForTenant(
  msg: IncomingWhatsAppQrMessage,
  deps: LeadIntakeRouterDeps
): Promise<void> {
  const tenantId = msg.tenantId;
  const textBody = sanitizeText(msg.textBody, 800);
  const senderName = sanitizeText(msg.senderName, 100) || `WhatsApp ${msg.fromPhone}`;
  const fromPhone = sanitizeText(msg.fromPhone, 40);
  if (!fromPhone || !textBody) return;

  const phoneKey = normalizePhoneDigits(fromPhone) || fromPhone;
  const vault = loadTenantVault(tenantId) as any;
  const ws = loadTenantWorkspace(tenantId) || {};
  const properties = Array.isArray(ws.properties) ? ws.properties : [];
  const humanAgents = Array.isArray(ws.humanAgents) ? ws.humanAgents : [];
  const agencyName =
    vault.configs?.lead_form?.agencyName || 'Estate Flow Ai';
  const waCfg = vault.configs?.whatsapp_clean || {};
  const conversations: Record<string, ConversationTurn[]> =
    waCfg.conversations && typeof waCfg.conversations === 'object'
      ? waCfg.conversations
      : {};
  const priorHistory: ConversationTurn[] = Array.isArray(conversations[phoneKey])
    ? conversations[phoneKey]
    : [];

  const existingLeads = Array.isArray(ws.leads) ? [...ws.leads] : [];
  const existingIdx = existingLeads.findIndex(
    (l: any) => l && normalizePhoneDigits(l.phone || '') === phoneKey && phoneKey.length >= 7
  );
  const isExistingLeadThread = existingIdx >= 0 || priorHistory.length > 0;

  const classification = await classifySingleMessage({
    tenantId,
    item: {
      id: msg.messageId,
      channel: 'whatsapp',
      senderName,
      senderAddress: fromPhone,
      body: textBody,
      isExistingLeadThread,
    },
    deps,
    timeoutMs: 4500,
  });

  const nowIso = new Date().toISOString();
  const prevMsgs = Array.isArray(waCfg.recentMessages) ? waCfg.recentMessages : [];

  if (classification.category !== 'LEAD') {
    // Normal daily message or promotional message: log with classification, do NOT pollute CRM or auto-reply with sales pitch
    const updatedMsgsNonLead = [
      {
        id: msg.messageId || `wa_in_${Date.now()}`,
        direction: 'inbound',
        phone: fromPhone,
        name: senderName,
        body: textBody,
        classification: {
          category: classification.category,
          confidence: classification.confidence,
          reason: classification.reason,
        },
        timestamp: nowIso,
      },
      ...prevMsgs,
    ].slice(0, 20);

    vault.configs = vault.configs || {};
    vault.configs.whatsapp_clean = {
      ...waCfg,
      recentMessages: updatedMsgsNonLead,
      updatedAt: nowIso,
    };
    saveTenantVault(tenantId, vault);
    return;
  }

  const aiConvo = await generateWhatsAppConversationReply({
    tenantId,
    senderName,
    fromPhone,
    latestMessage: textBody,
    history: priorHistory,
    properties,
    agencyName,
    assistantPrompt: waCfg.assistantPrompt,
    deps,
  });

  // Upsert CRM lead by phone number so multi-turn WhatsApp chats update the same lead cleanly
  if (existingIdx >= 0) {
    const prev = existingLeads[existingIdx];
    const mergedTags = Array.from(
      new Set([...(Array.isArray(prev.tags) ? prev.tags : []), ...(aiConvo.tags || [])])
    ).slice(0, 8);
    existingLeads[existingIdx] = {
      ...prev,
      name: prev.name && !prev.name.startsWith('WhatsApp ') ? prev.name : senderName,
      budget: aiConvo.extractedBudget || prev.budget || 'Discussing on WhatsApp',
      timeline: aiConvo.extractedTimeline || prev.timeline || 'Immediate',
      propertyInterest:
        aiConvo.extractedInterest ||
        aiConvo.matchedProperties[0]?.title ||
        prev.propertyInterest,
      qualificationScore: Math.max(Number(prev.qualificationScore || 0), aiConvo.score),
      tags: mergedTags,
      matchedRuleReasons: aiConvo.matchedRuleReasons,
      lastContacted: 'Messaged on WhatsApp just now',
      notes: `${aiConvo.summary} (Latest: "${textBody.slice(0, 120)}")`,
      matchedProperties: aiConvo.matchedProperties,
      suggestedReply: aiConvo.replyText,
      serverAutoCaptured: true,
    };
    saveTenantWorkspace(tenantId, { ...ws, leads: existingLeads });
  } else {
    const newLead = {
      id: `wa_qr_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      name: senderName,
      email: 'Not provided',
      phone: fromPhone,
      source: 'WhatsApp',
      budget: aiConvo.extractedBudget || 'Discussing on WhatsApp',
      timeline: aiConvo.extractedTimeline || 'Immediate',
      propertyInterest:
        aiConvo.extractedInterest ||
        aiConvo.matchedProperties[0]?.title ||
        textBody.slice(0, 80),
      qualificationScore: aiConvo.score,
      tags: aiConvo.tags,
      matchedRuleReasons: aiConvo.matchedRuleReasons,
      status: 'AI Qualified',
      assignedEmployeeId: 'marcus',
      assignedHumanAgentId: humanAgents[0]?.id || undefined,
      lastContacted: 'Messaged on WhatsApp just now',
      notes: `${aiConvo.summary} (WhatsApp: "${textBody.slice(0, 120)}")`,
      matchedProperties: aiConvo.matchedProperties,
      suggestedReply: aiConvo.replyText,
      serverAutoCaptured: true,
      createdAt: new Date().toISOString(),
    };
    appendLeadToTenantWorkspace(tenantId, newLead);
  }

  const updatedHistory: ConversationTurn[] = [
    ...priorHistory,
    { role: 'buyer' as const, text: textBody, timestamp: nowIso },
  ].slice(-12);

  const updatedMsgs = [
    {
      id: msg.messageId || `wa_in_${Date.now()}`,
      direction: 'inbound',
      phone: fromPhone,
      name: senderName,
      body: textBody,
      classification: {
        category: classification.category,
        confidence: classification.confidence,
        reason: classification.reason,
      },
      timestamp: nowIso,
    },
    ...prevMsgs,
  ].slice(0, 20);

  vault.configs = vault.configs || {};
  vault.configs.whatsapp_clean = {
    ...waCfg,
    recentMessages: updatedMsgs,
    conversations: {
      ...conversations,
      [phoneKey]: updatedHistory,
    },
    updatedAt: nowIso,
  };

  // Record in unified autopilot event stream
  const autoCfg = vault.configs.autopilot || {};
  const prevAutoEvents = Array.isArray(autoCfg.recentEvents) ? autoCfg.recentEvents : [];
  vault.configs.autopilot = {
    ...autoCfg,
    recentEvents: [
      {
        id: `ev_wa_${msg.messageId || Date.now()}`,
        channel: 'WhatsApp',
        type: 'received_lead',
        sender: senderName,
        summary: `Received WhatsApp lead: "${textBody.slice(0, 100)}"`,
        timestamp: nowIso,
      },
      ...prevAutoEvents,
    ].slice(0, 40),
  };
  saveTenantVault(tenantId, vault);

  if (waCfg.autoReplyEnabled) {
    const replyRes = await sendWhatsAppQrMessage(
      tenantId,
      fromPhone,
      aiConvo.replyText,
      msg.replyJid
    );
    let mediaSummary = '';
    if (
      replyRes.ok &&
      aiConvo.mediaToSend &&
      (aiConvo.mediaToSend.images.length > 0 ||
        aiConvo.mediaToSend.videos.length > 0)
    ) {
      const mediaRes = await sendWhatsAppQrMediaMessages({
        tenantId,
        toPhoneRaw: fromPhone,
        overrideJid: msg.replyJid,
        images: aiConvo.mediaToSend.images,
        videos: aiConvo.mediaToSend.videos,
      });
      const parts: string[] = [];
      if (mediaRes.imagesSent > 0) parts.push(`${mediaRes.imagesSent} photo(s)`);
      if (mediaRes.videosSent > 0) parts.push(`${mediaRes.videosSent} video(s)`);
      if (parts.length > 0) {
        mediaSummary = ` + sent ${parts.join(' & ')}`;
      }
    }
    if (replyRes.ok) {
      const latestVault = loadTenantVault(tenantId) as any;
      const latestWaCfg = latestVault.configs?.whatsapp_clean || {};
      const latestMsgs = Array.isArray(latestWaCfg.recentMessages)
        ? latestWaCfg.recentMessages
        : [];
      const latestConvos =
        latestWaCfg.conversations && typeof latestWaCfg.conversations === 'object'
          ? latestWaCfg.conversations
          : {};
      const replyIso = new Date().toISOString();
      const historyWithReply: ConversationTurn[] = [
        ...(Array.isArray(latestConvos[phoneKey]) ? latestConvos[phoneKey] : updatedHistory),
        { role: 'agent' as const, text: aiConvo.replyText, timestamp: replyIso },
      ].slice(-12);

      latestVault.configs = latestVault.configs || {};
      latestVault.configs.whatsapp_clean = {
        ...latestWaCfg,
        recentMessages: [
          {
            id: replyRes.messageId || `wa_auto_${Date.now()}`,
            direction: 'outbound',
            phone: replyRes.to,
            name: senderName,
            body: `${aiConvo.replyText}${mediaSummary}`,
            timestamp: replyIso,
          },
          ...latestMsgs,
        ].slice(0, 20),
        conversations: {
          ...latestConvos,
          [phoneKey]: historyWithReply,
        },
        updatedAt: replyIso,
      };
      const latestAutoCfg = latestVault.configs.autopilot || {};
      const latestAutoEvents = Array.isArray(latestAutoCfg.recentEvents)
        ? latestAutoCfg.recentEvents
        : [];
      latestVault.configs.autopilot = {
        ...latestAutoCfg,
        recentEvents: [
          {
            id: `ev_wa_reply_${replyRes.messageId || Date.now()}`,
            channel: 'WhatsApp',
            type: 'auto_replied',
            sender: senderName,
            summary: `Auto-replied on WhatsApp${mediaSummary}: "${aiConvo.replyText.slice(0, 90)}"`,
            timestamp: replyIso,
          },
          ...latestAutoEvents,
        ].slice(0, 40),
      };
      saveTenantVault(tenantId, latestVault);
    }
  }
}

export function ensureAllPairedWhatsAppSessionsAtBoot(
  deps: LeadIntakeRouterDeps
): void {
  try {
    const summary = getTenantIsolationSummary();
    const tenantIds = new Set<string>([
      'admin_default',
      ...(Array.isArray(summary.isolatedVaultDirs) ? summary.isolatedVaultDirs : []),
    ]);
    for (const tenantId of tenantIds) {
      ensureRestoredIfPaired(tenantId, (msg) =>
        handleIncomingQrMessageForTenant(msg, deps)
      );
    }
  } catch (err) {
    console.warn('[WhatsApp Boot Restore] Could not restore paired sessions:', err);
  }
}

export function registerLeadIntakeAndWhatsAppRoutes(
  app: Express,
  deps: LeadIntakeRouterDeps
) {
  // ============================================================================
  // STEP 1: WEBSITE LEAD FORM + AUTO-QUALIFICATION & PROPERTY MATCHING
  // ============================================================================

  app.get('/api/crm/lead-form/config', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const token = getOrCreateLeadFormToken(tenant.tenantId, tenant.agencyName);
    const vault = loadTenantVault(tenant.tenantId) as any;
    const cfg = vault.configs?.lead_form || {};
    const ws = loadTenantWorkspace(tenant.tenantId) || {};
    const allLeads = Array.isArray(ws.leads) ? ws.leads : [];
    const recentCaptures = allLeads
      .filter((l: any) => l && (l.source === 'Website Lead Form' || l.matchedProperties))
      .slice(0, 10);
    const qualificationConfig = normalizeQualificationConfig(
      cfg.qualificationConfig
    );

    res.json({
      ok: true,
      tenantId: tenant.tenantId,
      leadFormToken: token,
      formPath: `/lead-form/${token}`,
      webhookPath: `/api/public/lead-form/${token}`,
      agencyName: cfg.agencyName || tenant.agencyName || 'Estate Flow Ai',
      autoQualifyEnabled: cfg.autoQualifyEnabled !== false,
      autoReplyWhatsapp: Boolean(cfg.autoReplyWhatsapp),
      qualificationConfig,
      recentCaptures,
    });
  });

  app.post('/api/crm/lead-form/settings', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const token = getOrCreateLeadFormToken(tenant.tenantId, tenant.agencyName);
    const {
      agencyName,
      autoQualifyEnabled,
      autoReplyWhatsapp,
      qualificationConfig: rawQualConfig,
    } = req.body || {};

    const vault = loadTenantVault(tenant.tenantId) as any;
    vault.configs = vault.configs || {};
    const nextQualificationConfig =
      rawQualConfig !== undefined
        ? normalizeQualificationConfig(rawQualConfig)
        : normalizeQualificationConfig(
            vault.configs.lead_form?.qualificationConfig
          );

    vault.configs.lead_form = {
      ...(vault.configs.lead_form || {}),
      token,
      agencyName:
        sanitizeText(agencyName, 100) ||
        vault.configs.lead_form?.agencyName ||
        tenant.agencyName ||
        'Estate Flow Ai',
      autoQualifyEnabled:
        typeof autoQualifyEnabled === 'boolean'
          ? autoQualifyEnabled
          : vault.configs.lead_form?.autoQualifyEnabled !== false,
      autoReplyWhatsapp:
        typeof autoReplyWhatsapp === 'boolean'
          ? autoReplyWhatsapp
          : Boolean(vault.configs.lead_form?.autoReplyWhatsapp),
      qualificationConfig: nextQualificationConfig,
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault(tenant.tenantId, vault);

    res.json({
      ok: true,
      leadFormToken: token,
      agencyName: vault.configs.lead_form.agencyName,
      autoQualifyEnabled: vault.configs.lead_form.autoQualifyEnabled,
      autoReplyWhatsapp: vault.configs.lead_form.autoReplyWhatsapp,
      qualificationConfig: nextQualificationConfig,
    });
  });

  app.get('/api/public/lead-form/:token', (req: Request, res: Response) => {
    const token = sanitizeText(req.params.token, 80);
    const route = findTenantByMetaAsset('facebook', `lead_form:${token}`);
    if (!route) {
      return res.status(404).json({
        ok: false,
        error: 'Lead form link not found.',
      });
    }

    const vault = loadTenantVault(route.tenantId) as any;
    const ws = loadTenantWorkspace(route.tenantId) || {};
    const properties = (Array.isArray(ws.properties) ? ws.properties : [])
      .filter((p: any) => p && String(p.status || 'Active') !== 'Sold')
      .slice(0, 20)
      .map((p: any) => ({
        id: String(p.id || ''),
        title: String(p.title || ''),
        neighborhood: String(p.neighborhood || ''),
        priceFormatted: String(p.priceFormatted || ''),
        beds: Number(p.beds || 0),
        baths: Number(p.baths || 0),
      }));

    res.json({
      ok: true,
      agencyName:
        vault.configs?.lead_form?.agencyName ||
        route.agencyName ||
        'Estate Flow Ai',
      properties,
    });
  });

  app.options('/api/public/lead-form/:token', (_req: Request, res: Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.status(204).end();
  });

  app.post('/api/public/lead-form/:token', async (req: Request, res: Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const token = sanitizeText(req.params.token, 80);
    const route = findTenantByMetaAsset('facebook', `lead_form:${token}`);
    if (!route) {
      return res.status(404).json({
        ok: false,
        error: 'Invalid lead form link.',
      });
    }

    const body = req.body || {};
    const name = sanitizeText(body.name || body.fullName || body.full_name, 120);
    const email = sanitizeText(body.email, 160);
    const phone = sanitizeText(body.phone || body.mobile || body.whatsapp, 40);
    const budget = sanitizeText(body.budget, 80);
    const propertyInterest = sanitizeText(
      body.propertyInterest || body.property || body.location,
      160
    );
    const timeline = sanitizeText(body.timeline || '30 Days', 60);
    const message = sanitizeText(body.message || body.notes, 800);
    const source = sanitizeText(body.source || 'Website Lead Form', 60);

    if (!name || (!email && !phone)) {
      return res.status(400).json({
        ok: false,
        error: 'Please enter your name and either an email address or phone number.',
      });
    }

    const tenantId = route.tenantId;
    const vault = loadTenantVault(tenantId) as any;
    const ws = loadTenantWorkspace(tenantId) || {};
    const agencyName =
      vault.configs?.lead_form?.agencyName ||
      route.agencyName ||
      'Estate Flow Ai';
    const properties = Array.isArray(ws.properties) ? ws.properties : [];
    const humanAgents = Array.isArray(ws.humanAgents) ? ws.humanAgents : [];

    const qualification = await qualifyAndMatchWithOptionalAi(
      tenantId,
      {
        name,
        email,
        phone,
        budget,
        timeline,
        propertyInterest,
        notes: message,
      },
      properties,
      agencyName,
      deps
    );

    const qualCfg = normalizeQualificationConfig(
      vault.configs?.lead_form?.qualificationConfig
    );
    const newLead = {
      id: `lead_form_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      name,
      email: email || 'Not provided',
      phone: phone || 'Not provided',
      source,
      budget: budget || 'Flexible',
      timeline,
      propertyInterest:
        propertyInterest ||
        qualification.matchedProperties[0]?.title ||
        'General Inquiry',
      qualificationScore: qualification.score,
      tags: qualification.tags,
      matchedRuleReasons: qualification.matchedRuleReasons,
      status:
        qualification.score >= qualCfg.warmThreshold
          ? 'AI Qualified'
          : 'Unqualified',
      assignedEmployeeId: 'marcus',
      assignedHumanAgentId: humanAgents[0]?.id || undefined,
      lastContacted: `Captured from ${source} just now`,
      notes: `${message ? `${message} — ` : ''}${qualification.summary}`,
      matchedProperties: qualification.matchedProperties,
      suggestedReply: qualification.suggestedReply,
      createdAt: new Date().toISOString(),
    };

    appendLeadToTenantWorkspace(tenantId, newLead);

    if (deps.onPublicLeadCaptured) {
      try {
        await deps.onPublicLeadCaptured({
          tenantId,
          lead: newLead,
          agencyName,
          rawBody: body,
        });
      } catch {
        // never fail public submission if notification email has transient issue
      }
    }

    let whatsappAutoReplyStatus: { sent: boolean; detail: string } | null = null;
    if (vault.configs?.lead_form?.autoReplyWhatsapp && phone) {
      const formMedia = collectMediaForProperties(
        selectPropertiesForInquiry(
          `${propertyInterest} ${message}`,
          qualification.matchedProperties
        )
      );
      const sendRes = await sendWhatsAppCloudMessage(
        tenantId,
        phone,
        qualification.suggestedReply,
        formMedia
      );
      whatsappAutoReplyStatus = {
        sent: sendRes.ok,
        detail: sendRes.ok
          ? `Sent matched properties${
              sendRes.imagesSent || sendRes.videosSent
                ? ` (${sendRes.imagesSent || 0} photos, ${sendRes.videosSent || 0} video)`
                : ''
            } to ${sendRes.to} on WhatsApp`
          : sendRes.error || 'WhatsApp auto-reply skipped',
      };
    }

    return res.json({
      ok: true,
      lead: newLead,
      qualification,
      whatsappAutoReply: whatsappAutoReplyStatus,
    });
  });

  app.post('/api/crm/qualify-and-match', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const { lead, properties } = req.body || {};
    if (!lead || !lead.name) {
      return res.status(400).json({
        ok: false,
        error: 'Lead details are required for qualification and property matching.',
      });
    }

    const vault = loadTenantVault(tenant.tenantId) as any;
    const ws = loadTenantWorkspace(tenant.tenantId) || {};
    const inventory =
      Array.isArray(properties) && properties.length > 0
        ? properties
        : Array.isArray(ws.properties)
        ? ws.properties
        : [];
    const agencyName =
      vault.configs?.lead_form?.agencyName ||
      tenant.agencyName ||
      'Estate Flow Ai';

    const qualification = await qualifyAndMatchWithOptionalAi(
      tenant.tenantId,
      lead,
      inventory,
      agencyName,
      deps,
      {
        provider: (req.headers['x-llm-provider'] as string) || undefined,
        model: (req.headers['x-llm-model'] as string) || undefined,
        apiKey: (req.headers['x-llm-api-key'] as string) || undefined,
        baseUrl: (req.headers['x-llm-base-url'] as string) || undefined,
      }
    );

    return res.json({
      ok: true,
      qualification,
    });
  });

  // ============================================================================
  // STEP 2: SIMPLE QR CODE WHATSAPP CONNECTION (SCAN LIKE WHATSAPP WEB)
  // ============================================================================

  const handleIncomingQrMessage = async (msg: IncomingWhatsAppQrMessage) => {
    await handleIncomingQrMessageForTenant(msg, deps);
  };

  app.get('/api/whatsapp/status', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    ensureRestoredIfPaired(tenant.tenantId, handleIncomingQrMessage);
    const qrState = getWhatsAppQrState(tenant.tenantId);
    const vault = loadTenantVault(tenant.tenantId) as any;
    const cfg = vault.configs?.whatsapp_clean || {};

    res.json({
      ok: true,
      status: qrState.status,
      connected: qrState.connected,
      qrDataUrl: qrState.qrDataUrl,
      qrUpdatedAt: qrState.qrUpdatedAt,
      pairingCode: qrState.pairingCode,
      phoneNumber: qrState.phoneNumber,
      displayName: qrState.displayName,
      lastError: qrState.lastError,
      autoReplyEnabled: Boolean(cfg.autoReplyEnabled),
      assistantPrompt: String(cfg.assistantPrompt || ''),
      recentMessages: Array.isArray(cfg.recentMessages)
        ? cfg.recentMessages.slice(0, 15)
        : [],
    });
  });

  app.post('/api/whatsapp/qr/start', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const forceRestart = Boolean(req.body?.forceRestart);
    try {
      const qrState = await startWhatsAppQrSession(
        tenant.tenantId,
        handleIncomingQrMessage,
        forceRestart
      );
      const vault = loadTenantVault(tenant.tenantId) as any;
      const cfg = vault.configs?.whatsapp_clean || {};

      return res.json({
        ok: true,
        status: qrState.status,
        connected: qrState.connected,
        qrDataUrl: qrState.qrDataUrl,
        qrUpdatedAt: qrState.qrUpdatedAt,
        pairingCode: qrState.pairingCode,
        phoneNumber: qrState.phoneNumber,
        displayName: qrState.displayName,
        lastError: qrState.lastError,
        autoReplyEnabled: Boolean(cfg.autoReplyEnabled),
        assistantPrompt: String(cfg.assistantPrompt || ''),
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not start WhatsApp QR session.',
      });
    }
  });

  app.post('/api/whatsapp/pairing-code', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const phoneNumber = sanitizeText(req.body?.phoneNumber, 30);
    try {
      const result = await requestWhatsAppPairingCode(
        tenant.tenantId,
        phoneNumber,
        handleIncomingQrMessage
      );
      const vault = loadTenantVault(tenant.tenantId) as any;
      const cfg = vault.configs?.whatsapp_clean || {};

      if (!result.ok) {
        return res.status(400).json({
          ok: false,
          error: result.error || 'Could not generate pairing code.',
          status: result.status,
          lastError: result.lastError,
        });
      }

      return res.json({
        ok: true,
        status: result.status,
        connected: result.connected,
        qrDataUrl: null,
        pairingCode: result.pairingCode,
        phoneNumber: result.phoneNumber,
        displayName: result.displayName,
        lastError: result.lastError,
        autoReplyEnabled: Boolean(cfg.autoReplyEnabled),
        assistantPrompt: String(cfg.assistantPrompt || ''),
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not request WhatsApp pairing code.',
      });
    }
  });

  app.post('/api/whatsapp/settings', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const { autoReplyEnabled, assistantPrompt } = req.body || {};
    const vault = loadTenantVault(tenant.tenantId) as any;
    vault.configs = vault.configs || {};
    const prev = vault.configs.whatsapp_clean || {};
    vault.configs.whatsapp_clean = {
      ...prev,
      autoReplyEnabled:
        typeof autoReplyEnabled === 'boolean'
          ? autoReplyEnabled
          : Boolean(prev.autoReplyEnabled),
      assistantPrompt:
        typeof assistantPrompt === 'string'
          ? sanitizeText(assistantPrompt, 600)
          : String(prev.assistantPrompt || ''),
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault(tenant.tenantId, vault);
    res.json({
      ok: true,
      autoReplyEnabled: vault.configs.whatsapp_clean.autoReplyEnabled,
      assistantPrompt: vault.configs.whatsapp_clean.assistantPrompt,
    });
  });

  app.post('/api/whatsapp/sync-inventory', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const { properties } = req.body || {};
    if (!Array.isArray(properties)) {
      return res.status(400).json({ ok: false, error: 'Properties array required.' });
    }
    const ws = loadTenantWorkspace(tenant.tenantId) || {};
    saveTenantWorkspace(tenant.tenantId, {
      ...ws,
      properties: properties.slice(0, 100),
      updatedAt: new Date().toISOString(),
    });
    return res.json({ ok: true, count: Math.min(properties.length, 100) });
  });

  app.post('/api/whatsapp/draft-reply', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const { recipientPhone, recipientName, promptNote, properties } = req.body || {};
    const vault = loadTenantVault(tenant.tenantId) as any;
    const ws = loadTenantWorkspace(tenant.tenantId) || {};
    const waCfg = vault.configs?.whatsapp_clean || {};
    const agencyName =
      vault.configs?.lead_form?.agencyName || tenant.agencyName || 'Estate Flow Ai';
    const inventory =
      Array.isArray(properties) && properties.length > 0
        ? properties
        : Array.isArray(ws.properties)
        ? ws.properties
        : [];
    const phoneKey = normalizePhoneDigits(String(recipientPhone || ''));
    const conversations: Record<string, ConversationTurn[]> =
      waCfg.conversations && typeof waCfg.conversations === 'object'
        ? waCfg.conversations
        : {};
    const history: ConversationTurn[] = phoneKey && Array.isArray(conversations[phoneKey])
      ? conversations[phoneKey]
      : [];

    const aiRes = await generateWhatsAppConversationReply({
      tenantId: tenant.tenantId,
      senderName: sanitizeText(recipientName, 80) || 'there',
      fromPhone: sanitizeText(recipientPhone, 40) || '',
      latestMessage:
        sanitizeText(promptNote, 400) ||
        history[history.length - 1]?.text ||
        'Write a friendly follow-up message asking how their property search is going and offering a quick viewing.',
      history,
      properties: inventory,
      agencyName,
      assistantPrompt: waCfg.assistantPrompt,
      deps,
    });

    return res.json({
      ok: true,
      draft: aiRes.replyText,
      usedAiModel: aiRes.usedAiModel || null,
    });
  });

  app.post('/api/whatsapp/disconnect', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    await disconnectWhatsAppQrSession(tenant.tenantId);
    setTenantSecretPlain(tenant.tenantId, 'WHATSAPP_ACCESS_TOKEN', '');
    setTenantSecretPlain(tenant.tenantId, 'WHATSAPP_PHONE_NUMBER_ID', '');
    const vault = loadTenantVault(tenant.tenantId) as any;
    if (vault.configs?.whatsapp_clean) {
      vault.configs.whatsapp_clean = {
        ...vault.configs.whatsapp_clean,
        verified: false,
        autoReplyEnabled: false,
        updatedAt: new Date().toISOString(),
      };
      saveTenantVault(tenant.tenantId, vault);
    }
    res.json({ ok: true, connected: false, status: 'disconnected' });
  });

  app.post('/api/whatsapp/send', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const { to, message, leadName, matchedProperties } = req.body || {};
    const cleanMsg = sanitizeText(message, 3500);
    if (!to || !cleanMsg) {
      return res.status(400).json({
        ok: false,
        error: 'Recipient phone number and message text are required.',
      });
    }

    const media = Array.isArray(matchedProperties) && matchedProperties.length > 0
      ? collectMediaForProperties(
          matchPropertiesWithFullDetails(cleanMsg, matchedProperties, '', 2)
        )
      : undefined;

    const result = await sendWhatsAppCloudMessage(
      tenant.tenantId,
      String(to),
      cleanMsg,
      media
    );

    if (!result.ok) {
      return res.status(400).json(result);
    }

    const vault = loadTenantVault(tenant.tenantId) as any;
    vault.configs = vault.configs || {};
    const prevMsgs = Array.isArray(vault.configs.whatsapp_clean?.recentMessages)
      ? vault.configs.whatsapp_clean.recentMessages
      : [];
    vault.configs.whatsapp_clean = {
      ...(vault.configs.whatsapp_clean || {}),
      recentMessages: [
        {
          id: result.messageId,
          direction: 'outbound',
          phone: result.to,
          name: sanitizeText(leadName, 80) || result.to,
          body: cleanMsg,
          timestamp: new Date().toISOString(),
        },
        ...prevMsgs,
      ].slice(0, 20),
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault(tenant.tenantId, vault);

    return res.json(result);
  });

  // Meta Webhook Challenge Verification
  app.get('/api/webhooks/whatsapp/:token', (req: Request, res: Response) => {
    const token = sanitizeText(req.params.token, 80);
    const route = findTenantByMetaAsset('whatsapp', `wa_webhook:${token}`);
    if (!route) {
      return res.status(404).send('Unknown webhook');
    }

    const vault = loadTenantVault(route.tenantId) as any;
    const expectedVerify = String(
      vault.configs?.whatsapp_clean?.verifyToken || ''
    );
    const mode = String(req.query['hub.mode'] || '');
    const incomingToken = String(req.query['hub.verify_token'] || '');
    const challenge = String(req.query['hub.challenge'] || '');

    if (
      mode === 'subscribe' &&
      expectedVerify &&
      timingSafeEqualStr(incomingToken, expectedVerify)
    ) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send('Verification token mismatch');
  });

  // Meta Incoming WhatsApp Message Receiver
  app.post('/api/webhooks/whatsapp/:token', async (req: Request, res: Response) => {
    const token = sanitizeText(req.params.token, 80);
    const route = findTenantByMetaAsset('whatsapp', `wa_webhook:${token}`);
    if (!route) {
      return res.status(404).json({ ok: false, error: 'Unknown webhook' });
    }

    const tenantId = route.tenantId;
    const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
    const processed: any[] = [];

    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change?.value || {};
        const contacts = Array.isArray(value.contacts) ? value.contacts : [];
        const messages = Array.isArray(value.messages) ? value.messages : [];

        for (const msg of messages) {
          const fromPhone = sanitizeText(msg?.from, 40);
          const textBody = sanitizeText(
            msg?.text?.body || msg?.button?.text || '[Media message]',
            800
          );
          if (!fromPhone) continue;

          const contact = contacts.find((c: any) => c?.wa_id === fromPhone);
          const senderName =
            sanitizeText(contact?.profile?.name, 100) || `WhatsApp ${fromPhone}`;

          const vault = loadTenantVault(tenantId) as any;
          const ws = loadTenantWorkspace(tenantId) || {};
          const properties = Array.isArray(ws.properties) ? ws.properties : [];
          const humanAgents = Array.isArray(ws.humanAgents) ? ws.humanAgents : [];
          const agencyName =
            vault.configs?.lead_form?.agencyName ||
            route.agencyName ||
            'Estate Flow Ai';

          const existingLeadsList = Array.isArray(ws.leads) ? ws.leads : [];
          const fromDigits = normalizePhoneDigits(fromPhone);
          const isExistingLeadThread =
            fromDigits.length >= 7 &&
            existingLeadsList.some(
              (l: any) => l && normalizePhoneDigits(l.phone || '') === fromDigits
            );

          const classification = await classifySingleMessage({
            tenantId,
            item: {
              id: msg?.id,
              channel: 'whatsapp',
              senderName,
              senderAddress: fromPhone,
              body: textBody,
              isExistingLeadThread,
            },
            deps,
            timeoutMs: 4500,
          });

          const prevMsgs = Array.isArray(
            vault.configs?.whatsapp_clean?.recentMessages
          )
            ? vault.configs.whatsapp_clean.recentMessages
            : [];

          if (classification.category !== 'LEAD') {
            vault.configs.whatsapp_clean = {
              ...(vault.configs.whatsapp_clean || {}),
              recentMessages: [
                {
                  id: msg?.id || `wa_in_${Date.now()}`,
                  direction: 'inbound',
                  phone: `+${fromPhone}`,
                  name: senderName,
                  body: textBody,
                  classification: {
                    category: classification.category,
                    confidence: classification.confidence,
                    reason: classification.reason,
                  },
                  timestamp: new Date().toISOString(),
                },
                ...prevMsgs,
              ].slice(0, 20),
              updatedAt: new Date().toISOString(),
            };
            saveTenantVault(tenantId, vault);
            continue;
          }

          const qualification = await qualifyAndMatchWithOptionalAi(
            tenantId,
            {
              name: senderName,
              phone: `+${fromPhone}`,
              propertyInterest: textBody,
              notes: textBody,
            },
            properties,
            agencyName,
            deps
          );

          const newLead = {
            id: `wa_lead_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            name: senderName,
            email: 'Not provided',
            phone: `+${fromPhone}`,
            source: 'WhatsApp',
            budget: 'Discussing on WhatsApp',
            timeline: 'Immediate',
            propertyInterest:
              qualification.matchedProperties[0]?.title ||
              textBody.slice(0, 80),
            qualificationScore: qualification.score,
            tags: qualification.tags,
            matchedRuleReasons: qualification.matchedRuleReasons,
            status: 'AI Qualified',
            assignedEmployeeId: 'marcus',
            assignedHumanAgentId: humanAgents[0]?.id || undefined,
            lastContacted: 'Messaged on WhatsApp just now',
            notes: `WhatsApp message: "${textBody}" — ${qualification.summary}`,
            matchedProperties: qualification.matchedProperties,
            suggestedReply: qualification.suggestedReply,
            createdAt: new Date().toISOString(),
          };

          appendLeadToTenantWorkspace(tenantId, newLead);

          vault.configs.whatsapp_clean = {
            ...(vault.configs.whatsapp_clean || {}),
            recentMessages: [
              {
                id: msg?.id || `wa_in_${Date.now()}`,
                direction: 'inbound',
                phone: `+${fromPhone}`,
                name: senderName,
                body: textBody,
                classification: {
                  category: classification.category,
                  confidence: classification.confidence,
                  reason: classification.reason,
                },
                timestamp: new Date().toISOString(),
              },
              ...prevMsgs,
            ].slice(0, 20),
            updatedAt: new Date().toISOString(),
          };
          saveTenantVault(tenantId, vault);

          if (vault.configs?.whatsapp_clean?.autoReplyEnabled) {
            const webhookMedia = collectMediaForProperties(
              selectPropertiesForInquiry(textBody, qualification.matchedProperties)
            );
            await sendWhatsAppCloudMessage(
              tenantId,
              fromPhone,
              qualification.suggestedReply,
              webhookMedia
            );
          }

          processed.push(newLead.id);
        }
      }
    }

    res.status(200).json({ ok: true, processedCount: processed.length });
  });

  // =========================================================================
  // STEP 3: GMAIL AI EMAIL DRAFTING & BUYER INQUIRY LEAD IMPORT
  // =========================================================================

  function parseEmailSenderHeader(fromHeader: string): {
    name: string;
    email: string;
  } {
    const raw = sanitizeText(fromHeader, 200);
    const angleMatch = raw.match(/^(.*?)<([^>]+)>$/);
    if (angleMatch) {
      const cleanName = angleMatch[1].replace(/^["'\s]+|["'\s]+$/g, '').trim();
      const cleanEmail = angleMatch[2].trim().toLowerCase();
      return {
        name: cleanName || cleanEmail.split('@')[0] || 'Email Lead',
        email: cleanEmail,
      };
    }
    const emailMatch = raw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    const email = emailMatch ? emailMatch[0].toLowerCase() : '';
    return {
      name: email ? email.split('@')[0] : raw || 'Email Lead',
      email,
    };
  }

  app.post('/api/gmail/import-lead', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const fromHeader = sanitizeText(req.body?.from, 200);
      const subject = sanitizeText(req.body?.subject, 240);
      const snippet = sanitizeText(req.body?.snippet, 1200);
      const parsed = parseEmailSenderHeader(fromHeader);

      if (!parsed.email) {
        return res.status(400).json({
          ok: false,
          error: 'Could not extract a valid sender email address.',
        });
      }

      const ws = loadTenantWorkspace(tenant.tenantId) || {};
      const vault = loadTenantVault(tenant.tenantId) as any;
      const properties =
        Array.isArray(req.body?.properties) && req.body.properties.length > 0
          ? req.body.properties
          : Array.isArray(ws.properties)
          ? ws.properties
          : [];
      const humanAgents = Array.isArray(ws.humanAgents) ? ws.humanAgents : [];
      const agencyName =
        vault.configs?.lead_form?.agencyName || 'Estate Flow Ai';

      const headerOverrides = {
        provider: String(req.headers['x-llm-provider'] || ''),
        model: String(req.headers['x-llm-model'] || ''),
        apiKey: String(req.headers['x-llm-api-key'] || ''),
        baseUrl: String(req.headers['x-llm-base-url'] || ''),
      };

      const combinedContext = `${subject}. ${snippet}`.trim();
      const [qualification, classification] = await Promise.all([
        qualifyAndMatchWithOptionalAi(
          tenant.tenantId,
          {
            name: parsed.name,
            email: parsed.email,
            propertyInterest: subject || snippet.slice(0, 80),
            notes: combinedContext,
          },
          properties,
          agencyName,
          deps,
          headerOverrides
        ),
        classifySingleMessage({
          tenantId: tenant.tenantId,
          item: {
            channel: 'email',
            senderName: parsed.name,
            senderAddress: parsed.email,
            subject,
            body: snippet,
          },
          deps,
          headerOverrides,
          timeoutMs: 4500,
        }),
      ]);

      const existingLeads = Array.isArray(ws.leads) ? [...ws.leads] : [];
      const existingIdx = existingLeads.findIndex(
        (l: any) =>
          l &&
          typeof l.email === 'string' &&
          l.email.trim().toLowerCase() === parsed.email
      );

      if (existingIdx >= 0) {
        const prev = existingLeads[existingIdx];
        const mergedTags = Array.from(
          new Set([
            ...(Array.isArray(prev.tags) ? prev.tags : []),
            ...(qualification.tags || []),
          ])
        ).slice(0, 8);
        const updatedLead = {
          ...prev,
          name: prev.name || parsed.name,
          qualificationScore: Math.max(
            Number(prev.qualificationScore || 0),
            qualification.score
          ),
          tags: mergedTags,
          matchedRuleReasons: qualification.matchedRuleReasons,
          matchedProperties: qualification.matchedProperties,
          suggestedReply: qualification.suggestedReply,
          lastContacted: 'Emailed via Gmail just now',
          notes: `${qualification.summary} (Gmail: "${subject.slice(0, 100)}")`,
        };
        existingLeads[existingIdx] = updatedLead;
        saveTenantWorkspace(tenant.tenantId, { ...ws, leads: existingLeads });
        return res.json({
          ok: true,
          alreadyExisted: true,
          lead: updatedLead,
          qualification,
          classification,
        });
      }

      const newLead = {
        id: `gmail_lead_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        name: parsed.name,
        email: parsed.email,
        phone: 'Not provided',
        source: 'Gmail',
        budget: 'Inquired via Gmail',
        timeline: 'Within 30 Days',
        propertyInterest:
          qualification.matchedProperties[0]?.title ||
          subject.slice(0, 80) ||
          'Property Inquiry',
        qualificationScore: qualification.score,
        tags: qualification.tags,
        matchedRuleReasons: qualification.matchedRuleReasons,
        status: 'AI Qualified',
        assignedEmployeeId: 'marcus',
        assignedHumanAgentId: humanAgents[0]?.id || undefined,
        lastContacted: 'Emailed via Gmail just now',
        notes: `${qualification.summary} (Gmail: "${subject.slice(0, 100)}")`,
        matchedProperties: qualification.matchedProperties,
        suggestedReply: qualification.suggestedReply,
        createdAt: new Date().toISOString(),
      };

      appendLeadToTenantWorkspace(tenant.tenantId, newLead);

      return res.json({
        ok: true,
        alreadyExisted: false,
        lead: newLead,
        qualification,
        classification,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not import Gmail lead.',
      });
    }
  });

  app.post('/api/gmail/draft-reply', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const recipientName = sanitizeText(req.body?.recipientName, 100) || 'there';
      const recipientEmail = sanitizeText(req.body?.recipientEmail, 160);
      const originalSubject = sanitizeText(req.body?.originalSubject, 240);
      const originalBody = sanitizeText(req.body?.originalBody, 1500);
      const promptNote = sanitizeText(req.body?.promptNote, 600);

      const ws = loadTenantWorkspace(tenant.tenantId) || {};
      const vault = loadTenantVault(tenant.tenantId) as any;
      const properties =
        Array.isArray(req.body?.properties) && req.body.properties.length > 0
          ? req.body.properties
          : Array.isArray(ws.properties)
          ? ws.properties
          : [];
      const agencyName =
        vault.configs?.lead_form?.agencyName || 'Estate Flow Ai';

      const baseQual = runDeterministicQualificationAndMatch(
        {
          name: recipientName,
          email: recipientEmail,
          propertyInterest: `${originalSubject} ${originalBody} ${promptNote}`,
          notes: `${originalBody} ${promptNote}`,
        },
        properties,
        agencyName
      );

      const defaultSubject = originalSubject
        ? originalSubject.toLowerCase().startsWith('re:')
          ? originalSubject
          : `Re: ${originalSubject}`
        : `Property Options from ${agencyName}`;

      const headerOverrides = {
        provider: String(req.headers['x-llm-provider'] || ''),
        model: String(req.headers['x-llm-model'] || ''),
        apiKey: String(req.headers['x-llm-api-key'] || ''),
        baseUrl: String(req.headers['x-llm-base-url'] || ''),
      };
      const creds = resolveAiCredentials(tenant.tenantId, deps, headerOverrides);

      if (creds && deps.callLlmJson) {
        const inventorySummary = buildPropertyContextForPrompt(properties, 8);

        const systemInstruction = [
          `You are a senior real estate advisor at ${agencyName} writing a clear, helpful email reply to a client.`,
          `Write concisely in plain text (no markdown asterisks, no placeholders like [Your Name], sign off cleanly as "${agencyName} Advisory Team").`,
          `Whenever the buyer asks about listings or a specific property, share ALL available details of the matched property/properties from Active Inventory below (title, highlight tag, status, full address, neighborhood, price, beds, baths, sqft, available tour slots) AND include all photo URLs and the walkthrough video URL.`,
          `Always end with one simple next step (e.g. offering a quick call or private viewing times).`,
          `Return ONLY valid JSON: { "subject": string, "body": string }`,
        ].join('\n');

        const userPrompt = [
          `Client: ${recipientName}${recipientEmail ? ` <${recipientEmail}>` : ''}`,
          originalSubject ? `Original Email Subject: ${originalSubject}` : '',
          originalBody ? `Original Email Message:\n${originalBody}` : '',
          promptNote ? `Agent's Instruction / Note: ${promptNote}` : '',
          `Active Inventory (full details, photos & video):\n${
            inventorySummary.length > 0
              ? JSON.stringify(inventorySummary)
              : 'No listings synced yet.'
          }`,
        ]
          .filter(Boolean)
          .join('\n\n');

        try {
          const { data, usedProvider, usedModel } = await deps.callLlmJson({
            provider: creds.provider,
            model: creds.model,
            apiKey: creds.apiKey,
            customBaseUrl: creds.customBaseUrl,
            systemInstruction,
            userPrompt,
          });
          if (typeof data?.body === 'string' && data.body.trim().length > 15) {
            const enrichedBody = ensureReplyIncludesPropertyDetails(
              data.body.trim(),
              baseQual.matchedProperties,
              `${originalSubject} ${originalBody} ${promptNote}`,
              { includeMediaUrls: true }
            );
            return res.json({
              ok: true,
              subject:
                typeof data?.subject === 'string' && data.subject.trim()
                  ? data.subject.trim()
                  : defaultSubject,
              body: enrichedBody,
              usedAiModel: `${String(usedProvider || creds.provider).toUpperCase()} · ${
                usedModel || creds.model
              }`,
            });
          }
        } catch {
          // fall through to clean deterministic draft below
        }
      }

      const targets = selectPropertiesForInquiry(
        `${originalSubject} ${originalBody} ${promptNote}`,
        baseQual.matchedProperties
      );
      const topList = targets
        .map((p) => formatFullPropertyDossierText(p, { includeMediaUrls: true }))
        .join('\n\n');

      const fallbackBody = [
        `Hi ${recipientName.split(' ')[0] || 'there'},`,
        '',
        originalSubject
          ? `Thank you for reaching out regarding "${originalSubject}".`
          : `Thank you for getting in touch with ${agencyName}.`,
        topList
          ? `Here are the complete property details, photos, and walkthrough video:\n\n${topList}`
          : `I would be glad to help narrow down the right listings for your budget and preferred neighborhood.`,
        '',
        'Would you like to schedule a quick 10-minute call or private viewing this week?',
        '',
        `Best regards,\n${agencyName} Advisory Team`,
      ].join('\n');

      return res.json({
        ok: true,
        subject: defaultSubject,
        body: fallbackBody,
        usedAiModel: 'Smart Email Draft',
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not generate email draft.',
      });
    }
  });

  // =========================================================================
  // UNIVERSAL EMAIL (ANY GMAIL APP PASSWORD OR BROKERAGE IMAP/SMTP)
  // =========================================================================

  function loadTenantUniversalEmailConfig(
    tenantId: string
  ): UniversalEmailConfig | null {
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

  app.get('/api/universal-email/status', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const vault = loadTenantVault(tenant.tenantId) as any;
    const cfg = vault.configs?.universal_email || {};
    const hasSecret = Boolean(
      getTenantSecretPlain(tenant.tenantId, 'UNIVERSAL_EMAIL_PASSWORD')
    );
    const imapConnected = Boolean(cfg.connected && cfg.email && hasSecret);
    const nangoConn = !imapConnected
      ? getTenantNangoEmailConnection(tenant.tenantId)
      : null;
    const connected = Boolean(imapConnected || nangoConn);

    const emailSettings = vault.configs?.universal_email_settings || {};
    const autopilotCfg = vault.configs?.autopilot || {};
    const autoReplyEnabled =
      typeof emailSettings.autoReplyEnabled === 'boolean'
        ? emailSettings.autoReplyEnabled
        : autopilotCfg.autoReplyEmail !== false;

    res.json({
      ok: true,
      connected,
      viaNango: Boolean(!imapConnected && nangoConn),
      email: imapConnected
        ? String(cfg.email)
        : nangoConn
        ? String(nangoConn.email || nangoConn.accountHandle)
        : '',
      preset: imapConnected
        ? String(cfg.preset || 'gmail')
        : nangoConn?.providerConfigKey?.toLowerCase().includes('outlook')
        ? 'outlook'
        : 'gmail',
      imapHost: String(cfg.imapHost || ''),
      imapPort: Number(cfg.imapPort || 993),
      smtpHost: String(cfg.smtpHost || ''),
      smtpPort: Number(cfg.smtpPort || 465),
      messagesTotal:
        typeof cfg.messagesTotal === 'number' ? cfg.messagesTotal : null,
      connectedAt: imapConnected
        ? cfg.connectedAt || null
        : nangoConn?.connectedAt || null,
      autoReplyEnabled,
      assistantPrompt: String(emailSettings.assistantPrompt || ''),
    });
  });

  app.post('/api/universal-email/settings', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const vault = loadTenantVault(tenant.tenantId) as any;
    vault.configs = vault.configs || {};
    const prev = vault.configs.universal_email_settings || {};
    const nextAutoReply =
      typeof req.body?.autoReplyEnabled === 'boolean'
        ? req.body.autoReplyEnabled
        : Boolean(prev.autoReplyEnabled);
    const nextPrompt =
      typeof req.body?.assistantPrompt === 'string'
        ? sanitizeText(req.body.assistantPrompt, 800)
        : String(prev.assistantPrompt || '');

    vault.configs.universal_email_settings = {
      ...prev,
      autoReplyEnabled: nextAutoReply,
      assistantPrompt: nextPrompt,
      updatedAt: new Date().toISOString(),
    };
    vault.configs.autopilot = {
      ...(vault.configs.autopilot || {}),
      autoReplyEmail: nextAutoReply,
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault(tenant.tenantId, vault);

    res.json({
      ok: true,
      autoReplyEnabled: nextAutoReply,
      assistantPrompt: nextPrompt,
    });
  });

  app.post('/api/universal-email/connect', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const config = resolveEmailConfigInput({
        preset: req.body?.preset,
        email: req.body?.email,
        password: req.body?.password,
        imapHost: req.body?.imapHost,
        imapPort: req.body?.imapPort,
        smtpHost: req.body?.smtpHost,
        smtpPort: req.body?.smtpPort,
      });

      const verified = await verifyUniversalEmailConnection(config);

      setTenantSecretPlain(
        tenant.tenantId,
        'UNIVERSAL_EMAIL_PASSWORD',
        config.password
      );
      const vault = loadTenantVault(tenant.tenantId) as any;
      vault.configs = vault.configs || {};
      vault.configs.universal_email = {
        connected: true,
        preset: config.preset,
        email: config.email,
        imapHost: config.imapHost,
        imapPort: config.imapPort,
        smtpHost: config.smtpHost,
        smtpPort: config.smtpPort,
        messagesTotal: verified.messagesTotal,
        connectedAt: new Date().toISOString(),
      };
      saveTenantVault(tenant.tenantId, vault);

      return res.json({
        ok: true,
        connected: true,
        email: config.email,
        preset: config.preset,
        messagesTotal: verified.messagesTotal,
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: err?.message || 'Could not verify email credentials.',
      });
    }
  });

  const attachEmailClassifications = async (
    tenantId: string,
    rawMessages: any[],
    req: Request
  ) => {
    if (!Array.isArray(rawMessages) || rawMessages.length === 0) return [];
    const ws = loadTenantWorkspace(tenantId) || {};
    const existingLeadEmails = new Set<string>(
      (Array.isArray(ws.leads) ? ws.leads : [])
        .map((l: any) => String(l?.email || '').trim().toLowerCase())
        .filter((e: string) => e.includes('@'))
    );
    const headerOverrides = {
      provider: String(req.headers['x-llm-provider'] || ''),
      model: String(req.headers['x-llm-model'] || ''),
      apiKey: String(req.headers['x-llm-api-key'] || ''),
      baseUrl: String(req.headers['x-llm-base-url'] || ''),
    };
    const items: ClassifyMessageInput[] = rawMessages.map((m: any) => {
      const parsed = parseEmailSenderHeader(String(m?.from || ''));
      return {
        id: String(m?.id || ''),
        channel: 'email',
        senderName: parsed.name,
        senderAddress: parsed.email,
        subject: String(m?.subject || ''),
        body: String(m?.snippet || ''),
        labelIds: Array.isArray(m?.labelIds) ? m.labelIds : undefined,
        hasListUnsubscribe: Boolean(m?.hasListUnsubscribe),
        isBulkPrecedence: Boolean(m?.isBulkPrecedence),
        isExistingLeadThread: existingLeadEmails.has(parsed.email.toLowerCase()),
      };
    });
    const classifications = await classifyMessagesBatch({
      tenantId,
      items,
      deps,
      headerOverrides,
      timeoutMs: 5000,
    });
    return rawMessages.map((m, idx) => ({
      ...m,
      classification: classifications[idx],
    }));
  };

  app.post('/api/ai/classify-messages', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const rawItems = Array.isArray(req.body?.items) ? req.body.items.slice(0, 50) : [];
      if (rawItems.length === 0) {
        return res.json({ ok: true, classifications: [] });
      }
      const ws = loadTenantWorkspace(tenant.tenantId) || {};
      const existingLeads = Array.isArray(ws.leads) ? ws.leads : [];
      const existingEmails = new Set<string>(
        existingLeads
          .map((l: any) => String(l?.email || '').trim().toLowerCase())
          .filter((e: string) => e.includes('@'))
      );
      const existingPhones = new Set<string>(
        existingLeads
          .map((l: any) => normalizePhoneDigits(String(l?.phone || '')))
          .filter((p: string) => p.length >= 7)
      );

      const headerOverrides = {
        provider: String(req.headers['x-llm-provider'] || ''),
        model: String(req.headers['x-llm-model'] || ''),
        apiKey: String(req.headers['x-llm-api-key'] || ''),
        baseUrl: String(req.headers['x-llm-base-url'] || ''),
      };

      const normalized: ClassifyMessageInput[] = rawItems.map((it: any) => {
        const ch = String(it?.channel || 'email');
        const channel: ClassifyMessageInput['channel'] =
          ch === 'whatsapp' ||
          ch === 'instagram_dm' ||
          ch === 'instagram_comment' ||
          ch === 'facebook_dm' ||
          ch === 'facebook_comment'
            ? ch
            : 'email';
        const addr = sanitizeText(it?.senderAddress || '', 160);
        const addrDigits = normalizePhoneDigits(addr);
        const parsedFrom =
          channel === 'email' && !addr && it?.from
            ? parseEmailSenderHeader(String(it.from))
            : null;
        const resolvedAddr = parsedFrom?.email || addr;
        return {
          id: sanitizeText(it?.id, 120),
          channel,
          senderName: parsedFrom?.name || sanitizeText(it?.senderName, 120),
          senderAddress: resolvedAddr,
          subject: sanitizeText(it?.subject, 240),
          body: sanitizeText(it?.body || it?.snippet, 900),
          labelIds: Array.isArray(it?.labelIds) ? it.labelIds : undefined,
          hasListUnsubscribe: Boolean(it?.hasListUnsubscribe),
          isBulkPrecedence: Boolean(it?.isBulkPrecedence),
          isExistingLeadThread:
            Boolean(it?.isExistingLeadThread) ||
            (resolvedAddr.includes('@') &&
              existingEmails.has(resolvedAddr.toLowerCase())) ||
            (addrDigits.length >= 7 && existingPhones.has(addrDigits)),
        };
      });

      const classifications = await classifyMessagesBatch({
        tenantId: tenant.tenantId,
        items: normalized,
        deps,
        headerOverrides,
        timeoutMs: 6500,
      });

      return res.json({ ok: true, classifications });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not classify messages.',
      });
    }
  });

  app.get('/api/universal-email/inbox', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const query = sanitizeText(req.query?.q, 120);
      const pageToken = sanitizeText(req.query?.pageToken, 200);
      const limit = Math.min(Math.max(Number(req.query?.limit) || 25, 1), 50);
      const skipListCache = String(req.query?.refresh || '') === '1';
      const config = loadTenantUniversalEmailConfig(tenant.tenantId);

      if (!config) {
        const nangoConn = getTenantNangoEmailConnection(tenant.tenantId);
        if (nangoConn) {
          const nangoInbox = await fetchInboxViaNangoProxy(tenant.tenantId, {
            query,
            limit,
            pageToken: pageToken || undefined,
            skipListCache,
          });
          if (!nangoInbox.ok) {
            return res.status(nangoInbox.rateLimited ? 429 : 502).json({
              ok: false,
              rateLimited: Boolean(nangoInbox.rateLimited),
              retryAfterSec: nangoInbox.retryAfterSec,
              error: nangoInbox.error || 'Could not read inbox via Nango.',
            });
          }
          const classifiedMessages = await attachEmailClassifications(
            tenant.tenantId,
            nangoInbox.messages || [],
            req
          );
          return res.json({
            ok: true,
            messages: classifiedMessages,
            messagesTotal: nangoInbox.messagesTotal ?? null,
            nextPageToken: nangoInbox.nextPageToken,
            cached: Boolean(nangoInbox.cached),
            rateLimited: Boolean(nangoInbox.rateLimited),
            retryAfterSec: nangoInbox.retryAfterSec,
          });
        }
        return res.status(400).json({
          ok: false,
          error: 'No email mailbox is connected for this workspace.',
        });
      }

      const inbox = await fetchUniversalInboxMessages(config, { query, limit });

      const vault = loadTenantVault(tenant.tenantId) as any;
      if (vault.configs?.universal_email) {
        vault.configs.universal_email.messagesTotal = inbox.messagesTotal;
        saveTenantVault(tenant.tenantId, vault);
      }

      const classifiedMessages = await attachEmailClassifications(
        tenant.tenantId,
        inbox.messages,
        req
      );

      return res.json({
        ok: true,
        messages: classifiedMessages,
        messagesTotal: inbox.messagesTotal,
      });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: err?.message || 'Could not read inbox messages.',
      });
    }
  });

  app.post('/api/universal-email/send', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const to = sanitizeText(req.body?.to, 200);
      const subject = sanitizeText(req.body?.subject, 300);
      const body = String(req.body?.body || '').trim();
      const inReplyTo = sanitizeText(req.body?.inReplyTo, 240);
      const threadId = sanitizeText(req.body?.threadId, 120);

      const config = loadTenantUniversalEmailConfig(tenant.tenantId);
      if (!config) {
        const nangoConn = getTenantNangoEmailConnection(tenant.tenantId);
        if (nangoConn) {
          const sentNango = await sendEmailViaNangoProxy(tenant.tenantId, {
            to,
            subject,
            body,
            inReplyTo: inReplyTo || undefined,
            threadId: threadId || undefined,
          });
          if (!sentNango.ok) {
            return res.status(502).json({
              ok: false,
              error: sentNango.error || 'Could not send email via Nango.',
            });
          }
          return res.json({
            ok: true,
            id: sentNango.id,
            to,
            subject,
          });
        }
        return res.status(400).json({
          ok: false,
          error: 'Connect your email mailbox first before sending.',
        });
      }

      const sent = await sendUniversalEmailMessage(config, {
        to,
        subject,
        body,
        inReplyTo: inReplyTo || undefined,
      });

      return res.json({
        ok: true,
        id: sent.id,
        to,
        subject,
      });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: err?.message || 'Could not send email.',
      });
    }
  });

  app.post('/api/universal-email/disconnect', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    setTenantSecretPlain(tenant.tenantId, 'UNIVERSAL_EMAIL_PASSWORD', '');
    const vault = loadTenantVault(tenant.tenantId) as any;
    vault.configs = vault.configs || {};
    vault.configs.universal_email = {
      connected: false,
      email: '',
      preset: 'gmail',
      disconnectedAt: new Date().toISOString(),
    };
    saveTenantVault(tenant.tenantId, vault);
    await disconnectTenantNangoByProvider(tenant.tenantId, 'google-mail').catch(() => {});

    res.json({ ok: true, connected: false });
  });
}
