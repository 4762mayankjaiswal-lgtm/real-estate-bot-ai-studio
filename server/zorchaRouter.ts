import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import {
  resolveRequestTenant,
  loadTenantVault,
  saveTenantVault,
  encryptForTenant,
  getTenantSecretPlain,
  getOrCreateZorchaWebhookToken,
  findTenantByZorchaToken,
  registerAssetRoute,
  appendLeadToTenantWorkspace,
} from './tenantStore.ts';
import { dispatchThroughPrivateN8n } from './n8nPrebuiltEngine.ts';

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

function normalizeInstagramHandle(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
    .replace(/\/.*$/, '')
    .replace(/^@+/, '');
  return cleaned ? `@${cleaned}` : '';
}

function pickFirstString(
  sources: Array<Record<string, any>>,
  keys: string[]
): string {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const key of keys) {
      const val = src[key];
      if (typeof val === 'string' && val.trim()) return val.trim();
      if (typeof val === 'number' && !Number.isNaN(val)) return String(val);
    }
  }
  return '';
}

export interface ZorchaParsedPayload {
  igUsername: string;
  name: string;
  email: string;
  phone: string;
  message: string;
  triggerType: string;
  keyword: string;
  flowName: string;
  postUrl: string;
  igUserId: string;
  budget: string;
  propertyInterest: string;
  timeline: string;
}

export function parseZorchaPayload(rawBody: Record<string, any>): ZorchaParsedPayload {
  const sources: Array<Record<string, any>> = [
    rawBody,
    rawBody?.data,
    rawBody?.contact,
    rawBody?.lead,
    rawBody?.subscriber,
    rawBody?.user,
    rawBody?.form_data,
    rawBody?.formData,
    rawBody?.fields,
    rawBody?.payload,
  ].filter((item) => item && typeof item === 'object');

  const rawUsername = pickFirstString(sources, [
    'instagram_username',
    'ig_username',
    'instagram_handle',
    'ig_handle',
    'username',
    'handle',
    'sender_username',
    'account_username',
  ]);
  const igUsername = normalizeInstagramHandle(rawUsername);

  const firstName = pickFirstString(sources, ['first_name', 'firstName']);
  const lastName = pickFirstString(sources, ['last_name', 'lastName']);
  const combinedName = [firstName, lastName].filter(Boolean).join(' ').trim();

  const name =
    pickFirstString(sources, [
      'name',
      'full_name',
      'fullName',
      'subscriber_name',
      'contact_name',
      'lead_name',
      'sender_name',
      'pushname',
    ]) ||
    combinedName ||
    igUsername;

  const email = pickFirstString(sources, [
    'email',
    'buyer_email',
    'contact_email',
    'user_email',
    'email_address',
  ]);

  const phone = pickFirstString(sources, [
    'phone',
    'phone_number',
    'mobile',
    'mobile_number',
    'whatsapp',
    'whatsapp_number',
    'whatsapp_phone',
    'contact_phone',
  ]);

  const commentText = pickFirstString(sources, ['comment', 'comment_text', 'reel_comment']);
  const dmText = pickFirstString(sources, [
    'message',
    'dm_text',
    'last_message',
    'text',
    'body',
    'notes',
    'inquiry',
    'reply',
  ]);
  const message = dmText || commentText;

  const triggerType =
    pickFirstString(sources, ['trigger_type', 'trigger', 'event_type', 'event']) ||
    (commentText ? 'Comment-to-DM' : 'Instagram DM');

  const keyword = pickFirstString(sources, ['keyword', 'trigger_keyword', 'matched_keyword']);
  const flowName = pickFirstString(sources, [
    'flow_name',
    'automation_name',
    'workflow_name',
    'campaign_name',
  ]);
  const postUrl = pickFirstString(sources, ['post_url', 'reel_url', 'media_url', 'permalink']);
  const igUserId = pickFirstString(sources, [
    'ig_user_id',
    'instagram_id',
    'subscriber_id',
    'sender_id',
    'user_id',
    'psid',
    'igsid',
  ]);

  const budget = pickFirstString(sources, ['budget', 'price_range', 'max_budget']);
  const propertyInterest = pickFirstString(sources, [
    'propertyInterest',
    'property_interest',
    'listing',
    'listing_title',
    'property',
    'project_name',
    'location',
  ]);
  const timeline = pickFirstString(sources, ['timeline', 'timeframe', 'move_in']);

  return {
    igUsername,
    name,
    email,
    phone,
    message,
    triggerType,
    keyword,
    flowName,
    postUrl,
    igUserId,
    budget,
    propertyInterest,
    timeline,
  };
}

