# AGENTS.md — mots-b2 协作与工程规范

`mots-b2` 是法语 B2 学习应用（合并 `main` 自动部署至 Cloudflare Workers）。所有在本仓库工作的代理（含上下文压缩后续跑阶段）必须严格遵守以下规范。

## 1. 多模型分层协作规则

开发、重构与界面优化任务走 t123 Playbook（`start_playbook("t123", …)`）；原因清楚、只动一侧（前端或后端/数据之一）、不改对外接口、数据格式与依赖的小活可走 quick Playbook（`start_playbook("quick", { request, constraints })`）。**模型分工以 `.paseo/plugins/playbooks/t123.yaml`、`quick.yaml`（及其引用的 `roles/*/role.yaml`、`defaults/main.yaml`）为准；本节与 yaml 不一致时以 yaml 为准。** 下表为与 yaml 核对后的摘要：

模型档位（`defaults/main.yaml`）：

| 简称 | provider / model | 档位 |
| --- | --- | --- |
| Fable | `claude / claude-fable-5-2`（thinking: high）；额度用完时由 `claude / claude-opus-5-6`（thinking: high）顶上 | `fable_high` |
| Opus 5.6 | `claude / claude-opus-5-6`（thinking: high） | `opus_high` |
| Astra | `codex / gpt-6.3-astra`（thinking: persistent） | `codex_persistent` |
| Neon | `antigravity / gemini-4-neon`（thinking: xhigh） | `neon_xhigh` |

**Tier 1（方案，均只读）**

| 步骤 | 模型 |
| --- | --- |
| `t1_draft` 草拟方案与根因分析 | Astra |
| `t1_critique_neon` 独立评估（技术可行性） | Neon |
| `t1_critique_opus` 独立评估（前端与交互） | Opus 5.6 |
| `t1_arbitration.route` 汇合两份评估，首个命中来源仅供追溯 | 引擎，不调用模型 |
| `t1_arbitration.fable` 本轮任一方报 major 时裁决一次 | Fable |
| `t1_finalize_plan` 采纳裁决、融合定稿并判定 lane | Astra |

- 仅在本仓库试行。Neon 与 Opus 并行独立核验，不互看意见。无界面时 Opus 也要举证核查根因、治本、既有惯例、破坏半径和测试覆盖。
- 初稿报 none / major，两份评估报 none / minor / major。只有根因根本不同、为保证正确或达标须更换核心路线，或有多条实质不同路线且误选代价高、证据不足以定论的架构疑难才报 major。单凭复杂度、工作量或 complex 分线不触发。局部修正和无反证的疑虑按 minor 处理。
- 重大分歧以 T1 裁决为准。Astra 在 final_plan 落实，记录采纳位置，未触发时记录轻微意见处理结果。发现漏报重大分歧或有新证据证明裁决不可执行，报 failure 交人，不自行改判。

- **四线统一目标式任务书**。只写目标、根因、硬约束（接口契约、数据格式、不能碰的部分）、验收标准、必要上下文和禁止捷径要求。命名、结构和具体写法由实现模型决定。自然语言内容只写覆盖范围、规则、数量下限和验收方法，T1 不预写内容、逐条表或例句。涉及界面须有页面/状态 × 视口的界面验收清单。仓库声明的审查前门禁须列入验证命令。
- 体量上限按字符计，`draft_plan` 20000、`final_plan` 12000、`root_cause` 4000、`verification_commands` 3000。超出时把细节交给实现者，不得挪到其他字段。
- **分线原则（看主要难点，不看文件类型）**：难点在自然语言内容（讲解、例句、解析、文案、翻译；即使存成 JSON 等数据文件）→ `routine`；难点在代码逻辑、数据结构或迁移、接口/契约、并发 → `backend_hard`；前端交互、布局、视觉 → `frontend_hard`；跨前后端、架构级、疑难 bug → `complex`。几样都有时按主要难点判，`final_plan` 开头必须写一句判定理由。`request` 或 `constraints` 可预设 lane，预设了就按预设，明显不合理时写明理由再改。判错线时，同一条阻塞问题经本线返工 2 次仍没修好会升级给 Fable 兜底；Tier 3 分诊也可退回 T1 重新定案（`plan_gate` 退回时在意见里写明应走哪条线）。

**Tier 2（按 lane 分线实现与返工）与 Tier 3（避开自审的双审）**

