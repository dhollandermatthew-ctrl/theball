import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { useAppStore } from "@/domain/state";
import { TalkTrack, TalkTrackBeat, TalkTrackLine, TalkTrackLink, SavedArtifact } from "@/domain/types";
import { generateId, cn } from "@/domain/utils";
import { getSyncStatus } from "@/db/sync";
import { openArtifactWindow, readArtifactHtml } from "@/domain/openArtifact";
import { presentHtml, PresentLink } from "@/domain/presentHtml";
import { invoke } from "@tauri-apps/api/core";
import { open as shellOpen } from "@tauri-apps/plugin-shell";
import {
  DndContext, closestCenter, PointerSensor, useSensor, useSensors, DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext, useSortable, verticalListSortingStrategy,
  horizontalListSortingStrategy, arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Plus, Trash2, X, ChevronLeft, ChevronUp, ChevronDown, Link2, ExternalLink,
  FileText, Presentation, Search, GripVertical, Indent, Outdent, Copy,
  AlertTriangle, HelpCircle, Play, Minus, Rows3, Columns3, Check,
} from "lucide-react";

// =====================================================================
// TALK TRACKS
//
// A talk track is a list of BEATS. A beat is one moment in the talk —
// "02 — The choice" — and the lines are what you actually say on it.
//
// The artifact, deck or page you're talking over is an ATTACHMENT on the
// track, not its owner. One talk can run over a deck and a doc; the same
// artifact can be talked to three different ways for three audiences. So the
// link hangs off the track and never the reverse.
//
// TWO MODES, because the product has two jobs:
//
//   WRITE    — the editor. Beats, lines, attachments, reordering.
//   PRESENT  — delivery. One beat at a time, big, no controls, arrow keys.
//
// WRITING IS A TYPING SPEED PROBLEM. These get written live, in a meeting or
// straight after one, and the test is whether the structure keeps up with the
// thought: tab, bold, underline, tab, keep going. Three things follow from
// that and none of them is decoration:
//
//   - THREE levels, not two. This was 0|1 because I read "a point and its
//     sub-points" as the whole shape. His own notes run four deep. Tab-Tab
//     needs three; deeper still flattens to 2 rather than growing a level the
//     keyboard can't reach.
//   - BOLD AND UNDERLINE INLINE, which is why the line editor is a
//     contentEditable and not a textarea. A textarea cannot show emphasis, and
//     markers you have to read past (**like this**) are not the same thing as
//     seeing the stress of your own talk.
//   - TIGHT ROWS. Every pixel of leading between lines is a line that didn't
//     fit on screen while writing, and this is dense material.
//
// The Nov 2026 version of this screen led with audience/goal/keyMessages and
// put the beats last. It was opened twice and never filled in. The beats are
// the product; everything else was a form standing in front of them.
// =====================================================================

// ---------------------------------------------------------------------
// Inline formatting.
//
// Exactly three tags survive a round trip: b, u, i. A talk track pasted out of
// Word, Docs or a Claude artifact otherwise arrives carrying fonts, colours,
// class names and occasionally script — none of which belongs in a line of
// what you are going to say out loud, and all of which would then be rendered
// back by Present mode.
// ---------------------------------------------------------------------
const TAG_ALIAS: Record<string, "B" | "U" | "I"> = {
  B: "B", STRONG: "B", U: "U", INS: "U", I: "I", EM: "I",
};

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
}

function serializeInline(node: Node): string {
  let out = "";
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      out += escapeHtml(child.nodeValue || "");
      return;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return;
    const el = child as HTMLElement;
    if (el.tagName === "BR") { out += " "; return; }

    const inner = serializeInline(el);
    if (!inner.trim()) return;

    // Emphasis arrives as a tag OR as inline style — Google Docs exports
    // <span style="font-weight:700">, which is the same intent and would
    // otherwise be thrown away on paste.
    const mapped = TAG_ALIAS[el.tagName];
    const st = el.style;
    const weight = st?.fontWeight || "";
    const bold = mapped === "B" || weight === "bold" || parseInt(weight, 10) >= 600;
    const underline = mapped === "U" || (st?.textDecoration || "").includes("underline");
    const italic = mapped === "I" || st?.fontStyle === "italic";

    let s = inner;
    if (italic) s = `<i>${s}</i>`;
    if (underline) s = `<u>${s}</u>`;
    if (bold) s = `<b>${s}</b>`;
    out += s;
  });
  return out;
}

function cleanInlineHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  doc.body.querySelectorAll("script,style,meta,link").forEach((n) => n.remove());
  return serializeInline(doc.body).replace(/\s+/g, " ").trim();
}

function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  return (doc.body.textContent || "").replace(/\s+/g, " ").trim();
}

/** Render a line: its markup when it has any, otherwise its text ESCAPED.
 *  Never `text` as markup — a line reading "a < b" is not valid HTML, and
 *  every line written before Dec 2026 is plain text. */
const lineHtml = (line: TalkTrackLine): string =>
  line.html && line.html.trim() ? line.html : escapeHtml(line.text);

/** What counts as "draw a line here". Em- and en-dashes are in the set because
 *  macOS turns "--" into "—" as you type, so the thing he actually ends up
 *  with on screen is "—--", not "---". */
const RULE_RE = /^[-\u2013\u2014_*]{3,}$/;
const isRuleText = (t: string) => RULE_RE.test(t.trim());

const EMPTY_LINE = (): TalkTrackLine => ({ id: generateId(), text: "", html: "", level: 0 });

function newBeat(): TalkTrackBeat {
  return { id: generateId(), title: "", lines: [EMPTY_LINE()] };
}

export function newTalkTrack(title = ""): TalkTrack {
  const now = new Date().toISOString();
  return { id: generateId(), title, beats: [newBeat()], links: [], createdAt: now, updatedAt: now };
}

const beatLabel = (i: number) => String(i).padStart(2, "0");
const MAX_LEVEL = 2;

/** Speakers ask "how long does this run", never "how many lines is it". */
const WORDS_PER_MINUTE = 130;
function estimateMinutes(track: TalkTrack): number {
  const words = (track.beats ?? []).reduce(
    (n, b) =>
      n + b.title.split(/\s+/).filter(Boolean).length
        + b.lines.reduce((m, l) => m + l.text.split(/\s+/).filter(Boolean).length, 0),
    0
  );
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

// ---------------------------------------------------------------------
// Paste.
//
// Pasting is the main way a talk arrives — out of a note, a doc, an artifact.
// Two readings, in order of fidelity:
//
//   1. text/html with real list nesting. Depth comes from how deeply the <li>
//      sits inside <ul>/<ol>, which is exactly how his notes are written, and
//      bold and underline survive.
//   2. text/plain, where depth comes from leading whitespace.
//
// Either way a line dropped straight into one field would land as a single
// run with newlines buried in it: looks right, behaves like nothing.
// ---------------------------------------------------------------------
function levelFromIndent(raw: string): 0 | 1 | 2 {
  const lead = (raw.match(/^[\t ]*/)?.[0] ?? "").replace(/\t/g, "    ");
  return lead.length >= 6 ? 2 : lead.length >= 2 ? 1 : 0;
}

/** Strip list markers and outline numbering: "-", "•", "1.", "2)", "1.1.2". */
const stripMarker = (s: string) =>
  s.replace(/^\s*([-*•–—]|\d+(\.\d+)*[.)])\s+/, "").trim();

function parsePastedPlain(raw: string): TalkTrackLine[] {
  return raw
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      const raw = l.trim();
      const level = levelFromIndent(l);
      if (isRuleText(raw)) return { id: generateId(), text: "", html: "", level, rule: true };
      const text = stripMarker(l);
      return { id: generateId(), text, html: escapeHtml(text), level };
    })
    .filter((l) => l.text || l.rule);
}

function parsePastedHtml(html: string): TalkTrackLine[] | null {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const items = Array.from(doc.querySelectorAll("li"));
  if (items.length < 2) return null;

  return items
    .map((li) => {
      // Depth is how many lists this item is inside, minus its own.
      let depth = -1;
      let p: HTMLElement | null = li;
      while (p) {
        if (p.tagName === "UL" || p.tagName === "OL") depth++;
        p = p.parentElement;
      }
      // Drop nested lists before reading the text, or a parent swallows every
      // one of its children's lines and they all arrive twice.
      const clone = li.cloneNode(true) as HTMLElement;
      clone.querySelectorAll("ul,ol").forEach((n) => n.remove());
      const cleaned = cleanInlineHtml(clone.innerHTML);
      const raw = htmlToText(cleaned);
      const level = Math.min(MAX_LEVEL, Math.max(0, depth)) as 0 | 1 | 2;
      if (isRuleText(raw)) return { id: generateId(), html: "", text: "", level, rule: true };
      return { id: generateId(), html: cleaned, text: stripMarker(raw), level };
    })
    .filter((l) => l.text || l.rule);
}

function readPaste(e: React.ClipboardEvent): TalkTrackLine[] | null {
  const html = e.clipboardData.getData("text/html");
  const plain = e.clipboardData.getData("text/plain");
  if (html) {
    const fromHtml = parsePastedHtml(html);
    if (fromHtml && fromHtml.length) return fromHtml;
  }
  if (plain.includes("\n")) {
    const fromPlain = parsePastedPlain(plain);
    if (fromPlain.length) return fromPlain;
  }
  return null;
}

