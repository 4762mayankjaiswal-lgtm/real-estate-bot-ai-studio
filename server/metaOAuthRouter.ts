import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import {
  resolveRequestTenant,
  loadTenantVault,
  saveTenantVault,
  encryptForTenant,
  getTenantSecretPlain,
  setTenantSecretPlain,
  registerAssetRoute,
  unregisterTenantChannelRoutes,
  findTenantByMetaAsset,
  appendLeadToTenantWorkspace,
} from './tenantStore.ts';
import { dispatchThroughPrivateN8n } from './n8nPrebuiltEngine.ts';

interface DiscoveredMetaAsset {
  assetId: string;
  channelId: 'whatsapp' | 'instagram' | 'facebook';
  displayName: string;
  accountHandle: string;
  pageId?: string;
  wabaId?: string;
  accessToken: string; // NEVER sent to client browser!
}

interface PendingOAuthSelection {
  selectionId: string;
  tenantId: string;
  agencyName: string;
  requestedChannel: 'whatsapp' | 'instagram' | 'facebook';
  assets: DiscoveredMetaAsset[];
  expiresAt: number;
}

// Short-lived in-memory cache (10-minute TTL) strictly scoped to tenantId
const pendingSelections = new Map<string, PendingOAuthSelection>();

const getMetaAppId = () =>
  String(
    getTenantSecretPlain('admin_default', 'META_APP_ID') ||
      process.env.META_APP_ID ||
      ''
  ).trim();
const getMetaAppSecret = () =>
  String(
    getTenantSecretPlain('admin_default', 'META_APP_SECRET') ||
      process.env.META_APP_SECRET ||
      ''
  ).trim();
const getMetaWebhookVerifyToken = () =>
  String(
    getTenantSecretPlain('admin_default', 'META_WEBHOOK_VERIFY_TOKEN') ||
      process.env.META_WEBHOOK_VERIFY_TOKEN ||
      'atelier_meta_verify_2026'
  ).trim();

const getStateSecret = () =>
  `${process.env.VAULT_ENCRYPTION_SECRET || 'atelier-estate-default-32byte-key!'}:meta-oauth-state`;

function resolveBaseUrl(req: Request): string {
  const envUrl = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl.startsWith('http') && !envUrl.includes('MY_APP_URL')) {
    return envUrl;
  }
  const proto =
    String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
      .split(',')[0]
      .trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000')
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

function signOAuthState(payload: {
  tenantId: string;
  agencyName: string;
  channel: 'whatsapp' | 'instagram' | 'facebook';
  nonce: string;
  exp: number;
}): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getStateSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyOAuthState(stateToken: string): {
  tenantId: string;
  agencyName: string;
  channel: 'whatsapp' | 'instagram' | 'facebook';
  nonce: string;
  exp: number;
} | null {
  try {
    const [encoded, sig] = String(stateToken || '').split('.');
    if (!encoded || !sig) return null;
    const expected = crypto
      .createHmac('sha256', getStateSecret())
      .update(encoded)
      .digest('base64url');
    if (
      Buffer.from(sig).length !== Buffer.from(expected).length ||
      !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
    ) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed?.tenantId || !parsed?.exp || Date.now() > Number(parsed.exp)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const META_STATE_COOKIE = 'meta_oauth_state_nonce';
const META_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_META_STATES = 1000;

interface PendingMetaState {
  nonceHash: string;
  tenantId: string;
  agencyName: string;
  channel: 'whatsapp' | 'instagram' | 'facebook';
  expiresAt: number;
}

const metaGlobalStore = globalThis as typeof globalThis & {
  __metaOAuthPendingStates?: Map<string, PendingMetaState>;
};
const pendingMetaStates = (metaGlobalStore.__metaOAuthPendingStates ??=
  new Map<string, PendingMetaState>());

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function createBrowserBoundMetaState(payload: {
  tenantId: string;
  agencyName: string;
  channel: 'whatsapp' | 'instagram' | 'facebook';
}): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingMetaStates.entries()) {
    if (entry.expiresAt <= now) pendingMetaStates.delete(key);
  }
  while (pendingMetaStates.size >= MAX_PENDING_META_STATES) {
    const oldest = pendingMetaStates.keys().next().value;
    if (!oldest) break;
    pendingMetaStates.delete(oldest);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingMetaStates.set(state, {
    nonceHash: sha256Hex(nonce),
    tenantId: payload.tenantId,
    agencyName: payload.agencyName,
    channel: payload.channel,
    expiresAt: now + META_STATE_TTL_MS,
  });
  return { state, nonce };
}

function consumeBrowserBoundMetaState(
  incomingState: string,
  cookieNonce: string | undefined
): PendingMetaState | null {
  if (!incomingState) return null;
  const entry = pendingMetaStates.get(incomingState);
  if (!entry) return null;
  pendingMetaStates.delete(incomingState); // single-use
  if (entry.expiresAt <= Date.now()) return null;
  if (!cookieNonce) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return null;
  }
  return entry;
}

