// ===========================================================
// Losub — main.js
// Lightweight, dependency-free interactions for landing & docs pages.
// ===========================================================

document.addEventListener("DOMContentLoaded", () => {
  initMobileMenu();
  initFaq();
  initHeroRotator();
  initSplitConsole();
  initTestimonials();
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

/* --- Hero headline + shared group preview card: synced plan rotation --- */
function initHeroRotator() {
  const el = document.getElementById("heroRotator");
  if (!el) return;

  const BRAND_LOGOS = {
    netflix: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 3h3.6l6.8 14.3V3H19v18h-3.5L8.6 6.6V21H5V3z"/></svg>`,
    spotify: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 9.2c4.4-1.3 9.7-1 14 .9"/><path d="M6.4 13c3.6-1 7.8-.7 11.2.8"/><path d="M7.8 16.6c2.7-.7 5.8-.5 8.4.6"/></svg>`,
    youtube: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.6 7.2a2.7 2.7 0 0 0-1.9-1.9C18 4.8 12 4.8 12 4.8s-6 0-7.7.5a2.7 2.7 0 0 0-1.9 1.9C2 8.9 2 12 2 12s0 3.1.4 4.8a2.7 2.7 0 0 0 1.9 1.9c1.7.5 7.7.5 7.7.5s6 0 7.7-.5a2.7 2.7 0 0 0 1.9-1.9c.4-1.7.4-4.8.4-4.8s0-3.1-.4-4.8zM10 15.2V8.8l5.5 3.2-5.5 3.2z"/></svg>`,
    capcut: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7l8 5-8 5V7z"/><path d="M20 7l-8 5 8 5V7z"/></svg>`,
  };

  const plans = [
    {
      word: "Netflix",
      name: "Netflix",
      logoKey: "netflix",
      color: "#E50914",
      meta: "Login plan · 4 seats",
      status: "1 seat open",
      solo: "₦8,500/mo",
      seat: "₦2,000",
      filled: "3 of 4 filled",
      openNote: "Unlock login after wallet payment",
    },
    {
      word: "Spotify",
      name: "Spotify Family",
      logoKey: "spotify",
      color: "#1DB954",
      meta: "Managed · 6 seats",
      status: "2 seats open",
      solo: "₦1,600/mo",
      seat: "₦600",
      filled: "4 of 6 filled",
      openNote: "Manager sends invite after payment",
    },
    {
      word: "YouTube",
      name: "YouTube Premium",
      logoKey: "youtube",
      color: "#E53935",
      meta: "Managed · 5 seats",
      status: "2 seats open",
      solo: "₦1,700/mo",
      seat: "₦800",
      filled: "3 of 5 filled",
      openNote: "Manager sends invite after payment",
    },
    {
      word: "CapCut Pro",
      name: "CapCut Pro",
      logoKey: "capcut",
      color: "#00A9C7",
      meta: "Login plan · 3 seats",
      status: "1 seat open",
      solo: "₦15,000/mo",
      seat: "₦3,000",
      filled: "2 of 3 filled",
      openNote: "Unlock login after wallet payment",
    },
  ];

  if (el.dataset.rotatorBound === "true") return;
  el.dataset.rotatorBound = "true";

  const card = document.getElementById("heroSharePreview");
  const glyphEl = document.getElementById("heroCardGlyph");
  const nameEl = document.getElementById("heroCardName");
  const metaEl = document.getElementById("heroCardMeta");
  const statusEl = document.getElementById("heroCardStatus");
  const soloEl = document.getElementById("heroCardSolo");
  const seatEl = document.getElementById("heroCardSeat");
  const filledEl = document.getElementById("heroCardFilled");
  const openNoteEl = document.getElementById("heroCardOpenNote");

  function renderHeroPlan(plan) {
    el.textContent = plan.word;
    if (!card) return;
    if (glyphEl) {
      glyphEl.innerHTML = BRAND_LOGOS[plan.logoKey] || "";
      glyphEl.style.background = plan.color;
    }
    if (nameEl) nameEl.textContent = plan.name;
    if (metaEl) metaEl.textContent = plan.meta;
    if (statusEl) statusEl.textContent = plan.status;
    if (soloEl) soloEl.textContent = plan.solo;
    if (seatEl) {
      seatEl.textContent = "";
      const small = document.createElement("small");
      small.textContent = "/mo";
      seatEl.append(document.createTextNode(plan.seat), small);
    }
    if (filledEl) filledEl.textContent = plan.filled;
    if (openNoteEl) openNoteEl.textContent = plan.openNote;
  }

  let index = 0;
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  renderHeroPlan(plans[0]);

  setInterval(() => {
    if (!prefersReducedMotion) {
      el.classList.add("is-swapping");
      if (card) card.classList.add("is-swapping");
    }

    setTimeout(() => {
      index = (index + 1) % plans.length;
      renderHeroPlan(plans[index]);
      el.classList.remove("is-swapping");
      if (card) card.classList.remove("is-swapping");
    }, prefersReducedMotion ? 0 : 180);
  }, 2800);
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
      solo: 8500,
      seat: 2000,
      seats: 4,
    },
    spotify: {
      name: "Spotify Family",
      glyph: "S",
      color: "#1DB954",
      kind: "Managed",
      solo: 1600,
      seat: 600,
      seats: 6,
    },
    youtube: {
      name: "YouTube Premium",
      glyph: "Y",
      color: "#E53935",
      kind: "Managed",
      solo: 1700,
      seat: 800,
      seats: 5,
    },
    capcut: {
      name: "CapCut Pro",
      glyph: "C",
      color: "#00A9C7",
      kind: "Login plan",
      solo: 15000,
      seat: 3000,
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

/* --- Testimonies carousel (auto-switches every 7 seconds) --- */
function initTestimonials() {
  const stage = document.getElementById("testimonialsStage");
  const dotsWrap = document.getElementById("testimonialsDots");
  const prevBtn = document.getElementById("testimonyPrev");
  const nextBtn = document.getElementById("testimonyNext");
  const carousel = document.getElementById("testimonialsCarousel");
  const timerBar = document.getElementById("testimonialsTimerBar");
  if (!stage || !dotsWrap || !prevBtn || !nextBtn || !carousel) return;

  const testimonies = [
    {
      name: "Chidinma A.",
      initials: "CA",
      role: "Spotify Family · Member",
      tag: "₦600/mo seat",
      quote: "“Losub made splitting my Spotify family plan effortless. I fund my Naira wallet once and never chase anyone for monthly transfers.”",
    },
    {
      name: "Emeka O.",
      initials: "EO",
      role: "Netflix · Group Member",
      tag: "Login plan",
      quote: "“Joining a shared Netflix seat took under two minutes. Once my wallet payment cleared, the login details unlocked right inside my group page.”",
    },
    {
      name: "Tunde K.",
      initials: "TK",
      role: "YouTube Premium · Manager",
      tag: "Managed group",
      quote: "“Managing a YouTube Premium group on Losub is stress-free. Losub handles every member's billing and reminders while I just approve invites.”",
    },
    {
      name: "Amara N.",
      initials: "AN",
      role: "CapCut Pro & Airtime",
      tag: "NGN Wallet",
      quote: "“I use one wallet for my CapCut Pro seat and quick MTN data top-ups. Having PDF receipts for every debit makes tracking spending simple.”",
    },
  ];

  let current = 0;
  let timer = null;
  const INTERVAL_MS = 7000;

  function restartProgressBar() {
    if (!timerBar) return;
    timerBar.classList.remove("is-running");
    void timerBar.offsetWidth;
    timerBar.classList.add("is-running");
  }

  function render() {
    const item = testimonies[current];
    stage.textContent = "";

    const card = document.createElement("blockquote");
    card.className = "testimony-card";

    const quote = document.createElement("p");
    quote.className = "testimony-card__quote";
    quote.textContent = item.quote;

    const author = document.createElement("footer");
    author.className = "testimony-card__author";

    const person = document.createElement("div");
    person.className = "testimony-card__person";

    const avatar = document.createElement("span");
    avatar.className = "testimony-card__avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = item.initials;

    const meta = document.createElement("div");
    const nameEl = document.createElement("div");
    nameEl.className = "testimony-card__name";
    nameEl.textContent = item.name;

    const roleEl = document.createElement("div");
    roleEl.className = "testimony-card__role";
    roleEl.textContent = item.role;

    meta.append(nameEl, roleEl);
    person.append(avatar, meta);

    const tag = document.createElement("span");
    tag.className = "testimony-card__tag";
    tag.textContent = item.tag;

    author.append(person, tag);
    card.append(quote, author);
    stage.append(card);

    dotsWrap.textContent = "";
    testimonies.forEach((entry, idx) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "testimonials__dot" + (idx === current ? " is-active" : "");
      dot.setAttribute("role", "tab");
      dot.setAttribute("aria-selected", String(idx === current));
      dot.setAttribute("aria-label", `Show testimony from ${entry.name}`);
      dot.addEventListener("click", () => goTo(idx));
      dotsWrap.append(dot);
    });

    restartProgressBar();
  }

  function startAutoplay() {
    clearInterval(timer);
    timer = setInterval(() => {
      current = (current + 1) % testimonies.length;
      render();
    }, INTERVAL_MS);
  }

  function goTo(index) {
    current = (index + testimonies.length) % testimonies.length;
    render();
    startAutoplay();
  }

  prevBtn.addEventListener("click", () => goTo(current - 1));
  nextBtn.addEventListener("click", () => goTo(current + 1));

  carousel.addEventListener("mouseenter", () => {
    clearInterval(timer);
    if (timerBar) timerBar.classList.remove("is-running");
  });
  carousel.addEventListener("mouseleave", () => {
    restartProgressBar();
    startAutoplay();
  });

  render();
  startAutoplay();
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
