import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { runCmd } from "./utils.mjs";

const GEMINI_DIR = path.join(os.homedir(), ".gemini", "antigravity");
const SUMMARIES_DB_PATH = path.join(GEMINI_DIR, "conversation_summaries.db");
const BRAIN_DIR = path.join(GEMINI_DIR, "brain");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PR_URL_GLOBAL_RE = /https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/g;
const MAX_TRANSCRIPT_BYTES = 50 * 1024 * 1024;

let cachedIndex = null;
let inflightIndexPromise = null;

function deriveDisplayTitle(row) {
  const title = (row.title || "").trim();
  if (title) return title;
  const preview = (row.preview || "").replace(/\s+/g, " ").trim();
  if (preview) {
    return preview.length > 56 ? `${preview.slice(0, 56)}…` : preview;
  }
  return row.conversation_id;
}

function parseWorkspacePaths(workspaceUrisRaw) {
  if (!workspaceUrisRaw) return [];
  try {
    const arr = JSON.parse(workspaceUrisRaw);
    if (!Array.isArray(arr)) return [];
    return arr
      .map((u) => {
        const s = String(u || "").trim();
        const withoutScheme = s.replace(/^file:\/\//i, "");
        try {
          return decodeURIComponent(withoutScheme);
        } catch {
          return withoutScheme;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Query local Antigravity conversation summaries (read-only via PRAGMA query_only)
 * and extract projectId -> workspace mappings.
 */
export async function loadConversationSummaries() {
  const byId = new Map();
  const topLevel = [];
  const projectMap = new Map();

  if (!fs.existsSync(SUMMARIES_DB_PATH)) {
    return { byId, topLevel, projects: [] };
  }

  const sql =
    "SELECT conversation_id, title, preview, last_modified_time, project_id, parent_conversation_id, workspace_uris " +
    "FROM conversation_summaries ORDER BY last_modified_time DESC;";
  const { stdout } = await runCmd(
    "/usr/bin/sqlite3",
    ["-cmd", ".timeout 5000", "-cmd", "PRAGMA query_only = ON;", "-json", SUMMARIES_DB_PATH, sql],
    { timeoutMs: 10000 },
  );

  const rows = stdout.trim() ? JSON.parse(stdout) : [];
  for (const row of rows) {
    const id = row.conversation_id;
    if (!id) continue;
    const item = {
      id,
      title: deriveDisplayTitle(row),
      preview: (row.preview || "").replace(/\s+/g, " ").trim().slice(0, 140),
      lastModifiedTime: row.last_modified_time || "",
      projectId: row.project_id || "",
      parentConversationId: row.parent_conversation_id || "",
      workspaceUris: row.workspace_uris || "",
    };
    byId.set(id, item);
    if (!item.parentConversationId) {
      topLevel.push(item);
    }

    if (item.projectId) {
      const paths = parseWorkspacePaths(item.workspaceUris);
      if (!projectMap.has(item.projectId)) {
        const firstPath = paths[0] || "";
        const baseName = firstPath ? path.basename(firstPath) : item.projectId.slice(0, 8);
        projectMap.set(item.projectId, {
          projectId: item.projectId,
          name: baseName,
          paths: [...paths],
        });
      } else if (paths.length > 0) {
        const existing = projectMap.get(item.projectId);
        for (const p of paths) {
          if (!existing.paths.includes(p)) existing.paths.push(p);
        }
      }
    }
  }

  return { byId, topLevel, projects: Array.from(projectMap.values()) };
}

function normalizeRepoToken(s) {
  return String(s || "").toLowerCase().replace(/[-_]/g, "");
}

/** Match a GitHub repository short name to a local Antigravity projectId if possible. */
export function matchProjectForRepo(projects, repoName) {
  const target = String(repoName || "").trim().toLowerCase();
  if (!target || !Array.isArray(projects) || projects.length === 0) return "";

  // Pass 1: exact basename match (case-insensitive)
  for (const proj of projects) {
    for (const p of proj.paths || []) {
      if (path.basename(p).toLowerCase() === target) {
        return proj.projectId;
      }
    }
  }

  // Pass 2: normalized match ignoring '-' vs '_' (e.g. plum-cat vs plum_cat)
  const normTarget = normalizeRepoToken(target);
  for (const proj of projects) {
    for (const p of proj.paths || []) {
      if (normalizeRepoToken(path.basename(p)) === normTarget) {
        return proj.projectId;
      }
    }
  }
  return "";
}

/**
 * Stream a single transcript.jsonl line-by-line to detect PR creation vs casual mention,
 * skipping bulk search/tool outputs to avoid false positives.
 */
async function scanSingleTranscript(transcriptPath, convId, prMatchMap) {
  const stat = fs.statSync(transcriptPath);
  if (stat.size > MAX_TRANSCRIPT_BYTES) return;

  const stream = fs.createReadStream(transcriptPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  let lineIndex = 0;
  let lastCreateLine = -100;
  let lastSearchLine = -100;

  for await (const line of rl) {
    lineIndex += 1;

    if (
      line.includes("gh search prs") ||
      line.includes("open_pr_review") ||
      line.includes("list_my_prs")
    ) {
      lastSearchLine = lineIndex;
      continue;
    }
    if (line.includes("gh pr create")) {
      lastCreateLine = lineIndex;
    }

    PR_URL_GLOBAL_RE.lastIndex = 0;
    const foundKeys = new Set();
    let match;
    while ((match = PR_URL_GLOBAL_RE.exec(line)) !== null) {
      foundKeys.add(`${match[1]}#${match[2]}`);
    }

    if (foundKeys.size > 0) {
      const inSearchWindow = lineIndex - lastSearchLine <= 2;
      if (foundKeys.size > 6 || inSearchWindow) {
        continue;
      }
      const isCreate = lineIndex - lastCreateLine <= 4;
      const score = isCreate ? 100 : 10;
      const source = isCreate ? "auto-create" : "auto-mention";

      for (const key of foundKeys) {
        let convMap = prMatchMap.get(key);
        if (!convMap) {
          convMap = new Map();
          prMatchMap.set(key, convMap);
        }
        const existing = convMap.get(convId);
        if (!existing || score > existing.score) {
          convMap.set(convId, { score, source });
        }
      }
    }
  }
}

/**
 * Scan brain transcripts for PR references and join with conversation summaries.
 */
export async function scanPrConversationMatches(summaryById) {
  const rawMap = new Map();
  if (!fs.existsSync(BRAIN_DIR)) {
    return new Map();
  }

  const entries = fs.readdirSync(BRAIN_DIR, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !UUID_RE.test(entry.name)) continue;
    const convId = entry.name;
    const summary = summaryById.get(convId);
    if (summary && summary.parentConversationId) continue;

    const transcriptPath = path.join(BRAIN_DIR, convId, ".system_generated", "logs", "transcript.jsonl");
    if (!fs.existsSync(transcriptPath)) continue;

    try {
      await scanSingleTranscript(transcriptPath, convId, rawMap);
    } catch {
      // Ignore unreadable single transcript file and continue scanning others
    }
  }

  const resolved = new Map();
  for (const [prKey, convMap] of rawMap.entries()) {
    const candidates = [];
    for (const [convId, info] of convMap.entries()) {
      const summary = summaryById.get(convId);
      candidates.push({
        conversationId: convId,
        title: summary ? summary.title : convId,
        lastModifiedTime: summary ? summary.lastModifiedTime : "",
        projectId: summary ? summary.projectId : "",
        score: info.score,
        source: info.source,
      });
    }
    candidates.sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      return b.lastModifiedTime.localeCompare(a.lastModifiedTime);
    });
    resolved.set(prKey, candidates);
  }

  return resolved;
}

/**
 * Single-flight cached loader for conversation summaries, project list, and transcript matches.
 * Avoids repeated concurrent sqlite3 calls and full-directory scans across rapid clicks.
 */
export async function getConversationIndex(forceRefresh = false) {
  if (!forceRefresh && cachedIndex) {
    return cachedIndex;
  }
  if (!forceRefresh && inflightIndexPromise) {
    return inflightIndexPromise;
  }

  const loadTask = (async () => {
    const summaries = await loadConversationSummaries();
    const matchMap = await scanPrConversationMatches(summaries.byId);
    const index = {
      summaries,
      matchMap,
      projects: summaries.projects,
    };
    cachedIndex = index;
    return index;
  })();

  inflightIndexPromise = loadTask;
  try {
    return await loadTask;
  } finally {
    if (inflightIndexPromise === loadTask) {
      inflightIndexPromise = null;
    }
  }
}

export function clearConversationIndexCache() {
  cachedIndex = null;
}

/**
 * Resolve final linked conversation + candidate list for a single PR key.
 */
export function resolveConversationForPr(prKey, bindingStore, matchMap, summaryById) {
  const manual = bindingStore.get(prKey);
  const autoCandidates = matchMap.get(prKey) || [];

  if (manual && manual.conversationId) {
    const summary = summaryById.get(manual.conversationId);
    const linked = {
      conversationId: manual.conversationId,
      title: summary ? summary.title : (manual.conversationTitle || manual.conversationId),
      lastModifiedTime: summary ? summary.lastModifiedTime : (manual.updatedAt || ""),
      projectId: summary ? summary.projectId : "",
      source: "manual",
      score: 1000,
    };
    const mergedCandidates = [
      linked,
      ...autoCandidates.filter((c) => c.conversationId !== linked.conversationId),
    ];
    return { conversation: linked, candidates: mergedCandidates };
  }

  if (autoCandidates.length > 0) {
    return { conversation: autoCandidates[0], candidates: autoCandidates };
  }

  return { conversation: null, candidates: [] };
}

/**
 * Read the last few user prompts from a single conversation transcript (on-demand for detail view).
 */
export async function readRecentUserPrompts(conversationId, limit = 2) {
  if (!conversationId || !UUID_RE.test(conversationId)) return [];
  const transcriptPath = path.join(BRAIN_DIR, conversationId, ".system_generated", "logs", "transcript.jsonl");
  if (!fs.existsSync(transcriptPath)) return [];

  try {
    const stat = fs.statSync(transcriptPath);
    if (stat.size > MAX_TRANSCRIPT_BYTES) return [];

    const stream = fs.createReadStream(transcriptPath, { encoding: "utf8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    const prompts = [];

    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        if (obj.type === "USER_INPUT" && typeof obj.content === "string") {
          const cleaned = extractPromptText(obj.content);
          if (cleaned) {
            prompts.push(cleaned);
          }
        } else if (obj.role === "user" && typeof obj.content === "string") {
          const cleaned = extractPromptText(obj.content);
          if (cleaned) {
            prompts.push(cleaned);
          }
        } else if (obj.type === "user" && obj.message) {
          const rawText = typeof obj.message === "string" ? obj.message : JSON.stringify(obj.message);
          const cleaned = extractPromptText(rawText);
          if (cleaned) prompts.push(cleaned);
        }
      } catch {
        // Ignore malformed JSONL lines
      }
    }

    return prompts.slice(-limit);
  } catch {
    return [];
  }
}

function extractPromptText(raw) {
  let text = raw;
  const userReqMatch = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (userReqMatch) {
    text = userReqMatch[1];
  }
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (!singleLine) return "";
  return singleLine.length > 160 ? `${singleLine.slice(0, 160)}…` : singleLine;
}
