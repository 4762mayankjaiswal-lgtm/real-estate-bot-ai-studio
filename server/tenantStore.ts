import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { Request, Response } from 'express';

const VAULT_ROOT = path.join(process.cwd(), '.vault');
const TENANTS_DIR = path.join(VAULT_ROOT, 'tenants');
const TENANT_ACCOUNTS_FILE = path.join(VAULT_ROOT, 'tenant-accounts.json');
const ASSET_ROUTING_FILE = path.join(VAULT_ROOT, 'asset-routing-registry.json');

const MASTER_SECRET =
  process.env.VAULT_ENCRYPTION_SECRET || 'atelier-estate-default-32byte-key!';

export const TENANT_COOKIE_NAME = 'atelier_tenant_session';

export interface ClientPermissions {
  assistantAndCalls: boolean;
  channelsAndIntake: boolean;
  leadsCrm: boolean;
  properties: boolean;
  aiBuyerCalls: boolean;
  humanAgents: boolean;
  performance: boolean;
  canEditLeads: boolean;
  canEditProperties: boolean;
  canManageAiEmployees: boolean;
  canManageHumanAgents: boolean;
  canManageChannels: boolean;
  canConfigureAiKey: boolean;
  canExportData: boolean;
}

export const FULL_CLIENT_PERMISSIONS: ClientPermissions = {
  assistantAndCalls: true,
  channelsAndIntake: true,
  leadsCrm: true,
  properties: true,
  aiBuyerCalls: true,
  humanAgents: true,
  performance: true,
  canEditLeads: true,
  canEditProperties: true,
  canManageAiEmployees: true,
  canManageHumanAgents: true,
  canManageChannels: true,
  canConfigureAiKey: true,
  canExportData: true,
};

export function normalizeClientPermissions(
  raw?: Partial<ClientPermissions> | null,
  isAdmin = false
): ClientPermissions {
  if (isAdmin || !raw || typeof raw !== 'object') {
    return { ...FULL_CLIENT_PERMISSIONS };
  }
  return {
    assistantAndCalls: raw.assistantAndCalls !== false,
    channelsAndIntake: raw.channelsAndIntake !== false,
    leadsCrm: raw.leadsCrm !== false,
    properties: raw.properties !== false,
    aiBuyerCalls: raw.aiBuyerCalls !== false,
    humanAgents: raw.humanAgents !== false,
    performance: raw.performance !== false,
    canEditLeads: raw.canEditLeads !== false,
    canEditProperties: raw.canEditProperties !== false,
    canManageAiEmployees: raw.canManageAiEmployees !== false,
    canManageHumanAgents: raw.canManageHumanAgents !== false,
    canManageChannels: raw.canManageChannels !== false,
    canConfigureAiKey: raw.canConfigureAiKey !== false,
    canExportData: raw.canExportData !== false,
  };
}

export interface TenantAccountRecord {
  tenantId: string;
  email: string;
  agencyName: string;
  clientName: string;
  role: 'ADMIN' | 'CLIENT';
  licenseKey: string;
  planTier: string;
  permissions?: ClientPermissions;
  passwordSalt?: string;
  passwordHash?: string;
  discoverySource?: string;
  discoveryDetail?: string;
  createdAt: string;
  lastLoginAt: string;
}

export interface TenantSessionPayload {
  tenantId: string;
  role: 'ADMIN' | 'CLIENT';
  agencyName: string;
  clientName: string;
  clientEmail: string;
  licenseKey: string;
  planTier: string;
  permissions?: ClientPermissions;
  issuedAt: number;
  authenticated?: boolean;
}

export interface AssetRoutingEntry {
  assetId: string;
  channelId: 'whatsapp' | 'instagram' | 'facebook';
  tenantId: string;
  agencyName: string;
  accountHandle: string;
  displayName: string;
  pageId?: string;
  wabaId?: string;
  connectedAt: string;
}

