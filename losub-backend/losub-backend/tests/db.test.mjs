// Runs the SQL migrations in a throwaway in-memory Postgres (PGlite) and checks the rules end to end.
// It stands in for Supabase by creating the auth schema, the three API roles and auth.uid().
// Run:  npm install && npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createDb } from "./bootstrap.mjs";
const db = await createDb();
const migration = (name) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "supabase", "migrations", name), "utf8");
const migration17 = migration("0017_unmanaged_join_flow.sql");


/* ---------- Helpers ---------- */
const ids = {};
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function as(user, fn) {
  const role = user === "service" ? "service_role" : "authenticated";
  await db.exec(`set role ${role}`);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [user === "service" ? "" : ids[user] ?? user]);
  try { return await fn(); } finally { await db.exec("reset role"); await db.query(`select set_config('request.jwt.claim.sub', '', false)`); }
}
const rpc = (user, fn, ...args) =>
  as(user, async () => {
    const marks = args.map((_, i) => `$${i + 1}`).join(", ");
    const { rows } = await db.query(`select public.${fn}(${marks}) as r`, args);
    return rows[0].r;
  });
const q = (user, sql, params = []) => as(user, async () => (await db.query(sql, params)).rows);
const root = async (sql, params = []) => (await db.query(sql, params)).rows;

async function fails(promise, pattern, code) {
  try { await promise; } catch (e) {
    if (pattern) assert.match(e.message, pattern, `wrong error: ${e.message}`);
    if (code) assert.equal(e.code, code, `wrong code: ${e.code} (${e.message})`);
    return;
  }
  assert.fail(`expected an error matching ${pattern}`);
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n         ${String(e.message).split("\n")[0]}`); }
}
const balance = async (user) => Number((await root(`select balance_kobo from wallets where user_id = $1`, [ids[user]]))[0].balance_kobo);
const fund = (user, kobo, ref) => rpc("service", "fund_wallet", `${user}@t.test`, ref, kobo);

/* ---------- Users ---------- */
const people = ["olu", "ada", "bola", "chi", "dayo", "efe", "femi"];
people.forEach((p, i) => (ids[p] = uuid(i + 1)));
for (const p of people) {
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`,
    [ids[p], `${p}@t.test`, JSON.stringify({ full_name: `${p.toUpperCase()} Tester`, terms_accepted: p !== "femi" })]);
}
await root(`update profiles set role = 'owner' where id = $1`, [ids.olu]);
await root(`update profiles set role = 'admin' where id = $1`, [ids.ada]);

console.log("\nAccounts and access");
await test("sign-up creates a profile and a wallet", async () => {
  const [p] = await root(`select p.full_name, p.email, p.terms_accepted_at, w.balance_kobo from profiles p join wallets w on w.user_id = p.id where p.id = $1`, [ids.bola]);
  assert.equal(p.full_name, "BOLA Tester"); assert.equal(p.email, "bola@t.test"); assert.ok(p.terms_accepted_at); assert.equal(Number(p.balance_kobo), 0);
  const [f] = await root(`select terms_accepted_at from profiles where id = $1`, [ids.femi]);
  assert.equal(f.terms_accepted_at, null);
});
await test("a member cannot promote themselves or edit protected columns", async () => {
  await fails(q("bola", `update profiles set role = 'owner' where id = $1`, [ids.bola]), /permission denied/);
  await fails(q("bola", `update profiles set suspended = false where id = $1`, [ids.bola]), /permission denied/);
  await q("bola", `update profiles set phone = '08012345678' where id = $1`, [ids.bola]);
});
await test("members cannot read tables directly (groups, plans, audit log, settings)", async () => {
  for (const t of ["groups", "group_members", "plans", "messages", "audit_log", "app_settings", "email_outbox", "verifications", "flutterwave_payment_intents"]) {
    await fails(q("bola", `select * from ${t}`), /permission denied/);
  }
});
await test("a member sees only their own profile, wallet and notifications", async () => {
  assert.equal((await q("bola", `select id from profiles`)).length, 1);
  assert.equal((await q("bola", `select user_id from wallets`)).length, 1);
});
await test("client roles cannot call server-only functions", async () => {
  await fails(rpc("bola", "fund_wallet", "bola@t.test", "x1", 500000), /permission denied/);
  await fails(rpc("bola", "process_renewals"), /permission denied/);
  await fails(rpc("bola", "reserve_purchase", ids.bola, 1000, 0, "airtime", "x", "r1"), /permission denied/);
  const ref = "losub_flw_00000000-0000-4000-8000-000000000001";
  await fails(rpc("bola", "register_flutterwave_intent", ids.bola, ref, 500000), /permission denied/);
  await fails(rpc("bola", "fund_flutterwave_wallet", ids.bola, ref, "123", 500000), /permission denied/);
});
await test("an anonymous user cannot call anything", async () => {
  await db.exec("set role anon");
  try {
    await fails(db.query(`select public.list_plans()`), /permission denied/);
    await fails(db.query(`select public.join_plan(1)`), /permission denied/);
    await fails(db.query(`select public.admin_set_group_details(1, '', '')`), /permission denied/);
    await fails(db.query(`select public.admin_create_group(1, null, null)`), /permission denied/);
  } finally {
    await db.exec("reset role");
  }
});

