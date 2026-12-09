document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser(["admin", "owner"]);
  if (!user) return;

  function escapeHtml(value) {
    const element = document.createElement("span");
    element.textContent = value ?? "";
    return element.innerHTML;
  }

  async function loadStats() {
    try {
      const data = await Losub.rpc("admin_stats");
      document.getElementById("statTotalUsers").textContent = (data.totalUsers ?? 0).toLocaleString();
      document.getElementById("statActiveGroups").textContent = data.activeGroups ?? 0;
      document.getElementById("statFlaggedManagers").textContent = data.closeRequests ?? 0;
      document.getElementById("statPendingVerifications").textContent = data.pendingVerifications ?? 0;
    } catch (error) {
      Losub.showError(error);
      document.getElementById("statTotalUsers").textContent = "—";
      document.getElementById("statActiveGroups").textContent = "—";
      document.getElementById("statFlaggedManagers").textContent = "—";
      document.getElementById("statPendingVerifications").textContent = "—";
    }
  }

  async function loadRecentGroups() {
    const statusLabel = { active: "Active", full: "Full" };
    const statusClass = { active: "paid", full: "full" };

    try {
      const data = await Losub.rpc("admin_list_groups");
      const recent = (data.groups || []).slice(0, 5);
      const body = document.getElementById("recentGroupsBody");

      body.innerHTML = recent.length
        ? recent.map(g => `
            <tr>
              <td>${escapeHtml(g.plan)}</td>
              <td>${escapeHtml(g.manager)}</td>
              <td>${g.seatsFilled}/${g.seatsTotal}</td>
              <td><span class="status-pill status-pill--${statusClass[g.status] || 'paid'}">${statusLabel[g.status] || g.status}</span></td>
            </tr>
          `).join("")
        : `<tr><td colspan="4" class="admin-list__meta">No groups yet.</td></tr>`;
    } catch (error) {
      Losub.showError(error);
      document.getElementById("recentGroupsBody").innerHTML =
        `<tr><td colspan="4" class="admin-list__meta">Couldn't load groups.</td></tr>`;
    }
  }

  async function loadPendingManagers() {
    const list = document.getElementById("flaggedManagersList");
    try {
      const { groups = [] } = await Losub.rpc("admin_reassignment_queue");
      list.innerHTML = groups.length
        ? groups.slice(0, 5).map(group => `
            <li class="admin-list__item">
              <span class="admin-list__name">${escapeHtml(group.outgoingManager)} · ${escapeHtml(group.plan)}</span>
              <span class="admin-list__meta">${group.candidates.length} eligible replacement(s)</span>
            </li>
          `).join("")
        : `<li class="admin-list__meta">No pending close requests.</li>`;
    } catch (error) {
      Losub.showError(error);
      list.innerHTML = `<li class="admin-list__meta">Couldn't load close requests.</li>`;
    }
  }

  async function loadPendingVerifications() {
    const list = document.getElementById("pendingVerificationsList");
    try {
      const { verifications = [] } = await Losub.rpc("admin_list_verifications");
      const pending = verifications.filter(item => item.status === "pending");
      list.innerHTML = pending.length
        ? pending.slice(0, 5).map(item => `
            <li class="admin-list__item">
              <span class="admin-list__name">${escapeHtml(item.fullname)}</span>
              <span class="admin-list__meta">${escapeHtml(item.email)}</span>
            </li>
          `).join("")
        : `<li class="admin-list__meta">No pending verifications.</li>`;
    } catch (error) {
      Losub.showError(error);
      list.innerHTML = `<li class="admin-list__meta">Couldn't load verifications.</li>`;
    }
  }

  async function loadRecentActions() {
    const list = document.getElementById("recentActionsList");
    try {
      const { entries = [] } = await Losub.rpc("admin_audit_log");
      list.innerHTML = entries.length
        ? entries.slice(0, 5).map(entry => `
            <li class="admin-list__item">
              <span class="admin-list__name">${escapeHtml(entry.action)}</span>
              <span class="admin-list__meta">${escapeHtml(entry.actor)} · ${new Date(entry.date).toLocaleString("en-NG")}</span>
            </li>
          `).join("")
        : `<li class="admin-list__meta">No admin actions yet.</li>`;
    } catch (error) {
      Losub.showError(error);
      list.innerHTML = `<li class="admin-list__meta">Couldn't load recent actions.</li>`;
    }
  }

  await Promise.all([loadStats(), loadRecentGroups(), loadPendingManagers(), loadPendingVerifications(), loadRecentActions()]);
});