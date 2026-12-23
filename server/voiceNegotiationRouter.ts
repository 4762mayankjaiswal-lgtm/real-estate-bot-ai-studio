import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import express from 'express';
import { GoogleGenAI } from '@google/genai';
import {
  resolveRequestTenant,
  loadTenantVault,
  saveTenantVault,
  getTenantSecretPlain,
  setTenantSecretPlain,
  loadTenantWorkspace,
  saveTenantWorkspace,
  sanitizeTenantId,
  verifyTenantSessionToken,
  parseCookieHeader,
  TENANT_COOKIE_NAME,
} from './tenantStore.ts';
import type { LeadIntakeRouterDeps } from './leadIntakeWhatsappRouter.ts';

export type BuyerVerdict =
  | 'Verified Real Buyer'
  | 'Negotiating Offer'
  | 'Warm Nurture'
  | 'Window Shopper';

export interface NegotiationPlaybookConfig {
  agentPersonaName: string;
  negotiationStyle: 'consultative' | 'firm_anchor' | 'fast_close';
  maxDiscountPct: number;
  maxClosingCredit: number;
  commissionFloorPct: number;
  requirePreApproval: boolean;
  customScriptInstructions: string;
  autoDialNewLeads?: boolean;
  maxCallTurns?: number;
}

export interface VoiceCallTranscriptTurn {
  id: string;
  speaker: 'AI Negotiator' | 'Lead';
  text: string;
  timestamp: string;
}

export interface VoiceCallDealExtraction {
  verifiedBudget: string;
  targetOfferPrice: string;
  discountPctRequested: number;
  withinFloorGuardrail: boolean;
  financingStatus: 'Cash Buyer' | 'Pre-Approved' | 'Mortgage Needed' | 'Unverified';
  timeline: string;
  decisionMaker: boolean;
  motivation: string;
  objections: string[];
  concessionsProposed: string;
  buyerIntentScore: number;
  verdict: BuyerVerdict;
  recommendedNextStep: string;
  dealSummary: string;
}

export interface VoiceCallRecord {
  id: string;
  leadId: string;
  leadName: string;
  leadPhone: string;
  propertyTitle: string;
  listPrice: number;
  callMode:
    | 'Browser Voice Call'
    | 'Telnyx Phone'
    | 'Twilio Phone'
    | 'Auto-Pilot Qualification';
  status: 'Completed' | 'Active' | 'Dialing' | 'Failed';
  externalCallId?: string;
  triggerSource?: string;
  transcript: VoiceCallTranscriptTurn[];
  extraction: VoiceCallDealExtraction;
  createdAt: string;
  updatedAt: string;
}

const DEFAULT_PLAYBOOK: NegotiationPlaybookConfig = {
  agentPersonaName: 'Marcus Vance',
  negotiationStyle: 'consultative',
  maxDiscountPct: 4,
  maxClosingCredit: 25000,
  commissionFloorPct: 2.5,
  requirePreApproval: true,
  customScriptInstructions:
    'Verify financing proof (cash or pre-approval letter) before agreeing to any price flexibility, hold firm above the floor price, and convert qualified real buyers into a confirmed private showing.',
  autoDialNewLeads: false,
  maxCallTurns: 8,
};

// Module-scope Gemini SDK clients (v1 default for Interactions API text, v1beta for TTS)
const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
const ai = geminiKey
  ? new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

