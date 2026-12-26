import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import type { GrammarData, GrammarRule, GrammarRuleSection } from "../../src/lib/grammar.ts";
import { contentChars, displayLeaves, sameJson, shownNumbers, verifySourceSpanReversibility } from "./reversibility.ts";
import { checkSections, projectRuleText } from "./sections.ts";
import { frenchOnly, ruleContract, STRUCTURE_SKIP, structureRuleText, structureRuleTextWithSpans, type LeafSpan } from "./structure-rules.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const data: GrammarData = JSON.parse(readFileSync(resolve(ROOT, "public/atlas/grammar.json"), "utf8"));
const rule = (id: string): GrammarRule => {
  const [p, i] = id.split("#r");
  const r = data.points.find((x) => x.id === p)?.rules[Number(i)];
  assert.ok(r, id);
  return r;
};
/** The rules whose lead + sections are hand-written (an enrichment): none in the live atlas after Batch 6; interrogation#r1 is tested via its frozen fixture. */
const HAND_WRITTEN = new Set<string>();
/** Every rule of the atlas whose structure is derived from its text. */
const derived = data.points.flatMap((p) => p.rules.flatMap((r, i) => (r.sections && !HAND_WRITTEN.has(`${p.id}#r${i}`) ? [{ id: `${p.id}#r${i}`, r }] : [])));
const blocksOf = (sections: readonly GrammarRuleSection[] | undefined) => (sections ?? []).flatMap((s) => s.blocks);
/**
 * Two rule texts of present before it became a tiered point (its rules are now short ones, by id): kept here so that
 * the compiler is still checked on a long ①–⑤ rule and on a rule with wrong forms.
 */
const OLD_PRESENT_R0 = "-er 结尾的动词是第一组，占法语动词的九成：① 基本变位：去掉不定式的 -er 得到词干，再加 -e、-es、-e、-ons、-ez、-ent。je、tu、il、ils 四个形式读音相同（-e、-es、-ent 都不发音），只有 nous、vous 听得出来。元音开头的动词前 je 省音：j'aime、j'habite。aller 虽以 -er 结尾，却是不规则动词。② -ger / -cer：为了保住 [ʒ]、[s] 的读音，nous 形式在 -ons 前写 -geons、-çons：nous mang{v:eons}、nous commen{v:çons}、nous voyageons。③ -yer：-oyer、-uyer 在不发音词尾前 y 变 i：j'envoie、il nettoie、tu essuies；-ayer 两种都可以：je paie / je paye。④ -eler / -eter：appeler、jeter（及派生词 rappeler、rejeter）双写辅音：j'appelle、je jette；acheter、geler、peler、modeler 改加重音：j'achète、il gèle。1990 年正字法允许除 appeler、jeter 家族外一律写 è（j'étiquète），两种写法都接受。⑤ é + 辅音 + er：espérer、préférer、répéter 在不发音词尾前 é 变 è：j'espère、ils préfèrent。\n②—⑤ 的规律相同：变化只发生在 je、tu、il、ils 四个「词尾不发音」的形式（③④⑤）或 nous 形式（②），另外两个人称保持不定式词干：nous appelons、vous espérez。";
const OLD_PRESENT_R1 = "第二组动词以 -ir 结尾、现在分词是 -issant（finir、choisir、réussir、grandir、réfléchir、obéir、remplir）：① 变位：单数加 -is、-is、-it，复数在词干后插入 -iss-：nous fin{v:issons}、ils fin{v:issent}。② 怎么认：现在分词是 -issant（finissant），或者 nous 形式是 -issons；很多是由形容词变来的「变得……」：grandir（grand）、rougir（rouge）、vieillir（vieux）。③ 两个不属于第二组的 -ir 家族，必须分开：partir、sortir、dormir、servir、mentir、sentir（单数去掉词干最后的辅音：je pars、je dors、je sers，复数恢复：nous partons、ils servent），以及 ouvrir、offrir、couvrir、découvrir、souffrir、cueillir（照 -er 动词的词尾变：j'ouvre、tu offres、il souffre）。venir、tenir 也是第三组。④ 常见错误就是把 -iss- 加到它们身上：*nous partissons、*ils dormissent 都不存在。";
/**
 * Four rule texts from tense-a points before they became tiered (frozen verbatim from baseline c37776d9): kept so
 * the compiler stays tested on bare « ↔ » pairs, « —— » + wrong forms, two step groups and long one-line splits.
 */
const OLD_PASSE_COMPOSE_R1 = "用 {v:être} 作助动词的有两类：① 约 17 个表示位置移动或状态变化、本身不带直接宾语的动词，可以成对记：aller / venir、arriver / partir、entrer / sortir、monter / descendre、naître / mourir、rester、tomber、retourner、passer，以及派生词 devenir、revenir、rentrer（还有 repartir、ressortir、intervenir、parvenir）。注意：prévenir、subvenir、contrevenir 虽然带 -venir，却用 avoir：J'ai prévenu mes parents；convenir 要按意思分：convenir à qqn（合适、中意）用 avoir（Cette date m'a convenu），convenir de qqch（商定）在规范书面语里用 être 并配合（Nous sommes convenus d'une date，日常也见 avoir）。② 所有代词式动词（se lever、se promener、s'en aller…）。③ 头号边界：sortir、monter、descendre、rentrer、retourner、passer 不带直接宾语、表示主语自己的位移时用 être；一旦带直接宾语，意思变成「把某物拿出去 / 搬上去 / 拿进来 / 翻过来」或「度过、通过（考试）」，立即改用 avoir，过去分词也不再和主语配合：Elle {v:est sortie} ↔ Elle {v:a sorti} son vélo；Nous sommes passés chez lui ↔ Nous avons passé un examen。④ 表示移动方式而非方向的动词（marcher、courir、sauter、voyager、nager）一律用 avoir。\n其他动词一律用 avoir。";
const OLD_IMPERATIF_R2 = "肯定命令式里，宾语代词放在动词后面，用连字符连接：① me、te 在末尾变成重读形式 {c:moi}、{c:toi}：Regarde-moi、Assieds-toi。② 两个代词连用时，顺序是：动词 – 直接宾语（le / la / les）– 间接宾语（moi / toi / lui / nous / vous / leur）– y – en：Donne-le-moi、Donnez-les-leur。③ moi、toi 后面紧跟 en 时省音成 m'、t'，用撇号连接（几乎只出现在 + en 的组合里；+ y 的 m'y、t'y 极少用）：Donne-{c:m'en} !、Va-{c:t'en} !、Occupe-t'en !——绝不说 *Donne-moi-en。④ 代动词同理：Lève-toi、Dépêchons-nous、Allez-vous-en !。";
const OLD_PC_IMPARFAIT_R3 = "提示词能帮你快速判断：soudain、tout à coup、un jour、ce jour-là、à ce moment-là、trois fois 多带复合过去时；d'habitude、tous les jours、souvent、autrefois、à cette époque、chaque été 多带未完成过去时。但提示词只是倾向，最终还是看说话人把动作当「事件」还是「背景」：Il m'a souvent aidé 用复合过去时也对，表示把多次帮助当作一段已经结束的经历来总结。";
const OLD_PC_IMPARFAIT_R4 = "两个时态还有几种常考的特殊用法。未完成过去时：① Et {k:si} + 未完成过去时的问句，用来提建议（我们……怎么样？）；② 「一点点条件 + 未完成过去时」表示「差一点就……」（实际没有发生）；③ 礼貌：Je voulais vous demander…。\n复合过去时：① 动作已经结束、结果影响到现在（J'ai trop mangé → 现在肚子疼）；② {k:si} + 复合过去时表示一个已经完成的条件，主句用现在时、将来时或命令式。";
/**
 * Two rule texts from tense-b1 points before they became tiered (frozen verbatim from baseline 3028acb2): kept so
 * the compiler stays tested on an in-sentence circled-number cross-reference (« 不要和 ③ 混为一谈 ») and a long one-line split.
 */
