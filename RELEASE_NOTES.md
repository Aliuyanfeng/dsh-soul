# dsh-soul Release Notes

`dsh-soul` 为 DeepSeek Harness（DSH）提供「个性化设置」能力：通过 Web 设置页或斜杠命令配置「关于你」（昵称、职业、介绍）、回复风格和语调、特质（标题和列表 / 表情符号 / 表格 / 亲切程度 / 热情程度）、回复长度偏好、输出语言与自定义指令，配置实时编译为 system prompt，**下一次请求即生效**（section 每次装配重算 + 活动会话主动注入，双通道兜底）。

## 功能

**设置页**
- 启用开关、「关于你」（昵称 / 职业 / 介绍）、「特质」（回复风格和语调 / 标题和列表 / 表情符号 / 表格 / 亲切程度 / 热情程度 / 回复长度）、输出语言、自定义指令
- 人设预设分组：7 个内置人设（随插件提供、不可删除）+ 保存当前为预设、一键使用（★ 标记当前匹配项）、删除（二次确认）；每行摘要显示风格与「偏离默认值」的维度，便于横向比较；**导出 / 导入预设包**入口在「高级选项」内（只搬自建预设及其上传的插画，合并新增、不覆盖同名、可撤销）
- 交互与界面分组：`set_persona` 确认模式、输入框快捷开关、引用作为上下文、侧栏人设总览入口（输入框光轨见下行）
- 输入框光轨：Agent 回复中时输入框边框的流光动效——开关、预设色板 + 取色器 + 十六进制输入、流动速度（慢 / 中 / 快）、光带粗细（细 / 中 / 粗），以及随配置实时联动的效果示例
- 关键字段带 ⓘ 提示图标；保存 / 重置结果以内联提示展示（成功绿字、失败红字，与宿主模型设置页同款形态），失败时页面内另有错误条
- 八语文案（跟随界面语言）；dirty 检测（无改动禁用保存 + 未保存提示）；保存结果区分「已保存 / 无变化」
- 提示词预览折叠区（只读）：无未保存编辑时展示「当前生效提示词」；一旦表单有改动，就改为在保存前编译草稿、展示「保存后将生效的提示词」——边改边看（停止输入 400ms 后自动重编译），并在保存 / 重置 / 应用预设后自动刷新；未通过校验的字段会如实列出、且不计入预览，避免「预览悄悄用了旧值」
- **变更记录**：每次配置改动都留痕（时间 · 来源 · 字段级 `原值 → 新值` + 预设库与工作区绑定事件明细），导入包有独立「导入预设」徽标，可**撤销**（连同预设库与绑定改动）、可**恢复被删的预设**、可**清空**。入口在**插件详情页**（宿主的插件管理 → 已安装插件 → dsh-soul），设置页只在「人设预设」展开区给出指引；保留条数在详情页该区块内可调（50 / 100 / 200 / 500，默认 200），与「清空记录」并排在「变更记录」标题行右侧；时间线为横向轴 + 圆点，展开明细为「原值 / 新值」卡片行。详见下方 v0.8.0 段

**Soul 人设总览**（侧栏面板，**默认关闭**；设置页「在侧边栏显示人设总览」打开）
- **默认不占侧栏位置**（Issue #3）：开关关闭时侧栏图标会被真正注销（不是隐藏），位置让给别的插件；`main` 面板常驻，设置页的「打开人设总览」按钮任何时候都能进
- 侧栏入口「个性化」→「Soul 人设总览」，打开中间列的主面板。三段结构：**当前生效**（全局人设 + 就地切换）·**工作区**（人设覆盖 + 展开后的会话清单 + 就地改绑）·**预设库**（只读清单，指引去设置页增删改）
- **会话口径与左侧栏一致**：注册表成员 − 归档 − 子代理会话。任一环节缺服务时如实标注（数字可能偏大），不静默给出错数
- **会话标题**直接读宿主已维护的标题投影（`sessions.list` 快照里的 `projectionValues.title`），**零日志读取**，第一屏就有标题；不走「折叠整条事件流」那条要几秒的路径
- **会话行可点击**跳到该会话（键盘 Enter / Space 亦可）；拿不到 `uiWorkspace` 服务时不带可点样式，不画点不动的按钮
- **空会话如实标注并默认隐藏**：从未产生 user/assistant 消息的会话（只有系统事件与插件注入的人设快照）折叠不出标题，界面标为「（空会话 · 未开始对话）」并默认收起，末尾留一行「显示 N 个空会话」的开关
- **切回面板自动重拉**：订阅 `soulController` store 的关键字段指纹（人设库 / 工作区绑定 / 人格字段），别处改了人设或绑定，面板自动跟上；同时监听 `layout.panelInfo` 的 `activePanelId`，切回本面板也重拉一次
- **面板自滚动**：展开多个工作区后内容变长时，沿祖先链找到真正裁剪内容的容器，用它的可见高度作上限，预设库不会被顶出视野

**引用作为上下文**（**默认关闭**；官方 `dsh-message-quotes` 已内置更合适的入口）
- 在回答里选中一段文字 → 点「引用」，它作为**运行时上下文**随下一轮请求送达模型：**不进你的消息正文，也不写进对话历史**
- **为什么默认关闭**：DSH 自带 `@deepseek-ai/dsh-message-quotes`（「消息引用」：选中文本 → 引用），**交互入口与本功能完全相同**，但引用会插入输入框、成为可见可编辑的 Markdown 引用块。官方形态更符合预期，本插件不抢这个位置；只有「引用不该进正文」的场景才需要到设置页开启
- 开启后，发送过的消息上方会留一枚「N 个已选文本片段」胶囊，hover 看引用原文。胶囊按**消息唯一 id** 绑定（`user/message` 的 `data.id` = DOM 的 `data-chat-node-key` 尾段），不随轮次迁移，也不会被后续消息顶掉
- 排队消息不带引用：队列项数量减少时引用立即失效 —— 它只属于「我按发送的那一条」

**斜杠命令**（输出语言跟随配置 `language`：zh / en / ru / ja / es / fr / de / pt）

```text
/soul show        查看当前配置（含确认模式与预设数量）
/soul set k=v     修改配置项（如 /soul set style=humorous language=en；特质：tables=more replyLength=concise；光轨字段：trailColor / trailSpeed / trailWidth / trailEnabled）
/soul save <名>   保存当前配置为人设预设（内置名不可占用）
/soul use <名>    应用人设预设（内置预设同样可用）
/soul list        查看人设预设（✔ 标记当前匹配项；内置项带 [内置] 标记；并报告每个预设覆盖的维度数）
/soul del <名>    删除人设预设（delete / rm 别名；内置预设不可删）
/soul confirm     应用待确认的人设变更（确认模式）
/soul reject      拒绝待确认的人设变更
/soul reset       重置默认值（保留人设预设库）
/soul enable      启用
/soul disable     禁用
/soul <昵称>      设置昵称（保留原始大小写）
```

**配置与集成**
- 持久化：`$DSH_HOME/soul-config.json`（用户预设存于同文件 `personas` 字段；内置人设只在代码 `lib/personas.mjs` 里，不落盘，因此升级时自动更新、也无法被删除或篡改）
- 服务：`soulConfig`（`getConfig` / `updateConfig` / `getSystemPrompt` / `resetConfig`）
- HTTP API：`/api/soul/config`（GET/POST）、`/api/soul/prompt`（已生效提示词）、`/api/soul/prompt/preview`（POST 草稿，不落盘、不影响生效提示词）、`/api/soul/config/reset`、`/api/soul/status`（GET，诊断两条送达通道与配置状态）、`/api/soul/personas`（GET）、`/api/soul/personas/save|use|delete`（POST）、`/api/soul/export`（GET，导出预设包）、`/api/soul/import`（POST，导入预设包）
- 输入校验：字段白名单、类型、长度上限与枚举校验，HTTP 保存 / `/soul` 命令 / `set_persona` 工具 / `soulConfig` 服务共用；非法或超限字段整单拒绝
- Agent 工具：`set_persona`（需宿主安装 `@deepseek-ai/dsh-tools`；缺失或不兼容时自动跳过，其余功能不受影响；确认模式下返回 `pending` 提议）
- 插件图标：`package.json` 的 `icon` 指向 `assets/icon.svg`（36×36 viewBox，随 npm 包发布）
- 设置导航图标：设置面板左侧「个性化」那一项显示与插件图标同一套几何的图标（DSH 的导航图标按 section id 硬编码、插件声明不了，故由客户端做 DOM 替换，见下）

## 已知限制

- 安装 / 升级后需完全重启 DSH 并刷新浏览器，设置栏目才会出现
- 保存配置后在**下一次请求**生效：配置变化同时走 system prompt section（每一步装配时重新求值）与活动会话注入（保存后主动推送快照），不会打断进行中的请求，也不会改写历史消息
- 有效配置变化会在会话里留下一条 `[dsh-soul 个性化配置已更新]` 消息（user 角色）——它是「即时生效」的可见载体；纯外观配置（输入框光轨）只落盘，不产生该消息
- 两条通道**缺一不可**：底座是宿主「每步重新装配 + 不对函数式 section 文本做缓存」，`npm run verify:host` 用宿主的真实实现直接验证它；而本版实测证明**只有底座不够**（会话进行中改配置不生效），因此注入是必需的第二条通道，不要单独删除（见 `DEBUGGING.md` 3.5）
- 「改了配置不生效」有三处可查：`/soul show` 末尾的「送达」行、`GET /api/soul/status`、设置页的提示条（`configError` = 配置读不出来；`deliveryWarning` = 配置送不到活动会话）
- 配置文件**损坏**时普通保存会被拒绝（以免以默认值为底覆盖你的内容），设置页的**重置**是逃生口：它把损坏文件另存为 `soul-config.json.corrupt` 后再写入默认值
- `npm run verify` 里可能包含**跳过**（无浏览器 / 定位不到 DSH）：跳过会显式打印未执行的断言数，但退出码仍为 0；需要「跳过即失败」时用 `npm run verify:strict`
- 仅支持 `web` 平台客户端

## 兼容性

peerDependencies（DSH 在装载插件前校验，**比较对象是 DSH 运行时版本**，即 `@deepseek-ai/dsh-app-boot` 的 version）：

| 包 | 范围 | DSH 是否校验 |
| --- | --- | --- |
| `@deepseek-ai/dsh-llm` | `>=0.1.1-rc.2 <0.5.0-0` | 是 |
| `@deepseek-ai/dsh-tools` | `>=0.1.0-rc.6 <0.5.0-0` | 是 |
| `@deepseek-ai/cordis` | `^4.0.1 \|\| ^4.0.5-alpha.1` | 否（名称不以 `@deepseek-ai/dsh-` 开头，不参与判定） |

即支持 DSH **0.1.x 至 0.4.x**（含 prerelease）。DSH 进入下一条线后需重新评估再放宽，流程见 `PUBLISHING.md`。

用 `npm run verify:compat` 可在升级 DSH 后一条命令确认声明是否仍然成立（见 `DEBUGGING.md` 第四节）；`npm run verify:host` / `npm run verify:e2e` 另可确认「改配置 → 下一轮生效」这条链路在升级后依然成立。

---

## 版本历史

### v0.20.1（2026-12-30）

本轮是 `v0.20.0` 之后的体验打磨：会话清理与筛选按需收敛、按钮口径与保存模型统一，不改配置语义与提示词生效通道。

**体验原则清单收尾（P1-7 / P1-8）**
- **会话覆盖清理抽共用状态机**：详情页 `SoulSessions` 与总览 `SoulOverview` 原先各写一遍扫描、两步确认、5s 自动解除、扫描不完整闸门与错误/结果文案；现在统一到 `useSessionGc(controller, t)`，两处只保留各自的排版。第一次点击的按钮文案也统一为「检查 / 重新检查」（原先详情页写「清理可回收项」，容易让人以为点一下就会删）。
- **筛选下拉只列有记录的选项**：`GET /api/soul/history` 在筛选前从全量条目推导 `facets: { sources, actions }` 与 `total` 一起回报；客户端下拉按 `facets` 收敛 +「全部」，当前已选值即便筛成 0 条也保留以免控件显示空白。老宿主响应不带 `facets` 时回退全量枚举。
- **总览已打开时隐藏入口**：详情页「打开人设总览」区块订阅 `layout.panelInfo`，`activePanelId === 'soul-persona-panel'` 时整块隐藏，关闭后恢复；拿不到布局服务时按未打开处理，保住唯一常驻入口。
- 回归：`verify-config` 194 → 195、`verify-client` 145 → 147（C152 facets 收敛、C153 总览入口按需出现），`DEBUGGING.md` 同步。

**P2 口径与注释卫生**
- **五处「应用人设」按钮统一叫法**：设置页预设卡、会话人设卡、工作区人设、总览当前生效卡、目录绑定原先分别叫「使用 / 用这个 / 绑定人设 / 切换 ▾ / 绑定」，现在统一为「使用（作用域）」——全局 / 本会话 / 工作区 / 目录，八语同步（501 → 503 键）。
- **设置页两套保存模型在折叠标题上就地标明**：「关于你 / 特质」挂「需点保存」徽标，「交互与界面」挂「即时生效」徽标；折叠时也能看见，不必展开读完说明才猜「改了要不要点保存」。
- **清理过期注释与死 CSS**：底栏快捷开关的人设名与层级标注早在 0.9.0-h 挪去会话 header，残留的 `.soul-quick-toggle-name` / `.soul-quick-toggle-scope` 规则与对应契约一并清掉；同步修正历史筛选条件与按钮叫法的漂移注释。
- 回归：`verify-config` 195 → 196、`verify-client` 147 → 149（C154 统一口径、C155 保存模型徽标），`DEBUGGING.md` 同步。

### v0.20.0（2026-12-30）

本轮主题是**把复杂留给插件，不留给用户**：按八条体验原则收敛提议入口、审批降级、草稿保护、筛选态说明与危险按钮/二次确认，另外补齐预设插画随包迁移、字段级生效来源与变更记录筛选导出。

**预设插画随预设包迁移**
- 补齐 `v0.19.0` 预设包迁移的缺口：用户为自建预设上传的插画原先单独存在 `$DSH_HOME/soul-art/`，不进导出包，换机或分享后自建预设只剩默认调色板贴图。现在导出包顶层新增可选 `art` 字段（`{ version, exportedAt, personas, art? }`），`version` 保持 1，无插画时不出现该键，旧包照常导入。
- 导出路由用 `resolveUserArt` 读取真实用户插画，经 `exportPayload(config, artOf)` 编成 `data:<mime>;base64,...`；内置预设与坏图不进包。
- 导入读侧与 `POST /api/soul/persona-art` 共用同一套防线：只允许 PNG / JPEG / WebP 的规范 base64 data URL，按 magic bytes（`sniffImageMime`）核对声明 MIME，单张 ≤1.5 MB，且 `art` 的键必须对应包内自建预设；任一处非法整单拒绝（400）。包体上限与 `readJsonBody` 同步从 64 KiB 放宽到 16 MiB（按 UTF-8 字节计）。
- 落盘只对本次 `added` 的预设写插画，同名预设（冲突或内容相同）绝不覆盖用户现有插画；写盘失败如实回报 `artErrors`，不回滚已提交的配置。
- 撤销导入时清掉随包落盘、且当前配置已不再引用的插画（同名预设被用户重建则保留），与 `v0.19.0`「撤销」承诺对齐。上传与导入共用 `writeUserArt` / `removeUserArt`，DELETE 路由同步复用。
- `verify-transfer` 9 → 12 项：新增真实字节的导出/校验断言与「导出 → 导入落盘 → 同名不覆盖 → 撤销清图」HTTP 闭环。

**字段级「生效来源」解释**
- 三级作用域此前只能粗粒度地说「跟随上层 / 本会话覆盖」，答不出「`warmth=more` 到底是谁设的」。新增 `lib/scope-provenance.mjs`：`fieldProvenanceOf(base, steps)` 按 `configForScope` 每层合并后的**中间配置**逐字段比对，推导 `global / workspace / directory / session` 来源，`primaryLayerOf` 给出最高优先级的非全局层。来源由真实合并结果推导，与装配不可能漂移；覆盖值与上层相同则仍归上层，不误报。
- `configForScope` 返回 `provenance`；`/api/soul/overview` 把它逐会话回报（无 cwd 分支同样带回），不改任何配置语义或写路径。
- 侧栏总览会话行的来源标签由「跟随上层」细化到具体层；被覆盖的字段另起一行紧凑胶囊 `字段名 ← 来源层`（只列非全局字段，字段名复用变更记录标签）。八语词典各新增 4 个 `ov.source.*` / `ov.fieldSources` 键（464 → 468）。
- 回归：`verify-config` 191 → 192（纯函数逐层优先级与同源推导）、`verify-client` 139 → 140（C146 真实渲染总览会话胶囊）、`DEBUGGING.md` 同步。

**变更记录按来源 / 动作筛选与导出**
- `lib/history.mjs` 新增只读 `filterHistoryEntries(entries, filter)`，按 `source` / `action` 白名单过滤倒序条目，空条件原样返回同一数组引用，不改动原数组。
- `index.mjs` 新增 `parseHistoryFilter(rawUrl)`（逗号分隔多值、白名单去除未知值），`GET /api/soul/history` 在 `limit` 之前应用筛选，不动 `max` / `warning`；新增 `GET /api/soul/history/export` 返回不带 `ok` 信封的纯 JSON 包 `{ version, exportedAt, entries }`，与列表共用同一筛选参数，做到「看到什么就导出什么」。
- 详情页「变更记录」标题行右侧工具组补两个只读筛选下拉（来源 / 动作）与「导出记录」按钮，导出下载 `dsh-soul-history-<日期>.json` 并就地提示条数。筛选状态在 store 中，2s 轮询与导出沿用同一条件；八语词典各新增 17 个筛选/动作标签键（468 → 489）。
- 回归：`verify-history` 49 → 50（筛选纯函数）、`verify-config` 192 → 193（列表与导出共用筛选、客户端枚举与服务端一致）、`verify-client` 140 → 141（C147 来源/动作叠加筛选与同条件导出）、`DEBUGGING.md` 同步。

**体验原则落地：把复杂留给插件，不留给用户**
- **待确认提议界面入口（P0-1）**：`set_persona` 在确认模式下产生的待确认提议原先只能靠手敲 `/soul confirm` 应答；现在斜杠命令与 HTTP 按钮共用 `confirmPendingProposal(ctx)` / `rejectPendingProposal()`，提议对象补 `before` 供界面显示「原值 → 新值」。新增 `GET /api/soul/proposal`、`POST /api/soul/proposal/confirm|reject`，客户端全局轮询加载 `proposal`，在输入框上方渲染 `.soul-proposal` 卡片（允许一次 / 拒绝），隐藏快捷开关时也照常显示。`hint.toolConfirm` 不再教用户敲命令。
- **审批策略状态回报（P0-2）**：`GET /api/soul/status` 回报 `approvalPolicy: 'ask' | 'never'`；审批通道被宿主禁用时，设置页在「人设变更需确认」下方就地说明「当前会话审批通道已禁用，本项暂不生效」，不让用户自己推断为什么点了确认没反应。
- **存为新预设草稿保护（P0-3）**：表单有未保存编辑（`dirty`）时，弹层显示与「重置默认」同款的黄字警告 `personas.saveDraftWarn`，明确保存预设会把整份表单回退到已保存设置、未保存编辑会丢失。
- **筛选态清空与计数说明（P0-4）**：`GET /api/soul/history` 在筛选前计算 `total`；筛选生效时计数显示「筛选结果 N / 共 M 条」，清空按钮改为「清空全部记录（共 M 条，非当前筛选的 N 条）」并二次确认说明同样范围，附一键「清除筛选」；记录为空/加载中时隐藏筛选与导出。筛选变化与清除筛选都会复位二次确认 armed 态，避免残留「确认清空？」。
- **危险按钮与 armed 统一（P1-5）**：8 套 armed 实现（只染红字 / 叠浅红底 / 实心红底）收束为样式表末尾唯一一条规范：描边红字 = 危险预告，实心危险色 + 反色字 + hover 提亮 = 再按就执行；「重置默认」确认弹窗按钮接入 `.soul-button-danger-armed`。
- **二次确认 armed 生命周期统一（P1-6）**：详情页会话覆盖清理与总览会话覆盖清理补齐 5s 自动解除，与清空记录 / 撤销 / 解绑 / 删除预设一致；所有 armed 态不再长期挂着等人误碰。
- **导出失败文案（P1-9）**：新增八语 `history.exportFailed`，不再串台「预设包操作失败」。
- 八语词典 489 → 501；回归 `verify-config` 193 → 194、`verify-client` 143 → 145（C148 待确认提议卡、C149 审批策略降级、C150 存为预设草稿警告、C151 armed 统一与 5s 自动解除）、`verify-history` 50、`verify-transfer` 12。

### v0.19.0（2026-12-29）

本轮主题是**把「撤销」承诺补齐，并让预设库能换机、能分享**，同时新增两档特质；提示词生效通道不变，新增特质取默认档时编译结果逐字不变。

**工作区绑定与预设库事件纳入审计回滚**
- `lib/history.mjs` 新增 `workspaces` 事件块（`added / updated / removed`，空事件不写入条目）；
  与 `personas` 一样**不进 `AUDIT_FIELDS`、不进 `configHash`**（不打破原有链式指纹兼容），
  `normalizeHistoryEntry` 只在事件非空时保留 `workspaces` 键。旧记录没有该字段，照常解析。
- `auditCommit` 现在把 `diffWorkspaces(current.workspaces, config.workspaces)` 写进条目：
  工作区绑定 / 改绑 / 解绑（含 HTTP 保存路由内联的工作区写入）都会在时间线上显示
  「绑定工作区 / 改绑工作区 / 解绑工作区 …」（八语词条已补齐），不再只显示「涉及 …」。
- `planRollback` 除了 `before` 字段补丁，还逆序反向重放被撤销区间内的 `workspaces` 与 `personas`
  事件：撤销一次绑定能还原绑定、撤销一次导入能撤掉新增的预设，区间外的预设与绑定不动。
  回滚路由在 `workspaces` 变化时同样触发 `refreshPromptAndInject`（绑定影响工作区装配的人设），
  纯预设库回滚不误触活动提示词刷新；`unchanged` 也会把仅预设库/绑定回退的情况算作有变更。

**预设包导出 / 导入**
- 新增 `lib/export-import.mjs`（纯函数）：导出包形如 `{ version: 1, exportedAt, personas }`，
  **只含自建预设**（内置预设随插件分发，不进包）；剔除 `updatedAt`、非法值与空壳条目，
  绝不携带 `nickname` / `occupation` / `bio`、活动配置与工作区绑定。
- 导入整包严格校验（`version === 1`、只允许 `version/exportedAt/personas` 三个顶层键、
  预设数 ≤100、包体 ≤64 KiB）：直接检查原始 `raw.personas`，不先过 `normalizePersonas`
  （避免坏条目/夹带的未知字段被静默剥掉后「导一半报成功」）；预设名须原样合法（含无首尾空格、
  非内置重名、非保留键），字段只认 `PERSONA_FIELDS` 白名单且枚举/长度合法、至少一项非空。
  任一处不合法返回字段级 `errors` 并整单拒绝（400），不动磁盘配置。
- 合并语义：只新增、不覆盖同名；同名按内容区分 `unchanged`（幂等跳过）与 `conflicts`（保留用户现值），
  不改活动配置与「关于你」。
- 路由：`GET /api/soul/export` 直接返回纯包（下载即可再导入）；`POST /api/soul/import`
  走 `readJsonBody`（自带 `application/json` Content-Type 与 `Sec-Fetch-Site` 的 CSRF 防线）
  与唯一写漏斗 `commitConfig`（`action: 'import'` 已加入 `HISTORY_ACTIONS`）。
  响应直接带回合并后的预设库与新增/冲突/未变清单。
- 客户端：导入/导出收在设置页「高级选项」折叠区（默认收起，页首不出现；组摘要为
  「重置默认 · 预设包迁移」），打开一次即可看到控件，不套第二层子折叠。排版复用该分区的
  `.soul-section-actions` 按钮行与 `.soul-field-note` 说明；两个动作按钮用宿主 `ui.Button`
  默认尺寸（`variant: 'outline'`，不传 `size`，即 md 36px，与「存为预设 / 更新到预设」同规格），不用自绘按钮。
  同时把「重置默认」入口按钮及其确认弹窗的「确认重置」都改为危险级别按钮：宿主 `ui.Button` 没有
  `danger` 变体，照抄宿主设置-模型页的删除确认写法（`variant="outline"` + `soul-button-danger` 覆盖
  `--dsh-button-outline-color` 为 `state-error-primary`、文字红、hover `interactive-bg-hover-danger`），
  替换掉原先误用的 `variant: 'primary'` 实心确认钮。结果提示用与设置页一致的
  `<p class="soul-saved-notice">`（带 `aria-live="polite"`）/ `<p class="soul-error-notice">`。
  导出经 `Blob` 下载 `dsh-soul-presets-<日期>.json`；导入隐藏 file input 选 JSON 文件，导入后回填预设库
  store 并刷新历史缓存。八语词典各新增 7 个 `transfer.*` 键 + 3 个 `history.workspaces*` 键，
  并同步修正 `history.footer` 文案（原先写着「不影响人设预设库」，已不再成立）。

**时间线详情补明细与导入来源徽标**
- 时间线改为**横向轴 + 圆点**：一页 20 个节点沿水平轴排开（最新在左），节点卡纵向显示时间、来源徽标、
  事件摘要与撤销按钮；点节点在横轴下方全宽展开明细，选中节点高亮。原先「时间 + 徽标 + 涉及字段」挤成
  一行纯文字，读不出相邻改动的前后顺序。
- 展开明细也由纯文字堆叠改为**卡片行**：每行字段名跨整行，「原值 / 新值」两列对照（窄容器自动折回一列，
  长文本仍换行全文铺开），原值块叠浅灰底、新值块加品牌色左竖条与标签色，用 `data-side` 区分，
  只有一侧的事件行也能正确着色。
- 折叠行摘要原先只说「改绑工作区 ws-x / 删除预设 X」，展开后却只剩普通字段的差分，点「撤销」前
  无法核对具体改了什么。现在预设与工作区事件也铺成同款结构化 `原值 / 新值` 行：工作区改绑会逐字段列出
  `绑定预设：A → 绑定预设：B` 与覆盖内容，删除/覆盖预设会给出被删或被覆盖前的预设内容摘要
  （新增与覆盖事件只渲染已知的那一侧，不编造未记录的新值）。
- 导入记录（`source: 'web', action: 'import'`）在时间线上显示独立「导入预设」徽标，与手动网页保存分开；
  按 `action` 判定，历史老记录同样生效，不改 `HISTORY_SOURCES` 契约。
- 八语词典新增 `history.source.import` 与 `history.field.personaRef`（连同下方新增特质的词条，共 464 键，键集与占位符全对齐）。

**工作区人设卡片网格与插画背景**
- 插件详情页「工作区人设」由竖排整行列表改为自适应网格（宽屏一行多张，节省纵向空间）；
  卡片默认无背景色，已绑定且预设引用有效时以该预设的插画铺满卡片作背景，叠浅色磨砂遮罩
  保证标题、路径与按钮仍按宿主配色清晰可读。
- 插画复用 `PersonaArt`（fetch → blob URL 通道，避免桌面版 `<img src>` 直连 401）；
  未绑定或引用已失效的卡片保持透明底，失效提示照常显示。

**新增特质：亲切程度 / 热情程度**
- 新增 `warmth`（亲切程度）与 `enthusiasm`（热情程度）两档特质，共用 `TRAIT_VALUES` 三档：`more`（更友好、更亲近 / 更加活力充沛）、`default`（默认）、`less`（更专业、事实性更强 / 更加冷静沉着）。
- 全链路齐备：`DEFAULT_CONFIG` / `PERSONA_FIELDS` / `migrateConfig` / `sanitizeConfig`、设置页「特质」分组、提示词编译（八语 `PROMPT_TEXT` 与命令文案）、`/soul set` 与 `/soul show`、`set_persona` / `set_subagent_persona` 工具 schema、会话 / 工作区 / 子代理覆盖白名单、内置预设全量声明（8 维度）、时间线字段标签与枚举值文案。
- 默认档 `default` 在文案表中没有对应键，与既有特质同理不产生任何提示词文本，现有用户编译结果零变化（P11 真实挂载断言钉住）。
- 7 个内置人设按各自气质分档，而非一律默认：教学型讲解者、头脑风暴伙伴 `more / more`（亲切鼓励、有感染力）；苏格拉底式提问者、极简主义者、严格代码审阅者 `less / less`（客观克制、冷静）；资深架构师 `less / default`（专业事实性强）；自驱型协作者 `default / default`（实质优先于形式，中性务实）。

**回归与文档**
- 新增 `scripts/verify-transfer.mjs`（`npm run verify:transfer`，9 项）：纯函数白名单与幂等合并、
  严格整单拒绝（坏条目/夹带昵称/首尾空格/超上限不被归一化吞掉）、真挂载路由的方法与 CSRF 防线、
  导出→导入→审计→撤销闭环、同名不覆盖。已接入 `npm run verify` / `verify:strict` 与 `verify-config` 校验链名单。
- `verify-history`（48 → 49）、`verify-client`（138 → 139，新增 C145 客户端迁移交互；
  C24 补工作区事件摘要断言）、`verify-e2e-prompt`（152 → 156，G17/G17b/G18 工作区绑定留痕与撤销闭环、P11 新特质编译）、
  `verify-config` 写路径登记表补 `action: 'import'`。
- 文档对齐：`README.md` 路线图 `0.16.0` 状态由「规划中」改为「已发布」（并同步功能列表）；
  `docs/DESIGN-audit-rollback.md` 数据模型 / 回滚语义与 `footer` 文案更新；`DEBUGGING.md` 脚本清单表校准。

### v0.18.0（2026-12-28）

主题是 **跟上 DSH 0.4.0-rc.1**（桌面版已升级到这一版）。插件运行时代码无需改动；两处工作分别是放宽
peer 上界，以及把"系统提示词提交比较"的宿主实现层回归从旧版切片迁到 0.4 的新服务接口。

**peer 范围放宽到 0.5 线**

- `@deepseek-ai/dsh-llm` / `@deepseek-ai/dsh-tools` 的上界从 `<0.4.0-0` 改成 `<0.5.0-0`。
- 宿主判定仍是 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`；
  `<0.4.0-0` 把 0.4.0-rc.1 挡在门外 —— 安装时直接判「不兼容」，插件不会被装载。
- 下界不动（`>=0.1.1-rc.2` / `>=0.1.0-rc.6`）：0.1 / 0.2 / 0.3 线照旧。
- 顺带核对：0.4.0 的 `evaluatePluginCompatibility` 返回结构变了（返回
  `{ name, version, runtimeVersion, requirements, exempted }`，不再是裸的 `{ peers }`），
  `engines.dsh` 的优先级也保留；插件没有 `engines.dsh`，只关心 `undefined` 与否，判定不变。

**verify-live-prompt 适配 0.4 的 SystemPrompt（测试脚手架，非插件代码）**

- 0.4.0-rc.1 起 `SystemPrompt` 的配置字段是 Cordis schema 解析后的响应式访问器（每个字段带
  `.get()`），直接传普通值会在构造里抛 `Cannot read properties of undefined (reading 'get')`。
  测试先按普通值构造，失败则换访问器形态重试；重试必须**另起一个新 Context**——第一次构造
  虽然抛错，但 `super(ctx, "systemPrompt")` 已经在旧 Context 上登记了服务，复用会报
  `service "systemPrompt" has been registered`。0.2.x 仍走普通值。
- 0.4.0-rc.1 把「文本变化才提交 system 消息」的比较逻辑从 `dsh-agent-loop` 的
  `SystemPromptProjection` 移进了 `SystemPrompt.assemble()` 返回的 `systemUpdates()`：
  提交依据是 session 投影 state（`{ sections, complete, needsRebuild }`），按 section 名比较文本；
  `systemUpdates(retry)` 只在 `needsRebuild`（如 compaction）时重建；清空走退役通知，不再
  「清掉后续节点」。
- 因此 B 层分支处理：旧线（0.1 ~ 0.3）仍切片 `dsh-agent-loop` 源码跑原来的 8 项契约；0.4+
  定位不到旧切片、且 `SystemPrompt.prototype.systemUpdates` 存在时，改用真实 `SystemPrompt`
  服务 + 模拟的 admission state 跑 8 项契约：首次提交 / 文本变化提交 / `surfaceOp=append` /
  文本相同不提交 / retry 不重建不提交 / `needsRebuild` 的重试必须重发（判断力对照，证明 B5
  的 0 不是恒真）/ 清空发退役通知 / 提交后状态稳定不重复提交。两边都是 8 项，总断言数仍为 20。

**兼容面清单（对着 0.4.0-rc.1 逐项核过）**

- **服务名**：服务端 `tools` / `commands` / `systemPrompt` / `webServer` / `agents` /
  `workspaceRegistry` / `sessionQuery` / `sessionPersistence` / `approval`，客户端 `slots` /
  `locale` —— 全部还在。
- **方法契约**：`webServer.register({kind,path,handler})`（prefix 仍按 pathname 匹配、原样
  传 req）、`commands.register`（0.4 新增的 `definitionId` 是可选字段，插件不传也能注册；
  handler 返回的 `{kind:'success'|'error', text}` 形状未变）、`systemPrompt.context({name,order,
  required,interpolate,text})` / `section(...)`、`tools.register(defineTool(...))`
  （`parameters` / `output.schema` / `render` 形状未变，工具执行上下文仍有 `agent` / `callId` /
  `signal`）、`approval.request/overrideOf`、`sessionPersistence.list()`、
  `sessionQuery.listSessions/readTitleSnapshots`、`agents.list()`、`workspaceRegistry.list()`——
  全部可用。
- **槽位**：插件用到的 12 个槽位全部存在，`kind` / `scope` / owner props 未变（如
  `conversation.input.left` 仍为 `list/session`、`sidebar.session.row.hover` 仍为 `list/root`、
  `conversation.view` 仍为 list 且 `chat` 的 order 仍为 0）。
- **主题 token**：插件实际使用的 `--dsw-*` 全部在 0.4.0 主题包里有定义（逐项核对；注释里
  提到宿主本来就没有的 warning token 不算）。
- **DOM 锚点**：`data-row-key^="session:"`、`data-chat-node-key`、
  `data-slot="conversation.chat.flow"`、`--dsh-workspace-indent`、`F07MqG_row` /
  `F07MqG_actions` 类名、`data-state="ongoing"`（0.4 的 `OngoingLoader` 仍是
  `<span data-state="ongoing">`）都还在。
- **客户端原语**：`@deepseek-ai/dsh-client-ui-primitives` 的浏览器 bundle 仍导出插件用到的
  `Button` / `Switch` / `Menu` / `Tooltip` / `IconChevronDownOutlineRegular`。
- **客户端服务**：`ctx.slots.inject/register`（`name` / `id` / `key` / `order` / `locale` /
  `inject`）、`hooks` → `useXxx` 的标准 hook 绑定、`ctx.locale.register(ns, dicts)` /
  `bind(ns)` / `getSnapshot()` / `subscribe()` —— 全部未变。
- **注入来源**：`kind: 'plugin:dsh-soul'` + `form: 'snapshot'` 仍被会话格式 v4 的来源准入接受
  （0.4.0 仍是 v4，没有 v4→v5 的格式包；用 0.4.0 的真实 `createUserMessage` 构造过一条）。

**校验**

- `verify-compat --dsh <0.4.0-rc.1 解包目录>`：peer 两条通过、运行时符号齐备、注入来源契约通过；
  判定用的是宿主自己的 `evaluatePluginCompatibility`。
- 全链路 20 个脚本在 0.4.0-rc.1 运行时上全过。
- 其中 `verify-config` 的宿主 `readPluginMeta` 行为层需要 `--expose-internals`：桌面版启动
  参数本来就带它，普通 `node` 没有内部模块解析器时会报 `Plugin metadata requires the Node
  module resolver` —— 那是测试环境能力缺失，不是插件不兼容。
- 同时用 0.2.2-rc.5 运行时复跑 `verify-live-prompt`（旧切片路径 20 项）确认未破坏旧线。

### v0.17.0（2026-12-14）

主题是 **跟上 DSH 0.3.0-rc.1**（桌面版已升到这一版）。兼容层一共三处，其中第二处
顺手挖出一个从 0.2.x 就在静默失效的 bug。

**peer 范围放宽到 0.4 线**

- `@deepseek-ai/dsh-llm` / `@deepseek-ai/dsh-tools` 的上界从 `<0.3.0-0` 改成 `<0.4.0-0`。
- 宿主的判定是 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`，
  `<0.3.0-0` 把 0.3.0-rc.1 挡在门外 —— 装的时候直接判「不兼容」，插件不会被装载。
