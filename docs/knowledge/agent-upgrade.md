# 问知轩 Agent 业务与架构知识

整理日期：2026-11-01。核对源码基准：`347a6a44f44356102b3e7cd7d6ef393f4c784b2e`。本文件是本轮从历史设计和当前实现提取的现行知识；不改产品协议，不表示本轮重新运行了完整测试或真实模型。历史原件见 [归档](../archive/agent-upgrade-2026-11-01/README.md)，交付规模见 [阶段总结](agent-upgrade-summary.md)。

## 1. 产品目标和边界

问知轩通过苏格拉底式追问帮助学生检查理解。主模型讲解和选择工具，副模型为问题生成分档候选答案，学生选择、手动填写或跳过。一轮所有待答问题被处理后，系统将回答摘要作为下一轮 user 消息继续教学。

产品目前是浏览器内的纯前端应用，模型请求直达配置端点，历史和偏好位于浏览器本地存储。不存在本轮建立的账户、后端持久化、RAG 或组织权限系统。浏览器存储不等于加密保管，不能据“纯前端”承诺 API key 永不泄露。

教学意图是开场按初学者、随后根据实际回答调整深度；先摸底前置知识、缺什么补什么，再用复述/举例/预测检验理解。候选档位是学生自评，不等于已掌握；2–3问是软引导，不为凑数量拆问。静态讲解优先SVG，需要点击/拖拽/参数演示时再用交互HTML。以上由教学指令表达，程序只保证工具集合、状态和协议边界，不保证模型每次都遵守教学策略。

教学效果、候选答案档位是否准确属于产品质量，需要人工或专门评估；协议正确并不能证明学习效果已提升。

## 2. 业务术语

| 术语 | 语义 |
| --- | --- |
| conversation | 一段有固定 ID 的会话，包含多轮 turn |
| turn | 一个用户输入及对应运行、展示片段和问题组；重试在同一轮内整轮替换 |
| run | 一次实际运行，带独立 runId，取消或重试要区分旧运行 |
| tool call/result | 模型提出的调用与程序给出的执行结果，不等于学生回答 |
| question | 已就绪的提问记录，状态为 pending / answered / skipped |
| option | 副模型生成的候选回答，不是标准答案；五档为 none/heard/basic/familiar/expert |
| awaiting_user | 运行已结束、问题可作答；不表示工具 execute 仍在等待人类 |
| parts | 展示/诊断片段，可能包含中断内容；不能直接全部当模型历史 |
| responseMessages | 运行层清洗后的 SDK 协议消息，随后由会话层筛选上下文 |
| modeSnapshot | 本轮创建时的教学模式快照，避免改配置后重解释旧轮次 |

## 3. 主业务闭环

```mermaid
sequenceDiagram
    participant U as 学生
    participant P as AgentChatPage
    participant S as useChatSession/reducer
    participant R as runTeachingAgent
    participant M as 主模型
    participant O as 候选答案服务
    U->>P: 输入学习主题
    P->>S: sendMessage
    S->>R: 配置快照、上下文、runId、取消信号
    R->>M: 正文/工具循环
    M->>R: ask_question（可多个）
    R->>O: 生成候选（并发受限）
    O-->>R: ready 或 unavailable
    R->>R: SDK保留配对的tool result，不再追加本轮生成
    R-->>S: awaiting_user 和清洗消息
    S-->>P: 问题组及展示投影
    U->>S: 逐题选择、手答或跳过
    S->>S: 最后一题处理后汇总为新 user 消息
    S->>R: 启动下一轮
```

同一步出现多个提问调用时逐个处理，不按先返回者裁掉其余问题。问题展示顺序按调用顺序，副模型完成顺序可以不同。学生答案在当前问题上落状态，再按固定模板汇总进入下一轮，避免 UI 直接拼上下文或重复提交。

## 4. 模块职责与当前入口

| 层 | 主要文件 | 职责 |
| --- | --- | --- |
| 应用入口 | `src/App.jsx` | 默认 AgentChatPage；精确 `/design` 显示设计预览，运行时开关已删除 |
| 页面装配 | `src/pages/AgentChatPage/` | 主页面、配置/历史、问题组、错误与旧卡适配；发命令，不接管 reducer |
| 会话控制 | `src/hooks/useChatSession.js` | ID、AbortController、事件派发、配置传入、命令和只读数据 |
| 状态与投影 | `src/utils/conversationState.js` | 纯 reducer、上下文组装、展示投影、派生运行状态 |
| 运行编排 | `src/agent/runTeachingAgent.js` | 三工具装配、预算、并发、停止条件与结束原因 |
| 模型适配 | `src/agent/modelAdapter.js` | 端点规范化、SDK 流事件转换、取消/超时、两处标记清洗 |
| 模式与教学 | `src/agent/modes.js`、`modePrompts.js`、`skills/*.md` | 显式模式与工具集合；只有装配入口使用 Vite raw 导入。教学指令 = `teaching-base.md` + 方式片段（`socratic.md` 追问 / `direct.md` 直接教学） |
| 工具与副模型 | `src/agent/tools/`、`services/generateAnswerOptions.js` | 输入校验、幂等、候选生成或本地结果构建 |
| 持久化 | `historyStore.js`、`historyV1.js`、`useConversationHistory.js` | 存储清洗、v1 投影、启动恢复、保存与列表 |
| 展示 | MessageContent/ToolCallCard/QuestionGroup/AnswerCard/VisualizeCard/ExplainCard | 渲染数据和回调，工具卡不执行工具 |