// ---------------------------------------------------------------------
// Copying a beat out.
//
// The inverse of the paste code above, and it has to stay that way: a beat
// copied out of one track must paste back into another as the same beat, not
// as one flat run of text. So it writes BOTH clipboard flavours —
//
//   text/plain  indented four spaces per level, which is what levelFromIndent
//               reads back, and what Slack or a plain note wants anyway.
//   text/html   a nested <ul>, which parsePastedHtml reads for depth and which
//               carries the bold and underline into Docs, Word or an email.
//
// Writing only text/plain would silently drop every bit of emphasis on the way
// out, which is the thing he spent the effort putting in.
// ---------------------------------------------------------------------
const INDENT = "    ";

const speaks = (l: TalkTrackLine) => Boolean(l.text.trim() || l.rule);

/** The shallowest level in a run — what a copied selection is rebased onto.
 *  A run grabbed from inside a beat usually starts at level 1, and pasting it
 *  somewhere else should keep its SHAPE, not its absolute depth. */
const baseLevel = (lines: TalkTrackLine[]): number => {
  const live = lines.filter(speaks);
  return live.length ? Math.min(...live.map((l) => l.level)) : 0;
};

function linesToPlain(lines: TalkTrackLine[], base = 0): string {
  return lines
    .filter(speaks)
    .map((l) => (l.rule ? "---" : INDENT.repeat(Math.max(0, l.level - base)) + l.text))
    .join("\n");
}

function linesToHtml(lines: TalkTrackLine[], base = 0): string {
  const out: string[] = ["<ul>"];
  let depth = 0;
  for (const line of lines) {
    if (!speaks(line)) continue;
    const level = Math.max(0, line.level - base);
    while (depth < level) { out.push("<ul>"); depth++; }
    while (depth > level) { out.push("</ul>"); depth--; }
    out.push(line.rule ? "<li><hr></li>" : `<li>${lineHtml(line)}</li>`);
  }
  while (depth > 0) { out.push("</ul>"); depth--; }
  out.push("</ul>");
  return out.join("");
}

const beatHead = (beat: TalkTrackBeat, index: number) =>
  `${beatLabel(index)} — ${beat.title}`.trim().replace(/—\s*$/, "").trim();

function beatToPlain(beat: TalkTrackBeat, index: number): string {
  const body = linesToPlain(beat.lines);
  return body ? `${beatHead(beat, index)}\n${body}` : beatHead(beat, index);
}

function beatToHtml(beat: TalkTrackBeat, index: number): string {
  return `<p><strong>${escapeHtml(beatHead(beat, index))}</strong></p>${linesToHtml(beat.lines)}`;
}

async function copyBeat(beat: TalkTrackBeat, index: number): Promise<boolean> {
  const plain = beatToPlain(beat, index);
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([plain], { type: "text/plain" }),
        "text/html": new Blob([beatToHtml(beat, index)], { type: "text/html" }),
      }),
    ]);
    return true;
  } catch {
    // Older webviews have no ClipboardItem. Plain text is worth more than
    // nothing, so fall back rather than failing the copy.
    try { await navigator.clipboard.writeText(plain); return true; } catch { return false; }
  }
}

// ---------------------------------------------------------------------
// One editable line.
//
// contentEditable, uncontrolled on purpose: writing React state back into the
// node on every keystroke moves the caret to the end of the line, so the node
// owns its own text while focused and only accepts an outside value when it
// does not have focus.
// ---------------------------------------------------------------------
const LEVEL_INDENT = ["pl-0", "pl-6", "pl-11"];
const LEVEL_TEXT = [
  "text-[15px] font-medium text-slate-800",
  "text-[14px] text-slate-600",
  "text-[13px] text-slate-500",
];

/** Which lines the browser selection touches.
 *
 *  Every line is its own contentEditable, so a drag across three of them gives
 *  one Selection whose anchor and focus sit in DIFFERENT elements — and the
 *  keydown only fires on the focused one. Without reading the selection, Tab
 *  can only ever indent the single line the caret happens to be in. */
function selectedLineIds(): { from: string; to: string } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const lineOf = (n: Node | null): string | null => {
    const el = n instanceof Element ? n : n?.parentElement ?? null;
    return el?.closest("[data-line-id]")?.getAttribute("data-line-id") ?? null;
  };
  const from = lineOf(sel.anchorNode);
  const to = lineOf(sel.focusNode);
  return from && to ? { from, to } : null;
}

// ---------------------------------------------------------------------
// A SELECTION IS A RANGE OF LINES, across beats if it reaches that far.
//
// Each line is its own editing host, so the browser will happily highlight a
// run of them but can copy, cut or delete almost none of it: ⌘C returns the
// bare text with every level flattened, and Backspace reaches only the one
// line the caret sits in. That is the "too rigid" complaint — he could grab a
// whole beat or nothing, and then hand-delete the lines he didn't want.
//
// So the editor reads the selection itself and works in WHOLE LINES. A run
// that starts mid-line still takes that line entire: the thing being moved is
// an outline, and half a bullet with its indentation gone is not one. ⌘Z makes
// that safe to be wrong about.
// ---------------------------------------------------------------------
type LinePos = { b: number; l: number };

function locateLine(beats: TalkTrackBeat[], id: string): LinePos | null {
  for (let b = 0; b < beats.length; b++) {
    const l = beats[b].lines.findIndex((line) => line.id === id);
    if (l !== -1) return { b, l };
  }
  return null;
}

/** The selected run in document order, or null when the selection is a caret,
 *  sits in one line only, or isn't in the lines at all. */
function selectedRange(beats: TalkTrackBeat[]): { from: LinePos; to: LinePos } | null {
  const ids = selectedLineIds();
  if (!ids || ids.from === ids.to) return null;
  const a = locateLine(beats, ids.from);
  const z = locateLine(beats, ids.to);
  if (!a || !z) return null;
  const forward = a.b < z.b || (a.b === z.b && a.l <= z.l);
  return forward ? { from: a, to: z } : { from: z, to: a };
}

/** The range split per beat, so a copy can label each beat it crossed. */
function rangeSegments(
  beats: TalkTrackBeat[], from: LinePos, to: LinePos,
): { index: number; beat: TalkTrackBeat; start: number; end: number }[] {
  const out = [];
  for (let b = from.b; b <= to.b && b < beats.length; b++) {
    const start = b === from.b ? from.l : 0;
    const end = b === to.b ? to.l : beats[b].lines.length - 1;
    if (end >= start) out.push({ index: b, beat: beats[b], start, end });
  }
  return out;
}

const rangeLines = (beats: TalkTrackBeat[], from: LinePos, to: LinePos): TalkTrackLine[] =>
  rangeSegments(beats, from, to).flatMap((s) => s.beat.lines.slice(s.start, s.end + 1));

/** What the clipboard gets. Within one beat it is just the lines, rebased so
 *  the shape survives; across beats each beat's header comes with it, which is
 *  the same text `parsePastedPlain` reads back. */
function rangeToClipboard(beats: TalkTrackBeat[], from: LinePos, to: LinePos) {
  const segments = rangeSegments(beats, from, to);
  const multi = segments.length > 1;
  const base = baseLevel(rangeLines(beats, from, to));
  const plain: string[] = [];
  const html: string[] = [];
  for (const s of segments) {
    const lines = s.beat.lines.slice(s.start, s.end + 1);
    if (!multi && !lines.some(speaks)) continue;
    if (multi) {
      plain.push(beatHead(s.beat, s.index));
      html.push(`<p><strong>${escapeHtml(beatHead(s.beat, s.index))}</strong></p>`);
    }
    const body = linesToPlain(lines, base);
    if (body) plain.push(body);
    if (lines.some(speaks)) html.push(linesToHtml(lines, base));
  }
  return { plain: plain.join(multi ? "\n\n" : "\n"), html: html.join("") };
}

/** Remove the run. A beat that loses every line keeps one empty one, because a
 *  beat with no lines has nowhere to put the caret back. */
function removeRange(beats: TalkTrackBeat[], from: LinePos, to: LinePos): TalkTrackBeat[] {
  const next = [...beats];
  for (const s of rangeSegments(beats, from, to)) {
    const kept = [...s.beat.lines.slice(0, s.start), ...s.beat.lines.slice(s.end + 1)];
    next[s.index] = { ...s.beat, lines: kept.length ? kept : [EMPTY_LINE()] };
  }
  return next;
}

/** Shift every selected line by one level, keeping the shape of the block.
 *
 *  One delta for the whole run, capped by each beat's own first selected line:
 *  a run can never end up deeper than one below the line above it, and never
 *  past 0 on the way out. */
function shiftRange(
  beats: TalkTrackBeat[], from: LinePos, to: LinePos, dir: 1 | -1,
): TalkTrackBeat[] {
  const segments = rangeSegments(beats, from, to);
  if (!segments.length) return beats;

  let delta: number;
  if (dir === 1) {
    delta = 1;
    for (const s of segments) {
      const above = s.start === 0 ? null : s.beat.lines[s.start - 1];
      const ceiling = above ? Math.min(MAX_LEVEL, above.level + 1) : 0;
      delta = Math.min(delta, Math.max(0, ceiling - s.beat.lines[s.start].level));
    }
  } else {
    const shallowest = Math.min(...rangeLines(beats, from, to).map((l) => l.level));
    delta = -Math.min(1, shallowest);
  }
  if (delta === 0) return beats;

  const next = [...beats];
  for (const s of segments) {
    next[s.index] = {
      ...s.beat,
      lines: s.beat.lines.map((l, k) =>
        k >= s.start && k <= s.end
          ? { ...l, level: Math.max(0, Math.min(MAX_LEVEL, l.level + delta)) as 0 | 1 | 2 }
          : l),
    };
  }
  return next;
}

