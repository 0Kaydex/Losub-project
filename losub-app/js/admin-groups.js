document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser(["admin", "owner"]);
  if (!user) return;

  const highlightId = new URLSearchParams(window.location.search).get("highlight");

  let allGroups = [];
  let searchTerm = "";
  let currentStatus = "all";
  let pendingDeleteId = null;

  const fmt = n => `₦${n.toLocaleString()}`;
  const statusClass = { active: "paid", full: "full" };
  const statusLabel = { active: "Active", full: "Full" };

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  function getFiltered() {
    return allGroups.filter(g => {
      const matchesStatus =
        currentStatus === "all" ||
        (currentStatus === "exit_requested" ? g.exitRequested : g.status === currentStatus);
      const matchesSearch =
        g.plan.toLowerCase().includes(searchTerm.toLowerCase()) ||
        g.manager.toLowerCase().includes(searchTerm.toLowerCase());
      return matchesStatus && matchesSearch;
    });
  }

  function render() {
    const body = document.getElementById("groupsTableBody");
    const empty = document.getElementById("groupsEmpty");
    const visible = getFiltered();

    if (!visible.length) {
      body.closest("table").hidden = true;
      empty.hidden = false;
      return;
    }
    body.closest("table").hidden = false;
    empty.hidden = true;

    body.innerHTML = visible.map(g => `
      <tr class="${String(g.id) === String(highlightId) ? 'admin-table__row--highlight' : ''}">
        <td>${escapeHtml(g.plan)}</td>
        <td>${escapeHtml(g.manager)}</td>
        <td>${g.seatsFilled}/${g.seatsTotal}</td>
        <td>${fmt(g.monthlyRevenue)}</td>
        <td>
          <span class="status-pill status-pill--${statusClass[g.status] || 'paid'}">${statusLabel[g.status] || g.status}</span>
          ${g.exitRequested ? `<span class="status-pill status-pill--danger" title="${g.exitReason ? escapeHtml(g.exitReason) : ''}">Exit requested</span>` : ""}
        </td>
        <td><button type="button" class="admin-action-btn admin-action-btn--danger" data-id="${g.id}" data-plan="${escapeHtml(g.plan)}" data-manager="${escapeHtml(g.manager)}">Delete</button></td>
      </tr>
    `).join("");
  }

  document.getElementById("groupSearch").addEventListener("input", (e) => {
    searchTerm = e.target.value;
    render();
  });

  document.getElementById("groupStatusTabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab-bar__btn");
    if (!btn) return;
    document.querySelectorAll("#groupStatusTabs .tab-bar__btn").forEach(b => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    currentStatus = btn.dataset.status;
    render();
  });

  // ---------- Delete group ----------
  const deleteOverlay = document.getElementById("deleteGroupOverlay");

  function openDeleteModal(id, plan, manager) {
    pendingDeleteId = id;
    document.getElementById("deleteGroupSub").textContent =
      `This removes every member's seat in ${manager}'s ${plan} group and permanently deletes it. This can't be undone.`;
    deleteOverlay.hidden = false;
  }
  function closeDeleteModal() {
    deleteOverlay.hidden = true;
    pendingDeleteId = null;
  }

  document.getElementById("groupsTableBody").addEventListener("click", (e) => {
    const btn = e.target.closest(".admin-action-btn--danger");
    if (btn) openDeleteModal(btn.dataset.id, btn.dataset.plan, btn.dataset.manager);
  });

  document.getElementById("deleteGroupClose").addEventListener("click", closeDeleteModal);
  document.getElementById("cancelDeleteGroup").addEventListener("click", closeDeleteModal);
  deleteOverlay.addEventListener("click", (e) => {
    if (e.target.id === "deleteGroupOverlay") closeDeleteModal();
  });

  document.getElementById("confirmDeleteGroup").addEventListener("click", async () => {
    if (!pendingDeleteId) return;
    const btn = document.getElementById("confirmDeleteGroup");
    btn.disabled = true;

    try {
      await Losub.rpc("admin_close_group", { p_id: pendingDeleteId });
      allGroups = allGroups.filter(g => String(g.id) !== String(pendingDeleteId));
      render();
    } catch (error) {
      alert(error.message || "Couldn't close that group.");
    }

    btn.disabled = false;
    closeDeleteModal();
  });

  async function loadGroups() {
    try {
      const data = await Losub.rpc("admin_list_groups");
      allGroups = data.groups || [];
      render();
    } catch (error) {
      Losub.showError(error);
      document.getElementById("groupsEmpty").hidden = false;
      document.getElementById("groupsEmpty").textContent = "Couldn't load groups. Refresh to try again.";
    }
  }

  loadGroups();
});