// parser.js — CSV parsing shared by the options page (<script src>) and the background service
// worker (importScripts). Plain globals, no window/module wrapper, so both contexts can load it.
const SUFX = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);
const norm = (s) => (s || "").toLowerCase().replace(/[.'`]/g, "").replace(/[^a-z ]/g, " ")
  .split(/\s+/).filter((w) => w && !SUFX.has(w)).join(" ");

// Proper CSV line split: quoted fields may contain commas; "" inside quotes = literal quote.
// (Real incident: exported boards contained cells like "=AI(""..."", ...)" with embedded commas —
// naive splitting shifted every column after them.)
function splitCsvLine(l) {
  const out = []; let cur = "", inQ = false;
  for (let i = 0; i < l.length; i++) {
    const ch = l[i];
    if (inQ) {
      if (ch === '"') { if (l[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}
// FantasyPoints exports a TWO-ROW header: a sparse row of group labels ("Player Details",
// "Projection", "Draft", "Passing"...) sitting above the real column names. Taking row 0 as the
// header is quietly catastrophic rather than loud — the substring fallback in `col` matches
// "player details" for `player` and "projection" for `proj`, so the parser reads Position as the
// name and BYE as the points, normalizes 574 rows down to qb/rb/wr/te, and reports success on 5.
// So pick the header row instead of assuming it: a group row is mostly empty cells, a real header
// is not. Scan the first few lines for the first well-populated one. Also strip the UTF-8 BOM,
// which otherwise welds itself to the first column name and breaks an exact match on it.
const HEAD_SCAN = 3, HEAD_FILL = 0.6;
function rows(text) {
  const lines = text.replace(/^﻿/, "").trim().split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return null;
  let hi = 0;
  for (let i = 0; i < Math.min(HEAD_SCAN, lines.length - 1); i++) {
    const cells = splitCsvLine(lines[i]);
    if (cells.length < 2) continue;
    if (cells.filter((c) => c !== "").length / cells.length >= HEAD_FILL) { hi = i; break; }
  }
  const head = splitCsvLine(lines[hi]).map((h) => h.replace(/^﻿/, "").toLowerCase());
  return { head, body: lines.slice(hi + 1).map(splitCsvLine) };
}
// Exact match first (across all headers), THEN substring fallback — avoids a short/generic name
// like "g" (games) accidentally matching an unrelated header ("target", "tgt") via .includes().
const col = (head, ...names) => {
  for (const n of names) { const i = head.findIndex((h) => h === n); if (i >= 0) return i; }
  return head.findIndex((h) => names.some((n) => h.includes(n)));
};

// Your rankings → draft order. RANK = ROW ORDER: the order players are listed in the file IS the
// ranking (row 1 = rank 1, row 2 = rank 2, ...). We deliberately IGNORE any OVERALL/ADP columns —
// they're often stale or broken (e.g. unevaluated spreadsheet "=AI(...)" formulas) and your row
// order is the source of truth. Accepts name OR firstName+lastName. `id` (Underdog player id) and
// `team` columns, if present, are kept for a bulletproof id join + Vegas-total lookup.
function parseRankings(text) {
  const t = rows(text); if (!t) return { error: "rankings CSV needs a header + rows" };
  const iName = col(t.head, "name", "player"), iF = col(t.head, "firstname"), iL = col(t.head, "lastname");
  const iId = col(t.head, "id"), iTeam = col(t.head, "team");
  if (iName < 0 && (iF < 0 || iL < 0)) return { error: "rankings needs 'name' or firstName+lastName" };
  const out = {}; let withId = 0, order = 0;
  for (const c of t.body) {
    const nm = norm(iName >= 0 ? c[iName] : (c[iF] + " " + c[iL])); if (!nm) continue;
    order++;                                                       // rank = position in the file
    const id = iId >= 0 ? (c[iId] || "").trim() || null : null; if (id) withId++;
    out[nm] = { rank: order, id, team: iTeam >= 0 ? (c[iTeam] || "").trim() || null : null };
  }
  return { map: out, count: order, withId };
}

// FP projections → points. Accepts name + fpts/proj/points. Also captures games played (G) and/or
// a direct per-game rate (FPTS/G) when present — FP's own season totals are usually built on a
// ~15-game basis (injury-risk/rest discount), NOT 17, so fpts/17 understates the per-game rate.
// Prefer the file's own FPTS/G; else derive from fpts/games; else fall back to /17 as a last resort
// (older projection files with no G column).
function parseProjections(text) {
  const t = rows(text); if (!t) return { error: "projections CSV needs a header + rows" };
  const iName = col(t.head, "name", "player"), iF = col(t.head, "firstname"), iL = col(t.head, "lastname");
  const iPts = col(t.head, "fpts", "proj", "points", "pts"), iTeam = col(t.head, "team");
  // "g" must be EXACT-only: as a substring it matches half the dictionary ("avg", "target", "age").
  let iGames = t.head.indexOf("g"); if (iGames < 0) iGames = col(t.head, "games", "gp");
  const iPtsPerG = col(t.head, "fpts/g", "pts/g", "ppg");
  if (iName < 0 && (iF < 0 || iL < 0)) return { error: "projections needs 'name'" };
  if (iPts < 0) return { error: "projections needs fpts/proj/points" };
  const out = {};
  for (const c of t.body) {
    const nm = norm(iName >= 0 ? c[iName] : (c[iF] + " " + c[iL])); if (!nm) continue;
    const fpts = parseFloat(c[iPts]); const fptsVal = isNaN(fpts) ? null : fpts;
    const games = iGames >= 0 ? parseFloat(c[iGames]) : null; const gamesVal = (games && !isNaN(games)) ? games : null;
    const ptsPerG = iPtsPerG >= 0 ? parseFloat(c[iPtsPerG]) : null;
    const perGame = (!isNaN(ptsPerG) && ptsPerG != null) ? ptsPerG
      : (gamesVal && fptsVal != null) ? fptsVal / gamesVal : null;
    out[nm] = { fpts: fptsVal, games: gamesVal, perGame, team: iTeam >= 0 ? (c[iTeam] || "").trim() || null : null };
  }
  return { map: out, count: Object.keys(out).length };
}

// Per-format rankings storage keys ("all" = generic fallback).
const RKEY = (f) => "uddt_rankings_" + (f || "all");
const RTKEY = (f) => "uddt_ranks_text_" + (f || "all");