/** Drop lines into a beat at `at`, re-levelled so the first one can't land
 *  deeper than that position allows and the rest keep their shape. */
function insertLines(
  beats: TalkTrackBeat[], at: LinePos, incoming: TalkTrackLine[], replaceAt = false,
): TalkTrackBeat[] {
  if (!incoming.length) return beats;
  const beat = beats[at.b];
  if (!beat) return beats;
  const above = beat.lines[at.l - 1];
  const ceiling = at.l === 0 ? 0 : Math.min(MAX_LEVEL, above.level + 1);
  const shift = Math.max(0, incoming[0].level - ceiling);
  const levelled = incoming.map((l) => ({
    ...l,
    level: Math.max(0, Math.min(MAX_LEVEL, l.level - shift)) as 0 | 1 | 2,
  }));
  const lines = [...beat.lines];
  lines.splice(at.l, replaceAt ? 1 : 0, ...levelled);
  const next = [...beats];
  next[at.b] = { ...beat, lines };
  return next;
}

function focusEnd(el: HTMLElement | null) {
  if (!el) return;
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

const LineEditor = ({
  line, index, beatIndex, assignRef, onChange, onKeyDown, onPaste,
}: {
  line: TalkTrackLine;
  index: number;
  beatIndex: number;
  assignRef: (el: HTMLDivElement | null) => void;
  onChange: (updates: Partial<TalkTrackLine>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onPaste: (e: React.ClipboardEvent<HTMLDivElement>) => void;
}) => {
  const el = useRef<HTMLDivElement | null>(null);
  const incoming = lineHtml(line);

  useEffect(() => {
    const node = el.current;
    if (!node) return;
    // Never overwrite what is being typed.
    if (document.activeElement === node) return;
    if (node.innerHTML !== incoming) node.innerHTML = incoming;
  }, [incoming]);

  const commit = () => {
    const node = el.current;
    if (!node) return;
    const cleaned = cleanInlineHtml(node.innerHTML);
    onChange({ html: cleaned, text: htmlToText(cleaned) });
  };

  const levelName = line.level === 0 ? "point" : line.level === 1 ? "sub-point" : "sub-sub-point";

  return (
    <div className="relative min-w-0 flex-1">
      <div
        ref={(node) => { el.current = node; assignRef(node); }}
        data-line-id={line.id}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-label={`Beat ${beatLabel(beatIndex)}, ${levelName} ${index + 1}`}
        onInput={commit}
        onBlur={commit}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        className={cn(
          "w-full rounded leading-snug outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60",
          "[&_b]:font-bold [&_u]:underline [&_u]:underline-offset-2 [&_i]:italic",
          LEVEL_TEXT[line.level]
        )}
      />
      {!line.text && (
        <span
          className={cn(
            "pointer-events-none absolute left-0 top-0 select-none leading-snug text-slate-400",
            LEVEL_TEXT[line.level].replace(/text-slate-\d+/, "")
          )}
        >
          {index === 0 ? "What you say…" : ""}
        </span>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------
// PRESENT — the delivery surface.
// ---------------------------------------------------------------------
const PRESENT_LEVEL = [
  { size: 24, cls: "font-semibold text-slate-900", pad: "pl-0", dot: 9, dotCls: "bg-slate-400" },
  { size: 20, cls: "text-slate-700", pad: "pl-10", dot: 7, dotCls: "bg-slate-300" },
  { size: 17, cls: "text-slate-500", pad: "pl-20", dot: 6, dotCls: "bg-slate-300" },
];

function PresentMode({
  track, onExit, onOpenLink,
}: {
  track: TalkTrack;
  onExit: () => void;
  onOpenLink: (link: TalkTrackLink) => void;
}) {
  const [index, setIndex] = useState(0);
  const [scale, setScale] = useState<number>(() => {
    try { return Number(localStorage.getItem("talkTrackPresentScale")) || 1; } catch { return 1; }
  });

  useEffect(() => {
    try { localStorage.setItem("talkTrackPresentScale", String(scale)); } catch { /* blocked */ }
  }, [scale]);

  const last = Math.max(0, track.beats.length - 1);
  const go = useCallback(
    (d: number) => setIndex((i) => Math.min(last, Math.max(0, i + d))), [last]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onExit(); return; }
      if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === " " || e.key === "PageDown") {
        e.preventDefault(); go(1); return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp") {
        e.preventDefault(); go(-1); return;
      }
      if (e.key === "Home") { e.preventDefault(); setIndex(0); return; }
      if (e.key === "End") { e.preventDefault(); setIndex(last); return; }
      if (e.key === "+" || e.key === "=") { e.preventDefault(); setScale((s) => Math.min(1.6, s + 0.1)); return; }
      if (e.key === "-") { e.preventDefault(); setScale((s) => Math.max(0.8, s - 0.1)); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, last, onExit]);

  const beat = track.beats[index];
  if (!beat) return null;
  const px = (n: number) => `${Math.round(n * scale)}px`;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-white"
      role="region"
      aria-label={`Presenting ${track.title || "untitled talk track"}`}
    >
      <header className="flex shrink-0 items-center justify-between gap-4 px-8 pt-6">
        <span className="min-w-0 truncate text-sm font-medium text-slate-500">
          {track.title || "Untitled talk track"}
        </span>
        <div className="flex shrink-0 items-center gap-4">
          <div className="flex items-center gap-1">
            <button onClick={() => setScale((s) => Math.max(0.8, s - 0.1))} aria-label="Smaller text"
              className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"><Minus size={14} /></button>
            <button onClick={() => setScale((s) => Math.min(1.6, s + 0.1))} aria-label="Larger text"
              className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"><Plus size={14} /></button>
          </div>
          <span className="tabular-nums text-sm font-semibold text-slate-600" aria-live="polite">
            {beatLabel(index)} <span className="text-slate-400">/</span> {beatLabel(last)}
          </span>
          <button onClick={onExit}
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900">
            Done <span className="ml-1 text-slate-500">Esc</span>
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 items-start overflow-y-auto px-8 py-8">
        <div className="mx-auto w-full max-w-4xl">
          <div className="flex items-baseline gap-5">
            <span className="shrink-0 font-bold tabular-nums leading-none text-slate-300"
              style={{ fontSize: px(56) }}>{beatLabel(index)}</span>
            <h2 className="font-bold leading-tight text-slate-900" style={{ fontSize: px(34) }}>
              {beat.title || <span className="text-slate-400">Untitled beat</span>}
            </h2>
          </div>

          <ul className="mt-8 space-y-2.5">
            {beat.lines.filter((l) => l.text.trim() || l.rule).map((line) => {
              if (line.rule) {
                return (
                  <li key={line.id} className={cn("py-2", PRESENT_LEVEL[line.level].pad)}>
                    <span className="block h-px bg-slate-200" role="separator" />
                  </li>
                );
              }
              const L = PRESENT_LEVEL[line.level];
              return (
                <li key={line.id} className={cn("flex items-start gap-3", L.pad)}>
                  <span className={cn("shrink-0 rounded-full", L.dotCls)}
                    style={{
                      width: px(L.dot), height: px(L.dot),
                      marginTop: px(line.level === 0 ? 13 : line.level === 1 ? 11 : 10),
                    }} />
                  <span
                    className={cn("leading-snug [&_b]:font-bold [&_u]:underline [&_u]:underline-offset-4 [&_i]:italic", L.cls)}
                    style={{ fontSize: px(L.size) }}
                    dangerouslySetInnerHTML={{ __html: lineHtml(line) }}
                  />
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-slate-100 px-8 py-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {(track.links ?? []).map((link) => (
            <button key={link.id} onClick={() => onOpenLink(link)}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1 text-[13px] text-slate-600 hover:border-slate-300 hover:text-slate-900">
              {link.artifactId ? <FileText size={12} className="text-blue-500" /> : <Link2 size={12} className="text-slate-500" />}
              <span className="max-w-[260px] truncate">{link.label}</span>
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button onClick={() => go(-1)} disabled={index === 0} aria-label="Previous beat"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-25 disabled:hover:bg-transparent"><ChevronLeft size={20} /></button>
          <button onClick={() => go(1)} disabled={index === last} aria-label="Next beat"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-25 disabled:hover:bg-transparent"><ChevronLeft size={20} className="rotate-180" /></button>
        </div>
      </footer>
    </div>
  );
}

/** Print lays the WHOLE track out flat — every beat, in order. */
const PRINT_LEVEL = ["font-medium", "ml-6 text-[13px]", "ml-12 text-[12px] text-slate-600"];

function PrintSheet({ track }: { track: TalkTrack }) {
  return (
    <div className="hidden print:block">
      <h1 className="mb-6 text-2xl font-bold">{track.title || "Untitled talk track"}</h1>
      {track.beats.map((beat, i) => (
        <section key={beat.id} className="mb-6" style={{ breakInside: "avoid" }}>
          <h2 className="mb-2 text-lg font-bold">
            <span className="mr-3 tabular-nums text-slate-400">{beatLabel(i)}</span>
            {beat.title}
          </h2>
          <ul>
            {beat.lines.filter((l) => l.text.trim() || l.rule).map((line) => line.rule ? (
              <li key={line.id} className={cn("my-1.5", PRINT_LEVEL[line.level])}>
                <span className="block h-px bg-slate-300" />
              </li>
            ) : (
              <li key={line.id}
                className={cn("mb-0.5 [&_b]:font-bold [&_u]:underline [&_i]:italic", PRINT_LEVEL[line.level])}
                dangerouslySetInnerHTML={{ __html: lineHtml(line) }} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------
// Keyboard reference.
// ---------------------------------------------------------------------
const SHORTCUTS: Array<[string, string]> = [
  ["Enter", "New line, same level"],
  ["Tab / ⇧Tab", "In one level / out one — three deep"],
  ["Drag + Tab", "Indent every line you've dragged over"],
  ["Drag + ⌘C", "Copy the run, indentation and bold intact"],
  ["Drag + ⌫", "Delete the run — ⌘X cuts it, paste replaces it"],
  ["⌘Z / ⇧⌘Z", "Undo / redo"],
  ["⌘B / ⌘U", "Bold / underline"],
  ["⌘] / ⌘[", "In / out, leaving Tab free"],
  ["⌘Enter", "New beat, right after this one"],
  ["Esc", "Leave the line, then leave the track"],
  ["Backspace", "Empty line steps out, then deletes"],
  ["--- ⏎", "A divider across the beat"],
  ["Paste", "An outline pastes as an outline, bold and all"],
  ["⇧⌘P", "Present — in a window of its own"],
];

function ShortcutCard({ onClose }: { onClose: () => void }) {
  return (
    <>
      <div className="fixed inset-0 z-10" onClick={onClose} />
      <div className="absolute right-0 top-full z-20 mt-2 w-[400px] rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
        <p className="mb-2 px-1 text-[11px] font-bold uppercase tracking-wider text-slate-500">Keyboard</p>
        <dl className="space-y-1.5">
          {SHORTCUTS.map(([key, what]) => (
            <div key={key} className="flex items-baseline gap-3 px-1">
              <dt className="w-24 shrink-0 font-mono text-[12px] text-slate-700">{key}</dt>
              <dd className="flex-1 text-[13px] text-slate-600">{what}</dd>
            </div>
          ))}
        </dl>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------
// One beat in the editor.
// ---------------------------------------------------------------------
// A beat's column on the Board. The default is a compromise; the drag is the
// point. "Sometimes it's just really short, horizontally speaking. Sometimes
// it's bigger" — a beat of four-word lines reads better narrow, and narrow
// means more of the talk is on screen, which is what the Board is for. A beat
// of full sentences needs the room or every line wraps three times.
const BOARD_WIDTH = 320;
const BOARD_MIN = 200;
const BOARD_MAX = 820;

const clampWidth = (n: number) => Math.round(Math.min(BOARD_MAX, Math.max(BOARD_MIN, n)));

const BULLET = [
  "mt-[8px] h-1.5 w-1.5 bg-slate-500",
  "mt-[8px] h-1 w-1 bg-slate-400",
  "mt-[7px] h-1 w-1 border border-slate-400 bg-transparent",
];

function BeatCard({
  beat, index, isLast, board, collapsed, onToggleCollapse, onChange, onDelete, onMove, onAddBeatAfter,
}: {
  beat: TalkTrackBeat;
  index: number;
  isLast: boolean;
  board: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onChange: (updates: Partial<TalkTrackBeat>) => void;
  onDelete: () => void;
  onMove: (dir: -1 | 1) => void;
  onAddBeatAfter: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: beat.id });
  const lineRefs = useRef<Record<string, HTMLDivElement | null>>({});
  // Live width while dragging. The committed value only lands on pointer-up,
  // so a resize is one store write and one sync row, not sixty.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const width = dragWidth ?? beat.width ?? BOARD_WIDTH;

  function startResize(e: React.PointerEvent) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = width;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    // A resize drags across the beat's own text, and without this the browser
    // selects every line it passes over — the column resizes AND the card ends
    // up highlighted blue.
    const priorSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    let latest = startW;

    const move = (ev: PointerEvent) => {
      latest = clampWidth(startW + (ev.clientX - startX));
      setDragWidth(latest);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.body.style.userSelect = priorSelect;
      setDragWidth(null);
      if (latest !== (beat.width ?? BOARD_WIDTH)) onChange({ width: latest });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  const titleRef = useRef<HTMLInputElement | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);

  useEffect(() => {
    if (!focusId) return;
    focusEnd(lineRefs.current[focusId]);
    setFocusId(null);
  }, [focusId, beat.lines.length]);

  const setLines = (lines: TalkTrackLine[]) => onChange({ lines });
  const updateLine = (id: string, updates: Partial<TalkTrackLine>) =>
    setLines(beat.lines.map((l) => (l.id === id ? { ...l, ...updates } : l)));

  /** A line may sit at most one level deeper than the line above it, so Tab
   *  can never produce a sub-sub-point hanging under nothing. */
  const maxLevelAt = (i: number): 0 | 1 | 2 =>
    i === 0 ? 0 : (Math.min(MAX_LEVEL, beat.lines[i - 1].level + 1) as 0 | 1 | 2);

  /** Shift a whole run of lines by one level, keeping their shape.
   *
   *  Every line moves by the SAME delta, so the structure inside the block
   *  survives — three lines at 0/1/1 become 1/2/2, not all flattened to one
   *  level. The delta is capped by the block's own edges: it can't push the
   *  first line deeper than one below the line above the block, and it can't
   *  pull the shallowest line past 0. Returns false when the keystroke wasn't
   *  a multi-line one, so the caller falls through to the single-line path. */
  /** True when the selection runs past this beat's own lines. The track-level
   *  handler owns a range like that, so every key that acts on a selection
   *  must fall through to it rather than acting on the caret's line alone. */
  function selectionLeftBeat(): boolean {
    const sel = selectedLineIds();
    if (!sel || sel.from === sel.to) return false;
    const mine = (id: string) => beat.lines.some((l) => l.id === id);
    return !mine(sel.from) || !mine(sel.to);
  }

  /** True while more than one line is highlighted, here or across beats. */
  function multiLineSelection(): boolean {
    const sel = selectedLineIds();
    return Boolean(sel && sel.from !== sel.to);
  }

  function blockIndent(dir: 1 | -1): boolean {
    const sel = selectedLineIds();
    if (!sel || sel.from === sel.to) return false;
    const a0 = beat.lines.findIndex((l) => l.id === sel.from);
    const b0 = beat.lines.findIndex((l) => l.id === sel.to);
    if (a0 === -1 || b0 === -1) return false;
    const a = Math.min(a0, b0), b = Math.max(a0, b0);

    const delta = dir === 1
      ? Math.min(1, Math.max(0, maxLevelAt(a) - beat.lines[a].level))
      : -Math.min(1, Math.min(...beat.lines.slice(a, b + 1).map((l) => l.level)));

    // Still consumed even when it can't move — Tab must never insert a tab
    // character or jump focus out of the editor.
    if (delta !== 0) {
      setLines(beat.lines.map((l, k) =>
        k >= a && k <= b
          ? { ...l, level: Math.max(0, Math.min(MAX_LEVEL, l.level + delta)) as 0 | 1 | 2 }
          : l));
    }
    return true;
  }

  const indent = (i: number, dir: 1 | -1) => {
    const line = beat.lines[i];
    const next = dir === 1
      ? Math.min(maxLevelAt(i), line.level + 1)
      : Math.max(0, line.level - 1);
    if (next !== line.level) updateLine(line.id, { level: next as 0 | 1 | 2 });
  };

  function handlePaste(e: React.ClipboardEvent<HTMLDivElement>, i: number) {
    if (multiLineSelection()) return;   // handled on the way down by the track
    const parsed = readPaste(e);
    if (!parsed) return;           // single plain line — let the browser insert it
    e.preventDefault();

    // The first pasted line can't be deeper than this position allows, and the
    // rest shift with it, or an outline pasted at the top arrives orphaned.
    const ceiling = maxLevelAt(i);
    const shift = Math.max(0, parsed[0].level - ceiling);
    const levelled = parsed.map((l) => ({
      ...l,
      level: Math.max(0, Math.min(MAX_LEVEL, l.level - shift)) as 0 | 1 | 2,
    }));

    const occupied = beat.lines[i].text.trim().length > 0;
    const next = [...beat.lines];
    next.splice(occupied ? i + 1 : i, occupied ? 0 : 1, ...levelled);
    setLines(next);
    setFocusId(levelled[levelled.length - 1].id);
  }

  // The title is where a new beat puts the caret, so it is the field a pasted
  // outline lands in first — and an <input> silently eats every newline.
  function handleTitlePaste(e: React.ClipboardEvent<HTMLInputElement>) {
    const parsed = readPaste(e);
    if (!parsed || parsed.length < 2) return;
    e.preventDefault();
    const [first, ...rest] = parsed;
    const base = rest.length ? Math.min(...rest.map((l) => l.level)) : 0;
    onChange({
      title: first.text,
      lines: rest.length
        ? rest.map((l) => ({ ...l, level: Math.max(0, l.level - base) as 0 | 1 | 2 }))
        : beat.lines,
    });
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>, i: number) {
    const line = beat.lines[i];
    const mod = e.metaKey || e.ctrlKey;

    // Bold and underline, applied to the selection as you type. execCommand is
    // deprecated and still the only thing that does this in a contentEditable;
    // the result is normalised back to <b>/<u> when the line commits.
    if (mod && (e.key === "b" || e.key === "B")) {
      e.preventDefault(); document.execCommand("bold"); return;
    }
    if (mod && (e.key === "u" || e.key === "U")) {
      e.preventDefault(); document.execCommand("underline"); return;
    }

    if (e.key === "Enter" && mod) { e.preventDefault(); onAddBeatAfter(); return; }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const fresh: TalkTrackLine = { id: generateId(), text: "", html: "", level: line.level };
      const next = [...beat.lines];
      // "---" then Enter becomes a divider, the way it does everywhere else.
      // He already types it by hand; this just stops it being a bullet that
      // says "-----" out loud.
      if (isRuleText(line.text)) {
        next[i] = { ...line, text: "", html: "", rule: true };
      }
      next.splice(i + 1, 0, fresh);
      setLines(next);
      setFocusId(fresh.id);
      return;
    }

    // Esc is the way out. Tab is bound to indent, so without this there is no
    // escape from a line without reaching for the mouse — a keyboard trap, and
    // a WCAG 2.1.2 failure.
    if (e.key === "Escape") { e.preventDefault(); titleRef.current?.focus(); return; }

    if (mod && (e.key === "]" || e.key === "[")) {
      if (selectionLeftBeat()) return;
      const dir = e.key === "]" ? 1 : -1;
      e.preventDefault();
      if (!blockIndent(dir)) indent(i, dir);
      return;
    }

    if (e.key === "Tab") {
      if (selectionLeftBeat()) return;
      const dir = e.shiftKey ? -1 : 1;
      e.preventDefault();
      if (!blockIndent(dir)) indent(i, dir);
      return;
    }

    // A highlighted run is a range, not a caret: deleting it is the track's
    // job. Without this, Backspace on a three-line selection would quietly
    // remove only the empty line the caret happened to be in.
    if ((e.key === "Backspace" || e.key === "Delete") && multiLineSelection()) return;

    if (e.key === "Backspace" && !line.text) {
      e.preventDefault();
      // Step out before deleting: on a nested empty line Backspace is far more
      // often "wrong level" than "wrong line".
      if (line.level > 0) { indent(i, -1); return; }
      // A divider has no text to backspace through, so the empty line under it
      // is the only place it can be deleted from the keyboard.
      const above = beat.lines[i - 1];
      if (above?.rule) { setLines(beat.lines.filter((l) => l.id !== above.id)); return; }
      if (beat.lines.length === 1) return;
      setLines(beat.lines.filter((l) => l.id !== line.id));
      if (above) setFocusId(above.id);
      return;
    }

    // Step over dividers: they have no caret to land in.
    const nextEditable = (from: number, step: 1 | -1) => {
      for (let k = from + step; k >= 0 && k < beat.lines.length; k += step) {
        if (!beat.lines[k].rule) return beat.lines[k].id;
      }
      return null;
    };
    if (e.key === "ArrowUp") { const t = nextEditable(i, -1); if (t) { e.preventDefault(); setFocusId(t); } }
    if (e.key === "ArrowDown") { const t = nextEditable(i, 1); if (t) { e.preventDefault(); setFocusId(t); } }
  }

  const filled = beat.lines.filter((l) => l.text.trim()).length;

  return (
    <section
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: dragWidth === null ? transition : "none",
        ...(board ? { width } : null),
      }}
      className={cn("group/beat rounded-2xl border border-slate-200 bg-white shadow-sm",
        // On the board a beat is a COLUMN: fixed width so the row of them
        // reads as the shape of the talk, and its own scroll so one fifty-line
        // beat doesn't set the height of the six short ones beside it.
        board && "relative flex shrink-0 flex-col self-stretch overflow-hidden",
        isDragging && "opacity-60 shadow-lg")}
      aria-label={`Beat ${beatLabel(index)}: ${beat.title || "untitled"}`}
    >
      <h3 className="sr-only">{`Beat ${beatLabel(index)}: ${beat.title || "untitled"}`}</h3>

      <header className={cn("flex items-center gap-2 px-4 pb-1 pt-3",
        board && "shrink-0 border-b border-slate-100 bg-white")}>
        <button {...attributes} {...listeners}
          aria-label={`Drag beat ${beatLabel(index)} to reorder`}
          className="-ml-1 cursor-grab rounded p-1 text-slate-400 opacity-0 transition-opacity hover:text-slate-700 focus-visible:opacity-100 group-hover/beat:opacity-100 active:cursor-grabbing">
          <GripVertical size={14} />
        </button>

        <button onClick={onToggleCollapse} aria-expanded={!collapsed}
          aria-label={collapsed ? `Expand beat ${beatLabel(index)}` : `Collapse beat ${beatLabel(index)}`}
          className="shrink-0 rounded px-1 text-[13px] font-bold tabular-nums tracking-[0.1em] text-slate-600 hover:bg-slate-100">
          {beatLabel(index)}
        </button>

        <input
          ref={titleRef}
          value={beat.title}
          onChange={(e) => onChange({ title: e.target.value })}
          onPaste={handleTitlePaste}
          placeholder="What this beat is"
          aria-label={`Beat ${beatLabel(index)} title`}
          className={cn(
            "min-w-0 flex-1 rounded bg-transparent font-semibold text-slate-800 placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60",
            board ? "text-[14px]" : "text-[17px]"
          )}
        />

        {collapsed && filled > 0 && (
          <span className="shrink-0 text-xs text-slate-500">{filled} {filled === 1 ? "line" : "lines"}</span>
        )}

        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/beat:opacity-100">
          <button onClick={() => onMove(-1)} disabled={index === 0}
            aria-label={`Move beat ${beatLabel(index)} up`} title="Move up"
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30 disabled:hover:bg-transparent"><ChevronUp size={14} /></button>
          <button onClick={() => onMove(1)} disabled={isLast}
            aria-label={`Move beat ${beatLabel(index)} down`} title="Move down"
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30 disabled:hover:bg-transparent"><ChevronDown size={14} /></button>
          <button
            onClick={async () => { if (await copyBeat(beat, index)) { setCopied(true); setTimeout(() => setCopied(false), 1600); } }}
            aria-label={`Copy beat ${beatLabel(index)}`}
            title="Copy the whole beat — pastes back as beats, keeps the bold"
            className={cn("rounded p-1.5", copied ? "text-emerald-600" : "text-slate-500 hover:bg-slate-100 hover:text-slate-800")}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
          <button onClick={onDelete} aria-label={`Delete beat ${beatLabel(index)}`} title="Delete beat"
            className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600"><Trash2 size={14} /></button>
        </div>
      </header>

      {!collapsed && (
        <div className={cn("px-4 pb-3", board && "min-h-0 flex-1 overflow-y-auto pt-2")}>
          {beat.lines.map((line, i) => line.rule ? (
            <div key={line.id}
              className={cn("group/line flex items-center gap-2 py-1.5", LEVEL_INDENT[line.level])}>
              <span className="h-px flex-1 bg-slate-300" role="separator" aria-label="Divider" />
              <button
                onClick={() => setLines(beat.lines.filter((l) => l.id !== line.id))}
                aria-label="Delete divider" title="Delete divider"
                className="shrink-0 rounded p-1 text-slate-500 opacity-0 transition-opacity hover:bg-red-50 hover:text-red-600 focus-visible:opacity-100 group-hover/line:opacity-100">
                <X size={12} />
              </button>
            </div>
          ) : (
            <div key={line.id}
              className={cn("group/line flex items-start gap-2 py-px", LEVEL_INDENT[line.level])}>
              <span className={cn("shrink-0 rounded-full", BULLET[line.level])} />
              <LineEditor
                line={line}
                index={i}
                beatIndex={index}
                assignRef={(el) => { lineRefs.current[line.id] = el; }}
                onChange={(u) => updateLine(line.id, u)}
                onKeyDown={(e) => handleKeyDown(e, i)}
                onPaste={(e) => handlePaste(e, i)}
              />
              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/line:opacity-100">
                <button onClick={() => indent(i, line.level > 0 ? -1 : 1)}
                  disabled={i === 0 && line.level === 0}
                  aria-label={line.level > 0 ? "Outdent line" : "Indent line"}
                  title={line.level > 0 ? "Outdent (⇧Tab)" : "Indent (Tab)"}
                  className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-0">
                  {line.level > 0 ? <Outdent size={12} /> : <Indent size={12} />}
                </button>
                <button
                  onClick={() => {
                    if (beat.lines.length === 1) { updateLine(line.id, { text: "", html: "", level: 0 }); return; }
                    setLines(beat.lines.filter((l) => l.id !== line.id));
                  }}
                  aria-label="Delete line" title="Delete line"
                  className="rounded p-1 text-slate-500 hover:bg-red-50 hover:text-red-600"><X size={12} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      {board && (
        // Drag the edge to resize; double-click puts it back to the default.
        // Not on the dnd-kit grip, so a resize can never start a reorder.
        <div
          onPointerDown={startResize}
          onDoubleClick={() => onChange({ width: undefined })}
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize beat ${beatLabel(index)} — ${Math.round(width)} pixels`}
          title="Drag to resize · double-click to reset"
          className={cn(
            "absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none",
            "after:absolute after:inset-y-2 after:right-[3px] after:w-0.5 after:rounded-full after:bg-slate-300 after:opacity-0 after:transition-opacity hover:after:opacity-100",
            dragWidth !== null && "after:bg-amber-500 after:opacity-100"
          )}
        />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------
// Attachments: what you're talking over.
// ---------------------------------------------------------------------
function LinksBar({
  track, onChange, onOpenLink,
}: {
  track: TalkTrack;
  onChange: (links: TalkTrackLink[]) => void;
  onOpenLink: (link: TalkTrackLink) => void;
}) {
  const savedArtifacts = useAppStore((s) => s.savedArtifacts);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const pool = useMemo(
    () => savedArtifacts
      .filter((a) => !track.links.some((l) => l.artifactId === a.id))
      .sort((a, b) => (b.updatedAt || b.createdAt || "").localeCompare(a.updatedAt || a.createdAt || "")),
    [savedArtifacts, track.links]
  );
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (q ? pool.filter((a) => a.title.toLowerCase().includes(q)) : pool).slice(0, 8);
  }, [pool, query]);

  useEffect(() => { setActive(0); }, [query]);

  const isUrl = /^https?:\/\//i.test(query.trim());
  const add = (link: TalkTrackLink) => { onChange([...track.links, link]); setPicking(false); setQuery(""); };
  const addUrl = () => {
    const url = query.trim();
    let label = url;
    try { label = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep raw */ }
    add({ id: generateId(), label, url });
  };

  const brokenFor = (link: TalkTrackLink): boolean => {
    if (!link.artifactId) return false;
    const a: SavedArtifact | undefined = savedArtifacts.find((x) => x.id === link.artifactId);
    if (!a) return true;
    return !a.htmlContent && !a.filePath && !a.url;
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {track.links.map((link) => {
        const broken = brokenFor(link);
        return (
          <span key={link.id}
            className={cn("group/link inline-flex items-center gap-1.5 rounded-full border bg-white py-1 pl-2.5 pr-1.5 text-[13px] shadow-sm",
              broken ? "border-amber-300 text-amber-800" : "border-slate-200 text-slate-600")}>
            {broken ? <AlertTriangle size={12} className="shrink-0 text-amber-600" />
              : link.artifactId ? <FileText size={12} className="shrink-0 text-blue-500" />
              : <Link2 size={12} className="shrink-0 text-slate-500" />}
            <button onClick={() => onOpenLink(link)}
              className="max-w-[260px] truncate rounded hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60"
              title={broken ? "Nothing stored for this artifact — it won't open"
                : link.artifactId ? "Opens in its own window — drag it to your other screen"
                : (link.url || link.label)}>
              {link.label}
            </button>
            {broken && <span className="shrink-0 text-[11px] font-medium">won't open</span>}
            {!link.artifactId && link.url && <ExternalLink size={10} className="shrink-0 text-slate-500" />}
            <button onClick={() => onChange(track.links.filter((l) => l.id !== link.id))}
              aria-label={`Remove ${link.label}`}
              className="shrink-0 rounded-full p-1 text-slate-500 opacity-0 transition-opacity hover:bg-red-50 hover:text-red-600 focus-visible:opacity-100 group-hover/link:opacity-100">
              <X size={12} />
            </button>
          </span>
        );
      })}

      <div className="relative">
        <button onClick={() => setPicking((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-slate-300 px-2.5 py-1 text-[13px] text-slate-600 transition-colors hover:border-slate-400 hover:text-slate-900">
          <Plus size={12} /> Attach
        </button>

        {picking && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setPicking(false)} />
            <div className="absolute left-0 top-full z-20 mt-2 w-[400px] rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
              <div className="flex items-center gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5">
                <Search size={13} className="shrink-0 text-slate-500" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") { setPicking(false); return; }
                    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(matches.length - 1, i + 1)); return; }
                    if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); return; }
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (isUrl) { addUrl(); return; }
                      const pick = matches[active];
                      if (pick) add({ id: generateId(), label: pick.title, artifactId: pick.id });
                    }
                  }}
                  placeholder="Search artifacts, or paste a link…"
                  aria-label="Search artifacts to attach"
                  className="min-w-0 flex-1 bg-transparent text-sm text-slate-700 placeholder:text-slate-500 focus:outline-none"
                />
              </div>

              {isUrl ? (
                <button onClick={addUrl}
                  className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">
                  <Link2 size={13} className="shrink-0 text-slate-500" /> <span className="truncate">Attach this link</span>
                </button>
              ) : (
                <>
                  <div className="mt-1 max-h-64 overflow-y-auto">
                    {matches.length === 0 ? (
                      <p className="px-2.5 py-3 text-sm text-slate-500">
                        No artifacts match. Paste a URL to attach anything else.
                      </p>
                    ) : (
                      matches.map((a, i) => (
                        <button key={a.id} onMouseEnter={() => setActive(i)}
                          onClick={() => add({ id: generateId(), label: a.title, artifactId: a.id })}
                          className={cn("flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-slate-700",
                            i === active ? "bg-slate-100" : "hover:bg-slate-50")}>
                          <FileText size={13} className="shrink-0 text-blue-500" />
                          <span className="truncate">{a.title}</span>
                        </button>
                      ))
                    )}
                  </div>
                  {pool.length > matches.length && (
                    <p className="border-t border-slate-100 px-2.5 pb-1 pt-2 text-[12px] text-slate-500">
                      Showing {matches.length} of {pool.length}, most recent first — type to search
                    </p>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// The editor.
// ---------------------------------------------------------------------
function TrackEditor({
  track, onBack, onOpenArtifact, onDuplicate,
}: {
  track: TalkTrack;
  onBack: () => void;
  onOpenArtifact: (artifactId: string) => void;
  onDuplicate: () => void;
}) {
  const updateTalkTrack = useAppStore((s) => s.updateTalkTrack);
  const deleteTalkTrack = useAppStore((s) => s.deleteTalkTrack);
  const savedArtifacts = useAppStore((s) => s.savedArtifacts);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // Stack or Board. Matthew drafts talks on an infinite canvas, beats laid out
  // LEFT TO RIGHT — because what you need while writing is the shape of the
  // whole talk: that beat 04 is carrying three times what beat 03 is, that 05
  // and 06 are still placeholders. A vertical stack hides that behind a
  // scroll. Present shows one beat; Board is the missing middle.
  // Board is the DEFAULT, not the opt-in. It shipped behind an unlabelled
  // icon with Stack as the default, so the layout that matches how he actually
  // writes was invisible unless you knew to go looking for it — which is the
  // same as not shipping it.
  // VERSIONED, and that is the whole point. The previous build persisted the
  // layout on mount, so merely opening a track wrote "stack" — the old default
  // echoed back, not a choice anybody made. Reading that key would hand the
  // new default straight back to the old one, exactly as the artifact column
  // widths did. A new key means the new default actually reaches him, and a
  // layout he picks from here on still sticks.
  const [layout, setLayout] = useState<"stack" | "board">(() => {
    try { return localStorage.getItem("talkTrackLayout.v2") === "stack" ? "stack" : "board"; }
    catch { return "board"; }
  });
  useEffect(() => {
    try { localStorage.setItem("talkTrackLayout.v2", layout); } catch { /* blocked */ }
  }, [layout]);
  const [undo, setUndo] = useState<{ label: string; restore: () => void } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sync, setSync] = useState(() => getSyncStatus());

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  useEffect(() => {
    const t = setInterval(() => setSync(getSyncStatus()), 2000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current); }, []);

  const offerUndo = (label: string, restore: () => void) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({ label, restore });
    undoTimer.current = setTimeout(() => setUndo(null), 7000);
  };

  // ---------------------------------------------------------------------
  // UNDO — ⌘Z, and ⇧⌘Z to come back.
  //
  // Every beat mutation funnels through setBeats, so this is the one place
  // that can remember what the track looked like a moment ago. It has to
  // exist for the same reason the selection work above does: now that one
  // keystroke can take out twelve lines, there has to be a way back.
  //
  // Typing is COALESCED. A snapshot is only pushed when the shape changes
  // (lines added, removed, re-levelled, re-ordered) or when more than a
  // second has passed, so ⌘Z steps back over a sentence rather than handing
  // back one character at a time. Nothing in a contentEditable's own undo
  // stack survives a React re-render anyway.
  // ---------------------------------------------------------------------
  const past = useRef<TalkTrackBeat[][]>([]);
  const future = useRef<TalkTrackBeat[][]>([]);
  const lastPush = useRef(0);
  const lastShape = useRef<string | null>(null);
  const suspendHistory = useRef(false);

  useEffect(() => {
    past.current = []; future.current = [];
    lastShape.current = null; lastPush.current = 0;
  }, [track.id]);

  const shapeOf = (beats: TalkTrackBeat[]) =>
    beats.map((b) => `${b.id}#${b.lines.map((l) => `${l.id}${l.level}${l.rule ? "r" : ""}`).join(",")}`)
      .join("|");

  const record = (before: TalkTrackBeat[]) => {
    if (suspendHistory.current) return;
    future.current = [];
    const shape = shapeOf(before);
    const now = Date.now();
    if (shape === lastShape.current && now - lastPush.current < 1200) return;
    past.current.push(before);
    if (past.current.length > 120) past.current.shift();
    lastPush.current = now;
    lastShape.current = shape;
  };

  const setBeats = (beats: TalkTrackBeat[]) => {
    record(track.beats);
    updateTalkTrack(track.id, { beats });
  };

  /** Put a remembered version back.
   *
   *  The focused line is blurred first: a line is uncontrolled while it has
   *  focus — it has to be, or the caret jumps to the end on every keystroke —
   *  so it would ignore the restored text and sit there showing what was
   *  already undone. Blurring fires its commit, hence the suspend flag. */
  const applySnapshot = (beats: TalkTrackBeat[]) => {
    const el = document.activeElement as HTMLElement | null;
    suspendHistory.current = true;
    if (el?.isContentEditable) el.blur();
    try {
      updateTalkTrack(track.id, { beats });
    } finally {
      suspendHistory.current = false;
    }
    window.getSelection()?.removeAllRanges();
    lastShape.current = shapeOf(beats);
    lastPush.current = 0;
  };

  const undoEdit = () => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(track.beats);
    applySnapshot(prev);
  };

  const redoEdit = () => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(track.beats);
    applySnapshot(next);
  };

  // ---------------------------------------------------------------------
  // The selection, at track level: copy, cut, delete, paste-over, outdent.
  // ---------------------------------------------------------------------
  const rangeNow = () => selectedRange(track.beats);

  function handleCopy(e: React.ClipboardEvent) {
    const r = rangeNow();
    if (!r) return;                       // caret, or one line — the browser's job
    const { plain, html } = rangeToClipboard(track.beats, r.from, r.to);
    if (!plain) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", plain);
    e.clipboardData.setData("text/html", html);
  }

  function handleCut(e: React.ClipboardEvent) {
    const r = rangeNow();
    if (!r) return;
    const { plain, html } = rangeToClipboard(track.beats, r.from, r.to);
    e.preventDefault();
    e.clipboardData.setData("text/plain", plain);
    e.clipboardData.setData("text/html", html);
    setBeats(removeRange(track.beats, r.from, r.to));
  }

  // Capture, not bubble: the focused line has its own paste handler, and a
  // paste over a highlighted run is a replacement, not an insertion beside it.
  function handlePasteOverRange(e: React.ClipboardEvent) {
    const r = rangeNow();
    if (!r) return;
    e.preventDefault();
    e.stopPropagation();
    const text = e.clipboardData.getData("text/plain");
    const parsed = readPaste(e)
      ?? (text ? [{ id: generateId(), text, html: "", level: 0 as 0 | 1 | 2 }] : []);
    const trimmed = removeRange(track.beats, r.from, r.to);
    if (!parsed.length) { setBeats(trimmed); return; }
    const lines = trimmed[r.from.b].lines;
    const at = { b: r.from.b, l: Math.min(r.from.l, lines.length) };
    const target = lines[at.l];
    // The run left an empty placeholder behind if it took the whole beat —
    // paste into it rather than above it.
    const replace = Boolean(target && !target.text.trim() && !target.rule);
    setBeats(insertLines(trimmed, at, parsed, replace));
  }

  function handleRangeKeys(e: React.KeyboardEvent) {
    if (e.defaultPrevented) return;
    const r = rangeNow();
    if (!r) return;
    if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      setBeats(removeRange(track.beats, r.from, r.to));
      window.getSelection()?.removeAllRanges();
      return;
    }
    // Within one beat the beat handles Tab itself; this is the run that got
    // away from it. Consumed either way, or Tab walks focus out of the editor.
    if (e.key === "Tab" && r.from.b !== r.to.b) {
      e.preventDefault();
      setBeats(shiftRange(track.beats, r.from, r.to, e.shiftKey ? -1 : 1));
    }
  }

  function moveBeat(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= track.beats.length) return;
    const next = [...track.beats];
    [next[index], next[target]] = [next[target], next[index]];
    setBeats(next);
  }

  function deleteBeat(beat: TalkTrackBeat, index: number) {
    const before = track.beats;
    const next = before.filter((b) => b.id !== beat.id);
    setBeats(next.length ? next : [newBeat()]);
    offerUndo(`Beat ${beatLabel(index)}${beat.title ? ` — ${beat.title}` : ""} deleted`,
      () => setBeats(before));
  }

  function addBeatAfter(index: number) {
    const next = [...track.beats];
    next.splice(index + 1, 0, newBeat());
    setBeats(next);
  }

  // Present opens a WINDOW OF ITS OWN rather than taking over The Ball's only
  // window. Delivery wants its own screen: the projector gets the talk, the
  // Mac keeps the app. Attached artifacts are written out first and linked
  // from the page by path, so the deck stays one click away even though the
  // page knows nothing about Turso.
  const present = useCallback(async () => {
    try {
      const links: PresentLink[] = [];
      for (const link of track.links ?? []) {
        if (link.url) { links.push({ label: link.label, href: link.url }); continue; }
        const artifact = savedArtifacts.find((a) => a.id === link.artifactId);
        if (!artifact) { links.push({ label: link.label }); continue; }
        try {
          const html = await readArtifactHtml(artifact);
          if (html) {
            const path: string = await invoke("write_temp_html", { filename: artifact.title, html });
            links.push({ label: link.label, href: `file://${encodeURI(path)}` });
            continue;
          }
        } catch { /* fall through to the hosted copy, or a plain label */ }
        links.push({ label: link.label, href: artifact.url || undefined });
      }
      await invoke("open_html_window", {
        filename: `${track.title || "talk track"} — present`,
        html: presentHtml(track, links),
      });
    } catch {
      // No Tauri bridge (dev in a browser) — fall back to the in-app mode
      // rather than doing nothing when he hits Present.
      setPresenting(true);
    }
  }, [track, savedArtifacts]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault(); void present(); return;
      }
      // Every text field in here is a controlled React node, so the browser's
      // own undo has nothing to give back — this is the only ⌘Z that works.
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redoEdit(); else undoEdit();
        return;
      }
      if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redoEdit(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // An attachment opens in its OWN window, so the talk track stays on screen.
  // Routing the app to Library — which is what this used to do — replaces the
  // thing you are about to present with the thing you present over.
  const openLink = async (link: TalkTrackLink) => {
    if (!link.artifactId) {
      if (!link.url) return;
      shellOpen(link.url).catch(() => window.open(link.url, "_blank", "noopener,noreferrer"));
      return;
    }
    const artifact = savedArtifacts.find((a) => a.id === link.artifactId);
    // Only fall back to the in-app reader when there is no window to open:
    // a dead link is better explained by the Library than by silence.
    if (!artifact) { onOpenArtifact(link.artifactId); return; }
    const result = await openArtifactWindow(artifact);
    if (!result.ok) onOpenArtifact(link.artifactId);
  };

  const minutes = estimateMinutes(track);
  const allCollapsed = collapsed.size === track.beats.length;
  const blank = track.beats.length === 1 && !track.beats[0].title
    && !track.beats[0].lines.some((l) => l.text.trim());

  if (presenting) {
    return <PresentMode track={track} onExit={() => setPresenting(false)} onOpenLink={openLink} />;
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PrintSheet track={track} />

      <header className="shrink-0 border-b border-slate-100 px-6 pb-3 pt-5 print:hidden">
        <div className="mx-auto max-w-3xl">
          <div className="mb-2 flex items-center justify-between gap-3">
            <button onClick={onBack}
              className="inline-flex items-center gap-1 rounded text-sm text-slate-600 transition-colors hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60">
              <ChevronLeft size={14} /> All talk tracks
            </button>

            <div className="flex shrink-0 items-center gap-3">
              <span className="text-xs text-slate-500" aria-live="polite">
                {!sync.online ? "Offline — kept on this Mac" : sync.pending > 0 ? "Saving…" : "Saved"}
              </span>
              <div className="relative">
                <button onClick={() => setShowHelp((v) => !v)} aria-label="Keyboard shortcuts"
                  className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"><HelpCircle size={15} /></button>
                {showHelp && <ShortcutCard onClose={() => setShowHelp(false)} />}
              </div>
            </div>
          </div>

          <div className="flex items-start justify-between gap-3">
            <input
              autoFocus={!track.title}
              value={track.title}
              onChange={(e) => updateTalkTrack(track.id, { title: e.target.value })}
              placeholder="Untitled talk track"
              aria-label="Talk track title"
              className="min-w-0 flex-1 rounded bg-transparent text-2xl font-bold text-slate-800 placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60"
            />

            {confirmDelete ? (
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-sm text-slate-600">Delete this track?</span>
                <button onClick={() => { deleteTalkTrack(track.id); onBack(); }}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700">Delete</button>
                <button onClick={() => setConfirmDelete(false)}
                  className="rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100">Cancel</button>
              </div>
            ) : (
              <div className="flex shrink-0 items-center gap-1">
                <button onClick={() => void present()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700"
                  title="Present in its own window (⇧⌘P)"><Play size={13} /> Present</button>
                <button onClick={onDuplicate} aria-label="Duplicate talk track"
                  title="Duplicate — same beats, new audience"
                  className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"><Copy size={15} /></button>
                <button onClick={() => setConfirmDelete(true)} aria-label="Delete talk track" title="Delete talk track"
                  className="rounded-lg p-2 text-slate-500 hover:bg-red-50 hover:text-red-600"><Trash2 size={15} /></button>
              </div>
            )}
          </div>

          <div className="mt-1.5 flex items-center gap-3 text-xs text-slate-500">
            <span>{track.beats.length} {track.beats.length === 1 ? "beat" : "beats"}</span>
            <span>~{minutes} min</span>
            {track.beats.length > 1 && (
              <button
                onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(track.beats.map((b) => b.id)))}
                className="rounded text-slate-600 underline-offset-2 hover:text-slate-900 hover:underline">
                {allCollapsed ? "Expand all" : "Collapse all"}
              </button>
            )}
            {/* Words, not bare icons: two unlabelled glyphs are a switch you
                have to already know about to find. */}
            <div className="ml-auto flex items-center gap-0.5 rounded-lg bg-slate-100 p-0.5">
              <button onClick={() => setLayout("board")} aria-pressed={layout === "board"}
                title="Board — beats side by side, the whole shape at once"
                className={cn("inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium",
                  layout === "board" ? "bg-white text-slate-800 shadow-sm" : "text-slate-500 hover:text-slate-700")}>
                <Columns3 size={13} /> Board
              </button>
              <button onClick={() => setLayout("stack")} aria-pressed={layout === "stack"}
                title="Stack — one beat under the next"
                className={cn("inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium",
                  layout === "stack" ? "bg-white text-slate-800 shadow-sm" : "text-slate-500 hover:text-slate-700")}>
                <Rows3 size={13} /> Stack
              </button>
            </div>
          </div>

          <div className="mt-2.5">
            <LinksBar track={track}
              onChange={(links) => updateTalkTrack(track.id, { links })}
              onOpenLink={openLink} />
          </div>
        </div>
      </header>

      {/* The selection handlers live on the whole writing surface, not on a
          beat, because a highlighted run is allowed to cross beats. */}
      <div
        onCopy={handleCopy}
        onCut={handleCut}
        onPasteCapture={handlePasteOverRange}
        onKeyDown={handleRangeKeys}
        className={cn("flex-1 px-6 py-4 print:hidden",
          layout === "board" ? "overflow-x-auto overflow-y-hidden" : "overflow-y-auto")}>
        <div className={cn(
          layout === "board"
            ? "flex h-full items-stretch gap-3"
            : "mx-auto flex max-w-3xl flex-col gap-2"
        )}>
          {blank && layout === "stack" && (
            <p className="rounded-lg bg-amber-50/70 px-4 py-2.5 text-[13px] text-amber-900">
              Paste your outline straight in — nesting becomes sub-points and bold survives.
              Tab goes in a level (three deep), ⌘B and ⌘U emphasise, ⌘Enter starts the next beat.
            </p>
          )}

          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={(e: DragEndEvent) => {
              const { active, over } = e;
              if (!over || active.id === over.id) return;
              const from = track.beats.findIndex((b) => b.id === active.id);
              const to = track.beats.findIndex((b) => b.id === over.id);
              if (from === -1 || to === -1) return;
              setBeats(arrayMove(track.beats, from, to));
            }}
          >
            <SortableContext items={track.beats.map((b) => b.id)}
              strategy={layout === "board" ? horizontalListSortingStrategy : verticalListSortingStrategy}>
              {track.beats.map((beat, i) => (
                <BeatCard
                  key={beat.id}
                  beat={beat}
                  index={i}
                  isLast={i === track.beats.length - 1}
                  board={layout === "board"}
                  collapsed={collapsed.has(beat.id)}
                  onToggleCollapse={() => setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(beat.id)) next.delete(beat.id); else next.add(beat.id);
                    return next;
                  })}
                  onChange={(updates) =>
                    setBeats(track.beats.map((b) => (b.id === beat.id ? { ...b, ...updates } : b)))}
                  onDelete={() => deleteBeat(beat, i)}
                  onMove={(dir) => moveBeat(i, dir)}
                  onAddBeatAfter={() => addBeatAfter(i)}
                />
              ))}
            </SortableContext>
          </DndContext>

          <button onClick={() => setBeats([...track.beats, newBeat()])}
            className={cn(
              "flex items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-300 text-sm text-slate-600 transition-colors hover:border-slate-400 hover:text-slate-900",
              layout === "board" ? "w-[320px] shrink-0 self-stretch" : "py-3"
            )}>
            <Plus size={15} /> Add beat
          </button>
        </div>
      </div>

      {undo && (
        <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center print:hidden">
          <div className="pointer-events-auto flex items-center gap-3 rounded-full bg-slate-900 py-2 pl-4 pr-2 text-sm text-white shadow-lg">
            <span className="max-w-[320px] truncate">{undo.label}</span>
            <button onClick={() => { undo.restore(); setUndo(null); }}
              className="rounded-full px-3 py-1 font-medium text-amber-300 hover:bg-white/10">Undo</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------
// The list.
// ---------------------------------------------------------------------
export default function TalkTracksView({
  onOpenArtifact, openTrackId, onOpenTrackChange,
}: {
  onOpenArtifact?: (artifactId: string) => void;
  openTrackId?: string | null;
  onOpenTrackChange?: (id: string | null) => void;
}) {
  const talkTracks = useAppStore((s) => s.talkTracks);
  const addTalkTrack = useAppStore((s) => s.addTalkTrack);

  const [localOpenId, setLocalOpenId] = useState<string | null>(null);
  const openId = openTrackId !== undefined ? openTrackId : localOpenId;
  const setOpenId = useCallback((id: string | null) => {
    if (onOpenTrackChange) onOpenTrackChange(id); else setLocalOpenId(id);
  }, [onOpenTrackChange]);

  const sorted = useMemo(
    () => [...talkTracks].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || "")),
    [talkTracks]
  );
  const open = openId ? talkTracks.find((t) => t.id === openId) : null;

  useEffect(() => { if (openId && !open) setOpenId(null); }, [openId, open, setOpenId]);

  function create() {
    const track = newTalkTrack();
    addTalkTrack(track);
    setOpenId(track.id);
  }

  function duplicate(source: TalkTrack) {
    const now = new Date().toISOString();
    const copy: TalkTrack = {
      id: generateId(),
      title: `${source.title || "Untitled talk track"} (copy)`,
      beats: (source.beats ?? []).map((b) => ({
        id: generateId(),
        title: b.title,
        lines: b.lines.map((l) => ({ ...l, id: generateId() })),
      })),
      links: (source.links ?? []).map((l) => ({ ...l, id: generateId() })),
      createdAt: now,
      updatedAt: now,
    };
    addTalkTrack(copy);
    setOpenId(copy.id);
  }

  if (open) {
    return (
      <TrackEditor
        track={open}
        onBack={() => setOpenId(null)}
        onOpenArtifact={(id) => onOpenArtifact?.(id)}
        onDuplicate={() => duplicate(open)}
      />
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-slate-100 px-6 pb-4 pt-5">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-slate-800">Talk Tracks</h2>
          <p className="mt-0.5 text-sm text-slate-500">What you say, beat by beat.</p>
        </div>
        <button onClick={create}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-700">
          <Plus size={15} /> New talk track
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        {sorted.length === 0 ? (
          <div className="mx-auto mt-16 max-w-md text-center">
            <Presentation size={28} className="mx-auto mb-3 text-slate-400" />
            <p className="font-medium text-slate-700">No talk tracks yet</p>
            <p className="mt-1 text-sm text-slate-500">
              A talk track is your beats: what you say on 00, on 01, on 02 — with the
              artifact or deck attached to it.
            </p>
            <button onClick={create}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-700">
              <Plus size={15} /> New talk track
            </button>
          </div>
        ) : (
          <div className="mx-auto grid max-w-4xl gap-3">
            {sorted.map((track) => {
              const beats = track.beats?.length ?? 0;
              const spine = (track.beats ?? [])
                .slice(0, 2)
                .map((b, i) => `${beatLabel(i)} ${b.title || "—"}`)
                .join("  ·  ");
              return (
                <div key={track.id}
                  className="group rounded-xl border border-slate-200 bg-white shadow-sm transition-all hover:border-slate-300 hover:shadow-md">
                  <button onClick={() => setOpenId(track.id)}
                    className="w-full rounded-xl px-5 py-4 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60">
                    <div className="flex items-baseline justify-between gap-4">
                      <h3 className="min-w-0 truncate font-semibold text-slate-800 group-hover:text-slate-900">
                        {track.title || <span className="font-normal text-slate-500">Untitled talk track</span>}
                      </h3>
                      <div className="flex shrink-0 items-center gap-3 text-xs text-slate-500">
                        <span>{beats} {beats === 1 ? "beat" : "beats"}</span>
                        <span>~{estimateMinutes(track)} min</span>
                        <span>{new Date(track.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
                      </div>
                    </div>
                    {spine && <p className="mt-1.5 truncate text-xs text-slate-500">{spine}</p>}
                    {(track.links ?? []).length > 0 && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                        {(track.links ?? []).map((l) => (
                          <span key={l.id} className="inline-flex min-w-0 items-center gap-1">
                            {l.artifactId ? <FileText size={10} className="shrink-0" /> : <Link2 size={10} className="shrink-0" />}
                            <span className="max-w-[200px] truncate">{l.label}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
