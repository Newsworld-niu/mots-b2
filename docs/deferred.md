# 遗留问题

每条一行。新条目用 `<run_id>-R<n>`，首次提出填当天日期。历史条目采用 PR 内编号或位置，日期以 GitHub 的 UTC 创建日代记。位置和问题记录当时的情况。
收尾者在同一分支追加、提交并回填来源 PR。处理后写 fixed 或 wontfix 和处理 PR，保留原行。open 累计到 10 条时按建议流程分组，提醒开一次 quick 清理适用条目。

| ID | 状态 (open/fixed/wontfix) | 建议流程 (quick/t123) | 位置 | 问题 | 来源（run、PR#） | 首次提出 | 处理记录 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| pr53-R1 | open | t123 | data/grammar/new-drills/coverage-determiner.json | 撇号选项代入后出现 l' yaourt 等空格。沿用 68 道旧题的约定，需统一处理。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr53-R2 | open | quick | coverage-determiner.json · pluriel | 邮编例句有 deux a，法国邮编只含数字，需说明用含字母的邮编。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr53-R3 | open | quick | coverage-determiner.json · articles-nuances | [Ses] mains tremblaient… 已加提示，但所指明确时 Les mains 也可能成立。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr53-R4 | open | quick | contraction#partitif-vs-contract | 未采用 des amis → un ami 的辅助检验。已有 ce / ces 检验，终审判为可选。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr53-R5 | open | quick | src/lib/grammar-sprint.ts、grammar.test.ts | 「阴性国名用 en」缺少「一般」限定及阴性岛国例外。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr53-R6 | open | t123 | art-gender、adj-agree 既有自动题 | la roue: le pneu 和 aux hommes! 缺标点前空格，改句面会改变哈希，需一并迁移学习记录。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr53-R7 | open | quick | src/store/card-heavy.test.ts | 8,000 words…no long block 计时断言在多工作树高负载时偶发超时，单跑通过。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr54-1 | open | quick | caus-pronominal-drop-se | 「当代规范写法保留 se」可改为「当代更常见」。同步规则正文、公式、清单、题目 y 和裁决记录五处，核对 cue。 | run_e836f1、PR #54 | 2026-12-12（PR 创建日代记） | — |
| pr54-2 | open | quick | Ce gâteau ? Je [l'ai vu le] préparer | 键入题未收 recognize 层 le lui ai vu，需明确提示限定与该层答案接纳原则。 | run_e836f1、PR #54 | 2026-12-12（PR 创建日代记） | — |
| pr28-P1-1 | open | t123 | src/store/store.ts:1195–1198、652–671 | 多标签页水合时持有 fallback，收到 compact 后读库失败，离线编辑丢失、删除项复活。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr28-P1-2 | open | t123 | src/store/store.ts:1186–1191、741–761、1231–1236 | 无 fallbackRev 的半初始化、重读或 error 态接收另一标签的 compact 更新，失败前未迁移重字段丢失。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr28-P1-3 | open | t123 | src/store/store.ts:628–637 | 等待 heavyChain 时另一标签更新存储且事件未到，startCardHeavyHydration 覆盖状态，回退副本和待迁移内容丢失。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr28-H1 | open | quick | src/store/store.ts:1132 | retainCardContent 应复制 light.custom 卡片，避免 Object.assign 原地改写共享引用。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr28-H2 | open | quick | src/store/card-heavy-io.ts:506 | mergeHydratedCards 注释过时。重叠字段以 IDB 为准，完整副本补缺。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr28-protectWhole | open | t123 | src/store/store.ts · protectWhole | 持续读库失败时保留磁盘唯一完整副本，轻字段新写入仅留内存，界面提示保存失败。需评估取舍。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr45-pickDrills | open | t123 | src/store/grammar.ts · pickDrills | 按规则标签等权抽题，进阶标签稀释核心占比，present 从 46.2% 降至 30.8%。 | run_6c8c30、PR #45 | 2026-12-10（PR 创建日代记） | — |
| pr47-fsrs-key | open | t123 | expressions-more.ts:150、expressions.ts:76 | fr 生成的 id 是 Progress.expr 的 FSRS 键。现仅标注 OQLF 不建议，属治标。更换词条需迁移旧键或引入显式 id。 | run_d4bca9、PR #47 | 2026-12-10（PR 创建日代记） | — |
