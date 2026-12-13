# Losub back end (Supabase)

A Supabase back end for Losub: accounts, wallet, plans, groups, waitlist, messages, notifications, admin and owner tools,
renewal reminders, Flutterwave and Paystack wallet funding, and Gsubz airtime and data.

It replaces the old Express and SQLite server. The static front end uses Supabase Auth and Edge Functions for wallet funding.

## What is in the folder

    supabase/
      migrations/0001..0006   tables, functions, security rules (run in order)
      migrations/0007_cron    scheduled jobs (needs the pg_cron extension)
      migrations/0008_storage private bucket for ID documents
      migrations/0012         private Flutterwave payment-intent storage and wallet credit function
      functions/              Edge Functions: Flutterwave, Paystack, Gsubz, and email delivery
      optional/               email scheduler example (contains a secret, so it is not automatic)
      seed.sql                optional starter plans (replace the numbers first)
      config.toml             function settings for the Supabase CLI
    tests/                    67 automated checks (see "Tests")
    AUDIT_PROMPT.md           a prompt for an agent to audit all of this

## How it is built

- **Supabase Auth** handles sign-up, email verification, login, Google sign-in, and password reset. A trigger creates a
  profile and a wallet for every new user.
- **The browser cannot write to tables.** It can read only its own profile, wallet, transactions, notifications and waitlist.
  Everything else goes through SQL functions that check who is calling, their role, and the data first.
- **Money** is stored in kobo, like the old back end. Functions return naira numbers and the same JSON shapes as the old API,
  so the front end changes as little as possible.
- **Wallet safety:** balances change only inside functions, each payment has a unique reference (so a repeat can never credit
  twice), and a balance can never go below zero.
- **Roles:** `member`, `admin`, `owner`. Admins run day-to-day tools. Only owners change roles, settings, and delete plans.

## Setup

1. Create a project at supabase.com.
2. SQL Editor: run migrations `0001` to `0006`.
3. Database > Extensions: enable `pg_cron`, then run `0007_cron.sql`. Run migrations `0008` to `0012` in order. (Or use the CLI: `supabase link`, then `supabase db push`.)
4. Make yourself the first owner. Sign up through the app (or Authentication > Users > Add user), then in the SQL editor:

       update public.profiles set role = 'owner' where email = 'you@example.com';

5. Authentication settings:
   - Providers > Email: keep "Confirm email" on. To use a 6-digit code, edit the "Confirm signup" email template and include `{{ .Token }}`.
   - URL Configuration: set the Site URL to your website, and add your login and dashboard pages to Redirect URLs.
   - Providers > Google (optional): add your Google client ID and secret.
   - **SMTP Settings: add your own SMTP (for example Resend).** Supabase's built-in sender has a very low hourly limit and is not for production.
6. Edge Functions (install the Supabase CLI first):

       supabase login
       supabase link --project-ref YOUR-PROJECT-REF
       supabase functions deploy paystack-verify
       supabase functions deploy paystack-webhook
       supabase functions deploy flutterwave-create-payment
       supabase functions deploy flutterwave-verify
       supabase functions deploy flutterwave-webhook
       supabase functions deploy gsubz
       supabase functions deploy send-emails

