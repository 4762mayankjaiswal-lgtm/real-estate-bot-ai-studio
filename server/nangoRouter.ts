import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import {
  resolveRequestTenant,
  loadTenantVault,
  saveTenantVault,
  getTenantSecretPlain,
  setTenantSecretPlain,
  loadTenantAccounts,
  upsertTenantAccount,
  deriveTenantIdFromLicense,
  signTenantSession,
  setTenantSessionCookie,
  sanitizeTenantId,
} from './tenantStore.ts';
import {
  getResolvedAppUrl,
  signHmacPayload,
  verifyHmacPayload,
  setCrossSiteCookie,
  clearCrossSiteCookie,
  getRequestCookie,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
} from './oauthHelpers.ts';
import {
  clearNangoAgentSessionCache,
  getOrCreateNangoMcpContext,
} from './nangoAgentEngine.ts';

const NANGO_NONCE_COOKIE = 'atelier_nango_nonce';

export interface NangoSavedConnection {
  connectionId: string;
  providerConfigKey: string;
  provider: string;
  accountHandle: string;
  displayName: string;
  email?: string;
  connectedAt: string;
  endUserId: string;
  status: 'CONNECTED' | 'NEEDS_REAUTH';
}

interface NangoChallengeRecord {
  challengeId: string;
  nonce: string;
  purpose: 'login' | 'channel';
  tenantId: string;
  endUserId: string;
  providerConfigKey?: string;
  nangoSessionToken: string;
  connectLink: string;
  createdAt: number;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __atelierNangoChallenges?: Map<string, NangoChallengeRecord>;
};

function getChallengeStore(): Map<string, NangoChallengeRecord> {
  if (!globalStore.__atelierNangoChallenges) {
    globalStore.__atelierNangoChallenges = new Map<string, NangoChallengeRecord>();
  }
  const now = Date.now();
  for (const [key, item] of globalStore.__atelierNangoChallenges.entries()) {
    if (now > item.expiresAt) {
      globalStore.__atelierNangoChallenges.delete(key);
    }
  }
  return globalStore.__atelierNangoChallenges;
}

export interface NangoRouterDependencies {
  loadB2BPortalState: () => {
    masterAdminKey: string;
    settings: {
      brandName: string;
      notificationEmail: string;
      [key: string]: unknown;
    };
    licenses: Array<{
      id: string;
      agencyName: string;
      clientName: string;
      clientEmail: string;
      licenseKey: string;
      planTier: string;
      status: string;
      createdAt?: string;
      lastLoginAt?: string;
    }>;
  };
  onWebhookHealthLog?: (entry: {
    direction: 'INBOUND' | 'OUTBOUND';
    channelId: string;
    endpointPath: string;
    httpStatus: number;
    status: 'VERIFIED' | 'FAILED';
    summary: string;
    errorReason?: string;
    payloadPreview?: unknown;
  }) => void;
  onNangoSyncEvent?: (event: {
    tenantId: string;
    providerConfigKey: string;
    type: string;
  }) => void;
}

export function getNangoHost(): string {
  const adminVault = loadTenantVault('admin_default');
  const vaultHost = String(adminVault.configs?.nango?.host || '').trim();
  const raw = String(
    process.env['NANGO_HOST'] || vaultHost || 'https://api.nango.dev'
  ).trim();
  return raw.replace(/\/+$/, '') || 'https://api.nango.dev';
}

export function getNangoSecretKey(): string {
  const envKey = String(
    process.env['NANGO_SECRET_KEY'] || process.env['NANGO_API_KEY'] || ''
  ).trim();
  if (envKey) return envKey;
  return String(
    getTenantSecretPlain('admin_default', 'NANGO_SECRET_KEY') || ''
  ).trim();
}

function getNangoWebhookSecret(): string {
  const envSecret = String(process.env['NANGO_WEBHOOK_SECRET'] || '').trim();
  if (envSecret) return envSecret;
  const vaultSecret = String(
    getTenantSecretPlain('admin_default', 'NANGO_WEBHOOK_SECRET') || ''
  ).trim();
  return vaultSecret || getNangoSecretKey();
}

