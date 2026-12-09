document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser();
  if (!user) return;

  const fullnameInput = document.getElementById("fullname");
  const emailInput = document.getElementById("email");
  const profileSubmit = document.getElementById("profileSubmit");
  const profileMessage = document.getElementById("profileMessage");
  const passwordMessage = document.getElementById("passwordMessage");
  const profileAvatar = document.getElementById("profileAvatar");
  const profileName = document.getElementById("profileName");
  const profileEmail = document.getElementById("profileEmail");
  const newPasswordInput = document.getElementById("newPassword");
  const passwordHint = document.getElementById("passwordHint");
  const verificationStatus = document.getElementById("verificationStatus");
  const verificationForm = document.getElementById("verificationForm");
  const verificationFile = document.getElementById("verificationFile");
  const verificationMessage = document.getElementById("verificationMessage");

  function initials(name) {
    return name.split(" ").filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join("");
  }

  function renderProfileSummary() {
    const name = fullnameInput.value.trim() || "—";
    profileAvatar.textContent = initials(name) || "?";
    profileName.textContent = name;
    profileEmail.textContent = emailInput.value.trim() || "—";
  }

  function showMessage(el, text, type) {
    el.textContent = text;
    el.hidden = false;
    el.className = `auth-message auth-message--${type}`;
  }

  fullnameInput.value = user.fullname || "";
  emailInput.value = user.email || "";
  renderProfileSummary();

  const roleSummary = document.getElementById("roleSummary");
  if (roleSummary) {
    try {
      const data = await Losub.rpc("get_my_groups");
      const groups = data.groups || [];
      roleSummary.innerHTML = groups.length
        ? groups.map(group => `
            <span class="role-chip ${group.role === "manager" ? "role-chip--manager" : ""}">
              ${group.plan} · ${group.role === "manager" ? "Manager" : "Member"}
            </span>
          `).join("")
        : `<span class="role-chip">${user.role || "member"}</span>`;
    } catch (error) {
      Losub.showError(error);
      roleSummary.innerHTML = `<span class="role-chip">${user.role || "member"}</span>`;
    }

    async function loadVerification() {
      try {
        const status = await Losub.rpc("my_verification");
        const labels = {
          none: "No document submitted.",
          pending: "Your document is waiting for review.",
          approved: "Your identity is verified.",
          rejected: `Your submission was not approved.${status.note ? ` ${status.note}` : ""}`,
        };
        verificationStatus.textContent = labels[status.status] || "Verification status unavailable.";
        verificationForm.hidden = status.status === "pending" || status.status === "approved";
      } catch (error) {
        verificationStatus.textContent = "Couldn't load your verification status.";
        Losub.showError(error);
      }
    }

    verificationForm.addEventListener("submit", async event => {
      event.preventDefault();
      const file = verificationFile.files[0];
      if (!file) return;
      if (!["application/pdf", "image/png", "image/jpeg"].includes(file.type) || file.size > 10 * 1024 * 1024) {
        verificationMessage.textContent = "Choose a PDF, PNG, or JPEG file no larger than 10 MB.";
        verificationMessage.className = "auth-message auth-message--error";
        verificationMessage.hidden = false;
        return;
      }

      const submit = verificationForm.querySelector('[type="submit"]');
      submit.disabled = true;
      try {
        const safeName = file.name.replace(/[^\w.-]/g, "_");
        const path = `${user.id}/${crypto.randomUUID()}-${safeName}`;
        const { error } = await Losub.client.storage.from("verification-docs").upload(path, file, {
          contentType: file.type,
          upsert: false,
        });
        if (error) throw error;
        const result = await Losub.rpc("submit_verification", { p_doc_path: path });
        verificationMessage.textContent = result.message;
        verificationMessage.className = "auth-message auth-message--success";
        verificationMessage.hidden = false;
        verificationForm.reset();
        await loadVerification();
      } catch (error) {
        verificationMessage.textContent = error.message || "Couldn't submit your document.";
        verificationMessage.className = "auth-message auth-message--error";
        verificationMessage.hidden = false;
      } finally {
        submit.disabled = false;
      }
    });
    await loadVerification();
  }

  function checkDirty() {
    profileSubmit.disabled = fullnameInput.value.trim() === user.fullname
      && emailInput.value.trim().toLowerCase() === user.email.toLowerCase();
  }
  fullnameInput.addEventListener("input", () => { checkDirty(); renderProfileSummary(); });
  emailInput.addEventListener("input", () => { checkDirty(); renderProfileSummary(); });

  document.getElementById("profileForm").addEventListener("submit", async event => {
    event.preventDefault();
    profileSubmit.disabled = true;
    const fullname = fullnameInput.value.trim();
    const email = emailInput.value.trim();
    const emailChanged = email.toLowerCase() !== user.email.toLowerCase();

    try {
      if (emailChanged) {
        const { error } = await Losub.client.auth.updateUser({ email });
        if (error) throw error;
      }

      const { error } = await Losub.client
        .from("profiles")
        .update({ full_name: fullname })
        .eq("id", user.id);
      if (error) throw error;

      user.fullname = fullname;
      const refreshedUser = await Losub.currentUser();
      if (refreshedUser) Object.assign(user, refreshedUser);
      profileEmail.value = user.email;
      checkDirty();
      showMessage(
        profileMessage,
        emailChanged
          ? "Profile name saved. Follow the confirmation instructions sent by Supabase to change your email."
          : "Profile updated successfully.",
        "success"
      );
    } catch (error) {
      showMessage(profileMessage, error.message || "Couldn't update your profile.", "error");
      profileSubmit.disabled = false;
    }
  });

  newPasswordInput.addEventListener("input", () => {
    const value = newPasswordInput.value;
    let label = "Too short";
    if (value.length >= 12 && /\d/.test(value) && /[A-Z]/.test(value)) {
      label = "Strong";
    } else if (value.length >= 8) {
      label = "Okay — add numbers or capitals for more strength";
    }
    passwordHint.textContent = value ? `Strength: ${label}` : "Strength: —";
  });

  document.getElementById("passwordForm").addEventListener("submit", async event => {
    event.preventDefault();
    const currentPassword = document.getElementById("currentPassword").value;
    const newPassword = newPasswordInput.value;
    if (newPassword.length < 8) {
      showMessage(passwordMessage, "New password must be at least 8 characters.", "error");
      return;
    }
    const submitBtn = event.target.querySelector('[type="submit"]');
    submitBtn.disabled = true;

    try {
      const { error: verifyError } = await Losub.client.auth.signInWithPassword({
        email: user.email,
        password: currentPassword,
      });
      if (verifyError) throw verifyError;
      const { error } = await Losub.client.auth.updateUser({ password: newPassword });
      if (error) throw error;
      event.target.reset();
      passwordHint.textContent = "Strength: —";
      showMessage(passwordMessage, "Password updated successfully.", "success");
    } catch (error) {
      showMessage(passwordMessage, error.message || "Couldn't update your password.", "error");
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.querySelectorAll(".auth-password-toggle").forEach(btn => {
    const input = btn.closest(".auth-password-wrap").querySelector("input");
    const eyeIcon = btn.querySelector(".icon-eye");
    const eyeOffIcon = btn.querySelector(".icon-eye-off");
    btn.addEventListener("click", () => {
      const isHidden = input.type === "password";
      input.type = isHidden ? "text" : "password";
      eyeIcon.classList.toggle("is-visible", isHidden);
      eyeOffIcon.classList.toggle("is-visible", !isHidden);
      btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
    });
  });

  document.getElementById("logoutBtn").addEventListener("click", async () => {
    try {
      await Losub.signOut();
      window.location.href = "/home";
    } catch (error) {
      Losub.showError(error);
    }
  });
});
