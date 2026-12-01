# Push Artifact to The Ball

Save a Claude artifact into The Ball. The HTML is captured at push time and
written to disk, so the artifact renders inline in the app and survives URL rot.

## Usage
```
/push-artifact <url> "<title>" type: <type> [domain: work|personal] [topic: "..."] [summary: "..."] [description: "..."] [tags: tag1, tag2]
```

## Vocabulary (closed — the MCP enforces the same list)

`type` is one of: `understand` · `breakdown` · `handoff` · `prep` · `overview` ·
`decision` · `reference` · `other`

`domain` is `work` (default) or `personal`.

`topic` is the **shelf** — what the artifact is about, and how the library is
grouped. Type is the shape, topic is the subject. Reuse an existing topic
wherever one fits; invent a new one only for a lasting area of work, never for a
one-off. Current topics:

| Domain | Topics in use |
|---|---|
| work | `Retail CC — V4` · `Delivery` · `Rezolve Labs` · `Meridian & Search` · `Team & Operating Model` · `Evals & Quality` · `Learning` |
| personal | `Career` · `Home & Money` |

Omit it and the artifact lands under **Unfiled**, which is a visible to-do, not
a resting place.

**Title grammar:** `Topic — Qualifier`. Never put the type in the title. Write
`MCPs — PM Mental Model`, not `[Breakdown] MCPs` or `Ref MCPs Understanding`.

`summary` is ≤120 characters — it is the line under the title on the card.
`description` is the long version, used for search.

**Tag the client.** Topic cannot hold this — one artifact is about V4 *and* RS
Components *and* M&S — so the client belongs in `tags`, which the library
filters on. Use the canonical forms: `rs-components`, `m-and-s`, `rebag`,
`puma`, `iadvize`, `meridian`. Without it, "show me everything touching RS
before the delivery review" cannot be answered.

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
  --topic "<topic>" \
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
  `~/Documents/Claude/Projects/Me & My Work/13. Artifacts/`.
  - `domain: work` → **path only** in Turso. Company material never leaves this
    machine. This is not negotiable and must not be widened.
  - `domain: personal` → content is stored in Turso as well, so Matthew's own
    artifacts travel with him. Personal data is his, not the company's.
- Artifacts with captured HTML open inline in the app; ones without open in a
  separate window pointed at claude.ai
