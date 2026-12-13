import { adminClient, safeEqual } from "../_shared/http.ts";
import { verifyTransaction } from "../_shared/flutterwave.ts";

interface FlutterwaveWebhookEvent {
  event?: string;
  data?: {
    id?: string | number;
    tx_ref?: string;
    status?: string;
  };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const secretHash = Deno.env.get("FLUTTERWAVE_SECRET_HASH");
  const signature = req.headers.get("verif-hash") ?? "";
  if (!secretHash || !safeEqual(signature, secretHash)) {
    return new Response("Invalid signature", { status: 401 });
  }

  let event: FlutterwaveWebhookEvent;
  try {
    event = await req.json() as FlutterwaveWebhookEvent;
  } catch {
    return new Response("Invalid payload", { status: 400 });
  }
  if (event?.event !== "charge.completed" || event?.data?.status !== "successful") {
    return new Response("ok");
  }

  const transactionId = String(event.data?.id ?? "");
  const txRef = String(event.data?.tx_ref ?? "");
  if (!/^[0-9]{1,30}$/.test(transactionId) || !/^losub_flw_[0-9a-f-]{36}$/.test(txRef)) {
    return new Response("ok");
  }

  try {
    const admin = adminClient();
    const payment = await verifyTransaction(transactionId);
    if (!payment || payment.txRef !== txRef) {
      console.error("Flutterwave webhook transaction could not be verified:", transactionId);
      return new Response("ok");
    }

    const { data: intent, error: intentError } = await admin.from("flutterwave_payment_intents")
      .select("user_id,amount_kobo").eq("tx_ref", txRef).single();
    if (intentError || !intent) {
      console.error("Flutterwave webhook has no matching payment intent:", txRef);
      return new Response("ok");
    }
    if (payment.amountKobo < Number(intent.amount_kobo)) {
      console.error("Flutterwave webhook amount is below the intent amount:", txRef);
      return new Response("ok");
    }

    const { error } = await admin.rpc("fund_flutterwave_wallet", {
      p_user: intent.user_id,
      p_tx_ref: txRef,
      p_transaction_id: transactionId,
      p_amount_kobo: payment.amountKobo,
    });
    if (error) {
      console.error("Flutterwave wallet credit failed:", txRef, error.message);
      return new Response("Try again", { status: 500 });
    }
    return new Response("ok");
  } catch (error) {
    console.error("Flutterwave webhook processing failed:", error);
    return new Response("Try again", { status: 500 });
  }
});