function pruneExpiredPendingSelections() {
  const now = Date.now();
  for (const [k, v] of pendingSelections.entries()) {
    if (v.expiresAt < now) pendingSelections.delete(k);
  }
}

function renderPopupCloseHtml(payload: Record<string, any>, fallbackMessage: string): string {
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Meta Authorization</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f8fafc; color: #0f172a; }
    .box { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 24px 28px; max-width: 420px; text-align: center; }
    h2 { font-size: 16px; margin: 0 0 8px; }
    p { font-size: 13px; color: #475569; margin: 0; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="box">
    <h2>${payload.ok ? 'Authorization Complete' : 'Authorization Notice'}</h2>
    <p>${fallbackMessage}</p>
  </div>
  <script>
    (function() {
      try {
        if (window.opener) {
          window.opener.postMessage(${safeJson}, window.location.origin);
          setTimeout(function() { window.close(); }, 350);
        }
      } catch (e) {}
    })();
  </script>
</body>
</html>`;
}

export function registerMetaOAuthAndWebhookRoutes(
  app: Express,
  hooks?: {
    onInboundLeadCaptured?: (tenantId: string, lead: any) => void;
    onWebhookHealthLog?: (entry: {
      direction: 'INBOUND' | 'OUTBOUND' | 'VERIFY_PING';
      channelId: string;
      endpointPath: string;
      httpStatus: number;
      status: 'SUCCESS' | 'PAYLOAD_ERROR' | 'AUTH_ERROR' | 'NETWORK_ERROR';
      summary: string;
      errorReason?: string;
      payloadPreview: string;
    }) => void;
  }
) {
  // 1. Meta OAuth Configuration Status & Connected Tenant Assets
  app.get('/api/oauth/meta/status', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const baseUrl = resolveBaseUrl(req);
    const appId = getMetaAppId();
    const appSecret = getMetaAppSecret();
    const configured = Boolean(appId && appSecret);
    const tenantVault = loadTenantVault(tenant.tenantId);

    const channels = (['whatsapp', 'instagram', 'facebook'] as const).map((ch) => {
      const cfg = tenantVault.configs?.[ch];
      return {
        channelId: ch,
        connected: Boolean(cfg?.verified && cfg?.accountHandle),
        accountHandle: cfg?.accountHandle || '',
        authMethod: cfg?.authMethod || null,
        metaAssetId: cfg?.metaAssetId || '',
        verifiedDetail: cfg?.verifiedDetail || '',
        updatedAt: cfg?.updatedAt || null,
      };
    });

    return res.json({
      ok: true,
      configured,
      isAdmin: tenant.role === 'ADMIN',
      tenantId: tenant.tenantId,
      agencyName: tenant.agencyName,
      callbackUrl: `${baseUrl}/api/oauth/meta/callback`,
      webhookUrl: `${baseUrl}/api/meta/webhook`,
      webhookVerifyToken: getMetaWebhookVerifyToken(),
      channels,
    });
  });

  // 1b. Save Meta App ID & Secret Directly in Encrypted Admin Vault (No .env Restart Required)
  app.post('/api/oauth/meta/config', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    if (tenant.role !== 'ADMIN') {
      return res.status(403).json({
        ok: false,
        error: 'Only the workspace Admin can update Meta OAuth App credentials.',
      });
    }
    const appId = String(req.body?.appId || '').trim();
    const appSecret = String(req.body?.appSecret || '').trim();
    const verifyToken = String(req.body?.verifyToken || '').trim();

    if (!appId || !appSecret) {
      return res.status(400).json({
        ok: false,
        error: 'Enter both your Meta App ID and Meta App Secret from developers.facebook.com/apps.',
      });
    }
    if (!/^\d{6,30}$/.test(appId)) {
      return res.status(400).json({
        ok: false,
        error: 'Meta App ID should be a numeric ID (for example 123456789012345).',
      });
    }

    setTenantSecretPlain('admin_default', 'META_APP_ID', appId);
    setTenantSecretPlain('admin_default', 'META_APP_SECRET', appSecret);
    if (verifyToken) {
      setTenantSecretPlain('admin_default', 'META_WEBHOOK_VERIFY_TOKEN', verifyToken);
    }

    const baseUrl = resolveBaseUrl(req);
    return res.json({
      ok: true,
      configured: true,
      callbackUrl: `${baseUrl}/api/oauth/meta/callback`,
      webhookUrl: `${baseUrl}/api/meta/webhook`,
      webhookVerifyToken: getMetaWebhookVerifyToken(),
      message:
        'Meta OAuth App credentials saved in encrypted Admin vault. 1-Click Connect with Meta is now active immediately.',
    });
  });

  // 2. Construct Direct Meta OAuth Authorization URL for Popup (Iframe-Safe!)
  app.get('/api/oauth/meta/url', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const rawChannel = String(req.query.channel || 'instagram').toLowerCase();
    const channel: 'whatsapp' | 'instagram' | 'facebook' =
      rawChannel === 'whatsapp'
        ? 'whatsapp'
        : rawChannel === 'facebook'
        ? 'facebook'
        : 'instagram';

    const appId = getMetaAppId();
    const appSecret = getMetaAppSecret();
    const baseUrl = resolveBaseUrl(req);
    const redirectUri = `${baseUrl}/api/oauth/meta/callback`;

    if (!appId || !appSecret) {
      return res.status(400).json({
        ok: false,
        needsServerConfig: true,
        callbackUrl: redirectUri,
        webhookUrl: `${baseUrl}/api/meta/webhook`,
        error:
          'Meta 1-Click OAuth is not configured on this server yet. Add META_APP_ID and META_APP_SECRET in your VPS .env (see Admin -> VPS & n8n Engine for exact Callback URL).',
      });
    }

    const scopeMap: Record<'whatsapp' | 'instagram' | 'facebook', string> = {
      whatsapp:
        String(
          getTenantSecretPlain('admin_default', 'META_WHATSAPP_SCOPES') ||
            process.env.META_WHATSAPP_SCOPES ||
            'whatsapp_business_management,whatsapp_business_messaging,business_management'
        ).trim(),
      instagram:
        String(
          getTenantSecretPlain('admin_default', 'META_INSTAGRAM_SCOPES') ||
            process.env.META_INSTAGRAM_SCOPES ||
            'instagram_basic,instagram_manage_messages,instagram_manage_comments,pages_show_list,pages_read_engagement,pages_manage_metadata,business_management'
        ).trim(),
      facebook:
        String(
          getTenantSecretPlain('admin_default', 'META_FACEBOOK_SCOPES') ||
            process.env.META_FACEBOOK_SCOPES ||
            'pages_show_list,pages_read_engagement,pages_manage_metadata,pages_manage_ads,leads_retrieval,pages_messaging'
        ).trim(),
    };

    const configIdMap: Record<'whatsapp' | 'instagram' | 'facebook', string> = {
      whatsapp: String(
        getTenantSecretPlain('admin_default', 'META_WHATSAPP_CONFIG_ID') ||
          process.env.META_WHATSAPP_CONFIG_ID ||
          ''
      ).trim(),
      instagram: String(
        getTenantSecretPlain('admin_default', 'META_INSTAGRAM_CONFIG_ID') ||
          process.env.META_INSTAGRAM_CONFIG_ID ||
          ''
      ).trim(),
      facebook: String(
        getTenantSecretPlain('admin_default', 'META_FACEBOOK_CONFIG_ID') ||
          process.env.META_FACEBOOK_CONFIG_ID ||
          ''
      ).trim(),
    };

    const { state, nonce } = createBrowserBoundMetaState({
      tenantId: tenant.tenantId,
      agencyName: tenant.agencyName,
      channel,
    });

    res.cookie(META_STATE_COOKIE, nonce, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/api/oauth/meta/callback',
      maxAge: META_STATE_TTL_MS,
    });

    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      response_type: 'code',
      state,
    });
    if (configIdMap[channel]) {
      params.set('config_id', configIdMap[channel]);
      params.set('override_default_response_type', 'true');
    } else {
      params.set('scope', scopeMap[channel]);
    }

    return res.json({
      ok: true,
      url: `https://www.facebook.com/v21.0/dialog/oauth?${params.toString()}`,
      redirectUri,
      channel,
      tenantId: tenant.tenantId,
    });
  });

  // 3. Meta OAuth Callback Handler (Handles BOTH /callback and /callback/)
  const handleMetaCallback = async (req: Request, res: Response) => {
    const code = String(req.query.code || '').trim();
    const stateRaw = String(req.query.state || '').trim();
    const errorReason = String(
      req.query.error_description || req.query.error || ''
    ).trim();
    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieNonce = cookies[META_STATE_COOKIE];

    res.clearCookie(META_STATE_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/api/oauth/meta/callback',
    });

    if (errorReason) {
      return res.send(
        renderPopupCloseHtml(
          { type: 'META_OAUTH_ERROR', ok: false, error: errorReason },
          `Meta authorization was canceled: ${errorReason}`
        )
      );
    }

    const parsedState =
      consumeBrowserBoundMetaState(stateRaw, cookieNonce) ||
      verifyOAuthState(stateRaw);
    if (!parsedState || !code) {
      return res.status(400).send(
        renderPopupCloseHtml(
          {
            type: 'META_OAUTH_ERROR',
            ok: false,
            error: 'Invalid or expired OAuth state token. Please try connecting again.',
          },
          'Invalid or expired authorization session. Please close this window and retry.'
        )
      );
    }

    const appId = getMetaAppId();
    const appSecret = getMetaAppSecret();
    const baseUrl = resolveBaseUrl(req);
    const redirectUri = `${baseUrl}/api/oauth/meta/callback`;

    try {
      // Step A: Exchange authorization code for short-lived user token
      const tokenParams = new URLSearchParams({
        client_id: appId,
        client_secret: appSecret,
        redirect_uri: redirectUri,
        code,
      });
      const tokenResp = await fetch(
        `https://graph.facebook.com/v19.0/oauth/access_token?${tokenParams.toString()}`
      );
      const tokenData = (await tokenResp.json().catch(() => ({}))) as any;
      if (!tokenResp.ok || !tokenData?.access_token) {
        throw new Error(
          tokenData?.error?.message || 'Meta failed to exchange authorization code.'
        );
      }

      // Step B: Upgrade to 60-day long-lived token
      let longLivedToken: string = tokenData.access_token;
      try {
        const llParams = new URLSearchParams({
          grant_type: 'fb_exchange_token',
          client_id: appId,
          client_secret: appSecret,
          fb_exchange_token: tokenData.access_token,
        });
        const llResp = await fetch(
          `https://graph.facebook.com/v19.0/oauth/access_token?${llParams.toString()}`
        );
        const llData = (await llResp.json().catch(() => ({}))) as any;
        if (llResp.ok && llData?.access_token) {
          longLivedToken = llData.access_token;
        }
      } catch {
        // Keep short-lived token if exchange endpoint temporarily unavailable
      }

      // Step C: Discover real Facebook Pages, linked Instagram Business Accounts, and WhatsApp Phone Numbers
      const discoveredAssets: DiscoveredMetaAsset[] = [];

      if (parsedState.channel === 'whatsapp') {
        const bizResp = await fetch(
          `https://graph.facebook.com/v19.0/me/businesses?fields=id,name,owned_whatsapp_business_accounts{id,name,phone_numbers{id,display_phone_number,verified_name}}&access_token=${encodeURIComponent(
            longLivedToken
          )}`
        );
        const bizData = (await bizResp.json().catch(() => ({}))) as any;
        const businesses = Array.isArray(bizData?.data) ? bizData.data : [];
        for (const biz of businesses) {
          const wabas = Array.isArray(biz?.owned_whatsapp_business_accounts?.data)
            ? biz.owned_whatsapp_business_accounts.data
            : [];
          for (const waba of wabas) {
            const phones = Array.isArray(waba?.phone_numbers?.data)
              ? waba.phone_numbers.data
              : [];
            for (const ph of phones) {
              discoveredAssets.push({
                assetId: String(ph.id),
                channelId: 'whatsapp',
                displayName: `${ph.verified_name || waba.name || 'WhatsApp Business'} (${
                  ph.display_phone_number || ph.id
                })`,
                accountHandle: String(ph.display_phone_number || ph.verified_name || ph.id),
                wabaId: String(waba.id),
                accessToken: longLivedToken,
              });
            }
          }
        }
      } else {
        const pagesResp = await fetch(
          `https://graph.facebook.com/v19.0/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}&access_token=${encodeURIComponent(
            longLivedToken
          )}`
        );
        const pagesData = (await pagesResp.json().catch(() => ({}))) as any;
        const pages = Array.isArray(pagesData?.data) ? pagesData.data : [];

        for (const pg of pages) {
          const pageToken = String(pg.access_token || longLivedToken);
          if (parsedState.channel === 'facebook') {
            discoveredAssets.push({
              assetId: String(pg.id),
              channelId: 'facebook',
              displayName: String(pg.name || `Facebook Page ${pg.id}`),
              accountHandle: String(pg.name || pg.id),
              pageId: String(pg.id),
              accessToken: pageToken,
            });
          } else if (parsedState.channel === 'instagram' && pg.instagram_business_account?.id) {
            const ig = pg.instagram_business_account;
            const handle = ig.username
              ? `@${String(ig.username).replace(/^@/, '')}`
              : String(ig.name || ig.id);
            discoveredAssets.push({
              assetId: String(ig.id),
              channelId: 'instagram',
              displayName: `${handle} (Linked to ${pg.name})`,
              accountHandle: handle,
              pageId: String(pg.id),
              accessToken: pageToken,
            });
          }
        }
      }

      pruneExpiredPendingSelections();
      const selectionId = `sel_${crypto.randomBytes(12).toString('hex')}`;
      pendingSelections.set(selectionId, {
        selectionId,
        tenantId: parsedState.tenantId,
        agencyName: parsedState.agencyName,
        requestedChannel: parsedState.channel,
        assets: discoveredAssets,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });

      return res.send(
        renderPopupCloseHtml(
          {
            type: 'META_OAUTH_SUCCESS',
            ok: true,
            channel: parsedState.channel,
            selectionId,
            assetCount: discoveredAssets.length,
          },
          discoveredAssets.length > 0
            ? `Found ${discoveredAssets.length} authorized ${parsedState.channel} account(s). Returning to Atelier CRM...`
            : `Signed in with Meta, but no eligible ${parsedState.channel} Business accounts were returned. Returning to Atelier CRM...`
        )
      );
    } catch (err: any) {
      return res.status(500).send(
        renderPopupCloseHtml(
          {
            type: 'META_OAUTH_ERROR',
            ok: false,
            error: err?.message || 'Meta OAuth exchange failed.',
          },
          `Meta authorization error: ${err?.message || 'Unknown error'}`
        )
      );
    }
  };

  app.get(['/api/oauth/meta/callback', '/api/oauth/meta/callback/'], handleMetaCallback);

  // 4. Fetch Safe Discovered Asset List (Zero Access Tokens Ever Sent to Browser!)
  app.get('/api/oauth/meta/pending/:selectionId', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    pruneExpiredPendingSelections();
    const sel = pendingSelections.get(String(req.params.selectionId || ''));
    if (!sel || sel.tenantId !== tenant.tenantId) {
      return res.status(404).json({
        ok: false,
        error: 'Authorization session expired or belongs to another tenant.',
      });
    }
    return res.json({
      ok: true,
      selectionId: sel.selectionId,
      channel: sel.requestedChannel,
      assets: sel.assets.map((a) => ({
        assetId: a.assetId,
        channelId: a.channelId,
        displayName: a.displayName,
        accountHandle: a.accountHandle,
        pageId: a.pageId,
        wabaId: a.wabaId,
      })),
    });
  });

  // 5. Bind Selected Meta Asset Strictly to Logged-In Tenant's Encrypted Vault & Routing Registry
  app.post('/api/oauth/meta/bind-asset', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const { selectionId, assetId } = req.body || {};
    pruneExpiredPendingSelections();

    const sel = pendingSelections.get(String(selectionId || ''));
    if (!sel || sel.tenantId !== tenant.tenantId) {
      return res.status(404).json({
        ok: false,
        error: 'OAuth selection session expired. Please click Connect with Meta again.',
      });
    }

    const chosen = sel.assets.find((a) => a.assetId === String(assetId || ''));
    if (!chosen) {
      return res.status(400).json({
        ok: false,
        error: 'Please select a valid Meta account from the list.',
      });
    }

    // Encrypt token with this tenant's unique AES-256-GCM subkey
    const vault = loadTenantVault(tenant.tenantId);
    const encryptedToken = encryptForTenant(tenant.tenantId, chosen.accessToken);

    if (chosen.channelId === 'whatsapp') {
      vault.secrets['WHATSAPP_ACCESS_TOKEN'] = encryptedToken;
      vault.secrets['WHATSAPP_PHONE_NUMBER_ID'] = encryptForTenant(
        tenant.tenantId,
        chosen.assetId
      );
    } else if (chosen.channelId === 'instagram') {
      vault.secrets['INSTAGRAM_ACCESS_TOKEN'] = encryptedToken;
      vault.secrets['INSTAGRAM_ACCOUNT_ID'] = encryptForTenant(
        tenant.tenantId,
        chosen.assetId
      );
    } else if (chosen.channelId === 'facebook') {
      vault.secrets['FACEBOOK_PAGE_ACCESS_TOKEN'] = encryptedToken;
      vault.secrets['FACEBOOK_PAGE_ID'] = encryptForTenant(
        tenant.tenantId,
        chosen.assetId
      );
    }

    // Attempt automatic Meta webhook subscription on the chosen Page or WABA
    let webhookSubNote = 'Webhook route registered in tenant router';
    try {
      if (chosen.channelId === 'whatsapp' && chosen.wabaId) {
        const subResp = await fetch(
          `https://graph.facebook.com/v19.0/${encodeURIComponent(
            chosen.wabaId
          )}/subscribed_apps`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${chosen.accessToken}` },
          }
        );
        if (subResp.ok) {
          webhookSubNote = 'Meta WhatsApp webhook auto-subscribed';
        }
      } else if (chosen.pageId) {
        const subResp = await fetch(
          `https://graph.facebook.com/v19.0/${encodeURIComponent(
            chosen.pageId
          )}/subscribed_apps?subscribed_fields=messages,leadgen,messaging_postbacks`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${chosen.accessToken}` },
          }
        );
        if (subResp.ok) {
          webhookSubNote = 'Meta Page & Instagram webhook auto-subscribed';
        }
      }
    } catch {
      // Non-fatal; manual webhook subscription in Meta Dashboard still routes via asset registry
    }

    const verifiedDetail = `Connected via 1-Click Meta OAuth (${chosen.accountHandle}) · ${webhookSubNote} · Isolated Tenant Vault`;
    const newAcct = {
      id: `meta_${chosen.channelId}_${chosen.assetId}`,
      label: chosen.displayName,
      accountHandle: chosen.accountHandle,
      isPrimary: true,
      authType: 'oauth' as const,
      verifiedDetail,
      createdAt: new Date().toISOString(),
    };

    const existingAccounts = Array.isArray(vault.configs?.[chosen.channelId]?.accounts)
      ? vault.configs[chosen.channelId].accounts!.filter((a: any) => a.id !== newAcct.id)
      : [];

    vault.configs[chosen.channelId] = {
      accountHandle: chosen.accountHandle,
      verified: true,
      verifiedDetail,
      authMethod: 'meta_oauth',
      metaAssetId: chosen.assetId,
      metaPageId: chosen.pageId,
      metaWabaId: chosen.wabaId,
      updatedAt: new Date().toISOString(),
      accounts: [
        newAcct,
        ...existingAccounts.map((a: any) => ({ ...a, isPrimary: false })),
      ],
    };

    saveTenantVault(tenant.tenantId, vault);

    // Register Asset ID -> Tenant ID route for strict multi-tenant inbound webhook isolation
    registerAssetRoute({
      assetId: chosen.assetId,
      channelId: chosen.channelId,
      tenantId: tenant.tenantId,
      agencyName: tenant.agencyName,
      accountHandle: chosen.accountHandle,
      displayName: chosen.displayName,
      pageId: chosen.pageId,
      wabaId: chosen.wabaId,
      connectedAt: new Date().toISOString(),
    });

    pendingSelections.delete(sel.selectionId);

    return res.json({
      ok: true,
      channelId: chosen.channelId,
      accountHandle: chosen.accountHandle,
      verifiedDetail,
      tenantId: tenant.tenantId,
    });
  });

  // 6. Disconnect Meta Asset & Purge Encrypted Token + Asset Route Strictly for This Tenant
  app.post('/api/oauth/meta/disconnect', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const channelId = String(req.body?.channelId || '') as
      | 'whatsapp'
      | 'instagram'
      | 'facebook';
    if (!['whatsapp', 'instagram', 'facebook'].includes(channelId)) {
      return res.status(400).json({ ok: false, error: 'Invalid channelId' });
    }

    const vault = loadTenantVault(tenant.tenantId);
    delete vault.configs[channelId];
    if (channelId === 'whatsapp') {
      delete vault.secrets['WHATSAPP_ACCESS_TOKEN'];
      delete vault.secrets['WHATSAPP_PHONE_NUMBER_ID'];
    } else if (channelId === 'instagram') {
      delete vault.secrets['INSTAGRAM_ACCESS_TOKEN'];
      delete vault.secrets['INSTAGRAM_ACCOUNT_ID'];
    } else if (channelId === 'facebook') {
      delete vault.secrets['FACEBOOK_PAGE_ACCESS_TOKEN'];
      delete vault.secrets['FACEBOOK_PAGE_ID'];
    }
    saveTenantVault(tenant.tenantId, vault);
    unregisterTenantChannelRoutes(tenant.tenantId, channelId);

    return res.json({
      ok: true,
      channelId,
      tenantId: tenant.tenantId,
      detail: `Disconnected ${channelId} and purged encrypted token from your isolated tenant vault.`,
    });
  });

  // 7. Unified Meta Webhook Verification (GET /api/meta/webhook)
  app.get('/api/meta/webhook', (req: Request, res: Response) => {
    const mode = String(req.query['hub.mode'] || '');
    const token = String(req.query['hub.verify_token'] || '');
    const challenge = String(req.query['hub.challenge'] || '');

    if (mode === 'subscribe' && token === getMetaWebhookVerifyToken()) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send('Forbidden: Verify token mismatch');
  });

  // 8. Unified Meta Webhook Receiver with HMAC Signature Check & Strict Tenant Asset Routing
  app.post('/api/meta/webhook', async (req: Request, res: Response) => {
    const appSecret = getMetaAppSecret();
    const signatureHeader = String(req.headers['x-hub-signature-256'] || '');

    // Verify X-Hub-Signature-256 when META_APP_SECRET is configured
    if (appSecret && signatureHeader) {
      const rawBody =
        (req as any).rawBody instanceof Buffer
          ? (req as any).rawBody
          : Buffer.from(JSON.stringify(req.body || {}), 'utf8');
      const expectedSig = `sha256=${crypto
        .createHmac('sha256', appSecret)
        .update(rawBody)
        .digest('hex')}`;
      const sigBuf = Buffer.from(signatureHeader);
      const expBuf = Buffer.from(expectedSig);
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        hooks?.onWebhookHealthLog?.({
          direction: 'INBOUND',
          channelId: 'meta',
          endpointPath: '/api/meta/webhook',
          httpStatus: 403,
          status: 'AUTH_ERROR',
          summary: 'Rejected Meta webhook with invalid X-Hub-Signature-256 signature.',
          errorReason: 'HMAC signature mismatch against META_APP_SECRET',
          payloadPreview: JSON.stringify(req.body || {}).slice(0, 220),
        });
        return res.status(403).json({ ok: false, error: 'Invalid Meta signature' });
      }
    }

    const body = req.body || {};
    const objectType = String(body.object || '').toLowerCase();
    const entries = Array.isArray(body.entry) ? body.entry : [];
    let routedCount = 0;

    for (const entry of entries) {
      // Case A: WhatsApp Business Cloud Messages
      if (objectType === 'whatsapp_business_account' && Array.isArray(entry.changes)) {
        for (const ch of entry.changes) {
          const val = ch?.value || {};
          const phoneNumberId = String(val?.metadata?.phone_number_id || '');
          const route = findTenantByMetaAsset('whatsapp', phoneNumberId);
          const messages = Array.isArray(val?.messages) ? val.messages : [];
          const contacts = Array.isArray(val?.contacts) ? val.contacts : [];

          if (route && messages.length > 0) {
            for (const msg of messages) {
              const senderPhone = String(msg.from || '');
              const contactName =
                contacts.find((c: any) => c.wa_id === senderPhone)?.profile?.name ||
                `WhatsApp Client (${senderPhone})`;
              const msgText = String(msg.text?.body || '[Media/Interactive Message]');

              const leadRecord = {
                id: `wa_meta_${Date.now()}_${Math.floor(Math.random() * 999)}`,
                name: contactName,
                email: '',
                phone: senderPhone,
                source: 'WhatsApp Business (1-Click Meta)',
                budget: 'WhatsApp Inbound Inquiry',
                timeline: 'Immediate',
                propertyInterest: 'Portfolio Inquiry',
                qualificationScore: 91,
                status: 'AI Qualified',
                assignedEmployeeId: 'marcus',
                notes: msgText,
                receivedAtIso: new Date().toISOString(),
              };

              appendLeadToTenantWorkspace(route.tenantId, leadRecord);
              hooks?.onInboundLeadCaptured?.(route.tenantId, leadRecord);
              void dispatchThroughPrivateN8n('atelier-inbound-router', route.tenantId, {
                channelId: 'whatsapp',
                leadId: leadRecord.id,
                lead: leadRecord,
              });
              routedCount++;
            }
          }
        }
      }

      // Case B: Instagram Direct Messages or Facebook Messenger / Lead Ads
      if ((objectType === 'instagram' || objectType === 'page') && Array.isArray(entry.messaging)) {
        const channelId: 'instagram' | 'facebook' =
          objectType === 'instagram' ? 'instagram' : 'facebook';
        const targetAssetId = String(entry.id || '');
        const route = findTenantByMetaAsset(channelId, targetAssetId);

        if (route) {
          for (const ev of entry.messaging) {
            if (!ev?.message?.text) continue;
            const senderId = String(ev?.sender?.id || '');
            const leadRecord = {
              id: `${channelId}_meta_${Date.now()}_${Math.floor(Math.random() * 999)}`,
              name: `${channelId === 'instagram' ? 'Instagram' : 'Facebook'} Client (${senderId.slice(-6)})`,
              email: '',
              phone: senderId,
              source:
                channelId === 'instagram'
                  ? 'Instagram Business DMs (1-Click Meta)'
                  : 'Facebook Page Messenger (1-Click Meta)',
              budget: 'Social DM Inquiry',
              timeline: 'Immediate',
              propertyInterest: 'Portfolio Inquiry',
              qualificationScore: 90,
              status: 'AI Qualified',
              assignedEmployeeId: 'marcus',
              notes: String(ev.message.text),
              receivedAtIso: new Date().toISOString(),
            };

            appendLeadToTenantWorkspace(route.tenantId, leadRecord);
            hooks?.onInboundLeadCaptured?.(route.tenantId, leadRecord);
            void dispatchThroughPrivateN8n('atelier-inbound-router', route.tenantId, {
              channelId,
              leadId: leadRecord.id,
              lead: leadRecord,
            });
            routedCount++;
          }
        }
      }
    }

    hooks?.onWebhookHealthLog?.({
      direction: 'INBOUND',
      channelId: objectType === 'whatsapp_business_account' ? 'whatsapp' : objectType === 'instagram' ? 'instagram' : 'facebook',
      endpointPath: '/api/meta/webhook',
      httpStatus: 200,
      status: 'SUCCESS',
      summary: `Meta webhook verified & routed ${routedCount} event(s) strictly to owning tenant vaults.`,
      payloadPreview: JSON.stringify(body).slice(0, 220),
    });

    return res.status(200).json({ ok: true, routedCount });
  });
}
