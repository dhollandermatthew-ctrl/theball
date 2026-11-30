// FILE: src/db/sync.ts
import { db } from "@/db/client";
import {
  tasks,
  oneOnOnes,
  oneOnOnePeople,
  prompts,
  aiLogs,
  goals,
  meetingSpaces,
  meetingRecords,
  spaceNotes,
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
  // MEETINGS
  | { type: "insert"; table: "meetingSpaces"; data: any }
  | { type: "update"; table: "meetingSpaces"; id: string; data: any }
  | { type: "delete"; table: "meetingSpaces"; id: string }
  | { type: "insert"; table: "meetingRecords"; data: any }
  | { type: "update"; table: "meetingRecords"; id: string; data: any }
  | { type: "delete"; table: "meetingRecords"; id: string }
  | { type: "insert"; table: "spaceNotes"; data: any }
  | { type: "update"; table: "spaceNotes"; id: string; data: any }
  | { type: "delete"; table: "spaceNotes"; id: string }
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

export function enqueue(change: Change) {
  const queuedChange: QueuedChange = {
    id: generateChangeId(change),
    timestamp: Date.now(),
    change,
    retryCount: 0,
  };
  
  // Deduplicate: remove older instances of the same change
  queue = queue.filter(q => q.id !== queuedChange.id);
  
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
        
        // Success: remove from queue
        queue = queue.filter(q => q.id !== queuedChange.id);
        console.log(`[Sync] Successfully synced ${queuedChange.change.table} ${queuedChange.change.type}`);
        
      } catch (error) {
        console.error(`[Sync] Failed to sync ${queuedChange.change.table}:`, error);
        
        // Increment retry count
        const queueIndex = queue.findIndex(q => q.id === queuedChange.id);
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

    // ---------------- MEETINGS ----------------
    case "meetingSpaces":
      if (change.type === "insert") {
        return db.insert(meetingSpaces).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(meetingSpaces)
          .set(change.data)
          .where(eq(meetingSpaces.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(meetingSpaces).where(eq(meetingSpaces.id, change.id));
      }
      break;

    case "meetingRecords":
      if (change.type === "insert") {
        return db.insert(meetingRecords).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(meetingRecords)
          .set(change.data)
          .where(eq(meetingRecords.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(meetingRecords).where(eq(meetingRecords.id, change.id));
      }
      break;

    case "spaceNotes":
      if (change.type === "insert") {
        return db.insert(spaceNotes).values(change.data);
      }
      if (change.type === "update") {
        return db
          .update(spaceNotes)
          .set(change.data)
          .where(eq(spaceNotes.id, change.id));
      }
      if (change.type === "delete") {
        return db.delete(spaceNotes).where(eq(spaceNotes.id, change.id));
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