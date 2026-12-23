import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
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
  unregisterTenantChannelRoutes,
} from './tenantStore.ts';
import type { LeadIntakeRouterDeps } from './leadIntakeWhatsappRouter.ts';
import {
  getNangoSecretKey,
  disconnectTenantNangoByProvider,
  getTenantNangoInstagramConnection,
  getTenantNangoFacebookConnection,
  fetchInstagramInboxViaNangoProxy,
  fetchInstagramMediaViaNangoProxy,
  sendInstagramDmViaNangoProxy,
  replyInstagramCommentViaNangoProxy,
} from './nangoRouter.ts';
import { classifyMessagesBatch } from './messageClassifier.ts';
import {
  buildPropertyContextForPrompt,
  ensureReplyIncludesPropertyDetails,
  formatFullPropertyDossierText,
  matchPropertiesWithFullDetails,
  selectPropertiesForInquiry,
} from './propertyDetailsHelper.ts';

const GRAPH_VERSION = 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

interface InstagramActivityItem {
  id: string;
  type: 'dm_outbound' | 'dm_inbound' | 'comment_reply';
  recipient: string;
  body: string;
  timestamp: string;
}

function sanitizeText(val: unknown, maxLen = 600): string {
  return String(val ?? '')
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, maxLen);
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

function resolveAiCredentialsForInstagram(
  tenantId: string,
  deps: LeadIntakeRouterDeps,
  headers?: Record<string, any>
): {
  provider: string;
  model: string;
  apiKey: string;
  customBaseUrl: string;
} | null {
  const tenantVault = loadTenantVault(tenantId);
  const explicitKey = String(headers?.['x-llm-api-key'] || '').trim();
  if (explicitKey) {
    return {
      provider: String(headers?.['x-llm-provider'] || tenantVault.llmProvider || 'openai'),
      model: String(headers?.['x-llm-model'] || tenantVault.llmModel || 'gpt-4o-mini'),
      apiKey: explicitKey,
      customBaseUrl: String(headers?.['x-llm-base-url'] || tenantVault.llmBaseUrl || ''),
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
      model: 'gemini-4-hydrogen',
      apiKey: serverGeminiKey,
      customBaseUrl: '',
    };
  }

  return null;
}

function getTenantInstagramCredentials(tenantId: string): {
  accessToken: string;
  igAccountId: string;
  pageId: string;
  accountHandle: string;
  authMethod: string;
} | null {
  const vault = loadTenantVault(tenantId) as any;
  const cfg = vault.configs?.instagram;
  const accessToken = getTenantSecretPlain(tenantId, 'INSTAGRAM_ACCESS_TOKEN');
  if (!accessToken || !cfg?.verified) return null;

  const igAccountId =
    getTenantSecretPlain(tenantId, 'INSTAGRAM_ACCOUNT_ID') ||
    String(cfg.metaAssetId || '');
  const pageId = String(cfg.metaPageId || '');
  return {
    accessToken,
    igAccountId,
    pageId,
    accountHandle: String(cfg.accountHandle || ''),
    authMethod: String(cfg.authMethod || 'direct_token'),
  };
}

function appendInstagramActivity(
  tenantId: string,
  entry: InstagramActivityItem
) {
  const vault = loadTenantVault(tenantId) as any;
  vault.configs = vault.configs || {};
  const settings = vault.configs.instagram_settings || {};
  const prev: InstagramActivityItem[] = Array.isArray(settings.recentActivity)
    ? settings.recentActivity
    : [];
  vault.configs.instagram_settings = {
    ...settings,
    recentActivity: [entry, ...prev].slice(0, 20),
    updatedAt: new Date().toISOString(),
  };
  saveTenantVault(tenantId, vault);
}

function matchTopPropertiesSimple(queryText: string, properties: any[]) {
  return matchPropertiesWithFullDetails(queryText, properties, '', 3);
}