const OLD_CONDITIONNEL_R1 = "条件式现在时最常见的用法：① 礼貌与缓和：把 vouloir、pouvoir、aimer、avoir 放进条件式，请求显得委婉（Je {v:voudrais}…、Pourriez-vous… ?、Auriez-vous l'heure ?），比直陈式 Je veux…、Avez-vous… ? 客气得多。② 建议和劝告：tu devrais、vous pourriez。③ 假设的结果：{k:si} + 未完成过去时，主句用条件式现在时，表示现在不真实或不太可能的事；si 后面本身绝不用条件式。④ 过去中的将来：主句是过去时，从句里「将会发生」的事用条件式现在时（Il a dit qu'il viendrait）。这里没有任何假设，只是把将来时搬进过去的视角，不要和 ③ 混为一谈。";
const OLD_COND_INCERTAIN_R2 = "同一个消息，用直陈式表示已经确认的事实，用条件式表示有所保留。新闻里常配合消息来源：{p:selon}、{p:d'après} + 来源，或 de source policière、selon nos informations 等。一个来源标记就够了，切忌叠床架屋：il paraît que、on dit que 本身已经表示「听说」，后面一般用直陈式；不要写成 *Selon X, il paraît que… 再加条件式。";
/**
 * Two rule texts from tense-b2 points before they became tiered (frozen verbatim from baseline b2b392e1): kept so
 * the compiler stays tested on long one-line sentence splits and an embedded half-width « ? » (« Crois-tu que… ? »).
 */
const OLD_INFINITIF_R4 = "感知动词（voir、entendre、regarder、écouter、sentir）+ 不定式。运动动词（aller、venir、sortir、monter、descendre、passer）直接 + 不定式表示目的。faire / laisser + 不定式。croire、penser、estimer 主语相同时可以直接 + 不定式（书面）。不定式还可以当主语，或在说明书、告示里代替命令式。";
const OLD_SUBJ_INDICATIF_R2 = "penser、croire、être sûr、trouver、il me semble 这类看法动词，肯定时接直陈式；用于否定（je ne pense pas que）或主谓倒装的疑问（Crois-tu que… ?）时，说话人不再确认这件事，从句通常改用虚拟式。用 est-ce que 或语调提问时两种都可以。反过来，douter 被否定（je ne doute pas que）时也可以用直陈式。";
/**
 * Seven rule texts from determiner (Batch 4) points before they became tiered (frozen verbatim from baseline 852004b6):
 * kept so the compiler stays tested on ①–⑤ lists, « —— » + wrong forms, Ⓐ/Ⓑ sections, contrast pairs and golden shapes.
 */
