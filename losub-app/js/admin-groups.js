document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser(["admin", "owner"]);
  if (!user) return;

  const highlightId = new URLSearchParams(window.location.search).get("highlight");

  let allGroups = [];
  let unmanagedPlans = [];
  let searchTerm = "";
  let currentStatus = "all";
  let pendingDeleteId = null;
  let pendingEditId = null;

  const fmt = n => `₦${n.toLocaleString()}`;
  const statusClass = { active: "paid", full: "full" };
  const statusLabel = { active: "Active", full: "Full" };

  const MAX_ACCESS_LEN = 2000;

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  function splitLoginAndNote(raw) {
    const text = String(raw ?? "").trim();
    if (!text) return { loginDetails: "", note: "" };

    const blockMatch = text.match(/^(?:([\s\S]*?)\r?\n\r?\n)?Note:\r?\n([\s\S]*)$/);
    if (blockMatch) {
      return {
        loginDetails: (blockMatch[1] || "").trim(),
        note: (blockMatch[2] || "").trim(),
      };
    }

    return { loginDetails: text, note: "" };
  }

  function combineLoginAndNote(loginDetails, note) {
    const cleanLogin = String(loginDetails ?? "").trim();
    const cleanNote = String(note ?? "").trim();
    if (!cleanLogin) return "";
    if (!cleanNote) return cleanLogin;
    return `${cleanLogin}\n\nNote:\n${cleanNote}`;
  }

  function getFiltered() {
    return allGroups.filter(g => {
      const matchesStatus =
        currentStatus === "all" ||
        (currentStatus === "exit_requested"
          ? g.exitRequested
          : currentStatus === "needs_login"
            ? g.kind === "login" && !g.accessLink
            : g.status === currentStatus);
      const matchesSearch =
        (g.label || g.plan).toLowerCase().includes(searchTerm.toLowerCase()) ||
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

    body.innerHTML = visible.map(g => {
      const isUnmanaged = g.kind === "login";
      const managerDisplay = isUnmanaged ? "Losub (no manager)" : escapeHtml(g.manager);
      const needsLogin = isUnmanaged && !g.accessLink;
      return `
      <tr class="${String(g.id) === String(highlightId) ? 'admin-table__row--highlight' : ''}">
        <td>${escapeHtml(g.label || g.plan)}${isUnmanaged ? ` <span style="font-size:11px;font-weight:600;color:var(--ink-soft);">· Unmanaged</span>` : ""}</td>
        <td>${managerDisplay}</td>
        <td>${g.seatsFilled}/${g.seatsTotal}</td>
        <td>${fmt(g.monthlyRevenue)}</td>
        <td>
          <span class="status-pill status-pill--${statusClass[g.status] || 'paid'}">${statusLabel[g.status] || g.status}</span>
          ${needsLogin ? `<span class="status-pill status-pill--danger">Needs login</span>` : ""}
          ${g.exitRequested ? `<span class="status-pill status-pill--danger" title="${g.exitReason ? escapeHtml(g.exitReason) : ''}">Exit requested</span>` : ""}
        </td>
        <td>
          ${isUnmanaged ? `<button type="button" class="admin-action-btn" data-edit-id="${g.id}">Edit login</button>` : ""}
          <button type="button" class="admin-action-btn admin-action-btn--danger" data-id="${g.id}" data-plan="${escapeHtml(g.plan)}" data-manager="${escapeHtml(isUnmanaged ? 'Losub' : g.manager)}" data-kind="${escapeHtml(g.kind || 'managed')}">Delete</button>
        </td>
      </tr>
    `;
    }).join("");

    if (highlightId) {
      requestAnimationFrame(() => {
        body.querySelector(".admin-table__row--highlight")?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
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

  function openDeleteModal(id, plan, manager, kind) {
    pendingDeleteId = id;
    document.getElementById("deleteGroupSub").textContent =
      kind === "login"
        ? `This removes every member's seat in the unmanaged ${plan} group and permanently deletes it. This can't be undone.`
        : `This removes every member's seat in ${manager}'s ${plan} group and permanently deletes it. This can't be undone.`;
    deleteOverlay.hidden = false;
  }
  function closeDeleteModal() {
    deleteOverlay.hidden = true;
    pendingDeleteId = null;
  }

  document.getElementById("groupsTableBody").addEventListener("click", (e) => {
    const editBtn = e.target.closest("[data-edit-id]");
    if (editBtn) {
      openEditModal(editBtn.dataset.editId);
      return;
    }
    const btn = e.target.closest(".admin-action-btn--danger");
    if (btn) openDeleteModal(btn.dataset.id, btn.dataset.plan, btn.dataset.manager, btn.dataset.kind);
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

  // ---------- Open unmanaged group ----------
  const openUnmanagedBtn = document.getElementById("openUnmanagedGroupBtn");
  const openGroupOverlay = document.getElementById("openGroupOverlay");
  const openGroupPlanSelect = document.getElementById("openGroupPlanSelect");
  const openGroupLabelInput = document.getElementById("openGroupLabelInput");
  const openGroupAccessInput = document.getElementById("openGroupAccessInput");
  const openGroupNoteInput = document.getElementById("openGroupNoteInput");
  const openGroupForm = document.getElementById("openGroupForm");

  function syncOpenGroupAccess() {
    const selected = unmanagedPlans.find(p => String(p.id) === String(openGroupPlanSelect.value));
    openGroupAccessInput.value = "";
    openGroupNoteInput.value = "";
    const usedLabels = new Set(allGroups.map(g => g.label?.toLowerCase()));
    let number = (selected?.group_count || 0) + 1;
    while (usedLabels.has(`${selected?.name || "Group"} ${number}`.toLowerCase())) number++;
    openGroupLabelInput.value = `${selected?.name || "Group"} ${number}`;
  }
  function openCreateGroupModal() {
    if (!unmanagedPlans.length) return;
    openGroupPlanSelect.innerHTML = unmanagedPlans
      .map(p => `<option value="${p.id}">${escapeHtml(p.name)} (${p.default_seats} people · ${fmt(p.price_per_seat)}/seat)</option>`)
      .join("");
    syncOpenGroupAccess();
    openGroupOverlay.hidden = false;
  }
  function closeCreateGroupModal() {
    openGroupOverlay.hidden = true;
  }
  openUnmanagedBtn.addEventListener("click", openCreateGroupModal);
  openGroupPlanSelect.addEventListener("change", syncOpenGroupAccess);
  document.getElementById("openGroupClose").addEventListener("click", closeCreateGroupModal);
  document.getElementById("cancelOpenGroup").addEventListener("click", closeCreateGroupModal);
  openGroupOverlay.addEventListener("click", (e) => {
    if (e.target.id === "openGroupOverlay") closeCreateGroupModal();
  });
  openGroupForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawLogin = openGroupAccessInput.value.trim();
    const rawNote = openGroupNoteInput.value.trim();
    if (rawNote && !rawLogin) {
      alert("Add login details before saving a note.");
      return;
    }
    const combined = combineLoginAndNote(rawLogin, rawNote);
    if (combined.length > MAX_ACCESS_LEN) {
      alert(`Login details and note combined must be ${MAX_ACCESS_LEN} characters or fewer.`);
      return;
    }

    const btn = document.getElementById("confirmOpenGroup");
    btn.disabled = true;
    try {
      await Losub.rpc("admin_create_group", {
        p_plan_id: openGroupPlanSelect.value,
        p_access_link: combined || null,
        p_label: openGroupLabelInput.value.trim() || null,
      });

      closeCreateGroupModal();
      await loadGroups();
    } catch (error) {
      alert(error.message || "Couldn't open that group.");
    }
    btn.disabled = false;
  });

  // ---------- Edit unmanaged group details ----------
  const editOverlay = document.getElementById("editGroupOverlay");
  const editForm = document.getElementById("editGroupForm");
  const editLabelInput = document.getElementById("editGroupLabelInput");
  const editAccessInput = document.getElementById("editGroupAccessInput");
  const editNoteInput = document.getElementById("editGroupNoteInput");

  function openEditModal(id) {
    const group = allGroups.find(g => String(g.id) === String(id));
    if (!group) return;
    pendingEditId = group.id;
    document.getElementById("editGroupSub").textContent =
      `Assign a unique label, login details, and optional note to ${group.plan}.`;
    editLabelInput.value = group.label || group.plan;
    const { loginDetails, note } = splitLoginAndNote(group.accessLink);
    editAccessInput.value = loginDetails;
    editNoteInput.value = note;
    editOverlay.hidden = false;
  }
  function closeEditModal() {
    editOverlay.hidden = true;
    pendingEditId = null;
  }
  document.getElementById("editGroupClose").addEventListener("click", closeEditModal);
  document.getElementById("cancelEditGroup").addEventListener("click", closeEditModal);
  editOverlay.addEventListener("click", (e) => {
    if (e.target.id === "editGroupOverlay") closeEditModal();
  });
  editForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const combined = combineLoginAndNote(editAccessInput.value, editNoteInput.value);
    if (!combined) {
      alert("Enter login details for this group.");
      return;
    }
    if (combined.length > MAX_ACCESS_LEN) {
      alert(`Login details and note combined must be ${MAX_ACCESS_LEN} characters or fewer.`);
      return;
    }

    const btn = document.getElementById("confirmEditGroup");
    btn.disabled = true;
    try {
      await Losub.rpc("admin_set_group_details", {
        p_id: pendingEditId,
        p_access_link: combined,
        p_label: editLabelInput.value.trim(),
      });
      closeEditModal();
      await loadGroups();
    } catch (error) {
      alert(error.message || "Couldn't update that group.");
    }
    btn.disabled = false;
  });

  async function loadGroups() {
    try {
      const [groupsData, plansData] = await Promise.all([
        Losub.rpc("admin_list_groups"),
        Losub.rpc("list_plans"),
      ]);
      allGroups = groupsData.groups || [];
      unmanagedPlans = (plansData.plans || []).filter(p => p.kind === "login" && p.is_active);
      openUnmanagedBtn.hidden = !unmanagedPlans.length;
      render();
    } catch (error) {
      Losub.showError(error);
      document.getElementById("groupsEmpty").hidden = false;
      document.getElementById("groupsEmpty").textContent = "Couldn't load groups. Refresh to try again.";
    }
  }

  loadGroups();
});