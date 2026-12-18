import { spawn } from "node:child_process";
import { buildExecEnv, runCmd } from "./utils.mjs";

const REPO_NAME_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const HOSTNAME_RE = /^[A-Za-z0-9.-]+$/;
const USERNAME_RE = /^[A-Za-z0-9-]+$/;
const VALID_STATES = new Set(["open", "merged", "closed", "all"]);
const VALID_PROTOCOLS = new Set(["ssh", "https"]);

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

/** Validate repository owner/name and positive integer PR number. */
function validatePrTarget(repo, number) {
  const safeRepo = String(repo || "").trim();
  if (!REPO_NAME_RE.test(safeRepo)) {
    throw new Error(`Invalid repository format: "${safeRepo}"`);
  }
  const prNum = Number(number);
  if (!Number.isInteger(prNum) || prNum <= 0) {
    throw new Error(`Invalid PR number: "${number}"`);
  }
  return { safeRepo, prNum };
}

/** Fetch full PR details (overview body, diff stats, files, reviews, checks) via gh pr view. */
export async function fetchPrDetail(repo, number, refresh = false) {
  const { safeRepo, prNum } = validatePrTarget(repo, number);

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

/** Run `gh pr close` or `gh pr reopen` without touching local git checkout, then fetch fresh detail. */
async function runPrStateAction(subcommand, repo, number, { comment = "" } = {}) {
  const { safeRepo, prNum } = validatePrTarget(repo, number);
  const args = ["pr", subcommand, String(prNum), "-R", safeRepo];
  const safeComment = String(comment || "").trim();
  if (safeComment) {
    args.push("-c", safeComment);
  }
  await runCmd("gh", args, { timeoutMs: 25000 });
  clearPrCache();
  return fetchPrDetail(safeRepo, prNum, true);
}

/** Manually close an open Pull Request via gh pr close (never passes --delete-branch). */
export async function closePr(repo, number, options = {}) {
  return runPrStateAction("close", repo, number, options);
}

/** Reopen a closed (unmerged) Pull Request via gh pr reopen. */
export async function reopenPr(repo, number, options = {}) {
  return runPrStateAction("reopen", repo, number, options);
}

let activeWebLoginChild = null;
let pendingLoginState = null;

function validateHostname(hostname) {
  const host = String(hostname || "github.com").trim() || "github.com";
  if (!HOSTNAME_RE.test(host)) {
    throw new Error(`Invalid GitHub hostname: "${host}"`);
  }
  return host;
}

function validateUsername(user) {
  const u = String(user || "").trim();
  if (!USERNAME_RE.test(u)) {
    throw new Error(`Invalid GitHub username: "${u}"`);
  }
  return u;
}

function validateGitProtocol(protocol) {
  const p = String(protocol || "ssh").trim().toLowerCase() || "ssh";
  if (!VALID_PROTOCOLS.has(p)) {
    throw new Error(`Invalid git protocol: "${p}" (expected ssh or https)`);
  }
  return p;
}

/** Query all authenticated GitHub accounts via `gh auth status --json hosts`. */
export async function getGithubAuthStatus() {
  const { stdout } = await runCmd("gh", ["auth", "status", "--json", "hosts"], {
    timeoutMs: 10000,
    extraEnv: { GH_PROMPT_DISABLED: "1" },
  });
  const raw = JSON.parse(stdout || "{}");
  const hostsObj = raw.hosts && typeof raw.hosts === "object" ? raw.hosts : {};
  const accounts = [];

  for (const [hostKey, list] of Object.entries(hostsObj)) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      accounts.push({
        host: entry.host || hostKey,
        login: entry.login || "",
        active: Boolean(entry.active),
        state: entry.state || "unknown",
        tokenSource: entry.tokenSource || "",
        gitProtocol: entry.gitProtocol || "",
        scopes: entry.scopes || "",
      });
    }
  }

  accounts.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (a.host !== b.host) return a.host.localeCompare(b.host);
    return a.login.localeCompare(b.login);
  });

  const activeAccount =
    accounts.find((a) => a.active && a.host === "github.com") ||
    accounts.find((a) => a.active) ||
    null;

  return {
    accounts,
    activeAccount,
    envTokenOverride: Boolean(process.env.GH_TOKEN || process.env.GITHUB_TOKEN),
    pendingLogin: pendingLoginState ? { ...pendingLoginState } : null,
  };
}

/** Switch the active GitHub account for a host and clear PR caches. */
export async function switchGithubAccount(host, user) {
  const safeHost = validateHostname(host);
  const safeUser = validateUsername(user);
  await runCmd("gh", ["auth", "switch", "--hostname", safeHost, "--user", safeUser], {
    timeoutMs: 10000,
    extraEnv: { GH_PROMPT_DISABLED: "1" },
  });
  clearPrCache();
  return getGithubAuthStatus();
}

