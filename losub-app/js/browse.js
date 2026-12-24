 document.addEventListener("DOMContentLoaded", async () => {
   const user = await Losub.requireUser();
   if (!user) return;

  const fmt = n => `₦${n.toLocaleString()}`;
  let searchTerm = "";
  let activeCategory = "all";
  let catalogPlans = [];
  let openGroups = [];
  let myGroups = [];
  let activePlan = null;   // plan selected in the "become manager" modal
  let activeUnmanagedPlan = null;
  let walletBalance = 0;

  function escapeHtml(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
  }

  const categoryKeywords = {
    video: ["netflix", "disney", "prime", "showmax", "hulu", "max", "crunchyroll", "youtube"],
    music: ["spotify", "apple music", "tidal", "deezer", "audiomack", "boomplay"],
    productivity: ["capcut", "notion", "canva", "microsoft", "google", "adobe", "grammarly", "chatgpt"],
    security: ["nordvpn", "expressvpn", "surfshark", "vpn", "1password", "bitwarden"],
  };

  // A catalog plan with no open (joinable) group becomes a "become manager" card.
  function getDisplayItems() {
    const managedOpenGroups = openGroups.filter(g => g.kind !== "login");
    const items = managedOpenGroups.map(g => ({
      kind: "join",
      planKind: g.kind || "managed",
      planId: g.planId,
      groupId: g.id,
      name: g.plan,
      logo: g.logo,
      color: g.color,
      price: g.yourPrice,
      soloPrice: g.soloPrice,
      seatsFilled: g.seatsFilled,
      seatsTotal: g.seatsTotal,
    }));

    const openPlanIds = new Set(managedOpenGroups.map(g => g.planId));
    catalogPlans.forEach(p => {
      if (p.kind === "login") {
        items.push({
          kind: "unmanaged",
          planKind: p.kind || "managed",
          planId: p.id,
          name: p.name,
          logo: p.logo,
          color: p.color,
          soloPrice: p.solo_price,
          // Fallback estimate only for the rare plan with no seat price configured yet.
          pricePerSeat: p.price_per_seat ?? Math.round(p.solo_price / 4),
        });
      } else if (!openPlanIds.has(p.id)) {
        items.push({
          kind: "manager",
          planKind: p.kind || "managed",
          planId: p.id,
          name: p.name,
          logo: p.logo,
          color: p.color,
          soloPrice: p.solo_price,
          pricePerSeat: p.price_per_seat ?? Math.round(p.solo_price / 4),
        });
      }
    });

    return items;
  }

  function getVisibleItems() {
    const normalizedSearch = searchTerm.trim().toLowerCase();
    return getDisplayItems().filter(item => {
      const name = String(item.name || "").toLowerCase();
      const matchesSearch = !normalizedSearch || name.includes(normalizedSearch);
      const matchesCategory = activeCategory === "all"
        || (categoryKeywords[activeCategory] || []).some(keyword => name.includes(keyword));
      return matchesSearch && matchesCategory;
    });
  }

  function renderTopPlans() {
    const row = document.getElementById("newOffersRow");
    const featured = getDisplayItems().filter(i => i.kind === "join").slice(0, 8);

    row.innerHTML = featured.map(p => `
      <article class="offer-card">
        <img src="${escapeHtml(p.logo || fallbackLogo(p.name))}" alt="${escapeHtml(p.name)}" class="offer-card__logo" style="background:${escapeHtml((p.color || '#111827') + '1A')};" />
        <span class="offer-card__manager">${p.planKind === "login" ? "Managed by Losub" : "Member-managed"}</span>
        <span class="offer-card__plan">Shares <strong>${escapeHtml(p.name)}</strong></span>
        <div class="offer-card__contribution">
          <span class="offer-card__contribution-label">Your contribution</span>
          <span class="offer-card__contribution-value">${fmt(p.price)}<small>/mo</small></span>
        </div>
        <button type="button" class="offer-card__cta" data-group-id="${p.groupId}">Join</button>
      </article>
    `).join("");
  }

  function fallbackLogo(name) {
    return `https://cdn.simpleicons.org/${encodeURIComponent(String(name).toLowerCase().replace(/\s+/g, ""))}/6B7280`;
  }

  function renderPlanGrid() {
    const grid = document.getElementById("planGrid");
    const empty = document.getElementById("planEmpty");
    const visible = getVisibleItems();

    if (!visible.length) {
      grid.hidden = true;
      empty.hidden = false;
      return;
    }
    grid.hidden = false;
    empty.hidden = true;

    grid.innerHTML = visible.map(p => {
      const isManagerCard = p.kind === "manager";
      const isWaitlistCard = p.kind === "waitlist";
      const isUnmanagedCard = p.kind === "unmanaged";
      const isEmptyCard = isManagerCard || isWaitlistCard;
      const cta = isManagerCard
        ? `<button type="button" class="plan-card__cta plan-card__cta--full" data-plan-id="${p.planId}" data-become-manager="1">No group yet — Become manager</button>`
        : isWaitlistCard
          ? `<button type="button" class="plan-card__cta plan-card__cta--full" data-plan-id="${p.planId}" data-join-waitlist="1">No open group — Join waitlist</button>`
          : isUnmanagedCard
            ? `<button type="button" class="plan-card__cta" data-plan-id="${p.planId}" data-join-plan="1">Join</button>`
          : `<button type="button" class="plan-card__cta" data-group-id="${p.groupId}">Join</button>`;
      const seatsLine = isUnmanagedCard
        ? `Managed by Losub · Save ${fmt(p.soloPrice - p.pricePerSeat)}`
        : isEmptyCard
          ? (isWaitlistCard ? "No open group yet · Managed by Losub" : "No open group yet")
          : `${p.seatsFilled}/${p.seatsTotal} seats filled`;
      // Plans are always shown at the per-seat price members actually pay, never the solo price.
      const priceLine = isUnmanagedCard || isEmptyCard ? fmt(p.pricePerSeat) : fmt(p.price);

      return `
        <article class="plan-card ${isEmptyCard ? 'plan-card--full' : ''}">
          <img src="${escapeHtml(p.logo || fallbackLogo(p.name))}" alt="${escapeHtml(p.name)}" class="plan-card__icon" style="background:${escapeHtml((p.color || '#111827') + '1A')};" />
          <span class="plan-card__name">${escapeHtml(p.name)}</span>
          <span class="plan-card__seats">${seatsLine}</span>
          <div class="plan-card__bottom">
            <span class="plan-card__price">${priceLine}<small>/mo</small></span>
          </div>
          ${cta}
        </article>
      `;
    }).join("");
  }

  function renderAll() {
    renderTopPlans();
    renderPlanGrid();
  }

  // ---------- Search ----------
  document.getElementById("planSearch").addEventListener("input", (e) => {
    searchTerm = e.target.value;
    renderPlanGrid();
  });

  document.getElementById("categoryGrid").addEventListener("click", (e) => {
    const chip = e.target.closest(".category-chip");
    if (!chip) return;
    activeCategory = chip.dataset.cat || "all";
    document.querySelectorAll(".category-chip").forEach(c => c.classList.remove("is-active"));
    chip.classList.add("is-active");
    renderPlanGrid();
  });
  document.querySelector('.category-chip[data-cat="all"]').classList.add("is-active");

  // ---------- Join a group (real, instant wallet deduction) ----------
  async function joinGroup(groupId, btn) {
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Joining…";

    try {
      await Losub.rpc("join_group", { p_id: groupId });
      window.location.href = "/dashboard";
    } catch (error) {
      alert(error.message || "Couldn't join this group.");
      btn.disabled = false;
      btn.textContent = originalText;
    }
  }

  function handleGridClick(e) {
    const joinBtn = e.target.closest("[data-group-id]");
    if (joinBtn) {
      const group = openGroups.find(g => String(g.id) === String(joinBtn.dataset.groupId));
      const alreadyMember = group && myGroups.some(g =>
        g.kind !== "login" && String(g.planId) === String(group.planId)
      );
      if (alreadyMember) {
        alert("You are already a member of this plan.");
        return;
      }
      joinGroup(joinBtn.dataset.groupId, joinBtn);
      return;
    }
    const waitlistBtn = e.target.closest("[data-join-waitlist]");
    if (waitlistBtn) {
      const originalText = waitlistBtn.textContent;
      waitlistBtn.disabled = true;
      waitlistBtn.textContent = "Joining waitlist…";
      Losub.rpc("join_waitlist", { p_plan_id: waitlistBtn.dataset.planId })
        .then(result => {
          alert(result.message || "You're on the waitlist.");
          window.location.href = "/dashboard";
        })
        .catch(error => {
          alert(error.message || "Couldn't join the waitlist.");
          waitlistBtn.disabled = false;
          waitlistBtn.textContent = originalText;
        });
      return;
    }
    const unmanagedJoinBtn = e.target.closest("[data-join-plan]");
    if (unmanagedJoinBtn) {
      const plan = catalogPlans.find(p => String(p.id) === unmanagedJoinBtn.dataset.planId);
      if (plan) openUnmanagedJoinModal(plan);
      return;
    }
    const managerBtn = e.target.closest("[data-become-manager]");
    if (managerBtn) {
      const plan = catalogPlans.find(p => String(p.id) === managerBtn.dataset.planId);
      const alreadyMember = plan && myGroups.some(g =>
        g.kind !== "login" && String(g.planId) === String(plan.id)
      );
      if (alreadyMember) {
        alert("You are already a member of this plan.");
        return;
      }
      if (plan) openManagerModal(plan);
    }
  }

  document.getElementById("newOffersRow").addEventListener("click", handleGridClick);
  document.getElementById("planGrid").addEventListener("click", handleGridClick);

  // ---------- Unmanaged plan join confirmation ----------
  function openUnmanagedJoinModal(plan) {
    const alreadyMember = myGroups.some(g =>
      g.kind === "login" && String(g.planId) === String(plan.id)
    );
    if (alreadyMember) {
      alert("You are already a member of this plan.");
      return;
    }

    activeUnmanagedPlan = plan;
    const price = plan.price_per_seat ?? Math.round(plan.solo_price / 4);
    document.getElementById("unmanagedJoinPlanName").textContent = plan.name;
    document.getElementById("unmanagedJoinPrice").textContent = fmt(price);
    document.getElementById("unmanagedJoinBalance").textContent = fmt(walletBalance);
    const lowBalance = walletBalance < price;
    document.getElementById("unmanagedJoinFundLink").hidden = !lowBalance;
    document.getElementById("confirmUnmanagedJoin").disabled = lowBalance;
    document.getElementById("unmanagedJoinOverlay").hidden = false;
  }

  function closeUnmanagedJoinModal() {
    document.getElementById("unmanagedJoinOverlay").hidden = true;
    activeUnmanagedPlan = null;
  }

  document.getElementById("unmanagedJoinClose").addEventListener("click", closeUnmanagedJoinModal);
  document.getElementById("cancelUnmanagedJoin").addEventListener("click", closeUnmanagedJoinModal);
  document.getElementById("unmanagedJoinOverlay").addEventListener("click", (e) => {
    if (e.target.id === "unmanagedJoinOverlay") closeUnmanagedJoinModal();
  });
  document.getElementById("confirmUnmanagedJoin").addEventListener("click", async () => {
    if (!activeUnmanagedPlan) return;
    const btn = document.getElementById("confirmUnmanagedJoin");
    btn.disabled = true;
    btn.textContent = "Joining…";
    try {
      const result = await Losub.rpc("join_plan", { p_plan_id: activeUnmanagedPlan.id });
      window.location.href = `/groups?id=${encodeURIComponent(result.id)}`;
    } catch (error) {
      alert(error.message || "Couldn't join this plan.");
      btn.disabled = false;
      btn.textContent = "Join and pay";
    }
  });

   // ---------- Manager offer modal (real — creates a group) ----------
  function openManagerModal(plan) {
    activePlan = plan;
    // Managers pay 50% of the per-seat price for taking on the group, not the full seat price.
    const perSeat = plan.price_per_seat ?? Math.round(plan.solo_price / 4);
    document.getElementById("modalPlanName").textContent = plan.name;
    document.getElementById("modalManagerPrice").textContent = fmt(Math.round(perSeat / 2));
    document.getElementById("managerModalOverlay").hidden = false;
  }

  function closeManagerModal() {
    document.getElementById("managerModalOverlay").hidden = true;
    activePlan = null;
  }

  document.getElementById("modalClose").addEventListener("click", closeManagerModal);
  document.getElementById("managerModalOverlay").addEventListener("click", (e) => {
    if (e.target.id === "managerModalOverlay") closeManagerModal();
  });

  document.getElementById("acceptManagerOffer").addEventListener("click", async () => {
    if (!activePlan) return;
    const btn = document.getElementById("acceptManagerOffer");
    btn.disabled = true;
    btn.textContent = "Creating group…";

    try {
      await Losub.rpc("create_group", { p_plan_id: activePlan.id });
      window.location.href = "/dashboard";
    } catch (error) {
      alert(error.message || "Couldn't create the group.");
      btn.disabled = false;
      btn.textContent = "Accept and continue";
    }
  });

  document.getElementById("declineManagerOffer").addEventListener("click", () => {
    if (!activePlan) return;
    const planId = activePlan.id;
    Losub.rpc("join_waitlist", { p_plan_id: planId })
      .then(result => {
        closeManagerModal();
        alert(result.message || "You're on the waitlist.");
        window.location.href = "/dashboard";
      })
      .catch(error => alert(error.message || "Couldn't join the waitlist."));
  });

  // ---------- FAQ accordion ----------
  document.querySelectorAll(".faq-item__question").forEach(btn => {
    btn.addEventListener("click", () => {
      const item = btn.closest(".faq-item");
      const isOpen = item.classList.contains("is-open");
      document.querySelectorAll(".faq-item").forEach(i => {
        i.classList.remove("is-open");
        i.querySelector(".faq-item__question").setAttribute("aria-expanded", "false");
      });
      if (!isOpen) {
        item.classList.add("is-open");
        btn.setAttribute("aria-expanded", "true");
      }
    });
  });

  // ---------- Load real data ----------
  async function loadData() {
    try {
      const [plansData, groupsData, walletData, myGroupsData] = await Promise.all([
        Losub.rpc("list_plans"),
        Losub.rpc("browse_groups"),
        Losub.rpc("wallet_summary"),
        Losub.rpc("get_my_groups"),
      ]);

      catalogPlans = plansData.plans || [];
      openGroups = groupsData.groups || [];
      walletBalance = walletData.balance || 0;
      myGroups = myGroupsData.groups || [];
    } catch (error) {
      Losub.showError(error);
      catalogPlans = [];
      openGroups = [];
      walletBalance = 0;
      myGroups = [];
    }
    renderAll();
  }

  loadData();
});