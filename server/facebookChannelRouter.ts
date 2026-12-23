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
  getTenantNangoFacebookConnection,
  fetchFacebookConversationsViaNangoProxy,
  fetchFacebookPostsViaNangoProxy,
  fetchFacebookLeadAdsViaNangoProxy,
  sendFacebookMessengerViaNangoProxy,
  replyFacebookCommentViaNangoProxy,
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
const META_NUMERIC_ID_RE = /^[0-9]{4,40}$/;
const META_COMPOSITE_ID_RE = /^[0-9_]{4,80}$/;

interface FacebookActivityItem {
  id: string;
  type: 'messenger_outbound' | 'messenger_inbound' | 'comment_reply' | 'lead_ad_import';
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

function sanitizeMetaHttpsUrl(val: unknown): string {
  const raw = String(val ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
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

function resolveAiCredentialsForFacebook(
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

function getTenantFacebookCredentials(tenantId: string): {
  accessToken: string;
  pageId: string;
  pageName: string;
  linkedIgId: string;
  linkedIgHandle: string;
  authMethod: string;
} | null {
  const vault = loadTenantVault(tenantId) as any;
  const cfg = vault.configs?.facebook;
  const accessToken =
    getTenantSecretPlain(tenantId, 'FACEBOOK_PAGE_ACCESS_TOKEN') ||
    getTenantSecretPlain(tenantId, 'FACEBOOK_PAGE_TOKEN');
  if (!accessToken || !cfg?.verified) return null;

  const pageId =
    getTenantSecretPlain(tenantId, 'FACEBOOK_PAGE_ID') ||
    String(cfg.metaPageId || cfg.metaAssetId || '');
  if (!pageId) return null;

  return {
    accessToken,
    pageId,
    pageName: String(cfg.accountHandle || 'Facebook Page'),
    linkedIgId: String(cfg.linkedIgId || ''),
    linkedIgHandle: String(cfg.linkedIgHandle || ''),
    authMethod: String(cfg.authMethod || 'direct_token'),
  };
}

function appendFacebookActivity(tenantId: string, entry: FacebookActivityItem) {
  const vault = loadTenantVault(tenantId) as any;
  vault.configs = vault.configs || {};
  const settings = vault.configs.facebook_settings || {};
  const prev: FacebookActivityItem[] = Array.isArray(settings.recentActivity)
    ? settings.recentActivity
    : [];
  vault.configs.facebook_settings = {
    ...settings,
    recentActivity: [entry, ...prev].slice(0, 20),
    updatedAt: new Date().toISOString(),
  };
  saveTenantVault(tenantId, vault);
}

function matchTopPropertiesSimple(queryText: string, properties: any[]) {
  return matchPropertiesWithFullDetails(queryText, properties, '', 3);
}

export function registerFacebookChannelRoutes(
  app: Express,
  deps: LeadIntakeRouterDeps
) {
  // 1. Facebook Page & Messenger Connection Status (never exposes tokens)
  app.get('/api/facebook/status', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const vault = loadTenantVault(tenant.tenantId) as any;
    const cfg = vault.configs?.facebook || {};
    const igCfg = vault.configs?.instagram || {};
    const settings = vault.configs?.facebook_settings || {};
    const hasToken = Boolean(
      getTenantSecretPlain(tenant.tenantId, 'FACEBOOK_PAGE_ACCESS_TOKEN') ||
        getTenantSecretPlain(tenant.tenantId, 'FACEBOOK_PAGE_TOKEN')
    );
    const directConnected = Boolean(cfg.verified && cfg.accountHandle && hasToken);

    const nangoConns: any[] = Array.isArray(vault.configs?.nango_connections?.accounts)
      ? vault.configs.nango_connections.accounts
      : [];
    const nangoFbConn =
      (vault.configs?.nango_facebook?.verified ? vault.configs.nango_facebook : null) ||
      nangoConns.find((c: any) =>
        `${c.providerConfigKey || ''} ${c.provider || ''}`.toLowerCase().includes('facebook')
      );
    const nangoConnected = Boolean(nangoFbConn);
    const connected = directConnected || nangoConnected;

    const hasIgToken = Boolean(
      getTenantSecretPlain(tenant.tenantId, 'INSTAGRAM_ACCESS_TOKEN')
    );
    const nangoIgConn =
      (vault.configs?.nango_instagram?.verified ? vault.configs.nango_instagram : null) ||
      nangoConns.find((c: any) =>
        `${c.providerConfigKey || ''} ${c.provider || ''}`.toLowerCase().includes('instagram')
      );
    const instagramConnected = Boolean(
      (igCfg.verified && igCfg.accountHandle && hasIgToken) || nangoIgConn
    );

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
      pageName: directConnected
        ? String(cfg.accountHandle || '')
        : nangoConnected
        ? String(nangoFbConn?.accountHandle || 'Facebook Page')
        : '',
      pageId: directConnected
        ? String(cfg.metaPageId || cfg.metaAssetId || '')
        : nangoConnected
        ? String(nangoFbConn?.connectionId || '')
        : '',
      linkedIgHandle: instagramConnected
        ? String(igCfg.accountHandle || nangoIgConn?.accountHandle || '')
        : String(cfg.linkedIgHandle || ''),
      instagramAlsoConnected: instagramConnected,
      authMethod: directConnected
        ? String(cfg.authMethod || 'direct_token')
        : nangoConnected
        ? 'nango'
        : null,
      verifiedDetail: directConnected
        ? String(cfg.verifiedDetail || '')
        : nangoConnected
        ? String(nangoFbConn?.verifiedDetail || 'Connected via Nango')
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
      autoCaptureLeadAds: Boolean(settings.autoCaptureLeadAds),
      assistantPrompt: String(settings.assistantPrompt || ''),
      recentActivity: Array.isArray(settings.recentActivity)
        ? settings.recentActivity.slice(0, 15)
        : [],
    });
  });

  // 2. Direct Connect via Meta Access Token (auto-discovers Facebook Page AND linked Instagram!)
  app.post('/api/facebook/connect-token', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const accessToken = String(req.body?.accessToken || '').trim();
      const explicitPageId = sanitizeText(req.body?.pageId, 40);
      const alsoConnectInstagram = req.body?.alsoConnectInstagram !== false;

      if (!accessToken || accessToken.length < 20) {
        return res.status(400).json({
          ok: false,
          error:
            'Paste a valid Meta User or Page Access Token from Graph API Explorer.',
        });
      }

      if (explicitPageId && !META_NUMERIC_ID_RE.test(explicitPageId)) {
        return res.status(400).json({
          ok: false,
          error: 'Facebook Page ID must contain digits only (or leave it blank to auto-detect).',
        });
      }

      let resolvedPageId = '';
      let resolvedPageName = '';
      let resolvedPageToken = accessToken;
      let discoveredIg: { id: string; username: string; name: string } | null =
        null;

      if (explicitPageId) {
        const pgRes = await fetch(
          `${GRAPH_BASE}/${encodeURIComponent(
            explicitPageId
          )}?fields=id,name,access_token,instagram_business_account{id,username,name}&access_token=${encodeURIComponent(
            accessToken
          )}`
        );
        const pgData = (await pgRes.json().catch(() => ({}))) as any;
        if (!pgRes.ok || !pgData?.id) {
          throw new Error(
            pgData?.error?.message ||
              'Meta Graph API rejected this token or Facebook Page ID.'
          );
        }
        resolvedPageId = String(pgData.id);
        resolvedPageName = String(pgData.name || `Page ${pgData.id}`);
        if (pgData.access_token) resolvedPageToken = String(pgData.access_token);
        if (pgData.instagram_business_account?.id) {
          discoveredIg = {
            id: String(pgData.instagram_business_account.id),
            username: String(pgData.instagram_business_account.username || ''),
            name: String(pgData.instagram_business_account.name || ''),
          };
        }
      } else {
        // Auto-discover Pages managed by this User Token
        const pagesRes = await fetch(
          `${GRAPH_BASE}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}&access_token=${encodeURIComponent(
            accessToken
          )}`
        );
        const pagesData = (await pagesRes.json().catch(() => ({}))) as any;
        const pages = Array.isArray(pagesData?.data) ? pagesData.data : [];

        // Prefer a Page that also has a linked Instagram Business Account
        const bestPage =
          pages.find((pg: any) => pg?.instagram_business_account?.id) ||
          pages[0];

        if (bestPage?.id) {
          resolvedPageId = String(bestPage.id);
          resolvedPageName = String(bestPage.name || `Page ${bestPage.id}`);
          if (bestPage.access_token) {
            resolvedPageToken = String(bestPage.access_token);
          }
          if (bestPage.instagram_business_account?.id) {
            discoveredIg = {
              id: String(bestPage.instagram_business_account.id),
              username: String(bestPage.instagram_business_account.username || ''),
              name: String(bestPage.instagram_business_account.name || ''),
            };
          }
        } else {
          // Fallback: token might already be a direct Page Access Token
          const meRes = await fetch(
            `${GRAPH_BASE}/me?fields=id,name,instagram_business_account{id,username,name}&access_token=${encodeURIComponent(
              accessToken
            )}`
          );
          const meData = (await meRes.json().catch(() => ({}))) as any;
          if (!meRes.ok || !meData?.id) {
            throw new Error(
              meData?.error?.message ||
                pagesData?.error?.message ||
                'Could not find a Facebook Page on this token. Check pages_show_list and pages_messaging permissions.'
            );
          }
          resolvedPageId = String(meData.id);
          resolvedPageName = String(meData.name || `Page ${meData.id}`);
          if (meData.instagram_business_account?.id) {
            discoveredIg = {
              id: String(meData.instagram_business_account.id),
              username: String(meData.instagram_business_account.username || ''),
              name: String(meData.instagram_business_account.name || ''),
            };
          }
        }
      }

      // Persist Facebook Page encrypted credentials
      setTenantSecretPlain(
        tenant.tenantId,
        'FACEBOOK_PAGE_ACCESS_TOKEN',
        resolvedPageToken
      );
      setTenantSecretPlain(
        tenant.tenantId,
        'FACEBOOK_PAGE_TOKEN',
        resolvedPageToken
      );
      setTenantSecretPlain(tenant.tenantId, 'FACEBOOK_PAGE_ID', resolvedPageId);

      let igAutoConnectedHandle = '';
      if (alsoConnectInstagram && discoveredIg?.id) {
        igAutoConnectedHandle = discoveredIg.username
          ? `@${discoveredIg.username.replace(/^@/, '')}`
          : discoveredIg.name || discoveredIg.id;

        setTenantSecretPlain(
          tenant.tenantId,
          'INSTAGRAM_ACCESS_TOKEN',
          resolvedPageToken
        );
        setTenantSecretPlain(
          tenant.tenantId,
          'INSTAGRAM_ACCOUNT_ID',
          discoveredIg.id
        );
      }

      const vault = loadTenantVault(tenant.tenantId) as any;
      vault.configs = vault.configs || {};
      vault.configs.facebook = {
        accountHandle: resolvedPageName,
        verified: true,
        verifiedDetail: `Connected via Meta Graph API (Page ID: ${resolvedPageId})`,
        metaAssetId: resolvedPageId,
        metaPageId: resolvedPageId,
        linkedIgId: discoveredIg?.id || '',
        linkedIgHandle: igAutoConnectedHandle,
        authMethod: 'direct_token',
        updatedAt: new Date().toISOString(),
      };

      if (alsoConnectInstagram && discoveredIg?.id) {
        vault.configs.instagram = {
          accountHandle: igAutoConnectedHandle,
          verified: true,
          verifiedDetail: `Auto-linked via Facebook Page ${resolvedPageName} (IG ID: ${discoveredIg.id})`,
          metaAssetId: discoveredIg.id,
          metaPageId: resolvedPageId,
          authMethod: 'direct_token',
          updatedAt: new Date().toISOString(),
        };
      }

      saveTenantVault(tenant.tenantId, vault);

      registerAssetRoute({
        assetId: resolvedPageId,
        channelId: 'facebook',
        tenantId: tenant.tenantId,
        agencyName: tenant.agencyName,
        accountHandle: resolvedPageName,
        displayName: resolvedPageName,
        pageId: resolvedPageId,
        connectedAt: new Date().toISOString(),
      });
      if (alsoConnectInstagram && discoveredIg?.id) {
        registerAssetRoute({
          assetId: discoveredIg.id,
          channelId: 'instagram',
          tenantId: tenant.tenantId,
          agencyName: tenant.agencyName,
          accountHandle: igAutoConnectedHandle,
          displayName: `${igAutoConnectedHandle} (${resolvedPageName})`,
          pageId: resolvedPageId,
          connectedAt: new Date().toISOString(),
        });
      }

      return res.json({
        ok: true,
        connected: true,
        pageId: resolvedPageId,
        pageName: resolvedPageName,
        instagramAutoConnected: Boolean(alsoConnectInstagram && discoveredIg?.id),
        instagramHandle: igAutoConnectedHandle,
        verifiedDetail: vault.configs.facebook.verifiedDetail,
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error:
          err?.message || 'Could not verify Meta token for Facebook Page.',
      });
    }
  });

  // 3. Save Facebook Automation Settings
  app.post('/api/facebook/settings', (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    const vault = loadTenantVault(tenant.tenantId) as any;
    vault.configs = vault.configs || {};
    const prev = vault.configs.facebook_settings || {};

    vault.configs.facebook_settings = {
      ...prev,
      autoReplyEnabled: Boolean(req.body?.autoReplyEnabled),
      autoReplyComments: Boolean(req.body?.autoReplyComments),
      autoCaptureLeadAds: Boolean(req.body?.autoCaptureLeadAds),
      assistantPrompt: sanitizeText(req.body?.assistantPrompt, 1500),
      updatedAt: new Date().toISOString(),
    };
    saveTenantVault(tenant.tenantId, vault);

    res.json({
      ok: true,
      autoReplyEnabled: vault.configs.facebook_settings.autoReplyEnabled,
      autoReplyComments: vault.configs.facebook_settings.autoReplyComments,
      autoCaptureLeadAds: vault.configs.facebook_settings.autoCaptureLeadAds,
      assistantPrompt: vault.configs.facebook_settings.assistantPrompt,
    });
  });

  // 4. Fetch Live Facebook Messenger Conversations
  app.get('/api/facebook/conversations', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const attachFbClassifications = async (rawConvos: any[]) => {
        if (!Array.isArray(rawConvos) || rawConvos.length === 0) return [];
        const ws = loadTenantWorkspace(tenant.tenantId) || {};
        const existingPhones = new Set<string>(
          (Array.isArray(ws.leads) ? ws.leads : [])
            .map((l: any) => String(l?.phone || '').trim().toLowerCase())
            .filter((p: string) => p && p !== 'not provided')
        );
        const classifications = await classifyMessagesBatch({
          tenantId: tenant.tenantId,
          items: rawConvos.map((c: any) => ({
            id: String(c.conversationId || ''),
            channel: 'facebook_dm' as const,
            senderName: String(c.participantName || 'Facebook User'),
            senderAddress: String(c.participantId || ''),
            body: String(c.latestMessage || c.messages?.[0]?.text || ''),
            isExistingLeadThread:
              (Array.isArray(c.messages) && c.messages.length > 1) ||
              existingPhones.has(String(c.participantId || '').toLowerCase()),
          })),
          deps,
          timeoutMs: 4500,
        });
        return rawConvos.map((c: any, idx: number) => ({
          ...c,
          classification: classifications[idx],
        }));
      };

      const creds = getTenantFacebookCredentials(tenant.tenantId);
      if (!creds) {
        const hasNango = Boolean(
          getTenantNangoFacebookConnection(tenant.tenantId) ||
            (loadTenantVault(tenant.tenantId) as any).configs?.nango_facebook?.verified
        );
        if (hasNango) {
          const nangoRes = await fetchFacebookConversationsViaNangoProxy(tenant.tenantId);
          if (!nangoRes.ok) {
            return res.status(400).json({
              ok: false,
              error: nangoRes.error || 'Could not load Facebook Messenger conversations via Nango.',
            });
          }
          const conversations = await attachFbClassifications(nangoRes.conversations || []);
          return res.json({
            ok: true,
            pageName: nangoRes.pageName || 'Facebook Page',
            conversations,
            connectedViaNango: true,
          });
        }
        return res.status(400).json({
          ok: false,
          error: 'Connect your Facebook Page first.',
        });
      }

      const url = `${GRAPH_BASE}/${encodeURIComponent(
        creds.pageId
      )}/conversations?platform=messenger&fields=id,updated_time,participants,messages.limit(6){id,message,from,created_time}&limit=15&access_token=${encodeURIComponent(
        creds.accessToken
      )}`;
      const graphRes = await fetch(url);
      const data = (await graphRes.json().catch(() => ({}))) as any;

      if (!graphRes.ok || data?.error) {
        return res.status(400).json({
          ok: false,
          error:
            data?.error?.message ||
            'Meta Graph API could not load Messenger conversations. Ensure pages_messaging is granted.',
        });
      }

      const rawConversations = Array.isArray(data?.data) ? data.data : [];
      const mappedConversations = rawConversations.map((conv: any) => {
        const participants = Array.isArray(conv?.participants?.data)
          ? conv.participants.data
          : [];
        const other =
          participants.find((p: any) => String(p.id) !== creds.pageId) ||
          participants[0] ||
          {};
        const messages = (
          Array.isArray(conv?.messages?.data) ? conv.messages.data : []
        ).map((m: any) => ({
          id: String(m.id || ''),
          text: String(m.message || ''),
          fromName: String(m.from?.name || 'Messenger User'),
          fromId: String(m.from?.id || ''),
          isFromMe: String(m.from?.id || '') === creds.pageId,
          createdTime: String(m.created_time || ''),
        }));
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

      const conversations = await attachFbClassifications(mappedConversations);
      return res.json({
        ok: true,
        pageName: creds.pageName,
        conversations,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Failed to fetch Messenger conversations.',
      });
    }
  });

  // 5. Fetch Recent Facebook Page Posts & Comments
  app.get('/api/facebook/posts', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const creds = getTenantFacebookCredentials(tenant.tenantId);
      if (!creds) {
        const hasNango = Boolean(
          getTenantNangoFacebookConnection(tenant.tenantId) ||
            (loadTenantVault(tenant.tenantId) as any).configs?.nango_facebook?.verified
        );
        if (hasNango) {
          const nangoRes = await fetchFacebookPostsViaNangoProxy(tenant.tenantId);
          if (!nangoRes.ok) {
            return res.status(400).json({
              ok: false,
              error: nangoRes.error || 'Could not load Facebook Page posts via Nango.',
            });
          }
          return res.json({
            ok: true,
            pageName: nangoRes.pageName || 'Facebook Page',
            posts: nangoRes.posts,
            connectedViaNango: true,
          });
        }
        return res.status(400).json({
          ok: false,
          error: 'Connect your Facebook Page first.',
        });
      }

      const url = `${GRAPH_BASE}/${encodeURIComponent(
        creds.pageId
      )}/posts?fields=id,message,permalink_url,created_time,comments.limit(10){id,message,from,created_time}&limit=10&access_token=${encodeURIComponent(
        creds.accessToken
      )}`;
      const graphRes = await fetch(url);
      const data = (await graphRes.json().catch(() => ({}))) as any;

      if (!graphRes.ok || data?.error) {
        return res.status(400).json({
          ok: false,
          error:
            data?.error?.message ||
            'Could not load Facebook Page posts. Ensure pages_read_engagement is granted.',
        });
      }

      const posts = (Array.isArray(data?.data) ? data.data : []).map((p: any) => ({
        id: String(p.id || ''),
        message: String(p.message || '(Listing post / photo)'),
        permalink: sanitizeMetaHttpsUrl(p.permalink_url),
        createdTime: String(p.created_time || ''),
        comments: (
          Array.isArray(p?.comments?.data) ? p.comments.data : []
        ).map((c: any) => ({
          id: String(c.id || ''),
          text: String(c.message || ''),
          fromName: String(c.from?.name || 'Facebook User'),
          createdTime: String(c.created_time || ''),
        })),
      }));

      return res.json({
        ok: true,
        pageName: creds.pageName,
        posts,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Failed to load Facebook Page posts.',
      });
    }
  });

  // 6. Fetch Facebook Lead Ad Forms & Recent Leads (if leads_retrieval granted)
  app.get('/api/facebook/lead-ads', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const creds = getTenantFacebookCredentials(tenant.tenantId);
      if (!creds) {
        const hasNango = Boolean(
          getTenantNangoFacebookConnection(tenant.tenantId) ||
            (loadTenantVault(tenant.tenantId) as any).configs?.nango_facebook?.verified
        );
        if (hasNango) {
          const nangoRes = await fetchFacebookLeadAdsViaNangoProxy(tenant.tenantId);
          if (!nangoRes.ok) {
            return res.status(400).json({
              ok: false,
              error: nangoRes.error || 'Could not load Facebook Lead Ads via Nango.',
            });
          }
          return res.json({
            ok: true,
            pageName: nangoRes.pageName || 'Facebook Page',
            forms: nangoRes.forms,
            connectedViaNango: true,
          });
        }
        return res.status(400).json({
          ok: false,
          error: 'Connect your Facebook Page first.',
        });
      }

      const formsUrl = `${GRAPH_BASE}/${encodeURIComponent(
        creds.pageId
      )}/leadgen_forms?fields=id,name,status,leads_count,leads.limit(10){id,created_time,field_data}&limit=8&access_token=${encodeURIComponent(
        creds.accessToken
      )}`;
      const graphRes = await fetch(formsUrl);
      const data = (await graphRes.json().catch(() => ({}))) as any;

      if (!graphRes.ok || data?.error) {
        return res.status(400).json({
          ok: false,
          error:
            data?.error?.message ||
            'Could not load Facebook Lead Ads. Add leads_retrieval permission if you run Meta Lead Ads.',
        });
      }

      const forms = (Array.isArray(data?.data) ? data.data : []).map((f: any) => ({
        id: String(f.id || ''),
        name: String(f.name || 'Lead Form'),
        status: String(f.status || 'ACTIVE'),
        leadsCount: Number(f.leads_count || 0),
        leads: (Array.isArray(f?.leads?.data) ? f.leads.data : []).map(
          (ld: any) => {
            const fields: Record<string, string> = {};
            for (const item of Array.isArray(ld?.field_data)
              ? ld.field_data
              : []) {
              const key = String(item?.name || '').toLowerCase();
              const val = Array.isArray(item?.values)
                ? String(item.values[0] || '')
                : '';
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
          }
        ),
      }));

      return res.json({
        ok: true,
        pageName: creds.pageName,
        forms,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Failed to load Facebook Lead Ads.',
      });
    }
  });

  // 7. Import Facebook Messenger / Comment / Lead Ad into CRM
  app.post('/api/facebook/import-lead', (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const senderName = sanitizeText(req.body?.senderName, 120) || 'Facebook Buyer';
      const senderEmail = sanitizeText(req.body?.senderEmail, 160);
      const senderPhone = sanitizeText(req.body?.senderPhone, 40);
      const messageText = sanitizeText(req.body?.messageText, 1200);
      const sourceType = sanitizeText(req.body?.sourceType, 40) || 'Messenger DM';
      const properties = Array.isArray(req.body?.properties)
        ? req.body.properties
        : [];

      const budgetMatch = messageText.match(
        /(\$|USD|INR|₹|£|€)\s?\d[\d,.]*(?:\s?(?:k|m|cr|lakh|million))?/i
      );
      const budget = budgetMatch ? budgetMatch[0] : 'To be confirmed';
      const matched = matchTopPropertiesSimple(messageText, properties);
      const score = messageText.length > 25 ? 84 : 74;

      const newLead = {
        id: `fb_lead_${crypto.randomBytes(4).toString('hex')}`,
        name: senderName,
        email: senderEmail,
        phone: senderPhone,
        source: `Facebook (${sourceType})`,
        budget,
        timeline: 'Within 30 Days',
        propertyInterest:
          matched[0]?.title || messageText.slice(0, 80) || 'Property Inquiry',
        qualificationScore: score,
        status: 'AI Qualified',
        assignedEmployeeId: 'emp-1',
        notes: `[Facebook ${sourceType}] ${messageText}`,
        matchedProperties: matched,
        createdAt: new Date().toISOString(),
      };

      const workspace = loadTenantWorkspace(tenant.tenantId);
      if (workspace) {
        appendLeadToTenantWorkspace(tenant.tenantId, newLead);
      }

      return res.json({
        ok: true,
        lead: newLead,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not import Facebook lead.',
      });
    }
  });

  // 8. AI Reply Drafter for Facebook Messenger & Page Comments
  app.post('/api/facebook/draft-reply', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const senderName = sanitizeText(req.body?.senderName, 120) || 'there';
      const incomingText = sanitizeText(req.body?.incomingText, 1200);
      const kind = req.body?.kind === 'comment' ? 'comment' : 'messenger';
      const customNote = sanitizeText(req.body?.customNote, 500);
      const leadFormUrl = sanitizeMetaHttpsUrl(req.body?.leadFormUrl);
      const properties = Array.isArray(req.body?.properties)
        ? req.body.properties
        : [];

      const vault = loadTenantVault(tenant.tenantId) as any;
      const assistantPrompt = String(
        vault.configs?.facebook_settings?.assistantPrompt || ''
      ).trim();

      const matched = matchTopPropertiesSimple(
        `${incomingText} ${customNote}`,
        properties
      );
      const targets = selectPropertiesForInquiry(
        `${incomingText} ${customNote}`,
        matched
      );
      const listingContext = buildPropertyContextForPrompt(properties, 8);

      const aiCreds = resolveAiCredentialsForFacebook(
        tenant.tenantId,
        deps,
        req.headers as Record<string, any>
      );

      if (aiCreds?.apiKey && deps.callLlmJson) {
        try {
          const systemInstruction = [
            'You are a top-performing real estate brokerage advisor replying on Facebook.',
            kind === 'comment'
              ? 'Write a warm, concise public Facebook post comment reply (2-3 sentences max) sharing the listing details and inviting the commenter to DM for all photos, video, and tour slots.'
              : 'Write a warm, helpful Facebook Messenger reply (plain text). Whenever the buyer asks about any property, include ALL available details of the property (title, highlight tag, status, full address, neighborhood, price, beds, baths, sqft, tour slots) PLUS all photo URLs and walkthrough video URL from Active Inventory, and offer a viewing.',
            assistantPrompt ? `Brokerage instructions: ${assistantPrompt}` : '',
            'Return strictly JSON: {"reply": "..."} with no markdown code fences.',
          ]
            .filter(Boolean)
            .join('\n');

          const userPrompt = [
            `Buyer: ${senderName}`,
            `Incoming ${kind === 'comment' ? 'comment' : 'Messenger message'}: ${
              incomingText || 'Interested in available listings'
            }`,
            customNote ? `Agent note: ${customNote}` : '',
            leadFormUrl ? `Direct inquiry link: ${leadFormUrl}` : '',
            listingContext.length > 0
              ? `Matching properties (complete specs, photos & video):\n${JSON.stringify(listingContext)}`
              : '',
          ]
            .filter(Boolean)
            .join('\n');

          const llmResult = await deps.callLlmJson({
            provider: aiCreds.provider,
            model: aiCreds.model,
            apiKey: aiCreds.apiKey,
            customBaseUrl: aiCreds.customBaseUrl,
            systemInstruction,
            userPrompt,
          });
          const rawReply = sanitizeText(llmResult?.data?.reply, 2600);
          if (rawReply) {
            const replyOut =
              kind === 'messenger' && matched.length > 0
                ? ensureReplyIncludesPropertyDetails(
                    rawReply,
                    matched,
                    `${incomingText} ${customNote}`,
                    { includeMediaUrls: true }
                  )
                : rawReply;
            return res.json({
              ok: true,
              reply: replyOut,
              usedAiModel: `${String(llmResult.usedProvider || aiCreds.provider).toUpperCase()} · ${String(llmResult.usedModel || aiCreds.model)}`,
            });
          }
        } catch {
          // Graceful fallback below
        }
      }

      const topListing = targets[0];
      const dossierBlock = targets
        .map((p) => formatFullPropertyDossierText(p, { includeMediaUrls: true }))
        .join('\n\n');
      const fallbackReply =
        kind === 'comment'
          ? `Hi ${senderName}! Thanks for reaching out — ${
              topListing
                ? `${topListing.title} (${[topListing.address, topListing.neighborhood].filter(Boolean).join(', ')}) at ${topListing.priceFormatted}`
                : 'our latest listings'
            } are currently available for private tours. Send us a quick Messenger note and we'll share all photos, walkthrough video, and details right away!`
          : `Hi ${senderName}, thanks for messaging us! ${
              dossierBlock
                ? `Here are all details, photos, and the walkthrough video:\n\n${dossierBlock}\n\n`
                : 'We have a few active listings that match what you are looking for. '
            }Would you like to schedule a private viewing this week?${
              leadFormUrl ? ` You can also share your preferences here: ${leadFormUrl}` : ''
            }`;

      return res.json({
        ok: true,
        reply: fallbackReply,
        usedAiModel: 'Deterministic Brokerage Template',
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Could not draft Facebook reply.',
      });
    }
  });

  // 9. Send Live Facebook Messenger Reply
  app.post('/api/facebook/send-messenger', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const creds = getTenantFacebookCredentials(tenant.tenantId);
      const recipientId = sanitizeText(req.body?.recipientId, 40);
      const message = sanitizeText(req.body?.message, 2500);
      const recipientLabel =
        sanitizeText(req.body?.recipientLabel, 120) || recipientId;

      if (!META_NUMERIC_ID_RE.test(recipientId)) {
        return res.status(400).json({
          ok: false,
          error: 'Select a valid Messenger conversation or enter a numeric Messenger PSID.',
        });
      }
      if (!message) {
        return res.status(400).json({
          ok: false,
          error: 'Enter a reply message before sending.',
        });
      }

      if (!creds) {
        const hasNango = Boolean(
          getTenantNangoFacebookConnection(tenant.tenantId) ||
            (loadTenantVault(tenant.tenantId) as any).configs?.nango_facebook?.verified
        );
        if (hasNango) {
          const nangoSend = await sendFacebookMessengerViaNangoProxy(tenant.tenantId, {
            recipientId,
            message,
          });
          if (!nangoSend.ok) {
            return res.status(400).json({
              ok: false,
              error: nangoSend.error || 'Could not send Messenger reply via Nango.',
            });
          }
          appendFacebookActivity(tenant.tenantId, {
            id: String(nangoSend.messageId || crypto.randomBytes(4).toString('hex')),
            type: 'messenger_outbound',
            recipient: recipientLabel,
            body: message,
            timestamp: new Date().toISOString(),
          });
          return res.json({
            ok: true,
            messageId: String(nangoSend.messageId || ''),
            recipientId,
          });
        }
        return res.status(400).json({
          ok: false,
          error: 'Connect your Facebook Page first.',
        });
      }

      const graphRes = await fetch(
        `${GRAPH_BASE}/${encodeURIComponent(
          creds.pageId
        )}/messages?access_token=${encodeURIComponent(creds.accessToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipient: { id: recipientId },
            messaging_type: 'RESPONSE',
            message: { text: message },
          }),
        }
      );
      const data = (await graphRes.json().catch(() => ({}))) as any;

      if (!graphRes.ok || data?.error) {
        return res.status(400).json({
          ok: false,
          error:
            data?.error?.message ||
            'Meta Graph API rejected the Messenger reply. Confirm pages_messaging is granted and the buyer messaged within 24 hours.',
        });
      }

      appendFacebookActivity(tenant.tenantId, {
        id: String(data?.message_id || crypto.randomBytes(4).toString('hex')),
        type: 'messenger_outbound',
        recipient: recipientLabel,
        body: message,
        timestamp: new Date().toISOString(),
      });

      return res.json({
        ok: true,
        messageId: String(data?.message_id || ''),
        recipientId,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Failed to send Messenger reply.',
      });
    }
  });

  // 10. Reply to a Facebook Page Post Comment
  app.post('/api/facebook/reply-comment', async (req: Request, res: Response) => {
    try {
      const tenant = resolveRequestTenant(req);
      const creds = getTenantFacebookCredentials(tenant.tenantId);
      const commentId = sanitizeText(req.body?.commentId, 80);
      const message = sanitizeText(req.body?.message, 1500);
      const recipientLabel =
        sanitizeText(req.body?.recipientLabel, 120) || 'Page Comment';

      if (!META_COMPOSITE_ID_RE.test(commentId)) {
        return res.status(400).json({
          ok: false,
          error: 'Select a valid Facebook comment to reply to.',
        });
      }
      if (!message) {
        return res.status(400).json({
          ok: false,
          error: 'Enter a reply message before posting.',
        });
      }

      if (!creds) {
        const hasNango = Boolean(
          getTenantNangoFacebookConnection(tenant.tenantId) ||
            (loadTenantVault(tenant.tenantId) as any).configs?.nango_facebook?.verified
        );
        if (hasNango) {
          const nangoReply = await replyFacebookCommentViaNangoProxy(tenant.tenantId, {
            commentId,
            message,
          });
          if (!nangoReply.ok) {
            return res.status(400).json({
              ok: false,
              error: nangoReply.error || 'Could not reply to Facebook comment via Nango.',
            });
          }
          appendFacebookActivity(tenant.tenantId, {
            id: String(nangoReply.replyId || crypto.randomBytes(4).toString('hex')),
            type: 'comment_reply',
            recipient: recipientLabel,
            body: message,
            timestamp: new Date().toISOString(),
          });
          return res.json({
            ok: true,
            replyId: String(nangoReply.replyId || ''),
            commentId,
          });
        }
        return res.status(400).json({
          ok: false,
          error: 'Connect your Facebook Page first.',
        });
      }

      const graphRes = await fetch(
        `${GRAPH_BASE}/${encodeURIComponent(
          commentId
        )}/comments?access_token=${encodeURIComponent(creds.accessToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message }),
        }
      );
      const data = (await graphRes.json().catch(() => ({}))) as any;

      if (!graphRes.ok || data?.error) {
        return res.status(400).json({
          ok: false,
          error:
            data?.error?.message ||
            'Meta Graph API rejected the comment reply. Confirm pages_manage_engagement is granted.',
        });
      }

      appendFacebookActivity(tenant.tenantId, {
        id: String(data?.id || crypto.randomBytes(4).toString('hex')),
        type: 'comment_reply',
        recipient: recipientLabel,
        body: message,
        timestamp: new Date().toISOString(),
      });

      return res.json({
        ok: true,
        replyId: String(data?.id || ''),
        commentId,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Failed to reply to Facebook comment.',
      });
    }
  });

  // 11. Disconnect Facebook Page
  app.post('/api/facebook/disconnect', async (req: Request, res: Response) => {
    const tenant = resolveRequestTenant(req);
    setTenantSecretPlain(tenant.tenantId, 'FACEBOOK_PAGE_ACCESS_TOKEN', '');
    setTenantSecretPlain(tenant.tenantId, 'FACEBOOK_PAGE_TOKEN', '');
    setTenantSecretPlain(tenant.tenantId, 'FACEBOOK_PAGE_ID', '');

    const vault = loadTenantVault(tenant.tenantId) as any;
    if (vault.configs?.facebook) {
      delete vault.configs.facebook;
      saveTenantVault(tenant.tenantId, vault);
    }
    unregisterTenantChannelRoutes(tenant.tenantId, 'facebook');
    await disconnectTenantNangoByProvider(tenant.tenantId, 'facebook').catch(() => {});

    res.json({ ok: true, connected: false });
  });
}
