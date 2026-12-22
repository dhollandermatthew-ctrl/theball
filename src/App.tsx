// FILE: src/App.tsx

import React, { useEffect, useState, useMemo } from "react";
import { Menu } from "lucide-react";

import { Board } from "./components/Board";
import { Sidebar } from "./components/Sidebar";
import { OneOnOneTaskView } from "./components/OneOnOneTaskView";
import { SearchModal } from "./components/SearchModal";
import { HealthView } from "./components/HealthView";
import { KnowledgeView } from "./components/KnowledgeView";
import TalkTracksView from "./components/TalkTracksView";
import { TranscriptsView } from "./components/TranscriptsView";
import { SignalsView } from "./components/SignalsView";
import { GoalView } from "./components/GoalView";
import { StakeholdersView } from "./components/StakeholdersView";
import { AITaskEntryModal } from "./components/AITaskEntryModal";

import { generateId, getRandomColor } from "./domain/utils";
import { ExtractedTask } from "./domain/ai/taskExtraction";
import { Task } from "@/domain/types";
import { useAppStore, initializeAppState, refreshFromTurso } from "./domain/state";

function App() {
  const {
    tasks,
    people,

    addTask,
    updateTask,
    deleteTask,
    starTask,

    goals,
    addGoal,
    updateGoal,
    deleteGoal,
    reorderGoals,

    addPerson,
    editPerson,
    reorderPeople,
    deletePerson,

    settings,
    hydrated,
    set,

    getNoteCount,
  } = useAppStore();

  // ✅ REQUIRED: hydrate from Turso on app start
  useEffect(() => {
    initializeAppState();
  }, []);

  /* -------------------------------------------------- */
  /* Derived Data                                       */
  /* -------------------------------------------------- */

  const sortedPeople = useMemo(
    () => [...people].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
    [people]
  );

  /* -------------------------------------------------- */
  /* Local UI State                                     */
  /* -------------------------------------------------- */

  const [currentView, setCurrentView] = useState<
    "calendar" | "meetings" | "health" | "product-knowledge" | "transcripts" | string
  >("calendar");

  // Handoff from Talk Tracks to the artifact reader, which lives in Library.
  // Cleared by Library once it has opened the artifact.
  const [pendingArtifactId, setPendingArtifactId] = useState<string | null>(null);
  const [openTrackId, setOpenTrackId] = useState<string | null>(null);

  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isAIEntryOpen, setIsAIEntryOpen] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [highlightTaskId, setHighlightTaskId] = useState<string | null>(null);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);

  const sidebarOpen = settings.sidebarOpen;
  const sidebarWidth = settings.sidebarWidth ?? 260;
  const zoomLevel = settings.zoom;

  const setSidebarOpen = (v: boolean) =>
    set((draft) => {
      draft.settings.sidebarOpen = v;
    });

  const setZoomLevel = (v: number) =>
    set((draft) => {
      draft.settings.zoom = v;
    });

  /* -------------------------------------------------- */
  /* Sidebar resize                                     */
  /* -------------------------------------------------- */

  useEffect(() => {
    const handleMove = (e: MouseEvent) => {
      if (!isResizingSidebar) return;
      const width = Math.min(Math.max(e.clientX, 200), 400);

      set((draft) => {
        draft.settings.sidebarOpen = true;
        draft.settings.sidebarWidth = width;
      });
    };

    const stop = () => setIsResizingSidebar(false);

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", stop);

    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", stop);
    };
  }, [isResizingSidebar, set]);

  /* -------------------------------------------------- */
  /* Global keyboard shortcuts                          */
  /* -------------------------------------------------- */

  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      // Cmd+Shift+N: Open AI Task Entry
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setIsAIEntryOpen(true);
      }
      // Cmd+R: Refresh from Turso
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        setIsSyncing(true);
        try {
          await refreshFromTurso();
        } finally {
          setIsSyncing(false);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  /* -------------------------------------------------- */
  /* Loading                                            */
  /* -------------------------------------------------- */

  if (!hydrated) {
    return (
      <div className="flex items-center justify-center h-screen bg-slate-50 text-slate-500">
        Loading…
      </div>
    );
  }

  /* -------------------------------------------------- */
  /* Active Person                                      */
  /* -------------------------------------------------- */

  const activePerson = sortedPeople.find((p) => p.id === currentView);

  /* -------------------------------------------------- */
  /* Task creation from 1:1                             */
  /* -------------------------------------------------- */

  const handleCreateTaskForPerson = (personId: string, content: string) => {
    const title = content.replace(/<[^>]+>/g, "").slice(0, 60) || "Follow-up";
  
    addTask({
      id: generateId(),
      title,
      content,
      taskType: "oneonone",
      conversationWith: personId,
      date: new Date().toISOString().slice(0, 10),
      status: "todo",
      priority: "p3",
      band: "then",
      category: "work",
      createdAt: new Date().toISOString(),
    });
  };

  /* -------------------------------------------------- */
  /* AI Task Entry Handler                              */
  /* -------------------------------------------------- */

  const handleCreateAITask = (extracted: ExtractedTask) => {
    const taskId = generateId();
    addTask({
      id: taskId,
      title: extracted.title,
      content: extracted.description || "<p><br></p>",
      taskType: "calendar",
      date: extracted.date,
      status: "todo",
      priority: extracted.priority,
      band: "then",
      category: extracted.category,
      createdAt: new Date().toISOString(),
    });

    // Star the task if requested
    if (extracted.starred) {
      starTask(taskId, extracted.date);
    }

    // Navigate to calendar view if not already there
    if (currentView !== "calendar") {
      setCurrentView("calendar");
    }

    setHighlightTaskId(taskId);
  };

  /* -------------------------------------------------- */
  /* Render                                             */
  /* -------------------------------------------------- */

  return (
    <div
      className="flex h-screen bg-slate-50 text-slate-900 overflow-hidden"
      style={{ zoom: zoomLevel }}
    >
      <Sidebar
        currentView={currentView}
        people={sortedPeople}
        onNavigate={setCurrentView}
        onAddPerson={(name) =>
          addPerson({
            id: generateId(),
            name,
            avatarColor: getRandomColor(),
            sortOrder: people.length,
          })
        }
        onDeletePerson={deletePerson}
        onEditPerson={editPerson}
        onReorderPeople={reorderPeople}
        getNoteCount={getNoteCount}
        onSearchClick={() => setIsSearchOpen(true)}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        width={sidebarWidth}
        onResizeStart={() => setIsResizingSidebar(true)}
        zoomLevel={zoomLevel}
        onZoomChange={setZoomLevel}
      />

      <main className="flex-1 h-full overflow-hidden bg-white relative border-l border-slate-200">
        {!sidebarOpen && (
          <button
            onClick={() => setSidebarOpen(true)}
            className="absolute top-3 left-4 z-40 p-2 bg-white/80 rounded border shadow-sm"
          >
            <Menu size={20} />
          </button>
        )}

        {isSyncing && (
          <div className="absolute top-3 right-4 z-50 flex items-center gap-1.5 px-2.5 py-1 bg-blue-50 border border-blue-200 rounded-full text-xs text-blue-600 font-medium shadow-sm pointer-events-none">
            <svg className="animate-spin" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <circle cx="6" cy="6" r="4.5" stroke="currentColor" strokeWidth="1.5" strokeDasharray="14 7" />
            </svg>
            Syncing…
          </div>
        )}

        {currentView === "calendar" ? (
          <Board
            onAIEntryClick={() => setIsAIEntryOpen(true)}
            highlightTaskId={highlightTaskId}
            onHighlightDone={() => setHighlightTaskId(null)}
          />
        ) : currentView === "health" ? (
          <HealthView />
        ) : currentView === "product-knowledge" ? (
          <KnowledgeView
            openArtifactId={pendingArtifactId}
            onArtifactOpened={() => setPendingArtifactId(null)}
          />
        ) : currentView === "personal" ? (
          // Personal is no longer its own place — this opens the Library with
          // the Work/Personal switch already on Personal. Kept as a route so
          // anything still pointing here lands somewhere sensible.
          <KnowledgeView domain="personal" />
        ) : currentView === "transcripts" ? (
          <TranscriptsView />
        // SUNSET (Dec 2026): Goals is off the sidebar. Its route, component and
        // rows are all intact; binning them is a separate decision, not a side
        // effect of tidying the nav.
        ) : currentView === "talk-tracks" ? (
          <TalkTracksView
            // Which track is open lives up here too, so that round trip lands
            // back in the track he left — not on the list, mid-prep.
            openTrackId={openTrackId}
            onOpenTrackChange={setOpenTrackId}
            onOpenArtifact={(id) => {
              // The artifact reader lives in Library, so opening an attached
              // artifact crosses views. App holds the handoff because neither
              // view can reach the other.
              setPendingArtifactId(id);
              setCurrentView("product-knowledge");
            }}
          />
        ) : currentView === "signals" ? (
          <SignalsView />
        ) : currentView === "goals" ? (
          <GoalView
            goals={goals}
            onAddGoal={() => {
              const now = new Date();
              const end = new Date(now);
              end.setMonth(end.getMonth() + 3);
              addGoal({
                id: generateId(),
                title: "New goal",
                description: "",
                color: getRandomColor(),
                progress: 0,
                startDate: now.toISOString().slice(0, 10),
                endDate: end.toISOString().slice(0, 10),
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
                sort_order: goals.length,
              });
            }}
            onUpdateGoal={updateGoal}
            onDeleteGoal={deleteGoal}
            onReorderGoals={reorderGoals}
          />
        ) : currentView === "stakeholders" ? (
          <StakeholdersView />
        ) : activePerson ? (
          <OneOnOneTaskView
            person={activePerson}
            tasks={tasks.filter(
              (t: Task) =>
                t.taskType === "oneonone" &&
                t.conversationWith === activePerson.id
            )}
            onCreateTask={handleCreateTaskForPerson}
            onUpdateTaskStatus={(id, status) => updateTask(id, { status })}
            onUpdateTaskPriority={(id, priority) => updateTask(id, { priority })}
            onUpdateTaskContent={(id, content) => updateTask(id, { content })}
            onUpdateTaskTitle={(id, title) => updateTask(id, { title })}
            onDeleteTask={deleteTask}
          />
        ) : (
          <div className="flex items-center justify-center h-full text-slate-400">
            Select a view
          </div>
        )}
      </main>

      <SearchModal
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        tasks={tasks}
        items={[]}
        people={sortedPeople}
        onNavigate={setCurrentView}
      />

      <AITaskEntryModal
        isOpen={isAIEntryOpen}
        onClose={() => setIsAIEntryOpen(false)}
        onCreateTask={handleCreateAITask}
      />
    </div>
  );
}

export default App;