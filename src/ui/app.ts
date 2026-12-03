import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { marked } from "marked";

interface ConversationRef {
  conversationId: string;
  title: string;
  lastModifiedTime: string;
  projectId: string;
  source: "manual" | "auto-create" | "auto-mention" | string;
  score?: number;
  recentPrompts?: string[];
}

interface ProjectOption {
  projectId: string;
  name: string;
}

interface PrSummary {
  key: string;
  repo: string;
  repoName: string;
  number: number;
  title: string;
  url: string;
  state: string;
  isDraft: boolean;
  author: string;
  createdAt: string;
  updatedAt: string;
  conversation: ConversationRef | null;
  candidates: ConversationRef[];
}

interface PrDetail extends PrSummary {
  body: string;
  headRefName: string;
  baseRefName: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  mergeable: string;
  reviewDecision: string;
  matchedProjectId?: string;
  canCreateConversation?: boolean;
  labels: Array<{ name: string; color?: string }>;
  reviewRequests: string[];
  reviews: Array<{ author: string; state: string; submittedAt: string; body: string }>;
  checks: Array<{ name: string; status: string; conclusion: string; detailsUrl: string }>;
  files: Array<{ path: string; additions: number; deletions: number; changeType: string }>;
  comments: Array<{ author: string; createdAt: string; body: string }>;
}

interface ConversationListItem {
  id: string;
  title: string;
  preview: string;
  lastModifiedTime: string;
  projectId: string;
}

type FilterState = "open" | "merged" | "closed" | "all";
type DetailTab = "summary" | "changes";

interface AppState {
  filterState: FilterState;
  repoFilter: string;
  searchQuery: string;
  prs: PrSummary[];
  repos: string[];
  projects: ProjectOption[];
  selectedKey: string | null;
  detail: PrDetail | null;
  activeTab: DetailTab;
  loadingList: boolean;
  loadingDetail: boolean;
  creatingConversation: boolean;
  listError: string | null;
  detailError: string | null;
  banner: { kind: "info" | "success" | "error"; text: string } | null;
  bindModalOpen: boolean;
  bindQuery: string;
  bindLoading: boolean;
  conversations: ConversationListItem[];
  mobileShowingDetail: boolean;
  canOpenLinks: boolean;
  canSendMessage: boolean;
  canCreateConversation: boolean;
}

interface DomRefs {
  sidebar: HTMLElement;
  countPill: HTMLElement;
  refreshBtn: HTMLButtonElement;
  stateButtons: Map<FilterState, HTMLButtonElement>;
  searchInput: HTMLInputElement;
  repoSelect: HTMLSelectElement;
  prList: HTMLElement;
  detailPane: HTMLElement;
  bannerSlot: HTMLElement;
  detailContent: HTMLElement;
  modalRoot: HTMLElement;
  modalList: HTMLElement | null;
}

const state: AppState = {
  filterState: "open",
  repoFilter: "",
  searchQuery: "",
  prs: [],
  repos: [],
  projects: [],
  selectedKey: null,
  detail: null,
  activeTab: "summary",
  loadingList: true,
  loadingDetail: false,
  creatingConversation: false,
  listError: null,
  detailError: null,
  banner: null,
  bindModalOpen: false,
  bindQuery: "",
  bindLoading: false,
  conversations: [],
  mobileShowingDetail: false,
  canOpenLinks: false,
  canSendMessage: false,
  canCreateConversation: false,
};

let refs: DomRefs | null = null;
let lastDetailKeyRendered: string | null = null;
let lastDetailTabRendered: DetailTab = "summary";

// Client-side detail cache & single-flight latest-wins queue to avoid exceeding the host's 4-concurrent tool limit
const detailCache = new Map<string, PrDetail>();
let detailRequestInFlight = false;
let pendingDetailTarget: { repo: string; number: number; forceRefresh: boolean } | null = null;

marked.setOptions({
  gfm: true,
  breaks: true,
});

const app = new App({ name: "我的 PR", version: "1.0.0" }, {}, { autoResize: false });

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  textContent?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (textContent !== undefined) node.textContent = textContent;
  return node;
}

function formatRelativeTime(iso: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks} 周前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return iso.slice(0, 10);
}

function statusMeta(pr: { state: string; isDraft: boolean }): { label: string; cls: string } {
  const st = String(pr.state || "").toUpperCase();
  if (st === "MERGED") return { label: "已合并", cls: "badge-merged" };
  if (st === "CLOSED") return { label: "已关闭", cls: "badge-closed" };
  if (pr.isDraft) return { label: "草稿", cls: "badge-draft" };
  return { label: "已打开", cls: "badge-open" };
}

function sourceLabel(source: string): string {
  if (source === "manual") return "手动绑定";
  if (source === "auto-create") return "自动识别 · 创建";
  if (source === "auto-mention") return "自动识别 · 提及";
  return "已关联";
}

function sanitizeMarkdownHtml(rawHtml: string): DocumentFragment {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${rawHtml}</div>`, "text/html");
  const root = doc.body.firstElementChild;
  const frag = document.createDocumentFragment();
  if (!root) return frag;

  const blockedTags = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "FORM", "LINK", "META", "BASE"]);

  function cleanNode(node: Node): Node | null {
    if (node.nodeType === Node.TEXT_NODE) {
      return document.createTextNode(node.textContent || "");
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }
    const element = node as Element;
    const tagName = element.tagName.toUpperCase();
    if (blockedTags.has(tagName)) {
      return null;
    }

    const cloned = document.createElement(element.tagName.toLowerCase());
    for (const attr of Array.from(element.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value;
      if (name.startsWith("on") || name === "style") continue;
      if (name === "href" || name === "src") {
        const trimmed = val.trim();
        if (!/^https?:\/\//i.test(trimmed)) {
          continue;
        }
      }
      if (name === "target" || name === "rel") continue;
      cloned.setAttribute(name, val);
    }
    if (tagName === "A") {
      cloned.setAttribute("rel", "noopener noreferrer");
    }

    for (const child of Array.from(element.childNodes)) {
      const cleanedChild = cleanNode(child);
      if (cleanedChild) cloned.appendChild(cleanedChild);
    }
    return cloned;
  }

  for (const child of Array.from(root.childNodes)) {
    const cleaned = cleanNode(child);
    if (cleaned) frag.appendChild(cleaned);
  }
  return frag;
}

function getFilteredPrs(): PrSummary[] {
  const q = state.searchQuery.trim().toLowerCase();
  const repoF = state.repoFilter.trim().toLowerCase();

  return state.prs.filter((pr) => {
    if (repoF && pr.repo.toLowerCase() !== repoF) return false;
    if (!q) return true;
    const convTitle = pr.conversation?.title?.toLowerCase() || "";
    return (
      pr.title.toLowerCase().includes(q) ||
      pr.repo.toLowerCase().includes(q) ||
      `#${pr.number}`.includes(q) ||
      String(pr.number).includes(q) ||
      convTitle.includes(q)
    );
  });
}

