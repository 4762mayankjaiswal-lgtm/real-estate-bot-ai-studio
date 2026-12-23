import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { sanitizeTenantId } from './tenantStore.ts';
import { getNangoHost, getNangoSecretKey } from './nangoRouter.ts';

export interface NangoAgentSessionInfo {
  sessionId: string;
  sessionToken: string;
  mcpUrl: string;
  expiresAt: string;
  toolset: Record<string, unknown>;
}

export interface NangoMcpToolSummary {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

interface ConnectedMcpContext {
  session: NangoAgentSessionInfo;
  tools: NangoMcpToolSummary[];
  createdAt: number;
}

const globalAgentStore = globalThis as typeof globalThis & {
  __atelierNangoAgentCache?: Map<string, ConnectedMcpContext>;
};

function getAgentCache(): Map<string, ConnectedMcpContext> {
  if (!globalAgentStore.__atelierNangoAgentCache) {
    globalAgentStore.__atelierNangoAgentCache = new Map();
  }
  return globalAgentStore.__atelierNangoAgentCache;
}

export function clearNangoAgentSessionCache(tenantId?: string): void {
  const cache = getAgentCache();
  if (tenantId) {
    cache.delete(sanitizeTenantId(tenantId));
  } else {
    cache.clear();
  }
}

/**
 * Step 3 from Nango Quickstart: Create a scoped, expiring Agent Session via
 * POST https://api.nango.dev/sessions with nango_create_connection enabled.
 */
export async function createNangoAgentSession(
  rawTenantId: string
): Promise<NangoAgentSessionInfo> {
  const secretKey = getNangoSecretKey();
  if (!secretKey) {
    throw new Error(
      'App integration service is currently unavailable.'
    );
  }

  const endUserId = sanitizeTenantId(rawTenantId || 'admin_default');
  const host = getNangoHost();

  const resp = await fetch(`${host}/sessions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      tenant: {
        connections: {
          any: [{ tags: { end_user_id: endUserId } }],
        },
      },
      toolset: '*',
      meta_tools: {
        nango_create_connection: {
          enabled: true,
          tags: { end_user_id: endUserId },
        },
      },
    }),
  });

  const text = await resp.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }

  const data = json?.data || json;
  if (!resp.ok || !data?.mcp_url || !data?.session_token) {
    const errMsg =
      json?.error?.message ||
      json?.message ||
      `Nango Agent Session request failed (HTTP ${resp.status}). Make sure your Nango API key has Agent Sessions permissions.`;
    throw new Error(errMsg);
  }

  return {
    sessionId: String(data.session_id || ''),
    sessionToken: String(data.session_token || ''),
    mcpUrl: String(data.mcp_url || ''),
    expiresAt: String(
      data.expires_at || new Date(Date.now() + 15 * 60 * 1000).toISOString()
    ),
    toolset: (data.toolset && typeof data.toolset === 'object'
      ? data.toolset
      : {}) as Record<string, unknown>,
  };
}

/**
 * Step 4 from Nango Quickstart: Connect to Nango's remote MCP server using
 * StreamableHTTPClientTransport and Bearer session_token.
 */
async function connectNangoMcpClient(
  session: NangoAgentSessionInfo
): Promise<Client> {
  const client = new Client({
    name: 'atelier-estate-brokerage-agent',
    version: '1.0.0',
  });
  const transport = new StreamableHTTPClientTransport(new URL(session.mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${session.sessionToken}`,
      },
    },
  });
  await client.connect(transport);
  return client;
}

export async function getOrCreateNangoMcpContext(
  rawTenantId: string,
  forceRefresh = false
): Promise<{
  session: NangoAgentSessionInfo;
  tools: NangoMcpToolSummary[];
}> {
  const tenantId = sanitizeTenantId(rawTenantId || 'admin_default');
  const cache = getAgentCache();
  const cached = cache.get(tenantId);

  if (!forceRefresh && cached) {
    const expMs = new Date(cached.session.expiresAt).getTime();
    const ageMs = Date.now() - cached.createdAt;
    if ((Number.isNaN(expMs) || expMs - Date.now() > 60_000) && ageMs < 180_000) {
      return { session: cached.session, tools: cached.tools };
    }
  }

  const session = await createNangoAgentSession(tenantId);
  const client = await connectNangoMcpClient(session);
  try {
    const listed = await client.listTools();
    const tools: NangoMcpToolSummary[] = Array.isArray(listed?.tools)
      ? listed.tools.map((t: any) => ({
          name: String(t.name || ''),
          description: String(t.description || ''),
          inputSchema: (t.inputSchema && typeof t.inputSchema === 'object'
            ? t.inputSchema
            : undefined) as Record<string, unknown> | undefined,
        }))
      : [];

    cache.set(tenantId, {
      session,
      tools,
      createdAt: Date.now(),
    });
    return { session, tools };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function executeNangoMcpToolCall(
  rawTenantId: string,
  toolName: string,
  toolArguments: Record<string, unknown>
): Promise<{
  ok: boolean;
  outputText: string;
  connectUrl?: string;
  rawResult?: unknown;
}> {
  const tenantId = sanitizeTenantId(rawTenantId || 'admin_default');
  const ctx = await getOrCreateNangoMcpContext(tenantId);

  const runOnce = async (session: NangoAgentSessionInfo) => {
    const client = await connectNangoMcpClient(session);
    try {
      const result: any = await client.callTool({
        name: toolName,
        arguments: toolArguments || {},
      });
      const contentArr = Array.isArray(result?.content) ? result.content : [];
      const textParts = contentArr
        .map((c: any) => {
          if (typeof c?.text === 'string') return c.text;
          return JSON.stringify(c);
        })
        .filter(Boolean);
      const outputText =
        textParts.join('\n').trim() || JSON.stringify(result || {});

      // Extract any Nango connect_link returned by nango_create_connection or tool errors
      const linkMatch = outputText.match(
        /https:\/\/connect\.nango\.dev\/[^\s"'<>)\]]+/i
      );

      // Invalidate cache if a new connection link was issued so next run refreshes tools
      if (toolName.includes('create_connection') || linkMatch) {
        clearNangoAgentSessionCache(tenantId);
      }

      return {
        ok: !result?.isError,
        outputText,
        connectUrl: linkMatch ? linkMatch[0] : undefined,
        rawResult: result,
      };
    } finally {
      await client.close().catch(() => {});
    }
  };

  try {
    return await runOnce(ctx.session);
  } catch {
    // Session may have expired on Nango side; create a fresh session and retry once
    const freshCtx = await getOrCreateNangoMcpContext(tenantId, true);
    return await runOnce(freshCtx.session);
  }
}
