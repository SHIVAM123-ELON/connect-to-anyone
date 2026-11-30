# API reference

All routes are prefixed with `/api`. Authenticated requests use `Authorization: Bearer <JWT>`. JSON endpoints accept and return `application/json`, except successful logout (`204 No Content`).

## Authentication

| Method | Route | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/auth/guest` | No | Create a rate-limited anonymous guest identity and session; returns `{ "token", "user" }` without requiring credentials |
| `POST` | `/auth/register` | No | Register with `email`, `username`, `password` (8–72 characters), and `fullName` |
| `POST` | `/auth/login` | No | Sign in with email and password |
| `POST` | `/auth/password/forgot` | No | Request a reset email using `{ "email": "..." }`; returns a generic `202` response for registered/unregistered addresses |
| `POST` | `/auth/password/reset` | No | Consume `{ "token": "...", "password": "..." }` once to set a new password (8–72 characters) |
| `POST` | `/auth/otp/request` | No | Request a MSG91 OTP with `{ "phoneNumber": "+919876543210", "intent": "LOGIN" }` or `"REGISTER"` |
| `POST` | `/auth/otp/verify` | No | Verify `{ "phoneNumber": "+919876543210", "otp": "123456", "username": "...", "fullName": "..." }`; name and username are required for an active `REGISTER` challenge |
| `GET` | `/auth/google` | No | Begin Google OAuth; redirects to Google |
| `GET` | `/auth/google/callback` | No | Google callback; redirects to the configured frontend with a short-lived `oauth_code` or an `oauth_error` |
| `POST` | `/auth/google/exchange` | No | Exchange `{ "code": "<oauth_code>" }` once for `{ "token", "user" }` |
| `GET` | `/auth/me` | Yes | Get the current account and profile |
| `POST` | `/auth/logout` | Yes | Revoke the current session and disconnect its sockets |

The frontend creates a guest session automatically when the browser has no valid session, so users can use the app without manually logging in or signing up. Guest accounts have no password or recovery method; clearing browser storage loses access to the guest identity and its private data.
| `GET` | `/notifications?limit=20&before=<ISO-date>` | Yes | Read newest notifications and unread count; max 50 per page |
| `PATCH` | `/notifications/read` | Yes | Mark all unread notifications as read |
| `PATCH` | `/notifications/:id/read` | Yes | Mark one owned notification as read; returns `404` for another user's ID |
| `GET` | `/profile` | Yes | Get your profile, follower/following totals, and current online status |
| `PATCH` | `/profile` | Yes | Update one or more of `username`, `fullName`, `bio`, `city`, `state`, and `isPrivate` |
| `POST` | `/profile/avatar` | Yes | Multipart `file` upload for JPEG/PNG up to 10 MB; returns a five-minute signed `avatarUrl` |
| `DELETE` | `/profile/avatar` | Yes | Remove your profile photo |

Public registration always creates a regular user; it cannot set owner or team roles.

Password reset tokens are random, single-use, expire after 30 minutes, and are stored only as SHA-256 hashes. A successful reset revokes the user's active sessions and invalidates outstanding reset tokens. Forgot-password requests are limited to five per IP per hour and five per account per hour. SMTP must be configured using `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM`; without it, the request returns `503` rather than pretending an email was sent.

Private profiles are omitted from discovery search and cannot be newly followed or messaged. Blocking a user removes any follow relationship in either direction. Profile photos use signed URLs from private storage and are not directly editable through `PATCH /profile`.

Media upload validates file signatures server-side and stores objects in a private R2 bucket. Configure `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY`; video uploads additionally require FFmpeg via `FFMPEG_PATH`. The API returns short-lived presigned media URLs only for posts the authenticated caller may view. Configure bucket CORS to allow `GET` from the frontend origin; keep public bucket access disabled.

OTP requests accept a 10-digit Indian mobile number or a number prefixed with `+91`/`91`. Requests are limited to five per phone number per hour, twenty per hashed source IP per hour, with a 60-second per-number resend cooldown. Each challenge expires after five minutes and allows at most five provider verification attempts. MSG91 credentials and an approved template must be configured; OTP delivery is not available in an unconfigured environment.

Google sign-in requires `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_CALLBACK_URL`. The callback URL must exactly match the Google OAuth client configuration. Google identities require a verified email. Provider integrations have not been live-tested without credentials.

## Users and conversations

| Method | Route | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/users/search?q=<text>` | Yes | Find non-private profiles by username, name, city, or state; minimum 2 characters |
| `GET` | `/users/:username` | Yes | View a public profile, follow state, counts, and online presence; private profiles reveal no details |
| `POST` | `/users/:id/follow` | Yes | Follow a public profile; returns `204` |
| `DELETE` | `/users/:id/follow` | Yes | Unfollow a profile; idempotent, returns `204` |
| `POST` | `/users/:id/block` | Yes | Block a user; blocks prevent further private messages |
| `GET` | `/feed?limit=20&before=<ISO-date>` | Yes | List posts by the caller and followed accounts |
| `POST` | `/posts` | Yes | Multipart upload with `file` and optional `caption`; accepts JPEG/PNG up to 10 MB and MP4/WebM up to 100 MB |
| `GET` | `/posts/:id` | Yes | Get a post visible to the caller; media URLs expire after five minutes |
| `POST` | `/posts/:id/like` | Yes | Like a visible post |
| `DELETE` | `/posts/:id/like` | Yes | Remove your like |
| `GET` | `/posts/:id/comments` | Yes | Read up to 100 comments on a visible post |
| `POST` | `/posts/:id/comments` | Yes | Add `{ "content": "..." }` (1–1000 characters) |
| `POST` | `/posts/:id/share` | Yes | Increment share count and return an application deep link |
| `DELETE` | `/posts/:id` | Yes | Delete your post and its R2 media objects |
| `POST` | `/reports` | Yes | Report another user or visible post with `{ "targetType": "USER"|"POST", "targetId": "...", "reason": "SPAM", "details": "..." }`; duplicate reports from the same user are idempotent |
| `GET` | `/rooms` | Yes | List public rooms with member and message counts |
| `POST` | `/rooms/:id/join` | Yes | Join a public room |
| `GET` | `/conversations` | Yes | List conversations the caller belongs to |
| `POST` | `/conversations/direct` | Yes | Get/create a direct conversation with `{ "userId": "..." }` |
| `GET` | `/conversations/:id/messages?limit=50&before=<ISO-date>` | Yes | Read member-only conversation history with replies, reactions, signed private media URLs, and voice playback |
| `GET` | `/conversations/:id/messages/search?q=<text>&limit=30` | Yes | Search message text in a conversation the caller belongs to; requires 2–100 characters |
| `POST` | `/conversations/:id/attachments` | Yes | Multipart `file`, optional `caption` and `parentMessageId`; send one JPEG/PNG photo (10 MB max) or MP4/WebM video (100 MB max) |
| `POST` | `/conversations/:id/voice` | Yes | Multipart `file` upload of a mono 16 kHz PCM WAV recording (maximum 60 seconds / 2 MiB), with optional `parentMessageId`; persists and returns the message, then emits `message:new` to the conversation |
| `PATCH` | `/messages/:id` | Yes | Edit your own text-only message using `{ "content": "..." }`; edits are timestamped and broadcast |
| `DELETE` | `/messages/:id` | Yes | Soft-delete your own message for conversation members and remove associated private media |
| `PUT` | `/messages/:id/reactions` | Yes | Add/remove your reaction with `{ "emoji": "👍", "active": true }`; supported emoji: 👍 ❤️ 😂 😮 😢 🙏 |
| `GET` | `/rtc/ice-servers` | Yes | Return STUN plus per-user, one-hour TURN credentials when configured |

