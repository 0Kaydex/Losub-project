document.addEventListener("DOMContentLoaded", async () => {

  const user = await Losub.requireUser(["owner"]);
  if (!user) return;

  const healthDot = document.getElementById("healthDot");
  const healthText = document.getElementById("healthText");
  const healthMeta = document.getElementById("healthMeta");
  const accountInfoList = document.getElementById("accountInfoList");
  const ownerSettingsList = document.getElementById("ownerSettingsList");
  const ownerSettingsMessage = document.getElementById("ownerSettingsMessage");

  // ---------- Account info (from local session, always available) ----------
  accountInfoList.innerHTML = `
    <li><div class="admin-list__name">Name</div><div class="admin-list__meta">${user.fullname}</div></li>
    <li><div class="admin-list__name">Email</div><div class="admin-list__meta">${user.email}</div></li>
    <li><div class="admin-list__name">Role</div><div class="admin-list__meta">${user.role}</div></li>
  `;

  // ---------- Supabase health check ----------
  try {
    const started = performance.now();
    const settingsData = await Losub.rpc("owner_get_settings");
    const elapsed = Math.round(performance.now() - started);
    healthDot.classList.add("owner-status-dot--ok");
    healthText.textContent = "Supabase is connected.";
    healthMeta.textContent = `Responded in ${elapsed}ms.`;
    renderSettings(settingsData.settings || []);
  } catch (error) {
    healthDot.classList.add("owner-status-dot--error");
    healthText.textContent = "Supabase is unreachable.";
    healthMeta.textContent = error.message || "Check the project URL, key, and deployment.";
    ownerSettingsList.textContent = error.message || "Couldn't load application settings.";
  }

  const settingLabels = {
    funding_fee_kobo: "Wallet funding fee (kobo)",
    min_funding_kobo: "Minimum wallet funding (kobo)",
    min_airtime_kobo: "Minimum airtime purchase (kobo)",
    manager_charge_percent: "Manager charge (percent)",
    billing_cycle_days: "Billing cycle (days)",
    message_ttl_hours: "Message lifetime (hours)",
    require_manager_verification: "Require manager verification",
  };

  function renderSettings(settings) {
    ownerSettingsList.innerHTML = settings.map(setting => `
      <form class="owner-setting-row" data-key="${setting.key}" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
        <label class="auth-field" style="flex:1;min-width:220px;">
          <span>${settingLabels[setting.key] || setting.key}</span>
          ${setting.key === "require_manager_verification"
            ? `<select name="value"><option value="0" ${setting.value === 0 ? "selected" : ""}>Off</option><option value="1" ${setting.value === 1 ? "selected" : ""}>On</option></select>`
            : `<input name="value" type="number" min="0" step="1" value="${setting.value}" required />`}
        </label>
        <span class="owner-plan-hint">${setting.description}</span>
        <button type="submit" class="admin-action-btn">Save</button>
      </form>
    `).join("");
  }

  ownerSettingsList.addEventListener("submit", async event => {
    const form = event.target.closest("form[data-key]");
    if (!form) return;
    event.preventDefault();
    const value = Number(form.elements.value.value);
    if (!Number.isSafeInteger(value) || value < 0) {
      ownerSettingsMessage.textContent = "Enter a valid non-negative whole number.";
      ownerSettingsMessage.className = "auth-message auth-message--error";
      ownerSettingsMessage.hidden = false;
      return;
    }
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const result = await Losub.rpc("owner_update_setting", { p_key: form.dataset.key, p_value: value });
      ownerSettingsMessage.textContent = result.message || "Setting updated.";
      ownerSettingsMessage.className = "auth-message auth-message--success";
      ownerSettingsMessage.hidden = false;
    } catch (error) {
      ownerSettingsMessage.textContent = error.message || "Couldn't update the setting.";
      ownerSettingsMessage.className = "auth-message auth-message--error";
      ownerSettingsMessage.hidden = false;
    } finally {
      button.disabled = false;
    }
  });

  // ---------- Plan catalog ----------
  const existingPlansList = document.getElementById("existingPlansList");
  const existingPlansEmpty = document.getElementById("existingPlansEmpty");
  const addPlanForm = document.getElementById("addPlanForm");
  const addPlanMessage = document.getElementById("addPlanMessage");
  const addPlanSubmit = document.getElementById("addPlanSubmit");
  const planFormTitle = document.getElementById("planFormTitle");
  const planFormHint = document.getElementById("planFormHint");
  const cancelEditPlanBtn = document.getElementById("cancelEditPlanBtn");

  let editingPlanId = null;
  let cachedPlans = [];

  const planKindSelect = document.getElementById("planKind");
  const planKindHint = document.getElementById("planKindHint");
  const kindHintDefault = planKindHint.textContent;
  const kindLabel = kind => (kind === "login" ? "Unmanaged" : "Managed");
  const planSeatPriceHint = document.getElementById("planSeatPriceHint");
  const planFamilyPriceGroup = document.getElementById("planFamilyPriceGroup");
  const planFamilyPriceInput = document.getElementById("planFamilyPrice");
  const planLoginDetailsGroup = document.getElementById("planLoginDetailsGroup");
  const planLoginDetailsInput = document.getElementById("planLoginDetails");
  const planDefaultSeatsLabel = document.getElementById("planDefaultSeatsLabel");
  const planMarginPreview = document.getElementById("planMarginPreview");
  const planOpenGroupNowWrap = document.getElementById("planOpenGroupNowWrap");
  const planOpenGroupNowInput = document.getElementById("planOpenGroupNow");
  const planSyncLoginWrap = document.getElementById("planSyncLoginWrap");
  const planSyncLoginInput = document.getElementById("planSyncLoginDetails");
  const planSyncLoginLabel = document.getElementById("planSyncLoginLabel");
  let editingGroupCount = 0;

  // Toggle form fields so managed plans stay unchanged and unmanaged plans capture login details instead of family cost.
  function updateKindFields() {
    const isUnmanaged = planKindSelect.value === "login";
    planFamilyPriceGroup.hidden = isUnmanaged;
    planFamilyPriceInput.disabled = isUnmanaged;
    planFamilyPriceInput.required = !isUnmanaged;

    planLoginDetailsGroup.hidden = !isUnmanaged;
    planLoginDetailsInput.disabled = !isUnmanaged;
    planLoginDetailsInput.required = isUnmanaged;

    planDefaultSeatsLabel.textContent = isUnmanaged ? "People per group" : "Seats in that family plan";
    planSeatPriceHint.textContent = isUnmanaged
      ? "No account manager — every member pays the full seat price each month."
      : "What each member in a group is billed, every month.";

    planMarginPreview.hidden = isUnmanaged;
    if (isUnmanaged) {
      planMarginPreview.textContent = "";
    } else {
      updateMarginPreview();
    }

    const showOpenNow = isUnmanaged && !editingPlanId;
    planOpenGroupNowWrap.hidden = !showOpenNow;
    const showSyncLogin = isUnmanaged && !!editingPlanId && editingGroupCount > 0;
    planSyncLoginWrap.hidden = !showSyncLogin;
    if (showSyncLogin) {
      planSyncLoginLabel.textContent = `Also update login details in the ${editingGroupCount} existing group${editingGroupCount === 1 ? "" : "s"} and notify members.`;
    }

    if (!editingPlanId && planFormHint) {
      planFormHint.textContent = isUnmanaged
        ? "Add an unmanaged shared-login plan. There is no account manager, so every member pays the full seat price."
        : "Add a subscription plan to the catalog. Once added, anyone can start a group for it from Browse plans.";
    }
  }

  planKindSelect.addEventListener("change", updateKindFields);

  // The type can only change while no groups exist for the plan.
  function setKindLock(groupCount) {
    const locked = groupCount > 0;
    planKindSelect.disabled = locked;
    planKindHint.textContent = locked
      ? `The plan type is locked because ${groupCount} group${groupCount === 1 ? "" : "s"} already exist for this plan.`
      : kindHintDefault;
  }

  function resetPlanForm() {
    editingPlanId = null;
    editingGroupCount = 0;
    addPlanForm.reset();
    document.getElementById("planDefaultSeats").value = 4;
    planMarginPreview.textContent = "";
    planOpenGroupNowInput.checked = true;
    planSyncLoginInput.checked = true;
    setKindLock(0);
    updateKindFields();
    if (planFormTitle) planFormTitle.textContent = "Add a plan";
    addPlanSubmit.textContent = "Add plan";
    addPlanSubmit.disabled = false;
    if (cancelEditPlanBtn) cancelEditPlanBtn.hidden = true;
  }

  if (cancelEditPlanBtn) {
    cancelEditPlanBtn.addEventListener("click", () => {
      resetPlanForm();
      addPlanMessage.hidden = true;
    });
  }

  function startEditPlan(id) {
    const p = cachedPlans.find(plan => String(plan.id) === String(id));
    if (!p) return;

    editingPlanId = p.id;
    editingGroupCount = Number(p.group_count) || 0;
    document.getElementById("planName").value = p.name;
    document.getElementById("planSoloPrice").value = p.solo_price;
    document.getElementById("planPricePerSeat").value = p.price_per_seat ?? "";
    planFamilyPriceInput.value = p.family_price ?? "";
    planLoginDetailsInput.value = p.login_details || "";
    document.getElementById("planDefaultSeats").value = p.default_seats ?? 4;
    document.getElementById("planLogo").value = p.logo || "";
    document.getElementById("planColor").value = p.color || "";
    planKindSelect.value = p.kind === "login" ? "login" : "managed";
    setKindLock(editingGroupCount);
    updateKindFields();

    if (planFormTitle) planFormTitle.textContent = `Edit plan: ${p.name}`;
    if (planFormHint) planFormHint.textContent = "Updating price per seat will propagate to all groups using this plan.";
    addPlanSubmit.textContent = "Save changes";
    if (cancelEditPlanBtn) cancelEditPlanBtn.hidden = false;
    addPlanMessage.hidden = true;

    if (p.kind !== "login") updateMarginPreview();
    addPlanForm.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function loadPlans() {
    try {
      const data = await Losub.rpc("list_plans");
      cachedPlans = data.plans || [];

      if (!cachedPlans.length) {
        existingPlansList.innerHTML = "";
        existingPlansEmpty.hidden = false;
        return;
      }
      existingPlansEmpty.hidden = true;
      existingPlansList.innerHTML = cachedPlans.map(p => {
        const isUnmanaged = p.kind === "login";
        const seatLine = p.price_per_seat != null
          ? `₦${p.price_per_seat.toLocaleString()}/seat × ${p.default_seats} ${isUnmanaged ? "people" : "seats"}`
          : "Seat price not set";
        const extraLine = isUnmanaged
          ? (p.login_details ? ` · <span style="color:#1E8A46;font-weight:600;">Login saved</span>` : ` · <span style="color:#C0392B;font-weight:600;">No login set</span>`)
          : (p.margin != null ? ` · <strong>₦${p.margin.toLocaleString()}/mo margin</strong>` : "");
        const canEdit = true;
        const ownerTag = p.owner_id == null
          ? ` · <span style="font-size:11px;color:var(--ink-soft);">(Legacy plan)</span>`
          : (p.owner_id === user.id
            ? ` · <span style="font-size:11px;color:#1E8A46;font-weight:600;">(Your plan)</span>`
            : "");

        return `
          <li>
            <div>
              <div class="admin-list__name">${p.name} <span style="font-size:11px;font-weight:600;color:var(--ink-soft);">· ${kindLabel(p.kind)}</span></div>
              <div class="admin-list__meta">₦${p.solo_price.toLocaleString()}/mo solo · ${seatLine}${extraLine}${ownerTag}</div>
            </div>
            <div style="display: flex; gap: 8px;">
              ${canEdit ? `
                <button type="button" class="admin-action-btn owner-edit-plan-btn" data-id="${p.id}">Edit</button>
                <button type="button" class="admin-action-btn admin-action-btn--danger owner-delete-plan-btn" data-id="${p.id}" data-name="${p.name}">Delete</button>
              ` : `
                <button type="button" class="admin-action-btn" disabled title="Only the plan creator or an admin can edit this plan" style="opacity:0.5;cursor:not-allowed;">Edit</button>
                <button type="button" class="admin-action-btn admin-action-btn--danger" disabled title="Only the plan creator or an admin can delete this plan" style="opacity:0.5;cursor:not-allowed;">Delete</button>
              `}
            </div>
          </li>
        `;
      }).join("");

      existingPlansList.querySelectorAll(".owner-edit-plan-btn").forEach(btn => {
        btn.addEventListener("click", () => startEditPlan(btn.dataset.id));
      });

      existingPlansList.querySelectorAll(".owner-delete-plan-btn").forEach(btn => {
        btn.addEventListener("click", () => confirmDeletePlan(btn.dataset.id, btn.dataset.name));
      });
    } catch (error) {
      Losub.showError(error);
      existingPlansEmpty.hidden = false;
    }
  }

  // ---------- Live margin preview as the owner fills the form in ----------
  function updateMarginPreview() {
    const pricePerSeat = Number(document.getElementById("planPricePerSeat").value);
    const familyPrice = Number(document.getElementById("planFamilyPrice").value);
    const seats = Number(document.getElementById("planDefaultSeats").value);
    const preview = document.getElementById("planMarginPreview");

    if (pricePerSeat > 0 && familyPrice > 0 && seats > 0) {
      const margin = pricePerSeat * seats - familyPrice;
      preview.textContent = `≈ ₦${margin.toLocaleString()}/month margin (₦${pricePerSeat.toLocaleString()} × ${seats} seats − ₦${familyPrice.toLocaleString()} cost)`;
      preview.style.color = margin >= 0 ? "#1E8A46" : "#C0392B";
    } else {
      preview.textContent = "";
    }
  }
  ["planPricePerSeat", "planFamilyPrice", "planDefaultSeats"].forEach(id => {
    document.getElementById(id).addEventListener("input", updateMarginPreview);
  });

  addPlanForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    addPlanMessage.hidden = true;

    const name = document.getElementById("planName").value.trim();
    const kind = planKindSelect.value;
    const isUnmanaged = kind === "login";
    const solo_price = Number(document.getElementById("planSoloPrice").value);
    const price_per_seat = Number(document.getElementById("planPricePerSeat").value);
    const family_price = Number(planFamilyPriceInput.value);
    const login_details = planLoginDetailsInput.value.trim();
    const default_seats = Number(document.getElementById("planDefaultSeats").value);
    const logo = document.getElementById("planLogo").value.trim() || null;
    const color = document.getElementById("planColor").value.trim() || null;

    if (!name || !solo_price || solo_price <= 0) {
      addPlanMessage.textContent = "Enter a plan name and a valid solo price.";
      addPlanMessage.className = "auth-message auth-message--error";
      addPlanMessage.hidden = false;
      return;
    }
    if (!price_per_seat || price_per_seat <= 0) {
      addPlanMessage.textContent = "Enter a valid price per seat.";
      addPlanMessage.className = "auth-message auth-message--error";
      addPlanMessage.hidden = false;
      return;
    }
    if (!Number.isInteger(default_seats) || default_seats < 1 || default_seats > 20) {
      addPlanMessage.textContent = `Enter the number of ${isUnmanaged ? "people" : "seats"} per group (1–20).`;
      addPlanMessage.className = "auth-message auth-message--error";
      addPlanMessage.hidden = false;
      return;
    }
    if (!isUnmanaged && (!family_price || family_price <= 0)) {
      addPlanMessage.textContent = "Enter a valid price per seat and family plan cost.";
      addPlanMessage.className = "auth-message auth-message--error";
      addPlanMessage.hidden = false;
      return;
    }
    if (isUnmanaged && !login_details) {
      addPlanMessage.textContent = "Enter the account login details for this unmanaged plan.";
      addPlanMessage.className = "auth-message auth-message--error";
      addPlanMessage.hidden = false;
      return;
    }

    const wasEditing = !!editingPlanId;
    const shouldOpenGroup = isUnmanaged && !wasEditing && planOpenGroupNowInput.checked;
    const shouldSyncLogin = isUnmanaged && wasEditing && editingGroupCount > 0 && planSyncLoginInput.checked;

    addPlanSubmit.disabled = true;
    addPlanSubmit.textContent = wasEditing ? "Saving…" : "Adding…";

    try {
      const plan = { name, solo_price, price_per_seat, default_seats, logo, color };
      if (!planKindSelect.disabled) plan.kind = kind;
      if (isUnmanaged) {
        plan.login_details = login_details;
        if (shouldSyncLogin) plan.sync_login_details = true;
      } else {
        plan.family_price = family_price;
      }

      const data = wasEditing
        ? await Losub.rpc("admin_update_plan", { p_id: editingPlanId, p: plan })
        : await Losub.rpc("admin_create_plan", { p: plan });

      let msg = data.message || (wasEditing ? "Plan updated." : "Plan added.");
      let msgType = "success";

      if (shouldOpenGroup && data.id) {
        try {
          await Losub.rpc("admin_create_group", { p_plan_id: data.id, p_access_link: login_details });
          msg += " First group opened — members can join right away.";
        } catch (groupError) {
          msg += ` (Could not open the first group yet: ${groupError.message || "try from Admin → Groups."})`;
          msgType = "error";
        }
      }

      addPlanMessage.textContent = msg;
      addPlanMessage.className = `auth-message auth-message--${msgType}`;
      addPlanMessage.hidden = false;
      resetPlanForm();
      await loadPlans();
    } catch (error) {
      addPlanMessage.textContent = error.message || "Couldn't save the plan.";
      addPlanMessage.className = "auth-message auth-message--error";
      addPlanMessage.hidden = false;
    }

    addPlanSubmit.disabled = false;
    if (editingPlanId) {
      addPlanSubmit.textContent = "Save changes";
    } else {
      addPlanSubmit.textContent = "Add plan";
    }
  });

  async function confirmDeletePlan(id, name) {
    if (!confirm(
      `Delete "${name}" from the plan catalog?\n\n` +
      `This permanently deletes the plan and every linked group and member record. ` +
      `No refunds are processed automatically. This can't be undone.`
    )) return;

    try {
      await Losub.rpc("owner_delete_plan", { p_id: id, p_force: true });

      if (editingPlanId && String(editingPlanId) === String(id)) {
        resetPlanForm();
      }
      await loadPlans();
    } catch (error) {
      addPlanMessage.textContent = error.message || "Couldn't delete that plan.";
      addPlanMessage.className = "auth-message auth-message--error";
      addPlanMessage.hidden = false;
    }
  }

  updateKindFields();
  loadPlans();
});