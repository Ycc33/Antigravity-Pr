# Antigravity-Pr (`agy-pr-review`)

常驻 Antigravity 左侧栏（与右侧辅助栏）的个人 Pull Request 审查插件（基于 MCP Apps / SEP-1865），用于读取当前 GitHub 账号创建的 PR、阅读完整概述与变更文件，并一键返回对应的原始对话继续开发。

## 主要特性

- **左侧栏常驻全页视图**：通过 `com.google.antigravity/ui` 的 `global` 与 `aux_pane` 入口集成至 Antigravity，自动适配宿主深色/浅色主题。
- **个人 PR 一览、详情审查与状态管理**：基于本机已登录的 `gh` CLI 拉取当前账号创建的 PR，支持按 **已打开 / 已合并 / 已关闭 / 全部**、仓库及关键词检索，查看 Markdown 概述、分支流向、审查者、CI 检查项、评论与变更文件，并支持在详情页一键手动关闭 PR（可选附带关闭评论）或重新打开已关闭的 PR。
- **自动识别来源对话 + 一键返回继续**：
  - 自动只读检索本机 `~/.gemini/antigravity/conversation_summaries.db` 与对话日志中的 `gh pr create` / PR 链接记录，自动关联 PR 与来源对话并展示最近提问摘要。
  - 点击 **「↗ 返回原对话继续」** 自动复制原对话标题至剪贴板，按 `⌘K` 粘贴回车即可快速定位回原对话；在聊天面板中调用工具时直接输出可点击的 `conversation://` 直达链接。
  - 支持在界面内随时搜索并 **手动绑定 / 切换** 历史 PR 对应的对话（持久化至 `${PLUGIN_DATA}/bindings.json`），附带 `AGENTS.md` 规则在新创建或续作 PR 时自动绑定当前对话。
  - 对于尚未关联对话的历史 PR：在右侧辅助栏打开面板可 **一键直建新对话并自动绑定**；在左侧全页视图支持 **一键复制 PR 续作上下文**（按 `⌘N` 粘贴发送即可在新对话自动反绑此 PR）。
- **GitHub 账号查看、登录与切换**：顶栏展示当前激活的 GitHub 账号，支持在插件弹窗内查看已登录账号列表、一键切换多账号、浏览器 OAuth 设备码授权登录、Token 登录及退出账号。
- **纯净无轮询**：全程无任何定时器、轮询或看门狗，点击刷新或切换筛选时按需触发请求；保持列表局部增量更新与滚动位置不变。

## 前置要求

- macOS + [Antigravity App](https://antigravity.google)（v2.34.0+）
- 已安装并登录 GitHub CLI：`gh auth login`
- 如需从源码重新编译：Node.js 18+

## 快速安装

克隆仓库后直接运行安装脚本（预打包的 `bin/server.cjs` 与 `ui/app.html` 已包含在仓库中，无需本地保留源码或运行 `npm install`）：

```bash
git clone https://github.com/kltro/Antigravity-Pr.git
cd Antigravity-Pr
./install.sh
```

安装完成后插件位于 `~/.gemini/config/plugins/agy-pr-review/`，Antigravity 会自动发现并加载。

## 从源码构建

```bash
npm install --engine-strict=false
npm run build
./install.sh
```
