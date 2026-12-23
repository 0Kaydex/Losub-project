# Losub plan-type audit and fix report

Branch: `fix/plan-types`  
Remote migration check: `npx supabase migration list --remote` showed `0015` and `0016` applied; `0017` was not applied before this task.  
No deploy, push, or edge-function deployment was performed.

### B6 remote data-safety check

Migration `0015` was already applied remotely, so it was not edited. Remote query found:

| Plan | ID | Current kind | Groups with `role = 'manager'` |
|---|---:|---|---:|
| `capcut` | 7 | `login` | 0 |

## Part A - Audit

### A1. Database security

| Finding | File / line | Severity | Result / suggested fix |
|---|---|---|---|
| RLS is enabled on every public table in the local test database. | `losub-backend/losub-backend/supabase/migrations/0001_schema.sql:11-199` | Low | Pass. The tables are `app_settings`, `audit_log`, `email_outbox`, `flutterwave_payment_intents`, `group_members`, `groups`, `messages`, `notifications`, `plans`, `profiles`, `reminder_log`, `verifications`, `waitlist`, `wallet_transactions`, and `wallets`. |
| Direct table policies allow only own-profile/wallet/transaction/notification/waitlist reads and own notification/profile updates. No policy permits users to write money, roles, or another user's data. | `losub-backend/losub-backend/supabase/migrations/0006_security.sql:1-75` | Low | Pass. |
| `public.naira` is an immutable SQL function but is not `security definer`. The prompt requires every SQL function to be `security definer set search_path = ''`. | `losub-backend/losub-backend/supabase/migrations/0002_core_functions.sql:88-91` | Medium | Make `naira` security definer or document why it is exempt. This was not changed because it is outside B1-B8. |
| Every other public SQL function queried in the local test database has `security definer` and `search_path = ''`. | `losub-backend/losub-backend/supabase/migrations/0002_core_functions.sql:22-90`, `0006_security.sql:55-75` | Low | Pass. |
| Anon executable functions: none. `has_function_privilege('anon', oid, 'EXECUTE')` was false for every public function in the local test database. | `losub-backend/losub-backend/supabase/migrations/0006_security.sql:55-75` | Low | Pass. |
| Server-only functions are not executable by authenticated members. | `losub-backend/losub-backend/supabase/migrations/0006_security.sql:55-75` | Low | Pass. |

### A2. Money and transaction atomicity

| Finding | File / line | Severity | Result / suggested fix |
|---|---|---|---|
| Wallet debit locks the wallet row and only decrements when the balance is sufficient. | `losub-backend/losub-backend/supabase/migrations/0002_core_functions.sql:102-114` | Low | Pass. |
| Join and renewal paths use the same transaction and roll back if a later insert fails. | `losub-backend/losub-backend/supabase/migrations/0003_groups.sql:140-171`, `0005_renewals.sql:59-73` | Low | Pass. |
| Funding idempotency is enforced by a unique reference and `on conflict do nothing`. | `0002_core_functions.sql:133-162` | Low | Pass. |
| `join_plan` debits before creating a group/member, so insufficient balance creates no group and no member. | `0017_unmanaged_join_flow.sql:8-104` | Low | Pass and covered by tests. |

### A3. Login details exposure

| Finding | File / line | Severity | Result / suggested fix |
|---|---|---|---|
| `get_group` returns `access_link` only to the manager or a paid member. | `losub-backend/losub-backend/supabase/migrations/0003_groups.sql:65-76` | Low | Pass. |
| `get_my_groups` does not return `access_link`. | `0003_groups.sql:34-49` | Low | Pass. |
| `browse_groups` does not return `access_link`. | `0017_unmanaged_join_flow.sql:146-166` | Low | Pass. |
| `admin_list_groups` returns `accessLink` to admins/owners only. | `0016_admin_group_details.sql:9-29` | Low | Pass. |
| Notifications and audit entries do not contain login text. | `0017_unmanaged_join_flow.sql:389-438`, `0002_core_functions.sql:61-69` | Low | Pass. |
| Messages do not expose login details. | `0003_groups.sql:300-380` | Low | Pass. |

