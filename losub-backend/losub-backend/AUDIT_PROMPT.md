# Prompt for your agent: audit the Losub back end

Paste everything below the line into your agent, from the `losub-backend` folder.

---

You are a senior back end and security reviewer. Audit the "losub-backend" folder: a Supabase back end (Postgres migrations, Row Level Security, SQL functions, and Deno Edge Functions) for a subscription cost-sharing app in Nigeria. It handles real money (wallet balances in kobo), Paystack payments, Gsubz airtime and data purchases, and group seats. Do NOT rewrite the project. Find problems, prove them, and report. Only make a fix if I ask.

READ FIRST
- README.md (design, decisions, known limits) and supabase/migrations/0001 to 0008, supabase/functions/*, tests/*.
- Treat README claims as claims to verify, not facts.

STEP 1: RUN WHAT EXISTS
1. `npm install && npm test`. Report the result. The tests use an in-memory Postgres (PGlite) with a stand-in for Supabase's auth schema, so they are a good start but not proof.
2. Start a REAL local Supabase (`supabase start`, needs Docker), run all migrations in order (including 0007 pg_cron and 0008 storage, which the tests skip), and run `supabase db lint` and the Supabase security advisors. Report every warning.
3. Run the Edge Functions with `supabase functions serve` and call each one with curl (valid, invalid and missing auth). Confirm they run on the real Deno runtime, including the esm.sh import.

STEP 2: ATTACK IT (write and run real SQL/HTTP, do not just read the code)
Act as each of: anonymous, a normal member, a suspended member, an admin, an owner, and a malicious member.
- Privilege escalation: can anyone change their own role, suspended flag, wallet balance, or terms timestamp? Can a member call any admin_*, owner_* or server-only function? Check grants with `\df+` and `has_function_privilege` for anon, authenticated and service_role.
- Data leaks: can a member read another user's wallet, transactions, notifications, messages, profile, email, verification documents, or a plan's family_price_kobo? Can a member see a group's access link without being a paid member? Check every table's RLS and column grants.
- SECURITY DEFINER safety: every definer function must set search_path = '' and use schema-qualified names. Look for functions that trust a user id passed in by the caller instead of auth.uid().
- Money correctness: look for any way to create money, spend the same money twice, or go below zero: concurrent join_group/create_group/airtime calls, repeated Paystack webhooks, replayed references, reserve_purchase then finalize_purchase called twice, refunds issued twice, process_renewals run twice or concurrently. Write a concurrency test with several parallel connections against the real local Supabase.
- Seats: can a group be oversold by parallel joins? Can the same user join twice? Can a manager leave, remove themselves, or be removed?
- Paystack: signature check, amount and currency checks, email matching, behaviour when the webhook arrives before or after the browser verify call, and when the amount is below the minimum.
- Gsubz: what happens on timeout, non-JSON replies, provider failure, and duplicate request ids. Can the browser influence the price? Is the pending state recoverable by an admin?
- Input handling: very long strings, negative or huge numbers, NaN, nulls, emoji, SQL-like text, HTML in names and messages (stored as text; check that Edge Functions escape it in emails).
- CORS and auth in Edge Functions: origin allow list, behaviour with a missing or forged token, behaviour with a suspended user.
- Scheduled jobs: process_renewals (reminders at 6, 4, 2, 0 days, renewal charging, overdue marking), prune_messages, and the email queue. Test with changed dates and different time zones.
- Denial of service and cost: unbounded queries, missing indexes on hot paths, functions that scan whole tables per request.

STEP 3: COMPARE WITH THE OLD BACK END
The old Express back end is described in README.md under "How the old endpoints map". Check that every old behaviour is either reproduced or listed as an intentional change. Flag anything missing.

OUTPUT
A report with: (1) summary and a pass/fail verdict on whether it is safe to put real money through; (2) a table of findings with severity (critical, high, medium, low), the exact file and line, a reproduction (SQL or curl), and a suggested fix; (3) what you could not test and why; (4) a checklist of manual settings I must verify in the Supabase and Paystack dashboards. Be specific and do not pad the report. If something is fine, say what you tried.
