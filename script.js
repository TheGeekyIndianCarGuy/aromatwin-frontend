/**
 * script.js — AromaTwin v2.1 Frontend State Machine
 * ===================================================
 *
 * BUG FIXES IN THIS VERSION
 * ─────────────────────────────────────────────────────────────────────────────
 * FIX 1 — 422 on /refine (round_number mismatch)
 *   BEFORE:
 *     renderRefinementActions called: submitRefinement(roundNum + 1)
 *     submitRefinement(nextRound) sent: round_number: nextRound - 1
 *     When roundNum=0 → nextRound=1 → round_number=0 → Pydantic ge=1 → 422
 *
 *   AFTER:
 *     renderRefinementActions calls: submitRefinement(roundNum)   ← current round
 *     submitRefinement(currentRound) sends: round_number: currentRound
 *     When roundNum=0 → round_number=0 → Pydantic ge=0 → 200 OK ✓
 *
 * FIX 2 — Infinite refinement (no round cap)
 *   • Removed MAX_ROUNDS constant.
 *   • renderRefinementActions always renders the "Refine Further" button.
 *   • Round dots are decorative (cycle 1→2→3→1…) — no cap visually implied.
 *   • has_more_rounds from API is ignored for button visibility (always shown).
 *
 * FIX 3 — Revisit state supports refinement
 *   • handleRecommendResponse REVISIT branch now passes showRatingInput=true.
 *   • revisitActions gets the same refine button as refineActions.
 *   • After first "Refine Further" from Revisit the state transitions to
 *     REFINEMENT so both paths share the same infinite loop UI.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * STATE MACHINE
 * ─────────────────────────────────────────────────────────────────────────────
 *  LOGIN  →(new)→  CALIBRATION  ─→  REFINEMENT  ─→  CHECKOUT
 *         →(ret)→  REVISIT      ─→  REFINEMENT  ─/
 *
 *  Any active state: RESET button → CALIBRATION
 * ─────────────────────────────────────────────────────────────────────────────
 */

"use strict";

// ── Configuration ─────────────────────────────────────────────────────────────
const API = "https://aromatwin-backend.onrender.com";
// MAX_ROUNDS removed — infinite refinement

// ── Application State ─────────────────────────────────────────────────────────
const S = {
  phone:           null,   // string
  visitCount:      0,
  currentState:    "LOGIN",
  currentRound:    0,      // the last round_number returned by the API
  anchors:         [],     // AnchorPerfume[] from GET /anchors
  currentRecs:     [],     // PerfumeCard[] currently on screen
  selectedPerfume: null,   // { name, brand } for purchase
  radarChart:      null,   // Chart.js instance
};

const STATE_META = {
  LOGIN:       { tag: "01 · Customer Interface",     title: "Welcome to <em>Maison L'Oréal</em>" },
  CALIBRATION: { tag: "02 · Scent Calibration",      title: "The <em>Five Pillars</em> of Fragrance" },
  REFINEMENT:  { tag: "03 · AI Refinement Engine",   title: "Your <em>Personalised</em> Recommendations" },
  CHECKOUT:    { tag: "04 · Purchase Confirmation",  title: "<em>Transaction</em> Complete" },
  REVISIT:     { tag: "03 · Returning Journey",      title: "Your <em>Scent Passport</em> — Revisited" },
};

const RADAR_LABELS = {
  floral:         "Floral",
  woody:          "Woody",
  fresh_citrus:   "Fresh & Citrus",
  warm_spicy:     "Warm & Spicy",
  sweet_gourmand: "Sweet & Gourmand",
};


// ══════════════════════════════════════════════════════════════════════════════
//  BOOT
// ══════════════════════════════════════════════════════════════════════════════

document.addEventListener("DOMContentLoaded", async () => {
  log("System initialising…", "dim");
  initRadar();
  await loadAnchors();
  log("Ready — awaiting customer login.", "gold");
});

async function loadAnchors() {
  try {
    const res = await fetch(`${API}/anchors`);
    if (!res.ok) throw new Error("anchors endpoint failed");
    S.anchors = await res.json();
    renderCalibrationCards();
    log("Calibration anchors loaded.", "dim");
  } catch (e) {
    log(`WARN: ${e.message}. Is the server running on port 8000?`, "err");
    showToast("Cannot reach API. Is uvicorn running on port 8000?");
  }
}


// ══════════════════════════════════════════════════════════════════════════════
//  STATE MACHINE CORE
// ══════════════════════════════════════════════════════════════════════════════

