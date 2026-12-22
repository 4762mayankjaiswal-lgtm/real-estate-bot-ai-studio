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
} from './tenantStore';
import {
  startWhatsAppQrSession,
  requestWhatsAppPairingCode,
  getWhatsAppQrState,
  ensureRestoredIfPaired,
  sendWhatsAppQrMessage,
  disconnectWhatsAppQrSession,
  type IncomingWhatsAppQrMessage,
} from './whatsappQrService';
import {
  resolveEmailConfigInput,
  verifyUniversalEmailConnection,
  fetchUniversalInboxMessages,
  sendUniversalEmailMessage,
  type UniversalEmailConfig,
} from './universalEmailService';
import {
  getTenantNangoEmailConnection,
  sendEmailViaNangoProxy,
  fetchInboxViaNangoProxy,
  disconnectTenantNangoByProvider,
} from './nangoRouter';

export interface MatchedPropertyResult {
  id: string;
  title: string;
  neighborhood: string;
  priceFormatted: string;
  beds: number;
  baths: number;
  matchScore: number;
  reason: string;
}

export interface LeadQualificationResult {
  score: number;
  tier: 'Hot' | 'Warm' | 'Cold';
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
      agencyName: agencyName || 'Atelier Estate',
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
        vault.configs.lead_form?.agencyName || agencyName || 'Atelier Estate',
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
      agencyName: agencyName || 'Atelier Estate',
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
  agencyName: string
): LeadQualificationResult {
  const budgetNum = parsePriceNumber(lead.budget);
  const timelineLower = String(lead.timeline || '').toLowerCase();
  const interestLower = `${lead.propertyInterest || ''} ${lead.notes || ''}`.toLowerCase();

  let score = 48;
  if (budgetNum > 0) score += 18;
  if (lead.phone && normalizePhoneDigits(lead.phone).length >= 7) score += 10;
  if (lead.email && lead.email.includes('@')) score += 8;
  if (
    timelineLower.includes('immediate') ||
    timelineLower.includes('now') ||
    timelineLower.includes('15') ||
    timelineLower.includes('30') ||
    timelineLower.includes('month')
  ) {
    score += 12;
  } else if (
    timelineLower.includes('60') ||
    timelineLower.includes('90') ||
    timelineLower.includes('quarter')
  ) {
    score += 7;
  }
  if ((lead.propertyInterest || '').trim().length > 3) score += 4;
  score = Math.min(99, Math.max(25, score));

  const tier: 'Hot' | 'Warm' | 'Cold' =
    score >= 80 ? 'Hot' : score >= 60 ? 'Warm' : 'Cold';

  const activeProps = (Array.isArray(properties) ? properties : []).filter(
    (p) => p && String(p.status || 'Active').toLowerCase() !== 'sold'
  );

  const scoredProps: MatchedPropertyResult[] = activeProps
    .map((p) => {
      const propPrice = parsePriceNumber(p.price ?? p.priceFormatted);
      const titleLower = String(p.title || '').toLowerCase();
      const hoodLower = String(p.neighborhood || '').toLowerCase();
      const addrLower = String(p.address || '').toLowerCase();
      const descLower = String(p.description || '').toLowerCase();

      let matchScore = 55;
      const reasons: string[] = [];

      if (budgetNum > 0 && propPrice > 0) {
        const diffRatio = Math.abs(propPrice - budgetNum) / Math.max(budgetNum, 1);
        if (diffRatio <= 0.15) {
          matchScore += 30;
          reasons.push('Within target budget');
        } else if (diffRatio <= 0.35) {
          matchScore += 18;
          reasons.push('Close to budget range');
        } else if (propPrice <= budgetNum) {
          matchScore += 12;
          reasons.push('Under budget');
        } else {
          matchScore -= 12;
        }
      }

      const keywords = interestLower
        .split(/[\s,./-]+/)
        .filter((w) => w.length >= 3);
      let keywordHits = 0;
      for (const kw of keywords) {
        if (
          titleLower.includes(kw) ||
          hoodLower.includes(kw) ||
          addrLower.includes(kw) ||
          descLower.includes(kw)
        ) {
          keywordHits += 1;
        }
      }
      if (keywordHits > 0) {
        matchScore += Math.min(22, keywordHits * 9);
        reasons.push(`Matches "${p.neighborhood || p.title}" preference`);
      }

      if (String(p.status || '').toLowerCase() === 'active') {
        matchScore += 5;
      }

      matchScore = Math.min(99, Math.max(30, matchScore));
      return {
        id: String(p.id || p.title),
        title: String(p.title || 'Featured Listing'),
        neighborhood: String(p.neighborhood || 'Prime Location'),
        priceFormatted:
          String(p.priceFormatted || '') ||
          (propPrice > 0 ? `$${propPrice.toLocaleString()}` : 'Price on request'),
        beds: Number(p.beds || 0),
        baths: Number(p.baths || 0),
        matchScore,
        reason: reasons.length > 0 ? reasons.join(' · ') : 'Active portfolio match',
      };
    })
    .sort((a, b) => b.matchScore - a.matchScore)
    .slice(0, 3);

  const buyerFirst = (lead.name || 'there').trim().split(/\s+/)[0];
  const listingsText =
    scoredProps.length > 0
      ? scoredProps
          .map(
            (m, i) =>
              `${i + 1}. ${m.title} (${m.neighborhood}) — ${m.priceFormatted}${
                m.beds ? `, ${m.beds} bd` : ''
              }`
          )
          .join('\n')
      : 'We have several exclusive properties that match your criteria.';

  const suggestedReply = `Hi ${buyerFirst}, thank you for reaching out to ${agencyName}! Based on your criteria${
    lead.budget ? ` (${lead.budget})` : ''
  }, here are the top matching properties available now:\n\n${listingsText}\n\nWould you like to schedule a private viewing this week?`;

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
  const baseResult = runDeterministicQualificationAndMatch(
    lead,
    properties,
    agencyName
  );

  if (!deps.callLlmJson) return baseResult;

  const aiCreds = resolveAiCredentials(tenantId, deps, headerOverrides);
  if (!aiCreds) return baseResult;

  try {
    const systemInstruction = `You are a concise real estate lead qualification assistant for ${agencyName}.
Return ONLY valid JSON:
{
  "score": 85,
  "tier": "Hot" | "Warm" | "Cold",
  "summary": "1 concise sentence summarizing buyer readiness and best fit",
  "suggestedReply": "Short, warm, ready-to-send WhatsApp/email reply (max 5 lines) mentioning the top matching properties and asking to book a viewing."
}`;

    const userPrompt = `Lead Details:
${JSON.stringify(lead)}

Top Matched Properties From Inventory:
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
        ? Math.round(data.score)
        : baseResult.score;
    const aiTier =
      data?.tier === 'Hot' || data?.tier === 'Warm' || data?.tier === 'Cold'
        ? data.tier
        : aiScore >= 80
        ? 'Hot'
        : aiScore >= 60
        ? 'Warm'
        : 'Cold';

    return {
      ...baseResult,
      score: aiScore,
      tier: aiTier,
      summary: sanitizeText(data?.summary, 240) || baseResult.summary,
      suggestedReply:
        sanitizeText(data?.suggestedReply, 1000) || baseResult.suggestedReply,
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
}): string {
  const first = (params.senderName || 'there').trim().split(/\s+/)[0];
  const lower = params.latestMessage.toLowerCase();
  const prevAgentTurns = params.history.filter((t) => t.role === 'agent').length;
  const top = params.matchedProperties[0];

  if (/^(hi|hello|hey|hii+|namaste|good\s*(morning|afternoon|evening))\b/.test(lower)) {
    return prevAgentTurns === 0
      ? `Hi ${first}! Welcome to ${params.agencyName}. What kind of property are you looking for—and do you have a preferred area or budget in mind?`
      : `Hey ${first}! How can I help you next? Feel free to share your preferred location, budget, or a time that works for a viewing.`;
  }

  if (/(visit|viewing|tour|schedule|book|tomorrow|today|weekend|saturday|sunday|call)/.test(lower)) {
    return top
      ? `Great, ${first}! I can arrange a private viewing for ${top.title} (${top.neighborhood}). What day and time works best for you?`
      : `I'd be happy to set up a viewing or quick call, ${first}. What day and time works best for you?`;
  }

  if (/(price|cost|budget|how much|cr|crore|lakh|lac|\$|million|bhk|bed|villa|flat|apartment|penthouse)/.test(lower)) {
    if (params.matchedProperties.length > 0) {
      const list = params.matchedProperties
        .slice(0, 2)
        .map((p, i) => `${i + 1}. ${p.title} (${p.neighborhood}) — ${p.priceFormatted}`)
        .join('\n');
      return `Got it, ${first}! Here are the closest matches we have right now:\n\n${list}\n\nWould you like details or a viewing for either of these?`;
    }
    return `Thanks for sharing those details, ${first}. Could you also share your preferred neighborhood and move-in timeline so I can shortlist the best options for you?`;
  }

  if (/(thanks|thank you|ok|okay|sure|great|perfect|sounds good)/.test(lower)) {
    return `You're welcome, ${first}! Just reply here anytime if you'd like photos, floor plans, or to lock in a viewing time.`;
  }

  return `Got your message, ${first} — let me check on "${params.latestMessage.slice(0, 60)}" for you. In the meantime, feel free to share your target budget or preferred area so I can tailor the best listings.`;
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
  summary: string;
  extractedBudget?: string;
  extractedInterest?: string;
  extractedTimeline?: string;
  matchedProperties: MatchedPropertyResult[];
  usedAiModel?: string;
}> {
  const combinedBuyerContext = [
    ...params.history.filter((t) => t.role === 'buyer').map((t) => t.text),
    params.latestMessage,
  ].join(' | ');

  const baseMatch = runDeterministicQualificationAndMatch(
    {
      name: params.senderName,
      phone: params.fromPhone,
      propertyInterest: combinedBuyerContext,
      notes: combinedBuyerContext,
    },
    params.properties,
    params.agencyName
  );

  const fallbackReply = buildSmartFallbackWhatsAppReply({
    senderName: params.senderName,
    agencyName: params.agencyName,
    latestMessage: params.latestMessage,
    history: params.history,
    matchedProperties: baseMatch.matchedProperties,
  });

  if (!params.deps.callLlmJson) {
    return {
      replyText: fallbackReply,
      score: baseMatch.score,
      summary: baseMatch.summary,
      matchedProperties: baseMatch.matchedProperties,
    };
  }

  const aiCreds = resolveAiCredentials(params.tenantId, params.deps);
  if (!aiCreds) {
    return {
      replyText: fallbackReply,
      score: baseMatch.score,
      summary: baseMatch.summary,
      matchedProperties: baseMatch.matchedProperties,
    };
  }

  try {
    const activeListings = (Array.isArray(params.properties) ? params.properties : [])
      .filter((p) => p && String(p.status || 'Active').toLowerCase() !== 'sold')
      .slice(0, 12)
      .map((p) => ({
        title: p.title,
        neighborhood: p.neighborhood,
        price: p.priceFormatted || p.price,
        beds: p.beds,
        baths: p.baths,
        sqft: p.sqft,
        status: p.status,
      }));

    const customRules = sanitizeText(params.assistantPrompt, 600);
    const systemInstruction = `You are a real human-sounding real estate advisor chatting live on WhatsApp for ${params.agencyName}.
Rules:
1. Read the full conversation history and respond DIRECTLY to the buyer's latest message.
2. NEVER repeat a greeting or message you already sent earlier in the conversation.
3. Keep WhatsApp messages short, natural, and conversational (1 to 4 sentences). Avoid robotic templates.
4. Match the buyer's language and tone (for example, if they message in Hindi/Hinglish, reply naturally in the same style).
5. Only mention properties from the Active Listings below when relevant to what the buyer asked; do NOT invent listings or prices that aren't provided.
6. If the buyer hasn't mentioned budget, preferred area, or bedrooms yet, ask ONE natural follow-up question.
${customRules ? `\nAgency Custom Instructions:\n${customRules}\n` : ''}
Return ONLY valid JSON:
{
  "reply": "Your natural WhatsApp reply text",
  "score": 75,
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
Active Agency Listings:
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

    const aiReply = sanitizeText(data?.reply, 1200);
    const aiScore =
      typeof data?.score === 'number' && data.score >= 1 && data.score <= 100
        ? Math.round(data.score)
        : baseMatch.score;

    return {
      replyText: aiReply || fallbackReply,
      score: aiScore,
      summary: sanitizeText(data?.summary, 240) || baseMatch.summary,
      extractedBudget: sanitizeText(data?.extractedBudget, 60) || undefined,
      extractedInterest: sanitizeText(data?.extractedInterest, 140) || undefined,
      extractedTimeline: sanitizeText(data?.extractedTimeline, 60) || undefined,
      matchedProperties: baseMatch.matchedProperties,
      usedAiModel: `${usedProvider} · ${usedModel}`,
    };
  } catch {
    return {
      replyText: fallbackReply,
      score: baseMatch.score,
      summary: baseMatch.summary,
      matchedProperties: baseMatch.matchedProperties,
    };
  }
}

async function sendWhatsAppCloudMessage(
  tenantId: string,
  toPhoneRaw: string,
  textBody: string
): Promise<{ ok: boolean; messageId?: string; error?: string; to: string }> {
  // Primary path: live QR-connected WhatsApp session
  const qrState = getWhatsAppQrState(tenantId);
  if (qrState.connected) {
    return sendWhatsAppQrMessage(tenantId, toPhoneRaw, textBody);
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
            preview_url: false,
            body: sanitizeText(textBody, 1500),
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
    return { ok: true, messageId, to: toDigits };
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
    vault.configs?.lead_form?.agencyName || 'Atelier Estate';
  const waCfg = vault.configs?.whatsapp_clean || {};
  const conversations: Record<string, ConversationTurn[]> =
    waCfg.conversations && typeof waCfg.conversations === 'object'
      ? waCfg.conversations
      : {};
  const priorHistory: ConversationTurn[] = Array.isArray(conversations[phoneKey])
    ? conversations[phoneKey]
    : [];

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
  const existingLeads = Array.isArray(ws.leads) ? [...ws.leads] : [];
  const existingIdx = existingLeads.findIndex(
    (l: any) => l && normalizePhoneDigits(l.phone || '') === phoneKey && phoneKey.length >= 7
  );

  if (existingIdx >= 0) {
    const prev = existingLeads[existingIdx];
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

  const nowIso = new Date().toISOString();
  const updatedHistory: ConversationTurn[] = [
    ...priorHistory,
    { role: 'buyer' as const, text: textBody, timestamp: nowIso },
  ].slice(-12);

  const prevMsgs = Array.isArray(waCfg.recentMessages) ? waCfg.recentMessages : [];
  const updatedMsgs = [
    {
      id: msg.messageId || `wa_in_${Date.now()}`,
      direction: 'inbound',
      phone: fromPhone,
      name: senderName,
      body: textBody,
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
        summary: `Received WhatsApp message: "${textBody.slice(0, 100)}"`,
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
            body: aiConvo.replyText,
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
            summary: `Auto-replied on WhatsApp: "${aiConvo.replyText.slice(0, 100)}"`,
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

    res.json({
      ok: true,
      tenantId: tenant.tenantId,
      leadFormToken: token,
      formPath: `/lead-form/${token}`,
      webhookPath: `/api/public/lead-form/${token}`,
      agencyName: cfg.agencyName || tenant.agencyName || 'Atelier Estate',
      autoQualifyEnabled: cfg.autoQualifyEnabled !== false,
      autoReplyWhatsapp: Boolean(cfg.autoReplyWhatsapp),
      recentCaptures,
    });
  });

  app.post('/api/crm/lead-form/settings', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const token = getOrCreateLeadFormToken(tenant.tenantId, tenant.agencyName);
    const { agencyName, autoQualifyEnabled, autoReplyWhatsapp } = req.body || {};

    const vault = loadTenantVault(tenant.tenantId) as any;
    vault.configs = vault.configs || {};
    vault.configs.lead_form = {
      ...(vault.configs.lead_form || {}),
      token,
      agencyName:
        sanitizeText(agencyName, 100) ||
        vault.configs.lead_form?.agencyName ||
        tenant.agencyName ||
        'Atelier Estate',
      autoQualifyEnabled:
        typeof autoQualifyEnabled === 'boolean'
          ? autoQualifyEnabled
          : vault.configs.lead_form?.autoQualifyEnabled !== false,
      autoReplyWhatsapp:
        typeof autoReplyWhatsapp === 'boolean'
          ? autoReplyWhatsapp
          : Boolean(vault.configs.lead_form?.autoReplyWhatsapp),
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault(tenant.tenantId, vault);

    res.json({
      ok: true,
      leadFormToken: token,
      agencyName: vault.configs.lead_form.agencyName,
      autoQualifyEnabled: vault.configs.lead_form.autoQualifyEnabled,
      autoReplyWhatsapp: vault.configs.lead_form.autoReplyWhatsapp,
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
        'Atelier Estate',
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
      'Atelier Estate';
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
      status: qualification.score >= 60 ? 'AI Qualified' : 'Unqualified',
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
      const sendRes = await sendWhatsAppCloudMessage(
        tenantId,
        phone,
        qualification.suggestedReply
      );
      whatsappAutoReplyStatus = {
        sent: sendRes.ok,
        detail: sendRes.ok
          ? `Sent matched properties to ${sendRes.to} on WhatsApp`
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
      'Atelier Estate';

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
      vault.configs?.lead_form?.agencyName || tenant.agencyName || 'Atelier Estate';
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
    const { to, message, leadName } = req.body || {};
    const cleanMsg = sanitizeText(message, 1500);
    if (!to || !cleanMsg) {
      return res.status(400).json({
        ok: false,
        error: 'Recipient phone number and message text are required.',
      });
    }

    const result = await sendWhatsAppCloudMessage(
      tenant.tenantId,
      String(to),
      cleanMsg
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
            'Atelier Estate';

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

          const prevMsgs = Array.isArray(
            vault.configs?.whatsapp_clean?.recentMessages
          )
            ? vault.configs.whatsapp_clean.recentMessages
            : [];
          vault.configs.whatsapp_clean = {
            ...(vault.configs.whatsapp_clean || {}),
            recentMessages: [
              {
                id: msg?.id || `wa_in_${Date.now()}`,
                direction: 'inbound',
                phone: `+${fromPhone}`,
                name: senderName,
                body: textBody,
                timestamp: new Date().toISOString(),
              },
              ...prevMsgs,
            ].slice(0, 20),
            updatedAt: new Date().toISOString(),
          };
          saveTenantVault(tenantId, vault);

          if (vault.configs?.whatsapp_clean?.autoReplyEnabled) {
            await sendWhatsAppCloudMessage(
              tenantId,
              fromPhone,
              qualification.suggestedReply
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
        vault.configs?.lead_form?.agencyName || 'Atelier Estate';

      const headerOverrides = {
        provider: String(req.headers['x-llm-provider'] || ''),
        model: String(req.headers['x-llm-model'] || ''),
        apiKey: String(req.headers['x-llm-api-key'] || ''),
        baseUrl: String(req.headers['x-llm-base-url'] || ''),
      };

      const combinedContext = `${subject}. ${snippet}`.trim();
      const qualification = await qualifyAndMatchWithOptionalAi(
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
      );

      const existingLeads = Array.isArray(ws.leads) ? [...ws.leads] : [];
      const existingIdx = existingLeads.findIndex(
        (l: any) =>
          l &&
          typeof l.email === 'string' &&
          l.email.trim().toLowerCase() === parsed.email
      );

      if (existingIdx >= 0) {
        const prev = existingLeads[existingIdx];
        const updatedLead = {
          ...prev,
          name: prev.name || parsed.name,
          qualificationScore: Math.max(
            Number(prev.qualificationScore || 0),
            qualification.score
          ),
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
        vault.configs?.lead_form?.agencyName || 'Atelier Estate';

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
        const inventorySummary = properties
          .slice(0, 8)
          .map(
            (p: any) =>
              `- ${p.title} (${p.neighborhood || p.address || ''}, ${
                p.priceFormatted || `$${p.price}`
              }, ${p.beds || 0} bd / ${p.baths || 0} ba, ${p.status || 'Active'})`
          )
          .join('\n');

        const systemInstruction = [
          `You are a senior real estate advisor at ${agencyName} writing a clear, helpful email reply to a client.`,
          `Write concisely in plain text (no markdown asterisks, no placeholders like [Your Name], sign off cleanly as "${agencyName} Advisory Team").`,
          `If the buyer asked about listings, recommend 1–3 relevant properties from the active inventory below with real prices.`,
          `Always end with one simple next step (e.g. offering a quick call or private viewing times).`,
          `Return ONLY valid JSON: { "subject": string, "body": string }`,
        ].join('\n');

        const userPrompt = [
          `Client: ${recipientName}${recipientEmail ? ` <${recipientEmail}>` : ''}`,
          originalSubject ? `Original Email Subject: ${originalSubject}` : '',
          originalBody ? `Original Email Message:\n${originalBody}` : '',
          promptNote ? `Agent's Instruction / Note: ${promptNote}` : '',
          `Active Inventory:\n${inventorySummary || 'No listings synced yet.'}`,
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
            return res.json({
              ok: true,
              subject:
                typeof data?.subject === 'string' && data.subject.trim()
                  ? data.subject.trim()
                  : defaultSubject,
              body: data.body.trim(),
              usedAiModel: `${String(usedProvider || creds.provider).toUpperCase()} · ${
                usedModel || creds.model
              }`,
            });
          }
        } catch {
          // fall through to clean deterministic draft below
        }
      }

      const topList = baseQual.matchedProperties
        .slice(0, 2)
        .map(
          (p: MatchedPropertyResult) =>
            `• ${p.title} (${p.neighborhood}) — ${p.priceFormatted}`
        )
        .join('\n');

      const fallbackBody = [
        `Hi ${recipientName.split(' ')[0] || 'there'},`,
        '',
        originalSubject
          ? `Thank you for reaching out regarding "${originalSubject}".`
          : `Thank you for getting in touch with ${agencyName}.`,
        topList
          ? `Based on what you're looking for, here are our closest available matches:\n${topList}`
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
          return res.json({
            ok: true,
            messages: nangoInbox.messages || [],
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

      return res.json({
        ok: true,
        messages: inbox.messages,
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
