(() => {
  const initialSearchParams = new URLSearchParams(window.location.search);
  const initialHashParams = new URLSearchParams(window.location.hash.slice(1));
  window.LosubAuthFlow = {
    recovery: initialHashParams.get("type") === "recovery" || initialSearchParams.has("code"),
    oauth: initialSearchParams.get("oauth") === "1",
  };

  const configured = Boolean(
    window.supabase
      && SUPABASE_URL
      && !SUPABASE_URL.includes("YOUR_PROJECT_REF")
      && SUPABASE_ANON_KEY
      && !SUPABASE_ANON_KEY.includes("YOUR_SUPABASE_ANON_KEY")
  );
  const client = configured
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
          autoRefreshToken: true,
          detectSessionInUrl: true,
          persistSession: true,
        },
      })
    : null;

  function requireClient() {
    if (!client) {
      throw new Error("Supabase is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY in js/config.js.");
    }
    return client;
  }

  async function rpc(name, args) {
    const { data, error } = await requireClient().rpc(name, args);
    if (error) throw new Error(error.message);
    return data;
  }

  async function invoke(name, options) {
    const { data, error } = await requireClient().functions.invoke(name, options);
    if (error) {
      let message = error.message;
      if (error.context instanceof Response) {
        const body = await error.context.clone().json().catch(() => null);
        if (body && typeof body.error === "string") message = body.error;
      }
      throw new Error(message);
    }
    return data;
  }

  async function currentUser() {
    const auth = requireClient().auth;
    const { data: sessionData, error: sessionError } = await auth.getSession();
    if (sessionError) throw new Error(sessionError.message);
    if (!sessionData.session) {
      localStorage.removeItem("losub_user");
      return null;
    }

    const { data, error } = await client
      .from("profiles")
      .select("id, full_name, email, role, phone, terms_accepted_at")
      .eq("id", sessionData.session.user.id)
      .single();
    if (error) throw new Error(error.message);

    const user = {
      id: data.id,
      fullname: data.full_name,
      email: data.email,
      role: data.role,
      phone: data.phone,
      terms_accepted_at: data.terms_accepted_at,
    };
    localStorage.setItem("losub_user", JSON.stringify(user));
    return user;
  }

  async function signOut() {
    const { error } = await requireClient().auth.signOut();
    if (error) throw new Error(error.message);
    localStorage.removeItem("losub_user");
    localStorage.removeItem("losub_token");
    localStorage.removeItem("losub_my_groups");
  }

  function showError(error) {
    console.error(error);
    const main = document.querySelector("main") || document.body;
    let notice = document.getElementById("supabaseError");
    if (!notice) {
      notice = document.createElement("p");
      notice.id = "supabaseError";
      notice.setAttribute("role", "alert");
      notice.style.cssText = "margin:16px;padding:12px;border:1px solid #c0392b;border-radius:8px;color:#8c2a3f;background:#fff;";
      main.prepend(notice);
    }

    notice.textContent = error.message || "Couldn't connect to Losub.";
  }

  async function requireUser(roles) {
    let user;
    try {
      user = await currentUser();
    } catch (error) {
      showError(error);
      return null;
    }
    if (!user) {
      window.location.href = "/login";
      return null;
    }
    if (roles && !roles.includes(user.role)) {
      window.location.href = "/home";
      return null;
    }
    return user;
  }

  window.Losub = { client, configured, currentUser, invoke, requireClient, requireUser, rpc, showError, signOut };
})();
