// FILE: src/db/sync.ts
import { db } from "@/db/client";
import {
  tasks,
  oneOnOnes,
  oneOnOnePeople,
  prompts,
  aiLogs,
  goals,
  healthBloodwork,
  healthWorkouts,
  healthProfile,
  productKnowledge,
  knowledgeCommands,
  transcripts,
  savedArtifacts,
  stakeholderProfiles,
  talkTracks,
  signals,
} from "@/db/schema";
import { eq } from "drizzle-orm";
import { 
  saveQueueToLocalStorage, 
  loadQueueFromLocalStorage, 
  isOnline,
  type QueuedChange 
} from "@/db/offlineStorage";

type Change =
  // TASKS
  | { type: "insert"; table: "tasks"; data: any }
  | { type: "update"; table: "tasks"; id: string; data: any }
  | { type: "delete"; table: "tasks"; id: string }
  // GOALS
  | { type: "insert"; table: "goals"; data: any }
  | { type: "update"; table: "goals"; id: string; data: any }
  | { type: "delete"; table: "goals"; id: string }
  // 1:1 NOTES
  | { type: "insert"; table: "oneOnOnes"; data: any }
  | { type: "update"; table: "oneOnOnes"; id: string; data: any }
  | { type: "delete"; table: "oneOnOnes"; id: string }
  // 1:1 PEOPLE
  | { type: "insert"; table: "oneOnOnePeople"; data: any }
  | { type: "update"; table: "oneOnOnePeople"; id: string; data: any }
  | { type: "delete"; table: "oneOnOnePeople"; id: string }
  // PROMPTS / AI LOGS
  | { type: "insert"; table: "prompts"; data: any }
  | { type: "insert"; table: "aiLogs"; data: any }
  // HEALTH
  | { type: "insert"; table: "healthBloodwork"; data: any }
  | { type: "update"; table: "healthBloodwork"; id: string; data: any }
  | { type: "delete"; table: "healthBloodwork"; id: string }
  | { type: "insert"; table: "healthWorkouts"; data: any }
  | { type: "update"; table: "healthWorkouts"; id: string; data: any }
  | { type: "delete"; table: "healthWorkouts"; id: string }
  | { type: "upsert"; table: "healthProfile"; id: string; data: any }
  // PRODUCT KNOWLEDGE
  | { type: "insert"; table: "productKnowledge"; data: any }
  | { type: "update"; table: "productKnowledge"; id: string; data: any }
  | { type: "delete"; table: "productKnowledge"; id: string }
  // KNOWLEDGE COMMANDS
  | { type: "insert"; table: "knowledgeCommands"; data: any }
  | { type: "update"; table: "knowledgeCommands"; id: string; data: any }
  | { type: "delete"; table: "knowledgeCommands"; id: string }
  // TRANSCRIPTS
  | { type: "insert"; table: "transcripts"; data: any }
  | { type: "update"; table: "transcripts"; id: string; data: any }
  | { type: "delete"; table: "transcripts"; id: string }
  // SAVED ARTIFACTS
  | { type: "insert"; table: "savedArtifacts"; data: any }
  | { type: "update"; table: "savedArtifacts"; id: string; data: any }
  | { type: "delete"; table: "savedArtifacts"; id: string }
  // STAKEHOLDER PROFILES
  | { type: "insert"; table: "stakeholderProfiles"; data: any }
  | { type: "update"; table: "stakeholderProfiles"; id: string; data: any }
  | { type: "delete"; table: "stakeholderProfiles"; id: string }
  // TALK TRACKS
  | { type: "insert"; table: "talkTracks"; data: any }
  | { type: "update"; table: "talkTracks"; id: string; data: any }
  | { type: "delete"; table: "talkTracks"; id: string }
  // SIGNALS
  | { type: "insert"; table: "signals"; data: any }
  | { type: "update"; table: "signals"; id: string; data: any }
  | { type: "delete"; table: "signals"; id: string };

// ==================== PERSISTENT SYNC QUEUE ====================

let queue: QueuedChange[] = [];
// Monotonic, so every queued item is individually identifiable even when many
// share a dedup key.
let seqCounter = 0;
let flushing = false;
let flushRetryTimeout: NodeJS.Timeout | null = null;

