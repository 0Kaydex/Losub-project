// Unified wallet funding initializer. The active provider is ALWAYS chosen on the server from payment_settings.
// Requests that attempt to specify a provider are rejected.
import { adminClient, authenticate, json, preflight } from "../_shared/http.ts";
import { initializeTransaction } from "../_shared/paystack.ts";
import { createCheckoutLink } from "../_shared/flutterwave.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight(req);
  if (req.method !== "POST") return json(req, { error: "Method not allowed." }, 405);

  const admin = adminClient();
  const caller = await authenticate(req, admin);
  if (caller instanceof Response) return caller;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return json(req, { error: "Invalid request body." }, 400);
  }

  // Never allow clients to select or override the payment provider.
  if ("provider" in body || "payment_provider" in body || "gateway" in body) {
    return json(req, { error: "Payment provider cannot be chosen by the client." }, 403);
  }

  const amount = (body as { amount?: unknown }).amount;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(amount * 100)) {
    return json(req, { error: "Enter a valid whole-naira funding amount." }, 400);
  }

  const { data: settings, error: settingsError } = await admin.rpc("get_payment_settings_internal");
  const activeProvider = settings?.active_provider;
  if (settingsError || (activeProvider !== "paystack" && activeProvider !== "flutterwave")) {
    console.error("Failed to read active payment provider:", settingsError?.message ?? activeProvider);
    return json(req, { error: "Payments are temporarily unavailable. Please try again." }, 503);
  }
  if (settings.funding_paused) {
    return json(req, { error: "Wallet funding is temporarily paused. Please try again later." }, 503);
  }

  if (activeProvider === "paystack") {
    const reference = `losub_ps_${crypto.randomUUID()}`;
    const { error: intentError } = await admin.rpc("register_paystack_intent", {
      p_user: caller.id,
      p_reference: reference,
      p_amount_kobo: amount * 100,
    });
    if (intentError) return json(req, { error: intentError.message }, 400);

    try {
      const init = await initializeTransaction({
        reference,
        amountKobo: amount * 100,
        email: caller.email,
      });
      return json(req, {
        mode: "popup",
        access_code: init.accessCode,
        reference: init.reference,
      });
    } catch (error) {
      console.error("Paystack checkout error:", error);
      return json(req, { error: error instanceof Error ? error.message : "Payment checkout could not be started." }, 502);
    }
  }

  // Active provider is Flutterwave
  const redirectUrl = Deno.env.get("FLUTTERWAVE_REDIRECT_URL");
  if (!redirectUrl) return json(req, { error: "Payment return URL is not configured." }, 503);
  let callbackUrl: URL;
  try {
    callbackUrl = new URL(redirectUrl);
  } catch {
    return json(req, { error: "Payment return URL is invalid." }, 503);
  }
  const isLocalHttp = callbackUrl.protocol === "http:" && callbackUrl.hostname === "localhost";
  if (callbackUrl.protocol !== "https:" && !isLocalHttp) {
    return json(req, { error: "Payment return URL must use HTTPS." }, 503);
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
    return json(req, { mode: "redirect", link, tx_ref: txRef });
  } catch (error) {
    console.error("Flutterwave checkout error:", error);
    return json(req, { error: error instanceof Error ? error.message : "Payment checkout could not be started." }, 502);
  }
});
