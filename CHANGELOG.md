# Changelog

本插件的所有重要改动都会记在这里。

## 0.5.1 — 2026-12-30

### 提前写入的跨版本兼容（向后的版本不再被版本号挡在门外）

- **`engines.dsh` 改成前瞻范围**：原来只写 `^0.4.0-rc.2`（下一个 minor 就拒绝），现在扩成
  `^0.3.0-rc.5 || ^0.4.0-rc.2 || ^0.5.0-0 || … || ^0.9.0-0 || ^1.0.0-0` ——
  覆盖 0.3.0-rc.5 起的所有 0.3.x/0.4.x，并为将来 0.5～0.9 各 minor 以及 1.0.x 的
  预发布/正式版**预先放行**。以后 DSH 升一个小版本，至少不会因为声明过窄把整个插件跳过
  （0.4.0-rc.2 上出现过的那种「抽屉凭空消失」）。
- **降低硬依赖**：host 半的 `inject` 只保留必需的 `webServer`；`workspaceRegistry` 改为
  restore 时通过 `ctx.get('workspaceRegistry')` 懒解析（取不到再退回属性访问）。未来这个服务
  若改名/暂缺，列表、查看内容、影响面仍能工作，只有「恢复到侧边栏」会报错而不是整插件不加载。
- **入口更抗坏**：`webServer.register` 不可用时 host 只写诊断信标并返回，不再抛错；客户端尽力降级。
- **说明**：真正的 API 破坏性改动（字段/权限/路由协议）仍需按升级指南适配；这一版先做到
  「不因版本号被拒之门外 + 常见服务变化可降级」。

## 0.5.0 — 2026-12-30

### 适配 DSH 0.4.0-rc.2（找回消失的抽屉气泡）

- **现象**：DSH 升级到 0.4.0-rc.2 后气泡入口消失。原因不是位置丢失，而是 `engines.dsh`
  还写着 `^0.3.0-rc.5`（不包含 0.4），DSH 启动时直接跳过了整个插件 bundle。
  把 `engines.dsh` 改为 `^0.4.0-rc.2` 并重新安装后恢复；之前拖到的位置也原样保留。
- **工作区存储 v3**：DSH 0.4 把 `workspace` 存储域升级到 version 3 —— 工作区不再有 `path`，
  目录移到了 `defaultEnvironmentId` 指向的 `environments[id].resources`（第一个 `kind: 'dir'` 是主目录）。
  `archive-core.js` 现在兼容两种格式：v3 从默认环境解析出主目录、v2 继续直接读 `path`；
  归档列表里的「工作区」名称不会再丢。
- 其余用到的宿主/客户端接口（`webServer` 路由、`workspaceRegistry.unarchiveSession`、
  `sessions.fork`、`uiWorkspace.openSession`、官方筛选 store）在 0.4.0-rc.2 中保持可用，无需改动。

## 0.4.1 — 2026-12-29

### 悬浮气泡可以拖动

- 按住右下角的木抽屉气泡即可拖到屏幕任意位置；移动超过 5px 才算拖动，松手不会误触发面板。
- 拖放后位置自动保存（`localStorage` 的 `dsh-archive-browser.bubble.pos.v1`），刷新/重启后还在原处；
  窗口缩小时会自动夹回可视范围内（四周保留 6px 边距），不会拖丢。
- 轻点（位移 < 5px）仍然是打开/关闭面板；气泡光标是 `grab`，拖动时变 `grabbing`。

## 0.4.0 — 2026-12-29

### 适配 DSH 0.3.0-rc.5

- **恢复**：`workspaceRegistry` 在 0.3.0 移除了 `enqueueOperation` / `requireState` / `setState`，
  改用官方的 `unarchiveSession(sessionId)`（幂等、持久化并广播）；旧 DSH（≤0.2.x）仍保留旧协议兜底。
  修好了 0.3.0 上点「恢复到侧边栏」会报
  `workspaceRegistry does not expose enqueueOperation/requireState/setState` 的问题。
