// Shared responsive HTML + plain-text email template for Losub transactional emails.
// Brand tokens mirror losub-app/css/base.css (#1682fe primary, #f6f5f2 paper, #090b10 ink).

export const LOGO_URL = "https://www.losubapp.com/images/logo1.png";
export const SITE_URL = "https://www.losubapp.com";
export const SITE_LABEL = "losubapp.com";
export const SUPPORT_EMAIL = "hello@losubapp.com";

export const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/** Ensures the Resend `from` header always uses "Losub" as the display name. */
export function formatSender(mailFrom?: string | null): string {
  const raw = (mailFrom ?? "").trim();
  if (!raw) return `Losub <${SUPPORT_EMAIL}>`;
  const angleMatch = raw.match(/<([^<>]+)>/);
  const address = (angleMatch ? angleMatch[1] : raw).trim();
  return address ? `Losub <${address}>` : `Losub <${SUPPORT_EMAIL}>`;
}

export type EmailAction = { ctaLabel: string; ctaUrl: string };

/** Optional button mapping by outbox `kind` so messages stay concise and actionable. */
export function getEmailAction(kind?: string | null): EmailAction | null {
  switch ((kind ?? "").toLowerCase()) {
    case "group_invite":
      return { ctaLabel: "View your invite", ctaUrl: `${SITE_URL}/dashboard` };
    case "renewal_reminder":
      return { ctaLabel: "Open wallet", ctaUrl: `${SITE_URL}/wallet` };
    case "payment_overdue":
      return { ctaLabel: "Fund your wallet", ctaUrl: `${SITE_URL}/wallet` };
    case "test":
      return { ctaLabel: "Open Losub", ctaUrl: `${SITE_URL}/dashboard` };
    default:
      return null;
  }
}

export type EmailTemplateInput = {
  heading: string;
  body: string;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  preheader?: string | null;
};

function renderParagraphsHtml(body: string): string {
  const blocks = body.trim().split(/\r?\n\s*\r?\n/).filter((b) => b.trim().length > 0);
  if (blocks.length === 0) return "";
  return blocks
    .map((block, i) => {
      const escaped = escapeHtml(block.trim()).replace(/\r?\n/g, "<br />");
      const marginBottom = i === blocks.length - 1 ? "0" : "14px";
      return `<p style="margin:0 0 ${marginBottom} 0;font-size:15px;line-height:1.6;color:#4b5260;">${escaped}</p>`;
    })
    .join("\n              ");
}

export function renderEmailHtml(input: EmailTemplateInput): string {
  const heading = escapeHtml(input.heading.trim() || "Update from Losub");
  const preheader = escapeHtml((input.preheader ?? input.body).replace(/\s+/g, " ").trim().slice(0, 140));
  const paragraphs = renderParagraphsHtml(input.body);
  const safeCtaUrl = input.ctaUrl && /^https?:\/\//i.test(input.ctaUrl) ? escapeHtml(input.ctaUrl) : null;
  const safeCtaLabel = input.ctaLabel ? escapeHtml(input.ctaLabel.trim()) : null;

  const buttonBlock = safeCtaUrl && safeCtaLabel
    ? `
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 6px 0;">
                <tr>
                  <td align="center" bgcolor="#1682fe" style="border-radius:10px;background-color:#1682fe;">
                    <a href="${safeCtaUrl}" target="_blank" rel="noopener noreferrer"
                       style="display:inline-block;padding:12px 24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:10px;">
                      ${safeCtaLabel}
                    </a>
                  </td>
                </tr>
              </table>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${heading}</title>
</head>
<body style="margin:0;padding:0;background-color:#f6f5f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;color:#090b10;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;font-size:1px;line-height:1px;">
    ${preheader}
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f6f5f2" style="background-color:#f6f5f2;width:100%;">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;background-color:#ffffff;border:1px solid #e5e6ea;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="height:4px;background-color:#1682fe;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:28px 32px 8px 32px;">
              <a href="${SITE_URL}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:#090b10;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="vertical-align:middle;padding-right:10px;">
                      <img src="${LOGO_URL}" alt="Losub" width="32" height="32" style="display:block;width:32px;height:32px;border:0;outline:none;border-radius:8px;" />
                    </td>
                    <td style="vertical-align:middle;font-size:18px;font-weight:700;letter-spacing:-0.02em;color:#090b10;">
                      Losub
                    </td>
                  </tr>
                </table>
              </a>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px 32px 32px;">
              <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;font-weight:700;letter-spacing:-0.02em;color:#090b10;">
                ${heading}
              </h1>
              ${paragraphs}${buttonBlock}
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px;background-color:#f9f8f6;border-top:1px solid #e5e6ea;">
              <p style="margin:0 0 6px 0;font-size:12px;line-height:1.5;color:#6c7484;">
                Need help? Reply to this email or contact
                <a href="mailto:${SUPPORT_EMAIL}" style="color:#1682fe;text-decoration:none;">${SUPPORT_EMAIL}</a>.
              </p>
              <p style="margin:0;font-size:12px;line-height:1.5;color:#6c7484;">
                <a href="${SITE_URL}" target="_blank" rel="noopener noreferrer" style="color:#6c7484;text-decoration:none;">${SITE_LABEL}</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderEmailText(input: EmailTemplateInput): string {
  const parts: string[] = [input.heading.trim(), "", input.body.trim()];
  if (input.ctaLabel && input.ctaUrl) {
    parts.push("", `${input.ctaLabel.trim()}: ${input.ctaUrl.trim()}`);
  }
  parts.push("", "---", `Losub · Need help? ${SUPPORT_EMAIL}`, SITE_LABEL);
  return parts.join("\n");
}
