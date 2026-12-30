// Paystack calls this when a payment succeeds, even if the user closed the page or Paystack is inactive.
// Verifies signature, re-verifies with Paystack API, checks intent & amount (or legacy cutover), and credits once.
import { adminClient, safeEqual } from "../_shared/http.ts";
import { isBeforeLegacyCutover, verifyTransaction } from "../_shared/paystack.ts";

const encoder = new TextEncoder();

/** Paystack signs the raw body with HMAC-SHA512 using your secret key. */
async function hasValidSignature(rawBody: string, signature: string): Promise<boolean> {
  const secret = Deno.env.get("PAYSTACK_SECRET_KEY");
  if (!secret || !signature) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return safeEqual(expected, signature);
}

Deno.serve(async (req) => {
  const rawBody = await req.text();
  if (!(await hasValidSignature(rawBody, req.headers.get("x-paystack-signature") ?? ""))) {
    return new Response("Invalid signature", { status: 401 });
  }

  let event: { event?: string; data?: { reference?: unknown } };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response("Invalid payload", { status: 400 });
  }
  if (event.event !== "charge.success") return new Response("ok");

  const reference = String(event.data?.reference ?? "");
  if (!/^[\w.=-]{4,100}$/.test(reference)) return new Response("ok");

  try {
    const payment = await verifyTransaction(reference); // confirm with Paystack, do not trust the body
    if (!payment) return new Response("ok");

    const admin = adminClient();
    const { data: intent } = await admin
      .from("paystack_payment_intents")
      .select("user_id, amount_kobo")
      .eq("reference", reference)
      .single();

    if (intent) {
      if (payment.amountKobo < Number(intent.amount_kobo)) {
        console.error("Paystack webhook amount is below the intent amount:", reference);
        return new Response("ok");
      }
      const { error } = await admin.rpc("fund_paystack_wallet", {
        p_user: intent.user_id,
        p_reference: reference,
        p_amount_kobo: payment.amountKobo,
      });
      if (error) {
        console.error("Paystack wallet credit failed:", reference, error.message);
        return new Response("Try again", { status: 500 });
      }
      return new Response("ok");
    }

    // No intent found: only allow legacy payments completed strictly before the cutover timestamp.
    const { data: settings } = await admin.rpc("get_payment_settings_internal");
    if (!isBeforeLegacyCutover(payment.paidAt, settings?.legacy_paystack_cutover_at ?? null)) {
      console.error("Paystack webhook ignored (no matching intent):", reference);
      return new Response("ok");
    }

    const { error } = await admin.rpc("fund_wallet", {
      p_email: payment.email,
      p_reference: reference,
      p_amount_kobo: payment.amountKobo,
    });

    if (error) {
      const permanent = error.code === "PT404" || /minimum funding amount/.test(error.message);
      if (permanent) {
        console.error(`Paystack webhook ignored ${reference}: ${error.message}`);
        return new Response("ok");
      }
      return new Response("Try again", { status: 500 }); // Paystack retries on non-200
    }
    return new Response("ok");
  } catch (error) {
    console.error("Paystack webhook processing failed:", error);
    return new Response("Try again", { status: 500 });
  }
});