`normal` 模式注册零工具；`socratic` 注册 `update_learning_plan`、`ask_question`、`visualize`、`explain_card`。用户可见的模式切换控件已裁剪，代码中存在 normal 不代表当前 UI 有可操作入口。

教学方式不是模式：会话与轮次各有可选字段 `teachingStyle`（只存 `direct`，缺失即追问）。会话字段决定之后新建的轮次，运行取该轮字段；重试时先把该轮字段改为当前设置（ADR-008）；切换命令任何时候可用、不起运行。“继续”只在直接教学下可用，来源 `continue`，待答题暂缓，不算学生原话。≥1024px 且有计划或问题时为双栏：左讲解、右侧学习路径（`LearningPath`，兼作分界）与题卡（`QuestionDeck`，用 AnswerCard 的 `embedded` 形态就地作答），由 `LessonPanel` 组合；窄屏为“讲解 / 问题”两个标签，问题标签复用同一个题卡实例，计划在页头计划行；两种布局共用同一棵正文 DOM，整页只有一个滚动区。`cn()` 已登记项目自定义字号，新增字号须同步。见 [ADR-006](../decisions/ADR-006-teaching-style.md)。

主教学指令由模式决定，旧 `mainAgentPrompt` 不自动合入。候选答案提示词仍从配置读取；迁移通知保留关闭状态，但旧入口文案需要修正。

## 5. 工具契约

| 工具 | 输入与校验 | 输出与运行影响 |
| --- | --- | --- |
| `ask_question` | question 去空白 1–500 字符，context 可选、至多 2000（只给副模型，学生看不到；字段描述写明代码和场景要写进题干）；未知字段拒绝，另做模式与本轮重复文本检查，以及先配图、场景可见两种一次性退回 | 程序生成 questionId；ready 结果含 question/options/optionsStatus/nextAction；`nextAction:'await_user'` 触发停止 |
| `visualize` | title 1–80，html 至多 60,000 字符，校验字段与非空 | 返回可渲染 HTML；不等待学生，不触发提问停止条件 |
| `explain_card` | title 1–80，svg 至多 30,000 字符，检查 SVG 形状、viewBox 等 | 返回 SVG 讲解结果及 viewBox；不打断运行 |

三个工具有每运行实例内的调用 ID 结果缓存，已经完成的同 ID 重放可复用结果；这不构成跨刷新或跨服务的 exactly-once 保证，异步提问中尚未完成的并发同 ID 调用也不能仅凭结果缓存宣称严格只执行一次。提问还按修剪后的完整文本去重；它不是语义相似度去重。提问拒绝包括 invalid_input、duplicate_question、mode_not_allowed、internal_error；副模型失败通常是问题 ready 但 optionsStatus unavailable，仍可手动回答。

JSON schema 是第一层声明，工具内手写校验是第二层。SDK 可以在 execute 前产生 tool-error；不能把所有非法参数都描述为必然返回业务 rejected。

候选答案服务现在是单次非流式 `generateText`，强制调用 `submit_options` 作为 JSON 结构化出口；不是旧 ContentParser 标签解析，也不经主运行的 `runModelTurn`。模型提交 `{options:[{level,text}]}`，服务清洗为已知档位、可用文本和稳定顺序，缺档按实际显示，不硬编码始终五条。对特定端点注入关闭思考参数是兼容性处理，不能外推所有 OpenAI 兼容服务均支持强制工具。

## 6. 预算、停止与失败

- 主运行最多 5 步（2026-12-01 由 3 步放宽，给“先配图”退回后画图重提留余量；12-02 起“场景可见”退回共用这份余量），固定 120 秒；副模型最多 45 秒且不超过主运行剩余预算；候选服务并发上限 4，超出排队。
- 重试参数为 `maxRetries:0`，整轮重试由用户命令处理。
- 停止条件是 `stepCountIs(3)` 或最后一步某个 ask_question 结果带 `nextAction:'await_user'`；不是仅看到工具名就停。
- 结束原因保留 completed / awaiting_user / failed / cancelled / limit_reached。
- turn 状态没有 limit_reached，归为 completed；不能据 turn.status 单独还原全部运行结束原因。
- timeout 与 cancelled 区分，`errorKind` 只保存 timeout / failed / null。取消不展示失败错误块。
- 工具不受支持的识别仍含错误字符串匹配；端点只回笼统 Bad Request 时未必识别得出。

原始工具配对不变量的实际边界是：发送给模型的上下文只包含配对消息。取消中的工具展示片段可能仍处于 running；失败/取消轮整体不进入后续上下文，不能承诺任何时刻 UI 都没有未终结工具片段。

## 7. 状态、事件和身份

turn 核心字段：id、runId、modeSnapshot、status、userMessage、modelMessages、parts、questions、error、errorKind。问题包含 toolCallId、id、text、options、optionsStatus、answer、selectedLevel、state。

turn 状态为 streaming / awaiting_user / completed / failed / cancelled / interrupted。question 状态为 pending / answered / skipped。运行状态与待答数量从 turn 派生，不另维护一份可写 isLoading。

