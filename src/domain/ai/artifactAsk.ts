import type { SavedArtifact } from "../types";

export interface ArtifactAnswer {
  answer: string;
  sourceIds: string[];
}

export async function askArtifacts(
  _question: string,
  _artifacts: SavedArtifact[]
): Promise<ArtifactAnswer> {
  return {
    answer: "AI search across artifacts is not available — artifact content is kept in Claude, not stored locally. Open an artifact in Claude to search within it.",
    sourceIds: [],
  };
}
