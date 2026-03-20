/**
 * script.js — AromaTwin v2.2 Frontend
 * =====================================
 * NEW IN v2.2
 *  • Note Preference Bar Graph  — built from real perfume notes as user rates cards
 *  • Ingredient Intersection Bubble Chart — top-4 notes with matching recs inside
 *  • Customer Mood Emoji — 😢 / 😐 / 😍 in masthead, driven by avg rating
 *  • Card ratings are now sliders (1–10) instead of typed number inputs
 *
 * EXISTING FIXES (v2.1)
 *  • round_number 0-based, ge=0, no cap
 *  • Infinite refinement loop
 *  • Revisit supports refinement
 */

"use strict";

// ── Configuration ─────────────────────────────────────────────────────────────
const API = "https://aromatwin-backend.onrender.com";

// ── Application State ─────────────────────────────────────────────────────────
const S = {
  phone:           null,
  visitCount:      0,
  currentState:    "LOGIN",
  currentRound:    0,
  anchors:         [],
  currentRecs:     [],
  selectedPerfume: null,
  radarChart:      null,
  nodePreferences: {},   // note -> accumulated weighted score from ratings
  moodRatings:     [],   // every individual rating submitted this session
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

  document.querySelectorAll(".state").forEach(el => el.classList.remove("active"));
  const target = document.getElementById(`state-${newState.toLowerCase()}`);
  if (target) target.classList.add("active");

  const meta = STATE_META[newState] || {};
  document.getElementById("paneTag").textContent  = meta.tag   || "";
  document.getElementById("paneTitle").innerHTML  = meta.title || "";

  const order   = { LOGIN:0, CALIBRATION:1, REFINEMENT:2, REVISIT:2, CHECKOUT:3 };
  const current = order[newState] ?? 0;
  ["step-login","step-calib","step-refine","step-checkout"].forEach((id, i) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove("active", "done");
    if      (i === current) el.classList.add("active");
    else if (i <  current)  el.classList.add("done");
  });

  const showReset = ["REFINEMENT", "REVISIT"].includes(newState);
  document.getElementById("resetBtn").style.display = showReset ? "block" : "none";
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

    // Always reset in-memory first, then restore from DB for this phone
    S.nodePreferences = {};
    S.moodRatings     = [];
    updateNoteGraph();
    renderBubbleChart();
    updateMoodEmoji();

    // Load any persisted note preferences for this phone number
    await loadNotesFromDB(phone);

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

    // Feed anchor notes into the note preference graph, weighted by the rating given
    ratings.forEach(({ perfume_key, rating }) => {
      const anchor = S.anchors.find(a => a.key === perfume_key);
      if (!anchor) return;
      anchor.top_notes.split(",").forEach(n => {
        const note = n.trim(); if (!note) return;
        S.nodePreferences[note] = (S.nodePreferences[note] || 0) + rating * 1.0;
      });
      anchor.heart_notes.split(",").forEach(n => {
        const note = n.trim(); if (!note) return;
        S.nodePreferences[note] = (S.nodePreferences[note] || 0) + rating * 1.5;
      });
      anchor.base_notes.split(",").forEach(n => {
        const note = n.trim(); if (!note) return;
        S.nodePreferences[note] = (S.nodePreferences[note] || 0) + rating * 1.5;
      });
      S.moodRatings.push(rating);
    });
    updateNoteGraph();
    renderBubbleChart();
    updateMoodEmoji();
    await saveNotesToDB();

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
 * Renders recommendation cards with SLIDER rating inputs.
 * The slider starts "untouched" and only contributes to ratings once moved.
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

    // SLIDER replaces number input — greyed until touched
    const ratingHTML = `
      <div class="crating-slider-wrap">
        <input type="range" class="crating-slider untouched"
               id="crate-${i}" min="1" max="10" step="0.5" value="5"
               data-touched="false"
               oninput="updateRecSlider(this, ${i})"
               style="--pct:44%;"/>
        <span class="crating-num" id="crateNum-${i}">—</span>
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
 * Called when a rec-card slider moves.
 * Marks it touched and updates the live number display.
 */
window.updateRecSlider = function (el, idx) {
  const val = parseFloat(el.value);
  const pct = ((val - 1) / 9) * 100;
  el.style.setProperty("--pct", `${pct}%`);
  el.dataset.touched = "true";
  el.classList.remove("untouched");

  const numEl = document.getElementById(`crateNum-${idx}`);
  if (numEl) {
    numEl.textContent = Number.isInteger(val) ? val : val.toFixed(1);
    numEl.classList.add("touched");
  }
};

function renderRefinementActions(roundNum, actionsContainerID, targetState = "REFINEMENT") {
  const container = document.getElementById(actionsContainerID);
  if (!container) return;
  container.innerHTML = "";

  const roundLabel = document.getElementById("roundLabel");
  if (roundLabel) {
    roundLabel.textContent = roundNum === 0
      ? "Initial Recommendations"
      : `Refinement Round ${roundNum}`;
  }

  for (let i = 1; i <= 3; i++) {
    const d = document.getElementById(`rdot${i}`);
    if (d) d.classList.toggle("filled", i <= ((roundNum % 3) || 3));
  }

  const refBtn = document.createElement("button");
  refBtn.className  = "btn-primary";
  refBtn.style.flex = "1";
  refBtn.innerHTML  = `<span>◈ &nbsp; Refine Further</span>`;
  refBtn.onclick = () => submitRefinement(roundNum, targetState);
  container.appendChild(refBtn);

  updateCRM({ round: roundNum });
}

window.selectCard = function (idx, name, brand) {
  document.querySelectorAll(".rec-card").forEach(c => c.classList.remove("selected-card"));
  document.querySelectorAll(".btn-select").forEach(b => {
    b.classList.remove("active"); b.textContent = "Select";
  });

  const card = document.getElementById(`rcard-${idx}`);
  const btn  = document.getElementById(`sel-${idx}`);
  if (card) card.classList.add("selected-card");
  if (btn)  { btn.classList.add("active"); btn.textContent = "✓ Selected"; }

  S.selectedPerfume = { name, brand };
};

/**
 * Collect ONLY touched sliders, build note preferences, update mood,
 * then POST to /refine.
 */
window.submitRefinement = async function (currentRound, responseState = "REFINEMENT") {
  const ratings = [];
  S.currentRecs.forEach((p, i) => {
    const el      = document.getElementById(`crate-${i}`);
    const touched = el && el.dataset.touched === "true";
    const val     = el ? parseFloat(el.value) : NaN;
    if (touched && !isNaN(val) && val >= 1 && val <= 10) {
      ratings.push({ perfume_name: p.name, rating: val });

      // Feed note preference graph — base/heart weighted 1.5×
      p.top_notes.split(",").forEach(n => {
        const note = n.trim(); if (!note) return;
        S.nodePreferences[note] = (S.nodePreferences[note] || 0) + val * 1.0;
      });
      p.heart_notes.split(",").forEach(n => {
        const note = n.trim(); if (!note) return;
        S.nodePreferences[note] = (S.nodePreferences[note] || 0) + val * 1.5;
      });
      p.base_notes.split(",").forEach(n => {
        const note = n.trim(); if (!note) return;
        S.nodePreferences[note] = (S.nodePreferences[note] || 0) + val * 1.5;
      });

      // Feed mood tracker
      S.moodRatings.push(val);
    }
  });

  if (ratings.length === 0) {
    showToast("Please rate at least one fragrance before refining.");
    return;
  }

  // Update analytics panels immediately
  updateNoteGraph();
  renderBubbleChart();
  updateMoodEmoji();
  await saveNotesToDB();

  loading(true, "Applying Rocchio refinement…");
  log(`Completing round ${currentRound} — updating MAUT vector via Rocchio…`, "gold");

  try {
    const res = await apiPost("/refine", {
      phone_number: S.phone,
      round_number: currentRound,
      ratings,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Refinement failed");

    log(`Rocchio done. New round ${data.round_number} recommendations ready.`, "gold");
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
// ══════════════════════════════════════════════════════════════════════════════

function handleRecommendResponse(data, targetState) {
  S.currentRound = data.round_number;
  updateRadar(data.radar_data);

  const dominant = Object.entries(data.radar_data)
    .sort((a, b) => b[1] - a[1])[0]?.[0] ?? "—";
  updateCRM({ round: data.round_number, family: dominant });

  if (targetState === "REVISIT") {
    renderRecCards(data.recommendations, "revisitList", true);
    renderRefinementActions(data.round_number, "revisitActions", "REFINEMENT");
    gotoState("REVISIT");
  } else {
    renderRecCards(data.recommendations, "recList", true);
    renderRefinementActions(data.round_number, "refineActions", "REFINEMENT");
    gotoState("REFINEMENT");
  }

  // Refresh bubble chart with the newly loaded recs
  renderBubbleChart();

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
  S.phone            = null;
  S.currentRound     = 0;
  S.nodePreferences  = {};
  S.moodRatings      = [];

  document.getElementById("phoneInput").value = "";
  document.getElementById("sessionLabel").textContent = "—";
  updateCRM({ phone:"—", visit:"—", round:"—", family:"—" });
  updateRadar(null);
  updateNoteGraph();
  renderBubbleChart();
  updateMoodEmoji();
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
        log("No Scent Passport found — redirecting to calibration.", "dim");
        gotoState("CALIBRATION");
        return;
      }
      throw new Error(data.detail || "Revisit failed");
    }

    document.getElementById("revisitGreeting").textContent =
      `Welcome back for visit #${visitCount} — your Scent Passport has been restored.`;

    log("Passport loaded. Generating 2 safe bets + 1 wildcard…", "gold");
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
    S.currentRound    = 0;
    S.nodePreferences = {};
    S.moodRatings     = [];
    updateRadar(null);
    updateNoteGraph();
    renderBubbleChart();
    updateMoodEmoji();
    gotoState("CALIBRATION");
  } catch (e) {
    log(`Reset error: ${e.message}`, "err");
    showToast(`Error: ${e.message}`);
  } finally {
    loading(false);
  }
};