- 下界不动（`>=0.1.1-rc.2` / `>=0.1.0-rc.6`）：0.1 / 0.2 线照旧能装，本版改的代码
  在这两代上都跑得通（见下面两条的实测）。

**修复：`set_persona` 从 0.2.x 起就没注册成功**

- 工具注册前有一道 ABI 门禁，要求 `TOOL_RUNTIME_SCHEDULER` 是 symbol。
- 实测：0.2.2-rc.5 与 0.3.0-rc.1 的 `@deepseek-ai/dsh-tools` **都不导出这个符号**
  （0.3.0 连 scheduler 子路径都没有，`exports` 里只有 `.` / `./pipeline`）。
- 后果：`registerTools` 的回调里直接 throw ⇒ 工具根本注册不上去。而插件其余部分
  （设置页、斜杠命令、路由、注入）全部正常，界面上看不出异常 ——
  用户视角只剩「让 Agent 改语气，它不动手」。
- 现在门禁只校验**真正用到的东西**：`defineTool` 是函数。同一份工具定义
  （parameters + `output.schema` + `render`）分别用 0.2.2 与 0.3.0 的真实 `defineTool`
  跑过，注册前检查都过。

**修复：0.3.0 上侧栏会并排出现两个「运行中」**

- 0.2.x 的 ongoing 标记是 `<svg data-state="ongoing">`（`StateDot` 直接画环）。
- 0.3.0 换成了 `<span data-state="ongoing">` + 两层 span 的 CSS 旋转
  （primitives 的 `OngoingLoader`，动画相位由 `useOngoingLoaderClock` 按 ref 推）。
- 我们的四条规则写死了 `svg[data-state="ongoing"]` ⇒ 在 0.3.0 上**一条都不命中**：
  宿主那个转圈没被藏起来，和我们的行首标记并排，看着像两个指示器。
- 选择器去掉标签名（`[data-state="ongoing"]`），一条规则覆盖两代实现。
  C137 新增反向断言：CSS 规则里不得再出现 `svg[data-state`（注释里允许叙述）。

**兼容面清单（对着 0.3.0-rc.1 逐项核过）**

- **服务名**：`tools` / `commands` / `systemPrompt` / `webServer` / `agents` /
  `workspaceRegistry` / `sessionQuery` 七个 `super(ctx, "<name>")` 都还在。
- **槽位**：`conversation.input.left` / `.dock` / `.overlay` / `.permission`、
  `conversation.hero.options`、`conversation.session.header.actions`、`conversation.view`、
  `settings.section`、`plugins.detail.section`、`sidebar.panellist`、
  `sidebar.session.row.hover`、`sidebar.workspaces.session.row.action` —— 全部存在，
  `kind` / `scope` 未变。
- **主题 token**：插件引用的 42 个 `--dsw-*` 在 0.3.0 主题包里全部有定义（逐个 grep）。
- **DOM 锚点**：`data-row-key^="session:"`（行）、`data-chat-node-key`（消息）、
  `--dsh-workspace-indent`（工作区缩进）都在；行结构仍是
  `[span.slot, span(title), span.rowResting, span.rowActions]`，
  标题加粗的 `>span:nth-child(2)` 依旧成立。
- **方法契约**：`webServer.register({kind,path,handler})`、`commands.register`
  （name / description / handler / `input.hint`，返回 `{kind,text}`）、
  `systemPrompt.context({name,order,required,interpolate,text})`、
  `locale.register(ns,dicts)`、slots 注册形状 —— 全部未变。
- **注入来源**：`kind: 'plugin:dsh-soul'` + `form: 'snapshot'` 仍被会话格式 v4 的
  来源准入接受（用 0.3.0 的真实 `createUserMessage` 构造过一条）。

**校验**

- `verify-compat --dsh <0.3.0-rc.1 安装目录>`：peer 两条通过、符号齐备、
  注入来源契约通过 —— 判定用的是宿主自己的 `evaluatePluginCompatibility`，
  不是我们重写的一份。
- 全链路 20 个脚本全过（config 190 / client 138 / e2e 152 …）。
- `verify-compat` 的符号抽查去掉了 `TOOL_RUNTIME_SCHEDULER`：它长期报「缺 1 个符号」，
  而那正是上面那个工具注册不上的原因。
- 已知未做：0.3.0 新增了 `settings.section.icon` 槽位，设置导航图标可以不再靠 DOM 打补丁。
  本版保留旧实现 —— 0.2.x 上没有这个槽位，打补丁是唯一办法，两套并存只会更难维护；
  等 0.2 线退场再单独换。

### v0.16.3（2026-12-04）

主题是**输入框左侧那颗按钮终于不再是「另一个东西」**。它叫「个性化已启用」，就贴在宿主
权限下拉（「自动接受编辑」）右边，却带着 0.5px 描边、12px 小字、hover 时红/绿扫光 ——
同一排的 `+` / 权限 / 计划都是无边框透明按钮，只有它长得像从别的界面掉进来的。

**视觉规格对齐宿主的权限 chip**

对照物是 `ui-permission-presets` 的 `PermissionSelect .trigger`，逐条抄：

- **无描边**：`border:none`，底色透明。原来那条 `--dsw-alias-settings-card-stroke`
  在这个位置没有参照物 —— 邻居们都没有。
- **尺寸**：`min-height:28px` / `padding:0 4px 0 8px` / `gap:4px` / `--dsw-radius-sm`。
  28px 是这一排所有 chip 的共同高度，8px 左内边距是「图标到卡片边」的固定留白。
- **字**：`13px / 20px / 500`，颜色固定 `--dsw-alias-label-secondary`。
  原先 12px / 400、启用时还切成品牌色 —— 同一排里两个 chip 一个字大一个字小，
  状态还靠换色表达，读起来是两套视觉语言。
- **字体族**：去掉了 `font:inherit`。宿主那个 chip **没有**声明字体族，用的是按钮
  默认字体；`inherit` 把我们的按钮拽回正文的字体栈，反而和邻居不同源。
- **hover**：只剩 `background: var(--dsw-alias-interactive-bg-hover)`，与邻居一致。
- **聚焦**：`box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))`，
  与宿主同一表达式 —— 指针点击时 `--dsw-focus-ring-color` 被 `html[data-input-modality=pointer]`
  置为 `transparent`，只有键盘导航才亮环。
- **圆点**：仍是 7px，但左右各留 3.5px，让它在宿主 14px 的图标槽里居中；文字起点
  因此同样落在 26px —— 两颗 chip 的字能并成一条线。

**为什么连扫光一起删掉**

红/绿扫光是「点一下会关掉 / 打开」的提示，代价是 hover 时整颗按钮填成红底或绿底。
在没有描边、周围的 chip 都只变一点底色的行里，这一块彩色最抢眼，而它表达的信息
（点一下切状态）本来就写在 `title` / `aria-label` 里。现在状态只靠小圆点：
绿色脉冲＝已启用，灰色静止＝未启用，失败＝转红并停止脉冲。按钮文案与
`aria-pressed` 不变，读屏行为一字未动。

**保留的两条旧契约**

- `max-width: min(100%, 22em)`：自建预设名上限 30 字，不限宽会撑破输入框。
- 允许换行、不加省略号：0.9.0-g 的诉求（「展示不全」）。宿主 chip 在窄容器里是
  藏掉文字只留图标，这里不适用 —— 这颗按钮没有「图标态」可言，藏了文字就什么都不剩。

**校验**

- 原来那条「扫光必须被 `overflow:hidden` 裁在按钮内」（0.9.0-i）已随扫光一起作废，
  换成「视觉与宿主权限 chip 一致」：无描边、28px、13/20、500 字重、`label-secondary`、
  hover 只换底色、无 `font:inherit`、扫光动画不得残留。宿主侧改了样式，这条断言就该
  跟着改一次 —— 它是**抄写契约**，不是「我们自己定义的风格」。
- 断言值写死在测试里（插件与宿主是两个 checkout，跑测试时读不到宿主源码），
  注释里记了对照物的文件路径与属性清单。
- `verify-config` 190 项、`verify-client` 138 项全过。

### v0.16.2（2026-11-27）

补上一条从 0.8.0 就挂着的欠账：**自建预设可以有自己的插画**。此前所有自建卡共用一张
中性贴图，「我建的这个人设」和别人的长得一模一样。

**新增：自建预设插画上传**

- 「存为预设」弹层里可选一张图（PNG / JPEG / WebP，≤ 1.5 MB，建议正方形），带缩略图预览与移除；
  保存预设时一并上传。
- 已保存的预设同样可以换图 / 移除：鼠标移到插画上会出现一层遮罩，里面是「换图」
  「移除插画」。放在图上而不是卡背 —— 这两个动作本来就是「对这张图」做的；
  卡背因此仍是「返回 / 删除」两个按钮，不再挤四个。
- 遮罩只在**当前的自建卡**上出现：左右露边的卡只露出窄条，误触代价高。
- 换图后卡片立刻刷新（取图按版本换缓存键，不会停在旧 blob 上）。
- 超过 1.5 MB、或浏览器能解码但不在白名单里的格式（AVIF、HEIC…），**先自动压缩**：
  缩到长边 1024、转 WebP（质量 0.86）。用户拍张照片就能直接用，不需要自己去压图。
- 插画的错误提示**显示在弹层内**。原来走页面底部的提示行，而弹层把它盖住了 ——
  用户选了张 1.6 MB 的图，界面完全没有反应（这是一次真实反馈）。
- 图片存在 `<DSH_HOME>/soul-art/`，**不写进插件包** —— 包目录在更新时会被整体替换。
- 文件名是预设名的 sha1 前 16 位：名字可以是中文 / 空格 / 任意字符，路径穿越在结构上不可能。
  改名等于新预设（图不跟随），与「存为预设」的语义一致。
- 读取走同一条 `/api/soul/persona-art/<名字>`：先查用户目录，再回退包内插画 / 默认贴图。
  用户图返回 `no-store`，客户端换图后带 `v=` 重新取，不会停在旧 blob 上。

**不知道怎么画？复制一段提示词**

- 「存为预设」弹层里多一个「复制生图提示词」：按**尺寸（1024×1024 正方形）/ 格式与上限
  （PNG / JPEG / WebP，1.5 MB）/ 风格（枚举映射成视觉描述）/ 自定义指令摘要（前 240 字）**
  组装一段英文提示，粘给 MJ / DALL·E / Flux / 即梦都能用。
- **画风锁定为内置插画那一套**：3D 拟人蓝鲸、光泽黏土材质、大眼小鳍、浅蓝底 + 少量漂浮
  元素、DeepSeek 蓝白配色、配一两件与角色相关的道具。风格枚举只改这只鲸鱼的**气质**
  （professional → calm and precise，humorous → playful…），不改画风 —— 否则新图和内置卡
  并排时立刻不像同一个系列。
- 用英文是因为读者是生图模型，不是用户；界面上的按钮文案仍是本地语言。
- 指令截断到 240 字：生图模型读不完两千字，真正影响画面的是「做什么、什么气质」那几句。
- 复制三级兜底：`navigator.clipboard` → `document.execCommand('copy')` → 摊开原文让用户自己
  Ctrl+C。第一层在**非安全上下文**（局域网 IP 访问 DSH web）里根本不存在，只报「复制失败」
  等于把活推回给用户。
- **复制成功的反馈在按钮上**（文案临时变成「已复制」）：弹层盖住了页面底部的提示行，
  走 notice 的话用户根本看不到。
- 已保存的预设也能复制：鼠标移到插画上，遮罩里有第三个按钮「提示词」，用的是**这条预设
  自己**的风格与自定义指令，不是表单草稿。
- 弹层收窄：「将保存什么 / 不含什么」两段正文收进标题旁的问号（hover 显示）；
  「复制生图提示词」挪到「插画（可选）」同一行，不再单独占一行。

**修复：进设置页时「个性化」图标闪一下**

- 原因：图标是 DOM 替换（宿主把设置齿轮硬编码在壳层里，插件声明不了），而首次同步
  只有一个 `setTimeout(sync, 500)` —— 面板 50ms 内就渲染完了，用户先看到齿轮，
  半秒后才换成插件图标。
- 现在：装载时立刻同步一次（只留 120ms 短兜底）；MutationObserver 在「面板刚挂载 /
  React 重建按钮把标记冲掉」时**绕过防抖当场重画**，把窗口压到同一帧。
- 分两步判断（先看有没有我们的标记，再看有没有 `[role=dialog] nav button`）是为了
  不牺牲流式输出下的开销：没有设置面板时仍走原来的防抖。
- C144 钉住：不得再出现 500ms 首同步、首同步必须立即执行、首帧必须绕过防抖。

**安全取舍**

- **只收三种位图，不收 SVG**：SVG 可以内嵌脚本与外部引用，而这张图除了 `<img>` 还可能被
  导出、被第三方查看器打开 —— 那是我们控制不了的渲染环境。
- **以文件头为准**：扩展名与 Content-Type 都是客户端说的。判定抽到 `lib/persona-art.mjs`，
  所以能被真实字节测试覆盖（`scripts/verify-art.mjs`，14 项）。
- **内置预设的插画不可覆盖**：那几张图在包内，覆盖它等于「改坏一张你没法从界面恢复的图」。
- 上传体上限单独放宽到 3 MB（image base64 比原图大 ~33%，原来的 64 KB 装不下）。

**校验**

- 新增 `verify-art`（14 项）：PNG / JPEG / WebP 的真实字节、SVG 与伪装的拒绝、短字节不越界、
  sha1 映射不含路径分隔符、上限关系、以及路由策略（请求体上限 / 内置保护 / 缓存分层 / 用户图优先）。
- 键数 418 → 438（8 份词典各加 20 条）。

### v0.16.1（2026-11-26）

主题是**侧栏的「运行中」太不明显**：宿主自带的那个 14px 状态环颜色淡、尺寸小，长对话里
很难一眼看出哪个会话还在跑。

**侧栏光轨增强**

四层，但只有一个元素在动：

- **环（静态）**：宿主那个 14px 的 ongoing 环放大到 16px、染成光轨色、加一层同色光晕。
  不再呼吸 —— 动效让给边框，两个同时在动会吵。
- **底 wash（静态）**：整行一层 7% 的光轨色。用 `background-image` 叠而不是 `background-color`，
  宿主的 hover / 选中背景不会被盖掉。
- **标题（静态）**：只加粗行内第二个 span，时间戳与行尾按钮保持原样。
- **流光边框（唯一动效）**：一圈 1px 的光沿行轮廓跑，**节拍与输入框光轨完全一致** ——
  三档时长收敛成 `TRAIL_DURATIONS` 一处定义，光轨与侧栏边框同读，用户在设置里改
  slow / normal / fast 时两边一起变（默认 slow = 4.8s 一圈）。
  实现是伪元素铺满 + `padding:1px` + `mask` 抠掉中间（真 border 会把 32px 的行撑高、
  进出运行态时抖一下；`border-image` 不支持行的 8px 圆角）。角度由 `@property` 注册后
  插值旋转。整条规则包在 `@supports (mask-composite:exclude)` 里：不支持时退回无边框，
  而不是变成一整块渐变盖住文字。`prefers-reduced-motion` 下改成整圈淡描边。

**两个开关，并排放在「交互与界面」**

- 输入框光轨（`trailEnabled`，默认开）与侧栏光轨（`runIndicatorEnabled`，默认开）是
  一对：颜色、速度读的是同一份光轨配置。所以两个开关相邻，中间不夹别的控件。
- 侧栏那组样式全部挂在 `html[data-soul-run="on"]` 下，由开关投射：关掉后属性变 `off`，
  一条规则都不匹配 —— 淡底、加粗、描边**一起消失**，回到宿主原样，不是「只停动画」。
- 新增 C137 的反向断言：不得存在不带 `[data-soul-run="on"]` 前缀的运行态规则
  （漏一条就等于关不干净）。

**设置页：每个开关带自己的示例，外观独立成一节**

- **输入框光轨**开关下面就是它自己的示例（输入框形状的那条光轨）；**侧栏光轨**
  开关下面是「关 / 开」两栏对比。原来两个开关挤在一起、示例都堆在下面，读不出来
  哪个示例属于哪个开关。
- 对比图里的环现在会转：照宿主 StateDot 的做法——25% 的整圈轨道 + 一段弧，
  弧长 1.5s 呼吸、整体 1.5s 匀速自转。真实侧栏靠宿主的 CSS Modules 类在转，
  我们拿不到那个类名，所以必须自己补这一段，否则「真的一直转、示意的却僵着」。
  `prefers-reduced-motion` 下两者一起停。
- 对比图的颜色 / 速度改为**从本地值传入**，不再读 `:root` 上的全局变量：全局那份要等
  落盘才更新（`trailColor` 还有 600ms 防抖），照它画会慢半拍 —— 拖动色板时输入框示例
  已经变色了，侧栏对比图还是旧色。现在两处同源，同一帧变化。
- 颜色 / 速度 / 粗细收成 **「光轨颜色与速度」一行**：默认收起，右侧是当前色点 + 速度 · 粗细，
  点开才展开色板与下拉。摊开时它是这个区里最重的一块（色板 + 两个下拉），比上面的
  开关行重得多 —— 收成一行后与其它设置行同规格，而摘要保证收起状态也读得到结论。
- **顺带修一个 bug**：这一节原来的条件是 `trailEnabled`，所以关掉输入框光轨后，
  只开侧栏的用户会**失去唯一的调色入口**（侧栏流光用的就是这份配置）。现在条件是
  「任一位置开启」，C140 钉住「只开侧栏时颜色仍可调」。
- C139 反向钉住：骨架样式里不得出现 `conic-gradient` / `animation` / 光效
  （环的旋转属于模拟宿主，写在 `.soul-run-preview-ring` 上，不在此列）；
  对比图不得引用开关或配置。

**修复：即时字段被服务端丢弃时不再静默**

- 现象：切换形状 / 开关「没反应」。根因是浏览器刷新已换上新客户端，而 `dsh web`
  进程还跑着旧代码 —— 旧服务端不认识新字段，静默丢弃并 200 返回旧配置，
  客户端按回显重绘，控件就弹回去了。
- 现在 `saveImmediate` 会检查回显里有没有这个字段：没有就提示「服务端没有接受
  这一项（可能需要重启 dsh web 后再试）」，而不是让界面沉默。
- C141 用默认测试桩（POST 回显固定配置，正好等于「旧服务端」）钉住这条提示。

**行首标记可选形状**

- 新增 `runIndicatorShape`（`ring` / `arc` / `spark` / `dot`，默认 `arc`），设置页在
  「启用侧栏光轨」下方给一个下拉。
- 实现是**隐藏宿主 svg + 行伪元素 + 单色 mask**：宿主那个 14px 的环用
  `visibility:hidden` 藏掉（保留 16px 占位，行内布局不跳），形状与动画都从两个 CSS
  变量来 —— 换形状只换变量，规则只有一条。
- 为什么不用 DOM 替换：宿主给那个 svg 挂了 `ref`（`syncSpinner` 会把子树动画的
  `startTime` 钉到 0，让所有 loader 相位一致）。删掉/替换节点会让这段逻辑指向
  不存在的元素，而侧栏行会频繁重渲染 —— 用 observer 持续纠正既贵又闪。
- 代价：宿主那套相位对齐没有了，多行的换算各自起算（同一 duration，观感接近同步）。
- mask 里的形状必须是白色（luminance mask 里黑色=透明），四个 `%23fff` 由 C137 钉住。

试过并否掉的方案：2px 左侧光带、沿轨道扫动的「彗星」、标题前自转的四芒星、行尾槽位放星
（该槽位只在 hover 时渲染）。前三个与宿主自己的环语义重复或把行边缘切出一条竖线，
第四个做不到常显。

新增 C137：环尺寸 / 染色 / 光晕且**不得有动画**、wash 透明度、只加粗标题、边框的
`@supports` / `absolute` / `padding:1px` / `mask-composite` / `@property` / 关键帧、
reduced-motion 降级，以及反向钉住星 / 光带 / 彗星 / 呼吸都不得回流；
`trailColor` 必须投射到 `:root`。

### v0.16.0（2026-11-24）

主题是**还 0.15.0 的欠账**：日语作为输出语言已经能用，但 7 个内置人设的名称 / 简介 / 指令
还是中文。这一版把它们译成日语，并顺手把「每个语种复制一份匹配逻辑」收成一个引擎 ——
否则再来几种语言，就成了 N 份可能互相走偏的实现。同一版还把 401 个界面文案键内置成
中 / 英 / 俄 / 日 / 西 / 法 / 德 / 葡八份：俄语不再需要另装语言包，日语也不用再面对「设置页中文 + 人设日文」的混排。
西语、法语、德语与葡语在这一版补全（输出语言 + 界面 + 内置人设）：宿主支持的 8 种语言至此全部落地。

**新增：日语内置人设**

- 7 个内置人设（苏格拉底式提问者 / 极简主义者 / 资深架构师 / 教学型讲解者 / 严格代码审阅者 /
  头脑风暴伙伴 / 自驱型协作者）在日语下显示日语名称与简介（`lib/personas-ja.mjs`）。
- 送进提示词的指令跟随**输出语言**：`language=ja` 且存储文本逐字节等于内置原文时换成日语译本；
  `zh` / `en` / `ru` 与用户改写过的文本一律原样返回。界面语言只决定**显示**，不改提示词。
- 键仍是规范名（中文）：config、变更记录、图片 URL、工作区绑定、会话覆盖里都不会出现日语名，
  切语言不会让已有预设或绑定失效。

**新增：西语（Español）**

- 输出语言新增 `es`：`lib/prompt-es.mjs`（47 条提示词 + 78 条命令消息，与 en 逐键对齐），
  段头、固定文案、`/soul` 回显全部西语化，`replyLanguage.es` 要求 Agent 用西语回答。
- 7 个内置人设在西语下显示西语名称 / 简介 / 指令（`lib/personas-es.mjs`），同一套指纹门与
  「只在逐字节等于内置原文时替换」规则；用户改写过的指令不会被覆盖。
- 界面文案 401 键西语版；`LANGUAGE_VALUES`、设置页「输出语言」下拉同步加 `Español`。

**新增：法语（Français）**

- 输出语言新增 `fr`：`lib/prompt-fr.mjs`（47 条提示词 + 78 条命令消息，与 en 逐键对齐），
  `replyLanguage.fr` 要求 Agent 用法语回答；段头、固定文案与 `/soul` 回显同步法语化。
- 7 个内置人设的法语名称 / 简介 / 指令（`lib/personas-fr.mjs`），同一套指纹门。
- 界面文案 401 键法语版；`LANGUAGE_VALUES` 与设置页下拉同步加 `Français`。

**新增：德语（Deutsch）**

- 输出语言新增 `de`：`lib/prompt-de.mjs`（47 条提示词 + 78 条命令消息，与 en 逐键对齐），
  `replyLanguage.de` 要求 Agent 用德语回答。
- 7 个内置人设的德语名称 / 简介 / 指令（`lib/personas-de.mjs`），同一套指纹门。
- 界面文案 401 键德语版；`LANGUAGE_VALUES` 与下拉同步加 `Deutsch`。

**新增：葡语（Português）**

- 输出语言新增 `pt`：`lib/prompt-pt.mjs`（47 条提示词 + 78 条命令消息，与 en 逐键对齐），
  `replyLanguage.pt` 要求 Agent 用葡语回答。
- 7 个内置人设的葡语名称 / 简介 / 指令（`lib/personas-pt.mjs`），同一套指纹门。
- 界面文案 401 键葡语版；`LANGUAGE_VALUES` 与下拉同步加 `Português`。
- 至此界面文案覆盖宿主全部 8 种语言，不再有「回退中文 / 英文」这一档。

**新增：英文内置人设**

- 规范原文是中文，而 en 与 zh 同为宿主强制内置的界面语言 —— 不补这一份，英文用户会在
  英文界面里读到中文人设名与中文指令。`lib/personas-en.mjs` 补上 7 套英文名称 / 简介 / 指令，
  规则与其他语种完全一致（逐字节等于内置原文才替换，用户改写不覆盖）。
- 至此三层都是 8/8：界面文案 8 种、输出语言 8 种、内置人设 8 种（中文用规范原文）。

**新增：语言不一致时的说明与一次性切换**

- 卡背在「内置人设 + 界面语言 ≠ 输出语言」时注明：指令正文按输出语言显示（当前：X）。
  只对内置卡显示 —— 自建卡的正文是用户自己写的，与语言无关。
- 输出语言行新增一次性按钮「改用界面语言（X）」：点了把输出语言设成当前界面语言，
  走正常保存与审计。**不做自动联动**：那会在切界面语言时静默改配置、给活动会话注入，
  多标签页还会来回覆盖。C136 钉住「只提交 language 一个字段、点一次只发一次请求」。
- 三条新文案（按钮 / 提示 / 卡背说明）已同步到八份词典。

**修复（开发期拦下）**

- es / fr / de / pt 四份界面词典写进了文件，却漏了注册那一步 —— 切到这些界面语言仍是英文，
  而且没有任何报错。现在注册由 `DICTS` 一张表驱动，并新增 C135：装配后**实际注册**的
  语言必须与已内置的词典一一对应（静态断言 C125 同时检查这张表）。

**架构：抽出 `lib/personas-i18n.mjs`**

- `createPersonaLocalizer({ language, table })` 提供三件事：元数据查询、API 用的展示地图、
  提示词用的指令替换。规则（精确匹配、provenance、键不变）只有一份实现。
- `lib/personas-ru.mjs` 改为「数据 + 绑定」，导出名与行为不变 —— 俄语路径逐字节等于 v0.15.0。
- `index.mjs` 增加语种分发（`localizedInstruction` / `localizedPresentation`），统一四处调用点：
  主提示词、子代理提示词、`/soul` 命令回显、`GET /api/soul/personas` 的展示名。

**界面文案内置八语，不再需要 overlay 包**

- 设置页 / 侧栏那 401 个键现在内置 **中 / 英 / 俄 / 日 / 西 / 法 / 德 / 葡八份**（`client/index.mjs`），
  切界面语言即生效。v0.14.0 起俄语要另装 `dsh-soul-ru-lang` 才能看全，这一版起不需要了。
- **ru 词条并入自该包**（`dsh-soul-ru-lang@0.1.0`，MIT，Copyright (c) 2026 dsh-soul-ru-lang
  contributors），键序与译文未改动，只把 JSON 转成内联对象 —— 来源已在 README「界面语言」注明。
  装过旧包的用户**不卸载也不会坏**：注册按语言拆开，同一语言谁先注册谁生效。
- **ja 词条由本仓库起草**（401 键）：术语沿用宿主日语用词（セッション / ワークスペース /
  プリセット / サブエージェント），「人设」译作「ペルソナ」。日中同形的短标签（保存 / 使用中 /
  引用…）在 verify 里用显式清单放行 —— 想新增同形文本必须手动加进清单，这道摩擦就是它的作用。
- **注册一门一次，由 `DICTS` 表驱动**（`zh` / `en` 也不合并）。宿主对同一 `(ns, locale)` 重复注册
  会抛错，且是「先全量校验、再写入」—— 一次调用里有一门重复，整次一条都不写。拆开后撞车只丢
  那一门，不会像「`{ zh, en, ru }` 一起注册」那样把中文用户也拖下水。

**验证**

- `verify-config` 176 → 188 项：日语指纹门（上游内置文本一改就红）、日语完整性（7 条齐全、每段含假名
  ——汉字在日中同码位，假名是唯一可靠的「这是日语」信号、无换行 / BOM、不超字段上限）、替换规则三向
  （ja 换、zh 不换、用户文本不换）。
- `verify-client` 125 → 130 项：C125 改写为「注册按语言隔离」，C134 新增词典一致性门（四份词典
  键集与键序完全一致、每个键的 `{占位符}` 与 zh 一致、无换行、日语不得等于中文原文），
  C132 / C133 覆盖日语人设的名称与提示词口径。
- `verify-e2e-prompt` 140 → 152 项：E43–E54（ja / es / fr / de / pt / en）走真实 preview 路由，
  证明注册表查表在每种语言上都确实接上了线。
- 变异验证：去掉 `baseUiLocaleOf` 的 `ja` → C132 变红；把 `personas.saveConfirm` 从日中同形清单里
  移除 → C134 报「多半是漏翻」。两处恢复后全绿，说明断言确实守着实现。
- `npm run verify` 全链通过。

**已知限制**

- 八种语言的词典与七套人设译文都由本仓库维护，均未经母语者校对；措辞问题直接改对应表，C134 与指纹门会守住结构。

**致谢**

- @zznobzz（PR #6）：把俄语做成输出语言，并贡献了俄语人设译文。本版的 ru 词条、「内置人设跟语言走」的整套做法，以及后来的 `dsh-soul-ru-lang` 语言包，都源于这次合作。
- @kgmkm（PR #8）：提出日语作为输出语言。0.15.0 的日语支持由那次 PR 起步，本版把它补成了完整的一层。
- 「八种语言全部内置」这件事的起点就是这两条需求 —— 先有人问「能不能用俄语 / 日语」，才有了后面「界面文案也该跟上」。

### v0.15.0（2026-11-23）

主题是**日语**：把「输出语言」从三种扩到四种（zh / en / ru / ja）。改动全部落在文案层 ——
不新增依赖、不改存储格式、不动人设与绑定，`zh` / `en` / `ru` 三条路径逐字节不变。

**新增：日语作为输出语言**

- `language=ja`：system prompt 的段头与固定文案换成日语（`lib/prompt-ja.mjs`，38 条提示词 +
  66 条命令消息），`/soul` 的命令回显同样是日语，Agent 按要求用日语回答。
- 设置页「输出语言」下拉新增 **日本語**；`set_persona` / `set_subagent_persona` 的 `language`
  枚举同步扩展。
- 与 zh / en / ru 完全同构：`promptTextOf` / `commandMessages` 各多一个分支，未知语言仍回退中文。
- 日语表放在**独立模块**，而不是往 `PROMPT_TEXT` / `COMMAND_MESSAGES` 里加第四个键：
  `verify-config` 中「恰好两张表」「zh / en 键对齐」等既有断言因此一条都不用放宽，
  新增检查全部是纯新增（与 v0.14.0 的俄语同一手法）。
- 术语沿用既有英文原词（セッション / ワークスペース / プリセット / スキル / サブエージェント），
  不做意译 —— 否则同一条提示词里会出现「セッション」与「対話」两套说法。

**已知限制（本版范围）**

- **内置人设没有日语本地化**：`builtinInstructionForLanguage()` 目前只认 `ru`，`language=ja`
  时 7 个内置人设的名称 / 简介 / 指令仍是中文。v0.14.0 的俄语人设是单独一轮做的（含 SHA256
  指纹门），日语照那条路补，属于后续版本。
- **插件自身 UI 文案没有日语包**：`locale/` 仍是 zh / en / ru，日语用户设置页回退中文 / 英文。
  那是 overlay 语言包那一层，与输出语言无关（同 v0.14.0 的说明）。

**验证**

- 四套文案表（zh / en / ru / ja）逐键对齐：`PROMPT_TEXT_JA` = en 的 38 键 + `replyLanguage.ja`，
  `COMMAND_MESSAGES_JA` = 66 键与 en 完全一致；每种语言都有 `replyLanguage.<自己>` 且可达（`verify-config`）。
- 日语的新检查按俄语同等强度落位：模块存在、覆盖全部 en 键、只多 `replyLanguage.ja`、命令表键对齐；
  既有 zh / en / ru 断言未放宽一条。
- 26 个格式化函数的参数个数与 en 表逐一对齐；无空串；6 个改动文件无零宽 / 双向控制字符。
- 合并前 `verify-config` / `verify-client` / `verify-e2e-prompt` / `verify-trail` / `verify-nav-icon`
  全绿，CI 的 `verify` 同样通过；`verify-live-prompt` / `verify-compat` 的失败在 base 上同样复现，
  属本地宿主版本差异，与本版无关。

贡献：@kgmkm（#8）。

### v0.14.0（2026-11-19）

主题是**俄语**：把「输出语言」从两种扩到三种，并让 7 个内置人设在俄语界面下显示俄语。
两条线刻意分开 —— **输出语言决定提示词与回复**，**界面语言只决定显示**；混在一起会让
「我改了界面语言，结果 Agent 说话也变了」变成难以解释的行为。

**新增：俄语作为输出语言**

- `language=ru`：system prompt 的段头与固定文案换成俄语（`lib/prompt-ru.mjs`，47 条提示词 +
  78 条命令消息），`/soul` 的命令回显同样是俄语，Agent 按要求用俄语回答。
- 设置页「输出语言」下拉新增 **Русский**；`set_persona` 的 `language` 枚举同步扩展。
- 与 zh / en 完全同构：`promptTextOf` / `commandMessages` 各多一个分支，未知语言仍回退中文。

**新增：俄语界面下的内置人设本地化**

- 7 个内置人设的名称 / 简介 / 指令在**界面语言 = ru** 时显示俄语（`lib/personas-ru.mjs`）。
- **键始终是规范名**：俄语名只用于显示；config、变更记录、图片 URL、工作区绑定、会话覆盖
  里全是原名 —— 切换语言不会让已有预设失效。
- 送进提示词的指令跟随**输出语言**（只有 `language=ru` 才用俄语译本）；用户自己改写过的
  指令**绝不会**被替换（要求与当前内置文本逐字节相等）。
- 译文带 **SHA256 指纹门**：上游内置文本一改，`verify-config` 立刻变红，提醒更新译文。

**健壮性**

- `ctx.locale.register` 包上 try/catch：宿主或其它语言包抢先注册同一 `(ns, locale)` 时，
  只让界面文案回退成 key，不再让整个客户端 apply 抛错（那会把设置页 / 侧栏图标 / 光轨
  一起带走）。

**验证**

- 三语文案表逐键对齐 + 每种语言都有 `replyLanguage.<自己>` + 枚举取值全覆盖（`verify-config`）。
- 俄语真实编译断言 `E41` / `E42`：`language=ru` 必须编译出俄语段头与「Отвечай по-русски」。
- 客户端人设覆盖 `C126`–`C131`：en/zh 下可访问名是规范键、ru 下显示译文、`save` / `use` /
  `delete` 请求体始终是键、切语言不影响 payload、说明正文跟随输出语言。
- 上述断言均做过变异验证（把实现改坏一处，对应的断言就会红）。

**关于「界面语言」**

宿主 DSH ≥ 0.2.2 自带俄语界面（运行时经 `addLanguage` 追加 ja / es / fr / de / ru / pt）。
本插件自己的约 400 个界面键由单独的 overlay 语言包 `dsh-soul-ru-lang` 提供
（见 README「可选：俄语界面」），未安装时回退中文 / 英文；**Agent 的回复语言不受它影响**。

> 后续方向：把支持面扩展到宿主内置的全部 8 种语言（zh / en / ja / es / fr / de / ru / pt）。
> 方案定稿后会单独公布，届时现有的单语言模块会重构成通用结构。

### v0.13.0（2026-11-09）

主题是给「子代理」画出一条完整的人设边界：默认仍沿用人设（与旧行为一致），但可以关掉
继承；关掉之后主代理还能在派活那一刻，给每个子代理指定不同的角色 —— 一个「务实工程师」
去改代码，一个「严格代码审阅者」去挑问题，两者不该共用同一份性格。

**新增：子代理继承人设开关**

- 设置页 → 交互与界面 → **「子代理继承人设」**，默认**开**（= 与旧行为完全一致）。
- 关掉后，子代理的解析链变成：**全空中性基线 → 全局「子代理默认人设」→ 该会话自己的覆盖**，
  不碰工作区绑定、不碰目录绑定、不碰全局人格。
- 同组还有一个**「子代理默认人设」下拉**（只在关闭继承时出现）：选一张预设让所有子代理
  统一带同一个角色；选「无」则完全裸奔。

为什么默认开：v0.12.0 刚发布，再来一次「升级即改变行为」体验很差。开关能同时满足
「想要无人设」和「不想被打扰」两边，不必付破坏性代价（上游 PR #4 直接改默认值，本版不跟）。

**新增：`set_subagent_persona` 工具（主代理给子代理选角色）**

```js
set_subagent_persona({ persona: '严格代码审阅者', pending: true })   // spawn 之前排队
set_subagent_persona({ session: '<subagentId>', customInstructions: '只挑错，不改写' })
set_subagent_persona({ session: '<subagentId>', clear: true })
```

- **pending 排队**：DSH 的 spawn 是「带着任务一起出生」的，没有「先建空壳、再派活」的分步。
  主代理拿到 subagentId 时子代理往往已在初始化，这时再写 sidecar 是在抢时间。排队把动作
  挪到 spawn **之前**：子代理第一次装配 system prompt 时由 section 回调取走 —— 同一进程、
  同一份内存，不依赖任何时序。
