// Runs the real Edge Function code (payments, airtime and data, emails) against the real SQL.
// The Supabase client is replaced by a thin wrapper around the test database, and Paystack, Flutterwave, Gsubz and
// Resend are faked, so nothing leaves your computer. Run:  npm install && npm test
import { build } from "esbuild";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";
import { createDb } from "./bootstrap.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "supabase", "functions");
const db = await createDb();

/* ---------- A fake Supabase client that talks to the test database ---------- */
globalThis.__createClient = () => ({
  auth: {
    getUser: async (token) => {
      const { rows } = await db.query(`select id from auth.users where id::text = $1`, [token]);
      return rows[0] ? { data: { user: { id: rows[0].id } }, error: null } : { data: { user: null }, error: { message: "bad token" } };
    },
  },
  from: (table) => ({
    select: () => ({
      eq: (col, val) => ({ single: async () => ({ data: (await db.query(`select * from public.${table} where ${col} = $1`, [val])).rows[0] ?? null }) }),
    }),
  }),
  rpc: async (name, args = {}) => {
    const keys = Object.keys(args);
    const call = `public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`;
    await db.exec("set role service_role");
    try {
      const sql = name === "claim_outbox" ? `select * from ${call}` : `select ${call} as r`;
      const { rows } = await db.query(sql, keys.map((k) => args[k]));
      return { data: name === "claim_outbox" ? rows : rows[0].r, error: null };
    } catch (e) {
      return { data: null, error: { message: e.message, code: e.code } };
    } finally {
      await db.exec("reset role");
    }
  },
});

/* ---------- Fake outside world ---------- */
const ENV = {
  PAYSTACK_SECRET_KEY: "sk_test_x",
  FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-x",
  FLUTTERWAVE_SECRET_HASH: "flw-secret-hash",
  FLUTTERWAVE_REDIRECT_URL: "https://losub.test/wallet",
  GSUBZ_API_KEY: "gk",
  ALLOWED_ORIGINS: "http://localhost:5500",
  CRON_SECRET: "s3cret",
  RESEND_API_KEY: "rk",
  MAIL_FROM: "Losub <hi@t.test>",
};
const world = {
  paystack: {},
  paystackInits: [],
  flutterwaveTransactions: {},
  flutterwaveCheckouts: [],
  gsubzPay: "success",
  gsubzPlans: {},
  resendOk: true,
  sentMail: [],
  payCalls: 0,
};
const reply = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url === "https://api.paystack.co/transaction/initialize") {
    const payload = JSON.parse(init.body);
    world.paystackInits.push(payload);
    return reply({
      status: true,
      data: {
        authorization_url: `https://checkout.paystack.com/test_${payload.reference}`,
        access_code: `ac_${payload.reference}`,
        reference: payload.reference,
      },
    });
  }
  if (url === "https://api.flutterwave.com/v3/payments") {
    const checkout = JSON.parse(init.body);
    world.flutterwaveCheckouts.push(checkout);
    return reply({ status: "success", data: { link: `https://checkout-v2.dev-flutterwave.com/v3/hosted/pay/${checkout.tx_ref}` } });
  }
  if (url.startsWith("https://api.flutterwave.com/v3/transactions/") && url.endsWith("/verify")) {
    const transactionId = decodeURIComponent(url.split("/").at(-2));
    const transaction = world.flutterwaveTransactions[transactionId];
    return transaction
      ? reply({ status: "success", data: { id: transactionId, status: "successful", currency: "NGN", ...transaction } })
      : reply({ status: "error", message: "not found" }, 404);
  }
  if (url.startsWith("https://api.paystack.co/transaction/verify/")) {
    const ref = decodeURIComponent(url.split("/").pop());
    const p = world.paystack[ref];
    return p ? reply({ status: true, data: { status: "success", currency: "NGN", ...p } }) : reply({ status: false, message: "not found" }, 404);
  }
  if (url.includes("/plans/?service=")) {
    const plans = world.gsubzPlans[new URL(url).searchParams.get("service")];
    return plans ? reply({ plans }) : reply({ plans: [] }, 404);
  }
  if (url.endsWith("/pay/")) {
    world.payCalls++;
    if (world.gsubzPay === "timeout") throw Object.assign(new Error("aborted"), { name: "AbortError" });
    if (world.gsubzPay === "html") return reply("<html>Bad gateway</html>", 502);
    if (world.gsubzPay === "fail") return reply({ code: "400", content: { description: "Insufficient provider balance" } });
    return reply({ code: "200", status: "TRANSACTION_SUCCESSFUL" });
  }
  if (url === "https://api.resend.com/emails") {
    const body = JSON.parse(init.body);
    if (!world.resendOk) return reply("nope", 500);
    world.sentMail.push(body);
    return reply({ id: "m1" });
  }
  throw new Error(`unexpected fetch: ${url}`);
};

