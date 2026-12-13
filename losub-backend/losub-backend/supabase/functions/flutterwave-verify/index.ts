import { adminClient, authenticate, json, preflight } from "../_shared/http.ts";
import { verifyTransaction } from "../_shared/flutterwave.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight(req);
  if (req.method !== "POST") return json(req, { error: "Method not allowed." }, 405);

  const admin = adminClient();
  const caller = await authenticate(req, admin);
  if (caller instanceof Response) return caller;

  const body = await req.json().catch(() => null);
  const transactionId = typeof body?.transaction_id === "number" || typeof body?.transaction_id === "string"
    ? String(body.transaction_id)
    : "";
  const txRef = body?.tx_ref;
  if (!/^[0-9]{1,30}$/.test(transactionId) || typeof txRef !== "string" || !/^losub_flw_[0-9a-f-]{36}$/.test(txRef)) {
    return json(req, { error: "Missing or invalid Flutterwave transaction details." }, 400);
  }

  try {
    const { data: intent, error: intentError } = await admin.from("flutterwave_payment_intents")
      .select("user_id,amount_kobo").eq("tx_ref", txRef).single();
    if (intentError || !intent) return json(req, { error: "Flutterwave payment reference was not found." }, 404);
    if (intent.user_id !== caller.id) return json(req, { error: "This payment doesn't match your account." }, 403);

    const payment = await verifyTransaction(transactionId);
    if (!payment || payment.txRef !== txRef) {
      return json(req, { error: "Flutterwave payment could not be verified." }, 400);
    }
    if (payment.email !== caller.email.toLowerCase()) {
      return json(req, { error: "This payment doesn't match your account." }, 403);
    }
    if (payment.amountKobo < Number(intent.amount_kobo)) {
      return json(req, { error: "Flutterwave payment amount is less than the expected amount." }, 400);
    }

    const { data, error } = await admin.rpc("fund_flutterwave_wallet", {
      p_user: caller.id,
      p_tx_ref: txRef,
      p_transaction_id: transactionId,
      p_amount_kobo: payment.amountKobo,
    });
    if (error) return json(req, { error: error.message }, 400);
    return json(req, {
      message: data.processed ? "Wallet funded." : "Already processed.",
      balance: data.balance,
    });
  } catch (error) {
    console.error("Flutterwave payment verification error:", error);
    return json(req, { error: "Payment verification is temporarily unavailable. Please try again." }, 502);
  }
});
