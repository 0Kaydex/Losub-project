// Paystack calls this when a payment succeeds, even if the user closed the page. Safe to receive twice.
import { adminClient, safeEqual } from "../_shared/http.ts";
import { verifyTransaction } from "../_shared/paystack.ts";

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

  const event = JSON.parse(rawBody);
  if (event.event !== "charge.success") return new Response("ok");

  const reference = String(event.data?.reference ?? "");
  const payment = await verifyTransaction(reference); // confirm with Paystack, do not trust the body
  if (!payment) return new Response("ok");

  const { error } = await adminClient().rpc("fund_wallet", {
    p_email: payment.email,
    p_reference: reference,
    p_amount_kobo: payment.amountKobo,
  });

  if (error) {
    // Payments that are not for a wallet (no matching account, or below the minimum) are not an error to retry.
    const permanent = error.code === "PT404" || /minimum funding amount/.test(error.message);
    if (permanent) {
      console.error(`Paystack webhook ignored ${reference}: ${error.message}`);
      return new Response("ok");
    }
    return new Response("Try again", { status: 500 }); // Paystack retries on non-200
  }
  return new Response("ok");
});
