export interface NangoConfigInfo {
  ok: boolean;
  configured: boolean;
  secretSource: 'env' | 'vault' | 'none';
  host: string;
  callbackUrl: string;
  webhookUrl: string;
  authIntegrationKey: string;
  liveIntegrations: Array<{ unique_key: string; provider: string }>;
}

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

function getTenantSessionHeaders(): Record<string, string> {
  const token =
    typeof window !== 'undefined'
      ? localStorage.getItem('atelier_license_token_v1') || ''
      : '';
  return token ? { 'X-Tenant-Session': token } : {};
}

export async function safeReadJsonResponse<T = any>(
  res: Response,
  fallbackError = 'Unexpected server response.'
): Promise<T> {
  const raw = await res.text();
  try {
    return JSON.parse(raw) as T;
  } catch {
    const trimmed = raw.trim();
    const looksLikeStatic404 =
      res.status === 404 ||
      trimmed.toLowerCase().includes('page could not be found') ||
      trimmed.toLowerCase().includes('cannot post') ||
      trimmed.toLowerCase().includes('cannot get');

    if (looksLikeStatic404) {
      throw new Error(
        'Backend API endpoint not found on this host (HTTP 404). Make sure you are running on the full-stack Node/Express server URL (not static-only frontend hosting), or use Direct Access Token.'
      );
    }
    throw new Error(
      trimmed
        ? `${fallbackError} (HTTP ${res.status}: ${trimmed.slice(0, 120)})`
        : `${fallbackError} (HTTP ${res.status})`
    );
  }
}

export async function fetchNangoConfig(): Promise<NangoConfigInfo> {
  const res = await fetch('/api/nango/config', {
    credentials: 'include',
    headers: getTenantSessionHeaders(),
  });
  const data = await safeReadJsonResponse<any>(
    res,
    'Could not load Nango configuration.'
  );
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not load Nango configuration.');
  }
  return data as NangoConfigInfo;
}

export async function fetchNangoConnections(): Promise<{
  configured: boolean;
  connections: NangoSavedConnection[];
}> {
  const res = await fetch('/api/nango/connections', {
    credentials: 'include',
    headers: getTenantSessionHeaders(),
  });
  const data = await safeReadJsonResponse<any>(
    res,
    'Could not load Nango connections.'
  );
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not load Nango connections.');
  }
  return {
    configured: Boolean(data.configured),
    connections: Array.isArray(data.connections) ? data.connections : [],
  };
}

export interface NangoCatalogItem {
  name: string;
  displayName: string;
  authMode: string;
  setupType: string;
  setupGuideUrl: string;
  toolCount: number;
}

export interface NangoAgentSessionInfo {
  ok: boolean;
  configured: boolean;
  sessionId?: string;
  mcpUrl?: string;
  expiresAt?: string;
  toolset?: string;
  mcpToolsCount?: number;
  mcpTools: Array<{ name: string; description: string }>;
  error?: string;
}

export async function fetchNangoCatalog(
  search?: string
): Promise<NangoCatalogItem[]> {
  const qs = search?.trim()
    ? `?search=${encodeURIComponent(search.trim())}`
    : '';
  const res = await fetch(`/api/nango/catalog${qs}`, {
    credentials: 'include',
    headers: getTenantSessionHeaders(),
  });
  const data = await safeReadJsonResponse<any>(
    res,
    'Could not query Nango catalog.'
  );
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not query Nango catalog.');
  }
  return Array.isArray(data.items) ? data.items : [];
}

export async function enableNangoIntegration(provider: string): Promise<{
  ok: boolean;
  alreadyExists?: boolean;
  setupRequired?: boolean;
  setupGuideUrl?: string;
  integration?: { unique_key: string; provider: string };
  error?: string;
}> {
  const res = await fetch('/api/nango/integrations/enable', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getTenantSessionHeaders(),
    },
    body: JSON.stringify({ provider }),
  });
  return safeReadJsonResponse(res, 'Could not enable integration.');
}

export async function fetchNangoAgentSession(
  refresh?: boolean
): Promise<NangoAgentSessionInfo> {
  const res = await fetch(
    `/api/nango/agent-session${refresh ? '?refresh=1' : ''}`,
    {
      credentials: 'include',
      headers: getTenantSessionHeaders(),
    }
  );
  const data = await safeReadJsonResponse<any>(
    res,
    'Could not load Nango agent session.'
  );
  return {
    ok: Boolean(data.ok),
    configured: Boolean(data.configured),
    sessionId: data.sessionId,
    mcpUrl: data.mcpUrl,
    expiresAt: data.expiresAt,
    toolset: data.toolset,
    mcpToolsCount: Number(data.mcpToolsCount || 0),
    mcpTools: Array.isArray(data.mcpTools) ? data.mcpTools : [],
    error: data.error,
  };
}

export async function enableAllManagedNangoApps(): Promise<{
  ok: boolean;
  liveIntegrations?: Array<{ unique_key: string; provider: string }>;
  error?: string;
}> {
  const res = await fetch('/api/nango/integrations/enable-all-managed', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getTenantSessionHeaders(),
    },
  });
  return safeReadJsonResponse(res, 'Could not enable managed apps.');
}