export interface IsolatedTenantVault {
  tenantId: string;
  updatedAt: string;
  llmProvider: string;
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
      authMethod?: 'meta_oauth' | 'official_api' | 'n8n_webhook' | 'ultramsg_qr' | 'zorcha' | 'nango';
      metaAssetId?: string;
      metaPageId?: string;
      metaWabaId?: string;
      zorchaWebhookToken?: string;
      zorchaFlowName?: string;
      zorchaOutboundWebhookUrl?: string;
      host?: string;
      authIntegrationKey?: string;
      connectionId?: string;
      providerConfigKey?: string;
      provider?: string;
      email?: string;
      lastLoginAt?: string;
      accounts?: any[];
    }
  >;
}

function ensureDirectories() {
  if (!fs.existsSync(VAULT_ROOT)) {
    fs.mkdirSync(VAULT_ROOT, { recursive: true });
  }
  if (!fs.existsSync(TENANTS_DIR)) {
    fs.mkdirSync(TENANTS_DIR, { recursive: true });
  }
}

export function sanitizeTenantId(raw: string): string {
  const clean = String(raw || 'admin_default')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_');
  return clean.slice(0, 64) || 'admin_default';
}

export function deriveTenantIdFromLicense(licenseKey: string, role: 'ADMIN' | 'CLIENT'): string {
  if (role === 'ADMIN') return 'admin_default';
  const hash = crypto
    .createHash('sha256')
    .update(`atelier-tenant:${licenseKey.trim().toUpperCase()}`)
    .digest('hex')
    .slice(0, 14);
  return `tenant_${hash}`;
}

// Per-tenant derived AES-256-GCM key — Tenant A's key can never decrypt Tenant B's vault
function getTenantCipherKey(tenantId: string): Buffer {
  const safeId = sanitizeTenantId(tenantId);
  return crypto
    .createHash('sha256')
    .update(`${MASTER_SECRET}:tenant-key:${safeId}`)
    .digest();
}

