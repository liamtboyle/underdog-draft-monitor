// content.js — isolated world orchestrator. Consumes intercepted data, builds the board,
// runs window.UDDT_ENGINE, renders the overlay. Advisory only; never drafts.
(function () {
  const POD_DEFAULT = 12, ROSTER = 18;
  // Low projected-games (G<=12) players are assumed BACK-loaded by default — missing the START of
  // the season (injury recovery / suspension timeline) — used when reading a projection's games count
  // check. Named exceptions here are FRONT-loaded instead: known cases where the low G reflects an
  // expected in-season change-of-starter (rookie/succession) rather than the player himself missing
  // early time, so he's active weeks 1..G and presumed out only for the tail. User-curated list —
  // add more names (normalized, lowercase) as specific situations are identified.
  // e.g. Kirk Cousins (2026): G is capped because rookie Fernando Mendoza is expected to take over
  // at some point THIS season, not because Kirk himself is expected to miss the start.
  const FRONT_LOADED_LOW_G = new Set(["kirk cousins"]);
  const state = {
    authReady: false, myUserId: null,
    draft: null, players: null, appearances: null, matches: null,
    rankings: null, rankingsByFormat: {}, ranksAll: null, ranksSource: null,
    projections: null, vegas: null,
    settings: { exposureCap: 0.40, pairCap: 0.25, minDrafts: 25, format: null }, exposure: {},
    draftId: (location.pathname.match(/draft\/([0-9a-f-]+)/i) || [])[1] || null,
    draftUrl: null, loggedShape: false, loggedSlate: false, roomSave: null,
    // slate endpoints, captured off the page's own fetches so we can re-pull the player pool
    // in-page instead of reloading the whole tab (see the stale-slate section below)
    playersUrl: null, appearancesUrl: null, staleSince: 0, refetchAt: 0,
    pace: { n: null, at: 0, ema: null },       // observed seconds-per-pick — drives the poll cadence
    lastPush: 0                                // last Pusher frame on this room's channel (see push section)
  };

  // ---------- utils ----------
  const SUFX = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);
  const norm = (s) => (s || "").toLowerCase().replace(/[.'`]/g, "").replace(/[^a-z ]/g, " ")
    .split(/\s+/).filter((w) => w && !SUFX.has(w)).join(" ");

  // Map any team token (common name, standard abbr, or Underdog's quirky abbr) -> firstdown.studio's
  // common-name key (Lions, 49ers, Ravens, ...) so we can join Vegas implied totals to players.
  const TEAM_CANON = {};
  [["Cardinals", ["ARI", "ARZ"]], ["Falcons", ["ATL"]], ["Ravens", ["BAL", "BLT"]], ["Bills", ["BUF"]],
   ["Panthers", ["CAR"]], ["Bears", ["CHI"]], ["Bengals", ["CIN"]], ["Browns", ["CLE", "CLV"]],
   ["Cowboys", ["DAL"]], ["Broncos", ["DEN"]], ["Lions", ["DET"]], ["Packers", ["GB", "GBP"]],
   ["Texans", ["HOU", "HST"]], ["Colts", ["IND"]], ["Jaguars", ["JAX", "JAC"]], ["Chiefs", ["KC", "KAN"]],
   ["Raiders", ["LV", "LVR", "OAK"]], ["Chargers", ["LAC", "SD"]], ["Rams", ["LAR", "LA", "STL"]],
   ["Dolphins", ["MIA"]], ["Vikings", ["MIN"]], ["Patriots", ["NE", "NEP"]], ["Saints", ["NO", "NOS"]],
   ["Giants", ["NYG"]], ["Jets", ["NYJ"]], ["Eagles", ["PHI"]], ["Steelers", ["PIT"]],
   ["49ers", ["SF", "SFO"]], ["Seahawks", ["SEA"]], ["Buccaneers", ["TB", "TBB"]], ["Titans", ["TEN"]],
   ["Commanders", ["WAS", "WSH"]]
  ].forEach(([name, alts]) => { TEAM_CANON[name.toLowerCase()] = name; alts.forEach((a) => { TEAM_CANON[a.toLowerCase()] = name; }); });
  const canonTeam = (abbr) => abbr ? (TEAM_CANON[String(abbr).toLowerCase().trim()] || null) : null;
  const NAME2ABBR = { Cardinals: "ARI", Falcons: "ATL", Ravens: "BAL", Bills: "BUF", Panthers: "CAR", Bears: "CHI", Bengals: "CIN", Browns: "CLE", Cowboys: "DAL", Broncos: "DEN", Lions: "DET", Packers: "GB", Texans: "HOU", Colts: "IND", Jaguars: "JAX", Chiefs: "KC", Raiders: "LV", Chargers: "LAC", Rams: "LAR", Dolphins: "MIA", Vikings: "MIN", Patriots: "NE", Saints: "NO", Giants: "NYG", Jets: "NYJ", Eagles: "PHI", Steelers: "PIT", "49ers": "SF", Seahawks: "SEA", Buccaneers: "TB", Titans: "TEN", Commanders: "WAS" };
  const abbrev = (oppWithAt) => !oppWithAt ? "" : (oppWithAt[0] === "@" ? "@" : "") + (NAME2ABBR[oppWithAt.replace("@", "")] || oppWithAt.replace("@", ""));
  // 2026 schedule (extension/schedule.js): team(common name) -> { week -> "@Opp"/"Opp" }
  const SCHED = (window.UDDT_SCHEDULE && (window.UDDT_SCHEDULE["2026"] || Object.values(window.UDDT_SCHEDULE)[0])) || null;
  // which weeks to surface game stacks for, by format (Eliminator has no playoff-week concept here).
  // contest scores it (starters rest), so correlation there is worthless.
  // Championship weeks. Eliminator is skipped entirely — it's decided long before week 15.
  const poWeeks = (fmt) => fmt === "bbm" ? [15, 16, 17] : null;
  const teamTotals = (abbr) => {
    const canon = abbr ? TEAM_CANON[String(abbr).toLowerCase().trim()] : null;
    const v = state.vegas, r = state.vegasRank || {};
    if (!canon || !v) return { w1: null, szn: null, w1Rank: null, sznRank: null };
    return {
      w1: v.w1 ? (v.w1[canon] ?? null) : null, szn: v.szn ? (v.szn[canon] ?? null) : null,
      w1Rank: r.w1 ? (r.w1[canon] ?? null) : null, sznRank: r.szn ? (r.szn[canon] ?? null) : null
    };
  };
  // rank 1..32 (highest total = #1) for a {team:total} map
  function rankMap(totalMap) {
    const r = {}; if (!totalMap) return r;
    Object.entries(totalMap).sort((a, b) => b[1] - a[1]).forEach(([t], i) => { r[t] = i + 1; });
    return r;
  }
  // ---------- authenticated fetch, via the MAIN world ----------
  // The auth token deliberately never reaches this script (see interceptor.js). We hand a URL to
  // the interceptor and it answers with the JSON, so the credential is never in a postMessage.
  const pending = new Map();
  let proxySeq = 0;
  function proxyFetch(url) {
    if (!url) return Promise.resolve(null);
    const id = "p" + (++proxySeq);
    return new Promise((resolve) => {
      const t = setTimeout(() => { pending.delete(id); resolve(null); }, 15000);   // never hang the poll
      pending.set(id, { resolve, t });
      window.postMessage({ __uddt_fetch: true, id, url }, "*");
    });
  }
  function resolveProxy(m) {
    const id = m.meta && m.meta.id, e = id && pending.get(id);
    if (!e) return;
    clearTimeout(e.t); pending.delete(id);
    e.resolve(m.meta.ok ? m.payload : null);
  }

  // ---------- storage ----------
  function loadStore() {
    const keys = ["uddt_settings", "uddt_projections", "uddt_exposure", "uddt_vegas",
      "uddt_rankings", "uddt_rankings_all",                                  // legacy + generic fallback
      "uddt_rankings_eliminator", "uddt_rankings_bbm",
    ];
    chrome.storage.local.get(keys, (r) => {
      if (r.uddt_settings) state.settings = Object.assign(state.settings, r.uddt_settings);
      if (r.uddt_projections) state.projections = r.uddt_projections;
      if (r.uddt_exposure) state.exposure = r.uddt_exposure;
      state.rankingsByFormat = {
        eliminator: r.uddt_rankings_eliminator || null,
        bbm: r.uddt_rankings_bbm || null,
      };
      state.ranksAll = r.uddt_rankings_all || r.uddt_rankings || null;       // generic + legacy fallback
      state.vegas = r.uddt_vegas || null;                                    // {w1:{team:total}, szn:{}, updated}
      state.vegasRank = state.vegas ? { w1: rankMap(state.vegas.w1), szn: rankMap(state.vegas.szn) } : {};
      recompute();
    });
  }
  // Ask the background worker for Vegas implied totals (it fetches + caches;
  // refreshes only when stale). Storage change then re-runs loadStore via the listener below.
  function requestVegas() { try { chrome.runtime.sendMessage({ type: "refreshVegas", force: false }); } catch (_) {} }
  // Apply options changes live (no page refresh needed). Ignore our own writes
  // (exposure/position) to avoid a reload loop; only react to settings/rankings/projections.
  chrome.storage.onChanged && chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    // uddt_exposure itself stays off this list (we write it ourselves — reacting would loop).
    // uddt_exposure_import is written ONLY by the options page's CSV import, so reacting to it is
    // loop-free and lets a rebuilt portfolio land in open draft tabs immediately.
    if (Object.keys(changes).some((k) => k.startsWith("uddt_rankings") || k === "uddt_settings" || k === "uddt_projections" || k === "uddt_vegas" || k === "uddt_exposure_import")) loadStore();
  });

  // ---------- ingest intercepted messages ----------
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || !m.__uddt) return;
    if (m.kind === "auth") { state.authReady = true; if (!state.myUserId && m.meta) state.myUserId = m.meta.sub || null; }
    else if (m.kind === "proxy") { resolveProxy(m); return; }
    else if (m.kind === "players") { state.players = m.payload.players || m.payload; if (m.meta && m.meta.url) state.playersUrl = m.meta.url; }
    else if (m.kind === "appearances") { state.appearances = m.payload.appearances || m.payload; if (m.meta && m.meta.url) state.appearancesUrl = m.meta.url; }
    else if (m.kind === "matches") { state.matches = m.payload.matches || m.payload; }
    else if (m.kind === "push") {
      // Pusher frame on this room's channel — a pick landed. Trigger, not payload: refetch rather
      // than merge the frame's own `pick`, so draft state keeps arriving through exactly one parser.
      const ch = (m.meta && m.meta.channel) || "";
      if (state.draftId && ch.indexOf(state.draftId) !== -1) { state.lastPush = Date.now(); pushKick(); }
      return;   // nothing new to draw yet; the refetch recomputes when it lands
    }
    else if (m.kind === "draft") {
      state.draft = m.payload.draft || m.payload;
      if (m.meta && m.meta.url) state.draftUrl = m.meta.url;
      notePicks(((state.draft.picks || state.draft.draft_picks) || []).length);
      if (!state.loggedShape) {
        state.loggedShape = true;
        try {
          const d = state.draft, ents = d.draft_entries || d.entries || [], pks = d.picks || d.draft_picks || [];
          console.log("[UDDT] DRAFTDIAG " + JSON.stringify({ entryCount: ents.length, entry0: ents[0], pick0: pks[0], user0: (d.users || [])[0], myUserId: state.myUserId, setUser: state.settings.username || null }));
        } catch (e) { console.log("[UDDT] diag err", String(e)); }
      }
    }
    recompute();
  });

  // ---------- bye map from matches[].bye_weeks ({team_id, week}) ----------
  function buildByeMap() {
    const m = {};
    const arr = Array.isArray(state.matches) ? state.matches : [];
    for (const g of arr) {
      for (const b of (g.bye_weeks || [])) { if (b.team_id && b.week) m[b.team_id] = b.week; }
    }
    return m;
  }

  // ---------- draft adapter (defensive) ----------
  const entUser = (en) => ((en.username || (en.user && en.user.username) || en.name || "") + "").toLowerCase();
  const entUid = (en) => en.user_id || en.userId || (en.user && en.user.id) || null;
  const entPos = (en) => en.pick_order || en.draft_position || en.position || en.number || en.slot || en.draft_slot || null;
  const entId = (en) => en.id || en.draft_entry_id || en.draftEntryId;

  function parseDraft() {
    const d = state.draft; if (!d) return null;
    const entries = d.draft_entries || d.entries || [];
    const picks = d.picks || d.draft_picks || [];
    // username -> draft.users -> user_id -> entry. (Entries carry only user_id; usernames live in d.users.
    // JWT sub is an Auth0 id that does NOT equal the UD user_id, so username is the reliable anchor.)
    const uname = (state.settings.username || "").trim().toLowerCase();
    const users = d.users || [];
    const uobj = uname ? users.find((u) => String(u.username || u.name || "").toLowerCase() === uname) : null;
    const myUid = uobj ? (uobj.id || uobj.user_id) : state.myUserId;
    let myEntry = myUid ? entries.find((en) => entUid(en) === myUid) : null;
    const myEntryId = myEntry ? entId(myEntry) : null;
    const myPos = myEntry ? entPos(myEntry) : null;
    const podSize = entries.length || d.draft_size || POD_DEFAULT;
    const draftedAppe = new Set(); const myAppe = [];
    for (const p of picks) {
      const aid = p.appearance_id || p.appearanceId; if (aid) draftedAppe.add(aid);
      const eid = p.draft_entry_id || p.draftEntryId || p.entry_id;
      if (myEntryId && eid === myEntryId) myAppe.push(aid);
    }
    const pickNumber = picks.length + 1;
    const round = Math.ceil(pickNumber / podSize);
    const slotInRound = ((pickNumber - 1) % podSize) + 1;
    const onClockSlot = (round % 2 === 1) ? slotInRound : (podSize - slotInRound + 1);
    const isMyTurn = myPos != null && onClockSlot === myPos;
    const onClockEntry = entries.find((en) => entPos(en) === onClockSlot);
    const uidName = {}; users.forEach((u) => { uidName[u.id || u.user_id] = u.username || u.name; });
    const onClockName = onClockEntry ? (uidName[entUid(onClockEntry)] || null) : null;
    return { entries, picks, myEntryId, myPos, podSize, draftedAppe, myAppe, pickNumber,
             isMyTurn, onClockName, status: d.status };
  }

  // Returns your next overall pick number, or null once you've made all ROSTER (18) of your picks
  // — there IS no round 19; a draft has exactly ROSTER rounds. The old fallback (`picksMade +
  // podSize`) fabricated a past-the-end number that rendered as a phantom "round 19" pick once
  // you'd finished drafting (room-wide picking can run well past your own last pick).
  function myNextPickNumber(myPos, podSize, picksMade) {
    if (!myPos) return picksMade + 2 * podSize;
    for (let r = 1; r <= ROSTER; r++) {
      const slot = (r % 2 === 1) ? myPos : (podSize - myPos + 1);
      const overall = (r - 1) * podSize + slot;
      if (overall >= picksMade + 1) return overall;
    }
    return null;                        // all ROSTER picks already made — no next pick
  }

  // ---------- build available pool ----------
  function buildPool(parsed, format) {
    if (!state.players || !state.appearances) return [];
    const byPlayer = {};
    for (const p of state.players) byPlayer[p.id] = p;
    const byes = buildByeMap();
    // index your rankings by Underdog id (if your file has the id column) for a robust join
    const ranksById = {};
    if (state.rankings) for (const k in state.rankings) { const e = state.rankings[k]; if (e && e.id) ranksById[e.id] = e; }
    const pool = [];
    for (const a of state.appearances) {
      if (parsed.draftedAppe.has(a.id)) continue;
      const pl = byPlayer[a.player_id]; if (!pl) continue;
      const proj = a.projection || {};
      const name = ((pl.first_name || "") + " " + (pl.last_name || "")).trim();
      const nm = norm(name);
      const rk = state.rankings && (ranksById[a.player_id] || state.rankings[nm]); // join by id, else name
      const fp = state.projections && state.projections[nm]; // projected points (display only)
      // your board POSITION (rank preferred, else the adp column in your file). UD ADP is separate.
      const userRankPos = rk ? (rk.rank != null ? rk.rank : (rk.adp != null ? rk.adp : null)) : null;
      const teamAbbr = (rk && rk.team) || (fp && fp.team) || null;  // team comes from your CSV(s)
      const tot = teamTotals(teamAbbr);                             // Vegas implied totals for that team
      const teamCanon = canonTeam(teamAbbr);                        // for schedule / game-stack lookup
      pool.push({
        appearanceId: a.id, playerId: a.player_id, name, pos: pl.position_name,
        teamId: a.team_id || pl.team_id, byeWeek: byes[a.team_id || pl.team_id] || null,
        adp: parseFloat(proj.adp) || null,                  // UD market ADP — availability/reach ONLY
        proj: (fp && fp.fpts != null) ? fp.fpts : null,     // your projections; UD projection ignored entirely
        posRank: proj.position_rank || "",
        userRankPos,                                        // null => not in your rankings (engine tags "no rank")
        w1Total: tot.w1, sznTotal: tot.szn, w1Rank: tot.w1Rank, sznRank: tot.sznRank,  // Vegas implied totals + rank/32
        teamCanon,                                          // for game-stack / playoff-schedule lookup
      });
    }
    return pool;
  }

  function detectFormat() {
    if (state.settings.format) return state.settings.format;
    const d = state.draft || {};
    // BUG (fixed): scanning the WHOLE stringified draft blob for "sprint"/"eliminat"/etc picked up
    // free-text user fields too — e.g. a drafter's USERNAME containing "sprint" false-positived a
    // Poodle (standard BBM) draft as Frenchie Sprint. Strip the people-name-bearing collections
    // before building the haystack; keep the same substring match otherwise (it correctly detects
    // Eliminator today, so don't risk breaking that by guessing a new field name).
    const safe = Object.assign({}, d);
    delete safe.users; delete safe.draft_entries; delete safe.entries; delete safe.picks; delete safe.draft_picks;
    const hay = JSON.stringify(safe).toLowerCase();
    let fmt = "bbm"; // every other standard tournament (Mania, Poodle, Puppy, Dalmatian, ...) shares the BBM structure
    if (hay.includes("eliminat")) fmt = "eliminator";
    if (!state.loggedFmtHay) {
      state.loggedFmtHay = true;
      const m = hay.match(/.{0,30}(eliminat).{0,10}/);
      console.log("[UDDT] format-detect ->", fmt, m ? "matched: …" + m[0] + "…" : "(no keyword found)");
    }
    return fmt;
  }
  // Pick the ranking set for the active format (format-specific -> generic "all" -> none).
  function activeRankings(format) {
    if (state.rankingsByFormat && state.rankingsByFormat[format]) { state.ranksSource = format; return state.rankingsByFormat[format]; }
    if (state.ranksAll) { state.ranksSource = "all"; return state.ranksAll; }
    state.ranksSource = null; return null;
  }

  // ---------- exposure ----------
  // Each draft is stored as { format, players:[{id,name,pos}] } so we can export names + by-format.
  // (Older entries may be a bare id array — these helpers tolerate both.)
  const draftIds = (d) => Array.isArray(d) ? d : ((d && d.players) || []).map((p) => p.id);
  // Picks a room must ALREADY have at first sighting to be read as pre-dating this machine (see
  // the reconciliation note in updateExposure). Set above "I opened the tool a couple of picks
  // late" and far below the 14-18 a carried-over room arrives with, so both errors stay rare —
  // and either way the cost is one draft of drift, not a systematic skew.
  const HEAL_MIN_PICKS = 5;
  // Retire the synthetic stand-in that best matches a room now recorded for real: same format,
  // most roster overlap. Synthetic rosters are an even-spread fiction, so they're interchangeable
  // except for who they contain — dropping the closest one keeps per-player counts nearest to
  // right. Returns the retired key, or null once that format's imported pool is used up (from then
  // on real rooms are purely additive, which is correct).
  function retireSynthetic(store, format, players) {
    const drafts = store.__drafts || {};
    const want = {}; for (const p of players) { const k = p.name && norm(p.name); if (k) want[k] = 1; }
    let bestKey = null, bestOverlap = -1;
    for (const k of Object.keys(drafts)) {
      const d = drafts[k];
      if (!d || !d.synthetic || (d.format || null) !== format) continue;
      let ov = 0;
      for (const p of (d.players || [])) if (p.name && want[norm(p.name)]) ov++;
      if (ov > bestOverlap) { bestOverlap = ov; bestKey = k; }
    }
    if (bestKey) delete drafts[bestKey];
    return bestKey;
  }
  function updateExposure(parsed, format) {
    // Key by the DRAFT PAYLOAD's own id, not the URL. Underdog is an SPA with in-app room hopping
    // (the drafts carousel): the URL-parsed id is captured once at page load, so hopping to room B
    // recorded B's picks under room A's key — clobbering A and never creating B. The payload id is
    // always the room the data actually belongs to.
    const did = (state.draft && (state.draft.id || state.draft.draft_id)) || state.draftId;
    if (!did || !state.players) { state.roomSave = { ok: false, why: "no draft id" }; return; }
    state.draftId = did;                       // keep the rest of the tool aligned with the live room
    const byPlayer = {}; for (const p of state.players) byPlayer[p.id] = p;
    const apMap = {}; for (const a of state.appearances || []) apMap[a.id] = a;
    const players = parsed.myAppe.map((aid) => {
      const a = apMap[aid], pl = a && byPlayer[a.player_id]; if (!pl) return null;
      return { id: a.player_id, name: ((pl.first_name || "") + " " + (pl.last_name || "")).trim(), pos: pl.position_name };
    }).filter(Boolean);
    const entry = { format: format || null, players };
    // MERGE-write: many slow-draft tabs run at once, and each holds its own in-memory copy of the
    // store. Writing the WHOLE map replaced other rooms' fresh entries with this tab's stale view
    // (root cause of rooms "losing" their picks: a background tab's 6s poll clobbered everything).
    // So: read the live store, touch ONLY this room's key, write back only if it changed — and
    // adopt the merged store so this tab's scoring sees every other room's latest entries too.
    chrome.storage.local.get("uddt_exposure", (r) => {
      const cur = r.uddt_exposure || {};
      cur.__drafts = cur.__drafts || {};
      const prev = cur.__drafts[did];
      // never downgrade a known-good entry to empty (early recompute before settings load)
      const downgrade = players.length === 0 && prev && draftIds(prev).length;
      // Import reconciliation. Rooms carried in by a CSV import are synthetic stand-ins, and the
      // still-running ones will each eventually be re-recorded here for real — counting both would
      // inflate the denominator while double-counting that roster. A room whose FIRST sighting
      // already has a pile of picks predates this machine, so it retires its stand-in. A room we
      // watched from empty is genuinely new and stays purely additive (that's the whole test: `prev`
      // exists from the first poll onward, even when the roster was empty then).
      if (!prev && !((cur.__healed || {})[did]) && players.length >= HEAL_MIN_PICKS) {
        const retired = retireSynthetic(cur, format || null, players);
        cur.__healed = cur.__healed || {};
        cur.__healed[did] = retired || "none";      // audit trail; also keeps a retry from firing twice
      }
      if (!downgrade && JSON.stringify(entry) !== JSON.stringify(prev || null)) {
        cur.__drafts[did] = entry;
        chrome.storage.local.set({ uddt_exposure: cur }, () => {
          state.roomSave = chrome.runtime.lastError
            ? { ok: false, why: String((chrome.runtime.lastError && chrome.runtime.lastError.message) || "storage error") }
            : { ok: true, n: players.length };
        });
      } else {
        state.roomSave = downgrade ? { ok: true, n: draftIds(prev).length }   // kept the good entry
                                   : { ok: true, n: players.length };          // unchanged, already saved
      }
      state.exposure = cur;   // adopt merged view — cross-tab exposure stays fresh via the 6s poll
    });
  }
  // Exposure, two lenses per player: portfolio-wide % AND this-format %. Display = max of both
  // (always shown as a chip). Penalty = max over only the sides whose own draft count >= minDrafts,
  // so neither a thin overall sample nor a 3-draft format can cap a player ("max of both", gated).
  // ---------- exposure denominators ----------
  // "What percentage of my teams have this player?" has more than one honest answer while drafts
  // are still in flight, so it's a setting rather than a decision made for you. The problem: a room
  // you're 6 picks into counts fully in the denominator but has barely contributed to any
  // numerator, so every exposure reads low — and a cap can quietly stop firing. Each mode resolves
  // that differently, and none is wrong:
  //
  //   adp       a room counts for a player once it has drafted deep enough to have REACHED him.
  //             A room k rounds in has seen roughly the top k*12 of the board. Early-round players
  //             are measured against nearly every room, deep players against only the deep ones.
  //             Rooms enter each player's denominator as they fill. (Default.)
  //   complete  only finished drafts count, on both sides. Exact and easy to explain; ignores
  //             everything currently on the clock, which may be most of your portfolio in season.
  //   any       every room with at least one pick counts. Simplest, and what most tools do — but
  //             understates every number while drafts are open.
  //   slots     denominator = total picks made / 18, i.e. "draft equivalents". One number for
  //             everyone; biased toward early-round players, since a half-finished room contains
  //             only early picks.
  const TEAMS = 12;                          // Underdog rooms; used to turn rounds completed into board depth
  const MAXR = 32;                           // histogram ceiling — deeper than any real roster
  const COMPLETE_MIN = 17;                   // a room this deep counts as finished (18 minus a straggler)
  const ROSTER_SLOTS = 18;
  function exposureMaps(format) {
    const drafts = (state.exposure.__drafts) || {};
    const mode = (state.settings && state.settings.expMode) || "adp";
    const cntAll = {}, cntFmt = {}, cntAllC = {}, cntFmtC = {};
    let total = 0, totalFmt = 0, totalC = 0, totalFmtC = 0, slots = 0, slotsFmt = 0;
    // rooms-with->=k-rounds histograms, so a player's denominator is one lookup rather than a scan
    const cumAll = new Array(MAXR + 2).fill(0), cumFmt = new Array(MAXR + 2).fill(0);
    for (const id of Object.keys(drafts)) {
      const d = drafts[id];
      const ps = Array.isArray(d) ? d.map((pid) => ({ id: pid })) : ((d && d.players) || []);
      if (!ps.length) continue;                 // opened-but-no-picks drafts aren't portfolio yet — don't dilute
      total++;
      const isFmt = !Array.isArray(d) && d.format === format;   // legacy bare-array entries have no format
      if (isFmt) totalFmt++;
      const complete = ps.length >= COMPLETE_MIN;
      if (complete) { totalC++; if (isFmt) totalFmtC++; }
      slots += ps.length; if (isFmt) slotsFmt += ps.length;
      const depth = Math.min(ps.length, MAXR);
      for (let k = 1; k <= depth; k++) { cumAll[k]++; if (isFmt) cumFmt[k]++; }
      for (const p of ps) {
        // count under BOTH the player id and a name key — the name key lets other rooms match a
        // player even if Underdog's ids ever differ across contests/slates.
        const keys = [p.id]; if (p.name) keys.push("nm:" + norm(p.name));
        for (const k of keys) {
          cntAll[k] = (cntAll[k] || 0) + 1;
          if (isFmt) cntFmt[k] = (cntFmt[k] || 0) + 1;
          if (complete) {
            cntAllC[k] = (cntAllC[k] || 0) + 1;
            if (isFmt) cntFmtC[k] = (cntFmtC[k] || 0) + 1;
          }
        }
      }
    }
    // Board rank per exposure key, from your rankings (row order = rank). Keys are player ids and
    // "nm:"-prefixed names; rankings carry both, so index both ways. Only used by "adp" mode.
    const rankOf = {};
    const rk = state.rankings || {};
    for (const nm of Object.keys(rk)) {
      const r = rk[nm];
      if (!r || !r.rank) continue;
      rankOf["nm:" + nm] = r.rank;
      if (r.id) rankOf[r.id] = r.rank;
    }
    const roundsFor = (key) => {
      const r = rankOf[key];
      if (!r) return null;                          // unranked — no basis to narrow; use the full count
      return Math.max(1, Math.min(MAXR, Math.ceil(r / TEAMS)));
    };
    const eqAll = Math.round(slots / ROSTER_SLOTS), eqFmt = Math.round(slotsFmt / ROSTER_SLOTS);

    // n = times drafted, den = rooms that count, under the selected mode.
    function resolve(key, rd) {
      if (mode === "complete") return [cntAllC[key] || 0, totalC, cntFmtC[key] || 0, totalFmtC];
      const n = cntAll[key] || 0, nf = cntFmt[key] || 0;
      if (mode === "any") return [n, total, nf, totalFmt];
      if (mode === "slots") return [n, eqAll, nf, eqFmt];
      return [n, rd == null ? total : cumAll[rd], nf, rd == null ? totalFmt : cumFmt[rd]];
    }

    const minD = state.settings.minDrafts || 25;
    const disp = {}, dispO = {}, dispF = {}, pen = {};
    for (const pid of Object.keys(cntAll)) {
      const [n, denRawO, nf, denRawF] = resolve(pid, roundsFor(pid));
      // A reach — drafted earlier than his board rank — can leave count > rooms-that-reached-him,
      // which would read over 100%. The count is itself proof the room reached him, so floor there.
      const denO = Math.max(denRawO, n, 0), denF = Math.max(denRawF, nf, 0);
      const o = denO ? n / denO : 0;
      const f = denF ? nf / denF : 0;
      dispO[pid] = o; dispF[pid] = f; disp[pid] = Math.max(o, f);
      // Gate on the sample that actually backs THIS player, not the portfolio total: capping a deep
      // player off 4 rooms that got that far is the same thin-sample error minDrafts exists to stop.
      pen[pid] = Math.max(denO >= minD ? o : 0, denF >= minD ? f : 0);
    }
    return { disp, dispO, dispF, pen, total, totalFmt, mode };
  }
  // Combinatorial exposure: returns a fn(candidatePlayerId) -> the highest portfolio pair-rate
  // between that candidate and anyone already on the CURRENT roster. nameById labels the partner.
  function pairExposureFn(rosterIds, nameById) {
    const drafts = (state.exposure.__drafts) || {};
    let total = 0; const pc = {};
    for (const id of Object.keys(drafts)) {
      const d = drafts[id];
      // Drafts rebuilt from an exposures-CSV import (options.js importExposure) reproduce each
      // player's COUNT, but a per-player summary records no co-occurrence — their rosters are an
      // even-spread fiction. Counting them here would invent pair rates, so pair exposure is built
      // only from rooms actually observed. It stays thin until you draft on this machine again.
      if (d && d.synthetic) continue;
      const arr = draftIds(d);
      if (!arr.length) continue;                // pick-less drafts don't dilute pair rates either
      total++;
      for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
        const k = arr[i] < arr[j] ? arr[i] + "|" + arr[j] : arr[j] + "|" + arr[i];
        pc[k] = (pc[k] || 0) + 1;
      }
    }
    const nReal = total;                        // real (non-synthetic) rooms behind these rates
    total = total || 1;
    const fn = (cand) => {
      let pct = 0, withName = null;
      for (const r of (rosterIds || [])) {
        if (r === cand) continue;
        const k = cand < r ? cand + "|" + r : r + "|" + cand;
        const p = (pc[k] || 0) / total;
        if (p > pct) { pct = p; withName = (nameById && nameById[r]) || null; }
      }
      return { pct, with: withName ? withName.split(" ").slice(-1)[0] : null };
    };
    // Carried so the caller can gate on the PAIR sample specifically. It is not the same number as
    // the exposure sample once an import exists (imports feed exposure, never pairs) — gating pairs
    // on the exposure total made a 1-real-draft portfolio report its own roster as a 100% pair.
    fn.total = nReal;
    return fn;
  }

  // ---------- recompute + render ----------
  let lastRender = 0;
  // Stale-slate detector: Underdog's in-app room carousel can hop to a new draft (a real,
  // freshly-fetched `state.draft`) WITHOUT the page refetching /players+/appearances — the
  // interceptor only relays what the page itself fetches, so it silently keeps serving the
  // PREVIOUS room's player pool. Symptom (reported live, Jul 21 2026): pick number/turn is
  // correct (draft object is fresh) but roster reads 0/0/0/0 and the board looks untouched
  // (Gibbs/Bijan on top) — because none of your actual picks' appearance_ids exist in the
  // stale pool, so nothing resolves as drafted. A manual page refresh "fixes" it by forcing a
  // real refetch. Detect the same signature automatically instead of waiting for you to notice:
  // if the draft has picks logged but NONE of them resolve to a known appearance, the pool is
  // for the wrong room — reload once, automatically, rather than silently rendering nonsense.
  //
  // IMPORTANT (rewritten Jul 24 2026 after the first cut caused reload storms): "no pick resolves"
  // is ALSO the normal signature of a pool that simply hasn't loaded yet, so the detector must
  // never judge until it's looking at a real, fully-loaded slate, and must never act on a single
  // observation. The v1 detector did both — it fired mid-load and called location.reload(), which
  // (a) aborted Underdog's own SPA boot, making the SITE feel slow, and (b) re-armed on the fresh
  // load, where the 30s cooldown then suppressed the reload but ALSO hit the bare `return`, so no
  // panel rendered at all. That is precisely the reported "refresh the site, then refresh again to
  // see the tool" loop. Three rules now:
  //   1. only judge a pool that's actually loaded (a real NFL slate is hundreds of appearances),
  //   2. only act after the signature HOLDS for STALE_CONFIRM_MS (transient during load),
  //   3. prefer an in-page refetch of the slate; a full reload is the last resort, once per room.
  const MIN_POOL = 50;              // below this the slate is mid-load, not wrong — never judge it
  const STALE_CONFIRM_MS = 10000;   // signature must persist this long before we act
  const REFETCH_COOLDOWN_MS = 20000;
  // Persist diagnostics somewhere you can actually read them. Opening DevTools on a draft room
  // narrows the viewport past Underdog's desktop breakpoint ("Mobile web is coming soon"), which
  // hides the room — so the console is not a usable channel mid-draft. The options page is.
  // Keeps the last slate snapshot plus a short ring of stale-recovery events.
  // (The storage.onChanged listener above ignores this key, so this can't trigger a reload loop.)
  function saveDiag(diag, event) {
    try {
      chrome.storage.local.get("uddt_slatediag", (r) => {
        const cur = r.uddt_slatediag || {};
        const out = { diag: diag || cur.diag || null, events: (cur.events || []).slice(-9) };
        if (event) out.events.push({
          at: new Date().toISOString(), event,
          draft: (state.draft && (state.draft.id || state.draft.draft_id)) || state.draftId || null
        });
        chrome.storage.local.set({ uddt_slatediag: out });
      });
    } catch (_) {}
  }
  function poolLoaded() {
    return Array.isArray(state.players) && state.players.length >= MIN_POOL
        && Array.isArray(state.appearances) && state.appearances.length >= MIN_POOL;
  }
  function isStaleSlate(picks, apMap) {
    if (!poolLoaded()) return false;                           // still loading — not a wrong pool
    if (!picks || picks.length < 3) return false;              // too little signal early on
    const known = picks.filter((p) => apMap[p.appearance_id || p.appearanceId]).length;
    return known === 0;                                        // zero picks resolve => wrong pool
  }
  // The slate endpoints are slate-scoped, so re-pulling the URL we captured from the PREVIOUS room
  // would just hand back the same stale pool. If the fresh draft payload names its slate, splice
  // that id into the captured URL so we re-pull the RIGHT slate. No slate id on the payload => the
  // URL is returned unchanged and the refetch simply won't help; we fall through to reload.
  function slateOf(d) {
    if (!d) return null;
    return d.slate_id || d.slateId || (d.slate && d.slate.id) || null;
  }
  // Target the /slates/<id>/ path segment specifically. Confirmed live URL shape (Jul 24 2026):
  //   /v1/slates/<slate>/players?product=…&product_experience_id=<uuid>&state_config_id=<uuid>
  //   /v1/slates/<slate>/scoring_types/<uuid>/appearances?…
  // A bare "replace the first UUID" would work only by luck of ordering — these URLs carry FOUR
  // UUIDs (slate, scoring type, product experience, state config), and only the first is the slate.
  const SLATE_SEG = /(\/slates\/)[0-9a-f-]{36}(\/)/i;
  function retargetSlate(url) {
    const sid = slateOf(state.draft);
    if (!url || !sid || !SLATE_SEG.test(url)) return url;
    return url.replace(SLATE_SEG, "$1" + sid + "$2");
  }
  // Re-pull players+appearances in place. Costs two requests and leaves the page (and Underdog's
  // SPA state) alone — the whole point of not reloading. recompute() runs again on completion.
  function refetchSlate() {
    if (Date.now() - state.refetchAt < REFETCH_COOLDOWN_MS) return;
    state.refetchAt = Date.now();
    const pull = (url, key) => {
      if (!url) return Promise.resolve(false);
      return proxyFetch(retargetSlate(url))
        .then((j) => {
          const arr = j && (j[key] || j);
          if (Array.isArray(arr) && arr.length >= MIN_POOL) { state[key] = arr; return true; }
          return false;
        }).catch(() => false);
    };
    console.warn("[UDDT] stale player pool — re-pulling the slate in place (no page reload)");
    saveDiag(null, "re-pull attempted (slate=" + (slateOf(state.draft) || "unknown") + ")");
    Promise.all([pull(state.playersUrl, "players"), pull(state.appearancesUrl, "appearances")])
      .then(([a, b]) => {
        saveDiag(null, "re-pull result: players=" + a + " appearances=" + b);
        if (a || b) { state.staleSince = 0; recompute(); }
      });
  }
  // Absolute last resort, and hard-capped at ONE per draft id per tab session (not a rolling
  // cooldown — a rolling window let a permanently-stale room reload forever, every time it
  // expired). sessionStorage because location.reload() wipes in-memory flags.
  function reloadOncePerRoom() {
    const did = (state.draft && (state.draft.id || state.draft.draft_id)) || state.draftId || "?";
    const key = "uddt_stale_reload_" + did;
    if (sessionStorage.getItem(key)) return false;             // already spent this room's one shot
    sessionStorage.setItem(key, String(Date.now()));
    return true;
  }

  function recompute() {
    if (!state.draft || !state.players || !state.appearances || !window.UDDT_ENGINE) return;
    const parsed = parseDraft(); if (!parsed) return;
    // LOAD GATE. Never score a board against a pool that hasn't loaded. An empty or partial
    // appearances list resolves none of your picks, which renders as `0QB 0RB 0WR 0TE` with the
    // consensus top of the board (Gibbs/Bijan) sitting there untouched — i.e. THE ORIGINAL SYMPTOM
    // this whole thread started from. The guard above can't catch it: `[]` is truthy, so a mid-load
    // empty pool sails straight through.
    if (!poolLoaded()) { renderNotice("loading slate…"); return; }
    const apMap = {}; for (const a of state.appearances) apMap[a.id] = a;
    // One-shot slate diagnostic, logged the first time a real pool is loaded. Answers the one
    // assumption the in-place re-pull rests on and that can't be checked without a live browser:
    // does the draft payload actually name its slate, and what shape are the stats URLs?
    // picksResolved is the stale-slate signal itself (0 with picks logged => wrong pool).
    if (!state.loggedSlate && poolLoaded()) {
      state.loggedSlate = true;
      try {
        const d = {
          at: new Date().toISOString(),
          draftKeys: Object.keys(state.draft || {}),
          slateDetected: slateOf(state.draft),
          playersUrl: state.playersUrl, appearancesUrl: state.appearancesUrl,
          players: state.players.length, appearances: state.appearances.length,
          picks: parsed.picks.length,
          picksResolved: parsed.picks.filter((p) => apMap[p.appearance_id || p.appearanceId]).length
        };
        console.log("[UDDT] SLATEDIAG " + JSON.stringify(d));
        saveDiag(d);                       // also surfaced on the options page — DevTools narrows the
                                           // viewport past Underdog's desktop breakpoint, so the console
                                           // isn't usable while a draft room is open
      } catch (e) { console.log("[UDDT] SLATEDIAG err", String(e)); }
    }
    if (isStaleSlate(parsed.picks, apMap)) {
      // Escalate on a timer, never on first sight: mark when the signature started, sit quiet
      // through the confirm window (it clears itself on any normal load), then try the cheap
      // in-page refetch, and only reload the tab if that didn't take.
      if (!state.staleSince) state.staleSince = Date.now();
      const held = Date.now() - state.staleSince;
      if (held >= STALE_CONFIRM_MS) {
        // Give the in-flight refetch its full window to land before escalating — recompute() runs
        // every 6s off the draft poll, so a bare "has it been attempted?" test would reload the tab
        // while the re-pull was still in flight.
        if (state.refetchAt && Date.now() - state.refetchAt >= REFETCH_COOLDOWN_MS) {
          if (reloadOncePerRoom()) {
            console.warn("[UDDT] slate still stale after re-pull — reloading once");
            saveDiag(null, "re-pull did NOT fix it — full page reload (1 per room)");
            location.reload();
          } else {
            console.warn("[UDDT] slate stale and already reloaded once this room — not looping; refresh manually");
            saveDiag(null, "still stale after reload — stopped (no loop)");
          }
        } else refetchSlate();
      }
      // Always keep the panel on screen. The old bare `return` here is what left you with no tool
      // at all once the reload was suppressed — show what's happening instead of vanishing.
      renderNotice(held < STALE_CONFIRM_MS ? "loading slate…" : "slate out of sync — resyncing…");
      return;                                                  // board would be nonsense until the pool matches
    }
    state.staleSince = state.refetchAt = 0;                    // pool resolves — reset the escalation ladder
                                                               // (so a later, unrelated stale episode gets its
                                                               //  own refetch attempt before any reload)
    const byPlayer = {}; for (const p of state.players) byPlayer[p.id] = p;
    const byes = buildByeMap();
    const format = detectFormat();
    updateExposure(parsed, format);                                              // record this draft (format + names)
    state.rankings = activeRankings(format);                                      // per-format draft order
    // resolve any drafted player's canonical NFL team (for game-stack matching) via your CSV team col
    const ranksById = {}; if (state.rankings) for (const k in state.rankings) { const e = state.rankings[k]; if (e && e.id && e.team) ranksById[e.id] = e.team; }
    const playerCanon = (pid, name) => {
      let t = ranksById[pid];
      if (!t) { const nm = norm(name); const r = state.rankings && state.rankings[nm]; const p = state.projections && state.projections[nm]; t = (r && r.team) || (p && p.team) || null; }
      return canonTeam(t);
    };
    const myRoster = parsed.myAppe.map((aid) => {
      const a = apMap[aid], pl = a && byPlayer[a.player_id]; if (!pl) return null;
      const name = ((pl.first_name || "") + " " + (pl.last_name || "")).trim();
      const fp = state.projections && state.projections[norm(name)];
      // Per-game rate shown next to a player: prefer the file's own FPTS/G (or fpts/games)
      // over a flat /17 — projection sets typically build season totals on a ~15-game basis (injury-risk
      // discount, rest weeks), so /17 systematically understates a healthy week's expected output.
      const perGame = fp ? (fp.perGame != null ? fp.perGame : (fp.fpts != null ? fp.fpts / 17 : null)) : null;
      const games = fp && fp.games != null ? fp.games : null;
      const frontLoaded = FRONT_LOADED_LOW_G.has(norm(name));
      return { pos: pl.position_name, teamId: a.team_id, byeWeek: byes[a.team_id] || null, canon: playerCanon(a.player_id, name), last: pl.last_name || name, perGame, games, frontLoaded };
    }).filter(Boolean);
    const rosterByCanon = {};                                                     // canon team -> [your rostered players' last names]
    for (const r of myRoster) if (r.canon) (rosterByCanon[r.canon] = rosterByCanon[r.canon] || []).push(r.last);

    const picksMade = parsed.picks.length;
    const pMe = myNextPickNumber(parsed.myPos, parsed.podSize, picksMade);       // your upcoming pick (null once roster is full)
    const pNext = (pMe != null) ? myNextPickNumber(parsed.myPos, parsed.podSize, pMe) : null;  // your pick after that
    const nameById = {}; for (const p of state.players) nameById[p.id] = ((p.first_name || "") + " " + (p.last_name || "")).trim();
    const myRosterIds = parsed.myAppe.map((aid) => apMap[aid] && apMap[aid].player_id).filter(Boolean);
    const minDrafts = state.settings.minDrafts || 25;
    const expMaps = exposureMaps(format);
    const pairFn = pairExposureFn(myRosterIds, nameById);
    const poW = poWeeks(format);
    const available = buildPool(parsed, format);
    // Exposure is resolved NAME-FIRST, taking the larger of the id-keyed and name-keyed counts —
    // not "id, falling back to name only when the id is empty".
    //
    // That fallback silently broke once imports existed. Imported drafts carry synthetic ids
    // ("imp:<name>", since a summary CSV has no Underdog ids), so an imported player's count never
    // lands on his real player_id — only on the name key. As soon as he also appeared in ONE real
    // room drafted here, disp[realId] became non-null (1/40 = 2.5%) and the fallback was skipped,
    // showing 2% for a player the export correctly had at 18%. Undercounting exposure is the
    // dangerous direction: it silently disarms the cap that stops you over-owning a guy.
    //
    // max() rather than "prefer name" because both keys can be the complete one: legacy bare-array
    // entries recorded ids with no names and only count under the id.
    for (const a of available) {
      const k = "nm:" + norm(a.name);
      if (expMaps.disp[k] == null) continue;
      const best = (m) => Math.max(m[a.playerId] || 0, m[k] || 0);
      expMaps.disp[a.playerId] = best(expMaps.disp);
      expMaps.dispO[a.playerId] = best(expMaps.dispO);
      expMaps.dispF[a.playerId] = best(expMaps.dispF);
      expMaps.pen[a.playerId] = best(expMaps.pen);
    }
    // attach championship-week game-stack info per candidate (engine applies the boost + tag).
    if (poW && SCHED) {
      const hasQB = {}, hasPC = {};                                              // per opposing team I roster
      for (const r of myRoster) { if (!r.canon) continue; if (r.pos === "QB") hasQB[r.canon] = 1; if (r.pos === "WR" || r.pos === "TE") hasPC[r.canon] = 1; }
      for (const a of available) {
        if (!a.teamCanon || !SCHED[a.teamCanon]) continue;
        const sc = SCHED[a.teamCanon]; const gs = [];
        for (const w of poW) {
          const opp = sc[String(w)]; if (!opp) continue;
          const oc = opp.replace("@", "");
          if (oc !== a.teamCanon && rosterByCanon[oc]) {                          // you roster the opposing side = game stack
            const kind = (hasQB[oc] && hasPC[oc]) ? "qbgame" : "game";           // bring-back into a QB stack = bigger
            gs.push({ kind, partner: rosterByCanon[oc][0], week: w, oppSznRank: (state.vegasRank && state.vegasRank.szn ? state.vegasRank.szn[oc] : null) ?? null });
          }
        }
        // ALL matching weeks (a w16 match must not shadow a w17 one — the championship week).
        // Cap at 3, keeping QB-side stacks first.
        gs.sort((x, y) => (y.kind === "qbgame" ? 1 : 0) - (x.kind === "qbgame" ? 1 : 0));
        a.gs = gs.length ? gs.slice(0, 3).sort((x, y) => x.week - y.week) : null;
      }
    }
    // Positional runs: what the room has been taking over the last 10 picks (min 8 picks made).
    const runCounts = { QB: 0, RB: 0, WR: 0, TE: 0 };
    const lastPicks = parsed.picks.slice(-10);
    if (parsed.picks.length >= 8) {
      for (const pk of lastPicks) {
        const aid = pk.appearance_id || pk.appearanceId;
        const ap = aid && apMap[aid]; const pl = ap && byPlayer[ap.player_id];
        const ps = pl && pl.position_name;
        if (ps && runCounts[ps] != null) runCounts[ps]++;
      }
    }
    const ctx = {
      available, myRoster,
      pickNumber: parsed.pickNumber, picksMade,
      myPick: pMe, myFollowingPick: pNext,
      podSize: parsed.podSize, format,
      hasRanks: !!state.rankings,
      exposure: expMaps.disp, exposurePen: expMaps.pen,                           // max-of-both (penalty gating) / penalty map
      exposureO: expMaps.dispO, exposureF: expMaps.dispF,                         // the two lenses, shown separately on the chip
      expCounts: { total: expMaps.total, fmt: expMaps.totalFmt },                 // for the status line (drafts WITH picks)
      settings: state.settings,
      pairExposure: pairFn,
      pairCap: state.settings.pairCap || 0.25,
      pairActive: pairFn.total >= minDrafts,                                      // pair gate — REAL rooms only
      pairDrafts: pairFn.total,
      schedule: SCHED, rosterByCanon, poW,                                        // for the PO schedule line in render
      runs: runCounts, runWindow: lastPicks.length
    };
    const ranked = window.UDDT_ENGINE.rank(ctx);
    render(ranked, ctx, parsed);
  }

  // ---------- UI ----------
  function el(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
  let panel;
  // View state for the toolbar (position tab / ADP order / search). Session-only, resets per page.
  const view = { pos: null, sort: "score", q: "" };
  function ensurePanel() {
    // isConnected (not just a truthy `panel` var) — Underdog is an SPA whose room-to-room
    // navigation can swap out DOM subtrees without a page reload, orphaning the old panel node
    // while this script (and its `panel` variable) keeps running. A plain `if (panel) return`
    // kept returning that orphaned, invisible node forever — this was why the tool vanished on
    // every room change until a manual refresh. Rebuild whenever the node isn't actually on-page.
    if (panel && panel.isConnected) return panel;
    panel = el("div", "uddt-panel");
    panel.innerHTML = `<div class="uddt-head"><span class="uddt-title">Underdog Draft Monitor</span>
      <span class="uddt-fmt"></span><button class="uddt-min">_</button></div>
      <div class="uddt-sub"></div><div class="uddt-toolbar"></div><div class="uddt-body"></div>`;
    document.body.appendChild(panel);
    panel.querySelector(".uddt-min").onclick = () => panel.classList.toggle("uddt-collapsed");
    buildToolbar(panel.querySelector(".uddt-toolbar"));
    dragify(panel);
    return panel;
  }

  // UD-style position tabs (single-select; click the active one to go back to All), an ADP-order
  // toggle (see the room's market order with the tool's rank badge on every row), and a search box
  // (find any player — his tags/exposure/stacks — no matter how deep he sits in the list).
  function buildToolbar(bar) {
    for (const [label, val] of [["All", null], ["QB", "QB"], ["RB", "RB"], ["WR", "WR"], ["TE", "TE"]]) {
      const b = el("button", "uddt-chipbtn" + (val ? " " + POSCLR[val] : ""), label);
      b.dataset.pos = val || "";
      b.onclick = () => { view.pos = (view.pos === val ? null : val); syncToolbar(); forceRender(); };
      bar.appendChild(b);
    }
    const adpB = el("button", "uddt-chipbtn uddt-adpbtn", "ADP");
    adpB.title = "order by market ADP instead of your rankings";
    adpB.onclick = () => { view.sort = (view.sort === "adp") ? "score" : "adp"; syncToolbar(); forceRender(); };
    bar.appendChild(adpB);
    const inp = document.createElement("input");
    inp.className = "uddt-search"; inp.type = "text"; inp.placeholder = "find player…";
    inp.addEventListener("input", () => { view.q = inp.value; forceRender(); });
    inp.addEventListener("keydown", (e) => e.stopPropagation());   // don't leak keys to the UD page
    bar.appendChild(inp);
    syncToolbar();
  }
  function syncToolbar() {
    if (!panel) return;
    panel.querySelectorAll(".uddt-chipbtn[data-pos]").forEach((b) => {
      b.classList.toggle("active", (b.dataset.pos || null) === (view.pos || null));
    });
    panel.querySelector(".uddt-adpbtn").classList.toggle("active", view.sort === "adp");
  }
  // Keep the tool visible while the slate is loading or resyncing. render() can't run (the board
  // would be wrong), but silently drawing nothing reads to you as "the extension is broken" and
  // sends you to a manual refresh — say what's going on instead.
  function renderNotice(msg) {
    const p = ensurePanel();
    p.querySelector(".uddt-sub").textContent = msg;
    const body = p.querySelector(".uddt-body");
    body.innerHTML = ""; body.appendChild(el("div", "uddt-empty", msg));
  }
  function forceRender() {
    if (!state.lastView) return;
    lastRender = 0;                                     // bypass the 250ms data-render throttle
    render(state.lastView.ranked, state.lastView.ctx, state.lastView.parsed);
  }

  // Make the panel draggable by its header; position persists across drafts (chrome.storage).
  function applyPos(p, pos) {
    if (!pos) return;
    p.style.left = pos.left + "px"; p.style.top = pos.top + "px";
    p.style.right = "auto"; p.style.bottom = "auto";
  }
  function dragify(p) {
    chrome.storage.local.get("uddt_pos", (r) => applyPos(p, r.uddt_pos));
    const head = p.querySelector(".uddt-head");
    head.addEventListener("mousedown", (e) => {
      if (e.target.closest(".uddt-min")) return;          // don't drag when clicking minimize
      e.preventDefault();
      const r = p.getBoundingClientRect();
      const offX = e.clientX - r.left, offY = e.clientY - r.top;
      const move = (ev) => {
        const left = Math.max(0, Math.min(window.innerWidth - 40, ev.clientX - offX));
        const top = Math.max(0, Math.min(window.innerHeight - 24, ev.clientY - offY));
        p.style.left = left + "px"; p.style.top = top + "px"; p.style.right = "auto"; p.style.bottom = "auto";
      };
      const up = () => {
        document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up);
        const r2 = p.getBoundingClientRect();
        chrome.storage.local.set({ uddt_pos: { left: Math.round(r2.left), top: Math.round(r2.top) } });
      };
      document.addEventListener("mousemove", move); document.addEventListener("mouseup", up);
    });
  }
  const POSCLR = { QB: "qb", RB: "rb", WR: "wr", TE: "te" };
  function render(ranked, ctx, parsed) {
    state.lastView = { ranked, ctx, parsed };           // cached so toolbar clicks re-render instantly
    if (Date.now() - lastRender < 250) return; lastRender = Date.now();
    ensurePanel();
    const prof = window.UDDT_ENGINE.PROFILES[ctx.format] || {};
    panel.querySelector(".uddt-fmt").textContent = prof.short || prof.label || ctx.format;
    const c = { QB: 0, RB: 0, WR: 0, TE: 0 }; ctx.myRoster.forEach((p) => c[p.pos]++);
    const pod = parsed.podSize || 12;
    const rc = (n) => { const r = Math.ceil(n / pod); return r + "." + String(n - (r - 1) * pod).padStart(2, "0"); };
    // myNextPickNumber/myFollowingPick are null once you've made all ROSTER (18) picks — no more
    // rounds exist, so there's nothing to show a gap or "your next" pick for.
    const picksAway = (ctx.myFollowingPick != null && ctx.pickNumber != null)
      ? (ctx.myFollowingPick - ctx.pickNumber) : null;
    // How many picks until you're up. The gap above is the one AFTER your current pick, which is
    // the useful number while you're on the clock; while you're waiting, this is.
    const untilMine = (ctx.myPick != null && ctx.pickNumber != null && ctx.myPick > ctx.pickNumber)
      ? (ctx.myPick - ctx.pickNumber) : null;
    const doneDrafting = ctx.myPick == null;
    const turn = parsed.isMyTurn ? `🟢 YOUR PICK ${rc(ctx.pickNumber)}${picksAway != null ? ` • next pick in ${picksAway}` : ""}`
      : doneDrafting ? `on clock: ${parsed.onClockName || "?"} • your draft is complete (${ROSTER}/${ROSTER})`
      : `on clock: ${parsed.onClockName || "?"} • your next ${ctx.myPick ? rc(ctx.myPick) : "~?"}${untilMine != null ? ` (in ${untilMine})` : ""}`;
    const nD = (ctx.expCounts && ctx.expCounts.total) || 0;
    const nF = (ctx.expCounts && ctx.expCounts.fmt) || 0;
    const rs = state.roomSave;
    const roomNote = rs ? (rs.ok ? `✓ ${rs.n} picks saved` : `⚠ NOT SAVED: ${rs.why}`) : "…";
    // Lean status: turn / roster / exposure+save. Data-health details only surface when WRONG —
    // no rankings loaded for this format, or username missing (per user: the healthy-state
    // numbers are known and just noise).
    const warn = [];
    if (!parsed.myPos) warn.push("set username in options");
    if (!state.rankings) warn.push("no rankings loaded — ranking by UD ADP");
    panel.querySelector(".uddt-sub").innerHTML =
      `<b>${turn}</b><br>roster ${c.QB}QB ${c.RB}RB ${c.WR}WR ${c.TE}TE (${ctx.myRoster.length}/18)` +
      `<br><span style="color:#7f8794">exposure: ${nD} drafts (${nF} this format) · this room: </span>` +
      `<span style="color:${rs && !rs.ok ? "#b8410f" : "#7f8794"}">${roomNote}</span>` +
      (warn.length ? `<br><span style="color:#b8410f">⚠ ${warn.join(" · ")}</span>` : "");
    const body = panel.querySelector(".uddt-body"); body.innerHTML = "";
    // Toolbar view: position tab / search filter the FULL ranked list (the WR tab shows the top-30
    // WRs, not just the WRs who cracked the overall top-30); ADP order re-sorts by market ADP.
    // Every row keeps its OVERALL tool rank badge, so "where does the tool rank this guy" is always
    // answered regardless of view.
    ranked.forEach((p, i) => { p._rk = i + 1; });
    let shown = ranked;
    if (view.pos) shown = shown.filter((p) => p.pos === view.pos);
    const q = norm(view.q || "");
    if (q) shown = shown.filter((p) => norm(p.name).includes(q));
    if (view.sort === "adp") shown = [...shown].sort((a, b) => ((a.adp == null) - (b.adp == null)) || (a.adp - b.adp));
    if (!shown.length) body.appendChild(el("div", "uddt-empty", "no available players match"));
    shown.slice(0, 30).forEach((p) => {
      const row = el("div", "uddt-row " + (POSCLR[p.pos] || ""));
      const main = el("div", "uddt-main");
      main.appendChild(el("span", "uddt-rank", p._rk + "."));
      main.appendChild(el("span", "uddt-name", p.name));
      // your exposure to this player, ALWAYS visible when nonzero: "F <this format> · O <overall>".
      // Color keys off the max of the two — amber at 75% of cap, red at cap — independent of
      // whether the penalty is active yet.
      if (p.expPct > 0) {
        const cap = (state.settings.exposureCap || 0.40);
        const cls = p.expPct >= cap ? " hot" : p.expPct >= cap * 0.75 ? " warm" : "";
        main.appendChild(el("span", "uddt-exp" + cls,
          "F " + Math.round((p.expF || 0) * 100) + "% · O " + Math.round((p.expO || 0) * 100) + "%"));
      }
      main.appendChild(el("span", "uddt-meta", `${p.pos} • ADP ${p.adp != null ? p.adp : "-"}${p.byeWeek ? " • bye " + p.byeWeek : ""} • ${p.proj != null ? Math.round(p.proj) + "pt" : "—"}`));
      row.appendChild(main);
      // Vegas implied totals (firstdown.studio) + rank/32. W1 matters only for the Eliminator
      // (single-elim, Week 1 is huge); season-long shows for every format. Purely visual.
      const vparts = [];
      if (ctx.format === "eliminator" && p.w1Total != null) vparts.push("W1 " + p.w1Total + (p.w1Rank ? " #" + p.w1Rank : ""));
      if (p.sznTotal != null) vparts.push("Szn " + p.sznTotal + (p.sznRank ? " #" + p.sznRank : ""));
      if (vparts.length) { const v = el("div", "uddt-vegas"); v.textContent = vparts.join("   ·   "); row.appendChild(v); }
      // Playoff-schedule line for BBM/Sprint (the GAME-STACK boost + tag are applied in the engine).
      // Each week gets its own color for readability.
      if (ctx.poW && ctx.schedule && p.teamCanon) {
        const sc = ctx.schedule[p.teamCanon] || {};
        const wks = [15, 16, 17].filter((w) => sc[String(w)]);
        if (wks.length) {
          const e = el("div", "uddt-po"); e.appendChild(el("span", "", "PO "));
          wks.forEach((w) => {
            e.appendChild(el("span", "uddt-po" + w, "w" + w + ":" + abbrev(sc[String(w)])));
            e.appendChild(document.createTextNode("  "));
          });
          row.appendChild(e);
        }
      }
      if (p.tags && p.tags.length) {
        const tg = el("div", "uddt-tags");
        p.tags.forEach((t) => {
          const cls = /stack/i.test(t) ? " good"                         // a stack is deliberate → read as good
            : /MAX|REACH|BYE|pair|gone|MAY NOT/i.test(t) ? " warn"
            : /VALUE|MUST/.test(t) ? " good" : "";
          tg.appendChild(el("span", "uddt-tag" + cls, t));
        });
        row.appendChild(tg);
      }
      body.appendChild(row);
    });
  }

  // ---------- poll draft for live updates ----------
  // Underdog pushes picks over a transport the interceptor does not wrap (it hooks fetch + XHR
  // only), so in a FAST draft this poll is the sole source of new picks. Two consequences:
  //
  //  1. A fixed 6s is fine for a slow draft and much too slow when picks land every few seconds —
  //     the board keeps offering players who are already gone. Rather than key off a clock field
  //     whose shape isn't confirmed, measure the room itself: observed seconds-per-pick, smoothed,
  //     polled at about half that.
  //  2. Chrome intensively throttles timers in tabs hidden beyond ~5 minutes, capping them near
  //     once a minute. Multi-tabling several rooms means every tab you aren't watching goes stale,
  //     so becoming visible has to refetch immediately instead of waiting for the next tick.
  const POLL_MIN = 1500, POLL_MAX = 8000, POLL_COLD = 5000, POLL_HIDDEN = 20000;
  // Push is now wired (Pusher, `pick_made` on `draft-<id>`), so the poll stops being the primary
  // source and becomes the safety net: while frames keep arriving it idles at POLL_SAFETY, and if
  // the socket dies it reverts to pace-based polling within PUSH_TRUST. That fallback has to stay —
  // the socket reconnects constantly, and a dropped frame during a reconnect must not freeze the board.
  const PUSH_TRUST = 60000, POLL_SAFETY = 15000;
  let pollTimer = null, pollInFlight = false, pushPending = false;

  // A push while a fetch is already running must not be dropped — that fetch may have been issued
  // before the pick landed, so it can come back one pick stale. Remember it and re-poll on landing.
  function pushKick() {
    if (pollInFlight) { pushPending = true; return; }
    pollDraft();
  }

  // Seconds-per-pick, EMA. Bounded below by how often we look, which is self-correcting: seeing 6
  // picks land in one 6s window reads as 1s/pick and pulls the next poll in.
  function notePicks(n) {
    const p = state.pace;
    if (n == null) return;
    if (p.n == null || n < p.n) { p.n = n; p.at = Date.now(); return; }   // first sight, or a new room
    if (n > p.n) {
      const per = (Date.now() - p.at) / 1000 / (n - p.n);
      p.ema = p.ema == null ? per : p.ema * 0.6 + per * 0.4;
      p.n = n; p.at = Date.now();
    }
  }
  function pollDelay() {
    if (document.hidden) return POLL_HIDDEN;         // polite while multi-tabling (Chrome slows it further anyway)
    if (Date.now() - state.lastPush < PUSH_TRUST) return POLL_SAFETY;   // push is live; stop hammering
    if (state.pace.ema == null) return POLL_COLD;
    return Math.max(POLL_MIN, Math.min(POLL_MAX, state.pace.ema * 500));
  }
  function pollDraft() {
    if (pollInFlight || !state.authReady || !state.draftUrl) return;
    pollInFlight = true;
    proxyFetch(state.draftUrl)
      .then((j) => {
        if (j) {
          state.draft = j.draft || j;
          notePicks(((state.draft.picks || state.draft.draft_picks) || []).length);
          recompute();
        }
      })
      .catch(() => {})
      .then(() => {
        pollInFlight = false;
        if (pushPending) { pushPending = false; pollDraft(); }
      });
  }
  function schedulePoll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => { pollDraft(); schedulePoll(); }, pollDelay());
  }
  schedulePoll();
  // Switching to a room must show that room's real state, not whatever the throttled timer last
  // managed to fetch. This is the whole difference between multi-tabling working and not.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { schedulePoll(); return; }
    pollDraft();
    schedulePoll();
  });

  loadStore();
  requestVegas();   // pull/refresh Vegas implied totals (background worker; cached + only if stale)
  console.log("[UDDT] content script ready, draftId=", state.draftId);
})();
