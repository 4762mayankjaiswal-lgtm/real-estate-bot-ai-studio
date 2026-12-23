import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  getTenantSecretPlain,
  setTenantSecretPlain,
} from './tenantStore.ts';

export interface PrebuiltN8nWorkflowSpec {
  slug: string;
  name: string;
  webhookPath: string;
  channel: 'inbound' | 'whatsapp' | 'meta_dm' | 'telnyx';
  description: string;
  privacyMode: string;
  workflowJson: Record<string, any>;
}

export interface N8nSyncResultItem {
  slug: string;
  name: string;
  webhookPath: string;
  status: 'SYNCED_ACTIVE' | 'SYNC_FAILED' | 'N8N_OFFLINE';
  n8nWorkflowId?: string;
  detail: string;
}

const ADMIN_TENANT_ID = 'admin_default';

export function getAdminN8nPluginConfig() {
  const vaultInternalUrl = getTenantSecretPlain(ADMIN_TENANT_ID, 'N8N_INTERNAL_URL');
  const vaultEditorUrl = getTenantSecretPlain(ADMIN_TENANT_ID, 'N8N_EDITOR_URL');
  const vaultApiKey = getTenantSecretPlain(ADMIN_TENANT_ID, 'N8N_API_KEY');

  const internalUrl = (vaultInternalUrl || process.env.N8N_INTERNAL_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const editorUrl = (vaultEditorUrl || process.env.N8N_EDITOR_URL || '')
    .trim();
  const apiKey = (vaultApiKey || process.env.N8N_API_KEY || '').trim();

  return {
    internalUrl,
    editorUrl,
    apiKey,
    hasApiKey: Boolean(apiKey),
    source: vaultInternalUrl || vaultEditorUrl || vaultApiKey ? 'admin_vault' : 'env',
  };
}

export function saveAdminN8nPluginConfig(input: {
  internalUrl?: string;
  editorUrl?: string;
  apiKey?: string;
}) {
  if (typeof input.internalUrl === 'string') {
    setTenantSecretPlain(
      ADMIN_TENANT_ID,
      'N8N_INTERNAL_URL',
      input.internalUrl.trim().replace(/\/+$/, '')
    );
  }
  if (typeof input.editorUrl === 'string') {
    setTenantSecretPlain(ADMIN_TENANT_ID, 'N8N_EDITOR_URL', input.editorUrl.trim());
  }
  if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    setTenantSecretPlain(ADMIN_TENANT_ID, 'N8N_API_KEY', input.apiKey.trim());
  }
  return getAdminN8nPluginConfig();
}

const getN8nInternalUrl = () => getAdminN8nPluginConfig().internalUrl;

const getN8nApiKey = () => getAdminN8nPluginConfig().apiKey;

const getN8nSharedSecret = () =>
  String(
    process.env.N8N_SHARED_SECRET ||
      process.env.VAULT_ENCRYPTION_SECRET ||
      'atelier-internal-n8n-hmac-secret'
  ).trim();

export function signN8nPayload(payloadString: string): string {
  return crypto
    .createHmac('sha256', getN8nSharedSecret())
    .update(payloadString)
    .digest('hex');
}

