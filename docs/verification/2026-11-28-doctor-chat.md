# Doctor Chat Feature Verification (2026-11-28)

## Scope & Architecture
- **Branch**: `feature/doctor-chat` (based on `origin/master` `5d0a394e`)
- **Database Migration**: `supabase/migrations/20261128151319_doctor_chat.sql` (additive only; extends `doctor_support_threads` and `doctor_support_posts`, adds `doctor_support_reads`, `doctor_support_reviews`, private `doctor-chat-files` storage bucket, RPCs, triggers, and restrictive RLS policies).

## Implemented Capabilities
1. **Directory Workspace ("الدليل")**:
   - Added `محادثات الأطباء` (`/directory/doctor-chat`, capability `view_doctor_chat`) with unread badge (`get_doctor_chat_unread`).
   - Added `سجل نهاية اليوم` (`/directory/doctor-chat-log`, capability `view_doctor_chat_log`, admin-only).
   - Redirected legacy `/doctor-support-inbox` to `/directory/doctor-chat`.
2. **Per-Case Chat & Internal Notes Separation**:
   - Added `CaseDoctorChatButton` and `CaseDoctorChatDrawer` on Orders (`Orders.tsx`, `OrderCard.tsx`, `OrderBoard.tsx`, `OrderList.tsx`) and Designer Dashboard (`DesignerDashboard.tsx`).
   - Two distinct tabs: `محادثة الطبيب` (visible to doctor) and `ملاحظات داخلية` (`order_comments`, restricted from `doctor` role via `order_comments_exclude_doctors` RLS policy).
3. **Doctor Portal Thread**:
   - Upgraded `DoctorSupport.tsx`, `SupportConversation.tsx`, `DoctorOrders.tsx`, and `DoctorPortalLayout.tsx` with `DoctorChatThread` (unread counts, attachment upload/download via `doctor-chat-files`, mark-as-read receipts).
4. **Staff Notifications**:
   - `notify_doctor_chat_post` trigger emits `doctor_chat_message` notifications to `admin` and `coordinator` on every incoming doctor message, and also to the assigned `designer` / `secondary_designer` on `design` and `try_in` contexts.
   - Opening the thread calls `mark_doctor_chat_read`, clearing both thread unread count and matching `in_app_notifications`.
5. **Admin-Only End-of-Day Log**:
   - `get_doctor_chat_log` and `review_doctor_chat_log` (guarded by `admin` role check `42501`) track incoming doctor messages, notified recipients, first lab reply time, and review sign-off.

## Verification
- **Typecheck**: `npm run typecheck` — passed (0 errors).
- **Build**: `npm run build` — passed.
- **Unit Tests**: `npm test` (Vitest) — 77 files, 636 tests passed.
- **Database Tests**: `supabase test db supabase/tests/database --local` (pgTAP on clean QA reset) — 75 files, 1,516 tests passed (including `doctor_chat.test.sql`).


## Review follow-up

- Doctor design decisions own the notification event keyed by revision. The existing Design QC event remains in case history. Staff-initiated QC returns still use the existing notification.
- A native try-in or design decision records its own message context. Follow-up chat messages are general. The notification resolves the current eligible designer once and sends only to explicit recipients. The end-of-day log records when no eligible designer was found.
- A staff member starting a case chat can select the treating doctor or the authorized parent center, provided the recipient has an active portal login. The case read/write checks apply independently of the picker.

### On-demand attachment cleanup

Run from a trusted operator shell after applying the review migration. Use the intended project's URL in `DOCTOR_CHAT_CLEANUP_SUPABASE_URL` and its existing server-only service key in `DOCTOR_CHAT_CLEANUP_SERVICE_KEY`.

```text
node scripts/cleanup-doctor-chat-uploads.mjs --apply
```

Each run processes up to 100 unlinked objects older than 48 hours from the private chat bucket. Linked objects are excluded. A reserved path cannot be attached or uploaded again. Deletion uses the Storage API. Rerun after partial failures or for additional batches. The operator action does not require an Edge Function or a schedule.

### Review verification

- Typecheck and production build passed. Vitest passed 636 tests across 77 files.
- pgTAP passed 1,536 assertions across 75 files on a clean disposable stack. The doctor-chat suite covers assignment removal between triggers, both design-alert sources, general follow-ups, center access, cleanup permissions and linked-file protection.
- Storage API smoke test removed one old orphan and confirmed the old linked file and recent upload remained. The clean local bootstrap used normalized line endings and one matching newline literal in its disposable copy of a legacy migration.

## Production Release Record & Handoff (2026-11-29)

- **Branch / Pre-Merge Head**: `fix/doctor-chat-review` (`e240be9e`) merged cleanly with `master` (`8d006f87`) into `3b74e817`.
- **Database Migration Applied**: `20261128193000_doctor_chat_review_fixes.sql` applied on production (`piuiiwcjnfvjwyewczuz` — Orca ERP) via `supabase db push --remote piuiiwcjnfvjwyewczuz --yes`.
- **Fresh Production Backups** (`C:\Users\loq\.gemini\antigravity\brain\99494287-41ce-48f1-947a-b9426567a441\scratch\`):
  - Schema: `prod_schema_20261129_1131.sql` (`1,471,506` bytes, `2026-11-29 11:32:27 AM`)
  - Data: `prod_data_20261129_1132.sql` (`28,402,099` bytes, `2026-11-29 11:34:23 AM`)
- **Restored Backup Rehearsal**: Restored schema + data into disposable `postgres:17.12.0.002` container, applied `20261128193000_doctor_chat_review_fixes.sql` (0 errors), ran `doctor_chat.test.sql` (**53/53 assertions passed**), verified all 5 triggers (`tgenabled = O`), 9 `SECURITY DEFINER` functions (`search_path=""`), `get_lab_case_chat_recipients`, and dry-run 48h orphan upload query (`0` objects / `0` candidates).
- **Read-Only Production Verification**:
  - All 9 functions verified (`prosecdef = true`, `search_path=""`).
  - Row counts before → after (unchanged): `doctors` `196 → 196`, `orders` `1368 → 1368`, `financial_obligations` `3535 → 3535`, `transactions` `1452 → 1452`, `order_comments` `1444 → 1444`, `users` `17 → 17`, `doctor_support_threads` `0 → 0`, `doctor_support_posts` `0 → 0`.
- **Vercel Deployment (`Production – orca`)**: Deployment `8143276825` succeeded for `3b74e817` (`https://vercel.com/orca-dental-labs-projects/orca/HxUX26jbfnvLt8jDBS3qXgT4P3zU`).
- **Storage Cleanup**: **Not executed** on production in this release (per release instructions). Run `node scripts/cleanup-doctor-chat-uploads.mjs --apply` only from a trusted operator shell when needed.
