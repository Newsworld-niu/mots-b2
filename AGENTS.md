# AGENTS.md — mots-b2 协作与工程规范

`mots-b2` 是法语 B2 学习应用（合并 `main` 自动部署至 Cloudflare Workers）。所有在本仓库工作的代理（含上下文压缩后续跑阶段）必须严格遵守以下规范。

## 1. 多模型分层协作规则

开发、重构与界面优化任务走 t123 Playbook（`start_playbook("t123", …)`）。**模型分工以 `.paseo/plugins/playbooks/t123.yaml`（及其引用的 `roles/*/role.yaml`、`defaults/main.yaml`）为准；本节与 yaml 不一致时以 yaml 为准。** 下表为与 yaml 核对后的摘要：

模型档位（`defaults/main.yaml`）：

| 简称 | provider / model | 档位 |
| --- | --- | --- |
| Fable | `claude / claude-fable-5-2`（thinking: high）；额度用完时由 `claude / claude-opus-5-5`（thinking: xhigh）顶上 | `fable_high` |
| Opus 5.5 | `claude / claude-opus-5-5`（thinking: high） | `opus_high` |
| Astra | `codex / gpt-6.2-astra`（thinking: high） | `codex_high` |
| Neon | `antigravity / gemini-4-neon`（thinking: xhigh） | `neon_xhigh` |

**Tier 1（方案，均只读）**

| 步骤 | 模型 |
| --- | --- |
| `t1_draft` 草拟方案与根因分析 | Fable |
| `t1_critique_codex` 独立评估（后端可行性） | Astra |
| `t1_critique_opus` 独立评估（前端与交互） | Opus 5.5 |
| `t1_finalize_plan` 融合定稿并判定 lane | Fable |

**Tier 2（按 lane 分线实现与返工）与 Tier 3（避开自审的双审）**

| lane | 首次实现 + 第 1–2 轮返工 | 第 3 轮返工起 | T3 审查（全部轮次） | T3 分诊 |
| --- | --- | --- | --- | --- |
| `frontend_hard` | Opus 5.5 | Fable | Astra ∥ Neon | Opus 5.5 |
| `backend_hard` | Astra | Fable | Opus 5.5 ∥ Neon | Opus 5.5 |
| `routine` | Neon | Fable | Opus 5.5 ∥ Astra | Opus 5.5 |
| `complex`（跨前后端、架构级、疑难 bug） | Fable（返工全程 Fable） | —— | Astra ∥ Opus 5.5 | Opus 5.5 |

- Fable 只负责出方案（`t1_draft`、`t1_finalize_plan`）、`complex` 线编码与返工、以及前三条线第 3 轮起的升级返工，不参与 T3 审查与分诊；Fable 接手返工后审查组合不变。
- 每轮 T3 双审之后由 Opus 5.5 分诊（通过 / 返工 / 退回 T1 重新定案）。自动返工最多 4 轮（本线原模型 2 轮 + Fable 2 轮；`complex` 线 Fable 3 轮），再被打回时打开 loop-limit 人工闸门；退回 T1 重新定案受各分诊步 `replan` 的 `max_loops: 2` 限制。
- T2 之后由 `t2_shortcut_scan` 脚本机械扫描 diff 里的绕过式写法。

**通用条款**

- **严禁**使用 `cursor`（或经 Antigravity）调用 Claude 模型。
- **可追溯证据汇报**：最终任务汇报必须逐层列出 Tier 1、Tier 2、Tier 3 实际执行的模型名称及对应的子线程链接（原样保留 `link`），作为执行证据。
- 不走 Playbook 的手动小任务（纯文档、只读查询、极小单处改动）可直接完成，不另设分工，但须遵守第 2 节。

## 2. 分支、全量门禁与提交流程

- **分支策略**：基于最新 `origin/main` 创建功能分支，完成后推送分支并创建新 PR（界面改动须附桌面端与手机端关键状态改前/改后对比截图证据，切勿将临时截图提交进主分支代码树）。
- **全量门禁**（开 PR 前必须全部通过）：
  - 单元与组件测试：`npm test`、`npm run test:ui`
  - 静态检查与构建：`npm run lint`、`npm run css:check`、`npm run build`、`npm run bundle:check`
  - 端到端与门禁套件：`npm run e2e`、`npm run e2e:gates`
  - 样式约束：CSS 媒体查询宽度断点仅允许使用 `559, 560, 759, 760, 959, 960, 1199, 1200`（px），仅引用已在 `src/styles/` 中定义的 CSS 变量（运行时动态内联变量以 `scripts/check-css-tokens.ts` 白名单为准）。
- **安全红线**：代码、配置文件、Git 提交历史与 PR 描述中**严禁包含任何真实 API Key、Token 或密钥**。