const OLD_CONTRACTION_R0 = "介词 {p:à}（去、在、给）后面跟定冠词时：① 必须缩合：à + le → {p:au}，à + les → {p:aux}（复数名词哪怕以元音开头也缩合：aux enfants）。② 不缩合：à + la → à la，à + l' → à l'（元音或哑音 h 开头先省音成 l'，于是不再缩合：à l'hôpital、à l'hôtel）。③ 嘘音 h 不省音，所以照样缩合：au héros、au hasard、aux Halles。④ 带冠词的地名同样缩合：Le Caire → aller au Caire，Le Havre → au Havre，Le Mans → au Mans；国名 le Japon → au Japon，les États-Unis → aux États-Unis。⑤ 只缩冠词，不缩代词：动词不定式前的 le / les 是直接宾语代词，和 à 永远分开写：J'hésite à les déranger，绝不说 *aux déranger。判断方法：le / les 后面紧跟动词原形 → 代词 → 不缩合。";
const OLD_CONTRACTION_R1 = "介词 {p:de}（……的、从……、关于……）后面跟定冠词：① 必须缩合：de + le → {p:du}，de + les → {p:des}；de + la、de + l' 不变。② 不定式前的代词不缩合——这是 B1、B2 头号易错点：venir de、essayer de、avoir peur de、refuser de 后面接 le / les + 动词原形时，le / les 是宾语代词，必须写开：Je viens de le voir（我刚见过他），绝不写 *du voir；J'ai peur de les perdre，绝不写 *des perdre。③ 地名、人名：带冠词的地名缩合（revenir du Caire、du Havre、des États-Unis）；画家的绰号带冠词，也缩合（un tableau du Titien、du Caravage）；但冠词是姓氏本身的一部分时，大写、不缩合：un roman de Le Clézio、les jardins de Le Nôtre；阴性 La 本来就不缩合：les fables de La Fontaine。④ des 的两个来源：de + les（le livre des étudiants = 那些学生的书）和不定冠词复数（J'ai des amis = 我有一些朋友），形式相同，前者可换成单数 du / de la，后者换成单数 un / une。";
const OLD_ART_GENDER_R0 = "冠词是名词阴阳性最直接的标志，也决定了名词所指的范围：① 四个基本形式：阳性单数用不定冠词 {a:un}、定冠词 {a:le}；阴性单数用 {a:une}、{a:la}；复数不分阴阳：des、les。② 不定 vs 定：不定冠词引出第一次提到的、听话人还不知道的「某个」；定冠词指双方都知道的「这个」，或者泛指一整类事物（J'aime les chats = 我喜欢猫这种动物）。同一个东西第一次说 un，再提到就换 le。③ 省音与连诵：名词以元音或哑音 h 开头时，le、la 都省音成 {a:l'}（l'arbre、l'école、l'hôtel），复数 les 和后面的词连诵 [z]：les hôtels [lezotɛl]。这时冠词看不出阴阳性，必须另外用 un / une 记。④ 嘘音 h 是例外：h 虽然不发音，却像辅音一样「挡住」前面的词——不省音、不连诵：le héros、la hausse、le hasard、la honte、le haricot、les haricots [le aʁiko]、en haut [ɑ̃ o]。词典里嘘音 h 的词前通常标 * 或 ʼ。⑤ 同形异义词：少数名词阴阳不同意思就不同，冠词一换整句意思就变：un livre 书 / une livre 磅，un tour 一圈 / une tour 塔，un poste 职位 / la poste 邮局，un mode 方式 / la mode 时尚，un critique 评论家 / une critique 批评，un mémoire 学位论文 / la mémoire 记忆。";
const OLD_ART_GENDER_R1 = "词尾能帮助判断大约八成名词的阴阳性，但高频例外必须单独背：① 多为阴性的词尾：-tion / -sion（une nation、une décision）、-té（une liberté）、-ure（une voiture）、-ette（une baguette）、-ence / -ance（une différence）、-ie（une boulangerie）、-ade（une salade）、-esse（une jeunesse）、-ée（une idée）。② 多为阳性的词尾：-ment（un moment）、-age（un fromage）、-eau（un bateau）、-isme（le tourisme）、-oir（un miroir、le couloir）、-et（un billet）、-al（un journal）、-phone（le téléphone）、-scope（le microscope）。③ -age 的六个阴性例外：{a:la} plage、{a:la} page、{a:l'}image、la nage、la cage、la rage——其余 -age 几乎都是阳性（le garage、le voyage、le message）。④ 以 -e 结尾却是阳性的高频词：-isme、-phone、-scope 全部阳性；来自希腊语的 -ème / -amme 也是阳性：{a:le} problème、{a:le} système、le thème、le poème、le programme；-ée 结尾的 le musée、le lycée 也是阳性。另外 -ment（以 -t 结尾，不属于 -e 词尾）除 la jument（母马）外也全是阳性。⑤ 其他易错对：-tion / -sion 除极少数（如 un bastion）外几乎全为阴性，但只以 -ion 结尾的 un avion、un camion、un million 是阳性；-eur 表抽象多为阴性（la peur、la couleur、la fleur），但 le bonheur、le malheur、l'honneur (m.)、le cœur 是阳性；-té 有 l'été (m.)、le côté、le comité；-eau 有 l'eau (f.)、la peau。";
const OLD_ADJ_AGREE_R2 = "beau、nouveau、vieux、fou、mou 这五个形容词，放在以元音或哑音 h 开头的阳性单数名词前时，为了连读改用特殊形式：① 五个形式：{a:bel}、{a:nouvel}、{a:vieil}、{a:fol}、{a:mol}（读音和阴性 belle、nouvelle、vieille、folle、molle 相同）：un bel arbre、un nouvel ami、un vieil homme；fol、mol 主要见于书面：un fol espoir、un mol oreiller。② 只看紧挨着的下一个词：un bel homme，但 un beau grand homme（下一个词 grand 是辅音）；嘘音 h 算辅音，所以 un beau héros、un vieux héros，不说 *un bel héros。③ 只限阳性单数、放在名词前：复数恢复 beaux、nouveaux、vieux（de beaux arbres）；形容词放在名词后或作表语时也用普通形式：un homme beau、Cet arbre est beau。";
const OLD_PARTITIF_R1 = "两种情况下部分冠词和不定冠词（un、une、des）变成 {p:de}（元音前 d'）。Ⓐ 否定：先看否定「否掉了什么」，形成四句对比链——① 绝对否定，数量归零：ne … pas / plus / jamais + de（Je ne bois pas de café）；② 否定的是一个特指对象：定冠词本来就不表数量，保留不变（Je ne bois pas le café que tu as préparé）；③ 动词是 être，否定的是「归类」而不是数量：保留原冠词（Ce n'est pas du café, c'est du thé）；④ 形式上有 ne 却没有把数量归零——限制 {k:ne} … {k:que}（Je ne bois que du café）和对比否定 pas … mais（Je ne bois pas du thé, mais du café）——部分冠词保留。\nⒷ 数量词之后：beaucoup de、trop de、peu de、assez de、un peu de、un kilo de、une bouteille de。这个 de 只是「数量 / 否定标记」，名词前不再加冠词。例外：bien（= beaucoup）后接 du / de la / des，la plupart 后接 des（固定说法 la plupart du temps），都保留冠词：bien du courage、bien des gens、la plupart des étudiants。";
const OLD_ADJ_PLACE_R2 = "放在前面多是引申义，放在后面是本义：un grand homme（伟人）/ un homme grand（高个子）；un ancien collègue（以前的同事）/ un meuble ancien（古老的家具）；ma propre chambre（我自己的房间）/ une chambre propre（干净的房间）；un pauvre homme（可怜的人）/ un homme pauvre（穷人）；la seule solution（唯一的办法）/ une femme seule（独自一人的女人）；mon cher ami（亲爱的）/ un livre cher（贵的）；un curieux voisin（奇怪的）/ un voisin curieux（好奇的）。";
/**
 * Two rule texts from pronoun (Batch 5) points before they became tiered (frozen verbatim from baseline c79c87e6):
 * kept so the compiler stays tested on « *… » wrong forms inside ①–③ rules and « —— » splitting two example lists.
 */
const OLD_POSS_DEM_R0 = "主有形容词放在名词前，性数跟着「被拥有的东西」走，和拥有者是男是女无关：sa sœur 可以是「他的姐姐」，也可以是「她的姐姐」，因为 sœur 是阴性。拥有者只决定人称（我的 mon、你的 ton、他 / 她的 son、我们的 notre、你们的 votre、他们的 leur）。① 读音规则：紧跟在后面的词以元音或哑音 h 开头时，阴性单数的 ma、ta、sa 强制换成 {a:mon}、{a:ton}、{a:son}：mon amie、ton idée、son histoire。看的是紧跟的那个词，所以 mon ancienne école（ancienne 元音开头），但 ma nouvelle école。嘘音 h 不连诵，照常用 ma / sa：ma honte、sa hausse。② leur 只有单复两种：{a:leur} + 单数名词，{a:leurs} + 复数名词；它不分阴阳，永远没有 *leure、*leures。③ 身体部位：归属已经由主语或代词说清楚时，法语用定冠词而不用主有形容词：J'ai mal à la tête、Il lève la main、Elle s'est cassé le bras；只有加了修饰语或可能产生歧义时才用主有形容词（Il a levé sa main blessée）。";
const OLD_TONIQUES_R3 = "两类「à + 人」不用间接宾语代词 lui / leur（放在动词前），而必须用 {p:à} + 重读代词（放在动词后）：① être à 表示归属：Ce livre est à moi、C'est à eux。② 一批动词的「à + 人」不能变成 lui / leur：penser à、songer à、tenir à、faire attention à、s'intéresser à、s'habituer à、se fier à、avoir affaire à——Je pense à elle（不说 *Je lui pense）、Il tient à eux、Fais attention à lui。代词式动词（s'intéresser、s'habituer、se fier）全部属于这一类。对象是物或事时用 y：J'y pense、Je m'y habitue。对比：parler à、téléphoner à、répondre à、plaire à、donner à 可以用 lui / leur：Je lui parle。";
/**
 * Six rule texts from syntax-1 (Batch 6) points before they became tiered (frozen verbatim from baseline 58e4afeb):
 * kept so the compiler stays tested on long one-line sentence splits, wrong forms, French example lists and ①–④ contracts.
 */