Voice uploads reject malformed WAV files, unsupported sample rates/channels/encodings, and oversized recordings. The sender must be a current conversation member; private conversations are also checked against blocks. Voice and photo/video files are stored in the configured private R2 bucket, not exposed as public media, and playback/view URLs expire after five minutes. Message history and attachment URLs are only returned to conversation members. Browser recording requires microphone permission and a secure context; R2 credentials must be configured for uploads and playback. Video attachments require FFmpeg to generate a thumbnail.

Replies must point to a non-deleted message in the same conversation. Members can react to messages; only the author can edit or delete a message. Media-bearing messages cannot be edited. Message search is scoped to the caller's conversation membership. Deletion leaves a “Message deleted” placeholder so existing replies remain understandable; associated reactions and media records are removed.

## One-to-one video calls

Calls are available only in an active private conversation with exactly two members. Both participants must grant camera and microphone access in a secure browser context. Call records are persisted with `RINGING`, `ACCEPTED`, `REJECTED`, `ENDED`, or `MISSED` status. Ringing calls expire after 30 seconds; active calls end when a participant hangs up, blocks the other, or disconnects.

The authenticated `GET /rtc/ice-servers` endpoint returns a public STUN server by default. Configure comma-separated `TURN_URLS` and a server-only `TURN_SHARED_SECRET` to enable coturn shared-secret authentication; the API issues time-limited HMAC credentials and does not send the shared secret to browsers. Restrictive networks may require TURN. Set `REDIS_URL` on every API instance to share authenticated Socket.IO user rooms and call signaling; PostgreSQL persists call state and handles stale-ring recovery. Without Redis the server logs that it is in single-instance mode; if Redis is configured but unreachable startup fails.