function mountShell() {
  if (refs) return;
  const root = document.getElementById("app");
  if (!root) return;
  root.innerHTML = "";

  const shell = el("div", "app-shell");
  const sidebar = el("aside", "sidebar");

  const header = el("div", "sidebar-header");
  const titleWrap = el("div", "sidebar-title-wrap");
  titleWrap.appendChild(el("span", "sidebar-title", "我的 PR"));
  const countPill = el("span", "count-pill", "0");
  titleWrap.appendChild(countPill);
  header.appendChild(titleWrap);

  const refreshBtn = el("button", "icon-btn", "↻");
  refreshBtn.title = "从 GitHub 刷新";
  refreshBtn.addEventListener("click", () => {
    detailCache.clear();
    void loadPrList(true);
  });
  header.appendChild(refreshBtn);
  sidebar.appendChild(header);

  const stateBar = el("div", "state-tabs");
  const stateButtons = new Map<FilterState, HTMLButtonElement>();
  const states: Array<{ key: FilterState; label: string }> = [
    { key: "open", label: "已打开" },
    { key: "merged", label: "已合并" },
    { key: "closed", label: "已关闭" },
    { key: "all", label: "全部" },
  ];
  for (const st of states) {
    const btn = el("button", `state-tab ${state.filterState === st.key ? "active" : ""}`, st.label);
    btn.addEventListener("click", () => {
      if (state.filterState !== st.key) {
        state.filterState = st.key;
        detailCache.clear();
        syncSidebarHeaderControls();
        void loadPrList(false);
      }
    });
    stateButtons.set(st.key, btn);
    stateBar.appendChild(btn);
  }
  sidebar.appendChild(stateBar);

  const filterBox = el("div", "filter-box");
  const searchInput = el("input", "search-input");
  searchInput.type = "search";
  searchInput.placeholder = "搜索标题、仓库、#编号或关联对话…";
  searchInput.addEventListener("input", () => {
    state.searchQuery = searchInput.value;
    renderSidebarList(false);
  });
  filterBox.appendChild(searchInput);

  const repoSelect = el("select", "repo-select hidden");
  repoSelect.addEventListener("change", () => {
    state.repoFilter = repoSelect.value;
    renderSidebarList(false);
  });
  filterBox.appendChild(repoSelect);
  sidebar.appendChild(filterBox);

  const prList = el("div", "pr-list");
  sidebar.appendChild(prList);

  const DEFAULT_SIDEBAR_WIDTH = 316;
  const MIN_SIDEBAR_WIDTH = 220;
  let currentSidebarWidth = DEFAULT_SIDEBAR_WIDTH;

  function maxSidebarWidth(): number {
    const winW = window.innerWidth || 1200;
    return Math.max(MIN_SIDEBAR_WIDTH + 20, Math.min(600, Math.floor(winW * 0.55)));
  }

  function applySidebarWidth(nextWidth: number) {
    const clamped = Math.max(MIN_SIDEBAR_WIDTH, Math.min(maxSidebarWidth(), Math.round(nextWidth)));
    currentSidebarWidth = clamped;
    document.documentElement.style.setProperty("--sidebar-width", `${clamped}px`);
  }

  const resizer = el("div", "sidebar-resizer");
  resizer.title = "拖拽调整宽度（双击恢复默认）";

  let dragStartX = 0;
  let dragStartWidth = DEFAULT_SIDEBAR_WIDTH;
  let dragging = false;

  resizer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    dragging = true;
    dragStartX = e.clientX;
    dragStartWidth = sidebar.getBoundingClientRect().width || currentSidebarWidth;
    resizer.classList.add("dragging");
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    resizer.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  resizer.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    applySidebarWidth(dragStartWidth + (e.clientX - dragStartX));
  });

  function stopDrag(e: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove("dragging");
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    if (resizer.hasPointerCapture(e.pointerId)) {
      resizer.releasePointerCapture(e.pointerId);
    }
  }

  resizer.addEventListener("pointerup", stopDrag);
  resizer.addEventListener("pointercancel", stopDrag);
  resizer.addEventListener("dblclick", () => {
    applySidebarWidth(DEFAULT_SIDEBAR_WIDTH);
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth > 740) {
      applySidebarWidth(currentSidebarWidth);
    }
  });

  const detailPane = el("main", "detail-pane");
  const bannerSlot = el("div", "banner-slot");
  const detailContent = el("div", "detail-content");
  detailPane.appendChild(bannerSlot);
  detailPane.appendChild(detailContent);

  const modalRoot = el("div", "modal-root");

  shell.appendChild(sidebar);
  shell.appendChild(resizer);
  shell.appendChild(detailPane);
  root.appendChild(shell);
  root.appendChild(modalRoot);

  refs = {
    sidebar,
    countPill,
    refreshBtn,
    stateButtons,
    searchInput,
    repoSelect,
    prList,
    detailPane,
    bannerSlot,
    detailContent,
    modalRoot,
    modalList: null,
  };
}

function updateMobileViewClasses() {
  if (!refs) return;
  refs.sidebar.classList.toggle("mobile-hidden", state.mobileShowingDetail);
  refs.detailPane.classList.toggle("mobile-active", state.mobileShowingDetail);
}

function syncSidebarHeaderControls() {
  if (!refs) return;
  refs.refreshBtn.disabled = state.loadingList;
  for (const [key, btn] of refs.stateButtons.entries()) {
    btn.classList.toggle("active", state.filterState === key);
  }
}

