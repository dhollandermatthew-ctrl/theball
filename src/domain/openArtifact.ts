import { invoke } from "@tauri-apps/api/core";
import { open as shellOpen } from "@tauri-apps/plugin-shell";
import { SavedArtifact } from "./types";

// =====================================================================
// Opening an artifact in a window of its own.
//
// The Ball is ONE window. Routing the app to the Library tab to show an
// artifact therefore hides whatever you were looking at — which is fine when
// you went looking for the artifact, and wrong when the artifact is the thing
// you are talking OVER. Prep is a two-screen job: the talk track on one, the
// deck or page on the other.
//
// So this hands the artifact to the OS, which gives a real draggable window.
// The in-app reader is still the right answer when you are reading; this is
// the right answer when you are presenting.
// =====================================================================

/** Fetch an artifact's HTML from wherever it currently lives. null only when
 *  there is genuinely nothing stored — not when a read merely failed. */
export async function readArtifactHtml(artifact: SavedArtifact): Promise<string | null> {
  if (artifact.htmlContent) return artifact.htmlContent;
  if (!artifact.filePath) return null;
  const bytes: number[] = await invoke("read_knowledge_file", { path: artifact.filePath });
  const html = new TextDecoder().decode(new Uint8Array(bytes));
  return html.length > 0 ? html : null;
}

export type OpenArtifactResult =
  | { ok: true; where: "window" | "browser" }
  | { ok: false; reason: string };

export async function openArtifactWindow(artifact: SavedArtifact): Promise<OpenArtifactResult> {
  // The local copy first: it is the version he actually has, it works with no
  // network, and for the 7 artifacts whose HTML lives only in Turso it is the
  // ONLY copy.
  try {
    const html = await readArtifactHtml(artifact);
    if (html) {
      await invoke("open_html_window", { filename: artifact.title || "artifact", html });
      return { ok: true, where: "window" };
    }
  } catch {
    // File moved or unreadable — fall through to the hosted copy rather than
    // failing, since most artifacts have both.
  }

  if (artifact.url) {
    try {
      await shellOpen(artifact.url);
      return { ok: true, where: "browser" };
    } catch {
      window.open(artifact.url, "_blank", "noopener,noreferrer");
      return { ok: true, where: "browser" };
    }
  }

  return { ok: false, reason: "Nothing stored for this one — no local copy and no link" };
}
