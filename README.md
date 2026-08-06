# Underdog Draft Monitor

A read-only overlay for Underdog best ball drafts. It puts your own rankings, your portfolio
exposure, playoff-week stacks, Vegas implied totals and bye overlap on screen next to the draft
board, so you can see them without a second monitor and a spreadsheet.

**It never drafts for you, and it never reorders your board.** You click every pick.

## What it actually does

The board shows the available players **in the order of the rankings you upload** — not an order the
tool invented. Everything else is a label describing something observable about the draft:

| tag | meaning |
|---|---|
| `F 22% · O 15%` | your exposure to this player — this format, and across your whole portfolio |
| `MAX EXP 41%` | you're at the exposure cap you set |
| `pair 30% Chase (12 rooms)` | how often he already shares a team with someone on this roster |
| `TEAMMATE×2` / `QB-STACK` / `RB+RB` | he's on a team you already have players from |
| `GAME-STACK w16 Taylor` | drafting him puts you on **both sides** of a week 15–17 game |
| `PO w15:KC w16:DAL w17:PHI` | his championship-week opponents |
| `BYE wk7: you have 3` | non-teammate bye overlap with your roster |
| `VALUE 8` / `REACH 6` | he's going later/earlier than the field's ADP, at this pick |
| `likely back` | ADP says he'd survive until your next pick |
| `RUN RB 4/10` | 4 of the room's last 10 picks were RBs |
| `MUST-FILL TE` | roster legality will force this position soon |
| `W1 26.5 #4 · Szn 26.1 #3` | Vegas implied team total, with rank out of 32 |

The header carries your current pick, your next slot, and how many picks until you're up.

Every one of those is a fact you could verify by hand from the draft page. The tool just saves you
doing it in eight seconds under a pick clock.

**There is deliberately no scoring model.** No "take this player" nudges, no hidden weights, no
opinion about roster construction. If you want that, `rank()` in [engine.js](engine.js) is the one
place to add it — sort the list however you like before returning it, and the renderer won't care.

## Install

1. Download or clone this repo
2. Chrome → `chrome://extensions`
3. Turn on **Developer mode** (top right)
4. **Load unpacked** → select this folder
5. Open a draft at `app.underdogsports.com/draft/...` — the panel appears top-right

The panel is draggable by its title bar and remembers where you put it.

## Setup

Open the options page (`chrome://extensions` → Underdog Draft Monitor → Details → Extension
options). At minimum you need **your username** and **one set of rankings**.

**Username** — required. Underdog's draft payload identifies you by user id, and the id in your auth
token is an Auth0 id that doesn't match it, so your username is the reliable anchor for working out
which picks are yours. Without it the tool can't tell your roster from anyone else's.

**Rankings** — paste or upload a CSV per format (or use **All formats** as a fallback). The row
order *is* the ranking: row 1 is your #1. Any `overall`/`adp` column is ignored, because row order is
unambiguous and exported boards frequently carry stale or broken rank columns.

Required column: `name` (or `firstName` + `lastName`).
Strongly recommended: `team` — the Vegas totals and playoff-stack features join on it, and go dark
without it. Optional: `id` (Underdog's player id) for an exact join instead of a name match.

See [sample-rankings.csv](sample-rankings.csv).

**Projections** (optional) — a CSV with `name` and `fpts`. Displayed next to each player; never used
to reorder anything. If the file has `FPTS/G` or a games column, that per-game rate is used as-is
rather than dividing by 17, since most projection sets are built on a ~15-game basis.

**Google Sheets sync** (optional) — File → Share → Publish to web → CSV, then paste the URL. Pulled
every 30 minutes and on demand; hot-reloads mid-draft. A configured URL overwrites pasted rankings
for that format on every pull.

**Exposure cap** (optional) — default 40%. Only controls when the `MAX EXP` label appears.

## Exposure across drafts

Exposure accumulates from every draft you open with the extension running, so if you run it on all
of them it's effectively your whole portfolio.

**Denominators are per player, not one portfolio total.** This matters more than it sounds. Dividing
everyone by "rooms with any picks" is only correct once those rooms have finished — with drafts in
flight it badly understates everything, because the numerator only counts picks already made while
the denominator is already at full strength. A portfolio of 99 rooms where 66 average 7 picks
deflates every exposure by ~70%, and your cap silently stops firing.

So each player is measured against the rooms that have actually had a chance to draft him: a room
that's completed *k* rounds has seen roughly the top *k*×12 of the board, and counts toward a
player's denominator once it reaches his board rank. Early-round players are measured against nearly
every room, deep players against only the deep ones, and rooms enter each player's denominator as
they fill.

**Moving machines.** Exposure lives in `chrome.storage.local`, which is per-browser-profile and
doesn't travel. Use **Download exposures CSV** on the old machine and **Import exposures CSV** on the
new one. The import rebuilds synthetic drafts reproducing every player's counts. What a per-player
summary can't carry is *which players shared a draft*, so imported rooms are flagged and skipped by
pair exposure — that side rebuilds from rooms you draft going forward.

## Notes and limits

- **Fast drafts.** Picks arrive over Pusher (`pick_made` on `draft-<id>`). The extension listens and
  refetches on each frame, with a polling fallback that idles at 15s while frames arrive and reverts
  to pace-based polling if the socket goes quiet — it reconnects often, and a dropped frame must not
  freeze the board.
- **Multi-tabling.** Hidden tabs back off to 20s and refetch immediately on becoming visible, since
  Chrome throttles timers in tabs hidden beyond ~5 minutes.
- **The 2026 schedule is bundled** in `schedule.js` for the playoff-stack features. It needs
  regenerating each season.
- **Vegas totals** come from firstdown.studio, cached and refreshed when stale.
- **Your auth token never leaves the page's own context.** `postMessage` delivers to every listener
  on the page, including third-party scripts, so the token stays inside `interceptor.js` and the
  content script asks it to make requests instead. Those requests are allowlisted to Underdog's own
  API hosts. See the security note at the top of [interceptor.js](interceptor.js).
- The tool reads only through your own logged-in session and makes no writes of any kind. Even so,
  you are responsible for your own compliance with Underdog's terms of service.

## Files

| file | role |
|---|---|
| `interceptor.js` | MAIN-world capture + authenticated fetch proxy |
| `content.js` | orchestrator and overlay UI |
| `engine.js` | ordering + tagging (**no scoring** — the place to add your own) |
| `parser.js` | CSV parsing, shared by the options page and the background worker |
| `background.js` | Vegas totals, Google Sheets sync |
| `schedule.js` | bundled NFL schedule for playoff-week stacks |
| `options.*`, `overlay.css` | settings page and theme |

## Licence

MIT — see [LICENSE](LICENSE). Not affiliated with, endorsed by, or connected to Underdog Fantasy.
