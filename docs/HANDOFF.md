# 当前交接

更新时间：2026-11-30。分支 `dev`；`1fae9f7`（教学一期）已推送 dev 与 main。二期提交 `5aaae13`…`2dbf98d`、三期规划 `0a460d1`、V1 `2b72a4a`、V2 `754f873` 与 V3 `4267993` 只在本地 dev，未推送。
推送状态与哈希以 Git 为准。

## 1. 当前状态

- 主路径为 AgentChatPage：追问与直接教学两种方式可随时切换（下一轮生效），学习计划、四工具、候选答案、引用跳转。
- 宽屏为“书脊”布局：讲解在左，学习路径兼作分界，右侧题卡就地作答；整页一个滚动区。窄屏为“讲解 / 问题”两个标签，复用同一题卡。
- 教学方式存为会话与轮次的可选字段 `teachingStyle`（ADR-006），不新增存储键、不升 schemaVersion；旧代码读新会话按追问续聊。
- 历史可导出 TXT，设置可做完整 JSON 备份与合并导入；上下文占用为输入框内圆环。
- 概念浮窗（三期 V1，已验收）：概念链接、路径节点、计划行、选中文字四个入口打开同一浮窗，旁路调用流式讲解，存为该轮旁注，不进主上下文；可“加进主线”。
- 复盘（三期 V3，已验收）：入口与小测并列，按概念生成结论、步骤、相关图、误解转述（只存来源）与待检验点，只留最新一份；V3 为只读面板，视图在 V4。
- 小测（三期 V2，已验收）：学习路径展开区 / 窄屏计划浮层出题（出题 + 独立核对），模态面板作答、本地判分；结果按 E5 叠加到计划并作为计划工具起点，结论句附在下一条消息；答错题可交给导师或在浮窗里问。
- 学习链路已于 2026-11-03 撤销，只兼容备份残留数据。
- 细节与边界见 [现行业务与架构](knowledge/agent-upgrade.md)。

## 2. 当前任务与下一动作

- 总规划与任务进度看 [ROADMAP](ROADMAP.md)；本页只记当前快照。新会话按 ROADMAP §1 的流程接续。
- 当前任务：[教学三期契约](tasks/teaching-phase3/README.md)，主题“概念与复盘”，拆为 V1–V6（概念展开与针对讲解合为“概念浮窗”）。E1–E11 已于 2026-11-29 决定（E5 按提议）；[任务与判据](tasks/teaching-phase3/TASKS.md) 与 [ADR-007](decisions/ADR-007-concept-asides-quiz-review.md)（提议）已写，规划已提交（`0a460d1`）。V1 已实现，自动、浏览器与真实端点探针均已跑，见 [V1 记录](tasks/teaching-phase3/v1-2026-11-29.md)；试用发现正文几乎没有概念链接，11-30 改主线指令（每轮首次提到计划概念即链）并复跑：教学评估有正文轮 17/27 带链接、计划外 0，其他指标与二期同水平。用户 2026-11-30 验收通过，已提交 `2b72a4a`。V2 小测已实现，自动、浏览器与真实端点探针均已跑，见 [V2 记录](tasks/teaching-phase3/v2-2026-11-30.md)；首轮探针发现标错答案，已改为出题先写解题过程 + 独立核对；用户 2026-11-30 验收通过，已提交 `754f873`。V3 复盘生成与保存已实现，自动、浏览器与真实端点探针均已跑，见 [V3 记录](tasks/teaching-phase3/v3-2026-11-30.md)；用户 2026-11-30 验收通过，已提交 `4267993`。
- 二期已全部完成并提交（U1–U6、D9，`5aaae13`…`5666784`），见 [二期契约](tasks/teaching-phase2/README.md)、[二期评估](tasks/teaching-phase2/evaluation-2026-11-27.md)。评估遗留：第 2 项“继续”推进（`c05a79d`）、第 3 项改为模型学生评估（`9defb08`，[记录](tasks/teaching-phase2/student-model-2026-11-29.md)）、第 4 项概念 id 不进正文（`2dbf98d`）均已验收；第 1 项无正文轮次用户决定暂不处理。
- 一期（T1–T6）已全部验收发布，见 [一期契约](tasks/teaching-phase1/README.md)，分期规划在其 §7。
- 工作区另有用户本地改动 `BrandLogo.jsx`、`DesignPreview.jsx`，不属于任何任务提交范围。

下一动作：开工 V4（复盘视图与概念串联）：按 [TASKS](tasks/teaching-phase3/TASKS.md) V4 实现，替换 V3 的只读 `ReviewPanel`；误解展开原话按 `sources` 查找并容忍找不到；任务提交不含 `BrandLogo.jsx`、`DesignPreview.jsx`。推送、合并与发布只按用户明确要求。

## 3. 验证证据

V3（11-30，验收后提交为 `4267993`）：单元测试 360/360、`session-loop` 17/17、改动文件 eslint、`vite build`；浏览器模拟接口五档各 15/15，回归 V2 100/100、V1 115/115；DeepSeek `deepseek-flash` 复盘探针两轮各 3/3（收紧指令后文字无编号、无第三人称；结论准确，闭包一份有两处转述不准）。

V2（11-30，验收后提交为 `754f873`）：单元测试 351/351、`session-loop` 17/17、改动文件 eslint、`vite build`；浏览器模拟接口五档各 20/20，V1 回归 115/115；DeepSeek `deepseek-flash` 出题探针两轮各 3/3（第一轮 12 题 2 题标错答案；出题 + 核对后 13 题标注答案全对，1 题题干自相矛盾、1 题解析不严谨；核对未实际拦截过错题）。

V1（11-29～30，验收后提交为 `2b72a4a`）：单元测试 335/335、`session-loop` 17/17、改动文件 eslint、`vite build`；浏览器模拟接口五档各 23/23；DeepSeek `deepseek-flash` 浮窗探针 5/5（收紧指令后正文 223–398 字，无反问、无概念 id、不进主线上下文）。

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
| Q-01 小测答案正确性 | 出题与核对是同一模型；真实端点 25 题中首轮 2 题标错，加核对后 13 题全对但核对未实际拦截过 | V6 更大样本人工抽查；必要时核对改用另一模型 |
| C-03 清理余项 | LandingPage、闲置翻译键与依赖、DesignPreview 旧文案 | 见 [清理盘点](tasks/cleanup-2026-11-25.md)，按需处理 |

本轮关闭：P-01 文案已修、P-02 重试作废旧题、C-01 删除 28 个旧源码文件，均未做浏览器确认；G-01 本机产物无仓库动作。B-02、B-03、S-01 是已接受的
边界，不再列为待办，见 [现行知识](knowledge/agent-upgrade.md) §9、§10。
B-04 的 MutationObserver 错误：`src` 中无此调用，来源仍未定位；再次出现时重新立项。

## 5. 知识和历史入口

- [文档导航](README.md)、[Harness 方法](harness/README.md)
- [现行业务与架构](knowledge/agent-upgrade.md)、[阶段总结](knowledge/agent-upgrade-summary.md)
- [ADR-002：完整文件备份](decisions/ADR-002-data-backup.md)
- [ADR-007：旁注、小测与复盘](decisions/ADR-007-concept-asides-quiz-review.md)（提议）、[V1 记录](tasks/teaching-phase3/v1-2026-11-29.md)、[V2 记录](tasks/teaching-phase3/v2-2026-11-30.md)、[V3 记录](tasks/teaching-phase3/v3-2026-11-30.md)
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