7. Flutterwave: set the Edge Function secrets as described in [Flutterwave setup](#flutterwave-wallet-funding). Configure the webhook in Flutterwave Settings > Webhooks. Set the other provider secrets required by any Edge Functions you use with `supabase secrets set` as well.
8. Paystack (legacy transactions only): keep its webhook configured at
   `https://YOUR-PROJECT-REF.supabase.co/functions/v1/paystack-webhook` while any Paystack payments are still in flight.
9. Emails: verify your sending domain in Resend, then follow `supabase/optional/0009_email_sender_cron.sql.example` so queued
   reminders are actually sent every 5 minutes.
10. Plans: add them from an admin account (`admin_create_plan`), or edit and run `supabase/seed.sql`.
11. Owner settings (`owner_get_settings` / `owner_update_setting`): funding fee, minimum funding, manager charge (50%), billing
    cycle (28 days), message lifetime (24 hours), and whether managers must be verified first (off by default).

## Flutterwave wallet funding

The wallet page now uses Flutterwave hosted Checkout. The browser asks `flutterwave-create-payment` for a checkout link;
the Edge Function creates a unique reference and stores the signed-in user's expected amount before redirecting. On return,
`flutterwave-verify` verifies the transaction with Flutterwave. The webhook does the same verification for payments that
complete after a user closes the browser. Both use the existing `fund_wallet` logic for the wallet credit and funding fee.
Paystack verification/webhook functions remain available for any in-flight legacy Paystack payments.

Manually configure these values; **never put the Flutterwave secret key or webhook hash in frontend files or Git**:

| Supabase secret | Value |
|---|---|
| `FLUTTERWAVE_SECRET_KEY` | Flutterwave API secret key from Dashboard > Settings > API Keys. Use the test key during testing and the live key only for production. |
| `FLUTTERWAVE_SECRET_HASH` | A strong random webhook secret hash you generate and also enter in Flutterwave Dashboard > Settings > Webhooks. |
| `FLUTTERWAVE_REDIRECT_URL` | Full wallet URL, e.g. `https://YOUR-WEBSITE-DOMAIN/wallet`. For local testing, use `http://localhost:3000/wallet`. |

Generate a webhook hash locally (do not send it to anyone):

    node -p "require('crypto').randomBytes(32).toString('hex')"

Set the secrets for your linked Supabase project (substitute your actual values; do not commit them):

    supabase secrets set "FLUTTERWAVE_SECRET_KEY=FLWSECK_TEST-your-test-secret" "FLUTTERWAVE_SECRET_HASH=your-generated-hash" "FLUTTERWAVE_REDIRECT_URL=https://YOUR-WEBSITE-DOMAIN/wallet"

Then in Flutterwave Dashboard > Settings > Webhooks:

1. Set the webhook URL to `https://YOUR-PROJECT-REF.supabase.co/functions/v1/flutterwave-webhook`.
2. Set its secret hash to the exact same value as `FLUTTERWAVE_SECRET_HASH`.
3. Enable payment/charge-completed events and webhook retries.

For local development, set `FLUTTERWAVE_REDIRECT_URL=http://localhost:3000/wallet` in the local Edge Function environment and open the site using `http://localhost:3000` (not `127.0.0.1`). The Flutterwave secret key must stay server-side in both environments.

Test before switching the account to live mode: successful checkout, declined/cancelled checkout, refresh or duplicate callback, webhook delivery, and wallet credit/fee/transaction history. Do not test with real money until test mode passes and the deployed Edge Functions, migration, redirect URL, and webhook secrets are configured.

## What is left for you to do

These need your accounts, keys, or decisions, so I could not do them:

- Create the Supabase project and run everything above; add the keys and secrets.
- Set the frontend's Supabase project URL and public anon key in `losub-app/js/config.js`, then deploy the website.
- **Move your existing data** from the old SQLite database (users, groups, balances). This is not included. Old password hashes
  cannot simply be copied, so existing users would reset their passwords. Do not move any live balances without reconciling them first.
- Check with Gsubz whether they restrict calls by server IP. Supabase Edge Functions do not have a fixed IP, so if they do you
  will need a small proxy with a fixed address.
- Set up Google sign-in, custom SMTP and Resend. Keep the Paystack webhook configured while legacy Paystack payments are in flight; configure the Flutterwave webhook as described above.
- Confirm the decisions in "Differences from the old back end" below.
- Because the wallet holds customers' money, check what Nigerian rules apply (for example CBN requirements), and have a lawyer
  review your Terms.
- Production basics: turn on database backups (point-in-time recovery), set auth rate limits and CAPTCHA, and keep the
  `service_role` key out of every front end file and every git repository.

## Front end

The static website uses the Supabase JavaScript client. In `losub-app/js/config.js`, set `SUPABASE_URL` and `SUPABASE_ANON_KEY` from Project Settings > API. The anon key is public; **never** use the `service_role` key in the browser. The pages load `@supabase/supabase-js` and `js/supabase-client.js` before their page scripts.

Set Edge Function secrets with `supabase secrets set`, including `ALLOWED_ORIGINS=https://www.losubapp.com,https://losubapp.com` (plus any local development origin you use). In Supabase Auth URL Configuration, allow the production login/dashboard redirect URLs and your local development URL. Enable the Google provider if Google sign-in is used.

The old pages call an Express API with a JWT. With Supabase they use `supabase-js`:

    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    const { data, error } = await supabase.rpc("get_my_groups");

On a failure, `error.message` is a readable sentence and the HTTP status follows the old codes (403 forbidden, 404 not found,
409 conflict, otherwise 400). Users now have UUID ids instead of numbers.

## How the old endpoints map

| Old Express endpoint | Now |
|---|---|
| `/auth/*` (sign up, log in, verify, forgot, reset, Google) | Supabase Auth: `signUp`, `signInWithPassword`, `verifyOtp`, `resetPasswordForEmail`, `updateUser`, `signInWithOAuth` |
| `GET /wallet` | `rpc("wallet_summary")` |
| Wallet funding | `flutterwave-create-payment` → hosted checkout → `flutterwave-verify`; `flutterwave-webhook` is the server-to-server backup |
| Legacy Paystack payment verification/webhook | `paystack-verify` / `paystack-webhook` while old transactions finish |
| `GET /plans` | `rpc("list_plans")` |
| `POST /plans`, `PATCH /plans/:id` | `rpc("admin_create_plan", { p })`, `rpc("admin_update_plan", { p_id, p })` |
| `DELETE /plans/:id` | `rpc("owner_delete_plan", { p_id, p_force })` (owner only) |
| `GET /groups/mine`, `/groups/browse`, `/groups/:id` | `get_my_groups`, `browse_groups`, `get_group({ p_id })` |
| `POST /groups` (become manager) | `create_group({ p_plan_id })` |
| `POST /groups/:id/join`, `/leave` | `join_group({ p_id })`, `leave_group({ p_id })` |
| `PUT /groups/:id/access-link` | `set_access_link({ p_id, p_link })` |
| `GET /groups/:id/members`, `DELETE .../members/:userId` | `get_group_members({ p_id })`, `remove_member({ p_id, p_user })` |
| `POST /groups/:id/exit-request` | `request_group_close({ p_id, p_reason })` |
| `GET/POST /groups/:id/messages` | `get_messages({ p_group, p_thread })`, `send_message({ p_group, p_thread, p_body })` |
| `GET /notifications` | `from("notifications").select("id,text,type,link,read,created_at").order("created_at", { ascending: false }).limit(100)` |
| `PUT /notifications/:id/read`, `/read-all` | `from("notifications").update({ read: true }).eq("id", id)` / `.eq("read", false)` |
| `/gsubz/data-plans/:network` | `functions.invoke("gsubz/data-plans?network=mtn", { method: "GET" })` |
| `/gsubz/airtime`, `/gsubz/data` | `functions.invoke("gsubz/airtime", { body })`, `functions.invoke("gsubz/data", { body })` |
| `/admin/*` | `admin_stats`, `admin_list_users`, `admin_toggle_suspend`, `admin_list_groups`, `admin_close_group`, `admin_list_transactions`, `admin_audit_log`, `admin_support_threads`, `admin_get_support_thread`, `admin_send_support_message` |
| `/owner/users`, `/owner/users/:id/role` | `owner_list_users`, `owner_set_role` |
| (did not exist) | `join_waitlist`, `leave_waitlist`, `my_waitlist`, `submit_verification`, `my_verification`, `admin_list_verifications`, `admin_review_verification`, `admin_reassign_manager`, `admin_create_group`, `admin_resolve_purchase`, `owner_get_settings`, `owner_update_setting`, `accept_terms` |

## Differences from the old back end (please confirm each one)

1. **Plan permissions.** The old code let admins edit any plan but limited owners to plans they created, which looks backwards.
   Now admins and owners can both create and edit plans, and only owners can delete them.
2. **Access links** are hidden from members whose payment is overdue, and shown again once they pay.
3. **Managers no longer see members' email addresses**, only names and payment status.
4. **Airtime and data:** the money is reserved first and refunded if the provider fails. The old code called the provider before
   charging. If the provider's answer is unclear, the purchase stays pending for an admin to settle (`admin_resolve_purchase`).
5. **Renewals (new):** every day at 06:00 Lagos time, members get reminders 6, 4 and 2 days before and on the due day, then the
   payment is taken from their wallet. If the balance is too low the seat is marked overdue and the member is notified. Members
   are **not** removed automatically. Managers pay the same share (50%) at renewal.
6. **Login plans (new):** members cannot open groups for them. An admin opens the group with `admin_create_group` and puts the
   login details in the access link.
7. **Built because the old front end had pages for them but no back end:** waitlist, manager ID verification, reassigning a manager.
   Verification is optional (a setting, off by default).
8. Funding keeps the old rules: ₦100 minimum and a flat ₦50 fee taken from each funding.
9. Removing a member, closing a group, or deleting a plan does **not** refund anyone automatically (same as before).

## Tests

    npm install
    npm test

The tests run the real migrations in an in-memory Postgres, and the real Edge Function code with Paystack, Flutterwave,
Gsubz and Resend faked. They cover permissions, wallet and seat rules, renewals, purchases, payment callbacks/webhooks,
and emails.

**Not covered:** the real Supabase platform (Auth emails, `0007` pg_cron, `0008` storage), the Deno runtime itself, the real
Flutterwave, Paystack, Gsubz and Resend services, and heavy parallel use. Run `AUDIT_PROMPT.md` through your agent for a deeper check
before real money goes through.