规范事件包括：run-started、text-delta、reasoning-delta、tool-input-started、tool-input-delta、tool-started、tool-completed、tool-failed、run-finished，均关联 runId。参数事件比完整 tool-call 更早创建卡片，为 SVG 预览提供部分字符串；预览不等于工具执行成功。

会话层先校验当前 runId 和运行状态，忽略迟到片段。取消时允许对应的最终收尾写回，避免丢失结果；hook 根据 runner 的最终返回统一派发 RUN_FINISHED，避免事件和 Promise 两路重复结束。

重试仅作用于最后一轮（不在生成中、有用户消息即可，完成或等待作答的也行）。2026-12-01 起整轮替换（[ADR-008](../decisions/ADR-008-retry-replaces-turn.md)）：一次 `RETRY_LAST_TURN` 清空本轮 `parts`、`questions`、`modelMessages` 与用量，删除本轮 `asides`、本轮之后交卷与未交卷的小测、`afterTurnId` 为本轮的复盘，换新 runId；hook 同时中止这些旁路调用。计划、引用目录与已讲概念都是投影，随之回到上一轮的状态。来源为 `input` 的消息可传 `text` 编辑后重发，只换文字，小测结论句保留；其他来源只能原样重试。`projectRetryImpact` 给出会删除的图、已答题、旁注、小测与复盘，页面据此在原地确认，全为 0 时直接重试。文本合并与 React key 仍包含 runId 和 partId，用来挡住迟到片段。此前落盘的 `superseded` 旧题照 [ADR-005](../decisions/ADR-005-retry-supersedes-questions.md) 显示，新代码不再产生。

## 8. 三种数据投影

| 投影 | 纳入内容 | 排除内容 |
| --- | --- | --- |
| 模型上下文 | awaiting_user / completed 轮的 user 输入及清洗后配对 assistant/tool 消息；新一轮输入由 hook 补入 | failed/cancelled/interrupted/streaming 历史轮、reasoning、未配对调用、U+200B |
| UI | 有序 parts、工具卡、问题状态、必要错误 | 不把渲染本身当作模型历史或工具执行 |
| 存储 | 明确字段清洗后的会话、轮次、协议与问题数据 | 配置凭据、控制器、函数、reasoning 原文、U+200B 和临时工具参数预览 |

上下文允许 awaiting_user，是因为模型生成已经完成、工具有结果，学生尚未作答。不能笼统写成“只有 status===completed 才能入上下文”。

学生回答模板固定显式列出问题、答案、选项档位或手动输入；跳过明确写出学生未作答。不能用遍历对象所有值拼接的方式构建上下文。

## 9. 历史与恢复的业务语义

- 新键 `chat_histories_v2`，schemaVersion 2；旧键 `chat_histories` 继续兼容读取，列表按 ID 合并，新键优先。
- 新会话和续聊写 v2，不自动批量迁移 v1。用户主动删除可作用两键；重命名优先已有 v2，否则改旧条目的标题。
- 只有续聊过的旧会话才产生同 ID 的 v2 记录；未续聊旧数据仍只存在于 v1。若未来清理旧键，必须先盘点哪些记录已有 v2 副本，不能把“兼容读取”误当成“全部已经迁移”。
- 启动恢复最近更新会话，打开已有会话不会自动重发模型请求；历史 streaming 降为 interrupted。
- v1 由 `historyV1` 现场投影，旧答案卡摊平文本，旧题不恢复成可作答问题；适配不依赖旧 UI/解析器。
- 保存按用户发送、工具完成、作答提交、运行结束四类变化由签名驱动，避免每个流片段落盘；这不等于已经验证浏览器崩溃下具备数据库事务保证。
- 存储失败显式返回原因并提示；配额/不可用/损坏分别处理，不能假装已保存。
- reasoning 保存时剥离，刷新后不再展示原思考块属于当前策略。
- 新旧键仍各自整数组覆盖，没有多标签页写入协调或数据库事务；分键降低迁移风险，不保证永不覆盖或丢失新数据。当前签名只覆盖末轮结构，不支持由此推断任意历史编辑都会触发保存。

### 完整备份与文件迁移（2026-11-14）

当前设置顶部提供“数据备份与迁移”。导出显式白名单内的 v1/v2 历史、模型配置、提示词、偏好与关闭提示状态；退役的学习记录仅兼容保留，不恢复其运行功能。备份为带独立版本号的 JSON 原始存储快照，损坏原文也可导出抢救；未发送草稿、内存 reasoning 和控制器不导出。导入 v2 沿用现有存储清洗，不把 reasoning/临时预览写入历史。

导入支持新版文件与旧版 v1 数组；预览不写入，确认后按各集合 ID 合并，时间较新胜出、同时间保留本机，新旧键的展示仍以 v2 优先。不传播删除、不合并同会话分叉轮次；这是文件手动同步，无账户或云端自动同步。设置覆盖文件中包含的键，缺省键保留。坏文件/本机坏集合阻断导入，写入失败回退已写内容并单独报告回退失败；多键写入不承诺事务或跨标签页协调。