async function nangoApiFetch(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    timeoutMs?: number;
  } = {}
): Promise<{ status: number; ok: boolean; data: any; retryAfterMs?: number }> {
  const secretKey = getNangoSecretKey();
  if (!secretKey) {
    throw new Error(
      'App connection service is temporarily unavailable. Please try again later.'
    );
  }
  const host = getNangoHost();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 12000);
  try {
    const resp = await fetch(`${host}${path}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    let retryAfterMs: number | undefined;
    if (resp.status === 429) {
      const ra = resp.headers.get('retry-after');
      if (ra) {
        const secs = Number(ra);
        if (Number.isFinite(secs) && secs > 0) {
          retryAfterMs = Math.min(secs * 1000, 120_000);
        } else {
          const parsedDate = Date.parse(ra);
          if (!Number.isNaN(parsedDate) && parsedDate > Date.now()) {
            retryAfterMs = Math.min(parsedDate - Date.now(), 120_000);
          }
        }
      }
    }
    const text = await resp.text();
    let parsed: any = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text };
    }
    return { status: resp.status, ok: resp.ok, data: parsed, retryAfterMs };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Per-tenant Gmail/Email caching, in-flight deduplication & 429 backoff
// ---------------------------------------------------------------------------
type CachedEmailSummary = {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  snippet: string;
  date: string;
  messageId?: string;
  labelIds?: string[];
  hasListUnsubscribe?: boolean;
  isBulkPrecedence?: boolean;
};

type CachedInboxPayload = {
  email: string;
  messages: CachedEmailSummary[];
  messagesTotal: number | null;
  nextPageToken?: string;
  fetchedAt: number;
};

type EmailBackoffState = {
  untilMs: number;
  consecutive429s: number;
};

const INBOX_LIST_CACHE_TTL_MS = 18_000;
const MAX_MESSAGE_META_CACHE = 800;
const CONNECTIONS_LIST_CACHE_TTL_MS = 30_000;

const gmailMessageMetaCache = new Map<string, CachedEmailSummary>();
const gmailInboxListCache = new Map<string, CachedInboxPayload>();
const gmailInFlightInbox = new Map<
  string,
  Promise<{
    ok: boolean;
    email?: string;
    messages?: CachedEmailSummary[];
    messagesTotal?: number | null;
    nextPageToken?: string;
    cached?: boolean;
    rateLimited?: boolean;
    retryAfterSec?: number;
    error?: string;
  }>
>();
const emailRateLimitBackoff = new Map<string, EmailBackoffState>();
const nangoConnectionsReconcileCache = new Map<
  string,
  { fetchedAt: number; items: any[] }
>();

function clearTenantNangoEmailCaches(tenantId: string): void {
  const prefix = `${tenantId}:`;
  for (const k of gmailMessageMetaCache.keys()) {
    if (k.startsWith(prefix)) gmailMessageMetaCache.delete(k);
  }
  for (const k of gmailInboxListCache.keys()) {
    if (k.startsWith(prefix)) gmailInboxListCache.delete(k);
  }
  emailRateLimitBackoff.delete(tenantId);
  nangoConnectionsReconcileCache.delete(tenantId);
}

function recordEmail429Backoff(tenantId: string, retryAfterMs?: number): number {
  const prev = emailRateLimitBackoff.get(tenantId);
  const nextStep = (prev?.consecutive429s || 0) + 1;
  const computedMs =
    retryAfterMs && retryAfterMs > 0
      ? Math.max(retryAfterMs, 15_000)
      : Math.min(20_000 * Math.pow(1.5, Math.min(nextStep - 1, 3)), 90_000);
  const untilMs = Date.now() + computedMs;
  emailRateLimitBackoff.set(tenantId, {
    untilMs,
    consecutive429s: nextStep,
  });
  return Math.ceil(computedMs / 1000);
}

function clearEmail429Backoff(tenantId: string): void {
  if (emailRateLimitBackoff.has(tenantId)) {
    emailRateLimitBackoff.delete(tenantId);
  }
}

function putMessageMetaCache(key: string, value: CachedEmailSummary): void {
  if (gmailMessageMetaCache.size >= MAX_MESSAGE_META_CACHE) {
    const oldestKey = gmailMessageMetaCache.keys().next().value;
    if (oldestKey) gmailMessageMetaCache.delete(oldestKey);
  }
  gmailMessageMetaCache.set(key, value);
}

function decodeJwtPayloadUnsafe(jwtToken: string): Record<string, any> | null {
  try {
    const parts = String(jwtToken || '').split('.');
    if (parts.length < 2) return null;
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

async function extractNangoUserProfile(
  connection: any,
  providerConfigKey: string,
  connectionId: string
): Promise<{
  email: string;
  name: string;
  handle: string;
  provider: string;
}> {
  const provider = String(
    connection?.provider || providerConfigKey || 'oauth'
  ).toLowerCase();

  let email = String(
    connection?.end_user?.email ||
      connection?.metadata?.email ||
      connection?.credentials?.raw?.email ||
      ''
  )
    .trim()
    .toLowerCase();

  let name = String(
    connection?.end_user?.display_name ||
      connection?.metadata?.name ||
      connection?.credentials?.raw?.name ||
      ''
  ).trim();

  let handle = String(
    connection?.metadata?.username ||
      connection?.metadata?.handle ||
      connection?.credentials?.raw?.username ||
      connection?.credentials?.raw?.login ||
      email ||
      ''
  ).trim();

  // Check OpenID Connect id_token claims if present
  const idToken = String(connection?.credentials?.raw?.id_token || '').trim();
  if (idToken) {
    const claims = decodeJwtPayloadUnsafe(idToken);
    if (claims) {
      if (!email && typeof claims.email === 'string') {
        email = claims.email.trim().toLowerCase();
      }
      if (!name && typeof claims.name === 'string') {
        name = claims.name.trim();
      }
    }
  }

  // Use Nango Proxy if email or profile is still missing
  if (!email || !name) {
    const proxyHeaders = {
      'Connection-Id': connectionId,
      'Provider-Config-Key': providerConfigKey,
    };
    const keyLower = `${provider} ${providerConfigKey}`.toLowerCase();

    try {
      if (keyLower.includes('google') || keyLower.includes('gmail')) {
        const u = await nangoApiFetch('/proxy/oauth2/v2/userinfo', {
          headers: proxyHeaders,
          timeoutMs: 8000,
        });
        if (u.ok && u.data) {
          email = email || String(u.data.email || '').trim().toLowerCase();
          name = name || String(u.data.name || '').trim();
        }
        if (!email) {
          const gm = await nangoApiFetch('/proxy/gmail/v1/users/me/profile', {
            headers: proxyHeaders,
            timeoutMs: 8000,
          });
          if (gm.ok && gm.data?.emailAddress) {
            email = String(gm.data.emailAddress).trim().toLowerCase();
          }
        }
      } else if (keyLower.includes('github')) {
        const u = await nangoApiFetch('/proxy/user', {
          headers: proxyHeaders,
          timeoutMs: 8000,
        });
        if (u.ok && u.data) {
          email = email || String(u.data.email || '').trim().toLowerCase();
          name = name || String(u.data.name || u.data.login || '').trim();
          handle = handle || String(u.data.login || '').trim();
        }
        if (!email) {
          const emailsRes = await nangoApiFetch('/proxy/user/emails', {
            headers: proxyHeaders,
            timeoutMs: 8000,
          });
          if (emailsRes.ok && Array.isArray(emailsRes.data)) {
            const primary =
              emailsRes.data.find((e: any) => e.primary && e.verified) ||
              emailsRes.data.find((e: any) => e.verified) ||
              emailsRes.data[0];
            if (primary?.email) {
              email = String(primary.email).trim().toLowerCase();
            }
          }
        }
      } else if (
        keyLower.includes('microsoft') ||
        keyLower.includes('outlook') ||
        keyLower.includes('office')
      ) {
        const u = await nangoApiFetch('/proxy/v1.0/me', {
          headers: proxyHeaders,
          timeoutMs: 8000,
        });
        if (u.ok && u.data) {
          email =
            email ||
            String(u.data.mail || u.data.userPrincipalName || '')
              .trim()
              .toLowerCase();
          name = name || String(u.data.displayName || '').trim();
        }
      } else if (keyLower.includes('linkedin')) {
        const u = await nangoApiFetch('/proxy/v2/userinfo', {
          headers: proxyHeaders,
          timeoutMs: 8000,
        });
        if (u.ok && u.data) {
          email = email || String(u.data.email || '').trim().toLowerCase();
          name = name || String(u.data.name || '').trim();
        }
      } else if (keyLower.includes('slack')) {
        const u = await nangoApiFetch('/proxy/api/users.identity', {
          headers: proxyHeaders,
          timeoutMs: 8000,
        });
        if (u.ok && u.data?.user) {
          email =
            email || String(u.data.user.email || '').trim().toLowerCase();
          name = name || String(u.data.user.name || '').trim();
        }
      } else if (keyLower.includes('facebook') || keyLower.includes('instagram')) {
        const u = await nangoApiFetch('/proxy/me?fields=id,name,email', {
          headers: proxyHeaders,
          timeoutMs: 8000,
        });
        if (u.ok && u.data) {
          email = email || String(u.data.email || '').trim().toLowerCase();
          name = name || String(u.data.name || '').trim();
        }
      }
    } catch {
      // Non-fatal: continue with whatever metadata Nango returned directly
    }
  }

  return {
    email,
    name: name || (email ? email.split('@')[0] : handle || 'Brokerage User'),
    handle: handle || email || name || connectionId,
    provider,
  };
}

export function getTenantNangoConnections(tenantId: string): NangoSavedConnection[] {
  const vault = loadTenantVault(tenantId);
  const list = vault.configs?.nango_connections?.accounts;
  return Array.isArray(list) ? (list as NangoSavedConnection[]) : [];
}

function syncNangoChannelMirrors(
  tenantId: string,
  connections: NangoSavedConnection[]
): void {
  const vault = loadTenantVault(tenantId);
  const now = new Date().toISOString();

  const emailConn = connections.find((c) => {
    const k = `${c.providerConfigKey} ${c.provider}`.toLowerCase();
    return k.includes('gmail') || k.includes('google-mail');
  });
  const calConn = connections.find((c) => {
    const k = `${c.providerConfigKey} ${c.provider}`.toLowerCase();
    return k.includes('calendar') && !k.includes('calendly');
  });
  const calendlyConn = connections.find((c) => {
    const k = `${c.providerConfigKey} ${c.provider}`.toLowerCase();
    return k.includes('calendly');
  });
  const igConn = connections.find((c) => {
    const k = `${c.providerConfigKey} ${c.provider}`.toLowerCase();
    return k.includes('instagram');
  });
  const fbConn = connections.find((c) => {
    const k = `${c.providerConfigKey} ${c.provider}`.toLowerCase();
    return k.includes('facebook');
  });

  if (emailConn) {
    vault.configs.nango_email = {
      verified: true,
      connectionId: emailConn.connectionId,
      providerConfigKey: emailConn.providerConfigKey,
      accountHandle: emailConn.accountHandle,
      verifiedDetail: `Connected via Nango (${emailConn.providerConfigKey})`,
      updatedAt: now,
    };
  } else if (vault.configs.nango_email) {
    vault.configs.nango_email = { verified: false, updatedAt: now };
  }

  if (calConn) {
    vault.configs.nango_calendar = {
      verified: true,
      connectionId: calConn.connectionId,
      providerConfigKey: calConn.providerConfigKey,
      accountHandle: calConn.accountHandle,
      verifiedDetail: `Connected via Nango (${calConn.providerConfigKey})`,
      updatedAt: now,
    };
  } else if (vault.configs.nango_calendar) {
    vault.configs.nango_calendar = { verified: false, updatedAt: now };
  }

  if (calendlyConn) {
    vault.configs.nango_calendly = {
      verified: true,
      connectionId: calendlyConn.connectionId,
      providerConfigKey: calendlyConn.providerConfigKey,
      accountHandle: calendlyConn.accountHandle,
      verifiedDetail: `Connected via Nango (${calendlyConn.providerConfigKey})`,
      updatedAt: now,
    };
  } else if (vault.configs.nango_calendly) {
    vault.configs.nango_calendly = { verified: false, updatedAt: now };
  }

  if (igConn) {
    vault.configs.nango_instagram = {
      verified: true,
      connectionId: igConn.connectionId,
      providerConfigKey: igConn.providerConfigKey,
      accountHandle: igConn.accountHandle,
      verifiedDetail: `Connected via Nango (${igConn.providerConfigKey})`,
      updatedAt: now,
    };
  } else if (vault.configs.nango_instagram) {
    vault.configs.nango_instagram = { verified: false, updatedAt: now };
  }

  if (fbConn) {
    vault.configs.nango_facebook = {
      verified: true,
      connectionId: fbConn.connectionId,
      providerConfigKey: fbConn.providerConfigKey,
      accountHandle: fbConn.accountHandle,
      verifiedDetail: `Connected via Nango (${fbConn.providerConfigKey})`,
      updatedAt: now,
    };
  } else if (vault.configs.nango_facebook) {
    vault.configs.nango_facebook = { verified: false, updatedAt: now };
  }

  saveTenantVault(tenantId, vault);
}

function deduplicateNangoConnections(
  connections: NangoSavedConnection[]
): NangoSavedConnection[] {
  const seenConnIds = new Set<string>();
  const seenAccountKeys = new Set<string>();
  const out: NangoSavedConnection[] = [];
  for (const c of connections) {
    if (!c || !c.connectionId) continue;
    if (seenConnIds.has(c.connectionId)) continue;
    const family = getNangoProviderFamily(c.providerConfigKey || c.provider);
    const identity = String(c.email || c.accountHandle || '')
      .trim()
      .toLowerCase();
    const acctKey = identity ? `${family}:${identity}` : '';
    if (acctKey && seenAccountKeys.has(acctKey)) continue;
    seenConnIds.add(c.connectionId);
    if (acctKey) seenAccountKeys.add(acctKey);
    out.push(c);
  }
  return out;
}

function saveTenantNangoConnections(
  tenantId: string,
  connections: NangoSavedConnection[]
): void {
  const deduped = deduplicateNangoConnections(connections);
  const vault = loadTenantVault(tenantId);
  vault.configs.nango_connections = {
    ...(vault.configs.nango_connections || {}),
    accounts: deduped,
    updatedAt: new Date().toISOString(),
  };
  saveTenantVault(tenantId, vault);
  syncNangoChannelMirrors(tenantId, deduped);
}

export async function disconnectTenantNangoByProvider(
  tenantId: string,
  providerNeedle: 'google-mail' | 'instagram' | 'facebook' | 'google-calendar' | 'calendly'
): Promise<void> {
  const list = getTenantNangoConnections(tenantId);
  const matching = list.filter((c) => {
    const key = `${c.providerConfigKey} ${c.provider}`.toLowerCase();
    if (providerNeedle === 'google-mail') {
      return key.includes('gmail') || key.includes('google-mail');
    }
    if (providerNeedle === 'google-calendar') {
      return key.includes('calendar') && !key.includes('calendly');
    }
    return key.includes(providerNeedle);
  });

  if (getNangoSecretKey() && matching.length > 0) {
    await Promise.allSettled(
      matching.map((m) =>
        nangoApiFetch(
          `/connection/${encodeURIComponent(
            m.connectionId
          )}?provider_config_key=${encodeURIComponent(m.providerConfigKey)}`,
          { method: 'DELETE', timeoutMs: 6000 }
        )
      )
    );
  }

  const remaining = list.filter((c) => !matching.some((m) => m.connectionId === c.connectionId));
  saveTenantNangoConnections(tenantId, remaining);
  clearNangoAgentSessionCache(tenantId);
  clearTenantNangoEmailCaches(tenantId);
}

export const NANGO_MANAGED_DEFAULT_APPS = [
  'google-mail',
  'google-calendar',
  'calendly',
];

export const NANGO_LOGIN_SSO_PROVIDERS = ['google-mail'];

const PROVIDER_CANONICAL_ALIASES: Record<string, string> = {
  gmail: 'google-mail',
  google_mail: 'google-mail',
  'google-mail': 'google-mail',
  google: 'google-mail',
  google_calendar: 'google-calendar',
  'google-calendar': 'google-calendar',
  gcal: 'google-calendar',
  ig: 'instagram',
  instagram: 'instagram',
  'instagram-login-for-business': 'instagram',
  fb: 'facebook',
  facebook: 'facebook',
  calendly: 'calendly',
};

function canonicalizeNangoSlug(raw: string): string {
  const lower = String(raw || '').trim().toLowerCase();
  return PROVIDER_CANONICAL_ALIASES[lower] || lower;
}

function getNangoProviderFamily(raw: string): string {
  const lower = String(raw || '').trim().toLowerCase();
  if (!lower) return '';
  if (lower.includes('gmail') || lower.includes('google-mail')) return 'google-mail';
  if (lower.includes('calendly')) return 'calendly';
  if (lower.includes('calendar')) return 'google-calendar';
  if (lower.includes('instagram')) return 'instagram';
  if (lower.includes('facebook')) return 'facebook';
  return lower;
}

function findLiveIntegrationForSlug(
  liveIntegrations: Array<{ unique_key: string; provider: string }>,
  rawSlug: string
): { unique_key: string; provider: string } | undefined {
  const rawLower = String(rawSlug || '').trim().toLowerCase();
  const canonicalKey = canonicalizeNangoSlug(rawSlug);
  const exactUniqueKey = liveIntegrations.find(
    (i) =>
      i.unique_key.toLowerCase() === rawLower ||
      i.unique_key.toLowerCase() === canonicalKey
  );
  if (exactUniqueKey) return exactUniqueKey;

  const exactProvider = liveIntegrations.find(
    (i) => i.provider.toLowerCase() === canonicalKey
  );
  if (exactProvider) return exactProvider;

  const targetFamily = getNangoProviderFamily(canonicalKey);
  if (!targetFamily) return undefined;
  return liveIntegrations.find(
    (i) =>
      getNangoProviderFamily(i.unique_key) === targetFamily ||
      getNangoProviderFamily(i.provider) === targetFamily
  );
}

export async function ensureNangoIntegrationEnabled(
  rawSlug: string,
  existingList?: Array<{ unique_key: string; provider: string }>
): Promise<{
  ok: boolean;
  alreadyExists?: boolean;
  setupRequired?: boolean;
  setupGuideUrl?: string;
  integration?: { unique_key: string; provider: string };
  error?: string;
}> {
  const slug = canonicalizeNangoSlug(rawSlug);
  if (!slug) {
    return { ok: false, error: 'Provider slug is required.' };
  }

  let list = existingList;
  if (!list) {
    const existingRes = await nangoApiFetch('/integrations', {
      timeoutMs: 6000,
    });
    const rawArr: any[] = Array.isArray(existingRes.data?.data)
      ? existingRes.data.data
      : [];
    list = rawArr.map((i) => ({
      unique_key: String(i.unique_key || ''),
      provider: String(i.provider || i.unique_key || ''),
    }));
  }

  const matchedExisting = findLiveIntegrationForSlug(list, rawSlug);
  if (matchedExisting) {
    return { ok: true, alreadyExists: true, integration: matchedExisting };
  }

  const catRes = await nangoApiFetch(
    `/catalog?search=${encodeURIComponent(slug)}`,
    { timeoutMs: 8000 }
  );
  const catItems: any[] = Array.isArray(catRes.data?.data)
    ? catRes.data.data
    : [];
  const matched =
    catItems.find((c) => String(c.name || '').toLowerCase() === slug) ||
    catItems[0];

  if (!matched) {
    return {
      ok: false,
      error: `Integration "${slug}" could not be found.`,
    };
  }

  const setupType = String(matched.setup?.type || 'nango-managed-app');
  if (setupType === 'required') {
    return {
      ok: false,
      setupRequired: true,
      setupGuideUrl: String(
        matched.setup_guide_url ||
          matched.docs ||
          'https://app.nango.dev/dev/integrations'
      ),
      error: `${matched.display_name || slug} is not enabled yet. Please ask your workspace administrator to finish enabling it.`,
    };
  }

  const targetName = String(matched.name || slug);
  const createBody: Record<string, unknown> = {
    provider: targetName,
    unique_key: targetName,
  };
  if (setupType === 'nango-managed-app') {
    createBody.credentials = { type: 'NANGO_MANAGED' };
  }

  const createRes = await nangoApiFetch('/integrations', {
    method: 'POST',
    body: createBody,
    timeoutMs: 10000,
  });
  if (!createRes.ok) {
    return {
      ok: false,
      error:
        createRes.data?.error?.message ||
        createRes.data?.message ||
        `Could not enable "${targetName}" in Nango.`,
    };
  }

  clearNangoAgentSessionCache();
  return {
    ok: true,
    alreadyExists: false,
    integration: {
      unique_key: String(createRes.data?.data?.unique_key || targetName),
      provider: String(createRes.data?.data?.provider || targetName),
    },
  };
}

let defaultProvisionPromise: Promise<Array<{ unique_key: string; provider: string }>> | null = null;

export async function ensureDefaultManagedIntegrations(
  force = false
): Promise<Array<{ unique_key: string; provider: string }>> {
  if (!getNangoSecretKey()) return [];
  if (defaultProvisionPromise && !force) {
    return defaultProvisionPromise;
  }

  const run = async () => {
    const listRes = await nangoApiFetch('/integrations', { timeoutMs: 6000 });
    const currentRaw: any[] = Array.isArray(listRes.data?.data)
      ? listRes.data.data
      : [];
    const currentList = currentRaw.map((i) => ({
      unique_key: String(i.unique_key || ''),
      provider: String(i.provider || i.unique_key || ''),
    }));

    const missing = NANGO_MANAGED_DEFAULT_APPS.filter(
      (slug) =>
        !currentList.some(
          (c) =>
            c.unique_key.toLowerCase() === slug ||
            c.provider.toLowerCase() === slug
        )
    );

    if (missing.length > 0) {
      await Promise.allSettled(
        missing.map((slug) => ensureNangoIntegrationEnabled(slug, currentList))
      );
      clearNangoAgentSessionCache();
      const refreshRes = await nangoApiFetch('/integrations', { timeoutMs: 6000 });
      const refreshedRaw: any[] = Array.isArray(refreshRes.data?.data)
        ? refreshRes.data.data
        : [];
      return refreshedRaw.map((i) => ({
        unique_key: String(i.unique_key || ''),
        provider: String(i.provider || i.unique_key || ''),
      }));
    }

    return currentList;
  };

  defaultProvisionPromise = run().finally(() => {
    defaultProvisionPromise = null;
  });
  return defaultProvisionPromise;
}

export function getTenantNangoEmailConnection(
  tenantId: string
): NangoSavedConnection | null {
  const list = getTenantNangoConnections(tenantId);
  return (
    list.find((c) => {
      const k = `${c.providerConfigKey} ${c.provider}`.toLowerCase();
      return k.includes('google-mail') || k.includes('gmail') || k.includes('outlook');
    }) || null
  );
}

export async function sendEmailViaNangoProxy(
  tenantId: string,
  params: {
    to: string;
    subject: string;
    body: string;
    inReplyTo?: string;
    threadId?: string;
  }
): Promise<{
  ok: boolean;
  provider?: string;
  id?: string;
  from?: string;
  error?: string;
}> {
  if (!getNangoSecretKey()) {
    return { ok: false, error: 'Nango secret key not configured.' };
  }
  const conn = getTenantNangoEmailConnection(tenantId);
  if (!conn) {
    return { ok: false, error: 'No Nango email connection found for tenant.' };
  }

  const proxyHeaders = {
    'Connection-Id': conn.connectionId,
    'Provider-Config-Key': conn.providerConfigKey,
  };
  const keyLower = `${conn.providerConfigKey} ${conn.provider}`.toLowerCase();

  if (keyLower.includes('outlook')) {
    const resp = await nangoApiFetch('/proxy/v1.0/me/sendMail', {
      method: 'POST',
      headers: proxyHeaders,
      body: {
        message: {
          subject: params.subject || 'Message from Estate Flow Ai',
          body: {
            contentType: 'Text',
            content: params.body || '',
          },
          toRecipients: [{ emailAddress: { address: params.to.trim() } }],
        },
        saveToSentItems: true,
      },
      timeoutMs: 12000,
    });
    if (!resp.ok) {
      return {
        ok: false,
        error:
          resp.data?.error?.message ||
          `Outlook via Nango returned HTTP ${resp.status}`,
      };
    }
    return {
      ok: true,
      provider: 'Outlook via Nango',
      id: `nango-outlook-${Date.now()}`,
      from: conn.email || conn.accountHandle,
    };
  }

  // Gmail API via Nango Proxy
  const fromAddr = conn.email || conn.accountHandle || 'me';
  const lines = [
    `To: ${params.to.trim()}`,
    `Subject: ${params.subject || 'Message from Estate Flow Ai'}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'MIME-Version: 1.0',
  ];
  if (params.inReplyTo) {
    lines.push(`In-Reply-To: ${params.inReplyTo}`);
    lines.push(`References: ${params.inReplyTo}`);
  }
  lines.push('', params.body || '');
  const rawMessage = Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');

  const resp = await nangoApiFetch('/proxy/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: proxyHeaders,
    body: {
      raw: rawMessage,
      ...(params.threadId ? { threadId: params.threadId } : {}),
    },
    timeoutMs: 12000,
  });

  if (!resp.ok) {
    return {
      ok: false,
      error:
        resp.data?.error?.message ||
        `Gmail via Nango returned HTTP ${resp.status}`,
    };
  }

  return {
    ok: true,
    provider: 'Gmail via Nango',
    id: String(resp.data?.id || `nango-gmail-${Date.now()}`),
    from: fromAddr,
  };
}

