document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser();
  if (!user) return;

  const params = new URLSearchParams(window.location.search);
  const groupId = params.get("id");

  if (!groupId) {
    window.location.href = "/dashboard";
    return;
  }

  const statusLabel = { paid: "Paid", pending: "Pending", defaulted: "Defaulted" };
  const fmt = n => `₦${n.toLocaleString()}`;

  function escapeHtml(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
  }

  async function loadGroupNotifications() {
    // Notifications aren't tied to a specific group yet, so this shows your
    // most recent notifications generally rather than filtered to this group.
    const list = document.getElementById("groupNotifList");
    const empty = document.getElementById("groupNotifEmpty");
    try {
      const { data, error } = await Losub.client.from("notifications")
        .select("id,text,type,link,read,created_at")
        .order("created_at", { ascending: false }).limit(3);
      if (error) throw error;
      const recent = data || [];

      if (!recent.length) {
        list.hidden = true;
        empty.hidden = false;
        return;
      }
      list.hidden = false;
      empty.hidden = true;
      list.innerHTML = recent.map(n => `
        <li class="notif-item ${n.read ? 'is-read' : ''}">
          <span class="notif-item__dot"></span>
          <div class="notif-item__body">
            <p>${n.link ? `<a href="${escapeHtml(n.link)}" target="_blank" rel="noopener">${escapeHtml(n.text)}</a>` : escapeHtml(n.text)}</p>
          </div>
        </li>
      `).join("");
    } catch (error) {
      Losub.showError(error);
      list.hidden = true;
      empty.hidden = false;
    }
  }

  try {
    const g = await Losub.rpc("get_group", { p_id: groupId });

    document.getElementById("planDot").style.background = g.color || "#6B7280";
    document.getElementById("planName").textContent = g.plan;
    document.getElementById("planSeats").textContent = `${g.seatsFilled}/${g.seatsTotal} seats filled`;

    const statusEl = document.getElementById("paymentStatus");
    statusEl.textContent = statusLabel[g.paymentStatus] || g.paymentStatus || "—";
    statusEl.classList.add(`status-pill--${g.paymentStatus || "paid"}`);

    document.getElementById("nextPaymentDate").textContent = LosubDate.formatDate(g.nextPaymentDate);
    document.getElementById("yourPrice").textContent = fmt(g.yourPrice);

    document.getElementById("soloPrice").textContent = fmt(g.soloPrice);
    document.getElementById("miniYourPrice").textContent = fmt(g.yourPrice);
    document.getElementById("miniSaved").textContent = fmt(g.soloPrice - g.yourPrice);

    const isUnmanaged = g.kind === "login";
    if (isUnmanaged) {
      document.getElementById("managerSectionTitle").textContent = "Managed by Losub";
      document.getElementById("managerName").textContent = "Managed by Losub";
      document.getElementById("managerInitial").textContent = "L";
      document.getElementById("managerMeta").textContent = "No account manager";
      document.getElementById("managerNote").textContent =
        "This is an unmanaged plan — Losub holds the shared account login and every member pays the full seat price.";
    } else {
      document.getElementById("managerName").textContent = g.manager;
      document.getElementById("managerInitial").textContent = g.manager.charAt(0);
    }
    document.getElementById("messageGroupLink").href = `/messages?group=${groupId}`;

    if (isUnmanaged) {
      document.getElementById("accessPanel").hidden = false;
      const linkOut = document.getElementById("accessLinkOut");
      const detailsText = document.getElementById("accessDetailsText");
      const copyBtn = document.getElementById("copyAccessDetailsBtn");
      document.getElementById("accessPanelTitle").textContent = "Login details";
      if (g.loginPending) {
        document.getElementById("accessPanelNote").textContent =
          "Your login details are being prepared. We'll notify you as soon as they're ready.";
        detailsText.hidden = true;
        copyBtn.hidden = true;
        linkOut.hidden = true;
      } else if (g.accessLink) {
        document.getElementById("accessPanelNote").textContent =
          "Keep these shared account login details private. They are only visible while your payment is up to date.";
        detailsText.textContent = g.accessLink;
        detailsText.hidden = false;
        copyBtn.hidden = false;
        copyBtn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(g.accessLink);
            copyBtn.textContent = "Copied!";
            setTimeout(() => { copyBtn.textContent = "Copy login details"; }, 1800);
          } catch {
            alert("Select the text above and copy it.");
          }
        });
        const isHttpUrl = /^https?:\/\/\S+$/i.test(g.accessLink.trim());
        if (isHttpUrl) {
          linkOut.href = g.accessLink.trim();
          linkOut.hidden = false;
        } else {
          linkOut.hidden = true;
        }
      }
    } else if (g.accessLink) {
      document.getElementById("accessPanel").hidden = false;
      const linkOut = document.getElementById("accessLinkOut");
      linkOut.href = g.accessLink;
      linkOut.hidden = false;
    }

    loadGroupNotifications();

    // Managers don't get a "leave" button here — that's not built yet (backend rejects it too).
    const leaveBtn = document.getElementById("leaveGroupBtn");
    if (g.yourRole === "manager") {
      leaveBtn.closest("section").hidden = true;
    } else {
      leaveBtn.addEventListener("click", async () => {
        if (!confirm(`Leave your ${g.plan} group? This frees your seat for someone else.`)) return;

        leaveBtn.disabled = true;
        leaveBtn.textContent = "Leaving…";

        try {
          await Losub.rpc("leave_group", { p_id: groupId });
          window.location.href = "/dashboard";
        } catch (error) {
          alert(error.message || "Couldn't leave the group.");
          leaveBtn.disabled = false;
          leaveBtn.textContent = "Leave this group";
        }
      });
    }
  } catch (error) {
    Losub.showError(error);
    document.getElementById("planName").textContent = "Couldn't load this group";
  }
});