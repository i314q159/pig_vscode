# PiG 待办

> 规则：完成一项就把 `[ ]` 改成 `[x]`；排查中发现的新 bug 追加到「发现的问题」里。

## VS Code 插件端

- [x] 修复 `/`、`@` 后上下选择后按 Enter 选中失效（Enter 直接发送原文本）
- [x] 检查 VS Code 插件市场构建只包含 VS Code 插件

## 发现的问题

- [x] `src/webview/main.ts`：`@` 搜索是 120ms 防抖的，结果回来前按 Enter 会走 `submit()` 把原文发出去；`/` 无匹配项时也会直接发送。
  - 修复：菜单激活期间 Enter/方向键只作用于菜单；`@` 结果未返回时 Enter 会挂起，等结果到达后自动选中第一项；`/` 无匹配时关闭菜单，让 Enter 正常发送。
- [x] `src/host/pigRpc.ts`：`pig` 不存在时子进程触发 `error` 事件，但 `PigRpcClient` 没有 `error` 监听器，Node 会抛出未捕获异常；启动流程还会连着等 4 个 RPC 超时（约 2 分钟）才报错。
  - 修复：`start()` 改为等待 `spawn` 事件，启动失败立即 reject；`ChatController` 监听 `error`；失败后清空 `child`，可直接重试。
- [x] 新建/切换会话后顶部会话名和扩展状态文本可能残留：`state.patch` 中被清空的字段是 `undefined`，Webview 用 `!== undefined` 判断导致跳过渲染。
  - 修复：`applyStatePatch` 改为按属性是否存在（`"field" in patch`）判断，并同步刷新标题。
- [x] `PiG: Open Settings` 使用了错误的扩展 ID（`@ext:local.pig-agent`），打开的是空搜索结果。
  - 修复：改用 `context.extension.id`。
- [x] 重启 PiG 进程后旧的编辑快照仍然存在，Diff / Revert 会指向重启前的状态。
  - 修复：`restart()` 清空 `editSnapshots` 和当前锚点。
- [x] `@` 文件列表只在切换工作区时失效，PiG 新建或删除的文件在会话中搜不到。
  - 修复：监听文件的创建/删除/重命名并清空缓存。
- [x] 会话历史每次都扫描 `sessions` 下所有项目目录（每个目录最多 300 个文件，读头读尾），项目多时打开历史面板明显变慢。
  - 修复：优先只扫描当前项目对应的目录，缺失或为空时才回退到全量扫描。
- [x] `npm run package` 未加 `--no-dependencies`，会把运行时依赖一并打进 VSIX。
  - 修复：打包统一使用 `--no-dependencies`；`build-vscode.ps1` 也先构建再打包。已验证产物只含 `extension.js` / `chat.js` / `chat.css` / `media`。
- [x] 流式输出期间每个动画帧都会重新用 highlight.js 高亮所有代码块，长回复明显占用 CPU。
  - 修复：流式中的文本块先按纯文本渲染，块结束后再做语法高亮。
- [x] 停止任务的 `Esc` 只有输入框聚焦时才生效，与 README 描述不一致。
  - 修复：增加全局 `Esc` 停止（会话面板/菜单/下拉框优先处理自己的 `Esc`）。
- [x] 运行期间发送的消息只能作为 follow-up 排队，不能插队（steer），队列满了也没有清空入口。
  - 修复：输入框增加 Follow-up / Steer 模式切换；运行期间发送分别走 RPC `follow_up` / `steer`，并支持点击队列提示清空（`clear_queue`），排队的附件 chip 会标记 queued 且一并清空。
- [x] 同一个文件可以同时挂「整个文件」和「选中片段」两个 chip，内容重复发送给模型。
  - 修复：`addContext` 按路径互斥，同一路径的 `file` / `selection` chip 只保留一个；新增其中一种会替换另一种（按 follow-up / steer 槽位分别判断）。
- [x] 运行期间的排队/插队只有 Follow-up / Steer 两个模式开关，没有「立即发送」，Esc 停掉当前 run 后队列也不会立刻生效；Steer 的提示还写成 “interrupt the current run”（实际是下个工具边界才注入）。
  - 修复：对齐 Claude Code 的队列模型——`Ctrl+Enter` 新增 `sendNow`（先 `clear_queue` 取回排队文本再 `abort`，然后作为一条新 prompt 立即发送，不丢消息也不重复）；空输入框按 `↑` 走 `takeBackQueue` 把排队文本取回输入框编辑；运行中 Enter 仍然只排队；修正 Steer / Follow-up 的提示文案。
