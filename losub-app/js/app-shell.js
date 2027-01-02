async function initAppShell() {

    const sidebar = document.getElementById("sidebar");
    const appShell = document.querySelector(".app-shell");
    const backdrop = document.getElementById("shellBackdrop");
    const collapseBtn = document.getElementById("sidebarCollapseBtn");
    const menuBtn = document.getElementById("topbarMenuBtn");


  // ---------- Desktop collapse (persisted) ----------
  function setSidebarCollapsed(isCollapsed) {
    sidebar?.classList.toggle("is-collapsed", isCollapsed);
    appShell?.classList.toggle("is-sidebar-collapsed", isCollapsed);
  }

  if (localStorage.getItem("losub_sidebar_collapsed") === "true") {
    setSidebarCollapsed(true);
  }

  collapseBtn?.addEventListener("click", () => {
    const isCollapsed = !sidebar.classList.contains("is-collapsed");
    setSidebarCollapsed(isCollapsed);
    localStorage.setItem("losub_sidebar_collapsed", isCollapsed);
  });

  // ---------- Mobile open/close ----------
  function openMobileSidebar() {
    sidebar.classList.add("is-mobile-open");
    backdrop.classList.add("is-visible");
  }
  function closeMobileSidebar() {
    sidebar.classList.remove("is-mobile-open");
    backdrop.classList.remove("is-visible");
  }

  menuBtn?.addEventListener("click", openMobileSidebar);
  backdrop?.addEventListener("click", closeMobileSidebar);

  // ---------- Highlight active nav link based on current page ----------
 const currentPath = window.location.pathname;
const currentPage = currentPath === "/admin"
  ? "admin-dashboard"
  : currentPath.split("/").pop() || "dashboard";
  document.querySelectorAll(".sidebar__link, .sidebar__user").forEach(link => {
    if (link.dataset.page === currentPage) link.classList.add("is-active");
  });

  // ---------- Populate user avatar/name from session ----------
  const user = await Losub.requireUser();
  if (!user) return;
  const firstName = user.fullname?.split(" ")[0] || "Account";
  const initial = (user.fullname?.charAt(0) || "?").toUpperCase();
  document.querySelectorAll("[data-user-name]").forEach(el => el.textContent = firstName);
  document.querySelectorAll("[data-user-initial]").forEach(el => el.textContent = initial);

  // ---------- Global in-app notifications (bell dot + live toast) ----------
  initLiveNotifications(user);
}

function getSafeNotifLink(link) {
  if (typeof link !== "string") return null;
  const trimmed = link.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

function showLiveNotifToast(notif) {
  let stack = document.getElementById("losubLiveNotifStack");
  if (!stack) {
    stack = document.createElement("div");
    stack.id = "losubLiveNotifStack";
    stack.className = "live-notif-stack";
    stack.setAttribute("aria-live", "polite");
    document.body.appendChild(stack);
  }

  const card = document.createElement("div");
  card.className = "live-notif-toast";
  card.setAttribute("role", "status");

  const body = document.createElement("div");
  body.className = "live-notif-toast__body";

  const title = document.createElement("strong");
  title.className = "live-notif-toast__title";
  title.textContent = notif.type === "group_link"
    ? "Plan invite update"
    : notif.type === "group_message"
      ? "New group message"
      : notif.type === "payment"
        ? "Payment alert"
        : notif.type === "wallet"
          ? "Wallet update"
          : "New notification";

  const text = document.createElement("p");
  text.className = "live-notif-toast__text";
  text.textContent = notif.text || "You have a new update on Losub.";

  body.append(title, text);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "live-notif-toast__close";
  closeBtn.setAttribute("aria-label", "Dismiss notification");
  closeBtn.textContent = "\u00d7";

  card.append(body, closeBtn);

  let timer = null;
  const dismiss = () => {
    clearTimeout(timer);
    card.classList.add("is-leaving");
    setTimeout(() => card.remove(), 220);
  };

  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    dismiss();
  });

  const safeHref = getSafeNotifLink(notif.link);
  if (safeHref) {
    card.classList.add("is-clickable");
    card.addEventListener("click", () => {
      dismiss();
      window.location.href = safeHref;
    });
  }

  stack.prepend(card);
  timer = setTimeout(dismiss, 6500);
}

function ensureBellDot() {
  const existing = document.getElementById("bellDot");
  if (existing) return existing;

  const bell = document.querySelector(
    '.topbar__bell[aria-label="Notifications"], .topbar__bell[aria-label="Alerts"]'
  );
  if (!bell) return null;

  const dot = document.createElement("span");
  dot.className = "topbar__bell-dot";
  dot.id = "bellDot";
  dot.hidden = true;
  bell.appendChild(dot);
  return dot;
}

async function initLiveNotifications(user) {
  if (!window.Losub?.client || !user?.id || window.__losubLiveNotifInit) return;
  window.__losubLiveNotifInit = true;

  const POLL_MS = 30000;
  let lastSeenId = null;
  let pollTimer = null;
  let inFlight = false;

  const setBellDot = (hasUnread) => {
    const dot = ensureBellDot();
    if (dot) dot.hidden = !hasUnread;
  };

  async function checkUnread(showToastForNew = false) {
    if (inFlight) return;
    inFlight = true;
    try {
      const { data, error } = await Losub.client
        .from("notifications")
        .select("id,text,type,link,read")
        .eq("read", false)
        .order("id", { ascending: false })
        .limit(5);
      if (error) return;

      const rows = data || [];
      setBellDot(rows.length > 0);

      const maxId = rows.reduce((m, r) => (r.id > m ? r.id : m), 0);
      if (lastSeenId === null) {
        // Seed on first load without popping up existing unread notifications.
        lastSeenId = maxId;
        return;
      }

      if (showToastForNew) {
        const fresh = rows.filter(r => r.id > lastSeenId).sort((a, b) => a.id - b.id);
        fresh.slice(-3).forEach(row => showLiveNotifToast(row));
      }
      if (maxId > lastSeenId) lastSeenId = maxId;
    } catch {
      // Ignore transient network errors during background polling.
    } finally {
      inFlight = false;
    }
  }

  function stopPolling() {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    if (document.visibilityState === "visible") {
      pollTimer = setInterval(() => {
        if (document.visibilityState === "visible") checkUnread(true);
      }, POLL_MS);
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkUnread(true);
      startPolling();
    } else {
      stopPolling();
    }
  });

  window.LosubNotifications = {
    refresh: () => checkUnread(false),
    setUnread: setBellDot,
  };

  ensureBellDot();
  await checkUnread(false);
  startPolling();
}
window.initAppShell = initAppShell;