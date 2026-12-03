import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "./utils.mjs";

const PR_URL_RE = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const PR_KEY_RE = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/;

/** Normalize either `owner/repo#123` or `https://github.com/owner/repo/pull/123` to `owner/repo#123`. */
export function normalizePrKey(input) {
  const raw = String(input || "").trim();
  const keyMatch = raw.match(PR_KEY_RE);
  if (keyMatch) {
    return `${keyMatch[1]}#${keyMatch[2]}`;
  }
  const urlMatch = raw.match(PR_URL_RE);
  if (urlMatch) {
    return `${urlMatch[1]}#${urlMatch[2]}`;
  }
  throw new Error(`Invalid PR identifier "${raw}". Expected "owner/repo#number" or GitHub PR URL.`);
}

export class BindingStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, "bindings.json");
  }

  readAll() {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { version: 1, bindings: {} };
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.bindings && typeof parsed.bindings === "object") {
        return { version: parsed.version || 1, bindings: parsed.bindings };
      }
    } catch {
      // Fall through to empty structure when file is uninitialized
    }
    return { version: 1, bindings: {} };
  }

  get(prKey) {
    const data = this.readAll();
    return data.bindings[prKey] || null;
  }

  set(prKey, conversationId, conversationTitle = "") {
    const normalizedKey = normalizePrKey(prKey);
    const data = this.readAll();
    const cid = String(conversationId || "").trim();

    if (!cid) {
      delete data.bindings[normalizedKey];
      writeJsonAtomic(this.filePath, data);
      return null;
    }

    const entry = {
      conversationId: cid,
      conversationTitle: String(conversationTitle || "").trim(),
      updatedAt: new Date().toISOString(),
    };
    data.bindings[normalizedKey] = entry;
    writeJsonAtomic(this.filePath, data);
    return entry;
  }
}
