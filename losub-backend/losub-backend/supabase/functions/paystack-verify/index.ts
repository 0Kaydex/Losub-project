// Called by the wallet page after Paystack InlineJS v2 checkout succeeds.
// Requires a server-owned intent (or allows legacy references only if paid before the cutover timestamp).
import { adminClient, authenticate, json, preflight } from "../_shared/http.ts";
import { isBeforeLegacyCutover, verifyTransaction } from "../_shared/paystack.ts";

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

  try {
    const { data: intent } = await admin
      .from("paystack_payment_intents")
      .select("user_id, amount_kobo")
      .eq("reference", reference)
      .single();

    if (intent) {
      if (intent.user_id !== caller.id) {
        return json(req, { error: "This payment doesn't match your account." }, 403);
      }

      const payment = await verifyTransaction(reference);
      if (!payment) return json(req, { error: "Paystack payment could not be verified." }, 400);
      if (payment.amountKobo < Number(intent.amount_kobo)) {
        return json(req, { error: "Paystack payment amount is less than the expected amount." }, 400);
      }

      const { data, error } = await admin.rpc("fund_paystack_wallet", {
        p_user: caller.id,
        p_reference: reference,
        p_amount_kobo: payment.amountKobo,
      });
      if (error) return json(req, { error: error.message }, 400);
      return json(req, { message: data.processed ? "Wallet funded." : "Already processed.", balance: data.balance });
    }

    // No intent found: only allow legacy references paid strictly BEFORE the cutover date.
    const payment = await verifyTransaction(reference);
    if (!payment) return json(req, { error: "Paystack payment could not be verified." }, 400);
    if (payment.email !== caller.email.toLowerCase()) {
      return json(req, { error: "This payment doesn't match your account." }, 403);
    }

    const { data: settings } = await admin.rpc("get_payment_settings_internal");
    if (!isBeforeLegacyCutover(payment.paidAt, settings?.legacy_paystack_cutover_at ?? null)) {
      return json(req, { error: "Paystack payment reference was not found." }, 404);
    }

    const { data, error } = await admin.rpc("fund_wallet", {
      p_email: caller.email,
      p_reference: reference,
      p_amount_kobo: payment.amountKobo,
    });
    if (error) return json(req, { error: error.message }, 400);
    return json(req, { message: data.processed ? "Wallet funded." : "Already processed.", balance: data.balance });
  } catch (error) {
    console.error("Paystack payment verification error:", error);
    return json(req, { error: "Payment verification is temporarily unavailable. Please try again." }, 502);
  }
});
