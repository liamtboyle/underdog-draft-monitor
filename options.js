// options.js — save settings + parse two CSVs: your rankings (draft order) + projections
// (points). CSV parsing lives in parser.js (shared with the background worker for sheet sync).

// file inputs → load into textarea
function wireFile(fileId, areaId) {
  document.getElementById(fileId).addEventListener("change", (e) => {
    const f = e.target.files[0]; if (!f) return;
    const r = new FileReader(); r.onload = () => { document.getElementById(areaId).value = r.result; }; r.readAsText(f);
  });
}

// Load the saved rankings text for the selected format into the textarea.
function loadRanksFor(f) {
  const keys = [RTKEY(f)]; if (f === "all") keys.push("uddt_ranks_text"); // legacy single-set fallback
  chrome.storage.local.get(keys, (r) => {
    document.getElementById("ranks").value = r[RTKEY(f)] || (f === "all" ? (r.uddt_ranks_text || "") : "");
  });
}

document.addEventListener("DOMContentLoaded", () => {
  wireFile("ranksFile", "ranks"); wireFile("projFile", "proj");
  chrome.storage.local.get(["uddt_settings", "uddt_proj_text"], (r) => {
    const s = r.uddt_settings || {};
    if (s.exposureCap) document.getElementById("cap").value = Math.round(s.exposureCap * 100);
    if (s.expMode) document.getElementById("expmode").value = s.expMode;
    if (s.pairCap) document.getElementById("paircap").value = Math.round(s.pairCap * 100);
    if (s.minDrafts) document.getElementById("mindrafts").value = s.minDrafts;
    if (s.format) document.getElementById("format").value = s.format;
    if (s.username) document.getElementById("username").value = s.username;
    if (r.uddt_proj_text) document.getElementById("proj").value = r.uddt_proj_text;
  });
  const rf = document.getElementById("ranksFormat");
  loadRanksFor(rf.value);
  rf.addEventListener("change", () => loadRanksFor(rf.value)); // swap textarea when format changes
  showVegas();
  document.getElementById("refreshVegas").addEventListener("click", () => {
    const s = document.getElementById("vegasStatus"); s.textContent = " — refreshing…";
    chrome.runtime.sendMessage({ type: "refreshVegas", force: true }, () => showVegas());
  });
  showExposure();
  document.getElementById("dlExposure").addEventListener("click", downloadExposure);
  document.getElementById("expFile").addEventListener("change", (e) => {
    const f = e.target.files[0]; if (!f) return;
    const st = document.getElementById("impStatus");
    st.textContent = " — importing…";
    const rd = new FileReader();
    rd.onload = () => importExposure(String(rd.result), (res) => {
      if (res.error) { st.textContent = " — import failed: " + res.error; return; }
      if (res.source === "underdog") {
        const ff = Object.keys(res.formats).map((k) => `${k} ${res.formats[k]}`).join(", ");
        st.textContent = ` — imported ${res.rooms} drafts (${res.picks} picks${ff ? `; ${ff}` : ""})`
          + (res.added !== res.rooms ? ` · ${res.updated} already known here and updated in place` : "")
          + (res.retired ? ` · replaced ${res.retired} stand-in(s) from an earlier summary import` : "")
          + ". Real draft ids, so pair exposure works on these.";
        showExposure();
        return;
      }
      const fmts = FMTS.filter((k) => res.totFmt[k]).map((k) => `${k} ${res.totFmt[k]}`).join(", ");
      st.textContent = ` — imported ${res.players} players across ${res.totAll} drafts`
        + (fmts ? ` (${fmts}${res.noFmt ? `, unattributed ${res.noFmt}` : ""})` : "")
        + (res.healed ? ` · ${res.healed} of them already recorded live here, so those stand-ins were dropped` : "")
        + (res.mismatch ? ` · ${res.mismatch} row(s) whose format columns didn't add up to their draft count` : "");
      showExposure();
    });
    rd.readAsText(f);
  });
  showSlateDiag();
  // Copies slate diagnostics PLUS a breakdown of the exposure store. The store is the thing that
  // actually explains a surprising CSV — how many rooms are tracked, how many carry picks, how they
  // split by format, and how many are synthetic/healed. Chrome's self-XSS guard blocks pasting a
  // probe into the DevTools console, so it needs to be a button rather than a snippet.
  document.getElementById("copyDiag").addEventListener("click", () => {
    chrome.storage.local.get("uddt_exposure", (r) => {
      const e = r.uddt_exposure || {}, d = e.__drafts || {};
      const ids = Object.keys(d), ne = ids.filter((i) => draftPlayers(d[i]).length);
      const by = {};
      // "(no format)" is the one that matters: drafts stored in the old array shape carry no format,
      // so they land in overall_pct but in NO per-format denominator — format columns then read low
      // while overall stays right. Counted explicitly rather than silently skipped.
      ne.forEach((i) => { const f = draftFmt(d[i]) || "(no format)"; by[f] = (by[f] || 0) + 1; });
      const sizes = ne.map((i) => draftPlayers(d[i]).length).sort((a, b) => a - b);
      const slots = sizes.reduce((a, b) => a + b, 0);
      const diag = {
        drafts_total: ids.length,
        drafts_with_picks: ne.length,
        drafts_empty: ids.length - ne.length,
        synthetic: ne.filter((i) => d[i] && d[i].synthetic).length,
        healed: Object.keys(e.__healed || {}).length,
        by_format: by,
        roster_slots: slots,
        slots_per_draft: ne.length ? Math.round(10 * slots / ne.length) / 10 : 0,
        roster_sizes: sizes
      };
      const t = document.getElementById("slatediag").textContent
        + "\n\nEXPOSURE STORE\n" + JSON.stringify(diag, null, 2);
      navigator.clipboard.writeText(t).then(() => {
        const s = document.getElementById("diagStatus"); s.textContent = " — copied (slate + exposure)";
        setTimeout(() => { s.textContent = ""; }, 2000);
      });
    });
  });
  // Google-Sheets rankings sync: load saved URLs, wire refresh + download-current-CSV buttons.
  chrome.storage.local.get("uddt_settings", (r) => {
    const urls = (r.uddt_settings && r.uddt_settings.sheetUrls) || {};
    document.querySelectorAll(".sheeturl").forEach((inp) => { inp.value = urls[inp.dataset.fmt] || ""; });
  });
  showSheets();
  document.getElementById("refreshSheets").addEventListener("click", () => {
    const s = document.getElementById("sheetsStatus"); s.textContent = " — refreshing…";
    chrome.runtime.sendMessage({ type: "refreshSheets", force: true }, () => { showSheets(); loadRanksFor(document.getElementById("ranksFormat").value); });
  });
  document.getElementById("dlRanks").addEventListener("click", () => {
    const f = document.getElementById("ranksFormat").value;
    chrome.storage.local.get(RTKEY(f), (r) => {
      const text = r[RTKEY(f)];
      if (!text) { document.getElementById("sheetsStatus").textContent = ` — no stored rankings for [${f}] to download.`; return; }
      const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
      const a = document.createElement("a"); a.href = url; a.download = `uddt_rankings_${f}.csv`; a.click();
      URL.revokeObjectURL(url);
    });
  });
});