## Persistent notifications

Notifications are stored per recipient in PostgreSQL and delivered to connected accounts over Socket.IO. Message bodies are not copied into notifications. Supported activity types are private messages, new followers, post likes, post comments, incoming video calls, and owner announcements. `GET /notifications` returns up to 50 newest records and the full unread count; `before` is an exclusive ISO timestamp cursor. `PATCH /notifications/read` marks all unread records read, while `PATCH /notifications/:id/read` only changes records owned by the authenticated user. Notification rows are retained until account deletion.

## Random Connect

| Method | Route | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/random/preferences` | Yes | Read the caller's persisted `ANYWHERE` or `SAME_STATE` preference |
| `PUT` | `/random/preferences` | Yes | Persist `{ "preference": "ANYWHERE"|"SAME_STATE" }` |
| `GET` | `/random/current` | Yes | Restore the caller's active match or waiting-queue status |
| `POST` | `/random/heartbeat` | Yes | Refresh an existing queue entry; active waiting sessions call this periodically, stale entries remain eligible for cleanup |
| `POST` | `/random/connect` | Yes | Join the opt-in queue; an optional `{ "preference": "ANYWHERE"|"SAME_STATE" }` updates the persisted preference, otherwise the saved preference is used |
| `DELETE` | `/random/queue` | Yes | Leave the waiting queue |
| `POST` | `/random/:id/skip` | Yes | End a match as skipped and exclude that pair from future matches |
| `POST` | `/random/:id/end` | Yes | End a match without requesting another |

Queue entries expire after five minutes without a heartbeat. The waiting UI refreshes its queue entry every minute; if a client disconnects or disappears, the entry naturally expires instead of matching a stale account. Same-state matching requires a state in the caller's profile. Matching excludes disabled accounts, blocked pairs, and all previously matched pairs. Requests are serialized with a PostgreSQL advisory lock so a queued account cannot be matched twice concurrently. Both participants receive `random:matched` and `random:ended` Socket.IO events. Blocking a matched participant ends the match.

## Owner

Owner management endpoints require an authenticated account with the database-managed `OWNER` role. Analytics, report review, content moderation, and suspension endpoints also accept `TEAM` accounts only when they have the corresponding explicit permission.

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/owner/overview` | Counts for accounts, online users (current API process), messages, rooms, and direct conversations |
| `POST` | `/owner/announcements` | Broadcast `{ "message": "..." }` (1–280 chars) as persistent notifications to all active accounts; action is audit logged |
| `GET` | `/owner/users?page=1` | List up to 50 accounts; Super Owner or team member with `USERS_SUSPEND` |
| `PATCH` | `/owner/users/:id/suspension` | Suspend/reactivate with `{ "suspended": true|false }`; suspending revokes sessions and disconnects the user's sockets |
| `GET` | `/owner/reports?status=OPEN&page=1` | Review up to 50 reports; status can be `OPEN`, `RESOLVED`, `DISMISSED`, or `ALL`; Super Owner or team member with `REPORTS_REVIEW` or `CONTENT_MODERATE` |
| `PATCH` | `/owner/reports/:id` | Resolve or dismiss using `{ "status": "RESOLVED"|"DISMISSED", "resolutionNote": "..." }`; Super Owner or `REPORTS_REVIEW`; action is audit logged |
| `DELETE` | `/owner/posts/:id` | Remove a reported post and its private R2 media; action is audit logged |
| `GET` | `/owner/team` | List current members and active invitations; Super Owner only |
| `POST` | `/owner/team/invitations` | Create `{ "email": "...", "role": "MODERATOR", "permissions": ["REPORTS_REVIEW"] }`; returns a one-time invitation link; Super Owner only |
| `DELETE` | `/owner/team/invitations/:id` | Revoke an unused invitation; Super Owner only |
| `PATCH` | `/owner/team/:id` | Update a member's role and full permission list; Super Owner only |
| `DELETE` | `/owner/team/:id` | Remove a team member, revoke sessions, and return the account to regular `USER`; Super Owner only |