const OLD_PASSIF_R0 = "被动语态 = {v:être} + 过去分词。主动句的直接宾语变成被动句的主语，原来的主语变成 par 引出的施动者。时态全部由 être 体现：现在时 est fait、复合过去时 a été fait、未完成过去时 était fait、将来时 sera fait、条件式 serait fait。过去分词像形容词一样和新主语配合。";
const OLD_PASSIF_R1 = "施动者一般用 {p:par} 引出，表示具体的动作执行者（arrêté par la police、détruit par un incendie）。表示感情、状态、认知或伴随的动词常用 {p:de}：aimé de、détesté de、respecté de、connu de、admiré de、entouré de、couvert de、rempli de、accompagné de。de 后面的复数名词常不带冠词（entouré d'arbres、couvert de neige，不说 *entouré des arbres）。同一个动词用作具体动作时又回到 par：Le président est entouré de ses conseillers（状态）/ La maison a été entourée par la police（具体包围行动）。施动者不重要时可以省略。";
const OLD_PASSIF_AUTRES_R3 = "donner、offrir、dire、demander、promettre、interdire、permettre、téléphoner、répondre à qqn 这类动词，「人」是间接宾语，不能变成被动句的主语（不说 *J'ai été offert un livre、*Je suis dit、*Je suis permis）。改用 {c:on} + 主动式，或书面用 se voir + 过去分词 / 不定式。带 à 却能变被动的历史例外只有 obéir、désobéir、pardonner（Vous serez obéi、Vous êtes pardonné(e)）。注意 Vous êtes prié(e) de…（请您……）不是例外：prier qqn de 的「人」本来就是直接宾语，正常变被动；同义的 demander à qqn de 是间宾，不能说 *Vous êtes demandé de…。用 se voir + 不定式时 se 是间接宾语，vu 不配合：Elle s'est vu refuser le prêt。";
const OLD_CEST_ILEST_R0 = "c'est 用来「介绍、指认」：后面接带限定词的名词（un、une、le、mon、ce…）、专有名词（人名、地名）或重读代词：C'est un médecin、C'est Marie、C'est moi。复数名词和 eux / elles 前，规范的书面语说 {c:ce sont}（Ce sont mes collègues、Ce sont eux），口语也常说 c'est；但 nous、vous 前永远只用 {c:c'est}：C'est nous、C'est vous。问句 Qui est-ce ?、Qu'est-ce que c'est ? 永远用单数。";
const OLD_NEGATION_NUANCES_R2 = "否定词连用和位置：plus、jamais、rien、personne、aucun 可以组合（plus jamais、jamais rien、plus personne），常见顺序 plus > jamais > rien / personne，但一律不再加 pas。不定式前 ne pas、ne plus、ne jamais、ne rien 两部分连在一起；personne、aucun、nulle part 则放在不定式或过去分词后。sans 本身是否定，后面直接接 rien、personne、jamais、aucun。";
const OLD_NEGATION_R0 = "简单时态（现在时、未完成过去时、将来时……）里：① 基本框架：{k:ne} 放在变位动词前，{k:pas} 紧跟在变位动词后；动词后面的宾语、状语都放在 pas 后面。② 省音：ne 在元音或哑音 h 前省音成 {k:n'}：Il n'aime pas、Je n'habite pas；嘘音 h 前不省音：Je ne hais personne。③ 语体：日常口语常常吞掉 ne（J'sais pas、C'est pas grave），但书面语、考试作文、正式场合一定要写全 ne … pas；只写 pas 在 DELF 写作里会被当作语法错误。④ 否定后的冠词：直接宾语前的 un / une / des / du / de la 变成 {p:de}（Je n'ai pas de voiture）；être 后面和定冠词不变（Ce n'est pas un problème、Je n'aime pas le café）。";
/**
 * Three rule texts from preposition (Batch 8) points before they became tiered (frozen verbatim from baseline eb7175ef):
 * kept so the compiler stays tested on « *… » wrong forms inside ①–⑤ rules and « —— » kept out of French leaves.
 */
const OLD_PLACE_PREP_R1 = "「从……来」用 de 的各种形式，和「在 / 去」一一对称：à → {p:de}（城市），en → {p:de} / {p:d'}（阴性国家、元音开头的国家，不加冠词），au → {p:du}，aux → {p:des}。① 元音开头的阳性国家也走 en 这一列：en Iran → d'Iran、en Irak → d'Irak、en Israël → d'Israël，绝不说 *du Iran——du 只出现在辅音开头的阳性国名前。② -e 结尾的阳性特例走 au 这一列：au Mexique → du Mexique、au Cambodge → du Cambodge。③ 说产地（les vins de France、le café du Brésil）用的是同一套：阴性国家和地区不加冠词，阳性国家要加冠词（du）。";
const OLD_NOMBRES_TEMPS_R1 = "日期、星期、月份、年份、世纪：① 日期：le + 数字 + 月份。只有一号用序数词：le premier mai（le 1er mai）；二号到三十一号一律用基数词：le deux mai、le trente et un décembre（不说 *le deuxième mai）。问日期：Nous sommes le combien ? / On est le 3 février。② 星期：不加冠词指最近的某一天：lundi（这个周一）、mardi prochain、jeudi dernier；加 le 表示习惯，每周都这样：le lundi = tous les lundis。③ 月份：en mai 或 au mois de mai；月初、月底说 début mai、fin mai、mi-mai。④ 年份用 {p:en}：en 2026、en l'an 2000；世纪用 {p:au}：au XXIe siècle。⑤ 星期和月份在法语里小写：lundi、mai。";
const OLD_MOTS_CONFONDUS_R3 = "{v:visiter} 和「看望」：① visiter 只接地方和机构：参观城市、博物馆、工厂，看房子（visiter un appartement）。② 看望人要说 {v:rendre visite} {p:à} qqn（较正式）或 {v:aller voir} / {v:passer voir} qqn（日常，passer voir 是顺路去看看）。③ visiter 接人只在职业语境里出现，意思是「出诊、巡视、拜访客户」：Le médecin visite ses malades、Le commercial visite ses clients。学习者说 *Je visite mes amis，法国人会听成「我去巡查我朋友」，很别扭。④ 名词 une visite 却可以用在人身上：faire une visite à qqn、Merci de ta visite。";
/**
 * Three rule texts from clause (Batch 9) points before they became tiered (frozen verbatim from baseline 3b5110e8):
 * kept so the compiler stays tested on long one-line splits and unchanged short / single-sentence rules.
 */
const OLD_DISCOURS_INDIRECT_R0 = "引述动词是过去时（il a dit、elle a expliqué、ils ont répondu）时，被转述的话整体「往过去退一格」：现在时 → 未完成过去时；复合过去时 → 愈过去时；简单将来时 → 条件式现在时；先将来时 → 条件式过去时。原话已经是未完成过去时、愈过去时、条件式或虚拟式的，保持不变。引述动词是现在时或将来时（il dit、il dira）时，时态一律不变。";
const OLD_CAUSE_CONSEQUENCE_R1 = "原因后面只接名词或不定式时用介词短语：{p:grâce à} + 名词（带来好结果的原因）；{p:à cause de} + 名词（带来坏结果的原因）；{p:en raison de} + 名词（中性、正式，常见于公告）；{p:à force de} + 不定式或名词（靠反复做某事）；{p:faute de} + 名词或不定式（因为缺少）。";
const OLD_ANTERIORITE_R2 = "「同时」：pendant que（在……期间）、tandis que（而、同时）、au moment où（正当……的时候）、lorsque / quand（当……时）+ 直陈式。讲过去时，背景动作多用未完成过去时。";
/** A text-only rule with the structure the compiler derives from it (as the build does). */
const derivedRule = (text: string): GrammarRule => {
  const s = structureRuleTextWithSpans(text);
  assert.ok(s);
  return { h: "", text, ex: [], ...(s.lead !== undefined ? { lead: s.lead } : {}), sections: s.sections };
};

