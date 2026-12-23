document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser();
  if (!user) return;

  // Fallback logos for plans that don't have one set in the database yet
  const LOGO_MAP = {
    Netflix: "https://cdn.simpleicons.org/netflix/E50914",
    Spotify: "https://cdn.simpleicons.org/spotify/1DB954",
    Capcut: "https://cdn.simpleicons.org/capcut/000000",
    youtube: "https://cdn.simpleicons.org/youtube/FF0000",
    "Amazon Music": "https://cdn.simpleicons.org/amazonmusic/4A9EE0",
    "Microsoft 365": "https://cdn.simpleicons.org/microsoft365/D83B01",
    "Prime Video": "https://cdn.simpleicons.org/primevideo/00A8E1",
    "Disney+": "https://cdn.simpleicons.org/disneyplus/113CCF",
    Canva: "https://cdn.simpleicons.org/canva/00C4CC",
    Duolingo: "https://cdn.simpleicons.org/duolingo/58CC02",
  };

  function logoFor(g) {
    return g.logo || LOGO_MAP[g.plan] || "https://cdn.simpleicons.org/googleplay/34A853";
  }

  let notifications = [];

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

  const roleLabel = { member: "Member", manager: "Manager" };
  const statusLabel = { paid: "Paid", pending: "Pending", defaulted: "Defaulted" };
  const fmt = n => `₦${n.toLocaleString()}`;
  let groups = [];
  let walletBalance = 0;

  function escapeHtml(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
  }

  // ---------- Stats row ----------
  function renderStats() {
    document.getElementById("statActivePlans").textContent = groups.length;

    const totalSaved = groups.reduce((sum, g) => sum + ((g.soloPrice || 0) - (g.yourPrice || 0)), 0);
    document.getElementById("statTotalSaved").textContent = fmt(totalSaved);

    const upcoming = groups
      .filter(g => g.nextPaymentDate && Number.isFinite(Date.parse(g.nextPaymentDate)))
      .sort((a, b) => Date.parse(a.nextPaymentDate) - Date.parse(b.nextPaymentDate))[0];
    document.getElementById("statNextPayment").textContent = upcoming
      ? LosubDate.formatDate(upcoming.nextPaymentDate)
      : "—";

    const unreadCount = notifications.filter(n => !n.read).length;
    document.getElementById("statUnread").textContent = unreadCount;
  }

  // ---------- Groups grid ----------
  function renderGroups() {
    const grid = document.getElementById("groupGrid");
    const empty = document.getElementById("groupsEmpty");

    if (!groups.length) {
      grid.hidden = true;
      empty.hidden = false;
      return;
    }
    grid.hidden = false;
    empty.hidden = true;

    grid.innerHTML = groups.map(g => {
      const percent = Math.round((g.seatsFilled / g.seatsTotal) * 100);
      return `
        <article class="group-card">
          <div class="group-card__top">
            <div class="group-card__plan">
              <img src="${escapeHtml(logoFor(g))}" alt="${escapeHtml(g.plan)}" class="group-card__logo" style="background:${escapeHtml((g.color || '#111827') + '1A')};" />
              <h3>${escapeHtml(g.plan)}</h3>
            </div>
            <span class="group-card__role group-card__role--${escapeHtml(g.role)}">${g.kind === "login" ? "Managed by Losub" : (roleLabel[g.role] || escapeHtml(g.role))}</span>
          </div>

          <div>
            <div class="group-card__progress-meta">
              <span>${g.seatsFilled}/${g.seatsTotal} seats filled</span>
            </div>
            <div class="group-card__progress-bar">
              <div class="group-card__progress-fill" style="width:${percent}%;"></div>
            </div>
          </div>

          <div class="group-card__meta">
            <span>Your payment</span>
            <span class="status-pill status-pill--${escapeHtml(g.paymentStatus)}">${statusLabel[g.paymentStatus] || "—"}</span>
          </div>

          <div class="group-card__date">
            <span>Next subscription date</span>
            <strong>${LosubDate.formatDate(g.nextPaymentDate)}</strong>
          </div>

          <a href="${g.kind === 'login' ? '/groups' : (g.role === 'manager' ? '/manage-group' : '/groups')}?id=${g.id}" class="group-card__cta">
            ${g.kind === 'login' ? 'View group' : (g.role === 'manager' ? 'Manage group' : 'View group')}
          </a>
        </article>
      `;
    }).join("");
  }

  // ---------- Notifications ----------
  function renderNotifications() {
    const list = document.getElementById("notifList");

    if (!notifications.length) {
      list.innerHTML = `<li class="dash__empty-inline">No notifications yet.</li>`;
      updateBell();
      return;
    }

    list.innerHTML = notifications.slice(0, 4).map(n => `
      <li class="notif-item ${n.read ? 'is-read' : ''}" data-id="${n.id}">
        <span class="notif-item__dot"></span>
        <div class="notif-item__body">
          <p>${n.link ? `<a href="${escapeHtml(n.link)}" target="_blank" rel="noopener">${escapeHtml(n.text)}</a>` : escapeHtml(n.text)}</p>
          <span class="notif-item__time">${timeAgo(n.created_at)}</span>
        </div>
      </li>
    `).join("");
    updateBell();
  }

  let waitlist = [];
  function renderWaitlist() {
    const list = document.getElementById("waitlistList");
    const empty = document.getElementById("waitlistEmpty");
    if (!waitlist.length) {
      list.hidden = true;
      empty.hidden = false;
      return;
    }
    list.hidden = false;
    empty.hidden = true;
    list.innerHTML = waitlist.map(item => `
      <li class="waitlist-item">
        <span><span class="waitlist-item__plan">${escapeHtml(item.plan)}</span><br><span class="waitlist-item__pos">Position ${item.position}</span></span>
        <button type="button" class="dash__link" data-plan-id="${item.planId}">Leave</button>
      </li>
    `).join("");
  }

  async function loadWaitlist() {
    try {
      const data = await Losub.rpc("my_waitlist");
      waitlist = data.waitlist || [];
      renderWaitlist();
    } catch (error) {
      Losub.showError(error);
      document.getElementById("waitlistEmpty").textContent = "Couldn't load your waitlist.";
      document.getElementById("waitlistEmpty").hidden = false;
    }
  }

  function updateBell() {
    const hasUnread = notifications.some(n => !n.read);
    const bellDot = document.getElementById("bellDot");
    if (bellDot) bellDot.hidden = !hasUnread;
  }

  document.getElementById("markAllRead").addEventListener("click", async () => {
    const previous = notifications.map(n => ({ ...n }));
    notifications.forEach(n => n.read = true);
    renderNotifications();
    renderStats();
    try {
      const { error } = await Losub.client.from("notifications")
        .update({ read: true }).eq("read", false);
      if (error) throw error;
    } catch (error) {
      Losub.showError(error);
      notifications = previous;
      renderNotifications();
      renderStats();
    }
  });

  document.getElementById("waitlistList").addEventListener("click", async event => {
    const button = event.target.closest("[data-plan-id]");
    if (!button) return;
    button.disabled = true;
    try {
      await Losub.rpc("leave_waitlist", { p_plan_id: button.dataset.planId });
      waitlist = waitlist.filter(item => String(item.planId) !== button.dataset.planId);
      renderWaitlist();
    } catch (error) {
      Losub.showError(error);
      button.disabled = false;
    }
  });

  function renderWalletBalance() {
    document.getElementById("dashWalletBalance").textContent = fmt(walletBalance);
  }

  // ---------- Real data loads ----------
  async function loadGroups() {
    try {
      const data = await Losub.rpc("get_my_groups");
      groups = data.groups || [];
    } catch (error) {
      Losub.showError(error);
      groups = [];
    }
    renderStats();
    renderGroups();
  }

  async function loadWallet() {
    try {
      const data = await Losub.rpc("wallet_summary");
      walletBalance = data.balance || 0;
    } catch (error) {
      Losub.showError(error);
      walletBalance = 0;
    }
    renderWalletBalance();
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
    renderNotifications();
    renderStats();
  }

  // ---------- Initial render ----------
  await Promise.all([loadGroups(), loadWallet(), loadNotifications(), loadWaitlist()]);

  // ---------- Greeting name ----------
  const nameEl = document.getElementById("userName");
  if (nameEl) nameEl.textContent = user.fullname?.split(" ")[0] || "there";
});