- **归属校验比上游更严**：显式传 `session` 时必须出现在「自己名下的活动子代理」里，否则拒绝。
  上游 PR 的实现只校验 id 格式（`live` 仅影响文案，写入是无条件的）—— 那意味着主代理能给
  任意已知 sessionId 写人设覆盖。代价是「刚 spawn、还没进 `agents.list()` 的子代理」不能用
  显式 session 设置，而那正是 pending 要解决的场景。
- **参数不声明「关于你」**：`nickname`/`occupation`/`bio` 不在会话覆盖白名单里，声明了也写
  不进去 —— 声明了却写不进去等于对模型谎报能力。子代理真要「怎么称呼用户」，用
  `customInstructions` 写一句即可。
- 提示词里**常驻**一条派活提醒：工具定义只在「模型想调用某个工具」时才被读到，而
  「spawn 之前别忘了登记」是派活那一刻的决策 —— 不写进 system prompt，主代理派完就走。

**修正：输出语言不属于人设，从预设与「特质」组移出**

它决定两件事：用哪套提示词文案、要求模型用哪种语言回答。两件都与「这个角色是谁、什么
脾气」无关，所以：

- 从 `PERSONA_FIELDS` 移除 → 预设不再保存/还原它（旧预设里若残留，`normalizePersonas` 会剥掉）。
- 从「特质」组移到「交互与界面」，**改完即生效**（不再要求点保存）。
- 子代理**遵守**它（全局开关对每个 agent 都生效）。否则英文用户的子代理会收到一整份中文
  提示词 —— 实测过：`[角色设定]` 这类标签全是中文，对小模型的指令遵循质量有实际影响。

**新增：预设名兜底身份**

预设如果只声明风格维度（`style`/`emoji`/…）而没写 `customInstructions`，模型只会看到
「务实高效」，不知道自己在扮演「安全审计员」。名字是唯一携带角色意图的东西，此前只用于
查表与 ★ 标注 —— 现在编译子代理提示词时用它补一句身份层（有 `customInstructions` 时仍以
它为准，不重复）。

**修掉一条隐性通道：子代理调 `set_persona` 会改全局配置**

`set_persona` 原本直接写全局 —— 一个子代理调一次，主代理和所有别的会话一起换了人设。
这正是「共用同一份人设」的另一条通道。现在子代理调用只写**它自己**的会话覆盖
（`$DSH_HOME/soul-sessions/<sha256 前 32 位>.json`），动不到别的会话，因此也不需要审批。

**注入侧：两个降噪 + 一个判据修正**

- 与上次成功注入的文本相同时跳过（`lastInjectedPrompt`）。
- 子代理**本来就没有人设**时不发「人设已清除」注入；只有「原本有、现在清空」才通知。
- 这里的「本来没有」要看**上次装配时的人设有无**，不能看注入历史（注入只在配置变更时
  发生，一个继承着人设、此后配置没变过的子代理在注入表里是缺席的 —— 用后者判断会在
  「继承开着时启动 → 用户关掉继承」这条路径上漏发清除通知）。
- 也不能看「提示词是否为空」：language 是全局开关，无人设时仍会编出「用简体中文回答」
  一句。所以引入 `hasSubagentPersona()`，按人设字段判断。这条是读完上游 PR 的 commit
  演进后回查自己代码发现的。

**验证**

- `npm run verify` 全链 exit=0，共 **704 项**（新增 11 项工具行为 + 2 项判据断言；
  `verify-subagent-scope` 33 项）。
- 工具行为**第一次有了真实验证**：补齐 `@deepseek-ai/dsh-tools` 桩后发现，此前那次动态
  `import()` 一直 reject 并被 catch 吞掉 —— 也就是说工具压根没注册过，而所有断言都看不见。
  现在真的调 `execute`：越权拒绝、多子代理不猜目标、子代理不能调、pending 出生即生效、
  队列只消费一次、注入侧不得领走队列、clear 后回到无人设。
- **变异验证 12/12 全部被拦**。其中三条断言第一版是**无效的** —— 只钉了变量名（把条件换成
  `false && ...` 依然匹配），还有一条漏了「注入侧会不会领走队列」这个盲区。均已补上后重测。
- 装配与注入的判据从「直接调 `configForScope`」迁移到「走统一入口 `resolvePromptForAgent`」，
  同时新增断言要求入口内部仍必须有 `cwdOfAgent` + `configForScope`（否则统一入口会退化）。

**尚未做的**

- 浏览器实测：开关开→关、pending 排队、预设名兜底的真实渲染效果。需要真实 spawn 一个子代理
  观察，本机没有可自动化的通道（工具层已用真实 `execute` 覆盖，缺的是「宿主真的把子代理拉
  起来」这一步）。
- 上游 PR 里的「主代理在 spawn 之后立刻设置」这条时序路径：本版明确只支持「spawn 前排队」与
  「已启动的、在自己名下的子代理」，不支持抢时序写一个尚未注册的会话。

**致谢**

PR #4 的作者（@34262315716）把这件事想清楚了：中性基线用加法不用减法、装配与注入收口到
唯一解析入口、预设被删不回退全局 —— 这几条直接沿用。它的 4 个 commit 演进还暴露了两条
宿主事实（人设只在子代理启动时装配一次、工具定义只在模型想调用时被读到），本版据此改掉
了自己实现里的一个注入漏洞。

**安全加固（0.13.0）**

一次多路审计（JSON 层 / 前端注入 / 持久化）后的信任边界加固：

- **CSRF 防护**：所有「读请求体的写端点」统一在 `readJsonBody` 入口守卫，`config/reset` 与
  `history/clear` 各自单独加守卫。写请求必须带 `Content-Type: application/json`（CORS 简单
  请求防线），`Sec-Fetch-Site` 为 `cross-site` 时拒绝。GET 豁免（读不产生副作用）。
- **UNC 路径不解析真实路径**：对 `\\\\server\\share` 调 `fs.realpath` 会先发 SMB 连接、送出当前
  用户的 NTLM 哈希。UNC 一律跳过真实化，前缀匹配不受影响。
- **工具写人设默认要确认**：`requireToolConfirmation` 默认**开启**，`set_persona` 与
  `set_subagent_persona` 都会先征求确认 —— 不可信文本诱导模型改人设的口子被堵上。
- **子代理排队卡带归属**：`pendingSubagentPersonas` 每张卡记录父会话；`takePending` 只把卡
  给同一父会话的子代理，`parentSessionId` 缺失时 **fail-closed** 不领卡（原来拿不到归属就把
  所有子代理都算作自己的 —— 越权闸门失效）。
- **提示词防伪**：昵称 / 自定义指令 / 预设名进提示词前剥控制字符、转义行首 `[`（段头形态），
  `sanitizePersonaName` 拒绝含 `\n` 的名字 —— 伪造 `[执行规则]` 之类的注入被破坏。
- **会话 / 覆盖**值也过白名单：原先只校验键名，对象值会让装配抛错、超长文本绕过上限直接进
  提示词。现在值同样过 `sanitizeConfig`。
- **并发写加固**：sidecar 按会话串行化（原先没有写队列），临时文件名带随机后缀 + Windows
  EPERM 重试，写入后清理崩溃残留的 `.tmp`（含 PII）。

诚实的边界：CSRF 与「内网共享实例」的多用户隔离**不在**本版范围 —— 插件遵循宿主「单用户
单实例」模型（`webServer` 默认监听 `127.0.0.1`）。若配成 `0.0.0.0` 暴露内网，请另加反向
代理鉴权。

### v0.12.0（2026-11-08）

主题是把设置页从「底部一次性保存全量」改成「按作用域分区保存」：关于你 / 特质各自独立保存、交互与界面即时生效、新增高级选项分组的重置默认；并修掉三个互相缠绕的老问题——存为预设勾「保存后立即应用」看起来没反应、★ 归属与审计里的预设名从未落盘、以及工作区绑定的人设会在全局保存后被盖掉。

