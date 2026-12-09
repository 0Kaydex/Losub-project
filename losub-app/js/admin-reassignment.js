document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser(["admin", "owner"]);
  if (!user) return;

  const list = document.getElementById("reassignmentList");
  const empty = document.getElementById("reassignmentEmpty");
  const overlay = document.getElementById("reassignModalOverlay");
  const confirmButton = document.getElementById("reassignModalConfirm");
  let queue = [];
  let activeItem = null;
  let newManagerId = null;

  function escapeHtml(value) {
    const element = document.createElement("span");
    element.textContent = value ?? "";
    return element.innerHTML;
  }

  function render() {
    if (!queue.length) {
      list.innerHTML = "";
      list.hidden = true;
      empty.hidden = false;
      return;
    }

    list.hidden = false;
    empty.hidden = true;
    list.innerHTML = queue.map(item => {
      const candidates = item.candidates || [];
      const options = candidates.map(candidate =>
        `<option value="${candidate.id}">${escapeHtml(candidate.fullname)} (${escapeHtml(candidate.paymentStatus)})</option>`
      ).join("");
      return `
        <section class="panel" style="display:flex; align-items:center; justify-content:space-between; gap:16px; flex-wrap:wrap;">
          <div>
            <div class="admin-list__name">${escapeHtml(item.plan)} — currently managed by ${escapeHtml(item.outgoingManager)}</div>
            <div class="admin-list__meta">Requested ${new Date(item.flaggedSince).toLocaleString("en-NG")}${item.exitReason ? ` · ${escapeHtml(item.exitReason)}` : ""}</div>
          </div>
          <div>
            <select aria-label="Select replacement manager" data-candidates-for="${item.groupId}" ${candidates.length ? "" : "disabled"}>
              ${options || '<option value="">No eligible members</option>'}
            </select>
            <button type="button" class="admin-action-btn admin-action-btn--primary" data-id="${item.groupId}" ${candidates.length ? "" : "disabled"}>Reassign</button>
          </div>
        </section>
      `;
    }).join("");
  }

  async function loadQueue() {
    try {
      const result = await Losub.rpc("admin_reassignment_queue");
      queue = result.groups || [];
      render();
    } catch (error) {
      Losub.showError(error);
      empty.hidden = false;
      empty.textContent = error.message || "Couldn't load pending reassignments.";
    }
  }

  list.addEventListener("click", event => {
    const button = event.target.closest("button[data-id]");
    if (!button) return;
    activeItem = queue.find(item => String(item.groupId) === button.dataset.id);
    const select = list.querySelector(`[data-candidates-for="${button.dataset.id}"]`);
    newManagerId = select?.value || null;
    if (!activeItem || !newManagerId) return;
    const candidate = activeItem.candidates.find(item => item.id === newManagerId);
    document.getElementById("reassignModalSub").textContent =
      `${activeItem.plan} will move from ${activeItem.outgoingManager} to ${candidate.fullname}. Both will be notified.`;
    overlay.hidden = false;
  });

  function closeModal() {
    overlay.hidden = true;
    activeItem = null;
    newManagerId = null;
  }
  document.getElementById("reassignModalClose").addEventListener("click", closeModal);
  document.getElementById("reassignModalCancel").addEventListener("click", closeModal);

  confirmButton.addEventListener("click", async () => {
    if (!activeItem || !newManagerId) return;
    confirmButton.disabled = true;
    try {
      await Losub.rpc("admin_reassign_manager", {
        p_group: activeItem.groupId,
        p_new_manager: newManagerId,
      });
      queue = queue.filter(item => item.groupId !== activeItem.groupId);
      closeModal();
      render();
    } catch (error) {
      Losub.showError(error);
      alert(error.message || "Couldn't reassign the group.");
    } finally {
      confirmButton.disabled = false;
    }
  });

  await loadQueue();
});
