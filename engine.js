// engine.js — ordering + tagging for the draft board.
//
// DESIGN RULE, deliberately: this file never re-ranks your board. Players come back in the order of
// the rankings YOU uploaded, and everything else is a label describing something observable about
// the draft — who you already roster, who shares a bye, who's on the other side of a playoff-week
// game, how the room is drafting. Nothing here encodes an opinion about which player is better.
//
// That's a product decision, not a limitation. A tool that quietly reorders your board is only
// useful if you trust whatever is doing the reordering; a tool that shows you facts is useful
// immediately, and you stay the one making the pick. Every tag below is something you could verify
// by hand from the draft page — it just saves you doing it in eight seconds under a pick clock.
//
// If you want to add your own scoring, `rank()` is the single place to do it: sort `out` by whatever
// you like before returning. The renderer doesn't care how the list got ordered.
(function () {
  const ROSTER_SIZE = 18;
  const MINS = { QB: 1, RB: 2, WR: 3, TE: 1 };     // Underdog roster legality (contest rules, not strategy)

  // Display labels only — no per-format levers, because nothing here is weighted by format.
  const PROFILES = {
    eliminator:      { label: "Eliminator",      short: "ELIM" },
    bbm:             { label: "Best Ball Mania", short: "BBM" },
    weekly_winners:  { label: "Weekly Winners",  short: "WW" },
    sprint:          { label: "Frenchie Sprint", short: "SPRINT" }
  };

  // How far a player must sit from the current pick before it's worth saying anything. Flat and
  // arbitrary on purpose — pick whatever number stops being noise for you. (ADP scatter does widen
  // later in a draft, so if you want this to scale by round, that's the knob to turn.)
  const ADP_GAP = 5;
  const RUN_MIN = 3;                               // picks at one position (out of the last ~10) before it reads as a run

  function rank(ctx) {
    const counts = { QB: 0, RB: 0, WR: 0, TE: 0 };
    (ctx.myRoster || []).forEach((p) => { if (counts[p.pos] != null) counts[p.pos]++; });
    const picksLeft = ROSTER_SIZE - (ctx.myRoster ? ctx.myRoster.length : 0);

    // Positions that roster legality will force you into if you keep ignoring them. This is the one
    // "must" in the file and it isn't advice — it's the contest's own minimums (1 QB, 2 RB, 3 WR,
    // 1 TE). Underdog will auto-pick them for you otherwise.
    const unmet = {}; let unmetTotal = 0;
    for (const pos of Object.keys(MINS)) { const u = Math.max(0, MINS[pos] - counts[pos]); unmet[pos] = u; unmetTotal += u; }
    const mustFillNow = new Set();
    for (const pos of Object.keys(unmet)) if (unmet[pos] > 0 && picksLeft <= unmetTotal) mustFillNow.add(pos);

    // Roster aggregates, used only to describe overlap — never to penalise it.
    const byeCount = {}, myTeamCount = {};
    (ctx.myRoster || []).forEach((p) => {
      if (p.byeWeek) byeCount[p.byeWeek] = (byeCount[p.byeWeek] || 0) + 1;
      if (p.teamId) myTeamCount[p.teamId] = (myTeamCount[p.teamId] || 0) + 1;
    });
    const myQbTeams = new Set((ctx.myRoster || []).filter((p) => p.pos === "QB" && p.teamId).map((p) => p.teamId));
    const myPcTeams = new Set((ctx.myRoster || []).filter((p) => (p.pos === "WR" || p.pos === "TE") && p.teamId).map((p) => p.teamId));
    const myRbTeams = new Set((ctx.myRoster || []).filter((p) => p.pos === "RB" && p.teamId).map((p) => p.teamId));

    const here = ctx.pickNumber || 0;
    const next = ctx.myFollowingPick || null;
    const cap = (ctx.settings && ctx.settings.exposureCap) || 0.40;

    const out = [];
    for (const a of ctx.available || []) {
      const tags = [];
      // Board position = YOUR rank. UD's ADP is only a fallback for players you didn't rank, so an
      // unranked player sorts where the field has him rather than vanishing to the bottom.
      const pos = a.userRankPos != null ? a.userRankPos : (a.adp != null ? a.adp : 9999);
      if (ctx.hasRanks && a.userRankPos == null) tags.push("no rank");

      if (mustFillNow.has(a.pos)) tags.push("MUST-FILL " + a.pos);

      // Where he sits versus the field, at this pick. Purely descriptive: a gap is a fact about ADP,
      // not a recommendation to take him.
      if (a.adp != null && here) {
        const delta = a.adp - here;                       // + = the field has him going later
        if (delta >= ADP_GAP) tags.push("VALUE " + Math.round(delta));
        else if (delta <= -ADP_GAP) tags.push("REACH " + Math.round(-delta));
      }
      // Whether the field's ADP says he'd survive until you're back on the clock.
      if (a.adp != null && next && a.adp > next) tags.push("likely back");

      // What the room has been doing — k of the last N picks at this position. Only worth saying
      // when it's actually a cluster; 2 of 10 is just a draft happening.
      const run = ctx.runs ? ctx.runs[a.pos] : null;
      if (run != null && run >= RUN_MIN) tags.push("RUN " + a.pos + " " + run + "/" + (ctx.runWindow || 10));

      // Bye overlap: how many players you already roster are off the same week. Teammates are
      // excluded because they share a bye by definition and the TEAMMATE tag already says so.
      if (a.byeWeek) {
        const nonTeammate = Math.max(0, (byeCount[a.byeWeek] || 0) - (myTeamCount[a.teamId] || 0));
        if (nonTeammate > 0) tags.push("BYE wk" + a.byeWeek + ": you have " + nonTeammate);
      }

      // Teammate relationships, named rather than scored. Which of these you actually want is
      // exactly the kind of judgement this build leaves to you.
      if (a.teamId && (myTeamCount[a.teamId] || 0) >= 1) {
        const isPC = a.pos === "WR" || a.pos === "TE", isQB = a.pos === "QB", isRB = a.pos === "RB";
        const hasQB = myQbTeams.has(a.teamId), hasPC = myPcTeams.has(a.teamId), hasRB = myRbTeams.has(a.teamId);
        let rel = "TEAMMATE×" + myTeamCount[a.teamId];
        if ((isPC && hasQB) || (isQB && hasPC)) rel = "QB-STACK";
        else if (isRB && hasRB) rel = "RB+RB";
        tags.push(rel);
      }

      // Championship-week bring-backs: drafting him would put you on BOTH sides of a week 15-17
      // game with someone you already roster. content.js builds a.gs from the bundled schedule.
      if (a.gs && a.gs.length) {
        tags.push("GAME-STACK " + a.gs.map((g) => "w" + g.week + " " + g.partner).join(", "));
      }

      // Your own exposure across every draft this tool has watched. Shown as a chip next to the
      // name; the tag only appears once you're at the cap you set yourself. Still no score change —
      // being at 45% on someone is information, and whether that's a problem is your call.
      const exp = (ctx.exposure && ctx.exposure[a.playerId]) || 0;
      const expO = (ctx.exposureO && ctx.exposureO[a.playerId]) || 0;   // portfolio-wide
      const expF = (ctx.exposureF && ctx.exposureF[a.playerId]) || 0;   // this format only
      if (exp >= cap) tags.push("MAX EXP " + Math.round(exp * 100) + "%");

      // Pair exposure: how often this player already shares a team with someone on THIS roster.
      // Rooms rebuilt from a CSV import carry no co-occurrence, so this only counts real rooms —
      // and the room count rides along, because "100% (1 room)" is a coin flip, not a pattern.
      if (ctx.pairExposure) {
        const pe = ctx.pairExposure(a.playerId);
        if (pe && pe.pct >= (ctx.pairCap || 0.25) * 0.75) {
          const n = ctx.pairDrafts || 0;
          tags.push("pair " + Math.round(pe.pct * 100) + "%" + (pe.with ? " " + pe.with : "") + ` (${n} room${n === 1 ? "" : "s"})`);
        }
      }

      out.push({ ...a, score: -pos, tags, expPct: exp, expO, expF });
    }
    // Your rankings, in your order. That's the whole ordering rule.
    out.sort((x, y) => y.score - x.score);
    return out;
  }

  window.UDDT_ENGINE = { rank, PROFILES, MINS, ROSTER_SIZE };
})();