默认完整迁移包括 API Key 和连接地址，界面提示未加密；可取消勾选排除配置连接信息，导入时保留目标设备凭据。此选项不是对任意对话或提示词的秘密检测。传移前检查当前会话已保存，失败可重试；保存签名仅在成功后推进，并保留手动标题。导入后通过命令更新当前会话/历史/配置及表单，不自动发模型请求、不刷新页面，当前草稿保留。

此能力取代此前配置面板“不提供导入导出”的边界；日常历史键和 schemaVersion 不变，不批量迁移旧数据。[ADR-002](../decisions/ADR-002-data-backup.md) 记录格式和取舍，[验证记录](../tasks/data-backup-2026-11-14.md) 区分受控测试、浏览器模拟与实际设备验收。

同日补充单个对话导出后，用户进一步明确需要核心文字聊天记录，并随后要求保留图示代码。历史列表每条记录的下载现为 UTF-8 `.txt`：按“我 / 问知轩”排列正文、问题与实际回答，去掉 Markdown 排版标记、候选项、档位、推理、工具元数据和重复的程序作答摘要。已完成的 explain_card/visualize 结果中 SVG/HTML 源码按讲解位置保留，正文/旧 v1 中的图示代码也保留缩进、空行和原文；不执行代码。未完成预览、失败调用输入和未知工具载荷不导出。v2 使用已清洗记录，v1 优先实际 UI 消息，无 UI 时读旧消息；不导出配置或其他会话。

这取代历史列表原单条 JSON 下载的产品语义。设置中的完整 JSON 备份和导入保持，已有单条 JSON 文件仍可导入；TXT 为阅读投影，不能还原会话状态。当前会话检查保存并拒绝生成中导出；其他已保存会话在当前运行中仍可导出，不切换、不取消运行，不请求模型。文字导出详见[本轮验证](../tasks/conversation-text-export-2026-11-14.md)，原单条 JSON 实施证据见[历史验证](../tasks/single-conversation-export-2026-11-14.md)。

`historyStore` 的结构白名单用于正常业务数据清洗，不应称为对任意嵌套文本或工具 payload 中秘密的通用 DLP。模型配置有独立的本地存储，不能把“历史不含 apiKey”说成“整个浏览器不存 apiKey”。

### 学习计划（2026-11-25）

`update_learning_plan` 由主模型建立并增量更新计划（目标、约定、概念、前置关系、状态、当前位置），程序合并、校验并返回全量快照；不打断运行，`MAX_STEPS` 仍为 3。核心在 `agent/learningPlan.js`。计划没有独立存储：当前计划是状态合格轮次 `modelMessages` 中最近一份合格快照，失败、取消、中断轮不计入；运行中取本次运行已完成的更新用于显示。

`verified` 须引用学生原话，只认自由输入、手答与计划调整要求（`collectStudentTexts`），点选的候选答案、少于 4 字的片段和纯自评不算，同一句话只能验证一个概念；不合格降为 `claimed` 并告知原因，同一轮提示更正一次。点选正确时由教学指令要求换新例子请学生手写理由。程序不能判断学生是否真的理解。约定随每题材料发给副模型。

页头下常驻行 `PlanBar` 展示计划并可提交调整。`REQUEST_PLAN_CHANGE` 立即续轮并暂缓待答题，是“有待答题不能发送”的例外；消息来源为 `plan_request`，学生原话单独存 `requestText`。旧会话无计划时按需新建。旧代码会把该来源清洗为 `input` 并丢弃 `requestText`，计划显示为通用工具卡。

### 引用与跳转（2026-11-25）

`explain_card` / `visualize` 的就绪结果带程序生成的 `refId`（`fig-` + 6 位）；`agent/references.js` 负责编号、收集与解析。正文用 `[文字](#ref:fig-…)`、`[文字](#concept:id)`（三期 V1 起，计划里的概念每轮首次提到即链，含没讲过的，点开是概念浮窗），题目用可选 `refs`（至多 3 个，本轮刚画的图写 `latest_figure`）；未知引用忽略并在结果中告知模型。概念指向它最近一次成为当前概念的轮次。题干要学生想象树、图、几何等结构或条件繁多时，共用指令要求先在正文画出题目已给的样子（不画答案）再用 `latest_figure` 引用，一轮通常一到两张图。2026-12-01 起程序兜底：`looksStructural`（含树、节点、数组、链表、有向/无向图、顶点、区间、坐标、三角形、电路、表格、矩阵，或 3 个以上数字）且本轮没画图、题目没引用图时，`ask_question` 以 `needs_figure` 退回一次；同一道题原样重提即放行，退回不记入去重。同一步有这类退回时停止条件不触发，让模型画图重提；页面不显示这条退回。程序不判断图是否画对、是否泄露答案。

**题干场景可见**（2026-12-02，[记录](../tasks/question-scene-terms-2026-12-02.md)）：学生只看得到题干和正文，`context`、`answer` 都看不到。试用中模型把双线程代码只写在 `context` 里，学生两次问“线程 2 在哪里”；改过例子后又写“其他代码不变”。共用指令要求：题目基于代码时完整代码以代码块写进题干（放不下就在本轮正文贴出再问），改过的例子贴改后的完整版本并注释改动行，不把代码画成图代替代码，不引用与当前代码不一致的旧图。程序兜底：`refersToScene`（具名线程如“线程 2”“线程 A”，或“上面的代码”“前面的例子”“其他代码不变”这类回指）命中、题干没有反引号代码、本轮正文也没有围栏代码块时，`ask_question` 以 `needs_scene` 退回一次；规则与停止条件同 `needs_figure`（原样重提放行、不记去重、同一步有退回不停、页面不显示）。这是关键词启发式：已写全场景的“线程 A”题会被误退一次，未用这些说法的缺场景题拦不住；程序不判断代码是否写全。

