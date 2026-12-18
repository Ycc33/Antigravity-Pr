import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { BindingStore, normalizePrKey } from "./bindings.mjs";
import {
  clearConversationIndexCache,
  getConversationIndex,
  matchProjectForRepo,
  readRecentUserPrompts,
  resolveConversationForPr,
} from "./conversations.mjs";
import {
  cancelGithubWebLogin,
  clearPrCache,
  closePr,
  fetchMyPrs,
  fetchPrDetail,
  getGithubAuthStatus,
  loginGithubWithToken,
  logoutGithubAccount,
  reopenPr,
  startGithubWebLogin,
  switchGithubAccount,
} from "./github.mjs";
import { copyToClipboard, resolveDataDir } from "./utils.mjs";

const APP_URI = "ui://agy-pr-review/app.html";
const APP_MIME_TYPE = "text/html;profile=mcp-app";

const dataDir = resolveDataDir();
const bindingStore = new BindingStore(dataDir);

function resolveUiHtmlPath() {
  if (process.env.PR_REVIEW_HTML && process.env.PR_REVIEW_HTML.trim()) {
    return process.env.PR_REVIEW_HTML.trim();
  }
  return path.resolve(__dirname, "../ui/app.html");
}

function readUiHtml() {
  const htmlPath = resolveUiHtmlPath();
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`UI HTML file not found at: ${htmlPath}`);
  }
  return fs.readFileSync(htmlPath, "utf8");
}

function hasConversationServiceEnv() {
  return Boolean(
    process.env.ANTIGRAVITY_LS_ADDRESS?.trim() && process.env.ANTIGRAVITY_CSRF_TOKEN?.trim(),
  );
}

/** Combine PR list with cached conversation summaries, transcript matches, and manual bindings. */
async function buildEnrichedPrList({ state = "open", repo = "", refresh = false } = {}) {
  const [prs, index, authStatus] = await Promise.all([
    fetchMyPrs(state, refresh),
    getConversationIndex(refresh),
    getGithubAuthStatus().catch(() => null),
  ]);

  const repoFilter = String(repo || "").trim().toLowerCase();
  const filtered = repoFilter
    ? prs.filter(
        (p) =>
          p.repo.toLowerCase().includes(repoFilter) ||
          p.repoName.toLowerCase().includes(repoFilter),
      )
    : prs;

  const enriched = filtered.map((pr) => {
    const { conversation, candidates } = resolveConversationForPr(
      pr.key,
      bindingStore,
      index.matchMap,
      index.summaries.byId,
    );
    return {
      ...pr,
      conversation,
      candidates,
    };
  });

  const repos = Array.from(new Set(prs.map((p) => p.repo))).sort();
  return {
    state,
    total: enriched.length,
    repos,
    projects: index.projects.map((p) => ({ projectId: p.projectId, name: p.name })),
    canCreateConversation: hasConversationServiceEnv(),
    activeAccount: authStatus?.activeAccount || null,
    prs: enriched,
  };
}

function formatPrListMarkdown(payload) {
  if (!payload.prs.length) {
    return `当前筛选（状态：\`${payload.state}\`）下没有由你创建的 PR。`;
  }
  const lines = [`共找到 **${payload.total}** 个由你创建的 PR（状态：\`${payload.state}\`）：`, ""];
  for (const pr of payload.prs) {
    const statusLabel = pr.isDraft ? "草稿" : pr.state;
    const convText = pr.conversation
      ? ` — [返回原对话：${pr.conversation.title}](conversation://${pr.conversation.conversationId})`
      : " — 未关联对话";
    lines.push(`- **${pr.repoName} #${pr.number}** [${statusLabel}] [${pr.title}](${pr.url})${convText}`);
  }
  return lines.join("\n");
}

