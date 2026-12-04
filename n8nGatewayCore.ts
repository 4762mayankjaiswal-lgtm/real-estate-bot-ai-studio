import crypto from 'node:crypto';

const AGENCY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ACTION_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const MAX_REQUEST_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 8 * 1024;

export type GatewayPayload = {
  agency_id: string;
  action: string;
  data?: Record<string, unknown>;
  idempotency_key?: string;
};

export type GatewayResult = { status: number; body: Record<string, unknown> };

function constantTimeMatch(supplied: string, expected: string): boolean {
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  return suppliedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);
}

function readConfiguration(): { agencyId: string; webhookToken: string; timeoutMs: number; webhooks: Record<string, string> } | null {
  const agencyId = process.env.N8N_AGENCY_ID || '';
  const webhookToken = process.env.N8N_WEBHOOK_TOKEN || '';
  const timeoutMs = Number(process.env.N8N_TIMEOUT_MS || '8000');
  let webhooks: unknown;
  try {
    webhooks = JSON.parse(process.env.N8N_ACTION_WEBHOOKS || '{}');
  } catch {
    return null;
  }
  if (!AGENCY_ID_PATTERN.test(agencyId) || webhookToken.length < 16 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000 ||
      !webhooks || typeof webhooks !== 'object' || Array.isArray(webhooks)) return null;
  const entries = Object.entries(webhooks as Record<string, unknown>);
  if (!entries.length) return null;
  const validated: Record<string, string> = {};
  for (const [action, value] of entries) {
    if (!ACTION_PATTERN.test(action) || typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash) return null;
      validated[action] = url.toString();
    } catch {
      return null;
    }
  }
  return { agencyId, webhookToken, timeoutMs, webhooks: validated };
}

function safeJson(value: unknown): string | null {
  try {
    return JSON.stringify(value, (_key, item) => {
      if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('invalid number');
      return item;
    });
  } catch {
    return null;
  }
}

async function readBoundedResponse(response: globalThis.Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error('response too large');
    }
    chunks.push(value);
  }
  if (!total) return null;
  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return JSON.parse(bytes.toString('utf8')) as unknown;
}

export async function dispatchN8nAction(
  body: unknown,
  authorization: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GatewayResult> {
  const callerKey = process.env.N8N_GATEWAY_API_KEY || '';
  if (callerKey.length < 16) return { status: 503, body: { error: 'n8n gateway is not configured' } };
  const match = /^Bearer ([^\s]+)$/i.exec(authorization);
  if (!match || !constantTimeMatch(match[1], callerKey)) return { status: 401, body: { error: 'unauthorized' } };

  const config = readConfiguration();
  if (!config) return { status: 503, body: { error: 'n8n gateway is not configured' } };
  if (constantTimeMatch(callerKey, config.webhookToken)) return { status: 503, body: { error: 'n8n gateway is not configured' } };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 422, body: { error: 'invalid request' } };
  const payload = body as Record<string, unknown>;
  if (Object.keys(payload).some((key) => !['agency_id', 'action', 'data', 'idempotency_key'].includes(key)) ||
      typeof payload.agency_id !== 'string' || !AGENCY_ID_PATTERN.test(payload.agency_id) ||
      typeof payload.action !== 'string' || !ACTION_PATTERN.test(payload.action) ||
      (payload.data !== undefined && (!payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data))) ||
      (payload.idempotency_key !== undefined && (typeof payload.idempotency_key !== 'string' || !IDEMPOTENCY_PATTERN.test(payload.idempotency_key)))) {
    return { status: 422, body: { error: 'invalid request' } };
  }
  const request = payload as GatewayPayload;
  if (request.data && Object.prototype.hasOwnProperty.call(request.data, 'agency_id')) {
    return { status: 422, body: { error: 'invalid request' } };
  }
  if (!constantTimeMatch(request.agency_id, config.agencyId)) return { status: 403, body: { error: 'agency_id is not authorized' } };
  const webhookUrl = config.webhooks[request.action];
  if (!webhookUrl) return { status: 404, body: { error: 'action is not configured' } };

  const encoded = safeJson({
    agency_id: request.agency_id,
    action: request.action,
    data: request.data || {},
    idempotency_key: request.idempotency_key || null,
  });
  if (!encoded) return { status: 422, body: { error: 'invalid request' } };
  if (Buffer.byteLength(encoded, 'utf8') > MAX_REQUEST_BYTES) return { status: 413, body: { error: 'request is too large' } };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.webhookToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (request.idempotency_key) headers['Idempotency-Key'] = request.idempotency_key;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const upstream = await fetchImpl(webhookUrl, {
      method: 'POST', headers, body: encoded, signal: controller.signal,
    });
    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => undefined);
      return { status: 502, body: { error: 'n8n request failed' } };
    }
    try {
      const result = await readBoundedResponse(upstream);
      return { status: 200, body: { status: 'accepted', action: request.action, result } };
    } catch {
      if (controller.signal.aborted) return { status: 504, body: { error: 'n8n request timed out' } };
      return { status: 502, body: { error: 'n8n returned an invalid response' } };
    }
  } catch {
    return controller.signal.aborted
      ? { status: 504, body: { error: 'n8n request timed out' } }
      : { status: 502, body: { error: 'n8n request failed' } };
  } finally {
    clearTimeout(timer);
  }
}