export async function disconnectNangoConnection(
  connectionId: string,
  providerConfigKey: string
): Promise<NangoSavedConnection[]> {
  const res = await fetch('/api/nango/disconnect', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getTenantSessionHeaders(),
    },
    body: JSON.stringify({ connectionId, providerConfigKey }),
  });
  const data = await safeReadJsonResponse<any>(
    res,
    'Could not disconnect integration.'
  );
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Could not disconnect integration.');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('atelier:nango-connections-updated'));
  }
  return Array.isArray(data.connections) ? data.connections : [];
}

/**
 * Opens Nango's hosted Connect UI in a popup (never inside an iframe redirect),
 * validates postMessage origin + polls popup.closed for COOP resilience,
 * and finalizes via POST /api/nango/complete.
 */
export async function launchNangoConnectFlow(options: {
  purpose: 'login' | 'channel';
  providerConfigKey?: string;
}): Promise<any> {
  const sessionRes = await fetch('/api/nango/connect-session', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getTenantSessionHeaders(),
    },
    body: JSON.stringify({
      purpose: options.purpose,
      providerConfigKey: options.providerConfigKey || undefined,
    }),
  });
  const sessionData = await safeReadJsonResponse<any>(
    sessionRes,
    'Could not start 1-click connection.'
  );
  if (!sessionRes.ok || !sessionData.ok || !sessionData.connectLink) {
    throw new Error(
      sessionData.error ||
        'Could not start 1-click connection. Please try again shortly.'
    );
  }

  const challengeId = String(sessionData.challengeId || '');
  const challengeToken = String(sessionData.challengeToken || '');
  const width = 560;
  const height = 700;
  const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
  const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);

  const popup = window.open(
    sessionData.connectLink,
    'atelier_nango_connect',
    `width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`
  );
  if (!popup) {
    throw new Error(
      'Popup was blocked by your browser. Allow popups for this site and try again.'
    );
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let pollTimer: number | null = null;
    let statusTimer: number | null = null;
    let completing = false;

    const cleanup = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      if (statusTimer !== null) {
        window.clearInterval(statusTimer);
        statusTimer = null;
      }
      window.removeEventListener('message', handleMessage);
    };

    const finalize = async (
      directConnectionId?: string,
      directProviderKey?: string
    ) => {
      if (completing || settled) return;
      completing = true;
      try {
        const compRes = await fetch('/api/nango/complete', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(challengeToken ? { 'X-Nango-Challenge': challengeToken } : {}),
            ...getTenantSessionHeaders(),
          },
          body: JSON.stringify({
            challengeId,
            challengeToken: challengeToken || undefined,
            connectionId: directConnectionId || undefined,
            providerConfigKey: directProviderKey || undefined,
          }),
        });
        const compData = await safeReadJsonResponse<any>(
          compRes,
          'Could not finalize Nango authorization.'
        );
        if (!compRes.ok || !compData.ok) {
          throw new Error(
            compData.error ||
              'Authorization was not completed inside the Nango popup.'
          );
        }
        settled = true;
        cleanup();
        try {
          if (!popup.closed) popup.close();
        } catch {
          // ignore
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('atelier:nango-connections-updated'));
        }
        resolve(compData);
      } catch (err) {
        settled = true;
        cleanup();
        reject(err);
      }
    };

    const handleMessage = (event: MessageEvent) => {
      const isAppOrigin = event.origin === window.location.origin;
      const isNangoOrigin = event.origin === 'https://connect.nango.dev';
      if (!isAppOrigin && !isNangoOrigin) return;
      if (isAppOrigin && event.source && event.source !== popup) return;

      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'OAUTH_AUTH_SUCCESS') {
        try {
          popup.close();
        } catch {
          // ignore
        }
        void finalize(msg.connectionId, msg.providerConfigKey);
      } else if (
        isNangoOrigin &&
        (msg.type === 'connect' || msg.eventType === 'connect')
      ) {
        const payload = msg.payload || msg.data || msg;
        try {
          popup.close();
        } catch {
          // ignore
        }
        void finalize(payload?.connectionId, payload?.providerConfigKey);
      } else if (msg.type === 'OAUTH_AUTH_ERROR') {
        settled = true;
        cleanup();
        try {
          popup.close();
        } catch {
          // ignore
        }
        reject(
          new Error(
            msg.error || '3rd-party authorization was cancelled or declined.'
          )
        );
      } else if (
        isNangoOrigin &&
        (msg.type === 'error' || msg.eventType === 'error')
      ) {
        const errPayload = msg.payload || msg.data || {};
        settled = true;
        cleanup();
        reject(
          new Error(
            errPayload?.errorMessage ||
              errPayload?.message ||
              '3rd-party authorization failed inside Nango.'
          )
        );
      }
    };

    window.addEventListener('message', handleMessage);

    pollTimer = window.setInterval(() => {
      if (popup.closed && !completing && !settled) {
        void finalize();
      }
    }, 500);

    statusTimer = window.setInterval(() => {
      if (completing || settled || popup.closed) return;
      fetch(
        `/api/nango/challenge-status?challengeId=${encodeURIComponent(
          challengeId
        )}${
          challengeToken
            ? `&challengeToken=${encodeURIComponent(challengeToken)}`
            : ''
        }`,
        {
          credentials: 'include',
          headers: {
            ...(challengeToken ? { 'X-Nango-Challenge': challengeToken } : {}),
            ...getTenantSessionHeaders(),
          },
        }
      )
        .then((r) => safeReadJsonResponse<any>(r))
        .then((status) => {
          if (status?.connected && !completing && !settled) {
            void finalize(status.connectionId, status.providerConfigKey);
          }
        })
        .catch(() => {});
    }, 1500);
  });
}
