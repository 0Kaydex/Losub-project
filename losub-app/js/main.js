// ===========================================================
// Losub — main.js
// Lightweight, dependency-free interactions for landing & docs pages.
// ===========================================================

document.addEventListener("DOMContentLoaded", () => {
  initMobileMenu();
  initFaq();
  initHeroRotator();
  initSplitConsole();
});

/* --- Mobile menu toggle --- */
function initMobileMenu() {
  const burger = document.querySelector(".navbar__burger");
  const menu = document.querySelector(".navbar__mobile-menu");
  if (!burger || !menu) return;

  burger.addEventListener("click", () => {
    const isOpen = menu.classList.toggle("is-open");
    burger.setAttribute("aria-expanded", String(isOpen));
  });

  menu.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => {
      menu.classList.remove("is-open");
      burger.setAttribute("aria-expanded", "false");
    });
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menu.classList.contains("is-open")) {
      menu.classList.remove("is-open");
      burger.setAttribute("aria-expanded", "false");
      burger.focus();
    }
  });
}

/* --- Hero headline: rotating starter plan name --- */
function initHeroRotator() {
  const el = document.getElementById("heroRotator");
  if (!el) return;

  const words = ["Netflix", "Spotify", "YouTube", "CapCut Pro"];
  if (el.dataset.rotatorBound === "true") return;
  el.dataset.rotatorBound = "true";

  let index = 0;
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  setInterval(() => {
    if (!prefersReducedMotion) el.classList.add("is-swapping");

    setTimeout(() => {
      index = (index + 1) % words.length;
      el.textContent = words[index];
      el.classList.remove("is-swapping");
    }, prefersReducedMotion ? 0 : 180);
  }, 2200);
}

/* --- Interactive hero split-bill console (starter rates from seed.sql) --- */
function initSplitConsole() {
  const consoleEl = document.getElementById("splitConsole");
  if (!consoleEl) return;

  const plans = {
    netflix: {
      name: "Netflix",
      glyph: "N",
      color: "#E50914",
      kind: "Login plan",
      solo: 5000,
      seat: 1500,
      seats: 4,
    },
    spotify: {
      name: "Spotify Family",
      glyph: "S",
      color: "#1DB954",
      kind: "Managed",
      solo: 1500,
      seat: 800,
      seats: 6,
    },
    youtube: {
      name: "YouTube Premium",
      glyph: "Y",
      color: "#E53935",
      kind: "Managed",
      solo: 2000,
      seat: 900,
      seats: 5,
    },
    capcut: {
      name: "CapCut Pro",
      glyph: "C",
      color: "#00A9C7",
      kind: "Login plan",
      solo: 6000,
      seat: 2700,
      seats: 3,
    },
  };

  const tabs = consoleEl.querySelectorAll(".console-tab");
  const nameEl = document.getElementById("consolePlanName");
  const iconEl = document.getElementById("consolePlanIcon");
  const kindEl = document.getElementById("consoleKindBadge");
  const soloEl = document.getElementById("consoleSolo");
  const seatEl = document.getElementById("consoleSeat");
  const savingsEl = document.getElementById("consoleSavings");
  const pctEl = document.getElementById("consolePct");
  const seatsTextEl = document.getElementById("consoleSeatsText");
  const seatsBarEl = document.getElementById("consoleSeatsBar");

  const naira = (value) => `₦${Number(value).toLocaleString("en-NG")}`;

  function renderPlan(key) {
    const plan = plans[key];
    if (!plan) return;

    const saved = Math.max(0, plan.solo - plan.seat);
    const pct = Math.round((saved / plan.solo) * 100);

    nameEl.textContent = plan.name;
    iconEl.textContent = plan.glyph;
    iconEl.style.background = plan.color;
    kindEl.textContent = plan.kind;
    soloEl.textContent = naira(plan.solo);

    seatEl.textContent = "";
    seatEl.append(document.createTextNode(naira(plan.seat)));
    const perMonth = document.createElement("small");
    perMonth.textContent = "/mo";
    seatEl.append(perMonth);

    savingsEl.textContent = `${naira(saved)}/mo`;
    pctEl.textContent = `-${pct}%`;
    seatsTextEl.textContent = `${plan.seats} seats`;

    seatsBarEl.textContent = "";
    for (let i = 0; i < plan.seats; i += 1) {
      const slot = document.createElement("span");
      slot.className = "console-seat-slot" + (i === plan.seats - 1 ? " console-seat-slot--open" : "");
      seatsBarEl.append(slot);
    }

    tabs.forEach((tab) => {
      const active = tab.dataset.plan === key;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => renderPlan(tab.dataset.plan));
  });

  renderPlan("netflix");
}

/* --- FAQ accordion --- */
function initFaq() {
  const items = document.querySelectorAll(".faq-item");

  items.forEach((item) => {
    const question = item.querySelector(".faq-item__question");
    if (!question) return;

    question.addEventListener("click", () => {
      const alreadyOpen = item.classList.contains("is-open");

      items.forEach((other) => {
        other.classList.remove("is-open");
        const otherBtn = other.querySelector(".faq-item__question");
        if (otherBtn) otherBtn.setAttribute("aria-expanded", "false");
      });

      if (!alreadyOpen) {
        item.classList.add("is-open");
        question.setAttribute("aria-expanded", "true");
      }
    });
  });
}
