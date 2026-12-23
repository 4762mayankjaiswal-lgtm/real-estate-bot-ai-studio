import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import { GoogleGenAI, Type } from '@google/genai';
import {
  resolveRequestTenant,
  deriveTenantIdFromLicense,
  signTenantSession,
  verifyTenantSessionToken,
  signPendingAuthToken,
  verifyPendingAuthToken,
  setTenantSessionCookie,
  clearTenantSessionCookie,
  loadTenantVault,
  saveTenantVault,
  encryptForTenant,
  decryptForTenant,
  getTenantSecretPlain,
  loadTenantWorkspace,
  saveTenantWorkspace,
  appendLeadToTenantWorkspace,
  loadTenantAccounts,
  upsertTenantAccount,
  hashPassword,
  verifyPassword,
  getTenantIsolationSummary,
  FULL_CLIENT_PERMISSIONS,
  normalizeClientPermissions,
  type ClientPermissions,
} from './server/tenantStore.ts';
import { sendUniversalEmailMessage } from './server/universalEmailService.ts';
import {
  getN8nEngineDashboardData,
  syncPrebuiltWorkflowsToN8n,
  dispatchThroughPrivateN8n,
  readVpsBundleFiles,
  getAdminN8nPluginConfig,
  saveAdminN8nPluginConfig,
} from './server/n8nPrebuiltEngine.ts';
import { registerMetaOAuthAndWebhookRoutes } from './server/metaOAuthRouter.ts';
import { registerZorchaInstagramRoutes } from './server/zorchaRouter.ts';
import {
  registerLeadIntakeAndWhatsAppRoutes,
  ensureAllPairedWhatsAppSessionsAtBoot,
} from './server/leadIntakeWhatsappRouter.ts';
import {
  getWhatsAppQrState,
  sendWhatsAppQrMessage,
  sendWhatsAppQrMediaMessages,
} from './server/whatsappQrService.ts';
import {
  collectMediaForProperties,
  ensureReplyIncludesPropertyDetails,
  isPropertyInquiryMessage,
  matchPropertiesWithFullDetails,
  selectPropertiesForInquiry,
} from './server/propertyDetailsHelper.ts';
import { registerInstagramChannelRoutes } from './server/instagramChannelRouter.ts';
import { registerFacebookChannelRoutes } from './server/facebookChannelRouter.ts';
import {
  registerAutopilotRoutes,
  startAutopilotDaemon,
  syncTenantAutopilot,
} from './server/autopilotEngine.ts';
import {
  registerVoiceNegotiationRoutes,
  triggerAutonomousOutboundCall,
} from './server/voiceNegotiationRouter.ts';
import { registerPublicLegalPages } from './server/publicLegalPagesRouter.ts';
import {
  registerNangoRoutes,
  getNangoSecretKey,
  getTenantNangoEmailConnection,
  sendEmailViaNangoProxy,
} from './server/nangoRouter.ts';
import {
  getOrCreateNangoMcpContext,
  executeNangoMcpToolCall,
  type NangoMcpToolSummary,
} from './server/nangoAgentEngine.ts';
import {
  getResolvedAppUrl,
  isAllowedRequestOrigin,
} from './server/oauthHelpers.ts';
import {
  getServerSupabaseClient,
  getSupabaseConfig,
  verifySupabaseConnection,
} from './server/supabaseService.ts';

const PORT = Number(process.env.PORT) || 3000;
const VAULT_DIR = path.join(process.cwd(), '.vault');
const VAULT_FILE = path.join(VAULT_DIR, 'client-byok-vault-v8.enc.json');
const VAULT_SECRET =
  process.env.VAULT_ENCRYPTION_SECRET || 'atelier-estate-default-32byte-key!';

export type SupportedLlmProvider =
  | 'openai'
  | 'anthropic'
  | 'xai'
  | 'groq'
  | 'deepseek'
  | 'glm'
  | 'gemini'
  | 'nvidia'
  | 'custom';

function getCipherKey(): Buffer {
  return crypto.createHash('sha256').update(VAULT_SECRET).digest();
}

