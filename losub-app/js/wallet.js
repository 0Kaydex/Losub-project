document.addEventListener("DOMContentLoaded", async () => {
  const user = await Losub.requireUser();
  if (!user) return;

  const fmt = n =>
    `₦${Math.abs(n).toLocaleString()}`;

  const typeIcon = {
    fund: "wallet",
    fund_fee: "receipt",
    plan_payment: "box",
    airtime: "airtime",
    data: "wifi"
  };
  const icon = name => `<svg class="app-icon" aria-hidden="true"><use href="../images/icons/app-icons.svg#${name}"></use></svg>`;

  const FUNDING_FEE = 50;
  const MIN_FUNDING_AMOUNT = 100;

  let allTransactions = [];
  let visibleCount = 5;

  let currentRange = "all";
  let customFrom = null;
  let customTo = null;

  let currentBalance = 0;
  let selectedFundAmount = null;

  // -------------------------------------------------------
  // Transactions
  // -------------------------------------------------------

  function getFilteredTransactions() {

    if (
      currentRange === "all" &&
      !customFrom &&
      !customTo
    ) {
      return allTransactions;
    }

    const now = new Date();

    let start = null;

    if (currentRange === "today") {
      start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate()
      );
    }

    else if (currentRange === "week") {
      start = new Date(now);
      start.setDate(
        now.getDate() - 7
      );
    }

    else if (currentRange === "month") {
      start = new Date(
        now.getFullYear(),
        now.getMonth(),
        1
      );
    }

    return allTransactions.filter(tx => {

      const txDate =
        new Date(tx.created_at);

      if (
        customFrom &&
        txDate < new Date(customFrom)
      ) {
        return false;
      }

      if (
        customTo &&
        txDate >
          new Date(
            customTo + "T23:59:59"
          )
      ) {
        return false;
      }

      if (
        start &&
        !customFrom &&
        !customTo &&
        txDate < start
      ) {
        return false;
      }

      return true;
    });
  }

  function renderBalance() {

    document.getElementById(
      "walletBalance"
    ).textContent = fmt(currentBalance);
  }

  function renderTransactions() {

    const filtered =
      getFilteredTransactions();

    const list =
      document.getElementById("txList");

    const empty =
      document.getElementById("txEmpty");

    const viewMoreBtn =
      document.getElementById("viewMoreBtn");

    if (!filtered.length) {

      list.hidden = true;
      empty.hidden = false;
      viewMoreBtn.hidden = true;

      return;
    }

    list.hidden = false;
    empty.hidden = true;

    const visible =
      filtered.slice(
        0,
        visibleCount
      );

    list.innerHTML =
      visible.map(tx => {

        const isIn =
          tx.amount > 0;

        const dateStr = LosubDate.formatDate(tx.created_at);

        return `
          <li class="tx-item">

            <span
              class="tx-item__icon ${
                isIn
                  ? "tx-item__icon--in"
                  : "tx-item__icon--out"
              }"
            >
              ${icon(typeIcon[tx.type] || "credit-card")}
            </span>

            <div class="tx-item__body">

              <div class="tx-item__desc">
                ${tx.description}
              </div>

              <div class="tx-item__date">
                ${dateStr}
              </div>

            </div>

            <span
              class="tx-item__amount ${
                isIn
                  ? "tx-item__amount--in"
                  : "tx-item__amount--out"
              }"
            >
              ${isIn ? "+" : "-"}${fmt(tx.amount)}
            </span>

          </li>
        `;
      }).join("");

    viewMoreBtn.hidden =
      filtered.length <= visibleCount;
  }

  // -------------------------------------------------------
  // Load wallet
  // -------------------------------------------------------

  async function loadWallet() {

    try {

      const data = await Losub.rpc("wallet_summary");

      currentBalance =
        data.balance;

      allTransactions =
        data.transactions;

      renderBalance();
      renderTransactions();

    } catch (error) {
      Losub.showError(error);

      document.getElementById(
        "walletBalance"
      ).textContent =
        "Unavailable";
    }
  }

  // -------------------------------------------------------
  // View more
  // -------------------------------------------------------

  document
    .getElementById("viewMoreBtn")
    .addEventListener(
      "click",
      () => {

        visibleCount += 5;

        renderTransactions();
      }
    );

  // -------------------------------------------------------
  // Date filters
  // -------------------------------------------------------

  document
    .getElementById("dateFilterTabs")
    .addEventListener(
      "click",
      e => {

        const btn =
          e.target.closest(
            ".tab-bar__btn"
          );

        if (!btn) return;

        document
          .querySelectorAll(
            "#dateFilterTabs .tab-bar__btn"
          )
          .forEach(b =>
            b.classList.remove(
              "is-active"
            )
          );

        btn.classList.add(
          "is-active"
        );

        currentRange =
          btn.dataset.range;

        customFrom = null;
        customTo = null;

        document.getElementById(
          "dateFrom"
        ).value = "";

        document.getElementById(
          "dateTo"
        ).value = "";

        visibleCount = 5;

        renderTransactions();
      }
    );

  document
    .getElementById("applyCustomRange")
    .addEventListener(
      "click",
      () => {

        customFrom =
          document.getElementById(
            "dateFrom"
          ).value || null;

        customTo =
          document.getElementById(
            "dateTo"
          ).value || null;

        if (customFrom || customTo) {

          document
            .querySelectorAll(
              "#dateFilterTabs .tab-bar__btn"
            )
            .forEach(b =>
              b.classList.remove(
                "is-active"
              )
            );
        }

        visibleCount = 5;

        renderTransactions();
      }
    );

  // -------------------------------------------------------
  // Fund wallet modal
  // -------------------------------------------------------

  document
    .getElementById("openFundModal")
    .addEventListener(
      "click",
      () => {

        document.getElementById(
          "fundModalOverlay"
        ).hidden = false;
      }
    );

  document
    .getElementById("fundModalClose")
    .addEventListener(
      "click",
      closeFundModal
    );

  document
    .getElementById("fundModalOverlay")
    .addEventListener(
      "click",
      e => {

        if (
          e.target.id ===
          "fundModalOverlay"
        ) {
          closeFundModal();
        }
      }
    );

  function closeFundModal() {

    document.getElementById(
      "fundModalOverlay"
    ).hidden = true;

    selectedFundAmount = null;

    document.getElementById(
      "fundAmountInput"
    ).value = "";

    document
      .querySelectorAll(
        ".amount-chip"
      )
      .forEach(c =>
        c.classList.remove(
          "is-active"
        )
      );

    clearFundError();
    resetFundButton();

    updateFeePreview();
  }

  // -------------------------------------------------------
  // Fee preview
  // -------------------------------------------------------

  function updateFeePreview() {

    const feeEl = document.getElementById("fundFeeAmount");
    const receiveEl = document.getElementById("fundReceiveAmount");

    if (!feeEl || !receiveEl) return;

    feeEl.textContent = `₦${FUNDING_FEE.toLocaleString()}`;

    if (!selectedFundAmount || selectedFundAmount < MIN_FUNDING_AMOUNT) {
      receiveEl.textContent = "—";
      return;
    }

    const net =
      selectedFundAmount -
      FUNDING_FEE;

    receiveEl.textContent = `₦${net.toLocaleString()}`;
  }

  // -------------------------------------------------------
  // Amount chips
  // -------------------------------------------------------

  document
    .querySelectorAll(
      ".amount-chip"
    )
    .forEach(chip => {

      chip.addEventListener(
        "click",
        () => {

          document
            .querySelectorAll(
              ".amount-chip"
            )
            .forEach(c =>
              c.classList.remove(
                "is-active"
              )
            );

          chip.classList.add(
            "is-active"
          );

          selectedFundAmount =
            Number(
              chip.dataset.amount
            );

          clearFundError();

          document.getElementById(
            "fundAmountInput"
          ).value =
            selectedFundAmount;

          updateFeePreview();
        }
      );
    });

  document
    .getElementById("fundAmountInput")
    .addEventListener(
      "input",
      e => {

        selectedFundAmount =
          Number(e.target.value) ||
          null;

        clearFundError();

        document
          .querySelectorAll(
            ".amount-chip"
          )
          .forEach(c =>
            c.classList.remove(
              "is-active"
            )
          );

        updateFeePreview();
      }
    );

  // -------------------------------------------------------
  // Show message
  // -------------------------------------------------------

  function showError(message) {

    const messageBox =
      document.getElementById(
        "fundMessage"
      );

    document.getElementById(
      "fundMessageText"
    ).textContent = message;

    messageBox.hidden = false;
  }

  function clearFundError() {
    const messageBox = document.getElementById("fundMessage");

    messageBox.hidden = true;
    document.getElementById("fundMessageText").textContent = "";
  }

  function setFundButtonLoading(label) {
    const btn = document.getElementById("confirmFundBtn");

    btn.disabled = true;
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    btn.textContent = label;
  }

  function resetFundButton() {
    const btn = document.getElementById("confirmFundBtn");

    btn.disabled = false;
    btn.classList.remove("is-loading");
    btn.removeAttribute("aria-busy");
    btn.textContent = "Continue to payment";
  }

  // -------------------------------------------------------
  // Wallet funding (active provider decided on server)
  // -------------------------------------------------------

  const ALLOWED_FLUTTERWAVE_CHECKOUT_HOSTS = new Set([
    "checkout.flutterwave.com",
    "checkout-v2.dev-flutterwave.com",
  ]);

  document
    .getElementById("confirmFundBtn")
    .addEventListener(
      "click",
      () => {
        startWalletCheckout();
      }
    );

  async function startWalletCheckout() {
    clearFundError();

    if (!selectedFundAmount || selectedFundAmount < MIN_FUNDING_AMOUNT) {
      showError(`Enter a valid amount of at least ₦${MIN_FUNDING_AMOUNT}.`);
      return;
    }

    setFundButtonLoading("Starting checkout…");
    try {
      const checkout = await Losub.invoke("payment-create", {
        body: { amount: selectedFundAmount },
      });

      if (checkout.mode === "popup" && checkout.access_code) {
        if (typeof PaystackPop === "undefined") {
          throw new Error("Payment window failed to load. Refresh the page and try again.");
        }
        const popup = new PaystackPop();
        popup.resumeTransaction(checkout.access_code, {
          onSuccess: (transaction) => {
            const ref = transaction?.reference || checkout.reference;
            setFundButtonLoading("Confirming payment…");
            void (async () => {
              const statusEl = document.getElementById("walletPaymentStatus");
              try {
                const data = await Losub.invoke("paystack-verify", {
                  body: { reference: ref },
                });
                if (data.balance === undefined) {
                  throw new Error("Payment was verified, but the wallet balance was not returned.");
                }
                currentBalance = data.balance;
                renderBalance();
                closeFundModal();
                await loadWallet();
                if (statusEl) {
                  statusEl.hidden = false;
                  statusEl.className = "wallet-payment-status wallet-payment-status--success";
                  statusEl.textContent = "Payment confirmed. Your wallet has been funded.";
                }
              } catch (error) {
                showError(
                  `${error.message || "Payment confirmation failed."} Reference: ${ref}`
                );
              } finally {
                resetFundButton();
              }
            })();
          },
          onCancel: () => {
            resetFundButton();
          },
          onClose: () => {
            resetFundButton();
          },
        });
        return;
      }

      if (checkout.mode === "redirect" && checkout.link) {
        const checkoutUrl = new URL(checkout.link);
        if (
          checkoutUrl.protocol !== "https:"
          || !ALLOWED_FLUTTERWAVE_CHECKOUT_HOSTS.has(checkoutUrl.hostname)
        ) {
          throw new Error("Payment returned an invalid checkout link.");
        }
        window.location.assign(checkoutUrl.href);
        return;
      }

      throw new Error("Checkout could not be started. Please try again.");
    } catch (error) {
      resetFundButton();
      showError(error.message || "Couldn't start payment. Please try again.");
      console.error("Wallet checkout error:", error);
    }
  }

  async function handleFlutterwaveReturn() {
    const params = new URLSearchParams(window.location.search);
    const transactionId = params.get("transaction_id");
    const txRef = params.get("tx_ref");
    if (!transactionId && !txRef) return;

    const message = document.getElementById("walletPaymentStatus");
    message.hidden = false;
    if (!transactionId || !txRef) {
      message.className = "wallet-payment-status wallet-payment-status--error";
      message.textContent = "Payment confirmation details were incomplete. Please email support at hello@losubapp.com (or visit /help#contact).";
      return;
    }

    message.className = "wallet-payment-status";
    message.textContent = "Confirming your payment…";
    try {
      const data = await Losub.invoke("flutterwave-verify", {
        body: { transaction_id: transactionId, tx_ref: txRef },
      });
      if (data.balance === undefined) {
        throw new Error("Payment was verified, but the wallet balance was not returned.");
      }
      currentBalance = data.balance;
      renderBalance();
      await loadWallet();
      message.className = "wallet-payment-status wallet-payment-status--success";
      message.textContent = "Payment confirmed. Your wallet has been funded.";

      params.delete("status");
      params.delete("transaction_id");
      params.delete("tx_ref");
      const query = params.toString();
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
      );
    } catch (error) {
      message.className = "wallet-payment-status wallet-payment-status--error";
      message.textContent = `${error.message || "Payment confirmation failed."} Reference: ${txRef}`;
    }
  }

  // -------------------------------------------------------
  // Download PDF
  // -------------------------------------------------------

  document
    .getElementById("downloadPdfBtn")
    .addEventListener(
      "click",
      () => {

        const { jsPDF } =
          window.jspdf;

        const doc =
          new jsPDF();

        const transactions =
          getFilteredTransactions();

        doc.setFontSize(16);

        doc.text(
          "Losub — Wallet Statement",
          14,
          18
        );

        doc.setFontSize(10);

        doc.text(
          `Generated: ${LosubDate.formatDate(new Date())}`,
          14,
          25
        );

        doc.text(
          `Balance: ${fmt(currentBalance)}`,
          14,
          31
        );

        let y = 42;

        doc.setFontSize(11);

        doc.text(
          "Date",
          14,
          y
        );

        doc.text(
          "Description",
          55,
          y
        );

        doc.text(
          "Amount",
          170,
          y
        );

        y += 6;

        doc.line(
          14,
          y - 3,
          196,
          y - 3
        );

        transactions.forEach(
          tx => {

            if (y > 280) {
              doc.addPage();
              y = 20;
            }

            const dateStr = LosubDate.formatDate(tx.created_at);

            const amountStr =
              `${
                tx.amount > 0
                  ? "+"
                  : "-"
              }${fmt(tx.amount)}`;

            doc.text(
              dateStr,
              14,
              y
            );

            doc.text(
              tx.description,
              55,
              y
            );

            doc.text(
              amountStr,
              170,
              y
            );

            y += 8;
          }
        );

        doc.save(
          "losub-wallet-statement.pdf"
        );
      }
    );

  // -------------------------------------------------------
  // Initial load
  // -------------------------------------------------------

  (async function init() {
    await loadWallet();
    await handleFlutterwaveReturn();
  })();
});