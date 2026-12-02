# 项目知识与开发资料

更新日期：2026-11-29。本目录把“当前状态、开发方法、现行业务知识、历史过程”分开维护。源码基准见 [HANDOFF](HANDOFF.md)；A–G 已验收关闭，归档与方法提取已形成文档交付。

## 活动入口

| 资料 | 作用 |
| --- | --- |
| [总规划与进度](ROADMAP.md) | 唯一的总规划：阶段、19 条需求分期、当前阶段任务进度、搁置项、协作约定；新会话接续流程 |
| [HANDOFF](HANDOFF.md) | 当前任务、下一动作、未关闭问题与证据入口；每轮按需更新当前快照 |
| [Harness 方法](harness/README.md) | 从本次开发提炼的 AI 协作流程、职责、状态与证据规则 |
| [记录模板](harness/TEMPLATES.md) | 任务、ADR、验证、验收、交接和归档的复用格式 |
| [开发过程复盘](harness/RETROSPECTIVE.md) | 有效机制、真实缺陷案例、失效原因与企业级扩展边界 |
| [提取依据](harness/SOURCES.md) | 原材料、决策、缺陷和新知识之间的追溯地图 |
| [业务与架构知识](knowledge/agent-upgrade.md) | 当前教学闭环、状态、工具、存储、兼容与安全边界 |
| [阶段总结](knowledge/agent-upgrade-summary.md) | 整个 Agent 升级的交付、代码量、决策和验证范围 |
| [原始历史归档](archive/agent-upgrade-2026-11-01/README.md) | A–G 原始工作包、长交接、决策和规则快照，含完整性清单与勘误 |
| [ADR-002：完整文件备份](decisions/ADR-002-data-backup.md) | 备份格式与取舍；ADR-001 仅存于 Git 历史（`eab0f12`，已撤销） |
| [上下文窗口调研](research_context_window/report.md) | 2026-11-03 调研与实施，含 [计划](research_context_window/research_plan.md)、[Agent 调研](research_context_window/findings_agents.md)、[组件调研](research_context_window/findings_components.md) |
| [文本导出验证](tasks/conversation-text-export-2026-11-14.md) | 对话 TXT 与图示源码导出的证据及发布 |
| [全量备份验证](tasks/data-backup-2026-11-14.md) | JSON 备份与导入的证据 |
| [单条 JSON 导出验证](tasks/single-conversation-export-2026-11-14.md) | 已被 TXT 替代的下载形式，历史证据 |
| [测试保活与上下文实测验证](tasks/context-usage-2026-11-21.md) | 2026-11-21 回归结果与未验范围 |
| [教学引擎分期规划（原始）](tasks/teaching-phase1/README.md#7-19-条需求的分期) | 一期定下的 19 条需求分期；现行状态以 [总规划](ROADMAP.md) 为准 |
| [教学引擎一期契约](tasks/teaching-phase1/README.md)、[任务与判据](tasks/teaching-phase1/TASKS.md) | 一期 T1–T6 已实施、验收并发布 |
| [教学引擎三期契约](tasks/teaching-phase3/README.md)、[任务与判据](tasks/teaching-phase3/TASKS.md)、[ADR-007](decisions/ADR-007-concept-asides-quiz-review.md) | 概念与复盘，V1–V6；E1–E11 已定，V1 已验收（[记录](tasks/teaching-phase3/v1-2026-11-29.md)），V2 已验收（[记录](tasks/teaching-phase3/v2-2026-11-30.md)），V3 已验收（[记录](tasks/teaching-phase3/v3-2026-11-30.md)），V4–V6 已验收（[V4](tasks/teaching-phase3/v4-2026-11-30.md)、[V5](tasks/teaching-phase3/v5-2026-11-30.md)、[评估](tasks/teaching-phase3/evaluation-2026-11-30.md)） |
| [教学引擎二期契约](tasks/teaching-phase2/README.md)、[任务与判据](tasks/teaching-phase2/TASKS.md)、[ADR-006](decisions/ADR-006-teaching-style.md) | D1–D9 已定，U1、U2 已验收，U3、U4 已验收，U1–U5、D9 已验收，U6 已通过（[评估](tasks/teaching-phase2/evaluation-2026-11-27.md)），评估脚本改为模型学生（[记录](tasks/teaching-phase2/student-model-2026-11-29.md)） |
| [ADR-003](decisions/ADR-003-teaching-state.md)、[ADR-004](decisions/ADR-004-direct-guidance.md) | 教学状态与引用、直接引导；一期部分已实施并验收 |
| [ADR-005](decisions/ADR-005-retry-supersedes-questions.md)、[清理盘点](tasks/cleanup-2026-11-25.md) | 重试作废旧题；旧源码与注释清理 |
| [重试最后一轮契约](tasks/retry-last-turn-2026-12-01.md)、[ADR-008](decisions/ADR-008-retry-replaces-turn.md) | 完成的最后一轮也可重试或改字重发，整轮替换并回退计划、小测、复盘；已完成，用户验收通过 |
| [题干场景可见与新术语](tasks/question-scene-terms-2026-12-02.md) | 代码题把代码写进题干（`needs_scene` 一次性退回）、未讲术语先讲并可点开（`#term:` 链接）、反引号链接修复；已完成，用户验收通过 |
| [改动点整理](tasks/improvement-points-2026-11-24.md) | 2026-11-24 待排期的界面与教学引擎需求 |

源码注释已去除阶段编号；历史资料中的 `决策记录.md`、`01-核心协议.md` 及各阶段文档，均指 [归档 agent-mvp](archive/agent-upgrade-2026-11-01/agent-mvp/README.md) 中的版本，仅用于追溯理由。

## 使用原则

开始工作先看短交接，再按任务读业务知识和代码。追溯理由或证据时才进入归档。历史方案中的命令、阶段门槛和禁改白名单已结束，不自动限制下一阶段。

业务事实以现行实现核对，出现与知识文档不一致时应报告并同步更新；目标设计或待实现方案必须明确标注。验证证据带日期与代码基准，人工验收、自动回归和发布状态分别记录。

新知识可以覆盖更新当前事实；ADR 和冻结历史采用追加说明记录变更。不要把完整日志不断叠加进 HANDOFF，也不要同时维护多份相同规则正文。

## Git 跟踪状态

`docs/` 与两个短规则入口已纳入 Git 跟踪，阶段收尾提交已推送 dev 并快进同步到 main。`.codebuddy/teams` 等本机会话/团队状态继续忽略。

后续修改按普通受跟踪文件提交。新增本机资料前先确认是否应共享；提交前复核个人信息、端点、掩码凭据和本机路径。文档可读、快照完整与远端可恢复仍是三个不同验收点。