const audioAi = geminiKey
  ? new GoogleGenAI({
      apiKey: geminiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

interface PstnCallSession {
  tenantId: string;
  callRecordId: string;
  webhookToken: string;
  propertyContext: any;
}

// In-memory active PSTN call map + turn lock to prevent concurrent Telnyx speech collisions
const activePstnCalls = new Map<string, PstnCallSession>();
const processingTelnyxTurns = new Set<string>();

function sanitizeText(val: unknown, maxLen = 1000): string {
  return String(val ?? '')
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, maxLen);
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizePhone(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .replace(/[^\d+]/g, '')
    .trim();
  if (!cleaned) return '';
  if (!cleaned.startsWith('+') && cleaned.length >= 10) {
    return `+${cleaned}`;
  }
  return cleaned;
}

function isValidE164(phone: string): boolean {
  return /^\+[1-9]\d{6,15}$/.test(phone);
}

function resolveAppBaseUrl(req: Request): string {
  const envUrl = String(process.env.APP_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (envUrl && envUrl.startsWith('http') && !envUrl.includes('MY_APP_URL')) {
    return envUrl;
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const host = String(
    req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000'
  )
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

function getPlaybook(tenantId: string): NegotiationPlaybookConfig {
  const vault = loadTenantVault(tenantId) as any;
  const saved = vault.configs?.voice_negotiation_playbook || {};
  return {
    agentPersonaName: sanitizeText(saved.agentPersonaName, 80) || DEFAULT_PLAYBOOK.agentPersonaName,
    negotiationStyle:
      saved.negotiationStyle === 'firm_anchor' ||
      saved.negotiationStyle === 'fast_close'
        ? saved.negotiationStyle
        : 'consultative',
    maxDiscountPct:
      Number.isFinite(Number(saved.maxDiscountPct)) &&
      Number(saved.maxDiscountPct) >= 0 &&
      Number(saved.maxDiscountPct) <= 25
        ? Number(saved.maxDiscountPct)
        : DEFAULT_PLAYBOOK.maxDiscountPct,
    maxClosingCredit:
      Number.isFinite(Number(saved.maxClosingCredit)) &&
      Number(saved.maxClosingCredit) >= 0
        ? Number(saved.maxClosingCredit)
        : DEFAULT_PLAYBOOK.maxClosingCredit,
    commissionFloorPct:
      Number.isFinite(Number(saved.commissionFloorPct)) &&
      Number(saved.commissionFloorPct) >= 0
        ? Number(saved.commissionFloorPct)
        : DEFAULT_PLAYBOOK.commissionFloorPct,
    requirePreApproval:
      typeof saved.requirePreApproval === 'boolean'
        ? saved.requirePreApproval
        : DEFAULT_PLAYBOOK.requirePreApproval,
    customScriptInstructions:
      sanitizeText(saved.customScriptInstructions, 1200) ||
      DEFAULT_PLAYBOOK.customScriptInstructions,
    autoDialNewLeads:
      typeof saved.autoDialNewLeads === 'boolean'
        ? saved.autoDialNewLeads
        : DEFAULT_PLAYBOOK.autoDialNewLeads,
    maxCallTurns:
      Number.isFinite(Number(saved.maxCallTurns)) &&
      Number(saved.maxCallTurns) >= 3 &&
      Number(saved.maxCallTurns) <= 20
        ? Math.round(Number(saved.maxCallTurns))
        : DEFAULT_PLAYBOOK.maxCallTurns,
  };
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getOrCreateTriggerSecret(tenantId: string): string {
  const existing = getTenantSecretPlain(tenantId, 'VOICE_TRIGGER_SECRET');
  if (existing) return existing;
  const fresh = `vtrig_${crypto.randomBytes(20).toString('hex')}`;
  setTenantSecretPlain(tenantId, 'VOICE_TRIGGER_SECRET', fresh);
  return fresh;
}

function rotateTriggerSecret(tenantId: string): string {
  const fresh = `vtrig_${crypto.randomBytes(20).toString('hex')}`;
  setTenantSecretPlain(tenantId, 'VOICE_TRIGGER_SECRET', fresh);
  return fresh;
}

function persistPstnSession(session: PstnCallSession) {
  activePstnCalls.set(session.callRecordId, session);
  const vault = loadTenantVault(session.tenantId) as any;
  vault.configs = vault.configs || {};
  const map: Record<string, PstnCallSession> =
    vault.configs.voice_pstn_sessions &&
    typeof vault.configs.voice_pstn_sessions === 'object'
      ? vault.configs.voice_pstn_sessions
      : {};
  map[session.callRecordId] = session;
  const keys = Object.keys(map);
  if (keys.length > 50) {
    for (const oldKey of keys.slice(0, keys.length - 50)) {
      delete map[oldKey];
    }
  }
  vault.configs.voice_pstn_sessions = map;
  saveTenantVault(session.tenantId, vault);
}

function resolvePstnSession(
  callId: string,
  hintTenantId?: string
): PstnCallSession | null {
  const mem = activePstnCalls.get(callId);
  if (mem) return mem;
  if (hintTenantId) {
    const safeTenant = sanitizeTenantId(hintTenantId);
    const vault = loadTenantVault(safeTenant) as any;
    const found = vault.configs?.voice_pstn_sessions?.[callId];
    if (found && found.callRecordId === callId) {
      activePstnCalls.set(callId, found);
      return found;
    }
  }
  return null;
}

function removePstnSession(callId: string, tenantId: string) {
  activePstnCalls.delete(callId);
  const vault = loadTenantVault(tenantId) as any;
  if (vault.configs?.voice_pstn_sessions?.[callId]) {
    delete vault.configs.voice_pstn_sessions[callId];
    saveTenantVault(tenantId, vault);
  }
}

function syncCallResultToWorkspace(tenantId: string, callRecord: VoiceCallRecord) {
  const workspace = loadTenantWorkspace(tenantId);
  if (!workspace || !Array.isArray(workspace.leads)) return;
  const idx = workspace.leads.findIndex((l: any) => l.id === callRecord.leadId);
  if (idx < 0) return;
  workspace.leads = workspace.leads.map((l: any) =>
    l.id === callRecord.leadId
      ? {
          ...l,
          qualificationScore: callRecord.extraction.buyerIntentScore,
          budget:
            callRecord.extraction.verifiedBudget !== 'Pending confirmation'
              ? callRecord.extraction.verifiedBudget
              : l.budget,
          timeline:
            callRecord.extraction.timeline &&
            callRecord.extraction.timeline !== 'Probing...' &&
            callRecord.extraction.timeline !== 'Undecided'
              ? callRecord.extraction.timeline
              : l.timeline,
          status:
            callRecord.extraction.verdict === 'Verified Real Buyer'
              ? 'AI Qualified'
              : callRecord.extraction.verdict === 'Negotiating Offer'
              ? 'Offer Submitted'
              : callRecord.extraction.verdict === 'Window Shopper'
              ? 'Unqualified'
              : l.status,
          notes: `[AI Voice Verdict: ${callRecord.extraction.verdict} · ${callRecord.extraction.financingStatus}] ${callRecord.extraction.dealSummary}`,
          lastContacted: `AI Phone Call (${callRecord.status})`,
        }
      : l
  );
  saveTenantWorkspace(tenantId, workspace);
}

function getCallRecords(tenantId: string): VoiceCallRecord[] {
  const vault = loadTenantVault(tenantId) as any;
  const records = vault.configs?.voice_qualifier_calls;
  return Array.isArray(records) ? records : [];
}

function upsertCallRecord(tenantId: string, record: VoiceCallRecord): VoiceCallRecord[] {
  const vault = loadTenantVault(tenantId) as any;
  vault.configs = vault.configs || {};
  const existing: VoiceCallRecord[] = Array.isArray(
    vault.configs.voice_qualifier_calls
  )
    ? vault.configs.voice_qualifier_calls
    : [];
  const idx = existing.findIndex((c) => c.id === record.id);
  const next =
    idx >= 0
      ? existing.map((c) => (c.id === record.id ? record : c))
      : [record, ...existing];
  vault.configs.voice_qualifier_calls = next.slice(0, 60);
  saveTenantVault(tenantId, vault);
  return vault.configs.voice_qualifier_calls;
}

function getTelephonyStatus(tenantId: string) {
  const telnyxKey =
    getTenantSecretPlain(tenantId, 'TELNYX_API_KEY') ||
    (tenantId === 'admin_default' ? String(process.env.TELNYX_API_KEY || '').trim() : '');
  const telnyxConnId =
    getTenantSecretPlain(tenantId, 'TELNYX_CONNECTION_ID') ||
    (tenantId === 'admin_default'
      ? String(process.env.TELNYX_CONNECTION_ID || '').trim()
      : '');
  const telnyxFrom =
    getTenantSecretPlain(tenantId, 'TELNYX_FROM_NUMBER') ||
    (tenantId === 'admin_default'
      ? String(process.env.TELNYX_FROM_NUMBER || '').trim()
      : '');

  const twilioSid =
    getTenantSecretPlain(tenantId, 'TWILIO_ACCOUNT_SID') ||
    (tenantId === 'admin_default'
      ? String(process.env.TWILIO_ACCOUNT_SID || '').trim()
      : '');
  const twilioToken =
    getTenantSecretPlain(tenantId, 'TWILIO_AUTH_TOKEN') ||
    (tenantId === 'admin_default'
      ? String(process.env.TWILIO_AUTH_TOKEN || '').trim()
      : '');
  const twilioFrom =
    getTenantSecretPlain(tenantId, 'TWILIO_FROM_NUMBER') ||
    (tenantId === 'admin_default'
      ? String(process.env.TWILIO_FROM_NUMBER || '').trim()
      : '');

  const telnyxReady = Boolean(telnyxKey && telnyxConnId && telnyxFrom);
  const twilioReady = Boolean(twilioSid && twilioToken && twilioFrom);

  return {
    telnyxConnected: telnyxReady,
    telnyxFromNumber: telnyxReady ? telnyxFrom : '',
    twilioConnected: twilioReady,
    twilioFromNumber: twilioReady ? twilioFrom : '',
    activeProvider: twilioReady
      ? ('twilio' as const)
      : telnyxReady
      ? ('telnyx' as const)
      : ('browser_voice' as const),
  };
}

function resolveAiCredentials(
  tenantId: string,
  deps: LeadIntakeRouterDeps,
  headers?: Record<string, any>
): {
  provider: string;
  model: string;
  apiKey: string;
  customBaseUrl: string;
  isDefaultServerGemini: boolean;
} {
  const tenantVault = loadTenantVault(tenantId);
  const explicitKey = String(headers?.['x-llm-api-key'] || '').trim();
  if (explicitKey) {
    return {
      provider: String(headers?.['x-llm-provider'] || tenantVault.llmProvider || 'openai'),
      model: String(headers?.['x-llm-model'] || tenantVault.llmModel || 'gpt-4o-mini'),
      apiKey: explicitKey,
      customBaseUrl: String(headers?.['x-llm-base-url'] || tenantVault.llmBaseUrl || ''),
      isDefaultServerGemini: false,
    };
  }

  const tenantKey = getTenantSecretPlain(tenantId, 'CUSTOM_LLM_API_KEY');
  if (tenantKey) {
    return {
      provider: tenantVault.llmProvider || 'openai',
      model: tenantVault.llmModel || 'gpt-4o-mini',
      apiKey: tenantKey,
      customBaseUrl: tenantVault.llmBaseUrl || '',
      isDefaultServerGemini: false,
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
        isDefaultServerGemini: false,
      };
    }
  }

  return {
    provider: 'gemini',
    model: 'gemini-4-hydrogen',
    apiKey: String(process.env.GEMINI_API_KEY || '').trim(),
    customBaseUrl: '',
    isDefaultServerGemini: true,
  };
}

async function runStructuredVoiceTurn(params: {
  tenantId: string;
  deps: LeadIntakeRouterDeps;
  headers?: Record<string, any>;
  systemInstruction: string;
  userPrompt: string;
  schema?: Record<string, any>;
}): Promise<{ data: any; usedModelLabel: string }> {
  const creds = resolveAiCredentials(params.tenantId, params.deps, params.headers);

  // Use Interactions API directly for server GEMINI_API_KEY (or gemini provider)
  if ((creds.isDefaultServerGemini || creds.provider === 'gemini') && creds.apiKey) {
    const client = creds.isDefaultServerGemini && ai
      ? ai
      : new GoogleGenAI({
          apiKey: creds.apiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
    const requestedModel =
      creds.model && creds.model.startsWith('gemini-')
        ? creds.model
        : 'gemini-4-hydrogen';

    const candidateModels = Array.from(
      new Set([requestedModel, 'gemini-3.5-flash-lite'])
    );

    const isTransientError = (err: unknown) => {
      const msg = String((err as any)?.message || err || '').toLowerCase();
      return (
        msg.includes('503') ||
        msg.includes('429') ||
        msg.includes('high demand') ||
        msg.includes('unavailable') ||
        msg.includes('overloaded') ||
        msg.includes('resource_exhausted') ||
        msg.includes('econnreset') ||
        msg.includes('etimedout')
      );
    };

    let lastErr: unknown = null;
    for (let idx = 0; idx < candidateModels.length; idx++) {
      const modelName = candidateModels[idx];
      const hasFallback = idx < candidateModels.length - 1;
      try {
        const callPromise = client.interactions.create({
          model: modelName,
          system_instruction: params.systemInstruction,
          input: params.userPrompt,
          store: false,
          ...(modelName.startsWith('gemini-4-')
            ? { generation_config: { thinking_level: 'low' as const } }
            : {}),
          response_format: params.schema
            ? {
                type: 'text',
                mime_type: 'application/json',
                schema: params.schema,
              }
            : {
                type: 'text',
                mime_type: 'application/json',
              },
        });

        const interaction = hasFallback
          ? await Promise.race([
              callPromise,
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('503 upstream timeout')), 8000)
              ),
            ])
          : await callPromise;

        const rawText = String(interaction.output_text || '{}').trim();
        let parsed: any = {};
        try {
          parsed = JSON.parse(rawText);
        } catch {
          const m = rawText.match(/\{[\s\S]*\}/);
          parsed = m ? JSON.parse(m[0]) : {};
        }
        return {
          data: parsed,
          usedModelLabel: `GEMINI · ${modelName}`,
        };
      } catch (err) {
        lastErr = err;
        if (!isTransientError(err)) {
          throw err;
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || 'AI turn failed'));
  }

  if (creds.apiKey && params.deps.callLlmJson) {
    const res = await params.deps.callLlmJson({
      provider: creds.provider,
      model: creds.model,
      apiKey: creds.apiKey,
      customBaseUrl: creds.customBaseUrl,
      systemInstruction: params.systemInstruction,
      userPrompt: params.userPrompt,
    });
    return {
      data: res?.data || {},
      usedModelLabel: `${String(res?.usedProvider || creds.provider).toUpperCase()} · ${String(
        res?.usedModel || creds.model
      )}`,
    };
  }

  throw new Error(
    'No AI API key configured. Add a Gemini or BYOK LLM key in Settings -> Secrets or AI API Key.'
  );
}

function parsePriceNumber(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const raw = String(val ?? '').trim().toLowerCase();
  if (!raw) return 0;
  const numMatch = raw.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  if (!numMatch) return 0;
  let num = Number(numMatch[1]);
  if (raw.includes('m') && !raw.includes('month')) num *= 1_000_000;
  else if (raw.includes('k')) num *= 1_000;
  return Math.round(num);
}

function buildVoiceTurnSchema() {
  return {
    type: 'object',
    properties: {
      spokenReply: {
        type: 'string',
        description:
          'Natural, human-sounding 2-3 sentence spoken response from the AI negotiator advancing qualification and negotiation.',
      },
      verifiedBudget: { type: 'string' },
      targetOfferPrice: { type: 'string' },
      discountPctRequested: { type: 'number' },
      withinFloorGuardrail: { type: 'boolean' },
      financingStatus: {
        type: 'string',
        enum: ['Cash Buyer', 'Pre-Approved', 'Mortgage Needed', 'Unverified'],
      },
      timeline: { type: 'string' },
      decisionMaker: { type: 'boolean' },
      motivation: { type: 'string' },
      objections: {
        type: 'array',
        items: { type: 'string' },
      },
      concessionsProposed: { type: 'string' },
      buyerIntentScore: {
        type: 'integer',
        description:
          'Buyer intent score on a 0 to 100 integer scale (80-99 for Verified Real Buyer or serious Negotiating Offer, 45-79 for Warm Nurture, 10-39 for Window Shopper).',
      },
      verdict: {
        type: 'string',
        enum: [
          'Verified Real Buyer',
          'Negotiating Offer',
          'Warm Nurture',
          'Window Shopper',
        ],
      },
      recommendedNextStep: { type: 'string' },
      dealSummary: { type: 'string' },
    },
    required: [
      'spokenReply',
      'verifiedBudget',
      'targetOfferPrice',
      'discountPctRequested',
      'withinFloorGuardrail',
      'financingStatus',
      'timeline',
      'decisionMaker',
      'motivation',
      'objections',
      'concessionsProposed',
      'buyerIntentScore',
      'verdict',
      'recommendedNextStep',
      'dealSummary',
    ],
  };
}

function sanitizeExtraction(
  raw: any,
  fallbackListPrice: number,
  playbook: NegotiationPlaybookConfig
): VoiceCallDealExtraction {
  const allowedFin = ['Cash Buyer', 'Pre-Approved', 'Mortgage Needed', 'Unverified'];
  const allowedVerdicts: BuyerVerdict[] = [
    'Verified Real Buyer',
    'Negotiating Offer',
    'Warm Nurture',
    'Window Shopper',
  ];
  const discountPct = Number(raw?.discountPctRequested);
  const cleanDiscount = Number.isFinite(discountPct)
    ? Math.max(0, Math.min(100, Number(discountPct.toFixed(1))))
    : 0;
  const rawScore = Number(raw?.buyerIntentScore);
  const verdictCandidate = allowedVerdicts.includes(raw?.verdict)
    ? raw.verdict
    : 'Warm Nurture';
  const scaledScore =
    Number.isFinite(rawScore) &&
    rawScore > 0 &&
    rawScore <= 10 &&
    verdictCandidate !== 'Window Shopper'
      ? rawScore * 10
      : rawScore;
  const score = Math.max(
    5,
    Math.min(99, Math.round(Number.isFinite(scaledScore) ? scaledScore : 62))
  );

  return {
    verifiedBudget: sanitizeText(raw?.verifiedBudget, 80) || 'Pending confirmation',
    targetOfferPrice:
      sanitizeText(raw?.targetOfferPrice, 80) ||
      (fallbackListPrice > 0 ? `$${fallbackListPrice.toLocaleString()}` : 'List Price'),
    discountPctRequested: cleanDiscount,
    withinFloorGuardrail:
      typeof raw?.withinFloorGuardrail === 'boolean'
        ? raw.withinFloorGuardrail
        : cleanDiscount <= playbook.maxDiscountPct,
    financingStatus: allowedFin.includes(raw?.financingStatus)
      ? raw.financingStatus
      : 'Unverified',
    timeline: sanitizeText(raw?.timeline, 80) || 'Undecided',
    decisionMaker:
      typeof raw?.decisionMaker === 'boolean' ? raw.decisionMaker : true,
    motivation: sanitizeText(raw?.motivation, 200) || 'Exploring property fit',
    objections: Array.isArray(raw?.objections)
      ? raw.objections.slice(0, 5).map((o: unknown) => sanitizeText(o, 120)).filter(Boolean)
      : [],
    concessionsProposed:
      sanitizeText(raw?.concessionsProposed, 200) || 'None proposed yet',
    buyerIntentScore: score,
    verdict: allowedVerdicts.includes(raw?.verdict)
      ? raw.verdict
      : score >= 82
      ? 'Verified Real Buyer'
      : score >= 65
      ? 'Negotiating Offer'
      : score >= 45
      ? 'Warm Nurture'
      : 'Window Shopper',
    recommendedNextStep:
      sanitizeText(raw?.recommendedNextStep, 180) ||
      'Continue qualification call and confirm financing proof.',
    dealSummary:
      sanitizeText(raw?.dealSummary, 400) ||
      'AI negotiator gathered preliminary qualification notes.',
  };
}

function buildNegotiationSystemInstruction(params: {
  playbook: NegotiationPlaybookConfig;
  lead: any;
  property: any;
}): string {
  const listPrice = parsePriceNumber(params.property?.price || params.property?.priceFormatted);
  const floorPrice =
    listPrice > 0
      ? Math.round(listPrice * (1 - params.playbook.maxDiscountPct / 100))
      : 0;

  const styleGuide =
    params.playbook.negotiationStyle === 'firm_anchor'
      ? 'Hold a firm anchor on list price, justify value with neighborhood comps, and never volunteer discounts unprompted.'
      : params.playbook.negotiationStyle === 'fast_close'
      ? 'Drive briskly toward concrete decision milestones: verified pre-approval today, firm offer figure, and locking in a 48-hour showing slot.'
      : 'Use warm, consultative luxury advisor phrasing—build rapport while probing decisively for cash/pre-approval proof, real urgency, and realistic offer terms.';

  return `You are ${params.playbook.agentPersonaName}, a Senior AI Buyer Qualifier & Real Estate Deal Negotiator calling lead "${params.lead?.name || 'Prospective Buyer'}" on behalf of Estate Flow Ai.

PRIMARY MISSION (Solve the brokerage's biggest time sink):
1. Separate SERIOUS REAL BUYERS from Window Shoppers cleanly and politely on the call.
2. Qualify all 4 Real-Buyer pillars: (a) Verified Financing / Proof of Funds or Pre-Approval, (b) Realistic Budget vs. List Price, (c) Concrete Buying Timeline (<= 60 days vs browsing), (d) Decision-Maker Authority & Urgency.
3. Negotiate price & concessions within strict brokerage guardrails:
   - Target Listing: ${params.property?.title || params.lead?.propertyInterest || 'Featured Portfolio Residence'} (${params.property?.neighborhood || ''})
   - List Price: ${listPrice > 0 ? `$${listPrice.toLocaleString()}` : params.property?.priceFormatted || 'Market Price'}
   - STRICT FLOOR PRICE (Do NOT concede below): ${floorPrice > 0 ? `$${floorPrice.toLocaleString()} (max ${params.playbook.maxDiscountPct}% off list)` : `Max ${params.playbook.maxDiscountPct}% discount`}
   - Max Seller Closing Credit: $${params.playbook.maxClosingCredit.toLocaleString()}
   - Commission Floor: ${params.playbook.commissionFloorPct}%
   - Pre-Approval Required Before Concessions: ${params.playbook.requirePreApproval ? 'YES' : 'Preferred'}
   - Never reveal the exact floor price upfront. If the buyer anchors too low (below floor), politely counter by anchoring back to value and offering a conditional trade (e.g., "We can explore seller closing credits up to $${params.playbook.maxClosingCredit.toLocaleString()} or a small adjustment only with a verified pre-approval letter and a 30-day close").
4. Style: ${styleGuide}
${params.playbook.customScriptInstructions ? `Brokerage Custom Instructions: ${params.playbook.customScriptInstructions}` : ''}

Keep spokenReply crisp (2-3 natural spoken sentences, easy to speak aloud over a phone call—no bullet lists or markdown in spokenReply).`;
}

export async function triggerAutonomousOutboundCall(params: {
  tenantId: string;
  baseUrl: string;
  lead: any;
  property?: any;
  triggerSource?: string;
  preferredProvider?: 'twilio' | 'telnyx';
}): Promise<{ ok: boolean; call?: VoiceCallRecord; error?: string }> {
  const tenantId = sanitizeTenantId(params.tenantId);
  const playbook = getPlaybook(tenantId);
  const telephony = getTelephonyStatus(tenantId);
  const lead = params.lead || {};
  const property = params.property || {};

  const leadName = sanitizeText(lead.name, 120) || 'Prospective Buyer';
  const firstName = leadName.split(/\s+/)[0] || leadName;
  const leadPhone = normalizePhone(lead.phone);

  if (!isValidE164(leadPhone)) {
    return {
      ok: false,
      error: `Lead phone "${lead.phone || 'missing'}" must be a valid E.164 phone number (e.g. +13105550148) for autonomous dialing.`,
    };
  }

  const useProvider: 'twilio' | 'telnyx' | null =
    params.preferredProvider === 'telnyx' && telephony.telnyxConnected
      ? 'telnyx'
      : params.preferredProvider === 'twilio' && telephony.twilioConnected
      ? 'twilio'
      : telephony.twilioConnected
      ? 'twilio'
      : telephony.telnyxConnected
      ? 'telnyx'
      : null;

  if (!useProvider) {
    return {
      ok: false,
      error:
        'No live phone line (Twilio or Telnyx) connected yet. Configure one under Floor Rules & Phone Line.',
    };
  }

  const propertyTitle =
    sanitizeText(property.title || lead.propertyInterest, 160) ||
    'our featured listing';
  const listPrice = parsePriceNumber(
    property.price || property.priceFormatted || lead.budget
  );
  const openingLine = `Hi ${firstName}, this is ${playbook.agentPersonaName} calling from Estate Flow Ai regarding ${propertyTitle}. I wanted to quickly confirm your buying timeline and financing readiness—are you looking to purchase within the next 30 to 60 days, and will this be cash or pre-approved financing?`;

  const callId = `vcall_${crypto.randomBytes(5).toString('hex')}`;
  const nowIso = new Date().toISOString();
  const webhookToken = crypto.randomBytes(16).toString('hex');
  const cleanBaseUrl = params.baseUrl.replace(/\/+$/, '');

  let callMode: VoiceCallRecord['callMode'] =
    useProvider === 'twilio' ? 'Twilio Phone' : 'Telnyx Phone';
  let externalCallId: string | undefined;

  persistPstnSession({
    tenantId,
    callRecordId: callId,
    webhookToken,
    propertyContext: property,
  });

  if (useProvider === 'twilio') {
    const sid =
      getTenantSecretPlain(tenantId, 'TWILIO_ACCOUNT_SID') ||
      String(process.env.TWILIO_ACCOUNT_SID || '').trim();
    const token =
      getTenantSecretPlain(tenantId, 'TWILIO_AUTH_TOKEN') ||
      String(process.env.TWILIO_AUTH_TOKEN || '').trim();
    const from = telephony.twilioFromNumber;

    const twimlUrl = `${cleanBaseUrl}/api/voice-qualifier/twilio-twiml?callId=${encodeURIComponent(
      callId
    )}&tenantId=${encodeURIComponent(tenantId)}&token=${encodeURIComponent(
      webhookToken
    )}`;
    const statusCallbackUrl = `${cleanBaseUrl}/api/voice-qualifier/twilio-status?callId=${encodeURIComponent(
      callId
    )}&tenantId=${encodeURIComponent(tenantId)}&token=${encodeURIComponent(
      webhookToken
    )}`;

    const form = new URLSearchParams({
      To: leadPhone,
      From: from,
      Url: twimlUrl,
      StatusCallback: statusCallbackUrl,
    });
    for (const evt of ['initiated', 'ringing', 'answered', 'completed']) {
      form.append('StatusCallbackEvent', evt);
    }

    const basic = Buffer.from(`${sid}:${token}`).toString('base64');
    const dialRes = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
        sid
      )}/Calls.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      }
    );
    const dialData = (await dialRes.json().catch(() => ({}))) as any;
    if (!dialRes.ok || !dialData?.sid) {
      removePstnSession(callId, tenantId);
      return {
        ok: false,
        error:
          dialData?.message ||
          `Twilio could not place the call (HTTP ${dialRes.status}).`,
      };
    }
    externalCallId = String(dialData.sid);
  } else {
    const apiKey =
      getTenantSecretPlain(tenantId, 'TELNYX_API_KEY') ||
      String(process.env.TELNYX_API_KEY || '').trim();
    const connId =
      getTenantSecretPlain(tenantId, 'TELNYX_CONNECTION_ID') ||
      String(process.env.TELNYX_CONNECTION_ID || '').trim();
    const from = telephony.telnyxFromNumber;

    const dialRes = await fetch('https://api.telnyx.com/v2/calls', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connection_id: connId,
        to: leadPhone,
        from,
        webhook_url: `${cleanBaseUrl}/api/voice-qualifier/telnyx-webhook?callId=${encodeURIComponent(
          callId
        )}&tenantId=${encodeURIComponent(tenantId)}&token=${encodeURIComponent(
          webhookToken
        )}`,
        client_state: Buffer.from(
          JSON.stringify({ callId, tenantId })
        ).toString('base64'),
      }),
    });
    const dialData = (await dialRes.json().catch(() => ({}))) as any;
    if (!dialRes.ok || !dialData?.data?.call_control_id) {
      removePstnSession(callId, tenantId);
      return {
        ok: false,
        error:
          dialData?.errors?.[0]?.detail ||
          `Telnyx could not place the call (HTTP ${dialRes.status}).`,
      };
    }
    externalCallId = String(dialData.data.call_control_id);
  }

  const record: VoiceCallRecord = {
    id: callId,
    leadId:
      sanitizeText(lead.id, 80) || `lead_${crypto.randomBytes(4).toString('hex')}`,
    leadName,
    leadPhone,
    propertyTitle,
    listPrice,
    callMode,
    status: 'Dialing',
    externalCallId,
    triggerSource: sanitizeText(params.triggerSource, 80) || 'Manual Dial',
    transcript: [
      {
        id: `turn_${crypto.randomBytes(3).toString('hex')}`,
        speaker: 'AI Negotiator',
        text: openingLine,
        timestamp: nowIso,
      },
    ],
    extraction: {
      verifiedBudget: sanitizeText(lead.budget, 60) || 'Pending confirmation',
      targetOfferPrice:
        listPrice > 0 ? `$${listPrice.toLocaleString()}` : 'List Price',
      discountPctRequested: 0,
      withinFloorGuardrail: true,
      financingStatus: 'Unverified',
      timeline: sanitizeText(lead.timeline, 60) || 'Probing...',
      decisionMaker: true,
      motivation: 'Autonomous outbound call triggered',
      objections: [],
      concessionsProposed: 'None yet',
      buyerIntentScore: Number(lead.qualificationScore) || 65,
      verdict: 'Warm Nurture',
      recommendedNextStep:
        'Awaiting buyer answer to confirm financing proof and offer terms.',
      dealSummary: `Autonomous ${callMode} call initiated via ${
        params.triggerSource || 'Direct Trigger'
      } with ${leadName} regarding ${propertyTitle}.`,
    },
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  upsertCallRecord(tenantId, record);
  return { ok: true, call: record };
}

