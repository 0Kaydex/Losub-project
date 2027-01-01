document.addEventListener("DOMContentLoaded", () => {
  const toggle = document.querySelector(".auth-toggle");
  const toggleBtns = document.querySelectorAll(".auth-toggle__btn");
  const switchLinks = document.querySelectorAll(".auth-switch__link, .auth-forgot");
  const forms = document.querySelectorAll(".auth-form");

  function showForm(target) {
    toggleBtns.forEach(btn => btn.classList.toggle("is-active", btn.dataset.target === target));
    forms.forEach(form => form.classList.toggle("is-active", form.id === `${target}-form`));
    toggle.classList.toggle("is-hidden", target === "forgot" || target === "reset");
    toggle.classList.toggle("is-signup", target === "signup");
  }

  function showMessage(form, text, type = "error") {
    const box = form.querySelector('[data-role="message"]');
    box.textContent = text;
    box.className = `auth-message auth-message--${type}`;
    box.hidden = false;
  }

  function clearMessage(form) {
    const box = form.querySelector('[data-role="message"]');
    box.hidden = true;
    box.textContent = "";
  }

  function setLoading(form, loading, text, defaultText) {
    const btn = form.querySelector(".auth-submit");
    btn.disabled = loading;
    btn.textContent = loading ? text : defaultText;
  }

  function redirectByRole(user) {
    window.location.href = user.role === "owner" || user.role === "admin" ? "/admin" : "/dashboard";
  }

  toggleBtns.forEach(btn => btn.addEventListener("click", () => showForm(btn.dataset.target)));
  switchLinks.forEach(link => link.addEventListener("click", event => {
    event.preventDefault();
    showForm(link.dataset.target);
  }));

  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.slice(1));
  let isRecoveryFlow = LosubAuthFlow.recovery || hashParams.get("type") === "recovery" || params.has("code");
  if (params.get("tab") === "reset" || hashParams.get("type") === "recovery") {
    showForm("reset");
  } else if (window.location.pathname === "/signup" || params.get("tab") === "signup") {
    showForm("signup");
  } else if (window.location.pathname === "/login" || params.get("tab") === "signin") {
    showForm("signin");
  }

  const signinForm = document.getElementById("signin-form");
  const signupForm = document.getElementById("signup-form");
  const forgotForm = document.getElementById("forgot-form");
  const resetForm = document.getElementById("reset-form");

  if (!Losub.configured) {
    showMessage(signinForm, "Supabase is not configured. Set the project URL and public anon key in js/config.js.");
  }

  if (params.get("verified") === "1") {
    showForm("signin");
    showMessage(signinForm, "Your email is verified — you can log in now.", "success");
  }

  signinForm.addEventListener("submit", async event => {
    event.preventDefault();
    clearMessage(signinForm);
    setLoading(signinForm, true, "Logging in…", "Log in");

    try {
      if (!signinForm.reportValidity()) return;
      const { error } = await Losub.requireClient().auth.signInWithPassword({
        email: signinForm.elements.email.value.trim(),
        password: signinForm.elements.password.value,
      });
      if (error) throw error;
      const user = await Losub.currentUser();
      if (!user) throw new Error("Your profile could not be loaded. Email Losub support at hello@losubapp.com (or visit /help#contact).");
      redirectByRole(user);
    } catch (error) {
      showMessage(signinForm, error.message || "Couldn't log in. Try again.");
    } finally {
      setLoading(signinForm, false, "Logging in…", "Log in");
    }
  });

  signupForm.addEventListener("submit", async event => {
    event.preventDefault();
    clearMessage(signupForm);
    if (!signupForm.reportValidity()) return;
    if (!signupForm.querySelector('input[type="checkbox"]').checked) {
      showMessage(signupForm, "Please accept the Terms and Privacy Policy.");
      return;
    }
    setLoading(signupForm, true, "Creating account…", "Create account");

    try {
      const { data, error } = await Losub.requireClient().auth.signUp({
        email: signupForm.elements.email.value.trim(),
        password: signupForm.elements.password.value,
        options: {
          data: {
            full_name: signupForm.elements.fullname.value.trim(),
            terms_accepted: true,
          },
          emailRedirectTo: `${window.location.origin}/login?verified=1`,
        },
      });
      if (error) throw error;
      if (data.session) {
        await Losub.rpc("accept_terms");
        redirectByRole(await Losub.currentUser());
        return;
      }
      showMessage(signupForm, "Account created. Check your email to verify your address before logging in.", "success");
      signupForm.reset();
    } catch (error) {
      showMessage(signupForm, error.message || "Couldn't create your account.");
    } finally {
      setLoading(signupForm, false, "Creating account…", "Create account");
    }
  });

  forgotForm.addEventListener("submit", async event => {
    event.preventDefault();
    clearMessage(forgotForm);
    setLoading(forgotForm, true, "Sending…", "Send reset link");

    try {
      if (!forgotForm.reportValidity()) return;
      const { error } = await Losub.requireClient().auth.resetPasswordForEmail(
        forgotForm.elements.email.value.trim(),
        { redirectTo: `${window.location.origin}/login?tab=reset` }
      );
      if (error) throw error;
      showMessage(forgotForm, "If an account exists for that address, a password reset link is on its way.", "success");
    } catch (error) {
      showMessage(forgotForm, error.message || "Couldn't send the reset email.");
    } finally {
      setLoading(forgotForm, false, "Sending…", "Send reset link");
    }
  });

  resetForm.addEventListener("submit", async event => {
    event.preventDefault();
    clearMessage(resetForm);
    const newPassword = resetForm.elements.newPassword.value;
    if (newPassword.length < 8) {
      showMessage(resetForm, "New password must be at least 8 characters.");
      return;
    }
    setLoading(resetForm, true, "Updating…", "Update password");

    try {
      const { data } = await Losub.requireClient().auth.getSession();
      if (!data.session || !isRecoveryFlow) {
        throw new Error("This reset link is missing or expired. Please request a new one.");
      }
      const { error } = await Losub.requireClient().auth.updateUser({ password: newPassword });
      if (error) throw error;
      await Losub.signOut();
      showMessage(resetForm, "Password updated. Redirecting to log in…", "success");
      setTimeout(() => { window.location.href = "/login"; }, 1800);
    } catch (error) {
      showMessage(resetForm, error.message || "Couldn't update your password.");
    } finally {
      setLoading(resetForm, false, "Updating…", "Update password");
    }
  });

  document.querySelectorAll(".auth-password-toggle").forEach(btn => {
    const input = btn.closest(".auth-password-wrap").querySelector("input");
    const eyeIcon = btn.querySelector(".icon-eye");
    const eyeOffIcon = btn.querySelector(".icon-eye-off");
    btn.addEventListener("click", () => {
      const isHidden = input.type === "password";
      input.type = isHidden ? "text" : "password";
      eyeIcon.hidden = isHidden;
      eyeOffIcon.hidden = !isHidden;
      eyeIcon.classList.toggle("is-visible", !isHidden);
      eyeOffIcon.classList.toggle("is-visible", isHidden);
      btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
      btn.setAttribute("aria-pressed", String(isHidden));
    });
  });

  document.querySelectorAll("[data-google-trigger]").forEach(btn => {
    btn.addEventListener("click", async () => {
      try {
        const { error } = await Losub.requireClient().auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo: `${window.location.origin}/login?tab=signin&oauth=1` },
        });
        if (error) throw error;
      } catch (error) {
        const activeForm = document.querySelector(".auth-form.is-active");
        showMessage(activeForm, error.message || "Google sign-in is unavailable.");
      }
    });

  });

  if (Losub.configured) {
    Losub.requireClient().auth.onAuthStateChange(event => {
      if (event === "PASSWORD_RECOVERY") {
        isRecoveryFlow = true;
        showForm("reset");
      }
      if (event === "SIGNED_IN" && LosubAuthFlow.oauth) {
        window.setTimeout(async () => {
          try {
            const user = await Losub.currentUser();
            if (user) redirectByRole(user);
          } catch (error) {
            showMessage(signinForm, error.message || "Couldn't load your account.");
          }
        }, 0);
      }
    });
  }
});