| lane | 首次实现 + 返工（`t2_fix_<lane>`） | 升级条目返工（`t2_fix_<lane>_fable`） | T3 审查（全部轮次） | T3 分诊 |
| --- | --- | --- | --- | --- |
| `frontend_hard` | Opus 5.6 | Fable | Astra ∥ Neon | Opus 5.6 |
| `backend_hard` | Astra | Fable | Opus 5.6 ∥ Neon | Opus 5.6 |
| `routine` | Neon | Fable | Opus 5.6 ∥ Astra | Opus 5.6 |
| `complex`（跨前后端、架构级、疑难 bug） | Fable（返工全程 Fable） | ——（无升级） | Astra ∥ Opus 5.6 | Opus 5.6 |

- **返工路由**：前三条线打回时由本线原模型持续返工；只有同一条阻塞问题经本线返工 2 次仍没修好（次数以执行回执为准），分诊才把这些条目升级给 Fable（派单记 `escalate`），其余打回记 `changes_requested`。按脚本打印的 outcome 上报，必要时用 `limit_review` 交裁决。同一轮先由本线处理其余条目，再由 Fable 只处理升级条目；无升级时 Fable 步骤跳过。升级后审查组合不变。
- Fable 只负责 T1 条件裁决（`t1_arbitration.fable`）、`complex` 线编码与返工、以及前三条线的升级条目返工，不参与 T3 审查与分诊或满额返工裁决。
- **轮数上限**：每轮 T3 双审之后由 Opus 5.6 分诊（`approved` / `changes_requested` / `escalate` / `limit_review`（仅路由） / `replan` 退回 T1 重新定案）。前三条线各有基础 4 轮（含升级 2 轮），complex 3 轮。满额由独立只读角色先裁决（backend_hard 用 Neon，其余用 Astra）。plan_gate 与重规划上限仍归人。退回 T1 重新定案受各分诊步 `replan` 的 `max_loops: 2` 限制。
- **审查收口**：第 1 次审查全面审查；第 2 次起只核对上一轮清单（逐条「已修好 / 未修好」，收窄核实「已撤回 / 已登记」）与返工引入的回归，新问题（含回归）只有阻塞类才打回。阻塞类只有三类且须附证据：(a) 结果正确性错误（给出具体反例，依据任务书、权威规范或可运行验证能明确判定；反例检查中构造出的自然且满足题面全部条件的语境，或独立来源证实的漏收合法形式，均属本类具体反例；只靠生僻用法、需要改动题面条件或额外解释才成立的情形仍为非阻塞）；(b) 验证失败（任务书或返工清单列出的构建、测试、lint、类型检查等命令失败，或相关改动未提交）；(c) 违反硬约束（任务书约束，或根因优先与禁止捷径规则，含 `root_fix` 实际只治标、捷径扫描命中确属掩盖问题）。其余一律非阻塞，拿不准或证据不足按非阻塞处理。非阻塞问题记为遗留（`deferred_issues`），已记遗留的条目无新证据不得重开；遗留须写进最终汇报，并写进 PR 描述的固定小节「## 遗留问题（非阻塞）」（逐条「Rn｜位置｜问题｜首次提出轮次」，没有写「无」）。
- T2 之后依次运行 `t2_shortcut_scan`（机械扫描绕过式写法）、`t2_review_gate`（仓库门禁），再进入本线双审。
- T2 实现与返工每步时限 4 小时（3.5 小时起收尾，汇报未完成项）。
- 审查以是否达到任务书的目标和验收标准为准：做法与任务书设想不同不算错，达不到目标或违反硬约束才算问题。

**quick（小活快速流程，不用 Fable）**

| 步骤 | 模型 |
| --- | --- |
| `q1_plan` 简短方案与适用性判断（只读） | Opus 5.6 |
| `q2_impl` 编码 / `q2_fix` 定点返工或撤回（基础 2 轮） | Neon |
| `q2_shortcut_scan` 捷径扫描 | 脚本（`scan_shortcuts.py`） |
| `q2_review_gate` 审查前门禁 | 脚本（`review_gate.py`） |
| `q3_review` 审查并兼任分诊（只读；仅维护 git 目录内的私有历史与派单） | Astra |

