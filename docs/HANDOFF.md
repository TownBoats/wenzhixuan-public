# 当前交接

更新时间：2026-11-29。分支 `dev`；`1fae9f7`（教学一期）已推送 dev 与 main。二期提交 `5aaae13`…`2dbf98d`（10 个）只在本地 dev，未推送。
推送状态与哈希以 Git 为准。

## 1. 当前状态

- 主路径为 AgentChatPage：追问与直接教学两种方式可随时切换（下一轮生效），学习计划、四工具、候选答案、引用跳转。
- 宽屏为“书脊”布局：讲解在左，学习路径兼作分界，右侧题卡就地作答；整页一个滚动区。窄屏为“讲解 / 问题”两个标签，复用同一题卡。
- 教学方式存为会话与轮次的可选字段 `teachingStyle`（ADR-006），不新增存储键、不升 schemaVersion；旧代码读新会话按追问续聊。
- 历史可导出 TXT，设置可做完整 JSON 备份与合并导入；上下文占用为输入框内圆环。
- 学习链路已于 2026-11-03 撤销，只兼容备份残留数据。
- 细节与边界见 [现行业务与架构](knowledge/agent-upgrade.md)。

## 2. 当前任务与下一动作

- 当前任务：[教学二期](tasks/teaching-phase2/README.md)，[任务与判据](tasks/teaching-phase2/TASKS.md)。D1–D9 均取建议 A，ADR-006 已接受。
- 已验收并提交：U1 直接教学指令（`5aaae13`）、U2 开关与“继续”（`8dced2b`）、`cn()` 字号修复（`3510c89`）、U3+U4 书脊布局与就地作答（`7564a73`）、U5 窄屏标签（`199ed7c`）、D9 收紧追问与空正文兜底（`3b50931`）。
- U6 已完成，用户判定通过并提交（`5666784`）：[二期评估](tasks/teaching-phase2/evaluation-2026-11-27.md)。
- 一期（T1–T6）已全部验收发布，见 [一期契约](tasks/teaching-phase1/README.md) 与 [一期评估](tasks/teaching-phase1/evaluation-2026-11-25.md)。
- 工作区另有用户本地改动 `BrandLogo.jsx`、`DesignPreview.jsx`，不属于二期提交范围。

- 评估遗留第 2 项已验收并提交（`c05a79d`，2026-11-28），篇幅上限暂不再处理：“继续”附下一个没讲过的概念，直接教学指令加推进规则与篇幅上限；内容与当前概念不一致 2→0，篇幅只小幅下降（[记录](tasks/teaching-phase2/evaluation-2026-11-27.md)第 3 节末）。

- 评估遗留第 3 项已验收并提交（`9defb08`，2026-11-29）：评估脚本改为模型扮演学生（默认，`PROBE_STUDENT=script` 保留旧动作）；重跑后每个概念停 1–3 轮，“偏慢”主要是脚本学生答非所问所致（[记录](tasks/teaching-phase2/student-model-2026-11-29.md)）。

- 评估遗留第 4 项已验收并提交（`2dbf98d`，2026-11-29）：共用指令禁止把概念 id 写进正文和题目；模型学生重跑 45 轮未再出现（[记录](tasks/teaching-phase2/evaluation-2026-11-27.md)第 4 节末）。第 1 项（无正文轮次）用户决定本轮不处理。

下一动作：等待用户指定新任务（第 1 项无正文轮次暂不处理）。推送、合并与发布只按用户明确要求。

## 3. 验证证据

U6（11-27 提交）：单元测试 305/305、`session-loop` 17/17、eslint、`vite build`；浏览器五档整体流程各 15/15、宽屏 49/49、窄屏 24/24；真实模型 A 组 30/30、B 组 18/18。
2026-11-25 二期开工基线（`1fae9f7`，仅文档有改动，Windows / Node v22.22.1）：单元测试 286/286、`session-loop` 17/17；未跑 eslint、构建、浏览器或真实模型。
U5 后（11-26 提交）：单元测试 305/305、`session-loop` 17/17、eslint、`vite build`、浏览器窄屏 24 项与宽屏 49 项通过。
U3、U4 后（11-26 提交）：单元测试 305/305、`session-loop` 17/17、eslint、`vite build`、浏览器模拟接口 49 项通过（含 11-26 滚动结构调整）；未跑真实模型。
U2 后（同日）：单元测试 301/301、`session-loop` 17/17、eslint、`vite build`、浏览器模拟接口检查通过，真实模型 1 主题 6/6 轮。
U1 后（同日，`5aaae13`）：单元测试 290/290、`session-loop` 17/17、改动文件 eslint、`vite build` 通过；DeepSeek `deepseek-flash` 探针 12/12 轮两次；界面未改，未跑浏览器。

