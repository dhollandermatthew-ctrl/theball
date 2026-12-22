// FILE: src/db/schema.ts
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

// -----------------------------------------------------
// TASKS TABLE
// -----------------------------------------------------
export const tasks = sqliteTable("tasks", {
  id: text("id").primaryKey(),
  title: text("title").notNull().default("New Task"),
  content: text("content").notNull(),
  date: text("date"),

  // ✅ ADD THESE
  taskType: text("taskType"),
  conversationWith: text("conversationWith"),

  status: text("status").notNull(),
  priority: text("priority").notNull(),
  category: text("category").notNull(),

  // ✅ Daily Focus (max 3 per day, ranked)
  starredDate: text("starredDate"),
  starredRank: integer("starredRank"),

  // Which band of the day this sits in. null = the uncapped "If there's time"
  // band; 'then' = the soft-capped middle band. The top band (Focus) is not
  // stored here — it is starredDate/starredRank, which already has a hard cap
  // of 3 and predates this.
  band: text("band"),

  // Position within its band on its day. Focus has its own ranking
  // (starredRank 1-3); this orders the other two bands.
  sortOrder: integer("sortOrder"),

  // ✅ Links & attachments (JSON arrays stored as text)
  urls: text("urls"),           // JSON: string[]
  attachments: text("attachments"), // JSON: Array<{name: string, path: string}>

  createdAt: text("createdAt").notNull(),
});

// -----------------------------------------------------
// 1:1 PEOPLE TABLE
// -----------------------------------------------------
export const oneOnOnePeople = sqliteTable("one_on_one_people", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  avatarColor: text("avatarColor").notNull(),
  sortOrder: integer("sortOrder").notNull(),
});

// -----------------------------------------------------
// 1:1 NOTES TABLE
// -----------------------------------------------------
export const oneOnOnes = sqliteTable("one_on_ones", {
  id: text("id").primaryKey(),
  personId: text("personId").notNull(),
  content: text("content").notNull(),
  isCompleted: integer("isCompleted", { mode: "boolean" }).notNull(),
  createdAt: text("createdAt").notNull(),
});

// -----------------------------------------------------
// PROMPTS TABLE
// -----------------------------------------------------
export const prompts = sqliteTable("prompts", {
  id: text("id").primaryKey(),
  createdAt: text("createdAt").notNull(),

  userInput: text("userInput").notNull(),
  aiOutput: text("aiOutput").notNull(),
});

// -----------------------------------------------------
// AI LOGGING TABLE
// -----------------------------------------------------
export const aiLogs = sqliteTable("ai_logs", {
  id: text("id").primaryKey(),
  createdAt: text("createdAt").notNull(),

  eventType: text("eventType").notNull(),
  userMessage: text("userMessage").notNull(),
  aiMessage: text("aiMessage").notNull(),
  metadata: text("metadata"),
});

// -----------------------------------------------------
// GOALS TABLE
// -----------------------------------------------------
export const goals = sqliteTable("goals", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  color: text("color").notNull(),
  progress: integer("progress").notNull(),
  startDate: text("startDate").notNull(),
  endDate: text("endDate").notNull(),
  createdAt: text("createdAt").notNull(),
  updatedAt: text("updatedAt").notNull(),
  sort_order: integer("sort_order").notNull(),
});

// -----------------------------------------------------
// HEALTH TABLES
// -----------------------------------------------------
export const healthBloodwork = sqliteTable("health_bloodwork", {
  id: text("id").primaryKey(),
  date: text("date").notNull(), // Date of blood test
  labName: text("labName"), // e.g., "LifeLabs"
  sourceType: text("sourceType").notNull(), // pdf|image|manual
  sourceFileName: text("sourceFileName"),
  labValues: text("labValues").notNull(), // JSON array: [{name, value, unit, referenceRange, flag}]
  aiAnalysis: text("aiAnalysis"), // AI-generated insights
  aiFlags: text("aiFlags"), // JSON array of concern strings
  notes: text("notes"), // User notes
  createdAt: text("createdAt").notNull(),
});