console.log("\nPlans");
let spotify, youtube, capcut;
await test("admins create plans, members cannot", async () => {
  const mk = (name, kind, solo, seat, fam, seats) => rpc("ada", "admin_create_plan", { name, kind, solo_price: solo, price_per_seat: seat, family_price: fam, default_seats: seats });
  spotify = (await mk("Spotify Family", "managed", 1500, 800, 3500, 6)).id;
  youtube = (await mk("YouTube Premium", "managed", 2000, 900, 4000, 3)).id;
  capcut = (await mk("CapCut Pro", "login", 6000, 2700, 7000, 3)).id;
  await fails(rpc("bola", "admin_create_plan", { name: "x", solo_price: 1, price_per_seat: 1, family_price: 1 }), /Admin access required/, "PT403");
});
await test("members never see Losub's cost; admins see cost and margin", async () => {
  const member = (await rpc("bola", "list_plans")).plans.find((p) => p.name === "Spotify Family");
  assert.equal(member.price_per_seat, 800); assert.equal(member.family_price, undefined); assert.equal(member.margin, undefined);
  const admin = (await rpc("ada", "list_plans")).plans.find((p) => p.name === "Spotify Family");
  assert.equal(admin.family_price, 3500); assert.equal(admin.margin, 1300);
});
await test("only the owner can delete a plan", async () => {
  await fails(rpc("ada", "owner_delete_plan", capcut, false), /Owner access required/, "PT403");
});
await test("plan type: managed and unmanaged are saved, and managed is the default", async () => {
  const plans = (await rpc("ada", "list_plans")).plans;
  assert.equal(plans.find((p) => p.id === spotify).kind, "managed");
  assert.equal(plans.find((p) => p.id === capcut).kind, "login");
  const noKind = (await rpc("ada", "admin_create_plan", { name: "Default Kind", solo_price: 100, price_per_seat: 50, family_price: 100 })).id;
  assert.equal((await rpc("ada", "list_plans")).plans.find((p) => p.id === noKind).kind, "managed");
  await fails(rpc("ada", "admin_create_plan", { name: "Bad Kind", kind: "nonsense", solo_price: 1, price_per_seat: 1, family_price: 1 }), /managed or unmanaged/);
  await db.exec(`delete from plans where id = ${noKind}`);
});
await test("plan type can be changed while the plan has no groups, and is audited", async () => {
  const id = (await rpc("ada", "admin_create_plan", { name: "Kind Switch", kind: "managed", solo_price: 100, price_per_seat: 50, family_price: 100 })).id;
  const kindOf = async () => (await rpc("ada", "list_plans")).plans.find((p) => p.id === id);
  assert.equal((await kindOf()).group_count, 0);
  await rpc("ada", "admin_update_plan", id, { kind: "login" });
  assert.equal((await kindOf()).kind, "login");
  await rpc("ada", "admin_update_plan", id, { name: "Kind Switch 2" });
  assert.equal((await kindOf()).kind, "login", "an edit that does not send a type keeps the type");
  await rpc("ada", "admin_update_plan", id, { kind: "managed", family_price: 100 });
  assert.equal((await kindOf()).kind, "managed");
  await fails(rpc("ada", "admin_update_plan", id, { kind: "nonsense" }), /managed or unmanaged/);
  assert.ok((await rpc("ada", "admin_audit_log")).entries.some((e) => e.action === "plan.kind_change"));
  await db.exec(`delete from plans where id = ${id}`);
});
await test("legacy CapCut rows are repaired as unmanaged", async () => {
  const [{ id }] = await root(`
    insert into plans (name, kind, solo_price_kobo, price_per_seat_kobo, family_price_kobo, default_seats)
    values ('CapCut Pro', 'managed', 600000, 270000, 700000, 3)
    returning id
  `);
  await db.exec(migration("0015_repeat_unmanaged_groups.sql"));
  await db.exec(migration("0023_restore_join_group_guards.sql"));
  const repaired = (await rpc("ada", "list_plans")).plans.find((p) => p.id === id);
  assert.equal(repaired.kind, "login");
  assert.equal(repaired.family_price, null);
  await root(`delete from plans where id = ${id}`);
});
await test("members do not see group_count", async () => {
  const p = (await rpc("bola", "list_plans")).plans.find((x) => x.id === spotify);
  assert.equal(p.group_count, undefined);
});
await test("unmanaged plan joins place members, create separate groups, and keep logins per group", async () => {
  const id = (await rpc("ada", "admin_create_plan", {
    name: "NordVPN Shared",
    kind: "login",
    solo_price: 8000,
    price_per_seat: 2500,
    default_seats: 2,
    login_details: "user: nord@losub.test\npass: secret-123",
  })).id;

  const adminPlan = (await rpc("ada", "list_plans")).plans.find((p) => p.id === id);
  assert.equal(adminPlan.kind, "login");
  assert.equal(adminPlan.family_price, null);
  assert.equal(adminPlan.margin, null);
  assert.equal(adminPlan.default_seats, 2);
  assert.equal(adminPlan.login_details, undefined);

  const memberPlan = (await rpc("bola", "list_plans")).plans.find((p) => p.id === id);
  assert.equal(memberPlan.login_details, undefined);
  assert.equal(memberPlan.family_price, undefined);

  await fails(rpc("ada", "admin_create_plan", { name: "No Fam", kind: "managed", solo_price: 100, price_per_seat: 50 }), /family_price/);
  await fails(rpc("ada", "admin_update_plan", id, { kind: "managed" }), /Family plan cost is required/);

  const g1 = (await rpc("ada", "admin_create_group", id, "user: nord@losub.test\npass: group-one", "NordVPN 1")).id;
  assert.equal((await rpc("ada", "admin_list_groups")).groups.find((x) => x.id === g1).accessLink,
    "user: nord@losub.test\npass: group-one");

  await fund("efe", 500000, "ps_nord");
  await fund("olu", 500000, "ps_nord_olu");
  const efeBalance = await balance("efe");
  const oluBalance = await balance("olu");
  const first = await rpc("efe", "join_plan", id);
  const second = await rpc("olu", "join_plan", id);
  assert.equal(first.id, g1);
  assert.equal(second.id, g1);
  assert.equal(first.loginReady, true);
  assert.equal(second.loginReady, true);
  assert.equal(await balance("efe"), efeBalance - 250000);
  assert.equal(await balance("olu"), oluBalance - 250000);

  await fund("bola", 500000, "ps_nord_bola");
  const bolaBalance = await balance("bola");
  const beforeNew = await root(`select count(*)::int as n from groups where plan_id = $1`, [id]);
  const third = await rpc("bola", "join_plan", id);
  assert.notEqual(third.id, g1);
  assert.equal(third.loginReady, false);
  assert.equal(await balance("bola"), bolaBalance - 250000);
  assert.equal(Number((await root(
    `select count(*)::int as n from wallet_transactions where user_id = $1 and description = $2`,
    [ids.bola, "NordVPN Shared seat payment"]
  ))[0].n), 1);
  const afterNew = await root(`select count(*)::int as n from groups where plan_id = $1`, [id]);
  assert.equal(afterNew[0].n, beforeNew[0].n + 1);
  const g2 = third.id;
  const group2 = (await rpc("ada", "admin_list_groups")).groups.find((x) => x.id === g2);
  assert.equal(group2.label, "NordVPN Shared 2");
  assert.equal(group2.accessLink, null);

  const adminNotice = "NordVPN Shared group 2 needs login details.";
  const adminNotices = await root(
    `select user_id from notifications where text = $1 order by user_id`,
    [adminNotice]
  );
  assert.deepEqual(adminNotices.map((x) => x.user_id).sort(), [ids.ada, ids.olu].sort());

  const pending = await rpc("bola", "get_group", g2);
  assert.equal(pending.loginPending, true);
  assert.equal(pending.accessLink, null);

  const efeNoticeBefore = Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.efe]))[0].n);
  const oluNoticeBefore = Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.olu]))[0].n);
  const bolaNoticeBefore = Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.bola]))[0].n);
  await rpc("ada", "admin_set_group_details", g2, "user: nord@losub.test\npass: group-two", "NordVPN 2");
  assert.equal((await rpc("bola", "get_group", g2)).accessLink, "user: nord@losub.test\npass: group-two");
  assert.equal((await rpc("efe", "get_group", g1)).accessLink, "user: nord@losub.test\npass: group-one");
  assert.equal(Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.efe]))[0].n), efeNoticeBefore);
  assert.equal(Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.olu]))[0].n), oluNoticeBefore);
  assert.equal(Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.bola]))[0].n), bolaNoticeBefore + 1);
  assert.equal((await root(`select text from notifications where user_id = $1 order by id desc limit 1`, [ids.bola]))[0].text,
    "Your login details are ready.");

  const efeEditBefore = Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.efe]))[0].n);
  const oluEditBefore = Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.olu]))[0].n);
  const bolaEditBefore = Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.bola]))[0].n);
  await rpc("ada", "admin_set_group_details", g1, "user: nord@losub.test\npass: edited-one", "NordVPN 1");
  assert.equal((await rpc("efe", "get_group", g1)).accessLink, "user: nord@losub.test\npass: edited-one");
  assert.equal((await rpc("bola", "get_group", g2)).accessLink, "user: nord@losub.test\npass: group-two");
  assert.equal(Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.efe]))[0].n), efeEditBefore + 1);
  assert.equal(Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.olu]))[0].n), oluEditBefore + 1);
  assert.equal(Number((await root(`select count(*)::int as n from notifications where user_id = $1`, [ids.bola]))[0].n), bolaEditBefore);
  const auditEntries = (await rpc("ada", "admin_audit_log")).entries;
  assert.ok(!auditEntries.some((e) => (e.details || "").includes("edited-one")));

  await rpc("ada", "admin_update_plan", id, {
    login_details: "user: nord@losub.test\npass: ignored",
    sync_login_details: true,
  });
  assert.equal((await rpc("efe", "get_group", g1)).accessLink, "user: nord@losub.test\npass: edited-one");
  assert.equal((await rpc("bola", "get_group", g2)).accessLink, "user: nord@losub.test\npass: group-two");

  const browseStart = migration17.indexOf("create or replace function public.browse_groups");
  const browseEnd = migration17.indexOf("create or replace function public.join_waitlist");
  await db.exec(migration17.slice(browseStart, browseEnd));
  const browsed = await rpc("olu", "browse_groups");
  assert.equal(browsed.groups.some((x) => x.kind === "login"), false);
  await fails(rpc("bola", "join_plan", spotify), /Use the group list/);
  await fails(rpc("chi", "join_group", g1), /Join this plan from the plans list/);
  assert.equal(Number((await root(`select count(*)::int as n from group_member_invites where group_id = $1 and user_id = $2`, [g1, ids.chi]))[0].n), 0);
  await fails(rpc("chi", "join_waitlist", id), /Unmanaged plans don't use a waitlist/);
  await fails(rpc("ada", "admin_create_group", spotify, null, null), /Admins only open groups for unmanaged plans/);

  const orderPlan = (await rpc("ada", "admin_create_plan", {
    name: "Order Login", kind: "login", solo_price: 5000, price_per_seat: 1000, default_seats: 2,
  })).id;
  const readyOne = (await rpc("ada", "admin_create_group", orderPlan, "ready-one", "Order 1")).id;
  const emptyOne = (await rpc("ada", "admin_create_group", orderPlan, null, "Order 2")).id;
  const readyTwo = (await rpc("ada", "admin_create_group", orderPlan, "ready-two", "Order 3")).id;
  await rpc("efe", "join_plan", orderPlan);
  await rpc("olu", "join_plan", orderPlan);
  assert.equal((await rpc("efe", "get_group", readyOne)).id, readyOne);
  assert.equal((await rpc("olu", "get_group", readyOne)).id, readyOne);
  const orderThird = await rpc("bola", "join_plan", orderPlan);
  assert.equal(orderThird.id, readyTwo);
  assert.notEqual(orderThird.id, emptyOne);

  await rpc("efe", "leave_group", g1);
  const groupCountBeforeLeaveJoin = Number((await root(`select count(*)::int as n from groups where plan_id = $1`, [id]))[0].n);
  await fund("femi", 500000, "ps_nord_femi");
  const filledAfterLeave = await rpc("femi", "join_plan", id);
  assert.equal(filledAfterLeave.id, g1);
  const groupCountAfterLeaveJoin = Number((await root(`select count(*)::int as n from groups where plan_id = $1`, [id]))[0].n);
  assert.equal(groupCountAfterLeaveJoin, groupCountBeforeLeaveJoin);

  const lowPlan = (await rpc("ada", "admin_create_plan", {
    name: "Low Balance Login", kind: "login", solo_price: 5000, price_per_seat: 1000, default_seats: 2,
  })).id;
  await root(`update wallets set balance_kobo = 0 where user_id = $1`, [ids.chi]);
  const lowBefore = Number((await root(`select count(*)::int as n from groups where plan_id = $1`, [lowPlan]))[0].n);
  await fails(rpc("chi", "join_plan", lowPlan), /Insufficient wallet balance/);
  const lowAfter = Number((await root(`select count(*)::int as n from groups where plan_id = $1`, [lowPlan]))[0].n);
  assert.equal(lowAfter, lowBefore);
  assert.equal(await balance("chi"), 0);
  assert.equal(Number((await root(`select count(*)::int as n from group_members gm join groups g on g.id = gm.group_id where g.plan_id = $1`, [lowPlan]))[0].n), 0);

  await fails(rpc("olu", "join_plan", id), /You are already a member of this plan/);
  await fails(rpc("bola", "admin_set_group_details", g1, "x", "x"), /Admin access required/);
  await fails(rpc("bola", "admin_create_group", id, null, null), /Admin access required/);

  await rpc("olu", "owner_delete_plan", orderPlan, true);
  await rpc("olu", "owner_delete_plan", lowPlan, true);
  await rpc("olu", "owner_delete_plan", id, true);

  await root(`delete from wallet_transactions where user_id in ($1,$2,$3,$4,$5,$6,$7)`,
    [ids.olu, ids.ada, ids.bola, ids.chi, ids.dayo, ids.efe, ids.femi]);
  await root(`update wallets set balance_kobo = 0 where user_id in ($1,$2,$3,$4,$5,$6,$7)`,
    [ids.olu, ids.ada, ids.bola, ids.chi, ids.dayo, ids.efe, ids.femi]);
  await root(`delete from notifications where user_id in ($1,$2,$3,$4,$5,$6,$7)`,
    [ids.olu, ids.ada, ids.bola, ids.chi, ids.dayo, ids.efe, ids.femi]);
});

