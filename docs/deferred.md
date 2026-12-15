# 遗留问题

[按错误类型归类与防线](deferred-taxonomy.md) · 新遗留在处理记录中登记一个主类型。

每条一行。新条目用 `<run_id>-R<n>`，首次提出填当天日期。历史条目采用 PR 内编号或位置，日期以 GitHub 的 UTC 创建日代记。位置和问题记录当时的情况。
收尾者在同一分支追加、提交并回填来源 PR。处理后写 fixed 或 wontfix 和处理 PR，保留原行。open 累计到 10 条时按建议流程分组，提醒开一次 quick 清理适用条目。

| ID | 状态 (open/fixed/wontfix) | 建议流程 (quick/t123) | 位置 | 问题 | 来源（run、PR#） | 首次提出 | 处理记录 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| pr53-R1 | fixed | t123 | data/grammar/new-drills/coverage-determiner.json | 撇号选项代入后出现 l' yaourt 等空格。沿用 68 道旧题的约定，需统一处理。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | run_384b45、PR #66· 按省音边界代入选项和改错备选。 |
| pr53-R2 | open | quick | coverage-determiner.json · pluriel | 邮编例句有 deux a，法国邮编只含数字，需说明用含字母的邮编。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr53-R3 | open | quick | coverage-determiner.json · articles-nuances | [Ses] mains tremblaient… 已加提示，但所指明确时 Les mains 也可能成立。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr53-R4 | open | quick | contraction#partitif-vs-contract | 未采用 des amis → un ami 的辅助检验。已有 ce / ces 检验，终审判为可选。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr53-R5 | open | quick | src/lib/grammar-sprint.ts、grammar.test.ts | 「阴性国名用 en」缺少「一般」限定及阴性岛国例外。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | — |
| pr53-R6 | fixed | t123 | art-gender、adj-agree 既有自动题 | la roue: le pneu 和 aux hommes! 缺标点前空格，改句面会改变哈希，需一并迁移学习记录。 | run_52161d、PR #53 | 2026-12-12（PR 创建日代记） | run_384b45、PR #66· 自动题按台账保留原 ID 和顺序，两处已补空格。 |
| pr53-R7 | fixed | quick | src/store/card-heavy.test.ts | 8,000 words…no long block 计时断言在多工作树高负载时偶发超时，单跑通过。 | run_52161d、PR #53；run_549839 也遇到（其 R21，PR #57）；run_9c1a79 也遇到（其 R22，PR #59）；run_5d5b36 收尾也遇到（同步 main 后负载约 60 时 41.5s 超时，低负载单跑 110/110 通过，PR #61） | 2026-12-12（PR 创建日代记） | run_fa6bf5、PR 待回填 · 提交串行、让步和编辑记录扫描复制量验证，退化实验失败。 |
| pr54-1 | open | quick | caus-pronominal-drop-se | 「当代规范写法保留 se」可改为「当代更常见」。同步规则正文、公式、清单、题目 y 和裁决记录五处，核对 cue。 | run_e836f1、PR #54 | 2026-12-12（PR 创建日代记） | — |
| pr54-2 | open | quick | Ce gâteau ? Je [l'ai vu le] préparer | 键入题未收 recognize 层 le lui ai vu，需明确提示限定与该层答案接纳原则。 | run_e836f1、PR #54 | 2026-12-12（PR 创建日代记） | — |
| pr28-P1-1 | open | t123 | src/store/store.ts:1195–1198、652–671 | 多标签页水合时持有 fallback，收到 compact 后读库失败，离线编辑丢失、删除项复活。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr28-P1-2 | open | t123 | src/store/store.ts:1186–1191、741–761、1231–1236 | 无 fallbackRev 的半初始化、重读或 error 态接收另一标签的 compact 更新，失败前未迁移重字段丢失。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr28-P1-3 | open | t123 | src/store/store.ts:628–637 | 等待 heavyChain 时另一标签更新存储且事件未到，startCardHeavyHydration 覆盖状态，回退副本和待迁移内容丢失。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr28-H1 | open | quick | src/store/store.ts:1132 | retainCardContent 应复制 light.custom 卡片，避免 Object.assign 原地改写共享引用。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr28-H2 | open | quick | src/store/card-heavy-io.ts:506 | mergeHydratedCards 注释过时。重叠字段以 IDB 为准，完整副本补缺。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr28-protectWhole | open | t123 | src/store/store.ts · protectWhole | 持续读库失败时保留磁盘唯一完整副本，轻字段新写入仅留内存，界面提示保存失败。需评估取舍。 | run 见 PR #28 | 2026-12-07（PR 创建日代记） | — |
| pr45-pickDrills | open | t123 | src/store/grammar.ts · pickDrills | 按规则标签等权抽题，进阶标签稀释核心占比，present 从 46.2% 降至 30.8%。 | run_6c8c30、PR #45 | 2026-12-10（PR 创建日代记） | — |
| pr47-fsrs-key | fixed | t123 | expressions-more.ts:150、expressions.ts:76 | fr 生成的 id 是 Progress.expr 的 FSRS 键。现仅标注 OQLF 不建议，属治标。更换词条需迁移旧键或引入显式 id。 | run_d4bca9、PR #47 | 2026-12-10（PR 创建日代记） | run_384b45、PR #66· 显式保留 196 个 FSRS 键，信末卡改教推荐搭配。 |
| run_dc406c-R3 | fixed | quick | scripts/e2e-ci-gates.mjs:91 | e2e:gates 87/88：首页 grammar-meta 请求晚于采样窗口（networkidle+400ms）。空闲时 main 与本分支均 88/88，负载下 main f6f9c1c8 同样复现，属既有时序问题。 | run_dc406c、PR #55；run_9c1a79 也遇到（其 R22，PR #59） | 2026-12-13 | run_fa6bf5、PR 待回填 · 导航前监听 meta，首页就绪至离开前核对请求。 |
| run_dc406c-R4 | open | t123 | .github/workflows/deploy.yml；scripts/grammar/distractors.ts checkChangedClues | CI 上 C1 实际不起作用：push main 时 merge-base=HEAD，变更集为空。 | run_dc406c、PR #55 | 2026-12-13 | run_fa6bf5、PR 待回填 · 已区分空差异与工作树改动，CI 真正执行 C1 需改 workflow。 |
| run_dc406c-R5 | open | quick | scripts/grammar/distractors.ts:20 | hasVisibleClue 用 \p{L}+ 切词，中法文无空格混排时切不出法语词。 | run_dc406c、PR #55 | 2026-12-13 | — |
| run_dc406c-R6 | open | quick | scripts/grammar/distractors.ts:156-181 | A1 功能词判断边界：键入题答案为 du 而 h 不含「冠词|介词|限定词」时会误报。 | run_dc406c、PR #55 | 2026-12-13 | — |
| run_dc406c-R7 | open | quick | scripts/ui-shot.mjs:32,68 | 配置路径依赖 cwd，路由直接字符串拼接。 | run_dc406c、PR #55 | 2026-12-13 | — |
| run_dc406c-R8 | open | quick | .paseo/plugins/playbooks/scripts/review_gate.py:124-127；scripts/grammar/review-gate.ts | 多命令日志拼接无命令名标题；聚合门禁尾部截断可能吞掉中段失败。 | run_dc406c、PR #55 | 2026-12-13 | — |
| run_dc406c-R9 | open | quick | futur 旧题干扰项 revenait | 转述语境下可能合法（既有内容）。 | run_dc406c、PR #55 | 2026-12-13 | — |
| run_dc406c-R10 | open | quick | coverage-tense-a.json:3488 cueillirez 错因 | 前半句「vous 要配 -ez」多余，排除点是将来词干 cueiller-。 | run_dc406c、PR #55 | 2026-12-13 | — |
| run_dc406c-R11 | open | quick | .github/workflows/deploy.yml | CI 尚未接入 npm run gate:review，需令牌 workflow 权限后推送 ci/review-gate-step（本地分支，基于 f6f9c1c8，+2 行）。 | run_dc406c、PR #55 | 2026-12-13 | run_fa6bf5、PR 待回填 · 已显式汇总跳过原因，接入 CI 仍需改 workflow。 |
| run_3e3b25-R10 | open | quick | ant[11,31,50,72]、fa[65] 键入/转换题 | 接受不符合题面指令的答案（偏宽，只多收不误判）。 | run_3e3b25、PR #56 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（instruction），数据待 quick 清。 |
| run_3e3b25-R11 | open | quick | anteriorite#ant-jusqua-depuis ex[6] | depuis la maison 是空间义，不示范时间 depuis + 名词。 | run_3e3b25、PR #56 | 2026-12-13 | — |
| run_3e3b25-R12 | open | quick | cond-passe 文学第二形式例句与新题 | Eût-il su… 的 y 写「相当于 S'il avait su」，中文却译作让步义，口径待统一。 | run_3e3b25、PR #56 | 2026-12-13 | — |
| run_3e3b25-R13 | open | quick | anteriorite#ant-tense-pairing 例句 | 「Quand il avait enfin retrouvé ses clés…」quand 从句也用愈过去时，读起来像背景叙事。 | run_3e3b25、PR #56 | 2026-12-13 | — |
| run_3e3b25-R14 | open | quick | anteriorite 新题（Dès qu'il a eu terminé…、Dès que la directrice a validé…） | h 写出目标时态名，题目退化为变位题。 | run_3e3b25、PR #56 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（hint），数据待 quick 清。 |
| run_3e3b25-R15 | open | quick | 三份清单；cond-passe#cp-cond-subj-same-subj | must 占比 75%，高于定稿目标约 60%，PR 未说明理由；cp-cond-subj-same-subj 的强度与正文措辞不一致。 | run_3e3b25、PR #56 | 2026-12-13 | — |
| run_3e3b25-R16 | open | quick | anteriorite / cond-passe 若干例句 | 「Dès son arrivée et lors de la réunion…」「Après n'avoir pas relu sa note…」「…pris la décision vite」语法正确但语义别扭。 | run_3e3b25、PR #56 | 2026-12-13 | — |
| run_3e3b25-R17 | fixed | quick | e2e:gates Suite A grammar-meta / Suite F4 selectMs | 高负载下计时类用例偶发失败（第 3 次分诊时首跑 87/88，复跑 88/88），与 run_dc406c-R3 同类。 | run_3e3b25、PR #56 | 2026-12-13 | run_fa6bf5、PR 待回填 · 首页响应与两视口全选工作量检查。 |
| run_3e3b25-R18 | fixed | t123 | scripts/grammar/coverage.test.ts:1915–1967 | 3a 回归测试只查关键词，抓不到换了措辞的合法干扰项，也抓不到只收一种形式的键入题。 | run_3e3b25、PR #56 | 2026-12-13 | run_fa6bf5、PR 待回填 · 3a 时间从句变体和明示时态指令探针。 |
| run_3e3b25-R19 | open | quick | data/grammar/enrich/b2.json:1801、:1457 | 题面缺未来方向或「未通知」的语境。 | run_3e3b25、PR #56 | 2026-12-13 | — |
| run_3e3b25-R25 | open | quick | data/grammar/new-drills/coverage-3a.json:280–288（D'après des informations non confirmées, la façade du théâtre [aurait été endommagée]…） | 键入题只收条件式过去时，中性转述 a été endommagée 会被判错；建议按 R20 口径在 h 写明须用动词形式本身表明保留态度。 | run_3e3b25、PR #56 | 2026-12-13 | — |
| run_3e3b25-R26 | fixed | quick | src/pages/Essay.tsx:987；src/lib/essay-schema.ts:375；src/store/essays.ts:67,83 | grammar.json 未载入时交稿，批改传入的语法点列表为空，correction 的 point 被清空，再被 harvestNonGrammarNotes 误收进错句本；高负载下 scripts/e2e.mjs:423「存进错句本」按钮因此被禁用而稳定超时（origin/main 306760b0 同样复现）。建议 quick 根治，拿不准时走 t123。 | run_3e3b25 收尾、PR #56；run_549839 也遇到（其 R9，e2e.mjs:413/423、Essay.tsx:297/987、writing.ts:188，PR #57） | 2026-12-13 | PR #58（run_350b05）修复：4 个 AI 批改任务统一 await loadLinkableGrammarPoints，模考失败可重试（2026-12-13） |
| run_3e3b25-R27 | fixed | quick | src/ui/EntryView.test.tsx:1560；src/ui/capture/StudyCapture.test.tsx:106 | npm run test:ui 高负载下两个不同用例偶发失败（EntryView「no toast for the word before」0 !== 2；StudyCapture 3 photos 0 !== 3），单跑均通过。 | run_3e3b25 收尾、PR #56；run_549839 也遇到（其 R24，StudyCapture.test.tsx:106，PR #57）；run_5d5b36 收尾也遇到（src/ui/Palette.test.tsx:47「Palette searches built-in point pitfalls」waitFor 默认 1s 内未渲染 pal-g:present，负载约 60；低负载单跑与全量重跑均通过，PR #61） | 2026-12-13 | run_fa6bf5、PR 待回填 · 只统计新增 toast，统一 waitFor 和 findBy 等待预算。 |
| run_549839-R10 | open | quick | data/grammar/enrich/a1-a2.json:13147（pronoms-objet obj-cod-traps） | 例句 personne n'y croit pour cette rumeur 法语别扭。 | run_549839、PR #57 | 2026-12-13 | — |
| run_549839-R11 | open | quick | data/grammar/enrich/a1-a2.json:13263 | Sophie et Léa 例句人称从第三人称突转 nous。 | run_549839、PR #57 | 2026-12-13 | — |
| run_549839-R13 | open | quick | pronoms-objet / y-en / double-pronoms 未改动旧题 e/y（约 20 处）；data/grammar/matrices.json mat-pronoms-ordre | 仍有「永远 / 一律」等绝对措辞，属同类过度简化，不在小批 5a 改动范围。 | run_549839、PR #57 | 2026-12-13 | — |
| run_549839-R17 | open | quick | data/grammar/new-drills/coverage-pronoun-5a.json:981–990 | 排序题 h「时间词放句末」与已收的 alt 语序冲突。 | run_549839、PR #57 | 2026-12-13 | — |
| run_549839-R18 | open | quick | data/grammar/new-drills/coverage-pronoun-5a.json:1133 | Demain, j'y irai déposer mon dossier 被判错，需按 yen-register-variants（recognize）口径复核。 | run_549839、PR #57 | 2026-12-13 | — |
| run_549839-R19 | open | quick | data/grammar/new-drills/coverage-pronoun-5a.json:399 | Nadia 改错题 r 未收 saluée et ai parlé avec elle。 | run_549839、PR #57 | 2026-12-13 | — |
| run_549839-R20 | open | quick | data/grammar/new-drills/coverage-pronoun-5a.json:1245 | 副动词辨析题错因「en remplace du travail」表述不严谨。 | run_549839、PR #57 | 2026-12-13 | — |
| run_549839-R22 | open | quick | data/grammar/new-drills/coverage-pronoun-5a.json:1363；data/grammar/coverage/y-en.json:926 | 改错题 « Cette salle d'étude est libre tout l'après-midi : {vas-y} réviser tes notes ! » 把可辩护的 vas-y（y 作 aller 的去向）判错；建议改用由不定式支配 à 补语的动词（va y réfléchir / va y répondre），或在 h 锚定「在那里复习」。 | run_549839、PR #57 | 2026-12-13 | — |
| run_549839-R23 | open | quick | data/grammar/new-drills/coverage-pronoun-5a.json:723、:187 | ne toi dépêche pas 错因称「前半句主语 Tu 构成否定命令式」，与句子结构不符；croire 题 ne lui 错因「croire 不接 lui」偏绝对（je lui crois du talent 合法）。 | run_549839、PR #57 | 2026-12-13 | — |
| run_350b05-R3 | open | quick | scripts/e2e.mjs:430–455 | 语法链接等待失败仅记录在诊断信息中，手动收藏正常时该检查仍可通过。 | run_350b05、PR #58 | 2026-12-13 | — |
| run_9c1a79-T1-1 | open | quick | data/grammar/matrices.json:1315,1394–1396（mat-verbes-confus） | 速查矩阵 decide 第 5 步仍写「带形容词、tout、chaque、序数词用 année」，与 chaque jour 等短形口径不一致；pitfalls 第 2 条仍把 visiter + 亲友写成无条件错句。小批 8d 硬约束不改 matrices.json。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-T1-2 | open | quick | data/grammar/coverage/passe-compose.json；data/grammar/coverage/plus-que-parfait.json | 共享 topic compound-tense-adverb-order 下，passe-compose（preferred）与 plus-que-parfait（must）对复合时态短副词居中的强度口径不一致；adverbes 已按 D5 分层，未改 pqp 既有强度。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R12 | open | quick | data/grammar/new-drills/coverage-preposition-8d.json:331–338 | carnets tous neufs 可被读成浮动量词 tous [tus]，可加主语或语境锚排除（无权威反例）。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R13 | open | quick | adverbes detail 题 « une tout autre affaire » | une toute autre affaire 的错因偏硬，需核实宽容用法后写稳。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R14 | open | quick | mots-confondus 选择题 « avons besoin de bonnes chaussures » | besoin des bonnes chaussures 的错因混讲，且 g 挂在 mc-avoir-etats，需改错因并复核 g。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R15 | open | quick | data/grammar/new-drills/coverage-preposition-8d.json:86、:200/:211、:473 | 干扰项维度不一或凑数（beaucoup de aimé、考位置却换助动词、peux être 人称泄露），需换成同维度错项。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R16 | open | quick | data/grammar/new-drills/coverage-preposition-8d.json:292、:386、:881、:1061、:1166、:1218、:1258、:1336 | 键入题提示直接给出原形或两个候选答案，可改为不泄答的语义提示。 | run_9c1a79、PR #59 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（hint），数据待 quick 清。 |
| run_9c1a79-R17 | open | quick | mots-confondus 旧改错题 « … je ne sais pas entrer dans le bureau. » | savoir 解析未限定「法国标准法语」，需补限定并与比利时用法 recognize 讲义呼应。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R18 | open | quick | data/grammar/coverage/adverbes.json:1420（D-peut-etre-topic）；两份清单 decisions | Opus 立场转述与 t1-nominations 原文有出入；decisions 缺 D8 题量记录。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R19 | open | quick | mots-confondus « j'ai su son mariage hier soir »；adverbes « Je préfère plutôt… » | 例句自然度：前者可改为 la nouvelle de son mariage，后者语义重复。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R21 | open | quick | adverbes 速查表（窄屏） | [amɑ̃] 的组合鼻化符在容器字体下显示为方框，疑为宿主机字体缺字，需在常见设备字体上核实。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R23 | fixed | t123 | scripts/grammar/coverage.test.ts（preposition-8d 测试块） | 合法变体类断言只查少量精确字串，换了措辞的合法干扰项或只收一种形式的键入题抓不到。 | run_9c1a79、PR #59 | 2026-12-13 | run_fa6bf5、PR 待回填 · 8d 倒装、语序和词汇变体探针。 |
| run_9c1a79-R27 | open | quick | data/grammar/new-drills/coverage-preposition-8d.json:761–770（adv-position-long-place-time） | 干扰项 est aujourd'hui passé 在新闻语体中有争议，可换干扰项或在 claim 注明语体。 | run_9c1a79、PR #59 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（adverb），数据待 quick 清。 |
| run_9c1a79-R28 | open | quick | data/grammar/enrich/b1.json（il veut bien rester ici 注释） | vouloir bien 是固定表达（乐意），注释「bien 随所修饰动词改变位置」易误导。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R29 | open | quick | mots-confondus 旧改错题（La nouvelle comptable … je l'aime） | r 只收 aime bien，按 D-aimer-scale aime beaucoup 也可能成立，需补 r 或加 h 限定。 | run_9c1a79、PR #59 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（aimer），数据待 quick 清。 |
| run_9c1a79-R33 | open | quick | adverbes gaîment / gaiment 新例句及两道 1990 正字法辨认题 | recognize 例句与题干偏元语言讲解腔，自然度可再优化。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R34 | open | quick | data/grammar/new-drills/coverage-preposition-8d.json:85,87；data/grammar/enrich/b1.json:11459,11480；data/grammar/enrich/a1-a2.json:17679 | 「très 不能修饰动词，须用 beaucoup」类错因带排他口吻，建议改为「本题用 beaucoup，vraiment、bien 等也可」。 | run_9c1a79、PR #59 | 2026-12-13 | — |
| run_9c1a79-R20 | fixed | quick | output/pr-draft-8d.md（未入库） | PR 草稿（output/pr-draft-8d.md，未入库）的 drop 描述：第 3 条题型误写、百分比分母未写清。 | run_9c1a79、PR #59 | 2026-12-13 | PR #59 描述已按最终数据修正（2026-12-13） |
| run_9c1a79-R30 | fixed | quick | output/pr-draft-8d.md（未入库） | PR 草稿截图说明的练习计数仍为首版提交 f16e4873 的数字（124→145、158→168）。 | run_9c1a79、PR #59 | 2026-12-13 | PR #59 描述已按最终数据修正（2026-12-13） |
| run_5d5b36-T1-1 | open | quick | data/grammar/matrices.json（mat-subj-ind） | 正误卡把 Je ne pense pas qu'il a raison 直接判错，与 subj-indicatif D1（否定看法动词按立场分式，直陈也可）口径不一致；同一根因，小批 3b 硬约束不改 matrices.json。 | run_5d5b36、PR #61 | 2026-12-13 | — |
| run_5d5b36-T1-2 | open | t123 | src/lib/grammar-sprint.ts（gs-58、gs-75、gs-102） | gs-58（Croyez-vous… suffise，干扰项 suffit）、gs-75（la seule… fasse，干扰项 fait）把合法变体当错项；gs-102 判罚 après que + 虚拟式且缺规范书面语线索。同一根因，小批 3b 不改 src 业务逻辑。 | run_5d5b36、PR #61 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（question-opinion、superlative、after），数据待 quick 清。 |
| run_5d5b36-T1-3 | open | t123 | src/lib/grammar-discourse.ts（si2、sp2、ss2、ss4） | ss2（il semble que 判 peut 为错）、ss4（le seul 判 peut 为错），si2 / sp2 语式提示比 3b 口径更紧。同一根因，小批 3b 不改 src 业务逻辑。 | run_5d5b36、PR #61 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（certainty、seems、superlative），数据待 quick 清。si2、ss2、ss4 命中，sp2 语式提示仍需人工核对。 |
| run_5d5b36-T1-4 | open | quick | data/grammar/drills.json、data/grammar/enrich/b1.json（subjonctif#subj-apres-que） | 改错题「Après que le conférencier ait terminé…」h 为空，判罚虚拟式却缺规范书面语可见线索，与 3a ant-apres-que-ind、3b D2 口径不一致。同一根因，小批 3b 不改 subjonctif 题库。 | run_5d5b36、PR #61 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（after、evidence），数据待 quick 清。 |
| run_5d5b36-R9 | open | quick | data/grammar/new-drills/coverage-3b.json SI 第 28 题；data/grammar/coverage/subj-indicatif.json si-nier-contester-que | nier que 错因写「须用虚拟式」，Grevisse 记载强调事实时可用直陈，需改为倾向性表述。 | run_5d5b36、PR #61 | 2026-12-13 | — |
| run_5d5b36-R10 | open | quick | data/grammar/new-drills/coverage-3b.json:41 | 错因「Même si 总是接直陈式」措辞绝对化。 | run_5d5b36、PR #61 | 2026-12-13 | — |
| run_5d5b36-R11 | open | quick | data/grammar/new-drills/coverage-3b.json SI 第 58 题 | de manière que 题干扰项 pourront 在结果义下边缘合法，需换干扰项或加语境锚。 | run_5d5b36、PR #61 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（purpose），数据待 quick 清。 |
| run_5d5b36-R12 | open | quick | data/grammar/enrich/b2.json sp-agreement-exceptions；coverage-3b.json SP 第 40 题 | 例句 qu'il ait vraiment pu 的省略不定式存疑，pu 练不到配合边界。 | run_5d5b36、PR #61 | 2026-12-13 | — |
| run_5d5b36-R13 | fixed | quick | output/pr-draft-3b.md（未入库）:8-9、68；SI D1 | PR 草稿把 calendrier 替代题误称为原句正确改错题；drop 降幅分母不对。 | run_5d5b36、PR #61 | 2026-12-13 | PR #61 描述已按旧题数改正降幅（SI 3/86≈3.5%、SP 2/78≈2.6%），calendrier 题按选择题描述（2026-12-13） |
| run_5d5b36-R14 | open | quick | data/grammar/enrich/b2.json mood-dual-meaning | entendre que 表「听见」接直陈不是常用搭配，示例宜换成「听说 / 理解为」等常用义。 | run_5d5b36、PR #61 | 2026-12-13 | — |
| run_5d5b36-R15 | fixed | t123 | scripts/grammar/coverage.test.ts（3b 测试块） | 断言拿 d.a 验 d.a，查不出键入题多收或少收；与 run_3e3b25-R18、run_9c1a79-R23 同类，宜一并设计独立的答案集校验。 | run_5d5b36、PR #61 | 2026-12-13 | run_fa6bf5、PR 待回填 · 3b 语式交替、独立样本及 AST 自证扫描。 |
| run_5d5b36-R16 | open | quick | data/grammar/new-drills/coverage-3b.json:428、:1224、:1144 | 否定看法原句正确改错题（Il ne pense pas que cette erreur {est}…、…{a déjà envoyé}…、Luc ne trouve pas que…{est}…）后半句写主语本人看法，不是说话人保留事实的线索。 | run_5d5b36、PR #61 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（negative-opinion），数据待 quick 清。 |
| run_5d5b36-R17 | open | quick | data/grammar/new-drills/coverage-3b.json:1450–1458 | 干扰项 ne l'ait plus pu joindre 在文学 / 仿古文体有用例，题面缺日常语域线索。 | run_5d5b36、PR #61 | 2026-12-13 | — |
| run_5d5b36-R18 | open | quick | scripts/grammar/coverage.test.ts:2620–2622、:2912（合并 main 后行号）；PR 描述 | 本批自写测试题量上限 SI 85→120、合计 150→200，超出定稿 §4 的 SI 60–85；PR 已写明理由（185 ≤ 200 拆批线），上限是否回收待定。 | run_5d5b36、PR #61 | 2026-12-13 | run_fa6bf5、PR 待回填 · 已锁定现有题量，是否回收上限待定。 |
| run_5d5b36-R19 | open | quick | data/grammar/new-drills/coverage-3b.json:1107–1115 | Du fait que le dossier [est] complet dès aujourd'hui… 干扰项 sera 在「今天稍后齐备」读法下有争议。 | run_5d5b36、PR #61 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（scheduled），数据待 quick 清。 |
| run_5d5b36-R20 | open | quick | data/grammar/enrich/b2.json:3705–3707（subj-indicatif 例句） | il n'est pas sûr qu'elle a vraiment refusé 中译「他并不认为」偏强，且 il 人称 / 无人称有歧义。 | run_5d5b36、PR #61 | 2026-12-13 | — |
| run_08c8d1-R7 | open | quick | data/grammar/new-drills/coverage-pronoun-5b.json（l'insecte contre qui）；coverage/relatifs-composes.json D9 | l'insecte contre qui 作错项，但 D9 改述把普通动物也纳入，裁决表述与题目口径不完全一致。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R8 | fixed | quick | scripts/grammar/coverage.test.ts（pronoun-5b 块合法变体守卫） | 5b 合法变体守卫测试覆盖面窄，按关键词或固定句取样。 | run_08c8d1、PR #63 | 2026-12-13 | run_fa6bf5、PR 待回填 · 5b 指人介词与关系代词变体探针。 |
| run_08c8d1-R9 | open | quick | coverage-pronoun-5b.json / 旧题 Le quai d'où part le train；D17 | où 作错项有争议，D17 归属写法需理清。 | run_08c8d1、PR #63 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（origin），数据待 quick 清。 |
| run_08c8d1-R10 | open | quick | relatifs-composes 旧题 concours où participent / assemblée où | où 作错项可争议，需加语境锚或换干扰项。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R11 | open | quick | coverage-pronoun-5b.json：un des rares films qui m'a surpris | 单数一致缺语境支撑。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R12 | open | quick | coverage-pronoun-5b.json：la région où ils partent s'installer | d'où 读法可能成立。 | run_08c8d1、PR #63 | 2026-12-13 | run_fa6bf5、PR 待回填 · 门禁已覆盖（origin），数据待 quick 清。 |
| run_08c8d1-R13 | open | quick | data/grammar/coverage/relatifs.json D12；enrich/b1.json 分组「边界与结构辨析」 | 新分组未在 D12 写明设立理由。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R14 | open | quick | data/grammar/coverage/relatifs.json D14 | cross 计数写 8 条，按 topic 去重实为 9 条。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R15 | open | quick | src/lib/grammar-discourse.ts（rcf1、rcf2） | 语篇层关系代词提示用了「绝不」「一律」绝对措辞，小批 5b 不碰 src。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R16 | open | quick | data/grammar/coverage/relatifs-composes.json:684–693；coverage-pronoun-5b.json:1111–1114 | se passer 个人式 ce qui se passe 只出现在例句和解析中，没有题直接呈现，可把 ce qu'il se passe 正误题改为两式对照题。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R17 | open | quick | coverage-pronoun-5b.json:~554（rel-restrictive-position） | 无逗号限定从句答案写「仅部分考生通过」，把限定范围说成实际通过比例，宜改为「按通过笔试这一条件界定获邀者」。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R18 | open | quick | scripts/grammar/coverage.test.ts（pronoun-5b 块题量区间）；PR 描述 | 本批自写断言把每点题量区间从 50–75 放宽到 50–100，超出定稿区间，理由已写入 PR 描述。 | run_08c8d1、PR #63 | 2026-12-13 | run_fa6bf5、PR 待回填 · 已锁定现有题量，是否回收上限待定。 |
| run_08c8d1-R19 | open | quick | relatifs-composes rc-rien-quoi | 泛指先行词+quoi、quelque chose de+形容词、avoir de quoi+不定式、介词+qui/quoi+不定式仍在同一规则，建议拆分。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R20 | open | quick | data/grammar/coverage/relatifs.json:1509–1522（rel-que-measure-duration） | claim 列出 peser，但没有对应例句和题。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R21 | open | quick | relatifs-composes g=rc-noun-inversion（Les principes sur lesquels s'appuie cette charte） | 选择题考 sur lesquels 与 sur qui 的区别，没有考名词主语后置的识别。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_08c8d1-R22 | open | quick | coverage-pronoun-5b.json procès-verbal 题 | 错项 après lequel 存在边缘读法。 | run_08c8d1、PR #63 | 2026-12-13 | — |
| run_e2029f-R8 | open | quick | data/grammar/enrich/a1-a2.json pronominaux 讲义（泛指无主语保留 se 的表述） | 「泛指无主语才保留 se」表述易误读，需改为不排他的说法。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R9 | open | quick | scripts/grammar/coverage.test.ts（5d 测试块）；data/grammar/new-drills/coverage-pronominaux-passif-5d.json 改错题分布 | D18 / D7 相关测试断言可加严；改错题中原句正确（r: []）比例偏高。 | run_e2029f、PR #64 | 2026-12-14 | run_fa6bf5、PR 待回填 · 已加选项守卫与改错比例预算，既有分布偏高和 D18 / D7 细节待复核。 |
| run_e2029f-R10 | open | quick | pronominaux#pron-body-def 例句 | s'est blessé sa jambe 属标记性用法，作例句需加说明或替换。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R11 | open | quick | pronominaux 例句 se sont plu à Lyon | 中译偏离首读（se plaire 的「喜欢待在某地」义）。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R12 | open | quick | pronominaux 干扰项 couche | 错因说法偏强。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R13 | open | quick | passif-autres suivi par / de 题 | 只靠 h 提示排除 de，题面缺区分线索。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R14 | open | quick | data/grammar/coverage/pronominaux.json、passif-autres.json refs | 两份清单的 refs 全部标 unchecked，待核对参考书章节或网页。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R18 | open | quick | son passeport 键入题 | le 也可接受，靠 h 锁定答案。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R19 | open | quick | se rappeler à moi 题错因 | 错因未提 se rappeler à qqn 的另一义（让人想起自己）。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R20 | fixed | quick | output/pr-draft-5d.md（未入库）「## 遗留问题（非阻塞）」 | PR 草稿该节写「无」，与本批遗留不符。 | run_e2029f、PR #64 | 2026-12-14 | PR #64 描述已逐条补写 16 条遗留（2026-12-14） |
| run_e2029f-R21 | open | quick | se laisser convaincre par 题 | 挂到 par / de 选择考点，但作答片段不考介词，属弱挂。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R22 | open | quick | laisse les enfants {se reposer} 改错题 | 原句正确，学习者按 D15 省 se 改成 reposer 会被判错。 | run_e2029f、PR #64 | 2026-12-14 | run_fa6bf5、PR 待回填 · 门禁已覆盖（causative），数据待 quick 清。 |
| run_e2029f-R23 | open | quick | data/grammar/new-drills/coverage-pronominaux-passif-5d.json:1269（par cartons de six 题） | 译文「六瓶一箱」额外假定瓶装，建议写「每箱六件」。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R24 | open | quick | data/grammar/coverage/passif-autres.json:766 pa-neutral-change-vs-pronominal-passive | 例句后半用邻居相互问候，对照不够直接，可换挂护理规程被动例句。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R25 | open | quick | data/grammar/coverage/passif-autres.json:1267（pa-literary-passive-variants 名词化题）；enrich/b2.json:15663 补丁 | 标题 La publication du rapport annuel est prévue en mai 本身含 être + 分词，讲名词化替代被动时易混淆。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_e2029f-R26 | open | quick | data/grammar/new-drills/coverage-pronominaux-passif-5d.json:1343（cambrioleur se faire 改写题） | h 已给出 Le cambrioleur s'est…，判断量偏小。 | run_e2029f、PR #64 | 2026-12-14 | — |
| run_384b45-R3 | open | quick | src/store/grammar-skip.ts editedSkips | 自有题只改标点时没有补写新句面的 legacyDrillId，旧客户端不再跳过这道题。 | run_384b45、PR #66 | 2026-12-14 | — |
| run_384b45-R4 | open | t123 | src/lib/drill-id.ts drillId | 缓存的 atlas 是旧版（无 id）时，skipDrill 对内置题写入 content id，旧客户端不认。 | run_384b45、PR #66 | 2026-12-14 | — |
| run_384b45-R5 | open | t123 | src/sync/merge.ts:482 | gramSkip 合并按字典序截到 5000 条，达到上限时丢的是字典序末尾的键而非最旧的键（按时间淘汰需记录时间，涉及数据格式）。 | run_384b45、PR #66 | 2026-12-14 | — |
| run_384b45-R6 | open | quick | scripts/grammar/auto-examples.ts restore | restore 遇到 c/o 以外的自动题会抛错。 | run_384b45、PR #66 | 2026-12-14 | — |
| run_384b45-R7 | open | quick | src/lib/drill-id.ts:11 | markPunctuation 的单引号配对正则是贪婪匹配，ASCII 引号加省音空格组合时身份会漂移（全库目前 0 例）。 | run_384b45、PR #66 | 2026-12-14 | — |
| run_384b45-R8 | open | t123 | scripts/grammar/drill-ledger.ts:80-103、check-progress-ids.ts:62 | 曾作为别名目标的题，在 append-only 台账下无法再退役。 | run_384b45、PR #66 | 2026-12-14 | — |
| run_384b45-R9 | open | quick | src/lib/expressions-more.ts:150 | 带程度副词的变体（ma très haute considération、ma considération très distinguée）判 wrong，和已收录的 plus haute 口径略不一致。 | run_384b45、PR #66 | 2026-12-14 | — |
| run_384b45-R10 | open | quick | present、negation×2、passe-compose、futur 既有自动题 | 另 5 道自动题缺标点前空格（同 pr53-R6），可按新台账机制保留原 ID 补空格。 | run_384b45、PR #66 | 2026-12-14 | run_fa6bf5、PR 待回填 · 门禁已覆盖（punctuation），数据待 quick 清。 |
| run_384b45-R11 | open | t123 | src/store/types.ts:508 hasAnyProgress；跨标签合并 | hasAnyProgress 字段清单不含 gramSkip；跨标签合并可能不带回本标签的 skip（后者未复核）。 | run_384b45、PR #66 | 2026-12-14 | — |
| run_384b45-R12 | open | t123 | src/lib/communication-schema.ts:18 | 交际内置短语 id 按位置序号生成，插入或调序会错配进度键（未深入证实）。 | run_384b45、PR #66 | 2026-12-14 | — |
| run_fa6bf5-R1 | open | t123 | data/grammar/checks/rules.json（advisory 字段）；scripts/grammar/clauses.ts、compounds.ts、lexicon.ts、variants.ts | 含 R4。superlative、future、ne、agreement 四条规则在自然句上仍给出不合法形式（* 为误报形式，方括号为空格）。superlative：① 强调句「c'est + 介词 + 最高级 + que」，C'est dans le meilleur restaurant que nous [mangeons]. → *mangions；② 日期强调句，C'est le premier septembre que nous [perdons]. → *perdions；③ où 从句的动词不在索引或与形容词、名词同形，Le seul pays où la crise dure [est] pauvre. → *soit，Le seul quartier où ma sœur seconde [est] ici. → *soit；④ que 从句有歧义，C'est la seule preuve qu'il [sait] faire. → sache。agreement：① 形容词与不定式同形，Je [suis rentré] fier de moi. → *suis rentrée；② 介词短语后接表语，Je [suis rentré] dans le noir inquiet. → *suis rentrée；③ 分词与现在时同形，Il m'a rejoint, alors je [suis parti]. 和 Rejoint par Paul, je [suis parti]. → *suis partie；④ m'y a、t'y a + 分词，Je [suis parti] à Lyon, mon père m'y a suivi. → *suis partie；⑤ celui、celle 等已显示性别，Je suis celle qui travaille, donc je [suis partie]. → *suis parti；⑥ Nous, on + 分词，Nous, on est venues, alors nous [sommes restées]. → *sommes restés。future（与 agreement 共用性别判断）：Quand je [rentrerai] dans le noir effrayée, je dormirai. → *serai rentré。ne：本轮没有新的误报句，因同样依赖从句和主语判断一并降级。 | run_fa6bf5、PR 待回填 | 2026-12-15 | 主类型 N 检查脚本边界；已降级为只提醒，未根治。恢复拦截需要题目数据写明先行词、从句边界、主语性数和助动词，或换用经过验证的法语句法分析器和完整词性词库，再用独立标注的自然句测出误报率并达到事先定好的门槛。 |
