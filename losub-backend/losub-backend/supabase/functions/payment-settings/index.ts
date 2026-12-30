// Admin/Owner endpoint to inspect and switch the active payment provider.
// Never exposes secret key values — only boolean "configured" indicators.
import { adminClient, authenticate, json, preflight } from "../_shared/http.ts";

function getProviderConfigStatus() {
  const paystackConfigured = Boolean(Deno.env.get("PAYSTACK_SECRET_KEY")?.trim());
  const flutterwaveSecretKey = Boolean(Deno.env.get("FLUTTERWAVE_SECRET_KEY")?.trim());
  const flutterwaveSecretHash = Boolean(Deno.env.get("FLUTTERWAVE_SECRET_HASH")?.trim());
  const flutterwaveRedirectUrl = Boolean(Deno.env.get("FLUTTERWAVE_REDIRECT_URL")?.trim());
  return {
    paystack: {
      configured: paystackConfigured,
    },
    flutterwave: {
      configured: flutterwaveSecretKey && flutterwaveSecretHash && flutterwaveRedirectUrl,
      details: {
        secret_key: flutterwaveSecretKey,
        webhook_hash: flutterwaveSecretHash,
        redirect_url: flutterwaveRedirectUrl,
      },
    },
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflight(req);
  if (req.method !== "GET" && req.method !== "POST") {
    return json(req, { error: "Method not allowed." }, 405);
  }

  const admin = adminClient();
  const caller = await authenticate(req, admin);
  if (caller instanceof Response) return caller;

  // Enforce admin or owner role on the backend.
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("role")
    .eq("id", caller.id)
    .single();
  if (profileError || !profile || (profile.role !== "admin" && profile.role !== "owner")) {
    return json(req, { error: "Admin access required." }, 403);
  }

  const loadSettings = async () => {
    const { data, error } = await admin.rpc("get_payment_settings_internal");
    if (error || !data) throw new Error(error?.message ?? "Could not load payment settings.");
    let updatedByName: string | null = null;
    let updatedByEmail: string | null = null;
    if (data.updated_by) {
      const { data: actor } = await admin
        .from("profiles")
        .select("full_name, email")
        .eq("id", data.updated_by)
        .single();
      updatedByName = actor?.full_name ?? null;
      updatedByEmail = actor?.email ?? null;
    }
    return {
      active_provider: data.active_provider,
      funding_paused: Boolean(data.funding_paused),
      updated_at: data.updated_at,
      updated_by_id: data.updated_by,
      updated_by_name: updatedByName,
      updated_by_email: updatedByEmail,
      providers: getProviderConfigStatus(),
    };
  };

  if (req.method === "GET") {
    try {
      return json(req, await loadSettings());
    } catch (error) {
      return json(req, { error: error instanceof Error ? error.message : "Could not load payment settings." }, 500);
    }
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return json(req, { error: "Invalid request body." }, 400);
  }

  // Toggle wallet funding pause/resume
  if ("funding_paused" in body) {
    if (typeof body.funding_paused !== "boolean") {
      return json(req, { error: "funding_paused must be true or false." }, 400);
    }
    const { error: pauseError } = await admin.rpc("set_wallet_funding_paused_internal", {
      p_paused: body.funding_paused,
      p_actor: caller.id,
    });
    if (pauseError) return json(req, { error: pauseError.message }, 400);
    try {
      const updated = await loadSettings();
      return json(req, {
        ...updated,
        message: body.funding_paused
          ? "Wallet funding has been paused. Existing payments will still be verified and credited."
          : "Wallet funding has been resumed.",
      });
    } catch (error) {
      return json(req, { error: error instanceof Error ? error.message : "Could not reload payment settings." }, 500);
    }
  }

  const provider = typeof body?.provider === "string" ? body.provider.trim().toLowerCase() : "";
  if (provider !== "paystack" && provider !== "flutterwave") {
    return json(req, { error: "Provider must be 'paystack' or 'flutterwave'." }, 400);
  }

  const config = getProviderConfigStatus();
  if (!config[provider].configured) {
    return json(req, { error: `${provider === "paystack" ? "Paystack" : "Flutterwave"} keys are not fully configured on the server.` }, 400);
  }

  const { data: current } = await admin.rpc("get_payment_settings_internal");
  const previous = current?.active_provider ?? null;

  const { error: updateError } = await admin.rpc("set_payment_provider_internal", {
    p_provider: provider,
    p_actor: caller.id,
  });
  if (updateError) return json(req, { error: updateError.message }, 400);

  try {
    const updated = await loadSettings();
    return json(req, {
      ...updated,
      previous_provider: previous,
      message: `Active payment provider set to ${provider === "paystack" ? "Paystack" : "Flutterwave"}.`,
    });
  } catch (error) {
    return json(req, { error: error instanceof Error ? error.message : "Could not reload payment settings." }, 500);
  }
});