function gotoState(newState) {
  S.currentState = newState;

  // Hide all, show target
  document.querySelectorAll(".state").forEach(el => el.classList.remove("active"));
  const target = document.getElementById(`state-${newState.toLowerCase()}`);
  if (target) target.classList.add("active");

  // Pane header
  const meta = STATE_META[newState] || {};
  document.getElementById("paneTag").textContent  = meta.tag   || "";
  document.getElementById("paneTitle").innerHTML  = meta.title || "";

  // Breadcrumb
  const order   = { LOGIN:0, CALIBRATION:1, REFINEMENT:2, REVISIT:2, CHECKOUT:3 };
  const current = order[newState] ?? 0;
  ["step-login","step-calib","step-refine","step-checkout"].forEach((id, i) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove("active", "done");
    if      (i === current) el.classList.add("active");
    else if (i <  current)  el.classList.add("done");
  });

  // Reset button visibility
  const showReset = ["REFINEMENT", "REVISIT"].includes(newState);
  document.getElementById("resetBtn").style.display = showReset ? "block" : "none";

  // CRM state label
  document.getElementById("crm-state").textContent = newState;

  log(`→ State: ${newState}`, "gold");
}


// ══════════════════════════════════════════════════════════════════════════════
//  STATE 1 — LOGIN
// ══════════════════════════════════════════════════════════════════════════════

window.submitLogin = async function () {
  const raw   = document.getElementById("phoneInput").value.trim();
  const phone = raw.replace(/\D/g, "");
  if (phone.length < 7) { showToast("Please enter a valid phone number."); return; }

  loading(true, "Checking your profile…");
  try {
    const res  = await apiPost("/login", { phone_number: phone });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Login failed");

    S.phone      = data.phone_number;
    S.visitCount = data.visit_count;

    document.getElementById("sessionLabel").textContent = `···${phone.slice(-4)}`;
    updateCRM({ phone, visit: data.visit_count });
    log(`Login OK: ${phone} — Visit #${data.visit_count}`, "gold");

    if (data.is_new_user) {
      gotoState("CALIBRATION");
    } else {
      await callRevisit(phone, data.visit_count);
    }
  } catch (e) {
    log(`Login error: ${e.message}`, "err");
    showToast(`Login failed: ${e.message}`);
  } finally {
    loading(false);
  }
};


// ══════════════════════════════════════════════════════════════════════════════
//  STATE 2 — CALIBRATION
// ══════════════════════════════════════════════════════════════════════════════

function renderCalibrationCards() {
  const list = document.getElementById("anchorList");
  if (!list || S.anchors.length === 0) return;
  list.innerHTML = "";

  S.anchors.forEach(anchor => {
    const card = document.createElement("div");
    card.className = "anchor-card";
    card.innerHTML = `
      <div class="anchor-icon-wrap"
           style="background:${anchor.accent_color}22;border:1px solid ${anchor.accent_color}55;">
        <span style="color:${anchor.accent_color};font-size:22px;">${anchor.icon}</span>
      </div>
      <div class="anchor-meta">
        <div class="anchor-family" style="color:${anchor.accent_color};">${anchor.family_label}</div>
        <div class="anchor-name">${anchor.display_name}</div>
        <div class="anchor-brand">${anchor.brand.replace(/-/g," ").replace(/\b\w/g,c=>c.toUpperCase())}</div>
        <div class="anchor-notes">
          ↑ ${anchor.top_notes.split(",")[0].trim()} ·
          ↕ ${anchor.heart_notes.split(",")[0].trim()} ·
          ↓ ${anchor.base_notes.split(",")[0].trim()}
        </div>
      </div>
      <div class="rating-block">
        <span class="rating-num" id="rv-${anchor.key}">5</span>
        <input type="range" class="rating-slider" min="1" max="10" step="0.5"
               value="5" id="rs-${anchor.key}"
               data-key="${anchor.key}"
               oninput="updateAnchorSlider(this)"
               style="--pct:44%;"/>
        <span style="font-size:9px;color:var(--ghost);letter-spacing:1px;">1 ← → 10</span>
      </div>
    `;
    list.appendChild(card);
  });
}

window.updateAnchorSlider = function (el) {
  const val = parseFloat(el.value);
  const pct = ((val - 1) / 9) * 100;
  el.style.setProperty("--pct", `${pct}%`);
  const numEl = document.getElementById(`rv-${el.dataset.key}`);
  if (numEl) numEl.textContent = Number.isInteger(val) ? val : val.toFixed(1);
};