**题里不出现没讲过的东西**（同日）：试用中题干直接用了 AtomicInteger、“自旋”，正文没讲过，学生自称会 CAS 不代表认识这些周边术语。共用指令要求先在正文用一两句讲清再提问，讲不清就换问法。计划外的术语（类名、API、专有名词）首次出现时写 `[说法](#term:术语)`，见下节概念浮窗。

`projectReferences` 给出页面可跳转的目录与“图 N”编号。跳转在页内比对 `data-ref-target`，不拼选择器、不改地址；失效引用显示为普通文字。从答题卡跳转只隐藏卡片，草稿保留。被引用内容（标题与所在轮讲解开头 500 字）作为材料发给副模型，优先级在约定之后、本轮正文之前。旧图没有 `refId`，照常显示但不可引用；旧代码丢弃 `refs`。

### 候选答案材料与调试（2026-11-25）

`services/buildOptionContext.js` 组装材料：主模型写的 `answer`（参考答案，学生界面不显示）与 `context`、学习计划的约定、题目引用的内容、本轮正文、学生本轮输入；`context` 为空时才附最近 6 轮历史兜底，写“无”视为声明无依赖。总预算 6000 字，按上述顺序优先保留。图只放标题；工具结果、源码、候选项与 reasoning 不进入。`context` 在工具声明中必填，手写校验仍允许缺省，漏写不拒绝问题。材料、问题与防编造约束放在同一条 user 消息，system prompt 仍由配置决定。学生本轮输入会发送到副模型端点。

调试沿用 `developerMode` 开关键。打开后运行层经 `onDebug` 旁路回调产生记录，不进事件流、reducer、历史或备份；不含端点与密钥，只存页面内存，最多 40 条，关闭即清空。主模型记录是本轮首次请求的内容，不含后续步骤的工具往返。

### 直接讲解（2026-11-25）

未作答问题的处理方式由可选字段 `resolution` 表示，状态仍是 skipped：`superseded`（旧版本重试作废，ADR-008 起不再产生）、`explain`（请求直接讲解）、`deferred`（因该请求而暂缓），缺省为普通跳过。`EXPLAIN_QUESTION` 在一次转换中处理目标题与同轮其余待答题并立即续轮，是“全部处理完才续轮”的例外；正常作答与跳过不变。三者的汇总文案、界面标签与 TXT 各自区分，见 [ADR-004](../decisions/ADR-004-direct-guidance.md)。

### 概念浮窗与旁注（2026-11-29，三期 V1）

就某个概念或某段话单独讲，默认不打乱主线。四个入口打开同一个浮窗：正文里的概念链接、宽屏学习路径节点（展开时连同概念名）、窄屏计划行里的概念、选中讲解或题目里的文字后出现的“问一问”。2026-12-02 起多一个入口：正文或题干里的术语链接 `[说法](#term:名称)`（`#term` 缺名称时用链接文字，名称至多 40 字），用于计划外的术语；它不是引用目标，不进引用目录，首问“「术语」是什么？它在这里起什么作用？”。正文概念链接与路径节点从“跳转”改为“打开浮窗”，浮窗里有“跳到原讲解”；图的链接与题目引用仍是跳转。没讲过的概念也能问。

正文概念链接要靠主线模型写出。二期的指令只要求链“之前讲过的概念”，实测几乎不出现（二期评估 15 轮 0 个），V1 改为 `teaching-base.md`：每轮正文第一次提到计划里的概念（讲过、正在讲、没讲到的都算）就写 `[自然说法](#concept:id)`，每个概念每轮只链一次，不为加链接而提概念。渲染层只认计划里存在的 id，其他的显示为普通文字。模型偶尔把整个链接包进反引号，会渲染成代码原文；12-02 起两个 Markdown 渲染器先用 `unwrapCodedLinks` 去掉只包着 `#ref` / `#concept` / `#term` 链接的反引号（围栏代码块内不动），指令也写明链接不放进反引号。链接出现率由 `probe-aside.mjs` 与 `eval-teaching.mjs` 统计。

