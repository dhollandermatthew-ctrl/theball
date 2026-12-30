# CLAUDE.md — The Ball

## What the App Is

**The Ball** is a personal productivity desktop app built for a single user. It combines task/calendar management, goal tracking, 1:1 meeting notes, health tracking (bloodwork + workouts), meeting transcription and analysis, product knowledge storage, and an AI-powered quick-add voice feature — all in one native macOS window.

This is a **solo-user app by design**. There is no authentication, no multi-user logic, no login flow. All data belongs to one person.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Desktop shell | Tauri v2 (Rust) |
| Frontend | React 19, TypeScript |
| State management | Zustand 5 with Immer middleware |
| ORM | Drizzle ORM |
| Remote database | Turso (libSQL — hosted SQLite) |
| Build tool | Vite 6 |
| Styling | Tailwind CSS v3 |
| Drag-and-drop | @dnd-kit |
| AI (text) | Google Gemini (`@google/generative-ai`) |
| AI (transcription) | Groq Whisper API (via Tauri Rust command), AssemblyAI |
| Auto-updater | tauri-plugin-updater |

---

## How to Run

```bash
# Install dependencies
npm install

# Run in dev mode (REQUIRED — do NOT use `npm run dev` alone)
npm run tauri dev
```

`npm run dev` starts only the Vite frontend — the app will be missing all native Tauri features (file system, transcription, auto-update, etc.). Always use `npm run tauri dev` for development.

**Prerequisites:**
- Node.js 20+
- Rust (stable, 1.77.2+)
- A `.env` file at the project root with the variables listed below

---

## Environment Variables

Create a `.env` file in the project root (never commit it):

```
VITE_TURSO_DB_URL=libsql://your-db.turso.io
VITE_TURSO_DB_TOKEN=your-turso-token
VITE_GROQ_API_KEY=your-groq-key
VITE_ASSEMBLYAI_API_KEY=your-assemblyai-key
VITE_GEMINI_API_KEY=your-gemini-key
```

The app will throw at startup if `VITE_TURSO_DB_URL` or `VITE_TURSO_DB_TOKEN` are missing (see `src/db/client.ts`). The AI keys are only needed for their respective features (transcription, chat, health analysis).

All five variables are also stored as GitHub Actions secrets and baked into the release build at CI time (see `.github/workflows/release.yml`).

---

## Data Architecture

The app uses a **three-tier offline-first architecture**:

```
Zustand (in-memory)
   ↕  instant, synchronous
localStorage (offline cache)
   ↕  async, background
Turso (libSQL remote DB)
```

### On startup (`initializeAppState` in `src/domain/state.ts`)

1. **Step 1 (instant):** Load from `localStorage` via `loadFromLocalStorage()`. The UI becomes usable immediately — `hydrated` is set to `true`.
2. **Step 2 (background):** Connect to Turso, run any pending localStorage→Turso migrations, then replace in-memory state with the authoritative Turso data. Re-backup fresh data to `localStorage`.
3. **Step 3:** Register `online`/`offline` event listeners. When the device comes back online, `triggerSync()` flushes the pending queue.

### Write path

Every mutation (add/update/delete) in the Zustand store:
1. Updates Zustand immediately (optimistic)
2. Calls `backupToLocalStorage(...)` to persist the change locally
3. Calls `enqueue(change)` to add the change to the sync queue
4. The sync queue (`src/db/sync.ts`) flushes to Turso asynchronously. If offline, the queue is persisted to `localStorage` and retried with a 5-second backoff (max 5 retries, then kept for the next online event).

### Deduplication

The sync queue keys changes by `${table}-${type}-${id}`, so rapid updates to the
same record do not pile up. Updates to the same record **merge** field by field,
newest wins — they must never replace one another, or the earlier change's
fields are silently lost (this is how a task's new date was thrown away by a
subsequent star, and the card snapped back to its old day).

### Refreshes must not clobber unsynced local state

`backgroundRefresh` (on window focus and every 30s) and `refreshFromTurso`
**replace** collections with what Turso has. Anything not yet in Turso is
therefore absent from that result and would be deleted. Three cases need
protecting, all handled by `preservePending` in `state.ts`:

1. Records with queued writes — `getPendingIds(table)` from `sync.ts`.
2. **Freshly created tasks**, which have *nothing* queued. `addTask` deliberately
   defers the Turso INSERT until the first real title lands, so a "New Task"
   placeholder is never written; until then the card lives only in memory and
   localStorage, tracked in `pendingTaskInserts`. Pass that set to
   `preservePending` for any refresh that touches `tasks`.
3. **Records written to in the last 15 seconds, even if the write succeeded** —
   `getRecentlyTouchedIds(table)` from `sync.ts`. A refresh FETCHES from Turso and
   applies the result only once the round trip returns, so its snapshot is always
   slightly stale. A write landing inside that window can enqueue, flush and leave
   the queue before the snapshot is applied; at that instant cases 1 and 2 both
   say the record is safe to replace, and the refresh rolls it back to a version
   that predates the write — or drops a row the snapshot never contained.

Checking only the queue is therefore not enough: the queue says what has *not*
been written, and the danger window is just after a write *has* been. Get any of
these wrong and cards vanish while the user is typing in them.

---

## Native Tauri Commands

All commands are defined in `src-tauri/src/main.rs` and registered in the `invoke_handler`. These are **macOS-only** (the app only bundles as `.dmg`/`.app`).

| Command | Description |
|---|---|
| `transcribe_audio(audio: Vec<u8>, api_key: String)` | Sends audio bytes to Groq Whisper API (`whisper-large-v3`) and returns the transcript text. Has a 30-second timeout with specific offline/connect error messages. |
| `read_data_file()` | Reads `{app_data_dir}/state.json`. Returns `"{}"` if not found. |
| `write_data_file(contents: String)` | Writes to `{app_data_dir}/state.json`. Creates directories if needed. |
| `save_to_downloads(filename, content)` | Writes a file directly to `$HOME/Downloads/`. Returns the full path as a string. |
| `reveal_in_finder(path)` | Runs `open <path>` to reveal a file/folder in macOS Finder. |

---

## Database Schema

All tables are SQLite (via Turso/libSQL). Drizzle schema lives in `src/db/schema.ts`.

| Table | Description |
|---|---|
| `tasks` | Calendar and 1:1 tasks. `taskType` = `calendar` or `oneonone`. `starredDate`/`starredRank` for Daily Focus (max 3/day). |
| `one_on_one_people` | Contacts for 1:1 meetings. |
| `one_on_ones` | Individual 1:1 note items, linked to a person by `personId`. |
| `goals` | Goals with progress (0–100), dates, color, and `sort_order` for DnD ordering. |
| `meeting_spaces` | Named meeting contexts (e.g., "Team Standup"). `category`: tech/architecture/leadership/client. |
| `meeting_records` | Individual meeting records inside a space. `insight` is a JSON blob. |
| `space_notes` | Free-form notes attached to a meeting space. |
| `health_bloodwork` | Bloodwork records. `labValues` and `aiFlags` are stored as JSON strings. |
| `health_workouts` | Workout records (run/bike/walk/etc.). |
| `health_profile` | Singleton row (`id = "singleton"`) with personal stats (DOB, sex, weight, height). |
| `product_knowledge` | Notes and documents. `fileData` stores base64-encoded file bytes for documents. `tags` is a JSON array. |
| `transcripts` | Meeting/audio transcripts. `utterances` is a JSON array of `SpeakerUtterance` objects. `speakerNames` is a JSON object mapping speaker labels to names. |
| `prompts` | AI prompt log (user input + output). |
| `ai_logs` | AI event log with metadata. |

---

## Key Files Map