/* ---------- Load each function's real code ---------- */
const stubEsm = { name: "stub-esm", setup(b) {
  b.onResolve({ filter: /^https:\/\/esm\.sh\// }, () => ({ path: "supabase", namespace: "stub" }));
  b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const createClient = (...a) => globalThis.__createClient(...a);", loader: "js" }));
} };
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (handler) => { globalThis.__handler = handler; } };

async function load(name) {
  const out = await build({ entryPoints: [join(root, name, "index.ts")], bundle: true, format: "esm", platform: "neutral", write: false, plugins: [stubEsm], logLevel: "silent" });
  await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
  return globalThis.__handler;
}
const fn = {
  paymentCreate: await load("payment-create"),
  paymentSettings: await load("payment-settings"),
  verify: await load("paystack-verify"),
  webhook: await load("paystack-webhook"),
  flutterwaveCreate: await load("flutterwave-create-payment"),
  flutterwaveVerify: await load("flutterwave-verify"),
  flutterwaveWebhook: await load("flutterwave-webhook"),
  gsubz: await load("gsubz"),
  emails: await load("send-emails"),
};

/* ---------- Helpers ---------- */
const ids = {};
["ada", "bola", "chi", "dayo"].forEach((p, i) => (ids[p] = `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`));
for (const p of Object.keys(ids)) await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [ids[p], `${p}@t.test`, JSON.stringify({ full_name: p })]);
await db.query(`update profiles set role = 'admin' where id = $1`, [ids.ada]);

const call = async (handler, path, { user, method = "POST", body, headers = {}, raw } = {}) => {
  const res = await handler(new Request(`http://fn.test${path}`, {
    method, body: raw ?? (body ? JSON.stringify(body) : undefined),
    headers: { "content-type": "application/json", ...(user ? { authorization: `Bearer ${ids[user] ?? user}` } : {}), ...headers },
  }));
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
};
const balance = async (u) => Number((await db.query(`select balance_kobo from wallets where user_id = $1`, [ids[u]])).rows[0].balance_kobo);
const txs = async (u) => (await db.query(`select type, amount_kobo, status, reference from wallet_transactions where user_id = $1 order by id`, [ids[u]])).rows.map((r) => [r.type, Number(r.amount_kobo), r.status]);
const sign = (body) => createHmac("sha512", ENV.PAYSTACK_SECRET_KEY).update(body).digest("hex");
const charge = (reference, amount, email) => JSON.stringify({ event: "charge.success", data: { reference, amount, customer: { email } } });
const pay = (reference, amount, email, paid_at = "2020-01-01T00:00:00.000Z") => (world.paystack[reference] = { amount, customer: { email }, paid_at });