- **旁路调用**：`agent/services/sideCall.js`。`streamAside` 经 `runModelTurn` 单次流式、无工具，用主模型配置快照，默认 90 秒，`maxRetries:0`；`generateStructured` 一次 `generateText` + 强制提交工具（供 V2/V3），对 DeepSeek/智谱注入关闭思考（与候选答案服务共用）。结果分 ok / cancelled / timeout / failed / invalid，失败只带状态码；推理内容不进返回值。SDK 的 `jsonSchema` 不校验类型，结构化结果由调用方的 `normalize` 把关。
- **材料**：`buildAsideRequest`（`conversationState`）+ `agent/services/conceptAside.js`：计划目标与约定、所问概念及前置概念名、选中片段（≤300 字）、讲解（概念取它成为当前概念的那一轮，否则取旁注所在轮，含该轮题干），总预算约 6000 字，讲解过长时以片段为中心截取；引用链接只留文字。材料只附在首问前，之后是浮窗内问答。指令 `agent/skills/aside.md`（经 `modePrompts.ASIDE_PROMPT` 读取）：只讲所问、不展开其他概念、正文 300 字以内、不提问、不改计划、不写概念 id；DeepSeek 实测正文 223–398 字，篇幅是软约束。
- **状态**：旁注挂在入口所在轮（`turn.asides`，可以不是最后一轮）；概念入口不在某一轮里时挂在讲它的那一轮，没讲过则挂在最新一轮；同一轮同一概念复用已有旁注。术语旁注按片段锚点保存（`anchor:{quote:术语}`），不新增字段、不改存储格式，挂在链接所在轮（题卡带轮次标记），找不到挂最新一轮；同一轮同一术语复用已有旁注；旧代码读到时显示为普通划词旁注。字段 `{ id, anchor:{conceptId?|quote?}, messages:[{role,text}], status, createdAt }`，状态 streaming / completed / cancelled / timeout / failed / interrupted。reducer 动作 `ASIDE_STARTED`（新建、追问或重试）/ `ASIDE_DELTA` / `ASIDE_FINISHED` 按 `asideId` + 本次调用 `runId` 守卫，迟到片段丢弃；流式文本在 `pending`，只有成功收尾才记为一条回答。一个旁注最多问 6 次，一轮最多 20 条。旁路调用与主运行各有取消信号，主运行进行中也可用；打开历史、新会话、卸载时中止。
- **隔离**：`buildModelContext` 不读旁注；浮窗里的问答不算学生原话。“加进主线”（`ASIDE_REQUESTED_IN_MAIN`）新开一轮，来源 `aside_request`，消息“请讲讲「概念名」。”或“请讲讲这段：「片段」”，学生在浮窗里写过追问时附“我的问题：…”并把这句存为 `requestText`（算原话）；首问与选中片段是程序生成或原文，不算。待答题暂缓，主运行进行中不可用。
- **存储与导出**：`historyStore` 白名单保留 `asides`（运行中的存为 `interrupted`，`pending`、`runId`、状态码不入库）与来源 `aside_request`；保存签名覆盖所有轮的旁注结束态与条数，流式片段不触发保存。TXT 在该轮末尾以“旁注 · 我 / 旁注 · 问知轩”列出问答。旧代码读新会话会丢弃旁注、把 `aside_request` 当 `input`，见 [ADR-007](../decisions/ADR-007-concept-asides-quiz-review.md)。

### 小测（2026-11-30，三期 V2）

按讲过的概念出单选题，本地判分，结果改变掌握状态（ADR-007 / E5）。入口在宽屏学习路径展开区与窄屏计划浮层（复盘视图入口随 V4）；面板为模态 `<dialog>`。

- **出题**：`agent/services/generateQuiz.js`，主模型配置快照，两次结构化调用：出题（指令 `skills/quiz.md`，经 `modePrompts.QUIZ_PROMPT`；每题先写 `solution` 再给 `answerIndex`，`solution` 不保存）→ 独立核对（只给约定、题干与选项，模型再解一遍，填 -1 表示无唯一正确项）；对不上的题丢弃，重编号后打乱选项。材料 `buildQuizSource`（`conversationState`）+ `buildQuizMaterial`：目标、约定、讲过的概念（名称、id、当前状态）及其成为当前概念那一轮讲解的开头，总预算约 8000 字。不足 2 题为 invalid；生成状态只在 hook 内存（generating / failed），可停止，换会话丢弃结果。
- **规则**：`agent/quiz.js`。题目清洗（概念须在讲过的里，3–4 个不重复选项，正确项下标合法，2–5 题）；`gradeQuiz` 按概念汇总；`applyQuizResults`：有错 → `gap`（去掉证据），≥2 题全对 → `verified`、证据「小测 n/n 正确」，1 题答对只把 `unknown`/`gap` 升为 `claimed`。
- **叠加**：计划投影 = 最近一份计划快照 + 交卷时最新一轮不早于快照所在轮的小测（按交卷时间）。`useChatSession` 在有小测时给运行层传 `initialPlan`（叠加后的）与 `quizEvidence`（概念 → 「小测 n/n 正确」），计划工具以它为起点，模型重复提交这句证据时照收；导师之后的快照已含叠加结果，旧小测不再叠加，导师基于新作答的改动为准。
- **告知导师**：交卷后新开的第一轮，`reduceSession` 在用户消息上附 `quizNote`（各概念对错数与现在的状态，程序生成），`buildModelContext` / `contextForRun` 拼在学生消息之后；不算学生原话，题目全文不进入；附在失败或取消的轮上时下一轮重附。答错的题可“交给导师”（`QUIZ_FOLLOWUP`，来源 `quiz_followup`，消息为题干、选项、所选、正确项与解析，待答题暂缓）或“在浮窗里问”（旁注锚点 `{ conceptId, quiz }`，材料多【学生答错的小测题】）。
- **存储与导出**：会话可选字段 `quizzes`（最多 5 次，同时一份没交的），`historyStore` 逐题校验、结果按作答重算；用户消息可选 `quizNote`。保存签名含小测 id、交卷时间与附给的轮次。TXT 在末尾按题列出“小测 i/n ✓/✗”。

### 复盘（2026-11-30，三期 V3）

