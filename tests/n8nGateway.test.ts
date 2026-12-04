import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { dispatchN8nAction } from '../n8nGatewayCore.ts';

const ENV_KEYS = ['N8N_GATEWAY_API_KEY', 'N8N_WEBHOOK_TOKEN', 'N8N_AGENCY_ID', 'N8N_ACTION_WEBHOOKS', 'N8N_TIMEOUT_MS'];
const savedEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
const validPayload = { agency_id: 'agency_123', action: 'create_calendar_event' };

function configure() {
  process.env.N8N_GATEWAY_API_KEY = 'caller-secret-at-least-16';
  process.env.N8N_WEBHOOK_TOKEN = 'n8n-secret-at-least-16';
  process.env.N8N_AGENCY_ID = 'agency_123';
  process.env.N8N_ACTION_WEBHOOKS = JSON.stringify({ create_calendar_event: 'https://n8n.example/webhook/calendar' });
  process.env.N8N_TIMEOUT_MS = '8000';
}

afterEach(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('forwards an allowlisted action with agency, auth, and idempotency', async () => {
  configure();
  let captured: RequestInit | undefined;
  const result = await dispatchN8nAction({
    ...validPayload,
    idempotency_key: 'showing-123-v1',
    data: { lead_id: 'lead_123' },
  }, 'Bearer caller-secret-at-least-16', async (_url, init) => {
    captured = init;
    return new Response(JSON.stringify({ eventId: 'test-1' }), { status: 200 });
  });
  assert.deepEqual(result, {
    status: 200,
    body: { status: 'accepted', action: 'create_calendar_event', result: { eventId: 'test-1' } },
  });
  assert.equal(captured?.method, 'POST');
  assert.equal(new Headers(captured?.headers).get('authorization'), 'Bearer n8n-secret-at-least-16');
  assert.equal(new Headers(captured?.headers).get('idempotency-key'), 'showing-123-v1');
  assert.deepEqual(JSON.parse(String(captured?.body)), {
    agency_id: 'agency_123', action: 'create_calendar_event', idempotency_key: 'showing-123-v1', data: { lead_id: 'lead_123' },
  });
});

test('rejects unauthorized callers and other agencies without calling n8n', async () => {
  configure();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return new Response('{}'); };
  const badCaller = await dispatchN8nAction(validPayload, 'Bearer wrong', fetchImpl);
  assert.equal(badCaller.status, 401);
  const wrongAgency = await dispatchN8nAction({ ...validPayload, agency_id: 'agency_other' }, 'Bearer caller-secret-at-least-16', fetchImpl);
  assert.equal(wrongAgency.status, 403);
  assert.equal(calls, 0);
});

test('rejects unconfigured actions and malformed requests without calling n8n', async () => {
  configure();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return new Response('{}'); };
  const unconfigured = await dispatchN8nAction({ ...validPayload, action: 'delete_everything' }, 'Bearer caller-secret-at-least-16', fetchImpl);
  assert.equal(unconfigured.status, 404);
  const invalid = await dispatchN8nAction({ ...validPayload, extra: true }, 'Bearer caller-secret-at-least-16', fetchImpl);
  assert.equal(invalid.status, 422);
  const nestedAgency = await dispatchN8nAction({ ...validPayload, data: { agency_id: 'agency_other' } }, 'Bearer caller-secret-at-least-16', fetchImpl);
  assert.equal(nestedAgency.status, 422);
  assert.equal(calls, 0);
});

test('maps timeouts to a safe 504 response', async () => {
  configure();
  process.env.N8N_TIMEOUT_MS = '1000';
  const result = await dispatchN8nAction(validPayload, 'Bearer caller-secret-at-least-16', (_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  }));
  assert.deepEqual(result, { status: 504, body: { error: 'n8n request timed out' } });
});

test('does not expose upstream error text or accept non-HTTPS URLs', async () => {
  configure();
  const upstreamFailure = await dispatchN8nAction(validPayload, 'Bearer caller-secret-at-least-16', async () => new Response('secret upstream stack trace', { status: 500 }));
  assert.deepEqual(upstreamFailure, { status: 502, body: { error: 'n8n request failed' } });
  process.env.N8N_ACTION_WEBHOOKS = JSON.stringify({ create_calendar_event: 'http://n8n.example/webhook/calendar' });
  const invalidUrl = await dispatchN8nAction(validPayload, 'Bearer caller-secret-at-least-16', async () => new Response('{}'));
  assert.equal(invalidUrl.status, 503);
  process.env.N8N_ACTION_WEBHOOKS = JSON.stringify({ create_calendar_event: 'https://n8n.example/webhook/calendar' });
  process.env.N8N_WEBHOOK_TOKEN = process.env.N8N_GATEWAY_API_KEY;
  const reusedToken = await dispatchN8nAction(validPayload, 'Bearer caller-secret-at-least-16', async () => new Response('{}'));
  assert.equal(reusedToken.status, 503);
});
