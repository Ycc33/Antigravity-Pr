import { runCmd } from "./utils.mjs";

const REPO_NAME_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VALID_STATES = new Set(["open", "merged", "closed", "all"]);

const SEARCH_FIELDS = "repository,number,title,url,createdAt,updatedAt,state,isDraft,author";
const VIEW_FIELDS =
  "number,title,body,state,isDraft,url,headRefName,baseRefName,author,createdAt,updatedAt," +
  "additions,deletions,changedFiles,mergeable,reviewDecision,reviewRequests,reviews," +
  "statusCheckRollup,labels,comments,files";

const prListCache = new Map();
const prDetailCache = new Map();

/** Fetch PRs authored by @me via gh CLI, reusing memory cache unless refresh=true. */
export async function fetchMyPrs(state = "open", refresh = false) {
  const safeState = VALID_STATES.has(state) ? state : "open";
  if (!refresh && prListCache.has(safeState)) {
    return prListCache.get(safeState);
  }

  const args = ["search", "prs", "--author=@me", "--limit=50", "--json", SEARCH_FIELDS];
  if (safeState === "open") {
    args.push("--state=open");
  } else if (safeState === "closed") {
    args.push("--state=closed");
  } else if (safeState === "merged") {
    args.push("--merged");
  }

  const { stdout } = await runCmd("gh", args, { timeoutMs: 25000 });
  const rawList = JSON.parse(stdout || "[]");

  const normalized = rawList
    .map((item) => {
      const repoNameWithOwner = item.repository?.nameWithOwner || "";
      const repoShort = item.repository?.name || repoNameWithOwner.split("/").pop() || "";
      const key = `${repoNameWithOwner}#${item.number}`;
      return {
        key,
        repo: repoNameWithOwner,
        repoName: repoShort,
        number: item.number,
        title: item.title || "",
        url: item.url || "",
        state: String(item.state || "").toUpperCase(),
        isDraft: Boolean(item.isDraft),
        author: item.author?.login || "",
        createdAt: item.createdAt || "",
        updatedAt: item.updatedAt || "",
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  prListCache.set(safeState, normalized);
  return normalized;
}

/** Clear in-memory PR list and detail caches (for example when forcing a refresh). */
export function clearPrCache() {
  prListCache.clear();
  prDetailCache.clear();
}

/** Fetch full PR details (overview body, diff stats, files, reviews, checks) via gh pr view. */
export async function fetchPrDetail(repo, number, refresh = false) {
  const safeRepo = String(repo || "").trim();
  if (!REPO_NAME_RE.test(safeRepo)) {
    throw new Error(`Invalid repository format: "${safeRepo}"`);
  }
  const prNum = Number(number);
  if (!Number.isInteger(prNum) || prNum <= 0) {
    throw new Error(`Invalid PR number: "${number}"`);
  }

  const cacheKey = `${safeRepo}#${prNum}`;
  if (!refresh && prDetailCache.has(cacheKey)) {
    return prDetailCache.get(cacheKey);
  }

  const { stdout } = await runCmd(
    "gh",
    ["pr", "view", String(prNum), "-R", safeRepo, "--json", VIEW_FIELDS],
    { timeoutMs: 25000 },
  );
  const raw = JSON.parse(stdout);
  const detail = {
    key: `${safeRepo}#${raw.number}`,
    repo: safeRepo,
    repoName: safeRepo.split("/").pop() || safeRepo,
    number: raw.number,
    title: raw.title || "",
    body: raw.body || "",
    state: String(raw.state || "").toUpperCase(),
    isDraft: Boolean(raw.isDraft),
    url: raw.url || "",
    headRefName: raw.headRefName || "",
    baseRefName: raw.baseRefName || "",
    author: raw.author?.login || "",
    createdAt: raw.createdAt || "",
    updatedAt: raw.updatedAt || "",
    additions: Number(raw.additions || 0),
    deletions: Number(raw.deletions || 0),
    changedFiles: Number(raw.changedFiles || 0),
    mergeable: raw.mergeable || "",
    reviewDecision: raw.reviewDecision || "",
    labels: Array.isArray(raw.labels) ? raw.labels.map((l) => ({ name: l.name, color: l.color })) : [],
    reviewRequests: Array.isArray(raw.reviewRequests)
      ? raw.reviewRequests.map((r) => r.login || r.name || "reviewer")
      : [],
    reviews: Array.isArray(raw.reviews)
      ? raw.reviews.map((rv) => ({
          author: rv.author?.login || "",
          state: rv.state || "",
          submittedAt: rv.submittedAt || "",
          body: (rv.body || "").slice(0, 300),
        }))
      : [],
    checks: Array.isArray(raw.statusCheckRollup)
      ? raw.statusCheckRollup.map((chk) => ({
          name: chk.name || chk.context || "check",
          status: chk.status || "",
          conclusion: chk.conclusion || chk.state || "",
          detailsUrl: chk.detailsUrl || chk.targetUrl || "",
        }))
      : [],
    files: Array.isArray(raw.files)
      ? raw.files.map((f) => ({
          path: f.path || "",
          additions: Number(f.additions || 0),
          deletions: Number(f.deletions || 0),
          changeType: f.changeType || "",
        }))
      : [],
    comments: Array.isArray(raw.comments)
      ? raw.comments.slice(-10).map((c) => ({
          author: c.author?.login || "",
          createdAt: c.createdAt || "",
          body: (c.body || "").slice(0, 600),
        }))
      : [],
  };

  prDetailCache.set(cacheKey, detail);
  return detail;
}
