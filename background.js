// background.js — service worker. Pulls Vegas implied totals from firstdown.studio (Week 1 +
// season-long) and caches them to chrome.storage so the overlay can show them per player.
// The numbers live in escaped JSON inside the page HTML: {"team":"Chargers",...,"implied_total":28.5}
// (week 1) and {"team":"Rams","avg_implied_total":26.7,...} (season). We strip backslashes then
// regex out team -> number. Refreshes when stale so it tracks line moves through the offseason.

const W1_URL = "https://www.firstdown.studio/implied-totals";
const SZN_URL = "https://www.firstdown.studio/implied-totals/season";
const MAX_AGE_MS = 6 * 60 * 60 * 1000; // 6h

function extract(text, field) {
  const clean = text.replace(/\\/g, "");                       // unescape RSC-embedded JSON
  const re = new RegExp('"team":"([^"]+)"[\\s\\S]*?"' + field + '":([0-9.]+)', "g");
  const map = {}; let m;
  while ((m = re.exec(clean))) {
    const team = m[1].trim();
    if (!(team in map)) map[team] = Math.round(parseFloat(m[2]) * 10) / 10; // first (= the team's own row)
  }
  return map;
}

async function refreshVegas(force) {
  try {
    const cur = (await chrome.storage.local.get("uddt_vegas")).uddt_vegas;
    if (!force && cur && cur.updated && Date.now() - cur.updated < MAX_AGE_MS) return cur;
    const [w1r, sznr] = await Promise.all([fetch(W1_URL), fetch(SZN_URL)]);
    const [w1t, sznt] = await Promise.all([w1r.text(), sznr.text()]);
    const w1 = extract(w1t, "implied_total");
    const szn = extract(sznt, "avg_implied_total");
    const ok = Object.keys(w1).length >= 20 && Object.keys(szn).length >= 20; // sanity
    if (!ok) { console.warn("[UDDT] vegas parse looked thin", Object.keys(w1).length, Object.keys(szn).length); if (cur) return cur; }
    const vegas = { w1, szn, updated: Date.now() };
    await chrome.storage.local.set({ uddt_vegas: vegas });
    console.log("[UDDT] vegas refreshed:", Object.keys(w1).length, "w1,", Object.keys(szn).length, "szn");
    return vegas;
  } catch (e) { console.warn("[UDDT] vegas fetch failed", e); return null; }
}

// ---------- Google Sheets rankings sync ----------
// Pulls each format's published-to-web CSV (settings.sheetUrls) and stores it EXACTLY as if it
// had been pasted + saved on the options page (same parser, same storage keys) — so the content
// script's existing storage listener hot-reloads rankings even mid-draft, and the options page's
// "Download current CSV" serves the freshest pull. A configured URL overwrites pasted rankings
// for that format on every pull, by design (the sheet IS the source of truth once configured).
importScripts("parser.js");
const SHEETS_MAX_AGE_MS = 30 * 60 * 1000; // 30 min

async function refreshSheets(force) {
  try {
    const store = await chrome.storage.local.get(["uddt_settings", "uddt_sheets"]);
    const urls = (store.uddt_settings && store.uddt_settings.sheetUrls) || {};
    const fmts = Object.keys(urls);
    if (!fmts.length) return null;
    const cur = store.uddt_sheets;
    if (!force && cur && cur.updated && Date.now() - cur.updated < SHEETS_MAX_AGE_MS) return cur;
    const meta = { updated: Date.now() };
    const payload = {};
    await Promise.all(fmts.map(async (fmt) => {
      try {
        const r = await fetch(urls[fmt], { redirect: "follow", cache: "no-store" });
        if (!r.ok) { meta[fmt] = { error: "HTTP " + r.status }; return; }
        const text = await r.text();
        if (/<html/i.test(text.slice(0, 200))) { meta[fmt] = { error: "got HTML, not CSV — use the Publish-to-web CSV link" }; return; }
        const parsed = parseRankings(text);
        if (parsed.error) { meta[fmt] = { error: parsed.error }; return; }
        payload[RKEY(fmt)] = parsed.map;
        payload[RTKEY(fmt)] = text;
        meta[fmt] = { count: parsed.count, withId: parsed.withId };
      } catch (e) { meta[fmt] = { error: String(e).slice(0, 120) }; }
    }));
    payload.uddt_sheets = meta;
    await chrome.storage.local.set(payload);
    console.log("[UDDT] sheets refreshed:", fmts.map((f) => `${f}:${meta[f].count ?? meta[f].error}`).join(" "));
    return meta;
  } catch (e) { console.warn("[UDDT] sheets refresh failed", e); return null; }
}

chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (msg && msg.type === "refreshVegas") { refreshVegas(msg.force).then((v) => sendResponse(v)); return true; }
  if (msg && msg.type === "refreshSheets") { refreshSheets(msg.force).then((v) => sendResponse(v)); return true; }
});
chrome.alarms.create("uddt_vegas", { periodInMinutes: 360 });
chrome.alarms.create("uddt_sheets", { periodInMinutes: 30 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "uddt_vegas") refreshVegas(false);
  if (a.name === "uddt_sheets") refreshSheets(false);
});
