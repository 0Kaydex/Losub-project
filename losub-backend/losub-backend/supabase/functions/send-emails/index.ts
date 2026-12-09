// Sends the queued emails (renewal reminders, overdue notices) through Resend. Run every few minutes.
import { adminClient, safeEqual } from "../_shared/http.ts";

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

Deno.serve(async (req) => {
  const secret = Deno.env.get("CRON_SECRET");
  if (!secret || !safeEqual(req.headers.get("x-cron-secret") ?? "", secret)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const admin = adminClient();
  const { data: batch, error } = await admin.rpc("claim_outbox", { p_limit: 25 });
  if (error) return new Response(error.message, { status: 500 });

  let sent = 0;
  for (const mail of batch ?? []) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: Deno.env.get("MAIL_FROM"),
        to: [mail.to_email],
        subject: mail.subject,
        text: mail.body,
        html: `<p>${escapeHtml(mail.body)}</p><p style="color:#888">Losub</p>`,
      }),
    });
    const failure = res.ok ? null : `Resend ${res.status}: ${(await res.text()).slice(0, 200)}`;
    await admin.rpc("mark_outbox", { p_id: mail.id, p_error: failure });
    if (!failure) sent++;
  }
  return new Response(JSON.stringify({ claimed: batch?.length ?? 0, sent }), { headers: { "Content-Type": "application/json" } });
});