function buildContinuePrPrompt(detail, extraNote = "") {
  const fileLines = (detail.files || [])
    .slice(0, 15)
    .map((f) => `- \`${f.path}\` (+${f.additions} / -${f.deletions})`)
    .join("\n");
  const bodySnippet = (detail.body || "").trim().slice(0, 1800);

  const parts = [
    `请帮我继续处理我创建的 Pull Request **${detail.key}**：`,
    `- 标题：${detail.title}`,
    `- 链接：${detail.url}`,
    `- 分支：\`${detail.headRefName}\` → \`${detail.baseRefName}\`（+${detail.additions} / -${detail.deletions}，共 ${detail.changedFiles} 个文件）`,
  ];
  if (extraNote && extraNote.trim()) {
    parts.push(`- 补充说明：${extraNote.trim()}`);
  }
  if (bodySnippet) {
    parts.push("", "### PR 概述", bodySnippet);
  }
  if (fileLines) {
    parts.push("", "### 主要变更文件", fileLines);
  }
  parts.push(
    "",
    `若 \`agy-pr-review_pr\` 的 \`bind_pr_conversation\` 工具可用，请先将 \`${detail.key}\` 与当前对话（\`$ANTIGRAVITY_CONVERSATION_ID\`）绑定，然后基于当前分支与上述 PR 信息准备继续处理。`,
  );
  return parts.join("\n");
}

async function createAntigravityConversation({ projectId, title, promptText }) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS?.trim();
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim();
  if (!addr || !csrf) {
    throw new Error("当前插件进程未获取到 ANTIGRAVITY_LS_ADDRESS 或 ANTIGRAVITY_CSRF_TOKEN 环境变量，无法直接创建对话。");
  }

  const payload = {
    title,
    prompt: [{ text: promptText }],
  };
  if (projectId && projectId.trim()) {
    payload.projectId = projectId.trim();
  }

  const resp = await fetch(`http://${addr}/product.v1.ConversationService/CreateConversation`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
      "x-antigravity-csrf-token": csrf,
    },
    body: JSON.stringify(payload),
  });

  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`ConversationService/CreateConversation failed (${resp.status}): ${text}`);
  }
  const parsed = JSON.parse(text);
  const conv = parsed.conversation;
  if (!conv?.id) {
    throw new Error(`ConversationService returned invalid response: ${text}`);
  }
  return conv;
}

const server = new McpServer(
  {
    name: "agy-pr-review",
    version: "1.1.0",
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
  },
);

server.registerResource(
  "PR Review App",
  APP_URI,
  {
    title: "代码审核面板",
    description: "查看由当前用户创建的 GitHub PR 概述，并一键返回关联的 Antigravity 对话继续进行。",
    mimeType: APP_MIME_TYPE,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => {
    const html = readUiHtml();
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  },
);

server.registerTool(
  "open_pr_review",
  {
    title: "代码审核",
    description: "打开「代码审核」交互面板，读取当前 GitHub 账号创建的 Pull Requests 概述并跳转回来源对话继续。",
    inputSchema: {
      state: z.enum(["open", "merged", "closed", "all"]).optional().describe("筛选 PR 状态，默认 open"),
      repo: z.string().optional().describe("按仓库名过滤"),
      refresh: z.boolean().optional().describe("是否强制重新从 GitHub 拉取"),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "global", title: "代码审核" },
          { type: "aux_pane", title: "代码审核" },
        ],
      },
    },
  },
  async (args = {}) => {
    try {
      const state = args.state || "open";
      if (args.refresh) {
        clearPrCache();
        clearConversationIndexCache();
      }
      const payload = await buildEnrichedPrList({
        state,
        repo: args.repo || "",
        refresh: Boolean(args.refresh),
      });
      return {
        content: [{ type: "text", text: formatPrListMarkdown(payload) }],
        structuredContent: payload,
      };
    } catch (err) {
      const authStatus = await getGithubAuthStatus().catch(() => null);
      return {
        isError: true,
        content: [{ type: "text", text: `读取 PR 列表失败：${err.message}` }],
        structuredContent: {
          error: err.message,
          prs: [],
          total: 0,
          repos: [],
          projects: [],
          canCreateConversation: hasConversationServiceEnv(),
          activeAccount: authStatus?.activeAccount || null,
          state: args.state || "open",
        },
      };
    }
  },
);