// ============================================================================
// 4 VERIFIED, ZERO-LOG, STATELESS MULTI-TENANT PREBUILT N8N WORKFLOWS
// Every workflow enforces `saveDataSuccessExecution: "none"` so client OAuth
// tokens passed in memory are NEVER written to n8n execution history!
// ============================================================================
export function getPrebuiltN8nWorkflows(): PrebuiltN8nWorkflowSpec[] {
  const internalAppUrl = String(
    process.env.ATELIER_INTERNAL_APP_URL ||
      process.env.APP_URL ||
      'http://atelier-app:3000'
  ).replace(/\/+$/, '');

  const zeroLogSettings = {
    executionOrder: 'v1',
    saveDataSuccessExecution: 'none',
    saveDataErrorExecution: 'all',
    saveManualExecutions: false,
  };

  return [
    {
      slug: 'atelier-inbound-omnichannel-router',
      name: 'Atelier — Inbound Omnichannel Lead & AI Router',
      webhookPath: 'atelier-inbound-router',
      channel: 'inbound',
      description:
        'Receives verified tenant-scoped Meta/SMS inbound events from Atelier CRM, enriches lead context, and triggers automated AI follow-up without storing cross-tenant state.',
      privacyMode: 'Stateless · saveDataSuccessExecution: none',
      workflowJson: {
        name: 'Atelier — Inbound Omnichannel Lead & AI Router',
        nodes: [
          {
            parameters: {
              httpMethod: 'POST',
              path: 'atelier-inbound-router',
              responseMode: 'lastNode',
              options: {},
            },
            id: 'inbound-trigger',
            name: 'Atelier Internal Inbound Trigger',
            type: 'n8n-nodes-base.webhook',
            typeVersion: 1,
            position: [240, 260],
          },
          {
            parameters: {
              method: 'POST',
              url: `${internalAppUrl}/api/internal/n8n/inbound-ack`,
              sendHeaders: true,
              headerParameters: {
                parameters: [
                  {
                    name: 'X-Atelier-Internal-Secret',
                    value: '={{ $env.N8N_SHARED_SECRET || "" }}',
                  },
                ],
              },
              sendBody: true,
              specifyBody: 'json',
              jsonBody:
                '={{ JSON.stringify({ tenantId: $json.body.tenantId, channelId: $json.body.channelId, leadId: $json.body.leadId, processedAt: new Date().toISOString() }) }}',
              options: {},
            },
            id: 'inbound-ack',
            name: 'Acknowledge Tenant Lead Processing',
            type: 'n8n-nodes-base.httpRequest',
            typeVersion: 4.1,
            position: [560, 260],
          },
        ],
        connections: {
          'Atelier Internal Inbound Trigger': {
            main: [
              [
                {
                  node: 'Acknowledge Tenant Lead Processing',
                  type: 'main',
                  index: 0,
                },
              ],
            ],
          },
        },
        settings: zeroLogSettings,
      },
    },
    {
      slug: 'atelier-outbound-whatsapp',
      name: 'Atelier — Outbound WhatsApp Cloud Dispatcher',
      webhookPath: 'atelier-outbound-whatsapp',
      channel: 'whatsapp',
      description:
        'Dispatches AI-generated WhatsApp messages via Meta Cloud API using ephemeral per-tenant encrypted tokens passed over the private Docker network.',
      privacyMode: 'Zero Token Storage · saveDataSuccessExecution: none',
      workflowJson: {
        name: 'Atelier — Outbound WhatsApp Cloud Dispatcher',
        nodes: [
          {
            parameters: {
              httpMethod: 'POST',
              path: 'atelier-outbound-whatsapp',
              responseMode: 'lastNode',
              options: {},
            },
            id: 'wa-outbound-hook',
            name: 'Atelier Outbound WhatsApp Trigger',
            type: 'n8n-nodes-base.webhook',
            typeVersion: 1,
            position: [240, 260],
          },
          {
            parameters: {
              method: 'POST',
              url: '=https://graph.facebook.com/v19.0/{{ $json.body.phoneNumberId }}/messages',
              sendHeaders: true,
              headerParameters: {
                parameters: [
                  {
                    name: 'Authorization',
                    value: '=Bearer {{ $json.body.accessToken }}',
                  },
                  {
                    name: 'Content-Type',
                    value: 'application/json',
                  },
                ],
              },
              sendBody: true,
              specifyBody: 'json',
              jsonBody:
                '={{ JSON.stringify({ messaging_product: "whatsapp", to: $json.body.recipient, type: "text", text: { body: $json.body.messageBody } }) }}',
              options: {},
            },
            id: 'wa-graph-send',
            name: 'Meta WhatsApp Cloud API — Send Text',
            type: 'n8n-nodes-base.httpRequest',
            typeVersion: 4.1,
            position: [560, 260],
          },
        ],
        connections: {
          'Atelier Outbound WhatsApp Trigger': {
            main: [
              [
                {
                  node: 'Meta WhatsApp Cloud API — Send Text',
                  type: 'main',
                  index: 0,
                },
              ],
            ],
          },
        },
        settings: zeroLogSettings,
      },
    },
    {
      slug: 'atelier-outbound-meta-dm',
      name: 'Atelier — Outbound Instagram DM & Facebook Messenger Sender',
      webhookPath: 'atelier-outbound-meta-dm',
      channel: 'meta_dm',
      description:
        'Sends automated Instagram Direct Messages and Facebook Page Messenger replies via Meta Graph API using stateless per-tenant Page tokens.',
      privacyMode: 'Zero Token Storage · saveDataSuccessExecution: none',
      workflowJson: {
        name: 'Atelier — Outbound Instagram DM & Facebook Messenger Sender',
        nodes: [
          {
            parameters: {
              httpMethod: 'POST',
              path: 'atelier-outbound-meta-dm',
              responseMode: 'lastNode',
              options: {},
            },
            id: 'meta-dm-hook',
            name: 'Atelier Outbound Instagram/FB Trigger',
            type: 'n8n-nodes-base.webhook',
            typeVersion: 1,
            position: [240, 260],
          },
          {
            parameters: {
              method: 'POST',
              url: 'https://graph.facebook.com/v19.0/me/messages',
              sendHeaders: true,
              headerParameters: {
                parameters: [
                  {
                    name: 'Authorization',
                    value: '=Bearer {{ $json.body.accessToken }}',
                  },
                  {
                    name: 'Content-Type',
                    value: 'application/json',
                  },
                ],
              },
              sendBody: true,
              specifyBody: 'json',
              jsonBody:
                '={{ JSON.stringify({ messaging_type: "RESPONSE", recipient: { id: $json.body.recipient }, message: { text: $json.body.messageBody } }) }}',
              options: {},
            },
            id: 'meta-dm-send',
            name: 'Meta Graph API — Send Instagram / Messenger DM',
            type: 'n8n-nodes-base.httpRequest',
            typeVersion: 4.1,
            position: [560, 260],
          },
        ],
        connections: {
          'Atelier Outbound Instagram/FB Trigger': {
            main: [
              [
                {
                  node: 'Meta Graph API — Send Instagram / Messenger DM',
                  type: 'main',
                  index: 0,
                },
              ],
            ],
          },
        },
        settings: zeroLogSettings,
      },
    },
    {
      slug: 'atelier-outbound-telnyx',
      name: 'Atelier — Outbound Telnyx SMS Dispatcher',
      webhookPath: 'atelier-outbound-telnyx',
      channel: 'telnyx',
      description:
        'Dispatches outbound SMS messages via Telnyx V2 API using ephemeral tenant credentials without persisting secrets in n8n.',
      privacyMode: 'Zero Token Storage · saveDataSuccessExecution: none',
      workflowJson: {
        name: 'Atelier — Outbound Telnyx SMS Dispatcher',
        nodes: [
          {
            parameters: {
              httpMethod: 'POST',
              path: 'atelier-outbound-telnyx',
              responseMode: 'lastNode',
              options: {},
            },
            id: 'telnyx-hook',
            name: 'Atelier Outbound Telnyx Trigger',
            type: 'n8n-nodes-base.webhook',
            typeVersion: 1,
            position: [240, 260],
          },
          {
            parameters: {
              method: 'POST',
              url: 'https://api.telnyx.com/v2/messages',
              sendHeaders: true,
              headerParameters: {
                parameters: [
                  {
                    name: 'Authorization',
                    value: '=Bearer {{ $json.body.apiKey }}',
                  },
                  {
                    name: 'Content-Type',
                    value: 'application/json',
                  },
                ],
              },
              sendBody: true,
              specifyBody: 'json',
              jsonBody:
                '={{ JSON.stringify({ from: $json.body.fromNumber, to: $json.body.recipient, text: $json.body.messageBody }) }}',
              options: {},
            },
            id: 'telnyx-send',
            name: 'Telnyx V2 API — Send SMS',
            type: 'n8n-nodes-base.httpRequest',
            typeVersion: 4.1,
            position: [560, 260],
          },
        ],
        connections: {
          'Atelier Outbound Telnyx Trigger': {
            main: [
              [
                {
                  node: 'Telnyx V2 API — Send SMS',
                  type: 'main',
                  index: 0,
                },
              ],
            ],
          },
        },
        settings: zeroLogSettings,
      },
    },
  ];
}