- **岔出继续对话**：0.3.0 的 `sessions.open()` 已移除，`fork` 成功后改用新的
  `uiWorkspace.openSession(childId)` 打开子会话（旧版 `sessions.open` 保留为兜底）。
- **引入当前对话**：0.3.0 把 `conversation` 服务改为会话作用域，并移除了
  `slash/input-insert-text` 事件 —— 客户端半边取不到根级 `conversation`，现在会退化为
  **复制到剪贴板**（Ctrl+V 即可；下方状态文字会如实说明）。
- **版本门槛**：`package.json` 的 `engines.dsh` 声明为 `^0.3.0-rc.5`，旧版 DSH 会被明确拒绝，
  而不是加载后跑到一半报错。
- **安装方式**：改用插件管理器的 `install_bundle`（profile 里写 `link:` 依赖 + bundle 列表 +
  `cordis.patch.yml` 全部由它维护）。不再建议手工把包拷进 profile 的 `node_modules` + 手写 `insert` 行 ——
  那不是 profile 的依赖，插件管理器装卸别的插件时会被 pnpm 剪掉（移入 `.ignored`），
  手工 `insert` 行还会和 bundle 行重复、让该行变得不可寻址。

### 新界面：日期树 + 悬浮木抽屉气泡

- **归档列表按日期分叉**：`年份 → 月份 → 会话` 三层折叠树。年份、月份都是独立可点的文件夹行，
  各自带会话数量（`2026 年 · 48 个会话` → `12 月 · N 个会话`）；顶部有「全部展开 / 全部收起」。
  首次打开只展开最新年份下最新的那个月，其余默认折叠，归档多了也不用翻一整屏；
  展开状态存 `localStorage` 的 `dsh-archive-browser.tree.v1`，下次打开保持。
  排序按钮仍作用于每个月内部的会话行；年份/月份始终按时间从新到旧排列，未知时间的归到最后。
- **入口改成悬浮窗气泡**：右下角固定一颗 62×62 的圆形气泡，悬停微微上浮并浮出「归档会话」提示。
  气泡里是手绘的**木色抽屉**（内联 SVG：棕木渐变柜体、抽屉面板、木纹、金色把手与两颗螺钉）——
  棕的木色，不依赖任何外部图片/字体。入口不再插进搜索框右边，也就不再依赖 `_searchSlot` 这个
  官方内部类名；面板开关后气泡外圈亮起暖色表示已打开。

## 0.3.1 — 2026-10-17

### 修复：二级界面「← 返回列表」在长内容里滚出屏幕

- 查看内容 / 影响面 的头部改为 sticky 吸顶：滚到长转录最底部也能直接点「← 返回列表」。
- 兼容 DSH 0.2.1 的会话文件名 `session.v4.jsonl.zstd`（旧名字 `session.jsonl.zstd` 仍然识别）。

## 0.3.0 — 2026-10-03

### 新增：区头入口（搜索框右边）+ 面板里的显隐开关

- 工作区区头那一行里，**搜索框正右边**多一个 **28px 文件柜图标按钮**：点一下打开归档面板
  （图标是内联 SVG；官方图标集只有归档盒、没有文件柜，而 🗄 emoji 是全彩的，和整排单色线框不搭）
- `显示已归档 / 隐藏已归档` 开关搬到**面板（二级界面）里**：那里宽度够，能给开关配文字标签。
  区头那行只有 36px 高、可用余量约 80–100px，塞不下"带字的开关"
- **开关直接调用官方那份 store 的 `setArchivedFilter`**（见下一条「借官方 store」），实时生效、**不刷新页面**

### 变更：借官方那份筛选 store（不再"编辑 localStorage + 刷新"）

