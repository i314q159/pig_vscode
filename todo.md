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