Team invitation links expire after seven days, are stored as keyed hashes, can be accepted once, and only work for an authenticated account with the invited email address. The server does not send invitation emails; the Super Owner copies and shares the returned link. Public registration cannot choose a team role. Team permissions are individually assigned from `REPORTS_REVIEW`, `CONTENT_MODERATE`, `USERS_SUSPEND`, and `ANALYTICS_VIEW`. Every invite, acceptance, permission change, removal, and revocation is audit logged. A team member never receives access to team management; a member with `USERS_SUSPEND` can list accounts but cannot grant roles.

| Method | Route | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/team/me` | Team member | Return the caller's assigned role and permissions |
| `POST` | `/team/invitations/accept` | Yes | Accept `{ "token": "..." }` when the signed-in email matches the invitation |

Owner accounts cannot be suspended through this endpoint. Every suspension/reactivation, report resolution/dismissal, and owner post deletion is written to the audit log. Private message bodies are not included in the reports workflow.

Report submissions are limited to 10 requests per source IP per hour per API process. This in-memory limit is not shared across multiple API instances.

## Socket.IO events

Connect to the API origin with the Socket.IO `auth` object `{ "token": "<JWT>" }`.

| Event | Direction | Payload / behavior |
| --- | --- | --- |
| `room:join` | Client → server | `{ "conversationId": "..." }`; joins only an existing public room |
| `conversation:join` | Client → server | `{ "conversationId": "..." }`; joins a conversation only after verifying persisted membership |
| `message:send` | Client → server | `{ "conversationId": "...", "content": "...", "parentMessageId": "..."? }`; optional reply target must be an available message in the same conversation; acknowledgment returns `{ ok, message }` or `{ error }` |
| `message:new` | Server → members | Newly persisted message |
| `message:updated` | Server → members | Updated message after its sender edits text |
| `message:deleted` | Server → members | Deleted message ID and timestamp; clients render the retained placeholder |
| `message:reaction` | Server → members | `{ "messageId": "...", "userId": "...", "emoji": "👍", "active": true|false }` |
| `typing:start`, `typing:stop` | Client → server | `{ "conversationId": "..." }`; emitted only to other members |
| `typing` | Server → members | Conversation, user ID, and active state |
| `message:read` | Client → server | `{ "conversationId": "..." }`; updates the member read timestamp |
| `message:read` | Server → other members | Conversation, user ID, and read timestamp |
| `notification:new` | Server → recipient | Persisted activity notification, with actor profile if available |
| `notifications:refresh` | Server → connected authenticated clients | Refresh signal after an owner announcement; clients fetch their own notification records |
| `call:start` | Client → server | `{ "conversationId": "..." }`; acknowledgment returns `{ ok, call }`; only one-to-one private conversation members can initiate |
| `call:incoming` | Server → callee | Call ID, conversation ID, and caller public name |
| `call:accept`, `call:reject`, `call:end` | Client → server | `{ "callId": "..." }`; acknowledgment returns `{ ok }` or `{ error }`; acceptance/rejection is restricted to the callee |
| `call:accepted`, `call:rejected`, `call:ended`, `call:missed` | Server → call participants | Call lifecycle updates; calls expire as missed after 30 seconds without an answer |
| `call:offer`, `call:answer` | Both directions | `{ "callId": "...", "description": { "type": "offer"|"answer", "sdp": "..." } }`; server checks caller/callee roles and relays only to the other participant |
| `call:ice-candidate` | Both directions | `{ "callId": "...", "candidate": { ... } }`; validated ICE candidate relayed only to the other participant |
| `random:matched` | Server → both participants | Match ID, private conversation ID, and the other user's public name |
| `random:ended` | Server → both participants | Match ID, ending user ID, and optional reason |

Socket message payloads are limited to 5,000 characters, with a per-connection in-memory limit of 12 messages per 10 seconds. This is not a distributed production rate limiter.

Voice and photo/video uploads persist their message and media record before emitting the same `message:new` event as text messages. Events include short-lived signed URLs only for conversation members. Message edits/deletes and reactions are persisted before the corresponding Socket.IO event is emitted.

The Socket.IO Redis adapter is enabled when `REDIS_URL` is set. It routes user rooms, call signaling, and notification events between instances; clients authenticated on one API instance can receive events emitted by another. Configure load-balancer sticky sessions when allowing HTTP long-polling fallback. Socket rate limits and online-user metrics remain per-process.

