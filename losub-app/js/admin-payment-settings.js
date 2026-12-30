document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser(["admin", "owner"]);
  if (!user) return;

  const messageEl = document.getElementById("paymentSettingsMessage");
  const providerCards = document.getElementById("providerCards");
  const lastSwitchedMeta = document.getElementById("lastSwitchedMeta");
  const confirmOverlay = document.getElementById("confirmSwitchOverlay");
  const confirmText = document.getElementById("confirmSwitchText");
  const confirmBtn = document.getElementById("confirmSwitchBtn");
  const confirmCancel = document.getElementById("confirmSwitchCancel");
  const confirmClose = document.getElementById("confirmSwitchClose");

  let pendingProvider = null;
  let currentSettings = null;

  const providerMeta = {
    paystack: {
      name: "Paystack",
      description: "Inline popup checkout (v2) with server-side initialization and verification.",
    },
    flutterwave: {
      name: "Flutterwave",
      description: "Hosted checkout redirect with server-side intent matching and verification.",
    },
  };

  function escapeHtml(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
  }

  function showMessage(text, type = "success") {
    messageEl.textContent = text;
    messageEl.className = `auth-message auth-message--${type}`;
    messageEl.hidden = false;
  }

  function hideConfirm() {
    pendingProvider = null;
    confirmOverlay.hidden = true;
    confirmBtn.disabled = false;
    confirmBtn.textContent = "Confirm switch";
  }

  function openConfirm(provider) {
    const label = providerMeta[provider]?.name || provider;
    const currentLabel = providerMeta[currentSettings?.active_provider]?.name || currentSettings?.active_provider || "current provider";
    pendingProvider = provider;
    confirmText.textContent =
      `Switch all new wallet funding from ${currentLabel} to ${label}? ` +
      `Webhooks for both providers will remain active so earlier payments are still credited. This action is logged.`;
    confirmOverlay.hidden = false;
  }

  function renderSettings(data) {
    currentSettings = data;
    const who = data.updated_by_name || data.updated_by_email || "System default";
    const when = data.updated_at ? LosubDate.formatDateTime(data.updated_at) : "—";
    lastSwitchedMeta.textContent = `Last updated by ${who} · ${when}`;

    providerCards.innerHTML = ["paystack", "flutterwave"].map((key) => {
      const meta = providerMeta[key];
      const info = data.providers?.[key] || { configured: false };
      const isActive = data.active_provider === key;
      const isConfigured = Boolean(info.configured);

      let configDetails = "";
      if (key === "flutterwave" && info.details) {
        const missing = Object.entries(info.details)
          .filter(([, ok]) => !ok)
          .map(([name]) => name.replace(/_/g, " "));
        if (missing.length) {
          configDetails = `<p class="admin-list__meta" style="margin-top:6px;">Missing server env: ${escapeHtml(missing.join(", "))}</p>`;
        }
      }

      const activeBadge = isActive
        ? `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;background:#e6f6ec;color:#1e8a46;">Active</span>`
        : `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;background:var(--surface-2, #f1f3f5);color:var(--ink-soft, #5f6368);">Inactive</span>`;

      const keyBadge = isConfigured
        ? `<span style="color:#1e8a46;font-weight:600;">Keys configured</span>`
        : `<span style="color:#c0392b;font-weight:600;">Keys not configured</span>`;

      const actionBtn = isActive
        ? `<button type="button" class="admin-action-btn" disabled style="opacity:0.6;cursor:not-allowed;">Currently active</button>`
        : `<button type="button" class="admin-action-btn admin-action-btn--primary switch-provider-btn" data-provider="${key}" ${isConfigured ? "" : "disabled"} style="${isConfigured ? "" : "opacity:0.5;cursor:not-allowed;"}">Set as active</button>`;

      return `
        <article style="border:1px solid ${isActive ? "#1e8a46" : "var(--border, #e0e3e7)"};border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <h3 style="margin:0;font-size:17px;">${escapeHtml(meta.name)}</h3>
            ${activeBadge}
          </div>
          <p class="admin-list__meta" style="margin:0;">${escapeHtml(meta.description)}</p>
          <div style="font-size:13px;">Server status: ${keyBadge}${configDetails}</div>
          <div style="margin-top:auto;padding-top:8px;">${actionBtn}</div>
        </article>
      `;
    }).join("");

    providerCards.querySelectorAll(".switch-provider-btn").forEach((btn) => {
      btn.addEventListener("click", () => openConfirm(btn.dataset.provider));
    });
  }

  async function loadSettings() {
    try {
      const data = await Losub.invoke("payment-settings", { method: "GET" });
      renderSettings(data);
    } catch (error) {
      lastSwitchedMeta.textContent = "Unavailable";
      providerCards.innerHTML = `<p class="admin-list__meta">${escapeHtml(error.message || "Couldn't load payment settings.")}</p>`;
      showMessage(error.message || "Couldn't load payment settings.", "error");
    }
  }

  confirmBtn.addEventListener("click", async () => {
    if (!pendingProvider) return;
    confirmBtn.disabled = true;
    confirmBtn.textContent = "Switching…";
    try {
      const data = await Losub.invoke("payment-settings", {
        method: "POST",
        body: { provider: pendingProvider },
      });
      hideConfirm();
      renderSettings(data);
      showMessage(data.message || "Active payment provider updated.", "success");
    } catch (error) {
      hideConfirm();
      showMessage(error.message || "Couldn't switch payment provider.", "error");
    }
  });

  confirmCancel.addEventListener("click", hideConfirm);
  confirmClose.addEventListener("click", hideConfirm);
  confirmOverlay.addEventListener("click", (e) => {
    if (e.target === confirmOverlay) hideConfirm();
  });

  await loadSettings();
});