- 适用范围：原因清楚、只动一侧、不改对外接口、数据格式、依赖的小活。`q1_plan` 判断不适用（拿不准、跨两侧、要改接口/格式/依赖）时以 `use_t123` 结束并给出理由；基础返工 2 轮后仍有阻塞继续报 changes_requested，由独立只读 Opus 裁决。审查仅在未收窄且根因错误或超范围时报 use_t123。
- 根因优先、禁止捷径与 t123 一致；同样采用目标式任务书及内容线规则，`final_plan` ≤6000 字符。编码与返工每步时限 4 小时，3.5 小时起收尾。
- 审查收口规则与 t123 相同：第 1 次全面审查，第 2 次起只核对上一轮清单与回归，新问题只有上述三类阻塞才打回，非阻塞记为遗留，写进最终汇报和 PR 描述的「## 遗留问题（非阻塞）」。

**通用条款**

- **测试次数**：全量只跑两次。第一次由编码者在首次实现交稿前跑，范围是定稿的全部验证命令，汇报写命令、退出码、日志路径和所验证的提交。第二次由收尾者（开 PR 的 bot 或主代理）跑，见第 2 节。返工只跑相关测试和阻塞项的复现或反例。审查核对编码者的证据，只补跑相关测试和反例，证据缺失、对不上或可疑才补跑对应命令。分诊只在有争议或证据不足时重跑。高风险改动不减，返工和审查仍跑全量：改动实际碰到并发或异步时序、数据迁移、存储格式、持久化读写、同步或备份恢复，不论哪条线。
- 满上限裁决按顺序执行。阻塞减少或旧项已清、仅余新问题算进展（此前任一返工轮出现过的阻塞项复发仍算旧项）。有进展每次加一轮，全 run 最多加两轮；无进展或加轮用完只准最后一轮收窄撤回并登记 open。撤空目标、需改需求或放宽检查、降级规则、收窄后仍阻塞或无法确认时转人工。裁决者不拒绝、不取消。已生效轮跨线累计，rework_stats 汇报规则、轮次、理由与实际执行。收窄仅按生效范围撤回，不硬修。随撤功能新增的测试可以同撤并逐条说明。审查核实撤回与 open 登记，属实部分退出目标与根因检查，其余仍须达标。阻塞未清不得 approved。
- 撤回与 docs/deferred.md 登记同一提交，清理既有遗留时恢复原行 open，Manager 按实际 ID 去重。未合并的新题可直接移除。已发布题目和表达卡按 data/grammar/GEN-SPEC.md「已发布题目与学习记录」登记，旧号不得复用，重新构建产物。
- 仓库根 `.paseo/checks.json` 的 gate 声明审查前命令，缺声明则跳过。实现与返工先提交再自检。`--local` 在干净提交上通过会在 git 目录留下记录，流水线核对提交、比较基线、checks.json、脚本和相关环境变量都一致才复用，否则照常运行。只复用 pass。仅收窄时本线与升级之间允许保留中间失败证据并交接，最后一步仍须全量通过。门禁 fail 按阻塞 (b) 处理，error 由审查恢复后重跑，仍未通过不得批准。语义与教学正确性仍由审查负责。
- `frontend_hard` 首次实现先截当前 HEAD，改后再截。返工（含升级）和两位审查者均须亲自核对实际界面。用 `ui.shoot` 或 Playwright MCP 起本地页面，覆盖相关状态的桌面和窄屏，交互状态用 MCP 操作。端口被占用换空闲端口，只关闭自己启动的 PID。截图放在 `$(git rev-parse --absolute-git-dir)/paseo-shots/<run_id>/<步骤和轮次>`，逐张打开并在汇报写绝对路径、布局、截断、重叠、横向溢出、可读性与验收差异。收尾者在清理工作树前取走。其他线涉及界面仍遵守第 2 节。禁止提交本机 MCP 配置及备份。
- 两个流程的 Manager 在「docs/deferred.md 待追加」交接每条非阻塞遗留，使用 `<run_id>-R<n>`、open、建议流程、位置、问题、run id 和「PR 待回填」、当天日期与处理记录。Manager 不改文件，开 PR 的收尾者在同一分支追加并提交、回填 PR 号，核对 diff，未交接的列待办。已有和待追加的 open 合计 ≥10 条，按 quick 可清和需 t123 分组提醒「建议开一次 quick 专门清理」。处理后改 fixed 或 wontfix 并写处理 PR，保留原行。

