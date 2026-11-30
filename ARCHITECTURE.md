# ApplyTrack - System Architecture Blueprint

> **Aesthetic & Design Philosophy:** Cal AI / Linear-style minimal tracker with Zero-Effort Gmail Sync, Groq AI Follow-Up Ghostwriter, and PWA Mobile Share Target.  
> **Tech Stack:** React 18 (TypeScript + Vite) + Fastify 4 (TypeScript) + PostgreSQL (Neon / Prisma 5) + Redis & BullMQ 5 + Groq AI (Llama 3.3 70B) + Node Crypto (AES-256-GCM).

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
    subgraph ClientTier["Client Tier (Frontend & Mobile PWA)"]
        SPA["React 18 SPA (TypeScript + Vite)"]
        PWA["PWA Service Worker & Push Client"]
        ShareTarget["Android Web Share Target Handler"]
    end

    subgraph IngressGateway["API Gateway & Webhook Ingress (Render)"]
        FastifyServer["Fastify REST Server"]
        JWTSentry["JWT Sentry Guard (@fastify/jwt)"]
        PubSubWebhook["Google Cloud Pub/Sub Webhook (/api/v1/webhooks/google-pubsub)"]
        RateLimiter["Fastify Rate Limiter (Sliding Window)"]
    end

    subgraph AsyncTier["Async Processing Tier (BullMQ 5)"]
        IngestQ["Queue: gmail-ingest-queue"]
        WatchQ["Queue: watch-renewal-queue"]
        CronQ["Queue: followup-radar-queue"]
        Workers["BullMQ Worker Pool (Concurrency: 1-5)"]
    end

    subgraph PersistenceTier["Persistence & Cache Tier"]
        Postgres[(PostgreSQL - Neon Serverless DB)]
        RedisCache[(Redis - Upstash Serverless / Local)]
    end

    subgraph ExternalEcosystem["External Services & APIs"]
        GooglePubSub["Google Cloud Pub/Sub (Push Delivery)"]
        GmailService["Gmail API (users.watch & metadata)"]
        GroqEngine["Groq AI (Llama 3.3 70B Versatile)"]
        WebPushEngine["Web Push Service (VAPID)"]
    end

    %% Client Communication
    SPA <-->|REST API + Bearer JWT| FastifyServer
    PWA <-->|Push Subscriptions & Key Delivery| FastifyServer
    ShareTarget --> SPA

    %% Ingestion Flow
    GmailService -->|Mailbox Delta Notification| GooglePubSub
    GooglePubSub -->|HTTPS POST + Verification Token| PubSubWebhook
    PubSubWebhook --> FastifyServer

    %% Server to Async & Cache
    FastifyServer -->|Dispatch Delta Job| IngestQ
    FastifyServer <-->|Sync Locks & Coordination| RedisCache
    FastifyServer <-->|Prisma ORM CRUD| Postgres
    FastifyServer <-->|Resume Parsing & Prompts| GroqEngine

    %% Workers & Queues
    IngestQ --> Workers
    WatchQ --> Workers
    CronQ --> Workers
    Workers <-->|SETNX Deduplication & Locks| RedisCache
    Workers <-->|State Transitions & Timelines| Postgres
    Workers <-->|Fetch Headers & Metadata| GmailService
    Workers -->|Trigger Urgency Alerts| WebPushEngine