window.submitCalibration = async function () {
  if (S.anchors.length === 0) { showToast("Anchors not loaded. Refresh the page."); return; }

  const ratings = S.anchors.map(a => ({
    perfume_key: a.key,
    rating: parseFloat(document.getElementById(`rs-${a.key}`)?.value || "5"),
  }));

  loading(true, "Building Scent Passport…");
  log("Calibration submitted — computing MAUT vector…", "gold");

  try {
    const res  = await apiPost("/calibrate", { phone_number: S.phone, ratings });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Calibration failed");

    log("MAUT vector computed. Stage 1 cosine scan complete.", "gold");

    // Calibration returns round_number=0 — route to REFINEMENT
    handleRecommendResponse(data, "REFINEMENT");
  } catch (e) {
    log(`Calibration error: ${e.message}`, "err");
    showToast(`Error: ${e.message}`);
  } finally {
    loading(false);
  }
};


// ══════════════════════════════════════════════════════════════════════════════
//  STATE 3 — REFINEMENT LOOP (infinite)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Renders the 3 recommendation cards into the given container.
 *
 * containerID     : "recList" (REFINEMENT) or "revisitList" (REVISIT)
 * showRatingInput : always true now — both states need rating inputs for
 *                   the infinite refinement loop to function.
 */
function renderRecCards(recs, containerID, showRatingInput = true) {
  const container = document.getElementById(containerID);
  if (!container) return;
  container.innerHTML = "";
  S.currentRecs     = recs;
  S.selectedPerfume = null;

  recs.forEach((p, i) => {
    const card = document.createElement("div");
    card.className = "rec-card fade-up";
    card.style.animationDelay = `${i * 140}ms`;
    card.id = `rcard-${i}`;

    const badge = p.is_wildcard
      ? `<div class="wild-badge">✦ Olfactive Discovery</div>`
      : (i === 0
          ? `<div class="rank-badge">✦ Best Match</div>`
          : `<div class="rank-badge">#${p.rank}</div>`);

    const chips = (p.matched_accords || []).map(a =>
      `<span class="accord-chip${p.is_wildcard ? " wild" : ""}">${a}</span>`
    ).join("");

    const affinity  = Math.round(p.cosine_score  * 100);
    const noteMatch = Math.round(p.jaccard_score * 100);

    // Rating input is always rendered so submitRefinement can collect ratings
    // from either the recList (REFINEMENT) or revisitList (REVISIT) container.
    const ratingHTML = `
      <div class="card-rating-wrap">
        <input type="number" class="crating-input"
               id="crate-${i}" min="1" max="10" placeholder="—"
               title="Rate this fragrance 1-10"/>
        <span class="crating-label">/ 10</span>
      </div>`;

    card.innerHTML = `
      ${badge}
      <div class="rc-brand">${p.brand} · ${p.country} · ${p.gender}</div>
      <div class="rc-name">${p.name}</div>

      <div class="score-row">
        <div class="spill"><span class="spill-l">Accord</span><span class="spill-v">${affinity}%</span></div>
        <div class="spill"><span class="spill-l">Notes</span><span class="spill-v">${noteMatch}%</span></div>
      </div>

      ${chips ? `<div class="accord-chips">${chips}</div>` : ""}

      <div class="notes-grid">
        <div class="note-row">
          <span class="note-tier">Top</span>
          <span class="note-val">${fmtNotes(p.top_notes)}</span>
        </div>
        <div class="note-row">
          <span class="note-tier">Heart</span>
          <span class="note-val">${fmtNotes(p.heart_notes)}</span>
        </div>
        <div class="note-row">
          <span class="note-tier base">Base ×1.5</span>
          <span class="note-val base">${fmtNotes(p.base_notes)}</span>
        </div>
      </div>

      <div class="explain">${p.explainability_tag}</div>

      <div class="card-actions">
        ${ratingHTML}
        <button class="btn-select" id="sel-${i}"
                onclick="selectCard(${i}, '${esc(p.name)}', '${esc(p.brand)}')">
          Select
        </button>
        <button class="btn-purchase"
                onclick="triggerCheckout(${i}, '${esc(p.name)}', '${esc(p.brand)}')">
          Purchase
        </button>
      </div>

    `;

    container.appendChild(card);
  });
}