- [x] Follow-up / Steer 两个模式开关不符合 Claude Code 的单队列模型，用户要先想清楚选哪个模式。
  - 修复：删除模式开关和 `sendMode` 全部插件（`ChatContext.sendMode`、`context.add`/`contexts.clear` 的 `mode`、`.mode-button`、`.context-chip.queued`）；运行期间发送统一走 RPC `steer`（下个工具边界或在 turn 落定时投递），需要立刻插队就用 `Ctrl+Enter`。
- [x] 输入框左下角的模型选择器宽度写死 `max-width: 156px`，长模型名被省略号截断。
  - 修复：`.picker.model-pick` 改为 `max-width: none` + `min-width: 64px`，宽度跟随当前模型名自然伸缩，只在工具栏真的放不下时才出省略号（发送按钮是固定尺寸，不受挤压）。
- [x] 上下文 chip 逻辑混乱：当前编辑的文件和选区会同时挂两个自动 chip；关闭文件后自动 chip 还在；手动 pin 的 chip 会被同路径的自动 chip 顶掉。
  - 修复：自动 chip 改成**单槽位**，由插件端独占维护——有选区就是 `文件:起-止`，没有选区就是整个文件，两种形态互斥、同一时间只有一个；切换文件时整块替换。
  - 修复：新增 `onDidChangeVisibleTextEditors` / `onDidChangeTabs` 监听，编辑器标签关闭后立即移除对应 chip，不再因为聊天面板持有焦点而残留。
  - 修复：焦点在聊天面板或终端时 `window.activeTextEditor` 常常是 `undefined`，改用「最后跟随的编辑器 + 活动标签页」兜底，避免 chip 无端消失，也让刚打开聊天时就能显示当前文件。
  - 修复：手动 pin 的 chip 优先于自动 chip（同一文件不再重复挂两份）；点掉 × 关闭自动 chip 后，离开并重新回到这个文件前都不会再自动出现。
  - 修复：只有自动 chip、没有输入文字时发送按钮不再变为可发送状态，回车不会把「当前文件」当成一条空消息发出去。
  - 修复：自动 chip 不再把 `/` 内置命令和 `!` shell 命令当成普通消息发给模型（只有手动 pin 的上下文才阻止内置命令）。
  - 修复：输入框为空时 `Ctrl+Enter` 依旧能立即发出队列（被「没有内容」的提前返回拦住过）。
- [x] 自动把当前编辑器（整个文件 / 选区）塞进上下文 chip 的体验不好：用户没主动要，输入框上方却总挂着一个 chip，切文件还会自己变。
  - 修复：删掉整套自动 chip——host 端的 `currentAutoContext` / `trackedAutoEditor` / `postAutoContext`、编辑器选区与标签页监听、`context.auto` 消息、`dismissAutoContext` / `refreshAutoContext`，以及 `pig.autoAddSelection` 设置；现在上下文 chip 只能由用户主动添加。
  - 修复：chip 行最前面新增 `+` 按钮，点击弹出上下文菜单（向上展开）：`Add file` 等价于键入 `@`（必要时自动补空格）打开文件搜索菜单，`Current file` / `Current selection` / `Choose files…` 对应编辑器里的加选区、加当前文件、从磁盘选文件。
  - 修复：底部工具栏原有的 `+`（`#attachPicker`）已删除，加上下文的入口只剩 chip 行这一个，避免两处加号功能重叠；相关 `.attach-button` / `.attach-pick` 样式一并清理。