```
src/
  App.tsx                     — Top-level layout, view routing, global keyboard shortcuts
  main.tsx                    — React entry point
  domain/
    state.ts                  — Zustand store (all actions + initializeAppState)
    types.ts                  — All shared TypeScript types (single source of truth)
    utils.ts                  — generateId(), getRandomColor(), etc.
    ai/                       — AI integration (Gemini task extraction, meeting insights)
    audioRecording.ts         — Browser MediaRecorder wrapper
    nativeDictation.ts        — Calls Tauri transcribe_audio command
    recordingSession.ts       — Recording session state machine
    modelProvider.ts          — Gemini model initialization
    tokenTracker.ts           — Tracks Gemini token usage
    prompts/                  — Prompt templates
    fileStorage.ts            — Handles file reads for product knowledge
    extractText.ts            — Text extraction from PDFs, DOCX, PPTX
  db/
    client.ts                 — Turso/libSQL + Drizzle client setup
    schema.ts                 — Drizzle ORM table definitions
    sync.ts                   — Sync queue (enqueue, flush, triggerSync, getSyncStatus)
    offlineStorage.ts         — localStorage helpers (backup, load, queue persistence, isOnline)
    migrate-localStorage.ts   — One-time migration of old localStorage data to Turso
  components/
    Board.tsx                 — Calendar/task board (main view)
    Sidebar.tsx               — Left nav (views + 1:1 people)
    GoalView.tsx              — Goals with DnD reordering
    OneOnOneTaskView.tsx      — 1:1 notes + linked tasks
    HealthView.tsx            — Bloodwork + workouts + profile
    KnowledgeView.tsx         — Library: knowledge items, commands, artifacts
    StakeholdersView.tsx      — Stakeholder profiles (pairs with Talk Tracks)
    TranscriptsView.tsx       — Audio transcript viewer
    AITaskEntryModal.tsx      — AI quick-add (Cmd+Shift+N)
    UpdateChecker.tsx         — tauri-plugin-updater integration
    SyncStatusIndicator.tsx   — Visual indicator for pending sync queue
src-tauri/
  src/main.rs                 — All Rust Tauri commands
  Cargo.toml                  — Rust dependencies
  tauri.conf.json             — App config, bundle targets, updater endpoint
  entitlements.plist          — macOS entitlements (needed for network access in release)
  Info.plist                  — macOS app metadata
.github/workflows/release.yml — CI/CD release pipeline
```

---

## Releasing

The release process is fully automated via GitHub Actions:

```bash
git tag v1.1.0
git push origin v1.1.0
```

Three files carry the version and must agree before tagging: `package.json`,
`src-tauri/tauri.conf.json` (the one the updater actually compares) and
`src-tauri/Cargo.toml`. Cargo.toml drifted to 0.1.37 while the others reached
0.1.100 — nothing broke, because only tauri.conf.json is read, but a stale
number there is a trap for anyone reading it to find out what is running.

**Versioning (set at 1.0.0, Dec 2026).** Patch for a fix, minor for a feature,
major only when a release can break data you already have — a schema change
with an irreversible `CURRENT_STATE_VERSION` migration, or the app ceasing to
be a single-user Turso-backed app. The previous scheme put everything in the
patch digit and reached 0.1.100, which made the number carry no information
beyond "newer". Do not restart a 0.x line.

This triggers `.github/workflows/release.yml` which:
1. Installs Node + Rust on `macos-latest`
2. Runs `npm ci`
3. Calls `tauri-action` which builds and signs the `.dmg` and `.app`
4. Publishes to GitHub Releases with a `latest.json` updater manifest

The app checks for updates on launch via `tauri-plugin-updater`. The update endpoint is:
```
https://github.com/dhollandermatthew-ctrl/theball/releases/latest/download/latest.json
```

The signing key (`TAURI_SIGNING_PRIVATE_KEY`) and all `VITE_*` env vars must be set as GitHub Actions secrets before releasing. The public key is baked into `tauri.conf.json`.

---

## The Day: Focus / Then / If there's time

A day column is three bands, and **position is the priority**. There is no
priority badge on a card any more.

| Band | Backed by | Cap |
|---|---|---|
| Focus | `starredDate` / `starredRank` | **3, hard** |
| Then | `band = 'then'` | 4, soft (nags, never blocks) |
| If there's time | `band = null` | none; collapsed by default |

The P1/P2/P3 field still exists on the row and the AI quick-add still sets it,
but **nothing reads it for ordering** and it is not shown. It was removed from
the card because the data said it had stopped meaning anything: 69% of 1,796
tasks were P1, and P2 finished no more often than P3 (64.2% vs 64.2% all-time).
The star, capped at 3, finished 91.5% against 67.4%. The cap was doing the work,
not the label. Re-introducing an uncapped label will reproduce the inflation.

Sizing comes from measured throughput, not taste: median 4 completions per
weekday over six months, p75 6, p90 8. Focus 3 + Then 4 = 7 committed sits
between p75 and p90.

Two rules that are easy to break:

1. **The Focus counter counts completed starred tasks too**, because the cap
   does. Counting only open ones shows "2/3" on a day that is full and then
   bumps something when you star the next one.