// ══════════════════════════════════════════════════════════════════════════════
//  NOTE PREFERENCE BAR GRAPH
// ══════════════════════════════════════════════════════════════════════════════

function updateNoteGraph() {
  const container = document.getElementById("noteGraph");
  if (!container) return;

  const sorted = Object.entries(S.nodePreferences)
    .sort((a, b) => b[1] - a[1]);

  if (sorted.length === 0) {
    container.innerHTML = `<div class="note-graph-empty">Rate fragrances to build profile…</div>`;
    return;
  }

  const maxScore = sorted[0][1];
  container.innerHTML = sorted.map(([note, score]) => {
    const pct = Math.round((score / maxScore) * 100);
    return `
      <div class="ng-row">
        <div class="ng-label">${note}</div>
        <div class="ng-track"><div class="ng-fill" style="width:${pct}%"></div></div>
        <div class="ng-score">${Math.round(score)}</div>
      </div>`;
  }).join("");
}


// ══════════════════════════════════════════════════════════════════════════════
//  INGREDIENT INTERSECTION BUBBLE CHART
// ══════════════════════════════════════════════════════════════════════════════

function renderBubbleChart() {
  const stage = document.getElementById("bubbleChart");
  if (!stage) return;

  const sorted = Object.entries(S.nodePreferences)
    .sort((a, b) => b[1] - a[1]);

  if (sorted.length === 0 || S.currentRecs.length === 0) {
    stage.innerHTML = `<div class="bubble-empty">Rate fragrances to generate cluster…</div>`;
    return;
  }

  // ── Standalone grid — each bubble in its own cell, no forced overlap ──────
  const COLS     = 3;
  const MIN_SIZE = 60;
  const MAX_SIZE = 100;
  const CELL_W   = 120;   // cell wider than MAX_SIZE → bubbles never touch
  const CELL_H   = 115;
  const PADDING  = 10;

  const maxScore  = sorted[0][1];
  const totalRows = Math.ceil(sorted.length / COLS);
  const canvasW   = COLS * CELL_W + PADDING * 2;
  const canvasH   = totalRows * CELL_H + PADDING * 2;

  stage.innerHTML = "";
  const canvas = document.createElement("div");
  canvas.style.cssText = `position:relative;width:${canvasW}px;height:${canvasH}px;min-width:${canvasW}px;`;

  sorted.forEach(([note, score], idx) => {
    const size = MIN_SIZE + Math.round((score / maxScore) * (MAX_SIZE - MIN_SIZE));
    const col  = idx % COLS;
    const row  = Math.floor(idx / COLS);

    // Centre bubble within its cell
    const cellLeft = PADDING + col * CELL_W;
    const cellTop  = PADDING + row * CELL_H;
    const left     = cellLeft + Math.round((CELL_W - size) / 2);
    const top      = cellTop  + Math.round((CELL_H - size) / 2);

    const bubble = document.createElement("div");
    bubble.className = "scent-bubble";
    Object.assign(bubble.style, {
      width:    `${size}px`,
      height:   `${size}px`,
      position: "absolute",
      left:     `${left}px`,
      top:      `${top}px`,
    });

    const matches = S.currentRecs.filter(p =>
      [p.top_notes, p.heart_notes, p.base_notes]
        .join(",").toLowerCase()
        .includes(note.toLowerCase())
    );

    const prodsHtml = matches.length > 0
      ? matches.map(p =>
          `<div class="bubble-prod">${p.name.split(" ").slice(0, 3).join(" ")}</div>`
        ).join("")
      : `<div class="bubble-prod" style="color:var(--ink-light);">—</div>`;

    bubble.innerHTML = `<div class="bubble-note">${note}</div>${prodsHtml}`;
    canvas.appendChild(bubble);
  });

  stage.appendChild(canvas);
}