const MAX_RETRIES = 5;
const RETRY_DELAY = 5000; // 5 seconds

// Load persisted queue on module load
if (typeof window !== 'undefined') {
  queue = loadQueueFromLocalStorage();
  if (queue.length > 0) {
    console.log(`[Sync] Restored ${queue.length} pending operations from localStorage`);
    // Try to flush restored queue after a short delay
    setTimeout(() => flush(), 1000);
  }
}

function generateChangeId(change: Change): string {
  // Create a unique ID for each change to prevent duplicates
  const base = `${change.table}-${change.type}`;
  if ('id' in change) {
    return `${base}-${change.id}`;
  }
  if ('data' in change && change.data.id) {
    return `${base}-${change.data.id}`;
  }
  return `${base}-${Date.now()}-${Math.random()}`;
}

// Every record this session has written to, and when.
//
// The queue alone is not enough to protect a record from a refresh. A refresh
// FETCHES from Turso and only applies the result once the network round trip
// returns, so its snapshot is always a little stale. Write to a record inside
// that window and the write can enqueue, flush and leave the queue before the
// stale snapshot lands — at which point nothing vouches for the record and the
// refresh overwrites it with a version that predates the write, or drops a
// just-created row that the snapshot never contained.
//
// So remember writes for a short while AFTER they have flushed, and let the
// refresh keep the local copy of anything touched that recently.
const lastTouched = new Map<string, number>();
const TOUCH_WINDOW_MS = 15_000;

function markTouched(change: Change) {
  const c = change as any;
  const id = c.id ?? c.data?.id;
  if (id) lastTouched.set(`${c.table}\u0000${id}`, Date.now());
}

export function getRecentlyTouchedIds(table: string): Set<string> {
  const cutoff = Date.now() - TOUCH_WINDOW_MS;
  const ids = new Set<string>();
  for (const [key, ts] of lastTouched) {
    if (ts < cutoff) {
      lastTouched.delete(key);
      continue;
    }
    const sep = key.indexOf('\u0000');
    if (key.slice(0, sep) === table) ids.add(key.slice(sep + 1));
  }
  return ids;
}

export function enqueue(change: Change) {
  markTouched(change);
  const queuedChange: QueuedChange = {
    id: generateChangeId(change),
    seq: ++seqCounter,
    timestamp: Date.now(),
    change,
    retryCount: 0,
  };
  
  // Collapse this change into any pending one for the same record.
  //
  // The id is `${table}-${type}-${id}`, so EVERY update to one record shares a
  // key. This used to drop the older change outright, which silently threw away
  // whichever fields it carried: drag a task to another day and star it before
  // the queue flushed, and the star replaced the move — the new date never
  // reached Turso, and the next refresh pulled the old date back and snapped
  // the card to its previous day.
  //
  // Updates must therefore MERGE, field by field, newest wins. Inserts and
  // deletes keep their own keys and their own order, so they are unaffected.
  const prevIndex = queue.findIndex(q => q.id === queuedChange.id);
  if (prevIndex !== -1) {
    const prev = queue[prevIndex];
    if (prev.change.type === 'update' && change.type === 'update') {
      queuedChange.change = {
        ...change,
        data: { ...(prev.change as any).data, ...(change as any).data },
      };
    }
    queue.splice(prevIndex, 1);
  }

  queue.push(queuedChange);
  saveQueueToLocalStorage(queue);
  
  console.log(`[Sync] Enqueued ${change.table} ${change.type} (queue size: ${queue.length})`);
  
  flush();
}

