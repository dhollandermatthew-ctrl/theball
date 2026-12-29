import { TalkTrack, TalkTrackLine } from "./types";

// =====================================================================
// Present, as a page of its own.
//
// Present mode used to take over The Ball's window. The Ball has ONE window,
// so that put the talk on the same screen as everything else and left nothing
// behind to work in — you cannot look at the deck, the track and your notes
// when the track has eaten the app. Delivery wants its own screen.
//
// So Present renders to a standalone HTML file and opens it. That gives a real
// window to drag to the projector, leaves The Ball usable behind it, and
// survives The Ball being closed. The in-app Present stays as the fallback for
// when there is no Tauri bridge to write a file through.
//
// It is deliberately self-contained: no fonts, no CDN, no network. A talk
// track gets presented in rooms with bad wifi.
// =====================================================================

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

const beatLabel = (i: number) => String(i).padStart(2, "0");

/** Same rule as the editor: markup when the line has it, escaped text when it
 *  doesn't. Never `text` as markup — a line reading "a < b" is not valid HTML. */
const lineHtml = (line: TalkTrackLine): string =>
  line.html && line.html.trim() ? line.html : escapeHtml(line.text);

export interface PresentLink {
  label: string;
  /** Where clicking it goes: a local file written out beside this page, or a
   *  real URL. A link with neither is rendered as a plain label rather than a
   *  chip that does nothing when clicked. */
  href?: string;
}

export function presentHtml(track: TalkTrack, links: PresentLink[]): string {
  const beats = (track.beats ?? []).map((beat, i) => {
    const lines = beat.lines
      // A divider carries no text, so a filter on text alone silently drops it.
      .filter((l) => l.text.trim() || l.rule)
      .map((l) => l.rule
        ? `<li class="rule r${l.level}"></li>`
        : `<li class="l${l.level}">${lineHtml(l)}</li>`)
      .join("");
    return `<section class="beat" data-i="${i}">
      <div class="head"><span class="num">${beatLabel(i)}</span><h2>${
        escapeHtml(beat.title) || "<em>Untitled beat</em>"
      }</h2></div>
      <ul>${lines}</ul>
    </section>`;
  }).join("");

  const chips = links.map((l) =>
    l.href
      ? `<a class="chip" href="${escapeHtml(l.href)}" target="_blank" rel="noopener">${escapeHtml(l.label)}</a>`
      : `<span class="chip dim">${escapeHtml(l.label)}</span>`
  ).join("");

  const title = escapeHtml(track.title || "Untitled talk track");
  const last = Math.max(0, (track.beats ?? []).length - 1);

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { --fg:#0f172a; --mut:#64748b; --dim:#94a3b8; --line:#e2e8f0; --bg:#fff; --accent:#f59e0b; }
  @media (prefers-color-scheme: dark) {
    :root { --fg:#f1f5f9; --mut:#94a3b8; --dim:#64748b; --line:#1e293b; --bg:#0b1120; }
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin:0; background:var(--bg); color:var(--fg); font-size:var(--s,16px);
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;
    display:flex; flex-direction:column;
  }
  header, footer { display:flex; align-items:center; justify-content:space-between; gap:1rem; padding:1.1rem 2rem; flex:0 0 auto; }
  footer { border-top:1px solid var(--line); flex-wrap:wrap; }
  .track { color:var(--mut); font-size:.85em; font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .count { color:var(--mut); font-weight:600; font-variant-numeric:tabular-nums; font-size:.9em; }
  .count b { color:var(--fg); }
  main { flex:1 1 auto; overflow-y:auto; padding:1rem 2rem 2rem; }
  .wrap { max-width:62rem; margin:0 auto; }
  .beat { display:none; }
  .beat.on { display:block; }
  .head { display:flex; align-items:baseline; gap:1.2rem; }
  .num { font-size:3.5em; font-weight:800; color:var(--dim); opacity:.45; line-height:1; font-variant-numeric:tabular-nums; }
  h2 { font-size:2.1em; font-weight:800; margin:0; line-height:1.15; }
  ul { list-style:none; margin:2rem 0 0; padding:0; }
  li { line-height:1.4; margin:0 0 .55rem; position:relative; }
  li::before { content:""; position:absolute; border-radius:50%; background:var(--dim); }
  .l0 { font-size:1.5em; font-weight:600; padding-left:1.4rem; }
  .l0::before { width:.42rem; height:.42rem; left:.3rem; top:.62em; }
  .l1 { font-size:1.25em; color:var(--mut); padding-left:3.2rem; }
  .l1::before { width:.34rem; height:.34rem; left:2.1rem; top:.62em; }
  .l2 { font-size:1.06em; color:var(--dim); padding-left:5rem; }
  .l2::before { width:.3rem; height:.3rem; left:3.9rem; top:.62em; background:transparent; border:1px solid var(--dim); }
  .rule { height:1px; background:var(--line); margin:1.1rem 0; padding:0; }
  .rule::before { display:none; }
  .r1 { margin-left:3.2rem; }
  .r2 { margin-left:5rem; }
  b, strong { font-weight:800; color:var(--fg); }
  u { text-underline-offset:.22em; }
  .chip { display:inline-block; border:1px solid var(--line); border-radius:999px; padding:.3rem .8rem; margin:.15rem .3rem .15rem 0;
          font-size:.8em; color:var(--mut); text-decoration:none; }
  .chip:hover { color:var(--fg); border-color:var(--dim); }
  .chip.dim { opacity:.5; }
  .keys { color:var(--dim); font-size:.75em; white-space:nowrap; }
  @media print {
    .beat { display:block !important; page-break-after:always; }
    header, footer { display:none; }
  }
</style></head>
<body>
<header>
  <span class="track">${title}</span>
  <span class="count"><b id="cur">00</b> / ${beatLabel(last)}</span>
</header>
<main><div class="wrap">${beats}</div></main>
<footer>
  <div>${chips}</div>
  <span class="keys">← → or space · +/− size · Esc closes</span>
</footer>
<script>
  var beats = [].slice.call(document.querySelectorAll('.beat'));
  var i = 0, scale = Number(localStorage.getItem('ttScale')) || 16;
  document.body.style.setProperty('--s', scale + 'px');
  function show(n) {
    i = Math.max(0, Math.min(beats.length - 1, n));
    beats.forEach(function (b, k) { b.classList.toggle('on', k === i); });
    document.getElementById('cur').textContent = String(i).padStart(2, '0');
    document.querySelector('main').scrollTop = 0;
  }
  function size(d) {
    scale = Math.max(12, Math.min(30, scale + d));
    document.body.style.setProperty('--s', scale + 'px');
    try { localStorage.setItem('ttScale', scale); } catch (e) {}
  }
  document.addEventListener('keydown', function (e) {
    var k = e.key;
    if (k === 'Escape') { window.close(); return; }
    if (k === 'ArrowRight' || k === 'ArrowDown' || k === ' ' || k === 'PageDown') { e.preventDefault(); show(i + 1); return; }
    if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp') { e.preventDefault(); show(i - 1); return; }
    if (k === 'Home') { e.preventDefault(); show(0); return; }
    if (k === 'End') { e.preventDefault(); show(beats.length - 1); return; }
    if (k === '+' || k === '=') { e.preventDefault(); size(1); return; }
    if (k === '-') { e.preventDefault(); size(-1); }
  });
  show(0);
</script>
</body></html>`;
}