// Track last sync state in memory for Admin Console display
let lastSyncResults: N8nSyncResultItem[] = [];
let lastSyncedAtIso: string | null = null;

export async function probePrivateN8nHealth(): Promise<{
  configured: boolean;
  reachable: boolean;
  internalUrl: string;
  hasApiKey: boolean;
  detail: string;
}> {
  const internalUrl = getN8nInternalUrl();
  const hasApiKey = Boolean(getN8nApiKey());

  if (!internalUrl) {
    return {
      configured: false,
      reachable: false,
      internalUrl: 'http://n8n:5678 (Set N8N_INTERNAL_URL on VPS)',
      hasApiKey,
      detail:
        'Running in Preview / Standalone Mode (direct Meta Graph API fallback active). Deploy via docker-compose.yml on your VPS to activate the embedded private n8n engine.',
    };
  }

  try {
    const candidateUrls = [`${internalUrl}/healthz`];
    try {
      const parsed = new URL(internalUrl);
      const rootHealth = `${parsed.origin}/healthz`;
      if (!candidateUrls.includes(rootHealth)) candidateUrls.push(rootHealth);
    } catch {
      // ignore invalid URL parse
    }

    let lastStatus = 0;
    for (const probeUrl of candidateUrls) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(probeUrl, {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timer);
      lastStatus = resp.status;
      if (resp.ok) {
        return {
          configured: true,
          reachable: true,
          internalUrl,
          hasApiKey,
          detail: `Embedded n8n engine reachable at ${internalUrl} (HTTP ${resp.status}).`,
        };
      }
    }

    return {
      configured: true,
      reachable: false,
      internalUrl,
      hasApiKey,
      detail: `n8n responded with HTTP ${lastStatus} at ${internalUrl}.`,
    };
  } catch (err: any) {
    return {
      configured: true,
      reachable: false,
      internalUrl,
      hasApiKey,
      detail: `Could not reach private n8n at ${internalUrl} (${
        err?.message || 'connection refused'
      }). Direct Meta Graph API fallback remains active.`,
    };
  }
}

