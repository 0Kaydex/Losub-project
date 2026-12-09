// Called by the wallet page after the Paystack popup succeeds. Credits the wallet once per payment.
import { adminClient, authenticate, json, preflight } from "../_shared/http.ts";
import { verifyTransaction } from "../_shared/paystack.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight(req);
  if (req.method !== "POST") return json(req, { error: "Method not allowed." }, 405);

  const admin = adminClient();
  const caller = await authenticate(req, admin);
  if (caller instanceof Response) return caller;

  const { reference } = await req.json().catch(() => ({}));
  if (typeof reference !== "string" || !/^[\w.=-]{4,100}$/.test(reference)) {
    return json(req, { error: "Missing Paystack transaction reference." }, 400);
  }

  const payment = await verifyTransaction(reference);
  if (!payment) return json(req, { error: "Paystack payment could not be verified." }, 400);
  if (payment.email !== caller.email.toLowerCase()) {
    return json(req, { error: "This payment doesn't match your account." }, 403);
  }

  const { data, error } = await admin.rpc("fund_wallet", {
    p_email: caller.email,
    p_reference: reference,
    p_amount_kobo: payment.amountKobo,
  });
  if (error) return json(req, { error: error.message }, 400);
  return json(req, { message: data.processed ? "Wallet funded." : "Already processed.", balance: data.balance });
});