console.log("\nWallet");
await test("funding credits the amount minus the ₦50 fee, once per reference", async () => {
  const first = await fund("bola", 500000, "ps_1");
  assert.equal(first.processed, true); assert.equal(first.balance, 4950);
  const again = await fund("bola", 500000, "ps_1");
  assert.equal(again.processed, false); assert.equal(await balance("bola"), 495000);
  const rows = await root(`select type, amount_kobo from wallet_transactions where user_id = $1 order by id`, [ids.bola]);
  assert.deepEqual(rows.map((r) => [r.type, Number(r.amount_kobo)]), [["fund", 500000], ["fund_fee", -5000]]);
});
await test("funding below the minimum or for an unknown email is rejected", async () => {
  await fails(fund("bola", 5000, "ps_small"), /minimum funding amount/);
  await fails(rpc("service", "fund_wallet", "nobody@t.test", "ps_x", 500000), /No Losub account/, "PT404");
});
await test("wallet_summary returns the balance and history in naira", async () => {
  const s = await rpc("bola", "wallet_summary");
  assert.equal(s.balance, 4950); assert.equal(s.transactions.length, 2); assert.equal(s.transactions[0].type, "fund_fee");
  assert.equal(s.transactions[1].description, "Wallet funded");
});
await test("users cannot write to their own wallet", async () => {
  await fails(q("bola", `update wallets set balance_kobo = 99999999`), /permission denied/);
  await fails(q("bola", `insert into wallet_transactions (user_id, type, amount_kobo) values ($1, 'fund', 100)`, [ids.bola]), /permission denied/);
});

