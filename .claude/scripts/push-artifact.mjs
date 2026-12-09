#!/usr/bin/env node
// Push a Claude artifact into The Ball.
//
// Data governance: for a work artifact the HTML is written to disk on this
// machine and ONLY its path goes to Turso. Content goes in the database for
// 'personal' and 'practice', or when Matthew moves it there himself from the
// app's storage switch — never automatically from here for work.
import { createClient } from '@libsql/client';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, '..', '..');

// KEEP IN SYNC with artifacts_dir() in src-tauri/src/main.rs and
// ARTIFACTS_DIR_SEGMENTS in mcp-server/src/index.ts.
const ARTIFACTS_DIR = join(
  process.env.HOME,
  'Documents', 'Claude', 'Projects', 'Me & My Work', '13. Artifacts'
);

const ARTIFACT_TYPES = ['understand', 'breakdown', 'handoff', 'prep', 'overview', 'decision', 'reference', 'other'];
const ARTIFACT_DOMAINS = ['work', 'practice', 'personal'];

function parseEnv(path) {
  try {
    return Object.fromEntries(
      readFileSync(path, 'utf8')
        .split('\n')
        .filter(l => l.trim() && !l.startsWith('#') && l.includes('='))
        .map(l => { const eq = l.indexOf('='); const val = l.slice(eq + 1).trim(); return [l.slice(0, eq).trim(), val.replace(/^["']|["']$/g, '')]; })
    );
  } catch { return {}; }
}

const env = parseEnv(join(projectRoot, '.env'));

const args = process.argv.slice(2);
function getArg(name) {
  const i = args.indexOf(`--${name}`);
  return i !== -1 ? args[i + 1] : null;
}

const url = getArg('url');
const title = getArg('title');
const description = getArg('description') || '';
const summary = getArg('summary') || null;
const type = getArg('type') || 'other';
const domain = getArg('domain') || 'work';
const topic = getArg('topic') || null;
const tagsRaw = getArg('tags') || '';
const htmlFile = getArg('html-file');

if (!url || !title) {
  console.error('Usage: push-artifact.mjs --url <url> --title <title> --type <type> [--domain work|practice|personal] [--topic "<subject shelf>"] [--summary <=120 chars] [--description <desc>] [--tags <tag1,tag2>] [--html-file <path>]');
  process.exit(1);
}
if (!ARTIFACT_TYPES.includes(type)) {
  console.error(`Invalid --type "${type}". One of: ${ARTIFACT_TYPES.join(', ')}`);
  process.exit(1);
}
if (!ARTIFACT_DOMAINS.includes(domain)) {
  console.error(`Invalid --domain "${domain}". One of: ${ARTIFACT_DOMAINS.join(', ')}`);
  process.exit(1);
}
if (summary && summary.length > 120) {
  console.error(`--summary is ${summary.length} chars; max 120. Put the long version in --description.`);
  process.exit(1);
}

const tags = tagsRaw
  ? JSON.stringify(tagsRaw.split(',').map(t => t.trim()).filter(Boolean))
  : '[]';

// Readable filename — this folder is meant to be browsable in Finder.
function slug(t) {
  return t
    .replace(/[—–]/g, '-')
    .replace(/[^a-zA-Z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .toLowerCase()
    .slice(0, 70);
}

let filePath = null;
let fileName = null;
if (htmlFile) {
  try {
    const html = readFileSync(htmlFile, 'utf8');
    mkdirSync(ARTIFACTS_DIR, { recursive: true });
    fileName = `${slug(title)}.html`;
    filePath = join(ARTIFACTS_DIR, fileName);
    writeFileSync(filePath, html, 'utf8');
  } catch (e) {
    console.warn(`Warning: could not save HTML: ${e.message}`);
    filePath = null;
    fileName = null;
  }
}

const dbUrl = env.VITE_TURSO_DB_URL;
const authToken = env.VITE_TURSO_DB_TOKEN;

if (!dbUrl || !authToken) {
  console.error('Missing VITE_TURSO_DB_URL or VITE_TURSO_DB_TOKEN in .env');
  process.exit(1);
}

const client = createClient({ url: dbUrl, authToken });

const id = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
const createdAt = new Date().toISOString();

// The default for an automatic push: 'personal' and 'practice' keep their
// content in the database, 'work' writes the path only. This script is not a
// place to judge whether an artifact holds IP, so it takes the safe option —
// Matthew can move a specific work artifact in afterwards with the storage
// switch in the app, which asks him first. Keep this gate as it is.
const DOMAINS_KEPT_IN_DB = ['personal', 'practice'];
const storeContent = DOMAINS_KEPT_IN_DB.includes(domain) && filePath;
const htmlForDb = storeContent ? readFileSync(filePath, 'utf8') : null;

// Re-pushing an artifact UPDATES the row it already has. This used to insert
// unconditionally with a fresh random id, so every re-push left another copy
// in the library under the same title — and because the filename is a slug of
// the title, both rows then pointed at the same file on disk, the second push
// having overwritten the first's content. That is where the duplicate Fast
// Start rows came from. Match on title first (what a re-push really means),
// then on file_name for a row saved before titles settled.
const found = await client.execute({
  sql: `SELECT id, createdAt FROM saved_artifacts
        WHERE title = ? OR (file_name IS NOT NULL AND file_name = ?) LIMIT 1`,
  args: [title, fileName],
});
const existing = found.rows[0];
const now = new Date().toISOString();

if (existing) {
  // html_content is only ever WRITTEN here, never cleared: if Matthew moved
  // this artifact into the database with the storage switch, a re-push must
  // not quietly move it back out.
  await client.execute({
    sql: `UPDATE saved_artifacts
            SET url=?, title=?, description=?, summary=?, type=?, domain=?, topic=?,
                tags=?, file_path=COALESCE(?, file_path), file_name=COALESCE(?, file_name),
                html_content=COALESCE(?, html_content), updatedAt=?
          WHERE id=?`,
    args: [url, title, description, summary, type, domain, topic, tags,
           filePath, fileName, htmlForDb, now, existing.id],
  });
} else {
  await client.execute({
    sql: `INSERT INTO saved_artifacts
            (id, url, title, description, summary, type, domain, topic, tags, file_path, file_name, html_content, createdAt, updatedAt)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [id, url, title, description, summary, type, domain, topic, tags, filePath, fileName, htmlForDb, createdAt, createdAt],
  });
}

console.log(existing
  ? `✓ Updated: "${title}"  [${type} · ${domain}]`
  : `✓ Saved: "${title}"  [${type} · ${domain}]`);
console.log(`  ID: ${existing ? existing.id : id}`);
if (filePath) {
  console.log(`  HTML: ${Math.round(readFileSync(filePath, 'utf8').length / 1024)}KB → ${filePath}`);
  console.log(storeContent
    ? `  Personal artifact — content also stored in Turso so it travels with you.`
    : `  Turso holds the path only — the content stays on this machine.`);
} else {
  console.log(`  HTML: not captured — the artifact will open in a window instead of inline.`);
}
