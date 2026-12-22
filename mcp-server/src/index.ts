import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { createClient } from '@libsql/client';
import { config } from 'dotenv';
import { resolve, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { writeFileSync, mkdirSync, existsSync, statSync, readFileSync } from 'fs';

// Load .env from the project root (one level up from mcp-server/)
const __dirname = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(__dirname, '../../.env') });

const db = createClient({
  url: (process.env.TURSO_DB_URL ?? process.env.VITE_TURSO_DB_URL)!,
  authToken: (process.env.TURSO_DB_TOKEN ?? process.env.VITE_TURSO_DB_TOKEN)!,
});

const server = new Server(
  { name: 'theball', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

// ─────────────────────────────────────────────
// TOOL DEFINITIONS
// ─────────────────────────────────────────────
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'search_tasks',
      description:
        "Search and filter Matthew's tasks. Use this to answer questions about open work, overdue items, priorities, or what got done on specific dates.",
      inputSchema: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['todo', 'done', 'missed', 'all'],
            description: 'Filter by status. "all" returns everything.',
          },
          priority: {
            type: 'string',
            enum: ['p1', 'p2', 'p3', 'all'],
            description: 'P1 = do today, P2 = do this week, P3 = do when ready.',
          },
          category: {
            type: 'string',
            enum: ['work', 'personal', 'all'],
          },
          date_from: {
            type: 'string',
            description: 'Start date inclusive (YYYY-MM-DD)',
          },
          date_to: {
            type: 'string',
            description: 'End date inclusive (YYYY-MM-DD)',
          },
          search: {
            type: 'string',
            description: 'Partial match on task title',
          },
          limit: {
            type: 'number',
            description: 'Max results (default 50)',
          },
        },
      },
    },
    {
      name: 'get_daily_focus',
      description:
        "Get the starred daily focus tasks for a given date — the up to 3 tasks Matthew has pinned as his most important work for that day.",
      inputSchema: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: 'Date (YYYY-MM-DD). Defaults to today.',
          },
        },
      },
    },
    {
      name: 'get_goals',
      description:
        "Get all of Matthew's goals with their progress percentage, dates, and descriptions.",
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'get_one_on_ones',
      description:
        "Get 1:1 meeting notes. Each note is a bullet/item from a 1:1 conversation with a specific person.",
      inputSchema: {
        type: 'object',
        properties: {
          person_name: {
            type: 'string',
            description: 'Filter by person name (partial match, e.g. "Roland")',
          },
          limit: {
            type: 'number',
            description: 'Max results (default 40)',
          },
        },
      },
    },
    {
      name: 'search_transcripts',
      description:
        'Search meeting and audio transcripts by title. Returns transcript metadata — call again with get_transcript_detail for full text.',
      inputSchema: {
        type: 'object',
        properties: {
          search: {
            type: 'string',
            description: 'Partial match on transcript title',
          },
          limit: {
            type: 'number',
            description: 'Max results (default 10)',
          },
        },
      },
    },
    {
      name: 'get_transcript_detail',
      description:
        'Get the full utterances/text of a specific transcript by its ID.',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', description: 'Transcript ID from search_transcripts' },
        },
      },
    },
    {
      name: 'search_knowledge',
      description:
        "Search Matthew's personal knowledge base — notes, articles, documents he's saved across collections like AI, Leadership, Tools, etc.",
      inputSchema: {
        type: 'object',
        properties: {
          search: {
            type: 'string',
            description: 'Partial match on title or content',
          },
          collection: {
            type: 'string',
            description: 'Filter by collection name (partial match)',
          },
          limit: {
            type: 'number',
            description: 'Max results (default 20)',
          },
        },
      },
    },
    {
      name: 'get_health_summary',
      description:
        "Get recent health data — bloodwork lab results and workout history (runs, bikes, walks, etc.).",
      inputSchema: {
        type: 'object',
        properties: {
          limit: {
            type: 'number',
            description: 'Max records per category (default 10)',
          },
        },
      },
    },
    {
      name: 'get_week_summary',
      description:
        "Convenience tool: get a complete picture of a given week — tasks (all statuses), daily focus, and meeting records.",
      inputSchema: {
        type: 'object',
        required: ['date_from', 'date_to'],
        properties: {
          date_from: { type: 'string', description: 'Week start (YYYY-MM-DD)' },
          date_to: { type: 'string', description: 'Week end (YYYY-MM-DD)' },
          category: {
            type: 'string',
            enum: ['work', 'personal', 'all'],
            description: 'Default: all',
          },
        },
      },
    },
    {
      name: 'get_knowledge_item',
      description:
        "Get the full content of a specific knowledge document by title. Returns editableContent (user-edited Markdown) if available, otherwise falls back to extracted content. Use this before updating a document.",
      inputSchema: {
        type: 'object',
        required: ['title'],
        properties: {
          title: { type: 'string', description: 'Document title (partial match)' },
        },
      },
    },
    {
      name: 'update_knowledge_item',
      description:
        "Update the content or lifecycle fields of a knowledge document. Writes to editableContent — the user-edited Markdown field. Use after get_knowledge_item to push improved content back. Pass status='stale' or status='archived' to flag a document, or mark_verified=true to stamp lastVerified with today's date.",
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', description: 'Document ID from get_knowledge_item' },
          content: { type: 'string', description: 'New Markdown content to save (optional)' },
          status: { type: 'string', enum: ['active', 'stale', 'archived'], description: 'Lifecycle status' },
          mark_verified: { type: 'boolean', description: 'If true, stamps lastVerified with today\'s date, confirming this document is still accurate' },
        },
      },
    },
    {
      name: 'create_knowledge_item',
      description:
        "Create a new knowledge document in The Ball. Use this to add notes or field guides that don't exist yet.",
      inputSchema: {
        type: 'object',
        required: ['title', 'content'],
        properties: {
          title: { type: 'string', description: 'Document title' },
          content: { type: 'string', description: 'Markdown content' },
          collection: { type: 'string', description: 'Collection name (optional)' },
        },
      },
    },
    {
      name: 'create_command',
      description:
        "Create a new Playbook command (slash command template) in The Ball app. The command will appear in the Commands tab and can be synced to ~/.claude/commands/ from there.",
      inputSchema: {
        type: 'object',
        required: ['name', 'prompt'],
        properties: {
          name: { type: 'string', description: 'Command name (e.g. "Mom Test Review"). Will become the slug /mom-test-review.' },
          description: { type: 'string', description: 'One-line description of what the command does.' },
          prompt: { type: 'string', description: 'The full prompt template. Use {{variable}} for fill-in placeholders.' },
          linked_document_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'IDs of knowledge documents to link (optional). Linked doc content is injected when the command runs.',
          },
        },
      },
    },
    {
      name: 'update_command',
      description:
        "Update an existing Playbook command's prompt, description, or lifecycle status. Pass mark_verified=true to confirm the command still reflects current process.",
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', description: 'Command ID from get_commands' },
          name: { type: 'string', description: 'New name (optional)' },
          description: { type: 'string', description: 'New description (optional)' },
          prompt: { type: 'string', description: 'New prompt template (optional)' },
          linked_document_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'New list of linked document IDs (optional, replaces existing)',
          },
          status: { type: 'string', enum: ['active', 'stale', 'archived'], description: 'Lifecycle status' },
          mark_verified: { type: 'boolean', description: 'If true, stamps lastVerified with today\'s date, confirming this command is still accurate' },
        },
      },
    },
    {
      name: 'get_commands',
      description:
        "List all of Matthew's saved Playbook commands — reusable AI prompt templates with optional fill-in variables and linked knowledge documents. Use this to discover what commands exist before running one.",
      inputSchema: {
        type: 'object',
        properties: {
          search: {
            type: 'string',
            description: 'Partial match on command name or description (optional)',
          },
        },
      },
    },
    {
      name: 'get_command_with_context',
      description:
        "Fetch a specific Playbook command by ID or name and return its full prompt plus the content of any linked knowledge documents. Use this to execute a command: get the filled template and context, then run it.",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Command ID (from get_commands)' },
          name: { type: 'string', description: 'Command name (partial match, used if id not provided)' },
          variables: {
            type: 'object',
            description: 'Key-value pairs to fill {{variable}} placeholders in the prompt (e.g. {"audience": "board", "topic": "Q3 results"})',
            additionalProperties: { type: 'string' },
          },
        },
      },
    },

    // ── ARTIFACT TOOLS ────────────────────────────────────────────────
    {
      name: 'search_artifacts',
      description:
        "Search Matthew's saved artifacts by title, description, tags, or text content. Returns id, title, description, tags, url, fileName, meta, and createdAt — but never the content itself. To read what an artifact says, call read_artifact. To edit one and write it back, call get_artifact.",
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Text to match against title, description, and tags (case-insensitive)',
          },
          tag: {
            type: 'string',
            description: 'Exact tag to filter by',
          },
          limit: {
            type: 'number',
            description: 'Max results (default 20)',
          },
        },
      },
    },
    {
      name: 'read_artifact',
      description:
        "READ a saved artifact — its content as readable prose, with the HTML stripped out. This is the one to use when you want to understand what an artifact says, answer a question from it, or make a decision based on it. " +
        "Far cheaper than the source: a long artifact is typically 50x smaller as text than as HTML. " +
        "Use get_artifact instead when you intend to EDIT the artifact and write it back. " +
        "Long artifacts come back in chunks of maxChars (default 40000) with nextOffset to continue; totalChars states the full size up front.",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Artifact id' },
          url: { type: 'string', description: 'claude.ai artifact URL (used if id not provided)' },
          offset: { type: 'number', description: 'Character offset, for paging a long artifact. Default 0.' },
          maxChars: { type: 'number', description: 'Max characters to return in this call. Default 40000.' },
        },
      },
    },
    {
      name: 'get_artifact',
      description:
        "GET a saved artifact for EDITING — its metadata plus the exact HTML source, which you change and send back through update_artifact's htmlContent. " +
        "Use read_artifact instead when you only want to understand what it says: this returns raw markup, which is large and mostly styling. " +
        "Long artifacts come back in chunks of maxChars (default 40000) with nextOffset to continue — page through and reassemble before editing, because update_artifact replaces the whole file. " +
        "Pass metadataOnly=true for just the title, tags, topic and path without any content.",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Artifact id' },
          url: { type: 'string', description: 'claude.ai artifact URL (used if id not provided)' },
          metadataOnly: { type: 'boolean', description: 'Skip the content and return only the record. Default false.' },
          offset: { type: 'number', description: 'Character offset into the HTML, for paging. Default 0.' },
          maxChars: { type: 'number', description: 'Max characters of HTML to return in this call. Default 40000.' },
        },
      },
    },
    {
      name: 'create_artifact',
      description:
        "Save a new artifact to The Ball. REQUIRES htmlContent: the file is written to disk FIRST and the row is only created once the bytes are on disk, so a saved artifact always has content behind it. If a row with the same url already exists it is updated in place (upsert). Store the URL so the artifact can be opened in Claude later. The meta field carries structured metadata written by /understand.\n\nTITLE GRAMMAR (enforced): titles are 'Topic — Qualifier'. Never put the type in the title. Do NOT write '[Breakdown] Evals', 'Ref [MCPs] Understanding MCPs' or 'Foo — Decision Walkthrough'; write 'Evals', 'MCPs — PM Mental Model', 'Foo'. Leading [brackets] and leading type words are stripped automatically and reported back in `notes`.",
      inputSchema: {
        type: 'object',
        required: ['title', 'description', 'type', 'htmlContent'],
        properties: {
          title: { type: 'string', description: "'Topic — Qualifier'. Topic is 1-4 words. No type prefix, no [brackets]. Under 70 chars." },
          type: {
            type: 'string',
            enum: ['understand', 'breakdown', 'handoff', 'prep', 'overview', 'decision', 'reference', 'other'],
            description: 'The shape of the artifact. Required. Use "other" only when none genuinely fit.',
          },
          domain: {
            type: 'string',
            enum: ['work', 'personal'],
            description: 'Orthogonal to type — a decision can be work or personal. Defaults to work.',
          },
          topic: {
            type: 'string',
            description: 'What the artifact is ABOUT — the shelf it sits on in the library, e.g. "Retail CC — V4", "Rezolve Labs", "Career". Reuse an existing topic wherever one fits; a new topic should be a lasting area of work, not a one-off. Omit and it lands under Unfiled.',
          },
          summary: { type: 'string', description: 'Max 120 chars. One line shown on the library card. Longer prose goes in description.' },
          description: { type: 'string', description: 'Long-form. Used for search and RAG, not shown on the card.' },
          url: { type: 'string', description: 'claude.ai artifact URL — used as the upsert key' },
          fileName: { type: 'string', description: 'Suggested filename (e.g. "rezolve-overview.html")' },
          htmlContent: { type: 'string', description: 'REQUIRED. Full HTML content of the artifact — written to ~/Documents/Claude/Projects/Me & My Work/13. Artifacts/ on disk before the row is created. Without it there is no artifact, only a row naming one, so the call is refused. Read the file and pass its contents; never call this with a fileName alone.' },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Array of tag strings',
          },
          meta: {
            type: 'object',
            description: 'Structured metadata (type, topic, anchorDecision, position, score, sourceProject, sourceCommand)',
            properties: {
              type: { type: 'string' },
              topic: { type: 'string' },
              anchorDecision: { type: 'string' },
              position: { type: 'string' },
              score: { type: 'number' },
              sourceProject: { type: 'string' },
              sourceCommand: { type: 'string' },
            },
          },
        },
      },
    },
    {
      name: 'update_artifact',
      description:
        "Update fields on an existing saved artifact. Only the fields you provide are changed. Use this to update description, tags, meta, lifecycle status, or url. Pass mark_verified=true to confirm an artifact is still current.",
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', description: 'Artifact id' },
          title: { type: 'string', description: "'Topic — Qualifier'. No type prefix, no [brackets]." },
          type: {
            type: 'string',
            enum: ['understand', 'breakdown', 'handoff', 'prep', 'overview', 'decision', 'reference', 'other'],
          },
          domain: { type: 'string', enum: ['work', 'personal'] },
          topic: { type: 'string', description: 'Subject shelf, e.g. "Retail CC — V4".' },
          summary: { type: 'string', description: 'Max 120 chars — the card line.' },
          description: { type: 'string', description: 'Long-form, for search/RAG.' },
          url: { type: 'string' },
          fileName: { type: 'string' },
          htmlContent: { type: 'string', description: 'Updated HTML content — overwrites the file on disk' },
          tags: { type: 'array', items: { type: 'string' } },
          status: { type: 'string', enum: ['active', 'stale', 'archived'], description: 'Lifecycle status' },
          mark_verified: { type: 'boolean', description: 'If true, stamps lastVerified with today\'s date' },
          meta: {
            type: 'object',
            properties: {
              type: { type: 'string' },
              topic: { type: 'string' },
              anchorDecision: { type: 'string' },
              position: { type: 'string' },
              score: { type: 'number' },
              sourceProject: { type: 'string' },
              sourceCommand: { type: 'string' },
            },
          },
        },
      },
    },
  ],
}));

