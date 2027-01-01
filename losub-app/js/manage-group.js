document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser();
  if (!user) return;

  const params = new URLSearchParams(window.location.search);
  const groupId = params.get("id");

  if (!groupId) {
    window.location.href = "/dashboard";
    return;
  }

  const fmt = n => `₦${n.toLocaleString()}`;
  const initials = name => name.split(" ").map(w => w[0]).slice(0, 2).join("").toUpperCase();

  let group = null;
  let members = [];
  let pendingRemoveId = null;
  let pendingInviteUserId = null;
  let activeInviteMethod = "link";

  function formatInvitePolicy() {
    const methodLabel =
      group.inviteMethod === "email"
        ? "Email invite"
        : group.inviteMethod === "link"
          ? "Invite link"
          : "Link or email invite";
    const ttlLabel = group.inviteTtlDays ? ` · expires in ${group.inviteTtlDays}d` : "";
    return `${methodLabel}${ttlLabel}`;
  }

  function displayPlanName(name) {
    const raw = String(name || "").trim();
    if (raw.toLowerCase() === "apple music") return "Apple Music";
    return raw;
  }

  function formatWaitDuration(dateValue) {
    if (!dateValue) return "";
    const ms = Math.max(0, Date.now() - new Date(dateValue).getTime());
    const mins = Math.floor(ms / 60000);
    if (mins < 60) return `Waiting ${Math.max(1, mins)}m`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `Waiting ${hours}h`;
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `Waiting ${days}d ${remHours}h` : `Waiting ${days}d`;
  }

  function inviteStatusMeta(inv) {
    const status = inv?.status || "awaiting_manager";
    if (status === "joined") return { text: "Joined", cls: "seat-card__status--active" };
    if (status === "sent") {
      if (inv.expiresAt) {
        const msLeft = new Date(inv.expiresAt).getTime() - Date.now();
        const daysLeft = Math.max(0, Math.ceil(msLeft / 86400000));
        return { text: `Invite sent · ${daysLeft}d left`, cls: "seat-card__status--info" };
      }
      return { text: "Invite sent", cls: "seat-card__status--info" };
    }
    if (status === "resend_requested") return { text: "Resend requested", cls: "seat-card__status--danger" };
    if (status === "expired") return { text: "Invite expired", cls: "seat-card__status--danger" };
    return { text: "Waiting for invite", cls: "seat-card__status--pending" };
  }

  function escapeHtml(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
  }

  document.getElementById("messagesBtn")?.addEventListener("click", () => {
    window.location.href = `/messages?group=${groupId}`;
  });

  // ---------- Summary card ----------
  function renderSummary() {
    const filled = members.length;
    const pct = Math.min(100, Math.round((filled / group.seatsTotal) * 100));

    document.getElementById("groupSummary").innerHTML = `
      <img src="${escapeHtml(group.logo || fallbackLogo(group.plan))}" alt="${escapeHtml(group.plan)}" class="group-summary__icon" style="background:${escapeHtml((group.color || '#111827') + '1A')};" />
      <div class="group-summary__info">
        <div class="group-summary__name">${escapeHtml(group.plan)}</div>
        <div class="group-summary__role">You're the account manager</div>
        <div class="group-summary__progress">
          <div class="group-summary__progress-bar" style="width:${pct}%;"></div>
        </div>
        <div class="group-summary__seats-label">${filled}/${group.seatsTotal} seats filled</div>
      </div>
      <div class="group-summary__price">
        <div class="group-summary__price-value">${fmt(group.yourPrice)}<small>/seat/mo</small></div>
        <div class="group-summary__price-label">Charged to each member</div>
      </div>
    `;
  }

  function fallbackLogo(name) {
    return `https://cdn.simpleicons.org/${encodeURIComponent(String(name).toLowerCase().replace(/\s+/g, ""))}/6B7280`;
  }

  // ---------- Seat grid ----------
  function renderSeats() {
    const grid = document.getElementById("seatGrid");
    const emptySeats = group.seatsTotal - members.length;

    let html = members.map(m => {
      const isManager = m.role === "manager";
      const isDefaulted = m.payment_status === "defaulted";
      const invStatus = m.invite?.status || "awaiting_manager";
      const invMeta = isManager ? null : inviteStatusMeta(m.invite);
      const canInvite = !isManager && m.payment_status === "paid";
      const waitText = !isManager && (invStatus === "awaiting_manager" || invStatus === "resend_requested" || invStatus === "expired")
        ? formatWaitDuration(m.joined_at)
        : "";
      const isResendState = invStatus === "resend_requested" || invStatus === "expired";
      const inviteBtnText = isResendState
        ? "Resend invite"
        : invStatus === "sent"
          ? "Update invite"
          : invStatus === "joined"
            ? "Resend"
            : "Mark invite sent";

      return `
      <div class="seat-card ${isManager ? "" : "seat-card--member-invite"}">
        <div class="seat-card__top">
          <span class="seat-card__avatar">${escapeHtml(initials(m.fullname))}</span>
          <div class="seat-card__body">
            <div class="seat-card__name">${escapeHtml(m.fullname)}</div>
            <div class="seat-card__meta">Joined ${LosubDate.formatDate(m.joined_at)}${isManager ? " · Manager" : ""}</div>
            ${isManager
              ? `<span class="${isDefaulted ? "status-pill status-pill--defaulted" : "seat-card__status seat-card__status--active"}">${isDefaulted ? "Defaulted (overdue)" : "Active"}</span>`
              : `<div class="seat-card__status-row">
                  <span class="seat-card__status ${invMeta.cls}" style="margin-top:0;">${escapeHtml(invMeta.text)}</span>
                  ${isDefaulted ? `<span class="status-pill status-pill--defaulted">Defaulted (overdue)</span>` : ""}
                </div>`}
          </div>
          ${isManager ? "" : `<button type="button" class="seat-card__remove" data-id="${m.user_id}">Remove</button>`}
        </div>
        ${isManager ? "" : `
          <div class="seat-card__account-box">
            <div class="seat-card__account-text">
              <span class="seat-card__account-label">Plan account</span>
              <span class="seat-card__account-value">${m.service_account ? escapeHtml(m.service_account) : "Not saved yet"}</span>
            </div>
            ${m.service_account ? `<button type="button" class="seat-card__copy-btn" data-copy-email="${escapeHtml(m.service_account)}">Copy</button>` : ""}
          </div>
          <div class="seat-card__invite-row">
            <span class="seat-card__invite-meta">${waitText ? escapeHtml(waitText) : (invStatus === "sent" && m.invite?.sentAt ? `Sent ${LosubDate.formatDate(m.invite.sentAt)}` : (invStatus === "joined" && m.invite?.confirmedAt ? `Confirmed ${LosubDate.formatDate(m.invite.confirmedAt)}` : ""))}</span>
            ${canInvite
              ? `<div class="seat-card__actions">
                  ${invStatus === "awaiting_manager" || isResendState
                    ? `<button type="button" class="seat-card__action-btn" data-mark-sent-id="${m.user_id}">${isResendState ? "Resend" : "Mark invite sent"}</button>
                       ${group.inviteMethod !== "email" ? `<button type="button" class="seat-card__secondary-btn" data-invite-id="${m.user_id}">Send link</button>` : ""}`
                    : `<button type="button" class="seat-card__secondary-btn" data-invite-id="${m.user_id}">${inviteBtnText}</button>`}
                </div>`
              : `<span class="seat-card__invite-meta">Unpaid</span>`}
          </div>
        `}
      </div>
    `;
    }).join("");

    for (let i = 0; i < emptySeats; i++) {
      html += `
        <div class="seat-card seat-card--empty">
          <div class="seat-card__body">
            <div class="seat-card__name">Empty seat</div>
            <button type="button" class="seat-card__invite-btn" id="openInviteBtn">Share invite link</button>
          </div>
        </div>
      `;
    }

    grid.innerHTML = html;
    document.getElementById("seatCountLabel").textContent = `${members.length}/${group.seatsTotal} filled`;

    const inviteBtn = document.getElementById("openInviteBtn");
    if (inviteBtn) inviteBtn.addEventListener("click", openInviteModal);
  }

  // ---------- Access link ----------
  function renderAccessLink() {
    const currentEl = document.getElementById("accessLinkCurrent");
    const input = document.getElementById("accessLinkInput");
    const policyBadge = document.getElementById("invitePolicyBadge");
    const eligBanner = document.getElementById("eligibilityNoteBanner");
    const accessForm = document.getElementById("accessLinkForm");
    const accessHint = document.getElementById("accessLinkHint");

    if (policyBadge) policyBadge.textContent = formatInvitePolicy();

    if (eligBanner) {
      if (group.eligibilityNote) {
        eligBanner.textContent = group.eligibilityNote;
        eligBanner.hidden = false;
      } else {
        eligBanner.hidden = true;
      }
    }

    if (group.inviteMethod === "email") {
      if (accessForm) accessForm.hidden = true;
      if (currentEl) currentEl.hidden = true;
      if (accessHint) {
        accessHint.textContent = `This plan uses email invites sent directly from ${group.plan}. Click "Send invite" on each member card below after you send it.`;
      }
      return;
    }

    if (accessForm) accessForm.hidden = false;
    if (group.accessLink) {
      currentEl.hidden = false;
      currentEl.textContent = `Current link on file: ${group.accessLink}`;
      input.value = group.accessLink;
    } else {
      currentEl.hidden = true;
      input.value = "";
    }
  }

  document.getElementById("accessLinkForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("accessLinkInput");
    const submitBtn = document.getElementById("accessLinkSubmit");
    const link = input.value.trim();

    submitBtn.disabled = true;
    submitBtn.textContent = "Sending…";

    try {
      const data = await Losub.rpc("set_access_link", { p_id: groupId, p_link: link });
      group.accessLink = data.accessLink;
      renderAccessLink();
      showToast(data.message);
    } catch (error) {
      showToast(error.message || "Couldn't send the link.");
    }

    submitBtn.disabled = false;
    submitBtn.textContent = "Send to group";
  });

  // ---------- Toast ----------
  let toastTimer = null;
  function showToast(msg) {
    const toast = document.getElementById("mgToast");
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2600);
  }

  // ---------- Invite modal — real link to Browse plans, no fake email sending ----------
  const inviteOverlay = document.getElementById("inviteModalOverlay");

  function openInviteModal() {
    inviteOverlay.hidden = false;
  }
  function closeInviteModal() {
    inviteOverlay.hidden = true;
  }

  document.getElementById("inviteModalClose").addEventListener("click", closeInviteModal);
  inviteOverlay.addEventListener("click", (e) => {
    if (e.target.id === "inviteModalOverlay") closeInviteModal();
  });

  // The invite "form" now just copies a real, working link to Browse plans —
  // there's no email/SMS invite system built yet, so we don't fake one.
  const inviteForm = document.getElementById("inviteForm");
  if (inviteForm) inviteForm.hidden = true;

  document.getElementById("copyInviteLink").addEventListener("click", () => {
    const link = `${window.location.origin}/browse`;
    navigator.clipboard?.writeText(link).then(() => {
      closeInviteModal();
      showToast("Invite link copied — share it so they can join and pay their own seat.");
    }).catch(() => {
      showToast("Couldn't copy link — try again");
    });
  });

  // ---------- Per-member invite modal ----------
  const memberInviteOverlay = document.getElementById("memberInviteModalOverlay");
  const memberInviteMethodWrap = document.getElementById("memberInviteMethodWrap");
  const memberInviteLinkGroup = document.getElementById("memberInviteLinkGroup");
  const memberInviteEmailGroup = document.getElementById("memberInviteEmailGroup");
  const memberInviteUrlInput = document.getElementById("memberInviteUrlInput");
  const memberInviteNoteInput = document.getElementById("memberInviteNoteInput");
  const memberInviteTargetEmail = document.getElementById("memberInviteTargetEmail");
  const memberInviteError = document.getElementById("memberInviteError");
  const memberInviteSubmitBtn = document.getElementById("memberInviteSubmitBtn");
  const copyTargetEmailBtn = document.getElementById("copyTargetEmailBtn");

  function syncInviteMethodUI(method) {
    activeInviteMethod = method;
    memberInviteMethodWrap?.querySelectorAll(".mg-method-btn").forEach(btn => {
      btn.classList.toggle("is-active", btn.dataset.method === method);
    });
    if (memberInviteLinkGroup) memberInviteLinkGroup.hidden = method !== "link";
    if (memberInviteEmailGroup) memberInviteEmailGroup.hidden = method !== "email";
    if (memberInviteSubmitBtn) {
      memberInviteSubmitBtn.textContent = method === "email" ? "Mark invite sent" : "Send invite link";
    }
    if (memberInviteError) memberInviteError.hidden = true;
  }

  function openMemberInviteModal(userId) {
    const member = members.find(m => String(m.user_id) === String(userId));
    if (!member) return;
    pendingInviteUserId = member.user_id;

    document.getElementById("memberInviteSub").textContent =
      `Send the ${group.plan} invite to ${member.fullname}.` +
      (group.inviteTtlDays ? ` Expires in ${group.inviteTtlDays} days once sent.` : "");

    const defaultMethod =
      group.inviteMethod === "email"
        ? "email"
        : group.inviteMethod === "link"
          ? "link"
          : (member.invite?.deliveryMethod || (member.service_account ? "email" : "link"));

    if (memberInviteMethodWrap) memberInviteMethodWrap.hidden = group.inviteMethod !== "either";
    syncInviteMethodUI(defaultMethod);

    memberInviteUrlInput.value = member.invite?.inviteUrl || group.accessLink || "";
    memberInviteNoteInput.value = member.invite?.managerNote || "";
    memberInviteTargetEmail.textContent = member.service_account || "Not saved yet — ask member to add it on their group page";
    if (copyTargetEmailBtn) copyTargetEmailBtn.disabled = !member.service_account;
    memberInviteError.hidden = true;
    memberInviteOverlay.hidden = false;
  }

  function closeMemberInviteModal() {
    memberInviteOverlay.hidden = true;
    pendingInviteUserId = null;
  }

  document.getElementById("memberInviteModalClose")?.addEventListener("click", closeMemberInviteModal);
  document.getElementById("cancelMemberInvite")?.addEventListener("click", closeMemberInviteModal);
  memberInviteOverlay?.addEventListener("click", (e) => {
    if (e.target.id === "memberInviteModalOverlay") closeMemberInviteModal();
  });

  memberInviteMethodWrap?.addEventListener("click", (e) => {
    const btn = e.target.closest(".mg-method-btn");
    if (btn) syncInviteMethodUI(btn.dataset.method);
  });

  copyTargetEmailBtn?.addEventListener("click", () => {
    const member = members.find(m => String(m.user_id) === String(pendingInviteUserId));
    if (!member?.service_account) return;
    navigator.clipboard?.writeText(member.service_account).then(() => {
      showToast("Plan account copied.");
    }).catch(() => {
      showToast("Couldn't copy automatically.");
    });
  });

  document.getElementById("memberInviteForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!pendingInviteUserId) return;

    memberInviteError.hidden = true;
    memberInviteSubmitBtn.disabled = true;
    const origText = memberInviteSubmitBtn.textContent;
    memberInviteSubmitBtn.textContent = "Sending…";

    try {
      const payload = {
        p_group_id: groupId,
        p_user_id: pendingInviteUserId,
        p_delivery_method: activeInviteMethod,
        p_invite_url: activeInviteMethod === "link" ? memberInviteUrlInput.value.trim() : null,
        p_manager_note: memberInviteNoteInput.value.trim() || null,
      };
      const data = await Losub.rpc("send_member_invite", payload);
      closeMemberInviteModal();
      showToast(data.message || "Invite updated.");
      const membersData = await Losub.rpc("get_group_members", { p_id: groupId });
      members = membersData.members || [];
      renderSeats();
    } catch (error) {
      memberInviteError.textContent = error.message || "Couldn't send the invite.";
      memberInviteError.hidden = false;
    } finally {
      memberInviteSubmitBtn.disabled = false;
      memberInviteSubmitBtn.textContent = origText;
    }
  });

  // ---------- Mark invite sent confirmation modal ----------
  const markSentOverlay = document.getElementById("markSentModalOverlay");
  const markSentModalTitle = document.getElementById("markSentModalTitle");
  const markSentConfirmText = document.getElementById("markSentConfirmText");
  const markSentTargetEmail = document.getElementById("markSentTargetEmail");
  const markSentCopyEmailBtn = document.getElementById("markSentCopyEmailBtn");
  const markSentError = document.getElementById("markSentError");
  const confirmMarkSentBtn = document.getElementById("confirmMarkSentBtn");
  let pendingMarkSentUserId = null;

  function openMarkSentModal(userId) {
    const member = members.find(m => String(m.user_id) === String(userId));
    if (!member) return;
    pendingMarkSentUserId = member.user_id;
    const isResend = member.invite?.status === "resend_requested" || member.invite?.status === "expired";
    const planLabel = displayPlanName(group.plan);
    markSentModalTitle.textContent = isResend ? "Confirm invite resent?" : "Mark invite sent?";
    markSentConfirmText.textContent = `Only confirm after you've sent the invite from ${planLabel}.`;
    markSentTargetEmail.textContent = member.service_account || "Not saved yet — ask member to add it on their group page";
    markSentCopyEmailBtn.disabled = !member.service_account;
    markSentError.hidden = true;
    confirmMarkSentBtn.textContent = isResend ? "Mark invite resent" : "Mark invite sent";
    confirmMarkSentBtn.disabled = false;
    markSentOverlay.hidden = false;
  }

  function closeMarkSentModal() {
    markSentOverlay.hidden = true;
    pendingMarkSentUserId = null;
  }

  document.getElementById("markSentModalClose")?.addEventListener("click", closeMarkSentModal);
  document.getElementById("cancelMarkSentBtn")?.addEventListener("click", closeMarkSentModal);
  markSentOverlay?.addEventListener("click", (e) => {
    if (e.target.id === "markSentModalOverlay") closeMarkSentModal();
  });

  markSentCopyEmailBtn?.addEventListener("click", () => {
    const member = members.find(m => String(m.user_id) === String(pendingMarkSentUserId));
    if (!member?.service_account) return;
    navigator.clipboard?.writeText(member.service_account).then(() => {
      showToast("Plan account copied.");
    }).catch(() => {
      showToast("Couldn't copy automatically.");
    });
  });

  confirmMarkSentBtn?.addEventListener("click", async () => {
    if (!pendingMarkSentUserId) return;
    markSentError.hidden = true;
    confirmMarkSentBtn.disabled = true;
    const origText = confirmMarkSentBtn.textContent;
    confirmMarkSentBtn.textContent = "Saving…";

    try {
      const data = await Losub.rpc("send_member_invite", {
        p_group_id: groupId,
        p_user_id: pendingMarkSentUserId,
        p_delivery_method: "email",
        p_invite_url: null,
        p_manager_note: null,
      });
      closeMarkSentModal();
      showToast(data.message || "Invite marked as sent.");
      const membersData = await Losub.rpc("get_group_members", { p_id: groupId });
      members = membersData.members || [];
      renderSeats();
    } catch (error) {
      markSentError.textContent = error.message || "Couldn't mark the invite as sent.";
      markSentError.hidden = false;
    } finally {
      confirmMarkSentBtn.disabled = false;
      confirmMarkSentBtn.textContent = origText;
    }
  });

  // ---------- Remove / Invite / Copy click delegation ----------
  document.getElementById("seatGrid").addEventListener("click", (e) => {
    const copyBtn = e.target.closest(".seat-card__copy-btn");
    if (copyBtn) {
      const email = copyBtn.dataset.copyEmail;
      if (email) {
        navigator.clipboard?.writeText(email).then(() => {
          showToast("Plan account copied.");
        }).catch(() => {
          showToast("Couldn't copy automatically.");
        });
      }
      return;
    }
    const markSentBtn = e.target.closest("[data-mark-sent-id]");
    if (markSentBtn) {
      openMarkSentModal(markSentBtn.dataset.markSentId);
      return;
    }
    const removeBtn = e.target.closest(".seat-card__remove");
    if (removeBtn) {
      openRemoveModal(removeBtn.dataset.id);
      return;
    }
    const inviteBtn = e.target.closest("[data-invite-id]");
    if (inviteBtn) {
      openMemberInviteModal(inviteBtn.dataset.inviteId);
    }
  });

  const removeOverlay = document.getElementById("removeModalOverlay");

  function openRemoveModal(userId) {
    const member = members.find(m => String(m.user_id) === userId);
    if (!member) return;
    pendingRemoveId = userId;
    document.getElementById("removeMemberName").textContent = member.fullname;
    removeOverlay.hidden = false;
  }

  function closeRemoveModal() {
    removeOverlay.hidden = true;
    pendingRemoveId = null;
  }

  document.getElementById("removeModalClose").addEventListener("click", closeRemoveModal);
  document.getElementById("cancelRemove").addEventListener("click", closeRemoveModal);
  removeOverlay.addEventListener("click", (e) => {
    if (e.target.id === "removeModalOverlay") closeRemoveModal();
  });

  document.getElementById("confirmRemove").addEventListener("click", async () => {
    if (!pendingRemoveId) return;
    const btn = document.getElementById("confirmRemove");
    btn.disabled = true;

    try {
      await Losub.rpc("remove_member", { p_id: groupId, p_user: pendingRemoveId });
      const removed = members.find(m => String(m.user_id) === pendingRemoveId);
      members = members.filter(m => String(m.user_id) !== pendingRemoveId);
      renderSummary();
      renderSeats();
      showToast(`${removed.fullname} was removed from the group`);
    } catch (error) {
      showToast(error.message || "Couldn't remove that member.");
    }

    btn.disabled = false;
    closeRemoveModal();
  });

  // ---------- Initial load ----------
  async function loadGroup() {
    try {
      const groupData = await Losub.rpc("get_group", { p_id: groupId });
      if (groupData.kind === "login" || groupData.yourRole !== "manager") {
        window.location.href = "/dashboard";
        return;
      }
      const membersData = await Losub.rpc("get_group_members", { p_id: groupId });
      group = groupData;
      members = membersData.members || [];

      renderSummary();
      renderSeats();
      renderAccessLink();
      renderDangerZone();
    } catch (error) {
      Losub.showError(error);
      showToast("Couldn't load this group. Refresh to try again.");
    }
  }

  // ---------- Danger zone: request to close the group ----------
  function renderDangerZone() {
    const hint = document.getElementById("dangerZoneHint");
    const btn = document.getElementById("requestExitBtn");
    if (group.exitRequested) {
      btn.disabled = true;
      btn.textContent = "Request pending review";
      hint.textContent = "Losub has your request and is working on it — you'll be notified once the group is closed.";
    } else {
      btn.disabled = false;
      btn.textContent = "Request to close this group";
      hint.textContent = "Done managing this group? Send a request to Losub — we'll reassign or refund members, then close it out. This can't be undone once approved.";
    }
  }

  const exitOverlay = document.getElementById("exitModalOverlay");

  function openExitModal() {
    if (group.exitRequested) return;
    document.getElementById("exitReasonInput").value = "";
    exitOverlay.hidden = false;
  }
  function closeExitModal() {
    exitOverlay.hidden = true;
  }

  document.getElementById("requestExitBtn").addEventListener("click", openExitModal);
  document.getElementById("exitModalClose").addEventListener("click", closeExitModal);
  document.getElementById("cancelExitRequest").addEventListener("click", closeExitModal);
  exitOverlay.addEventListener("click", (e) => {
    if (e.target.id === "exitModalOverlay") closeExitModal();
  });

  document.getElementById("confirmExitRequest").addEventListener("click", async () => {
    const btn = document.getElementById("confirmExitRequest");
    const reason = document.getElementById("exitReasonInput").value.trim();
    btn.disabled = true;

    try {
      const data = await Losub.rpc("request_group_close", { p_id: groupId, p_reason: reason || null });
      group.exitRequested = true;
      group.exitReason = reason || null;
      renderDangerZone();
      closeExitModal();
      showToast(data.message);
    } catch (error) {
      showToast(error.message || "Couldn't send the request.");
    }

    btn.disabled = false;
  });

  loadGroup();
});