### A4. Edge Functions

| Finding | File / line | Severity | Result / suggested fix |
|---|---|---|---|
| Flutterwave checkout verifies the caller token, validates whole-naira amount and redirect URL. | `supabase/functions/flutterwave-create-payment/index.ts:12-55` | Low | Pass. |
| Flutterwave verify checks caller, intent owner, transaction id/reference, email, amount, and idempotency. | `flutterwave-verify/index.ts:12-63` | Low | Pass. |
| Flutterwave webhook checks the secret hash, verifies with Flutterwave, checks amount and intent, and is idempotent. | `flutterwave-webhook/index.ts:12-70` | Low | Pass. |
| Paystack verify checks caller, reference, email, amount, and idempotency. | `paystack-verify/index.ts:12-40` | Low | Pass. |
| Paystack webhook validates HMAC and verifies with Paystack before crediting. | `paystack-webhook/index.ts:12-58` | Low | Pass. |
| Gsubz verifies the caller and reserves wallet money before the provider call. | `gsubz/index.ts:136-220` | Low | Pass. |
| Email sender validates the cron secret and uses server-side secrets only. | `send-emails/index.ts:10-45` | Low | Pass. |
| Flutterwave checkout logs an error object on failure. It does not currently log the secret, but a provider error object could later contain sensitive request data. | `flutterwave-create-payment/index.ts:49-52` | Low | Log only a safe error code/message, never the full provider response. |

### A5. Front end

| Finding | File / line | Severity | Result / suggested fix |
|---|---|---|---|
| Admin/owner pages check roles before showing admin or owner data. | `losub-app/js/admin-groups.js:1-4`, `admin-dashboard.js:1-4`, `owner-settings.js:1-4`, `owner-users.js:1-4` | Low | Pass. |
| Public Supabase URL, anon key, and Google client ID are hard-coded in the front end. The anon key is public, but the prompt says no hard-coded keys. | `losub-app/js/config.js:6-7`, `46` | Medium | Move project identifiers to deployment-time configuration or keep the public anon key as a documented public value. Do not add a service-role key. |
| The front end has no old Express/SQLite API calls. `API_BASE_URL` is declared but unused. | `losub-app/js/config.js:34-44` | Low | Pass. |
| Console error/warn calls remain in `wallet.js:574`, `admin-messaging.js:131`, `theme.js:8,34`, `supabase-client.js:89`, `messages.js:166`, and `main.js:94`. | Various | Low | They are explicit error reports, not silent failures. Review for secrets in logged objects. |
| Dead footer and placeholder links remain (`#` links). | `losub-app/html/index.html:391-416`, `auth.html:69,173` | Low | Replace with real routes or remove links. |
| Dynamic `innerHTML` locations are listed below. The Part B touched files now escape dynamic strings; remaining untouched locations are findings. | `losub-app/js/*.js` | High | Escape every user-controlled value before HTML insertion. |

#### Dynamic `innerHTML` locations found

- `admin-dashboard.js:36,48,57,76,86,94`
- `admin-audit.js:33`
- `account.js:46,55`
- `admin-verification.js:29`
- `admin-users.js:37`
- `admin-messaging.js:37,56,88`
- `admin-groups.js:54,165`
- `admin-reassignment.js:29`
- `load-admin-sidebar.js:8`
- `group.js:41`
- `dashboard.js:79,128,151`
- `wallet.js:145`
- `notifications.js:39`
- `messages.js:63,151`
- `owner-users.js:41`
- `manage-group.js:35,84`
- `owner-settings.js:20,53,220`
- `airtime.js:95,109`
- `main.js:110`
- `admin-wallet.js:38`
- `browse.js:89,120`
- `load-user-sidebar.js:10`

The Part B touched files (`browse.js`, `group.js`, `dashboard.js`, `manage-group.js`, `messages.js`, `admin-groups.js`, `owner-settings.js`) now escape dynamic values before `innerHTML`. Untouched files remain to be fixed in a later task.

### A6. Managed/unmanaged assumptions