export async function fetchInboxViaNangoProxy(
  tenantId: string,
  options: {
    limit?: number;
    query?: string;
    pageToken?: string;
    skipListCache?: boolean;
  } = {}
): Promise<{
  ok: boolean;
  email?: string;
  messages?: CachedEmailSummary[];
  messagesTotal?: number | null;
  nextPageToken?: string;
  cached?: boolean;
  rateLimited?: boolean;
  retryAfterSec?: number;
  error?: string;
}> {
  if (!getNangoSecretKey()) {
    return { ok: false, error: 'Nango secret key not configured.' };
  }
  const conn = getTenantNangoEmailConnection(tenantId);
  if (!conn) {
    return { ok: false, error: 'No Nango email connection found.' };
  }

  const limit = Math.min(Math.max(Number(options.limit) || 25, 1), 50);
  const query = String(options.query || '').trim();
  const pageToken = String(options.pageToken || '').trim();
  const cacheKey = `${tenantId}:${conn.connectionId}:${query || 'in:inbox'}:${pageToken || 'p1'}`;
  const now = Date.now();
  const cached = gmailInboxListCache.get(cacheKey);

  // If backing off from HTTP 429, return cached data gracefully without hitting Nango
  const backoff = emailRateLimitBackoff.get(tenantId);
  if (backoff && now < backoff.untilMs) {
    const retryAfterSec = Math.max(1, Math.ceil((backoff.untilMs - now) / 1000));
    if (cached && cached.messages.length > 0) {
      return {
        ok: true,
        email: cached.email,
        messages: cached.messages.slice(0, limit),
        messagesTotal: cached.messagesTotal,
        nextPageToken: cached.nextPageToken,
        cached: true,
        rateLimited: true,
        retryAfterSec,
      };
    }
    return {
      ok: false,
      rateLimited: true,
      retryAfterSec,
      error: `Gmail is cooling down after high request volume. Please try again in ${retryAfterSec}s.`,
    };
  }

  // Serve fresh short-TTL list cache (also avoids redundant autopilot + UI calls)
  if (
    !options.skipListCache &&
    cached &&
    now - cached.fetchedAt < INBOX_LIST_CACHE_TTL_MS &&
    cached.messages.length >= Math.min(limit, cached.messagesTotal ?? limit)
  ) {
    return {
      ok: true,
      email: cached.email,
      messages: cached.messages.slice(0, limit),
      messagesTotal: cached.messagesTotal,
      nextPageToken: cached.nextPageToken,
      cached: true,
    };
  }

  // Deduplicate concurrent identical requests
  const inFlight = gmailInFlightInbox.get(cacheKey);
  if (inFlight) {
    const shared = await inFlight;
    if (shared.ok && Array.isArray(shared.messages)) {
      return {
        ...shared,
        messages: shared.messages.slice(0, limit),
      };
    }
    return shared;
  }

  const runFetch = async () => {
    const proxyHeaders = {
      'Connection-Id': conn.connectionId,
      'Provider-Config-Key': conn.providerConfigKey,
    };
    const keyLower = `${conn.providerConfigKey} ${conn.provider}`.toLowerCase();

    if (keyLower.includes('outlook')) {
      const filterQs = query ? `&$search="${encodeURIComponent(query)}"` : '';
      const skipNum = pageToken && /^\d+$/.test(pageToken) ? Number(pageToken) : 0;
      const skipQs = skipNum > 0 ? `&$skip=${skipNum}` : '';
      const resp = await nangoApiFetch(
        `/proxy/v1.0/me/messages?$top=${limit}&$select=id,conversationId,subject,from,receivedDateTime,bodyPreview${filterQs}${skipQs}`,
        { headers: proxyHeaders, timeoutMs: 12000 }
      );
      if (resp.status === 429) {
        const retryAfterSec = recordEmail429Backoff(tenantId, resp.retryAfterMs);
        if (cached && cached.messages.length > 0) {
          return {
            ok: true,
            email: cached.email,
            messages: cached.messages,
            messagesTotal: cached.messagesTotal,
            nextPageToken: cached.nextPageToken,
            cached: true,
            rateLimited: true,
            retryAfterSec,
          };
        }
        return {
          ok: false,
          rateLimited: true,
          retryAfterSec,
          error: `Outlook is temporarily rate-limited. Retrying automatically in ${retryAfterSec}s.`,
        };
      }
      if (!resp.ok) {
        return {
          ok: false,
          error:
            resp.data?.error?.message ||
            `Could not read Outlook inbox via Nango (HTTP ${resp.status}).`,
        };
      }
      clearEmail429Backoff(tenantId);
      const items = Array.isArray(resp.data?.value) ? resp.data.value : [];
      const nextSkip = resp.data?.['@odata.nextLink']
        ? String(skipNum + items.length)
        : undefined;
      const outMessages: CachedEmailSummary[] = items.map((m: any) => ({
        id: String(m.id || ''),
        threadId: String(m.conversationId || m.id || ''),
        from: m.from?.emailAddress?.address
          ? `${m.from.emailAddress.name || ''} <${m.from.emailAddress.address}>`.trim()
          : 'Unknown',
        subject: String(m.subject || '(No subject)'),
        snippet: String(m.bodyPreview || ''),
        date: String(m.receivedDateTime || ''),
      }));
      gmailInboxListCache.set(cacheKey, {
        email: conn.email || conn.accountHandle || '',
        messages: outMessages,
        messagesTotal: outMessages.length,
        nextPageToken: nextSkip,
        fetchedAt: Date.now(),
      });
      return {
        ok: true,
        email: conn.email || conn.accountHandle,
        messagesTotal: outMessages.length,
        nextPageToken: nextSkip,
        messages: outMessages,
      };
    }

    // Gmail messages list + immutable per-message metadata cache
    const qs = new URLSearchParams({
      maxResults: String(limit),
      q: query || 'in:inbox',
    });
    if (pageToken) qs.set('pageToken', pageToken);
    const listResp = await nangoApiFetch(
      `/proxy/gmail/v1/users/me/messages?${qs.toString()}`,
      { headers: proxyHeaders, timeoutMs: 12000 }
    );
    if (listResp.status === 429) {
      const retryAfterSec = recordEmail429Backoff(tenantId, listResp.retryAfterMs);
      if (cached && cached.messages.length > 0) {
        return {
          ok: true,
          email: cached.email,
          messages: cached.messages,
          messagesTotal: cached.messagesTotal,
          nextPageToken: cached.nextPageToken,
          cached: true,
          rateLimited: true,
          retryAfterSec,
        };
      }
      return {
        ok: false,
        rateLimited: true,
        retryAfterSec,
        error: `Gmail is temporarily rate-limited by Nango. Please wait ${retryAfterSec}s and try again.`,
      };
    }
    if (!listResp.ok) {
      return {
        ok: false,
        error:
          listResp.data?.error?.message ||
          `Could not read Gmail inbox via Nango (HTTP ${listResp.status}).`,
      };
    }

    clearEmail429Backoff(tenantId);

    const refs: Array<{ id: string; threadId?: string }> = Array.isArray(
      listResp.data?.messages
    )
      ? listResp.data.messages.slice(0, limit)
      : [];

    const byId = new Map<string, CachedEmailSummary>();
    const uncachedRefs: Array<{ id: string; threadId?: string }> = [];

    for (const r of refs) {
      const metaKey = `${tenantId}:${r.id}`;
      const hit = gmailMessageMetaCache.get(metaKey);
      if (hit) {
        byId.set(r.id, hit);
      } else {
        uncachedRefs.push(r);
      }
    }

    let hit429DuringMeta = false;
    let metaRetryAfterSec = 0;
    const batchSize = 5;
    for (let i = 0; i < uncachedRefs.length && !hit429DuringMeta; i += batchSize) {
      const chunk = uncachedRefs.slice(i, i + batchSize);
      const chunkDetails = await Promise.all(
        chunk.map(async (r): Promise<CachedEmailSummary | null> => {
          const mResp = await nangoApiFetch(
            `/proxy/gmail/v1/users/me/messages/${encodeURIComponent(
              r.id
            )}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Message-ID&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence`,
            { headers: proxyHeaders, timeoutMs: 7000 }
          );
          if (mResp.status === 429) {
            hit429DuringMeta = true;
            metaRetryAfterSec = recordEmail429Backoff(tenantId, mResp.retryAfterMs);
            return null;
          }
          if (!mResp.ok || !mResp.data) return null;
          const headers: Array<{ name: string; value: string }> = Array.isArray(
            mResp.data.payload?.headers
          )
            ? mResp.data.payload.headers
            : [];
          const getHeader = (n: string) =>
            headers.find((h) => h.name.toLowerCase() === n.toLowerCase())?.value ||
            '';
          const precedence = getHeader('Precedence').toLowerCase();
          const summary: CachedEmailSummary = {
            id: String(mResp.data.id || r.id),
            threadId: String(mResp.data.threadId || r.threadId || r.id),
            from: getHeader('From') || 'Unknown',
            subject: getHeader('Subject') || '(No subject)',
            snippet: String(mResp.data.snippet || ''),
            date: getHeader('Date') || '',
            messageId: getHeader('Message-ID') || undefined,
            labelIds: Array.isArray(mResp.data.labelIds)
              ? mResp.data.labelIds.map((l: unknown) => String(l))
              : undefined,
            hasListUnsubscribe: Boolean(getHeader('List-Unsubscribe')),
            isBulkPrecedence:
              precedence.includes('bulk') ||
              precedence.includes('list') ||
              precedence.includes('junk'),
          };
          putMessageMetaCache(`${tenantId}:${r.id}`, summary);
          return summary;
        })
      );
      for (const item of chunkDetails) {
        if (item) byId.set(item.id, item);
      }
      if (i + batchSize < uncachedRefs.length && !hit429DuringMeta) {
        await new Promise((res) => setTimeout(res, 120));
      }
    }

    const messages: CachedEmailSummary[] = [];
    for (const r of refs) {
      const m = byId.get(r.id);
      if (m) messages.push(m);
    }

    // If we hit 429 mid-batch and got nothing new, fall back to previous cached page
    if (hit429DuringMeta && messages.length === 0 && cached?.messages?.length) {
      return {
        ok: true,
        email: cached.email,
        messages: cached.messages,
        messagesTotal: cached.messagesTotal,
        nextPageToken: cached.nextPageToken,
        cached: true,
        rateLimited: true,
        retryAfterSec: metaRetryAfterSec,
      };
    }

    if (hit429DuringMeta && messages.length === 0) {
      return {
        ok: false,
        rateLimited: true,
        retryAfterSec: metaRetryAfterSec,
        error: `Gmail is temporarily rate-limited. Please wait ${metaRetryAfterSec}s and try again.`,
      };
    }

    const totalEst =
      typeof listResp.data?.resultSizeEstimate === 'number'
        ? listResp.data.resultSizeEstimate
        : messages.length;
    const nextToken = listResp.data?.nextPageToken
      ? String(listResp.data.nextPageToken)
      : undefined;

    if (!hit429DuringMeta) {
      gmailInboxListCache.set(cacheKey, {
        email: conn.email || conn.accountHandle || '',
        messages,
        messagesTotal: totalEst,
        nextPageToken: nextToken,
        fetchedAt: Date.now(),
      });
    }

    return {
      ok: true,
      email: conn.email || conn.accountHandle,
      messagesTotal: totalEst,
      nextPageToken: nextToken,
      messages,
      ...(hit429DuringMeta
        ? { rateLimited: true, retryAfterSec: metaRetryAfterSec }
        : {}),
    };
  };

  const promise = runFetch().finally(() => {
    if (gmailInFlightInbox.get(cacheKey) === promise) {
      gmailInFlightInbox.delete(cacheKey);
    }
  });
  gmailInFlightInbox.set(cacheKey, promise);
  return promise;
}

