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

  function splitLoginAndNote(raw) {
    const text = String(raw ?? "").trim();
    if (!text) return { loginDetails: "", note: "" };

    const blockMatch = text.match(/^(?:([\s\S]*?)\r?\n\r?\n)?Note:\r?\n([\s\S]*)$/);
    if (blockMatch) {
      return {
        loginDetails: (blockMatch[1] || "").trim(),
        note: (blockMatch[2] || "").trim(),
      };
    }

    return { loginDetails: text, note: "" };
  }

  function prettifyFieldLabel(raw) {
    const cleaned = String(raw ?? "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return "Details";
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }

  function isEmailLike(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  }

  function parseLoginFields(rawText) {
    const text = String(rawText ?? "").trim();
    if (!text) return [];

    // Support JSON objects saved by admins, e.g. {"email":"...","password":"..."}
    if (text.startsWith("{")) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const jsonFields = Object.entries(parsed)
            .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "")
            .map(([k, v]) => ({
              label: prettifyFieldLabel(k),
              value: typeof v === "object" ? JSON.stringify(v) : String(v).trim(),
            }));
          if (jsonFields.length) return jsonFields;
        }
      } catch {
        // Fall through to line-based parsing.
      }
    }

    const lines = text
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);

    const fields = [];
    for (const line of lines) {
      // Handle "email@example.com:password" (no space after colon)
      const emailColonMatch = line.match(/^([^\s@:]+@[^\s@:]+\.[^\s@:]+):(.+)$/);
      if (emailColonMatch && !emailColonMatch[2].startsWith("//")) {
        fields.push({ label: "Email", value: emailColonMatch[1].trim() });
        const rest = emailColonMatch[2].trim();
        if (rest) fields.push({ label: "Password", value: rest });
        continue;
      }

      // Handle "email@example.com | password" or "email@example.com / password"
      const pairMatch = line.match(/^([^\s@|]+@[^\s@|]+\.[^\s@|]+)\s*(?:\||\/)\s*(.+)$/);
      if (pairMatch) {
        fields.push({ label: "Email", value: pairMatch[1].trim() });
        const rest = pairMatch[2].trim();
        if (rest) fields.push({ label: "Password", value: rest });
        continue;
      }

      // Handle "Label: value" or "Label = value" (skipping URL schemes like https://)
      const kvMatch = line.match(/^([A-Za-z][A-Za-z0-9 _\-/]{0,31})\s*[:=]\s*(.+)$/);
      if (kvMatch && !/^https?$/i.test(kvMatch[1].trim())) {
        const value = kvMatch[2].trim();
        if (value) {
          fields.push({ label: prettifyFieldLabel(kvMatch[1]), value });
          continue;
        }
      }

      fields.push({ label: null, value: line });
    }

    // Assign sensible labels to unlabeled lines (e.g. email on line 1, password on line 2)
    const unlabeled = fields.filter(f => !f.label);
    if (unlabeled.length === 2 && isEmailLike(unlabeled[0].value)) {
      unlabeled[0].label = "Email";
      unlabeled[1].label = "Password";
    } else {
      let noteIndex = 1;
      for (const field of unlabeled) {
        if (isEmailLike(field.value)) {
          field.label = "Email";
        } else if (fields.length === 1) {
          field.label = "Login";
        } else {
          field.label = fields.some(f => f.label && f.label !== "Details")
            ? "Note"
            : `Details ${noteIndex++}`;
        }
      }
    }

    return fields;
  }

  async function copyToClipboard(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback.
      }
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;";
    document.body.appendChild(textarea);
    textarea.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    textarea.remove();
    return ok;
  }

  function setupLoginDetailsModal(triggerBtn, planName, rawDetails) {
    const overlay = document.getElementById("loginDetailsOverlay");
    const titleEl = document.getElementById("loginDetailsModalTitle");
    const noteBox = document.getElementById("loginNoteBox");
    const noteText = document.getElementById("loginNoteText");
    const fieldsList = document.getElementById("loginFieldsList");
    const closeBtn = document.getElementById("loginDetailsClose");
    const doneBtn = document.getElementById("loginDetailsDone");
    const errorEl = document.getElementById("loginCopyError");
    const { loginDetails, note } = splitLoginAndNote(rawDetails);
    const fields = parseLoginFields(loginDetails);

    titleEl.textContent = planName ? `${planName} login details` : "Login details";
    if (note) {
      noteText.textContent = note;
      noteBox.hidden = false;
    } else {
      noteText.textContent = "";
      noteBox.hidden = true;
    }
    fieldsList.innerHTML = "";
    fieldsList.hidden = !fields.length;
    errorEl.hidden = true;

    for (const field of fields) {
      const row = document.createElement("div");
      row.className = "login-field";

      const content = document.createElement("div");
      content.className = "login-field__content";

      const label = document.createElement("span");
      label.className = "login-field__label";
      label.textContent = field.label;

      const value = document.createElement("span");
      value.className = "login-field__value";
      value.textContent = field.value;

      content.append(label, value);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "login-field__copy";
      copyBtn.textContent = "Copy";
      copyBtn.setAttribute("aria-label", `Copy ${field.label}`);

      let resetTimer = null;
      copyBtn.addEventListener("click", async () => {
        errorEl.hidden = true;
        const ok = await copyToClipboard(field.value);
        if (!ok) {
          errorEl.textContent = `Couldn't copy automatically. Select the ${field.label} text and copy it manually.`;
          errorEl.hidden = false;
          return;
        }
        clearTimeout(resetTimer);
        copyBtn.textContent = "Copied!";
        copyBtn.classList.add("is-copied");
        resetTimer = setTimeout(() => {
          copyBtn.textContent = "Copy";
          copyBtn.classList.remove("is-copied");
        }, 1800);
      });

      row.append(content, copyBtn);
      fieldsList.appendChild(row);
    }

    function openModal() {
      errorEl.hidden = true;
      overlay.hidden = false;
      closeBtn.focus();
    }

    function closeModal() {
      if (overlay.hidden) return;
      overlay.hidden = true;
      triggerBtn.focus();
    }

    triggerBtn.addEventListener("click", openModal);
    closeBtn.addEventListener("click", closeModal);
    doneBtn.addEventListener("click", closeModal);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !overlay.hidden) closeModal();
    });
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

    const saInput = document.getElementById("serviceAccountInput");
    const saForm = document.getElementById("serviceAccountForm");
    const saBtn = document.getElementById("serviceAccountBtn");
    const saMsg = document.getElementById("serviceAccountMsg");
    if (saInput && saForm) {
      saInput.value = g.serviceAccount || "";
      saForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        saBtn.disabled = true;
        saMsg.hidden = true;
        try {
          const res = await Losub.rpc("set_service_account", {
            p_group_id: groupId,
            p_service_account: saInput.value.trim(),
          });
          saMsg.textContent = res.message || "Saved.";
          saMsg.hidden = false;
        } catch (err) {
          saMsg.textContent = err.message || "Couldn't save plan account.";
          saMsg.hidden = false;
        } finally {
          saBtn.disabled = false;
        }
      });
    }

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

    const accessPanel = document.getElementById("accessPanel");
    const accessPanelTitle = document.getElementById("accessPanelTitle");
    const accessPanelNote = document.getElementById("accessPanelNote");
    const viewLoginBtn = document.getElementById("viewLoginBtn");
    const linkOut = document.getElementById("accessLinkOut");
    const inviteStatusPill = document.getElementById("inviteStatusPill");
    const inviteEligibilityNote = document.getElementById("inviteEligibilityNote");
    const inviteExpiryMeta = document.getElementById("inviteExpiryMeta");
    const inviteManagerNote = document.getElementById("inviteManagerNote");
    const confirmJoinedBtn = document.getElementById("confirmJoinedBtn");
    const requestResendBtn = document.getElementById("requestResendBtn");
    const cantJoinHelp = document.getElementById("cantJoinHelp");
    const cantJoinLink = document.getElementById("cantJoinLink");
    const inviteActionMsg = document.getElementById("inviteActionMsg");

    function updateCantJoinLink(show, planName) {
      if (!cantJoinHelp || !cantJoinLink) return;
      if (!show) {
        cantJoinHelp.hidden = true;
        cantJoinLink.setAttribute("href", "#");
        return;
      }
      const subject = encodeURIComponent(String(planName || "").trim());
      cantJoinLink.href = `mailto:hello@losubapp.com?subject=${subject}`;
      cantJoinHelp.hidden = false;
    }

    function renderMemberInvite(gData) {
      const inv = gData.myInvite;
      updateCantJoinLink(false, gData.plan);
      if (gData.eligibilityNote) {
        inviteEligibilityNote.textContent = gData.eligibilityNote;
        inviteEligibilityNote.hidden = false;
      }

      if (gData.yourRole === "manager") {
        if (gData.accessLink) {
          accessPanel.hidden = false;
          viewLoginBtn.hidden = true;
          linkOut.href = gData.accessLink;
          linkOut.hidden = false;
        }
        return;
      }

      if (gData.paymentStatus !== "paid") {
        accessPanel.hidden = false;
        accessPanelTitle.textContent = "Plan invite";
        accessPanelNote.textContent = "Your invite will appear here once your payment is up to date.";
        linkOut.hidden = true;
        return;
      }

      if (gData.requiresServiceAccount && !gData.serviceAccount) {
        const saPanel = document.getElementById("serviceAccountPanel");
        if (saPanel) saPanel.style.borderColor = "var(--chip-blue)";
      }

      if (!inv) {
        accessPanel.hidden = false;
        if (gData.accessLink) {
          viewLoginBtn.hidden = true;
          linkOut.href = gData.accessLink;
          linkOut.hidden = false;
        }
        updateCantJoinLink(true, gData.plan);
        return;
      }

      accessPanel.hidden = false;
      accessPanelTitle.textContent = "Your plan invite";
      viewLoginBtn.hidden = true;
      linkOut.hidden = true;
      confirmJoinedBtn.hidden = true;
      requestResendBtn.hidden = true;
      inviteExpiryMeta.hidden = true;
      inviteManagerNote.hidden = true;
      inviteStatusPill.hidden = false;
      inviteStatusPill.className = "status-pill";

      const st = inv.status;
      if (st === "joined") {
        inviteStatusPill.textContent = "Joined";
        inviteStatusPill.classList.add("status-pill--paid");
        accessPanelNote.textContent = `You confirmed you joined this ${gData.plan} plan.`;
        updateCantJoinLink(false, gData.plan);
      } else if (st === "sent") {
        inviteStatusPill.textContent = "Invite ready";
        inviteStatusPill.classList.add("status-pill--info");
        if (inv.deliveryMethod === "email") {
          accessPanelNote.textContent = `Your manager sent the ${gData.plan} invite to ${inv.targetEmail || "your plan account email"}. Check your inbox (and spam folder) to accept it.`;
        } else {
          accessPanelNote.textContent = `Open the invite link below to join this ${gData.plan} plan.`;
          if (inv.inviteUrl) {
            linkOut.href = inv.inviteUrl;
            linkOut.textContent = "Open invite link";
            linkOut.hidden = false;
          }
        }
        if (inv.expiresAt) {
          const daysLeft = Math.max(0, Math.ceil((new Date(inv.expiresAt).getTime() - Date.now()) / 86400000));
          inviteExpiryMeta.textContent = `Accept within ${daysLeft} day${daysLeft === 1 ? "" : "s"} (expires ${LosubDate.formatDate(inv.expiresAt)}).`;
          inviteExpiryMeta.hidden = false;
        }
        confirmJoinedBtn.hidden = false;
        requestResendBtn.hidden = false;
        updateCantJoinLink(true, gData.plan);
      } else if (st === "expired") {
        inviteStatusPill.textContent = "Expired";
        inviteStatusPill.classList.add("status-pill--defaulted");
        accessPanelNote.textContent = `Your previous ${gData.plan} invite expired before it was accepted.`;
        requestResendBtn.hidden = false;
        updateCantJoinLink(true, gData.plan);
      } else if (st === "resend_requested") {
        inviteStatusPill.textContent = "Resend requested";
        inviteStatusPill.classList.add("status-pill--pending");
        accessPanelNote.textContent = "We notified your manager to send a fresh invite. You'll be notified once it's ready.";
        updateCantJoinLink(true, gData.plan);
      } else {
        inviteStatusPill.textContent = "Waiting on manager";
        inviteStatusPill.classList.add("status-pill--pending");
        accessPanelNote.textContent = gData.requiresServiceAccount && !gData.serviceAccount
          ? `Save your ${gData.plan} email/username in the box above so your manager can send your invite.`
          : "Your manager has been notified and will send your invite shortly.";
        if (gData.accessLink && gData.inviteMethod !== "email") {
          linkOut.href = gData.accessLink;
          linkOut.textContent = "Open group link";
          linkOut.hidden = false;
        }
        updateCantJoinLink(true, gData.plan);
      }

      if (inv.managerNote) {
        inviteManagerNote.textContent = `Note from manager: ${inv.managerNote}`;
        inviteManagerNote.hidden = false;
      }
    }

    confirmJoinedBtn?.addEventListener("click", async () => {
      confirmJoinedBtn.disabled = true;
      inviteActionMsg.hidden = true;
      try {
        const res = await Losub.rpc("confirm_member_invite_joined", { p_group_id: groupId });
        inviteActionMsg.textContent = res.message || "Confirmed!";
        inviteActionMsg.hidden = false;
        const refreshed = await Losub.rpc("get_group", { p_id: groupId });
        renderMemberInvite(refreshed);
      } catch (err) {
        inviteActionMsg.textContent = err.message || "Couldn't confirm right now.";
        inviteActionMsg.hidden = false;
      } finally {
        confirmJoinedBtn.disabled = false;
      }
    });

    requestResendBtn?.addEventListener("click", async () => {
      requestResendBtn.disabled = true;
      inviteActionMsg.hidden = true;
      try {
        const res = await Losub.rpc("request_member_invite_resend", { p_group_id: groupId, p_reason: null });
        inviteActionMsg.textContent = res.message || "Request sent.";
        inviteActionMsg.hidden = false;
        const refreshed = await Losub.rpc("get_group", { p_id: groupId });
        renderMemberInvite(refreshed);
      } catch (err) {
        inviteActionMsg.textContent = err.message || "Couldn't send request.";
        inviteActionMsg.hidden = false;
      } finally {
        requestResendBtn.disabled = false;
      }
    });

    if (isUnmanaged) {
      accessPanel.hidden = false;
      accessPanelTitle.textContent = "Login details";
      linkOut.hidden = true;
      linkOut.removeAttribute("href");
      viewLoginBtn.hidden = false;

      const rawLogin = typeof g.accessLink === "string" ? g.accessLink.trim() : "";
      if (g.loginPending) {
        accessPanelNote.textContent =
          "Your login details are being prepared. We'll notify you as soon as they're ready.";
        viewLoginBtn.disabled = true;
        viewLoginBtn.title = "Login details aren't ready yet";
        updateCantJoinLink(g.yourRole === "member" && g.paymentStatus === "paid", g.plan);
      } else if (rawLogin) {
        accessPanelNote.textContent =
          "Keep these shared account login details private. They are only visible while your payment is up to date.";
        viewLoginBtn.disabled = false;
        viewLoginBtn.removeAttribute("title");
        setupLoginDetailsModal(viewLoginBtn, g.plan, rawLogin);
        updateCantJoinLink(false, g.plan);
      } else {
        accessPanelNote.textContent =
          "Login details are only visible while your payment is up to date.";
        viewLoginBtn.disabled = true;
        viewLoginBtn.title = "Login details are unavailable right now";
        updateCantJoinLink(g.yourRole === "member" && g.paymentStatus === "paid", g.plan);
      }
    } else {
      renderMemberInvite(g);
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