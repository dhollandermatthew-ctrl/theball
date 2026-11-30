# The Ball — Session Handoff

**Date:** 2026-09-14  
**App version:** 0.1.31 (just released)  
**Working directory:** `/Users/matthew.test/Documents/theball`

---

## What was just completed

### v0.1.31 — Data-Loss Prevention (SHIPPED)

Three fixes deployed and tagged:

1. **`src/domain/state.ts`** — Data-loss guard: if Turso returns 0 `productKnowledge` rows but localStorage had items, restore from cache and re-enqueue to Turso. Also fixed: `editableContent` field was never mapped from Turso rows — silently dropped on every app launch. Both fixed.

2. **`src/db/sync.ts`** — `productKnowledge` INSERT uses `.onConflictDoNothing()` to prevent constraint errors on re-sync.

3. Tag `v0.1.31` is pushed. GitHub Actions CI build is running (~8 min). The signed `.dmg` will appear at the GitHub Releases page when done. The real app will show an update notification on next launch.

---

## Immediate next task (NOT YET DONE)

### Push Rezolve product context doc into The Ball

The user wants this file pushed into The Ball's Turso database as a knowledge document:

**Source file:** `/Users/matthew.test/Documents/Claude/Projects/Me & My Work/Knowledge/Reference/rezolve-product-context.md`

**How to push it:** Use the MCP tool `mcp__theball__create_knowledge_item` with:
- `title`: `"Rezolve — Product Context"`
- `content`: full Markdown from the source file (read it first)
- `collection`: `"Work"`

The tool has been failing with `"fetch failed"` (transient network error from Claude's environment). Retry it — it usually works on a second or third attempt. If `create_knowledge_item` keeps failing, try `update_knowledge_item` if the doc already exists with that title.

**Why this matters:** This is one of two "key documents" the user is worried about losing. The other (client context doc) hasn't been provided yet.

---

## The broader goal: slash commands with document context

The user wants slash commands like `/meeting-prep` and `/mom-test-prep` to automatically pull in relevant context documents. The intended three-document pattern for prep commands is:

1. **Product context** → `Rezolve — Product Context` (the doc above)
2. **Client context** → a separate document (not yet provided by user)
3. **Book** → `The Mom Test` (already in Turso — ID: `wgi97qlo7e29g4qjjf1r1`, confirmed intact)

Once the product context doc is pushed, ask the user if they want to provide the client context doc next, and then wire the slash commands to include all three.

---

## Known MCP quirks in this project

- `mcp__theball__search_knowledge` fails with `"fetch failed"` — use `mcp__theball__get_knowledge_item` with an exact title instead
- `mcp__theball__create_knowledge_item` occasionally fails with `"fetch failed"` — retry 1-2 times, it's transient
- `mcp__theball__get_knowledge_item` with exact title works reliably

---

## App architecture (quick ref)

- **Tauri v2** macOS desktop app, React 19, TypeScript, Zustand 5, Turso/libSQL, Drizzle ORM
- **Three-tier init:** localStorage (instant) → Turso fetch (background, authoritative) → online/offline listeners
- **Write path:** Zustand optimistic → `backupToLocalStorage` → `enqueue` → async Turso sync
- **Auto-updater:** `tauri-plugin-updater` — only works in signed release builds; release by pushing a git tag

---

## Key files

| File | What it does |
|------|-------------|
| `src/domain/state.ts` | Zustand store + `initializeAppState` — all state mutations |
| `src/db/sync.ts` | Async Turso sync queue |
| `src/db/schema.ts` | Drizzle ORM table definitions |
| `src-tauri/tauri.conf.json` | App config, version, updater endpoint |
| `.github/workflows/release.yml` | CI/CD pipeline |

---

## How to start a fresh session

Paste this file's contents as your opening message, then say:

> "Please push the Rezolve product context doc into The Ball and continue from the handoff."

The MCP server `mcp__theball__*` tools are available and provide direct database access to The Ball's Turso instance.