// ===========================================================================
// TWO-WAY NANGO PROXY HELPERS: INSTAGRAM, FACEBOOK, GOOGLE CALENDAR & CALENDLY
// ===========================================================================
export function getTenantNangoInstagramConnection(
  tenantId: string
): NangoSavedConnection | null {
  const list = getTenantNangoConnections(tenantId);
  return (
    list.find((c) =>
      `${c.providerConfigKey} ${c.provider}`.toLowerCase().includes('instagram')
    ) || null
  );
}

export function getTenantNangoFacebookConnection(
  tenantId: string
): NangoSavedConnection | null {
  const list = getTenantNangoConnections(tenantId);
  return (
    list.find((c) =>
      `${c.providerConfigKey} ${c.provider}`.toLowerCase().includes('facebook')
    ) || null
  );
}

async function nangoProxyFirstOk(
  conn: NangoSavedConnection,
  paths: string[],
  options: { method?: string; body?: unknown; timeoutMs?: number } = {}
): Promise<{ status: number; ok: boolean; data: any }> {
  const headers = {
    'Connection-Id': conn.connectionId,
    'Provider-Config-Key': conn.providerConfigKey,
  };
  let last = { status: 400, ok: false, data: {} as any };
  for (const p of paths) {
    const resp = await nangoApiFetch(p, {
      method: options.method || 'GET',
      body: options.body,
      headers,
      timeoutMs: options.timeoutMs || 10000,
    });
    if (resp.ok && !resp.data?.error) {
      return resp;
    }
    last = resp;
  }
  return last;
}

export async function resolveFacebookPageViaNangoProxy(
  tenantId: string
): Promise<{
  ok: boolean;
  pageId?: string;
  pageName?: string;
  pageAccessToken?: string;
  igAccountId?: string;
  igUsername?: string;
  error?: string;
}> {
  if (!getNangoSecretKey()) {
    return { ok: false, error: 'Connection service unavailable.' };
  }
  const conn = getTenantNangoFacebookConnection(tenantId);
  if (!conn) {
    return { ok: false, error: 'Facebook is not connected via Nango.' };
  }
  const resp = await nangoProxyFirstOk(conn, [
    '/proxy/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}',
    '/proxy/v21.0/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}',
  ]);
  const pages = Array.isArray(resp.data?.data) ? resp.data.data : [];
  const chosen =
    pages.find((p: any) => p?.instagram_business_account?.id) || pages[0];
  if (!chosen?.id) {
    return {
      ok: false,
      error:
        resp.data?.error?.message ||
        'No Facebook Page found on your connected account.',
    };
  }
  return {
    ok: true,
    pageId: String(chosen.id),
    pageName: String(chosen.name || conn.accountHandle || 'Facebook Page'),
    pageAccessToken: String(chosen.access_token || ''),
    igAccountId: chosen.instagram_business_account?.id
      ? String(chosen.instagram_business_account.id)
      : undefined,
    igUsername: chosen.instagram_business_account?.username
      ? `@${String(chosen.instagram_business_account.username).replace(/^@/, '')}`
      : undefined,
  };
}

export async function fetchInstagramInboxViaNangoProxy(
  tenantId: string
): Promise<{
  ok: boolean;
  igAccountId?: string;
  accountHandle?: string;
  conversations: Array<{
    conversationId: string;
    participantId: string;
    participantName: string;
    participantUsername: string;
    updatedTime: string;
    latestMessage: string;
    messages: Array<{
      id: string;
      text: string;
      fromName: string;
      fromId: string;
      isFromMe: boolean;
      createdTime: string;
    }>;
  }>;
  error?: string;
}> {
  const igConn = getTenantNangoInstagramConnection(tenantId);
  const fbConn = getTenantNangoFacebookConnection(tenantId);
  if (!igConn && !fbConn) {
    return { ok: false, conversations: [], error: 'Instagram not connected via Nango.' };
  }

  let selfId = '';
  let selfHandle = igConn?.accountHandle || '';
  let rawList: any[] = [];

  if (igConn) {
    const meRes = await nangoProxyFirstOk(igConn, [
      '/proxy/me?fields=id,user_id,username,name',
      '/proxy/v21.0/me?fields=id,user_id,username,name',
    ]);
    if (meRes.ok && meRes.data) {
      selfId = String(meRes.data.user_id || meRes.data.id || '');
      if (meRes.data.username) {
        selfHandle = `@${String(meRes.data.username).replace(/^@/, '')}`;
      }
    }
    const convRes = await nangoProxyFirstOk(igConn, [
      '/proxy/me/conversations?platform=instagram&limit=25&fields=id,updated_time,participants,messages.limit(20){id,message,from,created_time}',
      '/proxy/v21.0/me/conversations?platform=instagram&limit=25&fields=id,updated_time,participants,messages.limit(20){id,message,from,created_time}',
    ]);
    if (convRes.ok && Array.isArray(convRes.data?.data)) {
      rawList = convRes.data.data;
    }
  }

  // Fallback via Facebook-linked Instagram Business Page
  if (rawList.length === 0 && fbConn) {
    const pageInfo = await resolveFacebookPageViaNangoProxy(tenantId);
    if (pageInfo.ok && pageInfo.pageId && pageInfo.pageAccessToken) {
      selfId = pageInfo.igAccountId || pageInfo.pageId;
      selfHandle = selfHandle || pageInfo.igUsername || pageInfo.pageName || '';
      const graphRes = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(
          pageInfo.pageId
        )}/conversations?platform=instagram&limit=25&fields=id,updated_time,participants,messages.limit(20){id,message,from,created_time}&access_token=${encodeURIComponent(
          pageInfo.pageAccessToken
        )}`,
        { signal: AbortSignal.timeout(9000) }
      ).catch(() => null);
      const graphData = graphRes ? await graphRes.json().catch(() => ({})) : {};
      if (graphRes?.ok && Array.isArray(graphData?.data)) {
        rawList = graphData.data;
      }
    }
  }

  const selfHandleLower = selfHandle.replace(/^@/, '').toLowerCase();
  const conversations = rawList.map((conv: any) => {
    const participants = Array.isArray(conv?.participants?.data)
      ? conv.participants.data
      : [];
    const other =
      participants.find(
        (p: any) =>
          (selfId && String(p?.id || '') !== selfId) ||
          (selfHandleLower &&
            String(p?.username || '').toLowerCase() !== selfHandleLower)
      ) || participants[0];
    const msgs = (Array.isArray(conv?.messages?.data) ? conv.messages.data : [])
      .map((m: any) => {
        const fromId = String(m.from?.id || '');
        const fromUser = String(m.from?.username || '').replace(/^@/, '').toLowerCase();
        return {
          id: String(m.id || ''),
          text: String(m.message || ''),
          fromName: String(
            m.from?.username
              ? `@${String(m.from.username).replace(/^@/, '')}`
              : m.from?.name || 'User'
          ),
          fromId,
          isFromMe:
            Boolean(selfId && fromId === selfId) ||
            Boolean(selfHandleLower && fromUser === selfHandleLower),
          createdTime: String(m.created_time || ''),
        };
      })
      .sort((a: any, b: any) => {
        const ta = new Date(a.createdTime || 0).getTime() || 0;
        const tb = new Date(b.createdTime || 0).getTime() || 0;
        return tb - ta;
      });

    return {
      conversationId: String(conv.id || ''),
      participantId: String(other?.id || ''),
      participantName: String(other?.name || other?.username || 'Instagram User'),
      participantUsername: other?.username
        ? `@${String(other.username).replace(/^@/, '')}`
        : '',
      updatedTime: String(conv.updated_time || ''),
      latestMessage: msgs[0]?.text || '',
      messages: msgs,
    };
  });

  return {
    ok: true,
    igAccountId: selfId || igConn?.connectionId,
    accountHandle: selfHandle || igConn?.accountHandle || 'Instagram',
    conversations,
  };
}

export async function fetchInstagramMediaViaNangoProxy(
  tenantId: string
): Promise<{ ok: boolean; media: any[]; error?: string }> {
  const igConn = getTenantNangoInstagramConnection(tenantId);
  const fbConn = getTenantNangoFacebookConnection(tenantId);
  if (!igConn && !fbConn) {
    return { ok: false, media: [], error: 'Instagram not connected via Nango.' };
  }

  let rawMedia: any[] = [];
  if (igConn) {
    const mediaRes = await nangoProxyFirstOk(igConn, [
      '/proxy/me/media?limit=15&fields=id,caption,media_type,permalink,timestamp,like_count,comments_count,comments.limit(15){id,text,username,timestamp}',
      '/proxy/v21.0/me/media?limit=15&fields=id,caption,media_type,permalink,timestamp,like_count,comments_count,comments.limit(15){id,text,username,timestamp}',
    ]);
    if (mediaRes.ok && Array.isArray(mediaRes.data?.data)) {
      rawMedia = mediaRes.data.data;
    }
  }

  if (rawMedia.length === 0 && fbConn) {
    const pageInfo = await resolveFacebookPageViaNangoProxy(tenantId);
    if (pageInfo.ok && pageInfo.igAccountId && pageInfo.pageAccessToken) {
      const gRes = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(
          pageInfo.igAccountId
        )}/media?limit=15&fields=id,caption,media_type,permalink,timestamp,like_count,comments_count,comments.limit(15){id,text,username,timestamp}&access_token=${encodeURIComponent(
          pageInfo.pageAccessToken
        )}`,
        { signal: AbortSignal.timeout(9000) }
      ).catch(() => null);
      const gData = gRes ? await gRes.json().catch(() => ({})) : {};
      if (gRes?.ok && Array.isArray(gData?.data)) {
        rawMedia = gData.data;
      }
    }
  }

  const media = rawMedia.map((item: any) => ({
    id: String(item.id || ''),
    caption: String(item.caption || ''),
    mediaType: String(item.media_type || 'IMAGE'),
    permalink: String(item.permalink || ''),
    timestamp: String(item.timestamp || ''),
    likeCount: Number(item.like_count || 0),
    commentsCount: Number(item.comments_count || 0),
    comments: (Array.isArray(item.comments?.data) ? item.comments.data : []).map(
      (c: any) => ({
        id: String(c.id || ''),
        text: String(c.text || ''),
        username: c.username
          ? `@${String(c.username).replace(/^@/, '')}`
          : '@instagram_user',
        timestamp: String(c.timestamp || ''),
      })
    ),
  }));

  return { ok: true, media };
}

