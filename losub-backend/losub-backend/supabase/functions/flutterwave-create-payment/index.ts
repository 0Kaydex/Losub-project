import { adminClient, authenticate, json, preflight } from "../_shared/http.ts";
import { createCheckoutLink } from "../_shared/flutterwave.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight(req);
  if (req.method !== "POST") return json(req, { error: "Method not allowed." }, 405);

  const admin = adminClient();
  const caller = await authenticate(req, admin);
  if (caller instanceof Response) return caller;

  const body = await req.json().catch(() => null);
  if (body && typeof body === "object" && ("provider" in body || "payment_provider" in body || "gateway" in body)) {
    return json(req, { error: "Payment provider cannot be chosen by the client." }, 403);
  }

  const { data: settings } = await admin.rpc("get_payment_settings_internal");
  if (settings?.funding_paused) {
    return json(req, { error: "Wallet funding is temporarily paused. Please try again later." }, 503);
  }
  if (settings?.active_provider !== "flutterwave") {
    return json(req, { error: "This payment method is currently unavailable. Please refresh and try again." }, 409);
  }

  const amount = body?.amount;
  if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(amount * 100)) {
    return json(req, { error: "Enter a valid whole-naira funding amount." }, 400);
  }

  const redirectUrl = Deno.env.get("FLUTTERWAVE_REDIRECT_URL");
  if (!redirectUrl) return json(req, { error: "Flutterwave return URL is not configured." }, 503);
  let callbackUrl: URL;
  try {
    callbackUrl = new URL(redirectUrl);
  } catch {
    return json(req, { error: "Flutterwave return URL is invalid." }, 503);
  }
  const isLocalHttp = callbackUrl.protocol === "http:" && callbackUrl.hostname === "localhost";
  if (callbackUrl.protocol !== "https:" && !isLocalHttp) {
    return json(req, { error: "Flutterwave return URL must use HTTPS." }, 503);
  }

  const txRef = `losub_flw_${crypto.randomUUID()}`;
  const { error: intentError } = await admin.rpc("register_flutterwave_intent", {
    p_user: caller.id,
    p_tx_ref: txRef,
    p_amount_kobo: amount * 100,
  });
  if (intentError) return json(req, { error: intentError.message }, 400);

  try {
    const link = await createCheckoutLink({
      txRef,
      amount,
      email: caller.email,
      redirectUrl: callbackUrl.href,
    });
    return json(req, { link, tx_ref: txRef });
  } catch (error) {
    console.error("Flutterwave checkout error:", error);
    return json(req, { error: error instanceof Error ? error.message : "Flutterwave checkout could not be started." }, 502);
  }
});