export function encryptForTenant(tenantId: string, plainText: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getTenantCipherKey(tenantId), iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptForTenant(tenantId: string, cipherPayload: string): string {
  if (!cipherPayload || !cipherPayload.includes(':')) return '';
  try {
    const [ivHex, tagHex, dataHex] = cipherPayload.split(':');
    if (!ivHex || !tagHex || !dataHex) return '';
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getTenantCipherKey(tenantId),
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

export function hashPassword(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password: string, salt: string, storedHash: string): boolean {
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function signTenantSession(payload: TenantSessionPayload): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', `${MASTER_SECRET}:tenant-session-v1`)
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

export function verifyTenantSessionToken(token: string): TenantSessionPayload | null {
  try {
    if (!token || !token.includes('.')) return null;
    const [data, sig] = token.split('.');
    if (!data || !sig) return null;

    // Support both new tenant-session-v1 signature and legacy server.ts session signature
    const expectedNew = crypto
      .createHmac('sha256', `${MASTER_SECRET}:tenant-session-v1`)
      .update(data)
      .digest('base64url');

    const expectedLegacy = crypto
      .createHmac('sha256', `${MASTER_SECRET}_session_sig`)
      .update(data)
      .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const matchNew =
      sigBuf.length === Buffer.from(expectedNew).length &&
      crypto.timingSafeEqual(sigBuf, Buffer.from(expectedNew));
    const matchLegacy =
      sigBuf.length === Buffer.from(expectedLegacy).length &&
      crypto.timingSafeEqual(sigBuf, Buffer.from(expectedLegacy));

    if (!matchNew && !matchLegacy) return null;

    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;

    const role: 'ADMIN' | 'CLIENT' = parsed.role === 'ADMIN' ? 'ADMIN' : 'CLIENT';
    const tenantId = parsed.tenantId
      ? sanitizeTenantId(parsed.tenantId)
      : deriveTenantIdFromLicense(String(parsed.licenseKey || ''), role);

    return {
      tenantId,
      role,
      agencyName: String(parsed.agencyName || 'Atelier Brokerage'),
      clientName: String(parsed.clientName || 'Account Owner'),
      clientEmail: String(parsed.clientEmail || ''),
      licenseKey: String(parsed.licenseKey || ''),
      planTier: String(parsed.planTier || 'Growth'),
      permissions: normalizeClientPermissions(parsed.permissions, role === 'ADMIN'),
      issuedAt: Number(parsed.issuedAt || Date.now()),
    };
  } catch {
    return null;
  }
}

export function signPendingAuthToken(email: string): string {
  const payload = {
    scope: 'pending_auth_v1',
    email: email.trim().toLowerCase(),
    exp: Date.now() + 24 * 60 * 60 * 1000,
  };
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', `${MASTER_SECRET}:pending-auth-v1`)
    .update(data)
    .digest('base64url');
  return `pending_${data}.${sig}`;
}

export function verifyPendingAuthToken(token: string): string | null {
  try {
    if (!token || !token.startsWith('pending_') || !token.includes('.')) return null;
    const raw = token.slice('pending_'.length);
    const [data, sig] = raw.split('.');
    if (!data || !sig) return null;
    const expected = crypto
      .createHmac('sha256', `${MASTER_SECRET}:pending-auth-v1`)
      .update(data)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed?.scope !== 'pending_auth_v1' || !parsed?.email) return null;
    if (typeof parsed.exp === 'number' && Date.now() > parsed.exp) return null;
    return String(parsed.email).trim().toLowerCase();
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    result[k] = v;
  }
  return result;
}

export function setTenantSessionCookie(res: Response, token: string): void {
  // Always set SameSite=None; Secure; HttpOnly so cross-origin preview iframes AND HTTPS VPS domains work seamlessly
  const isProdHttps =
    process.env.NODE_ENV === 'production' ||
    String(process.env.APP_URL || '').startsWith('https://');
  res.cookie(TENANT_COOKIE_NAME, token, {
    httpOnly: true,
    secure: isProdHttps || true,
    sameSite: 'none',
    path: '/',
    maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
  });
}

export function clearTenantSessionCookie(res: Response): void {
  res.clearCookie(TENANT_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/',
  });
}

export function resolveRequestTenant(req: Request): TenantSessionPayload {
  // 1. Check X-Tenant-Session header
  const headerToken = String(req.headers['x-tenant-session'] || '').trim();
  if (headerToken) {
    const verified = verifyTenantSessionToken(headerToken);
    if (verified) return { ...verified, authenticated: true };
  }

  // 2. Check Authorization Bearer token (if it's our signed session token)
  const authHeader = String(req.headers['authorization'] || '').trim();
  if (authHeader.startsWith('Bearer ')) {
    const verified = verifyTenantSessionToken(authHeader.slice(7).trim());
    if (verified) return { ...verified, authenticated: true };
  }

  // 3. Check HttpOnly signed cookie
  const cookies = parseCookieHeader(req.headers.cookie);
  if (cookies[TENANT_COOKIE_NAME]) {
    const verified = verifyTenantSessionToken(cookies[TENANT_COOKIE_NAME]);
    if (verified) return { ...verified, authenticated: true };
  }

  // Fallback for unauthenticated single-session preview (never valid for Admin routes)
  return {
    tenantId: 'admin_default',
    role: 'ADMIN',
    agencyName: 'Estate Flow Ai (Admin)',
    clientName: 'Brokerage Owner',
    clientEmail: 'khushi4762@gmail.com',
    licenseKey: '',
    planTier: 'Enterprise',
    permissions: { ...FULL_CLIENT_PERMISSIONS },
    issuedAt: Date.now(),
    authenticated: false,
  };
}

// ============================================================================
// PER-TENANT ISOLATED DISK PATHS & VAULT STORAGE
// ============================================================================
function getTenantDir(tenantId: string): string {
  ensureDirectories();
  const dir = path.join(TENANTS_DIR, sanitizeTenantId(tenantId));
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function loadTenantVault(tenantId: string): IsolatedTenantVault {
  const safeId = sanitizeTenantId(tenantId);
  const vaultFile = path.join(getTenantDir(safeId), 'vault.enc.json');
  try {
    if (fs.existsSync(vaultFile)) {
      const parsed = JSON.parse(fs.readFileSync(vaultFile, 'utf8'));
      return {
        tenantId: safeId,
        updatedAt: parsed.updatedAt || new Date().toISOString(),
        llmProvider: parsed.llmProvider || 'gemini',
        llmModel: parsed.llmModel || 'gemini-2.5-flash',
        llmBaseUrl: parsed.llmBaseUrl || '',
        secrets: parsed.secrets || {},
        configs: parsed.configs || {},
      };
    }
  } catch {
    // fallback to clean tenant vault
  }
  return {
    tenantId: safeId,
    updatedAt: new Date().toISOString(),
    llmProvider: 'gemini',
    llmModel: 'gemini-2.5-flash',
    llmBaseUrl: '',
    secrets: {},
    configs: {},
  };
}

export function saveTenantVault(tenantId: string, vault: IsolatedTenantVault): void {
  const safeId = sanitizeTenantId(tenantId);
  const vaultFile = path.join(getTenantDir(safeId), 'vault.enc.json');
  vault.tenantId = safeId;
  vault.updatedAt = new Date().toISOString();
  fs.writeFileSync(vaultFile, JSON.stringify(vault, null, 2), 'utf8');
}

export function getTenantSecretPlain(tenantId: string, keyName: string): string {
  const vault = loadTenantVault(tenantId);
  const enc = vault.secrets[keyName];
  if (!enc) return '';
  return decryptForTenant(tenantId, enc);
}

export function setTenantSecretPlain(
  tenantId: string,
  keyName: string,
  plainValue: string
): void {
  const vault = loadTenantVault(tenantId);
  if (!plainValue.trim()) {
    delete vault.secrets[keyName];
  } else {
    vault.secrets[keyName] = encryptForTenant(tenantId, plainValue.trim());
  }
  saveTenantVault(tenantId, vault);
}

export function loadTenantWorkspace(tenantId: string): Record<string, any> | null {
  const safeId = sanitizeTenantId(tenantId);
  const wsFile = path.join(getTenantDir(safeId), 'workspace.json');
  try {
    if (fs.existsSync(wsFile)) {
      return JSON.parse(fs.readFileSync(wsFile, 'utf8'));
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveTenantWorkspace(tenantId: string, workspaceData: Record<string, any>): void {
  const safeId = sanitizeTenantId(tenantId);
  const wsFile = path.join(getTenantDir(safeId), 'workspace.json');
  fs.writeFileSync(
    wsFile,
    JSON.stringify({ ...workspaceData, tenantId: safeId, updatedAt: new Date().toISOString() }, null, 2),
    'utf8'
  );
}

export function appendLeadToTenantWorkspace(tenantId: string, leadRecord: Record<string, any>): void {
  const ws = loadTenantWorkspace(tenantId) || {};
  const existingLeads = Array.isArray(ws.leads) ? ws.leads : [];
  if (!existingLeads.some((l: any) => l.id === leadRecord.id)) {
    ws.leads = [leadRecord, ...existingLeads];
    saveTenantWorkspace(tenantId, ws);
  }
}

// ============================================================================
// TENANT EMAIL + PASSWORD ACCOUNTS REGISTRY
// ============================================================================
export function loadTenantAccounts(): TenantAccountRecord[] {
  ensureDirectories();
  try {
    if (fs.existsSync(TENANT_ACCOUNTS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TENANT_ACCOUNTS_FILE, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {
    // ignore
  }
  return [];
}

export function saveTenantAccounts(accounts: TenantAccountRecord[]): void {
  ensureDirectories();
  fs.writeFileSync(TENANT_ACCOUNTS_FILE, JSON.stringify(accounts, null, 2), 'utf8');
}

export function upsertTenantAccount(record: TenantAccountRecord): void {
  const all = loadTenantAccounts();
  const idx = all.findIndex(
    (a) =>
      a.tenantId === record.tenantId ||
      (a.email && record.email && a.email.toLowerCase() === record.email.toLowerCase())
  );
  if (idx >= 0) {
    all[idx] = { ...all[idx], ...record };
  } else {
    all.unshift(record);
  }
  saveTenantAccounts(all);
}

// ============================================================================
// ASSET ROUTING REGISTRY (Meta Page / IG Account / WA Phone ID -> Exact Tenant)
// ============================================================================
export function loadAssetRoutingRegistry(): AssetRoutingEntry[] {
  ensureDirectories();
  try {
    if (fs.existsSync(ASSET_ROUTING_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ASSET_ROUTING_FILE, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {
    // ignore
  }
  return [];
}

export function saveAssetRoutingRegistry(entries: AssetRoutingEntry[]): void {
  ensureDirectories();
  fs.writeFileSync(ASSET_ROUTING_FILE, JSON.stringify(entries, null, 2), 'utf8');
}

export function registerAssetRoute(entry: AssetRoutingEntry): void {
  const all = loadAssetRoutingRegistry();
  const filtered = all.filter(
    (e) => !(e.assetId === entry.assetId && e.channelId === entry.channelId)
  );
  filtered.unshift(entry);
  saveAssetRoutingRegistry(filtered);
}

export function unregisterTenantChannelRoutes(
  tenantId: string,
  channelId: 'whatsapp' | 'instagram' | 'facebook'
): void {
  const safeId = sanitizeTenantId(tenantId);
  const all = loadAssetRoutingRegistry();
  const filtered = all.filter(
    (e) => !(e.tenantId === safeId && e.channelId === channelId)
  );
  saveAssetRoutingRegistry(filtered);
}

export function findTenantByMetaAsset(
  channelId: 'whatsapp' | 'instagram' | 'facebook',
  assetId: string
): AssetRoutingEntry | undefined {
  if (!assetId) return undefined;
  const all = loadAssetRoutingRegistry();
  return all.find(
    (e) =>
      e.channelId === channelId &&
      (e.assetId === assetId || e.pageId === assetId || e.wabaId === assetId)
  );
}

export function getOrCreateZorchaWebhookToken(
  tenantId: string,
  agencyName?: string
): string {
  const safeId = sanitizeTenantId(tenantId);
  const vault = loadTenantVault(safeId);
  let token = String(vault.configs?.zorcha_instagram?.zorchaWebhookToken || '').trim();
  if (!token) {
    token = `zrc_${crypto.randomBytes(14).toString('hex')}`;
    vault.configs.zorcha_instagram = {
      ...(vault.configs.zorcha_instagram || {}),
      zorchaWebhookToken: token,
      authMethod: 'zorcha',
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault(safeId, vault);
  }

  // Ensure asset routing registry always maps this tenant's unique Zorcha token -> tenantId
  const assetKey = `zorcha:${token}`;
  const existing = findTenantByMetaAsset('instagram', assetKey);
  if (!existing || existing.tenantId !== safeId) {
    registerAssetRoute({
      assetId: assetKey,
      channelId: 'instagram',
      tenantId: safeId,
      agencyName: agencyName || 'Atelier Brokerage',
      accountHandle: vault.configs?.zorcha_instagram?.accountHandle || '@instagram',
      displayName: `Zorcha Instagram (${vault.configs?.zorcha_instagram?.accountHandle || safeId})`,
      connectedAt: new Date().toISOString(),
    });
  }

  return token;
}

export function findTenantByZorchaToken(token: string): AssetRoutingEntry | undefined {
  const clean = String(token || '').trim();
  if (!clean) return undefined;
  return findTenantByMetaAsset('instagram', `zorcha:${clean}`);
}

export function getTenantIsolationSummary() {
  ensureDirectories();
  const accounts = loadTenantAccounts();
  const routes = loadAssetRoutingRegistry();
  let diskTenantDirs: string[] = [];
  try {
    diskTenantDirs = fs
      .readdirSync(TENANTS_DIR)
      .filter((name) => fs.statSync(path.join(TENANTS_DIR, name)).isDirectory());
  } catch {
    diskTenantDirs = [];
  }
  return {
    totalIsolatedTenants: Math.max(diskTenantDirs.length, accounts.length, 1),
    isolatedVaultDirs: diskTenantDirs,
    registeredAccounts: accounts.map((a) => ({
      tenantId: a.tenantId,
      email: a.email,
      agencyName: a.agencyName,
      role: a.role,
      planTier: a.planTier,
      lastLoginAt: a.lastLoginAt,
    })),
    assetRoutes: routes,
    encryptionStandard: 'AES-256-GCM (Per-Tenant Derived SHA-256 Subkeys)',
  };
}
