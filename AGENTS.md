# AGENTS.md — mots-b2 协作与工程规范

`mots-b2` 是法语 B2 学习应用（合并 `main` 自动部署至 Cloudflare Workers）。所有在本仓库工作的代理（含上下文压缩后续跑阶段）必须严格遵守以下规范。

## 1. 强制多模型分层协作规则

常规开发、重构与界面优化任务必须严格执行三层模型分工（首次调用 `delegate_task` 前先调用一次 `orchestrator_capabilities` 确认当前主机可用 Provider ID）：

1. **Tier 1（方案 / 设计）**
   - 由主线程 `gemini-4-carbon` 草拟方案，并通过 `delegate_task` 委派 `codex / gpt-6.2-astra`（`options: { reasoningEffort: "high" }`，`role: "review"`，只读不改文件）独立评估或提出替代方案，由主线程比对融合定稿后再动工。
2. **Tier 2（代码实现）**
   - **必须委派给 Claude Opus 5.5 实现**：优先使用 `claudeAgent / claude-opus-5-5`（`options: { effort: "high" }`，`role: "implementation"`）；若额度受限可改用 `antigravity_0722 / claude-opus-5-5`（`options: { thought_level: "high" }`，`role: "implementation"`）。
   - **主线程不得直接编写业务实现代码**（含审查后的代码修复，同样须委派给 Claude Opus 5.5）。
   - 若委派 Claude Opus 5.5 失败，**必须如实报告报错并停止**，严禁静默改为由主线程或其他模型直接手写代码。
   - **严禁**使用 `cursor` 或 `antigravity_0914`（及 `antigravity`）调用 Claude 模型。
3. **Tier 3（双模型独立审查）**
   - 代码实现与自测通过后，并行委派两路只读审查（`role: "review"`）：
     - `codex / gpt-6.2-astra`（`options: { reasoningEffort: "high" }`）
     - `antigravity_0722 / gemini-4-neon`（`options: { thought_level: "xhigh" }`）
   - 汇总并合入有效审查意见后，重新跑通全量质量门禁，再创建 PR。
4. **可追溯证据汇报**
   - 最终任务汇报必须逐层列出 Tier 1、Tier 2、Tier 3 实际执行的模型名称及对应的子线程链接（原样保留 `link`），作为执行证据。

## 2. 分支、全量门禁与提交流程

- **分支策略**：基于最新 `origin/main` 创建功能分支，完成后推送分支并创建新 PR（界面改动须附桌面端与手机端关键状态改前/改后对比截图证据，切勿将临时截图提交进主分支代码树）。
- **全量门禁**（开 PR 前必须全部通过）：
  - 单元与组件测试：`npm test`、`npm run test:ui`
  - 静态检查与构建：`npm run lint`、`npm run css:check`、`npm run build`、`npm run bundle:check`
  - 端到端与门禁套件：`npm run e2e`、`npm run e2e:gates`
  - 样式约束：CSS 媒体查询宽度断点仅允许使用 `559, 560, 759, 760, 959, 960, 1199, 1200`（px），仅引用已在 `src/styles/` 中定义的 CSS 变量（运行时动态内联变量以 `scripts/check-css-tokens.ts` 白名单为准）。
- **安全红线**：代码、配置文件、Git 提交历史与 PR 描述中**严禁包含任何真实 API Key、Token 或密钥**。
