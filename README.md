# 🎯 ApplyTrack

> **Cal AI / Linear-style minimal job application tracker with Zero-Effort Gmail Sync, Groq AI Follow-Up Ghostwriter, and Mobile PWA Share Target.**

[![Live Frontend](https://img.shields.io/badge/Frontend-Vercel-black?style=flat&logo=vercel)](https://apply-track-1h5z.vercel.app/)
[![Backend API](https://img.shields.io/badge/Backend-Render-46E3B7?style=flat&logo=render&logoColor=white)](https://applytrack-580j.onrender.com/health)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue?style=flat&logo=typescript)](https://www.typescriptlang.org/)
[![Fastify](https://img.shields.io/badge/Fastify-4.x-black?style=flat&logo=fastify)](https://www.fastify.io/)
[![React](https://img.shields.io/badge/React-18-61DAFB?style=flat&logo=react)](https://react.dev/)
[![Prisma](https://img.shields.io/badge/Prisma-5.x-2D3748?style=flat&logo=prisma)](https://www.prisma.io/)
[![Neon Database](https://img.shields.io/badge/Postgres-Neon-00E599?style=flat&logo=postgresql&logoColor=white)](https://neon.tech/)
[![Upstash Redis](https://img.shields.io/badge/Redis-Upstash-00E599?style=flat&logo=redis)](https://upstash.com/)
[![Groq AI](https://img.shields.io/badge/AI-Groq%20Llama%203.3%2070B-F55036?style=flat)](https://groq.com/)

---

## 🌐 Live Production Deployments

| Service | Platform | URL | Health / Verification |
| :--- | :--- | :--- | :--- |
| **Frontend PWA** | Vercel | [https://apply-track-1h5z.vercel.app](https://apply-track-1h5z.vercel.app) | ![Status](https://img.shields.io/badge/Status-Live-success) |
| **Backend REST API** | Render | [https://applytrack-580j.onrender.com](https://applytrack-580j.onrender.com) | ![Status](https://img.shields.io/badge/Status-Live-success) |
| **API Health Check** | Render | [https://applytrack-580j.onrender.com/health](https://applytrack-580j.onrender.com/health) | `{"status":"ok"}` (liveness; use `/ready` for dependencies) |
| **Pub/Sub Push Webhook** | Google Cloud | `POST /api/v1/webhooks/google-pubsub?token=<TOKEN>` | HMAC Timing-Safe Verification |

---

## ⚡ The Problem & The Solution

### The Core Pain Point
Job applicants send 30–50+ cold emails and portal applications across LinkedIn, Internshala, and career boards:
* **90% of cold applications die** because applicants forget to follow up at the right cadence.
* **Manual spreadsheet tracking is tedious**, requiring copy-pasting links, dates, and statuses.
* **Mobile email tracking is broken**: Chrome extensions are useless when sending cold emails from the Gmail mobile app on iOS or Android.

### The ApplyTrack Way (Zero Manual Effort)
1. **Gmail Auto-Sync (Killer Feature):** Connect Gmail once via OAuth. Whenever you send a job application from your desktop or phone Gmail app, ApplyTrack auto-detects it via Google Cloud Pub/Sub and tracks it seamlessly in the background.
2. **Strict Privacy (`gmail.metadata`):** Operates under restricted Google API scopes. **Zero email body text is ever read, transferred, or stored.** Only metadata (sender domain, subject, timestamp, thread ID) is processed.
3. **Linear-Inspired Kanban Board:** Keyboard-friendly, high-contrast dark aesthetic (`Applied` ➔ `OA / Assessment` ➔ `Interview` ➔ `Offer` / `Rejected` / `Ghosted`).
4. **AI Follow-Up Ghostwriter:** Powered by **Groq Llama 3.3 70B**. Monitors threads for replies. If no response arrives by Day 4, Day 8, or Day 14, it drafts tailored in-thread follow-up emails referencing your real projects.
5. **In-Memory Resume AI Context Vault:** Upload a PDF resume to extract target roles, skills, and project summaries via in-memory parsing (`pdf-parse`) and Groq AI structuring — with **zero permanent document storage**.
6. **Mobile PWA & Android Web Share Target:** Installable on Android & iOS. Direct Android Share Sheet integration allows 1-tap card creation directly from LinkedIn or Chrome into ApplyTrack.

---

## 🏗️ High-Level System Architecture

```mermaid
flowchart TB
    subgraph ClientTier["Client Tier (Frontend)"]
        SPA["React 18 SPA (TypeScript + Vite)"]
        PWA["PWA Service Worker + Push Client"]
        ShareTarget["Android Web Share Target"]
    end

    subgraph IngressTier["API Gateway & Webhooks (Render)"]
        FastifyServer["Fastify REST Server"]
        JWTSentry["JWT Authentication Sentry"]
        PubSubWebhook["Google Cloud Pub/Sub Webhook (/api/v1/webhooks/google-pubsub)"]
    end

    subgraph AsyncTier["Background Worker Pool (BullMQ)"]
        IngestQ["Queue: Email Ingest & Noise Filter"]
        WatchQ["Queue: Daily Gmail Watch Renewal"]
        CronQ["Queue: Follow-up & Deadline Radar"]
    end

    subgraph StorageTier["Persistence & Caching"]
        Postgres[(PostgreSQL - Neon Serverless)]
        RedisCache[(Redis - Upstash Serverless)]
    end

    subgraph CloudEcosystem["External Services"]
        GooglePubSub["Google Cloud Pub/Sub (Push)"]
        GmailAPI["Gmail API (users.watch & metadata)"]
        GroqAI["Groq AI (Llama 3.3 70B Versatile)"]
        WebPush["Web Push (VAPID Service)"]
    end

    %% Client Traffic
    SPA <-->|REST API + Bearer JWT| FastifyServer
    PWA <-->|Web Push Subscriptions| FastifyServer
    ShareTarget --> SPA

    %% Ingestion Traffic
    GmailAPI -->|Mailbox Delta Notification| GooglePubSub
    GooglePubSub -->|Push HTTP POST with Token| PubSubWebhook
    PubSubWebhook -->|Verify & Deduplicate| FastifyServer

    %% Async Dispatch
    FastifyServer --> IngestQ
    FastifyServer <--> RedisCache
    FastifyServer <--> Postgres
    FastifyServer <--> GroqAI

    %% Worker Operations
    IngestQ --> FastifyServer
    WatchQ --> GmailAPI
    CronQ --> WebPush
```

---

## 🛠️ Tech Stack & Infrastructure

| Layer | Technology | Key Capabilities |
| :--- | :--- | :--- |
| **Frontend** | React 18, TypeScript, Vite | Zero bulky UI frameworks, custom Linear-style CSS design tokens, Lucide icons |
| **Mobile & PWA** | Web App Manifest, Service Worker | Offline caching, installable home screen icon, Android Web Share Target API |
| **Backend API** | Fastify 4, Node.js 24 | High throughput, modular plugins, strict Zod schema validation, Helmet security |
| **Database** | PostgreSQL (Neon Serverless) | Prisma 5 ORM, soft-delete pattern (`isArchived`), foreign key cascade protection |
| **Queue & Coordination** | BullMQ 5 + Upstash Redis | Message deduplication (SETNX), 60s mutex locks, cron jobs, async mailbox delta ingest |
| **AI Ghostwriter** | Groq API (`openai/gpt-oss-120b` by default) | Resume parsing and follow-up draft generation with shared allowance or BYOK |
| **Security** | Node Crypto (AES-256-GCM) | User OAuth refresh tokens and applicant company notes encrypted at rest |
| **Notifications** | Web Push (VAPID) | Cross-platform actionable browser push notifications without proprietary SDKs |

---

## 📁 Repository Structure (Monorepo)

```text
ApplyTrack/
├── client/                              # Frontend React SPA & PWA
│   ├── public/                          # Web app manifest, service worker, icons
│   ├── src/
│   │   ├── components/                  # Navbar, Sidebar, MobileBottomNav, Modal
│   │   ├── features/
│   │   │   ├── applications/            # Kanban board, List view, Filters, Metrics
│   │   │   ├── auth/                    # OAuth modal, AuthProvider context, Session hooks
│   │   │   ├── followups/               # AI Ghostwriter cards, Cadence tracker
│   │   │   └── profile/                 # Resume Parser & Profile Context Vault
│   │   ├── styles/                      # Linear dark design system tokens & animations
│   │   └── config/                      # Dynamic API base URL & environment resolution
│   └── vercel.json                      # Vercel SPA routing & security headers
│
├── server/                              # Backend Fastify API & Workers
│   ├── src/
│   │   ├── config/                      # Zod environment schema, BullMQ queue definitions
│   │   ├── modules/
│   │   │   ├── applications/            # Kanban CRUD, status transitions, /sync-gmail
│   │   │   ├── auth/                    # Google & GitHub OAuth exchange & session
│   │   │   ├── followups/               # Groq AI draft generation & reminder engine
│   │   │   ├── notifications/           # VAPID key delivery & push subscriptions
│   │   │   ├── profile/                 # In-memory PDF parser & context management
│   │   │   └── webhooks/                # Google Cloud Pub/Sub push receiver & validator
│   │   ├── plugins/                     # Fastify plugins (JWT, Redis, Prisma, PubSub, Rate-limit)
│   │   ├── queues/                      # BullMQ background workers (email, watch, follow-up)
│   │   ├── services/                    # Gmail API client, Crypto vault, AI Ghostwriter
│   │   ├── bootstrap.ts                 # Lifecycle initializer & graceful shutdown
│   │   └── server.ts                    # Entrypoint runner
│   └── Dockerfile                       # Multi-stage container definition
│
├── packages/
│   └── database/                        # Shared Database Workspace (@applytrack/database)
│       └── prisma/
│           ├── schema.prisma            # PostgreSQL models, indexes & enums
│           └── migrations/              # Version-controlled migration history
│
├── render.yaml                          # Render Blueprint for automated zero-downtime deployment
├── ARCHITECTURE.md                      # Detailed technical engineering specifications
├── Techstack.md                         # Architecture and technology matrix
└── README.md                            # Project documentation
```

---

## 📡 Complete REST API Reference

All protected endpoints require authorization header: `Authorization: Bearer <JWT_TOKEN>`.

### 1. Authentication (`/api/v1/auth`)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/google` | Public | Starts identity-only Google sign-in; no Gmail scope or offline consent |
| `GET` | `/google/callback` | Public | Consumes single-use purpose/owner state; completes sign-in, Gmail connection, or deletion verification |
| `POST` | `/gmail/connect` | Bearer JWT | Starts explicit Gmail metadata/offline consent bound to the current account |
| `POST` | `/gmail/result` | Bearer JWT | Reads an owner-bound, single-use Gmail callback result without replacing the session |
| `GET` | `/github` | Public | Initiates GitHub OAuth flow |
| `GET` | `/github/callback` | Public | GitHub OAuth redirect receiver |
| `POST` | `/exchange` | Public | Exchanges single-use auth code for standard Bearer JWT token |
| `GET` | `/me` | Bearer JWT | Returns current authenticated user profile and connected providers |
| `POST` | `/logout` | Bearer JWT | Invalidates client session |

### 2. Applications & Kanban (`/api/v1/applications`)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/` | Bearer JWT | Lists active job applications with optional status/search filters |
| `GET` | `/metrics` | Bearer JWT | Returns aggregate stage counts (Total, Active, Response Rate) |
| `GET` | `/:id` | Bearer JWT | Returns detailed application record with full timeline audit log |
| `POST` | `/` | Bearer JWT | Creates new manual application record with 7-day initial follow-up |
| `PATCH`| `/:id/status` | Bearer JWT | Updates Kanban stage status with timeline history event |
| `PATCH`| `/:id` | Bearer JWT | Updates application metadata (company, role, salary, notes) |
| `DELETE`| `/:id` | Bearer JWT | Soft-deletes application card (`isArchived = true`) |
| `POST` | `/batch-delete` | Bearer JWT | Soft-deletes multiple applications simultaneously |
| `POST` | `/sync-gmail` | Bearer JWT | On-demand Gmail scan (protected with 60-second Redis Mutex lock) |

### 3. Webhooks (`/api/v1/webhooks`)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/google-pubsub` | Query / Header Token | Receives push events from Google Pub/Sub topic for mailbox updates |

> **Webhook Push URL Pattern:**  
> `https://<YOUR_API_HOST>/api/v1/webhooks/google-pubsub?token=<GOOGLE_PUBSUB_VERIFICATION_TOKEN>`

### 4. AI Follow-Up Radar (`/api/v1/followups`)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/pending` | Bearer JWT | Returns all dormant applications requiring follow-up action |
| `POST` | `/:id/draft` | Bearer JWT | Generates Groq Llama 3.3 in-thread follow-up draft (Day 4/8/14) |
| `POST` | `/:id/dismiss` | Bearer JWT | Snoozes or dismisses current follow-up reminder |
| `POST` | `/:id/sent` | Bearer JWT | Logs follow-up attempt, schedules next nudge, and updates cadence count |

### 5. Profile & Resume AI Context (`/api/v1/profile`)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/` | Bearer JWT | Returns AI user preferences, target roles, top skills, and portfolio projects |
| `PUT` | `/` | Bearer JWT | Updates profile context and AI configuration |
| `POST` | `/resume` | Bearer JWT | Streams PDF base64, parses in-memory (`pdf-parse`), and extracts AI context via Groq |
| `DELETE` | `/account` | Bearer JWT + single-use verification | Permanently deletes the authenticated account after matching email and `DELETE` confirmation |

Account deletion is available under Profile → Data & account. Verification uses the same linked
Google or GitHub identity and expires after five minutes. Returning from verification does not
delete anything automatically. The confirmed operation removes the user's applications, timelines,
follow-up logs, settings, push subscriptions, personal AI usage records, credentials and account.
It also cleans owned Redis records and attempts to revoke provider permissions. A failed provider
revocation is reported so the user can remove permissions manually. Shared AI totals remain intact.

Apply the additive `20261128010000_account_deletion_guard` migration before deploying this code;
authentication queries require its new nullable `User.deletionRequestedAt` column. The migration
does not delete records. Cleanup marks an account inaccessible first; if cleanup fails, the owner
can verify again and resume. Existing JWTs cannot access an account after it is removed.
The current browser's cache and saved AI vault are cleared. Offline devices, downloaded exports
and retained database backups cannot be remotely erased by this operation. Redis cleanup runs only
on confirmed deletion and introduces no background workers or polling.

### 6. Notifications (`/api/v1/notifications`)
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/vapid-key` | Bearer JWT | Delivers public VAPID key to browser service worker |
| `POST` | `/subscribe` | Bearer JWT | Registers Web Push subscription endpoint & client keys |
| `DELETE`| `/unsubscribe`| Bearer JWT | Deletes browser push subscription |
| `POST` | `/test` | Bearer JWT | Dispatches immediate test push ping to verify device notification support |

---

## ⚙️ Environment Variables Matrix

Create `.env` in `server/` by copying `server/.env.example`:

| Variable | Required | Description | Example Format |
| :--- | :---: | :--- | :--- |
| `PORT` | Optional | Server port (defaults to 4000) | `4000` |
| `NODE_ENV` | Yes | Runtime environment (`development`, `production`, `test`) | `production` |
| `CLIENT_URL` | Yes | Frontend application origin for CORS & OAuth redirects | `https://apply-track-1h5z.vercel.app` |
| `DATABASE_URL` | Yes | PostgreSQL connection URI (Neon Serverless with SSL) | `postgresql://user:pass@host/db?sslmode=require` |
| `REDIS_URL` | Yes | Redis connection string (Upstash over rediss://) | `rediss://default:token@host:6379` |
| `WORKERS_ENABLED` | Optional | Legacy push-mode workers only; ignored in activity mode. | `true` or `false` |
| `GMAIL_SYNC_MODE` | Optional | Defaults to activity sync with no background queues. | `activity` or legacy `push` |
| `JWT_SECRET` | Yes | Minimum 32-character secret for signing JWT bearer tokens | `c63fae6750c53234c2529ba5fa2abf8f...` |
| `TOKEN_ENCRYPTION_KEY` | Yes | 64-character hex string (32 bytes) for AES-256-GCM cipher | `cb929623c9f46a6505f5eecded14c479...` |
| `GOOGLE_CLIENT_ID` | Yes | Google Cloud OAuth 2.0 Web Client ID | `123456789-abc.apps.googleusercontent.com` |
| `GOOGLE_CLIENT_SECRET` | Yes | Google Cloud OAuth 2.0 Client Secret | `GOCSPX-xxxxxxxxxxxxxxxx` |
| `GOOGLE_REDIRECT_URI` | Yes | OAuth callback endpoint on the server | `https://applytrack-580j.onrender.com/api/v1/auth/google/callback` |
| `GOOGLE_PUBSUB_TOPIC` | Yes | Google Cloud Pub/Sub Topic Resource Path | `projects/<project-id>/topics/gmail-notifications` |
| `GOOGLE_PUBSUB_VERIFICATION_TOKEN` | Yes | Secret query token verifying inbound Pub/Sub webhooks | `custom-secure-pubsub-webhook-token` |
| `GITHUB_CLIENT_ID` | Optional | GitHub OAuth App Client ID | `Iv1.xxxxxxxxxxxx` |
| `GITHUB_CLIENT_SECRET`| Optional | GitHub OAuth App Client Secret | `xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx` |
| `GITHUB_REDIRECT_URI` | Optional | GitHub OAuth callback endpoint | `https://applytrack-580j.onrender.com/api/v1/auth/github/callback` |
| `GROQ_API_KEY` | Optional | Groq Cloud API key for shared AI; templates and BYOK work without it | `gsk_xxxxxxxxxxxxxxxxxxxxxxxx` |
| `GROQ_MODEL` | Optional | Groq model tag (defaults to `openai/gpt-oss-120b`) | `openai/gpt-oss-120b` |
| `VAPID_PUBLIC_KEY` | Optional | Public VAPID key for Web Push notifications | Base64 URL-encoded key |
| `VAPID_PRIVATE_KEY`| Optional | Private VAPID key for Web Push signing | Base64 URL-encoded key |
| `VAPID_SUBJECT` | Optional | Mailto link identifying sender in Web Push headers | `mailto:support@applytrack.dev` |

Groq retired `llama-3.3-70b-versatile` for free and developer accounts on August 16, 2026; enterprise access differs. Existing Render environment overrides and saved BYOK settings must be updated explicitly to an accessible model, such as `openai/gpt-oss-120b`. Changing the code default does not replace an existing environment value. Connection-test feedback appears beside its button; testing a key does not apply it until Apply for this tab is selected. AI generation and connection tests have a 45-second browser timeout and never retry automatically. Generation progress, errors and replacement confirmation appear beside Generate with AI. See [Groq's deprecation notice](https://console.groq.com/docs/deprecations).

In `client/.env`:
```env
VITE_BACKEND_URL=https://applytrack-580j.onrender.com/api/v1
```

`GMAIL_SYNC_MODE=activity` is the default in every environment. The app requests sync on sign-in,
visible app entry, tab return/focus, and reconnection. It does not poll a tab that stays open.
PostgreSQL atomically enforces a 15-minute cooldown across tabs and backend instances, using the
last successful sync and automatic attempt timestamps. Failures cool down automatic attempts too;
Sync now bypasses that cooldown while retaining the existing rate limit and Redis debounce lock.
A token-owned PostgreSQL lease prevents overlap and expires after 15 minutes if a process crashes.
Successful sync timestamps are stored on the user and returned in profile responses. Sync uses
the existing metadata-only recent-mail reconciliation; it does not import an entire old mailbox.

Activity mode never initializes BullMQ queues, workers, repeat schedules or recovery scans, even
if an old `WORKERS_ENABLED=true` remains configured. Login no longer starts Gmail watches.
Remaining Pub/Sub deliveries receive an acknowledgement without Redis rate limiting, duplicate
checks or queue writes. Scheduled background reminders are unavailable; due Radar items remain
available when the app opens. Manual sync still requires a linked Google account.

Deadline push alerts use a separate authenticated scheduler endpoint,
POST /api/v1/deadline-notifications/run. This endpoint works in activity mode.
Apply the 20261213010000_deadline_delivery migration before deploying this backend.
Configure VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT for Web Push, and set
DEADLINE_CRON_SECRET to a random secret of at least 32 characters. Have the external
scheduler POST to the endpoint every five minutes with the Authorization header
Bearer followed by that secret. Store the secret in the scheduler's secret store.
The endpoint returns 503 when delivery is unconfigured or a push attempt fails.

GitHub Actions scheduler setup uses .github/workflows/deadline-notifications.yml.
In the repository's Settings > Secrets and variables > Actions, add the secret
DEADLINE_CRON_SECRET with the same value configured on the backend. Add the
repository variable APPLYTRACK_API_URL with the deployed HTTPS backend base URL.
After applying the migration and deploying the backend and client, use Actions >
Deadline notifications > Run workflow to verify one scan. Then set repository
variable DEADLINE_ALERTS_ENABLED to true to enable scheduled scans every five
minutes. Removing or disabling that variable stops future scheduled dispatches.
No source checkout or repository write permission is required by this workflow.
GitHub scheduled runs can be delayed or dropped under load, and public-repository
schedules are disabled after 60 days without repository activity. Monitor the
Actions run history. A 9 AM reminder becomes eligible at 9 AM; receipt time depends
on the next successful scan and device delivery.
Reference: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows

Enable notifications on each device, or revisit Profile > Notifications if the
device was already enabled, to record its timezone. Assessment and interview
deadlines receive a warning within the preceding 24 hours. Saved Jobs sends a
warning at 9 AM the previous calendar day and an apply-by reminder at 9 AM on the
deadline date in the device's timezone. A missed scan catches up a Saved Jobs
due-date reminder for up to 24 hours. Actual delivery depends on scheduler timing,
network availability, browser permission and operating-system push delivery.

Each device has a PostgreSQL delivery receipt per opportunity, deadline and alert
window. Successful push-service acceptance prevents repeat scans from resending.
Failed attempts release their claim for retry. Claims expire after five minutes
following a crashed process. A crash after the push service accepts a message but
before its receipt is saved can cause a retry; stable notification tags group
those messages on the device. Applied or archived saved jobs, completed
assessments/interviews and opted-out or unavailable accounts are excluded.
Legacy push-mode deadline scans use the same receipts. No additional Redis polling
is introduced for this scheduler. Notification clicks open Saved Jobs or Pipeline.

For a legacy rollback only, set `GMAIL_SYNC_MODE=push` and configure Pub/Sub. In that mode,
`WORKERS_ENABLED` defaults off in development/test and on in production. Legacy push login waits
for watch setup before redirecting, and reports setup failures without preventing manual sync.

Transition procedure: apply the additive `20261127020000_activity_gmail_sync` migration, build,
then deploy activity mode to every backend using this Redis database. Run
`node --env-file=server/.env server/scripts/retire-gmail-push.cjs` from the repository root for a
read-only queue/watch inventory. Add `--apply` to stop stored Gmail watches. The script refuses to
proceed while waiting, active or prioritized jobs remain; reconcile them first. It preserves
retained queue records, application data and encrypted credentials. Disable the push subscription
in Google Cloud Pub/Sub as an admin cleanup step; the app cannot administer that subscription
using its users' Gmail-only OAuth permissions. Remaining deliveries are harmless acknowledgements.

The Board focuses on application cards and filters. Dashboard summaries live in Analytics,
follow-up alerts live in Radar, and Gmail connection/tracking status lives in Profile's Connections
section. Profile separates personal details, connections, draft context, notifications and CSV export;
switching sections retains unsaved form fields. Manual Sync remains available in the top bar.

After signing in, users see a short illustrated tour if Gmail is unconnected and they have
not completed the introduction. It covers Saved Jobs, Pipeline, optional Gmail connection,
and Follow-ups/Insights. Skip tour,
Get started, or opening a feature completes the introduction. Completion is saved in profile
preferences across devices, with an account-scoped browser fallback if saving is temporarily
unavailable. Reopen it from **Help & quick tour** in the sidebar or the avatar menu. The tour
does not start Google consent or Gmail sync; its Gmail action opens Profile's Connections.

AI settings are under Profile → Draft context. Choose the shared Groq allowance, BYOK, or
templates only. The default allowance is three AI requests per user per UTC day across drafts
and resume parsing. `AI_DAILY_USER_LIMIT` changes that limit; `AI_DAILY_GLOBAL_TOKEN_BUDGET`
defaults to 50,000 conservative token reservations per UTC day across all users. A reservation
includes input bytes, an output ceiling and overhead, so it is deliberately stricter than billed
token usage. Failed provider attempts retain their reservation and are never retried automatically.
Budget reservations are atomic PostgreSQL transactions, shared across server instances. Apply the
additive `20261127010000_ai_usage_budget` migration before enabling shared AI; a missing table or
failed budget check blocks provider calls. Setting the global budget to zero disables shared AI.

BYOK supports OpenAI, Anthropic, Gemini, Groq, and OpenAI-compatible chat-completion APIs.
Enter the provider's exact model ID; model availability and charges depend on that provider.
Custom endpoints require public HTTPS DNS addresses on port 443; redirects are rejected and
validated addresses are pinned to the TLS request. Requests have time and response-size limits.
Your own key passes through the backend for a request and is not stored in the database, queues
or logs. A BYOK failure never falls back to the application key. Draft subjects and bodies remain
editable, and AI failures are displayed alongside a basic template.

BYOK keys stay in tab memory by default. Optionally save an account-scoped AES-256-GCM vault
on this device, encrypted with a separate passphrase using PBKDF2-SHA-256 (600,000 iterations).
The passphrase and derived key are not persisted. Reloading a BYOK session selects templates
until the key is unlocked or configured again; choosing shared AI requires an explicit setting.
Lock and logout discard the in-memory credential. Forget removes the current account's vault.
Encryption does not protect unlocked credentials from malicious scripts. No AI task introduces
Redis polling; usage refreshes when the AI settings panel opens or a shared generation finishes.

Application lists are read directly from PostgreSQL and cached in the browser under an
account-specific localStorage key. The cached snapshot appears immediately while a fresh
list loads in the background. Successful edits update the snapshot, Gmail sync refreshes it,
and logout clears application caches. Redis is no longer used to cache application lists
or invalidate them after edits; it still provides sync locks and the other queue/security functions.

For Neon, database URLs use `connect_timeout=15` for establishing connections and
`pool_timeout=30` for waiting for a connection from Prisma's pool. These are separate
timeouts. Gmail database operations share a two-operation limit per backend process;
manual syncs, watch updates and email ingestion use the same limit. Google HTTP calls
stay outside that limit. Simultaneous browser profile refreshes share one request for
the current login session. The configured database connection limit is not increased.

Legacy push mode only: Gmail ingest workers start after a webhook successfully queues work and close gracefully when
drained. A five-minute recovery check discovers interrupted jobs or jobs queued by another
instance. Watch-renewal and follow-up queues use a 12-hour fallback check. Known delayed jobs,
including retries and scheduled reminders, set an earlier local timer for their due time;
they do not require a continuously running worker. A post-drain inspection schedules the next
retry. New maintenance jobs added by another process may wait for the fallback check.
Workers that drain without completing or failing a job use exponential restart backoff
(30 seconds to five minutes). This prevents a stale or externally owned active job from
causing a rapid close/recreate loop. Webhook wakes coalesce during that backoff; real job
completion or failure resets it.
The existing daily watch-renewal schedule is retained; watch renewal targets subscriptions
expiring within 48 hours. This change does not add a follow-up reminder schedule where none exists.
Queue and worker commands share one Redis connection to reuse Lua scripts, while blocking
commands use dedicated connections. `/health` and `/api/v1/health` report process liveness
without querying PostgreSQL or Redis. `/ready` and `/api/v1/ready` check both dependencies,
with results cached for 30 seconds. Build the server before starting it; Render runs
`node server/dist/server.js` after its build step. Startup does not run TypeScript again.
For local build-and-start, use `npm run start:build --workspace=applytrack-server`.
Active jobs, security checks, readiness probes,
recovery scans, restarts and additional backend instances still use Redis.

---

## 💻 Local Development Setup

### 1. Prerequisites
* **Node.js:** `v20.x` or `v24.x`
* **npm:** `v10.x`+
* **PostgreSQL:** Local PostgreSQL or free [Neon DB](https://neon.tech/)
* **Redis:** Local Redis or free [Upstash Redis](https://upstash.com/)

### 2. Installation
```bash
git clone https://github.com/LalitWagh34/ApplyTrack.git
cd ApplyTrack
npm install
```

### 3. Generate Encryption Keys
Generate your 32-byte encryption key for `TOKEN_ENCRYPTION_KEY`:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 4. Database Setup & Migration
```bash
# Generate Prisma Client types
npm run db:generate

# Apply migrations locally
npm run db:migrate
```

### 5. Run Development Servers
```bash
# Terminal 1: Backend API (runs on port 4000)
npm run dev:server

# Terminal 2: Frontend Client (runs on port 3000)
npm run dev:client
```
Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## 🚢 Production Deployment Guide

### Profile and Settings

Personal details, draft context and follow-up cadence have separate explicit saves. Only changed sections enable their Save button; changing sections retains unsaved fields and unapplied AI settings in memory. Back, Cancel and browser navigation warn before discarding changes. Account-scoped request guards prevent late saves or resume responses from replacing another account. Profile updates validate types, field sizes, web links and supported cadence values, and merge preferences inside a row-locked transaction.

Existing custom names and photos survive Google and GitHub sign-in; provider details initialize new accounts. Existing browser push channels are checked against the authenticated owner on profile entry. Channels the server confirms are unrecognized or disabled are unsubscribed on that device, so a previous account's channel is not shown as enabled. A failed status request does not remove the browser subscription.

Photos are cropped to 256×256 and compressed before upload. Use login photo fetches the linked provider's actual picture only when clicked, and still requires a personal-details save. PDF extraction accepts files up to 5 MB and returns suggestions without writing the profile; review Personal and AI & drafts, then save the sections to keep. Templates use local keyword extraction, while AI parsing uses the selected allowance or BYOK settings.

Cadence choices of 4, 7, 10 or 14 days apply to newly created manual, Saved Job and Gmail applications and subsequent sent follow-ups. Existing scheduled dates are not rewritten, explicit Snooze 7 days stays seven days, and reminders still stop after the third logged follow-up without changing the application stage. Application CSV exports neutralize spreadsheet formulas.

Push subscriptions accept only known browser-push HTTPS hosts and validated key shapes. Disabling a subscription is owner-scoped and marks its keys disabled; new subscriptions cannot take over another owner's record. Stable VAPID keys must be configured: missing or invalid keys disable push rather than rotating them on restart. Account opt-outs are enforced before delivery. Test Alert sends a JSON request for the current device and reports provider acceptance or failure without a local-notification fallback or automatic retry. Browser permission and subscription status are checked separately. Activity mode still does not run scheduled notification workers; enabling push does not turn them on. Sign out unsubscribes this device when no replacement session is active. No new polling or database migration is needed; deploy frontend and backend together for the updated notification-test payload.

### Follow-ups

The Follow-ups page lists scheduled reminders that are due and have no detected reply, ordered by their actual reminder date. Search matches company and role; each row shows the due date and next follow-up attempt. Loading, request failures, search results and an empty due list have separate states. Failed refreshes keep previously loaded reminders visible with a warning.

Snooze confirms the server's new reminder date before removing a row and updates the account-scoped application cache. Failed requests preserve the row for retry. HTTP failures cannot report a successful snooze or sent log.

Prepare draft opens a clearly labelled local template without making an AI generation request. Generate with AI explicitly uses the selected shared allowance or BYOK provider; the editor displays the shared daily allowance, and exhausted shared AI returns an error instead of a disguised template response. Provider attempts can consume allowance even if generation fails. Templates remain available after the allowance is exhausted. Replacing edited or generated text requires confirmation. Up to 20 unsent drafts are retained in account-scoped tab memory, with no draft text in localStorage; reloads discard these in-memory drafts. Gmail links open a thread or search and do not insert or send the text. Copy success is shown only when copying succeeds.

Mark as sent requires the user's confirmation that they sent the email separately. A stable request UUID uses the existing FollowUpLog primary key for retry protection, and a transactional expected-count check prevents duplicate concurrent confirmations. New logged draft bodies use the existing AES-256-GCM encryption service. Existing plaintext logs are not backfilled by this code change. After the third follow-up, automatic reminders stop, while the application stage stays under user control. Deploy frontend and backend together: sent confirmations now require a request ID and expected follow-up count. No database migration or additional Redis storage is needed. AI requests retain the existing Redis route limiter; the allowance display uses the existing PostgreSQL endpoint on editor entry and after shared attempts, with no background polling.

### Insights

Insights reports current application stages for applications submitted in the selected last-7-days, last-30-days, or all-time period. Date ranges include today using local calendar boundaries; future and invalid application dates are excluded with a visible count. All six stages, including Ghosted, contribute to the status chart. History buckets cover the entire selected period. Reply rate counts applications with a detected reply and displays its numerator and denominator. These metrics describe currently tracked applications; archived applications and Saved Jobs are excluded, and stage changes are not a historical conversion funnel.

Metric and stage clicks open the application List with the same date cohort and status or reply filter, shown as a removable Insights filter. Insights focuses on metrics, application trends and stage breakdowns; task management remains in Board, List and the dedicated Follow-ups page. Insights distinguishes loading, errors, empty periods and browser-cache fallback, and displays server-data freshness separately from the last Gmail sync. It uses existing application data, with no extra endpoints, background polling, Redis commands or AI calls.

### Public landing page

Signed-out visitors at the home URL see the hand-drawn ApplyTrack landing page. Its sign-in actions use the existing login dialog, and its Board/List preview uses explicitly illustrative data. Signed-in sessions, OAuth callbacks, incoming shared jobs, profile routes and legal pages retain their existing flows. The page supports both themes and mobile layouts; Gmail authorization and Manual Sync behavior are unchanged.

### Saved Jobs / Wishlist

Saved Jobs keeps opportunities separate from submitted applications. Save company and role, with an optional job link, description, notes, location, salary, priority and application deadline. Search, filter, sort, export CSV, or archive saved jobs. Marking a job as applied creates and links one application transactionally; retries reuse the same result. Existing applications, including Gmail imports, can be linked explicitly when their URL or company and role match. Suggestions never merge records automatically.

Mark as applied checks existing applications before enabling a decision. The popup shows suggested applications with their original applied dates and stages, and lets you search the active pipeline by company or role when a suggestion is missing. Matching recognizes role aliases such as SDE and Software Engineer and company suffixes such as Pvt Ltd. Older applications remain available for user-confirmed linking; Gmail's automatic matching window is unchanged. Link this application marks the saved job applied using the existing application's date without creating another pipeline card. Creating a separate application when suggestions exist requires explicit confirmation. A failed or offline application check offers retry instead of silently creating a new application. Successful linking or creation opens the Applied tab in Saved Jobs. Gmail sync behavior is unchanged.

Sensitive saved-job fields use the existing AES-256-GCM encryption key. The browser keeps an account-scoped summary snapshot for 30 minutes, excluding descriptions and notes; this is a local convenience cache, not encrypted storage. Sign-out and account deletion clear these snapshots. Archiving only hides the saved job and preserves its linked application. Confirmed account deletion includes all saved jobs.

This feature uses PostgreSQL and browser caching, with no new Redis commands, scheduled jobs, background scraping, AI calls or environment variables. Before deploying this code, apply the additive `20261129010000_saved_jobs` Prisma migration using the migration command below. It creates the new table and indexes without rewriting existing applications. Deploy the backend after migration, then the frontend. Local unit tests use fixtures; they do not apply migrations or delete real accounts.

**Save from a link:** on mobile, share a posting to the installed ApplyTrack app where the browser supports Web Share Target. Choose Save for later, review the captured link and title, then optionally tap Get job details. In any browser, Saved Jobs → Paste job link opens the same form. The public-page preview reads JSON-LD JobPosting metadata, with a page-title fallback. It fills untouched fields only; it never saves automatically or imports notes or priority. Pages requiring sign-in, JavaScript rendering or blocked access may need manual completion. The original link is always retained.

**Paste job details instead:** when a website blocks the lookup, the new-job form opens a text fallback. You can also open it directly, with or without a link. Copy the posting text, choose Use pasted details, review the suggested fields, then choose Save job. Extraction runs on your device without AI or another website request, accepts up to 20,000 characters, and keeps the text as the description. Explicit labels and recognizable job headings supply suggestions; uncertain company names, salaries and deadlines stay blank. Existing edits, notes, priority and the original link are preserved. Workday, Greenhouse, Lever, LinkedIn and Indeed links receive a provider label; this identifies the site and does not add a provider API adapter or guarantee automatic access.

Previews are authenticated, use no AI or Redis, and allow five lookups per user per minute with two concurrent requests per backend process. They send no ApplyTrack credentials or browser cookies. Requests use HTTPS on port 443, public DNS validation pinned to the connection, at most three checked redirects, an eight-second total deadline, and a 1 MB HTML limit. Compressed responses are declined when a server ignores the identity-encoding request. Limits are local to each backend process and reset on restart. No new migration or environment variable is needed for link capture. Browser guidance: [Chrome Web Share Target](https://developer.chrome.com/docs/capabilities/web-apis/web-share-target); metadata reference: [Schema.org JobPosting](https://schema.org/JobPosting).

### 1. Backend (Render)
1. In Render, create a **New Web Service** connected to your repository.
2. Select **Blueprint** to use `render.yaml`, or configure manually:
   * **Root Directory:** *(leave blank for root workspace)*
   * **Build Command:** `npm install && npm run build:server`
   * **Start Command:** `npm run start:server`
   * **Health Check Path:** `/health`
3. Add all required environment variables in the Render Dashboard.
4. Apply Prisma migrations to production Neon database:
   ```bash
   npx prisma migrate deploy --schema=packages/database/prisma/schema.prisma
   ```

### 2. Frontend (Vercel)
1. Import repository into Vercel.
2. Set **Root Directory** to `client`.
3. Set **Framework Preset** to `Vite`.
4. Configure environment variable:
   * `VITE_BACKEND_URL` = `https://applytrack-580j.onrender.com/api/v1`
5. Click **Deploy**.

### 3. Google Cloud Pub/Sub Push Subscription Setup
1. In Google Cloud Console, open **Pub/Sub** ➔ **Topics**.
2. Grant **Pub/Sub Publisher** (`roles/pubsub.publisher`) role on your topic to:  
   `gmail-api-push@system.gserviceaccount.com`
3. Create a **Subscription** with:
   * **Delivery Type:** Push
   * **Endpoint URL:** `https://applytrack-580j.onrender.com/api/v1/webhooks/google-pubsub?token=<YOUR_GOOGLE_PUBSUB_VERIFICATION_TOKEN>`

---

## 🔒 Security & Privacy Guarantees

* **Zero Email Body Access:** Strictly complies with Google least-privilege review guidelines using `gmail.metadata`. Email body contents are never requested or parsed.
* **AES-256-GCM Vault:** User refresh tokens, application notes, and company metadata are encrypted at rest with authenticated ciphers.
* **In-Memory PDF Handling:** Uploaded resumes exist strictly in volatile RAM for parsing and are wiped immediately following Groq context generation.
* **Defensive Concurrency:** Webhook requests are deduplicated using atomic Redis `SETNX` locks to prevent duplicate job processing.

---

## 📄 License
This project is open-source under the [MIT License](LICENSE).
