/**
 * Where the knowledge folder is.
 *
 * This file sits directly under src/, so one folder up is the project root in every layout
 * the server runs from: dist/ (the Electron app, `tsc`), mcp-server/ (the Claude Code
 * plugin, one esbuild bundle in which every module's import.meta.url is the bundle's) and
 * src/ (tests). Paths worked out from a deeper module's own folder ("../../knowledge")
 * only hold in dist/ and miss the folder in the bundle.
 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A path inside the knowledge folder, e.g. knowledgePath("troubleshooting", "known-causes.yaml"). */
export function knowledgePath(...parts: string[]): string {
  return join(PROJECT_ROOT, "knowledge", ...parts);
}
