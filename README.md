# dsh-layout

自定义 DeepSeek Harness Web GUI 左侧导航栏：顶部的全局入口（**插件**、**自动化任务**…）
可以按你的习惯 **显示 / 折叠 / 隐藏** 并调整顺序；第三方插件注册在侧栏
**底部操作区 / 设置区 / 会话区** 的入口也能被识别出来单独隐藏。
设置保存在本机浏览器里，按设备独立，刷新不丢。

![界面布局设置页](docs/layout-page.png)

## 两种导航样式

- **竖列表**（默认）：左侧栏顶部是「图标 + 名称」的纵向列表。
- **横向图标**：改成一行方形图标（放不下时自动换行），只显示图标，悬停显示名称——和截图里那种图标网格一致。
  在设置页的「导航样式」里一键切换，立即生效，和显示/折叠/隐藏、排序互不影响。

## 它做什么

- 入口在侧栏的「更多」菜单里：一行「界面布局…」（不再占用底部图标位）。
- 点开后是完整的设置页：顶部切换 **竖列表 / 横向图标**，逐项选择 **显示 / 折叠 / 隐藏**，用上下箭头调整顺序。
- **其他插件入口**：设置页会列出其他插件注册到 `sidebar.footer.action`（底部操作区）、
  `sidebar.settings`（设置区）、`sidebar.workspaces`（会话区）的条目，例如记忆插件的「记忆」按钮，
  每个都能单独 **显示 / 隐藏**；隐藏只影响本机浏览器，随时可恢复。
- **显示**：入口照常出现在左侧栏顶部。
- **折叠**：入口从顶部收起，但会出现在侧栏的「更多」菜单里，仍然可点开。
- **隐藏**：入口完全不出现（仍可在设置页里改回来）。
- 「恢复默认布局」清空所有自定义（包括对其他插件入口的隐藏）。
- 新装的插件会自动出现在列表里，默认「显示」。

设置存在 `localStorage['dsh-layout:sidebar:v1']`，只影响当前浏览器 / 当前设备；
同一 profile 的其他设备不受影响。

## 安装

本机已把插件放在 `/opt/dsh-layout`，并接入 web profile：

```jsonc
// ~/.dsh/profiles/web/package.json
"dependencies": { "dsh-layout": "link:/opt/dsh-layout" },
"dsh": { "profile": { "bundles": ["...", "dsh-layout"] } }
```

```sh
ln -sfn /opt/dsh-layout ~/.dsh/profiles/web/node_modules/dsh-layout
```

在 HMR 开启的 web profile 里，改动 `dsh.profile.bundles` 会即时重新组合；
浏览器页面跟随模块图更新。若页面没有立刻出现新按钮，刷新一次页面（F5）即可。

从其它机器安装（包发布后）：

```sh
dsh plugin --profile web add dsh-layout
```

## 兼容性

- DSH `>=0.2.0-rc.2 <0.3.0-0`（web）。
- 纯客户端插件：宿主半边是空实现，所有行为都在浏览器里。

## 实现要点

侧边栏的顶部入口由 `dsh-client-ui-sidebar` 渲染，它只渲染注册在
`sidebar.panellist` 槽里的条目，并且没有对外暴露“过滤/排序”的服务。因此本插件：

1. 从 `ctx.slots.entriesOfSlot('sidebar.panellist')` 读取条目注册表
   （`{ id, order, label }`，`label` 可能是函数），作为设置页的数据源；
2. 按条目的解析后标签，匹配侧边栏里每一行按钮的 `aria-label`
   （宿主用同一个标签渲染 `aria-label`），把 DOM 行映射回条目 id；
3. 用行内 `style.display` 隐藏、`style.order` 排序（侧栏列表是 flex 列）；
4. 用 `MutationObserver` 监听 DOM 变化，在 React 重渲染后自动重放一遍，幂等；
5. 其他插件的入口：读取 `sidebar.footer.action`、`sidebar.settings`、`sidebar.workspaces`
   三个槽的注册表，找到对应的 `[data-slot]` 锚点（`display:contents`），按“一 entry 一根节点”
   的对应关系映射到 DOM 子节点（数量不一致时退回标签匹配），用行内 `display:none` 隐藏；
6. 设置页是注册到 `main` 槽的一个面板，通过「更多」菜单里的「界面布局…」调用
   `ctx.layout.selectPanel('dsh-layout')` 打开。

不改动 DSH 核心代码，不 patch 宿主包，卸载插件即完全还原。

## 开发

```sh
node scripts/build.mjs     # 生成 lib/host.js 与 lib/client.js
node test/run.mjs          # 跑测试（需要 jsdom 与 react）
```

测试覆盖：配置归一化、顺序合并、行匹配、DOM 应用（隐藏/排序/更多菜单）、
其他插件入口的发现与隐藏/恢复、localStorage 持久化、插件注册（设置页 / 更多菜单）、
设置页渲染。
