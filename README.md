# Chatoid

A real-time messaging application built entirely on Cloudflare's developer platform.

## Stack

- **Cloudflare Workers** — API, authentication, authorization and static asset delivery.
- **Cloudflare D1** — users, conversations, memberships, messages and read timestamps.
- **Cloudflare Durable Objects (SQLite-backed)** — live WebSocket rooms, message events and typing indicators.
- **Workers Static Assets** — responsive PWA frontend.

The core app does not require Supabase, Firebase, a separate server, or an external database. File attachments and outbound email are intentionally not enabled in this no-card-first milestone; R2 can be added after its account/billing activation requirements are confirmed.

## Features in this milestone

- Username/password registration and sign-in.
- Secure, HTTP-only session cookie.
- Profile display name and about text.
- Search people by username or display name.
- Direct conversations and group creation.
- Persistent text messages with real-time delivery.
- Typing indicators and read timestamps.
- Responsive desktop/mobile layout and basic PWA shell.

## Cloudflare setup

1. Create a D1 database named `chatoid-db` in the Cloudflare dashboard, or run `npx wrangler d1 create chatoid-db`.
2. Copy its database ID into `wrangler.jsonc` at `d1_databases[0].database_id`.
3. Install Wrangler locally: `npm install --save-dev wrangler`.
4. Set a long random session-signing secret: `npx wrangler secret put JWT_SECRET`.
5. Apply the schema: `npx wrangler d1 migrations apply chatoid-db --remote`.
6. Deploy: `npx wrangler deploy`.

For local development, run `npx wrangler d1 migrations apply chatoid-db --local` and `npx wrangler dev`.

## Free-tier notes

Cloudflare documents a Workers Free allowance of 100,000 requests/day; D1 includes daily row read/write allowances and 5 GB total storage; SQLite-backed Durable Objects are available on Workers Free with their own daily limits. If a free limit is exceeded, some requests can fail until the quota resets. Check the current official limits before inviting users or enabling public access.

## Security and product limitations

- Passwords are PBKDF2-SHA-256 hashed with per-user random salts. Session tokens are signed and stored in an HttpOnly, Secure, SameSite cookie.
- Keep `JWT_SECRET` in Wrangler secrets; never commit it.
- This is an early-stage messaging app, not an end-to-end encrypted messenger. Messages are stored in D1 and are not E2E encrypted.
- There is no email verification, password-reset email, account recovery, attachment storage, voice/video calling, push notification delivery, moderation workflow, or production abuse/rate-limiting system in this milestone.
- Review and test the app, database permissions, account flows, quotas and abuse controls before using it with real users.
