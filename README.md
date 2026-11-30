# Connect to Anyone

A React and TypeScript social chat application with an Express API, PostgreSQL persistence, automatic anonymous guest sessions (no account required), authenticated Socket.IO messaging, user profiles, private R2 media, voice messages, and opt-in Random Connect.

> This remains an incremental release, not the complete production platform in the original specification. Email/password, OTP/OAuth flows, profile editing, private profile photos, privacy controls, people search, follow/unfollow, the R2-backed photo/video feed, private photo/video and voice messages, message replies/reactions/edit/delete/search, persistent Random Connect preferences, one-to-one WebRTC video calling, persistent activity notifications, typing indicators, read receipts, user/post reporting, Super Owner moderation, and owner-issued team invitations with explicit permissions are implemented in code. Team invitations create a one-time link for the owner to share; no invitation email is sent. MSG91/Google/R2 still need credentials for live provider checks. Video processing and thumbnails require FFmpeg. Redis multi-instance support requires a configured Redis service. Real two-device video-call and TURN relay tests remain deployment checks. Do not present this as a finished social network.

## Requirements

- Node.js 20+
- PostgreSQL 15+
- npm 10+

## Local setup

1. Copy `.env.example` to `backend\.env` and set `DATABASE_URL` and a random `JWT_SECRET` of at least 32 characters.
2. To enable phone OTP, configure `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID` for a MSG91 template that sends a six-digit OTP. To enable Google sign-in, configure the Google OAuth client and register the exact `GOOGLE_CALLBACK_URL` as an authorized redirect URI. To enable password recovery, configure SMTP using `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM`. To enable photo, video, and voice uploads, configure a private Cloudflare R2 bucket and the `R2_*` values below. FFmpeg must be installed and available at `FFMPEG_PATH` for video thumbnail generation. Video calls work with the default STUN server; production deployments should configure a TURN service using `TURN_URLS` and `TURN_SHARED_SECRET` (coturn shared-secret auth). These integrations are optional for local email/password development, except SMTP for password recovery.
3. Install dependencies from the repository root:

   ```sh
   npm install
   ```

4. Generate the Prisma client and create/apply the database migration:

   ```sh
   npm run db:generate
   npm run db:migrate --workspace backend -- --name initial
   npm run db:seed
   ```

   For an existing installation, apply checked-in migrations non-interactively from `backend\` with `npx prisma migrate deploy`.

5. Start the frontend and API:

   ```sh
   npm run dev
   ```

   The frontend is served at `http://localhost:5173`; the API listens at `http://localhost:4000`.

6. To designate the sole Super Owner, first register the intended account, then run:

   ```sh
   npm run owner:grant --workspace backend -- owner@example.com
   ```

   Confirm the email at the interactive prompt. The command refuses to grant a second owner. Never expose database credentials or run the grant command from a public endpoint.

## Configuration

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET` | JWT signing secret; minimum 32 characters |
| `FRONTEND_ORIGIN` | Exact browser origin allowed by CORS and Socket.IO |
| `PORT` | API port (default `4000`) |
| `NODE_ENV` | Runtime environment |
| `VITE_API_URL` | Optional frontend API base URL (default `http://localhost:4000/api`) |
| `MSG91_AUTH_KEY` | MSG91 server-side API key for OTP; never expose it to the frontend |
| `MSG91_TEMPLATE_ID` | MSG91 approved OTP template ID |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth web client credentials |
| `GOOGLE_CALLBACK_URL` | Exact API callback URL registered with Google |
| `SMTP_HOST` / `SMTP_PORT` | SMTP server hostname and port for password-reset email |
| `SMTP_SECURE` | Set `true` for implicit TLS (commonly port 465), `false` for STARTTLS (commonly port 587) |
| `SMTP_USER` / `SMTP_PASSWORD` | SMTP account credentials; keep server-side only |
| `EMAIL_FROM` | Verified sender address for reset emails |
| `R2_ENDPOINT` | HTTPS S3-compatible Cloudflare R2 endpoint |
| `R2_BUCKET` | Private bucket name |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | Server-side R2 credentials with object read/write/delete access |
| `FFMPEG_PATH` | FFmpeg executable path used to generate video thumbnails (default `ffmpeg`) |
| `TURN_URLS` | Optional comma-separated `turn:` / `turns:` service URLs; enables TURN relay |
| `TURN_SHARED_SECRET` | Server-only coturn shared secret; API issues one-hour, per-user HMAC credentials |
| `REDIS_URL` | Optional Redis connection URL for cross-instance Socket.IO; required for multi-instance deployment |

Never use the example secret in a deployed environment. Secrets belong in your deployment provider's secret manager.

## Commands

- `npm run dev` — run API and Vite development server.
- `npm run build` — build both workspaces.
- `npm run typecheck` — type-check both workspaces.
- `npm run db:generate` — generate Prisma Client.
- `npm run db:migrate --workspace backend -- --name <name>` — apply/create a Prisma migration.
- `npm run db:seed` — create the initial public `Welcome` room.

## Implemented API

See [documentation/API.md](documentation/API.md) for routes and authorization behavior. All API routes are under `/api`; Socket.IO is hosted on the same origin as the API.

