# Chatoid

A real-time, responsive messaging PWA built on Cloudflare Workers, D1 and Durable Objects.

## Stack
- Cloudflare Workers: API, authentication, authorization and static asset delivery.
- Cloudflare D1: accounts, chats, messages, reactions, pins, notifications and small attachment blobs.
- SQLite-backed Durable Objects: real-time chat WebSockets, presence and typing.
- Workers Static Assets: frontend/PWA.

## Current features
- Username/password accounts, signed HttpOnly sessions and editable profiles.
- Direct chats and groups, member roles, group details and membership controls.
- Real-time messages, presence, named typing indicators, read receipts and unread counts.
- Replies, reactions, edit/delete, forwarding, pins and message search.
- In-app notifications and foreground browser notifications.
- Per-user archive/mute controls, disappearing-message durations and starred messages (backend/API support).
- Small image/document/voice attachments stored in D1 without R2 or a payment method.
- Green/white light theme, green/black dark theme and responsive mobile layout.

## No-card storage limitation
R2 is not required or configured. D1 stores attachment bytes directly, with a deliberately conservative 48 KB per-file cap. This is suitable only for tiny files; it is not a replacement for object storage. Larger files are rejected with a clear message. Voice recordings may exceed the cap quickly. Do not increase this limit without reviewing D1 request/row limits and storage quotas.

## Polls and notifications
- Group/direct conversation polls support 2–10 options, single or multiple choice, live vote refresh and per-user vote changes.
- The service worker can display and handle background `push` events; subscription records are stored in D1. **A push sender/VAPID configuration is not yet wired**, so background delivery is not active in this build. Foreground notifications remain available.

## Android WebView app
- Native Android wrapper project lives in `android/` and loads the HTTPS Chatoid site.
- GitHub Actions builds an installable APK and publishes it to the `latest` GitHub Release on main updates. The APK uses the Android debug signing key for easy installation/testing; it is not Play Store production signing.
- Latest APK: https://github.com/harshit2k9/Chatoid-Real-Time-Communication-Hub/releases/latest/download/Chatoid.apk
- Android WebView push delivery is not enabled. Reliable native background notifications require a Firebase Cloud Messaging project and app credentials.

## Cloudflare Dashboard setup
1. Confirm the existing D1 database binding is named `DB` and points to `chatoid-db`.
2. Confirm the Durable Object binding is named `CHAT_ROOMS` and its class is `ChatRoom`.
3. Confirm static assets use the `ASSETS` binding.
4. Add/confirm the Worker secret `JWT_SECRET` (at least 32 random characters); never commit it.
5. Apply migrations `0004_chat_controls_and_d1_attachments.sql` and `0005_polls_and_push_subscriptions.sql` to the existing D1 database using **Workers & Pages → D1 → chatoid-db → Console**, in order and only once, after the earlier schema migrations are applied.
6. Deploy the latest GitHub-connected Worker from the Cloudflare dashboard.

No R2 bucket, card, paid plan or terminal is required for the small-attachment mode.

## Important security/product limitations
- Chatoid is **not end-to-end encrypted**. Messages are stored in D1 and the Worker can access them.
- This is not a complete WhatsApp clone. It does not yet implement voice/video calls, end-to-end encryption, Status/Stories, Channels, Communities, multi-device sync, encrypted backups, contact syncing, account recovery, fully working background push delivery, voice/video calls, end-to-end encryption, Status/Stories, Channels, Communities, multi-device sync, encrypted backups, contact syncing, account recovery or full abuse-reporting/moderation.
- Disappearing messages are retention controls, not secure deletion guarantees; copies/screenshots may remain outside the app.
- The service worker can receive push events, but a VAPID-signed push sender is not configured yet; do not describe background delivery as active.
- Review authentication, rate limiting, quotas, backup and abuse controls before inviting real users.