- **发现**：官方 `dsh-client-ui-workspace` 把自己的查看 store **挂在 slot 注册上**
  （`ctx.slots.register({ name: 'sidebar.workspaces', store: viewStore, … })`），
  而 ui-slots 的 `entries(key)` 会把这个注册对象（含 `store`）交出来 —— 所以插件能拿到**官方同一份实例**：
  ```js
  const view = ctx.get('slots').entries('sidebar.workspaces')[0].store.create()
  view.actions.setArchivedFilter('show')   // 与官方「视图选项 → 筛选」同一个调用
  view.getSnapshot().archivedFilter        // 实时读
  view.subscribe(fn)                       // 官方菜单改了，这边跟着变
  ```
- 因此开关现在是**实时**的：点一下列表当场变，不刷新页面、面板不会被关掉、持久化交给 store 自己的 persistence。
  信标会写 `official filter store found (live path; no reload needed)` 与 `live store action; no reload`。
- **兜底保留**：store 挂在注册上是**内部细节**（不是公开服务），官方换实现后可能就没了。
  所以全程 feature-detect + try/catch；借不到退回"合并写入 `dsh.workspace.view.v5` + 请外壳刷新一次"
  （并自动重开面板，见下一条修复）。
- 两条路径分别由 client_harness 第 13 组（实时）与第 9 组（兜底）钉住；第 13 组还会验证
  "官方菜单改了筛选，面板里的开关跟着变"。

### 变更：面板对齐官方设计系统

- 面板标题走官方 `Modal` 的标题规格（16px/500），按钮走官方 `Button` 的 `.sm` + `.outline`
  （28px 高、0.5px 描边、`--dsw-radius-sm`），hover / focus 用 `--dsw-alias-interactive-bg-hover`
  与 `--dsw-focus-ring-*`
- 面板卡片优先用**不透明**的 `--dsw-alias-bg-layer-2`；壁纸类半透明主题下仍退回插件自己算的不透明底色
- 面板里的开关逐条复刻官方 `Switch.module.css`（36×20 胶囊 / 16px 滑块 / `aria-checked` 决定外观）
- **二级界面整体统一到官方设计系统**（每个零件对着官方一个模块做，详见 README「关键设计决策 0.7」）：
  - 行：官方列表行规格 —— `--dsw-radius-md` + hover `interactive-bg-hover` + 0.5px `border-l1` 分隔线
    （不再是自绘的边框盒子）；标题 14/20 字重 500、meta 12/17 `label-tertiary`、首句 13/20 `label-secondary`
  - 胶囊标签 → 官方 `Tag.module.css`：11/17、999px、tone 用
    `color-mix(in srgb, 状态令牌 10~12%, transparent)`，**手写 hex 全部消失**
  - 工具块 → `CodeCard.module.css`（`markdown-code-block` 底 + `radius-md` + 等宽 12/18）
  - 小节标题 → `DisclosureRow.module.css`（24px 行高 / 13/24 / `label-tertiary`）
  - 按钮层级 → `Button.module.css`：每行主操作（查看内容）用 `.primary` 实底，其余 `.outline`
  - 三种"声音"与状态行改用官方状态令牌（business / success / error / tertiary），替换早先自选的蓝绿色
  - 空列表用官方"图标在上、文字在下"占位；滚动条用侧栏那对 `scrollbar-*` 令牌
  - 唯一保留自算颜色的仍只有卡片底色（壁纸主题的不透明守卫）
- 开关的说明文案按**实际路径**生成：实时路径写"（点击切换）"，兜底路径才写"（点击切换，会刷新页面）"

### 修复 ⚠️ 刷新页面会崩：`web boot: 1 entry did not activate`

- **症状**：点那颗开关（它会刷新页面）之后页面起不来，报
  `Error: web boot: 1 entry did not activate / dsh-archive-browser: import failed`，
  外壳随即重启（`logs/crash-*-web-boot.log`）。**只在刷新/重开页面时**出现，热重载一切正常。
- **根因**：外壳的 web boot 等所有客户端条目激活，把没激活的报成启动失败；而"激活"的窗口只覆盖到
  `apply()` 返回为止。早期版本在 `apply()` 里 `require('react-dom/client')` + 建 ReactDOM root + 首次渲染——
  时间戳钉死了因果：boot 的检查在 `14:47:31.089`，本插件 fiber 直到 `.201` 才起来，于是被判成"没激活"
  （外壳只看到 fiber 为空，所以渲染层控制台里也**没有**对应的 import 错误可查）。
