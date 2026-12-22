import React, { useState, useRef, useEffect, useMemo } from "react";
import { useAppStore } from "@/domain/state";
import { TalkTrack, TalkTrackBeat, TalkTrackLine, TalkTrackLink } from "@/domain/types";
import { generateId, cn } from "@/domain/utils";
import {
  Plus, Trash2, X, ChevronLeft, ChevronRight, Link2, ExternalLink,
  FileText, Presentation, Search, GripVertical, Indent, Outdent,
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
// The Nov 2026 version of this screen led with audience/goal/keyMessages and
// put the beats last. It was opened twice and never filled in. The beats are
// the product; everything else was a form standing in front of them.
// =====================================================================

const EMPTY_LINE = (): TalkTrackLine => ({ id: generateId(), text: "", level: 0 });

function newBeat(index: number): TalkTrackBeat {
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
    beats: [newBeat(0)],
    links: [],
    createdAt: now,
    updatedAt: now,
  };
}

const beatLabel = (i: number) => String(i).padStart(2, "0");

// ---------------------------------------------------------------------
// One beat: a number, a title, and the lines you say.
// ---------------------------------------------------------------------
function BeatCard({
  beat,
  index,
  isLast,
  onChange,
  onDelete,
  onMove,
}: {
  beat: TalkTrackBeat;
  index: number;
  isLast: boolean;
  onChange: (updates: Partial<TalkTrackBeat>) => void;
  onDelete: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  const lineRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const [focusId, setFocusId] = useState<string | null>(null);

  // Focus (and size) a line the moment it appears, so Enter flows straight
  // into typing the next thing instead of reaching for the mouse.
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

  function updateLine(id: string, updates: Partial<TalkTrackLine>) {
    setLines(beat.lines.map((l) => (l.id === id ? { ...l, ...updates } : l)));
  }

  // Talk tracks arrive as pasted blocks — out of a note, a doc, an artifact.
  // Dropped into one textarea they'd land as a single line with newlines
  // buried inside it, which looks right and behaves like nothing. Split on the
  // break and read the indent, so a pasted outline arrives as an outline.
  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>, i: number) {
    const raw = e.clipboardData.getData("text/plain");
    if (!raw.includes("\n")) return; // single line: let the browser do it

    e.preventDefault();
    const parsed = raw
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((l) => {
        const indented = /^(\s{2,}|\t)/.test(l);
        // Strip list markers and outline numbering the source brought with it.
        const text = l.trim().replace(/^([-*•]|\d+[.)])\s+/, "");
        return { id: generateId(), text, level: (indented ? 1 : 0) as 0 | 1 };
      });
    if (!parsed.length) return;

    // The first line can't be a sub-point — there's nothing above it to sit under.
    if (i === 0 && parsed[0].level === 1) parsed[0].level = 0;

    // Pasting into an empty line replaces it; into a line with text, the block
    // lands after it.
    const occupied = beat.lines[i].text.trim().length > 0;
    const next = [...beat.lines];
    next.splice(occupied ? i + 1 : i, occupied ? 0 : 1, ...parsed);
    setLines(next);
    setFocusId(parsed[parsed.length - 1].id);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>, i: number) {
    const line = beat.lines[i];

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const fresh: TalkTrackLine = { id: generateId(), text: "", level: line.level };
      const next = [...beat.lines];
      next.splice(i + 1, 0, fresh);
      setLines(next);
      setFocusId(fresh.id);
      return;
    }

    if (e.key === "Tab") {
      e.preventDefault();
      // A sub-point needs something to sit under, so the first line can't indent.
      if (e.shiftKey) updateLine(line.id, { level: 0 });
      else if (i > 0) updateLine(line.id, { level: 1 });
      return;
    }

    if (e.key === "Backspace" && line.text === "") {
      e.preventDefault();
      if (line.level === 1) {
        updateLine(line.id, { level: 0 });
        return;
      }
      // Never delete the last line — an empty beat still needs somewhere to type.
      if (beat.lines.length === 1) return;
      const prev = beat.lines[i - 1];
      setLines(beat.lines.filter((l) => l.id !== line.id));
      if (prev) setFocusId(prev.id);
      return;
    }

    if (e.key === "ArrowUp" && i > 0) {
      e.preventDefault();
      setFocusId(beat.lines[i - 1].id);
    }
    if (e.key === "ArrowDown" && i < beat.lines.length - 1) {
      e.preventDefault();
      setFocusId(beat.lines[i + 1].id);
    }
  }

  return (
    <section className="group/beat rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="flex items-center gap-3 px-5 pt-4 pb-2">
        <span className="shrink-0 text-[11px] font-bold tracking-[0.12em] text-slate-400 tabular-nums">
          {beatLabel(index)}
        </span>
        <input
          value={beat.title}
          onChange={(e) => onChange({ title: e.target.value })}
          placeholder="What this beat is"
          className="flex-1 bg-transparent text-lg font-semibold text-slate-800 placeholder:font-normal placeholder:text-slate-300 focus:outline-none"
        />
        <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/beat:opacity-100 focus-within:opacity-100">
          <button
            onClick={() => onMove(-1)}
            disabled={index === 1}
            title="Move up"
            className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ChevronLeft size={14} className="rotate-90" />
          </button>
          <button
            onClick={() => onMove(1)}
            disabled={isLast}
            title="Move down"
            className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ChevronRight size={14} className="rotate-90" />
          </button>
          <button
            onClick={onDelete}
            title="Delete beat"
            className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
          >
            <Trash2 size={14} />
          </button>
        </div>
      </header>

      <div className="px-5 pb-4">
        {beat.lines.map((line, i) => (
          <div
            key={line.id}
            className={cn("group/line flex items-start gap-2 py-0.5", line.level === 1 && "pl-7")}
          >
            <span
              className={cn(
                "mt-[11px] h-1.5 w-1.5 shrink-0 rounded-full",
                line.level === 0 ? "bg-slate-400" : "bg-slate-300"
              )}
            />
            <textarea
              ref={(el) => {
                lineRefs.current[line.id] = el;
                // Grow to fit as you type — a long line should wrap, not scroll.
                if (el) {
                  el.style.height = "auto";
                  el.style.height = `${el.scrollHeight}px`;
                }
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
              className={cn(
                "flex-1 resize-none overflow-hidden bg-transparent leading-relaxed placeholder:text-slate-300 focus:outline-none",
                line.level === 0
                  ? "text-[15px] font-medium text-slate-800"
                  : "text-[14px] text-slate-600"
              )}
            />
            <div className="flex items-center gap-0.5 pt-1.5 opacity-0 transition-opacity group-hover/line:opacity-100">
              <button
                onClick={() => updateLine(line.id, { level: line.level === 1 ? 0 : 1 })}
                disabled={i === 0 && line.level === 0}
                title={line.level === 1 ? "Outdent (Shift+Tab)" : "Indent (Tab)"}
                className="rounded p-1 text-slate-300 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-0"
              >
                {line.level === 1 ? <Outdent size={12} /> : <Indent size={12} />}
              </button>
              <button
                onClick={() => {
                  if (beat.lines.length === 1) { updateLine(line.id, { text: "", level: 0 }); return; }
                  setLines(beat.lines.filter((l) => l.id !== line.id));
                }}
                title="Delete line"
                className="rounded p-1 text-slate-300 hover:bg-red-50 hover:text-red-600"
              >
                <X size={12} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------
// Attachments: what you're talking over.
// ---------------------------------------------------------------------
function LinksBar({
  track,
  onChange,
  onOpenArtifact,
}: {
  track: TalkTrack;
  onChange: (links: TalkTrackLink[]) => void;
  onOpenArtifact: (artifactId: string) => void;
}) {
  const savedArtifacts = useAppStore((s) => s.savedArtifacts);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState("");

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = savedArtifacts.filter((a) => !track.links.some((l) => l.artifactId === a.id));
    if (!q) return pool.slice(0, 8);
    return pool.filter((a) => a.title.toLowerCase().includes(q)).slice(0, 8);
  }, [savedArtifacts, query, track.links]);

  const add = (link: TalkTrackLink) => {
    onChange([...track.links, link]);
    setPicking(false);
    setQuery("");
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {track.links.map((link) => (
        <span
          key={link.id}
          className="group/link inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white py-1 pl-2.5 pr-1.5 text-[13px] text-slate-600 shadow-sm"
        >
          {link.artifactId ? <FileText size={12} className="text-blue-500" /> : <Link2 size={12} className="text-slate-400" />}
          <button
            onClick={() => {
              if (link.artifactId) onOpenArtifact(link.artifactId);
              else if (link.url) window.open(link.url, "_blank", "noopener,noreferrer");
            }}
            className="max-w-[260px] truncate hover:text-slate-900 hover:underline"
            title={link.url || link.label}
          >
            {link.label}
          </button>
          {!link.artifactId && link.url && <ExternalLink size={10} className="shrink-0 text-slate-300" />}
          <button
            onClick={() => onChange(track.links.filter((l) => l.id !== link.id))}
            className="rounded-full p-0.5 text-slate-300 opacity-0 transition-opacity hover:bg-red-50 hover:text-red-600 group-hover/link:opacity-100"
            title="Remove"
          >
            <X size={11} />
          </button>
        </span>
      ))}

      <div className="relative">
        <button
          onClick={() => setPicking((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-slate-300 px-2.5 py-1 text-[13px] text-slate-400 transition-colors hover:border-slate-400 hover:text-slate-600"
        >
          <Plus size={12} /> Attach
        </button>

        {picking && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setPicking(false)} />
            <div className="absolute left-0 top-full z-20 mt-2 w-[380px] rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
              <div className="flex items-center gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5">
                <Search size={13} className="text-slate-400" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setPicking(false);
                    // A pasted URL is a link, not a search. Enter takes it as one.
                    if (e.key === "Enter" && /^https?:\/\//i.test(query.trim())) {
                      const url = query.trim();
                      let label = url;
                      try { label = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep raw */ }
                      add({ id: generateId(), label, url });
                    }
                  }}
                  placeholder="Search artifacts, or paste a link…"
                  className="flex-1 bg-transparent text-sm text-slate-700 placeholder:text-slate-400 focus:outline-none"
                />
              </div>

              {/^https?:\/\//i.test(query.trim()) ? (
                <button
                  onClick={() => {
                    const url = query.trim();
                    let label = url;
                    try { label = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep raw */ }
                    add({ id: generateId(), label, url });
                  }}
                  className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
                >
                  <Link2 size={13} className="text-slate-400" />
                  <span className="truncate">Attach this link</span>
                </button>
              ) : (
                <div className="mt-1 max-h-64 overflow-y-auto">
                  {matches.length === 0 ? (
                    <p className="px-2.5 py-3 text-sm text-slate-400">
                      No artifacts match. Paste a URL to attach anything else.
                    </p>
                  ) : (
                    matches.map((a) => (
                      <button
                        key={a.id}
                        onClick={() => add({ id: generateId(), label: a.title, artifactId: a.id })}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
                      >
                        <FileText size={13} className="shrink-0 text-blue-500" />
                        <span className="truncate">{a.title}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// The editor for one track.
// ---------------------------------------------------------------------
function TrackEditor({
  track,
  onBack,
  onOpenArtifact,
}: {
  track: TalkTrack;
  onBack: () => void;
  onOpenArtifact: (artifactId: string) => void;
}) {
  const updateTalkTrack = useAppStore((s) => s.updateTalkTrack);
  const deleteTalkTrack = useAppStore((s) => s.deleteTalkTrack);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const setBeats = (beats: TalkTrackBeat[]) => updateTalkTrack(track.id, { beats });

  function moveBeat(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= track.beats.length) return;
    const next = [...track.beats];
    [next[index], next[target]] = [next[target], next[index]];
    setBeats(next);
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="shrink-0 border-b border-slate-100 px-6 pb-4 pt-5">
        <button
          onClick={onBack}
          className="mb-3 inline-flex items-center gap-1 text-sm text-slate-400 transition-colors hover:text-slate-700"
        >
          <ChevronLeft size={14} /> All talk tracks
        </button>

        <div className="flex items-start justify-between gap-4">
          <input
            // A brand-new track opens with the cursor already in the title.
            autoFocus={!track.title}
            value={track.title}
            onChange={(e) => updateTalkTrack(track.id, { title: e.target.value })}
            placeholder="Untitled talk track"
            className="min-w-0 flex-1 bg-transparent text-2xl font-bold text-slate-800 placeholder:font-normal placeholder:text-slate-300 focus:outline-none"
          />
          {confirmDelete ? (
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-sm text-slate-500">Delete this track?</span>
              <button
                onClick={() => { deleteTalkTrack(track.id); onBack(); }}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700"
              >
                Delete
              </button>
              <button
                onClick={() => setConfirmDelete(false)}
                className="rounded-lg px-3 py-1.5 text-sm text-slate-500 hover:bg-slate-100"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              onClick={() => setConfirmDelete(true)}
              className="shrink-0 rounded-lg p-2 text-slate-300 hover:bg-red-50 hover:text-red-600"
              title="Delete talk track"
            >
              <Trash2 size={16} />
            </button>
          )}
        </div>

        <div className="mt-3">
          <LinksBar
            track={track}
            onChange={(links) => updateTalkTrack(track.id, { links })}
            onOpenArtifact={onOpenArtifact}
          />
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          {track.beats.map((beat, i) => (
            <BeatCard
              key={beat.id}
              beat={beat}
              index={i}
              isLast={i === track.beats.length - 1}
              onChange={(updates) =>
                setBeats(track.beats.map((b) => (b.id === beat.id ? { ...b, ...updates } : b)))
              }
              onDelete={() => {
                const next = track.beats.filter((b) => b.id !== beat.id);
                setBeats(next.length ? next : [newBeat(0)]);
              }}
              onMove={(dir) => moveBeat(i, dir)}
            />
          ))}

          <button
            onClick={() => setBeats([...track.beats, newBeat(track.beats.length)])}
            className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-300 py-4 text-sm text-slate-400 transition-colors hover:border-slate-400 hover:text-slate-600"
          >
            <Plus size={15} /> Add beat
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// The list.
// ---------------------------------------------------------------------
export default function TalkTracksView({
  onOpenArtifact,
}: {
  onOpenArtifact?: (artifactId: string) => void;
}) {
  const talkTracks = useAppStore((s) => s.talkTracks);
  const addTalkTrack = useAppStore((s) => s.addTalkTrack);
  const [openId, setOpenId] = useState<string | null>(null);

  const sorted = useMemo(
    () => [...talkTracks].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || "")),
    [talkTracks]
  );

  const open = openId ? talkTracks.find((t) => t.id === openId) : null;

  // The track can vanish under us (deleted on another machine, or a refresh
  // dropped it). Fall back to the list rather than render nothing.
  useEffect(() => {
    if (openId && !open) setOpenId(null);
  }, [openId, open]);

  function create() {
    const track = newTalkTrack();
    addTalkTrack(track);
    setOpenId(track.id);
  }

  if (open) {
    return (
      <TrackEditor
        track={open}
        onBack={() => setOpenId(null)}
        onOpenArtifact={(id) => onOpenArtifact?.(id)}
      />
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between border-b border-slate-100 px-6 pb-4 pt-5">
        <div>
          <h2 className="text-xl font-bold text-slate-800">Talk Tracks</h2>
          <p className="mt-0.5 text-sm text-slate-400">What you say, beat by beat.</p>
        </div>
        <button
          onClick={create}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-700"
        >
          <Plus size={15} /> New talk track
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        {sorted.length === 0 ? (
          <div className="mx-auto mt-16 max-w-md text-center">
            <Presentation size={28} className="mx-auto mb-3 text-slate-300" />
            <p className="font-medium text-slate-600">No talk tracks yet</p>
            <p className="mt-1 text-sm text-slate-400">
              A talk track is your beats: what you say on 00, on 01, on 02 — with the
              artifact or deck attached to it.
            </p>
            <button
              onClick={create}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-700"
            >
              <Plus size={15} /> New talk track
            </button>
          </div>
        ) : (
          <div className="mx-auto grid max-w-4xl gap-3">
            {sorted.map((track) => {
              const beats = track.beats?.length ?? 0;
              const lines = (track.beats ?? []).reduce(
                (n, b) => n + b.lines.filter((l) => l.text.trim()).length, 0
              );
              return (
                <button
                  key={track.id}
                  onClick={() => setOpenId(track.id)}
                  className="group rounded-xl border border-slate-200 bg-white px-5 py-4 text-left shadow-sm transition-all hover:border-slate-300 hover:shadow-md"
                >
                  <div className="flex items-baseline justify-between gap-4">
                    <h3 className="truncate font-semibold text-slate-800 group-hover:text-slate-900">
                      {track.title || <span className="font-normal text-slate-400">Untitled talk track</span>}
                    </h3>
                    <span className="shrink-0 text-xs text-slate-400">
                      {new Date(track.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                    <span>{beats} {beats === 1 ? "beat" : "beats"}</span>
                    {lines > 0 && <span>{lines} {lines === 1 ? "line" : "lines"}</span>}
                    {(track.links ?? []).map((l) => (
                      <span key={l.id} className="inline-flex items-center gap-1 text-slate-500">
                        {l.artifactId ? <FileText size={10} /> : <Link2 size={10} />}
                        <span className="max-w-[200px] truncate">{l.label}</span>
                      </span>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
