document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser(["admin", "owner"]);
  if (!user) return;

  const grid = document.getElementById("verificationGrid");
  const empty = document.getElementById("verificationEmpty");
  const modal = document.getElementById("verificationModalOverlay");
  const noteInput = document.getElementById("verificationNote");
  const confirmButton = document.getElementById("verificationModalConfirm");
  let submissions = [];
  let activeSubmission = null;

  function escapeHtml(value) {
    const element = document.createElement("span");
    element.textContent = value ?? "";
    return element.innerHTML;
  }

  function render() {
    const pending = submissions.filter(item => item.status === "pending");
    if (!pending.length) {
      grid.hidden = true;
      empty.hidden = false;
      return;
    }

    grid.hidden = false;
    empty.hidden = true;
    grid.innerHTML = pending.map(item => `
      <article class="verification-card">
        <div class="verification-card__top">
          <div>
            <div class="verification-card__name">${escapeHtml(item.fullname)}</div>
            <div class="verification-card__plan">${escapeHtml(item.email)}</div>
          </div>
          <span class="admin-list__meta">${new Date(item.submittedAt).toLocaleString("en-NG")}</span>
        </div>
        <a class="verification-card__proof" href="${escapeHtml(item.documentUrl)}" target="_blank" rel="noopener">View submitted ID</a>
        <div class="verification-card__actions">
          <button type="button" class="admin-action-btn admin-action-btn--primary" data-action="approve" data-id="${item.id}">Approve</button>
          <button type="button" class="admin-action-btn admin-action-btn--danger" data-action="reject" data-id="${item.id}">Reject</button>
        </div>
      </article>
    `).join("");
  }

  async function loadSubmissions() {
    try {
      const result = await Losub.rpc("admin_list_verifications");
      submissions = await Promise.all((result.verifications || []).map(async item => {
        const { data, error } = await Losub.client.storage
          .from("verification-docs")
          .createSignedUrl(item.docPath, 300);
        if (error) throw error;
        return { ...item, documentUrl: data.signedUrl };
      }));
      render();
    } catch (error) {
      Losub.showError(error);
      grid.hidden = true;
      empty.hidden = false;
      empty.textContent = error.message || "Couldn't load manager verifications.";
    }
  }

  async function review(approve) {
    if (!activeSubmission) return;
    confirmButton.disabled = true;
    try {
      await Losub.rpc("admin_review_verification", {
        p_id: activeSubmission.id,
        p_approve: approve,
        p_note: noteInput.value.trim() || null,
      });
      submissions = submissions.filter(item => item.id !== activeSubmission.id);
      modal.hidden = true;
      activeSubmission = null;
      noteInput.value = "";
      render();
    } catch (error) {
      Losub.showError(error);
      alert(error.message || "Couldn't update the verification.");
    } finally {
      confirmButton.disabled = false;
    }
  }

  grid.addEventListener("click", async event => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    activeSubmission = submissions.find(item => String(item.id) === button.dataset.id);
    if (!activeSubmission) return;
    if (button.dataset.action === "approve") {
      await review(true);
    } else {
      modal.hidden = false;
    }
  });

  document.getElementById("verificationModalClose").addEventListener("click", () => { modal.hidden = true; activeSubmission = null; });
  document.getElementById("verificationModalCancel").addEventListener("click", () => { modal.hidden = true; activeSubmission = null; });
  confirmButton.addEventListener("click", () => review(false));

  await loadSubmissions();
});
