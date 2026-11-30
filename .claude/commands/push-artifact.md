# Push Artifact to The Ball

Save a Claude artifact into The Ball. The HTML is captured at push time and
written to disk, so the artifact renders inline in the app and survives URL rot.

## Usage
```
/push-artifact <url> "<title>" type: <type> [domain: work|personal] [summary: "..."] [description: "..."] [tags: tag1, tag2]
```

## Vocabulary (closed — the MCP enforces the same list)

`type` is one of: `understand` · `breakdown` · `handoff` · `prep` · `overview` ·
`decision` · `reference` · `other`

`domain` is `work` (default) or `personal`.

**Title grammar:** `Topic — Qualifier`. Never put the type in the title. Write
`MCPs — PM Mental Model`, not `[Breakdown] MCPs` or `Ref MCPs Understanding`.

`summary` is ≤120 characters — it is the line under the title on the card.
`description` is the long version, used for search.

## Steps

**1. Parse the arguments from `$ARGUMENTS`**
- `url` — the full claude.ai artifact URL (required)
- `title` — artifact name in quotes (required)
- `type` — required; one of the list above
- `domain`, `summary`, `description`, `tags` — optional

**2. Capture the HTML**

Use the **Artifact tool**, not WebFetch:

```
Artifact(action: "read", url: "<url>", path: "index.html",
         out_dir: "{scratchpad}/artifact-capture")
```

This saves the page to `{scratchpad}/artifact-capture/index.html` without
pulling the whole file into context.

> Do **not** use WebFetch here. claude.ai artifacts are not publicly fetchable,
> so WebFetch always fails — that is why every artifact pushed before Nov 2026
> was saved empty.

**3. Run the push script**
```bash
node /Users/matthew.test/Documents/theball/.claude/scripts/push-artifact.mjs \
  --url "<url>" \
  --title "<title>" \
  --type "<type>" \
  --domain "<domain>" \
  --summary "<summary>" \
  --description "<description>" \
  --tags "<tags>" \
  --html-file "{scratchpad}/artifact-capture/index.html"
```
Omit `--html-file` only if step 2 genuinely failed.

**4. Report back**
- ✓ Title, type and domain saved
- Where the HTML landed on disk and its size (or why it wasn't captured)
- The artifact appears in The Ball → Library → Artifacts on next sync

## Notes
- Turso credentials are read from the project `.env` automatically
- **Data governance:** the HTML is written to
  `~/Documents/Claude/Projects/Me & My Work/13. Artifacts/` and only its *path*
  is stored in Turso. Artifact content never goes to the database.
- Artifacts with captured HTML open inline in the app; ones without open in a
  separate window pointed at claude.ai
