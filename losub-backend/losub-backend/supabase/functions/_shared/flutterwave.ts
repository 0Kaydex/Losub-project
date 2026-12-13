export interface FlutterwaveTransaction {
  id: string;
  txRef: string;
  amountKobo: number;
  email: string;
}

const ALLOWED_CHECKOUT_HOSTS = new Set([
  "checkout.flutterwave.com",
  "checkout-v2.dev-flutterwave.com",
]);

function secretKey(): string {
  const key = Deno.env.get("FLUTTERWAVE_SECRET_KEY");
  if (!key) throw new Error("Flutterwave is not configured on the server.");
  return key;
}

export async function createCheckoutLink(input: {
  txRef: string;
  amount: number;
  email: string;
  redirectUrl: string;
}): Promise<string> {
  const response = await fetch("https://api.flutterwave.com/v3/payments", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      tx_ref: input.txRef,
      amount: input.amount,
      currency: "NGN",
      redirect_url: input.redirectUrl,
      customer: { email: input.email },
      customizations: {
        title: "Losub Wallet",
        description: "Fund your Losub wallet",
      },
      configurations: { session_duration: 30, max_retry_attempt: 3 },
    }),
  });
  const body = await response.json().catch(() => null);
  const link = body?.data?.link;
  if (!response.ok || body?.status !== "success" || typeof link !== "string") {
    console.error("Flutterwave checkout creation failed:", response.status, body?.message ?? "No checkout link returned.");
    throw new Error("Flutterwave checkout could not be started. Please try again.");
  }

  const checkoutUrl = new URL(link);
  if (checkoutUrl.protocol !== "https:" || !ALLOWED_CHECKOUT_HOSTS.has(checkoutUrl.hostname)) {
    throw new Error("Flutterwave returned an invalid checkout link.");
  }
  return checkoutUrl.href;
}

export async function verifyTransaction(transactionId: string): Promise<FlutterwaveTransaction | null> {
  const response = await fetch(
    `https://api.flutterwave.com/v3/transactions/${encodeURIComponent(transactionId)}/verify`,
    { headers: { Authorization: `Bearer ${secretKey()}` } },
  );
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status >= 500) throw new Error(`Flutterwave verification unavailable (${response.status}).`);
    return null;
  }

  const data = body?.data;
  const amount = Number(data?.amount);
  const amountKobo = Math.round(amount * 100);
  if (
    body?.status !== "success"
    || data?.status !== "successful"
    || data?.currency !== "NGN"
    || String(data?.id) !== transactionId
    || typeof data?.tx_ref !== "string"
    || !Number.isSafeInteger(amountKobo)
    || amountKobo <= 0
  ) {
    return null;
  }

  return {
    id: transactionId,
    txRef: data.tx_ref,
    amountKobo,
    email: String(data.customer?.email ?? "").trim().toLowerCase(),
  };
}