// Sheet-sync status: per-format last pull + row count (written by background.js refreshSheets).
function showSheets() {
  const s = document.getElementById("sheetsStatus");
  chrome.storage.local.get("uddt_sheets", (r) => {
    const m = r.uddt_sheets;
    if (!m || !m.updated) { s.textContent = " — no sheet pulled yet (paste a published-CSV URL + Save)."; return; }
    const parts = Object.entries(m).filter(([k]) => k !== "updated")
      .map(([f, v]) => `${f}: ${v.error ? "⚠ " + v.error : v.count + " rows"}`);
    s.textContent = ` — last pull ${new Date(m.updated).toLocaleString()} · ${parts.join(" · ") || "no URLs configured"}.`;
  });
}

// Only the formats this tool has actually been used in. Auto-detect maps anything that isn't
// Eliminator to bbm, which covers every standard best-ball tournament (Mania, Poodle, Puppy...).
const FMTS = ["eliminator", "bbm"];
const draftPlayers = (d) => Array.isArray(d) ? d.map((id) => ({ id })) : ((d && d.players) || []);
const draftFmt = (d) => Array.isArray(d) ? null : (d && d.format) || null;

function showExposure() {
  const s = document.getElementById("expStatus");
  chrome.storage.local.get("uddt_exposure", (r) => {
    const drafts = (r.uddt_exposure && r.uddt_exposure.__drafts) || {};
    const ids = Object.keys(drafts);
    // Only drafts with recorded picks count toward percentages (opened-but-unpicked rooms don't).
    const nonEmpty = ids.filter((id) => draftPlayers(drafts[id]).length > 0);
    const empty = ids.filter((id) => !draftPlayers(drafts[id]).length);
    const cnt = {}, meta = {};
    for (const id of nonEmpty) for (const p of draftPlayers(drafts[id])) {
      const key = p.name ? "nm:" + norm(p.name) : p.id;   // name-first: merges a player across rooms
      cnt[key] = (cnt[key] || 0) + 1;
      if (p.name) meta[key] = p.name;
    }
    const denom = nonEmpty.length || 1;
    const top = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]).slice(0, 8)
      .map((k) => `${meta[k] || String(k).slice(0, 8)} ${Math.round(100 * cnt[k] / denom)}%`).join(", ");
    const imported = nonEmpty.filter((id) => drafts[id] && drafts[id].synthetic).length;
    // Rooms that arrived already-populated and therefore retired their imported stand-in.
    const healed = Object.keys((r.uddt_exposure && r.uddt_exposure.__healed) || {}).length;
    // Rooms still in flight are the reason a portfolio can look wrong: they sit in the denominator
    // at full weight while their rosters are half-empty. Exposure now uses per-player denominators
    // so this no longer distorts the numbers, but it's still the thing to know about your portfolio.
    const partial = nonEmpty.filter((id) => draftPlayers(drafts[id]).length < 17).length;
    s.textContent = ` — ${ids.length} drafts tracked, ${nonEmpty.length} with picks`
      + (partial ? ` (${nonEmpty.length - partial} complete · ${partial} still drafting)` : "")
      + (imported ? ` · ${imported} rebuilt from an import — counted in exposure %, ignored for pair exposure` : "")
      + (healed ? ` · ${healed} carried-over room(s) re-recorded live, retiring their stand-ins` : "")
      + `. Top exposures: ${top || "none recorded yet"}.`;
    // Stale/pick-less rooms (recorded before a fix, or picked from another device while this
    // machine never re-opened them). Opening each once with the extension running re-records it
    // from Underdog's server state — picks made anywhere count.
    if (empty.length) {
      s.appendChild(document.createElement("br"));
      const warn = document.createElement("b");
      warn.textContent = `⚠ ${empty.length} room(s) have no recorded picks — open each once to heal: `;
      s.appendChild(warn);
      empty.forEach((id, i) => {
        const a = document.createElement("a");
        a.href = "https://app.underdogsports.com/draft/" + id;
        a.target = "_blank";
        a.textContent = "room " + (i + 1);
        s.appendChild(a);
        s.appendChild(document.createTextNode("  "));
      });
    }
  });
}