export function registerInstagramChannelRoutes(
  app: Express,
  deps: LeadIntakeRouterDeps
) {
  // 1. Instagram Connection Status & Settings (Never exposes tokens)
  app.get('/api/instagram/status', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const vault = loadTenantVault(tenant.tenantId) as any;
    const cfg = vault.configs?.instagram || {};
    const settings = vault.configs?.instagram_settings || {};
    const hasToken = Boolean(
      getTenantSecretPlain(tenant.tenantId, 'INSTAGRAM_ACCESS_TOKEN')
    );
    const directConnected = Boolean(cfg.verified && cfg.accountHandle && hasToken);

    const nangoConns: any[] = Array.isArray(vault.configs?.nango_connections?.accounts)
      ? vault.configs.nango_connections.accounts
      : [];
    const nangoIgConn =
      (vault.configs?.nango_instagram?.verified ? vault.configs.nango_instagram : null) ||
      nangoConns.find((c: any) =>
        `${c.providerConfigKey || ''} ${c.provider || ''}`.toLowerCase().includes('instagram')
      );
    const nangoConnected = Boolean(nangoIgConn);
    const connected = directConnected || nangoConnected;

    const metaAppId = String(
      getTenantSecretPlain('admin_default', 'META_APP_ID') ||
        process.env.META_APP_ID ||
        ''
    ).trim();
    const metaAppSecret = String(
      getTenantSecretPlain('admin_default', 'META_APP_SECRET') ||
        process.env.META_APP_SECRET ||
        ''
    ).trim();
    const baseUrl = resolveAppBaseUrl(req);

    res.json({
      ok: true,
      connected,
      accountHandle: directConnected
        ? String(cfg.accountHandle || '')
        : nangoConnected
        ? String(nangoIgConn?.accountHandle || 'Instagram')
        : '',
      igAccountId: directConnected
        ? String(cfg.metaAssetId || '')
        : nangoConnected
        ? String(nangoIgConn?.connectionId || '')
        : '',
      pageId: directConnected ? String(cfg.metaPageId || '') : '',
      authMethod: directConnected
        ? String(cfg.authMethod || 'direct_token')
        : nangoConnected
        ? 'nango'
        : null,
      verifiedDetail: directConnected
        ? String(cfg.verifiedDetail || '')
        : nangoConnected
        ? String(nangoIgConn?.verifiedDetail || 'Connected via Nango')
        : '',
      nangoConfigured: Boolean(getNangoSecretKey()),
      metaOAuthConfigured: Boolean(metaAppId && metaAppSecret),
      callbackUrl: `${baseUrl}/api/oauth/meta/callback`,
      webhookUrl: `${baseUrl}/api/meta/webhook`,
      webhookVerifyToken: String(
        getTenantSecretPlain('admin_default', 'META_WEBHOOK_VERIFY_TOKEN') ||
          process.env.META_WEBHOOK_VERIFY_TOKEN ||
          'atelier_meta_verify_2026'
      ).trim(),
      autoReplyEnabled: Boolean(settings.autoReplyEnabled),
      autoReplyComments: Boolean(settings.autoReplyComments),
      assistantPrompt: String(settings.assistantPrompt || ''),
      recentActivity: Array.isArray(settings.recentActivity)
        ? settings.recentActivity.slice(0, 15)
        : [],
    });
  });

  // 2. Direct Connect via Verified Meta Page / Instagram Business Token
  app.post('/api/instagram/connect-token', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const accessToken = String(req.body?.accessToken || '').trim();
      const explicitIgId = sanitizeText(req.body?.igAccountId, 60);

      if (!accessToken || accessToken.length < 20) {
        return res.status(400).json({
          ok: false,
          error:
            'Paste a valid Meta Page or Instagram Business access token from developers.facebook.com.',
        });
      }

      let resolvedIgId = explicitIgId;
      let resolvedPageId = '';
      let resolvedHandle = '';
      let resolvedDisplayName = '';

      if (explicitIgId) {
        const igRes = await fetch(
          `${GRAPH_BASE}/${encodeURIComponent(
            explicitIgId
          )}?fields=id,username,name&access_token=${encodeURIComponent(
            accessToken
          )}`
        );
        const igData = (await igRes.json().catch(() => ({}))) as any;
        if (!igRes.ok || !igData?.id) {
          throw new Error(
            igData?.error?.message ||
              'Meta Graph API rejected this token or Instagram Business Account ID.'
          );
        }
        resolvedIgId = String(igData.id);
        resolvedHandle = igData.username
          ? `@${String(igData.username).replace(/^@/, '')}`
          : String(igData.name || igData.id);
        resolvedDisplayName = String(igData.name || resolvedHandle);
      } else {
        // First try discovering via linked Facebook Pages (/me/accounts)
        const pagesRes = await fetch(
          `${GRAPH_BASE}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}&access_token=${encodeURIComponent(
            accessToken
          )}`
        );
        const pagesData = (await pagesRes.json().catch(() => ({}))) as any;
        const pages = Array.isArray(pagesData?.data) ? pagesData.data : [];
        const matchedPage = pages.find(
          (pg: any) => pg?.instagram_business_account?.id
        );

        if (matchedPage?.instagram_business_account?.id) {
          const ig = matchedPage.instagram_business_account;
          resolvedIgId = String(ig.id);
          resolvedPageId = String(matchedPage.id);
          resolvedHandle = ig.username
            ? `@${String(ig.username).replace(/^@/, '')}`
            : String(ig.name || ig.id);
          resolvedDisplayName = `${resolvedHandle} (${matchedPage.name})`;
          if (matchedPage.access_token) {
            setTenantSecretPlain(
              tenant.tenantId,
              'FACEBOOK_PAGE_TOKEN',
              String(matchedPage.access_token)
            );
            setTenantSecretPlain(
              tenant.tenantId,
              'FACEBOOK_PAGE_ID',
              resolvedPageId
            );
          }
          // Auto-link Facebook Page alongside Instagram
          const fbVault = loadTenantVault(tenant.tenantId) as any;
          fbVault.configs = fbVault.configs || {};
          fbVault.configs.facebook = {
            accountHandle: String(matchedPage.name || `Page ${resolvedPageId}`),
            verified: true,
            verifiedDetail: `Auto-linked via Instagram (${resolvedHandle})`,
            authMethod: 'direct_token',
            metaAssetId: resolvedPageId,
            metaPageId: resolvedPageId,
            linkedIgId: resolvedIgId,
            linkedIgHandle: resolvedHandle,
            updatedAt: new Date().toISOString(),
          };
          saveTenantVault(tenant.tenantId, fbVault);
          registerAssetRoute({
            assetId: resolvedPageId,
            channelId: 'facebook',
            tenantId: tenant.tenantId,
            agencyName: tenant.agencyName,
            accountHandle: String(matchedPage.name || resolvedPageId),
            displayName: String(matchedPage.name || resolvedPageId),
            pageId: resolvedPageId,
            connectedAt: new Date().toISOString(),
          });
        } else {
          // Fallback: token may already be a Page token or Instagram User token
          const meRes = await fetch(
            `${GRAPH_BASE}/me?fields=id,name,username,instagram_business_account{id,username,name}&access_token=${encodeURIComponent(
              accessToken
            )}`
          );
          const meData = (await meRes.json().catch(() => ({}))) as any;
          if (!meRes.ok || !meData?.id) {
            throw new Error(
              meData?.error?.message ||
                pagesData?.error?.message ||
                'Meta Graph API rejected this access token. Check token permissions (instagram_basic, instagram_manage_messages).'
            );
          }
          if (meData.instagram_business_account?.id) {
            resolvedPageId = String(meData.id);
            resolvedIgId = String(meData.instagram_business_account.id);
            resolvedHandle = meData.instagram_business_account.username
              ? `@${String(meData.instagram_business_account.username).replace(/^@/, '')}`
              : String(meData.instagram_business_account.name || resolvedIgId);
            resolvedDisplayName = resolvedHandle;
          } else {
            resolvedIgId = String(meData.id);
            resolvedHandle = meData.username
              ? `@${String(meData.username).replace(/^@/, '')}`
              : String(meData.name || meData.id);
            resolvedDisplayName = resolvedHandle;
          }
        }
      }

      const tokenToStore =
        getTenantSecretPlain(tenant.tenantId, 'FACEBOOK_PAGE_TOKEN') ||
        accessToken;
      setTenantSecretPlain(
        tenant.tenantId,
        'INSTAGRAM_ACCESS_TOKEN',
        tokenToStore
      );
      setTenantSecretPlain(
        tenant.tenantId,
        'INSTAGRAM_ACCOUNT_ID',
        resolvedIgId
      );

      const vault = loadTenantVault(tenant.tenantId) as any;
      vault.configs = vault.configs || {};
      const verifiedDetail = `Verified live via Meta Graph API (${resolvedHandle})`;
      vault.configs.instagram = {
        ...(vault.configs.instagram || {}),
        accountHandle: resolvedHandle,
        verified: true,
        verifiedDetail,
        authMethod: 'direct_token',
        metaAssetId: resolvedIgId,
        metaPageId: resolvedPageId,
        updatedAt: new Date().toISOString(),
      };
      saveTenantVault(tenant.tenantId, vault);

      registerAssetRoute({
        assetId: resolvedIgId,
        channelId: 'instagram',
        tenantId: tenant.tenantId,
        agencyName: tenant.agencyName,
        accountHandle: resolvedHandle,
        displayName: resolvedDisplayName || resolvedHandle,
        pageId: resolvedPageId || undefined,
        connectedAt: new Date().toISOString(),
      });

      return res.json({
        ok: true,
        connected: true,
        accountHandle: resolvedHandle,
        igAccountId: resolvedIgId,
        pageId: resolvedPageId,
        verifiedDetail,
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: err?.message || 'Could not verify Instagram token.',
      });
    }
  });

  // 3. Save Instagram AI Auto-Reply & Instructions Settings
  app.post('/api/instagram/settings', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const vault = loadTenantVault(tenant.tenantId) as any;
    vault.configs = vault.configs || {};
    const prev = vault.configs.instagram_settings || {};
    vault.configs.instagram_settings = {
      ...prev,
      autoReplyEnabled: Boolean(req.body?.autoReplyEnabled),
      autoReplyComments: Boolean(req.body?.autoReplyComments),
      assistantPrompt: sanitizeText(req.body?.assistantPrompt, 800),
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault(tenant.tenantId, vault);

    res.json({
      ok: true,
      autoReplyEnabled: vault.configs.instagram_settings.autoReplyEnabled,
      autoReplyComments: vault.configs.instagram_settings.autoReplyComments,
      assistantPrompt: vault.configs.instagram_settings.assistantPrompt,
    });
  });

  // 4. Fetch Live Instagram DM Conversations via Meta Graph API
  app.get('/api/instagram/conversations', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const attachIgClassifications = async (rawConvos: any[]) => {
        if (!Array.isArray(rawConvos) || rawConvos.length === 0) return [];
        const ws = loadTenantWorkspace(tenant.tenantId) || {};
        const existingPhones = new Set<string>(
          (Array.isArray(ws.leads) ? ws.leads : [])
            .map((l: any) => String(l?.phone || '').trim().toLowerCase())
            .filter((p: string) => p && p !== 'not provided')
        );
        const classifications = await classifyMessagesBatch({
          tenantId: tenant.tenantId,
          items: rawConvos.map((c: any) => {
            const handle = c.participantUsername || c.participantName || c.participantId || '';
            return {
              id: String(c.conversationId || ''),
              channel: 'instagram_dm' as const,
              senderName: String(c.participantName || handle),
              senderAddress: String(handle),
              body: String(c.latestMessage || c.messages?.[0]?.text || ''),
              isExistingLeadThread:
                (Array.isArray(c.messages) && c.messages.length > 1) ||
                existingPhones.has(String(handle).toLowerCase()),
            };
          }),
          deps,
          timeoutMs: 4500,
        });
        return rawConvos.map((c: any, idx: number) => ({
          ...c,
          classification: classifications[idx],
        }));
      };

      const creds = getTenantInstagramCredentials(tenant.tenantId);
      if (!creds) {
        const hasNango = Boolean(
          getTenantNangoInstagramConnection(tenant.tenantId) ||
            getTenantNangoFacebookConnection(tenant.tenantId) ||
            (loadTenantVault(tenant.tenantId) as any).configs?.nango_instagram?.verified
        );
        if (hasNango) {
          const nangoInbox = await fetchInstagramInboxViaNangoProxy(tenant.tenantId);
          if (!nangoInbox.ok) {
            return res.status(400).json({
              ok: false,
              error: nangoInbox.error || 'Could not load Instagram DMs via Nango.',
            });
          }
          const conversations = await attachIgClassifications(nangoInbox.conversations || []);
          return res.json({
            ok: true,
            conversations,
            connectedViaNango: true,
          });
        }
        return res.status(400).json({
          ok: false,
          error: 'Connect an Instagram Business account first.',
        });
      }

      const targetNode = creds.pageId || 'me';
      const url = `${GRAPH_BASE}/${encodeURIComponent(
        targetNode
      )}/conversations?platform=instagram&limit=12&fields=id,updated_time,participants,messages.limit(6){id,message,from,created_time}&access_token=${encodeURIComponent(
        creds.accessToken
      )}`;

      const graphRes = await fetch(url);
      const graphData = (await graphRes.json().catch(() => ({}))) as any;
      if (!graphRes.ok) {
        throw new Error(
          graphData?.error?.message ||
            'Could not fetch Instagram DM conversations. Ensure instagram_manage_messages permission is granted.'
        );
      }

      const rawList = Array.isArray(graphData?.data) ? graphData.data : [];
      const selfHandleLower = creds.accountHandle.replace(/^@/, '').toLowerCase();

      const rawConversations = rawList.map((conv: any) => {
        const participants = Array.isArray(conv?.participants?.data)
          ? conv.participants.data
          : [];
        const other =
          participants.find(
            (p: any) =>
              String(p?.id || '') !== creds.igAccountId &&
              String(p?.id || '') !== creds.pageId &&
              String(p?.username || '').toLowerCase() !== selfHandleLower
          ) || participants[0];

        const msgs = (
          Array.isArray(conv?.messages?.data) ? conv.messages.data : []
        ).map((m: any) => ({
          id: String(m.id || ''),
          text: String(m.message || ''),
          fromName: String(
            m.from?.username
              ? `@${String(m.from.username).replace(/^@/, '')}`
              : m.from?.name || 'User'
          ),
          fromId: String(m.from?.id || ''),
          isFromMe:
            String(m.from?.id || '') === creds.igAccountId ||
            String(m.from?.id || '') === creds.pageId,
          createdTime: String(m.created_time || ''),
        }));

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

      const conversations = await attachIgClassifications(rawConversations);
      return res.json({ ok: true, conversations });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: err?.message || 'Failed to load Instagram DM inbox.',
      });
    }
  });

  // 5. Fetch Recent Instagram Reels / Posts & Buyer Comments
  app.get('/api/instagram/media', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const creds = getTenantInstagramCredentials(tenant.tenantId);
      if (!creds || !creds.igAccountId) {
        const hasNango = Boolean(
          getTenantNangoInstagramConnection(tenant.tenantId) ||
            getTenantNangoFacebookConnection(tenant.tenantId) ||
            (loadTenantVault(tenant.tenantId) as any).configs?.nango_instagram?.verified
        );
        if (hasNango) {
          const nangoMedia = await fetchInstagramMediaViaNangoProxy(tenant.tenantId);
          if (!nangoMedia.ok) {
            return res.status(400).json({
              ok: false,
              error: nangoMedia.error || 'Could not load Instagram posts via Nango.',
            });
          }
          return res.json({
            ok: true,
            media: nangoMedia.media,
            connectedViaNango: true,
          });
        }
        return res.status(400).json({
          ok: false,
          error: 'Connect an Instagram Business account first.',
        });
      }

      const url = `${GRAPH_BASE}/${encodeURIComponent(
        creds.igAccountId
      )}/media?limit=8&fields=id,caption,media_type,permalink,timestamp,like_count,comments_count,comments.limit(6){id,text,username,timestamp}&access_token=${encodeURIComponent(
        creds.accessToken
      )}`;
      const graphRes = await fetch(url);
      const graphData = (await graphRes.json().catch(() => ({}))) as any;
      if (!graphRes.ok) {
        throw new Error(
          graphData?.error?.message ||
            'Could not load Instagram posts and comments.'
        );
      }

      const media = (Array.isArray(graphData?.data) ? graphData.data : []).map(
        (item: any) => ({
          id: String(item.id || ''),
          caption: String(item.caption || ''),
          mediaType: String(item.media_type || 'IMAGE'),
          permalink: String(item.permalink || ''),
          timestamp: String(item.timestamp || ''),
          likeCount: Number(item.like_count || 0),
          commentsCount: Number(item.comments_count || 0),
          comments: (
            Array.isArray(item.comments?.data) ? item.comments.data : []
          ).map((c: any) => ({
            id: String(c.id || ''),
            text: String(c.text || ''),
            username: c.username
              ? `@${String(c.username).replace(/^@/, '')}`
              : '@instagram_user',
            timestamp: String(c.timestamp || ''),
          })),
        })
      );

      return res.json({ ok: true, media });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: err?.message || 'Could not load Instagram Reels & comments.',
      });
    }
  });

  // 6. Import Instagram DM Sender or Commenter as Qualified CRM Lead
  app.post('/api/instagram/import-lead', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const name = sanitizeText(req.body?.name, 100) || 'Instagram Buyer';
      const username = sanitizeText(req.body?.username, 80);
      const participantId = sanitizeText(req.body?.participantId, 80);
      const messageText = sanitizeText(req.body?.messageText, 1200);
      const sourceDetail =
        req.body?.kind === 'comment'
          ? 'Instagram Reel Comment'
          : 'Instagram DM';

      const ws = loadTenantWorkspace(tenant.tenantId) || {};
      const properties =
        Array.isArray(req.body?.properties) && req.body.properties.length > 0
          ? req.body.properties
          : Array.isArray(ws.properties)
          ? ws.properties
          : [];
      const humanAgents = Array.isArray(ws.humanAgents) ? ws.humanAgents : [];

      const matchedProperties = matchTopPropertiesSimple(
        `${messageText} ${name}`,
        properties
      );
      const score = messageText.length > 12 ? 84 : 76;
      const handleTag = username
        ? username.startsWith('@')
          ? username
          : `@${username}`
        : participantId || 'Instagram';

      const existingLeads = Array.isArray(ws.leads) ? [...ws.leads] : [];
      const existingIdx = existingLeads.findIndex(
        (l: any) =>
          l &&
          ((handleTag !== 'Instagram' &&
            String(l.phone || '').toLowerCase() === handleTag.toLowerCase()) ||
            (participantId && String(l.phone || '') === participantId))
      );

      if (existingIdx >= 0) {
        const prev = existingLeads[existingIdx];
        const updatedLead = {
          ...prev,
          name: prev.name || name,
          qualificationScore: Math.max(Number(prev.qualificationScore || 0), score),
          matchedProperties,
          lastContacted: `${sourceDetail} just now`,
          notes: `${sourceDetail}: "${messageText.slice(0, 140)}"`,
        };
        existingLeads[existingIdx] = updatedLead;
        saveTenantWorkspace(tenant.tenantId, { ...ws, leads: existingLeads });
        return res.json({
          ok: true,
          alreadyExisted: true,
          lead: updatedLead,
          score,
          matchedCount: matchedProperties.length,
        });
      }

      const newLead = {
        id: `ig_lead_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        name: name !== 'Instagram Buyer' ? name : handleTag,
        email: 'Not provided',
        phone: handleTag,
        source: sourceDetail,
        budget: 'Inquired on Instagram',
        timeline: 'Within 30 Days',
        propertyInterest:
          matchedProperties[0]?.title ||
          messageText.slice(0, 80) ||
          'Instagram Property Inquiry',
        qualificationScore: score,
        status: 'AI Qualified',
        assignedEmployeeId: 'marcus',
        assignedHumanAgentId: humanAgents[0]?.id || undefined,
        lastContacted: `${sourceDetail} just now`,
        notes: `${sourceDetail} from ${handleTag}: "${messageText.slice(0, 140)}"`,
        matchedProperties,
        createdAt: new Date().toISOString(),
      };

      appendLeadToTenantWorkspace(tenant.tenantId, newLead);

      return res.json({
        ok: true,
        alreadyExisted: false,
        lead: newLead,
        score,
        matchedCount: matchedProperties.length,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not import Instagram lead.',
      });
    }
  });

  // 7. Draft AI Instagram DM or Comment Reply Using Live Property Inventory
  app.post('/api/instagram/draft-reply', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const recipientName = sanitizeText(req.body?.recipientName, 100) || 'there';
      const incomingText = sanitizeText(req.body?.incomingText, 1200);
      const promptNote = sanitizeText(req.body?.promptNote, 600);
      const replyKind: 'dm' | 'comment' =
        req.body?.kind === 'comment' ? 'comment' : 'dm';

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
      const assistantPrompt = String(
        vault.configs?.instagram_settings?.assistantPrompt || ''
      );

      const creds = resolveAiCredentialsForInstagram(
        tenant.tenantId,
        deps,
        req.headers as Record<string, any>
      );

      const matchedList = matchTopPropertiesSimple(
        `${incomingText} ${promptNote}`,
        properties
      );
      const targets = selectPropertiesForInquiry(
        `${incomingText} ${promptNote}`,
        matchedList
      );

      if (creds && deps.callLlmJson) {
        const inventorySummary = buildPropertyContextForPrompt(properties, 8);

        const systemInstruction = [
          `You are a friendly, responsive real estate advisor for ${agencyName} replying on Instagram.`,
          replyKind === 'comment'
            ? `Write a brief public Instagram comment reply (1-2 sentences max) answering their question warmly with key specs/price and inviting them to DM for all photos, video, and tour times.`
            : `Write a natural Instagram DM reply (no markdown formatting or asterisks). Whenever the buyer asks about any property, include ALL available details (title, highlight tag, status, full address, neighborhood, price, beds, baths, sqft, tour slots) PLUS all photo URLs and walkthrough video URL from Active Listings, and ask one easy next-step question.`,
          assistantPrompt ? `Agency Instructions: ${assistantPrompt}` : '',
          `Return ONLY valid JSON: { "draft": string }`,
        ]
          .filter(Boolean)
          .join('\n');

        const userPrompt = [
          `Buyer: ${recipientName}`,
          incomingText ? `Their Instagram ${replyKind}: "${incomingText}"` : '',
          promptNote ? `Agent note: ${promptNote}` : '',
          `Active Listings (complete specs, photos & video):\n${
            inventorySummary.length > 0
              ? JSON.stringify(inventorySummary)
              : 'Portfolio updating soon.'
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
          if (typeof data?.draft === 'string' && data.draft.trim().length > 8) {
            const draftOut =
              replyKind === 'dm' && matchedList.length > 0
                ? ensureReplyIncludesPropertyDetails(
                    data.draft.trim(),
                    matchedList,
                    `${incomingText} ${promptNote}`,
                    { includeMediaUrls: true }
                  )
                : data.draft.trim();
            return res.json({
              ok: true,
              draft: draftOut,
              usedAiModel: `${String(usedProvider || creds.provider).toUpperCase()} · ${
                usedModel || creds.model
              }`,
            });
          }
        } catch {
          // fall through to deterministic draft
        }
      }

      const topMatch = targets[0];
      const dossierBlock = targets
        .map((p) => formatFullPropertyDossierText(p, { includeMediaUrls: true }))
        .join('\n\n');
      const fallbackDraft =
        replyKind === 'comment'
          ? `Thanks for reaching out! ${
              topMatch
                ? `${topMatch.title} (${[topMatch.address, topMatch.neighborhood].filter(Boolean).join(', ')}) at ${topMatch.priceFormatted} is available.`
                : ''
            } Send us a quick DM and we'll share all photos, walkthrough video, and private viewing slots right away!`
          : dossierBlock
          ? `Hi ${recipientName.replace(/^@/, '')}! Thanks for messaging ${agencyName}. Here are all the details, photos, and walkthrough video:\n\n${dossierBlock}\n\nWould you like to book a viewing slot this week?`
          : `Hi ${recipientName.replace(/^@/, '')}! Thanks for messaging ${agencyName}. What budget and neighborhood are you focusing on so I can share full details, photos, and video of our best matching listings?`;

      return res.json({
        ok: true,
        draft: fallbackDraft,
        usedAiModel: 'Smart Instagram Draft',
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not generate Instagram reply.',
      });
    }
  });

  // 8. Send Live Instagram DM via Meta Graph API
  app.post('/api/instagram/send-dm', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const creds = getTenantInstagramCredentials(tenant.tenantId);
      const recipientId = sanitizeText(req.body?.recipientId, 80);
      const recipientLabel =
        sanitizeText(req.body?.recipientLabel, 100) || recipientId;
      const messageText = sanitizeText(req.body?.message, 2500);

      if (!recipientId || !messageText) {
        return res.status(400).json({
          ok: false,
          error: 'Select a DM recipient and enter a message.',
        });
      }

      if (!creds) {
        const hasNango = Boolean(
          getTenantNangoInstagramConnection(tenant.tenantId) ||
            getTenantNangoFacebookConnection(tenant.tenantId) ||
            (loadTenantVault(tenant.tenantId) as any).configs?.nango_instagram?.verified
        );
        if (hasNango) {
          const nangoSend = await sendInstagramDmViaNangoProxy(tenant.tenantId, {
            recipientId,
            message: messageText,
          });
          if (!nangoSend.ok) {
            return res.status(400).json({
              ok: false,
              error: nangoSend.error || 'Could not send Instagram DM via Nango.',
            });
          }
          const messageId = String(nangoSend.messageId || `ig_dm_${Date.now()}`);
          appendInstagramActivity(tenant.tenantId, {
            id: messageId,
            type: 'dm_outbound',
            recipient: recipientLabel,
            body: messageText,
            timestamp: new Date().toISOString(),
          });
          return res.json({ ok: true, messageId, recipient: recipientLabel });
        }
        return res.status(400).json({
          ok: false,
          error: 'Connect an Instagram Business account first.',
        });
      }

      const targetNode = creds.pageId || 'me';
      const graphRes = await fetch(
        `${GRAPH_BASE}/${encodeURIComponent(targetNode)}/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${creds.accessToken}`,
          },
          body: JSON.stringify({
            recipient: { id: recipientId },
            messaging_type: 'RESPONSE',
            message: { text: messageText },
          }),
        }
      );

      const graphData = (await graphRes.json().catch(() => ({}))) as any;
      if (!graphRes.ok) {
        throw new Error(
          graphData?.error?.message ||
            'Meta Graph API rejected the Instagram DM (note: Meta allows replying within 24 hours of a buyer DM).'
        );
      }

      const messageId = String(graphData.message_id || `ig_dm_${Date.now()}`);
      appendInstagramActivity(tenant.tenantId, {
        id: messageId,
        type: 'dm_outbound',
        recipient: recipientLabel,
        body: messageText,
        timestamp: new Date().toISOString(),
      });

      return res.json({ ok: true, messageId, recipient: recipientLabel });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: err?.message || 'Could not send Instagram DM.',
      });
    }
  });

  // 9. Reply to an Instagram Post / Reel Comment via Meta Graph API
  app.post('/api/instagram/reply-comment', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const creds = getTenantInstagramCredentials(tenant.tenantId);
      const commentId = sanitizeText(req.body?.commentId, 80);
      const recipientLabel =
        sanitizeText(req.body?.recipientLabel, 100) || 'Commenter';
      const messageText = sanitizeText(req.body?.message, 800);

      if (!commentId || !messageText) {
        return res.status(400).json({
          ok: false,
          error: 'Select a comment and enter a reply message.',
        });
      }

      if (!creds) {
        const hasNango = Boolean(
          getTenantNangoInstagramConnection(tenant.tenantId) ||
            getTenantNangoFacebookConnection(tenant.tenantId) ||
            (loadTenantVault(tenant.tenantId) as any).configs?.nango_instagram?.verified
        );
        if (hasNango) {
          const nangoReply = await replyInstagramCommentViaNangoProxy(tenant.tenantId, {
            commentId,
            message: messageText,
          });
          if (!nangoReply.ok) {
            return res.status(400).json({
              ok: false,
              error: nangoReply.error || 'Could not post Instagram comment reply via Nango.',
            });
          }
          const replyId = String(nangoReply.replyId || `ig_reply_${Date.now()}`);
          appendInstagramActivity(tenant.tenantId, {
            id: replyId,
            type: 'comment_reply',
            recipient: recipientLabel,
            body: messageText,
            timestamp: new Date().toISOString(),
          });
          return res.json({ ok: true, replyId, recipient: recipientLabel });
        }
        return res.status(400).json({
          ok: false,
          error: 'Connect an Instagram Business account first.',
        });
      }

      const graphRes = await fetch(
        `${GRAPH_BASE}/${encodeURIComponent(commentId)}/replies`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${creds.accessToken}`,
          },
          body: JSON.stringify({ message: messageText }),
        }
      );

      const graphData = (await graphRes.json().catch(() => ({}))) as any;
      if (!graphRes.ok) {
        throw new Error(
          graphData?.error?.message ||
            'Could not reply to this Instagram comment. Ensure instagram_manage_comments permission is granted.'
        );
      }

      const replyId = String(graphData.id || `ig_reply_${Date.now()}`);
      appendInstagramActivity(tenant.tenantId, {
        id: replyId,
        type: 'comment_reply',
        recipient: recipientLabel,
        body: messageText,
        timestamp: new Date().toISOString(),
      });

      return res.json({ ok: true, replyId, recipient: recipientLabel });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: err?.message || 'Could not post comment reply.',
      });
    }
  });

  // 10. Disconnect Instagram Account for Current Tenant
  app.post('/api/instagram/disconnect', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    setTenantSecretPlain(tenant.tenantId, 'INSTAGRAM_ACCESS_TOKEN', '');
    setTenantSecretPlain(tenant.tenantId, 'INSTAGRAM_ACCOUNT_ID', '');
    const vault = loadTenantVault(tenant.tenantId) as any;
    if (vault.configs?.instagram) {
      delete vault.configs.instagram;
    }
    saveTenantVault(tenant.tenantId, vault);
    unregisterTenantChannelRoutes(tenant.tenantId, 'instagram');
    await disconnectTenantNangoByProvider(tenant.tenantId, 'instagram').catch(() => {});

    res.json({ ok: true, connected: false });
  });
}
