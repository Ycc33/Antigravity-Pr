import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { BindingStore, normalizePrKey } from "./bindings.mjs";
import {
  loadConversationSummaries,
  readRecentUserPrompts,
  resolveConversationForPr,
  scanPrConversationMatches,
} from "./conversations.mjs";
import { clearPrCache, fetchMyPrs, fetchPrDetail } from "./github.mjs";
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

/** Combine PR list with local conversation summaries, transcript matches, and manual bindings. */
async function buildEnrichedPrList({ state = "open", repo = "", refresh = false } = {}) {
  const [prs, summaries] = await Promise.all([
    fetchMyPrs(state, refresh),
    loadConversationSummaries(),
  ]);
  const matchMap = await scanPrConversationMatches(summaries.byId);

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
      matchMap,
      summaries.byId,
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

const server = new McpServer(
  {
    name: "agy-pr-review",
    version: "1.0.0",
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
    title: "我的 PR 审查面板",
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
    title: "我的 PR",
    description: "打开「我的 PR」交互面板，读取当前 GitHub 账号创建的 Pull Requests 概述并跳转回来源对话继续。",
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
          { type: "global", title: "我的 PR" },
          { type: "aux_pane", title: "我的 PR" },
        ],
      },
    },
  },
  async (args = {}) => {
    try {
      const state = args.state || "open";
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
      return {
        isError: true,
        content: [{ type: "text", text: `读取 PR 列表失败：${err.message}` }],
        structuredContent: { error: err.message, prs: [], total: 0, repos: [], state: args.state || "open" },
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
      return {
        isError: true,
        content: [{ type: "text", text: `拉取 PR 失败：${err.message}` }],
        structuredContent: { error: err.message, prs: [], total: 0, repos: [] },
      };
    }
  },
);

server.registerTool(
  "get_pr_detail",
  {
    title: "获取 PR 详情与关联对话",
    description: "读取指定 PR 的完整概述、变更文件、审查与检查状态以及关联对话详情。",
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
      const [detail, summaries] = await Promise.all([
        fetchPrDetail(repo, number),
        loadConversationSummaries(),
      ]);
      const matchMap = await scanPrConversationMatches(summaries.byId);
      const { conversation, candidates } = resolveConversationForPr(
        detail.key,
        bindingStore,
        matchMap,
        summaries.byId,
      );
      const recentPrompts = conversation
        ? await readRecentUserPrompts(conversation.conversationId, 2)
        : [];

      const result = {
        ...detail,
        conversation: conversation ? { ...conversation, recentPrompts } : null,
        candidates,
      };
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
      const { topLevel } = await loadConversationSummaries();
      const q = String(args.query || "").trim().toLowerCase();
      const filtered = q
        ? topLevel.filter(
            (c) =>
              c.title.toLowerCase().includes(q) ||
              c.preview.toLowerCase().includes(q) ||
              c.id.toLowerCase().includes(q),
          )
        : topLevel;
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
        const { byId } = await loadConversationSummaries();
        resolvedTitle = byId.get(cid)?.title || cid;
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
