// FILE: src/components/Column.tsx

import React, { useState } from 'react';
import { format, isToday } from 'date-fns';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Plus, ChevronDown, ChevronRight } from 'lucide-react';

import { TaskCard } from '@/components/TaskCard';
import { Task, TaskStatus, TaskPriority, TaskCategory } from '@/domain/types';
import { cn, formatDateKey } from '@/domain/utils';

/* -----------------------------------------------
 * Category styles (local, no theme dependency)
 * --------------------------------------------- */
const CATEGORY_STYLES: Record<
  TaskCategory,
  {
    accent: string;
    softBg: string;
    border: string;
    accentBg: string;
  }
> = {
  work: {
    accent: 'text-blue-600',
    softBg: 'bg-blue-50/40',
    border: 'border-blue-200',
    accentBg: 'bg-blue-600',
  },
  personal: {
    accent: 'text-violet-600',
    softBg: 'bg-violet-50/40',
    border: 'border-violet-200',
    accentBg: 'bg-violet-600',
  },
};

interface ColumnProps {
  date: Date;
  tasks: Task[];
  category: TaskCategory;
  newTaskId: string | null;
  onAddTask: (dateStr: string) => void;
  onUpdateTaskStatus: (id: string, status: TaskStatus) => void;
  onUpdateTaskPriority: (id: string, priority: TaskPriority) => void;
  onUpdateTaskContent: (id: string, content: string) => void;
  onUpdateTaskTitle: (id: string, title: string) => void;
  onDeleteTask: (id: string) => void;
  selectedTaskIds?: Set<string>;
  onGrabAll?: (dayKey: string) => void;
  onToggleSelect?: (id: string) => void;
}

/* -----------------------------------------------
 * Section Divider
 * --------------------------------------------- */
// The day has three bands, and the caps are the whole point of them.
//
// FOCUS_CAP is enforced in state (starTask bumps a 4th into Then). THEN_CAP is
// deliberately NOT enforced — it nags and nothing more, because a hard limit in
// the middle band would just push work into the bottom one and teach you to
// ignore the band rather than the work.
//
// The numbers come from Matthew's own throughput, not from taste: over the last
// six months he completes a median of 4 tasks per weekday, p75 of 6, p90 of 8.
// Focus 3 + Then 4 = 7 committed, which sits between his p75 and p90 — a day
// that is ambitious but has actually happened. Past that it is fantasy, and the
// counter says so.
const FOCUS_CAP = 3;
const THEN_CAP = 4;

// A band's header IS its drop target.
//
// It used to be a separate 28px strip underneath. That failed for the reason
// the strip was invisible to the user in the first place: in a busy column the
// bottom band sits 700px below the fold, and with autoScroll off there was no
// way to drag down to it at all. Two changes fix that together — the header
// carries the droppable (a real, labelled target you can see and aim at), and
// `stick` pins the two end bands to the top and bottom of the column's
// scroller so both are on screen at every scroll position.
const BandHeader = ({
  label, count, cap, hard, collapsible, collapsed, onToggle, dropId, stick,
}: {
  label: string;
  count: number;
  cap?: number;
  hard?: boolean;
  collapsible?: boolean;
  collapsed?: boolean;
  onToggle?: () => void;
  dropId: string;
  stick?: 'top' | 'bottom';
}) => {
  const over = cap !== undefined && count > cap;
  const { setNodeRef, isOver } = useDroppable({ id: dropId, data: { type: 'Band' } });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        'flex items-center gap-2 pt-2 pb-1 px-1 select-none rounded-md transition-colors',
        collapsible && 'cursor-pointer',
        // Pinned bands need an opaque backdrop or the cards scroll through them.
        stick === 'top' && 'sticky top-0 z-10 bg-white/95 backdrop-blur-sm',
        stick === 'bottom' && 'sticky bottom-0 z-10 bg-white/95 backdrop-blur-sm',
        isOver && 'bg-slate-100 ring-2 ring-inset ring-slate-300'
      )}
      onClick={collapsible ? onToggle : undefined}
    >
      {collapsible && (
        collapsed
          ? <ChevronRight size={11} className="text-slate-300 shrink-0" />
          : <ChevronDown size={11} className="text-slate-300 shrink-0" />
      )}
      <span className="text-[10px] uppercase font-bold tracking-wide text-slate-400">
        {label}
      </span>
      {cap !== undefined ? (
        <span
          className={cn(
            'text-[10px] font-semibold tabular-nums',
            over ? 'text-amber-600' : 'text-slate-300'
          )}
          title={
            hard
              ? `Hard limit — starring a ${cap + 1}th moves the lowest one down to Then`
              : over
                ? `Over your usual day. You finish a median of 4 tasks on a weekday.`
                : undefined
          }
        >
          {count}/{cap}
        </span>
      ) : (
        <span className="text-[10px] font-semibold tabular-nums text-slate-300">{count}</span>
      )}
      <div className="h-px bg-slate-100 flex-1" />
    </div>
  );
};