## Security and operations

- Passwords are hashed with bcrypt; request bodies are schema-validated; Helmet, exact-origin CORS, authentication rate limiting, OTP request/attempt limits, and message size/rate checks are enabled.
- When no valid session exists, the frontend automatically requests a guest identity; guest-session creation is rate-limited. Guest identities have no password or recovery method, and clearing browser storage loses access to that identity and its private data.
- JWTs are bearer tokens backed by revocable database sessions. The browser keeps the active token in `sessionStorage` and persists the guest token in `localStorage`; protect against XSS and terminate TLS in production.
- OTP values are handled by MSG91 rather than stored in this database; only challenge metadata, expiry, attempt count, and a hash of the request IP are persisted. Google OAuth uses a single-use state value and a short-lived, hashed exchange code.
- Password recovery uses one-time, 30-minute reset links. Only a SHA-256 hash of each random token is stored; successfully changing a password revokes the user's active sessions and invalidates other reset links. Forgot-password requests return a generic response to avoid confirming whether an email is registered. Configure SMTP before using this flow.
- Media objects must remain private in R2; the API issues five-minute presigned read URLs only after checking post visibility. Configure the bucket's CORS policy to allow `GET` from `FRONTEND_ORIGIN`. Never enable public bucket access or expose R2 credentials to the browser.
- Voice messages are recorded in the browser as mono 16 kHz PCM WAV, limited to 60 seconds and 2 MiB. The authenticated API verifies the WAV structure and conversation membership, stores the file privately in R2, persists its message/media relation, and issues short-lived playback URLs only to conversation members. Voice uploads require a working private R2 configuration and microphone permission in a secure browser context; actual R2 delivery has not been live-tested without credentials.
- One-to-one WebRTC calls use authenticated Socket.IO signaling and database-backed call lifecycle records. Calls are available only in private two-member conversations, require both participants to grant camera/microphone permission, and are ended when either participant hangs up, blocks the other, or disconnects. The default STUN configuration may not connect through restrictive NATs; configure TURN for production. TURN shared secrets stay on the API, which issues short-lived credentials. With `REDIS_URL` configured, the Socket.IO Redis adapter routes call signaling and user-room events across API instances; PostgreSQL holds call state and recovers stale ringing calls.
- Activity notifications for private messages, follows, post likes/comments, incoming calls, and owner announcements are persisted in PostgreSQL and delivered over Socket.IO. Users can read, mark one/all as read, and open the related conversation, profile, or post. Notification records are retained until their recipient account is deleted.
- Set `REDIS_URL` on every API instance to enable the Socket.IO Redis adapter. When Redis is configured but unreachable the API fails startup rather than silently running isolated instances. Without it, the API explicitly runs in single-instance mode. Redis adapter shares user-room signaling and broadcasts; PostgreSQL remains the source of truth for calls and notifications. Use sticky sessions if the load balancer permits Socket.IO long-polling fallback; WebSocket-only deployments do not need polling stickiness.
- Random Connect matches only users who explicitly join its queue, supports any-state or same-state preferences, persists the selected preference in the user's profile, creates a private conversation, excludes blocked and previously matched pairs, and emits match/end events over Socket.IO. Queue entries expire after five minutes of inactivity; the waiting screen refreshes the active queue every minute, while abandoned entries still expire.
- Private and public conversation messages support member-authorized search, replies, reactions, sender-only text edits/deletes, and private photo/video attachments. Attachments are signature-validated, limited to one file per message (JPEG/PNG up to 10 MB, MP4/WebM up to 100 MB), stored in private R2, and exposed with short-lived signed URLs. Video attachments require FFmpeg for thumbnails. Deleted messages are soft-deleted; associated media records are removed and their stored objects are cleaned up.
- Members can report another account or a visible post with a reason and optional context. The Super Owner can review, resolve, dismiss, suspend reported accounts, or remove reported posts; moderation actions are audit logged. Private message contents are deliberately excluded from this reporting workflow.
- Only the Super Owner can create/revoke team invitations or change member roles and permissions. Invite links are single-use, email-bound, expire after seven days, and are stored as keyed hashes. Team permissions gate analytics, report review, content removal, and account suspension independently; removal revokes the member's active sessions. Team members cannot grant roles or access team management.
- Conversation history and socket message delivery verify membership server-side. The database, not client role input, controls owner privileges.
- Socket.IO online-user counts and message/RTC rate limits are still process-local; use shared rate limiting and a shared presence store before relying on cross-instance analytics or distributed abuse limits.
- Configure PostgreSQL backups, monitoring, log retention, abuse review, privacy/retention policies, account deletion, and incident-response procedures before any public launch.
- OTP and Google OAuth paths require configured credentials and live-provider verification. R2 uploads and FFmpeg thumbnail generation are implemented but require configured services. Redis adapter connectivity and real two-device WebRTC/TURN calls require deployment-level integration testing.

## Project layout

- `frontend/` — Vite, React, TypeScript, responsive interface.
- `backend/` — Express API, Socket.IO, authentication, and Prisma integration.
- `backend/prisma/` — PostgreSQL schema and initial room seeder.
- `documentation/` — API reference.

