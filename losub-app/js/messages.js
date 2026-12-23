document.addEventListener("DOMContentLoaded", async () => {
  const currentUser = await Losub.requireUser();
  if (!currentUser) return;
  const myId = currentUser.id;

  const params = new URLSearchParams(window.location.search);
  const groupId = params.get("id") || params.get("group");
  let activeThread = params.get("thread") === "support" ? "support" : "group";

  function fmt(n) { return `₦${n.toLocaleString()}`; }

  let toastTimer = null;
  function escapeHtml(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
  }
  function showToast(msg) {
    const toast = document.getElementById("msgToast");
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 3000);
  }

  function timeLabel(isoString) {
    const d = new Date(isoString);
    const diffMs = Date.now() - d.getTime();
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return LosubDate.formatDateTime(isoString);
  }

  function fallbackLogo(name) {
    return `https://cdn.simpleicons.org/${name.toLowerCase().replace(/\s+/g, "")}/6B7280`;
  }

  // =========================================================================
  // GROUP PICKER — shown when no ?group= is in the URL
  // =========================================================================
  async function renderGroupPicker() {
    document.getElementById("groupPicker").hidden = false;
    document.getElementById("inboxView").hidden = true;

    const list = document.getElementById("msgGroupList");
    const empty = document.getElementById("msgGroupEmpty");

    try {
      const data = await Losub.rpc("get_my_groups");
      const groups = data.groups || [];

      if (!groups.length) {
        list.hidden = true;
        empty.hidden = false;
        return;
      }
      list.hidden = false;
      empty.hidden = true;

      list.innerHTML = groups.map(g => `
        <button type="button" class="msg-group-card" data-id="${g.id}">
          <img src="${escapeHtml(g.logo || fallbackLogo(g.plan))}" alt="" class="msg-group-card__icon" style="background:${escapeHtml((g.color || '#111827') + '1A')};" />
          <div class="msg-group-card__body">
            <div class="msg-group-card__name">${escapeHtml(g.plan)}</div>
            <div class="msg-group-card__role">${g.kind === "login" ? "Managed by Losub" : (g.role === "manager" ? "You manage this group" : `Managed by ${escapeHtml(g.manager)}`)}</div>
          </div>
          <span class="msg-group-card__badge">${g.kind === "login" ? "Member" : (g.role === "manager" ? "Manager" : "Member")}</span>
        </button>
      `).join("");

      list.querySelectorAll(".msg-group-card").forEach(card => {
        card.addEventListener("click", () => {
          window.location.href = `/messages?group=${card.dataset.id}`;
        });
      });
    } catch (error) {
      showToast(error.message || "Couldn't load your groups.");
      Losub.showError(error);
      list.hidden = true;
      empty.hidden = false;
      empty.textContent = "Couldn't load your groups. Refresh to try again.";
    }
  }

  // =========================================================================
  // INBOX — shown when a ?group= is in the URL
  // =========================================================================
  let isManager = false;
  let pollTimer = null;

  async function renderInbox() {
    document.getElementById("groupPicker").hidden = true;
    document.getElementById("inboxView").hidden = false;

    try {
      const group = await Losub.rpc("get_group", { p_id: groupId });
      isManager = group.yourRole === "manager";

      document.getElementById("inboxGroupName").textContent = `${group.plan} inbox`;
      document.getElementById("supportTabBtn").hidden = !isManager;

      if (activeThread === "support" && !isManager) activeThread = "group";
      setActiveTab(activeThread);
    } catch (error) {
      showToast("Couldn't reach Losub — check your connection and try again.");
      Losub.showError(error);
      return;
    }

    await loadMessages();
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(loadMessages, 6000);
  }

  function setActiveTab(thread) {
    activeThread = thread;
    document.querySelectorAll("#inboxTabs .tab-bar__btn").forEach(b => {
      b.classList.toggle("is-active", b.dataset.thread === thread);
    });
  }

  document.getElementById("inboxTabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab-bar__btn");
    if (!btn || btn.hidden) return;
    setActiveTab(btn.dataset.thread);
    loadMessages();
  });

  async function loadMessages() {
    const threadEl = document.getElementById("msgThread");
    const emptyEl = document.getElementById("msgThreadEmpty");

    try {
      const data = await Losub.rpc("get_messages", { p_group: groupId, p_thread: activeThread });
      const messages = data.messages || [];

      if (!messages.length) {
        threadEl.innerHTML = "";
        threadEl.hidden = true;
        emptyEl.hidden = false;
        return;
      }
      threadEl.hidden = false;
      emptyEl.hidden = true;

      const wasAtBottom = threadEl.scrollTop + threadEl.clientHeight >= threadEl.scrollHeight - 40;

      threadEl.innerHTML = messages.map(m => {
        const mine = myId !== null && String(m.sender_id) === String(myId);
        const rowClass = mine ? "mine" : (m.sender_role === "admin" ? "admin" : "theirs");
        const roleLabel = m.sender_role === "manager" ? "Manager" : m.sender_role === "admin" ? "Losub" : "Member";
        return `
          <div class="msg-bubble-row msg-bubble-row--${rowClass}">
            <span class="msg-bubble-meta">${mine ? "You" : m.sender_name} · ${roleLabel}</span>
            <div class="msg-bubble">${escapeHtml(m.body)}</div>
            <span class="msg-bubble-time">${timeLabel(m.created_at)}</span>
          </div>
        `;
      }).join("");

      if (wasAtBottom) threadEl.scrollTop = threadEl.scrollHeight;
    } catch (error) {
      console.error("Could not load messages:", error);
    }
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  document.getElementById("msgComposer").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("msgInput");
    const btn = document.getElementById("msgSendBtn");
    const body = input.value.trim();
    if (!body) return;

    btn.disabled = true;
    input.disabled = true;

    try {
      await Losub.rpc("send_message", { p_group: groupId, p_thread: activeThread, p_body: body });
      input.value = "";
      await loadMessages();
      const threadEl = document.getElementById("msgThread");
      threadEl.scrollTop = threadEl.scrollHeight;
    } catch (error) {
      showToast(error.message || "Couldn't send that message.");
    }

    btn.disabled = false;
    input.disabled = false;
    input.focus();
  });

  document.getElementById("msgBackBtn").addEventListener("click", () => {
    if (pollTimer) clearInterval(pollTimer);
    window.location.href = "/messages";
  });

  // ---------- Boot ----------
  if (groupId) {
    renderInbox();
  } else {
    renderGroupPicker();
  }

  window.addEventListener("beforeunload", () => { if (pollTimer) clearInterval(pollTimer); });
});