async function flush() {
  if (flushing || queue.length === 0) return;

  // Check if we're online before attempting sync
  if (!isOnline()) {
    console.log('[Sync] Offline - deferring sync until online');
    scheduleRetry();
    return;
  }

  flushing = true;

  try {
    const itemsToProcess = [...queue];
    
    for (let i = 0; i < itemsToProcess.length; i++) {
      const queuedChange = itemsToProcess[i];
      
      try {
        await apply(queuedChange.change);

        // Remove THIS item, by its instance key — never by `id`, which is the
        // dedup key and is shared by every update to the same record.
        //
        // This await is a window. A change made while it is open enqueues,
        // merges with any pending item and lands in the queue under the SAME
        // id. Filtering by id here deleted that new change too: it never
        // reached Turso and was never retried, while the UI showed it applied
        // because the store had already updated optimistically. Up to 15s
        // later `getRecentlyTouchedIds` stopped protecting the record, a
        // background refresh pulled Turso's older row, and the card snapped
        // back — a star vanishing into Then, over and over, with nothing in
        // the log to say so.
        queue = queue.filter(q => q.seq !== queuedChange.seq);
        console.log(`[Sync] Successfully synced ${queuedChange.change.table} ${queuedChange.change.type}`);
        
      } catch (error) {
        console.error(`[Sync] Failed to sync ${queuedChange.change.table}:`, error);
        
        // Increment retry count
        const queueIndex = queue.findIndex(q => q.seq === queuedChange.seq);
        if (queueIndex !== -1) {
          queue[queueIndex].retryCount++;
          
          // If max retries exceeded, log error but keep in queue
          if (queue[queueIndex].retryCount >= MAX_RETRIES) {
            console.error(
              `[Sync] Max retries (${MAX_RETRIES}) exceeded for ${queuedChange.change.table}. ` +
              `Will retry when back online.`
            );
          }
        }
      }
    }
    
    // Persist updated queue
    saveQueueToLocalStorage(queue);
    
    // If items remain, schedule retry
    if (queue.length > 0) {
      scheduleRetry();
    }
    
  } finally {
    flushing = false;
  }
}

function scheduleRetry() {
  if (flushRetryTimeout) {
    clearTimeout(flushRetryTimeout);
  }
  
  flushRetryTimeout = setTimeout(() => {
    console.log('[Sync] Retrying pending operations...');
    flush();
  }, RETRY_DELAY);
}

// Expose function to manually trigger sync (e.g., when coming back online)
// Which records still have unflushed local writes, so a refresh can avoid
// clobbering them. A background refresh REPLACES state wholesale from Turso;
// anything created or edited in the last few seconds is not in Turso yet, and
// without this it is simply deleted out from under the user mid-typing.
export function getPendingIds(table: string): Set<string> {
  const ids = new Set<string>();
  for (const q of queue) {
    const c = q.change as any;
    if (c.table !== table) continue;
    const id = c.id ?? c.data?.id;
    if (id) ids.add(id);
  }
  return ids;
}

export function triggerSync() {
  console.log('[Sync] Manual sync triggered');
  flush();
}

// Get queue status for debugging
export function getSyncStatus() {
  return {
    pending: queue.length,
    online: isOnline(),
    items: queue.map(q => ({
      table: q.change.table,
      type: q.change.type,
      retries: q.retryCount,
      age: Date.now() - q.timestamp,
    })),
  };
}

