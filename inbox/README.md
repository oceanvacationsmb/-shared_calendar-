# Guesty inbox notifications

The calendar API mounts this module only with GUESTY_INBOX_ENABLED=true.
It never sends a Guesty message, changes a reservation or creates tasks.
Keep the existing 15-minute backup enabled through live acceptance.

## Production setup

1. Apply queue.sql in the calendar Supabase database. It uses a dedicated
   RLS-protected table and service-role RPCs. Use the existing SUPABASE_URL,
   SUPABASE_SERVICE_ROLE_KEY and SETTINGS_ADMIN_KEY. No browser database access.
2. On the shared-calendar-api Render service, supply GUESTY_CLIENT_ID and
   GUESTY_CLIENT_SECRET from the existing Guesty Open API integration via
   secret settings. Calendar report keys cannot authenticate inbox requests.
   The calendar settings UI currently writes these OAuth keys to the gaps
   service only. Check Guesty permissions for conversations, reservations,
   listings and webhooks. Run one always-on worker instance. The token is
   memory-cached. Guesty limits new tokens to five per client per day across
   services, so avoid restart loops and coordinate with the gaps service.
3. Configure RESEND_API_KEY (sending only) and GUESTY_INBOX_FROM (bare mailbox
   on a verified sending domain). Confirm provider approval for sending owner
   operational metadata. Optional GUESTY_INBOX_LINK is a verified Guesty
   inbox URL template with {id} in the path. Without it only Guesty-supplied
   conversation URLs are included. No message text or contact fields go to mail.
4. Enable GUESTY_INBOX_ENABLED=true only on production after deployment.
   Startup checks storage, lists subscriptions and creates only a missing
   reservation.messageReceived subscription at
   https://shared-calendar-api.onrender.com/api/webhooks/guesty/inbox
   then reads its signing secret. If managing registration manually, set
   GUESTY_INBOX_SIGNING_SECRET to the matching Svix secret instead. This
   skips subscription management. Never commit keys, tokens or raw payloads.
5. Inspect GET /api/guesty-inbox/status with the existing x-settings-admin-key
   header. Check ready, lastError and recent. The last 30 rows show transport
   redeliveries in duplicates and repeated post IDs as duplicate. Sent means
   provider acceptance. Failed means manual review. An unknown post is retried
   and never replaced with the latest unrelated message. Messages more than
   one hour old on receipt are skipped. A single account's active listings
   are treated as managed. No reservation status filter is applied.
6. Wait for a genuine new inbound guest message. Correlate its timestamp and
   conversation with one sent row and exactly one new Gmail message addressed
   to oceanvacationsmb@gmail.com with subject OCEAN GUESTY NEW MESSAGE.
   Check From, authentication, link and absence of guest data. Confirm delivery
   attempts in Guesty and recheck Gmail after redelivery. Do not send a guest
   reply or turn off backup monitoring as part of this test.

Retries use the same frozen mail and provider idempotency key. A crash releases
the lease after three minutes. Review failed rows before manual replay, especially
after the provider's 24-hour idempotency window. Sent rows discard mail. Protect
and retain the job table for deduplication. To stop, disable the specific Guesty
subscription and turn the flag off. Leave the queue intact.

## Tests and references

Run npm install and node --test *.test.cjs inbox/*.test.cjs with Node 22+.
Tests use local PostgreSQL via PGlite and fake external services.

- https://open-api-docs.guesty.com/docs/webhooks
- https://open-api-docs.guesty.com/docs/webhooks-messages
- https://open-api-docs.guesty.com/reference/accountswebhookcreate
- https://open-api-docs.guesty.com/reference/svixsecretapicontroller_getsecret
- https://open-api-docs.guesty.com/docs/rate-limits
- https://resend.com/docs/dashboard/emails/idempotency-keys