export async function sendInstagramDmViaNangoProxy(
  tenantId: string,
  params: { recipientId: string; message: string }
): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  const igConn = getTenantNangoInstagramConnection(tenantId);
  if (igConn) {
    const res = await nangoProxyFirstOk(
      igConn,
      ['/proxy/me/messages', '/proxy/v21.0/me/messages'],
      {
        method: 'POST',
        body: {
          recipient: { id: params.recipientId },
          messaging_type: 'RESPONSE',
          message: { text: params.message },
        },
      }
    );
    if (res.ok) {
      return {
        ok: true,
        messageId: String(res.data?.message_id || `ig_nango_${Date.now()}`),
      };
    }
  }

  const pageInfo = await resolveFacebookPageViaNangoProxy(tenantId);
  if (pageInfo.ok && pageInfo.pageId && pageInfo.pageAccessToken) {
    const gRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(
        pageInfo.pageId
      )}/messages?access_token=${encodeURIComponent(pageInfo.pageAccessToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: { id: params.recipientId },
          messaging_type: 'RESPONSE',
          message: { text: params.message },
        }),
        signal: AbortSignal.timeout(9000),
      }
    );
    const gData = await gRes.json().catch(() => ({}));
    if (gRes.ok && !gData?.error) {
      return { ok: true, messageId: String(gData.message_id || `ig_fb_${Date.now()}`) };
    }
    return { ok: false, error: gData?.error?.message || 'Could not send Instagram DM.' };
  }

  return { ok: false, error: 'Could not send Instagram DM via Nango.' };
}

export async function replyInstagramCommentViaNangoProxy(
  tenantId: string,
  params: { commentId: string; message: string }
): Promise<{ ok: boolean; replyId?: string; error?: string }> {
  const igConn = getTenantNangoInstagramConnection(tenantId);
  if (igConn) {
    const res = await nangoProxyFirstOk(
      igConn,
      [
        `/proxy/${encodeURIComponent(params.commentId)}/replies`,
        `/proxy/v21.0/${encodeURIComponent(params.commentId)}/replies`,
      ],
      { method: 'POST', body: { message: params.message } }
    );
    if (res.ok) {
      return {
        ok: true,
        replyId: String(res.data?.id || `ig_reply_${Date.now()}`),
      };
    }
  }
  const pageInfo = await resolveFacebookPageViaNangoProxy(tenantId);
  if (pageInfo.ok && pageInfo.pageAccessToken) {
    const gRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(
        params.commentId
      )}/replies?access_token=${encodeURIComponent(pageInfo.pageAccessToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: params.message }),
        signal: AbortSignal.timeout(9000),
      }
    );
    const gData = await gRes.json().catch(() => ({}));
    if (gRes.ok && !gData?.error) {
      return { ok: true, replyId: String(gData.id || `ig_reply_${Date.now()}`) };
    }
    return { ok: false, error: gData?.error?.message || 'Could not post comment reply.' };
  }
  return { ok: false, error: 'Could not reply to Instagram comment via Nango.' };
}

export async function fetchFacebookConversationsViaNangoProxy(
  tenantId: string
): Promise<{ ok: boolean; pageName?: string; pageId?: string; conversations: any[]; error?: string }> {
  const page = await resolveFacebookPageViaNangoProxy(tenantId);
  if (!page.ok || !page.pageId || !page.pageAccessToken) {
    return { ok: false, conversations: [], error: page.error || 'Facebook Page unavailable.' };
  }
  const gRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(
      page.pageId
    )}/conversations?platform=messenger&fields=id,updated_time,participants,messages.limit(20){id,message,from,created_time}&limit=25&access_token=${encodeURIComponent(
      page.pageAccessToken
    )}`,
    { signal: AbortSignal.timeout(9000) }
  );
  const data = await gRes.json().catch(() => ({}));
  if (!gRes.ok || data?.error) {
    return {
      ok: false,
      pageName: page.pageName,
      pageId: page.pageId,
      conversations: [],
      error: data?.error?.message || 'Could not load Facebook Messenger inbox.',
    };
  }
  const rawConversations = Array.isArray(data?.data) ? data.data : [];
  const conversations = rawConversations.map((conv: any) => {
    const participants = Array.isArray(conv?.participants?.data)
      ? conv.participants.data
      : [];
    const other =
      participants.find((p: any) => String(p.id) !== page.pageId) ||
      participants[0] ||
      {};
    const messages = (Array.isArray(conv?.messages?.data) ? conv.messages.data : [])
      .map((m: any) => ({
        id: String(m.id || ''),
        text: String(m.message || ''),
        fromName: String(m.from?.name || 'Messenger User'),
        fromId: String(m.from?.id || ''),
        isFromMe: String(m.from?.id || '') === page.pageId,
        createdTime: String(m.created_time || ''),
      }))
      .sort((a: any, b: any) => {
        const ta = new Date(a.createdTime || 0).getTime() || 0;
        const tb = new Date(b.createdTime || 0).getTime() || 0;
        return tb - ta;
      });
    const latest = messages[0];
    return {
      conversationId: String(conv.id || ''),
      participantId: String(other.id || ''),
      participantName: String(other.name || 'Facebook Buyer'),
      updatedTime: String(conv.updated_time || latest?.createdTime || ''),
      latestMessage: latest?.text || '(No text content)',
      messages,
    };
  });

  return { ok: true, pageName: page.pageName, pageId: page.pageId, conversations };
}

export async function fetchFacebookPostsViaNangoProxy(
  tenantId: string
): Promise<{ ok: boolean; pageName?: string; posts: any[]; error?: string }> {
  const page = await resolveFacebookPageViaNangoProxy(tenantId);
  if (!page.ok || !page.pageId || !page.pageAccessToken) {
    return { ok: false, posts: [], error: page.error || 'Facebook Page unavailable.' };
  }
  const gRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(
      page.pageId
    )}/posts?fields=id,message,permalink_url,created_time,comments.limit(15){id,message,from,created_time}&limit=15&access_token=${encodeURIComponent(
      page.pageAccessToken
    )}`,
    { signal: AbortSignal.timeout(9000) }
  );
  const data = await gRes.json().catch(() => ({}));
  if (!gRes.ok || data?.error) {
    return {
      ok: false,
      pageName: page.pageName,
      posts: [],
      error: data?.error?.message || 'Could not load Facebook Page posts.',
    };
  }
  const posts = (Array.isArray(data?.data) ? data.data : []).map((p: any) => ({
    id: String(p.id || ''),
    message: String(p.message || '(Listing post / photo)'),
    permalink: String(p.permalink_url || ''),
    createdTime: String(p.created_time || ''),
    comments: (Array.isArray(p?.comments?.data) ? p.comments.data : []).map((c: any) => ({
      id: String(c.id || ''),
      text: String(c.message || ''),
      fromName: String(c.from?.name || 'Facebook User'),
      fromId: String(c.from?.id || ''),
      isFromMe: String(c.from?.id || '') === page.pageId,
      createdTime: String(c.created_time || ''),
    })),
  }));
  return { ok: true, pageName: page.pageName, posts };
}

export async function fetchFacebookLeadAdsViaNangoProxy(
  tenantId: string
): Promise<{ ok: boolean; pageName?: string; forms: any[]; error?: string }> {
  const page = await resolveFacebookPageViaNangoProxy(tenantId);
  if (!page.ok || !page.pageId || !page.pageAccessToken) {
    return { ok: false, forms: [], error: page.error || 'Facebook Page unavailable.' };
  }
  const gRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(
      page.pageId
    )}/leadgen_forms?fields=id,name,status,leads_count,leads.limit(20){id,created_time,field_data}&limit=12&access_token=${encodeURIComponent(
      page.pageAccessToken
    )}`,
    { signal: AbortSignal.timeout(9000) }
  );
  const data = await gRes.json().catch(() => ({}));
  if (!gRes.ok || data?.error) {
    return { ok: false, pageName: page.pageName, forms: [], error: data?.error?.message };
  }
  const forms = (Array.isArray(data?.data) ? data.data : []).map((f: any) => ({
    id: String(f.id || ''),
    name: String(f.name || 'Lead Form'),
    status: String(f.status || 'ACTIVE'),
    leadsCount: Number(f.leads_count || 0),
    leads: (Array.isArray(f?.leads?.data) ? f.leads.data : []).map((ld: any) => {
      const fields: Record<string, string> = {};
      for (const item of Array.isArray(ld?.field_data) ? ld.field_data : []) {
        const key = String(item?.name || '').toLowerCase();
        const val = Array.isArray(item?.values) ? String(item.values[0] || '') : '';
        if (key && val) fields[key] = val;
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
  return { ok: true, pageName: page.pageName, forms };
}

export async function sendFacebookMessengerViaNangoProxy(
  tenantId: string,
  params: { recipientId: string; message: string }
): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  const page = await resolveFacebookPageViaNangoProxy(tenantId);
  if (!page.ok || !page.pageId || !page.pageAccessToken) {
    return { ok: false, error: page.error || 'Connect your Facebook Page first.' };
  }
  const gRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(
      page.pageId
    )}/messages?access_token=${encodeURIComponent(page.pageAccessToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient: { id: params.recipientId },
        messaging_type: 'RESPONSE',
        message: { text: params.message },
      }),
      signal: AbortSignal.timeout(9000),
    }
  );
  const data = await gRes.json().catch(() => ({}));
  if (!gRes.ok || data?.error) {
    return { ok: false, error: data?.error?.message || 'Could not send Messenger reply.' };
  }
  return { ok: true, messageId: String(data.message_id || `fb_msg_${Date.now()}`) };
}

export async function replyFacebookCommentViaNangoProxy(
  tenantId: string,
  params: { commentId: string; message: string }
): Promise<{ ok: boolean; replyId?: string; error?: string }> {
  const page = await resolveFacebookPageViaNangoProxy(tenantId);
  if (!page.ok || !page.pageAccessToken) {
    return { ok: false, error: page.error || 'Connect your Facebook Page first.' };
  }
  const gRes = await fetch(
    `https://graph.facebook.com/v21.0/${encodeURIComponent(
      params.commentId
    )}/comments?access_token=${encodeURIComponent(page.pageAccessToken)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: params.message }),
      signal: AbortSignal.timeout(9000),
    }
  );
  const data = await gRes.json().catch(() => ({}));
  if (!gRes.ok || data?.error) {
    return { ok: false, error: data?.error?.message || 'Could not reply to comment.' };
  }
  return { ok: true, replyId: String(data.id || `fb_cmt_${Date.now()}`) };
}

export async function fetchCalendarBookingsViaNangoProxy(
  tenantId: string
): Promise<
  Array<{
    id: string;
    source: 'Google Calendar' | 'Calendly';
    title: string;
    clientName: string;
    clientEmail: string;
    startTime: string;
    meetingLink?: string;
    notes?: string;
  }>
> {
  if (!getNangoSecretKey()) return [];
  const list = getTenantNangoConnections(tenantId);
  const out: Array<{
    id: string;
    source: 'Google Calendar' | 'Calendly';
    title: string;
    clientName: string;
    clientEmail: string;
    startTime: string;
    meetingLink?: string;
    notes?: string;
  }> = [];

  const gcalConn = list.find((c) => {
    const k = `${c.providerConfigKey} ${c.provider}`.toLowerCase();
    return k.includes('calendar') && !k.includes('calendly');
  });

  if (gcalConn) {
    try {
      const timeMin = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const resp = await nangoApiFetch(
        `/proxy/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(
          timeMin
        )}&maxResults=15&singleEvents=true&orderBy=startTime`,
        {
          headers: {
            'Connection-Id': gcalConn.connectionId,
            'Provider-Config-Key': gcalConn.providerConfigKey,
          },
          timeoutMs: 9000,
        }
      );
      if (resp.ok && Array.isArray(resp.data?.items)) {
        const ownEmail = String(gcalConn.email || '').toLowerCase();
        for (const ev of resp.data.items) {
          const attendees = Array.isArray(ev.attendees) ? ev.attendees : [];
          const external =
            attendees.find(
              (a: any) =>
                a?.email &&
                !a.self &&
                (!ownEmail || String(a.email).toLowerCase() !== ownEmail)
            ) || attendees[0];
          const clientEmail = String(external?.email || ev.creator?.email || '').trim();
          const clientName = String(
            external?.displayName ||
              (clientEmail ? clientEmail.split('@')[0] : ev.summary || 'Calendar Guest')
          ).trim();
          out.push({
            id: `gcal_${ev.id}`,
            source: 'Google Calendar',
            title: String(ev.summary || 'Property Showing'),
            clientName,
            clientEmail,
            startTime: String(ev.start?.dateTime || ev.start?.date || ''),
            meetingLink: String(ev.hangoutLink || ev.htmlLink || ''),
            notes: String(ev.description || '').slice(0, 180),
          });
        }
      }
    } catch {
      // ignore transient gcal error
    }
  }

  const calendlyConn = list.find((c) =>
    `${c.providerConfigKey} ${c.provider}`.toLowerCase().includes('calendly')
  );
  if (calendlyConn) {
    try {
      const proxyHeaders = {
        'Connection-Id': calendlyConn.connectionId,
        'Provider-Config-Key': calendlyConn.providerConfigKey,
      };
      const userRes = await nangoApiFetch('/proxy/users/me', {
        headers: proxyHeaders,
        timeoutMs: 8000,
      });
      const userUri = String(userRes.data?.resource?.uri || '').trim();
      if (userRes.ok && userUri) {
        const evRes = await nangoApiFetch(
          `/proxy/scheduled_events?user=${encodeURIComponent(
            userUri
          )}&status=active&sort=start_time:asc&count=12`,
          { headers: proxyHeaders, timeoutMs: 9000 }
        );
        const evItems = Array.isArray(evRes.data?.collection)
          ? evRes.data.collection
          : [];
        for (const ev of evItems.slice(0, 8)) {
          const evUuid = String(ev.uri || '').split('/').pop() || '';
          let clientName = 'Calendly Invitee';
          let clientEmail = '';
          if (evUuid) {
            const invRes = await nangoApiFetch(
              `/proxy/scheduled_events/${encodeURIComponent(evUuid)}/invitees`,
              { headers: proxyHeaders, timeoutMs: 6000 }
            ).catch(() => null);
            const firstInv = Array.isArray(invRes?.data?.collection)
              ? invRes.data.collection[0]
              : null;
            if (firstInv) {
              clientName = String(firstInv.name || clientName).trim();
              clientEmail = String(firstInv.email || '').trim();
            }
          }
          out.push({
            id: `calendly_${evUuid || ev.start_time}`,
            source: 'Calendly',
            title: String(ev.name || 'Scheduled Showing'),
            clientName,
            clientEmail,
            startTime: String(ev.start_time || ''),
            meetingLink: String(ev.location?.join_url || ''),
          });
        }
      }
    } catch {
      // ignore transient calendly error
    }
  }

  return out;
}