console.log("\nGroups");
let spotifyGroup;
await test("starting a group needs enough balance, and charges 50% of the seat price", async () => {
  await fails(rpc("chi", "create_group", spotify), /Insufficient wallet balance/);
  const r = await rpc("bola", "create_group", spotify);
  spotifyGroup = r.id;
  assert.equal(await balance("bola"), 495000 - 40000);
  const [m] = await root(`select role, payment_status, next_payment_date > now() + interval '27 days' as ok from group_members where group_id = $1`, [spotifyGroup]);
  assert.equal(m.role, "manager"); assert.equal(m.payment_status, "paid"); assert.equal(m.ok, true);
});
await test("login plans cannot be opened by members", async () => {
  await fund("bola", 500000, "ps_2");
  await fails(rpc("bola", "create_group", capcut), /Only Losub can open groups/);
});
await test("joining charges the seat price, blocks duplicates, and updates seats", async () => {
  await fund("chi", 300000, "ps_3"); await fund("dayo", 300000, "ps_4"); await fund("efe", 300000, "ps_5");
  await rpc("chi", "join_group", spotifyGroup);
  assert.equal(await balance("chi"), 295000 - 80000);
  await fails(rpc("chi", "join_group", spotifyGroup), /already in this group/);
  await fails(rpc("chi", "create_group", spotify), /already a member of this plan/);
  const secondSpotifyGroup = (await rpc("dayo", "create_group", spotify)).id;
  await fails(rpc("chi", "join_group", secondSpotifyGroup), /already a member of this plan/);
  const [inviteRow] = await root(`select status, delivery_method from group_member_invites where group_id = $1 and user_id = $2`, [spotifyGroup, ids.chi]);
  assert.ok(inviteRow, "joining a managed group creates an invite row");
  assert.equal(inviteRow.status, "awaiting_manager");
  const [mgrNotif] = await root(`select text, link from notifications where user_id = $1 and link = $2 order by id desc limit 1`, [ids.bola, `/manage-group?id=${spotifyGroup}`]);
  assert.ok(mgrNotif, "joining a managed group notifies manager with manage-group link");
  assert.match(mgrNotif.text, /Send their plan invite/);
  await fails(rpc("femi", "join_group", spotifyGroup), /Insufficient wallet balance/);
  const mine = (await rpc("chi", "get_my_groups")).groups[0];
  assert.equal(mine.seatsFilled, 2); assert.equal(mine.yourPrice, 800); assert.equal(mine.role, "member");
});
await test("browse shows open groups the user is not already in", async () => {
  assert.equal((await rpc("dayo", "browse_groups")).groups.length, 0);
  assert.equal((await rpc("chi", "browse_groups")).groups.length, 0);
});
await test("a full group refuses new members", async () => {
  const small = (await rpc("ada", "admin_create_plan", { name: "Tiny", solo_price: 100, price_per_seat: 100, family_price: 150, default_seats: 1 })).id;
  await fund("femi", 300000, "ps_6");
  const g = (await rpc("femi", "create_group", small)).id;
  await fails(rpc("dayo", "join_group", g), /group is full/);
});
await test("the access link is hidden from non-members and from overdue members, shown to paid ones", async () => {
  await fails(rpc("efe", "get_group", spotifyGroup), /not part of this group/, "PT403");
  await fails(rpc("chi", "set_access_link", spotifyGroup, "https://x.test/join"), /Only the group manager/, "PT403");
  await rpc("bola", "set_access_link", spotifyGroup, "  https://x.test/join  ");
  assert.equal((await rpc("chi", "get_group", spotifyGroup)).accessLink, "https://x.test/join");
  await root(`update group_members set payment_status = 'defaulted' where user_id = $1`, [ids.chi]);
  assert.equal((await rpc("chi", "get_group", spotifyGroup)).accessLink, null);
  assert.equal((await rpc("bola", "get_group", spotifyGroup)).accessLink, "https://x.test/join");
  await root(`update group_members set payment_status = 'paid' where user_id = $1`, [ids.chi]);
  assert.equal((await q("chi", `select text from notifications where type = 'group_link'`)).length, 1);
});
await test("the manager sees members (without emails); others cannot; manager cannot be removed or leave", async () => {
  const m = (await rpc("bola", "get_group_members", spotifyGroup)).members;
  assert.equal(m.length, 2); assert.equal(m[0].email, undefined);
  await fails(rpc("chi", "get_group_members", spotifyGroup), /Only the group manager/, "PT403");
  await fails(rpc("bola", "remove_member", spotifyGroup, ids.bola), /can't remove themselves/);
  await fails(rpc("bola", "leave_group", spotifyGroup), /Managers can't leave/);
});
await test("members can leave and be removed", async () => {
  await rpc("chi", "leave_group", spotifyGroup);
  await rpc("efe", "join_group", spotifyGroup);
  await rpc("bola", "remove_member", spotifyGroup, ids.efe);
  assert.equal((await q("efe", `select text from notifications where text like '%removed%'`)).length, 1);
  await fails(rpc("efe", "leave_group", spotifyGroup), /not in this group/, "PT404");
});

console.log("\nWaitlist");
await test("waitlisting is blocked while a group is open, allowed otherwise, and notified when a group opens", async () => {
  await fails(rpc("efe", "join_waitlist", spotify), /open group for this plan/, "PT409");
  await rpc("efe", "join_waitlist", youtube); await rpc("efe", "join_waitlist", youtube);
  await rpc("dayo", "join_waitlist", youtube);
  const w = (await rpc("dayo", "my_waitlist")).waitlist;
  assert.equal(w[0].position, 2); assert.equal((await rpc("efe", "my_waitlist")).waitlist[0].position, 1);
  await rpc("chi", "create_group", youtube);
  assert.equal((await q("efe", `select text from notifications where text like '%YouTube Premium group just opened%'`)).length, 1);
  assert.ok((await root(`select notified_at from waitlist where user_id = $1`, [ids.efe]))[0].notified_at);
  await rpc("efe", "leave_waitlist", youtube);
});

console.log("\nMessages and notifications");
await test("group chat is members-only and the support thread is manager-only", async () => {
  await rpc("chi", "join_group", spotifyGroup);
  await rpc("chi", "send_message", spotifyGroup, "group", "hello team");
  assert.equal((await rpc("bola", "get_messages", spotifyGroup, "group")).messages.length, 1);
  await fails(rpc("efe", "get_messages", spotifyGroup, "group"), /not part of this group/, "PT403");
  await fails(rpc("chi", "send_message", spotifyGroup, "support", "hi"), /Only the group manager/, "PT403");
  await fails(rpc("chi", "send_message", spotifyGroup, "group", "   "), /can't be empty/);
  await fails(rpc("chi", "send_message", spotifyGroup, "group", "x".repeat(1001)), /too long/);
  assert.equal((await q("bola", `select text from notifications where text like 'CHI Tester: hello%'`)).length, 1);
});
await test("support messages reach admins, admins can reply, and messages expire after 24 hours", async () => {
  await rpc("bola", "send_message", spotifyGroup, "support", "need help");
  assert.equal((await rpc("ada", "admin_support_threads")).threads.length, 1);
  await rpc("ada", "admin_send_support_message", spotifyGroup, "on it");
  assert.equal((await rpc("bola", "get_messages", spotifyGroup, "support")).messages.length, 2);
  await root(`update messages set created_at = now() - interval '25 hours' where body = 'hello team'`);
  assert.equal((await rpc("bola", "get_messages", spotifyGroup, "group")).messages.length, 0);
  assert.equal(await rpc("service", "prune_messages"), 1);
});
await test("notifications: read your own, mark as read, delete your own, never edit text or touch others", async () => {
  const mine = await q("bola", `select id from notifications limit 1`);
  await q("bola", `update notifications set read = true where id = $1`, [mine[0].id]);
  await fails(q("bola", `update notifications set text = 'hacked'`), /permission denied/);
  const others = await q("bola", `select id from notifications where user_id <> $1`, [ids.bola]);
  assert.equal(others.length, 0);
  await q("bola", `delete from notifications where id = $1`, [mine[0].id]);
  const after = await q("bola", `select id from notifications where id = $1`, [mine[0].id]);
  assert.equal(after.length, 0);
});

console.log("\nAdmin and owner");
await test("suspended users are blocked everywhere", async () => {
  await rpc("ada", "admin_toggle_suspend", ids.efe);
  await fails(rpc("efe", "list_plans"), /suspended/, "PT403");
  await rpc("ada", "admin_toggle_suspend", ids.efe);
  await rpc("efe", "list_plans");
});
await test("admins cannot suspend owners or themselves", async () => {
  await fails(rpc("ada", "admin_toggle_suspend", ids.olu), /Owner accounts can't be suspended/, "PT403");
  await fails(rpc("ada", "admin_toggle_suspend", ids.ada), /own account/, "PT403");
  await fails(rpc("bola", "admin_list_users"), /Admin access required/, "PT403");
});
await test("only owners manage roles, and the last owner cannot be demoted", async () => {
  await fails(rpc("ada", "owner_set_role", ids.bola, "admin"), /Owner access required/, "PT403");
  await fails(rpc("olu", "owner_set_role", ids.olu, "member"), /at least one owner/, "PT409");
  await rpc("olu", "owner_set_role", ids.femi, "admin"); await rpc("olu", "owner_set_role", ids.femi, "member");
  assert.equal((await rpc("olu", "owner_list_users")).users.length, 7);
});
await test("settings are owner-only and validated", async () => {
  await fails(rpc("ada", "owner_get_settings"), /Owner access required/, "PT403");
  await fails(rpc("olu", "owner_update_setting", "manager_charge_percent", 150), /more than 100/);
  await fails(rpc("olu", "owner_update_setting", "nope", 1), /Unknown setting/, "PT404");
});
await test("every admin action is written to the audit log", async () => {
  const log = (await rpc("ada", "admin_audit_log")).entries.map((e) => e.action);
  for (const a of ["plan.create", "user.suspend", "user.reinstate", "user.role_change"]) assert.ok(log.includes(a), `missing ${a}`);
});
await test("price changes update live groups and notify members", async () => {
  await rpc("ada", "admin_update_plan", spotify, { price_per_seat: 1000 });
  assert.equal((await rpc("chi", "get_my_groups")).groups[0].yourPrice, 1000);
  assert.equal((await q("chi", `select text from notifications where type = 'plan'`)).length, 1);
  await rpc("ada", "admin_update_plan", spotify, { price_per_seat: 800 });
});
await test("admins open Losub-run groups for login plans; members join and see the details the admin sets", async () => {
  await fails(rpc("bola", "admin_create_group", capcut, null, null), /Admin access required/, "PT403");
  const g = (await rpc("ada", "admin_create_group", capcut, "user: demo / pass: 1234", "CapCut 1")).id;
  await fund("dayo", 500000, "ps_cap");
  await rpc("dayo", "join_plan", capcut);
  assert.equal((await rpc("dayo", "get_group", g)).accessLink, "user: demo / pass: 1234");
  assert.equal((await rpc("dayo", "get_group", g)).yourRole, "member");
  await rpc("ada", "admin_set_group_details", g, "user: demo / pass: 5678", "CapCut 1");
  assert.equal((await rpc("dayo", "get_group", g)).accessLink, "user: demo / pass: 5678");
  assert.equal((await rpc("ada", "get_group_members", g)).members.length, 1);
  await rpc("dayo", "leave_group", g);
});
await test("plan type is locked once a group exists for the plan", async () => {
  await fails(rpc("ada", "admin_update_plan", capcut, { kind: "managed" }), /while groups exist/);
  await fails(rpc("ada", "admin_update_plan", spotify, { kind: "login" }), /while groups exist/);
  assert.equal((await rpc("ada", "list_plans")).plans.find((p) => p.id === capcut).group_count, 1);
  await rpc("ada", "admin_update_plan", capcut, { kind: "login", price_per_seat: 2700 });
  assert.equal((await rpc("ada", "list_plans")).plans.find((p) => p.id === capcut).kind, "login");
});
await test("manager exit requests reach admins and can be reassigned", async () => {
  await rpc("bola", "request_group_close", spotifyGroup, "moving abroad");
  await fails(rpc("bola", "request_group_close", spotifyGroup, "again"), /already pending/, "PT409");
  assert.equal((await rpc("ada", "admin_list_groups")).groups.find((g) => g.id === spotifyGroup).exitRequested, true);
  const queue = (await rpc("ada", "admin_reassignment_queue")).groups;
  const pending = queue.find((g) => g.groupId === spotifyGroup);
  assert.equal(pending.outgoingManager, "BOLA Tester");
  assert.ok(pending.candidates.some((candidate) => candidate.id === ids.chi));
  await fails(rpc("bola", "admin_reassignment_queue"), /Admin access required/, "PT403");
  await fails(rpc("ada", "admin_reassign_manager", spotifyGroup, ids.efe), /already be a member/);
  await rpc("ada", "admin_reassign_manager", spotifyGroup, ids.chi);
  assert.equal((await rpc("chi", "get_group", spotifyGroup)).yourRole, "manager");
  await rpc("ada", "admin_reassign_manager", spotifyGroup, ids.bola);
});
await test("confirmed Auth email changes update the profile email used for Paystack", async () => {
  await db.query(`update auth.users set email = 'new-bola@t.test' where id = $1`, [ids.bola]);
  assert.equal((await q("bola", `select email from profiles where id = $1`, [ids.bola]))[0].email, "new-bola@t.test");
  await db.query(`update auth.users set email = 'bola@t.test' where id = $1`, [ids.bola]);
});
await test("closing a group notifies members; deleting a plan with groups needs force", async () => {
  await fails(rpc("olu", "owner_delete_plan", youtube, false), /has 1 group/, "PT409");
  await rpc("olu", "owner_delete_plan", youtube, true);
  assert.equal((await rpc("ada", "admin_list_groups")).groups.some((g) => g.plan === "YouTube Premium"), false);
  assert.equal((await q("chi", `select text from notifications where text like '%YouTube%'`)).length, 0);
  const g = (await rpc("ada", "admin_list_groups")).groups.find((x) => x.plan === "Tiny");
  await rpc("ada", "admin_close_group", g.id);
  assert.equal((await q("femi", `select text from notifications where text like 'Your Tiny group was closed%'`)).length, 1);
});

console.log("\nRenewals and reminders");
await test("reminders go out at 6, 4, 2 and 0 days, once each, and queue an email", async () => {
  for (const days of [6, 4, 2, 0]) {
    await root(`update group_members set next_payment_date = ((now() at time zone 'Africa/Lagos')::date + $1::int) + time '12:00' where user_id = $2`, [days, ids.chi]);
    if (days === 0) await root(`update group_members set next_payment_date = now() + interval '1 hour' where user_id = $1`, [ids.chi]);
    const run = await rpc("service", "process_renewals");
    assert.ok(run.reminders >= 1, `day ${days}`);
  }
  const again = await rpc("service", "process_renewals");
  assert.equal(again.reminders, 0);
  assert.equal(Number((await root(`select count(*) from reminder_log lg join group_members gm on gm.id = lg.member_id where gm.user_id = $1`, [ids.chi]))[0].count), 4);
  assert.ok((await root(`select count(*) from email_outbox where kind = 'renewal_reminder'`))[0].count > 0);
});
await test("renewals take the payment from the wallet and move the date forward", async () => {
  await root(`update group_members set next_payment_date = now() - interval '1 minute' where user_id = $1`, [ids.chi]);
  const before = await balance("chi");
  const run = await rpc("service", "process_renewals");
  assert.ok(run.renewed >= 1);
  assert.equal(await balance("chi"), before - 80000);
  const [m] = await root(`select next_payment_date > now() + interval '27 days' as ok from group_members where user_id = $1`, [ids.chi]);
  assert.equal(m.ok, true);
});
await test("a member who cannot pay is marked overdue once, then restored after funding", async () => {
  await root(`update wallets set balance_kobo = 0 where user_id = $1`, [ids.chi]);
  await root(`update group_members set next_payment_date = now() - interval '1 minute' where user_id = $1`, [ids.chi]);
  assert.ok((await rpc("service", "process_renewals")).defaulted >= 1);
  assert.equal((await rpc("service", "process_renewals")).defaulted, 0);
  assert.equal((await rpc("chi", "get_group", spotifyGroup)).paymentStatus, "defaulted");
  assert.equal((await rpc("chi", "get_group", spotifyGroup)).accessLink, null);
  await fund("chi", 300000, "ps_7");
  await rpc("service", "process_renewals");
  assert.equal((await rpc("chi", "get_group", spotifyGroup)).paymentStatus, "paid");
  assert.equal((await rpc("chi", "get_group", spotifyGroup)).accessLink, "https://x.test/join");
});
await test("the email queue hands out each message once and records the result", async () => {
  const batch = await q("service", `select * from public.claim_outbox($1)`, [2]);
  assert.equal(batch.length, 2);
  await rpc("service", "mark_outbox", batch[0].id, null);
  await rpc("service", "mark_outbox", batch[1].id, "boom");
  const [a, b] = await root(`select sent_at, last_error from email_outbox where id in ($1, $2) order by id`, [batch[0].id, batch[1].id]);
  assert.ok(a.sent_at); assert.equal(b.last_error, "boom");
});

console.log("\nAirtime and data purchases");
await test("a purchase reserves money, a failure refunds it once, and a repeat id is refused", async () => {
  const start = await balance("dayo");
  await rpc("service", "reserve_purchase", ids.dayo, 10000, 0, "airtime", "MTN airtime 0801", "req_1");
  assert.equal(await balance("dayo"), start - 10000);
  assert.equal((await rpc("service", "finalize_purchase", "req_1", false)).status, "failed");
  assert.equal(await balance("dayo"), start);
  assert.equal((await rpc("service", "finalize_purchase", "req_1", false)).status, "already_settled");
  assert.equal(await balance("dayo"), start);
  await fails(rpc("service", "reserve_purchase", ids.dayo, 10000, 0, "airtime", "again", "req_1"), /already been processed/, "PT409");
});
await test("a successful purchase keeps the debit and records the service fee", async () => {
  const start = await balance("dayo");
  await rpc("service", "reserve_purchase", ids.dayo, 20000, 600, "data", "MTN data", "req_2");
  assert.equal((await rpc("service", "finalize_purchase", "req_2", true)).status, "success");
  assert.equal(await balance("dayo"), start - 20600);
  await fails(rpc("service", "reserve_purchase", ids.femi, 99999999, 0, "airtime", "x", "req_3"), /Insufficient wallet balance/);
});
await test("a stuck purchase can be resolved by an admin", async () => {
  await rpc("service", "reserve_purchase", ids.dayo, 5000, 0, "airtime", "stuck", "req_4");
  assert.equal((await rpc("ada", "admin_stats")).pendingPurchases, 1);
  await rpc("ada", "admin_resolve_purchase", "req_4", false);
  assert.equal((await rpc("ada", "admin_stats")).pendingPurchases, 0);
});

console.log("\nManager verification");
await test("verification can be required, submitted, reviewed and then allows starting a group", async () => {
  await rpc("olu", "owner_update_setting", "require_manager_verification", 1);
  await fund("femi", 300000, "ps_8");
  await fails(rpc("femi", "create_group", spotify), /must be verified/, "PT403");
  await fails(rpc("femi", "submit_verification", `${ids.dayo}/id.jpg`), /your own folder/);
  await rpc("femi", "submit_verification", `${ids.femi}/id.jpg`);
  await fails(rpc("femi", "submit_verification", `${ids.femi}/id2.jpg`), /already have a verification/, "PT409");
  assert.equal((await rpc("femi", "my_verification")).status, "pending");
  const v = (await rpc("ada", "admin_list_verifications")).verifications[0];
  await rpc("ada", "admin_review_verification", v.id, true, null);
  await fails(rpc("ada", "admin_review_verification", v.id, true, null), /already reviewed/, "PT409");
  const g = await rpc("femi", "create_group", spotify);
  assert.ok(g.id);
  await rpc("olu", "owner_update_setting", "require_manager_verification", 0);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