2. **New tasks are created with `band: 'then'`, never `null`.** The bottom band
   is collapsed by default, so a card created straight into it is invisible —
   and an invisible new card is indistinguishable from the refresh bug above.

**Starring a 4th task REFUSES**, naming the three that already hold the day so
you can see what you'd be giving up. It does not demote anything.

It used to demote the lowest-ranked open focus task into Then, on the reasoning
that refusing makes you fight the tool and the tradeoff should *happen* rather
than be declined. That was wrong in practice: a star that silently moves
something else edits a day you already decided, and you learn about it
afterwards from a message. Choosing what comes **out** of Focus is the decision
the cap exists to force — the tool must not make it for you. (Matthew's call,
Dec 2026, reversing the demote.)

Do not reintroduce the demote. The cap holds either way; what changed is who
decides which task loses its slot.

---

## Talk Tracks

A talk track is a list of **beats**. A beat is one moment in the talk — "02 —
The choice" — and its lines are what you actually say, in **three** levels:
a point, a sub-point, a sub-sub-point. Deeper indentation flattens to level 2
on paste rather than growing a level the keyboard can't reach.

Writing one is a **typing-speed** problem — these get written live, in a meeting
or straight after it, and the test is whether the structure keeps up with the
thought. Three consequences, none of them cosmetic:

- It was `0 | 1` until Dec 2026, on a reading of "a point and its sub-points"
  as the whole shape. His own notes run four deep. Tab-Tab needs three.
- A line is a **contentEditable**, not a textarea, because `⌘B`/`⌘U` have to
  show as bold and underline *while typing*. A textarea cannot, and markers you
  read past (`**like this**`) are not the same thing as seeing your own stress.
  `TalkTrackLine` therefore carries `html` (restricted to `<b>`, `<u>`, `<i>`
  by `cleanInlineHtml`, which is also what sanitises a Word or Docs paste)
  alongside `text`, which stays authoritative for search and the runtime
  estimate and is all a pre-Dec-2026 line has. Render `html ?? escape(text)` —
  never `text` as markup, since a line reading "a < b" is not valid HTML.
  The node is uncontrolled while focused, or writing state back on each
  keystroke throws the caret to the end of the line.
- **Rows are tight on purpose.** Every pixel of leading is a line that didn't
  fit on screen while writing, and this is dense material.

The artifact, deck or page is an **attachment on the track**, never the owner.
One talk runs over a deck and a doc; one artifact gets talked to three ways for
three audiences. So `links[]` hangs off the track, and the artifact knows
nothing about it. A link is either an `artifactId` (opens that artifact's reader
in the Artifacts tab) or a `url` (opens externally).

**Its own sidebar item**, not a shelf in Library. Preparing a talk is an
activity; the Library is where finished things are kept. It was briefly filed as
a Library tab and that was wrong — the attachment points at Library, which is
not the same as belonging there. Clicking an attachment opens it in a **window of its
own** (`open_html_window` writes the HTML out and hands it to the OS), because
The Ball is one window: routing to Library to show the artifact *hides the talk
track*, which is the one thing you need in front of you while presenting. Prep
is a two-screen job. The in-app reader is still the right answer when you are
reading, so `App` keeps `pendingArtifactId` for the Library handoff and Talk
Tracks falls back to it only when there is no window to open. `App` holds `openTrackId`
too, so coming back from an attachment lands in the track he left rather than
on the list, mid-prep.

**Write has two layouts, and Board is the one that matches how he works.**
Matthew drafts talks on an infinite canvas with the beats laid out LEFT TO
RIGHT — seven cards in a row — because what you need while writing is the shape
of the whole talk: that beat 04 is carrying three times what 03 is, that 05 and
06 are still placeholders. A vertical stack puts that behind a scroll. Board
lays beats out as columns, each scrolling **on its own** so one fifty-line beat
doesn't set the height of the six short ones beside it (his cards are wildly
uneven and that is the normal state, not a defect to normalise). **Width is per
beat** (`TalkTrackBeat.width`, dragged on the column's right edge, double-click
resets, 200–820, 320 default): a beat of four-word lines reads better narrow —
and narrow means more of the talk is on screen, which is what the Board is for
— while a beat carrying full sentences needs the room or every line wraps three
times. Optional on purpose, so an undragged beat follows the default if the
default ever moves. It lives in the `beats` JSON blob, so no Turso migration. **Board is the DEFAULT**, the key is
**versioned** (`talkTrackLayout.v2`) because the previous build persisted the
layout on mount — so merely opening a track wrote "stack", the old default
echoed back rather than a choice anyone made, and reading that key would hand
the new default straight back to the old one (the artifact column widths taught
this exact lesson) — and the toggle carries words, not bare glyphs — it shipped as two unlabelled icons
defaulting to Stack, which made the layout that matches how he works invisible
unless you already knew to look for it. Stack is still right for a short talk. Present shows one beat;
Board is the middle.