文档整理轮（2026-11-24，`391499b` + 工作区，后提交为 `a18d017`，Windows）：单元测试 226/226 退出正常、两份源码 eslint 通过、
`session-loop` 17/17、`vite build` 成功（大 chunk 提示保留）、Markdown 相对链接无断链、
归档 30 项 SHA-256 一致；未跑浏览器或真实模型。

| 范围 | 结果 | 详情 |
| --- | --- | --- |
| 11-21 测试保活与上下文实测 | 当时完整回归 226/226、`session-loop` 17/17；真实端点未验 | [记录](tasks/context-usage-2026-11-21.md) |
| 11-14 文本导出 | 专项 26/26；已推送 main，Vercel success | [记录](tasks/conversation-text-export-2026-11-14.md) |
| 11-14 全量备份 | 本地独立存储恢复通过 | [记录](tasks/data-backup-2026-11-14.md) |

2026-11-25 清理（`a18d017` + 工作区）：单元测试 229/229、`session-loop` 17/17、构建成功；未跑浏览器。
一期文档阶段用 Node 探测过 remark-math 的货币误判与 `#ref:` 链接保留。
历史结果不代表当前工作区已验证。
最终文件落盘及真实设备/真实模型尚未验收；生产数据中未执行导入。

## 4. 未关闭事项

2026-11-25 已逐条核对。只列仍需动作的事项：

| ID | 事实与影响 | 下一动作 / 解除条件 |
| --- | --- | --- |
| B-01 用户验收 | 未在另一设备用真实备份恢复；TXT/JSON 最终落盘未核实（含原 B-04、G-02） | 用户导出、在另一设备导入并续聊，阅读一份 TXT |
| V-02/V-03/V-04 真实端点 | T6 仅在 DeepSeek 一个模型上以脚本验证；其他端点与浏览器内真实模型未验证 | 换端点或模型时复测 |
| C-02 旧用户数据 | v1 历史、旧配置与学习记录键仍兼容读取或备份 | 保留；退役需单独产品决定 |
| C-03 清理余项 | LandingPage、闲置翻译键与依赖、DesignPreview 旧文案 | 见 [清理盘点](tasks/cleanup-2026-11-25.md)，按需处理 |

本轮关闭：P-01 文案已修、P-02 重试作废旧题、C-01 删除 28 个旧源码文件，均未做浏览器确认；G-01 本机产物无仓库动作。B-02、B-03、S-01 是已接受的
边界，不再列为待办，见 [现行知识](knowledge/agent-upgrade.md) §9、§10。
B-04 的 MutationObserver 错误：`src` 中无此调用，来源仍未定位；再次出现时重新立项。

## 5. 知识和历史入口

- [文档导航](README.md)、[Harness 方法](harness/README.md)
- [现行业务与架构](knowledge/agent-upgrade.md)、[阶段总结](knowledge/agent-upgrade-summary.md)
- [ADR-002：完整文件备份](decisions/ADR-002-data-backup.md)
- [ADR-003：教学状态与引用](decisions/ADR-003-teaching-state.md)、[ADR-004：直接引导](decisions/ADR-004-direct-guidance.md)（提议）、[ADR-005：重试作废旧题](decisions/ADR-005-retry-supersedes-questions.md)、[ADR-006：教学方式字段](decisions/ADR-006-teaching-style.md)
- [改动点整理（2026-11-24）](tasks/improvement-points-2026-11-24.md)
- [测试保活与上下文实测验证](tasks/context-usage-2026-11-21.md)
- [文本导出验证](tasks/conversation-text-export-2026-11-14.md)、[旧单条 JSON 验证](tasks/single-conversation-export-2026-11-14.md)
- [全量备份验证](tasks/data-backup-2026-11-14.md)
- [上下文窗口历史报告](research_context_window/report.md)
- [A–G 历史索引](archive/agent-upgrade-2026-11-01/README.md)

学习链路 ADR 和当时实现证据保留在 `eab0f12` 历史中，已被 `11c0c63` 撤销取代。
本轮仅兼容备份残留数据，不改变撤销结论；历史测试和人工验收不等于当前提交已验证。

## 6. 维护方式

开始任务先核对本页和 Git，再按范围读现行知识；用户新授权优先于旧下一步。
稳定结论写知识/ADR，详细证据放任务记录，收尾覆盖当前交接，避免累积完整日志。
不要提交真实备份、密钥、完整本机配置或环境日志；实现、验证、验收和发布分别记录。