async function listNangoConnectionsForEndUser(
  endUserId: string
): Promise<any[]> {
  const cleanId = sanitizeTenantId(endUserId);
  const taggedRes = await nangoApiFetch(
    `/connections?tags%5Bend_user_id%5D=${encodeURIComponent(cleanId)}`,
    { timeoutMs: 5000 }
  );
  const taggedList: any[] = Array.isArray(taggedRes.data?.connections)
    ? taggedRes.data.connections
    : [];
  if (taggedList.length > 0) {
    return taggedList;
  }

  // Fallback: inspect unfiltered /connections and match tags or legacy end_user.id
  const allRes = await nangoApiFetch('/connections', { timeoutMs: 5000 });
  const allList: any[] = Array.isArray(allRes.data?.connections)
    ? allRes.data.connections
    : [];
  return allList.filter((item) => {
    const tagId = String(item?.tags?.end_user_id || '').trim().toLowerCase();
    const legacyId = String(item?.end_user?.id || '').trim().toLowerCase();
    return tagId === cleanId.toLowerCase() || legacyId === cleanId.toLowerCase();
  });
}

async function findMatchingChallengeConnection(
  challenge: NangoChallengeRecord
): Promise<any | null> {
  const candidates = await listNangoConnectionsForEndUser(challenge.endUserId);
  const isMatchingChallengeProvider = (itemKey: string, expectedKey?: string) => {
    if (!expectedKey) return true;
    const a = itemKey.toLowerCase();
    const b = expectedKey.toLowerCase();
    return a === b || getNangoProviderFamily(a) === getNangoProviderFamily(b);
  };

  const filterAndSort = (list: any[]) =>
    list
      .filter((item) => {
        if (
          challenge.providerConfigKey &&
          !isMatchingChallengeProvider(
            String(item.provider_config_key || ''),
            challenge.providerConfigKey
          )
        ) {
          return false;
        }
        const createdMs = item.created_at
          ? new Date(item.created_at).getTime()
          : 0;
        return !createdMs || createdMs >= challenge.createdAt - 30000;
      })
      .sort((a, b) => {
        const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
        const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
        return tb - ta;
      });

  const direct = filterAndSort(candidates);
  if (direct.length > 0) return direct[0];

  // Fallback if Nango omitted echo tags on a newly created connection during this challenge
  const allRes = await nangoApiFetch('/connections', { timeoutMs: 5000 });
  const allList: any[] = Array.isArray(allRes.data?.connections)
    ? allRes.data.connections
    : [];
  const windowMatches = allList
    .filter((item) => {
      if (
        challenge.providerConfigKey &&
        !isMatchingChallengeProvider(
          String(item.provider_config_key || ''),
          challenge.providerConfigKey
        )
      ) {
        return false;
      }
      const createdMs = item.created_at
        ? new Date(item.created_at).getTime()
        : 0;
      return createdMs >= challenge.createdAt - 15000;
    })
    .sort((a, b) => {
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      return tb - ta;
    });

  return windowMatches[0] || null;
}

