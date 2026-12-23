import crypto from 'crypto';
import { getTenantSecretPlain, loadTenantVault } from './tenantStore.ts';
import type { LeadIntakeRouterDeps } from './leadIntakeWhatsappRouter.ts';

export type MessageClassCategory = 'LEAD' | 'NORMAL' | 'PROMOTIONAL';

export interface MessageClassification {
  category: MessageClassCategory;
  confidence: number;
  reason: string;
  method: 'ai' | 'rules';
}

export type ClassifiableChannel =
  | 'email'
  | 'whatsapp'
  | 'instagram_dm'
  | 'instagram_comment'
  | 'facebook_dm'
  | 'facebook_comment';

export interface ClassifyMessageInput {
  id?: string;
  channel: ClassifiableChannel;
  senderName?: string;
  senderAddress?: string;
  subject?: string;
  body?: string;
  labelIds?: string[];
  hasListUnsubscribe?: boolean;
  isBulkPrecedence?: boolean;
  isExistingLeadThread?: boolean;
}

const CLASSIFICATION_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CLASSIFICATION_CACHE_MAX = 1500;
const classificationCache = new Map<
  string,
  { result: MessageClassification; cachedAt: number }
>();

function sanitize(val: unknown, maxLen = 500): string {
  return String(val ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function makeCacheKey(input: ClassifyMessageInput): string {
  const payload = JSON.stringify({
    channel: input.channel,
    senderAddress: sanitize(input.senderAddress, 120).toLowerCase(),
    subject: sanitize(input.subject, 180).toLowerCase(),
    body: sanitize(input.body, 320).toLowerCase(),
    labels: Array.isArray(input.labelIds) ? [...input.labelIds].sort() : [],
    unsub: Boolean(input.hasListUnsubscribe),
    bulk: Boolean(input.isBulkPrecedence),
    existing: Boolean(input.isExistingLeadThread),
  });
  return crypto.createHash('sha1').update(payload).digest('hex');
}

function getCachedClassification(key: string): MessageClassification | null {
  const hit = classificationCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.cachedAt > CLASSIFICATION_CACHE_TTL_MS) {
    classificationCache.delete(key);
    return null;
  }
  return hit.result;
}

function setCachedClassification(
  key: string,
  result: MessageClassification
): void {
  if (classificationCache.size >= CLASSIFICATION_CACHE_MAX) {
    const oldestKey = classificationCache.keys().next().value;
    if (oldestKey) classificationCache.delete(oldestKey);
  }
  classificationCache.set(key, { result, cachedAt: Date.now() });
}

function resolveClassifierAiCredentials(
  tenantId: string,
  deps: LeadIntakeRouterDeps,
  headerOverrides?: {
    provider?: string;
    model?: string;
    apiKey?: string;
    baseUrl?: string;
  }
): { provider: string; model: string; apiKey: string; customBaseUrl: string } | null {
  if (headerOverrides?.apiKey?.trim()) {
    const rawModel = headerOverrides.model?.trim() || 'gpt-4o-mini';
    return {
      provider: headerOverrides.provider?.trim() || 'openai',
      model:
        rawModel === 'gemini-2.5-flash' || rawModel === 'gemini-3-flash-preview'
          ? 'gemini-3.5-flash-lite'
          : rawModel,
      apiKey: headerOverrides.apiKey.trim(),
      customBaseUrl: headerOverrides.baseUrl?.trim() || '',
    };
  }

  const tenantVault = loadTenantVault(tenantId);
  const tenantKey = getTenantSecretPlain(tenantId, 'CUSTOM_LLM_API_KEY');
  if (tenantKey) {
    const rawModel = tenantVault.llmModel || 'gpt-4o-mini';
    return {
      provider: tenantVault.llmProvider || 'openai',
      model:
        rawModel === 'gemini-2.5-flash' || rawModel === 'gemini-3-flash-preview'
          ? 'gemini-3.5-flash-lite'
          : rawModel,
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

const PROPERTY_PORTAL_DOMAINS = [
  'zillow.com',
  'realtor.com',
  'redfin.com',
  'trulia.com',
  'apartments.com',
  'magicbricks.com',
  '99acres.com',
  'housing.com',
  'nobroker.in',
  'squareyards.com',
  'proptiger.com',
  'propertyfinder.',
  'bayut.com',
  'rightmove.co.uk',
  'zoopla.co.uk',
];

const PROMO_SENDER_PATTERNS = [
  'newsletter@',
  'marketing@',
  'promo@',
  'promotions@',
  'offers@',
  'deals@',
  'discount@',
  'sales@',
  'digest@',
  'campaign@',
  'news@',
  'hello@news.',
  'mail@',
  'updates@',
  'info@offers',
];

const AUTOMATED_SOCIAL_OR_SYSTEM_DOMAINS = [
  '@facebookmail.com',
  '@mail.instagram.com',
  '@linkedin.com',
  '@e.linkedin.com',
  '@twitter.com',
  '@x.com',
  '@tiktok.com',
  '@pinterest.com',
  '@youtube.com',
  '@spotify.com',
  '@netflix.com',
  '@amazon.',
  '@flipkart.',
  '@swiggy.',
  '@zomato.',
  '@uber.com',
];

const REAL_ESTATE_LEAD_PATTERNS = [
  /\b(bhk|bedroom|bedrooms|bath|baths|sqft|sq\.?\s*ft|square\s*feet|penthouse|villa|duplex|townhouse|condo|condominium|apartment|flat|bungalow|mansion|estate|plot|land|commercial\s+space|office\s+space|studio\s+apartment)\b/i,
  /\b(property|properties|listing|listings|real\s*estate|realtor|brokerage|floor\s*plan|brochure|possession|ready\s*to\s*move|under\s*construction|gated\s*community)\b/i,
  /\b(site\s*visit|property\s*tour|private\s*tour|viewing|schedule\s+a\s+visit|book\s+a\s+visit|visit\s+this\s+weekend|looking\s+to\s+buy|looking\s+to\s+rent|want\s+to\s+buy|want\s+to\s+rent|interested\s+in\s+(this|the|your)?\s*(home|house|flat|villa|apartment|property|listing|unit)|price\s+of\s+(this|the|your)?\s*(home|house|flat|villa|apartment|property|unit))\b/i,
  /\b(mortgage|down\s*payment|pre[-\s]?approved|pre[-\s]?approval|budget\s*(is|of|around)|move[-\s]?in|relocating|buying\s+a\s+home|selling\s+my\s+(home|house|property|flat|apartment))\b/i,
];

const STRONG_PROMO_TEXT_PATTERNS = [
  /\b(unsubscribe|opt[-\s]?out|manage\s+(your\s+)?preferences|view\s+(this\s+email\s+)?in\s+(your\s+)?browser)\b/i,
  /\b(\d{1,3}%\s*off|flat\s+\d+%\s*off|promo\s*code|coupon\s*code|use\s+code|flash\s*sale|limited[-\s]?time\s*offer|exclusive\s*deal|black\s*friday|cyber\s*monday|clearance\s*sale|shop\s*now|claim\s+your\s+(discount|offer|reward)|free\s+trial)\b/i,
  /\b(newsletter|weekly\s+digest|monthly\s+roundup|webinar|register\s+now|boost\s+your\s+(seo|followers|sales|traffic)|guaranteed\s+(leads|roi)|cold\s+outreach|buy\s+followers|crypto\s+signals)\b/i,
];

const NORMAL_TRANSACTIONAL_OR_DAILY_PATTERNS = [
  /\b(otp|one[-\s]?time\s+password|verification\s+code|2fa\s+code|login\s+code|security\s+alert|password\s+reset|signed\s+in\s+from)\b/i,
  /\b(invoice\s*#|payment\s+receipt|order\s*(#|confirmed|shipped|delivered)|tracking\s+number|bank\s+statement|credited|debited|electricity\s+bill|flight\s+itinerary|boarding\s+pass)\b/i,
  /^(hi+|hello+|hey+|good\s*(morning|afternoon|evening|night)|ok+|okay+|sure|thanks|thank\s*you|cool|sounds\s*good|call\s*me|busy\s*right\s*now|talk\s*later|on\s*my\s*way)[.!?\s]*$/i,
];

function countMatches(text: string, patterns: RegExp[]): number {
  let count = 0;
  for (const re of patterns) {
    if (re.test(text)) count += 1;
  }
  return count;
}

function classifyByRules(input: ClassifyMessageInput): {
  definitive: MessageClassification | null;
  heuristic: MessageClassification;
} {
  const senderLower = sanitize(input.senderAddress, 180).toLowerCase();
  const nameLower = sanitize(input.senderName, 120).toLowerCase();
  const subject = sanitize(input.subject, 240);
  const body = sanitize(input.body, 900);
  const combined = `${subject}\n${body}`.trim();
  const labels = new Set(
    (Array.isArray(input.labelIds) ? input.labelIds : []).map((l) =>
      String(l).toUpperCase()
    )
  );

  const leadHits = countMatches(combined, REAL_ESTATE_LEAD_PATTERNS);
  const promoHits = countMatches(combined, STRONG_PROMO_TEXT_PATTERNS);
  const normalHits = countMatches(combined, NORMAL_TRANSACTIONAL_OR_DAILY_PATTERNS);

  const isPortalLeadAlert =
    PROPERTY_PORTAL_DOMAINS.some((dom) => senderLower.includes(dom)) &&
    /\b(lead|inquiry|enquiry|interested|tour|showing|contact|buyer|renter|request)\b/i.test(
      combined
    );

  if (isPortalLeadAlert) {
    const res: MessageClassification = {
      category: 'LEAD',
      confidence: 95,
      reason: 'Real estate portal buyer inquiry notification',
      method: 'rules',
    };
    return { definitive: res, heuristic: res };
  }

  // Gmail labels or email bulk/unsubscribe headers
  if (
    input.channel === 'email' &&
    (labels.has('CATEGORY_PROMOTIONS') ||
      labels.has('SPAM') ||
      input.hasListUnsubscribe ||
      input.isBulkPrecedence) &&
    leadHits === 0
  ) {
    const res: MessageClassification = {
      category: 'PROMOTIONAL',
      confidence: 96,
      reason: labels.has('CATEGORY_PROMOTIONS')
        ? 'Gmail Promotions category / marketing mail'
        : 'Bulk mailing / unsubscribe header detected',
      method: 'rules',
    };
    return { definitive: res, heuristic: res };
  }

  if (
    input.channel === 'email' &&
    (PROMO_SENDER_PATTERNS.some((p) => senderLower.includes(p)) ||
      AUTOMATED_SOCIAL_OR_SYSTEM_DOMAINS.some((d) => senderLower.includes(d))) &&
    leadHits === 0
  ) {
    const res: MessageClassification = {
      category: 'PROMOTIONAL',
      confidence: 93,
      reason: 'Automated marketing or newsletter sender',
      method: 'rules',
    };
    return { definitive: res, heuristic: res };
  }

  if (promoHits >= 1 && leadHits === 0) {
    const res: MessageClassification = {
      category: 'PROMOTIONAL',
      confidence: 91,
      reason: 'Promotional offers, campaign, or outreach keywords detected',
      method: 'rules',
    };
    return { definitive: res, heuristic: res };
  }

  if (input.isExistingLeadThread && promoHits === 0 && normalHits === 0) {
    const res: MessageClassification = {
      category: 'LEAD',
      confidence: 90,
      reason: 'Continuation of an active property lead conversation',
      method: 'rules',
    };
    return { definitive: res, heuristic: res };
  }

  // Clear real estate buyer/seller inquiry
  if (leadHits >= 2 || (leadHits >= 1 && /\b(price|buy|rent|visit|tour|viewing|bhk|villa|flat|apartment|penthouse|budget|interested|details|available|location)\b/i.test(combined))) {
    const res: MessageClassification = {
      category: 'LEAD',
      confidence: leadHits >= 2 ? 93 : 86,
      reason: 'Real estate property, pricing, or viewing intent detected',
      method: 'rules',
    };
    return { definitive: res, heuristic: res };
  }

  // Routine OTP / receipt / casual greeting with no active lead history
  if (normalHits >= 1 && !input.isExistingLeadThread) {
    const res: MessageClassification = {
      category: 'NORMAL',
      confidence: 88,
      reason: 'Routine daily, personal, or transactional message (non-lead)',
      method: 'rules',
    };
    return { definitive: res, heuristic: res };
  }

  if (
    input.channel === 'email' &&
    (labels.has('CATEGORY_UPDATES') || labels.has('CATEGORY_SOCIAL')) &&
    leadHits === 0
  ) {
    const res: MessageClassification = {
      category: labels.has('CATEGORY_SOCIAL') ? 'PROMOTIONAL' : 'NORMAL',
      confidence: 84,
      reason: labels.has('CATEGORY_SOCIAL')
        ? 'Social digest / notification email'
        : 'Routine update / account notification',
      method: 'rules',
    };
    return { definitive: res, heuristic: res };
  }

  if (
    (senderLower.includes('noreply') ||
      senderLower.includes('no-reply') ||
      senderLower.includes('donotreply') ||
      nameLower.includes('no-reply')) &&
    leadHits === 0
  ) {
    const res: MessageClassification = {
      category: promoHits > 0 ? 'PROMOTIONAL' : 'NORMAL',
      confidence: 85,
      reason: 'Automated no-reply notification (non-lead)',
      method: 'rules',
    };
    return { definitive: res, heuristic: res };
  }

  // Ambiguous -> return heuristic fallback & let LLM decide accurately
  const heuristic: MessageClassification =
    leadHits >= 1
      ? {
          category: 'LEAD',
          confidence: 74,
          reason: 'Possible property inquiry (rule heuristic)',
          method: 'rules',
        }
      : promoHits >= 1
      ? {
          category: 'PROMOTIONAL',
          confidence: 76,
          reason: 'Possible marketing message (rule heuristic)',
          method: 'rules',
        }
      : {
          category: 'NORMAL',
          confidence: 70,
          reason: 'General daily message without property buying intent',
          method: 'rules',
        };

  return { definitive: null, heuristic };
}

function normalizeCategory(raw: unknown): MessageClassCategory | null {
  const s = String(raw || '')
    .trim()
    .toUpperCase();
  if (s === 'LEAD' || s === 'REAL_ESTATE_LEAD' || s === 'BUYER_LEAD') {
    return 'LEAD';
  }
  if (
    s === 'PROMOTIONAL' ||
    s === 'PROMO' ||
    s === 'MARKETING' ||
    s === 'SPAM' ||
    s === 'NEWSLETTER'
  ) {
    return 'PROMOTIONAL';
  }
  if (
    s === 'NORMAL' ||
    s === 'DAILY' ||
    s === 'NORMAL_DAILY' ||
    s === 'PERSONAL' ||
    s === 'ROUTINE'
  ) {
    return 'NORMAL';
  }
  return null;
}

export async function classifyMessagesBatch(params: {
  tenantId: string;
  items: ClassifyMessageInput[];
  deps: LeadIntakeRouterDeps;
  headerOverrides?: {
    provider?: string;
    model?: string;
    apiKey?: string;
    baseUrl?: string;
  };
  timeoutMs?: number;
}): Promise<MessageClassification[]> {
  const items = Array.isArray(params.items) ? params.items : [];
  if (items.length === 0) return [];

  const results = new Array<MessageClassification>(items.length);
  const unresolved: Array<{ idx: number; key: string; item: ClassifyMessageInput; fallback: MessageClassification }> = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const key = makeCacheKey(item);
    const cached = getCachedClassification(key);
    if (cached) {
      results[i] = cached;
      continue;
    }

    const { definitive, heuristic } = classifyByRules(item);
    if (definitive) {
      setCachedClassification(key, definitive);
      results[i] = definitive;
      continue;
    }

    unresolved.push({ idx: i, key, item, fallback: heuristic });
  }

  if (unresolved.length === 0) {
    return results;
  }

  const aiCreds = resolveClassifierAiCredentials(
    params.tenantId,
    params.deps,
    params.headerOverrides
  );

  if (!aiCreds || !params.deps.callLlmJson) {
    for (const u of unresolved) {
      setCachedClassification(u.key, u.fallback);
      results[u.idx] = u.fallback;
    }
    return results;
  }

  const CHUNK_SIZE = 20;
  const timeoutMs = params.timeoutMs ?? 6500;

  for (let start = 0; start < unresolved.length; start += CHUNK_SIZE) {
    const chunk = unresolved.slice(start, start + CHUNK_SIZE);
    try {
      const compactItems = chunk.map((entry, localIdx) => ({
        i: localIdx,
        channel: entry.item.channel,
        from: sanitize(entry.item.senderName || entry.item.senderAddress, 100),
        addr: sanitize(entry.item.senderAddress, 100),
        subject: sanitize(entry.item.subject, 160),
        text: sanitize(entry.item.body, 360),
        existingLeadThread: Boolean(entry.item.isExistingLeadThread),
      }));

      const systemInstruction = `You are a precision inbox triage classifier for a real estate brokerage AI assistant.
Classify each message into EXACTLY ONE of 3 categories:
1. "LEAD": Real estate buyer, seller, renter, landlord, or investor inquiry; asking about properties, villas, apartments, 2BHK/3BHK, plots, pricing, availability, brochures, floor plans, site visits, tours, mortgage/budget, real estate portal lead alerts (Zillow/MagicBricks/99acres/etc.), OR an active reply inside an existing property lead thread (existingLeadThread=true).
2. "NORMAL": Normal daily personal, family, friend, colleague, vendor, delivery, OTP, banking/utility, or routine non-marketing message with NO real estate inquiry intent (e.g. "Hey how are you?", "Meeting moved to 4pm", "Your OTP is 4921", "Dinner tonight?", "Invoice attached").
3. "PROMOTIONAL": Promotional emails/messages, marketing newsletters, discounts, sales offers, coupons, product announcements, webinars, social network digests, or cold B2B outreach pitching SEO/ads/software/followers/services.

Return ONLY valid JSON:
{
  "results": [
    { "i": 0, "category": "LEAD" | "NORMAL" | "PROMOTIONAL", "confidence": 92, "reason": "short 5-10 word explanation" }
  ]
}`;

      const userPrompt = `Classify all ${compactItems.length} messages:\n${JSON.stringify(
        compactItems
      )}`;

      const llmPromise = params.deps
        .callLlmJson({
          provider: aiCreds.provider,
          model: aiCreds.model,
          apiKey: aiCreds.apiKey,
          customBaseUrl: aiCreds.customBaseUrl,
          systemInstruction,
          userPrompt,
        })
        .catch(() => null);

      const outcome = await Promise.race([
        llmPromise,
        new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), timeoutMs)
        ),
      ]);

      const rawRows = Array.isArray(outcome?.data?.results)
        ? outcome!.data.results
        : [];
      const mappedByLocalIdx = new Map<number, any>();
      for (const row of rawRows) {
        if (row && typeof row.i === 'number') {
          mappedByLocalIdx.set(row.i, row);
        }
      }

      for (let localIdx = 0; localIdx < chunk.length; localIdx++) {
        const entry = chunk[localIdx];
        const aiRow = mappedByLocalIdx.get(localIdx);
        const cat = normalizeCategory(aiRow?.category);
        if (cat) {
          const conf =
            typeof aiRow?.confidence === 'number' &&
            aiRow.confidence >= 50 &&
            aiRow.confidence <= 100
              ? Math.round(aiRow.confidence)
              : 88;
          const classified: MessageClassification = {
            category: cat,
            confidence: conf,
            reason:
              sanitize(aiRow?.reason, 120) ||
              (cat === 'LEAD'
                ? 'Real estate buyer/seller intent detected by AI'
                : cat === 'PROMOTIONAL'
                ? 'Marketing or promotional content detected by AI'
                : 'Normal daily message detected by AI'),
            method: 'ai',
          };
          setCachedClassification(entry.key, classified);
          results[entry.idx] = classified;
        } else {
          setCachedClassification(entry.key, entry.fallback);
          results[entry.idx] = entry.fallback;
        }
      }
    } catch {
      for (const entry of chunk) {
        setCachedClassification(entry.key, entry.fallback);
        results[entry.idx] = entry.fallback;
      }
    }
  }

  return results;
}

export async function classifySingleMessage(params: {
  tenantId: string;
  item: ClassifyMessageInput;
  deps: LeadIntakeRouterDeps;
  headerOverrides?: {
    provider?: string;
    model?: string;
    apiKey?: string;
    baseUrl?: string;
  };
  timeoutMs?: number;
}): Promise<MessageClassification> {
  const [res] = await classifyMessagesBatch({
    tenantId: params.tenantId,
    items: [params.item],
    deps: params.deps,
    headerOverrides: params.headerOverrides,
    timeoutMs: params.timeoutMs ?? 4500,
  });
  return (
    res || {
      category: 'NORMAL',
      confidence: 70,
      reason: 'Defaulted to normal message',
      method: 'rules',
    }
  );
}
