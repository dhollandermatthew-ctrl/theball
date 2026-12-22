  // FILE: src/domain/state.ts
  import { create } from "zustand";
  import { immer } from "zustand/middleware/immer";
  import type { Goal, HealthData, BloodWorkRecord, WorkoutRecord, PersonalProfile, ProductKnowledgeItem, KnowledgeCommand, TranscriptRecord, SpeakerUtterance, UserCollection, SavedArtifact, StakeholderProfile, TalkTrack, Signal, SlackChannelConfig } from "./types";

  import { domainKeepsContentInDb } from "./types";
  import { enqueue, triggerSync, getPendingIds, getRecentlyTouchedIds } from "@/db/sync";
  import { db, client } from "@/db/client";
  import { eq } from "drizzle-orm";
  import { backupToLocalStorage, loadFromLocalStorage, onOnlineStatusChange, saveUserCollections, loadUserCollections, savePinnedKnowledge, loadPinnedKnowledge, isOnline } from "@/db/offlineStorage";

  import {
    tasks as tasksTable,
    oneOnOnes as oneOnOneTable,
    oneOnOnePeople as oneOnOnePeopleTable,
    goals as goalsTable,
    healthBloodwork as healthBloodworkTable,
    healthWorkouts as healthWorkoutsTable,
    healthProfile as healthProfileTable,
    productKnowledge as productKnowledgeTable,
    knowledgeCommands as knowledgeCommandsTable,
    transcripts as transcriptsTable,
    savedArtifacts as savedArtifactsTable,
    stakeholderProfiles as stakeholderProfilesTable,
    talkTracks as talkTracksTable,
    signals as signalsTable,
  } from "@/db/schema";

  export const CURRENT_STATE_VERSION = 7;

// Task IDs that exist in Zustand/localStorage but haven't been INSERTed to Turso yet.
// We defer the INSERT until the user commits a real title so Turso never stores "New Task".
const pendingTaskInserts = new Set<string>();

// Stringify JSON fields before writing tasks to Turso.
function serializeTaskForTurso(data: Partial<Task>): any {
  const result: any = { ...data };
  if (result.urls !== undefined) result.urls = JSON.stringify(result.urls ?? []);
  if (result.attachments !== undefined) result.attachments = JSON.stringify(result.attachments ?? []);
  return result;
}



  // -----------------------------------------------------
  // Types
  // -----------------------------------------------------
  export interface Task {
    id: string;
    title: string;
    content: string;
  
    // ✅ calendar only
    date?: string | null;
  
    // ✅ task routing (so 1:1 tasks persist + reload correctly)
    taskType: "calendar" | "oneonone";
    conversationWith?: string; // OneOnOnePerson.id
  
    status: "todo" | "in_progress" | "done" | "missed";
    priority: "p1" | "p2" | "p3";
    category: "work" | "personal";
  
  // ✅ Daily Focus (max 3 per day, ranked)
  starredDate?: string | null; // "2026-03-03" when starred for that day
  starredRank?: number | null; // 1, 2, or 3 - order of importance

  // Band within the day. Focus is starredDate/starredRank above (hard cap 3).
  // 'later' is the uncapped, collapsed "If there's time" band at the bottom.
  // ANYTHING ELSE — 'then', null, undefined, a value from an older row — is the
  // soft-capped middle band, which is visible. The bottom band is opt-in on
  // purpose: it is collapsed, so a card that lands there by default rather than
  // by choice has effectively been deleted from view.
  band?: 'then' | 'later' | null;

  // Position within its band on its day, ascending. Focus is ranked separately
  // by starredRank. Null sorts last, so a row that predates this column or
  // arrives from MCP lands at the bottom of its band rather than vanishing or
  // jumping to the top.
  sortOrder?: number | null;

  // ✅ Links & file attachments
  urls?: string[];
  attachments?: Array<{ name: string; path: string }>;

  createdAt: string;
}

export interface OneOnOneItem {
  id: string;
  personId: string;
  content: string;
  isCompleted: boolean;
  createdAt: string;
}

export interface OneOnOnePerson {
  id: string;
  name: string;
  avatarColor: string;
  sortOrder: number;
}

export interface Settings {
  zoom: number;
  sidebarOpen: boolean;
  sidebarWidth?: number;
  matthewVoiceProfileId?: string | null;
}

// -----------------------------------------------------
// Main app state shape
// -----------------------------------------------------
export interface AppState {
  version: number;

  tasks: Task[];
  people: OneOnOnePerson[];
  oneOnOnes: Record<string, OneOnOneItem[]>;
  goals: Goal[];
  healthData: HealthData;
  productKnowledge: ProductKnowledgeItem[];
  knowledgeCommands: KnowledgeCommand[];
  userCollections: UserCollection[];
  transcripts: TranscriptRecord[];
  savedArtifacts: SavedArtifact[];
  stakeholderProfiles: StakeholderProfile[];
  talkTracks: TalkTrack[];
  signals: Signal[];
  slackChannelConfigs: SlackChannelConfig[];

  settings: Settings;

  hydrated: boolean;

  set: (fn: (draft: AppState) => void) => void;
  setHydrated: () => void;
    
    // Goals
    loadGoals: (goals: Goal[]) => void;
    addGoal: (goal: Goal) => void;
    updateGoal: (id: string, updates: Partial<Goal>) => void;
    deleteGoal: (id: string) => void;
    reorderGoals: (goals: Goal[]) => void;

    // Tasks
    addTask: (task: Task) => void;
    updateTask: (id: string, updates: Partial<Task>) => void;
    deleteTask: (id: string) => void;
    starTask: (id: string, date: string) => { success: boolean; message?: string };
    unstarTask: (id: string) => void;
    reorderStarredTasks: (date: string, taskIds: string[]) => void;
    reorderBandTasks: (taskIds: string[]) => void;
    rollTasksToNextWeek: (taskIds: string[]) => void;

    // 1:1 people
    addPerson: (p: OneOnOnePerson) => void;
    editPerson: (id: string, updates: Partial<OneOnOnePerson>) => void;
    reorderPeople: (orderedIds: string[]) => void;
    deletePerson: (id: string) => void;

    // 1:1 notes
    addOneOnOneItem: (item: OneOnOneItem) => void;
    updateOneOnOneItem: (id: string, updates: Partial<OneOnOneItem>) => void;
    deleteOneOnOneItem: (id: string) => void;

    // Health
    addBloodwork: (record: BloodWorkRecord) => void;
    updateBloodwork: (id: string, updates: Partial<BloodWorkRecord>) => void;
    deleteBloodwork: (id: string) => void;
    addWorkout: (record: WorkoutRecord) => void;
    updateWorkout: (id: string, updates: Partial<WorkoutRecord>) => void;
    deleteWorkout: (id: string) => void;
    updateHealthProfile: (profile: PersonalProfile) => void;

    // Product Knowledge
    addKnowledgeItem: (item: ProductKnowledgeItem) => void;
    updateKnowledgeItem: (id: string, updates: Partial<ProductKnowledgeItem>) => void;
    deleteKnowledgeItem: (id: string) => void;

    // Knowledge Commands
    addKnowledgeCommand: (cmd: KnowledgeCommand) => void;
    updateKnowledgeCommand: (id: string, updates: Partial<KnowledgeCommand>) => void;
    deleteKnowledgeCommand: (id: string) => void;

    // User Collections
    addUserCollection: (col: UserCollection) => void;
    updateUserCollection: (id: string, updates: Partial<UserCollection>) => void;
    deleteUserCollection: (id: string) => void;

    // Pinned Knowledge
    pinnedKnowledgeIds: string[];
    pinKnowledgeItem: (id: string) => void;
    unpinKnowledgeItem: (id: string) => void;

    // Transcripts
    addTranscript: (record: TranscriptRecord) => void;
    updateTranscript: (id: string, updates: Partial<TranscriptRecord>) => void;
    deleteTranscript: (id: string) => void;

    // Saved Artifacts
    addSavedArtifact: (artifact: SavedArtifact) => void;
    updateSavedArtifact: (id: string, updates: Partial<SavedArtifact>) => void;
    touchArtifactViewed: (id: string) => void;
    toggleArtifactStar: (id: string) => void;
    deleteSavedArtifact: (id: string) => void;

    // Stakeholder Profiles
    addStakeholderProfile: (profile: StakeholderProfile) => void;
    updateStakeholderProfile: (id: string, updates: Partial<StakeholderProfile>) => void;
    deleteStakeholderProfile: (id: string) => void;

    // Talk Tracks
    addTalkTrack: (track: TalkTrack) => void;
    updateTalkTrack: (id: string, updates: Partial<TalkTrack>) => void;
    deleteTalkTrack: (id: string) => void;

    // Signals
    addSignal: (signal: Signal) => void;
    updateSignal: (id: string, updates: Partial<Signal>) => void;
    deleteSignal: (id: string) => void;
    setSlackChannelConfigs: (configs: SlackChannelConfig[]) => void;

    // helpers
    getNoteCount: (id: string) => number;
  }

// -----------------------------------------------------
// Refresh safety
// -----------------------------------------------------
// A refresh REPLACES a collection with what Turso has. Anything written in the
// last few seconds is still sitting in the sync queue and is therefore absent
// from that result — so a plain replace deletes it. That is what made cards
// vanish while being typed in: the background refresh runs every 30s and on
// window focus, so pausing mid-title was enough to lose the card, and the
// localStorage backup that follows made the loss permanent.
//
// Records with queued writes are therefore kept from local state and the remote
// copy is dropped for them. A queued DELETE is handled by the same rule: the
// remote row is dropped and local has no replacement, so it stays deleted.
function preservePending<T extends { id: string }>(
  remote: T[],
  local: T[],
  table: string,
  alsoKeep?: Set<string>,
): T[] {
  const pending = getPendingIds(table);
  // A record whose write has already flushed is still at risk: the refresh's
  // snapshot was taken before that write, so applying it would roll the record
  // back or drop it entirely. Keep local for anything written to recently,
  // flushed or not.
  for (const id of getRecentlyTouchedIds(table)) pending.add(id);
  // Freshly created tasks are the dangerous case: addTask deliberately queues
  // NOTHING (the Turso INSERT is deferred until the first real title lands, so
  // a "New Task" placeholder can never be written). That leaves a new card in
  // neither Turso nor the queue, so the queue alone cannot vouch for it and the
  // refresh would delete a card the user is still typing into.
  if (alsoKeep) for (const id of alsoKeep) pending.add(id);
  if (pending.size === 0) return remote;
  const kept = remote.filter((r) => !pending.has(r.id));
  for (const l of local) if (pending.has(l.id)) kept.push(l);
  return kept;
}