**Two modes, because the feature has two jobs.** *Write* is the editor. *Present*
(a header button and ⇧⌘P) is delivery: one beat fills the screen, the beat
number is the anchor at 56px, `←/→/Space` advance, `Esc` exits, `02 / 04` is
pinned top-right, every edit and delete control is gone, and the attachment
chips stay pinned so the deck is one click away. There is also a print sheet
that lays the whole track out flat. For a month only Write existed and delivery
happened on the edit form — five beats were a 1,494px scroll in a 757px window,
sub-points at 14px, every delete button live, on a shared screen in front of
leadership. Present is not a view of the editor; it is the other half.

Keyboard: `Enter` new line, `Tab`/`⇧Tab` indent/outdent across three
levels (a line can sit at most one deeper than the line above, so Tab can't
orphan a sub-sub-point), `⌘B`/`⌘U` bold/underline, `⌘]`/`⌘[` indent (so `Tab`
isn't the only way), `⌘Enter` a new beat **inserted after this one**,
`Esc` out of a line to the beat title and out again. `Esc` is not a nicety —
`Tab` is bound to indent, so without it a textarea is a keyboard trap (WCAG
2.1.2). Deleting a beat offers Undo for 7s rather than asking first; deleting a
whole track still confirms.

**A divider is a line type** (`TalkTrackLine.rule`), not a bullet that says
"-----" out loud. He already draws one by hand to split a beat into turns, so
typing `---` and pressing Enter makes one — and the matcher accepts en- and
em-dashes too, because macOS turns "--" into "—" as you type and what lands on
screen is "—--". A rule carries NO text, so every reader that filters lines on
`l.text.trim()` silently drops it: Present, the print sheet and the standalone
present page all test `text || rule`. Arrow keys step over it (no caret to land
in) and Backspace on the empty line below removes it, which is the only way to
delete one from the keyboard.

**Tab works on a selection, not just the caret.** Drag across three lines and
Tab indents all three. This needs reading `window.getSelection()` directly
(`selectedLineIds`): every line is its own contentEditable, so a drag across
them gives one Selection whose anchor and focus sit in DIFFERENT elements and
the keydown fires only on the focused one — without that, Tab can only ever
move the line the caret happens to be in. Every selected line shifts by the
SAME delta, so the shape inside the block survives (0/1/1 becomes 1/2/2, not
three lines flattened to one level), and the delta is capped by the block's
edges: the first line can't go deeper than one below the line above the block,
and the shallowest can't go past 0. The keystroke is consumed even when it
can't move, or Tab inserts a tab character and focus escapes the editor. Each
line carries `data-line-id` purely so the selection can be mapped back.

**A SELECTION IS A RANGE OF LINES, and every key that acts on one is handled
at TRACK level, not beat level.** `⌘C`, `⌘X`, `Backspace`/`Delete` and paste
all read `selectedRange(beats)` on the writing surface, because a highlighted
run is allowed to cross beats and a `BeatCard` can only see its own lines.
Each line is its own editing host, so the browser can do almost none of this
itself: its `⌘C` returns the bare text with every level flattened, and
Backspace reaches only the line the caret is in. That was the "you made it too
rigid" complaint — he could grab a whole beat or nothing, then hand-delete the
lines he didn't want, line by line.

Three rules hold it together:

1. **Whole lines, always.** A run that starts mid-line takes that line entire.
   What is being moved is an outline; half a bullet with its indentation gone
   is not one. A selection inside ONE line is left alone — that is the
   browser's job and it does it correctly.
2. **Copied runs rebase to their shallowest line** (`baseLevel`), so a block of
   sub-points pastes back as a block, not jammed against the left margin.
   Across beats, each beat's header comes with it. The beat Copy button does
   NOT rebase — it is the verified inverse of the paste code and stays that way.
3. **Paste over a run replaces it** — `onPasteCapture`, so the focused line's
   own paste handler never sees it, and the beat handler bails on
   `multiLineSelection()` as a second line of defence.

**⌘Z / ⇧⌘Z undo the track**, and the two features are one: now that a
keystroke can take out twelve lines there has to be a way back. History sits
in `TrackEditor` because every beat mutation funnels through `setBeats`.
Typing is **coalesced** — a snapshot is pushed only when the SHAPE changes
(`shapeOf`: ids, levels, rules, order) or a second has passed, so ⌘Z steps
back over a sentence rather than handing back one character at a time.
`applySnapshot` **blurs the focused line first**: a line is uncontrolled while
focused — it has to be, or the caret jumps to the end on every keystroke — so
without the blur it ignores the restored text and sits there showing what was
already undone. That blur fires the line's commit, hence `suspendHistory`.
Don't reach for the browser's own undo instead: every field here is a
controlled React node, so native undo has nothing to give back.

**A beat copies out whole** (the Copy button on its header), and the serialiser
is the exact inverse of the paste code — keep it that way. It writes BOTH
clipboard flavours: `text/plain` indented four spaces per level, which is what
`levelFromIndent` reads back; and `text/html` as a nested `<ul>`, which
`parsePastedHtml` reads for depth and which carries bold and underline into
Docs, Word or an email. Plain text alone would silently drop every bit of
emphasis on the way out, which is the thing he spent the effort putting in.
Verified by round trip: copy a beat, paste it back, and the levels and the
`<b>` both survive.

Pasting is the main way content arrives (out of a note, a doc, an artifact), so
`handlePaste` splits on the newline, reads the indent and strips list markers
and outline numbering. Without it a pasted outline lands as one line with
newlines buried inside it — looks right, behaves like nothing.

**The Nov 2026 version led with audience/goal/keyMessages and put the beats
last. It was opened twice and never filled in.** Those columns are still in
Turso (NOT NULL with defaults) and the fields still parse so no row is lost, but
nothing writes or shows them. The beats are the product; the rest was a form
standing in front of them. Don't reintroduce it.

---

## Things to Be Careful About

**Single-user app — no auth.** There is intentionally no login, no user ID, no row-level security. Do not add multi-user abstractions.

**localStorage is machine-local.** The offline cache in localStorage is tied to the specific machine/browser profile where the app runs. It is not a sync target — Turso is. Do not treat localStorage as the source of truth; it is a read-ahead cache.

**Artifacts is a catalogue, but the job on it is retrieval.** Most of what the
screen used to spend space on served *administering* 31 documents rather than
finding one. Two measured consequences, both now fixed, both easy to reintroduce:

1. **The title gets the widest column.** It was the narrowest content column at
   20% (223px) against the summary's 33% (368px), and 24 of 33 titles were
   clipped mid-word. The field you search by, hidden to protect the one you
   read second. `DEFAULT_COLS` is title-first; `COL_KEY` is **versioned**
   (`artifactColumnWidths.v2`) because a width dragged once is remembered
   forever, so new defaults alone would change nothing for the only user.
2. **Shelves are not chips.** There were 19 chips, 16 of them topics, three rows
   deep and 125px tall, and *nine matched exactly one artifact*. Topic filtering
   now lives on the Shelf cell in each row — where you are already looking when
   you think "more like this one" — plus one clearable pill showing the active
   shelf. Do not put the shelf list back above the table.

This only works because **search reads `a.topic`**. It used to read only
`a.meta?.topic`, the pre-split legacy field, which is empty on most rows — so
typing a shelf name you could *see* in the Shelf column returned nothing, which
is exactly what made the chips look load-bearing. `summary` is in the haystack
for the same reason: it is the "What it says" column.

**The artifact reader opens with a SCROLLABLE miniature of the page itself.** Half the
library is V4 documents with near-identical names — "Factoid Index — How It
Works" sits directly above "Hint Index — How It Works" — and a title plus one
summary line does not separate them. The page's own look does. `MiniPreview`
renders it in a scriptless iframe at `MINI_RENDER_WIDTH` (1280) and scales down
to the panel: render at the panel's own width instead and every mobile
breakpoint in the document fires, giving a narrow column that matches nothing
the user remembers seeing. No fade over the bottom edge either — these pages
set their own background via `light-dark()`, so a white scrim is wrong on every
dark one. Its two empty states are deliberately different: "no local copy" and
"couldn't read the file" are different facts, and the panel's own "Lives: On
disk" contradicts the first the moment a read fails.

The miniature is **scrolled**, not just glanced at (Dec 2026): the first
screenful of two near-identical V4 documents can itself be identical, so the
panel is 330px tall with an always-visible scrollbar — macOS hides overlay
scrollbars until you scroll, which is exactly when it is too late to learn the
thing scrolls. The scroll range comes from the document's own measured height,
which is why the iframe is `sandbox="allow-same-origin"`: that is purely so the
height can be read, and WITHOUT `allow-scripts` nothing in the document can
execute, which is what made the opaque sandbox worth having. A page that sets
`html/body` to `height:100%` reports the probe height straight back — that is a
non-answer, not a measurement, so it is left unscrollable rather than given an
invented range. Clicks within a scrollbar's width of the right edge do not open
the artifact, or dragging the scrollbar opens it.

**Present opens a window of its own** (`presentHtml` + `open_html_window`).
Present mode used to take over The Ball's only window, which put the talk on
the same screen as everything else and left nothing behind to work in.
Delivery wants its own screen: the projector gets the talk, the Mac keeps the
app. The page is deliberately self-contained — no fonts, no CDN, no network,
since talks get given in rooms with bad wifi — and attached artifacts are
written out with `write_temp_html` FIRST and linked by path, so the deck stays
one click away from a page that knows nothing about Turso. The in-app
`PresentMode` stays as the fallback for when there is no Tauri bridge.

**Artifact content in the database: the line is IP, and the person draws it.**
`domainKeepsContentInDb` in `types.ts` is the single source of truth for the
DEFAULT applied on first save — `personal` and `practice` keep their HTML in
Turso, `work` writes only `file_path`. It is a default, not a ban. Automatic
paths (the store's insert, the MCP, `push-artifact.mjs`) stay gated, because
nothing there is weighing whether the artifact holds IP. The storage switch in
the artifact reader overrides it per artifact, for any domain, after asking a
specific question — most work-domain artifacts here are processes Matthew wrote
and are his to carry; a client spec is not, and no predicate can tell those
apart. (Dec 2026: this replaced a hard ban on `work`, which blocked 22 of 24
artifacts and made the switch inert. Matthew's call, with the stake stated.)

Do not re-derive the rule inline — it used to be restated at four call sites and
one drifted, which is how work HTML reached the database without anyone choosing
it. `updateSavedArtifact` deliberately no longer force-nulls content for work:
`updates` is the explicit ask, and forcing null there would undo the switch a
second after it ran.

**Env vars are baked into the frontend bundle.** `VITE_*` variables are inlined by Vite at build time. Anyone who extracts the `.app` bundle can read the Turso token. This is acceptable for a single-user personal app but means the Turso token should only grant access to this one database.

**macOS-only native commands.** `save_to_downloads` uses `$HOME/Downloads`, and `reveal_in_finder` uses `open`. Both assume macOS. The app only targets `dmg`/`app` bundles.

**Tauri v2 capabilities.** The CSP is set to `null` (disabled) in `tauri.conf.json`. The capabilities block controls which Tauri APIs the frontend can call. If you add a new plugin, you must add its permission string to the capabilities array.

**JSON fields in Turso.** Several columns store JSON-serialized data (`labValues`, `aiFlags`, `utterances`, `speakerNames`, `insight`, `tags`). When reading from Turso, these must be `JSON.parse()`d. When writing, they must be `JSON.stringify()`d. This is handled in `state.ts` and `sync.ts` — do not bypass it.

**State version.** `CURRENT_STATE_VERSION = 5` in `state.ts`. If you make a breaking schema change, increment this and add a migration in `migrate-localStorage.ts`.

**DevTools auto-open in debug builds.** In `main.rs`, dev builds automatically open the webview devtools. This is intentional.

**`window.store` is exposed globally** for debugging (`(window as any).store = useAppStore` at the bottom of `state.ts`).
