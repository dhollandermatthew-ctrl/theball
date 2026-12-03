// FILE: src/components/Board.tsx

import React, { useState, useMemo, useRef, useCallback } from "react";
import { addDays, addWeeks, addMonths, format } from "date-fns";
import {
  DndContext,
  DragOverlay,
  useSensor,
  useSensors,
  PointerSensor,
  KeyboardSensor,
  DragStartEvent,
  DragEndEvent,
  defaultDropAnimationSideEffects,
  DropAnimation,
  rectIntersection,
  pointerWithin,
  useDndMonitor,
  useDroppable,
  type CollisionDetection,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { createPortal } from "react-dom";
import { ArrowRight } from "lucide-react";
import { useEffect } from "react";

import { Column } from "@/components/Column";
import { Header, ViewMode } from "@/components/Header";
import { MonthView } from "@/components/MonthView";
import { TaskCard } from "@/components/TaskCard";

import { useAppStore } from "@/domain/state";
import type { AppState } from "@/domain/state";
import type { Task } from "@/domain/state";
import { TaskStatus, TaskCategory, TaskPriority } from "@/domain/types";
import {
  cn,
  generateId,
  formatDateKey,
  DEFAULT_TASK_BODY,
} from "@/domain/utils";

/* -------------------------------------------------- */
/* Constants                                          */
/* -------------------------------------------------- */

const EDGE_THRESHOLD = 120;
const MAX_SCROLL_SPEED = 26;

/* -------------------------------------------------- */
/* Drop animation                                     */
/* -------------------------------------------------- */

const dropAnimation: DropAnimation = {
  sideEffects: defaultDropAnimationSideEffects({
    styles: { active: { opacity: "0.4" } },
  }),
};

// Check next-week zone using pointer position only — prevents accidental triggers
// when dragging between adjacent days (e.g. Thu → Fri). The cursor must be
// physically inside the zone strip for it to fire.
const collisionWithNextWeekPriority: CollisionDetection = (args) => {
  const nextWeekContainer = args.droppableContainers.find(
    (c) => c.id === "move-next-week-zone"
  );
  if (nextWeekContainer) {
    const hits = pointerWithin({
      ...args,
      droppableContainers: [nextWeekContainer],
    });
    if (hits.length > 0) return hits;
  }

  // Resolve by pointer, bands first.
  //
  // rectIntersection picks whichever droppable the dragged card overlaps most,
  // and a column wraps its bands and is many times their size — so the column
  // won essentially every time and a drop onto a band quietly became "same day,
  // no change", which reads as the card jumping back.
  //
  // Bands are tested BEFORE cards, which looks backwards but is not: a band's
  // target is its 27px header, and the two end headers are pinned to the top
  // and bottom of the column's scroller, so cards slide underneath them.
  // pointerWithin compares rectangles and knows nothing about what is painted
  // on top, so testing cards first handed the drop to whichever card happened
  // to be sitting behind the pinned header. The headers are small and
  // deliberate; everything else in the column is card, so giving them priority
  // costs no reordering precision.
  const typeOf = (c: (typeof args.droppableContainers)[number]) =>
    (c.data?.current as { type?: string } | undefined)?.type;

  const bands = args.droppableContainers.filter((c) => typeOf(c) === "Band");
  const bandHits = pointerWithin({ ...args, droppableContainers: bands });
  if (bandHits.length > 0) return bandHits;

  const cards = args.droppableContainers.filter(
    (c) => typeOf(c) !== "Column" && typeOf(c) !== "Band" && c.id !== "move-next-week-zone"
  );
  const cardHits = pointerWithin({ ...args, droppableContainers: cards });
  if (cardHits.length > 0) return cardHits;

  return rectIntersection(args);
};

/* -------------------------------------------------- */
/* Move-to-Next-Week Drop Zone                        */
/* -------------------------------------------------- */

const MoveToNextWeekDropZone = ({ active }: { active: boolean }) => {
  const { setNodeRef, isOver } = useDroppable({
    id: "move-next-week-zone",
  });

  return (
    // Droppable rect is the full viewport height — makes it easy to hit from anywhere on the board.
    // The visual indicator is a smaller centered box so it doesn't feel intrusive.
    <div
      ref={setNodeRef}
      className={[
        "fixed right-0 top-0 bottom-0 z-50 w-[130px]",
        "flex items-center justify-center",
        active ? "pointer-events-auto" : "opacity-0 pointer-events-none",
        isOver ? "bg-blue-50/40" : "",
        "transition-colors",
      ].join(" ")}
    >
      {/* Visual pill — only this part is styled, but the hit area is the full column */}
      <div
        className={[
          "w-full mx-2 h-[220px] rounded-xl border-2 border-dashed",
          "flex items-center justify-center text-xs font-semibold uppercase",
          "transition-all",
          isOver
            ? "bg-blue-100 border-blue-500 text-blue-700 scale-105 shadow-lg"
            : "bg-white/80 border-slate-300 text-slate-500",
        ].join(" ")}
      >
        <div className="flex flex-col items-center gap-2">
          <ArrowRight size={22} />
          <span>Next</span>
          <span>Week</span>
        </div>
      </div>
    </div>
  );
};

const ScrollMonitor = ({
  scrollRef,
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>;
}) => {
  const rafRef = useRef<number | null>(null);
  const velocityRef = useRef(0);
  const lastTsRef = useRef<number | null>(null);

  // NEW: direction + deadzone refs
  const startXRef = useRef<number | null>(null);
  const lastXRef = useRef<number | null>(null);
  const armedRef = useRef(false);

  const ARM_AFTER_MS = 120;   // prevent “pickup jump”
  const MIN_MOVE_PX = 6;      // must actually move before edge scroll engages
  const armTimeoutRef = useRef<number | null>(null);

  useDndMonitor({
    onDragStart({ activatorEvent }) {
      velocityRef.current = 0;
      lastTsRef.current = null;

      armedRef.current = false;
      startXRef.current = null;
      lastXRef.current = null;

      if (armTimeoutRef.current) window.clearTimeout(armTimeoutRef.current);
      armTimeoutRef.current = window.setTimeout(() => {
        armedRef.current = true;
      }, ARM_AFTER_MS);

      if (activatorEvent instanceof PointerEvent) {
        startXRef.current = activatorEvent.clientX;
        lastXRef.current = activatorEvent.clientX;
      }

      if (rafRef.current !== null) return;

      const tick = (ts: number) => {
        const el = scrollRef.current;
        if (!el) {
          rafRef.current = null;
          return;
        }

        if (lastTsRef.current == null) lastTsRef.current = ts;

        const deltaMs = ts - lastTsRef.current;
        lastTsRef.current = ts;

        const delta = velocityRef.current * (deltaMs / 16.67);

        if (delta !== 0) {
          const maxScroll = el.scrollWidth - el.clientWidth;
          el.scrollLeft = Math.max(0, Math.min(maxScroll, el.scrollLeft + delta));
        }

        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    },

    onDragMove({ activatorEvent }) {
      const el = scrollRef.current;
      if (!el || !(activatorEvent instanceof PointerEvent)) return;

      const { clientX } = activatorEvent;
      const rect = el.getBoundingClientRect();

      // Initialize if needed
      if (lastXRef.current == null) lastXRef.current = clientX;
      if (startXRef.current == null) startXRef.current = clientX;

      const dx = clientX - lastXRef.current;
      lastXRef.current = clientX;

      // Deadzone: don’t autoscroll immediately on pickup
      const moved = Math.abs(clientX - startXRef.current) >= MIN_MOVE_PX;
      if (!armedRef.current || !moved) {
        velocityRef.current = 0;
        return;
      }

      let v = 0;

      // Only scroll LEFT if you’re moving LEFT
      if (clientX < rect.left + EDGE_THRESHOLD && dx < 0) {
        const ratio = (rect.left + EDGE_THRESHOLD - clientX) / EDGE_THRESHOLD;
        v = -MAX_SCROLL_SPEED * Math.min(1, ratio);
      }
      // Only scroll RIGHT if you’re moving RIGHT
      else if (clientX > rect.right - EDGE_THRESHOLD && dx > 0) {
        const ratio = (clientX - (rect.right - EDGE_THRESHOLD)) / EDGE_THRESHOLD;
        v = MAX_SCROLL_SPEED * Math.min(1, ratio);
      }

      velocityRef.current = v;
    },

    onDragEnd() {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;

      velocityRef.current = 0;
      lastTsRef.current = null;

      if (armTimeoutRef.current) window.clearTimeout(armTimeoutRef.current);
      armTimeoutRef.current = null;

      armedRef.current = false;
      startXRef.current = null;
      lastXRef.current = null;
    },

    onDragCancel() {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;

      velocityRef.current = 0;
      lastTsRef.current = null;

      if (armTimeoutRef.current) window.clearTimeout(armTimeoutRef.current);
      armTimeoutRef.current = null;

      armedRef.current = false;
      startXRef.current = null;
      lastXRef.current = null;
    },
  });

  return null;
};

    

/* -------------------------------------------------- */
/* Board                                              */
/* -------------------------------------------------- */

interface BoardProps {
  onAIEntryClick?: () => void;
  highlightTaskId?: string | null;
  onHighlightDone?: () => void;
}

export const Board: React.FC<BoardProps> = ({ onAIEntryClick, highlightTaskId, onHighlightDone }) => {
  const tasks = useAppStore((s) => s.tasks);
  const addTask = useAppStore((s: AppState) => s.addTask);
  const updateTask = useAppStore((s: AppState) => s.updateTask);
  const deleteTask = useAppStore((s: AppState) => s.deleteTask);
  const reorderStarredTasks = useAppStore((s: AppState) => s.reorderStarredTasks);
  const starTask = useAppStore((s: AppState) => s.starTask);
  const reorderBandTasks = useAppStore((s: AppState) => s.reorderBandTasks);
  const unstarTask = useAppStore((s: AppState) => s.unstarTask);

  const [currentDate, setCurrentDate] = useState(new Date());
  const [viewMode, setViewMode] = useState<ViewMode>("week");
  const [category] = useState<TaskCategory>("work");
  const [activeTask, setActiveTask] = useState<import("@/domain/state").Task | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [newTaskId, setNewTaskId] = useState<string | null>(null);
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(new Set());
  const [grabModeActive, setGrabModeActive] = useState(false);

  const handleGrabAll = useCallback((dayKey: string) => {
    const ids = tasks
      .filter(t => t.date === dayKey && t.status === 'todo' && t.taskType !== 'oneonone' && t.category === category)
      .map(t => t.id);
    setSelectedTaskIds(new Set(ids));
    setGrabModeActive(true);
  }, [tasks, category]);

  const handleToggleSelect = useCallback((id: string) => {
    setSelectedTaskIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleMoveSelected = useCallback((targetDate: string) => {
    selectedTaskIds.forEach(id => updateTask(id, { date: targetDate }));
    setSelectedTaskIds(new Set());
    setGrabModeActive(false);
  }, [selectedTaskIds, updateTask]);

  useEffect(() => {
    if (newTaskId) {
      const t = setTimeout(() => setNewTaskId(null), 0);
      return () => clearTimeout(t);
    }
  }, [newTaskId]);

  // When a task is created via AI quick-add, navigate week to its date
  useEffect(() => {
    if (!highlightTaskId) return;
    const task = tasks.find((t) => t.id === highlightTaskId);
    if (task?.date) {
      const taskDate = new Date(task.date + 'T12:00:00');
      setCurrentDate(taskDate);
    }
    const t = setTimeout(() => onHighlightDone?.(), 1800);
    return () => clearTimeout(t);
  }, [highlightTaskId]);

  /* ---------------- Sensors ---------------- */

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  /* ---------------- Week math ---------------- */

  const weekStart = useMemo(() => {
    const d = new Date(currentDate);
    d.setDate(d.getDate() - d.getDay());
    d.setHours(0, 0, 0, 0);
    return d;
  }, [currentDate]);

  const weekDays = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    [weekStart]
  );

  const weekKeys = useMemo(
    () => weekDays.map((d) => formatDateKey(d)),
    [weekDays]
  );

  const weeklyTasks = tasks.filter(
    (t) =>
      t.taskType !== "oneonone" &&
      typeof t.date === "string" &&
      t.category === category &&
      weekKeys.includes(t.date)
  );
  
  const completedCount = weeklyTasks.filter(
    (t) => t.status === "done"
  ).length;

  const totalCount = weeklyTasks.length;

  /* ---------------- Sorting ---------------- */

  const sortTasks = (items: Task[]) => {
    const weight = (p: TaskPriority) => (p === "p1" ? 3 : p === "p2" ? 2 : 1);
    return [...items].sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === "done" ? 1 : -1;
      }
      return weight(b.priority) - weight(a.priority);
    });
  };

  /* ---------------- Drag handlers ---------------- */

  const onDragStart = (e: DragStartEvent) => {
    const t = tasks.find((x) => x.id === e.active.id);
    if (t) setActiveTask(t);
  
  };

  const onDragEnd = (e: DragEndEvent) => {
    const { over, active } = e;
    const task = activeTask;
    setActiveTask(null);
  
  
    if (!over || !task) return;
  
    const overId = String(over.id);
  
    // Drop on next week zone
    if (overId === "move-next-week-zone") {
      const today = new Date(`${task.date}T12:00:00`);
  
      const startOfThisWeek = new Date(today);
      startOfThisWeek.setDate(today.getDate() - today.getDay());
  
      const nextSunday = addWeeks(startOfThisWeek, 1);
  
      updateTask(task.id, { date: formatDateKey(nextSunday) });
      return;
    }
  
    // Dropped on a band inside a day: "<dateStr>::then". Commits the card to
    // the middle band, moving it to that day at the same time if it came from
    // another one.
    if (overId.includes('::')) {
      const [bandDate, bandName] = overId.split('::');

      // Dropping onto Focus stars the card, so the drop goes through exactly
      // the same cap as the star button: a 4th drop bumps the lowest-ranked
      // one down to Then rather than quietly overfilling the band.
      if (weekKeys.includes(bandDate) && bandName === 'focus') {
        // A card promoted out of the collapsed bottom band must not keep
        // band: 'later' — unstarring it later would drop it straight back into
        // the hidden band, which is indistinguishable from the card vanishing.
        if (task.date !== bandDate || task.band === 'later') {
          updateTask(task.id, {
            ...(task.date !== bandDate ? { date: bandDate } : {}),
            ...(task.band === 'later' ? { band: 'then' as const } : {}),
          });
        }
        const res = starTask(task.id, bandDate);
        if (!res.success && res.message) alert(res.message);
        return;
      }

      // Demote into the collapsed bottom band — the only way a card gets
      // there, and always a deliberate drag.
      if (weekKeys.includes(bandDate) && bandName === 'later') {
        // unstarTask, never a raw field clear: it also closes the gap in the
        // remaining ranks. Clearing starredRank inline leaves Focus holding
        // ranks 1 and 3, and every later comparison on rank is then off.
        if (task.starredDate) unstarTask(task.id);
        updateTask(task.id, {
          band: 'later',
          ...(task.date !== bandDate ? { date: bandDate } : {}),
        });
        return;
      }

      if (weekKeys.includes(bandDate) && bandName === 'then') {
        // THE BAND YOU DROP INTO WINS. This used to clear the star only when
        // the day also changed, so dragging a card out of Focus into the same
        // day's Then left starredDate set — and since the column decides Focus
        // membership by starredDate, the card was put straight back. It looked
        // like the drag did nothing, and it made Focus a one-way door you could
        // only leave via the star button.
        if (task.starredDate) unstarTask(task.id);
        updateTask(task.id, {
          band: 'then',
          ...(task.date !== bandDate ? { date: bandDate } : {}),
        });
        return;
      }
    }

    // Dropped on the column background → the day's visible middle band.
    // Never the collapsed one: a plain drop between days must not hide a card.
    if (weekKeys.includes(overId)) {
      updateTask(task.id, { date: overId, band: 'then' });
      return;
    }
  
    // Dropped on top of another task → infer its column
    const overTask = tasks.find((t) => t.id === overId);
    if (overTask?.date && weekKeys.includes(overTask.date)) {
      // Check if reordering starred tasks within same day
      if (
        task.date === overTask.date &&
        task.starredDate === task.date &&
        overTask.starredDate === overTask.date
      ) {
        // Reorder starred tasks
        const starredTasks = tasks
          .filter((t) => t.starredDate === task.date && t.status === 'todo')
          .sort((a, b) => (a.starredRank || 999) - (b.starredRank || 999));
        
        const oldIndex = starredTasks.findIndex((t) => t.id === task.id);
        const newIndex = starredTasks.findIndex((t) => t.id === overTask.id);
        
        if (oldIndex !== -1 && newIndex !== -1 && oldIndex !== newIndex) {
          // Create new order
          const reordered = [...starredTasks];
          reordered.splice(oldIndex, 1);
          reordered.splice(newIndex, 0, task);
          
          reorderStarredTasks(task.date, reordered.map(t => t.id));
        }
      } else if (
        overTask.starredDate === overTask.date &&
        task.starredDate !== overTask.date
      ) {
        // Dropped onto a card that is in Focus → join Focus. This used to fall
        // through to a plain move, so dropping onto a starred card looked like
        // nothing happened. Routed through starTask, so the cap still holds and
        // a 4th drop bumps the lowest-ranked card down to Then.
        // Same reason as the Focus strip: clear 'later' on the way up, or
        // unstarring would hide the card in the collapsed band.
        if (task.date !== overTask.date || task.band === 'later') {
          updateTask(task.id, {
            ...(task.date !== overTask.date ? { date: overTask.date } : {}),
            ...(task.band === 'later' ? { band: 'then' as const } : {}),
          });
        }
        const res = starTask(task.id, overTask.date);
        if (!res.success && res.message) alert(res.message);
      } else if (
        task.date === overTask.date &&
        task.starredDate !== task.date &&
        overTask.starredDate !== overTask.date &&
        (task.band === 'later') === (overTask.band === 'later')
      ) {
        // Same day, same band, neither starred → reorder within the band.
        const bandOf = (t: Task) => (t.band === 'later' ? 'later' : 'then');
        const siblings = tasks
          .filter(
            (t) =>
              t.date === task.date &&
              t.status === 'todo' &&
              t.taskType !== 'oneonone' &&
              t.starredDate !== t.date &&
              bandOf(t) === bandOf(task)
          )
          .sort(
            (a, b) =>
              (a.sortOrder ?? Number.MAX_SAFE_INTEGER) -
              (b.sortOrder ?? Number.MAX_SAFE_INTEGER)
          );

        const oldIndex = siblings.findIndex((t) => t.id === task.id);
        const newIndex = siblings.findIndex((t) => t.id === overTask.id);
        if (oldIndex !== -1 && newIndex !== -1 && oldIndex !== newIndex) {
          const reordered = [...siblings];
          reordered.splice(oldIndex, 1);
          reordered.splice(newIndex, 0, task);
          reorderBandTasks(reordered.map((t) => t.id));
        }
      } else {
        // The target's Focus slot is not transferable: that cap is per-day and
        // is earned by starring, never by landing next to a starred card. This
        // fires whatever the day, because the branch above already handled
        // every drop onto a card that IS in Focus — so arriving here means the
        // card you aimed at is not starred, and neither should you be.
        if (task.starredDate) unstarTask(task.id);

        // Dropped onto another card: land in THAT card's day AND that card's
        // band. Carrying the band over matters for safety as much as for
        // sense — without it a card from "If there's time" kept band='later'
        // and arrived hidden in its new day, which is the same vanishing act
        // the unstar bug caused, just by a different route. Dropping onto a
        // visible card must always leave you visible.
        updateTask(task.id, {
          date: overTask.date,
          band: overTask.band === 'later' ? 'later' : 'then',
        });
      }
    }
  };

  /* ---------------- Render ---------------- */

  return (
    <div className="relative flex flex-col h-full overflow-hidden bg-white">
      <Header
        currentDate={currentDate}
        viewMode={viewMode}
        weeklyStats={{
          done: completedCount,
          total: totalCount,
        }}
        onPrev={() => setCurrentDate((d) => addWeeks(d, -1))}
        onNext={() => setCurrentDate((d) => addWeeks(d, 1))}
        onToday={() => setCurrentDate(new Date())}
        onViewModeChange={setViewMode}
        onAIEntryClick={() => onAIEntryClick?.()}
      />

      {viewMode === "month" ? (
        <MonthView
  currentDate={currentDate}
  tasks={tasks.filter((t) => t.taskType !== "oneonone")}
  category={category}
  onUpdateTask={(id, updates) => updateTask(id, updates)}
  onDateClick={(d) => {
    setCurrentDate(d);
    setViewMode("week");
  }}
/>
      ) : (
        <DndContext
        sensors={sensors}
        collisionDetection={collisionWithNextWeekPriority}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        // Auto-scroll was off entirely, which is why a column's lower bands
        // were unreachable: in a busy day "If there's time" sits hundreds of
        // pixels below the fold and dragging towards it did nothing. It is
        // restricted to the columns' own vertical scrollers — the board's
        // horizontal scroller is driven by ScrollMonitor, and letting dnd-kit
        // also drive it made the week slide around under the cursor.
        autoScroll={{
          canScroll: (el) =>
            el instanceof HTMLElement && el.classList.contains('column-scroll'),
        }}
        >
          <ScrollMonitor scrollRef={scrollRef} />
          <MoveToNextWeekDropZone active={!!activeTask} />

          <div
  ref={scrollRef}
  className="flex-1 overflow-x-auto overflow-y-hidden touch-pan-y"
>
            <div className="flex min-w-max gap-4 px-6 pb-4 h-full items-stretch">
            <SortableContext
  items={weeklyTasks.map((t) => t.id)}
  strategy={verticalListSortingStrategy}
>
                {weekDays.map((day) => {
                  const key = formatDateKey(day);
                  const dayTasks = sortTasks(
                    tasks.filter(
                      (t) =>
                        t.taskType !== "oneonone" &&
                        typeof t.date === "string" &&
                        t.date === key &&
                        t.category === category
                    )
                  );

                  return (
<Column
  key={key}
  date={day}
  tasks={dayTasks}
  category={category}
  newTaskId={highlightTaskId || newTaskId}
  onAddTask={(date) => {
    const id = generateId();
    addTask({
      id,
      title: "New Task",
      content: DEFAULT_TASK_BODY,
      date,
      taskType: "calendar",
      status: "todo",
      priority: "p3",
      category,
      // Captured work goes straight into Then. The bottom band is somewhere you
      // DEMOTE things to, never where new work silently lands — it is collapsed
      // by default, and a card you cannot see is a card you have lost.
      band: "then",
      createdAt: new Date().toISOString(),
    });
    setNewTaskId(id);
  }}
  onUpdateTaskStatus={(id, s) => updateTask(id, { status: s })}
  onUpdateTaskPriority={(id, p) => updateTask(id, { priority: p })}
  onUpdateTaskContent={(id, c) => updateTask(id, { content: c })}
  onUpdateTaskTitle={(id, t) => updateTask(id, { title: t })}
  onDeleteTask={deleteTask}
  selectedTaskIds={selectedTaskIds}
  onGrabAll={handleGrabAll}
  onToggleSelect={grabModeActive ? handleToggleSelect : undefined}
/>
                  );
                })}
              </SortableContext>
            </div>
          </div>

          {createPortal(
            <DragOverlay dropAnimation={dropAnimation}>
              {activeTask && (
                <div className="w-[320px]">
                  <TaskCard
  task={activeTask}
  disableDrag
  onUpdateStatus={() => {}}
  onUpdatePriority={() => {}}
  onUpdateContent={() => {}}
  onUpdateTitle={() => {}}
  onDelete={() => {}}
/>
                </div>
              )}
            </DragOverlay>,
            document.body
          )}
        </DndContext>
      )}

      {/* Floating grab action bar */}
      {selectedTaskIds.size > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 bg-slate-900 text-white rounded-full px-4 py-2.5 shadow-2xl ring-1 ring-white/10">
          <span className="text-sm font-medium mr-1 text-slate-300">
            Move {selectedTaskIds.size} task{selectedTaskIds.size !== 1 ? 's' : ''} to
          </span>
          {weekDays.map(day => {
            const key = formatDateKey(day);
            const allSelected = tasks
              .filter(t => t.date === key && t.status === 'todo' && t.taskType !== 'oneonone' && t.category === category)
              .every(t => selectedTaskIds.has(t.id));
            const isSource = allSelected && tasks.filter(t => t.date === key && t.status === 'todo' && t.taskType !== 'oneonone' && t.category === category).length === selectedTaskIds.size;
            return (
              <button
                key={key}
                onClick={() => handleMoveSelected(key)}
                className={cn(
                  "px-2.5 py-1 rounded-full text-xs font-bold transition-all",
                  isSource
                    ? "bg-slate-700 text-slate-400 cursor-not-allowed"
                    : "bg-blue-500 hover:bg-blue-400 text-white"
                )}
              >
                {format(day, 'EEE d')}
              </button>
            );
          })}
          <div className="w-px h-4 bg-slate-600 mx-1" />
          <button
            onClick={() => {
              const today = new Date();
              const daysUntilSunday = (7 - today.getDay()) % 7 || 7;
              const nextSun = addDays(today, daysUntilSunday);
              handleMoveSelected(formatDateKey(nextSun));
            }}
            className="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-500 hover:bg-amber-400 text-white transition-all"
          >
            → Sun
          </button>
          <button
            onClick={() => { setSelectedTaskIds(new Set()); setGrabModeActive(false); }}
            className="ml-1 text-slate-400 hover:text-white text-xs font-medium transition-colors"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
};