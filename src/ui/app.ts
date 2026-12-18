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

interface GithubAccount {
  host: string;
  login: string;
  active: boolean;
  state: string;
  tokenSource: string;
  gitProtocol: string;
  scopes: string;
}

interface PendingWebLogin {
  status: "waiting" | "success" | "failed" | string;
  code?: string;
  url?: string;
  host: string;
  error?: string;
}

type FilterState = "open" | "merged" | "closed" | "all";
type DetailTab = "summary" | "changes";
type AccountLoginTab = "web" | "token";
type PrActionMode = "close" | "reopen";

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
  activeAccount: GithubAccount | null;
  accounts: GithubAccount[];
  envTokenOverride: boolean;
  pendingLogin: PendingWebLogin | null;
  accountModalOpen: boolean;
  accountLoading: boolean;
  accountBusy: boolean;
  accountModalMessage: { kind: "info" | "error"; text: string } | null;
  accountLoginTab: AccountLoginTab;
  loginHostname: string;
  loginProtocol: "ssh" | "https";
  tokenInput: string;
  confirmLogoutKey: string | null;
  prActionModalMode: PrActionMode | null;
  prActionComment: string;
  prActionBusy: boolean;
  prActionError: string | null;
}

interface DomRefs {
  sidebar: HTMLElement;
  countPill: HTMLElement;
  accountBtn: HTMLButtonElement;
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
  activeAccount: null,
  accounts: [],
  envTokenOverride: false,
  pendingLogin: null,
  accountModalOpen: false,
  accountLoading: false,
  accountBusy: false,
  accountModalMessage: null,
  accountLoginTab: "web",
  loginHostname: "github.com",
  loginProtocol: "ssh",
  tokenInput: "",
  confirmLogoutKey: null,
  prActionModalMode: null,
  prActionComment: "",
  prActionBusy: false,
  prActionError: null,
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

const app = new App({ name: "代码审核", version: "1.0.0" }, {}, { autoResize: false });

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
  titleWrap.appendChild(el("span", "sidebar-title", "代码审核"));
  const countPill = el("span", "count-pill", "0");
  titleWrap.appendChild(countPill);
  header.appendChild(titleWrap);

  const headerActions = el("div", "sidebar-header-actions");

  const accountBtn = el("button", "account-btn");
  accountBtn.title = "查看、切换或登录 GitHub 账号";
  accountBtn.addEventListener("click", () => void openAccountModal());
  headerActions.appendChild(accountBtn);

  const refreshBtn = el("button", "icon-btn", "↻");
  refreshBtn.title = "从 GitHub 刷新";
  refreshBtn.addEventListener("click", () => {
    detailCache.clear();
    void loadPrList(true);
  });
  headerActions.appendChild(refreshBtn);
  header.appendChild(headerActions);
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
    accountBtn,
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
  syncAccountButton();
}

