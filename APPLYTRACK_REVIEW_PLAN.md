# ApplyTrack review and improvement plan

Recorded on December 13, 2026.

This document records the reviewed changes and proposed work. Saving it does not authorize implementation, production database changes, deployment, or live account access. The review made no code changes. All 159 selected mocked regression checks passed. The gaps below need additional regression coverage and live verification where specified.

## Implementation progress

Stages 1 and 2 were approved and implemented on December 13, 2026. The production application-version migration has been applied and recorded after separate approval. Stage 3 was subsequently pushed to GitHub main as `236a633`. Stage 4's production thread-link migration was applied and verified with separate approval, and its code was pushed as `eac57ce`. Stages 5 and 6 were implemented and verified on December 15, 2026; publication to main is approved. Live deployment verification remains pending; Stage 7 and later work have not started.

- Application edits and completion actions now lock the current card, require its displayed version, and save the update and timeline entry together. Gmail, follow-up and archive updates advance the version too.
- Repeating the same successful request returns the current card without adding another timeline event. Stale or unversioned edits receive an actionable conflict response.
- The editor preserves unsaved changes during a conflict. Users can load the latest values or review their edits against the latest card before saving. Notes-only edits do not revert a newer stage or replace an appointment timestamp.
- Account-switch checks fence mutation responses. Delayed responses cannot replace newer cached revisions, and locally archived cards cannot be restored by a delayed cached update.
- Verification: 23 selected mocked backend tests and 107 browser-module/component tests passed; server and client TypeScript checks passed. Prisma Client generation and the production frontend build succeeded.
- The additive migration `20261213020000_application_versions` adds `Application.version` with default `0`. It was applied to the shared production database and recorded with Prisma on December 13, 2026, after separate user approval. Existing application data is retained. A verified-TLS localhost relay with a public DNS lookup was used because the machine's system DNS resolver refused the Neon hostname; no system network settings were changed.
- The required version column is now present before the backend/client push. The earlier deferred `20261213010000_deadline_delivery` migration remains pending; a future blanket migration deployment would include it too. This work does not activate deadline notifications or access live Gmail.

Stage 2 adds interview scheduling and date validation:

- Interview editing now has separate date and time controls, with the browser's timezone and the appointment's UTC offset displayed. Appointments remain stored as UTC instants and display in the current browser timezone; this stage does not add an employer-timezone selector or a separate stored timezone.
- Saving notes or other unrelated fields retains the original appointment timestamp, including seconds and milliseconds. Conflict review retains edited dates and times together.
- Missing interview times and invalid calendar dates produce inline errors. Daylight-saving gaps are rejected; repeated clock times require an explicit choice between their UTC offsets, including half-hour transitions.
- Newly entered date-only deadlines are due by 23:59:59.999 on the selected day in the browser's timezone. Existing deadlines remain unchanged unless explicitly edited. The creation form explains this policy.
- Both application creation and editing validate timezone-qualified timestamps at the API and service boundaries, returning actionable date errors before writing invalid values.
- Verification: 73 selected client tests and 10 mocked backend tests passed, including the 3 PM IST round trip, Google/Outlook/ICS export consistency, notes-only timestamp preservation, invalid-date rejection and daylight-saving boundaries. Both TypeScript checks and the production frontend build passed.
- Stage 2 requires no additional database migration. Its implementation and tests used no database or live Gmail access. The Stage 1 production version-column migration was subsequently applied with separate approval as recorded above; the notification migration remains deferred.

Stage 3 makes reminder eligibility and reopening behavior consistent:

- Offer, Rejected and Ghosted cards stop recruiter reminders. Closing a card clears its prior recruiter reminder, task deadline and interview check-in; reopening does not silently restore those old dates.
- Reopening offers an optional recruiter follow-up date in the application editor. Moving a closed card to an active column opens this editor before saving. Leaving the date blank keeps recruiter reminders off; an explicit date must be in the future.
- Existing reply history is retained. An explicitly scheduled check-in after an older reply can become due without changing the historical reply flag. A newly synced reply clears the recruiter reminder. Legacy cards with a reply flag but no recorded inbound date must reopen without a recruiter reminder, because that chronology cannot be verified.
- Submitted assessments and completed interviews stop generic recruiter reminders. Interview appointments, completed-interview check-ins and assessment deadlines remain distinct. Completion or reopening a completed task clears its obsolete generic reminder.
- Radar queries, the background follow-up scan, Pipeline indicators, List actions and Insights reminder totals use matching eligibility rules, including Ghosted suppression. Calendar controls do not expose old deadlines on closed cards.
- Snooze and Mark as sent require the displayed application version. Their conditional writes and timeline events run in a transaction; a concurrent reply, completion, archive or stage change rejects the stale action. Mark-as-sent retries retain their existing request ID so successful confirmations do not duplicate logs.
- Drafts retain their original version and edited message across reopening. Replacing a stale draft requires an explicit choice. Snooze failures show the backend's actionable message, refresh the workspace and avoid showing a false success notice. Successful reminder changes fence older pending-reminder responses.
- Verification: 92 selected client tests and 18 mocked backend tests passed, covering closed stages, completion, reopening with and without a new date, reply history, stale versions, concurrent Snooze/Mark-as-sent actions, deadline eligibility and existing Gmail behavior. Both TypeScript checks and the production frontend build passed.
- Stage 3 required no database migration. Its implementation used no live Gmail access or scheduler activation, and the verified code was subsequently pushed as `236a633`. Notification scheduling remains deferred.

Stage 4 improves reviewed-email direction and multiple-conversation tracking:

- Manual Sync and Review share sent-email detection using Gmail's SENT label or the authenticated account email. Sent aliases remain recognized through the SENT label. Reviewed outgoing messages record `EMAIL_SENT`, retain their actual sent date, and update `lastOutboundDate` only when newer. They do not establish an employer decision or reset an existing application stage or reply history.
- Incoming application confirmations retain acknowledgement behavior; incoming decisions and replies continue through the locked chronology-aware status processor. Repeated reviews and syncs use the same message-event identifiers. An unrelated short reply without a tracked conversation is safely ignored.
- A new `ApplicationEmailThread` relation retains additional conversations while preserving `Application.gmailThreadId` as the primary link. Each thread is unique within the user account; current authentication pins that account to one Google mailbox. A composite foreign key enforces application ownership. Archived applications retain their claims, and application deletion cascades to its conversation links during the existing authorized account-deletion flow.
- Exact primary or additional conversation matches take priority, while explicit-role conflicts and uncertain company/role matches still require Review. Sync snapshots, archived-thread protection and candidate-cache revisions now include additional thread IDs. Newly accepted conversations also update the in-memory matching snapshot during the same sync.
- Review shows Sent/Received and opens the specific conversation. Application details offer compact links to the primary and additional conversations without storing additional message bodies or subjects. List and mutation responses retain these links, and cache validation supports both legacy snapshots and the new relation.
- Verification: 20 mocked backend tests and 79 client tests passed. The mocked saved-card journey covers outgoing cold mail, incoming confirmation, assessment, interview, offer, a short reply on a secondary thread, older sent-email replay, different-role rejection and archived-thread protection. Further checks cover competing thread claims, review transaction rollback, new cards created from sent emails versus acknowledgements, API cache/session handling, existing retrieval behavior and deletion-auth safeguards. Both TypeScript checks, Prisma Client generation and the production frontend build passed. These do not constitute live mailbox or production-migration verification.
- The additive migration `20261215010000_application_email_threads` creates the relation and ownership indexes, then copies existing primary links, including archived ones. It leaves existing primary fields intact. It was applied atomically to the shared production database and recorded in Prisma on December 15, 2026, following separate approval. Read-only verification found zero missing primary links, zero invalid ownership links, all three thread indexes, the application ownership index and the cascading ownership foreign key. Previously reviewed secondary conversations that were never persisted cannot be reconstructed by this primary-link backfill alone.
- The approved rollout used the existing public-DNS and verified-TLS relay without changing system settings or exposing credentials. Only this migration was applied; the older `20261213010000_deadline_delivery` migration remains deferred. Avoid a future blanket migration deployment that would apply it too. Publishing the verified code to main is approved. Live Gmail and deployment verification remain separate; notification scheduling is not activated.

Stage 5 stops silently saving guessed employer domains:

- Typing a company name no longer generates or saves a guessed `.com` domain. Employer domains remain optional, and a blank field is omitted from the creation request.
- A job URL can suggest its actual website hostname, but that candidate is not saved until the user explicitly chooses it. The helper retains the full hostname instead of guessing a registrable domain from its last two labels, preserving multi-part suffixes such as `.co.in`. The form explains that the employer email domain may differ from the website host.
- Known job portals, hosted recruiting platforms, social sites and short-link hosts do not become employer-domain suggestions. Source detection uses exact host or subdomain boundaries rather than substring matches; existing source selection and the original job URL remain available.
- Manually entered or explicitly confirmed domains survive later company-name, URL and import changes. Deliberately clearing a domain is respected. Imported domain values remain visible but require confirmation or clearing before saving, and replacing an unconfirmed import clears its old candidate.
- Domain normalization supports real suffixes such as `.in` and `.io`, explicit subdomains, alternate brands, leading `@`, and HTTP/HTTPS website URLs. Invalid hosts, full email addresses, embedded credentials and non-web schemes produce helpful validation errors while keeping the form draft.
- Verification: 91 selected client tests, the client TypeScript check and the production frontend build passed. Coverage includes name-only creation, optional versus confirmed URL suggestions, imported-domain confirmation, manual clearing, hosted-job links, multi-part suffixes, invalid-value recovery and existing saved-job/Gmail-review flows.
- This stage changes the manual application creation flow only. It requires no database migration, new environment variables or dependencies. It performs no bulk changes to previously stored domains, no live website/Gmail access and no scheduler activation. Publication to main is approved; live deployment verification remains pending.

Stage 6 captures the original applied date:

- Manual creation now shows an Applied on field defaulting to the browser's current calendar day. Users can select a historical day; the client sends its local day-start as a timezone-qualified timestamp. Invalid, blank, future and locally skipped calendar dates produce actionable errors while preserving the form draft. Reopening a fresh creation form resets the default to today.
- The API accepts an optional applied-date timestamp for backward compatibility, rejects malformed and future values, and uses the chosen date for both the stored application date and the initial reminder calculated from the user's follow-up cadence. Historical entries can therefore already be due instead of starting another waiting period today. Existing List age and Insights calculations use the saved original date.
- Application details allow correcting Applied on. Unrelated edits omit the date and retain the original timestamp exactly. Conflict review preserves an edited date or adopts a newer saved date when the user only changed other fields.
- A correction updates an initial automatic reminder only when it still exactly matches the prior applied date plus the current cadence, no follow-up has been sent, and there is no reply, outbound-mail history or completed task. Snoozed, explicit, stopped and activity-based reminders and interview check-ins are preserved. Closed-card and reopening policies from Stage 3 still apply.
- Corrections record `APPLIED_DATE_CHANGED` with the previous and new timestamps. Combined date/stage changes save both audit events atomically. The existing request-retry receipt also covers the additional event so retries do not duplicate either entry. The timeline displays corrected dates in the browser timezone. Corrections later than the recorded latest inbound or outbound email timestamp are rejected.
- Verification: 101 selected client tests and 11 mocked backend tests passed, including historical creation, first-reminder anchoring, reminder preservation, date/stage audit and retry behavior, future-date validation, local timezone/daylight-saving cases, conflict review and Insights. Both TypeScript checks and the production frontend build passed.
- The existing `Application.appliedDate` field is reused; no migration or environment-variable change is needed. No database writes, live Gmail access or scheduler activation were performed. Publication of the verified Stage 5 and Stage 6 code is approved; live deployment verification remains pending.

Next planned stage: correct deployment URL examples and explain frontend-origin/backend-base configuration.

## High-priority fixes

### 1. Protect simultaneous manual edits and Gmail updates

Manual stage updates read a card before writing its new state. Gmail sync can change that card between those operations. For example, a manual move to Interview and an incoming Offer can overwrite one another.

Use the latest saved state when accepting an update. Introduce concurrency protection through a transaction, conditional update, or version check. Give users a refresh or confirmation path when their edit conflicts with a newer change. Record timeline transitions using the actual previous state.

Acceptance checks

- A concurrent manual edit and Gmail update cannot silently overwrite a newer change.
- Completion fields, reminders, and timeline entries agree with the final saved stage.
- Retrying a successful operation does not create duplicate timeline events.

Relevant code is in `server/src/modules/applications/applications.service.ts`.

### 2. Support interview date, time, and timezone

The application form currently uses a date-only input for interview scheduling. Editing an interview date can replace a precise appointment time with midnight. This affects reminders and calendar exports.