function syncRepoOptions() {
  if (!refs) return;
  const select = refs.repoSelect;
  if (state.repos.length <= 1) {
    select.classList.add("hidden");
    return;
  }
  select.classList.remove("hidden");
  select.innerHTML = "";
  const allOpt = el("option", undefined, `全部仓库 (${state.repos.length})`);
  allOpt.value = "";
  select.appendChild(allOpt);
  for (const r of state.repos) {
    const opt = el("option", undefined, r.split("/").pop() || r);
    opt.value = r;
    if (state.repoFilter === r) opt.selected = true;
    select.appendChild(opt);
  }
}

function updateSelectedPrHighlight() {
  if (!refs) return;
  for (const node of Array.from(refs.prList.children)) {
    const key = (node as HTMLElement).dataset?.prKey;
    if (key) {
      node.classList.toggle("selected", key === state.selectedKey);
    }
  }
}

function updatePrItemConversationChip(prKey: string, conv: ConversationRef | null) {
  if (!refs) return;
  for (const node of Array.from(refs.prList.children)) {
    const item = node as HTMLElement;
    if (item.dataset?.prKey !== prKey) continue;
    const chip = item.querySelector(".conv-chip") as HTMLElement | null;
    if (!chip) return;
    if (conv) {
      chip.className = "conv-chip";
      chip.textContent = `↩ ${conv.title}`;
      chip.title = `关联对话：${conv.title}`;
    } else {
      chip.className = "conv-chip unlinked";
      chip.textContent = "未关联对话";
      chip.title = "";
    }
    return;
  }
}

function renderSidebarList(preserveScroll = true) {
  mountShell();
  if (!refs) return;

  syncSidebarHeaderControls();
  const filtered = getFilteredPrs();
  refs.countPill.textContent = String(filtered.length);

  const prevScroll = preserveScroll ? refs.prList.scrollTop : 0;
  refs.prList.innerHTML = "";

  if (state.loadingList && state.prs.length === 0) {
    refs.prList.appendChild(el("div", "empty-hint", "正在从 GitHub 读取你创建的 PR…"));
    return;
  }

  if (state.listError) {
    const errBox = el("div", "error-box");
    errBox.appendChild(el("div", "error-title", "读取 PR 列表失败"));
    errBox.appendChild(el("div", "error-msg", state.listError));
    const retry = el("button", "btn btn-secondary", "重试");
    retry.addEventListener("click", () => void loadPrList(true));
    errBox.appendChild(retry);
    refs.prList.appendChild(errBox);
    return;
  }

  if (filtered.length === 0) {
    refs.prList.appendChild(el("div", "empty-hint", "没有匹配的 Pull Request"));
    return;
  }

  for (const pr of filtered) {
    const isSelected = pr.key === state.selectedKey;
    const item = el("button", `pr-item ${isSelected ? "selected" : ""}`);
    item.dataset.prKey = pr.key;
    item.addEventListener("click", () => {
      state.mobileShowingDetail = true;
      updateMobileViewClasses();
      if (state.selectedKey === pr.key && state.detail?.key === pr.key && !state.detailError) {
        return;
      }
      requestPrDetail(pr.repo, pr.number, false);
    });

    item.appendChild(el("div", "pr-item-title", pr.title));

    const metaRow = el("div", "pr-item-meta");
    const meta = statusMeta(pr);
    metaRow.appendChild(el("span", `status-dot ${meta.cls}`));
    metaRow.appendChild(el("span", "pr-item-repo", `${pr.repoName} #${pr.number}`));
    metaRow.appendChild(el("span", "pr-item-time", formatRelativeTime(pr.updatedAt)));
    item.appendChild(metaRow);

    const convRow = el("div", "pr-item-conv");
    if (pr.conversation) {
      const badge = el("span", "conv-chip", `↩ ${pr.conversation.title}`);
      badge.title = `关联对话：${pr.conversation.title}`;
      convRow.appendChild(badge);
    } else {
      convRow.appendChild(el("span", "conv-chip unlinked", "未关联对话"));
    }
    item.appendChild(convRow);
    refs.prList.appendChild(item);
  }

  if (preserveScroll) {
    refs.prList.scrollTop = prevScroll;
  }
}

function renderBanner() {
  mountShell();
  if (!refs) return;
  refs.bannerSlot.innerHTML = "";
  if (!state.banner) return;

  const bar = el("div", `banner banner-${state.banner.kind}`);
  bar.appendChild(el("span", "banner-text", state.banner.text));
  const close = el("button", "banner-close", "✕");
  close.addEventListener("click", () => {
    state.banner = null;
    renderBanner();
  });
  bar.appendChild(close);
  refs.bannerSlot.appendChild(bar);
}

function showBanner(kind: "info" | "success" | "error", text: string) {
  state.banner = { kind, text };
  renderBanner();
}