按概念整理学过的内容，不改计划、不进主上下文（ADR-007 / E6、E7）。入口与小测并列（`PathEntry`），在学习路径展开区与窄屏计划浮层；计划里概念都讲过且没有复盘时入口强调提示。呈现在复盘视图（V4，见下节），可导出 HTML 副本（V5）。

- **材料**：`buildReviewSource`（`conversationState`）：叠加小测后的计划、讲过的概念（状态、前置名、小测累计成绩、成为当前概念那一轮的讲解、讲它期间画的图）、编号后的学生作答。作答种类分手写、点选（不是学生写的）、跳过、请求讲解、暂未作答、学生自己写的消息；消息算到这一轮开始前的当前概念，题目与图算到这一轮更新后的；作废与待答的题不算。`buildReviewMaterial` 总预算约 8000 字，讲解约占一半，作答超预算时保留最近的并注明省略。
- **生成**：`agent/services/generateReview.js`，主模型配置快照，一次结构化调用（指令 `skills/review.md`，经 `modePrompts.REVIEW_PROMPT`）。输出每个概念的结论、2–4 个步骤、相关图 `refId`、误解（转述 + 作答编号）、待检验点，以及全局总结。生成状态只在 hook 内存，可停止，换会话丢弃。
- **校验**：`agent/review.js`。只留讲过的概念并按计划排；图编号、作答编号必须存在，否则丢弃该项；误解转述与学生原话（手写作答、自己写的消息）忽略空白后逐字重合超过 20 字则丢弃；没有总结或合格概念为 invalid。误解的作答编号换成来源 `{ turnId, questionId? }` 再保存，不复制原话。
- **存储**：会话可选字段 `review`（只留最新一份，`REVIEW_CREATED` 替换），`afterTurnId` 为开始生成时的最新一轮，之后又有新轮次时提示可重新生成；`historyStore` 逐项校验；保存签名含复盘时间。

### 复盘视图与 HTML 副本（2026-11-30，三期 V4、V5）

- **视图**：`ReviewView` 放在讲解列（`#lesson-lecture`）里：宽屏占讲解区、右侧学习面板保留；窄屏占满主区域，计划行（只隐藏不卸载）、标签栏、输入框隐藏。讲解只隐藏不卸载，返回时恢复滚动位置、焦点回到入口。顶部有返回、重新生成、导出 HTML 与“附上原话”。
- **概念图**：`ConceptGraph` + `utils/conceptGraph.js`：整个计划按前置关系分层（没有前置在第 0 层，否则为前置最大层 + 1，同层按计划顺序），连线按节点实际位置测量、随尺寸重算；状态色同学习路径；有复盘卡片的节点点击滚到卡片，没讲过的虚线、不可点。
- **概念卡**：结论、步骤、相关的图（点开用 `MessageContent` 渲染原工具块，沙箱不变）、误解转述（“看当时的原话”按来源经 `findReviewOriginal` 回原轮查找，作废或找不到时说明，只在应用内）、待检验点、“跳回原讲解”（先关视图再跳，“回到原处”回到关视图时的位置）、“问一问”（概念浮窗）。
- **HTML 副本**：`utils/reviewHtml.js` 生成单文件：标题、目标、生成时间、总结、概念图（程序绘制的内联 SVG）、各概念的结论、步骤、相关的图、误解转述、待检验点。交互图放 `sandbox="allow-scripts"`、静态图放 `sandbox=""` 的 srcdoc iframe，沿用应用的 srcDoc 与 CSP；整页不加 CSP（srcdoc 继承外层策略会拦掉交互图的 CDN 脚本），只含转义文字与一段只认本页图 iframe 消息的高度脚本。“附上原话”默认不勾；不含配置、端点、密钥、推理、候选答案与计划证据。文件名“会话标题-复盘.html”，标题经 `useConversationHistory.titleOf` 从存储读取。

### 公式渲染（2026-11-25）

教学正文、问题磁贴与答题卡共用 `utils/markdownMath.js` 的插件配置。KaTeX 样式由 `main.jsx` 打包引入，不再加载 CDN 样式；`katex` 按锁定版本列为直接依赖。`escapeCurrency` 只改渲染输入，避免 `$5，$10` 被当成公式，不改动已存内容、模型上下文或 TXT 导出。判断是启发式的：以数字开头，且下一个 `$` 前为空白、后跟数字或中间夹普通中文时视为货币；因此 `$5 $` 这类写法会按原文显示。未支持 `\( \)`、`\[ \]` 定界符。

## 10. 生成内容的信任边界

VisualizeCard 的 iframe 使用 `sandbox="allow-scripts"`，没有 allow-same-origin；CSP 禁止 connect-src，但允许指定脚本 CDN、字体和 https 图片。高度通信校验消息来源。该组合隔离宿主 origin 能力，但不是零网络环境，不能声称所有外部请求被禁止。

ExplainCard 就绪态使用空 sandbox 和限制性 CSP，不给模型脚本执行权限；流式态允许宿主桥接脚本，模型增量经标签/属性过滤再进入 DOM，桥接校验消息来源。参数文本可能还未形成合法最终工具输入，最终结果与流式预览须区分。