- **修法**：把客户端半边做成**零依赖 + 激活期不干重活**——入口按钮、面板、面板里的开关**全是手写 DOM**，
  `lib/client.js` 里 `require(` 出现 **0 次**；不再用 React / ReactDOM；`dsh.client.inject` 收成**空数组**；
  `apply()` 只做：建节点、插进去、装 `MutationObserver`、读一个 localStorage 标记。
- **教训（已写进 README「关键设计决策 0.5」）**：改客户端半边后，回归项必须包括**刷一次页面**；
  热重载通过不代表 boot 会通过。

### 内部

- 样式表改为**按 id 找回旧节点并替换内容**：热重载后旧 `<style>` 还在，只按 id 跳过会让新规则不生效
  （实测踩过：入口变成一颗裸按钮）
- 入口挂载后往信标写一条**实测几何**
  （`layout entry=[…] seat=[…] display=… buttons=… leftNeighbour/rightNeighbour`），
  再配 `MutationObserver`，把"静默不挂载"变成可读事实
- client_harness 扩到 **12 组**：位置（搜索位右边）、单一按钮、**零 `require`**、面板开关的合并写入 +
  一次 reload + 重开标记、`仅显示已归档` 读作开、无锚点时不挂载也不抛错、带标记的 boot 自动重开面板、
  dispose 清理
- `显示已归档` 需要**刷新一次页面**才生效：官方把该状态存在浏览器本地 store
  （`localStorage: dsh.workspace.view.v5`）里且无对外 API，插件只能合并写入后请外壳 reload

## 0.2.3 — 2026-09-12

### 新增：「查看内容」按角色可视化

- 每条消息变成带**左侧色条**的卡片，三种"声音"一眼可分：
  **▎你（蓝）** · **▎助手（绿）** · **▎工具（灰）**，顶部有颜色图例
- **工具行**改成紧凑样式（灰底 + 等宽字），且**不再只有工具名** —— 现在带上"它干了什么"：
  - `pwsh · Get-ChildItem -Force …`
  - `read · D:\...\DSH插件开发备忘.md`
  - `glob · **/plugin*.json`
- 工具名做成标签（`🔧 pwsh`）；**失败的调用**标成 `🔧 read（失败）`

### 修复 ⚠️ 助手回复此前一条都没显示（pre-existing bug）

- `assistant/message` 记录的内容在 **`data.message.content`**，而代码读的是 `data.content`
  → `contentToText()` 永远返回空 → **转录里助手消息全部被静默丢掉**
  （实测同一会话：修复前 你 30 / 助手 **0** / 工具 453；修复后 你 9 / 助手 52 / 工具 97）
- 现在统一由 `messageContent()` 处理不同记录类型的形状
  （`user/message` → `data.content`；`assistant/message`、`tool/result` → `data.message.content`）

> 附带效果：助手文本回来后转录更容易达到 20 万字符的上限，界面会显示「已截断」
> （截断标记本来就有，这里只是提醒：大会话看到的是前一部分）。

## 0.2.2 — 2026-09-12

### 更快：打开面板改成「轻量载入」

- **默认顺序改为「最近活动↓」** —— 最近用过的归档会话排在最上面（顺序按钮仍可切换，选择会记住）
- 打开面板**不再解压任何转录**：每行的标题 / 首条消息 / 时间改从 DSH 自己的**投影缓存**
  （`<DSH_HOME>/storages/session_projcache/`）读取，外加一次 `stat`
  - 实测（9 个归档会话）：**4ms**；优化前 **333ms** —— 约 **80 倍**
  - 只有**没有**投影缓存的会话（本机从未打开过的）才回退到解压**它自己**，代价可控且罕见
