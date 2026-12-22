import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { useAppStore } from "@/domain/state";
import { TalkTrack, TalkTrackBeat, TalkTrackLine, TalkTrackLink, SavedArtifact } from "@/domain/types";
import { generateId, cn } from "@/domain/utils";
import { getSyncStatus } from "@/db/sync";
import { open as shellOpen } from "@tauri-apps/plugin-shell";
import {
  DndContext, closestCenter, PointerSensor, useSensor, useSensors, DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext, useSortable, verticalListSortingStrategy, arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Plus, Trash2, X, ChevronLeft, ChevronUp, ChevronDown, Link2, ExternalLink,
  FileText, Presentation, Search, GripVertical, Indent, Outdent, Copy,
  AlertTriangle, HelpCircle, Play, Minus,
} from "lucide-react";

// =====================================================================
// TALK TRACKS
//
// A talk track is a list of BEATS. A beat is one moment in the talk —
// "02 — The choice" — and the lines are what you actually say on it, in the
// two levels these are always written in: a point, and its sub-points.
//
// The artifact, deck or page you're talking over is an ATTACHMENT on the
// track, not its owner. One talk can run over a deck and a doc; the same
// artifact can be talked to three different ways for three audiences. So the
// link hangs off the track and never the reverse.
//
// THIS SCREEN HAS TWO MODES, because the product has two jobs:
//
//   WRITE    — the editor. Beats, lines, attachments, reordering.
//   PRESENT  — delivery. One beat at a time, big, no controls, arrow keys.
//
// For a long time only WRITE existed, and delivery happened on the edit form:
// five beats were a 1,494px scroll against a 757px window, sub-points sat at
// 14px, and every delete control stayed live — while talking to leadership on
// a shared screen. Delivery is not a view of the editor. It is the other half
// of the product, and it is where the beat number stops being a label and
// becomes the thing you navigate by.
//
// The Nov 2026 version of this screen led with audience/goal/keyMessages and
// put the beats last. It was opened twice and never filled in. The beats are
// the product; everything else was a form standing in front of them.
// =====================================================================

const EMPTY_LINE = (): TalkTrackLine => ({ id: generateId(), text: "", level: 0 });

function newBeat(): TalkTrackBeat {
  return {
    id: generateId(),
    title: "",
    lines: [EMPTY_LINE()],
  };
}

export function newTalkTrack(title = ""): TalkTrack {
  const now = new Date().toISOString();
  return {
    id: generateId(),
    title,
    beats: [newBeat()],
    links: [],
    createdAt: now,
    updatedAt: now,
  };
}

const beatLabel = (i: number) => String(i).padStart(2, "0");

/**
 * Speakers ask "how long does this run", never "how many lines is it".
 * 130wpm is a conversational delivery pace with pauses.
 */
const WORDS_PER_MINUTE = 130;
function estimateMinutes(track: TalkTrack): number {
  const words = (track.beats ?? []).reduce(
    (n, b) =>
      n +
      b.title.split(/\s+/).filter(Boolean).length +
      b.lines.reduce((m, l) => m + l.text.split(/\s+/).filter(Boolean).length, 0),
    0
  );
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

/** Parse a pasted block into lines, reading indent and stripping list markers. */
function parsePastedLines(raw: string): TalkTrackLine[] {
  return raw
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      const indented = /^(\s{2,}|\t)/.test(l);
      const text = l.trim().replace(/^([-*•]|\d+[.)])\s+/, "");
      return { id: generateId(), text, level: (indented ? 1 : 0) as 0 | 1 };
    });
}

