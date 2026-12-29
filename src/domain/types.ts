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
    filePath?: string; // Absolute path on disk: ~/Documents/Claude/Projects/Me & My Work/05. Knowledge/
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

  // The shape of the artifact. Closed vocabulary — enforced by the MCP on write.
  export type ArtifactType =
    | 'understand' | 'breakdown' | 'handoff' | 'prep'
    | 'overview' | 'decision' | 'reference' | 'other';

  // Orthogonal to type: a decision can be work, personal or practice.
  //
  // The line this draws is OWNERSHIP, not subject matter:
  //   work     — company material. Client work, product internals, roadmaps,
  //              anything belonging to Rezolve. Lives on disk; only its path
  //              goes to the database.
  //   practice — Matthew's own method. Processes, playbooks and operating
  //              habits he is defining. Business-related, but his craft rather
  //              than company IP, so it is his to carry.
  //   personal — life outside work: home, money, career.
  export type ArtifactDomain = 'work' | 'personal' | 'practice';

  // THE content rule, in one place. The database is readable by anyone who
  // extracts the .app bundle (the Turso token is inlined at build time), so
  // whatever is stored there has effectively left the company boundary. Work
  // artifacts therefore keep their content on disk and put only a path in the
  // database.
  //
  // This predicate is the DEFAULT applied when an artifact is first saved, not
  // a ban. The real line is IP, not domain: plenty of work-domain artifacts are
  // Matthew's own process definitions, which are his to carry, while a product
  // spec is not. No predicate can tell those apart, so the default is the safe
  // one and the judgement is his — made per artifact, deliberately, through the
  // storage switch in the reader (which asks before putting work content in).
  //
  // So: automatic paths (first save, the MCP, push-artifact.mjs) put work
  // content on disk only. A human with the switch may override that for a
  // specific artifact. Do not re-derive this rule inline anywhere — it used to
  // be restated at four call sites and one drifted, which is how work HTML
  // reached the database without anyone choosing it.
  export const domainKeepsContentInDb = (d: ArtifactDomain | undefined): boolean =>
    d === 'personal' || d === 'practice';

  export interface SavedArtifact {
    id: string;
    url?: string; // Optional link back to Claude to edit; upsert key for MCP
    title: string;         // Grammar: "Topic — Qualifier". Type never appears here.
    summary?: string;      // <=120 chars, for the card
    description: string;   // Long-form, for search/RAG
    tags: string[];
    type?: ArtifactType;
    domain?: ArtifactDomain;
    // What the artifact is ABOUT — the shelf it sits on in the library
    // ("Retail CC — V4", "Rezolve Labs", "Career"). Type is the shape, topic
    // is the subject, and subject is how you actually go looking for one.
    topic?: string;
    filePath?: string; // Absolute path on disk: ~/Documents/Claude/Projects/Me & My Work/13. Artifacts/
    // Stored in the DB for PERSONAL artifacts only — work artifacts live on
    // disk at filePath and never put their content in Turso. Nullable because
    // removing a kept copy has to write an explicit null.
    htmlContent?: string | null;
    textContent?: string | null; // Stripped text for search/RAG
    fileName?: string; // Original filename
    meta?: ArtifactMeta; // Structured metadata written by /understand

    // Lifecycle
    status?: 'active' | 'stale' | 'archived';
    lastVerified?: string; // ISO date
    version?: number;

    lastViewedAt?: string; // ISO date — updated each time the artifact is opened

    // Starred: the few that matter, pinned above every shelf. A timestamp, not
    // a flag, so the starred group orders by when you starred it. Nullable
    // because unstarring has to write an explicit null, not drop the field.
    starredAt?: string | null;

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

  // A line of what you actually say. level 0 is a beat's own point, level 1 is
  // a sub-point under it — up to three levels, with inline bold and underline.
  export interface TalkTrackLine {
    id: string;
    /** PLAIN text, always kept in step with `html`. Stays authoritative for
     *  search, the runtime estimate, and any reader that can't render markup —
     *  and it is what every line written before Dec 2026 has. */
    text: string;
    /** The same line WITH its inline formatting: a restricted set of
     *  `<b>`, `<u>`, `<i>` and nothing else, so a paste out of Word or a doc
     *  can't carry styles, scripts or fonts into the track. Optional because
     *  every existing line predates it; render `html ?? escape(text)`, never
     *  `text` as markup — an old line containing "a < b" is not valid HTML.
     *
     *  Matthew writes talks with bold and underline as he goes ("tab, bold,
     *  underline, tab"), so losing the emphasis loses the emphasis of the talk. */
    html?: string;
    /** A divider rather than a line of speech — the `-----` Matthew already
     *  draws by hand in his notes to split a beat into turns ("Turn 1",
     *  "Turn 2") without spending a bullet on saying so. It carries no text:
     *  `text` and `html` stay empty, and every reader must therefore keep a
     *  rule line that filters on `text` (Present and the print sheet both do).
     *  `level` still applies, so a divider sits with the section it splits. */
    rule?: boolean;
    /** 0 = point, 1 = sub-point, 2 = sub-sub-point.
     *
     *  It was 0|1 until Dec 2026, on my reading that these are written in two
     *  levels. His own notes are four deep. Three is what Tab-Tab actually
     *  needs, and anything deeper still flattens to 2 on paste rather than
     *  growing a level nobody can reach from the keyboard. */
    level: 0 | 1 | 2;
  }

  // A beat is one moment in the talk: "02 — The choice", and what you say on it.
  export interface TalkTrackBeat {
    id: string;
    title: string;
    lines: TalkTrackLine[];
    /** Column width in px on the Board, when it has been dragged off the
     *  default. Per BEAT, not per track: how wide a beat wants to be is a fact
     *  about the beat. Some are four-word lines and read better narrow —
     *  narrow means more of the talk's shape is on screen at once, which is
     *  the whole point of the Board — while a beat carrying full sentences
     *  needs the room or every line wraps three times.
     *
     *  Optional because every beat written before Dec 2026 has none, and
     *  because an undragged beat should follow the default if the default ever
     *  changes rather than being frozen at today's number. */
    width?: number;
  }

  // What you're talking OVER: the artifact, the deck, a page. Either an
  // artifact already in the Library (artifactId) or anything else (url).
  export interface TalkTrackLink {
    id: string;
    label: string;
    url?: string;
    artifactId?: string;
  }

  export interface TalkTrack {
    id: string;
    title: string;
    beats: TalkTrackBeat[];         // Stored as JSON blob — the point of the thing
    links: TalkTrackLink[];         // Stored as JSON blob
    createdAt: string;
    updatedAt: string;

    // ---- Legacy, Nov 2026 ----
    // The first cut of talk tracks led with audience/goal/keyMessages and buried
    // the beats underneath. It went unused — two empty rows, never filled in.
    // The columns are still in Turso (NOT NULL with defaults, so inserts that
    // omit them are fine) and these fields still parse, so no old row is lost.
    // Nothing writes or shows them. Don't build on them.
    audience?: string;
    goal?: string;
    keyMessages?: string[];
    slides?: TalkTrackSlide[];
    linkedStakeholderIds?: string[];
  }

  /** @deprecated See the legacy note on TalkTrack. */
  export interface TalkTrackSlide {
    id: string;
    title: string;
    bullets: string[];
    speakerNotes?: string;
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