| Finding / status | File / line |
|---|---|
| Browse had an unmanaged waitlist card and group-list flow. Fixed: active unmanaged plans now show one Join card and use `join_plan`. | `losub-app/js/browse.js:19-47,89-137,167-235` |
| Group page assumed accessLink meant a ready login and showed a manager-style access UI. Fixed: loginPending displays preparation text. | `losub-app/js/group.js:68-126` |
| Dashboard linked unmanaged role members to `/manage-group`. Fixed: unmanaged links to `/groups`. | `losub-app/js/dashboard.js:79-115` |
| Manage-group did not redirect non-managers. Fixed: login/non-manager groups redirect to dashboard. | `losub-app/js/manage-group.js:209-224` |
| Messages assumed every group could have a manager. It already hid support for non-managers; dynamic strings are escaped. | `losub-app/js/messages.js:63-73,91-108` |
| Admin groups had plan-level login prefill. Fixed: new groups start with null login and show Needs login. | `losub-app/js/admin-groups.js:54-74,145-185` |
| Owner settings had plan-level login/sync fields. Fixed: removed. | `losub-app/js/owner-settings.js:119-170,300-380`, `html/owner-settings.html:65-130` |
| Landing How it works used generic manager/co-subscriber text. Fixed with the exact managed/unmanaged flows. | `losub-app/html/index.html:212-232` |

### A7. Gaps reported but not built

1. Unmanaged members have no way to message Losub support because support threads are manager-only.
2. No admin function removes a member from an unmanaged group.
3. Renewal behavior for unmanaged groups should be confirmed: current renewal logic charges `g.price_per_seat_kobo`, not manager percent.
4. Overdue unmanaged members cannot see the login because `get_group` hides `access_link` unless payment status is paid.
5. `admin_close_group` deletes the group and does not refund members.
6. Unmanaged plans no longer track Losub cost/margin because `family_price_kobo` is forced to null.

### A8. Repo hygiene

| Finding | Severity | Result / suggested fix |
|---|---|---|
| No `.env` file is tracked. | Low | Pass. |
| `.temp` files exist locally under the backend and project root but are not tracked. | Low | Keep ignored and remove from the working tree before release if not needed. |
| Root and backend `package-lock.json` files are tracked. | Low | Keep one package manager policy; do not mix lockfile updates. |
| `projectreadme.md` describes the old Express/SQLite server and lists files that no longer exist. | Medium | Rewrite it to describe the Supabase app and current structure. |
| `losub-backend/README.md` says 67 tests and describes login plans as admin-opened with plan-level login. | Medium | Update test count and unmanaged-plan flow after deployment. |
| Landing-page claims ("largest community", Trustpilot, LOSUB SAS / ACPR) were not changed. | Low | Kept as requested. |

## Part B - Files changed and why

| File | Why |
|---|---|
| `losub-backend/losub-backend/supabase/migrations/0017_unmanaged_join_flow.sql` | Adds `join_plan`, removes 0015 clone behavior, makes browse managed-only, blocks unmanaged waitlist, removes plan-level login behavior, adds per-group admin details, and adds loginPending. |
| `losub-backend/losub-backend/tests/bootstrap.mjs` | Loads `0017`; splits 0017 into statements for the local PGlite runner. |
| `losub-backend/losub-backend/tests/db.test.mjs` | Adds required unmanaged join, ordering, leave, insufficient balance, permissions, login, and plan behavior cases. |
| `losub-app/js/browse.js` | Adds one unmanaged plan card, wallet confirmation, `join_plan`, and escaping. |
| `losub-app/html/browse.html` | Adds the unmanaged join confirmation modal. |
| `losub-app/js/group.js` | Shows loginPending and hides/avoids invite/manager UI for unmanaged groups; escapes notifications. |
| `losub-app/js/dashboard.js` | Prevents unmanaged groups linking to manage-group; escapes dynamic strings. |
| `losub-app/js/manage-group.js` | Redirects non-managers and unmanaged groups away; escapes dynamic strings. |
| `losub-app/js/messages.js` | Escapes dynamic group strings. |
| `losub-app/js/admin-groups.js` | Adds Needs login tab/badge, highlight scroll, null login prefill, and edit flow. |
| `losub-app/html/admin-groups.html` | Adds Needs login tab. |
| `losub-app/js/owner-settings.js` | Removes plan-level login/sync behavior and escapes dynamic strings. |
| `losub-app/html/owner-settings.html` | Removes plan-level login/sync fields. |
| `losub-app/html/index.html` | Adds exact managed/unmanaged flow text. |
| `AUDIT_REPORT.md` | This audit, test, manual, deploy, and not-done report. |