// -----------------------------------------------------
// Row mappers
// -----------------------------------------------------
// saved_artifacts is loaded from Turso on three paths (initial hydrate,
// resync, refresh). Each used to inline its own mapping, so a column added
// to one was silently dropped by the other two — which is how type/domain/
// summary (and filePath/status/version before them) went missing.
function mapArtifactRow(r: any): SavedArtifact {
  return {
    id: r.id,
    url: r.url || undefined,
    title: r.title,
    description: r.description || '',
    summary: r.summary || undefined,
    tags: r.tags ? JSON.parse(r.tags) : [],
    type: (r.type as SavedArtifact['type']) || undefined,
    domain: (r.domain as SavedArtifact['domain']) || 'work',
    topic: r.topic || undefined,
    filePath: r.file_path || r.filePath || undefined,
    htmlContent: r.html_content || r.htmlContent || undefined,
    textContent: r.text_content || r.textContent || undefined,
    fileName: r.file_name || r.fileName || undefined,
    meta: r.meta ? JSON.parse(r.meta) : undefined,
    status: (r.status as SavedArtifact['status']) ?? 'active',
    lastVerified: r.lastVerified || undefined,
    version: r.version ?? 1,
    lastViewedAt: r.lastViewedAt || undefined,
    starredAt: r.starredAt || undefined,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt || undefined,
  };
}

// -----------------------------------------------------
// Default state
// -----------------------------------------------------
export const defaultState: Pick<
  AppState,
  | "version"
  | "tasks"
  | "people"
  | "oneOnOnes"
  | "goals"
  | "healthData"
  | "productKnowledge"
  | "knowledgeCommands"
  | "userCollections"
  | "pinnedKnowledgeIds"
  | "transcripts"
  | "savedArtifacts"
  | "stakeholderProfiles"
  | "talkTracks"
  | "signals"
  | "slackChannelConfigs"
  | "settings"
  | "hydrated"