- [x] 加了 `+` 之后挂文件仍不顺手：`Add file` 只能复用 `@` 菜单、空查询时按字典序列出整个工作区；点「Current file / Current selection」常因聊天面板持有焦点而报「Open a file in the editor first.」；同一文件重复添加没有任何反馈。
  - 修复：`+` 菜单的 `Add file…` 改为打开独立的「Search attachments」面板（复用参考设计）：面板自带搜索框，空查询时**最近打开的文件**排在最前并标时钟图标，命中按文件名 → 文件名包含 → 全路径 → 模糊匹配排序，行内显示文件图标 + 文件名 + 灰色目录；支持点击多选连续添加（已挂载的行置灰）、方向键 / Enter / Esc 操作，点击外部或发送时自动关闭。
  - 修复：host 端记录最近打开的文件（`recentFiles`，最多 12 条，激活时用当前可见编辑器播种），`searchFiles` 增加 `source` 参数，附件面板与 `@` 菜单共用搜索结果但互不干扰。
  - 修复：新增 `contextEditor()` 兜底——聊天面板/终端持有焦点时 `window.activeTextEditor` 为空，依次回退到「最后跟随的编辑器（仍打开且可见）→ 活动标签页的 `TabInputText` / `TabInputTextDiff`」，`Current file` / `Current selection` 和编辑器命令不再无端失败。
  - 修复：`addContext` 强制「一个文件最多一个 chip」：挂整个文件会替换同文件的选区 chip，挂另一个选区会替换上一个范围；重复添加时不再静默忽略，而是让已有 chip 闪一下给出反馈。
  - 修复：选区 chip 前加图钉图标，标签统一为 `文件:起-止`，与整文件 chip 一眼区分；`@` 菜单里同一文件的文件名与目录分两段显示（长路径不再挤掉文件名）。
- [x] 上一版为了「不打扰」把自动 chip 整套删掉了，结果每次提问都要手动点 `+` 挂当前文件/选区。
  - 修复：恢复**单槽位**自动 chip，由 host 独占维护并实时跟随编辑器——有选区就是 `文件:起-止`，没有选区就是整个文件，**选区优先于整个文件**，两者互斥、同一时间只有一个；切换文件/标签时整块替换，标签关闭或编辑器不可见时自动移除。
  - 修复：新增 `context.auto` 消息（带文件图标与字体），webview 以虚线样式渲染在 chip 行最前面，与手动 pin 的 chip 一眼区分；点 `×` 只记住这一个 `contextKey`，切文件或改选区后会重新出现。
  - 修复：自动 chip 不写进 webview 的持久化状态（只存手动 chip），webview ready / 面板重新可见 / 每次发送前由 host 重放，避免刷新后残留过期上下文。
  - 修复：host 在发送时用 `resolveAutoContext` 重新读取编辑器，拖选后立刻发送也能拿到最新的选区文本；选区文本纳入签名，选区内容被编辑时 chip 会刷新而不是发旧内容。
  - 修复：自动 chip 不参与 `/` 内置命令和 `!` shell 命令的路由，输入框为空时也不会让它单独构成一条可发送消息；同一路径已手动 pin 时自动 chip 让位，不重复挂载。
  - 修复：整文件 chip 优先读取编辑器里的实时 buffer（`bufferTextFor`），未保存的修改也会发给模型。
- [x] chip 前的 `+` 又变成了带 4 个功能的菜单（Add file… / Current file / Current selection / Choose files…），与输入框里的 `@` 重复，用户想要的是「点一下就等同于打 `@`」。
  - 修复：`+` 现在只做一件事——在光标处插入 `@`（前面不是空白/行首时自动补一个空格），聚焦输入框并打开同一个 `@` 文件选择菜单；不再有独立菜单。
  - 修复：删除 `#contextMenu` / `CONTEXT_ACTIONS` / `openContextMenu` / `closeContextMenu` 及 `.context-menu*` 样式，删除随之失效的「Search attachments」面板（`#attachPanel`、`attach*` 状态与函数、`.attach-*` 样式），文件搜索只保留 `@` 菜单一条路径（空查询仍把最近打开的文件排在最前）。
  - 修复：host 端一并移除 `searchFiles` 的 `source` 参数、`mention.results.source`，以及 `+` 菜单专用的 `attachActive` / `pickFiles` 消息和 `pickFiles` / `attachActive` 处理（拖拽与编辑器命令仍走 `attachFiles`）。
- [x] 上一版把 `+` 做成「点一下就插入 `@`」，位置还在 chip 行前面，和 Claude Code 的输入框差得太远；用户要求照搬 Claude Code 的对话框。
  - 修复：参照 Claude Code 扩展（`anthropic.claude-code` 的 `aXe` 组件）改成输入框工具条左侧的圆形 `+`，点开是一个向上弹出的小菜单：`Attach file / From your computer` 走 `pickFiles` 打开系统文件对话框，`Mention file / From this project` 在光标处补 `@` 并打开同一个文件选择菜单（已在 `@` 查询里时只重开菜单，不堆 `@@`）。
  - 修复：菜单项为图标 + 主标签 + 右侧灰色说明，悬停/聚焦高亮，方向键移动、Esc 或点击外部关闭，输入或发送时自动收起；chip 行恢复为只有上下文 chip。
  - 修复：host 端恢复 `pickFiles` 消息与 `pickFiles()`（选择多个文件后走既有的 `attachFiles`）。

