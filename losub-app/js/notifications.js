document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser();
  if (!user) return;

  const ICON_MAP = { wallet: "wallet", group: "users", group_link: "link", group_message: "message", payment: "credit-card", general: "bell" };
  const LABEL_MAP = { wallet: "Wallet", group: "Group", group_link: "Access link", group_message: "Message", payment: "Payment", general: "Losub" };
  const icon = name => `<svg class="app-icon" aria-hidden="true"><use href="../images/icons/app-icons.svg#${name}"></use></svg>`;
  const escapeHtml = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeHref = link => {
    if (typeof link !== "string") return "";
    const t = link.trim();
    if (t.startsWith("/") && !t.startsWith("//")) return t;
    if (/^https?:\/\//i.test(t)) return t;
    return "";
  };
  const syncBell = () => window.LosubNotifications?.setUnread?.(notifications.some(n => !n.read));

  function timeAgo(isoString) {
    const diffMs = Date.now() - new Date(isoString).getTime();
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  let notifications = [];
  let currentFilter = "all";

  function render() {
    const list = document.getElementById("fullNotifList");
    const empty = document.getElementById("fullNotifEmpty");
    const clearAllBtn = document.getElementById("clearAllNotifs");
    if (clearAllBtn) clearAllBtn.disabled = notifications.length === 0;
    syncBell();

    const visible = currentFilter === "unread"
      ? notifications.filter(n => !n.read)
      : notifications;

    if (!visible.length) {
      list.hidden = true;
      empty.hidden = false;
      return;
    }
    list.hidden = false;
    empty.hidden = true;

    list.innerHTML = visible.map(n => {
      const href = safeHref(n.link);
      const text = escapeHtml(n.text);
      const id = escapeHtml(n.id);
      return `
      <li class="full-notif-item ${n.read ? 'is-read' : ''}" data-id="${id}">
        <span class="full-notif-item__icon">${icon(ICON_MAP[n.type] || ICON_MAP.general)}</span>
        <div class="full-notif-item__body">
          <p>${href ? `<a href="${escapeHtml(href)}"${/^https?:\/\//i.test(href) ? ' target="_blank" rel="noopener"' : ''}>${text}</a>` : text}</p>
          <div class="full-notif-item__meta">
            <span>${LABEL_MAP[n.type] || LABEL_MAP.general}</span>
            <span>·</span>
            <span>${timeAgo(n.created_at)}</span>
          </div>
        </div>
        ${!n.read ? '<span class="full-notif-item__dot-unread"></span>' : ''}
        <button type="button" class="full-notif-item__clear" data-clear-id="${id}" aria-label="Clear notification">Clear</button>
      </li>
    `;
    }).join("");
  }

  async function loadNotifications() {
    try {
      const { data, error } = await Losub.client.from("notifications")
        .select("id,text,type,link,read,created_at")
        .order("created_at", { ascending: false }).limit(100);
      if (error) throw error;
      notifications = (data || []).map(n => ({ ...n, read: !!n.read }));
    } catch (error) {
      Losub.showError(error);
      notifications = [];
    }
    render();
  }

  document.getElementById("notifTabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab-bar__btn");
    if (!btn) return;
    document.querySelectorAll("#notifTabs .tab-bar__btn").forEach(b => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    currentFilter = btn.dataset.filter;
    render();
  });

  document.getElementById("fullNotifList").addEventListener("click", async (e) => {
    const clearBtn = e.target.closest(".full-notif-item__clear");
    if (clearBtn) {
      const id = clearBtn.dataset.clearId;
      const previous = notifications.slice();
      notifications = notifications.filter(x => String(x.id) !== id);
      render();
      try {
        const { error } = await Losub.client.from("notifications").delete().eq("id", id);
        if (error) throw error;
      } catch (error) {
        Losub.showError(error);
        notifications = previous;
        render();
      }
      return;
    }

    const item = e.target.closest(".full-notif-item");
    if (!item) return;
    const n = notifications.find(x => String(x.id) === item.dataset.id);
    if (!n || n.read) return;

    n.read = true;
    render();
    try {
      const { error } = await Losub.client.from("notifications")
        .update({ read: true }).eq("id", n.id).eq("read", false);
      if (error) throw error;
    } catch (error) {
      Losub.showError(error);
      n.read = false;
      render();
    }
  });

  document.getElementById("clearAllNotifs").addEventListener("click", async () => {
    if (!notifications.length) return;
    const previous = notifications.slice();
    notifications = [];
    render();
    try {
      const { error } = await Losub.client.from("notifications").delete().eq("user_id", user.id);
      if (error) throw error;
    } catch (error) {
      Losub.showError(error);
      notifications = previous;
      render();
    }
  });

  document.getElementById("markAllReadFull").addEventListener("click", async () => {
    const previous = notifications.map(n => ({ ...n }));
    notifications.forEach(n => n.read = true);
    render();
    try {
      const { error } = await Losub.client.from("notifications")
        .update({ read: true }).eq("read", false);
      if (error) throw error;
    } catch (error) {
      Losub.showError(error);
      notifications = previous;
      render();
    }
  });

  loadNotifications();
});