/**
 * Renders the "Refine Further" button and updates round indicators.
 *
 * FIX: The button now calls submitRefinement(roundNum) — passing the CURRENT
 * round number directly, NOT roundNum + 1.
 *
 * This means submitRefinement receives currentRound and sends:
 *   round_number: currentRound   (0 on first call → passes ge=0 ✓)
 *
 * Round dots cycle decoratively (1→2→3→1…) — no upper limit implied.
 *
 * actionsContainerID: "refineActions" for REFINEMENT, "revisitActions" for REVISIT.
 * targetState: which state to navigate to after the refine response returns.
 */
function renderRefinementActions(roundNum, actionsContainerID, targetState = "REFINEMENT") {
  const container = document.getElementById(actionsContainerID);
  if (!container) return;
  container.innerHTML = "";

  // Update round banner (only present in the REFINEMENT state section)
  const roundLabel = document.getElementById("roundLabel");
  if (roundLabel) {
    roundLabel.textContent = roundNum === 0
      ? "Initial Recommendations"
      : `Refinement Round ${roundNum}`;
  }

  // Decorative dots — cycle 1→2→3→1… visually; no cap
  for (let i = 1; i <= 3; i++) {
    const d = document.getElementById(`rdot${i}`);
    if (d) d.classList.toggle("filled", i <= ((roundNum % 3) || 3));
  }

  // "Refine Further" button — ALWAYS shown (infinite loop)
  const refBtn = document.createElement("button");
  refBtn.className  = "btn-primary";
  refBtn.style.flex = "1";
  refBtn.innerHTML  = `<span>◈ &nbsp; Refine Further</span>`;

  /*
   * FIX: Pass roundNum (current round) directly to submitRefinement.
   * submitRefinement will send round_number: currentRound to the API.
   * Previously this was submitRefinement(roundNum + 1) which caused the
   * off-by-one that resulted in round_number=0 failing ge=1 validation.
   */
  refBtn.onclick = () => submitRefinement(roundNum, targetState);
  container.appendChild(refBtn);

  // CRM update
  updateCRM({ round: roundNum });
}

window.selectCard = function (idx, name, brand) {
  document.querySelectorAll(".rec-card").forEach(c => c.classList.remove("selected-card"));
  document.querySelectorAll(".btn-select").forEach(b => { b.classList.remove("active"); b.textContent = "Select"; });

  const card = document.getElementById(`rcard-${idx}`);
  const btn  = document.getElementById(`sel-${idx}`);
  if (card) card.classList.add("selected-card");
  if (btn)  { btn.classList.add("active"); btn.textContent = "✓ Selected"; }

  S.selectedPerfume = { name, brand };
};

/**
 * Collects ratings from visible crate-${i} inputs and calls POST /refine.
 *
 * FIX: Parameter renamed from nextRound to currentRound for clarity.
 *      Payload sends round_number: currentRound  (not currentRound - 1).
 *      This aligns with the corrected Pydantic schema (ge=0).
 *
 * @param {number} currentRound  - The round number being completed (0-based).
 * @param {string} responseState - "REFINEMENT" to go to/stay in refinement state.
 */