function buildZorchaLeadRecord(
  parsed: ZorchaParsedPayload,
  accountHandle: string,
  defaultFlowName?: string
) {
  const effectiveFlow = parsed.flowName || defaultFlowName || '';
  const contactNotesParts: string[] = [];
  if (parsed.igUsername) contactNotesParts.push(`IG: ${parsed.igUsername}`);
  if (parsed.triggerType) contactNotesParts.push(`Trigger: ${parsed.triggerType}`);
  if (parsed.keyword) contactNotesParts.push(`Keyword: "${parsed.keyword}"`);
  if (effectiveFlow) contactNotesParts.push(`Zorcha Flow: ${effectiveFlow}`);
  if (parsed.postUrl) contactNotesParts.push(`Post: ${parsed.postUrl}`);
  if (parsed.igUserId) contactNotesParts.push(`IGSID: ${parsed.igUserId}`);

  const headerLine = contactNotesParts.length > 0 ? `[${contactNotesParts.join(' · ')}]` : '';
  const fullNotes = [headerLine, parsed.message]
    .filter(Boolean)
    .join(' ')
    .trim() || `Captured from Zorcha Instagram Automation (${accountHandle || '@instagram'}).`;

  const displayIdentifier = parsed.phone || parsed.igUsername || parsed.igUserId || 'Not provided';

  return {
    id: `ig_zorcha_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: parsed.name || parsed.igUsername || 'Instagram Zorcha Lead',
    email: parsed.email || 'instagram-dm@zorcha-lead.com',
    phone: displayIdentifier,
    source: 'Instagram (Zorcha)',
    budget: parsed.budget || 'Instagram DM Inquiry',
    timeline: parsed.timeline || 'Immediate',
    propertyInterest:
      (parsed.propertyInterest || parsed.message || 'Instagram Portfolio Inquiry')
        .slice(0, 120)
        .trim(),
    qualificationScore: parsed.phone || parsed.email ? 94 : 88,
    status: 'AI Qualified',
    assignedEmployeeId: 'marcus',
    notes: fullNotes,
    websiteDomain: accountHandle ? `Zorcha (${accountHandle})` : 'Zorcha Instagram',
    receivedAtIso: new Date().toISOString(),
  };
}

export function registerZorchaInstagramRoutes(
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
      receivedKeys?: string[];
      expectedKeys?: string[];
    }) => void;
  }
) {
  // Per-tenant Zorcha event counter (in-memory session telemetry)
  const tenantEventCounts = new Map<string, number>();

  // 1. Get Zorcha for Instagram Connection Status & Unique Tenant Webhook URL
  app.get('/api/integrations/zorcha/status', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const baseUrl = resolveBaseUrl(req);
    const token = getOrCreateZorchaWebhookToken(tenant.tenantId, tenant.agencyName);
    const vault = loadTenantVault(tenant.tenantId);
    const zorchaCfg = vault.configs?.zorcha_instagram;

    const hasWebhookSecret = Boolean(getTenantSecretPlain(tenant.tenantId, 'ZORCHA_WEBHOOK_SECRET'));
    const hasApiKey = Boolean(getTenantSecretPlain(tenant.tenantId, 'ZORCHA_API_KEY'));
    const outboundWebhookUrl =
      zorchaCfg?.zorchaOutboundWebhookUrl ||
      zorchaCfg?.webhookUrl ||
      getTenantSecretPlain(tenant.tenantId, 'ZORCHA_OUTBOUND_WEBHOOK_URL') ||
      '';

    return res.json({
      ok: true,
      tenantId: tenant.tenantId,
      agencyName: tenant.agencyName,
      connected: Boolean(zorchaCfg?.verified && zorchaCfg?.accountHandle),
      instagramHandle: zorchaCfg?.accountHandle || '',
      flowName: zorchaCfg?.zorchaFlowName || '',
      inboundWebhookUrl: `${baseUrl}/api/webhooks/zorcha/instagram/${token}`,
      webhookToken: token,
      hasWebhookSecret,
      hasApiKey,
      outboundWebhookUrl,
      verifiedDetail: zorchaCfg?.verifiedDetail || '',
      updatedAt: zorchaCfg?.updatedAt || null,
      recentEventsCount: tenantEventCounts.get(tenant.tenantId) || 0,
    });
  });

  // 2. Connect / Update Zorcha for Instagram (Strictly Scoped to Active Tenant Vault)
  app.post('/api/integrations/zorcha/connect', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const baseUrl = resolveBaseUrl(req);
    const {
      instagramHandle,
      flowName,
      webhookSecret,
      outboundWebhookUrl,
      apiKey,
      skipOutboundPing,
    } = req.body || {};

    const normalizedHandle = normalizeInstagramHandle(String(instagramHandle || ''));
    if (!normalizedHandle) {
      return res.status(400).json({
        ok: false,
        error: 'Enter your Instagram Business @handle (for example @yourbrokerage) to connect Zorcha.',
      });
    }

    const cleanFlowName = String(flowName || '').trim().slice(0, 100);
    const cleanOutboundUrl = String(outboundWebhookUrl || '').trim();
    const cleanSecret = String(webhookSecret || '').trim();
    const cleanApiKey = String(apiKey || '').trim();

    if (cleanOutboundUrl) {
      if (!cleanOutboundUrl.startsWith('http://') && !cleanOutboundUrl.startsWith('https://')) {
        return res.status(400).json({
          ok: false,
          error: 'Zorcha Outbound Webhook URL must start with https:// or http://.',
        });
      }
      const reqHost = String(req.headers.host || '').toLowerCase();
      if (
        cleanOutboundUrl.includes('/api/webhooks/') ||
        (reqHost && cleanOutboundUrl.toLowerCase().includes(reqHost))
      ) {
        return res.status(400).json({
          ok: false,
          error:
            'The Outbound Webhook URL must be an external Zorcha / Make / n8n endpoint, not this CRM inbound receiver URL.',
        });
      }

      if (!skipOutboundPing) {
        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (cleanApiKey) headers['Authorization'] = `Bearer ${cleanApiKey}`;
          if (cleanSecret) headers['X-Zorcha-Secret'] = cleanSecret;

          const pingResp = await fetch(cleanOutboundUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              event: 'atelier_zorcha_verification_ping',
              provider: 'zorcha',
              channelId: 'instagram',
              instagram_handle: normalizedHandle,
              flow_name: cleanFlowName || 'Zorcha Instagram Automation',
              timestamp: new Date().toISOString(),
            }),
          });

          if (!pingResp.ok) {
            hooks?.onWebhookHealthLog?.({
              direction: 'VERIFY_PING',
              channelId: 'instagram',
              endpointPath: cleanOutboundUrl,
              httpStatus: pingResp.status,
              status: 'NETWORK_ERROR',
              summary: `Zorcha outbound webhook ping returned HTTP ${pingResp.status}`,
              errorReason: `Target endpoint returned HTTP ${pingResp.status}`,
              payloadPreview: JSON.stringify({ instagram_handle: normalizedHandle }).slice(0, 220),
            });
            return res.status(400).json({
              ok: false,
              error: `Zorcha Outbound Webhook URL responded with HTTP ${pingResp.status}. Verify the URL is active in Zorcha/Make/n8n or leave Outbound URL blank for Inbound-Only lead capture.`,
            });
          }
        } catch (err: any) {
          return res.status(400).json({
            ok: false,
            error: `Could not reach Zorcha Outbound Webhook URL: ${err?.message || 'Network error'}`,
          });
        }
      }
    }

    const token = getOrCreateZorchaWebhookToken(tenant.tenantId, tenant.agencyName);
    const vault = loadTenantVault(tenant.tenantId);

    if (cleanSecret) {
      vault.secrets['ZORCHA_WEBHOOK_SECRET'] = encryptForTenant(tenant.tenantId, cleanSecret);
    }
    if (cleanApiKey) {
      vault.secrets['ZORCHA_API_KEY'] = encryptForTenant(tenant.tenantId, cleanApiKey);
    }
    if (cleanOutboundUrl) {
      vault.secrets['ZORCHA_OUTBOUND_WEBHOOK_URL'] = encryptForTenant(
        tenant.tenantId,
        cleanOutboundUrl
      );
    } else if (outboundWebhookUrl === '') {
      delete vault.secrets['ZORCHA_OUTBOUND_WEBHOOK_URL'];
    }

    const hasSecretNow = Boolean(vault.secrets['ZORCHA_WEBHOOK_SECRET']);
    const verifiedDetail = `Connected via Zorcha for Instagram (${normalizedHandle})${
      cleanFlowName ? ` · Flow: ${cleanFlowName}` : ''
    }${cleanOutboundUrl ? ' · 2-Way Outbound Sync' : ' · Inbound Webhook Active'}${
      hasSecretNow ? ' · Secret Verified' : ''
    }`;

    const nowIso = new Date().toISOString();

    vault.configs.zorcha_instagram = {
      accountHandle: normalizedHandle,
      webhookUrl: cleanOutboundUrl || undefined,
      zorchaOutboundWebhookUrl: cleanOutboundUrl || undefined,
      zorchaWebhookToken: token,
      zorchaFlowName: cleanFlowName || undefined,
      verified: true,
      verifiedDetail,
      authMethod: 'zorcha',
      updatedAt: nowIso,
    };

    // Merge cleanly into vault.configs.instagram so Meta OAuth accounts & Zorcha coexist without overwriting each other
    const existingIgCfg = vault.configs.instagram;
    const existingAccounts = Array.isArray(existingIgCfg?.accounts)
      ? existingIgCfg.accounts.filter((a: any) => a.id !== 'zorcha_instagram')
      : [];

    const zorchaAccount = {
      id: 'zorcha_instagram',
      label: `Zorcha Instagram (${normalizedHandle})`,
      accountHandle: normalizedHandle,
      webhookUrl: cleanOutboundUrl || undefined,
      isPrimary: existingAccounts.length === 0,
      authType: 'webhook' as const,
      verifiedDetail,
      createdAt: nowIso,
    };

    vault.configs.instagram = {
      ...(existingIgCfg || {}),
      accountHandle: existingIgCfg?.accountHandle || normalizedHandle,
      webhookUrl: cleanOutboundUrl || existingIgCfg?.webhookUrl,
      verified: true,
      verifiedDetail: existingIgCfg?.authMethod === 'meta_oauth'
        ? `${existingIgCfg.verifiedDetail} + Zorcha (${normalizedHandle})`
        : verifiedDetail,
      authMethod: existingIgCfg?.authMethod === 'meta_oauth' ? 'meta_oauth' : 'zorcha',
      zorchaWebhookToken: token,
      zorchaFlowName: cleanFlowName || undefined,
      zorchaOutboundWebhookUrl: cleanOutboundUrl || undefined,
      updatedAt: nowIso,
      accounts: [zorchaAccount, ...existingAccounts],
    };

    saveTenantVault(tenant.tenantId, vault);

    registerAssetRoute({
      assetId: `zorcha:${token}`,
      channelId: 'instagram',
      tenantId: tenant.tenantId,
      agencyName: tenant.agencyName,
      accountHandle: normalizedHandle,
      displayName: `Zorcha Instagram (${normalizedHandle})`,
      connectedAt: nowIso,
    });

    return res.json({
      ok: true,
      connected: true,
      instagramHandle: normalizedHandle,
      flowName: cleanFlowName,
      inboundWebhookUrl: `${baseUrl}/api/webhooks/zorcha/instagram/${token}`,
      outboundWebhookUrl: cleanOutboundUrl,
      hasWebhookSecret: hasSecretNow,
      hasApiKey: Boolean(vault.secrets['ZORCHA_API_KEY']),
      verifiedDetail,
      updatedAt: nowIso,
    });
  });

  // 3. Disconnect Zorcha for Instagram (Preserves Meta OAuth if also connected)
  app.post('/api/integrations/zorcha/disconnect', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const vault = loadTenantVault(tenant.tenantId);

    delete vault.secrets['ZORCHA_WEBHOOK_SECRET'];
    delete vault.secrets['ZORCHA_API_KEY'];
    delete vault.secrets['ZORCHA_OUTBOUND_WEBHOOK_URL'];

    if (vault.configs.zorcha_instagram) {
      vault.configs.zorcha_instagram = {
        zorchaWebhookToken: vault.configs.zorcha_instagram.zorchaWebhookToken,
        verified: false,
        authMethod: 'zorcha',
        updatedAt: new Date().toISOString(),
      };
    }

    if (vault.configs.instagram) {
      const remaining = Array.isArray(vault.configs.instagram.accounts)
        ? vault.configs.instagram.accounts.filter((a: any) => a.id !== 'zorcha_instagram')
        : [];
      if (remaining.length > 0) {
        const primary = remaining[0];
        vault.configs.instagram = {
          ...vault.configs.instagram,
          accountHandle: primary.accountHandle || vault.configs.instagram.accountHandle,
          verifiedDetail: primary.verifiedDetail || vault.configs.instagram.verifiedDetail,
          zorchaFlowName: undefined,
          zorchaOutboundWebhookUrl: undefined,
          accounts: remaining.map((a: any, i: number) => ({ ...a, isPrimary: i === 0 })),
          updatedAt: new Date().toISOString(),
        };
      } else if (vault.configs.instagram.authMethod === 'zorcha') {
        delete vault.configs.instagram;
      }
    }

    saveTenantVault(tenant.tenantId, vault);

    return res.json({
      ok: true,
      detail: 'Disconnected Zorcha for Instagram and removed Zorcha credentials from your isolated tenant vault.',
    });
  });

  // 4. Send a Live End-to-End Zorcha Test Event into This Tenant's Workspace
  app.post('/api/integrations/zorcha/test', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const token = getOrCreateZorchaWebhookToken(tenant.tenantId, tenant.agencyName);
    const vault = loadTenantVault(tenant.tenantId);
    const zorchaCfg = vault.configs?.zorcha_instagram;
    const handle = zorchaCfg?.accountHandle || normalizeInstagramHandle(req.body?.instagramHandle || '') || '@atelier_luxury';
    const flowName = zorchaCfg?.zorchaFlowName || 'Comment-to-DM Property Inquiry';

    const samplePayload = {
      instagram_username: String(req.body?.testUsername || '@ananya_kapoor').trim(),
      name: String(req.body?.testName || 'Ananya Kapoor').trim(),
      email: String(req.body?.testEmail || 'ananya.kapoor@example.com').trim(),
      phone: String(req.body?.testPhone || '+91 98204 51290').trim(),
      trigger_type: 'Comment-to-DM',
      keyword: String(req.body?.testKeyword || 'BROCHURE').trim(),
      flow_name: flowName,
      message:
        String(req.body?.testMessage || '').trim() ||
        'Commented "BROCHURE" on Villa Solaris Reel and requested pricing & private viewing slots.',
      property_interest: 'Villa Solaris Promontory',
      budget: '$6,500,000',
    };

    const parsed = parseZorchaPayload(samplePayload);
    const leadRecord = buildZorchaLeadRecord(parsed, handle, flowName);

    appendLeadToTenantWorkspace(tenant.tenantId, leadRecord);
    hooks?.onInboundLeadCaptured?.(tenant.tenantId, leadRecord);
    tenantEventCounts.set(tenant.tenantId, (tenantEventCounts.get(tenant.tenantId) || 0) + 1);

    void dispatchThroughPrivateN8n('atelier-inbound-router', tenant.tenantId, {
      channelId: 'instagram',
      provider: 'zorcha',
      leadId: leadRecord.id,
      lead: leadRecord,
    });

    hooks?.onWebhookHealthLog?.({
      direction: 'INBOUND',
      channelId: 'instagram',
      endpointPath: `POST /api/webhooks/zorcha/instagram/${token.slice(0, 10)}...`,
      httpStatus: 200,
      status: 'SUCCESS',
      summary: `Zorcha test lead "${leadRecord.name}" (${parsed.igUsername}) synced to ${tenant.agencyName}`,
      payloadPreview: JSON.stringify(samplePayload).slice(0, 260),
      receivedKeys: Object.keys(samplePayload),
    });

    return res.json({
      ok: true,
      lead: leadRecord,
      message: `Test Zorcha Instagram lead "${leadRecord.name}" (${parsed.igUsername}) delivered to your private CRM table.`,
    });
  });

  // 5. CORS Preflight for Zorcha Flow Builder Webhook Action
  app.options(['/api/webhooks/zorcha/instagram/:token', '/api/webhooks/zorcha/instagram'], (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Zorcha-Secret, X-Webhook-Secret'
    );
    return res.sendStatus(204);
  });

  // 6. Health Ping (GET) for Zorcha Webhook Validation Checks
  app.get('/api/webhooks/zorcha/instagram/:token', (req: Request, res: Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const token = String(req.params.token || '').trim();
    const route = findTenantByZorchaToken(token);
    if (!route) {
      return res.status(404).json({ ok: false, error: 'Unknown Zorcha webhook token.' });
    }
    return res.json({
      ok: true,
      provider: 'zorcha',
      channel: 'instagram',
      status: 'ready',
      accountHandle: route.accountHandle,
    });
  });

  // 7. Live Zorcha Flow Builder Inbound Webhook Receiver (Per-Tenant Strictly Isolated)
  const handleZorchaInbound = async (req: Request, res: Response) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const token = String(
      req.params.token ||
        req.query.token ||
        req.headers['x-zorcha-token'] ||
        ''
    ).trim();

    const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
    const receivedKeys = Object.keys(rawBody);
    const expectedKeys = [
      'instagram_username (or ig_username / username)',
      'name (or full_name / first_name)',
      'phone (or mobile / whatsapp)',
      'email',
      'message (or dm_text / comment_text)',
      'keyword (optional)',
      'flow_name (optional)',
    ];

    const route = token ? findTenantByZorchaToken(token) : undefined;
    if (!route) {
      hooks?.onWebhookHealthLog?.({
        direction: 'INBOUND',
        channelId: 'instagram',
        endpointPath: `POST ${req.path}`,
        httpStatus: 404,
        status: 'AUTH_ERROR',
        summary: 'Rejected Zorcha webhook: missing or unknown tenant token in URL.',
        errorReason: 'Copy your exact tenant Zorcha Webhook URL from Integrations -> Instagram -> Zorcha.',
        payloadPreview: JSON.stringify(rawBody).slice(0, 220),
        receivedKeys,
        expectedKeys,
      });
      return res.status(404).json({
        ok: false,
        error:
          'Unknown or missing Zorcha tenant webhook token. Copy your private Zorcha Webhook URL from Atelier CRM -> Integrations -> Zorcha for Instagram.',
      });
    }

    // Verify optional per-tenant X-Zorcha-Secret if configured in that tenant's vault
    const expectedSecret = getTenantSecretPlain(route.tenantId, 'ZORCHA_WEBHOOK_SECRET');
    if (expectedSecret) {
      const authHeader = String(req.headers['authorization'] || '').trim();
      const bearerSecret = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
      const providedSecret = String(
        req.headers['x-zorcha-secret'] ||
          req.headers['x-webhook-secret'] ||
          bearerSecret ||
          rawBody.secret ||
          rawBody.webhookSecret ||
          req.query.secret ||
          ''
      ).trim();

      const providedBuf = Buffer.from(providedSecret);
      const expectedBuf = Buffer.from(expectedSecret);
      const matches =
        providedBuf.length === expectedBuf.length &&
        crypto.timingSafeEqual(providedBuf, expectedBuf);

      if (!matches) {
        hooks?.onWebhookHealthLog?.({
          direction: 'INBOUND',
          channelId: 'instagram',
          endpointPath: `POST /api/webhooks/zorcha/instagram/${token.slice(0, 10)}...`,
          httpStatus: 401,
          status: 'AUTH_ERROR',
          summary: 'Rejected Zorcha webhook: invalid X-Zorcha-Secret header.',
          errorReason: 'Provided X-Zorcha-Secret header does not match this tenant vault secret.',
          payloadPreview: JSON.stringify(rawBody).slice(0, 220),
          receivedKeys,
          expectedKeys,
        });
        return res.status(401).json({
          ok: false,
          error: 'Unauthorized: X-Zorcha-Secret mismatch.',
        });
      }
    }

    const parsed = parseZorchaPayload(rawBody);

    // Handle Zorcha "Test Webhook" ping gracefully even if empty or minimal
    if (
      !parsed.name &&
      !parsed.igUsername &&
      !parsed.email &&
      !parsed.phone &&
      !parsed.message
    ) {
      if (rawBody.test === true || rawBody.ping === true || rawBody.event === 'test') {
        hooks?.onWebhookHealthLog?.({
          direction: 'VERIFY_PING',
          channelId: 'instagram',
          endpointPath: `POST /api/webhooks/zorcha/instagram/${token.slice(0, 10)}...`,
          httpStatus: 200,
          status: 'SUCCESS',
          summary: `Zorcha test ping verified for ${route.accountHandle}`,
          payloadPreview: JSON.stringify(rawBody).slice(0, 220),
          receivedKeys,
          expectedKeys,
        });
        return res.status(200).json({
          ok: true,
          verified: true,
          message: 'Zorcha Instagram webhook endpoint verified.',
        });
      }

      hooks?.onWebhookHealthLog?.({
        direction: 'INBOUND',
        channelId: 'instagram',
        endpointPath: `POST /api/webhooks/zorcha/instagram/${token.slice(0, 10)}...`,
        httpStatus: 400,
        status: 'PAYLOAD_ERROR',
        summary: 'Zorcha webhook payload missing contact fields.',
        errorReason:
          'Send at least one of instagram_username, name, phone, email, or message in your Zorcha Flow Builder Webhook Action JSON body.',
        payloadPreview: JSON.stringify(rawBody).slice(0, 220),
        receivedKeys,
        expectedKeys,
      });

      return res.status(400).json({
        ok: false,
        error:
          'Payload must include at least one of instagram_username, name, phone, email, or message.',
        receivedKeys,
        expectedKeys,
      });
    }

    const tenantVault = loadTenantVault(route.tenantId);
    const defaultFlowName = tenantVault.configs?.zorcha_instagram?.zorchaFlowName;
    const leadRecord = buildZorchaLeadRecord(parsed, route.accountHandle, defaultFlowName);

    appendLeadToTenantWorkspace(route.tenantId, leadRecord);
    hooks?.onInboundLeadCaptured?.(route.tenantId, leadRecord);
    tenantEventCounts.set(route.tenantId, (tenantEventCounts.get(route.tenantId) || 0) + 1);

    void dispatchThroughPrivateN8n('atelier-inbound-router', route.tenantId, {
      channelId: 'instagram',
      provider: 'zorcha',
      leadId: leadRecord.id,
      lead: leadRecord,
    });

    hooks?.onWebhookHealthLog?.({
      direction: 'INBOUND',
      channelId: 'instagram',
      endpointPath: `POST /api/webhooks/zorcha/instagram/${token.slice(0, 10)}...`,
      httpStatus: 200,
      status: 'SUCCESS',
      summary: `Zorcha captured "${leadRecord.name}"${
        parsed.igUsername ? ` (${parsed.igUsername})` : ''
      } into ${route.agencyName}`,
      payloadPreview: JSON.stringify(rawBody).slice(0, 260),
      receivedKeys,
      expectedKeys,
    });

    return res.status(200).json({
      ok: true,
      leadId: leadRecord.id,
      lead: leadRecord,
      routedToTenant: route.agencyName,
      message: `Instagram lead "${leadRecord.name}" captured via Zorcha and routed to AI Lead Manager.`,
    });
  };

  app.post('/api/webhooks/zorcha/instagram/:token', handleZorchaInbound);
  app.post('/api/webhooks/zorcha/instagram', handleZorchaInbound);
}
