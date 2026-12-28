// Airtime and data purchases through Gsubz.
//   GET  /gsubz/data-plans?network=mtn   list data plans with prices
//   POST /gsubz/airtime                  { network, phone, amount }
//   POST /gsubz/data                     { network, phone, variation_code, serviceID }
// The money is reserved in the wallet BEFORE the provider is called, and refunded if the provider fails.
// If we cannot tell whether the provider delivered (timeout, bad reply), the purchase stays "pending"
// for an admin to resolve, so a customer is never charged for nothing or given airtime for free.
import { adminClient, authenticate, json, preflight } from "../_shared/http.ts";

const BASE = Deno.env.get("GSUBZ_BASE_URL") ?? "https://gsubz.com/api";
const TEST_MODE = Deno.env.get("GSUBZ_TEST_MODE") === "true";
const TIMEOUT_MS = Number(Deno.env.get("GSUBZ_TIMEOUT_MS") ?? 15000);
const MAX_AIRTIME_NAIRA = 100_000;
// Gsubz sits behind a firewall that blocks default server user agents.
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const env = (name: string, fallback: string) => Deno.env.get(name) ?? fallback;
const DATA_SERVICES: Record<string, string[]> = {
  mtn: [env("GSUBZ_MTN_DATA_SERVICE_ID", "mtn_sme"), env("GSUBZ_MTN_GIFTING_SERVICE_ID", "mtn_gifting"), env("GSUBZ_MTN_AWOOF_SERVICE_ID", "mtn_awoof")],
  airtel: [env("GSUBZ_AIRTEL_DATA_SERVICE_ID", "airtel_sme"), env("GSUBZ_AIRTEL_GIFTING_SERVICE_ID", "airtel_gifting")],
  glo: [env("GSUBZ_GLO_DATA_SERVICE_ID", "glo_data"), env("GSUBZ_GLO_SME_SERVICE_ID", "glo_sme")],
  "9mobile": [env("GSUBZ_9MOBILE_DATA_SERVICE_ID", "etisalat_data")],
};

class Timeout extends Error {}