// Must match exposureMaps in content.js — the CSV is what you read to decide whether the panel's
// number is believable, so the two must not drift.
const TEAMS = 12, MAXR = 32, COMPLETE_MIN = 17, ROSTER_SLOTS = 18;

// One rank lookup merged from every stored rankings set, generic "all" winning on overlap. The
// threshold is a whole round wide, so cross-format rank differences almost never move it.
function rankIndex(store) {
  const out = {};
  for (const f of [...FMTS, null]) {
    const m = store[RKEY(f)];
    if (!m) continue;
    for (const nm of Object.keys(m)) {
      const rec = m[nm];
      if (!rec || !rec.rank) continue;
      out["nm:" + nm] = rec.rank;
      if (rec.id) out[rec.id] = rec.rank;
    }
  }
  return out;
}

// Build a CSV: one row per player with overall % and per-format %. Only drafts with recorded picks
// count — merely-opened rooms would dilute every percentage.
//
// Denominators are per player (see exposureMaps in content.js): a room counts toward a player only
// once it has completed enough rounds to have reached his board rank, so drafts in flight no longer
// deflate everyone. That makes the percentages NON-INVERTIBLE — a single portfolio total can't be
// recovered from them the way importExposure used to. So the counts and denominators are now written
// out explicitly rather than left implicit in the percentage.
function downloadExposure() {
  chrome.storage.local.get(["uddt_exposure", "uddt_settings", ...FMTS.map(RKEY), RKEY(null)], (r) => {
    const drafts = (r.uddt_exposure && r.uddt_exposure.__drafts) || {};
    const ids = Object.keys(drafts).filter((id) => draftPlayers(drafts[id]).length > 0);
    const rankOf = rankIndex(r);
    const mode = (r.uddt_settings && r.uddt_settings.expMode) || "adp";
    const totAll = ids.length, totFmt = {}; FMTS.forEach((f) => totFmt[f] = 0);
    const cumAll = new Array(MAXR + 2).fill(0), cumFmt = {};
    FMTS.forEach((f) => cumFmt[f] = new Array(MAXR + 2).fill(0));
    const cntAll = {}, cntFmt = {}, cntAllC = {}, cntFmtC = {}, meta = {};
    let totC = 0, slots = 0; const totFmtC = {}, slotsFmt = {};
    FMTS.forEach((f) => { totFmtC[f] = 0; slotsFmt[f] = 0; });
    for (const id of ids) {
      const d = drafts[id], f = draftFmt(d), ps = draftPlayers(d);
      if (f && totFmt[f] != null) totFmt[f]++;
      const complete = ps.length >= COMPLETE_MIN;
      if (complete) { totC++; if (f && totFmtC[f] != null) totFmtC[f]++; }
      slots += ps.length; if (f && slotsFmt[f] != null) slotsFmt[f] += ps.length;
      const depth = Math.min(ps.length, MAXR);
      for (let k = 1; k <= depth; k++) { cumAll[k]++; if (f && cumFmt[f]) cumFmt[f][k]++; }
      for (const p of ps) {
        const key = p.name ? "nm:" + norm(p.name) : p.id;   // name-first: merges a player across rooms
        cntAll[key] = (cntAll[key] || 0) + 1;
        if (p.name) meta[key] = { name: p.name, pos: p.pos || "" };
        if (f) { (cntFmt[f] = cntFmt[f] || {})[key] = (cntFmt[f][key] || 0) + 1; }
        if (complete) {
          cntAllC[key] = (cntAllC[key] || 0) + 1;
          if (f) { (cntFmtC[f] = cntFmtC[f] || {})[key] = (cntFmtC[f][key] || 0) + 1; }
        }
      }
    }
    const eqAll = Math.round(slots / ROSTER_SLOTS);
    const roundsFor = (key) => {
      const rk = rankOf[key];
      return rk ? Math.max(1, Math.min(MAXR, Math.ceil(rk / TEAMS))) : null;
    };
    const pct = (n, d) => d ? Math.round(1000 * n / d) / 10 : 0;
    // `drafts`/`<fmt>_n`/`<fmt>_rooms` are ALWAYS raw counts over every room with picks, whatever
    // the mode — that's what the importer reads, so a portfolio survives a mode change intact. Only
    // the percentage and its denominator follow the selected mode, and `mode` records which.
    const head = ["player", "pos", "drafts", "mode", "overall_pct", "overall_den", "overall_rooms",
      ...FMTS.flatMap((f) => [f + "_n", f + "_pct", f + "_den", f + "_rooms"])];
    const denFor = (id, rd, f) => {
      const cnt = f ? (cntFmt[f] || {}) : cntAll, cntC = f ? (cntFmtC[f] || {}) : cntAllC;
      const tot = f ? totFmt[f] : totAll, totCc = f ? totFmtC[f] : totC;
      const cum = f ? cumFmt[f] : cumAll;
      const eq = f ? Math.round(slotsFmt[f] / ROSTER_SLOTS) : eqAll;
      if (mode === "complete") return [cntC[id] || 0, totCc];
      const n = cnt[id] || 0;
      if (mode === "any") return [n, tot];
      if (mode === "slots") return [n, eq];
      return [n, rd == null ? tot : cum[rd]];
    };
    const rows = Object.keys(cntAll).sort((a, b) => cntAll[b] - cntAll[a]).map((id) => {
      const m = meta[id] || {}, rd = roundsFor(id);
      const [nO, dRawO] = denFor(id, rd, null);
      const denO = Math.max(dRawO, nO);
      return [m.name || id, m.pos || "", cntAll[id], mode, pct(nO, denO), denO, totAll,
        ...FMTS.flatMap((f) => {
          const [nF, dRawF] = denFor(id, rd, f);
          const denF = Math.max(dRawF, nF);
          return [(cntFmt[f] || {})[id] || 0, pct(nF, denF), denF, totFmt[f]];
        })];
    });
    const csv = [head, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = "uddt_exposures.csv"; a.click();
    URL.revokeObjectURL(url);
  });
}

// ---------- exposure import (rebuild a portfolio on a new machine) ----------
// The store lives in chrome.storage.local, so it does NOT follow you across computers — but the
// exported CSV does. That CSV is a per-player SUMMARY, not the draft log, so importing means
// recovering the denominators the percentages were built against and re-emitting synthetic drafts
// that reproduce every player's counts exactly.
//
// Recoverable, exactly: each player's per-format and overall draft counts. pct(n,d) is lossy per
// row, but across ~200 rows the denominator is massively over-determined — typically one d fits.
// NOT recoverable: which players shared a draft. Co-occurrence is simply absent from a per-player
// summary, so synthetic drafts are flagged and pair-exposure ignores them (see content.js).
const pctOf = (n, d) => d ? Math.round(1000 * n / d) / 10 : 0;
// Must match content.js — both sides decide "this room predates the import" the same way.
const HEAL_MIN_PICKS = 5;
// Drop the synthetic stand-in closest to a room that exists for real (same format, most roster
// overlap). Mirrors retireSynthetic in content.js; the two files share no module beyond parser.js,
// which content scripts don't load.
function retireSynthetic(store, format, players) {
  const drafts = store.__drafts || {};
  const want = {}; for (const p of players) { const k = p.name && norm(p.name); if (k) want[k] = 1; }
  let bestKey = null, bestOverlap = -1;
  for (const k of Object.keys(drafts)) {
    const d = drafts[k];
    if (!d || !d.synthetic || (d.format || null) !== (format || null)) continue;
    let ov = 0;
    for (const p of (d.players || [])) if (p.name && want[norm(p.name)]) ov++;
    if (ov > bestOverlap) { bestOverlap = ov; bestKey = k; }
  }
  if (bestKey) delete drafts[bestKey];
  return bestKey;
}

// Denominator search, counts KNOWN (the "drafts" column vs overall_pct).
function solveKnown(pairs, max) {
  const out = [];
  for (let d = 1; d <= max; d++) {
    let ok = true;
    for (const p of pairs) if (pctOf(p.n, d) !== p.p) { ok = false; break; }
    if (ok) out.push(d);
  }
  return out;
}
// Denominator search, counts UNKNOWN (a format column): every nonzero pct must round-trip from an
// integer count. Returns the SMALLEST fit — real fits are its multiples, resolved by sumFormats().
function solveUnknown(ps, max) {
  let any = false;
  for (const p of ps) if (p) { any = true; break; }
  if (!any) return 0;                       // format never drafted — no rows carry a nonzero %
  for (let d = 1; d <= max; d++) {
    let ok = true;
    for (const p of ps) {
      if (!p) continue;
      const n = Math.round(p * d / 100);
      if (n < 1 || n > d || pctOf(n, d) !== p) { ok = false; break; }
    }
    if (ok) return d;
  }
  return null;
}
// Each format's true total is some multiple of its smallest fit. Pick the multiples that sum to
// exactly totAll (every draft carried a format); else the largest sum that still fits under it,
// leaving the remainder as format-less drafts.
const zeroFmt = () => { const o = {}; FMTS.forEach((f) => o[f] = 0); return o; };
function sumFormats(base, totAll) {
  const keys = FMTS.filter((f) => base[f] > 0);
  // Reachability DP over running totals, one format per stage, with a back-pointer per reachable
  // sum so the winning combination can be read back out. (A plain recursive search blows up when a
  // format fits at a base of 1 and totAll is in the hundreds.)
  const stages = [new Map([[0, null]])];
  for (const f of keys) {
    const prev = stages[stages.length - 1], next = new Map();
    for (const s of prev.keys()) {
      for (let k = base[f]; s + k <= totAll; k += base[f]) if (!next.has(s + k)) next.set(s + k, { prev: s, k });
    }
    if (!next.size) return { totFmt: zeroFmt(), sum: 0 };   // even the minimum overshoots totAll
    stages.push(next);
  }
  let bestSum = 0;
  for (const s of stages[stages.length - 1].keys()) if (s > bestSum) bestSum = s;   // all are <= totAll
  const pick = zeroFmt();
  let s = bestSum;
  for (let i = stages.length - 1; i >= 1; i--) { const node = stages[i].get(s); pick[keys[i - 1]] = node.k; s = node.prev; }
  return { totFmt: pick, sum: bestSum };
}
// Spread one player's N appearances over D drafts by always filling the lightest rooms first
// (rotating on ties), so synthetic rosters come out evenly sized instead of piling every
// high-exposure player into room 1.
function pickDrafts(D, n, load, rot) {
  const idx = Array.from({ length: D }, (_, i) => i);
  idx.sort((a, b) => (load[a] - load[b]) || (((a + rot) % D) - ((b + rot) % D)));
  return idx.slice(0, Math.min(n, D));
}

// ---------- Underdog's own pick-level export ----------
// Underdog will export every pick you've made on a slate: one row per pick, carrying the real draft
// id. That's strictly better than our summary CSV and is the preferred way in. The summary can only
// say "you had him in 8 drafts"; this says WHICH drafts, so:
//   - rooms are keyed by Underdog's own draft id, the same key live recording uses, so a room that
//     is both drafted here and present in the file dedupes itself instead of counting twice —
//     no synthetic stand-ins and no reconciliation guesswork;
//   - co-occurrence is real, so PAIR exposure works off imported history (a summary can never do
//     this — which players shared a roster simply isn't in it);
//   - completion is real, so every counting mode is exact rather than reconstructed.
// The export is per-slate, so importing a season file supersedes season history and leaves any
// Eliminator history alone.
const isUdPickExport = (head) =>
  col(head, "draft") >= 0 && col(head, "pick number") >= 0 &&
  (col(head, "first name") >= 0 || col(head, "last name") >= 0);

function importUdPicks(t, done) {
  const iDraft = col(t.head, "draft"), iF = col(t.head, "first name"), iL = col(t.head, "last name"),
    iApp = col(t.head, "appearance"), iPos = col(t.head, "position"), iPick = col(t.head, "pick number"),
    iTT = col(t.head, "tournament title"), iDP = col(t.head, "draft pool title"),
    iWW = col(t.head, "weekly winner title");

  const rooms = {};
  for (const c of t.body) {
    const did = (c[iDraft] || "").trim();
    const name = (((iF >= 0 ? c[iF] : "") || "") + " " + ((iL >= 0 ? c[iL] : "") || "")).trim();
    if (!did || !norm(name)) continue;
    // Format comes from whichever contest title the row carries. Only Eliminator is named
    // explicitly; every other tournament (Poodle, Puppy, Schnauzer, Mania...) is a standard
    // best-ball tournament, which is exactly how auto-detect treats them in a live draft.
    const title = [iTT, iDP, iWW].filter((i) => i >= 0).map((i) => c[i] || "").join(" ");
    const format = /eliminat/i.test(title) ? "eliminator" : "bbm";
    const r = rooms[did] || (rooms[did] = { format, players: [] });
    r.players.push({
      id: (iApp >= 0 && (c[iApp] || "").trim()) || ("ud:" + norm(name)),
      name,
      pos: iPos >= 0 ? (c[iPos] || "").trim() : "",
      _n: iPick >= 0 ? (parseInt(c[iPick], 10) || 0) : 0
    });
  }
  const ids = Object.keys(rooms);
  if (!ids.length) return done({ error: "no pick rows found — is this an Underdog picks export?" });
  // Draft order matters downstream (roster is read as the order you drafted in), so sort by pick.
  ids.forEach((d) => { rooms[d].players.sort((a, b) => a._n - b._n).forEach((p) => delete p._n); });

  const fmts = {}; ids.forEach((d) => { fmts[rooms[d].format] = (fmts[rooms[d].format] || 0) + 1; });

  chrome.storage.local.get("uddt_exposure", (r) => {
    const cur = r.uddt_exposure || {};
    cur.__drafts = cur.__drafts || {};
    // Summary-imported stand-ins for the formats this file covers are superseded by real rooms —
    // leaving them would double-count. Stand-ins for OTHER formats (a different slate's export)
    // are untouched, since nothing here supersedes them.
    let retired = 0;
    for (const k of Object.keys(cur.__drafts)) {
      const d = cur.__drafts[k];
      if (k.indexOf("imported:") === 0 && d && d.synthetic && fmts[d.format || ""]) {
        delete cur.__drafts[k]; retired++;
      }
    }
    let wrote = 0, merged = 0;
    for (const did of ids) {
      const prev = cur.__drafts[did];
      const prevN = prev ? ((prev.players || []).length) : 0;
      // Same room, two sources. Keep whichever saw more picks — a live recording caught mid-draft
      // loses to the finished export, and a stale export loses to a room still being drafted here.
      if (prevN > rooms[did].players.length) { merged++; continue; }
      if (prev) merged++; else wrote++;
      cur.__drafts[did] = { format: rooms[did].format, players: rooms[did].players, fromExport: true, importedAt: Date.now() };
    }
    cur.__healed = cur.__healed || {};
    chrome.storage.local.set({ uddt_exposure: cur, uddt_exposure_import: Date.now() }, () => {
      done({ source: "underdog", rooms: ids.length, added: wrote, updated: merged, retired, formats: fmts,
        picks: ids.reduce((a, d) => a + rooms[d].players.length, 0) });
    });
  });
}

function importExposure(text, done) {
  const t = rows(text);
  if (!t) return done({ error: "CSV needs a header + rows" });
  if (isUdPickExport(t.head)) return importUdPicks(t, done);
  const iName = col(t.head, "player", "name"), iPos = col(t.head, "pos"),
    iDrafts = col(t.head, "drafts"), iOv = col(t.head, "overall_pct");
  if (iName < 0 || iDrafts < 0 || iOv < 0) return done({ error: "expected an exposures CSV (player, drafts, overall_pct)" });
  const iFmt = {}, iFmtN = {}, iFmtRooms = {};
  FMTS.forEach((f) => {
    iFmt[f] = col(t.head, f + "_pct");
    iFmtN[f] = col(t.head, f + "_n");
    iFmtRooms[f] = col(t.head, f + "_rooms");
  });
  const iRooms = col(t.head, "overall_rooms");
  // Exports since per-player denominators write the counts out directly. Older exports don't, and
  // their percentages all share one portfolio-wide denominator, so those still come back by
  // inversion. Both shapes must keep importing — the whole point of the CSV is surviving a move.
  const explicit = iRooms >= 0 && FMTS.every((f) => iFmtN[f] >= 0 && iFmtRooms[f] >= 0);

  const recs = [];
  for (const c of t.body) {
    const name = (c[iName] || "").trim(); if (!name || !norm(name)) continue;
    const n = parseInt(c[iDrafts], 10); if (!n) continue;     // 0-draft rows carry no exposure
    const fp = {}, fn = {};
    FMTS.forEach((f) => {
      fp[f] = iFmt[f] >= 0 ? (parseFloat(c[iFmt[f]]) || 0) : 0;
      fn[f] = iFmtN[f] >= 0 ? (parseInt(c[iFmtN[f]], 10) || 0) : 0;
    });
    recs.push({ name, pos: iPos >= 0 ? (c[iPos] || "").trim() : "", n, ov: parseFloat(c[iOv]) || 0, fp, fn });
  }
  if (!recs.length) return done({ error: "no player rows found" });

  let totAll, totFmt, sum;
  if (explicit) {
    // Room totals repeat identically on every row; max shrugs off a truncated or hand-edited one.
    const colMax = (i) => t.body.reduce((m, c) => Math.max(m, parseInt(c[i], 10) || 0), 0);
    totAll = colMax(iRooms);
    totFmt = {}; FMTS.forEach((f) => totFmt[f] = colMax(iFmtRooms[f]));
    sum = FMTS.reduce((a, f) => a + totFmt[f], 0);
    if (!totAll) return done({ error: "overall_rooms is 0 — is this an unedited export?" });
  } else {
    const maxD = 2000;
    const totCands = solveKnown(recs.map((r) => ({ n: r.n, p: r.ov })), maxD);
    if (!totCands.length) return done({ error: "could not reconcile 'drafts' against 'overall_pct' — is this an unedited export?" });
    totAll = totCands[0];                   // smallest fit; larger fits are multiples of it
    const base = {};
    for (const f of FMTS) {
      const d = solveUnknown(recs.map((r) => r.fp[f]), totAll);
      if (d === null) return done({ error: `could not reconcile the ${f} column` });
      base[f] = d;
    }
    const s = sumFormats(base, totAll);
    totFmt = s.totFmt; sum = s.sum;
  }
  const noFmt = Math.max(0, totAll - sum);  // drafts the export couldn't attribute to a format

  // Per-player counts per format, plus whatever is left over for the format-less bucket.
  const load = {}; FMTS.forEach((f) => load[f] = new Array(totFmt[f]).fill(0));
  const loadN = new Array(noFmt).fill(0);
  const bucket = {}; FMTS.forEach((f) => bucket[f] = Array.from({ length: totFmt[f] }, () => []));
  const bucketN = Array.from({ length: noFmt }, () => []);
  let rot = 0, mismatch = 0;
  for (const r of recs) {
    const player = { id: "imp:" + norm(r.name), name: r.name, pos: r.pos };
    let placed = 0;
    for (const f of FMTS) {
      // Explicit exports carry the count; older ones only encode it in the percentage.
      const n = explicit ? Math.min(r.fn[f], totFmt[f])
        : (totFmt[f] ? Math.round(r.fp[f] * totFmt[f] / 100) : 0);
      if (!n) continue;
      for (const i of pickDrafts(totFmt[f], n, load[f], rot)) { bucket[f][i].push(player); load[f][i]++; }
      placed += n;
    }
    const rest = r.n - placed;                // rows whose format columns don't add up to 'drafts'
    if (rest > 0 && noFmt) for (const i of pickDrafts(noFmt, rest, loadN, rot)) { bucketN[i].push(player); loadN[i]++; }
    else if (rest !== 0) mismatch++;
    rot++;
  }

  chrome.storage.local.get("uddt_exposure", (r) => {
    const cur = r.uddt_exposure || {};
    cur.__drafts = cur.__drafts || {};
    // Re-importing replaces the previous import instead of stacking on top of it. Real drafts
    // (keyed by Underdog's own draft id) are never touched.
    for (const k of Object.keys(cur.__drafts)) if (k.indexOf("imported:") === 0) delete cur.__drafts[k];
    let wrote = 0;
    const put = (key, format, players) => {
      if (!players.length) return;
      cur.__drafts[key] = { format, players, synthetic: true, importedAt: Date.now() };
      wrote++;
    };
    FMTS.forEach((f) => bucket[f].forEach((ps, i) => put(`imported:${f}:${i}`, f, ps)));
    bucketN.forEach((ps, i) => put(`imported:none:${i}`, null, ps));

    // Reconcile against rooms ALREADY recorded live here. content.js retires a stand-in when a
    // carried-over room is first seen already-populated, but that test can't fire for a room it
    // recorded before this import existed — or for one it recorded under a previous import that we
    // just replaced. So settle those now, or the CSV's copy of that room would double-count.
    cur.__healed = {};
    let healed = 0;
    for (const k of Object.keys(cur.__drafts)) {
      const d = cur.__drafts[k];
      if (!d || d.synthetic) continue;
      const ps = draftPlayers(d);
      if (ps.length < HEAL_MIN_PICKS) continue;
      const retired = retireSynthetic(cur, draftFmt(d), ps);
      cur.__healed[k] = retired || "none";
      if (retired) healed++;
    }
    // The import stamp is what open draft tabs listen for — content.js ignores uddt_exposure
    // changes (it writes those itself), so this is the loop-free way to say "reload the store".
    chrome.storage.local.set({ uddt_exposure: cur, uddt_exposure_import: Date.now() }, () => {
      done(chrome.runtime.lastError
        ? { error: String(chrome.runtime.lastError.message || "storage error") }
        : { players: recs.length, totAll, totFmt, noFmt, wrote, mismatch, healed });
    });
  });
}

function showVegas() {
  const s = document.getElementById("vegasStatus");
  chrome.storage.local.get("uddt_vegas", (r) => {
    const v = r.uddt_vegas;
    if (!v || !v.updated) { s.textContent = " — not pulled yet."; return; }
    const w1 = v.w1 ? Object.keys(v.w1).length : 0, sz = v.szn ? Object.keys(v.szn).length : 0;
    s.textContent = ` — updated ${new Date(v.updated).toLocaleString()} (${w1} W1, ${sz} season teams).`;
  });
}


// Slate diagnostics: last draft-room snapshot + stale-pool recovery events, written by content.js.
// Read-only mirror of what would otherwise only exist in the page console.
function showSlateDiag() {
  const pre = document.getElementById("slatediag");
  const s = document.getElementById("diagStatus");
  chrome.storage.local.get("uddt_slatediag", (r) => {
    const d = r.uddt_slatediag;
    if (!d || (!d.diag && !(d.events || []).length)) {
      pre.textContent = "(nothing yet — open a draft room with the tool running, then reopen this page)";
      return;
    }
    const lines = [];
    if (d.diag) { lines.push("LAST ROOM:"); lines.push(JSON.stringify(d.diag, null, 2)); }
    if ((d.events || []).length) {
      lines.push("", "STALE-POOL EVENTS:");
      d.events.forEach((e) => lines.push(e.at + "  " + e.event + (e.draft ? "  [" + e.draft + "]" : "")));
    } else {
      lines.push("", "STALE-POOL EVENTS: none — no room has gone out of sync.");
    }
    pre.textContent = lines.join("\n");
    if (d.diag) s.textContent = " — last seen " + new Date(d.diag.at).toLocaleString();
  });
}

document.getElementById("save").onclick = () => {
  const status = document.getElementById("status");
  const settings = {
    exposureCap: (parseFloat(document.getElementById("cap").value) || 40) / 100,
    pairCap: (parseFloat(document.getElementById("paircap").value) || 25) / 100,
    minDrafts: parseInt(document.getElementById("mindrafts").value, 10) || 25,
    format: document.getElementById("format").value || null,
    expMode: document.getElementById("expmode").value || "adp",
    username: document.getElementById("username").value.trim() || null,
    sheetUrls: {}                                       // fmt -> published-to-web CSV URL
  };
  document.querySelectorAll(".sheeturl").forEach((inp) => {
    const u = inp.value.trim(); if (u) settings.sheetUrls[inp.dataset.fmt] = u;
  });
  const payload = { uddt_settings: settings };
  const msgs = [];
  const rf = document.getElementById("ranksFormat").value;   // which format these rankings are for
  const rt = document.getElementById("ranks").value.trim();
  if (rt) {
    const r = parseRankings(rt); if (r.error) { status.textContent = "Rankings: " + r.error; status.style.color = "#c0392b"; return; }
    payload[RKEY(rf)] = r.map; payload[RTKEY(rf)] = rt;
    msgs.push(`${r.count} rankings [${rf}]` + (r.withId ? ` (${r.withId} w/ id — joined by id)` : " (name-matched)"));
  } else { payload[RKEY(rf)] = null; payload[RTKEY(rf)] = ""; }
  const pt = document.getElementById("proj").value.trim();
  if (pt) {
    const p = parseProjections(pt); if (p.error) { status.textContent = "Projections: " + p.error; status.style.color = "#c0392b"; return; }
    payload.uddt_projections = p.map; payload.uddt_proj_text = pt; msgs.push(`${p.count} projections`);
  } else { payload.uddt_projections = null; payload.uddt_proj_text = ""; }
  chrome.storage.local.set(payload, () => {
    status.textContent = "Saved" + (msgs.length ? " — " + msgs.join(", ") : " (using Underdog ADP/projection)") + ".";
    status.style.color = "#19884b";
    // New/changed sheet URLs take effect immediately (also refreshes the status line).
    if (Object.keys(settings.sheetUrls).length) chrome.runtime.sendMessage({ type: "refreshSheets", force: true }, () => showSheets());
  });
};