export const healthWorkouts = sqliteTable("health_workouts", {
  id: text("id").primaryKey(),
  date: text("date").notNull(), // Date of workout
  type: text("type").notNull(), // run|treadmill|bike|walk|other
  distance: integer("distance"), // in km (stored as integer for simplicity)
  duration: integer("duration"), // in minutes
  pace: text("pace"), // e.g., "6:02 min/km"
  calories: integer("calories"),
  sourceType: text("sourceType").notNull(), // image|manual
  sourceFileName: text("sourceFileName"),
  notes: text("notes"),
  createdAt: text("createdAt").notNull(),
});

export const healthProfile = sqliteTable("health_profile", {
  id: text("id").primaryKey(), // Singleton (only 1 row)
  dateOfBirth: text("dateOfBirth"),
  sex: text("sex"), // male|female|other
  weight: integer("weight"), // in lbs
  height: integer("height"), // in cm
  updatedAt: text("updatedAt").notNull(),
});

// -----------------------------------------------------
// PRODUCT KNOWLEDGE TABLE
// -----------------------------------------------------
export const productKnowledge = sqliteTable("product_knowledge", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  type: text("type").notNull(), // "note" | "document"

  // Content & Search
  content: text("content"), // Extracted text for search
  editableContent: text("editableContent"), // User-edited Markdown (preferred over content)

  // File Storage (for documents only)
  filePath: text("filePath"), // Absolute path on disk: ~/Documents/Claude/Projects/Me & My Work/05. Knowledge/
  fileData: text("fileData"), // Legacy: base64 bytes (kept for migration, no longer written)
  fileName: text("fileName"), // Original filename
  fileType: text("fileType"), // MIME type
  fileSize: integer("fileSize"), // Bytes

  // Organization
  tags: text("tags"), // JSON array of tag strings
  collection: text("collection"), // product | personal-growth | ai-tools | work-docs

  // Lifecycle
  status: text("status").default("active"),       // active | stale | archived
  lastVerified: text("lastVerified"),              // ISO date — when you last confirmed this is accurate
  version: integer("version").default(1),         // increments on every edit

  // Metadata
  createdAt: text("createdAt").notNull(),
  updatedAt: text("updatedAt").notNull(),
});

// -----------------------------------------------------
// KNOWLEDGE COMMANDS TABLE
// -----------------------------------------------------
export const knowledgeCommands = sqliteTable("knowledge_commands", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  prompt: text("prompt").notNull(),
  linkedDocumentIds: text("linkedDocumentIds").notNull().default("[]"), // JSON array of product_knowledge ids
  commandType: text("commandType"), // 'slash' | 'learning' | 'example'

  // Lifecycle
  status: text("status").default("active"),       // active | stale | archived
  lastVerified: text("lastVerified"),              // ISO date — when you last confirmed this is still accurate
  version: integer("version").default(1),         // increments on every edit

  // Usage tracking
  runCount: integer("runCount").default(0),       // increments on every get_command_with_context call
  lastUsedAt: text("lastUsedAt"),                 // ISO datetime of most recent run

  createdAt: text("createdAt").notNull(),
  updatedAt: text("updatedAt").notNull(),
});

// -----------------------------------------------------
// TRANSCRIPTS TABLE
// -----------------------------------------------------
export const transcripts = sqliteTable("transcripts", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  date: text("date").notNull(),            // YYYY-MM-DD
  rawTranscript: text("rawTranscript").notNull().default(""),
  utterances: text("utterances").notNull().default("[]"), // JSON array of SpeakerUtterance
  speakerNames: text("speakerNames"),                     // JSON object {"A": "Matthew"}
  status: text("status").notNull().default("done"),       // recording|processing|done|error
  createdAt: text("createdAt").notNull(),
});