server.registerTool(
  "list_my_prs",
  {
    title: "列出我创建的 PR",
    description: "读取当前账号创建的 PR 列表及关联的 Antigravity 对话。",
    inputSchema: {
      state: z.enum(["open", "merged", "closed", "all"]).optional().describe("PR 状态，默认 open"),
      repo: z.string().optional().describe("按仓库名过滤"),
      refresh: z.boolean().optional().describe("是否忽略内存缓存重新拉取"),
    },
    _meta: {
      ui: { visibility: ["app", "model"] },
    },
  },
  async (args = {}) => {
    try {
      const state = args.state || "open";
      if (args.refresh) {
        clearPrCache();
        clearConversationIndexCache();
      }
      const payload = await buildEnrichedPrList({
        state,
        repo: args.repo || "",
        refresh: Boolean(args.refresh),
      });
      return {
        content: [{ type: "text", text: formatPrListMarkdown(payload) }],
        structuredContent: payload,
      };
    } catch (err) {
      const authStatus = await getGithubAuthStatus().catch(() => null);
      return {
        isError: true,
        content: [{ type: "text", text: `拉取 PR 失败：${err.message}` }],
        structuredContent: {
          error: err.message,
          prs: [],
          total: 0,
          repos: [],
          projects: [],
          canCreateConversation: hasConversationServiceEnv(),
          activeAccount: authStatus?.activeAccount || null,
        },
      };
    }
  },
);

/** Enrich a PR detail object with matched Antigravity conversation, recent prompts, and project ID. */
async function enrichPrDetail(detail, index) {
  const { conversation, candidates } = resolveConversationForPr(
    detail.key,
    bindingStore,
    index.matchMap,
    index.summaries.byId,
  );
  const recentPrompts = conversation
    ? await readRecentUserPrompts(conversation.conversationId, 2)
    : [];
  const matchedProjectId = matchProjectForRepo(index.projects, detail.repoName);

  return {
    ...detail,
    matchedProjectId,
    canCreateConversation: hasConversationServiceEnv(),
    conversation: conversation ? { ...conversation, recentPrompts } : null,
    candidates,
  };
}

server.registerTool(
  "get_pr_detail",
  {
    title: "获取 PR 详情与关联对话",
    description: "读取指定 PR 的完整概述、变更文件、审查与检查状态以及关联对话详情。",
    inputSchema: {
      repo: z.string().describe("仓库全名，例如 owner/repo"),
      number: z.number().int().positive().describe("PR 编号"),
      refresh: z.boolean().optional().describe("是否强制刷新缓存"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ repo, number, refresh }) => {
    try {
      const [detail, index] = await Promise.all([
        fetchPrDetail(repo, number, Boolean(refresh)),
        getConversationIndex(false),
      ]);
      const result = await enrichPrDetail(detail, index);
      return {
        content: [{ type: "text", text: `${detail.key}: ${detail.title}` }],
        structuredContent: result,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `获取 PR 详情失败：${err.message}` }],
        structuredContent: { error: err.message },
      };
    }
  },
);

server.registerTool(
  "close_pr",
  {
    title: "关闭 Pull Request",
    description: "手动关闭指定的 GitHub Pull Request，可选附带关闭评论。",
    inputSchema: {
      repo: z.string().describe("仓库全名，例如 owner/repo"),
      number: z.number().int().positive().describe("PR 编号"),
      comment: z.string().optional().describe("可选的关闭说明评论"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ repo, number, comment }) => {
    try {
      const [detail, index] = await Promise.all([
        closePr(repo, number, { comment }),
        getConversationIndex(false),
      ]);
      const enriched = await enrichPrDetail(detail, index);
      return {
        content: [{ type: "text", text: `已关闭 ${enriched.key}: ${enriched.title}` }],
        structuredContent: { closed: true, detail: enriched },
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `关闭 PR 失败：${err.message}` }],
        structuredContent: { closed: false, error: err.message },
      };
    }
  },
);