/** The commit before this change: the atlas built there is the baseline of every field this change does not add. */
const BASE = "cccd9f4a";
function git(...args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

test("baseline: without the derived lead + sections, grammar.json and grammar-meta.json are the ones of the base commit", (t) => {
  const base = git("show", `${BASE}:public/atlas/grammar.json`);
  const baseMeta = git("show", `${BASE}:public/atlas/grammar-meta.json`);
  if (base === null || baseMeta === null) return t.skip(`base commit ${BASE} not in this clone`);
  // the grammar data changed since (its JSON sources, never the docs beside them): the atlas is a new one, and this
  // baseline no longer applies
  if (git("diff", "--quiet", BASE, "--", ":(glob)data/grammar/**/*.json") === null) return t.skip("data/grammar JSON changed since the base commit");
  const was: GrammarData = JSON.parse(base);
  const now: GrammarData = JSON.parse(JSON.stringify(data));
  const handWritten = new Set(was.points.flatMap((p) => p.rules.flatMap((r, i) => (r.sections ? [`${p.id}#r${i}`] : []))));
  let stripped = 0;
  for (const p of now.points)
    p.rules.forEach((r, i) => {
      if (!r.sections || handWritten.has(`${p.id}#r${i}`)) return;
      delete r.lead;
      delete r.sections;
      stripped++;
    });
  assert.ok(stripped >= 200, `${stripped} derived rules`);
  // every rule text, interrogation r1 whole, drills and their tags, the order of everything: byte for byte
  assert.equal(JSON.stringify(now), JSON.stringify(was));
  assert.equal(readFileSync(resolve(ROOT, "public/atlas/grammar-meta.json"), "utf8"), baseMeta);
});

test("proof A: every derived rule gives its text back, leaf by leaf, with typography only between leaves", () => {
  // 263 before tiered rewrites: +17 for present (4→21), +48 for tense-a batch (16→64), +54 for tense-b1 batch (18→72), +58 for tense-b2 batch (28→86), +72 for determiner batch (33→105), +83 for pronoun batch (34→117), +53 for syntax-1 batch (30→83), +31 for syntax-2 batch (21→52), +61 for preposition batch (37→98), +59 for clause batch (42→101) = 799
  // Coverage pilots add nine interrogation and nine registre-inversion rules.
  // Coverage tense-a batch adds 28 rules.
  // Coverage tense-b1 batch adds 13 rules.
  // Coverage determiner batch adds 22 rules (845 + 13 + 22 = 880).
  // Coverage syntax-2 batch adds 13 rules (880 + 13 = 893).
  // Coverage 3a batch adds 4 rules (cond-passe +2, futur-anterieur +1, anteriorite +1) and pronoun-5a adds 9 (pronoms-objet +4, y-en +3, double-pronoms +2): 893 + 4 + 9 = 906.
  // Coverage preposition-8d batch (adverbes, mots-confondus) adds 13 rules (adverbes +6, mots-confondus +7): 906 + 13 = 919.
  // Coverage 3b batch adds 5 rules (subj-indicatif +2, subj-passe +3): 919 + 5 = 924.
  // Coverage pronoun-5b batch adds 12 rules (relatifs +10: 12 -> 22, relatifs-composes +2: 13 -> 15): 924 + 12 = 936.
  // Coverage 5d batch (pronominaux, passif-autres) adds 6 rules (pronominaux +4, passif-autres +2): 936 + 6 = 942.
  // Coverage 8b batch (lieu, place-prep) adds 6 rules (lieu +3: 11 -> 14, place-prep +3: 12 -> 15): 942 + 6 = 948.
  // Coverage 5c batch (toniques, poss-dem, indefinis) adds 8 rules (toniques +3: 12 -> 15, poss-dem +1: 15 -> 16, indefinis +4: 15 -> 19): 948 + 8 = 956.
  // Coverage 3c batch (participe-present, infinitif, passe-simple) adds 9 rules (participe-present +2, infinitif +6, passe-simple +1): 956 + 9 = 965.
  // Coverage 9c batch (comparatif, comparaison-nuances) adds 5 rules (comparatif +4: 11 -> 15, comparaison-nuances +1: 15 -> 16): 965 + 5 = 970.
  // Coverage 8c batch (temps-expr, nombres-temps) adds 7 rules (temps-expr +4: 12 -> 16, nombres-temps +3: 14 -> 17): 970 + 7 = 977.
  // Coverage 6a batch (negation, negation-nuances, restriction) adds 1 rule (negation-nuances +1: 12 -> 13): 977 + 1 = 978.
  // Coverage 6b batch (cest-ilest, passif) adds 3 rules (cest-ilest +2: 12 -> 14, passif +1: 11 -> 12): 978 + 3 = 981.
  // Coverage 9b batch (opposition-concession, connecteurs) adds 8 rules (opposition-concession +4: 12 -> 16, connecteurs +4: 10 -> 14): 981 + 8 = 989.
  // Coverage 8a batch (prepositions, verbes-prep) adds 4 rules (prepositions +2: 12 -> 14, verbes-prep +2: 12 -> 14): 989 + 4 = 993.
  // Coverage 9a batch (cause-consequence, but) adds 11 rules (cause-consequence +8: 11 -> 19, but +3: 9 -> 12): 993 + 11 = 1004.
  assert.equal(data.points.reduce((n, p) => n + p.rules.length, 0), 1004);
  assert.ok(derived.length >= 200, `${derived.length} derived`);
  for (const { id, r } of derived) {
    const s = structureRuleTextWithSpans(r.text);
    assert.ok(s, id);
    // the atlas holds exactly what the compiler derives from the text
    assert.ok(sameJson({ lead: r.lead, sections: r.sections }, { lead: s!.lead, sections: s!.sections }), id);
    assert.equal(checkSections(s!.lead, s!.sections), null, id);
    assert.equal(verifySourceSpanReversibility(r.text, s!.lead, s!.sections, s!.spans), null, id);
    // and the content characters of the leaves are the text's, in order
    assert.equal(contentChars(displayLeaves(s!.lead, s!.sections).map((x) => x.value).join("")), contentChars(r.text), id);
  }
});

test("the compiler is deterministic: the same text, the same structure and ranges", () => {
  for (const { r } of derived) assert.deepEqual(structureRuleTextWithSpans(r.text), structureRuleTextWithSpans(r.text));
});

test("proof A fails on a changed leaf, a dropped Chinese word, a repeated leaf or Chinese in a gap", () => {
  const raw = OLD_CONTRACTION_R0;
  const s = structureRuleTextWithSpans(raw)!;
  const ok = verifySourceSpanReversibility(raw, s.lead, s.sections, s.spans);
  assert.equal(ok, null);
  const clone = () => JSON.parse(JSON.stringify(s)) as typeof s;
  // 1. a leaf with one character changed
  const changed = clone();
  const firstRule = changed.sections.flatMap((x) => x.blocks).find((b) => b.kind === "rule")!;
  if (firstRule.kind === "rule") firstRule.text = `甲${firstRule.text.slice(1)}`;
  assert.match(verifySourceSpanReversibility(raw, changed.lead, changed.sections, changed.spans) ?? "", /is not the text/);
  // 2. « 绝不说 » dropped from a leaf, its range moved past it: the Chinese lands in a gap
  const dropped = clone();
  const k = dropped.spans.findIndex((x) => raw.slice(x.start, x.end).startsWith("绝不说"));
  assert.ok(k >= 0);
  dropped.spans[k] = { ...dropped.spans[k], start: dropped.spans[k].start + 3 };
  const leafAt = displayLeaves(dropped.lead, dropped.sections)[k];
  for (const b of dropped.sections.flatMap((x) => x.blocks)) if (b.kind === "rule" && b.text === leafAt.value) b.text = b.text.slice(3).trimStart();
  dropped.spans[k] = { ...dropped.spans[k], start: raw.indexOf(raw.slice(dropped.spans[k].start).trimStart(), dropped.spans[k].start) };
  assert.match(verifySourceSpanReversibility(raw, dropped.lead, dropped.sections, dropped.spans) ?? "", /holds « 绝 »/);
  // 3. a leaf given twice
  const twice = clone();
  const sec = twice.sections[0];
  sec.blocks = [...sec.blocks, sec.blocks[0]];
  assert.ok(verifySourceSpanReversibility(raw, twice.lead, twice.sections, twice.spans));
  const twiceSpans: LeafSpan[] = [...s.spans];
  twiceSpans.splice(2, 0, s.spans[1]);
  assert.match(verifySourceSpanReversibility(raw, s.lead, s.sections, twiceSpans) ?? "", /leaves shown|overlaps/);
  // 4. a range that leaves a Chinese character out between two leaves
  const gap = clone();
  const leadSpan = gap.spans[0];
  gap.spans[0] = { ...leadSpan, end: leadSpan.end - 3 };
  gap.lead = raw.slice(leadSpan.start, leadSpan.end - 3);
  assert.match(verifySourceSpanReversibility(raw, gap.lead, gap.sections, gap.spans) ?? "", /holds « [\p{Script=Han}] »/u);
  // the circled numbers in the gaps must be the numbers the page shows
  const renumbered = clone();
  renumbered.sections[1] = { ...renumbered.sections[1], numbered: false };
  assert.match(verifySourceSpanReversibility(raw, renumbered.lead, renumbered.sections, renumbered.spans) ?? "", /circled numbers/);
});

test("no guessed right form: a wrong form never becomes a correction, its sentence keeps it as « *… »", () => {
  for (const { id, r } of derived) assert.ok(!blocksOf(r.sections).some((b) => b.kind === "correction"), `${id}: a derived correction`);
  const rules: [string, GrammarRule][] = [
    ["old place-prep#r1", derivedRule(OLD_PLACE_PREP_R1)],
    ["old nombres-temps#r1", derivedRule(OLD_NOMBRES_TEMPS_R1)],
    ["old mots-confondus#r3", derivedRule(OLD_MOTS_CONFONDUS_R3)],
    ["old passif#r1", derivedRule(OLD_PASSIF_R1)],
    ["old passif-autres#r3", derivedRule(OLD_PASSIF_AUTRES_R3)],
    ["old present#r1", derivedRule(OLD_PRESENT_R1)],
    ["old imperatif#r2", derivedRule(OLD_IMPERATIF_R2)],
    ["old adj-agree#r2", derivedRule(OLD_ADJ_AGREE_R2)],
    ["old contraction#r0", derivedRule(OLD_CONTRACTION_R0)],
    ["old poss-dem#r0", derivedRule(OLD_POSS_DEM_R0)],
  ];
  for (const [id, r] of rules) {
    const wrongs = [...r.text.matchAll(/\*[\p{Script=Latin}{]/gu)].length;
    assert.ok(wrongs > 0, id);
    // every « * » of the text is still in a Chinese leaf of the structure, before its form
    const leaves = r.sections ? displayLeaves(r.lead, r.sections).map((x) => x.value) : [r.text];
    assert.equal(leaves.join("").split("*").length - 1, r.text.split("*").length - 1, id);
    assert.ok(!blocksOf(r.sections).some((b) => b.kind === "examples" && b.items.some((x) => (typeof x === "string" ? x : x.fr).includes("*"))), `${id}: a wrong form as an example`);
  }
  // old place-prep r1: « d'Iran、d'Irak、d'Israël，绝不说 *du Iran » stays one sentence (never d'Israël as the right form)
  const pp = blocksOf(derivedRule(OLD_PLACE_PREP_R1).sections).find((b) => b.kind === "rule" && b.text.includes("*du Iran"));
  assert.ok(pp && pp.kind === "rule" && pp.text.includes("d'Israël，绝不说 *du Iran"));
});

test("a bare « ↔ » stays a pair of French lines, never a contrast with a made-up note", () => {
  const r = derivedRule(OLD_PASSE_COMPOSE_R1);
  const ex = blocksOf(r.sections).find((b) => b.kind === "examples" && b.items.some((x) => (typeof x === "string" ? x : x.fr).includes("↔")));
  assert.ok(ex && ex.kind === "examples");
  assert.equal(ex.layout, "lines");
  assert.deepEqual(ex.items, ["Elle {v:est sortie} ↔ Elle {v:a sorti} son vélo", "Nous sommes passés chez lui ↔ Nous avons passé un examen"]);
  // every contrast of the atlas has the text's own note on each side
  for (const { id, r: x } of derived)
    for (const b of blocksOf(x.sections))
      if (b.kind === "contrast") for (const item of b.items) assert.ok(x.text.includes(`${item.fr}（${item.note}）`), `${id}: ${item.fr}`);
});

test("French-only leaves: no Chinese, a real French word, never a formula of placeholders or a code", () => {
  for (const s of ["A + B", "S + V", "COD", "A1 / B2", "[lezotɛl]", "*du Iran", "avoir：ai, as", "avoir affaire à——Je pense à elle", "——Je pense à elle"])
    assert.equal(frenchOnly(s), false, s);
  for (const s of ["à + le → {p:au}", "J'aime les chats", "-tion / -sion（une nation、une décision）", "Qu'est-ce que c'est ?", "— Qui veut du café ? — Moi !"])
    assert.equal(frenchOnly(s), true, s);
  for (const { id, r } of derived)
    for (const b of blocksOf(r.sections)) {
      if (b.kind === "examples")
        for (const x of b.items) {
          const o = typeof x === "string" ? { fr: x } : x;
          assert.ok(frenchOnly(o.fr), `${id}: ${o.fr}`);
          assert.ok(!o.fr.includes("——"), `${id}: « —— » inside an example: ${o.fr}`);
          if (o.alt) assert.ok(frenchOnly(o.alt) && !o.alt.includes("——"), `${id}: ${o.alt}`);
        }
      if (b.kind === "contrast") for (const x of b.items) assert.ok(frenchOnly(x.fr) && !x.fr.includes("——"), `${id}: ${x.fr}`);
    }
});

test("old toniques#r3: the verbs before « —— » and the examples after it are two lists, each note on its own example", () => {
  const r = derivedRule(OLD_TONIQUES_R3);
  const lists = blocksOf(r.sections).flatMap((b) => (b.kind === "examples" ? [b.items.map((x) => (typeof x === "string" ? { fr: x } : x))] : []));
  const verbs = lists.find((l) => l.some((x) => x.fr === "avoir affaire à"));
  const examples = lists.find((l) => l.some((x) => x.fr === "Je pense à elle"));
  assert.ok(verbs && examples, "both lists are there");
  assert.notEqual(verbs, examples, "« avoir affaire à » and « Je pense à elle » sit in two lists");
  assert.deepEqual(
    verbs.map((x) => x.fr),
    ["penser à", "songer à", "tenir à", "faire attention à", "s'intéresser à", "s'habituer à", "se fier à", "avoir affaire à"],
  );
  assert.ok(verbs.every((x) => Object.keys(x).length === 1), "no verb carries a note");
  assert.deepEqual(examples, [{ fr: "Je pense à elle", note: "不说 *Je lui pense" }, { fr: "Il tient à eux" }, { fr: "Fais attention à lui" }]);
  // the same lists straight from the compiler, with the source proof
  const got = structureRuleTextWithSpans(r.text);
  assert.ok(got);
  assert.equal(verifySourceSpanReversibility(r.text, got.lead, got.sections, got.spans), null);
  assert.ok(sameJson({ lead: got.lead, sections: got.sections }, { lead: r.lead, sections: r.sections }));
  // the other rules with « —— » keep it out of their French leaves
  const dashRules: [string, GrammarRule][] = [
    ["old place-prep#r1", derivedRule(OLD_PLACE_PREP_R1)],
    ["old art-gender#r1", derivedRule(OLD_ART_GENDER_R1)],
    ["old art-gender#r0", derivedRule(OLD_ART_GENDER_R0)],
    ["old contraction#r1", derivedRule(OLD_CONTRACTION_R1)],
    ["old imperatif#r2", derivedRule(OLD_IMPERATIF_R2)],
  ];
  for (const [id, x] of dashRules) {
    for (const b of blocksOf(x.sections)) if (b.kind === "examples") for (const it of b.items) assert.ok(!(typeof it === "string" ? it : it.fr).includes("——"), id);
  }
});

/** A short shape of a structure: lead?, then per section [numbered, group, title, block kinds]. */
const shape = (r: GrammarRule) => ({
  lead: r.lead !== undefined,
  sections: (r.sections ?? []).map((s) => [s.numbered === false ? "plain" : "num", s.group ?? "", s.title ?? "", s.blocks.map((b) => b.kind).join(" ")]),
});

test("golden shapes of the derived rules the screenshots show", () => {
  const ag0 = derivedRule(OLD_ART_GENDER_R0);
  const co0 = derivedRule(OLD_CONTRACTION_R0);
  const co1 = derivedRule(OLD_CONTRACTION_R1);
  assert.deepEqual(shape(ag0), {
    lead: true,
    sections: [
      ["num", "", "四个基本形式", "rule examples"],
      ["num", "", "不定 vs 定", "rule examples rule"],
      ["num", "", "省音与连诵", "rule examples rule"],
      ["num", "", "嘘音 h 是例外", "rule examples rule"],
      ["num", "", "同形异义词", "rule"],
    ],
  });
  assert.deepEqual(blocksOf(ag0.sections).filter((b) => b.kind === "examples").map((b) => (b.kind === "examples" ? b.items : [])), [
    ["des", "les"],
    [{ fr: "J'aime les chats", zh: "我喜欢猫这种动物" }],
    [{ fr: "les hôtels", ipa: "lezotɛl" }],
    ["le héros", "la hausse", "le hasard", "la honte", "le haricot", { fr: "les haricots", ipa: "le aʁiko" }, { fr: "en haut", ipa: "ɑ̃ o" }],
  ]);
  assert.deepEqual(shape(co0).sections, [
    ["num", "", "必须缩合", "examples"],
    ["num", "", "不缩合", "examples"],
    ["num", "", "嘘音 h 不省音，所以照样缩合", "examples"],
    ["num", "", "带冠词的地名同样缩合", "examples rule"],
    ["num", "", "只缩冠词，不缩代词", "rule examples rule note"],
  ]);
  const note = blocksOf(co0.sections).find((b) => b.kind === "note");
  assert.deepEqual(note, { kind: "note", tone: "tip", label: "判断方法", text: "le / les 后面紧跟动词原形 → 代词 → 不缩合。" });
  assert.deepEqual(shape(co1).sections.map((x) => x[2]), ["必须缩合", "", "地名、人名", "des 的两个来源"]);
  // two step groups, each with its title, each counted from ①
  const pc4 = derivedRule(OLD_PC_IMPARFAIT_R4);
  assert.equal(pc4.lead, "两个时态还有几种常考的特殊用法。");
  assert.deepEqual(pc4.sections!.map((s) => s.group), ["未完成过去时", "未完成过去时", "未完成过去时", "复合过去时", "复合过去时"]);
  assert.deepEqual(shownNumbers(pc4.sections!), [1, 2, 3, 1, 2]);
  // Ⓑ after the step list stays its own paragraph; the lead keeps « Ⓐ 否定：…——»
  const pa1 = derivedRule(OLD_PARTITIF_R1);
  assert.match(pa1.lead ?? "", /Ⓐ 否定：.*——$/);
  assert.deepEqual(shape(pa1).sections.map((x) => x[0]), ["num", "num", "num", "num", "plain"]);
  assert.match((pa1.sections![4].blocks[0] as { text: string }).text, /^Ⓑ 数量词之后：/);
  // « 不要和 ③ 混为一谈 » is a cross-reference inside a sentence, never a step
  const c1 = derivedRule(OLD_CONDITIONNEL_R1);
  assert.equal(c1.sections!.length, 4);
  assert.ok(blocksOf(c1.sections).some((b) => b.kind === "rule" && b.text.includes("不要和 ③ 混为一谈")));
  // « ②—⑤ 的规律相同 » after the list is a paragraph of its own
  const p0 = derivedRule(OLD_PRESENT_R0);
  assert.deepEqual(shape(p0).sections.map((x) => x[0]), ["num", "num", "num", "num", "num", "plain"]);
  assert.match((p0.sections![5].blocks[0] as { text: string }).text, /^②—⑤ 的规律相同/);
  // passif-autres r3: one paragraph with its wrong forms inside, the example lists set apart
  const pa3 = derivedRule(OLD_PASSIF_AUTRES_R3);
  assert.ok(blocksOf(pa3.sections).some((b) => b.kind === "rule" && b.text.includes("*J'ai été offert un livre、*Je suis dit、*Je suis permis")));
  // c'est / il est: paragraphs with their French example lists
  assert.deepEqual(shape(derivedRule(OLD_CEST_ILEST_R0)).sections, [["plain", "", "", "rule examples rule examples rule"]]);
  // a pair of meanings, each with its own note in the text
  const ap2 = derivedRule(OLD_ADJ_PLACE_R2);
  assert.deepEqual(blocksOf(ap2.sections)[1], { kind: "contrast", items: [{ fr: "un grand homme", note: "伟人" }, { fr: "un homme grand", note: "高个子" }] });
});

test("a full-width « ！ » or « ？ » ending a clause stays in its leaf: derived, proved, checked", () => {
  const cases: [string, unknown[]][] = [
    [
      "① 感叹：例句：Il arrive！② 疑问：例句：Tu viens？",
      [
        { title: "感叹", blocks: [{ kind: "rule", text: "例句：" }, { kind: "examples", items: ["Il arrive！"] }] },
        { title: "疑问", blocks: [{ kind: "rule", text: "例句：" }, { kind: "examples", items: ["Tu viens？"] }] },
      ],
    ],
    [
      // a bracket or a contrast pair followed by « ！ »: the tone mark is the sentence's, the whole clause stays rule text
      "① 喜好：常见表达（J'aime les chats）！② 形容词位置：un grand homme（伟人）/ un homme grand（高个子）！",
      [
        { title: "喜好", blocks: [{ kind: "rule", text: "常见表达（J'aime les chats）！" }] },
        { title: "形容词位置", blocks: [{ kind: "rule", text: "un grand homme（伟人）/ un homme grand（高个子）！" }] },
      ],
    ],
  ];
  for (const [raw, sections] of cases) {
    const s = structureRuleTextWithSpans(raw);
    assert.ok(s, raw);
    assert.deepEqual(s.sections, sections, raw);
    assert.equal(checkSections(s.lead, s.sections), null, raw);
    assert.equal(verifySourceSpanReversibility(raw, s.lead, s.sections, s.spans), null, raw);
    // the marks are in the leaves, never in a gap
    for (const mark of ["！", "？"]) assert.equal(displayLeaves(s.lead, s.sections).map((x) => x.value).join("").split(mark).length, raw.split(mark).length, raw);
  }
  // « 。 » and « ； » are still laid out as structure (between leaves)
  const raw = "① 位置：un grand homme（伟人）/ un homme grand（高个子）。② 例句：Il arrive、Tu viens？";
  const s = structureRuleTextWithSpans(raw)!;
  assert.deepEqual(s.sections[0].blocks, [{ kind: "contrast", items: [{ fr: "un grand homme", note: "伟人" }, { fr: "un homme grand", note: "高个子" }] }]);
  assert.deepEqual(s.sections[1].blocks, [{ kind: "examples", items: ["Il arrive", "Tu viens？"] }]);
  assert.equal(verifySourceSpanReversibility(raw, s.lead, s.sections, s.spans), null);
});

test("a long one-line explanation without steps or blocks: one plain paragraph per sentence, in order", () => {
  const sentences = (target: string | [string, GrammarRule]) => {
    const [id, r] = typeof target === "string" ? [target, rule(target)] : target;
    assert.ok(r.sections, `${id} derived`);
    assert.equal(r.lead, undefined, id);
    assert.ok(r.sections.every((s) => s.numbered === false && s.blocks.length === 1 && s.blocks[0].kind === "rule"), id);
    const texts = r.sections.map((s) => (s.blocks[0] as { text: string }).text);
    // the paragraphs are the text's sentences, in order, each with its end mark, spaces only between them
    let at = 0;
    for (const t of texts) {
      const k = r.text.indexOf(t, at);
      assert.ok(k >= 0 && !r.text.slice(at, k).trim(), `${id}: « ${t} »`);
      assert.match(t, /[。！？]$/u, id);
      at = k + t.length;
    }
    assert.equal(r.text.slice(at).trim(), "", id);
    return texts;
  };
  assert.deepEqual(sentences(["old infinitif#r4", derivedRule(OLD_INFINITIF_R4)]), [
    "感知动词（voir、entendre、regarder、écouter、sentir）+ 不定式。",
    "运动动词（aller、venir、sortir、monter、descendre、passer）直接 + 不定式表示目的。",
    "faire / laisser + 不定式。",
    "croire、penser、estimer 主语相同时可以直接 + 不定式（书面）。",
    "不定式还可以当主语，或在说明书、告示里代替命令式。",
  ]);
  assert.equal(sentences(["old passif#r0", derivedRule(OLD_PASSIF_R0)]).length, 4);
  assert.equal(sentences(["old negation-nuances#r2", derivedRule(OLD_NEGATION_NUANCES_R2)]).length, 3);
  assert.equal(sentences(["old pc-imparfait#r3", derivedRule(OLD_PC_IMPARFAIT_R3)]).length, 2);
  assert.equal(sentences(["old discours-indirect#r0", derivedRule(OLD_DISCOURS_INDIRECT_R0)]).length, 3);
  assert.match(sentences(["old cond-incertain#r2", derivedRule(OLD_COND_INCERTAIN_R2)])[2], /^一个来源标记就够了/);
  // a half-width « ? » inside French (« Crois-tu que… ? ») never ends a sentence
  assert.ok(sentences(["old subj-indicatif#r2", derivedRule(OLD_SUBJ_INDICATIF_R2)])[0].includes("（Crois-tu que… ?）时，说话人不再确认这件事"));
  // one sentence, a short rule, or a rule with blocks already: unchanged
  assert.equal(structureRuleText(OLD_CAUSE_CONSEQUENCE_R1), null);
  assert.equal(structureRuleText(OLD_ANTERIORITE_R2), null);
  assert.deepEqual(shape(derivedRule(OLD_CEST_ILEST_R0)).sections, [["plain", "", "", "rule examples rule examples rule"]]);
  assert.equal(structureRuleText("第一句。第二句。"), null);
  // every derived rule of that kind is long and has two sentences or more
  for (const { id, r } of derived) {
    const plain = r.sections!.every((s) => s.numbered === false && s.blocks.every((b) => b.kind === "rule"));
    if (plain && r.lead === undefined) assert.ok([...r.text].length > 150 && r.sections!.length >= 2 && !r.text.includes("\n"), id);
  }
});

test("two contracts: a hand-written structure projects to its text, a derived one is cut out of it; tampering fails", () => {
  const hand = (JSON.parse(readFileSync(resolve(ROOT, "scripts/grammar/fixtures/interrogation-r1-58e4afeb.json"), "utf8")) as { point: { rules: GrammarRule[] } }).point.rules[1];
  assert.equal(ruleContract(hand, true, projectRuleText, sameJson), null);
  assert.match(ruleContract({ ...hand, text: hand.text.replace("四个", "五个") }, true, projectRuleText, sameJson) ?? "", /projection/);
  const der = derivedRule(OLD_NEGATION_R0);
  assert.equal(ruleContract(der, false, projectRuleText, sameJson), null);
  const tampered = JSON.parse(JSON.stringify(der)) as GrammarRule;
  (tampered.sections![0].blocks[0] as { text: string }).text += "（补充）";
  assert.match(ruleContract(tampered, false, projectRuleText, sameJson) ?? "", /not the structure derived/);
  assert.match(ruleContract({ ...der, text: der.text.replace("动词", "谓语") }, false, projectRuleText, sameJson) ?? "", /not the structure derived/);
  // a derived rule is never its own projection: the two sources never mix
  assert.notEqual(projectRuleText(der.lead, der.sections!), der.text);
  // a text-only rule stays text-only
  assert.equal(ruleContract({ text: "纯文本" }, false, projectRuleText, sameJson), null);
  assert.equal(structureRuleText("一句话的规则。"), null);
  assert.equal(STRUCTURE_SKIP.size, 0);
});