```

---

## 2. Real-Time Gmail Ingestion Flow (Killer Feature)

ApplyTrack monitors mailbox events without storing email bodies. It complies with least-privilege review guidelines using `gmail.metadata`.

```mermaid
sequenceDiagram
    autonumber
    actor Candidate as Job Seeker (Mobile Gmail App)
    participant Gmail as Gmail Service (users.watch)
    participant PubSub as Google Cloud Pub/Sub
    participant Fastify as Fastify Webhook (/api/v1/webhooks/google-pubsub)
    participant Redis as Redis (SETNX Deduplication)
    participant BullMQ as Email Ingest Queue & Worker
    participant DB as PostgreSQL (Neon)

    Candidate->>Gmail: Sends cold email or submits application
    Gmail-->>PubSub: Push event: Mailbox delta detected (historyId)
    PubSub->>Fastify: POST /api/v1/webhooks/google-pubsub?token=<TOKEN>
    
    Fastify->>Fastify: Verify timingSafeEqual(token, GOOGLE_PUBSUB_VERIFICATION_TOKEN)
    Fastify->>Redis: SETNX pubsub:msg:{messageId} (TTL: 3600s)
    alt Message is Duplicate
        Fastify-->>PubSub: HTTP 200 OK (ignored_duplicate)
    else Message is Unique
        Fastify->>BullMQ: Enqueue job 'process-mailbox-delta' { emailAddress, historyId }
        Fastify-->>PubSub: HTTP 200 OK (acknowledged)
    end

    BullMQ->>Gmail: Fetch delta changes (fetchHistoryChanges since last historyId)
    Gmail-->>BullMQ: Returns list of updated messageIds (INBOX, SENT)
    
    loop For each messageId
        BullMQ->>Gmail: Fetch message headers & subject (fetchMessageMetadata)
        Note over BullMQ,Gmail: ZERO email body storage.<br/>Inspects sender domain, subject, and timestamp only.
        
        alt Outbound Cold Email Detected
            BullMQ->>DB: Check existing application (findFirst by threadId or company)
            alt Card Does Not Exist
                BullMQ->>DB: Create Application (status: APPLIED, nextFollowUp: Day + 7)
                BullMQ->>DB: Record TimelineEvent (EMAIL_SENT)
            end
        else Inbound Recruiter Reply Detected
            BullMQ->>DB: Mark hasReply = true, clear follow-up countdown
            BullMQ->>DB: Record TimelineEvent (REPLY_RECEIVED)
            alt Inbound Assessment / Interview Invite
                BullMQ->>DB: Auto-advance stage to OA_TEST or INTERVIEW
                BullMQ->>DB: Compute stageDueDate (e.g., 48h deadline)
            end
        end
    end