server.registerTool(
  "reopen_pr",
  {
    title: "重新打开 Pull Request",
    description: "重新打开已关闭（未合并）的 GitHub Pull Request，可选附带说明评论。",
    inputSchema: {
      repo: z.string().describe("仓库全名，例如 owner/repo"),
      number: z.number().int().positive().describe("PR 编号"),
      comment: z.string().optional().describe("可选的重开说明评论"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ repo, number, comment }) => {
    try {
      const [detail, index] = await Promise.all([
        reopenPr(repo, number, { comment }),
        getConversationIndex(false),
      ]);
      const enriched = await enrichPrDetail(detail, index);
      return {
        content: [{ type: "text", text: `已重新打开 ${enriched.key}: ${enriched.title}` }],
        structuredContent: { reopened: true, detail: enriched },
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `重新打开 PR 失败：${err.message}` }],
        structuredContent: { reopened: false, error: err.message },
      };
    }
  },
);

server.registerTool(
  "list_conversations",
  {
    title: "列出本地 Antigravity 对话",
    description: "列出本机 Antigravity 顶层对话，支持关键词过滤。",
    inputSchema: {
      query: z.string().optional().describe("按对话标题或预览过滤"),
      limit: z.number().int().positive().max(200).optional().describe("最大返回条数，默认 80"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async (args = {}) => {
    try {
      const index = await getConversationIndex(false);
      const q = String(args.query || "").trim().toLowerCase();
      const filtered = q
        ? index.summaries.topLevel.filter(
            (c) =>
              c.title.toLowerCase().includes(q) ||
              c.preview.toLowerCase().includes(q) ||
              c.id.toLowerCase().includes(q),
          )
        : index.summaries.topLevel;
      const limit = args.limit || 80;
      const items = filtered.slice(0, limit);
      return {
        content: [{ type: "text", text: `找到 ${items.length} 条对话。` }],
        structuredContent: { conversations: items, total: filtered.length },
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `读取对话列表失败：${err.message}` }],
        structuredContent: { error: err.message, conversations: [] },
      };
    }
  },
);

server.registerTool(
  "bind_pr_conversation",
  {
    title: "绑定 PR 到 Antigravity 对话",
    description: "将指定 PR 绑定（或传入空字符串解绑）到某个 Antigravity 对话 ID，持久化到本地数据文件。",
    inputSchema: {
      prKey: z.string().describe("PR 标识（owner/repo#number）或 GitHub PR 链接"),
      conversationId: z.string().describe("目标 Antigravity 对话 UUID；为空字符串时解除手动绑定"),
      conversationTitle: z.string().optional().describe("可选，目标对话标题"),
    },
    _meta: {
      ui: { visibility: ["app", "model"] },
    },
  },
  async ({ prKey, conversationId, conversationTitle }) => {
    try {
      const normalizedKey = normalizePrKey(prKey);
      let resolvedTitle = String(conversationTitle || "").trim();
      const cid = String(conversationId || "").trim();

      if (cid && !resolvedTitle) {
        const index = await getConversationIndex(false);
        resolvedTitle = index.summaries.byId.get(cid)?.title || cid;
      }

      const binding = bindingStore.set(normalizedKey, cid, resolvedTitle);
      const actionDesc = binding
        ? `已将 ${normalizedKey} 绑定到对话「${binding.conversationTitle || binding.conversationId}」`
        : `已解除 ${normalizedKey} 的手动对话绑定`;

      return {
        content: [{ type: "text", text: actionDesc }],
        structuredContent: {
          prKey: normalizedKey,
          binding,
        },
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `绑定失败：${err.message}` }],
        structuredContent: { error: err.message },
      };
    }
  },
);

