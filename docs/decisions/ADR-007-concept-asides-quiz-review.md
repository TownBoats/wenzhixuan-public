# ADR-007：旁注、小测与复盘的存储，以及小测对掌握状态的影响

日期：2026-11-29。状态：提议（范围与 E5 规则已由用户确认，见 [三期契约](../tasks/teaching-phase3/README.md) §7；字段细节随 V1–V3 实现后改为“已接受”）。源码基准：`2dbf98d`。
相关：[ADR-003](ADR-003-teaching-state.md)（计划由主模型工具产生、无独立存储）、[ADR-006](ADR-006-teaching-style.md)（可选字段的兼容做法）。

## 问题

三期新增三类不进主模型上下文的内容：概念浮窗的旁注、小测、复盘。它们要能刷新后恢复、随备份迁移。其中小测结果还要改变概念的掌握状态，而 ADR-003 规定计划只来自主模型的计划工具结果。

## 选项：存在哪

| 选项 | 说明 | 结论 |
| --- | --- | --- |
| A 会话记录里的可选字段 | 旁注挂在轮次（`turn.asides`），小测与复盘挂在会话（`quizzes`、`review`）；备份、删除、导入自动跟随 | **采用**（E10） |
| B 新存储键，按会话 ID 关联 | 回退旧代码不会丢 | 放弃：要另接备份、删除、导入与列表，易漏 |
| C 写进 `modelMessages` | 自动随会话 | 放弃：会进入模型上下文，违反“旁路不进主线” |

## 选项：小测如何改变掌握状态

| 选项 | 说明 | 结论 |
| --- | --- | --- |
| A 程序叠加：计划快照 + 之后的小测结果；运行层以叠加后的计划为计划工具起点，并接受程序生成的小测证据 | 状态立即可见；导师之后更新计划时以叠加结果为基础，不会悄悄覆盖 | **采用**（E5） |
| B 只把结论发给导师，由导师调用计划工具改状态 | 不破例 | 放弃：是否改、改成什么不确定 |
| C 小测结果单独显示，不改状态 | 最简单 | 放弃：用户要求结果改变状态 |

规则（用户 2026-11-29 确认）：答错 → `gap`；同一概念本次 ≥2 题全对 → `verified`，证据“小测 n/n 正确”；仅 1 题答对 → `unknown`/`gap` 升 `claimed`；下一轮主对话消息末尾附程序生成的结论句。

## 结论

- 新增可选字段：`turn.asides`、会话 `quizzes`（最多 5 次）、会话 `review`（只留最新）；新增用户消息来源 `aside_request`、`quiz_followup`。都加入 `historyStore` 白名单，缺失即“没有”。
- 三者都不进 `buildModelContext`；旁注里的提问、小测选项都不算学生原话。只有“加进主线 / 交给导师”生成的那一轮按普通消息进入主线。
- 掌握状态的变化来源从“只有计划工具”扩为“计划工具 + 小测”，其余不变；复盘不改状态。
- 运行层 `runTeachingAgent` 新增可选 `initialPlan` 与 `quizEvidence`，由会话层传入；不读存储。

## 兼容与回退

不新增存储键、不升 `schemaVersion`、不改备份格式版本。旧代码读新会话：新字段被白名单丢弃，旁注、小测、复盘不显示；**旧代码再保存该会话后这些数据永久丢失**；小测改过的状态在旧代码里回到计划快照的状态；`aside_request`、`quiz_followup` 清洗为 `input`。

## 实施记录

- 2026-11-29 V1 实现（2026-11-30 验收）：`turn.asides` 字段为 `{ id, anchor:{conceptId?|quote?}, messages:[{role,text}], status, createdAt }`，状态 completed / cancelled / timeout / failed / interrupted；流式中间态、调用身份与状态码不入库。`aside_request` 的 `requestText` 只存学生在浮窗里写的追问。详见 [V1 记录](../tasks/teaching-phase3/v1-2026-11-29.md)。复盘字段待 V3。
- 2026-11-30 V2 实现并验收：会话字段 `quizzes`（最多 5 次，同时只留一份没交的），每次 `{ id, createdAt, questions, answers?, results?, submittedAt?, afterTurnId?, reportedTurnId? }`；`results` 读入时按作答重算。叠加以交卷时的最新一轮（`afterTurnId`）对照计划快照所在轮。结论句存为用户消息的可选字段 `quizNote`（程序生成，随该轮进上下文，不算学生原话），新来源 `quiz_followup`；旁注锚点新增可选 `quiz` 文本。出题为“出题 + 独立核对”两次结构化调用。详见 [V2 记录](../tasks/teaching-phase3/v2-2026-11-30.md)。
- 2026-11-30 V3 实现并验收：会话字段 `review`（只留最新一份）为 `{ createdAt, afterTurnId, summary, concepts: [{ conceptId, conclusion, steps, figures, misconceptions: [{ text, sources }], openPoints }] }`；误解只存来源（`{ turnId, questionId? }`），不复制原话；读入时逐项校验。详见 [V3 记录](../tasks/teaching-phase3/v3-2026-11-30.md)。
- 2026-11-30 V4、V5 实现（2026-12-01 验收）：复盘视图与 HTML 副本不新增存储字段；原话只在展开或勾选“附上原话”时按来源从原轮读取。HTML 副本里模型生成的图沿用应用的沙箱与 CSP（静态图也不直接内联）。详见 [V4 记录](../tasks/teaching-phase3/v4-2026-11-30.md)、[V5 记录](../tasks/teaching-phase3/v5-2026-11-30.md)。

## 遗留风险

- 选择题可猜对，`verified` 可能虚高；以“≥2 题全对”缓解，V6 观察。
- 模型可能标错答案，学生答“错”会被记为 `gap`；以“先写解题过程 + 独立核对、对不上丢弃”缓解（同一模型核对可能犯同样的错），V6 抽查。旧代码读新会话时 `quizNote` 被丢弃。
- 计划快照与小测叠加的先后以轮次顺序判断；同一轮内多次小测按时间顺序叠加。
- 旁注材料与答案会发到主模型端点，与主对话同一端点，不新增数据去向。