function syncAccountButton() {
  if (!refs) return;
  const btn = refs.accountBtn;
  btn.innerHTML = "";
  btn.appendChild(el("span", "account-dot"));
  if (state.activeAccount?.login) {
    btn.classList.remove("unauthenticated");
    btn.appendChild(el("span", undefined, `@${state.activeAccount.login} ▾`));
  } else {
    btn.classList.add("unauthenticated");
    btn.appendChild(el("span", undefined, "登录 GitHub"));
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
    const manageAcct = el("button", "btn btn-primary", "管理 / 登录 GitHub 账号");
    manageAcct.addEventListener("click", () => void openAccountModal());
    errBox.appendChild(manageAcct);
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
      activeAccount?: GithubAccount | null;
      error?: string;
    };
    if (sc.activeAccount !== undefined) {
      state.activeAccount = sc.activeAccount || null;
      syncAccountButton();
    }
    if (res.isError || sc.error) {
      state.listError = sc.error || "拉取 PR 列表失败";
      state.prs = [];
    } else {
      applyListPayload(
        sc.prs || [],
        sc.repos || [],
        sc.projects || [],
        Boolean(sc.canCreateConversation),
        sc.activeAccount,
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
  activeAccount?: GithubAccount | null,
) {
  state.prs = prs;
  state.repos = repos;
  if (projects.length > 0) {
    state.projects = projects;
  }
  state.canCreateConversation = canCreateConversation;
  if (activeAccount !== undefined) {
    state.activeAccount = activeAccount || null;
  }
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
  state.accountModalOpen = false;
  state.prActionModalMode = null;
  state.bindModalOpen = true;
  state.bindQuery = "";
  mountBindModal();
  await fetchConversationsForModal("");
}

async function openAccountModal() {
  state.bindModalOpen = false;
  state.prActionModalMode = null;
  state.accountModalOpen = true;
  state.accountModalMessage = null;
  state.confirmLogoutKey = null;
  renderAccountModal();
  await refreshGithubAuthStatus(false);
}

function closeAccountModal() {
  state.accountModalOpen = false;
  state.confirmLogoutKey = null;
  if (refs) {
    refs.modalRoot.innerHTML = "";
    refs.modalList = null;
  }
}

function applyAuthStatusPayload(sc: {
  accounts?: GithubAccount[];
  activeAccount?: GithubAccount | null;
  envTokenOverride?: boolean;
  pendingLogin?: PendingWebLogin | null;
}) {
  state.accounts = sc.accounts || [];
  state.activeAccount = sc.activeAccount || null;
  state.envTokenOverride = Boolean(sc.envTokenOverride);
  state.pendingLogin = sc.pendingLogin || null;
  syncAccountButton();
}

async function refreshGithubAuthStatus(reloadPrsIfChanged = false) {
  const prevLogin = state.activeAccount?.login || "";
  state.accountLoading = true;
  renderAccountModal();

  try {
    const res = await app.callServerTool({
      name: "get_github_auth_status",
      arguments: {},
    });
    const sc = (res.structuredContent || {}) as {
      accounts?: GithubAccount[];
      activeAccount?: GithubAccount | null;
      envTokenOverride?: boolean;
      pendingLogin?: PendingWebLogin | null;
      error?: string;
    };
    if (res.isError || sc.error) {
      state.accountModalMessage = { kind: "error", text: sc.error || "查询账号状态失败" };
    } else {
      applyAuthStatusPayload(sc);
      const nextLogin = state.activeAccount?.login || "";
      if (sc.pendingLogin?.status === "success") {
        state.accountModalMessage = {
          kind: "info",
          text: nextLogin ? `授权成功，当前账号：@${nextLogin}` : "授权成功",
        };
      } else if (sc.pendingLogin?.status === "failed") {
        state.accountModalMessage = {
          kind: "error",
          text: sc.pendingLogin.error || "网页授权未完成或失败",
        };
      }
      if (reloadPrsIfChanged && (nextLogin !== prevLogin || sc.pendingLogin?.status === "success")) {
        detailCache.clear();
        void loadPrList(true);
      }
    }
  } catch (err) {
    state.accountModalMessage = {
      kind: "error",
      text: `查询账号状态失败：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    state.accountLoading = false;
    renderAccountModal();
  }
}

async function handleSwitchAccount(host: string, user: string) {
  if (state.accountBusy) return;
  state.accountBusy = true;
  state.accountModalMessage = null;
  renderAccountModal();

  try {
    const res = await app.callServerTool({
      name: "switch_github_account",
      arguments: { host, user },
    });
    const sc = (res.structuredContent || {}) as {
      accounts?: GithubAccount[];
      activeAccount?: GithubAccount | null;
      envTokenOverride?: boolean;
      pendingLogin?: PendingWebLogin | null;
      error?: string;
    };
    if (res.isError || sc.error) {
      state.accountModalMessage = { kind: "error", text: sc.error || "切换账号失败" };
    } else {
      applyAuthStatusPayload(sc);
      closeAccountModal();
      detailCache.clear();
      showBanner("success", `已切换 GitHub 账号至 @${user}`);
      await loadPrList(true);
      return;
    }
  } catch (err) {
    state.accountModalMessage = {
      kind: "error",
      text: `切换失败：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    state.accountBusy = false;
    if (state.accountModalOpen) renderAccountModal();
  }
}

async function handleLogoutAccount(host: string, user: string) {
  if (state.accountBusy) return;
  state.accountBusy = true;
  state.accountModalMessage = null;
  renderAccountModal();

  try {
    const res = await app.callServerTool({
      name: "logout_github_account",
      arguments: { host, user },
    });
    const sc = (res.structuredContent || {}) as {
      accounts?: GithubAccount[];
      activeAccount?: GithubAccount | null;
      envTokenOverride?: boolean;
      pendingLogin?: PendingWebLogin | null;
      error?: string;
    };
    if (res.isError || sc.error) {
      state.accountModalMessage = { kind: "error", text: sc.error || "退出账号失败" };
    } else {
      state.confirmLogoutKey = null;
      applyAuthStatusPayload(sc);
      state.accountModalMessage = { kind: "info", text: `已退出 @${user}` };
      detailCache.clear();
      void loadPrList(true);
    }
  } catch (err) {
    state.accountModalMessage = {
      kind: "error",
      text: `退出失败：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    state.accountBusy = false;
    renderAccountModal();
  }
}

async function handleStartWebLogin() {
  if (state.accountBusy) return;
  state.accountBusy = true;
  state.accountModalMessage = null;
  renderAccountModal();

  try {
    const res = await app.callServerTool({
      name: "start_github_web_login",
      arguments: {
        hostname: state.loginHostname || "github.com",
        gitProtocol: state.loginProtocol,
      },
    });
    const sc = (res.structuredContent || {}) as {
      started?: boolean;
      code?: string;
      url?: string;
      host?: string;
      error?: string;
    };
    if (res.isError || !sc.started || !sc.code) {
      state.accountModalMessage = { kind: "error", text: sc.error || "启动网页登录失败" };
    } else {
      state.pendingLogin = {
        status: "waiting",
        code: sc.code,
        url: sc.url || `https://${state.loginHostname}/login/device`,
        host: sc.host || state.loginHostname,
      };
      state.accountModalMessage = {
        kind: "info",
        text: `授权码 ${sc.code} 已自动复制到剪贴板，请点击下方按钮打开 GitHub 完成授权`,
      };
    }
  } catch (err) {
    state.accountModalMessage = {
      kind: "error",
      text: `启动网页登录失败：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    state.accountBusy = false;
    renderAccountModal();
  }
}

async function handleCancelWebLogin() {
  try {
    await app.callServerTool({ name: "cancel_github_web_login", arguments: {} });
  } catch {
    // Ignore cancel error
  }
  state.pendingLogin = null;
  state.accountModalMessage = null;
  renderAccountModal();
}

async function handleTokenLogin() {
  if (state.accountBusy) return;
  const token = state.tokenInput.trim();
  if (!token) {
    state.accountModalMessage = { kind: "error", text: "请输入 Personal Access Token" };
    renderAccountModal();
    return;
  }

  state.accountBusy = true;
  state.accountModalMessage = null;
  renderAccountModal();

  try {
    const res = await app.callServerTool({
      name: "login_github_with_token",
      arguments: {
        token,
        hostname: state.loginHostname || "github.com",
        gitProtocol: state.loginProtocol,
      },
    });
    const sc = (res.structuredContent || {}) as {
      accounts?: GithubAccount[];
      activeAccount?: GithubAccount | null;
      envTokenOverride?: boolean;
      pendingLogin?: PendingWebLogin | null;
      error?: string;
    };
    if (res.isError || sc.error) {
      state.accountModalMessage = { kind: "error", text: sc.error || "Token 登录失败" };
    } else {
      state.tokenInput = "";
      applyAuthStatusPayload(sc);
      closeAccountModal();
      detailCache.clear();
      showBanner(
        "success",
        state.activeAccount?.login ? `已登录 GitHub 账号 @${state.activeAccount.login}` : "GitHub 登录成功",
      );
      await loadPrList(true);
      return;
    }
  } catch (err) {
    state.accountModalMessage = {
      kind: "error",
      text: `Token 登录失败：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    state.accountBusy = false;
    if (state.accountModalOpen) renderAccountModal();
  }
}

function renderAccountModal() {
  if (!refs) return;
  refs.modalRoot.innerHTML = "";
  refs.modalList = null;
  if (!state.accountModalOpen) return;

  const backdrop = el("div", "modal-backdrop");
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) {
      closeAccountModal();
    }
  });

  const modal = el("div", "modal");
  const head = el("div", "modal-head");
  head.appendChild(el("strong", undefined, "GitHub 账号管理"));
  const headRight = el("div", "toolbar-right");
  const refreshAcctBtn = el("button", "icon-btn", "↻");
  refreshAcctBtn.title = "刷新账号状态";
  refreshAcctBtn.disabled = state.accountLoading || state.accountBusy;
  refreshAcctBtn.addEventListener("click", () => void refreshGithubAuthStatus(true));
  headRight.appendChild(refreshAcctBtn);

  const closeBtn = el("button", "icon-btn", "✕");
  closeBtn.addEventListener("click", closeAccountModal);
  headRight.appendChild(closeBtn);
  head.appendChild(headRight);
  modal.appendChild(head);

  const body = el("div", "account-modal-body");

  if (state.envTokenOverride) {
    const warn = el(
      "div",
      "modal-inline-msg info",
      "检测到环境变量 GH_TOKEN / GITHUB_TOKEN 已设置，其优先级高于本地切换的 gh 账号。",
    );
    body.appendChild(warn);
  }

  if (state.accountModalMessage) {
    body.appendChild(
      el("div", `modal-inline-msg ${state.accountModalMessage.kind}`, state.accountModalMessage.text),
    );
  }

  // Section A: Existing authenticated accounts
  const listSection = el("div");
  listSection.appendChild(el("div", "account-section-title", "已登录的 GitHub 账号"));
  const listWrap = el("div", "account-list");

  if (state.accountLoading && state.accounts.length === 0) {
    listWrap.appendChild(el("div", "empty-hint", "正在检查本机 gh 登录状态…"));
  } else if (state.accounts.length === 0) {
    listWrap.appendChild(el("div", "empty-hint", "暂未登录任何 GitHub 账号，请在下方登录。"));
  } else {
    for (const acct of state.accounts) {
      const row = el("div", `account-row ${acct.active ? "active" : ""}`);
      const info = el("div", "account-info");
      const nameLine = el("div", "account-name-line");
      nameLine.appendChild(el("span", "account-login", `@${acct.login || "unknown"}`));
      nameLine.appendChild(el("span", "account-host-pill", acct.host));
      if (acct.active) {
        nameLine.appendChild(el("span", "account-active-tag", "当前使用"));
      }
      info.appendChild(nameLine);

      const metaParts = [
        acct.state === "success" ? "状态正常" : `状态: ${acct.state}`,
        acct.gitProtocol ? `协议: ${acct.gitProtocol}` : "",
        acct.tokenSource ? `来源: ${acct.tokenSource}` : "",
        acct.scopes ? `权限: ${acct.scopes}` : "",
      ].filter(Boolean);
      const metaEl = el("div", "account-meta", metaParts.join(" · "));
      metaEl.title = metaParts.join(" · ");
      info.appendChild(metaEl);
      row.appendChild(info);

      const rowActions = el("div", "account-row-actions");
      if (!acct.active && acct.login) {
        const switchBtn = el("button", "btn btn-primary", "切换");
        switchBtn.disabled = state.accountBusy;
        switchBtn.addEventListener("click", () => void handleSwitchAccount(acct.host, acct.login));
        rowActions.appendChild(switchBtn);
      }

      if (acct.login) {
        const acctKey = `${acct.host}:${acct.login}`;
        if (state.confirmLogoutKey === acctKey) {
          const confirmBtn = el("button", "btn btn-danger", "确认退出");
          confirmBtn.disabled = state.accountBusy;
          confirmBtn.addEventListener("click", () => void handleLogoutAccount(acct.host, acct.login));
          rowActions.appendChild(confirmBtn);

          const cancelOutBtn = el("button", "btn btn-ghost", "取消");
          cancelOutBtn.disabled = state.accountBusy;
          cancelOutBtn.addEventListener("click", () => {
            state.confirmLogoutKey = null;
            renderAccountModal();
          });
          rowActions.appendChild(cancelOutBtn);
        } else {
          const logoutBtn = el("button", "btn btn-ghost", "退出");
          logoutBtn.disabled = state.accountBusy;
          logoutBtn.addEventListener("click", () => {
            state.confirmLogoutKey = acctKey;
            renderAccountModal();
          });
          rowActions.appendChild(logoutBtn);
        }
      }

      row.appendChild(rowActions);
      listWrap.appendChild(row);
    }
  }
  listSection.appendChild(listWrap);
  body.appendChild(listSection);

  // Section B: Login new account
  const loginSection = el("div");
  loginSection.appendChild(el("div", "account-section-title", "登录新账号 / 添加多账号"));

  const tabBar = el("div", "login-tabs");
  const webTab = el("button", `detail-tab ${state.accountLoginTab === "web" ? "active" : ""}`, "浏览器授权登录");
  webTab.addEventListener("click", () => {
    state.accountLoginTab = "web";
    renderAccountModal();
  });
  const tokenTab = el("button", `detail-tab ${state.accountLoginTab === "token" ? "active" : ""}`, "Token 登录");
  tokenTab.addEventListener("click", () => {
    state.accountLoginTab = "token";
    renderAccountModal();
  });
  tabBar.appendChild(webTab);
  tabBar.appendChild(tokenTab);
  loginSection.appendChild(tabBar);

  const loginBox = el("div", "login-box");
  const formGrid = el("div", "form-grid");

  const hostWrap = el("div");
  hostWrap.appendChild(el("label", "field-label", "GitHub Host"));
  const hostInput = el("input", "search-input");
  hostInput.type = "text";
  hostInput.value = state.loginHostname;
  hostInput.placeholder = "github.com";
  hostInput.addEventListener("input", () => {
    state.loginHostname = hostInput.value;
  });
  hostWrap.appendChild(hostInput);
  formGrid.appendChild(hostWrap);

  const protoWrap = el("div");
  protoWrap.appendChild(el("label", "field-label", "Git 协议"));
  const protoSelect = el("select", "repo-select");
  for (const p of ["ssh", "https"] as const) {
    const opt = el("option", undefined, p.toUpperCase());
    opt.value = p;
    if (state.loginProtocol === p) opt.selected = true;
    protoSelect.appendChild(opt);
  }
  protoSelect.addEventListener("change", () => {
    state.loginProtocol = protoSelect.value as "ssh" | "https";
  });
  protoWrap.appendChild(protoSelect);
  formGrid.appendChild(protoWrap);
  loginBox.appendChild(formGrid);

  if (state.accountLoginTab === "web") {
    if (state.pendingLogin?.status === "waiting" && state.pendingLogin.code) {
      const codeBox = el("div", "device-code-box");
      codeBox.appendChild(el("div", "meta-key", "一次性设备授权码（请在打开的网页中输入）："));
      codeBox.appendChild(el("div", "device-code-val", state.pendingLogin.code));

      const btnRow = el("div", "conv-card-actions");
      const openPageBtn = el("button", "btn btn-primary", "打开 GitHub 授权页 ↗");
      openPageBtn.addEventListener("click", () => {
        if (state.pendingLogin?.url) void openExternalUrl(state.pendingLogin.url);
      });
      btnRow.appendChild(openPageBtn);

      const copyCodeBtn = el("button", "btn btn-secondary", "复制授权码");
      copyCodeBtn.addEventListener("click", () => {
        if (state.pendingLogin?.code) {
          void copyText(state.pendingLogin.code, `已复制授权码：${state.pendingLogin.code}`);
        }
      });
      btnRow.appendChild(copyCodeBtn);

      const doneBtn = el("button", "btn btn-secondary", "✓ 我已完成授权，刷新账号");
      doneBtn.disabled = state.accountLoading;
      doneBtn.addEventListener("click", () => void refreshGithubAuthStatus(true));
      btnRow.appendChild(doneBtn);

      const cancelBtn = el("button", "btn btn-ghost", "取消登录");
      cancelBtn.addEventListener("click", () => void handleCancelWebLogin());
      btnRow.appendChild(cancelBtn);

      codeBox.appendChild(btnRow);
      loginBox.appendChild(codeBox);
    } else {
      const startBtn = el(
        "button",
        "btn btn-primary",
        state.accountBusy ? "正在获取授权码…" : "获取授权码并登录",
      );
      startBtn.disabled = state.accountBusy;
      startBtn.addEventListener("click", () => void handleStartWebLogin());
      loginBox.appendChild(startBtn);
    }
  } else {
    const tokenWrap = el("div");
    tokenWrap.appendChild(el("label", "field-label", "Personal Access Token（需包含 repo、read:org、gist 权限）"));
    const tokenInput = el("input", "search-input");
    tokenInput.type = "password";
    tokenInput.value = state.tokenInput;
    tokenInput.placeholder = "ghp_... 或 github_pat_...";
    tokenInput.addEventListener("input", () => {
      state.tokenInput = tokenInput.value;
    });
    tokenWrap.appendChild(tokenInput);
    loginBox.appendChild(tokenWrap);

    const submitTokenBtn = el(
      "button",
      "btn btn-primary",
      state.accountBusy ? "正在验证并登录…" : "使用 Token 登录",
    );
    submitTokenBtn.disabled = state.accountBusy;
    submitTokenBtn.addEventListener("click", () => void handleTokenLogin());
    loginBox.appendChild(submitTokenBtn);
  }

  loginSection.appendChild(loginBox);
  body.appendChild(loginSection);

  modal.appendChild(body);
  backdrop.appendChild(modal);
  refs.modalRoot.appendChild(backdrop);
}

