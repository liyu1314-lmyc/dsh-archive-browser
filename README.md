# dsh-archive-browser

浏览 **DeepSeek Harness (DSH)** 中已归档的会话，并对其执行"再调用"。

> **背景**：DSH 的「归档」是**单向**操作——官方只有 `archiveSession`，**没有任何取消归档的入口**，
> 且归档后的会话会被界面从所有列表里过滤掉（`sessionVisible` 中的 `!archived.has(id)`）。
> 本插件补上了这块能力：把归档会话重新"捞"出来看、恢复、引用、续聊。

[![DSH](https://img.shields.io/badge/DSH-plugin-4b6bfb)](https://github.com/anywhere-labs/deepseek-harness-desktop)
[![license](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

---

## ✨ 功能

**右下角**有一颗 62×62 的圆形**悬浮气泡**，里面是手绘的**木色抽屉**（棕木渐变 + 木纹 + 金色把手，内联 SVG）。
悬停时气泡上浮并在左侧浮出「归档会话」提示；**按住气泡可拖到屏幕任意位置**（位移 ≥5px 才算拖动，
松手不会误开面板；位置会记住，窗口变小时自动夹回可视范围）。点开面板后，每个归档会话提供以下操作：

| 操作 | 说明 | 实现方式 |
|---|---|---|
| **查看内容** | 面板内渲染对话转录，**按角色上色**：▎你（蓝）· ▎助手（绿）· ▎工具（灰，紧凑等宽并显示"它干了什么"） | host 读取并逐帧解码会话文件 |
| **影响面** | **只读**体检：这个会话在你的电脑上动过哪些文件、跑过哪些命令、派生出了哪些会话 | host 解析 `tool/call` + `tool/result` |
| **恢复到侧边栏** | 从归档集合移除，会话重新出现在左侧列表（**无需刷新**） | `workspaceRegistry.unarchiveSession`（DSH 0.3+；旧版走状态协议兜底） |
| **引入当前对话** | 把归档内容整理成 digest 复制到剪贴板（Ctrl+V 即可） | 剪贴板（DSH 0.3 的 conversation 改为会话作用域，自动插入路径取不到，自动降级）|
| **岔出继续对话** | 从归档会话岔出一个新的活会话并打开 | `sessions.fork({ increaseTitle: true })` + `uiWorkspace.openSession` |

列表显示：**标题、最后活动时间、工作区、消息数（用户/助手）、首条消息预览**，以及岔出关系。

> **日期树**：归档列表按 **年份 → 月份 → 会话** 三层折叠分组（按最后活动时间，取不到才用创建时间）。
> 每个年份/月份都是独立可点的文件夹行并显示会话数；顶部「全部展开 / 全部收起」。
> 首次打开只展开最新年份下最新的月份，其余折叠；展开状态会记住（`dsh-archive-browser.tree.v1`）。
> 「顺序」按钮只决定每个月内部会话行的先后，年份/月份始终从新到旧。

> **默认顺序是「最近活动↓」**（最近用过的排最上面）。顶部有「**顺序**」按钮，点一下换一种排法：
> **最近活动↓ → 最近活动↑ → 归档顺序 → 标题**，选择会记住（下次打开还是它）。
> 排序在客户端完成，**不会再去读一次归档**。
>
> **打开面板是"轻量载入"**：每行只读 DSH 自己的投影缓存（标题 / 首条消息 / 时间）+ 一次 stat，
> **不解压任何转录**（实测 9 个归档会话：**4ms** vs 逐个解压 333ms）。
> 消息数（"N 用户 / M 助手"）不在轻量数据里 —— **点开那个会话**（查看内容 / 影响面）后才会补到那一行。

### 🔍 「影响面」是什么

点开每个归档会话的「影响面」，会得到一份**只看不改**的清单 —— 用来判断"这段对话到底在电脑上留下了什么"：

| 区块 | 显示什么 |
|---|---|
| **产出 / 修改的文件** | 路径、**新建还是修改**、**现在还在不在**、大小、最后修改时间、被改过几次 |
| **执行过的命令** | 按 **安装依赖 / 克隆仓库 / 下载 / 其它** 分类高亮，附命令自带的描述与失败标记 |
| **派生出去的会话** | **小助手（子代理）** 与 **分支（fork）** 分开标注 —— 分支在左侧列表里本来就看得见 |

每一步都有**大白话解释**，而且是**根据每条的实际状态生成**的（不是同一句套话）。

**只读保证**：不修改任何数据；文件只做"还在不在 / 多大 / 什么时候改的"三项检查，不读文件内容。

> ⚠️ **依赖不会被自动卸载。** 面板只列出"这段对话装过什么、下载过什么"，是否清理由你决定 ——
> 一个软件包可能别的会话或别的程序正在用，乱删会把其它东西弄坏。

> 数据来自哪里：转录里的工具调用参数是**无损记录**的（DSH 宁可抛错也不截断），所以
> `write` / `edit` 动过哪些文件、`pwsh` 跑过哪些命令都能可靠重建；"新建 vs 修改"取自 `write`
> 结果里的 `Created file` / `Updated file` 标记。

## 📦 安装

**当前版本 0.5.1**，`engines.dsh` 是前瞻范围：0.3.0-rc.5 起各 minor 的预发布/正式版、
并预先放行未来 0.5～0.9 与 1.x（当前在 DSH 0.4.0-rc.2 上实测）。

### 方式一：从 GitHub 下载（现在就能用）

1. **下载 ZIP**：[`codeload.github.com/.../zip/refs/heads/main`](https://codeload.github.com/liyu1314-lmyc/dsh-archive-browser/zip/refs/heads/main)
   （或在仓库页 Code → Download ZIP），解压出一个 `dsh-archive-browser-main\` 目录。
2. 打开 DSH **插件** 页 → **添加插件** → 选择解压出来的目录。
   （这一步会由插件管理器把目录以 `link:` 写进 profile 的依赖与 `dsh.profile.bundles`，bundle 自带的
   `cordis.patch.yml` 负责插入 `archive-browser` 行。）
3. 若 host 半没有自动重载，重启一次 DSH Desktop 即可；入口出现在工作区区头搜索框右侧。

> ⚠️ **不要**手工把包拷进 `profiles\desktop\node_modules\` 再手写 `cordis.patch.yml` 的 `insert` 行 ——
> 那是 0.2.x 时代的手动挂载法：它不是 profile 的依赖，下一次插件管理器安装/卸载别的插件时会被
> pnpm 当成多余包剪掉（移入 `node_modules\.ignored\`），入口就悄悄消失了。也不要同时保留手工
> `insert` 行和 bundle 行（id 重复会让该行变成不可寻址）。

### 方式二：官方 CLI（需要先发布到 npm）

```powershell
dsh plugin --profile desktop add dsh-archive-browser
```

> ⚠️ 本包**尚未发布到 npm**（截至 2026-09-11，`registry.npmjs.org/dsh-archive-browser` 返回 404），
> 所以这条命令现在会报"找不到包"。

### 🔧 改代码之后要不要重启？

> - 改 **client 半（`lib/client.js`）**：被 `dsh-client-hmr` 自动热重载，**不必重启、不必刷新**。
> - 改 **host 半（`lib/index.js` / `lib/archive-core.js`）**：**需要重启 DSH**，或在插件管理器里对
>   `archive-browser` 行做一次 `set_plugin enabled=true` 触发行重载（实测会重新 `apply`）。
> - 通过 `plugin_manager install_bundle` 安装本目录时，若已装过，会提示 `already-installed` 并给出同一句
>   `set_plugin` 指引。

## 🧱 架构

```
lib/archive-core.js   host 纯逻辑：定位会话文件、多帧 zstd 解码、元数据提取、转录
lib/index.js          host 插件入口：Cordis apply + webServer 路由
lib/client.js         client UI：极简 React 入口按钮 + 原生 DOM 面板
cordis.patch.yml      挂载声明（insert 行）
tests/                离线测试（假 DOM / 假 req-res / 模拟 registry）
```

**host 路由**：`POST /archive-browser/api/<method>`
`list` / `read` / `impact` / `restore` / `log`（最后一个是诊断信道）

## 🔑 关键设计决策

### 1. 面板用原生 DOM，而不是 React 组件 + slot

这是踩坑后的结论。slots 实现里有一个「退位」机制：

```js
// dsh-client-ui-slots
// 条目因崩溃上报而退位后，会在本次注册生命期内被排除出 entriesOfSlot 投影
abdicated = new WeakSet()
```

即 **slot 条目的组件只要在渲染中抛一次异常，该注册就被永久退位**，再也不会渲染——
线上现象就是「点一下按钮就消失」。因此：

- 入口组件是**极简 React 按钮**（无 hooks / 无 Fragment / 无 Portal）
- 面板是**原生 DOM**，从点击处 `appendChild(document.body)`，全程 `try/catch`

附带好处：免疫 `overflow:hidden` 裁剪、外壳 `transform` 对 `fixed` 的干扰，
以及 `shell.overlay` 容器 `pointer-events:none` 的**继承**问题。

### 2. 恢复必须走 `workspaceRegistry`，绝不能直接改 `workspace.json`

`WorkspaceRegistry` 在内存里持有自己的 `state`，直改文件会被它下一次写入**覆盖**，
并触发启动时的一致性校验失败。**DSH 0.3.0-rc.5 起用官方 API**：

```js
await registry.unarchiveSession(id);   // 幂等；持久化并广播，侧边栏自动放回该行
```

`0.2.x` 及更早没有这个 API，旧协议仍保留作兜底（镜像内部状态机）：

```js
registry.enqueueOperation(async () => {
  const state = registry.requireState();
  if (!state.archivedSessionIds.includes(id)) return;
  await registry.setState({
    ...state,
    archivedSessionIds: state.archivedSessionIds.filter((x) => x !== id),
  });
});
```

两种路径都会广播归档集合的变化，浏览器侧**已经接好了**这个通道，侧边栏会自动把该行放回来。

> 为什么客户端不能自己 `open` 归档会话：`uiWorkspace.clearArchivedCurrent()` 订阅了 `sessions.list`，
> 会把任何选中归档会话的操作在下个微任务里回滚。**必须先在 host 侧把 id 移出归档集合。**

### 3. 会话文件是多帧 zstd，必须逐帧解码

会话存于 `<DSH_HOME>/sessions/<cwd 编码>/<sessionId>/session.v4.jsonl.zstd`
（旧版叫 `session.jsonl.zstd`，两种名字都兼容），是**多个 zstd 帧拼接**的容器。
Node 的 `zstdDecompressSync` 与流式解压**只解第一帧**，
所以 `archive-core.js` 复刻了 DSH 官方的 `scanZstdFrames` 结构扫描算法逐帧解码。

元数据来源（JSONL 记录）：

| 字段 | 来源 |
|---|---|
| 标题 | `session/title`（取最后一条） |
| 首条消息 | 第一条 `user/message` |
| 工作区 / 预设 | 头记录 `session` |
| 时间 | 记录 `time` |
| 消息数 | 统计 `user/message` + `assistant/message` |
| 岔出关系 | 头记录 `parentSession` |

### 4. 面板不透明化（对抗半透明主题）

`wallpaper-engine` 之类的插件会让主题背景变半透明，导致面板可读性变差。
本插件不直接使用主题色板，而是**自行解析出一套不透明配色**：
从框架文本色判断深/浅色，仅在框架背景已完全不透明时才复用它，否则回退到实色；
所有文字颜色均为显式值（不在半透明表面上叠 `opacity`），遮罩加深并加模糊。

## 🧪 测试

```bash
node tests/host_harness.js     # host HTTP 层（假 req/res + 模拟 registry）
node tests/client_harness.js   # 客户端交互（假 DOM + 假 fetch，真实执行 lib/client.js）
```

两个测试都不触碰真实归档数据：`restore` 的写入发生在模拟 registry 上。

## ⚠️ 已知限制

1. **岔出需要"已完成的回合"**：没有任何助手消息的会话会报 `session/fork-unavailable`（DSH 自身限制）。
2. **"引入当前对话"是尽力而为**：DSH 0.3.0 把 `conversation` 改为会话作用域、移除了根侧 `conversation` 服务与
   `slash/input-insert-text` 事件，所以现在实际会退化为**复制到剪贴板**（Ctrl+V 到输入框即可）。
3. **取消归档**：DSH 0.3.0-rc.5 起调用官方的 `workspaceRegistry.unarchiveSession(sessionId)`；
   老版本仍保留 `enqueueOperation` / `requireState` / `setState` 旧协议兜底。升级 DSH 版本后建议回归验证。
4. **host 路由受 DSH 的令牌/来源守卫保护**，跨源访问会被拒绝（属预期行为）。

## 📄 License

MIT
