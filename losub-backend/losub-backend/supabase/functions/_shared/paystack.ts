// Helpers for Paystack's server-side API. We never trust a client reference or webhook body on its own.
export interface PaystackPayment {
  amountKobo: number;
  email: string;
  paidAt: string | null;
}

export interface PaystackCheckoutInit {
  accessCode: string;
  authorizationUrl: string;
  reference: string;
}

function secretKey(): string {
  const key = Deno.env.get("PAYSTACK_SECRET_KEY");
  if (!key) throw new Error("Paystack is not configured on the server.");
  return key;
}

export async function initializeTransaction(input: {
  reference: string;
  amountKobo: number;
  email: string;
  callbackUrl?: string;
}): Promise<PaystackCheckoutInit> {
  const payload: Record<string, unknown> = {
    reference: input.reference,
    amount: input.amountKobo,
    email: input.email,
    currency: "NGN",
  };
  if (input.callbackUrl) payload.callback_url = input.callbackUrl;

  const res = await fetch("https://api.paystack.co/transaction/initialize", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  const d = body?.data;
  if (!res.ok || !body?.status || typeof d?.access_code !== "string" || typeof d?.authorization_url !== "string") {
    console.error("Paystack initialization failed:", res.status, body?.message ?? "No access code returned.");
    throw new Error("Paystack checkout could not be started. Please try again.");
  }

  return {
    accessCode: d.access_code,
    authorizationUrl: d.authorization_url,
    reference: typeof d.reference === "string" ? d.reference : input.reference,
  };
}

export async function verifyTransaction(reference: string): Promise<PaystackPayment | null> {
  const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${secretKey()}` },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status >= 500) throw new Error(`Paystack verification unavailable (${res.status}).`);
    return null;
  }
  const d = body?.data;
  const amountKobo = Number(d?.amount);
  if (
    !body?.status
    || d?.status !== "success"
    || d?.currency !== "NGN"
    || !Number.isSafeInteger(amountKobo)
    || amountKobo <= 0
  ) {
    return null;
  }
  const paidAt = typeof d.paid_at === "string"
    ? d.paid_at
    : (typeof d.transaction_date === "string" ? d.transaction_date : null);
  return {
    amountKobo,
    email: String(d.customer?.email ?? "").trim().toLowerCase(),
    paidAt,
  };
}

/** True only if paid_at is strictly earlier than the legacy Paystack cutover timestamp. */
export function isBeforeLegacyCutover(paidAt: string | null, cutoverIso: string | null): boolean {
  if (!paidAt || !cutoverIso) return false;
  const paidMs = Date.parse(paidAt);
  const cutoverMs = Date.parse(cutoverIso);
  if (Number.isNaN(paidMs) || Number.isNaN(cutoverMs)) return false;
  return paidMs < cutoverMs;
}