function closeBindModal() {
  state.bindModalOpen = false;
  if (refs) {
    refs.modalRoot.innerHTML = "";
    refs.modalList = null;
  }
}

function openPrActionModal(mode: PrActionMode) {
  if (!state.detail) return;
  state.bindModalOpen = false;
  state.accountModalOpen = false;
  state.confirmLogoutKey = null;
  state.prActionModalMode = mode;
  state.prActionComment = "";
  state.prActionBusy = false;
  state.prActionError = null;
  renderPrActionModal();
}

function closePrActionModal() {
  if (state.prActionBusy) return;
  state.prActionModalMode = null;
  state.prActionError = null;
  if (refs) {
    refs.modalRoot.innerHTML = "";
    refs.modalList = null;
  }
}

function renderPrActionModal() {
  if (!refs) return;
  refs.modalRoot.innerHTML = "";
  refs.modalList = null;
  const mode = state.prActionModalMode;
  const detail = state.detail;
  if (!mode || !detail) return;

  const isClose = mode === "close";
  const backdrop = el("div", "modal-backdrop");
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closePrActionModal();
  });

  const modal = el("div", "modal");
  const head = el("div", "modal-head");
  head.appendChild(
    el("strong", "", isClose ? "关闭 Pull Request" : "重新打开 Pull Request"),
  );
  const closeBtn = el("button", "icon-btn", "✕");
  closeBtn.disabled = state.prActionBusy;
  closeBtn.addEventListener("click", closePrActionModal);
  head.appendChild(closeBtn);
  modal.appendChild(head);

  const body = el("div", "account-modal-body");

  const summary = el("div", "pr-action-summary");
  summary.appendChild(el("div", "pr-action-key", `${detail.repo} #${detail.number}`));
  summary.appendChild(el("div", "pr-action-title", detail.title));
  body.appendChild(summary);

  if (state.prActionError) {
    body.appendChild(el("div", "modal-inline-msg error", state.prActionError));
  }

  const commentWrap = el("div");
  commentWrap.appendChild(
    el(
      "label",
      "field-label",
      isClose ? "关闭说明（可选，将作为评论发布到 PR）" : "重开说明（可选，将作为评论发布到 PR）",
    ),
  );
  const textarea = document.createElement("textarea");
  textarea.className = "modal-textarea";
  textarea.placeholder = isClose ? "例如：已合并到其他分支，或暂不推进…" : "例如：继续完善并恢复审查…";
  textarea.value = state.prActionComment;
  textarea.disabled = state.prActionBusy;
  textarea.addEventListener("input", () => {
    state.prActionComment = textarea.value;
  });
  commentWrap.appendChild(textarea);
  body.appendChild(commentWrap);

  modal.appendChild(body);

  const footer = el("div", "modal-footer");
  const cancelBtn = el("button", "btn btn-secondary", "取消");
  cancelBtn.disabled = state.prActionBusy;
  cancelBtn.addEventListener("click", closePrActionModal);
  footer.appendChild(cancelBtn);

  const confirmBtn = el(
    "button",
    `btn ${isClose ? "btn-danger" : "btn-primary"}`,
    state.prActionBusy
      ? isClose
        ? "正在关闭…"
        : "正在打开…"
      : isClose
        ? "确认关闭 PR"
        : "确认重新打开",
  );
  confirmBtn.disabled = state.prActionBusy;
  confirmBtn.addEventListener("click", () => void submitPrAction());
  footer.appendChild(confirmBtn);
  modal.appendChild(footer);

  backdrop.appendChild(modal);
  refs.modalRoot.appendChild(backdrop);
}