// ---------------------------------------------------------------------
// PRESENT — the delivery surface.
//
// One beat fills the screen. The number is the anchor, not a label. Nothing
// here can edit or destroy anything, because this runs while he is talking.
// ---------------------------------------------------------------------
function PresentMode({
  track,
  onExit,
  onOpenLink,
}: {
  track: TalkTrack;
  onExit: () => void;
  onOpenLink: (link: TalkTrackLink) => void;
}) {
  const [index, setIndex] = useState(0);
  // Reading distance varies — desk, laptop on a stand, screen share. The
  // choice is remembered because it is a property of his setup, not of a talk.
  const [scale, setScale] = useState<number>(() => {
    try {
      return Number(localStorage.getItem("talkTrackPresentScale")) || 1;
    } catch {
      return 1;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem("talkTrackPresentScale", String(scale));
    } catch {
      /* storage blocked — the scale just doesn't persist */
    }
  }, [scale]);

  const last = Math.max(0, track.beats.length - 1);
  const go = useCallback(
    (d: number) => setIndex((i) => Math.min(last, Math.max(0, i + d))),
    [last]
  );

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
      {/* Everything in this bar is navigation. Nothing here changes the talk. */}
      <header className="flex shrink-0 items-center justify-between gap-4 px-8 pt-6">
        <span className="min-w-0 truncate text-sm font-medium text-slate-500">
          {track.title || "Untitled talk track"}
        </span>
        <div className="flex shrink-0 items-center gap-4">
          <div className="flex items-center gap-1">
            <button
              onClick={() => setScale((s) => Math.max(0.8, s - 0.1))}
              aria-label="Smaller text"
              className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            ><Minus size={14} /></button>
            <button
              onClick={() => setScale((s) => Math.min(1.6, s + 0.1))}
              aria-label="Larger text"
              className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            ><Plus size={14} /></button>
          </div>
          {/* Where am I, and how much is left — pinned, never scrolled away. */}
          <span className="tabular-nums text-sm font-semibold text-slate-600" aria-live="polite">
            {beatLabel(index)} <span className="text-slate-400">/</span> {beatLabel(last)}
          </span>
          <button
            onClick={onExit}
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            Done <span className="ml-1 text-slate-500">Esc</span>
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 items-start overflow-y-auto px-8 py-8">
        <div className="mx-auto w-full max-w-4xl">
          <div className="flex items-baseline gap-5">
            {/* The beat number is the anchor: the thing you find your place by. */}
            <span
              className="shrink-0 font-bold tabular-nums leading-none text-slate-300"
              style={{ fontSize: px(56) }}
            >
              {beatLabel(index)}
            </span>
            <h2 className="font-bold leading-tight text-slate-900" style={{ fontSize: px(34) }}>
              {beat.title || <span className="text-slate-400">Untitled beat</span>}
            </h2>
          </div>

          <ul className="mt-8 space-y-3">
            {beat.lines.filter((l) => l.text.trim()).map((line) => (
              <li key={line.id} className={cn("flex items-start gap-3", line.level === 1 && "pl-10")}>
                <span
                  className={cn("shrink-0 rounded-full", line.level === 0 ? "bg-slate-400" : "bg-slate-300")}
                  style={{
                    width: px(line.level === 0 ? 9 : 7),
                    height: px(line.level === 0 ? 9 : 7),
                    marginTop: px(line.level === 0 ? 13 : 11),
                  }}
                />
                <span
                  className={cn(
                    "leading-relaxed",
                    line.level === 0 ? "font-semibold text-slate-900" : "text-slate-700"
                  )}
                  style={{ fontSize: px(line.level === 0 ? 24 : 20) }}
                >
                  {line.text}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-slate-100 px-8 py-4">
        {/* The deck stays one click away: leaving the talk to go find it is
            what costs dead air on a shared screen. */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {(track.links ?? []).map((link) => (
            <button
              key={link.id}
              onClick={() => onOpenLink(link)}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-3 py-1 text-[13px] text-slate-600 hover:border-slate-300 hover:text-slate-900"
            >
              {link.artifactId ? <FileText size={12} className="text-blue-500" /> : <Link2 size={12} className="text-slate-500" />}
              <span className="max-w-[260px] truncate">{link.label}</span>
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            onClick={() => go(-1)}
            disabled={index === 0}
            aria-label="Previous beat"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-25 disabled:hover:bg-transparent"
          ><ChevronLeft size={20} /></button>
          <button
            onClick={() => go(1)}
            disabled={index === last}
            aria-label="Next beat"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-25 disabled:hover:bg-transparent"
          ><ChevronLeft size={20} className="rotate-180" /></button>
        </div>
      </footer>
    </div>
  );
}

/**
 * Print lays the WHOLE track out flat — every beat, in order. His own talk
 * tracks already carry an @media print block, which says he takes these off
 * the screen; the app shouldn't make him paste them elsewhere to do it.
 */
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
            {beat.lines.filter((l) => l.text.trim()).map((line) => (
              <li key={line.id} className={cn("mb-1", line.level === 1 ? "ml-8 text-[13px]" : "font-medium")}>
                {line.text}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------
// Keyboard reference. The grammar here is rich and was documented nowhere.
// ---------------------------------------------------------------------
const SHORTCUTS: Array<[string, string]> = [
  ["Enter", "New line"],
  ["Tab / ⇧Tab", "Indent / outdent a line"],
  ["⌘] / ⌘[", "Indent / outdent, leaving Tab free"],
  ["⌘Enter", "New beat, right after this one"],
  ["Esc", "Leave the line, then leave the track"],
  ["Backspace", "Empty sub-point promotes; empty point deletes"],
  ["Paste", "An outline pastes as an outline"],
  ["⇧⌘P", "Present"],
];

function ShortcutCard({ onClose }: { onClose: () => void }) {
  return (
    <>
      <div className="fixed inset-0 z-10" onClick={onClose} />
      <div className="absolute right-0 top-full z-20 mt-2 w-[380px] rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
        <p className="mb-2 px-1 text-[11px] font-bold uppercase tracking-wider text-slate-500">Keyboard</p>
        <dl className="space-y-1.5">
          {SHORTCUTS.map(([key, what]) => (
            <div key={key} className="flex items-baseline gap-3 px-1">
              <dt className="w-28 shrink-0 font-mono text-[12px] text-slate-700">{key}</dt>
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
function BeatCard({
  beat, index, isLast, collapsed, onToggleCollapse, onChange, onDelete, onMove, onAddBeatAfter,
}: {
  beat: TalkTrackBeat;
  index: number;
  isLast: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onChange: (updates: Partial<TalkTrackBeat>) => void;
  onDelete: () => void;
  onMove: (dir: -1 | 1) => void;
  onAddBeatAfter: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: beat.id });
  const lineRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const titleRef = useRef<HTMLInputElement | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);

  useEffect(() => {
    if (!focusId) return;
    const el = lineRefs.current[focusId];
    if (el) {
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }
    setFocusId(null);
  }, [focusId, beat.lines.length]);

  const setLines = (lines: TalkTrackLine[]) => onChange({ lines });
  const updateLine = (id: string, updates: Partial<TalkTrackLine>) =>
    setLines(beat.lines.map((l) => (l.id === id ? { ...l, ...updates } : l)));

  // Talk tracks arrive as pasted blocks — out of a note, a doc, an artifact.
  // Dropped into one textarea they'd land as a single line with newlines
  // buried inside it: looks right, behaves like nothing.
  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>, i: number) {
    const raw = e.clipboardData.getData("text/plain");
    if (!raw.includes("\n")) return;
    e.preventDefault();
    const parsed = parsePastedLines(raw);
    if (!parsed.length) return;
    if (i === 0 && parsed[0].level === 1) parsed[0].level = 0;
    const occupied = beat.lines[i].text.trim().length > 0;
    const next = [...beat.lines];
    next.splice(occupied ? i + 1 : i, occupied ? 0 : 1, ...parsed);
    setLines(next);
    setFocusId(parsed[parsed.length - 1].id);
  }

  // The title is where a new beat puts the caret, so it is the field a pasted
  // outline lands in first — and an <input> silently eats every newline.
  function handleTitlePaste(e: React.ClipboardEvent<HTMLInputElement>) {
    const raw = e.clipboardData.getData("text/plain");
    if (!raw.includes("\n")) return;
    e.preventDefault();
    const rows = raw.split(/\r?\n/).filter((l) => l.trim());
    const [first, ...rest] = rows;
    const body = parsePastedLines(rest.join("\n"));
    if (body.length && body[0].level === 1) body[0].level = 0;
    onChange({
      title: first.trim().replace(/^#{1,3}\s+/, "").replace(/^([-*•]|\d+[.)])\s+/, ""),
      lines: body.length ? body : beat.lines,
    });
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>, i: number) {
    const line = beat.lines[i];

    // A new beat without leaving the keyboard, inserted HERE rather than
    // appended to the bottom of a two-screen document.
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      onAddBeatAfter();
      return;
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const fresh: TalkTrackLine = { id: generateId(), text: "", level: line.level };
      const next = [...beat.lines];
      next.splice(i + 1, 0, fresh);
      setLines(next);
      setFocusId(fresh.id);
      return;
    }

    // Esc is the way out. Tab is bound to indent, so without this there is no
    // escape from a textarea without reaching for the mouse — a keyboard trap,
    // and a WCAG 2.1.2 failure.
    if (e.key === "Escape") {
      e.preventDefault();
      titleRef.current?.focus();
      return;
    }

    // ⌘] / ⌘[ do the same job as Tab, for when Tab should navigate instead.
    if ((e.metaKey || e.ctrlKey) && (e.key === "]" || e.key === "[")) {
      e.preventDefault();
      if (e.key === "[") updateLine(line.id, { level: 0 });
      else if (i > 0) updateLine(line.id, { level: 1 });
      return;
    }

    if (e.key === "Tab") {
      e.preventDefault();
      if (e.shiftKey) updateLine(line.id, { level: 0 });
      else if (i > 0) updateLine(line.id, { level: 1 });
      return;
    }

    if (e.key === "Backspace" && line.text === "") {
      e.preventDefault();
      if (line.level === 1) { updateLine(line.id, { level: 0 }); return; }
      if (beat.lines.length === 1) return;
      const prev = beat.lines[i - 1];
      setLines(beat.lines.filter((l) => l.id !== line.id));
      if (prev) setFocusId(prev.id);
      return;
    }

    if (e.key === "ArrowUp" && i > 0) { e.preventDefault(); setFocusId(beat.lines[i - 1].id); }
    if (e.key === "ArrowDown" && i < beat.lines.length - 1) { e.preventDefault(); setFocusId(beat.lines[i + 1].id); }
  }

  const filled = beat.lines.filter((l) => l.text.trim()).length;

  return (
    <section
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "group/beat rounded-2xl border border-slate-200 bg-white shadow-sm",
        isDragging && "opacity-60 shadow-lg"
      )}
      aria-label={`Beat ${beatLabel(index)}: ${beat.title || "untitled"}`}
    >
      {/* Mirrors the beat title as a real heading, so a screen reader meets an
          outline rather than a stack of unlabelled textareas. */}
      <h3 className="sr-only">{`Beat ${beatLabel(index)}: ${beat.title || "untitled"}`}</h3>

      <header className="flex items-center gap-2 px-5 pb-2 pt-4">
        <button
          {...attributes}
          {...listeners}
          aria-label={`Drag beat ${beatLabel(index)} to reorder`}
          className="-ml-1 cursor-grab rounded p-1 text-slate-400 opacity-0 transition-opacity hover:text-slate-700 focus-visible:opacity-100 group-hover/beat:opacity-100 active:cursor-grabbing"
        ><GripVertical size={14} /></button>

        {/* The number collapses its beat: the spine you read the talk's shape
            by is also the control for seeing that shape. */}
        <button
          onClick={onToggleCollapse}
          aria-expanded={!collapsed}
          aria-label={collapsed ? `Expand beat ${beatLabel(index)}` : `Collapse beat ${beatLabel(index)}`}
          className="shrink-0 rounded px-1 text-[13px] font-bold tabular-nums tracking-[0.1em] text-slate-600 hover:bg-slate-100"
        >{beatLabel(index)}</button>

        <input
          ref={titleRef}
          value={beat.title}
          onChange={(e) => onChange({ title: e.target.value })}
          onPaste={handleTitlePaste}
          placeholder="What this beat is"
          aria-label={`Beat ${beatLabel(index)} title`}
          className="min-w-0 flex-1 rounded bg-transparent text-lg font-semibold text-slate-800 placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60"
        />

        {collapsed && filled > 0 && (
          <span className="shrink-0 text-xs text-slate-500">{filled} {filled === 1 ? "line" : "lines"}</span>
        )}

        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/beat:opacity-100">
          <button
            onClick={() => onMove(-1)}
            disabled={index === 0}
            aria-label={`Move beat ${beatLabel(index)} up`}
            title="Move up"
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30 disabled:hover:bg-transparent"
          ><ChevronUp size={14} /></button>
          <button
            onClick={() => onMove(1)}
            disabled={isLast}
            aria-label={`Move beat ${beatLabel(index)} down`}
            title="Move down"
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30 disabled:hover:bg-transparent"
          ><ChevronDown size={14} /></button>
          <button
            onClick={onDelete}
            aria-label={`Delete beat ${beatLabel(index)}`}
            title="Delete beat"
            className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600"
          ><Trash2 size={14} /></button>
        </div>
      </header>

      {!collapsed && (
        <div className="px-5 pb-4">
          {beat.lines.map((line, i) => (
            <div
              key={line.id}
              className={cn("group/line flex items-start gap-2 py-0.5", line.level === 1 && "pl-7")}
            >
              <span
                className={cn(
                  "mt-[11px] h-1.5 w-1.5 shrink-0 rounded-full",
                  line.level === 0 ? "bg-slate-500" : "bg-slate-400"
                )}
              />
              <textarea
                ref={(el) => {
                  lineRefs.current[line.id] = el;
                  if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; }
                }}
                rows={1}
                value={line.text}
                onChange={(e) => {
                  e.target.style.height = "auto";
                  e.target.style.height = `${e.target.scrollHeight}px`;
                  updateLine(line.id, { text: e.target.value });
                }}
                onKeyDown={(e) => handleKeyDown(e, i)}
                onPaste={(e) => handlePaste(e, i)}
                placeholder={i === 0 && line.text === "" ? "What you say…" : ""}
                aria-label={`Beat ${beatLabel(index)}, ${line.level === 1 ? "sub-point" : "point"} ${i + 1}`}
                className={cn(
                  "min-w-0 flex-1 resize-none overflow-hidden rounded bg-transparent leading-relaxed placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60",
                  line.level === 0 ? "text-[15px] font-medium text-slate-800" : "text-[14px] text-slate-600"
                )}
              />
              {/* focus-within, not hover alone: at rest these sat at opacity 0
                  with no keyboard path to them at all. */}
              <div className="flex shrink-0 items-center gap-0.5 pt-1.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/line:opacity-100">
                <button
                  onClick={() => updateLine(line.id, { level: line.level === 1 ? 0 : 1 })}
                  disabled={i === 0 && line.level === 0}
                  aria-label={line.level === 1 ? "Outdent line" : "Indent line"}
                  title={line.level === 1 ? "Outdent (⇧Tab)" : "Indent (Tab)"}
                  className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-0"
                >{line.level === 1 ? <Outdent size={13} /> : <Indent size={13} />}</button>
                <button
                  onClick={() => {
                    if (beat.lines.length === 1) { updateLine(line.id, { text: "", level: 0 }); return; }
                    setLines(beat.lines.filter((l) => l.id !== line.id));
                  }}
                  aria-label="Delete line"
                  title="Delete line"
                  className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600"
                ><X size={13} /></button>
              </div>
            </div>
          ))}
        </div>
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
    () =>
      savedArtifacts
        .filter((a) => !track.links.some((l) => l.artifactId === a.id))
        .sort((a, b) =>
          (b.updatedAt || b.createdAt || "").localeCompare(a.updatedAt || a.createdAt || "")
        ),
    [savedArtifacts, track.links]
  );
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (q ? pool.filter((a) => a.title.toLowerCase().includes(q)) : pool).slice(0, 8);
  }, [pool, query]);

  useEffect(() => { setActive(0); }, [query]);

  const isUrl = /^https?:\/\//i.test(query.trim());
  const add = (link: TalkTrackLink) => {
    onChange([...track.links, link]);
    setPicking(false);
    setQuery("");
  };
  const addUrl = () => {
    const url = query.trim();
    let label = url;
    try { label = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep the raw URL */ }
    add({ id: generateId(), label, url });
  };

  /**
   * An artifact with nothing stored anywhere opens onto "nothing to open".
   * Finding that out thirty seconds before a talk is the worst possible
   * moment, so the chip says so at prep time instead.
   */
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
          <span
            key={link.id}
            className={cn(
              "group/link inline-flex items-center gap-1.5 rounded-full border bg-white py-1 pl-2.5 pr-1.5 text-[13px] shadow-sm",
              broken ? "border-amber-300 text-amber-800" : "border-slate-200 text-slate-600"
            )}
          >
            {broken ? <AlertTriangle size={12} className="shrink-0 text-amber-600" />
              : link.artifactId ? <FileText size={12} className="shrink-0 text-blue-500" />
              : <Link2 size={12} className="shrink-0 text-slate-500" />}
            <button
              onClick={() => onOpenLink(link)}
              className="max-w-[260px] truncate rounded hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60"
              title={broken ? "Nothing stored for this artifact — it won't open" : (link.url || link.label)}
            >{link.label}</button>
            {broken && <span className="shrink-0 text-[11px] font-medium">won't open</span>}
            {!link.artifactId && link.url && <ExternalLink size={10} className="shrink-0 text-slate-500" />}
            <button
              onClick={() => onChange(track.links.filter((l) => l.id !== link.id))}
              aria-label={`Remove ${link.label}`}
              className="shrink-0 rounded-full p-1 text-slate-500 opacity-0 transition-opacity hover:bg-red-50 hover:text-red-600 focus-visible:opacity-100 group-hover/link:opacity-100"
            ><X size={12} /></button>
          </span>
        );
      })}

      <div className="relative">
        <button
          onClick={() => setPicking((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-slate-300 px-2.5 py-1 text-[13px] text-slate-600 transition-colors hover:border-slate-400 hover:text-slate-900"
        ><Plus size={12} /> Attach</button>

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
                <button
                  onClick={addUrl}
                  className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
                ><Link2 size={13} className="shrink-0 text-slate-500" /> <span className="truncate">Attach this link</span></button>
              ) : (
                <>
                  <div className="mt-1 max-h-64 overflow-y-auto">
                    {matches.length === 0 ? (
                      <p className="px-2.5 py-3 text-sm text-slate-500">
                        No artifacts match. Paste a URL to attach anything else.
                      </p>
                    ) : (
                      matches.map((a, i) => (
                        <button
                          key={a.id}
                          onMouseEnter={() => setActive(i)}
                          onClick={() => add({ id: generateId(), label: a.title, artifactId: a.id })}
                          className={cn(
                            "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-slate-700",
                            i === active ? "bg-slate-100" : "hover:bg-slate-50"
                          )}
                        >
                          <FileText size={13} className="shrink-0 text-blue-500" />
                          <span className="truncate">{a.title}</span>
                        </button>
                      ))
                    )}
                  </div>
                  {/* Eight of thirty-one, with no hint that the rest exist, is
                      how an attach picker looks empty while holding the file. */}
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
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [undo, setUndo] = useState<{ label: string; restore: () => void } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sync, setSync] = useState(() => getSyncStatus());

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  // Writes here are optimistic and the queue retries offline. Saying nothing
  // about that on the surface where he writes a leadership talk is how "never
  // lose what he put in" quietly stops being true.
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

  const setBeats = (beats: TalkTrackBeat[]) => updateTalkTrack(track.id, { beats });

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
    // Undo, not a confirm dialog: an authoring surface shouldn't stop you to
    // ask — and shouldn't make a mistake permanent either.
    offerUndo(
      `Beat ${beatLabel(index)}${beat.title ? ` — ${beat.title}` : ""} deleted`,
      () => setBeats(before)
    );
  }

  function addBeatAfter(index: number) {
    const next = [...track.beats];
    next.splice(index + 1, 0, newBeat());
    setBeats(next);
  }

  // ⇧⌘P presents. ⌘Enter belongs to "new beat" while writing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setPresenting(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openLink = (link: TalkTrackLink) => {
    if (link.artifactId) { onOpenArtifact(link.artifactId); return; }
    if (!link.url) return;
    // The Tauri shell opener, not window.open: inside a webview the latter can
    // silently do nothing, and the user gets no signal either way.
    shellOpen(link.url).catch(() => window.open(link.url, "_blank", "noopener,noreferrer"));
  };

  const minutes = estimateMinutes(track);
  const allCollapsed = collapsed.size === track.beats.length;
  const blank =
    track.beats.length === 1 &&
    !track.beats[0].title &&
    !track.beats[0].lines.some((l) => l.text.trim());

  if (presenting) {
    return <PresentMode track={track} onExit={() => setPresenting(false)} onOpenLink={openLink} />;
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PrintSheet track={track} />

      <header className="shrink-0 border-b border-slate-100 px-6 pb-4 pt-5 print:hidden">
        {/* The header shares the content's spine — it used to float in its own
            grid, 174px adrift of the beats it heads. */}
        <div className="mx-auto max-w-3xl">
          <div className="mb-3 flex items-center justify-between gap-3">
            <button
              onClick={onBack}
              className="inline-flex items-center gap-1 rounded text-sm text-slate-600 transition-colors hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60"
            ><ChevronLeft size={14} /> All talk tracks</button>

            <div className="flex shrink-0 items-center gap-3">
              <span className="text-xs text-slate-500" aria-live="polite">
                {!sync.online ? "Offline — kept on this Mac"
                  : sync.pending > 0 ? "Saving…"
                  : "Saved"}
              </span>
              <div className="relative">
                <button
                  onClick={() => setShowHelp((v) => !v)}
                  aria-label="Keyboard shortcuts"
                  className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                ><HelpCircle size={15} /></button>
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
                <button
                  onClick={() => { deleteTalkTrack(track.id); onBack(); }}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700"
                >Delete</button>
                <button
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100"
                >Cancel</button>
              </div>
            ) : (
              <div className="flex shrink-0 items-center gap-1">
                <button
                  onClick={() => setPresenting(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700"
                  title="Present (⇧⌘P)"
                ><Play size={13} /> Present</button>
                <button
                  onClick={onDuplicate}
                  aria-label="Duplicate talk track"
                  title="Duplicate — same beats, new audience"
                  className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                ><Copy size={15} /></button>
                {/* Sits with its own object, not 950px away across the header. */}
                <button
                  onClick={() => setConfirmDelete(true)}
                  aria-label="Delete talk track"
                  title="Delete talk track"
                  className="rounded-lg p-2 text-slate-500 hover:bg-red-50 hover:text-red-600"
                ><Trash2 size={15} /></button>
              </div>
            )}
          </div>

          <div className="mt-2 flex items-center gap-3 text-xs text-slate-500">
            <span>{track.beats.length} {track.beats.length === 1 ? "beat" : "beats"}</span>
            {/* Runtime, not a line count: the question a speaker actually has. */}
            <span>~{minutes} min</span>
            {track.beats.length > 1 && (
              <button
                onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(track.beats.map((b) => b.id)))}
                className="rounded text-slate-600 underline-offset-2 hover:text-slate-900 hover:underline"
              >{allCollapsed ? "Expand all" : "Collapse all"}</button>
            )}
          </div>

          <div className="mt-3">
            <LinksBar
              track={track}
              onChange={(links) => updateTalkTrack(track.id, { links })}
              onOpenLink={openLink}
            />
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-5 print:hidden">
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          {/* The blank state is where the Nov 2026 version died: it told you
              nothing about how to get a talk into it. */}
          {blank && (
            <p className="rounded-lg bg-amber-50/70 px-4 py-2.5 text-[13px] text-amber-900">
              Paste your outline straight in — indentation becomes sub-points, and
              list markers are stripped. Tab indents, Enter adds a line, ⌘Enter adds a beat.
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
            <SortableContext items={track.beats.map((b) => b.id)} strategy={verticalListSortingStrategy}>
              {track.beats.map((beat, i) => (
                <BeatCard
                  key={beat.id}
                  beat={beat}
                  index={i}
                  isLast={i === track.beats.length - 1}
                  collapsed={collapsed.has(beat.id)}
                  onToggleCollapse={() =>
                    setCollapsed((prev) => {
                      const next = new Set(prev);
                      if (next.has(beat.id)) next.delete(beat.id); else next.add(beat.id);
                      return next;
                    })
                  }
                  onChange={(updates) =>
                    setBeats(track.beats.map((b) => (b.id === beat.id ? { ...b, ...updates } : b)))
                  }
                  onDelete={() => deleteBeat(beat, i)}
                  onMove={(dir) => moveBeat(i, dir)}
                  onAddBeatAfter={() => addBeatAfter(i)}
                />
              ))}
            </SortableContext>
          </DndContext>

          <button
            onClick={() => setBeats([...track.beats, newBeat()])}
            className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-300 py-4 text-sm text-slate-600 transition-colors hover:border-slate-400 hover:text-slate-900"
          ><Plus size={15} /> Add beat</button>
        </div>
      </div>

      {undo && (
        <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center print:hidden">
          <div className="pointer-events-auto flex items-center gap-3 rounded-full bg-slate-900 py-2 pl-4 pr-2 text-sm text-white shadow-lg">
            <span className="max-w-[320px] truncate">{undo.label}</span>
            <button
              onClick={() => { undo.restore(); setUndo(null); }}
              className="rounded-full px-3 py-1 font-medium text-amber-300 hover:bg-white/10"
            >Undo</button>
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
  onOpenArtifact,
  openTrackId,
  onOpenTrackChange,
}: {
  onOpenArtifact?: (artifactId: string) => void;
  /** Held by App when present, so opening an attachment and coming back
   *  returns you to the track you were in, not to the list. */
  openTrackId?: string | null;
  onOpenTrackChange?: (id: string | null) => void;
}) {
  const talkTracks = useAppStore((s) => s.talkTracks);
  const addTalkTrack = useAppStore((s) => s.addTalkTrack);

  const [localOpenId, setLocalOpenId] = useState<string | null>(null);
  const openId = openTrackId !== undefined ? openTrackId : localOpenId;
  const setOpenId = useCallback(
    (id: string | null) => {
      if (onOpenTrackChange) onOpenTrackChange(id); else setLocalOpenId(id);
    },
    [onOpenTrackChange]
  );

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

  // One artifact gets talked to three ways for three audiences — so copying a
  // track has to be cheaper than retyping it.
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
        <button
          onClick={create}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-700"
        ><Plus size={15} /> New talk track</button>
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
            <button
              onClick={create}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-700"
            ><Plus size={15} /> New talk track</button>
          </div>
        ) : (
          <div className="mx-auto grid max-w-4xl gap-3">
            {sorted.map((track) => {
              const beats = track.beats?.length ?? 0;
              // The card shows the talk's opening beats, so two tracks are
              // never two identical rows reading "5 beats · 23 lines".
              const spine = (track.beats ?? [])
                .slice(0, 2)
                .map((b, i) => `${beatLabel(i)} ${b.title || "—"}`)
                .join("  ·  ");
              return (
                <div
                  key={track.id}
                  className="group rounded-xl border border-slate-200 bg-white shadow-sm transition-all hover:border-slate-300 hover:shadow-md"
                >
                  <button
                    onClick={() => setOpenId(track.id)}
                    className="w-full rounded-xl px-5 py-4 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60"
                  >
                    <div className="flex items-baseline justify-between gap-4">
                      <h3 className="min-w-0 truncate font-semibold text-slate-800 group-hover:text-slate-900">
                        {track.title || <span className="font-normal text-slate-500">Untitled talk track</span>}
                      </h3>
                      <div className="flex shrink-0 items-center gap-3 text-xs text-slate-500">
                        <span>{beats} {beats === 1 ? "beat" : "beats"}</span>
                        <span>~{estimateMinutes(track)} min</span>
                        <span>
                          {new Date(track.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                        </span>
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