let passed = 0, failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n         ${String(e.message).split("\n")[0]}`); }
}

console.log("\nPayment settings & provider switching");
await test("defaults to paystack and never exposes secret keys", async () => {
  const res = await call(fn.paymentSettings, "/", { user: "ada", method: "GET" });
  assert.equal(res.status, 200);
  assert.equal(res.data.active_provider, "paystack");
  assert.equal(res.data.providers.paystack.configured, true);
  assert.equal(res.data.providers.flutterwave.configured, true);
  const raw = JSON.stringify(res.data);
  assert.equal(raw.includes(ENV.PAYSTACK_SECRET_KEY), false);
  assert.equal(raw.includes(ENV.FLUTTERWAVE_SECRET_KEY), false);
  assert.equal(raw.includes(ENV.FLUTTERWAVE_SECRET_HASH), false);
});
await test("blocks normal users from reading or switching payment settings", async () => {
  assert.equal((await call(fn.paymentSettings, "/", { user: "bola", method: "GET" })).status, 403);
  assert.equal((await call(fn.paymentSettings, "/", { user: "bola", method: "POST", body: { provider: "flutterwave" } })).status, 403);
  assert.equal((await call(fn.paymentSettings, "/", { method: "GET" })).status, 401);
});
await test("rejects client requests trying to choose a payment provider", async () => {
  assert.equal((await call(fn.paymentCreate, "/", { user: "bola", body: { amount: 5000, provider: "flutterwave" } })).status, 403);
  assert.equal((await call(fn.paymentCreate, "/", { user: "bola", body: { amount: 5000, gateway: "paystack" } })).status, 403);
  assert.equal((await call(fn.flutterwaveCreate, "/", { user: "ada", body: { amount: 5000 } })).status, 409);
});

let paystackIntentRef;
await test("initializes Paystack checkout server-side with user-bound intent", async () => {
  const res = await call(fn.paymentCreate, "/", { user: "bola", body: { amount: 5000 } });
  assert.equal(res.status, 200);
  assert.equal(res.data.mode, "popup");
  assert.match(res.data.reference, /^losub_ps_[0-9a-f-]{36}$/);
  assert.equal(res.data.access_code, `ac_${res.data.reference}`);
  paystackIntentRef = res.data.reference;
  const intent = await db.query(`select user_id, amount_kobo from paystack_payment_intents where reference = $1`, [paystackIntentRef]);
  assert.equal(intent.rows[0].user_id, ids.bola);
  assert.equal(Number(intent.rows[0].amount_kobo), 500000);
});

console.log("\nPaystack verify (wallet page)");
await test("rejects a caller who is not logged in or has a bad token", async () => {
  assert.equal((await call(fn.verify, "/", { body: { reference: "ref_a1" } })).status, 401);
  assert.equal((await call(fn.verify, "/", { user: "not-a-user", body: { reference: "ref_a1" } })).status, 401);
});
await test("credits a verified intent payment once using the raw reference format", async () => {
  pay(paystackIntentRef, 500000, "bola@t.test", new Date().toISOString());
  const first = await call(fn.verify, "/", { user: "bola", body: { reference: paystackIntentRef } });
  assert.equal(first.status, 200);
  assert.equal(first.data.message, "Wallet funded.");
  assert.equal(first.data.balance, 4950);
  const tx = await db.query(`select reference from wallet_transactions where user_id = $1 and type = 'fund'`, [ids.bola]);
  assert.equal(tx.rows[0].reference, paystackIntentRef);
  const again = await call(fn.verify, "/", { user: "bola", body: { reference: paystackIntentRef } });
  assert.equal(again.data.message, "Already processed.");
  assert.equal(await balance("bola"), 495000);
});
await test("rejects underpaid intent payment and wrong-user intent payment", async () => {
  const init2 = await call(fn.paymentCreate, "/", { user: "bola", body: { amount: 5000 } });
  const ref2 = init2.data.reference;
  pay(ref2, 100000, "bola@t.test", new Date().toISOString());
  assert.equal((await call(fn.verify, "/", { user: "bola", body: { reference: ref2 } })).status, 400);
  assert.equal((await call(fn.verify, "/", { user: "chi", body: { reference: ref2 } })).status, 403);
  assert.equal(await balance("bola"), 495000);
});
await test("allows legacy Paystack reference paid before cutover once (same raw ref), blocks post-cutover unmatched ref", async () => {
  const legacyRef = "losub_paystack_old_1700000000";
  pay(legacyRef, 200000, "bola@t.test", "2025-01-01T00:00:00.000Z");
  const first = await call(fn.verify, "/", { user: "bola", body: { reference: legacyRef } });
  assert.equal(first.status, 200);
  assert.equal(first.data.message, "Wallet funded.");
  const second = await call(fn.verify, "/", { user: "bola", body: { reference: legacyRef } });
  assert.equal(second.data.message, "Already processed.");
  // Post-cutover reference with no matching intent MUST be rejected
  const futureRef = "losub_paystack_fake_new";
  pay(futureRef, 200000, "bola@t.test", "2099-01-01T00:00:00.000Z");
  assert.equal((await call(fn.verify, "/", { user: "bola", body: { reference: futureRef } })).status, 404);
  assert.equal(await balance("bola"), 690000);
});
await test("refuses someone else's payment, unknown references and malformed input", async () => {
  pay("ref_chi", 500000, "chi@t.test");
  assert.equal((await call(fn.verify, "/", { user: "bola", body: { reference: "ref_chi" } })).status, 403);
  assert.equal(await balance("chi"), 0);
  assert.equal((await call(fn.verify, "/", { user: "bola", body: { reference: "ref_missing" } })).status, 400);
  assert.equal((await call(fn.verify, "/", { user: "bola", body: { reference: "../../etc" } })).status, 400);
  assert.equal((await call(fn.verify, "/", { user: "bola", body: {} })).status, 400);
});
await test("blocks suspended users and answers browser preflight only for allowed sites", async () => {
  await db.query(`update profiles set suspended = true where id = $1`, [ids.dayo]);
  assert.equal((await call(fn.verify, "/", { user: "dayo", body: { reference: "ref_zz9" } })).status, 403);
  await db.query(`update profiles set suspended = false where id = $1`, [ids.dayo]);
  const ok = await call(fn.verify, "/", { method: "OPTIONS", headers: { origin: "http://localhost:5500" } });
  assert.equal(ok.headers.get("access-control-allow-origin"), "http://localhost:5500");
  const evil = await call(fn.verify, "/", { method: "OPTIONS", headers: { origin: "https://evil.test" } });
  assert.notEqual(evil.headers.get("access-control-allow-origin"), "https://evil.test");
});

console.log("\nPaystack webhook");
await test("rejects missing or wrong signatures", async () => {
  const body = charge("ref_w0", 500000, "chi@t.test"); pay("ref_w0", 500000, "chi@t.test");
  assert.equal((await call(fn.webhook, "/", { raw: body })).status, 401);
  assert.equal((await call(fn.webhook, "/", { raw: body, headers: { "x-paystack-signature": "deadbeef" } })).status, 401);
  assert.equal(await balance("chi"), 0);
});
await test("credits a signed charge.success exactly once, even if delivered twice", async () => {
  const body = charge("ref_w1", 300000, "chi@t.test"); pay("ref_w1", 300000, "chi@t.test");
  for (let i = 0; i < 2; i++) assert.equal((await call(fn.webhook, "/", { raw: body, headers: { "x-paystack-signature": sign(body) } })).status, 200);
  assert.equal(await balance("chi"), 295000);
});
await test("ignores unmatched post-cutover webhook payments", async () => {
  const ref = "ref_no_intent_new";
  const body = charge(ref, 400000, "chi@t.test");
  pay(ref, 400000, "chi@t.test", "2099-01-01T00:00:00.000Z");
  assert.equal((await call(fn.webhook, "/", { raw: body, headers: { "x-paystack-signature": sign(body) } })).status, 200);
  assert.equal(await balance("chi"), 295000);
});
await test("never credits what Paystack does not confirm, other events, unknown emails, or tiny amounts", async () => {
  const sig = (b) => ({ "x-paystack-signature": sign(b) });
  const unconfirmed = charge("ref_fake", 900000, "chi@t.test");           // body says paid, Paystack has no record
  assert.equal((await call(fn.webhook, "/", { raw: unconfirmed, headers: sig(unconfirmed) })).status, 200);
  const other = JSON.stringify({ event: "transfer.success", data: { reference: "ref_t" } });
  assert.equal((await call(fn.webhook, "/", { raw: other, headers: sig(other) })).status, 200);
  const stranger = charge("ref_x", 500000, "nobody@t.test"); pay("ref_x", 500000, "nobody@t.test");
  assert.equal((await call(fn.webhook, "/", { raw: stranger, headers: sig(stranger) })).status, 200);
  const tiny = charge("ref_s", 5000, "chi@t.test"); pay("ref_s", 5000, "chi@t.test");
  assert.equal((await call(fn.webhook, "/", { raw: tiny, headers: sig(tiny) })).status, 200);
  assert.equal(await balance("chi"), 295000);
});

await test("admin switches to Flutterwave, logs audit entry, and inactive Paystack webhook still credits valid intent", async () => {
  const psInit = await call(fn.paymentCreate, "/", { user: "chi", body: { amount: 2000 } });
  const psRef = psInit.data.reference;

  const switched = await call(fn.paymentSettings, "/", { user: "ada", method: "POST", body: { provider: "flutterwave" } });
  assert.equal(switched.status, 200);
  assert.equal(switched.data.active_provider, "flutterwave");
  const audit = await db.query(`select actor_id, action, details from audit_log where action = 'payment_provider.switch' order by id desc limit 1`);
  assert.equal(audit.rows[0].actor_id, ids.ada);
  assert.match(audit.rows[0].details, /paystack.*flutterwave/i);

  // Paystack is now INACTIVE, yet its webhook MUST still credit the earlier valid intent
  pay(psRef, 200000, "chi@t.test", new Date().toISOString());
  const whBody = charge(psRef, 200000, "chi@t.test");
  assert.equal((await call(fn.webhook, "/", { raw: whBody, headers: { "x-paystack-signature": sign(whBody) } })).status, 200);
  assert.equal(await balance("chi"), 295000 + 195000);
});

await test("pauses and resumes wallet funding with audit log; blocks new payments while keeping verify & webhooks working", async () => {
  // Normal user cannot pause
  assert.equal((await call(fn.paymentSettings, "/", { user: "bola", method: "POST", body: { funding_paused: true } })).status, 403);

  // Prepare an intent before pausing
  const preInit = await call(fn.paymentCreate, "/", { user: "chi", body: { amount: 1500 } });
  const preRef = preInit.data.reference;

  // Admin pauses funding
  const paused = await call(fn.paymentSettings, "/", { user: "ada", method: "POST", body: { funding_paused: true } });
  assert.equal(paused.status, 200);
  assert.equal(paused.data.funding_paused, true);

  // New checkouts are blocked on BOTH endpoints
  assert.equal((await call(fn.paymentCreate, "/", { user: "bola", body: { amount: 5000 } })).status, 503);
  assert.equal((await call(fn.flutterwaveCreate, "/", { user: "bola", body: { amount: 5000 } })).status, 503);

  // Earlier intent verification STILL works while paused
  if (preRef) {
    pay(preRef, 150000, "chi@t.test", new Date().toISOString());
    const ver = await call(fn.verify, "/", { user: "chi", body: { reference: preRef } });
    assert.equal(ver.status, 200);
  }

  // Audit log records pause
  const pauseAudit = await db.query(`select actor_id, action from audit_log where action = 'payment_funding.pause' order by id desc limit 1`);
  assert.equal(pauseAudit.rows[0].actor_id, ids.ada);

  // Resume funding
  const resumed = await call(fn.paymentSettings, "/", { user: "ada", method: "POST", body: { funding_paused: false } });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.data.funding_paused, false);
  const resumeAudit = await db.query(`select actor_id, action from audit_log where action = 'payment_funding.resume' order by id desc limit 1`);
  assert.equal(resumeAudit.rows[0].actor_id, ids.ada);
});

console.log("\nFlutterwave checkout and verification");
await test("requires an authenticated user and a whole-naira amount", async () => {
  assert.equal((await call(fn.flutterwaveCreate, "/", { body: { amount: 5000 } })).status, 401);
  assert.equal((await call(fn.flutterwaveCreate, "/", { user: "ada", body: { amount: 50.5 } })).status, 400);
  assert.equal((await call(fn.flutterwaveCreate, "/", { user: "ada", body: { amount: "5000" } })).status, 400);
});

let flutterwaveTxRef;
await test("creates a server-side NGN checkout and stores its user-bound amount", async () => {
  const result = await call(fn.flutterwaveCreate, "/", { user: "ada", body: { amount: 5000 } });
  assert.equal(result.status, 200);
  assert.match(result.data.link, /^https:\/\/checkout-v2\.dev-flutterwave\.com\//);
  flutterwaveTxRef = result.data.tx_ref;
  assert.match(flutterwaveTxRef, /^losub_flw_[0-9a-f-]{36}$/);
  const checkout = world.flutterwaveCheckouts.at(-1);
  assert.equal(checkout.amount, 5000);
  assert.equal(checkout.currency, "NGN");
  assert.equal(checkout.customer.email, "ada@t.test");
  assert.equal(checkout.redirect_url, ENV.FLUTTERWAVE_REDIRECT_URL);
  const intent = await db.query(`select user_id, amount_kobo from flutterwave_payment_intents where tx_ref = $1`, [flutterwaveTxRef]);
  assert.equal(intent.rows[0].user_id, ids.ada);
  assert.equal(Number(intent.rows[0].amount_kobo), 500000);
});

await test("verifies and credits only the matching successful payment, once", async () => {
  world.flutterwaveTransactions["5001001"] = {
    tx_ref: flutterwaveTxRef,
    amount: 5000,
    customer: { email: "ada@t.test" },
  };
  const body = { transaction_id: 5001001, tx_ref: flutterwaveTxRef };
  const first = await call(fn.flutterwaveVerify, "/", { user: "ada", body });
  assert.equal(first.status, 200);
  assert.equal(first.data.message, "Wallet funded.");
  assert.equal(first.data.balance, 4950);
  const again = await call(fn.flutterwaveVerify, "/", { user: "ada", body });
  assert.equal(again.data.message, "Already processed.");
  assert.equal(await balance("ada"), 495000);
});

await test("binds payment to the intent owner and rejects wrong references and underpayment", async () => {
  assert.equal((await call(fn.flutterwaveVerify, "/", {
    user: "bola",
    body: { transaction_id: 5001001, tx_ref: flutterwaveTxRef },
  })).status, 403);

  world.flutterwaveTransactions["5001002"] = {
    tx_ref: flutterwaveTxRef,
    amount: 5000,
    customer: { email: "bola@t.test" },
  };
  assert.equal((await call(fn.flutterwaveVerify, "/", {
    user: "ada",
    body: { transaction_id: 5001002, tx_ref: flutterwaveTxRef },
  })).status, 200);
  assert.equal(await balance("ada"), 990000);

  world.flutterwaveTransactions["5001003"] = {
    tx_ref: flutterwaveTxRef,
    amount: 4999.99,
    customer: { email: "ada@t.test" },
  };
  assert.equal((await call(fn.flutterwaveVerify, "/", {
    user: "ada",
    body: { transaction_id: 5001003, tx_ref: flutterwaveTxRef },
  })).status, 400);
  assert.equal(await balance("ada"), 990000);
});

console.log("\nFlutterwave webhook");
await test("requires the configured secret hash and does not credit failed events", async () => {
  const failed = JSON.stringify({ event: "charge.completed", data: { id: 5001004, tx_ref: flutterwaveTxRef, status: "failed" } });
  assert.equal((await call(fn.flutterwaveWebhook, "/", { raw: failed })).status, 401);
  assert.equal((await call(fn.flutterwaveWebhook, "/", {
    raw: failed,
    headers: { "verif-hash": ENV.FLUTTERWAVE_SECRET_HASH },
  })).status, 200);
  assert.equal(await balance("ada"), 990000);
});

await test("verifies successful webhook transactions and safely ignores duplicate delivery", async () => {
  const event = JSON.stringify({
    event: "charge.completed",
    data: { id: 5001001, tx_ref: flutterwaveTxRef, status: "successful" },
  });
  const options = { raw: event, headers: { "verif-hash": ENV.FLUTTERWAVE_SECRET_HASH } };
  assert.equal((await call(fn.flutterwaveWebhook, "/", options)).status, 200);
  assert.equal((await call(fn.flutterwaveWebhook, "/", options)).status, 200);
  assert.equal(await balance("ada"), 990000);
});

console.log("\nAirtime and data (Gsubz)");
await db.query(`update wallets set balance_kobo = 1000000 where user_id = $1`, [ids.dayo]);
world.gsubzPlans = {
  mtn_sme: [{ value: "500mb", displayName: "500MB - 30 days", price: 150 }, { value: "1gb", displayName: "1GB - 30 days", price: 280 }, { value: "bad", displayName: "No price" }],
  mtn_gifting: [{ value: "500mb", displayName: "500MB gift", price: 160 }],
};
const airtime = (user, body) => call(fn.gsubz, "/gsubz/airtime", { user, body });
await test("requires a logged-in user and valid input", async () => {
  assert.equal((await airtime(undefined, { network: "mtn", phone: "08012345678", amount: 100 })).status, 401);
  assert.equal((await airtime("dayo", { network: "mtn", phone: "123", amount: 100 })).status, 400);
  assert.equal((await airtime("dayo", { network: "vodafone", phone: "08012345678", amount: 100 })).status, 400);
  assert.equal((await airtime("dayo", { network: "mtn", phone: "08012345678", amount: 10 })).status, 400);
  assert.equal((await airtime("dayo", { network: "mtn", phone: "08012345678", amount: 100.5 })).status, 400);
  assert.equal(world.payCalls, 0);
});
await test("a successful purchase takes the money once and is marked success", async () => {
  const before = await balance("dayo");
  const r = await airtime("dayo", { network: "mtn", phone: "08012345678", amount: 100, request_id: "req-ok-0001" });
  assert.equal(r.status, 200); assert.equal(r.data.balance, (before - 10000) / 100);
  assert.deepEqual((await txs("dayo")).at(-1), ["airtime", -10000, "success"]);
});
await test("the same request id cannot be used twice", async () => {
  const r = await airtime("dayo", { network: "mtn", phone: "08012345678", amount: 100, request_id: "req-ok-0001" });
  assert.equal(r.status, 409);
});
await test("a provider failure refunds the wallet automatically", async () => {
  world.gsubzPay = "fail";
  const before = await balance("dayo");
  const r = await airtime("dayo", { network: "glo", phone: "08012345678", amount: 200 });
  assert.equal(r.status, 400); assert.match(r.data.error, /Insufficient provider balance/);
  assert.equal(await balance("dayo"), before);
  const t = await txs("dayo");
  assert.deepEqual(t.slice(-2).map((x) => x[0] + ":" + x[2]), ["airtime:failed", "refund:success"]);
});
await test("a timeout or unreadable reply holds the money as pending for an admin, never refunds blindly", async () => {
  for (const mode of ["timeout", "html"]) {
    world.gsubzPay = mode;
    const before = await balance("dayo");
    const r = await airtime("dayo", { network: "mtn", phone: "08012345678", amount: 300, request_id: `req-${mode}-0001` });
    assert.equal(r.status, 202); assert.equal(r.data.pending, true);
    assert.equal(await balance("dayo"), before - 30000);
  }
  assert.equal((await db.query(`select count(*)::int as n from wallet_transactions where status = 'pending'`)).rows[0].n, 2);
});
await test("an admin can settle a held purchase either way", async () => {
  const before = await balance("dayo");
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [ids.ada]);
  await db.exec("set role authenticated");
  try {
    await db.query(`select public.admin_resolve_purchase('req-timeout-0001', false)`);
    await db.query(`select public.admin_resolve_purchase('req-html-0001', true)`);
  } finally { await db.exec("reset role"); }
  assert.equal(await balance("dayo"), before + 30000);   // one refunded, one confirmed as delivered
});
await test("not enough balance stops the purchase before the provider is called", async () => {
  world.gsubzPay = "success"; world.payCalls = 0;
  const r = await airtime("bola", { network: "mtn", phone: "08012345678", amount: 100000 });
  assert.equal(r.status, 400); assert.match(r.data.error, /Insufficient wallet balance/); assert.equal(world.payCalls, 0);
});
await test("data plans are listed with prices, sorted by size, hiding plans without a price", async () => {
  const r = await call(fn.gsubz, "/gsubz/data-plans?network=mtn", { user: "dayo", method: "GET" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.plans.map((p) => p.name), ["500MB - 30 days", "500MB gift", "1GB - 30 days"]);
  assert.equal((await call(fn.gsubz, "/gsubz/data-plans?network=nope", { user: "dayo", method: "GET" })).status, 400);
});
await test("a data purchase is charged at the provider's price, whatever the browser sends", async () => {
  const before = await balance("dayo");
  const r = await call(fn.gsubz, "/gsubz/data", { user: "dayo", body: { network: "mtn", phone: "08012345678", variation_code: "1gb", serviceID: "mtn_sme", amount: 1, price: 1 } });
  assert.equal(r.status, 200);
  assert.equal(await balance("dayo"), before - 28000);
  assert.equal((await call(fn.gsubz, "/gsubz/data", { user: "dayo", body: { network: "mtn", phone: "08012345678", variation_code: "zzz", serviceID: "mtn_sme" } })).status, 400);
  assert.equal((await call(fn.gsubz, "/gsubz/data", { user: "dayo", body: { network: "mtn", phone: "08012345678", variation_code: "1gb", serviceID: "glo_data" } })).status, 400);
});

console.log("\nEmail sender");
await test("only the scheduler (with the secret) can trigger it", async () => {
  assert.equal((await call(fn.emails, "/", { method: "POST" })).status, 401);
  assert.equal((await call(fn.emails, "/", { method: "POST", headers: { "x-cron-secret": "wrong" } })).status, 401);
});
await test("sends queued emails once, records failures, and retries only unsent ones", async () => {
  await db.query(`insert into email_outbox (to_email, subject, body, kind) values ('a@t.test','Hi A','Pay <soon> & save','renewal_reminder'), ('b@t.test','Hi B','Second','general')`);
  const run = await call(fn.emails, "/", { method: "POST", headers: { "x-cron-secret": ENV.CRON_SECRET } });
  assert.deepEqual(run.data, { claimed: 2, sent: 2 });
  assert.equal(world.sentMail[0].to[0], "a@t.test");
  assert.equal(world.sentMail[0].from, "Losub <hi@t.test>");
  assert.equal(world.sentMail[0].reply_to, "hello@losubapp.com");
  assert.match(world.sentMail[0].html, /https:\/\/www\.losubapp\.com\/images\/logo1\.png/);
  assert.match(world.sentMail[0].html, /alt="Losub"/);
  assert.match(world.sentMail[0].html, /Pay &lt;soon&gt; &amp; save/);          // user text is escaped in the HTML version
  assert.match(world.sentMail[0].html, /Open wallet/);                          // CTA button for renewal_reminder
  assert.match(world.sentMail[0].html, /hello@losubapp\.com/);
  assert.match(world.sentMail[0].html, /losubapp\.com/);
  assert.match(world.sentMail[0].text, /Pay <soon> & save/);                    // plain-text fallback intact
  assert.equal(world.sentMail[1].html.includes("Open wallet"), false);          // no button for general emails
  assert.deepEqual((await call(fn.emails, "/", { method: "POST", headers: { "x-cron-secret": ENV.CRON_SECRET } })).data, { claimed: 0, sent: 0 });
  world.resendOk = false;
  await db.query(`insert into email_outbox (to_email, subject, body) values ('c@t.test','Hi C','Third')`);
  assert.deepEqual((await call(fn.emails, "/", { method: "POST", headers: { "x-cron-secret": ENV.CRON_SECRET } })).data, { claimed: 1, sent: 0 });
  assert.match((await db.query(`select last_error from email_outbox where to_email = 'c@t.test'`)).rows[0].last_error, /Resend 500/);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