**新增：输入框快捷开关可隐藏（对应 [Issue #5](https://github.com/Aliuyanfeng/dsh-soul/issues/5)）**

用户 `cyt7732` 报的需求：输入框左侧常驻的「个性化已启用 · 绿点」开关挤压输入区，
人格设定后很少切换，属于视觉噪音；且此前只能靠手动注释 `client/index.mjs` 里那段
`ctx.slots.inject(...)` 来藏，**升级后会被覆盖回来**。

现在提供原生配置项 `showQuickToggle`（默认 `true`）：设置页「交互与界面」组新增
「显示输入框快捷开关」开关，关掉后 `SoulQuickToggle` 返回 `null` 不渲染，输入框不再
常驻该按钮；人格的开 / 关仍走设置页，功能不受影响。配置随 soul-config.json 持久化，
**升级后不会丢失**（不再依赖手动注释）。

配合的 guard：`showQuickToggle` 走 `!== false` 归一化（默认开），老配置升级回来后
不会凭空变关。C107 钉住「默认显示、关闭后不渲染」，`verify-config` 钉住 migrate 回退默认 true。


**修复：输入框快捷开关「关掉能生效、再打开不出现」**

症状（用户实测）：设置页 → 个性化 → 交互与界面 → 关掉「显示输入框快捷开关」并保存，按钮确实消失；**再打开则按钮不再出现**，只能刷新页面。看起来像「开关只管关不管开」的功能 bug，实际是一次崩溃。

根因是**条件调用 hook**。`SoulQuickToggle` 里那句提前返回写在了两个 hook 中间：

```js
const state = useSoulController((state) => state)
if (state.showQuickToggle === false) return null      // ← 夹在中间
const [failed, setFailed] = React.useState(false)     // 隐藏那次渲染根本走不到这里
```

宿主的输入框槽位组件是**常驻挂载**的：配置变化不会重新挂载，只靠 store 订阅触发重渲染。于是「显示」那次调用 2 个 hook、「隐藏」那次只调用 1 个。减少 hook 的那次渲染照样提交（按钮消失看得见，所以关掉是「成功」的），增加 hook 的那次则在 `useState` 处当场抛 `Rendered more hooks than during the previous render` —— 异常被宿主错误边界吞掉，本插件这一格从此空白。**这也是它只单向坏、且难以归因到崩溃的原因。**

- 同族违例一次扫干净，共 **4 处**：`SoulQuickToggle`（用户报的）、`SoulHistorySection` / `SoulWorkspaces` / `SoulSessions`。后三处判据来自 `props.subject`（挂载期不变），所以一直没暴露，但写法一样。修法统一：**hook 全部先调完，渲染守卫留在最后**。
- 那三处的 `subject.pkg.name === 'dsh-soul'` 判据原本在四处内联重复，且现在既用于渲染守卫、又用于 effect 内部自查 —— 收进共享函数 `isOwnPluginDetailPage`（内联写两遍迟早漂移）。
- ⚠️ 守卫下移带来一个真实回归：详情页区块的拉取 effect 原本被「提前 return」挡着，**在别的插件详情页根本不注册**；守卫下移后它每次都会注册。只在 effect 体内判一次、不把它写进 deps 的话，从别的插件详情页切到本页时 deps 未变 ⇒ effect 不再跑 ⇒ **变更记录永远空白**。判据必须同时进 deps（C24 抓到了这个形态，第一版修复就是这么漏的）。

**验证**

- `npm run verify` 全链 exit=0；`verify-client` **102 → 103 项**。
- C107 补了「同一棵已挂载的树 off→on」的行为断言（原先两次 boot 各建全新树，只走单方向）。
  - **但这条在本套件下是假绿**：实测把守卫挪回 `useState` 之前，三条断言全过。原因在测试垫片 —— 它按渲染路径分帧、按调用顺序取槽，槽位不够就地新建，对 hook 数量变化完全无感；只有真实 React 会抛。
- 所以这条规则改由**源码结构**钉住：新增 `scripts/lib/hook-order.mjs`（零依赖），规则是「组件体顶层出现守卫 `return null` 之后，不得再有任何 hook 调用」，C109 全量断言违例列表为空。深度用花括号计数而不是缩进 —— 客户端源码里就有组件体内少缩进两格的语句，靠缩进会漏。基准：修复前的 HEAD 命中 **4 处**（正好是那 4 个组件），修复后 0 处；把守卫重新挪回 hook 之间能复现报错。
- 尚未做的：**浏览器实测**。这台机器上没有安装 React、也没有构建步骤（`client/index.mjs` 就是源文件），真实 React 下「隐藏→显示」那条路径只能靠静态检查 + 逻辑推演。需要 reload 后手动确认：① 快捷开关开→关→开按钮能回来；② 从别的插件详情页切到 dsh-soul 详情页，变更记录有内容。

**改造：设置页底部那个「保存设置」拆掉了**

需求（用户原话）：「关于你有一个保存设置，特质保存设置、存为预设、更新到预设，然后像那种操作按钮的就没有保存你设置了，直接点击就生效，比如交互与界面，然后新增一个高级选项放到当前生效提示词下面，里面有重置默认按钮并给予二次确认提示」。

原先底部一个按钮提交**全部 19 个字段**。这不只是一个排版问题：服务端按 `{...current, ...patch}` 合并，整份提交意味着「你在另一格里留着没打算提交的编辑，会被这一格的保存顺带写下去」。所以这次改的是**载荷边界**，按钮长什么样只是它的可见结果。

三类字段，三种口径：

| 分组 | 字段 | 生效方式 |
| --- | --- | --- |
| 关于你 | `nickname` `occupation` `bio` | 本区末尾「保存关于你」，只提交这三个 |
| 特质 | `style` `headingLists` `emoji` `tables` `warmth` `enthusiasm` `replyLength` `language` `customInstructions` | 本区末尾「保存特质」，并列「存为全局预设…」「更新到全局预设」 |
| 交互与界面 | `enabled` `requireToolConfirmation` `showQuickToggle` `quoteAsContext` `showOverviewInSidebar` `trailEnabled` `trailColor` `trailSpeed` `trailWidth` | **没有保存按钮**，onChange 直接落盘 |

- 顶部「启用 Soul 个性化」总开关也归入即时：它此前是草稿字段，用户拨完还得再点一次保存才生效。
- **光轨颜色单独做 600ms 防抖**。取色器拖一次能产出几十个值，逐次落盘会把变更记录（默认只留 200 条）灌满 `trailColor`，真正的人设改动会被挤出去；而 `#679` 这种输入到一半的非法值更糟 —— 服务端是**整单拒绝**，一次拖拽能让这一串写入全部 400。所以现在：非法值不起定时器、就地给一行灰色提示（「色值需为 6 位十六进制…暂时未保存」），合法且与已存值不同（大小写不比对，服务端存大写）才防抖提交归一后的值。
- 「存为全局预设 / 更新到全局预设」跟着**特质**走：预设存的正是这几个维度，按钮挨着它们，「存的是我刚编辑的这些」就不用再解释了。输出语言不在预设范围内，由弹层里那两句「会保存 / 不会保存」说清差异。
- 提示语也要分区：`「关于你」已保存。` / `「特质」已保存。` —— 只剩一行「已保存」时，它回答不了「存的是哪一部分」。折叠态的分组摘要各自带 `· 未保存` 标记（保存按钮在 body 里，折叠时看不见）。
- 即时字段刻意**不做乐观更新**：store 值在响应回来后才变，开关会有几十毫秒滞后；换来的是「屏幕上的位置一定等于磁盘上的值」。乐观更新失败要回滚，而回滚在用户已经移开视线时，看起来像开关自己跳回去了。
- **新增「高级选项」分组**，位于「当前生效提示词」之后，里面只有一个动作：重置默认。单列三个理由：① 破坏性不同档（别处是改一格，这里是十几个字段一起回默认）；② 原先它和「保存设置」并排摆在底部顺手位置，而**删除预设**反而有二次确认 —— 破坏性更大的动作确认更轻，这个倒挂没道理；③ 它不属于任何内容分区。
- 重置现在走**确认弹层**：说清「关于你、特质、交互与界面都会回默认」＋「预设库与会话历史不受影响」（不说这句，用户要么不敢点，要么点完才发现预设还在）；有未保存草稿时再加一句「重置只改已保存的配置，那些编辑仍留在表单里」。取消 = 一次请求都不发。
- 顺带清掉的：`FIELD_KEYS` 现在按 `ABOUT + TRAIT + IMMEDIATE + EXTERNALLY_MANAGED` 四段组合，`verify-config` 的解析器改成**按展开语义递归**（原来抓单个数组字面量，一嵌套就看不见字段），并新增三段两两互斥的断言 —— 一个字段既是草稿又即时，就等于两处写入互相覆盖，谁后跑谁赢。原先两份重复的回退代码（19 个 setter × 2）合并成 `revertDraftToSaved()`：这两份副本正是上一轮那个「静默 ReferenceError」的来源。
- 全局 `button.save` 文案随按钮一并删除（留着就是死文案）。

**验证**

- `npm run verify` 全链 exit=0；`verify-client` **103 → 107 项**、`verify-config` 172 项、`verify-sidebar-visibility` 16 项。
- 新增四项都钉**请求体**而非界面：C110 分区载荷（两次保存各只带本区字段、提示各说各区）、C111 即时字段单字段落盘且本区无按钮、C112 光轨防抖（非法值不起定时器 / 连续输入只留一个 / 到期前零请求）、C113 重置的写盘次数（点一次为 0，取消仍为 0，确认后恰好 1）。
- 变异实测逐条确认过判定力：把 `saveSection` 的载荷改回整份提交 → C110 失败；防抖 `600` 改 `0` → C112 失败；删掉非法值守卫 → C112 失败；让「重置默认」直接执行 → C8 先失败，改成「开弹层**并且**执行」→ C113 失败（这是 C8 抓不到的形态）；即时字段载荷多带一个草稿字段 → C111 失败。
- `openAccordion` 助手改为幂等：折叠触发器是 toggle，而首屏默认展开的正是「关于你」，无条件点一下会把它关掉（实测把前置条件踩空）。设置页 POST 桩也补成「回读刚落盘的配置」—— 固定返回旧 CONFIG 时，「store 是否跟上」测的是桩答得不答。
- 尚未做的：**浏览器实测**。需要 reload 后手动确认：① 交互与界面各项拨完即生效、刷新后仍在；② 拖取色器只留最后一种颜色，变更记录里不被 `trailColor` 刷屏；③ 两区各留一半编辑时，分区保存互不牵连；④ 高级选项在提示词预览之后，重置要点两次才生效。

**修复：「存为预设」勾选「保存后立即应用」，看起来像没反应**

症状（用户实测 + 截图）：改完特质 → 存为预设 → 勾上「保存后立即应用」→ 弹窗关掉，但当前配置没换、★ 也没落到新预设上。同时指着那一行说「和其他地方统一」。

两件事，一件是样式，一件是真行为：

1. **那一行是全站唯一没走 `SoulSwitch` 的开关**。它自绘 `label + input + 说明` 三个节点，说明文字 `flex:none` —— 在 380px 的弹层里把标题挤成「一个字一行」，也拿不到 `.soul-toggle` 那套 `appearance:none` 重绘。现在换成同一个组件（宿主 `ui.Switch`，缺服务时降级为原生 checkbox），弹层里补一条 `.soul-modal .soul-toggle{padding:0;border-bottom:none}`（弹层自带内边距，别再叠一层行距）。
2. **配置其实写下去了，坏的是反馈**。客户端这一步发了两次请求（`personas/save` 带草稿 → `personas/use`），`use` 也返回了新的 config，`dirty` 也如实消失 —— 用户说的「没应用上」有两半：
   - **提示被闪清**。`usePersona` 换掉 store 之后，本帧的表单值还是旧的：`savedMap` 已经是新配置、`localMap` 还是旧草稿 ⇒ 这一帧 `dirty` 由假变真 ⇒ 「dirty 变真就清掉上一条『已保存』」的 effect 恰好在同一批更新里把刚弹出的「已保存并应用」抹掉。用户看到的就是点了没反应。判据是 `dirty` 的**跃迁**（deps `[dirty]`），所以它只在"按下时表单本来不脏"的那条最常见路径上坏：刚「使用」过某个预设 → 存为预设 → 勾选应用，全程没编辑过任何格子。修法：应用之后当场 `revertDraftToSaved(controller.store.getSnapshot())`，表单显示的就是刚生效的那套。
   - **★ 与「我切到了哪个人设」失去依据**（见下一节：`activePersonaName` 从没落过盘）。★ 这时完全靠字段反查 —— 多数时候反查给的名字也能对上，但没有任何机制保证它猜对：库里只要另有一条字段命中的预设（自建预设与内置声明同一组取值太常见），谁的名字排在前面谁就得 ★。变更记录里那条 `persona/use` 的 label 则一定是空的。
3. 顺带一条同族的**假成功**：勾选分支把 `use` 响应里的 `invalid` 直接丢了。预设里有一个字段取值非法时，实际只应用了一部分，界面却报「已保存并应用」——「使用」按钮那条路径早就检查过 `invalid`，勾选这条路漏了。现在两条口径一致：有 `invalid` 就报「仅部分应用，以下字段被跳过：…」。

**还修了一个看不见很久的：★ 与变更记录里的预设名**

`applyPersonaEntry` 需要知道「用户点的是哪个预设」，用来写 `activePersonaName`（★ 的依据）和审计 `label`。此前它从 `entry` 上读，而两个调用点传进来的 `entry` 都是 `resolvePersona()` 的产物 —— 它的语义是**纯净条目**（只有人设字段 + `updatedAt`，不带 name），于是：

- `activePersonaName` **一次都没落过盘**，★ 归属退回「按字段反查 + 名称排序取首个命中」—— 就是 0.9.0-p 当初要换掉的那个猜测；
- 本机变更记录里 **30 条 `persona/use` 的 label 全为空**，「昨晚我切到了哪个人设」这个问题审计答不上来。

源码锚点（`/activePersonaName: name/`）对这一切完全无感：源码里确实写着，运行时恒为空。**名字现在由调用方显式传第三个参数**（两条入口各一处），锚点改成同时钉签名、两个调用点、以及一条反向断言「不得从 `entry.name` 读」。

还有一条一并收紧：预设字段**全部非法**时调用方按 400 处理，但 `namePatch` 单独也能改脏 `activePersonaName` —— 失败的应用会留下一个「正在用它」的记号。现在它 gate 在「至少应用了一个字段」。

**验证**

- `npm run verify` 全链 exit=0；`verify-client` **107 → 108 项**、`verify-e2e-prompt` **100 → 110 项**、`verify-config` 172 项。
- C50 现在是两遍完整流程：全合法 ⇒ 恰好一次 `save` + 一次 `use` + 一条成功绿字；服务端回报 `invalid:['replyLength']` ⇒ 必须是失败红字并点出字段。C106 补弹层那一行的结构断言（宿主 `ui-switch`、弹层内零原生 checkbox、标题 `.soul-toggle-title` 与说明 `.soul-toggle-desc` 各一行）。
- ⚠️ 写断言时踩到 `textOf` 的坑：`findAll(n => textOf(n) === 说明文字)` 会把 `#text` 叶子也算成一个节点（一个 div 数出 2 个）。命中集合必须**先按类名收口**再比文字。
- 新增 **P 场景**（真实 `index.mjs` + 预置一份「库里有一条与内置内容完全相同的自建预设」的配置 —— 重复门禁上线后这种库在运行时造不出来，只能预置，而它正是 ★ 歧义的来源）：P1 草稿真的进库、P2 应用后 7 个字段落到活动配置、P3 生效提示词随之改变、P4 `activePersonaName` = 点的名字、P6 逐字段证明歧义真实存在、P7 ★ 指向用户点的内置卡、**P8 对照组**：擦掉记住的名字后反查把 ★ 给了另一条同内容预设（证明 P7 不是猜对的）、P10 400 的应用不记名字。
- 变异实测逐条确认：弹层那行去掉 `hint` → C106 失败（「说明文字 0 行」）；删掉 `revertDraftToSaved(快照)` → C50 失败（「期望恰好一条失败红字，实际 0 条」，提示被闪清）；删掉 `invalid` 分支 → C50 失败（「部分应用时必须报失败」）；`applyPersonaEntry(ctx, entry)` 少传第三参数、或改回读 `entry.name` → P4/P7/P10 与 verify-config 那条反向锚点同时失败；gate 掉 `Object.keys(patch).length > 0` → 只有 P10 失败。
- **C114 钉的是没改的那一头**：卡片上的「使用」只覆盖预设声明的人设字段，**不清掉**用户正在输入的「关于你」草稿。修完弹层最容易顺手给 `handleUsePersona` 也加一句整份回退 —— 在那里是错的：预设不动「关于你」（E25 的边界），那格编辑跟刚点的卡无关，「有未保存的更改」此时说的是真话。
- `scripts/` 门禁（C99）原先只拦非 `.mjs` 文件，本轮排查写的一次性脚本 `tmp-repro-*.mjs` 后缀合法、正好绕过 —— 现在 `tmp-` 前缀一起拦，脚本已删除。
- 尚未做的：**浏览器实测**。需要 reload 后手动确认：① 勾「保存后立即应用」后绿色提示留下、★ 落在新预设卡上、卡片区显示的就是这套；② 弹层那一行开关与设置页其余开关观感一致；③ 变更记录里「应用预设」这条带上预设名；④ 预设里塞一个非法值（如手改 `soul-config.json` 的 `replyLength`）时，勾选保存给的是「仅部分应用」而不是「已保存并应用」。
- 一处**刻意保留的不一致**，留给下次决定：弹层那条路径（无论勾不勾）沿用 0.9.0-t 的既定语义 —— 保存预设后**整份表单**回退到已保存配置，所以「关于你」里没保存的编辑会被一起丢掉；而卡片的「使用」不会。C49 钉住了前者。要不要把它也收窄到只回退特质区，是个产品判断，不在这次修复里顺手改。

**文案：「存为预设 / 更新到预设」→「存为全局预设 / 更新到全局预设」**

需求（用户原话）：「特质里的 更新和存为 都是对全局操作，改一下按钮文案」。

这两个按钮原先只说「预设」，而设置页里同时存在三种作用域：全局配置、工作区绑定、会话覆盖。点下去写的是**全局那一份**（预设库 `config.personas` 与全局活动配置），既不碰当前工作区的绑定，也不碰会话覆盖 —— 但按钮没提，用户只能自己猜。改文案就是把作用域写在脸上；`…预设…` 的省略号仍然表示「点开会再问一步」。

- 中英同步：`Save as global persona…` / `Update global persona`（英文原先是 `Save as persona…` / `Update preset`，同一个概念两种叫法，这次一并统一成 persona）。
- 键没动（仍是 `personas.saveAs` / `personas.updateTo`），所以这两个键名指向的**弹层标题与 aria-label 一起换掉了** —— 按钮叫「存为全局预设…」、弹窗标题叫别的，比原来更难解释。
- 「关于你」区刻意不放这两个按钮（E25 的边界：预设不含昵称/职业/介绍），`verify-config` 那条分区断言同时在按钮区文字里钉死了两个新文案，改词典不会悄悄跑偏。

**修复：工作区绑定了人设，却在全局保存特质后被全局人设盖掉**

需求（用户原话）：「我工作区绑定了人设头脑风暴伙伴，然后在设置-个性化-特质修改并保存，此时会话 header 上方仍然显示之前工作区绑定的人设：头脑风暴伙伴 工作区「Li6Daily」。但实际上回复的风格是我刚才修改特质的参数，这个感觉不太对」。

先把口径说清（这也是本次排查的正面产出）：提示词里每个字段的优先级是 **会话覆盖 > 工作区绑定 > 目录绑定 > 全局设置 > 默认值**，`enabled` 不参与分层、永远全局说话。工作区绑定是**部分覆盖**——只覆盖它显式声明过的字段。按这个口径，用户的预期完全正确：`头脑风暴伙伴` 声明了 style / headingLists / emoji / tables / replyLength / customInstructions，全局改这几项**不该**影响 Li6Daily。

根因是**同一个动作有两条送达通道，它们用了两个不同的解析函数**：

- 装配通道（每轮求值）走全链 `configForScope(快照, cwd, workspaceId, sessionOverride)`。
- 保存时的注入通道走遗留的 `configForCwd(config, cwd)`，而它等于 `configForScope(base, cwd, null, null)` ⇒ **工作区层与会话层结构上看不见**。后果不是「没送达」而是「送达了错的那一版」：19 个写入点（保存、重置默认、应用预设、增删工作区绑定、增删会话覆盖）每次都往绑定会话里塞一份全局人设，而该会话自己的 system message 仍是绑定人设 ⇒ 界面说 A、最新一条指令说 B，模型听后者。
- 本机日志拿到了这两行打架的原样：`session-c2201f85…`（Li6Daily）第 77 行 `system/message` 是绑定的「先发散再收敛」，第 84 行 `agent/inbox/spliced` 的注入快照却是全局的「你是一个搞笑的人」。配置侧也对得上：`a599e7dd…` 的覆盖项 `__persona: 头脑风暴伙伴`、`style: casual`，而全局当时已是 `style: humorous`。
- 同源第二处：设置页/总览的「这个会话现在是谁」（`describeActiveSessions`）也在用 `configForCwd`，而它自己的注释写着「与真实装配同一条路径」—— 装配早已换掉，那句注释一直在说假话。**失效注释比没注释更糟**：它让下一个读代码的人以为这个 bug 不存在。
- header 那一格反而是对的（`sessionScopeView` 用的是 `configForScope`）。这就是症状难以归因的形状：三个消费者、两种口径。

修法：

- 注入通道改为与装配同一个解析函数、同一批输入（`sessionIdOfAgent` + `sessionWorkspaceIndex` + `sessionOverridesOrNull`，全同步 —— 装配里绝不能 await）。顺带把快照的**框定语**（「配置已更新…」那段）也按该会话生效配置取文案：`promptTextOf` 只认 `language`，全局英文 + 工作区中文人设时说明文字不该还是英文。
- `describeActiveSessions` 同样改为分层解析，并把 `workspaceId` 提到分支之前 —— 「没有 cwd」不等于「没有工作区归属」，那个分支原先直接用全局反查。原先允许 1 处「用全局配置算生效人设」的红线现在收成 **0 处**：允许那 1 处，就是给「绑定在界面上一格生效、一格不生效」留了个合法出口。
- **删掉 `configForCwd`**，并加一条结构红线（函数不得存在 + 调用点为 0）。上一版这里是「薄包装只该转调、不得保留第二份合并实现」—— 那句话没错，但它允许一个"只按 cwd 解析"的合法入口继续存在，而两个调用点正是从这个入口把整套语义用错的。守接口比守实现更耐久。

**验证**

- `npm run verify` 全链 exit=0；`verify-e2e-prompt` **110 → 116 项**、`verify-config` 172 项。
- 新增 S11–S16 全读**注入通道收到的文本**与显示侧报出的名字。原有的 W7/W8 只测了目录绑定层，工作区层从来没进过注入通道的断言 —— 这正是该 bug 能活这么久的原因：装配通道一直是对的，所以只看 `promptFor()` 的 S1–S6 全绿。
- S11 的判据选 `customInstructions` 是有原因的：`ws_strict` 覆盖了它、会话层没覆盖它、而全局刚被改掉 ⇒ 「注入用的是哪一层」在这一格上有唯一答案。S14/S15 是对照组，证明 S11 不是「注入根本没发生」或「所有会话都被换成绑定文本」。S16 专门测无 cwd 但有归属那格（旧形态下它报 `persona: null`）。
- 变异实测三发，各打掉不同项：**两条层都退回** `null, null` → S11/S12/S13 失败（`{"工作区指令":false,"全局泄漏":true}`，正是用户报的形态）；**只丢会话层** → S12/S13；**只丢工作区层** → S11/S13；**显示侧退回** → S16 与 verify-config 的结构红线同时失败。
- 尚未做的：**浏览器实测**。Li6Daily 那条会话里错误快照已经落进历史，下一次任意保存会注入正确文本压过去，新会话从第一轮就对；要立刻干净就开个新会话。

**补上的那一句**

修完之后优先级从此变「硬」：全局改那几项对绑定会话**真的不再有任何影响** —— 语义正确，观感上却像「改了没反应」。所以特质区的**保存按钮下方**补了一句说明。

形态第一版是**一行 64 字的正文**，用户直接打回：「特质里全是 select，一行文字展示太突兀了」。改成「人设预设」那一区已有的**短行 + ⓘ**形状后，正文一句话把人拦住，规则全文收进问号：

> 正文：**这里保存的特质不会作用于绑定了人设的工作区或目录。**（25 字）
> ⓘ：**优先级：会话覆盖 > 工作区绑定 > 目录绑定 > 全局设置。绑定是部分覆盖，只接管那个人设声明过的字段；「关于你」（昵称、职业、介绍）不在绑定范围内，永远用这里的值。**（79 字）

中间那次退回本身也是一条经验：**「突兀」不是文案长短问题，是形状问题**。同一句话换成一个本页已有的形状（短行 + 问号），就不再像插在表单表头里的条款 —— 本页已经教过用户「那个形状是提示，不是内容」。

位置也被退回过一次。第一版按「规则要先读到，再动手编辑」放在**第一个字段之前**，用户看了说「还是放特质下按钮下面吧」—— 这一句解释的其实是**那个按钮的后果**（按下去之后那个会话还是没变），所以它挨着按钮才挂在正确的疑问上；放在区顶反而像区说明，而本区的区说明已经是折叠标题那一行。

五个刻意的选择：

- **说规则，不说状态**。设置页并不知道用户眼前是哪个会话（他可以同时开几个工作区），报「当前绑定是 X」是假装知道一件它不知道的事 —— 那格信息本来就在绑定区与总览里。
- **贴在保存按钮下方**，不在第一个字段之前：困惑发生在按下去之后，不是发生在编辑时。第一版的「先读到规则再动手」被用户改掉了，位置从此由 C115 的顺序断言钉住。
- **必须带上「关于你不受影响」**。少了它，用户会把整页当成都被绑定接管，进而去解绑 —— 那比不解释更糟。
- **穷举「昵称、职业、介绍」只在 ⓘ 里**，正文只留分组名「关于你」：那三个词就写在上一区的标题与字段里，正文重列一遍是条款腔（C34 钉的就是人设预设那一区的同类瘦身）。
- **不写「这 6 项」，也不指路到「工作区绑定」分组**。自建预设可以声明 7 项（含输出语言，见下条），写死数字就是等着漂；而设置页不保留那个分组（C35），指过去是领路到不存在的地方。`工作区绑定` 只作为**层级名**出现在优先级链里，那不是去处。

验证：`verify-client` **109 项**（C115，读渲染树：正文取 `.soul-note-text`、全文取 `.soul-hint-tip`，而不是只 grep 源码）。`traits.scopeNote` 正文另有 ≤40 字闸（与 `personas.hint` 同标准）。变异每一发都被 verify-config 与 verify-client 同时打掉：**退化回整段正文**（去掉 ⓘ）→ 结构锚点 + C115 数到 0 行；**ⓘ 里没有全文** → 「问号里应有分层规则的全文」；**加一句「请到『工作区绑定』分组改」** → 指路红线；**优先级链写反**（全局排在工作区之前）→ 链序断言；**挪回按钮上方** → 顺序断言（说明 486、按钮 595）+ 结构锚点；**整行删掉** → 结构锚点 + C115 数到 0 行。

**一条没修、也不该顺手修的**

- 内置 `头脑风暴伙伴` 没声明 `language`，所以输出语言永远走全局；「关于你」三字段是全局的，预设根本不含。要让某工作区把语言也钉住，得用**自建**预设。这是部分覆盖的设计后果，不是泄漏。


### v0.11.0（2026-11-06）

共 65 个提交。主题是**从零加上「引用作为上下文」**，并在中途做了一次架构级重写：历史胶囊从「靠 DOM 时机推断」改成「按消息唯一 id 真绑定」。同时按 Issue #3 给侧栏人设总览加了显示开关。

**新增：引用作为上下文**

- 在回答里选中一段文字 → 点「引用」，作为**运行时上下文**随下一轮请求送达模型。不进消息正文，也不写进对话历史。
- 走 `systemPrompt.context` 而**不是** section。理由：section 的产物是 system message，一旦进会话历史就固定了；而 context 由宿主在每次模型请求前 `refreshContext` 重新求值 —— 正好匹配「用户随时加 / 删引用」这种高频变化。
  - `required: true`：即使宿主或用户调用 `suppressRuntimeContext()`，引用也要送达。它承载的是用户明确表达的意图，静默丢弃比不提供更糟。
  - `interpolate: false`：引用原文里若含 `{{...}}`，插值的严格模式会让**整个** system prompt 装配抛错 —— 不是「忽略那段」，而是该会话每一轮都失败。
- 历史胶囊：发送后消息上方留一枚「N 个已选文本片段」，hover 显示引用原文（自带 tooltip，不用原生 `title`：有延迟、不可控、可能被截断）。
- 队列交互：排队消息的按钮区标出「含引用」；队列项数量减少时引用立即失效 —— 它只属于「我按发送的那一条」。

**架构变更：历史胶囊改为「按消息唯一 id 真绑定」**

旧实现靠 DOM 观察 + 推断决定「这条消息属于哪一轮」：`pending` / 消息数增加 / 最后一条文本变化 / 快照前最后一条…… 在桌面端反复出现三种症状：胶囊不出现、迁移到最新消息、过几秒消失。每次补一个洞，另一个洞就冒出来。

根因是**引用与消息之间没有关联**，全靠渲染时机猜。新实现：

| 端 | 做法 |
| --- | --- |
| host | 订阅 `session/event`，`user/message` 提交时按 **`event.data.id`** 把引用落盘到独立 sidecar（`lib/quote-binding.mjs`，文件名 sha256、内容与预期 sessionId 互校验防串会话） |
| client | 遍历 DOM 的 `data-chat-node-key`，提取尾段消息 id 去查表，命中就在**它自己那条**消息上方画胶囊 |

两端能对上的依据（查自宿主源码，不是推测）：
- `dsh-client-ui-conversation`：`messageDefinition.kind = "input-message"` 的 `match` 返回 `{ id: String(event.data.id) }` —— 节点 id 就是 `user/message` 的 `data.id`。
- `dsh-client-ui-chat`：`"data-chat-node-key": routedNode.key`，实测形如 `13:input-message<uuid>`，`<uuid>` 即 `event.data.id`。

状态也一并收敛成**一份** `quoteSnapshot`：一次写入（`setQuotes`）、两处只读（送达的 `text()`、胶囊绑定的 `session/event`）、一处消费（用户真消息提交时）。中途曾拆出第三份 `quoteDelivered` 给「重试」用，实测重试发生在消息提交之前、快照本就还在，属多余 —— 已删除。

**新增：侧栏「Soul 人设总览」显示开关**（Issue #3）

- 设置页新增「在侧边栏显示人设总览」，**默认关闭**：侧栏位置有限，不该强制占用。
- 关闭时侧栏图标被**真正注销**（不是隐藏），位置让给别的插件。依据：宿主 `sidebar.panellist` 是 `kind: "list"`，按**列表项 id** 生成按钮，注册项在位置就在 —— 让图标组件 `return null` 释放不了空间。
- `main` 面板**常驻**：设置页的「打开人设总览」按钮任何时候都能 `selectPanel` 打开它。若连面板一起注销，按钮会切到一个未注册的 key，宿主「保持当前选择」，看起来像点了没反应（0.9.0-ag 踩过）。

**修复**

- **引用根本没进模型上下文**（用户报：「思考过程是在猜我的意思，没看到引用」）。根因：客户端按 Enter 就 POST 空数组清空 `quotePending`，而 `text()` 在**消息提交之后**才求值，读到的是空。改为读 `quoteSnapshot`（消息提交才消费），`quotePending` 降级为「草稿是否带引用」的可查状态。
  - 这条链路此前**没有任何测试覆盖**：所有 e2e 只断言 `context` 被注册，从没断言过 `text()` 返回什么。新增 `verify-quote-delivery.mjs` 直接断言返回值（真挂载 + 模拟 setQuotes → 清空 → 重试 → 消息提交 → 下一轮）。
- **胶囊消失**（修好送达后的回归）。根因：宿主每轮会 append **两条** user/message（都带 `surfaceOp=append`、都带 `data.id`）—— 一条是 runtime-context（引用上下文本体，`source.kind = "runtime-context"`），一条是用户真消息（`source.kind = "user"`）。我们的监听只按 `type + surfaceOp` 过滤，于是 context 那条抢先消费了快照，胶囊绑到一个不渲染成 `input-message` 节点的 id 上。修法是增加 `source.kind === "user"` 过滤（与宿主 `createUserMessage` 的判别口径一致）。
- 胶囊 tooltip 宽度固定为输入框的一半（`calc((var(--dsh-chat-content-width) + 32px) / 2)`），长引用不再撑破布局；胶囊改为右侧对齐（`align-self:flex-end` + `margin-left:auto`），tooltip 从 `left:0` 改 `right:0` 向左展开。

**决策与取舍**

- **引用作为上下文默认关闭**：DSH 自带 `@deepseek-ai/dsh-message-quotes`（「消息引用」），交互入口与本功能完全相同，但引用会插入输入框成为可见可编辑的 Markdown 引用块，形态更符合预期。本插件保留该功能给「引用不该进正文」的场景，但默认不抢官方的位置，并在设置页文案里明确提示用户优先用官方功能。
- **侧栏总览默认关闭**：同理由 —— 不强制占用位置，需要的人手动打开。

**验证**

- 全链 `npm run verify:strict` **625 → 628 项**通过。
- 新增 6 个验证脚本：`verify-quote-binding`（纯函数行为）、`verify-e2e-binding`（host 落盘 → 端点 → client 绘制闭环）、`verify-quote-binding-source`（绑定必须落在用户真消息 id 上）、`verify-quote-delivery`（引用真的进了 `text()` 返回值）、`verify-sidebar-visibility`（字段全集对账 + 槽位动态增删）。
- 判断力对照（每个修复都验证「改回去会被拦」）：
  - 去掉 `source.kind` 过滤 → 「应绑定到 user-uuid-1234」失败
  - `quotesOf` 改回读 `quotePending` → 「模型看不到引用就只能靠推理猜」
  - 侧栏 `sync()` 去掉注销 → 「关闭分支里必须真的调用注销」
  - `savedMap` 漏字段 → 「dirty 永远不消失」

**测试自省**

本轮踩到的三类坑，都已固化成断言：

1. **源文本契约要钉「条件本身」，不能钉变量名**。`sent.index`、`sent.nodeKey` 这类变量在 `if (false)` 块**内部**仍然存在 —— 只查变量名的断言对「条件被改成常量」完全无感。同类错误连续犯了三次。
2. **文案断言要钉语义组合，不能钉单个词**。「hint 里必须出现『官方』」这条，文案里另有「推荐优先使用官方功能」，删掉「官方已内置」照样通过；改成查 `/官方[^。；]{0,12}内置/` 才生效。
3. **「读源码看到某属性存在」不等于「它在你操作的节点祖先链上」**。`data-chat-turn` 在 `flowItem` 上确实存在，但 React 对空值**不渲染该属性**，`userRow.closest()` 永远返回 null —— 这也是后来转向 `data-chat-node-key` 的起点。

以及一条更贵的教训：**发布前要先问「这条链路有测试吗」**。引用送达的 bug 藏了几十个提交没被发现，就是因为所有测试都停在「注册成功」，没往「返回值」再走一步。

### v0.10.0（2026-11-02）

延续 v0.9.0 的开发线，共 31 个提交。主题是**把「谁在生效」这件事搬到一个面板上**，并顺手把整个插件的按钮规格与宿主对齐。

**新增**

- **「Soul 人设总览」面板**（侧栏入口 + 中间列 main 面板，默认开启）：当前生效 / 工作区 × 会话级联 / 预设库三段。侧栏入口与 main 面板**成对注册**（只注册一侧会得到「点了没反应」的空壳）
- **就地操作，少跳页面**：
  - 「切换 ▾」直接换全局人设（原先要 设置页 → 个性化 → 展开人设预设 → 找到卡 → 点使用，四步）
  - 失效绑定的「修复」就地展开预设胶囊改绑（原先要跳到插件详情页，改完还得切回来）
  - 为此给「用这个」与「取消本会话的临时人设」拆了独立类名：两者尺寸需求不同（前者与主按钮配对走 md，后者是列表语义），共用一个类改一个会坏另一个
- **会话行可点击跳到主视图**：键盘 Enter / Space 亦可；id 形式**两种都试**（无前缀 / 注册表原样）——宿主 `resolveTarget` 的校验依赖运行时状态（`summaries` 是否已加载、`sessions` 是否已实例化），押一种会静默失败
- **空会话识别与默认隐藏**：判据是**逐帧解压日志找 user/assistant 消息**，不是文件大小（实测真实空会话 8.6KB～22.6KB，按大小判会误判），也不是只解首帧（实测会把 18 个有对话的会话误判成空）
- **自动刷新**：订阅 `soulController` store 的关键字段指纹 + 监听 `layout.panelInfo`。用指纹而非全量响应，是为了避开 `saving`/`loading` 这类高频字段把面板刷成幻灯片

**改进**

- **标题读取改走宿主投影**：原先靠 `readTitleSnapshots` 为每个会话折叠整条事件流（34 个约 5 秒），只能「先显示短 id、标题稍后补」。改读 `sessions.list` 快照里的 `projectionValues.title`（侧栏用的同一份），**零日志读取**
- **首屏骨架**：数据只差约 100ms，但「加载中…」三个字一闪会让人注意到延迟；改骨架占位，读屏仍能读到加载状态
- **判空结果落盘缓存**（`$DSH_HOME/soul-blank-sessions.json`，键含 mtime）：逐帧解压 34 个会话约 400ms，全在点开面板的关键路径上。冷进程首次 408ms → 116ms
- **面板自滚动**：不假设宿主容器高度可继承（那些类名 hash 过、CSS 在 web 前端 bundle 里），直接量祖先链里第一个会裁剪的容器
- **五类按钮全部对齐宿主 `Button.module.css`**：
  | 按钮 | 规格 |
  | --- | --- |
  | 总览「切换」/「修复」 | `sm + outline`（28px / 12px / radius-sm / .5px border-l3） |
  | 工作区预设胶囊 | `sm + outline` |
  | 人设页「取消本会话的临时人设」 | `md + outline`（36px / 14px / radius-md） |
  | 人设页「用这个」 | `md + primary`（与「取消」同行，字号行高必须一致） |
- **光轨拖尾根治**：真正决定人眼可辨的是**折点间距**（= 拖尾跨度 ÷ 折点数），不是层数。8 层 22px、16 层 9.9px 都能看出分段；改成 48 层 + 8% 跨度 → **1.68px**，低于视觉分辨极限（约 2px），并把线端全改圆头
- **字体阶梯对齐宿主**：16/600 · 14/600 · 13/500 · 12/400 · 11/500，字重不超过 600

**修复**

- 会话行标题显示成字面量 `session-`（`slice(0,8)` 恰好切在前缀上）
- 会话标题全部退化成 8 位 id（阶段 2 的合并依赖函数式 setState 拿到最新 prev，改为独立 state + 渲染时查表）
- 「N 个会话」把归档会话也算进去（某工作区显示 24 而实际只列 10）
- 失效绑定的「修复」按钮太隐蔽，用户实际找不到（11px 次要灰 + 透明底）
- 会话编号与侧栏口径不一致（曾显示 49 个而侧栏 4 个）
- 光轨拖尾露出分段色阶（两次返工，见上）
- 会话行跳转静默失败（`catch {}` 吞掉了宿主的 `unknown session` 错误）
- 预设库给出一个点不动的跳转按钮（宿主设置弹窗没有公开打开方式），改为如实指引

**验证**

- 断言总数 542 → **554 项**（13 个验证脚本）
- **光轨性能实测**（Chrome headless + CDP，120 帧）：16 / 48 / 96 层均为 **60 FPS**，平均 16.67ms、p95 16.8ms —— `stroke-dashoffset` 的重绘面积始终是同一条线，与层数无关
- **亮/暗对比度实测**（真实宿主 token + alpha 合成，14 个元素）：修正了空会话开关的对比度（`label-tertiary` 亮色 3.71 → `label-secondary` 5.80）

### v0.9.0（2026-10-29）

**新增**

- **三级配置作用域（Global → Workspace → Session）**：人设不再是全局唯一 —— 工作区决定「这个项目用什么人设」，单个会话还能临时覆盖，其余字段逐级继承。合并语义与「应用预设」同一条规则（字段级部分覆盖），用户在设置页点「使用」看到的效果，与作用域里自动拿到的**逐字段一致**
  - **身份解析**：`sessionId → workspaceId` 索引在装配路径**之外**维护（宿主 `systemPrompt.section.text` 是同步调用，不能 `await` 也不能线性扫描），三个重建时机：首轮、宿主 `domain/changed` 事件、装配未命中时下一拍重扫。索引未命中回退**目录前缀匹配**（复用 0.8.1 的 `lib/bindings.mjs`），再未命中回落全局 —— 失败方向安全：任何一环不可用只能在「更精确」与「更宽松」之间移动，不会变成「错误的人设」
  - **`enabled` 任何作用域都不能覆盖**：全局总开关始终说话。工作区与会话的覆盖白名单都不含它，合并函数里还有第二道过滤 —— 否则「关掉插件」就不成立了
  - **会话覆盖存储**：`$DSH_HOME/soul-sessions/{sha256(sessionId)[:32]}.json`，与 `soul-config.json` 同级。文件名哈希而非转义（定长、无歧义、天然规避路径穿越），内容里另存原始 `sessionId` 并与文件名互校 —— 改个文件名就能读到别人的覆盖这条口子被堵死
  - **配置修订号**：每次配置替换 `configRevision +1`，装配路径**只取一次快照**并把用到的修订号写进诊断状态。修掉一个真实隐患：`configCache` 由写队列整体替换，一次装配里多次读可能拿到两个版本 —— 症状正是「System Prompt Updated 已出现、模型却仍用旧昵称」。现在 `/api/soul/status` 能回答「进模型的是哪一版」
- **会话「人设」tab**（宿主 `conversation.view` 槽位）：插件能拿到**当前会话 id** 的唯一正规入口（设置页的 `slotInject` 是空串）。左侧卡牌轮转（与设置页人设卡牌同构：中心大卡 + 两侧露边、位置指示只标中心卡），右侧详情面板与设置页卡背**逐字相同**（六个维度 + 自定义指令全文）。「用这个」即时生效不经保存按钮；提交只带该预设声明过的字段
- **插件详情页「工作区人设」**：平铺卡片，未绑定的排前面（那正是用户来这页要处理的事），点「绑定人设」内联展开人设胶囊。覆盖指向的预设被删后如实标注「人设『X』已不存在」—— 为此覆盖项里带 `__persona` 引用字段（不进合并、不进审计、只剩它时算空覆盖）
- **会话覆盖回收**：三阶段保守状态机（发现候选 → 30 天宽限期 → 可回收），判定依据是 `sessionPersistence.list()`（扫磁盘），**绝不使用 `agents.list()`** —— 那是 live registry，会话切走就消失，用它判定会误删正在使用的覆盖。双条件：时间够**且**本轮扫描完整；扫描不完整时状态机对所有条目返回 keep。双入口：`/soul sessions [--apply]` 与详情页按钮，默认 dry-run，打开详情页不自动扫描
- **工作区覆盖放 `soul-config.json`、会话覆盖放 sidecar**：前者是配置（低频、有上限、用户在意变更历史），后者是状态（高频、无上限、随会话生灭）。性质不同，存储边界不同

**修复**

- **工作区绑定误报「人设已不存在」**：失效判断只查了 `config.personas`（磁盘上的自建预设），而内置预设只存在于代码里的 `BUILTIN_PERSONAS` ⇒ 绑定指向内置预设（自驱型协作者 / 头脑风暴伙伴）被判成失效、标红。改用 `mergePersonas` 的合并视图
- **侧栏图标顶掉插件图标**：注册 `sidebar.panellist` 时复用了宿主的 id `'plugins'` —— 文档里 "reusing a shipped id puts you in THAT cell" 的含义是**替换该单元**而非并存，结果插件管理器的图标消失。已回滚为自己的 id，并暂时隐藏该入口（等独立 main 面板做好再启用）
- **工作区人设区块整块消失（React #130）**：图标名写成 `ui.IconRefreshOutline14` / `ui.IconTrashOutline16`（照抄 npm 包的 `.d.ts`），但宿主 **seed 给插件的模块表**只有 `*Regular` / `*Medium` 后缀 ⇒ `undefined` ⇒ 渲染 undefined 组件 ⇒ 宿主卸载整个 slot entry。**类型声明 ≠ 运行时可用**，判据要以宿主 bundle 的 `TU` 定义为准
- **测试桩掩盖了上面那个 #130**：`verify-client` 的 `ui` 桩原先是 Proxy 无脑返回函数，拼错的图标名静默通过。已改为白名单 + 校验，访问未声明名字直接抛错
- **绑定按钮悬停时整块变黑**：自绘 `<button>` 继承了宿主基础按钮样式（实心主色底 + 白字），插件又把文字色压成近黑 ⇒ hover 时深底深字，整块全黑。四处按钮统一改用宿主 `ui.Button`
- **切换预设后会话 header 的人设名不更新**：组件自己按 `[sessionId]` 依赖去拉，作用域变化时不会重算。改为全局 store 单一数据源（`sessionScopes`），store 必须换引用才触发重渲染
- **输入框人设标签的层级标注整块不显示**：`inject` 对 `session` 作用域收到的是**位置参数** `[sessionId]`，代码按 props 对象解构 ⇒ 恒 `undefined`
- **内置徽标在卡面上位置漂移**：`.soul-persona-badge` 有两套外观（卡面 absolute/玻璃底/白字、卡背头 描边式/inline/灰字），卡背那条**不限定上下文**，覆盖了卡面样式而自己不写 `position` —— 徽标变成「absolute 定位 + 描边式字号」的混合体在插画上漂。会话 tab 的卡面徽标因此漂移（它没有 `.soul-persona-back-head` 包裹，`position:static` 的重置不生效）。修法：卡背规则限定到 `.soul-persona-back-head` 内
- **会话覆盖读取失败时显示过期数据**：reload 失败不清空 view，界面继续渲染上一次成功的列表。现在失败即清空
- **React error #310（会话「人设」tab 崩溃）**：hook 写在 `if (view === null) return` 之后，首屏与加载后两次渲染的 hook 数不同。已提到所有提前 return 之前
- **CSS token 引用三个宿主不存在的变量**（`--dsw-font-mono` / `--dsw-alias-label-warning` / `--dsw-alias-state-warning-primary`）：`var()` 静默回退，路径掉字体、警告色变继承色

**变更**

会话「人设」tab 与周边标识做了整体重做，目标是「和宿主同一套视觉语言」：

- **人设标识出现在四处**：会话 header、新会话行（hero）、侧栏会话行（hover 徽标）、人设 tab。四处的面具图标**共用一份几何**（`SOUL_MASK_PATHS` + `soulMask()`）—— 此前各处各抄一份 path，「下巴改圆」只改了 header，另两处仍是尖下巴，同一副面具长出两种轮廓
- **面具图标**：自绘 SVG（宿主 primitives 里没有面具）。造型为戏剧双面 —— 左眼笑、右眼哭、嘴左高右低，盾形圆下巴。试过威尼斯假面与「两张交叠面具」，最终选定单张双面：14px 下三笔都清晰（交叠轮廓在 14px 会糊成一团）
- **会话人设卡牌**：200×200 → **300×300**，与右侧详情**等高**（338px = 卡 300 + gap 10 + 导航 28）；容器保持 1:1，插画 512×512 不裁；卡牌可轮播（左右箭头 + 圆点），卡本身不可点
- **详情面板固定高度**：`max-height` → `height:338px`。切换预设时面板高度不再随自定义指令长度上下跳
- **当前人设名加粗 + 非默认特质摘要**：名称后跟 11px 次要色小字，内容是「风格 + 偏离默认值的维度」，复用 `personaRowMetaOf`，与卡面摘要、详情面板同源
- **侧栏会话行 hover 徽标**：不用点开会话就能看到该会话现在是谁。数据在首次挂载时**按需自拉**（原先只有插件详情页会拉 `loadBindings`，侧栏先挂载时数据恒空 ⇒ 徽标永不渲染），模块级 in-flight 去重避免 N 行各发一个请求
- **人设显示进宿主的 hover 信息卡**：用宿主槽位 `sidebar.session.row.hover`（与自动任务摘要同一张卡），而不是另起一个自绘 tooltip。文字规格逐项对齐宿主同槽位住户（`ui-schedule` 的 `.task` 族：gap 8px / 12px / 行高 16px / 次要文字 bluish-300 / 主体 bluish-00）。**用 static 色不用 alias 色** —— 宿主卡片恒为深色，alias 会随主题翻转成深字压深底
- **徽标气泡改用宿主 `ui.Tooltip`**：原生 `title` 画的是系统浅色气泡，与隔壁「置顶/归档」的黑色气泡并排两种样式。参数照抄宿主的 `PinSessionRowButton`（side bottom / align end / delayMs 500 / portal）
- **变更记录改分页**：原先「先铺 20 条 + 还有 N 条 → 全部摊开」，摊开后比详情页还长且无法收起。现为每页 20 条 + 分页器；记录被清空或保留条数调小时页码自动收敛到最后一页
- **工作区绑定按钮统一到宿主 `ui.Button`**：自绘 `<button>` 会继承宿主基础按钮样式（实心主色底 + 白字），插件又覆盖文字色 ⇒ hover 时深底深字、整块全黑
- **工作区人设的改绑/解绑改为宿主同款文字按钮**：照抄设置-模型页的「编辑 / 删除」（`secondaryButton`：描边 + 深色文字 + 浅灰悬停；`dangerButton`：无描边 + 红字 + 浅红悬停，均 28px 高 / 12px 字号）。解绑二次确认态文字变「确认解绑…」并常亮浅红底
- **「存为预设」保存的是刚改的内容**：原先快照只取当前已保存配置，改完表单直接点「存为预设」会存成上一个预设的内容。现在客户端把草稿一并提交、服务端校验并合并
- **新增「更新到预设」**：把当前编辑内容覆盖写回一个已有自建预设（内置预设不可改），保存后表单回退到该预设
- **「存为预设」增加「保存后立即应用」**：勾选则保存后立刻切换过去，不勾选则表单回退——两种意图各有明确出口，不再互相矛盾
- **重复预设硬门禁**：要保存的内容与已有预设（含内置）投影相同时拒绝创建，避免预设库堆出多条一模一样的人设

**暂缓**

- 0.8.1 的「按目录绑人设」设置页分组**未随本版发布**（逻辑层保留，作为工作区层的 cwd 回退底座）：它的交互按目录字符串思考，与工作区卡牌完全不同，留下它只会让用户先学一套即将被替换的操作方式

**校验**

- 全链 422 → **509 项**：新增 `verify-scope`（22 项，工作区覆盖纯函数）、`verify-session-scope`（23 项，会话覆盖与回收状态机含真实文件系统）、`verify-bindings`（47 项）、`verify-e2e-prompt` 90 → 100（S1–S10 三级作用域真挂载）、`verify-client` 28 → 52、`verify-config` 134 → 157
- **判断力对照的五条教训**（每一组漏网都记进了对应提交）:
  1. **桩的输入形状决定断言能不能看见问题** —— 预设桩不带 `updatedAt`/`builtin` 时，「整份照发」与「白名单筛选」产出的请求体一模一样
  2. **子串判据在近义词之间没有判别力** —— S5 用 `includes('幽默')` 判断会话层生效，而工作区层 roast 的文案含「犀利幽默」，会话层完全不生效也命中
  3. **容器存在 ≠ 内容存在** —— 断言 `.soul-persona-dims` 容器 ≥ 1 时，把维度列表换成空数组仍然通过，界面却是「一块空白」
  4. **测试台的通过只证明「在垫片的执行模型下是对的」** —— React error #310（hook 顺序）在垫片里结构性不可见：垫片从不模拟「先 null 后有值」的两段式挂载
  5. **渲染树断言看不出 CSS 层面的冲突** —— 同一 class 下两条规则的优先级与上下文限定，只能靠源码契约
- 接线断言（0.9.0-b/c）：纯函数层测好了不等于接上了。装配不查索引、sessionId 取空、事件重建被删、工作区层被短路、回收用 `agents.list` 判定、默认就删 —— 六组变异初跑**全部漏网**，补接线断言后全部拦住

### v0.8.0（2026-10-15）

**新增**

- **变更记录（配置改动审计）**：每次配置改动都追加一条记录——时间、**来源**、字段级 `原值 → 新值`。记录写在 `$DSH_HOME/soul-config.history.jsonl`（append-only JSONL，一行一条，人能直接读）
  - **埋点选在唯一漏斗**：`index.mjs` 的 `commitConfig(mutate)` 是全部配置写路径的收敛点，实测 16 个调用点，给它加第二个参数 `source` 即可覆盖全部写入，不必逐个路由埋点。`source` **刻意不给默认值**——有默认值的话，忘了标注的调用点会静默落进某个桶里，看起来「有记录」而实际归属错误；不给默认值则漏标会让断言当场变红。16 处归属：web 的 save / reset / savePreset / deletePreset，persona 的 use，command 的 nickname / enable / disable / savePreset / deletePreset / set / confirm / reset，tool 的 setPersona，service 的 update / reset
  - **只存变化字段，不存快照**：实测 `soul-config.json` 4886 字节，快照式记账每条 4.8 KB；只记 `before`/`after` 差异后通常几十字节
  - 代价是回滚必须**反向还原**，因此每条带 `configHash` 链式指纹。指纹只覆盖 `DEFAULT_CONFIG` 的键——把 `personas` 算进去的话，「存一个预设」会让「撤销一次 style」因哈希对不上被拒
  - **预设库单独记事件**：`index.mjs` 的 `diffKeys` 里有 `if (key === 'personas') continue`（那是刻意的——预设库不是活动配置、不该触发提示词刷新），于是预设的增删改**不会**出现在 `changed` 里。审计若复用它就会**静默漏记**，而这三类恰恰最容易丢内容（覆盖同名预设、删除预设）。现显式比对前后差异，记 `added` / `updated` / `removed`
  - **追加在配置落盘之后**，且以 `saveConfig` 的**返回值**为差分基准（`saveConfig` 会剔除 `tone` / `presets` / `examples`，拿 `mutate` 的产物去比会把废弃字段误报成变更）
  - **审计失败不影响配置写入**：追加失败只记 `lastHistoryFailure` 并继续返回成功，原因经 `GET /api/soul/history` 的 `warning` 回传。审计是次级设施，不该让用户连设置都存不了
  - 「什么都没变」在构造条目**之前**用字段差分判掉，不靠 `buildHistoryEntry` 返回 null 表达——后者会把「真的没变」与「条目 shape 不对（如漏标 `source`）」混成同一个返回值，表现就是「配置改了、记录里没有、也没有任何告警」
  - 上限 200 条 / 512 KB，超限压实；读取窗口 4 MiB / 1000 行；单行 64 KiB
- **插件详情页「变更记录」区块**（宿主 `plugins.detail.section` 槽位）：时间线（相对时间 · 来源徽标 · 字段名列表），展开任一行为逐字段 `原值 → 新值`；每条可**撤销**，删过预设的记录额外给「恢复此预设」；顶部一行状态（最近 N 条 · 最多保留 M 条）+ 右侧「清空记录」
  - **为什么放在详情页而不是设置页**：变更记录是低频的回顾性信息，长期占着设置页主区不值得；详情页地方大，可以按宿主 `detailSection` 的排版充分展示。设置页只留指引（且指引本身也不占独立一行，见下）
  - 挂载时才拉取（比设置页的「展开才拉」更懒）；`subject` 只认自己的 `pkg.name === 'dsh-soul'` 且 `kind === 'bundle'`，其他插件的详情页渲染 `null`（槽位契约原话："renders null for a subject it has nothing for"）
  - **保留条数可自定义**：50 / 100 / 200 / 500 四档下拉（默认 200）。下限 50 是因为再小则「上一轮就没了」；上限 500 是因为条目只存变化字段、远在 512 KB 之内。这个字段**也进审计**——否则用户改了容量在记录里查不到是谁改的。*（0.8.1 起这个下拉从设置页迁到插件详情页的变更记录区块内，见 v0.8.1 段）*
  - 越界值**夹取而非拒绝**：容量参数不是用户内容，「要 30 给 50」是可解释的放宽，报错只会让用户面对死胡同。但**类型检查必须在转换之前**——先 `Number(value)` 会把 `null` / `''` / `false` / `[]` 全变成 `0` 再被夹成下限 50，配置里一处脏数据就会**安静地把撤销窗口缩到最小档**，而「变小」恰好表现为「老记录不见了」，正是最不该静默的错
  - 设置页**不再有**「变更记录」分组（0.8.0-d 曾把它做成第 5 个配置分组，0.8.1 双入口时撤销）；原先挂在折叠标题旁的问号提示也一并取消——折叠态挂问号等于把说明放在「还没展开就能看到」的位置，而它解释的恰恰是展开后的东西。现说明一律写进「人设预设」展开区的正文块（能直接读的文字优先于 hover），与预设收录范围的说明合并展示
  - **撤销的语义是「撤销这一次改动以及它之后的全部改动」**（实现阶段推翻了草案）：草案写的是「回到那条记录刚做完的样子」，有两个硬伤——点最新一条会变成空操作（而最新那条恰恰最想撤）；点中间一条的结果与行内容相反（记录 ①改 `style`、②改 `emoji`，点 ① 那一行会把 `emoji` 退回去而 `style` 留着）。为什么必须连带撤销它之后的：条目只记变化字段，后一条的 `before` 是它自己那次改动的前提，跳过中间某条单独还原更早的字段，会算出一份**从未存在过**的混合状态
  - 每一步都先验 `configHash`：当前配置的指纹必须等于该条目的指纹，对不上返回 `diverged` 并回 **409**，而不是算出一份从未存在过的配置。值一律过 `sanitizeConfig` 白名单后再合并——记录文件是**不可信输入**（用户可手改、可被别的工具写坏），校验不过的字段进 `skipped` 如实回报，不静默丢弃
  - 「恢复此预设」逐个说明为什么没恢复（`invalid-name` / `builtin` / `exists`），**绝不静默覆盖同名条目**（删掉「架构师」之后你可能又新建了一个同名不同内容的）
  - 撤销与清空都是破坏性操作，走**内联二次确认**（首次点击只 arm、按钮变「撤销？」/「确认清空？」，5 秒超时复位），不用原生 `confirm`。危险色只给「清空记录」（不可逆），「撤销这一次」是可逆的、用次要色
  - 记录是**回顾性**信息：只在展开分组时才拉取，不挂全局轮询；失败 / 空态 / 「可能不完整」（`warning`）都留在**这一组内**提示，不占用页面顶部红条——拉不到记录不该把整个设置页标成出错
  - 空值与取值都显式渲染：空串显示「（空）」而不是留白；布尔显示「已开启 / 未开启」；枚举值查词典、**枚举外的取值原样显示**（先校验再转换，否则非法值会被渲染成裸键名 `trail.speed.turbo`）
- **变更记录四条 HTTP 路由**：`GET /api/soul/history`（列表，`?limit=` 只截本次返回、不动 `max`）、`POST /api/soul/history/rollback`（撤销）、`POST /api/soul/history/restore-persona`（恢复预设）、`POST /api/soul/history/clear`（清空）。四条**一律先校验 `req.method`**（教训来自 0.7.2 的 `config/reset` 缺校验：一个 GET 就能重置用户配置）
  - 撤销在**配置写队列内**读记录：放到队列外会与并发写入形成窗口，规划建立在已被别人改过的配置上，指纹校验随后报出一个看起来像「数据损坏」的 `diverged`，排查方向完全跑偏
  - 清空同样借队列串行，否则可能与并发追加撞车（刚清完又冒出一条）
  - 撤销与恢复预设自己也走 `commitConfig`，因此**自己也会留一条记录**——时间线成链，撤销可被再撤销
  - 「记录文件读不出来」回 500 并中止，不按空记录继续（否则用户会看到「还没有任何变更记录」而以为记录被清空了）

**修复**

- **补上一类静默漏记**：预设库的增删改此前既不触发提示词刷新、也不进 `changed`（`diffKeys` 刻意跳过 `personas`），审计若复用同一套判据就会漏记。现已显式记录三类预设事件
  - 「原样再存一遍」**不留假记录**：内容指纹只比 `PERSONA_FIELDS`、**刻意不比 `updatedAt`**（每次保存都会变，算进来会让「原样再存一遍」留下一条「覆盖了预设 X」的记录——**假记录比漏记更糟**）
  - `personas.updated` / `personas.removed` 都额外带**覆盖前 / 删除前**的条目内容：这两类都会丢内容，只记名字的话「恢复此预设」无从恢复
- **相对时间不显示负数**：时间差为负（本机时钟回拨、或服务端时间略快）时归入「刚刚」，而不是显示「-3 分钟前」——那会让人以为记录坏了
- **`NON_PROMPT_FIELDS` 从手写清单改为推导**（打磨轮发现）：它原先只列了 `trail*` 四项，`requireToolConfirmation` 与新增的 `historyMaxEntries` 都不在其中 ⇒ 改一次「保留条数」会重新注册 system prompt section、并向所有活动会话注入一条「配置已更新」，用户视角是「我只调了个容量，Agent 却被通知了一遍配置变了」。现改为 `DEFAULT_CONFIG` 减去 `PROMPT_INPUT_FIELDS` 推导；推导的安全前提（`compilePrompt` 只读已登记字段）另配源文本契约钉住
- **`clampHistoryMaxEntries` 的类型检查前置**（打磨轮发现）：原 `Number(value)` 会把 `null` / `''` / `false` / `[]` 全转成 `0` 再夹成下限 50，配置里一处脏数据就会**安静地把撤销窗口缩到最小档**——而「变小」恰好表现为「老记录不见了」，正是最不该静默的错
- **变更记录指引不再挂在折叠标题旁**：折叠态挂问号等于把说明放在「还没展开就能看到」的位置，而它解释的恰恰是展开后的东西。现说明一律写进「人设预设」展开区的正文块（能直接读的文字优先于 hover），与预设收录范围的说明合并展示；承载它的 `.soul-accordion-head` 层一并删除

**变更**

- `README` / `README_EN`：功能列表新增「变更记录与回滚」一条；路线图状态同步
- `RELEASE_NOTES.md` 功能节里「保存 / 重置按钮带 toast」的描述订正为**内联提示**（成功绿字、失败红字）——0.7.2 就已改掉，文档一直滞后
- `PUBLISHING.md` 发布包清单 32 → **36 个文件**（补 `lib/history.mjs`、`lib/bindings.mjs`、`scripts/verify-history.mjs`、`scripts/verify-bindings.mjs`），`scripts/verify-*.mjs` 与 `lib/*.mjs` 注释同步
- `DEBUGGING.md` 新增变更记录的排查要点：兄弟路径 `soul-config.history.jsonl`（与 `soul-config.json` 同目录）、三个读取上限、出现 grep 不到的半行意味着进程死在追加中途、`diverged` 意味着有人手工改过配置、两种清空方式、以及「设置页找不到变更记录不是坏了」（主入口在插件详情页）

**校验**

- `verify-history` **新增，43 项**（纯函数层：指纹键序不敏感（含嵌套）、差分三向、条目构造与 17 种坏形状、JSONL 解析与三个上限、文件读写与压实、回滚链七种情形、模块边界「不依赖 cordis / 无 console / 内容不进提示词」、条数上限可由调用方指定且非法值回退常量）
  - 两个读取窗口边界用例用**等长行**精确构造（8192 整除 4 MiB ⇒ 起点落在行首；9000 不整除 ⇒ 落在行中间），断言精确到 **id 序列**——只断言条数的话「丢首行」与「少读一行」会互相掩盖。行长还必须让窗口容量**小于** `MAX_READ_LINES`，否则条数上限先切掉老条目，两个边界算出的结果完全相同、**判别力归零**（初版就踩了这个坑）
- `verify-config` 115 → **132 项**：16 处来源归属逐点 + 留痕时机与失败隔离 + 四条路由（方法校验 / 撤销语义 / 恢复预设的护栏）+ 字段标签覆盖率（新增配置字段时不得在时间线里露出裸键名）+ 保留条数的四条契约（默认值与 `lib/history.mjs` 的 `MAX_ENTRIES` 一致、`clampHistoryMaxEntries` 逐值、`sanitizeConfig` 夹取而非拒绝、`migrateConfig` 一致策略）+ 下拉档位与后端区间对齐 + **`NON_PROMPT_FIELDS` 必须推导且编译源码读取的字段全部已登记**
- `verify-client` 23 → **28 项**：新增 C24–C28，按**用户看到的字**断言（不展开不拉取、`原值 → 新值` 与空值占位、两处二次确认、20 条折叠、`warning` 不得染成错误块、说明块并入展开区且两行顺序固定）
- `verify-e2e-prompt` 38 → **77 项**：真实挂载 + 真实临时 `DSH_HOME`，把请求打进去看返回码（405 / 400 / 409），含**手工伪造**记录文件验证「读侧按不可信输入二次校验」；E10c 对 5 个非提示词字段（`historyMaxEntries` / `requireToolConfirmation` / 三个 `trail*`）逐个走**真实 HTTP 写路径**，断言 section 与注入都不增加
- 全链 241 → **402 项**（其中 392 项为九个脚本自报数之和，另有 `verify-compat` 声明的 10 项按「跳过多少」对账）
- 判断力探针分五批共 **83 组变异**（`0.8.0-b` 11 组 / `b-c` 12 组 / `d` 18 组 / 双入口 20 组 / 打磨 22 组），最终全部被拦。**各轮初跑共漏网 5 条，每一条都暴露一种不同的失效：**
  - `b` ⑪ **失败的是探针本身而不是实现**：初版变异在告警行**之前**插了一行 `lastHistoryFailure = null`，紧接着的原始赋值又把它覆盖回真实原因——根本没制造出「静默跳过」这个故障，却让人误以为「这条断言守不住」。**变异没被拦时，先证明变异真的制造了故障，再怀疑断言**
  - `c` M12 **断言覆盖缺口**：`restore-persona` 的 `skipped` 原先只钉了 `reason: 'exists'`，于是删掉 `invalid-name` 那条分支没人发现。那条分支**可达**：`normalizePersonaEvents` 只看「非空且不超长」，三条空格 `'   '` 满足它，而 `sanitizePersonaName` 会拒绝——恰恰是最该回报的一类（用户只看到「恢复了 2 个」，不知道有 1 个被丢掉了）
  - `d` ③ **样本覆盖死角**：负时间差会落到 `Math.floor(diff / 60000)` 上，界面显示「-3 分钟前」，但样本时间戳**全在过去**，负分支一次都没被执行过。补法：加一条 `at` 在未来的记录，断言它归入「刚刚」
  - `d` ⑦ **条件存在但从未为假**：枚举值先校验再查词典，而样本里的取值**全合法**，那个校验条件永远为真。补法：样本里加一个枚举外的取值，断言它原样显示——凡是「先校验再转换」的分支，样本里都要有一条**校验不通过**的
  - `d` ⑯ **期望值是实现的同义反复**：路由桩返回 `max: 200`、断言也写 `'200'`，而那个 `200` 正好等于实现里的 `MAX_ENTRIES`，于是「写死常量」这条断言零判别力。**变体强度不只指变体写法像不像真的，也包括期望值不能是实现的同义反复**
  - 打磨批 ⓰ **「仍通过」其实是探针挂错了脚本**：`label.htmlFor` 的改名是源文本契约（归 `verify-config` 守），却被挂在渲染层脚本上，于是断言根本没机会看见它。**没被拦时除了怀疑断言，还要怀疑「这条变异该由谁来拦」**——单独复现一次即可分清（复现后 `verify-config` 当即变红）。同批还有 3 条只是锚点串没对上真实源码：锚点自检脚本（`_p0822/anchors.mjs`）把「跑一轮几分钟」的代价降到秒级，改锚点不必重跑整批

### v0.8.1（未发布 · 特性已撤下，逻辑层并入 0.9.0）

> ⚠️ **这一段描述的功能没有随 0.8.0 发布。** 设置页的「工作区绑定」分组在 0.8.0 发版前
> 被撤下：按目录绑人设要被 **0.9.0 的三级隔离**（Global → Workspace → Session）整体接管，
> 而那个交互是按「目录字符串」思考的，与工作区平铺卡片完全不同，留下它只会让用户先学一套
> 即将被替换的操作方式。
>
> **代码没有删除**：`lib/bindings.mjs` 的路径规范化 / realpath / 前缀匹配、宿主侧的 cwd 解析、
> 三条绑定路由全部保留 —— 0.9.0 直接把它们作为「Workspace 层解析」的底座。
> 由于特性从未发布，没有任何用户持有 `soul-bindings.json`，解析恒为 `null`、
> 行为与「没有绑定功能」完全一致。下面的描述保留作 0.9.0 的设计输入。

**新增**

- **人设工作区绑定**：让**目录**决定 Agent 用什么人设——在绑定的目录（含子目录）里开的会话自动用那个人设，其它目录回落全局配置。绑定记住的是目录而不是会话，因此新开的会话自动命中，不需要每次手动切
  - `lib/bindings.mjs`（0.8.1-a）：路径规范化（盘符大小写 / 尾分隔符 / `..` 收敛）、最长前缀匹配、绑定表读写与校验，纯函数层不依赖 cordis、也不触碰提示词装配（目录路径只在本地用于选人设，绝不进 system prompt）
  - 宿主侧解析（0.8.1-b）：`registerSystemPrompt` 按会话 cwd 解析，**逐 agent 编译**，不共用一份全局文本；Junction / symlink 入口按**用户写的那个键**命中（展示键优先于身份键），造不出链接的环境如实跳过并申报
  - 绑定路由（0.8.1-c）：`GET/POST /api/soul/bindings` 与 `POST /api/soul/bindings/delete`，一律先校验 `req.method`；非绝对路径、指向不存在的人设都拒绝并给出可直接展示的理由；写入后重注册 section（绑定不改 `soul-config.json`，`promptChanged` 门控看不见它）
- **设置页「工作区绑定」分组**（0.8.1-d）：夹在「人设预设」与「Agent 工具」之间，**展开才拉取**（挂载即等于用户主动打开了它）
  - ① 当前会话目录卡：先回答「我这个项目现在是谁」——目录、生效人设、来源（直接绑定 / 上级继承 / 全局配置）。优先挑**有 cwd 的**会话当「当前」，没有目录的会话任何绑定都不会命中
  - ② 新建 / 改绑入口：点选与手输填的是**同一个字段**（「选择目录…」只是把路径填进来，两者不会给出不同结果）
  - ③ 绑定列表：父目录排在子目录前，`└` 标出子树关系；命中当前生效链的行左侧带主色竖条；失效引用（人设已删）原样列出不自动删除——用户可能只是临时改名
  - ④ 未绑定回落行：把「未绑定的目录用全局配置」这条隐式规则显式写成一条可改的规则
  - **点选走动态 `ctx.inject(['uiWorkspace'], …)`**，不进静态 `inject` 数组：目录选择器只是便利，缺它时整插件不该跟着不激活。服务缺席时**不渲染点选按钮**（否则点下去是对 null 取属性），`pickDirectory()` 抛错后也不再给按钮——宿主能力在启动时判定一次、之后不会变，留着它只会让用户反复点一个确定会失败的东西
  - 解绑走**内联二次确认**（首次点击只 arm、5 秒复位），与删除预设、撤销变更同一套形态，不用原生 `confirm`

**变更**

- **「保留条数」从设置页迁到变更记录区块内**：它描述的是「这个区块自己保留多少条」，就该放在这个区块旁边——用户在详情页看到「最近 37 条 · 最多保留 200 条」，想改这个 200 时就地能改，不必先去设置页的「人设预设」组里找（那个位置本来也解释不清：它既不是预设，也不是设置页任何分组的容量）。
  - **改完即时落盘**，不再经过设置页那个「保存设置」按钮——用户在详情页改完就走人了，要求他再去设置页点一次保存等于挖坑。因此 `historyMaxEntries` 退出设置页表单：`FIELD_KEYS` 拆成 `FORM_FIELD_KEYS`（表单持有）+ `EXTERNALLY_MANAGED_FIELDS`（别处就地管理），**dirty 只看表单段**。全集表仍与宿主 `DEFAULT_CONFIG` 逐字段对账，防漂移一条不少。
  - 只 POST 这一个字段（服务端 POST 体本来就是 patch 语义），不回传整份配置——否则会把别的标签页刚改的字段覆盖回旧值。
  - 服务端会**夹取**（`clampHistoryMaxEntries`）：绿字回读的是它实际接受的值，而不是客户端发出去的那个。改完顺手重拉一次列表——窗口变小（200 → 50）时界面上不该还挂着按旧上限读来的条目。

**修复**

- **`pickDirectory()` 的降级判据是「调用失败」而不是「预读后端种类」**：宿主 `UiWorkspaceService.pickDirectory()` 把底层错误（含 `capability` 字段）包装成了普通 `Error`，客户端读不到种类
- **`uiWorkspace` 缺席时点选按钮仍会渲染**（判断力对照发现）：按钮渲染判断原先只看 `pickerFailed`，于是没有该服务的连接方式下，按钮画得出来、点下去在 `handlePick` 里对 `null` 取属性，用户看到一个看不懂的 `TypeError`。现按钮渲染与 `handlePick` **各自判空**——服务可能在按钮画出来之后被撤走
- **CSS 引用了三个宿主不存在的 token**（`--dsw-font-mono` / `--dsw-alias-label-warning` / `--dsw-alias-state-warning-primary`）：`var()` 会静默回退，路径与警告字样会变成继承色/默认字体。路径改用系统等宽字体栈；「看到的不是全部」不是失败，改用次要色与红字错误区分

**校验**

- `verify-config` 134 → **137 项**：新增三条源文本契约（`uiWorkspace` 只走动态 inject 且 `handlePick` 自己判空 / `SoulBindings` 引用的每个 `bindings.*` 键在 zh·en 里都存在且占位符一致 / 组件用到的每个 `soul-bindings-*` class 都有样式规则）。`FIELD_KEYS` 那条改为按**组合语义**解析：仍要求与宿主 `DEFAULT_CONFIG` 逐字段相等，另加「表单段与别处管理段互斥」与「dirty 只看 `FORM_FIELD_KEYS`」两条
- `verify-client` 28 → **30 项**：新增 C34–C35（C34 守「保留条数只在详情页、改一次只发这一个字段、设置页任何分组里都不得再有它」；C35 守「工作区绑定分组不得出现在设置页」）。原 C29–C33（工作区绑定交互）随该分组一并撤下，理由见下方「暂缓」
- `verify-e2e-prompt` 保持 **90 项**，但 W11 的前置条件改为 `skipNote`：造不出 junction 的环境如实申报「W11–W13 未执行」，而不是塞一条永远红的失败项把整链拖红
- 全链 417 → **422 项**
- 判断力探针本轮共 **10 组变异全部被拦**：工作区绑定 6 组（删按钮判空 / 删 `handlePick` 判空 / `uiWorkspace` 挪进静态 inject / `data-current` 写死 false / 删 `.soul-bindings` 外层样式 / `handleBind` 直接返回），保留条数迁位 4 组（删掉详情页的 retention 块 / 请求体回传整份配置 / 不再调 `saveConfig` / 把下拉塞回设置页；另含「dirty 改用全集」一组，由 `verify-config` 拦下）。其中「删 `handlePick` 判空」初跑**漏网**——只为「服务缺席」做了渲染层断言，没有为「按钮已在屏幕上、服务被撤走」这条时间窗口做断言，补了源文本契约才拦住
- 测试台两处修正：`settle()` 返回的必须是**稳定后那一帧**（原先返回的是「effect 刚改完状态、还没重画」的旧树，断言读到的永远是上一屏）；绑定接口桩必须带 `ok: true`（服务端每条路由都是 `send(res, 200, { ok: true, ... })`，桩漏了会被客户端 `postJSON` 判成失败，整条成功链路一次都没被走过）

### v0.7.2（2026-10-10）

**新增**

- **插件列表里的展示名可自定义**：新增 `locale/en.json` 与 `locale/zh.json`，把展示名从包名 `dsh-soul` 换成 **Soul**（英文）/ **Soul 人设**（中文）
  - 机制：宿主的 `readPluginMeta` 先读 `<包>/locale/<语言>.json` 的 `meta.title` / `meta.description`，读不到才回退到 `package.json` 的 `name` / `description`（见 `dsh-app-boot` 的 `readPluginMeta` 与 `dictionariesOf`）；`dictionariesOf` 会扫描 `locale/` 下**所有** `.json`，文件名即语言 id，所以加语言只需加文件
  - 三处漏任一处都会**静默回退成包名**（不报错、只是显示成 `dsh-soul`），故各配了断言：① `files` 白名单加 `locale`（否则不进发布包）；② `exports` 声明 `"./locale/*.json"`（本包有 `exports` 字段，未声明的子路径会被挡住）；③ JSON 必须是 `{ meta: { title } }` 结构（`dictionariesOf` 读的是 `meta?.title`）
  - 断言还要求**英文展示名不得等于包名** —— 否则「生效」与「回退」无法区分，等于这条契约没生效
  - 行为层直接调宿主导出的 `readPluginMeta` 校验解析结果（title 与 `locale/*.json` 一致、且无 `error` 字段）；判断力用 **7 组变异**验证（删 `locale` 目录 / 去 `exports` 子路径 / 拆 `meta` 外层 / title 空串 / 改回包名 / 删 `zh.json` / title 非字符串），7/7 被拦
  - 顺带修掉一处：手动同步 profile 副本时若漏了 `assets/`，图标解析会失败（`readPluginMeta` 会保留文本但附带 `error`）—— 发布包 21 → **23 个文件**（新增 `locale/en.json`、`locale/zh.json`）

**修复**

- **`set_persona` 每次成功调用都会在结果渲染阶段抛错**（本版审计发现，0.7.1 起存在）：工具定义只给了 `output.schema`、**没给 `output.render`**。`defineTool` 会**无条件**把 `options.output.render` 包成 `render(args, value) { return userRender(args, value) }`，而 `userRender` 是 `undefined` ⇒ **注册照样通过**（底层 `register` 校验的是包装后的函数），但宿主 `createSuccessResult` 在**每次工具成功执行后都会无条件调用**它（`dsh-tools` 的 `createSuccessResult`，`lib/index.js:3541-3548`）⇒ 抛 `TypeError: userRender is not a function`，被包成 `projectionError("render")`。用户视角是「Agent 说改了人设却报错」。自查 DSH 自带插件：**19 个都提供 `render`，只有 2 个没有**（且那 2 个未注册工具）。现补上 `render`，把 `message`（已是完整一句话，含 pending 提议与失败原因）作为给模型读的文本，避免再套一层 `JSON.stringify`
  - 根因是**校验缺口**：原断言只验到「`defineTool` 不抛错 = 注册成功」，**没走结果渲染那一步** —— 这正是「断言只到注册、没到能用」。现该断言升级为：抽出真实 `defineTool({...})` 定义对象整体求值 → 用真实 `defineTool` 注册 → **再逐种返回值走一遍 `output.render`**，要求返回 `[{ type: 'text', text }]` 且文本非空（4 种：成功 / pending 提议 / 失败 / 无变化）。判断力：删掉 `render` 立刻被拦，报错直指根因
- **设置页轮询在页面隐藏时仍在跑**：`visibilitychange` 此前只处理了「变可见」这一半（`if (visible) refresh()`），而 `setInterval(refresh, 2000)` 无条件执行 ⇒ 后台标签页每 2s 仍发两个请求（config + personas），实测 250ms 内触发 4 次。修法是把守卫放进 `refresh` 本身（`interval` 与 `focus` 都走它，一处覆盖两条路径、无需重建定时器）。断言钉住「守卫必须在发请求之前」并含防回归（不得把轮询整个删掉当修好）；判断力 3 组变异（去守卫 / 守卫后置 / 删轮询），3/3 被拦

**变更**

- **设置页样式统一到宿主设置语言**（方案 A：去外层盒子 + 分组卡片化）：此前 `.soul-section` 自带 `margin/padding/border/background`，等于在宿主设置内容区（已有 `padding:0 24px 24px`）里**又套了一层盒子** —— 这是观感与「模型」「插件」等栏目不一致最直接的原因。现按宿主各栏目的实际写法对齐：
  - **容器**：去掉外盒与背景，改 `display:flex;flex-direction:column;gap:12px;max-width:760px`，与宿主 `.zGbnIq_section` / `.pbvGtq_section` / `.qSYn7G_section` 同构
  - **分组卡片**：`.5px` 描边 + `settings-card-stroke` / `settings-card-fill` + `radius-xl`(20px)，对齐宿主 `.zGbnIq_rowCard` / `.qSYn7G_card`（此前是 `1px` + `border-l2` + `6~8px` 圆角 + `bg-layer-1`）
  - **标题**：`16px/500/24px`（此前字重 600，宿主用 500）；**字段标签**：`12px/500/18px`（此前 13px）
  - **徽标**：`.5px` 描边 + `radius-xs` + `11px/16px`，对齐宿主 `.zGbnIq_rowTag`（此前 10px、无描边）
  - **提示条**：硬编码的 `#f6ffed` / `#52c41a` / `#fff1f0` / `#f5222d` 全部换成 `state-success-primary` / `state-error-primary` + `bg-module-platform`——**原先在深色主题下完全不可用**
  - **提示气泡**：`#ffffff` / `rgba(0,0,0,.85)` 硬编码同样改走 `bg-module-platform` / `label-primary`（深色主题下原本是白底黑字）
- **修掉一类静默失效：CSS 引用了宿主不存在的 token**。`--dsw-alias-label-error` **在宿主主题里根本不存在**（宿主表达错误色统一用 `--dsw-alias-state-error-primary`），而我们在 3 处用了它：`var()` 对未定义变量会**静默回退成继承值**——真实 Chrome 实测渲染为 `rgb(0,0,0)`（黑色），不报错、不警告。后果是**错误提示、危险按钮、快捷开关失败态全部不红**，而 200+ 项断言全绿。现已全部纠正，并新增断言要求「CSS 引用的每个 `--dsw-*` token 必须在真实主题包里存在」（本机解析不到主题包时 `skipNote`）。判断力：把 token 改回 `label-error` 立刻被拦，报错直指不存在的名字
- **人设预设列表改为卡片式，操作按钮对齐宿主列表按钮**：
  - 每个预设从「共用容器 + 虚线分隔」改为**独立卡片**（`.5px` 描边 + `settings-card-fill` + `radius-lg`），卡片间 `gap:8px`（对齐宿主 `.zGbnIq_rows` 的 `gap:8px`）—— 这同时给出「每个人设之间有一点间隔」的观感
  - **操作按钮**从「下划线文字链接」改为宿主列表按钮规格：`.soul-persona-action` 对齐 `.zGbnIq_linkButton`（`height:28px` / `radius-sm` / `padding:0 10px` / `12px-18px` / `label-tertiary` / 透明底无边框 / hover 用 `interactive-bg-hover`）；「删除」对齐 `.zGbnIq_dangerButton`（同尺寸，`state-error-primary`，hover 用 `interactive-bg-hover-danger`）。操作区间距也改为宿主的 `gap:4px`
  - **去掉内置行的灰色底**：宿主**不给行容器加 hover 底色**（`interactive-bg-*` 只用于按钮等可点元素），灰底在白色卡片群里会被误读成 hover 态。来源区分交给「内置」徽标 —— 宿主也是用 `rowTag` 标「默认」而非改底色
  - 「自我介绍」等多行输入框最小高度 `100px → 120px`（小档 `60px → 72px`）
  - 顺带删掉已无使用者的 `.soul-prompt-link` 两条规则（改按钮类名后成为孤儿样式）
  - 新增断言「人设行操作按钮规格对齐宿主列表按钮」（尺寸 / 圆角 / 内边距 / 字号 / 行高 / 默认色 / hover 两态 / 列表间距 / 卡片化 / 不得加行底色），判断力 5 组变异全部被拦（高度 36px / 圆角 6px / gap 归零 / 行改回共用容器 / 加回行底色）；另修掉一条**耦合实现细节**的断言：它把旧类名 `soul-prompt-link soul-persona-danger` 写死，改样式即失效，现改为只钉「带 `soul-persona-danger` 的按钮」
- **人设预设改为卡片堆叠轮播**（一次一张 + 滑动 + 叠放）：预设不再平铺成列表，而是**一次只展示一张卡片**，左右各留一张做层叠露边，切换时卡片带 `transform` 滑动与轻微入场动效形成纵深
  - 层叠几何：当前张居中（`offset 0`），`±1` 两张分别向左右偏移 34px、下移 6px、缩小 5.5%、透明度 0.55；偏移量刻意远大于卡片内边距，否则只露一条缝、看不出「一叠卡片」（断言要求 ≥20px，实测 0 与 8 都被拦）
  - 堆叠容器固定 `min-height:118px` 且左右各留 40px：三张卡片绝对定位在同一容器，若走文档流则切到末张时容器高度会突然塌陷（断言要求 ≥100px，实测 0 被拦）
  - **对「一次只见一张」的补偿**（列表本可一眼扫完，这是该改造的主要代价）：卡片内显示 `i / n` 位置指示、下方圆点可直达任意预设、左右翻页按钮在首/末张分别禁用；`aria-selected` 标注当前圆点
  - 非当前卡片 `aria-hidden` 且不参与 Tab 焦点（避免读屏念出重复内容）；索引在渲染时**夹取**（预设被删除后会越界，实测去掉夹取即被拦）
  - 位置指示只渲染在当前卡片上 —— 初版无条件渲染，导致左右露边的卡片也显示同一个 `i / n`，看起来像显示错误（**由行为断言 C16 抓出**）
  - 滑动与入场动效同样纳入 `prefers-reduced-motion`（该规则现覆盖光轨层 / 开关圆点 / 提示条 / **卡片**四处）
  - C16 从「断言渲染两行」改造成卡片堆叠的行为断言（卡片数、当前张唯一、★ 两方向、内置徽标、位置指示内容、翻页按钮禁用边界、**真的点一下翻页**并断言卡片内容与位置指示同步变化）；判断力 5 组变异全部被拦（去索引夹取 / 去「下一张」禁用 / 位置指示无条件渲染 / 卡片不绝对定位 / 翻页 onClick 置空）
  - 顺带给测试台加了 `findAllByClass`（**类名 token 精确匹配**）：此前用 `className.includes('soul-persona-card')` 会同时命中 `-card-head` / `-card-pos`，把 2 张卡片数成 6 个节点、报出误导性的失败信息

- **当前生效的人设一眼可辨**：此前只有名称前的 ★ 能表明哪张卡是当前配置，而按钮一律写「使用」，不够醒目。现在生效中那张的按钮文字变 **「使用中」**（英文 Active），样式改为**描边式**（透明底 + 品牌色字与框），与其它卡片的实心主色按钮形成对比 —— 三重标识叠加：★ + 「使用中」+ 描边样式
  - 描边用 `box-shadow: inset` 而非 `border`：基类已是 `border:0`，加 border 会改变盒模型尺寸，导致「使用中」与其它按钮不等高、切换时布局跳动（断言钉住「不得用 border」）
  - 按钮**仍可点击**（不 disabled）：重复应用是幂等操作（宿主回「配置无变化」），禁用反而让人以为界面卡住
  - 判断力 5 组变异全部被拦（文字不随状态变 / 去掉 active 类 / 样式改回实心主色 / 用 border 画描边 / 删掉中文文案键）
- **展开「人设预设」时自动定位到当前生效的那张**：此前轮播固定从第 1 张开始，而内置项排在前面、生效项（尤其自建）往往在后面 —— 点开分组要翻好几下才看得到自己正在用的是哪个。现在每次展开都会直接停在生效项上
  - 只在「展开」这一刻定位，展开期间**不**持续定位：否则 2s 轮询刷新预设列表会把用户手动翻到的位置拽回去（用 ref 记住「本次展开已定位过」）
  - 折叠时重置标记 ⇒ 下次展开重新定位（这正是需求：「每次点击开」都要展示当前使用的）
  - 无生效人设（或签名对不上任何一项）时退回第 1 张，总要给个确定落点
  - **预设列表未就绪时不下手**：personaNames 为 null 时定位会对 null 调 indexOf 抛 TypeError、直接打断设置页渲染。真实触发场景是「先应用过预设 → 刷新页面」，此时配置先到、列表还在路上
  - 新增 C18 行为断言（7 个子场景：生效项在末张/在首张/无生效项/手动翻页不被轮询拽回/折叠再展开/列表加载中/列表加载中且已有生效人设）；判断力 **4/4** 组变异全部被拦（去掉自动定位 / 去掉折叠重置 / 去掉只定位一次守卫 / 去掉空值守卫）
- **删除预设改用内联二次确认**（去掉原生 `window.confirm`）
  - 起因：用户实测「创建人设后删除，整个设置页的下拉框与输入框都无法操作」，**最小化再恢复就正常**。原生模态框在 webview 里可能把文档焦点留在异常状态，而 `focus`/`visibilitychange` 正好能重置它。宿主自己的设置页也不用原生 confirm
  - 交互：第一次点「删除」→ 按钮变**实心危险色的「确认删除？」**（普通态是描边，颜色与文案双重区分）；再点一次才真删
  - **5 秒超时复位**：没有这道兜底，「确认删除？」会一直挂着，用户过一会儿随手一点就真删了
  - 待确认态**自动放宽按钮宽度**：普通态按「删除」两字定宽 43px，而「确认删除？」有五个字，沿用原宽会把文字挤到溢出（Chrome 实测 `scrollWidth` 80 > 43 确认溢出；改为 `flex:0 0 auto` 后实测 82px、无溢出）
- **「存为预设」入口移到「保存设置」旁**（用户反馈原位置「比较迷茫」）
  - 原问题：它被塞在预设列表最下面，而用户此时的心理模型是「我在看别人的预设」，说不清「保存当前」的「当前」指什么；而真正被保存的是「关于你/特质」里的字段（在**别的分组**里）；且「保存设置」与「保存当前为预设」两个保存并列、语义未区分，名字还要先想好才能点
  - 改法：做成「保存设置」旁的**同级动作**（`保存设置` ｜ `存为预设…` ｜ `重置默认`），**点开才问名字**，命名弹层里明确列出「将保存：…」与「不含：昵称/职业/介绍」—— 最后这行直接消灭了「不知道存了哪些值」的困惑
  - 弹层支持遮罩点击、取消按钮、`Esc`、`Enter` 提交；预设列表区域只保留「浏览 / 使用 / 删除」
- **卡背（详情面）展示全部维度与全文**：正面效果栏是截断的（首句 + 60 字 + 3 行 clamp），最长的人设（自驱型协作者 339 字）被砍掉约 85%。卡背列出**全部 6 个维度** + `customInstructions` **全文**
  - **卡背不是轮播的第 N+1 张**，而是当前卡的另一种「面」—— 否则 total 要变 2N、位置指示与圆点全要改。翻页翻的是「卡」，翻面翻的是「面」，索引逻辑一行未动
  - 翻面状态绑**人设名**而非索引：删除/刷新后同名的卡仍是同一张，绑索引会在列表变短时翻错面
  - 动效取「淡入淡出 + 轻微 `rotateY(±12deg)`」而非真 3D 翻转：卡片的 `transform` 已被**叠层偏移**占用，把 `rotateY(180deg)` 写进去会让两者抢同一个 `transform` ⇒ 叠层几何变脆。故翻面只作用于内层 face，外层 transform 原样不动
  - 背面**不放**「使用/删除」按钮（阅读态；且实测卡背内容已占 370/372px 无余量），只留「返回」
  - 修掉两个渲染缺陷（均为实测发现）：① 卡背徽标沿用了「压在插画上」的 `position:absolute`，在卡背 flex 行里脱离文档流**与名称重叠**（实测徽标 [44,77] 压住名称）⇒ 重置为 `static`；② 名称用 `flex:1` 会撑满整行、把徽标挤到同一位置 ⇒ 改 `flex:0 1 auto`
  - 修掉一个滚动缺陷：滚动原放在 face 上会让**「返回」按钮跟着滚出视野并被文字压住** ⇒ 移到全文块自身
  - 新增断言「卡背（详情面）展示全部维度与全文，且不动卡片 transform」，判断力 **7/7** 组变异被拦（全文改回截断 / 滚动放 face / 徽标不重置 static / 名称改 flex:1 / 卡片 transform 混入 rotateY / 维度列表写死 / 背面加使用按钮）
- **输入框展示当前人设（A + B 组合）**：用户反馈「输入框位置有点紧张」，故主位置不放在已被占满的底栏
  - **A（主位置）：输入框卡片之上的独立一行**（`conversation.input.dock`）。宿主源码里该槽位渲染在 `composerStack` 中 `inputBar` 之**前**，不参与底栏的水平排布 ⇒ 零挤压、抬眼即见。底栏当时已有「+ 附件 / 完全权限 / 个性化」+「模型 / 积分 / 发送」共 6 个控件，再塞必然继续挤
  - **B（互相印证）：底栏「个性化已启用」缀上当前人设名**（`· 苏格拉底式提问者`），与上方标签呼应；**仅在已启用且匹配到预设时显示**（关闭时挂着人设名会误导）
  - 标签**可点**：弹出全部预设（复刻设置页排序，内置在前），当前项带 ★，点选即应用；支持点空白关闭、`aria-haspopup` / `aria-expanded` / `aria-selected`
  - 名字可能很长（自建预设上限 30 字）⇒ 标签与底栏缀名**都单行省略**，底栏额外限宽 `max-width:9em`，避免把底栏撑开
  - 鲸鱼标记用 `currentColor` + `mask` 绘制（不引图片、避免额外请求）；初版用了 `#000` 被「CSS 不得硬编码颜色」断言拦下，已改
  - 新增断言（钉住注册在 dock 而非 left、未启用时不渲染、点选后必须写回 store、可关闭、两处都必须单行省略、文案键中英各一份）；判断力 **6/6** 组变异被拦
- **卡背改为真 3D 翻转**：此前的「淡入淡出 + 轻微 `rotateY(±12deg)` 暗示」效果一般，改为标准 3D 翻转
  - **三层职责分离**是能做真 3D 而不伤叠层几何的关键：`.soul-persona-card`（叠层位置 translateX/Y/scale）→ `.soul-persona-flipper`（rotateY 0↔180）→ `.soul-persona-face-*`（两个面）。若把 rotateY 写进卡片，就要与叠层偏移合成同一个 transform 字符串，偏移几何会变脆
  - `perspective:1000px` 挂在卡片上（必须挂在**翻转元素的父级**才生效）；`.soul-persona-flipper` 用 `transform-style:preserve-3d`；背面预先 `rotateY(180deg)`，两面均 `backface-visibility:hidden`
  - **卡片的 `overflow:hidden` 已移除**：CSS 规范规定 `overflow != visible` 会强制 `transform-style: flat`，3D 会被压平。裁切职责下沉到 `.soul-persona-face`（带 `overflow:hidden` + `border-radius:inherit`，效果等价）
  - 几何自检（真实 Chrome 固定角度渲染）：**90° 时两个面都不可见**（完全空白）——这正是真 3D 的判据（两面同时侧立于视线）；45°/135° 出现透视收缩。若是平面淡入淡出，90° 必然有一面可见
  - 未翻面时背面 `pointer-events:none`（它被 backface 隐藏但仍在树里）；`prefers-reduced-motion` 下去掉翻转过渡
  - 断言相应改写（钉住 flipper 的 preserve-3d、翻转 180°、卡片 perspective、背面预转 180°、两面 backface-visibility、卡片不得有 overflow）；判断力 **6/6** 组变异被拦
- **修掉卡背「返回」按钮高度异常**（新建预设指令较短时按钮被拉伸到 98px）
  - 根因是 **CSS 选择器权重与声明顺序**：`.soul-persona-back-btn{flex:none}` 与基类 `.soul-persona-action{flex:1 1 auto}` 都是单类选择器（权重相同）⇒ **后声明者胜**；本规则排在基类之前，于是 `flex:none` 被覆盖，按钮变成弹性元素。短文本时剩余空间把它拉伸到 98px（正常 35px），长文本时又被压缩到 21px
  - 修法：选择器加祖先前缀 `.soul-persona-face-back .soul-persona-back-btn` 提高权重，**与声明顺序解耦**（挪顺序易被后续编辑打乱，治标不治本）
- **修掉「应用预设后点保存，人设被打回旧值」**（用户实测：点「使用」显示正常，但「保存设置」亮起；一点保存，刚选的人设状态变回默认）
  - 根因：表单回填 effect 原是「`dirty || saving` 就**整体**不回填」。应用预设后 store 先变、本地表单还是旧值 ⇒ 那一次渲染 `dirty` 恒为 true ⇒ 回填被挡 ⇒ 表单停在旧值 ⇒ 「保存」把**旧表单值**整体 POST 上去，把刚应用的预设覆盖回旧配置
  - 修法：**按字段**判断 —— 记录「上次与 store 同步时的本地快照」（`lastSyncRef`）；某字段当前本地值仍等于快照 ⇒ 用户没动过 ⇒ 跟随 store 回填；不等于 ⇒ 用户正在编辑 ⇒ 保留。既修掉「保存误亮」，又逐字段保留了「轮询不覆盖正在编辑内容」的原有保护
  - `saving` 期间仍整体跳过（保存流程自身会带着响应回填，中途再插一次只会闪烁）
  - 新增 **C19** 行为断言（5 个子场景）：应用后保存按钮禁用 / store 写回 / 无 dirty 提示 / **手改字段后保存按钮恢复可用** / **编辑中字段不被外部写入覆盖**（`loadConfig` 返回不同的 style 来模拟「别处改了配置」—— 若返回相同值，effect 依赖不变根本不跑，测不出差异）
  - 判断力 **4/4** 组变异被拦（改回 dirty 整体跳过 / 无条件跟随 / 去掉快照记录 / 判断反转）；verify-client 18 → 19 项
- **保存成功提示对齐宿主模型设置页（内联绿字，不再走 toast）**（用户反馈「保存设置的提示和全局不统一」，并指出模型页保存后是在上方出现一行绿字「已保存 DeepSeek (deepseek-official)。」）
  - 查证宿主源码（`dsh-client-ui-settings-models`）：保存成功的提示**不是 toast**，而是设置页顶部的一行内联绿字 `.savedNotice` —— `color:var(--dsw-alias-state-success-primary)`、`margin:0`、12px/18px、`role:status` + `aria-live:polite`，位于标题/简介之后、分组列表之前；文案 `已保存 {provider}。`
  - 生命周期也对齐：**不会自动消失**，只在开始编辑/删除/新增时清除（宿主用 `setSavedTarget(void 0)`；我们用 `dirty` 变 true 时清除）
  - 保存/重置/应用预设/存为预设/删除预设的成功提示全部改为内联绿字；文案对齐宿主语气（句末带句号、无 emoji 装饰、带上下文对象名）
  - **错误提示仍走 ui.Toast**（打断性提示浮层更合适，失败原因要读得完 ⇒ 停留 5s）
  - 新增断言钉住：内联 `<p>` + role/aria-live、绿字规格、dirty 清除、成功文案不得再走 toast、失败仍走 Toast 且停留 5s、8 个 `notice.*` 文案键双语齐备
  - 期间踩坑：清除用的 effect 一度写在 `dirty` 声明之前 —— 依赖数组在渲染期求值 ⇒ TDZ（`Cannot access 'dirty' before initialization`），已移到定义之后
- **失败提示也对齐宿主（内联红字，彻底不用 toast）**：继成功绿字后，用户指出错误提示也应与全局一致。再次查证宿主（`dsh-client-ui-settings-models`）：**Toast 引用 = 0**，错误全部是内联红字 `.error`（`state-error-primary`、margin:0、12px/18px、`role:alert`），共 11 处使用，就地出现在问题发生处
  - 保存/重置/预设操作的 6 处失败 toast 全部改为内联红字 `.soul-error-notice`（规格照抄 `.zGbnIq_error`），与绿字同位互斥（失败压过成功 —— 用户要看最新一次操作的结果）
  - `ui.Toast` 与 `showToast` 随之整体移除（不再有任何 toast 路径）；`prefers-reduced-motion` 断言同步简化
  - 断言重写为对称契约：绿字/红字规格、role=status/alert、互斥逻辑、dirty 清除、无任何 toast 残留、8 个 `notice.*` + 3 个失败键双语齐备
  - 附带清理：一处 CSS 行与过时注释被意外拼接（此前编辑遗留），已恢复
- **「默认」成为实体预设（列表首位）+ 删除按钮移到卡背**（两个想法都来自用户对「★ 语义」与「删除位置」的反馈）
  - **默认人设实体化**：Agent 出生即有人设（`DEFAULT_CONFIG` 那套值），此前它不可见 —— 配置不匹配任何预设时 `activeName=null`、dock 标签显示「未匹配预设」，是一个无归属的漂移状态。现在把出厂状态包装成列表第一位的预设「默认」（声明全部 6 个人格维度，`language` 按既有约定豁免），三条不变量成立：**任意时刻都有活动人设**；**改任何特质 ⇒ 丢 ★**（对默认的匹配是事实上的全量比较 —— 正是用户期望的严格语义；其余内置保持部分覆盖不变）；**应用「默认」= 一键恢复出厂人格**（比「重置默认」轻，不动关于你/光轨）
  - 「默认」与内置同权保护：删除/保存同名一律 400（端到端实测：删除报「内置预设，无法删除」、保存报「请换一个名称」）
  - 徽标区分：默认卡显示「默认」徽标（新词典键 `personas.default`），其余内置仍显示「内置」
  - **删除按钮移到卡背**：用户反馈自定义卡的删除夹在「使用/详情」中间的 43px 窄条观感怪异（实测自建卡 234px 里三钮 88/43/88，且内置卡两钮 113/113 反而整齐）。现在正面统一为「使用 + 详情」两钮；删除移到卡背底部按钮行与「返回」并排（零高度成本），二次确认（armed 态 + 5s 超时）逻辑不变 —— 背面是「查看/管理」语境，删除放这里语义更顺，且破坏性操作天然远离高频操作
  - 端到端实测（真实宿主路由）：列表首位=默认/总数 8、出厂 `activeName=默认`、改特质后 `activeName=null`（诚实）、改回后恢复「默认」、删除与保存同名均被拒
  - 断言同步：内置遍历改走 `mergePersonas` 视图（默认不在 `BUILTIN_PERSONAS` 字面量里）、默认的空 `customInstructions` 豁免、正面无删除/占位、卡背有删除与按钮行容器、back-btn 弹性占满
- **卡牌正面任意处点击即可翻到卡背**（用户需求：不用精准点到「详情」小按钮）
  - `onClick` 挂在正面 face 上（`cursor:pointer` 提示整面可点）；「使用」按钮 `stopPropagation` —— 点了就该用，不能顺带翻面；「详情」本就是翻面语义，不拦
  - 背面**不**加整面点击返回：背面有全文滚动区与文字选择需求，整面点击会与之冲突，「返回」按钮仍是唯一返回入口
  - 过程中一处编辑工具事故（注释+字面 `\\n`+CSS 被拼进同一字符串 ⇒ CSS 规则失效），由新断言「`cursor:pointer`」当场暴露并修复 —— 新断言顺手拦下了自己的回归
  - 断言钉住：face onClick、使用按钮 stopPropagation、cursor:pointer
- **修掉「点侧边卡切换人设时新卡自动翻面」**（用户实测）
  - 根因：上一版把整面翻面的 `onClick` 挂在了**所有卡**的正面 face 上。点叠层侧边卡时，事件先冒泡到它 face 的 `setFlippedName(侧边卡名)`，再冒泡到卡片的 `go()` 翻页 ⇒ 翻页后它成了当前卡 ⇒ `flippedName === 它` ⇒ 一上来就以背面姿态出现
  - 修法：face 的 `onClick` 限定 `current`（叠层卡的点击留给 `go()` 翻页）；`cursor:pointer` 同理只给当前卡（叠层卡点击是翻页，不该提示「可翻面」）
  - 行为层回归测试 **C20**：侧边卡正面不得挂 onClick → 点它只翻页 → 新当前卡 `data-flipped=false` → 当前卡正面仍可点翻面 → **翻到背面后正面撤掉整面点击**（不重复触发）
  - 判断力 **3/3**：去掉 `current` 守卫（bug 复发）/ 漏掉 `!flipped` 守卫 / 侧边卡又被挂上 onClick —— 全部被拦
  - verify-client 19 → 20 项
- **卡背整面点击返回正面**（与正面「整面点击翻到背面」对称，用户需求）
  - **必须排除「拖选文字」**：卡背有 339 字可滚动全文，用户很可能拖选复制；拖选结束会触发一次 click，不判断就等于「一选就跳回正面」。判据用 `getSelection()` 是否折叠且非空 —— 有选区说明是选择操作，不返回
  - 「删除」按钮 `stopPropagation`：卡背整面点击=返回，不挡住的话「确认删除」会被返回动作打断（翻回正面、看不到确认态）
  - `cursor` 区分：卡背整体 `pointer`（可点返回），全文块 `text`（可选中）
  - 顺带修掉两处**断言自身的脆弱点**（都被这次改动暴露）：① `backBlock` 切片原用固定 2600 字符，内容一长（加了删除按钮）就截断 ⇒ 断言「看不到」新元素而误报，改到稳定锚点（`const cards = []`）为界；② 正则在 PowerShel 替换中被写成双反斜杠 ⇒ 匹配字面反斜杠而非括号
  - C20 扩到 7 个子场景（含拖选保护与无选区正常返回）；判断力 **4/4**：去掉整面 onClick / 去掉拖选保护 / 删除不 stopPropagation / 永不返回 —— 全部被拦
- **内置预设统一声明全 6 个人格维度**（language 豁免）—— 修掉「同一动作结果随预设而变」
  - 问题：声明列表**同时驱动应用与匹配**，两者需求相反 —— 应用时「只写声明字段」希望少声明不越权，匹配时「只比声明字段」希望全声明才严格。早期为不越权只声明要改的维度，导致匹配退化成宽松比较：**改一个预设未声明的特质后 ★ 仍挂着**，而且结果随预设而变（改 emoji 在「极简主义者」上丢 ★、在「苏格拉底式提问者」上不丢）⇒ 用户无法形成稳定预期
  - 现统一全量声明，语义单一可预期：**改任何特质 ⇒ 不再属于该预设**
  - 代价（刻意接受）：应用预设会把 6 个人格维度整体复位到预设值，而不是「只改一部分、其余保留我手动的」—— 与「用预设就是不想逐项自己配」的心智模型一致
  - language 仍豁免（全量声明唯一例外）：内置是跨语言共用的通用人格，写死 zh 会让英文用户应用一次就被切回中文
  - 新增断言「每个内置预设都声明全 6 维」：逐人设校验 6 维齐全 + language 必须缺席 + **行为闭环**（应用后匹配自己、改任一特质维度都失去匹配、改 language 不移除匹配）
- **配置偏离任何预设时给「存为新预设」出口**（承接「改任何特质都丢 ★」）
  - 全量声明后 ctiveName=null 成为常见状态，它诚实但**没有出路** —— 用户刚调出来的配置无处安放
  - 预设分组底部出现：一句说明「当前配置与任何预设都不一致。」+ 描边式「存为新预设」按钮，**复用已有命名弹层**（不另造保存流程）
  - 判据 ctivePersona === null && personaNames !== null && !personasError：加载中/加载失败不算偏离；全部默认值命中的是「默认」预设，也不会走到这里
  - 新增断言钉住判据、提示块、文案键（双语）、复用命名弹层、以及「弱化底 + 描边式次要按钮」的样式规格
- **移除输入框上方的人设标签（dock 行）**（用户判断：「显示没有太大意义」）
  - 移除组件 SoulPersonaChip、槽位注册、全部 chip CSS、6 条 chip.* 文案键；人设切换与状态展示统一收敛到设置页卡片区
  - 判断力 **5/5**：去掉某维声明 / 内置声明 language / 去掉偏离提示 / 出口按钮不复用弹层 / 偏离判据缺「列表已就绪」守卫 —— 全部被拦
  - verify-config 107 → 108 项
- **移除「默认」预设**（用户判断：人设卡片里的默认人设可以删除了）
  - 上一版把出厂配置包装成列表首位的「默认」预设，本意是给「无匹配」状态一个落点。但配合「改任何特质都丢 ★」之后，落点由**偏离出口**（存为新预设）承担即可，多一个「默认」反而是噪音
  - 数据层清理：删 `DEFAULT_PERSONA` 定义与 `personaEntry` 辅助、`builtinPersonaNames` 不再前置、`isBuiltinPersona` 去掉特判、`mergePersonas`/`resolvePersona` 改回直取 `BUILTIN_PERSONAS`
  - 副作用（正面）：**「默认」不再是保留名**，用户现在可以自己创建名为「默认」的预设（端到端实测保存返回 200）
  - 客户端清掉徽标分支与 `personas.default` 文案键；出厂 `activeName` 回到 `null`（诚实：没有任何预设被应用）
- **底栏开关始终展示当前人设**（用户需求：未匹配时显示「自定义」）
  - 此前只有匹配到预设才缀名字，手改过特质后留空 —— 等于「我现在用的是什么」没答案；「未匹配预设」那种说法又听着像报错
  - 现在：匹配到预设显示预设名，未匹配显示**「自定义」**；关闭个性化时不显示（人设此刻不生效，挂名字会误导）
  - 新增 **C21** 行为断言覆盖三种状态（匹配/未匹配/关闭）
  - 判断力 **4/4**：「默认」回到列表 / 底栏留空 / 关闭时仍显示人名 / 人名不限宽 —— 全部被拦
  - verify-config 108 → 109、verify-client 20 → 21
- **修掉 hover 提示被手风琴裁掉顶部**（用户实测：Agent 工具下「人设变更需确认」右侧的提示被上方遮住一部分）
  - 根因：`.soul-accordion{overflow:hidden}`（本为把触发器的方形 hover 背景裁进圆角）。而该分组里提示是**第一个元素**，上方只有 14px 内边距，提示高 72px ⇒ 必然越界被裁
  - 实测数据（真实 Chrome，几何测量）：**旧实现裁掉 19px，修复后 0px**；触发器顶圆角 19.5px（= 20px 圆角 − 0.5px 边框）、展开态底角 0
  - 修法：容器不再裁剪，改为给触发器补顶圆角（视觉等价、不裁剪）；收起态只有一个触发器 ⇒ 四角都圆
  - 新增断言「手风琴不得裁剪向上弹出的提示」：**这是本项目第一条几何契约断言** —— 有没有 `overflow:hidden` 不等于会不会被裁（取决于提示高度、上方留白、祖先链），字符串检查钉不住，故按「禁止裁剪 + 必须有圆角补偿」三条一起钉
  - 判断力 **4/4**：`overflow:hidden` 加回容器 / 触发器不补圆角 / 收起态圆角规则被删 / hint 自身加 overflow —— 全部被拦
  - verify-config 109 → 110 项
- **翻页会复位翻面态**（用户实测：翻开 A 卡背面 → 切到 B → 切回 A，A 仍以背面出现）
  - 根因：`flippedName` 记住「哪张卡被翻开过」，而 `go()` 只改索引、不清它 ⇒ 切回来时 `current && flippedName === name` 又成立，于是「记得」上次的面
  - 语义判断：翻面是「看这张卡背面」的**临时阅读动作**，翻页是「换一张看」—— 注意力已重置。记住它会让用户以为这张卡「默认就是背面」
  - 两处换卡入口都复位：`go()`（翻页按钮/圆点/侧边卡）与**展开自动定位**（折叠后重新展开会定位回 activePersona，若不清就会带出旧背面）
  - **刻意不在「折叠」那一刻清**：折叠期间 body 不渲染、翻面态在 UI 上不可观测，清与不清行为等价（判断力验证证实）—— 职责收敛到可观测的「自动定位」一处，避免两处重复同一件事
  - 新增 **C22**（5 个场景，含圆点导航这条独立路径与折叠→展开）；verify-client 21 → 22 项
  - 判断力 **4/4 有效变异被拦**：`go()` 不复位（原 bug）/ 自动定位不复位 / 两处 `current` 限定同时移除 / 翻页后把状态写回旧卡
- **两处测试自省（判断力验证逼出来的）**
  - 场景⑤ 初版**没有判别力**：它翻的是第 1 张、而自动定位回到第 0 张，两卡不同 ⇒ `flippedName` 天然不匹配 ⇒ 即使不清理也「永远通过」。修法：用独立 world 让 `activeName` 就是被翻的那张，自动定位必须落回同一张卡
  - 变异③ 初版（只删判据处的 `current`）**无法制造故障**：`current` 限定在赋值侧（`onClick: (current && !flipped) ? ...`）与判据侧（`const flipped = current && ...`）各有一处，是纵深防御，删一处另一处仍守住。改为「两处同时移除」才是有判别力的变异
- **自建预设改用专用默认贴图**（本版仅样式调整；用户上传本地图片作插画留待后续版本）
  - 此前自建预设**完全不出图**，插画区只有主题色渐变底，与内置卡并排时明显缺一块主视觉
  - 新画 `assets/personas/custom-placeholder.svg`（512×512，与内置插画同规格）：**调色板 + 画笔**，与官方的鲸鱼形态区分 —— 鲸鱼 = 官方提供的人格，调色板 = 你自己配的，语义不依赖文字即可自解释
  - 宿主 `resolvePersonaArt` 对**非内置名**返回该固定贴图；内置名仍走按名查找（缺图回退鲸鱼占位）
  - 客户端去掉 `builtin &&` 条件 ⇒ 所有卡片都渲染插画；`onError` 兜底保留（路由不可用时退化为渐变底而非破图）
  - **安全不变量保持**：非内置名分支**不用 name 拼路径**（一律返回固定文件）⇒ 路径穿越从结构上不可能。端到端实测：`../../package.json` 与 URL 编码变体均返回 2448 字节的 SVG（贴图），而非 2563 字节的 package.json
  - 内置人设**不允许**覆盖插画（随包发布、升级自动更新；覆盖会引出「如何还原内置图」的新状态）
  - 新增 2 条断言：宿主对非内置名返回贴图且不拼路径 / 客户端对所有卡片都渲染 img（不得再被 builtin 条件限制）；判断力 **4/4**：客户端改回仅内置出图 / 宿主返回 null / 自建也走按名拼路径（穿越风险）/ 贴图文件被删 —— 全部被拦
  - verify-config 110 → 112 项
- **默认贴图换为用户提供的插画**（鲸鱼剪影）
  - `assets/personas/custom-placeholder.svg`（调色板）→ `custom-placeholder.webp`（鲸鱼剪影 + 装饰元素）
  - 转换规格对齐内置插画：**1024×1024 JPEG 93.7KB → 512×512 WebP 9.5KB**（内置插画均为 512×512 WebP，31–59KB）；裁掉白边留白（内容包围盒 x 84–950 / y 137–872）、居中成正方形、四周留 12% 呼吸
  - **MIME 改为按扩展名取**，不写死：贴图格式变过一次（svg → webp），写死会让浏览器把它当 octet-stream 下载而不是渲染
  - 旧调色板 SVG 已删除（目录里不留未引用文件）；孤儿白名单同步为 .webp
  - 断言同步：常量与文件路径改为 .webp、改用 **RIFF/WEBP 魔数**校验格式（不引入图像库解析）、新增「MIME 必须按扩展名取」断言
  - 判断力 **5/5**：客户端改回仅内置出图 / 宿主返回 null / 自建也走按名拼路径（穿越风险）/ **MIME 写死为 svg** / 贴图文件被删 —— 全部被拦
  - 端到端实测：自建预设 200 + image/webp + 9496B + RIFF/WEBP；穿越尝试仍返回贴图而非 package.json
- **修掉「/soul confirm 后底栏人设名不刷新」**（用户实测）
  - 现象：set_persona + /soul confirm 后宿主已正确写盘（核对配置文件无误），但底栏「个性化已启用 · 人设名」仍显示旧值
  - 根因是**结构性缺口**：三条刷新路径（setInterval / ocus / isibilitychange）**全部注册在 SoulSettings 组件内**。底栏是常驻组件（conversation.input.left），它的数据链路却挂在设置页的生命周期上 ⇒ 设置页没挂载时无人拉数据
  - 修法：轮询**上移到 pply()**（装配层，与页面无关，注册一次全生命周期有效）；事件监听同步上移
  - loadPersonas 的「拉取 + 写 store」逻辑**下沉到 controller**（装配层与设置页共用一份实现，避免两套写 store 的代码）；设置页保留薄包装，调用点不变
  - 设置页改为只同步**暂停标记**（controller.paused）：有未保存编辑时暂停刷新，卸载时必须复位 —— 否则底栏永久停摆（本次 bug 的镜像形态）
  - 消除重复请求：装配阶段原有的 controller.loadConfig() 与全局轮询的首次 refresh() 重复，已删（首次拉取并入轮询，C2 断言依然通过）
  - 全客户端 setInterval 收敛为**唯一一处**（不会出现底栏与设置页各自轮询 ⇒ 请求翻倍）
  - 新增 **C23**（5 个场景：定时器在装配层 / focus 监听 / visibilitychange 监听 / 暂停语义 / 卸载复位）；**测试台补齐 unmount() 能力** —— 垫片原先只在依赖变化时跑清理、卸载时从不执行，导致「卸载必须复位」这类契约根本无法触发
  - 判断力 **5/5**：全局轮询被删 / 不监听 focus / 不注册 interval / paused 守卫失效 / 卸载不复位 —— 全部被拦
  - verify-client 22 → 23 项
- **人设变更确认改为宿主原生审批面板**（用户需求：不再手敲 /soul confirm，而是弹出选项框）
  - 查证结论：宿主**已内置**完整审批能力 —— 宿主侧 `dsh-user-approval`（`ApprovalService`，dsh 主包直接依赖）、客户端 `dsh-client-ui-approval`（**已在 dsh-web-app 默认依赖清单里**，自己注册了 `approval/request` 的应答者）。事件 `approval/request` 在 `API_REMOTE_FORWARDED_EVENTS` 白名单里（`mode: waterfall`）
  - **因此本插件只作为 asker 发起请求，客户端无需改一行** —— 不注册 answerer，避免与宿主应答者形成 waterfall 竞争
  - 三态映射（`approvalOutcomeOf`）：`allowed-once` → 继续落盘；`rejected` → 不落盘并如实告知；`cancelled` / `unavailable` → 归为不可用走退化
  - **退化路径保留**：`exec.agent` 缺失（宿主客户端靠 agent 解析会话归属，拿不到会放弃应答）、宿主未装审批服务、纯 TUI 无应答者 ⇒ 退化为原有的 `/soul confirm` 文本流程。删掉它会让这些场景彻底无法确认
  - 不设超时（用户决定）：用户不点就一直等，与宿主其它审批一致 —— 加超时会产生「只是没来得及点就被自动拒绝」这种难以解释的行为
  - 关键实现点：`execute(args, exec)` 接住工具执行上下文（`dsh-tools` 的调用形态是 `tool.execute(exec.arguments, exec)`，`exec` 含 `agent` / `callId` / `signal`）；服务经 `ctx.get('approval')` 可选获取
  - 行为验证 **6/6**（隔离进程）：批准 ⇒ 落盘 / 拒绝 ⇒ 不落盘 / 无审批服务 ⇒ 退化 / 无 agent ⇒ 退化 / 审批抛异常 ⇒ 退化 / 确认模式关闭 ⇒ 不经审批直接落盘
  - 判断力 **6/6**：execute 不接 exec / agent 缺失时硬发请求 / **cancelled 被当作批准** / rejected 被误当作批准 / 去掉 catch 兜底 / 退化路径被删 —— 全部被拦
  - 其中③⑥ 首轮**漏网**（判断力只有 4/6），暴露断言过弱：只钉了三态映射的片段，未逐字校验整个函数（cancelled 若返回 allowed，撤回的请求会被应用）；只钉了 `pendingPersonaProposal` 赋值，未验证退化分支真实可达（改成 `if (false)` 能悄悄删掉它）。已改为切片逐字校验
  - verify-config 112 → 113 项
- **修掉审批服务的 ctx 取错问题**（~~实测发现：审批从未真正生效~~ —— 此表述已纠正，见下方「纠正一处错误技术记录」）
  - 根因：`requestToolApproval(ctx, ...)` 传的是 `registerTools` 的**根 ctx**，而 cordis 的服务按 fiber 作用域可见 —— 根 ctx 上 `get('approval')` 返回 undefined ⇒ 每次都走 `unavailable` 退化分支，功能「看起来没生效」
  - 权威参照：`dsh-tools` 自己的 `serviceAsk` 用**持有 tools 服务的 ctx** 取 `approval`
  - 修法：调用处改传 `toolsCtx`；服务解析改为多候选（`agent.ctx`（agent-scoped，审批本就该路由到该 agent 的会话）→ `toolsCtx` 兜底），任一命中即用。已查证 `Agent` 接口确有 `readonly ctx: Context`（`dsh-agent/lib/types/runtime-types.d.ts`）
  - 断言同步：改为钉「多候选解析 + 调用处必须传 toolsCtx」，而非字面 `ctx.get('approval')`
- **区分「审批通道被禁用」与「用户真的拒绝」**（用户反馈：策略已是 never，为何还要拒绝？）
  - 问题：宿主在 `effectivePolicy(session) === 'never'` 时**不问任何人**，直接返回 `'rejected'`（见 `dsh-user-approval` 的 `decide()`）。而 `'rejected'` 这个取值把两件完全不同的事混在一起：① 用户真的点了拒绝；② 审批通道被策略禁用、无人被询问。此前不区分，于是向用户报告了一件**从未发生的事**（提示「你在审批面板中拒绝了」，而用户根本没看到面板）
  - 修法：发起请求前先解析策略（复刻宿主 `effectivePolicy` 算法：`overrideOf(session) ?? config.policy ?? 'ask'`），判定为 `never` 时返回 `policy-disabled` 并走文本确认，同时追加一句准确说明（`toolApprovalDisabled`：「本次会话的审批通道已被禁用……这不代表你做了拒绝操作」）
  - **不直接应用变更**（即不把 `never` 当作「无需确认」）：`requireToolConfirmation` 是用户为本功能单独设的偏好，`never` 是会话级审批通道策略。用后者悄悄推翻前者，等于让一个通道开关替用户取消了他自己的功能选择。真要免确认，正确做法是关掉设置页里那个开关
  - 不可读策略时保守回落到 `ask`：失败方向是「多问一次」，而不是「静默改配置」
  - 行为验证 **5/5**：never ⇒ 文本确认 + 准确文案（且不白问一次）/ ask+真拒绝 ⇒ 措辞指向用户拒绝 / ask+允许 ⇒ 落盘 / 会话级覆盖优先于部署默认 / 读策略抛异常 ⇒ 保守按 ask
  - 判断力 **5/5**：去掉预判 / 丢掉会话级覆盖 / 读失败回落到 never / 不追加说明 / 真拒绝被误报成成功 —— 全部被拦
- **纠正一处错误技术记录**：上一笔提交（`ab01958`）把「root ctx 取不到 approval」写成**实测结论**，实为**推断**。已查明真因是 **DSH 未重启**（进程启动 16:14:53，早于修复写入 16:48:40；宿主侧插件代码只在启动时加载一次），期间还叠加了会话策略 `never`。`ctx` 那处修改**本身仍然正确**（`dsh-tools` 的权威写法就是用持有 tools 的 ctx 取审批服务），只是并非「审批未生效」的原因。`RELEASE_NOTES.md` 中该表述已标注纠正
- **「人设变更需确认」的 ⓘ 提示重写**（用户需求：提示要反映新行为，并声明完全权限下建议关闭）
  - 旧文案已过时：主路径早已从「/soul confirm 文本确认」改为**宿主审批面板**（composer takeover，Enter 允许 / Esc 拒绝），但提示仍只说文本流程，用户不知道会弹面板
  - 新文案三条同时讲清：① 主路径是审批面板；② 通道不可用（策略 `never`）时退化为待确认提议、需 `/soul confirm`；③ **完全权限（策略 never）下面板不会出现、每次都要手输命令，建议关闭本开关**
  - 长度有上限：tooltip 是向上弹出的浮层，过长会盖住大半个分组。实测（chrome 渲染）中文 124 字 ≈ 108px 高、英文 343 字符 ≈ 162px，均在可接受范围；断言按字符数设了粗粒度上限（中 ≤160 字 / 英 ≤400 字符），防止后续追加内容把浮层撑到不可用
  - 断言 1 条（同时校验中英双语、面板路径、never 退化、关闭建议、长度上限）；判断力 **5/5**：退回旧文案 / 去掉关闭建议 / 去掉 never 说明 / 英文缺建议 / 中文改得过长 —— 全部被拦
  - verify-config 113 → 114 项
- **【安全】`/api/soul/config/reset` 缺 HTTP 方法校验**（发版前安全收口实测发现）
  - 缺陷：该路由**完全没有**方法校验，任何 HTTP 方法都会执行破坏性写入（重置配置、必要时丢弃并备份损坏文件）
  - 风险不低的原因：**GET 不是「安全」的同义词** —— 浏览器预取、爬虫、`<img src>`、链接预览、代理探测都会发 GET。缺校验意味着**一个 GET 就能重置用户配置**
  - 同期的 `personas/save`、`personas/use`、`personas/delete` 都有 405 校验，此处属遗漏
  - 修法：前置 `if (req.method !== 'POST') return 405`
  - 断言按**两类端点分别判定**（新写 1 条覆盖全部写端点，而非只钉 reset 这一处）：
    ① 读写复用端点（`/api/soul/config`）要求显式 `GET` / `POST` 分支；
    ② 纯写端点（`reset` / `save` / `use` / `delete`）要求前置拦截非 POST 且回 405
    —— 前者用后者的尺子会误报（实测踩过：`/api/soul/config` 是读写复用，用「必须有前置 405」判定会误报）
  - 判断力 **4/4**：reset 去掉校验 / personas/delete 去掉校验 / config 去掉 GET 分支 / 405 改成 200 —— 全部被拦
  - verify-config 114 → 115 项
- **发版前安全与边界收口实测**（本轮共 27 项，结论记录如下）
  - **安全边界 18/18**：4 组路径穿越变体（`../`、URL 编码、`....//`、`%2e%2e`）均返回贴图而非 `package.json`；`__proto__` 注入被忽略；超长 / 非法枚举 / 畸形 JSON 均 400 不 500；内置预设不可删不可覆盖；`__proto__` / `constructor` / `prototype` 保留名被拒
  - **并发与健壮性 8/9**：10 个并发写全部成功且配置仍是合法 JSON（写队列串行化正确）；配置文件损坏时降级为默认值 + 附带 `configError`（不 500、不静默）；重置能从损坏态恢复；无配置文件时用出厂默认且**不报** `configError`（缺失 ≠ 损坏）
  - **旧版本迁移**：`style: friendly` + `tone` 迁移为新枚举、`emoji: 'yes'` 回退默认、自建预设里残留的「关于你」被剥离、废弃字段（`tone`/`presets`）被丢弃 —— 均验证通过
  - **打包产物**：32 文件 / 581 KB，插画（7 内置 + 1 自建贴图）、图标、双语文案齐备；无 `.git` / `node_modules` / `.env` 等敏感物泄漏
  - **一处低风险观察（未改）**：磁盘上的未知字段会被 `migrateConfig` 的 `{...DEFAULT_CONFIG, ...raw}` 原样透传到响应。经查证 `compilePrompt` **只逐字段白名单读取**，未知字段不进入提示词、不影响行为，故不构成缺陷。刻意不改的理由：过滤会破坏前向兼容（未来版本新增字段时旧客户端读不到）
  - **一处测试假设修正（记录以免重蹈）**：`loadConfig()` 有内存缓存（`if (configCache) return configCache`，仅写入时更新），直改磁盘后调 `GET /config` 读到的仍是缓存值 ⇒ 边界测试必须**每场景独立进程**；另 `migrateConfig` 是**纯函数**，只在读入内存时规范化、**不回写磁盘**（刻意不擅改用户文件），故断言对象必须是**响应里的 config** 而非磁盘原文
**校验**

- `verify-config` 91 → **115 项**（新增「展示名走 locale/*.json」结构层、「展示名能被宿主真实解析」行为层、「轮询在不可见时暂停」、「CSS token 存在性」、「样式对齐宿主栏目」、「人设行操作按钮规格对齐宿主列表按钮」六条；「set_persona 输出 schema」那条同时升级为**注册 + 结果渲染**两段，并用真实定义对象整体求值取代原先的文本切片）。样式相关的 13 组变异全部被拦（不存在 token / 加回 padding / 分组退回旧边框 / 标题字重 600 / 标签字号 13px / 硬编码颜色 / 按钮高度 36px / 圆角 6px / 列表 gap 归零 / 行改回共用容器 / 加回行底色 / 删 render / 轮询去掉守卫）；本次另加「审批策略预判」契约（策略算法逐字校验 + policy-disabled 文案），5 组变异全部被拦

### v0.7.1（2026-10-10）

**新增**

- 内置人设新增**「自驱型协作者」**（第 7 个）：`professional` 风格 + 更多标题和列表 + 更多表情符号，行为准则是「先自己动手再开口」
  - 五条行为规则：**先自己动手**（能读的先读、能查的先查、能验证的先验证掉，确实卡住才提问，并把已排查范围与还缺什么一并说明）；**给出明确判断**（比较方案时指明推荐哪条及理由，不以「都可以，看需求」收尾）；**以可核实的依据为准**（事实 / 接口 / 参数 / 版本先查证再断言，查不到就说不确定，不用听起来合理的说法填空）；**实质优先于形式**（不复述用户已说清的需求、不用开场垫话，礼貌体现在措辞而非铺垫）；**区分两类动作**（读文件 / 检索 / 整理这类内部动作大胆做，发消息 / 提交 / 发布 / 删除这类对外动作先确认）
  - 与既有内置一致：不声明 `nickname` / `occupation` / `bio`（「关于你」是使用者本人的资料，预设不该动）与 `language`（内置是给任何语言用户共用的通用人格，写死会让英文用户应用一次就被切回中文），因此应用它不会动你的昵称职业
  - 名字与被参照的原始预设不同：原名含个人昵称，不适合作内置名，故按行为核心重新命名。原有的自建预设不受影响，两者可并存（★ 各自独立判定）

**变更**

- **人设预设从此只管 Agent 的人格，不再包含「关于你」**：「关于你」（昵称 / 职业 / 介绍）是使用者本人的身份信息，预设是 Agent 的回复风格存档 —— 两者是两码事，切换预设应该只换说话方式，不该动你的资料。此前**自建**预设是「保存那一刻的完整配置快照」，应用时会把这三个字段一并写回（内置预设一直省略它们），同一件事因此有两套语义
  - 改法是把边界下沉到字段白名单：三个身份字段移出 `PERSONA_FIELDS`，另立 `PROFILE_FIELDS` 标明它们的位置，于是**保存快照**（`personaSnapshotOf`）、**应用取键**（`pickPersonaValues`）、**★ 匹配判据**（`declaredPersonaKeys`）、**磁盘归一化**（`normalizePersonas`）四条路径同时排除它们 ⇒ 内置与自建**行为一致**，「切换预设换掉了我的昵称」从结构上不再可能发生
  - 输出语言（`language`）**留在预设范围内**：它决定 Agent 用什么语言作答，属于人格的一部分；自建预设会保存并在应用时还原它。内置预设作为通用人格仍然刻意不声明它
  - **已有自建预设无需处理**：早期版本存下的完整快照会在**读取时**自动剥离三个身份字段（无损 —— 这些值同时存在于活动配置里，预设只是保存那一刻的拷贝），清理结果随下一次写入落盘。可见变化有二：预设行摘要不再显示昵称（它已不属于预设），★ 判定也不再受昵称影响

**修复**

- **关闭宿主提示词插值**（`interpolate: false`）：在「自定义指令」里写出任意一对完整的 `{{…}}`（`{{cwd}}`、`{{ item.name }}`、甚至 `{{}}`）都会让 system prompt 装配抛错——而该抛错位于 `agent.step()` 开头且没有 try/catch，结果不是「忽略那段文字」，而是**该会话的每一轮都失败**（实测 8 例中 6 例抛错，连 `{{cwd}}` 这种规范写法也抛，因为它同样没注册）。插件不使用任何宿主提示词变量，关闭插值的代价为 0；顺带让「预览所见」与「实际生效的文本」逐字符一致
- **配置写入原子化**：先写同目录 `.tmp` 再 `rename` 覆盖，写盘中途中断不再留下截断的 JSON。原有写队列解决的是并发丢更新，与原子性互补、两者都保留
- **配置损坏不再被静默覆盖**：读取区分「文件不存在」（回退默认，属正常首启路径）与「文件损坏」（保留原文件、另存 `.corrupt` 备份、**拒绝在此基础上写入**）。此前 `catch {}` 会静默回退成默认值，并在下一次保存时以默认值为底写回磁盘 ⇒ 自定义指令与人设库**永久丢失且全程没有任何提示**。读取失败时刻意不写缓存，用户修好文件后**不必重启 DSH** 即自动恢复；设置页会直接显示原因与备份位置
- 新增 `lib/store.mjs` 收口全部配置读写（校验/迁移留在 `lib/config.mjs`，`index.mjs` 只管缓存与状态，且不再直接 import `node:fs/promises`）
- **撤回本版草稿中的「移除会话注入」**（同版本内回退，未发布）：删除 `injectPromptToAllAgents` 与 `lib/injection.mjs` 的理由是「宿主每一步都重新装配提示词、对函数式 section 文本不做缓存、文本变化时自行提交新的 system 快照 ⇒ 注入冗余」。实测该推理**不足以支撑删除** —— 只保留 section 通道时，**会话进行中修改人设不会在下一轮生效**。现已恢复注入、`lib/injection.mjs` 与 `@deepseek-ai/dsh-llm` 依赖：配置变化继续走**双通道**（section 每次装配重算 + 保存后主动推送活动会话），两者互为兜底
- **配置损坏时不再是死路**：此前损坏状态下「保存 / 重置 / 斜杠命令 / 工具 / 服务」五条写路径**全部被拒**，用户除手删文件外没有出路。现在「重置」被定义为**刻意丢弃**——先把损坏文件移开（备份为 `.corrupt`）再写入默认值，并且**重置本身也走同一个写入路径**（不另写一份「读—改—写」）。这与上一条「损坏配置绝不被**静默**覆盖」不冲突：静默覆盖仍被禁止，而重置是用户显式发起的动作
- **重置失败不再被报成成功**：客户端此前无条件弹「已重置为默认值」，即使请求失败（配置损坏时那条必然失败的重置正落在这里）。现在失败给失败提示，成功且丢弃过损坏文件时告知「已备份」
- **人设预设行的「使用」按钮跨行不同列**：操作区是内容驱动的 flex，内置行只有「使用」、自建行是「使用 + 删除」，后者被判据挤左约 34px（一个删除按钮 + 间距），于是点「使用」时鼠标要跟着行类型左右挪。改用**名称 / 摘要 / 操作三列网格**并把操作区做成**两条等宽固定轨道**（`1fr 1fr`，整体固定宽度）：内置行第 2 轨放 `span` 空占位（不是按钮——否则是个点了没反应的控件），两类行的「使用」「删除」因此**跨行严格同列**（无头浏览器实测四行「使用」左边缘均为 647px、偏差 0；zh / en 两种文案下都成立，操作区无溢出）
- **「内置」徽标从操作区移到名称旁**：徽标说明「这个预设从哪来」，属于名称的修饰而非操作；留在操作区会占掉「使用」的列位（这正是上一处错位的直接原因）。同时弱化其样式（去掉边框、字号 11→10、改用更淡的 `label-tertiary`），并给**内置行加底色**（`interactive-bg-hover`）+ 去掉分隔虚线，来源一眼可辨且不再与按钮抢注意力
- **`set_persona` 工具在真实 DSH 下必然注册失败**（本版实测发现，此前 196 项断言全绿却无人察觉）：输出 schema 用了**根级 `required: ['ok']`**，而 DSH 的 value-schema DSL 不支持根级 required（作者错误 `schema.required is not supported by the value schema DSL`）；去掉后又撞上第二个错误 `schema.properties.changes.additionalProperties must be explicitly true or false`。`defineTool` 抛错被 `.catch()` 降级成一条 warn ⇒ 插件其余功能正常（9 条路由 + `/soul` 命令健在）、**只有工具静默缺失**，用户侧表现为「Agent 改不了人设」。现改为属性级 `ok: { type: 'boolean', required: true }` + `changes.additionalProperties: false`（用真实 `dsh-tools@0.2.1-alpha.1` 实测注册成功、`execute` 正常返回）。根因是校验缺口：全链只造了 `dsh-llm` 桩，**从未用真实 DSL 校验过 schema**
- **送达诊断读错文案表，导致诊断失效并可直接打挂接口**：`deliveryProblemText` 用 `promptTextOf(config)`（→ `PROMPT_TEXT`）取 `deliveryNoAgentsService` / `deliveryInjectFailed`，而这两个键**只定义在 `COMMAND_MESSAGES`** 里。实测两种后果：① `agents` 服务不可用时函数返回 `undefined`，`deliveryWarning` 字段在 JSON 序列化时**整个消失**（响应只剩 `ok/config/changed`），客户端 `typeof payload.deliveryWarning === 'string'` 永远为假 ⇒ 后台故障对用户完全不可见，`/soul show` 的送达行还会静默回落成「已注入 0/0」**谎报正常**；② 注入抛错时走 `T.deliveryInjectFailed(...)` 分支直接抛 `TypeError` ⇒ **配置已落盘却返回 HTTP 500**。现改用 `commandMessages(config)`，两个分支实测均恢复（200 + 完整文案 / 200 + 「向活动会话注入失败：…」）
- **应用预设时非法取值被静默丢弃、却报成功**：两条应用路径都写 `const { patch } = sanitizeConfig(...)` 只取 patch、把 `errors` 丢掉。而 `normalizePersonas` 只按**字段名**过滤、不校验取值，所以磁盘上的历史值会自然触发——实测一份 `{style:'friendly', emoji:'lots', customInstructions:'…'}` 的旧预设：`style` 与 `emoji` 被静默丢弃、只有 `customInstructions` 写回，接口却返回 `ok: true`、`/soul use` 报「已应用」。注意 `'friendly'` 曾是 v0.1.x 的**合法** style 名，而 `LEGACY_STYLE_MAP` 只迁移活动配置、**不迁移预设库内的值**，所以这是真实升级路径而非人为构造。现在两条路径收口到同一个 `applyPersonaEntry`，合法部分照常应用、被丢弃的字段经 `invalid` 如实回报（HTTP 带 `invalid` 数组；一个合法字段都没有时返回 400 / `kind:'error'`，不再假装成功）
- **输入框快捷开关保存失败完全静默**：`toggle` 调 `saveConfig` 后不检查返回值，而失败时 `enabled` 取自 store 且未变 ⇒ 按钮外观、文案、`title` 全部不变，用户视角就是「点了没反应」（错误只写进 store.error，而设置页通常没打开）。现在失败时置 `data-failed`、小圆点转红并停止脉冲、把失败原因同时写进 `title` 与 `aria-label`（读屏用户同样拿得到）
- **预设列表拉取失败会永远停在「加载中...」**：`loadPersonas` 是空 `catch`，失败后 `personas` 恒为 `null`，而界面以 `null` 判定加载态 ⇒ 与「真的还没有预设」无从区分，且无任何失败信息。现在失败写入 `personasError` 并在分组内优先渲染失败原因（折叠态摘要也显示「加载失败」），拉取成功时自动清除
- **本版第二轮审计（P2）修复的细节问题**：
  - `/soul list` 恒显示 `昵称=-`：v0.7.1 起预设不含「关于你」、`normalizePersonas` 也会剥离 `nickname`，所以该列是一列**永远没有信息的死数据**。改为报告「覆盖 N 项」（`declaredPersonaKeys` 的长度，与客户端摘要同源）
  - `POST /api/soul/prompt` 返回 200：该端点此前是**唯一**不判 `req.method` 的（同文件其余 7 处都有 405 分支；宿主只做路径匹配，method 判定确实是 handler 的责任）。现已补 405
  - `/soul set` 的三处不一致：① 键名大小写敏感（`/soul set STYLE=humorous` 报「未知配置项」，而同命令的子命令关键字本就忽略大小写）——现按「小写 → 真实字段名」查表还原（**不是**简单 `toLowerCase`，那会把 `headingLists` 压成 `headinglists` 反而匹配不上白名单）；② 枚举值不 trim（`style= humorous` 被拒，而 `bio= 张三` 能成功）——现与文本字段同规则 trim；③ 布尔解析失败只说「必须为 true / false」，`enabled=true extra` 这类多打一个词的情形看不出实际收到了什么——现回显实际值
  - 客户端 dirty 判据与服务端 trim 不一致：服务端对字符串字段一律 trim，客户端却按原始串比较 ⇒「敲了个首尾空格 → 保存按钮亮了 → 保存成功却提示『配置无变化』」。现 `dirty` 与 `promptDirty` 共用同一个 trim 判据（不另造一份 `TEXT_FIELDS` 复刻表，避免多一处需手工同步的常量）
  - 输入框光轨示例的标签用了没有 `htmlFor` 的 `<label>`（指向空的标签）：改为同风格的 `div.soul-field-label`
  - 客户端每个字符串字段的 trim 语义、`{fields}` 列表分隔符：英文界面此前硬编码中文顿号，渲染成 `...excluded from this preview: style、tables`（中英混排）。现在分隔符进词典（中文 `、` / 英文 `, `）
  - 导航图标替换后**卸载不还原**：`replaceChildren` 覆盖了宿主齿轮的几何，清理时只摘 marker 属性 ⇒ 禁用插件 / HMR 之后导航栏仍显示插件图标。现在改画前记下原始子节点、卸载时还原；`MutationObserver` 的 100ms 防抖补了**最长等待**（会话流式输出时 body 每帧都在变，纯防抖会让图标替换永远排不到）
  - 提示气泡只有 `:hover` 可达、toast 无 live region：前者补 `tabIndex` 与 `:focus-visible`（键盘 / 读屏用户也能拿到字段说明），后者补 `role="status"/"alert"` 与 `aria-live`
  - 清理死代码：[`prompt.view` / `prompt.hide`] 两个零引用文案键、store 里只写不读的 `loading` 与 `lastChanged`、光轨示例组件里永不执行的 `enabled` 关闭分支；设置页每 2s 轮询造成的**无谓整页重渲染**（`store.update` 现在值全等时不换引用也不通知，键集取并集比较以免漏掉「删键」而静默不更新）
  - 应用预设时清掉上一轮的失败提示：该端点不返回 `deliveryWarning`，此前一旦上一轮保存失败过，切预设成功后红色错误条会一直挂着
  - 校验脚本自身两处脆弱点：`verify-trail` 的切片终点锚在**注释文案**上（仅改写那句注释就假失败），改用代码锚点；`verify-config` 对源码的正/负断言全部改为先 `stripComments()`（长度保持不变的注释剥离），并按括号配平取 `section(...)` 选项对象取代「anchor 起 1500 字符」的固定窗口
  - `set_persona` 的**模型侧描述**改为中英并列：工具 schema 只在 `apply` 时注册一次，而宿主 registry 对同名重注册会抛 `tool "set_persona" is already registered`（实测 `dsh-tools` 源码确认）⇒ 语言切换时**无法**原地换描述，并列两种语言才能覆盖 zh / en 两种界面
  - `/soul show` 的两处不一致：预设数量此前只数磁盘上的用户预设（显示 2），而 `/soul list` 与 Web UI 用合并视图（显示 9）—— 现统一为合并视图；待确认提议此前只有一个静态提示，`proposedAt` **只写不读**，而提议是内存态、无 TTL，陈旧提议会一直挂着而无法判断新鲜度 —— 现把提出时间显示出来
  - 新增 **C15 / C17** 两条客户端行为断言：只改首尾空格不得被判成「未保存的更改」（与服务端 trim 判据一致，防空过含「真有改动必须提示」的反例，C15）；应用预设成功后不得残留上一轮的失败提示（C17）
  - **修掉一处测试替身与真实协议的漂移**（C16）：`verify-client` 的 `GET /api/soul/personas` 桩此前返回 `{ personas: [], activePersona: null }`，而宿主真实返回 `{ personas: <对象 map>, activeName: <名字|null> }`（`index.mjs` 的 `personaLibrary`）—— 字段名错、类型也错。后果是**人设行渲染与 ★ 生效标记在行为层从未被执行过**（把桩改成真实形状后整套 C 系列仍全绿，实测），而 v0.7.1 的主打功能之一只剩源文本断言看护。现已改为真实形状并补 C16：断言 `activeName` 真的写进 `store.activePersona`、两行预设都渲染、生效行带 `★` 而非生效行不带（两个方向都断言，故「恒加 ★」与「恒不加 ★」都能被拦）、内置行带「内置」标记且不渲染删除按钮。判断力用 3 组变异验证（字段名写错 / ★ 恒不加 / ★ 恒加），3/3 被拦。附带确认：`mergePersonas` **恒含 7 个内置人设**（实测 `mergePersonas(null)` 也有 7 个键），所以真实环境下 `personas.empty`（「暂无人设预设」）分支**不可达** —— 桩此前恰好只喂了那个不可达的输入
  - 提示条补上 `prefers-reduced-motion`：`toast` 用内联 `fadeInOut`，此前被漏掉，开了「减少动态效果」的用户每次保存/失败仍会看到平移缩放淡出。已并入既有 media 规则（`.soul-toast{animation:none!important}`）。**实测确认层叠行为**（真实 Chrome + `--force-prefers-reduced-motion`）：内联 `animation` 属 author 普通声明，样式表的普通声明同样能覆盖它，`!important` 并非必需、但更稳。新增断言要求 reduced-motion 规则同时覆盖光轨层 / 快捷开关圆点 / 提示条三处，判断力用「删掉 toast 那条」验证（被拦）

**优化**

- 修正 `registerSection` 中一处与事实不符的注释：原先称「重新注册会触发 `system-prompt/change`，让 DSH 丢弃已缓存的快照」——该事件当前**没有任何消费者**（只在 `dsh-system-prompt` 内部 emit）
- **「改了配置不生效」从此有据可查**（此前是全静默：`agents` 服务不可用时直接 `return`，注入异常被 `catch {}` 吞掉，日志全被注释）：
  - `injectPromptToAllAgents` 如实统计送达结果（活动会话数 / 成功数 / 失败数 / 原因），并经 `ctx.logger` 告警（同一原因只告一次，恢复正常后允许再次告警）
  - 新增 `GET /api/soul/status`：报告两条通道的状态、配置路径与版本号
  - `/soul show` 末尾新增「送达」一行（是否有活动会话、注入是否成功）
  - 设置页新增 `deliveryWarning` 提示：与 `configError`（配置读不出来）分开上报——两者症状相同、处理方式不同
  - `soulConfig` 服务的 `updateConfig` 现在也走「变更即送达」，与服务之外的另外三条写路径保持一致
- **`npm run verify` 不再「假绿」**：`verify-trail` / `verify-nav-icon` 在无浏览器时、`verify-e2e` / `verify:host` / `verify:compat` 在定位不到 DSH 时会**跳过并返回 0**，此前混在 `&&` 链里看起来一片绿，实际有几十项断言根本没跑。现在跳过会显式说明「有 N 项断言未执行」，并新增 `npm run verify:strict`（跳过即失败）。各脚本还会在跑完时校验实际断言数与声明值一致，避免数字变成谎话
- **`verify:host` 不再由当前工作目录决定验证哪一份宿主**：锚点原先以 `process.cwd()` 开头，而模块解析会从锚点向上找 `node_modules` ⇒ 换个目录跑就可能命中另一份 DSH 安装（本机同时存在 0.2.1-alpha.1 与用户主目录 pnpm store 里的 0.1.0-rc.8，后者不支持 `interpolate`）。现在优先「装了本插件的 profile」，并在解析到多份副本时逐一打印、说明本次验证的是哪一份；`--dsh` 指向非 DSH 目录时直接报错，不再悄悄退回自动定位

- **卡背整面点击返回正面**（与正面「整面点击翻到背面」对称，用户需求）
  - **必须排除「拖选文字」**：卡背有 339 字可滚动全文，用户很可能拖选复制；拖选结束会触发一次 click，不判断就等于「一选就跳回正面」。判据用 `getSelection()` 是否折叠且非空 —— 有选区说明是选择操作，不返回
  - 「删除」按钮 `stopPropagation`：卡背整面点击=返回，不挡住的话「确认删除」会被返回动作打断（翻回正面、看不到确认态）
  - `cursor` 区分：卡背整体 `pointer`（可点返回），全文块 `text`（可选中）
  - 顺带修掉两处**断言自身的脆弱点**（都被这次改动暴露）：① `backBlock` 切片原用固定 2600 字符，内容一长（加了删除按钮）就截断 ⇒ 断言「看不到」新元素而误报，改到稳定锚点（`const cards = []`）为界；② 正则在 PowerShel 替换中被写成双反斜杠 ⇒ 匹配字面反斜杠而非括号
  - C20 扩到 7 个子场景（含拖选保护与无选区正常返回）；判断力 **4/4**：去掉整面 onClick / 去掉拖选保护 / 删除不 stopPropagation / 永不返回 —— 全部被拦
- **内置预设统一声明全 6 个人格维度**（language 豁免）—— 修掉「同一动作结果随预设而变」
  - 问题：声明列表**同时驱动应用与匹配**，两者需求相反 —— 应用时「只写声明字段」希望少声明不越权，匹配时「只比声明字段」希望全声明才严格。早期为不越权只声明要改的维度，导致匹配退化成宽松比较：**改一个预设未声明的特质后 ★ 仍挂着**，而且结果随预设而变（改 emoji 在「极简主义者」上丢 ★、在「苏格拉底式提问者」上不丢）⇒ 用户无法形成稳定预期
  - 现统一全量声明，语义单一可预期：**改任何特质 ⇒ 不再属于该预设**
  - 代价（刻意接受）：应用预设会把 6 个人格维度整体复位到预设值，而不是「只改一部分、其余保留我手动的」—— 与「用预设就是不想逐项自己配」的心智模型一致
  - language 仍豁免（全量声明唯一例外）：内置是跨语言共用的通用人格，写死 zh 会让英文用户应用一次就被切回中文
  - 新增断言「每个内置预设都声明全 6 维」：逐人设校验 6 维齐全 + language 必须缺席 + **行为闭环**（应用后匹配自己、改任一特质维度都失去匹配、改 language 不移除匹配）
- **配置偏离任何预设时给「存为新预设」出口**（承接「改任何特质都丢 ★」）
  - 全量声明后 ctiveName=null 成为常见状态，它诚实但**没有出路** —— 用户刚调出来的配置无处安放
  - 预设分组底部出现：一句说明「当前配置与任何预设都不一致。」+ 描边式「存为新预设」按钮，**复用已有命名弹层**（不另造保存流程）
  - 判据 ctivePersona === null && personaNames !== null && !personasError：加载中/加载失败不算偏离；全部默认值命中的是「默认」预设，也不会走到这里
  - 新增断言钉住判据、提示块、文案键（双语）、复用命名弹层、以及「弱化底 + 描边式次要按钮」的样式规格
- **移除输入框上方的人设标签（dock 行）**（用户判断：「显示没有太大意义」）
  - 移除组件 SoulPersonaChip、槽位注册、全部 chip CSS、6 条 chip.* 文案键；人设切换与状态展示统一收敛到设置页卡片区
  - 判断力 **5/5**：去掉某维声明 / 内置声明 language / 去掉偏离提示 / 出口按钮不复用弹层 / 偏离判据缺「列表已就绪」守卫 —— 全部被拦
  - verify-config 107 → 108 项
- **移除「默认」预设**（用户判断：人设卡片里的默认人设可以删除了）
  - 上一版把出厂配置包装成列表首位的「默认」预设，本意是给「无匹配」状态一个落点。但配合「改任何特质都丢 ★」之后，落点由**偏离出口**（存为新预设）承担即可，多一个「默认」反而是噪音
  - 数据层清理：删 `DEFAULT_PERSONA` 定义与 `personaEntry` 辅助、`builtinPersonaNames` 不再前置、`isBuiltinPersona` 去掉特判、`mergePersonas`/`resolvePersona` 改回直取 `BUILTIN_PERSONAS`
  - 副作用（正面）：**「默认」不再是保留名**，用户现在可以自己创建名为「默认」的预设（端到端实测保存返回 200）
  - 客户端清掉徽标分支与 `personas.default` 文案键；出厂 `activeName` 回到 `null`（诚实：没有任何预设被应用）
- **底栏开关始终展示当前人设**（用户需求：未匹配时显示「自定义」）
  - 此前只有匹配到预设才缀名字，手改过特质后留空 —— 等于「我现在用的是什么」没答案；「未匹配预设」那种说法又听着像报错
  - 现在：匹配到预设显示预设名，未匹配显示**「自定义」**；关闭个性化时不显示（人设此刻不生效，挂名字会误导）
  - 新增 **C21** 行为断言覆盖三种状态（匹配/未匹配/关闭）
  - 判断力 **4/4**：「默认」回到列表 / 底栏留空 / 关闭时仍显示人名 / 人名不限宽 —— 全部被拦
  - verify-config 108 → 109、verify-client 20 → 21
- **修掉 hover 提示被手风琴裁掉顶部**（用户实测：Agent 工具下「人设变更需确认」右侧的提示被上方遮住一部分）
  - 根因：`.soul-accordion{overflow:hidden}`（本为把触发器的方形 hover 背景裁进圆角）。而该分组里提示是**第一个元素**，上方只有 14px 内边距，提示高 72px ⇒ 必然越界被裁
  - 实测数据（真实 Chrome，几何测量）：**旧实现裁掉 19px，修复后 0px**；触发器顶圆角 19.5px（= 20px 圆角 − 0.5px 边框）、展开态底角 0
  - 修法：容器不再裁剪，改为给触发器补顶圆角（视觉等价、不裁剪）；收起态只有一个触发器 ⇒ 四角都圆
  - 新增断言「手风琴不得裁剪向上弹出的提示」：**这是本项目第一条几何契约断言** —— 有没有 `overflow:hidden` 不等于会不会被裁（取决于提示高度、上方留白、祖先链），字符串检查钉不住，故按「禁止裁剪 + 必须有圆角补偿」三条一起钉
  - 判断力 **4/4**：`overflow:hidden` 加回容器 / 触发器不补圆角 / 收起态圆角规则被删 / hint 自身加 overflow —— 全部被拦
  - verify-config 109 → 110 项
- **翻页会复位翻面态**（用户实测：翻开 A 卡背面 → 切到 B → 切回 A，A 仍以背面出现）
  - 根因：`flippedName` 记住「哪张卡被翻开过」，而 `go()` 只改索引、不清它 ⇒ 切回来时 `current && flippedName === name` 又成立，于是「记得」上次的面
  - 语义判断：翻面是「看这张卡背面」的**临时阅读动作**，翻页是「换一张看」—— 注意力已重置。记住它会让用户以为这张卡「默认就是背面」
  - 两处换卡入口都复位：`go()`（翻页按钮/圆点/侧边卡）与**展开自动定位**（折叠后重新展开会定位回 activePersona，若不清就会带出旧背面）
  - **刻意不在「折叠」那一刻清**：折叠期间 body 不渲染、翻面态在 UI 上不可观测，清与不清行为等价（判断力验证证实）—— 职责收敛到可观测的「自动定位」一处，避免两处重复同一件事
  - 新增 **C22**（5 个场景，含圆点导航这条独立路径与折叠→展开）；verify-client 21 → 22 项
  - 判断力 **4/4 有效变异被拦**：`go()` 不复位（原 bug）/ 自动定位不复位 / 两处 `current` 限定同时移除 / 翻页后把状态写回旧卡
- **两处测试自省（判断力验证逼出来的）**
  - 场景⑤ 初版**没有判别力**：它翻的是第 1 张、而自动定位回到第 0 张，两卡不同 ⇒ `flippedName` 天然不匹配 ⇒ 即使不清理也「永远通过」。修法：用独立 world 让 `activeName` 就是被翻的那张，自动定位必须落回同一张卡
  - 变异③ 初版（只删判据处的 `current`）**无法制造故障**：`current` 限定在赋值侧（`onClick: (current && !flipped) ? ...`）与判据侧（`const flipped = current && ...`）各有一处，是纵深防御，删一处另一处仍守住。改为「两处同时移除」才是有判别力的变异
- **自建预设改用专用默认贴图**（本版仅样式调整；用户上传本地图片作插画留待后续版本）
  - 此前自建预设**完全不出图**，插画区只有主题色渐变底，与内置卡并排时明显缺一块主视觉
  - 新画 `assets/personas/custom-placeholder.svg`（512×512，与内置插画同规格）：**调色板 + 画笔**，与官方的鲸鱼形态区分 —— 鲸鱼 = 官方提供的人格，调色板 = 你自己配的，语义不依赖文字即可自解释
  - 宿主 `resolvePersonaArt` 对**非内置名**返回该固定贴图；内置名仍走按名查找（缺图回退鲸鱼占位）
  - 客户端去掉 `builtin &&` 条件 ⇒ 所有卡片都渲染插画；`onError` 兜底保留（路由不可用时退化为渐变底而非破图）
  - **安全不变量保持**：非内置名分支**不用 name 拼路径**（一律返回固定文件）⇒ 路径穿越从结构上不可能。端到端实测：`../../package.json` 与 URL 编码变体均返回 2448 字节的 SVG（贴图），而非 2563 字节的 package.json
  - 内置人设**不允许**覆盖插画（随包发布、升级自动更新；覆盖会引出「如何还原内置图」的新状态）
  - 新增 2 条断言：宿主对非内置名返回贴图且不拼路径 / 客户端对所有卡片都渲染 img（不得再被 builtin 条件限制）；判断力 **4/4**：客户端改回仅内置出图 / 宿主返回 null / 自建也走按名拼路径（穿越风险）/ 贴图文件被删 —— 全部被拦
  - verify-config 110 → 112 项
- **默认贴图换为用户提供的插画**（鲸鱼剪影）
  - `assets/personas/custom-placeholder.svg`（调色板）→ `custom-placeholder.webp`（鲸鱼剪影 + 装饰元素）
  - 转换规格对齐内置插画：**1024×1024 JPEG 93.7KB → 512×512 WebP 9.5KB**（内置插画均为 512×512 WebP，31–59KB）；裁掉白边留白（内容包围盒 x 84–950 / y 137–872）、居中成正方形、四周留 12% 呼吸
  - **MIME 改为按扩展名取**，不写死：贴图格式变过一次（svg → webp），写死会让浏览器把它当 octet-stream 下载而不是渲染
  - 旧调色板 SVG 已删除（目录里不留未引用文件）；孤儿白名单同步为 .webp
  - 断言同步：常量与文件路径改为 .webp、改用 **RIFF/WEBP 魔数**校验格式（不引入图像库解析）、新增「MIME 必须按扩展名取」断言
  - 判断力 **5/5**：客户端改回仅内置出图 / 宿主返回 null / 自建也走按名拼路径（穿越风险）/ **MIME 写死为 svg** / 贴图文件被删 —— 全部被拦
  - 端到端实测：自建预设 200 + image/webp + 9496B + RIFF/WEBP；穿越尝试仍返回贴图而非 package.json
- **修掉「/soul confirm 后底栏人设名不刷新」**（用户实测）
  - 现象：set_persona + /soul confirm 后宿主已正确写盘（核对配置文件无误），但底栏「个性化已启用 · 人设名」仍显示旧值
  - 根因是**结构性缺口**：三条刷新路径（setInterval / ocus / isibilitychange）**全部注册在 SoulSettings 组件内**。底栏是常驻组件（conversation.input.left），它的数据链路却挂在设置页的生命周期上 ⇒ 设置页没挂载时无人拉数据
  - 修法：轮询**上移到 pply()**（装配层，与页面无关，注册一次全生命周期有效）；事件监听同步上移
  - loadPersonas 的「拉取 + 写 store」逻辑**下沉到 controller**（装配层与设置页共用一份实现，避免两套写 store 的代码）；设置页保留薄包装，调用点不变
  - 设置页改为只同步**暂停标记**（controller.paused）：有未保存编辑时暂停刷新，卸载时必须复位 —— 否则底栏永久停摆（本次 bug 的镜像形态）
  - 消除重复请求：装配阶段原有的 controller.loadConfig() 与全局轮询的首次 refresh() 重复，已删（首次拉取并入轮询，C2 断言依然通过）
  - 全客户端 setInterval 收敛为**唯一一处**（不会出现底栏与设置页各自轮询 ⇒ 请求翻倍）
  - 新增 **C23**（5 个场景：定时器在装配层 / focus 监听 / visibilitychange 监听 / 暂停语义 / 卸载复位）；**测试台补齐 unmount() 能力** —— 垫片原先只在依赖变化时跑清理、卸载时从不执行，导致「卸载必须复位」这类契约根本无法触发
  - 判断力 **5/5**：全局轮询被删 / 不监听 focus / 不注册 interval / paused 守卫失效 / 卸载不复位 —— 全部被拦
  - verify-client 22 → 23 项
- **人设变更确认改为宿主原生审批面板**（用户需求：不再手敲 /soul confirm，而是弹出选项框）
  - 查证结论：宿主**已内置**完整审批能力 —— 宿主侧 `dsh-user-approval`（`ApprovalService`，dsh 主包直接依赖）、客户端 `dsh-client-ui-approval`（**已在 dsh-web-app 默认依赖清单里**，自己注册了 `approval/request` 的应答者）。事件 `approval/request` 在 `API_REMOTE_FORWARDED_EVENTS` 白名单里（`mode: waterfall`）
  - **因此本插件只作为 asker 发起请求，客户端无需改一行** —— 不注册 answerer，避免与宿主应答者形成 waterfall 竞争
  - 三态映射（`approvalOutcomeOf`）：`allowed-once` → 继续落盘；`rejected` → 不落盘并如实告知；`cancelled` / `unavailable` → 归为不可用走退化
  - **退化路径保留**：`exec.agent` 缺失（宿主客户端靠 agent 解析会话归属，拿不到会放弃应答）、宿主未装审批服务、纯 TUI 无应答者 ⇒ 退化为原有的 `/soul confirm` 文本流程。删掉它会让这些场景彻底无法确认
  - 不设超时（用户决定）：用户不点就一直等，与宿主其它审批一致 —— 加超时会产生「只是没来得及点就被自动拒绝」这种难以解释的行为
  - 关键实现点：`execute(args, exec)` 接住工具执行上下文（`dsh-tools` 的调用形态是 `tool.execute(exec.arguments, exec)`，`exec` 含 `agent` / `callId` / `signal`）；服务经 `ctx.get('approval')` 可选获取
  - 行为验证 **6/6**（隔离进程）：批准 ⇒ 落盘 / 拒绝 ⇒ 不落盘 / 无审批服务 ⇒ 退化 / 无 agent ⇒ 退化 / 审批抛异常 ⇒ 退化 / 确认模式关闭 ⇒ 不经审批直接落盘
  - 判断力 **6/6**：execute 不接 exec / agent 缺失时硬发请求 / **cancelled 被当作批准** / rejected 被误当作批准 / 去掉 catch 兜底 / 退化路径被删 —— 全部被拦
  - 其中③⑥ 首轮**漏网**（判断力只有 4/6），暴露断言过弱：只钉了三态映射的片段，未逐字校验整个函数（cancelled 若返回 allowed，撤回的请求会被应用）；只钉了 `pendingPersonaProposal` 赋值，未验证退化分支真实可达（改成 `if (false)` 能悄悄删掉它）。已改为切片逐字校验
  - verify-config 112 → 113 项
- **修掉审批服务的 ctx 取错问题**（~~实测发现：审批从未真正生效~~ —— 此表述已纠正，见下方「纠正一处错误技术记录」）
  - 根因：`requestToolApproval(ctx, ...)` 传的是 `registerTools` 的**根 ctx**，而 cordis 的服务按 fiber 作用域可见 —— 根 ctx 上 `get('approval')` 返回 undefined ⇒ 每次都走 `unavailable` 退化分支，功能「看起来没生效」
  - 权威参照：`dsh-tools` 自己的 `serviceAsk` 用**持有 tools 服务的 ctx** 取 `approval`
  - 修法：调用处改传 `toolsCtx`；服务解析改为多候选（`agent.ctx`（agent-scoped，审批本就该路由到该 agent 的会话）→ `toolsCtx` 兜底），任一命中即用。已查证 `Agent` 接口确有 `readonly ctx: Context`（`dsh-agent/lib/types/runtime-types.d.ts`）
  - 断言同步：改为钉「多候选解析 + 调用处必须传 toolsCtx」，而非字面 `ctx.get('approval')`
**校验**

- `verify-config` 59 → **91 项**（新增：重置逃生口单一实现、注入失败必须留痕、诊断端点形状、两类问题分开上报、版本号不新增常量、三张双语文案表逐键对齐、`verify` 与 `verify:strict` 两条链同序且逐项带 `--strict`；本版追加「预设范围只含人设」「残留的『关于你』不参与匹配与取值」「`normalizePersonas` 剥离历史快照」「保存与应用只遍历同一份白名单」「客户端预设行摘要不读『关于你』」五项，以及**客户端复刻常量对齐**、**人设行对齐机制**、**set_persona schema 真实 DSL 校验**、**deliveryProblemText 取表方向**、**预设应用单一实现路径 + `invalid` 回报**与**命令层三处行为契约**断言）；`verify-store` 14 → **18 项**（新增 `moveAsideConfigFile` 的四条行为断言）
- **补上「客户端复刻常量 == 宿主定义」这组断言（4 条）**：浏览器模块表不允许 `client/index.mjs` import `lib/config.mjs`，所以客户端必须复刻一份枚举与字段表；这些常量旁都写着「与 lib/config.mjs 保持一致」，但那只是注释。实测证明此前**完全无人看管**：把 `FIELD_KEYS` 漏掉 `tables`、`STYLE_VALUES` 换掉一项、`REPLY_LENGTH_VALUES` 漏 `detailed`、`LANGUAGE_VALUES` 增 `jp`、乃至把标题徽标的 `VERSION` 改成 `9.9.9`，整套 `npm run verify` **依然全绿**。新断言从两端各取一次真相再比对（宿主用 import 到的真实值，客户端按源文本解析），覆盖 `STYLE_VALUES` / `TRAIT_VALUES` / `REPLY_LENGTH_VALUES` / `LANGUAGE_VALUES` / `FIELD_KEYS`（须与 `DEFAULT_CONFIG` 字段集完全相同且无重复）/ `VERSION`（须等于 `package.json`）/ 「版本常量唯一」。判断力用 **8 组破坏对照**逐一验证（上面五类漂移 + 两档 `TRAIT_VALUES` + `FIELD_KEYS` 重复字段 + 新增第二个版本常量），8/8 被拦下且报错指出具体漂移内容
- **人设行对齐机制断言（1 条 + 原有 1 条改写）**：钉住「徽标在名称列、不在操作区」「内置行有操作区空占位且必须是 `span` 而非按钮」「人设行与操作区都用网格」「两条轨道等宽固定且操作区有固定宽度」。判断力用 **5 组破坏对照**验证（徽标搬回操作区 / 空占位改成 button / 轨道退回 `auto` / 取消固定宽度 / 人设行退回 flex），5/5 被拦下。定界统一改用**括号配平**（`extractCall`）：原先的缩进定界（`\s{22}`）与真实闭合（24 空格）不符，捕获越界吞掉摘要列与操作区，把徽标挪到摘要列也能通过（变异实测）——为此新增了自检断言「名称列捕获不得含 meta/actions」，定界一旦再次失效会先在自家测试里炸出来
- **源码契约断言全面去注释化**：所有对 `index.mjs` / 链上脚本源文本的正则断言改为先 `stripComments()` 再匹配（长度保持不变的注释剥离），堵住「把真实调用注释掉、在注释里留同样字样」这类绕过（M5 类漏洞，`writeConfigFile` 与链守护两处变异实测修复前可绕过、修复后被拦）。链守护同步加严：① **链覆盖与 scripts 目录对账**（对称删掉一个脚本不再被静默放过）；② `assertCount` 必须是**被消费的结果**（`if (!assertCount(...))` 或 `skipExit(..., NOMINAL_ASSERTIONS, ...)`），返回值丢弃 / 只剩注释均不算
- **`set_persona` 输出 schema 契约断言（新增 1 条）**：结构层禁止根级 `required`、强制属性级 `required: true` 与 `changes.additionalProperties: false`；行为层在本机能解析到真实 `@deepseek-ai/dsh-tools` 时，抽出插件里真实的 schema 字面量交**真实 `defineTool`** 校验（未装 DSH 时以 `skipNote` 报告，`--strict` 下按失败处理）。此前的 196 项断言全绿而工具注册必败，正是因为全链只有 `dsh-llm` 桩、从未用真实 DSL 校验过 schema
- **修复两个校验脚本自身的失效**（它们此前的「绿」不代表验证过）：
  - `verify-nav-icon` 的浏览器发现在 Linux 分支上 push 的是**裸命令名**并用 `fs.existsSync` 判定 —— `existsSync` 不做 PATH 查找（实测 `existsSync('google-chrome')`、甚至 `existsSync('node')` 恒为 `false`），于是 ubuntu runner 上这 16 项**永远走跳过分支**，而 `ci.yml` 声称「用 runner 自带的 Chrome 真跑」。现改为绝对路径（`/usr/bin/google-chrome` 等，与 `verify-trail` 对齐）+ 按 `PATH` 各目录拼绝对路径兜底
  - `verify-compat` 是链上**唯一绕过 `assertCount`** 的脚本：`NOMINAL_ASSERTIONS` 只在 `skipExit` 里被当事实打印，通过时完全无人校验（实测把它改成 999 仍 `exit 0`）。现在逐项累加真实执行数并与声明对账（`declared = NOMINAL - skipped`，与 `verify-store` 的 inode 口径一致）；同时它的**三处内部跳过**（准入校验器不可用、校验器未拒绝废弃形态、子包未解析）此前只打印一行「– 跳过」后继续，`--strict` 也照样 `exit 0`——现全部改走 `skipNote`，strict 下判失败。判断力实测：改 999 → 被拦；构造「校验器不可用」→ 非 strict 提示 2 项未执行且 `exit 0`、`--strict` 下 `exit 1`
- 新增两个回归并入 `npm run verify`，把「改配置 → 下一轮生效」的两条通道分别钉住（上述撤回正是由它们暴露的）：
  - `verify:host`（20 项 + 3 项判断力对照）：用宿主的**真实实现**验证底座 —— 真实 `SystemPrompt` + 真实 Cordis Context 跑「改值→再装配即读到新值、改回又读到旧值」，原样切片 `SystemPromptProjection` 跑「文本变了才提交、没变不提交、清空则归一化」，外加 `preStep` / `assemble` 的源文本契约。**注意它只证明底座成立，不等于端到端一定生效**（这正是本版撤回的原因）
  - `verify:e2e`（**38 项** + 2 项判断力对照）：用**真实 `index.mjs`** + 假宿主在纯 Node 里跑通 `POST /api/soul/config` → 原子落盘 → 两条通道各拿到新文本（E4 / E8 断言 section provider 立即读到新值；E13 / E16 断言活动会话确实收到注入快照、且来源符合会话格式 v4 准入），另起一个**配置损坏场景**验证逃生口（E18–E24：如实上报、拒绝保存且不改动原文件、重置可用并回报备份、重置后免重启恢复、诊断端点可用）；另有 **E25–E30** 钉住「人设预设与『关于你』的边界」——应用**任何**预设（内置 E25 / 自建 E27）都不得改动昵称 / 职业 / 介绍，同时它声明过的人格维度必须真的写回、含输出语言（E26 是防止 E25「因为没改所以通过」的防空过护栏，E28 证明语言在预设范围内）；E29 / E30 另起一份**带着 v0.7.1 之前那套完整快照的旧配置**，验证历史残留既在读取时被迁移剥离（内存与落盘各断言一次）、也不会在应用时写回。**E31–E33** 钉住「预设含非法取值时不得静默部分应用」：预置一份 `{style:'friendly'（v0.1.x 旧名，预设库不做值迁移）, emoji:'default', customInstructions:'…'}` 与一份全非法预设，E31 断言被丢弃字段出现在 `invalid` 且合法部分确实写回、E32 断言无任何合法字段时返回 400（不再 `ok:true`）、E33 断言正常预设的 `invalid` 为空数组（防空过：判定写反则 E31 通过而这条必炸）；**E34** 断言只读端点拒绝非 GET（`POST /api/soul/prompt` 必须 405 —— 该端点此前是唯一漏判 method 的：实测 POST 也能拿到 200）。插件挂载前会在临时目录生成 `@deepseek-ai/dsh-llm` 的形状兼容桩，因此不依赖本机是否装过 DSH
  - 另有「纯外观字段既不刷新也不注入」（E10 / E10b）与「草稿预览是只读旁路」（E17）；两者都配**判断力对照**（改坏关键条件必须失败）。E25–E30 同样配了判断力对照：把身份字段加回 `PERSONA_FIELDS`（等价于回到「完整快照」）⇒ E27 必须失败；让 `normalizePersonas` 不再过滤 ⇒ E29 必须失败；把语言移出 `PERSONA_FIELDS` ⇒ E28 必须失败；而 E25 只在内置数据被改坏时才失败（精确，不误伤）
- 新增 **`verify-client`（23 项）**，把「客户端行为」补成独立一层：把**真实的 `client/index.mjs`** 原样载入纯 Node（一小撮 React 垫片 + 假 `window` / `document` / `fetch` / 定时器），跑真实的 `apply(ctx)`，再**像用户一样点按钮**，断言**用户实际会看到的那句提示**。守的是本版修过、此前只有「源文本契约」看护的四处：两类问题分开上报且 `configError` 优先（C3–C5）、保存成功带回的 `deliveryWarning` 要落到提示条（C6）、保存失败必须返回 falsy（C7）、**重置失败不得被报成成功**（C8）、重置丢弃过损坏文件时提示「已备份」且普通重置不留残余警告（C9 / C10）、保存失败不得误报「配置无变化」（C11）。**C13** 钉住输入框快捷开关的失败反馈（此前 `toggle` 不检查返回值 ⇒ 按钮外观与文案全不变，用户视角是「点了没反应」）：像用户一样点它、让 `/api/soul/config` 返回 500，断言 `data-failed="true"` 且失败原因同时出现在 `title` 与 `aria-label` 上；并含**成功路径反例**（`data-failed` 必须为 false，否则断言等于写死）。**C14** 钉住预设列表拉取失败不再永远停在「加载中...」：先像用户一样展开折叠的人设分组，再让 `/api/soul/personas` 返回 500，断言渲染出失败提示与原因、且**不再**出现「加载中...」；同样含正常加载反例。之所以需要它：源文本断言证明不了运行时走了哪条分支——把 `if (!payload)` 改成常量、或让 `resetConfig` 永不返回 `undefined`，源码看起来依然正确
- `scripts/lib/skip-report.mjs` 新增 `skipNote`：区分「**整个脚本**跳过」（`skipExit`，直接结束进程）与「**脚本内某一项**跳过」（`skipNote`，其余断言照跑、该项不计入声明数、`--strict` 下判失败），用于 `verify-store` 的 inode 探测（各平台上 `stat.ino` 的可用性不同，不该让整脚本陪葬）；`assertCount` 覆盖到 `verify-config` / `verify-store` / `verify-client`，三条链上的脚本现在都自校验断言数
- `verify-config` 新增一条**加严的链断言**：逐个读链上脚本的源文本，要求它**真正 `import` 了 `./lib/skip-report.mjs`**（只在注释里出现不算）、**把断言数交给了 skip-report**（`assertCount` 精确校验，或 `NOMINAL_ASSERTIONS` 供 `skipExit` 报告）、且**不得自己解析 `--strict`**（否则两处判定会漂移）。三条都是「判断力对照」逼出来的——注释替身与装饰性 `--strict` 都曾真的骗过更宽松的写法；`npm run verify` 因此从 7 → **8 个脚本**
- 新增 `LICENSE`（MIT），补 `homepage` / `bugs`；发布包 19 → **21 个文件**（新增 `LICENSE` 与 `scripts/verify-client.mjs`）
- 新增 **CI**：`.github/workflows/ci.yml` 在 push / PR 时跑 `npm run verify`，并单独一步报告 runner 上是否有 Chrome（渲染层两套在 ubuntu runner 上是真跑，不像本机沙箱里恒跳过）。它**不装依赖**——仓库只有 `pnpm-lock.yaml`，`npm ci` 必失败，而校验链本身零依赖。同时把 `npm run verify` 加为 `publish.yml` 的**发布门槛**（发布不可逆、同版本号不能重发，宁可多花一分钟）

### v0.7.0（2026-10-08）

**新增**
- 特质新增**表格**维度（`tables`）：`default`（默认，不额外约束）、`more`（增强，呈现对比、多字段或结构化信息时优先使用表格）、`less`（减弱，避免表格、改用列表或段落）。与「标题和列表」「表情符号」同档，设置页下拉 / `/soul set` / `set_persona` 工具 / 人设预设四处入口齐备
- 新增**回复长度偏好**（`replyLength`）：`concise`（简洁，只讲要点、不展开）、`normal`（适中，不额外约束，**默认**）、`detailed`（详尽，充分展开背景、步骤与推理）
- 两个维度均进入 `PERSONA_FIELDS`，因此人设预设会一并保存与还原；`/soul show` 的特质行也一并展示
- **插件图标**：新增 `assets/icon.svg` 并在 `package.json` 声明 `icon` 字段，插件管理列表与侧栏入口不再显示默认插图
  - 图形沿用插件自身的视觉语汇：一枚「灵魂火花」（四芒星，上浅下深渐变）加一段绕行约 250° 的光轨（尾端渐隐），与输入框光轨同色系（`#679EFE`）
  - 36×36 viewBox，与 DSH 自带插画同尺寸；两处渐变让图形在浅色 / 深色主题下都保留体积感，不会塌成一块
  - 宿主一侧由 `dsh-app-boot` 的 `readPluginMeta` / `iconOf` 消费，规则比想象中严格：只接受**相对路径**（绝对路径、Windows 盘符、任何带 scheme 的 URL 一律报错），realpath 解析后必须仍在声明它的目录内，扩展名限 SVG / PNG / JPEG / WebP，体积不超过 256 KiB，最终**内联为 `data:` URL** 交给客户端。正因如此图标里的渐变 / 引用必须自足，不能依赖外部资源
  - 图标解析失败只丢图标，用 `package.json` 的 `name` / `description` 兜底，不会导致插件装载失败——所以「图标没生效」是一类不会报错的静默失败
  - `assets/` 已加入 `files` 白名单（发布包 11 → 12 个文件）；漏加会表现为「仓库里有、装完没有」
- **设置导航图标**：设置面板左侧「个性化」那一项不再显示 DSH 给未知 section 兜底的齿轮，改用与插件图标同一套几何的图形
  - 为什么不是原生能力：设置导航的图标由壳层 `ui-settings-general` 的 `navIcon(id)` 硬编码——只认 `account` / `models` / `agent-presets` / `plugins` / `archived-sessions` 五个 id，**其余一律回退成设置齿轮**；而 `settings.section` 槽位的选项只有 `id` / `order` / `label`，插件无从声明自己的图标。所以只能走 DOM 替换（旧版用同一机制画了一颗描边五角星）
  - 替换时**只改宿主 `<svg>` 的内容与 viewBox，不换节点**：宿主的 `className`（`…navIcon{flex:none}`）、`width` / `height`（`size=16`）与 `aria-hidden` 因此原样生效，不必自己复刻一套尺寸规则；React 重建按钮后标记消失，MutationObserver 会重新画一次
  - **图形与插件图标同源，颜色则跟随邻居**：两种图标共用同一条光轨与火花路径（与 `assets/icon.svg` 逐字同源），但插件图标是彩色渐变，而设置导航那一排图标全是 `currentColor` 单色线描。导航图标因此也只取 `currentColor`——与兄弟栏目统一，且自动跟随主题、选中态与禁用态，不必自己判断暗色模式
  - 线宽同样按**显示后的像素**对齐：宿主图标是 16 网格 + 1.3 线宽，我们的窗口是 28.4 单位显示成 16px（缩放 0.5634），故取 2.3（显示后 ≈ 1.3px）。照搬 `icon.svg` 的 2.8 会比邻居粗一圈
  - 显示窗口从 `0 0 36 36` 收紧为 `3.8 3.8 28.4 28.4`（同中心 (18,18)）：宿主图标在 16px 下墨迹跨度 14.25px（占 89%），沿用 36 网格会让这个小图标显得又小又轻。窗口值是**量出来的**——把两种图标按同一尺寸渲染到 canvas 逐像素统计，不是估的
  - 宿主 `<svg>` 上挂着 `fill="none"` 与 `stroke-width="1.3"`，二者会向下继承，因此光轨与火花各自写全 `fill` / `stroke` / `stroke-width`——否则火花会被 `fill:none` 清空、光轨线宽被缩到 1.3
  - 另加一道兜底：宿主若哪天不再给 `width` / `height`（改由 CSS 控制尺寸），我们补 16——否则 `<svg>` 会退回 300×150 的默认尺寸，把导航栏撑坏
- **内置人设预设**：新增 `lib/personas.mjs`，随插件提供 6 个人设——苏格拉底式提问者、极简主义者、资深架构师、教学型讲解者、严格代码审阅者、头脑风暴伙伴
  - **只声明要覆盖的字段**：预设是「部分覆盖」语义，应用时只写它声明过的键。内置预设一律省略 `nickname` / `occupation` / `bio`（那是「关于你」的用户资料，预设去写它们等于把用户的昵称职业清空）与 `language`（输出语言属于用户偏好，写死会让另一种语言的用户被强行切回）
  - 人格差异主要靠 `customInstructions` 承载：枚举字段只能表达「更啰嗦 / 更简洁」这类粗粒度倾向，所以 6 个人设都带一段行为规则文本，写法上只描述**行为**（先问什么、先给什么、按什么顺序展开），不与风格档位的文案重复
  - **内置预设不落盘**：只存在于代码里，磁盘 `soul-config.json` 的 `personas` 字段仅存用户自建预设。好处是升级时内置内容自动更新（不会被用户的旧副本覆盖）、无法被删除或篡改、配置文件保持干净。写路径（保存 / 删除，HTTP 路由与 `/soul` 命令共 4 处）对内置名一律拒绝，读取路径（列表 / 使用 / ★ 判定）统一走 `mergePersonas` 合并视图
  - 名称冲突规则是**内置优先**：磁盘上若残留同名条目（手改文件或历史数据）会被内置内容遮蔽，不变量是「内置名永远指向内置内容」
  - 匹配语义随之修正为「只比较预设声明过的字段」：原实现按 `PERSONA_FIELDS` 全字段相等判定 ★，对省略字段的内置预设会**永远匹配不上**。判定逻辑下沉为纯模块的 `personaMatches`，宿主与回归共用同一份实现，避免两套逻辑漂移
  - 已知取舍：内置人设名是中文，英文界面下仍显示中文名。不做双语名是为了保持「一个预设一个名字」的简单语义（双语名会让同名判定与去重复杂化）
- **预设行摘要扩展**：原来只显示「风格 · 昵称」，现在额外列出所有**偏离默认值**的维度（回复长度 / 标题和列表 / 表情符号 / 表格 / 输出语言），例如「高效干练 · 简洁 · 少列表 · 少表情 · 少用表格」。只显示差异项是刻意的——把 10 个字段全列出来，每行都是一长串「默认 / 适中」，反而看不出两个预设差在哪
- 内置预设行以「内置」标记占据删除按钮的位置（后端同样拒绝删除），行宽不会因此跳动；列表排序为内置在前、用户自建在后
- **提示词预览支持未保存的编辑**：折叠区原来只能看已保存配置编译出的提示词，现在表单一有改动就改为在保存前编译**草稿**——标题随之变成「保存后将生效的提示词」，边改边看（停止输入 400ms 后自动重编译）
  - 新增 `POST /api/soul/prompt/preview`：以已保存配置为底，用请求体中**通过 `sanitizeConfig` 校验**的字段覆盖后编译；不落盘、不注入，是纯只读旁路。与保存路径共用同一套校验，非法字段既不参与预览也不落盘，并通过 `invalid` 回报给客户端——避免「预览悄悄沿用旧值」这类看不出原因的偏差（v0.1.x 的旧实现是直接展开未校验的请求体，本次一并修正）
  - 预览刷新收敛为**单一入口**（effect 驱动），保存 / 重置 / 应用预设后自动跟进——原先三个处理器各调一次，既重复请求又用**过期闭包**：保存后 `dirty` 已变 false，闭包仍是 true，会把刚保存的状态标成「未保存」
  - 新增 `PROMPT_FIELD_KEYS`（真正参与 `compilePrompt` 的字段子集）：改光轨颜色等纯外观字段不会触发重新预览，也不会把预览误标成草稿

**兼容性**
- **现有用户零行为变化**：`tables=default` 与 `replyLength=normal` 在提示词文案表中**没有对应键**，`buildBehavior` 仅在命中时才 `push`，因此不会输出任何文本。实测「不含这两个字段」与「两字段取默认档」编译出的 system prompt **逐字节相同**，提示词长度与内容都不变
- 旧配置文件（无这两个字段）由 `migrateConfig` 自动补齐默认值；两字段的脏数据（非法枚举 / 非字符串）同样回退默认值，不会让插件拒绝启动

**验证**
- `verify-config` 新增 7 项（默认值 / 合法值通过 / 非法枚举拒绝 / 脏数据回退 / `PERSONA_FIELDS` 覆盖 / 提示词文案结构 / 默认档无文案），总数 24 → **31 项**
- 其中「提示词文案结构」直接读 `index.mjs` 源文本按缩进切片，断言 `tables` 与 `replyLength` 的文案块**恰好 2 个**（zh / en），且 `default` / `normal` **不得出现**在文案表中——把「默认档零行为变更」这个不变量固化成了回归项，同时该断言的判断力已用「注入假键后必须失败」双向验证
- 图标部分另加 7 项清单契约（路径形态 / 目录逃逸 / 扩展名白名单 / 体积上限 / `files` 白名单覆盖 / SVG 命名空间与方形 viewBox / 无脚本·位图·外部引用 / 渐变引用可解析），总数 31 → **38 项**。其中「路径形态」「目录逃逸」「体积上限」「扩展名」四条是按宿主 `iconOf` 的实际判据对齐的，不是自拟标准
- 上述图标断言的判断力用 13 组对照验证：只改坏一个条件（指向不存在的文件、指向包外、绝对路径、目录不在白名单、删掉 `icon` 字段、去掉 `xmlns`、去掉 `viewBox`、viewBox 非正方形、内嵌 `<script>`、内嵌 `<image>`、引用外部资源、渐变引用未定义的 id）时**必须失败**，未改动时必须通过——13/13 符合预期
- 另用宿主自己的 `readPluginMeta('dsh-soul', <profile 目录>)` 做端到端实证：本机桌面 profile 以符号链接直连源码，因此读到的就是本仓库的清单，返回 `{ title, description, icon }` 且 `icon` 为 `data:image/svg+xml;base64,…`（解码 1270 字节，与源文件逐字节相同）；作为对照，web profile 里那份 0.6.2 旧副本（无 `icon` 字段）同一调用只返回 `{ title, description }`——说明上面那次成功确实来自本次新增的字段
- 新增 `scripts/verify-nav-icon.mjs`（`npm run verify:nav-icon`，已并入 `npm run verify`）：在复刻的导航按钮（含宿主生成的齿轮 `<svg>`）上跑**真实绘制代码**，共 **16 项**断言——替换前是宿主齿轮、替换后仍是同一个节点、宿主属性与继承属性未被破坏、显示窗口与 `icon.svg` 同心且不放大、图形占比与宿主同量级（实测 0.926）、宿主未给宽高时补默认尺寸、内容是两条 `path` 且**没有** defs / 渐变、两条 `d` 与 `icon.svg` 逐字一致、颜色（含计算值）等于按钮文字色（换个文字色会跟着变，证明没写死色值）、光轨**计算**线宽为 2.3px 而非继承的 1.3px、换算到 16px 显示后与邻居等粗、火花为纯填充、包围盒非空、仍是 16×16
- 上述断言的判断力用 6 个变体自检（viewBox 退回宿主 16 网格 / 光轨不写线宽 / 火花不关描边 / 路径换成别的图形 / 光轨改回渐变引用 / 火花写死品牌色）——每个都必须被对应那条断言判出，未改坏时必须通过。其中「光轨不写线宽」实测报出 `计算线宽=1.3px（继承未被覆盖）`，正是最容易被忽略的那个陷阱；「火花写死品牌色」报出 `火花颜色 rgb(103,158,254) ≠ 按钮文字色 rgb(26,26,26)`
- **内置人设与契约一致性**部分再增 16 项，`verify-config` 总数 38 → **54 项**：内置人设只声明 `PERSONA_FIELDS` 内的键、不含用户自有信息与输出语言、枚举与文本长度合法、都能通过 `sanitizeConfig`；`mergePersonas` 的内置优先与 `builtin` 标记；`resolvePersona` / `isBuiltinPersona` 的判定与优先级；**「应用内置预设后必须命中它自己」的 ★ 闭环**（这条是「预设能用」的最小闭环：应用 → 表单回读 → 列表应显示 ★）；部分覆盖语义的四种情形（未应用时不匹配、已声明字段变化即失配、未声明字段变化仍匹配、无声明字段的条目不匹配）；以及五项前后端契约——客户端摘要默认值表与宿主 `DEFAULT_CONFIG` **逐项一致**（漂移会让摘要显示相反的结果）、摘要覆盖的字段集合固定、12 个新增文案键在 zh / en 各一份、内置行不渲染删除按钮、服务端内置名拒绝点**恰好 4 处**且匹配逻辑只有一份实现
- 上述 16 项的判断力用 13 组破坏对照逐一验证（预设混入 `nickname` / 预设声明 `language` / 枚举取值非法 / merge 不再让内置优先 / 匹配从 `every` 退化为 `some` / 少一处内置名拒绝点 / ★ 判定改走别的函数 / 恢复本地重复实现 / 摘要默认值表漂移 / 摘要字段集合被改 / 内置标记不渲染 / 删除按钮失去 `builtin` 约束 / 缺一个文案键）——每组都必须被对应断言判出，未破坏时必须通过，实测 **13/13**。做法是把每个变体制成一次性破坏（同一次 bash 调用内「改坏 → 独立 node 进程跑 → 立即恢复」，借新进程天然绕开 ESM 缓存），跑完核对工作区回到干净状态
- 草稿预览部分再加 5 项，`verify-config` 总数 54 → **59 项**：草稿端点复用保存路径的校验与编译且不落盘不注入、客户端「参与编译的字段」与宿主 `compilePrompt` 实际读取的字段集合**相等**（这条是防漂移的关键——以后给编译器加字段却忘了同步客户端会立刻失败）、草稿分支的判定来源、预览刷新入口唯一、新增文案键中英各一份
- 上述 5 项的判断力用 6 组破坏对照验证，6/6 符合预期。其中一条第一次**没写严**：只断言了表达式里出现 `asDraft`，把它写死成常量也能「看起来正确」，补强到钉住判定来源后才判得出来
- 另用 mini-React 垫片**离线挂载真实的 `SoulSettings` 组件**（不是复刻片段）+ 桩 fetch 验证行为：无编辑时请求 `GET /api/soul/prompt`、标题为「当前生效提示词」；一有编辑就请求 `POST /api/soul/prompt/preview`、标题为「保存后将生效的提示词」且摘要含「未保存」——13 项断言全过，并截图确认渲染无误

### v0.6.2（2026-10-04）

**修复**
- **会话注入在 DSH 会话格式 v4 下每轮失败**：修复 [#1](https://github.com/Aliuyanfeng/dsh-soul/issues/1)（报告者 [@Tony-tjsn](https://github.com/Tony-tjsn)，环境 dsh 0.1.7-rc.2 + dsh-soul 0.6.0）。任意会话里发任意内容都立刻失败，界面显示「本轮运行失败 / format v4 message requires a producer-owned source kind」，会话日志里 `turn/start` 之后再无任何事件——失败发生在 step 开始之前
  - 根因：DSH 0.1.7 把会话格式升到 v4，**废弃了共享的 `kind: 'plugin'` + `plugin` 字段组合**，改为要求每个生产者声明自持 kind 并显式拒绝字面量 `'plugin'`。dsh-soul 的注入消息发往**所有活动会话**、并在下一次 step 被读取，因此每一轮都命中，整轮直接失败
  - 修复：新增 `lib/injection.mjs`，注入来源统一由 `createInjectionSource()` 构造——`kind: 'plugin:dsh-soul'` + `form: 'snapshot'` + 命名区块 `soul:persona`，且**不再携带 `plugin` 字段**（v4 迁移会主动丢弃它，保留只会在日志里留下一份易混淆的重复归属）
  - kind 取 `plugin:dsh-soul` 而非裸名：与 DSH 自带 v3→v4 迁移对第三方插件生成的 `plugin:${plugin}` 保持同一形态，使升级前后的历史事件与新增事件归属同一生产者，而不是在同一会话里出现两个身份
  - 回归验证：`verify-compat.mjs` 新增「注入来源契约」检查——用生产代码同一个构造函数取来源，交给**实际安装的** `@deepseek-ai/dsh-session-format-v3-to-v4` 准入校验器判定，并用本机 `dsh-llm` 的 `createUserMessage` 真实构造注入消息（而不是只测形状字面量）；判定前先确认该校验器确实会拒绝已废弃形态，否则本次判定没有判断力
  - issue 中「补 `engines.dsh` 字段」的建议未采纳：DSH 的装载前判定只读 `peerDependencies`（`@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility()`，`engines` 字段完全不参与），兼容范围写在 peer 上才生效，见下方「与 DSH 0.2.x 的兼容性声明」
- **输入框卡片高度无界增长（composer 尺寸正反馈）**：修复 [#2](https://github.com/Aliuyanfeng/dsh-soul/issues/2)。开启光轨后，长对话中 `[data-composer-card]` 的高度会单调增长（报告者实测 87 720px → 312 712px → 503 361px），聊天区出现巨大空白、Agent 回复被顶出视口；关闭开关即恢复
  - 根因：环是「写在宿主内部、尺寸随宿主变化」的绝对定位元素。一旦类规则里的 `position:absolute` 未生效（被第三方皮肤 / 主题更具体的选择器覆盖，或样式表未加载），环就退回常规流、成为卡片 flex 列的一个子项，而它的高度由 `viewBox` 宽高比反推 ≈ 卡片自身高度，于是闭合成环：卡片变高 → `ResizeObserver` → 按新尺寸改写 SVG → 元素再变高 → 卡片再变高
  - 复现（离线隔离环境，DSH 真实 InputBar CSS + DSH 真实卡片 DOM）：**仅移除该几何规则，60 次尺寸同步就把 134px 的卡片撑到 9 202px**（`syncNoop 0/60`）；样式齐全时同一实验 60/60 次同步均为空操作——这解释了为何问题只在特定环境出现
  - 修复分三层，任一层单独即足以阻断：
    1. **挂载点改为卡片内那个 `position:absolute;height:0` 的 overlay 锚点**——锚点高度写死为 0，环即使在极端情况下退回常规流也撑不动卡片（实测：用 `!important` 把几何强制改回 `position:static` + `contain:none` 后，卡片仍 60/60 次同步不变）
    2. **关键几何全部内联**（`position` / `left` / `top` / `width` / `height` / `contain` / `overflow`）：内联样式只可能被 `!important` 击败，而单类选择器会被任何更具体的选择器击败
    3. **`contain:strict` + 墨迹收进自身盒内**（外盒每边外扩 2px，`stroke` 中心线仍压在宿主边框盒上）：尺寸、布局、绘制与外部彻底隔离，不再需要 `overflow:visible`
  - 附带加固
    - 尺寸同步改用边框盒（`offsetWidth` / `offsetHeight`，原为 `clientWidth` / `clientHeight`），环与卡片**边框盒**逐像素对齐（实测描边中心线与卡片边框盒四边偏差均为 0.0px）
    - 显隐改由**内联 `display`** 控制（原仅依赖样式表），样式表被覆盖时不会把环留在页面上
    - 新增两道熔断：卡片尺寸超过 20 000px、或首帧自检发现 `position` 被第三方样式表改掉，均停用光轨并 `console.warn` 留下线索——不再继续撑大布局，也不再画出巨大错位的图形
  - 设置页实时示例同样受益：环挂到示例内的零高度锚点（`.soul-trail-anchor`，与 DSH composer 的 `.overlayAnchor` 同形态），并与示例**边框盒**对齐（此前画在 `padding` 内侧 16px 处，与边框不重合）
  - 挂载点解析统一：`resolveTrailMountPoint` 新增「anchor 本身就是卡片直接子元素」这一落点，示例与线上从此共用同一条解析路径；此前示例靠直接传参挂到锚点、线上走解析函数，两条路径并存，且该函数对示例结构返回的是宿主本身

**新增**
- `scripts/verify-trail.mjs`：输入框光轨的**离线回归**（`npm run verify:trail`）。把 `client/index.mjs` 里那段纯 DOM 渲染层原样抽出、注入静态页，在无头浏览器里跑一组确定性模型——正常条件必须空操作且与宿主边框盒逐像素对齐；几何被 `!important` 打回常规流后必须不撑大卡片（熔断 + 零高锚点各测一次）；把环挂到卡片本身时必须复现出正反馈（作为「本实验有判断力」的对照，实测 272px → 8 912px，×32.76）；尺寸熔断；三种挂载点解析落点。抽取按标记切片并**断言补丁生效**，代码结构一变就报错退出，不会悄悄退化成永不失败的检查。需要 Chrome / Edge（可用 `CHROME_PATH` 或 `--chrome` 指定），起不来时优雅跳过（退出码 0）；另支持 `--emit` / `--dump` 两段式，便于在无法由脚本启动浏览器的受限环境里跑
- `npm run verify` 现在串联三套校验（配置层 / DSH 兼容性 / 光轨回归）；单独运行用 `npm run verify:trail`

### v0.6.1（2026-10-04）

**修复**
- **与 DSH 0.2.x 的兼容性声明**：`peerDependencies` 由 `^0.1.x` 放宽为覆盖 0.1 / 0.2 两条线，修复在 DSH 0.2.0-rc.2 及以上被拒绝装载的问题（插件管理器报「dsh-soul@0.6.0 与 DSH 0.2.0-rc.2 不兼容（要求 @deepseek-ai/dsh-llm ^0.1.1-rc.2, @deepseek-ai/dsh-tools ^0.1.0-rc.6）」）
  - 根因：DSH 以 `semver.satisfies(运行时版本, peer范围, { includePrerelease: true })` 判定，被比较的一方是 **DSH 运行时版本**而非插件实际 import 到的包版本；`^0.1.1-rc.2` 的隐含上界是 `<0.2.0-0`，因此挡住了整条 0.2.x 线
  - 新范围：`@deepseek-ai/dsh-llm` `>=0.1.1-rc.2 <0.3.0-0`、`@deepseek-ai/dsh-tools` `>=0.1.0-rc.6 <0.3.0-0`——覆盖 0.1.x 与 0.2.x 全部 prerelease
  - `@deepseek-ai/cordis` 由 `^4.0.1` 放宽为 `^4.0.1 || ^4.0.5-alpha.1`（DSH 不校验该 peer，改动只为声明准确）
  - **插件代码无需改动**：`createUserMessage`（dsh-llm）、`defineTool` 与 `TOOL_RUNTIME_SCHEDULER`（dsh-tools）、`SessionSnapshot.running`、以及 `conversation.input.left` / `conversation.input.overlay` / `settings.section` 三个槽位在新版 DSH 中均已逐项核实存在

**新增**
- `scripts/verify-compat.mjs`：DSH 兼容性自检脚本。自动定位本机 DSH 运行时，复现 DSH 的判定规则（能取到宿主时直接调用其导出的 `evaluatePluginCompatibility`），并额外抽查运行时符号与客户端 `inject` 包是否仍在；不兼容时以退出码 1 失败。支持 `--dsh <目录>` 与 `--runtime <版本>`，无法定位运行时则跳过
- `npm run verify` 串联配置层与兼容性两套校验；单独运行用 `npm run verify:compat`（v0.6.2 起又并入了光轨回归）

### v0.6.0（2026-09-20）

**新增**
- 输入框光轨：Agent 回复中时，输入框（composer）边框显示沿边循环流动的光轨
  - 触发条件：当前会话 `running === true`（DSH `SessionSnapshot.running`）且 `trailEnabled === true`
  - 实现：注册到 `conversation.input.overlay` 槽位，在输入框卡片（`[data-composer-card]`）上挂一层 SVG 圆角矩形；`pathLength` 归一化 + `stroke-dashoffset` 线性动画，按弧长匀速推进（旋转 `conic-gradient` 角速度恒定但周长线速度不均，故不采用）
  - 渐隐拖尾：8 层等长 dash 依次错位叠加、透明度递减——头部最亮、向后渐隐；各层共用同一时长，整体仍严格匀速
  - 与边框重合：`stroke` 中心线落在卡片边框盒边缘，且光轨开启时把宿主自身细边框置为透明（覆盖 `--dsw-elevation-stroke-color`），边界上只保留一条线
  - 可配置：颜色（预设色板 / 取色器 / 十六进制，默认 `#679EFE`）、流动速度（`slow` / `normal` / `fast`，默认 `slow`，对应 4.8s / 3.6s / 2.4s）、光带粗细（`thin` / `normal` / `thick`，默认 `thin`，对应 1.5 / 2.5 / 4 px）
  - 设置页「Agent 工具」分组内置实时效果示例，随颜色 / 速度 / 粗细联动
  - 尺寸同步：`ResizeObserver` 跟随输入框高度变化，不随内容增高变形；`prefers-reduced-motion` 下停用动画
  - 无障碍：光轨为纯装饰层，`pointer-events: none` + `aria-hidden`，不参与交互与读屏
- 新增配置项 `trailEnabled` / `trailColor` / `trailSpeed` / `trailWidth`；`/soul show` 展示光轨状态，`/soul set` 支持写入（布尔字段接受 true / false / on / off / 1 / 0 / yes / no）

**变更**
- 设置页折叠面板：标题行改为始终带底色（`--dsw-alias-interactive-bg-active`，悬停时加深一档），并与内容区之间保留 1px 分隔线；展开时标题行下沿改直角，形成清晰的水平交界。原因是浅色主题下 `bg-layer-1/2/3` 全为纯白，标题与内容同为一片白、展开后分不清哪块是标题
- `commitConfig` 返回值新增 `promptChanged`：`changed` 仍为全部实际变更（用于「已保存 / 无变化」判断与前端 dirty），`promptChanged` 为其中影响 Agent 行为的子集；光轨等纯外观字段只更新配置，不再刷新系统提示词、不再向活动会话注入快照
- 设置页保存失败（如颜色格式非法被服务端拒绝）改为提示「保存失败」，不再误报「配置无变化」
- 颜色归一化为大写（`#RRGGBB`），与默认值 `#679EFE` 及调色板取值一致，保证变更比对稳定

**测试**
- `scripts/verify-config.mjs` 新增光轨字段用例（默认值、大写归一化、非法颜色 / 枚举拒绝、迁移脏数据回退）

### v0.5.0（2026-09-02）

**修复**
- 暗色主题下「特质」等 `<select>` 原生下拉弹层白底白字（除选中项外选项不可读）：利用宿主主题呈现器投影的 `body[data-ds-dark-theme]` 暗色标志，以纯 CSS 属性选择器把 `color-scheme` 应用到设置栏目容器与 `select`（原生弹层、滚动条随主题切换，无需 JS 监听）；选项文字用主题变量 `--dsw-alias-label-primary` 着色（不再给 option 设 `background-color`，避免在 Chromium 上让弹层画布脱离 `color-scheme` 控制）
- 顺带修正在客户端 CSS 中误用的几个 DSW 主题变量名：`--dsw-alias-bg-l1`（实际应为 `--dsw-alias-bg-layer-1`，导致设置栏、select/textarea/input 关闭态、提示词面板背景在暗色下退化为 UA 默认色）、以及 `.soul-error` / `.soul-persona-danger` / `:focus` 中的若干杜撰 token（`bg-danger` / `border-danger` / `label-danger` / `border-focus` / `border-focus-alpha`），改为已核实的 `--dsw-alias-bg-layer-1` / `--dsw-alias-label-error` / `--dsw-alias-brand-primary`（外环用 `color-mix` 叠 25% 透明）

**新增**
- 人设预设：多套命名人设一键切换，覆盖昵称/职业/介绍/回复风格/特质/输出语言/自定义指令 8 个字段（`enabled` 全局开关不进入预设）
  - 斜杠命令：`/soul save <名称>`、`/soul use <名称>`、`/soul list`（✔ 标记当前匹配项）、`/soul del <名称>`（`delete` / `rm` 别名）
  - HTTP API：`GET /api/soul/personas`、`POST /api/soul/personas/save|use|delete`（名称 1-30 字符，拒绝保留键防原型污染）
  - 持久化于 `soul-config.json` 的 `personas` 字段；预设库增删改不触发会话注入；`/soul reset` 与「重置默认」保留预设库
- `/soul set`：键值方式修改配置项（如 `/soul set style=humorous language=en`、`/soul set enabled=true`；不含 `=` 的 token 追加到上一个值，支持含空格的文本值）
- `set_persona` 确认模式：新增配置项 `requireToolConfirmation`——开启后 Agent 的人设修改返回待确认提议（工具输出新增 `pending` 字段）而不落盘，用户以 `/soul confirm` 应用、`/soul reject` 拒绝；`/soul show` 显示确认模式状态、预设数量与待确认提示
- `readJsonBody` 请求体读取统一助手（413 / 400 语义）复用于全部 POST 端点；`verify-config.mjs` 新增人设预设与确认模式用例

### v0.4.0（2026-09-02）

**新增**
- 变更检测：写队列统一 diff 出 `changed` 字段列表，配置无实际变化时跳过系统提示词刷新与 `agent.inject()`——反复保存不再向会话堆积注入快照消息；`POST /api/soul/config` 响应新增 `changed` 字段
- 设置页「查看当前生效提示词」：只读展示当前已保存配置编译出的 system prompt 与字符数，保存后自动刷新（v0.2.0 移除的预览能力以只读形式回归）
- 设置页 dirty 检测：表单与已存配置逐字段比对，无改动时禁用「保存」按钮并显示未保存提示；保存 toast 区分「已保存 / 配置无变化」
- 设置页文案中英双语：全部 UI 文案改由宿主 locale 词典渲染（随界面语言切换），导航 label 同步本地化，图标替换按双语 label 匹配
- 提示词随输出语言本地化：`compilePrompt` 与会话注入消息、`set_persona` 返回文案按 `config.language` 使用中英两套文案表（`PROMPT_TEXT`），英文配置下 system prompt 为纯英文描述

**变更**
- 清理三层架构死代码：移除从未被引用的 `IdentityLayer.roles` / `BehaviorLayer.rules` / `StyleLayer.templates`，提示词构建重构为 `PROMPT_TEXT` + `buildUserProfile` / `buildBehavior` / `compilePrompt`；中文配置下编译结果与旧版逐字一致
- `commitConfig` 返回 `{ config, changed }`；`soulConfig.updateConfig` / `resetConfig` 服务返回值保持为配置对象

### v0.3.3（2026-09-02）

**修复**
- 配置写入输入校验：新增 `lib/config.mjs` 配置层纯函数模块，`sanitizeConfig` 提供字段白名单 + 类型断言 + 长度上限 + 枚举校验，HTTP 保存、`/soul` 命令、`set_persona` 工具与 `soulConfig` 服务共用——未知字段不再落盘；长度上限为昵称/职业 50、介绍 500、自定义指令 2000 字符，超限整单拒绝且不静默截断，防止超长文本撑爆 system prompt、缩小提示词注入面
- `POST /api/soul/config`：JSON 解析失败由 500 改为 400（附字段级 `errors` 明细）；新增 64 KB 请求体大小上限，超限返回 413
- 并发写竞态：所有配置写入路径统一进入进程内写队列串行「读—改—写」，HTTP 保存、`/soul` 命令、`set_persona` 并发执行时不再互相覆盖丢更新；`/soul enable|disable` 不再直接改写内存缓存对象，写盘失败时缓存与磁盘保持一致
- Web UI：修复设置导航图标替换的防抖失效（MutationObserver 回调未把新计时器赋回 `timer`，导致每次 DOM 变化都调度一次 sync）

**变更**
- `set_persona`：非法枚举值由静默忽略改为显式返回错误（模型可自行纠正）；文本字段统一 trim 首尾空白
- `soulConfig.updateConfig` / `resetConfig` 服务同样走校验与写队列
- 新增 `scripts/verify-config.mjs`（`npm run verify`）覆盖配置迁移与输入校验逻辑；`package.json` `files` 补充 `lib` / `scripts`

### v0.3.2（2026-09-01）

**变更**
- `package.json` 新增 `keywords` 字段（`dsh` / `dsh-plugin` / `deepseek` / `deepseek-harness` / `personalization` / `persona` / `system-prompt` / `customization` / `ai-agent` / `ai-assistant`），便于 npm 与 awesome-dsh-plugin 检索

### v0.3.1（2026-09-01）

**变更**
- `@deepseek-ai/dsh-tools` 由 `dependencies` 调整为 `peerDependencies`，对齐 awesome-dsh-plugin 收录要求；运行时仍按宿主版本动态 import + 守卫加载，缺失或不兼容时跳过 `set_persona` 工具注册，其余功能不受影响

**文档**
- README / README_EN 新增「截图」章节（设置页 + `/soul` 命令，共 4 张），托管于 `screenshots/`

### v0.3.0（2026-09-01）

> v0.2.0 曾规划但未发布，版本号直接跳至此。

**新增**
- `set_persona` 工具：Agent 在对话中直接调整 `nickname` / `occupation` / `bio` / `style` / `headingLists` / `emoji` / `language` / `customInstructions`
- 「关于你」：`occupation`、`bio` 编译进提示词，Agent 结合你的背景作答
- 特质微调：`headingLists`、`emoji` 各三档（默认 / 增强 / 减弱），与回复风格和语调叠加
- 输出语言进提示词：切换语言后 Agent 回复语言随之生效
- `/soul` 命令输出跟随配置 `language`，中英文案
- 设置页分组改版（关于你 / 特质小标题）与字段 ⓘ 提示图标

**变更**
- 回复风格和语调合并为单一选项：`professional` / `casual` / `humorous` / `roast` / `efficient`；旧 `style`+`tone` 配置自动迁移
- 发布流程改为 GitHub Release 触发（tag 由 GitHub 在发布时自动创建），新增同版本幂等守卫

**修复**
- 用户背景被模型误认为自身身份：「关于你」拆分为独立 `[用户背景]` 块，提示这是用户本人的信息
- 注入快照说明补全（含特质与输出语言）
- `/soul` 设置昵称保留原始大小写
- 提示图标 tooltip：白底 + 右展开 + 高层级，避免被左侧导航遮挡

**移除**
- 提示词预览功能、人设预设功能、示例指令模板；废弃字段 `tone` / `presets` / `examples` 加载时自动清理

### v0.1.1（2026-08-29）

**修复**
- 关闭个性化后旧人设残留：移除「空提示词直接 return」分支，改为注入显式关闭指令

### v0.1.0（2026-08-29）

首个发布版本，已包含「功能」中的全部能力。仓库 git 历史晚于该版本发布日，无代码记录。