- [x] 自动 chip 同时会挂「当前文件」和「选区」，用户只想要鼠标选中的内容进上下文，不想在没有选区时自动把整个文件塞进去。
  - 修复：`currentAutoContext()` 只返回选区上下文，没有选区就不出现自动 chip；挂整个文件只能通过 `+` / `@` / 右键命令等显式操作。
  - 修复：README 与自动 chip 的提示文案同步改为「跟随编辑器选区」。
- [x] 输入框样式对齐 VS Code 内置聊天时，`#contexts` 移入 `.input-shell` 并带上 `hidden` 类，但 `renderContexts()` 从不切换它，导致所有上下文 chip（包括自动选区 chip）永远不显示。
  - 修复：`renderContexts()` 末尾按 chip 数量切换 `contextsEl` 的 `hidden`。
- [x] `@` 菜单打开时左右方向键被无条件拦截（原本只拦截上下键），文件行上无法移动光标；文件夹行只有在鼠标点过之后才可能成为当前行，键盘根本走不到。
  - 修复：只有当前行是文件夹时才拦截左右键并展开/折叠，文件行回落到正常的光标移动。
- [x] 结果返回前按 Enter 时，如果树的第一屏全是文件夹（文件都在更深的目录里），延迟选择会落在第一行文件夹上，把文件夹折叠掉而不是挂上文件。
  - 修复：新增 `revealFirstFile()`，延迟应用前逐个展开文件夹直到出现文件行，再挂载第一个文件；空工作区则什么都不做。
- [x] 运行计时器每秒直接写死 `PiG is working... ${elapsed}`，运行期间扩展回传的 `extensionStatus` 文案会被覆盖。
  - 修复：计时器每秒改为调用 `renderStatus()`，状态文案与计时保持同一来源。
- [x] 自动上下文 / 思考展示的开关是半成品：host 已有 `setAutoContext` / `setShowThinking` 消息和 `UiState.autoContext`，但 webview 从不上报，也没有任何入口，自动 chip 无法关闭。
  - 修复：顶栏齿轮改为设置弹层：`Follow selection` / `Show thinking` 两个带勾选的开关（宿主为准，点击即时反馈）+ `Open PiG settings`；打开 `+` 菜单、模型/思考下拉框或点击外部时自动收起，Esc 关闭。
  - 修复：README 同步更新（去掉过时的「虚线 chip」描述，补充齿轮菜单）。
- [x] 用户希望「当前聚焦的文件」也能以 chip 形式出现，但必须由用户确认后才加入上下文，不能像选区那样自动发送。
  - 修复：host 新增 `currentFocusedFile()`——没有选区时把当前聚焦的整个文件作为 `suggestion` 随 `context.auto` 下发（有选区时不建议，避免和选区 chip 冲突）。
  - 修复：webview 以虚线 suggestion chip 渲染在 chip 行：最前面的 `+` 按钮确认并转为普通手动 chip，文件名仍可点击打开文件，点 `×` 关闭且同一文件在焦点变化前不再出现；已手动挂载或正在显示选区 chip 时不再建议。
  - 修复：suggestion 不参与 `hasComposerContent()`，单独出现时不会让输入框变成可发送状态；齿轮菜单的开关改名为 `Follow editor`，同时控制自动选区 chip 与文件建议。
- [x] 手动加完 chip 后，再在编辑器里用鼠标选中行数，选区 chip 没有任何反应：同一路径的手动 chip 把自动选区 chip 一直压住，不会覆盖它。
  - 修复：自动选区 chip 改为优先于同路径的手动 chip——`visibleAutoContext()` 不再因为有手动 chip 就直接隐藏自动 chip，显示和发送时同一文件只保留一个上下文（webview 的 `visibleContexts()` 过滤掉被覆盖的手动 chip，host 端 `sendPrompt` 也按路径去重），选区清空后手动 chip 自动回来。
  - 修复：仍然保留「显式操作优先」——如果手动 chip 是在该选区出现之后主动添加的（`manualOverrideKey`），或者恰好就是同一段选区，则以手动 chip 为准，直到选区发生变化。