async function copyText(text: string, bannerText: string) {
  try {
    const res = await app.callServerTool({
      name: "copy_for_jump",
      arguments: { text, label: bannerText },
    });
    if (res.isError) {
      const msg = (res.structuredContent as { error?: string } | undefined)?.error || "复制失败";
      showBanner("error", msg);
      return false;
    }
    showBanner("success", bannerText);
    return true;
  } catch (err) {
    showBanner("error", `复制失败：${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

async function jumpToConversation(conv: ConversationRef) {
  const copyVal = conv.title && conv.title !== conv.conversationId ? conv.title : conv.conversationId;
  await copyText(
    copyVal,
    `已复制「${copyVal}」— 在 Antigravity 按 ⌘K 粘贴回车即可直接回到该对话`,
  );
}

async function continueInCurrentConversation(pr: PrDetail) {
  if (!state.canSendMessage) return;
  try {
    await app.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: `继续处理 PR ${pr.key}（${pr.title}）：${pr.url}`,
        },
      ],
    });
    showBanner("success", `已将 ${pr.key} 发送至当前对话继续`);
  } catch (err) {
    showBanner("error", `发送消息失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function copyPrPromptForNewConversation(pr: PrDetail) {
  if (state.creatingConversation) return;
  state.creatingConversation = true;
  renderDetailPane();

  try {
    const res = await app.callServerTool({
      name: "prepare_continue_pr_prompt",
      arguments: { repo: pr.repo, number: pr.number },
    });
    const sc = (res.structuredContent || {}) as { copied?: boolean; error?: string };
    if (res.isError || !sc.copied) {
      showBanner("error", sc.error || "复制 PR 上下文失败");
      return;
    }
    showBanner(
      "success",
      `已复制 ${pr.key} 的续作上下文 — 按 ⌘N 新建对话粘贴发送即可（新对话将自动反绑此 PR；在右侧栏打开面板可一键直建）`,
    );
  } catch (err) {
    showBanner("error", `复制 PR 上下文失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    state.creatingConversation = false;
    renderDetailPane();
  }
}

async function startNewConversationForPr(pr: PrDetail, selectedProjectId: string) {
  if (state.creatingConversation) return;
  state.creatingConversation = true;
  renderDetailPane();

  try {
    if (state.canCreateConversation || pr.canCreateConversation) {
      const res = await app.callServerTool({
        name: "create_pr_conversation",
        arguments: {
          repo: pr.repo,
          number: pr.number,
          projectId: selectedProjectId || undefined,
        },
      });
      const sc = (res.structuredContent || {}) as {
        created?: boolean;
        conversation?: ConversationRef;
        error?: string;
      };
      if (res.isError || !sc.created || !sc.conversation) {
        showBanner("error", sc.error || "开启新对话失败");
        return;
      }

      applyBoundConversation(pr.key, sc.conversation);
      showBanner(
        "success",
        `已开启新对话并复制标题「${sc.conversation.title}」— 可在左侧项目列表查看，或按 ⌘K 粘贴回车直达`,
      );
      return;
    }

    if (state.canSendMessage) {
      const msgRes = await app.sendMessage({
        role: "user",
        content: [
          {
            type: "text",
            text: `请帮我继续处理我创建的 PR ${pr.key}（${pr.title}）：${pr.url}\n分支：${pr.headRefName} → ${pr.baseRefName}`,
          },
        ],
        _meta: {
          "com.google.antigravity/message": { target: "new" },
        },
      } as Parameters<App["sendMessage"]>[0]);

      const metaMsg = (msgRes as { _meta?: Record<string, { conversationId?: string }> })?._meta?.[
        "com.google.antigravity/message"
      ];
      const newCid = metaMsg?.conversationId;
      if (newCid) {
        const title = `${pr.repoName} #${pr.number}: ${pr.title}`.slice(0, 90);
        await app.callServerTool({
          name: "bind_pr_conversation",
          arguments: {
            prKey: pr.key,
            conversationId: newCid,
            conversationTitle: title,
          },
        });
        applyBoundConversation(pr.key, {
          conversationId: newCid,
          title,
          lastModifiedTime: new Date().toISOString(),
          projectId: "",
          source: "manual",
        });
        await copyText(
          title,
          `已在新对话开启并绑定「${title}」— 按 ⌘K 粘贴回车直达`,
        );
      } else {
        showBanner("success", `已发起新对话继续处理 ${pr.key}`);
      }
      return;
    }

    showBanner("error", "当前视图不支持直接开启新对话：插件进程未获取到 ConversationService 连接环境变量");
  } catch (err) {
    showBanner("error", `开启新对话失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    state.creatingConversation = false;
    renderDetailPane();
  }
}

function applyBoundConversation(prKey: string, conv: ConversationRef | null) {
  const idx = state.prs.findIndex((p) => p.key === prKey);
  if (idx >= 0) {
    const existingCandidates = state.prs[idx].candidates || [];
    const nextCandidates = conv
      ? [conv, ...existingCandidates.filter((c) => c.conversationId !== conv.conversationId)]
      : existingCandidates.filter((c) => c.source !== "manual");
    state.prs[idx] = {
      ...state.prs[idx],
      conversation: conv,
      candidates: nextCandidates,
    };
    updatePrItemConversationChip(prKey, conv);
  }

  const cached = detailCache.get(prKey);
  if (cached) {
    const updated: PrDetail = {
      ...cached,
      conversation: conv,
    };
    detailCache.set(prKey, updated);
    if (state.detail?.key === prKey) {
      state.detail = updated;
    }
  }
}

async function openExternalUrl(url: string) {
  if (!url) return;
  if (state.canOpenLinks) {
    try {
      const res = await app.openLink({ url });
      if (!res?.isError) return;
    } catch {
      // Fall back to clipboard copy below
    }
  }
  await copyText(url, `已复制链接：${url}`);
}

async function loadPrList(refresh = false) {
  state.loadingList = true;
  state.listError = null;
  renderSidebarList(true);

  try {
    const res = await app.callServerTool({
      name: "list_my_prs",
      arguments: { state: state.filterState, refresh },
    });
    const sc = (res.structuredContent || {}) as {
      prs?: PrSummary[];
      repos?: string[];
      projects?: ProjectOption[];
      canCreateConversation?: boolean;
      error?: string;
    };
    if (res.isError || sc.error) {
      state.listError = sc.error || "拉取 PR 列表失败";
      state.prs = [];
    } else {
      applyListPayload(
        sc.prs || [],
        sc.repos || [],
        sc.projects || [],
        Boolean(sc.canCreateConversation),
      );
    }
  } catch (err) {
    state.listError = err instanceof Error ? err.message : String(err);
  } finally {
    state.loadingList = false;
    syncRepoOptions();
    renderSidebarList(true);
    renderDetailPane();
  }
}

function applyListPayload(
  prs: PrSummary[],
  repos: string[],
  projects: ProjectOption[],
  canCreateConversation: boolean,
) {
  state.prs = prs;
  state.repos = repos;
  if (projects.length > 0) {
    state.projects = projects;
  }
  state.canCreateConversation = canCreateConversation;
  state.loadingList = false;
  state.listError = null;

  if (state.repoFilter && !repos.some((r) => r.toLowerCase() === state.repoFilter.toLowerCase())) {
    state.repoFilter = "";
  }

  syncRepoOptions();
  renderSidebarList(true);

  const visible = getFilteredPrs();
  const stillExists = state.selectedKey && visible.some((p) => p.key === state.selectedKey);
  if (stillExists) {
    const target = visible.find((p) => p.key === state.selectedKey)!;
    requestPrDetail(target.repo, target.number, false);
  } else if (visible.length > 0) {
    state.selectedKey = visible[0].key;
    updateSelectedPrHighlight();
    requestPrDetail(visible[0].repo, visible[0].number, false);
  } else {
    state.selectedKey = null;
    state.detail = null;
    renderDetailPane();
  }
}

/**
 * Single-flight latest-wins loader for PR details.
 * Prevents concurrent `tools/call` bursts when users click rapidly across PRs.
 */
function requestPrDetail(repo: string, number: number, forceRefresh = false) {
  const key = `${repo}#${number}`;
  state.selectedKey = key;
  state.detailError = null;
  updateSelectedPrHighlight();

  if (!forceRefresh && detailCache.has(key)) {
    state.detail = detailCache.get(key)!;
    state.loadingDetail = false;
    renderDetailPane();
    return;
  }

  state.loadingDetail = true;
  renderDetailPane();

  if (detailRequestInFlight) {
    pendingDetailTarget = { repo, number, forceRefresh };
    return;
  }

  void runDetailFetch(repo, number, forceRefresh);
}

async function runDetailFetch(repo: string, number: number, forceRefresh: boolean) {
  detailRequestInFlight = true;
  const key = `${repo}#${number}`;

  try {
    const res = await app.callServerTool({
      name: "get_pr_detail",
      arguments: { repo, number, refresh: forceRefresh },
    });
    const sc = (res.structuredContent || {}) as Partial<PrDetail> & { error?: string };

    if (!res.isError && !sc.error && sc.key) {
      const detailObj = sc as PrDetail;
      detailCache.set(detailObj.key, detailObj);
      if (detailObj.canCreateConversation !== undefined) {
        state.canCreateConversation = Boolean(detailObj.canCreateConversation);
      }
      const idx = state.prs.findIndex((p) => p.key === detailObj.key);
      if (idx >= 0 && detailObj.conversation !== undefined) {
        state.prs[idx] = {
          ...state.prs[idx],
          conversation: detailObj.conversation || null,
          candidates: detailObj.candidates || state.prs[idx].candidates,
        };
        updatePrItemConversationChip(detailObj.key, detailObj.conversation || null);
      }
      if (state.selectedKey === key) {
        state.detail = detailObj;
        state.detailError = null;
      }
    } else if (state.selectedKey === key) {
      state.detailError = sc.error || "获取 PR 详情失败";
      state.detail = null;
    }
  } catch (err) {
    if (state.selectedKey === key) {
      state.detailError = err instanceof Error ? err.message : String(err);
    }
  } finally {
    detailRequestInFlight = false;
    const nextTarget = pendingDetailTarget;
    pendingDetailTarget = null;

    if (nextTarget) {
      const nextKey = `${nextTarget.repo}#${nextTarget.number}`;
      if (!nextTarget.forceRefresh && detailCache.has(nextKey)) {
        if (state.selectedKey === nextKey) {
          state.detail = detailCache.get(nextKey)!;
          state.loadingDetail = false;
          state.detailError = null;
          renderDetailPane();
        }
      } else {
        void runDetailFetch(nextTarget.repo, nextTarget.number, nextTarget.forceRefresh);
      }
    } else {
      state.loadingDetail = false;
      renderDetailPane();
    }
  }
}

async function openBindModal() {
  state.bindModalOpen = true;
  state.bindQuery = "";
  mountBindModal();
  await fetchConversationsForModal("");
}

function closeBindModal() {
  state.bindModalOpen = false;
  if (refs) {
    refs.modalRoot.innerHTML = "";
    refs.modalList = null;
  }
}

function mountBindModal() {
  if (!refs) return;
  refs.modalRoot.innerHTML = "";
  if (!state.bindModalOpen) {
    refs.modalList = null;
    return;
  }

  const backdrop = el("div", "modal-backdrop");
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) {
      closeBindModal();
    }
  });

  const modal = el("div", "modal");
  const head = el("div", "modal-head");
  head.appendChild(el("strong", undefined, `关联 Antigravity 对话 — ${state.selectedKey || ""}`));
  const closeBtn = el("button", "icon-btn", "✕");
  closeBtn.addEventListener("click", closeBindModal);
  head.appendChild(closeBtn);
  modal.appendChild(head);

  const searchBar = el("div", "modal-search-bar");
  const input = el("input", "modal-search-input");
  input.type = "search";
  input.placeholder = "输入对话标题、关键词或 ID 筛选…";
  input.value = state.bindQuery;
  input.addEventListener("input", () => {
    state.bindQuery = input.value;
    void fetchConversationsForModal(state.bindQuery);
  });
  searchBar.appendChild(input);

  if (state.detail?.conversation?.source === "manual") {
    const unbindBtn = el("button", "btn btn-danger", "解除手动绑定");
    unbindBtn.addEventListener("click", () => void bindSelectedConversation("", ""));
    searchBar.appendChild(unbindBtn);
  }
  modal.appendChild(searchBar);

  const list = el("div", "modal-list");
  modal.appendChild(list);
  backdrop.appendChild(modal);
  refs.modalRoot.appendChild(backdrop);
  refs.modalList = list;
  renderBindModalList();
  input.focus();
}

function renderBindModalList() {
  if (!refs?.modalList) return;
  const list = refs.modalList;
  list.innerHTML = "";

  if (state.bindLoading && state.conversations.length === 0) {
    list.appendChild(el("div", "empty-hint", "正在读取本地对话列表…"));
    return;
  }
  if (state.conversations.length === 0) {
    list.appendChild(el("div", "empty-hint", "未找到匹配的本地 Antigravity 对话"));
    return;
  }

  for (const conv of state.conversations) {
    const row = el("button", "modal-conv-item");
    row.addEventListener("click", () => void bindSelectedConversation(conv.id, conv.title));
    const rowTop = el("div", "modal-conv-top");
    rowTop.appendChild(el("span", "modal-conv-title", conv.title));
    rowTop.appendChild(el("span", "meta-muted", formatRelativeTime(conv.lastModifiedTime)));
    row.appendChild(rowTop);
    if (conv.preview) {
      row.appendChild(el("div", "modal-conv-preview", conv.preview));
    }
    list.appendChild(row);
  }
}

async function fetchConversationsForModal(query: string) {
  state.bindLoading = true;
  renderBindModalList();
  try {
    const res = await app.callServerTool({
      name: "list_conversations",
      arguments: { query, limit: 80 },
    });
    const sc = (res.structuredContent || {}) as { conversations?: ConversationListItem[] };
    state.conversations = sc.conversations || [];
  } catch (err) {
    showBanner("error", `读取对话列表失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    state.bindLoading = false;
    renderBindModalList();
  }
}

async function bindSelectedConversation(conversationId: string, conversationTitle: string) {
  const target = state.detail || state.prs.find((p) => p.key === state.selectedKey);
  if (!target) return;

  try {
    const res = await app.callServerTool({
      name: "bind_pr_conversation",
      arguments: {
        prKey: target.key,
        conversationId,
        conversationTitle,
      },
    });
    if (res.isError) {
      const errMsg = (res.structuredContent as { error?: string } | undefined)?.error || "绑定失败";
      showBanner("error", errMsg);
      return;
    }
    closeBindModal();
    showBanner(
      "success",
      conversationId ? `已绑定 ${target.key} 到对话「${conversationTitle}」` : `已解除 ${target.key} 的手动绑定`,
    );
    detailCache.delete(target.key);
    requestPrDetail(target.repo, target.number, false);
  } catch (err) {
    showBanner("error", `绑定操作失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

function renderConversationCard(detail: PrDetail): HTMLElement {
  const card = el("section", `conv-card ${detail.conversation ? "linked" : "unlinked"}`);

  const top = el("div", "conv-card-header");
  const titleSide = el("div", "conv-card-title-wrap");
  if (detail.conversation) {
    titleSide.appendChild(el("span", "conv-source-tag", sourceLabel(detail.conversation.source)));
    titleSide.appendChild(el("strong", "conv-card-title", detail.conversation.title));
  } else {
    titleSide.appendChild(el("strong", "conv-card-title", "暂未关联 Antigravity 对话"));
  }
  top.appendChild(titleSide);

  const actions = el("div", "conv-card-actions");
  if (detail.conversation) {
    const jumpBtn = el("button", "btn btn-primary", "↗ 返回原对话继续");
    jumpBtn.addEventListener("click", () => {
      if (detail.conversation) void jumpToConversation(detail.conversation);
    });
    actions.appendChild(jumpBtn);

    if (state.canSendMessage) {
      const sendBtn = el("button", "btn btn-secondary", "在当前对话继续");
      sendBtn.addEventListener("click", () => void continueInCurrentConversation(detail));
      actions.appendChild(sendBtn);
    }

    const copyIdBtn = el("button", "btn btn-ghost", "复制 ID");
    copyIdBtn.addEventListener("click", () => {
      if (detail.conversation) {
        void copyText(detail.conversation.conversationId, `已复制对话 ID：${detail.conversation.conversationId}`);
      }
    });
    actions.appendChild(copyIdBtn);
  } else {
    let selectedProjectId = detail.matchedProjectId || "";
    if (state.projects.length > 0 && (state.canCreateConversation || detail.canCreateConversation)) {
      const projSelect = el("select", "project-select");
      projSelect.title = "选择新建对话所属的 Antigravity 项目";
      const noneOpt = el("option", undefined, "默认项目");
      noneOpt.value = "";
      projSelect.appendChild(noneOpt);
      for (const proj of state.projects) {
        const opt = el("option", undefined, `项目：${proj.name}`);
        opt.value = proj.projectId;
        if (proj.projectId === selectedProjectId) opt.selected = true;
        projSelect.appendChild(opt);
      }
      projSelect.addEventListener("change", () => {
        selectedProjectId = projSelect.value;
      });
      actions.appendChild(projSelect);
    }

    if (state.canCreateConversation || detail.canCreateConversation || state.canSendMessage) {
      const newBtn = el(
        "button",
        "btn btn-primary",
        state.creatingConversation ? "正在开启新对话…" : "✨ 开启新对话并继续 PR",
      );
      newBtn.disabled = state.creatingConversation;
      newBtn.addEventListener("click", () => void startNewConversationForPr(detail, selectedProjectId));
      actions.appendChild(newBtn);
    } else {
      const copyCtxBtn = el(
        "button",
        "btn btn-primary",
        state.creatingConversation ? "正在生成上下文…" : "✨ 复制 PR 上下文去新对话",
      );
      copyCtxBtn.disabled = state.creatingConversation;
      copyCtxBtn.addEventListener("click", () => void copyPrPromptForNewConversation(detail));
      actions.appendChild(copyCtxBtn);
    }

    if (state.canSendMessage) {
      const sendBtn = el("button", "btn btn-secondary", "在当前对话继续");
      sendBtn.addEventListener("click", () => void continueInCurrentConversation(detail));
      actions.appendChild(sendBtn);
    }
  }

  const bindBtn = el("button", "btn btn-secondary", detail.conversation ? "切换绑定" : "手动绑定对话");
  bindBtn.addEventListener("click", () => void openBindModal());
  actions.appendChild(bindBtn);

  top.appendChild(actions);
  card.appendChild(top);

  if (detail.conversation) {
    const sub = el("div", "conv-card-sub");
    if (detail.conversation.lastModifiedTime) {
      sub.appendChild(
        el("span", undefined, `最近活跃：${formatRelativeTime(detail.conversation.lastModifiedTime)}`),
      );
    }
    sub.appendChild(el("code", "mono-id", detail.conversation.conversationId));
    card.appendChild(sub);

    if (detail.conversation.recentPrompts && detail.conversation.recentPrompts.length > 0) {
      const promptsBox = el("div", "conv-prompts");
      promptsBox.appendChild(el("div", "conv-prompts-label", "该对话最近提问："));
      for (const p of detail.conversation.recentPrompts) {
        promptsBox.appendChild(el("div", "conv-prompt-item", `“${p}”`));
      }
      card.appendChild(promptsBox);
    }

    if (detail.candidates && detail.candidates.length > 1) {
      const candRow = el("div", "conv-candidates");
      candRow.appendChild(el("span", "cand-label", "其他可能相关对话："));
      for (const cand of detail.candidates) {
        if (cand.conversationId === detail.conversation.conversationId) continue;
        const candBtn = el("button", "cand-chip", cand.title);
        candBtn.title = `点击切换并绑定到此对话（${sourceLabel(cand.source)}）`;
        candBtn.addEventListener("click", () => {
          void bindSelectedConversation(cand.conversationId, cand.title);
        });
        candRow.appendChild(candBtn);
      }
      card.appendChild(candRow);
    }
  } else {
    const hintText =
      state.canCreateConversation || detail.canCreateConversation || state.canSendMessage
        ? "未在本地对话日志中匹配到该 PR（可能是早期在 Codex 或 GitHub 网页创建的）。可直接点击「✨ 开启新对话并继续 PR」，或点击「手动绑定对话」关联已有对话。"
        : "未在本地对话日志中匹配到该 PR。点击「✨ 复制 PR 上下文去新对话」后按 ⌘N 粘贴发送即可在新对话自动反绑此 PR（若从对话右侧栏打开面板支持一键直建），也可「手动绑定对话」。";
    card.appendChild(el("div", "conv-card-sub", hintText));
  }

  return card;
}

function renderSummaryTab(detail: PrDetail): HTMLElement {
  const wrap = el("div", "detail-body-wrap");

  const mdSection = el("section", "markdown-section");
  if (detail.body && detail.body.trim()) {
    const mdContainer = el("div", "markdown-body");
    const parsedHtml = marked.parse(detail.body, { async: false }) as string;
    mdContainer.appendChild(sanitizeMarkdownHtml(parsedHtml));
    mdContainer.addEventListener("click", (e) => {
      const anchor = (e.target as HTMLElement | null)?.closest("a");
      if (anchor) {
        const href = anchor.getAttribute("href");
        if (href && /^https?:\/\//i.test(href)) {
          e.preventDefault();
          void openExternalUrl(href);
        }
      }
    });
    mdSection.appendChild(mdContainer);
  } else {
    mdSection.appendChild(el("div", "empty-hint", "该 PR 暂未填写概述正文。"));
  }
  wrap.appendChild(mdSection);

  const sideGrid = el("div", "meta-grid");

  const reviewCard = el("div", "meta-card");
  reviewCard.appendChild(el("div", "meta-card-title", "审查与合并状态"));
  const mergeRow = el("div", "meta-row");
  mergeRow.appendChild(el("span", "meta-key", "可合并性"));
  mergeRow.appendChild(el("span", "meta-val", detail.mergeable || "未知"));
  reviewCard.appendChild(mergeRow);

  const decRow = el("div", "meta-row");
  decRow.appendChild(el("span", "meta-key", "审查结论"));
  decRow.appendChild(el("span", "meta-val", detail.reviewDecision || "待审查"));
  reviewCard.appendChild(decRow);

  if (detail.reviewRequests.length > 0) {
    const reqRow = el("div", "meta-row");
    reqRow.appendChild(el("span", "meta-key", "待审人员"));
    reqRow.appendChild(el("span", "meta-val", detail.reviewRequests.join(", ")));
    reviewCard.appendChild(reqRow);
  }
  if (detail.reviews.length > 0) {
    const revList = el("div", "check-list");
    for (const rv of detail.reviews.slice(-5)) {
      const rItem = el("div", "check-item");
      rItem.appendChild(el("span", "check-name", `@${rv.author || "reviewer"}`));
      rItem.appendChild(el("span", "check-state", rv.state));
      revList.appendChild(rItem);
    }
    reviewCard.appendChild(revList);
  }
  sideGrid.appendChild(reviewCard);

  const checksCard = el("div", "meta-card");
  checksCard.appendChild(el("div", "meta-card-title", `检查项 (${detail.checks.length})`));
  if (detail.checks.length === 0) {
    checksCard.appendChild(el("div", "meta-muted", "无关联 CI 检查记录"));
  } else {
    const list = el("div", "check-list");
    for (const chk of detail.checks.slice(0, 12)) {
      const row = el("div", "check-item");
      const verdict = (chk.conclusion || chk.status || "PENDING").toUpperCase();
      const cls =
        verdict === "SUCCESS" || verdict === "NEUTRAL" || verdict === "SKIPPED"
          ? "chk-ok"
          : verdict === "FAILURE" || verdict === "ERROR" || verdict === "TIMED_OUT"
            ? "chk-fail"
            : "chk-pending";
      row.appendChild(el("span", `chk-dot ${cls}`));
      row.appendChild(el("span", "check-name", chk.name));
      row.appendChild(el("span", "check-state", verdict));
      list.appendChild(row);
    }
    checksCard.appendChild(list);
  }
  sideGrid.appendChild(checksCard);

  wrap.appendChild(sideGrid);

  if (detail.comments.length > 0) {
    const commentSec = el("section", "comments-section");
    commentSec.appendChild(el("div", "meta-card-title", `最近评论 (${detail.comments.length})`));
    for (const c of detail.comments) {
      const item = el("div", "comment-card");
      const head = el("div", "comment-head");
      head.appendChild(el("strong", undefined, `@${c.author || "user"}`));
      head.appendChild(el("span", "meta-muted", formatRelativeTime(c.createdAt)));
      item.appendChild(head);
      item.appendChild(el("div", "comment-body", c.body));
      commentSec.appendChild(item);
    }
    wrap.appendChild(commentSec);
  }

  return wrap;
}

function renderChangesTab(detail: PrDetail): HTMLElement {
  const wrap = el("div", "changes-wrap");
  if (!detail.files || detail.files.length === 0) {
    wrap.appendChild(el("div", "empty-hint", "未检测到变更文件详情。"));
    return wrap;
  }

  for (const file of detail.files) {
    const row = el("div", "file-row");
    const left = el("div", "file-left");
    const cType = (file.changeType || "MODIFIED").toUpperCase();
    const shortType = cType === "ADDED" ? "A" : cType === "DELETED" ? "D" : cType === "RENAMED" ? "R" : "M";
    left.appendChild(el("span", `file-badge file-${shortType.toLowerCase()}`, shortType));
    left.appendChild(el("code", "file-path", file.path));
    row.appendChild(left);

    const stats = el("div", "file-stats");
    if (file.additions > 0) stats.appendChild(el("span", "stat-add", `+${file.additions}`));
    if (file.deletions > 0) stats.appendChild(el("span", "stat-del", `-${file.deletions}`));
    row.appendChild(stats);
    wrap.appendChild(row);
  }
  return wrap;
}

function renderDetailPane() {
  mountShell();
  if (!refs) return;

  updateMobileViewClasses();
  const container = refs.detailContent;
  const existingScroller = container.querySelector(".detail-scroll") as HTMLElement | null;
  const sameContext =
    existingScroller !== null &&
    lastDetailKeyRendered === state.selectedKey &&
    lastDetailTabRendered === state.activeTab;
  const prevDetailScroll = sameContext ? existingScroller.scrollTop : 0;

  container.innerHTML = "";

  if (!state.selectedKey) {
    lastDetailKeyRendered = null;
    container.appendChild(el("div", "detail-empty", "在左侧选择一个你创建的 PR，即可查看概述并返回原对话继续。"));
    return;
  }

  if (state.loadingDetail && (!state.detail || state.detail.key !== state.selectedKey)) {
    lastDetailKeyRendered = state.selectedKey;
    container.appendChild(el("div", "detail-empty", `正在加载 ${state.selectedKey} 的概述与关联对话…`));
    return;
  }

  if (state.detailError) {
    lastDetailKeyRendered = state.selectedKey;
    const err = el("div", "error-box detail-err");
    err.appendChild(el("div", "error-title", `加载 ${state.selectedKey} 失败`));
    err.appendChild(el("div", "error-msg", state.detailError));
    const retryBtn = el("button", "btn btn-secondary", "重试加载");
    retryBtn.addEventListener("click", () => {
      const target = state.prs.find((p) => p.key === state.selectedKey);
      if (target) {
        requestPrDetail(target.repo, target.number, true);
      }
    });
    err.appendChild(retryBtn);
    container.appendChild(err);
    return;
  }

  const detail = state.detail;
  if (!detail) return;

  const toolbar = el("div", "detail-toolbar");
  const leftTools = el("div", "toolbar-left");
  const backMobileBtn = el("button", "btn btn-ghost mobile-only", "← 列表");
  backMobileBtn.addEventListener("click", () => {
    state.mobileShowingDetail = false;
    updateMobileViewClasses();
  });
  leftTools.appendChild(backMobileBtn);

  const tabGroup = el("div", "detail-tabs");
  const sumTab = el("button", `detail-tab ${state.activeTab === "summary" ? "active" : ""}`, "摘要");
  sumTab.addEventListener("click", () => {
    state.activeTab = "summary";
    renderDetailPane();
  });
  tabGroup.appendChild(sumTab);

  const chgLabel = `更改 +${detail.additions} -${detail.deletions} · ${detail.changedFiles}`;
  const chgTab = el("button", `detail-tab ${state.activeTab === "changes" ? "active" : ""}`, chgLabel);
  chgTab.addEventListener("click", () => {
    state.activeTab = "changes";
    renderDetailPane();
  });
  tabGroup.appendChild(chgTab);
  leftTools.appendChild(tabGroup);
  toolbar.appendChild(leftTools);

  const rightTools = el("div", "toolbar-right");
  const copyLinkBtn = el("button", "btn btn-ghost", "复制链接");
  copyLinkBtn.addEventListener("click", () => void copyText(detail.url, `已复制 PR 链接：${detail.url}`));
  rightTools.appendChild(copyLinkBtn);

  const ghBtn = el("button", "btn btn-secondary", "GitHub ↗");
  ghBtn.addEventListener("click", () => void openExternalUrl(detail.url));
  rightTools.appendChild(ghBtn);
  toolbar.appendChild(rightTools);
  container.appendChild(toolbar);

  const scroller = el("div", "detail-scroll");

  const hero = el("div", "pr-hero");
  const metaTop = el("div", "hero-meta-top");
  const st = statusMeta(detail);
  metaTop.appendChild(el("span", `status-badge ${st.cls}`, st.label));
  metaTop.appendChild(el("span", "hero-repo-num", `${detail.repo} #${detail.number}`));
  for (const lbl of detail.labels) {
    metaTop.appendChild(el("span", "label-pill", lbl.name));
  }
  hero.appendChild(metaTop);

  hero.appendChild(el("h1", "hero-title", detail.title));

  const branchRow = el("div", "hero-branch-row");
  branchRow.appendChild(el("span", "hero-author", `@${detail.author || "me"}`));
  branchRow.appendChild(el("span", "meta-muted", `创建于 ${formatRelativeTime(detail.createdAt)} · 更新于 ${formatRelativeTime(detail.updatedAt)}`));
  branchRow.appendChild(el("code", "branch-chip", `${detail.headRefName} → ${detail.baseRefName}`));
  hero.appendChild(branchRow);

  scroller.appendChild(hero);
  scroller.appendChild(renderConversationCard(detail));
  scroller.appendChild(state.activeTab === "summary" ? renderSummaryTab(detail) : renderChangesTab(detail));

  container.appendChild(scroller);
  if (sameContext) {
    scroller.scrollTop = prevDetailScroll;
  }
  lastDetailKeyRendered = state.selectedKey;
  lastDetailTabRendered = state.activeTab;
}

function applyContext(ctx: ReturnType<App["getHostContext"]> | undefined) {
  if (!ctx) return;
  if (ctx.theme) {
    const currentTheme = document.documentElement.getAttribute("data-theme");
    if (currentTheme !== ctx.theme) {
      applyDocumentTheme(ctx.theme);
    }
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

async function boot() {
  let receivedInitialResult = false;
  let receivedToolInput = false;

  app.ontoolinput = () => {
    receivedToolInput = true;
    state.loadingList = true;
    if (refs) renderSidebarList(true);
  };

  app.ontoolresult = (result) => {
    receivedInitialResult = true;
    const sc = (result?.structuredContent || {}) as {
      prs?: PrSummary[];
      repos?: string[];
      projects?: ProjectOption[];
      canCreateConversation?: boolean;
      state?: FilterState;
      error?: string;
    };
    if (sc.state) state.filterState = sc.state;
    if (result?.isError || sc.error) {
      state.listError = sc.error || "读取 PR 列表失败";
      state.loadingList = false;
      renderSidebarList(true);
      renderDetailPane();
      return;
    }
    if (Array.isArray(sc.prs)) {
      applyListPayload(
        sc.prs,
        sc.repos || [],
        sc.projects || [],
        Boolean(sc.canCreateConversation),
      );
    }
  };

  app.onhostcontextchanged = (ctx) => {
    applyContext(ctx);
  };

  await app.connect();
  applyContext(app.getHostContext());

  const caps = app.getHostCapabilities();
  state.canOpenLinks = Boolean(caps?.openLinks);
  state.canSendMessage = Boolean(caps?.message);

  mountShell();
  renderSidebarList(false);
  renderDetailPane();

  if (!receivedInitialResult && !receivedToolInput) {
    await loadPrList(false);
  }
}

void boot().catch((err) => {
  mountShell();
  state.loadingList = false;
  state.listError = `初始化连接失败：${err instanceof Error ? err.message : String(err)}`;
  renderSidebarList(false);
  renderDetailPane();
});