function hasVerifiedTenantSession(req: Request): boolean {
  const headerToken = sanitizeText(req.headers['x-tenant-session'], 500);
  if (headerToken && verifyTenantSessionToken(headerToken)) return true;
  const authHeader = String(req.headers.authorization || '').trim();
  if (
    authHeader.startsWith('Bearer ') &&
    verifyTenantSessionToken(authHeader.slice(7).trim())
  ) {
    return true;
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  const cookieToken = cookies[TENANT_COOKIE_NAME];
  return Boolean(cookieToken && verifyTenantSessionToken(cookieToken));
}

export function registerVoiceNegotiationRoutes(
  app: Express,
  deps: LeadIntakeRouterDeps
) {
  // 1. Get Voice Qualifier Status, Playbook, Telephony & Call Dossiers
  app.get('/api/voice-qualifier/status', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const isAuthenticated = hasVerifiedTenantSession(req);
    const playbook = getPlaybook(tenant.tenantId);
    const telephony = getTelephonyStatus(tenant.tenantId);
    const calls = getCallRecords(tenant.tenantId);
    const baseUrl = resolveAppBaseUrl(req);
    const triggerSecret = isAuthenticated
      ? getOrCreateTriggerSecret(tenant.tenantId)
      : '';

    const verifiedBuyersCount = calls.filter(
      (c) => c.extraction?.verdict === 'Verified Real Buyer'
    ).length;
    const negotiatingCount = calls.filter(
      (c) => c.extraction?.verdict === 'Negotiating Offer'
    ).length;
    const disqualifiedCount = calls.filter(
      (c) => c.extraction?.verdict === 'Window Shopper'
    ).length;

    return res.json({
      ok: true,
      tenantId: tenant.tenantId,
      playbook,
      telephony,
      calls,
      triggerSecret,
      stats: {
        totalCalls: calls.length,
        verifiedBuyersCount,
        negotiatingCount,
        disqualifiedCount,
        estimatedHoursSaved: Number(((calls.length * 18) / 60).toFixed(1)),
      },
      webhookUrls: {
        twilioVoiceWebhook: `${baseUrl}/api/voice-qualifier/twilio-twiml`,
        twilioStatusWebhook: `${baseUrl}/api/voice-qualifier/twilio-status`,
        telnyxVoiceWebhook: `${baseUrl}/api/voice-qualifier/telnyx-webhook`,
        outboundTriggerWebhook: `${baseUrl}/api/voice-qualifier/trigger-outbound?tenantId=${encodeURIComponent(
          tenant.tenantId
        )}`,
      },
    });
  });

  // 2. Save Negotiation Playbook, Guardrails & Autonomous Trigger Settings
  app.post('/api/voice-qualifier/config', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const vault = loadTenantVault(tenant.tenantId) as any;
    vault.configs = vault.configs || {};

    const nextPlaybook: NegotiationPlaybookConfig = {
      agentPersonaName:
        sanitizeText(req.body?.agentPersonaName, 80) || DEFAULT_PLAYBOOK.agentPersonaName,
      negotiationStyle:
        req.body?.negotiationStyle === 'firm_anchor' ||
        req.body?.negotiationStyle === 'fast_close'
          ? req.body.negotiationStyle
          : 'consultative',
      maxDiscountPct: Math.max(
        0,
        Math.min(25, Number(req.body?.maxDiscountPct ?? DEFAULT_PLAYBOOK.maxDiscountPct))
      ),
      maxClosingCredit: Math.max(
        0,
        Math.min(250000, Number(req.body?.maxClosingCredit ?? DEFAULT_PLAYBOOK.maxClosingCredit))
      ),
      commissionFloorPct: Math.max(
        0,
        Math.min(10, Number(req.body?.commissionFloorPct ?? DEFAULT_PLAYBOOK.commissionFloorPct))
      ),
      requirePreApproval: req.body?.requirePreApproval !== false,
      customScriptInstructions: sanitizeText(
        req.body?.customScriptInstructions,
        1200
      ),
      autoDialNewLeads: req.body?.autoDialNewLeads === true,
      maxCallTurns: Math.max(
        3,
        Math.min(
          20,
          Math.round(
            Number(req.body?.maxCallTurns ?? DEFAULT_PLAYBOOK.maxCallTurns ?? 8)
          )
        )
      ),
    };

    vault.configs.voice_negotiation_playbook = nextPlaybook;
    saveTenantVault(tenant.tenantId, vault);

    return res.json({ ok: true, playbook: nextPlaybook });
  });

  // 2b. Rotate Automated Trigger Webhook Secret
  app.post('/api/voice-qualifier/trigger-token/rotate', (req: Request, res: Response) => {
    if (!hasVerifiedTenantSession(req)) {
      return res.status(401).json({
        ok: false,
        error: 'Sign in to your workspace to rotate the outbound webhook trigger secret.',
      });
    }
    const tenant = resolveRequestTenant(req);
    const triggerSecret = rotateTriggerSecret(tenant.tenantId);
    return res.json({ ok: true, triggerSecret });
  });

  // 2c. External Automated Webhook Trigger (Zapier, n8n, Make, Website Forms, Meta Lead Ads)
  app.post('/api/voice-qualifier/trigger-outbound', async (req: Request, res: Response) => {
    try {
      const requestedTenantId = sanitizeTenantId(
        String(req.query?.tenantId || req.body?.tenantId || 'admin_default')
      );
      const expectedSecret = getTenantSecretPlain(
        requestedTenantId,
        'VOICE_TRIGGER_SECRET'
      );

      const headerSecret = sanitizeText(
        req.headers['x-trigger-secret'] ||
          (String(req.headers.authorization || '').startsWith('Bearer ')
            ? String(req.headers.authorization || '').slice(7)
            : ''),
        160
      );
      const sessionToken = sanitizeText(req.headers['x-tenant-session'], 400);
      const verifiedSession = sessionToken
        ? verifyTenantSessionToken(sessionToken)
        : null;

      const authorizedBySecret =
        Boolean(expectedSecret) &&
        Boolean(headerSecret) &&
        timingSafeEqualStr(headerSecret, expectedSecret);
      const authorizedBySession =
        Boolean(verifiedSession) &&
        verifiedSession!.tenantId === requestedTenantId;

      if (!authorizedBySecret && !authorizedBySession) {
        return res.status(401).json({
          ok: false,
          error:
            'Unauthorized webhook trigger. Include header X-Trigger-Secret matching your workspace outbound trigger secret.',
        });
      }

      const raw = req.body && typeof req.body === 'object' ? req.body : {};
      const nestedLead =
        raw.lead && typeof raw.lead === 'object' ? raw.lead : raw;
      const cleanName =
        sanitizeText(
          nestedLead.name ||
            nestedLead.fullName ||
            nestedLead.full_name ||
            (nestedLead.first_name
              ? `${nestedLead.first_name} ${nestedLead.last_name || ''}`.trim()
              : ''),
          120
        ) || 'Inbound Webhook Lead';
      const cleanPhone = normalizePhone(
        nestedLead.phone ||
          nestedLead.phone_number ||
          nestedLead.mobile ||
          nestedLead.whatsapp_phone ||
          raw.to
      );

      if (!isValidE164(cleanPhone)) {
        return res.status(400).json({
          ok: false,
          error: `Valid E.164 phone number required (e.g. +13105550148). Received: "${nestedLead.phone || nestedLead.phone_number || 'none'}".`,
        });
      }

      const leadRecord = {
        id:
          sanitizeText(nestedLead.id, 80) ||
          `lead_trig_${crypto.randomBytes(4).toString('hex')}`,
        name: cleanName,
        email:
          sanitizeText(nestedLead.email || nestedLead.buyer_email, 140) ||
          'webhook-lead@atelier.estate',
        phone: cleanPhone,
        source: sanitizeText(nestedLead.source || raw.source, 80) || 'Automated Webhook Trigger',
        budget: sanitizeText(nestedLead.budget, 60) || 'Pending confirmation',
        timeline: sanitizeText(nestedLead.timeline, 60) || '30-60 Days',
        propertyInterest:
          sanitizeText(
            nestedLead.propertyInterest ||
              nestedLead.listingTitle ||
              raw.property?.title,
            160
          ) || 'Featured Listing',
        qualificationScore: Number(nestedLead.qualificationScore) || 70,
        status: 'Follow-Up Sent',
        assignedEmployeeId: 'marcus',
        lastContacted: 'Autonomous AI Dial Triggered',
        notes:
          sanitizeText(nestedLead.notes || nestedLead.message, 400) ||
          'Dialed automatically via Outbound Webhook Trigger.',
      };

      // Upsert into workspace leads if workspace already exists
      const workspace = loadTenantWorkspace(requestedTenantId);
      if (workspace && Array.isArray(workspace.leads)) {
        const existsIdx = workspace.leads.findIndex(
          (l: any) =>
            l.id === leadRecord.id ||
            (normalizePhone(l.phone) && normalizePhone(l.phone) === cleanPhone)
        );
        if (existsIdx >= 0) {
          leadRecord.id = workspace.leads[existsIdx].id;
        } else {
          workspace.leads = [leadRecord, ...workspace.leads];
          saveTenantWorkspace(requestedTenantId, workspace);
        }
      }

      const result = await triggerAutonomousOutboundCall({
        tenantId: requestedTenantId,
        baseUrl: resolveAppBaseUrl(req),
        lead: leadRecord,
        property: raw.property || {
          title: leadRecord.propertyInterest,
          price: nestedLead.listPrice || nestedLead.budget,
        },
        triggerSource: sanitizeText(raw.triggerSource || leadRecord.source, 80) || 'Webhook Trigger',
        preferredProvider:
          raw.provider === 'telnyx'
            ? 'telnyx'
            : raw.provider === 'twilio'
            ? 'twilio'
            : undefined,
      });

      if (!result.ok || !result.call) {
        return res.status(400).json({
          ok: false,
          error: result.error || 'Autonomous outbound dial failed.',
        });
      }

      return res.json({
        ok: true,
        call: result.call,
        message: `Autonomous AI call (${result.call.callMode}) initiated to ${cleanPhone}.`,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Failed to process outbound webhook trigger.',
      });
    }
  });

  // 3. Connect Real Phone Calling Line (Twilio or Telnyx)
  app.post('/api/voice-qualifier/telephony/connect', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const provider = req.body?.provider === 'telnyx' ? 'telnyx' : 'twilio';

      if (provider === 'twilio') {
        const accountSid = sanitizeText(req.body?.accountSid, 80);
        const authToken = sanitizeText(req.body?.authToken, 120);
        const fromNumber = normalizePhone(req.body?.fromNumber);

        if (!/^AC[a-f0-9]{32}$/i.test(accountSid)) {
          return res.status(400).json({
            ok: false,
            error: 'Enter a valid Twilio Account SID (starts with AC...).',
          });
        }
        if (!authToken || authToken.length < 16) {
          return res.status(400).json({
            ok: false,
            error: 'Enter a valid Twilio Auth Token.',
          });
        }
        if (!isValidE164(fromNumber)) {
          return res.status(400).json({
            ok: false,
            error: 'Enter your Twilio caller phone number in E.164 format (e.g. +14155550100).',
          });
        }

        // Live validation against Twilio Accounts API
        const basic = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
        const twRes = await fetch(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}.json`,
          { headers: { Authorization: `Basic ${basic}` } }
        );
        const twData = (await twRes.json().catch(() => ({}))) as any;
        if (!twRes.ok) {
          return res.status(400).json({
            ok: false,
            error:
              twData?.message ||
              `Twilio rejected these credentials (HTTP ${twRes.status}).`,
          });
        }

        setTenantSecretPlain(tenant.tenantId, 'TWILIO_ACCOUNT_SID', accountSid);
        setTenantSecretPlain(tenant.tenantId, 'TWILIO_AUTH_TOKEN', authToken);
        setTenantSecretPlain(tenant.tenantId, 'TWILIO_FROM_NUMBER', fromNumber);

        return res.json({
          ok: true,
          telephony: getTelephonyStatus(tenant.tenantId),
          accountName: twData?.friendly_name || accountSid,
        });
      }

      // Telnyx Call Control v2
      const apiKey = sanitizeText(req.body?.apiKey, 160);
      const connectionId = sanitizeText(req.body?.connectionId, 80);
      const fromNumber = normalizePhone(req.body?.fromNumber);

      if (!apiKey || apiKey.length < 16) {
        return res.status(400).json({
          ok: false,
          error: 'Enter a valid Telnyx V2 API Key.',
        });
      }
      if (!connectionId) {
        return res.status(400).json({
          ok: false,
          error: 'Enter your Telnyx Call Control App / Connection ID.',
        });
      }
      if (!isValidE164(fromNumber)) {
        return res.status(400).json({
          ok: false,
          error: 'Enter your Telnyx caller phone number in E.164 format (e.g. +14155550100).',
        });
      }

      const telRes = await fetch('https://api.telnyx.com/v2/balance', {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const telData = (await telRes.json().catch(() => ({}))) as any;
      if (!telRes.ok) {
        return res.status(400).json({
          ok: false,
          error:
            telData?.errors?.[0]?.detail ||
            `Telnyx rejected this API key (HTTP ${telRes.status}).`,
        });
      }

      setTenantSecretPlain(tenant.tenantId, 'TELNYX_API_KEY', apiKey);
      setTenantSecretPlain(tenant.tenantId, 'TELNYX_CONNECTION_ID', connectionId);
      setTenantSecretPlain(tenant.tenantId, 'TELNYX_FROM_NUMBER', fromNumber);

      return res.json({
        ok: true,
        telephony: getTelephonyStatus(tenant.tenantId),
        balance: telData?.data?.balance || '0.00',
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not validate phone line credentials.',
      });
    }
  });

  app.post('/api/voice-qualifier/telephony/disconnect', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const provider = req.body?.provider === 'telnyx' ? 'telnyx' : 'twilio';
    if (provider === 'twilio') {
      setTenantSecretPlain(tenant.tenantId, 'TWILIO_ACCOUNT_SID', '');
      setTenantSecretPlain(tenant.tenantId, 'TWILIO_AUTH_TOKEN', '');
      setTenantSecretPlain(tenant.tenantId, 'TWILIO_FROM_NUMBER', '');
    } else {
      setTenantSecretPlain(tenant.tenantId, 'TELNYX_API_KEY', '');
      setTenantSecretPlain(tenant.tenantId, 'TELNYX_CONNECTION_ID', '');
      setTenantSecretPlain(tenant.tenantId, 'TELNYX_FROM_NUMBER', '');
    }
    return res.json({ ok: true, telephony: getTelephonyStatus(tenant.tenantId) });
  });

  // 4. Start AI Qualification & Negotiation Call (Browser Interactive OR Live PSTN Dial)
  app.post('/api/voice-qualifier/start-call', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const playbook = getPlaybook(tenant.tenantId);

      const lead = req.body?.lead || {};
      const property = req.body?.property || {};
      const requestedMode = req.body?.mode === 'pstn' ? 'pstn' : 'browser';

      if (requestedMode === 'pstn') {
        const result = await triggerAutonomousOutboundCall({
          tenantId: tenant.tenantId,
          baseUrl: resolveAppBaseUrl(req),
          lead,
          property,
          triggerSource: 'Manual Live PSTN Dial',
          preferredProvider:
            req.body?.provider === 'telnyx'
              ? 'telnyx'
              : req.body?.provider === 'twilio'
              ? 'twilio'
              : undefined,
        });
        if (!result.ok || !result.call) {
          return res.status(400).json({
            ok: false,
            error: result.error || 'Could not place outbound call.',
          });
        }
        return res.json({ ok: true, call: result.call });
      }

      const leadName = sanitizeText(lead.name, 120) || 'Prospective Buyer';
      const firstName = leadName.split(/\s+/)[0] || leadName;
      const leadPhone = normalizePhone(lead.phone);
      const propertyTitle =
        sanitizeText(property.title || lead.propertyInterest, 160) ||
        'our featured listing';
      const listPrice = parsePriceNumber(property.price || property.priceFormatted);
      const openingLine = `Hi ${firstName}, this is ${playbook.agentPersonaName} calling from Estate Flow Ai regarding ${propertyTitle}. I wanted to quickly confirm your buying timeline and financing readiness—are you looking to purchase within the next 30 to 60 days, and will this be cash or pre-approved financing?`;

      const callId = `vcall_${crypto.randomBytes(5).toString('hex')}`;
      const nowIso = new Date().toISOString();

      const record: VoiceCallRecord = {
        id: callId,
        leadId: sanitizeText(lead.id, 80) || `lead_${crypto.randomBytes(4).toString('hex')}`,
        leadName,
        leadPhone: leadPhone || sanitizeText(lead.phone, 40) || 'Browser Audio',
        propertyTitle,
        listPrice,
        callMode: 'Browser Voice Call',
        status: 'Active',
        triggerSource: 'Browser Call Room',
        transcript: [
          {
            id: `turn_${crypto.randomBytes(3).toString('hex')}`,
            speaker: 'AI Negotiator',
            text: openingLine,
            timestamp: nowIso,
          },
        ],
        extraction: {
          verifiedBudget: sanitizeText(lead.budget, 60) || 'Pending confirmation',
          targetOfferPrice:
            listPrice > 0 ? `$${listPrice.toLocaleString()}` : 'List Price',
          discountPctRequested: 0,
          withinFloorGuardrail: true,
          financingStatus: 'Unverified',
          timeline: sanitizeText(lead.timeline, 60) || 'Probing...',
          decisionMaker: true,
          motivation: 'Initial outreach started',
          objections: [],
          concessionsProposed: 'None yet',
          buyerIntentScore: Number(lead.qualificationScore) || 65,
          verdict: 'Warm Nurture',
          recommendedNextStep:
            'Confirm pre-approval or cash funds and establish target price.',
          dealSummary: `Outbound qualification call opened with ${leadName} regarding ${propertyTitle}.`,
        },
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      upsertCallRecord(tenant.tenantId, record);

      return res.json({
        ok: true,
        call: record,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not start AI qualification call.',
      });
    }
  });

  // 5. Process Live Conversational Turn (Qualification + Floor-Protected Negotiation)
  app.post('/api/voice-qualifier/turn', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const playbook = getPlaybook(tenant.tenantId);

      const callId = sanitizeText(req.body?.callId, 60);
      const leadUtterance = sanitizeText(req.body?.leadUtterance, 1200);
      const lead = req.body?.lead || {};
      const property = req.body?.property || {};

      if (!callId || !leadUtterance) {
        return res.status(400).json({
          ok: false,
          error: 'Both callId and the buyer utterance are required.',
        });
      }

      const calls = getCallRecords(tenant.tenantId);
      const existing = calls.find((c) => c.id === callId);
      if (!existing) {
        return res.status(404).json({
          ok: false,
          error: 'Call session not found.',
        });
      }

      const nowIso = new Date().toISOString();
      const leadTurn: VoiceCallTranscriptTurn = {
        id: `turn_${crypto.randomBytes(3).toString('hex')}`,
        speaker: 'Lead',
        text: leadUtterance,
        timestamp: nowIso,
      };
      const updatedTranscript = [...existing.transcript, leadTurn];

      const systemInstruction = buildNegotiationSystemInstruction({
        playbook,
        lead: { ...lead, name: existing.leadName },
        property: {
          ...property,
          title: existing.propertyTitle,
          price: existing.listPrice || property.price,
        },
      });

      const userPrompt = `Lead Profile:
Name: ${existing.leadName}
Known Budget: ${lead.budget || existing.extraction.verifiedBudget}
Source: ${lead.source || 'CRM'}
Notes: ${lead.notes || 'None'}

Call Transcript So Far:
${updatedTranscript.map((t) => `${t.speaker}: ${t.text}`).join('\n')}

Latest Buyer Statement:
"${leadUtterance}"

Respond as ${playbook.agentPersonaName} in spokenReply, probe any unverified Real-Buyer pillars, counter politely if the offer breaches the floor, and output the complete updated structured extraction.`;

      const { data, usedModelLabel } = await runStructuredVoiceTurn({
        tenantId: tenant.tenantId,
        deps,
        headers: req.headers as Record<string, any>,
        systemInstruction,
        userPrompt,
        schema: buildVoiceTurnSchema(),
      });

      const spokenReply =
        sanitizeText(data?.spokenReply, 600) ||
        'Thank you for sharing that. Are you working with a pre-approval letter or planning a cash purchase so we can structure the right viewing or offer terms?';

      const aiTurn: VoiceCallTranscriptTurn = {
        id: `turn_${crypto.randomBytes(3).toString('hex')}`,
        speaker: 'AI Negotiator',
        text: spokenReply,
        timestamp: new Date().toISOString(),
      };

      const extraction = sanitizeExtraction(
        data,
        existing.listPrice,
        playbook
      );

      const updatedRecord: VoiceCallRecord = {
        ...existing,
        transcript: [...updatedTranscript, aiTurn],
        extraction,
        updatedAt: new Date().toISOString(),
      };

      upsertCallRecord(tenant.tenantId, updatedRecord);

      return res.json({
        ok: true,
        call: updatedRecord,
        usedAiModel: usedModelLabel,
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: err?.message || 'AI negotiation turn failed.',
      });
    }
  });

  // 6. Finalize Call & Sync Verdict Back Into Tenant Workspace
  app.post('/api/voice-qualifier/finalize', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const callId = sanitizeText(req.body?.callId, 60);
    const calls = getCallRecords(tenant.tenantId);
    const existing = calls.find((c) => c.id === callId);
    if (!existing) {
      return res.status(404).json({ ok: false, error: 'Call record not found.' });
    }

    const updated: VoiceCallRecord = {
      ...existing,
      status: 'Completed',
      updatedAt: new Date().toISOString(),
    };
    upsertCallRecord(tenant.tenantId, updated);
    syncCallResultToWorkspace(tenant.tenantId, updated);

    return res.json({ ok: true, call: updated });
  });

  // 7. Auto-Pilot Batch AI Qualification & Negotiation Simulation / Scoring
  app.post('/api/voice-qualifier/autopilot-run', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const playbook = getPlaybook(tenant.tenantId);
      const lead = req.body?.lead;
      const property = req.body?.property || {};

      if (!lead || !lead.name) {
        return res.status(400).json({
          ok: false,
          error: 'Lead data is required for Auto-Pilot qualification.',
        });
      }

      const listPrice = parsePriceNumber(property.price || property.priceFormatted);
      const floorPrice =
        listPrice > 0
          ? Math.round(listPrice * (1 - playbook.maxDiscountPct / 100))
          : 0;

      const systemInstruction = `You are ${playbook.agentPersonaName}, an AI Real Estate Buyer Qualification & Negotiation Engine running an automated call simulation & qualification audit on an inbound lead.
Generate a realistic 4-turn phone call dialogue between "AI Negotiator" and "Lead" consistent with this lead's actual CRM budget, timeline, source, and notes, strictly applying the brokerage's negotiation floor (${floorPrice > 0 ? `$${floorPrice.toLocaleString()}` : `${playbook.maxDiscountPct}% max discount`}, max closing credit $${playbook.maxClosingCredit.toLocaleString()}, pre-approval required: ${playbook.requirePreApproval ? 'Yes' : 'No'}).
Classify the lead honestly into one of: "Verified Real Buyer", "Negotiating Offer", "Warm Nurture", or "Window Shopper".
Return ONLY valid JSON.`;

      const userPrompt = `Lead to Qualify & Negotiate:
Name: ${lead.name}
Phone: ${lead.phone || 'Not provided'}
Source: ${lead.source || 'CRM'}
Stated Budget: ${lead.budget || 'Unknown'}
Timeline: ${lead.timeline || 'Unknown'}
Property Interest: ${lead.propertyInterest || property.title || 'General'}
Current Score: ${lead.qualificationScore || 70}
Notes: ${lead.notes || 'None'}

Target Listing: ${property.title || lead.propertyInterest || 'Featured Listing'} (${property.neighborhood || 'Prime'})
List Price: ${listPrice > 0 ? `$${listPrice.toLocaleString()}` : property.priceFormatted || 'Market Price'}`;

      const schema = {
        type: 'object',
        properties: {
          turns: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                speaker: { type: 'string', enum: ['AI Negotiator', 'Lead'] },
                text: { type: 'string' },
              },
              required: ['speaker', 'text'],
            },
          },
          extraction: {
            type: 'object',
            properties: {
              verifiedBudget: { type: 'string' },
              targetOfferPrice: { type: 'string' },
              discountPctRequested: { type: 'number' },
              withinFloorGuardrail: { type: 'boolean' },
              financingStatus: {
                type: 'string',
                enum: ['Cash Buyer', 'Pre-Approved', 'Mortgage Needed', 'Unverified'],
              },
              timeline: { type: 'string' },
              decisionMaker: { type: 'boolean' },
              motivation: { type: 'string' },
              objections: { type: 'array', items: { type: 'string' } },
              concessionsProposed: { type: 'string' },
              buyerIntentScore: {
                type: 'integer',
                description:
                  'Buyer intent score on a 0 to 100 integer scale (80-99 for Verified Real Buyer or serious Negotiating Offer, 45-79 for Warm Nurture, 10-39 for Window Shopper).',
              },
              verdict: {
                type: 'string',
                enum: [
                  'Verified Real Buyer',
                  'Negotiating Offer',
                  'Warm Nurture',
                  'Window Shopper',
                ],
              },
              recommendedNextStep: { type: 'string' },
              dealSummary: { type: 'string' },
            },
            required: [
              'verifiedBudget',
              'targetOfferPrice',
              'discountPctRequested',
              'withinFloorGuardrail',
              'financingStatus',
              'timeline',
              'decisionMaker',
              'motivation',
              'objections',
              'concessionsProposed',
              'buyerIntentScore',
              'verdict',
              'recommendedNextStep',
              'dealSummary',
            ],
          },
        },
        required: ['turns', 'extraction'],
      };

      const { data, usedModelLabel } = await runStructuredVoiceTurn({
        tenantId: tenant.tenantId,
        deps,
        headers: req.headers as Record<string, any>,
        systemInstruction,
        userPrompt,
        schema,
      });

      const nowIso = new Date().toISOString();
      const turnsRaw = Array.isArray(data?.turns) ? data.turns : [];
      const transcript: VoiceCallTranscriptTurn[] = turnsRaw
        .slice(0, 8)
        .map((t: any, idx: number) => ({
          id: `turn_${idx}_${crypto.randomBytes(2).toString('hex')}`,
          speaker: t?.speaker === 'Lead' ? 'Lead' : 'AI Negotiator',
          text: sanitizeText(t?.text, 500),
          timestamp: nowIso,
        }))
        .filter((t: VoiceCallTranscriptTurn) => Boolean(t.text));

      const extraction = sanitizeExtraction(
        data?.extraction || {},
        listPrice,
        playbook
      );

      const record: VoiceCallRecord = {
        id: `vcall_${crypto.randomBytes(5).toString('hex')}`,
        leadId: sanitizeText(lead.id, 80) || `lead_${crypto.randomBytes(4).toString('hex')}`,
        leadName: sanitizeText(lead.name, 120),
        leadPhone: sanitizeText(lead.phone, 40) || 'Auto-Pilot',
        propertyTitle:
          sanitizeText(property.title || lead.propertyInterest, 160) ||
          'Featured Listing',
        listPrice,
        callMode: 'Auto-Pilot Qualification',
        status: 'Completed',
        transcript,
        extraction,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      upsertCallRecord(tenant.tenantId, record);

      return res.json({
        ok: true,
        call: record,
        usedAiModel: usedModelLabel,
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: err?.message || 'Auto-Pilot qualification failed.',
      });
    }
  });

  // 8. Natural Voice Audio Synthesis via Gemini TTS (gemini-3.8-flash-lite-tts on v1beta)
  app.post('/api/voice-qualifier/tts', async (req: Request, res: Response) => {
    try {
      const text = sanitizeText(req.body?.text, 700);
      if (!text) {
        return res.status(400).json({ ok: false, error: 'Text is required.' });
      }
      if (!audioAi) {
        return res.status(503).json({
          ok: false,
          error: 'Server Gemini TTS not active; using browser speech synthesis.',
        });
      }

      const voice =
        req.body?.voice === 'Puck' ||
        req.body?.voice === 'Charon' ||
        req.body?.voice === 'Fenrir' ||
        req.body?.voice === 'Zephyr'
          ? req.body.voice
          : 'Kore';

      const interaction = await audioAi.interactions.create({
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text,
            annotations: [
              {
                type: 'speech_metadata',
                style: 'Warm, confident senior luxury real estate advisor on a phone call',
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [{ language: 'en-US', voice }],
        },
        store: false,
      });

      const audio = interaction.output_audio;
      if (!audio?.data) {
        return res.status(502).json({
          ok: false,
          error: 'TTS audio output was empty.',
        });
      }

      return res.json({
        ok: true,
        mimeType: audio.mime_type || 'audio/wav',
        audioBase64: audio.data,
      });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: err?.message || 'Gemini TTS synthesis failed.',
      });
    }
  });

  // 9. Twilio Programmable Voice Live TwiML Webhook (autonomous multi-turn PSTN negotiation)
  app.post(
    '/api/voice-qualifier/twilio-twiml',
    express.urlencoded({ extended: false }),
    async (req: Request, res: Response) => {
      const callId = sanitizeText(req.query?.callId, 60);
      const hintTenant = sanitizeText(req.query?.tenantId, 64);
      const token = sanitizeText(req.query?.token, 64);
      const speechResult = sanitizeText(req.body?.SpeechResult, 1000);
      const session = resolvePstnSession(callId, hintTenant);

      res.type('text/xml');

      if (!session || !timingSafeEqualStr(session.webhookToken, token)) {
        return res.send(
          `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="alice">Thank you for calling Estate Flow Ai. Goodbye.</Say><Hangup/></Response>`
        );
      }

      const calls = getCallRecords(session.tenantId);
      const record = calls.find((c) => c.id === callId);
      if (!record) {
        return res.send(
          `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`
        );
      }

      const baseUrl = resolveAppBaseUrl(req);
      const actionUrl = `${baseUrl}/api/voice-qualifier/twilio-twiml?callId=${encodeURIComponent(
        callId
      )}&tenantId=${encodeURIComponent(session.tenantId)}&token=${encodeURIComponent(
        token
      )}`;

      if (!speechResult) {
        const opening =
          record.transcript[0]?.text ||
          `Hello ${record.leadName}, calling from Estate Flow Ai about ${record.propertyTitle}.`;
        upsertCallRecord(session.tenantId, {
          ...record,
          status: 'Active',
          updatedAt: new Date().toISOString(),
        });
        return res.send(
          `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="speech" speechTimeout="auto" action="${escapeXml(
            actionUrl
          )}" method="POST"><Say voice="Polly.Matthew">${escapeXml(
            opening
          )}</Say></Gather><Say voice="Polly.Matthew">Feel free to reply whenever you are ready, or we will follow up by text. Have a great day.</Say><Hangup/></Response>`
        );
      }

      try {
        const playbook = getPlaybook(session.tenantId);
        const leadTurn: VoiceCallTranscriptTurn = {
          id: `turn_${crypto.randomBytes(3).toString('hex')}`,
          speaker: 'Lead',
          text: speechResult,
          timestamp: new Date().toISOString(),
        };
        const updatedTranscript = [...record.transcript, leadTurn];
        const { data } = await runStructuredVoiceTurn({
          tenantId: session.tenantId,
          deps,
          systemInstruction: buildNegotiationSystemInstruction({
            playbook,
            lead: { name: record.leadName },
            property: session.propertyContext || {
              title: record.propertyTitle,
              price: record.listPrice,
            },
          }),
          userPrompt: `Call Transcript:\n${updatedTranscript
            .map((t) => `${t.speaker}: ${t.text}`)
            .join('\n')}\nBuyer Just Said: "${speechResult}"`,
          schema: buildVoiceTurnSchema(),
        });

        const replyText =
          sanitizeText(data?.spokenReply, 500) ||
          'Got it, thank you. Are you pre-approved or purchasing with cash?';

        const aiTurn: VoiceCallTranscriptTurn = {
          id: `turn_${crypto.randomBytes(3).toString('hex')}`,
          speaker: 'AI Negotiator',
          text: replyText,
          timestamp: new Date().toISOString(),
        };

        const extraction = sanitizeExtraction(data, record.listPrice, playbook);
        const maxTurns = (playbook.maxCallTurns || 8) * 2;
        const fullTranscript = [...updatedTranscript, aiTurn];
        const shouldWrapUp = fullTranscript.length >= maxTurns;

        const nextRecord: VoiceCallRecord = {
          ...record,
          status: shouldWrapUp ? 'Completed' : 'Active',
          transcript: fullTranscript,
          extraction,
          updatedAt: new Date().toISOString(),
        };
        upsertCallRecord(session.tenantId, nextRecord);
        if (shouldWrapUp) {
          syncCallResultToWorkspace(session.tenantId, nextRecord);
          removePstnSession(callId, session.tenantId);
          return res.send(
            `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Matthew">${escapeXml(
              replyText
            )} Our senior advisor will send over your summary right away. Thank you and goodbye.</Say><Hangup/></Response>`
          );
        }

        return res.send(
          `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="speech" speechTimeout="auto" action="${escapeXml(
            actionUrl
          )}" method="POST"><Say voice="Polly.Matthew">${escapeXml(
            replyText
          )}</Say></Gather><Say voice="Polly.Matthew">Thank you for your time today. We will follow up with next steps shortly.</Say><Hangup/></Response>`
        );
      } catch {
        return res.send(
          `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Matthew">Thank you for your time today. Our senior agent will follow up with full property details shortly.</Say><Hangup/></Response>`
        );
      }
    }
  );

  // 9b. Twilio Call Status Webhook (updates Dialing -> Active -> Completed / Failed + syncs CRM)
  app.post(
    '/api/voice-qualifier/twilio-status',
    express.urlencoded({ extended: false }),
    (req: Request, res: Response) => {
      const callId = sanitizeText(req.query?.callId, 60);
      const hintTenant = sanitizeText(req.query?.tenantId, 64);
      const token = sanitizeText(req.query?.token, 64);
      const callStatus = String(req.body?.CallStatus || '').toLowerCase();

      res.sendStatus(200);

      const session = resolvePstnSession(callId, hintTenant);
      if (!session || !timingSafeEqualStr(session.webhookToken, token)) return;

      const calls = getCallRecords(session.tenantId);
      const record = calls.find((c) => c.id === callId);
      if (!record) return;

      if (callStatus === 'in-progress' || callStatus === 'answered') {
        upsertCallRecord(session.tenantId, {
          ...record,
          status: 'Active',
          updatedAt: new Date().toISOString(),
        });
      } else if (callStatus === 'completed') {
        const finalized: VoiceCallRecord = {
          ...record,
          status: 'Completed',
          updatedAt: new Date().toISOString(),
        };
        upsertCallRecord(session.tenantId, finalized);
        syncCallResultToWorkspace(session.tenantId, finalized);
        removePstnSession(callId, session.tenantId);
      } else if (
        callStatus === 'busy' ||
        callStatus === 'no-answer' ||
        callStatus === 'failed' ||
        callStatus === 'canceled'
      ) {
        const failed: VoiceCallRecord = {
          ...record,
          status: 'Failed',
          extraction: {
            ...record.extraction,
            recommendedNextStep: `Phone call ended with Twilio status: ${callStatus}. Retry or follow up via WhatsApp/SMS.`,
          },
          updatedAt: new Date().toISOString(),
        };
        upsertCallRecord(session.tenantId, failed);
        syncCallResultToWorkspace(session.tenantId, failed);
        removePstnSession(callId, session.tenantId);
      }
    }
  );

  // 10. Telnyx Call Control v2 Webhook (full autonomous 2-way transcription + speech negotiation loop)
  app.post('/api/voice-qualifier/telnyx-webhook', async (req: Request, res: Response) => {
    const callId = sanitizeText(req.query?.callId, 60);
    const hintTenant = sanitizeText(req.query?.tenantId, 64);
    const token = sanitizeText(req.query?.token, 64);
    const session = resolvePstnSession(callId, hintTenant);
    res.json({ ok: true });

    if (!session || !timingSafeEqualStr(session.webhookToken, token)) return;
    const eventType = String(req.body?.data?.event_type || '');
    const payload = req.body?.data?.payload || {};
    const callControlId = String(payload?.call_control_id || '');
    const apiKey =
      getTenantSecretPlain(session.tenantId, 'TELNYX_API_KEY') ||
      String(process.env.TELNYX_API_KEY || '').trim();

    if (!callControlId || !apiKey) return;
    const calls = getCallRecords(session.tenantId);
    const record = calls.find((c) => c.id === callId);
    if (!record) return;

    const telnyxSpeak = async (text: string) => {
      await fetch(
        `https://api.telnyx.com/v2/calls/${encodeURIComponent(
          callControlId
        )}/actions/speak`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            payload: text,
            voice: 'female',
            language: 'en-US',
          }),
        }
      ).catch(() => {});
    };

    if (eventType === 'call.answered') {
      // Start live inbound speech transcription so buyer speech triggers call.transcription turns
      const transRes = await fetch(
        `https://api.telnyx.com/v2/calls/${encodeURIComponent(
          callControlId
        )}/actions/transcription_start`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            transcription_engine: 'Deepgram',
            transcription_tracks: 'inbound',
            language: 'en',
            transcription_engine_config: {
              interim_results: false,
              transcription_model: 'deepgram/nova-3',
            },
          }),
        }
      ).catch(() => null);

      if (!transRes || !transRes.ok) {
        await fetch(
          `https://api.telnyx.com/v2/calls/${encodeURIComponent(
            callControlId
          )}/actions/transcription_start`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              transcription_engine: 'Google',
              transcription_tracks: 'inbound',
              language: 'en',
            }),
          }
        ).catch(() => {});
      }

      const opening = record.transcript[0]?.text || 'Hello from Estate Flow Ai.';
      await telnyxSpeak(opening);
      upsertCallRecord(session.tenantId, {
        ...record,
        status: 'Active',
        updatedAt: new Date().toISOString(),
      });
    } else if (eventType === 'call.transcription') {
      const tData = payload?.transcription_data || {};
      const transcriptText = sanitizeText(tData?.transcript, 1000);
      if (tData?.is_final !== true || !transcriptText || transcriptText.length < 2) {
        return;
      }
      if (processingTelnyxTurns.has(callId)) return;
      processingTelnyxTurns.add(callId);

      try {
        const latestCalls = getCallRecords(session.tenantId);
        const currentRecord = latestCalls.find((c) => c.id === callId) || record;
        const playbook = getPlaybook(session.tenantId);

        const leadTurn: VoiceCallTranscriptTurn = {
          id: `turn_${crypto.randomBytes(3).toString('hex')}`,
          speaker: 'Lead',
          text: transcriptText,
          timestamp: new Date().toISOString(),
        };
        const updatedTranscript = [...currentRecord.transcript, leadTurn];

        const { data } = await runStructuredVoiceTurn({
          tenantId: session.tenantId,
          deps,
          systemInstruction: buildNegotiationSystemInstruction({
            playbook,
            lead: { name: currentRecord.leadName },
            property: session.propertyContext || {
              title: currentRecord.propertyTitle,
              price: currentRecord.listPrice,
            },
          }),
          userPrompt: `Call Transcript:\n${updatedTranscript
            .map((t) => `${t.speaker}: ${t.text}`)
            .join('\n')}\nBuyer Just Said: "${transcriptText}"`,
          schema: buildVoiceTurnSchema(),
        });

        const replyText =
          sanitizeText(data?.spokenReply, 500) ||
          'Thank you for sharing that. Are you working with pre-approved financing or planning a cash purchase?';

        const aiTurn: VoiceCallTranscriptTurn = {
          id: `turn_${crypto.randomBytes(3).toString('hex')}`,
          speaker: 'AI Negotiator',
          text: replyText,
          timestamp: new Date().toISOString(),
        };

        const extraction = sanitizeExtraction(
          data,
          currentRecord.listPrice,
          playbook
        );
        const fullTranscript = [...updatedTranscript, aiTurn];
        const maxTurns = (playbook.maxCallTurns || 8) * 2;
        const shouldWrapUp = fullTranscript.length >= maxTurns;

        const nextRecord: VoiceCallRecord = {
          ...currentRecord,
          status: shouldWrapUp ? 'Completed' : 'Active',
          transcript: fullTranscript,
          extraction,
          updatedAt: new Date().toISOString(),
        };
        upsertCallRecord(session.tenantId, nextRecord);

        await telnyxSpeak(
          shouldWrapUp
            ? `${replyText} Thank you for your time today—our senior advisor will follow up shortly.`
            : replyText
        );

        if (shouldWrapUp) {
          syncCallResultToWorkspace(session.tenantId, nextRecord);
          await fetch(
            `https://api.telnyx.com/v2/calls/${encodeURIComponent(
              callControlId
            )}/actions/hangup`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({}),
            }
          ).catch(() => {});
          removePstnSession(callId, session.tenantId);
        }
      } catch {
        // swallow transient turn errors without breaking active call stream
      } finally {
        processingTelnyxTurns.delete(callId);
      }
    } else if (eventType === 'call.hangup') {
      const latestCalls = getCallRecords(session.tenantId);
      const currentRecord = latestCalls.find((c) => c.id === callId) || record;
      const completed: VoiceCallRecord = {
        ...currentRecord,
        status: 'Completed',
        updatedAt: new Date().toISOString(),
      };
      upsertCallRecord(session.tenantId, completed);
      syncCallResultToWorkspace(session.tenantId, completed);
      processingTelnyxTurns.delete(callId);
      removePstnSession(callId, session.tenantId);
    }
  });
}
