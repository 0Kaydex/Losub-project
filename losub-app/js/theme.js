(() => {
  const storageKey = "losub_theme";
  const root = document.documentElement;
  let savedTheme = null;
  try {
    savedTheme = localStorage.getItem(storageKey);
  } catch (error) {
    console.error("Couldn't read the saved theme preference.", error);
  }

  function syncToggles() {
    const isDark = root.dataset.theme === "dark";
    document.querySelectorAll("[data-theme-toggle]").forEach(button => {
      button.setAttribute("aria-pressed", String(isDark));
      button.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
      const label = button.querySelector("[data-theme-label]");
      if (label) label.textContent = isDark ? "Light mode" : "Dark mode";
    });
  }

  root.dataset.theme = savedTheme === "dark" ? "dark" : "light";
  syncToggles();

  document.addEventListener("click", event => {
    const button = event.target.closest("[data-theme-toggle]");
    if (!button) return;

    const theme = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = theme;
    syncToggles();
    try {
      localStorage.setItem(storageKey, theme);
    } catch (error) {
      console.error("Couldn't save the theme preference.", error);
    }
  });

  const toggleObserver = new MutationObserver(() => {
    syncToggles();
    if (document.querySelector("[data-theme-toggle]")) toggleObserver.disconnect();
  });
  document.addEventListener("DOMContentLoaded", () => {
    syncToggles();
    if (!document.querySelector("[data-theme-toggle]")) {
      toggleObserver.observe(document.body, { childList: true, subtree: true });
    }
  }, { once: true });
})();