The existing dirty `losub-app/css/theme.css` change was not part of this task and was not included in task commits.

## Required test cases

The database suite now covers:

1. Two members join one unmanaged group and receive the correct loginReady value.
2. A third member creates a separate group with null login, numbered label, admin/owner notifications, and one debit.
3. loginPending/accessLink behavior and ready notification.
4. Group-specific login edits and audit secrecy.
5. Ready-login-first and fullest-first ordering.
6. Leaving frees a seat and the next join fills it.
7. Insufficient balance creates no group/member and no debit.
8. Already-member refusal.
9. Managed join_plan, login join_group, login waitlist, and managed admin_create_group refusals.
10. browse_groups managed-only.
11. Normal member/anon privilege refusals.
12. list_plans/login_details and ignored sync/login updates.
13. Plan kind lock.

## Full `npm test` output

```text
npm notice run test
npm notice run node tests/db.test.mjs && node tests/functions.test.mjs

Accounts and access
  ok   sign-up creates a profile and a wallet
  ok   a member cannot promote themselves or edit protected columns
  ok   members cannot read tables directly (groups, plans, audit log, settings)
  ok   a member sees only their own profile, wallet and notifications
  ok   client roles cannot call server-only functions
  ok   an anonymous user cannot call anything

Plans
  ok   admins create plans, members cannot
  ok   members never see Losub's cost; admins see cost and margin
  ok   only the owner can delete a plan
  ok   plan type: managed and unmanaged are saved, and managed is the default
  ok   plan type can be changed while the plan has no groups, and is audited
  ok   legacy CapCut rows are repaired as unmanaged
  ok   members do not see group_count
  ok   unmanaged plan joins place members, create separate groups, and keep logins per group

Wallet
  ok   funding credits the amount minus the ₦50 fee, once per reference
  ok   funding below the minimum or for an unknown email is rejected
  ok   wallet_summary returns the balance and history in naira
  ok   users cannot write to their own wallet

Groups
  ok   starting a group needs enough balance, and charges 50% of the seat price
  ok   login plans cannot be opened by members
  ok   joining charges the seat price, blocks duplicates, and updates seats
  ok   browse shows open groups the user is not already in
  ok   a full group refuses new members
  ok   the access link is hidden from non-members and from overdue members, shown to paid ones
  ok   the manager sees members (without emails); others cannot; manager cannot be removed or leave
  ok   members can leave and be removed

Waitlist
  ok   waitlisting is blocked while a group is open, allowed otherwise, and notified when a group opens

Messages and notifications
  ok   group chat is members-only and the support thread is manager-only
  ok   support messages reach admins, admins can reply, and messages expire after 24 hours
  ok   notifications: read your own, mark as read, never edit text or touch others

Admin and owner
  ok   suspended users are blocked everywhere
  ok   admins cannot suspend owners or themselves
  ok   only owners manage roles, and the last owner cannot be demoted
  ok   settings are owner-only and validated
  ok   every admin action is written to the audit log
  ok   price changes update live groups and notify members
  ok   admins open Losub-run groups for login plans; members join and see the details the admin sets
  ok   plan type is locked once a group exists for the plan
  ok   manager exit requests reach admins and can be reassigned
  ok   confirmed Auth email changes update the profile email used for Paystack
  ok   closing a group notifies members; deleting a plan with groups needs force

Renewals and reminders
  ok   reminders go out at 6, 4, 2 and 0 days, once each, and queue an email
  ok   renewals take the payment from the wallet and move the date forward
  ok   a member who cannot pay is marked overdue once, then restored after funding
  ok   the email queue hands out each message once and records the result

Airtime and data purchases
  ok   a purchase reserves money, a failure refunds it once, and a repeat id is refused
  ok   a successful purchase keeps the debit and records the service fee
  ok   a stuck purchase can be resolved by an admin

Manager verification
  ok   verification can be required, submitted, reviewed and then allows starting a group

49 passed, 0 failed


Paystack verify (wallet page)
  ok   rejects a caller who is not logged in or has a bad token
  ok   credits a verified payment once and says so when repeated
  ok   refuses someone else's payment, unknown references and malformed input
  ok   blocks suspended users and answers browser preflight only for allowed sites

Paystack webhook
  ok   rejects missing or wrong signatures
  ok   credits a signed charge.success exactly once, even if delivered twice
Paystack webhook ignored ref_x: No Losub account matches that payment.
Paystack webhook ignored ref_s: The minimum funding amount is ₦100.
  ok   never credits what Paystack does not confirm, other events, unknown emails, or tiny amounts

Flutterwave checkout and verification
  ok   requires an authenticated user and a whole-naira amount
  ok   creates a server-side NGN checkout and stores its user-bound amount
  ok   verifies and credits only the matching successful payment, once
  ok   rejects another user's payment, wrong email, wrong reference and underpayment

Flutterwave webhook
  ok   requires the configured secret hash and does not credit failed events
  ok   verifies successful webhook transactions and safely ignores duplicate delivery

Airtime and data (Gsubz)
  ok   requires a logged-in user and valid input
  ok   a successful purchase takes the money once and is marked success
  ok   the same request id cannot be used twice
  ok   a provider failure refunds the wallet automatically
  ok   a timeout or unreadable reply holds the money as pending for an admin, never refunds blindly
  ok   an admin can settle a held purchase either way
  ok   not enough balance stops the purchase before the provider is called
  ok   data plans are listed with prices, sorted by size, hiding plans without a price
  ok   a data purchase is charged at the provider's price, whatever the browser sends

Email sender
  ok   only the scheduler (with the secret) can trigger it
  ok   sends queued emails once, records failures, and retries only unsent ones

24 passed, 0 failed
```

