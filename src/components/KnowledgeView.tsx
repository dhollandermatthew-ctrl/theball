import React, { useState, useMemo, useRef, useCallback, useEffect, Component } from 'react';
import { createPortal } from 'react-dom';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { cn } from '../domain/utils';

class KnowledgeErrorBoundary extends Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <div className="p-8 text-red-600 text-sm font-mono whitespace-pre-wrap">
          <strong>Knowledge view error:</strong>{'\n'}
          {(this.state.error as Error).message}{'\n\n'}
          {(this.state.error as Error).stack}
        </div>
      );
    }
    return this.props.children;
  }
}
import {
  Search, Upload, FileText, Plus, Trash2, X, Sparkles,
  ChevronLeft, ChevronRight, ChevronDown, BookOpen,
  Layers, Send, Loader2, Edit3, ArrowLeft, Mic, Download,
  Terminal, Zap, Copy, Check, Link2, Share2, Pin, PinOff, ClipboardCopy,
  RefreshCw, ExternalLink, Database, ShieldCheck, HardDrive, Lock, Star,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { open as shellOpen } from '@tauri-apps/plugin-shell';
import { Document, Page, pdfjs } from 'react-pdf';
pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;

import { useAppStore } from '@/domain/state';
import { ProductKnowledgeItem, KnowledgeCommand, UserCollection, SavedArtifact, ArtifactDomain, domainKeepsContentInDb } from '@/domain/types';
import { generateId } from '@/domain/utils';
import { extractText } from '@/domain/extractText';
import { formatFileSize, readKnowledgeFile, deleteKnowledgeFile, openKnowledgeFile, downloadFile, base64ToBlob } from '@/domain/fileStorage';
import { suggestTags } from '@/domain/ai/suggestTags';
import { askKnowledgeBase, KnowledgeAnswer } from '@/domain/ai/knowledgeAsk';
import { WysiwygEditor } from './WysiwygEditor';
import MDEditor from '@uiw/react-md-editor';
import { sharpenPlaybook } from '@/domain/ai/sharpenPlaybook';

// ── helpers ──────────────────────────────────────────────────────────────────

function stripHtml(html: string) {
  const d = document.createElement('div');
  d.innerHTML = html;
  return d.textContent || d.innerText || '';
}

function getCardPreview(item: ProductKnowledgeItem): string {
  // Prefer editableContent (Markdown field guides) — strip markdown syntax
  const md = item.editableContent || '';
  if (md) {
    const lines = md.split('\n')
      .map((l) =>
        l.replace(/^#{1,6}\s+/, '')       // strip headings
         .replace(/\*\*([^*]+)\*\*/g, '$1') // un-bold
         .replace(/[*_`~>|\\]/g, '')       // strip other md
         .replace(/\[([^\]]+)\]\([^)]+\)/, '$1') // un-link
         .trim()
      )
      .filter((l) => l.length > 25 && !l.toLowerCase().startsWith('use for:'));
    return lines.slice(0, 3).join(' ').substring(0, 200);
  }
  if (item.type === 'note') {
    return stripHtml(item.content || '').replace(/\s+/g, ' ').trim().substring(0, 200);
  }
  return (item.content || '').replace(/\s+/g, ' ').trim().substring(0, 200);
}

function getUseForLine(item: ProductKnowledgeItem): string | null {
  const md = item.editableContent || '';
  if (!md) return null;
  for (const line of md.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.toLowerCase().startsWith('use for:')) {
      return trimmed.substring('use for:'.length).trim();
    }
  }
  return null;
}

type DocBadgeConfig = { label: string; color: string; bg: string; border: string };

function getDocTypeBadge(item: ProductKnowledgeItem): DocBadgeConfig | null {
  const tags = item.tags || [];
  if (tags.includes('learning-log') || item.title.startsWith('Learning Log —') || item.collection === 'Learning Log') {
    return { label: 'Learning Log', color: 'text-amber-700', bg: 'bg-amber-50', border: 'border-amber-200' };
  }
  if (tags.includes('ai-context')) {
    return { label: 'AI Context', color: 'text-violet-700', bg: 'bg-violet-50', border: 'border-violet-200' };
  }
  if (tags.includes('raw-notes') || item.title.toLowerCase().includes('raw notes')) {
    return { label: 'Raw Notes', color: 'text-slate-600', bg: 'bg-slate-100', border: 'border-slate-300' };
  }
  if (item.type === 'document' && item.editableContent && !item.fileName) {
    return { label: 'Field Guide', color: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200' };
  }
  if (item.type === 'note') {
    return { label: 'Note', color: 'text-blue-600', bg: 'bg-blue-50', border: 'border-blue-200' };
  }
  return null;
}

function formatCardDate(iso: string): string {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

// Static color presets for user-defined collections (full tailwind classes for PurgeCSS safety)
const COLOR_PRESETS: Record<string, { border: string; badge: string; swatch: string }> = {
  blue:    { border: 'border-l-blue-400',    badge: 'bg-blue-50 text-blue-700 border-blue-200',         swatch: 'bg-blue-400' },
  emerald: { border: 'border-l-emerald-400', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', swatch: 'bg-emerald-400' },
  violet:  { border: 'border-l-violet-400',  badge: 'bg-violet-50 text-violet-700 border-violet-200',    swatch: 'bg-violet-400' },
  amber:   { border: 'border-l-amber-400',   badge: 'bg-amber-50 text-amber-700 border-amber-200',       swatch: 'bg-amber-400' },
  rose:    { border: 'border-l-rose-400',    badge: 'bg-rose-50 text-rose-700 border-rose-200',          swatch: 'bg-rose-400' },
  indigo:  { border: 'border-l-indigo-400',  badge: 'bg-indigo-50 text-indigo-700 border-indigo-200',    swatch: 'bg-indigo-400' },
  slate:   { border: 'border-l-slate-400',   badge: 'bg-slate-100 text-slate-600 border-slate-300',      swatch: 'bg-slate-400' },
};
const COLOR_NAMES = Object.keys(COLOR_PRESETS);

// ── file type helpers ─────────────────────────────────────────────────────────

function fileTypeInfo(fileType?: string, fileName?: string): { label: string; color: string; bg: string } {
  const ext = fileName?.split('.').pop()?.toLowerCase();
  if (fileType === 'application/pdf' || ext === 'pdf')
    return { label: 'PDF', color: 'text-red-600', bg: 'bg-red-50' };
  if (fileType?.includes('wordprocessingml') || ext === 'docx' || ext === 'doc')
    return { label: 'Word', color: 'text-blue-600', bg: 'bg-blue-50' };
  if (fileType?.includes('presentationml') || ext === 'pptx' || ext === 'ppt')
    return { label: 'PPT', color: 'text-orange-600', bg: 'bg-orange-50' };
  if (fileType?.includes('spreadsheet') || ext === 'xlsx' || ext === 'xls')
    return { label: 'Excel', color: 'text-green-600', bg: 'bg-green-50' };
  return { label: 'File', color: 'text-slate-600', bg: 'bg-slate-50' };
}

function FileTypeBadge({ fileType, fileName }: { fileType?: string; fileName?: string }) {
  const { label, color, bg } = fileTypeInfo(fileType, fileName);
  return (
    <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold ${color} ${bg}`}>
      {label}
    </span>
  );
}

function CollectionBadge({ collection, userCollections }: { collection?: string; userCollections: UserCollection[] }) {
  if (!collection) return null;
  const col = userCollections.find((c) => c.id === collection);
  if (!col) return null;
  const preset = COLOR_PRESETS[col.color] || COLOR_PRESETS.slate;
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${preset.badge}`}>
      {col.label}
    </span>
  );
}

// ── upload modal ──────────────────────────────────────────────────────────────

interface UploadModalProps {
  file: File;
  onSave: (title: string, collection: string | undefined, tags: string[]) => void;
  onCancel: () => void;
  extractedContent: string;
  userCollections: UserCollection[];
}

function UploadModal({ file, onSave, onCancel, extractedContent, userCollections }: UploadModalProps) {
  const [title, setTitle] = useState(file.name.replace(/\.[^.]+$/, ''));
  const [collection, setCollection] = useState<string>('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [loadingTags, setLoadingTags] = useState(false);

  useEffect(() => {
    setLoadingTags(true);
    suggestTags(file.name, extractedContent.substring(0, 2000))
      .then(setTags)
      .catch(() => {})
      .finally(() => setLoadingTags(false));
  }, []);

  const addTag = (t: string) => {
    const clean = t.trim().toLowerCase();
    if (clean && !tags.includes(clean)) setTags((prev) => [...prev, clean]);
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-2xl w-[480px] max-h-[90vh] overflow-y-auto">
        <div className="p-6 border-b border-slate-100">
          <h2 className="text-lg font-semibold text-slate-800">Add to Knowledge Base</h2>
          <p className="text-sm text-slate-500 mt-1 truncate">{file.name} · {formatFileSize(file.size)}</p>
        </div>

        <div className="p-6 space-y-5">
          {/* Title */}
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Title</label>
            <input
              autoFocus
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Collection */}
          {userCollections.length > 0 && (
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Collection</label>
              <div className="flex flex-wrap gap-2">
                {userCollections.map((c) => {
                  const preset = COLOR_PRESETS[c.color] || COLOR_PRESETS.slate;
                  const selected = collection === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setCollection(selected ? '' : c.id)}
                      className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm font-medium transition-all ${
                        selected ? `${preset.badge} border-2` : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <span className={`w-2 h-2 rounded-full ${preset.swatch}`} />
                      {c.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Tags */}
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5 flex items-center gap-2">
              Tags
              {loadingTags && <Loader2 size={12} className="animate-spin text-slate-400" />}
              {!loadingTags && tags.length > 0 && (
                <span className="text-xs text-slate-400 font-normal">AI suggested</span>
              )}
            </label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {tags.map((tag) => (
                <span key={tag} className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-100 text-slate-600 rounded-full text-xs">
                  {tag}
                  <button onClick={() => setTags(tags.filter((t) => t !== tag))} className="hover:text-red-500">
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
            <input
              type="text"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  addTag(tagInput);
                  setTagInput('');
                }
              }}
              placeholder="Add tag, press Enter…"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        <div className="p-6 pt-0 flex justify-end gap-2">
          <button onClick={onCancel} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
            Cancel
          </button>
          <button
            onClick={() => onSave(title.trim() || file.name, collection || undefined, tags)}
            disabled={!title.trim()}
            className="px-4 py-2 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 font-medium"
          >
            Save to Knowledge Base
          </button>
        </div>
      </div>
    </div>
  );
}

// ── note modal ────────────────────────────────────────────────────────────────

interface NoteModalProps {
  initial?: { title: string; content: string; tags: string[]; collection?: string };
  onSave: (title: string, content: string, tags: string[], collection?: string) => void;
  onCancel: () => void;
  userCollections: UserCollection[];
  isDocument?: boolean;
}

function NoteModal({ initial, onSave, onCancel, userCollections, isDocument }: NoteModalProps) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [content, setContent] = useState(initial?.content ?? '');
  const [collection, setCollection] = useState<string>(initial?.collection ?? '');
  const [tags, setTags] = useState<string[]>(initial?.tags ?? []);
  const [tagInput, setTagInput] = useState('');

  const addTag = (t: string) => {
    const clean = t.trim().toLowerCase();
    if (clean && !tags.includes(clean)) setTags((prev) => [...prev, clean]);
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div className="bg-white rounded-xl shadow-2xl w-[640px] max-h-[90vh] flex flex-col">
        <div className="p-6 border-b border-slate-100">
          <h2 className="text-lg font-semibold text-slate-800">{initial ? (isDocument ? 'Edit Document' : 'Edit Note') : 'New Note'}</h2>
        </div>

        <div className="p-6 flex-1 overflow-y-auto space-y-4">
          <input
            autoFocus
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Title"
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500"
          />

          {/* Collection */}
          {userCollections.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {userCollections.map((c) => {
                const preset = COLOR_PRESETS[c.color] || COLOR_PRESETS.slate;
                const selected = collection === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCollection(selected ? '' : c.id)}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-all ${
                      selected ? `${preset.badge} border-2` : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${preset.swatch}`} />
                    {c.label}
                  </button>
                );
              })}
            </div>
          )}

          <div className="border border-slate-200 rounded-lg overflow-hidden min-h-[200px]">
            <WysiwygEditor initialContent={content} onChange={setContent} onBlur={() => {}} />
          </div>

          {/* Tags */}
          <div>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {tags.map((tag) => (
                <span key={tag} className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-100 text-slate-600 rounded-full text-xs">
                  {tag}
                  <button onClick={() => setTags(tags.filter((t) => t !== tag))} className="hover:text-red-500"><X size={10} /></button>
                </span>
              ))}
            </div>
            <input
              type="text"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  addTag(tagInput);
                  setTagInput('');
                }
              }}
              placeholder="Add tag, press Enter…"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        <div className="p-6 pt-0 flex justify-end gap-2 border-t border-slate-100">
          <button onClick={onCancel} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">Cancel</button>
          <button
            onClick={() => onSave(title.trim(), content, tags, collection || undefined)}
            disabled={!title.trim()}
            className="px-4 py-2 text-sm rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 font-medium"
          >
            {isDocument ? 'Save Document' : 'Save Note'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── document editor modal (full-screen markdown) ─────────────────────────────

interface DocumentEditorModalProps {
  item: ProductKnowledgeItem;
  userCollections: UserCollection[];
  onSave: (updates: Partial<ProductKnowledgeItem>) => void;
  onDelete: () => void;
  onClose: () => void;
}

function DocumentEditorModal({ item, userCollections, onSave, onDelete, onClose }: DocumentEditorModalProps) {
  const [title, setTitle] = useState(item.title);
  const [content, setContent] = useState(item.editableContent || item.content || '');
  const [collection, setCollection] = useState(item.collection ?? '');
  const [tags, setTags] = useState<string[]>(item.tags || []);
  const [tagInput, setTagInput] = useState('');
  const [preview, setPreview] = useState<'edit' | 'live' | 'preview'>('live');
  const [sharpening, setSharpening] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  const handleSave = () => {
    onSave({ title, editableContent: content, collection: collection || undefined, tags });
  };

  const handleDownload = async () => {
    await invoke('save_to_downloads', { filename: `${slug}.md`, content });
  };

  const handleSharpen = async () => {
    if (sharpening || !content.trim()) return;
    setSharpening(true);
    try {
      const sharpened = await sharpenPlaybook(title, content);
      setContent(sharpened);
    } catch (e) {
      console.error('Sharpen failed:', e);
    } finally {
      setSharpening(false);
    }
  };

  const addTag = (t: string) => {
    const clean = t.trim().toLowerCase();
    if (clean && !tags.includes(clean)) setTags((prev) => [...prev, clean]);
  };

  return (
    <div className="fixed inset-0 z-[200] flex flex-col bg-slate-100">
      {/* Top bar */}
      <div className="flex items-center gap-3 px-5 py-3 bg-white border-b border-slate-200 shadow-sm shrink-0">
        <button
          onClick={() => { handleSave(); onClose(); }}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-slate-700 transition-colors text-xs font-medium shrink-0"
          title="Back"
        >
          <ArrowLeft size={14} /> Back
        </button>

        <div className="w-px h-5 bg-slate-200 shrink-0" />

        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="flex-1 bg-transparent text-base font-semibold text-slate-800 focus:outline-none placeholder:text-slate-300"
          placeholder="Untitled document"
        />

        {/* View toggle */}
        <div className="flex bg-slate-100 rounded-lg p-0.5 text-xs font-medium shrink-0">
          {(['edit', 'live', 'preview'] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => setPreview(mode)}
              className={`px-3 py-1 rounded-md transition-all ${
                preview === mode ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              {mode === 'live' ? 'Split' : mode === 'preview' ? 'Read' : 'Edit'}
            </button>
          ))}
        </div>

        <div className="w-px h-5 bg-slate-200 shrink-0" />

        <button
          onClick={handleSharpen}
          disabled={sharpening}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-violet-700 bg-violet-50 hover:bg-violet-100 border border-violet-200 disabled:opacity-50 transition-colors shrink-0"
          title="AI-restructure into a sharp field guide"
        >
          {sharpening
            ? <><Loader2 size={12} className="animate-spin" /> Sharpening…</>
            : <><Sparkles size={12} /> Sharpen</>
          }
        </button>

        <button
          onClick={handleDownload}
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors shrink-0"
          title="Download as .md"
        >
          <Download size={15} />
        </button>

        <button
          onClick={() => setConfirmDelete(true)}
          className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 transition-colors shrink-0"
          title="Delete"
        >
          <Trash2 size={15} />
        </button>

        <button
          onClick={handleSave}
          className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white transition-colors shrink-0 shadow-sm"
        >
          Save
        </button>
      </div>

      {/* Metadata bar */}
      <div className="flex items-center gap-3 px-5 py-1.5 bg-white border-b border-slate-100 shrink-0 overflow-x-auto">
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[10px] font-semibold tracking-wider uppercase text-slate-400">Collection</span>
          <button
            onClick={() => setCollection('')}
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors ${!collection ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-600 hover:bg-slate-100'}`}
          >
            None
          </button>
          {userCollections.map((c) => {
            const preset = COLOR_PRESETS[c.color] || COLOR_PRESETS.slate;
            return (
              <button
                key={c.id}
                onClick={() => setCollection(collection === c.id ? '' : c.id)}
                className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors ${
                  collection === c.id ? `${preset.badge} border` : 'text-slate-400 hover:text-slate-600 hover:bg-slate-100'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${preset.swatch}`} />
                {c.label}
              </button>
            );
          })}
        </div>
        <div className="w-px h-3.5 bg-slate-200 mx-0.5 shrink-0" />
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-semibold tracking-wider uppercase text-slate-400 shrink-0">Tags</span>
          {tags.map((tag) => (
            <span key={tag} className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-100 text-slate-600 rounded-full text-[11px] shrink-0">
              {tag}
              <button onClick={() => setTags(tags.filter((t) => t !== tag))} className="hover:text-red-500 ml-0.5"><X size={8} /></button>
            </span>
          ))}
          <input
            type="text"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(tagInput); setTagInput(''); }
            }}
            placeholder="+ add tag"
            className="bg-transparent text-[11px] text-slate-500 focus:outline-none placeholder:text-slate-300 w-20 min-w-0"
          />
        </div>
      </div>

      {/* Editor — paper feel on slate canvas */}
      <div className="flex-1 overflow-hidden flex flex-col" data-color-mode="light">
        <div className="flex-1 overflow-hidden">
          <MDEditor
            value={content}
            onChange={(val) => setContent(val ?? '')}
            preview={preview}
            height="100%"
            style={{ height: '100%', background: '#f1f5f9' }}
            visibleDragbar={false}
            hideToolbar={false}
          />
        </div>
      </div>

      {/* Footer hint */}
      <div className="flex items-center justify-between px-5 py-1.5 bg-white border-t border-slate-100 shrink-0">
        <p className="text-[10px] text-slate-400">
          /{slug}
        </p>
        <p className="text-[10px] text-slate-400">Markdown · syncs to Claude Code on save</p>
      </div>

      {/* Delete confirm */}
      {confirmDelete && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="bg-white border border-slate-200 rounded-xl shadow-2xl p-6 w-[320px]">
            <h2 className="text-sm font-semibold text-slate-800">Delete "{title}"?</h2>
            <p className="text-xs text-slate-500 mt-1">This cannot be undone.</p>
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setConfirmDelete(false)} className="px-4 py-2 text-xs rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">Cancel</button>
              <button onClick={() => { onDelete(); onClose(); }} className="px-4 py-2 text-xs rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium">Delete</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── reading mode ──────────────────────────────────────────────────────────────

interface ReadingModeProps {
  item: ProductKnowledgeItem;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

function ReadingMode({ item, onClose, onEdit, onDelete }: ReadingModeProps) {
  const userCollections = useAppStore((s) => s.userCollections);
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [fileObjectUrl, setFileObjectUrl] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const isPdf = item.fileType === 'application/pdf';
  const isDocument = item.type === 'document';
  const ftInfo = fileTypeInfo(item.fileType, item.fileName);

  // Load file bytes from disk (new items) or legacy base64 (old items)
  useEffect(() => {
    if (!isDocument) return;
    let revoke: string | null = null;

    async function load() {
      let blob: Blob | null = null;
      if (item.filePath) {
        try {
          const bytes = await readKnowledgeFile(item.filePath);
          blob = new Blob([bytes], { type: item.fileType || 'application/octet-stream' });
        } catch (e) {
          console.error('Failed to read knowledge file from disk:', e);
        }
      } else if (item.fileData && item.fileType) {
        blob = base64ToBlob(item.fileData, item.fileType);
      }
      if (blob) {
        revoke = URL.createObjectURL(blob);
        setFileObjectUrl(revoke);
      }
    }
    load();
    return () => { if (revoke) URL.revokeObjectURL(revoke); };
  }, [item.id, item.filePath, item.fileData]);

  const handleOpen = () => {
    if (item.filePath) {
      openKnowledgeFile(item.filePath);
    } else if (item.fileData && item.fileName && item.fileType) {
      downloadFile(item.fileData, item.fileName, item.fileType);
    }
  };

  return (
    <div className="fixed inset-0 z-[150] bg-white flex flex-col">
      {/* Toolbar */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-white">
        <div className="flex items-center gap-3">
          <button onClick={onClose} className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-500">
            <ArrowLeft size={18} />
          </button>
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-slate-800">{item.title}</h2>
              {isDocument && <FileTypeBadge fileType={item.fileType} fileName={item.fileName} />}
            </div>
            <div className="flex items-center gap-2">
              {item.collection && <CollectionBadge collection={item.collection} userCollections={userCollections} />}
              {item.fileName && (
                <span className="text-xs text-slate-400">{item.fileName}{item.fileSize ? ` · ${formatFileSize(item.fileSize)}` : ''}</span>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isDocument && (item.filePath || item.fileData) && (
            <button
              onClick={handleOpen}
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 font-medium"
            >
              <Download size={14} /> {item.filePath ? 'Open in app' : 'Download'}
            </button>
          )}
          {item.type === 'note' && (
            <button onClick={onEdit} className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
              <Edit3 size={14} /> Edit
            </button>
          )}
          <button onClick={() => setConfirmingDelete(true)} className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg border border-red-200 text-red-600 hover:bg-red-50">
            <Trash2 size={14} /> Delete
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        {isPdf && fileObjectUrl ? (
          <div className="flex flex-col items-center py-8 px-4">
            <Document
              file={fileObjectUrl}
              onLoadSuccess={({ numPages }) => setNumPages(numPages)}
              className="shadow-lg"
            >
              <Page pageNumber={currentPage} width={Math.min(window.innerWidth - 80, 800)} />
            </Document>
            {numPages > 1 && (
              <div className="flex items-center gap-4 mt-6">
                <button onClick={() => setCurrentPage((p) => Math.max(1, p - 1))} disabled={currentPage === 1} className="p-2 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50">
                  <ChevronLeft size={16} />
                </button>
                <span className="text-sm text-slate-600">{currentPage} / {numPages}</span>
                <button onClick={() => setCurrentPage((p) => Math.min(numPages, p + 1))} disabled={currentPage === numPages} className="p-2 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50">
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
          </div>
        ) : item.type === 'note' ? (
          <div className="max-w-3xl mx-auto py-10 px-8">
            <div className="prose prose-slate max-w-none" dangerouslySetInnerHTML={{ __html: item.content || '' }} />
          </div>
        ) : (
          // Non-PDF document: show file card + extracted text
          <div className="max-w-3xl mx-auto py-8 px-8">
            {(item.filePath || item.fileData) && (
              <div className={`flex items-center gap-4 p-4 rounded-xl border mb-8 ${ftInfo.bg} border-opacity-50`}>
                <div className={`p-3 rounded-lg bg-white shadow-sm ${ftInfo.color}`}>
                  <FileText size={24} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-slate-800 truncate">{item.fileName}</p>
                  <p className="text-sm text-slate-500">{ftInfo.label} document{item.fileSize ? ` · ${formatFileSize(item.fileSize)}` : ''}</p>
                  {item.filePath && <p className="text-xs text-slate-400 mt-0.5 truncate">{item.filePath}</p>}
                </div>
                <button
                  onClick={handleOpen}
                  className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-50 shadow-sm shrink-0"
                >
                  <Download size={14} /> {item.filePath ? 'Open in app' : 'Download original'}
                </button>
              </div>
            )}
            <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">Extracted text</div>
            <div className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">{item.content}</div>
          </div>
        )}
      </div>

      {confirmingDelete && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-2xl p-6 w-[320px]">
            <h2 className="text-base font-semibold text-slate-800">Delete this item?</h2>
            <p className="text-sm text-slate-500 mt-1">{item.title}</p>
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setConfirmingDelete(false)} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
                Cancel
              </button>
              <button onClick={onDelete} className="px-4 py-2 text-sm rounded-lg bg-red-600 text-white hover:bg-red-700 font-medium">
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── main view ─────────────────────────────────────────────────────────────────

// Personal is not a separate place any more — it is a filter on the Artifacts
// tab of the Library. It was always the same component with a prop; giving it
// its own sidebar entry implied a second library, which is not what two
// artifacts in a Career shelf are. `domain` is now only the STARTING position
// of that switch. Commands and documents have no domain, so
// that view shows artifacts alone.
interface KnowledgeViewProps {
  domain?: 'work' | 'personal';
  /** Open straight into this artifact's reader — set when a talk track's
   *  attached artifact is clicked from the Talk Tracks view. */
  openArtifactId?: string | null;
  onArtifactOpened?: () => void;
}

export const KnowledgeView: React.FC<KnowledgeViewProps> = ({ domain = 'work', openArtifactId, onArtifactOpened }) => (
  <KnowledgeErrorBoundary>
    <KnowledgeViewInner domain={domain} openArtifactId={openArtifactId} onArtifactOpened={onArtifactOpened} />
  </KnowledgeErrorBoundary>
);

const KnowledgeViewInner: React.FC<KnowledgeViewProps & { domain: 'work' | 'personal' }> = ({
  domain, openArtifactId, onArtifactOpened,
}) => {
  const productKnowledge = useAppStore((s) => s.productKnowledge);
  const addKnowledgeItem = useAppStore((s) => s.addKnowledgeItem);
  const updateKnowledgeItem = useAppStore((s) => s.updateKnowledgeItem);
  const deleteKnowledgeItem = useAppStore((s) => s.deleteKnowledgeItem);

  const knowledgeCommands = useAppStore((s) => s.knowledgeCommands);
  const addKnowledgeCommand = useAppStore((s) => s.addKnowledgeCommand);
  const updateKnowledgeCommand = useAppStore((s) => s.updateKnowledgeCommand);
  const deleteKnowledgeCommand = useAppStore((s) => s.deleteKnowledgeCommand);

  const userCollections = useAppStore((s) => s.userCollections);
  const addUserCollection = useAppStore((s) => s.addUserCollection);
  const deleteUserCollection = useAppStore((s) => s.deleteUserCollection);

  const savedArtifacts = useAppStore((s) => s.savedArtifacts);
  const addSavedArtifact = useAppStore((s) => s.addSavedArtifact);
  const updateSavedArtifact = useAppStore((s) => s.updateSavedArtifact);
  const touchArtifactViewed = useAppStore((s) => s.touchArtifactViewed);
  // A talk track's attached artifact was clicked. Talk Tracks is its own view,
  // so this arrives from App, not from inside Library.
  useEffect(() => {
    if (!openArtifactId) return;
    setActiveTab('created');
    touchArtifactViewed(openArtifactId);
  }, [openArtifactId, touchArtifactViewed]);
  const deleteSavedArtifact = useAppStore((s) => s.deleteSavedArtifact);

  // There is one library. Work and personal used to be two views behind a
  // switch, which meant every artifact had a second place it could be hiding
  // and no way to tell which without clicking. `domain` still decides where an
  // artifact's CONTENT lives (see domainKeepsContentInDb) — it just no longer
  // decides whether you can see the thing at all.

  // Shelves already in use, busiest first — offered in the modal so filing an
  // artifact is picking an existing shelf, not retyping its name.
  const knownTopics = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of savedArtifacts) {
      const t = (a.topic || '').trim();
      if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([t]) => t);
  }, [savedArtifacts]);
  const [activeTab, setActiveTab] = useState<'documents' | 'commands' | 'created'>(
    domain === 'personal' ? 'created' : 'commands',
  );
  const [showAddArtifactModal, setShowAddArtifactModal] = useState(false);
  const [editingArtifact, setEditingArtifact] = useState<SavedArtifact | null>(null);
  const [replacingArtifact, setReplacingArtifact] = useState<SavedArtifact | null>(null);
  const replaceFileInputRef = useRef<HTMLInputElement>(null);
  const [showCommandModal, setShowCommandModal] = useState(false);
  const [editingCommand, setEditingCommand] = useState<KnowledgeCommand | null>(null);
  const [runningCommand, setRunningCommand] = useState<KnowledgeCommand | null>(null);
  const [pendingDeleteCommandId, setPendingDeleteCommandId] = useState<string | null>(null);

  const [activeCollection, setActiveCollection] = useState<string | 'all'>('all');

  // New collection inline creation
  const [showNewCollection, setShowNewCollection] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [newColColor, setNewColColor] = useState('blue');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);

  // Upload flow
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingContent, setPendingContent] = useState('');
  const [isExtracting, setIsExtracting] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Note flow
  const [showNoteModal, setShowNoteModal] = useState(false);
  const [editingItem, setEditingItem] = useState<ProductKnowledgeItem | null>(null);

  // Document editor (full-screen markdown)
  const [editingDocument, setEditingDocument] = useState<ProductKnowledgeItem | null>(null);

  // Reading mode (legacy — only used for notes that haven't switched yet)
  const [readingItem, setReadingItem] = useState<ProductKnowledgeItem | null>(null);

  // AI ask
  const [question, setQuestion] = useState('');
  const [isAsking, setIsAsking] = useState(false);
  const [answer, setAnswer] = useState<KnowledgeAnswer | null>(null);
  const questionRef = useRef<HTMLInputElement>(null);

  // Mic / speech-to-text
  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef<any>(null);

  const handleMic = useCallback(() => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return;
    if (isListening) {
      recognitionRef.current?.stop();
      return;
    }
    const rec = new SR();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onstart = () => setIsListening(true);
    rec.onend = () => setIsListening(false);
    rec.onerror = () => setIsListening(false);
    rec.onresult = (e: any) => {
      const transcript = e.results[0][0].transcript;
      setQuestion((prev) => (prev ? prev + ' ' + transcript : transcript));
      questionRef.current?.focus();
    };
    recognitionRef.current = rec;
    rec.start();
  }, [isListening]);

  // Delete confirmation (no confirm() — Tauri blocks it)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  // ── filtered items ──
  const filtered = productKnowledge.filter((item) => {
    if (activeCollection !== 'all' && item.collection !== activeCollection) return false;
    if (selectedTags.length > 0 && !selectedTags.every((t) => item.tags?.includes(t))) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return (
        item.title.toLowerCase().includes(q) ||
        (item.content && item.content.toLowerCase().includes(q)) ||
        (item.tags && item.tags.some((t) => t.toLowerCase().includes(q)))
      );
    }
    return true;
  });

  const allTags = Array.from(new Set(productKnowledge.flatMap((i) => i.tags || []))).sort();

  const countFor = (col: string) => productKnowledge.filter((i) => i.collection === col).length;

  // ── drag & drop ──
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) setIsDragOver(false);
  }, []);

  const processFile = useCallback(async (file: File) => {
    setIsExtracting(true);
    try {
      const text = await extractText(file);
      setPendingContent(text);
      setPendingFile(file);
    } catch {
      setPendingContent('');
      setPendingFile(file);
    } finally {
      setIsExtracting(false);
    }
  }, []);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) await processFile(file);
  }, [processFile]);

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) await processFile(file);
    e.target.value = '';
  }, [processFile]);

  // ── save uploaded doc — extract text only, no binary storage ──
  const handleUploadSave = (title: string, collection: string | undefined, tags: string[]) => {
    if (!pendingFile) return;
    const item: ProductKnowledgeItem = {
      id: generateId(),
      title,
      type: 'document',
      content: pendingContent,
      fileName: pendingFile.name,
      fileType: pendingFile.type,
      fileSize: pendingFile.size,
      tags,
      collection,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    addKnowledgeItem(item);
    setPendingFile(null);
    setPendingContent('');
  };

  // ── save note/document ──
  const handleNoteSave = (title: string, content: string, tags: string[], collection?: string) => {
    if (editingItem) {
      const updates = editingItem.type === 'document'
        ? { title, editableContent: content, tags, collection }
        : { title, content, tags, collection };
      updateKnowledgeItem(editingItem.id, updates);
      setEditingItem(null);
    } else {
      addKnowledgeItem({
        id: generateId(),
        title,
        type: 'note',
        content,
        tags,
        collection,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
    setShowNoteModal(false);
  };

  // ── delete ──
  const handleDelete = (id: string) => setPendingDeleteId(id);
  const confirmDelete = () => {
    if (!pendingDeleteId) return;
    const item = productKnowledge.find((i) => i.id === pendingDeleteId);
    if (item?.filePath) {
      deleteKnowledgeFile(item.filePath).catch(() => {});
    }
    deleteKnowledgeItem(pendingDeleteId);
    if (readingItem?.id === pendingDeleteId) setReadingItem(null);
    setPendingDeleteId(null);
  };

  const confirmDeleteCommand = () => {
    if (!pendingDeleteCommandId) return;
    deleteKnowledgeCommand(pendingDeleteCommandId);
    setPendingDeleteCommandId(null);
  };

  // ── AI ask ──
  const handleAsk = async () => {
    if (!question.trim() || isAsking) return;
    setIsAsking(true);
    setAnswer(null);
    try {
      const result = await askKnowledgeBase(question, productKnowledge);
      setAnswer(result);
    } catch (err) {
      setAnswer({ answer: 'Something went wrong. Please try again.', citations: [] });
    } finally {
      setIsAsking(false);
    }
  };

  // ── reading mode editing ──
  const handleReadingEdit = () => {
    if (!readingItem) return;
    setEditingItem(readingItem);
    setShowNoteModal(true);
  };

  if (readingItem) {
    return (
      <ReadingMode
        item={readingItem}
        onClose={() => setReadingItem(null)}
        onEdit={handleReadingEdit}
        onDelete={() => handleDelete(readingItem.id)}
      />
    );
  }

  return (
    <div
      className={`flex h-full relative ${isDragOver ? 'ring-2 ring-inset ring-blue-400' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag overlay */}
      {isDragOver && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-blue-50/90 border-2 border-dashed border-blue-400 rounded-lg pointer-events-none">
          <div className="text-center">
            <Upload size={40} className="mx-auto text-blue-500 mb-2" />
            <p className="text-lg font-semibold text-blue-700">Drop to add to Knowledge Base</p>
          </div>
        </div>
      )}

      {/* Extracting overlay */}
      {isExtracting && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-white/80">
          <div className="flex items-center gap-3 text-slate-600">
            <Loader2 size={20} className="animate-spin" />
            <span className="text-sm font-medium">Extracting document text…</span>
          </div>
        </div>
      )}

      {/* Collections sidebar — kept mounted to avoid layout shift; collapses on commands tab */}
      <div className={`shrink-0 bg-slate-50 border-r border-slate-200 flex flex-col overflow-hidden transition-[width,padding] duration-200 ${activeTab === 'documents' ? 'w-52 p-3 gap-1' : 'w-0 p-0 border-r-0'}`}>
        <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider px-2 mb-1">Collections</p>

        <button
          onClick={() => setActiveCollection('all')}
          className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors ${
            activeCollection === 'all'
              ? 'bg-white text-slate-900 shadow-sm border border-slate-200 font-medium'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span className="flex items-center gap-2"><Layers size={14} />All</span>
          <span className="text-xs text-slate-400">{productKnowledge.length}</span>
        </button>

        {userCollections.map((c) => {
          const preset = COLOR_PRESETS[c.color] || COLOR_PRESETS.slate;
          const count = countFor(c.id);
          const active = activeCollection === c.id;
          return (
            <button
              key={c.id}
              onClick={() => setActiveCollection(c.id)}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors ${
                active
                  ? 'bg-white text-slate-900 shadow-sm border border-slate-200 font-medium'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <span className="flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full shrink-0 ${preset.swatch}`} />
                {c.label}
              </span>
              <span className="text-xs text-slate-400">{count}</span>
            </button>
          );
        })}

        {/* Inline new-collection form */}
        {showNewCollection ? (
          <div className="mt-1 p-2 bg-white border border-slate-200 rounded-lg space-y-2">
            <input
              autoFocus
              type="text"
              value={newColName}
              onChange={(e) => setNewColName(e.target.value)}
              placeholder="Collection name"
              className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newColName.trim()) {
                  addUserCollection({ id: generateId(), label: newColName.trim(), color: newColColor });
                  setNewColName('');
                  setNewColColor('blue');
                  setShowNewCollection(false);
                } else if (e.key === 'Escape') {
                  setShowNewCollection(false);
                }
              }}
            />
            <div className="flex gap-1.5 flex-wrap">
              {COLOR_NAMES.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setNewColColor(name)}
                  className={`w-4 h-4 rounded-full ${COLOR_PRESETS[name].swatch} ${newColColor === name ? 'ring-2 ring-offset-1 ring-slate-500' : ''}`}
                />
              ))}
            </div>
            <div className="flex gap-1">
              <button
                onClick={() => {
                  if (newColName.trim()) {
                    addUserCollection({ id: generateId(), label: newColName.trim(), color: newColColor });
                    setNewColName('');
                    setNewColColor('blue');
                    setShowNewCollection(false);
                  }
                }}
                className="flex-1 py-1 text-xs bg-blue-600 text-white rounded hover:bg-blue-700"
              >
                Add
              </button>
              <button
                onClick={() => setShowNewCollection(false)}
                className="px-2 py-1 text-xs border border-slate-200 text-slate-500 rounded hover:bg-slate-50"
              >
                <X size={10} />
              </button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setShowNewCollection(true)}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
          >
            <Plus size={12} /> New collection
          </button>
        )}

        <div className="mt-auto pt-3 border-t border-slate-200 space-y-1">
          <button
            onClick={() => setShowNoteModal(true)}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100 transition-colors"
          >
            <Plus size={14} /> New Note
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100 transition-colors"
          >
            <Upload size={14} /> Upload File
          </button>
        </div>
      </div>

      {/* Main content */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 pt-6 pb-4 border-b border-slate-100">
          <div className="flex items-center justify-between mb-4">
            <h1 className="text-2xl font-bold text-slate-800">Library</h1>
            <div className="flex gap-1 bg-slate-100 rounded-lg p-1">
              <button
                onClick={() => setActiveTab('documents')}
                className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
                  activeTab === 'documents' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                Documents{productKnowledge.length > 0 ? ` (${productKnowledge.length})` : ''}
              </button>
              <button
                onClick={() => setActiveTab('commands')}
                className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
                  activeTab === 'commands' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                Commands{knowledgeCommands.length > 0 ? ` (${knowledgeCommands.length})` : ''}
              </button>
              <button
                onClick={() => setActiveTab('created')}
                className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${
                  activeTab === 'created' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                Artifacts{savedArtifacts.length > 0 ? ` (${savedArtifacts.length})` : ''}
              </button>
            </div>
          </div>

          {/* Documents-only: AI Ask bar + search */}
          {activeTab === 'documents' && <>
            <div className="relative">
              <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-4 py-3 shadow-sm focus-within:ring-2 focus-within:ring-blue-500 focus-within:border-blue-400">
                <Sparkles size={16} className="text-violet-500 shrink-0" />
                <input
                  ref={questionRef}
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAsk()}
                  placeholder="Ask your knowledge base anything…"
                  className="flex-1 text-sm bg-transparent focus:outline-none text-slate-700 placeholder:text-slate-400"
                />
                {answer && (
                  <button onClick={() => { setAnswer(null); setQuestion(''); }} className="text-slate-400 hover:text-slate-600 shrink-0">
                    <X size={14} />
                  </button>
                )}
                <button
                  onClick={handleMic}
                  title={isListening ? 'Stop listening' : 'Speak your question'}
                  className={`shrink-0 p-1.5 rounded-lg transition-colors ${
                    isListening ? 'bg-red-100 text-red-500 animate-pulse' : 'text-slate-400 hover:text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Mic size={15} />
                </button>
                <button
                  onClick={handleAsk}
                  disabled={!question.trim() || isAsking}
                  className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-violet-600 text-white rounded-lg text-xs font-medium hover:bg-violet-700 disabled:opacity-40 transition-colors"
                >
                  {isAsking ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
                  Ask
                </button>
              </div>
            </div>

            {answer && (
              <div className="mt-3 bg-violet-50 border border-violet-200 rounded-xl p-4">
                <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">{answer.answer}</p>
                {answer.citations.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-violet-200">
                    <p className="text-xs font-semibold text-violet-600 mb-2">Sources</p>
                    <div className="flex flex-wrap gap-2">
                      {answer.citations.map((c) => (
                        <button
                          key={c.id}
                          onClick={() => {
                            const item = productKnowledge.find((i) => i.id === c.id);
                            if (!item) return;
                            if (item.type === 'document') setEditingDocument(item);
                            else { setEditingItem(item); setShowNoteModal(true); }
                          }}
                          className="flex items-center gap-1.5 px-2.5 py-1 bg-white border border-violet-200 text-violet-700 rounded-full text-xs hover:bg-violet-100 transition-colors"
                        >
                          <FileText size={10} />
                          {c.title}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="mt-3 flex items-center gap-2 flex-wrap">
              <div className="relative flex-1 min-w-[200px] max-w-xs">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search…"
                  className="w-full pl-8 pr-3 py-1.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {allTags.slice(0, 12).map((tag) => (
                  <button
                    key={tag}
                    onClick={() =>
                      setSelectedTags((prev) =>
                        prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
                      )
                    }
                    className={`px-2 py-0.5 rounded-full text-xs border transition-colors ${
                      selectedTags.includes(tag)
                        ? 'bg-slate-800 text-white border-slate-800'
                        : 'bg-white text-slate-600 border-slate-200 hover:border-slate-400'
                    }`}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>
          </>}
        </div>

        {/* Content area */}
        <div className="flex-1 overflow-y-auto p-6">
          {activeTab === 'created' ? (
            <>
            <ArtifactsPanel
              artifacts={savedArtifacts}
              openArtifactId={openArtifactId}
              onOpened={() => onArtifactOpened?.()}
              onAdd={() => { setEditingArtifact(null); setShowAddArtifactModal(true); }}
              onEdit={(a) => { setEditingArtifact(a); setShowAddArtifactModal(true); }}
              onDelete={(id) => deleteSavedArtifact(id)}
              onReplace={(a) => { setReplacingArtifact(a); replaceFileInputRef.current?.click(); }}
              onView={(id) => touchArtifactViewed(id)}
              onUpdate={(id, updates) => updateSavedArtifact(id, updates)}
            />
            </>
          ) : activeTab === 'commands' ? (
            <CommandsPanel
              commands={knowledgeCommands}
              documents={productKnowledge}
              onNew={() => { setEditingCommand(null); setShowCommandModal(true); }}
              onEdit={(cmd) => { setEditingCommand(cmd); setShowCommandModal(true); }}
              onRun={(cmd) => setRunningCommand(cmd)}
              onDelete={(id) => setPendingDeleteCommandId(id)}
              onDuplicate={(cmd) => {
                const now = new Date().toISOString();
                addKnowledgeCommand({
                  id: generateId(),
                  name: cmd.name + ' (copy)',
                  description: cmd.description,
                  prompt: cmd.prompt,
                  linkedDocumentIds: [...cmd.linkedDocumentIds],
                  createdAt: now,
                  updatedAt: now,
                });
              }}
            />
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center">
              <BookOpen size={40} className="text-slate-300 mb-3" />
              <p className="text-slate-500 font-medium">
                {productKnowledge.length === 0 ? 'Your knowledge base is empty' : 'No items match your filters'}
              </p>
              <p className="text-slate-400 text-sm mt-1">
                {productKnowledge.length === 0 && 'Drag a document here or create a note to get started'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filtered.map((item) => (
                <KnowledgeCard
                  key={item.id}
                  item={item}
                  userCollections={userCollections}
                  onClick={() => {
                    if (item.type === 'document') {
                      setEditingDocument(item);
                    } else {
                      setEditingItem(item);
                      setShowNoteModal(true);
                    }
                  }}
                  onDelete={() => handleDelete(item.id)}
                  onEdit={() => {
                    if (item.type === 'document') {
                      setEditingDocument(item);
                    } else {
                      setEditingItem(item);
                      setShowNoteModal(true);
                    }
                  }}
                  onCollectionChange={(col) => updateKnowledgeItem(item.id, { collection: col })}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Document editor (full-screen markdown) */}
      {editingDocument && (
        <DocumentEditorModal
          item={editingDocument}
          userCollections={userCollections}
          onSave={(updates) => updateKnowledgeItem(editingDocument.id, updates)}
          onDelete={() => {
            deleteKnowledgeItem(editingDocument.id);
            setEditingDocument(null);
          }}
          onClose={() => setEditingDocument(null)}
        />
      )}

      {/* Modals */}
      {pendingFile && (
        <UploadModal
          file={pendingFile}
          extractedContent={pendingContent}
          userCollections={userCollections}
          onSave={handleUploadSave}
          onCancel={() => { setPendingFile(null); setPendingContent(''); }}
        />
      )}

      {(showNoteModal || editingItem) && (
        <NoteModal
          initial={editingItem ? {
            title: editingItem.title,
            content: editingItem.editableContent || editingItem.content || '',
            tags: editingItem.tags || [],
            collection: editingItem.collection,
          } : undefined}
          isDocument={editingItem?.type === 'document'}
          userCollections={userCollections}
          onSave={handleNoteSave}
          onCancel={() => { setShowNoteModal(false); setEditingItem(null); }}
        />
      )}

      {pendingDeleteId && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-2xl p-6 w-[320px]">
            <h2 className="text-base font-semibold text-slate-800">Delete this item?</h2>
            <p className="text-sm text-slate-500 mt-1">
              {productKnowledge.find(i => i.id === pendingDeleteId)?.title}
            </p>
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setPendingDeleteId(null)} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
                Cancel
              </button>
              <button onClick={confirmDelete} className="px-4 py-2 text-sm rounded-lg bg-red-600 text-white hover:bg-red-700 font-medium">
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDeleteCommandId && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-2xl p-6 w-[320px]">
            <h2 className="text-base font-semibold text-slate-800">Delete this command?</h2>
            <p className="text-sm text-slate-500 mt-1">
              {knowledgeCommands.find(c => c.id === pendingDeleteCommandId)?.name}
            </p>
            <div className="flex justify-end gap-2 mt-5">
              <button onClick={() => setPendingDeleteCommandId(null)} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
                Cancel
              </button>
              <button onClick={confirmDeleteCommand} className="px-4 py-2 text-sm rounded-lg bg-red-600 text-white hover:bg-red-700 font-medium">
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {showCommandModal && (
        <CommandModal
          initial={editingCommand}
          documents={productKnowledge}
          onSave={(data) => {
            const now = new Date().toISOString();
            if (editingCommand) {
              updateKnowledgeCommand(editingCommand.id, { ...data, updatedAt: now });
            } else {
              addKnowledgeCommand({ id: generateId(), ...data, createdAt: now, updatedAt: now });
            }
            const slug = data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
            const content = data.description ? `${data.description}\n\n${data.prompt}` : data.prompt;
            invoke('write_claude_command', { filename: `${slug}.md`, content }).catch(() => {});
            setShowCommandModal(false);
            setEditingCommand(null);
          }}
          onCancel={() => { setShowCommandModal(false); setEditingCommand(null); }}
        />
      )}

      {runningCommand && (
        <RunCommandModal
          command={runningCommand}
          documents={productKnowledge}
          onClose={() => setRunningCommand(null)}
          onUpdateLinkedDocs={(ids) => updateKnowledgeCommand(runningCommand.id, { linkedDocumentIds: ids })}
        />
      )}

      {showAddArtifactModal && (
        <ArtifactModal
          initial={editingArtifact}
          knownTopics={knownTopics}
          defaultDomain={domain}
          onSave={(data) => {
            if (editingArtifact) {
              updateSavedArtifact(editingArtifact.id, data);
            } else {
              addSavedArtifact({ id: generateId(), ...data, createdAt: new Date().toISOString() });
            }
            setShowAddArtifactModal(false);
            setEditingArtifact(null);
          }}
          onCancel={() => { setShowAddArtifactModal(false); setEditingArtifact(null); }}
        />
      )}

      {/* Hidden file input for replacing an artifact's HTML */}
      <input
        ref={replaceFileInputRef}
        type="file"
        accept=".html"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file || !replacingArtifact) return;
          const reader = new FileReader();
          reader.onload = (ev) => {
            updateSavedArtifact(replacingArtifact.id, {
              fileName: file.name,
              updatedAt: new Date().toISOString(),
            });
            setReplacingArtifact(null);
          };
          reader.readAsText(file);
          // Reset so same file can be re-selected
          e.target.value = '';
        }}
      />

      <input ref={fileInputRef} type="file" className="hidden" onChange={handleFileChange}
        accept=".pdf,.doc,.docx,.ppt,.pptx,.txt,.md" />
    </div>
  );
};

// ── card ──────────────────────────────────────────────────────────────────────

function KnowledgeCard({
  item,
  onClick,
  onDelete,
  onEdit,
  onCollectionChange,
  userCollections,
}: {
  item: ProductKnowledgeItem;
  onClick: () => void;
  onDelete: () => void;
  onEdit: () => void;
  onCollectionChange: (col: string | undefined) => void;
  userCollections: UserCollection[];
}) {
  const [showCollectionPicker, setShowCollectionPicker] = useState(false);
  const [pickerStyle, setPickerStyle] = useState<React.CSSProperties>({});
  const colBtnRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  const openPicker = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (!colBtnRef.current) return;
    const rect = colBtnRef.current.getBoundingClientRect();
    setPickerStyle({ position: 'fixed', top: rect.bottom + 4, left: rect.left, zIndex: 9999 });
    setShowCollectionPicker((v) => !v);
  }, []);

  useEffect(() => {
    if (!showCollectionPicker) return;
    const handler = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node) &&
          colBtnRef.current && !colBtnRef.current.contains(e.target as Node)) {
        setShowCollectionPicker(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showCollectionPicker]);

  const preview = getCardPreview(item);
  const useFor = getUseForLine(item);
  const docBadge = getDocTypeBadge(item);

  const colEntry = item.collection ? userCollections.find((c) => c.id === item.collection) : undefined;
  const accentColor = colEntry
    ? (COLOR_PRESETS[colEntry.color] || COLOR_PRESETS.slate).border
    : 'border-l-slate-200';

  const hasFile = item.type === 'document' && (item.filePath || item.fileData);

  return (
    <div
      className={`group bg-white border border-slate-200 border-l-4 ${accentColor} rounded-xl cursor-pointer hover:shadow-md hover:border-slate-300 transition-all relative flex flex-col overflow-hidden`}
      onClick={onClick}
    >
      {/* Hover actions */}
      <div className="absolute top-3 right-3 flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity z-10" onClick={(e) => e.stopPropagation()}>
        {hasFile && (
          <button
            onClick={() => item.filePath
              ? openKnowledgeFile(item.filePath)
              : downloadFile(item.fileData!, item.fileName!, item.fileType!)
            }
            title={item.filePath ? 'Open in native app' : 'Download original file'}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <Download size={13} />
          </button>
        )}
        <button onClick={onDelete} className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50">
          <Trash2 size={13} />
        </button>
      </div>

      {/* Main content */}
      <div className="p-4 flex flex-col gap-2.5 flex-1">
        {/* Badge row */}
        <div className="flex items-center gap-1.5 flex-wrap pr-10">
          {docBadge && (
            <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold border ${docBadge.color} ${docBadge.bg} ${docBadge.border}`}>
              {docBadge.label}
            </span>
          )}
          {item.type === 'document' && item.fileName && (
            <FileTypeBadge fileType={item.fileType} fileName={item.fileName} />
          )}
          <button ref={colBtnRef} onClick={openPicker} title={item.collection ? 'Change collection' : 'Add to collection'} className="shrink-0">
            {item.collection
              ? <CollectionBadge collection={item.collection} userCollections={userCollections} />
              : <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium border border-dashed border-slate-200 text-slate-400 hover:border-slate-400 hover:text-slate-500 transition-colors">+ collection</span>
            }
          </button>
        </div>

        {/* Title */}
        <h3 className="text-sm font-semibold text-slate-800 leading-snug line-clamp-2">{item.title}</h3>

        {/* Use for chips / preview text */}
        {useFor ? (
          <div className="flex flex-wrap gap-1.5 flex-1">
            {splitUseForChips(useFor).map((chip) => (
              <span key={chip} className="px-2.5 py-1 bg-slate-50 border border-slate-200 text-slate-600 rounded-lg text-[11px] font-medium whitespace-nowrap leading-none">
                {chip}
              </span>
            ))}
          </div>
        ) : preview ? (
          <p className="text-xs text-slate-500 leading-relaxed line-clamp-3 flex-1">{preview}</p>
        ) : (
          <div className="flex-1" />
        )}
      </div>

      {/* Footer strip */}
      <div className="flex items-center justify-between gap-2 px-4 py-2 bg-slate-50 border-t border-slate-100" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap gap-1 items-center min-w-0">
          {(item.tags || []).filter(t => t !== 'ai-context' && t !== 'raw-notes').slice(0, 2).map((tag) => (
            <span key={tag} className="px-1.5 py-0.5 bg-white border border-slate-200 text-slate-500 rounded-full text-[10px]">{tag}</span>
          ))}
          {(item.tags || []).filter(t => t !== 'ai-context' && t !== 'raw-notes').length > 2 && (
            <span className="text-[10px] text-slate-400">+{(item.tags!).filter(t => t !== 'ai-context' && t !== 'raw-notes').length - 2}</span>
          )}
        </div>
        <span className="text-[10px] text-slate-400 shrink-0">{formatCardDate(item.createdAt)}</span>
      </div>

      {/* Collection picker — rendered via portal so it escapes overflow:auto parents */}
      {showCollectionPicker && createPortal(
        <div
          ref={pickerRef}
          style={pickerStyle}
          className="bg-white border border-slate-200 rounded-xl shadow-xl p-1.5 min-w-[180px]"
        >
          {userCollections.length === 0 ? (
            <p className="px-3 py-2 text-xs text-slate-400">No collections yet — create one in the sidebar</p>
          ) : (
            userCollections.map((c) => {
              const preset = COLOR_PRESETS[c.color] || COLOR_PRESETS.slate;
              const active = item.collection === c.id;
              return (
                <button
                  key={c.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCollectionChange(active ? undefined : c.id);
                    setShowCollectionPicker(false);
                  }}
                  className={`w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    active ? preset.badge : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <span className={`w-2 h-2 rounded-full shrink-0 ${preset.swatch}`} />
                  {c.label}
                  {active && <span className="ml-auto text-slate-400">✓</span>}
                </button>
              );
            })
          )}
          {item.collection && (
            <button
              onClick={(e) => { e.stopPropagation(); onCollectionChange(undefined); setShowCollectionPicker(false); }}
              className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs text-slate-400 hover:bg-slate-50 mt-1 border-t border-slate-100 pt-2"
            >
              <X size={11} /> Remove from collection
            </button>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}

// ── CommandsPanel ─────────────────────────────────────────────────────────────

function extractVariables(prompt: string): string[] {
  const matches = prompt.match(/\{\{([^}]+)\}\}/g) || [];
  return [...new Set(matches.map((m) => m.slice(2, -2).trim()))];
}

function humanizeVarName(v: string): string {
  const words = v.replace(/[_-]/g, ' ').split(' ').filter(Boolean);
  const titled = words.map(w => w.charAt(0).toUpperCase() + w.slice(1));
  if (titled.length > 3) return titled.slice(0, 3).join(' ') + '…';
  return titled.join(' ');
}

function shortDocTitle(title: string): string {
  const stripped = title.replace(/\s*—\s*(AI Context Document|Field Guide|Notes|Raw Notes|Context|Document)$/i, '').trim();
  const words = stripped.split(' ');
  return words.length > 4 ? words.slice(0, 4).join(' ') + '…' : stripped;
}

function stripMd(text: string): string {
  return text.replace(/\*\*/g, '').replace(/[_*`]/g, '').trim();
}

function splitUseForChips(text: string): string[] {
  const base = text.split('—')[0].trim();
  const parts = base.split(/,\s*|\s+or\s+/).map(s => s.replace(/\.$/, '').trim());
  return parts
    .filter(s => s.length > 2)
    .slice(0, 5)
    .map(s => {
      if (s.length <= 30) return s;
      const cut = s.substring(0, 30);
      const lastSpace = cut.lastIndexOf(' ');
      return (lastSpace > 12 ? cut.substring(0, lastSpace) : cut) + '…';
    });
}

function extractUseCases(prompt: string, description: string): string[] {
  const match = prompt.match(/##\s*when to use(?:\s+this\s+command)?\s*\n+([\s\S]*?)(?:\n##|\n#|$)/i);
  if (match) {
    const rawLines = match[1]
      .split('\n')
      .map(l => stripMd(l.replace(/^[-*•\d.]+\s*/, '').trim()))
      .filter(l => l.length > 5);
    // Expand comma/or run-ons into individual items
    const expanded: string[] = [];
    for (const line of rawLines) {
      if (expanded.length >= 3) break;
      if (line.includes(',') || /\bor\b/.test(line)) {
        const parts = line.split(/,\s*|\s+or\s+/)
          .map(p => p.replace(/\.$/, '').trim())
          .filter(p => p.length > 4);
        expanded.push(...parts);
      } else {
        expanded.push(line);
      }
    }
    const result = expanded.slice(0, 3);
    if (result.length > 0) return result;
  }
  if (description) {
    const chips = splitUseForChips(stripMd(description));
    if (chips.length > 0) return chips.slice(0, 3);
  }
  return [];
}

function extractWhenToUse(prompt: string, description: string): string | null {
  const match = prompt.match(/##\s*when to use(?:\s+this\s+command)?\s*\n+([\s\S]*?)(?:\n##|\n#|$)/i);
  if (match) {
    const text = match[1]
      .split('\n')
      .map(l => l.replace(/^[-*•]\s*/, '').trim())
      .filter(l => l.length > 10)[0];
    if (text) return stripMd(text);
  }
  return description ? stripMd(description) : null;
}

function CommandsPanel({
  commands,
  documents,
  onNew,
  onEdit,
  onRun,
  onDelete,
  onDuplicate,
}: {
  commands: KnowledgeCommand[];
  documents: ProductKnowledgeItem[];
  onNew: () => void;
  onEdit: (cmd: KnowledgeCommand) => void;
  onRun: (cmd: KnowledgeCommand) => void;
  onDelete: (id: string) => void;
  onDuplicate: (cmd: KnowledgeCommand) => void;
}) {
  const [search, setSearch] = useState('');
  const [syncedIds, setSyncedIds] = useState<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedCmdId, setSelectedCmdId] = useState<string | null>(null);

  async function copyPrompt(cmd: KnowledgeCommand) {
    await navigator.clipboard.writeText(cmd.prompt);
    setCopiedId(cmd.id);
    setTimeout(() => setCopiedId(null), 1500);
  }

  async function syncToClaudeCommand(cmd: KnowledgeCommand) {
    const slug = cmd.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const content = cmd.description ? `${cmd.description}\n\n${cmd.prompt}` : cmd.prompt;
    try {
      await invoke('write_claude_command', { filename: `${slug}.md`, content });
      setSyncedIds((prev) => new Set(prev).add(cmd.id));
      setTimeout(() => setSyncedIds((prev) => { const n = new Set(prev); n.delete(cmd.id); return n; }), 2000);
    } catch (e) {
      console.error('Failed to sync command to Claude:', e);
    }
  }

  const filtered = commands.filter((c) => {
    if (search && !c.name.toLowerCase().includes(search.toLowerCase()) && !c.description.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  // Auto-select first command on mount and when filter changes
  React.useEffect(() => {
    if (filtered.length > 0) {
      setSelectedCmdId((prev) => {
        if (prev && filtered.find((c) => c.id === prev)) return prev;
        return filtered[0].id;
      });
    } else {
      setSelectedCmdId(null);
    }
  }, [filtered.length, search]);

  const selectedCmd = filtered.find((c) => c.id === selectedCmdId) ?? filtered[0] ?? null;
  const selectedLinkedDocs = selectedCmd ? documents.filter((d) => selectedCmd.linkedDocumentIds.includes(d.id)) : [];

  // Render prompt text with {{variables}} highlighted
  function renderPromptHighlighted(prompt: string) {
    const parts = prompt.split(/(\{\{[^}]+\}\})/g);
    return parts.map((part, i) => {
      if (/^\{\{[^}]+\}\}$/.test(part)) {
        const label = part.slice(2, -2).trim();
        return (
          <span key={i} className="inline-flex items-center gap-0.5 px-1 py-0.5 bg-amber-50 border border-amber-200 text-amber-700 rounded text-[11px] font-semibold leading-none mx-0.5">
            <Zap size={8} />{label}
          </span>
        );
      }
      return <span key={i}>{part}</span>;
    });
  }

  return (
    <div className="flex flex-col gap-4 h-full">
      {/* Header: search + new button */}
      <div className="flex items-center gap-3">
        <div className="relative flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search commands…"
            className="w-full pl-8 pr-3 py-1.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
        <button
          onClick={onNew}
          className="flex items-center gap-2 px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 transition-colors shrink-0"
        >
          <Plus size={14} />
          New Command
        </button>
      </div>

      {/* Content — master-detail */}
      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <Terminal size={40} className="text-slate-300 mb-3" />
          <p className="text-slate-500 font-medium">{commands.length === 0 ? 'No commands yet' : 'No commands match'}</p>
          {commands.length === 0 && (
            <>
              <p className="text-slate-400 text-sm mt-1 mb-5">Commands are reusable AI prompts with variables and linked documents</p>
              <button onClick={onNew} className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 transition-colors">
                <Plus size={14} /> Create your first command
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="flex gap-4 flex-1 min-h-0" style={{ minHeight: 480 }}>
          {/* Left: compact command list */}
          <div className="flex flex-col w-64 shrink-0 overflow-y-auto pr-1">
            {(() => {
              const slashCmds = filtered.filter((c) => c.commandType === 'slash' || (!c.commandType && c.linkedDocumentIds.length > 0));
              const learningCmds = filtered.filter((c) => c.commandType === 'learning');
              const exampleCmds = filtered.filter((c) => c.commandType === 'example');
              const pureCmds = filtered.filter((c) => !c.commandType && c.linkedDocumentIds.length === 0);

              const renderCard = (cmd: typeof filtered[0]) => {
                const isSelected = selectedCmdId === cmd.id;
                const useCases = extractUseCases(cmd.prompt, cmd.description);
                const vars = extractVariables(cmd.prompt);
                const linkedDocs = documents.filter((d) => cmd.linkedDocumentIds.includes(d.id));
                return (
                  <div
                    key={cmd.id}
                    onClick={() => setSelectedCmdId(cmd.id)}
                    className={`cursor-pointer rounded-lg p-2.5 transition-all ${
                      isSelected
                        ? 'bg-indigo-50 border border-indigo-200 shadow-sm'
                        : 'border border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <div className={`shrink-0 mt-0.5 w-5 h-5 rounded-md flex items-center justify-center ${isSelected ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-500'}`}>
                        <Terminal size={11} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className={`text-xs font-semibold leading-tight ${isSelected ? 'text-indigo-900' : 'text-slate-800'}`}>{cmd.name}</p>
                        {useCases.length > 0 ? (
                          <p className="text-[10.5px] text-slate-500 mt-0.5 leading-snug line-clamp-2">{useCases[0]}</p>
                        ) : cmd.description ? (
                          <p className="text-[10.5px] text-slate-500 mt-0.5 line-clamp-2 leading-snug">{cmd.description}</p>
                        ) : null}
                        <div className="flex gap-1 mt-1.5 flex-wrap">
                            {vars.slice(0, 2).map((v) => (
                              <span key={v} className="flex items-center gap-0.5 px-1.5 py-0.5 bg-amber-50 border border-amber-200 text-amber-700 rounded-full text-[9px] font-medium">
                                <Zap size={7} />{humanizeVarName(v)}
                              </span>
                            ))}
                            {linkedDocs.length > 0 && (
                              <span className="flex items-center gap-0.5 px-1.5 py-0.5 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-full text-[9px] font-medium">
                                <Link2 size={7} />{linkedDocs.length} doc{linkedDocs.length > 1 ? 's' : ''}
                              </span>
                            )}
                            {(cmd.runCount ?? 0) > 0 && (
                              <span className="flex items-center gap-0.5 px-1.5 py-0.5 bg-slate-100 border border-slate-200 text-slate-500 rounded-full text-[9px] font-medium tabular-nums">
                                {cmd.runCount}×
                              </span>
                            )}
                          </div>
                      </div>
                    </div>
                  </div>
                );
              };

              const sections: Array<{ label: string; color: string; items: typeof filtered }> = [
                { label: 'Slash Commands', color: 'text-indigo-500', items: slashCmds },
                { label: 'For Learning', color: 'text-emerald-600', items: learningCmds },
                { label: 'Examples', color: 'text-amber-600', items: exampleCmds },
                { label: 'Prompts', color: 'text-violet-500', items: pureCmds },
              ].filter((s) => s.items.length > 0);

              return (
                <>
                  {sections.map((section, i) => (
                    <div key={section.label} className={i > 0 ? 'mt-5' : ''}>
                      <div className="flex items-center gap-2 px-1 mb-2">
                        <span className={`text-[10px] font-bold tracking-widest uppercase ${section.color}`}>{section.label}</span>
                        <span className="text-[10px] text-slate-400 font-medium tabular-nums">{section.items.length}</span>
                      </div>
                      <div className="flex flex-col gap-1.5">{section.items.map(renderCard)}</div>
                    </div>
                  ))}
                </>
              );
            })()}
          </div>

          {/* Right: detail panel */}
          {selectedCmd ? (
            <div className="flex-1 min-w-0 border border-slate-200 rounded-xl bg-white flex flex-col overflow-hidden">
              <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-5">
                {/* Header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <h3 className="text-lg font-bold text-slate-900 leading-tight">{selectedCmd.name}</h3>
                    {selectedCmd.description && (
                      <p className="text-sm text-slate-500 mt-1 leading-relaxed">{selectedCmd.description}</p>
                    )}
                    {extractVariables(selectedCmd.prompt).length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-2">
                        {extractVariables(selectedCmd.prompt).map((v) => (
                          <span key={v} className="flex items-center gap-1 px-2 py-0.5 bg-amber-50 border border-amber-200 text-amber-700 rounded-full text-[11px] font-medium">
                            <Zap size={9} />{humanizeVarName(v)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    onClick={() => onRun(selectedCmd)}
                    className="flex items-center gap-1.5 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 transition-colors shrink-0"
                  >
                    <Zap size={13} />
                    Use
                  </button>
                </div>

                {/* When to use — ranked */}
                {(() => {
                  const useCases = extractUseCases(selectedCmd.prompt, selectedCmd.description);
                  if (useCases.length === 0) return null;
                  return (
                    <div>
                      <p className="text-[10.5px] font-bold tracking-widest uppercase text-slate-400 mb-2">When to use</p>
                      <div className="flex flex-col gap-2">
                        {useCases.map((u, i) => (
                          <div key={i} className="flex gap-3 items-start p-3 bg-slate-50 border border-slate-200 rounded-lg hover:border-indigo-200 transition-colors">
                            <div className="shrink-0 w-6 h-6 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-600 text-xs font-bold flex items-center justify-center tabular-nums">
                              {i + 1}
                            </div>
                            <p className="text-sm text-slate-700 font-medium leading-snug">{u}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Prompt preview */}
                <div>
                  <p className="text-[10.5px] font-bold tracking-widest uppercase text-slate-400 mb-2">Prompt preview</p>
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs text-slate-600 leading-relaxed font-mono whitespace-pre-wrap max-h-44 overflow-y-auto">
                    {renderPromptHighlighted(selectedCmd.prompt)}
                  </div>
                </div>

                {/* Linked docs */}
                {selectedLinkedDocs.length > 0 && (
                  <div>
                    <p className="text-[10.5px] font-bold tracking-widest uppercase text-slate-400 mb-2">Linked documents</p>
                    <div className="flex flex-col gap-2">
                      {selectedLinkedDocs.map((doc) => (
                        <div key={doc.id} className="flex items-start gap-2.5 p-3 bg-emerald-50 border border-emerald-200 rounded-lg">
                          <FileText size={13} className="text-emerald-600 shrink-0 mt-0.5" />
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-semibold text-emerald-800">{doc.title}</p>
                            {(doc.editableContent || doc.content) && (
                              <p className="text-xs text-slate-500 mt-1 leading-relaxed line-clamp-3">
                                {(doc.editableContent || doc.content || '').slice(0, 300)}
                                {(doc.editableContent || doc.content || '').length > 300 ? '…' : ''}
                              </p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="border-t border-slate-100 px-6 py-3 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3">
                  <p className="text-[11px] text-slate-400">
                    <span className="font-mono text-slate-500">/{selectedCmd.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}</span>
                  </p>
                  {(selectedCmd.runCount ?? 0) > 0 && (
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {selectedCmd.runCount}× used
                      {selectedCmd.lastUsedAt && (
                        <> · last {new Date(selectedCmd.lastUsedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</>
                      )}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={(e) => { e.stopPropagation(); onDuplicate(selectedCmd); }} title="Duplicate" className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-slate-600 transition-colors">
                    <Copy size={13} />
                  </button>
                  <button onClick={(e) => { e.stopPropagation(); onEdit(selectedCmd); }} className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-slate-600 transition-colors">
                    <Edit3 size={13} />
                  </button>
                  <button onClick={(e) => { e.stopPropagation(); onDelete(selectedCmd.id); }} className="p-1.5 hover:bg-red-50 rounded-lg text-slate-400 hover:text-red-500 transition-colors">
                    <Trash2 size={13} />
                  </button>
                  <div className="w-px h-4 bg-slate-200 mx-1" />
                  <button
                    onClick={() => copyPrompt(selectedCmd)}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                      copiedId === selectedCmd.id
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'border-slate-200 text-slate-500 hover:bg-slate-50 hover:text-slate-700'
                    }`}
                  >
                    {copiedId === selectedCmd.id ? <Check size={11} /> : <ClipboardCopy size={11} />}
                    Copy
                  </button>
                  <button
                    onClick={() => syncToClaudeCommand(selectedCmd)}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                      syncedIds.has(selectedCmd.id)
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'border-slate-200 text-slate-500 hover:bg-slate-50 hover:text-slate-700'
                    }`}
                  >
                    {syncedIds.has(selectedCmd.id) ? <Check size={11} /> : <Share2 size={11} />}
                    {syncedIds.has(selectedCmd.id) ? 'Synced' : '→ Claude'}
                  </button>
                  <button
                    onClick={() => onRun(selectedCmd)}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-semibold hover:bg-indigo-700 transition-colors"
                  >
                    <Zap size={11} />
                    Use
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

// ── CommandModal ──────────────────────────────────────────────────────────────

function CommandModal({
  initial,
  documents,
  onSave,
  onCancel,
}: {
  initial: KnowledgeCommand | null;
  documents: ProductKnowledgeItem[];
  onSave: (data: { name: string; description: string; prompt: string; linkedDocumentIds: string[]; commandType: import('@/domain/types').KnowledgeCommandType }) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [prompt, setPrompt] = useState(initial?.prompt ?? '');
  const [linkedDocumentIds, setLinkedDocumentIds] = useState<string[]>(initial?.linkedDocumentIds ?? []);
  const [commandType, setCommandType] = useState<import('@/domain/types').KnowledgeCommandType>(initial?.commandType ?? 'slash');

  const detectedVars = extractVariables(prompt);

  const toggleDoc = (id: string) =>
    setLinkedDocumentIds((prev) => prev.includes(id) ? prev.filter((d) => d !== id) : [...prev, id]);

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-800">{initial ? 'Edit Command' : 'New Command'}</h2>
          <button onClick={onCancel} className="text-slate-400 hover:text-slate-600 p-1"><X size={18} /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-4">
          <div>
            <label className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Name</label>
            <input
              autoFocus
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Summarise for stakeholders"
              className="mt-1.5 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-600 uppercase tracking-wider mb-2 block">Type</label>
            <div className="grid grid-cols-3 gap-2">
              {([
                { value: 'slash', label: 'Slash Command', desc: 'Runs with linked docs', color: 'indigo' },
                { value: 'learning', label: 'For Learning', desc: 'Prompts to understand topics', color: 'emerald' },
                { value: 'example', label: 'Example', desc: 'Reference prompts to browse', color: 'amber' },
              ] as const).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setCommandType(opt.value)}
                  className={`flex flex-col items-start px-3 py-2.5 rounded-lg border text-left transition-all ${
                    commandType === opt.value
                      ? opt.color === 'indigo' ? 'border-indigo-400 bg-indigo-50 text-indigo-900'
                        : opt.color === 'emerald' ? 'border-emerald-400 bg-emerald-50 text-emerald-900'
                        : 'border-amber-400 bg-amber-50 text-amber-900'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <span className="text-xs font-semibold">{opt.label}</span>
                  <span className="text-[10px] mt-0.5 opacity-70 leading-snug">{opt.desc}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Description <span className="text-slate-400 font-normal normal-case">(optional)</span></label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What does this command do?"
              className="mt-1.5 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Prompt</label>
            <p className="text-xs text-slate-400 mt-0.5 mb-1.5">Use <code className="bg-slate-100 px-1 rounded">{'{{variable_name}}'}</code> for fill-in values</p>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Write your prompt here… e.g. Summarise the following for {{audience}}: {{content}}"
              className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-y font-mono min-h-[160px]"
            />
            {detectedVars.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {detectedVars.map((v) => (
                  <span key={v} className="flex items-center gap-1 px-2 py-0.5 bg-amber-50 border border-amber-200 text-amber-700 rounded-full text-xs">
                    <Zap size={10} />{v}
                  </span>
                ))}
              </div>
            )}
          </div>

          {documents.length > 0 && (
            <div>
              <label className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Linked Documents <span className="text-slate-400 font-normal normal-case">(optional)</span></label>
              <p className="text-xs text-slate-400 mt-0.5 mb-2">These documents will be included as context when the command runs</p>
              <div className="flex flex-col gap-1 max-h-64 overflow-y-auto border border-slate-200 rounded-lg p-2">
                {documents.map((doc) => (
                  <label key={doc.id} className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-slate-50 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={linkedDocumentIds.includes(doc.id)}
                      onChange={() => toggleDoc(doc.id)}
                      className="rounded"
                    />
                    <span className="text-sm text-slate-700 truncate">{doc.title}</span>
                    {doc.type === 'document' && doc.fileName && (
                      <span className="text-xs text-slate-400 shrink-0 ml-auto">{doc.fileName.split('.').pop()?.toUpperCase()}</span>
                    )}
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-6 py-4 border-t border-slate-200">
          <button onClick={onCancel} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
            Cancel
          </button>
          <button
            onClick={() => { if (name.trim() && prompt.trim()) onSave({ name: name.trim(), description: description.trim(), prompt: prompt.trim(), linkedDocumentIds, commandType }); }}
            disabled={!name.trim() || !prompt.trim()}
            className="px-4 py-2 text-sm rounded-lg bg-slate-900 text-white font-medium hover:bg-slate-700 disabled:opacity-40 transition-colors"
          >
            {initial ? 'Save Changes' : 'Create Command'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── RunCommandModal ───────────────────────────────────────────────────────────

function RunCommandModal({
  command,
  documents,
  onClose,
  onUpdateLinkedDocs,
}: {
  command: KnowledgeCommand;
  documents: ProductKnowledgeItem[];
  onClose: () => void;
  onUpdateLinkedDocs: (ids: string[]) => void;
}) {
  const pinnedKnowledgeIds = useAppStore((s) => s.pinnedKnowledgeIds);

  const vars = extractVariables(command.prompt);
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(vars.map((v) => [v, '']))
  );
  const [copied, setCopied] = useState(false);
  const [docSearch, setDocSearch] = useState('');
  const [promptOpen, setPromptOpen] = useState(false);
  const textareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});

  // Tier 1: permanently attached to this command
  const attachedSet = new Set(command.linkedDocumentIds);
  const attachedDocs = documents.filter((d) => attachedSet.has(d.id));

  // Tier 2: Core (pinned) docs not already in Tier 1 — pre-checked, toggleable
  const coreOnlyIds = pinnedKnowledgeIds.filter((id) => !attachedSet.has(id));
  const [coreChecked, setCoreChecked] = useState<Set<string>>(() => new Set(coreOnlyIds));

  // Tier 3: everything else — unchecked by default, toggleable per session
  const [sessionChecked, setSessionChecked] = useState<Set<string>>(new Set());

  const toggleCore = (id: string) => {
    setCoreChecked((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleSession = (id: string) => {
    setSessionChecked((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const filled = command.prompt.replace(/\{\{([^}]+)\}\}/g, (_, key) => values[key.trim()] || `{{${key.trim()}}}`);

  const includedDocs = [
    ...attachedDocs,
    ...documents.filter((d) => coreOnlyIds.includes(d.id) && coreChecked.has(d.id)),
    ...documents.filter((d) => !attachedSet.has(d.id) && !coreOnlyIds.includes(d.id) && sessionChecked.has(d.id)),
  ];

  const fullPrompt = includedDocs.length > 0
    ? `${filled}\n\n=== Context ===\n\n${includedDocs.map((d) => `=== ${d.title} ===\n${d.editableContent || d.content || ''}`).join('\n\n')}`
    : filled;

  const approxTokens = Math.round(fullPrompt.length / 4);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(fullPrompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const q = docSearch.toLowerCase();
  // Tier 2 docs filtered (always show checked ones even during search)
  const coreDocs = documents.filter((d) => coreOnlyIds.includes(d.id) && (!q || coreChecked.has(d.id) || d.title.toLowerCase().includes(q)));
  // Tier 3 docs filtered (always show checked ones even during search)
  const sessionDocs = documents.filter((d) => !attachedSet.has(d.id) && !coreOnlyIds.includes(d.id) && (!q || sessionChecked.has(d.id) || d.title.toLowerCase().includes(q)));

  const totalIncluded = attachedDocs.length + [...coreChecked].filter(id => coreOnlyIds.includes(id)).length + sessionChecked.size;

  // Cmd+Enter / Ctrl+Enter to copy
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        handleCopy();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [fullPrompt]);

  const renderCoreRow = (d: ProductKnowledgeItem) => {
    const checked = coreChecked.has(d.id);
    return (
      <button key={d.id} onClick={() => toggleCore(d.id)} className={`w-full flex items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-amber-50/60 ${checked ? 'bg-amber-50/40' : ''}`}>
        <div className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${checked ? 'bg-amber-500 border-amber-500' : 'border-slate-300'}`}>
          {checked && <Check size={10} className="text-white" />}
        </div>
        <FileText size={12} className={checked ? 'text-amber-600' : 'text-slate-400'} />
        <span className={`text-xs truncate ${checked ? 'text-amber-700 font-medium' : 'text-slate-500'}`}>{d.title}</span>
      </button>
    );
  };

  const renderSessionRow = (d: ProductKnowledgeItem) => {
    const checked = sessionChecked.has(d.id);
    return (
      <button key={d.id} onClick={() => toggleSession(d.id)} className={`w-full flex items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-slate-50 ${checked ? 'bg-blue-50/40' : ''}`}>
        <div className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${checked ? 'bg-blue-600 border-blue-600' : 'border-slate-300'}`}>
          {checked && <Check size={10} className="text-white" />}
        </div>
        <FileText size={12} className={checked ? 'text-blue-500' : 'text-slate-400'} />
        <span className={`text-xs truncate ${checked ? 'text-blue-700 font-medium' : 'text-slate-500'}`}>{d.title}</span>
      </button>
    );
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <Terminal size={16} className="text-slate-500 shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-slate-800">{command.name}</h2>
              {command.description && <p className="text-xs text-slate-400 mt-0.5">{command.description}</p>}
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 p-1"><X size={18} /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-5">
          {vars.length > 0 && (
            <div className="flex flex-col gap-4">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Input</p>
              {vars.map((v, i) => (
                <div key={v}>
                  <label className="text-sm font-medium text-slate-700 flex items-center gap-1.5 mb-1.5">
                    <Zap size={12} className="text-amber-500" />{humanizeVarName(v)}
                  </label>
                  <textarea
                    ref={(el) => { textareaRefs.current[v] = el; }}
                    value={values[v] ?? ''}
                    autoFocus={i === 0}
                    onChange={(e) => {
                      setValues((prev) => ({ ...prev, [v]: e.target.value }));
                      // auto-resize
                      const el = e.target;
                      el.style.height = 'auto';
                      el.style.height = `${Math.max(el.scrollHeight, 80)}px`;
                    }}
                    onKeyDown={(e) => {
                      // Cmd+Enter copies from anywhere in the form
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        handleCopy();
                      }
                    }}
                    placeholder={`Enter ${humanizeVarName(v)}…`}
                    rows={3}
                    className="w-full px-3 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none font-mono leading-relaxed overflow-hidden"
                    style={{ minHeight: '80px' }}
                  />
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Context documents</p>
              {totalIncluded > 0 && (
                <span className="text-xs text-blue-600 font-medium">{totalIncluded} included</span>
              )}
            </div>

            {/* Tier 1: Attached — always included */}
            {attachedDocs.length > 0 && (
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-3 py-1.5 bg-slate-900 flex items-center gap-1.5">
                  <Link2 size={10} className="text-slate-300" />
                  <span className="text-xs font-semibold text-slate-200 uppercase tracking-wider">Attached</span>
                  <span className="ml-auto text-[10px] text-slate-400">always included</span>
                </div>
                {attachedDocs.map((d) => (
                  <div key={d.id} className="flex items-center gap-2 px-3 py-2 bg-slate-50 border-t border-slate-100">
                    <div className="w-4 h-4 rounded bg-slate-700 flex items-center justify-center shrink-0">
                      <Check size={10} className="text-white" />
                    </div>
                    <FileText size={12} className="text-slate-500" />
                    <span className="text-xs text-slate-700 font-medium truncate">{d.title}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Tier 2: Core (pinned) — pre-checked, optional */}
            {coreOnlyIds.length > 0 && (
              <div className="rounded-xl border border-amber-200 overflow-hidden">
                <div className="px-3 py-1.5 bg-amber-50 flex items-center gap-1.5">
                  <Pin size={10} className="text-amber-500" />
                  <span className="text-xs font-semibold text-amber-700 uppercase tracking-wider">Core</span>
                  <span className="ml-auto text-[10px] text-amber-500/70">pinned — on by default</span>
                </div>
                {coreDocs.map(renderCoreRow)}
                {coreDocs.length === 0 && q && (
                  <p className="text-xs text-slate-400 px-3 py-2">No core docs match</p>
                )}
              </div>
            )}

            {/* Tier 3: Session — search to add */}
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-3 py-1.5 bg-slate-50 flex items-center gap-1.5">
                <FileText size={10} className="text-slate-400" />
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Add for this session</span>
              </div>
              <div className="px-3 py-2 border-t border-slate-100">
                <div className="relative">
                  <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                  <input
                    value={docSearch}
                    onChange={(e) => setDocSearch(e.target.value)}
                    placeholder="Search documents…"
                    className="w-full pl-7 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                  />
                </div>
              </div>
              <div className="divide-y divide-slate-100 max-h-40 overflow-y-auto">
                {sessionDocs.map(renderSessionRow)}
                {sessionDocs.length === 0 && q && (
                  <p className="text-xs text-slate-400 px-3 py-2">No docs match "{docSearch}"</p>
                )}
                {sessionDocs.length === 0 && !q && documents.length === 0 && (
                  <p className="text-xs text-slate-400 px-3 py-2">No documents yet — add some in the Documents tab</p>
                )}
                {sessionDocs.length === 0 && !q && documents.length > 0 && (
                  <p className="text-xs text-slate-400 px-3 py-2">All documents are already attached or pinned to Core</p>
                )}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 overflow-hidden">
            <button
              onClick={() => setPromptOpen((o) => !o)}
              className="w-full flex items-center justify-between px-4 py-3 bg-slate-50 hover:bg-slate-100 transition-colors text-left"
            >
              <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Assembled prompt</span>
              <div className="flex items-center gap-2">
                <span className={`text-xs font-medium ${approxTokens > 4000 ? 'text-amber-600' : 'text-slate-400'}`}>
                  ~{approxTokens.toLocaleString()} tokens{approxTokens > 4000 ? ' ⚠' : ''}
                </span>
                <ChevronDown size={14} className={`text-slate-400 transition-transform ${promptOpen ? 'rotate-180' : ''}`} />
              </div>
            </button>
            {promptOpen && (
              <div className="bg-white border-t border-slate-200 p-4 text-xs text-slate-700 whitespace-pre-wrap font-mono leading-relaxed max-h-64 overflow-y-auto">
                {fullPrompt}
              </div>
            )}
          </div>
        </div>

        <div className="px-6 py-4 border-t border-slate-200 flex items-center gap-3">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 transition-colors shrink-0">
            Cancel
          </button>
          <button
            onClick={handleCopy}
            className={`flex-1 flex items-center justify-center gap-2 py-2.5 text-sm rounded-xl font-semibold transition-all ${
              copied
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-900 text-white hover:bg-slate-700 active:scale-[0.98]'
            }`}
          >
            {copied ? <Check size={15} /> : <Copy size={15} />}
            {copied ? 'Copied to clipboard!' : 'Copy prompt'}
          </button>
          <span className="text-xs text-slate-400 shrink-0 hidden sm:block">⌘↵</span>
        </div>
      </div>
    </div>
  );
}

// Injects a tiny script into artifact HTML so P/Esc bridge back to the parent
// window via postMessage — needed because clicking inside the iframe steals focus.
const KEY_BRIDGE = `<script>(function(){document.addEventListener('keydown',function(e){if((e.key==='p'||e.key==='P')&&!e.metaKey&&!e.ctrlKey){var t=e.target;if(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.isContentEditable)return;e.preventDefault();window.parent.postMessage('__theball_present__','*');}if(e.key==='Escape'){window.parent.postMessage('__theball_exit__','*');}});})();<\/script>`;
function injectKeyBridge(html: string): string {
  if (html.includes('__theball_present__')) return html;
  const idx = html.lastIndexOf('</body>');
  return idx !== -1 ? html.slice(0, idx) + KEY_BRIDGE + html.slice(idx) : html + KEY_BRIDGE;
}

// ── ArtifactsPanel ────────────────────────────────────────────────────────────

type ArtifactTypeInfo = { label: string; dot: string; chip: string };

// Order here is the order groups render in: the shapes you reach for most, first.
const ARTIFACT_TYPE_MAP: Record<string, ArtifactTypeInfo> = {
  understand: { label: 'Understand', dot: 'bg-indigo-400',  chip: 'text-indigo-600'  },
  decision:   { label: 'Decision',   dot: 'bg-rose-400',    chip: 'text-rose-600'    },
  breakdown:  { label: 'Breakdown',  dot: 'bg-violet-400',  chip: 'text-violet-600'  },
  prep:       { label: 'Prep',       dot: 'bg-sky-400',     chip: 'text-sky-600'     },
  handoff:    { label: 'Handoff',    dot: 'bg-amber-400',   chip: 'text-amber-600'   },
  overview:   { label: 'Overview',   dot: 'bg-emerald-400', chip: 'text-emerald-600' },
  reference:  { label: 'Reference',  dot: 'bg-teal-400',    chip: 'text-teal-600'    },
  other:      { label: 'Other',      dot: 'bg-slate-300',   chip: 'text-slate-500'   },
};

const TYPE_ORDER = Object.keys(ARTIFACT_TYPE_MAP);

// Artifacts with no topic yet still have to land somewhere visible.
const UNFILED = 'Unfiled';

// KEEP IN SYNC with slug() in .claude/scripts/push-artifact.mjs — both write
// into the same folder, and that folder is meant to be browsable in Finder.
const slugForFile = (t: string) =>
  t.replace(/[—–]/g, '-')
   .replace(/[^a-zA-Z0-9\s-]/g, '')
   .trim()
   .replace(/\s+/g, '-')
   .replace(/-+/g, '-')
   .toLowerCase()
   .slice(0, 70);

const Chip = ({ label, count, on, onClick }: {
  label: string; count?: number; on: boolean; onClick: () => void;
}) => (
  <button
    onClick={onClick}
    className={cn(
      'text-[11.5px] font-semibold px-2.5 py-1.5 rounded-full border transition-colors whitespace-nowrap',
      on ? 'bg-slate-900 border-slate-900 text-white'
         : 'bg-white border-slate-200 text-slate-500 hover:text-slate-900 hover:border-slate-300'
    )}
  >
    {label}
    {count !== undefined && <span className={cn('ml-1', on ? 'opacity-60' : 'opacity-50')}>{count}</span>}
  </button>
);

// A sortable column header. The arrow is always present so the header reads as
// clickable before you click it, and dims when it is not the active sort.
const SortHeader = <K extends string>({
  label, k, width, sortKey, sortDir, onSort, align, onResize, onResetWidths,
}: {
  label: string; k: K; width: string;
  sortKey: K; sortDir: 1 | -1; onSort: (k: K) => void; align?: 'right';
  // Omitted on the last column: there is nothing to its right to trade width with.
  onResize?: (e: React.MouseEvent) => void;
  onResetWidths?: () => void;
}) => {
  const active = sortKey === k;
  return (
    <th
      style={{ width }}
      onClick={() => onSort(k)}
      className={cn(
        'relative px-2.5 py-3 border-b border-slate-200 select-none cursor-pointer whitespace-nowrap',
        'text-[10px] font-bold uppercase tracking-widest transition-colors',
        align === 'right' ? 'text-right' : 'text-left',
        active ? 'text-indigo-600' : 'text-slate-400 hover:text-slate-600'
      )}
    >
      {label}
      <span className={cn('ml-1', active ? 'opacity-100' : 'opacity-40')}>
        {active ? (sortDir === 1 ? '↑' : '↓') : '↕'}
      </span>
      {onResize && (
        <span
          onMouseDown={onResize}
          onDoubleClick={(e) => { e.stopPropagation(); onResetWidths?.(); }}
          // The click must not reach the th, or every resize would also re-sort.
          onClick={(e) => e.stopPropagation()}
          title="Drag to resize · double-click to reset"
          className="absolute top-0 right-0 h-full w-[7px] translate-x-1/2 cursor-col-resize z-10 group"
        >
          <span className="block mx-auto h-full w-px bg-slate-200 group-hover:bg-indigo-400 transition-colors" />
        </span>
      )}
    </th>
  );
};

// When the artifact last changed, falling back to when it landed. Absolute
// rather than relative: you want the date, not "11d ago". The year appears
// only when it is not the current one, so the usual case stays short.
//
// The column shows UPDATED, not created, because artifacts here are living
// documents — pushed, reworked and pushed again — so the useful question is
// "how current is this?", which a creation date cannot answer. Created is
// still shown in the reader, where provenance belongs.
const artifactTouchedAt = (a: SavedArtifact): string => a.updatedAt || a.createdAt;
const formatAdded = (iso: string): string => {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined,
    sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: '2-digit' });
};

// Every summary in the library is capped at 120 characters by the MCP and the
// save modal, and the widest one measures 680px — so at any sane window the
// column holds it on ONE line. That is what keeps every row the same height,
// which is what lets you scan the whole library at a glance. The truncation
// here is a backstop for a narrow window, not the normal case.
const ArtifactTableRow = ({
  artifact, selected, flashing, onSelect, onFilterShelf, shelfFiltered,
}: {
  artifact: SavedArtifact; selected: boolean; flashing: boolean; onSelect: () => void;
  /** Filtering by shelf from the cell that shows it, which is where you are
   *  already looking when you think "more like this one". */
  onFilterShelf: (shelf: string) => void;
  shelfFiltered: boolean;
}) => {
  const toggleArtifactStar = useAppStore((s) => s.toggleArtifactStar);
  const starred = !!artifact.starredAt;
  const typeInfo = resolveType(artifact);
  const shelf = (artifact.topic || '').trim() || UNFILED;
  const opened = artifact.lastViewedAt;
  const age = opened ? Math.round((Date.now() - new Date(opened).getTime()) / 86400000) : null;
  const added = formatAdded(artifactTouchedAt(artifact));
  return (
    <tr
      onClick={onSelect}
      className={cn(
        'h-11 cursor-pointer border-b border-slate-100 transition-colors',
        flashing ? 'bg-indigo-50/60' : selected ? 'bg-indigo-50' : 'hover:bg-slate-50'
      )}
    >
      <td className="px-2.5 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          {/* The star sits in the row, not behind a menu: marking something as
              one of the few that matter has to cost one click or it never gets
              done. stopPropagation because the row click opens the reader. */}
          <button
            onClick={(e) => { e.stopPropagation(); toggleArtifactStar(artifact.id); }}
            title={starred ? 'Remove from Starred' : 'Add to Starred'}
            aria-label={starred ? 'Remove from Starred' : 'Add to Starred'}
            aria-pressed={starred}
            className={cn(
              'shrink-0 p-0.5 rounded transition-colors',
              starred ? 'text-amber-400 hover:text-amber-500' : 'text-slate-300 hover:text-amber-400',
            )}
          >
            <Star size={13} className={cn(starred && 'fill-amber-400')} />
          </button>
          <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', typeInfo.dot)} />
          <span className="font-semibold text-[13.5px] text-slate-900 truncate">{artifact.title}</span>
        </div>
      </td>
      {/* The type used to ride along inside the title cell, where it could not
          be sorted on and stole width from the title. It is its own column now;
          the dot stays beside the title so a scanning eye still gets the type
          without crossing the table. */}
      <td className="px-2.5">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 truncate block">
          {artifact.type || 'other'}
        </span>
      </td>
      {/* A blank here is not cosmetic — it is the loudest signal in the table
          that something was saved through a path that skipped its summary. */}
      <td className={cn('px-2.5 text-[12.5px] truncate',
        artifact.summary ? 'text-slate-600' : 'text-amber-600 italic')}>
        {artifact.summary || 'No summary yet'}
      </td>
      <td className="px-2.5">
        <button
          onClick={(e) => { e.stopPropagation(); onFilterShelf(shelf); }}
          title={shelfFiltered ? `Showing only ${shelf} — click to clear` : `Show only ${shelf}`}
          className={cn(
            'max-w-full truncate rounded-md px-2 py-1 text-[11px] font-semibold transition-colors',
            shelfFiltered
              ? 'bg-slate-900 text-white'
              : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
          )}
        >
          {shelf}
        </button>
      </td>
      <td className="px-2.5 text-right whitespace-nowrap">
        <span className="text-[11px] text-slate-400" title={new Date(artifact.createdAt).toLocaleString()}>
          {added}
        </span>
      </td>
      <td className="px-2.5 text-right whitespace-nowrap">
        {age === null ? (
          <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-1 rounded">
            never
          </span>
        ) : (
          <span className="text-[11px] text-slate-400">
            {age <= 0 ? 'today' : age === 1 ? 'yesterday' : `${age}d ago`}
          </span>
        )}
      </td>
    </tr>
  );
};


// The MCP enforces `type` on write, so trust it. Artifacts saved before that
// landed fall back to the old meta blob, then to Other.
// The reader. This is what the right-hand half of the page is FOR — it used to
// be a hover preview that reserved the space permanently and filled it only
// while the pointer sat still.
//
// "Lives" reads the artifact's actual state, not its domain: whichever of
// htmlContent / filePath is set. Work content in the database is a choice made
// at the switch, not a breach, so it is reported flatly and never scolded.
// Only "Nowhere" is amber — that one is a real fault, a row whose content is
// in neither place.
/**
 * A miniature of the artifact itself, at the top of the reader.
 *
 * A title and one summary line only go so far when half the library is V4
 * documents with near-identical names — "Factoid Index — How It Works" sits
 * directly above "Hint Index — How It Works". What separates them instantly is
 * what the page LOOKS like: these are designed pages with their own colour and
 * shape, and you recognise one the way you recognise a book by its cover, not
 * by re-reading the blurb.
 *
 * Rendered at DESKTOP width and scaled down, never at the panel's own width.
 * A 412px-wide iframe would trip every mobile breakpoint in the document and
 * show a narrow single column — a layout that matches nothing you remember
 * seeing, which makes the thumbnail worse than no thumbnail.
 *
 * Scripts are off. A thumbnail has no business running anything, and every
 * artifact here paints its content from static HTML and CSS; the two that do
 * carry a script use it for tabs, so the first paint is still the right page.
 */
const MINI_RENDER_WIDTH = 1280;
const MINI_HEIGHT = 330;
const MINI_SCROLLBAR = 10;

const MiniPreview = ({
  html, loading, onOpen, title, hasLocalCopy,
}: {
  html: string | null;
  loading: boolean;
  onOpen: () => void;
  title: string;
  /** Whether a copy exists at all, which decides WHICH empty state is honest:
   *  "there is nothing here" and "there is something here I couldn't read" are
   *  different facts, and the row's own "Lives: On disk" contradicts the first
   *  one the moment a read fails. */
  hasLocalCopy: boolean;
}) => {
  const box = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(412);
  const [docHeight, setDocHeight] = useState<number | null>(null);

  // Measured rather than assumed: the panel is a fixed 460px today, but a
  // hardcoded scale silently mis-renders the day that changes.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    setWidth(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);

  // A new artifact is a new page: its old height must not survive into it,
  // or a short page inherits a long one's scroll range.
  useEffect(() => { setDocHeight(null); }, [html]);

  const scale = (width - MINI_SCROLLBAR) / MINI_RENDER_WIDTH;
  const probe = MINI_HEIGHT / scale;
  const innerHeight = docHeight ?? probe;

  // The preview is SCROLLED now, not just looked at — half the library is V4
  // documents with near-identical names, and the first screenful of two of
  // them can be identical too. So the iframe gets same-origin access purely so
  // its height can be read; WITHOUT allow-scripts nothing in the document can
  // execute, which is what made the opaque sandbox worth having in the first
  // place.
  const measure = (e: React.SyntheticEvent<HTMLIFrameElement>) => {
    try {
      const doc = e.currentTarget.contentDocument;
      if (!doc) return;
      const h = Math.max(
        doc.documentElement?.scrollHeight ?? 0,
        doc.body?.scrollHeight ?? 0,
        doc.body?.offsetHeight ?? 0
      );
      // A page that sets html/body to height:100% reports exactly the probe
      // height back at us. That is a non-answer, not a measurement — leave it
      // unscrollable rather than inventing a range.
      if (h > probe + 4) setDocHeight(Math.min(h, 40000));
    } catch {
      // Measurement failed; the preview still renders, it just won't scroll.
    }
  };

  const open = (e: React.MouseEvent<HTMLDivElement>) => {
    // Dragging the scrollbar is a click inside this box, and it must not open
    // the artifact.
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientX > rect.right - MINI_SCROLLBAR - 4) return;
    onOpen();
  };

  return (
    <div ref={box} className="mb-5">
      <div
        onClick={open}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onOpen(); } }}
        role="button"
        tabIndex={0}
        aria-label={`Open ${title}`}
        className={cn(
          "group/mini relative block w-full cursor-pointer overflow-y-auto overflow-x-hidden rounded-xl border border-slate-200 bg-slate-50 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60",
          // macOS hides overlay scrollbars until you scroll, which is exactly
          // when it is too late to know the thing scrolls at all.
          "[&::-webkit-scrollbar]:w-[10px] [&::-webkit-scrollbar-track]:bg-transparent",
          "[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-[3px] [&::-webkit-scrollbar-thumb]:border-solid [&::-webkit-scrollbar-thumb]:border-transparent",
          "[&::-webkit-scrollbar-thumb]:bg-slate-300 [&::-webkit-scrollbar-thumb]:bg-clip-content hover:[&::-webkit-scrollbar-thumb]:bg-slate-400"
        )}
        style={{ height: MINI_HEIGHT }}
      >
        {loading ? (
          <div className="h-full w-full animate-pulse bg-gradient-to-b from-slate-100 to-slate-50" />
        ) : html ? (
          <div style={{ height: innerHeight * scale }}>
            <iframe
              srcDoc={html}
              title={`Preview of ${title}`}
              tabIndex={-1}
              scrolling="no"
              sandbox="allow-same-origin"
              onLoad={measure}
              className="pointer-events-none border-0 bg-white"
              style={{
                width: MINI_RENDER_WIDTH,
                height: innerHeight,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
              }}
            />
          </div>
        ) : (
          <div className="flex h-full w-full items-center justify-center px-4 text-center text-[12px] text-slate-500">
            {hasLocalCopy
              ? "Couldn't read this one's file — it may have moved"
              : 'No local copy to preview — this one opens on claude.ai'}
          </div>
        )}

        {/* No fade-out over the bottom edge: these pages set their own
            background through light-dark(), so a white scrim is right half the
            time and a grey smear across a dark page the other half. The border
            already says where the thumbnail stops. */}
        <span className="pointer-events-none sticky inset-x-0 bottom-0 top-0 block h-0 rounded-xl" />
      </div>
    </div>
  );
};

const ArtifactReader = ({
  artifact, onClose, onOpen, onCopyId, copied, onEdit, onDelete,
  onSetStorage, storing, onDownload, downloading, previewHtml, previewLoading,
}: {
  artifact: SavedArtifact;
  previewHtml: string | null;
  previewLoading: boolean;
  onClose: () => void;
  onOpen: () => void;
  onCopyId: (e: React.MouseEvent) => void;
  copied: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onSetStorage: (target: 'disk' | 'db') => void;
  storing: boolean;
  onDownload: () => void;
  downloading: boolean;
}) => {
  const typeInfo = resolveType(artifact);
  const opened = artifact.lastViewedAt;
  const age = opened ? Math.round((Date.now() - new Date(opened).getTime()) / 86400000) : null;
  // A link-only artifact has nothing to download and nothing to move.
  const hasContent = !!artifact.htmlContent || !!artifact.filePath;

  const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="min-w-0">
      <dt className="text-[9.5px] font-bold uppercase tracking-widest text-slate-400 mb-1.5">{label}</dt>
      <dd className="text-[13px] font-semibold text-slate-900">{children}</dd>
    </div>
  );

  return (
    <div className="p-6">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', typeInfo.dot)} />
          <span className="text-[9.5px] font-bold uppercase tracking-widest text-slate-400">
            {artifact.type || 'other'}
          </span>
          <span className="text-slate-300">·</span>
          <span className="text-[9.5px] font-bold uppercase tracking-widest text-slate-400 truncate">
            {(artifact.topic || '').trim() || UNFILED}
          </span>
          <span className="text-slate-300">·</span>
          <span className={cn('text-[9.5px] font-bold uppercase tracking-widest shrink-0',
            artifact.domain === 'personal' ? 'text-emerald-600'
              : artifact.domain === 'practice' ? 'text-indigo-600'
              : 'text-slate-400')}>
            {artifact.domain || 'work'}
          </span>
        </div>
        <button onClick={onClose} className="shrink-0 text-slate-400 hover:text-slate-900 p-1 -m-1 rounded">
          <X size={15} />
        </button>
      </div>

      <h3 className="text-[21px] font-bold text-slate-900 leading-tight tracking-tight mb-2 text-balance">
        {artifact.title}
      </h3>

      <p className={cn('text-[13.5px] leading-relaxed mb-5',
        artifact.summary ? 'text-slate-600' : 'text-amber-600 italic')}>
        {artifact.summary || 'No summary yet — add one so this is findable later.'}
      </p>

      {/* Sits above the facts on purpose: "is this the one?" is answered by
          the page, and the dates are what you read once you already know. */}
      <MiniPreview
        html={previewHtml}
        loading={previewLoading}
        onOpen={onOpen}
        title={artifact.title}
        hasLocalCopy={hasContent}
      />

      <dl className="flex gap-7 flex-wrap py-3.5 border-y border-slate-200 mb-5">
        <Fact label="Added">{formatAdded(artifact.createdAt)}</Fact>
        <Fact label="Updated">
          {artifact.updatedAt ? formatAdded(artifact.updatedAt)
            : <span className="text-slate-400">Never</span>}
        </Fact>
        <Fact label="Last opened">
          {age === null ? <span className="text-amber-600">Never</span>
            : age <= 0 ? 'Today' : `${age}d ago`}
        </Fact>
        <Fact label="Verified">
          {artifact.lastVerified
            ? new Date(artifact.lastVerified).toLocaleDateString()
            : <span className="text-amber-600">Never</span>}
        </Fact>
        <Fact label="Lives">
          {artifact.htmlContent ? 'In the database'
            : artifact.filePath ? 'On disk'
            : <span className="text-amber-600">Nowhere</span>}
        </Fact>
      </dl>

      {artifact.description && (
        <p className="text-[13px] leading-relaxed text-slate-600 mb-4 line-clamp-[12]">
          {artifact.description}
        </p>
      )}

      {artifact.tags.length > 0 && (
        <div className="flex gap-1.5 flex-wrap mb-5">
          {artifact.tags.map((t) => (
            <span key={t} className="text-[11px] text-slate-500 bg-slate-100 px-2 py-1 rounded-full">{t}</span>
          ))}
        </div>
      )}

      <div className="flex gap-2 flex-wrap">
        <button onClick={onOpen}
          className="px-3 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white transition-colors">
          Open artifact
        </button>
        <button onClick={onCopyId}
          className="px-3 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors">
          {copied ? 'Copied' : 'Copy ID for MCP'}
        </button>
        <button onClick={onEdit}
          className="px-3 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors">
          Edit
        </button>
        {/* A download is a copy into this machine's own Downloads folder, so it
            is offered whatever the domain — nothing crosses a boundary that the
            artifact has not already crossed by being on this laptop. */}
        <button onClick={onDownload} disabled={downloading || !hasContent}
          title={hasContent ? 'Save a copy to Downloads' : 'This artifact is a link only — there is no file to save'}
          className="px-3 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700
                     hover:bg-slate-50 disabled:opacity-40 transition-colors inline-flex items-center gap-1.5">
          <Download size={12} />
          {downloading ? 'Saving…' : 'Download'}
        </button>
        {/* Pushed to the right and given no fill: it is the one button here
            you cannot take back, so it should never be the one you hit by
            muscle memory. */}
        <button onClick={onDelete} title="Remove from the library"
          className="ml-auto px-3 py-2 rounded-lg text-xs font-semibold text-slate-400
                     hover:text-red-600 hover:bg-red-50 transition-colors inline-flex items-center gap-1.5">
          <Trash2 size={12} />
          Delete
        </button>
      </div>

      {/* The storage switch. Both directions write the destination before
          clearing the source, so a failure can never lose an artifact. */}
      {hasContent && (
        <div className="mt-5">
          <div className="text-[9.5px] font-bold uppercase tracking-widest text-slate-400 mb-2">
            Where the content lives
          </div>
          <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50">
            {(['disk', 'db'] as const).map((pos) => {
              const active = pos === 'db' ? !!artifact.htmlContent : !artifact.htmlContent;
              return (
                <button
                  key={pos}
                  onClick={() => !active && onSetStorage(pos)}
                  disabled={storing}
                  title={pos === 'db'
                    ? 'Keep the content in Turso so it travels to your other machines'
                    : 'Keep the content on this machine only'}
                  className={cn(
                    'px-3 py-1.5 rounded-md text-[11.5px] font-semibold transition-colors inline-flex items-center gap-1.5',
                    active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                  )}
                >
                  {pos === 'db' ? <Database size={11} /> : <HardDrive size={11} />}
                  {pos === 'db' ? 'Database' : 'Disk'}
                </button>
              );
            })}
            {storing && <Loader2 size={13} className="animate-spin text-slate-400 self-center mx-2" />}
          </div>
        </div>
      )}

    </div>
  );
};

function resolveTypeKey(artifact: SavedArtifact): string {
  const t = (artifact.type ?? artifact.meta?.type ?? '').toLowerCase().trim();
  return t in ARTIFACT_TYPE_MAP ? t : 'other';
}

function resolveType(artifact: SavedArtifact): ArtifactTypeInfo {
  return ARTIFACT_TYPE_MAP[resolveTypeKey(artifact)];
}

// How long an artifact may go unchecked before the library says so. These are
// snapshots of a moving target — half of them say "steps 04-05 pending" or "as
// of 30 Nov" in their own text — and the working cycle here is two to three
// weeks, so that is the window. One number, change it here.
const STALE_AFTER_DAYS = 21;

// An artifact is as current as the last time it was VERIFIED, not the last time
// it was opened or touched: reading a stale page does not make it true, and
// neither does a script renaming a column.
//
// Deliberately NOT updatedAt. The vocabulary migration rewrote every row's
// metadata on 30 Nov, so updatedAt now says "a script touched this", not "the
// content changed" — every artifact in the library would have reported itself
// fresh, which is precisely the failure this is meant to catch. createdAt is
// when the content was actually written, so that is the honest floor.
function freshness(artifact: SavedArtifact) {
  const basis = artifact.lastVerified || artifact.createdAt;
  const days = Math.floor((Date.now() - new Date(basis).getTime()) / 86400000);
  return {
    days,
    stale: artifact.status === 'stale' || days >= STALE_AFTER_DAYS,
    verified: Boolean(artifact.lastVerified),
    label: artifact.lastVerified ? `checked ${days}d ago` : `unchecked · ${days}d`,
  };
}

// Prefer the short card line; fall back to the long description for artifacts
// that predate the split, trimmed so one row never becomes three.
function cardLine(artifact: SavedArtifact): string | undefined {
  if (artifact.summary) return artifact.summary;
  if (!artifact.description) return undefined;
  return artifact.description.length > 130
    ? `${artifact.description.slice(0, 130).trimEnd()}…`
    : artifact.description;
}

function ArtifactsPanel({
  artifacts,
  onAdd,
  onEdit,
  onDelete,
  onReplace,
  onView,
  onUpdate,
  openArtifactId,
  onOpened,
}: {
  artifacts: SavedArtifact[];
  onAdd: () => void;
  onEdit: (a: SavedArtifact) => void;
  onDelete: (id: string) => void;
  onReplace: (artifact: SavedArtifact) => void;
  onView: (id: string) => void;
  onUpdate: (id: string, updates: Partial<SavedArtifact>) => void;
  /** Open straight into this artifact's reader — set by a talk track's link. */
  openArtifactId?: string | null;
  onOpened?: () => void;
}) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTagFilter, setActiveTagFilter] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [viewingArtifact, setViewingArtifact] = useState<SavedArtifact | null>(null);

  // Deep link in from a talk track. Cleared immediately so closing the reader
  // doesn't bounce straight back into it.
  useEffect(() => {
    if (!openArtifactId) return;
    const target = artifacts.find((a) => a.id === openArtifactId);
    if (target) setViewingArtifact(target);
    onOpened?.();
  }, [openArtifactId, artifacts, onOpened]);

  // The table's own controls. Sorting defaults to most-recently-opened because
  // that is the question you ask most; everything else is a click away.
  type SortKey = 'title' | 'type' | 'summary' | 'topic' | 'updated' | 'opened';
  const [sortKey, setSortKey] = useState<SortKey>('opened');
  const [sortDir, setSortDir] = useState<1 | -1>(-1);
  const [topicFilter, setTopicFilter] = useState<string | null>(null);
  const [neverOnly, setNeverOnly] = useState(false);
  const [noSummaryOnly, setNoSummaryOnly] = useState(false);
  // The row whose reader panel is open. Null means the table has the full width.
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Column widths, as percentages that always total 100. They live in
  // localStorage rather than Turso on purpose: how wide you like a column is a
  // property of this screen, not of the data, and it should not travel to
  // another machine with a different window.
  // Versioned: a width you dragged once is remembered forever, so shipping new
  // DEFAULT_COLS without a new key changes nothing for the one person who has
  // actually used this table. v2 is the title-first set below.
  const COL_KEY = 'artifactColumnWidths.v2';
  // These sum to 100 deliberately. Under table-fixed a short sum is spread back
  // over the columns proportionally, so a 92 total silently re-inflated whichever
  // column was already widest — the widths you set were never quite the widths
  // you got.
  //
  // The TITLE gets the widest column, because the title is what you scan by.
  // It used to be the narrowest content column at 20% — 223px against the
  // summary's 368px — and the measured result was 24 of 33 titles clipped
  // mid-word: "Cortex Factory — /und…", "Equity Ask — Pay vs Sc…". The one
  // field you actually search by, hidden to protect a summary you read second.
  // The longest title in the library is 53 characters and lands inside 390px,
  // so 34% holds it whole at any sane window. The summary truncates instead:
  // it is a sentence, and a clipped sentence still reads.
  // "yesterday" and "14d ago" are the widest things the two date columns ever
  // hold, so 8% each is plenty and the slack goes to the title.
  const DEFAULT_COLS = [36, 10, 25, 13, 8, 8];
  const MIN_COL = 8;
  const [colWidths, setColWidths] = useState<number[]>(() => {
    try {
      const raw = localStorage.getItem(COL_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      // Guard the shape as well as the presence: a stale key from an earlier
      // column set would otherwise render a table with the wrong number of
      // columns and no way back to the default.
      if (Array.isArray(parsed) && parsed.length === DEFAULT_COLS.length
          && parsed.every((n) => typeof n === 'number' && n >= MIN_COL)) {
        return parsed;
      }
    } catch { /* unreadable or blocked storage — the defaults are fine */ }
    return DEFAULT_COLS;
  });
  const persistCols = (next: number[]) => {
    setColWidths(next);
    try { localStorage.setItem(COL_KEY, JSON.stringify(next)); } catch { /* not worth failing over */ }
  };

  // Dragging a divider trades width between the two columns it sits between,
  // so the table always still totals 100% and nothing reflows off-screen.
  const startColDrag = (i: number, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const table = (e.currentTarget as HTMLElement).closest('table');
    const totalPx = table?.getBoundingClientRect().width ?? 1;
    const startX = e.clientX;
    const start = [...colWidths];
    const pair = start[i] + start[i + 1];

    const onMove = (ev: MouseEvent) => {
      const deltaPct = ((ev.clientX - startX) / totalPx) * 100;
      const left = Math.min(pair - MIN_COL, Math.max(MIN_COL, start[i] + deltaPct));
      const next = [...start];
      next[i] = left;
      next[i + 1] = pair - left;
      setColWidths(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setColWidths((w) => { try { localStorage.setItem(COL_KEY, JSON.stringify(w)); } catch { /* ignore */ } return w; });
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    // Held on the body, or the cursor flickers back to a text caret the moment
    // the pointer leaves the 5px handle mid-drag.
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const toggleSort = (k: SortKey) => {
    if (sortKey === k) setSortDir((d) => (d === 1 ? -1 : 1));
    else { setSortKey(k); setSortDir(k === 'opened' ? -1 : 1); }
  };
  // Filters are mutually exclusive on purpose: stacking "never opened" with a
  // shelf gives you an empty table and no clue why.
  const pickChip = (next: { topic?: string | null; never?: boolean; noSummary?: boolean }) => {
    setTopicFilter(next.topic ?? null);
    setNeverOnly(next.never ?? false);
    setNoSummaryOnly(next.noSummary ?? false);
    setSelectedId(null);
  };
  const [viewingHtml, setViewingHtml] = useState<string | null>(null);
  const [viewingLoading, setViewingLoading] = useState(false);
  // The reader's thumbnail. Kept here rather than in ArtifactReader because the
  // read is async and the selection can change mid-flight — a sequence guard
  // needs to outlive the panel that triggered it, or a slow read lands on top
  // of the artifact you picked next.
  const [readerHtml, setReaderHtml] = useState<string | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const readerSeq = useRef(0);
  // Presentation mode: the artifact alone, edge to edge. P in, Esc out.
  const [presenting, setPresenting] = useState(false);
  const viewerFrame = useRef<HTMLIFrameElement | null>(null);

  const closeViewer = () => { setViewingArtifact(null); setViewingHtml(null); setPresenting(false); };

  // The artifact renders from srcDoc with allow-same-origin, so once you click
  // into the page itself the keystroke lands on ITS document and never reaches
  // ours — which is exactly when you would reach for P, having just scrolled
  // the thing you want to present. So the handler goes inside the frame too.
  //
  // It has to be attached on LOAD, not when this effect runs: at that point the
  // frame still holds its initial blank document, and srcDoc replaces the whole
  // document a tick later, taking any listener on it with it.
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  const frameKeyProxy = useRef((e: Event) => keyHandler.current(e as KeyboardEvent));
  const attachFrameKeys = (frame: HTMLIFrameElement | null) => {
    try { frame?.contentDocument?.addEventListener('keydown', frameKeyProxy.current); }
    catch { /* cross-origin — the window listener still covers the chrome */ }
  };

  useEffect(() => {
    if (!viewingArtifact) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.key === 'p' || e.key === 'P') { e.preventDefault(); setPresenting((v) => !v); }
      else if (e.key === 'Escape') {
        e.preventDefault();
        // Esc steps out one level at a time: presentation first, then the
        // viewer. Closing both at once loses your place in the library.
        //
        // Read `presenting` straight from the closure rather than branching
        // inside a setState updater — an updater is render-phase and React
        // may run it twice, so closing the viewer from in there fires the
        // side effect twice and the two levels collapse into one.
        if (presenting) setPresenting(false);
        else closeViewer();
      }
    };
    keyHandler.current = onKey;
    window.addEventListener('keydown', onKey);
    // Covers the case where the frame finished loading before this ran.
    attachFrameKeys(viewerFrame.current);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewingArtifact, viewingHtml, presenting]);

  // Hover preview. Titles and one summary line only go so far when half the
  // library is a wall of V4 documents — seeing the page is how you tell them
  // apart. Only ever ONE preview is mounted (these run to 1.6MB), and it loads
  // after a short dwell so sweeping the list doesn't read sixteen files.
  const [preview, setPreview] = useState<{ id: string; html: string } | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const hoverSeq = useRef(0);

  const cancelHover = () => {
    if (hoverTimer.current !== null) { window.clearTimeout(hoverTimer.current); hoverTimer.current = null; }
    hoverSeq.current += 1; // invalidate any read already in flight
    setPreview(null);
  };

  const startHover = (artifact: SavedArtifact) => {
    cancelHover();
    if (!artifact.filePath && !artifact.htmlContent) return; // nothing to render
    const seq = hoverSeq.current;
    hoverTimer.current = window.setTimeout(async () => {
      let html = artifact.htmlContent || null;
      if (!html && artifact.filePath) {
        try {
          const bytes: number[] = await invoke('read_knowledge_file', { path: artifact.filePath });
          html = new TextDecoder().decode(new Uint8Array(bytes));
        } catch { return; }
      }
      // The pointer moved on while we were reading — drop it.
      if (!html || seq !== hoverSeq.current) return;
      setPreview({ id: artifact.id, html });
    }, 450);
  };

  useEffect(() => () => { if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current); }, []);

  const openInWindow = async (artifact: SavedArtifact) => {
    if (!artifact.url) return;
    try {
      const label = `artifact-${artifact.id}`;
      const existing = await WebviewWindow.getByLabel(label);
      if (existing) {
        await existing.setFocus();
        return;
      }
      const win = new WebviewWindow(label, {
        url: artifact.url,
        title: artifact.title,
        width: 1200,
        height: 800,
        center: true,
        focus: true,
      });
      win.once('tauri://error', () => {
        shellOpen(artifact.url!).catch(() => {});
      });
    } catch {
      shellOpen(artifact.url).catch(() => {});
    }
  };

  // One click opens the artifact itself — never an interstitial with a button
  // on it. Where the content lives decides which viewer opens, not the user.
  const handleCardClick = async (artifact: SavedArtifact) => {
    onView(artifact.id);
    setFlashId(artifact.id);
    setTimeout(() => setFlashId(null), 300);

    let html: string | null = artifact.htmlContent || null;

    // Local copy on disk — the normal path once artifacts carry their HTML.
    if (artifact.filePath) {
      setViewingArtifact(artifact);
      setViewingHtml(null);
      setViewingLoading(true);
      try {
        const bytes: number[] = await invoke('read_knowledge_file', { path: artifact.filePath });
        html = new TextDecoder().decode(new Uint8Array(bytes));
      } catch {
        // File moved or unreadable — fall back to whatever else we have.
      }
      setViewingLoading(false);
      if (html) {
        setViewingHtml(html);
        return;
      }
      setViewingArtifact(null);
    }

    if (html) {
      setViewingArtifact(artifact);
      setViewingHtml(html);
      return;
    }

    // No local copy. claude.ai refuses to be framed, so an inline panel could
    // only ever show a dead end with an "Open in Window" button on it. Skip
    // the middleman and open the real thing.
    if (artifact.url) {
      openInWindow(artifact);
      return;
    }

    // No content and no URL: metadata is all there is to show.
    setViewingArtifact(artifact);
    setViewingHtml(null);
  };

  // Fetch an artifact's HTML from wherever it currently lives. Returns null
  // only when there is genuinely nothing to read.
  const readArtifactHtml = async (artifact: SavedArtifact): Promise<string | null> => {
    if (artifact.htmlContent) return artifact.htmlContent;
    if (!artifact.filePath) return null;
    const bytes: number[] = await invoke('read_knowledge_file', { path: artifact.filePath });
    const html = new TextDecoder().decode(new Uint8Array(bytes));
    return html.length > 0 ? html : null;
  };

  // Load the thumbnail for whichever row is selected. Every exit path clears
  // the previous artifact's HTML first, so a slow or failed read can never
  // leave the last artifact's page sitting under a new artifact's title.
  useEffect(() => {
    const seq = ++readerSeq.current;
    const target = selectedId ? artifacts.find((a) => a.id === selectedId) : null;
    setReaderHtml(null);
    if (!target) { setReaderLoading(false); return; }
    if (!target.htmlContent && !target.filePath) { setReaderLoading(false); return; }
    setReaderLoading(true);
    readArtifactHtml(target)
      .then((html) => { if (seq === readerSeq.current) setReaderHtml(html); })
      .catch(() => { /* file moved, or no Tauri bridge — the panel says so */ })
      .finally(() => { if (seq === readerSeq.current) setReaderLoading(false); });
  }, [selectedId, artifacts]);

  // Where an artifact's content lives. A download is a copy into the user's own
  // Downloads folder, which is this machine either way, so it is offered for
  // every artifact regardless of domain.
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const downloadArtifact = async (artifact: SavedArtifact) => {
    setDownloadingId(artifact.id);
    try {
      const html = await readArtifactHtml(artifact);
      if (!html) {
        alert('There is no content to download — this artifact is a link only.');
        return;
      }
      const name = artifact.fileName || `${slugForFile(artifact.title)}.html`;
      const path = await invoke<string>('save_to_downloads', { filename: name, content: html });
      await invoke('reveal_in_finder', { path });
    } catch (err) {
      alert(`Could not download the file.\n\n${String(err)}`);
    } finally {
      setDownloadingId(null);
    }
  };

  // The storage switch. Either direction, any domain — the gate is a question
  // rather than a refusal.
  //
  // It used to refuse 'work' outright. That was the right shape while the rule
  // was "work content never goes in the database", but the real line is IP,
  // and domain is a crude stand-in for it: most work-domain artifacts here are
  // process definitions Matthew wrote, which are his to carry, while a product
  // spec is not. Nothing in the data distinguishes them, so the person does —
  // once, per artifact, at the moment of moving it, with the actual stake
  // spelled out (the Turso token is inlined into the .app, so the database is
  // readable by anyone holding the bundle).
  //
  // Both directions write the destination BEFORE clearing the source. Several
  // artifacts exist only in the database; stripping first would destroy them.
  const [storingId, setStoringId] = useState<string | null>(null);
  const [confirmToDb, setConfirmToDb] = useState<SavedArtifact | null>(null);
  const setStorage = async (artifact: SavedArtifact, target: 'disk' | 'db') => {
    // Work content entering the database is the one move worth a pause.
    if (target === 'db' && !domainKeepsContentInDb(artifact.domain) && confirmToDb?.id !== artifact.id) {
      setConfirmToDb(artifact);
      return;
    }
    setConfirmToDb(null);
    setStoringId(artifact.id);
    try {
      if (target === 'db') {
        if (artifact.htmlContent) return;            // already there
        const html = await readArtifactHtml(artifact);
        if (!html) { alert('There is no file to read, so nothing was changed.'); return; }
        onUpdate(artifact.id, { htmlContent: html });
        return;
      }

      // → disk
      if (!artifact.htmlContent) return;             // already there
      let path = artifact.filePath;
      let name = artifact.fileName;

      // If a file is already there and readable, trust it rather than
      // overwriting — the copy on disk may well be newer than the one in the
      // database.
      let onDisk = false;
      if (path) {
        try {
          const bytes: number[] = await invoke('read_knowledge_file', { path });
          onDisk = bytes.length > 0;
        } catch { onDisk = false; }
      }
      if (!onDisk) {
        name = `${slugForFile(artifact.title)}.html`;
        path = await invoke<string>('save_artifact_file', { filename: name, content: artifact.htmlContent });
      }

      // Only now is it safe to let go of the database copy. Explicit null, not
      // undefined — Drizzle skips undefined columns, so undefined would leave
      // the old content sitting in Turso.
      onUpdate(artifact.id, { filePath: path, fileName: name, htmlContent: null, textContent: null });
    } catch (err) {
      // Something failed — say so and change NOTHING. Leaving the artifact as
      // it was is the right outcome; silently stripping is not.
      alert(`Could not move the content, so nothing was changed.\n\n${String(err)}`);
    } finally {
      setStoringId(null);
    }
  };

  const handleCopyId = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    navigator.clipboard.writeText(id).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    });
  };

  // Collect all unique tags across all artifacts for filter chips. One library,
  // so every tag is on offer — there is no second view a tag could belong to.
  const allTags = Array.from(new Set(artifacts.flatMap((a) => a.tags))).sort();

  // Keyword + tag filter
  const q = searchQuery.toLowerCase().trim();
  const filtered = artifacts.filter((a) => {
    if (activeTagFilter && !a.tags.includes(activeTagFilter)) return false;
    if (!q) return true;
    // `a.topic` is the shelf the table actually renders; `meta.topic` is the
    // pre-split legacy field and is empty on most rows. Searching only the
    // latter meant typing a shelf name you could SEE in the Shelf column
    // returned nothing — which is also why the topic chips looked load-bearing.
    // Summary is here for the same reason: it is the "What it says" column.
    const hay = [
      a.title, a.description, a.summary || '', a.tags.join(' '),
      a.fileName || '', a.topic || '', a.meta?.topic || '',
    ].join(' ').toLowerCase();
    return q.split(/\s+/).every((word) => hay.includes(word));
  });

  // Chip filters sit on top of the keyword/tag filter above.
  const chipped = filtered.filter((a) => {
    if (topicFilter && (a.topic || '').trim() !== topicFilter) return false;
    if (neverOnly && a.lastViewedAt) return false;
    if (noSummaryOnly && a.summary) return false;
    return true;
  });

  // Sort by whichever column header was last clicked. 'opened' falls back to
  // createdAt so a never-opened artifact still has a position rather than
  // collapsing to epoch zero and pinning itself to one end forever.
  const openedAt = (a: SavedArtifact) =>
    new Date(a.lastViewedAt || a.createdAt).getTime();
  const sortValue = (a: SavedArtifact): string | number =>
    sortKey === 'title' ? a.title.toLowerCase()
    : sortKey === 'type' ? (a.type || 'other').toLowerCase()
    : sortKey === 'summary' ? (a.summary || '').toLowerCase()
    : sortKey === 'topic' ? (a.topic || '').trim().toLowerCase()
    : sortKey === 'updated' ? new Date(artifactTouchedAt(a)).getTime()
    : openedAt(a);
  const sorted = [...chipped].sort((a, b) => {
    const x = sortValue(a), y = sortValue(b);
    return (x < y ? -1 : x > y ? 1 : 0) * sortDir;
  });

  // Starred rides above every shelf and above whatever column you sorted by.
  // That is the whole point of a star: these are not the ones you find by
  // sorting, they are the ones you keep coming back to, so they sit at the top
  // regardless. Most recently starred first within the group.
  const starred = sorted
    .filter((a) => a.starredAt)
    .sort((a, b) => new Date(b.starredAt!).getTime() - new Date(a.starredAt!).getTime());
  const rows = [...starred, ...sorted.filter((a) => !a.starredAt)];

  const selected = rows.find((a) => a.id === selectedId) ?? null;

  // Shelve by topic — what the artifact is ABOUT. You go looking for "the
  // Meridian one", never "the handoff one", so subject is the shelf and type
  // stays as the coloured dot. Searching flattens the shelves.
  // Domain never appears here: each domain is its own view.
  const grouped: Record<string, SavedArtifact[]> = {};
  for (const a of sorted) {
    const key = (a.topic || '').trim() || UNFILED;
    (grouped[key] ||= []).push(a);
  }
  // Biggest shelf first, alphabetical to break ties, Unfiled always last so
  // it reads as a to-do rather than a category.
  const topicKeys = Object.keys(grouped).sort((a, b) => {
    if (a === UNFILED) return 1;
    if (b === UNFILED) return -1;
    return grouped[b].length - grouped[a].length || a.localeCompare(b);
  });
  const showGrouped = !activeTagFilter && !q;


  return (
    <div className="h-full flex flex-col gap-4">
      {/* Toolbar */}
      <div className="flex items-center gap-3">
        <div className="flex-1 flex items-center gap-2 px-3 py-2.5 bg-white border border-slate-200 rounded-xl focus-within:ring-2 focus-within:ring-indigo-500 focus-within:border-transparent transition-all">
          <Search size={14} className="text-slate-400 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by title, summary, shelf, or tag…"
            className="flex-1 text-sm bg-transparent outline-none text-slate-700 placeholder:text-slate-400"
          />
          {searchQuery && (
            <button onClick={() => setSearchQuery('')} className="text-slate-400 hover:text-slate-600">
              <X size={13} />
            </button>
          )}
        </div>
        <button
          onClick={onAdd}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white transition-colors shadow-sm shrink-0"
        >
          <Plus size={13} />
          Save
        </button>
      </div>

      {/* Chips, and only the ones that earn a permanent row.

          There were nineteen here, sixteen of them shelves, stacked three rows
          deep and costing 125px above a table whose first artifact already
          started 345px down a 900px window. NINE of them matched exactly one
          artifact — a filter that takes 31 down to 1 is a bookmark wearing a
          filter's clothes, and it charged every other visit for the privilege.
          Worse, the shelves had drifted into near-duplicates ("Fast Start" and
          "Fast Start — Provisioning" are the same programme), so the chip you
          wanted was often two chips.
          Search does this better now that it actually reads `topic`: typing
          "fast start" finds both shelves at once, which no single chip can.
          Topic still filters in one click — from the Shelf cell on any row,
          where you are already looking at the shelf you mean. */}
      {artifacts.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          <Chip label={`All ${artifacts.length}`} on={!topicFilter && !neverOnly && !noSummaryOnly}
            onClick={() => pickChip({})} />
          {artifacts.some((a) => !a.lastViewedAt) && (
            <Chip label="Never opened" count={artifacts.filter((a) => !a.lastViewedAt).length}
              on={neverOnly} onClick={() => pickChip({ never: !neverOnly })} />
          )}
          {artifacts.some((a) => !a.summary) && (
            <Chip label="Needs summary" count={artifacts.filter((a) => !a.summary).length}
              on={noSummaryOnly} onClick={() => pickChip({ noSummary: !noSummaryOnly })} />
          )}
          {/* The one shelf currently filtered, shown so a filtered table never
              looks like a shrunken library, and clearable where it stands. */}
          {topicFilter && (
            <>
              <span className="w-px h-4 bg-slate-200 mx-1" />
              <button
                onClick={() => pickChip({})}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-medium bg-slate-900 text-white"
              >
                {topicFilter}
                <span className="opacity-60">{grouped[topicFilter]?.length ?? 0}</span>
                <X size={11} />
              </button>
            </>
          )}
        </div>
      )}

      {sorted.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center">
            <FileText size={22} className="text-slate-400" />
          </div>
          {/* An empty table after a chip click is not an empty library, and
              offering "Save your first artifact" there reads as data loss. */}
          {artifacts.length > 0 ? (
            <>
              <p className="text-slate-500 font-medium">Nothing matches that filter</p>
              <button
                onClick={() => { pickChip({}); setSearchQuery(''); setActiveTagFilter(null); }}
                className="mt-1 px-4 py-2 rounded-lg text-sm font-medium border border-slate-200 text-slate-600 hover:bg-slate-50 transition-colors"
              >
                Clear filters
              </button>
            </>
          ) : (
          <>
          <p className="text-slate-500 font-medium">No saved artifacts yet</p>
          <p className="text-slate-400 text-sm max-w-xs">
            Save a Claude artifact URL here to open it instantly as a native window.
          </p>
          <button
            onClick={onAdd}
            className="mt-1 flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white transition-colors"
          >
            <Plus size={14} />
            Save your first artifact
          </button>
          </>
          )}
        </div>
      ) : (
        <div className="flex-1 flex min-h-0">
          {/* The table. No max-width: this is a SCANNING column, not a reading
              one. It used to carry max-w-3xl (768px), copied from the artifact
              VIEWER where that cap is correct for prose — which capped the list
              at a third of the window and truncated every summary to protect
              whitespace that held nothing. */}
          <div className="flex-1 min-w-0 overflow-auto pb-4">
            {/* table-fixed is load-bearing: without it a table sizes to its CONTENT,
                  the percentage widths become suggestions, and `truncate` never
                  engages because the cell just grows. That is what put a
                  horizontal scrollbar under the list. */}
            {/* The floor matters: the column percentages are measured against a
                  wide window (the longest title renders at 356px, the longest
                  summary at 680px). Below about 880px those shares crush titles
                  to three characters, so the table scrolls instead — a scrollbar
                  is a better failure than unreadable rows. */}
            <table className="w-full min-w-[880px] table-fixed border-collapse text-sm">
              <thead>
                <tr>
                  <SortHeader label="Artifact"     k="title"   width={`${colWidths[0]}%`} sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} onResize={(e) => startColDrag(0, e)} onResetWidths={() => persistCols(DEFAULT_COLS)} />
                  <SortHeader label="Kind"         k="type"    width={`${colWidths[1]}%`} sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} onResize={(e) => startColDrag(1, e)} onResetWidths={() => persistCols(DEFAULT_COLS)} />
                  <SortHeader label="What it says" k="summary" width={`${colWidths[2]}%`} sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} onResize={(e) => startColDrag(2, e)} onResetWidths={() => persistCols(DEFAULT_COLS)} />
                  <SortHeader label="Shelf"        k="topic"   width={`${colWidths[3]}%`} sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} onResize={(e) => startColDrag(3, e)} onResetWidths={() => persistCols(DEFAULT_COLS)} />
                  <SortHeader label="Updated"      k="updated" width={`${colWidths[4]}%`} sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} onResize={(e) => startColDrag(4, e)} onResetWidths={() => persistCols(DEFAULT_COLS)} align="right" />
                  <SortHeader label="Opened"       k="opened"  width={`${colWidths[5]}%`} sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} align="right" />
                </tr>
              </thead>
              <tbody>
                {(() => {
                  // Shelf separators appear only when you sort BY shelf, so the
                  // grouped view survives as something you ask for rather than
                  // ten permanent headers over an average of two rows each.
                  let lastShelf: string | null = null;
                  let starHeaded = false;   // the "Starred" header is written once
                  let restHeaded = false;   // and so is the one that closes it
                  return rows.map((artifact) => {
                    const isStarred = !!artifact.starredAt;
                    const starHead = isStarred && !starHeaded;
                    if (starHead) starHeaded = true;
                    // The second header only earns its place once something is
                    // starred. With nothing starred, the list is just the list.
                    const restHead = !isStarred && starred.length > 0 && !restHeaded;
                    if (restHead) { restHeaded = true; lastShelf = null; }
                    const shelf = (artifact.topic || '').trim() || UNFILED;
                    // Starred rows deliberately ignore shelf order, so the shelf
                    // separator belongs to the rest of the table only.
                    const sep = !isStarred && sortKey === 'topic' && shelf !== lastShelf;
                    if (sep) lastShelf = shelf;
                    return (
                      <React.Fragment key={artifact.id}>
                        {starHead && (
                          <tr>
                            <td colSpan={6} className="pt-1 pb-1.5 px-2.5">
                              <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-amber-600">
                                <Star size={11} className="fill-amber-400 text-amber-400" />
                                Starred
                              </span>
                            </td>
                          </tr>
                        )}
                        {restHead && (
                          <tr>
                            <td colSpan={6} className="pt-4 pb-1.5 px-2.5 text-[10px] font-bold uppercase tracking-widest text-slate-400">
                              Everything else
                            </td>
                          </tr>
                        )}
                        {sep && (
                          <tr>
                            <td colSpan={6} className="pt-4 pb-1.5 px-2.5 text-[10px] font-bold uppercase tracking-widest text-slate-400">
                              {shelf}
                            </td>
                          </tr>
                        )}
                        <ArtifactTableRow
                          onFilterShelf={(s) => pickChip({ topic: topicFilter === s ? null : s })}
                          shelfFiltered={topicFilter === shelf}
                          artifact={artifact}
                          selected={artifact.id === selectedId}
                          flashing={flashId === artifact.id}
                          onSelect={() => setSelectedId((id) => (id === artifact.id ? null : artifact.id))}
                        />
                      </React.Fragment>
                    );
                  });
                })()}
              </tbody>
            </table>
          </div>

          {/* Reader. Costs nothing until a row is picked, which is the whole
              difference from the hover preview it replaces: that one reserved
              half the window permanently and filled it only while the pointer
              happened to be still. */}
          {selected && (
            <aside className="w-[460px] shrink-0 border-l border-slate-200 overflow-y-auto">
              <ArtifactReader
                artifact={selected}
                onClose={() => setSelectedId(null)}
                onOpen={() => handleCardClick(selected)}
                onCopyId={(e) => handleCopyId(e, selected.id)}
                copied={copiedId === selected.id}
                onEdit={() => onEdit(selected)}
                onDelete={() => setConfirmDeleteId(selected.id)}
                onSetStorage={(target) => setStorage(selected, target)}
                storing={storingId === selected.id}
                onDownload={() => downloadArtifact(selected)}
                downloading={downloadingId === selected.id}
                previewHtml={readerHtml}
                previewLoading={readerLoading}
              />
            </aside>
          )}
        </div>
      )}

      {/* The hover preview that used to live here is gone. It reserved the
          right-hand half of the window permanently and filled it only while the
          pointer happened to rest on a row, and hover-to-preview fights
          click-to-select on a dense table — you get flicker running down the
          list. Clicking a row opens the reader instead. */}

      {viewingArtifact && (
        <div className="fixed inset-0 z-[200] flex" onClick={closeViewer}>
          {!presenting && <div className="flex-1 bg-black/40 backdrop-blur-sm" />}
          <div
            className={cn(
              'h-full bg-white flex flex-col transition-[width] duration-200',
              presenting ? 'w-full max-w-none' : 'w-[72%] max-w-5xl shadow-2xl'
            )}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Viewer header — the first thing presentation mode gets rid of. */}
            <div className={cn(
              'flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-100 shrink-0',
              presenting && 'hidden'
            )}>
              <div className="flex-1 min-w-0">
                {(() => {
                  const typeInfo = resolveType(viewingArtifact);
                  return (
                    <div className="flex items-center gap-1.5 mb-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${typeInfo.dot}`} />
                      <span className={`text-[9px] font-semibold uppercase tracking-wide ${typeInfo.chip}`}>
                        {typeInfo.label}
                      </span>
                      {domainKeepsContentInDb(viewingArtifact.domain) && (
                        <span className="text-[9px] font-semibold uppercase tracking-wide text-slate-400">
                          · {viewingArtifact.domain === 'practice' ? 'Practice' : 'Personal'}
                        </span>
                      )}
                    </div>
                  );
                })()}
                <h2 className="text-base font-semibold text-slate-900 leading-snug">{viewingArtifact.title}</h2>
                {(viewingArtifact.summary || viewingArtifact.description) && (
                  <p className="text-sm text-slate-500 mt-0.5 line-clamp-2">
                    {viewingArtifact.summary || viewingArtifact.description}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {viewingArtifact.url && (
                  <button
                    onClick={() => openInWindow(viewingArtifact)}
                    title="Open in native window"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors"
                  >
                    <ExternalLink size={11} />
                    Open in Window
                  </button>
                )}
                {viewingArtifact.url && (
                  <button
                    onClick={() => shellOpen(viewingArtifact.url!)}
                    title="Open in Claude to edit"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors"
                  >
                    <ExternalLink size={11} />
                    Claude
                  </button>
                )}
                {/* Discoverability: nobody guesses a hotkey. The button says
                    what the key is, so it only has to be read once. */}
                <button
                  onClick={() => setPresenting(true)}
                  title="Presentation mode (P)"
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors"
                >
                  Present
                  <kbd className="text-[9px] font-semibold text-slate-400 border border-slate-200 rounded px-1 py-0.5">P</kbd>
                </button>
                <button
                  onClick={closeViewer}
                  className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 transition-colors"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* With the header gone there is nothing on screen telling you how
                to get out, so say it — briefly, and over the top corner where
                it cannot cover the artifact's own title. */}
            {presenting && (
              <button
                onClick={() => setPresenting(false)}
                className="fixed top-4 right-4 z-10 flex items-center gap-2 px-3 py-1.5 rounded-lg
                           bg-slate-900/70 text-white text-[11px] font-medium backdrop-blur-sm
                           opacity-40 hover:opacity-100 transition-opacity"
              >
                Exit
                <kbd className="text-[9px] font-semibold border border-white/30 rounded px-1 py-0.5">esc</kbd>
              </button>
            )}

            {/* Viewer body */}
            <div className="flex-1 overflow-hidden">
              {viewingLoading ? (
                <div className="h-full flex items-center justify-center">
                  <Loader2 size={24} className="text-indigo-400 animate-spin" />
                </div>
              ) : viewingHtml ? (
                <iframe
                  ref={viewerFrame}
                  onLoad={(e) => attachFrameKeys(e.currentTarget)}
                  srcDoc={viewingHtml}
                  className="w-full h-full border-0"
                  sandbox="allow-scripts allow-same-origin"
                  title={viewingArtifact.title}
                />
              ) : (
                <div className="p-6 space-y-4">
                  {viewingArtifact.meta?.anchorDecision && (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                      <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide mb-1">Key Decision</p>
                      <p className="text-sm text-amber-900">{viewingArtifact.meta.anchorDecision}</p>
                    </div>
                  )}
                  {viewingArtifact.meta?.topic && (
                    <div>
                      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Topic</p>
                      <p className="text-sm text-slate-700">{viewingArtifact.meta.topic}</p>
                    </div>
                  )}
                  {viewingArtifact.tags.length > 0 && (
                    <div>
                      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">Tags</p>
                      <div className="flex flex-wrap gap-1.5">
                        {viewingArtifact.tags.map((t) => (
                          <span key={t} className="px-2 py-0.5 bg-slate-100 text-slate-600 rounded-full text-xs">{t}</span>
                        ))}
                      </div>
                    </div>
                  )}
                  <p className="text-sm text-slate-400 italic">No content stored locally and no Claude URL — nothing to open.</p>
                </div>
              )}
            </div>

            {/* Viewer footer */}
            <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-slate-100 bg-slate-50 shrink-0">
              <div className="flex items-center gap-3 text-[11px] text-slate-400">
                {viewingArtifact.meta?.score !== undefined && (
                  <span className="font-semibold text-slate-600">Understanding: {viewingArtifact.meta.score}%</span>
                )}
                <span>
                  {viewingArtifact.lastViewedAt
                    ? `Last viewed ${new Date(viewingArtifact.lastViewedAt).toLocaleDateString()}`
                    : `Created ${new Date(viewingArtifact.createdAt).toLocaleDateString()}`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={(e) => { e.stopPropagation(); onEdit(viewingArtifact); setViewingArtifact(null); }}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-slate-200 text-slate-600 hover:bg-white transition-colors"
                >
                  <Edit3 size={11} />
                  Edit Details
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* The IP checkpoint. Not "are you sure?" — a specific question, asked
          once per move, because the person is the only thing that can tell a
          process he wrote from a client's material. */}
      {confirmToDb && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-2xl p-6 w-[420px]">
            <h2 className="text-base font-semibold text-slate-800">Put this in the database?</h2>
            <p className="text-[13px] font-semibold text-slate-900 mt-2">{confirmToDb.title}</p>
            <div className="mt-3 rounded-lg bg-amber-50 border border-amber-200 p-3 text-[12px] leading-relaxed text-amber-900">
              The Turso token is baked into the app bundle, so anything in the database can be read
              by anyone who has a copy of The Ball. Fine for a process you wrote. Not fine for
              client material, customer data, or anything you would not carry out of Rezolve.
            </div>
            <div className="flex items-center gap-2 mt-5">
              <button onClick={() => setConfirmToDb(null)}
                className="ml-auto px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
                Cancel
              </button>
              <button
                onClick={() => setStorage(confirmToDb, 'db')}
                className="px-4 py-2 text-sm rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 font-medium"
              >
                No IP in here — store it
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete confirm. The dialog works out what is ACTUALLY lost rather than
          asking "are you sure?" about an unknown. The two cases are not alike:
          an artifact with a file on disk loses only its library entry, while a
          database-only artifact is gone for good — three of the delivery
          artifacts are in exactly that state. */}
      {confirmDeleteId && (() => {
        const doomed = artifacts.find((a) => a.id === confirmDeleteId);
        if (!doomed) return null;
        const onDisk = !!doomed.filePath;
        const onlyCopy = !onDisk && !!doomed.htmlContent;
        return (
          <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
            <div className="bg-white rounded-xl shadow-2xl p-6 w-[400px]">
              <h2 className="text-base font-semibold text-slate-800">Delete this artifact?</h2>
              <p className="text-[13px] font-semibold text-slate-900 mt-2">{doomed.title}</p>

              <div className={cn('mt-3 rounded-lg p-3 text-[12px] leading-relaxed',
                onlyCopy ? 'bg-red-50 border border-red-200 text-red-800'
                         : 'bg-slate-50 border border-slate-200 text-slate-600')}>
                {onlyCopy ? (
                  <>
                    <b>This is the only copy.</b> The content lives in the database and
                    there is no file on disk, so deleting it cannot be undone. Download
                    it first if you might want it back.
                  </>
                ) : onDisk ? (
                  <>
                    Only the library entry goes. The file stays on disk at{' '}
                    <span className="font-mono text-[11px] break-all">{doomed.fileName}</span>,
                    so you can always save it again.
                  </>
                ) : (
                  <>This artifact is a link only — there is no content to lose.</>
                )}
              </div>

              <div className="flex items-center gap-2 mt-5">
                {onlyCopy && (
                  <button
                    onClick={() => downloadArtifact(doomed)}
                    disabled={downloadingId === doomed.id}
                    className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200
                               text-slate-700 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    <Download size={12} />
                    {downloadingId === doomed.id ? 'Saving…' : 'Download first'}
                  </button>
                )}
                <button onClick={() => setConfirmDeleteId(null)}
                  className="ml-auto px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
                  Cancel
                </button>
                <button
                  onClick={() => {
                    onDelete(confirmDeleteId);
                    setConfirmDeleteId(null);
                    // The reader is showing the row that no longer exists.
                    if (selectedId === confirmDeleteId) setSelectedId(null);
                  }}
                  className="px-4 py-2 text-sm rounded-lg bg-red-600 text-white hover:bg-red-700 font-medium"
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

// ── helpers ───────────────────────────────────────────────────────────────────

function extractHtmlTitle(html: string): string {
  const match = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return match ? match[1].trim() : '';
}

function extractHtmlText(html: string): string {
  // Remove script and style blocks first, then strip tags
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');
  const d = document.createElement('div');
  d.innerHTML = cleaned;
  return (d.textContent || d.innerText || '').replace(/\s+/g, ' ').trim();
}

// ── ArtifactModal ─────────────────────────────────────────────────────────────

function ArtifactModal({
  initial,
  knownTopics,
  defaultDomain,
  onSave,
  onCancel,
}: {
  initial: SavedArtifact | null;
  // Existing shelves, most-used first. Offered as one-click chips because the
  // whole point of a topic is that it is reused — a free-text box alone breeds
  // "Retail CC V4", "Retail CC — V4" and "RetailCC v4" within a week.
  knownTopics: string[];
  defaultDomain: 'work' | 'personal';
  onSave: (data: Omit<SavedArtifact, 'id' | 'createdAt'>) => void;
  onCancel: () => void;
}) {
  const [url, setUrl] = useState(initial?.url ?? '');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [summary, setSummary] = useState(initial?.summary ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [topic, setTopic] = useState(initial?.topic ?? '');
  const [type, setType] = useState<string>(initial?.type ?? 'other');
  const [domain, setDomain] = useState<ArtifactDomain>(initial?.domain ?? defaultDomain);
  const [tagInput, setTagInput] = useState(initial?.tags.join(', ') ?? '');

  const trimmedTopic = topic.trim();
  const SUMMARY_MAX = 120;

  const handleSave = () => {
    if (!title.trim()) return;
    const tags = tagInput.split(',').map((t) => t.trim()).filter(Boolean);
    onSave({
      // Every field the library groups, filters or renders by is set here.
      // Before this existed, anything added in-app arrived with no topic and
      // no summary and could only be fixed by a script.
      url: url.trim() || undefined,
      title: title.trim(),
      summary: summary.trim() || undefined,
      description: description.trim(),
      topic: trimmedTopic || undefined,
      type: type as SavedArtifact['type'],
      domain,
      tags,
    });
  };

  const label = 'text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5 block';
  const field =
    'w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500';

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="bg-white rounded-xl shadow-2xl w-[620px] max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 pt-5 pb-3">
          <h2 className="text-base font-semibold text-slate-800">
            {initial ? 'Edit artifact' : 'Save artifact'}
          </h2>
          <button onClick={onCancel} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-600 transition-colors">
            <X size={15} />
          </button>
        </div>

        <div className="px-6 pb-2 flex flex-col gap-3.5 overflow-y-auto">
          <div>
            <label className={label}>
              Title <span className="text-red-400">*</span>
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Topic — Qualifier"
              className={field}
              autoFocus
            />
          </div>

          <div>
            <div className="flex items-baseline justify-between mb-1.5">
              <label className={`${label} mb-0`}>
                Summary <span className="text-slate-400 font-normal normal-case">(the line on the card)</span>
              </label>
              <span className={cn('text-[11px] tabular-nums', summary.length > SUMMARY_MAX ? 'text-red-500' : 'text-slate-400')}>
                {summary.length}/{SUMMARY_MAX}
              </span>
            </div>
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="One line — what this is and why you'd open it"
              className={cn(field, summary.length > SUMMARY_MAX && 'border-red-300 focus:ring-red-400')}
            />
          </div>

          {/* Topic is the shelf the library groups by, so it gets the most room
              and the existing shelves sit right under it as one-click chips. */}
          <div>
            <label className={label}>Topic <span className="text-slate-400 font-normal normal-case">(the shelf it lives on)</span></label>
            <input
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              list="artifact-topics"
              placeholder="e.g. Retail CC — V4"
              className={field}
            />
            <datalist id="artifact-topics">
              {knownTopics.map((t) => <option key={t} value={t} />)}
            </datalist>
            {knownTopics.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {knownTopics.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTopic(trimmedTopic === t ? '' : t)}
                    className={cn(
                      'px-2 py-0.5 rounded-full text-[11px] border transition-colors',
                      trimmedTopic === t
                        ? 'bg-indigo-50 border-indigo-300 text-indigo-700 font-medium'
                        : 'bg-white border-slate-200 text-slate-500 hover:border-slate-300 hover:text-slate-700'
                    )}
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
            {!trimmedTopic && (
              <p className="text-[11px] text-amber-600 mt-1.5">
                No topic — this will sit under Unfiled until you give it one.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={label}>Type <span className="text-slate-400 font-normal normal-case">(its shape)</span></label>
              <select value={type} onChange={(e) => setType(e.target.value)} className={cn(field, 'bg-white')}>
                {TYPE_ORDER.map((k) => (
                  <option key={k} value={k}>{ARTIFACT_TYPE_MAP[k].label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={label}>Domain</label>
              <div className="flex rounded-lg border border-slate-200 p-0.5 gap-0.5">
                {(['work', 'practice', 'personal'] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDomain(d)}
                    className={cn(
                      'flex-1 px-2 py-1.5 text-sm rounded-md capitalize transition-colors',
                      domain === d
                        ? d === 'personal'
                          ? 'bg-emerald-50 text-emerald-700 font-medium'
                          : d === 'practice'
                            ? 'bg-indigo-50 text-indigo-700 font-medium'
                            : 'bg-slate-100 text-slate-800 font-medium'
                        : 'text-slate-500 hover:text-slate-700'
                    )}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Spelled out rather than implied: the governance rule is the whole
              reason domain exists, and it is invisible unless the form says it. */}
          <p className="text-[11px] text-slate-500 -mt-1.5 leading-relaxed">
            {domain === 'personal'
              ? 'Personal — yours, so a copy can be kept in the database and travel with you.'
              : domain === 'practice'
                ? 'Practice — your own method: a process or playbook you are defining. Business-related but yours, so a copy can be kept in the database. Not for client or product material.'
                : 'Work — company material. The file stays on this machine; only its path is stored.'}
          </p>

          <div>
            <label className={label}>Description <span className="text-slate-400 font-normal normal-case">(long version, used for search)</span></label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What it covers, what it concluded, who it was for…"
              rows={3}
              className={cn(field, 'resize-none')}
            />
          </div>

          <div>
            <label className={label}>
              Tags <span className="text-slate-400 font-normal normal-case">(comma-separated)</span>
            </label>
            <input
              type="text"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              placeholder="e.g. systems thinking, delivery, pre-sales"
              className={field}
            />
          </div>

          <div>
            <label className={label}>
              Claude URL <span className="text-slate-400 font-normal normal-case">(optional — to open and re-edit later)</span>
            </label>
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://claude.ai/artifact/…"
              className={field}
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 px-6 py-4 border-t border-slate-100 mt-1">
          <button onClick={onCancel} className="px-4 py-2 text-sm rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={!title.trim()}
            className="flex items-center gap-1.5 px-4 py-2 text-sm rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 font-medium disabled:opacity-40 transition-colors"
          >
            {initial ? 'Save changes' : 'Save artifact'}
          </button>
        </div>
      </div>
    </div>
  );
}