export function registerNangoRoutes(
  app: Express,
  deps: NangoRouterDependencies
): void {
  // -------------------------------------------------------------------------
  // 1. Unified Popup Callback Route (/auth/callback and /auth/callback/)
  //    Always returns HTML with postMessage (never 502/503/504)
  // -------------------------------------------------------------------------
  const handleOAuthCallback = (req: Request, res: Response) => {
    try {
      const errorCode = String(req.query.error || '').trim();
      const errorDesc = String(
        req.query.error_description || req.query.error_message || ''
      ).trim();

      if (errorCode) {
        return res.status(400).send(
          renderOAuthCallbackHtml({
            ok: false,
            type: 'OAUTH_AUTH_ERROR',
            title: '3rd-Party Authorization Cancelled',
            message:
              errorDesc ||
              errorCode ||
              'The provider declined or cancelled authorization.',
            payload: { error: errorDesc || errorCode },
          })
        );
      }

      const connectionId = String(
        req.query.connection_id || req.query.connectionId || ''
      ).trim();
      const providerConfigKey = String(
        req.query.provider_config_key || req.query.providerConfigKey || ''
      ).trim();
      const challengeId = String(
        req.query.challenge || req.query.challengeId || ''
      ).trim();

      return res.status(200).send(
        renderOAuthCallbackHtml({
          ok: true,
          type: 'OAUTH_AUTH_SUCCESS',
          title: 'Account Connected',
          message:
            'Your 3rd-party account has been verified. Returning you to your workspace...',
          payload: {
            provider: 'nango',
            connectionId: connectionId || undefined,
            providerConfigKey: providerConfigKey || undefined,
            challengeId: challengeId || undefined,
          },
        })
      );
    } catch (err: any) {
      return res.status(500).send(
        renderOAuthCallbackHtml({
          ok: false,
          type: 'OAUTH_AUTH_ERROR',
          title: 'Callback Error',
          message: err?.message || 'Unexpected OAuth callback error.',
          payload: { error: err?.message || 'Callback processing error' },
        })
      );
    }
  };

  app.get('/auth/callback', handleOAuthCallback);
  app.get('/auth/callback/', handleOAuthCallback);

  // -------------------------------------------------------------------------
  // 2. Public/Workspace Nango Config Discovery (Never exposes secrets)
  // -------------------------------------------------------------------------
  app.get('/api/nango/config', async (req: Request, res: Response) => {
    const appUrl = getResolvedAppUrl(req);
    const secretKey = getNangoSecretKey();
    const host = getNangoHost();
    const adminVault = loadTenantVault('admin_default');
    const savedConfig = adminVault.configs?.nango || {};

    let liveIntegrations: Array<{ unique_key: string; provider: string }> = [];
    if (secretKey) {
      try {
        const resp = await nangoApiFetch('/integrations', { timeoutMs: 4500 });
        if (resp.ok && Array.isArray(resp.data?.data)) {
          liveIntegrations = resp.data.data.map((item: any) => ({
            unique_key: String(item.unique_key || ''),
            provider: String(item.provider || item.unique_key || ''),
          }));
        }
        const managedPresentCount = NANGO_MANAGED_DEFAULT_APPS.filter((slug) =>
          liveIntegrations.some(
            (i) => i.unique_key.toLowerCase() === slug || i.provider.toLowerCase() === slug
          )
        ).length;
        if (managedPresentCount < NANGO_MANAGED_DEFAULT_APPS.length) {
          liveIntegrations = await ensureDefaultManagedIntegrations(false);
        }
      } catch {
        // Return static configured status even if Nango integrations lookup fails transiently
      }
    }

    return res.json({
      ok: true,
      configured: Boolean(secretKey),
      secretSource: process.env['NANGO_SECRET_KEY']
        ? 'env'
        : secretKey
        ? 'vault'
        : 'none',
      host,
      callbackUrl: `${appUrl}/auth/callback`,
      webhookUrl: `${appUrl}/api/nango/webhook`,
      authIntegrationKey: String(savedConfig.authIntegrationKey || ''),
      liveIntegrations,
    });
  });

  // -------------------------------------------------------------------------
  // 2B. Nango API Catalog Search & One-Click Enable (Quickstart Step 2)
  // -------------------------------------------------------------------------
  app.get('/api/nango/catalog', async (req: Request, res: Response) => {
    try {
      const q = String(req.query.search || '').trim();
      const resp = await nangoApiFetch(
        `/catalog${q ? `?search=${encodeURIComponent(q)}` : ''}`,
        { timeoutMs: 8000 }
      );
      if (!resp.ok) {
        return res.status(resp.status || 400).json({
          ok: false,
          error:
            resp.data?.error?.message ||
            'Could not search Nango API catalog.',
        });
      }
      const rawItems: any[] = Array.isArray(resp.data?.data)
        ? resp.data.data
        : Array.isArray(resp.data)
        ? resp.data
        : [];
      const items = rawItems.slice(0, 24).map((item: any) => ({
        name: String(item.name || ''),
        displayName: String(item.display_name || item.name || ''),
        authMode: String(item.auth_mode || ''),
        setupType: String(item.setup?.type || 'unknown'),
        setupGuideUrl: String(item.setup_guide_url || item.docs || ''),
        toolCount: Number(item.function_counts?.tool || 0),
      }));
      return res.json({ ok: true, items });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Failed to query Nango catalog.',
      });
    }
  });

  app.post(
    '/api/nango/integrations/enable',
    async (req: Request, res: Response) => {
      const appUrl = getResolvedAppUrl(req);
      if (!isAllowedRequestOrigin(req, appUrl)) {
        return res
          .status(403)
          .json({ ok: false, error: 'Cross-origin request rejected.' });
      }

      const providerSlug = String(req.body?.provider || '')
        .trim()
        .toLowerCase();
      if (!providerSlug) {
        return res
          .status(400)
          .json({ ok: false, error: 'Provider slug is required.' });
      }

      try {
        const result = await ensureNangoIntegrationEnabled(providerSlug);
        if (!result.ok) {
          return res.status(400).json(result);
        }
        return res.json(result);
      } catch (err: any) {
        return res.status(500).json({
          ok: false,
          error: err?.message || 'Failed to enable integration in Nango.',
        });
      }
    }
  );

  app.post(
    '/api/nango/integrations/enable-all-managed',
    async (req: Request, res: Response) => {
      const appUrl = getResolvedAppUrl(req);
      if (!isAllowedRequestOrigin(req, appUrl)) {
        return res
          .status(403)
          .json({ ok: false, error: 'Cross-origin request rejected.' });
      }
      if (!getNangoSecretKey()) {
        return res.status(400).json({
          ok: false,
          error: 'App connection service is not configured on the server.',
        });
      }
      try {
        const integrations = await ensureDefaultManagedIntegrations(true);
        return res.json({ ok: true, liveIntegrations: integrations });
      } catch (err: any) {
        return res.status(500).json({
          ok: false,
          error:
            err?.message || 'Could not auto-enable Nango managed integrations.',
        });
      }
    }
  );

  // -------------------------------------------------------------------------
  // 2C. Nango Agent MCP Session Status & Refresh (Quickstart Steps 3 & 4)
  // -------------------------------------------------------------------------
  app.get('/api/nango/agent-session', async (req: Request, res: Response) => {
    const secretKey = getNangoSecretKey();
    if (!secretKey) {
      return res.json({ ok: true, configured: false, mcpTools: [] });
    }
    const tenant = resolveRequestTenant(req);
    const force = String(req.query.refresh || '') === '1';
    try {
      const ctx = await getOrCreateNangoMcpContext(tenant.tenantId, force);
      return res.json({
        ok: true,
        configured: true,
        sessionId: ctx.session.sessionId,
        mcpUrl: ctx.session.mcpUrl,
        expiresAt: ctx.session.expiresAt,
        toolset: ctx.session.toolset,
        mcpToolsCount: ctx.tools.length,
        mcpTools: ctx.tools.map((t) => ({
          name: t.name,
          description: t.description,
        })),
      });
    } catch (err: any) {
      return res.json({
        ok: false,
        configured: true,
        error: err?.message || 'Could not create Nango Agent Session.',
        mcpTools: [],
      });
    }
  });

  // -------------------------------------------------------------------------
  // 3. Create Nango Connect Session (for 1-Click Login OR Channel Connection)
  // -------------------------------------------------------------------------
  app.post('/api/nango/connect-session', async (req: Request, res: Response) => {
    try {
      const secretKey = getNangoSecretKey();
      if (!secretKey) {
        return res.status(400).json({
          ok: false,
          code: 'NANGO_NOT_CONFIGURED',
          error:
            'App login service is currently unavailable. Please contact your workspace administrator.',
        });
      }

      const purpose: 'login' | 'channel' =
        req.body?.purpose === 'login' ? 'login' : 'channel';
      let providerConfigKey = String(
        req.body?.providerConfigKey || ''
      ).trim();

      // Fetch live configured integrations from Nango
      let liveIntegrations: Array<{ unique_key: string; provider: string }> = [];
      try {
        const listResp = await nangoApiFetch('/integrations', {
          timeoutMs: 4000,
        });
        if (listResp.ok && Array.isArray(listResp.data?.data)) {
          liveIntegrations = listResp.data.data.map((item: any) => ({
            unique_key: String(item.unique_key || ''),
            provider: String(item.provider || item.unique_key || ''),
          }));
        }
      } catch {
        // continue gracefully
      }

      if (providerConfigKey) {
        const canonicalKey = canonicalizeNangoSlug(providerConfigKey);
        const exact = findLiveIntegrationForSlug(
          liveIntegrations,
          providerConfigKey
        );
        if (exact) {
          providerConfigKey = exact.unique_key;
        } else {
          // Auto-provision Nango-managed / zero-setup integrations on the fly!
          const ensured = await ensureNangoIntegrationEnabled(
            canonicalKey,
            liveIntegrations
          );
          if (ensured.ok && ensured.integration?.unique_key) {
            providerConfigKey = ensured.integration.unique_key;
          } else {
            return res.status(400).json({
              ok: false,
              setupRequired: Boolean(ensured.setupRequired),
              setupGuideUrl: ensured.setupGuideUrl,
              error:
                ensured.error ||
                `Could not start ${providerConfigKey} login right now. Please ask your workspace administrator to enable it.`,
            });
          }
        }
      }

      let allowedIntegrations = Array.isArray(req.body?.allowedIntegrations)
        ? req.body.allowedIntegrations
            .map((s: unknown) => String(s || '').trim())
            .filter(Boolean)
        : providerConfigKey
        ? [providerConfigKey]
        : undefined;

      // For 1-click user SSO login with no single provider specified, auto-provision and offer working zero-setup providers
      if (purpose === 'login' && (!allowedIntegrations || allowedIntegrations.length === 0)) {
        const adminVault = loadTenantVault('admin_default');
        const configuredAuthKey = String(
          adminVault.configs?.nango?.authIntegrationKey || ''
        ).trim();
        if (configuredAuthKey) {
          const ensuredAuth = await ensureNangoIntegrationEnabled(
            configuredAuthKey,
            liveIntegrations
          );
          if (ensuredAuth.ok && ensuredAuth.integration?.unique_key) {
            allowedIntegrations = [ensuredAuth.integration.unique_key];
          }
        }
        if (!allowedIntegrations || allowedIntegrations.length === 0) {
          await Promise.allSettled(
            NANGO_LOGIN_SSO_PROVIDERS.map((p) =>
              ensureNangoIntegrationEnabled(p, liveIntegrations)
            )
          );
          allowedIntegrations = [...NANGO_LOGIN_SSO_PROVIDERS];
        }
      }

      const tenant = resolveRequestTenant(req);
      const challengeId = `nc_${crypto.randomBytes(14).toString('hex')}`;
      const nonce = crypto.randomBytes(16).toString('hex');
      const expiresAt = Date.now() + 15 * 60 * 1000;

      const endUserId =
        purpose === 'login'
          ? `login_${challengeId}`
          : sanitizeTenantId(tenant.tenantId);

      const cleanClientEmail = String(tenant.clientEmail || '').trim();
      const hasValidClientEmail =
        /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(cleanClientEmail);

      const sessionBody: Record<string, unknown> = {
        tags: {
          end_user_id: endUserId,
          ...(purpose === 'channel' && hasValidClientEmail
            ? { end_user_email: cleanClientEmail }
            : {}),
          ...(purpose === 'channel'
            ? { organization_id: sanitizeTenantId(tenant.tenantId) }
            : {}),
        },
      };

      if (allowedIntegrations && allowedIntegrations.length > 0) {
        sessionBody.allowed_integrations = allowedIntegrations;
      }

      const nangoRes = await nangoApiFetch('/connect/sessions', {
        method: 'POST',
        body: sessionBody,
      });

      const sessionData = nangoRes.data?.data || nangoRes.data;
      if (!nangoRes.ok || !sessionData?.connect_link || !sessionData?.token) {
        const firstErr = Array.isArray(nangoRes.data?.errors)
          ? nangoRes.data.errors[0]?.message ||
            nangoRes.data.errors[0]?.info ||
            JSON.stringify(nangoRes.data.errors[0])
          : '';
        const errStr =
          typeof nangoRes.data?.error === 'string'
            ? nangoRes.data.error
            : '';
        const msg =
          nangoRes.data?.error?.message ||
          firstErr ||
          errStr ||
          nangoRes.data?.message ||
          `Could not start connection session (HTTP ${nangoRes.status}). Please try again.`;
        return res.status(400).json({ ok: false, error: msg });
      }

      const challenge: NangoChallengeRecord = {
        challengeId,
        nonce,
        purpose,
        tenantId: purpose === 'login' ? '' : tenant.tenantId,
        endUserId,
        providerConfigKey: providerConfigKey || undefined,
        nangoSessionToken: String(sessionData.token),
        connectLink: String(sessionData.connect_link),
        createdAt: Date.now(),
        expiresAt,
      };
      getChallengeStore().set(challengeId, challenge);

      const signedNonce = signHmacPayload(
        {
          challengeId,
          nonce,
          purpose,
          tenantId: challenge.tenantId,
          exp: expiresAt,
        },
        'nango-nonce'
      );
      setCrossSiteCookie(res, NANGO_NONCE_COOKIE, signedNonce, 15 * 60 * 1000);

      return res.json({
        ok: true,
        challengeId,
        challengeToken: signedNonce,
        connectLink: challenge.connectLink,
        sessionToken: challenge.nangoSessionToken,
        expiresAt: sessionData.expires_at || new Date(expiresAt).toISOString(),
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Failed to create Nango Connect Session.',
      });
    }
  });

  // -------------------------------------------------------------------------
  // 3B. Live Poll Challenge Status While Nango Connect Popup Is Open
  // -------------------------------------------------------------------------
  app.get('/api/nango/challenge-status', async (req: Request, res: Response) => {
    try {
      const requestedId = String(req.query.challengeId || '').trim();
      const rawToken =
        getRequestCookie(req, NANGO_NONCE_COOKIE) ||
        String(
          req.headers['x-nango-challenge'] ||
            req.query.challengeToken ||
            ''
        ).trim();
      const verified = verifyHmacPayload<{
        challengeId: string;
        nonce: string;
        exp: number;
      }>(rawToken, 'nango-nonce');

      if (!verified || (requestedId && requestedId !== verified.challengeId)) {
        return res.json({ ok: true, connected: false });
      }
      const challenge = getChallengeStore().get(verified.challengeId);
      if (!challenge || challenge.nonce !== verified.nonce) {
        return res.json({ ok: true, connected: false });
      }

      const match = await findMatchingChallengeConnection(challenge);
      if (match) {
        return res.json({
          ok: true,
          connected: true,
          connectionId: String(match.connection_id || ''),
          providerConfigKey: String(match.provider_config_key || ''),
        });
      }
      return res.json({ ok: true, connected: false });
    } catch {
      return res.json({ ok: true, connected: false });
    }
  });

  // -------------------------------------------------------------------------
  // 4. Complete Nango Flow After Popup Returns / Closes
  //    Validates browser-bound nonce (cookie OR HMAC token) + queries Nango
  // -------------------------------------------------------------------------
  app.post('/api/nango/complete', async (req: Request, res: Response) => {
    const appUrl = getResolvedAppUrl(req);
    if (!isAllowedRequestOrigin(req, appUrl)) {
      return res
        .status(403)
        .json({ ok: false, error: 'Cross-origin request rejected.' });
    }

    try {
      const requestedChallengeId = String(req.body?.challengeId || '').trim();
      const rawNonceToken =
        getRequestCookie(req, NANGO_NONCE_COOKIE) ||
        String(
          req.headers['x-nango-challenge'] || req.body?.challengeToken || ''
        ).trim();
      const verifiedCookie = verifyHmacPayload<{
        challengeId: string;
        nonce: string;
        purpose: 'login' | 'channel';
        tenantId: string;
        exp: number;
      }>(rawNonceToken, 'nango-nonce');

      if (!verifiedCookie) {
        return res.status(401).json({
          ok: false,
          error:
            'Your Nango authorization session expired. Please try clicking Connect again.',
        });
      }

      if (
        requestedChallengeId &&
        requestedChallengeId !== verifiedCookie.challengeId
      ) {
        return res.status(403).json({
          ok: false,
          error: 'Authorization state mismatch.',
        });
      }

      const challenge = getChallengeStore().get(verifiedCookie.challengeId);
      if (!challenge || challenge.nonce !== verifiedCookie.nonce) {
        return res.status(401).json({
          ok: false,
          error: 'Pending authorization challenge not found or expired.',
        });
      }

      // Inspect Nango for connection matching this end_user or passed IDs
      let connectionId = String(req.body?.connectionId || '').trim();
      let providerConfigKey = String(
        req.body?.providerConfigKey || challenge.providerConfigKey || ''
      ).trim();

      let matchedConnSummary: any = null;
      if (!connectionId || !providerConfigKey) {
        matchedConnSummary = await findMatchingChallengeConnection(challenge);
        if (matchedConnSummary) {
          connectionId = String(matchedConnSummary.connection_id || '');
          providerConfigKey = String(
            matchedConnSummary.provider_config_key || providerConfigKey || ''
          );
        }
      }

      if (!connectionId || !providerConfigKey) {
        return res.status(400).json({
          ok: false,
          pending: true,
          error:
            'No completed Nango connection was found yet. Finish authorizing inside the popup window and try again.',
        });
      }

      // Fetch full connection object (stays strictly server-side!)
      const connRes = await nangoApiFetch(
        `/connection/${encodeURIComponent(
          connectionId
        )}?provider_config_key=${encodeURIComponent(providerConfigKey)}`
      );
      if (!connRes.ok || !connRes.data) {
        return res.status(400).json({
          ok: false,
          error:
            connRes.data?.error?.message ||
            'Could not verify connection details with Nango.',
        });
      }

      const connection = connRes.data;
      const profile = await extractNangoUserProfile(
        connection,
        providerConfigKey,
        connectionId
      );

      // Consume challenge & clear nonce cookie
      getChallengeStore().delete(challenge.challengeId);
      clearCrossSiteCookie(res, NANGO_NONCE_COOKIE);

      // -----------------------------------------------------------------------
      // BRANCH A: 3rd-Party User Sign-In via Nango
      // -----------------------------------------------------------------------
      if (challenge.purpose === 'login') {
        const cleanEmail =
          profile.email ||
          (profile.handle && profile.handle.includes('@')
            ? profile.handle.toLowerCase()
            : `${sanitizeTenantId(providerConfigKey)}_${sanitizeTenantId(
                connectionId
              ).slice(0, 12)}@oauth.nango.local`);

        const portalState = deps.loadB2BPortalState();
        const adminEmail = String(
          portalState.settings.notificationEmail || 'khushi4762@gmail.com'
        )
          .trim()
          .toLowerCase();

        if (cleanEmail === adminEmail) {
          const adminSession = {
            tenantId: 'admin_default',
            role: 'ADMIN' as const,
            agencyName: `${portalState.settings.brandName || 'Estate Flow Ai'} (Admin)`,
            clientName: profile.name || 'Brokerage Owner',
            clientEmail: cleanEmail,
            licenseKey: portalState.masterAdminKey,
            planTier: 'Enterprise',
            issuedAt: Date.now(),
          };
          const signedToken = signTenantSession(adminSession);
          setTenantSessionCookie(res, signedToken);
          return res.json({
            ok: true,
            role: 'ADMIN',
            token: signedToken,
            session: adminSession,
            provider: profile.provider,
          });
        }

        const existingAcct = loadTenantAccounts().find(
          (a) => a.email && a.email.toLowerCase() === cleanEmail
        );
        const matchingLicense = portalState.licenses.find(
          (l) =>
            l.clientEmail && l.clientEmail.toLowerCase() === cleanEmail
        );

        if (matchingLicense && matchingLicense.status !== 'ACTIVE') {
          return res.status(403).json({
            ok: false,
            error:
              'Your agency license is currently suspended. Contact your administrator.',
          });
        }

        const oauthLicenseKey =
          existingAcct?.licenseKey ||
          matchingLicense?.licenseKey ||
          `NANGO-${crypto
            .createHash('sha256')
            .update(cleanEmail)
            .digest('hex')
            .slice(0, 10)
            .toUpperCase()}`;

        const role: 'ADMIN' | 'CLIENT' =
          existingAcct?.role === 'ADMIN' ? 'ADMIN' : 'CLIENT';
        const tenantId =
          existingAcct?.tenantId ||
          deriveTenantIdFromLicense(oauthLicenseKey, role);
        const agencyName =
          existingAcct?.agencyName ||
          matchingLicense?.agencyName ||
          `${profile.name}'s Brokerage`;
        const clientName =
          existingAcct?.clientName ||
          matchingLicense?.clientName ||
          profile.name;
        const planTier =
          existingAcct?.planTier || matchingLicense?.planTier || 'Growth';

        upsertTenantAccount({
          tenantId,
          email: cleanEmail,
          agencyName,
          clientName,
          role,
          licenseKey: oauthLicenseKey,
          planTier,
          createdAt: existingAcct?.createdAt || new Date().toISOString(),
          lastLoginAt: new Date().toISOString(),
        });

        // Persist Nango login metadata into the tenant vault (without raw tokens)
        const vault = loadTenantVault(tenantId);
        vault.configs.nango_auth = {
          providerConfigKey,
          provider: profile.provider,
          connectionId,
          email: cleanEmail,
          lastLoginAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        saveTenantVault(tenantId, vault);

        const sessionPayload = {
          tenantId,
          role,
          agencyName,
          clientName,
          clientEmail: cleanEmail,
          licenseKey: oauthLicenseKey,
          planTier,
          issuedAt: Date.now(),
        };
        const signedToken = signTenantSession(sessionPayload);
        setTenantSessionCookie(res, signedToken);

        return res.json({
          ok: true,
          role,
          token: signedToken,
          session: sessionPayload,
          provider: profile.provider,
          email: cleanEmail,
        });
      }

      // -----------------------------------------------------------------------
      // BRANCH B: Brokerage Channel / App Integration via Nango
      // -----------------------------------------------------------------------
      const tenant = resolveRequestTenant(req);
      const targetTenantId = sanitizeTenantId(
        challenge.tenantId || tenant.tenantId
      );

      const savedConn: NangoSavedConnection = {
        connectionId,
        providerConfigKey,
        provider: profile.provider,
        accountHandle: profile.email || profile.handle || connectionId,
        displayName:
          profile.name ||
          `${providerConfigKey} (${profile.email || connectionId})`,
        email: profile.email || undefined,
        connectedAt: new Date().toISOString(),
        endUserId: challenge.endUserId,
        status: 'CONNECTED',
      };

      const existing = getTenantNangoConnections(targetTenantId).filter(
        (c) =>
          !(
            c.providerConfigKey === savedConn.providerConfigKey &&
            c.connectionId === savedConn.connectionId
          )
      );
      const updated = [savedConn, ...existing];
      saveTenantNangoConnections(targetTenantId, updated);
      clearNangoAgentSessionCache(targetTenantId);

      return res.json({
        ok: true,
        connection: savedConn,
        connections: updated,
      });
    } catch (err: any) {
      clearCrossSiteCookie(res, NANGO_NONCE_COOKIE);
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not finalize Nango connection.',
      });
    }
  });

  // -------------------------------------------------------------------------
  // 5. List Tenant's Nango Connections
  // -------------------------------------------------------------------------
  app.get('/api/nango/connections', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const localConnections = getTenantNangoConnections(tenant.tenantId);
    const secretKey = getNangoSecretKey();

    if (!secretKey) {
      return res.json({
        ok: true,
        configured: false,
        connections: localConnections,
      });
    }

    // Reconcile any connections created for this tenant's tags[end_user_id] (cached 30s to avoid Nango 429s)
    try {
      const endUserId = sanitizeTenantId(tenant.tenantId);
      const forceRefresh = String(req.query?.refresh || '') === '1';
      const cachedRec = nangoConnectionsReconcileCache.get(endUserId);
      let liveItems: any[];
      if (
        !forceRefresh &&
        cachedRec &&
        Date.now() - cachedRec.fetchedAt < CONNECTIONS_LIST_CACHE_TTL_MS
      ) {
        liveItems = cachedRec.items;
      } else {
        liveItems = await listNangoConnectionsForEndUser(endUserId);
        nangoConnectionsReconcileCache.set(endUserId, {
          fetchedAt: Date.now(),
          items: liveItems,
        });
      }
      const merged = [...localConnections];
      let changed = false;

      for (const item of liveItems) {
        const cid = String(item.connection_id || '');
        const pkey = String(item.provider_config_key || '');
        if (!cid || !pkey) continue;
        const existingIdx = merged.findIndex(
          (m) => m.connectionId === cid && m.providerConfigKey === pkey
        );
        const existingRec = existingIdx >= 0 ? merged[existingIdx] : null;
        if (!existingRec || !existingRec.email) {
          let resolvedEmail = String(
            existingRec?.email ||
              item.tags?.end_user_email ||
              item.end_user?.email ||
              ''
          ).trim();
          let handle = String(
            resolvedEmail ||
              item.end_user?.display_name ||
              existingRec?.accountHandle ||
              ''
          ).trim();
          let displayName = String(
            existingRec?.displayName || item.end_user?.display_name || ''
          ).trim();

          if (!resolvedEmail || !handle) {
            try {
              const connRes = await nangoApiFetch(
                `/connection/${encodeURIComponent(
                  cid
                )}?provider_config_key=${encodeURIComponent(pkey)}`,
                { timeoutMs: 5000 }
              );
              if (connRes.ok && connRes.data) {
                const prof = await extractNangoUserProfile(
                  connRes.data,
                  pkey,
                  cid
                );
                resolvedEmail = resolvedEmail || prof.email;
                handle = prof.email || prof.handle || handle || cid;
                displayName = prof.name || (handle ? `${pkey} (${handle})` : displayName);
              }
            } catch {
              // ignore profile enrichment failure
            }
          }

          const nextRec: NangoSavedConnection = {
            connectionId: cid,
            providerConfigKey: pkey,
            provider: String(item.provider || pkey),
            accountHandle: resolvedEmail || handle || cid,
            displayName: displayName || `${pkey} (${resolvedEmail || handle || cid})`,
            email: resolvedEmail || undefined,
            connectedAt:
              existingRec?.connectedAt || item.created_at || new Date().toISOString(),
            endUserId,
            status: 'CONNECTED',
          };

          if (existingIdx >= 0) {
            if (
              merged[existingIdx].email !== nextRec.email ||
              merged[existingIdx].accountHandle !== nextRec.accountHandle
            ) {
              merged[existingIdx] = nextRec;
              changed = true;
            }
          } else {
            merged.push(nextRec);
            changed = true;
          }
        }
      }

      if (changed) {
        saveTenantNangoConnections(tenant.tenantId, merged);
      } else {
        syncNangoChannelMirrors(tenant.tenantId, merged);
      }
      return res.json({
        ok: true,
        configured: true,
        connections: merged,
      });
    } catch {
      // Return locally cached vault list on transient network error
    }

    return res.json({
      ok: true,
      configured: true,
      connections: localConnections,
    });
  });

  // -------------------------------------------------------------------------
  // 6. Disconnect a Nango Connection
  // -------------------------------------------------------------------------
  app.post('/api/nango/disconnect', async (req: Request, res: Response) => {
    const appUrl = getResolvedAppUrl(req);
    if (!isAllowedRequestOrigin(req, appUrl)) {
      return res
        .status(403)
        .json({ ok: false, error: 'Cross-origin request rejected.' });
    }

    const tenant = resolveRequestTenant(req);
    const connectionId = String(req.body?.connectionId || '').trim();
    const providerConfigKey = String(
      req.body?.providerConfigKey || ''
    ).trim();

    if (!connectionId || !providerConfigKey) {
      return res.status(400).json({
        ok: false,
        error: 'Both connectionId and providerConfigKey are required.',
      });
    }

    if (getNangoSecretKey()) {
      try {
        await nangoApiFetch(
          `/connection/${encodeURIComponent(
            connectionId
          )}?provider_config_key=${encodeURIComponent(providerConfigKey)}`,
          { method: 'DELETE', timeoutMs: 8000 }
        );
      } catch {
        // Proceed with local vault cleanup even if Nango returned 404
      }
    }

    const remaining = getTenantNangoConnections(tenant.tenantId).filter(
      (c) =>
        !(
          c.connectionId === connectionId &&
          c.providerConfigKey === providerConfigKey
        )
    );
    saveTenantNangoConnections(tenant.tenantId, remaining);
    clearNangoAgentSessionCache(tenant.tenantId);
    clearTenantNangoEmailCaches(tenant.tenantId);

    return res.json({
      ok: true,
      connections: remaining,
    });
  });

  // -------------------------------------------------------------------------
  // 7. Nango Webhook Receiver (HMAC-SHA256 Verified via X-Nango-Hmac-Sha256)
  // -------------------------------------------------------------------------
  app.post('/api/nango/webhook', (req: Request, res: Response) => {
    const webhookSecret = getNangoWebhookSecret();
    const rawBody: Buffer | undefined = (req as any).rawBody;
    const signature = String(
      req.headers['x-nango-hmac-sha256'] || ''
    ).trim();

    if (webhookSecret) {
      if (!signature || !rawBody) {
        deps.onWebhookHealthLog?.({
          direction: 'INBOUND',
          channelId: 'nango',
          endpointPath: '/api/nango/webhook',
          httpStatus: 401,
          status: 'FAILED',
          summary: 'Rejected Nango webhook without valid signature',
          errorReason: 'Missing X-Nango-Hmac-Sha256 header or raw body',
        });
        return res
          .status(401)
          .json({ ok: false, error: 'Invalid webhook signature.' });
      }
      const expected = crypto
        .createHmac('sha256', webhookSecret)
        .update(rawBody)
        .digest('hex');
      const sigBuf = Buffer.from(signature, 'utf8');
      const expBuf = Buffer.from(expected, 'utf8');
      if (
        sigBuf.length !== expBuf.length ||
        !crypto.timingSafeEqual(sigBuf, expBuf)
      ) {
        deps.onWebhookHealthLog?.({
          direction: 'INBOUND',
          channelId: 'nango',
          endpointPath: '/api/nango/webhook',
          httpStatus: 401,
          status: 'FAILED',
          summary: 'Rejected Nango webhook due to HMAC mismatch',
          errorReason: 'X-Nango-Hmac-Sha256 verification failed',
        });
        return res
          .status(401)
          .json({ ok: false, error: 'Invalid webhook signature.' });
      }
    }

    const body = req.body || {};
    const type = String(body.type || '');
    const operation = String(body.operation || '');
    const connectionId = String(body.connectionId || '').trim();
    const providerConfigKey = String(body.providerConfigKey || '').trim();
    const endUserId = String(body.endUser?.endUserId || '').trim();

    if (type === 'auth' && endUserId && !endUserId.startsWith('login_')) {
      const tenantId = sanitizeTenantId(endUserId);
      const list = getTenantNangoConnections(tenantId);
      if (operation === 'deletion') {
        saveTenantNangoConnections(
          tenantId,
          list.filter(
            (c) =>
              !(
                c.connectionId === connectionId &&
                c.providerConfigKey === providerConfigKey
              )
          )
        );
      } else if (operation === 'creation' || operation === 'override') {
        const exists = list.some(
          (c) =>
            c.connectionId === connectionId &&
            c.providerConfigKey === providerConfigKey
        );
        if (!exists && connectionId && providerConfigKey) {
          list.unshift({
            connectionId,
            providerConfigKey,
            provider: providerConfigKey,
            accountHandle: String(
              body.endUser?.email || connectionId
            ),
            displayName: `${providerConfigKey} (${connectionId})`,
            email: body.endUser?.email || undefined,
            connectedAt: new Date().toISOString(),
            endUserId,
            status: 'CONNECTED',
          });
          saveTenantNangoConnections(tenantId, list);
        }
      }
    }

    if (endUserId && !endUserId.startsWith('login_')) {
      deps.onNangoSyncEvent?.({
        tenantId: sanitizeTenantId(endUserId),
        providerConfigKey,
        type,
      });
    }

    deps.onWebhookHealthLog?.({
      direction: 'INBOUND',
      channelId: 'nango',
      endpointPath: '/api/nango/webhook',
      httpStatus: 200,
      status: 'VERIFIED',
      summary: `Nango ${type || 'event'} (${operation || 'ok'}) processed`,
      payloadPreview: {
        type,
        operation,
        providerConfigKey,
        connectionId,
      },
    });

    return res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // 8. Admin Vault Configuration for Nango (Self-Hosted / SaaS Control)
  // -------------------------------------------------------------------------
  app.post('/api/admin/nango/config', (req: Request, res: Response) => {
    const appUrl = getResolvedAppUrl(req);
    if (!isAllowedRequestOrigin(req, appUrl)) {
      return res
        .status(403)
        .json({ ok: false, error: 'Cross-origin request rejected.' });
    }
    const tenant = resolveRequestTenant(req);
    if (tenant.authenticated !== true || tenant.role !== 'ADMIN') {
      return res
        .status(403)
        .json({ ok: false, error: 'Admin access required.' });
    }

    const { nangoSecretKey, nangoHost, authIntegrationKey } = req.body || {};
    if (typeof nangoSecretKey === 'string' && nangoSecretKey.trim()) {
      setTenantSecretPlain(
        'admin_default',
        'NANGO_SECRET_KEY',
        nangoSecretKey.trim()
      );
    }

    const adminVault = loadTenantVault('admin_default');
    adminVault.configs.nango = {
      ...(adminVault.configs.nango || {}),
      ...(typeof nangoHost === 'string' && nangoHost.trim()
        ? { host: nangoHost.trim().replace(/\/+$/, '') }
        : {}),
      ...(typeof authIntegrationKey === 'string'
        ? { authIntegrationKey: authIntegrationKey.trim() }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault('admin_default', adminVault);

    return res.json({
      ok: true,
      configured: Boolean(getNangoSecretKey()),
      host: getNangoHost(),
      authIntegrationKey: String(
        adminVault.configs.nango?.authIntegrationKey || ''
      ),
    });
  });
}
