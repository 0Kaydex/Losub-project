// Asks Paystack whether a payment really happened. We never trust a reference or webhook body on its own.
export interface PaystackPayment {
  amountKobo: number;
  email: string;
}

export async function verifyTransaction(reference: string): Promise<PaystackPayment | null> {
  const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${Deno.env.get("PAYSTACK_SECRET_KEY")}` },
  });
  const body = await res.json().catch(() => null);
  const d = body?.data;
  if (!res.ok || !body?.status || d?.status !== "success" || d?.currency !== "NGN") return null;
  return { amountKobo: Number(d.amount), email: String(d.customer?.email ?? "").toLowerCase() };
}