Add date and time controls with a clearly displayed timezone. Preserve the existing timestamp when users save unrelated fields. Define date-only assessment deadline behavior separately. Validate incoming dates at the API and return helpful validation feedback.

Acceptance checks

- An interview at 3 PM IST retains that time through save, reload, and calendar export.
- Saving notes preserves the appointment timestamp.
- Invalid dates are rejected with a useful message.
- Timezone conversion and daylight-saving boundaries behave consistently.

Relevant code is in `client/src/features/applications/components/ApplicationModal.tsx` and `server/src/modules/applications/applications.schemas.ts`.

### 3. Apply consistent reminder rules across stages

Ghosted applications can still appear in Radar. Reopening a closed application can leave it without a fresh reminder because the earlier reminder was cleared. Stage changes need one explicit policy for starting, pausing, and stopping reminders.

Define the policy for Applied, Assessment, Interview, Offer, Rejected, and Ghosted. Offer a new follow-up date when an application is reopened. Keep assessment deadlines, interview appointments, and recruiter check-ins distinct throughout the UI and backend.

Acceptance checks

- Radar, Pipeline, Insights, and background processing use the same eligibility rules.
- Completed tasks and closed applications do not produce obsolete reminders.
- Reopening a card offers an intentional next-action date.
- Snooze and Mark as sent handle replies or stage changes that arrive during the action.

Relevant code is in `server/src/modules/followups/followups.service.ts` and the application stage-update service.

## Medium-priority fixes

### 4. Improve reviewed email linking and conversation tracking

An outgoing cold email linked through Review can be recorded as an acknowledgement without consistently updating outbound-email tracking. Review should retain the direction and date of the email.

Applications currently store one Gmail thread ID. One application can have separate confirmation, recruiter, assessment, and interview conversations. Record additional thread relationships when they are explicitly linked so later replies can find the correct application.

Acceptance checks

- Reviewed outgoing messages record Email sent and update the latest outbound date correctly.
- Incoming confirmations retain acknowledgement behavior.
- Explicitly linked additional threads support later reply matching.
- Thread ownership and ambiguous-role checks prevent incorrect cross-application links.

Relevant code is in `server/src/services/gmail-review.service.ts`, `server/src/services/gmail.service.ts`, and the application data model.

### 5. Confirm suggested company domains

Typing a company name currently generates a domain such as `companyname.com`. The employer might use another domain or suffix. An incorrect domain can influence Gmail matching.

Leave uncertain domains blank or present them as suggestions requiring confirmation. Keep verified or manually entered domains intact.

Acceptance checks

- Entering a company does not silently establish an unverified domain for email matching.
- Confirmed domains survive subsequent form edits.
- Companies using `.in`, `.io`, alternative brand names, or recruiting platforms are handled without invented domains.

Relevant code is in `client/src/features/applications/components/AddApplicationModal.tsx`.

### 6. Capture the original applied date

Manual application creation currently uses today. Adding an older application therefore gives inaccurate application age, follow-up dates, and Insights.

Offer an Applied on field defaulting to today. Allow a later correction with a timeline entry. Use the confirmed date consistently for initial reminder calculations and application-date reporting.

Acceptance checks

- An application submitted last month retains its original date after manual entry.
- Follow-up calculations and Insights use the confirmed applied date.
- Date corrections are recorded and validated.

Relevant code is in `server/src/modules/applications/applications.service.ts` and the manual application form.

### 7. Correct deployment examples

The README contains the previous Vercel domain and a backend URL ending in `/api/v1`, while the client appends that path. Following those examples can recreate CORS problems or duplicate the API path.

Update the documented frontend origin to `https://applytrack-app.vercel.app`. Document `https://applytrack-580j.onrender.com` as the backend base URL for the current client configuration. Explain the roles of Render's CLIENT_URL and Vercel's VITE_BACKEND_URL.

Acceptance checks

- The examples produce exactly one `/api/v1` path prefix.
- Login redirects and CORS use the intended frontend origin.
- Instructions reflect the sign-in configuration that the user confirmed working.

Relevant files are `README.md` and `client/src/config/api.config.ts`.

## Consistency and privacy fixes

### 8. Apply Radar search to every card