// ─────────────────────────────────────────────
// TOOL HANDLERS
// ─────────────────────────────────────────────
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      // ── search_tasks ─────────────────────────
      case 'search_tasks': {
        const conditions: string[] = ["taskType = 'calendar'"];
        const params: (string | number)[] = [];

        if (args?.status && args.status !== 'all') {
          conditions.push(`status = ?`);
          params.push(args.status as string);
        }
        if (args?.priority && args.priority !== 'all') {
          conditions.push(`priority = ?`);
          params.push(args.priority as string);
        }
        if (args?.category && args.category !== 'all') {
          conditions.push(`category = ?`);
          params.push(args.category as string);
        }
        if (args?.date_from) {
          conditions.push(`date >= ?`);
          params.push(args.date_from as string);
        }
        if (args?.date_to) {
          conditions.push(`date <= ?`);
          params.push(args.date_to as string);
        }
        if (args?.search) {
          conditions.push(`title LIKE ?`);
          params.push(`%${args.search}%`);
        }

        const where = `WHERE ${conditions.join(' AND ')}`;
        const limit = (args?.limit as number) ?? 50;
        const result = await db.execute({
          sql: `SELECT id, title, status, priority, category, date, content, starredDate, starredRank
                FROM tasks ${where}
                ORDER BY date DESC, priority ASC
                LIMIT ?`,
          args: [...params, limit],
        });

        return text(JSON.stringify(result.rows, null, 2));
      }

      // ── get_daily_focus ───────────────────────
      case 'get_daily_focus': {
        const date = (args?.date as string) ?? today();
        const result = await db.execute({
          sql: `SELECT id, title, status, priority, category, starredRank, content
                FROM tasks
                WHERE starredDate = ?
                ORDER BY starredRank ASC`,
          args: [date],
        });
        return text(
          result.rows.length
            ? JSON.stringify(result.rows, null, 2)
            : `No daily focus tasks set for ${date}.`
        );
      }

      // ── get_goals ─────────────────────────────
      case 'get_goals': {
        const result = await db.execute({
          sql: `SELECT id, title, description, progress, startDate, targetDate, color
                FROM goals
                ORDER BY sort_order ASC`,
          args: [],
        });
        return text(JSON.stringify(result.rows, null, 2));
      }

      // ── get_one_on_ones ───────────────────────
      case 'get_one_on_ones': {
        const params: (string | number)[] = [];
        let sql = `SELECT oo.id, oo.content, oo.createdAt, p.name AS person_name
                   FROM one_on_ones oo
                   JOIN one_on_one_people p ON oo.personId = p.id`;
        if (args?.person_name) {
          sql += ` WHERE p.name LIKE ?`;
          params.push(`%${args.person_name}%`);
        }
        sql += ` ORDER BY oo.createdAt DESC LIMIT ?`;
        params.push((args?.limit as number) ?? 40);

        const result = await db.execute({ sql, args: params });
        return text(JSON.stringify(result.rows, null, 2));
      }

      // ── search_transcripts ────────────────────
      case 'search_transcripts': {
        const params: (string | number)[] = [];
        let sql = `SELECT id, title, createdAt, speakerNames FROM transcripts`;
        if (args?.search) {
          sql += ` WHERE title LIKE ?`;
          params.push(`%${args.search}%`);
        }
        sql += ` ORDER BY createdAt DESC LIMIT ?`;
        params.push((args?.limit as number) ?? 10);

        const result = await db.execute({ sql, args: params });
        return text(JSON.stringify(result.rows, null, 2));
      }

      // ── get_transcript_detail ─────────────────
      case 'get_transcript_detail': {
        const result = await db.execute({
          sql: `SELECT id, title, createdAt, speakerNames, utterances FROM transcripts WHERE id = ?`,
          args: [args?.id as string],
        });
        if (!result.rows.length) return text(`Transcript not found: ${args?.id}`);

        const row = result.rows[0] as Record<string, unknown>;
        const parsed = {
          ...row,
          utterances: tryParse(row.utterances as string),
          speakerNames: tryParse(row.speakerNames as string),
        };
        return text(JSON.stringify(parsed, null, 2));
      }

      // ── search_knowledge ──────────────────────
      case 'search_knowledge': {
        const conditions: string[] = [];
        const params: (string | number)[] = [];

        if (args?.search) {
          conditions.push(`(title LIKE ? OR content LIKE ?)`);
          params.push(`%${args.search}%`, `%${args.search}%`);
        }
        if (args?.collection) {
          conditions.push(`collection LIKE ?`);
          params.push(`%${args.collection}%`);
        }

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const result = await db.execute({
          sql: `SELECT id, title, type, tags, content, createdAt
                FROM product_knowledge ${where}
                ORDER BY createdAt DESC LIMIT ?`,
          args: [...params, (args?.limit as number) ?? 20],
        });
        return text(JSON.stringify(result.rows, null, 2));
      }

      // ── get_health_summary ────────────────────
      case 'get_health_summary': {
        const limit = (args?.limit as number) ?? 10;
        const [bloodwork, workouts, profile] = await Promise.all([
          db.execute({
            sql: `SELECT id, date, labValues, aiFlags FROM health_bloodwork ORDER BY date DESC LIMIT ?`,
            args: [limit],
          }),
          db.execute({
            sql: `SELECT id, date, type, duration, distance, notes FROM health_workouts ORDER BY date DESC LIMIT ?`,
            args: [limit],
          }),
          db.execute({
            sql: `SELECT dob, sex, weightLbs, heightIn FROM health_profile WHERE id = 'singleton'`,
            args: [],
          }),
        ]);

        return text(JSON.stringify({
          profile: profile.rows[0] ?? null,
          bloodwork: bloodwork.rows.map((r) => {
            const row = r as Record<string, unknown>;
            return { ...row, labValues: tryParse(row.labValues as string), aiFlags: tryParse(row.aiFlags as string) };
          }),
          workouts: workouts.rows,
        }, null, 2));
      }

      // ── get_week_summary ──────────────────────
      case 'get_week_summary': {
        const from = args?.date_from as string;
        const to = args?.date_to as string;
        const cat = (args?.category as string) ?? 'all';

        const taskConditions = [`taskType = 'calendar'`, `date >= ?`, `date <= ?`];
        const taskParams: (string | number)[] = [from, to];
        if (cat !== 'all') {
          taskConditions.push(`category = ?`);
          taskParams.push(cat);
        }

        const [tasks, focus] = await Promise.all([
          db.execute({
            sql: `SELECT id, title, status, priority, category, date, starredDate, starredRank
                  FROM tasks WHERE ${taskConditions.join(' AND ')}
                  ORDER BY date ASC, priority ASC`,
            args: taskParams,
          }),
          db.execute({
            sql: `SELECT title, status, priority, starredDate, starredRank
                  FROM tasks
                  WHERE starredDate >= ? AND starredDate <= ?
                  ORDER BY starredDate ASC, starredRank ASC`,
            args: [from, to],
          }),
        ]);

        const taskRows = tasks.rows as Record<string, unknown>[];
        return text(JSON.stringify({
          week: `${from} → ${to}`,
          summary: {
            total: taskRows.length,
            done: taskRows.filter((t) => t.status === 'done').length,
            missed: taskRows.filter((t) => t.status === 'missed').length,
            open: taskRows.filter((t) => t.status === 'todo').length,
            p1_open: taskRows.filter((t) => t.priority === 'p1' && t.status === 'todo').length,
          },
          daily_focus: focus.rows,
          tasks: taskRows,
        }, null, 2));
      }

      // ── get_knowledge_item ────────────────────
      case 'get_knowledge_item': {
        const result = await db.execute({
          sql: `SELECT id, title, type, tags, editableContent, content, createdAt, updatedAt
                FROM product_knowledge
                WHERE title LIKE ?
                ORDER BY updatedAt DESC LIMIT 1`,
          args: [`%${args?.title as string}%`],
        });
        if (!result.rows.length) return text(`No document found matching: ${args?.title}`);
        const row = result.rows[0] as Record<string, unknown>;
        return text(JSON.stringify({
          id: row.id,
          title: row.title,
          type: row.type,
          tags: tryParse(row.tags as string),
          content: (row.editableContent as string) || (row.content as string) || '',
          has_edited_version: !!(row.editableContent),
          updatedAt: row.updatedAt,
        }, null, 2));
      }

      // ── update_knowledge_item ─────────────────
      case 'update_knowledge_item': {
        const now = new Date().toISOString();
        const fields: string[] = ['updatedAt=?', 'version=COALESCE(version,1)+1'];
        const params: any[] = [now];
        if (args?.content !== undefined) { fields.unshift('editableContent=?'); params.unshift(args.content); }
        if (args?.status !== undefined) { fields.push('status=?'); params.push(args.status); }
        if (args?.mark_verified) { fields.push('lastVerified=?'); params.push(today()); }
        params.push(args?.id as string);
        await db.execute({
          sql: `UPDATE product_knowledge SET ${fields.join(', ')} WHERE id=?`,
          args: params,
        });
        return text(`Updated document ${args?.id} at ${now}.`);
      }

      // ── create_knowledge_item ────────────────
      case 'create_knowledge_item': {
        const id = `pk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const now = new Date().toISOString();
        await db.execute({
          sql: `INSERT INTO product_knowledge (id, title, content, editableContent, type, tags, status, version, createdAt, updatedAt)
                VALUES (?, ?, ?, ?, 'note', '[]', 'active', 1, ?, ?)`,
          args: [id, args?.title as string, args?.content as string, args?.content as string, now, now],
        });
        return text(JSON.stringify({ id, title: args?.title, created: now }, null, 2));
      }

      // ── create_command ────────────────────────
      case 'create_command': {
        const id = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const now = new Date().toISOString();
        const linkedIds = Array.isArray(args?.linked_document_ids) ? args.linked_document_ids : [];
        await db.execute({
          sql: `INSERT INTO knowledge_commands (id, name, description, prompt, linkedDocumentIds, status, version, createdAt, updatedAt)
                VALUES (?, ?, ?, ?, ?, 'active', 1, ?, ?)`,
          args: [
            id,
            args?.name as string,
            (args?.description as string) || '',
            args?.prompt as string,
            JSON.stringify(linkedIds),
            now,
            now,
          ],
        });
        return text(JSON.stringify({ id, name: args?.name, created: now }, null, 2));
      }

      // ── update_command ────────────────────────
      case 'update_command': {
        const now = new Date().toISOString();
        const current = await db.execute({
          sql: `SELECT name, description, prompt, linkedDocumentIds FROM knowledge_commands WHERE id = ?`,
          args: [args?.id as string],
        });
        if (!current.rows.length) return text(`Command not found: ${args?.id}`);
        const cur = current.rows[0] as Record<string, unknown>;
        const linkedIds = Array.isArray(args?.linked_document_ids)
          ? args.linked_document_ids
          : tryParse(cur.linkedDocumentIds as string);
        const fields: string[] = [
          'name=?', 'description=?', 'prompt=?', 'linkedDocumentIds=?',
          'updatedAt=?', 'version=COALESCE(version,1)+1',
        ];
        const params: any[] = [
          (args?.name as string) || (cur.name as string),
          (args?.description as string) !== undefined ? (args?.description as string) : (cur.description as string),
          (args?.prompt as string) || (cur.prompt as string),
          JSON.stringify(Array.isArray(linkedIds) ? linkedIds : []),
          now,
        ];
        if (args?.status !== undefined) { fields.push('status=?'); params.push(args.status); }
        if (args?.mark_verified) { fields.push('lastVerified=?'); params.push(today()); }
        params.push(args?.id as string);
        await db.execute({
          sql: `UPDATE knowledge_commands SET ${fields.join(', ')} WHERE id=?`,
          args: params,
        });
        return text(`Updated command ${args?.id} at ${now}.`);
      }

      // ── get_commands ──────────────────────────
      case 'get_commands': {
        const params: (string | number)[] = [];
        let sql = `SELECT id, name, description, prompt, linkedDocumentIds, status, lastVerified, version, runCount, lastUsedAt, createdAt FROM knowledge_commands`;
        if (args?.search) {
          sql += ` WHERE name LIKE ? OR description LIKE ?`;
          params.push(`%${args.search}%`, `%${args.search}%`);
        }
        sql += ` ORDER BY createdAt DESC`;

        const result = await db.execute({ sql, args: params });
        const rows = result.rows.map((r) => {
          const row = r as Record<string, unknown>;
          const parsed = tryParse(row.linkedDocumentIds as string);
          const linkedDocumentIds: string[] = Array.isArray(parsed) ? parsed : [];
          const vars = extractVariables(row.prompt as string);
          return {
            id: row.id,
            name: row.name,
            description: row.description,
            variables: vars,
            linkedDocumentCount: linkedDocumentIds.length,
            status: row.status ?? 'active',
            lastVerified: row.lastVerified ?? null,
            version: row.version ?? 1,
            runCount: row.runCount ?? 0,
            lastUsedAt: row.lastUsedAt ?? null,
            createdAt: row.createdAt,
          };
        });
        return text(rows.length ? JSON.stringify(rows, null, 2) : 'No commands found.');
      }

      // ── get_command_with_context ──────────────
      case 'get_command_with_context': {
        let row: Record<string, unknown> | null = null;

        if (args?.id) {
          const result = await db.execute({
            sql: `SELECT id, name, description, prompt, linkedDocumentIds FROM knowledge_commands WHERE id = ?`,
            args: [args.id as string],
          });
          row = result.rows[0] as Record<string, unknown> ?? null;
        } else if (args?.name) {
          const result = await db.execute({
            sql: `SELECT id, name, description, prompt, linkedDocumentIds FROM knowledge_commands WHERE name LIKE ? LIMIT 1`,
            args: [`%${args.name}%`],
          });
          row = result.rows[0] as Record<string, unknown> ?? null;
        }

        if (!row) return text('Command not found. Use get_commands to list available commands.');

        // Increment run counter
        await db.execute({
          sql: `UPDATE knowledge_commands SET runCount = COALESCE(runCount, 0) + 1, lastUsedAt = ? WHERE id = ?`,
          args: [new Date().toISOString(), row.id as string],
        });

        const parsedIds = tryParse(row.linkedDocumentIds as string);
        const linkedDocumentIds: string[] = Array.isArray(parsedIds) ? parsedIds : [];
        const variables = args?.variables as Record<string, string> | undefined;

        // Fill {{variable}} placeholders
        let filledPrompt = row.prompt as string;
        if (variables) {
          filledPrompt = filledPrompt.replace(/\{\{([^}]+)\}\}/g, (_, key) => variables[key.trim()] ?? `{{${key.trim()}}}`);
        }

        // Fetch linked document content
        let docs: { title: string; content: string }[] = [];
        if (linkedDocumentIds.length > 0) {
          const placeholders = linkedDocumentIds.map(() => '?').join(', ');
          const docsResult = await db.execute({
            sql: `SELECT title, editableContent, content FROM product_knowledge WHERE id IN (${placeholders})`,
            args: linkedDocumentIds,
          });
          docs = docsResult.rows.map((r) => {
            const dr = r as Record<string, unknown>;
            return { title: dr.title as string, content: (dr.editableContent as string) || (dr.content as string) || '' };
          });
        }

        const unfilled = extractVariables(filledPrompt);

        return text(JSON.stringify({
          id: row.id,
          name: row.name,
          description: row.description,
          prompt: filledPrompt,
          unfilled_variables: unfilled.length > 0 ? unfilled : undefined,
          linked_documents: docs,
        }, null, 2));
      }

      // ── search_artifacts ─────────────────────────
      case 'search_artifacts': {
        const { query, tag, limit = 20 } = args as any;
        const conditions: string[] = [];
        const params: any[] = [];

        if (query) {
          conditions.push(`(LOWER(title) LIKE ? OR LOWER(description) LIKE ? OR LOWER(tags) LIKE ?)`);
          const q = `%${query.toLowerCase()}%`;
          params.push(q, q, q);
        }
        if (tag) {
          conditions.push(`LOWER(tags) LIKE ?`);
          params.push(`%"${tag.toLowerCase()}"%`);
        }

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const rows = await db.execute({
          sql: `SELECT id, url, title, description, summary, tags, type, domain, topic, file_name, meta, createdAt, updatedAt FROM saved_artifacts ${where} ORDER BY createdAt DESC LIMIT ?`,
          args: [...params, limit],
        });

        const results = rows.rows.map((r: any) => ({
          id: r.id,
          url: r.url,
          title: r.title,
          summary: r.summary,
          description: r.description,
          tags: r.tags ? JSON.parse(r.tags) : [],
          type: r.type,
          domain: r.domain,
          topic: r.topic,
          fileName: r.file_name,
          meta: r.meta ? JSON.parse(r.meta) : undefined,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        }));

        return text(JSON.stringify(results, null, 2));
      }

      // ── read_artifact / get_artifact ─────────────────────────
      // One lookup, two jobs. read_artifact gives prose to reason over;
      // get_artifact gives the exact source to edit and push back. They share
      // a body so the two can never disagree about where content lives or how
      // a long artifact is paged — the drift that would cause is silent.
      case 'read_artifact':
      case 'get_artifact': {
        const forEditing = name === 'get_artifact';
        const { id, url, offset = 0, maxChars = 40000, metadataOnly = false } = args as any;
        const content = forEditing ? (metadataOnly ? 'none' : 'html') : 'text';
        if (!id && !url) return { content: [{ type: 'text', text: 'Provide id or url' }], isError: true };

        const row = await db.execute({
          sql: id
            ? `SELECT * FROM saved_artifacts WHERE id = ? LIMIT 1`
            : `SELECT * FROM saved_artifacts WHERE url = ? LIMIT 1`,
          args: [id ?? url],
        });

        if (!row.rows.length) return text('Artifact not found');
        const r = row.rows[0] as any;

        const out: Record<string, unknown> = {
          id: r.id,
          url: r.url,
          title: r.title,
          description: r.description,
          tags: r.tags ? JSON.parse(r.tags) : [],
          fileName: r.file_name,
          filePath: r.file_path ?? null,
          meta: r.meta ? JSON.parse(r.meta) : undefined,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        };

        if (content === 'text' || content === 'html') {
          const found = readArtifactContent(r);
          if (!found) {
            // Say which of the two it is. "No content" sends you looking in the
            // database; a row pointing at a file that is gone is a different
            // problem with a different fix.
            out.content = null;
            out.contentError = r.file_path
              ? `No readable content: file_path is set but the file is missing (${r.file_path}), and no copy is stored in the database.`
              : 'No readable content: this artifact has no file on disk and no copy in the database.';
          } else {
            const full = content === 'text' ? htmlToText(found.html) : found.html;
            const start = Math.max(0, Number(offset) || 0);
            const limit = Math.max(1, Number(maxChars) || 40000);
            const slice = full.slice(start, start + limit);
            out.contentFormat = content;
            out.contentSource = found.source;
            out.totalChars = full.length;
            out.offset = start;
            out.nextOffset = start + slice.length < full.length ? start + slice.length : null;
            out.content = slice;
            // Editing means sending back the WHOLE file: update_artifact
            // overwrites it, so pushing back a paged slice would truncate the
            // artifact to whatever happened to fit in one call.
            if (content === 'html' && out.nextOffset !== null) {
              out.editWarning =
                'This is a partial slice. Page through with nextOffset and reassemble before editing — ' +
                'update_artifact replaces the whole file, so sending this slice back would delete the rest.';
            }
          }
        }

        return text(JSON.stringify(out, null, 2));
      }

      // ── create_artifact ─────────────────────────
      case 'create_artifact': {
        const { title: rawTitle, description = '', summary, url, fileName, htmlContent, tags = [], meta, topic } = args as any;
        let { type, domain } = args as any;

        const { title, notes } = normalizeArtifactTitle(rawTitle);
        // meta.type is the legacy home for this; accept it so older callers still work.
        type = validateType(type ?? meta?.type);
        domain = validateDomain(domain) ?? 'work';
        const cleanSummary = validateSummary(summary);

        // Upsert-by-url: if a row already has this url, update it instead
        if (url) {
          const existing = await db.execute({
            sql: `SELECT id, file_path FROM saved_artifacts WHERE url = ? LIMIT 1`,
            args: [url],
          });
          if (existing.rows.length) {
            const existingId = (existing.rows[0] as any).id;
            const existingFilePath = (existing.rows[0] as any).file_path;
            const now = new Date().toISOString();

            let filePath = existingFilePath;
            if (htmlContent) {
              filePath = saveArtifactToDisk(existingId, fileName || (existingFilePath ? existingFilePath.split('/').pop() : undefined), htmlContent);
            } else if (!filePath || !existsSync(filePath)) {
              filePath = linkExistingArtifactFile(fileName) ?? filePath;
            }
            if (!filePath || !existsSync(filePath)) {
              throw new Error(
                `Refusing to update "${title}": it has no content on disk and no htmlContent was given, ` +
                `so the row would keep naming a file that does not exist. Pass htmlContent and call again.`
              );
            }

            await db.execute({
              sql: `UPDATE saved_artifacts SET title=?, description=?, summary=?, tags=?, type=?, domain=?, topic=?, file_name=?, file_path=?, meta=?, updatedAt=? WHERE id=?`,
              args: [title, description, cleanSummary ?? null, JSON.stringify(tags), type ?? null, domain, topic ?? null, fileName ?? null, filePath ?? null, meta ? JSON.stringify(meta) : null, now, existingId],
            });
            return text(JSON.stringify({ id: existingId, action: 'updated', title, filePath: filePath ?? null, notes }));
          }
        }

        // Insert new
        const id = `artifact-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const now = new Date().toISOString();

        // Disk first, row second. The whole point of pushing to The Ball is
        // that the artifact is saved; a row with no content is worse than a
        // failed push, because it looks like it worked and the content is
        // gone by the time anyone opens it. Four of the five artifacts pushed
        // in early Dec 2026 landed this way.
        let filePath: string | null = htmlContent
          ? saveArtifactToDisk(id, fileName, htmlContent)
          : linkExistingArtifactFile(fileName);
        if (!filePath) {
          throw new Error(
            `Refusing to save "${title}": no htmlContent was given and no file named ${fileName || '(none)'} exists on disk, ` +
            `so this artifact would have no content anywhere. Pass htmlContent — the full HTML of the artifact — and call again.`
          );
        }

        await db.execute({
          sql: `INSERT INTO saved_artifacts (id, url, title, description, summary, tags, type, domain, topic, file_name, file_path, meta, createdAt, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          args: [id, url ?? null, title, description, cleanSummary ?? null, JSON.stringify(tags), type ?? null, domain, topic ?? null, fileName ?? null, filePath, meta ? JSON.stringify(meta) : null, now, now],
        });

        return text(JSON.stringify({
          id, action: 'created', title, filePath,
          savedBytes: statSync(filePath).size, notes,
        }));
      }

      // ── update_artifact ─────────────────────────
      case 'update_artifact': {
        const { id, ...updates } = args as any;
        if (!id) return { content: [{ type: 'text', text: 'id is required' }], isError: true };

        const fields: string[] = [];
        const params: any[] = [];

        const notes: string[] = [];
        if (updates.title !== undefined) {
          const n = normalizeArtifactTitle(updates.title);
          notes.push(...n.notes);
          fields.push('title=?'); params.push(n.title);
        }
        if (updates.type !== undefined) { fields.push('type=?'); params.push(validateType(updates.type) ?? null); }
        if (updates.domain !== undefined) { fields.push('domain=?'); params.push(validateDomain(updates.domain) ?? 'work'); }
        if (updates.topic !== undefined) { fields.push('topic=?'); params.push(String(updates.topic).trim() || null); }
        if (updates.summary !== undefined) { fields.push('summary=?'); params.push(validateSummary(updates.summary) ?? null); }
        if (updates.description !== undefined) { fields.push('description=?'); params.push(updates.description); }
        if (updates.url !== undefined) { fields.push('url=?'); params.push(updates.url); }
        if (updates.fileName !== undefined) { fields.push('file_name=?'); params.push(updates.fileName); }
        if (updates.tags !== undefined) { fields.push('tags=?'); params.push(JSON.stringify(updates.tags)); }
        if (updates.meta !== undefined) { fields.push('meta=?'); params.push(updates.meta ? JSON.stringify(updates.meta) : null); }
        if (updates.status !== undefined) { fields.push('status=?'); params.push(updates.status); }
        if (updates.mark_verified) { fields.push('lastVerified=?'); params.push(today()); }

        // Write HTML to disk if provided, store path in DB
        let filePath: string | undefined;
        if (updates.htmlContent) {
          // Fetch existing file_name to reuse filename if not changing it
          const existing = await db.execute({ sql: `SELECT file_name, file_path FROM saved_artifacts WHERE id=?`, args: [id] });
          const existingRow = existing.rows[0] as any;
          const resolvedFileName = updates.fileName || (existingRow?.file_name) || undefined;
          filePath = saveArtifactToDisk(id, resolvedFileName, updates.htmlContent);
          fields.push('file_path=?');
          params.push(filePath);
        }

        if (!fields.length) return text('Nothing to update');

        fields.push('updatedAt=?', 'version=COALESCE(version,1)+1');
        params.push(new Date().toISOString());
        params.push(id);

        await db.execute({
          sql: `UPDATE saved_artifacts SET ${fields.join(', ')} WHERE id=?`,
          args: params,
        });

        return text(JSON.stringify({ id, action: 'updated', filePath: filePath ?? null, notes, fields: fields.filter(f => !f.startsWith('updatedAt') && !f.startsWith('version')) }));
      }

      default:
        return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
    }
  } catch (err) {
    return {
      content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
      isError: true,
    };
  }
});

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────
const ARTIFACT_TYPES = [
  'understand', 'breakdown', 'handoff', 'prep',
  'overview', 'decision', 'reference', 'other',
] as const;

const ARTIFACT_DOMAINS = ['work', 'personal'] as const;

// Type words that used to get hand-prefixed into titles. The type field owns this
// now, so a title carrying one is a duplicate — strip it rather than render it twice.
const TITLE_TYPE_PREFIXES = [
  'ref', 'reference', 'understand', 'understanding', 'breakdown', 'break down',
  'handoff', 'hand-off', 'prep', 'meeting prep', 'overview', 'decision',
  'walkthrough', 'talk track',
];

/**
 * Enforce the title grammar: "Topic — Qualifier", with no type prefix.
 * Strips leading [Brackets] and leading type words, normalises the separator.
 * Returns the cleaned title plus any notes to report back to the caller.
 */
function normalizeArtifactTitle(raw: string): { title: string; notes: string[] } {
  const notes: string[] = [];
  let t = raw.trim();

  // "Ref [MCPs] Understanding MCPs" has both a bare prefix and a bracket, so a
  // single pass of either leaves the other behind. Alternate until stable.
  for (let pass = 0; pass < 6; pass++) {
    const before = t;

    // Leading [Bracketed] segment: holds either a type ("[Breakdown] Evals") or
    // the topic itself ("[Meridian vs Retail] - Team Comparison"). Strip the
    // first, unwrap the second — stripping a topic bracket deletes the subject.
    const bracket = t.match(/^\[([^\]]*)\]/);
    if (bracket) {
      const inner = bracket[1].trim();
      const rest = t.replace(/^\[[^\]]*\]\s*/, '').replace(/^[\s:—–-]+/, '').trim();
      if (TITLE_TYPE_PREFIXES.includes(inner.toLowerCase())) {
        t = rest;
        notes.push(`Removed "[${inner}]" — type belongs in the type field.`);
      } else {
        t = rest ? `${inner} — ${rest}` : inner;
        notes.push(`Unwrapped "[${inner}]" — kept as the topic.`);
      }
    }

    // Leading bare type word ("Ref Foo", "Handoff Foo").
    for (const p of TITLE_TYPE_PREFIXES) {
      const re = new RegExp(`^${p}\\b[\\s:—–-]*`, 'i');
      if (re.test(t)) {
        t = t.replace(re, '').trim();
        notes.push(`Removed leading "${p}" — type belongs in the type field.`);
        break;
      }
    }

    if (t === before) break;
  }

  // Strip leading separators left behind, and normalise dashes to an em dash.
  t = t.replace(/^[\s:—–-]+/, '').trim();
  t = t.replace(/\s+[-–]\s+/g, ' — ');

  if (t.length > 70) notes.push(`Title is ${t.length} chars — aim for under 70.`);
  if (!t) throw new Error(`Title "${raw}" is empty once the type prefix is removed.`);

  return { title: t, notes };
}

function validateType(type: unknown): string | undefined {
  if (type === undefined || type === null || type === '') return undefined;
  const t = String(type).toLowerCase().trim();
  if ((ARTIFACT_TYPES as readonly string[]).includes(t)) return t;
  throw new Error(
    `Invalid type "${type}". Must be one of: ${ARTIFACT_TYPES.join(', ')}.`
  );
}

function validateDomain(domain: unknown): string | undefined {
  if (domain === undefined || domain === null || domain === '') return undefined;
  const d = String(domain).toLowerCase().trim();
  if ((ARTIFACT_DOMAINS as readonly string[]).includes(d)) return d;
  throw new Error(`Invalid domain "${domain}". Must be one of: ${ARTIFACT_DOMAINS.join(', ')}.`);
}

function validateSummary(summary: unknown): string | undefined {
  if (summary === undefined || summary === null || summary === '') return undefined;
  const s = String(summary).trim();
  if (s.length > 120) {
    throw new Error(`Summary is ${s.length} chars; max 120. Put the long version in description.`);
  }
  return s;
}

// Artifacts live inside the "Me & My Work" project tree so they sit beside the
// numbered folders that already hold the rest of the work.
// KEEP IN SYNC with artifacts_dir() in src-tauri/src/main.rs — two processes
// write here (this MCP server and the Tauri app) and they must agree.
const ARTIFACTS_DIR_SEGMENTS = ['Documents', 'Claude', 'Projects', 'Me & My Work', '13. Artifacts'];

// A row with a file_name but no file_path points at nothing: the app shows it
// as "Lives: Nowhere", with no content to read, open or download. That happened
// because a create/update call could pass a fileName without htmlContent and the
// path was simply left null. If the named file is already sitting in the
// artifacts directory, link it instead of recording a name that leads nowhere.
function linkExistingArtifactFile(fileName: string | undefined): string | null {
  if (!fileName) return null;
  const candidate = join(process.env.HOME || '', ...ARTIFACTS_DIR_SEGMENTS, fileName);
  return existsSync(candidate) ? candidate : null;
}

function saveArtifactToDisk(id: string, fileName: string | undefined, htmlContent: string): string {
  const home = process.env.HOME || '';
  const dir = join(home, ...ARTIFACTS_DIR_SEGMENTS);
  mkdirSync(dir, { recursive: true });
  const filename = fileName || `${id}.html`;
  const filePath = join(dir, filename);
  writeFileSync(filePath, htmlContent, 'utf8');
  // Prove it landed. A row pointing at a file that was never written is the
  // same failure as no row at all, except it looks like a success.
  if (!existsSync(filePath) || statSync(filePath).size === 0) {
    throw new Error(`Wrote ${filePath} but it is missing or empty — the artifact was NOT saved.`);
  }
  return filePath;
}

// An artifact's content lives in one of two places and the caller should not
// have to know which: on disk at file_path (how work artifacts are stored), or
// in html_content (older rows, and the personal ones that keep a copy in the
// database). Disk wins when both exist, because that is the copy the app writes
// and the one update_artifact replaces.
function readArtifactContent(row: any): { html: string; source: 'disk' | 'database' } | null {
  const filePath: string | undefined = row.file_path || undefined;
  if (filePath && existsSync(filePath)) {
    try {
      return { html: readFileSync(filePath, 'utf8'), source: 'disk' };
    } catch {
      // Fall through to the database copy rather than failing the whole read.
    }
  }
  if (row.html_content) return { html: row.html_content, source: 'database' };
  return null;
}

// Readable text for an agent that wants to UNDERSTAND the artifact rather than
// edit it. Script and style blocks go first — in these pages they are layout
// and animation, never prose — then tags, then entities. Returning markup to a
// reasoning caller spends most of the tokens on class names.
function htmlToText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|h[1-6]|li|tr|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    // Entities, numeric first so &#8212; and &mdash; both come out as the dash
    // itself. These pages are full of them, and a stray "&mdash;" in the middle
    // of a sentence is the kind of thing a reader quietly reasons about.
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(nbsp|amp|lt|gt|quot|apos|mdash|ndash|hellip|rsquo|lsquo|rdquo|ldquo|times|middot|bull|deg|pound|euro|copy|trade|reg);/g,
      (_, e) => (({
        nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
        mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘',
        rdquo: '”', ldquo: '“', times: '×', middot: '·', bull: '•',
        deg: '°', pound: '£', euro: '€', copy: '©', trade: '™', reg: '®',
      } as Record<string, string>)[e] ?? ' '))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

function text(t: string) {
  return { content: [{ type: 'text' as const, text: t }] };
}

function today() {
  return new Date().toISOString().split('T')[0];
}

function tryParse(s: string) {
  try { return JSON.parse(s); } catch { return s; }
}

function extractVariables(prompt: string): string[] {
  const matches = prompt.match(/\{\{([^}]+)\}\}/g) || [];
  return [...new Set(matches.map((m) => m.slice(2, -2).trim()))];
}

// ─────────────────────────────────────────────
// SCHEMA MIGRATIONS
// ─────────────────────────────────────────────
async function ensureSchema() {
  try { await db.execute("ALTER TABLE product_knowledge ADD COLUMN editableContent TEXT"); } catch (_) {}
  try { await db.execute("ALTER TABLE product_knowledge ADD COLUMN collection TEXT"); } catch (_) {}
  // The MCP writes artifacts without the app necessarily having run, so it owns these too.
  try { await db.execute("ALTER TABLE saved_artifacts ADD COLUMN file_path TEXT"); } catch (_) {}
  try { await db.execute("ALTER TABLE saved_artifacts ADD COLUMN type TEXT"); } catch (_) {}
  try { await db.execute("ALTER TABLE saved_artifacts ADD COLUMN domain TEXT DEFAULT 'work'"); } catch (_) {}
  try { await db.execute("ALTER TABLE saved_artifacts ADD COLUMN topic TEXT"); } catch (_) {}
  try { await db.execute("ALTER TABLE saved_artifacts ADD COLUMN summary TEXT"); } catch (_) {}
}
await ensureSchema();

// ─────────────────────────────────────────────
// START
// ─────────────────────────────────────────────
const transport = new StdioServerTransport();
await server.connect(transport);
