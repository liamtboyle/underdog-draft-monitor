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
| `W1 26.5 #4 · Szn 26.1 #3` | Vegas implied team total, with rank out of 32 (W1 in Eliminator only) |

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

**Projections** (optional) — a CSV with `name` and `fpts`. `pos`, `team`, `bye`, `GP` and `FPTS/G`
are used when present. Displayed next to each player; never used to reorder anything. If the file
carries a per-game rate or a games count, that's used as-is rather than dividing by 17, since
projection sets usually build season totals on a ~15-game basis. A two-row header (group labels
sitting above the real column names) is detected and handled.

**Google Sheets sync** (optional) — File → Share → Publish to web → CSV, then paste the URL. Pulled
every 30 minutes and on demand; hot-reloads mid-draft. A configured URL overwrites pasted rankings
for that format on every pull.

**Exposure cap** (optional) — default 40%. Only controls when the `MAX EXP` label appears.

**Formats.** Eliminator and standard best-ball tournaments (Mania, Poodle, Puppy…) are supported.
Auto-detect recognises Eliminator by name and treats everything else as a best-ball tournament; the
override is there when you want to force it. Vegas **Week 1** totals show in the Eliminator only —
one week decides the round there, whereas a season-long format cares about the season number.

## Tracking your exposure

Every draft you open with the extension running is recorded, so if you run it on all of them your
exposure becomes a live picture of your whole portfolio. It shows on each player as
`F 22% · O 15%` — this format, and overall.

### Loading a portfolio you already have

Exposure lives in `chrome.storage.local`, which is per-browser-profile, so it doesn't travel on its
own — a new browser, a new profile or a second machine all start empty. **Import exposures** on the
options page takes either of two files and works out which it's looking at.

**1. Underdog's own picks export — preferred.** One row per pick, with columns like `Pick Number`,
`First Name`, `Last Name`, `Draft`, `Tournament Title`. It's the better file by a distance, because
it carries the real draft id for every pick:

- rooms are keyed by Underdog's own draft id — the same key live recording uses — so a draft that's
  both in the file and recorded here **dedupes itself** instead of being counted twice
- **pair exposure works**, because which players shared a roster is actually in the file
- completion is real, so every counting mode is exact rather than reconstructed
- re-importing the same file changes nothing

**Underdog exports one file per slate** — season drafts and Eliminator drafts download separately.
There is no separate upload box for each: the format is read from each row's tournament title
(`The Eliminator` → Eliminator, `The Poodle` / `The Puppy` / `Mania` → best-ball tournament), so
import them one after another and they accumulate. Importing one slate supersedes only that slate's
history, and re-importing the same file changes nothing.

Verified on a real pair of exports: season → 25 rooms (`bbm`), then Eliminator → +14 rooms
(`eliminator`), 39 total; re-importing the season file afterwards updates its 25 in place and leaves
the Eliminator rooms alone.

**2. This tool's own exposures CSV** — the one the download button produces. A per-player summary:
counts come back exactly, but *which players shared a draft* isn't in it and can't be recovered, so
those rooms are excluded from pair exposure until you draft here again. If you later import the
Underdog export for the same format, it supersedes these automatically.

**Import first, then draft.** The imported portfolio becomes your starting numbers, and every draft
you open afterwards stacks on top of it live — so the percentages you see mid-draft already include
your history rather than treating today's room as your whole portfolio.

### How exposure is counted

"What percentage of my teams have this player?" has more than one honest answer while drafts are
still running. A room you're 6 picks into counts fully in the denominator but has barely filled any
rosters, so every number reads low — and a cap can quietly stop firing. With 99 rooms of which 66
average 7 picks, exposures land roughly 70% below where they'll settle.

There's no single right fix, so it's a setting. It changes the panel and the exported CSV, never the
stored data, so switching back and forth costs nothing.

| mode | denominator | good for |
|---|---|---|
| **When a draft has reached that player** *(default)* | rooms deep enough to have seen him — a room *k* rounds in has seen ~the top *k*×12 | live drafting; stays accurate with rooms open |
| **Only when a draft is finished** | completed rooms only, both sides | exact and easy to explain; ignores everything on the clock |
| **Every draft with at least one pick** | all rooms with picks | simplest, what most tools do; understates while drafts are open |
| **Draft equivalents** | total picks made ÷ 18 | one number for everyone; biased toward early-round players |

Worked example, same portfolio (99 rooms: 33 finished, 66 in progress), for players you've drafted
3–4 times each:

| board rank | every draft | finished only | equivalents | reached him |
|---|---|---|---|---|
| 3 | 3.0% | 3.0% | 5.2% | 3.0% |
| 90 | 4.0% | 12.1% | 6.9% | 7.3% |
| 199 | 3.0% | 0% | 5.2% | 9.1% |

An early-round player barely moves — nearly every room reached him under any rule. A deep player
swings a lot, because most rooms never got that far.

### The exported CSV

`drafts`, `<format>_n` and `<format>_rooms` are always **raw counts over every room with picks**,
whatever mode is selected — that's what the importer reads, so a portfolio survives a mode change
intact. Only `*_pct` and `*_den` follow the selected mode, and a `mode` column records which one
produced them. (So in "finished only" mode a player can legitimately show `drafts 3` and `0%`, if
all three of those rooms are still in progress.)

## Notes and limits

- **Fast drafts.** Picks arrive over Pusher (`pick_made` on `draft-<id>`). The extension listens and
  refetches on each frame, with a polling fallback that idles at 15s while frames arrive and reverts
  to pace-based polling if the socket goes quiet — it reconnects often, and a dropped frame must not
  freeze the board.
- **Multi-tabling.** Hidden tabs back off to 20s and refetch immediately on becoming visible, since
  Chrome throttles timers in tabs hidden beyond ~5 minutes.
- **The 2026 schedule is bundled** in `schedule.js` for the playoff-stack features. It needs
  regenerating each season.
- **Only Eliminator and standard best-ball tournaments** are supported. Other Underdog formats
  aren't handled, and aren't worth trusting this with until someone's actually run them.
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
