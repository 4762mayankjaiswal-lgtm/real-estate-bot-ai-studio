import crypto from 'crypto';
import type { Request, Response } from 'express';
import { parseCookieHeader } from './tenantStore.ts';

/**
 * Resolve the canonical public APP_URL from environment first (required inside
 * reverse-proxied / iframe environments), falling back to forwarded headers.
 */
export function getResolvedAppUrl(req?: Request): string {
  const envUrl = String(process.env['APP_URL'] || '')
    .trim()
    .replace(/\/+$/, '');
  if (
    envUrl &&
    (envUrl.startsWith('https://') || envUrl.startsWith('http://')) &&
    !envUrl.includes('MY_APP_URL')
  ) {
    return envUrl;
  }

  if (req) {
    const proto = String(
      req.headers['x-forwarded-proto'] || req.protocol || 'https'
    )
      .split(',')[0]
      .trim();
    const host = String(
      req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000'
    )
      .split(',')[0]
      .trim();
    if (host) {
      return `${proto}://${host}`.replace(/\/+$/, '');
    }
  }

  return 'http://localhost:3000';
}

function getOAuthSigningSecret(): string {
  return `${
    process.env['VAULT_ENCRYPTION_SECRET'] ||
    'atelier-estate-default-32byte-key!'
  }:oauth-hmac-v1`;
}

export function signHmacPayload(
  payload: Record<string, unknown>,
  purpose = 'default'
): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url'
  );
  const sig = crypto
    .createHmac('sha256', `${getOAuthSigningSecret()}:${purpose}`)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyHmacPayload<T = Record<string, unknown>>(
  token: string,
  purpose = 'default'
): T | null {
  try {
    const [encoded, sig] = String(token || '').split('.');
    if (!encoded || !sig) return null;
    const expected = crypto
      .createHmac('sha256', `${getOAuthSigningSecret()}:${purpose}`)
      .update(encoded)
      .digest('base64url');

    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expected, 'utf8');
    if (sigBuf.length !== expBuf.length) return null;
    if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    );
    if (parsed && typeof parsed.exp === 'number' && Date.now() > parsed.exp) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

/**
 * Sets a cross-site compatible HttpOnly cookie for AI Studio preview iframes.
 * Never sets Partitioned so cookies issued inside the /auth/callback popup are
 * readable inside the preview iframe.
 */
export function setCrossSiteCookie(
  res: Response,
  name: string,
  value: string,
  maxAgeMs: number
): void {
  res.cookie(name, value, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/',
    maxAge: maxAgeMs,
  });
}

export function clearCrossSiteCookie(res: Response, name: string): void {
  res.clearCookie(name, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/',
  });
}

export function getRequestCookie(req: Request, name: string): string {
  const cookies = parseCookieHeader(req.headers.cookie);
  return cookies[name] || '';
}

/**
 * Validates Origin/Referer for cookie-authenticated state-changing requests.
 */
export function isAllowedRequestOrigin(
  req: Request,
  expectedAppUrl?: string
): boolean {
  const originHeader = String(req.headers.origin || '').trim();
  const refererHeader = String(req.headers.referer || '').trim();

  const allowedOrigins = new Set<string>();
  const resolved = (expectedAppUrl || getResolvedAppUrl(req)).replace(
    /\/+$/,
    ''
  );
  if (resolved) {
    try {
      allowedOrigins.add(new URL(resolved).origin);
    } catch {
      // ignore invalid URL
    }
  }

  const host = String(
    req.headers['x-forwarded-host'] || req.headers.host || ''
  )
    .split(',')[0]
    .trim();
  if (host) {
    allowedOrigins.add(`https://${host}`);
    allowedOrigins.add(`http://${host}`);
  }

  if (originHeader) {
    try {
      const origin = new URL(originHeader).origin;
      return allowedOrigins.has(origin);
    } catch {
      return false;
    }
  }

  if (refererHeader) {
    try {
      const refOrigin = new URL(refererHeader).origin;
      return allowedOrigins.has(refOrigin);
    } catch {
      return false;
    }
  }

  // Non-browser API callers with explicit tenant/bearer header do not rely on cookies
  const hasExplicitToken = Boolean(
    req.headers['x-tenant-session'] || req.headers['authorization']
  );
  return hasExplicitToken;
}

export function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function renderOAuthCallbackHtml(options: {
  ok: boolean;
  type: 'OAUTH_AUTH_SUCCESS' | 'OAUTH_AUTH_ERROR';
  title: string;
  message: string;
  payload?: Record<string, unknown>;
}): string {
  const safeMessage = safeJsonForInlineScript({
    type: options.type,
    ok: options.ok,
    ...(options.payload || {}),
  });

  const escapedTitle = options.title
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const escapedBody = options.message
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapedTitle}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #FAF9F7; color: #09090B; margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
    .card { max-width: 420px; width: 100%; background: #FFFFFF; border: 1px solid #E4E4E7; border-radius: 14px; padding: 28px; box-sizing: border-box; text-align: center; }
    .status { display: inline-block; font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: ${options.ok ? '#047857' : '#B91C1C'}; margin-bottom: 10px; }
    h1 { font-size: 18px; font-weight: 600; margin: 0 0 8px; }
    p { font-size: 13px; color: #52525B; line-height: 1.5; margin: 0 0 20px; }
    button { background: #09090B; color: #FFFFFF; border: 0; border-radius: 10px; padding: 10px 18px; font-size: 12px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <div class="status">${options.ok ? 'Authorization Verified' : 'Authorization Failed'}</div>
    <h1>${escapedTitle}</h1>
    <p>${escapedBody}</p>
    <button type="button" onclick="window.close()">Close Window</button>
  </div>
  <script>
    (function () {
      var msg = ${safeMessage};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(msg, window.location.origin);
        }
      } catch (e) {}
      setTimeout(function () {
        try { window.close(); } catch (e) {}
      }, 280);
    })();
  </script>
</body>
</html>`;
}
