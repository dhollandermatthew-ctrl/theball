  // FILE: src/domain/types.ts
  // --------------------------------------------------
  // SINGLE SOURCE OF TRUTH FOR ALL TYPES
  // Mirrors store types but lets us extend them safely.
  // --------------------------------------------------

  import type {
    Task as StoreTask,
    OneOnOneItem as StoreOneOnOneItem,
    OneOnOnePerson as StoreOneOnOnePerson,
  } from "./state";

  // --------------------------------------------------
  // TASKS
  // --------------------------------------------------

  export type TaskType = "calendar" | "oneonone";

  // Extend the store's Task type by adding title + content
  export interface Task extends StoreTask {
    title: string;
    content: string;

    taskType: TaskType; // 🔑 REQUIRED — calendar vs 1:1

    // 1:1 association
    conversationWith?: string; // OneOnOnePerson.id
  }

  // Extract enums directly from Task
  export type TaskStatus = Task["status"];
  export type TaskPriority = Task["priority"];
  export type TaskCategory = Task["category"];

  // --------------------------------------------------
  // GOALS  ✅ NEW
  // --------------------------------------------------

  export interface Goal {
    id: string;
    title: string;
    description: string; // HTML
    color: string;
    progress: number; // 0–100
    startDate: string;
    endDate: string;
    createdAt: string;
    updatedAt: string;
    sort_order: number; // ✅ REQUIRED (DB + DnD + ordering)

  }

  // --------------------------------------------------
  // ONE-ON-ONES
  // --------------------------------------------------

  export type OneOnOneItem = StoreOneOnOneItem;
  export type OneOnOnePerson = StoreOneOnOnePerson;

  // --------------------------------------------------
  // CALENDAR / MONTH VIEW
  // --------------------------------------------------

  export interface DayColumnData {
    date: Date;
    tasks: Task[];
    isToday: boolean;
  }

  // --------------------------------------------------
  // WEB SPEECH API
  // --------------------------------------------------

  declare global {
    interface Window {
      SpeechRecognition: any;
      webkitSpeechRecognition: any;
    }
  }


  export interface AITaskInput {
    title: string;
    content: string;
  }

  export interface AITaskOutput {
    title: string;
    content: string;
  }

  // --------------------------------------------------
  // MEETINGS (SINGLE SOURCE OF TRUTH)
  // --------------------------------------------------

  export interface MeetingInsight {
    summary: string;
    /**
     * Unique human participants detected in the transcript.
     * Optional for backward compatibility with existing records.
     */
    participants?: string[];
    keyLearnings: string[];
    
    // Normal call fields
    followUps?: string[];
    openQuestions?: string[];
    
    // Discovery call fields
    featureRequests?: string[];
    problemSignals?: string[];
  }

  export interface MeetingRecord {
    id: string;
    title: string;
    date: string;
    transcript: string;
    notes?: string;
    meetingType?: "normal" | "discovery"; // Optional for backwards compatibility
    insight?: MeetingInsight;
    createdAt: string;
  }

  export interface MeetingSpace {
    id: string;
    name: string;
    description: string;
    category: "tech" | "architecture" | "leadership" | "client";
    color: string;
    sortOrder?: number;
    records: MeetingRecord[];
    spaceNotes?: SpaceNotePage[];

  }

  export interface SpaceNotePage {
    id: string;
    title: string;
    content: string;
    createdAt: string;
    updatedAt: string;
  }

  // --------------------------------------------------
  // HEALTH
  // --------------------------------------------------

  export interface LabValue {
    name: string;
    value: string;
    unit: string;
    referenceRange?: string;
    flag?: "H" | "L" | "HH" | "LL" | "CRIT"; // High, Low, Very High, Very Low, Critical
  }

  export interface BloodWorkRecord {
    id: string;
    date: string; // Date of blood test
    labName?: string; // e.g., "LifeLabs"
    sourceType: "pdf" | "image" | "manual";
    sourceFileName?: string;
    labValues: LabValue[];
    aiAnalysis?: string; // AI-generated insights about the results
    aiFlags?: string[]; // Specific concerns flagged by AI
    notes?: string; // User notes
    createdAt: string;
  }

  export interface PersonalProfile {
    dateOfBirth?: string; // ISO date string
    sex?: "male" | "female" | "other";
    weight?: number; // in lbs
    height?: number; // in cm
    // These factors influence reference ranges for many lab values
  }

  export interface HealthData {
    bloodWorkRecords: BloodWorkRecord[];
    workoutRecords: WorkoutRecord[];
    personalProfile?: PersonalProfile;
  }

  // --------------------------------------------------
  // FITNESS
  // --------------------------------------------------

  export interface WorkoutRecord {
    id: string;
    date: string; // Date of workout
    type: "run" | "treadmill" | "bike" | "walk" | "other";
    distance?: number; // in km
    duration?: number; // in minutes
    pace?: string; // e.g., "6:02 min/km"
    calories?: number;
    sourceType: "image" | "manual";
    sourceFileName?: string;
    notes?: string;
    createdAt: string;
  }

  // --------------------------------------------------
  // PRODUCT KNOWLEDGE
  // --------------------------------------------------


  export interface UserCollection {
    id: string;
    label: string;
    color: string; // tailwind text color class e.g. 'text-blue-600'
  }

  export interface ProductKnowledgeItem {
    id: string;
    title: string;
    type: 'note' | 'document';
    content?: string;        // Extracted text for search / original file text
    editableContent?: string; // User-edited rich text (HTML from Wysiwyg)
    collection?: string;     // UserCollection id

    // File metadata (documents only)
    filePath?: string; // Absolute path on disk: ~/Documents/The Ball/Knowledge/
    fileData?: string; // Legacy base64 — only present on old items imported before disk storage
    fileName?: string;
    fileType?: string; // MIME type
    fileSize?: number; // Bytes

    tags?: string[]; // Array of tag strings

    // Lifecycle
    status?: 'active' | 'stale' | 'archived';
    lastVerified?: string; // ISO date
    version?: number;

    createdAt: string;
    updatedAt: string;
  }

  // --------------------------------------------------
  // KNOWLEDGE COMMANDS
  // --------------------------------------------------

  export type KnowledgeCommandType = 'slash' | 'learning' | 'example';

  export interface KnowledgeCommand {
    id: string;
    name: string;
    description: string;
    prompt: string;
    linkedDocumentIds: string[]; // product_knowledge ids
    commandType?: KnowledgeCommandType; // 'slash' | 'learning' | 'example'

    // Lifecycle
    status?: 'active' | 'stale' | 'archived';
    lastVerified?: string; // ISO date
    version?: number;

    // Usage tracking
    runCount?: number;
    lastUsedAt?: string; // ISO datetime

    createdAt: string;
    updatedAt: string;
  }

  // --------------------------------------------------
  // TRANSCRIPTS
  // --------------------------------------------------

  export interface SpeakerUtterance {
    speaker: string;  // "A", "B", "C", etc.
    text: string;
    start: number;    // milliseconds
    end: number;      // milliseconds
  }

  export interface TranscriptRecord {
    id: string;
    title: string;
    date: string;              // YYYY-MM-DD
    rawTranscript: string;     // plain text (no speaker labels)
    utterances: SpeakerUtterance[];
    speakerNames?: Record<string, string>; // e.g. {"A": "Matthew", "B": "Priya"}
    status: 'recording' | 'processing' | 'done' | 'error';
    createdAt: string;
  }

  // --------------------------------------------------
  // SAVED ARTIFACTS
  // --------------------------------------------------

  export interface ArtifactMeta {
    type?: string;           // e.g. "understanding", "field-guide", "talk-track"
    topic?: string;          // e.g. "Meridian CC integration"
    anchorDecision?: string; // The key decision or insight
    position?: string;       // Where this fits in the broader picture
    score?: number;          // Understanding score 0–100
    sourceProject?: string;  // Claude project where this was created
    sourceCommand?: string;  // e.g. "understand"
  }

  export interface SavedArtifact {
    id: string;
    url?: string; // Optional link back to Claude to edit; upsert key for MCP
    title: string;
    description: string;
    tags: string[];
    fileName?: string; // Original filename
    meta?: ArtifactMeta; // Structured metadata written by /understand

    // Lifecycle
    status?: 'active' | 'stale' | 'archived';
    lastVerified?: string; // ISO date
    version?: number;

    lastViewedAt?: string; // ISO date — updated each time the artifact is opened

    createdAt: string;
    updatedAt?: string; // Set when file is replaced
  }

  // --------------------------------------------------
  // STAKEHOLDER PROFILES
  // --------------------------------------------------

  export type StakeholderInfluence = 'champion' | 'decision-maker' | 'influencer' | 'blocker' | 'unknown';

  export interface StakeholderProfile {
    id: string;
    name: string;
    role: string;
    company?: string;
    avatarColor: string;
    influence: StakeholderInfluence;
    priorities: string[];     // What they care most about
    concerns: string[];       // Objections, red flags, blockers
    whatLands: string[];      // Approaches/framings that work with them
    whatBackfires: string[];  // Things that push them away
    knownUnknowns: string[];  // "We don't know their view on X"
    notes: string;            // Freeform raw intel
    createdAt: string;
    updatedAt: string;
  }

  // --------------------------------------------------
  // TALK TRACKS
  // --------------------------------------------------

  export interface TalkTrackSlide {
    id: string;
    title: string;
    bullets: string[];
    speakerNotes?: string;
  }

  export interface TalkTrack {
    id: string;
    title: string;
    audience: string;               // Who this is for
    goal: string;                   // What you want them to do/think/feel
    keyMessages: string[];          // 3-5 must-land points
    slides: TalkTrackSlide[];       // Stored as JSON blob
    linkedStakeholderIds: string[]; // Links to StakeholderProfile ids
    createdAt: string;
    updatedAt: string;
  }

  // --------------------------------------------------
  // SIGNALS (Slack inbox / reply queue)
  // Data governance: text, authorName, aiDraft stay LOCAL ONLY (memory + localStorage)
  // Only status metadata goes to Turso
  // --------------------------------------------------

  export type SignalStatus = 'new' | 'queued' | 'dismissed' | 'done';
  export type SignalSource = 'slack';

  export interface Signal {
    id: string;
    source: SignalSource;
    channelId: string;
    channelName: string;
    messageTs: string;             // Slack message timestamp (unique ID)
    authorId?: string;
    authorName?: string;           // NOT stored in Turso
    text?: string;                 // NOT stored in Turso
    permalink?: string;
    status: SignalStatus;
    aiDraft?: string;              // NOT stored in Turso
    createdAt: string;
    updatedAt?: string;
  }

  export interface SlackChannelConfig {
    id: string;
    name: string;
    enabled: boolean;
  }
