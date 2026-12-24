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
      const isDefaulted = m.payment_status === "defaulted";
      const badgeClass = isDefaulted ? "status-pill status-pill--defaulted" : "seat-card__status seat-card__status--active";
      const badgeText = m.payment_status === "paid" ? "Active" : (isDefaulted ? "Defaulted (overdue)" : escapeHtml(m.payment_status));
      return `
      <div class="seat-card">
        <span class="seat-card__avatar">${escapeHtml(initials(m.fullname))}</span>
        <div class="seat-card__body">
          <div class="seat-card__name">${escapeHtml(m.fullname)}</div>
          <div class="seat-card__meta">${m.service_account ? `Plan acct: ${escapeHtml(m.service_account)}` : `Joined ${LosubDate.formatDate(m.joined_at)}`}</div>
          <span class="${badgeClass}">${badgeText}</span>
        </div>
        ${m.role === "manager" ? "" : `<button type="button" class="seat-card__remove" data-id="${m.user_id}">Remove</button>`}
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

  // ---------- Remove member ----------
  document.getElementById("seatGrid").addEventListener("click", (e) => {
    const removeBtn = e.target.closest(".seat-card__remove");
    if (removeBtn) openRemoveModal(removeBtn.dataset.id);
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