async function providerFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw new Timeout("Gsubz request timed out.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const apiKey = () => Deno.env.get("GSUBZ_API_KEY")?.trim() ?? "";

const payHeaders = () => ({
  "Content-Type": "application/x-www-form-urlencoded",
  Authorization: `Bearer ${apiKey()}`,
  "User-Agent": USER_AGENT,
});

function providerSucceeded(d: any): boolean {
  const top = String(d?.code ?? "").trim();
  const topStatus = String(d?.status ?? "").trim().toUpperCase();
  const inner = String(d?.content?.code ?? "").trim();
  const innerStatus = String(d?.content?.status ?? "").trim().toUpperCase();
  return top === "200" || topStatus === "TRANSACTION_SUCCESSFUL" || inner === "000" || inner === "200" || innerStatus === "TRANSACTION_SUCCESSFUL";
}

function planPrice(p: any): number | null {
  for (const raw of [p?.price, p?.amount, p?.cost, p?.sellingPrice, p?.selling_price, p?.variation_amount, p?.plan_amount]) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

async function fetchPlans(serviceID: string): Promise<any[] | null> {
  try {
    const res = await providerFetch(`${BASE}/plans/?service=${encodeURIComponent(serviceID)}`, { headers: { "User-Agent": USER_AGENT } });
    const data = await res.json();
    return res.ok && Array.isArray(data?.plans) ? data.plans : null;
  } catch {
    return null;
  }
}

const sizeInKb = (name: string): number | null => {
  const m = String(name).match(/([\d.]+)\s*(KB|MB|GB|TB)/i);
  return m ? Number(m[1]) * ({ KB: 1, MB: 1024, GB: 1024 ** 2, TB: 1024 ** 3 } as Record<string, number>)[m[2].toUpperCase()] : null;
};

async function listDataPlans(req: Request, network: string): Promise<Response> {
  const services = DATA_SERVICES[network];
  if (!services) return json(req, { error: "Unknown network." }, 400);

  const results = await Promise.all(services.map(async (serviceID) => ({ serviceID, plans: (await fetchPlans(serviceID)) ?? [] })));
  const seen = new Set<string>();
  const plans: any[] = [];
  for (const { serviceID, plans: list } of results) {
    for (const p of list) {
      const price = planPrice(p);
      const key = `${serviceID}:${p?.value}`;
      if (!p || p.value === undefined || price === null || seen.has(key)) continue;
      seen.add(key);
      plans.push({ code: String(p.value), name: p.displayName || p.name || String(p.value), providerPrice: price, price, serviceID });
    }
  }
  if (!plans.length) return json(req, { error: "Couldn't load data plans right now." }, 502);
  plans.sort((a, b) => {
    const x = sizeInKb(a.name), y = sizeInKb(b.name);
    return x !== null && y !== null ? x - y : String(a.name).localeCompare(String(b.name));
  });
  return json(req, { network, plans });
}

interface Purchase {
  userId: string;
  isData: boolean;
  serviceID: string;
  costNaira: number;
  phone: string;
  description: string;
  extra: Record<string, string>;
  requestId: string;
}

async function purchase(req: Request, admin: ReturnType<typeof adminClient>, p: Purchase): Promise<Response> {
  const costKobo = Math.round(p.costNaira * 100);
  const type = p.isData ? "data" : "airtime";

  const reserved = await admin.rpc("reserve_purchase", {
    p_user: p.userId, p_cost_kobo: costKobo, p_fee_kobo: 0, p_type: type, p_description: p.description, p_request_id: p.requestId,
  });
  if (reserved.error) return json(req, { error: reserved.error.message }, reserved.error.code === "PT409" ? 409 : 400);

  const settle = async (ok: boolean) => (await admin.rpc("finalize_purchase", { p_request_id: p.requestId, p_success: ok })).data;
  const holding = () => json(req, {
    error: `We couldn't confirm this ${type} purchase yet. Your money is held while our team checks it, and it will be completed or refunded. Reference: ${p.requestId}`,
    reference: p.requestId, pending: true,
  }, 202);

  let reply: any;
  try {
    const res = await providerFetch(`${BASE}${TEST_MODE ? "/testpay/" : "/pay/"}`, {
      method: "POST",
      headers: payHeaders(),
      body: new URLSearchParams({
        api: apiKey(),
        serviceID: p.serviceID,
        amount: p.isData ? "" : String(p.costNaira),
        phone: p.phone,
        requestID: p.requestId,
        ...p.extra,
      }),
    });
    reply = await res.json().catch(() => null);
  } catch {
    return holding(); // timeout or network error: we cannot know whether it was delivered
  }
  if (reply === null) return holding(); // not a readable answer from the provider

  if (providerSucceeded(reply)) {
    const done = await settle(true);
    return json(req, { message: "Purchase successful.", balance: done?.balance, reference: p.requestId });
  }
  await settle(false);
  return json(req, { error: reply?.content?.description || reply?.description || "Purchase failed. Your wallet was not charged." }, 400);
}

const validPhone = (phone: string) => /^0\d{10}$/.test(phone);
const newRequestId = (body: any) =>
  typeof body?.request_id === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(body.request_id) ? body.request_id : crypto.randomUUID();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight(req);

  const admin = adminClient();
  const caller = await authenticate(req, admin);
  if (caller instanceof Response) return caller;

  const url = new URL(req.url);
  const action = url.pathname.split("/").filter(Boolean).pop();

  if (req.method === "GET" && action === "data-plans") {
    return listDataPlans(req, String(url.searchParams.get("network") ?? "").toLowerCase());
  }
  if (req.method !== "POST") return json(req, { error: "Not found." }, 404);

  const body = await req.json().catch(() => ({}));
  const network = String(body.network ?? "").toLowerCase();
  const phone = String(body.phone ?? "").trim();
  if (!DATA_SERVICES[network]) return json(req, { error: "Unknown network." }, 400);
  if (!validPhone(phone)) return json(req, { error: "Enter a valid Nigerian phone number." }, 400);

  if (action === "airtime") {
    const amount = Number(body.amount);
    const minNaira = 50;
    if (!Number.isInteger(amount) || amount < minNaira || amount > MAX_AIRTIME_NAIRA) {
      return json(req, { error: `Enter an amount between ₦${minNaira} and ₦${MAX_AIRTIME_NAIRA.toLocaleString("en-NG")}.` }, 400);
    }
    return purchase(req, admin, {
      userId: caller.id, isData: false, serviceID: network, costNaira: amount, phone,
      description: `${network.toUpperCase()} airtime - ${phone}`, extra: {}, requestId: newRequestId(body),
    });
  }

  if (action === "data") {
    const serviceID = String(body.serviceID ?? "");
    const code = String(body.variation_code ?? "");
    if (!code || !DATA_SERVICES[network].includes(serviceID)) return json(req, { error: "Invalid data service for this network." }, 400);

    // The price always comes from the provider, never from the browser.
    const plans = await fetchPlans(serviceID);
    if (!plans) return json(req, { error: "Couldn't verify the data plan price. Try again." }, 502);
    const match = plans.find((p) => String(p.value) === code);
    const price = match ? planPrice(match) : null;
    if (!match) return json(req, { error: "That data plan is no longer available." }, 400);
    if (price === null) return json(req, { error: "Invalid provider price for this data plan." }, 400);

    return purchase(req, admin, {
      userId: caller.id, isData: true, serviceID, costNaira: price, phone,
      description: `${network.toUpperCase()} data - ${phone}`, extra: { plan: code }, requestId: newRequestId(body),
    });
  }
  return json(req, { error: "Not found." }, 404);
});
