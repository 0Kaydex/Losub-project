document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser();
  if (!user) return;

  let currentType = "airtime";
  let currentNetwork = "mtn";
  let selectedAmount = null;
  let selectedDataPlan = null; // { variationCode, name, price }
  const dataPlansCache = {}; // network -> plans[]

  const fmt = n => `₦${n.toLocaleString()}`;
  const messageBox = document.getElementById("airtimeMessage");
  const buyBtn = document.getElementById("buyBtn");

  function showMessage(text, type = "error") {
    messageBox.textContent = text;
    messageBox.className = `airtime-message airtime-message--${type}`;
    messageBox.hidden = false;
  }

  function hideMessage() {
    messageBox.hidden = true;
  }

  // ---------- Type toggle ----------
  document.querySelectorAll(".airtime-type-toggle__btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".airtime-type-toggle__btn").forEach(b => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      currentType = btn.dataset.type;
      document.getElementById("airtimeSection").hidden = currentType !== "airtime";
      document.getElementById("dataSection").hidden = currentType !== "data";
      document.getElementById("summaryType").textContent = currentType === "airtime" ? "Airtime" : "Data";
      selectedAmount = null;
      selectedDataPlan = null;
      hideMessage();
      if (currentType === "data") loadDataPlans(currentNetwork);
      updateSummary();
    });
  });

  // ---------- Network selector ----------
  document.getElementById("networkGrid").addEventListener("click", (e) => {
    const chip = e.target.closest(".network-chip");
    if (!chip) return;
    document.querySelectorAll(".network-chip").forEach(c => c.classList.remove("is-active"));
    chip.classList.add("is-active");
    currentNetwork = chip.dataset.network;
    document.getElementById("summaryNetwork").textContent = chip.textContent;
    selectedDataPlan = null;
    hideMessage();
    if (currentType === "data") loadDataPlans(currentNetwork);
    updateSummary();
  });

  // ---------- Amount quick-select (airtime) ----------
  document.querySelectorAll(".amount-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".amount-chip").forEach(c => c.classList.remove("is-active"));
      chip.classList.add("is-active");
      selectedAmount = Number(chip.dataset.amount);
      document.getElementById("airtimeAmount").value = selectedAmount;
      updateSummary();
    });
  });

  document.getElementById("airtimeAmount").addEventListener("input", (e) => {
    selectedAmount = Number(e.target.value) || null;
    document.querySelectorAll(".amount-chip").forEach(c => c.classList.remove("is-active"));
    updateSummary();
  });

  async function loadDataPlans(network) {
    const list = document.getElementById("dataPlanList");

    if (dataPlansCache[network]) {
      renderDataPlans(dataPlansCache[network]);
      return;
    }

    list.innerHTML = '<p class="airtime-loading">Loading plans…</p>';

    try {
      const data = await Losub.invoke(`gsubz/data-plans?network=${encodeURIComponent(network)}`, { method: "GET" });

      if (!Array.isArray(data.plans)) {
        list.innerHTML = '<p class="airtime-loading">No plans available for this network right now.</p>';
        return;
      }

      dataPlansCache[network] = data.plans;
      renderDataPlans(data.plans);
    } catch (error) {
      Losub.showError(error);
      list.innerHTML = `<p class="airtime-loading">${error.message || "Couldn't load plans."}</p>`;
    }
  }

  function renderDataPlans(plans) {
    const list = document.getElementById("dataPlanList");

    if (!plans || !plans.length) {
      list.innerHTML = '<p class="airtime-loading">No plans available for this network right now.</p>';
      selectedDataPlan = null;
      updateSummary();
      return;
    }

    list.innerHTML = plans.map((p, index) => `
      <div class="data-plan-item" data-code="${String(p.code ?? "").replace(/"/g, "&quot;")}" data-service="${String(p.serviceID ?? "").replace(/"/g, "&quot;")}" data-index="${index}">
        <div>
          <span class="data-plan-item__name">${String(p.name ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</span>
        </div>
        <span class="data-plan-item__price">₦${Number(p.price || 0).toLocaleString()}</span>
      </div>
    `).join("");

    list.querySelectorAll(".data-plan-item").forEach((item) => {
      item.addEventListener("click", () => {
        list.querySelectorAll(".data-plan-item").forEach(i => i.classList.remove("is-active"));
        item.classList.add("is-active");

        const index = Number(item.dataset.index);
        selectedDataPlan = plans[index] || null;
        updateSummary();
      });
    });

    selectedDataPlan = null;
    updateSummary();
  }

  // ---------- Phone number ----------
  document.getElementById("phoneNumber").addEventListener("input", (e) => {
    document.getElementById("summaryPhone").textContent = e.target.value || "—";
  });

  // ---------- Summary ----------
  function updateSummary() {
    // Airtime is charged at exact cost, no fee. Data plan prices already include the
    // service fee (backend returns the marked-up price for data), so no adjustment needed here.
    const total = currentType === "airtime" ? (selectedAmount || 0) : (selectedDataPlan?.price || 0);
    document.getElementById("summaryTotal").textContent = fmt(total);
  }

  // ---------- Purchase ----------
  buyBtn.addEventListener("click", async () => {
    hideMessage();
    const phone = document.getElementById("phoneNumber").value.trim();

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

    buyBtn.disabled = true;
    buyBtn.textContent = "Processing…";

    const body = currentType === "airtime"
      ? { network: currentNetwork, phone, amount: selectedAmount }
      : {
          network: currentNetwork,
          phone,
          serviceID: selectedDataPlan.serviceID,
          variation_code: selectedDataPlan.code,
        };

    try {
      const data = await Losub.invoke(`gsubz/${currentType}`, { body });
      if (data.pending) {
        showMessage(data.error || `Purchase pending. Reference: ${data.reference}`);
        return;
      }
      showMessage(data.message || "Purchase successful.", "success");
      selectedAmount = null;
      selectedDataPlan = null;
      document.getElementById("airtimeAmount").value = "";
      document.querySelectorAll(".amount-chip, .data-plan-item").forEach(c => c.classList.remove("is-active"));
      updateSummary();
    } catch (error) {
      showMessage(error.message || "Purchase failed. Please try again.");
    } finally {
      buyBtn.disabled = false;
      buyBtn.textContent = "Buy now";
    }
  });

  if (currentType === "data") {
    loadDataPlans(currentNetwork);
  }

  updateSummary();
});