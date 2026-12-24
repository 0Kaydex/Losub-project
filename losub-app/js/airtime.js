document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser();
  if (!user) return;

  const NETWORK_META = {
    mtn: { label: "MTN", color: "#FFC800" },
    glo: { label: "Glo", color: "#3DAE2B" },
    airtel: { label: "Airtel", color: "#E30513" },
    "9mobile": { label: "9mobile", color: "#00A651" },
  };
  const RECENTS_KEY = `losub_recent_topups_${user.id}`;
  const MAX_RECENTS = 4;

  let currentType = "airtime";
  let currentNetwork = "mtn";
  let currentDuration = "all";
  let selectedAmount = null;
  let selectedDataPlan = null;
  const dataPlansCache = {};

  const fmt = (n) => `₦${Number(n || 0).toLocaleString()}`;
  const messageBox = document.getElementById("airtimeMessage");
  const phoneInput = document.getElementById("phoneNumber");
  const amountInput = document.getElementById("airtimeAmount");
  const reviewBtn = document.getElementById("reviewBtn");

  // Confirmation modal elements
  const confirmOverlay = document.getElementById("confirmModalOverlay");
  const confirmCloseBtn = document.getElementById("confirmModalClose");
  const cancelConfirmBtn = document.getElementById("cancelConfirmBtn");
  const confirmBuyBtn = document.getElementById("confirmBuyBtn");

  function showMessage(text, type = "error") {
    messageBox.textContent = text;
    messageBox.className = `airtime-message airtime-message--${type}`;
    messageBox.hidden = false;
  }

  function hideMessage() {
    messageBox.hidden = true;
  }

  // ---------- Live wallet balance pill ----------
  async function loadWalletBalance() {
    try {
      const data = await Losub.rpc("wallet_summary");
      const pill = document.getElementById("walletBalancePill");
      const val = document.getElementById("walletBalanceVal");
      if (pill && val && typeof data?.balance === "number") {
        val.textContent = fmt(data.balance);
        pill.hidden = false;
      }
    } catch {
      // Non-blocking: balance pill stays hidden if summary fails
    }
  }

  // ---------- Recent 4 numbers (localStorage per user) ----------
  function getRecents() {
    try {
      const raw = localStorage.getItem(RECENTS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item) => item && /^0\d{10}$/.test(item.phone) && NETWORK_META[item.network])
        .slice(0, MAX_RECENTS);
    } catch {
      return [];
    }
  }

  function saveRecent(phone, network) {
    if (!/^0\d{10}$/.test(phone) || !NETWORK_META[network]) return;
    const next = [
      { phone, network },
      ...getRecents().filter((item) => item.phone !== phone),
    ].slice(0, MAX_RECENTS);
    try {
      localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
    renderRecents();
  }

  function renderRecents() {
    const section = document.getElementById("recentNumbersSection");
    const grid = document.getElementById("recentNumbersGrid");
    const recents = getRecents();

    if (!recents.length) {
      section.hidden = true;
      grid.textContent = "";
      return;
    }

    section.hidden = false;
    grid.textContent = "";

    recents.forEach((entry) => {
      const meta = NETWORK_META[entry.network];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "recent-chip";

      const phoneSpan = document.createElement("span");
      phoneSpan.className = "recent-chip__phone";
      phoneSpan.textContent = entry.phone;

      const provSpan = document.createElement("span");
      provSpan.className = "recent-chip__provider";
      provSpan.style.setProperty("--provider-color", meta.color);

      const dot = document.createElement("span");
      dot.className = "recent-chip__dot";
      dot.setAttribute("aria-hidden", "true");

      provSpan.append(dot, document.createTextNode(meta.label));
      btn.append(phoneSpan, provSpan);

      btn.addEventListener("click", () => {
        phoneInput.value = entry.phone;
        selectNetwork(entry.network);
        hideMessage();
      });

      grid.append(btn);
    });
  }

  document.getElementById("clearRecentsBtn").addEventListener("click", () => {
    try {
      localStorage.removeItem(RECENTS_KEY);
    } catch {
      // Ignore storage errors
    }
    renderRecents();
  });

  // ---------- Network selection ----------
  function selectNetwork(network) {
    if (!NETWORK_META[network]) return;
    currentNetwork = network;
    document.querySelectorAll(".network-chip").forEach((c) => {
      c.classList.toggle("is-active", c.dataset.network === network);
    });
    document.getElementById("phoneNetworkBadge").textContent = NETWORK_META[network].label;
    selectedDataPlan = null;
    updateReviewButton();
    if (currentType === "data") loadDataPlans(currentNetwork);
  }

  document.getElementById("networkGrid").addEventListener("click", (e) => {
    const chip = e.target.closest(".network-chip");
    if (!chip) return;
    hideMessage();
    selectNetwork(chip.dataset.network);
  });

  // ---------- Type toggle (Airtime / Data) ----------
  document.querySelectorAll(".airtime-type-toggle__btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".airtime-type-toggle__btn").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      currentType = btn.dataset.type;
      document.getElementById("airtimeSection").hidden = currentType !== "airtime";
      document.getElementById("dataSection").hidden = currentType !== "data";
      selectedAmount = null;
      selectedDataPlan = null;
      amountInput.value = "";
      document.querySelectorAll(".amount-chip").forEach((c) => c.classList.remove("is-active"));
      hideMessage();
      updateReviewButton();
      if (currentType === "data") loadDataPlans(currentNetwork);
    });
  });

  // ---------- Amount quick-select (airtime) ----------
  document.querySelectorAll(".amount-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".amount-chip").forEach((c) => c.classList.remove("is-active"));
      chip.classList.add("is-active");
      selectedAmount = Number(chip.dataset.amount);
      amountInput.value = selectedAmount;
      hideMessage();
      updateReviewButton();
    });
  });

  amountInput.addEventListener("input", (e) => {
    selectedAmount = Number(e.target.value) || null;
    document.querySelectorAll(".amount-chip").forEach((c) => c.classList.remove("is-active"));
    updateReviewButton();
  });

  // ---------- Data duration classification & tabs ----------
  function classifyPlanDuration(plan) {
    const text = `${plan?.name || ""} ${plan?.code || ""}`.toLowerCase();
    if (/\b(daily|night|hr|hrs|hour|1\s*day|2\s*days?|3\s*days?|4\s*days?|5\s*days?|6\s*days?)\b/.test(text)) {
      return "daily";
    }
    if (/\b(weekly|week|wk|wks|7\s*days?|14\s*days?)\b/.test(text)) {
      return "weekly";
    }
    if (/\b(monthly|month|mth|mths|28\s*days?|30\s*days?|60\s*days?|90\s*days?|120\s*days?|180\s*days?|365\s*days?|yearly|year)\b/.test(text)) {
      return "monthly";
    }
    // Default unclassified provider bundles into monthly so nothing is hidden
    return "monthly";
  }

  document.getElementById("dataDurationTabs").addEventListener("click", (e) => {
    const tab = e.target.closest(".duration-tab");
    if (!tab) return;
    currentDuration = tab.dataset.duration;
    document.querySelectorAll(".duration-tab").forEach((t) => {
      const active = t === tab;
      t.classList.toggle("is-active", active);
      t.setAttribute("aria-selected", String(active));
    });
    if (dataPlansCache[currentNetwork]) {
      renderDataPlans(dataPlansCache[currentNetwork]);
    }
  });

  async function loadDataPlans(network) {
    const list = document.getElementById("dataPlanList");

    if (dataPlansCache[network]) {
      renderDataPlans(dataPlansCache[network]);
      return;
    }

    list.textContent = "";
    const loading = document.createElement("p");
    loading.className = "airtime-loading";
    loading.textContent = "Loading plans…";
    list.append(loading);

    try {
      const data = await Losub.invoke(`gsubz/data-plans?network=${encodeURIComponent(network)}`, { method: "GET" });

      if (!Array.isArray(data.plans)) {
        loading.textContent = "No plans available for this network right now.";
        return;
      }

      dataPlansCache[network] = data.plans;
      renderDataPlans(data.plans);
    } catch (error) {
      Losub.showError(error);
      loading.textContent = error.message || "Couldn't load plans.";
    }
  }

  function renderDataPlans(plans) {
    const list = document.getElementById("dataPlanList");
    list.textContent = "";

    if (!plans || !plans.length) {
      const empty = document.createElement("p");
      empty.className = "airtime-loading";
      empty.textContent = "No plans available for this network right now.";
      list.append(empty);
      selectedDataPlan = null;
      updateReviewButton();
      return;
    }

    const groups = {
      daily: { label: "Daily plans", badge: "Daily", items: [] },
      weekly: { label: "Weekly plans", badge: "Weekly", items: [] },
      monthly: { label: "Monthly plans", badge: "Monthly", items: [] },
    };

    plans.forEach((plan) => {
      const bucket = classifyPlanDuration(plan);
      groups[bucket].items.push(plan);
    });

    const visibleKeys = currentDuration === "all"
      ? ["daily", "weekly", "monthly"]
      : [currentDuration];

    let renderedAny = false;

    visibleKeys.forEach((key) => {
      const group = groups[key];
      if (!group || !group.items.length) return;
      renderedAny = true;

      const section = document.createElement("div");
      const title = document.createElement("div");
      title.className = "data-group__title";
      title.textContent = `${group.label} (${group.items.length})`;

      const grid = document.createElement("div");
      grid.className = "data-group__grid";

      group.items.forEach((p) => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "data-plan-item";
        if (selectedDataPlan && selectedDataPlan.code === p.code && selectedDataPlan.serviceID === p.serviceID) {
          card.classList.add("is-active");
        }

        const left = document.createElement("div");
        const nameEl = document.createElement("div");
        nameEl.className = "data-plan-item__name";
        nameEl.textContent = String(p.name ?? "");

        const badgeEl = document.createElement("span");
        badgeEl.className = "data-plan-item__badge";
        badgeEl.textContent = group.badge;
        left.append(nameEl, badgeEl);

        const priceEl = document.createElement("span");
        priceEl.className = "data-plan-item__price";
        priceEl.textContent = fmt(p.price || 0);

        card.append(left, priceEl);
        card.addEventListener("click", () => {
          list.querySelectorAll(".data-plan-item").forEach((el) => el.classList.remove("is-active"));
          card.classList.add("is-active");
          selectedDataPlan = p;
          hideMessage();
          updateReviewButton();
        });

        grid.append(card);
      });

      section.append(title, grid);
      list.append(section);
    });

    if (!renderedAny) {
      const empty = document.createElement("p");
      empty.className = "airtime-loading";
      empty.textContent = `No ${currentDuration} plans available for ${NETWORK_META[currentNetwork].label}.`;
      list.append(empty);
    }

    updateReviewButton();
  }

  function updateReviewButton() {
    const total = currentType === "airtime" ? (selectedAmount || 0) : (selectedDataPlan?.price || 0);
    reviewBtn.textContent = total > 0 ? `Continue · ${fmt(total)}` : "Continue";
  }

  // ---------- Confirmation Modal ----------
  function openConfirmModal(phone) {
    const total = currentType === "airtime" ? selectedAmount : selectedDataPlan.price;
    document.getElementById("confirmTypeBadge").textContent =
      currentType === "airtime" ? "Airtime top-up" : "Data bundle";
    document.getElementById("confirmNetwork").textContent = NETWORK_META[currentNetwork].label;
    document.getElementById("confirmPhone").textContent = phone;

    const planRow = document.getElementById("confirmPlanRow");
    if (currentType === "data" && selectedDataPlan) {
      document.getElementById("confirmPlanName").textContent = selectedDataPlan.name;
      planRow.hidden = false;
    } else {
      planRow.hidden = true;
    }

    document.getElementById("confirmTotal").textContent = fmt(total);
    confirmBuyBtn.textContent = `Buy now · ${fmt(total)}`;
    confirmOverlay.hidden = false;
  }

  function closeConfirmModal() {
    if (confirmBuyBtn.disabled) return;
    confirmOverlay.hidden = true;
  }

  confirmCloseBtn.addEventListener("click", closeConfirmModal);
  cancelConfirmBtn.addEventListener("click", closeConfirmModal);
  confirmOverlay.addEventListener("click", (e) => {
    if (e.target === confirmOverlay) closeConfirmModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !confirmOverlay.hidden) closeConfirmModal();
  });

  // ---------- Step 1: Validate & Open Confirmation Popup ----------
  reviewBtn.addEventListener("click", () => {
    hideMessage();
    const phone = phoneInput.value.replace(/\s+/g, "").trim();

    if (!/^0\d{10}$/.test(phone)) {
      showMessage("Enter a valid 11-digit phone number (e.g. 08012345678).");
      return;
    }

    if (currentType === "airtime" && (!selectedAmount || selectedAmount < 50)) {
      showMessage("Enter or select an airtime amount (minimum ₦50).");
      return;
    }

    if (currentType === "data" && !selectedDataPlan) {
      showMessage("Choose a data plan.");
      return;
    }

    if (currentType === "data" && !selectedDataPlan.serviceID) {
      showMessage("This data plan is missing its provider service. Reload the plans and try again.");
      return;
    }

    openConfirmModal(phone);
  });

  // ---------- Step 2: Confirm & Execute Purchase ----------
  confirmBuyBtn.addEventListener("click", async () => {
    const phone = phoneInput.value.replace(/\s+/g, "").trim();
    const body = currentType === "airtime"
      ? { network: currentNetwork, phone, amount: selectedAmount }
      : {
          network: currentNetwork,
          phone,
          serviceID: selectedDataPlan.serviceID,
          variation_code: selectedDataPlan.code,
        };

    confirmBuyBtn.disabled = true;
    cancelConfirmBtn.disabled = true;
    confirmBuyBtn.textContent = "Processing…";

    try {
      const data = await Losub.invoke(`gsubz/${currentType}`, { body });
      saveRecent(phone, currentNetwork);
      confirmBuyBtn.disabled = false;
      cancelConfirmBtn.disabled = false;
      closeConfirmModal();

      if (data.pending) {
        showMessage(data.error || `Purchase pending. Reference: ${data.reference}`);
        loadWalletBalance();
        return;
      }

      showMessage(data.message || "Purchase successful.", "success");
      selectedAmount = null;
      selectedDataPlan = null;
      amountInput.value = "";
      document.querySelectorAll(".amount-chip, .data-plan-item").forEach((c) => c.classList.remove("is-active"));
      updateReviewButton();
      loadWalletBalance();
    } catch (error) {
      confirmBuyBtn.disabled = false;
      cancelConfirmBtn.disabled = false;
      closeConfirmModal();
      showMessage(error.message || "Purchase failed. Please try again.");
    }
  });

  renderRecents();
  loadWalletBalance();
  updateReviewButton();
});