window.submitRefinement = async function (currentRound, responseState = "REFINEMENT") {
  // Collect ratings from any crate-${i} inputs currently in the DOM
  const ratings = [];
  S.currentRecs.forEach((p, i) => {
    const el  = document.getElementById(`crate-${i}`);
    const val = el ? parseFloat(el.value) : NaN;
    if (!isNaN(val) && val >= 1 && val <= 10) {
      ratings.push({ perfume_name: p.name, rating: val });
    }
  });

  if (ratings.length === 0) {
    showToast("Please rate at least one fragrance before refining.");
    return;
  }

  loading(true, "Applying Rocchio refinement…");
  log(`Completing round ${currentRound} — updating MAUT vector via Rocchio…`, "gold");

  try {
    const res = await apiPost("/refine", {
      phone_number: S.phone,
      round_number: currentRound,   // ← FIX: was (nextRound - 1), now direct
      ratings,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Refinement failed");

    log(`Rocchio done. New round ${data.round_number} recommendations ready.`, "gold");

    // Always route to REFINEMENT regardless of origin (revisit or calibration)
    handleRecommendResponse(data, "REFINEMENT");
  } catch (e) {
    log(`Refinement error: ${e.message}`, "err");
    showToast(`Error: ${e.message}`);
  } finally {
    loading(false);
  }
};


// ══════════════════════════════════════════════════════════════════════════════
//  SHARED — handleRecommendResponse
//  Called after /calibrate, /refine, and /revisit
// ══════════════════════════════════════════════════════════════════════════════

function handleRecommendResponse(data, targetState) {
  S.currentRound = data.round_number;

  // Update radar with new MAUT projection
  updateRadar(data.radar_data);

  // Dominant family for CRM panel
  const dominant = Object.entries(data.radar_data)
    .sort((a, b) => b[1] - a[1])[0]?.[0] ?? "—";
  updateCRM({ round: data.round_number, family: dominant });

  if (targetState === "REVISIT") {
    /*
     * FIX: REVISIT now renders with showRatingInput=true so the user can
     * rate the wildcard/safe-bet cards and click "Refine Further".
     * The refine button in revisitActions calls submitRefinement(0, "REFINEMENT")
     * which completes round 0 and transitions cleanly to the REFINEMENT state.
     */
    renderRecCards(data.recommendations, "revisitList", true);
    renderRefinementActions(data.round_number, "revisitActions", "REFINEMENT");
    gotoState("REVISIT");
  } else {
    // REFINEMENT state — standard infinite loop
    renderRecCards(data.recommendations, "recList", true);
    renderRefinementActions(data.round_number, "refineActions", "REFINEMENT");
    gotoState("REFINEMENT");
  }

  // Log each result to terminal
  data.recommendations.forEach(p => {
    const flag = p.is_wildcard ? " [WILDCARD]" : "";
    log(`  #${p.rank} ${p.brand} "${p.name}"${flag} · J:${p.jaccard_score}`, "dim");
  });
}


// ══════════════════════════════════════════════════════════════════════════════
//  STATE 4 — CHECKOUT
// ══════════════════════════════════════════════════════════════════════════════

window.triggerCheckout = async function (idx, name, brand) {
  if (!S.phone) { showToast("No active session."); return; }

  loading(true, "Logging purchase…");
  try {
    const res  = await apiPost("/checkout", {
      phone_number: S.phone,
      perfume_name: name,
      brand,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Checkout failed");

    log(`PURCHASE: ${brand} "${name}" logged for ${S.phone}`, "gold");

    document.getElementById("purchaseDetail").innerHTML = `
      <div class="pd-brand">${brand}</div>
      <div class="pd-name">${name}</div>
    `;
    gotoState("CHECKOUT");
  } catch (e) {
    log(`Checkout error: ${e.message}`, "err");
    showToast(`Error: ${e.message}`);
  } finally {
    loading(false);
  }
};

window.startNewSession = function () {
  S.phone        = null;
  S.currentRound = 0;
  document.getElementById("phoneInput").value = "";
  document.getElementById("sessionLabel").textContent = "—";
  updateCRM({ phone:"—", visit:"—", round:"—", family:"—" });
  updateRadar(null);
  gotoState("LOGIN");
  log("Session ended. Ready for new customer.", "gold");
};


// ══════════════════════════════════════════════════════════════════════════════
//  STATE 5 — REVISIT
// ══════════════════════════════════════════════════════════════════════════════

async function callRevisit(phone, visitCount) {
  loading(true, "Loading your Scent Passport…");
  log(`Returning customer (Visit #${visitCount}) — fetching Scent Passport…`, "gold");

  try {
    const res  = await fetch(
      `${API}/revisit?phone_number=${encodeURIComponent(phone)}`,
      { method: "POST" }
    );
    const data = await res.json();

    if (!res.ok) {
      if (res.status === 400) {
        // No saved passport (e.g. was reset) — send to calibration
        log("No Scent Passport found — redirecting to calibration.", "dim");
        gotoState("CALIBRATION");
        return;
      }
      throw new Error(data.detail || "Revisit failed");
    }

    document.getElementById("revisitGreeting").textContent =
      `Welcome back for visit #${visitCount} — your Scent Passport has been restored.`;

    log("Passport loaded. Generating 2 safe bets + 1 wildcard…", "gold");

    // Route through REVISIT state so the welcome banner shows first.
    // The refine button in revisitActions will transition to REFINEMENT on use.
    handleRecommendResponse(data, "REVISIT");
  } catch (e) {
    log(`Revisit error: ${e.message}`, "err");
    showToast(`Error: ${e.message}`);
    gotoState("CALIBRATION");
  } finally {
    loading(false);
  }
}


// ══════════════════════════════════════════════════════════════════════════════
//  RESET
// ══════════════════════════════════════════════════════════════════════════════

window.triggerReset = async function () {
  if (!S.phone) return;
  if (!confirm("Reset your Scent Passport? This will wipe your calibration and interaction history.")) return;

  loading(true, "Resetting profile…");
  try {
    const res  = await apiPost("/reset", { phone_number: S.phone });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Reset failed");

    log("Scent Passport cleared. Returning to calibration.", "gold");
    S.currentRound = 0;
    updateRadar(null);
    gotoState("CALIBRATION");
  } catch (e) {
    log(`Reset error: ${e.message}`, "err");
    showToast(`Error: ${e.message}`);
  } finally {
    loading(false);
  }
};


// ══════════════════════════════════════════════════════════════════════════════
//  CHART.JS RADAR
// ══════════════════════════════════════════════════════════════════════════════

function initRadar() {
  const ctx = document.getElementById("radarChart").getContext("2d");
  S.radarChart = new Chart(ctx, {
    type: "radar",
    data: {
      labels: Object.values(RADAR_LABELS),
      datasets: [{
        label: "Scent Passport",
        data:  [0, 0, 0, 0, 0],
        backgroundColor:      "rgba(184,150,46,0.10)",
        borderColor:          "rgba(184,150,46,0.85)",
        borderWidth:          1.5,
        pointBackgroundColor: "rgba(184,150,46,1)",
        pointRadius:          4,
        pointHoverRadius:     6,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      animation: { duration: 500 },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: "#0f0e0d",
          borderColor:     "rgba(184,150,46,0.5)",
          borderWidth:     1,
          titleColor:      "#b8962e",
          bodyColor:       "#f4f4f8",
          titleFont: { family:"'Josefin Sans',sans-serif",   size:10 },
          bodyFont:  { family:"'Cormorant Garamond',serif",  size:13 },
          padding:   12,
        },
      },
      scales: {
        r: {
          min: 0, max: 10,
          ticks:       { display: false },
          grid:        { color: "rgba(0,0,0,0.08)" },
          angleLines:  { color: "rgba(0,0,0,0.10)" },
          pointLabels: {
            color: "#4a4640",
            font: { family:"'Josefin Sans',sans-serif", size:10 },
          },
        },
      },
    },
  });
}

function updateRadar(radarData) {
  if (!S.radarChart) return;
  const keys = Object.keys(RADAR_LABELS);
  S.radarChart.data.datasets[0].data = radarData
    ? keys.map(k => radarData[k] ?? 0)
    : keys.map(() => 0);
  S.radarChart.update();
}


// ══════════════════════════════════════════════════════════════════════════════
//  CRM PANEL
// ══════════════════════════════════════════════════════════════════════════════

function updateCRM({ phone, visit, round, family } = {}) {
  if (phone  !== undefined) document.getElementById("crm-phone").textContent  = phone;
  if (visit  !== undefined) document.getElementById("crm-visit").textContent  = visit;
  if (round  !== undefined) document.getElementById("crm-round").textContent  =
    round === "—" ? "—" : (round === 0 ? "Initial" : `Round ${round}`);
  if (family !== undefined) document.getElementById("crm-family").textContent =
    family ? family.replace(/_/g," ").replace(/\b\w/g, c => c.toUpperCase()) : "—";
}


// ══════════════════════════════════════════════════════════════════════════════
//  TERMINAL LOG
// ══════════════════════════════════════════════════════════════════════════════

function log(msg, type = "line") {
  const term = document.getElementById("terminal");
  const ts   = new Date().toLocaleTimeString("en-GB", { hour12: false });
  const cls  = { dim:"tl-dim", gold:"tl-gold", err:"tl-err" }[type] || "";
  term.innerHTML += `<span class="${cls}">[${ts}] ${msg}</span><br/>`;
  term.scrollTop  = term.scrollHeight;
}


// ══════════════════════════════════════════════════════════════════════════════
//  UTILITIES
// ══════════════════════════════════════════════════════════════════════════════

async function apiPost(path, body) {
  return fetch(`${API}${path}`, {
    method:  "POST",
    headers: { "Content-Type": "application/json" },
    body:    JSON.stringify(body),
  });
}

function fmtNotes(str) {
  if (!str) return "—";
  return str.split(",").map(n => n.trim()).filter(Boolean).slice(0, 4).join("  ·  ");
}

function esc(s) {
  return (s || "").replace(/'/g, "\\'").replace(/"/g, "&quot;");
}

function loading(on, msg = "Processing…") {
  const el = document.getElementById("loader");
  el.querySelector(".load-txt").textContent = msg;
  el.classList.toggle("on", on);
}

let _toastTimer = null;
function showToast(msg) {
  const t = document.getElementById("toast");
  t.textContent   = msg;
  t.style.display = "block";
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => (t.style.display = "none"), 5000);
}