- **严禁**使用 `cursor`（或经 Antigravity）调用 Claude 模型。
- **可追溯证据汇报**：最终任务汇报必须逐层（quick 为逐步骤）列出 Tier 1、Tier 2、Tier 3 实际执行的模型名称及对应的子线程链接（原样保留 `link`），作为执行证据。
- 不走 Playbook 的手动小任务（纯文档、只读查询、极小单处改动）可直接完成，不另设分工，但须遵守第 2 节。

## 2. 分支、全量门禁与提交流程

- **分支策略**：基于最新 `origin/main` 创建功能分支，完成后推送分支并创建新 PR（界面改动须附桌面端与手机端关键状态改前/改后对比截图证据，切勿将临时截图提交进主分支代码树）。
- **全量门禁**（收尾者负责：先同步最新 `origin/main`，再在同步后的提交上完整跑一次，全部通过才能开 PR 和合并。合并前 main 又有新提交时，再次同步并重跑）：
  - 单元与组件测试：`npm test`、`npm run test:ui`
  - 静态检查与构建：`npm run lint`、`npm run css:check`、`npm run build`、`npm run bundle:check`
  - 审查前门禁运行 `npm run gate:review` 和 `python3 .paseo/plugins/playbooks/scripts/review_gate.py --local`。本地需要 LanguageTool 服务，仅 GitHub Actions 跳过 LT 请求，保留配置检查。
  - 端到端与门禁套件：`npm run e2e`、`npm run e2e:gates`
  - 样式约束：CSS 媒体查询宽度断点仅允许使用 `559, 560, 759, 760, 959, 960, 1199, 1200`（px），仅引用已在 `src/styles/` 中定义的 CSS 变量（运行时动态内联变量以 `scripts/check-css-tokens.ts` 白名单为准）。
- **安全红线**：代码、配置文件、Git 提交历史与 PR 描述中**严禁包含任何真实 API Key、Token 或密钥**。

## 3. 题库反例检查（mots-b2 专有）

改动涉及 `data/grammar/` 或 `public/atlas/grammar.json` 中的题目、选项、答案或答案接受规则时，T3 与 `q3_review` 执行反例检查须对照本节：

- **独立核对来源**（不得拿该题自己的答案集当依据）：`public/atlas/conj.json`（变位数据）、`scripts/grammar/lt-check.ts`（LanguageTool 检查）、`scripts/grammar/distractors-cli.ts`（`--changed` / `--hints`），以及审查者先独立写出的预期答案。注意：`distractors-cli` 只做精确字串与关键词比对，认不出换了说法的合法干扰项，不能替代人工构造语境反例。
- **法语常见合法变体清单**（键入题与转换题逐项试探是否漏收）：
  - 缩合与省音（如 `au / aux / du / des`、`l' / d' / qu' / s' / j'` 等）；
  - `ne` 赘词（`ne explétif`，如 `avant que ... ne`、`à moins que ... ne`、`craindre que ... ne`）；
  - 主谓倒装与语序变体（如连字符倒装、副词位置、句首状语移位、`est-ce que` 与倒装/语调问句）；
  - 可省略成分（如主语或介词重复时的省略、可选连词/冠词或括号提示外的自然省略）；
  - 大小写与标点差异（句首大写、直/弯撇号 `'`/`’`、法式引号与不间断空格、句末标点与连字符）。

- 新批次的变体知识进 `data/grammar/checks/` 规则或独立正反例样本，写清来源。禁止从接受集取输入自证或只在批次测试点名字串。
- 新规则在 hints 声明提示范围，题量与改错比例写入 budgets，放宽须改理由。变体裁决逐项写语境依据和来源，T3 核对新增裁决与放宽，同时核对 variants 报告里的提醒项；冻结存量只减，按规则分组或关联遗留。题面排除须写结构化指令。
- 用业务事件和工作量验证，禁止断言墙钟耗时或用固定窗口采样请求。新遗留在处理记录中按 [归类表](docs/deferred-taxonomy.md) 登记一个主类型。
- 核对口径与弱挂时，把题目实际要判断的内容和讲义、矩阵、译文、标签及裁决的原始来源逐一对照。
- 自然度要脱离答案通读，检查搭配、指代、语体和语境。绝对化措辞须查例外，区分推荐写法、可辨认变体和错误。
- 工具与门禁要验证空差异、失败传播和输入边界。涉及多端合并时核对读写交错及失败前后唯一副本。