- **消息数改为"点开才补"**：投影缓存里的计数与转录**口径不同**
  （`titleInput.count` 是送标题生成的提问数、`turnOutline.turns` 是**回合数**，
  而转录里数的是 `assistant/message` **条数** —— 实测同一会话 9 vs 135）。
  所以轻量列表**不显示计数**，避免悄悄换口径；点开该会话后，计数会补回那一行（也不再请求列表）
- 状态栏会说明「轻量载入：点开某个会话才读它的内容」

### 内部

- 顺序切换与状态栏文案改为共用一个函数（此前点排序会把「轻量载入」提示弄丢 —— 测试抓到）
- client_harness：断言改为「默认最近优先」，并新增「点开后补全计数且不多请求列表」的断言

## 0.2.1 — 2026-09-11

### 新增：列表「顺序」切换按钮

- 面板顶部多了一个「**顺序**」按钮，点一下换一种排法，循环切换：
  **归档顺序 → 最近活动↓ → 最近活动↑ → 标题**
- 选择会**记住**（浏览器 `localStorage`），下次打开还是它
- 排序在**客户端**完成：host 返回的归档顺序不变，每行自带的
  `lastActivity` / `createdAt` / `title` 足够重排，**不会因此多读一次归档**
- 状态栏会显示当前用的是哪种顺序（含一句大白话说明）

### 内部

- 离线测试的假 DOM 修正：`textContent = ''` 现在会**真的清空子节点**（真实浏览器的行为）。
  之前假 DOM 只是赋值、不清 children，于是列表重渲染时节点在测试里累积、浏览器里却正常
  —— 新加的排序测试第一次跑就把它暴露出来了。
- client_harness 新增 8 条断言（默认顺序、四种模式循环、状态栏文案、不重复请求）

## 0.2.0 — 2026-09-11

### 新增：「影响面」只读体检

每个归档会话多了一个「**影响面**」按钮，列出这段对话在你的电脑上留下过什么：

- **产出 / 修改的文件**：路径、**新建还是修改**、**现在还在不在**、大小、最后修改时间、被改过几次
- **执行过的命令**：按 **安装依赖 / 克隆仓库 / 下载 / 其它** 分类高亮，附命令自带的描述与失败标记
- **派生出去的会话**：**小助手（子代理，界面不可见）** 与 **分支（fork，界面可见）** 分开标注
- 每一步都有**大白话解释**，按每条的实际状态生成（不是套话）
- 新增 host 路由方法 `impact`

**只读**：不修改任何数据；文件只做"还在不在 / 多大 / 什么时候改的"三项检查，不读内容。

> 依赖**不会**被自动卸载 —— 面板只给清单，是否清理由你决定（一个软件包可能别处正在用）。

### 修复

- **「小助手」与「fork 分支」不再混为一谈**：`parentSession` 被两者共用，之前把 fork（界面里**看得见**
  的正常会话）也标成"界面里看不见的小助手"，是错的。现在按头部 `origin` 区分。
- **信标不再硬编码作者机器路径**：默认落系统临时目录（`%TEMP%\dsh-archive-browser.log`），
  可用 `ARCHIVE_BROWSER_BEACON` 指定路径或设成 `off` 完全关闭。
  之前写死在作者工作区里，在别人机器上会静默失效。

### 内部

- 命令分类在匹配前**剥掉引号内字符串** —— 否则 `"=== test outbound (curl/...)"` 这类横幅会让整条命令
  被误判成"下载"（实测把误判从 16 条降到 10 条）
- 截断标记不再把"重复修改同一文件"误报成结果被截断
- 面板加**热重载自保**：`buildPanel()` 先清掉遗留面板，避免 client 半热重载后叠出第二个面板
- 离线自测新增 18 条断言（影响面请求/渲染、命令分类、大白话层、fork 与 subagent 区分）

## 0.1.0 — 2026-09-11

- 首个版本：**查看内容** / **恢复到侧边栏** / **引入当前对话** / **岔出继续对话**
- host + client 双半结构；归档面板用原生 DOM 实现（规避 slot 条目"退位"问题）
