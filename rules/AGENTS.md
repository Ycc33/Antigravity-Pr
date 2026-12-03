1. 当你在对话中执行 `gh pr create` 成功创建 GitHub Pull Request 后，若 `agy-pr-review_pr` 的 `bind_pr_conversation` MCP 工具可用，主动调用一次该工具，将新建的 PR 链接与当前对话（`$ANTIGRAVITY_CONVERSATION_ID`）绑定，以便用户在「我的 PR」插件面板中一键返回当前对话继续处理后续评审意见。
2. 当用户在新对话中粘贴 PR 续作上下文、PR 链接或要求继续处理某个已有 PR（如 `owner/repo#number`）时，若 `agy-pr-review_pr` 的 `bind_pr_conversation` MCP 工具可用，也主动调用一次将其与当前对话（`$ANTIGRAVITY_CONVERSATION_ID`）绑定，实现从列表一键返回。