/** Cancel any active background `gh auth login --web` process. */
export function cancelGithubWebLogin() {
  if (activeWebLoginChild) {
    try {
      activeWebLoginChild.kill("SIGTERM");
    } catch {
      // Ignore if already exited
    }
    activeWebLoginChild = null;
  }
  pendingLoginState = null;
  return { cancelled: true };
}

/**
 * Start `gh auth login --web` without auto-launching a browser so the UI can
 * present the one-time device code and clickable verification link cleanly.
 */
export function startGithubWebLogin({ hostname = "github.com", gitProtocol = "ssh" } = {}) {
  const safeHost = validateHostname(hostname);
  const safeProto = validateGitProtocol(gitProtocol);

  cancelGithubWebLogin();

  return new Promise((resolve, reject) => {
    const child = spawn(
      "gh",
      [
        "auth",
        "login",
        "--web",
        "--hostname",
        safeHost,
        "--git-protocol",
        safeProto,
        "--skip-ssh-key",
      ],
      {
        env: { ...buildExecEnv(), GH_BROWSER: "/usr/bin/true" },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    activeWebLoginChild = child;
    let combined = "";
    let sentEnter = false;
    let resolvedCode = false;

    const codeTimeout = setTimeout(() => {
      if (!resolvedCode) {
        cancelGithubWebLogin();
        reject(new Error(`获取 GitHub 设备授权码超时。输出：${combined.trim() || "(无输出)"}`));
      }
    }, 15000);

    function handleChunk(chunk) {
      combined += chunk.toString("utf8");
      if (!sentEnter && /press\s+enter/i.test(combined)) {
        sentEnter = true;
        try {
          child.stdin.write("\n");
        } catch {
          // Ignore stdin write error
        }
      }

      if (!resolvedCode) {
        const codeMatch = combined.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/);
        if (codeMatch) {
          resolvedCode = true;
          clearTimeout(codeTimeout);
          const urlMatch = combined.match(/(https?:\/\/[^\s]+\/login\/device[^\s]*)/i);
          const url = urlMatch ? urlMatch[1] : `https://${safeHost}/login/device`;
          const code = codeMatch[1];
          pendingLoginState = {
            status: "waiting",
            code,
            url,
            host: safeHost,
          };
          resolve({ started: true, code, url, host: safeHost });
        }
      }
    }

    child.stdout.on("data", handleChunk);
    child.stderr.on("data", handleChunk);

    child.on("error", (err) => {
      clearTimeout(codeTimeout);
      if (activeWebLoginChild === child) {
        activeWebLoginChild = null;
      }
      if (!resolvedCode) {
        pendingLoginState = null;
        reject(err);
      } else {
        pendingLoginState = { status: "failed", host: safeHost, error: err.message };
      }
    });

    child.on("close", (exitCode) => {
      clearTimeout(codeTimeout);
      if (activeWebLoginChild === child) {
        activeWebLoginChild = null;
      }
      if (!resolvedCode) {
        pendingLoginState = null;
        reject(new Error(`gh auth login 提前退出 (${exitCode})：${combined.trim() || "(无输出)"}`));
      } else if (exitCode === 0) {
        clearPrCache();
        pendingLoginState = { status: "success", host: safeHost };
      } else if (pendingLoginState?.status === "waiting") {
        pendingLoginState = {
          status: "failed",
          host: safeHost,
          error: combined.trim() || `退出码 ${exitCode}`,
        };
      }
    });
  });
}

/** Authenticate using a GitHub Personal Access Token passed exclusively over stdin. */
export async function loginGithubWithToken({ token, hostname = "github.com", gitProtocol = "ssh" } = {}) {
  const safeHost = validateHostname(hostname);
  const safeProto = validateGitProtocol(gitProtocol);
  const rawToken = String(token || "").trim();
  if (!rawToken) {
    throw new Error("请输入有效的 GitHub Personal Access Token。");
  }

  await runCmd(
    "gh",
    ["auth", "login", "--hostname", safeHost, "--git-protocol", safeProto, "--with-token"],
    {
      input: `${rawToken}\n`,
      timeoutMs: 15000,
      extraEnv: { GH_PROMPT_DISABLED: "1" },
    },
  );
  clearPrCache();
  pendingLoginState = null;
  return getGithubAuthStatus();
}

/** Log out a local GitHub account from gh CLI and clear PR caches. */
export async function logoutGithubAccount(host, user) {
  const safeHost = validateHostname(host);
  const safeUser = validateUsername(user);
  await runCmd("gh", ["auth", "logout", "--hostname", safeHost, "--user", safeUser], {
    input: "y\n",
    timeoutMs: 10000,
    extraEnv: { GH_PROMPT_DISABLED: "1" },
  });
  clearPrCache();
  return getGithubAuthStatus();
}
