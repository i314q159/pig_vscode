# PiG 待办

> 规则：完成一项就把 `[ ]` 改成 `[x]`；排查中发现的新 bug 追加到「发现的问题」里。

## VS Code 插件端

- [x] 修复 `/`、`@` 后上下选择后按 Enter 选中失效（Enter 直接发送原文本）
- [x] 检查 VS Code 插件市场构建只包含 VS Code 插件
- [x] 检查 GitHub Release 构建同时包含 VS Code 插件与 desktop

## Desktop（Windows）

- [x] 适配深/浅色主题（Electron 实测 dark/light 均正确；若你看到旧样式，是安装包未重新构建）
- [x] 侧边栏支持鼠标拖拽缩放（Electron 实测 252px→333px 生效；安装包需重新构建）
- [x] 会话列表支持右键菜单：删除、存档（新功能）
- [x] 新增 pig install 管理（新功能）

## 工程检查

- [x] 检查 VS Code 插件端与 desktop 端的代码复用率（报告见 `docs/audit-build-and-reuse.md`）

## 发现的问题

- [x] `src/webview/main.ts`：`@` 搜索是 120ms 防抖的，结果回来前按 Enter 会走 `submit()` 把原文发出去；`/` 无匹配项时也会直接发送。
  - 修复：菜单激活期间 Enter/方向键只作用于菜单；`@` 结果未返回时 Enter 会挂起，等结果到达后自动选中第一项；`/` 无匹配时关闭菜单，让 Enter 正常发送。

## 其他待确认

- [x] 桌面端「深浅主题 / 侧边栏拖拽」已用 Electron 实测通过；如安装版仍异常，请重新执行 `npm run desktop:build` 并重装。