这些是源码中可见防护，不是本轮已完成的攻击面审计。应继续评估外部资源、任意生成 HTML、CSP/导航行为、SVG 过滤覆盖、消息通信和持久化载荷；本轮没有发起安全测试。

## 11. 兼容依赖和清理边界

新路径仍使用 AnswerCard → MarkdownRenderer，以及 ModelConfigPanel、ConfigManager、SettingsSection、AnswerWaitSettings、useMediaQuery、answerPreferences、候选提示词服务。不能按“旧组件目录”整体删除。questionAdapter 只保留现行答案适配函数。

旧 ChatPage 及专用 hooks/lib/解析器/旧 UI 共 28 个文件已于 2026-11-25 按用户要求删除，清单见 [清理盘点](../tasks/cleanup-2026-11-25.md)。2026-12-01 第二轮又删除 LandingPage、ui-review 入口、三个无引用依赖和旧翻译键；`/design` 是现有的开发预览入口。历史兼容和旧配置键的退役需要单独产品决定。

### 学习链路撤销（2026-11-03）

用户要求撤销学习链路；`eab0f12` 的实现与 ADR-001 已整体撤回，原设计及验证证据保留于该提交的 Git 历史，其“已接受、等待验收”结论由本次撤销取代。当前页面不展示链路，不再调度副模型提取或读写 `learning_journals_v1`。源码撤销不清除已有浏览器学习记录，也不迁移或删除会话、模型配置；如果将来恢复功能或清理该键，需另行评估已有数据兼容。

原提交捆绑的 `node-linker=hoisted` 配置与候选服务超时测试保活修复一并撤销，现有安装目录未重建。当前依赖安装可用性不能外推为重新安装后的可用性；超时用例的保活问题已于 2026-11-21 在测试辅助 `hangingFetch` 内独立修复（计时器保持 ref、abort 时清除），完整自动验证结果见当前交接。

### 上下文窗口显示（2026-11-03）

输入框下方常驻上下文估算占用、总容量与占比，点击查看分类和最近主模型请求的实测 input/output。估算基于当前模式系统指令、实际工具 schema、`buildModelContext` 的合格历史、正在生成的可见内容与草稿；不是模型 tokenizer，不含 reasoning、旧运行片段、失败历史或临时预览，不进入模型消息或存储。

运行层只取 SDK 最后一步 usage，避免多步工具循环重复累加 prompt；v2 turn 可选保存经过数字白名单清洗的 `contextUsage` 和 `usageModel`，旧记录缺省为 null，schemaVersion 与历史键不变。重试清空、迟到事件沿用原守卫；缺实测时不显示假零值。当前估算与最近请求实测是两个口径。

### 上下文占用改为实测基准（2026-11-21）

主显示数字由 `measureContextTokens` 计算，替代 11-03 的纯字符估算口径。基准取最近一个可进上下文（completed / awaiting_user）、`usageModel` 等于当前主模型且有合法 usage 的轮次，取值 `input + output − reasoning`（思考不回传模型）；只有基准之后的轮次、生成中的可见内容和草稿按原字符估算叠加。界面为输入胶囊内发送按钮左侧的低存在感圆环（窄屏只显示圆环，sm 起附百分比或 token 数，≥80% 才变暖色），不再单独占一行；点开面板按 `measured` / `mixed` / `estimated` 标注口径，说明文字移入口径标签的悬停提示，有估算成分时保留“≈”。无基准（新会话、切换模型、旧记录）时退回完整估算。

`sanitizeTokenUsage` 新增可选 `reasoningTokens`（来自 SDK `outputTokenDetails.reasoningTokens` 或旧字段），仅保留大于 0 且不超过 output 的整数；OpenAI provider 缺少明细时报 0，不存储。旧记录缺该字段仍合法，schemaVersion 与历史键不变，不迁移数据。已知近似：基准反映当次请求的系统指令与工具，之后切换模式不重算；基准最后一步的工具结果未加入。

容量优先主模型配置 `contextWindow`；只为核实过的官方 DeepSeek HTTPS 端点和准确模型名提供静态默认值，其余未知且不计算百分比。模型或端点切换清除手动容量；配置与旧版本兼容，不批量迁移、不清空数据、不自动压缩或截断。实现入口为 `utils/contextWindow.js`、`utils/tokenUsage.js`、`agent/contextSchemas.js` 与 `AgentChatPage/ContextWindowIndicator.jsx`；来源和验证见 [调研与实施](../research_context_window/report.md)。

## 12. 证据、已知问题和修改入口

本轮只做源码核对与资料整理。A–F 历史自动项、真实模型证据、G 人工验收和当前回归缺口见 [阶段总结](agent-upgrade-summary.md)。下一动作和未关闭问题由 [短交接](../HANDOFF.md) 维护，不在本文复制会话日志。

修改教学行为读 skills/modes；修改工具契约读 tools 和对应测试；修改并发与停止读 runTeachingAgent；修改流协议读 modelAdapter/hook/reducer；修改恢复读 historyStore/historyV1/useConversationHistory；修改生成展示读工具和 iframe/CSP 两侧。

锁文件基准包含 `ai 6.0.177`、`@ai-sdk/openai 3.0.63`、`zod 4.4.3`、`react-markdown 9.1.0`。历史文档中的 react-markdown@10 不是当前依赖事实。依赖版本后续可按任务改变，变更应带相应验证和记录。