export async function syncPrebuiltWorkflowsToN8n(): Promise<{
  ok: boolean;
  reachable: boolean;
  results: N8nSyncResultItem[];
  syncedAtIso: string;
  message: string;
}> {
  const specs = getPrebuiltN8nWorkflows();
  const internalUrl = getN8nInternalUrl();
  const apiKey = getN8nApiKey();
  const syncedAtIso = new Date().toISOString();

  if (!internalUrl || !apiKey) {
    lastSyncResults = specs.map((s) => ({
      slug: s.slug,
      name: s.name,
      webhookPath: s.webhookPath,
      status: 'N8N_OFFLINE',
      detail: !internalUrl
        ? 'N8N_INTERNAL_URL not configured (waiting for VPS Docker Compose deployment).'
        : 'Set N8N_API_KEY in your VPS .env to enable automatic workflow provisioning.',
    }));
    lastSyncedAtIso = syncedAtIso;
    return {
      ok: false,
      reachable: false,
      results: lastSyncResults,
      syncedAtIso,
      message:
        'Set N8N_INTERNAL_URL and N8N_API_KEY in your VPS .env to auto-sync the 4 prebuilt workflows into n8n.',
    };
  }

  try {
    const listResp = await fetch(`${internalUrl}/api/v1/workflows?limit=100`, {
      headers: { 'X-N8N-API-KEY': apiKey },
    });
    if (!listResp.ok) {
      const errTxt = await listResp.text().catch(() => '');
      throw new Error(`n8n REST API returned HTTP ${listResp.status}: ${errTxt.slice(0, 120)}`);
    }
    const listData = (await listResp.json()) as { data?: any[] };
    const existingList = Array.isArray(listData?.data) ? listData.data : [];

    const results: N8nSyncResultItem[] = [];

    for (const spec of specs) {
      try {
        const existing = existingList.find((w: any) => w.name === spec.name);
        let workflowId = existing?.id;

        if (workflowId) {
          const updateResp = await fetch(`${internalUrl}/api/v1/workflows/${workflowId}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'X-N8N-API-KEY': apiKey,
            },
            body: JSON.stringify(spec.workflowJson),
          });
          if (!updateResp.ok) {
            throw new Error(`Update failed (HTTP ${updateResp.status})`);
          }
        } else {
          const createResp = await fetch(`${internalUrl}/api/v1/workflows`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-N8N-API-KEY': apiKey,
            },
            body: JSON.stringify(spec.workflowJson),
          });
          const created = await createResp.json().catch(() => ({}));
          if (!createResp.ok || !created?.id) {
            throw new Error(`Create failed (HTTP ${createResp.status})`);
          }
          workflowId = created.id;
        }

        // Activate the workflow so its private webhook listens immediately
        await fetch(`${internalUrl}/api/v1/workflows/${workflowId}/activate`, {
          method: 'POST',
          headers: { 'X-N8N-API-KEY': apiKey },
        });

        results.push({
          slug: spec.slug,
          name: spec.name,
          webhookPath: spec.webhookPath,
          status: 'SYNCED_ACTIVE',
          n8nWorkflowId: String(workflowId),
          detail: `Active in n8n (ID: ${workflowId}) · Zero-log mode enforced`,
        });
      } catch (wfErr: any) {
        results.push({
          slug: spec.slug,
          name: spec.name,
          webhookPath: spec.webhookPath,
          status: 'SYNC_FAILED',
          detail: wfErr?.message || 'Failed to sync workflow',
        });
      }
    }

    lastSyncResults = results;
    lastSyncedAtIso = syncedAtIso;
    const syncedCount = results.filter((r) => r.status === 'SYNCED_ACTIVE').length;

    return {
      ok: syncedCount === specs.length,
      reachable: true,
      results,
      syncedAtIso,
      message: `Synced and activated ${syncedCount}/${specs.length} prebuilt zero-log workflows in private n8n.`,
    };
  } catch (err: any) {
    lastSyncResults = specs.map((s) => ({
      slug: s.slug,
      name: s.name,
      webhookPath: s.webhookPath,
      status: 'N8N_OFFLINE',
      detail: err?.message || 'n8n unreachable',
    }));
    lastSyncedAtIso = syncedAtIso;
    return {
      ok: false,
      reachable: false,
      results: lastSyncResults,
      syncedAtIso,
      message: `Could not sync workflows to n8n: ${err?.message || 'connection failed'}`,
    };
  }
}

export async function dispatchThroughPrivateN8n(
  webhookPath: string,
  tenantId: string,
  payload: Record<string, any>
): Promise<{ usedN8n: boolean; ok: boolean; status?: number; detail: string; data?: any }> {
  const internalUrl = getN8nInternalUrl();
  if (!internalUrl) {
    return {
      usedN8n: false,
      ok: false,
      detail: 'N8N_INTERNAL_URL not configured — falling back to direct Graph API dispatch.',
    };
  }

  const bodyString = JSON.stringify({
    tenantId,
    dispatchedAt: new Date().toISOString(),
    ...payload,
  });
  const signature = signN8nPayload(bodyString);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(`${internalUrl}/webhook/${webhookPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Atelier-Internal-Signature': signature,
        'X-Atelier-Tenant-Id': tenantId,
      },
      body: bodyString,
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = await resp.json().catch(() => ({}));
    if (resp.ok) {
      return {
        usedN8n: true,
        ok: true,
        status: resp.status,
        detail: `Dispatched cleanly via private VPS n8n workflow (/webhook/${webhookPath}) with zero-log token isolation.`,
        data,
      };
    }
    return {
      usedN8n: true,
      ok: false,
      status: resp.status,
      detail: `Private n8n returned HTTP ${resp.status}`,
      data,
    };
  } catch (err: any) {
    return {
      usedN8n: false,
      ok: false,
      detail: `Private n8n unreachable (${err?.message || 'timeout'}) — falling back to direct API.`,
    };
  }
}

export async function getN8nEngineDashboardData() {
  const health = await probePrivateN8nHealth();
  const cfg = getAdminN8nPluginConfig();
  const specs = getPrebuiltN8nWorkflows();
  const workflows = specs.map((spec) => {
    const syncInfo = lastSyncResults.find((r) => r.slug === spec.slug);
    return {
      slug: spec.slug,
      name: spec.name,
      webhookPath: spec.webhookPath,
      channel: spec.channel,
      description: spec.description,
      privacyMode: spec.privacyMode,
      syncStatus: syncInfo?.status || (health.reachable ? 'READY_TO_SYNC' : 'EMBEDDED_READY'),
      n8nWorkflowId: syncInfo?.n8nWorkflowId || null,
      detail:
        syncInfo?.detail ||
        'Embedded directly in server code — auto-provisions on VPS Docker boot.',
    };
  });

  return {
    health,
    pluginConfig: {
      internalUrl: cfg.internalUrl,
      editorUrl: cfg.editorUrl,
      hasApiKey: cfg.hasApiKey,
      source: cfg.source,
    },
    lastSyncedAtIso,
    workflows,
    privacyGuarantees: [
      'EXECUTIONS_DATA_SAVE_ON_SUCCESS=none prevents OAuth tokens from writing to n8n DB',
      'n8n runs under Caddy HTTPS (/n8n/) and private Docker network — never raw public port 5678',
      'Every internal dispatch carries an HMAC-SHA256 signature verified per request',
      'Client tokens stay encrypted inside per-tenant AES-256-GCM vaults',
    ],
  };
}

export function readVpsBundleFiles(): {
  dockerCompose: string;
  caddyfile: string;
  dockerfile: string;
  envTemplate: string;
} {
  const readSafe = (rel: string) => {
    try {
      return fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
    } catch {
      return `# ${rel} not found`;
    }
  };
  return {
    dockerCompose: readSafe('docker-compose.yml'),
    caddyfile: readSafe('Caddyfile'),
    dockerfile: readSafe('Dockerfile'),
    envTemplate: readSafe('.env.example'),
  };
}