Radar filters ordinary follow-ups, but interview and check-in cards do not use the same search. Searching for Stripe should filter all relevant cards and show consistent counts and empty results.

Acceptance checks

- Company and role searches apply to follow-ups, interviews, and check-ins.
- Empty results and counts describe the visible cards accurately.
- Sorting remains consistent within each group.

Relevant code is in `client/src/features/followups/components/FollowUpRadarView.tsx`.

### 9. Encrypt sensitive manual timeline descriptions

Gmail-generated timeline descriptions use encryption. Manual creation can write company and role names directly into a timeline description.

Apply the same encryption convention to sensitive manual timeline descriptions. Plan a checked update for existing plaintext entries while preserving the ability to read existing records.

Acceptance checks

- Newly written sensitive descriptions use encryption.
- Old and new timeline entries display correctly.
- Any historical-data update is reviewed and authorized before execution.

Relevant code is in `server/src/modules/applications/applications.service.ts`.

## Deferred notification activation

### 10. Activate the implemented deadline scheduler

The notification code and GitHub Actions workflow are pushed. Production activation was deliberately deferred by the user.

Remaining deployment work

1. Apply `20261213010000_deadline_delivery` with approval for the target database.
2. Configure matching DEADLINE_CRON_SECRET values in Render and GitHub Actions secrets.
3. Configure the repository variable APPLYTRACK_API_URL with the HTTPS backend base URL.
4. Deploy the backend and client, then manually run the workflow once.
5. Set DEADLINE_ALERTS_ENABLED to true after verification.
6. Enable notifications on each device, or revisit Profile > Notifications to record the timezone.

Expected behavior

- Assessment and interview warnings become eligible within the preceding 24 hours.
- Saved Jobs reminders become eligible at 9 AM the previous calendar day and 9 AM on the apply-by date, in the device timezone.
- Completed assessments/interviews and applied or archived saved jobs are excluded.
- Delivery receipts prevent repeated successful dispatches during normal retries.
- Actual arrival depends on the scheduler, browser permission, network, and operating-system delivery. GitHub scheduled runs can be delayed.

Do not enable the scheduler before the migration and secrets are ready.

## Live verification

These checks establish real integration behavior. They require separate authorization for live accounts, sending, or external changes where applicable.

### Gmail application journey

Use a dedicated test account to save a job, send a cold email, run Manual Sync, confirm the Saved Jobs link, receive a reply, receive an assessment, receive an interview invitation and another round, and receive a final decision.

Verify one application card, correct applied date, correct thread relationships, timeline events, stage progression, completion state, and reminders at each step. Include repeated sync, ambiguous same-company roles, an old email, and an archived application.

### Push delivery

Verify browser-closed delivery, mobile lock-screen delivery, the 24-hour warning, Saved Jobs at 9 AM, notification destinations, opt-out behavior, and cancellation after completion or application. Confirm retry behavior after a temporary delivery failure.

### Calendar exports

Verify that Google Calendar, Apple Calendar, and Outlook receive the intended appointment date, time, and timezone. Check date-only deadlines separately from interview appointments.

### AI drafts and account controls

Verify real provider success and failures, exhausted allowance, and template fallback. Use a dedicated test account to verify logout, data export, and account deletion. Confirm that one account's data and credentials cannot appear in another account.

## Optional improvements

### In-app notification bell

Provide upcoming and overdue reminders inside ApplyTrack with an unread count and an action that opens the relevant application or saved job. Define read/dismiss behavior and avoid repeatedly interrupting the user with the same popup.

### Archive recovery

Provide a way to restore an accidentally archived application. Recheck its linked saved jobs, Gmail relationships, stage, and reminder eligibility when restoring it.

### Historical Insights

Add reporting for applications that reached Interview or Offer using recorded stage history. Keep that reporting distinct from the existing chart of cards' current stages. Preserve clear cohort and date-range definitions and avoid inventing stage history for legacy records.

## Recommended implementation order

1. Protect concurrent updates.
2. Add precise interview scheduling and API date validation.
3. Unify stage and reminder rules.
4. Correct reviewed email tracking and additional-thread linking.
5. Address domain suggestions, original applied dates, deployment examples, Radar search, and timeline encryption.
6. Run the dedicated live application journey and other integration checks.
7. Activate notifications when the user is ready.
8. Consider the notification bell, archive recovery, and historical Insights after the core fixes are verified.
