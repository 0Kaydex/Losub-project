document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser(["admin", "owner"]);
  if (!user) return;

  const messageEl = document.getElementById("paymentSettingsMessage");
  const providerCards = document.getElementById("providerCards");
  const lastSwitchedMeta = document.getElementById("lastSwitchedMeta");
  const fundingPauseBadge = document.getElementById("fundingPauseBadge");
  const fundingPauseDesc = document.getElementById("fundingPauseDesc");
  const toggleFundingPauseBtn = document.getElementById("toggleFundingPauseBtn");
  const confirmOverlay = document.getElementById("confirmSwitchOverlay");
  const confirmTitle = document.getElementById("confirmSwitchTitle");
  const confirmText = document.getElementById("confirmSwitchText");
  const confirmBtn = document.getElementById("confirmSwitchBtn");
  const confirmCancel = document.getElementById("confirmSwitchCancel");
  const confirmClose = document.getElementById("confirmSwitchClose");

  let pendingAction = null; // { type: 'provider', provider } | { type: 'pause', funding_paused }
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
    pendingAction = null;
    confirmOverlay.hidden = true;
    confirmBtn.disabled = false;
    confirmBtn.textContent = "Confirm";
  }

  function openConfirm(provider) {
    const label = providerMeta[provider]?.name || provider;
    const currentLabel = providerMeta[currentSettings?.active_provider]?.name || currentSettings?.active_provider || "current provider";
    pendingAction = { type: "provider", provider };
    confirmTitle.textContent = "Switch payment provider?";
    confirmBtn.textContent = "Confirm switch";
    confirmText.textContent =
      `Switch all new wallet funding from ${currentLabel} to ${label}? ` +
      `Webhooks for both providers will remain active so earlier payments are still credited. This action is logged.`;
    confirmOverlay.hidden = false;
  }

  function openPauseConfirm(shouldPause) {
    pendingAction = { type: "pause", funding_paused: shouldPause };
    confirmTitle.textContent = shouldPause ? "Pause wallet funding?" : "Resume wallet funding?";
    confirmBtn.textContent = shouldPause ? "Pause funding" : "Resume funding";
    confirmText.textContent = shouldPause
      ? "All new wallet funding checkouts will be blocked on the server immediately. Webhooks and verification for earlier payments will stay active. This action is logged."
      : "Users will be able to start new wallet funding checkouts again using the active provider. This action is logged.";
    confirmOverlay.hidden = false;
  }

  function renderSettings(data) {
    currentSettings = data;
    const who = data.updated_by_name || data.updated_by_email || "System default";
    const when = data.updated_at ? LosubDate.formatDateTime(data.updated_at) : "—";
    lastSwitchedMeta.textContent = `Last updated by ${who} · ${when}`;

    const paused = Boolean(data.funding_paused);
    fundingPauseBadge.textContent = paused ? "Paused" : "Open";
    fundingPauseBadge.style.background = paused ? "#fdecea" : "#e6f6ec";
    fundingPauseBadge.style.color = paused ? "#c0392b" : "#1e8a46";
    fundingPauseDesc.textContent = paused
      ? "New wallet funding checkouts are currently blocked on the server. Webhooks and verification remain active for earlier payments."
      : "New wallet funding payments are allowed. Pausing blocks new checkouts immediately on the server while keeping both webhooks and verification active for earlier payments.";
    toggleFundingPauseBtn.disabled = false;
    toggleFundingPauseBtn.textContent = paused ? "Resume wallet funding" : "Pause wallet funding";
    toggleFundingPauseBtn.className = paused ? "admin-action-btn admin-action-btn--primary" : "admin-action-btn admin-action-btn--danger";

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

  toggleFundingPauseBtn.addEventListener("click", () => {
    if (!currentSettings) return;
    openPauseConfirm(!currentSettings.funding_paused);
  });

  confirmBtn.addEventListener("click", async () => {
    if (!pendingAction) return;
    confirmBtn.disabled = true;
    confirmBtn.textContent = "Saving…";
    try {
      const payload = pendingAction.type === "pause"
        ? { funding_paused: pendingAction.funding_paused }
        : { provider: pendingAction.provider };
      const data = await Losub.invoke("payment-settings", {
        method: "POST",
        body: payload,
      });
      hideConfirm();
      renderSettings(data);
      showMessage(data.message || "Payment settings updated.", "success");
    } catch (error) {
      hideConfirm();
      showMessage(error.message || "Couldn't update payment settings.", "error");
    }
  });

  confirmCancel.addEventListener("click", hideConfirm);
  confirmClose.addEventListener("click", hideConfirm);
  confirmOverlay.addEventListener("click", (e) => {
    if (e.target === confirmOverlay) hideConfirm();
  });

  await loadSettings();
});