// ══════════════════════════════════════════════════════════════════════════════
//  MOOD EMOJI
// ══════════════════════════════════════════════════════════════════════════════

/**
 * avg > 7  → 😍 Happy    (border green)
 * avg 5-7  → 😐 Neutral  (default)
 * avg < 5  → 😢 Sad      (border crimson)
 */
function updateMoodEmoji() {
  const orb   = document.getElementById("moodOrb");
  const emoji = document.getElementById("moodEmoji");
  const label = document.getElementById("moodLabel");
  if (!orb || !emoji || !label) return;

  if (S.moodRatings.length === 0) {
    orb.className     = "mood-orb";
    emoji.textContent = "😐";
    label.textContent = "Neutral";
    return;
  }

  const avg = S.moodRatings.reduce((a, b) => a + b, 0) / S.moodRatings.length;

  if (avg > 7) {
    orb.className     = "mood-orb mood-happy";
    emoji.textContent = "😍";
    label.textContent = "Happy";
  } else if (avg < 5) {
    orb.className     = "mood-orb mood-sad";
    emoji.textContent = "😢";
    label.textContent = "Sad";
  } else {
    orb.className     = "mood-orb";
    emoji.textContent = "😐";
    label.textContent = "Neutral";
  }
}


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

// ── Note Preference DB persistence ───────────────────────────────────────────

async function saveNotesToDB() {
  if (!S.phone || Object.keys(S.nodePreferences).length === 0) return;
  try {
    await apiPost("/notes/save", {
      phone_number: S.phone,
      preferences:  S.nodePreferences,
    });
    log("Note preferences saved.", "dim");
  } catch (e) {
    log(`Note save error: ${e.message}`, "err");
  }
}

async function loadNotesFromDB(phone) {
  try {
    const res  = await fetch(`${API}/notes/load?phone_number=${encodeURIComponent(phone)}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.preferences && Object.keys(data.preferences).length > 0) {
      S.nodePreferences = data.preferences;
      updateNoteGraph();
      renderBubbleChart();
      log("Note preferences restored from profile.", "gold");
    }
  } catch (e) {
    log(`Note load error: ${e.message}`, "err");
  }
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