function encryptText(plainText: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getCipherKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(plainText, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptText(cipherPayload: string): string {
  const [ivHex, tagHex, dataHex] = cipherPayload.split(':');
  if (!ivHex || !tagHex || !dataHex) return '';
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    getCipherKey(),
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export interface StoredAccountRecord {
  id: string;
  label: string;
  accountHandle: string;
  webhookUrl?: string;
  isPrimary: boolean;
  verifiedDetail: string;
  createdAt: string;
  authType?: 'oauth' | 'smtp' | 'api_key' | 'webhook';
  encryptedSecrets?: Record<string, string>;
}

interface StoredVault {
  updatedAt: string;
  llmProvider: SupportedLlmProvider;
  llmModel: string;
  llmBaseUrl: string;
  secrets: Record<string, string>;
  configs: Record<
    string,
    {
      accountHandle?: string;
      webhookUrl?: string;
      verified?: boolean;
      verifiedDetail?: string;
      updatedAt: string;
      accounts?: StoredAccountRecord[];
    }
  >;
}

interface InboundWebsiteLeadRecord {
  id: string;
  name: string;
  email: string;
  phone: string;
  source: string;
  budget: string;
  timeline: string;
  propertyInterest: string;
  qualificationScore: number;
  status: 'AI Qualified';
  assignedEmployeeId: string;
  notes: string;
  websiteDomain: string;
  receivedAtIso: string;
}

const inboundWebsiteLeads: InboundWebsiteLeadRecord[] = [];

interface WebhookDiagnosticLogEntry {
  id: string;
  timestampIso: string;
  direction: 'INBOUND' | 'OUTBOUND' | 'VERIFY_PING';
  channelId: string;
  endpointPath: string;
  httpStatus: number;
  status: 'SUCCESS' | 'PAYLOAD_ERROR' | 'AUTH_ERROR' | 'NETWORK_ERROR';
  summary: string;
  errorReason?: string;
  payloadPreview: string;
  receivedKeys?: string[];
  expectedKeys?: string[];
}

interface ChannelWebhookHealthStat {
  channelId: string;
  lastInboundAtIso: string | null;
  lastOutboundAtIso: string | null;
  lastErrorAtIso: string | null;
  lastErrorDetail: string | null;
  inboundCount: number;
  outboundCount: number;
  errorCount: number;
}

const WEBHOOK_TRACKED_CHANNELS = [
  'website_leads',
  'whatsapp',
  'instagram',
  'facebook',
  'telnyx',
] as const;

const webhookHealthState: {
  lastReceivedAtIso: string | null;
  lastErrorAtIso: string | null;
  totalInboundReceived: number;
  totalInboundRejected: number;
  totalOutboundDispatched: number;
  totalOutboundFailed: number;
  channelStats: Record<string, ChannelWebhookHealthStat>;
  recentLogs: WebhookDiagnosticLogEntry[];
} = {
  lastReceivedAtIso: null,
  lastErrorAtIso: null,
  totalInboundReceived: 0,
  totalInboundRejected: 0,
  totalOutboundDispatched: 0,
  totalOutboundFailed: 0,
  channelStats: WEBHOOK_TRACKED_CHANNELS.reduce((acc, ch) => {
    acc[ch] = {
      channelId: ch,
      lastInboundAtIso: null,
      lastOutboundAtIso: null,
      lastErrorAtIso: null,
      lastErrorDetail: null,
      inboundCount: 0,
      outboundCount: 0,
      errorCount: 0,
    };
    return acc;
  }, {} as Record<string, ChannelWebhookHealthStat>),
  recentLogs: [],
};

function recordWebhookDiagnosticEvent(params: {
  direction: 'INBOUND' | 'OUTBOUND' | 'VERIFY_PING';
  channelId: string;
  endpointPath: string;
  httpStatus: number;
  status: 'SUCCESS' | 'PAYLOAD_ERROR' | 'AUTH_ERROR' | 'NETWORK_ERROR';
  summary: string;
  errorReason?: string;
  rawPayload?: any;
  receivedKeys?: string[];
  expectedKeys?: string[];
}) {
  const nowIso = new Date().toISOString();
  const chKey = WEBHOOK_TRACKED_CHANNELS.includes(params.channelId as any)
    ? params.channelId
    : 'website_leads';

  if (!webhookHealthState.channelStats[chKey]) {
    webhookHealthState.channelStats[chKey] = {
      channelId: chKey,
      lastInboundAtIso: null,
      lastOutboundAtIso: null,
      lastErrorAtIso: null,
      lastErrorDetail: null,
      inboundCount: 0,
      outboundCount: 0,
      errorCount: 0,
    };
  }

  const chStat = webhookHealthState.channelStats[chKey];

  if (params.direction === 'INBOUND') {
    if (params.status === 'SUCCESS') {
      webhookHealthState.lastReceivedAtIso = nowIso;
      webhookHealthState.totalInboundReceived += 1;
      chStat.lastInboundAtIso = nowIso;
      chStat.inboundCount += 1;
    } else {
      webhookHealthState.lastErrorAtIso = nowIso;
      webhookHealthState.totalInboundRejected += 1;
      chStat.lastErrorAtIso = nowIso;
      chStat.lastErrorDetail = params.errorReason || params.summary;
      chStat.errorCount += 1;
    }
  } else {
    if (params.status === 'SUCCESS') {
      webhookHealthState.totalOutboundDispatched += 1;
      chStat.lastOutboundAtIso = nowIso;
      chStat.outboundCount += 1;
    } else {
      webhookHealthState.lastErrorAtIso = nowIso;
      webhookHealthState.totalOutboundFailed += 1;
      chStat.lastErrorAtIso = nowIso;
      chStat.lastErrorDetail = params.errorReason || params.summary;
      chStat.errorCount += 1;
    }
  }

  let preview = '{}';
  try {
    preview = JSON.stringify(params.rawPayload ?? {}, null, 2).slice(0, 900);
  } catch {
    preview = String(params.rawPayload || '');
  }

  const entry: WebhookDiagnosticLogEntry = {
    id: `whlog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestampIso: nowIso,
    direction: params.direction,
    channelId: chKey,
    endpointPath: params.endpointPath,
    httpStatus: params.httpStatus,
    status: params.status,
    summary: params.summary,
    errorReason: params.errorReason,
    payloadPreview: preview,
    receivedKeys: params.receivedKeys,
    expectedKeys: params.expectedKeys,
  };

  webhookHealthState.recentLogs.unshift(entry);
  if (webhookHealthState.recentLogs.length > 45) {
    webhookHealthState.recentLogs.pop();
  }
}


function loadVault(): StoredVault {
  try {
    if (!fs.existsSync(VAULT_DIR)) {
      fs.mkdirSync(VAULT_DIR, { recursive: true });
    }
    if (fs.existsSync(VAULT_FILE)) {
      const raw = fs.readFileSync(VAULT_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      const secrets = parsed.secrets || {};
      delete secrets['EASY_BRIDGE_MODE'];

      const rawConfigs = parsed.configs || {};
      const cleanedConfigs: StoredVault['configs'] = {};
      let purgedFake = false;

      for (const [chId, cfg] of Object.entries<any>(rawConfigs)) {
        if (!cfg) continue;
        const detail = String(cfg.verifiedDetail || '');
        const isFakeEasyBridge =
          detail.includes('Easy Bridge Active') ||
          detail.includes('Built-In AI Market');
        const validAccounts = Array.isArray(cfg.accounts)
          ? cfg.accounts.filter(
              (a: any) =>
                !String(a?.verifiedDetail || '').includes('Easy Bridge Active') &&
                !String(a?.verifiedDetail || '').includes('Built-In AI Market')
            )
          : [];

        if (isFakeEasyBridge && validAccounts.length === 0) {
          purgedFake = true;
          continue;
        }
        cleanedConfigs[chId] = {
          ...cfg,
          accounts: validAccounts,
        };
      }

      const resultVault: StoredVault = {
        updatedAt: parsed.updatedAt || new Date().toISOString(),
        llmProvider: parsed.llmProvider || 'openai',
        llmModel: parsed.llmModel || 'gpt-4o-mini',
        llmBaseUrl: parsed.llmBaseUrl || '',
        secrets,
        configs: cleanedConfigs,
      };
      if (purgedFake) {
        saveVault(resultVault);
      }
      return resultVault;
    }
  } catch {
    // ignore read error
  }
  return {
    updatedAt: new Date().toISOString(),
    llmProvider: 'openai',
    llmModel: 'gpt-4o-mini',
    llmBaseUrl: '',
    secrets: {},
    configs: {},
  };
}

function saveVault(vault: StoredVault) {
  try {
    if (!fs.existsSync(VAULT_DIR)) {
      fs.mkdirSync(VAULT_DIR, { recursive: true });
    }
    fs.writeFileSync(VAULT_FILE, JSON.stringify(vault, null, 2), 'utf8');
  } catch {
    // ignore save error
  }
}

function getSecretPlain(keyName: string): string {
  const vault = loadVault();
  const enc = vault.secrets[keyName];
  if (!enc) return '';
  try {
    return decryptText(enc);
  } catch {
    return '';
  }
}

const PROVIDER_DEFAULT_ENDPOINTS: Record<string, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  xai: 'https://api.x.ai/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  deepseek: 'https://api.deepseek.com/chat/completions',
  glm: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
};

const PROVIDER_FALLBACK_MODELS: Record<SupportedLlmProvider, string[]> = {
  openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-3.5-turbo'],
  anthropic: [
    'claude-3-7-sonnet-latest',
    'claude-3-5-sonnet-latest',
    'claude-3-5-haiku-latest',
    'claude-3-haiku-20240307',
  ],
  xai: ['grok-2-latest', 'grok-beta', 'grok-3-mini'],
  groq: [
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'gemma2-9b-it',
    'mixtral-8x7b-32768',
  ],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  glm: ['glm-4-flash', 'glm-4-plus', 'glm-4'],
  gemini: ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'],
  nvidia: [
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'google/gemma-3-12b-it',
    'qwen/qwen4-35b-a3b',
    'z-ai/glm-5.3-flash',
  ],
  custom: ['openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet'],
};

function resolveProviderAndModels(
  requestedProvider: SupportedLlmProvider,
  requestedModel: string,
  apiKey: string,
  customBaseUrl?: string
): {
  provider: SupportedLlmProvider;
  modelsToTry: string[];
  resolvedBaseUrl?: string;
} {
  let provider = requestedProvider;
  let resolvedBaseUrl = customBaseUrl;
  const trimmedKey = (apiKey || '').trim();

  if (trimmedKey.startsWith('nvapi-')) {
    provider = 'nvidia';
    resolvedBaseUrl = '';
  } else if (trimmedKey.startsWith('gsk_')) {
    provider = 'groq';
    resolvedBaseUrl = '';
  } else if (trimmedKey.startsWith('sk-ant-')) {
    provider = 'anthropic';
    resolvedBaseUrl = '';
  } else if (trimmedKey.startsWith('xai-')) {
    provider = 'xai';
    resolvedBaseUrl = '';
  } else if (trimmedKey.startsWith('AIza')) {
    provider = 'gemini';
    resolvedBaseUrl = '';
  } else if (trimmedKey.startsWith('sk-or-')) {
    provider = 'custom';
    resolvedBaseUrl = 'https://openrouter.ai/api/v1';
  } else if (trimmedKey.startsWith('fw_')) {
    provider = 'custom';
    resolvedBaseUrl = 'https://api.fireworks.ai/inference/v1';
  } else if (trimmedKey.startsWith('pplx-')) {
    provider = 'custom';
    resolvedBaseUrl = 'https://api.perplexity.ai';
  } else if (trimmedKey.startsWith('csk-')) {
    provider = 'custom';
    resolvedBaseUrl = 'https://api.cerebras.ai/v1';
  } else if (trimmedKey.startsWith('hf_')) {
    provider = 'custom';
    resolvedBaseUrl = 'https://router.huggingface.co/v1';
  } else if (trimmedKey.startsWith('tgp_v1_')) {
    provider = 'custom';
    resolvedBaseUrl = 'https://api.together.xyz/v1';
  } else if (
    (trimmedKey.startsWith('sk-proj-') || trimmedKey.startsWith('sk-')) &&
    provider === 'groq'
  ) {
    provider = 'openai';
  }

  const fallbacks = PROVIDER_FALLBACK_MODELS[provider] || ['gpt-4o-mini'];
  const cleanModel = (requestedModel || '').trim();

  const isLlamaOrMixtral =
    cleanModel.startsWith('llama') ||
    cleanModel.startsWith('mixtral') ||
    cleanModel.startsWith('gemma');
  const isGpt =
    cleanModel.startsWith('gpt-') ||
    cleanModel.startsWith('o1') ||
    cleanModel.startsWith('o3');
  const isClaude = cleanModel.startsWith('claude-');
  const isGrok = cleanModel.startsWith('grok-');
  const isGemini = cleanModel.startsWith('gemini-');
  const isDeepseek = cleanModel.startsWith('deepseek-');
  const isGlm = cleanModel.startsWith('glm-');
  const isNamespacedModel = cleanModel.includes('/');

  let primaryModel = cleanModel;
  if (provider === 'openai' && !isGpt) primaryModel = 'gpt-4o-mini';
  if (provider === 'groq' && (isGpt || isClaude || isGemini || isGrok))
    primaryModel = 'llama-3.3-70b-versatile';
  if (provider === 'anthropic' && !isClaude)
    primaryModel = 'claude-3-5-sonnet-latest';
  if (provider === 'xai' && !isGrok) primaryModel = 'grok-2-latest';
  if (
    provider === 'gemini' &&
    (!isGemini ||
      primaryModel === 'gemini-2.5-flash' ||
      primaryModel === 'gemini-3-flash-preview')
  ) {
    primaryModel = 'gemini-3.5-flash-lite';
  }
  if (provider === 'deepseek' && !isDeepseek) primaryModel = 'deepseek-chat';
  if (provider === 'glm' && !isGlm) primaryModel = 'glm-4-flash';
  if (provider === 'nvidia' && !isNamespacedModel)
    primaryModel = 'nvidia/nemotron-3.5-lightning-30b-a3b';
  if (provider === 'openai' && isLlamaOrMixtral) primaryModel = 'gpt-4o-mini';

  const modelsToTry = Array.from(
    new Set([primaryModel, ...fallbacks].filter(Boolean))
  );

  return { provider, modelsToTry, resolvedBaseUrl };
}

function extractJsonObject(rawText: string): any {
  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Provider response was not valid JSON');
  }
}

async function withPromiseTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callGeminiWithUserKey(
  apiKey: string,
  model: string,
  systemInstruction: string,
  userPrompt: string,
  geminiSchema?: any,
  timeoutMs = 11000
): Promise<any> {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  const targetModel =
    model === 'gemini-2.5-flash' || model === 'gemini-3-flash-preview'
      ? 'gemini-3.5-flash-lite'
      : model.startsWith('gemini-')
      ? model
      : 'gemini-3.5-flash-lite';

  try {
    const interaction: any = await withPromiseTimeout(
      ai.interactions.create({
        model: targetModel,
        system_instruction: systemInstruction,
        input: userPrompt,
        store: false,
        ...(targetModel === 'gemini-3.5-flash-lite'
          ? { generation_config: { thinking_level: 'minimal' as const } }
          : targetModel === 'gemini-4-hydrogen'
          ? { generation_config: { thinking_level: 'low' as const } }
          : {}),
        response_format: geminiSchema
          ? { type: 'text', mime_type: 'application/json', schema: geminiSchema }
          : { type: 'text', mime_type: 'application/json' },
      } as any),
      timeoutMs,
      `Gemini (${targetModel})`
    );
    const outText =
      interaction?.output_text ||
      (Array.isArray(interaction?.outputs)
        ? interaction.outputs.find((o: any) => o?.type === 'text')?.text
        : '') ||
      '{}';
    return extractJsonObject(String(outText));
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('timed out')) throw err;
    const response = await withPromiseTimeout(
      ai.models.generateContent({
        model: targetModel,
        contents: `${systemInstruction}\n\n${userPrompt}`,
        config: geminiSchema
          ? {
              responseMimeType: 'application/json',
              responseSchema: geminiSchema,
            }
          : {
              responseMimeType: 'application/json',
            },
      }),
      timeoutMs,
      `Gemini fallback (${targetModel})`
    );
    return extractJsonObject(response.text || '{}');
  }
}

/**
 * Calls the user's configured BYOK API Key, or falls back to process.env.GEMINI_API_KEY ('gemini-3.5-flash-lite') if available.
 */
async function callUniversalLlmJson(params: {
  provider: SupportedLlmProvider;
  model: string;
  apiKey: string;
  customBaseUrl?: string;
  systemInstruction: string;
  userPrompt: string;
  geminiSchema?: any;
  timeoutMs?: number;
}): Promise<{ data: any; usedProvider: string; usedModel: string }> {
  const {
    provider: requestedProvider,
    model: requestedModel,
    apiKey,
    customBaseUrl,
    systemInstruction,
    userPrompt,
    geminiSchema,
    timeoutMs = 12000,
  } = params;

  const trimmedKey = (apiKey || '').trim();

  if (!trimmedKey) {
    const envGeminiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (envGeminiKey) {
      const data = await callGeminiWithUserKey(
        envGeminiKey,
        'gemini-3.5-flash-lite',
        systemInstruction,
        userPrompt,
        geminiSchema,
        timeoutMs
      );
      return {
        data,
        usedProvider: 'GEMINI',
        usedModel: 'gemini-3.5-flash-lite',
      };
    }
    throw new Error(
      'No LLM API key is configured. Click "BYOK Keys" in the top-right bar to paste your own API key (Groq, OpenAI, Claude, Grok, DeepSeek, Gemini, or GLM).'
    );
  }

  const { provider, modelsToTry, resolvedBaseUrl } = resolveProviderAndModels(
    requestedProvider,
    requestedModel,
    trimmedKey,
    customBaseUrl
  );

  // 1. Google Gemini (using user's pasted AIza... key)
  if (provider === 'gemini') {
    let lastErr: any = null;
    for (const candidateModel of modelsToTry) {
      try {
        const data = await callGeminiWithUserKey(
          trimmedKey,
          candidateModel,
          systemInstruction,
          userPrompt,
          geminiSchema,
          timeoutMs
        );
        return { data, usedProvider: 'GEMINI', usedModel: candidateModel };
      } catch (err: any) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('Gemini API request failed. Check your API key.');
  }

  // 2. Anthropic Claude
  if (provider === 'anthropic') {
    let lastErr: any = null;
    for (const candidateModel of modelsToTry) {
      try {
        const resp = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': trimmedKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: candidateModel,
            max_tokens: 1500,
            system: `${systemInstruction}\nCRITICAL: Respond ONLY with a valid JSON object. Do not wrap in markdown.`,
            messages: [{ role: 'user', content: userPrompt }],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(
            json?.error?.message || `Claude error (${resp.status})`
          );
        }
        const textContent = json?.content?.[0]?.text || '{}';
        return {
          data: extractJsonObject(textContent),
          usedProvider: 'CLAUDE',
          usedModel: candidateModel,
        };
      } catch (err: any) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('Claude API request failed. Check your key.');
  }

  // 3. OpenAI, Groq, Grok (xAI), DeepSeek, GLM, or Custom OpenAI-Compatible Endpoint
  let endpoint = PROVIDER_DEFAULT_ENDPOINTS[provider] || '';
  if (provider === 'custom') {
    const cleanBase = (resolvedBaseUrl || 'https://openrouter.ai/api/v1')
      .trim()
      .replace(/\/+$/, '');
    endpoint = cleanBase.endsWith('/chat/completions')
      ? cleanBase
      : `${cleanBase}/chat/completions`;
  }

  let lastError: any = null;
  for (const candidateModel of modelsToTry) {
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${trimmedKey}`,
        },
        body: JSON.stringify({
          model: candidateModel,
          messages: [
            {
              role: 'system',
              content: `${systemInstruction}\nCRITICAL: Respond ONLY with a valid JSON object. Do not include markdown fences.`,
            },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.3,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg =
          json?.error?.message ||
          `${provider.toUpperCase()} error (${resp.status})`;
        lastError = new Error(msg);
        if (
          msg.toLowerCase().includes('model') ||
          msg.toLowerCase().includes('exist') ||
          msg.toLowerCase().includes('access') ||
          msg.toLowerCase().includes('decommissioned') ||
          resp.status === 404
        ) {
          continue;
        }
        throw lastError;
      }

      const content = json?.choices?.[0]?.message?.content || '{}';
      return {
        data: extractJsonObject(content),
        usedProvider: provider.toUpperCase(),
        usedModel: candidateModel,
      };
    } catch (err: any) {
      lastError = err;
    }
  }

  throw lastError || new Error(`${provider.toUpperCase()} API request failed`);
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(
    express.json({
      limit: '5mb',
      verify: (req: any, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  // Register 1-Click Meta OAuth Popup + Unified HMAC-Verified Meta Webhook Router
  registerMetaOAuthAndWebhookRoutes(app, {
    onInboundLeadCaptured: (tenantId, lead) => {
      if (tenantId === 'admin_default') {
        inboundWebsiteLeads.unshift(lead);
        if (inboundWebsiteLeads.length > 100) inboundWebsiteLeads.pop();
      }
    },
    onWebhookHealthLog: (entry) => {
      recordWebhookDiagnosticEvent({
        direction: entry.direction,
        channelId: entry.channelId,
        endpointPath: entry.endpointPath,
        httpStatus: entry.httpStatus,
        status: entry.status,
        summary: entry.summary,
        errorReason: entry.errorReason,
        rawPayload: entry.payloadPreview,
      });
    },
  });

  // Register Zorcha for Instagram Per-Tenant Integration & Webhook Receiver
  registerZorchaInstagramRoutes(app, {
    onInboundLeadCaptured: (tenantId, lead) => {
      if (tenantId === 'admin_default') {
        inboundWebsiteLeads.unshift(lead);
        if (inboundWebsiteLeads.length > 100) inboundWebsiteLeads.pop();
      }
    },
    onWebhookHealthLog: (entry) => {
      recordWebhookDiagnosticEvent({
        direction: entry.direction,
        channelId: entry.channelId,
        endpointPath: entry.endpointPath,
        httpStatus: entry.httpStatus,
        status: entry.status,
        summary: entry.summary,
        errorReason: entry.errorReason,
        rawPayload: entry.payloadPreview,
        receivedKeys: entry.receivedKeys,
        expectedKeys: entry.expectedKeys,
      });
    },
  });

  // Enforce strict authenticated ADMIN session across all /api/admin/* routes
  app.use('/api/admin', (req, res, next) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.authenticated !== true || tenant.role !== 'ADMIN') {
      return res.status(403).json({
        ok: false,
        error: 'Authenticated Admin session required.',
      });
    }
    next();
  });

  // Register Nango 1-Click OAuth & 3rd-Party Integrations Router (/auth/callback + /api/nango/*)
  registerNangoRoutes(app, {
    loadB2BPortalState,
    onWebhookHealthLog: (entry) => {
      recordWebhookDiagnosticEvent({
        direction: entry.direction,
        channelId: entry.channelId,
        endpointPath: entry.endpointPath,
        httpStatus: entry.httpStatus,
        status: entry.status === 'VERIFIED' ? 'SUCCESS' : 'AUTH_ERROR',
        summary: entry.summary,
        errorReason: entry.errorReason,
        rawPayload: entry.payloadPreview,
      });
    },
    onNangoSyncEvent: (ev) => {
      void syncTenantAutopilot(
        ev.tenantId,
        {
          callLlmJson: (params) =>
            callUniversalLlmJson({
              provider: params.provider as SupportedLlmProvider,
              model: params.model,
              apiKey: params.apiKey,
              customBaseUrl: params.customBaseUrl,
              systemInstruction: params.systemInstruction,
              userPrompt: params.userPrompt,
            }),
          getLegacyAdminLlm: () => {
            const legacy = loadVault();
            return {
              provider: legacy.llmProvider || 'openai',
              model: legacy.llmModel || 'gpt-4o-mini',
              baseUrl: legacy.llmBaseUrl || '',
              apiKey: getSecretPlain('CUSTOM_LLM_API_KEY'),
            };
          },
        },
        false
      );
    },
  });

  // 0. Health check endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, status: 'healthy', timestamp: new Date().toISOString() });
  });

  // 1. Get Vault & BYOK Status (Scoped strictly to active tenant's isolated encrypted vault)
  app.get('/api/vault/status', (req, res) => {
    const tenant = resolveRequestTenant(req);
    const tenantVault = loadTenantVault(tenant.tenantId);
    const legacyVault = tenant.tenantId === 'admin_default' ? loadVault() : null;

    const entries: Record<string, { configured: boolean; masked: string }> = {};

    if (legacyVault) {
      for (const [k, encVal] of Object.entries(legacyVault.secrets)) {
        try {
          const plain = decryptText(encVal);
          entries[k] = {
            configured: Boolean(plain.trim()),
            masked: maskSecret(plain),
          };
        } catch {
          entries[k] = { configured: false, masked: '' };
        }
      }
    }

    for (const [k, encVal] of Object.entries(tenantVault.secrets)) {
      const plain = getTenantSecretPlain(tenant.tenantId, k);
      if (plain || encVal) {
        entries[k] = {
          configured: Boolean(plain.trim()),
          masked: maskSecret(plain),
        };
      }
    }

    const mergedConfigs = {
      ...(legacyVault?.configs || {}),
      ...(tenantVault.configs || {}),
    };

    res.json({
      ok: true,
      tenantId: tenant.tenantId,
      isolationMode: 'PER_TENANT_AES_256_GCM',
      updatedAt: tenantVault.updatedAt || legacyVault?.updatedAt,
      llmProvider: tenantVault.llmProvider || legacyVault?.llmProvider || 'openai',
      llmModel: tenantVault.llmModel || legacyVault?.llmModel || 'gpt-4o-mini',
      llmBaseUrl: tenantVault.llmBaseUrl ?? legacyVault?.llmBaseUrl ?? '',
      entries,
      configs: mergedConfigs,
    });
  });

  // 2. Save BYOK LLM Key & Channel API Keys to Encrypted Vault
  app.post('/api/vault/save', (req, res) => {
    const tenant = resolveRequestTenant(req);
    const { llmProvider, llmModel, llmBaseUrl, secrets, configs } = req.body as {
      llmProvider?: SupportedLlmProvider;
      llmModel?: string;
      llmBaseUrl?: string;
      secrets?: Record<string, string>;
      configs?: Record<
        string,
        {
          accountHandle?: string;
          webhookUrl?: string;
          verified?: boolean;
          verifiedDetail?: string;
        }
      >;
    };
    const vault = loadTenantVault(tenant.tenantId);

    if (llmProvider) vault.llmProvider = llmProvider;
    if (typeof llmModel === 'string' && llmModel.trim()) {
      vault.llmModel = llmModel.trim();
    }
    if (typeof llmBaseUrl === 'string') {
      vault.llmBaseUrl = llmBaseUrl.trim();
    }

    if (secrets && typeof secrets === 'object') {
      for (const [keyName, plainValue] of Object.entries(secrets)) {
        if (typeof plainValue === 'string') {
          const trimmed = plainValue.trim();
          if (trimmed) {
            vault.secrets[keyName] = encryptForTenant(tenant.tenantId, trimmed);
          }
        }
      }
    }

    if (configs && typeof configs === 'object') {
      vault.configs = vault.configs || {};
      for (const [channelId, cfg] of Object.entries(configs)) {
        vault.configs[channelId] = {
          ...(vault.configs[channelId] || {}),
          accountHandle:
            cfg.accountHandle ?? vault.configs[channelId]?.accountHandle ?? '',
          webhookUrl:
            cfg.webhookUrl ?? vault.configs[channelId]?.webhookUrl ?? '',
          verified:
            cfg.verified ?? vault.configs[channelId]?.verified ?? false,
          verifiedDetail:
            cfg.verifiedDetail ??
            vault.configs[channelId]?.verifiedDetail ??
            '',
          updatedAt: new Date().toISOString(),
        };
      }
    }

    saveTenantVault(tenant.tenantId, vault);

    const entries: Record<string, { configured: boolean; masked: string }> = {};
    for (const [k, encVal] of Object.entries(vault.secrets)) {
      const plain = decryptForTenant(tenant.tenantId, encVal);
      entries[k] = {
        configured: Boolean(plain.trim()),
        masked: maskSecret(plain),
      };
    }

    res.json({
      ok: true,
      tenantId: tenant.tenantId,
      updatedAt: vault.updatedAt,
      llmProvider: vault.llmProvider,
      llmModel: vault.llmModel,
      llmBaseUrl: vault.llmBaseUrl,
      entries,
      configs: vault.configs,
    });
  });

  // 3. Clear Specific Keys or Channel (Strictly Scoped to Logged-In Tenant)
  app.post('/api/vault/clear', (req, res) => {
    const tenant = resolveRequestTenant(req);
    const { keyNames, channelId, clearAll } = req.body as {
      keyNames?: string[];
      channelId?: string;
      clearAll?: boolean;
    };
    const vault = loadTenantVault(tenant.tenantId);
    if (clearAll) {
      vault.secrets = {};
      vault.configs = {};
    } else {
      if (Array.isArray(keyNames)) {
        for (const k of keyNames) {
          delete vault.secrets[k];
        }
      }
      if (channelId && vault.configs[channelId]) {
        delete vault.configs[channelId];
      }
    }
    saveTenantVault(tenant.tenantId, vault);
    // Also clean legacy vault for admin_default if clearing channel
    if (tenant.tenantId === 'admin_default') {
      const legacy = loadVault();
      if (clearAll) {
        legacy.secrets = {};
        legacy.configs = {};
      } else {
        if (Array.isArray(keyNames)) {
          for (const k of keyNames) delete legacy.secrets[k];
        }
        if (channelId && legacy.configs[channelId]) {
          delete legacy.configs[channelId];
        }
      }
      saveVault(legacy);
    }
    res.json({ ok: true, tenantId: tenant.tenantId, updatedAt: vault.updatedAt });
  });

  // ============================================================================
  // 3a. REAL GMAIL / SMTP VERIFICATION & REAL EMAIL SENDING VIA NODEMAILER
  // ============================================================================
  app.post('/api/email/verify-smtp', async (req, res) => {
    const { email, appPassword, smtpHost, smtpPort } = req.body as {
      email?: string;
      appPassword?: string;
      smtpHost?: string;
      smtpPort?: number;
    };

    const cleanEmail = (email || getSecretPlain('GMAIL_SMTP_USER') || '').trim();
    const cleanPass = (
      appPassword ||
      getSecretPlain('GMAIL_SMTP_APP_PASSWORD') ||
      ''
    )
      .trim()
      .replace(/\s+/g, '');

    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({
        ok: false,
        error: 'Enter a valid Gmail or SMTP email address.',
      });
    }
    if (!cleanPass) {
      return res.status(400).json({
        ok: false,
        error:
          'Enter your 16-character Google App Password (from myaccount.google.com/apppasswords) or SMTP password.',
      });
    }

    const host = (smtpHost || 'smtp.gmail.com').trim();
    const port = Number(smtpPort) || 465;

    try {
      const transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: {
          user: cleanEmail,
          pass: cleanPass,
        },
      });

      await transporter.verify();

      // Save verified SMTP credentials in the encrypted vault (supports multiple Gmail accounts!)
      const vault = loadVault();
      vault.secrets['EMAIL_ACTIVE_PROVIDER'] = encryptText('smtp');
      vault.secrets['GMAIL_SMTP_USER'] = encryptText(cleanEmail);
      vault.secrets['GMAIL_SMTP_APP_PASSWORD'] = encryptText(cleanPass);
      vault.secrets['GMAIL_SMTP_HOST'] = encryptText(host);
      vault.configs = vault.configs || {};
      const existingAccounts = Array.isArray(vault.configs['gmail']?.accounts)
        ? vault.configs['gmail']!.accounts!
        : [];
      const acctId = `acct_gmail_${cleanEmail.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
      const newAcct: StoredAccountRecord = {
        id: acctId,
        label: `Gmail SMTP (${cleanEmail})`,
        accountHandle: cleanEmail,
        webhookUrl: '',
        isPrimary: true,
        verifiedDetail: `Verified live via ${host}:${port}`,
        createdAt: new Date().toISOString(),
        authType: 'smtp',
        encryptedSecrets: {
          EMAIL_ACTIVE_PROVIDER: encryptText('smtp'),
          GMAIL_SMTP_USER: encryptText(cleanEmail),
          GMAIL_SMTP_APP_PASSWORD: encryptText(cleanPass),
          GMAIL_SMTP_HOST: encryptText(host),
        },
      };
      const mergedAccounts = [
        newAcct,
        ...existingAccounts
          .filter((a) => a.accountHandle.toLowerCase() !== cleanEmail.toLowerCase())
          .map((a) => ({ ...a, isPrimary: false })),
      ];
      vault.configs['gmail'] = {
        accountHandle: cleanEmail,
        webhookUrl: '',
        verified: true,
        verifiedDetail: `Verified live via ${host}:${port}`,
        updatedAt: new Date().toISOString(),
        accounts: mergedAccounts,
      };
      // Mirror verified SMTP credentials into active tenant's isolated vault
      const tenant = resolveRequestTenant(req);
      const tVault = loadTenantVault(tenant.tenantId);
      tVault.secrets['EMAIL_ACTIVE_PROVIDER'] = encryptForTenant(tenant.tenantId, 'smtp');
      tVault.secrets['GMAIL_SMTP_USER'] = encryptForTenant(tenant.tenantId, cleanEmail);
      tVault.secrets['GMAIL_SMTP_APP_PASSWORD'] = encryptForTenant(tenant.tenantId, cleanPass);
      tVault.secrets['GMAIL_SMTP_HOST'] = encryptForTenant(tenant.tenantId, host);
      tVault.configs['gmail'] = {
        accountHandle: cleanEmail,
        webhookUrl: '',
        verified: true,
        verifiedDetail: `Verified live via ${host}:${port}`,
        updatedAt: new Date().toISOString(),
        accounts: mergedAccounts,
      };
      saveTenantVault(tenant.tenantId, tVault);
      if (tenant.tenantId === 'admin_default') {
        saveVault(vault);
      }

      return res.json({
        ok: true,
        email: cleanEmail,
        accounts: mergedAccounts,
        detail: `Live SMTP authentication succeeded with ${host}:${port} for ${cleanEmail}.`,
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: `SMTP authentication failed: ${
          err?.message || 'Invalid email or Google App Password'
        }`,
      });
    }
  });

  // ============================================================================
  // 3a-2. RESEND & BREVO HTTPS EMAIL API VERIFICATION (WORKS ON RENDER FREE TIER)
  // ============================================================================
  app.post('/api/email/verify-provider', async (req, res) => {
    const { provider, apiKey, fromEmail, fromName } = req.body as {
      provider?: 'resend' | 'brevo';
      apiKey?: string;
      fromEmail?: string;
      fromName?: string;
    };

    const cleanProvider = provider === 'brevo' ? 'brevo' : 'resend';
    const cleanKey = (
      apiKey ||
      getSecretPlain(
        cleanProvider === 'resend' ? 'RESEND_API_KEY' : 'BREVO_API_KEY'
      ) ||
      ''
    ).trim();

    const defaultResendFrom = 'onboarding@resend.dev';
    const cleanFrom = (
      fromEmail ||
      getSecretPlain(
        cleanProvider === 'resend' ? 'RESEND_FROM_EMAIL' : 'BREVO_FROM_EMAIL'
      ) ||
      (cleanProvider === 'resend' ? defaultResendFrom : '')
    ).trim();

    const cleanName = (fromName || 'Estate Flow Ai').trim();

    if (!cleanKey) {
      return res.status(400).json({
        ok: false,
        error:
          cleanProvider === 'resend'
            ? 'Paste a valid Resend API Key (starts with re_...).'
            : 'Paste a valid Brevo V3 API Key (starts with xkeysib-...).',
      });
    }

    if (!cleanFrom || !cleanFrom.includes('@')) {
      return res.status(400).json({
        ok: false,
        error:
          cleanProvider === 'resend'
            ? 'Enter a sender email address (e.g., onboarding@resend.dev or your verified Resend domain email).'
            : 'Enter your verified Brevo sender email address.',
      });
    }

    try {
      let verifiedDetail = '';

      if (cleanProvider === 'resend') {
        // Verify Resend API key live against Resend REST API over HTTPS (port 443)
        const resendRes = await fetch('https://api.resend.com/domains', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${cleanKey}`,
          },
        });
        const resendData = await resendRes.json().catch(() => ({}));
        const errMsg = String(resendData?.message || '');

        // Note: Resend "Sending access" keys return 401 with message "This API key is restricted to only send emails"
        // which confirms the key is a valid Resend sending key! Invalid keys return "API key is invalid".
        const isSendOnlyValidKey =
          (resendRes.status === 401 || resendRes.status === 403) &&
          errMsg.toLowerCase().includes('restricted to only send');

        if (!resendRes.ok && !isSendOnlyValidKey) {
          return res.status(400).json({
            ok: false,
            error: `Resend API rejected this key (HTTP ${resendRes.status}): ${
              errMsg || 'Invalid Resend API Key.'
            }`,
          });
        }

        const domainsCount = Array.isArray(resendData?.data)
          ? resendData.data.length
          : 0;
        verifiedDetail = isSendOnlyValidKey
          ? `Verified live via Resend HTTPS API (Sending-Only Key · Sender: ${cleanFrom})`
          : `Verified live via Resend HTTPS API (${domainsCount} domain(s) · Sender: ${cleanFrom})`;
      } else {
        // Verify Brevo V3 API key live against Brevo REST API over HTTPS (port 443)
        const brevoRes = await fetch('https://api.brevo.com/v3/account', {
          method: 'GET',
          headers: {
            'api-key': cleanKey,
            Accept: 'application/json',
          },
        });
        const brevoData = await brevoRes.json().catch(() => ({}));
        if (!brevoRes.ok) {
          return res.status(400).json({
            ok: false,
            error: `Brevo API rejected this key (HTTP ${brevoRes.status}): ${
              brevoData?.message || 'Invalid Brevo V3 API Key.'
            }`,
          });
        }
        const orgName = brevoData?.companyName || brevoData?.email || 'Brevo';
        verifiedDetail = `Verified live via Brevo HTTPS API (${orgName} · Sender: ${cleanFrom})`;
      }

      const vault = loadVault();
      const encryptedSecrets: Record<string, string> = {
        EMAIL_ACTIVE_PROVIDER: encryptText(cleanProvider),
      };
      vault.secrets['EMAIL_ACTIVE_PROVIDER'] = encryptText(cleanProvider);

      if (cleanProvider === 'resend') {
        vault.secrets['RESEND_API_KEY'] = encryptText(cleanKey);
        vault.secrets['RESEND_FROM_EMAIL'] = encryptText(cleanFrom);
        vault.secrets['RESEND_FROM_NAME'] = encryptText(cleanName);
        encryptedSecrets['RESEND_API_KEY'] = encryptText(cleanKey);
        encryptedSecrets['RESEND_FROM_EMAIL'] = encryptText(cleanFrom);
        encryptedSecrets['RESEND_FROM_NAME'] = encryptText(cleanName);
      } else {
        vault.secrets['BREVO_API_KEY'] = encryptText(cleanKey);
        vault.secrets['BREVO_FROM_EMAIL'] = encryptText(cleanFrom);
        vault.secrets['BREVO_FROM_NAME'] = encryptText(cleanName);
        encryptedSecrets['BREVO_API_KEY'] = encryptText(cleanKey);
        encryptedSecrets['BREVO_FROM_EMAIL'] = encryptText(cleanFrom);
        encryptedSecrets['BREVO_FROM_NAME'] = encryptText(cleanName);
      }

      vault.configs = vault.configs || {};
      const existingAccounts = Array.isArray(vault.configs['gmail']?.accounts)
        ? vault.configs['gmail']!.accounts!
        : [];
      const providerLabel = cleanProvider === 'resend' ? 'Resend' : 'Brevo';
      const handleDisplay = `${cleanFrom} (${providerLabel})`;
      const acctId = `acct_${cleanProvider}_${cleanFrom
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '_')}`;

      const newAcct: StoredAccountRecord = {
        id: acctId,
        label: `${providerLabel} HTTPS API (${cleanFrom})`,
        accountHandle: handleDisplay,
        webhookUrl: '',
        isPrimary: true,
        verifiedDetail,
        createdAt: new Date().toISOString(),
        authType: 'api_key',
        encryptedSecrets,
      };

      const mergedAccounts = [
        newAcct,
        ...existingAccounts
          .filter((a) => a.id !== acctId)
          .map((a) => ({ ...a, isPrimary: false })),
      ];

      const tenant = resolveRequestTenant(req);
      const tVault = loadTenantVault(tenant.tenantId);
      tVault.secrets['EMAIL_ACTIVE_PROVIDER'] = encryptForTenant(tenant.tenantId, cleanProvider);
      if (cleanProvider === 'resend') {
        tVault.secrets['RESEND_API_KEY'] = encryptForTenant(tenant.tenantId, cleanKey);
        tVault.secrets['RESEND_FROM_EMAIL'] = encryptForTenant(tenant.tenantId, cleanFrom);
        tVault.secrets['RESEND_FROM_NAME'] = encryptForTenant(tenant.tenantId, cleanName);
      } else {
        tVault.secrets['BREVO_API_KEY'] = encryptForTenant(tenant.tenantId, cleanKey);
        tVault.secrets['BREVO_FROM_EMAIL'] = encryptForTenant(tenant.tenantId, cleanFrom);
        tVault.secrets['BREVO_FROM_NAME'] = encryptForTenant(tenant.tenantId, cleanName);
      }
      tVault.configs['gmail'] = {
        accountHandle: handleDisplay,
        webhookUrl: '',
        verified: true,
        verifiedDetail,
        updatedAt: new Date().toISOString(),
        accounts: mergedAccounts,
      };
      saveTenantVault(tenant.tenantId, tVault);

      if (tenant.tenantId === 'admin_default') {
        vault.configs['gmail'] = {
          accountHandle: handleDisplay,
          webhookUrl: '',
          verified: true,
          verifiedDetail,
          updatedAt: new Date().toISOString(),
          accounts: mergedAccounts,
        };
        vault.updatedAt = new Date().toISOString();
        saveVault(vault);
      }

      return res.json({
        ok: true,
        provider: cleanProvider,
        email: handleDisplay,
        senderEmail: cleanFrom,
        accounts: mergedAccounts,
        detail: verifiedDetail,
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: `${cleanProvider.toUpperCase()} verification failed: ${
          err?.message || 'Network error'
        }`,
      });
    }
  });

  const handleServerEmailDispatch = async (
    req: express.Request,
    res: express.Response
  ) => {
    const { to, subject, body, providerOverride } = req.body as {
      to?: string;
      subject?: string;
      body?: string;
      providerOverride?: 'resend' | 'brevo' | 'smtp';
    };

    if (!to || !to.includes('@')) {
      return res.status(400).json({
        ok: false,
        error: 'A valid recipient email address is required.',
      });
    }

    const tenant = resolveRequestTenant(req);
    const nangoEmailConn = getTenantNangoEmailConnection(tenant.tenantId);

    const activeProvider = (
      providerOverride ||
      getSecretPlain('EMAIL_ACTIVE_PROVIDER') ||
      (nangoEmailConn
        ? 'nango'
        : getSecretPlain('RESEND_API_KEY')
        ? 'resend'
        : getSecretPlain('BREVO_API_KEY')
        ? 'brevo'
        : 'smtp')
    ).toLowerCase();

    if (activeProvider === 'nango' && nangoEmailConn) {
      const sentNango = await sendEmailViaNangoProxy(tenant.tenantId, {
        to: to.trim(),
        subject: subject || 'Message from Estate Flow Ai',
        body: body || '',
      });
      if (sentNango.ok) {
        return res.json({
          ok: true,
          provider: sentNango.provider || 'Gmail / Outlook via Nango',
          id: sentNango.id || `nango-${Date.now()}`,
          from: sentNango.from || nangoEmailConn.accountHandle,
          to: to.trim(),
          accepted: [to.trim()],
        });
      }
      // If Nango send failed transiently and no other provider exists, report clearly
      if (
        !getSecretPlain('RESEND_API_KEY') &&
        !getSecretPlain('BREVO_API_KEY') &&
        !(getSecretPlain('GMAIL_SMTP_USER') && getSecretPlain('GMAIL_SMTP_APP_PASSWORD'))
      ) {
        return res.status(400).json({
          ok: false,
          error: sentNango.error || 'Could not send email via Nango.',
        });
      }
    }

    // 1. Send via Resend HTTPS API (https://api.resend.com/emails)
    if (activeProvider === 'resend') {
      const resendKey = getSecretPlain('RESEND_API_KEY');
      const resendFromEmail =
        getSecretPlain('RESEND_FROM_EMAIL') || 'onboarding@resend.dev';
      const resendFromName =
        getSecretPlain('RESEND_FROM_NAME') || 'Estate Flow Ai';

      if (!resendKey) {
        return res.status(400).json({
          ok: false,
          error:
            'Resend API Key is not configured. Connect Resend in Connected Apps -> Email.',
        });
      }

      try {
        const fromHeader = resendFromName
          ? `${resendFromName} <${resendFromEmail}>`
          : resendFromEmail;

        const resendResp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: fromHeader,
            to: [to.trim()],
            subject: subject || 'Message from Estate Flow Ai',
            text: body || '',
          }),
        });

        const resendData = await resendResp.json().catch(() => ({}));
        if (!resendResp.ok) {
          return res.status(400).json({
            ok: false,
            error: `Resend API error (HTTP ${resendResp.status}): ${
              resendData?.message ||
              'Failed to send email via Resend. Note: With onboarding@resend.dev, Resend only sends to your own verified Resend account email unless you add a custom domain.'
            }`,
          });
        }

        return res.json({
          ok: true,
          provider: 'Resend HTTPS API',
          id: resendData.id || `resend-${Date.now()}`,
          from: resendFromEmail,
          to: to.trim(),
          accepted: [to.trim()],
        });
      } catch (err: any) {
        return res.status(400).json({
          ok: false,
          error: `Failed to send email via Resend: ${
            err?.message || 'HTTPS request failed'
          }`,
        });
      }
    }

    // 2. Send via Brevo V3 HTTPS API (https://api.brevo.com/v3/smtp/email)
    if (activeProvider === 'brevo') {
      const brevoKey = getSecretPlain('BREVO_API_KEY');
      const brevoFromEmail = getSecretPlain('BREVO_FROM_EMAIL');
      const brevoFromName =
        getSecretPlain('BREVO_FROM_NAME') || 'Estate Flow Ai';

      if (!brevoKey || !brevoFromEmail) {
        return res.status(400).json({
          ok: false,
          error:
            'Brevo API Key or Sender Email is not configured. Connect Brevo in Connected Apps -> Email.',
        });
      }

      try {
        const brevoResp = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: {
            'api-key': brevoKey,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            sender: {
              name: brevoFromName,
              email: brevoFromEmail,
            },
            to: [{ email: to.trim() }],
            subject: subject || 'Message from Estate Flow Ai',
            textContent: body || '',
          }),
        });

        const brevoData = await brevoResp.json().catch(() => ({}));
        if (!brevoResp.ok) {
          return res.status(400).json({
            ok: false,
            error: `Brevo API error (HTTP ${brevoResp.status}): ${
              brevoData?.message || 'Failed to send email via Brevo.'
            }`,
          });
        }

        return res.json({
          ok: true,
          provider: 'Brevo HTTPS API',
          id: brevoData.messageId || `brevo-${Date.now()}`,
          from: brevoFromEmail,
          to: to.trim(),
          accepted: [to.trim()],
        });
      } catch (err: any) {
        return res.status(400).json({
          ok: false,
          error: `Failed to send email via Brevo: ${
            err?.message || 'HTTPS request failed'
          }`,
        });
      }
    }

    // 3. Default / Fallback: Send via Gmail / Custom SMTP (Nodemailer)
    const smtpUser = getSecretPlain('GMAIL_SMTP_USER');
    const smtpPass = getSecretPlain('GMAIL_SMTP_APP_PASSWORD');
    const smtpHost = getSecretPlain('GMAIL_SMTP_HOST') || 'smtp.gmail.com';

    if (!smtpUser || !smtpPass) {
      return res.status(400).json({
        ok: false,
        error:
          'No email provider is connected. Connect Resend, Brevo, Google OAuth, or Gmail App Password in Connected Apps -> Gmail / Email.',
      });
    }

    try {
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port: 465,
        secure: true,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
      });

      const info = await transporter.sendMail({
        from: smtpUser,
        to: to.trim(),
        subject: subject || 'Message from Estate Flow Ai',
        text: body || '',
      });

      return res.json({
        ok: true,
        provider: 'Gmail SMTP',
        id: info.messageId,
        from: smtpUser,
        to: to.trim(),
        accepted: info.accepted,
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: `Failed to send email via ${smtpHost}: ${
          err?.message || 'SMTP error'
        }`,
      });
    }
  };

  app.post('/api/email/send-smtp', handleServerEmailDispatch);
  app.post('/api/email/send', handleServerEmailDispatch);

  // ============================================================================
  // 3b. REAL LIVE CHANNEL VERIFICATION ENDPOINT (Telnyx, WhatsApp, IG, FB, Maps)
  // ============================================================================
  app.post('/api/channels/verify-and-save', async (req, res) => {
    const tenant = resolveRequestTenant(req);
    const { toolId, accountHandle, webhookUrl, secrets, connectionMode } = req.body as {
      toolId: string;
      accountHandle?: string;
      webhookUrl?: string;
      secrets?: Record<string, string>;
      connectionMode?: 'official_api' | 'inbound_webhook' | 'ultramsg_qr';
    };

    const vault = loadTenantVault(tenant.tenantId);
    const getCandidateSecret = (keyName: string) => {
      const fromInput = secrets?.[keyName]?.trim();
      if (fromInput) return fromInput;
      const fromTenant = getTenantSecretPlain(tenant.tenantId, keyName);
      if (fromTenant) return fromTenant;
      if (tenant.tenantId === 'admin_default') {
        return getSecretPlain(keyName);
      }
      return '';
    };

    try {
      let verifiedHandle = (accountHandle || '').trim();
      let verificationMessage = '';

      const cleanWebhookUrl = (webhookUrl || '').trim();

      if (toolId === 'telnyx') {
        const apiKey = getCandidateSecret('TELNYX_API_KEY');
        const fromNum = getCandidateSecret('TELNYX_FROM_NUMBER');
        if (apiKey) {
          const telnyxRes = await fetch('https://api.telnyx.com/v2/balance', {
            headers: { Authorization: `Bearer ${apiKey}` },
          });
          const telnyxData = await telnyxRes.json().catch(() => ({}));
          if (!telnyxRes.ok) {
            return res.status(400).json({
              ok: false,
              error: `Official Telnyx API rejected this key (HTTP ${telnyxRes.status}): ${
                telnyxData?.errors?.[0]?.detail || 'Invalid Telnyx V2 API key.'
              }`,
            });
          }
          if (!fromNum && !verifiedHandle) {
            return res.status(400).json({
              ok: false,
              error:
                'Please enter your real Telnyx Phone Number (+1...) so we know which number to send SMS from.',
            });
          }
          const balance = telnyxData?.data?.balance || '0.00';
          const currency = telnyxData?.data?.currency || 'USD';
          verifiedHandle = fromNum || verifiedHandle;
          verificationMessage = `Verified live with Official Telnyx V2 API (Account Balance: ${balance} ${currency}).`;
        } else if (connectionMode === 'inbound_webhook') {
          if (!verifiedHandle) {
            return res.status(400).json({
              ok: false,
              error: 'Enter your Telnyx phone number (e.g. +13105550199) to activate Telnyx Webhook intake.',
            });
          }
          verificationMessage = `Inbound Webhook active for Telnyx (${verifiedHandle}) · POST /api/webhooks/inbound/telnyx`;
        } else if (!cleanWebhookUrl) {
          return res.status(400).json({
            ok: false,
            error:
              'Enter your Official Telnyx V2 API Key, an Outbound Webhook URL, or select Instant Inbound Webhook mode.',
          });
        }
      } else if (toolId === 'whatsapp') {
        const ultramsgInstance = getCandidateSecret('ULTRAMSG_INSTANCE_ID');
        const ultramsgToken = getCandidateSecret('ULTRAMSG_TOKEN');
        const waToken = getCandidateSecret('WHATSAPP_ACCESS_TOKEN');
        const phoneId = getCandidateSecret('WHATSAPP_PHONE_NUMBER_ID');

        if (waToken && phoneId) {
          const waRes = await fetch(
            `https://graph.facebook.com/v19.0/${encodeURIComponent(
              phoneId
            )}?fields=display_phone_number,verified_name,quality_rating`,
            {
              headers: { Authorization: `Bearer ${waToken}` },
            }
          );
          const waData = await waRes.json().catch(() => ({}));
          if (!waRes.ok) {
            return res.status(400).json({
              ok: false,
              error: `Official Meta WhatsApp Cloud API rejected credentials (HTTP ${waRes.status}): ${
                waData?.error?.message || 'Invalid token or Phone Number ID.'
              }`,
            });
          }
          verifiedHandle =
            waData.display_phone_number ||
            waData.verified_name ||
            verifiedHandle ||
            phoneId;
          verificationMessage = `Verified live with Official Meta WhatsApp Cloud API (${
            waData.verified_name || verifiedHandle
          }).`;
        } else if (ultramsgInstance && ultramsgToken) {
          if (!verifiedHandle) {
            return res.status(400).json({
              ok: false,
              error:
                'Please enter your real WhatsApp phone number (+1...) alongside your Ultramsg Instance ID and Token.',
            });
          }
          const cleanInst = ultramsgInstance.replace(/^instance/i, '');
          const instPath = `instance${cleanInst}`;
          const ultraRes = await fetch(
            `https://api.ultramsg.com/${encodeURIComponent(
              instPath
            )}/instance/status?token=${encodeURIComponent(ultramsgToken)}`
          );
          const ultraData = await ultraRes.json().catch(() => ({}));
          const statusVal =
            ultraData?.status?.accountStatus?.status ||
            ultraData?.status?.status ||
            '';
          if (!ultraRes.ok || ultraData?.error) {
            return res.status(400).json({
              ok: false,
              error: `Ultramsg QR WhatsApp API rejected credentials: ${
                typeof ultraData?.error === 'string'
                  ? ultraData.error
                  : JSON.stringify(
                      ultraData?.error ||
                        'Invalid Instance ID or Token from ultramsg.com'
                    )
              }`,
            });
          }
          verificationMessage = `Verified live with Ultramsg QR WhatsApp Gateway (${instPath}${
            statusVal ? ` · Status: ${statusVal}` : ''
          }).`;
        } else if (connectionMode === 'inbound_webhook') {
          if (!verifiedHandle) {
            return res.status(400).json({
              ok: false,
              error: 'Enter your WhatsApp Business phone number (e.g. +13105550199) to activate WhatsApp Webhook intake.',
            });
          }
          verificationMessage = `Inbound Webhook active for WhatsApp (${verifiedHandle}) · POST /api/webhooks/inbound/whatsapp`;
        } else if (!cleanWebhookUrl) {
          return res.status(400).json({
            ok: false,
            error:
              'Enter your WhatsApp Cloud API credentials, Ultramsg QR credentials, or select Instant Inbound Webhook mode.',
          });
        }
      } else if (toolId === 'instagram') {
        const igToken = getCandidateSecret('INSTAGRAM_ACCESS_TOKEN');
        if (igToken) {
          const igRes = await fetch(
            `https://graph.facebook.com/v19.0/me?fields=id,name&access_token=${encodeURIComponent(
              igToken
            )}`
          );
          const igData = await igRes.json().catch(() => ({}));
          if (!igRes.ok) {
            return res.status(400).json({
              ok: false,
              error: `Official Instagram/Meta Graph API rejected token (HTTP ${igRes.status}): ${
                igData?.error?.message || 'Invalid access token.'
              }`,
            });
          }
          verifiedHandle = igData.name || verifiedHandle;
          if (!verifiedHandle) {
            return res.status(400).json({
              ok: false,
              error: 'Please enter your Instagram @handle.',
            });
          }
          verificationMessage = `Verified live with Official Meta Instagram Graph API (${verifiedHandle}).`;
        } else if (connectionMode === 'inbound_webhook') {
          if (!verifiedHandle) {
            return res.status(400).json({
              ok: false,
              error: 'Enter your Instagram @handle (e.g. @yourbrokerage) to activate Instagram Webhook intake.',
            });
          }
          verificationMessage = `Inbound Webhook active for Instagram (${verifiedHandle}) · POST /api/webhooks/inbound/instagram`;
        } else if (!cleanWebhookUrl) {
          return res.status(400).json({
            ok: false,
            error:
              'Enter your Instagram Graph Access Token, connect Zorcha, or select Instant Inbound Webhook mode.',
          });
        }
      } else if (toolId === 'facebook') {
        const fbToken = getCandidateSecret('FACEBOOK_PAGE_ACCESS_TOKEN');
        if (fbToken) {
          const fbRes = await fetch(
            `https://graph.facebook.com/v19.0/me?fields=id,name&access_token=${encodeURIComponent(
              fbToken
            )}`
          );
          const fbData = await fbRes.json().catch(() => ({}));
          if (!fbRes.ok) {
            return res.status(400).json({
              ok: false,
              error: `Official Facebook Graph API rejected token (HTTP ${fbRes.status}): ${
                fbData?.error?.message || 'Invalid Page Access Token.'
              }`,
            });
          }
          verifiedHandle = fbData.name || verifiedHandle;
          if (!verifiedHandle) {
            return res.status(400).json({
              ok: false,
              error: 'Please enter your Facebook Page name.',
            });
          }
          verificationMessage = `Verified live with Official Facebook Graph API (Page: ${verifiedHandle}).`;
        } else if (connectionMode === 'inbound_webhook') {
          if (!verifiedHandle) {
            return res.status(400).json({
              ok: false,
              error: 'Enter your Facebook Page name to activate Facebook Lead Ads Webhook intake.',
            });
          }
          verificationMessage = `Inbound Webhook active for Facebook (${verifiedHandle}) · POST /api/webhooks/inbound/facebook`;
        } else if (!cleanWebhookUrl) {
          return res.status(400).json({
            ok: false,
            error:
              'Enter your Facebook Page Access Token or select Instant Inbound Webhook mode.',
          });
        }
      } else if (toolId === 'google_maps') {
        const mapsKey =
          getCandidateSecret('GOOGLE_MAPS_API_KEY') ||
          (getSecretPlain('CUSTOM_LLM_API_KEY').startsWith('AIza')
            ? getSecretPlain('CUSTOM_LLM_API_KEY')
            : '');
        if (!mapsKey) {
          return res.status(400).json({
            ok: false,
            error:
              'Google Maps requires a valid Official Google / Gemini API Key (starts with AIza...). Get a key at aistudio.google.com/apikey and paste it below.',
          });
        }
        const gRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(
            mapsKey
          )}`
        );
        const gData = await gRes.json().catch(() => ({}));
        if (!gRes.ok) {
          return res.status(400).json({
            ok: false,
            error: `Official Google API rejected this key (HTTP ${gRes.status}): ${
              gData?.error?.message || 'Invalid Google API key.'
            }`,
          });
        }
        verifiedHandle =
          verifiedHandle || `Google Maps API (${maskSecret(mapsKey)})`;
        verificationMessage =
          'Verified live against Official Google APIs for Maps Grounding.';
      } else if (toolId === 'website_leads') {
        const siteDomain = (
          verifiedHandle ||
          secrets?.['WEBSITE_DOMAIN'] ||
          ''
        ).trim();
        const webhookSecret = getCandidateSecret('WEBSITE_WEBHOOK_SECRET');
        if (!siteDomain) {
          return res.status(400).json({
            ok: false,
            error:
              'Enter your real estate agency website domain or URL (e.g. https://www.youragency.com) to activate direct website lead capture.',
          });
        }
        verifiedHandle = siteDomain;
        verificationMessage = `Direct Website Lead Capture active for ${siteDomain}${
          webhookSecret ? ' (Secret Token Protected)' : ''
        }. Ready to receive leads at POST /api/webhooks/website-leads.`;
      } else if (toolId === 'google_calendar') {
        const hasVerifiedEmailDispatcher = Boolean(
          getSecretPlain('RESEND_API_KEY') ||
            getSecretPlain('BREVO_API_KEY') ||
            getSecretPlain('GMAIL_SMTP_APP_PASSWORD') ||
            vault.configs?.['gmail']?.verified
        );
        if (!hasVerifiedEmailDispatcher) {
          return res.status(400).json({
            ok: false,
            error:
              'To send .ics calendar invites without Google OAuth, first connect your Email provider (Resend, Brevo, or Gmail App Password) in the "Email & Gmail" tab.',
          });
        }
        const calEmail = (
          verifiedHandle ||
          getSecretPlain('RESEND_FROM_EMAIL') ||
          getSecretPlain('BREVO_FROM_EMAIL') ||
          getSecretPlain('GMAIL_SMTP_USER') ||
          vault.configs?.['gmail']?.accountHandle ||
          ''
        ).trim();
        if (!calEmail) {
          return res.status(400).json({
            ok: false,
            error: 'Please enter your calendar email address.',
          });
        }
        verifiedHandle = calEmail;
        verificationMessage = `Active: Brokerage Master Schedule & .ics Calendar Invite Dispatcher (${calEmail}). Emails real .ics calendar invites via your connected email provider.`;
      }

      // If an Outbound Webhook URL was provided without an Official API key, strictly validate both handle and external webhook URL
      if (!verificationMessage && cleanWebhookUrl) {
        if (!verifiedHandle) {
          return res.status(400).json({
            ok: false,
            error: `Please enter your real ${toolId.toUpperCase()} account handle or phone number (e.g. @your_instagram or +1310...) in the Account Handle box before connecting your webhook. We never generate fake handles.`,
          });
        }
        if (!cleanWebhookUrl.startsWith('http')) {
          return res.status(400).json({
            ok: false,
            error:
              'Outbound Webhook URL must start with https:// or http:// (copy the Custom Webhook URL generated inside Make.com, n8n, or Zapier).',
          });
        }
        const reqHost = (req.headers.host || '').toLowerCase();
        if (
          cleanWebhookUrl.includes('/api/webhooks/') ||
          (reqHost && cleanWebhookUrl.toLowerCase().includes(reqHost))
        ) {
          return res.status(400).json({
            ok: false,
            error:
              'You pasted your Atelier CRM Inbound URL into the Outbound Webhook box! For Outbound Webhook URL, you must paste the external webhook URL generated by Make.com (https://hook...make.com/...), n8n, or Zapier (https://hooks.zapier.com/...).',
          });
        }

        let whRes: Response;
        try {
          whRes = await fetch(cleanWebhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              event: 'atelier_webhook_verification_ping',
              channelId: toolId,
              accountHandle: verifiedHandle,
              recipient: '+13105550199',
              messageBody: `Estate Flow Ai CRM live webhook verification ping for ${verifiedHandle}`,
              timestamp: new Date().toISOString(),
            }),
          });
        } catch (err: any) {
          recordWebhookDiagnosticEvent({
            direction: 'VERIFY_PING',
            channelId: toolId,
            endpointPath: cleanWebhookUrl,
            httpStatus: 0,
            status: 'NETWORK_ERROR',
            summary: `Outbound Webhook verification failed for ${toolId}`,
            errorReason: err?.message || 'Network error',
            rawPayload: { cleanWebhookUrl, verifiedHandle },
          });
          return res.status(400).json({
            ok: false,
            error: `Could not reach Outbound Webhook URL (${cleanWebhookUrl}): ${
              err?.message || 'Network error'
            }`,
          });
        }
        if (!whRes.ok) {
          recordWebhookDiagnosticEvent({
            direction: 'VERIFY_PING',
            channelId: toolId,
            endpointPath: cleanWebhookUrl,
            httpStatus: whRes.status,
            status: 'AUTH_ERROR',
            summary: `Outbound Webhook returned HTTP ${whRes.status}`,
            errorReason: `HTTP ${whRes.status} from ${cleanWebhookUrl}. Make sure your Make.com / n8n scenario is turned ON or listening for data.`,
            rawPayload: { cleanWebhookUrl, verifiedHandle },
          });
          return res.status(400).json({
            ok: false,
            error: `Outbound Webhook endpoint returned HTTP ${whRes.status}. In Make.com, click "Run once" (or turn the scenario ON) so your Custom Webhook is actively listening, then click Verify again.`,
          });
        }
        recordWebhookDiagnosticEvent({
          direction: 'VERIFY_PING',
          channelId: toolId,
          endpointPath: cleanWebhookUrl,
          httpStatus: whRes.status,
          status: 'SUCCESS',
          summary: `Verified live Outbound Webhook (${new URL(cleanWebhookUrl).hostname}) for ${verifiedHandle}`,
          rawPayload: { cleanWebhookUrl, verifiedHandle },
        });
        verificationMessage = `Live Outbound Webhook verified (HTTP ${whRes.status} from ${new URL(cleanWebhookUrl).hostname}).`;
      }

      if (!verificationMessage) {
        return res.status(400).json({
          ok: false,
          error: `Cannot mark ${toolId.toUpperCase()} as Connected. Please provide either your Official API Key (Tab 1) or a live Make.com / n8n / Zapier Outbound Webhook URL + your real account handle (Tab 2).`,
        });
      }

      // Save strictly into this tenant's isolated AES-256-GCM encrypted vault!
      const encryptedForAccount: Record<string, string> = {};
      if (secrets && typeof secrets === 'object') {
        for (const [k, v] of Object.entries(secrets)) {
          if (typeof v === 'string' && v.trim()) {
            const enc = encryptForTenant(tenant.tenantId, v.trim());
            vault.secrets[k] = enc;
            encryptedForAccount[k] = enc;
          }
        }
      }

      vault.configs = vault.configs || {};
      const existingAccounts = Array.isArray(vault.configs[toolId]?.accounts)
        ? vault.configs[toolId]!.accounts!
        : [];
      const acctId = `acct_${toolId}_${Date.now()}`;
      const newAcct: StoredAccountRecord = {
        id: acctId,
        label: verifiedHandle || `${toolId.toUpperCase()} Account`,
        accountHandle: verifiedHandle,
        webhookUrl: (webhookUrl || '').trim(),
        isPrimary: true,
        verifiedDetail: verificationMessage,
        createdAt: new Date().toISOString(),
        authType: toolId === 'website_leads' ? 'webhook' : 'api_key',
        encryptedSecrets: encryptedForAccount,
      };

      const mergedAccounts = [
        newAcct,
        ...existingAccounts
          .filter(
            (a) =>
              a.accountHandle.toLowerCase() !== verifiedHandle.toLowerCase()
          )
          .map((a) => ({ ...a, isPrimary: false })),
      ];

      vault.configs[toolId] = {
        accountHandle: verifiedHandle,
        webhookUrl: (webhookUrl || '').trim(),
        verified: true,
        verifiedDetail: verificationMessage,
        authMethod: cleanWebhookUrl
          ? 'n8n_webhook'
          : secrets?.ULTRAMSG_TOKEN
          ? 'ultramsg_qr'
          : 'official_api',
        updatedAt: new Date().toISOString(),
        accounts: mergedAccounts,
      };
      saveTenantVault(tenant.tenantId, vault);

      const entries: Record<string, { configured: boolean; masked: string }> =
        {};
      for (const [k, encVal] of Object.entries(vault.secrets)) {
        const plain = decryptForTenant(tenant.tenantId, encVal);
        entries[k] = {
          configured: Boolean(plain.trim()),
          masked: maskSecret(plain),
        };
      }

      return res.json({
        ok: true,
        tenantId: tenant.tenantId,
        verifiedHandle,
        verificationMessage,
        accounts: mergedAccounts,
        entries,
        configs: vault.configs,
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: `Live verification failed: ${
          err?.message || 'Unable to reach provider API'
        }`,
      });
    }
  });

  // ============================================================================
  // 3b-2. MULTI-ACCOUNT MANAGEMENT (Switch Active Account / Add OAuth / Remove)
  // ============================================================================
  app.post('/api/channels/accounts/manage', (req, res) => {
    const {
      toolId,
      action,
      accountId,
      oauthEmail,
      oauthDetail,
    } = req.body as {
      toolId: string;
      action: 'set_primary' | 'remove_account' | 'register_oauth';
      accountId?: string;
      oauthEmail?: string;
      oauthDetail?: string;
    };

    const vault = loadVault();
    vault.configs = vault.configs || {};
    const cfg = vault.configs[toolId] || {
      accountHandle: '',
      webhookUrl: '',
      verified: false,
      verifiedDetail: '',
      updatedAt: new Date().toISOString(),
      accounts: [],
    };
    let accounts: StoredAccountRecord[] = Array.isArray(cfg.accounts)
      ? [...cfg.accounts]
      : [];

    if (action === 'register_oauth' && oauthEmail) {
      const cleanEmail = oauthEmail.trim();
      const acctId = `acct_oauth_${toolId}_${cleanEmail
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '_')}`;
      const newAcct: StoredAccountRecord = {
        id: acctId,
        label: `Google OAuth (${cleanEmail})`,
        accountHandle: cleanEmail,
        webhookUrl: '',
        isPrimary: true,
        verifiedDetail: oauthDetail || 'Verified Google OAuth 2.0',
        createdAt: new Date().toISOString(),
        authType: 'oauth',
      };
      accounts = [
        newAcct,
        ...accounts
          .filter(
            (a) => a.accountHandle.toLowerCase() !== cleanEmail.toLowerCase()
          )
          .map((a) => ({ ...a, isPrimary: false })),
      ];
      cfg.accountHandle = cleanEmail;
      cfg.verified = true;
      cfg.verifiedDetail = newAcct.verifiedDetail;
    } else if (action === 'set_primary' && accountId) {
      const target = accounts.find((a) => a.id === accountId);
      if (target) {
        accounts = accounts.map((a) => ({
          ...a,
          isPrimary: a.id === accountId,
        }));
        cfg.accountHandle = target.accountHandle;
        cfg.webhookUrl = target.webhookUrl || '';
        cfg.verified = true;
        cfg.verifiedDetail = target.verifiedDetail;
        // Restore this account's encrypted secrets as the active secrets
        if (target.encryptedSecrets) {
          for (const [k, encVal] of Object.entries(target.encryptedSecrets)) {
            vault.secrets[k] = encVal;
          }
        }
      }
    } else if (action === 'remove_account' && accountId) {
      accounts = accounts.filter((a) => a.id !== accountId);
      if (accounts.length > 0) {
        if (!accounts.some((a) => a.isPrimary)) {
          accounts[0].isPrimary = true;
        }
        const primary = accounts.find((a) => a.isPrimary) || accounts[0];
        cfg.accountHandle = primary.accountHandle;
        cfg.webhookUrl = primary.webhookUrl || '';
        cfg.verified = true;
        cfg.verifiedDetail = primary.verifiedDetail;
        if (primary.encryptedSecrets) {
          for (const [k, encVal] of Object.entries(primary.encryptedSecrets)) {
            vault.secrets[k] = encVal;
          }
        }
      } else {
        cfg.accountHandle = '';
        cfg.webhookUrl = '';
        cfg.verified = false;
        cfg.verifiedDetail = 'Not configured';
      }
    }

    cfg.accounts = accounts;
    cfg.updatedAt = new Date().toISOString();
    vault.configs[toolId] = cfg;
    vault.updatedAt = new Date().toISOString();
    saveVault(vault);

    return res.json({
      ok: true,
      toolId,
      config: cfg,
      configs: vault.configs,
    });
  });

  // ============================================================================
  // 3b-3. DIRECT AGENCY WEBSITE & OMNICHANNEL LEAD RECEIVER WEBHOOKS + HEALTH DIAGNOSTICS
  // ============================================================================
  const handleInboundWebhookRequest = (
    req: express.Request,
    res: express.Response,
    routeChannelId?: string
  ) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const rawBody =
      req.body && typeof req.body === 'object' ? req.body : ({} as any);
    const endpointPath = `POST ${req.path}`;
    const receivedKeys = Object.keys(rawBody);
    const expectedKeys = [
      'name (or fullName / first_name / data.pushname)',
      'email (or buyer_email)',
      'phone (or phone_number / whatsapp_phone / data.from)',
      'propertyInterest (optional)',
      'budget (optional)',
    ];

    // Determine target channel from URL param or payload source
    const rawSource = String(rawBody.source || '').toLowerCase();
    const inferredChannel =
      routeChannelId ||
      (rawSource.includes('whatsapp') || rawBody?.data?.from
        ? 'whatsapp'
        : rawSource.includes('instagram')
        ? 'instagram'
        : rawSource.includes('facebook')
        ? 'facebook'
        : rawSource.includes('telnyx') || rawSource.includes('sms')
        ? 'telnyx'
        : 'website_leads');

    const configuredSecret = getSecretPlain('WEBSITE_WEBHOOK_SECRET');
    const providedSecret =
      (req.headers['x-webhook-secret'] as string) ||
      rawBody.webhookSecret ||
      '';

    if (
      configuredSecret &&
      providedSecret &&
      configuredSecret !== String(providedSecret).trim()
    ) {
      const errReason =
        'Header X-Webhook-Secret (or body.webhookSecret) does not match the configured WEBSITE_WEBHOOK_SECRET in your vault.';
      recordWebhookDiagnosticEvent({
        direction: 'INBOUND',
        channelId: inferredChannel,
        endpointPath,
        httpStatus: 401,
        status: 'AUTH_ERROR',
        summary: 'Rejected Inbound Webhook: Invalid X-Webhook-Secret',
        errorReason: errReason,
        rawPayload: rawBody,
        receivedKeys,
        expectedKeys,
      });
      return res.status(401).json({
        ok: false,
        error: 'Invalid X-Webhook-Secret for Agency Website Lead Receiver.',
        diagnostic: errReason,
      });
    }

    // Normalize across standard JSON, Zorcha ({ instagram_username, dm_text, comment_text, mobile }), Ultramsg ({ data: { from, pushname, body } }), ManyChat ({ first_name, last_name, whatsapp_phone }), and Meta/Zapier ({ full_name, phone_number })
    const nestedData =
      rawBody.data && typeof rawBody.data === 'object' ? rawBody.data : {};
    const zorchaHandleRaw = String(
      rawBody.instagram_username ||
        rawBody.ig_username ||
        rawBody.username ||
        nestedData.instagram_username ||
        nestedData.username ||
        ''
    ).trim();
    const cleanName = String(
      rawBody.name ||
        rawBody.fullName ||
        rawBody.full_name ||
        rawBody.subscriber_name ||
        (rawBody.first_name
          ? `${rawBody.first_name} ${rawBody.last_name || ''}`.trim()
          : '') ||
        nestedData.pushname ||
        nestedData.notifyName ||
        (zorchaHandleRaw ? `@${zorchaHandleRaw.replace(/^@/, '')}` : '') ||
        ''
    ).trim();

    const cleanEmail = String(
      rawBody.email || rawBody.buyer_email || nestedData.email || ''
    ).trim();

    const cleanPhone = String(
      rawBody.phone ||
        rawBody.phone_number ||
        rawBody.mobile ||
        rawBody.whatsapp_phone ||
        nestedData.from ||
        nestedData.author ||
        (zorchaHandleRaw ? `@${zorchaHandleRaw.replace(/^@/, '')}` : '') ||
        ''
    )
      .replace(/@c\.us$/i, '')
      .trim();

    if (!cleanName && !cleanEmail && !cleanPhone) {
      const errReason =
        receivedKeys.length === 0
          ? 'Empty JSON payload ({}) received. External provider sent a POST request with an empty body or wrong Content-Type header (must be application/json).'
          : `Malformed payload: Missing required contact identifier. Expected at least one of [name, fullName, email, phone, data.from], but external provider only sent keys: [${receivedKeys.join(
              ', '
            )}].`;

      recordWebhookDiagnosticEvent({
        direction: 'INBOUND',
        channelId: inferredChannel,
        endpointPath,
        httpStatus: 400,
        status: 'PAYLOAD_ERROR',
        summary: `Payload Schema Mismatch on ${endpointPath}`,
        errorReason: errReason,
        rawPayload: rawBody,
        receivedKeys,
        expectedKeys,
      });

      return res.status(400).json({
        ok: false,
        error:
          'Webhook lead payload must include at least name, email, or phone.',
        diagnostic: errReason,
        receivedKeys,
        expectedKeys,
      });
    }

    const vault = loadVault();
    const domainLabel =
      String(rawBody.websiteDomain || '').trim() ||
      vault.configs?.[inferredChannel]?.accountHandle ||
      vault.configs?.['website_leads']?.accountHandle ||
      (inferredChannel === 'whatsapp'
        ? 'WhatsApp Business'
        : inferredChannel === 'instagram'
        ? 'Instagram DM'
        : inferredChannel === 'facebook'
        ? 'Facebook Lead Ads'
        : inferredChannel === 'telnyx'
        ? 'Telnyx Voice / SMS'
        : 'Agency Website');

    const sourceDisplay =
      String(rawBody.source || '').trim() ||
      (inferredChannel === 'website_leads'
        ? `Website (${domainLabel.replace(/^https?:\/\//, '')})`
        : domainLabel);

    const newLead: InboundWebsiteLeadRecord = {
      id: `weblead-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName || `Inbound ${sourceDisplay} Lead`,
      email: cleanEmail || 'inquiry@website-lead.com',
      phone: cleanPhone || 'Not provided',
      source: sourceDisplay,
      budget: String(rawBody.budget || '$5,000,000').trim(),
      timeline: String(rawBody.timeline || '30 Days').trim(),
      propertyInterest: String(
        rawBody.propertyInterest ||
          rawBody.listingTitle ||
          nestedData.body ||
          'Villa Solaris Promontory'
      )
        .slice(0, 120)
        .trim(),
      qualificationScore: 93,
      status: 'AI Qualified',
      assignedEmployeeId: 'marcus',
      notes:
        String(rawBody.message || rawBody.notes || nestedData.body || '').trim() ||
        `Received via ${endpointPath} (${domainLabel}). Auto-qualified by Marcus Thorne.`,
      websiteDomain: domainLabel,
      receivedAtIso: new Date().toISOString(),
    };

    inboundWebsiteLeads.unshift(newLead);
    if (inboundWebsiteLeads.length > 50) {
      inboundWebsiteLeads.pop();
    }

    recordWebhookDiagnosticEvent({
      direction: 'INBOUND',
      channelId: inferredChannel,
      endpointPath,
      httpStatus: 200,
      status: 'SUCCESS',
      summary: `Synced Lead "${newLead.name}" (${newLead.phone !== 'Not provided' ? newLead.phone : newLead.email}) into CRM`,
      rawPayload: rawBody,
      receivedKeys,
      expectedKeys,
    });

    // Directly email website enquiries to the admin mailbox
    if (inferredChannel === 'website_leads') {
      const portalState = loadB2BPortalState();
      if (portalState.settings.autoEmailWebLeads !== false) {
        const adminTargetEmail =
          portalState.settings.notificationEmail ||
          getSecretPlain('RESEND_FROM_EMAIL') ||
          getSecretPlain('BREVO_FROM_EMAIL') ||
          getSecretPlain('GMAIL_SMTP_USER') ||
          'khushi4762@gmail.com';
        void dispatchInternalEmailNotification(
          adminTargetEmail,
          `New Website Enquiry: ${newLead.name} (${newLead.propertyInterest})`,
          `A new website enquiry was received and added to your CRM.\n\n` +
            `Name: ${newLead.name}\n` +
            `Email: ${newLead.email}\n` +
            `Phone / WhatsApp: ${newLead.phone}\n` +
            `Property Interest: ${newLead.propertyInterest}\n` +
            `Budget: ${newLead.budget}\n` +
            `Source: ${newLead.source}\n` +
            `Received At: ${newLead.receivedAtIso}\n\n` +
            `Message / Notes:\n${newLead.notes}\n`,
          newLead.email && newLead.email.includes('@') ? newLead.email : undefined
        );
      }
    }

    // Optional autonomous AI buyer qualification call if autoDialNewLeads is enabled
    const targetTenantId = String(
      req.query?.tenantId || rawBody.tenantId || 'admin_default'
    )
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_') || 'admin_default';
    const tenantVault = loadTenantVault(targetTenantId) as any;
    const voicePlaybook = tenantVault?.configs?.voice_negotiation_playbook;
    if (
      voicePlaybook?.autoDialNewLeads === true &&
      newLead.phone &&
      newLead.phone !== 'Not provided'
    ) {
      const envUrl = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
        .split(',')[0]
        .trim();
      const host = String(
        req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000'
      )
        .split(',')[0]
        .trim();
      const baseUrl =
        envUrl && envUrl.startsWith('http') && !envUrl.includes('MY_APP_URL')
          ? envUrl
          : `${proto}://${host}`;

      void triggerAutonomousOutboundCall({
        tenantId: targetTenantId,
        baseUrl,
        lead: newLead,
        property: {
          title: newLead.propertyInterest,
          price: newLead.budget,
        },
        triggerSource: `Auto-Dial (${sourceDisplay})`,
      }).then((dialResult) => {
        recordWebhookDiagnosticEvent({
          direction: 'OUTBOUND',
          channelId: dialResult.call?.callMode === 'Telnyx Phone' ? 'telnyx' : 'voice_qualifier',
          endpointPath: 'AUTO_DIAL_TRIGGER',
          httpStatus: dialResult.ok ? 200 : 400,
          status: dialResult.ok ? 'SUCCESS' : 'PAYLOAD_ERROR',
          summary: dialResult.ok
            ? `Auto-dialed ${newLead.name} (${newLead.phone}) via ${dialResult.call?.callMode}`
            : `Auto-dial skipped for ${newLead.name}: ${dialResult.error}`,
          errorReason: dialResult.ok ? undefined : dialResult.error,
        });
      });
    }

    return res.json({
      ok: true,
      lead: newLead,
      endpointPath,
      autoDialQueued: Boolean(voicePlaybook?.autoDialNewLeads === true),
      message: `Lead "${newLead.name}" captured via ${endpointPath} and routed to AI Lead Manager Marcus Thorne.`,
    });
  };

  app.options('/api/webhooks/website-leads', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, X-Webhook-Secret'
    );
    res.sendStatus(204);
  });

  app.options('/api/webhooks/inbound/:channelId', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, X-Webhook-Secret'
    );
    res.sendStatus(204);
  });

  app.post('/api/webhooks/website-leads', (req, res) =>
    handleInboundWebhookRequest(req, res)
  );

  app.post('/api/channels/test-inbound', (req, res) => {
    const tenant = resolveRequestTenant(req);
    const channelId = String(req.body?.channelId || 'website_leads').toLowerCase();
    const accountHandle = String(req.body?.accountHandle || '').trim();

    const samples: Record<
      string,
      { name: string; email: string; phone: string; source: string; propertyInterest: string; budget: string; notes: string }
    > = {
      whatsapp: {
        name: 'Aarav Mehta',
        email: 'aarav.mehta@example.com',
        phone: '+91 98201 44910',
        source: 'WhatsApp Business',
        propertyInterest: 'Villa Solaris Promontory',
        budget: '$5,200,000',
        notes: `WhatsApp test inquiry sent to ${accountHandle || 'WhatsApp Business'}: "Hi, is Saturday 4 PM available for a private viewing?"`,
      },
      instagram: {
        name: 'Sora Takahashi',
        email: 'sora@studio-kengo.io',
        phone: '@sora_takahashi',
        source: 'Instagram DM',
        propertyInterest: 'The Mercer Cast-Iron Penthouse',
        budget: '$7,800,000',
        notes: `Instagram DM test inquiry to ${accountHandle || '@instagram'}: "Saw your reel — please share floorplan & pricing."`,
      },
      facebook: {
        name: 'Devon Mercer',
        email: 'devon.mercer@example.com',
        phone: '+1 415 990 1122',
        source: 'Facebook Lead Ads',
        propertyInterest: 'Point Dume Sanctuary',
        budget: '$6,400,000',
        notes: `Facebook Lead Form test submission on ${accountHandle || 'Facebook Page'}: Requested private brochure & broker callback.`,
      },
      website_leads: {
        name: 'Clara Lindholm',
        email: 'clara.lindholm@example.com',
        phone: '+1 310 555 0194',
        source: accountHandle ? `Website (${accountHandle})` : 'Agency Website',
        propertyInterest: 'Villa Solaris Promontory',
        budget: '$8,900,000',
        notes: `Website inquiry test captured from ${accountHandle || 'agency website form'}.`,
      },
      telnyx: {
        name: 'Marcus Bell',
        email: 'marcus.bell@example.com',
        phone: '+1 310 555 0144',
        source: 'Telnyx SMS',
        propertyInterest: 'Beverly Crest Modern Estate',
        budget: '$4,950,000',
        notes: `Inbound SMS test to ${accountHandle || 'Telnyx Number'}: "Interested in touring this weekend."`,
      },
    };

    const sample = samples[channelId] || samples.website_leads;
    const leadRecord: InboundWebsiteLeadRecord = {
      id: `test_${channelId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: sample.name,
      email: sample.email,
      phone: sample.phone,
      source: sample.source,
      budget: sample.budget,
      timeline: 'Immediate',
      propertyInterest: sample.propertyInterest,
      qualificationScore: 93,
      status: 'AI Qualified',
      assignedEmployeeId: 'marcus',
      notes: sample.notes,
      websiteDomain: accountHandle || sample.source,
      receivedAtIso: new Date().toISOString(),
    };

    appendLeadToTenantWorkspace(tenant.tenantId, leadRecord);
    if (tenant.tenantId === 'admin_default') {
      inboundWebsiteLeads.unshift(leadRecord);
      if (inboundWebsiteLeads.length > 100) inboundWebsiteLeads.pop();
    }

    recordWebhookDiagnosticEvent({
      direction: 'INBOUND',
      channelId,
      endpointPath: `POST /api/webhooks/inbound/${channelId}`,
      httpStatus: 200,
      status: 'SUCCESS',
      summary: `Test lead "${leadRecord.name}" delivered via ${sample.source}`,
      rawPayload: leadRecord,
    });

    return res.json({
      ok: true,
      lead: leadRecord,
      message: `Test ${sample.source} lead "${leadRecord.name}" delivered straight into your CRM table.`,
    });
  });

  app.post('/api/webhooks/inbound/:channelId', (req, res) =>
    handleInboundWebhookRequest(
      req,
      res,
      String(req.params.channelId || 'website_leads').toLowerCase()
    )
  );

  app.get('/api/webhooks/website-leads', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const tenant = resolveRequestTenant(req);
    const tenantWs = loadTenantWorkspace(tenant.tenantId);
    const tenantCapturedLeads = Array.isArray(tenantWs?.leads) ? tenantWs.leads : [];

    // Strict per-tenant isolation: non-admin tenants ONLY see leads inside their own tenant workspace
    if (tenant.tenantId !== 'admin_default') {
      return res.json({
        ok: true,
        leads: tenantCapturedLeads,
      });
    }

    const mergedById = new Map<string, any>();
    for (const item of [...tenantCapturedLeads, ...inboundWebsiteLeads]) {
      if (item?.id && !mergedById.has(item.id)) {
        mergedById.set(item.id, item);
      }
    }
    return res.json({
      ok: true,
      leads: Array.from(mergedById.values()).slice(0, 100),
    });
  });

  // 3b-4. WEBHOOK HEALTH & DIAGNOSTIC VISUALIZER ENDPOINTS
  app.get('/api/webhooks/health', (_req, res) => {
    const vault = loadVault();
    const endpointSpecs = [
      {
        channelId: 'website_leads',
        channelName: 'Agency Website Leads',
        inboundPath: '/api/webhooks/website-leads',
        alternatePath: '/api/webhooks/inbound/website_leads',
        method: 'POST',
        expectedProviders:
          'Elementor, Webflow, WordPress, Typeform, Make.com, Zapier',
        requiredFields: ['name (or fullName)', 'email', 'phone'],
        optionalFields: [
          'propertyInterest',
          'budget',
          'timeline',
          'notes',
          'websiteDomain',
        ],
        samplePayload: {
          name: 'Henrik Lindqvist',
          email: 'henrik@nordiccapital.se',
          phone: '+13105550199',
          budget: '$14,850,000',
          propertyInterest: 'Villa Solaris Promontory',
          source: 'Agency Website',
        },
      },
      {
        channelId: 'whatsapp',
        channelName: 'WhatsApp Business',
        inboundPath: '/api/webhooks/inbound/whatsapp',
        alternatePath: '/api/webhooks/website-leads',
        method: 'POST',
        expectedProviders:
          'Ultramsg Webhook, Wati, ManyChat, Make.com, Zapier',
        requiredFields: [
          'name (or data.pushname / first_name)',
          'phone (or data.from / whatsapp_phone)',
        ],
        optionalFields: ['propertyInterest (or data.body)', 'budget', 'email'],
        samplePayload: {
          name: 'Aarav Singhania',
          phone: '+919820144910',
          propertyInterest: 'The Mercer Penthouse',
          budget: '$9,450,000',
          source: 'WhatsApp Business',
        },
      },
      {
        channelId: 'instagram',
        channelName: 'Instagram DM & Zorcha Automation',
        inboundPath: '/api/webhooks/zorcha/instagram/<your-tenant-token>',
        alternatePath: '/api/webhooks/inbound/instagram',
        method: 'POST',
        expectedProviders:
          'Zorcha Flow Builder (Recommended), ManyChat Instagram Automation, Make.com, Zapier',
        requiredFields: [
          'instagram_username (or name / first_name)',
          'phone (or email / message)',
        ],
        optionalFields: [
          'keyword',
          'flow_name',
          'trigger_type',
          'propertyInterest',
          'budget',
          'notes',
        ],
        samplePayload: {
          instagram_username: '@sora_takahashi',
          name: 'Sora Takahashi',
          email: 'sora@studio-kengo.io',
          phone: '+19174428810',
          keyword: 'BROCHURE',
          flow_name: 'Reel Comment-to-DM Capture',
          message: 'Commented BROCHURE on The Mercer Cast-Iron Penthouse reel',
          propertyInterest: 'The Mercer Cast-Iron Penthouse',
          source: 'Instagram (Zorcha)',
        },
      },
      {
        channelId: 'facebook',
        channelName: 'Facebook Lead Ads',
        inboundPath: '/api/webhooks/inbound/facebook',
        alternatePath: '/api/webhooks/website-leads',
        method: 'POST',
        expectedProviders:
          'Make.com Facebook Lead Ads Module, Zapier Lead Ads, LeadBridge',
        requiredFields: ['name (or full_name)', 'email', 'phone (or phone_number)'],
        optionalFields: ['propertyInterest', 'budget', 'timeline'],
        samplePayload: {
          full_name: 'Devon Mercer',
          email: 'dmercer@apexsovereign.vc',
          phone_number: '+14159901122',
          propertyInterest: 'Point Dume Sanctuary',
          source: 'Facebook Lead Ads',
        },
      },
      {
        channelId: 'telnyx',
        channelName: 'Telnyx Voice & SMS',
        inboundPath: '/api/webhooks/inbound/telnyx',
        alternatePath: '/api/webhooks/website-leads',
        method: 'POST',
        expectedProviders: 'Telnyx Inbound Webhook, Vapi, Bland AI, Make.com',
        requiredFields: ['phone (or data.from)', 'name (optional)'],
        optionalFields: ['notes (or data.body)', 'propertyInterest'],
        samplePayload: {
          name: 'Inbound SMS Buyer',
          phone: '+13105550144',
          notes: 'Interested in scheduling a Saturday tour at Villa Solaris',
          source: 'Telnyx SMS',
        },
      },
    ];

    const diagnostics = endpointSpecs.map((spec) => {
      const cfg = vault.configs?.[spec.channelId];
      const stat = webhookHealthState.channelStats[spec.channelId] || {
        channelId: spec.channelId,
        lastInboundAtIso: null,
        lastOutboundAtIso: null,
        lastErrorAtIso: null,
        lastErrorDetail: null,
        inboundCount: 0,
        outboundCount: 0,
        errorCount: 0,
      };
      const isConnected = Boolean(cfg?.verified);

      let syncStatus:
        | 'HEALTHY_SYNCING'
        | 'CONNECTED_NO_INBOUND_YET'
        | 'PAYLOAD_ERROR_DETECTED'
        | 'NOT_CONNECTED' = 'NOT_CONNECTED';
      let diagnosisExplanation = '';

      if (
        stat.lastErrorAtIso &&
        (!stat.lastInboundAtIso ||
          stat.lastErrorAtIso >= stat.lastInboundAtIso)
      ) {
        syncStatus = 'PAYLOAD_ERROR_DETECTED';
        diagnosisExplanation = `External provider reached ${spec.inboundPath}, but the last payload failed validation: ${stat.lastErrorDetail}`;
      } else if (isConnected && stat.inboundCount > 0) {
        syncStatus = 'HEALTHY_SYNCING';
        diagnosisExplanation = `Credentials verified AND inbound webhooks are actively syncing (${stat.inboundCount} received).`;
      } else if (isConnected && stat.inboundCount === 0) {
        syncStatus = 'CONNECTED_NO_INBOUND_YET';
        diagnosisExplanation = `Why it shows "Connected" without syncing data: Your outbound credentials (${
          cfg?.accountHandle || 'API / Webhook'
        }) are verified for sending, but the external provider (${
          spec.expectedProviders
        }) has sent 0 POST requests to ${
          spec.inboundPath
        }. Paste ${spec.inboundPath} into your provider's webhook settings.`;
      } else if (!isConnected && stat.inboundCount > 0) {
        syncStatus = 'HEALTHY_SYNCING';
        diagnosisExplanation = `Inbound webhooks ARE arriving at ${spec.inboundPath} (${stat.inboundCount} received), even though outbound credentials are not connected yet.`;
      } else {
        syncStatus = 'NOT_CONNECTED';
        diagnosisExplanation = `Channel is not connected and 0 inbound webhooks have been received at ${spec.inboundPath}.`;
      }

      return {
        ...spec,
        connected: isConnected,
        accountHandle: cfg?.accountHandle || '',
        verifiedDetail: cfg?.verifiedDetail || '',
        outboundWebhookUrl: cfg?.webhookUrl || '',
        stat,
        syncStatus,
        diagnosisExplanation,
      };
    });

    return res.json({
      ok: true,
      lastReceivedAtIso: webhookHealthState.lastReceivedAtIso,
      lastErrorAtIso: webhookHealthState.lastErrorAtIso,
      totalInboundReceived: webhookHealthState.totalInboundReceived,
      totalInboundRejected: webhookHealthState.totalInboundRejected,
      totalOutboundDispatched: webhookHealthState.totalOutboundDispatched,
      totalOutboundFailed: webhookHealthState.totalOutboundFailed,
      diagnostics,
      recentLogs: webhookHealthState.recentLogs,
    });
  });

  app.post('/api/webhooks/health/clear', (_req, res) => {
    webhookHealthState.recentLogs = [];
    webhookHealthState.lastErrorAtIso = null;
    for (const ch of Object.values(webhookHealthState.channelStats)) {
      ch.lastErrorAtIso = null;
      ch.lastErrorDetail = null;
      ch.errorCount = 0;
    }
    return res.json({ ok: true });
  });

  // 3c. Live API Key Auto-Detection & Real-Time Model Fetching Endpoint
  app.post('/api/ai/discover-models', async (req, res) => {
    const tenant = resolveRequestTenant(req);
    const { apiKey, preferredProvider, customBaseUrl } = req.body as {
      apiKey?: string;
      preferredProvider?: SupportedLlmProvider;
      customBaseUrl?: string;
    };

    const tenantSavedKey = getTenantSecretPlain(
      tenant.tenantId,
      'CUSTOM_LLM_API_KEY'
    );
    const legacySavedKey =
      tenant.tenantId === 'admin_default'
        ? getSecretPlain('CUSTOM_LLM_API_KEY')
        : '';
    const trimmedKey =
      (apiKey || '').trim() || tenantSavedKey || legacySavedKey;
    if (!trimmedKey) {
      return res.status(400).json({
        ok: false,
        error: 'Paste an API key first to detect the provider and fetch models.',
      });
    }

    const isNonChatModel = (id: string) => {
      const lower = id.toLowerCase();
      return (
        lower.includes('embed') ||
        lower.includes('whisper') ||
        lower.includes('tts') ||
        lower.includes('dall-e') ||
        lower.includes('moderation') ||
        lower.includes('babbage') ||
        lower.includes('davinci') ||
        lower.includes('canary') ||
        lower.includes('guard') ||
        lower.includes('audio') ||
        lower.includes('realtime') ||
        lower.includes('transcribe') ||
        lower.includes('aqa') ||
        lower.includes('imagen') ||
        lower.includes('veo') ||
        lower.includes('nvclip') ||
        lower.includes('detector') ||
        lower.includes('gliner') ||
        lower.includes('-pii') ||
        lower.includes('starcoder') ||
        lower.includes('decider') ||
        lower.includes('calibration') ||
        lower.includes('rerank') ||
        lower.includes('retriever') ||
        lower.includes('translate')
      );
    };

    async function probeOpenAiCompatibleModels(
      providerId: SupportedLlmProvider,
      providerLabel: string,
      modelsUrl: string,
      key: string
    ): Promise<{
      provider: SupportedLlmProvider;
      providerName: string;
      models: string[];
    } | null> {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6500);
        const resp = await fetch(modelsUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${key}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!resp.ok) return null;
        const data = await resp.json().catch(() => null);
        const rawList: any[] = Array.isArray(data?.data)
          ? data.data
          : Array.isArray(data?.models)
          ? data.models
          : [];
        const modelIds = rawList
          .map((item: any) =>
            typeof item === 'string' ? item : item?.id || item?.name || ''
          )
          .filter((id: string) => Boolean(id) && !isNonChatModel(id));

        if (modelIds.length === 0) return null;
        return {
          provider: providerId,
          providerName: providerLabel,
          models: modelIds,
        };
      } catch {
        return null;
      }
    }

    async function probeAnthropicModels(key: string) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6500);
        const resp = await fetch('https://api.anthropic.com/v1/models', {
          method: 'GET',
          headers: {
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
          },
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!resp.ok) return null;
        const data = await resp.json().catch(() => null);
        const rawList: any[] = Array.isArray(data?.data) ? data.data : [];
        const modelIds = rawList
          .map((m: any) => m?.id || '')
          .filter(Boolean);
        if (modelIds.length === 0) return null;
        return {
          provider: 'anthropic' as SupportedLlmProvider,
          providerName: 'Claude (Anthropic)',
          models: modelIds,
        };
      } catch {
        return null;
      }
    }

    async function probeGeminiModels(key: string) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6500);
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(
            key
          )}`,
          {
            method: 'GET',
            signal: controller.signal,
          }
        );
        clearTimeout(timer);
        if (!resp.ok) return null;
        const data = await resp.json().catch(() => null);
        const rawModels: any[] = Array.isArray(data?.models) ? data.models : [];
        const modelIds = rawModels
          .filter(
            (m: any) =>
              Array.isArray(m?.supportedGenerationMethods) &&
              m.supportedGenerationMethods.includes('generateContent')
          )
          .map((m: any) => String(m.name || '').replace(/^models\//, ''))
          .filter((id: string) => Boolean(id) && !isNonChatModel(id));

        if (modelIds.length === 0) return null;
        return {
          provider: 'gemini' as SupportedLlmProvider,
          providerName: 'Google Gemini',
          models: modelIds,
        };
      } catch {
        return null;
      }
    }

    async function probeOpenRouterWithAuth(key: string): Promise<{
      provider: SupportedLlmProvider;
      providerName: string;
      models: string[];
      resolvedBaseUrl: string;
    } | null> {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const authResp = await fetch('https://openrouter.ai/api/v1/auth/key', {
          method: 'GET',
          headers: { Authorization: `Bearer ${key}` },
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!authResp.ok) return null;
        const modelsRes = await probeOpenAiCompatibleModels(
          'custom',
          'OpenRouter',
          'https://openrouter.ai/api/v1/models',
          key
        );
        if (!modelsRes) return null;
        return {
          ...modelsRes,
          resolvedBaseUrl: 'https://openrouter.ai/api/v1',
        };
      } catch {
        return null;
      }
    }

    async function probeNvidiaModels(key: string): Promise<{
      provider: SupportedLlmProvider;
      providerName: string;
      models: string[];
    } | null> {
      try {
        const modelsRes = await probeOpenAiCompatibleModels(
          'nvidia',
          'NVIDIA NIM',
          'https://integrate.api.nvidia.com/v1/models',
          key
        );
        const candidateModels =
          modelsRes?.models && modelsRes.models.length > 0
            ? modelsRes.models
            : PROVIDER_FALLBACK_MODELS.nvidia;

        const probeCandidates = [
          candidateModels.find((m) => m.includes('nemotron-3.5-lightning')),
          candidateModels.find((m) => m.includes('gemma-3-12b-it')),
          candidateModels.find((m) => m.includes('gemma-3-4b-it')),
          candidateModels.find((m) => m.includes('qwen')),
          candidateModels[0],
        ].filter((m, idx, arr): m is string => Boolean(m) && arr.indexOf(m) === idx);

        let authenticated = false;
        for (const probeModel of probeCandidates.slice(0, 2)) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 7000);
          try {
            const authCheck = await fetch(
              'https://integrate.api.nvidia.com/v1/chat/completions',
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${key}`,
                },
                body: JSON.stringify({
                  model: probeModel,
                  messages: [{ role: 'user', content: 'ok' }],
                  max_tokens: 1,
                }),
                signal: controller.signal,
              }
            );
            clearTimeout(timer);
            if (authCheck.status === 401 || authCheck.status === 403) {
              return null;
            }
            if (authCheck.ok || authCheck.status === 429) {
              authenticated = true;
              break;
            }
          } catch {
            clearTimeout(timer);
          }
        }

        if (!authenticated) {
          return null;
        }

        return {
          provider: 'nvidia',
          providerName: 'NVIDIA NIM',
          models: candidateModels,
        };
      } catch {
        return null;
      }
    }

    async function probePerplexityKey(key: string): Promise<{
      provider: SupportedLlmProvider;
      providerName: string;
      models: string[];
      resolvedBaseUrl: string;
    } | null> {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6500);
        const resp = await fetch('https://api.perplexity.ai/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            model: 'sonar',
            messages: [{ role: 'user', content: 'hi' }],
            max_tokens: 1,
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!resp.ok) return null;
        return {
          provider: 'custom',
          providerName: 'Perplexity Sonar',
          models: ['sonar', 'sonar-pro', 'sonar-reasoning', 'sonar-reasoning-pro'],
          resolvedBaseUrl: 'https://api.perplexity.ai',
        };
      } catch {
        return null;
      }
    }

    async function probeHuggingFaceWithAuth(key: string): Promise<{
      provider: SupportedLlmProvider;
      providerName: string;
      models: string[];
      resolvedBaseUrl: string;
    } | null> {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const whoResp = await fetch('https://huggingface.co/api/whoami-v2', {
          method: 'GET',
          headers: { Authorization: `Bearer ${key}` },
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!whoResp.ok) return null;
        const modelsRes = await probeOpenAiCompatibleModels(
          'custom',
          'Hugging Face',
          'https://router.huggingface.co/v1/models',
          key
        );
        if (!modelsRes) return null;
        return {
          ...modelsRes,
          resolvedBaseUrl: 'https://router.huggingface.co/v1',
        };
      } catch {
        return null;
      }
    }

    async function probeSambaNovaWithAuth(key: string): Promise<{
      provider: SupportedLlmProvider;
      providerName: string;
      models: string[];
      resolvedBaseUrl: string;
    } | null> {
      try {
        const modelsRes = await probeOpenAiCompatibleModels(
          'custom',
          'SambaNova',
          'https://api.sambanova.ai/v1/models',
          key
        );
        if (!modelsRes || modelsRes.models.length === 0) return null;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6500);
        const authCheck = await fetch(
          'https://api.sambanova.ai/v1/chat/completions',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${key}`,
            },
            body: JSON.stringify({
              model: modelsRes.models[0],
              messages: [{ role: 'user', content: 'ok' }],
              max_tokens: 1,
            }),
            signal: controller.signal,
          }
        );
        clearTimeout(timer);
        if (authCheck.status === 401 || authCheck.status === 403) {
          return null;
        }
        if (!authCheck.ok && authCheck.status !== 429) {
          return null;
        }
        return {
          ...modelsRes,
          resolvedBaseUrl: 'https://api.sambanova.ai/v1',
        };
      } catch {
        return null;
      }
    }

    try {
      let result: {
        provider: SupportedLlmProvider;
        providerName: string;
        models: string[];
        resolvedBaseUrl?: string;
      } | null = null;

      // 1. Prioritize explicit API key prefixes BEFORE any stale customBaseUrl or fallback
      let hasKnownPrefix = true;
      if (trimmedKey.startsWith('nvapi-')) {
        result = await probeNvidiaModels(trimmedKey);
      } else if (trimmedKey.startsWith('gsk_')) {
        result = await probeOpenAiCompatibleModels(
          'groq',
          'Groq (LPU Cloud)',
          'https://api.groq.com/openai/v1/models',
          trimmedKey
        );
      } else if (trimmedKey.startsWith('sk-ant-')) {
        result = await probeAnthropicModels(trimmedKey);
      } else if (trimmedKey.startsWith('xai-')) {
        result = await probeOpenAiCompatibleModels(
          'xai',
          'Grok (xAI)',
          'https://api.x.ai/v1/models',
          trimmedKey
        );
      } else if (trimmedKey.startsWith('AIza')) {
        result = await probeGeminiModels(trimmedKey);
      } else if (trimmedKey.startsWith('sk-or-')) {
        result = await probeOpenRouterWithAuth(trimmedKey);
      } else if (trimmedKey.startsWith('fw_')) {
        const fwRes = await probeOpenAiCompatibleModels(
          'custom',
          'Fireworks AI',
          'https://api.fireworks.ai/inference/v1/models',
          trimmedKey
        );
        if (fwRes) {
          result = { ...fwRes, resolvedBaseUrl: 'https://api.fireworks.ai/inference/v1' };
        }
      } else if (trimmedKey.startsWith('csk-')) {
        const csRes = await probeOpenAiCompatibleModels(
          'custom',
          'Cerebras',
          'https://api.cerebras.ai/v1/models',
          trimmedKey
        );
        if (csRes) {
          result = { ...csRes, resolvedBaseUrl: 'https://api.cerebras.ai/v1' };
        }
      } else if (trimmedKey.startsWith('tgp_v1_')) {
        const tgRes = await probeOpenAiCompatibleModels(
          'custom',
          'Together AI',
          'https://api.together.xyz/v1/models',
          trimmedKey
        );
        if (tgRes) {
          result = { ...tgRes, resolvedBaseUrl: 'https://api.together.xyz/v1' };
        }
      } else if (trimmedKey.startsWith('hf_')) {
        result = await probeHuggingFaceWithAuth(trimmedKey);
      } else if (trimmedKey.startsWith('pplx-')) {
        result = await probePerplexityKey(trimmedKey);
      } else {
        hasKnownPrefix = false;
      }

      // 2. Check customBaseUrl only when no deterministic prefix matched
      if (!hasKnownPrefix && !result && customBaseUrl && customBaseUrl.trim().startsWith('http')) {
        const cleanBase = customBaseUrl
          .trim()
          .replace(/\/chat\/completions\/?$/, '')
          .replace(/\/+$/, '');
        if (cleanBase.includes('openrouter.ai')) {
          result = await probeOpenRouterWithAuth(trimmedKey);
        } else if (cleanBase.includes('sambanova.ai')) {
          result = await probeSambaNovaWithAuth(trimmedKey);
        } else if (cleanBase.includes('huggingface.co')) {
          result = await probeHuggingFaceWithAuth(trimmedKey);
        } else if (cleanBase.includes('nvidia.com')) {
          result = await probeNvidiaModels(trimmedKey);
        } else {
          const customRes = await probeOpenAiCompatibleModels(
            'custom',
            'Custom OpenAI-Compatible Provider',
            `${cleanBase}/models`,
            trimmedKey
          );
          if (customRes) {
            // Confirm /models is not an unauthenticated public catalog
            const publicCheck = await fetch(`${cleanBase}/models`).catch(() => null);
            if (publicCheck && publicCheck.ok) {
              const authPing = await fetch(`${cleanBase}/chat/completions`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${trimmedKey}`,
                },
                body: JSON.stringify({
                  model: customRes.models[0],
                  messages: [{ role: 'user', content: 'ok' }],
                  max_tokens: 1,
                }),
              }).catch(() => null);
              if (authPing && (authPing.ok || authPing.status === 429)) {
                result = { ...customRes, resolvedBaseUrl: cleanBase };
              }
            } else {
              result = { ...customRes, resolvedBaseUrl: cleanBase };
            }
          }
        }
      }

      // 3. Universal multi-provider auto-detection across all major endpoints (only if key has no known deterministic prefix)
      if (!hasKnownPrefix && !result) {
        const withBase = async (
          providerId: SupportedLlmProvider,
          label: string,
          modelsUrl: string,
          baseUrl?: string
        ) => {
          const r = await probeOpenAiCompatibleModels(providerId, label, modelsUrl, trimmedKey);
          return r ? { ...r, resolvedBaseUrl: baseUrl || '' } : null;
        };

        const probes = await Promise.all([
          withBase('openai', 'ChatGPT (OpenAI)', 'https://api.openai.com/v1/models'),
          withBase('deepseek', 'DeepSeek', 'https://api.deepseek.com/models'),
          withBase('groq', 'Groq (LPU Cloud)', 'https://api.groq.com/openai/v1/models'),
          withBase('xai', 'Grok (xAI)', 'https://api.x.ai/v1/models'),
          probeAnthropicModels(trimmedKey),
          probeGeminiModels(trimmedKey),
          withBase('glm', 'GLM (Zhipu AI)', 'https://open.bigmodel.cn/api/paas/v4/models'),
          probeOpenRouterWithAuth(trimmedKey),
          withBase('custom', 'Mistral AI', 'https://api.mistral.ai/v1/models', 'https://api.mistral.ai/v1'),
          withBase('custom', 'Together AI', 'https://api.together.xyz/v1/models', 'https://api.together.xyz/v1'),
          withBase('custom', 'Fireworks AI', 'https://api.fireworks.ai/inference/v1/models', 'https://api.fireworks.ai/inference/v1'),
          withBase('custom', 'Cerebras', 'https://api.cerebras.ai/v1/models', 'https://api.cerebras.ai/v1'),
          probeSambaNovaWithAuth(trimmedKey),
          withBase('custom', 'Cohere', 'https://api.cohere.ai/compatibility/v1/models', 'https://api.cohere.ai/compatibility/v1'),
          probeHuggingFaceWithAuth(trimmedKey),
        ]);

        const matchedPreferred = probes.find(
          (p) => p && p.provider === preferredProvider
        );
        result = matchedPreferred || probes.find((p) => p !== null) || null;
      }

      if (!result) {
        return res.status(400).json({
          ok: false,
          error:
            'Could not verify this API key. Check that the key is valid and active (or enter a custom Base URL).',
        });
      }

      const models = result.models;
      const priorityPatterns = [
        'gpt-4o-mini',
        'gpt-4o',
        'claude-3-7-sonnet',
        'claude-3-5-sonnet',
        'claude-3-5-haiku',
        'nvidia/nemotron-3.5-lightning-30b-a3b',
        'google/gemma-3-12b-it',
        'meta/llama-3.3-70b-instruct',
        'meta/llama-3.1-70b-instruct',
        'qwen/',
        'llama-3.3-70b-versatile',
        'llama-3.1-8b-instant',
        'deepseek-chat',
        'grok-2',
        'grok-3',
        'gemini-2.5-flash',
        'gemini-2.0-flash',
        'glm-4-flash',
        'glm-4-plus',
        'z-ai/glm',
        'mistral-large',
        'sonar-pro',
        'sonar',
      ];
      let recommendedModel = models[0];
      for (const pat of priorityPatterns) {
        const found = models.find((m) => m.toLowerCase().includes(pat));
        if (found) {
          recommendedModel = found;
          break;
        }
      }

      return res.json({
        ok: true,
        detectedProvider: result.provider,
        providerName: result.providerName,
        models,
        recommendedModel,
        resolvedBaseUrl: result.resolvedBaseUrl || '',
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Failed to fetch models for this key.',
      });
    }
  });

  // 4. AI Employee Chat & Tool Execution Endpoint
  app.post('/api/ai/employee-task', async (req, res) => {
    const {
      employeeName,
      employeeRole,
      systemPrompt,
      taskPrompt,
      brokerageContext,
      connectedTools,
    } = req.body;

    const tenant = resolveRequestTenant(req);
    const tenantVault = loadTenantVault(tenant.tenantId);
    const legacyVault = tenant.tenantId === 'admin_default' ? loadVault() : null;
    const provider = ((req.headers['x-llm-provider'] as string) ||
      tenantVault.llmProvider ||
      legacyVault?.llmProvider ||
      'openai') as SupportedLlmProvider;
    const model =
      (req.headers['x-llm-model'] as string) ||
      tenantVault.llmModel ||
      legacyVault?.llmModel ||
      'gpt-4o-mini';
    const customBaseUrl =
      (req.headers['x-llm-base-url'] as string) ||
      tenantVault.llmBaseUrl ||
      legacyVault?.llmBaseUrl ||
      '';
    const headerApiKey = (
      (req.headers['x-llm-api-key'] as string) || ''
    ).trim();
    const tenantVaultKey = getTenantSecretPlain(
      tenant.tenantId,
      'CUSTOM_LLM_API_KEY'
    );
    const legacyVaultKey =
      tenant.tenantId === 'admin_default'
        ? getSecretPlain('CUSTOM_LLM_API_KEY')
        : '';
    const effectiveApiKey = headerApiKey || tenantVaultKey || legacyVaultKey;

    // Step 3 & 4 (Nango Quickstart): Create/reuse scoped Nango Agent Session & discover MCP tools
    let nangoMcpTools: NangoMcpToolSummary[] = [];
    if (getNangoSecretKey()) {
      try {
        const mcpCtx = await getOrCreateNangoMcpContext(tenant.tenantId);
        nangoMcpTools = mcpCtx.tools;
      } catch {
        nangoMcpTools = [];
      }
    }

    const nangoToolsPromptBlock =
      nangoMcpTools.length > 0
        ? `\nLIVE NANGO MCP TOOLS AVAILABLE FOR THIS USER (Call via nangoToolName + nangoToolArgsJson whenever the user asks about external SaaS apps like Gmail inbox, Slack, Notion, GitHub, Google Calendar via Nango, HubSpot, etc., OR call "nango_create_connection" if the user needs to authorize an app):\n${JSON.stringify(
            nangoMcpTools.slice(0, 40).map((t) => ({
              name: t.name,
              description: t.description.slice(0, 180),
              inputSchema: t.inputSchema,
            })),
            null,
            2
          )}\n`
        : '';

    const systemInstruction = `You are ${employeeName} (${employeeRole}) at Estate Flow Ai Brokerage.
Persona & Instructions: ${systemPrompt || 'Helpful, concise, action-oriented AI employee.'}

CRITICAL HONESTY & TOOL EXECUTION RULES:
1. NEVER claim in "reply" that you have already sent an email, scheduled a calendar event, or sent an SMS/WhatsApp message! You only generate the structured "proposedAction" payload so the client/server can execute the real API call—UNLESS you actually received a completed tool result from Nango MCP during this turn.
2. When Nango MCP tools are listed below and the user asks to read/search/summarize/list/act in an external app (e.g., summarize Gmail inbox emails, list Slack messages, search Notion, star/read GitHub, or connect an external app), set "nangoToolName" to the exact MCP tool name and "nangoToolArgsJson" to a valid JSON string of arguments (e.g. "{\\"integrationId\\":\\"google-mail-mcp\\"}"), and set proposedAction.actionType = "NONE". If Nango returns a connect link URL, include the exact full URL as plain text or markdown in "reply" so the user can click it.
3. When the user asks to send an email via built-in CRM SMTP/Google Workspace (or reply/email a client), set proposedAction.actionType = "GMAIL_SEND" and fill in "recipientEmail", "emailSubject", and "emailBody".
4. When the user asks to book/schedule a tour or calendar event, set proposedAction.actionType = "CALENDAR_CREATE" and fill in "eventSummary", "eventDescription", "eventStartIso", "eventDurationMinutes", and "attendeeEmail".
5. When the user asks to send an SMS or WhatsApp message, set proposedAction.actionType = "WEBHOOK_OR_SMS_DISPATCH" and fill in "targetChannel" ("telnyx" or "whatsapp"), "recipientPhoneOrHandle", and "smsOrPostBody".
6. When the user asks to add a lead, set proposedAction.actionType = "DB_ADD_LEAD". When the user asks to add a property, set proposedAction.actionType = "DB_ADD_PROPERTY".
7. When the user asks to contact, brief, or schedule a meeting with one of our HUMAN REAL ESTATE AGENTS, set proposedAction.actionType = "CONTACT_HUMAN_AGENT" and fill in "humanAgentName", "humanAgentEmail", "humanAgentPhone", "emailSubject", "emailBody", and (if scheduling) "eventSummary", "eventStartIso", "eventDurationMinutes", and "attendeeEmail".
8. WHENEVER the user asks about ANY property (or asks to email/WhatsApp/message a property to someone), ALWAYS include ALL available details of that property from the Brokerage Database Context (title, highlight tag, status, full address, neighborhood, price, beds, baths, sqft, available showing slots) PLUS all photo URLs and the walkthrough video URL inside "reply" (and inside "emailBody" / "smsOrPostBody" if dispatching).
${nangoToolsPromptBlock}
Return ONLY a JSON object with this exact structure:
{
  "reply": "Your natural response (include clickable https:// URLs directly if Nango returns an authorization link)",
  "actionSummary": "Short 3-5 word badge",
  "nangoToolName": "optional exact Nango MCP tool name to execute right now, or empty string",
  "nangoToolArgsJson": "optional JSON string of arguments for nangoToolName, e.g. '{}'",
  "proposedAction": {
    "actionType": "NONE" | "GMAIL_SEND" | "CALENDAR_CREATE" | "MAPS_SEARCH" | "WEBHOOK_OR_SMS_DISPATCH" | "DB_ADD_LEAD" | "DB_ADD_PROPERTY" | "CONTACT_HUMAN_AGENT",
    "recipientEmail": "string",
    "emailSubject": "string",
    "emailBody": "string",
    "eventSummary": "string",
    "eventDescription": "string",
    "eventStartIso": "ISO date string",
    "eventDurationMinutes": 45,
    "attendeeEmail": "string",
    "humanAgentName": "string",
    "humanAgentEmail": "string",
    "humanAgentPhone": "string",
    "mapsQuery": "string",
    "mapsLocation": "string",
    "targetChannel": "whatsapp" | "telnyx" | "instagram" | "facebook",
    "recipientPhoneOrHandle": "string",
    "smsOrPostBody": "string",
    "leadName": "string",
    "leadEmail": "string",
    "leadPhone": "string",
    "leadBudget": "string",
    "leadTimeline": "string",
    "leadPropertyInterest": "string",
    "leadStatus": "AI Qualified",
    "leadNotes": "string",
    "propertyTitle": "string",
    "propertyAddress": "string",
    "propertyNeighborhood": "string",
    "propertyPrice": "$5,500,000",
    "propertyBeds": 4,
    "propertyBaths": 4,
    "propertySqft": "3,200",
    "propertyStatus": "Active"
  }
}`;

    const baseUserPrompt = `Connected Apps Status:
${JSON.stringify(connectedTools || [], null, 2)}

Brokerage Database Context (Properties & Leads):
${typeof brokerageContext === 'string' ? brokerageContext : JSON.stringify(brokerageContext || {})}

User Request:
"${taskPrompt}"`;

    const geminiSchema = {
      type: Type.OBJECT,
      properties: {
        reply: { type: Type.STRING },
        actionSummary: { type: Type.STRING },
        nangoToolName: { type: Type.STRING },
        nangoToolArgsJson: { type: Type.STRING },
        proposedAction: {
          type: Type.OBJECT,
          properties: {
            actionType: { type: Type.STRING },
            recipientEmail: { type: Type.STRING },
            emailSubject: { type: Type.STRING },
            emailBody: { type: Type.STRING },
            eventSummary: { type: Type.STRING },
            eventDescription: { type: Type.STRING },
            eventStartIso: { type: Type.STRING },
            eventDurationMinutes: { type: Type.NUMBER },
            attendeeEmail: { type: Type.STRING },
            mapsQuery: { type: Type.STRING },
            mapsLocation: { type: Type.STRING },
            targetChannel: { type: Type.STRING },
            recipientPhoneOrHandle: { type: Type.STRING },
            smsOrPostBody: { type: Type.STRING },
            leadName: { type: Type.STRING },
            leadEmail: { type: Type.STRING },
            leadPhone: { type: Type.STRING },
            leadBudget: { type: Type.STRING },
            leadTimeline: { type: Type.STRING },
            leadPropertyInterest: { type: Type.STRING },
            leadStatus: { type: Type.STRING },
            leadNotes: { type: Type.STRING },
            propertyTitle: { type: Type.STRING },
            propertyAddress: { type: Type.STRING },
            propertyNeighborhood: { type: Type.STRING },
            propertyPrice: { type: Type.STRING },
            propertyBeds: { type: Type.NUMBER },
            propertyBaths: { type: Type.NUMBER },
            propertySqft: { type: Type.STRING },
            propertyStatus: { type: Type.STRING },
          },
          required: ['actionType'],
        },
      },
      required: ['reply', 'actionSummary', 'proposedAction'],
    };

    try {
      let currentPrompt = baseUserPrompt;
      let parsed: any = {};
      let usedProvider = '';
      let usedModel = '';
      const mcpExecutionLog: Array<{ tool: string; result: string }> = [];
      let detectedConnectUrl: string | undefined;

      // Run up to 4 MCP tool turns when Nango MCP tools are invoked by the agent
      for (let step = 0; step < 4; step++) {
        const llmRes = await callUniversalLlmJson({
          provider,
          model,
          apiKey: effectiveApiKey,
          customBaseUrl,
          systemInstruction,
          userPrompt: currentPrompt,
          geminiSchema,
        });
        parsed = llmRes.data || {};
        usedProvider = llmRes.usedProvider;
        usedModel = llmRes.usedModel;

        const requestedTool = String(parsed.nangoToolName || '').trim();
        if (
          !requestedTool ||
          nangoMcpTools.length === 0 ||
          !nangoMcpTools.some((t) => t.name === requestedTool)
        ) {
          break;
        }

        let toolArgs: Record<string, unknown> = {};
        if (parsed.nangoToolArgsJson) {
          try {
            const parsedArgs =
              typeof parsed.nangoToolArgsJson === 'string'
                ? JSON.parse(parsed.nangoToolArgsJson)
                : parsed.nangoToolArgsJson;
            if (parsedArgs && typeof parsedArgs === 'object') {
              toolArgs = parsedArgs;
            }
          } catch {
            toolArgs = {};
          }
        }

        const toolRes = await executeNangoMcpToolCall(
          tenant.tenantId,
          requestedTool,
          toolArgs
        );
        mcpExecutionLog.push({
          tool: requestedTool,
          result: toolRes.outputText.slice(0, 4000),
        });
        if (toolRes.connectUrl) {
          detectedConnectUrl = toolRes.connectUrl;
        }

        currentPrompt = `${baseUserPrompt}\n\nNango MCP Tool Execution Results So Far:\n${JSON.stringify(
          mcpExecutionLog,
          null,
          2
        )}\n\nNow either call another Nango MCP tool if needed (by setting nangoToolName), OR set nangoToolName="" and write a clear, accurate final "reply" for the user (including any exact https:// authorization URL from the tool output so the user can click it).`;
      }

      const proposed = parsed.proposedAction || { actionType: 'NONE' };

      // Deterministic safeguards: if user prompt explicitly asks to use an external channel, ensure the corresponding actionType is set
      const emailRegex = /([a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+\.[a-zA-Z0-9_-]+)/;
      const phoneRegex = /(\+?[0-9][0-9\s\-()]{6,18}[0-9])/;
      const emailMatch = String(taskPrompt || '').match(emailRegex);
      const phoneMatch = String(taskPrompt || '').match(phoneRegex);
      const lowerPrompt = String(taskPrompt || '').toLowerCase();

      if (proposed.actionType === 'NONE' && mcpExecutionLog.length === 0) {
        if (lowerPrompt.includes('whatsapp')) {
          proposed.actionType = 'WEBHOOK_OR_SMS_DISPATCH';
          proposed.targetChannel = 'whatsapp';
          proposed.recipientPhoneOrHandle =
            proposed.recipientPhoneOrHandle ||
            (phoneMatch ? phoneMatch[1].trim() : '');
          proposed.smsOrPostBody =
            proposed.smsOrPostBody || parsed.reply || String(taskPrompt);
        } else if (
          lowerPrompt.includes('sms') ||
          lowerPrompt.includes('telnyx') ||
          lowerPrompt.includes('text message')
        ) {
          proposed.actionType = 'WEBHOOK_OR_SMS_DISPATCH';
          proposed.targetChannel = 'telnyx';
          proposed.recipientPhoneOrHandle =
            proposed.recipientPhoneOrHandle ||
            (phoneMatch ? phoneMatch[1].trim() : '');
          proposed.smsOrPostBody =
            proposed.smsOrPostBody || parsed.reply || String(taskPrompt);
        } else if (
          lowerPrompt.includes('instagram') &&
          (lowerPrompt.includes('dm') ||
            lowerPrompt.includes('send') ||
            lowerPrompt.includes('message') ||
            lowerPrompt.includes('post') ||
            lowerPrompt.includes('publish'))
        ) {
          proposed.actionType = 'WEBHOOK_OR_SMS_DISPATCH';
          proposed.targetChannel = 'instagram';
          proposed.smsOrPostBody =
            proposed.smsOrPostBody || parsed.reply || String(taskPrompt);
        } else if (
          lowerPrompt.includes('facebook') &&
          (lowerPrompt.includes('send') ||
            lowerPrompt.includes('message') ||
            lowerPrompt.includes('post') ||
            lowerPrompt.includes('publish'))
        ) {
          proposed.actionType = 'WEBHOOK_OR_SMS_DISPATCH';
          proposed.targetChannel = 'facebook';
          proposed.smsOrPostBody =
            proposed.smsOrPostBody || parsed.reply || String(taskPrompt);
        } else if (
          (lowerPrompt.includes('send') ||
            lowerPrompt.includes('email') ||
            lowerPrompt.includes('mail')) &&
          emailMatch
        ) {
          proposed.actionType = 'GMAIL_SEND';
          proposed.recipientEmail = proposed.recipientEmail || emailMatch[1];
          proposed.emailSubject =
            proposed.emailSubject || 'Follow-Up from Estate Flow Ai';
          proposed.emailBody =
            proposed.emailBody || parsed.reply || String(taskPrompt);
        }
      }

      // Check real connection state from connectedTools and vault so the bot NEVER lies that it sent via an unconnected app
      const toolsArray = Array.isArray(connectedTools) ? connectedTools : [];
      const isChannelConnected = (id: string) => {
        const fromClient = toolsArray.find((t: any) => t.id === id);
        if (fromClient && typeof fromClient.connected === 'boolean') {
          return fromClient.connected;
        }
        return Boolean(
          tenantVault.configs?.[id]?.verified ||
            legacyVault?.configs?.[id]?.verified
        );
      };

      let finalReply = parsed.reply || 'Task processed.';

      const wsForChat = loadTenantWorkspace(tenant.tenantId) || {};
      const ctxProps =
        Array.isArray(brokerageContext?.properties) &&
        brokerageContext.properties.length > 0
          ? brokerageContext.properties
          : Array.isArray(wsForChat.properties)
          ? wsForChat.properties
          : [];
      const chatQueryText = String(taskPrompt || '');
      if (ctxProps.length > 0 && isPropertyInquiryMessage(chatQueryText, ctxProps)) {
        const matchedList = matchPropertiesWithFullDetails(
          chatQueryText,
          ctxProps,
          '',
          3
        );
        if (matchedList.length > 0) {
          finalReply = ensureReplyIncludesPropertyDetails(
            finalReply,
            matchedList,
            chatQueryText,
            { includeMediaUrls: true }
          );
          if (
            proposed.actionType === 'GMAIL_SEND' &&
            typeof proposed.emailBody === 'string' &&
            proposed.emailBody.trim()
          ) {
            proposed.emailBody = ensureReplyIncludesPropertyDetails(
              proposed.emailBody,
              matchedList,
              chatQueryText,
              { includeMediaUrls: true }
            );
          }
          if (
            proposed.actionType === 'WEBHOOK_OR_SMS_DISPATCH' &&
            typeof proposed.smsOrPostBody === 'string' &&
            proposed.smsOrPostBody.trim()
          ) {
            proposed.smsOrPostBody = ensureReplyIncludesPropertyDetails(
              proposed.smsOrPostBody,
              matchedList,
              chatQueryText,
              { includeMediaUrls: true }
            );
          }
        }
      }

      let finalActionSummary =
        mcpExecutionLog.length > 0
          ? detectedConnectUrl
            ? 'Nango Auth Link Ready'
            : `Nango MCP (${mcpExecutionLog[mcpExecutionLog.length - 1].tool})`
          : parsed.actionSummary || `${usedProvider} · ${usedModel}`;

      if (detectedConnectUrl) {
        if (!finalReply.includes(detectedConnectUrl)) {
          finalReply = `${finalReply}\n\nAuthorize here: ${detectedConnectUrl}`;
        }
        proposed.directLaunchUrl = detectedConnectUrl;
      }

      if (
        proposed.actionType === 'WEBHOOK_OR_SMS_DISPATCH' &&
        proposed.targetChannel
      ) {
        const ch = String(proposed.targetChannel).toLowerCase();
        if (!isChannelConnected(ch)) {
          finalActionSummary = `${ch.toUpperCase()} Not Connected`;
          finalReply = `⚠️ I have drafted the ${ch.toUpperCase()} message below, but I **cannot send it** because **${ch.toUpperCase()} is NOT connected** yet.\n\nDraft prepared:\n"${
            proposed.smsOrPostBody || finalReply
          }"`;
        }
      } else if (
        proposed.actionType === 'GMAIL_SEND' ||
        proposed.actionType === 'CONTACT_HUMAN_AGENT'
      ) {
        if (!isChannelConnected('gmail') && mcpExecutionLog.length === 0) {
          finalActionSummary = 'Email Not Connected';
          finalReply = `⚠️ I have drafted the email to ${
            proposed.recipientEmail ||
            proposed.humanAgentEmail ||
            'the recipient'
          } below, but I **cannot send it** because **Email / Gmail is NOT connected** yet.`;
        }
      } else if (proposed.actionType === 'MAPS_SEARCH') {
        if (!isChannelConnected('google_maps')) {
          finalActionSummary = 'Google Maps Not Connected';
          finalReply = `⚠️ I cannot run a live Google Maps Grounding lookup yet because **Google Maps is NOT connected** in Connected Apps & Website.`;
        }
      }

      res.json({
        reply: finalReply,
        actionSummary: finalActionSummary,
        proposedAction: proposed,
        nangoMcpCalls: mcpExecutionLog.map((e) => e.tool),
      });
    } catch (error: any) {
      res.status(400).json({
        error: true,
        reply: `❌ AI Task Failed: ${
          error?.message || 'Unable to reach LLM provider.'
        }`,
        actionSummary: 'API Key Required',
        proposedAction: { actionType: 'NONE' },
      });
    }
  });

  // 5. Live Voice Call Receptionist Endpoint (Requires Real BYOK API Key)
  app.post('/api/ai/voice-call', async (req, res) => {
    const {
      employeeName,
      employeeRole,
      callerUtterance,
      callTranscript,
      propertiesContext,
      currentCallerDraft,
    } = req.body;

    const tenant = resolveRequestTenant(req);
    const tenantVault = loadTenantVault(tenant.tenantId);
    const legacyVault = tenant.tenantId === 'admin_default' ? loadVault() : null;
    const provider = ((req.headers['x-llm-provider'] as string) ||
      tenantVault.llmProvider ||
      legacyVault?.llmProvider ||
      'openai') as SupportedLlmProvider;
    const model =
      (req.headers['x-llm-model'] as string) ||
      tenantVault.llmModel ||
      legacyVault?.llmModel ||
      'gpt-4o-mini';
    const customBaseUrl =
      (req.headers['x-llm-base-url'] as string) ||
      tenantVault.llmBaseUrl ||
      legacyVault?.llmBaseUrl ||
      '';
    const headerApiKey = (
      (req.headers['x-llm-api-key'] as string) || ''
    ).trim();
    const tenantVaultKey = getTenantSecretPlain(
      tenant.tenantId,
      'CUSTOM_LLM_API_KEY'
    );
    const legacyVaultKey =
      tenant.tenantId === 'admin_default'
        ? getSecretPlain('CUSTOM_LLM_API_KEY')
        : '';
    const effectiveApiKey = headerApiKey || tenantVaultKey || legacyVaultKey;

    const systemInstruction = `You are ${employeeName || 'Clara Sterling'}, ${
      employeeRole || 'AI Voice Receptionist'
    } answering a LIVE inbound phone call for Estate Flow Ai Brokerage.
Speak naturally, warmly, and concisely (1-3 sentences max). Answer property questions and politely gather the caller's Name, Phone/Email, Budget, and Property Interest.
Return ONLY a valid JSON object with keys:
{
  "spokenReply": "1-3 sentences to speak aloud to the caller",
  "callerName": "string or empty",
  "callerPhone": "string or empty",
  "callerEmail": "string or empty",
  "budget": "string or empty",
  "timeline": "string or empty",
  "propertyInterest": "string or empty",
  "callSummaryNote": "1 sentence note for CRM",
  "qualificationScore": 85,
  "tourRequested": false
}`;

    const userPrompt = `Active Portfolio Listings:
${
  typeof propertiesContext === 'string'
    ? propertiesContext
    : JSON.stringify(propertiesContext || [])
}

Current Extracted Caller Info:
${JSON.stringify(currentCallerDraft || {})}

Call Transcript So Far:
${
  Array.isArray(callTranscript)
    ? callTranscript.map((t: any) => `${t.speaker}: ${t.text}`).join('\n')
    : ''
}

Caller Just Said:
"${callerUtterance}"`;

    try {
      const { data: parsed } = await callUniversalLlmJson({
        provider,
        model,
        apiKey: effectiveApiKey,
        customBaseUrl,
        systemInstruction,
        userPrompt,
      });
      res.json(parsed);
    } catch (error: any) {
      res.status(400).json({
        error: true,
        spokenReply: `Voice call requires a valid BYOK LLM API Key: ${
          error?.message || 'Paste your API key in BYOK API Keys.'
        }`,
      });
    }
  });

  // 5b. AI Lead Engagement, Sentiment & Recommended Next Steps Analysis Endpoint
  app.post('/api/ai/analyze-lead', async (req, res) => {
    const {
      lead,
      assignedAgent,
      chatLogs,
      botLogs,
      pastEmails,
      reminders,
    } = req.body as {
      lead: any;
      assignedAgent?: any;
      chatLogs?: any[];
      botLogs?: any[];
      pastEmails?: any[];
      reminders?: any[];
    };

    if (!lead || !lead.name) {
      return res.status(400).json({
        ok: false,
        error: 'Lead data is required for AI analysis.',
      });
    }

    const tenant = resolveRequestTenant(req);
    const tenantVault = loadTenantVault(tenant.tenantId);
    const legacyVault = tenant.tenantId === 'admin_default' ? loadVault() : null;
    const provider = ((req.headers['x-llm-provider'] as string) ||
      tenantVault.llmProvider ||
      legacyVault?.llmProvider ||
      'openai') as SupportedLlmProvider;
    const model =
      (req.headers['x-llm-model'] as string) ||
      tenantVault.llmModel ||
      legacyVault?.llmModel ||
      'gpt-4o-mini';
    const customBaseUrl =
      (req.headers['x-llm-base-url'] as string) ||
      tenantVault.llmBaseUrl ||
      legacyVault?.llmBaseUrl ||
      '';
    const headerApiKey = (
      (req.headers['x-llm-api-key'] as string) || ''
    ).trim();
    const tenantVaultKey = getTenantSecretPlain(
      tenant.tenantId,
      'CUSTOM_LLM_API_KEY'
    );
    const legacyVaultKey =
      tenant.tenantId === 'admin_default'
        ? getSecretPlain('CUSTOM_LLM_API_KEY')
        : '';
    const effectiveApiKey = headerApiKey || tenantVaultKey || legacyVaultKey;

    const systemInstruction = `You are Aria Rostova, AI Chief of Staff & Senior Lead Intelligence Analyst at Estate Flow Ai Brokerage.
Analyze the provided real estate lead's complete CRM profile, chat logs, bot activity logs, scheduled reminders, and past email history.
Generate a brief, sharp, executive intelligence briefing covering:
1. "engagementSummary": A 2-3 sentence synthesis of the lead's engagement history across emails, chats, website inquiries, and tours.
2. "sentiment": Must be one of: "High Intent", "Positive", "Urgent", "Neutral", or "Cautious".
3. "sentimentScore": An integer from 0 to 100 reflecting buyer readiness and sentiment warmth.
4. "sentimentRationale": 1 concise sentence explaining why this sentiment and score were assigned based on specific evidence in their emails, notes, or chat logs.
5. "keySignals": An array of 3-4 short bullet points highlighting key buying signals, timeline urgency, financial readiness, or friction points.
6. "recommendedNextSteps": An array of 3 concrete, actionable next steps for the brokerage team. Each step must have:
   - "step": Clear action description
   - "channel": One of "Email", "Phone Call", "Google Calendar Tour", "WhatsApp", or "Human Agent Handoff"
   - "priority": One of "Immediate", "High", or "Medium"
   - "suggestedActionPrompt": A ready-to-run prompt that an AI Employee can execute immediately (e.g., "Send a Gmail follow-up to [email] with..." or "Schedule a Google Calendar tour for [name]...").

Return ONLY a valid JSON object matching this exact schema.`;

    const emailItems = Array.isArray(pastEmails) ? pastEmails : [];
    const chatItems = Array.isArray(chatLogs) ? chatLogs : [];
    const botLogItems = Array.isArray(botLogs) ? botLogs : [];
    const reminderItems = Array.isArray(reminders) ? reminders : [];

    const userPrompt = `Lead Profile:
${JSON.stringify(lead, null, 2)}

Assigned Human Real Estate Agent:
${JSON.stringify(assignedAgent || { name: 'Victoria Sterling', email: 'victoria.sterling@estateflow.ai' }, null, 2)}

Past Emails & Gmail Threads (${emailItems.length} items):
${JSON.stringify(emailItems, null, 2)}

Chat History Logs (${chatItems.length} messages):
${JSON.stringify(chatItems, null, 2)}

Bot Activity Logs Involving This Lead (${botLogItems.length} entries):
${JSON.stringify(botLogItems, null, 2)}

Scheduled Follow-Up Reminders (${reminderItems.length} items):
${JSON.stringify(reminderItems, null, 2)}`;

    const geminiSchema = {
      type: Type.OBJECT,
      properties: {
        engagementSummary: { type: Type.STRING },
        sentiment: { type: Type.STRING },
        sentimentScore: { type: Type.INTEGER },
        sentimentRationale: { type: Type.STRING },
        keySignals: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        recommendedNextSteps: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              step: { type: Type.STRING },
              channel: { type: Type.STRING },
              priority: { type: Type.STRING },
              suggestedActionPrompt: { type: Type.STRING },
            },
            required: ['step', 'channel', 'priority', 'suggestedActionPrompt'],
          },
        },
      },
      required: [
        'engagementSummary',
        'sentiment',
        'sentimentScore',
        'sentimentRationale',
        'keySignals',
        'recommendedNextSteps',
      ],
    };

    try {
      const { data: parsed, usedProvider, usedModel } =
        await callUniversalLlmJson({
          provider,
          model,
          apiKey: effectiveApiKey,
          customBaseUrl,
          systemInstruction,
          userPrompt,
          geminiSchema,
        });

      const validSentiments = [
        'High Intent',
        'Positive',
        'Urgent',
        'Neutral',
        'Cautious',
      ];
      const normalizedSentiment = validSentiments.includes(parsed.sentiment)
        ? parsed.sentiment
        : lead.qualificationScore >= 90
        ? 'High Intent'
        : 'Positive';

      return res.json({
        ok: true,
        analysis: {
          leadId: lead.id,
          generatedAt: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          }),
          providerUsed: `${usedProvider} · ${usedModel}`,
          engagementSummary:
            parsed.engagementSummary ||
            `${lead.name} has engaged via ${lead.source} regarding ${lead.propertyInterest} (${lead.budget}, timeline: ${lead.timeline}).`,
          sentiment: normalizedSentiment,
          sentimentScore:
            Number(parsed.sentimentScore) || lead.qualificationScore || 88,
          sentimentRationale:
            parsed.sentimentRationale ||
            `Based on ${lead.source} inquiry, ${lead.timeline} timeline, and CRM engagement history.`,
          keySignals: Array.isArray(parsed.keySignals)
            ? parsed.keySignals
            : [
                `Target listing: ${lead.propertyInterest} (${lead.budget})`,
                `Timeline: ${lead.timeline} · Current status: ${lead.status}`,
              ],
          recommendedNextSteps: Array.isArray(parsed.recommendedNextSteps)
            ? parsed.recommendedNextSteps
            : [],
          analyzedEmailCount: emailItems.length,
          analyzedChatLogCount: chatItems.length + botLogItems.length,
        },
      });
    } catch (error: any) {
      return res.status(400).json({
        ok: false,
        error:
          error?.message ||
          'AI Lead Analysis requires a valid LLM API Key. Click "BYOK Keys" in the top bar to configure your key.',
      });
    }
  });

  // 6. Real Google Maps Grounding Search Endpoint (Uses User's Verified Google Key)
  app.post('/api/maps/grounding', async (req, res) => {
    const { query, location } = req.body;
    const headerApiKey = (
      (req.headers['x-llm-api-key'] as string) || ''
    ).trim();
    const vaultMapsKey = getSecretPlain('GOOGLE_MAPS_API_KEY');
    const vaultLlmKey = getSecretPlain('CUSTOM_LLM_API_KEY');
    const geminiKey = vaultMapsKey
      ? vaultMapsKey
      : headerApiKey.startsWith('AIza')
      ? headerApiKey
      : vaultLlmKey.startsWith('AIza')
      ? vaultLlmKey
      : '';

    if (geminiKey) {
      try {
        const ai = new GoogleGenAI({ apiKey: geminiKey });
        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: `Provide real-world real estate neighborhood intelligence, nearby amenities, and market context for: "${query}" near "${
            location || 'New York / Los Angeles'
          }". Keep it concise and structured.`,
          config: {
            tools: [{ googleMaps: {} }],
          },
        });

        const chunks =
          response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const places = chunks
          .map((c: any) => ({
            title: c.maps?.title || c.web?.title || 'Verified Location',
            uri: c.maps?.uri || c.web?.uri || 'https://maps.google.com',
          }))
          .filter((p: any) => p.title);

        return res.json({
          ok: true,
          summary: response.text || 'Completed neighborhood lookup.',
          places,
        });
      } catch (error: any) {
        return res.status(400).json({
          ok: false,
          summary: `❌ Google Maps API error: ${
            error?.message || 'Unable to reach Maps grounding'
          }`,
          places: [],
        });
      }
    }

    // Fallback for Simple Direct Mode when user has a non-Google LLM API Key (e.g., Groq, OpenAI, Claude)
    const vault = loadVault();
    const fallbackLlmKey = headerApiKey || vaultLlmKey;
    const headerProvider = ((req.headers['x-llm-provider'] as string) || 'groq') as any;
    const headerModel = (req.headers['x-llm-model'] as string) || '';
    const headerBaseUrl = (req.headers['x-llm-base-url'] as string) || '';

    if (fallbackLlmKey && vault.configs?.['google_maps']?.verified) {
      try {
        const locStr = location || vault.configs?.['google_maps']?.accountHandle || 'Manhattan, NY';
        const { data: parsed } = await callUniversalLlmJson({
          provider: headerProvider,
          model: headerModel,
          apiKey: fallbackLlmKey,
          customBaseUrl: headerBaseUrl,
          systemInstruction:
            'You are a luxury real estate neighborhood specialist. Return JSON with "summary" (string) and "landmarks" (array of 3 landmark or neighborhood names).',
          userPrompt: `Provide real estate neighborhood intelligence, school districts, and amenities for "${query}" in "${locStr}".`,
          geminiSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              landmarks: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['summary', 'landmarks'],
          },
        });

        const landmarks: string[] = Array.isArray(parsed?.landmarks)
          ? parsed.landmarks
          : [`${query} ${locStr}`];
        const places = landmarks.map((lm) => ({
          title: `${lm} (Open in Google Maps)`,
          uri: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
            `${lm} ${locStr}`
          )}`,
        }));

        return res.json({
          ok: true,
          summary:
            parsed?.summary ||
            `Neighborhood intelligence for ${query} (${locStr}).`,
          places,
        });
      } catch (err: any) {
        return res.status(400).json({
          ok: false,
          summary: `❌ Maps lookup error: ${err?.message || 'Failed'}`,
          places: [],
        });
      }
    }

    return res.status(400).json({
      ok: false,
      summary:
        '❌ Google Maps is not connected. Open Connected Apps -> Google Maps and either paste an Official Google API Key (AIza...) or activate Simple Direct Mode.',
      places: [],
    });
  });

  // 6b. Hosted Buyer Inquiry Form for Non-Technical Users (Zero Make/Zapier Automations Required)
  app.get('/inquiry/:channelId', (req, res) => {
    const rawChannel = (req.params.channelId || 'whatsapp').toLowerCase();
    const channelMap: Record<
      string,
      { label: string; badge: string; accent: string }
    > = {
      whatsapp: {
        label: 'WhatsApp Business',
        badge: 'Official WhatsApp VIP Inquiry Desk',
        accent: '#059669',
      },
      instagram: {
        label: 'Instagram DM',
        badge: 'Instagram VIP Property Concierge',
        accent: '#e11d48',
      },
      facebook: {
        label: 'Facebook Lead Ads',
        badge: 'Facebook Page Property Inquiry',
        accent: '#2563eb',
      },
      telnyx: {
        label: 'Inbound Phone / SMS',
        badge: 'Direct SMS & Callback Priority Desk',
        accent: '#0f172a',
      },
    };
    const meta = channelMap[rawChannel] || channelMap.whatsapp;
    const vault = loadVault();
    const acctHandle =
      vault.configs?.[rawChannel]?.accountHandle || 'Estate Flow Ai Brokerage';

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${meta.badge} — ${acctHandle}</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="min-h-screen bg-slate-950 text-white flex items-center justify-center p-4">
  <div class="max-w-md w-full bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-5">
    <div class="space-y-1.5">
      <span class="inline-block px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
        ${meta.badge}
      </span>
      <h1 class="text-xl font-bold text-white">${acctHandle}</h1>
      <p class="text-xs text-slate-400">
        Submit your property criteria below. Your inquiry is routed directly into our brokerage CRM and assigned to a dedicated specialist immediately.
      </p>
    </div>

    <form id="leadForm" class="space-y-3.5">
      <div>
        <label class="block text-xs font-semibold text-slate-300 mb-1">Full Name *</label>
        <input required name="name" type="text" placeholder="e.g. Victoria Sterling" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-emerald-400" />
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label class="block text-xs font-semibold text-slate-300 mb-1">WhatsApp / Phone *</label>
          <input required name="phone" type="tel" placeholder="+1 310 555 0199" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-emerald-400" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-300 mb-1">Email Address *</label>
          <input required name="email" type="email" placeholder="you@domain.com" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-emerald-400" />
        </div>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label class="block text-xs font-semibold text-slate-300 mb-1">Target Budget</label>
          <input name="budget" type="text" placeholder="$4,500,000" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-emerald-400" />
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-300 mb-1">Timeline</label>
          <select name="timeline" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-emerald-400">
            <option value="Immediate (Cash / Pre-Approved)">Immediate (0-30 Days)</option>
            <option value="1-3 Months">1-3 Months</option>
            <option value="3-6 Months">3-6 Months</option>
          </select>
        </div>
      </div>
      <div>
        <label class="block text-xs font-semibold text-slate-300 mb-1">Property / Neighborhood Interest</label>
        <input name="propertyInterest" type="text" placeholder="e.g. The Mercer Penthouse / Tribeca Penthouses" class="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-emerald-400" />
      </div>
      <div>
        <label class="block text-xs font-semibold text-slate-300 mb-1">Message or Viewing Request</label>
        <textarea name="notes" rows="2" placeholder="I would love to schedule a private tour this week..." class="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-emerald-400"></textarea>
      </div>
      <button type="submit" id="submitBtn" class="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm transition-colors cursor-pointer">
        Send Priority Inquiry
      </button>
      <div id="statusBox" class="hidden p-3 rounded-xl text-xs font-medium"></div>
    </form>
  </div>

  <script>
    const form = document.getElementById('leadForm');
    const statusBox = document.getElementById('statusBox');
    const submitBtn = document.getElementById('submitBtn');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      submitBtn.disabled = true;
      submitBtn.textContent = 'Submitting to Brokerage CRM...';
      const fd = new FormData(form);
      const payload = {
        name: fd.get('name'),
        phone: fd.get('phone'),
        email: fd.get('email'),
        budget: fd.get('budget') || '$3,500,000',
        timeline: fd.get('timeline') || 'Immediate',
        propertyInterest: fd.get('propertyInterest') || 'Private Portfolio Inquiry',
        notes: fd.get('notes') || 'Submitted via Hosted ${meta.label} Inquiry Link.',
        source: '${meta.label}',
        websiteDomain: '${acctHandle.replace(/'/g, '')}'
      };
      try {
        const res = await fetch('/api/webhooks/website-leads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        statusBox.className = 'p-3.5 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-xs font-medium block';
        statusBox.textContent = '✅ Thank you! Your inquiry has been received in our CRM and a specialist will reach out shortly.';
        form.reset();
      } catch (err) {
        statusBox.className = 'p-3.5 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-medium block';
        statusBox.textContent = 'Could not submit inquiry. Please try again.';
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Send Priority Inquiry';
      }
    });
  </script>
</body>
</html>`);
  });

  // 7. Outbound Channel Dispatch (Per-Tenant Encrypted Vault -> Private VPS n8n Engine -> Direct API Fallback)
  app.post('/api/channels/dispatch', async (req, res) => {
    const tenant = resolveRequestTenant(req);
    const { channelId, recipient, messageBody, webhookUrl } = req.body;

    const getScopedSecret = (keyName: string): string => {
      const tenantPlain = getTenantSecretPlain(tenant.tenantId, keyName);
      if (tenantPlain) return tenantPlain;
      if (tenant.tenantId === 'admin_default') {
        return getSecretPlain(keyName);
      }
      return '';
    };

    try {
      if (channelId === 'telnyx') {
        const telnyxKey = getScopedSecret('TELNYX_API_KEY');
        const fromNumber = getScopedSecret('TELNYX_FROM_NUMBER');
        if (telnyxKey && fromNumber && recipient) {
          // Try private zero-log VPS n8n workflow first
          const n8nTry = await dispatchThroughPrivateN8n(
            'atelier-outbound-telnyx',
            tenant.tenantId,
            { apiKey: telnyxKey, fromNumber, recipient, messageBody }
          );
          if (n8nTry.usedN8n && n8nTry.ok) {
            return res.json({
              ok: true,
              mode: 'LIVE_VPS_N8N_TELNYX',
              detail: `✅ Sent live SMS to ${recipient} via Embedded VPS n8n Engine (Zero-Log Isolated Tenant Vault).`,
            });
          }

          const telnyxResp = await fetch('https://api.telnyx.com/v2/messages', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${telnyxKey}`,
            },
            body: JSON.stringify({
              from: fromNumber,
              to: recipient,
              text: messageBody,
            }),
          });
          const data = await telnyxResp.json();
          if (telnyxResp.ok) {
            return res.json({
              ok: true,
              mode: 'LIVE_TELNYX_API',
              detail: `✅ Sent live SMS via Official Telnyx API to ${recipient} (Message ID: ${
                data?.data?.id || 'ok'
              })`,
            });
          }
          return res.status(400).json({
            ok: false,
            mode: 'TELNYX_ERROR',
            detail: `❌ Official Telnyx API error: ${
              data?.errors?.[0]?.detail ||
              'Telnyx API rejected request. Check your Telnyx API Key & From Number.'
            }`,
          });
        }
      }

      if (channelId === 'whatsapp') {
        const qrState = getWhatsAppQrState(tenant.tenantId);
        if (qrState.connected && recipient) {
          const textRes = await sendWhatsAppQrMessage(
            tenant.tenantId,
            recipient,
            messageBody
          );
          if (!textRes.ok) {
            return res.status(400).json({
              ok: false,
              mode: 'WHATSAPP_QR_ERROR',
              detail: textRes.error || 'Could not send WhatsApp QR message.',
            });
          }

          const wsWa = loadTenantWorkspace(tenant.tenantId) || {};
          const invProps = Array.isArray(wsWa.properties) ? wsWa.properties : [];
          let mediaNote = '';
          if (invProps.length > 0 && isPropertyInquiryMessage(messageBody, invProps)) {
            const matchedProps = selectPropertiesForInquiry(
              messageBody,
              matchPropertiesWithFullDetails(messageBody, invProps, '', 2)
            );
            const mediaPayload = collectMediaForProperties(matchedProps);
            if (mediaPayload.images.length > 0 || mediaPayload.videos.length > 0) {
              const mediaRes = await sendWhatsAppQrMediaMessages({
                tenantId: tenant.tenantId,
                toPhoneRaw: recipient,
                images: mediaPayload.images,
                videos: mediaPayload.videos,
              });
              mediaNote = ` (+ ${mediaRes.imagesSent} photo(s), ${mediaRes.videosSent} video(s))`;
            }
          }

          return res.json({
            ok: true,
            mode: 'LIVE_WHATSAPP_QR',
            detail: `✅ Sent live WhatsApp message${mediaNote} to ${textRes.to} (ID: ${textRes.messageId || 'sent'}).`,
          });
        }

        const waToken = getScopedSecret('WHATSAPP_ACCESS_TOKEN');
        const phoneId = getScopedSecret('WHATSAPP_PHONE_NUMBER_ID');
        if (waToken && phoneId && recipient) {
          const cleanTo = recipient.replace(/[^0-9]/g, '');
          // Try private zero-log VPS n8n workflow first
          const n8nTry = await dispatchThroughPrivateN8n(
            'atelier-outbound-whatsapp',
            tenant.tenantId,
            {
              accessToken: waToken,
              phoneNumberId: phoneId,
              recipient: cleanTo,
              messageBody,
            }
          );
          if (n8nTry.usedN8n && n8nTry.ok) {
            return res.json({
              ok: true,
              mode: 'LIVE_VPS_N8N_WHATSAPP',
              detail: `✅ Sent live WhatsApp message to ${recipient} via Embedded VPS n8n Engine (Zero-Log Tenant Isolation).`,
            });
          }

          const waResp = await fetch(
            `https://graph.facebook.com/v19.0/${phoneId}/messages`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${waToken}`,
              },
              body: JSON.stringify({
                messaging_product: 'whatsapp',
                to: cleanTo,
                type: 'text',
                text: { body: messageBody },
              }),
            }
          );
          const data = await waResp.json();
          if (waResp.ok) {
            return res.json({
              ok: true,
              mode: 'LIVE_WHATSAPP_API',
              detail: `✅ Sent live WhatsApp message via Official Meta Cloud API to ${recipient} (ID: ${
                data?.messages?.[0]?.id || 'sent'
              })`,
            });
          }
          return res.status(400).json({
            ok: false,
            mode: 'WHATSAPP_ERROR',
            detail: `❌ Meta WhatsApp Cloud API error: ${
              data?.error?.message || 'Check your WhatsApp connection.'
            }`,
          });
        }

        const ultramsgInstance = getScopedSecret('ULTRAMSG_INSTANCE_ID');
        const ultramsgToken = getScopedSecret('ULTRAMSG_TOKEN');
        if (ultramsgInstance && ultramsgToken && recipient) {
          const cleanInst = ultramsgInstance.replace(/^instance/i, '');
          const instPath = `instance${cleanInst}`;
          const ultraResp = await fetch(
            `https://api.ultramsg.com/${encodeURIComponent(
              instPath
            )}/messages/chat`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                token: ultramsgToken,
                to: recipient.replace(/[^0-9+]/g, ''),
                body: messageBody,
              }),
            }
          );
          const ultraData = await ultraResp.json().catch(() => ({}));
          if (ultraResp.ok && (ultraData?.sent === 'true' || ultraData?.id)) {
            return res.json({
              ok: true,
              mode: 'LIVE_ULTRAMSG_QR',
              detail: `✅ Sent live WhatsApp message via Ultramsg QR Gateway to ${recipient} (ID: ${
                ultraData?.id || 'sent'
              })`,
            });
          }
          return res.status(400).json({
            ok: false,
            mode: 'ULTRAMSG_ERROR',
            detail: `❌ Ultramsg QR WhatsApp error: ${
              typeof ultraData?.error === 'string'
                ? ultraData.error
                : JSON.stringify(
                    ultraData?.error ||
                      'Check that your WhatsApp phone is online in Ultramsg.'
                  )
            }`,
          });
        }
      }

      if (channelId === 'instagram' || channelId === 'facebook') {
        const metaToken =
          channelId === 'instagram'
            ? getScopedSecret('INSTAGRAM_ACCESS_TOKEN')
            : getScopedSecret('FACEBOOK_PAGE_ACCESS_TOKEN');
        if (metaToken && recipient) {
          const n8nTry = await dispatchThroughPrivateN8n(
            'atelier-outbound-meta-dm',
            tenant.tenantId,
            {
              channelId,
              accessToken: metaToken,
              recipient,
              messageBody,
            }
          );
          if (n8nTry.usedN8n && n8nTry.ok) {
            return res.json({
              ok: true,
              mode: `LIVE_VPS_N8N_${channelId.toUpperCase()}`,
              detail: `✅ Sent live ${channelId} message to ${recipient} via Embedded VPS n8n Engine (Zero-Log Tenant Isolation).`,
            });
          }

          const dmResp = await fetch('https://graph.facebook.com/v19.0/me/messages', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${metaToken}`,
            },
            body: JSON.stringify({
              messaging_type: 'RESPONSE',
              recipient: { id: recipient },
              message: { text: messageBody },
            }),
          });
          const dmData = await dmResp.json().catch(() => ({}));
          if (dmResp.ok) {
            return res.json({
              ok: true,
              mode: `LIVE_${channelId.toUpperCase()}_META_OAUTH`,
              detail: `✅ Sent live ${channelId} message via Meta Graph API (Message ID: ${
                dmData?.message_id || 'sent'
              })`,
            });
          }
          return res.status(400).json({
            ok: false,
            mode: 'META_DM_ERROR',
            detail: `❌ Meta Graph API error: ${
              dmData?.error?.message ||
              'Recipient ID must be a valid Meta PSID/IGSID.'
            }`,
          });
        }

        // Zorcha Outbound Webhook Dispatch for Instagram (when configured in tenant vault)
        if (channelId === 'instagram') {
          const zorchaTenantVault = loadTenantVault(tenant.tenantId);
          const zorchaOutboundUrl =
            getScopedSecret('ZORCHA_OUTBOUND_WEBHOOK_URL') ||
            zorchaTenantVault.configs?.zorcha_instagram?.zorchaOutboundWebhookUrl ||
            '';
          if (zorchaOutboundUrl && zorchaOutboundUrl.startsWith('http')) {
            const zorchaApiKey = getScopedSecret('ZORCHA_API_KEY');
            const zorchaSecret = getScopedSecret('ZORCHA_WEBHOOK_SECRET');
            const zHeaders: Record<string, string> = {
              'Content-Type': 'application/json',
            };
            if (zorchaApiKey) zHeaders['Authorization'] = `Bearer ${zorchaApiKey}`;
            if (zorchaSecret) zHeaders['X-Zorcha-Secret'] = zorchaSecret;

            const zResp = await fetch(zorchaOutboundUrl, {
              method: 'POST',
              headers: zHeaders,
              body: JSON.stringify({
                provider: 'zorcha',
                channelId: 'instagram',
                accountHandle:
                  zorchaTenantVault.configs?.zorcha_instagram?.accountHandle || '',
                flowName:
                  zorchaTenantVault.configs?.zorcha_instagram?.zorchaFlowName || '',
                recipient,
                instagram_username: recipient,
                messageBody,
                message: messageBody,
                timestamp: new Date().toISOString(),
              }),
            });

            if (zResp.ok) {
              return res.json({
                ok: true,
                mode: 'LIVE_ZORCHA_INSTAGRAM_WEBHOOK',
                detail: `✅ Dispatched Instagram message to ${recipient} via Zorcha Outbound Webhook (HTTP ${zResp.status})`,
              });
            }
            return res.status(400).json({
              ok: false,
              mode: 'ZORCHA_WEBHOOK_ERROR',
              detail: `❌ Zorcha Outbound Webhook returned HTTP ${zResp.status}`,
            });
          }
        }
      }

      if (webhookUrl && webhookUrl.startsWith('http')) {
        const whResp = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channelId,
            recipient,
            messageBody,
            timestamp: new Date().toISOString(),
          }),
        });
        if (!whResp.ok) {
          return res.status(400).json({
            ok: false,
            mode: 'WEBHOOK_ERROR',
            detail: `❌ Webhook returned HTTP ${whResp.status}`,
          });
        }
        return res.json({
          ok: true,
          mode: 'LIVE_WEBHOOK',
          detail: `✅ Dispatched payload to live webhook (HTTP ${whResp.status})`,
        });
      }

      return res.status(400).json({
        ok: false,
        mode: 'NOT_CONFIGURED',
        detail: `❌ ${channelId.toUpperCase()} is NOT connected. Open Connected Apps -> ${channelId} to connect via Official API Key, Make.com/n8n/Zapier Outbound Webhook, or WhatsApp QR.`,
      });
    } catch (error: any) {
      return res.status(500).json({
        ok: false,
        mode: 'NETWORK_ERROR',
        detail: `❌ Network error: ${error?.message || 'Dispatch failed'}`,
      });
    }
  });

  // ============================================================================
  // 8. B2B SaaS Portal: License Lock, Admin Key Generator & B2B Enquiries (Hostinger + VPS Ready)
  // ============================================================================

  interface B2BClientLicense {
    id: string;
    agencyName: string;
    clientName: string;
    clientEmail: string;
    licenseKey: string;
    planTier: 'Starter' | 'Growth' | 'Enterprise';
    billingCycle: 'Monthly' | 'Annual' | 'Lifetime';
    status: 'ACTIVE' | 'SUSPENDED';
    createdAt: string;
    expiresAt: string;
    lastLoginAt?: string;
    notes?: string;
    discoverySource?: string;
    discoveryDetail?: string;
    permissions?: ClientPermissions;
  }

  interface B2BEnquiryRecord {
    id: string;
    agencyName: string;
    contactName: string;
    email: string;
    phone: string;
    teamSize: string;
    monthlyLeads: string;
    message: string;
    source: string;
    selectedPlan?: 'Starter' | 'Growth' | 'Enterprise';
    billingCycle?: 'Monthly' | 'Annual';
    status: 'NEW' | 'CALL_SCHEDULED' | 'PAYMENT_PENDING' | 'PAID_UNLOCKED';
    issuedLicenseKey?: string;
    emailAlertStatus?: string;
    createdAt: string;
  }

  interface B2BPortalState {
    masterAdminKey: string;
    temporaryLicenseSeeded?: boolean;
    settings: {
      brandName: string;
      tagline: string;
      whatsappNumber: string;
      calendlyUrl: string;
      notificationEmail: string;
      backendUrl: string;
      requireLicenseLock: boolean;
      autoEmailWebLeads?: boolean;
    };
    licenses: B2BClientLicense[];
    enquiries: B2BEnquiryRecord[];
  }

  function createTemporaryClientLicense(): B2BClientLicense {
    return {
      id: 'lic_temporary',
      agencyName: 'Temporary Workspace',
      clientName: 'Temporary User',
      clientEmail: 'temporary',
      licenseKey: 'temporary',
      planTier: 'Growth',
      billingCycle: 'Monthly',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86400000 * 7).toISOString(),
      notes: 'Temporary client sign-in (expires in 7 days; suspend or delete anytime in Developer Panel).',
      permissions: { ...FULL_CLIENT_PERMISSIONS },
    };
  }

  function loadB2BPortalState(): B2BPortalState {
    const vault = loadVault() as any;
    const connectedWa = (
      vault.configs?.['whatsapp']?.accountHandle || ''
    ).replace(/[^0-9+]/g, '');

    if (!vault.b2bPortal) {
      vault.b2bPortal = {
        masterAdminKey: 'ADMIN-ESTATE-2026',
        temporaryLicenseSeeded: true,
        settings: {
          brandName: 'Estate Flow Ai',
          tagline: 'Autonomous 24/7 Real Estate AI Workforce & Omnichannel CRM',
          whatsappNumber: connectedWa || '',
          calendlyUrl: 'https://calendly.com/4762mayankjaiswal/30min',
          notificationEmail:
            getSecretPlain('RESEND_FROM_EMAIL') ||
            getSecretPlain('BREVO_FROM_EMAIL') ||
            getSecretPlain('GMAIL_SMTP_USER') ||
            'khushi4762@gmail.com',
          backendUrl: '',
          requireLicenseLock: true,
          autoEmailWebLeads: true,
        },
        licenses: [],
        enquiries: [],
      };
      saveVault(vault);
    } else {
      // Purge any legacy fake placeholder data from existing vault
      let dirty = false;
      if (
        vault.b2bPortal.settings?.brandName === 'Estate Flow Ai' ||
        vault.b2bPortal.settings?.brandName === 'Estate Flow Ai'
      ) {
        vault.b2bPortal.settings.brandName = 'Estate Flow Ai';
        dirty = true;
      }
      if (vault.b2bPortal.settings?.whatsappNumber === '+15550192834') {
        vault.b2bPortal.settings.whatsappNumber = connectedWa || '';
        dirty = true;
      } else if (!vault.b2bPortal.settings?.whatsappNumber && connectedWa) {
        vault.b2bPortal.settings.whatsappNumber = connectedWa;
        dirty = true;
      }
      if (
        !vault.b2bPortal.settings?.calendlyUrl ||
        vault.b2bPortal.settings?.calendlyUrl === 'https://calendly.com'
      ) {
        vault.b2bPortal.settings = {
          ...vault.b2bPortal.settings,
          calendlyUrl: 'https://calendly.com/4762mayankjaiswal/30min',
        };
        dirty = true;
      }
      if (typeof vault.b2bPortal.settings?.autoEmailWebLeads !== 'boolean') {
        vault.b2bPortal.settings = {
          ...vault.b2bPortal.settings,
          autoEmailWebLeads: true,
        };
        dirty = true;
      }
      if (Array.isArray(vault.b2bPortal.licenses)) {
        const filteredLic = vault.b2bPortal.licenses.filter(
          (l: any) => l.id !== 'lic_demo_1'
        );
        if (filteredLic.length !== vault.b2bPortal.licenses.length) {
          vault.b2bPortal.licenses = filteredLic;
          dirty = true;
        }
      } else {
        vault.b2bPortal.licenses = [];
        dirty = true;
      }
      if (!vault.b2bPortal.temporaryLicenseSeeded) {
        const hasTemp = vault.b2bPortal.licenses.some(
          (l: any) =>
            l.id === 'lic_temporary' ||
            String(l.licenseKey || '').toLowerCase() === 'temporary'
        );
        if (!hasTemp) {
          vault.b2bPortal.licenses = [
            createTemporaryClientLicense(),
            ...vault.b2bPortal.licenses,
          ];
        }
        vault.b2bPortal.temporaryLicenseSeeded = true;
        dirty = true;
      }
      if (Array.isArray(vault.b2bPortal.enquiries)) {
        const filteredEnq = vault.b2bPortal.enquiries.filter(
          (e: any) => e.id !== 'enq_sample_1'
        );
        if (filteredEnq.length !== vault.b2bPortal.enquiries.length) {
          vault.b2bPortal.enquiries = filteredEnq;
          dirty = true;
        }
      }
      if (dirty) {
        saveVault(vault);
      }
    }
    return vault.b2bPortal as B2BPortalState;
  }

  function saveB2BPortalState(state: B2BPortalState) {
    const vault = loadVault() as any;
    vault.b2bPortal = state;
    vault.updatedAt = new Date().toISOString();
    saveVault(vault);
  }

  function getUniversalEmailConfigForTenant(tenantId: string) {
    const v = loadTenantVault(tenantId) as any;
    const cfg = v?.configs?.universal_email;
    const pwd = getTenantSecretPlain(tenantId, 'UNIVERSAL_EMAIL_PASSWORD');
    if (cfg && (cfg.connected || cfg.verified) && cfg.email && pwd) {
      return {
        preset: (cfg.preset || 'gmail') as any,
        email: String(cfg.email),
        password: pwd,
        imapHost: String(cfg.imapHost || 'imap.gmail.com'),
        imapPort: Number(cfg.imapPort || 993),
        smtpHost: String(cfg.smtpHost || 'smtp.gmail.com'),
        smtpPort: Number(cfg.smtpPort || 465),
      };
    }
    return null;
  }

  function getAdminUniversalEmailConfig() {
    return getUniversalEmailConfigForTenant('admin_default');
  }

  function getPreviewOwnerTenantId(): string {
    return deriveTenantIdFromLicense('temporary', 'CLIENT');
  }

  function detectActiveAdminMailTransport(): {
    configured: boolean;
    provider: string;
    senderEmail: string;
    label: string;
  } {
    const nangoConn = getTenantNangoEmailConnection('admin_default');
    if (nangoConn) {
      const sender = String(nangoConn.email || nangoConn.accountHandle || 'Connected Mailbox');
      return {
        configured: true,
        provider: 'Nango Connected Email',
        senderEmail: sender,
        label: `Ready via Gmail/OAuth (${sender})`,
      };
    }
    const univCfg = getAdminUniversalEmailConfig();
    if (univCfg) {
      return {
        configured: true,
        provider: `Universal Email (${univCfg.preset})`,
        senderEmail: univCfg.email,
        label: `Ready via ${univCfg.email}`,
      };
    }
    const smtpUser = getSecretPlain('GMAIL_SMTP_USER');
    const smtpPass = getSecretPlain('GMAIL_SMTP_APP_PASSWORD');
    if (smtpUser && smtpPass) {
      return {
        configured: true,
        provider: 'Gmail / SMTP',
        senderEmail: smtpUser,
        label: `Ready via SMTP (${smtpUser})`,
      };
    }
    if (getSecretPlain('RESEND_API_KEY')) {
      const sender = getSecretPlain('RESEND_FROM_EMAIL') || 'onboarding@resend.dev';
      return {
        configured: true,
        provider: 'Resend HTTPS API',
        senderEmail: sender,
        label: `Ready via Resend (${sender})`,
      };
    }
    if (getSecretPlain('BREVO_API_KEY') && getSecretPlain('BREVO_FROM_EMAIL')) {
      const sender = getSecretPlain('BREVO_FROM_EMAIL');
      return {
        configured: true,
        provider: 'Brevo HTTPS API',
        senderEmail: sender,
        label: `Ready via Brevo (${sender})`,
      };
    }
    if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
      return {
        configured: true,
        provider: 'Server SMTP Env',
        senderEmail: process.env.SMTP_USER,
        label: `Ready via Server SMTP (${process.env.SMTP_USER})`,
      };
    }
    const previewTenantId = getPreviewOwnerTenantId();
    const previewNango = getTenantNangoEmailConnection(previewTenantId);
    if (previewNango) {
      const sender = String(previewNango.email || previewNango.accountHandle || 'Connected Mailbox');
      return {
        configured: true,
        provider: 'Connected Channel Email',
        senderEmail: sender,
        label: `Ready via ${sender}`,
      };
    }
    const previewUniv = getUniversalEmailConfigForTenant(previewTenantId);
    if (previewUniv) {
      return {
        configured: true,
        provider: `Universal Email (${previewUniv.preset})`,
        senderEmail: previewUniv.email,
        label: `Ready via ${previewUniv.email}`,
      };
    }
    return {
      configured: false,
      provider: 'Not connected',
      senderEmail: '',
      label: 'No email sender connected yet — connect Gmail or SMTP in Settings',
    };
  }

  async function dispatchInternalEmailNotification(
    to: string,
    subject: string,
    bodyText: string,
    replyTo?: string
  ): Promise<{ ok: boolean; detail: string }> {
    const cleanTo = String(to || '').trim();
    if (!cleanTo || !cleanTo.includes('@')) {
      return { ok: false, detail: 'No valid recipient email' };
    }

    const errors: string[] = [];

    // 1. Nango connected Gmail / Outlook mailbox on admin_default
    const nangoConn = getTenantNangoEmailConnection('admin_default');
    if (nangoConn) {
      try {
        const enrichedBody = replyTo
          ? `${bodyText}\n\n---\nReply-To: ${replyTo}`
          : bodyText;
        const nangoRes = await sendEmailViaNangoProxy('admin_default', {
          to: cleanTo,
          subject,
          body: enrichedBody,
        });
        if (nangoRes.ok) {
          return {
            ok: true,
            detail: `Emailed via Nango (${nangoRes.from || nangoConn.accountHandle}) to ${cleanTo}`,
          };
        }
        if (nangoRes.error) errors.push(`Nango: ${nangoRes.error}`);
      } catch (e: any) {
        errors.push(`Nango: ${e?.message || 'failed'}`);
      }
    }

    // 2. Universal Email / Gmail App Password / Brokerage IMAP+SMTP saved in admin_default vault
    const univCfg = getAdminUniversalEmailConfig();
    if (univCfg) {
      try {
        const enrichedBody = replyTo
          ? `${bodyText}\n\n---\nReply directly to prospect: ${replyTo}`
          : bodyText;
        await sendUniversalEmailMessage(univCfg, {
          to: cleanTo,
          subject,
          body: enrichedBody,
        });
        return {
          ok: true,
          detail: `Emailed via ${univCfg.email} SMTP to ${cleanTo}`,
        };
      } catch (e: any) {
        errors.push(`Universal Email: ${e?.message || 'failed'}`);
      }
    }

    // 3. Resend HTTPS API
    const resendKey = getSecretPlain('RESEND_API_KEY');
    const resendFromEmail =
      getSecretPlain('RESEND_FROM_EMAIL') || 'onboarding@resend.dev';
    const resendFromName =
      getSecretPlain('RESEND_FROM_NAME') || 'Estate Flow Ai';
    if (resendKey) {
      try {
        const resp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: `${resendFromName} <${resendFromEmail}>`,
            to: [cleanTo],
            subject,
            text: bodyText,
            ...(replyTo && replyTo.includes('@') ? { reply_to: replyTo } : {}),
          }),
        });
        if (resp.ok) {
          return { ok: true, detail: `Sent via Resend HTTPS API to ${cleanTo}` };
        }
        const rErr = await resp.json().catch(() => ({}));
        errors.push(`Resend HTTP ${resp.status}: ${rErr?.message || 'rejected'}`);
      } catch (e: any) {
        errors.push(`Resend: ${e?.message || 'failed'}`);
      }
    }

    // 4. Brevo V3 HTTPS API
    const brevoKey = getSecretPlain('BREVO_API_KEY');
    const brevoFromEmail = getSecretPlain('BREVO_FROM_EMAIL');
    const brevoFromName =
      getSecretPlain('BREVO_FROM_NAME') || 'Estate Flow Ai';
    if (brevoKey && brevoFromEmail) {
      try {
        const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: {
            'api-key': brevoKey,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            sender: { name: brevoFromName, email: brevoFromEmail },
            to: [{ email: cleanTo }],
            subject,
            textContent: bodyText,
            ...(replyTo && replyTo.includes('@')
              ? { replyTo: { email: replyTo } }
              : {}),
          }),
        });
        if (resp.ok) {
          return { ok: true, detail: `Sent via Brevo V3 HTTPS API to ${cleanTo}` };
        }
        const bErr = await resp.json().catch(() => ({}));
        errors.push(`Brevo HTTP ${resp.status}: ${bErr?.message || 'rejected'}`);
      } catch (e: any) {
        errors.push(`Brevo: ${e?.message || 'failed'}`);
      }
    }

    // 5. Gmail / Custom SMTP via Nodemailer (vault or process.env)
    const smtpUser = getSecretPlain('GMAIL_SMTP_USER') || process.env.SMTP_USER || '';
    const smtpPass =
      getSecretPlain('GMAIL_SMTP_APP_PASSWORD') || process.env.SMTP_PASS || '';
    const smtpHost =
      getSecretPlain('GMAIL_SMTP_HOST') || process.env.SMTP_HOST || 'smtp.gmail.com';
    const smtpPort = Number(process.env.SMTP_PORT || 465);

    if (smtpUser && smtpPass) {
      try {
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpPort === 465,
          auth: { user: smtpUser, pass: smtpPass },
        });
        await transporter.sendMail({
          from: `Estate Flow Ai Enquiries <${smtpUser}>`,
          to: cleanTo,
          subject,
          text: bodyText,
          ...(replyTo && replyTo.includes('@') ? { replyTo } : {}),
        });
        transporter.close();
        return { ok: true, detail: `Sent via SMTP (${smtpUser}) to ${cleanTo}` };
      } catch (e: any) {
        errors.push(`SMTP: ${e?.message || 'failed'}`);
      }
    }

    // 6. Owner Preview ('temporary') Workspace fallback if admin_default has no sender configured
    const previewTenantId = getPreviewOwnerTenantId();
    const previewNango = getTenantNangoEmailConnection(previewTenantId);
    if (previewNango) {
      try {
        const enrichedBody = replyTo
          ? `${bodyText}\n\n---\nReply-To: ${replyTo}`
          : bodyText;
        const nangoRes = await sendEmailViaNangoProxy(previewTenantId, {
          to: cleanTo,
          subject,
          body: enrichedBody,
        });
        if (nangoRes.ok) {
          return {
            ok: true,
            detail: `Emailed via connected Gmail (${nangoRes.from || previewNango.accountHandle}) to ${cleanTo}`,
          };
        }
        if (nangoRes.error) errors.push(`Connected Gmail: ${nangoRes.error}`);
      } catch (e: any) {
        errors.push(`Connected Gmail: ${e?.message || 'failed'}`);
      }
    }

    const previewUniv = getUniversalEmailConfigForTenant(previewTenantId);
    if (previewUniv) {
      try {
        const enrichedBody = replyTo
          ? `${bodyText}\n\n---\nReply directly to prospect: ${replyTo}`
          : bodyText;
        await sendUniversalEmailMessage(previewUniv, {
          to: cleanTo,
          subject,
          body: enrichedBody,
        });
        return {
          ok: true,
          detail: `Emailed via ${previewUniv.email} SMTP to ${cleanTo}`,
        };
      } catch (e: any) {
        errors.push(`Preview Email: ${e?.message || 'failed'}`);
      }
    }

    return {
      ok: false,
      detail:
        errors.length > 0
          ? `Email dispatch skipped (${errors[0]})`
          : 'No email sender connected yet — connect Gmail or SMTP in Admin Settings.',
    };
  }

  // Enable CORS on public & auth endpoints so a Hostinger standalone website can communicate with this VPS/Render server
  app.use(['/api/public', '/api/auth', '/api/webhooks'], (req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header(
      'Access-Control-Allow-Headers',
      'Origin, X-Requested-With, Content-Type, Accept, Authorization'
    );
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
    next();
  });

  app.get('/api/public/portal-config', (_req, res) => {
    const state = loadB2BPortalState();
    res.json({
      ok: true,
      settings: state.settings,
    });
  });

  app.post('/api/public/b2b-enquiry', async (req, res) => {
    const {
      agencyName,
      contactName,
      email,
      phone,
      teamSize,
      monthlyLeads,
      message,
      source,
      selectedPlan,
      billingCycle,
    } = req.body || {};

    if (!contactName || !email || !phone) {
      return res.status(400).json({
        ok: false,
        error: 'Please provide your name, work email, and phone/WhatsApp number.',
      });
    }

    const validPlan: 'Starter' | 'Growth' | 'Enterprise' | undefined =
      selectedPlan === 'Starter' ||
      selectedPlan === 'Growth' ||
      selectedPlan === 'Enterprise'
        ? selectedPlan
        : undefined;
    const validCycle: 'Monthly' | 'Annual' | undefined =
      billingCycle === 'Monthly' || billingCycle === 'Annual'
        ? billingCycle
        : undefined;

    const state = loadB2BPortalState();
    const newEnquiry: B2BEnquiryRecord = {
      id: `enq_${Date.now()}`,
      agencyName: (agencyName || 'Real Estate Brokerage').trim(),
      contactName: contactName.trim(),
      email: email.trim(),
      phone: phone.trim(),
      teamSize: (teamSize || '5-10 Agents').trim(),
      monthlyLeads: (monthlyLeads || '100-300 Leads/mo').trim(),
      message: (
        message || 'Interested in deploying the 24/7 AI Real Estate Workforce.'
      ).trim(),
      source: (source || 'Public Landing Page').trim(),
      ...(validPlan ? { selectedPlan: validPlan } : {}),
      ...(validCycle ? { billingCycle: validCycle } : {}),
      status: 'NEW',
      createdAt: new Date().toISOString(),
    };

    const ownerEmail =
      state.settings.notificationEmail ||
      getSecretPlain('RESEND_FROM_EMAIL') ||
      getSecretPlain('BREVO_FROM_EMAIL') ||
      getSecretPlain('GMAIL_SMTP_USER') ||
      'khushi4762@gmail.com';

    let emailResultDetail = 'Saved to Admin Enquiries Hub';
    if (ownerEmail) {
      const planLine = validPlan
        ? `Requested Plan: ${validPlan}${validCycle ? ` (${validCycle})` : ''}\n`
        : '';
      const alertResult = await dispatchInternalEmailNotification(
        ownerEmail,
        `New Website Enquiry${validPlan ? ` [${validPlan}]` : ''}: ${newEnquiry.agencyName} (${newEnquiry.contactName})`,
        `New Website Enquiry Received!\n\n` +
          `Agency / Company: ${newEnquiry.agencyName}\n` +
          `Contact Name: ${newEnquiry.contactName}\n` +
          `Email: ${newEnquiry.email}\n` +
          `Phone / WhatsApp: ${newEnquiry.phone}\n` +
          planLine +
          `Team Size: ${newEnquiry.teamSize}\n` +
          `Monthly Lead Volume: ${newEnquiry.monthlyLeads}\n` +
          `Source: ${newEnquiry.source}\n\n` +
          `Requirements / Notes:\n${newEnquiry.message}\n\n` +
          `Next Step: Reply directly to this email or open your Developer Panel -> Enquiries to issue their License Key.`,
        newEnquiry.email
      );
      emailResultDetail = alertResult.detail;
    }

    // Also send confirmation email to the prospect if Resend/Brevo is connected
    await dispatchInternalEmailNotification(
      newEnquiry.email,
      `We received your ${state.settings.brandName} Strategy Call Request`,
      `Hi ${newEnquiry.contactName},\n\n` +
        `Thank you for requesting a live strategy walkthrough of ${state.settings.brandName} for ${newEnquiry.agencyName}.\n\n` +
        `Our engineering & onboarding specialist will connect with you on call/WhatsApp (${newEnquiry.phone}) shortly to walk you through the AI Employees, connect your channels, and activate your dedicated Client License Key.\n\n` +
        `Best regards,\n${state.settings.brandName} Team`
    );

    newEnquiry.emailAlertStatus = emailResultDetail;
    state.enquiries = [newEnquiry, ...state.enquiries];
    saveB2BPortalState(state);

    // Also push into inboundWebsiteLeads so it automatically syncs into Leads DB & Live Bot Logs
    const syncedLead: InboundWebsiteLeadRecord = {
      id: `enq-lead-${newEnquiry.id}`,
      name: `${newEnquiry.contactName} (${newEnquiry.agencyName})`,
      email: newEnquiry.email,
      phone: newEnquiry.phone,
      source: newEnquiry.source || 'Landing Page Enquiry',
      budget: newEnquiry.monthlyLeads || 'B2B Agency',
      timeline: 'Immediate',
      propertyInterest: `${newEnquiry.agencyName} · ${newEnquiry.teamSize}`,
      qualificationScore: 95,
      status: 'AI Qualified',
      assignedEmployeeId: 'elena',
      notes: `Landing Page Enquiry: "${newEnquiry.message}" (${newEnquiry.teamSize}, ${newEnquiry.monthlyLeads})`,
      websiteDomain: newEnquiry.source || 'Public Landing Page',
      receivedAtIso: newEnquiry.createdAt,
    };
    inboundWebsiteLeads.unshift(syncedLead);

    res.json({
      ok: true,
      enquiry: newEnquiry,
      lead: syncedLead,
      emailAlertStatus: emailResultDetail,
      whatsappNumber: state.settings.whatsappNumber,
      calendlyUrl: state.settings.calendlyUrl,
      notificationEmail: ownerEmail,
    });
  });

  // Real Built-In Strategy Call Slot Booking (No Fake Calendly Link Needed!)
  app.post('/api/public/book-strategy-call', async (req, res) => {
    const {
      enquiryId,
      agencyName,
      contactName,
      email,
      phone,
      dateStr,
      timeSlot,
    } = req.body || {};

    if (!dateStr || !timeSlot) {
      return res.status(400).json({
        ok: false,
        error: 'Please select both a preferred date and time slot for your call.',
      });
    }

    const state = loadB2BPortalState();
    const slotLabel = `${dateStr} at ${timeSlot}`;

    // Update the enquiry status to CALL_SCHEDULED and append the booked slot
    state.enquiries = state.enquiries.map((e) =>
      e.id === enquiryId || (email && e.email.toLowerCase() === String(email).toLowerCase())
        ? {
            ...e,
            status: 'CALL_SCHEDULED',
            message: `${e.message} | 📅 Booked Strategy Call: ${slotLabel}`,
          }
        : e
    );
    saveB2BPortalState(state);

    const ownerEmail =
      state.settings.notificationEmail ||
      getSecretPlain('RESEND_FROM_EMAIL') ||
      getSecretPlain('BREVO_FROM_EMAIL') ||
      getSecretPlain('GMAIL_SMTP_USER') ||
      'khushi4762@gmail.com';

    await dispatchInternalEmailNotification(
      ownerEmail,
      `Strategy Call Booked: ${agencyName || contactName} (${slotLabel})`,
      `A website prospect just booked a Strategy Call slot on your Landing Page!\n\n` +
        `Agency: ${agencyName || 'Brokerage'}\n` +
        `Contact: ${contactName}\n` +
        `Phone / WhatsApp: ${phone}\n` +
        `Email: ${email}\n` +
        `Booked Call Slot: ${slotLabel}\n\n` +
        `Open your Developer Panel -> Enquiries to view their details and issue their License Key.`,
      email ? String(email) : undefined
    );

    if (email && String(email).includes('@')) {
      await dispatchInternalEmailNotification(
        String(email),
        `Confirmed: Strategy Call for ${agencyName || contactName} (${slotLabel})`,
        `Hi ${contactName || 'there'},\n\n` +
          `Your onboarding & strategy call for ${state.settings.brandName} is confirmed for:\n` +
          `📅 Date & Time: ${slotLabel}\n` +
          `📞 Phone / WhatsApp we will reach you on: ${phone}\n\n` +
          `During this call, we will walk you through the platform, help connect your channels, and issue your Client License Key.\n\n` +
          `Best regards,\n${state.settings.brandName} Team (${ownerEmail})`
      );
    }

    res.json({
      ok: true,
      slotLabel,
      ownerEmail,
      whatsappNumber: state.settings.whatsappNumber,
    });
  });

  // Backend Workspace State Persistence (Strictly Isolated Per Tenant!)
  app.get('/api/brokerage/workspace', (req, res) => {
    const tenant = resolveRequestTenant(req);
    const isolatedWs = loadTenantWorkspace(tenant.tenantId);
    if (isolatedWs) {
      return res.json({
        ok: true,
        tenantId: tenant.tenantId,
        workspace: isolatedWs,
      });
    }
    if (tenant.tenantId === 'admin_default') {
      const vault = loadVault() as any;
      return res.json({
        ok: true,
        tenantId: tenant.tenantId,
        workspace: vault.brokerageWorkspace || null,
      });
    }
    return res.json({
      ok: true,
      tenantId: tenant.tenantId,
      workspace: null,
    });
  });

  app.post('/api/brokerage/workspace', (req, res) => {
    const tenant = resolveRequestTenant(req);
    const {
      employees,
      humanAgents,
      properties,
      leads,
      reminders,
      scheduledMeetings,
      deletedLeadIds,
    } = req.body || {};
    const existing = loadTenantWorkspace(tenant.tenantId) || {};
    const deletedSet = new Set(
      Array.isArray(deletedLeadIds) ? deletedLeadIds.map(String) : []
    );
    const nowMs = Date.now();

    let mergedLeads = leads;
    if (Array.isArray(leads) && Array.isArray(existing.leads)) {
      const incomingIds = new Set(leads.map((l: any) => String(l?.id || '')));
      const recentServerLeads = existing.leads.filter((l: any) => {
        if (!l?.id || incomingIds.has(String(l.id)) || deletedSet.has(String(l.id))) {
          return false;
        }
        if (!l.serverAutoCaptured) return false;
        const createdMs = l.createdAt ? new Date(l.createdAt).getTime() : nowMs;
        return !Number.isNaN(createdMs) && nowMs - createdMs <= 120_000;
      });
      if (recentServerLeads.length > 0) {
        mergedLeads = [...recentServerLeads, ...leads];
      }
    }

    let mergedMeetings = scheduledMeetings;
    if (
      Array.isArray(scheduledMeetings) &&
      Array.isArray(existing.scheduledMeetings)
    ) {
      const incomingMeetingIds = new Set(
        scheduledMeetings.map((m: any) => String(m?.id || ''))
      );
      const recentServerMeetings = existing.scheduledMeetings.filter((m: any) => {
        if (!m?.id || incomingMeetingIds.has(String(m.id))) return false;
        if (!m.serverAutoCaptured) return false;
        const createdMs = m.createdAt ? new Date(m.createdAt).getTime() : nowMs;
        return !Number.isNaN(createdMs) && nowMs - createdMs <= 120_000;
      });
      if (recentServerMeetings.length > 0) {
        mergedMeetings = [...recentServerMeetings, ...scheduledMeetings];
      }
    }

    const perms = normalizeClientPermissions(
      tenant.permissions,
      tenant.role === 'ADMIN'
    );
    const allowEmployees =
      tenant.role === 'ADMIN' || perms.canManageAiEmployees;
    const allowHumanAgents =
      tenant.role === 'ADMIN' || perms.canManageHumanAgents;
    const allowProperties =
      tenant.role === 'ADMIN' || perms.canEditProperties;
    const allowLeads = tenant.role === 'ADMIN' || perms.canEditLeads;

    const nextWs = {
      ...existing,
      ...(allowEmployees && Array.isArray(employees) ? { employees } : {}),
      ...(allowHumanAgents && Array.isArray(humanAgents)
        ? { humanAgents }
        : {}),
      ...(allowProperties && Array.isArray(properties) ? { properties } : {}),
      ...(allowLeads && Array.isArray(mergedLeads)
        ? { leads: mergedLeads }
        : {}),
      ...(allowLeads && Array.isArray(reminders) ? { reminders } : {}),
      ...(allowLeads && Array.isArray(mergedMeetings)
        ? { scheduledMeetings: mergedMeetings }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    saveTenantWorkspace(tenant.tenantId, nextWs);

    if (tenant.tenantId === 'admin_default') {
      const vault = loadVault() as any;
      vault.brokerageWorkspace = nextWs;
      saveVault(vault);
    }

    res.json({
      ok: true,
      tenantId: tenant.tenantId,
      updatedAt: nextWs.updatedAt,
    });
  });

  function signSessionToken(payload: Record<string, any>): string {
    const dataStr = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto
      .createHmac('sha256', VAULT_SECRET)
      .update(dataStr)
      .digest('base64url');
    return `${dataStr}.${sig}`;
  }

  function verifySessionToken(token: string): Record<string, any> | null {
    if (!token || !token.includes('.')) return null;
    const [dataStr, sig] = token.split('.');
    const expected = crypto
      .createHmac('sha256', VAULT_SECRET)
      .update(dataStr)
      .digest('base64url');
    if (sig !== expected) return null;
    try {
      return JSON.parse(Buffer.from(dataStr, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
  }

  function buildIcsCalendarInvite(params: {
    uid: string;
    summary: string;
    description: string;
    location: string;
    startIso: string;
    endIso: string;
    organizerName: string;
    organizerEmail: string;
    agentName: string;
    agentEmail: string;
    leadName: string;
    leadEmail: string;
  }): string {
    const toIcsDate = (iso: string) =>
      new Date(iso)
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}/, '');
    const nowStamp = toIcsDate(new Date().toISOString());
    const startStamp = toIcsDate(params.startIso);
    const endStamp = toIcsDate(params.endIso);
    const cleanDesc = (params.description || '')
      .replace(/\r?\n/g, '\\n')
      .replace(/,/g, '\\,');

    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Estate Flow Ai Brokerage OS//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      `UID:${params.uid}`,
      `DTSTAMP:${nowStamp}`,
      `DTSTART:${startStamp}`,
      `DTEND:${endStamp}`,
      `SUMMARY:${params.summary}`,
      `DESCRIPTION:${cleanDesc}`,
      `LOCATION:${params.location}`,
      `ORGANIZER;CN="${params.organizerName}":mailto:${params.organizerEmail}`,
      ...(params.agentEmail
        ? [
            `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN="${params.agentName}":mailto:${params.agentEmail}`,
          ]
        : []),
      ...(params.leadEmail
        ? [
            `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN="${params.leadName}":mailto:${params.leadEmail}`,
          ]
        : []),
      'STATUS:CONFIRMED',
      'SEQUENCE:0',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
  }

  // Owner-Centric Human Agent Showing & Calendar Invite Dispatcher (No Employee Login Needed!)
  app.post('/api/calendar/book-agent-meeting', async (req, res) => {
    const {
      title,
      description,
      propertyTitle,
      startIso,
      endIso,
      durationMinutes,
      agentId,
      agentName,
      agentEmail,
      agentPhone,
      agentBookingUrl,
      leadId,
      leadName,
      leadEmail,
    } = req.body || {};

    if (!startIso || !agentName) {
      return res.status(400).json({
        ok: false,
        error: 'Meeting start time and assigned human agent are required.',
      });
    }

    const computedEndIso =
      endIso ||
      new Date(
        new Date(startIso).getTime() + (Number(durationMinutes) || 45) * 60000
      ).toISOString();

    const uid = `showing-${Date.now()}@estateflow.ai`;
    const organizerEmail =
      getSecretPlain('RESEND_FROM_EMAIL') ||
      getSecretPlain('BREVO_FROM_EMAIL') ||
      getSecretPlain('GMAIL_SMTP_USER') ||
      'bookings@estateflow.ai';

    const icsContent = buildIcsCalendarInvite({
      uid,
      summary: title || `Property Showing: ${propertyTitle || 'Luxury Listing'}`,
      description:
        description ||
        `Assigned Agent: ${agentName} (${agentEmail || ''})\nBuyer: ${
          leadName || ''
        } (${leadEmail || ''})`,
      location: propertyTitle || 'Brokerage Property Showing',
      startIso,
      endIso: computedEndIso,
      organizerName: 'Estate Flow Ai Booking Desk',
      organizerEmail,
      agentName: agentName || 'Assigned Agent',
      agentEmail: agentEmail || '',
      leadName: leadName || 'Valued Buyer',
      leadEmail: leadEmail || '',
    });

    const formattedSlot = new Date(startIso).toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    // Generate universal 1-click "Add to Google Calendar" URL for both the Human Agent & Buyer
    const toGCalDates = (s: string, e: string) => {
      const fmt = (iso: string) =>
        new Date(iso)
          .toISOString()
          .replace(/[-:]/g, '')
          .replace(/\.\d{3}/, '');
      return `${fmt(s)}/${fmt(e)}`;
    };
    const gcalTemplateLink = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(
      title || `Property Showing: ${propertyTitle}`
    )}&dates=${toGCalDates(startIso, computedEndIso)}&details=${encodeURIComponent(
      `${description || ''}\nAssigned Agent: ${agentName} (${agentEmail})\nBuyer: ${leadName} (${leadEmail})`
    )}&location=${encodeURIComponent(propertyTitle || '')}`;

    const dispatchedTo: string[] = [];

    // 1. Send Calendar Assignment & .ics Invite to the Human Agent's Email (Owner doesn't need employee login!)
    if (agentEmail && agentEmail.includes('@')) {
      const agentMailRes = await dispatchInternalEmailNotification(
        agentEmail,
        `📅 New Showing Assigned to You: ${
          propertyTitle || title
        } (${formattedSlot})`,
        `Hi ${agentName},\n\n` +
          `The brokerage desk has assigned a confirmed property showing to you:\n\n` +
          `• Property: ${propertyTitle || title}\n` +
          `• Date & Time: ${formattedSlot} (${durationMinutes || 45} mins)\n` +
          `• Buyer / Client: ${leadName || 'Client'} (${leadEmail || 'N/A'})\n` +
          `• Briefing Notes: ${description || 'Qualified buyer tour.'}\n\n` +
          `👉 Click here to add this showing to your Google/Phone Calendar in 1 click:\n${gcalTemplateLink}\n\n` +
          (agentBookingUrl
            ? `Your Booking Link on file: ${agentBookingUrl}\n\n`
            : '') +
          `— Estate Flow Ai Brokerage Desk`
      );
      if (agentMailRes.ok) {
        dispatchedTo.push(`Agent Email (${agentEmail})`);
      }
    }

    // 2. Send Calendar Confirmation to the Buyer Lead's Email
    if (leadEmail && leadEmail.includes('@')) {
      const buyerMailRes = await dispatchInternalEmailNotification(
        leadEmail,
        `📅 Confirmed Property Viewing: ${
          propertyTitle || title
        } with ${agentName}`,
        `Hi ${leadName || 'there'},\n\n` +
          `Your private property viewing has been scheduled:\n\n` +
          `• Property: ${propertyTitle || title}\n` +
          `• Date & Time: ${formattedSlot} (${durationMinutes || 45} mins)\n` +
          `• Your Senior Agent: ${agentName} (${agentEmail || ''}${
            agentPhone ? ` · ${agentPhone}` : ''
          })\n\n` +
          `👉 Add this viewing to your Calendar:\n${gcalTemplateLink}\n\n` +
          `Best regards,\nEstate Flow Ai`
      );
      if (buyerMailRes.ok) {
        dispatchedTo.push(`Buyer Email (${leadEmail})`);
      }
    }

    const meetingRecord = {
      id: `mtg-${Date.now()}`,
      title: title || `Showing: ${propertyTitle}`,
      startIso,
      endIso: computedEndIso,
      durationMinutes: Number(durationMinutes) || 45,
      agentId: agentId || 'agent-1',
      agentName,
      agentEmail: agentEmail || '',
      calendarId: agentEmail || 'brokerage-master',
      leadId,
      leadName: leadName || 'Buyer',
      leadEmail: leadEmail || '',
      propertyTitle: propertyTitle || 'Luxury Listing',
      source:
        dispatchedTo.length > 0
          ? `Dispatched Invite (${dispatchedTo.join(' & ')})`
          : 'Brokerage Master Schedule',
      htmlLink: gcalTemplateLink,
      icsContent,
    };

    const vault = loadVault() as any;
    vault.scheduledMeetings = [
      meetingRecord,
      ...(Array.isArray(vault.scheduledMeetings) ? vault.scheduledMeetings : []),
    ];
    saveVault(vault);

    return res.json({
      ok: true,
      meeting: meetingRecord,
      htmlLink: gcalTemplateLink,
      dispatchedSummary:
        dispatchedTo.length > 0
          ? `Calendar invite emailed directly to ${dispatchedTo.join(' & ')}`
          : 'Logged on Brokerage Master Schedule & generated 1-click Calendar Invite link (Connect Resend or Brevo in Email settings to auto-email invites to agents)',
    });
  });

  app.post('/api/auth/verify-license', (req, res) => {
    const { licenseKey, email } = req.body || {};
    const cleanKey = String(licenseKey || '').trim();
    const cleanEmail = String(email || '')
      .trim()
      .toLowerCase();

    if (!cleanKey) {
      return res.status(400).json({
        ok: false,
        error: 'Please enter your License Key or Admin Access Key.',
      });
    }

    const state = loadB2BPortalState();

    // 1. Check Master Admin Key
    if (cleanKey === state.masterAdminKey) {
      const sessionPayload = {
        tenantId: 'admin_default',
        role: 'ADMIN' as const,
        agencyName: `${state.settings.brandName} (Admin)`,
        clientName: 'Brokerage Owner',
        clientEmail: cleanEmail || state.settings.notificationEmail,
        licenseKey: cleanKey,
        planTier: 'Enterprise',
        permissions: { ...FULL_CLIENT_PERMISSIONS },
        issuedAt: Date.now(),
      };
      const signedToken = signTenantSession(sessionPayload);
      setTenantSessionCookie(res, signedToken);
      if (cleanEmail) {
        upsertTenantAccount({
          tenantId: 'admin_default',
          email: cleanEmail,
          agencyName: sessionPayload.agencyName,
          clientName: sessionPayload.clientName,
          role: 'ADMIN',
          licenseKey: cleanKey,
          planTier: 'Enterprise',
          permissions: { ...FULL_CLIENT_PERMISSIONS },
          createdAt: new Date().toISOString(),
          lastLoginAt: new Date().toISOString(),
        });
      }
      return res.json({
        ok: true,
        role: 'ADMIN',
        token: signedToken,
        session: sessionPayload,
      });
    }

    // 2. Check Client Licenses
    const matched = state.licenses.find(
      (lic) => lic.licenseKey.toUpperCase() === cleanKey.toUpperCase()
    );

    if (!matched) {
      return res.status(401).json({
        ok: false,
        error:
          'Invalid License Key. Book a strategy call and complete payment to receive your activation key.',
      });
    }

    if (matched.status !== 'ACTIVE') {
      return res.status(403).json({
        ok: false,
        error:
          'This License Key has been suspended by the administrator. Please contact support.',
      });
    }

    if (
      matched.expiresAt &&
      new Date(matched.expiresAt).getTime() < Date.now()
    ) {
      return res.status(403).json({
        ok: false,
        error: 'This License Key has expired. Please renew your subscription.',
      });
    }

    if (
      cleanEmail &&
      matched.clientEmail &&
      matched.clientEmail.toLowerCase() !== cleanEmail
    ) {
      return res.status(401).json({
        ok: false,
        error:
          'This License Key is bound to a different registered agency email address.',
      });
    }

    matched.lastLoginAt = new Date().toISOString();
    saveB2BPortalState(state);

    const tenantId = deriveTenantIdFromLicense(matched.licenseKey, 'CLIENT');
    const resolvedPermissions = normalizeClientPermissions(matched.permissions, false);
    const sessionPayload = {
      tenantId,
      role: 'CLIENT' as const,
      agencyName: matched.agencyName,
      clientName: matched.clientName,
      clientEmail: matched.clientEmail,
      licenseKey: matched.licenseKey,
      planTier: matched.planTier,
      permissions: resolvedPermissions,
      issuedAt: Date.now(),
    };
    const signedToken = signTenantSession(sessionPayload);
    setTenantSessionCookie(res, signedToken);

    upsertTenantAccount({
      tenantId,
      email: (cleanEmail || matched.clientEmail || '').toLowerCase(),
      agencyName: matched.agencyName,
      clientName: matched.clientName,
      role: 'CLIENT',
      licenseKey: matched.licenseKey,
      planTier: matched.planTier,
      permissions: resolvedPermissions,
      createdAt: matched.createdAt || new Date().toISOString(),
      lastLoginAt: new Date().toISOString(),
    });

    return res.json({
      ok: true,
      role: 'CLIENT',
      token: signedToken,
      session: sessionPayload,
    });
  });

  // 2A-bis. Register every new signup as a LOCKED client dashboard in Admin Panel
  app.post('/api/auth/register-signup', async (req, res) => {
    const {
      email,
      password,
      agencyName,
      clientName,
      discoverySource,
      discoveryDetail,
    } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPassword = String(password || '');
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ ok: false, error: 'Valid email is required.' });
    }
    if (cleanPassword.length < 6) {
      return res.status(400).json({
        ok: false,
        error: 'Password must be at least 6 characters.',
      });
    }

    const state = loadB2BPortalState();
    const adminEmail = String(
      state.settings.notificationEmail || 'khushi4762@gmail.com'
    )
      .trim()
      .toLowerCase();
    if (cleanEmail === adminEmail || cleanEmail === 'khushi4762@gmail.com') {
      return res.status(400).json({
        ok: false,
        error: 'This email is reserved for the platform administrator. Please use Sign In instead.',
      });
    }

    const accounts = loadTenantAccounts();
    const existingAcct = accounts.find(
      (a) => a.email.toLowerCase() === cleanEmail
    );
    const existing = state.licenses.find(
      (l) => l.clientEmail.toLowerCase() === cleanEmail
    );

    if (existing && existingAcct?.passwordHash) {
      return res.status(409).json({
        ok: false,
        error: 'An account with this email already exists. Please sign in instead.',
      });
    }

    const internalKey =
      existing?.licenseKey ||
      `ACCT-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const displayAgency =
      String(agencyName || '').trim() ||
      existing?.agencyName ||
      cleanEmail.split('@')[1]?.split('.')[0] ||
      'New Agency Signup';
    const displayClient =
      String(clientName || '').trim() ||
      existing?.clientName ||
      cleanEmail.split('@')[0] ||
      'Client';

    const newAccount: B2BClientLicense = existing
      ? {
          ...existing,
          agencyName: displayAgency,
          clientName: displayClient,
          discoverySource:
            String(discoverySource || '').trim() || existing.discoverySource,
          discoveryDetail:
            String(discoveryDetail || '').trim() || existing.discoveryDetail,
        }
      : {
          id: `lic_${Date.now()}`,
          agencyName: displayAgency,
          clientName: displayClient,
          clientEmail: cleanEmail,
          licenseKey: internalKey,
          planTier: 'Growth',
          billingCycle: 'Monthly',
          status: 'SUSPENDED', // Locked by default until Admin unlocks after demo call
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 86400000 * 3650).toISOString(),
          notes: 'New signup — locked pending demo call & admin unlock.',
          discoverySource: String(discoverySource || '').trim() || undefined,
          discoveryDetail: String(discoveryDetail || '').trim() || undefined,
          permissions: { ...FULL_CLIENT_PERMISSIONS },
        };

    if (!existing) {
      state.licenses = [newAccount, ...state.licenses];
    } else {
      state.licenses = state.licenses.map((l) =>
        l.id === existing.id ? newAccount : l
      );
    }
    saveB2BPortalState(state);

    const passwordCreds =
      cleanPassword.length >= 6 ? hashPassword(cleanPassword) : null;
    const tenantId = deriveTenantIdFromLicense(internalKey, 'CLIENT');

    upsertTenantAccount({
      tenantId,
      email: cleanEmail,
      agencyName: newAccount.agencyName,
      clientName: newAccount.clientName,
      role: 'CLIENT',
      licenseKey: internalKey,
      planTier: newAccount.planTier,
      permissions: newAccount.permissions,
      discoverySource: newAccount.discoverySource,
      discoveryDetail: newAccount.discoveryDetail,
      ...(passwordCreds
        ? {
            passwordSalt: passwordCreds.salt,
            passwordHash: passwordCreds.hash,
          }
        : {}),
      createdAt: newAccount.createdAt,
      lastLoginAt: newAccount.createdAt,
    });

    // If service_role key is configured, auto-create confirmed user without sending Supabase emails
    let supabaseCreatedOnServer = false;
    try {
      const sbCfg = getSupabaseConfig();
      if (sbCfg.keyMode === 'service_role' && cleanPassword.length >= 6) {
        const sb = getServerSupabaseClient();
        const { error: adminCreateErr } = await sb.auth.admin.createUser({
          email: cleanEmail,
          password: cleanPassword,
          email_confirm: true,
          user_metadata: {
            full_name: displayClient,
            agency_name: displayAgency,
          },
        });
        if (!adminCreateErr || /already/i.test(adminCreateErr.message || '')) {
          supabaseCreatedOnServer = true;
        }
      }
    } catch {
      // Non-blocking
    }

    const fallbackToken = signPendingAuthToken(cleanEmail);

    return res.json({
      ok: true,
      status: newAccount.status,
      accountId: newAccount.id,
      supabaseCreatedOnServer,
      fallbackToken,
    });
  });

  // 2A-bis2. Fallback Email + Password Sign-In when Supabase hits email rate limit / confirmation hold
  app.post('/api/auth/client-signin-fallback', (req, res) => {
    const { email, password } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPassword = String(password || '');

    if (!cleanEmail || !cleanPassword) {
      return res.status(400).json({ ok: false, error: 'Email and password are required.' });
    }

    const state = loadB2BPortalState();
    const adminEmail = String(
      state.settings.notificationEmail || 'khushi4762@gmail.com'
    )
      .trim()
      .toLowerCase();

    // Admin account must always authenticate via Supabase Auth
    if (cleanEmail === adminEmail || cleanEmail === 'khushi4762@gmail.com') {
      return res.status(401).json({
        ok: false,
        error: 'Invalid email or password.',
      });
    }

    const accounts = loadTenantAccounts();
    const acct = accounts.find((a) => a.email.toLowerCase() === cleanEmail);
    if (!acct || !acct.passwordSalt || !acct.passwordHash) {
      return res.status(401).json({
        ok: false,
        error: 'Invalid email or password.',
      });
    }

    if (!verifyPassword(cleanPassword, acct.passwordSalt, acct.passwordHash)) {
      return res.status(401).json({
        ok: false,
        error: 'Invalid email or password.',
      });
    }

    const matched = state.licenses.find(
      (l) => l.clientEmail.toLowerCase() === cleanEmail
    );
    if (!matched) {
      return res.status(401).json({
        ok: false,
        error: 'Account not found. Please sign up first.',
      });
    }

    const discoverySource =
      matched.discoverySource || acct.discoverySource || '';
    const tenantId = deriveTenantIdFromLicense(matched.licenseKey, 'CLIENT');
    const resolvedPermissions = normalizeClientPermissions(
      matched.permissions,
      false
    );

    const sessionPayload = {
      tenantId,
      role: 'CLIENT' as const,
      agencyName: matched.agencyName,
      clientName: matched.clientName,
      clientEmail: cleanEmail,
      licenseKey: matched.licenseKey,
      planTier: matched.planTier,
      permissions: resolvedPermissions,
      issuedAt: Date.now(),
    };
    const signedToken = signTenantSession(sessionPayload);

    if (matched.status !== 'ACTIVE') {
      return res.json({
        ok: true,
        activated: false,
        locked: true,
        discoverySource,
        agencyName: matched.agencyName,
        clientName: matched.clientName,
        fallbackToken: signPendingAuthToken(cleanEmail),
        error:
          'Your dashboard is currently locked. Book a free demo call on Calendly and our team will unlock your workspace.',
      });
    }

    matched.lastLoginAt = new Date().toISOString();
    saveB2BPortalState(state);
    setTenantSessionCookie(res, signedToken);

    return res.json({
      ok: true,
      activated: true,
      locked: false,
      discoverySource,
      role: 'CLIENT',
      token: signedToken,
      session: sessionPayload,
    });
  });

  // 2A-ter. Save "How did you find us?" answer after Sign In
  app.post('/api/auth/save-discovery', async (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || '');
      const bearerToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : String(req.body?.accessToken || '').trim();

      if (!bearerToken) {
        return res.status(401).json({ ok: false, error: 'Missing authentication token.' });
      }

      let verifiedEmail = '';
      const pendingEmail = verifyPendingAuthToken(bearerToken);
      if (pendingEmail) {
        verifiedEmail = pendingEmail;
      } else {
        const sb = getServerSupabaseClient();
        const { data: userData, error: userErr } = await sb.auth.getUser(bearerToken);
        if (!userErr && userData?.user?.email) {
          verifiedEmail = userData.user.email.trim().toLowerCase();
        } else {
          const tenantPayload = verifyTenantSessionToken(bearerToken);
          if (tenantPayload?.clientEmail && tenantPayload.role !== 'ADMIN') {
            verifiedEmail = tenantPayload.clientEmail.trim().toLowerCase();
          }
        }
      }

      if (!verifiedEmail) {
        return res.status(401).json({ ok: false, error: 'Invalid user session.' });
      }

      const discoverySource = String(req.body?.discoverySource || '').trim();
      const discoveryDetail = String(req.body?.discoveryDetail || '').trim();
      if (!discoverySource) {
        return res.status(400).json({ ok: false, error: 'Please choose how you found us.' });
      }

      const state = loadB2BPortalState();
      let updated = false;
      state.licenses = state.licenses.map((lic) => {
        if (lic.clientEmail.toLowerCase() === verifiedEmail) {
          updated = true;
          return {
            ...lic,
            discoverySource,
            discoveryDetail: discoveryDetail || lic.discoveryDetail,
          };
        }
        return lic;
      });
      if (updated) {
        saveB2BPortalState(state);
      }

      const accounts = loadTenantAccounts();
      const existingAcct = accounts.find(
        (a) => a.email.toLowerCase() === verifiedEmail
      );
      if (existingAcct) {
        upsertTenantAccount({
          ...existingAcct,
          discoverySource,
          discoveryDetail: discoveryDetail || existingAcct.discoveryDetail,
        });
      }

      return res.json({
        ok: true,
        discoverySource,
        discoveryDetail,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Unable to save response.',
      });
    }
  });

  // 2A-quater. Verify whether an authenticated user's dashboard is Unlocked or Locked
  app.post('/api/auth/check-email-activation', async (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || '');
      const bearerToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : String(req.body?.accessToken || '').trim();

      if (!bearerToken) {
        return res.status(401).json({
          ok: false,
          activated: false,
          error: 'Missing authentication token.',
        });
      }

      let verifiedEmail = '';
      let userMeta: Record<string, any> = {};
      let isSupabaseVerified = false;
      const pendingEmail = verifyPendingAuthToken(bearerToken);
      if (pendingEmail) {
        verifiedEmail = pendingEmail;
      } else {
        const sb = getServerSupabaseClient();
        const { data: userData, error: userErr } = await sb.auth.getUser(bearerToken);
        if (!userErr && userData?.user?.email) {
          verifiedEmail = userData.user.email.trim().toLowerCase();
          userMeta = userData.user.user_metadata || {};
          isSupabaseVerified = true;
        } else {
          const tenantPayload = verifyTenantSessionToken(bearerToken);
          if (tenantPayload?.clientEmail && tenantPayload.role !== 'ADMIN') {
            verifiedEmail = tenantPayload.clientEmail.trim().toLowerCase();
          }
        }
      }

      if (!verifiedEmail) {
        return res.status(401).json({
          ok: false,
          activated: false,
          error: 'Unable to verify account session.',
        });
      }

      const state = loadB2BPortalState();
      const accounts = loadTenantAccounts();
      const matchedAccount = accounts.find(
        (a) => a.email.toLowerCase() === verifiedEmail
      );
      const adminEmail = String(
        state.settings.notificationEmail || 'khushi4762@gmail.com'
      )
        .trim()
        .toLowerCase();

      const isOwnerAdmin =
        isSupabaseVerified &&
        (verifiedEmail === adminEmail ||
          verifiedEmail === 'khushi4762@gmail.com' ||
          matchedAccount?.role === 'ADMIN' ||
          userMeta?.license_role === 'ADMIN');

      if (isOwnerAdmin) {
        const sessionPayload = {
          tenantId: 'admin_default',
          role: 'ADMIN' as const,
          agencyName: `${state.settings.brandName} (Admin)`,
          clientName: 'Brokerage Owner',
          clientEmail: verifiedEmail,
          licenseKey: state.masterAdminKey,
          planTier: 'Enterprise',
          permissions: { ...FULL_CLIENT_PERMISSIONS },
          issuedAt: Date.now(),
        };
        const signedToken = signTenantSession(sessionPayload);
        setTenantSessionCookie(res, signedToken);
        return res.json({
          ok: true,
          activated: true,
          locked: false,
          isAdmin: true,
          discoverySource: 'admin',
          role: 'ADMIN',
          token: signedToken,
          session: sessionPayload,
        });
      }

      let matched = state.licenses.find(
        (lic) => lic.clientEmail.toLowerCase() === verifiedEmail
      );

      // Ensure every signed-in client appears in Admin Panel for 1-click Lock/Unlock
      if (!matched) {
        const internalKey = `ACCT-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
        matched = {
          id: `lic_${Date.now()}`,
          agencyName:
            String(userMeta?.agency_name || '').trim() ||
            matchedAccount?.agencyName ||
            verifiedEmail.split('@')[1]?.split('.')[0] ||
            'Client Workspace',
          clientName:
            String(userMeta?.full_name || '').trim() ||
            matchedAccount?.clientName ||
            verifiedEmail.split('@')[0] ||
            'Client',
          clientEmail: verifiedEmail,
          licenseKey: internalKey,
          planTier: 'Growth',
          billingCycle: 'Monthly',
          status: 'SUSPENDED',
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 86400000 * 3650).toISOString(),
          notes: 'Signed in — awaiting admin dashboard unlock.',
          discoverySource:
            String(userMeta?.discovery_source || '').trim() ||
            matchedAccount?.discoverySource ||
            undefined,
          discoveryDetail:
            String(userMeta?.discovery_detail || '').trim() ||
            matchedAccount?.discoveryDetail ||
            undefined,
          permissions: { ...FULL_CLIENT_PERMISSIONS },
        };
        state.licenses = [matched, ...state.licenses];
        saveB2BPortalState(state);
      }

      const discoverySource =
        matched.discoverySource ||
        matchedAccount?.discoverySource ||
        String(userMeta?.discovery_source || '').trim() ||
        '';

      if (matched.status !== 'ACTIVE') {
        return res.json({
          ok: true,
          activated: false,
          locked: true,
          discoverySource,
          agencyName: matched.agencyName,
          clientName: matched.clientName,
          error:
            'Your dashboard is currently locked. Book a free demo call on Calendly and our team will unlock your workspace.',
        });
      }

      if (
        matched.expiresAt &&
        new Date(matched.expiresAt).getTime() < Date.now()
      ) {
        return res.json({
          ok: true,
          activated: false,
          locked: true,
          discoverySource,
          agencyName: matched.agencyName,
          clientName: matched.clientName,
          error:
            'Your workspace access has expired. Book a call on Calendly or contact our team to renew.',
        });
      }

      matched.lastLoginAt = new Date().toISOString();
      if (!matched.discoverySource && discoverySource) {
        matched.discoverySource = discoverySource;
      }
      saveB2BPortalState(state);

      const tenantId = deriveTenantIdFromLicense(matched.licenseKey, 'CLIENT');
      const resolvedPermissions = normalizeClientPermissions(
        matched.permissions,
        false
      );
      const sessionPayload = {
        tenantId,
        role: 'CLIENT' as const,
        agencyName: matched.agencyName,
        clientName: matched.clientName,
        clientEmail: verifiedEmail,
        licenseKey: matched.licenseKey,
        planTier: matched.planTier,
        permissions: resolvedPermissions,
        issuedAt: Date.now(),
      };
      const signedToken = signTenantSession(sessionPayload);
      setTenantSessionCookie(res, signedToken);

      upsertTenantAccount({
        tenantId,
        email: verifiedEmail,
        agencyName: matched.agencyName,
        clientName: matched.clientName,
        role: 'CLIENT',
        licenseKey: matched.licenseKey,
        planTier: matched.planTier,
        permissions: resolvedPermissions,
        discoverySource: discoverySource || matched.discoverySource,
        discoveryDetail: matched.discoveryDetail || matchedAccount?.discoveryDetail,
        createdAt: matched.createdAt || new Date().toISOString(),
        lastLoginAt: new Date().toISOString(),
      });

      return res.json({
        ok: true,
        activated: true,
        locked: false,
        discoverySource,
        role: 'CLIENT',
        token: signedToken,
        session: sessionPayload,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        activated: false,
        error: err?.message || 'Unable to verify account status.',
      });
    }
  });

  // 2B. Email + Password Tenant Registration (Activated with License Key -> Private Isolated Workspace)
  app.post('/api/auth/tenant-register', (req, res) => {
    const { email, password, licenseKey, agencyName, clientName } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPassword = String(password || '');
    const cleanKey = String(licenseKey || '').trim();

    if (!cleanEmail || !cleanEmail.includes('@') || cleanPassword.length < 8) {
      return res.status(400).json({
        ok: false,
        error: 'Please enter a valid work email and a password of at least 8 characters.',
      });
    }
    if (!cleanKey) {
      return res.status(400).json({
        ok: false,
        error: 'An active License Key is required to provision a private tenant account.',
      });
    }

    const state = loadB2BPortalState();
    const isMaster = cleanKey === state.masterAdminKey;
    const matched = isMaster
      ? null
      : state.licenses.find(
          (l) => l.licenseKey.toUpperCase() === cleanKey.toUpperCase() && l.status === 'ACTIVE'
        );

    if (!isMaster && !matched) {
      return res.status(401).json({
        ok: false,
        error: 'Invalid or suspended License Key.',
      });
    }

    const role: 'ADMIN' | 'CLIENT' = isMaster ? 'ADMIN' : 'CLIENT';
    const tenantId = deriveTenantIdFromLicense(cleanKey, role);
    const { salt, hash } = hashPassword(cleanPassword);

    const finalAgency =
      String(agencyName || '').trim() ||
      matched?.agencyName ||
      `${state.settings.brandName} (Admin)`;
    const finalClient =
      String(clientName || '').trim() || matched?.clientName || 'Account Owner';
    const finalTier = matched?.planTier || 'Enterprise';
    const resolvedPermissions = normalizeClientPermissions(
      matched?.permissions,
      role === 'ADMIN'
    );

    upsertTenantAccount({
      tenantId,
      email: cleanEmail,
      agencyName: finalAgency,
      clientName: finalClient,
      role,
      licenseKey: cleanKey,
      planTier: finalTier,
      permissions: resolvedPermissions,
      passwordSalt: salt,
      passwordHash: hash,
      createdAt: new Date().toISOString(),
      lastLoginAt: new Date().toISOString(),
    });

    const sessionPayload = {
      tenantId,
      role,
      agencyName: finalAgency,
      clientName: finalClient,
      clientEmail: cleanEmail,
      licenseKey: cleanKey,
      planTier: finalTier,
      permissions: resolvedPermissions,
      issuedAt: Date.now(),
    };
    const signedToken = signTenantSession(sessionPayload);
    setTenantSessionCookie(res, signedToken);

    return res.json({
      ok: true,
      role,
      token: signedToken,
      session: sessionPayload,
    });
  });

  // 2C. Email + Password Tenant Sign-In (Zero License Re-Typing After First Setup)
  app.post('/api/auth/tenant-login', (req, res) => {
    const { email, password } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanPassword = String(password || '');

    if (!cleanEmail || !cleanPassword) {
      return res.status(400).json({
        ok: false,
        error: 'Please enter both your email and password.',
      });
    }

    // Support the seeded 'temporary' workspace sign-in directly on Email Sign In as well as License Key
    if (
      cleanEmail === 'temporary' &&
      cleanPassword.trim().toLowerCase() === 'temporary'
    ) {
      const state = loadB2BPortalState();
      const tempLic = state.licenses.find(
        (l) =>
          (l.id === 'lic_temporary' ||
            String(l.licenseKey || '').toLowerCase() === 'temporary') &&
          l.status === 'ACTIVE'
      );
      if (tempLic) {
        tempLic.lastLoginAt = new Date().toISOString();
        saveB2BPortalState(state);
        const tenantId = deriveTenantIdFromLicense(tempLic.licenseKey, 'CLIENT');
        const sessionPayload = {
          tenantId,
          role: 'CLIENT' as const,
          agencyName: tempLic.agencyName,
          clientName: tempLic.clientName,
          clientEmail: tempLic.clientEmail,
          licenseKey: tempLic.licenseKey,
          planTier: tempLic.planTier,
          permissions: normalizeClientPermissions(tempLic.permissions, false),
          issuedAt: Date.now(),
        };
        const signedToken = signTenantSession(sessionPayload);
        setTenantSessionCookie(res, signedToken);
        return res.json({
          ok: true,
          role: 'CLIENT',
          token: signedToken,
          session: sessionPayload,
        });
      }
    }

    const accounts = loadTenantAccounts();
    const acct = accounts.find((a) => a.email.toLowerCase() === cleanEmail);
    if (!acct || !acct.passwordSalt || !acct.passwordHash) {
      return res.status(401).json({
        ok: false,
        error:
          'No password-registered account found for this email. Use "Create Account" with your License Key first.',
      });
    }

    if (!verifyPassword(cleanPassword, acct.passwordSalt, acct.passwordHash)) {
      return res.status(401).json({
        ok: false,
        error: 'Incorrect email or password.',
      });
    }

    // Verify license is still ACTIVE
    const state = loadB2BPortalState();
    let matchedLicense: B2BClientLicense | undefined;
    if (acct.role !== 'ADMIN') {
      matchedLicense = state.licenses.find(
        (l) => l.licenseKey.toUpperCase() === acct.licenseKey.toUpperCase()
      );
      if (!matchedLicense || matchedLicense.status !== 'ACTIVE') {
        return res.status(403).json({
          ok: false,
          error: 'Your agency license is currently suspended or inactive.',
        });
      }
    }

    const livePermissions = normalizeClientPermissions(
      matchedLicense?.permissions || acct.permissions,
      acct.role === 'ADMIN'
    );

    upsertTenantAccount({
      ...acct,
      permissions: livePermissions,
      lastLoginAt: new Date().toISOString(),
    });

    const sessionPayload = {
      tenantId: acct.tenantId,
      role: acct.role,
      agencyName: matchedLicense?.agencyName || acct.agencyName,
      clientName: matchedLicense?.clientName || acct.clientName,
      clientEmail: acct.email,
      licenseKey: acct.licenseKey,
      planTier: matchedLicense?.planTier || acct.planTier,
      permissions: livePermissions,
      issuedAt: Date.now(),
    };
    const signedToken = signTenantSession(sessionPayload);
    setTenantSessionCookie(res, signedToken);

    return res.json({
      ok: true,
      role: acct.role,
      token: signedToken,
      session: sessionPayload,
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const appUrl = getResolvedAppUrl(req);
    if (!isAllowedRequestOrigin(req, appUrl)) {
      return res
        .status(403)
        .json({ ok: false, error: 'Cross-origin logout rejected.' });
    }
    clearTenantSessionCookie(res);
    return res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    const tenant = resolveRequestTenant(req);
    const state = loadB2BPortalState();
    if (tenant.role === 'CLIENT') {
      const matched = state.licenses.find(
        (l) => l.licenseKey.toUpperCase() === String(tenant.licenseKey || '').toUpperCase()
      );
      if (matched) {
        tenant.permissions = normalizeClientPermissions(matched.permissions, false);
        tenant.agencyName = matched.agencyName;
        tenant.clientName = matched.clientName;
        tenant.planTier = matched.planTier;
      }
    } else {
      tenant.permissions = { ...FULL_CLIENT_PERMISSIONS };
    }
    res.json({
      ok: true,
      tenant,
      encryptionStandard: 'Per-Tenant Derived AES-256-GCM',
    });
  });

  app.post('/api/auth/verify-session', (req, res) => {
    const { token } = req.body || {};
    const cleanToken = String(token || '').trim();
    const payload =
      verifyTenantSessionToken(cleanToken) || verifySessionToken(cleanToken);
    if (!payload) {
      return res.status(401).json({ ok: false, error: 'Invalid session token' });
    }
    const state = loadB2BPortalState();
    if (payload.role === 'ADMIN') {
      if (payload.licenseKey !== state.masterAdminKey) {
        return res.status(401).json({ ok: false, error: 'Admin key changed' });
      }
      setTenantSessionCookie(res, cleanToken);
      return res.json({
        ok: true,
        session: {
          ...payload,
          permissions: { ...FULL_CLIENT_PERMISSIONS },
        },
      });
    }
    const licKey = String(payload.licenseKey || '').toUpperCase();
    if (licKey.startsWith('NANGO-')) {
      const acct = loadTenantAccounts().find(
        (a) => a.tenantId === payload.tenantId
      );
      if (acct) {
        return res.json({
          ok: true,
          session: {
            ...payload,
            permissions: normalizeClientPermissions(acct.permissions, false),
          },
        });
      }
    }
    const matched = state.licenses.find(
      (l) => l.licenseKey.toUpperCase() === licKey
    );
    if (!matched || matched.status !== 'ACTIVE') {
      return res.status(403).json({ ok: false, error: 'License suspended or revoked' });
    }
    return res.json({
      ok: true,
      session: {
        ...payload,
        agencyName: matched.agencyName,
        clientName: matched.clientName,
        planTier: matched.planTier,
        permissions: normalizeClientPermissions(matched.permissions, false),
      },
    });
  });

  app.get('/api/admin/portal-data', (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const state = loadB2BPortalState();
    res.json({
      ok: true,
      masterAdminKey: state.masterAdminKey,
      settings: state.settings,
      licenses: state.licenses
        .filter((lic) => lic.id !== 'lic_temporary')
        .map((lic) => ({
          ...lic,
          permissions: normalizeClientPermissions(lic.permissions, false),
        })),
      enquiries: state.enquiries,
      mailTransport: detectActiveAdminMailTransport(),
    });
  });

  app.post('/api/admin/settings', (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const { settings, masterAdminKey, adminSmtpEmail, adminSmtpPassword } =
      req.body || {};
    const state = loadB2BPortalState();
    if (settings && typeof settings === 'object') {
      state.settings = {
        ...state.settings,
        brandName:
          typeof settings.brandName === 'string'
            ? settings.brandName.trim() || 'Estate Flow Ai'
            : state.settings.brandName,
        tagline:
          typeof settings.tagline === 'string'
            ? settings.tagline.trim()
            : state.settings.tagline,
        whatsappNumber:
          typeof settings.whatsappNumber === 'string'
            ? settings.whatsappNumber.trim()
            : state.settings.whatsappNumber,
        calendlyUrl:
          typeof settings.calendlyUrl === 'string'
            ? settings.calendlyUrl.trim()
            : state.settings.calendlyUrl,
        notificationEmail:
          typeof settings.notificationEmail === 'string'
            ? settings.notificationEmail.trim() || 'khushi4762@gmail.com'
            : state.settings.notificationEmail,
        backendUrl:
          typeof settings.backendUrl === 'string'
            ? settings.backendUrl.trim()
            : state.settings.backendUrl,
        requireLicenseLock:
          typeof settings.requireLicenseLock === 'boolean'
            ? settings.requireLicenseLock
            : state.settings.requireLicenseLock,
        autoEmailWebLeads:
          typeof settings.autoEmailWebLeads === 'boolean'
            ? settings.autoEmailWebLeads
            : state.settings.autoEmailWebLeads ?? true,
      };
    }
    if (masterAdminKey && String(masterAdminKey).trim().length >= 4) {
      state.masterAdminKey = String(masterAdminKey).trim();
    }

    // Optional dedicated Admin Gmail/SMTP notification sender saved encrypted in admin vault
    const cleanSmtpUser = String(adminSmtpEmail || '').trim();
    const cleanSmtpPass = String(adminSmtpPassword || '').trim();
    if (cleanSmtpUser && cleanSmtpPass) {
      const legacyVault = loadVault() as any;
      legacyVault.secrets = {
        ...(legacyVault.secrets || {}),
        GMAIL_SMTP_USER: encryptText(cleanSmtpUser),
        GMAIL_SMTP_APP_PASSWORD: encryptText(cleanSmtpPass.replace(/\s+/g, '')),
        GMAIL_SMTP_HOST: encryptText('smtp.gmail.com'),
      };
      saveVault(legacyVault);
    }

    saveB2BPortalState(state);
    res.json({
      ok: true,
      masterAdminKey: state.masterAdminKey,
      settings: state.settings,
      mailTransport: detectActiveAdminMailTransport(),
    });
  });

  app.post('/api/admin/email/test-enquiry', async (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const state = loadB2BPortalState();
    const targetEmail =
      String(req.body?.toEmail || state.settings.notificationEmail || '').trim() ||
      'khushi4762@gmail.com';
    const result = await dispatchInternalEmailNotification(
      targetEmail,
      `Test Website Enquiry Delivery — ${state.settings.brandName}`,
      `This is a verified test alert from your ${state.settings.brandName} Admin Dashboard.\n\n` +
        `All incoming website enquiries, strategy call bookings, and hosted lead form submissions will be delivered directly to: ${targetEmail}\n\n` +
        `Timestamp: ${new Date().toISOString()}`
    );
    return res.json({
      ok: result.ok,
      detail: result.detail,
      to: targetEmail,
      mailTransport: detectActiveAdminMailTransport(),
    });
  });

  app.post('/api/admin/licenses/create', async (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const {
      agencyName,
      clientName,
      clientEmail,
      planTier,
      billingCycle,
      expiresAt,
      notes,
      enquiryId,
      sendEmailToClient,
      permissions,
    } = req.body || {};

    if (!agencyName || !clientEmail) {
      return res.status(400).json({
        ok: false,
        error: 'Agency Name and Client Email are required to add a client dashboard.',
      });
    }

    const cleanEmail = String(clientEmail).trim().toLowerCase();
    const internalAccountKey = `ACCT-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;

    const daysValid =
      billingCycle === 'Lifetime'
        ? 3650
        : billingCycle === 'Annual'
        ? 365
        : 30;
    const computedExpiry =
      expiresAt && !Number.isNaN(new Date(String(expiresAt)).getTime())
        ? new Date(String(expiresAt)).toISOString()
        : new Date(Date.now() + 86400000 * daysValid).toISOString();

    const normalizedPerms = normalizeClientPermissions(permissions, false);
    const state = loadB2BPortalState();
    const existingIdx = state.licenses.findIndex(
      (l) => l.clientEmail.toLowerCase() === cleanEmail
    );

    const savedClient: B2BClientLicense =
      existingIdx !== -1
        ? {
            ...state.licenses[existingIdx],
            agencyName: String(agencyName).trim(),
            clientName: String(clientName || agencyName).trim(),
            planTier: planTier || state.licenses[existingIdx].planTier || 'Growth',
            billingCycle:
              billingCycle || state.licenses[existingIdx].billingCycle || 'Monthly',
            status: 'ACTIVE',
            expiresAt: computedExpiry,
            notes: String(notes || 'Dashboard unlocked by Admin.').trim(),
            permissions: normalizedPerms,
          }
        : {
            id: `lic_${Date.now()}`,
            agencyName: String(agencyName).trim(),
            clientName: String(clientName || agencyName).trim(),
            clientEmail: cleanEmail,
            licenseKey: internalAccountKey,
            planTier: planTier || 'Growth',
            billingCycle: billingCycle || 'Monthly',
            status: 'ACTIVE',
            createdAt: new Date().toISOString(),
            expiresAt: computedExpiry,
            notes: String(notes || 'Dashboard unlocked by Admin.').trim(),
            permissions: normalizedPerms,
          };

    if (existingIdx !== -1) {
      state.licenses[existingIdx] = savedClient;
    } else {
      state.licenses = [savedClient, ...state.licenses];
    }

    if (enquiryId) {
      state.enquiries = state.enquiries.map((enq) =>
        enq.id === enquiryId
          ? {
              ...enq,
              status: 'PAID_UNLOCKED',
            }
          : enq
      );
    }

    saveB2BPortalState(state);

    let emailDeliveryNote = '';
    if (sendEmailToClient !== false && savedClient.clientEmail.includes('@')) {
      const portalUrl =
        state.settings.backendUrl || getResolvedAppUrl(req) || 'https://real-estate-bot-ai-studio.onrender.com';
      const dispatchRes = await dispatchInternalEmailNotification(
        savedClient.clientEmail,
        `Your ${state.settings.brandName} Dashboard is Unlocked (${savedClient.agencyName})`,
        `Welcome to ${state.settings.brandName}, ${savedClient.clientName}!\n\n` +
          `Your brokerage dashboard for ${savedClient.agencyName} (${savedClient.planTier} Plan) has been unlocked.\n\n` +
          `How to Sign In:\n` +
          `1. Open ${portalUrl}\n` +
          `2. Click "Sign In" and log in with your email (${savedClient.clientEmail}) and password.\n` +
          `3. Connect your channels and launch your AI workforce.\n\n` +
          `Welcome aboard,\n${state.settings.brandName} Team`
      );
      emailDeliveryNote = dispatchRes.detail;
    }

    res.json({
      ok: true,
      license: savedClient,
      licenses: state.licenses.filter((l) => l.id !== 'lic_temporary'),
      enquiries: state.enquiries,
      emailDeliveryNote,
    });
  });

  app.post('/api/admin/licenses/update', (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const {
      licenseId,
      agencyName,
      clientName,
      clientEmail,
      planTier,
      billingCycle,
      status,
      expiresAt,
      notes,
      permissions,
      regenerateKey,
    } = req.body || {};

    if (!licenseId) {
      return res.status(400).json({ ok: false, error: 'License ID is required.' });
    }

    const state = loadB2BPortalState();
    const existing = state.licenses.find((l) => l.id === licenseId);
    if (!existing) {
      return res.status(404).json({ ok: false, error: 'License record not found.' });
    }

    const nextTier = (planTier || existing.planTier) as B2BClientLicense['planTier'];
    let nextKey = existing.licenseKey;
    if (regenerateKey === true && existing.id !== 'lic_temporary') {
      const randomHex = crypto.randomBytes(4).toString('hex').toUpperCase();
      const randomPart2 = Math.floor(1000 + Math.random() * 9000);
      const tierPrefix =
        nextTier === 'Enterprise'
          ? 'ENT'
          : nextTier === 'Starter'
          ? 'STR'
          : 'PRO';
      nextKey = `ESTATE-${tierPrefix}-${randomPart2}-${randomHex}`;
    }

    const updatedLicense: B2BClientLicense = {
      ...existing,
      agencyName:
        typeof agencyName === 'string' && agencyName.trim()
          ? agencyName.trim()
          : existing.agencyName,
      clientName:
        typeof clientName === 'string' ? clientName.trim() : existing.clientName,
      clientEmail:
        typeof clientEmail === 'string' && clientEmail.trim()
          ? clientEmail.trim()
          : existing.clientEmail,
      planTier: nextTier,
      billingCycle: (billingCycle || existing.billingCycle) as B2BClientLicense['billingCycle'],
      status: status === 'SUSPENDED' || status === 'ACTIVE' ? status : existing.status,
      expiresAt:
        expiresAt && !Number.isNaN(new Date(String(expiresAt)).getTime())
          ? new Date(String(expiresAt)).toISOString()
          : existing.expiresAt,
      notes: typeof notes === 'string' ? notes.trim() : existing.notes,
      licenseKey: nextKey,
      permissions: permissions
        ? normalizeClientPermissions(permissions, false)
        : normalizeClientPermissions(existing.permissions, false),
    };

    state.licenses = state.licenses.map((l) =>
      l.id === licenseId ? updatedLicense : l
    );
    saveB2BPortalState(state);

    // Propagate updated rights/metadata to registered tenant account record
    const accounts = loadTenantAccounts();
    const matchingAcct = accounts.find(
      (a) =>
        a.licenseKey.toUpperCase() === existing.licenseKey.toUpperCase() ||
        a.email.toLowerCase() === existing.clientEmail.toLowerCase()
    );
    if (matchingAcct) {
      upsertTenantAccount({
        ...matchingAcct,
        agencyName: updatedLicense.agencyName,
        clientName: updatedLicense.clientName,
        email: updatedLicense.clientEmail.toLowerCase(),
        planTier: updatedLicense.planTier,
        licenseKey: updatedLicense.licenseKey,
        permissions: updatedLicense.permissions,
      });
    }

    return res.json({
      ok: true,
      license: updatedLicense,
      licenses: state.licenses,
    });
  });

  app.post('/api/admin/licenses/toggle', (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const { licenseId, action } = req.body || {};
    const state = loadB2BPortalState();

    if (action === 'DELETE') {
      state.licenses = state.licenses.filter((l) => l.id !== licenseId);
    } else {
      state.licenses = state.licenses.map((l) =>
        l.id === licenseId
          ? {
              ...l,
              status: l.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE',
            }
          : l
      );
    }
    saveB2BPortalState(state);
    res.json({
      ok: true,
      licenses: state.licenses.filter((l) => l.id !== 'lic_temporary'),
    });
  });

  app.post('/api/admin/enquiries/status', (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const { enquiryId, status } = req.body || {};
    const state = loadB2BPortalState();
    state.enquiries = state.enquiries.map((e) =>
      e.id === enquiryId ? { ...e, status } : e
    );
    saveB2BPortalState(state);
    res.json({
      ok: true,
      enquiries: state.enquiries,
    });
  });

  app.post('/api/admin/enquiries/update', (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const {
      enquiryId,
      agencyName,
      contactName,
      email,
      phone,
      teamSize,
      monthlyLeads,
      message,
      status,
    } = req.body || {};
    if (!enquiryId) {
      return res.status(400).json({ ok: false, error: 'Enquiry ID is required.' });
    }
    const state = loadB2BPortalState();
    let updated = false;
    state.enquiries = state.enquiries.map((e) => {
      if (e.id !== enquiryId) return e;
      updated = true;
      return {
        ...e,
        agencyName:
          typeof agencyName === 'string' && agencyName.trim()
            ? agencyName.trim()
            : e.agencyName,
        contactName:
          typeof contactName === 'string' && contactName.trim()
            ? contactName.trim()
            : e.contactName,
        email:
          typeof email === 'string' && email.trim() ? email.trim() : e.email,
        phone:
          typeof phone === 'string' ? phone.trim() : e.phone,
        teamSize:
          typeof teamSize === 'string' ? teamSize.trim() : e.teamSize,
        monthlyLeads:
          typeof monthlyLeads === 'string'
            ? monthlyLeads.trim()
            : e.monthlyLeads,
        message:
          typeof message === 'string' ? message.trim() : e.message,
        status: status || e.status,
      };
    });
    if (!updated) {
      return res.status(404).json({ ok: false, error: 'Enquiry not found.' });
    }
    saveB2BPortalState(state);
    return res.json({
      ok: true,
      enquiries: state.enquiries,
    });
  });

  app.post('/api/admin/enquiries/delete', (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const { enquiryId } = req.body || {};
    const state = loadB2BPortalState();
    state.enquiries = state.enquiries.filter((e) => e.id !== enquiryId);
    saveB2BPortalState(state);
    return res.json({
      ok: true,
      enquiries: state.enquiries,
    });
  });

  app.post('/api/admin/enquiries/resend-email', async (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const { enquiryId } = req.body || {};
    const state = loadB2BPortalState();
    const enq = state.enquiries.find((e) => e.id === enquiryId);
    if (!enq) {
      return res.status(404).json({ ok: false, error: 'Enquiry not found.' });
    }
    const ownerEmail =
      state.settings.notificationEmail ||
      getSecretPlain('RESEND_FROM_EMAIL') ||
      getSecretPlain('BREVO_FROM_EMAIL') ||
      getSecretPlain('GMAIL_SMTP_USER') ||
      'khushi4762@gmail.com';
    const mailRes = await dispatchInternalEmailNotification(
      ownerEmail,
      `Website Enquiry: ${enq.agencyName} (${enq.contactName})`,
      `Website Enquiry Forwarded from Admin Dashboard:\n\n` +
        `Agency Name: ${enq.agencyName}\n` +
        `Contact Name: ${enq.contactName}\n` +
        `Email: ${enq.email}\n` +
        `Phone / WhatsApp: ${enq.phone}\n` +
        `Team Size: ${enq.teamSize}\n` +
        `Monthly Lead Volume: ${enq.monthlyLeads}\n` +
        `Status: ${enq.status}\n` +
        `Source: ${enq.source}\n\n` +
        `Message / Requirements:\n${enq.message}\n`,
      enq.email
    );
    state.enquiries = state.enquiries.map((e) =>
      e.id === enquiryId ? { ...e, emailAlertStatus: mailRes.detail } : e
    );
    saveB2BPortalState(state);
    return res.json({
      ok: mailRes.ok,
      detail: mailRes.detail,
      enquiries: state.enquiries,
    });
  });

  // ============================================================================
  // 8B. ISOLATED PER-TENANT WORKSPACE PERSISTENCE (Client A Never Sees Client B)
  // ============================================================================
  app.get('/api/tenant/workspace', (req, res) => {
    const tenant = resolveRequestTenant(req);
    const workspace = loadTenantWorkspace(tenant.tenantId);
    res.json({
      ok: true,
      tenantId: tenant.tenantId,
      workspace,
    });
  });

  app.post('/api/tenant/workspace', (req, res) => {
    const tenant = resolveRequestTenant(req);
    const payload = req.body && typeof req.body === 'object' ? req.body : {};
    saveTenantWorkspace(tenant.tenantId, payload);
    res.json({
      ok: true,
      tenantId: tenant.tenantId,
      savedAt: new Date().toISOString(),
    });
  });

  // ============================================================================
  // 9. ADMIN VPS & EMBEDDED N8N ENGINE ORCHESTRATOR ROUTES (ADMIN ROLE ONLY)
  // ============================================================================
  app.get('/api/admin/n8n/status', async (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const dashboard = await getN8nEngineDashboardData();
    const isolation = getTenantIsolationSummary();
    const baseUrl =
      String(process.env.APP_URL || '')
        .trim()
        .replace(/\/+$/, '') ||
      `${req.protocol}://${req.headers.host || 'localhost:3000'}`;

    res.json({
      ok: true,
      ...dashboard,
      isolation,
      metaOAuth: {
        configured: Boolean(
          process.env.META_APP_ID && process.env.META_APP_SECRET
        ),
        callbackUrl: `${baseUrl}/api/oauth/meta/callback`,
        webhookUrl: `${baseUrl}/api/meta/webhook`,
        webhookVerifyToken:
          process.env.META_WEBHOOK_VERIFY_TOKEN || 'atelier_meta_verify_2026',
      },
    });
  });

  app.post('/api/admin/n8n/config', async (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const { internalUrl, editorUrl, apiKey, autoSync } = req.body || {};

    if (internalUrl && !/^https?:\/\//i.test(String(internalUrl).trim())) {
      return res.status(400).json({
        ok: false,
        error: 'n8n Server / Internal URL must start with http:// or https://.',
      });
    }
    if (
      editorUrl &&
      !/^(https?:\/\/|\/)/i.test(String(editorUrl).trim())
    ) {
      return res.status(400).json({
        ok: false,
        error: 'n8n Visual Editor URL must start with https://, http://, or /n8n/.',
      });
    }

    const saved = saveAdminN8nPluginConfig({
      internalUrl: typeof internalUrl === 'string' ? internalUrl : undefined,
      editorUrl: typeof editorUrl === 'string' ? editorUrl : undefined,
      apiKey: typeof apiKey === 'string' ? apiKey : undefined,
    });

    let syncResult = null;
    if (autoSync !== false && saved.internalUrl && saved.hasApiKey) {
      syncResult = await syncPrebuiltWorkflowsToN8n();
    }

    const dashboard = await getN8nEngineDashboardData();
    return res.json({
      ok: true,
      message: syncResult
        ? syncResult.message
        : 'Saved n8n plugin settings securely in the encrypted Admin vault.',
      syncResult,
      ...dashboard,
    });
  });

  app.post('/api/admin/n8n/sync-workflows', async (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const result = await syncPrebuiltWorkflowsToN8n();
    res.json(result);
  });

  app.post('/api/admin/n8n/test-bridge', async (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    const ping = await dispatchThroughPrivateN8n(
      'atelier-inbound-router',
      'admin_health_probe',
      {
        channelId: 'diagnostic',
        leadId: `probe_${Date.now()}`,
        dryRun: true,
      }
    );
    res.json({
      ok: ping.ok,
      usedN8n: ping.usedN8n,
      status: ping.status || null,
      detail: ping.detail,
    });
  });

  app.get('/api/admin/vps-bundle', (req, res) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }
    res.json({
      ok: true,
      files: readVpsBundleFiles(),
    });
  });

  app.post('/api/internal/n8n/inbound-ack', (req, res) => {
    const expected = String(
      process.env.N8N_SHARED_SECRET ||
        process.env.VAULT_ENCRYPTION_SECRET ||
        'atelier-internal-n8n-hmac-secret'
    ).trim();
    const provided = String(req.headers['x-atelier-internal-secret'] || '').trim();
    if (expected && provided && provided !== expected) {
      return res.status(403).json({ ok: false, error: 'Invalid internal secret' });
    }
    return res.json({
      ok: true,
      acknowledgedAt: new Date().toISOString(),
      tenantId: req.body?.tenantId || null,
    });
  });

  registerLeadIntakeAndWhatsAppRoutes(app, {
    callLlmJson: (params) =>
      callUniversalLlmJson({
        provider: params.provider as SupportedLlmProvider,
        model: params.model,
        apiKey: params.apiKey,
        customBaseUrl: params.customBaseUrl,
        systemInstruction: params.systemInstruction,
        userPrompt: params.userPrompt,
      }),
    getLegacyAdminLlm: () => {
      const legacy = loadVault();
      return {
        provider: legacy.llmProvider || 'openai',
        model: legacy.llmModel || 'gpt-4o-mini',
        baseUrl: legacy.llmBaseUrl || '',
        apiKey: getSecretPlain('CUSTOM_LLM_API_KEY'),
      };
    },
    onPublicLeadCaptured: async ({ lead, agencyName, rawBody }) => {
      const portalState = loadB2BPortalState();
      if (portalState.settings.autoEmailWebLeads === false) return;
      const adminEmail =
        portalState.settings.notificationEmail ||
        getSecretPlain('RESEND_FROM_EMAIL') ||
        getSecretPlain('BREVO_FROM_EMAIL') ||
        getSecretPlain('GMAIL_SMTP_USER') ||
        'khushi4762@gmail.com';
      await dispatchInternalEmailNotification(
        adminEmail,
        `New Website Form Enquiry: ${lead.name} (${lead.propertyInterest || agencyName})`,
        `A visitor submitted your public Website Lead Form!\n\n` +
          `Name: ${lead.name}\n` +
          `Email: ${lead.email}\n` +
          `Phone / WhatsApp: ${lead.phone}\n` +
          `Budget: ${lead.budget}\n` +
          `Timeline: ${lead.timeline}\n` +
          `Property Interest: ${lead.propertyInterest}\n` +
          `Agency / Workspace: ${agencyName}\n` +
          `AI Score: ${lead.qualificationScore}/100\n\n` +
          `Message:\n${rawBody?.message || rawBody?.notes || lead.notes || 'No message'}\n`,
        lead.email && String(lead.email).includes('@') ? String(lead.email) : undefined
      );
    },
  });

  registerInstagramChannelRoutes(app, {
    callLlmJson: (params) =>
      callUniversalLlmJson({
        provider: params.provider as SupportedLlmProvider,
        model: params.model,
        apiKey: params.apiKey,
        customBaseUrl: params.customBaseUrl,
        systemInstruction: params.systemInstruction,
        userPrompt: params.userPrompt,
      }),
    getLegacyAdminLlm: () => {
      const legacy = loadVault();
      return {
        provider: legacy.llmProvider || 'openai',
        model: legacy.llmModel || 'gpt-4o-mini',
        baseUrl: legacy.llmBaseUrl || '',
        apiKey: getSecretPlain('CUSTOM_LLM_API_KEY'),
      };
    },
  });

  registerFacebookChannelRoutes(app, {
    callLlmJson: (params) =>
      callUniversalLlmJson({
        provider: params.provider as SupportedLlmProvider,
        model: params.model,
        apiKey: params.apiKey,
        customBaseUrl: params.customBaseUrl,
        systemInstruction: params.systemInstruction,
        userPrompt: params.userPrompt,
      }),
    getLegacyAdminLlm: () => {
      const legacy = loadVault();
      return {
        provider: legacy.llmProvider || 'openai',
        model: legacy.llmModel || 'gpt-4o-mini',
        baseUrl: legacy.llmBaseUrl || '',
        apiKey: getSecretPlain('CUSTOM_LLM_API_KEY'),
      };
    },
  });

  registerVoiceNegotiationRoutes(app, {
    callLlmJson: (params) =>
      callUniversalLlmJson({
        provider: params.provider as SupportedLlmProvider,
        model: params.model,
        apiKey: params.apiKey,
        customBaseUrl: params.customBaseUrl,
        systemInstruction: params.systemInstruction,
        userPrompt: params.userPrompt,
      }),
    getLegacyAdminLlm: () => {
      const legacy = loadVault();
      return {
        provider: legacy.llmProvider || 'openai',
        model: legacy.llmModel || 'gpt-4o-mini',
        baseUrl: legacy.llmBaseUrl || '',
        apiKey: getSecretPlain('CUSTOM_LLM_API_KEY'),
      };
    },
  });

  const autopilotDeps = {
    callLlmJson: (params: any) =>
      callUniversalLlmJson({
        provider: params.provider as SupportedLlmProvider,
        model: params.model,
        apiKey: params.apiKey,
        customBaseUrl: params.customBaseUrl,
        systemInstruction: params.systemInstruction,
        userPrompt: params.userPrompt,
      }),
    getLegacyAdminLlm: () => {
      const legacy = loadVault();
      return {
        provider: legacy.llmProvider || 'openai',
        model: legacy.llmModel || 'gpt-4o-mini',
        baseUrl: legacy.llmBaseUrl || '',
        apiKey: getSecretPlain('CUSTOM_LLM_API_KEY'),
      };
    },
  };
  registerAutopilotRoutes(app, autopilotDeps);

  app.get('/api/supabase/health', async (_req, res) => {
    const status = await verifySupabaseConnection();
    return res.status(status.ok ? 200 : 503).json(status);
  });

  registerPublicLegalPages(app);

  if (process.env.NODE_ENV !== 'production') {
    const vitePromise = createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Estate Flow Ai server running on http://localhost:${PORT}`);
    // Auto-restore all paired WhatsApp sessions + start 24/7 hands-off autopilot daemon
    setTimeout(() => {
      ensureAllPairedWhatsAppSessionsAtBoot(autopilotDeps);
      startAutopilotDaemon(autopilotDeps);
    }, 2500);

    // Auto-provision the 4 embedded zero-log workflows into private n8n on VPS boot
    const bootN8nCfg = getAdminN8nPluginConfig();
    if (bootN8nCfg.internalUrl && bootN8nCfg.hasApiKey) {
      setTimeout(() => {
        void syncPrebuiltWorkflowsToN8n().then((r) => {
          console.log(`[n8n Auto-Provision] ${r.message}`);
        });
      }, 4500);
    }
  });
}

startServer();