> = {
  version: CURRENT_STATE_VERSION,

  tasks: [],
  people: [],
  oneOnOnes: {},
  goals: [],
  healthData: {
    bloodWorkRecords: [],
    workoutRecords: [],
  },
  productKnowledge: [],
  knowledgeCommands: [],
  userCollections: loadUserCollections(),
  pinnedKnowledgeIds: loadPinnedKnowledge(),
  transcripts: [],
  savedArtifacts: [],
  stakeholderProfiles: [],
  talkTracks: [],
  signals: [],
  slackChannelConfigs: (() => {
    try {
      const stored = localStorage.getItem('theball-slack-channel-configs');
      return stored ? JSON.parse(stored) : [];
    } catch { return []; }
  })(),

    settings: {
    zoom: 1,
    sidebarOpen: true,
    sidebarWidth: 260,
    matthewVoiceProfileId: typeof window !== 'undefined' ? localStorage.getItem('theball-voice-profile-id') || null : null,
  },

  hydrated: false,
};
  export type PersistedState = typeof defaultState;
  // -----------------------------------------------------
  // Zustand Store
  // -----------------------------------------------------
  export const useAppStore = create<AppState>()(
    immer((set, get) => ({
      ...defaultState,

      set: (fn) => set(fn),

      setHydrated: () =>
        set((s) => {
          s.hydrated = true;
        }),

      // ---------------------- TASKS ----------------------
      addTask: async (task) => {
        useAppStore.setState((state) => {
          state.tasks.push(task);
        });

        // ✅ Backup to localStorage immediately (offline-first)
        const currentState = useAppStore.getState();
        backupToLocalStorage({ tasks: currentState.tasks });

        // Defer Turso INSERT until the user commits a real title.
        // If we INSERT now with "New Task" and the title UPDATE fails to sync,
        // Turso permanently stores "New Task" and overwrites localStorage on next launch.
        pendingTaskInserts.add(task.id);
      },

        updateTask: (id, updates) =>
          set((state) => {
            const task = state.tasks.find(t => t.id === id);
            if (!task) return;

            // If task was starred and is being moved to a different day, unstar it.
            //
            // This is done INLINE, on this producer's own draft. It used to call
            // get().unstarTask(id) — a nested set() inside a running producer.
            // The inner producer's changes landed on a draft this one then threw
            // away (`merged` was built from the stale pre-unstar `task`), while
            // the writes it enqueued still went to Turso. Memory and Turso
            // disagreed, and the next refresh made cards jump.
            let finalUpdates = updates;
            if (task.starredDate && updates.date && updates.date !== task.date) {
              const freedDate = task.starredDate;
              const freedRank = task.starredRank || 0;

              if (freedRank > 0) {
                state.tasks.forEach((t) => {
                  if (t.id !== id && t.starredDate === freedDate && t.starredRank && t.starredRank > freedRank) {
                    t.starredRank -= 1;
                    enqueue({
                      type: "update",
                      table: "tasks",
                      id: t.id,
                      // Date travels WITH rank, always. See unstarTask.
                      data: { starredDate: t.starredDate, starredRank: t.starredRank },
                    });
                  }
                });
              }

              // Explicitly clear starred fields in updates
              finalUpdates = {
                ...updates,
                starredDate: null,
                starredRank: null
              };
            }

            const merged = { ...task, ...finalUpdates };
            state.tasks = state.tasks.map((t) =>
              t.id === id ? merged : t
            );

            // ✅ Backup to localStorage immediately
            backupToLocalStorage({ tasks: state.tasks });

            if (pendingTaskInserts.has(id)) {
              // First update for a locally-created task: INSERT the full record now
              // so Turso gets the real title (not the "New Task" placeholder).
              pendingTaskInserts.delete(id);
              enqueue({
                type: "insert",
                table: "tasks",
                data: serializeTaskForTurso(merged),
              });
            } else {
              enqueue({
                type: "update",
                table: "tasks",
                id,
                data: serializeTaskForTurso(finalUpdates),
              });
            }
          }),

      deleteTask: (id) =>
        set((state) => {
          state.tasks = state.tasks.filter((t) => t.id !== id);

          // ✅ Backup to localStorage immediately
          backupToLocalStorage({ tasks: state.tasks });

          if (pendingTaskInserts.has(id)) {
            // Never synced to Turso — nothing to delete there
            pendingTaskInserts.delete(id);
          } else {
            enqueue({
              type: "delete",
              table: "tasks",
              id,
            });
          }
        }),

      starTask: (id, date) => {
        const state = get();
        const task = state.tasks.find((t) => t.id === id);
        if (!task) return { success: false, message: "Task not found" };

        // If already starred for this date, unstar it
        if (task.starredDate === date) {
          get().unstarTask(id);
          return { success: true };
        }

        // Get ALL starred tasks for this date (including completed)
        const starredTasks = state.tasks.filter(
          (t) => t.starredDate === date && t.id !== id
        );

        console.log('[Star Debug] Attempting to star task:', { id, date });
        console.log('[Star Debug] Total starred tasks for this date:', starredTasks.map(t => ({ id: t.id, title: t.title, status: t.status, rank: t.starredRank })));
        console.log('[Star Debug] Count:', starredTasks.length, 'Max: 3');

        // The cap is the point of Focus, so it is never raised — but refusing
        // the 4th star makes you fight the tool. Bump the lowest-ranked task
        // down into Then instead, so promoting something visibly costs
        // something. The tradeoff happens, rather than being declined.
        let bumped: string | undefined;
        if (starredTasks.length >= 3) {
          const lowest = [...starredTasks]
            .filter((t) => t.status === 'todo')
            .sort((a, b) => (b.starredRank || 0) - (a.starredRank || 0))[0];
          // Every slot held by something already done: the day is spent, and
          // demoting a completed task would rewrite history. Refuse instead.
          if (!lowest) {
            return { success: false, message: "All 3 focus slots are already done today" };
          }
          get().unstarTask(lowest.id);
          get().updateTask(lowest.id, { band: 'then' });
          bumped = lowest.title;
          // unstarTask re-ranks the survivors, so re-read them.
          const after = get().tasks.filter((t) => t.starredDate === date && t.id !== id);
          starredTasks.length = 0;
          starredTasks.push(...after);
        }

        // Assign next available rank (among ALL starred tasks)
        const existingRanks = starredTasks.map(t => t.starredRank || 0).filter(r => r > 0);
        let nextRank = 1;
        while (existingRanks.includes(nextRank) && nextRank <= 3) {
          nextRank++;
        }

        set((state) => {
          const task = state.tasks.find((t) => t.id === id);
          if (task) {
            task.starredDate = date;
            task.starredRank = nextRank;
            // Deliberately does NOT touch band. A starred task is shown in
            // Focus regardless of its band, and leaving the band alone means
            // unstarring puts the card back exactly where it came from.
          }

          // ✅ Backup to localStorage immediately
          backupToLocalStorage({ tasks: state.tasks });

          enqueue({
            type: "update",
            table: "tasks",
            id,
            data: { starredDate: date, starredRank: nextRank },
          });
        });

        return bumped
          ? { success: true, message: `Focus is full — "${bumped}" moved down to Then` }
          : { success: true };
      },

      unstarTask: (id) =>
        set((state) => {
          const task = state.tasks.find((t) => t.id === id);
          if (!task || !task.starredDate) return;

          const date = task.starredDate;
          const removedRank = task.starredRank || 0;

          // Unstar this task
          task.starredDate = null;
          task.starredRank = null;

          // Shift down tasks with higher ranks
          if (removedRank > 0) {
            state.tasks.forEach((t) => {
              if (t.starredDate === date && t.starredRank && t.starredRank > removedRank) {
                const newRank = t.starredRank - 1;
                t.starredRank = newRank;

                enqueue({
                  type: "update",
                  table: "tasks",
                  id: t.id,
                  // starredDate travels WITH starredRank, always. Queued updates
                  // merge field by field, so a lone { starredRank } can merge
                  // with a separate { starredDate: null } and write a rank with
                  // no date — a task that is starred according to one column and
                  // not the other, which renders in Then wearing a rank badge.
                  data: { starredDate: t.starredDate, starredRank: newRank },
                });
              }
            });
          }

          // ✅ Backup to localStorage immediately
          backupToLocalStorage({ tasks: state.tasks });

          enqueue({
            type: "update",
            table: "tasks",
            id,
            data: { starredDate: null, starredRank: null },
          });
        }),

      reorderStarredTasks: (date, taskIds) =>
        set((state) => {
          // taskIds is array of task IDs in desired order (★1, ★2, ★3)
          taskIds.forEach((taskId, index) => {
            const task = state.tasks.find((t) => t.id === taskId);
            if (task && task.starredDate === date) {
              const newRank = index + 1; // 1-based ranking
              task.starredRank = newRank;

              enqueue({
                type: "update",
                table: "tasks",
                id: taskId,
                // Date travels with rank — see unstarTask.
                data: { starredDate: date, starredRank: newRank },
              });
            }
          });

          // ✅ Backup to localStorage immediately
          backupToLocalStorage({ tasks: state.tasks });
        }),

      // Order within Then / If there's time. Focus is ranked by starredRank and
      // is not touched here.
      reorderBandTasks: (taskIds) =>
        set((state) => {
          taskIds.forEach((taskId, index) => {
            const task = state.tasks.find((t) => t.id === taskId);
            if (!task || task.sortOrder === index) return;
            task.sortOrder = index;
            enqueue({
              type: "update",
              table: "tasks",
              id: taskId,
              data: { sortOrder: index },
            });
          });
          backupToLocalStorage({ tasks: state.tasks });
        }),

      rollTasksToNextWeek: (taskIds) =>
        set((state) => {
          taskIds.forEach((id) => {
            const task = state.tasks.find((t) => t.id === id);
            if (!task?.date) return;

            const current = new Date(`${task.date}T12:00:00`);
            // Move to the Sunday that starts the next week (Sun=0, so 7-dayOfWeek always lands on next Sunday)
            const daysUntilNextSunday = 7 - current.getDay();
            current.setDate(current.getDate() + daysUntilNextSunday);
            const y = current.getFullYear();
            const m = String(current.getMonth() + 1).padStart(2, "0");
            const d = String(current.getDate()).padStart(2, "0");
            const newDate = `${y}-${m}-${d}`;

            task.date = newDate;
            task.starredDate = null;
            task.starredRank = null;

            enqueue({
              type: "update",
              table: "tasks",
              id,
              data: { date: newDate, starredDate: null, starredRank: null },
            });
          });

          backupToLocalStorage({ tasks: state.tasks });
        }),

  // ---------------------- GOALS ----------------------
// ---------------------- GOALS ----------------------

loadGoals: (goals) =>
  set((state) => {
    state.goals = goals;
  }),
    
  addGoal: (goal) =>
      set((state) => {
        const next: Goal = {
          ...goal,
          sort_order: state.goals.length,
        };
    
        state.goals.push(next);
    
        // ✅ Backup to localStorage immediately
        backupToLocalStorage({ goals: state.goals });
    
        enqueue({
          type: "insert",
          table: "goals",
          data: next,
        });
      }),

  updateGoal: (id, updates) =>
    set((state) => {
      const goal = state.goals.find((g) => g.id === id);
      if (!goal) return;

      Object.assign(goal, updates, {
        updatedAt: new Date().toISOString(),
      });

      // ✅ Backup to localStorage immediately
      backupToLocalStorage({ goals: state.goals });

      enqueue({
        type: "update",
        table: "goals",
        id,
        data: updates,
      });
    }),

  deleteGoal: (id) =>
    set((state) => {
      state.goals = state.goals.filter((g) => g.id !== id);

      // ✅ Backup to localStorage immediately
      backupToLocalStorage({ goals: state.goals });

      enqueue({
        type: "delete",
        table: "goals",
        id,
      });
    }),

    reorderGoals: (orderedGoals) =>
      set((state) => {
        const next = assignGoalSortOrder(orderedGoals);
        state.goals = next;
    
        // ✅ Backup to localStorage immediately
        backupToLocalStorage({ goals: state.goals });
    
        next.forEach((g) => {
          enqueue({
            type: "update",
            table: "goals",
            id: g.id,
            data: { sort_order: g.sort_order },
          });
        });
      }),

      // ---------------------- 1:1 PEOPLE ----------------------
      addPerson: (person) =>
        set((state) => {
          const maxOrder =
            state.people.length > 0
              ? Math.max(...state.people.map((p) => p.sortOrder))
              : 0;

          person.sortOrder = maxOrder + 1;

          state.people.push(person);

          // ✅ Backup to localStorage immediately
          backupToLocalStorage({ people: state.people });

          enqueue({
            type: "insert",
            table: "oneOnOnePeople",
            data: person,
          });
        }),

      editPerson: (id, updates) =>
        set((state) => {
          const person = state.people.find((p) => p.id === id);
          if (!person) return;

          Object.assign(person, updates);

          enqueue({
            type: "update",
            table: "oneOnOnePeople",
            id,
            data: updates,
          });
        }),

      reorderPeople: (orderedIds) =>
        set((state) => {
          state.people = orderedIds.map((id, index) => {
            const p = state.people.find((x) => x.id === id)!;
            p.sortOrder = index;

            enqueue({
              type: "update",
              table: "oneOnOnePeople",
              id,
              data: { sortOrder: index },
            });

            return p;
          });
        }),

        deletePerson: (id) =>
          set((state) => {
      
        
            // Remove all 1:1 notes for this person
            if (state.oneOnOnes[id]) {
              delete state.oneOnOnes[id];
            }
        
            // Remove the person
            state.people = state.people.filter((p) => p.id !== id);
        
            // DB delete
            enqueue({
              type: "delete",
              table: "oneOnOnePeople",
              id,
            });
          }),

      getNoteCount: (id) => {
        const st = get();
        return st.oneOnOnes[id]?.length ?? 0;
      },

      // ---------------------- 1:1 NOTES ----------------------
      addOneOnOneItem: (item) =>
        set((state) => {
          const list = state.oneOnOnes[item.personId] ?? [];
          state.oneOnOnes[item.personId] = [item, ...list];

          // ✅ Backup to localStorage immediately
          backupToLocalStorage({ oneOnOnes: state.oneOnOnes });

          enqueue({
            type: "insert",
            table: "oneOnOnes",
            data: item,
          });
        }),

      updateOneOnOneItem: (id, updates) =>
        set((state) => {
          for (const list of Object.values(state.oneOnOnes)) {
            const found = list.find((i) => i.id === id);
            if (found) {
              Object.assign(found, updates);

              enqueue({
                type: "update",
                table: "oneOnOnes",
                id,
                data: updates,
              });
            }
          }
        }),

      deleteOneOnOneItem: (id) =>
        set((state) => {
          for (const [pid, list] of Object.entries(state.oneOnOnes)) {
            const next = list.filter((i) => i.id !== id);
            if (next.length !== list.length) {
              state.oneOnOnes[pid] = next;
            }
          }

          enqueue({
            type: "delete",
            table: "oneOnOnes",
            id,
          });
        }),

      // ---------------------- HEALTH ----------------------
      addBloodwork: (record) =>
        set((state) => {
          state.healthData.bloodWorkRecords = [
            record,
            ...(state.healthData.bloodWorkRecords || []),
          ];

          enqueue({
            type: "insert",
            table: "healthBloodwork",
            data: {
              id: record.id,
              date: record.date,
              labName: record.labName || null,
              sourceType: record.sourceType,
              sourceFileName: record.sourceFileName || null,
              labValues: JSON.stringify(record.labValues),
              aiAnalysis: record.aiAnalysis || null,
              aiFlags: record.aiFlags ? JSON.stringify(record.aiFlags) : null,
              notes: record.notes || null,
              createdAt: record.createdAt,
            },
          });
        }),

      updateBloodwork: (id, updates) =>
        set((state) => {
          const record = state.healthData.bloodWorkRecords?.find((r) => r.id === id);
          if (!record) return;

          Object.assign(record, updates);

          enqueue({
            type: "update",
            table: "healthBloodwork",
            id,
            data: {
              ...updates,
              labValues: updates.labValues ? JSON.stringify(updates.labValues) : undefined,
              aiFlags: updates.aiFlags ? JSON.stringify(updates.aiFlags) : undefined,
            },
          });
        }),

      deleteBloodwork: (id) =>
        set((state) => {
          state.healthData.bloodWorkRecords = state.healthData.bloodWorkRecords?.filter(
            (r) => r.id !== id
          ) || [];

          enqueue({
            type: "delete",
            table: "healthBloodwork",
            id,
          });
        }),

      addWorkout: (record) =>
        set((state) => {
          state.healthData.workoutRecords = [
            record,
            ...(state.healthData.workoutRecords || []),
          ];

          enqueue({
            type: "insert",
            table: "healthWorkouts",
            data: {
              id: record.id,
              date: record.date,
              type: record.type,
              distance: record.distance || null,
              duration: record.duration || null,
              pace: record.pace || null,
              calories: record.calories || null,
              sourceType: record.sourceType,
              sourceFileName: record.sourceFileName || null,
              notes: record.notes || null,
              createdAt: record.createdAt,
            },
          });
        }),

      updateWorkout: (id, updates) =>
        set((state) => {
          const record = state.healthData.workoutRecords?.find((r) => r.id === id);
          if (!record) return;

          Object.assign(record, updates);

          enqueue({
            type: "update",
            table: "healthWorkouts",
            id,
            data: updates,
          });
        }),

      deleteWorkout: (id) =>
        set((state) => {
          state.healthData.workoutRecords = state.healthData.workoutRecords?.filter(
            (r) => r.id !== id
          ) || [];

          enqueue({
            type: "delete",
            table: "healthWorkouts",
            id,
          });
        }),

      updateHealthProfile: (profile) =>
        set((state) => {
          state.healthData.personalProfile = profile;

          const profileId = "singleton";
          enqueue({
            type: "upsert",
            table: "healthProfile",
            id: profileId,
            data: {
              id: profileId,
              dateOfBirth: profile.dateOfBirth || null,
              sex: profile.sex || null,
              weight: profile.weight || null,
              height: profile.height || null,
              updatedAt: new Date().toISOString(),
            },
          });
        }),

      // ---------------------- PRODUCT KNOWLEDGE ----------------------
      addKnowledgeItem: (item) =>
        set((state) => {
          state.productKnowledge = [item, ...state.productKnowledge];

          enqueue({
            type: "insert",
            table: "productKnowledge",
            data: {
              id: item.id,
              title: item.title,
              type: item.type,
              content: item.content || null,
              filePath: item.filePath || null,
              fileData: null,
              fileName: item.fileName || null,
              fileType: item.fileType || null,
              fileSize: item.fileSize || null,
              tags: item.tags ? JSON.stringify(item.tags) : null,
              collection: item.collection || null,
              status: item.status ?? 'active',
              lastVerified: item.lastVerified ?? null,
              version: item.version ?? 1,
              createdAt: item.createdAt,
              updatedAt: item.updatedAt,
            },
          });
        }),

      updateKnowledgeItem: (id, updates) =>
        set((state) => {
          const item = state.productKnowledge.find((i) => i.id === id);
          if (!item) return;

          Object.assign(item, updates);
          item.updatedAt = new Date().toISOString();
          item.version = (item.version ?? 1) + 1;

          enqueue({
            type: "update",
            table: "productKnowledge",
            id,
            data: {
              ...updates,
              tags: updates.tags ? JSON.stringify(updates.tags) : undefined,
              version: item.version,
              updatedAt: item.updatedAt,
            },
          });
        }),

      deleteKnowledgeItem: (id) =>
        set((state) => {
          console.log('[State] deleteKnowledgeItem called with id:', id);
          console.log('[State] Current productKnowledge count:', state.productKnowledge.length);
          
          const before = state.productKnowledge.length;
          state.productKnowledge = state.productKnowledge.filter((i) => i.id !== id);
          const after = state.productKnowledge.length;
          
          console.log('[State] After filter - before:', before, 'after:', after);
          console.log('[State] Item deleted:', before !== after);

          enqueue({
            type: "delete",
            table: "productKnowledge",
            id,
          });
          
          console.log('[State] Delete operation enqueued for sync');
        }),

      // ---------------------- KNOWLEDGE COMMANDS ----------------------
      addKnowledgeCommand: (cmd) =>
        set((state) => {
          state.knowledgeCommands = [cmd, ...state.knowledgeCommands];
          backupToLocalStorage({ knowledgeCommands: state.knowledgeCommands });
          enqueue({
            type: "insert",
            table: "knowledgeCommands",
            data: {
              id: cmd.id,
              name: cmd.name,
              description: cmd.description,
              prompt: cmd.prompt,
              linkedDocumentIds: JSON.stringify(cmd.linkedDocumentIds),
              commandType: cmd.commandType ?? null,
              status: cmd.status ?? 'active',
              lastVerified: cmd.lastVerified ?? null,
              version: cmd.version ?? 1,
              createdAt: cmd.createdAt,
              updatedAt: cmd.updatedAt,
            },
          });
        }),

      updateKnowledgeCommand: (id, updates) =>
        set((state) => {
          const cmd = state.knowledgeCommands.find((c) => c.id === id);
          if (!cmd) return;
          Object.assign(cmd, updates);
          cmd.updatedAt = new Date().toISOString();
          cmd.version = (cmd.version ?? 1) + 1;
          backupToLocalStorage({ knowledgeCommands: state.knowledgeCommands });
          enqueue({
            type: "update",
            table: "knowledgeCommands",
            id,
            data: {
              ...updates,
              linkedDocumentIds: updates.linkedDocumentIds ? JSON.stringify(updates.linkedDocumentIds) : undefined,
              commandType: updates.commandType !== undefined ? updates.commandType : undefined,
              version: cmd.version,
              updatedAt: cmd.updatedAt,
            },
          });
        }),

      deleteKnowledgeCommand: (id) =>
        set((state) => {
          state.knowledgeCommands = state.knowledgeCommands.filter((c) => c.id !== id);
          backupToLocalStorage({ knowledgeCommands: state.knowledgeCommands });
          enqueue({ type: "delete", table: "knowledgeCommands", id });
        }),

      // ---------------------- USER COLLECTIONS ----------------------
      addUserCollection: (col) =>
        set((state) => {
          state.userCollections = [...state.userCollections, col];
          saveUserCollections(state.userCollections);
        }),

      updateUserCollection: (id, updates) =>
        set((state) => {
          const idx = state.userCollections.findIndex((c) => c.id === id);
          if (idx !== -1) state.userCollections[idx] = { ...state.userCollections[idx], ...updates };
          saveUserCollections(state.userCollections);
        }),

      deleteUserCollection: (id) =>
        set((state) => {
          state.userCollections = state.userCollections.filter((c) => c.id !== id);
          // Clear collection from any items that had it
          state.productKnowledge = state.productKnowledge.map((item) =>
            item.collection === id ? { ...item, collection: undefined } : item
          );
          saveUserCollections(state.userCollections);
          backupToLocalStorage({ productKnowledge: state.productKnowledge });
        }),

      // ---------------------- PINNED KNOWLEDGE ----------------------
      pinKnowledgeItem: (id) =>
        set((state) => {
          if (!state.pinnedKnowledgeIds.includes(id)) {
            state.pinnedKnowledgeIds = [...state.pinnedKnowledgeIds, id];
            savePinnedKnowledge(state.pinnedKnowledgeIds);
          }
        }),

      unpinKnowledgeItem: (id) =>
        set((state) => {
          state.pinnedKnowledgeIds = state.pinnedKnowledgeIds.filter((x) => x !== id);
          savePinnedKnowledge(state.pinnedKnowledgeIds);
        }),

      // ---------------------- TRANSCRIPTS ----------------------
      addTranscript: (record) =>
        set((state) => {
          state.transcripts = [record, ...state.transcripts];

          enqueue({
            type: "insert",
            table: "transcripts",
            data: {
              id: record.id,
              title: record.title,
              date: record.date,
              rawTranscript: record.rawTranscript,
              utterances: JSON.stringify(record.utterances),
              speakerNames: record.speakerNames ? JSON.stringify(record.speakerNames) : null,
              status: record.status,
              createdAt: record.createdAt,
            },
          });
        }),

      updateTranscript: (id, updates) =>
        set((state) => {
          const record = state.transcripts.find((r) => r.id === id);
          if (!record) return;

          Object.assign(record, updates);

          enqueue({
            type: "update",
            table: "transcripts",
            id,
            data: {
              ...updates,
              utterances: updates.utterances ? JSON.stringify(updates.utterances) : undefined,
              speakerNames: updates.speakerNames !== undefined ? JSON.stringify(updates.speakerNames) : undefined,
            },
          });
        }),

      deleteTranscript: (id) =>
        set((state) => {
          state.transcripts = state.transcripts.filter((r) => r.id !== id);

          enqueue({
            type: "delete",
            table: "transcripts",
            id,
          });
        }),

      // ---------------------- SAVED ARTIFACTS ----------------------
      addSavedArtifact: (artifact) =>
        set((state) => {
          state.savedArtifacts = [artifact, ...state.savedArtifacts];
          enqueue({
            type: "insert",
            table: "savedArtifacts",
            data: {
              id: artifact.id,
              url: artifact.url ?? null,
              title: artifact.title,
              description: artifact.description,
              tags: JSON.stringify(artifact.tags),
              type: artifact.type ?? null,
              domain: artifact.domain ?? 'work',
              topic: artifact.topic ?? null,
              summary: artifact.summary ?? null,
              filePath: artifact.filePath ?? null,
              // The default on FIRST save: work content goes to disk and only
              // its path to Turso. This is the automatic path, where nobody is
              // weighing whether the artifact holds IP, so it takes the safe
              // option. Matthew can override it afterwards per artifact with
              // the storage switch. Keep this gate — relaxing it would put
              // work content in the database without anyone choosing it.
              ...(domainKeepsContentInDb(artifact.domain)
                ? {
                    htmlContent: artifact.htmlContent ?? null,
                    textContent: artifact.textContent ?? null,
                  }
                : {}),
              fileName: artifact.fileName ?? null,
              meta: artifact.meta ? JSON.stringify(artifact.meta) : null,
              status: artifact.status ?? 'active',
              lastVerified: artifact.lastVerified ?? null,
              version: artifact.version ?? 1,
              updatedAt: artifact.updatedAt ?? null,
              createdAt: artifact.createdAt,
            },
          });
        }),

      updateSavedArtifact: (id, updates) =>
        set((state) => {
          const artifact = state.savedArtifacts.find((a) => a.id === id);
          if (!artifact) return;
          Object.assign(artifact, updates);
          artifact.version = (artifact.version ?? 1) + 1;
          // Every edit stamps updatedAt, because the library's date column
          // reads it: an artifact that was reworked today must not still show
          // the day it was first pushed. Opening one does NOT come through
          // here — touchArtifactViewed writes lastViewedAt alone — so reading
          // an artifact never makes it look freshly edited.
          if (updates.updatedAt === undefined) {
            artifact.updatedAt = new Date().toISOString();
          }
          // Content moves in and out of the database only when something asks
          // it to, and `updates` is that ask: the storage switch is the one
          // caller that sets htmlContent/textContent, and it confirms with
          // Matthew first on a work artifact. This used to force null for work
          // on EVERY update, which was right while the domain was a hard ban —
          // but it would now silently undo the switch a second after it ran.
          // The automatic paths stay gated: see the insert above, which still
          // refuses to put work content in without anyone choosing it.
          enqueue({
            type: "update",
            table: "savedArtifacts",
            id,
            data: {
              ...updates,
              tags: updates.tags !== undefined ? JSON.stringify(updates.tags) : undefined,
              meta: updates.meta !== undefined ? (updates.meta ? JSON.stringify(updates.meta) : null) : undefined,
              version: artifact.version,
              updatedAt: artifact.updatedAt,
            },
          });
        }),

      touchArtifactViewed: (id) =>
        set((state) => {
          const artifact = state.savedArtifacts.find((a) => a.id === id);
          if (!artifact) return;
          const now = new Date().toISOString();
          artifact.lastViewedAt = now;
          enqueue({ type: "update", table: "savedArtifacts", id, data: { lastViewedAt: now } });
        }),

      // Starring is not an edit. Like touchArtifactViewed above, it writes its
      // one column and nothing else: no version bump, no updatedAt stamp, so
      // starring an artifact never makes it look freshly reworked in the
      // library's date column.
      toggleArtifactStar: (id) =>
        set((state) => {
          const artifact = state.savedArtifacts.find((a) => a.id === id);
          if (!artifact) return;
          const starredAt = artifact.starredAt ? null : new Date().toISOString();
          artifact.starredAt = starredAt;
          enqueue({ type: "update", table: "savedArtifacts", id, data: { starredAt } });
        }),

      deleteSavedArtifact: (id) =>
        set((state) => {
          state.savedArtifacts = state.savedArtifacts.filter((a) => a.id !== id);
          enqueue({ type: "delete", table: "savedArtifacts", id });
        }),

      // ---------------------- STAKEHOLDER PROFILES ----------------------
      addStakeholderProfile: (profile) =>
        set((state) => {
          state.stakeholderProfiles = [profile, ...state.stakeholderProfiles];
          enqueue({
            type: "insert",
            table: "stakeholderProfiles",
            data: {
              id: profile.id,
              name: profile.name,
              role: profile.role,
              company: profile.company ?? null,
              avatarColor: profile.avatarColor,
              influence: profile.influence,
              priorities: JSON.stringify(profile.priorities),
              concerns: JSON.stringify(profile.concerns),
              whatLands: JSON.stringify(profile.whatLands),
              whatBackfires: JSON.stringify(profile.whatBackfires),
              knownUnknowns: JSON.stringify(profile.knownUnknowns),
              notes: profile.notes,
              createdAt: profile.createdAt,
              updatedAt: profile.updatedAt,
            },
          });
        }),

      updateStakeholderProfile: (id, updates) =>
        set((state) => {
          const profile = state.stakeholderProfiles.find((p) => p.id === id);
          if (!profile) return;
          Object.assign(profile, updates);
          profile.updatedAt = new Date().toISOString();
          enqueue({
            type: "update",
            table: "stakeholderProfiles",
            id,
            data: {
              ...updates,
              priorities: updates.priorities !== undefined ? JSON.stringify(updates.priorities) : undefined,
              concerns: updates.concerns !== undefined ? JSON.stringify(updates.concerns) : undefined,
              whatLands: updates.whatLands !== undefined ? JSON.stringify(updates.whatLands) : undefined,
              whatBackfires: updates.whatBackfires !== undefined ? JSON.stringify(updates.whatBackfires) : undefined,
              knownUnknowns: updates.knownUnknowns !== undefined ? JSON.stringify(updates.knownUnknowns) : undefined,
              updatedAt: profile.updatedAt,
            },
          });
        }),

      deleteStakeholderProfile: (id) =>
        set((state) => {
          state.stakeholderProfiles = state.stakeholderProfiles.filter((p) => p.id !== id);
          enqueue({ type: "delete", table: "stakeholderProfiles", id });
        }),

      // ---------------------- TALK TRACKS ----------------------
      addTalkTrack: (track) =>
        set((state) => {
          state.talkTracks = [track, ...state.talkTracks];
          enqueue({
            type: "insert",
            table: "talkTracks",
            // Legacy columns (audience/goal/keyMessages/slides/
            // linkedStakeholderIds) are deliberately omitted — they are NOT NULL
            // with defaults, so Turso fills them. See types.ts.
            data: {
              id: track.id,
              title: track.title,
              beats: JSON.stringify(track.beats),
              links: JSON.stringify(track.links),
              createdAt: track.createdAt,
              updatedAt: track.updatedAt,
            },
          });
        }),

      updateTalkTrack: (id, updates) =>
        set((state) => {
          const track = state.talkTracks.find((t) => t.id === id);
          if (!track) return;
          Object.assign(track, updates);
          track.updatedAt = new Date().toISOString();
          enqueue({
            type: "update",
            table: "talkTracks",
            id,
            data: {
              ...updates,
              beats: updates.beats !== undefined ? JSON.stringify(updates.beats) : undefined,
              links: updates.links !== undefined ? JSON.stringify(updates.links) : undefined,
              updatedAt: track.updatedAt,
            },
          });
        }),

      deleteTalkTrack: (id) =>
        set((state) => {
          state.talkTracks = state.talkTracks.filter((t) => t.id !== id);
          enqueue({ type: "delete", table: "talkTracks", id });
        }),

      // ---------------------- SIGNALS ----------------------
      addSignal: (signal) =>
        set((state) => {
          // Skip if already exists (deduplicate by channelId+messageTs)
          const exists = state.signals.some(
            (s) => s.channelId === signal.channelId && s.messageTs === signal.messageTs
          );
          if (exists) return;
          state.signals = [signal, ...state.signals];
          // Only status metadata goes to Turso (no text, authorName, aiDraft)
          enqueue({
            type: "insert",
            table: "signals",
            data: {
              id: signal.id,
              source: signal.source,
              channelId: signal.channelId,
              channelName: signal.channelName,
              messageTs: signal.messageTs,
              status: signal.status,
              createdAt: signal.createdAt,
              updatedAt: signal.updatedAt ?? null,
            },
          });
        }),

      updateSignal: (id, updates) =>
        set((state) => {
          const signal = state.signals.find((s) => s.id === id);
          if (!signal) return;
          Object.assign(signal, updates);
          signal.updatedAt = new Date().toISOString();
          // Only sync status and updatedAt to Turso
          enqueue({
            type: "update",
            table: "signals",
            id,
            data: { status: signal.status, updatedAt: signal.updatedAt },
          });
        }),

      deleteSignal: (id) =>
        set((state) => {
          state.signals = state.signals.filter((s) => s.id !== id);
          enqueue({ type: "delete", table: "signals", id });
        }),

      setSlackChannelConfigs: (configs) =>
        set((state) => {
          state.slackChannelConfigs = configs;
          try {
            localStorage.setItem('theball-slack-channel-configs', JSON.stringify(configs));
          } catch {}
        }),
    }))
  );

  function assignGoalSortOrder(goals: Goal[]): Goal[] {
    // DO NOT sort here. Trust the array order coming from DnD.
    return goals.map((g, i) => ({
      ...g,
      sort_order: i,
    }));
  }

  // -----------------------------------------------------
  // INITIALIZATION — Load from Turso
  // -----------------------------------------------------
  // Global init flag to prevent duplicate initialization
  // -----------------------------------------------------
  let isInitializing = false;

  export async function initializeAppState() {
    console.log('[Init] Starting app state initialization...');
    const startTime = performance.now();
    
    const store = useAppStore.getState();
    if (store.hydrated || isInitializing) {
      console.log('[Init] Already hydrated or initializing, skipping');
      return;
    }
  
    isInitializing = true; // 🔒 LOCK hydration to prevent duplicate calls
    
    // ==================== STEP 1: Load from localStorage (instant, works offline) ====================
    console.log('[Init] Loading from localStorage...');
    const offlineData = loadFromLocalStorage();
    
    if (offlineData) {
      console.log('[Init] Found offline data, hydrating from localStorage');
      console.log(`[Init] Loaded: ${offlineData.tasks.length} tasks, ${offlineData.people.length} people, ${offlineData.goals.length} goals`);
      
      useAppStore.setState((state) => {
        state.tasks = offlineData.tasks;
        state.people = offlineData.people;
        state.oneOnOnes = offlineData.oneOnOnes;
        state.goals = offlineData.goals;
        state.healthData = offlineData.healthData;
        state.productKnowledge = offlineData.productKnowledge;
        state.knowledgeCommands = offlineData.knowledgeCommands ?? [];
        state.transcripts = offlineData.transcripts;
        state.savedArtifacts = (offlineData as any).savedArtifacts ?? [];
        state.stakeholderProfiles = (offlineData as any).stakeholderProfiles ?? [];
        state.talkTracks = (offlineData as any).talkTracks ?? [];
        state.hydrated = true;
      });
      
      console.log(`[Init] Hydrated from localStorage in ${Math.round(performance.now() - startTime)}ms`);
    } else {
      console.log('[Init] No offline data found');
      useAppStore.getState().setHydrated();
    }
    
    // ==================== STEP 2: Sync with Turso (background, may fail offline) ====================
    console.log('[Init] Attempting to sync with Turso...');
    
    try {
      // Run migration from localStorage → Turso (once)
      const migrationStart = performance.now();
      const { migrateLocalStorageToTurso } = await import("@/db/migrate-localStorage");
      await migrateLocalStorageToTurso();
      console.log(`[Init] Migration check took ${Math.round(performance.now() - migrationStart)}ms`);

      // Add filePath column if it doesn't exist yet (idempotent — libSQL ignores duplicate ALTER TABLE)
      try {
        await client.execute("ALTER TABLE product_knowledge ADD COLUMN filePath TEXT");
      } catch (_) { /* column already exists */ }

      // Add editableContent column if it doesn't exist yet (added in v0.1.28)
      try {
        await client.execute("ALTER TABLE product_knowledge ADD COLUMN editableContent TEXT");
      } catch (_) { /* column already exists */ }

      // Add collection column if it doesn't exist yet
      try {
        await client.execute("ALTER TABLE product_knowledge ADD COLUMN collection TEXT");
      } catch (_) { /* column already exists */ }

      // Create knowledge_commands table if it doesn't exist yet (new in v0.1.23)
      try {
        await client.execute(`CREATE TABLE IF NOT EXISTS knowledge_commands (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          prompt TEXT NOT NULL,
          linkedDocumentIds TEXT NOT NULL DEFAULT '[]',
          commandType TEXT,
          createdAt TEXT NOT NULL,
          updatedAt TEXT NOT NULL
        )`);
      } catch (_) { /* table already exists */ }
      // Add commandType column to existing tables if missing
      try { await client.execute(`ALTER TABLE knowledge_commands ADD COLUMN commandType TEXT`); } catch (_) {}

      // Create saved_artifacts table if it doesn't exist yet
      try {
        await client.execute(`CREATE TABLE IF NOT EXISTS saved_artifacts (
          id TEXT PRIMARY KEY,
          url TEXT,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          tags TEXT NOT NULL DEFAULT '[]',
          createdAt TEXT NOT NULL
        )`);
      } catch (_) { /* table already exists */ }
      // Add new artifact columns if missing (added in v0.1.59)
      try { await client.execute("ALTER TABLE saved_artifacts ADD COLUMN html_content TEXT"); } catch (_) {}
      try { await client.execute("ALTER TABLE saved_artifacts ADD COLUMN text_content TEXT"); } catch (_) {}
      try { await client.execute("ALTER TABLE saved_artifacts ADD COLUMN file_path TEXT"); } catch (_) {}
      try { await client.execute("ALTER TABLE saved_artifacts ADD COLUMN file_name TEXT"); } catch (_) {}
      try { await client.execute("ALTER TABLE saved_artifacts ADD COLUMN updatedAt TEXT"); } catch (_) {}
      try { await client.execute("ALTER TABLE saved_artifacts ADD COLUMN lastViewedAt TEXT"); } catch (_) {}
      // Promoted from meta JSON to real columns so the library can group/filter without parsing (v0.1.80)
      try { await client.execute("ALTER TABLE saved_artifacts ADD COLUMN type TEXT"); } catch (_) {}
      try { await client.execute("ALTER TABLE saved_artifacts ADD COLUMN domain TEXT DEFAULT 'work'"); } catch (_) {}
      try { await client.execute("ALTER TABLE tasks ADD COLUMN band TEXT"); } catch (_) {}
      try { await client.execute("ALTER TABLE tasks ADD COLUMN sortOrder INTEGER"); } catch (_) {}
      try { await client.execute("ALTER TABLE saved_artifacts ADD COLUMN summary TEXT"); } catch (_) {}
      // Topic is the library's shelf — what the artifact is about (v0.1.38)
      try { await client.execute("ALTER TABLE saved_artifacts ADD COLUMN topic TEXT"); } catch (_) {}
      // Make url nullable for existing rows (already nullable in SQLite — no migration needed)

      // Add urls and attachments columns to tasks if they don't exist (added in v0.1.44)
      try {
        await client.execute("ALTER TABLE tasks ADD COLUMN urls TEXT");
      } catch (_) { /* column already exists */ }
      try {
        await client.execute("ALTER TABLE tasks ADD COLUMN attachments TEXT");
      } catch (_) { /* column already exists */ }

      // Create stakeholder_profiles table if it doesn't exist yet
      try {
        await client.execute(`CREATE TABLE IF NOT EXISTS stakeholder_profiles (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT '',
          company TEXT,
          avatarColor TEXT NOT NULL DEFAULT 'bg-blue-500',
          influence TEXT NOT NULL DEFAULT 'unknown',
          priorities TEXT NOT NULL DEFAULT '[]',
          concerns TEXT NOT NULL DEFAULT '[]',
          whatLands TEXT NOT NULL DEFAULT '[]',
          whatBackfires TEXT NOT NULL DEFAULT '[]',
          knownUnknowns TEXT NOT NULL DEFAULT '[]',
          notes TEXT NOT NULL DEFAULT '',
          createdAt TEXT NOT NULL,
          updatedAt TEXT NOT NULL
        )`);
      } catch (_) { /* table already exists */ }

      // Create talk_tracks table if it doesn't exist yet
      try {
        await client.execute(`CREATE TABLE IF NOT EXISTS talk_tracks (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          audience TEXT NOT NULL DEFAULT '',
          goal TEXT NOT NULL DEFAULT '',
          keyMessages TEXT NOT NULL DEFAULT '[]',
          slides TEXT NOT NULL DEFAULT '[]',
          linkedStakeholderIds TEXT NOT NULL DEFAULT '[]',
          createdAt TEXT NOT NULL,
          updatedAt TEXT NOT NULL
        )`);
      } catch (_) { /* table already exists */ }

      // Create signals table if it doesn't exist yet
      try {
        await client.execute(`CREATE TABLE IF NOT EXISTS signals (
          id TEXT PRIMARY KEY,
          source TEXT NOT NULL DEFAULT 'slack',
          channel_id TEXT NOT NULL,
          channel_name TEXT NOT NULL DEFAULT '',
          message_ts TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'new',
          createdAt TEXT NOT NULL,
          updatedAt TEXT
        )`);
      } catch (_) { /* table already exists */ }

      const queryStart = performance.now();
      const [
        taskRows,
        oneOnOneRows,
        peopleRows,
        goalRows,
        bloodworkRows,
        workoutRows,
        profileRows,
        knowledgeRows,
        commandRows,
        transcriptRows,
        artifactRows,
        stakeholderRows,
        talkTrackRows,
        signalRows,
      ] = await Promise.all([
        db.select().from(tasksTable),
        db.select().from(oneOnOneTable),
        db.select().from(oneOnOnePeopleTable),
        db.select().from(goalsTable),
        db.select().from(healthBloodworkTable),
        db.select().from(healthWorkoutsTable),
        db.select().from(healthProfileTable),
        db.select().from(productKnowledgeTable),
        db.select().from(knowledgeCommandsTable),
        db.select().from(transcriptsTable),
        db.select().from(savedArtifactsTable),
        db.select().from(stakeholderProfilesTable),
        db.select().from(talkTracksTable),
        db.select().from(signalsTable),
      ]);
      
      console.log(`[Init] Turso queries took ${Math.round(performance.now() - queryStart)}ms`);
      console.log(`[Init] Turso data: ${taskRows.length} tasks, ${peopleRows.length} people, ${goalRows.length} goals`);

      // Group 1:1 notes by person
      const grouped: Record<string, OneOnOneItem[]> = {};
      for (const row of oneOnOneRows) {
        const item = row as unknown as OneOnOneItem;
        (grouped[item.personId] ??= []).push(item);
      }

      // Build health data
      const healthData: HealthData = {
        bloodWorkRecords: bloodworkRows.map((r: any) => ({
          id: r.id,
          date: r.date,
          labName: r.labName || undefined,
          sourceType: r.sourceType as "pdf" | "image" | "manual",
          sourceFileName: r.sourceFileName || undefined,
          labValues: JSON.parse(r.labValues),
          aiAnalysis: r.aiAnalysis || undefined,
          aiFlags: r.aiFlags ? JSON.parse(r.aiFlags) : undefined,
          notes: r.notes || undefined,
          createdAt: r.createdAt,
        })),
        workoutRecords: workoutRows.map((r: any) => ({
          id: r.id,
          date: r.date,
          type: r.type as "run" | "treadmill" | "bike" | "walk" | "other",
          distance: r.distance || undefined,
          duration: r.duration || undefined,
          pace: r.pace || undefined,
          calories: r.calories || undefined,
          sourceType: r.sourceType as "image" | "manual",
          sourceFileName: r.sourceFileName || undefined,
          notes: r.notes || undefined,
          createdAt: r.createdAt,
        })),
        personalProfile: profileRows.length > 0 ? {
          dateOfBirth: profileRows[0].dateOfBirth || undefined,
          sex: profileRows[0].sex as "male" | "female" | "other" | undefined,
          weight: profileRows[0].weight || undefined,
          height: profileRows[0].height || undefined,
        } : undefined,
      };

      // Build product knowledge items
      const productKnowledge: ProductKnowledgeItem[] = knowledgeRows.map((r: any) => ({
        id: r.id,
        title: r.title,
        type: r.type as 'note' | 'document',
        content: r.content || undefined,
        editableContent: r.editableContent || undefined,
        filePath: r.filePath || undefined,
        fileData: r.fileData || undefined,
        fileName: r.fileName || undefined,
        fileType: r.fileType || undefined,
        fileSize: r.fileSize || undefined,
        tags: r.tags ? JSON.parse(r.tags) : undefined,
        collection: r.collection || undefined,
        status: (r.status as ProductKnowledgeItem['status']) ?? 'active',
        lastVerified: r.lastVerified || undefined,
        version: r.version ?? 1,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));

      // Build knowledge commands
      const knowledgeCommandRecords: KnowledgeCommand[] = commandRows.map((r: any) => ({
        id: r.id,
        name: r.name,
        description: r.description || '',
        prompt: r.prompt,
        linkedDocumentIds: r.linkedDocumentIds ? JSON.parse(r.linkedDocumentIds) : [],
        commandType: r.commandType ?? undefined,
        status: (r.status as KnowledgeCommand['status']) ?? 'active',
        lastVerified: r.lastVerified || undefined,
        version: r.version ?? 1,
        runCount: r.runCount ?? 0,
        lastUsedAt: r.lastUsedAt || undefined,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));

      // Build transcripts
      const transcriptRecords: TranscriptRecord[] = transcriptRows.map((r: any) => ({
        id: r.id,
        title: r.title,
        date: r.date,
        rawTranscript: r.rawTranscript || '',
        utterances: r.utterances ? JSON.parse(r.utterances) : [],
        speakerNames: r.speakerNames ? JSON.parse(r.speakerNames) : undefined,
        status: r.status as TranscriptRecord['status'],
        createdAt: r.createdAt,
      }));

      // Build saved artifacts
      const savedArtifactRecords: SavedArtifact[] = artifactRows.map(mapArtifactRow);

      // Data-loss guard: if Turso returns 0 docs but localStorage had some,
      // trust localStorage and re-enqueue inserts so Turso gets populated.
      let finalProductKnowledge = productKnowledge;
      if (productKnowledge.length === 0 && (offlineData?.productKnowledge?.length ?? 0) > 0) {
        console.warn(`[Init] ⚠️ Turso returned 0 productKnowledge but localStorage had ${offlineData!.productKnowledge.length} — restoring from cache`);
        finalProductKnowledge = offlineData!.productKnowledge;
        for (const item of offlineData!.productKnowledge) {
          enqueue({
            type: 'insert',
            table: 'productKnowledge',
            data: {
              id: item.id,
              title: item.title,
              type: item.type,
              content: item.content || null,
              editableContent: item.editableContent || null,
              filePath: item.filePath || null,
              fileData: null,
              fileName: item.fileName || null,
              fileType: item.fileType || null,
              fileSize: item.fileSize || null,
              tags: item.tags ? JSON.stringify(item.tags) : null,
              collection: item.collection || null,
              createdAt: item.createdAt,
              updatedAt: item.updatedAt,
            },
          });
        }
      }

      // Data-loss guard for savedArtifacts (0a): reconcile by id — restore any artifact
      // present in localStorage but absent from Turso. Does NOT restore deleted artifacts
      // because we only add items that are missing from Turso; a Turso delete produces no
      // local copy, so it stays gone. Count-based guards are intentionally avoided here:
      // MCP writes go straight to Turso and would cause false restores with a count check.
      let finalSavedArtifacts = savedArtifactRecords;
      const cachedArtifacts: SavedArtifact[] = (offlineData as any)?.savedArtifacts ?? [];
      if (cachedArtifacts.length > 0) {
        const tursoIds = new Set(savedArtifactRecords.map((a) => a.id));
        const missing = cachedArtifacts.filter((a) => !tursoIds.has(a.id));
        if (missing.length > 0) {
          console.warn(`[Init] ⚠️ ${missing.length} artifact(s) in localStorage missing from Turso — re-enqueuing inserts`);
          finalSavedArtifacts = [...savedArtifactRecords, ...missing];
          for (const artifact of missing) {
            enqueue({
              type: 'insert',
              table: 'savedArtifacts',
              data: {
                id: artifact.id,
                url: artifact.url ?? null,
                title: artifact.title,
                description: artifact.description,
                tags: JSON.stringify(artifact.tags),
                fileName: artifact.fileName ?? null,
                meta: artifact.meta ? JSON.stringify(artifact.meta) : null,
                updatedAt: artifact.updatedAt ?? null,
                createdAt: artifact.createdAt,
              },
            });
          }
        }
      }

      // Data-loss guard for tasks (0d): reconcile by id — restore any task
      // present in localStorage but absent from Turso (e.g. created while offline
      // before the sync queue had a chance to flush on this restart).
      const tursoTaskIds = new Set(taskRows.map((r: any) => r.id));
      const cachedTasks: Task[] = offlineData?.tasks ?? [];
      const missingTasks = cachedTasks.filter((t) => !tursoTaskIds.has(t.id));
      let finalTasks: Task[] = taskRows.map((r: any) => ({
        ...r,
        urls: r.urls ? JSON.parse(r.urls) : [],
        attachments: r.attachments ? JSON.parse(r.attachments) : [],
      })) as Task[];
      if (missingTasks.length > 0) {
        console.warn(`[Init] ⚠️ ${missingTasks.length} task(s) in localStorage missing from Turso — re-enqueuing inserts`);
        finalTasks = [...finalTasks, ...missingTasks];
        for (const task of missingTasks) {
          enqueue({ type: 'insert', table: 'tasks', data: serializeTaskForTurso(task) });
        }
      }

      useAppStore.setState((s) => {
        s.tasks = finalTasks;
        s.goals = (goalRows as Goal[]).sort(
          (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)
        );
        s.people = (peopleRows as OneOnOnePerson[]).sort(
          (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
        );
        s.oneOnOnes = grouped;
        s.healthData = healthData;
        s.productKnowledge = finalProductKnowledge;
        s.knowledgeCommands = knowledgeCommandRecords;
        s.transcripts = transcriptRecords;
        s.savedArtifacts = finalSavedArtifacts;
        s.stakeholderProfiles = stakeholderRows.map((r: any) => ({
          id: r.id,
          name: r.name,
          role: r.role,
          company: r.company ?? undefined,
          avatarColor: r.avatarColor,
          influence: r.influence as StakeholderProfile['influence'],
          priorities: JSON.parse(r.priorities || '[]'),
          concerns: JSON.parse(r.concerns || '[]'),
          whatLands: JSON.parse(r.whatLands || '[]'),
          whatBackfires: JSON.parse(r.whatBackfires || '[]'),
          knownUnknowns: JSON.parse(r.knownUnknowns || '[]'),
          notes: r.notes,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        }));
        s.talkTracks = talkTrackRows.map((r: any) => ({
          id: r.id,
          title: r.title,
          beats: JSON.parse(r.beats || '[]'),
          links: JSON.parse(r.links || '[]'),
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        }));
        // Signals: load status metadata from Turso; merge with any in-memory local data
        // (text/authorName/aiDraft only live in memory — Turso has status only)
        const tursoSignalMap = new Map(signalRows.map((r: any) => [r.id, r]));
        const existingSignals = s.signals;
        s.signals = signalRows.map((r: any) => {
          const existing = existingSignals.find((sig: Signal) => sig.id === r.id);
          return {
            id: r.id,
            source: (r.source as Signal['source']) ?? 'slack',
            channelId: r.channel_id,
            channelName: r.channel_name ?? '',
            messageTs: r.message_ts,
            status: (r.status as Signal['status']) ?? 'new',
            // Preserve local-only fields from in-memory state
            authorId: existing?.authorId,
            authorName: existing?.authorName,
            text: existing?.text,
            permalink: existing?.permalink,
            aiDraft: existing?.aiDraft,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt ?? undefined,
          } as Signal;
        });
        // Also keep any local signals not yet synced to Turso
        for (const sig of existingSignals) {
          if (!tursoSignalMap.has(sig.id)) {
            s.signals.push(sig);
          }
        }
        s.hydrated = true;
      });
      
      // ✅ Backup fresh Turso data to localStorage
      const currentState = useAppStore.getState();
      backupToLocalStorage({
        tasks: currentState.tasks,
        people: currentState.people,
        oneOnOnes: currentState.oneOnOnes,
        goals: currentState.goals,
        healthData: currentState.healthData,
        productKnowledge: currentState.productKnowledge,
        knowledgeCommands: currentState.knowledgeCommands,
        transcripts: currentState.transcripts,
        savedArtifacts: currentState.savedArtifacts,
        stakeholderProfiles: currentState.stakeholderProfiles,
        talkTracks: currentState.talkTracks,
      } as any);
      
      const totalTime = Math.round(performance.now() - startTime);
      console.log(`[Init] ✅ App state synced with Turso in ${totalTime}ms`);
      console.log(`[Init] Final state: ${useAppStore.getState().tasks.length} tasks in memory`);
      
      // Trigger any pending sync operations
      triggerSync();
      
    } catch (err) {
      console.error("[Init] ⚠️ Failed to sync with Turso (may be offline):", err);
      console.log("[Init] Continuing with localStorage data");
      
      // If we didn't hydrate from localStorage earlier, set hydrated now
      if (!useAppStore.getState().hydrated) {
        useAppStore.setState((s) => {
          s.hydrated = true;
        });
      }
    } finally {
      isInitializing = false;
    }
    
    // ==================== STEP 3: Set up online/offline listeners ====================
    if (typeof window !== 'undefined') {
      onOnlineStatusChange((online) => {
        if (online) {
          console.log('[Init] 🌐 Network connection restored - triggering sync');
          triggerSync();
        } else {
          console.log('[Init] 📵 Network connection lost - working offline');
        }
      });

      // Safety flush: if the user closes the app before typing a task title,
      // INSERT any pending tasks as-is so they're not silently lost.
      window.addEventListener('beforeunload', () => {
        for (const id of pendingTaskInserts) {
          const task = useAppStore.getState().tasks.find(t => t.id === id);
          if (task) {
            enqueue({ type: 'insert', table: 'tasks', data: serializeTaskForTurso(task) });
          }
        }
        pendingTaskInserts.clear();
      });

      console.log(`[Init] Online/offline listener enabled (currently ${navigator.onLine ? 'online' : 'offline'})`);

      // 0c: Background refresh — re-pull tasks + MCP-written tables from Turso every 30s
      // and again whenever the window regains focus. This keeps the desktop in sync with
      // tasks added from the mobile PWA or other external sources without needing Cmd+R.
      let lastRefresh = 0;

      async function backgroundRefresh() {
        const now = Date.now();
        if (now - lastRefresh < 30_000) return;
        lastRefresh = now;
        if (!isOnline()) return;
        try {
          const [taskRows, artifacts, knowledge, commands] = await Promise.all([
            db.select().from(tasksTable),
            db.select().from(savedArtifactsTable),
            db.select().from(productKnowledgeTable),
            db.select().from(knowledgeCommandsTable),
          ]);
          useAppStore.setState((state) => {
            state.tasks = preservePending(taskRows.map((r: any) => ({
              ...r,
              urls: r.urls ? JSON.parse(r.urls) : [],
              attachments: r.attachments ? JSON.parse(r.attachments) : [],
            })) as Task[], state.tasks, 'tasks', pendingTaskInserts);
            state.savedArtifacts = preservePending(artifacts.map(mapArtifactRow), state.savedArtifacts, 'savedArtifacts');
            state.productKnowledge = preservePending(knowledge.map((r: any) => ({
              id: r.id,
              title: r.title,
              type: r.type as 'note' | 'document',
              content: r.content ?? undefined,
              editableContent: r.editableContent ?? undefined,
              collection: r.collection ?? undefined,
              filePath: r.filePath ?? undefined,
              fileData: r.fileData ?? undefined,
              fileName: r.fileName ?? undefined,
              fileType: r.fileType ?? undefined,
              fileSize: r.fileSize ?? undefined,
              tags: r.tags ? JSON.parse(r.tags) : undefined,
              createdAt: r.createdAt,
              updatedAt: r.updatedAt,
            })) as any, state.productKnowledge, 'productKnowledge');
            state.knowledgeCommands = preservePending(commands.map((r: any) => ({
              id: r.id,
              name: r.name,
              description: r.description,
              prompt: r.prompt,
              linkedDocumentIds: r.linkedDocumentIds ? JSON.parse(r.linkedDocumentIds) : [],
              commandType: r.commandType ?? undefined,
              status: (r.status as KnowledgeCommand['status']) ?? 'active',
              lastVerified: r.lastVerified || undefined,
              version: r.version ?? 1,
              runCount: r.runCount ?? 0,
              lastUsedAt: r.lastUsedAt || undefined,
              createdAt: r.createdAt,
              updatedAt: r.updatedAt,
            })) as any, state.knowledgeCommands, 'knowledgeCommands');
          });
          backupToLocalStorage(useAppStore.getState());
          console.log('[Refresh] Tasks + artifacts + knowledge synced from Turso');
        } catch (err) {
          console.warn('[Refresh] Background refresh failed (offline?):', err);
        }
      }

      window.addEventListener('focus', backgroundRefresh);
      setInterval(backgroundRefresh, 30_000);
    }
  }

  // Devtools helper
  // @ts-ignore
  (window as any).store = useAppStore;

// ==================== Manual refresh from Turso (Cmd+R) ====================
let isRefreshing = false;

export async function refreshFromTurso(): Promise<void> {
  if (isRefreshing) return;
  isRefreshing = true;
  try {
    const [
      taskRows,
      oneOnOneRows,
      peopleRows,
      goalRows,
      bloodworkRows,
      workoutRows,
      profileRows,
      knowledgeRows,
      commandRows,
      transcriptRows,
      artifactRows,
      stakeholderRows,
      talkTrackRows,
    ] = await Promise.all([
      db.select().from(tasksTable),
      db.select().from(oneOnOneTable),
      db.select().from(oneOnOnePeopleTable),
      db.select().from(goalsTable),
      db.select().from(healthBloodworkTable),
      db.select().from(healthWorkoutsTable),
      db.select().from(healthProfileTable),
      db.select().from(productKnowledgeTable),
      db.select().from(knowledgeCommandsTable),
      db.select().from(transcriptsTable),
      db.select().from(savedArtifactsTable),
      db.select().from(stakeholderProfilesTable),
      db.select().from(talkTracksTable),
    ]);

    const grouped: Record<string, OneOnOneItem[]> = {};
    for (const row of oneOnOneRows) {
      const item = row as unknown as OneOnOneItem;
      (grouped[item.personId] ??= []).push(item);
    }

    // Captured before the replace: every collection below is overwritten with
    // what Turso has, and anything still in the sync queue is not in there yet.
    const localBefore = useAppStore.getState();

    useAppStore.setState((s) => {
      s.tasks = preservePending(taskRows.map((r: any) => ({
        ...r,
        urls: r.urls ? JSON.parse(r.urls) : [],
        attachments: r.attachments ? JSON.parse(r.attachments) : [],
      })) as Task[], s.tasks, 'tasks', pendingTaskInserts);
      s.goals = preservePending(
        (goalRows as Goal[]).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)),
        s.goals, 'goals');
      s.people = (peopleRows as OneOnOnePerson[]).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      s.oneOnOnes = grouped;
      s.healthData = {
        bloodWorkRecords: bloodworkRows.map((r: any) => ({
          id: r.id, date: r.date, labName: r.labName || undefined,
          sourceType: r.sourceType as "pdf" | "image" | "manual",
          sourceFileName: r.sourceFileName || undefined,
          labValues: JSON.parse(r.labValues), aiAnalysis: r.aiAnalysis || undefined,
          aiFlags: r.aiFlags ? JSON.parse(r.aiFlags) : undefined,
          notes: r.notes || undefined, createdAt: r.createdAt,
        })),
        workoutRecords: workoutRows.map((r: any) => ({
          id: r.id, date: r.date,
          type: r.type as "run" | "treadmill" | "bike" | "walk" | "other",
          distance: r.distance || undefined, duration: r.duration || undefined,
          pace: r.pace || undefined, calories: r.calories || undefined,
          sourceType: r.sourceType as "image" | "manual",
          sourceFileName: r.sourceFileName || undefined,
          notes: r.notes || undefined, createdAt: r.createdAt,
        })),
        personalProfile: profileRows.length > 0 ? {
          dateOfBirth: profileRows[0].dateOfBirth || undefined,
          sex: profileRows[0].sex as "male" | "female" | "other" | undefined,
          weight: profileRows[0].weight || undefined,
          height: profileRows[0].height || undefined,
        } : undefined,
      };
      s.productKnowledge = knowledgeRows.map((r: any) => ({
        id: r.id, title: r.title, type: r.type as 'note' | 'document',
        content: r.content || undefined, editableContent: r.editableContent || undefined,
        filePath: r.filePath || undefined, fileData: r.fileData || undefined,
        fileName: r.fileName || undefined, fileType: r.fileType || undefined,
        fileSize: r.fileSize || undefined, tags: r.tags ? JSON.parse(r.tags) : undefined,
        collection: r.collection || undefined, createdAt: r.createdAt, updatedAt: r.updatedAt,
      }));
      s.knowledgeCommands = commandRows.map((r: any) => ({
        id: r.id, name: r.name, description: r.description || '',
        prompt: r.prompt, linkedDocumentIds: r.linkedDocumentIds ? JSON.parse(r.linkedDocumentIds) : [],
        commandType: r.commandType ?? undefined,
        status: (r.status as KnowledgeCommand['status']) ?? 'active',
        lastVerified: r.lastVerified || undefined,
        version: r.version ?? 1,
        runCount: r.runCount ?? 0,
        lastUsedAt: r.lastUsedAt || undefined,
        createdAt: r.createdAt, updatedAt: r.updatedAt,
      }));
      s.transcripts = transcriptRows.map((r: any) => ({
        id: r.id, title: r.title, date: r.date, rawTranscript: r.rawTranscript || '',
        utterances: r.utterances ? JSON.parse(r.utterances) : [],
        speakerNames: r.speakerNames ? JSON.parse(r.speakerNames) : undefined,
        status: r.status as TranscriptRecord['status'], createdAt: r.createdAt,
      }));
      s.savedArtifacts = artifactRows.map(mapArtifactRow);
      s.stakeholderProfiles = stakeholderRows.map((r: any) => ({
        id: r.id, name: r.name, role: r.role, company: r.company ?? undefined,
        avatarColor: r.avatarColor, influence: r.influence as StakeholderProfile['influence'],
        priorities: JSON.parse(r.priorities || '[]'), concerns: JSON.parse(r.concerns || '[]'),
        whatLands: JSON.parse(r.whatLands || '[]'), whatBackfires: JSON.parse(r.whatBackfires || '[]'),
        knownUnknowns: JSON.parse(r.knownUnknowns || '[]'), notes: r.notes,
        createdAt: r.createdAt, updatedAt: r.updatedAt,
      }));
      s.talkTracks = talkTrackRows.map((r: any) => ({
        id: r.id, title: r.title,
        beats: JSON.parse(r.beats || '[]'), links: JSON.parse(r.links || '[]'),
        createdAt: r.createdAt, updatedAt: r.updatedAt,
      }));

      // Give back anything whose write has not reached Turso yet. Applied after
      // the mapping above rather than wrapped around each one, so the shape of
      // those mappers stays readable.
      s.savedArtifacts = preservePending(s.savedArtifacts, localBefore.savedArtifacts, 'savedArtifacts');
      s.productKnowledge = preservePending(s.productKnowledge, localBefore.productKnowledge, 'productKnowledge');
      s.knowledgeCommands = preservePending(s.knowledgeCommands, localBefore.knowledgeCommands, 'knowledgeCommands');
      // Talk tracks are edited by typing straight into them, so a refresh that
      // landed mid-sentence would take the sentence back.
      s.talkTracks = preservePending(s.talkTracks, localBefore.talkTracks, 'talkTracks');
    });

    backupToLocalStorage(useAppStore.getState() as any);
    console.log('[Refresh] ✅ Full refresh from Turso complete');
  } finally {
    isRefreshing = false;
  }
}