async function apply(change: Change) {
  switch (change.table) {
    // ---------------- TASKS ----------------
    case "tasks":
      if (change.type === "insert") {
        return db.insert(tasks).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(tasks)
          .set(change.data)
          .where(eq(tasks.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(tasks).where(eq(tasks.id, change.id));
      }
      break;


        // ---------------- GOALS ----------------
        case "goals":
          if (change.type === "insert") {
            return db.insert(goals).values(change.data);
          }
          if (change.type === "update") {
            return db
              .update(goals)
              .set(change.data)
              .where(eq(goals.id, change.id));
          }
          if (change.type === "delete") {
            return db.delete(goals).where(eq(goals.id, change.id));
          }
          break;

    // ---------------- 1:1 NOTES ----------------
    case "oneOnOnes":
      if (change.type === "insert") {
        return db.insert(oneOnOnes).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(oneOnOnes)
          .set(change.data)
          .where(eq(oneOnOnes.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(oneOnOnes).where(eq(oneOnOnes.id, change.id));
      }
      break;

    // ---------------- 1:1 PEOPLE ----------------
    case "oneOnOnePeople":
      if (change.type === "insert") {
        return db.insert(oneOnOnePeople).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(oneOnOnePeople)
          .set(change.data)
          .where(eq(oneOnOnePeople.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(oneOnOnePeople).where(eq(oneOnOnePeople.id, change.id));
      }
      break;

    // ---------------- PROMPTS ----------------
    case "prompts":
      if (change.type === "insert") {
        return db.insert(prompts).values(change.data);
      }
      break;

    // ---------------- AI LOGS ----------------
    case "aiLogs":
      if (change.type === "insert") {
        return db.insert(aiLogs).values(change.data);
      }
      break;

    // ---------------- HEALTH ----------------
    case "healthBloodwork":
      if (change.type === "insert") {
        return db.insert(healthBloodwork).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(healthBloodwork)
          .set(change.data)
          .where(eq(healthBloodwork.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(healthBloodwork).where(eq(healthBloodwork.id, change.id));
      }
      break;

    case "healthWorkouts":
      if (change.type === "insert") {
        return db.insert(healthWorkouts).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(healthWorkouts)
          .set(change.data)
          .where(eq(healthWorkouts.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(healthWorkouts).where(eq(healthWorkouts.id, change.id));
      }
      break;

    case "healthProfile":
      if (change.type === "upsert") {
        // Upsert: try update first, insert if not exists
        const existing = await db
          .select()
          .from(healthProfile)
          .where(eq(healthProfile.id, change.id));

        if (existing.length > 0) {
          return db
            .update(healthProfile)
            .set(change.data)
            .where(eq(healthProfile.id, change.id));
        } else {
          return db.insert(healthProfile).values(change.data);
        }
      }
      break;

    // ---------------- PRODUCT KNOWLEDGE ----------------
    case "productKnowledge":
      if (change.type === "insert") {
        console.log('[Sync] Inserting product knowledge item:', change.data.id);
        return db.insert(productKnowledge).values(change.data).onConflictDoNothing();
      }
      if (change.type === "update") {
        console.log('[Sync] Updating product knowledge item:', change.id);
        return db
          .update(productKnowledge)
          .set(change.data)
          .where(eq(productKnowledge.id, change.id));
      }
      if (change.type === "delete") {
        console.log('[Sync] Deleting product knowledge item from DB:', change.id);
        return db.delete(productKnowledge).where(eq(productKnowledge.id, change.id));
      }
      break;

    // ---------------- KNOWLEDGE COMMANDS ----------------
    case "knowledgeCommands":
      if (change.type === "insert") {
        return db.insert(knowledgeCommands).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(knowledgeCommands)
          .set(change.data)
          .where(eq(knowledgeCommands.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(knowledgeCommands).where(eq(knowledgeCommands.id, change.id));
      }
      break;

    // ---------------- TRANSCRIPTS ----------------
    case "transcripts":
      if (change.type === "insert") {
        return db.insert(transcripts).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(transcripts)
          .set(change.data)
          .where(eq(transcripts.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(transcripts).where(eq(transcripts.id, change.id));
      }
      break;

    // ---------------- SAVED ARTIFACTS ----------------
    case "savedArtifacts":
      if (change.type === "insert") {
        return db.insert(savedArtifacts).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(savedArtifacts)
          .set(change.data)
          .where(eq(savedArtifacts.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(savedArtifacts).where(eq(savedArtifacts.id, change.id));
      }
      break;

    // ---------------- STAKEHOLDER PROFILES ----------------
    case "stakeholderProfiles":
      if (change.type === "insert") {
        return db.insert(stakeholderProfiles).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(stakeholderProfiles)
          .set(change.data)
          .where(eq(stakeholderProfiles.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(stakeholderProfiles).where(eq(stakeholderProfiles.id, change.id));
      }
      break;

    // ---------------- TALK TRACKS ----------------
    case "talkTracks":
      if (change.type === "insert") {
        return db.insert(talkTracks).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(talkTracks)
          .set(change.data)
          .where(eq(talkTracks.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(talkTracks).where(eq(talkTracks.id, change.id));
      }
      break;

    // ---------------- SIGNALS ----------------
    case "signals":
      if (change.type === "insert") {
        return db.insert(signals).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(signals)
          .set(change.data)
          .where(eq(signals.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(signals).where(eq(signals.id, change.id));
      }
      break;

    default:
      throw new Error("Unknown table in sync: " + (change as any).table);
  }
}