```

---

## 3. Data Model & Entity Relationship Diagram (ERD)

Strictly reflects the centralized Prisma schema defined in [`packages/database/prisma/schema.prisma`](file:///d:/Backend%20Project/ApplyTrack/packages/database/prisma/schema.prisma):

```mermaid
erDiagram
    USER ||--o{ APPLICATION : owns
    USER ||--o{ PUSH_SUBSCRIPTION : registers
    USER ||--o{ FOLLOWUP_SETTING : configures
    APPLICATION ||--o{ FOLLOWUP_LOG : tracks
    APPLICATION ||--o{ TIMELINE_EVENT : records

    USER {
        string id PK "UUID"
        string email UK "Unique email address"
        string fullName "Optional display name"
        string avatarUrl "Profile image link"
        string googleId UK "Google provider ID"
        string githubId UK "GitHub provider ID"
        string encryptedGoogleToken "AES-256-GCM encrypted refresh token"
        string encryptedGithubToken "AES-256-GCM encrypted access token"
        string googleHistoryId "Last processed Gmail history pointer"
        datetime googleWatchExpiry "Pub/Sub subscription expiry"
        json preferences "AI Context, top skills, target roles"
        boolean isArchived "Soft-delete flag"
        datetime createdAt
        datetime updatedAt
    }

    APPLICATION {
        string id PK "UUID"
        string userId FK "References User.id"
        string companyName "AES-256-GCM encrypted"
        string companyDomain "Domain identifier (e.g. google.com)"
        string roleTitle "AES-256-GCM encrypted"
        string location "AES-256-GCM encrypted"
        string salaryRange "AES-256-GCM encrypted"
        string jobUrl "AES-256-GCM encrypted link"
        enum status "APPLIED | OA_TEST | INTERVIEW | OFFER | REJECTED | GHOSTED"
        enum priority "LOW | MEDIUM | HIGH"
        datetime appliedDate "Timestamp of initial submission"
        datetime stageDueDate "Upcoming deadline for OA or Interview"
        string gmailThreadId "Gmail thread identifier"
        datetime lastOutboundDate "Timestamp of last cold mail"
        datetime lastInboundDate "Timestamp of last recruiter reply"
        boolean hasReply "Stops follow-up countdowns when true"
        datetime nextFollowUpDate "Scheduled follow-up reminder timestamp"
        int followUpCount "Cadence tracker: 0=Initial, 1=Day4, 2=Day8, 3=Day14"
        string notes "AES-256-GCM encrypted applicant notes"
        boolean isArchived "Soft-delete flag"
        datetime createdAt
        datetime updatedAt
    }

    FOLLOWUP_LOG {
        string id PK "UUID"
        string applicationId FK "References Application.id"
        int attemptNumber "1, 2, or 3"
        datetime sentDate "Timestamp when sent"
        string status "PENDING | SENT | DISMISSED"
        string draftBody "AI-generated email draft text"
        datetime createdAt
    }

    TIMELINE_EVENT {
        string id PK "UUID"
        string applicationId FK "References Application.id"
        string eventType "STATUS_CHANGED | EMAIL_SENT | REPLY_RECEIVED"
        string description "Human-readable activity summary"
        json metadata "Context details (from, subject, threadId)"
        datetime createdAt
    }

    PUSH_SUBSCRIPTION {
        string id PK "UUID"
        string userId FK "References User.id"
        string endpoint UK "Web Push endpoint URL"
        json keys "Auth and P256DH cryptographic keys"
        datetime createdAt
    }

    FOLLOWUP_SETTING {
        string id PK "UUID"
        string userId FK "References User.id"
        int firstNudgeDays "Default: 4 days"
        int secondNudgeDays "Default: 8 days"
        int breakupDays "Default: 14 days"
        boolean autoDraftEnabled "Default: true"
        datetime updatedAt
    }
```

> **Database Indexing & Integrity:**  
> * **Composite Unique Constraint:** `@@unique([userId, gmailThreadId])` prevents duplicate card insertion for the same user while permitting nulls.  
> * **Query Optimization Indexes:** `@@index([userId, status])`, `@@index([userId, nextFollowUpDate])`, `@@index([googleWatchExpiry])`.  
> * **Soft Delete Policy:** Destructive `DELETE` queries are prohibited across all models; records update `isArchived = true`.

---

## 4. Application Lifecycle & Kanban State Transitions

```mermaid
stateDiagram-v2
    [*] --> APPLIED : Auto-detected via Gmail Sync or Manual Creation

    APPLIED --> OA_TEST : OA invitation link received (HackerRank, Codesignal)
    APPLIED --> INTERVIEW : Direct recruiter interview screening invitation
    APPLIED --> REJECTED : Inbound polite rejection email detected
    APPLIED --> GHOSTED : 14+ days no reply following 3-tier cadence

    OA_TEST --> INTERVIEW : Assessment cleared / callback received
    OA_TEST --> REJECTED : Post-assessment rejection

    INTERVIEW --> OFFER : Cleared technical & leadership rounds
    INTERVIEW --> REJECTED : Post-interview rejection

    OFFER --> [*] : Offer Accepted or Archived
    REJECTED --> [*] : Soft-Archived (isArchived = true)
    GHOSTED --> [*] : Soft-Archived (isArchived = true)
```

---

## 5. In-Memory Resume AI Context Vault (Privacy-First)

ApplyTrack processes candidate resumes without persisting files to disks or cloud buckets.

```mermaid
flowchart TD
    Client["Client: User selects PDF resume"] --> Base64Payload["Encode PDF to Base64 in Browser"]
    Base64Payload --> POSTResume["POST /api/v1/profile/resume (Limit: 15MB)"]
    
    POSTResume --> MemoryBuffer["Fastify in-memory Buffer (RAM only)"]
    MemoryBuffer --> PDFParse["pdf-parse (Extract Raw Text Streams)"]
    MemoryBuffer -.-> ImmediatePurge["Volatile RAM Discarded Immediately"]
    
    PDFParse --> GroqPrompt["Construct Strict JSON Extraction Prompt"]
    GroqPrompt --> GroqAI["Groq Cloud API (Llama 3.3 70B Versatile)"]
    
    GroqAI --> ParseResponse["Extract Target Role, Top 4 Skills, Projects & Summary"]
    ParseResponse --> StorePreferences["Prisma: Update User.preferences JSON"]
    StorePreferences --> ClientSuccess["Return Structured Profile Context to Frontend"]
```

---

## 6. Automated Follow-Up Radar & Watch Renewal Architecture

```mermaid
flowchart TD
    subgraph Schedulers["BullMQ Schedulers (bootstrap.ts)"]
        DailyRenewalCron["scheduleDailyWatchRenewal() (Every 24 Hours)"]
        FollowUpCron["Daily Follow-Up Radar (Every Morning)"]
    end

    subgraph WatchRenewalWorker["Watch Renewal Worker (watch-renewal-queue)"]
        ScanExpiring["Query User where googleWatchExpiry <= NOW + 48h OR NULL"]
        ScanExpiring --> CallWatch["gmailService.setupWatch(user.id)"]
        CallWatch --> UpdateExpiry["Update googleWatchExpiry (+7 Days) & googleHistoryId"]
    end

    subgraph FollowUpWorker["Follow-Up Worker (followup-radar-queue)"]
        ScanPending["Query Application where nextFollowUpDate <= NOW and hasReply = false"]
        ScanPending --> CheckCadence{"Evaluate followUpCount"}
        CheckCadence -->|Count 0: Day 4| Cadence1["Trigger Day 4 Gentle Nudge"]
        CheckCadence -->|Count 1: Day 8| Cadence2["Trigger Day 8 Value-Add Project Bump"]
        CheckCadence -->|Count 2: Day 14| Cadence3["Trigger Day 14 Polite Break-Up"]
        CheckCadence -->|Count >= 3| AutoGhost["Auto-shift status to GHOSTED"]
        
        Cadence1 --> GroqDraft["Call Groq Llama 3.3 (Generate 1-Click In-Thread Draft)"]
        Cadence2 --> GroqDraft
        Cadence3 --> GroqDraft
        GroqDraft --> SendPush["Web Push Notification: 'Follow-up draft ready'"]
    end

    DailyRenewalCron --> WatchRenewalWorker
    FollowUpCron --> FollowUpWorker
```

---

## 7. Security, Trust Boundary & Data Isolation

```mermaid
flowchart LR
    subgraph UntrustedZone["Public Network (Untrusted)"]
        BrowserClient["Browser Client (React SPA / PWA)"]
        GooglePushNode["Google Cloud Pub/Sub Webhook Delivery"]
    end

    subgraph Perimeter["Ingress Perimeter (Render HTTPS)"]
        TLSTermination["TLS 1.3 Termination"]
        HelmetHeaders["Security Headers (Helmet)"]
        RateLimiter["Fastify Rate Limiter (IP / User Sliding Window)"]
        AuthFilter["JWT / Timing-Safe Token Verification"]
    end

    subgraph PrivateCore["Private VPC Backend Core"]
        FastifyApp["Fastify Application Core"]
        CryptoService["AES-256-GCM Cryptographic Service"]
        WorkerPool["BullMQ Queue Workers"]
    end

    subgraph DataVault["Isolated Storage"]
        Postgres[(PostgreSQL - Neon Encrypted at Rest)]
        Redis[(Redis - Upstash TLS 1.3)]
    end

    BrowserClient -->|HTTPS + Bearer JWT| TLSTermination
    GooglePushNode -->|HTTPS POST + Token Query| TLSTermination

    TLSTermination --> HelmetHeaders
    HelmetHeaders --> RateLimiter
    RateLimiter --> AuthFilter
    AuthFilter --> FastifyApp

    FastifyApp <--> CryptoService
    FastifyApp <--> WorkerPool
    FastifyApp <--> Postgres
    FastifyApp <--> Redis
    WorkerPool <--> Postgres
    WorkerPool <--> Redis
```

### Cryptographic Security Vault Specifications
* **Algorithm:** `aes-256-gcm` (Authenticated Galois/Counter Mode).
* **Key Derivation:** Single 256-bit (32-byte) hex string stored in `TOKEN_ENCRYPTION_KEY`.
* **Payload Format:** `iv:authTag:encryptedData` (random 12-byte IV per encryption call, 16-byte authentication tag).
* **Encrypted Fields:**
  * User OAuth tokens: `encryptedGoogleToken`, `encryptedGithubToken`.
  * Candidate application details: `companyName`, `roleTitle`, `location`, `salaryRange`, `jobUrl`, `notes`.
* **Tamper Resistance:** Any manipulation of encrypted text fails authentication tag validation (`Unsupported state or unable to authenticate data`) and safely aborts without data leakage.

---

## 8. Concurrency & Rate-Limiting Controls

To prevent Google API quota burn, race conditions, and denial of service:
1. **Gmail Sync Debounce Lock (Redis Mutex):**
   * Endpoint: `POST /api/v1/applications/sync-gmail`
   * Atomic check: `SET lock:sync:{userId} "locked" EX 60 NX`
   * If lock exists, rejects immediately with `429 Too Many Requests` ("Sync is already running or on cooldown").
2. **Pub/Sub Webhook Deduplication:**
   * Incoming messages check `pubsub:msg:{messageId}` via `SETNX` with a 3600-second TTL.
   * Duplicate deliveries are acknowledged (`200 OK`) and discarded to eliminate redundant BullMQ queue jobs.
3. **Endpoint Rate Limits (Fastify Rate Limit Plugin):**
   * OAuth initiation: 20 req / 10 min.
   * OAuth callback: 30 req / 10 min.
   * Auth code exchange: 15 req / 10 min.
   * Resume PDF parsing: 10 req / hour.
   * Pub/Sub webhook receiver: 600 req / minute.
   * Follow-up draft generation: 30 req / hour.

### Activity Gmail retrieval

Activity sync uses a private `User.preferences.gmailRetrieval` PostgreSQL checkpoint; profile and auth responses exclude it. No schema migration or additional Redis polling is needed. The first scan checks at most five pages of 100 messages, including archived incoming mail, and only imports applications dated within the last 45 days. Gmail metadata scope does not allow search queries, so received dates are checked after fetching headers. Older messages can consume the 500-message scan allowance.

Each request processes bounded batches and persists pending message IDs before processing. Use **Sync now** to continue an unfinished import; automatic activity sync retains its 15-minute cooldown. Incremental history captures messages arriving during the initial scan and advances only after a page succeeds. Failed messages stay pending for retry, and incomplete responses do not update the last successful sync timestamp. Expired history starts another bounded recovery scan.

Gmail timeline events use stable per-user/message IDs and encrypted descriptions. Application updates lock and reread the owned row before changing a stage; old messages cannot overwrite newer stages. Acknowledgements preserve follow-up reminders, ambiguous company/role matches are left untouched, and archived applications are never automatically restored. The optional push worker shares these processing rules. Existing plaintext timeline rows are not rewritten by this change.

Before creating a Gmail application, sync rereads the user's archived applications in the write transaction. An email received at or before dismissal (`Application.updatedAt`) cannot recreate a matching company and role through a different Gmail thread. This covers individual and bulk archives, including existing archived rows. Matching decrypts fields only in server memory and adds no Redis operations or plaintext database fields. Different known roles and new-thread application emails received after dismissal remain eligible; the original archived thread remains blocked. Confirmations with no identifiable role can only be matched to other unspecified-role records or an explicitly mentioned archived role, so company-wide blocking does not hide known different roles. Already visible duplicate cards are not automatically archived.

Acknowledgements describing a possible future interview remain application confirmations; direct invitations and explicit rejection wording take precedence. Explicit role mismatches prevent both thread and company-only matching. Stage chronology uses `STATUS_CHANGED` and `STAGE_CONFIRMED` timeline timestamps, including manual stage changes, rather than the date of a general recruiter reply. Importing an older stage email never moves `lastInboundDate` backwards.

Activity sync retains up to 500 unmatched status message IDs in its private retrieval checkpoint, including statuses found after the initial import. The UI shows a matching notice and an action to add the missing application with its original applied date. Adding or editing an application's matching identity triggers a bounded retry of retained IDs; unchanged application lists do not repeatedly fetch them. Retry IDs have an independent checkpoint so retrying cannot replace unfinished history work. A full unmatched backlog leaves overflow messages pending instead of silently losing them. History recovery preserves retained IDs. No application or application date is fabricated from a rejection alone, and no email subjects or snippets are added to persistent unmatched state.

Checkpoints created before classification version 2 receive one bounded recheck with the corrected rules on subsequent activity/manual syncs. Saved page work finishes first; the history cursor and retained IDs are preserved. This recheck follows the same 500-message scan and 45-day import limits and may need multiple Sync now actions. It does not start an idle worker or a recurring rescan.

### Gmail review and storage policy

`GET /applications/gmail-review?offset=0` reads at most ten owned pending messages from Gmail on demand. `POST /applications/gmail-review/:messageId` accepts an explicit `link`, `create`, or `ignore` action. Both routes inherit authentication and return `Cache-Control: no-store`. A process-local budget of 25 review requests per account per minute and two concurrent preview batches bounds Gmail work without Redis. Previews reuse one Gmail client per batch and fetch up to three metadata requests concurrently.

The browser caches at most five review pages in memory for five minutes, with account/session fences and cleanup on logout, account switching and successful review actions. Email subjects, sender headers and snippets are displayed as text and are never persisted in the review checkpoint. Unresolved IDs expire 90 days after first retention; resolved/ignored markers expire after 90 days and are capped at 1,000 per user. Pending unmatched IDs remain capped at 500. Cleanup occurs during normal sync/review work, with no scheduled cleanup worker. Clearing browser data does not remove essential PostgreSQL sync progress or ignore decisions.

Review mutations lock the active owner, reject an active sync lease, recheck message membership and application ownership, and atomically write the application, encrypted timeline and resolution marker. Repeat submissions return the recorded result instead of creating another application. Creation requires the user to confirm company, role and an original applied date on or before the email date; existing/archived thread ownership and archived application identities prevent accidental restoration. Explicit role conflicts are rejected. Stage updates reuse the same row locks, stage chronology and terminal-stage protection as sync. Ignoring an email never changes the Gmail mailbox.

Sync partial failures return safe per-category counts (Gmail access, Gmail throttling, Gmail availability, database, parsing, review capacity). Aggregate logs contain only categories and counts, without message content, OAuth values, database URIs or raw exception strings. Unknown fatal sync/review errors return safe messages. This adds no schema migration, AI calls or background Redis polling. Application records, encrypted OAuth tokens, cursors, pending IDs and dismissal markers remain authoritative in PostgreSQL.

Contest announcements and course/interview-preparation promotions are excluded unless the message provides explicit hiring/application context; providers are not blocked by brand. Review also checks existing pending previews and removes detected promotional IDs under the owner lock without changing Gmail. Pagination advances by the retained item count so filtering does not skip legitimate pending messages. Rejection rules include employer wording such as "unable to move forward with your candidacy". Gmail metadata previews can omit a decision present later in the email, so review provides an explicit status selector. Unclear previews cannot silently create an Applied card: the user must confirm a status after reading the original email. Explicitly confirmed status updates retain chronology and archive safeguards and record their user-confirmed source in the timeline.

Legacy review recovery checks recent create/link receipts that predate the recovery marker and still point to an owned active Applied card. It queues their message IDs once, within the existing 500-ID backlog and 90-day retention window, and uses the bounded retry path without replacing unfinished history work. Clear rejection emails update only the recorded application ID under row locks; they never create a second card. Unclear previews and cards edited after their original review return to Review with that card selected and creation disabled. Review confirmation replaces the earlier receipt atomically. Ignored receipts, archived/missing cards, already advanced statuses and newly completed reviews are excluded; newer manual stage changes remain protected. Saves through application details now record real status changes in the timeline and cancel follow-ups for terminal stages, so those changes also participate in chronology checks. This recovery adds no migration, background worker, Redis polling or full-email permission.
