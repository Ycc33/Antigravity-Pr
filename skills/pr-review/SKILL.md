---
name: pr-review
description: 查看由当前用户创建的 GitHub PR 列表与概述，关联 Antigravity 对话并通过点击链接或 ⌘K 快速返回原对话继续开发。当用户要求查看自己创建的 PR、查看 PR 概述或跳转到创建 PR 的对话时使用。
---

# 我的 PR（`agy-pr-review`）

## 使用场景

1. **在对话中打开 PR 交互面板或列清单**
   - 调用 `agy-pr-review_pr` 服务器的 `open_pr_review` 工具（可传 `state: "open" | "merged" | "closed" | "all"`、`repo`、`refresh`）。
   - 若用户只需要快速列表和直达链接，也可调用 `list_my_prs`，并在回复中保留它返回的 `[返回原对话：<标题>](conversation://<id>)` 可点击链接，让用户在聊天里一键切回原对话。

2. **将当前对话与 PR 手动绑定**
   - 当用户通过 `gh pr create` 创建了新 PR，或要求将某条 PR 绑定到某个对话时，调用 `bind_pr_conversation`：
     - `prKey`: `owner/repo#number` 或完整 GitHub PR 链接；
     - `conversationId`: 目标 Antigravity 对话 UUID（当前对话为 `$ANTIGRAVITY_CONVERSATION_ID`）。

3. **常驻全页入口**
   - 用户可在 Antigravity 左侧栏 **Plugins > 我的 PR** 打开全页界面，或在右侧辅助栏 `+` 菜单打开 **我的 PR**。
