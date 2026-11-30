// FILE: src/components/SignalsView.tsx
import React, { useState, useCallback, useRef } from "react";
import {
  Zap,
  RefreshCw,
  Settings,
  X,
  Send,
  CheckCheck,
  Trash2,
  Sparkles,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Plus,
} from "lucide-react";
import { useAppStore } from "@/domain/state";
import { generateId } from "@/domain/utils";
import { cn } from "@/domain/utils";
import type { Signal, SlackChannelConfig } from "@/domain/types";
import { GoogleGenerativeAI } from "@google/generative-ai";

const GEMINI_KEY = import.meta.env.VITE_GEMINI_API_KEY as string | undefined;
const SLACK_TOKEN = import.meta.env.VITE_SLACK_TOKEN as string | undefined;

// ─── Slack API helpers ────────────────────────────────────────────────────────

async function slackFetch(method: string, params: Record<string, string> = {}) {
  if (!SLACK_TOKEN) throw new Error("VITE_SLACK_TOKEN not set");
  const url = new URL(`https://slack.com/api/${method}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${SLACK_TOKEN}` },
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`Slack ${method} error: ${data.error}`);
  return data;
}

async function fetchChannelMessages(channelId: string, oldest?: string) {
  const params: Record<string, string> = { channel: channelId, limit: "50" };
  if (oldest) params.oldest = oldest;
  const data = await slackFetch("conversations.history", params);
  return (data.messages ?? []) as SlackMessage[];
}

async function fetchUserName(userId: string): Promise<string> {
  try {
    const data = await slackFetch("users.info", { user: userId });
    return data.user?.real_name || data.user?.name || userId;
  } catch {
    return userId;
  }
}

async function fetchPermalink(channelId: string, messageTs: string): Promise<string | undefined> {
  try {
    const data = await slackFetch("chat.getPermalink", { channel: channelId, message_ts: messageTs });
    return data.permalink;
  } catch {
    return undefined;
  }
}

interface SlackMessage {
  ts: string;
  user?: string;
  text?: string;
  subtype?: string;
}

// ─── Gemini draft helper ──────────────────────────────────────────────────────

async function generateDraft(messageText: string, channelName: string): Promise<string> {
  if (!GEMINI_KEY) throw new Error("VITE_GEMINI_API_KEY not set");
  const ai = new GoogleGenerativeAI(GEMINI_KEY);
  const model = ai.getGenerativeModel({ model: "gemini-2.0-flash" });
  const prompt = `You are helping draft a Slack reply. Channel: #${channelName}

Original message:
"${messageText}"

Write a concise, professional reply (2-4 sentences max). Be direct and helpful. No preamble.`;
  const result = await model.generateContent(prompt);
  return result.response.text().trim();
}

// ─── Channel Config Modal ─────────────────────────────────────────────────────