// -----------------------------------------------------
// STAKEHOLDER PROFILES TABLE
// -----------------------------------------------------
export const stakeholderProfiles = sqliteTable("stakeholder_profiles", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  role: text("role").notNull().default(""),
  company: text("company"),
  avatarColor: text("avatarColor").notNull().default("bg-blue-500"),
  influence: text("influence").notNull().default("unknown"),
  priorities: text("priorities").notNull().default("[]"),
  concerns: text("concerns").notNull().default("[]"),
  whatLands: text("whatLands").notNull().default("[]"),
  whatBackfires: text("whatBackfires").notNull().default("[]"),
  knownUnknowns: text("knownUnknowns").notNull().default("[]"),
  notes: text("notes").notNull().default(""),
  createdAt: text("createdAt").notNull(),
  updatedAt: text("updatedAt").notNull(),
});

// -----------------------------------------------------
// TALK TRACKS TABLE
// -----------------------------------------------------
export const talkTracks = sqliteTable("talk_tracks", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  beats: text("beats").notNull().default("[]"),
  links: text("links").notNull().default("[]"),
  // audience/goal/keyMessages/slides/linkedStakeholderIds below are the Nov 2026
  // first cut, unused. See the legacy note on TalkTrack in types.ts.
  audience: text("audience").notNull().default(""),
  goal: text("goal").notNull().default(""),
  keyMessages: text("keyMessages").notNull().default("[]"),
  slides: text("slides").notNull().default("[]"),
  linkedStakeholderIds: text("linkedStakeholderIds").notNull().default("[]"),
  createdAt: text("createdAt").notNull(),
  updatedAt: text("updatedAt").notNull(),
});

// -----------------------------------------------------
// SIGNALS TABLE (status metadata only — content stays local)
// -----------------------------------------------------
export const signals = sqliteTable("signals", {
  id: text("id").primaryKey(),
  source: text("source").notNull().default("slack"),
  channelId: text("channel_id").notNull(),
  channelName: text("channel_name").notNull().default(""),
  messageTs: text("message_ts").notNull(),
  status: text("status").notNull().default("new"),
  createdAt: text("createdAt").notNull(),
  updatedAt: text("updatedAt"),
});

// -----------------------------------------------------
// SAVED ARTIFACTS TABLE
// -----------------------------------------------------
export const savedArtifacts = sqliteTable("saved_artifacts", {
  id: text("id").primaryKey(),
  url: text("url"), // Optional — link back to Claude to edit; upsert key for create_artifact MCP
  title: text("title").notNull(),
  description: text("description").notNull().default(""), // Long-form, for search/RAG
  summary: text("summary"), // Short (<=120 chars) card subtitle
  tags: text("tags").notNull().default("[]"), // JSON array of strings
  type: text("type"), // understand|breakdown|handoff|prep|overview|decision|reference|other
  domain: text("domain").default("work"), // work | personal
  topic: text("topic"), // Subject shelf, e.g. "Retail CC — V4". Groups the library.
  filePath: text("file_path"), // Absolute path on disk: ~/Documents/Claude/Projects/Me & My Work/13. Artifacts/
  htmlContent: text("html_content"), // Legacy: HTML stored in DB (prefer filePath going forward)
  textContent: text("text_content"), // Stripped plain text for search/RAG
  fileName: text("file_name"), // Original filename
  meta: text("meta"), // JSON: { type, topic, anchorDecision, position, score, sourceProject, sourceCommand }

  // Lifecycle
  status: text("status").default("active"),       // active | stale | archived
  lastVerified: text("lastVerified"),              // ISO date — when you last confirmed this is still relevant
  version: integer("version").default(1),         // increments on every edit

  lastViewedAt: text("lastViewedAt"), // ISO date — updated each time artifact is opened

  // Starred: the handful that matter, lifted above everything else in the
  // library. A timestamp rather than a flag, so the starred shelf can order
  // by when you starred it without a second column to keep in step.
  starredAt: text("starredAt"), // ISO date, or null when not starred

  createdAt: text("createdAt").notNull(),
  updatedAt: text("updatedAt"), // Set when file is replaced
});