async function submitPrAction() {
  const mode = state.prActionModalMode;
  const target = state.detail;
  if (!mode || !target || state.prActionBusy) return;

  state.prActionBusy = true;
  state.prActionError = null;
  renderPrActionModal();

  try {
    const res = await app.callServerTool({
      name: mode === "close" ? "close_pr" : "reopen_pr",
      arguments: {
        repo: target.repo,
        number: target.number,
        comment: state.prActionComment.trim() || undefined,
      },
    });
    const sc = res.structuredContent as {
      closed?: boolean;
      reopened?: boolean;
      detail?: PrDetail;
      error?: string;
    } | undefined;

    const ok = mode === "close" ? sc?.closed : sc?.reopened;
    if (res.isError || !ok || !sc?.detail) {
      state.prActionBusy = false;
      state.prActionError = sc?.error || `${mode === "close" ? "关闭" : "重新打开"} PR 失败`;
      renderPrActionModal();
      return;
    }

    const updated = sc.detail;
    detailCache.set(updated.key, updated);

    const shouldRemoveFromCurrentList =
      (mode === "close" && state.filterState === "open") ||
      (mode === "reopen" && state.filterState === "closed");

    if (shouldRemoveFromCurrentList) {
      state.prs = state.prs.filter((p) => p.key !== updated.key);
      state.repos = Array.from(new Set(state.prs.map((p) => p.repo))).sort();
      if (state.repoFilter && !state.repos.includes(state.repoFilter)) {
        state.repoFilter = "";
      }
      const nextFiltered = getFilteredPrs();
      if (nextFiltered.length > 0) {
        const nextPr = nextFiltered[0];
        state.selectedKey = nextPr.key;
        state.detail = null;
        requestPrDetail(nextPr.repo, nextPr.number, false);
      } else {
        state.selectedKey = null;
        state.detail = null;
        state.mobileShowingDetail = false;
      }
    } else {
      state.prs = state.prs.map((p) =>
        p.key === updated.key
          ? { ...p, state: updated.state, updatedAt: updated.updatedAt, title: updated.title }
          : p,
      );
      if (state.selectedKey === updated.key) {
        state.detail = updated;
      }
    }

    state.prActionBusy = false;
    state.prActionModalMode = null;
    state.prActionError = null;
    if (refs) {
      refs.modalRoot.innerHTML = "";
      refs.modalList = null;
    }
    syncSidebarHeaderControls();
    syncRepoOptions();
    renderSidebarList(true);
    renderDetailPane();
    showBanner(
      "success",
      mode === "close"
        ? `已关闭 ${updated.repo} #${updated.number}`
        : `已重新打开 ${updated.repo} #${updated.number}`,
    );
  } catch (err) {
    state.prActionBusy = false;
    state.prActionError = err instanceof Error ? err.message : String(err);
    renderPrActionModal();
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
  if (detail.state === "OPEN") {
    const closePrBtn = el("button", "btn btn-danger", "关闭 PR");
    closePrBtn.addEventListener("click", () => openPrActionModal("close"));
    rightTools.appendChild(closePrBtn);
  } else if (detail.state === "CLOSED") {
    const reopenPrBtn = el("button", "btn btn-secondary", "重新打开");
    reopenPrBtn.addEventListener("click", () => openPrActionModal("reopen"));
    rightTools.appendChild(reopenPrBtn);
  }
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
      activeAccount?: GithubAccount | null;
      state?: FilterState;
      error?: string;
    };
    if (sc.state) state.filterState = sc.state;
    if (sc.activeAccount !== undefined) {
      state.activeAccount = sc.activeAccount || null;
      if (refs) syncAccountButton();
    }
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
        sc.activeAccount,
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