const SectionDivider = ({ label }: { label: string }) => (
  <div className="flex items-center gap-2 py-2 px-1 opacity-60">
    <div className="h-px bg-slate-200 flex-1" />
    <span className="text-[10px] uppercase font-bold text-slate-300">
      {label}
    </span>
    <div className="h-px bg-slate-200 flex-1" />
  </div>
);

export const Column: React.FC<ColumnProps> = ({
  date,
  tasks,
  category,
  newTaskId,
  onAddTask,
  onUpdateTaskStatus,
  onUpdateTaskPriority,
  onUpdateTaskContent,
  onUpdateTaskTitle,
  onDeleteTask,
  selectedTaskIds,
  onGrabAll,
  onToggleSelect,
}) => {
  const dateStr = formatDateKey(date);
  const isCurrentDay = isToday(date);
  const categoryStyles = CATEGORY_STYLES[category];

  const { setNodeRef, isOver } = useDroppable({
    id: dateStr,
    data: { type: 'Column', dateStr },
  });

  const activeTasks = tasks.filter((t) => t.status === 'todo');
  const doneTasks = tasks.filter((t) => t.status === 'done');
  const missedTasks = tasks.filter((t) => t.status === 'missed');

  // Star stats for this day
  const starredActive = tasks.filter((t) => t.starredDate === dateStr && t.status === 'todo').length;
  const starredComplete = tasks.filter((t) => t.starredDate === dateStr && t.status === 'done').length;
  const totalStarred = starredActive + starredComplete;

  // The day in three bands. Position IS the priority now — which is why the
  // P1/P2/P3 badge is gone. A label you can apply to everything ranks nothing,
  // and the data said so plainly: 69% of tasks were P1, and P2 finished no more
  // often than P3. The star, capped at 3, finished 91.5% against 67.4%. The cap
  // was doing the work, not the label.
  const focusTasks = activeTasks
    .filter((t) => t.starredDate === dateStr)
    .sort((a, b) => (a.starredRank || 999) - (b.starredRank || 999));
  // The bottom band is opt-IN ('later'), never the default.
  //
  // It used to be the other way round — anything without a band fell to the
  // bottom — and because that band is collapsed, a card with no band was simply
  // invisible. Unstarring dropped a card straight into it and looked exactly
  // like a delete. Any task arriving without a band (from MCP, the phone, an
  // older row) would have done the same.
  //
  // So: no band means Then. Disappearing from view has to be chosen.
  // Null sorts LAST, never first: a row from before this column existed, or one
  // written by MCP or the phone, drops to the bottom of its band instead of
  // jumping the queue ahead of an order you set by hand.
  const byOrder = (a: Task, b: Task) =>
    (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER);
  const thenTasks = activeTasks
    .filter((t) => t.starredDate !== dateStr && t.band !== 'later')
    .sort(byOrder);
  const restTasks = activeTasks
    .filter((t) => t.starredDate !== dateStr && t.band === 'later')
    .sort(byOrder);

  // Collapsed by default so the bottom band is visible without being loud —
  // but never when it is the only thing in the day, or the column reads empty.
  const [restCollapsed, setRestCollapsed] = useState(true);
  const showRest =
    !restCollapsed || (focusTasks.length === 0 && thenTasks.length === 0);

  const completed = doneTasks.length;
  const active = activeTasks.length;
  const total = completed + active;

  return (
    <div
      className={cn(
        'flex flex-col h-full min-w-[320px] max-w-[380px] w-full border-r last:border-r-0 shrink-0 bg-white transition-colors',
        isCurrentDay && categoryStyles.softBg
      )}
    >
      {/* -------------------------------- Header -------------------------------- */}
      <div
        className={cn(
          'p-3 flex flex-col gap-1 border-b sticky top-0 z-10 backdrop-blur-sm bg-white/80',
          categoryStyles.border,
          isCurrentDay && categoryStyles.softBg
        )}
      >
        <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
          {format(date, 'EEE')}
        </span>

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'text-lg font-bold flex items-center justify-center w-8 h-8 rounded-full',
                isCurrentDay
                  ? cn('text-white', categoryStyles.accentBg)
                  : 'text-slate-700'
              )}
            >
              {format(date, 'd')}
            </span>

            {isCurrentDay && (
              <span className={cn('text-xs font-medium', categoryStyles.accent)}>
                Today
              </span>
            )}

            {/* Star tally - show on all days */}
            {totalStarred > 0 && (
              <span className="flex items-center gap-1 text-yellow-600 text-xs font-medium">
                <span>★</span>
                <span>
                  {starredComplete}/{totalStarred}
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
            <span className="flex items-center gap-1">
              <span className="text-green-600">✓</span>
              {completed}
            </span>
            <span className="flex items-center gap-1">
              <span className="text-slate-400">•</span>
              {active}
            </span>
            <span className="flex items-center gap-1">
              <span className="text-slate-400">|</span>
              {total}
            </span>
            {onGrabAll && activeTasks.length > 0 && (
              <button
                onClick={() => onGrabAll(dateStr)}
                className={cn(
                  "ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide transition-all",
                  selectedTaskIds && activeTasks.some(t => selectedTaskIds.has(t.id))
                    ? "bg-blue-500 text-white"
                    : "bg-slate-100 text-slate-500 hover:bg-blue-100 hover:text-blue-600"
                )}
                title="Grab all incomplete tasks"
              >
                Grab
              </button>
            )}
          </div>
        </div>
      </div>

      {/* -------------------------------- Tasks (DROPPABLE AREA) -------------------------------- */}
      <div
        ref={setNodeRef}
        className={cn(
          'column-scroll flex-1 p-3 overflow-y-auto flex flex-col gap-2 transition-colors',
          isOver && cn(categoryStyles.softBg, 'ring-2 ring-inset', categoryStyles.border)
        )}
      >
        <SortableContext
          items={tasks.map((t) => t.id)}
          strategy={verticalListSortingStrategy}
        >
{(() => {
            const card = (task: Task) => (
              <TaskCard
                key={task.id}
                task={task}
                density="dense"
                isNewTask={task.id === newTaskId && task.taskType !== "oneonone"}
                onUpdateStatus={onUpdateTaskStatus}
                onUpdatePriority={onUpdateTaskPriority}
                onUpdateContent={onUpdateTaskContent}
                onUpdateTitle={onUpdateTaskTitle}
                onDelete={onDeleteTask}
                selected={selectedTaskIds?.has(task.id)}
                onToggleSelect={onToggleSelect}
              />
            );
            return (
              <>
                {/* Focus — the star you already use, promoted from a side
                    feature to the top band of the day. */}
                {/* Always rendered, even when empty: an empty Focus still has
                    to be a place you can drag onto, and "0/3" is an invitation
                    rather than noise.

                    Counts COMPLETED focus tasks too, because the cap does. A
                    slot you finished is a slot you spent: finishing one does
                    not hand you a fourth. Counting only the open ones would
                    show "2/3" on a day that is actually full, and then bump
                    something when you starred the next. */}
                <BandHeader
                  label="Focus"
                  count={totalStarred}
                  cap={FOCUS_CAP}
                  hard
                  dropId={`${dateStr}::focus`}
                  stick="top"
                />
                {focusTasks.map(card)}

                <BandHeader
                  label="Then"
                  count={thenTasks.length}
                  cap={THEN_CAP}
                  dropId={`${dateStr}::then`}
                />
                {thenTasks.map(card)}

                <BandHeader
                  label="If there's time"
                  count={restTasks.length}
                  collapsible
                  collapsed={!showRest}
                  onToggle={() => setRestCollapsed((c) => !c)}
                  dropId={`${dateStr}::later`}
                  stick="bottom"
                />
                {showRest && restTasks.map(card)}
              </>
            );
          })()}

          {doneTasks.length > 0 && (
            <>
              <SectionDivider label="Done" />
              {doneTasks.map((task) => (
                <TaskCard
  key={task.id}
  task={task}
  density="dense"
  isNewTask={task.id === newTaskId}
  onUpdateStatus={onUpdateTaskStatus}
  onUpdatePriority={onUpdateTaskPriority}
  onUpdateContent={onUpdateTaskContent}
  onUpdateTitle={onUpdateTaskTitle}
  onDelete={onDeleteTask}
/>
              ))}
            </>
          )}

          {missedTasks.length > 0 && (
            <>
              <SectionDivider label="Won't Do" />
              {missedTasks.map((task) => (
                <TaskCard
  key={task.id}
  task={task}
  density="dense"
  isNewTask={task.id === newTaskId}
  onUpdateStatus={onUpdateTaskStatus}
  onUpdatePriority={onUpdateTaskPriority}
  onUpdateContent={onUpdateTaskContent}
  onUpdateTitle={onUpdateTaskTitle}
  onDelete={onDeleteTask}
/>
              ))}
            </>
          )}
        </SortableContext>

        {/* Add Task */}
        <button
          onClick={() => onAddTask(dateStr)}
          className="flex items-center justify-center w-full p-2 rounded text-slate-300 hover:text-slate-500 hover:bg-slate-50 transition mt-1 group"
        >
          <Plus size={20} className="group-hover:scale-110 transition" />
        </button>
      </div>
    </div>
  );
};