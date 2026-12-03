(() => {
  "use strict";
  // Read-only rendering of already validated, checked-in milestone observations.
  const byId = id => document.getElementById(id);
  const select = byId("showcase-milestone");
  const slider = byId("spotlight-tick");
  const playButton = byId("spotlight-play");
  const readout = byId("spotlight-readout");
  const metrics = byId("spotlight-metrics");
  const summary = byId("m4-run-summary");
  const heading = byId("showcase-player-title");
  const tag = byId("showcase-mode-tag");
  const subtitle = byId("showcase-mode-subtitle");
  const description = byId("showcase-run-description");
  const source = byId("showcase-source");
  if (![select, slider, playButton, readout, metrics, summary, heading, tag, description, source].every(Boolean)) return;
  let playbackTimer = null;
  function stopPlayback() {
    if (playbackTimer !== null) window.clearInterval(playbackTimer);
    playbackTimer = null;
    playButton.textContent = "▶ Play";
    playButton.setAttribute("aria-pressed", "false");
    // During automatic playback, do not queue an announcement every 850ms.
    // Manual scrubbing and paused selections remain polite live updates.
    readout.setAttribute("aria-live", "polite");
  }
  // Playback is opt-in and advances existing samples only; it never runs the economy.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPlayback();
  });
  // Navigation and BFCache restoration must not preserve an armed playback timer.
  // Returning to this page keeps the selected sample but requires explicit Play.
  window.addEventListener("pagehide", stopPlayback);
  const runs = { m4: { status: "loading" }, m3: { status: "loading" } };
  // Preserve the difference between a positive observation and an exact zero.
  const num = v => {
    const rounded = Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return v > 0 && rounded === "0.00" ? "<0.01" : rounded;
  };
  const pct = v => {
    const rounded = (v * 100).toFixed(1);
    return v > 0 && rounded === "0.0" ? "<0.1%" : rounded + "%";
  };
  const nonnegative = v => typeof v === "number" && Number.isFinite(v) && v >= 0;
  const label = v => typeof v === "string" && v.trim().length > 0;

  // M3's detail viewer has a separate schema guard. A showcase projection must
  // also check the exact numbers and labels it will display, including units.
  function validateM3(p) {
    if (!p || p.milestone !== "M3" || p.requirement !== "REQ-VISUALIZATION-006") return "not an M3 artifact";
    if (!p.scenario || !Number.isSafeInteger(p.scenario.ticksExecuted) || p.scenario.ticksExecuted < 0 ||
        !label(p.scenario.scenarioId)) return "invalid M3 scenario";
    if (!p.market || !["regionName", "goodName", "quantityUnitLabel", "currencyCode"].every(k => label(p.market[k])))
      return "missing M3 market units";
    if (!Array.isArray(p.ticks)) return "missing M3 observations";
    let previous = 0;
    for (const tick of p.ticks) {
      if (!tick || !Number.isSafeInteger(tick.tick) || tick.tick <= previous ||
          tick.tick > p.scenario.ticksExecuted) return "invalid or unordered M3 tick";
      if (!["sellerNetPrice", "householdGrossPrice", "clearedQuantity", "unmetDemandQuantity",
            "sellerNetReceipt", "buyerGrossCost", "consumptionTaxCollected"].every(k => nonnegative(tick[k]))) return "invalid M3 metric";
      previous = tick.tick;
    }
    if (p.ticks.length || p.scenario.ticksExecuted === 0) {
      if (!p.totals || !nonnegative(p.totals.clearedQuantity) ||
          !nonnegative(p.totals.buyerGrossCost) || !nonnegative(p.totals.consumptionTaxCollected) ||
          !nonnegative(p.totals.sellerNetReceipt)) return "invalid M3 totals";
      // Every observed realized flow must fit its whole-run total, individually
      // AND together. Sparse histories need not equal the full run, but their
      // sampled subtotals cannot exceed it. Allow only floating-point summation
      // noise, not a missing physical or monetary source.
      const flowFields = ["clearedQuantity", "sellerNetReceipt", "buyerGrossCost", "consumptionTaxCollected"];
      if (p.ticks.some(tick => flowFields.some(field => tick[field] > p.totals[field]))) {
        return "M3 observation exceeds whole-run total";
      }
      for (const field of flowFields) {
        const sampled = p.ticks.reduce((sum, tick) => sum + tick[field], 0);
        const total = p.totals[field];
        const roundingMargin = Math.max(1e-9,
          8 * Number.EPSILON * p.ticks.length * Math.max(1, sampled, total));
        if (!Number.isFinite(sampled) || sampled - total > roundingMargin) {
          return "M3 observations exceed whole-run total";
        }
      }

      // The buyer's observed debit must equal the seller's receipt plus the
      // treasury's tax. A valid aggregate cannot excuse a fabricated tick, and
      // the receipt advertised by the detailed M3 panel must agree with totals.
      const settlement = p.settlementIdentity;
      if (!nonnegative(p.totals.sellerNetReceipt) || !settlement ||
          !nonnegative(settlement.buyerGrossCost) ||
          !nonnegative(settlement.sellerNetReceiptPlusTax) ||
          !Number.isFinite(settlement.residual) ||
          !nonnegative(settlement.moneyEpsilon)) return "invalid M3 settlement receipt";
      // The static M3 preview uses the canonical 1e-9 money tolerance. Do not
      // allow a forged artifact's larger declared epsilon to bless bad money.
      const epsilon = Math.min(settlement.moneyEpsilon, 1e-9);
      const closeMoney = (a, b) => Number.isFinite(a) && Number.isFinite(b) &&
        (p.scenario.ticksExecuted === 0 ? a === b : Math.abs(a - b) <= Math.max(epsilon,
          8 * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b))));
      if (!closeMoney(p.totals.buyerGrossCost,
            p.totals.sellerNetReceipt + p.totals.consumptionTaxCollected)) {
        return "M3 cumulative settlement mismatch";
      }
      if (!closeMoney(settlement.buyerGrossCost, p.totals.buyerGrossCost) ||
          !closeMoney(settlement.sellerNetReceiptPlusTax,
            p.totals.sellerNetReceipt + p.totals.consumptionTaxCollected) ||
          !closeMoney(settlement.residual,
            settlement.buyerGrossCost - settlement.sellerNetReceiptPlusTax)) {
        return "M3 settlement receipt mismatch";
      }
      if (p.ticks.some(tick => !closeMoney(tick.buyerGrossCost,
            tick.sellerNetReceipt + tick.consumptionTaxCollected))) {
        return "M3 tick settlement mismatch";
      }
      // With every executed tick present, no unobserved flow remains.
      if (p.ticks.length === p.scenario.ticksExecuted) {
        for (const field of flowFields) {
          const sampled = p.ticks.reduce((sum, tick) => sum + tick[field], 0);
          const total = p.totals[field];
          const roundingMargin = Math.max(1e-9,
            8 * Number.EPSILON * p.ticks.length * Math.max(1, sampled, total));
          if (p.scenario.ticksExecuted === 0 ? total !== 0 : Math.abs(sampled - total) > roundingMargin) {
            return "M3 complete history total mismatch";
          }
        }
      }
    }
    return null;
  }

  function card(field, title, value, unit) {
    const node = document.createElement("div");
    node.dataset.spotlight = field;
    const dt = document.createElement("dt");
    dt.textContent = title;
    const dd = document.createElement("dd");
    dd.append(document.createTextNode(value));
    const small = document.createElement("small");
    small.textContent = unit;
    dd.appendChild(small);
    node.append(dt, dd);
    return node;
  }

  function unavailable(message) {
    stopPlayback();
    playButton.disabled = true;
    slider.disabled = true;
    slider.removeAttribute("aria-valuetext");
    slider.value = "0";
    slider.max = "0";
    readout.textContent = message;
    metrics.textContent = "No verified sampled values are available.";
  }

  function renderTick() {
    const mode = select.value;
    const run = runs[mode];
    if (!run || run.status !== "ready") return;
    const samples = mode === "m4" ? run.data.samples : run.data.ticks;
    const i = Number(slider.value);
    if (!Number.isSafeInteger(i) || i < 0 || i >= samples.length) return unavailable("Selected sample unavailable");
    const tick = samples[i];
    readout.textContent = "tick " + tick.tick + " · sample " + (i + 1) + " of " + samples.length;
    // The range's native numeric value is a sample index, not an economy tick.
    // Expose the actual recorded tick to assistive technology on every update.
    slider.setAttribute("aria-valuetext", "Tick " + tick.tick +
      ", sample " + (i + 1) + " of " + samples.length);
    let cards;
    if (mode === "m4") {
      const u = run.data.region;
      cards = [
        ["outputProduced", "Realized output", num(tick.outputProduced), u.goodsUnitLabel + " / tick"],
        ["employedWorkers", "Employment", num(tick.employedWorkers), u.workerUnitLabel],
        ["essentialCoverage", "Essential-need coverage", pct(tick.essentialCoverage), "of target"],
        ["grossWagesPaid", "Gross wages paid", num(tick.grossWagesPaid), u.currencyCode + " / tick"],
        ["installedCapital", "Installed capital", num(tick.installedCapital), u.capitalUnitLabel],
      ];
    } else {
      const u = run.data.market;
      cards = [
        ["sellerNetPrice", "Seller-net price", num(tick.sellerNetPrice), u.currencyCode + " / " + u.quantityUnitLabel],
        ["householdGrossPrice", "Buyer-gross price", num(tick.householdGrossPrice), u.currencyCode + " / " + u.quantityUnitLabel],
        ["clearedQuantity", "Quantity cleared", num(tick.clearedQuantity), u.quantityUnitLabel + " / tick"],
        ["unmetDemandQuantity", "Unmet demand", num(tick.unmetDemandQuantity), u.quantityUnitLabel + " / tick"],
        ["buyerGrossCost", "Buyers paid", num(tick.buyerGrossCost), u.currencyCode + " / tick"],
        ["consumptionTaxCollected", "Consumption tax collected", num(tick.consumptionTaxCollected), u.currencyCode + " / tick"],
      ];
    }
    metrics.replaceChildren(...cards.map(args => card(...args)));
  }

  function render() {
    const mode = select.value;
    const run = runs[mode];
    if (!run) return;
    const m4 = mode === "m4";
    tag.textContent = m4 ? "M4 SAVED RUN" : "M3 MARKET RUN";
    if (subtitle) subtitle.textContent = m4
      ? "Physical production · labor · essential needs"
      : "Prices · market clearing · payments";
    heading.textContent = m4 ? "An economy at a glance" : "Inside a local market";
    description.textContent = m4
      ? "Scrub actual sampled ticks from a validated closed-economy run. These values measure what happened, not why."
      : "Scrub real market ticks. Prices, physical quantities and cash transfers have separate units.";
    if (run.status !== "ready") {
      source.textContent = run.status === "loading"
        ? "Awaiting " + mode.toUpperCase() + " artifact validation."
        : "No validated " + mode.toUpperCase() + " artifact is available for this selection.";
      summary.textContent = run.status === "loading" ? "Loading verified " + mode.toUpperCase() + " observations…" :
        "No validated " + mode.toUpperCase() + " observations were loaded.";
      return unavailable(run.status === "loading" ? "Loading samples…" : run.error);
    }
    const selectedFiles = new URLSearchParams(location.search).getAll("m4");
    const sourceFile = m4 && selectedFiles.length === 1 ? selectedFiles[0] : "m4-preview.json";
    source.textContent = m4
      ? "Selected validated " + sourceFile + " artifact. Detailed charts and exact values live in the M4 chapter."
      : "Validated m3-preview.json artifact. Detailed charts and settlement receipts live in the M3 chapter.";
    const data = run.data;
    const samples = m4 ? data.samples : data.ticks;
    if (m4) {
      const first = samples[0], last = samples[samples.length - 1];
      // Report endpoints of the validated recording, not an inferred path or cause.
      // Output and employment use exact numeric strings; coverage uses one decimal
      // with a separate label for positive values that would round to zero.
      summary.textContent = "Selected scenario: " + (label(data.scenario.scenarioId) ? data.scenario.scenarioId : "unnamed scenario") +
        ". Run length: " + data.scenario.ticksExecuted + " ticks. " +
        (samples.length ? "Observed endpoints (ticks " + first.tick + "–" + last.tick + "): output " +
          first.outputProduced + " → " + last.outputProduced + " " + data.region.goodsUnitLabel + "/tick; employment " +
          first.employedWorkers + " → " + last.employedWorkers + " " + data.region.workerUnitLabel +
          "; essential-need coverage " + pct(first.essentialCoverage) + " → " + pct(last.essentialCoverage) +
          ". Sampled values only; they do not establish the cause or the path between samples." :
          "No sampled ticks or observed output values.");
    } else {
      summary.textContent = "Selected market: " + data.market.goodName + " in " + data.market.regionName +
        ". Scenario: " + data.scenario.scenarioId + ". Run length: " + data.scenario.ticksExecuted + " ticks. " +
        (samples.length ? "Cumulative clearing: " + num(data.totals.clearedQuantity) + " " + data.market.quantityUnitLabel +
          "; buyers paid " + num(data.totals.buyerGrossCost) + " " + data.market.currencyCode + "." : "No market observations recorded.");
    }
    if (!samples.length) return unavailable("This run has no observed ticks");
    slider.disabled = false;
    playButton.disabled = samples.length < 2;
    slider.min = "0";
    slider.max = String(samples.length - 1);
    slider.step = "1";
    // Lead with the earliest observed working-economy sample, not a later
    // zero-activity ending. Retain every actual tick for manual exploration.
    // An entirely inactive run truthfully starts at its first observation.
    const workingIndex = m4
      ? samples.findIndex(tick => tick.outputProduced > 0 &&
          tick.employedWorkers > 0 && tick.grossWagesPaid > 0 &&
          tick.essentialCoverage > 0)
      : -1;
    slider.value = String(m4 ? Math.max(workingIndex, 0) : samples.length - 1);
    renderTick();
  }

  select.addEventListener("change", () => { stopPlayback(); render(); });
  slider.addEventListener("input", () => { stopPlayback(); renderTick(); });
  playButton.addEventListener("click", () => {
    if (playbackTimer !== null) return stopPlayback();
    if (playButton.disabled || slider.disabled) return;
    // Automatic sample stepping must not flood screen-reader live queues.
    // The scrubber still exposes each actual tick via aria-valuetext.
    readout.setAttribute("aria-live", "off");
    // Replaying a finished saved run starts at its real first observation.
    if (Number(slider.value) >= Number(slider.max)) slider.value = "0";
    renderTick();
    playButton.textContent = "Ⅱ Pause";
    playButton.setAttribute("aria-pressed", "true");
    playbackTimer = window.setInterval(() => {
      const next = Number(slider.value) + 1;
      if (!Number.isSafeInteger(next) || next > Number(slider.max)) return stopPlayback();
      slider.value = String(next);
      renderTick();
      if (next === Number(slider.max)) stopPlayback();
    }, 850);
  });
  window.showcaseSavedRun = {
    validateM3,
    ready(mode, data) {
      if (!Object.prototype.hasOwnProperty.call(runs, mode)) return;
      const problem = mode === "m3" ? validateM3(data) : (!data || !Array.isArray(data.samples) ? "invalid M4 observations" : null);
      runs[mode] = problem ? { status: "error", error: "Saved run could not be displayed: " + problem } : { status: "ready", data };
      // A newer payload supersedes the currently displayed recording.
      // Do not let the old timer play through a replacement sample set.
      if (select.value === mode) { stopPlayback(); render(); }
    },
    failure(mode, message) {
      if (!Object.prototype.hasOwnProperty.call(runs, mode)) return;
      runs[mode] = { status: "error", error: String(message) };
      if (select.value === mode) render();
    },
  };
  render();
})();