const ChannelConfigModal: React.FC<{
  configs: SlackChannelConfig[];
  onSave: (configs: SlackChannelConfig[]) => void;
  onClose: () => void;
}> = ({ configs, onSave, onClose }) => {
  const [local, setLocal] = useState<SlackChannelConfig[]>(configs);
  const [newId, setNewId] = useState("");
  const [newName, setNewName] = useState("");
  const [fetchingName, setFetchingName] = useState(false);

  const addChannel = () => {
    const id = newId.trim();
    if (!id || local.some((c) => c.id === id)) return;
    setLocal([...local, { id, name: newName.trim() || id, enabled: true }]);
    setNewId("");
    setNewName("");
  };

  const lookupName = async () => {
    if (!newId.trim() || !SLACK_TOKEN) return;
    setFetchingName(true);
    try {
      const data = await slackFetch("conversations.info", { channel: newId.trim() });
      setNewName(data.channel?.name ?? newId.trim());
    } catch {
      // keep whatever the user typed
    } finally {
      setFetchingName(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-2xl w-[480px] max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between p-5 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-800">Configure Slack Channels</h2>
          <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700 rounded">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {local.map((ch) => (
            <div key={ch.id} className="flex items-center gap-3 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50">
              <input
                type="checkbox"
                checked={ch.enabled}
                onChange={(e) =>
                  setLocal(local.map((c) => c.id === ch.id ? { ...c, enabled: e.target.checked } : c))
                }
                className="rounded"
              />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-slate-800">#{ch.name}</div>
                <div className="text-xs text-slate-400 font-mono">{ch.id}</div>
              </div>
              <button
                onClick={() => setLocal(local.filter((c) => c.id !== ch.id))}
                className="p-1 text-slate-300 hover:text-red-500 rounded"
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}

          {local.length === 0 && (
            <p className="text-sm text-slate-400 text-center py-4">No channels configured yet.</p>
          )}
        </div>

        <div className="p-4 border-t border-slate-100 space-y-2">
          <p className="text-xs text-slate-500 font-medium">Add channel by ID</p>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="C0123ABCD (channel ID)"
              value={newId}
              onChange={(e) => setNewId(e.target.value)}
              onBlur={lookupName}
              className="flex-1 text-sm px-3 py-1.5 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400"
            />
            <input
              type="text"
              placeholder={fetchingName ? "Looking up…" : "Display name"}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-36 text-sm px-3 py-1.5 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400"
            />
            <button
              onClick={addChannel}
              disabled={!newId.trim()}
              className="px-3 py-1.5 bg-amber-500 text-white text-sm rounded-lg hover:bg-amber-600 disabled:opacity-40"
            >
              <Plus size={15} />
            </button>
          </div>
          <p className="text-xs text-slate-400">Find the channel ID in Slack: right-click channel → View channel details → scroll to bottom.</p>
        </div>

        <div className="flex justify-end gap-2 p-4 border-t border-slate-200">
          <button onClick={onClose} className="px-4 py-1.5 text-sm text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50">
            Cancel
          </button>
          <button
            onClick={() => { onSave(local); onClose(); }}
            className="px-4 py-1.5 text-sm bg-amber-500 text-white rounded-lg hover:bg-amber-600"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
};

// ─── Signal Card ──────────────────────────────────────────────────────────────

const SignalCard: React.FC<{
  signal: Signal;
  onQueue: () => void;
  onDismiss: () => void;
  onDone: () => void;
  onDraft: () => void;
  onDeleteDraft: () => void;
  drafting: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
}> = ({ signal, onQueue, onDismiss, onDone, onDraft, onDeleteDraft, drafting, expanded, onToggleExpand }) => {
  const isQueued = signal.status === "queued";
  const isDone = signal.status === "done";

  return (
    <div
      className={cn(
        "rounded-xl border transition-all",
        isDone
          ? "border-slate-100 bg-slate-50 opacity-60"
          : isQueued
          ? "border-amber-200 bg-amber-50/50"
          : "border-slate-200 bg-white"
      )}
    >
      {/* Header */}
      <div className="flex items-start gap-3 p-4">
        <div className={cn(
          "mt-0.5 w-2 h-2 rounded-full shrink-0",
          isDone ? "bg-slate-300" : isQueued ? "bg-amber-400" : "bg-blue-500"
        )} />

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-medium text-slate-500">#{signal.channelName}</span>
            {signal.authorName && (
              <span className="text-xs text-slate-400">· {signal.authorName}</span>
            )}
            <span className="text-xs text-slate-300 ml-auto">
              {new Date(signal.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
            </span>
          </div>

          {/* Message text */}
          <p
            className={cn(
              "text-sm text-slate-700 leading-relaxed",
              !expanded && "line-clamp-2"
            )}
          >
            {signal.text || <span className="text-slate-400 italic">No message text</span>}
          </p>

          {signal.text && signal.text.length > 120 && (
            <button
              onClick={onToggleExpand}
              className="mt-1 text-xs text-slate-400 hover:text-slate-600 flex items-center gap-0.5"
            >
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {expanded ? "Less" : "More"}
            </button>
          )}

          {/* AI Draft */}
          {signal.aiDraft && (
            <div className="mt-3 p-3 bg-blue-50 border border-blue-100 rounded-lg">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium text-blue-600 flex items-center gap-1">
                  <Sparkles size={11} /> Draft reply
                </span>
                <button
                  onClick={onDeleteDraft}
                  className="text-xs text-blue-300 hover:text-blue-500"
                >
                  Clear
                </button>
              </div>
              <p className="text-sm text-blue-900 leading-relaxed">{signal.aiDraft}</p>
            </div>
          )}
        </div>
      </div>

      {/* Actions */}
      {!isDone && (
        <div className="flex items-center gap-2 px-4 pb-3 pt-0">
          {signal.permalink && (
            <a
              href={signal.permalink}
              target="_blank"
              rel="noopener noreferrer"
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-100"
              title="Open in Slack"
            >
              <ExternalLink size={14} />
            </a>
          )}

          {!signal.aiDraft && (
            <button
              onClick={onDraft}
              disabled={drafting || !signal.text}
              className="flex items-center gap-1 text-xs px-2.5 py-1 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-md border border-transparent hover:border-blue-200 disabled:opacity-40"
            >
              {drafting ? (
                <RefreshCw size={12} className="animate-spin" />
              ) : (
                <Sparkles size={12} />
              )}
              Draft
            </button>
          )}

          {!isQueued ? (
            <button
              onClick={onQueue}
              className="flex items-center gap-1 text-xs px-2.5 py-1 text-amber-600 hover:bg-amber-50 rounded-md border border-transparent hover:border-amber-200"
            >
              <Send size={12} /> Queue
            </button>
          ) : (
            <button
              onClick={onDone}
              className="flex items-center gap-1 text-xs px-2.5 py-1 text-green-600 hover:bg-green-50 rounded-md border border-transparent hover:border-green-200"
            >
              <CheckCheck size={12} /> Done
            </button>
          )}

          <button
            onClick={onDismiss}
            className="ml-auto flex items-center gap-1 text-xs px-2.5 py-1 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-md"
          >
            <X size={12} /> Dismiss
          </button>
        </div>
      )}

      {isDone && (
        <div className="px-4 pb-3 flex items-center gap-2">
          <span className="text-xs text-slate-400 flex items-center gap-1">
            <CheckCheck size={12} /> Done
          </span>
          <button
            onClick={onDismiss}
            className="ml-auto text-xs text-slate-300 hover:text-red-400"
          >
            Remove
          </button>
        </div>
      )}
    </div>
  );
};

// ─── Main SignalsView ─────────────────────────────────────────────────────────

type SignalsTab = "feed" | "queue";

export const SignalsView: React.FC = () => {
  const { signals, slackChannelConfigs, addSignal, updateSignal, deleteSignal, setSlackChannelConfigs } =
    useAppStore();

  const [tab, setTab] = useState<SignalsTab>("feed");
  const [showConfig, setShowConfig] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [draftingIds, setDraftingIds] = useState<Set<string>>(new Set());

  const hasToken = !!SLACK_TOKEN;
  const enabledChannels = slackChannelConfigs.filter((c) => c.enabled);

  // ── Pull from Slack ──────────────────────────────────────────────────────

  const pullFeed = useCallback(async () => {
    if (!hasToken || enabledChannels.length === 0) return;
    setLoading(true);
    setError(null);

    try {
      for (const ch of enabledChannels) {
        const messages = await fetchChannelMessages(ch.id);
        for (const msg of messages) {
          if (msg.subtype) continue; // skip bot/join messages
          if (!msg.user) continue;

          const id = `${ch.id}:${msg.ts}`;
          const existing = signals.find((s) => s.channelId === ch.id && s.messageTs === msg.ts);
          if (existing) continue;

          // Fetch author name and permalink in parallel
          const [authorName, permalink] = await Promise.all([
            fetchUserName(msg.user),
            fetchPermalink(ch.id, msg.ts),
          ]);

          addSignal({
            id,
            source: "slack",
            channelId: ch.id,
            channelName: ch.name,
            messageTs: msg.ts,
            authorId: msg.user,
            authorName,
            text: msg.text,
            permalink,
            status: "new",
            createdAt: new Date(parseFloat(msg.ts) * 1000).toISOString(),
          });
        }
      }
    } catch (e: any) {
      setError(e.message ?? "Failed to pull from Slack");
    } finally {
      setLoading(false);
    }
  }, [hasToken, enabledChannels, signals, addSignal]);

  // ── Draft reply ──────────────────────────────────────────────────────────

  const handleDraft = async (signal: Signal) => {
    if (!signal.text) return;
    setDraftingIds((s) => new Set(s).add(signal.id));
    try {
      const draft = await generateDraft(signal.text, signal.channelName);
      updateSignal(signal.id, { aiDraft: draft });
    } catch (e: any) {
      setError(e.message ?? "Failed to generate draft");
    } finally {
      setDraftingIds((s) => { const n = new Set(s); n.delete(signal.id); return n; });
    }
  };

  // ── Derived lists ────────────────────────────────────────────────────────

  const feedSignals = signals
    .filter((s) => s.status === "new" || s.status === "done")
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const queuedSignals = signals
    .filter((s) => s.status === "queued")
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const queueCount = queuedSignals.length;

  // ── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-full bg-white">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
        <div className="flex items-center gap-3">
          <Zap size={20} className="text-amber-500" />
          <h1 className="text-lg font-semibold text-slate-800">Signals</h1>
        </div>

        <div className="flex items-center gap-2">
          {!hasToken && (
            <span className="text-xs text-amber-600 bg-amber-50 border border-amber-200 px-2 py-1 rounded">
              Add VITE_SLACK_TOKEN to .env
            </span>
          )}
          <button
            onClick={pullFeed}
            disabled={loading || !hasToken || enabledChannels.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            Pull
          </button>
          <button
            onClick={() => setShowConfig(true)}
            className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg"
          >
            <Settings size={16} />
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 px-6 pt-3 border-b border-slate-100">
        {(["feed", "queue"] as SignalsTab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              "px-3 py-1.5 text-sm rounded-t-md capitalize transition-colors",
              tab === t
                ? "text-amber-600 border-b-2 border-amber-500 font-medium"
                : "text-slate-500 hover:text-slate-700"
            )}
          >
            {t === "queue" ? `Reply Queue${queueCount > 0 ? ` (${queueCount})` : ""}` : "Feed"}
          </button>
        ))}
      </div>

      {/* Error */}
      {error && (
        <div className="mx-6 mt-3 px-3 py-2 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600 flex items-center justify-between">
          {error}
          <button onClick={() => setError(null)}><X size={14} /></button>
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
        {tab === "feed" && (
          <>
            {enabledChannels.length === 0 && (
              <div className="text-center py-16 text-slate-400">
                <Zap size={32} className="mx-auto mb-3 text-amber-300" />
                <p className="text-sm font-medium mb-1">No channels configured</p>
                <p className="text-xs mb-4">Add Slack channels to start pulling signals.</p>
                <button
                  onClick={() => setShowConfig(true)}
                  className="text-xs px-3 py-1.5 bg-amber-500 text-white rounded-lg hover:bg-amber-600"
                >
                  Configure channels
                </button>
              </div>
            )}

            {enabledChannels.length > 0 && feedSignals.length === 0 && !loading && (
              <div className="text-center py-16 text-slate-400">
                <Zap size={32} className="mx-auto mb-3 text-amber-300" />
                <p className="text-sm font-medium mb-1">No signals yet</p>
                <p className="text-xs mb-4">Hit Pull to fetch the latest messages from your channels.</p>
                <button
                  onClick={pullFeed}
                  disabled={!hasToken}
                  className="text-xs px-3 py-1.5 bg-amber-500 text-white rounded-lg hover:bg-amber-600 disabled:opacity-40"
                >
                  Pull now
                </button>
              </div>
            )}

            {feedSignals.map((s) => (
              <SignalCard
                key={s.id}
                signal={s}
                expanded={expandedIds.has(s.id)}
                onToggleExpand={() =>
                  setExpandedIds((prev) => {
                    const n = new Set(prev);
                    n.has(s.id) ? n.delete(s.id) : n.add(s.id);
                    return n;
                  })
                }
                onQueue={() => updateSignal(s.id, { status: "queued" })}
                onDismiss={() => updateSignal(s.id, { status: "dismissed" })}
                onDone={() => updateSignal(s.id, { status: "done" })}
                onDraft={() => handleDraft(s)}
                onDeleteDraft={() => updateSignal(s.id, { aiDraft: undefined })}
                drafting={draftingIds.has(s.id)}
              />
            ))}
          </>
        )}

        {tab === "queue" && (
          <>
            {queuedSignals.length === 0 && (
              <div className="text-center py-16 text-slate-400">
                <Send size={32} className="mx-auto mb-3 text-slate-300" />
                <p className="text-sm font-medium mb-1">Reply queue is empty</p>
                <p className="text-xs">Queue messages from the Feed tab.</p>
              </div>
            )}

            {queuedSignals.map((s) => (
              <SignalCard
                key={s.id}
                signal={s}
                expanded={expandedIds.has(s.id)}
                onToggleExpand={() =>
                  setExpandedIds((prev) => {
                    const n = new Set(prev);
                    n.has(s.id) ? n.delete(s.id) : n.add(s.id);
                    return n;
                  })
                }
                onQueue={() => {}}
                onDismiss={() => updateSignal(s.id, { status: "dismissed" })}
                onDone={() => updateSignal(s.id, { status: "done" })}
                onDraft={() => handleDraft(s)}
                onDeleteDraft={() => updateSignal(s.id, { aiDraft: undefined })}
                drafting={draftingIds.has(s.id)}
              />
            ))}
          </>
        )}
      </div>

      {/* Channel Config Modal */}
      {showConfig && (
        <ChannelConfigModal
          configs={slackChannelConfigs}
          onSave={setSlackChannelConfigs}
          onClose={() => setShowConfig(false)}
        />
      )}
    </div>
  );
};