## Manual test script

1. Sign in as owner/admin and open Owner settings.
2. Create a managed plan with a family cost and 2 seats.
3. Create an unmanaged plan with 2 people per group. Do not enter plan-level login details.
4. Open the first unmanaged group from the owner form or Admin -> Groups. Confirm it has an empty login.
5. Sign out and sign in as member 1. Open Browse. Confirm the managed plan has the existing manager flow and the unmanaged plan has one Join card.
6. On the unmanaged plan, click Join. Confirm the modal shows the seat price and wallet balance. Confirm and join.
7. Sign in as member 2, repeat Join. Confirm both members are in the same group and both see the login after admin sets it.
8. Sign in as member 3. Confirm wallet has enough balance, click Join. Confirm a new group is created, group size is 1/2, and loginPending is shown.
9. Sign in as admin. Open Admin -> Groups and click Needs login. Open the new group's Edit login.
10. Set a label such as `CapCut 2` and login details. Save. Confirm member 3 gets `Your login details are ready.` and sees the login.
11. Edit group 1's login. Confirm only group 1 members receive an update; group 2 login is unchanged.
12. Return to Browse as a managed-plan member. Confirm the managed plan still uses the manager offer and waitlist flow.
13. Confirm the unmanaged plan never shows Become manager or a waitlist button.

## Exact deploy order

From `losub-backend/losub-backend`:

```text
npx supabase db push --remote
```

Then redeploy the front end. No Edge Function changes are needed.

## Anything not done and why

- No remote deployment, no push, and no Edge Function deployment: the task required no deploy/push.
- No landing-page claim changes: explicitly prohibited.
- No visual design, fonts, colors, or unrelated page changes: explicitly prohibited.
- No old SQLite/Express fixes: explicitly prohibited.
- No `.env`, key, token, or password content was opened or printed.
- No changes to Flutterwave/Paystack/Gsubz function logic: outside B1-B8.
- No fixes for untouched `innerHTML` locations: Part A reports them, while B8 only required touched files.