server.registerTool(
  "create_pr_conversation",
  {
    title: "为 PR 开启新对话并继续",
    description: "在 Antigravity 中创建包含该 PR 概述与背景的新对话，并自动将其绑定到该 PR。",
    inputSchema: {
      repo: z.string().describe("仓库全名，例如 owner/repo"),
      number: z.number().int().positive().describe("PR 编号"),
      projectId: z.string().optional().describe("可选，目标 Antigravity 项目 ID；省略时自动按仓库匹配"),
      extraNote: z.string().optional().describe("可选，追加给新对话的补充要求"),
    },
    _meta: {
      ui: { visibility: ["app", "model"] },
    },
  },
  async ({ repo, number, projectId, extraNote }) => {
    try {
      const [detail, index] = await Promise.all([
        fetchPrDetail(repo, number, false),
        getConversationIndex(false),
      ]);
      const targetProjectId = (projectId || "").trim() || matchProjectForRepo(index.projects, detail.repoName);
      const convTitle = `${detail.repoName} #${detail.number}: ${detail.title}`.slice(0, 90);
      const promptText = buildContinuePrPrompt(detail, extraNote);

      const created = await createAntigravityConversation({
        projectId: targetProjectId,
        title: convTitle,
        promptText,
      });

      const finalTitle =
        created.annotations?.title || created.state?.summary || convTitle;
      bindingStore.set(detail.key, created.id, finalTitle);
      clearConversationIndexCache();
      await copyToClipboard(finalTitle).catch(() => {});

      const linkedConv = {
        conversationId: created.id,
        title: finalTitle,
        lastModifiedTime: created.state?.updateTime || new Date().toISOString(),
        projectId: created.metadata?.projectId || targetProjectId,
        source: "manual",
        recentPrompts: [promptText.slice(0, 160)],
      };

      return {
        content: [
          {
            type: "text",
            text: `已为 ${detail.key} 开启新对话：[${finalTitle}](conversation://${created.id})`,
          },
        ],
        structuredContent: {
          created: true,
          prKey: detail.key,
          conversation: linkedConv,
        },
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `开启新对话失败：${err.message}` }],
        structuredContent: { created: false, error: err.message },
      };
    }
  },
);

server.registerTool(
  "prepare_continue_pr_prompt",
  {
    title: "复制 PR 续作上下文",
    description: "生成包含 PR 概述、分支与变更文件的续作提示词并写入剪贴板，便于在新对话粘贴发送并自动绑定。",
    inputSchema: {
      repo: z.string().describe("仓库全名，例如 owner/repo"),
      number: z.number().int().positive().describe("PR 编号"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ repo, number }) => {
    try {
      const detail = await fetchPrDetail(repo, number, false);
      const promptText = buildContinuePrPrompt(detail);
      await copyToClipboard(promptText);
      return {
        content: [{ type: "text", text: `已复制 ${detail.key} 的续作上下文（${promptText.length} 字符）` }],
        structuredContent: {
          copied: true,
          prKey: detail.key,
          promptLength: promptText.length,
        },
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `生成续作上下文失败：${err.message}` }],
        structuredContent: { copied: false, error: err.message },
      };
    }
  },
);

server.registerTool(
  "get_github_auth_status",
  {
    title: "查看 GitHub 登录账号状态",
    description: "列出本机 gh CLI 已登录的所有 GitHub 账号、当前激活账号及网页登录会话状态。",
    inputSchema: {},
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async () => {
    try {
      const status = await getGithubAuthStatus();
      return {
        content: [
          {
            type: "text",
            text: status.activeAccount
              ? `当前激活账号：@${status.activeAccount.login} (${status.activeAccount.host})`
              : "当前未登录任何 GitHub 账号",
          },
        ],
        structuredContent: status,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `查询 GitHub 账号状态失败：${err.message}` }],
        structuredContent: {
          accounts: [],
          activeAccount: null,
          envTokenOverride: false,
          pendingLogin: null,
          error: err.message,
        },
      };
    }
  },
);

server.registerTool(
  "switch_github_account",
  {
    title: "切换 GitHub 账号",
    description: "切换 gh CLI 当前激活的 GitHub 账号。",
    inputSchema: {
      host: z.string().describe("GitHub Host，例如 github.com"),
      user: z.string().describe("目标用户名"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ host, user }) => {
    try {
      const status = await switchGithubAccount(host, user);
      return {
        content: [{ type: "text", text: `已切换至 @${user} (${host})` }],
        structuredContent: status,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `切换账号失败：${err.message}` }],
        structuredContent: { error: err.message },
      };
    }
  },
);

