# Optional EstateFlow to n8n gateway

The app already has direct integrations and per-channel webhook setup. Keep those paths as they are. This gateway is an optional server endpoint for explicitly allowlisted actions that the app does not handle directly. It is disabled until all gateway variables are configured.

## Configure the Render service

In Render, open the app service's **Environment** settings and add:

- `N8N_GATEWAY_API_KEY`: a long random bearer key for trusted callers of EstateFlow's gateway endpoint.
- `N8N_WEBHOOK_TOKEN`: a different long random bearer token that EstateFlow sends to n8n.
- `N8N_AGENCY_ID`: the agency identifier allowed by this deployment. The gateway rejects requests for any other agency. Run separate services and separate n8n credentials per agency; this app's existing vault is single-instance storage and is not a multi-tenant credential store.
- `N8N_ACTION_WEBHOOKS`: a JSON object mapping exact action names to n8n **production** HTTPS webhook URLs, for example `{"create_calendar_event":"https://n8n.example.com/webhook/estateflow/calendar","send_email":"https://n8n.example.com/webhook/estateflow/email","send_whatsapp":"https://n8n.example.com/webhook/estateflow/whatsapp"}`. Only mapped actions can run.
- `N8N_TIMEOUT_MS`: optional integer from 1000 to 30000; defaults to 8000.

Do not put credentials in this repository, workflow JSON, or client-side `VITE_` variables. Never reuse the gateway caller key as the n8n webhook token.

## Call the gateway

Send `POST /api/v1/integrations/n8n/dispatch` with `Authorization: Bearer <N8N_GATEWAY_API_KEY>` and JSON:

```json
{
  "agency_id": "agency_123",
  "action": "create_calendar_event",
  "idempotency_key": "showing-lead-123-v1",
  "data": {
    "lead_id": "lead_123",
    "start_time": "2026-12-05T10:00:00Z"
  }
}
```

The gateway validates the agency, action allowlist, body shape and size, requires HTTPS webhook URLs, forwards the separate webhook bearer token, and applies a bounded timeout. It reserves `agency_id` at the top level and rejects a duplicate inside `data`. Error responses do not include upstream response bodies or secrets. The optional idempotency key is forwarded as both JSON and `Idempotency-Key`; the workflow must persist and deduplicate `(agency_id, action, idempotency_key)` before performing side effects. The gateway does not promise exactly-once processing.

## Import and configure workflows

1. In n8n, create one workflow for each configured action. Add a **Webhook** trigger using POST and a unique path matching the production URL configured above. Use **Header Auth** with header `Authorization` and value `Bearer <N8N_WEBHOOK_TOKEN>`.
2. Check `agency_id` and `action` before app nodes. Reject mismatches. Use the idempotency key with a persistent store (such as a database or n8n-supported data table) before sending messages, creating events, or writing records.
3. Add the Gmail, Google Calendar, WhatsApp Business Cloud, or other app node needed by that action. In n8n's **Credentials** area, create the app credential and complete the provider's OAuth consent or verification. Use n8n's displayed redirect URL, the scopes required by that node, and the provider's app/client setup. Select the saved credential on the node.
4. Test first with a test workflow and non-production data. Test webhook URLs work only while the workflow is listening. After verification, activate/publish the workflow and use its production URL in `N8N_ACTION_WEBHOOKS`.
5. Keep OAuth client secrets and refresh tokens inside n8n's credential store. Imported workflow JSON cannot carry an authenticated connection from one n8n workspace to another; bind credentials after import. Review nodes before activation because a workflow can create real external side effects.

OAuth verification or consent requirements are still controlled by Google, Meta, or the relevant provider. n8n can store and use approved credentials, but it cannot bypass provider approval.

## Test locally

Run `npm test` to execute the gateway tests. They use a mocked n8n endpoint and do not send real messages or create external records.