server.registerTool(
  "start_github_web_login",
  {
    title: "启动 GitHub 网页 OAuth 登录",
    description: "启动 gh auth login --web 并返回一次性设备码和授权链接。",
    inputSchema: {
      hostname: z.string().optional().describe("GitHub Host，默认 github.com"),
      gitProtocol: z.enum(["ssh", "https"]).optional().describe("Git 操作协议，默认 ssh"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ hostname, gitProtocol } = {}) => {
    try {
      const res = await startGithubWebLogin({
        hostname: hostname || "github.com",
        gitProtocol: gitProtocol || "ssh",
      });
      await copyToClipboard(res.code).catch(() => {});
      return {
        content: [{ type: "text", text: `设备授权码：${res.code}（已复制），请打开 ${res.url}` }],
        structuredContent: res,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `启动 GitHub 网页登录失败：${err.message}` }],
        structuredContent: { started: false, error: err.message },
      };
    }
  },
);

server.registerTool(
  "cancel_github_web_login",
  {
    title: "取消 GitHub 网页登录",
    description: "终止正在等待授权的 gh auth login 进程。",
    inputSchema: {},
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async () => {
    const res = cancelGithubWebLogin();
    return {
      content: [{ type: "text", text: "已取消 GitHub 网页登录" }],
      structuredContent: res,
    };
  },
);

server.registerTool(
  "login_github_with_token",
  {
    title: "使用 Token 登录 GitHub",
    description: "通过 stdin 将 Personal Access Token 传入 gh auth login --with-token 完成登录。",
    inputSchema: {
      token: z.string().min(1).describe("GitHub Personal Access Token"),
      hostname: z.string().optional().describe("GitHub Host，默认 github.com"),
      gitProtocol: z.enum(["ssh", "https"]).optional().describe("Git 操作协议，默认 ssh"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ token, hostname, gitProtocol }) => {
    try {
      const status = await loginGithubWithToken({
        token,
        hostname: hostname || "github.com",
        gitProtocol: gitProtocol || "ssh",
      });
      return {
        content: [
          {
            type: "text",
            text: status.activeAccount
              ? `Token 登录成功，当前账号：@${status.activeAccount.login}`
              : "Token 登录成功",
          },
        ],
        structuredContent: status,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `Token 登录失败：${err.message}` }],
        structuredContent: { error: err.message },
      };
    }
  },
);

server.registerTool(
  "logout_github_account",
  {
    title: "退出 GitHub 账号",
    description: "从本地 gh CLI 注销指定 GitHub 账号。",
    inputSchema: {
      host: z.string().describe("GitHub Host，例如 github.com"),
      user: z.string().describe("要退出的用户名"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ host, user }) => {
    try {
      const status = await logoutGithubAccount(host, user);
      return {
        content: [{ type: "text", text: `已退出 @${user} (${host})` }],
        structuredContent: status,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `退出账号失败：${err.message}` }],
        structuredContent: { error: err.message },
      };
    }
  },
);

server.registerTool(
  "copy_for_jump",
  {
    title: "复制到剪贴板",
    description: "将对话标题或链接写入 macOS 系统剪贴板，便于通过 ⌘K 快速跳转回对话。",
    inputSchema: {
      text: z.string().min(1).describe("要复制的文本"),
      label: z.string().optional().describe("提示文案标签"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ text, label }) => {
    try {
      await copyToClipboard(text);
      return {
        content: [{ type: "text", text: `已复制：${label || text}` }],
        structuredContent: {
          copied: true,
          text,
          label: label || text,
        },
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `复制失败：${err.message}` }],
        structuredContent: { error: err.message, copied: false },
      };
    }
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`[agy-pr-review] fatal error: ${err?.stack || err}\n`);
  process.exit(1);
});
