# SillyTavern 资源管理器 · v1.0 → v2.5.6 更新汇总

> 更新周期：2026-08-09 ~ 2026-11-29
> 技术栈：Electron + Vue3 + Tailwind + ECharts

---

## 🚀 v2.5.6 · 下载测速选源 + 配置/临时文件止血（2026-11-29）

> 需求来源：①「现在下载速度如同龟速」；②全项目体检发现的两处「只增不减」（DF-34 / DF-35）。

### 🚀 酒馆下载：按**实测吞吐**选源 + 龟速自动换源（PK-35）

- 根因（实测同一天，真实网络）：**延迟 ≠ 速度** ——
  GitHub 直连 676ms / **2.84 MB/s**；`gh-proxy.com` 875ms（延迟更低）/ **0.13 MB/s**；`hk.gh-proxy.com` 1917ms / 0.14 MB/s。
  旧 `pickDownloadOrder()` 按 HEAD 延迟排序 ⇒ 会把 0.13 MB/s 的镜像排到 2.84 MB/s 的直连前面。
- 新增 `main/downloadSpeedPlan.js`（纯函数 + 10 条单测）：
  - `rankByThroughput()`：有吞吐按吞吐降序，没测到退化为延迟排序（**零回归兜底**）；
  - `shouldSwitchSource()`：**3 秒滑动窗口** + 自适应阈值 `max(100KB/s, 最优源实测速度 × 0.4)`；
  - `pickNextCandidate()` / `formatBps()`。
- `stManager.probeThroughput()`：`Range: bytes=0-1.5MB` 真读字节算 bps，**与 HEAD 并行发起**
  （串行会白等 2.5s；实测网络阶段仍 4.0~4.1s，与改造前持平），硬超时 2.5s。
- `downloadZip()`：每 3 秒结算窗口，低于阈值 → **保留 `.part` 片段**换下一个源（支持 Range 续传 / 否则重下）。
- 镜像表补 `hk.gh-proxy.com`（实测唯一支持 Range 的可达镜像，续传兜底）。
- 实测：慢镜像排第一 **77.4s → 25.7s**（9.5s 触发换源）；正常路径 36.7MB **16.6s / 2.26 MB/s**；
  全流程一键安装（真下载+真解压+真 npm）**44.8s**，`success=true`。

### 🧹 DF-34：原子写 `.tmp` 清扫漏 `chat_store` / `memory_store`

- 现象：userData 积 **28 个 / 21.83 MB** 的 `chat_store.json.<pid>.<seq>.tmp`（最早 2026-09-19）。
- 根因：启动清扫正则只列 `app_config|snapshot_config|tavern_manager_config` 三类；
  另外两类同样走 `atomicWriteJson`，写盘被强杀/关窗竞争时的残留**永远无人回收**。
- 修复：规则抽到新增 `main/configMaintenance.js`（5 类白名单 + **1 小时年龄守卫** + 逐项容错）。
- 验证：真实启动 `[配置维护] 已清理 28 个原子写残留 tmp`，**28 → 0**；单测 5 条。

### 🧹 DF-35：`app_config.json` 的卡片路径键只增不减

- 现象：配置 **3.42 MB / 27,881 条**（`cardImportTimes` 21,303 + `cardOverlays` 6,578）；
  按库归组 + 逐条 `fs.existsSync`：「万卡测试」库 **10,000 条 100% 已不存在**。
- 修复：主进程新增 IPC `sys:findMissingCardKeys`（**只读自身配置、不改写**；只有 `ENOENT/ENOTDIR` 判缺失，
  `EACCES/EBUSY` 保守保留）+ 渲染层 `pruneMissingCardKeys()`（纯函数 `js/utils/configPrune.js`）闲时剔除并走唯一落盘中枢。
- 验证：真实启动剔除 **10,041 条**（27,881 → 17,840），配置 **3.42 → 2.68 MB**，
  `I:\03` 压测库 17,678 条有效键**全部保留**，剩余失效键 **0**；单测 7 条。
- 取舍：**没做 LRU 上限** —— 会把「切走但还想切回」的库当可淘汰项（有效数据），与「无损」冲突；
  根治方向是「按库根分表」，留待后续。

### 🧪 测试与门禁

- 新增单测 22 条：`downloadSpeedPlan`(10) / `configPrune`(7) / `configMaintenance`(5)。
- 全量 `npm run check`：**1594 / 1594** 用例全绿 + 4 守卫（batch-read / scope 137 文件 / dedupe / bindings 58 SFC）。
- 真实启动冒烟无 `Vue 错误`、无 `render-process-gone`；全流程一键安装端到端 `success=true`。

### 🧽 仓库卫生（不对外）

- 清除 `C盘整理/`（13 文件）与 `_launch.tmp.bat`（219B 临时脚本）的**全部历史**（`git filter-repo`），
  远端 `master` / `v2.5.0` / `v2.5.5` 均已重写并强推（GitHub API 对这两处路径返回 404）。
- 删除 27 个遗留会话检查点引用（`refs/agents/*`，本地独有）；仓库 **320.83 MiB → 153.47 MiB**。
- 清理 `dist*/`（5.4 GB 旧产物）、`.ruff_cache/`、`AGENTS.md.20260921.bak`、`vendor/`；项目目录 5.6 GB → 176 MB。

---

## 🚀 v2.5.5 · 查重批量清理 + 自动分组修复 + 酒馆安装器硬化（2026-11-16）

> 需求来源：①「一千多组重复文件一个一个删太累、还会报错」；②「自动分组和方案冲突，分组后文件名字没变」；
> ③ 无依赖新机上「一键装酒馆」连环失败（体检崩溃 / 依赖 EINVAL / 没进度 / 取消锁死）；④「下载要能看到数值进度」「关掉软件后别从头再下」。

### 🔁 查重引擎：批量清理与规则化勾选（P1~P5，四个查重窗口通用）

- 新增 `js/utils/dedupeBatch.js`（判定纯函数）+ `test/dedupeBatch.test.mjs`(19)
  - **保留策略 5 选 1**：最旧 / 最新 / 最大 / 最全（条目最多）/ 推荐（评分）
  - **处理范围 3 档**：只处理 L0（完全重复）/ L0+相似 / 全部
  - 跳过原因码（该组未勾选 / 无可删项 / 受保护 …）逐条可追溯
- 新增 `js/components/DedupeBatchBar.vue`：四窗（角色卡 / 世界书 / 预设 / 内容）共用一条工具条
  - 组选择行：☑ 全选 / ☐ 全不选 / ↔ 反选 / 已选 X/Y；✅ 只选 L0 / ⚠️ 只选相似 / ⚠️ 只选仅同名
  - 「预演」只读、任何时候可点；「执行」按批处理（分批 + 单批 30s 超时 + 中止 2s 强制解锁）
  - 失败清单可**逐条归因**（哪个文件、什么原因）→ 支持「重试失败项」「移除失效条目」
- 新增 `main/trashManifest.js` + IPC `sys:trashFiles` / `sys:restoreFromTrash`
  - 回收站清单记录「原路径 ↔ 回收站文件」，**支持「↩️ 撤销本次」整批还原**
  - 回收站目标名改为「时间戳 + 随机段 + 存在即递增」，杜绝撞名互覆（AR-82）
- 执行状态机：`exec.running` 一律 `try/finally` 复位；重扫即清空旧计划（AR-80 / AR-81）

### 🗂️ 卡片自动分组修复（DF-30 / DF-31 / DF-32）

- `physicalGroupOf()`：判定「已手动分组」读**磁盘 `subFolder`**，不再被覆盖层残留 `category` 误判（DF-30）
- 规则名统一过 `sanitizeFolderName()`：`游戏/异世界` 与磁盘 `游戏_异世界` 视为同一组（DF-31）
- 执行后把新分组补进 `customCategories`，侧边栏立即可见（DF-32）

### 🛠️ 酒馆安装器：从「装不上 / 看不懂」到「装得上、看得清、能续传」

| 缺陷 | 修复要点 |
|---|---|
| AR-83 体检 100% 报 `summarize is not defined` | 改调 `summarizeChecks`；`guard:scope` 默认扫描扩到 `main/`（118 → 134 文件） |
| AR-84 依赖安装必失败（`spawn EINVAL`） | 新增 `main/spawnPlan.js`：`.cmd/.bat` 走安全包装，最终定为 `node.exe + npm-cli.js`（Windows CVE-2024-27980） |
| AR-85 依赖安装无进度 / 取消没反应 | `runStreamed` 加心跳（每 5s「已用 N 秒｜已装 M 个包」）；UI 传 `activeTaskId`；取消统一翻译成 `-3` → 显示「已取消」 |
| AR-86 取消后按钮全灰、弹窗关不掉 | 取消升级为「标记 + abort fetch + 杀子进程 + 阶段检查点」；`tar` 登记进 running；UI 加 `cancelling` 逃生口 |
| AR-87 下载无任何数值进度 | 新增 `main/downloadProgress.js`；改流式写 `.part`，250ms 节流推「37% · 13.6 MB / 36.7 MB · 1.1 MB/s」 |
| AR-88 体检「必须修复」看不懂 | 新增 `main/dirStatePlan.js` 区分 5 种目录状态（空目录=可以安装，不再报错）；体检不再早退；新增**问题详情弹窗** |
| AR-89 关掉软件就得从头再下 | 新增 `main/downloadResume.js`：`.part` + `.part.json` + `Range` 续传；实测直连不支持 Range，自动挑支持 206 的镜像；10 秒测速守卫防止「续传反而更慢」 |

- 新增 `main/networkPlan.js`：**先测网络再选源**（并行 HEAD 探测 GitHub 直连 / 各镜像 / npm 官方与镜像，4s 超时），按实测耗时排序；npm 走 `--registry` 国内镜像
- 下载安全：首块 `PK` 魔数校验、`content-length` 不一致判为不完整、收尾用 zip EOCD 校验兜底

### 🧪 测试与门禁

- 单测新增：`dedupeBatch`(19) / `dedupeBatchGroupState`(5) / `dedupeBatchExecute`(4) / `trashManifest`(7) /
  `spawnPlan`(10) / `networkPlan`(9) / `downloadProgress`(11) / `downloadResume`(12) / `dirStatePlan`(7)
- 全量：`npm run check` = 4 守卫 + **1572 用例**（114 个测试文件）全绿
- `scripts/check-undefined-scope.mjs` 覆盖 `main/`，并加门禁用例防回退

---

## 🛠️ v2.5.0 · 桌面版酒馆一键安装 / 升级 / 启停 / 两档卸载（新功能 + 改名）（2026-10-26）

> 需求来源：「软件功能已超越『角色卡高级管理中心』这个名字」，且「要能一键装酒馆，才算管理器」。

### ✨ 新增：桌面版酒馆安装器

**入口**：工具菜单 `tools.stInstall` → `StInstallModal.vue`。

- **目录检测** — `stManager.inspect()`
  - 依据 `server.js` / `public/` / `data/` / `config.yaml` / `package.json`
  - 判定 `ready` / `incomplete` / `notFound`
  - 同时读版本、git 状态、`node_modules`、数据规模
- **一键安装** — `stManager.install()`
  - codeload 下载 `release` 分支 zip
  - 镜像回退：`ghfast.top` → `gh-proxy.com`
  - **系统自带 `bsdtar` 解压**（零新依赖）
  - `npm install --omit=dev` → 写 `_jsk-runtime/runtime.json`
- **配套 Node** — 三层兜底
  - L1 `node --version` 检测
  - L2 `winget install OpenJS.NodeJS.LTS`
  - L3 官网引导按钮
- **启停**
  - `startServer()` spawn 绝对路径 node，**TCP 探活**判定就绪
  - `stopServer()` 走 `taskkill /T /F`
- **升级**
  - 有 `.git` → `git pull --ff-only`
  - 否则先 `backupData()` 再 zip 覆盖
  - 两种情况都**保留 `data/` 与 `config.yaml`**
- **两档卸载**
  - mode 1：只删程序（保数据）
  - mode 2：连注册表 + userData + `_jsk-runtime` 一并清

### 🔴 本版修复的关键缺陷

#### 0. 打包版一启动就崩溃：`Cannot find module './js/utils/pluginInstallUrl.js'`（P0 · 发布事故）

- **现象**：安装包里双击启动 → 弹「A JavaScript error occurred in the main process →
  Cannot find module './js/utils/pluginInstallUrl.js'」，**软件根本打不开**。
- **根因**：`package.json` 的 `build.files` 是**白名单**，只有列进去的文件才进 `app.asar`。
  本版 `main.js` 新增了 `require('./js/utils/pluginInstallUrl.js')`、
  `main/stManager.js` 新增了 `require('../js/utils/stInstallCore.js')`，
  但白名单里只单独列了一个旧的 `js/utils/simhash64.mjs` —— **这两个文件没被打进包**。
- **为什么源码版测不出来**：`electron .` 直接读磁盘，`js/utils/` 本来就在，
  require 永远成功；只有**装完包真跑**才会暴露。
- **修复**：白名单按目录整体包含 —— `js/utils/simhash64.mjs` → **`js/utils/**/*`**
  （`js/utils` 仅 58 文件 / 670 KB，整体包含代价可忽略）。
  ⚠️ **纪律：主进程新增依赖时，一律用目录通配，禁止逐个文件列白名单** —— 漏一个就是启动崩溃。
- **新增防线**：`scripts/check-asar-completeness.mjs`
  - 解析 `main.js` / `preload.js` / `main/**/*` / `js/utils/**/*` 里所有相对 `require`；
  - 逐条到 `app.asar` 条目表里核对（含 Node 的 `.js` / `.json` / `index.js` 补全规则）；
  - 缺失即列出「哪个文件 require 什么、期望 asar 里有什么」并以退出码 1 阻断发版。
  - **有效性已反向验证**：拿坏包跑，精准报出这 2 处；修复后跑，`13 处 require 全部找到`。
- **发布处理**：已按用户决定**保持 2.5.0 同号重发**（非新开 2.5.1）。
  ⚠️ 已知代价：已经装了坏 2.5.0 的用户**不会**收到自动修复
  （electron-updater 按版本号比较，同号不重下），需手动重新下载。

#### 1. 世界书 / 会话统计恒为 0（DF-76）

- **现象**：真实酒馆 `inspect()` 返回 `worldbooks: 0, chats: 0`，而实际有 108 本世界书、170 个会话。
- **根因**：`inspect` 里自写的目录遍历只按 `characters` 求和，`worlds` / `chats` 根本没实现；
  `inventory` 里的另一份实现又只取 `chats` **目录第一层**文件，而真实结构是 `chats/<角色名>/*.jsonl`（隔了一层）。
- **修复**：抽出统一 `countStData(dataDir)`（`main/stManager.js:109`），
  递归按目录名宽松匹配 `characters` / `worlds` / `chats` / `group chats`，两处调用点共用。
- **验证**：真实库 `E:\AI\SillyTavern` → `cards: 40, worldbooks: 108, chats: 170`。

#### 2. 服务明明已启动，却报「30 秒内未监听端口」（DF-77）

- **现象**：点「启动酒馆」等 30 秒后提示失败；但浏览器打开 `localhost:8000` 一切正常，进程也还活着。
- **根因**：`isPortBusy(port)` 用 `net.createServer().listen(port, '127.0.0.1')` 判断，
  而 Node/酒馆绑定的是 **IPv6 通配 `::`** —— 二者**不冲突**，`EADDRINUSE` 永不触发 ⇒ 恒返回「不忙」⇒ 永远等不到就绪。
- **修复**：新增 `isPortListening(port)` 做**主动 TCP 连接**探测（`net.connect` + 1.2s 超时），
  启动等待与会话状态查询都改用它；等待上限同时放宽到 180 秒并每 10 秒回报进度（大库首启确实慢）。
- **验证**：修复前 180s 超时失败 → 修复后 **6725ms 返回成功**；`stop()` 后端口立即关闭，
  `status()` 正确返回 `running:false`。

#### 3. 注册表清单可能误删系统软件（高危）

- **现象**：新增的 `st:uninstallEntries` 初版把
  `listUninstallEntries()` 的 **`entries`（全机 318 项）** 整包返回给渲染层，
  包含 Intel、.NET SDK、Python 等系统软件。
- **根因**：`listUninstallEntries()` 返回的是 `{ entries, owned, skipped }`，
  `entries` 是**全量扫描结果**，只有 `owned` 才是白名单命中的归属项；IPC 层取错了字段。
- **修复**：IPC 只回传 `owned`（可清理项）与 `skipped`（被排除项，供界面说明），并附 `totalScanned`；
  **绝不**把全量交给渲染层。
- **验证**：真实环境扫描 318 项 → `items: []`、`skipped` 精确命中
  Chrome 安装的 PWA（`DisplayName=SillyTavern, Publisher=Google\Chrome`），
  `reason: 属于浏览器安装的网页应用（PWA），非本软件创建` ⇒ **不删**。

#### 4. `getServerStatus()` 回到「未运行」（DF-78）

- **现象**：应用重启后，即使用户自己用 `start.bat` 起了酒馆，界面仍显示未运行。
- **根因**：`getServerStatus()` 只读内存里的 `serverProc`，进程外启动或应用重启后该引用为 `null`。
- **修复**：改为 `async`，除 `serverProc` 外**再探一次端口**，任一成立即 `running: true`；
  新增 `tracked` 字段区分「本软件托管」与「外部已在跑」。
  `main.js` 调用处同步 `await`。

#### 5. 全局 `fade` 过渡不收敛 → 隐形遮罩吞点击（AR-78）

- **现象**：连续开关若干弹窗后，界面**看不出任何异常**，但点哪都没反应。
- **取证**：CDP 抓 DOM 发现多个 `div.fixed.inset-0` 残留 ——
  `opacity: 0`（看不见）却 `pointer-events: auto`（照样吃点击）；
  `elementFromPoint(100,700)` 命中的正是其中一个 `z-[110]` 遮罩。
  实测连续开关「命令面板 → 整库冷备 → 一键质检」可叠出 **3 层隐形遮罩**。
- **根因**：`css/style.css` 用 `transition: opacity .4s` 做淡出，**`transitionend` 在部分场景下不触发**
  （元素 opacity 已归 0、视觉上动画跑完了，但 Vue 的离场钩子等不到结束回调），节点永久留在 DOM。
  触发与节奏/并发相关 —— 慢速单个操作往往正常，快速连续开关命中率高，故长期未被发现。
- **修复**：① `fade` / `slide-up` / `toast` 三组过渡**全部改用 CSS `animation`**
  （animation 由时间驱动，`animationend` 必定触发，不依赖属性是否真的变化）；
  ② 所有 `*-leave-active` 统一加 **`pointer-events: none`** 兜底 —— 将来若以别的方式残留也绝不吞点击。
- **验证**：修复前 6 个弹窗只有 2 个能干净关闭 → 修复后 **6/6 全绿**；
  另注入 `fade-leave-active` 探针层，实测 `pointer-events: none` + `elementFromPoint` 穿透。
- **覆盖面**：29 处 `<transition name="fade">` 共用同一套全局样式，改一处 CSS 即可全覆盖。

#### 6. 弹窗内「选择目录…」点了没反应（AR-77）

- **根因**：`App.vue` 的 `setup()` 末尾是 `return ctx;` —— **模板能访问的一切必须先放进 `ctx`**。
  `selectGenericFolderForSt` / `stNotify` 定义了却漏进 `ctx` ⇒ 模板解析为 `undefined`
  ⇒ `StInstallModal.pickDir()` 首行 `if (!props.selectFolder) return;` **静默返回**。
  同一遗漏还让 `:notify` 失效，弹窗内所有 toast 一起失声。
- **修复**：① 两个回调补进 `ctx`；② `pickDir` 不再静默 `return`（缺 props 时 toast + 写日志）；
  ③ `dialog:selectGenericFolder` 补**父窗口**（避免对话框跑到主窗口背后）并加 `createDirectory`；
  ④ 新增 `test/appCtxExposure.test.mjs`（4 例）扫「模板引用的标识符是否都在 ctx 里」，
  227 个绑定零误报，并反向验证过（撤掉修复能精确报出两个缺失名）。
- **为何原防线没拦住**：`ctx_exposure.py` 只扫 `ref/computed/reactive`，**扫不到箭头函数**。

### 🔌 插件预览：真实 ESM 重构 + 宿主桩自动生成 + 链接安装

> 本版之前，插件预览是「桩模拟」：用一把万能 Proxy 假装宿主环境。
> 结果是大量插件点开即白屏或报一堆莫名其妙的错，逐个人肉修根本修不完。

#### 1. 改为真实 ES Module 加载

- **删掉 `js/plugins/esmModules.js` 等桩模拟代码（约 700 行）**，改为真正的模块加载：
  - 生成 `<script type="importmap">` 把裸说明符（`jquery` / `lodash` / `handlebars` 等）
    与酒馆根路径（`personas.js` / `script.js` 等 27 项）映射到宿主桩；
  - 用 `<script type="module">import('app://…/__jsk_plugin_res__/<previewId>/<entry>')`
    加载真正入口；
  - 入口由插件的 manifest 决定，不再是「猜哪个文件像入口」。
- 副作用收益：`test/preview.js`、`dev/ui-lint.js` 里那种顶层 `await` 报
  `Uncaught SyntaxError: Unexpected reserved word` 的问题自动消失（真实 ESM 自然支持）。

#### 2. 宿主桩改为自动生成（不再手写、不再漏）

- 新增 `scripts/gen-host-stubs.mjs`：从真实酒馆源码
  （`public/scripts/st-context.js` + `public/scripts/**/*.js` 的全部 export + `events.js`）
  提取宿主 API 清单，产出 `js/plugins/hostStubs.generated.js`
  （**4443 行 / 约 271 KB**）：
  - `CONTEXT_MEMBERS` **155** 个上下文成员
  - `EVENT_TYPES` **104** 个事件类型
  - `HOST_MODULE_EXPORTS` 去重后 **2044** 个模块导出
- 升级酒馆后重跑一次脚本即可同步新接口，不必等有人踩坑才补。

#### 3. 逐条修掉的加载失败（都是实测撞出来的）
- **`fetch(new URL('./x', import.meta.url))` → `Failed to fetch`**
  - 根因：`__jskMeta.url` 硬编码成 `file:///plugin/dist/bundle.js`
  - 修法：改为资源代理 URL `app://…/__jsk_plugin_res__/<previewId>/index.js`
- **`Cannot read properties of undefined`（指向一段奇怪的匿名函数）**
  - 根因：万能 Proxy 污染了 `$.fn` 的原型链
  - 修法：删除 `obj.__proto__ = getPrototypeOf($.fn)`，显式镜像 `NATIVE_EL_METHODS`
- **RedBird 报 `Cannot read properties of undefined (reading 'redbird_tools')`**
  - 根因：`extensionSettings` / `extension_settings` 缺失
  - 修法：`getContext()` 补齐并**做成 getter**（防止定义时就把 `undefined` 捕获进去）
- **随机指令 → `Maximum call stack size exceeded`**
  - 根因：`chatMetadata: {}` 每次返回新对象，触发 `render ↔ refresh` 互相递归
  - 修法：绑定到稳定的 `window.chat_metadata` 引用
- **ST-iPhonie 误判「需要 1.13.2+」**
  - 根因：`generateRaw` 缺失
  - 修法：补桩，另补 `generateQuietPrompt` / `messageFormatter` /
    `getExtensionPrompt` / `eventSourceFull`
- **`Failed to fetch dynamically imported module`（报错指向入口，真凶不明）**
  - 根因：插件向上越界 import（`../../../../../script.js`）读不到
  - 修法：`app://` 对读不到的 `.js/.mjs` 返回 `buildUnknownJsStub()` 万能桩
    （导出 `$` / `getContext` / `eventSource` / `chat` /
    `SlashCommandParser` / `DOMPurify` 等）
- **预览显示「无法预览：插件无可运行脚本。」**
  - 根因：`watch(activePlugin)` 切走再切回时不重建
  - 修法：记住 `wasOnEffect` 并在效果页自动 `buildPreview()`

> ⚠️ **反复踩了 5 次的坑**：`hostStub.js` 的模板字符串里，注释中出现**裸反引号**会截断整个桩块，
> 报错位置指向完全无关的代码。已加 `test/hostStubTemplateSafety.test.mjs` 兜底。

#### 4. 插件链接安装

- `js/utils/pluginInstallUrl.js`（25 例单测）：`parseInstallUrl()` 识别
  `github-repo` / `zip` / `single-file` / `unknown`，解析 owner/repo/branch/subdir；
  `gitHubZipUrl()` 拼 codeload 地址；`pickPluginRoot()` 从解压结果里找真正的插件根。
- 主进程 `plugin:installFromUrl`：下载 → 解压（系统自带 `bsdtar`）→ `pickPluginRoot` → 移入插件库。
- 🔴 **跨盘修复**：目标盘与暂存目录不同盘时 `rename` 抛
  `EXDEV: cross-device link not permitted`；改为 `moveDir()`（rename 失败降级 `cp` + `rm`），
  并优先把暂存目录建在**目标盘**的 `.jsk-install-tmp`。

### ✨ 新增：自动查找本机已安装的酒馆

**入口**：`StInstallModal` 里「① 安装位置」→ **🔍 自动查找**；弹窗打开时若没记过目录也会自动跑一次。

- **分层扫描**（`stManager.scanForSillyTavern`）：
  1. 枚举所有存在的盘符 → 盘根 + 一级子目录 + 二级子目录（覆盖 `D:\SillyTavern`、`D:\AI\SillyTavern`）
  2. 用户目录（桌面 / 下载 / 文档，含中文名）+ 其下一到两层
  3. 常规扫描**一个都没找到**时，自动再跑一次 `deep` 模式（多一层）
- **性能**：时间预算 20s / 60s，每目录子项上限 500；
  跳过 `node_modules` / `.git` / `Windows` / `$Recycle.Bin` 等。
  本机实测：扫描 8 个盘共 **1026 个目录，0.5 秒**完成并找到 `E:\AI\SillyTavern`。
- **严格判定**（`stInstallCore.isStRootStrict`）：只认 ① `package.json` name === `sillytavern`
  或 ② `server.js` + `public/` 同时存在。
  ⚠️ **不能用宽松的 `detectSillyTavern` 扫全盘** —— 它对「命中 3 个特征」也放行，
  而普通 Node 工程同样常备 `package.json` + `src` + `data`，会报出一堆假酒馆（已用单测钉住这个对比）。
- **结果处理**：找到 1 个 → 自动选中并检测；多个 → 列表让用户挑；0 个 → 明确提示可手动选或直接安装。
- **新增 IPC**：`st:scan`（`preload` 暴露 `st.scan()`）。

### 🔴 本轮顺带修掉的 3 个隐患

1. **升级按钮误触会真的拉代码**
   - **现象**：实测中「⬆️ 升级」与「⬇️ 一键安装」处在同一位置，DOM 重渲染后极易被误点，
     且一点就真的执行 `git pull`，用户毫无确认机会。
   - **修复**：`doUpdate()` 前加 `confirm`，弹窗里明确列出目录与「角色卡/世界书/聊天记录不会被删除」。
2. **`git pull` 可无限挂起**
   - **根因**：`runStreamed()` 没有超时；`git pull` 遇到需要认证时会静默等待输入，
     于是「正在 git pull…」永不结束、`busy=true` 连带弹窗都关不掉。
   - **修复**：`runStreamed()` 支持 `opts.timeoutMs`（超时进程树强杀，返回 `-2` 以区分普通失败）；
     `git pull` 传 180s 超时并设 `GIT_TERMINAL_PROMPT=0` 禁止交互式凭据提示。
3. **已安装的酒馆被提示「请换一个目录」**
   - **现象**：自动查找到的已装酒馆，状态行下面还挂着
     「⚠️ 该目录已安装酒馆，请改用『升级』或换一个目录」。
   - **根因**：`checkPath` 的这句 reason 是给**准备新装**场景写的，检测路径时无差别显示。
   - **修复**：`recheck()` 先 `inspect` 再 `checkPath`；当目录本身就是已装酒馆（`ready`/`running`/`incomplete`）
     且 `stRoot` 一致时，不再显示这类警告。

### � 新增：环境体检（检查酒馆环境）

**入口**：`StInstallModal` 里「① 安装位置」→ **🩺 检查环境**（选中目录后出现）。

把「装完之后跑不起来」的常见成因一次性摆出来，而不是等点「启动」失败后只丢一句含糊错误。
**10 项检查**（每项带 `ok` / `warn` / `error` + 详情 + 修复建议）：

| 项 | 检查内容 | 判失败/告警的依据 |
| --- | --- | --- |
| 程序文件 | `server.js` / `public/` / `package.json` | 缺任意一个 → error（装不完整） |
| 酒馆版本 | `package.json` 的 version 与 `engines.node` | 无 version → warn |
| Node.js | 版本是否 ≥ 20 | 未装 / 过低 → error |
| 依赖包 | 是否有 `node_modules`，抽查 `express`/`yaml` | 缺核心包 → error；条目 < 50 → warn |
| 配置文件 | `config.yaml` | 不存在 → warn（首次启动会自动生成） |
| 数据目录 | `data/` 及卡/书/会话计数 | 不存在 → warn（全新安装属正常） |
| 端口 | 8000 是否被占 | 被**非本软件**进程占用 → warn |
| 磁盘空间 | 所在盘剩余 | < 2GB → error；< 5GB → warn |
| git 状态 | 是否 git 仓库、是否有本地改动 | 有未提交改动 → warn（升级会冲突） |
| 运行状态 | 当前是否在跑 | —— |

- **结论一句话**（`summarizeChecks`）：有 error → 「发现 N 个必须修复的问题」；
  只有 warn → 「可以正常运行，但有 N 项建议留意」；全绿 → 「一切正常」。
- **新增 IPC**：`st:diagnose`（`preload` 暴露 `st.diagnose()`）。
- **配套改造**：`runOnce()` 支持 `{ timeoutMs, cwd }`（原先只接受数字超时）；
  新增 `getFreeBytes()` 与 `safeReaddir()` 供体检复用。
- **本机实测**：真实酒馆 **2.9 秒**完成 10 项检查，准确报出 `node_modules 454 个条目`、
  `40 卡 / 108 书 / 170 会话`、`剩余 118.7 GB`，并抓到 `git 有 4 处本地改动`（升级会冲突）。

### 🎯 新增：检查更新（解决「已是最新版还让我升级」）

**用户反馈（原话）**：「本地已经是最新版本了点击升级后怎么还要升升级」

- **根因**：UI 原本 `v-if="!isInstalled"` 显示「安装」，`v-else` 一律显示「⬆️ 升级」——
  **完全没有「比较远程版本」的逻辑**。于是只要装了酒馆，按钮永远是「升级」；
  升级成功、关掉再打开，按钮还是「升级」，用户无从判断到底升没升到最新。
- **修复**：新增 `stManager.checkUpdate()`（IPC `st:checkUpdate` / `preload` 的 `st.checkUpdate()`）：
  - 远程版本两条来源：① git 仓库用 `git ls-remote --tags --refs origin`（只取引用、不下载代码）；
    ② 非 git 仓库或上面失败时回退 GitHub API `releases/latest`。
  - 返回 `{ currentVersion, latestVersion, hasUpdate, source }`。
- **UI 三态**：
  | 情况 | 按钮表现 |
  | --- | --- |
  | 有新版本 | `⬆️ 升级到 v1.19.0`（点后升级，升完自动复查） |
  | 已是最新 | `✅ 已是最新版 v1.19.0`（**灰掉不可点**） |
  | 查不到（网络失败） | 保持 `⬆️ 升级` 可点，不阻断用户 |
  - 另加 `🔄 检查更新` 小按钮，可随时手动复查。
- **版本比较必须按数字**：新增 `compareSemver()` / `pickLatestVersion()`（`stInstallCore.js`）。
  ⚠️ 不能用字符串排序 —— `'1.9.7' > '1.19.0'` 在字典序下成立，但语义上 1.19.0 才是新版（已用单测钉住）。

### 🧪 测试

- 新增 `test/stScan.test.mjs` **13 例**：
  - `isStRootStrict` 5 例：`server.js + public` 判定、`package.json` name 判定、
    普通 Node 工程**不得误判**、单一特征不够、名字相似但不同不得放行；
  - `summarizeChecks` 4 例：全绿 / 只有 warn / 有 error 时结论优先级 / 空与非法输入不崩；
  - `compareSemver` 3 例 + `pickLatestVersion` 1 例：逐段数字比较、`v` 前缀与缺段容忍、
    `1.19.10 > 1.19.9` 回归、非法 tag 过滤。
- 全量 `npm test`：**1476/1476 通过**；`guard:scope` 0 违规。

### 🎨 改名：SillyTavern 角色卡管理器 → **SillyTavern 资源管理器**

- 改动面：`package.json` 的 `productName` / `description`、
  `HeaderBar.vue` 标题、`index.html` 的 `<title>`。
- **`package.json` 的 `name` 保持 `sillytavern-card-manager` 不变** ——
  它决定 `app.getPath('userData')`（`%APPDATA%\sillytavern-card-manager`），改动会**丢掉所有用户配置与记忆库**。
- 版本号 `2.4.6` → `2.5.0`。

### 🧪 测试

- 新增 `test/stInstallCore.test.mjs` **29 例**（目录识别、Node 版本判定、路径校验、卸载归属过滤、清单构建、字节格式化）。
- 全量 `npm test`：**1459/1459 通过**；`npm run guard:scope` 0 违规。

---

## 🗂️ v2.4.6 · 拖拽导入按内容分流：世界书进世界书库、预设进预设库（AR-75 / P0）（2026-10-25）

> 用户实测：「拖动导入世界书是角色卡，拖动导入预设也是角色卡；拖动导入后预设库没有、角色卡库也没有」。

### 🔴 缺陷（AR-75）

- **拖拽导入完全不区分文件类型**。`useCardCrud.handleDrop` 拿到文件后直接
  `file:copyToLibrary` 把**所有**文件复制进卡库目录，再走 `parseAndAddCard`；
  而后者内部的 `isCharacterCardData` 会拒绝非角色卡 ⇒
  - 世界书 / 预设：**已复制进卡库但没入库** ⇒ 卡库目录里多出解析不了的垃圾文件（用户感知："是角色卡"）；
  - 世界书库 / 预设库：**完全没有变化**（用户感知："没有"）。

### ✅ 修复

1. **新增 `js/utils/dropRouter.js`（纯函数，15 条单测）**
   - `isCardLike(data)` —— 相判角色卡（供排除用；严格校验仍在 `parseAndAddCard`）
   - `looksLikeWorldbook(data)` —— 顶层 `entries`（字典/数组）/ `data.entries`
   - `looksLikePreset(data)` —— `prompts` / `prompt_order` / `wrap_in_quotes` / `temperature`+`max_context`
   - `classifyDroppedJson(data)` → `{kind, reason}`；`planDrop(items)` 分组
2. **`useCardCrud.handleDrop` 重写**：先读 JSON 内容判类型 → `planDrop` →
   世界书走 `importDroppedWorldbooks`、预设走 `importDroppedPresets`、
   其余（含 `.png` 卡与认不出的 JSON）走原角色卡流程；结束统一一条提示汇总。
3. **新增主进程 `file:importJsonToDir`**（+ `preload.js` 桥接）：
   - 目标目录必须在白名单内（用户先「选择目录」授权过）；
   - **重名自动加 `(2)`/`(3)`，绝不覆盖**；
   - 优先复制**原文件字节**（保证一字不改），拿不到再用 `data` 重新序列化。
4. **App.vue 注入两个回调**（在 `useCardCrud` 之前定义，避开 TDZ）：
   - `importDroppedWorldbooks` → 落 `lastWorldbookDirPath` → `scanWorldbookDir()` 重扫；
   - `importDroppedPresets` → 落 `lastPresetDirPath` → `scanPresetDir()` 重扫；
   - 目录未设置时弹一次选目录，并 `syncConfigToDiskDebounced()` 记住。

### ⚠️ 判定陷阱（均有单测钉住）

- 角色卡内嵌 `character_book.entries` **不得**被判为独立世界书（否则卡会被当书）。
- V2 卡即便带 `data.temperature` + `max_context` **不得**被判为预设。
- `{entries: []}` / `{entries: {}}` 空壳 **不算**世界书。
- 只有 `temperature` 无 `max_context` **不算**预设（防误判）。
- 酒馆 `config.json`（含 `api_keys`/`system_settings`）**不算**角色卡。

### 🧪 验证

- 新增单测 `test/dropRouter.test.mjs` **15 条全绿**（V2/V1 卡、三种世界书形态、内嵌世界书、空壳、
  完整/最小预设、单字段不误判、卡带采样参数不误判、配置不算卡、unknown、planDrop 分组与容错）。
- 全量：`npm test` **1276 / 1276**（原 1261 + 15）；`guard:scope` 106 文件 **0 违规**；`build:web` 成功。
- 源码版启动无 `[Vue 错误]`。
- **真机落盘验证**（用已授权世界书目录的临时子目录）：
  - 单次写入 → `{"success":true,"saved":["测试世界书A.json"]}`，磁盘实际 268B 文件 ✓
  - 连续两次同名 → `(2).json` / `(3).json`，**原文件未被覆盖** ✓
  - 未授权目录（`C:\Windows`）→ `目标目录未授权` 被拦截 ✓
  - 清理后真实世界书库仍为 **36 本**，零污染 ✓
- 未提交、未推送（待用户指令）。

## 🩹 v2.4.5 · 阶段零：拉取模型列表不再静默覆盖已保存的模型名（AI-21 / P0）（2026-10-25）

> 本轮来源：`docs/规格与计划/功能规格/迭代方向-高价值方案评估-20261025.md` 经上游评审
> **Greenlight** 后，按上游「阶段零 → 阶段四」路线图施工；本条为**阶段零（P0 止血）**，独立提交。

### 🔴 缺陷修复

- **AI-21 拉取模型列表静默覆盖用户已填模型名**（`热测试-2026-10-16.md` #hot-bug-1）：
  - 根因：`js/composables/useChat.js` 的 `fetchAvailableModels` 在「当前模型不在返回列表中」时
    **无条件** `apiModel.value = modelList[0]`，且对返回项**零校验**（只做 `.filter(Boolean)`），
    覆盖后经 `syncConfigToDisk()` **落盘**。真实触发：中转站 `/v1/models` 返回 `{id:"当前无可用模型"}`
    ⇒ 用户的模型名被写成中文提示串，此后打标/测卡全部失败且界面看不出原因。
  - 修复（三道防线）：
    1. **新增 `js/utils/modelId.js`**：`isLikelyModelId()` / `partitionModelIds()` —— 长度 **2~128**
       （HuggingFace 全路径可达 80~100 字符）+ 字符集 `^[a-zA-Z0-9._\-:/@+]+$`（允许 Vertex AI 的 `@`）
       + 排除提示语（无可用/不可用/暂无/未找到/not available）+ 排除纯数字 + **先拦换行再 trim**
       （`'gpt-4o\n'` 曾因先 trim 而蒙混过关，实测踩到后修正顺序）；
    2. **过滤后为空 ⇒ 保留原值** + 明确提示「接口返回的 N 项均不像是模型名」，不再显示「✅ 成功」；
    3. **根因级防线**：**原值非空则绝不改写** `apiModel`，仅当原值为空字符串时才自动填 `modelList[0]`。
- **顺带发现并修复 AI-22**（🟡）：`ApiSettingsModal.vue` / `AITagModal.vue` 都用
  `v-if="availableModels.length > 0"` 把 input 换成 select，而 select 的 option 只来自服务端返回
  ⇒ 手填的私有模型名**在界面上「消失」**（底层值仍在，用户会误以为配置被清空）。
  修：**取消控件形态切换**，统一 `input` + 全局 `#model-suggestions` datalist（`App.vue` 里把
  拉取到的动态候选与原内置建议**合并到同一个 datalist** —— HTML 规定一个 input 只能绑一个）；
  并在「当前模型不在候选中」时显式提示「自定义/私有模型，已原样保留」。
  两处组件同款缺陷一并修（`ApiSettingsModal` + `AITagModal`）。

### 🔬 验证

- 新增单测 **26 条全绿**：`test/modelId.test.mjs`（22 条：合法命名 / `@` / `+` / 90 字长路径 /
  中文提示语 / 换行 / HTML / 纯数字 / 超长 / 非字符串 / 分流 / 常量）+ `test/chatApiModel.test.mjs`
  （7 条行为：原非空不覆盖 / 原为空才填 / 垃圾列表保留原值且不谎报成功 / 空列表保留原值 /
  在列表中保持原值 / 混合列表说明忽略数 / 拉取失败不动值）。
- **全量回归**：`npm test` **1169 通过 / 0 失败**（原 1143 → 1169，+26）。
- **门禁**：`npm run guard:scope` 扫描 103 文件、**未定义标识符 0 个**；`npm run build:web` 构建成功。
- **真实启动冒烟**：源码版 Electron 启动无 `[Vue 错误]`、`crash.log` 无新增。
- **真机 CDP 探针** `scripts/probes/_probe-g1-model-overwrite.mjs` **8/8 通过**（走真实 UI 路径：
  展开「设置(S)」→「API 引擎与模型设置」→ 写入哨兵模型名 → 真实点击「拉取模型列表」）：
  状态文案回显「✅ 成功获取 62 个模型；当前模型「probe-sentinel-model-xyz」不在列表中（**已保留，未改动**）」
  ⇒ 底层值未被覆盖；探针跑完自动清理，**零污染**。
- **AI-22 真机探针** `scripts/probes/_probe-a22-model-visible.mjs` **10/10 通过**：
  控件恒为 `INPUT`（大 select 数量 0）／拉取前后输入框 value 逐字等于哨兵值／
  出现「不在候选」说明／datalist 已合并（68 项）／跑完清理零污染。

### 📌 施工纪律

- **主进程零改动、零新增 IPC**（`git diff main.js preload.js` 为空）。
- 缺陷先登记后修复（铁律 5）：`docs/bugs/BUG-AI打标与标签.md` AI-21 完整条目 + `README.md` 总索引。
- 本提交**不含**任何 A / B / C 功能迭代代码（按上游要求独立 Commit）。

---

## 🧩 v2.4.5 · 阶段一：两个纯函数（结构画像 + 标签回灌草稿）（2026-10-25）

> 按上游「阶段零 → 阶段四」路线图，本条为**阶段一（纯函数先行 + 单测过关）**，无 UI、可独立合入。

### ✨ 新增纯函数

- **`js/utils/libraryPortrait.js`**（方向 A 数据层 · 只读）：
  - `buildPortrait(library, { tagStats, commonTags, estimateCardTokens, tokenSample })` → `{ matrix, poolHealth, tokenStats, readiness }`
  - 只做质检**没有**的三件事：① 标签 × 分组交叉矩阵 ② 标签池健康度（对照 `systemCommonTags`）
    ③ Token 分位数 P50/P90/P99 + 最重 N 张。**不新增任何统计口径**，标签一律复用 `computeTagStats`
    的输出，Token 一律用注入的同一个 `estimateCardTokens`。
  - `readiness` 明确区分「没数据」与「数据为 0」（PK-31 / AI-17 同型防呆）：未勾选 S3 时
    矩阵与池健康度置 `false` 由 UI 置灰，**绝不用 0 冒充**。
  - **复用 S4 的 token 结果**：传 `tokenSample` 时不再二次遍历（11k 库实测 23.9ms → 13.4ms）。
  - `portraitReportLines()` 生成 Markdown 摘要（供质检 `buildReport()` 末尾追加，上游 Q9）。
  - ⚠️ **未实现「活跃度时间线」**（上游 Q8 否决：`mtime` 会被批量移动/重命名/恢复成批刷新 ⇒ 虚假尖峰）。
- **`js/utils/autoGroup.js` 追加 `draftProfilesFromTags()`**（方向 B1 · 只读）：
  - `defaultMinCards(total)` = `clamp(total*0.02, 5, 50)`（上游 Q5 闸门一：89 张→5 / 1000 张→20 / 11849 张→50）。
  - `maxDrafts` 默认 20（闸门二），双闸门均可手改。
  - **三重过滤顺序固定**：① 在 `systemCommonTags` 内跳过（天然黑名单，不硬编码）② 卡数 < minCards 跳过
    ③ 已有同 `group+type+pattern` 档案跳过（复用 `normalizeGroupProfiles` 同款 `dedupeKey`，幂等）。
  - 池被用户清空时自动跳过第 ① 重过滤（尊重「绝不自动回填默认」铁律），并置 `poolEmpty` 供 UI 提示。
  - **大小写铁律**：草稿 `match.pattern` **写小写**（`extractCardTags` 输出已小写、`compileProfile`
    用 `piece.toLowerCase()` 比对），`label` 保留原始大小写供显示。否则英文标签会漏判。
  - 🚫 不落盘、不调 IPC、不碰 `moveCardToGroup` —— 只产出草稿供 UI 预览。

### 🔬 验证

- 新增单测 **50 条全绿**：`test/libraryPortrait.test.mjs`（25 条：分位数插值 / 空库 / 无标签 /
  未分类列排最后 / 同卡重复标签去重 / 行列双截断 / 行列排序 / 池空 / 池内未用 / 已用未入池 /
  未勾 S3 置灰 / **S4 样本复用不重复遍历**（spy 断言调用 0 次）/ 估算缺失返回 null / 估算抛错不中断 /
  最重列表 / Markdown 摘要）+ `test/draftProfilesFromTags.test.mjs`（25 条：三档 minCards /
  上限封顶 / maxDrafts 截断 / 4 个黑名单标签全过滤 / 池空不滤 / 幂等去重 / 大小写归一重复 /
  **pattern 必须小写** / 结构符合 schema / 能被 `normalizeGroupProfiles` 接收 / 空值与非数组入参 /
  稳定排序）。
- **全量回归**：`npm test` **1219 通过 / 0 失败**（阶段零后 1169 → 1219，+50）。
- **门禁**：`guard:scope` 扫描 104 文件、0 违规；`build:web` 成功；**主进程零改动**。
- **11,849 张同构库实测**：`buildPortrait` **23.9ms**（复用 S4 样本 **13.4ms**，矩阵 30×6，
  全库 1600 标签 / 6 分组）；`draftProfilesFromTags` **0.36ms**。
- **双闸门行为实证**（11,849 张库、含 400 个长尾标签）：12 条高频标签→12 条草稿；2 个池内基础标签被过滤；
  **400 个长尾标签全部被 `minCards=50` 拦下**；池空时过滤自动失效。

### 📌 施工纪律

- 主进程零改动、零新增 IPC；无 UI 改动（阶段二才接 `QualityCheckModal` / `AutoGroupModal`）。
- 未提交、未推送（待用户指令）。

### ➕ 阶段一附：`js/utils/heavyCardStorage.js`（方向 C 纯函数）

> 阶段一「纯函数先行」的第三项 —— 方向 C 的四个纯函数（无 UI、可独立合入）。

- `compareOrigins(oldUrl, newUrl)`（**C3 核心**）：返回 `same` / `cross` / `local` / `unknown`。
  - **上游架构级加固已落地**：重型卡存档落盘在 `partition` 目录、与 Origin 强绑定，跨源复制
    LevelDB 会读不出旧数据 ⇒ 必须显式判定。
  - **`file://` 陷阱已拦**：`new URL('file:///E:/a').origin === 'null'`（字符串），两个不同本地
    路径会**都得到 `'null'`** ⇒ 若直接比对会误判同源。本实现按 `local` 单独一类处理，
    文案为「本地文件夹路径已变更」（上游微调指令）。
  - 一侧本地、一侧网址 ⇒ `unknown`（不假定可沿用）；解析失败 ⇒ `unknown`（保守）。
- `groupBackupsByDay(backups, { expandDays=3 })`（C1）：按天折叠、天内倒序、默认只展开最近 3 天
  （自动备份每 30 分钟一份，全平铺会拉爆面板）；`createdAt` 非法 ⇒ 归「时间未知」并强制展开。
- `computeStorageRanking(backups, currentBytes, { topN=20 })`（C2）：降序 + 占比；
  **`currentBytes` 为 `null`/负数 ⇒ 判为「不可用」而非 0**（`Number(null) === 0` 是陷阱，
  与 AI-21 同类；已用 `!== null` 显式拦截）。
- `describePlayStats(card)` / `sortByRecentPlay(cards)`（C4）：今天/昨天/N 天前、
  **「已 N 天未备份 ⚠️」阈值 3 天**（上游 D-C4：存档管家最核心的价值信号）、`formatDuration`。

**验证**

- 新增单测 **31 条全绿**（`test/heavyCardStorage.test.mjs`）：4 类 Origin 判定（含 `file://` 双
  `'null'` 陷阱、协议/端口差异、一侧本地一侧网址、解析失败）+ 时间线折叠与非法日期 + 占用榜
  校验等式与 `null` 语义 + 游玩状态阈值边界 + 时长/字节格式化边界。
- **全量回归**：`npm test` **1250 通过 / 0 失败**（+31）；`guard:scope` 105 文件 0 违规；`build:web` 成功。
- **真实数据验证**（本机 8 个真实重型卡分区 / 61.75MB，只读）：
  占用等式 **61.74 + 61.75 = 123.49 MB 校验 OK**；时间线 8 份折叠为 3 天；
  同域换路径→`same`、跨域→`cross`、本地换目录→`local`、换端口→`cross`；
  游玩状态正确输出「今天玩过 / 累计 12 小时 / **已 4 天未备份 ⚠️**」。

---

## 📊 v2.4.5 · 阶段二：结构画像接入质检弹窗 + 修 AR-70（Toast 挡住关闭按钮） （2026-10-25）

### 🎯 做了什么

- **`QualityCheckModal.vue` 新增页签栏**：`📋 巡检清单` / `📊 结构画像` 两个视图切换
  （原弹窗只有一个清单视图，画像数据接进来了却无处显示）。
- **画像三区块**：① 标签×分组矩阵热力表（行=分组，列=标签，格内为卡片数，可点）
  ② 池健康双栏（池内从未使用 / 已用但不在池内）③ Token 四分位 + 最重卡片列表（可展开）。
- **B3 两个出口按钮**：矩阵单元格点击 → `filter-tag` 筛卡；池健康「已用但不在池内」
  点击 → `open-ai-tag` 打标 / `open-auto-group` 建分组。
- **`useQualityCheck.js`**：S3 步骤补输出 `tagCounts`、S4 补输出 `tokenSample`，
  `portrait` 为 computed（依赖 `steps`/`library`/`systemCommonTags`），`buildReport()` 末尾追加画像段。
- **`App.vue`** 透传 `:portrait` / `:has-portrait` + 3 个 `@事件`（按 AR-54 纪律，setup return 与 ctx 两处都核对过）。

### 🐞 顺带修掉 AR-70（真实缺陷，非本阶段引入）

- **现象**：质检跑完弹出「✅ 质检完成」Toast（固定右上角），此时点弹窗「✕ 关闭」**毫无反应**，且**无任何 JS 报错**。
- **根因**：`ToastContainer` 容器 `z-index: 9999`，而项目所有弹窗是 `z-100 / 110 / 120`
  ⇒ Toast 永远在弹窗之上，右上角正好压住关闭按钮。
  实测 `elementFromPoint(关闭按钮中心)` 返回 `SPAN|✅`（Toast 图标），不是按钮。
- **影响面**：不止质检 —— **所有弹窗的右上角关闭按钮，在 Toast 显示期间都点不到**。
- **修**：Toast 降至 `z-index: 90`（高于普通内容、低于全部弹窗）；同时把**非交互 Toast**
  改为 `pointer-events-none`，只有带 `onClick` 的才 `pointer-events-auto`。
- **验证**：命中测试返回 `BUTTON|✕ 关闭`（`isBtn: true`），点击后弹窗数 `1 → 0`。

### 🧪 验证

- **真机探针 `_probe-qc-portrait.mjs`：11/11 通过**（此前 10/11，唯一失败项即关闭）。
  实测真实库：矩阵 **30 行 × 73 个可点单元格**、全库 **241 标签 / 8 分组**、
  池内从未使用 **21/53**、已用但不在池内 **139**、
  Token P50 **28,652** / 最大 **887,446**（**复用 S4 样本，不重复扫描**）。
- `guard:scope` 扫描 105 文件、**0 违规**；`npm test` **1254 / 1254 通过**；
  `npm run build:web` 成功；**主进程零改动**。

### 📌 施工纪律

- 新增 `@事件` 时按 **AR-54** 核对了 setup return 与 ctx 两处；
- 浮层一律 `pointer-events: none`（AR-70 教训）；
- 未提交、未推送（待用户指令）。

## 🧩 v2.4.5 · 阶段二续：B1 标签回灌草稿 / G3 只看失败 / G4 剔除原因 （2026-10-25）

### 🏷️ B1｜从高频标签生成分组草稿

- **位置**：自动分组弹窗 →「📋 收纳规则」页签，「📦 推荐模板」下方。
- **做什么**：扫描全库标签计数，把「用得够多、但还没被规则收纳」的标签变成候选分组规则；
  可勾选 / 全选 / 反选，再「➕ 并入规则」，**仍需点「💾 保存」才生效**（不直接写配置）。
- **三重过滤**（复用既有纯函数 `draftProfilesFromTags`）：池内基础标签跳过 → 卡数不足门槛 → 已有同规则去重。
- **门槛可调**：`clamp(总卡数×2%, 5, 50)` 对**小库过于严格**（实测 81 张卡库 → 门槛 5，
  非池内标签几乎都不够 ⇒ 永远 0 条）。故加滑杆，默认仍按公式，用户可下调。
- **踩到的坑（重要）**：初版读 `card.tags`，但库项上标签在 **`customTags`** 字段 ⇒ 草稿恒为 0 条。
  改用统一入口 `tagsOf()`（`tags` → `customTags` 回退，与质检 S3 / 结构画像**同口径**）。
- **实测**：真实库 81 张卡 / 241 标签 / 池内 53 个 → 默认门槛下生成 **14 条候选**；并入后规则行 3 → 31。

### 🚨 G3｜打标日志「只看失败」

- 日志窗标题栏新增 `🚨 只看失败 (N)` 开关（`err` + `warn` 均计入）。
- **关键细节**：筛选后行的原始下标必须保留（`_i`），否则详情展开 / 复制按钮会**错位**到别的行。
- 无异常时按钮置灰并提示；筛选后为空时显示「✅ 本次没有异常行」。

### 🩹 G4｜世界书剔除原因说明

- **问题**：非世界书文件被剔除时，日志只报数量与前 5 个名字，**不说为什么**。
- **根因**：`wb:meta` 的 `valid:false` 分支**不带 reason**（主进程 `skipped` 里其实有，但 meta 通道没传）。
- **修**：主进程补 reason（区分「结构校验未通过」与「JSON 解析失败」并带错误原文）；
  渲染层在侧栏世界书区显示 `🛡️ 已排除 N 个非世界书文件` 提示条，**默认收起**，点「看原因」展开逐条列出；
  日志同步逐条输出原因（可复制自查）。
- **实测（真实库）**：构造 2 个非法 + 1 个合法文件 → 提示条显示「已排除 2 个」，
  展开分别给出 `JSON 解析失败：Expected property name...` 与 `结构校验未通过（缺 entries）`，合法文件正常入库。

### 📌 施工纪律 / 门禁

- **E4（搜索语法提示）经核查已存在**（`t:` / `a:` / `w:` / `f:` / `-排除` / 多词 AND，位于 ⚙️ 浮层），**未重复实现**。
- `guard:scope` 105 文件 **0 违规**；`npm test` **1254 / 1254**；`build:web` 成功。
- **主进程改动仅 9 行**（只加 `reason` 字段，无 IPC 签名变化；`preload.js` 零改动）。
- 探针留档：`_probe-b1-tag-drafts.mjs`（6/6）、`_probe-g4-wb-meta-reason.mjs`（4/4）、`_probe-g4-wb-skip-reason.mjs`（2/2）。
- 测试数据（`H:\01\全局世界书\_g4test`、`I:\03\_g4test`）**已删除**，`scan_cache.json` 已清理对应记录，真实库恢复 36 本。
- 未提交、未推送（待用户指令）。

## 📦 v2.4.5 · 阶段三：重型卡存档管家（C1~C4）接入工作区 （2026-10-25）

### 🎯 做了什么

- **C1 存档时间线**：备份面板默认视图改为**按天折叠**（今天 / 昨天 / 具体日期），
  最近 3 天默认展开，可点标题手动折叠/展开；每日显示份数与合计体积。
- **C2 空间占用榜**：面板内可切到「📊 占用」视图，显示**当前存档分区 / 备份合计 / 总占用**三元组，
  并列出体积最大的前 20 份备份（降序）。
- **C3 换址提示**：记住每次成功打开时的地址（`lastOpenUrl`），下次打开若 origin 变化，
  在工具栏下方**明确提示**「这张卡换过地址，存档可能读不到」，可点「知道了」关闭。
  同域名仅路径变化**不打扰**。
- **C4 游玩/备份摘要**：底部状态条显示「今天玩过 · 累计 X · ⚠️ 已 N 天未备份」；
  空状态页新增「🎮 继续游玩」，按最近游玩排序列出 5 张，直接点击打开。

### 🐞 过程中发现并修掉的两个真实缺陷

1. **AR-54 同型（自己引入，已当场修）**：「继续游玩」按钮调用 `openHeavyCard`，
   但该函数只从 `ctx` 解构、**没出现在 setup 的 return 里** ⇒ 点击报
   `e.openHeavyCard is not a function`（Vue runtime-5）。
   修：在 return 中显式暴露。随后写了一次性检查脚本，把模板中所有引用与 return 暴露做了对账。
2. **C3 本地卡换目录文案错误（既有缺陷）**：`isFileUrl` 只认 `file://`，
   而重型卡「本地目录模式」用的是 **`heavycard-local://<cardId>/index.html`**
   ⇒ 本地卡换目录被判为 `unknown`「地址无法解析」，而非 `local`「本地文件夹路径已变更」。
   修：`isFileUrl` 同时识别两种协议；补 3 条回归单测。

### 🧪 验证

- **真机探针 7/7**：卡打开、工具栏出现、C1/C2 视图切换、C4 状态条、**零 JS 异常**。
- **C1/C2 计算 9/9**（真实数据形态）：4 天分组、最近 2 天展开、今日含 2 份、
  降序排序正确、**占用等式 `6000000 + 9876543 = 15876543` 成立**、
  `currentBytes` 为 null 时不计入且标记 `currentUnavailable`。
- **C3 判定 5/5**：same / cross（域名、端口）/ local / unknown 全部符合预期。
- `guard:scope` 105 文件 **0 违规**；`npm test` **1257 / 1257**（新增 3 条）；
  `build:web` 成功；**主进程零改动**（本轮纯渲染层）。
- 探针留档：`_probe-c1c2-logic.mjs`、`_probe-c1c2c4-ui.mjs`、`_probe-c3-urlchange.mjs`。
- 未提交、未推送（待用户指令）。

## 🔒 v2.4.5 · 阶段四：全量门禁 + 双库回归 + 零污染断言 （2026-10-25）

### ✅ 门禁链（全绿）

| 检查 | 结果 |
| --- | --- |
| `guard:scope` | 105 文件 · **0 未定义标识符** |
| `npm test` | **1257 / 1257**（49 suites） |
| `npm run build:web` | 成功 |
| `check-doc-links` | 111 个 md · 530 条相对链接 **全部可解析** |
| 主进程改动 | **仅 9 行**（G4 补 `reason` 字段，无 IPC 签名变化）；`preload.js` **零改动** |

### 🧪 真库回归（`E:\AI\酒馆工具\角色卡`，111 个文件）

- `_probe-qc-portrait`（质检画像 + AR-70 弹窗关闭）：**11 / 11**
- `_probe-b1-tag-drafts`（标签回灌草稿）：**6 / 6** —— 真实库 241 标签 → **14 条候选**
- `_probe-g1-model-overwrite`（模型名不被覆盖）：**8 / 8**
- `_probe-a22-model-visible`（手填模型名可见）：**10 / 10**

### 📊 大库回归（`I:\03\角色色卡`，11,614 张）

| 项 | 结果 |
| --- | --- |
| `buildPortrait`（矩阵 + 池健康 + Token 分位） | **19.3 ms** |
| `draftProfilesFromTags` | **0.6 ms** |
| 画像矩阵行数 | 19 |
| 草稿门槛自动抬升 | 50（`clamp(11614×2%, 5, 50)` 触发上界） |

### 🔒 零污染断言

- **卡片库 111 个文件 mtime 全部未变** —— 读操作零写入 ✅
- `app_config.json` / `tavern_manager_config.json`：**SHA256 与测试前逐位一致** ✅
- `scan_cache.json`：正常变化（G4 期间写入「已判定非世界书」的缓存记录）；
  测试用的 `_g4test` 目录及缓存记录**已彻底清除（0 条残留）** ✅

### 🐞 阶段四揪出的问题：探针自身缺陷（3 处，均非功能回归）

1. **`_probe-g1` 与 `_probe-a22` 用 `document.querySelector('.fixed')` 定位弹窗** ——
   页面上同时存在多个 `.fixed` 弹窗时（如实测中自动分组弹窗抢先），读到的是**无关弹窗**，
   导致「模型名未被覆盖」「手填名可见」两项判为失败。**功能本身一直是好的**。
   修：改为按内容锚定（`/API 引擎|模型名称|拉取模型/`）。
2. **`_probe-g1` 的断言口径已过时**：AI-22 修复后手填值会进入候选，
   文案走「在列表中」分支而非「不在列表中（已保留）」——两种都属正常，探针改为二选一，并保留
   「未谎报『已自动选中』」这条真正的防线断言。
3. **大库探针的调用签名写错**：`buildPortrait(library, deps, opts)` 是三参数，
   初版误写成单对象 ⇒ `matrix` 恒为 null（假空态）。修正后矩阵正常产出 19 行。

> 📌 教训：**探针报红不等于功能坏了**。断红后先看「断言在读哪个元素 / 期望哪种文案」，
> 再判断是功能回归还是探针过时 —— 否则会把好功能改坏。

### 📌 状态

- 未提交、未推送（待用户指令）。
- 测试环境已复原：删除了 `_g4test` 测试目录，`app_config.json` 从备份恢复至逐位一致。

## 📖 v2.4.5 · 质检弹窗：新增「使用说明」页 + 去掉内部编号 S1~S5 （2026-10-25）

### ① 去掉用户看不懂的内部编号（用户反馈）

巡检清单的复选框原来写「S1 重新扫描卡库」「S2 查重扫描」…——**S1/S2 是内部步骤编号，对用户毫无意义**。
改为纯动作名：

| 原来 | 现在 |
| --- | --- |
| S1 重新扫描卡库 | 刷新卡库数据 |
| S2 查重扫描 | 查重扫描 |
| S3 标签分析 | 标签分析 |
| S4 卡片质量巡检 | 卡片质量巡检 |
| S5 世界书词条体检 | 世界书词条体检 |

同步清理了其余 4 处编号泄露：
- 「需要「S3 标签分析」」→「需要先做一次「标签分析」」
- 「♻️ 复用 S4 结果」→「♻️ 复用「卡片质量巡检」的结果（未重复扫描）」
- 「超过即计入 S4「Token 超阈值」」→「计入「卡片质量巡检」的 Token 超阈值」
- `libraryPortrait.js` 导出报告正文里的「（复用 S4 结果）」→「（复用「卡片质量巡检」的结果）」

> 代码内部的 `id: 'tags'` 等标识**未改动**，不影响任何逻辑与已存配置。

### ② 新增「❓ 使用说明」

- **入口**：标题栏右侧「❓ 说明」按钮 + 页签栏「❓ 使用说明」（两个入口指向同一页）。
- **内容**：定位说明（全程只读）→ 五个检查项逐个解释（含「哪个步骤依赖哪个」）→
  结构画像三个视角怎么读 → 推荐用法三步 → 常见疑问（跑很久是不是卡住 / 为什么画像是灰的 /
  报告数字会不会变 / 会不会误删东西）。

### 🐞 热测中发现并修掉的 2 个布局缺陷（自己引入）

1. **底部工具栏串页**：底部「复制报告 / 导出 / 知道了」是常驻的，说明页也显示它 ⇒
   既与说明页自带的「知道了，去巡检」重复，又把正文挤出可视区。改为 `v-if="activeTab !== 'help'"`。
2. **画像区块漏到说明页**：画像区用的是 `<template v-else>`（=「不是清单页」），
   加了说明页后说明页也满足「不是清单页」⇒ 说明页滚到底会**跟着出现 ①②③ 三个画像区块**。
   改为 `v-else-if="activeTab === 'portrait'"`。

> ⚠️ 教训：给「二分结构的页签」加第三个页签时，必须把 `v-else` 改成 `v-else-if="xxx === 'B'"`，
> 否则新页签会同时渲染 B 的内容。

### 🧪 验证

- 真机探针 `_probe-qc-help-tabs.mjs`：**9 / 9**
  （说明页有内容 · 无画像真实区块 · 无底部栏；画像页有矩阵 · 有底部栏 · 无说明内容；
  清单页有检查项 · **无 S 编号** · 无画像区块）。
- `guard:scope` 105 文件 **0 违规**；`npm test` **1257 / 1257**；`build:web` 成功。
- 未提交、未推送（待用户指令）。

---

## 📂 v2.4.5 · 重型卡：补上「本地 HTML 卡」的导入入口（2026-10-25）

> 用户实测反馈：「宣称支持本地 html 但没有找到如何导入的入口，来解决这个问题，加一本地问入口」。
> 核实：`useHeavyCards.js` 里其实**已有** `addHeavyCardLocal()` 与 `setLocalRoot` IPC，
> 但**侧栏只有一个「➕ 添加 <网址>」**，本地入口从未接到界面上 ⇒ 功能存在但用户找不到。

### ✨ 改动

- **侧栏重型卡区改成三按钮**：`🔗 网址`（新增远程卡） / `📂 本地`（新增本地 HTML 卡） / `🔄`（刷新）。
  - 本地卡支持**选单个 .html 文件**与**选整个文件夹**两种模式（选文件时自动以其所在目录为根）。
  - 空状态提示补一行：*「支持 网页链接 与 本地 HTML 两种卡；exe、apk 等本地程序暂不支持」*。
- **`SidebarPanel.vue`**：新增 `addHeavyCardLocalFlow()`，按 `mode` 分派单文件/目录两条路径。
- **`heavyCardHost()`**：`heavycard-local:` 协议显示为 **`📂 本地文件`**，不再暴露内部协议串。
- **`normalizeHeavyCard` / `collectForConfig` 白名单补 `localDir` + `lastOpenUrl`**（成对维护，
  历史多次因漏一侧导致重启后丢字段）。
- **新增 `reRegisterLocalRoots()`**：`loadFromConfig` 后重新向主进程登记所有本地卡根目录
  （主进程 `heavyCardLocalRoots` 是内存 Map，重启即空 ⇒ 不重登记会让本地卡打开 404）。
- **`main.js` 新增 `heavycard:importLocalHtml` IPC** + `preload.js` 桥接。
- **新增单测** `test/heavyCardLocalDir.test.mjs` **4 条**：钉住 `localDir` 在
  `normalizeHeavyCard` 与 `collectForConfig` 两侧都不丢。

### 🧪 验证

- 真机探针：**22 / 22**（入口可见 · 三按钮齐 · 加入本地卡后列表出现 · 名称/来源正确）。
- IPC 直连：**5 / 5**（选目录 / 选单文件 / 取消 / 非法路径 / 重复添加）。
- `npm test` **1261 / 1261**（原 1257 + 4）；`guard:scope` **0 违规**；`build:web` 成功。

---

## 🩹 v2.4.5 · 热测修复：本地卡打不开 + 「已就绪」却一片空白（AR-71 ~ AR-74）（2026-10-25）

> 用户连续两次实测反馈：①「已经确认无法加载」（本地卡）；②「其他的重型卡加载速度很慢有时候完全无反应」；
> ③「问题加载成功为什么没有任何反应」。三个现象各自对应一个独立根因，累计修复 4 个缺陷。

### 🔴 AR-71 · 本地 HTML 卡全部加载失败（自定义协议绑错 session）

- **现象**：`loadURL` 直接 `ERR_FAILED (-2)`，卡页面停在 `about:blank`，
  `body.length === 0`、`document.title === ""`、**零网络事件**；主进程**完全没有协议处理器日志**。
- **根因**：`protocol.handle('heavycard-local', ...)` 只注册在 **`session.defaultSession`**。
  而重型卡为了存档隔离，**每张卡都用独立 partition**（`persist:heavycard-<id>_g<N>`）⇒
  该 session 上根本没有这个协议的处理器，请求必然失败。**不是路径问题、不是路径穿越、不是白名单问题**
  （排查时先怀疑过 `heavyCardLocalRoots` 未登记，加了诊断日志后确认处理器「一次都没被调用」才锁定 session）。
- **修复**：抽出 `heavyLocalHandler`，新增 `bindHeavyLocalProtocol(ses)`（`WeakSet` 记录已绑、幂等，
  重复调用不报错）；`defaultSession` 绑一份便于预览，**每个新建 `WebContentsView` 的 session 各绑一份**
  （`manager.js` 通过 `createHeavyViewManager({ bindProtocol })` 回调拿到 binder）。
- **验证**：主进程日志由 `loadURL rejected ... ERR_FAILED (-2)` 变为 `loadURL resolved`；
  卡页面 `body.length > 0`、能正常交互存档。

### 🔴 AR-72 · 加载失败被误报成「已就绪」→ 用户看到一片空白

- **现象**（用户原话「加载成功为什么没有任何反应」）：徽标「已就绪」，卡区域全白。
  探针实测：`readyState: complete`、视口 `920×548` 正常，但
  `document.body.innerHTML.length === 0`、`document.title === ""`、
  `documentElement.outerHTML` 只剩 `<html><head></head><body></body></html>`；
  `location` 在重载后变成 `chrome-error://chromewebdata/`。
- **根因**：Chromium 在**主文档加载失败**时（`ERR_CONNECTION_TIMED_OUT` / `ERR_SSL_PROTOCOL_ERROR` 等）
  **仍会触发 `did-stop-loading`**，而旧代码在该事件里**无条件**上报 `ready`。
- **修复**：`did-stop-loading` 内改为**三项实证检查**后才判 ready ——
  ① `wc.getURL()` 不是 `chrome-error://chromewebdata/`；
  ② `executeJavaScript` 能正常执行（渲染进程未崩）；
  ③ `document.body.innerHTML.length > 0`。
  任一不满足即上报 `error` 并置 `entry.failedOnce`。
- **顺带**：新增 `describeLoadError(code, desc)`，把 17 个常见 Chromium 错误码翻译成可读中文
  （`-107` → 「对方网站的安全证书有问题（TLS 握手失败），通常是站点自身故障，与本软件无关」、
  `-105` → 「域名解析失败」、`-118` → 「连接超时」等），错误层直接展示该文案；
  无具体原因时给保底提示「可能是网络不通或对方站点无响应…点『重试』或『用浏览器打开』」。
- **顺带修 AR-54 同型**：`heavyCardErrorText` 在 `HeavyCardWorkspace.vue` 的 `setup` 里**漏了解构**
  （模板与 return 都写了，唯独 `const { ... } = ctx` 漏了）⇒ 启动即报
  `[Vue 错误] heavyCardErrorText is not defined`。已补。

### 🟠 AR-73 · 加载超时兜底被自身重置 → 「加载中」永不结束

- **现象**：故障卡连续 30 秒以上一直显示「加载中」，25 秒超时兜底形同不存在。
- **根因**：某些站点 TLS 握手失败后 Chromium 会**反复触发 `did-start-loading`**（内部重试），
  而 `armLoadTimeout()` 每次都 `clearLoadTimeout()` 再重设 ⇒ 计时器永远差一点到期。
- **修复**：`armLoadTimeout()` 改为「**已在计时就不重置**」（`if (loadTimer) return;`），
  只有 `did-stop-loading` / 视图销毁才清空计时器。超时上报时同时置 `entry.failedOnce = true`。
- **验证**：故障卡 **6 秒内**正确转为「加载失败 + 可读原因」；随后 Chromium 自行重试成功时
  又能自愈回「已就绪」（保留原有的「可自愈」设计）。

### 🟠 AR-74 · 失败后再点同一张卡毫无反应（复用分支不重载）

- **根因**：`open()` 对已存在的视图只做「更新布局 + 恢复可见」，不再 `loadURL`
  ⇒ 上次失败留下的空页面被原样保留，用户点卡看不到任何变化。
- **修复**：`entry.failedOnce` 标记（`did-fail-load` / 超时 / 空内容时置位，`did-start-loading` 时清除），
  `open()` 的复用分支检测到该标记就 `reloadIgnoringCache()`。
- **顺带修**：`bindEvents(cardId, view)` 原来在 `entry` 创建**之前**调用 ⇒ 事件回调里
  `entry.failedOnce` 写入的是 `undefined`。改为先建 `entry` 再 `bindEvents(cardId, view, entry)`。

### 🧪 验证

- `npm test` **1261 / 1261**；`guard:scope` 105 文件 **0 违规**；`build:web` 成功；源码版启动无 `[Vue 错误]`。
- 真机 CDP 实测（源码版 Electron + 真实卡库 7 张卡）：
  - 本地卡（绳墨导出）→ **已就绪**、页面有内容；
  - 正常远程卡（宗门志）→ **已就绪**，`title: "无名掌门 · 宗门志"`、`body` **535,275 字符**、视口 `920×548`；
  - 故障卡（`landlord.ericfu66.icu`，实测 TLS 被服务端 `ECONNRESET`、HTTP 80 返回 502）→
    **6 秒内**转「加载失败 + 可读原因」，其后自行重试成功时自愈为「已就绪」；
  - 故障卡（`zhangmen-seven.vercel.app` 断网时）→ 正确显示「加载失败」，不再假就绪。
- **补充说明**：两张卡之所以失败，是**本机到这些境外站点的网络不通**（`ERR_CONNECTION_TIMED_OUT` /
  TLS 握手被拒），**不是软件缺陷**；本次修的是「失败必须如实告知用户」的行为。
- 未提交、未推送（待用户指令）。


## 🚀 v2.4.2 · 独立前端角色卡（新功能）+ 卡内面板渲染家族去根（CT-22~26）（2026-10-18）

> 本轮来源：用户先要求「显示展示和方便管理的独立前端角色卡」，热测试抓修 6 轮 UI/行为缺陷，
> 随后实测报「角色卡渲染不到位」，明确纠正「跟重型卡无关」；最后要求「对同类的 bug 进行去根修复」+
> 「对重卡入口改名成独立的网页前端卡」+「加上文字描述当前只支持 html 链接形式的卡」。

### ✨ 新增：独立前端角色卡（展示型第三方 SPA 承载）

- `main/heavyCards/manager.js`：`WebContentsView` 宿主管理器（打开/关闭/销毁/缩放/离线/标题回传）。
- `main/heavyCards/backup.js`：一卡一存档的原子快照备份引擎（世代轮换 / 保留策略 / 启动清理 / tar 导入导出）。
- `js/composables/useHeavyCards.js`：清单管理、按页标题自动命名、矩形上报、闲置回收、定时备份。
- `js/components/HeavyCardWorkspace.vue`：右侧工作区（两行折叠工具栏 / 沉浸式全屏 / 窗口化 / 隐藏工具栏 / 备份面板）。
- 主进程新增 `heavycard:*` IPC 一组 + `heavycard-local://` 协议（本地目录模式）。

### 🔴 CT-22 · 面板被切成三段、满屏裸露 JS

- **根因**：`BARE_FENCE_RE` / `HTML_FENCE_RE` 用 `/```([\s\S]*?)```/`，**任意位置**的三个反引号都算闭合围栏。
  面板内部嵌着卡作者 MVU 脚本，正则字面量 `.replace(/^```(?:markdown|md|text)?\s*/i,'')` 本身带三个反引号
  ⇒ 43,667 字符的面板在 16,910 处被误判闭合，切成「HTML 16,906 + 碎片 43 + 裸源码 26,712」。
- **修复**：闭合围栏必须**独占一行**（`^[ \t]*```[ \t]*$`，`m` 标志）。实测 3 段 → 1 段完整面板。

### 🔴 CT-23 · 面板渲染成空白白框

- **根因**：面板 `setup()` 顶部调 `getChatMessages(getCurrentMessageId())[0]?.message`，桥接**没有该 API**
  ⇒ `ReferenceError` → Vue 挂不上（`#app` 只剩 `<!---->`）→ 60px 白框。
- **修复**：补 `getChatMessages / setChatMessages / formatAsDisplayedMessage` + `messageText` 透传。

### 🔴 CT-24 · 面板正文显示成 `\s*([\s\S]*?)\s*`

- **根因**：面板拿 `getChatMessages()[0].message` 找 `【说明】…【结束】`，而 `[界面]开局设置` 这条正则
  **正是把那段标记替换成面板自己** ⇒ 喂显示文本时标记早没了。
- **修复**：消息新增 `rawSwipes`（未经显示层正则的原始正文），`requestReply` 返回 `{out, raw}`，
  发送/再生成/重新生成/续写四处同步。对齐酒馆 `getChatMessages().message` 语义。

### 🟡 CT-25 · `###` / `**粗体**` 原样露出

- `formatAsDisplayedMessage` 直接返回字符串，面板却当 HTML 插值。补最小 Markdown 子集。

### 🔴 CT-26 · 同族去根（核心）

- **判据**：CT-22~25 修完，但修法仍是「某张卡崩了 → 补那个 API」，属于治标。
- **真库扫描**（`E:\AI\酒馆工具\角色卡`，53 PNG / 46 可解析）得出面板实际调用的 20 个 API，及
  `Mvu.events.VARIABLE_UPDATE_ENDED` / `tavern_events.*` / `SillyTavern.getCurrentChatId()` /
  `waitGlobalInitialized('Mvu')` 等**属性访问即崩**的全局对象。
- **修复**：新建 `js/composables/chat/useChatSandbox.js` 一处收口 —— 20 个 API 全实现 + 常见面兜底 +
  事件总线真实现 + 「只在确实缺失时定义」的万能函数兜底。**刻意不用 window Proxy**（会污染 Vue/React 特性探测）。
  宏表走引擎同一份 `fullMacros`、世界书走 `chatWbList`，面板内外一致。
- **验证**：`test/chatSandbox.test.mjs` 9 例（核心是 `OBSERVED_APIS` 断言表，漏一个就红）；
  真库实机抽验 6 张有大型面板的卡，`#app` **1006 / 6628 / 6906** 字符全部正常渲染、零控制台错误。
- **踩坑**：把 API 写进模板字符串时，注释里的反引号会直接闭合模板 → `Unexpected string`。模板内禁用裸反引号。

### 📝 入口更名与能力边界说明

- 用户可见文案「重型卡」→「独立前端角色卡」（侧栏、工作区、默认卡名、日志、系统对话框标题）；
  内部标识 `heavycards` / `HeavyCard*` / `heavycard:*` 保持不变，避免破坏配置与存档路径。
- 新增能力边界说明（4 处）：**仅支持 HTML 网页链接；exe / apk 暂不支持**。
- 实机验证：面板头显示新名，页面扫描确认无可见「重型卡」字样。

### ✅ 验证

- `npm test` **1143 pass / 0 fail**；`guard:scope` 0 未定义；`build:web` ✅；真实启动无 `[Vue 错误]`。
- `node scripts/release-check.mjs` → `✅ 无阻塞项`。

---

## 🔸 v2.4.1（一）· 打标教程两处修复：复制框全空（AR-56）+ 窄窗口示意图糊成一团（AR-57）（2026-10-16）

> 用户实测反馈原文：「教程出现新的 bug 需要修复一下**复制的洞全空了**」＋「**遮挡问题也要修复**」

---

### 🔴 修复 1：教程「照抄这一整行」6 个复制框全空（**AR-56**）

#### 现象

「✨ 自定义模式（实验）」→ 图文教程里，每张卡片底部的绿框「照抄这一整行」**`<pre>` 一片空白**；
点「📋 复制」粘出来**也是空**。**全部 6 处**（① 跑通 / ② 干净输出 / ③ 破限 ×2 / ④ 标签风格 / ⑤ 世界书材料）都空。

#### 根因（**`data` 键名与 `methods` 同名被覆盖**）

`js/components/CustomModeGuide.vue`：

```js
data()    { return { ..., copy: COPY, ... } }        // data.copy = 文案对象
methods:  { async copy(text, key) { ... } }          // methods.copy = 复制方法  ← 同名！
```

Vue（2/3 同此）在同名时 **`methods` 覆盖 `data`**，代理上解析到的是**函数**：
- `{{ copy.wb }}` ⇒ 函数对象上取 `.wb` ⇒ **`undefined`** ⇒ 插值渲染为空串（**不报错**）；
- `@click="copy(copy.run,'run')"` ⇒ 首个 `copy` 是方法（**可调用，点击不炸、还有「✅ 已复制」反馈**），
  第二个 `copy.run` 同为 `undefined` ⇒ **复制到空**。

⚠️ **构建产物里的数据源是完整的**（`COPY.wb` 含 `{{材料}}` / `{{世界书}}`）—— 所以「查数据」这条路查不出问题。

#### 改了什么

| 位置 | 改动 |
| --- | --- |
| `CustomModeGuide.vue` `data()` | `copy: COPY` → **`copyTexts: COPY`**（**避免与 `methods.copy` 同名**） |
| 同文件模板 12 处 | `{{ copy.xxx }}` → `{{ copyTexts.xxx }}`（6 个 `<pre>` 插值）+ `@click="copy(copy.xxx,…)"` → `copy(copyTexts.xxx,…)`（6 个按钮首参） |
| 同文件注释 | 在 `COPY` 定义处加警示注释，说明键名**必须**叫 `copyTexts` 及原因 |

方法名 `copy` 保持不动（语义正确）。

---

### 🔴 修复 2：教程示意图在窄窗口下缩到 6~7px 糊成一团（**AR-57**）

#### 现象

教程 6 张示意图（每张卡顶部那张 SVG）在**窗口较窄**时，右侧「效果」框的文字**挤在一起 / 看不清**，像被裁掉或被挡住。

#### 根因（`w-full h-auto` 无限缩小）

6 张 SVG 统一是 `viewBox="0 0 700 N"` + `class="w-full h-auto"` —— **宽度撑满容器、高度按 viewBox 等比缩放**，
而内部文字是 `font-size:9~11`（**viewBox 单位**）⇒ 容器 < 700px 时文字实际字号 = `11 × (容器宽 / 700)`：

| 容器宽 | SVG 实宽 | 文字实际字号 |
| --- | --- | --- |
| 760 | 760 | ~12px（清晰） |
| 644 | 604 | ~9.5px |
| **504** | **464** | **~7px（糊）** |

🔬 CDP 实测（`Emulation.setDeviceMetricsOverride` 逐档收窄）：`overflowRight` 恒为 **0** ——
**并没有真正的横向溢出或裁切**，是**缩小到不可读**（用户感知为「遮挡」）。

#### 改了什么

6 张 SVG **各包一层 `<div class="overflow-x-auto">`**，SVG 加 **`min-w-[520px]`**：

```html
<div class="overflow-x-auto">
  <svg viewBox="0 0 700 N" class="w-full h-auto min-w-[520px] text-gray-500">
```

⇒ 容器够宽时照旧撑满；容器 < 520px 时**不再缩小**、改为**可横向滚动**。

---

### 🟠 修复 3：① 卡示意图改 HTML/CSS + ③ 卡 SVG 文字与框「凑太近」（用户反馈）

#### 现象

- 用户反馈「**你不觉得有些 UI 拥挤么，和其他界面比不突兀么**」：
  ① 卡示意图（三个框横排）在青灰主题下**步骤卡的浅灰底在深色底上发亮**，视觉上与其它界面不一致。
- 用户反馈「**图 2 的框和下面的字凑得太近了，这点看不出来么**」：
  ③ 卡示意图里「破限文本框 ← 词粘这里」的框**底边紧贴**下一行「或者点旁边的「📚 预设套用」选一条现成的」。

#### 根因与改法

| 子项 | 根因 | 改法 |
| --- | --- | --- |
| ① 卡「发亮」 | 我上一版给步骤卡用了 **`bg-gray-50/60`（带透明度）** —— **主题覆盖表里没有这类带斜杠的类**（只覆盖了 `bg-gray-50`）⇒ 深色主题下保持浅色 | 改用**已被主题覆盖的类**：去掉背景色，只留 `border-gray-300` 边框；徽标用 `bg-gray-100` / `bg-indigo-100` |
| ③ 卡「凑太近」 | SVG 里框 `y=68 h=28`（底 **96**）→ 下一行文字 `y=104`，**间距仅 8** 且文字**溢出外框**（外框底 108 但视觉紧贴） | 框底边 → 文字间距拉到 **18**（`y=114`）；外框 `height 92 → 120`、viewBox `132 → 152`；右「效果」框四行行距统一为 **22**、箭头改到框内垂直居中（`y=62 → 76`） |

**纪律**：写 Tailwind 类时，**带透明度修饰的 `bg-white/xx`、`bg-gray-50/xx` 等不在主题覆盖表内** —— 深色主题下会「发亮」。
改造这类块时**优先用被覆盖的类**（`bg-white` / `bg-gray-50~900` / `border-gray-*` / 强调色 `-50`/`-100`/`-200` 等）。

---

### 🔬 验证

- `get_errors` 无错；`npm run guard:scope` → 100 文件 **0 未定义**；`npm test` → **1026 用例全绿**；`npm run build:web` ✅；
- 真实启动冒烟（`npx electron . --disable-gpu --enable-logging`，CDP 9375）：**无 `[Vue 错误]`**、真实库 78 张卡加载正常；
- **AR-56 CDP 实测**（`scripts/probes/_probe-ar56-guide.mjs`）：逐张点 6 个导航卡，读全部 `<pre>` 文本 ⇒
  **共 10 个复制框，10/10 非空**；⑤ 世界书那张内容为 `【本次要打标的卡】\n{{材料}}\n\n【本卡自带的世界书材料】\n{{世界书}}`（含暗号，与数据源逐字符一致）；
  复制路径实测（`_probe-ar56-clip.mjs`）：劫持 `navigator.clipboard.writeText` 记录实参 ⇒ **2 次写入 length=116 / 157，均非空**。
  📌 注：CDP 下 `navigator.clipboard.readText()` 常被拒（**非产品问题**），故改用拦截 `writeText` 实参验证。
- **AR-57 CDP 逐档实测**（`scripts/probes/_probe-ar57-verify.mjs`）：1200 / 900 / 700 / 560 / 460 五档收窄 ⇒

  | 窗口宽 | SVG 实宽 | 文字字号 | 可横滚 |
  | --- | --- | --- | --- |
  | 1200 | 760（撑满） | 11.9px | 否 |
  | 900 | 604（撑满） | 9.5px | 否 |
  | 700 | **520（锁定）** | **8.2px** | ✅ |
  | 560 | **520（锁定）** | 8.2px | ✅ |
  | 460 | **520（锁定）** | 8.2px | ✅ |

  ⇒ 断言通过：窄屏下 SVG **锁定 ≥520**、容器**可横向滚动**、文字**不再变小**；截图确认示意图与「照抄」内容清晰可读。

### 同类隐患排查

- `data` 键与 `methods` 同名是**静默失效**类问题（不报错）。已粗筛 `js/**/*.vue`：**未发现其他同名冲突**。
- 含文字的 SVG 示意图共 6 处（全部在本组件），已**统一**加 `min-w` + `overflow-x-auto` 包裹。

📌 已登记为 **[AR-56](docs/bugs/BUG-架构与渲染.md)** / **[AR-57](docs/bugs/BUG-架构与渲染.md)**（`docs/bugs/README.md` 索引同步）。
**纪律**：① `data` 的键名不要与 `methods` / `computed` / `props` 同名；② 用 SVG 画带文字的示意图时，一律配 `min-w-*` + `overflow-x-auto` 包裹。

---

## 🚀 v2.4.0（一）· 打标链路修复：`{{世界书}}` 取正文、思维链进标签、教程重写（2026-10-16 发布）

> 版本：**v2.4.0**（2026-10-16 发布）；本节汇总 v2.3.9 之后工作树里的全部改动。
> 用户版（对外）见 [`RELEASE_NOTES.md`](RELEASE_NOTES.md) 的 `v2.4.0` 段 —— **只写用户可感知内容**，本节才是内部细节。

---

### 🔴 修复 1：打标 `{{世界书}}` 占位符取不到正文 —— 卡片视图接上「卡内嵌世界书」（AI-20）

> 用户实测反馈原文：「老大，这个{ {世界书} }还是有 bug，现在无法引用世界书的内容，是空的」
> ＋「想引用**角色卡里内嵌的世界书**」（卡上带 🌍 徽标那种）。

- 教程（`js/components/CustomModeGuide.vue`）按用户反馈重做：1622 行 / 12 节 → **526 行 / 6 节**（删示例、配方、零基础 9 步、预填充原理、占位符、发送预览、功能边界等章与全部重复表格）；去 AI 味（统一「你」、短句、禁排比加粗）；每节加内联 SVG 图；新增 `{{材料}}` ❌✅ 并排对照（`{{}}材料` / `[材料]` / 全角 `｛材料｝` / 少一层）与「破限填哪个框」窗位图；配色只用被三主题覆盖的家族。含精简配方入口（2 个可直接跑的配方）：第 ① 节速查表下方 `📥 套用到我的段`，仍走 `apply-recipe` → 父组件确认后落盘。

### 现象

在「✨ 自定义模式」的段里写 `{{世界书}}`（或 `{{material}}` / `{{wb}}`），**在角色卡视图**给带内嵌世界书的卡打标时，
该占位符被替换成**空串**（发送预览与实发都是空）——用户完全引用不到内容。

### 根因（读源码 + 真库取证）

| 层 | 事实 |
| --- | --- |
| 变量表 | `buildVarsFromParts`（`js/utils/tagPromptVars.js`）的 `wb` **只认材料段里的 `key === 'wb'`** |
| 谁产出 `wb` 段 | **只有世界书打标链路**（`buildWbPromptParts`，数据源 = 世界书库 `wbCtx.worldbooks`） |
| 卡片打标链路 | `buildCardPromptParts` → `buildCardMaterialPart`（只取 `description / first_mes / personality`）⇒ **没有 `wb` 段** |
| 结论 | **卡内嵌世界书（`character_book`）从未进入任何材料段** ⇒ 卡片视图下 `{{世界书}}` 恒空 |

⇒ 本质是**能力缺口（从未实现）**，不是回归：落地「材料占位符」那批时只做了「世界书库」侧，
「卡内世界书」被列进了封存件（`docs/规格与计划/AI打标/AI打标-卡片材料字段与占比控制方案-v2.md`）。

📊 **真库体量**（`E:\AI\酒馆工具\角色卡`，只读直读 PNG `chara` 块）：**93 张可解析卡里 78 张有内嵌世界书**
（4755 条词条 / 798 万字正文）—— 这不是边角场景。

🔬 **修的过程中被真机打回两次**（都是静态看不出来、只有真库/真机会暴露的坑）：

1. **卡的数据层有两层**：渲染层库条目 = `{ id, path, name, data: <PNG 内嵌 JSON> }`，
   而 PNG 内嵌 JSON = `{ spec, data: { …, character_book } }` ⇒ `character_book` 实际在 **`item.data.data.character_book`**。
   第一版只探一层，**命中了卡片外层 data**（它也有 `name`/`description`）⇒ 材料产出「书名 + 简介 + **词条数：0**」——
   **修完仍然是空**。真机取证：`resolveWbEntries(card)` = 0，而同一张卡 `character_book.entries.length` = 35。
2. **`isWbBodyLoaded()` 判卡会恒判「未载入」**：它是**库世界书口径**（判 `data.entries`），卡上没有这个字段 ⇒
   材料被替换成 `⚠️ 词条正文未载入` 标注（AI-17 同型的「假空」）。

### 修法

| 文件 | 改动 |
| --- | --- |
| `js/utils/wbMaterial.js` | 新增 `resolveWbBook()`（`character_book` 覆盖 **`data.data`（现实形态）→ `data` → 卡根** + V1「book 本身是数组」）/ `resolveWbEntries()` / `hasEmbeddedBook()` / **`isEmbeddedBodyLoaded()`**（内嵌口径的正文判据，与库口径分开）；`buildWbMaterial` 改为经统一取书入口 ⇒ **内嵌书与库世界书同源同一材料实现**（`comment` 优先 / 触发词 / 跳过禁用 / 未载入显式标注全自动继承）；`isWbBodyLoaded` 对卡入参自动转到内嵌口径 |
| `js/utils/tagPromptVars.js` | 新增逻辑键 **`embeddedWb`**（别名 `卡内世界书` / `内嵌世界书` / `embeddedwb`）；`{{世界书}}` 在卡片视图**回退**到卡内嵌书（`wb = 库世界书 || 卡内嵌书`）；`splitPartsByVars` 新增 **`optional` 段**语义（**只有被占位符点名才发送**，返回 `optionalKeys`） |
| `js/composables/useAITools.js` | `buildCardPromptParts` 追加 `key:'embeddedWb'`、`optional:true` 的材料段（卡有内嵌书才加；书名 `🌍 <卡名> · 内嵌世界书（character_book）`）；`customModeLacksMaterial()` 把 `embeddedWb` 也算「引用了材料」；发送前 `ensureFullBody(card)`（大库瘦身态先读回正文） |
| `js/components/App.vue` | 预览 `markStatus` 同步 `optional` 语义（未引用 = `🌍 未引用 · 不发送`，不再误显示 `自动附加`）；卡片组里展示「卡内嵌世界书材料」段（看得见取的是哪一本 + 字数） |
| `js/components/AITagModal.vue` | 新增 `🌍 未引用 · 不发送` 状态角标 + 图例说明（`{{世界书}}` 在卡片视图 = 卡内嵌书，默认不发送） |
| `js/components/CustomModeGuide.vue` | 教程三处同步：材料表新增行、变量表改写 `{{世界书}}` 口径、角标表新增行、占位符章新增一节说明 |

### 验证

- **单测**：`test/wbMaterial.test.mjs`（26 用例，本批 **+8**：库书 / 真实双层卡 / 浅层卡 / V1 扁平卡 / 字典形态 /
  瘦身态显式标注 / 无书不报错 / `isWbBodyLoaded` 双口径一致）、`test/tagPromptVars.test.mjs`（34 用例，本批 **+10**：
  `{{世界书}}` 回退 / 库书优先 / 世界书视图不回退 / 空串不报错 / `optional` 点名才发送 / 别名解析 / `embeddedWb` 归一）；
  `npm run check`（guard:batch-read + guard:scope + guard:dedupe + test）**全绿**；`npm run build:web` ✅。
- **真机只读链路**（真实卡 `E:\AI\酒馆工具\角色卡\珠矶.png`，35 条内嵌词条；**不写标签、不写真卡**）：
  全链路 `character_book → buildWbMaterial → buildVarsFromParts → applySegmentVars`，`{{世界书}}` 展开 **42367 字**、
  `used = ['wb']`、`unknown = []`；材料开头：

  ```text
  【卡内嵌世界书材料】
  书名：🌍 珠矶 · 内嵌世界书（character_book）

  词条数：11（另有 24 条已禁用，未送）

  【char2:内质模块】
  触发词：zhuji_char_st
  ```

- **真机 UI（CDP 9376，生产构建 `app://`）**：真实鼠标点「开启批量多选 → 卡片 → 🤖 AI 打标 → 自定义模式（实验）」，
  发送预览里出现 **「卡内嵌世界书材料」** 段，角标 `🌍 未引用 · 不发送`、字数 **42367 字**（与纯函数侧一致）。
  截图：`%TEMP%\jsk-manual-test\42-modal.png`、`43-custom-mode.png`、`45-preview-after.png`、`51-probe.png`。
- **同批修好的两个 TDZ 崩溃（挡着真机验证，一并上报）**：
  ① `App.vue` 的 `useConfigPersistence({…})` 误传 `prefillCompatInfo`（由 setup 更下方的 `useAITools` 产出）⇒
  `Cannot access 'prefillCompatInfo' before initialization`，**整个 setup 抛错**（生产构建实测：启动即连发
  `[Vue 错误]`、界面拿不到任何绑定）。已删除该入参（它只是展示用 computed，不参与持久化收集）。
  ② `prefillCompatInfo` / `tagPausing` 两个模板绑定**没进 `ctx`**（AR-13 四步链第 3 步漏项）⇒ 渲染期恒 `undefined`。已补。

📌 上述两处 TDZ 已按铁律 8 登记为 **[AR-55](docs/bugs/BUG-架构与渲染.md)**（属**流程教训**，不是功能改动）：
脚本按「**缩进 + 名字**」插锚点，会撞上**同名 ref 的另一处调用签名**（此处 ＝ `useConfigPersistence({…})` 的入参列表），
而 `build:web` / 语法检查 / `guard:scope` **全是绿的**（语法合法 + 标识符"确实定义过"）——**只有真实启动才暴露**。

> ⚠️ **没验到的**（如实记录）：① 未跑**真实 API 打标**验证「AI 真收到了这段材料」（用户额度 + 打标会往真卡写标签 ✗）；
> ② **超长卡分段链路**（`processSegmentedCard`，卡材料 > 阈值时）里的 `{{世界书}}` 仍会展开成完整内嵌书材料
> （未随卡材料一起分段）—— 真机这把未覆盖到（该卡 1460 字，未触发分段），留作已知边界；
> ③ 大库（>3000 张）**瘦身态**下 `ensureFullBody(card)` 的读回路径只做了单测级验证（真实日常库 77 张不触发瘦身）。

> 🔧 **真机测试副作用与复位**：为验证「写了占位符会怎样」，在真机里往用户配置的第 3 段与「附加要求」框打了字 ⇒
> `app_config.json` 被应用自身防抖写盘刷新（mtime/格式变化，属应用正常运行行为）。
> 第 3 段已**按原文还原**（`<tags>[\n{{}}`），`customAIPrompt` 保持 `undefined`（未新增字段）；
> 但**文件格式已由应用重写，无法逐字节还原**（无测试前备份），不做猜测性改写。
> 真卡库全程**只读**（未写任何卡文件 / 未打任何标签）。

---

### 🔴 修复 2：AI-19 思维链进标签 —— 第③层兜底把「无标记的纯文本推理」当标签

> 用户实测反馈（Cynthia 原文）：「标签提取好像也有点问题，我刚才试验了一下把我一大堆思维链提取出来了」

### 现象 / 根因（实测定位，非推断）

- **现象**：llmOnly 打标把模型的**思维链 / 思考过程**当成标签提取出来 —— 标签里混进一大段推理文字
  （「让我先分析…」「首先看描述…」「因此可以归纳出…」），日志同时出现 `⚠️ 走第③层兜底拆分`。
- **根因**：`parseStructuredTags` 的**第③层兜底**（`js/utils/llmPromptRoles.js`）对**任意文本**
  `split(/[,，、\n]/)` 后只靠 `sanitizeTagList` 的「空 / 纯数字 / > 40 字」过滤 ⇒
  **没有标记的纯文本推理**（没有 `[` ⇒ 层①/②都够不着）被切成 ≤ 40 字的片段后**全部当标签返回**（`ok=true`、`layer=3`）。
  探针实测：编号式推理 → **7/7 条全是推理**；散文式推理 → 整段在第一个逗号处被切开、前半段直接成为「标签」。
  ⚠️ 带 `<thinking>` / ```` ```think ```` 的回复、带 JSON 数组的回复都**不受影响** ⇒
  **AI-09（贪婪正则）与 AI-10（预填充拼接）都拦不住这一类**，病根是「无标记推理」在解析契约里没有防线。
- **次生漏点**：非 llmOnly 链路 `parseTagReplyShared` 的 `JSON.parse` 成功分支**完全不过清洗**（嵌套数组带非字符串进标签），
  其 `\[[\s\S]*\]` 正则仍是**贪婪**的，失败后落回同一份「暴力拆分」。

### 改了什么

| 文件 | 关键改动 |
| --- | --- |
| `js/utils/llmPromptRoles.js` | ① `stripThinkingBlocks` 补 ```` ```think/thinking/reasoning ```` 围栏 + `<cot>` / `<思考过程>` 类标记（**保留「剥完失败回退原文」**）；② 第③层改**按行 / 列表项取候选**（整行像推理 ⇒ 整行 1 候选，不被 `，` 切碎；`1.`/`- ` 行首标记先剥；绝不跨行）；③ 新增并导出 `tagResidueReasons()`（换行 / 句末标点 / 单候选 ≥2 分隔标点 / 推理特征开头且剩余 ≥2 字 / 句特征 / 因果句 / 超长）；④ `sanitizeTagList(list, { strict })` 接入该判据，**strict 下残留占比 ≥30% 整批判废**；⑤ 层①②的 JSON 成员也过清洗（嵌套展平）+ **补「裸数组整串」候选（②-c）** —— 收紧正则后「最标准输出」不得掉进层③ |
| `js/composables/useAITools.js` | `parseTagReplyShared` 的**两条口径收口为一条**（非 llmOnly 也走 `parseStructuredTags`）：删掉贪婪正则与裸 `JSON.parse`；命中「疑似思维链」时**如实抛错 + 输出可操作提示**（关思维链 / 换非思考型模型 / 明确要求只输出标签），该卡计入「失败」而**不是把推理写进 PNG** |
| `js/utils/aiTagFeedback.js` | `classifyApiError` 增「疑似思维链」归类 ⇒ 失败收尾给出可读结论（而不是原文兜底） |

### 验证

- `test/llmPromptRoles.test.mjs` 新增 **35 条**（`AI-19 思维链污染防线` 26 + `sanitizeTagList — 句子/推理残留判据` 9），
  覆盖 6 种真实回复形态：① 正常 JSON 数组（含**裸数组整串**与嵌套展平）② 数组前后带大段中文推理 ③ `<thinking>` / ```` ```think ```` 标记
  ④ 思维链与数组同在 `content` ⑤ **只有推理、没有标签（必须 ok=false 或抛错，不得当标签）** ⑥ `reasoning_content` 另有内容时只取 `content` 的标签；
  外加 7 条「宁缺毋滥」边界（真中文标签 / 带编号真列表 / 换行标签 / `复仇。重生` / `Sci-Fi (科幻)` / 顺序词长标签的已知取舍 / 顺序词短碎片）；
- 该文件 **154/154 通过**；`npm run check`（`guard:batch-read` + `guard:scope` + `guard:dedupe` + `npm test`）**1025 用例全绿**（2026-10-10 23:13 实测；同工作树并行开发那条线的用例也在统计内）；`npm run build:web` ✅；
- 取证探针（一次性，用后即删）`scripts/_probe-aitag-cot.mjs`：修前 ⑤⑥⑦ 三形态全绿（= 推理全进标签），修后**全部 `ok=false` / `tags=[]`**，①②③④⑧⑨ 形态标签保持干净。
- 真实启动冒烟（`npx electron . --disable-gpu --enable-logging` + 隔离 `--user-data-dir`，跑 `web/` 产物）：
  **无 `[Vue 错误]`**、`[startup] 蒙版淡出` 正常、主界面渲染完成（`#app` 子树 43.6KB DOM）。
  📌 过程如实记录：第一次冒烟撞到 `Cannot access 'prefillCompatInfo' before initialization`（App 白屏）——
  **不是本节改动**（`App.vue` 里同名 ctx 绑定的 TDZ），由**同工作树并行开发的那条线**自行修掉
  （`App.vue:5486` 起已留注释），重建后冒烟通过（最终日志只有 `[DPI]` 与 `[startup]` 两行 INFO）。
- ⚠️ **未验到的**：未用真实 API 跑打标（避免消耗用户额度 + 打标会写标签到真库）；未从用户「打标日志 → 🔍 查看」里取真实回复样本（日志在用户 profile 里，本轮未导）；
  未对**存量已污染卡**做清洗（本轮只堵住「新打标不再产出脏标签」，历史脏标签需用户自行删/用既有清洗入口）。

---

### 📝 修复 3：打标教程重写 —— 零基础照做 + 完整可跑示例 + 对照与排错（2026-10-03）

> 用户诉求：「关于 ai 打标中的教程还是有点笼统了，要把用户当傻子再优化细化一下写几个示例最好了」
> → 追加拍板：「示例很重要而不是模板，给出模板用户也不明白什么意思、怎么填、填写什么东西」。

### 改了什么（`js/components/CustomModeGuide.vue` 543 → 1241 行）

| 旧 | 新 |
| --- | --- |
| 7 节「说明性」讲解（段 / 角色 / 预填充 / 材料 / 三档 / 占位符 / 配方） | **12 节**：① **零基础照做（约 5 分钟）** ② 这是什么 ③ 段=一条消息 ④ 末尾 ASSISTANT=预填充 ⑤ 自动材料在哪儿看 ⑥ **三档怎么选** ⑦ 占位符 ⑧ **完整示例（5 个 · 全是填好的，能直接跑）** ⑨ 配方一键套用 ⑩ 怎么读「📨 程序自动材料（发送预览）」 ⑪ 与其它功能的边界 ⑫ **排错清单（12 条）** |
| 示例 = 配方模板（占位说明） | **示例 = 填好的实例**：每段完整可整块复制、一字不改即可跑；每个示例固定回答「这段是干什么的 / **你要改哪几个字**（并注明不改也能跑）/ 发出去会看到什么」 |
| 无因果对照 | **🔬 改一处，结果怎么变（4 组并排对照）**：同一份配置只改一句话（如「中文标签」→「英文标签」、「5~12 个」→「3 个以内」）并排展示两次预期输出差异 |
| 无最小可用样例 | 增「**零改动最小可跑**」示例（整段可直接粘贴、一个字不改） |
| 占位符当示例主体 | `{{材料}}` 只在必要位置出现，并注明「会被自动替换成你勾选的那张卡/那本书的正文，**你不用填**」；其余示例用完整写死的文本 |

### 验证

- `npm run build:web` ✅（SFC 合法，runtime-only 构建通过）；
- 结构审计：12 个正文 section 与左侧目录一一对应（可点达）；模板文本**无裸 `{{ }}` 字面量**（正文示例统一放 JS 数据、经 `{{ s.content }}` 输出，避免被 Vue 二次编译）—— 见文件头注释的既有约束；
- 真机：`scripts/probes/_probe-custom-guide.mjs`（CDP 真实点按打开教程 + 截图存证）。

> ⚠️ 过程记录：本节内容由子代理完成主体重写后**卡死中断**，由主代理接手核对结构、补本节记录并重跑真机验证。

---

### 🧪 全功能回归（2026-10-11）＋ 热测试（2026-10-16）—— 新抓获并修复 4 处

> 起点：用户要求「从零重新测一遍 —— 从打开软件到导入文件，每个功能、每个窗口内的按钮都要真实点，不是点开就完」。
> 测试计划与逐项记录见 [`docs/规格与计划/计划与记录/全功能测试矩阵-2026-10-11.md`](docs/规格与计划/计划与记录/全功能测试矩阵-2026-10-11.md)
> 与 [`测试发现-2026-10-11.md`](docs/规格与计划/计划与记录/测试发现-2026-10-11.md)、[`热测试-2026-10-16.md`](docs/规格与计划/计划与记录/热测试-2026-10-16.md)。

| # | 现象 | 根因 / 修法 | 类型 |
| --- | --- | --- | --- |
| bug-1 | 顶部「导入」框拖入文件类型限制丢失（可选中任意文件） | `js/components/App.vue` 把 `importAccept` 从 `js/utils/cardFormats.js`（导出的 `IMPORT_ACCEPT` 常量）误改为 `import cardFormats from '../../main/cardFormats.json'` —— JSON 里**没有** `IMPORT_ACCEPT` 字段 ⇒ `accept` 恒 `undefined`（DF-22 回归）。两处 provide 改回 `importAccept: IMPORT_ACCEPT` | 🐛 功能回归 |
| bug-3 | AI 打标弹窗「⚡ 预填充 → API 兼容」下拉为空、无提示 | `js/components/AITagModal.vue` 模板里用了 `prefillModes` / `compatInfo` / `compatText` / `compatToneClass`，但**从未 import 与定义**（`PREFILL_MODES` / `describeCompat` 在 `js/utils/prefillCompat.js`）⇒ 渲染期恒 `undefined`。补 import + 4 个 computed | 🐛 功能缺失 |
| issue-1 | 未选任何卡时点「🤖 AI 打标」**静默无反应** | `js/composables/useAITools.js` 的 `openAITagModal()` 在无选中卡时直接 return，无任何提示 ⇒ 用户以为坏了。改为 `nativeAlert('请先选择需要打标的卡片。\n（进入「标签 → ☑️ 批量选择模式」勾选卡片，或先打开一张卡后再试）', 'warning')` | 🐛 交互缺陷 |
| hot-1 | 右键菜单打开时按 `Esc` **关不掉**（世界书侧菜单同理） | `js/components/App.vue` 的 `handleExtendedKeys` Esc 分支在菜单打开时仍走原逻辑。改为前置判断：卡片菜单 `contextMenu.value.visible` / 世界书菜单 `wbContextMenu.value.show` 任一打开 ⇒ 关闭对应菜单并 `return`（两个菜单同时打开时一并关闭） | 🐛 交互缺陷 |

**回归覆盖**（真机 CDP + 真实库）：阶段 A~H 全部真实点按 —— 启动/导入 14/14、标签库 7/7、世界书 11/11+8/8、卡片详情、搜索 16/17、AI 打标 27/29、设置与主题 58/58、预设 5/6；
真实库口径：角色卡 `E:\AI\酒馆工具\角色卡`（78 张可解析 + 2 个非角色卡 JSON 被跳过）、世界书 `H:\01\全局世界书`（应用内 35 本）。

**三关验证**：`npm run guard:scope` → 100 文件 0 未定义；`npm test` → **1026 用例全绿**；`npm run build:web` ✅；
真实启动冒烟（`npx electron . --disable-gpu --enable-logging`）→ **无 `[Vue 错误]`**；
修复后复测 **5/5 通过**（导入 accept、API 兼容下拉、未选卡提示、Esc 关右键菜单、世界书增量扫描）。

**同批登记未修（如实记录）**：`js/composables/useChat.js:96` —— 拉取模型列表时 `if (!modelList.includes(apiModel.value)) apiModel.value = modelList[0]`，
当中转站返回非法模型名（如「当前无可用模型」）时会**静默覆盖用户配置**。建议改为「不静默覆盖 + 过滤非法模型名」，本轮仅记录未改。
另：AI-19 思维链防线已用**真实 API** 两轮验证（8 条 ≥200 字诱导提示词，探针 `scripts/probes/_probe-cot-8.mjs`，
样本见 [`docs/技术支持/AI打标/思维链诱导提示词样本.md`](docs/技术支持/AI打标/思维链诱导提示词样本.md)）——
gemini 轮：6/8 模型真输出推理、**0 条污染进标签**；deepseek 轮：0/8 输出推理、0 污染（防线未被考验）。

---

## 🔸 v2.3.9 · 五功能升级 + 打标材料链路 + 一批用户实测修复（2026-10-03 发布）

> 版本：**v2.3.9**（2026-10-03 发布）；本节汇总 2026-10-03 起工作树里的全部改动。
> 用户版（对外）见 [`RELEASE_NOTES.md`](RELEASE_NOTES.md) 的 `v2.3.6` 段 —— **只写用户可感知内容**，本节才是内部细节。

### 一览（按交付顺序）

| # | 内容 | 关键落点 | 单测 | 真机验证 |
| --- | --- | --- | --- | --- |
| ② | 测试会话导出（MD / HTML / 纯文本）+ 通用保存 IPC | `js/utils/chatExport.js`、`file:saveTextFile` | 20 | 探针 12/12 |
| ① | 整库冷备（全量复制 / manifest / 轮转 / 恢复） | `main/fullBackup.js`、`backup:full:*` | 15 | 11/11 + 17/17 |
| ③ | 世界书查重组一键合并（预览 + 键冲突统计） | `js/utils/wbMerge.js` | 12 | 13/13 + 隔离演练 12/12 |
| ④ | 一键质检流水线（5 步只读 → 报告） | `useQualityCheck.js`、`tagStats.js`、`cardAudit.js` | 12 | 15/15 + 12k 吞吐 7/7 |
| ⑤ | 启动自动任务（体检 / 冷备 / 查重，默认全关） | `useStartupTasks.js`、`startupPlan.js` | 13 | 5/5 + 7/7 + 2/2 + 4/4 |
| — | 预填充兼容自动判定（按 API 记忆） | `js/utils/prefillCompat.js` | 8 | 真实 API 写入 + 落盘核对 |
| — | 「⏸ 暂停」= 立即中断 | `chat:abort`、`_chatAborters`、AbortController | — | 探针 6/6（中断 726ms） |

### 本轮登记 / 修复的缺陷

- **DF-29** 批量读正文守卫对「无 `dataLoaded` 字段」的对象**静默空转** → 世界书合并误判「正文无法读取」（真库预览跑不通时定位）；
- **AR-54** 弹窗**关不掉**：setup 返回对象漏暴露 `@close` 处理器（用户实测抓获；并纠正"探针失败不许靠猜归因"的流程教训）；
- **AR-53** 守卫 `guard:scope` 漏检「箭头函数/闭包内的未定义引用」⇒ 两次「名字对不上=undefined」只被探针抓到；
- 同批补暴露 4 个挂载回调（`onFullBackupDirChange` / `onFullBackupKeepChange` / `onFullBackupRestored` / `qcCurrentIndex`）—— 与 AR-54 同类根因。

### 验证口径（本轮全部真机 / 真实库）

- `npm test` **973 用例全绿 / 71 文件**；`npm run check` 全绿；`npm run build:web` ✅；
- 真实库只读验证：角色卡 77 张、世界书 `H:\01\全局世界书`；写操作一律临时目录 / 隔离副本（冷备演练、世界书合并演练）；
- 手动测试：CDP **真实鼠标点按**探针（`_probe-manual-clickthrough.mjs` / `_probe-batch-select-buttons.mjs` / `_probe-modal-close.mjs` / `_probe-prefill-compat-ui.mjs`）+ **后台会话监控**（`_watch-manual-session.mjs`）。

---

### 📦 AI 打标「材料链路」一批改造：世界书材料保真 + 口径分叉 + 分段上限可调 + 占位符与三档（2026-10-03）


> 用户诉求链：「加上一个新的选择框控制发送角色卡的哪些字段」→（另立 v2 讨论稿、**封存**）「应该调整成直接发送世界书内容给 ai 吧，不然打标失误太大了」
> →「图片里的这部分在有了上面的自定义提示词之后是不是已经没啥存在的必要了，这个也只是合并成 User 而已反而限制了自由度」
> →「目前只要把世界书的内容用例如 `$1` 这样的符号代替，到时候自定义上面的预设直接填入就行了」→ 拍板「v2 作为技术讨论封存；按 v1 的倾向开干」。
> 方案与拍板记录：`docs/规格与计划/AI打标/AI打标-材料直发与占位符接管方案.md`（Q1~Q10 全部拍板）。

### ✨ 用户可感知的变化

- **世界书材料补全（打标准确性）**：送给 AI 的每一条词条现在带**词条名**（作者写的摘要 —— 旧实现只用触发词顶替，
  而真实库的触发词常是 `{{user}}` / 你 / 我 这类零信息量词）、**触发词 / 次级触发词 / 常驻标记**，另加**书级简介**与**词条数**；
  **已禁用的词条不再送去打分**；
- **世界书有了专用系统提示词**：不再套用「角色卡标签分析助手…你会收到 描述/首句/性格/卡名」那套（与实际材料不符）；
  「📝 系统提示词」页新增 **🌍 世界书专用 System** 三选一（内置世界书文案（默认）/ 沿用通用 System / 自定义，**留空自动回退内置、不会静默失效**），
  打标日志会明确告诉你本次用的是哪一套；
- **「⚙️ 执行管线」新增「🌍 大幅书最多分段数」滑块**（默认 40 = 与旧行为逐字一致；范围 1~300）：
  超长世界书按段落切分、段数超上限时均匀采样，上限越高覆盖越全、每本请求数也越多（滑块旁有成本提示）；
- **「✨ 自定义模式」新增「🔗 材料占位符」**：在任意段（**含 SYSTEM 段**）写 `{{材料}}` / `{{候选池}}` / `{{输出要求}}` /
  `{{任务说明}}` / `{{附加要求}}` / `{{破限}}`（`$1` = `{{材料}}` 的别名），发送时**就地替换**成对应材料；
  **写进段里的那一类不再自动附加**（接管即抑制）；每个占位符可一键插入，段头显示 🔗 徽标，未识别的占位符会提示（原样发送）；
- **「📎 程序材料自动附加」三档**：🟢 兼容（默认，与旧行为一致）/ 🟡 半自动（只自动附加材料 + 候选池）/
  ⚪ 全手动（全靠占位符）；预览里每段显示 `🔗 已由占位符接管` / `🚫 当前档不送` / `自动附加`；
  全手动档若没有任何段引用材料 ⇒ 预览红字警告 + **开始打标前二次确认**（防静默空跑）；
- **测卡「世界书」页空态文案纠正**：独立世界书**从不**参与测卡注入。

### 🧩 关键文件

- **新增纯函数** `js/utils/wbMaterial.js`（世界书材料：`comment` 优先当标题 / 简介 / 触发词 / 跳过禁用；**四处消费点同源** —— ① 规则 ② 向量 ③ LLM 预览）
  - `js/utils/tagPromptVars.js`（`parseSegmentVars` / `applySegmentVars` / `splitPartsByVars` / `buildVarsFromParts`）；
- `js/utils/llmPromptRoles.js`：`DEFAULT_SYSTEM_PROMPT_WB` / `WB_SYSTEM_PROMPT_VARIANTS` / `WB_SYSTEM_MODES` /
  `normalizeWbPrompt` / `resolveRolePromptsForKind`；`normalizeRolePrompts` 返回新增 `wb` 三态；`buildLlmMessages({ kind })`；
- `js/composables/useAITools.js`：材料构建改调纯函数；**① 规则层 / ② 向量层 / ③ LLM 层全部改走唯一入口 `consumeWorldbookBodies`**
  （② 层从「整批正文常驻」改为「逐本读 → 只留 800 字 → 立即释放」；③ 层单本读入用 `release:false` + `finally` 交还）；
  `WB_SEGMENT_MAX_SEGMENTS` 常量 → `resolveWbSegmentMax()`（读 `ui.tagWbSegmentMax`，夹 1~300）；
  自定义模式新增占位符替换 + 三档分流 + `customModeLacksMaterial()` 二次确认；世界书日志新增「🌍 世界书 System：…」一行；
- `js/composables/useWbAutoGroup.js`：`collectBookMaterials` 改走唯一入口（不再自写 ensure/release 循环）；
- `js/components/AITagModal.vue`：「🌍 世界书专用 System」三选一 + 「🌍 大幅书最多分段数」滑块 + 「📎 程序材料自动附加」三档 +
  「🔗 材料占位符」图例/插入按钮/段徽标 + 预览段状态角标 + 未识别占位符/全手动告警；
- `js/components/App.vue`：新状态 `tagWbSegmentMax` / `tagAutoMaterial`（localStorage + `ui` 段落盘 + 探针可读的 `rolePrompts()` 读数）；
  `withWbPromptShape()`（加法式补 `llmRolePrompts.wb`，不删旧键 ⇒ 可回滚）；`materialPreview` 增加 `status`（auto/taken/dropped）与 `varInfo`；
  预览懒加载**加 gate（只在弹窗打开时读）+ 关闭时交还本次读入**；`wbCtx` 补注入 `consumeWorldbookBodies`；
- `js/components/ChatTestSidebar.vue`：空态文案纠正（CT-21）。

### 🧪 验证

- `npm test` **878 全绿**（+54：`wbMaterial` 17 / `tagPromptVars` 24 / `llmPromptRoles` 世界书三态与换表 13）；
- `npm run check`（`guard:batch-read` + `guard:scope` + `guard:dedupe` + `test`）**全绿** ——
  其中 **`guard:batch-read` 从「违规 5 处」→ 0**，且**没有放宽白名单**（仍为 4 个文件）；
- **真实库只读探针** `scripts/probes/_probe-wb-material-real.mjs`（`H:\01\全局世界书`，纯读不开 GUI）：
  39 文件 / **35 本可解析** / **7768 词条**，其中 **7725 条（99.4%）有词条名**（旧实现全部丢弃）、**120 条禁用词条被跳过**；
  材料最大 **960,877 字**、均值 140,317 字 ⇒ **28/35 本会走分段**、7 本超 4 万段上限量级；
- `npm run build:web` ✅；**三次真实启动冒烟**（批次 A / B / C，隔离 profile）均无 `[Vue 错误]`、无未捕获异常。

### 🖐️ 真实 UI 手动测试（2026-10-03 用户指令「进行手动测试」）

新增探针 `scripts/probes/_probe-aitag-material.mjs`（CDP 驱动**真机真库**：真库 = `H:\01\全局世界书`，
写操作仅限隔离 profile 的标签映射）——**25/25 PASS**：

| 组 | 覆盖 | 关键实测值 |
| --- | --- | --- |
| M2 | 真库材料保真（AI-14） | 目标书（9.93MB）预览材料 = `词条数：1903（另有 2 条已禁用，未送）` + `【文风参考】`（词条名）+ `触发词：…` |
| M3/M4 | 三页新 UI + 分段上限滑块 | 滑块默认 **40** / max **300** → 拖到 120 生效 → 「⟲ 默认」回 40 |
| M5 | 世界书 System 三态（AI-15） | 点「沿用」→ 落盘 `wb.mode='inherit'`；点回内置 → `default` |
| M6/M7 | 三档 + 占位符 + 预览状态 | 一键插入把 `{{材料}}` 写进段；全手动档 → 材料 `taken` / 任务说明·候选池·输出要求 `dropped`；DOM 角标「🔗 已由占位符接管」「🚫 当前档不送」 |
| M8 | 全手动 + 无材料占位符 | 判据 `lacksMaterial=true` + 预览红字警告 |
| **M9** | ⭐ **AI-12 真库对照** | 把 9.93MB 重书**释放成懒加载态**（`dataLoaded=false`、内存 0 词条）后跑规则层 → **命中「只存在于词条正文」的探测词**（修复前必然「未命中」）|
| M11 | LLM 层 + Q8 上限真实链路 | 打印「🌍 世界书 System：…」；`fetch failed` 走**降级阶梯**并归类为「网络/超时」（无 API 时不崩不静默）；超限日志 `材料 374547 字（112 段）超上限：均匀采样 40 段…（上限 = 40，可在「⚙️ 执行管线」页调整）` |
| M10 | 渲染健康 | `console.error` **0 条** |

**手动测试抓出并当场修好 2 个缺陷**（已登记 [AI-16](docs/bugs/BUG-AI打标与标签.md) / [AI-17](docs/bugs/BUG-AI打标与标签.md)）：

1. **AI-16 · 预览不随正文载入刷新**：`materialPreview` computed 在「当前书」分支只读 `activeWorldbook`（ref），
   而正文按需载入后只 `triggerRef(worldbooks)` ⇒ computed **不在依赖图里、永不重算**，正文读完了预览还停在「未载入」/旧内容
   （与 CT-02「读存储的 computed 永久缓存」同一类坑）。修：`materialPreview` 开头 `void worldbooks.value;`。
2. **AI-17 · 未载入显示成「词条数：0」**：把"没读进来"演成"这本书是空的"（PK-31 同类）；发送链路还会照旧发一次无用请求。
   修：新增 `isWbBodyLoaded()`；未载入时输出**显式标注**，LLM 层直接记「正文未载入（读取失败）→ 无匹配」不发请求，
   向量层送空文本、规则层日志写明原因、预览段 `note` 同步提示。

> 📌 **教训（写进 AI-16/AI-17 的防再犯）**：本轮 5 个"失败项"里 4 个是**探针自己写错**（没选中"当前书"→ 预览 `targetCount=0`；
   没切页签就断言页签内容；把"规则-only 不打印 System 行"当 bug），1 个是**真缺陷**。
> ⇒ **探针失败先自证**（是产品坏了还是断言写错了），再下结论；而"界面显示得像坏了"的问题**只有真机手动测试能发现**（单测 879 条全绿也照样漏）。

### 🎨 主题修复（2026-10-03 用户实测「主题颜色有问题修一修」）→ 已登记 [AI-18](docs/bugs/BUG-AI打标与标签.md)

- **现象**：`slate` 主题下，打标弹窗里本批新增的 **🔗 材料占位符** 与 **🌍 世界书专用 System** 两块显示成
  「**浅色卡片贴在深色背景上**」；同批审计还发现**存量**的段角色徽标、顶部横幅等也有「深字压深底」。
- **根因**：主题体系是 `css/style.css` 里**逐个工具类重映射**的白名单制 —— 已覆盖 `bg-white` / `bg-gray-*` /
  `rose|emerald|amber|indigo` 若干档 + `text-gray-300..900`，但 **`slate-*` 与 `teal-*` 整个 family 从未覆盖**，
  `/60` 这类不透明度变体（`bg-indigo-50/60`）也没有。实测底色：材料占位符块 `rgb(248,250,252)`、世界书块 `rgba(240,253,250,0.6)`。
- **修复**：① 新增块改用**已主题化家族**（`bg-slate-*`→`bg-white`/`bg-gray-50|100|200`、`text/border-slate-*`→`gray-*`），
  顺带把 3 处未覆盖强调色换成已覆盖档；② 世界书块加专用类 `.jsk-wb-block` + 按主题覆盖（同 `.jsk-preview-target` 先例，不动全局 teal）；
  ③ 系统补齐 **20 个**漏映射的浅色意图类（含存量的 `bg-indigo-50/60`、`text-indigo-900`、`text-amber-700|800|900`、
  `text-blue-600|700`、`text-purple-600`、`text-green-600`、`border-indigo-300|purple-300` 等），取值沿用两套块已有约定。
  **light 主题一条未动**。
- **验证（实测）**：新增两个探针 —— `scripts/probes/_probe-tagmodal-theme-audit.mjs`（静态审计：漏映射 **20 → 0**，
  剩 2 条白名单：`selection:bg-blue-200`、由专用类覆盖的 `bg-teal-50/60`）与
  `scripts/probes/_probe-tagmodal-theme-measure.mjs`（运行时读真实样式 + **半透明底逐层合成**算对比度，三主题各测一遍、
  测完自动恢复原主题）：材料占位符 **slate 11.87 / dark 11.86 / light 10.31**；世界书专用 System **8.34 / 8.37 / 5.34**。
- ⚠️ **教训**：对比度测量**必须先逐层合成半透明背景** —— 初版探针把 `rgba(13,148,136,.14)` 当不透明算出「2.53」，
  是**假警报**（合成后实际 8.34）。凡"tint 叠在卡片上"的配色都要合成后再判。

#### 🎨 追加（同日第二次反馈：预览区空态框）

- **现象**：`slate` / `dark` 下，预览区空态框（「未打开世界书…」与「还没有任何段」）是**亮灰药丸**，灰字几乎看不清。
- **根因**：同一白名单缺口的**半透明变体**漏项 —— 主题块只映射 `bg-white`，**`bg-white/50` 从未映射**
  ⇒ 深色下 = 50% 白叠深面板 = 亮灰块。同类还揪出 `bg-amber-100`（本批新增的教程按钮 hover，深色下会闪亮）。
- **修复**：`bg-white/50` → dark `rgba(17,24,39,.5)` / slate `rgba(15,23,42,.5)`（保住"内凹面板"观感）；
  `bg-amber-100` → 两主题 `rgba(245,158,11,.25)`。**light 主题不动**。
- **验证（逐层合成 + 真机截图取像素）**：空态框对比 **dark 2.54 → 6.99**、**slate 2.56 → 6.96**（light 4.83 不变）；
  真机截图取像素：框内底色 `(143,148,157)` → **`(23,32,50)`**、页面底色 `(30,41,59)`、文字 `(148,163,184)`。
- **探针同步修好**（否则下次还会漏）：审计扩展支持 `white|black` 与 `/NN` 透明度变体 + **带原因的白名单**（干净运行退出码 0）；
  并修了「CSS 转义斜杠（`.bg-indigo-50\/60`）导致已覆盖项被误报」的匹配 bug。
- ⚠️ **两条新坑**：① **`bg-white` 有规则 ≠ `bg-white/50` 有规则**（半透明变体要单独覆盖）；
  ② **工具先自检**：本轮「漏报 + 误报」两次都是探针问题而非产品问题，别拿工具的报数当结论。

### 📖 自定义模式「图文教程」（2026-10-03 用户需求：「自定义模式有些复杂，需要一个教程辅助熟悉」）

- **用户可感知**：「✨ 自定义模式」页头部、**「⟸ 映射当前提示词」左边**新增 **📖 教程** 按钮；点击打开图文教程弹窗
  （左目录 + 右正文，**10 节**）：
  ① 这是什么 / 何时用（两条链路二选一图解）② 段与角色（段 → messages[] 映射图解）③ 预填充原理（含降级阶梯与打包禁用）
  ④ 程序自动材料（四类材料对照表 + 📨 发送预览在哪看）⑤ 自动附加三档（差异表 + 全手动空跑告警）⑥ 占位符（8 项说明 + 「接管即抑制」图解 + 四条硬规则）
  ⑦ **三个可一键套用的配方**（🅰 极简单段 / 🅱 分角色 + 预填充 / 🅲 全手动含思维链引导）⑧ 读懂发送预览（五种角标含义 + 锁定/折叠）
  ⑨ 功能边界（世界书专用 System 在自定义模式**不生效**、打包不参与占位符、破限要自己插、规则 / 向量层不受影响）
  ⑩ 排错清单（6 条症状 → 原因 → 做法）。
- **关键文件**：新增 `js/components/CustomModeGuide.vue`（单文件教程；**图 = 内联 SVG 图解**，用 `currentColor` 随三主题自适应）；
  `js/components/AITagModal.vue` 加教程按钮 + 挂载 + 配方转发（`apply-guide-recipe`）；`js/components/App.vue` 加 `applyGuideRecipe`
  （**已有段时先确认**，走既有 `tagCustomSegments` 持久化出口）。
- **为什么图用 SVG 而不是截图**：本仓库**零图片资源**（无 `public/`、无 `assets/`、无任何图片 import 的构建管线）；
  引入 PNG 要另开构建管线，且截图会随主题 / 版本过期。SVG 图解与代码同源、任意 DPI 清晰、三主题自适应。
- **验证**：新增真机探针 `scripts/probes/_probe-custommode-guide.mjs`（CDP 驱动真界面点按钮 / 切章节）——**11/11 PASS**：
  弹窗打开 · 目录 10 节 · ① 节图解渲染 · **9 节逐一切换均有内容** · 配方 3 个且套用按钮存在（探针**故意不点**，避免覆盖既有段）·
  占位符 8 项 · **字面量花括号显示正常** · 「知道了」可关闭且打标窗仍在 · **无「运行时模板编译 / 组件未解析 / 未定义属性」告警**。
  `npm test` **879 全绿**；`npm run check` 全绿；`npm run build:web` ✅。
- ⚠️ **本轮踩到并已修的两个坑（接手必看）**：
  1. **不要写 `template: '...'` 字符串子组件** —— 项目是 Vue **runtime-only** 构建（`vite.config.mjs`），运行时模板编译不可用，
     那样写会**渲染成空 + 运行时报错**。教程里 8 个图解 / 提示块因此全部改成**单模板内联标记**（该文件是零子组件写法）。
  2. **新增的 handler 必须加进 `setup()` 的 `return`** —— `applyGuideRecipe` 漏了 return，模板 `@apply-guide-recipe` 解析不到，
     真机报 `Property "applyGuideRecipe" was accessed during render but is not defined`（README 开工清单本就有这一条，这次又踩了一次）。
  3. **过渡类断言要轮询**：教程是 `<transition name="fade">`，窗口被遮挡时 Chromium 节流 rAF，淡出可能被推迟 ⇒
     固定等待后做一次性 DOM 断言会假失败（`_probe-aitag-hot.mjs` 头部早就记过这个坑）。

### 🐛 v2.3.6 修复：一键质检弹窗**关不掉**（AR-54，用户实测）—— 2026-10-03

- **用户可感知**：「🧪 一键质检」弹窗打开后点「✕ 关闭」/「知道了」**毫无反应**，只能刷新页面。
- **根因**：`App.vue` 的 setup 返回对象**漏暴露 `closeQualityCheck`** ⇒ 模板 `@close="closeQualityCheck"` 的监听器是 `undefined`
  ⇒ 组件 `$emit('close')` 无人接收、`show` 永不翻假。
- **修复**：补进返回/ctx；新增**真实鼠标点按**回归探针 `scripts/probes/_probe-modal-close.mjs`（**4/4**）。
- ⚠️ **过程反省**：这条**在上一轮「真实点按」里已经失败过**（QC 阶段关闭那步 3/3 ❌），但被当成「探针坐标问题」放过 ——
  教训进 [AR-54](docs/bugs/BUG-架构与渲染.md)：探针报错先做 `elementFromPoint` 命中测试，分清「探针问题 / 应用问题」再下结论；新增弹窗必须验「点关闭」。


### 🛑 v2.3.6 修复：「⏸ 暂停」改为**立即中断**（原为最多晚 120 秒才停）—— 2026-10-03

- **用户可感知**：打标中点「⏸ 暂停」→ **秒级停下**（原来要等当前请求返回，遇到中转挂死时最多要等 120s 超时，表现为"暂停失效"）；
  暂停按钮即时变「⏸ 正在收尾…（等当前请求中断）」，下方出现说明行；收尾期**「取消」按钮可用**（可先关窗，打标在后台收尾）。
- **实现（C）**：主进程新增 **`chat:abort` IPC** + `_chatAborters` 在途请求登记表；`fetchWithRetry` 的 chat 通道改用**真 AbortController**
  （保留 120s 超时兜底，同时可被手动中断）；`preload` 暴露 `abortChatMessage()`；`pauseTagging` 置标志后**立刻**调用它。
  渲染层配套：暂停/中断时**不重试、不做预填充阶梯降级**（抛哨兵 `__PAUSED__`），分段/逐卡捕获哨兵 ⇒ **不计失败、不落盘**，该卡留待「继续未完成」重跑。
- **关键坑（已修）**：Node `fetch` 被 abort 时 `e.message` 是 `This operation was aborted`，自定义原因在 `e.cause` / `signal.reason` 里 ⇒
  首版按 `message` 判定失败，被当成"超时"**重试**了一次，于是又挂住（探针抓到 `state=pending`）。现按 `cause/reason` 判定。
- **验证**：新增 `scripts/probes/_probe-chat-abort.mjs`（**零 API 成本**：本地起"永不响应"服务器制造挂死请求）——
  实测**中断耗时 726ms**、错误文案 `已中断（用户暂停）`、`aborted: 1`；未修前同一探针 = 永久挂起。

### 🧩 v2.3.6 新增：预填充兼容**自动判定**（按 API 记忆，自动增删适配）—— 2026-10-03

- **用户可感知**：AI 打标弹窗 →「⚡ 预填充」里新增 **「API 兼容」** 三态选择（自动判断 / 总是先试 / 从不发）+ 一行状态说明；
  **自动档**会按「**主机 + 模型**」记住该 API 是否吃「以模型轮结尾」的请求。
- **解决的痛点**：部分上游/代理（如 `Requests ending with a model turn are not supported`）不允许最后一条是 assistant 轮，
  而打标分角色链路的「全量」形态恰好会在 messages 末尾追加 assistant 预填充 ⇒ **每次请求都白撞一次**再降级「去预填充」。
  现在：**首次被拒即记住**，之后该 API 的请求**直接不带预填充**（日志给一行 dim 说明），不再浪费请求与延迟。
- **判定与记忆**：新增纯函数 `js/utils/prefillCompat.js`（`apiCompatKey` 键归一 / `isPrefillRejected` 错误族识别（含内嵌 JSON 的包装消息）/
  `decidePrefill` 三态决策 / `recordCompat` 纯函数式记忆 / `sanitizeCompatTable` 脏配置清洗）；
  记忆落 `app_config.json` 的 `ui.prefillCompat = { mode, table }`（`useConfigPersistence` 收集 + 启动恢复并清洗）。
- **学习双向**：带预填充**被拒** ⇒ 记「不支持」；带预填充**成功** ⇒ 记「支持」（仅状态变化时写盘，避免写放大）。换模型/换端点各记一条键。
- **验证**：单测 `test/prefillCompat.test.mjs` **8 条**（含用户实测那条 400 报错原文的识别）；
  **真机实证**：用户真实 API（`gcli.ggchan.dev` + `假流式-gemini-3-flash-preview`）首次打标即写入
  `{"support":false,"note":"model-turn 结尾被拒","samples":1}`，且**刷新后仍在**（落盘核对一致）；
  UI 探针 `scripts/probes/_probe-prefill-compat-ui.mjs`（真实点按）验证三态下拉与状态文案。
- ⚠️ **注**：`always` 档 = 忽略记忆每次先试（调试用）；`never` 档 = 完全不发预填充（等价于清空预填充但保留字段）。

### 🎨 v2.3.6 修复：定位体验 + 悬浮批量条（用户实测 2026-10-03）

- **「定位」不再被弹窗挡住**：一键质检报告里点「定位」→ **先把质检弹窗收起来**，再打开目标卡（并提示「已定位到《卡名》」）；报告不丢。
- **悬浮批量条补「☑️ 全选 / 🔄 反选」**：作用于**当前筛选/搜索结果**（与「标签(T)」菜单同口径）；
  布局改为**两行分组**（范围操作一行 / 卡片操作一行），按钮宽度与间距放宽（用户反馈 7 个挤一行太密）；条内反馈用**非阻塞 toast**，菜单命令行为不变。
- **补暴露 4 个挂载回调**：`onFullBackupDirChange` / `onFullBackupKeepChange` / `onFullBackupRestored` / `qcCurrentIndex`
  此前只在 setup 里定义、**没进返回对象** ⇒ 模板绑定为 `undefined`（冷备弹窗改保留份数/目录、恢复后刷新、质检「第 n/5 步」都是哑的，控制台刷 Vue warn）。
  —— 与 AR-54 同一类根因，均由**真实点按探针 + 后台会话监控**抓出。
- **验证**：`_probe-batch-select-buttons.mjs`（真实点按）**7/7**；`_probe-manual-clickthrough.mjs` 质检阶段 **10/11**（定位断言：卡片打开 + 弹窗收起 + 报告仍在）；`_probe-modal-close.mjs` **4/4**。

### 🚀 v2.3.6 ⑤ 启动自动任务（可选：体检 / 冷备 / 查重）—— 2026-10-03

- **用户可感知**：设置菜单新增 **「🚀 启动任务…」** —— 可勾选启动后自动做的事（**默认全关**）：
  「启动轻量体检」（静默统计，一条摘要（点击查看）→ 打开一键质检弹窗）、「启动自动冷备」（用已配置的冷备目录）、「启动自动查重」。
  可设延迟（1000~10000ms，默认 3000）：等「配置恢复 + 首次扫描」完成后**再等这么久**，不与首屏抢资源。
- **不打扰**：所有结果合并成**一条** toast（可点击打开质检），其余只进日志；某项失败只记日志、不阻断后续；
  **默认全关**时冷启动行为与 v2.3.5 **完全一致**（零日志、零提示、零调度）。
- **关键文件**：新增 `js/utils/startupPlan.js`（纯函数：配置归一/开关解析/摘要文案）、`js/composables/useStartupTasks.js`（调度执行，无 vue 依赖）、
  `js/components/StartupTasksModal.vue`、`test/startupTasks.test.mjs`（**13 条**）；`useCommands.js`（设置菜单 order 60）、
  `useConfigPersistence.js`（`ui.startupTasks`）、`App.vue`（onMounted 尾部调度 + 顶层挂载）、`ToastContainer.vue`（可选点击回调）。
- **验证**：单测 **13/13**；真机三段验收 `_probe-startup-tasks.mjs`：默认全关 5/5、**真实库三任务 7/7**、复位 2/2 +
  全关重启复校 4/4（真实库：体检数字与质检报告**完全一致**、冷备 85 文件/0.5s、查重已发起、点击摘要 toast 打开质检弹窗、总用时 1.8s）；
  `npm test` **965 全绿**；`npm run check` 全绿；`npm run build:web` ✅。
- ⚠️ **接手须知（本轮纠正）**：**`--user-data-dir` 并不改变 `app.getPath('userData')`** —— 本项目 userData 恒为
  `%APPDATA%\sillytavern-card-manager`，所以「换个 profile 跑」**并不能隔离 app_config.json**；写配置类的验收要么用真实 profile + 事后复位，
  要么先给主进程加一个真正的 userData 覆盖开关。另：`guard:scope` **不检查箭头函数/闭包内的引用**（本轮两次「名字对不上 ⇒ undefined」都是探针/单测抓到的）。

### 🧪 v2.3.6 ④ 一键质检流水线（只读检查 → 一份综合报告）—— 2026-10-03

- **用户可感知**：维护菜单新增 **「🧪 一键质检…」** —— 勾选步骤、点「▶ 开始质检」，一条流水线跑完给一份**综合报告**：
  S1 重新扫描 → S2 查重扫描 → S3 标签分析（无标签卡 / 覆盖率 / 单标签卡 / Top 榜）→
  S4 卡片质量巡检（简介空 / 无标签 / 开场白空 / Token 超阈值，阈值可改，默认 8000）→ S5 世界书词条体检（空词条 / 孤儿触发词 / 重复）。
  每步结果**可折叠**、列前 50 条问题清单、**「定位」直接打开那张卡**；底部可**「📋 复制报告」**与**「💾 导出 Markdown」**。
- **只读承诺**：整条流水线**不修改、不删除、不保存任何数据**；查重自带的「清理」按钮不在流水线内触发（弹窗内也写明）。
  报告尾部提示「动手清理前建议先做 📦 整库冷备」（只提示，不自动执行）。
- **步骤健壮性**：每步失败**记录后继续**（不拖垮整条流水线）；未打开世界书时 S5 自动 `跳过`；运行中可**中止**（已完成的结果保留，后续标记已中止）。
- **关键文件**：新增 `js/utils/tagStats.js`、`js/utils/cardAudit.js`、`js/composables/useQualityCheck.js`、`js/components/QualityCheckModal.vue`、`test/tagStats.test.mjs`（**12 条**）；
  `useCommands.js`（维护菜单 order 70）、`App.vue`（顶层挂载 + 依赖注入 + ctx）。
- **口径**：标签字段回退 `tags → customTags`（与查重契约同口径）；卡片正文位置与 Token 估算**复用既有函数**（`estimateCardTokens`），不造第二套。
  大库分片遍历（每 200 条让出一次主线程），避免长任务卡 UI。
- **验证**：单测 **12/12**；真机只读探针 `_probe-quality-check.mjs` **15/15 PASS**（真实库 77 张：全流程 **136ms**、S3/S4 数字与探针**独立复算逐项一致**、导出报告落盘**逐字一致**、定位可用、中止可用）；
  大库吞吐 `_probe-qc-perf.mjs` **7/7 PASS**（真实条目形状 ×12,000：S3 14ms / S4 4ms、单片最大 **0.8ms**）；`npm test` **952 全绿**；`npm run check` 全绿；`npm run build:web` ✅。
- ⚠️ **未实跑项（如实记录）**：11,849 压测库未在 app 内实跑 —— 主进程路径白名单只由「UI 打开目录」建立（实测返回「路径越界，操作被拒绝」），需在界面打开该目录；
  已用「真实条目形状 ×12k」测吞吐替代，口径写在探针头部。

### 🔀 v2.3.6 ③ 世界书查重组一键合并（执行前预览 + 键冲突提示）—— 2026-10-03

- **用户可感知**：世界书查重弹窗里，每个重复组的标题旁多了 **「🔀 合并此组」** —— 一键把这一组并成**一本新书**；
  点下去**先给预览**（来源书清单：各自词条数 / 将并入多少 / 与前面重复多少；汇总：原词条 → 产出 / 跳过重复 / 键冲突组数），
  确认后才执行。原来的「🔗 多本世界书智能合并」入口同样改成**先预览再执行**（不再点完就直接合）。
- **保守默认**：预览里的「合并后把源书移入回收站」**默认不勾**（源书全部保留，核对无误再清理）；勾了也是移入回收站，可回退。
  「仅同名」（内容不同源）的组**硬禁用**合并（按钮不出现，显示「⚠️ 仅同名 · 不可合并」）。
- **算法升级（可测单一事实源）**：合并算法从 `App.vue` 内嵌提取为 `js/utils/wbMerge.js` 纯函数，并修掉两个老隐患——
  ① **去重键顺序敏感**（`["A","B"]` 与 `["B","A"]` 曾被判为不同词条）⇒ 改为 keys 逐项归一 + 排序后比对；
  ② 新增**键冲突**报告：同触发词、不同正文 ⇒ **两条都保留**（不自动取舍），预览里列出前 20 组供人工整理。
- **关键文件**：新增 `js/utils/wbMerge.js`、`js/components/WbMergePreviewModal.vue`、`test/wbMerge.test.mjs`（**12 条**）；
  `App.vue`（`prepareWbMergePreview` / `confirmWbMerge` / `mergeWbDedupeGroup` + 顶层挂预览弹窗）、
  `WbDedupeModal.vue`（组卡片按钮 + `merge-group` 事件）、`WbMergeModal.vue`（改为打开预览）。
- **顺带修复 DF-29**：批量读正文守卫（`consumeWorldbookBodies`）对**没有 `dataLoaded` 字段**的条目
  （查重扫描快照就是）会**静默空转** —— `done` 计满、`failed` 为空，但正文始终是 `null` ⇒ 合并误判「正文无法读取」。
  现判据改为「内存里没有正文」（`!item.data`）并按要求补 `dataLoaded`；同时合并入口改用 `worldbookEntryList`
  兼容「数组 / ST 原生字典」两种 entries 形态。
- **验证**：单测 **12/12**；真机只读探针 `_probe-wb-merge.mjs` **13/13 PASS**（真库 `H:\01\全局世界书` 查重 4 组 → 预览数字自洽 → 取消不写盘）；
  **隔离副本落盘演练** `_probe-wb-merge-drill.mjs` **12/12 PASS**（真实书副本 + 真实扫描链路：预览 → 执行 → 新书落盘 → 内容并集一致 → uid 唯一 → 源书保留）；
  `npm test` **940 全绿**；`npm run check` 全绿；`npm run build:web` ✅。
- ⚠️ **接手须知**：查重入口读正文必须走 `consumeWorldbookBodies`（PK-33）且**判据用目标状态**（DF-29）；
  合并产出的是新书（`path` 为空字符串）⇒ 依赖智能落盘分配；保存链路会按 ST 口径**重新编号 uid**（0/1/2），
  不要在合并后断言 uid 的字符串形态。

### 📦 v2.3.6 ① 整库冷备（一键全量快照）—— 2026-10-03

- **用户可感知**：维护菜单新增 **「📦 整库冷备…」** → 弹窗里选一个冷备目录（建议与库**不同盘**）、设保留份数（默认 3），
  点「📦 立即冷备」就把**当前库整个目录树**（含子文件夹）复制过去；带**实时进度条**、可**取消**（半成品自动清理）；
  列表显示每份的时间 / 大小 / 文件数 / 源库，可 **♻️ 恢复** / **🗑 删除**（删除走系统回收站，不是硬删）/ 打开目录。
  保留份数超出后**最旧一份自动进回收站**；**恢复**会先把当前库原地改名为「库名_恢复前_时间戳」再复制回来 —— 旧库体不会丢。
- **定位**：配置备份（`app_config.json`）与「单卡/单书/单预设快照」之上的**第三层：整库时间点**（改一批卡前先冷备 / 换机迁移 / 误操作整体回滚）。
- **关键文件**：新增 `main/fullBackup.js`（逐文件复制 + manifest + 轮转 + 恢复 + 防呆）、`js/components/FullBackupModal.vue`、
  `test/fullBackup.test.mjs`（**15 条**）；`main.js` / `preload.js` 新增 5 个 IPC + 1 个进度事件 + 专用 `openDir`；
  `useCommands.js`（维护菜单 order 60）、`useConfigPersistence.js`（`ui.fullBackup`）、`App.vue`（顶层挂载 + ctx）。
- **防呆（全在主进程，不信任渲染层）**：冷备目录不能是库自身 / 库内 / 包含库的父目录；目标盘可用空间 < 需要×1.2 阻断；
  **同一时刻仅一个任务**；备份/恢复进行中互相排斥。取消/中断的冷备因为**没写 manifest** 不会被列表认可。
- **验证**：单测 **15/15**；真机 UI 探针 `_probe-full-backup-ui.mjs` **11/11 PASS**（真库 85 文件 / 128.6 MB 冷备进临时目录，进度事件到渲染层）；
  真库只读 + **隔离副本**恢复演练 `_probe-full-backup-real.mjs` **17/17 PASS**（字节一致 / 内容回滚 / 旧库留在安全副本 / 轮转 / 防呆）；
  `npm test` **928 全绿**；`npm run check` 全绿；`npm run build:web` ✅。
- ⚠️ **接手须知**：恢复是**写操作**，演练一律用隔离副本库（本批就是这么做验证的）；抢锁必须写在**首个 `await` 之前**（首版有竞态，被单测 `★ 防呆` 抓出）；
  不引入 zip 依赖（v1 目录直拷）；隐藏目录（`.bak_history` / `.trash`）与 `*.tmp` 不进冷备。

### ⬇️ v2.3.6 ② 测试会话导出（Markdown / HTML 单文件 / 纯文本）—— 2026-10-03

- **用户可感知**：测卡侧栏「💬 聊天」页新增 **格式下拉 + 「⬇️ 导出」按钮**（空会话自动禁用）——
  把当前会话导出为 **Markdown（默认）/ HTML 单文件 / 纯文本**；导出后按钮旁给出「已导出 N KB」提示。
  导出的是**当前激活的 swipe 分支**（与界面所见一致）；Markdown 末尾附**变量快照**（yaml）；HTML 版**双击即可看**（内联样式 + 深色自适应）。
- **顺带落地共享底座**：主进程新增通用 **`file:saveTextFile` IPC**（`main.js` + `preload.js`）——
  系统保存对话框 + UTF-8 写盘，**只写用户显式选择的路径**（不接任意路径参数，防写文件后门）；
  默认目录取「下载 → 桌面 → userData」，文件名清洗 Windows 非法字符。「一键质检流水线」的报告导出将复用本通道。
- **关键文件**：新增 `js/utils/chatExport.js`（纯函数：`buildSessionMarkdown/Html/PlainText`、`buildExportFileName`、`sanitizeFileName`、`varsToYaml`、`miniMarkdown` 导出模板渲染）、
  新增 `test/chatExport.test.mjs`（**20 条**）、`js/components/ChatTestSidebar.vue`（下拉 + 按钮 + 提示 + `exportSession()`）、`main.js` / `preload.js`（IPC）。
- **边界**：HTML 段以 **sandbox iframe + srcdoc** 承载（与面板同口径：能渲染、脚本隔离，导出文件不裸跑脚本）；>10MB 先确认；**不写任何应用配置**（纯导出）。
- **验证**：单测 **20/20**；真机探针 `scripts/probes/_probe-chat-export.mjs` **12/12 PASS**（落盘逐字一致 /
  三格式真实导出且互不相同 / 空会话禁用 / 跑完还原原会话数组）；`npm test` **913 全绿**；`npm run check` 全绿；`npm run build:web` ✅。
- ⚠️ **新增测试钩子**：`JSK_TEST_SAVE_PATH`（默认关闭）—— 设置时保存对话框被跳过、直接写该路径，
  供 CDP 探针无人值守验证「导出真的落盘」（原生模态窗无法被自动化点击）；未设置时行为完全不变。

### 💰 打标「本次预估」：要花多少 / 覆盖多少（2026-10-03 用户需求 · **纯显示**）

- **用户需求**：「给卡片和世界书都显示『这次要花多少、覆盖多少』——**只是显示功能**，让用户有数、由用户决定怎么用，后续按反馈再优化。」
- **新增** `js/utils/tagCostEstimate.js`（纯函数）：
  - **实测口径 token 估算**（**0.65 token/字**，来自 2026-10-03 的真实 API 实验：114 请求 / 408,994 字 → 264,094 prompt tokens）；
    ⚠️ 与仓库既有 `tokenEstimate.js`（汉字 ×1.5 的**保守上界**，且 >20 万字截断）**用途不同**，不要互相替换。
  - **世界书成本**：按 `splitTextSegments(材料, 3500)` 切段 + 超 `ui.tagWbSegmentMax` 均匀采样 → 请求数 / 实发字数 / 覆盖率 / 被采样名单。
  - **卡片成本**：按真实打包判据（`描述+首句+性格` 估算 ≤1200 token 视为短卡）连续成组 + 长卡单独成单元 + 超 4000 字分段。
- **UI**：打标弹窗「⚙️ 执行管线」页新增**预估面板**（**卡片 / 世界书两种模式都显示**）：目标数 · 请求数 · token · 覆盖率（实发/全量字数）· 被采样或分段的名单 · 口径说明；
  「🚀 开始智能打标」旁加一行摘要（决策点可见）。
- **零行为变更**：不改发送逻辑、不做拦截、不改打包准入判据 —— 纯读数。内部 `estimateTokens` 的截断与 1.5/字口径**原样保留**（它同时是打包准入判据，改动属于行为变更，留待 Q1 拍板）。
- **验证**：`test/tagCostEstimate.test.mjs` **14 条**（含两条**对真实实测数据**的断言：① 96 万字重书 + cap40 → 40 请求 / 覆盖率 ≈12%（真实库实测 12.0%）② 408,994 字 → 264,094 token，估算误差 ≤15%）；
  真机探针 `scripts/probes/_probe-cost-panel.mjs` **7/7 PASS**：世界书 35 本 → **475 请求 / 980,474 token / 覆盖 28.8%**（与独立预算探针 `_probe-material-budget.mjs` 的 475 请求 / 141 万字**交叉一致**）、被采样名单正确（炎孕 11.9%…）；
  卡片 6 张：打包 1 → **7 请求**、打包 3 → **5 请求**（含超长卡分段 1 张）；分段上限 40→8 → 请求 **475→168**（与设置联动）。
  `npm test` **893 全绿**；`npm run check` 全绿；`npm run build:web` ✅。

### 🐌 性能修复：预览「全部展开」卡顿（2026-10-03 用户反馈「全部展开会出现卡顿如何解决」）→ 已登记 [PK-34](docs/bugs/BUG-性能与大库.md)

- **实测病根（真库 · 真界面，先把数拿到再改）**：世界书「📨 程序自动材料（发送预览）」的每个段在展开时渲染成
  **`<textarea>`**（「全量可编辑」设计），「全部展开」= 一次创建 43 个 textarea 并灌入**整份材料**：

  | 场景 | 材料规模 | 全部展开（点击→首帧 / 次帧） | 单次 longtask | textarea 字符总量 |
  | --- | --- | --- | --- | --- |
  | 筛选结果 = 全部世界书 | 36 组 / 37 段 / **491 万字** | 5,345ms / **16,651ms** | **16,408ms** | **4,909,291** |
  | 当前书 = 最大一本（9.93MB） | 2 组 / 3 段 / 37.5 万字 | 430ms / 1,429ms | 1,399ms | 375,591 |

  代价≈**3.3 μs/字符**、与字符量**近似线性** ⇒ 与 Vue 渲染无关（只有 37 个组 / 段、DOM 仅 +500 节点），
  **纯是表单控件装载百万级字符**。
- **修复（保功能、掐峰值）**：`> 8000 字`的段不再默认建 textarea，改为**只读 `<pre>` 摘要**（前 2000 字）
  - 「🐌 超长段（共 N 字）」提示 + **「📥 载入全部并编辑」**（显式点击才放行**这一段**的全文）。
  ⚠️ 摘要**只读**、绝不把截断文本塞进 textarea（否则用户一编辑就把截断内容写回 override = **数据损坏**）。
  阈值 8000 字的依据：世界书材料普遍 1 万~96 万字（走摘要），角色卡材料多在 8 千以内 ⇒ 日常编辑不受影响
  （实测 20 段短材料仍是可直接编辑的 textarea）。另修 `partTextareaRows` 对整段 `split('\n')` 的写法（改为只取前 20K 字估算）。
- **验证（同条件复测）**：全部世界书 **16,651ms → 267ms（快 62 倍）**，longtask 16,408ms → 257ms，
  textarea 总字符 491 万 → 4.4 万；最大单本 **1,429ms → 43ms**（无 longtask）。
  功能回归 **7/7 PASS**（摘要视图 / 每段都有载入按钮 / 展开后无 >8000 字 textarea / 短段仍可直接编辑 /
  载入全文成功（单段 16,390 字耗时 728ms）/ 锁定段按钮标注「（只读）」）。
  新探针：`_probe-preview-expand-perf.mjs`（量耗时 / longtask）+ `_probe-preview-expand-regression.mjs`
  （断言功能没被改坏，**开头会 Page.reload 做状态隔离**）。
- ⚠️ **接手须知**：给列表放大文本「可编辑」控件前**先算最坏总字符量** —— `v-if` 折叠只挡得住"没展开"，
  **「全部展开」这类批量入口必须自带上限**；性能修复要留**同条件复测探针**。

### ⚠️ 关键坑（接手须知）

- **`consumeWorldbookBodies(..., { release: false })` 是合法用法**（读入后由调用方在 `finally` 交还；`useDedupe` 已有先例），
  不是「绕过守卫」——守卫只认入口，不认语义；
- **打包链路不参与占位符与三档**：`packedOutputRule` 与 `parsePackedTags` 是解析契约（与既有「output 不穿透」同一条约束）；
- **占位符只替换「段内容」**：材料正文里的 `{{user}}` / `{{char}}` 与 `$1` 一律不动（世界书正文自带宏，二次替换会污染原文）；
- 材料变长后**分段与采样上限的影响面变大**（真实库 28/35 本会走分段）——调上限前先看滑块旁的成本提示；
- **本机 `ELECTRON_RUN_AS_NODE=1`** 会让 `electron .` 以 Node 模式启动并直接崩（`electron-updater` 报 `Cannot read properties of undefined (reading 'getVersion')`）
  ——冒烟前先 `Remove-Item Env:ELECTRON_RUN_AS_NODE`；
- Vue 模板里**不能写嵌套花括号插值**（`{{ '{{材料}}' }}` 会被解析成未闭合字符串，`vite build` 直接报 `Unterminated string constant`）——
  需要显示字面量花括号时用 `&#123;&#123;` 实体或在 JS 里拼好。

---

## 🔸 v2.3.5 · 打标「自定义模式（实验）」全系列：段编排 → 完全透明 → 全量可编辑 → 两级折叠（2026-10-03）

> 用户诉求链：「照酒馆提示词管理器做个自定义模式（页签先空白，内容等我填充）」→「加上初始映射」→「路径二选一（单选）」→「接入打标」→「把要发送的卡/世界书内容全部透明化展示、可编辑」→「选 700 张不能一大长段（加组折叠）」→「单卡内容再加一层折叠（段折叠）」→ 文案标注「（实验）」。

### ✨ 用户可感知的变化

- 「提示词」组新增 **「✨ 自定义模式（实验）」** 页签，与「📝 系统提示词」**单选二选一**（打标只执行选中的一条）；
- **多段编辑器**：段 = `{ role: SYSTEM/USER/ASSISTANT, content }`；插入（最上方）/删除/上移/下移；不可变更新、随 ui 段落盘、重启恢复；「⟸ 映射当前提示词」一键把『系统提示词 / 破限 / User / 预填充』映射为初始段（已有段时先确认替换）；
- **接入打标**：唯一出口 `requestTaggingShared` 分流（`tagPromptMode==='custom'` 且「仅 LLM」）→ `buildCustomMessages` 段编排；材料自动拼进「最后一条 user 段」/无 user 段时独立 user 插在末尾连续 assistant 前；`usePrefill=false` 去末尾 assistant 段；`customTailPrefill` 供解析拼回；
- **完全透明化预览**：「📨 程序自动材料（发送预览）」区块——`buildCardPromptParts`/`buildWbPromptParts` = **发送与预览唯一拼装**（`parts.map(p=>p.body).join('')` 与实发 promptText 逐字一致）；
- **全目标展示**：预览重构为「🧱 公共材料（所有卡/书共用）」+「📄 每目标一组（独立发送）」；卡片视图 = 全部选中卡；世界书视图 = 打标范围（当前书 / 筛选结果逐本）；
- **全量可编辑（覆盖）**：任一段可编辑 → `ui.tagMaterialOverrides`（键域 `global` / `card:<id>` / `wb:<path|name>`；空串=有效覆盖）；覆盖在 **parts 构建内部**应用（发送/预览同源）；穿透：单卡/书单发（parts）、超长分段（材料本体 + task/head/output）、打包（task/卡材料；**output 不穿透**——`packedOutputRule` 与 `parsePackedTags` 解析契约）；「⟲ 恢复自动」= 删键；🔒 锁定 = 纯 UI 态（默认解锁）；
- **两级折叠**：① 组折叠（`collapsedGroups`；公共组默认展开、目标组 **>5 默认折叠**）；② 段内容折叠（`foldedParts`；**默认折叠**，段头 = ▸/▾ + 锁钮 + 标题 + 角标 + 字数 + 展开/收起）；折叠全部 `v-if` 惰性渲染；「全部展开/全部折叠」按钮**组+段双控**；
- **「候选池与规则」段显隐**：`useCandidatePool=false` 时不渲染该段（用户要求）；附加要求非空时以「附加要求」段（live 模式，编辑=改 `customAIPrompt` 本体、非覆盖）出现；池开时 pool 段（含附加要求文本）；
- **主题修复**：深色主题（dark/slate）下预览「卡名/书名」组头对比仅 2.1:1 → 新增 `.jsk-preview-target` 专用类 + `css/style.css` 覆盖（→ `#818cf8`，实测 5.0 / 4.6:1）；light 保持 indigo-600（4.4:1）；
- 组头/段头加 `data-sec-head="1"` / `data-part-head="1"` 标记（测试/探针定位；段头同样含 `.group` 类，禁用 `.group` 选择器做定位）。

### 🧩 关键文件

- 新增 `js/utils/customPromptSegments.js`（段纯函数 + `buildSegmentsFromPrompts` + `buildCustomMessages` + `customTailPrefill`）+ `test/customPromptSegments.test.mjs`（15 用例）；
- `js/utils/llmPromptRoles.js`：新增 `composeTagPromptHeadParts`（头部拆 pool/extra；`composeTagPromptHead` 改为其拼接——单测锁定逐字等价，4 新用例）；
- `js/composables/useAITools.js`：`getMaterialOverride`/`cardScopeKey`/`wbScopeKey` + `buildCommonPromptParts`/`buildCardMaterialPart`/`buildWbMaterialPart`/`buildTaggingTaskText`/`buildTaggingOutputRule`；各发送链路穿透（单卡 L1019、分段、打包、世界书 L1392 / L1428）；
- `js/components/AITagModal.vue`：段编辑器 / 预览区块（sections 渲染 + 锁定 / 折叠 / 覆盖事件）/ 导航单选圈 /「（实验）」标注 / `.stop` 事件处理 / max-h 编辑框；
- `js/components/App.vue`：`tagCustomSegments` / `tagPromptMode` / `tagMaterialOverrides` 状态（恢复 + 集中 watch）+ `materialPreview` computed（sections + 字数）+ `setMaterialOverride` / `clearMaterialOverride` + **世界书预览懒加载 watch**（串行 + 令牌取消）；
- `js/composables/useConfigPersistence.js`：三字段收集（含 `tagPromptMode` 曾漏 `.value` 的修复）；
- `css/style.css`：`.jsk-preview-target` 主题覆盖。

### 🧪 验证

- E2E `%TEMP%\jsk-e2e-overrides2.mjs`（副本 9377 + mock 8899）**40 断言全过**：多卡结构 / DOM=计算值 / 覆盖四层一致（计算·DOM·落盘·实发）/ ⭐ 预览=实发逐字 / 池显隐 / 锁定 / 组折叠 G1-G6 / 段折叠 B0-B0c / 打标块（system+custom）；
- 历史轮 E2E：编辑器 7 断言、映射、单选 6 断言（含落盘双向）、接入打标 9 断言、透明化 7 断言；
- 全面审计 `%TEMP%\jsk-full-audit.mjs`（副本）**38 项全绿**：三视图 / 打标窗 7 导航页 / 空态 / 折叠锁定 6 轮循环 / 77 张全选（computed 0.2ms、78 组头、惰性 DOM 仅 ≤6 段卡片）/ 三主题切换 / 持久性（reload + **进程级冷启动**均恢复：覆盖+池开关）/ 坏数据兼容（字符串覆盖→{}、非法段滤除+清洗）/ mock 打标（system+custom）/ **console 0 错误**；
- 三主题 computedStyle 实测（`.jsk-preview-target` / 段卡片浅底深字恒定 / 锁按钮 / 恢复按钮）；
- `npm test` **824 全绿**；`guard:scope` 0 未定义；`build:web` 通过。

### ⚠️ 关键坑（接手须知）

- **prod 构建（app://）下 `__vue_app__._instance` 为 null 且 `_context.provides` 为空** —— 探针必须走 `_container._vnode.component.provides.appCtx`（稳妥=三路径 fallback）；
- **打标完成后窗口自动关闭（2s）+ 后台合成停帧 → `<transition>` 离开动画卡住**（遗留 DOM 悬挂、点击失效）—— E2E 设计原则：**所有 DOM 断言必须放在打标之前**；F 轮打标走 `ctx.startAITagging()` 引擎入口（不依赖按钮）；
- E2E 读盘断言：`ctx.syncConfigToDisk`（App 暴露）为防抖版 → await 后需 wait≈800ms 再读 `app_config.json`；
- 用户实例 reload 后**启动蒙版**淡出可能延迟很久 —— 截图前用「正在载入资源与分类配置」文本轮询等消失。

---

## 🔸 v2.3.5 · URL 导入「三合一」：一条命令按侧边栏当前库自动分发（2026-10-03）

> 用户需求：「增加 URL 导入预设功能」→「三个库的 URL 导入都收进文件菜单，侧边栏入口删除」→「三合一升级：采用侧边栏库切换实现」。

### ✨ 用户可感知的变化

- **「文件」菜单只保留一条「🌐 从链接导入（当前库）...」命令**：标题随**侧边栏切换的库**动态变化（角色卡 / 世界书 / 预设），点击即对**当前库**导入 ——
  弹窗粘贴 JSON 直链（Discord / GitHub 等 CDN）即可拉取；预设/世界书**自动落盘**（**同名不覆盖**）并加入列表（预设自动打开编辑器）；插件视图下自动置灰；
- **侧边栏的 URL 输入行已移除**（世界书高级工具浮层 + 预设工具栏）—— 入口统一在菜单，界面更清爽；
- 拉取链路 = 前端直连失败时**自动回退主进程**下载（绕开 CORS），带 50MB 体积守卫；解析前清洗 BOM。

### 🧩 实现要点（内部）

- `useCommands.js`：合并为单条 `file.importFromUrl`（`titleFn` 动态标题按 `appMode` 切换 + `disabled` 插件视图）；
- `App.vue` 新增 `importFromUrlSmart()`：按 `appMode` 分发到 `downloadCardFromUrl` / `importWorldbookFromUrl` / `importPresetFromUrl`（同款先例：`handleStartTagging` / `startSmartDedupe`）；
- `importWorldbookFromUrl` / `importPresetFromUrl` 支持**可选 url 参数**，无参时 `appPrompt` 弹输入框；
- `SidebarPanel.vue`：移除两处 URL 导入 UI 块与对应 return 映射。

### 🧪 验证

- E2E（`%TEMP%\jsk-verify-smart-url.mjs` + `preset-url-mock.mjs`，8898 故意不发 CORS 头以覆盖回退链）：
  ① 三视图标题动态切换实证（角色卡/世界书/预设三态）；② 插件视图命令自动置灰（`disabled`）；
  ③ 预设视图点命令 → 输入弹窗 → 填 mock URL → 确定 → **落盘成功**（隔离目录）→ **全过**；
- 早期链路 E2E（`jsk-e2e-preset-url.mjs`）：前端 + 主进程回退双通道实证（mock 收 2 次请求）；
- `npm test` 801 全绿；`build:web` / `guard:scope` 通过。

---

## 🔸 v2.3.5 · 预设库「预设读不出来」修复：大文件预检误杀 + BOM 加固（2026-10-03）

> 用户反馈：「预设库中有预设不能被读取被跳过」——真实库复核确认复现（非误报）。

### ✨ 用户可感知的变化

- **大预设不再被跳过**：此前「体积超 512KB 且开头一段没有预设特征字段」的预设会被扫描**误判为「非预设」**而不显示——真实库实测受害者：`A.U.T.O.预设`、`万象枢机 2.5`、`双人成行` 系列等 **5 个**，现在**全部可正常读取**；
- 修复同样作用于**世界书**（同款预检逻辑）——`entries` 字段被前段大段内容挤出的书不再被误杀；
- **带 BOM 的 JSON 不再误报「解析失败」**（部分工具导出的 JSON 带 BOM 头，实测库 8 个命中）；
- 备注：预设库里大量非预设文件（世界书 / 表格 / 酒馆助手脚本 / 正则）仍会按正确理由跳过——它们本来就不是预设。

### 🧩 实现要点（内部）

- `preset:scan` / `wb:scan`：**彻底删除「头部 64KB 预检」**（「采样判拒」模式从根移除）——直接全量 parse（实测 116 文件 / 61.8MB 仅 **504ms**，首次后走 mtime 缓存；为省这 0.5s 保留任何采样判拒都不值得）；保留 50MB 上限（>50MB 仍显示在列表）与缓存；
- `wb:scan` / `wb:meta` / `preset:scan` 三处 parse 前清洗 UTF-8 BOM；
- 规范沉淀：「预检 / 采样」只能加速**放行**，不能单独作为**拒绝**依据。

### 🧪 验证

- 真实库：`H:\01` 全量复核**救回 5 个唯一真预设**（应用缓存已验证由「每次跳过」变 `valid:true`）；启动日志「跳过非预设」**13 条 → 4 条**（剩 4 条均为真损坏 JSON）；`E:\AI\酒馆工具\预设` 13/14 通过（唯一跳过的是正则脚本）；
- **根治版复跑**：跳过名单仍 = 4 条真损坏（无任何大文件漏网）；**同类模式全库排查**：深度剪枝（H:\01 全深 264 JSON、**0 深层受害者**）/ 各体积闸门（不丢弃、仅降级或显式报错）逐项核过；
- 缓存 76 个固化否定 + 11 个未判定**逐个人工甄别**——无真预设被误杀；
- `npm test` 801 全绿。

---

## 🔸 v2.3.5 · 打标支持暂停 / 继续：不想打了随时停下，之后接着跑（2026-09-28）

### ✨ 用户可感知的变化

- **打标进行中可随时「⏸ 暂停」**：当前卡片处理完成后即停下，不再发起新请求 —— 不想继续时不用再「等它跑完」；
- **进度不丢**：已打好的标签、已完成计数原样保留，打标窗口保持打开（不自动关闭）；
- **一键接着跑**：点「▶ 继续未完成（N 张）」从断点继续 —— 自动跳过已完成，不重复打标、不重复花 Token；
- 暂停按钮两处：打标窗口底部 + 打标过程窗口右上角（同一个动作）；
- 世界书打标同样可暂停；继续方式：重新开始打标（保持「⏭️ 跳过已打标卡」开启即自动跳过已完成的书）。

### 🧩 实现要点（内部）

- `useAITools` 新增 `tagPauseRequested` / `pauseTagging()`：检查点 = 主循环（请求单元）/ 分段循环（段）/ 拆单快速路径（`processOneCard` 入口）——收到暂停后**不再开启新请求**，下一个检查点安全收尾；
- 卡片扫尾：状态显示「⏸ 已暂停」、日志「已暂停」分隔 + 断点续跑提示；**不自动关窗**；账本（`tagResume`）保留 → 「继续未完成」复用现有续跑机制（零新账本）；
- 世界书扫尾：已打标标签已落盘（`wbTagMap`）；分段半截不落盘（重开时整本重跑）；
- 新任务/续跑开始时清除暂停标志；组件侧：`AITagModal`（底部 ⏸ 暂停 / ▶ 继续未完成）、`AiTagLogModal`（头部 ⏸ 暂停 + 「已暂停（可继续）」状态）。

### 🧪 验证

- `npm test` 801 全绿；`build:web` ✓；`guard:scope` 0。
- 副本库 + mock E2E（`%TEMP%\jsk-e2e-pause.mjs`）：4 张卡开始打标 → 第 2 个请求后点「⏸ 暂停」→ 日志确认「已暂停：不再发起新请求」+ mock 请求数 3.2s 稳定不再增长（循环真停）→「▶ 继续未完成」→ 日志「续跑 · 自动跳过已完成」只跑剩余 2 张（含 1 张 5369 字超长卡自动分 2 段）→「打标完成」；总请求数精确 = 暂停前 2 + 续跑 3，无任何重复请求。

---

## 🔸 v2.3.5 · 打标「User 手输顶替卡片数据」修复：改合并语义（AI-11，2026-09-27）

> 用户反馈（v2.3.0 实发版首轮）：「在打标窗口 User 里手动输入内容后，卡片内容像消失了、AI 收不到」——实机复核确认（非误报）。

### ✨ 用户可感知的变化

- **在「User」段手输内容后，卡片数据不再消失**：手输内容改为**附加**在卡片数据之前发送（卡名 / 描述 / 词条与输出要求照旧尾随）——此前「仅 LLM」组合下任何手输内容都会让卡片材料整块不发送，清空 User 才恢复；
- 输入框提示同步补明：「若填写，内容会附加在卡片数据之前（卡内容照常发送）」。

### 🧩 实现要点（内部）

- `llmPromptRoles.js` `buildLlmMessages()`：user 组装由「二选一」（`p.user.trim() ? p.user : defaultUser`）改为**合并**（`p.user + '\n\n' + defaultUser`；`defaultUser` 为空则只用 user 内容；两者皆空不产生 user 消息）；
- 打包 / 分段 / 世界书打标共用同一出口，一处修全；仅影响「仅 LLM」组合（分角色链路的生效条件）。

### 🧪 验证

- `test/llmPromptRoles.test.mjs`：原「预设 user 优先」断言改为合并断言 + 新增 2 条边界用例（`defaultUser` 为空 / 两者均非空）；
- 副本库 + mock E2E：User 非空时请求体同时含用户文本与卡数据；
- `npm test` 801 全绿。

---

## 🔸 v2.3.5 · 打标过程透明化：请求 / 回复详情可展开查看（2026-09-27）

> 用户反馈要求：「打标时希望看到 AI 如何思考的、用户的数据如何发送给 AI——在打标过程窗口里展露」。

### ✨ 用户可感知的变化

- **「打标过程」窗口里每个请求都变成一条可展开的记录**：点「🔍 查看」即可看到本次**实际发送**的完整内容
  （System / User / 预填充逐段展示，含字数）与 **AI 原始回复全文**；
- **有思考字段的模型会额外显示「🧠 模型思考」**（reasoning_content / Anthropic thinking 块尽力提取，无则隐藏）；
- 请求**失败**的条目直接标红并可展开看发送数据（排查中转站 / 超时问题不用再靠猜）；
- 详情支持「📄 复制全部」；展开详情时暂停自动滚动（不打扰阅读），收起后恢复跟随。
- **失败 / 空回复时同样看得到 AI 的原话（2026-09-28 增强）**：新增「🧾 API 原始响应」块，
  直接展示服务器返回的**完整原始 JSON**（截断 6000 字）——「回复为空」「结构不认识」时一眼可查到底返回了什么；
  「📥 AI 原始回复」也不再隐藏于错误之后（空时给出引导语）。用户反馈「只看到自己发送的、看不到 AI 的回文」已补上。

### 🧩 实现要点（内部）

- `useAITools.js`：`pushTagLog(text, level, detail)` 第三参携带详情对象（`{title, mode, messages, rawReply, reasoning, error}`）；
  `requestTaggingShared()` 每请求 push 一条「📤 请求中…」，ladder 循环内实时更新**实际发送的 messages**（降级重试反映到详情），
  成功后回填 `rawReply` + `reasoning` 并更新行文案，失败时回填 `error` 并标红；新增 `extractReplyReasoning()` 尽力提取思考字段。
- 详情**上限 100 条**（超出仅保留文本行，防内存膨胀；主日志上限 2000 条不变）。
- `AiTagLogModal.vue`：条目渲染「🔍 查看 / 收起 ▲」+ 详情块（消息逐段 `pre`、思考、原始回复、复制全部）；
  `copyText()` 抽取复用（clipboard + 老式兜底）；`openMap` 记录展开态；有展开时暂停自动滚底。
- 覆盖所有打标场景（单卡 / 打包 / 分段 / 世界书——共用唯一请求出口，一处生效）。
- 🔍 增强（2026-09-28）：详情新增 `rawData` —— 成功 = `result.data` 响应体 JSON（`briefRawData()` 截断 6000 字）；
  失败 = `callAIWithRetry` 把失败响应挂到 `err.rawResult` 随错误带回（HTTP 错误里含服务器正文）；
  「📥 AI 原始回复」渲染不再以 `error` 为条件（失败/空同样显示）；复制全文同步含原始响应。

### 🧪 验证

- `npm test` 801 全绿；`build:web` ✓；`guard:scope` 0。
- 副本库 + mock 端到端（`%TEMP%\jsk-e2e-transparency.mjs`）：请求后 `aiTagLog` 出现详情条目
  （messages：system 239 字 / user 912 字 / assistant 预填充 7 字；rawReply 30 字；mode=全量）；
  UI 点「🔍 查看」→ 4 个 `pre` 渲染 + 「📤 发送 ·」「📥 AI 原始回复」文本出现 → **全部通过**。
- 🧾 增强双场景 E2E（`%TEMP%\jsk-e2e-rawdata.mjs`，2026-09-28）：①正常回复 → 详情含「🧾 API 原始响应」（含标签内容）；
  ②服务器返回空 content（`MOCK_EMPTY=1`）→「📥 AI 原始回复（0 字）」+ 空原因引导语 + 「🧾 API 原始响应」完整 JSON 全部可见 → **两阶段全过**。

---

## 🔸 v2.3.5 · 主题适配修复：打标窗口在青灰 / 白昼下的显示问题（2026-09-27）

> 用户反馈：「打标窗口好像是主题有问题」——实机三主题截图复核证实（非误报）。

### ✨ 用户可感知的变化

- **青灰主题下打标窗口不再「一半深一半白」**：右侧面板、顶部进度条区、底部操作栏恢复为深色（与左导航统一）；
- **白昼主题下打标窗口标题栏文字可见**（此前标题为白字、标题栏被浅色主题反转为白 → 文字几乎不可见）；
- 顺带修复同一机制下的多处小残留：浅绿「仅 LLM 层启动」提示条、破限区浅粉块等在暗夜 / 青灰下的配色；
- **受益面**：所有使用「深色标题栏 + 浅色面板」模式的弹窗（自动分组、规则表、文本查看、关系图谱等 7 个窗口）。

### 🧩 实现要点（内部）

- 根因：全局主题靠 `css/style.css` 的 `[data-theme]` 类覆盖实现（UI 底色以 zinc 深色硬编码 + 浅色主题全面反转）；
  **slate 段缺 `.bg-white` 整套映射**（dark 段有、light 段天然无需）→ 青灰下所有 `bg-white` 面板保持纯白；
  **light 段 `.bg-gray-900` 只反转背景未适配文字** → 标题栏白字白底；另有若干 `-50` 系 / 边框 / 深底文字两边未覆盖。
- 修复：`css/style.css` 三处补丁——slate 段补齐整套（对照 dark 段：`bg-white` / 浅色语义块 / emerald / rose / 边框 / 深底文字）、
  dark 段补遗漏（indigo-50/70、rose-50、emerald 系列等）、light 段补 `.bg-gray-900 { color }`。
- `App.vue`：`__jskDiag.aiTag.push` 增加 detail 透传（e2e 截图 / 探针用，配合透明化详情）。

### 🧪 验证

- 实机三主题截图（打标窗口 / 打标过程窗口）：slate 全窗深色统一、light 标题文字清晰、dark 无回归。
- ⚠️ dev 截图流程两条纪律：改过组件后须 `Page.reload` 取全新实例（HMR 残留会「状态对但 DOM 不渲染」）；
  reload 后先等 ~2.5s 再轮询（避免读到旧页面 ctx 的竞态）。

---

## 🚀 v2.3.0 · 世界书库：标签编辑 + AI 打标统一入口 + 候选池开关 + 物理分组/自动分组（S1~S4，2026-09-25）

> 方案与实施记录：[`docs/规格与计划/世界书大库/世界书-标签与AI打标及自动分组-方案.md`](docs/规格与计划/世界书大库/世界书-标签与AI打标及自动分组-方案.md)（Q1~Q7 已拍板 · 已落地）。

### 🧩 实现要点（内部）

- **S1 世界书标签**：`useWorldbooks.js` 新增 `addWbTagOn` / `removeWbTagOn` 原语；**修复响应式缺口**（`wb.tags` 在 shallowRef 对象上不触发更新、且 `getWbTags` 内存优先会短接依赖收集 → `setWbTags` 出口统一补 `triggerRef(worldbooks)`，一处修全——覆盖手动编辑/批量/打标全部写入路径）；新组件 `WbTagEditModal.vue`（现标签 ✕ / 输入框回车添加 / 全库标签建议点选）；`SidebarPanel.vue` 世界书列表渲染标签 chips（点击=按标签筛选）+ 🏷️ 按钮；`WbContextMenu.vue` 增「🏷️ 编辑标签」「🤖 AI 打标」。
- **世界书库统计 → 折叠浮层**（同日用户要求）：原常驻 3x2 网格统计删除（列表恢复全高），改为行2 「📊」按钮展开的 sb-popover 浮层（与 ▾ 高级工具区**同位置互斥**；点外部即关，复用 onDocPointerDown；`toggleWbStats`/`toggleWbAdvanced` 互斥函数）；6 格（本/词条/Token/常驻/触发/均条）内容原样。
- **S2 候选池增强**：`useCandidatePool`（默认开）+ `enableAIExtraction` + `aiCandidateTags` **三状态上移 App.vue 并持久化**（`ui.candidatePoolEnabled` / `ui.enableAIExtraction` / `ui.aiCandidateTags`；老配置零迁移）；`composeTagPromptHead()`（llmPromptRoles.js 新纯函数——池关：不输出池段落与规则、附加要求仍保留）；`resolveFunnelPlan(..., { poolDisabled })`（池关 → **②向量跳过**并给出原因：向量层的标签源就是池）；**Q1 真值表**可用性判定（`candidatePoolSwitchable` = `(①≡②)&&③`，禁用态保留可见+原因 tooltip）；**产出回池**（`offerPoolRefill`：收尾「加入 / 放弃」整批二选一，池关不询问，批量入池只写一次盘）。
- **S3 世界书打标（与角色卡同一条系统）**：共享设施提升到 setup 层——`buildTagPromptHead()` / `requestTaggingShared(llmOnly,…)` / `callAIWithRetry` / `parseTagReplyShared()`（卡版两处内联解析同步收敛到此）；`startWbTagging()`：范围=当前书 / 当前筛选结果；材料=书名+词条 key/content（**不截断**，超长按段落分段，**单本 40 段上限+均匀采样**防 6MB 级书千段请求）；落盘 `wbTagMap`（**不写文件**）；逐本按需加载 + 用后释放（内存纪律）；`openAITagModal` 按 `appMode` 分发；`AITagModal.vue` 双资产（世界书徽标 / 范围单选 / 打包与断点续跑仅卡片可见）；`HeaderBar.vue` 工具栏「🤖 AI 打标」按视图分流（与关系图谱/智能查重同款）。
- **S4 物理分组（Q6 甲：物理文件夹为唯一标准）**：`wbFolderGroupOf()`（相对路径→物理一级目录推导）；`getWbCategory` 改为**物理优先、虚拟（wbCategoryMap）兼容**；`moveWbToFolder()`（建夹→`wb:rename`→同名冲突自动后缀→**分组+标签双键迁移**→`triggerRef`）；`changeWbCategory`（右键「移动分组」）改物理；`renameWbGroup`（`fs:renameGroupFolder` 整体改名 + 内存 path 前缀替换 + 键迁移）/`deleteWbGroup`（移回库根 + 删空夹）；`migrateVirtualGroupsToFolders()` 迁移助手（存量虚拟分组一次性物理化后清映射；支持 `skipConfirm` 供 e2e，与 `useAutoGroup` quiet 同口径）；新增 `utils/wbAutoGroup.js`（判定纯函数：关键词/正则 + LLM 判定层消息与解析）+ `useWbAutoGroup.js`（材料=书名+词条名（零正文读取）；执行/回滚按**书名**定位不记绝对路径）+ `WbAutoGroupModal.vue`（双选项卡对齐 AutoGroupModal：📋 收纳规则+迁移助手 / 🔍 预览与执行+AI 判定）；命令 `tag.autoGroup` 改按视图分发（`openAutoGroupEntry`）。
- **持久化**：新增 `ui.wbAutoGroupProfiles` / `ui.wbAutoGroupLastRun`（恢复段兼容老配置）；`migrateWbPathKeys` 统一「分组+标签」双键迁移（顺带修 A2 遗留缺口：此前改名世界书只迁分组键、标签键会丢）。

### 🧪 验证

- `npm test` **799 全绿**（+38：`wbAutoGroup` 判定 22 条 + `tagFunnel` 池关 4 条 + `llmPromptRoles` 头部组装/分段 12 条）；`guard:scope` 0 未定义；`ctx_exposure` / `command_registry` / `auto_group_safety` 三 pychecks 全过；`npm run build:web` ✅；真实启动冒烟无 `[Vue 错误]`（**首冒烟即抓获**：模板引用的 6 个新函数未进 ctx；随后补齐 `addWbTagOn/removeWbTagOn/getWbCategory/wbCategoryMap/releaseWorldbookBody/aiTagTargetMode` 等 ctx 导出）。
- **真实库只读探针** `scripts/probes/_probe-s4-wb-read.mjs`（H:\01\全局世界书，39 个 json → 载入 35 本）**14/14**：物理子文件夹「XP三册」被正确推导为分组名；贴标签 → 列表 chips 即时渲染；右键菜单/编辑面板（增删）/打标弹窗（世界书模式+范围+池开关）/自动分组弹窗（双选项卡+迁移助手）全通过；9.9MB 大书（女神攻略调教手册）懒加载 1905 词条 + 用后释放（`dataLoaded=false`）。
- **副本写链路探针** `scripts/probes/_probe-s4-wb-write.mjs`（隔离副本库）**23/23**：物理移动后**标签键迁移**（旧键无 / 新键有——铁律 6）；分组重命名全链路（含 prompt 弹窗）；自动分组扫描→执行→回滚（全部解决后日志清空）；迁移助手（文件进同名文件夹 + 映射表清空）；**打标全程 MD5 0 字节改动**（「不写世界书文件」的硬校验）；零渲染错误。

---

## 🚀 v2.3.0 · AI 打标第二批：提示词链路化 + 批量提量（打包/续跑）+ 超长卡分段（2026-09-25）

> 方案与实施记录：[`docs/规格与计划/AI打标/AI打标-提示词改造与批量提量方案.md`](docs/规格与计划/AI打标/AI打标-提示词改造与批量提量方案.md)（已落地 · §十）。

### 🧩 实现要点（内部）

- `js/utils/llmPromptRoles.js`：单套消息组装 `{system,user,prefill}`（破限拼 system 末尾、预填为末尾 assistant）；`migrateLegacyPresets()`；`SYSTEM_PROMPT_VARIANTS`（standard/deep/brief）+ `resolveSystemVariantId()`；新增 `packedOutputRule()` / `parsePackedTags()`（多卡 `<tags>{"1":[…]}</tags>`，对象键防错位；取最后一个有效包裹防思维链示例污染）；移除 CoT 全家（COT_MODE_* / resolveCotPrompt / willUseCot / DEFAULT_COT_PROMPT / normalizePromptPreset(s) / hasRoleFields）。
- `js/composables/useAITools.js`：`requestTagging()` 统一请求出口（两级降级：全量 → 去预填充）；打包（短卡 token 估算 ≤1200；多卡输出逐卡校验；缺失/整包失败自动拆单发；1.5s 按请求计）；分段（阈值 4000 字 / 单段 ≤3500 字按段落切；合并去重按出现次数排序）；卡片材料**不再硬截断**（原 1500/500/300 取消）；候选池上限 300；断点续跑账本（成功才记、空结果记完成、卡缺失提示跳过、deep-watch 实时防抖落盘）。
- `js/components/AITagModal.vue`：预设库/五小页签/独立破限区 → 链路化 UI（System 含破限+预设套用 / User+打包滑块 / 预填充折叠）；导航 7 → 6 项；执行管线页增打包滑块 + 续跑入口。
- `js/components/App.vue` + `js/composables/useConfigPersistence.js`：新增持久化 `ui.llmRolePrompts` / `ui.tagPackSize` / `ui.tagResume` / `ui.tagSkipTagged`；旧 `ui.systemPromptPresets` 保留在配置文件（可回滚）；`__jskDiag.aiTag.rolePrompts()/setRolePrompts()` 探针口更新（含 `skipTagged`）。
- `js/utils/tagIncrement.js`（新，增量模式）：`hasAnyTag()`（`customTags` / `data.data.tags` / `data.tags` 任一非空）、`splitByTagged()`；`useAITools.js` 在目标构建后过滤已打标卡（被跳过卡在续跑账本记完成防死循环；全跳过 → 清账本 + 提示）；`AITagModal.vue` 执行管线页加复选开关。新单测 `test/tagIncrement.test.mjs`（10 条）。
- **修复（AI-10 · 同日打标首测发现并根治）**：`parseStructuredTags(rawReply, { prefill })` 支持「**拼回预填充再解析**」（`requestTagging` 返回 `usedPrefill`，随降级阶梯传递）——发送侧 assistant 预填充（`<tags>[`）与回复（续写）在解析侧对齐，①②正常命中、不再全落③；**打包请求禁用预填充**（对象 `{…}` 与数组 `[` 本就冲突，从根上不再打架）；新增 `sanitizeTagList()` 全频谱兜底清洗（层①-b/③ + 两处非 llm-only 兜底共用；详见 `docs/bugs/BUG-AI打标与标签.md` AI-10）。

### 🧪 验证

- `npm test` **761 全绿**（删 12 条 CoT 用例；增 11 条迁移/变体/打包解析 + 10 条增量模式 + 5 条预填充拼接 + 14 条兜底清理）；`guard:scope` 0 未定义；`build:web` ✅；真实启动冒烟无 `[Vue 错误]`。
- 新增 CDP 探针 `scripts/probes/_probe-aitag-chain-v2.mjs`（**22/22**，含增量开关 ⑦c 可勾选 / ⑦d 诊断读数 `skipTagged`）与 `_probe-app-boot-debug.mjs`（启动诊断）；`_probe-aitag-nav.mjs` 同步为 6 分区；删除 `_probe-aitag-cot.mjs`。
- **真实小库热测（2026-09-25）**：`_probe-aitag-hot.mjs` 适配 6 分区 + `__probeGetCtx` 后 **29/29**（分区互斥 / 破限联动 / 开合循环 / 窄窗响应式 / 规则表 / 零渲染错误）；`_probe-aitag-chain-v2.mjs` **22/22**（真实库直接开弹窗，不再注入探针卡）。
- **增量模式端到端（副本库 + mock API，写操作隔离）**：新探针 `scripts/probes/_probe-aitag-increment.mjs` **19/19** —— 混合（2 已打标 + 1 未打标）仅发 1 个请求且请求体只含未打标卡、未打标卡落标签、已打标卡零触碰（内存 + PNG mtime 双证）；全跳过 → 0 请求 / 0 日志 / 进度保持。
- **根治验证（AI-10）**：副本库 + 续写形态 mock（`热测标签A、热测标签B、</tags>`，模拟预填充续写）**10/10** —— 单卡链标签干净落盘且日志**不含「走第③层兜底拆分」**（根治生效）；打包请求 `roles=[system,user]`（**无 assistant 段**，预填充已禁）。
- 记录：prod 构建下 `app._instance` 为 null、`__jskDiag` 不存在（探针必须在 dev 模式跑）—— 见 `_probe-aitag-chain-v2.mjs` 头注释。

---

## 🚀 v2.3.0 · 查重引擎 v4 全量落地（P0~P2，2026-09-25）

> 承接同日「旧实现整体下线」，v4 按「三轨判定 → 星型聚类 → 视图 → 清理」从零重建。
> 规格（已通过评审·全票 Approved）：[`docs/规格与计划/查重引擎/查重引擎重构方案-v4-实现规格（通用算法版）.md`](docs/规格与计划/查重引擎/查重引擎重构方案-v4-实现规格（通用算法版）.md)（实施记录 §15.1 / §15.2）
> 资料汇编：[`docs/规格与计划/查重引擎/查重-全量资料汇编.md`](docs/规格与计划/查重引擎/查重-全量资料汇编.md)

### ✨ 用户可感知的变化

- **四个查重入口恢复可用**（角色卡 / 世界书 / 预设 / 内容级）；差异窗口**三分支**（世界书词条级 / 预设触发词与标签 / 卡片行级着色）自动识别，无需手选。
- **真实库零假阳性**：世界书 39 本检出 2 组（L1 证据 100%）、卡库 77 张检出 1 组（L0）；67 / 46 对候选中 61 / 45 对被证据门槛正确拒绝。
- **清理更稳**：白名单内入回收站 + 内存同步；白名单外**显式失败**（DF-27：不再把「未处理」当「已删」）。
- 差异窗口**正文未载入时明确提示**，不再静默当空。

### 🧩 实现要点（内部）

- P1：8 个纯函数模块（`simhash64.mjs` + `dedupeCommon / Names / Contract / Buckets / Gates / Cluster / View`）+ `useDedupe.js` 编排重写（三轨 → 判定 → 星型聚类 → 视图 → 清理）+ 静态守卫 `guard:dedupe`（API 红线 + 零案例字面量，注释同样扫描）。
- P2：`dedupeDiff`（三分支 + 异步正文读回）/ `dedupeDf`（模板剥离全量：行级片段 ≥60 字 / 跨卡 ≥5 判模板 / 克隆保护；`runCardPipeline` 两遍 Pass A→B）/ `dedupePreset`（三维五枚举；`prompt_order` 取覆盖最多组——DF-24）。
- 校准抓获并修复 4 个实现缺陷（均已入回归）：MinHash 采样错位（排序等距 → 确定性哈希）、版本形状边界（`2.2版` lookbehind）、视图簇心置首、DF-27 幽灵移除。
- **性能复核修复「正文锚定」**：Pass B 包装对象进 `raw` 会阻止 `slimCard` 交还正文 ⇒ 全库正文被结果集锚住（rss 1,724MB → **325MB**，↓81%）。

### 🧪 验证

- `npm test` **733 全绿**（P1 +67 / P2 +23 用例）；`guard:scope` 0 未定义；`guard:dedupe` 13 文件零违规；`npm run build:web` ✅；真实启动冒烟（四入口 + 差异窗口 + 隔离库清理双用例）全通过。
- 性能基线（真实库）：11k 卡全流程 **~82s**（目标 ≤180s）/ 世界书千本 **1.8s**（合成规模压测，目标 ≤30s）/ rss **325MB**、heapUsed 121MB。
- 11k 管线：候选 291,137 / 证据边 9,060 / 重复组 1,907（L0=1759 / L1=124 / L2=24）/ 同名家族 244。

---

## 🗑️ v2.3.0 · 查重旧实现**整体下线**（推倒重来，2026-09-25）

> 用户决定重建：**旧查重代码全部删除**，只保留「**查重 UI**」与「**三合一切换**」。
> 备份（全文 + 单测 + 探针 + 未提交 diff）：`%USERPROFILE%\jsk-dedupe-backup-20260925\`

### 🗑️ 已删除（决策逻辑全清）

- `js/composables/useDedupe.js`（约 3000 行）→ 重写为**最小壳**：只留弹窗/进度/差异窗口的空状态 ref、
  四个入口占位（点击提示「已下线」）与 `startSmartDedupe()` **三合一分发**（角色卡 / 世界书 / 预设）。
- 查重专用工具：`js/utils/similarityType.js`、`js/utils/presetStructure.js`、`js/utils/dedupeBusy.js`。
- App.vue 查重接线：依赖注入袋（30 项 → 4 项）、`isDedupeBusy` 与「查重期延后瘦身 + 补跑 watch」。
- 查重单测 10 份（AR-50 模板/否决、卡字段口径、相似类型、进度状态机、L1 快照、simhash、预设结构等）。
- 查重专用探针 49 份 + `scripts/tools/make-preset-lib.mjs`；守卫白名单同步移除 useDedupe.js。

### ✅ 保留（点名保留 + 共用基础设施）

- **UI**：`DedupeModal` / `WbDedupeModal` / `PresetDedupeModal` / `ContentDedupeModal` /
  `DedupeScanProgress` / `DiffModal` + 模板绑定与入口按钮/命令（`edit.dedupeSmart` / `edit.dedupeContent`）。
- **三合一入口**：`startSmartDedupe()` 按当前库类型分发（新实现直接替换占位函数体）。
- **共用基础设施**（属扫描/加载链路，非查重决策）：L1 索引（`keyHashes` / `exactContentHash` / `simhash`）、
  `consumeWorldbookBodies` / `releaseWorldbookBody`、`cardSlim`、`library:scan-progress` 重扫进度通道、
  `textDiff` / `entryAlign`（供保留的 DiffModal 渲染）。

### 🧪 下线后验证

- `npm test` **643/643 通过**（原 788，差额 = 删除的查重单测）｜ `guard:batch-read` / `guard:scope` 通过。
- `npm run build:web` 通过；真实卡库（76 张）启动冒烟：入口调用无异常、四个弹窗可渲染、无控制台错误。

---

## 🩹 v2.3.0 · 内容查重「误报四形态」根治 + 提醒按百分比分档（2026-09-25）

> 缺陷登记：[AR-50](docs/bugs/BUG-架构与渲染.md)（误报四形态 + 口径漂移）、[AR-51](docs/bugs/BUG-架构与渲染.md)（提醒与百分比自相矛盾）
> 改动文件：`js/composables/useDedupe.js`、`js/utils/similarityType.js`、`js/components/ContentDedupeModal.vue`、
> `js/components/PresetDedupeModal.vue`、`js/components/App.vue`、`js/utils/dedupeBusy.js`（新增）、
> `main.js` / `preload.js`（重扫进度通道，AR-49）
> 新增单测：`test/similarityType.test.mjs`（+7 分档用例）、`test/scopeUndefined.test.mjs`（**新增静态门禁**）、`test/ar50TemplateAndVeto.test.mjs`、`test/dedupeBusy.test.mjs`

### ✨ 用户可感知的变化

- **查重卡片上的「💡 建议」改为按上面的百分比来写**（**每 10 个百分点一档**，0~10% / 10~20% / … / 90~100%，
  **100% 单独一档**）：低档明确「不建议清理」，100% 才说「可以安全清理」。
  以前这行建议来自**另一套判定**，数据不足时会退回「内容基本无关」，而百分比照常显示 100%
  ⇒ 出现「都 100% 了还说无关」。现在**数字与建议同一口径**，不可能再打架。
- **内容查重不再把无关卡聚成一大组**（四种形态各配一条判据）：
  ① 共享同一段通用开场白的两张无关卡；② 一侧根本没有内嵌世界书的卡；
  ③ 搬运站写死的「分享页 + 版权声明」全库模板；④ 不同角色各自动了同一本设定书。
  实测最大的误聚组 **113 张 → 2 张**、全库最大组 **109 张 → 8 张**，顶级 12 组人工复核全为真版本家族。
- **同一次查重不再「换一把尺子」**：以前大库为省内存把卡内世界书正文换出去的时机不确定，
  同一批卡两次查重可能给出不同结果；现在查重开始**先把正文按需读回**、结束**原样交还**。

### 🧩 实现要点（内部）

- **判据（`useDedupe.js` 角色卡分支，按顺序即保护机制）**：
  ① 双口径 OR 入场（全字段 **或** 5 字段 ≥ 0.85）；
  ② **触发词矛盾否决**（两侧各 ≥2 键 且 keys-Jaccard < **0.05**）；
  ④ **不同角色·共用世界书否决**（keys ≥ **0.5** 且 5 字段 < **0.15** 且**卡名相似度 < 0.3**）；
  ③ **全字段分歧否决**（仅一侧 0 词条时，全字段 ÷ 5 字段 < **0.4**）。
  已否决的样本要 `return`，不能落到最后的 `if (bothKeys) return true`（**判据顺序 = 保护机制**）。
- **模板剥离**：两遍扫描，先按字段值统计**文档频率**（`TEMPLATE_MIN_CARDS=5` / `TEMPLATE_MIN_LEN=60`），
  命中的整段在算指纹**前**剔除；剥完无可比对文本的卡**退出比对并如实上报**。
  实测命中 **104 段模板 / 2382 张卡**（其中 **104 张**卡内容是纯模板）。
- **口径一致性（两步）**：`js/utils/dedupeBusy.js`（**模块级普通变量，刻意不用 ref** ——
  `slimLibraryIfNeeded` 在 App.vue setup 前段、`useDedupe()` 解构在后段，跨段引 ref 会踩 TDZ）
  四条查重入口置忙、唯一收尾点 `finishDedupeScan` 清忙、`watch(dedupeScanning)` 补跑；
  **仅此不够** —— 重扫是**增量刷新**（按 path+mtime 复用内存旧对象），已瘦身的卡不会因重扫恢复正文
  ⇒ 必须 `ensureCardsFull` 按需读回（实测 **2.2ms/张**，9557 张 ≈ **21 秒**），用完只重新瘦身**我们读回的那批**。
- **AR-51 分档提醒**：`similarityType.js` 新增 `CONTENT_PCT_ADVICE` + `adviceForContentPct()`；
  `v._pctAdvice = adviceForContentPct(v._simPct)`（世界书/角色卡）、
  预设侧用 `adviceForContentPct(正文重合 ?? 结构重合)`；类型文案降为**徽标 tooltip**（`_simAdvice`）；
  角色卡的 `contentSim` 在无 `_mhSig` 时**退化用展示口径的同一份指纹**（`fullSigOf`）。
  ⚠️ 无数据判定必须**先于**取数（`Number('') === 0` 会把「无数据」伪装成「0%」⇒ 套用最低档「基本无关」）。

### 🧪 验证

- `npm test` = **788 用例 / 0 失败**（原 774 + 分档 7 + 静态门禁 7）；`npm run build:web` ✅
- 🛑 **热测当场抓到一个「单测/构建都看不见」的错**：取签名助手写在了**第一个回调内部**、被**兄弟回调**引用
  ⇒ `ReferenceError: fullSigOf is not defined` ⇒ 查重结果 **0 组**。修好同时**新增静态门禁**：
  `scripts/check-undefined-scope.mjs`（acorn 作用域感知的未定义标识符检查）+ `npm run guard:scope`（并入 `npm run check`），
  单测含**正向对照**（先证明它抓得住事故原形，再断言真实代码 0 命中）。
- `test/ar50TemplateAndVeto.test.mjs` 10/10（含「阈值与生产源码一致」的源码级守卫）；
  `test/dedupeBusy.test.mjs`（忙标志行为 + 四条入口/收尾/watch 位置的源码守卫）；
  `test/similarityType.test.mjs` **32/32**（含「**100% 不得含『无关』**」与「💡 必须读 `_pctAdvice`」的接线守卫）
- 热测试（真实 11k 库 / `--user-data-dir` 隔离 profile）：**1783 组 / 2219 项逐项校验** —— 分档与百分比**一致（违规 0）**、
  `100%` 的 **1849 项**均含「完全一致」且不含「无关」、`≥90%` 的 **2011 项**不含「无关」、11 个档位**每档都有真样本**（无空档）

---

## 🩹 v2.3.0 · 记忆库逐条编辑 + 查重综合分排序 + 世界书规格状态同步（2026-09-24）

> 本轮补完三处「**有 API 无 UI / 算了不用 / 文档没同步**」的收尾缺口（用户点名要求）。
> 新增单测：`test/similarityType.test.mjs` **+6 条**（排序）；新增探针：`scripts/probes/_probe-mem-dedupe-ui.mjs`（**16 条断言**）

### ✨ 用户可感知的变化

- **长期记忆可以逐条编辑了**：以前记忆列表只能**看和删**，写错一个字只能删掉重记；
  现在每条右侧有 **✏ 编辑**，可就地改内容（备忘类还能改「键」）。
  - 编辑时**其他条目的按钮会置灰**（防同时改两条导致状态错乱）
  - **取消**即丢弃草稿，不会把半成品写进去；**Ctrl+Enter** 快速保存、**Esc** 取消
  - 内容清空时保存按钮自动禁用（记忆不能为空）
- **查重结果按「综合分」排序了**：以前同一组里的版本**只按内容长度排**，
  最相似的未必排最前；现在按**综合分从高到低**（最像的排最前），并在卡片上显示 `📊 综合分`。
  > 综合分 = 长度惩罚 ×（0.75×内容重合 + 0.25×触发词重合）。⚠️ **权重未标定**
  > （真实库仅 8 对真重复样本，调权重会过拟合）⇒ **只用于排序展示，不参与「是否同组」的判定**。
- **修复：记忆列表「只看本卡 / 全部」切换后列表不刷新** —— 已修复。
  以前点这两个按钮**只有按钮高亮会变，列表内容纹丝不动**，用户会以为「全部里也没有别的卡」；
  现在切换会真的重新拉取列表。

### 🧩 实现要点（内部）

- **记忆编辑**（`js/components/ChatTestSidebar.vue`）：`updateMemory` 早已就绪（`main/memoryStore.js`
  支持 content/key/cardName/cardPath/type），**缺的只是 UI**。设计：一次只编辑一条（`editingMemId`）
  - 草稿在本地（`memDraft`，取消即丢弃）+ **只提交真正变化的字段**（少写一次盘）
  - **只有 fact 可改 key**（message/summary 的 key 是程序生成的分类键，改了会破坏去重合并语义）
- **查重排序**：把排序抽成纯函数 **`sortByCompositeScore()`**（`js/utils/similarityType.js`）——
  三级回退（`_score` → `_simPct` → `textLen`）、`_score === null` 排最后、**返回新数组不改入参**（可单测）。
  ⚠️ **排序不能动 `master`**：类型判定是逐项 vs `list[0]`（内容最长者），排走它基准版就变了
  ⇒ 做法是**先摘出 master、只排其余项、再拼回开头**。
  🔑 修复的真缺口：`_score` 原本**算了却从未被消费**（不排序、UI 不显示）= 死代码。
- **修复的静默失效**：`memViewMode` 无 `watch` ⇒ 开关只改标志不重拉列表（与 AI-05「开关时灵时不灵」同型）。
- **世界书规格文档状态同步**（纯文档）：`RFC-20260921-WB-TAGS-02` 实际**已落地**（`wbGroupsTags.js` +
  `useWorldbooks` 16 处 API + DF-26），但规格文档还写「待拍板后实施」⇒ 补 §九 落地记录
  （三个决策的最终选择 + 与原方案的偏差 + **仍未做的两项**：批量贴标签 UI / 词条正文入索引）。
- **世界书查重方案「第 2 步」状态同步**：`keys` 已接入打分 + 综合分排序已落地，但**刻意不做权重标定**。

### 🧪 验证

- `npm test` = **757 用例 / 0 失败**（原 751 + 新增 6）
- `npm run build:web` ✅ ｜ 生产版真实启动冒烟 ✅（无 Vue 错误）
- 新探针 `_probe-mem-dedupe-ui.mjs` **16/16**；负向对照（删掉 `watch(memViewMode)`）→ **9/16**（真抓得住）

---

## 🩹 v2.3.0 · AI 打标「提示词分角色 + 结构化输出」（2026-09-24）

> 依据：[`docs/规格与计划/AI打标/AI打标-提示词分角色与结构化输出方案.md`](docs/规格与计划/AI打标/AI打标-提示词分角色与结构化输出方案.md)（R1 + R2，状态已改「✅ 已落地」）
> 缺陷登记：[AI-09](docs/bugs/BUG-AI打标与标签.md)（贪婪正则 → 思考型模型标签被思维链污染）
> 新增模块：`js/utils/llmPromptRoles.js`（纯函数）｜ 新增单测：`test/llmPromptRoles.test.mjs`（**70 条**）
> 改动文件：`js/composables/useAITools.js`、`js/components/AITagModal.vue`、`js/components/App.vue`

### ✨ 用户可感知的变化

- **提示词预设可分段填写**：以前一个预设只有**一个输入框**（所有指令混在一起）；
  现在展开后是 **🧠 System / 💬 Assistant / 👤 User / ⚡ 预填充 / 🔗 思维链** 五个小页签：
  - **System** —— 角色与任务规则（主提示词；破限词仍自动追加在最末尾）
  - **Assistant** —— 示例推理 / 期望输出格式示范（few-shot，引导模型模仿）
  - **User** —— 本次任务指令（**留空**则用程序自动生成的「卡片内容 + 输出要求」）
  - **预填充** —— 强制模型从指定开头续写（默认 `<tags>[`），**大幅提高格式遵守率**
  - **🔗 思维链** —— 让模型先在心里推理再产出标签；**内置默认版开箱即用**，可切「✏️ 自定义」或「⚪ 关闭」
- **打标结果不再被「思维链」搅乱**：思考型模型（GLM / DeepSeek 等）会先输出一大段推理，
  里面的方括号（编号 `[1]`、示例 `["格式"]`）以前会被误当成标签；
  现在要求模型把结果包在 `<tags>[...]</tags>` 里，**从最后一个有效包裹精确截取**，乱码标签基本消失
- **🔌 新增「测试连通性」按钮**（API 引擎设置区）：一条最小请求立刻验证
  Endpoint / Key / Model 是否真的通，并回显耗时与当前模型名 —— 不用等跑了几十张卡才发现连不上
- **模型拒收时不再整卡失败**：预填充 / 思维链被中转站拒绝时**自动逐级降级重试**（日志会写明降到了哪档），
  跑完还会提示「本次实际使用哪档模式」
- **窗口里能看出「这次是不是启用了新结构」**：执行管线区会显示 🟢 徽标 + 🔗 思维链档位，并给出「去分段编辑 →」直达按钮

### 🧩 实现要点（内部）

- **启用条件（用户指定）**：`isLlmOnlyPlan(plan)` = **①规则关 且 ②向量关 且 ③LLM 开** ——
  **只有 LLM 层单独启动**时才启用「分角色结构 + `<tags>` 结构化截取」；
  其他组合（如规则+LLM 同开）**保持原有链路不变**，零回归风险
- **消息顺序**：`system`(主+破限) → `user` → `assistant`(示例) → `assistant`(🧠 思维链) → `assistant`(⚡ 预填充)
  - ⚠️ **所有 `assistant` 必须排在 `user` 之后** —— **Anthropic 协议硬要求**（第一条非 system 消息必须是 `user`，
    放前面会报错；`main.js` 挑出 `system` 后原样透传 messages）
  - ⚠️ **预填充必须在最后**（紧邻模型输出位置，约束力最强）
- **解析三层降级 + 剥思考块**（`parseStructuredTags`，任一层成功即可）：

  | 层 | 手段 | 要点 |
  | --- | --- | --- |
  | 🧹 | 先剥思考块（`<thinking>` / `thinking` / `<reasoning>` / `【思考】` …） | 🛡️ **剥完失败则回退原文**（防误剥真结果） |
  | ① | `<tags>…</tags>` / `<标签>…</标签>` 精确边界 | ⚠️ **取最后一个有效包裹** —— 思考型模型常在思维链里先给「示例 `<tags>["示例"]</tags>`」，取第一个会**把示例当结果** |
  | ② | JSON 数组正则（**从后往前**找第一个能解析成数组的方括号组 → 贪婪兜底处理嵌套） | 思维链里的 `[1]` / `["示例"]` 自动跳过；嵌套数组 `flat(Infinity)` 展平 |
  | ③ | 按 `[,，、\n]` 暴力拆分 | 最后兜底，命中时打 `⚠️` 日志告知「模型未遵守输出格式」 |

- **🧠 思维链三档**（`preset.cotMode`）：`'default'`（**默认**，内置 `DEFAULT_COT_PROMPT`，只读展示）/ `'custom'`（用 `preset.cot`；**留空回退默认版**，不静默失效）/ `'off'`（不注入）。
  内置默认版融合「思维链引导 + 破限」，并**明确要求「推理过程不要输出」**（从源头减少污染）
- **🛡️ 降级阶梯**（原「只降预填充一次」升级为三级）：① 全量 → ② 去预填充 → ③ 去预填充+去思维链；
  ⚠️ 只保留**实际会用到**的档位；降级时日志写明原因与降级目标，跑完提示「本次实际使用哪档」
- **🔌 `testApiConnection`**：最小请求（`content:'hi'` + `max_tokens:8` + `temperature:0`）验证三要素，
  走 `sendChatMessage` 通道（绕 CORS）；不写配置、不改状态；支持 `{silent:true}` 供将来批量前静默预检复用
- **向后兼容**：旧预设只有 `content` ⇒ `normalizePromptPreset` 自动迁移到 `system`（`content` 保留不删）；
  `useConfigPersistence.js` 对 `systemPromptPresets` 整体序列化 ⇒ **新字段自动落盘，无需改动**；
  `main.js` 的 `chat:send` 原样透传 `messages` ⇒ **`assistant` 消息天然支持，无需改动**
- **UI 编辑双写**：`setPresetField` 写新字段时同步镜像旧 `content`（`system` 段），旧逻辑仍能读到

### 🧪 验证

- `npm test` = **751 用例 / 0 失败**（原 681 + 新增 70）
- `npm run build:web` ✅ ｜ 真实启动冒烟 ✅（无 Vue 运行时错误）

---

## 🩹 v2.3.0 · 角色卡与预设查重加固（2026-09-24）

> 依据：[`docs/规格与计划/查重引擎/角色卡与预设查重-方案评估.md`](docs/规格与计划/查重引擎/角色卡与预设查重-方案评估.md) §三 P0
> 缺陷登记：[DF-23](docs/bugs/BUG-数据与文件.md)（角色卡忽略 71.7% 文本）/ [DF-24](docs/bugs/BUG-数据与文件.md)（预设只按名聚类）
> 新增模块：`js/utils/presetStructure.js`（纯函数）｜ 新增单测：`test/presetStructure.test.mjs`（27 条）+ `test/cardDedupeFields.test.mjs`（15 条）

### ✨ 用户可感知的变化

- **预设查重现在能发现「改名同源」**：以前只比对**同名的**预设，
  两个结构几乎一模一样、只是改了名字的预设**永远不会被列出来**；
  现在按「提示词块结构」比对，改名的改版也能查出来（结果里会标「🔔 改名同源」）
- **角色卡查重不再漏掉「长在世界书里的设定」**：以前只比对卡的描述 / 人格 / 场景 / 开场白，
  **卡内世界书（80% 的卡都有）完全不参与** ⇒ 「两版设定几乎相同、只是正文写在世界书里」的卡查不出来；
  现在把卡内世界书、备用开场白、作者备注一并纳入
- **预设查重结果按类型给出处理建议**：区分「完全重复」（可安全清理）/「结构相同换皮」/「内容相同重排」/
  「参数变体」（属有意调参）/「同名但无关」（**勿清理**），高风险类型的清理按钮**降级为红色警示**
- **修复预设查重「内容完全相同」判定恒真**：以前任何两个预设都可能被判成「参数内容完全一致」，
  现在按真实块正文比对（根因是真实预设的提示词是**数组**，旧代码按对象处理导致每块都退化成 `[object Object]`）

### 🧩 实现要点（内部）

- **角色卡文本提取**（`useDedupe.js` `extractContentText`）：5 字段 → 纳入 `character_book` 词条
  （走 `extractBookEntries` 全形态提取器，`keys` + `content`，**与独立世界书分支同口径**）
  以及 `alternate_greetings` / `creator_notes` / `system_prompt` / `post_history_instructions`
- 🛑 **两处必要配套**（不加会引入新缺陷，实测踩到）：
  - **AR-48 阈值作废 → 误报**：文本量级 ×26 ⇒ simhash 距离整体压缩（无关对 **30 → 20~23**，
    落进 `NAME_ONLY_MAX_DIST=24`，而真实 4-gram Jaccard 仅 **1.6%**）
    ⇒ 「同名假阳性防护」**刻意保留 5 字段口径**（新增 `extractLegacyCardText`），保住 AR-48 的 T=24
  - **稀释 → 漏报**：`鬼.png` ↔ `鬼1.png`（真实同源改版）5 字段 100% → 全字段 **67.7%**（< 0.85 闸门）
    ⇒ 聚类闸门改**双口径 OR**（`全字段 ≥0.85 或 5 字段 ≥0.85`），同时覆盖「仅世界书不同」与「正文版本迭代」
- **预设结构指纹**（新模块 `js/utils/presetStructure.js`）：
  `identifier` 集合 Jaccard（结构）+ 按块长度加权的逐块 4-gram Jaccard（内容）
  加 `prompt_order` 的 Kendall tau（顺序）加**启用状态一致性**加采样参数一致性（**五维**）；
  聚类改**结构指纹 + 簇心校验**（`unionFindGated`，**不得**用连通分量 —— PK-29 的病根），
  同名的、结构不相似的**仍列出**但标「同名但无关」（避免功能回退）
- **`prompts` 两种真实形态都兼容**（数组 / 数字键对象）——
  修复「数组被当对象 → `String(块对象)` = `[object Object]`」导致的**内容文本全垃圾** +
  **指纹恒真** + **差异比对器提示词正文显示垃圾**（三处同源缺陷）
- **`pickOrderGroup` 取覆盖度最高的 order 组**，**不写死 `character_id`**（真实库 `100000` / `100001` 并存）
- **新增「🎛️ 启用状态不同」类型**：块开关不同 ⇒ 生效的提示词不同 ⇒ **行为不同**，不得判「完全重复」
- 🎚️ **预设查重阈值转「保守档」**（**宁可漏报，绝不误报**）——
  弹窗按钮是「保留此版，清理其余」，**误报 = 一键误删真数据**；漏报只是「没查出来」：

  | 常量 | 方案经验值 | **保守档（当前）** |
  | --- | --- | --- |
  | 结构线 / 聚类线 | 0.90 | **0.95** |
  | 内容高线 | 0.85 | **0.90** |
  | 内容低线 | 0.60 | **0.70** |

  聚类阈值**收敛为单一来源**（`PRESET_CLUSTER_THRESHOLD`）—— 旧实现两处各存一份会漂移。
  ⚠️ 仍**未标定**（真实库仅 5 个 OpenAI 预设 / 1 对同源，不足以标定 3 权重 + 4 阈值）；
  待积累到 20+ OpenAI 预设 / 10+ 对同源后再回头标定，届时**只需改常量**
- **🛑 差异比对器字段与查重字段对齐**（防「查重判重复、比对说一致」⇒ 一键误删）：
  新增 `creator_notes` / `system_prompt` / `post_history_instructions` 三行 +
  「🎁 备用开场白」行 + 「📚 内嵌世界书」**按词条逐条比对**（复用 `alignEntryLists`，与世界书侧同一套「新增/缺失/改动」语义）
- **阈值状态**：`PRESET_STRUCT_THRESHOLD` 等**均为方案经验值、未标定**
  （真实库仅 5 个 OpenAI 预设 / 1 对同源，不足以标定 3 权重 + 4 阈值 —— 必然过拟合，同 PK-29 的教训）；
  代码与文档均标注「启发式、未标定」
- **验证**：`npm test` **652 用例全绿**（52 文件）；`npm run guard:batch-read` 通过；
  `npm run build:web` 通过；真实启动冒烟无 `[Vue 错误]` / 无崩溃；
  真实卡实测（4 张）双口径 OR 闸门 vs 真值 **6/6 一致**

### 🎚️ 阈值标定（合成样本库，2026-09-24）

- 新增 `scripts/tools/make-preset-lib.mjs`（**合成预设库生成器**：造带真值的样本族，
  覆盖 exact / renamed / reskin×4 / trimmed / extended / reorder / flipped / sampler /
  unrelated / sameNameOnly / sharedSkeleton）+ `scripts/probes/_probe-preset-threshold-calib.mjs`（**阈值网格扫描**）
- 实测：**结构阈值 0.95 → 零误报零漏报**（TP=11 / FN=0 / FP=0 / TN=3），
  无关对最高结构相似度 13.0% ｜ 同源对最低 100% ⇒ **分离间隙 0.87**；类型判定端到端 **14/14 与真值一致**
- 🛑 **标定逼出的真缺陷（已修）**：`contentSimilarity` 旧实现**只累加共有块** ⇒
  **12 个「骨架块」**（`main`/`jailbreak`/`charDescription`…，真实库实测「出现在全部预设中」）
  正文天然完全相同 ⇒ **两个毫不相干的预设也算出内容相似度 100%** ⇒
  被误判「🔍 高度相似」而非「⚠️ 名称相同但无关」= **最危险的一类误判**。
  修：改 **Jaccard 语义**（分母含单侧独有块）⇒ 无关对 **100% → 6.1%**
- ⚠️ **诚实声明**：以上为**合成样本**标定，文本分布 ≠ 真实预设（真实库 118~261 块、正文可达 MB、中英混排）；
  只证明「算法判别力在已知差异类型上成立」，**不能**替代真实库标定
  （PK-29 的教训：合成样本定的 T=19 在真实库误报 10/18）。待真实库 20+ 预设 / 10+ 对同源后重跑标定脚本

### 📇 文件格式能力表（DF-22 根治，2026-09-24）

- **修复「导入能进、扫描不进」**：新增 `main/cardFormats.json`（**唯一权威格式表**）
  - `main/cardFormats.js`（CJS 封装）；`main.js` 两处扫描白名单改走 `isScannable(ext)`，
  `HeaderBar.vue` 的 `accept` 改为由格式表派生（渲染层经 JSON 导入，避免 Vite 转换风险）
- **🔑 关键取舍（选「移除 JPEG」而非「扩大白名单」）**：`file:saveCard` **只支持 `.json`/`.png`**
  （源码原话「webp 无法回写数据」）⇒ **JPEG/WebP 卡无法把标签/分类/编辑写回文件**；
  扩大白名单只会**把「静默不落盘」的陷阱扩大到更多格式** ⇒ 收敛到「可读且可写」的格式
- 守卫：`test/cardFormats.test.mjs`（**16 条**，含**源码级**断言三处入口同源）
- **连带发现 DF-25**（WebP/JPEG 卡**内容编辑不落盘**被**静默吞掉**，与 DF-20「头疼捂嘴」同型）——
  ⚠️ **现象核实修正**：初判写「改标签/分类后重启就没了」是**错的**；逐行核实确认
  **标签/分类不丢**（`cardOverlays` 覆盖层持久化到 `app_config.json`，重扫按 path 恢复），
  **丢的是内容编辑**（描述/人格/场景/开场白/内嵌世界书）。
  ✅ **真修复（保存时自动升级为 PNG）**：`file:saveCard` 新增 `.webp` 分支
  （转 PNG + 内嵌卡数据 + 写前校验 + 快照备份 + 原子写 + 删旧文件），返回 `newPath`；
  渲染层**同步 path 及所有按 path 派生的键**（覆盖层 / 导入时间 / 聊天键）。
  🔑 **为何「转 PNG」是对的**：**SillyTavern 自己就是这么做的** ——
  `character-card-parser.js` 把卡数据写进 PNG tEXt 块，`writeCharacterData()` 输出路径
  **硬编码 `.png`** ⇒ 酒馆保存任何卡都产出 PNG。用户**不需要自己转格式**。
  📌 **反面教训（走错的弯路）**：初版方案是「拒绝保存 + 提示用户自己用换卡图转格式」，
  用户当场指出「**我们无法强迫用户，只能适应适配**」——核查 ST 源码后发现
  **转格式本就是酒馆原生行为**，该方案是把项目的能力缺陷**转嫁给用户**。
  验证：`scripts/probes/_probe-webp-save-upgrade.mjs`（**端到端真实，非模拟**）
  用 sharp 真造 WebP 卡 → 走 main.js 的转换逻辑（**从源码提取函数体**）→ 读回断言，**5/5 全过**

### 📌 待条件（本次未做）

- 预设查重的**真实库标定**：需真实预设库补到 20+ 个 OpenAI 预设 / 10+ 对同源（脚本已就绪，届时只需重跑）

---

## 🩹 v2.3.0 · 世界书保存格式修复 + 分组与标签（2026-09-24）

> 缺陷登记：[DF-21](docs/bugs/BUG-数据与文件.md)（世界书保存丢失 ST 原生字典形态）/ [DF-26](docs/bugs/BUG-数据与文件.md)（分组哨兵碰撞）
> 规格：[`docs/规格与计划/世界书大库/世界书库分组与标签-实现规格.md`](docs/规格与计划/世界书大库/世界书库分组与标签-实现规格.md)（`RFC-20260921-WB-TAGS-02`）
> 新增模块：`js/utils/wbGroupsTags.js`（纯函数）｜ 新增单测：`wbGroupsTags.test.mjs`（15 条）
> 新增探针：`_probe-wb-uid-dict.mjs`（真实库端到端）

### ✨ 用户可感知的变化

- **世界书库支持标签了**：以前只能分组（一本书只能在一个组里），现在还能贴标签 ——
  可以跨分组找书（如「所有带『高武』的书」），也能按标签批量整理
- **分组可以整组改名 / 解散了**：以前改分组只能一本一本改；现在右键分组就能
  **整组重命名**，或**解散**（组内全部移回「默认」，**不会删除任何书**）
- **筛选更灵活**：分组与标签可以**组合筛选**（同时满足才显示）
- **修复：某些世界书保存后，格式与酒馆原生不一致** —— 已修复。
  以前保存后会把酒馆的「词条索引表」结构改成列表形式，虽然能读但已偏离原生格式；
  现在保存后**保持与酒馆完全一致的结构**（含词条编号的空缺，编号不会错位）

### 🧩 实现要点（内部）

- **DF-21 真修复**：`main/cardFieldSanitizer.js` 新增 `restoreEntriesDict()`
  （`wb:save` / `wb:create` 调用）—— 保留数字 uid（**含空洞**）、缺失/本应用临时串按 ST 语义
  （`getFreeWorldEntryUid`：**最小空闲整数**）分配、字典键与词条内 uid **双写**；
  ⚠️ **只对独立世界书**（内嵌 `character_book.entries` 是数组，绝不能转）。
  🛑 **含一次重要的「错误结论修正」**：前一天曾判定「uid = 数组下标」并推荐「按下标重写」——
  **该结论是错的**（样本恰好全是未删过词条的书）；实测 `炎孕-副本01.json` 有 397 条但
  uid 范围 **0~13331**（有空洞）；**ST 源码定论**：uid 是「词条身份」，删除会腾出号码供复用。
  ⇒ 教训：**先读上游源码定语义，再用数据验证**（光有形态分布、样本不具代表性仍会得出错误结论）
- **DF-26 修复 + A2 落地**：新增 `js/utils/wbGroupsTags.js`（哨兵常量 / 规范化 / **碰撞防护** /
  标签去重切换频次 / **复合过滤** `matchWbFilter`）；`useWorldbooks` 新增
  `getWbTags` / `setWbTags` / `toggleWbTagOn` / `addWbTagsBatch` / `wbAllTags` /
  `renameWbGroup` / `deleteWbGroup`；配置层新增 `wbTagMap`（与 `wbCategoryMap` 同源持久化）
- **📌 三个已拍板决策**：① 元数据**只留配置文件**（不动用户文件、不产快照、不碰第三方格式）
  ② **保持中文哨兵「全部」「默认」** + 补碰撞防护 ③ **角色卡随卡片走 / 独立世界书留系统配置**
- ⚠️ **原方案 ①②③ 项决策后全部不需要**（不写文件 ⇒ 无新 IPC、无快照、无第三方格式风险）；
  ④ 原方案**改错了模块**（世界书检索在 `useWorldbooks.filteredWorldbooks`，`useSearch.js` 只服务角色卡）
- ⚠️ **踩到的坑**（已修）：`getWbTags` 等新 API 只加进 ctx 却**没从 `useWorldbooks` 解构** ⇒
  启动冒烟报 `getWbTags is not defined`（AR-13 同型）——**冒烟测试抓到的**，编译期看不出来
- **验证**：`npm test` **681 用例全绿**（54 文件）；`npm run guard:batch-read` 通过；
  `npm run build:web` 通过；真实启动冒烟无 `[Vue 错误]`；
  `_probe-wb-uid-dict.mjs`（真实库 26 本 / 23,816 条）**26/26 变字典 + 26/26 自洽 + 21/21 uid 保真 + 26/26 条数不变**

### 📌 待条件（本次未做）

- 世界书**检索索引化**（≥1000 本）：规格列为待实测项（现状是单字段 `includes`，词条正文入索引会显著抬高体积）

---

## 🩹 v2.3.0 · AI 打标窗口布局重构（2026-09-22）

> 规格：[`docs/规格与计划/AI打标/AI打标窗口-UI重构-实现规格.md`](docs/规格与计划/AI打标/AI打标窗口-UI重构-实现规格.md)
> ｜ 后续升级（**搁置** → **已落地** 2026-09-24）：[`AI打标-提示词分角色与结构化输出方案.md`](docs/规格与计划/AI打标/AI打标-提示词分角色与结构化输出方案.md)
>
> - [`后续升级计划.md`](docs/规格与计划/计划与记录/后续升级计划.md) §五（「模型自由输出 → 系统选取」新链路）

### ✨ 用户可感知的变化

- **AI 打标窗口不再「挤成一根长条」**：窗口加宽，左侧多出**分区导航**（本次打标 / 引擎设置 / 提示词 三组共 7 项），
  点一下直达目标设置，不用再滚半天
- **打标进度条挪到窗口顶部**：以前进度条在最底部，打标时必须滚到底才能看进度；现在开窗即在顶部常驻
- **「📝 管理规则表」不再出现两遍**：以前同一条入口在两处各有一个，现在只保留一处
- **强制破限独立成区**：以前混在「AI 打标规则设置」里，现在单独一页，且导航上直接标「开 / 关」
- **候选标签池 / 系统提示词 / 本地向量 / 强制破限 的导航条目带实时徽标**（数量或开关状态）

### 🧩 实现要点（内部）

- `js/components/AITagModal.vue`：外框 `max-w-2xl` → `max-w-5xl`；主体改 `flex`（左导航 `w-52` + 右内容区 `overflow-y-auto`）；
  新增 `data.activeSection`（默认 `pipeline`）与 `methods.navGroups()`（返回 `[{title, items:[{key,icon,label,badge}]}]`）；
  7 个功能块逐个加 `v-show="activeSection === '<key>'"`（保留 DOM，切换不丢状态）
- 顶部进度条区由原底部位置搬移，`v-if` 条件保持与旧版一致（`isAITagging || aiTaggingProgress.total > 0`）——
  **未改动任何 props / emits / 业务逻辑**
- 布局对照项目既有范式：`TagCategoryModal`（左导航）+ `AutoGroupModal`（`max-w-5xl`）
- 交互式原型（三布局可切换）：`docs/reference/aitag-modal-prototype.html`

### 📐 流程铁律修订（内部）

- 新增铁律「**测试一律上真实库**」（读操作跑真实库 / 写操作用隔离库，配置仍隔离）——
  同步到 `START-HERE.md`、`AI交接指导.md`、`AGENTS.md`、`.github/copilot-instructions.md` 与
  `docs/发布/规范与流程/一条龙-发布流程.md`、`docs/技术支持/README.md`
- 新增铁律「**扩展缺了自己装**」（需要某扩展能力而本机未装 / 装不全 / 换机器时，自行下载安装后再用，
  不得因缺扩展跳过检查或降级糊弄）—— 同上四处入口 + 用户级指令 `ai-extension-workflow.instructions.md`

### 🔬 验证

- `npm test` **471 / 471 通过**（41 个测试文件）；`npm run build:web` 干净；生产启动冒烟无 `[Vue 错误]`、无 `crash.log`
- 新增 3 个 CDP 探针（均已登记 `docs/技术支持/README.md`）：
  - `scripts/probes/_probe-aitag-nav.mjs` —— 静态结构 12 条（分区齐全 / 控件未丢 / 入口去重）
  - `scripts/probes/_probe-aitag-hot.mjs` —— 动态行为 30 条（徽标联动 / 状态保持 / 分区互斥 / 进度条位置 /
    管线全关保护 / 开合循环 ×5 / 窄窗 900×620 / 规则弹窗 / 副作用校验），在真实库 76 张上 **30/30**
  - `scripts/probes/_probe-aitag-run.mjs` —— 真实 API 打标端到端（隔离库 5 张真实卡副本）：
    规则命中 1 张 + LLM 4 张，标签**已落盘**（`data.tags`）；探针内含真实库路径防呆（命中即退出码 2）
- 控件清单前后比对（HEAD vs 工作区）：`v-model` / `@click` / `@change` / `@input` / `placeholder` **零丢失**
- 测试踩坑记录（防再犯）：窗口被遮挡时 Chromium 节流 rAF → Vue 过渡卡在
  `fade-leave-from + fade-leave-active`（缺 `fade-leave-to`），表现为「弹窗关不掉」的**假失败**；
  测试实例需加 `--disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-background-timer-throttling`

---

## 🩹 v2.3.0 · PK-27 架构改造：世界书「查重只读索引」+ 加载速度实测 + 进度条修复（2026-09-22）

> 方案：[`世界书大库-加载与查重架构方案.md`](docs/规格与计划/世界书大库/世界书大库-加载与查重架构方案.md)（v2.1，🟢 主体已落地）
> ｜ 实验：[`S0.5-simhash特征方案实验报告.md`](docs/规格与计划/世界书大库/S0.5-simhash特征方案实验报告.md)
> ｜ 计划：[`后续计划-20260922-PK27架构改造收尾.md`](docs/规格与计划/计划与记录/后续计划-20260922-PK27架构改造收尾.md)
> ｜ 数据：[`技术数据-大库压测与性能.md`](docs/技术支持/性能与稳定性/技术数据-大库压测与性能.md) §12.15

### ✨ 用户可感知的变化

- **大库查重不再崩溃**：以前 5000 本级别做查重会**整个应用消失**（渲染进程被系统杀掉）；现在稳定运行
- **查重快了几千倍**：以前 1000 本查重要**一分多钟**（期间界面卡顿），现在**瞬间出结果**
- **内容级查重不再「永远跑不完」**：以前极端同源大库会跑 **25 分钟以上**仍未完成；现在**十几秒**
- **查重进度条不再乱跳**：以前会「反复横跳、时长时短、最后变成滚动的光条」；现在**平滑单调推进到 100%**
- **世界书库加载速度已实测确认**：5000 本**秒开不到 1 秒**；首次后台索引约 4 分钟（不影响使用）；之后每次**约 0.8 秒**

### 🧩 实现要点（内部）

- **根因（架构级）**：`main.js` 扫描时 `entriesArr` 已在内存，却只写 `{mtime,size,name,entryCount}` 缓存
  → **触发词被丢掉** → 下游查重只能**反复重读 34.8GB 正文**。
  **三次 OOM 事故（PK-20 / 内容查重 / PK-27）同一病根**。
- **S0 止血**：新增 `consumeWorldbookBodies()` —— **唯一**的批量读正文入口
  （顺序消费 + 每本用完即释放 + 每 10 本让出主线程 + 逐本失败不中断）；
  同名查重 / 内容查重**都改走它**（删掉各自的 `Promise.all` 与手写 `for` 循环）。
- **S0.5 实验**（离线，S1' 前置）：**定稿 char 4-gram + number 双 32 位 + 采样 step=4 + 阈值 T=19**
  （BigInt 版实测 1387ms/本 → number 版 **43ms/本**，**提速 32×**）。
- **S1' L1 摘要**：`wb:meta` 顺带产出 **L1a 摘要**（`keyHashes` + `exactContentHash`），
  **在主进程算**（渲染层零正文）+ 新增 **`WB_META_MAX_BYTES = 50MB` 体积守卫**（v3 评审盲区）。
  ⚠️ 实测踩到的 bug：**热缓存下阶段 1 命中分支没带 `keyHashes`** 且 `metaPending: !hit`
  → 阶段 2 被跳过 → **首次正常、再次全丢**；修：命中时一并返回 + `wbMeta` 子结构升版。
- **S2' 同名查重改读 L1**：**删掉整段「读正文」**；用 `keyHashes` 双指针求 Jaccard
  （⚠️ 截断口径：双方都截到 `min(k, 自身)`，否则系统性低估）。
  ⚠️ 实测踩到的 bug：**「bottom-k + 倒排共现」在极端同源库下失效**（所有桶都高频 → 候选为空）
  → 改为**组内直接全量精算**（分组已缩范围，实测 975 对 / 9ms）。
- **S3' 内容查重改 simhash**（**解 PK-25**）：弃用 MinHash+LSH（桶内 O(bucket²)），
  改 **simhash 位向量 + 汉明距离预筛**（整数异或 + popcount，无桶概念）。
  ⚠️ **simhash 是位向量，绝不能与 MinHash 的 `estimateSimilarity` 混用**
  （对 `[lo,hi]` 只返回 0 或 1 → **假阳 + 假阴同时存在**）。
- **S4' CI 守卫**：`scripts/check-batch-read-guard.mjs`（**白名单制**，评审 §5 #10）——
  `ensureWorldbookLoaded` 只允许出现在清单文件里，其余出现即 fail；
  接入 `npm run guard:batch-read` + `npm run check`。
- **AR-45 进度条**：新增 **`finishDedupeScan()`**（统一收尾）+ 阶段 1 映射 0~50% / 阶段 2 续 50~100%
  （**所有赋值用 `Math.max` 防倒退**）+ **全程确定态** + `rescanFor*Dedupe({keepAlive})`（阶段切换不 reset）。

### 🔬 验证

- `npm test` → **504 pass / 0 fail**（471 + 15 L1 + 10 simhash + 8 进度条）
- `npm run check`（CI 守卫 + 单测）✅ ｜ `npm run build:web` ✅ ｜ 文档链接 **248 全解析**
- **同名查重**：s1000 **70.8s → 9ms**（**约 7900×**）；s5000 从 **OOM 被杀 → 7/7 通过**（堆 131MB）
- **内容查重**：s5000 从 **>25 分钟未完 → simhash 全量两两 ≈ 12.5s**
- **L1 体积实测**：原估 2~4KB/本 → **实测 67.1KB/本**（原字符串）→ 改 `Uint32Array` hash **4.44KB/本**
  （全库 353.7MB → **23.4MB**，**15.1×**）
- **加载速度实测（s5000 / 5401 本 / 34.8GB）**：
  阶段 1（秒开）**~780ms**（**83% 是 `stat`，已到磁盘物理下限**）；
  冷启动总计 **~234s**（全在**后台**，不阻塞首屏）；热启动 **~0.8s**
- **进度条连续性**：`_probe-progress-continuity.mjs` **5/5**（横跳 0 / 倒退 0 / 光条 0 / 闪烁 0 / 到 100%）
- 缺陷登记：**PK-27**（🔴 批量读正文整组并发致 OOM）、**AR-45**（🟡 进度条横跳）；PK-25 状态 → ✅ 已修

### ⚠️ 已验证无效的优化（**不要再试**）

| 尝试 | 实测结果 |
| --- | --- |
| 批量 `Promise.all(stat)` 后统一判定 | **更慢**（1164ms，并发开销 > 收益）→ 已回滚 |
| 跳过指纹验证（`rescan:true`） | 与普通路径几乎相同（1550 vs 1580ms）→ **指纹验证不是瓶颈** |
| 提高并发（T6 实验 2→12） | 仅改善 **3%**，内存 59→146MB → 瓶颈在磁盘 I/O |

---

## 🩹 v2.3.0 · 查重 / 扫描 / 检索全链路修复（Phase 1 + Phase 2 + Phase 3，2026-09-21）

> 规格：[`docs/规格与计划/查重引擎/查重扫描与检索-最终方案.md`](docs/规格与计划/查重引擎/查重扫描与检索-最终方案.md)
> ｜ 流水：[`实施工作日志.md`](docs/规格与计划/查重引擎/查重扫描与检索-实施工作日志.md)
> ｜ 待办：[`剩余任务.md`](docs/规格与计划/查重引擎/查重扫描与检索-剩余任务.md)
> ｜ 移动版：[`移动版同步-待办清单.md`](docs/规格与计划/测卡工作区/移动版同步-待办清单.md)（独立成文）

### ✨ 用户可感知的变化

- **世界书「查看词条差异」不再崩**：词条数不同的两本书以前一开就渲染报错（词条数相同才不崩）；现在正常打开
- **能看出「哪个词条被新增 / 被删除」**：新增「🧩 词条级对齐」区，绿色 `[新增]` / 红色 `[缺失]` 逐条标注，
  不再只有「一大坨文本里某几句变色」
- **大世界书 / 大预设不再凭空消失**：以前超过 5MB 的文件被**静默丢弃**（无提示、不进统计）；
  现在能识别，且**被跳过的文件会在日志里点名**（数量 + 文件名 + 原因）；超大书按需加载并标「按需」
- **搜索更准**：修掉「搜『系统』却命中只含『体系 传统』的卡」；且**索引建好前后结果不再不一致**
- **搜索不再漏卡**：索引构建中 / 刷新未收尾时不再出现「明明有却搜不到」
- **搜索不卡了**：库很大时输入英文前缀（如 `syst`）以前每敲一个字母都要卡一下（万卡库实测 19~44ms/次），
  现在快 **20~70 倍**（0.5~1.3ms），且**搜到的结果和以前完全一致**（不改变匹配语义）
- **清理完有明确反馈**：查重 / 清理操作完成后弹出成功提示（以前只有失败才提示，成功时静默）
- **扫描有真进度条**：扫描世界书目录时显示进度条 + 当前文件名 + 百分比，平滑推到 100%（以前只有一个「扫描中」状态）
- **修掉「点世界书库 / 导入世界书就整个侧边栏消失」**：以前点「🌍 世界书库」或导入世界书后整个左侧栏消失且回不来，
  现在正常显示（详见缺陷 AR-40）
- **查重对比「一眼看出改了哪里」**：以前打开对比后词条正文是**纯色文本**，正文一长或只改几个字就看不出来；
  现在**变更行有底色**（红=本端缺失 / 绿=对端新增 / 琥珀=双方都有但内容变了），
  且**只把真正不同的那几个字/词标亮**（如只改了「并散发着微弱的蓝光」就只标这半句）；
  两侧还带**行号**且**逐行对齐**（以前左右各自滚动、行与行对不上）

### 🧩 实现要点（内部）

- **Phase 1（P0）**：新增 `js/utils/entryAlign.js`（`keyOf` 三级回退 + 带侧标识 + 一对一配对的外连接对齐）；
  `DiffModal.vue` 行级比对加 `v-if="f.diffText"` 守卫 + 无差异时占位文案 + `fileNameOf()` 防 `path` 裸 `split` +
  新增 `isEntryPairs` 分支（`payloadFor` 用 WeakMap 缓存）；`useDedupe.js` 世界书判定改 `hasEntriesShape`（字典形态归一化）
- **Phase 2（P1）**：
  - `useSearch.js`：就绪判定 `cardCount > 0 && !building && cardCount >= library.length`；查空回落内存匹配；
    **候选集短语复核**（去掉 `&& searchIndex.cardCount === 0`，改对候选集复算，同卡文本 Map 缓存）
  - `main.js`：新增 `SCAN_INLINE_MAX_BYTES=5MB` / `SCAN_PARSE_MAX_BYTES=50MB` / `SCAN_HEAVY_CONCURRENCY` / `SCAN_CACHE_VERSION=2`；
    分级处理（≤5MB 32 并发 / 5~50MB 低并发 / >50MB 只回元数据）；结果补 `size/mtime/entryCount/heavy/dataLoaded`；
    返回体新增 `skipped`；**预检未命中改写 `valid:null`**（不再固化否定）；`scanCache` 加版本号；**世界书 + 预设两侧同改**
  - `useWorldbooks.js` / `usePresets.js`：`reportSkipped`（跳过可见化）；`wbEntryCount` / `selectWorldbook` / `ensureWorldbookLoaded`（懒加载）
  - `SidebarPanel.vue`：词条数改用 `wbEntryCount`；点击走 `selectWorldbook`；「按需」徽标
- **Phase 3（P2 / 速度）**：
  - **T1 Toast**：`useDedupe.js` 注入 `showToast`（**未新建 `useToast.js`**，走 ctx 注入）+ `toastOk()` 统一成功出口
    （`showToast` 缺失时静默降级）；覆盖 4 条链路（角色卡 / 世界书 / 预设 / 内容级）的「清理成功」与「未发现重复」；
    `App.vue` 的 `useDedupe({...})` 调用处补传 `showToast`（原本**没传**）
  - **T2 真进度条**（四步接线）：`main.js` 新增 `sendWbProgress` + 轻量预扫 `countJson`（只 readdir，不 parse）算准 `total`，
    `handleOne` 用 `try/finally` 保证所有路径推进 `done`，节流「每 ≥20 个或 ≥120ms」；`preload.js` 暴露 `onWbScanProgress`；
    `useWorldbooks.js` 新增 `wbScanProgress` / `isWbScanning` / `wbScanPercent`（`finally` 复位）；
    `SidebarPanel.vue` 渲染进度条，**刻意放在模式切换之外**（启动自动恢复扫描时也可见）
  - **T3 拉丁前缀优化（PK-19）**：`searchIndex.js` 新增 `_buildBigram()`（token 二元组 → token **下标** `Int32Array`，
    换表时同步重建）+ 重写 `_getMatches()`（取**最稀有** bigram 候选集做 `includes` 精筛；桶不存在则精确剪枝）；
    **降级保障**（单字符 / `bigramDirty` / 下标异常 → 回退全表扫，只慢不错）；`push(...cards)` 改循环追加（防展开上限）；`stats()` 增 `bigramCount/bigramDirty`
  - **T6 调参**：`SCAN_HEAVY_CONCURRENCY` **3 → 2**（实测并发 2→12 耗时仅改善 3%，但内存增量 59MB → 118~146MB）
- **AR-40 修复**：`SidebarPanel.vue` 的 setup return 补 `wbEntryCount` / `selectWorldbook`（模板调用了但未绑定 → 渲染期 TypeError 卸载组件）
- **AR-41 修复（差异着色）**：新增 `js/utils/textDiff.js` —— 行级 LCS 对齐（先剥公共前缀/后缀行控规模）
  - 变更块内「删+增」**配对为 `changed`**（而非拆两条）+ 行内 token 级精确高亮（拉丁按整词 / CJK 按单字符）
  - 超长降级（>1500 行转位置比对、单行规模积 >25 万整段标记、全篇预算 300 万，**降级后仍严格对齐**）；
  `DiffModal.vue` 两侧共用同一份 `rows`（带行号，某侧缺失给 `null` 占位）→ 天然对齐；
  新增 `rowClass` / `hlClass` / `keyClass`（行底色 + 行内高亮 + 触发词 chips 着色）；
  `useDedupe.js` 的 `computeTextDiffLines` 改为调用新工具（删除已成死代码的 `chunkTextForDiff`）
- **缺陷编号**：AR-39 / AR-40 / AR-41 / DF-17 / DF-18 / DF-19 / PK-18 / PK-19

---

## 🩹 v2.3.0 · 世界书 500 份压力测试专项（2026-09-22）

> 用户诉求：「复制 500 份做压力测试、改写某几个文件做对比测试、再测其他功能查开发中产生的意外 BUG」
> ｜ 数据：[`技术数据-大库压测与性能.md` §十二](docs/技术支持/性能与稳定性/技术数据-大库压测与性能.md)
> ｜ 缺陷：AR-42（✅ 已修）/ PK-20（⬜ 待修）/ PK-21（⬜ 待修）

### ✨ 用户可感知的变化

- **查重 / 版本对比现在有真进度条了**：以前进度条出现在「打开世界书目录」的**浏览**过程（放错了地方），
  而**真正耗时的查重 / 版本对比反而全程没有任何进度**；现在进度条出现在**查重弹窗内部**，
  扫描时显示「正在扫描世界书库…」+ 已完成/总数 + 百分比 + **当前文件名**，平滑推到 100%
- **查重结果保证是最新的**：查重前会**重新扫描磁盘**（以前直接用内存里可能过期的列表）
- **浏览世界书目录仍有反馈**：不再用进度条（避免与查重进度混淆），改为在日志里显示
  「⏳ 正在读取目录内的世界书文件…」与「扫描完成，共加载 N 本」

### 🧩 实现要点（内部）

- **AR-42（进度条位置修正，✅ 已完成）**：
  - 新增 `js/components/DedupeScanProgress.vue`（纯展示；三配色；支持**不定态**滑动动画），
    `WbDedupeModal` / `DedupeModal` / `ContentDedupeModal` 共用（**不复制三遍**，避免再次走样）
  - `useWorldbooks.js` 新增 `rescanWorldbooks(dir)`；抽出 `adoptScanResult(data)` 供浏览扫描与查重重扫共用；
    `scanWorldbookDir` 改为**日志反馈**、不再占用进度条
  - `useDedupe.js` 新增 `dedupeScanning/dedupeScanLabel/dedupeScanPercent/dedupeScanIndeterminate` 与
    `rescanForWorldbookDedupe` / `rescanForCardDedupe`；三个查重入口（同名 / 世界书 / 内容级）在**判空前**先重扫
  - ⚠️ **先开弹窗再重扫**（否则扫描期间用户看不到进度条，实测踩到）；三个弹窗空态加「扫描中」分支防误报「已清理完毕」
  - `main.js` / `preload.js`：`wb:scan` 新增 `rescan` 选项（跳过**新目录**指纹验证 —— 该验证只 `readdir` 顶层，
    顶层全是子目录的库会被误拒；安全边界不变，仍受 `isPathAllowed` 白名单约束）
  - `SidebarPanel.vue`：删除进度条 DOM 与三个绑定，**留注释防止再挂回来**
  - **真实进度 vs 假进度**：世界书侧用 `wb:scan` 分批心跳（真实 `done/total`）；
    角色卡侧 `refreshLibrary` **无进度通道** → 用**不定态**滑动条，**不编假百分比**
- **顺带修 TDZ 崩溃（AR-06 / AR-17 同款）**：`useDedupe` 需要 `rescanWorldbooks` 但原本在 `useWorldbooks`
  **之前**调用 → 运行时 `Cannot access 'X' before initialization`。**`vite build` 完全查不出来**，
  已把调用顺序调正并在原处写死约束注释
- **缺陷编号**：AR-42（✅）/ PK-20（⬜）/ PK-21（⬜）

### 🔬 验证

- `npm test` → **471 pass / 0 fail**；`npm run build:web` 无错；`get_errors` 全清
- **真实启动冒烟**：`index-Dzjs06kb.js` 启动无 Vue 错误、无 TDZ（**首次构建 `index-CF8Hc2M0.js` 曾因 TDZ 崩**，已修）
- `scripts/probes/_probe-dedupe-progress.mjs` → **15/15**（AR-42：浏览库侧栏无进度条 + 日志反馈；
  查重 **71 次**进度采样、`done` 到 **100/100**、**54 次**带当前文件名、`phase` 序列 `parsing→done→idle`；
  ★ **扫描期间弹窗内确实出现进度文案**）
- `scripts/probes/_probe-wb-regression.mjs` → **22/28**（100 本库；失败项均为**探针假设**与真实库构成不符，非功能缺陷）
- `scripts/probes/_probe-textdiff-real.mjs` → **15/19**（单条词条全对；揭出 PK-21 假阳性 99.15%）
- `scripts/probes/_probe-wb-scale-sweep.mjs` → 规模梯度（50/100/200 本完成、**300 本超时**、**501 本崩溃**）

### ⬜ 未修缺陷（已落档）

- **PK-20** 🔴 世界书大库扫描：≤50MB 世界书**无瘦身**，完整 `data` 单次 IPC 内联 →
  501 本（3.56GB）**应用退出**；证据链证明**主进程全部扫完**，瓶颈只在 IPC 回传 + 渲染层接收
- **PK-21** 🔴 差异比对「分散改动」→ 降级策略按行号逐行比对，行数一变后面全错位 →
  23745 行里 2 处真实改动被报成 **23540 行变更（假阳性 99.15%）**

---

## 🩹 v2.3.0 · PK-21 差异比对假阳性修复（2026-09-22）

> 用户要求：先修差异比对的分散改动，再修大库扫描崩溃
> ｜ 缺陷：PK-21（✅）

### ✨ 用户可感知的变化

- **对比大世界书时不再「满屏都是改动」**：以前两本几乎相同的书对比，
  只有几处真实改动却把**几乎整篇都标成「变更」**（实测 23745 行里 2 处改动被报成 23540 行）；
  现在**只标出真正改动的那几行**（假阳性 99.15% → 0.01%）

### 🧩 实现要点（内部）

- `js/utils/textDiff.js`：降级策略从 `positionalOps`（**按行号逐行比对**）换成 **`anchoredOps` 锚点对齐**：
  ① 找「两侧都恰好出现一次」的行作锚点；② **LIS 保序**（防重排错位）；③ 递归切段；
  ④ 段 ≤ `ANCHOR_EXACT_LINES`(500) 走**精确 LCS**；⑤ 无锚点时退回「先删后增」（保守，不造假 `changed`）
- `truncated` 语义改为「**走了降级路径**」（锚点法结果可靠，不再是「结果不可靠」）

### 🔬 验证

- `scripts/probes/_probe-textdiff-real.mjs` → **22/22**（真实 397 词条世界书拼接）
- 分散改动：`changed` **23540 → 0**、假阳性 **99.15% → 0.01%**、放大 **11771× → 1×**、耗时 0.06s → **0.02s**
- **⚠️ 断言不能写窄（本次踩到 3 次）**：「尾部追加」= added、「插行+删行」= added+removed（都**不是** changed）
  → 已补一个**真正「修改已有行」**的用例专门验 changed + 行内高亮

---

## 🩹 v2.3.0 · PK-20 世界书大库扫描崩溃修复（2026-09-22）

> 用户指出：「扫描大库崩溃不是小问题，这是**加载算法**的问题」，要求**向内 + 向外**双路探索
> ｜ 缺陷：PK-20（✅）

### ✨ 用户可感知的变化

- **大世界书库不再把应用搞崩**：以前 500 本量级的世界书库一打开就**整个应用退出**
  （实测 501 本 / 3.56GB，主进程扫完但渲染层接不住）；现在**正常加载完成**（21.1s）
- **内存占用大幅下降**：渲染堆从 OOM 降到 **324MB（上限 4192MB 的 7.7%）**
- **未载入正文的书仍显示准确词条数**，并带「按需」徽标（点开时才读取正文），**不会谎报「0 词条」**

### 🧩 实现要点（内部）

- **向外探索（关键依据）**：对比对标的 **SillyTavern**（`public/scripts/world-info.js`，6408 行）：
  其**列表态只有 `world_names`（纯文件名数组，不含 entries）**；正文靠 `loadWorldInfo(name)` **按需 fetch**
  - `worldInfoCache`；编辑器**分页**（`perPageDefault = 25`）；扫描只覆盖「被激活的」书。
  ⇒ 「**列表态不常驻正文**」是成熟实现的共识，本修复与之对齐。
- **向内探索**：项目**已有**懒加载机制（`dataLoaded` / `ensureWorldbookLoaded` / `readText`），
  只是阈值设在单文件 50MB → **复用即可**，前端逻辑零改动。
- `main.js`：新增 `SCAN_INLINE_TOTAL_MAX_BYTES = 256MB`（**累计内联预算**）——
  扫描中累计已内联的**字符量**，超预算的文件**仍做完整判定**（不放过诱饵）但**不保留正文**；
  回传新增 `inlineMB` / `inlineSkipped`；`useWorldbooks.js` 写日志告知用户（避免静默降级）
- `SidebarPanel.vue`：未载入正文的书显示「N 词条 + 按需」徽标

### ⚠️ 实现踩坑（已写进代码注释）

1. **不能在「读文件之前」就 return 只回元数据** → 会**绕过 `isValidWorldbook` 校验**，
   把诱饵 JSON 也当世界书入库（**实测 36 个诱饵被误判**：501→537）；
2. **不能用 `st.size`（磁盘字节）当预算口径** → 字节 ≠ 对象体积，会严重低估内存占用
   → 改用 `content.length`（直接反映 JS 字符串内存）；
3. **断言判据要跟着机制改**：`data === null` 不再等价于「未 parse」（预算转懒加载的书也是 `data:null`）
   → 正确判据是 `entryCount === null`。

### 🔬 验证

- `scripts/probes/_probe-wb-stress-500-lib.mjs` → **24/24**（501 本：完成 21.1s、堆 324MB、
  入库 501 / 跳过 41、进度 115 事件、二次扫描一致、搜索 1984ms、无渲染期错误）
- `scripts/probes/_probe-wb-lib-audit.mjs` → 磁盘实测 **501 有效 / 41 跳过**（与我的记录一致）
- `scripts/probes/_probe-wb-scan-diff.mjs` → **应用 vs 磁盘逐路径零分歧**
- `scripts/probes/_probe-wb-verify3.mjs` → 确认压测中 3 个「失败项」均为**探针假设过期**，非真缺陷

---

## 🩹 v2.3.0 · 查重进度条 UX 三问修复（2026-09-22）

> 用户反馈：① 进度条数字为什么是「0 / ?」不动；② 第二次查重只看到进度条、结果却早已列出；
> ③ 扫描 / 对比弹窗有没有卡顿点
> ｜ 数据：[`技术数据-大库压测与性能.md` §12.8](docs/技术支持/性能与稳定性/技术数据-大库压测与性能.md)
> ｜ 缺陷：AR-43（✅）/ AR-44（✅）/ PK-22（✅）

### ✨ 用户可感知的变化

- **查重进度条的数字会动了**：以前进度条宽度在走、但右侧数字**从头到尾都是「0 / ?」**；
  现在正确显示「已完成 / 总数（百分比）」并随扫描推进（如 `29 / 97（30%）` → `64 / 97（66%）`）
- **第二次查重不再显示上一次的结果**：以前弹窗一打开就渲染着**上一轮的查重结果**，
  看起来「结果早就列出来了、只有进度条在动」（数据是旧的却看不出旧）；现在扫描期间是干净的加载态
- **对比窗口不再卡了**：以前打开两本大世界书的对比会明显卡住一下
  （实测 **34,232 个 DOM 节点**、单次长任务 **750ms**）；
  现在：**词条级对齐每页 30 条**（底部「显示更多词条」）、
  **整篇正文比对默认收起**（点「▶ 展开整篇比对」才展开，且每次只渲染 400 行、按需追加）
  → DOM 节点降 **97%**（34,232 → 1,044），**打开耗时 900ms → 24ms**

### 🧩 实现要点（内部）

- **AR-43（数字不动）**：`dedupeScanProgressForModal`（computed）**只定义在 setup 局部、漏进 setup return**
  → 模板拿到 `undefined` → 子组件回落默认值 `{done:0,total:0}`。
  **宽度与数字走两条不同路径**（宽度用 `dedupeScanPercent`，已在 return 里）→ 所以只有数字坏，现象隐蔽。
  修：补进**两处** setup return；进度组件加 `data-testid="dedupe-scan-numbers"` / `dedupe-scan-bar`
- **AR-44（陈旧结果）**：AR-42 的修复改成「先开弹窗再重扫」，但**没清空上一轮 `groups`**。
  修：三个查重入口扫描前 `groups = []`。**与 `scan_cache.json` 无关**（那是「mtime 未变则跳过 parse」的增量缓存）
- **PK-22（卡顿）**：`DiffModal.vue` 三层按需渲染 ——
  ① 整篇比对**默认折叠**（`expandedFields`）；② 长列表**分块**（整篇 400 行 / 词条内 400 行，`renderLimit`/`rowLimit`）；
  ③ 词条卡片**分页**（30 个/页，`pairsLimit`）；`watch(show)` 每次打开复位状态防 DOM 残留
- **缺陷编号**：AR-43（✅）/ AR-44（✅）/ PK-22（✅）

### 🔬 验证

- `npm test` → **471 pass / 0 fail**；`npm run build:web` 无错；`get_errors` 全清；`check-doc-links.mjs` 全解析
- **真实启动冒烟**：`index-CcWjxD2c.js` 启动无 Vue 错误、无 TDZ
- `scripts/probes/_probe-dedupe-ux.mjs` → 数字序列 `["0 / ?"]`（修前）→ **4 个取值**（修后）；
  陈旧结果 **4~6 次**（修前）→ **0 次**（修后）
- `scripts/probes/_probe-diff-perf.mjs` → **10/10**（DOM 34,232 → **1,044**、首屏 **900ms → 24ms**、
  展开分块 400/23747、词条 30/398、重开后复位）
- `scripts/probes/_probe-dedupe-progress.mjs` → **15/15**（AR-42 未回归）

### 📌 测量陷阱（已写进脚本注释）

- 用 `requestAnimationFrame` 等「渲染完成」→ **后台窗口下 rAF 不触发**，会卡到窗口激活（实测假耗时 **191333ms**）
- 断言不要用**文案正则**猜元素（v1 把分页控件「1 / 4」误认成进度条数字）→ 用 `data-testid`
- **DOM 节点数**是确定性指标（不受窗口可见性影响），比 longtask/lag 更适合作主判据

### 🔬 验证

- `npm test` → **471 pass / 0 fail**（原 403 → Phase 1+2 的 445 → Phase 3 的 460 → AR-41 的 471）
- `npm run build:web` 无错；`get_errors` 全清；`check-doc-links.mjs` 208 链接全解析
- **真实启动冒烟**（dev 模式 + 隔离 profile + CDP）：
  - `scripts/probes/_probe-diff-align.mjs` → **15/15**（差异弹窗 UI 级；含旧代码条件对照 `oldCrashed === true`）
  - `scripts/probes/_probe-scan-gate.mjs` → **12/12**（真实目录 6MB 书 `bigRecognized=true`、`skipped` 可见、二次扫描走缓存仍在）
  - `scripts/probes/_probe-search-phrase.mjs` → **8/8**（真实搜索框输入「系统」，两路径均不命中「体系 传统」诱饵卡）
  - `scripts/probes/_probe-wb-scan-progress.mjs` → **9/9**（T2：单次 IPC 收到 10 条进度事件，旧实现 0 条；`total` 准确、`done` 单调、终态 `done===total`）
  - `scripts/probes/_probe-wb-sidebar-crash.mjs` → **8/8**（AR-40：点世界书库 / 反复切模式 → `aside` 存活、无 `_ctx.*` 错误）
  - `scripts/probes/_probe-diff-coloring.mjs` → **15/15**（AR-41：三种行底色齐备、11 处行内精确高亮、两侧行号列数量相等、无渲染期错误）
- **测试有效性反向验证**：临时回退 `needPhraseCheck` → 用例失败（`['卡A']` → `['卡A','卡C']`）；
  临时移除 `selectWorldbook` 绑定 → `sidebarBindings.test.mjs` 失败并点名该符号
- **真实库实测（T4~T6，`H:\01\全局世界书` 39 本 / 53.6MB）**：
  - T4 头部预检误杀率 **0%**（唯一「未命中」的是酒馆预设，属正确拒绝）→ 无需放宽
  - T5 `entries[0]` 静默拒绝 **0 例**（被拒 4 本全是无 `entries` 的快捷回复配置）→ 无需修改
  - T6 并发调参依据见上（`SCAN_HEAVY_CONCURRENCY` 3 → 2）
- 新单测：`test/dedupeEntryAlign.test.mjs`（20）+ `test/searchPhrase.test.mjs`（9）+ `test/scanGate.test.mjs`（13）
  - `test/latinPrefix.test.mjs`（10，PK-19 结果一致性）+ `test/sidebarBindings.test.mjs`（5，AR-40 绑定完整性 + 3 条自检）
  - `test/textDiff.test.mjs`（11，AR-41 行对齐 + 行内高亮 + 两侧不得错位）

---

## 🩹 v2.3.0 · 世界书库「⚡ 秒开」+ 懒加载真因修复（2026-09-22）

> 用户要求：「我要他的加载和角色卡一样进行**秒开**程序秒加载的效果」
> ｜ 数据：[`技术数据-大库压测与性能.md` §12.10](docs/技术支持/性能与稳定性/技术数据-大库压测与性能.md)
> ｜ 缺陷：PK-23（✅ 秒开）/ DF-20（✅ 懒加载真因）

### ✨ 用户可感知的变化

- **世界书目录现在「秒开」**：以前打开一个上千本的世界书目录要**等半分钟以上**
  （实测 1001 本 **36 秒**，5000 本约 150 秒，期间界面一片空白）；
  现在**几乎瞬间列出全部书名**（1001 本 **83ms**、5401 本 **237ms**），
  词条数等细节在后台自动补齐（二次打开**不再读盘**）
- **不再弹「读取世界书正文失败」的报错框**：以前大库下会连续弹出错误提示
  （原因见下），现在正文按需加载正常
- 加载**内存占用极低**（5401 本仅 **19MB**，上限 4192MB）

### 🧩 实现要点（内部）

- **DF-20 真因（🔴 世界书懒加载从未成功过）**：`file:readText` 返回的是 **`{ success, text }` 对象**，
  而 `useWorldbooks.js` 的 `ensureWorldbookLoaded` 写成 `const text = await readText(...)` 后
  **直接 `JSON.parse(text)`** → 抛 `"[object Object]" is not valid JSON` → **每次必失败**。
  该函数自 DF-18 引入以来一直是坏的，只因 PK-20 之前懒加载仅 >50MB 才触发而**几乎没人踩到**；
  PK-20 后大量书转懒加载（501 本里 445 本）才集中爆发。
  修：严格校验返回体形状（`!res || !res.success || typeof res.text !== 'string'` → 抛错），失败原因挂 `wb._loadError`
- **⚠️ 一度走错的路（必须记录）**：最初给 `ensureWorldbookLoaded` 加 `silent` 把弹框**盖掉**，被用户当场批评
  「**静默模式…这是典型头疼捂嘴、脚疼捂嘴的行为**」。
  **教训**：报错是排查线索，掩盖它等于把可诊断的故障变成不可诊断的故障；
  `silent` 唯一合法用途是「批量场景避免**逐本弹框淹没界面**」，且必须**汇总提示真因**
- **PK-23 秒开（两阶段）**：
  - **阶段 1（秒开）**：`wb:scan` 新增 `opts.fastListOnly` → **只 `readdir`+`stat`**，
    返回 `{ path, name, size, mtime, entryCount?, wbName?, dataLoaded:false, metaPending }`，**一个字节正文都不读**
  - **阶段 2（后台补元数据）**：新增 **`wb:meta` IPC**（`preload.js` 的 `fetchWorldbookMeta` /
    `onWbMetaProgress`）批量补 `wbName` / `entryCount`，**只返回元数据、绝不返回正文**；
    命中 `wbMeta` 缓存（`path+mtime+size` 一致）则**跳过读盘**
  - **持久化元数据缓存**：`scan_cache.json` 新增 `wbMeta`（`{ mtime, size, name, entryCount }`，**不存正文**）
    → 二次打开 **0 次读盘**
  - `useWorldbooks.js`：`scanWorldbookDir` 改为「秒开 → `adoptScanResult` → 后台补全 → `triggerRef`」；
    新增 `wbDisplayName(wb)`（**书名优先 `wbName`，回退文件名** —— `data` 不再常驻）+ `wbMetaFilling` / `wbMetaProgress`；
    `SidebarPanel.vue` 书名改用 `wbDisplayName(wb)`（**不能再用 `wb.data.name`**）
- **耗时归属实测**（`scripts/probes/_probe-scan-phases.mjs`，1001 本 / 6.97GB）：

  | 阶段 | 耗时 |
  | --- | --- |
  | ① 递归 `readdir` | **7ms** |
  | ② ① + `stat` | **43ms**（累计） |
  | ③ 读全部内容 + `JSON.parse` | **36.0s**（瓶颈 100%） |

- **📖 向外探索对照（SillyTavern `src/endpoints/worldinfo.js` 的 `/list`）**：
  它遍历目录**也读文件**，但只保留 `{ file_id, name, extensions }`、**丢弃 entries**；
  它够快是因为**世界书数量少**（几十本），不是算法更好。
  ⇒ 千本量级必须**更进一步：列表阶段完全不读文件**（本实现）+ 持久化元数据缓存

### ⚠️ 实现踩坑（`vite build` 查不出，真实启动冒烟才抓到）

1. `wbDisplayName` **漏进 `useWorldbooks` 的解构** → `ctx.wbDisplayName` 未定义 → **Vue 挂载失败（白屏）**
2. `wbDisplayName` 在 `App.vue` **重复声明**（加了两处）

### 🔬 验证

- `npm test` → **471 pass / 0 fail**；`npm run build:web` 无错；`get_errors` 全清
- **真实启动冒烟**（隔离 profile + CDP 9370）：无 Vue 错误、无 TDZ
- `scripts/probes/_probe-instant-open.mjs` → **1001 本 10/11、5401 本 10/11**
  （唯一失败项是探针**断言写死 5001 而磁盘实为 5401**，**非缺陷**；已改为「自己数磁盘」）
  - 阶段 1：**83ms（1001 本）/ 237ms（5401 本）**；二次秒开 **78ms / 220ms**
  - 元数据补全 **5401/5401**；阶段 2 **全部缓存命中（0 次读盘）**；堆 **15MB / 19MB**
- `scripts/probes/_probe-readtext-error.mjs` → 修复后 `after: true`、`loadError: null`
- `scripts/probes/_probe-wb-stress-5k.mjs` → **5000 本极端压测**（详见下一节）

---

## 🩹 v2.3.0 · 世界书 5000 本极端压力测试（2026-09-22）

> 用户要求：「上压力测试上 5000 本书开始压力测试…同时测试其他改动的和未改动的功能来确保没有其他 BUG 诞生」
> ｜ 数据：[`技术数据-大库压测与性能.md` §12.11](docs/技术支持/性能与稳定性/技术数据-大库压测与性能.md)

### 测试库

- `D:\TkDmGzq\_wb5k\s5000` —— **5401 个 `.json` / 49.6GB**（硬链接自 500 份压测库多轮放大）

### 实测结果（**修复 PK-24 之前**的构建，本次压测正是它揭出了 PK-24）

| 组 | 项 | 实测 |
| --- | --- | --- |
| 磁盘对账 | `.json` / 有效 / 诱饵 | **5401 / 5001 / 400** |
| **A. ⚡ 秒开** | 阶段 1（`fastListOnly`） | **231ms** |
| | ⚠️ 秒开后列表 | **5401**（**含 400 个诱饵** —— 即 PK-24 现象） |
| | 元数据补全 | 5401/5401（诱饵也拿到了书名/词条数） |
| | 秒开后堆 | **23MB / 4192MB（0.5%）** |
| **B. 完整扫描** | 耗时 | **155.8s**，入库 **5001** / 跳过 **400**（与磁盘零分歧） |
| | 分级 | 已内联 **57** / 懒加载 **4944**，词条合计 **3,493,197** |
| | 内联预算 | 已用 **264MB**，转懒加载 **4944** 本 |
| | 进度条 | **1119 条事件**，`total=5401` 准确、`done` 单调、终态 `done===total` |
| | 完整扫描后堆 | **273MB / 4192MB（6.5%）** |
| **C. 渲染层** | 列表 / 搜索「改写」/ 筛选 | 5401 本；搜索 **1983ms** 命中 **800**；筛选 **1011ms** |
| | 侧栏存活 | `aside=1`（AR-40 未复发）✅ |
| **D1. 同名查重** | 结果 | **25 组**（前 3 组各 200 本） |
| **D2. 差异比对** | 弹窗 | 渲染 **58ms**，DOM **1044**，默认折叠 ✅，词条分页 `30 / 398` |
| **E. 渲染期错误** | 错误 / OOM / TDZ | **0** |

> 修复 PK-24 后的验证见 `_probe-wb-valid-gate.mjs`（**9/9**）：首次最终入库 **1001 = 磁盘有效数**、
> 剔除 **80 = 磁盘无效数**、零漏收；二次阶段 1 **精准列出 1001**（诱饵从不出现）且 **47ms**。

### ⚠️ 探针教训

- **断言不要写死数量**：磁盘实为 5401，探针按「5001」断言会误报 → 已改为**自己数磁盘**
  （`diskJson` / `diskValid` / `diskDecoy`）

### 🛡️ 压测揭出的回归（PK-24，✅ 已修）

- **现象**：同一目录下 **秒开列出的数量 ≠ 完整扫描的有效数量** ——
  `s5000` 阶段 1 列出 **5401** 本，完整扫描只认 **5001** 本有效（**400 个诱饵混进世界书列表**），
  用户会看到角色卡 JSON / 酒馆预设 JSON / 大表格 / 损坏 JSON 出现在世界书库里
- **根因**：`fastListOnly` 分支**只按 `.json` 后缀列出、不做 `isValidWorldbook` 校验**
  —— 正是 DF-18 记录过的「**绕过 `isValidWorldbook`**」同款坑，只是换了个形式
  （不 `return`，而是**根本不校验**）。更隐蔽的是 `wb:meta` 也不校验 → 诱饵还拿到了书名与词条数
- **修复关键洞察**：`scan_cache.json` 的 **`worldbook` 缓存里已经存了 `{ mtime, valid }`**（完整扫描时写入）
  ⇒ **不读文件也能知道有效性**：
  - **阶段 1**：`valid===false` 且 mtime 未变 → **直接剔除**（计入 `skipped`）；
    `valid===true` 才使用 `wbMeta` 缓存（**0 次读盘**）；未判定 → 暂收录并标 `metaPending`
  - **阶段 2（`wb:meta`）**：读文件时**顺带跑 `isValidWorldbook`** 并回写 `worldbook` 缓存，
    返回体加 `valid`；**无效文件不写 `wbMeta`**（不产生假书名/假词条数）
  - **渲染层**：阶段 2 后把 `valid===false` 的条目**从 `worldbooks` 移除**（含清 `activeWorldbook`）+ 日志报告
- **行为权衡（有意设计）**：

  | 场景 | 行为 |
  | --- | --- |
  | **首次打开**（无缓存） | 秒开先列出全部 `.json`（可能含诱饵）→ 阶段 2 后台**剔除**（约 1~2s 后消失） |
  | **二次打开**（有缓存） | 阶段 1 **精准列出**，诱饵**从不出现**，且 **0 次读盘** |

  ⇒ 严格优于修复前（修复前首次打开要 **151s** 白屏）。**「先快后准」比「先准后慢」体验好得多。**
- **教训**：**任何「为了性能跳过某一步」的优化，必须先确认那一步不是「正确性关卡」**。
  若确实不能跳过，就**找一个不读文件的替代信号**（本次用的是**缓存里的既有判定**）。
- **验证**：`scripts/probes/_probe-wb-valid-gate.mjs`（**9/9**，需**全新 profile** 才能测「首次」路径）：
  首次最终入库 **1001 = 磁盘有效数**、剔除 **80 = 磁盘无效数**、零漏收；
  二次阶段 1 **精准列出 1001**（诱饵从不出现）且 **47ms**；无渲染期错误

### 🐌 压测揭出的性能边界（PK-25，⬜ 未修，已落档）

- **现象**：内容级查重在 **5401 本 / 49.6GB** 库上**运行超过 25 分钟仍未完成**（CPU 持续满载，未死锁）
- **根因**：MinHash(96) + LSH(8 bands × 12 rows) 只做了**候选预过滤**，**桶内仍是朴素两两比较**（$O(\text{bucket}^2)$）。
  LSH 的设计假设是「**桶小、桶多**」，而本次压力库是**硬链接多轮放大**的产物 —— 5401 本**几乎全部同源**，
  大量项落进**同一批桶**（每桶数百~上千项）→ $5401^2/2 \approx 1.46\times10^7$ 对，
  单对还要跑 96 次整数比较的 `estimateSimilarity` → **亿级运算**
- **定性**：这是**压力库的构造特性**，**不是真实用户场景**（真实库「5000 本几乎完全相同」不成立）。
  但用户确实可能有一条「**批量复制后改名**」的历史库，所以仍值得留一条护栏
- **修复方向（待评估）**：① 桶内按签名前缀**二次分桶**；② 桶内**上限 + 抽样**（超限提示）；
  ③ 分片 `yield` 保证界面不卡（当前已不卡，仅耗时）；④ 进度条改显示「**已比对 X / Y 对**」而非只显示项数

---

## 🩹 v2.3.0 · 秒开回归第二处：世界书「列表态」字段缺失的消费者全面清理（PK-26，2026-09-22）

> 用户实测报出（原话）：「**对比功能崩溃了，进度条崩了，导出乱串，发现 0 组疑似重复，依旧从 0 开始依旧是 0**」
> ｜ 缺陷：PK-26（🔴 已修）｜ 详述：[`BUG-性能与大库.md` PK-26](docs/bugs/BUG-性能与大库.md)

### ✨ 用户可感知的变化

- **查重结果不再反向**：以前大库下同名查重会显示「触发词重合度 **0%（0 条）**」，
  用户据此会**误删掉正确的书**；现在给出真实重合度
- **世界书筛选恢复正常**：「1-15 条 / 15+ 条 / 空书」以前在大库下**恒为 0 本**，现在准确
- **复制 / 合并 / 导出世界书不再产出空书**：以前大库下复制出的副本、合并结果、导出文件可能**词条全丢**
- **世界书词条编辑不再崩溃**：以前点「➕ 新增词条」等操作会直接抛错、整个编辑器失效
- **世界书库统计不再全为 0**（词条总数）；**全库词条搜索不再恒空**
- **世界书改名、图标、图谱**在大库下行为一致

### 🧩 实现要点（内部）

- **根因（一个，四处症状）**：PK-23 秒开把列表态 `wb.data` 从「总是有」改成「可能没有」
  （`dataLoaded:false` + `data:null`），**但消费端没跟着改** —— 全项目约 40 处仍直接读 `wb.data.entries` / `wb.data.name`。
  **静默算出 0 比崩溃更坏**：用户看到「重合度 0%」会误删正确的书
- **修复（两轮）**：
  1. **源头补齐**：秒开阶段 1/2 给出轻量替代字段 `entryCount` / `wbName`；
     消费点统一改为「**优先轻量字段，需要正文时才 `ensureWorldbookLoaded`**」
  2. **穷举清理**：`grep` 全库 `wb.data` 逐处过筛，补掉第一轮漏掉的 **10 类**消费点 ——
     全库词条搜索调用点未跟上新签名（恒空）、库统计（全 0）、筛选器（恒 0）、复制/合并/导出（**空书**）、
     词条 IDE 写入口（**TypeError 崩溃**）、导入候选（空白）、差异比对图标、改名不生效、图谱与保存
- **⚠️ 教训（与 PK-24 是同一条）**：**改「列表态数据结构」时必须把所有读它的消费者一起改。**
  且「**按症状修永远不够**」—— 第一轮只改了用户报出的症状对应的几处，第二轮 `grep` 才发现还有 10 类漏网；
  凡「按需 / 懒加载」改造，**必须先 `grep` 出全部消费者再逐个决定**（改读轻量字段 / 显式懒加载 / 明确降级提示）
- **⚠️ 第三轮：修「第一轮修复本身引入的新风险」**（实测探针暴露）——
  同名查重逐本载入 1001 本正文时：① 逐本 `addLog` + 逐本 `triggerRef` → **千次侧栏重渲染**；
  ② 载入后**从不释放** → 6.97GB 常驻，**重演 PK-20 的 OOM**。
  修：新增 `{ batch: true }` 批量模式（不逐本刷日志 / 不逐本重渲染，读完统一刷新一次）
  - 新增 `releaseWorldbookBody()`（用后释放，仅释放扫描期已判 `heavy` 的书）。
  > **同一份代码库里同一个坑被踩了两次**：内容级查重早有「用后释放」，同名查重没有。
  > ⇒ 凡「按需载入正文」的批量流程，**必须同时有对应的释放动作**，否则等于把懒加载又改回常驻。
- **统计口径的取舍（有意设计）**：世界书库统计**不能**对全部书按需载入（5000 本全读会重演 PK-20 的 OOM）——
  词条总数走轻量 `entryCount`；Token / 常驻 / 触发词覆盖率只统计**已载入**的书，
  覆盖率分母改用**已载入词条数**（否则懒加载大库会显示假「0%」）

### 🔬 验证

- `npm test` → **471 pass / 0 fail**；`npm run build:web` 通过；`get_errors` 全清
- **真实启动冒烟**（隔离 profile + CDP 9370）：无渲染期错误、无 TDZ
- `scripts/probes/_probe-instant-regression.mjs`（s1000 / **1001 本**）：
  - 修复前：`_entryCount` 大量为 0、重合度 **0%**（反向结论）
  - 修复后：秒开态 `hasEntryCount` / `hasWbName` = **1001 / 1001**，
    `wbEntryCount()` 返回真实值（**397 / 1905 / 1905**），同名查重 **25 组**且 `_entryCount` 全为 **1905**、
    `_diffInfo` 为「⚠️ 词条内容完全重合」（**不再是反向的 0%**）；差异比对正确走世界书分支（不再误报「设定完全一致」）
- `scripts/probes/_probe-wb-stress-5k.mjs`（s5000 / **5401 个 .json = 有效 5001 + 诱饵 400**）：
  - ⚡ 阶段 1 **326ms**、元数据 **5001/5001**、秒开后堆 **19MB（0.5%）**
  - 完整扫描 **173.2s**、入库 **5001** / 跳过 **400**（零分歧）、扫描后堆 **345MB（8.2%）**
  - **★ 筛选「15+条」→ 命中 5001**（修复前恒为 **0**，即用户报的「依旧从 0 开始依旧是 0」）
  - 搜索「改写」**1976ms** / 命中 **800**；侧栏存活；渲染期错误 **0**
- `scripts/probes/_probe-pk26-release.mjs`（s1000 / **1001 本**，专项验证「用后释放」）：
  - 同名查重 **70.8s / 25 组**；已载入本数 **0 → 峰值 40 → 终值 1**（**证明逐本载入后确实释放，未累积**）
  - 堆（GC 后）**36MB → 40MB（+4MB）**；词条数抽样 **397 / 1905 / 1905**（真实值）；渲染期错误 **0**
  - ⚠️ 判据踩坑：最初写「查重后 `heavy && dataLoaded` 必须为 0」→ **恒失败 1 本**（扫描器按内联预算主动载入，属 PK-20 既有设计）；
    正确判据是看 **「峰值 → 终值」的回落**，而非「终值必须为 0」

---

> **v2.2.12 专项（2026-09-19）**：角色卡「插件」页签（卡内酒馆助手脚本可视化编辑）
>
> - CT-19 卡内面板全局库缺失修复 + Python 一键检查工具。规格：`docs/规格与计划/功能规格/角色卡插件页签-实现规格.md`。

---

> **v2.2.12 专项（2026-09-19）**：角色卡「插件」页签（卡内酒馆助手脚本可视化编辑）
>
> - CT-19 卡内面板全局库缺失修复 + Python 一键检查工具。规格：`docs/规格与计划/功能规格/角色卡插件页签-实现规格.md`。

---

> **🩹 v2.2.13（2026-09-21 发布）**：P1 打标三层漏斗开关 + P2 命令注册表 / 命令面板 / 菜单归位 + 全局资产库下线
>
> - 卡片自动分组（S1~S4 + 🤖 LLM 分辨）+ 「📁 分组」菜单 + 收纳规则易用性打磨 + 侧栏每页显示数量
> - 自动分组「重新扫描」引导修复（AR-38：未配置/未保存收纳规则时不再静默无反应，就地提示「先添加规则并保存」）。
> 文档：`docs/技术支持/世界书与卡片/方案-卡片自动分组.md` **v2.1**（规格：`docs/规格与计划/功能规格/卡片自动分组-实现规格.md`）。
> 规格：`docs/规格与计划/AI打标/打标三层开关-P1实现规格.md`｜方案：`docs/技术支持/插件与扩展/方案-界面重整与应用级扩展系统.md`（v1.2）

---

## 🩹 v2.2.13 · 附录：自动分组「重新扫描」引导修复（AR-38）

### ✨ 用户可感知的变化

- 自动分组弹窗「🔄 重新扫描」：**未配置/未保存收纳规则**时点击不再毫无反馈——就地提示
  「还没有启用中的收纳规则——请到『📋 收纳规则』添加规则（或载入推荐模板），并点『💾 保存规则』后再扫描；
  规则改动需要先保存才会参与扫描」；「预览与执行」空态文案跟随已保存规则状态；重开弹窗清除旧提示

### 🧩 实现要点（内部）

- `js/components/AutoGroupModal.vue`：`doScan` 前置检查 + 新增 computed `hasEnabledSavedProfiles`
  （与 `useAutoGroup.scanAutoGroup` 的 enabledCount 同口径）+ `scanHint` 状态（打开时清空）
- 定性：**引导缺失**而非功能故障（`scanAutoGroup` 无启用规则静默 `return null` 属既有设计）——
  修复落在「拦截必配提示」原则（AR-38，详见 `docs/bugs/BUG-架构与渲染.md`）

### 🔬 验证

- `npm test` → **403 pass / 0 fail**（35 个文件）；`python scripts/check.py` 全绿
- 生产构建 + 隔离 profile 真实入口链全链路断言：0 规则点击 → 提示条出现；临时加规则并保存 → 扫描出计划（「将移动 1」）；
  删除并保存复原 0 规则 → 空态回归；重开弹窗复查全绿；控制台零报错

---

## 🩹 v2.2.13 · 卡片自动分组 + 分组菜单 + 收纳规则易用性 + 侧栏分页（S1~S4 已落地）

### ✨ 用户可感知的变化

- **🗂️ 自动分组**：给分组配一条「收纳条件」（标签 / 名称包含 / 名称正则 / 有世界书 / 有正则脚本），
  一键把**未分类**卡片自动移进同名分组文件夹（不存在的自动创建）——**先预览、后执行、可回滚**
- 入口：侧边栏「📁 分组」行的 🗂️ 按钮；「标签」菜单 → 🧹 整理与清理 → 🗂️ 自动分组
- **一键载入推荐模板**（按真实库分组命名整理的 27 条：NTR / 纯爱 / 催眠 / 人外 / 调教 / 校园…）
- 安全默认：**已手动分组的卡一张不动**；执行前二次确认；卡片已被删/被移/分组被改名时不中断整批、单独列出

### 🧩 实现要点（内部）

- 判定层纯函数 `js/utils/autoGroup.js`（顺序 = 优先级；`extractCardTags` 单入口 + 大小写不敏感；非法正则只跳过该条）
- 执行/回滚编排 `js/composables/useAutoGroup.js`：**唯一移动原语 `moveCardToGroup`**（三类 path 派生键迁移），
  日志跨次合并 + **逆序回滚**、变动检测五状态（ok/already/missing/changed/ambiguous）
- 落盘：`app_config.json` 顶层 `autoGroupProfiles` / `autoGroupLastRun`（落盘与恢复两端归一化）
- 新增静态防线 `scripts/pychecks/auto_group_safety.py`（唯一原语 blocker + 判定层纯函数 warn）
- 新增卫生检查（`core_project.py`）：**js 源码无本机绝对路径**（防开发机路径随构建进入用户可见文案）
- 新增「🧹 清理空分组」（侧栏按钮 + 「标签」菜单命令，DF-16）：清 0 卡片的自定义/预设空组
  （含分组空文件夹，仅空目录；孤儿空目录不处理；预设记入 `removedDefaultKeys` 可恢复；清理后显式冲刷落盘）
- 自动分组新增 🤖 **LLM 判定层**（用户拍板口径）：规则行可填「判定标准」（留空 = 不参与）；
  「🤖 AI 分辨」只对未命中/冲突卡分批请求（会话缓存、默认 20 张/批、批次节流），
  建议带置信度与理由、**默认不勾选**，可一键勾选/取消；调用走既有统一 API 通道（无新通道）
- 打标过程透明化：启动打标自动打开「🏷️ 打标过程」窗口（应用内，不再弹系统框汇报），
  逐张实时展示 ①规则/②向量/③LLM 处理结果与管线开关状态；失败按类聚合
  （401/403 → “API 认证失败：请检查密钥”，429 → 限流，网络/超时 → 连接类）
- 修复：选中卡片后的「批量操作悬浮条」盖住打标/自动分组等弹窗（用户报「被挡住了看不见」，AR-35）——
  悬浮条调整为在弹窗之前渲染，任何弹窗自动盖住它（弹窗关闭后悬浮条恢复）
- 修复：打标进行中「🏷️ 打标过程」窗口被批量打标弹窗盖住（用户报只见「打标处理中」，不见过程窗，AR-36）——
  过程窗口层级提升到所有弹窗之上（z-[60]；原与其同层、且先渲染吃亏），打标全程实时可见，结束后保留可关闭
- **新增「📁 分组」菜单**（用户需求：分组命令集中）：新建 / 重命名 / 删除当前分组、自动分组（收纳规则）、
  批量修改分类分组、清理空分组 —— 全部集中到顶栏独立菜单（原「🏷️ 标签」菜单里的分组类条目已迁入）
- **自动分组易用性打磨**（用户反馈：不该让用户手写正则 / 手写 AI 词）：
  - 「标签（精确匹配）」「名称包含关键词」升级为**多值点选编辑器**：输入回车即生成一个词条，
    也可从「🏷️ 点选」面板一键加入（系统标签库 + 全库卡片标签，已加入的自动标亮，可连点多个）；
    多个词自动「任一命中」——常见多词场景**不再需要写正则**
  - 「🤖 判定标准」新增**「✨ 生成」一键起草**（按分组名与当前条件生成草稿，可再改）
  - 「名称正则」标注为**高级**（保留手写能力；提示只想匹配多个词时改用「名称包含关键词」）
  - 修复：新建收纳规则的默认目标分组不再默认选中「未分类」（无意义目标）
- 修复：新增菜单时 **key 数组漏接线会让下拉渲染成空白**（「分组」菜单踩到，热测试发现；AR-37）——
  命令注册表并行补上**渲染接线双向检查**（模板引用 / 注册表菜单必须与 key 数组接线一致，静态检查拦截）
- **侧栏每页显示数量**（用户需求）：角色卡 / 世界书 / 预设 / 插件 四个库统一分页——每页数量选择器
  共 11 档（15 / 25 / 35 / 45 / 55 / 65 / 75 / 85 / 95 / 105 / 115），**全库共享、改一处四库联动、重启保留**；
  世界书 / 预设 / 插件三个库补齐翻页条（此前仅角色卡库有分页）；切换每页数量时页码自动收回防空白页；
  翻页条统一样式为**单行紧凑、固定侧栏底部**（小箭头按钮，不再浮在卡片上/不再占两行）
- 文案修正：推荐模板「来源」不再显示开发机样本库路径（改中性描述）
- 新增端到端脚本 `scripts/tools/auto-group-test.mjs`（隔离库真实移动/回滚；`--prep` / `--cleanup`）

### 🔬 验证

- `npm test` → **402 pass / 0 fail**（35 个文件；本次新增 5 个文件 / 51 例：自动分组 20 + 模板 5 + 空组收集 6 + LLM 12 + 打标反馈 8）
- `python scripts/check.py` → **22 项：21 通过 / 1 提醒 / 0 失败**
- 隔离库端到端全绿（含「删除一张后回滚 → 已不存在单列」）
- **真实库热测**（生产构建 + 隔离 profile，**只读**）：推荐模板 27/27、预览 15/跳过 61/冲突 2、真实库零改写、无渲染层报错
- **真实软件全链路回归**（生产构建 + 真实卡库，AR-35/AR-36 复核）：
  勾选 → 悬浮条「AI 打标」→ 开始打标 → 过程窗口与打标弹窗同开时**恒在最上层**
  （z 层级 60>50 + elementFromPoint 命中断言）、过程窗关闭键直击可点、打标结束保留、
  打标期间弹窗全部按钮禁用（盖住它零操作损失）、清理后无残留、控制台零报错

---

## 🩹 v2.2.13 · 附录：卡片自动分组 v1.0 → v2.0 方案修订（设计留痕）

### 📄 卡片自动分组方案：v1.0 → v2.0（按评审意见修订）

- **「标签即分组」已被否决**，替代设计为「**声明式分组档案**」（**分组声明成员资格**，而非“规则产出分组”）——
  收纳规则**寄生在分组上**、不能凭空造分组 → **文件夹数量 ≡ 用户显式创建的分组数**，与标签体系解耦。
- 否决理由（**四条系统论证**，已写进文档留痕）：① LLM 层标签自由产出 → 文件夹数量**在原理上不可控**；
  ② 标签（多对多描述性）与分组（一对一互斥容器）**语义错配**；③ v1 的「标签优先级」解法把模式 A 逼进死角
  （用户要维护的有序清单**等价于一张「标签→分组」映射表**，那不如直接做规则表）；
  ④ 标签**可重算** vs 物理移动**不可逆** → 多批次打标后库变成「快照混合物」（数据漂移）。
- **判定语义全新、交互经验借鉴**：分组条件不照拄 `{name, regex, tag}`（两者**表面同构、语义相反**：
  打标可多命中叠加，分组必须唯一归位）；但可复用规则表 UI 形态与 `disabled` 清单式落盘（**零迁移**）。
- **回滚设计加强**（修 v1 两处缺陷）：日志改为**按卡名 + fromGroup 记**（v1 的 `oldPath` 在分组重命名后**全部失效**）；
  回滚**必须复用 `moveCardToGroup`**（同样是移动，涉及三类路径派生键迁移）；空分组被删后回滚需**重建**并提示；
  卡片已变动时**单独标记“无法自动回滚”**，不静默跳过、不中断整批。
- **字段定死**：判定层取标签**只走** `js/composables/useSearch.js:87` 的 `extractCardTags`
  （实测兼容 `item.tags` / `customTags` / `data.tags` 两种层级、数组与逗号串，**输出全小写**）；
  `author` 类型字段**未取证**，本期不放开。
- **实测更正**：内置打标规则 **38 条**（v1 与首轮评审均记为 “37 条”），仍分 4 组。
- 裁决表扩至 **Q1~Q9**（Q1 否决 A / Q3 改为“分组顺序即优先级”）；专项验收补至 **12 条**
  （回滚变动检测 / 空分组重建 / slim 库标签可读 / 大小写口径 / 布尔条件边界）；
  静态检查（“绕过原语”）的**适用范围明确覆盖回滚代码路径**。
- 文件：`docs/技术支持/世界书与卡片/方案-卡片自动分组.md`（**约 449 行**）

---

## 🩹 v2.2.13 · P1 打标三层漏斗开关（一）

### ✨ 用户可感知的变化

- **三层独立开关**：① 规则匹配 / ② 本地向量 / ③ LLM 兜底 可单独启停
  （入口：设置 → 🏷️ 打标与分类；打标弹窗顶部「执行管线」同步显示**本次执行计划**与**跳过原因**）
- **内置规则逐条开关**：38 条内置规则支持**单条 + 组级**（全开本组 / 全关本组）启停，**重启保留**
- **导入自动打标联动**：① 关闭时「导入时自动打标」自动失效（避免"开着却没反应"被当成 bug）
- 顺带修掉旧问题：**② 向量开关此前不持久化**（只存内存，重启回到默认）

### 🧩 实现要点（内部）

- **新增纯函数层** `js/utils/tagFunnel.js`：`DEFAULT_TAG_FUNNEL` / `normalizeTagFunnel` / `normalizeDisabledRules` /
  `isFunnelEmpty` / `resolveFunnelPlan` / `formatFunnelSummary` / `formatFunnelBadge`
  —— **UI（按钮可用性）与引擎（是否执行）共用同一个 `resolveFunnelPlan`**，避免"按钮说能跑、引擎却不跑"
- `cardLoader.compileAutoTagRules(customRules, disabledNames)` 新增第二参；**省略 = 与旧版逐位一致**
  （`cardLoader.js:236` 兜底导出保持单参数 → 老配置 / 老调用零迁移）；关闭清单**只作用于内置规则**，同名自定义规则仍生效
- `useAITools.startAITagging()` 三层**入口短路**（`plan.rule` / `plan.vector` / `plan.llm`），**层内逻辑一行未改**；
  三层全关 → 入口 `nativeAlert` + 弹窗按钮禁用（**双保险，不出现"静默 0 结果"**）
- `useLocalVector` 改为 `tagFunnel.vector` 的**双向别名**（读=开关、写=回写+落盘），AITagModal 既有绑定与 ctx 暴露零改动
- **清洗白名单解耦（防数据事故）**：`useTags` 的 keep 词表改用**完整规则集**（`App.vue` 的 `autoTagRulesAllForClean`）——
  否则用户关掉某规则后，该规则历史产出的标签会被判为"外来标签"并被**物理清除（不可逆）**；仅改注入源 1 处，`useTags.js` 零改动
- 落盘：`app_config.json` **顶层**新增 `tagFunnel`（默认 `rule:true / vector:false / llm:true`）与 `autoTagDisabledRules`
  （`useConfigPersistence` 收集 + 启动恢复走 `isRestoringConfig` 闸门；`vector` 默认关 = 与改动前行为一致，避免"重启后突然下载 120MB 模型"）
- **新增防线脚本** `scripts/pychecks/ctx_exposure.py` + 基线 `ctx_exposure_baseline.json`
  （AR-13：比对 `App.vue` 的状态定义与 `ctx` 暴露，**新增未暴露即拦下**；已自测：临时插入未暴露状态 → 精确报出并给出处理指引）

### 🔬 验证

- `npm test` → **321 pass / 0 fail**（基线 290 → 新增 31：`tagFunnel.test.mjs` + `autoTagRules.test.mjs` 共 29 例、
  `cleanForeignTags.test.mjs` 新增 2 例 H2 白名单解耦防线用例）
- `npm run build:web` → 通过（1.6~1.7s）；`python scripts/check.py --fast` → 通过 12 / 失败 0
  （含新增 ctx 暴露检查：150 个状态定义 / 15 项未暴露均在基线内，无新增回归）
- 隔离 profile 真实启动（`--user-data-dir=%TEMP%\jsk-p1-s2/s3/s4-smoke`）→ 无 `[Vue 错误]`、无 `crash.log`、Crashpad 无转储
- **CDP 端到端**（生产 `app://` 构建）：设置菜单「🏷️ 打标与分类」渲染 ✓；编辑菜单状态提示 `规则✓ 向量✗ AI✓` ✓；
  点击三层开关 → `规则✗ 向量✗ AI✗` + 全关警告 ✓；`app_config.json` 中 `tagFunnel` 三项 false **已落盘** ✓；
  **重启后仍为全 ✗**（恢复分支生效）✓
- 待人工目视（需先选卡才能打开弹窗）：三层全关时「开始打标」按钮禁用 + `🚫 管线已全关` 文案

### 📄 文档

- 规格：`docs/规格与计划/AI打标/打标三层开关-P1实现规格.md`（S1~S4 分步实施与 3 条硬验收）
- 方案：`docs/技术支持/插件与扩展/方案-界面重整与应用级扩展系统.md`（P1 设计 + 评审结论 + §八 变更风控）

---

## 🔧 v2.2.13 · P2 命令注册表与菜单归位（二）

### ✨ 用户可感知的变化

- **新增「🏷️ 标签(T)」顶级菜单**（2026-09-20 按用户要求）：把标签 / 打标类命令集中起来，分三组
  —— ☑️ 选择（全选所有卡片 / **反选**）、🏷️ 打标（AI 智能批量打标 / **批量加标签…** / 批量修改分类分组）、
  🧹 整理与清理（管理规则表 / 恢复内置规则全开 / 清理无效全局标签 / 清洗历史外来标签）
- **新增「⌘ 命令面板」（`Ctrl+Shift+P`）**：搜索并执行任意命令（全部命令可搜），纯键盘操作（↑↓ 选择 / Enter 执行 / Esc 关闭）
- **菜单按「用户任务」重新归位**（旧位置保留一行「已移动到…」提示，一个版本后移除）：
  - 顶部菜单「窗口(W)」→ **「视图(V)」**（名称与内容相符：只放 8 个视图开关）
  - 新增 **「帮助(H)」** 菜单：检查应用更新（原先藏在「设置」里）
  - **按稳定性把菜单拆开**（2026-09-20 按用户要求：实验菜单不混放稳定工具）：
    · 新增 **🧰 工具**：命令面板 / 清理无效全局标签 / 同名查重 / 版本查重 / 清洗历史外来标签；
    · 新增 **🔧 维护**：历史快照 / 回收站 / 全局回收站 / 清理全部快照 / 清理孤儿快照
      （**菜单项名称改为纯中文**：不再夹 `.bak` / `.trash` / `jsTavern_Trash` 等英文）；
    · 「🧪 实验与工具」→ **🧪 实验**：只留早期 / 不稳定功能（全盘打捞卡片、本地 AI 对话测卡）；
    · **外观只在「设置 → 🎨 外观与字号」**（视图菜单里的重复组已取消；工具栏「主题」快捷按钮保留）。
  - 「文件」菜单新增 **💾 备份配置**（与工具栏「备份配置」同一命令）；新增 **📂 打开预设目录...**
    （该功能早已存在于侧边栏预设视图，只是顶部菜单一直没入口）；
    工具栏去掉与「文件」菜单重复的「📂 打开本地库」「🌐 链接导入」
- **快捷键统一收口**：`Ctrl+O / Ctrl+I / Ctrl+S / Ctrl+Shift+P` 由注册表分发
  （「物理保存修改」在卡内插件页签打开时仍自动路由到插件保存 —— 行为不变，但不再是手写特判）

### 🧩 实现要点（内部）

- **新增** `js/utils/commandRegistry.js`：注册表单一真相源（`register / list / listByMenu / findShortcut / execute / getProblems`）
  - **id 重复 / 快捷键冲突 → 后注册者拒绝并记录**（绑不静默覆盖）；`shortcut` 保留原始大小写（菜单显示 `Ctrl+O`），`shortcutKey` 为归一化匹配键
  - `when` 条件 v1 只支持单值相等比较（`appMode == 'worldbooks'`），**语法不认识时放行**（宁可多显示，不可静默藏命令）
  - `menu` 支持**数组** = 同一命令多菜单镜像入口（评审 2-2 要求）；`sectionTitle` 支持菜单分组小标题
- **新增** `js/composables/useCommands.js`：50 条内置命令声明（菜单 / 工具栏 / 命令面板 / 快捷键同源）
- **新增** `js/components/CommandPaletteModal.vue`（模糊搜索 + ↑↓/Enter/Esc + 分组展示）、
  `js/components/CommandMenuItem.vue`（菜单项 / 工具栏两种形态，含 ✓、badge、禁用态）
- `HeaderBar.vue`：文件 / 编辑 / 标签 / 推送 / 视图 / 工具 / 帮助 **7 个菜单由注册表渲染**；
  设置菜单因「命令 + 开关/滑块/子菜单」交错结构保持手写渲染，但**数据源同样走注册表**（`runCommand('settings.xxx')`）
- `App.vue` keydown：全局快捷键先查注册表（`findShortcut`），**命中即分发并 return**；未注册的按键才走既有分支
  （`saveCurrentAssetSmart()` 统一“卡内插件页签打开时 Ctrl+S 走插件保存”的旧特判）

### 🧭 影响半径清单（§八 8.7-1：每个提交必附）

### 🧭 影响半径清单（§八 8.7-1：每个提交必附）

| 我改了谁 | 谁依赖我 | 怎么验 |
| --- | --- | --- |
| `js/utils/commandRegistry.js`（新增） | `useCommands.js`、`HeaderBar.vue`、`CommandPaletteModal.vue`、`App.vue` keydown | `npm test`（`commandRegistry.test.mjs` 30 例）+ `pychecks/command_registry.py` + CDP 面板计数 50 |
| `js/composables/useCommands.js`（新增，50 条命令 / 8 个菜单键） | HeaderBar 各菜单的 `v-for` 渲染、工具栏手写按钮的 `runCommand`、命令面板 | CDP 菜单项数 `8/4/9/2/14/16/12/1` + 面板 50 条 + pycheck「引用存在」 |
| `js/components/HeaderBar.vue`（菜单 / 设置菜单 / 工具栏三区块） | 用户交互（含旧位置迁移提示） | 隔离 profile 冒烟 + CDP DOM 断言 + **截图对照**（抓到了 AR-32/AR-33） |
| `js/components/CommandPaletteModal.vue`（新增） | 全局快捷键 `Ctrl+Shift+P` | CDP：打开 / 搜索过滤 / Enter 执行并关闭 / Esc 关闭（注：`fade` 过渡期内元素仍在 DOM，断言需轮询等待） |
| `js/components/CommandMenuItem.vue`（新增） | 菜单与命令面板共用 | 两种形态均渲染（菜单项带 ✓ / badge / 禁用态） |
| `js/components/App.vue`：keydown 分发、`saveCurrentAssetSmart`、`selectInvertCards`、新增 ctx 字段 | 全局快捷键；HeaderBar 及其它子组件 | `ctx_exposure.py`（157 个定义无新增未暴露）+ 冒烟无 `[Vue 错误]` |
| **`App.vue` 的 `const ctx = {...}` / `provide` 相邻结构** | **`ctx_exposure.py` 自身（AR-31）** | 该项检查必须 ✅ —— 一旦报「未解析到结构」即防线宕机，按 AR-31 处理 |

### 🔬 验证

- `npm test` → **351 pass / 0 fail**（P2 新增 `commandRegistry.test.mjs` 30 例：含多菜单/分组标题/独立排序）
- `npm run build:web` → 通过；`python scripts/check.py` → 通过 17 / 失败 0（全量）
- **CDP 端到端**（`app://` 真实构建）：`Ctrl+Shift+P` 打开面板并列出 **50 条命令** ✓；搜索过滤（含无匹配 0 条）✓；
  Enter 执行并关闭 ✓；Esc 关闭 ✓；菜单结构 `文件8 / 编辑4 / 标签9 / 推送2 / 视图14 / 设置16 / 工具12 / 帮助1` ✓；
  分组标题多处渲染正确（含「标签」菜单三分组）✓；旧位置迁移提示 ✓；工具栏去重（删 2 按钮）✓；
  **镜像入口同源**：设置菜单里点「界面字号 +1」立即生效 ✓；点「明亮白昼」→ 主题全局切换 ✓（工具栏主题按钮同步）
- 隔离 profile 真实启动 ×3 → 无 `[Vue 错误]`、无 `crash.log`、Crashpad 无转储
- **新增防线脚本** `scripts/pychecks/command_registry.py`：静态校验「命令 id 唯一 / 快捷键不冲突 / `runCommand` 与菜单键引用存在」，
  已自测（临时插入重复 id 与重复快捷键 → 精确报出；「最后一个命令块无尾逗号」「注释里的示例 id」两种假阳性已修）

### 🐟 实施期发现并修掉的一个「防线失效」缺陷（AR-31）

- 把命令注册块插到 `const ctx = {...}` 与 `provide('appCtx', ctx)` **之间**，导致 `ctx_exposure.py`（AR-13 防线）
  正则失配、**降级为提醒**（等于防线静默宕机）。已把注册块移到 `provide` **之后**，
  并在该处留下「这两句必须保持紧邻」的注释。检查恢复：157 个状态定义 / 15 项未暴露均在基线内 ✓
- 且 `ctx_exposure.py` 已强化：结构失配时**由提醒升为失败并直接指出中间插了什么**（防再犯机器化）
- 详见 `docs/bugs/BUG-架构与渲染.md` AR-31（含防再犯条目）

### 🐞 实施期发现的另两个缺陷（AR-32 / AR-33）

- **AR-32（静默 undefined）**：`dedupeTargetLabel` / `funnelBadge` / `funnelEmpty` 只定义在 `HeaderBar` 内部、
  从未进 ctx → 菜单直接显示「同名查重与版本清理（undefined）」，打标状态后缀则被 `safeCall` 吞掉而**无声消失**。
  已在 `App.vue` 定义并暴露这三个 computed，`HeaderBar` 改为复用同一份；
  并把「命令引用的 ctx 字段存在」固化为 `command_registry.py` 的**第二项检查**（现为「48 个引用全部存在」✓）。
- **AR-33（菜单排序错乱）**：`listByMenu()` 当时**复用了 `list()` 的顺序**（按 `menus[0]` 排），
  导致多菜单命令在**非主菜单**里按“主菜单名”落位 —— 新建「标签」菜单时「反选」「批量加标签」被甩到末尾、
  分组标题重复。已改为**按本菜单 section/order 独立排序**（不再需要“调 `menus[0]`”这类绕过手法），
  并补 2 条回归单测。两次都是靠 **§八 8.5 的「截图对照」防线**发现的。
- 三条缺陷均已在 `docs/bugs/` 登记（含防再犯）。

### 🧭 影响半径清单（§八 8.7-1：每个提交必附）

| 我改了谁 | 谁依赖我 | 怎么验 |
| --- | --- | --- |
| `js/utils/commandRegistry.js`（新增） | `useCommands.js`、`HeaderBar.vue`、`CommandPaletteModal.vue`、`App.vue` keydown | `npm test`（`commandRegistry.test.mjs` 30 例）+ `pychecks/command_registry.py` + CDP 面板计数 50 |
| `js/composables/useCommands.js`（新增，50 条命令 / 8 个菜单键） | HeaderBar 各菜单的 `v-for` 渲染、工具栏手写按钮的 `runCommand`、命令面板 | CDP 菜单项数 `8/4/9/2/14/16/12/1` + 面板 50 条 + pycheck「引用存在」 |
| `js/components/HeaderBar.vue`（菜单 / 设置菜单 / 工具栏三区块） | 用户交互（含旧位置迁移提示） | 隔离 profile 冒烟 + CDP DOM 断言 + **截图对照**（抓到了 AR-32/AR-33） |
| `js/components/CommandPaletteModal.vue`（新增） | 全局快捷键 `Ctrl+Shift+P` | CDP：打开 / 搜索过滤 / Enter 执行并关闭 / Esc 关闭（注：`fade` 过渡期内元素仍在 DOM，断言需轮询等待） |
| `js/components/CommandMenuItem.vue`（新增） | 菜单与命令面板共用 | 两种形态均渲染（菜单项带 ✓ / badge / 禁用态） |
| `js/components/App.vue`：keydown 分发、`saveCurrentAssetSmart`、`selectInvertCards`、新增 ctx 字段 | 全局快捷键；HeaderBar 及其它子组件 | `ctx_exposure.py`（157 个定义无新增未暴露）+ 冒烟无 `[Vue 错误]` |
| **`App.vue` 的 `const ctx = {...}` / `provide` 相邻结构** | **`ctx_exposure.py` 自身（AR-31）** | 该项检查必须 ✅ —— 一旦报「未解析到结构」即防线宕机，按 AR-31 处理 |

### 📄 文档

- 方案：`docs/技术支持/插件与扩展/方案-界面重整与应用级扩展系统.md`（P2 实施进度 + 偏离清单 + 新缺陷记录见 §十二；P2-2 表末“菜单入口补齐”项已按用户澄清修正口径）
- 缺陷：`docs/bugs/BUG-架构与渲染.md` AR-31 / AR-32 / AR-33
- **对外迁移对照表**：`RELEASE_NOTES.md` 顶部 v2.2.13 段

### 修复：顶部菜单「点击命令后不关闭」（AR-34）

- **现象**：菜单展开后点里面的命令，命令执行了但**菜单仍然开着**，必须手动把鼠标移开；
  命令会弹窗时（如「管理规则表」）菜单与弹窗**叠在一起**，看起来像卡死。
- **根因**：菜单面板原用纯 CSS `hidden group-hover:flex` 驱动 —— `:hover` 由鼠标位置决定，
  **点击不会改变它**，代码里没有任何「点击后关闭」的通道。
- **修复**：菜单显示改为 **JS 状态控制**：
  · `HeaderBar.vue` 新增 `menuOpen` 状态，9 个菜单容器改 `@mouseenter` / `@mouseleave`，
    面板改 `:class="menuOpen === key ? 'flex' : 'hidden'"`；
  · 菜单项（`CommandMenuItem`）**已有**的 `@executed` 事件 → `closeMenus()`，
    **只在实际执行了命令时关**（点禁用项不关，符合预期）；
  · 手写按钮走的 `runCommand()` 内部也调 `closeMenus()` —— 一行覆盖设置菜单里的全部手写入口；
  · 菜单按钮顺带加 `@click`，鼠标未移开时也能重新打开。
- **验证**：集成浏览器**真实鼠标** hover + 点击 → 面板立即关闭 ✓；点菜单按钮可重新打开 ✓；
  弹窗类命令（管理规则表）→ 菜单关闭 + 弹窗正常打开、不再重叠 ✓；
  Electron 干净启动**无 Vue 警告** ✓、9 个面板初始均 `hidden` ✓。
- **检出方式（写下来防再踩）**：CDP 的 `element.click()` **不改变 `:hover`**，
  所以脚本断言永远测不出这个缺陷 —— 涉及 hover / 鼠标位置的交互必须用**真实鼠标**（集成浏览器 / 人工）验证。

### 菜单结构再调整（2026-09-20，按用户决定）

- **「编辑」菜单并入「标签」菜单（编辑菜单整体取消）**：原编辑菜单 4 项中，
  「AI 打标 / 批量改分类 / 全选」与标签菜单**重复**（已从编辑菜单删除），
  「批量选择模式」一并移入标签菜单的「☑️ 选择」组；标签菜单底部留一行「已从编辑菜单并入本菜单」提示（一个版本后移除）。
- **快捷字母补齐**：`🧰 工具(G)` / `🔧 维护(W)` / `🧪 实验(L)` —— 与文件(F) / 标签(T) / 推送(P) / 视图(V) / 设置(S) / 帮助(H) 格式一致。
- **「反选」标题去掉括号说明**（原标题「反选（未选→选 / 已选→取消）」影响美观），说明移入悬停提示。
- **验证**：菜单 10 → **9 个**；标签菜单 10 项；`check.py` 命令项通过（49 条命令 / **10 个菜单键** / 13 处引用）；
  CDP 断言标签菜单分组标题 = ☑️ 选择 / 🏷️ 打标 / 🧹 整理与清理；热模式（Vite HMR）下自动生效，无需重新构建。

### 全局资产库下线（2026-09-20，按用户决定）

- **动机**：该功能处于尴尬位置 —— 与侧边栏「世界书库 / 预设」及卡内世界书编辑重叠，且只做只读浏览；
  用户决定**先关闭**，后续改为以「扩展」形式重新提供（扩展化已暂缓，见上方「后续」段）。
- **处理（注释化，可恢复，未删任何文件）**：
  · 工具栏入口 → `HeaderBar.vue` 注释掉按钮，原位置留一行灰色提示「全局资产库已下线」（一个版本后移除）；
  · 命令 `toolbar.globalAssets` → `useCommands.js` 整块注释；
  · 弹窗渲染 + 组件导入/注册 → `App.vue` 注释掉；
    **保留** `showGlobalAssetModal` / `globalAssetTab` 状态与 ctx 暴露（ref 被 ctx 引用），
    且 `globalAllWorldbooks` / `globalAllRegexScripts` 仍被「全库词条搜索」共用，不能一并注释。
  · `GlobalAssetModal.vue` 文件保留；三处注释均写了恢复步骤（搜 `⛔`）。
- **验证**：命令面板 50 → **49 条**（搜“资产库”无结果）；工具栏按钮消失、仅留提示；
  `check.py --fast` 通过；冒烟无 `[Vue 错误]`、无 `crash.log`。
- **顺手修掉一个检查缺陷**：`pychecks/command_registry.py` 原先只剥离 `//` / `*` / `/*` 注释，
  不认识 `<!-- -->` 注释块 → 把注释掉的按钮当成“引用未注册命令”**误报**。
  已支持 HTML / Vue 注释（含行内片段），以后注释代码不会再假报。

### 后续：应用级扩展系统（P5 / P3 / P4）暂缓

- 用户 2026-09-20 决定：**先专注当前功能与稳定性，扩展化转后续**（设计已评审完毕，不需要重做）；
- 已完成的前置：**P2 命令注册表**正是扩展贡献点的挂载目标（前置 1 已就绪）；
- 存档位置：[`docs/规格与计划/计划与记录/后续升级计划.md`](docs/规格与计划/计划与记录/后续升级计划.md) 第四节（实测难度基线 + 重启前置清单）
  - 方案 §六 P5 设计 / §四 P3 / §五 P4 / §12.4 难度评估；
- 术语：统一叫「**扩展**」，「插件」只指卡内酒馆助手脚本。

---

## 🔧🚀 v2.2.12 卡内插件页签 + CT-19 面板全局库修复

### 🧩 角色卡「插件」页签（卡内酒馆插件可视化编辑）

- **入口**：`EditorPanel.vue` 新增 `currentTab === 'plugins'`（徽标 = 卡内脚本条数；`viewOptions.showPlugins` 可关，顶部视图菜单可切换）
- **数据层** `js/utils/cardPlugins.js`（纯函数，可单测）：`harvestCardPlugins` / `resolveScriptContainer` /
  `resolveVariablesContainer` / `buildScriptItem` / `writeScriptField` / `createScriptEntry`
  - 兼容实测三种真实形态（76 张卡扫描统计）：`extensions.tavern_helper.scripts`（25 张，主流）、
    **键值对数组形态** `[["scripts",[…]]]`（同一字段的另一种导出）、旧版 `TavernHelper_scripts`（`value` 包装）；
  - **容器存在即出分组**（空容器也出，不再「明明有脚本却显示没有」）；形态异常只报 `shapeWarning`、**不改造数据**；
  - 新增条目跟随既有形态（旧版容器继续写 `value` 包装），不破坏卡片结构；编辑落在原对象上（`item.host`）。
- **交互层** `js/composables/useCardPlugins.js` + `js/components/CardPluginModal.vue`
  - 展开 = 内嵌 `CodeEditor.vue`（CodeMirror：高亮 / 行号 / 查找替换 / ✨ 格式化）；⛶ 放大 = 全屏弹窗（同一组件，Esc 关闭）；
  - 正文编辑 **400ms 防抖**，收起 / 关弹窗立即 flush（避免逐键失效该卡 Token 缓存）；
  - 脚本「行数」**惰性计算**：最重卡（脚本正文 ~2MB）单次解析 **0.95ms → 0.012ms**（全库均值 0.023 → 0.003ms）——
    解析函数在每次 `refreshCardData()`（如描述框逐键输入）都会重跑，惰性后不再白花；
  - 只读 JSON 文本 `WeakMap` 凝 stringify + 缓存（变量树可能上万行）；切卡清空展开态。
  - **弹窗必须在 `App.vue` 顶层**：项目全局样式给 `.border*` 加了 `transform: translateZ(0)`，
    带该类的祖先会成为 `fixed` 的包含块，页签内 `fixed inset-0` 会跑偏。
- **测试**：`test/cardPlugins.test.mjs`（11 例，形态兼容）+ `test/cardPluginsPanel.test.mjs`（10 例：编辑/新增/删除/展开，
  删除链路因 Electron 原生确认框无法自动化而固定在这里）。
- **规格**：`docs/规格与计划/功能规格/角色卡插件页签-实现规格.md`

### 🔴 CT-19 ｜ 卡内 HTML 面板缺 jQuery/Vue 全局库 → `$ is not defined`（CT-13 修复漏分支）

- **现象**：`MC_lite` 卡面板在测卡区空白；控制台 3 条 `Uncaught ReferenceError: $ is not defined`（来源 `__jsk_seg__` 文档）
- **根因**：`buildHtmlSrcdoc()` 按 4 种文档形状分别补壳，只有前两种拼了 `vendorTags`
  （`app://index.html/vendor/chat-host.js`）—— **「仅 `<body>`」与「纯片段」两个回退分支漏了它**，
  桥接在、全局库不在 → 模板顶层 `$` 直接 `ReferenceError`
- **修复**：两个回退分支补 `vendorTags`（各 1 行）；`test/chatRender.test.mjs` 新增 2 例
  （非空 vendor × 4 种形状必须都带上 + vendor 要早于模板脚本；空 vendor 不得凭空插入）
- **验证**：`npm test` 290 例全绿；真实卡冒烟 `$ is not defined` **3 条 → 0 条**，且卡内面板应用**真的启动**
  （日志 `[GameLayout] MClite布局已加载` / `[App] MC房子应用已挂载` / `[MvuStore] …使用模拟数据`）；
  合成自检卡面板自报 `{ jQuery: true, Vue: true, zod: true }`
- **防再犯**：多分支生成同一类文档时，「公共注入」必须每个分支都带（已用参数化测试锁住 4 种形状）

### 🧪 开发工具（不进安装包）

- **Python 一键检查**：`scripts/check.py`（运行器）+ `scripts/checkkit.py`（框架）+ `scripts/pychecks/`（内置 12 条 + 声明式 2 条）
- 覆盖：语法（Node/Python/JSON）、单测、构建、文档相对链接、文档脚本登记、版本号一致性、
  **对外文件禁词（只扫 RELEASE_NOTES 最新段）**、仓库卫生（缓存/临时文件）、探针脚本语法、preload 暴露面
- 用法：`--fast / --only / --skip / --changed / --strict / --json / --list / --new / --ascii`；退出码 0/1/2
- **卡内插件端到端**：`scripts/tools/card-plugins-test.mjs`（黑盒 DOM：页签存在 / 面板渲染 / 徽标与条目数一致 /
  展开内嵌编辑器 / ⛶ 全屏放大与 Esc / 只读分组 / 无渲染层报错；可选 `TEST_ADD=1` 验「空容器卡一键新建」，仅改内存不落盘）
- **卡内插件离线探针**：`scripts/probes/_probe-card-plugins.mjs "<库根>" [--perf]` —— 容器形态统计（路径 × 卡数 × 样例 + 脚本字段组合）
  与解析开销（实测 76 张库：主流形态 14 / 键值对数组 11 / 旧版 4；最重卡 0.010ms、均值 0.003ms）

### 📄 文档

- 新规格：`docs/规格与计划/功能规格/角色卡插件页签-实现规格.md`（含 76 张卡实测表、踩坑、CDP 验收记录）
- `docs/bugs/`：CT-19 完整条目 + 索引（CT 19 条）；`docs/技术支持/README.md` 登记新工具脚本
- 修正交接文档版本号与测试规模（START-HERE / AI交接指导 / docs/README）

### 🔬 验证

- `npm test` → **290/290**（27 个测试文件，新增 2 个文件 / 23 例）
- `node scripts/release-check.mjs` → 无阻塞项；`python scripts/check.py` → 14 项（通过 11 / 提醒 3 / 失败 0）
- `npm run build:web` 成功；隔离 profile 真实启动逐项验证：
  卡内插件页签（`BeiPaiDaoMu` 2 条脚本 / `Kora` 旧版结构 / 双臀洗浴空容器可新建）、
  测卡面板启动、卡片 8 个页签、全屏放大 + 改名写回 —— 均正常，无 `[Vue 错误]`、`crash.log` 无新增，真实卡库零文件被改写

---

> **v2.2.11 专项（2026-09-19）**：测卡记忆 v4.1 桌面移植（对齐移动版 v1.10.26 两轮评审定案）
>
> - CT-17/CT-18 逐条删除入口补齐。规格：`docs/规格与计划/测卡工作区/桌面版测卡记忆v4.1-实现规格.md`。

---

## 🚀 v2.2.11 测卡记忆 v4.1 + 逐条删除

### 🧠 记忆引擎 v4.1（对齐移动版 v4.1 评审定案，D1/D2/D3/D4/I2/I4/I5/R1/R2）

- **D1 卡级分桶**：`main/memoryStore.js` 数据形态 `v:1 → v:2`，条目新增
  `cardPath / confirmed / updatedAt`；`list/search` 支持 `cardName`（携带 cardPath）强制按卡过滤
  —— **换卡 = 换记忆**，修掉「重名卡串记忆、改名后记忆丢失」的结构性缺陷。读入旧文件自动回填默认字段（遗留桶），首次落盘即 v2
- **D4 同 key 覆盖**：fact 同 `(key, cardPath)` → UPDATE content（保留首次 `ts`、刷新
  `updatedAt`），不再无限累积重复事实；单卡 fact 上限 50，超出按 `updatedAt ASC` 删最旧（移动版 §7.1 定案：保护被频繁覆盖的新值）
- **D2 检索治理**：停用词表 + 有效词 <2 → 降级「本卡最近 N 条（updatedAt DESC）」；排序基准从
  `ts` 改 `updatedAt`（覆盖后不回退旧序）
- **D3 事实规则收紧**：新文件 `js/composables/chat/memoryRules.js`（纯函数单一事实源）——
  排除疑问句/否定假设/引用；空泛键跳过（「我的想法是…/我在思考…」不再产生垃圾 fact）；
  值截断 30/80（显式指示词 80）；位置规则排除认知活动动词
- **I2/I4/I5 注入治理**：条数（默认 20→8）+ token 预算（默认 200 / 硬上限 400）双约束逐步收窄；
  注入格式默认 XML（`<memory><user_profile>…`，含转义，截断先于转义），可切回 markdown 表格；
  `buildMemoryContext` 返回 `{ text, meta }`（meta = 注入条数/卡路径/是否降级/估算 token，灰度关时 null）
- **R1/R2 记录准确度**：user 记**原始输入**（宏/正则改写前的 text，不再被 processedText 污染）；
  assistant 记录返回 id 存 `lastAssistantMemId`，**翻页时 updateMemory 回写实际选中候选**
  （update 而非 remove+add，防重复；仅最后一条 assistant 生效）
- **D1a 路径钩子**：`useCardGroups` 重命名分组（目录前缀）/移动单卡两处接 `migrateMemoryCard`
  （冲突规则：目标优先删源，移动版 §7.2 定案）；`useCardCrud` 删卡两处接 `clearMemoryByCard`
- **一次性迁移**：启动索引建完后跑 `migrateMemoryToV2`（显示名唯一匹配 → 绑定 path；
  同名多卡/无匹配 → 遗留桶不丢数据；幂等可重跑；`memoryV2Migrated` 会话闸门）
- **新 IPC 4 条**：`memory:confirm / memory:migrateData / memory:migrateCard / memory:clearByCard`（preload + chatBridge 桩同步）

### 🗑 CT-17 ｜ 记忆「无法删除」—— 逐条删除入口根本不存在

- **排查结论**：`memory:remove` IPC 链路一直是通的且有单测；坏在 UI —— `removeMemory()`
  自 v2.2.7 落地以来**从未被任何组件调用**，用户看到的「记忆表」只在发给 AI 的提示词文本里
- **修复**：侧栏「设置」分区新增**记忆查看器**：列表（键：值/摘要/消息）+ 每行 🗑 逐条删除
  （删后统计与列表同步刷新）；「只看本卡 / 全部」切换（card 模式按 cardPath 过滤）；
  遗留桶提示（`stats().orphans` > 0 时显示「N 条未归属任何卡的旧记忆」）

### 🗑 CT-18 ｜ 测卡聊天记录无法逐条删除

- **修复**：引擎新增 `deleteMessage(i)`（splice 后立即落盘；assistant 多候选整条删；
  删空重载开场白）；每条消息气泡下加 🗑 按钮（发送中禁用），模板经本地包装函数转发
  （规避 CT-14/15 同源的 `ctx.*` 模板坑）；ctx 两处暴露 `chatDeleteMessage`
- **「重新生成」说明**：assistant 已具备候选级重生成（＋追加 / ↻ 整组重写 / ↳续写），未重复添加

### 🔬 验证

- `npm test` **267/267**（基线 259 + memoryStore 新增 8 例：v2 回填 / D4 覆盖保留 ts / 卡隔离 /
  单卡上限按 updatedAt 删 / migrateData 幂等与遗留桶 / migrateCard 四况 / clearByCard / confirm）
- `npm run build:web` 通过；`get_errors` 12 文件无错
- **生产构建热测试**（隔离 profile + CDP）：记忆 IPC 全链路 8 步全绿
  （add → 按卡 list → stats(orphans) → remove → 复查 → D1 同 key 异卡互不覆盖 → D4 覆盖 →
  migrateCard 跟随 → clearByCard 清理）；应用挂载正常、渲染层错误 0、`crash.log` 无新增
- D3 规则 Node 直测：误吞反例（「我在思考…」「我的想法是…」）返回空；正常提取（我叫/今年）命中；疑问/假设排除
- 测试坑：旧「去重合并」用例用 fact+同 key 造数据，D4 语义下会走覆盖 → 改用 message 类型；
  migrateData 用例同 key 两条也会被 D4 合并 → 用不同 key 造

### 🧾 本次版本动作

- `package.json` / `package-lock.json`：`2.2.10` → `2.2.11`
- 文档三件套 + `docs/bugs/`（CT-17/18）+ 规格（`桌面版测卡记忆v4.1-实现规格.md`）
- 新增热测试脚本 `scripts/tools/_heat-v41.mjs` / `_heat-v41-ui.mjs`

---

> **v2.2.10 专项（2026-09-14）**：把 v2.2.9 修订版的全部内容（PK-17 / CT-16 / 界面瘦身）**换成新版本号重新发布**。
> 原因：v2.2.9 已于同日对外发布且标为 Latest，而 OTA **按版本号比较** —— 已装旧 2.2.9 的客户端
> 对同号重发不会收到更新提示（只能手动重装）。开 2.2.10 可让这批用户走正常 OTA 通道。
> 代码内容与 v2.2.9 修订版（提交 `2140248`）**完全一致**，仅版本号与文档版本段不同。

---

## 🚀 v2.2.10 重发（覆盖已装 2.2.9 的用户）

### 📦 内容（与 v2.2.9 修订版逐字相同，详见下方「v2.2.9（二）」）

- **PK-17**：瘦身卡 PNG 正文回读真正生效（未知 `size` 分支取 `FileHandle.read` 的 `.bytesRead`，不再抛错被吞）
- **CT-16**：卡内面板反引号残留（围栏白名单补 `!doctype`）
- **UI**：设置菜单收拢为 4 行 + 三个二级子菜单；侧边栏四入口改不等宽双列 + 计数徽标（`≥1万` 显示 `x.x万`）+ 容器查询窄宽度降级

### 🧾 本次版本动作

- `package.json` / `package-lock.json`：`2.2.9` → `2.2.10`
- `README.md`：下载链接与产物名同步为 `2.2.10`
- `RELEASE_NOTES.md`：新增 v2.2.10 对外段（内容与 v2.2.9 修订版一致，按「新版本首次发布」措辞重写）
- 标签：新增 `v2.2.10`；`v2.2.9` 标签保留指向修订提交 `2140248`（不动历史）

### ⚠️ 教训（写在这里防重犯）

- **同号重发只能靠手动重装触达已装用户**；要让 OTA 覆盖全部用户，必须升版本号 ——
  这与 [`docs/发布/规范与流程/一条龙-发布流程.md`](docs/发布/规范与流程/一条龙-发布流程.md) §8「发布后回滚/修正要开新版本」一致。
- 同号重发时标签必须 **强推** 到新提交（`git tag -f` + `git push -f <tag>`），否则 tag 与 Release 内容脱节。

---

> **v2.2.9 专项（2026-09-14）**：大库「切后台打不开卡 + 连点卡卡顿」三连修复（PK-14/15/16）。
> 用户在 1 万卡库（11,188 张）实测复现：隐藏窗口再恢复后点击 PNG 角色卡弹「读取卡片正文失败」；
> 修好后又暴露连点角色卡的持续卡顿与启动期双轮索引重建。
> 缺陷与根因清单见 `docs/bugs/BUG-性能与大库.md`（PK-14 ~ PK-16）。
>
> **v2.2.9 二次修订（同日）**：用户复测发现上一轮补丁**未真正生效**（PK-17：`FileHandle.read` 返回对象被当数字比较，抛错被 catch 吞掉 → 仍恒返 null），
> 连同上轮遗留的测卡面板反引号残留（CT-16）与两处界面拥挤（设置菜单过长 / 侧边栏四入口被裁）一并处理，同号重发。
> 缺陷清单追加 PK-17、CT-16。

---

## 🚀 v2.2.9（一）大库瘦身回读与响应式触发链三修

> 背景：PK-14 修复后用户复测（11,188 张卡 / 加载约 20~30s）确认「切后台打不开卡」已消失，
> 但连点几张卡出现明显卡顿；启动日志又暴露瘦身后第二轮全库索引重建。三个缺陷同属一条
> 「shallowRef + triggerRef → 全库重建」响应式触发链，逐一除根。

### 🔴 修复 1（PK-14）：瘦身卡 PNG 正文回读 100% 失败 → 切后台后点卡弹「读取卡片正文失败」

- **根因**：回读路径写死 `size: 0`，主进程 `readPngEmbeddedFromFile` 首行 `!size → return null`。
  触发时机：窗口隐藏期间索引建完（yieldToMain 后台调度修复的受益）→ 瘦身执行 →
  切回后点卡即走坏路径。修复前隐藏时构建停摆、卡未瘦身，所以「切换前能用、切换后不能用」。
- **修复**：主进程支持未知 size（1MB→8MB 窗口渐扩 + `stat` 全读兜底）；渲染层传真实
  `item._size/_mtime` 并以 `readBuffer` + 前端解析兜底；`cardSlim` loader 契约改传 `(path, item)`。
- **验证**：`npm test` 257 全绿（新增 loader 契约回归）；`build:web` 通过；用户 1 万卡实测通过。

### 🔴 修复 2（PK-15）：瘦身卡每次打开触发「全库重建 + 预热 + 再瘦身」→ 连点卡明显卡顿

- **根因**：`openFromLibrary` 还原成功后 `triggerRef(library)`；library 是 shallowRef，
  Vue watch 对其 forceTrigger（`forceTrigger = isShallow(source)`），任何 trigger 都拉动
  `rebuildSearchIndex`（10k 卡全量分词）+ `tokenCache.warmupAsync` + `slimLibraryIfNeeded`。
  连点时 `indexBuilding/indexDirty` 把「每点一次」串成「一次接一次的全量重建」。
- **修复**：删除该触发（还原不改任何列表可见字段）；`normalizeCardData` 改 noClone，
  省每次开卡一次全卡 `structuredClone`。
- **验证**：单测/构建全绿；待用户复测连点无卡顿（已按预期修复）。

### 🔴 修复 3（PK-16）：瘦身完成后的 triggerRef 引发第二轮全量重建 → 启动双倍负载 + 世界书搜索降级

- **根因**：`slimLibraryIfNeeded` 压缩成功后 `triggerRef(library)` → 立刻第二轮全库重建，
  且发生在全库已瘦身之后 → 世界书词条正文（content 已清空）索引不到，把压缩前建好的
  完整索引覆盖成降级版（世界书关键词搜索静默失效）；启动多付一整轮重建+预热。
- **修复**：删除 slim 成功分支的触发；附带修复全局资产库面板关闭路径的同病。
- **遗留**：全局资产库面板**打开**时的进度触发仍会戳 library（边还原边出现依赖它），
  一次打开仍伴随 1~2 轮全量重建（索引终态完整、无降级，纯 CPU 浪费），后续可把面板
  数据源换成独立 tick ref 消除。
- **验证**：单测/构建全绿；待复测启动日志只剩一轮构建+预热、世界书正文关键词可搜中。

---

## 🚀 v2.2.9（二）瘦身回读补丁（PK-17）+ 测卡渲染补丁（CT-16）+ 界面瘦身

> 背景：v2.2.9（一）发出后用户复测，**「切后台点卡打不开」仍能复现**；同时测卡面板出现反引号残留、
> 设置菜单拉得过长、侧边栏四个入口被裁。四项一并处理，同号重发（覆盖安装包与 Release 资产）。

### 🔴 修复 4（PK-17）：PK-14 的「未知 size 分支」其实恒返 null —— 上一轮补丁根本没生效

- **现象**：v2.2.9（一）后仍复现「切后台 → 点 PNG 卡 → 弹读取卡片正文失败」（JSON 卡不受影响）。
- **根因**：`main.js readPngEmbeddedFromFile` 新增的未知-size 分支里，`fs.promises.FileHandle.read`
  返回的是 `{ bytesRead, buffer }` **对象**，代码却直接拿它参与 `n < win` 比较 →
  抛 `TypeError: Cannot convert object to primitive value`，又被外层 `try/catch` 静默吞掉 →
  该分支**恒返 null**，行为与修复前完全一致（PK-14 的判据只看了「有没有加分支」，没看分支是否真的跑通）。
- **证据**：复刻脚本在真实卡上稳定抛同一条 TypeError；探针实测 4/4 张卡 `size=0` 读不到、
  同一批卡给真实 size 全成功；修复后 5/5 张卡 `size=0` 与真实 size **均可读回**。
- **修复**：`const n = (readRes && typeof readRes === 'object') ? Number(readRes.bytesRead) : Number(readRes)`；
  `n < win` 时只解析 `head.subarray(0, n)`，且**短文件直接 `return null`**（不足一个窗口不可能含完整块）。
- **验证**：`npm test` 259 全绿；真实大库 5/5 张卡可正常打开。

### 🔴 修复 5（CT-16）：卡内面板顶部/底部各露出一行「```」

- **现象**：部分卡（如「魔法少女是不会败北恶堕的吧！」）在聊天测试里，面板最上、最下各有一行反引号。
- **根因**：卡片 `first_mes` 把**完整 HTML 文档**用代码围栏包起来（` ``` <!DOCTYPE html> … </html> ``` `），
  而 `fenceLooksLikeHtml()` 的白名单只认 `<html|<head|<body|<style|<script|<div|<table|<section …`，
  **不认 `<!DOCTYPE html>`** → 围栏未被识别成「代码块包裹」，文本段原样保留围栏与文档；
  随后 `promoteHtmlSegments` 又把整段（含围栏）升级为 iframe → 反引号跟着进面板。
- **修复**：白名单补 `!doctype\s+html`（`/^<(!doctype\s+html|html|head|body|style|script|div|table|section)[\s>]/i`）。
- **验证**：`test/chatRender.test.mjs` 新增 2 条（CRLF / LF 两种换行的裸围栏完整文档）；
  真实卡实测 `tickCount: 0`（界面段 14,936 字符、高度 1,590px、页面错误 0）。

### 🎨 界面瘦身（UI）：设置菜单收拢 + 侧边栏四入口防挤压

- **设置菜单**：原扁平长菜单（约 10 段）改为 4 行 + 三个二级飞出子菜单
  （🎨 外观与字号 / 🧹 标签与导入 / 📸 历史快照），主菜单高度降到 192px；
  子菜单 `left-full` 向右展开（实测主菜单 474→674px，子菜单 674px 起、宽 280~300px，1,266px 窗口内不溢出）。
- **侧边栏模式标签页**：四个等宽按钮（220px 侧边栏时每个约 50px，「预设 (0」「插件 (0」被裁）→
  `grid-cols-[1.3fr_1fr]` **不等宽双列** + 右侧计数徽标；计数 ≥ 1 万显示为 `x.x万`（1.1 万卡库不必再塞 5 位数字）；
  再用容器查询按实测阈值逐级降级：容器**内容盒** ≤ 251px 收起 emoji、≤ 214px 再收起计数。
  ⚠ 容器查询量的是**内容盒**（不含本行 `px-3` 的 24px 内边距），阈值换算别按外框宽写。
- **实测抗挤压**：220 / 240 / 260 / 300 / 520px 五档 + 模拟 5 位与「万」级计数，标签均**不截断**；
  `get_errors` 无错、`build:web` 通过、真实启动无 `[Vue 错误]`。

---

> **v2.2.7 专项（2026-09-13）**：大库（万卡 / 10GB 级）稳定性 + 加载性能 —— 修复 9 项缺陷（含用户反馈的
> 重复卡、刷新丢库、添加正则需切选项卡、删除无提示），加载从 36.9~85.3s 降到 16~31s（同机波动）。
> 汇总技术数据（加载分项、堆构成审计、缓存 A/B、容量边界）见 `docs/技术支持/性能与稳定性/技术数据-大库压测与性能.md`；
> 缺陷与根因清单见 `docs/bugs/BUG-性能与大库.md`。

---

## 🚀 v2.2.7（一）大库「重复卡 / 刷新 OOM」修复

> 背景：用户反馈「刷新或搜索时一个角色卡重复出现，搜索后再刷新更容易出现」。
> 在 11,186 卡 / 9.76GB 真实大库（`I:\03\角色色卡`）上复现、定位并修复 4 个缺陷。

### 🔴 修复 1：搜索时同一张卡出现两次（索引并发重叠重建）

- **根因**：`js/utils/searchIndex.js` 的 `build/buildAsync` 只在自己开头 `clear()`，既无代次保护也无「同对象只索引一次」的保证。刷新期间 `watch(library)` 会被反复触发（数组引用替换 + 每张新解析卡 `triggerRef`），多个 11k 全量重建循环重叠运行：
  - 刷新前的**旧卡对象**在新构建 `clear()` 之后又被写回倒排表 → 同一 path 命中两次；
  - 同一对象被两个循环各 push 一次 → 同一倒排桶出现重复条目。
- **只有「精确 token」分支会原样返回倒排桶** → **中文单字搜索最容易看到重复卡**（英文多词查询走 `_getMatches` 兜底分支，自带身份去重，反而不易复现）。
- **修复**：`generation` 代次号（新构建开始时在途构建自检退出）+ `_indexCard` 幂等（命中 `cards` 直接 return）+ `search()` 结果 `[...new Set(results)]`；`App.vue` 侧用 `indexBuilding/indexDirty` **合并重建**（在途时只记一次补建，绝不重叠）。
- **实测**：80 次库变动只真跑 4 次重建（修复前是 80 次重叠全量重建），3 次完成。

### 🔴 修复 2：扫描异常返回空结果 → 整个大库从界面消失

- **根因**：主进程 `scanAndSaveFolder` 的 catch 分支返回 `{folderPath:null, files:[], error}`，渲染层旧写法 `if (result && result.files)` 把**空数组当真值** → `library.value = next(=[])`，一整个大库瞬间从列表消失（磁盘文件未动，但用户看到「卡全没了」，且要再刷一次才恢复）。这条也解释了历史上「刷新中途侧栏显示 478 张」这类不完整计数。
- **修复**：`useDiskScan.refreshLibraryInner` 先判 `result.error` 提前返回；库非空时**拒绝接受 0 文件扫描结果**并给出提示，不再据此清空列表。

### 🔴 修复 3：刷新/搜索时渲染进程 OOM 崩溃（索引常驻全卡全文）

- **根因**：索引为每张卡常驻一份小写全文（11,186 卡合计 ≈531MB 字符，中文按 UTF-16 计更高）。加载完成后堆就已达 **3.0GB / 上限 4.19GB**；刷新时索引重建再分配一份，再叠加「清库/重扫/崩溃兜底自动 reload」的并发重入 → `crash.log` 记录 `render-process-gone {reason:"oom", exitCode:-536870904}` 与 `{reason:"crashed", exitCode:-36861}`。
- **修复**：索引**不再保留文本**（构建时记下 `extractText`，`remove`/排除词按需复算），单卡索引文本上限 `MAX_INDEX_TEXT = 200000` 字符（防 16MB 巨卡撑爆倒排表）；索引重建合并为「在途只记一次补建」。实测堆峰值 2013MB（修复前加载完即 3039MB），连点 6 次刷新后堆仍 1893MB。

### 🟡 修复 4：索引构建长时间零进展

- **根因**：分片让步只挂 `requestIdleCallback(resume, {timeout:50})`，页面繁忙时几乎不回调 —— 实测启动后 5 分钟 `cardCount` 仍为 0（同参数手工全库构建仅 35s）。
- **修复**：idle 与 `setTimeout(60ms)` **竞速**，最多 60ms 必定推进下一片。

### 🔬 验证

- `npm test` → **177 / 177 通过**（新增 `test/searchIndex.test.mjs` 6 项：重叠重建去重、旧对象残留、内容完整性、重复 add 幂等、结果唯一化、idle 不回调仍能推进；修复前 3 红）。
- `npm run build:web` → 构建成功。
- 大库端到端（`scripts/tools/library-dup-search-refresh.mjs`）：**A~F 全阶段库层与列表层 `dupPaths = 0`**，连点刷新 6 次后库仍稳定 11,186 张（修复前会变 0），全程无崩溃。

---

## 🚀 v2.2.7（二）库加载提速 + 正则/状态栏交互修复

### 🟡 修复 5：库加载变慢（每次启动重写数千张 PNG 的死循环）

- **根因**：写盘判定看的是「**清洗后**的内存状态」而不是「磁盘上原有的标签」。开着「🧹 导入时忽略卡片自带标签」时，每次加载都会把原生 tags 清空 → 永远判定「需要落盘」→ 把 `customTags` 写回 PNG；**下次启动这些 tags 又成了原生标签被清掉** → 无限重写。
- **实测代价**：11,186 卡库**每次启动重写 3,415 张 PNG**（含快照备份），且 mtime 全变 → 下次「刷新」又把这批卡全量重解析，磁盘与主线程双重浪费。
- **修复**（`useCardCrud.parseAndAddCard`）：改为基于**磁盘原有标签**判定 —— 仅当「盘上存在不该保留的标签」或「确有新标签要补」才写盘；忽略开关开启时盘上只保留 `customTags`（幂等，写一次后永不再写）。
- **实测**：首次启动重写 3,415 → **971 张**（真正残留外来标签的卡，一次性清洗）；**第二次启动 0 张**；大库加载 **79.9s → 41~43s**（fetch 9.3→6.9s、worker 18.3→7.2s、assemble 58.3→31s）。

### 🟡 修复 6：正则/状态栏脚本「添加后必须切 Tab 才看到」「删除没有任何提示」

- **根因**：`addRegexScript` / `deleteRegexScript` 原地改 `extensions.regex_scripts` 数组却**没有 `triggerRef(cardData)`**（同文件的 `syncRegexScriptField`、批量克隆/删除都有这个调用）→ `cardData` 是 `shallowRef`，深层变更不触发视图 → 列表不刷新，切 Tab 时子树重挂载才显示；删除既无二次确认、也无操作日志，点了像没反应。
- **修复**：两处补 `refreshCardData()` + 操作日志；删除改为 `confirmDialog`（原生「确认操作」对话框，文案点明脚本名、是否状态栏模板、需保存卡片才写回文件）+ 删除后立即刷新列表。
- **实测**（dev + CDP，`scripts/probes/_probe-regex-ui.mjs`，21 条脚本的卡）：点 ➕ 后**未切任何 Tab** 列表立即 21 → 22；点 🗑️ 弹出原生确认框 → **取消**不删（仍 22）→ **确定**立即删除并刷新（21）。

### 🔬 验证

- `npm test` → 177 / 177 通过；`npm run build:web` → 构建成功。
- 大库（11,186 卡 / 9.76GB）连点刷新 ×6 后库仍稳定 11,186 张、无重复、无崩溃。

---

## 🚀 v2.2.7（三）库加载二轮提速 + PNG 内嵌缓存移除 + 正则「首条新增」漏刷新

> 承接上一节，把「已知但未做」的三项性能优化做完；复测中又发现两个真问题：
> 内嵌缓存其实是**负优化**（已移除），以及上一节的正则刷新修复**只覆盖了「卡上已有脚本数组」**的分支。

### 🚀 优化 1（P0）：去掉 PNG 卡的「无谓文本搬运」

- `parseChunkInWorker` 只送**需要 `JSON.parse` 的纯文本卡**（`.json` 卡）进 Worker；PNG 卡的 `embeddedData` 已是主进程解析好的对象，不再多走两趟 structured clone（万卡库 ≈1.2GB 级搬运）。
- 实测（`I:\03\角色色卡`，11,186 卡 / 9.76GB，dev）：Worker 阶段 6.9s → **1.5~2.0s**，assemble 31s → **9.9~11.0s**。

### 🚀 优化 2（P1）：索引 / Token 预热不再「后台永不完成」

- 让步调度统一为 `yieldToMain()`（`js/utils/searchIndex.js` 导出）：**前台**优先 `requestIdleCallback`（不抢首屏渲染），**后台/窗口隐藏**改走不受 Chromium 后台节流影响的 `MessageChannel.postMessage`（并有定时器兜底，任何宿主都不会等死）。
  - 原 `buildAsync` 是 idle + `setTimeout` 竞速：隐藏时 idle 永不回调、`setTimeout` 被节流到 ≥1s（后台 5 分钟后更慢）→ 224 个分片要跑几十分钟；
  - `tokenCache.warmupAsync` 更极端：**纯** `requestIdleCallback`，隐藏时永不回调。
- 启动闸门改用保证返回的 `waitForIdle()`：旧写法单独 `await requestIdleCallback(cb, {timeout})` 在隐藏时**连 timeout 都不兑现** → 实测渲染进程 3 分钟仍未开始建索引（搜索恒返回 0 条）。
- 实测：11,186 卡索引（349,552 词）+ Token 预热（11,186 次计算 / 1.45s）在隐藏窗口下也能正常建完；搜索索引双缓冲保证构建期间查询走上一代完整索引。

### 🗑️ 优化 3（P2）：**移除** v2.3 PNG 内嵌提取缓存（实测为负优化）

- 同机交替 A/B（每次重启、同一大库、同一链路）：

| 方案 | fetch | worker | assemble | 合计 | 缓存占盘 |
| --- | --- | --- | --- | --- | --- |
| **无缓存** | 2.7~3.1s | 1.5~1.9s | 9.9~10.5s | **16.0~17.0s** ← 最快 | 0 |
| v1 `.json` 分片 | 9.3s | 2.0s | 11.0s | 36.9~43.3s | 1.17GB |
| v2 `.json.gz` 分片 | 29.1s | 1.6s | 52.8s | **85.3s** | 385MB |
| v8 二进制分片（过渡试验） | 62.5s | — | — | **137s** | 385MB |

- **结论**：从 PNG 头部提取内嵌 JSON 本身只要 ~3s（128 路并发、按需流式、边到边组装，GC 可回收）；而缓存把 1.2GB 对象一次性常驻主进程 → 堆压力/GC 抖动 + 额外 IPC 克隆，反而慢 2~5 倍。
  （v8 二进制更慢的机理：`v8.deserialize` 产出 dictionary-mode 对象，跨 IPC structured clone 与后续属性访问都显著变慢 —— JSON.parse 反而是快路径。）
- 已整体移除（**-173 行**）；新增 `cleanupLegacyEmbedCache()`：老用户磁盘上的 `embed_cache_*` 自动回收（本机一次性清掉 **44 个文件 / 758MB**），标记文件保证只扫一次目录。
- 载入期「非角色卡文件」日志降噪：同因同类只打 1 条 + 总量封顶 40 条 + 收尾一行汇总（实测 385 条刷屏 → 1 行汇总 + ≤40 条代表样本）。

### 🔴 修复：给「原本没有正则脚本」的卡新增第一条时列表不刷新（即用户反馈的「必须切选项卡才看到效果」）

- **根因**：`regexScripts` 是 `computed(safeData → cardData)`。**Vue 3.4+ 的 computed 在「新值 === 旧值」时不再向下传播** —— `safeData` 重算后返回同一个对象，依赖它的 `regexScripts` 不会被标脏：
  - 卡上**已有** `extensions.regex_scripts`：`ensureRegexScriptsArray()` 原地 `push`，而 computed 缓存的就是同一个数组对象 → `.length` 天然变化 → 侥幸正常（上一节 21→22 能通过就是这个分支）；
  - 卡上**没有**该字段：新增会**整体替换数组** → computed 缓存的旧空数组永不失效 → 面板停在「0 条脚本」，必须切 Tab（子树重挂载）才看得到。
- **修复**：新增 `cardContentVersion`（`refreshCardData()` 时自增），`regexScripts` 取值前先读它 → 数组被整体替换也能正确重算。
- **验证**（dev + CDP，Win32 消息应答原生弹窗；卡「斗罗大陆」，原本 0 条脚本）：

| 步骤 | 结果 |
| --- | --- |
| 点「+ 立即新增一条正则脚本」（**不切任何 Tab**） | 徽标 **0→1 条**、DOM 行数 **0→1** ✅（修复前停在 0/0） |
| 点「🗑️ 删除」 | 枚举到原生 `#32770 \| 确认操作` 窗口 ✅ |
| 发送 `WM_COMMAND/IDOK` 确定 | 行数 **1→0**、徽标 0 ✅（无需切 Tab） |

### 🔬 验证

- `npm test` → **178 / 178** 通过（5.2s，进程正常退出）；`npm run build:web` → `built in 2.07s`。
- 大库加载 **16.0s**（修复前 36.9~85.3s 取决于缓存形态），11,186 张全部到位、跳过文件汇总正确。
- `scripts/tools/library-dup-search-refresh.mjs`：全程 `dup(lib)=0 / dup(list)=0`，库稳定 11,186 张，连点刷新 ×6 无崩溃（堆峰值 3.3GB）。

---

## 🚀 v2.2.7（四）测卡工作区补齐长期记忆通道（2026-09-13 晚）

移动版长期记忆走 Android 原生 SQLite，桌面版过去只有失败桩（开关能存、检索恒为空，UI 明确标注「二期补」）。本次按同套契约补齐：

- 新增 `main/memoryStore.js`（可单测的存储层）+ `memory:*` 七个 IPC + `userData/memory_store.json`（原子写 + 写入串行化）
- `preload` 暴露 6 个方法；侧栏「设置」分区新增记忆库面板（总条数与事实/摘要/消息分类、刷新、**两段式二次确认清空**），移除「暂不可用」占位提示
- 语义与移动版对齐：同 `(type/key/content/cardName)` **去重合并**、每类保留最新 500 条、content 4KB 上限；
  检索为中文 2-gram + 英文词切分，按「命中率 × 类型权重（fact > summary > message）+ 时间新鲜度」排序
- `ChatTestSidebar` 三处未定义的 `chatMvuEnabled/chatEjsEnabled/chatSegRenderEnabled` 死 prop 与其绑定已清理
  （每次渲染刷 3 条 Vue 告警 → 实测告警数 0）
- 两个端到端脚本的卡片选择兼容「库里没有带世界书徽标的卡」的场景（不再卡在 `no-card-row`）

**验证**：`npm test` **187/187**（新增 `test/memoryStore.test.mjs` 9 例）；侧栏端到端新增断言 H（记忆往返 +
去重合并 + 清理干净）；引擎端到端新增断言：写入事实后 `buildMemoryContext()` 产出含「记忆表格」的 system 片段，删除后即消失。

> 同时整理了文档：新增 [`docs/README.md`](docs/README.md) 索引，移动版侧栏参考稿归位 `docs/reference/`。

---

## 🚀 v2.2.7（五）大库容量专项（P1a 正文懒加载 + P2 索引跨代沿用 + 内存守门员）

> 本节为**内部文档**（含文件路径/堆数字/踩坑）；用户可见版本请见 `RELEASE_NOTES.md`。

### 🔴 先否证一条错误结论：渲染进程堆上限抬不上去

- 实测（22,372 卡）：`app.commandLine.appendSwitch('js-flags', '--max-old-space-size=6144')`
  与 `webPreferences.additionalArguments` **两条路均无效** —— `window.gc` 确实出现（`--expose-gc` 生效），
  但堆到 ~3.3GB 仍 `render-process-gone {reason:"oom"}`，且 `performance.memory.jsHeapSizeLimit` 恒为 4192MB。
- 处理：撤销 `additionalArguments`（注释写明「勿重试」）；`memoryGuard` 回退为按**上报值**判定
  （`assumedLimitMB` 仅保留为逃生口）；⇒ **真降内存只能靠减少常驻数据**。
- 顺手修复：内存守门员过去从未真正上场（现 22k 高压下实测 `warns=1 gcCalls=1 releases=1`）。

### 🪶 P1a：世界书正文懒加载（`js/utils/cardSlim.js`，新增）

- 只丢两类（占全部文本 **88%**）：**世界书词条 `content`（1,163MB）+ `alternate_greetings`（120MB）**；
  **保留** `description`/`first_mes`/`tags`/`extensions` —— 它们被 AI 打标、查重差异比对、Token 估算使用，
  砍了会让这些功能静默变差（故「整块正文都砍」的方案被否）。
- **原地压缩**（不替换 `item.data`）：全项目 ~40 处 `library.find(i => i.data === cardData.value)` 依赖对象身份。
- **顺序不能反**：只在「索引建完 + token 预热完」之后压缩（`slimLibraryIfNeeded('index-built')`）；
  刷新时未变动卡靠 P2 的 token 沿用重建索引，所以压缩不会让搜索失效。
- 打开卡片：`openFromLibrary` 改 async + `ensureCardFull`（按 path 用 `readEmbeddedBatch`/`readText` 读回），
  **读失败即拒绝打开**（否则编辑器空字段一保存就把卡写空），带连点令牌防竞态。
- 词条正文是「清空」而非删除 → 还原时按 `comment/name` 配对填回（回退同下标）。
- 列表脏标/描述改读小字段（`_hasBook`/`_descShort`），排序用固化 `_tokens`。
- 全局资产库（唯一需全库正文的面板）→ 打开时后台逐批还原、**关闭时重新压缩**。
- 阈值 `SLIM_MIN_LIBRARY = 3000`（小库不折腾）。

### 🔁 P2：索引跨代沿用（P1 的前置）

- `searchIndex` 新增 `carry`（`key = path|mtime|size` → 该卡 token 列表，token 复用索引 Map 的 key 对象，
  字符串共享，22k 卡约 +70MB）；`buildAsync(..., { reuse: true })` 时未变动卡**不读正文、不重新分词**。
- 为何必须先做：索引构建依赖全库正文；P1 砍掉正文后，刷新时复用卡就没正文可借，
  全量重建会让这些卡**一条都进不去索引**（刷新即搜索失效）。
- `remove(card)` 也改为优先用 `carry` 里的 token → 不再需要正文。
- `_tokenize` 改 `charCodeAt` 区间比较：旧实现逐字符跑两次正则，22k 卡（待索引文本 ≈1.16GB）
  导致「构建 10 分钟未完」；新实现同语义、快一个量级。

### 💬 修复：测卡键随物理路径迁移

- 测卡会话/变量树的键里嵌了**卡片完整路径** → 移动分组/重命名分组/换卡图后成孤儿，
  用户看到「会话与变量树凭空消失」（同类缺陷 2026-09-01 在覆盖层上踩过）。
- 新增 `migrateChatKeys` 并挂到 3 处路径变化点（`moveCardToGroup` / `renameCurrentCategory` / `replaceCardImage`）。

### 🧰 压测工具链（新增）

- `scripts/tools/capacity-check.ps1`：造副本 → 隔离 profile → 启动 → 采样 → 刷新压测 → 汇总 → 清理；
  支持 `-ReplicaDir`（复用副本，免 20GB 复制）/`-Hold`（保留现场供后续探针）/`-Keep`。
- 探针：`_cdp-mem.mjs`（堆/索引/守门员，`--refresh`/`--gc`）、`_heap-audit.mjs`（堆构成按字段拆）、
  `_cdp-text.mjs`（应用自身进度/压缩状态）。
- 踩坑：轮询期强制 GC 会把 22k 首启拖到 >215s；副本泄露会被当源库复制成 44k 卡；
  PowerShell 里 `$Replica` 与内部 `$replica` 同名被覆盖；CDP 取值是**双重 JSON 编码**（要 parse 两次）。

### 🔬 验证（22,372 卡 / 同副本 / 隔离 profile）

| 指标 | 前 | 后 |
| --- | --- | --- |
| 世界书词条正文 | 1,163 MB | **0 MB** |
| alternate_greetings | 120 MB | **0 MB** |
| 纯文本合计 | 1,459 MB | **176 MB（-88%）** |
| 堆（GC 后） | 2,891 MB | **2,053 MB** |
| 加载 | 232s（含 OOM 重载） | **72s** |
| 索引 | 建 10 分钟未完 | 22,372 卡 / 349,648 token ✅ |
| **渲染进程 OOM** | 同位置崩 2 次 | **crash.log 无记录** |
| 内存守门员 | 从未触发 | `warns=1 gcCalls=1 releases=1` |

- `npm test` **214/214**（新增 `test/cardSlim.test.mjs` 8 例、`test/searchIndexReuse.test.mjs` 7 例、
  `test/chatKeyMigration.test.mjs` 4 例、`test/memoryGuard.test.mjs` 8 例）；`npm run build:web` ✅。
- 日志实证：`[slim] 已压缩 19114 张卡的正文（index-built）`；刷新触发第二次扫描（13.6s）在 3.5GB 堆上完成重建未崩。
- 完整数据：`docs/技术支持/性能与稳定性/技术数据-大库压测与性能.md`（含 22k 库前后对比、缓存 A/B、内存审计口径）。

---

## 🚀 v2.2.7（六）补丁：测卡区状态栏渲染 + 翻页 + 卡文件字段净化（2026-09-14）

> 版本号不变（补丁），对外文案见 `RELEASE_NOTES.md` v2.2.7 补丁段；本节为内部细节。
> 缺陷条目：[DF-14/DF-15](docs/bugs/BUG-数据与文件.md)、[AR-30](docs/bugs/BUG-架构与渲染.md)、
> [PK-13](docs/bugs/BUG-性能与大库.md)、[CT-13/CT-14/CT-15](docs/bugs/BUG-测卡工作区.md)。

### 🔴 1. 打开某些卡直接卡死（正则灾难性回溯，PK-13）

- **现象**（用户报告）：「读取某张卡卡死软件」→ 打开 `鬼 1.2版.png` 主线程阻塞 **43.9~71.9s**。
- **根因**：卡内状态栏脚本用 `replaceString` 把 738 字符的开场白放大成 **137,469 字符**，再把这份
  137KB 文本丢给预设里的正则；这些正则存在**灾难性回溯** → 单条正则跑几十秒。
- **修复**（`js/composables/chat/useChatRegex.js`）：① 正则**编译缓存**（上限 500，避免每条消息重编译）；
  ② **大替换延迟物化**：`replacement` ≥ 8192 字符时先埋 token，全部脚本跑完后一次性 `split/join` 替换；
  ③ **预算**：单脚本 120ms / 整体 1500ms，超时记录跳过并 `console.warn`（`opts.onSkip`）；④ 缓存实例每次
  `lastIndex = 0` 复位。
- **实测**：dev 首开 43.9s → **热开 20ms**；生产同一张卡主线程最长阻塞 **64ms**；全库 75 张连打开无卡顿。
- ⚠️ **测量方法教训**：`requestAnimationFrame` 在窗口非前台被节流，曾把 64ms 读成 28s —— 主线程阻塞要用
  50ms `setInterval` 的**最大间隔**来量（同 CT-13 补充坑）。

### 🔴 2. 卡内世界书条目增删改「要切卡才出现」（AR-30）

- **根因**：`worldbookEntries` computed 写作 `safeData.value.character_book || cardData.value?.character_book || {}`，
  左半存在时**短路不求值** → 该 computed 完全不依赖 `cardData`；`shallowRef` 深改后走 `triggerRef(cardData)`，
  而 `safeData` 重算返回**同一对象**（Vue 3.4+ computed 值未变不向下传播）→ 缓存永不失效。
- **修复**：显式读取 `const cd = cardData.value` 后再取 `safeData.value.character_book || (cd && cd.character_book) || {}`。
- **实测**：`splice` + `refreshCardData()` 后 computed 88→87、DOM 行数 4→3（修复前恒 88，切卡才变）。

### 🔴 3. 卡文件里的内部字段被写进卡片（DF-14 / DF-15）

- **DF-14**：`uid` / `_collapsed` 等编辑器内部字段混进卡文件。修复：新增 `main/cardFieldSanitizer.js`
  （**白名单**式剥离，绝不递归删 `_` 字段 —— 11,045 卡审计里 `_` 字段有 7 类 131 个是卡作者真数据），
  覆盖全部 **5 条写盘路径**（PNG chara 块、`file:saveCard` JSON 分支、`wb:save`、`wb:create`、导出整合包），
  其中「换卡图」是此前漏掉的第五条（`embedCardJSONIntoPNG` 统一收口）。渲染层另建 `js/utils/cardFields.js`
  （与主进程同一套字段清单，测试里做漂移比对）。
- **DF-15**：从「库」导入词条进卡内嵌世界书时，写的是**库格式字段**（`key` / `keysecondary` / `order` / `disable`），
  酒馆按卡格式读取 → 词条不触发。修复：新增 `js/utils/wbEntryFormat.js` 的 `toEmbeddedEntry()`
  （`keys←key`、`secondary_keys←keysecondary`、`insertion_order←order`、`enabled←!disable`、`use_regex←useRegex`、
  position 归一化 + 数值进 `extensions.position`；未知字段原样保留、深拷贝）。
- **实测**：真实导入条目 38 字段 → 12 字段，与卡内原生条目逐字段比对 **多 0 / 缺 0**；换卡图后再解析 PNG，
  `uid`/`_collapsed` 计数为 0 且正文数据完整。

### 🔴 4. 测卡区「状态栏」永远空白（CT-13，三层原因叠加）

1. **生产 CSP 拦死内联脚本**：界面段走 `srcdoc`，而 srcdoc iframe **继承父页 CSP**（`script-src 'self' app:`）
   → 卡内 webpack SPA 的模块脚本不执行。修法：新增主进程内存路由 `chat:setHtmlSegment` →
   `app://index.html/__jsk_seg__/N-xxxx.html`（该路由跳过 CSP 注入，与插件预览同机制、store 分开）。
2. **缺 iframe 全局库**：酒馆助手（JSR）靠 `third_party_message.html` + `predefine.js` 给每个消息 iframe 注入
   `Vue` / `jQuery` / `_` / `z`(zod)。新增 `js/chatHost/iframeGlobals.js` + vite 插件 `jsk-chat-host-bundle`
   打成单文件 IIFE（构建 `web/vendor/chat-host.js`、开发 `<root>/vendor/chat-host.js`），
   界面段一行 `<script src>` 引用（固定 URL → 跨 iframe 共用缓存，570KB 不进每份文档）。
3. **缺 iframe 宿主 API**：`buildHtmlSrcdoc` 桥接补齐 `getCurrentMessageId`（注入消息序号）、`updateVariablesWith`、
   `replaceVariables`、`errorCatched`，以及 `localStorage/sessionStorage` 内存实现（沙箱无同源权限时原生访问抛
   `SecurityError`）；预置注入位置改为 `<head>` **开头**（模板用普通内联脚本时也必须先拿到全局）。

- **参考实现**：用户本地预览工程 `H:\01\北派盗墓笔记\tavern_helper_gui\preview-frame.html`（同款 mock 环境），
  按其语义 `waitGlobalInitialized` **立即 resolve**（挂着等会让没有 `Mvu` 的环境卡住初始化链）。
- **补充坑（高度上报）**：iframe 量高依赖 `load` 后几次定时器，而后台窗口定时器被节流（~1s 一跳）→ 面板长时间停在
  默认 60px。补「回前台重新量高」：父层 `focus` / `visibilitychange` → `postMessage({type:'jsx-panel-height-request'})`
  → 桥接补报（实测 60 → 76 折叠态；展开 593px）。
- **实测**：修复前恒 60px + 控制台依次报 CSP 违规 / `Vue is not defined` / `z is not defined` /
  `getCurrentMessageId is not defined`；修复后 iframe 内 `#app` 挂载出 `ghost-root`、展开 593px、异常 **0 条**。

### 🟡 5. 测卡区翻页点了没反应 / 只有 1 个候选（CT-14、CT-15）

- **CT-14**：① `pushFirstMessage()` 只取 `first_mes`，**没读 `alternate_greetings`**（库内 41 张卡有 12 张带附加问候语）
  → 恒单候选；② 模板写 `@click="ctx.chatPrevSwipe/chatNextSwipe"`，而 `EditorPanel` 是纯 `setup()` 组件、
  `ctx` 未交给模板作用域 → 点击抛 `Cannot read properties of undefined`（**这才是「摆设」真因**）。
  修法：新增 `greetingTexts()`（`first_mes` + `alternate_greetings`，首个候选跑完整管线含 MVU 初始化、其余仅展示）、
  翻页只切 index（对齐移动版 `CardDetailView`）；模板改走本地包装函数 `onChatPrevSwipe` / `onChatNextSwipe`。
- **CT-15**：同源缺陷 —— 「清空记录」按钮 `ctx.chatClear` 一直是死的；改本地包装 `onChatClear`。
- **实测**：清空 → `1/2` → ▶ → `2/2`（正文换成附加问候语）→ ◀ → `1/2`；控制台错误 0。

### 📚 6. 文档

- 新增「卡内 HTML 渲染形态与已知缺口」总表：`docs/规格与计划/测卡工作区/桌面版测卡工作区-实现规格.md` §4.1/§4.2
  （7 类渲染形态覆盖情况 + 云端 loader / 变量写回 / Mvu / 事件 API 四类已知缺口）。
- 缺陷总表 91 → **94 条**（CT-13/14/15），四个入口文件同步；`check-doc-links` ALL RESOLVE。

### 🔬 验证

- `npm test` **256/256**（新增 `test/cardFieldSanitizer.test.mjs` 14 例、`test/wbEntryFormat.test.mjs` 12 例、
  `test/chatRegexBudget.test.mjs` 7 例、`test/chatRender.test.mjs` 9 例）。
- `npx vite build` ✅（含 `web/vendor/chat-host.js`）；生产实例冒烟：状态栏展开 593px、翻页来回切、异常 0 条。

---

## ✨ v2.2.6 —— 预设缝合中心 + 四处条目批量操作

> 背景：预设之间搬运提示词条目此前只能「复制整份预设再手改」。新增 **缝合中心**：把 1~N 本源预设的条目 + 手写自定义条目，缝进任意目标预设，支持 **新建 / 覆盖 / 写回当前** 三种输出。
> 入口：侧边栏预设区「🧵 缝合」按钮（全屏弹窗，四区布局）。

### 🔴 关键修复：`prompt_order` 双写（此前项目完全不维护它）

- 实测真实预设（`TGbreak V1.1.3`）：`prompts` **118 条**，但 `prompt_order[0].order` 只有 **107 条**；`Izumi 0707` 为 **204 / 172**。
- SillyTavern 真正读的是 `order` 里的 `{ identifier, enabled }` → **只搬 prompts 会导致顺序错乱、启用态不对**。
- 缝合中心自带 order 重建器：以基座 order 为骨架 → 按「覆盖（位置不动）/ 新增（落位）」两类处理 → **`character_id` 沿用基座**（不写死 100001）→ 去重 + 剔除游离 identifier → `prompts[]` 与 `prompt_order[]` 一次写全。

### 🧩 融合（缝合）工作台 —— 逐条人工决策

- **3 类来源进同一工作台**：📚 其他预设条目（可整本「＋全部」）／ ✏️ 自定义条目／⭐ 常用库，三条来源完全同权。
- **逐条冲突决策**：与基座或工作台内同 `identifier` 时 → `✏️ 用来源覆盖` / `🔒 保留基座` / `🔀 重命名都保留`（自动生成 UUID）/ `⏭ 跳过`；**未决策项会阻止执行**（不会静默跳过）。支持批量套用。
- **内置 identifier 护栏**（`main`/`jailbreak`/`worldInfo`/`charDescription`… 共 14 项）单列红色徽章，防「别人的 main」悄悄盖掉基座主提示词。
- **逐条落位**（三策略 + 锚点 + 手动排序）：`⬇ 追加尾部` / `🏛 按内置序`（main→…→jailbreak 位次插入）/ `📍 锚点前·后`（右栏「🎯 基座时间线」点选任意条目即锚定；锚点缺失自动退化为追加）/ `↑↓` 调整工作台顺序。
- **干跑预览**：底部实时摘要 `新增 / 覆盖 / 重命名 / 跳过 / ⚠️待决策 → 结果 prompts N / order M`，「👁 预览缝合结果」展开完整 order 序列表（含 identifier / 启用态 / 来源）。**不写盘**。

### ✏️ 自定义条目（凭空造条目直接进目标预设）

- 可编辑：名称、内容（`🔍 放大` 走 TextModal）、角色 `system/user/assistant`、启用、注入位置（相对/绝对）、注入深度、注入顺序、`marker`、`forbid_overrides`、`system_prompt`、`identifier`（默认 UUID，可手改，🔄 一键重生成）。
- `identifier` 手改成内置名会自动触发冲突护栏；改任何字段后冲突实时重算。

### ⭐ 常用条目库（持久化）

- 工作台任意条目（含从别的预设搬来的）点「⭐」即收藏；左栏「⭐ 常用条目库」可 `📥 插入工作台 / ✏️ 改名 / 🗑 删除`。
- 存储：`app_config.json → ui.presetStitchSnippets`，走既有统一持久化中枢（`useConfigPersistence` 收集 + 防抖 500ms + 恢复期禁写保护），**重启不丢**；旧配置无该字段时默认 `[]`，恢复时做白名单字段校验。

### 📁 文件与接入

- 🆕 `js/composables/usePresetStitch.js`：staging 状态 / 冲突检测 / order 重建 / 三种输出 / 常用库 CRUD
- 🆕 `js/components/PresetStitchModal.vue`：三栏工作台（源池 + ⭐库 / 缝合工作台 / 基座时间线）+ 底部干跑（Options API + props/emits）
- `js/components/App.vue`：注入 + 模板挂载 + **ctx 新增 45 个字段** + `presetStitchSnippets` 恢复与自动落盘
- `js/composables/useConfigPersistence.js`：ui 段新增 `presetStitchSnippets`
- `js/components/SidebarPanel.vue`：预设区「🧵 缝合」入口
- `js/components/EditorPanel.vue`：监听 `stitchVersion`，「写回当前预设」后全量刷新预设编辑视图（prompts/脚本/正则/JSON）

### 🎨 UI 迭代（按反馈优化）

- 📚 **源预设改为下拉多选**：原先是一排 chips，预设一多就占好几行、挤压下面的条目池。现改为一行的下拉按钮（`📚 源预设 · 已选 N 本 · N/总数 ▼`），点开是带复选框的列表（含每本条目数 + `全选` / `清空` / 已选计数），**点面板外自动收起**。
  - 实测效果：左栏顶部工具栏高度压到 **79px**（不再随预设数增长），收起态 **条目池可视高度 501px**，展开态 195px（选完即收起）。
  - 条目池分组标题支持点击折叠/展开，列表高度提38vh。
  - 🔴 **浮层穿透 bug 修复**：首版把下拉做成 `absolute + z-40` 浮层，实测在 Electron 里**与条目池文字重叠穿透**（两列文字叠在一起）。已改为**文档流内展开**（`position: static`，展开时把条目池往下推）+ 面板/列表/行统一**内联实心背景色** + 加 `data-stitch-srcpanel` / `data-stitch-pool` 测试锚点。复验：面板 `177~477`、条目池 `520` 起，**几何零重叠**，与面板区域重叠的池行数 **0**，面板内不混入任何条目池内容。
- 👁 **「缝合结果预览」面板大幅加大**：由 `max-h-44`（176px）改为**占窗口 40%**（实测 317px，随窗口自适应）。
  - 新增统计行：`总数 / 🔒基座 / 📚来源 / ✏️自定义 / 🆕新增 / ✏️覆盖`。
  - 新增 **「只看改动」过滤**（实测：110 行 → 3 行，精确命中本次改动）。
  - 表格列重构为 `# | 条目名称 | identifier | 启用 | 大小 | 来源`；**identifier 完整显示不截断**（超宽横向滚动），新增/覆盖行分别用绿/琥珀底色 + `🆕 新增` / `✏️ 覆盖` 徽章标出。
- 🐛 修复：弹窗重开时源预设下拉会沿用上次的展开状态（一开窗就遮住条目池）→ 组件 `watch: show` 在打开时强制收起。

### 📖 引导文案强化（按反馈：功能能跑但上手靠摸索）

- 🧭 **顶部常驻流程条**：`① 左上「📚 源预设」勾选 1~N 本 → ② 点条目名（或分组「＋全部」）加入中间「🧵 工作台」 → ③ 逐条选「冲突决策」与「落位」 → ④ 右下角执行`，**默认展开**详细说明，涵盖五个最容易卡住的点：
  - **基座 / 目标**：结果的底子；三种模式各自含义（新建=不动原件 / 覆盖=写回并自动快照 / 写回当前=只改内存需自己保存）。
  - **冲突**：何时标 ⚠️、四种决策各是什么、**未决策不会执行**。
  - **落位**：三种策略 + 锚点用法（先点工作台某行，再点右侧时间线任一条目）。
  - **为什么 `prompts` 和 `order` 会一起重建**：酒馆实际按 `prompt_order` 执行，所以「工作台条目数」≠「结果 order 条数」是正常的。
  - 凭空造条目 / ⭐ 收藏到常用库的入口。
  - 支持 `▴ 收起 / ▾ 展开`；`✕` 本次隐藏；`不再提示` 永久隐藏（记 `localStorage['stt-stitch-guide-hidden']`，重开窗口仍生效）。
- ❔ **标题栏「说明」按钮**：永久隐藏后可一键恢复引导条并自动展开详细说明。
- 📌 **三栏各自补说明**：左栏「勾选的本子只被读取，不会被修改」；中栏副标题「待写入目标预设的条目清单」+ 工具条改「冲突批量: / 落位批量:」并各自带解释 title；右栏「结果以此预设为底子…原样保留」；底部摘要补统计口径 title。
- 📌 **空态改为 4 步上手引导**（没有条目标题时不再只是「暂无条目」），并提示「不确定就先 👁 预览缝合结果，不写盘」。
- 📌 **行内元素补 title**：⭐ 收藏、↑↓ 排序（注明只对「追加尾部」生效）、▸ 展开编辑、🗑 移除、`⬇ 尾部` 落位、冲突徽章（含「内置 identifier，注意别覆盖基座核心提示词」）、决策/落位下拉逐项解释。
- 📌 **模式说明随选中模式实时变化**（`targetModeHint`），不再需要点进去才知道区别。

### ✅ 验证（Electron GUI + CDP 真实热测试，测试脚本用后已清理）

- 基底数据：10 本真实预设；基座 `Izumi 0707`（prompts 204 / order 172）—— 正好覆盖 prompts≠order 场景。
- 干跑断言：`order` 无重复、`order ⊆ prompts`、新增条目全部入 order、`character_id` 沿用基座、基座条目数不减、自定义条目落在结果与 order 中。
- 三种输出真机跑通：**新建**（`H:\01\__stitch_test_target__.json`，prompts 208 / order 176，基座参数继承 `temperature=1`）→ **覆盖**（208→209、176→177，原条目保留，**快照已生成** `jsTavern_Backups/presets/…`）→ **写回当前**（内存生效、`stitchVersion` 自增驱动编辑器刷新）。
- 常用库：写入 → `reload` → 恢复成功（字段完整）→ 用毕清理为 0。
- UI 真实点击：侧边栏按钮 → 弹窗三栏渲染 → 源 chip 点选 → 池条目入工作台 → ✏️新建自定义条目 → 「＋全部」204→205 → 时间线点选设锚点 → 批量决策 → 预览表格（206 行）→ 取消关闭，全通过。
- 引导文案实测：流程条默认可见且**详细说明默认展开**（5 条说明全渲染）→ `▴ 收起` / `▾ 展开` 往返正常 → `不再提示` 后写入 `localStorage`，关闭重开**仍隐藏** → 点 `❔ 说明` 恢复显示并自动展开 → 三种模式说明文案随切换正确变化 → 空态 4 步引导渲染 → 可见元素带说明的 title 共 **194** 个 → 用毕已清 `localStorage` 测试残留。
- 回归：`npm test` 134/134 ✔、`vite build` ✔、测试产物（测试预设文件 + 快照 + 常用库测试条目）已全部清理。

### ☑️ 条目批量操作扩展（卡内正则 / 卡内世界书 / 世界书库 / 预设正则）

> 背景：四个「条目型」列表此前只能逐条增删改——①角色卡正则栏、②角色卡内嵌世界书条目、③世界书库词条列表、④预设正则区。本次统一补上「批量模式」，交互与既有世界书库批量保持一致（进入批量 → 勾选/全选 → 一键操作 → 自动退出批量）。

### ✅ 角色卡正则栏（`EditorPanel.vue` 模板 + `App.vue` 正则域）

- 新增 `regexBatchMode` / `regexBatchSelected`（选中键 = `getRegexUid`，WeakMap 稳定标识，数组增删不错位）
- 批量操作：全选 / 清空 / 启用 / 停用 / 克隆 / 删除（删除走二次确认）
- 批量模式下卡片转只读（输入框 disabled、编辑区收起），点击卡片任意处即勾选

### ✅ 角色卡内嵌世界书条目（`App.vue` 内嵌世界书域）

- 新增 `characterWbBatchMode` / `characterWbBatchSelected`（选中键 = `getEntryUid`）
- 批量操作：全选（仅当前搜索结果）/ 清空 / 启用 / 停用 / 常驻 / 取消常驻 / 克隆 / 删除
- 🔧 底层条目数组解析抽成 `characterBookEntriesRef()`：兼容 V3 `data.character_book` 与 V2 顶层 `character_book` 两种存放位置（原先只认前者，V2 卡下批量删除/克隆会静默不动）

### ✅ 世界书库词条列表（`useWorldbookEntries.js`）

- 在原有「启用 / 停用 / 删除」基础上新增：**常驻 / 取消常驻 / 条件触发 / 取消条件触发 / 克隆**
- 切换世界书（`activeWorldbook`）自动退出批量模式，避免选中项跨书残留

### ✅ 预设正则区（`EditorPanel.vue` 预设域）

- 新增 `presetRegexBatchMode` / `presetRegexBatchSelected`（选中键 = 脚本对象引用）
- 批量操作：全选 / 清空 / 启用 / 停用 / 克隆 / 删除；批量模式下卡片收成一行摘要（名称 + 状态 + 查找正则）
- 切换预设自动退出批量模式

### 🛡️ 一致性细节

- 切换角色卡时自动退出卡内正则/卡内世界书批量模式（`watch(cardData)`），杜绝「选中残留 → 误删」
- 所有批量删除均带二次确认，并写入编辑器终端日志（success / warning 分级）

### 🔥 Electron 热测试复核（同一批功能的真机验证，发现并修复 2 个真问题）
>
> 方式：真实 Electron GUI（`VITE_DEV_SERVER_URL` 指向 vite dev）+ CDP 驱动，覆盖「字典 entries / 数组 book / 标准 entries / 顶层 regex_scripts / extensions.regex_scripts」五类历史数据形态，API 直接调用与 UI 真实点击双路径验证。

1. 🔴 **数据丢失级**（`App.vue` `ensureCharacterBookEntries`）：旧实现只认 `character_book.entries` 为**数组**，遇到「`entries` 是对象字典」的旧形态卡会**把整本字典替换成空数组** → 用户点「➕ 新增词条」或「📥 从世界书库导入」时，该卡既有词条**全部消失**（保存后不可恢复）。现改为三形态兼容（数组 book / entries 数组 / entries 字典），字典会被归一化为数组并**保留全部既有词条**。
2. 🔴 **批量操作静默失效**（`App.vue`）：批量删除/克隆只认数组形态，字典形态卡上点「删除/克隆」**毫无反应也无提示**（而「启用/常驻」却正常 → 表现为"偶发、特定卡才出现"）。现统一走 `characterBookEntriesRef()` 三形态解析：数组**倒序 splice**、字典**按键 delete**，**不改变原数据结构**。
3. ✅ 顺带收敛：单条「删除 / 克隆 / 上移 / 下移」也走同一解析，消除"批量能用、单条点不动"的不一致。
4. ✅ 复核通过（真机 UI 点击）：世界书库批量（全选 / 常驻 / 条件 / 克隆 / 删除）、预设正则批量（全选 / 停用 / 克隆 / 删除）、卡内世界书批量、卡内正则批量；切换卡片 / 世界书 / 预设均自动退出批量模式；全程**零 Vue 警告、零未捕获异常**。
5. 🧪 热测试基建（用后已清理）：`EnumWindows` 定位 Electron 原生「确认操作」对话框并投递 ENTER 的自动确认守护（CDP 点不到原生模态框，这是唯一可行通道）。

---

## 🧩 v2.2.5 —— 插件代码 AI 助手 + 代码编辑器体验增强 + JSON 页可编辑

> 背景：围绕「插件工作区」的代码体验收尾——①加 AI 对话式定位/修改插件代码；②Raw JSON 页从只读变为可编辑、可格式化、可应用回写；③修复 `.json` 插件（内部实为压缩 JS）格式化失效；④搜索面板中文化（原为 CodeMirror 硬编码英文）；⑤格式化按钮由 hover 显隐改为常驻可见。

### 🤖 插件代码 AI 助手（`js/components/AiCodeModal.vue` 新增）

- 新增 `AiCodeModal.vue`：对话框 UI（🤖 图标 + 目标文件名 + 对话气泡流 + 输入框 `Ctrl+Enter` 发送）
- 打开时把当前插件源码拼进 system 提示词作上下文；用户描述需求，模型回复 Markdown 代码块，正则解析取**最长** ``` 代码块，一键「应用」回写编辑器
- 定位类问题 system 提示词明确「只给文字 + 行号，不贴整段代码」
- 复用现有 AI 链路：`sendChatMessage`(IPC) + `resolveApiModel()` + `extractReplyContent(result)`；API 配置沿用设置里的 endpoint/key/model/type

### 🧩 接入（`js/components/PluginWorkspace.vue`）

- 顶部控制栏加「🤖 AI 修改」按钮（此前是 📂定位/🗑️删除）；注册 `AiCodeModal` + `showAiModal`
- `applyAiCode(code)` 回写 `selectedSource`（扩展工程）或 `scripts[0].content`（脚本类）+ `pluginDirty = true`
- `watch` 把 `selectedFile`/`selectedSource` 注入 `activePlugin._selectedFile`/`_selectedSource`
- 脚本卡片 `CodeEditor` 显式传 `language="javascript"`（`.json` 插件格式化修复的关键）

### ✨ Raw JSON 可编辑 + 应用回写（`js/components/EditorPanel.vue` / `App.vue`）

- Raw JSON 页去 `readonly`，改 `v-model="rawJsonDraft"`，顶部加状态栏 + 「✅ 应用修改」按钮
- `App.vue`：新增 `rawJsonDraft`(ref) + `applyRawJson`（解析 → 校验对象类型 → 写回 `cardData` → `refreshCardData()` → 重新格式化草稿 + `showToast`）
- 🔴 **数据不显示修复**：原 `watch(cardData)` 用引用比较（`shallowRef` 顶层替换）不可靠 → 改 `watch(formattedJson)` 监听 computed 的 JSON 字符串，用 `lastJsonText` 文本比较；`apply` 后同步 `lastJsonText`
- 两者加入 `ctx` return（子组件 inject 依赖）

### 🐛 `.json` 插件格式化失效修复（`js/components/CodeEditor.vue`）

- 根因：按 `.json` 扩展名推断为 `json` 语言，`formatNow` 走 `JSON.parse`；但酒馆助手插件的 `content` 常是压缩 JS，`JSON.parse` 抛错被吞 → 原文不动，表现为「格式化没效果」
- 修复：`formatNow` 的 `json` 分支加 JS 回退——`JSON.parse` 失败时回退 `js_beautify`；配合脚本卡片显式 `language="javascript"` 双保险

### 🌐 搜索面板中文化（`js/components/CodeEditor.vue`）

- 根因：CodeMirror `@codemirror/search` 的短语原文即 key，无 provider 时直接返回英文原文
- 修复：`EditorState.phrases.of({...})` 提供中文映射覆盖（key 覆盖 Find/Replace/next/previous/all/match case/regexp/by word/replace/replace all/close/Go to line/go 等）

### ✨ 格式化按钮常驻可见（`js/components/CodeEditor.vue`）

- 原为 `opacity-0 group-hover:opacity-100`（hover 才显示，用户找不到）→ 改常驻右上角 + 文字「✨ 格式化」

### 🏷️ 导入打标双开关彻底解耦（`js/composables/useCardCrud.js` / `App.vue` / `HeaderBar.vue`）

- **动机（v2.2.5 最终契约）**：用户要求两开关职责独立、只对导入的新卡生效：
  - `sanitizeImportedTags`（🧹忽略卡片自带标签）：**只管**是否物理清空卡片自带原生 `data.tags`——入口统一执行，4 条提前 return 无法绕过；
  - `autoTagOnImport`（🏷️导入自动打标，默认 `true`）：**只管**是否运行规则引擎（贴规则标签 + 自动分类）。
- 🔴 **解耦修复（核心 bug）**：初版实现残留旧闸门 `if (!sanitizeImportedTags.value && !alreadyHas)` —— 规则循环里「忽略开关」错误压制「规则开关」，导致 **忽略开 + 规则开时规则标签不贴**（规则开关开了等于没开）。修复：删掉规则循环对忽略开关的依赖，能走到规则循环即规则开关已开 → 命中无条件贴标；`shouldAutoBuildCategory` 同步与忽略开关解耦。
- **最终四象限**：忽略开+规则开=清原生+规则贴标分类 / 忽略开+规则关=全空白手动 / 忽略关+规则开=保留原生+规则补充 / 忽略关+规则关=保留原生不打标
- 关闭时不干扰用户历史配置（覆盖层/importedConfig/localCategoryMap/subFolder 用户配置恢复**优先于**该早退判定）
- 持久化：`ui.autoTagOnImport` 入 `useConfigPersistence` + `loadAppConfig` 恢复 + 集中 watch + `ctx` 暴露；`HeaderBar.vue` 两开关 UI 文案对齐新契约
- 🔴 **事故记录**：解耦修复中一次 `replace_string_in_file` 发生错位——`App.vue` ctx 行 `currentCustomPushTarget` 被拆成 `curren autoTagOnImport,tCustomPushTarget` 导致 Vite 编译崩溃（`Unexpected token`）。已修复（该行恢复为 `currentCustomPushTarget, autoTagOnImport,`）。⚠️ 教训：多字段单行 ctx 追加字段时，必须用**行首独立锚点 + 整行替换**，勿用模糊子串。
- ⚠️ 测试教训：`makeMock` 新增 mock 参数后必须同时暴露到 **return 对象**；`cardCrud.test.mjs` 用 V2 结构（`data.data.tags`），断言勿写 `card.data.tags`

### 🐛 dev 启动终端中文乱码（`scripts/tools/dev-run.ps1` 新增）

- **根因**：Windows PowerShell 终端代码页默认 GBK(936)，Electron/Node/Chromium 输出 UTF-8 → 中文日志与系统错误消息乱码（`閫氬父姣忎釜濂楁帴瀛楀湴鍧€` 等）；libpng/WSALookup 无害噪音夹杂
- **修复**：新增 `scripts/tools/dev-run.ps1` 一键启动脚本，启动前 `chcp 65001` + `[Console]::OutputEncoding=UTF8` 双保险切 UTF-8，实测 dev 启动日志中文全部正常显示
- ⚠️ 注意：该乱码仅影响**开发终端显示**，与应用界面/打包版无关（界面 HTML 恒 UTF-8 charset）

### 🧪 测试

- 四象限 + 历史配置回归：`test/sanitizeImport.test.mjs` ×8、`test/cardCrud.test.mjs` 更新 2 条旧契约断言。全量 **134 用例通过**（v2.2.4 的 128 → v2.2.5 的 134）

---

## 🧩 v2.2.4 —— 插件效果预览（实验标注）+ 预览渲染链路修复

> 背景：收尾插件「效果」预览的三类问题——①预览内联脚本被生产 CSP 拦截全部静默不执行；②部分插件空白（宿主 DOM 缺官方挂载点，插件 jQuery 空对象 `.append()` 静默失败）；③预览内 HTML 净化不彻底（消息/模板中的 `<style>`/事件属性等污染）。同时按用户要求把「效果」预览标注为实验性（沙箱仅实现部分酒馆接口，复杂插件可能空白，对外如实说明）。

### ✨ UI：效果预览标注实验性

- 「效果」页签加琥珀色「实验」徽标；顶栏如实提示：沙箱仅模拟部分酒馆接口，依赖完整酒馆 API/DOM 的插件可能空白/不完整
- 对外文案按双版规范：用户可看版（简、如实、不吹）见 `RELEASE_NOTES.md`；本文件为内部详细版

### 🧱 CSP 拦截预览脚本（改用独立 `app://` 内存路由）

- 根因：生产 CSP `script-src 'self' app:` 无 unsafe-inline，`srcdoc`/`data:`/`blob:` iframe 继承父页 CSP → 预览全部内联脚本被拦
- `main.js`：新增 `previewStore`（Map，上限 32 份/5MB）+ `setPluginPreview`；`registerAppProtocol` 增加 `/__jsk_preview__/` 前缀内存路由（命中直接返回 HTML，不落盘）；`onHeadersReceived` 对预览路径跳过 CSP 注入
- `preload.js`：暴露 `setPluginPreview(html)` IPC；`PluginWorkspace.vue`：`previewState` 由 `html`(srcdoc) 改为 `url`(src)，生成 HTML 后经 IPC 换独立 `app://` URL

### 🧩 插件空白（补齐宿主 DOM 官方挂载点）

- 根因：`buildHostDom()` 缺 SillyTavern 官方挂载容器，`$('#token_counter_wand_container')` 等 `append()` 落到空 jQuery 对象 → 静默失败 → 空白
- 对齐官方 `public/index.html` + `templates/wandMenu.html` 补齐：`#extensionsMenu` 内 15 个 `*_wand_container`；`#extensions_settings`(16) + `#extensions_settings2`(16) 个 `*_container`（memory→`#summarize_container`、tts→`#tts_container`、translate→`#translation_container`）；新增 `#leftSendForm`、`#zoomed_avatar_template`（memory doPopout 复用）

### 🔒 内容净化管线（对齐官方 chats.js / templates.js）

- `escapeHtml` 补五字符 `& < > " '`（此前漏 `'`，对齐 utils.js）
- `renderExtensionTemplate`：渲染后默认 `DOMPurify.sanitize`（可显式传 `false` 关闭）
- `messageFormatting`：补全 `makeHtml → encodeStyleTags → DOMPurify.sanitize(MESSAGE_SANITIZE + ADD_TAGS:['custom-style']) → decodeStyleTags`；新增 `encodeStyleTags`/`decodeStyleTags`（`hostStubPure.js` 纯函数，字符串级等价实现：去 `@import`/含 `://` 声明、类名加 `custom-` 前缀、普通选择器加 `.mes_text` 前缀）
- 内联真实 DOMPurify UMD（`purify.min.js?raw`）作为净化引擎

### 🧪 测试

- 新增 6 组纯逻辑单测（escapeHtml 五字符 / encodeStyleTags / decodeStyleTags 还原+前缀+去外部资源），全量 128 用例通过

---

## 🧩 v2.2.3 —— 插件工作区 + 内置大分类定制 + 效果页渲染修复

> 背景：新增「插件」Tab，支持把 SillyTavern 插件（酒馆助手 JSON 脚本 / 用户脚本 / SlashRunner 命令 / 扩展工程）纳入工具统一管理，并在工具内模拟酒馆运行、预览插件效果，无需导入真实酒馆。同时开放内置 18 大分类的自定义（改名/删除/恢复），并修复「效果」页沙箱预览的渲染失败问题。

### 🧩 侧边栏新增「插件」Tab

- 预设 Tab 后新增「🧩 插件」Tab（violet 配色），计数徽标实时显示插件数
- 接入方式：`📂 打开插件目录`（本地扫描）；原「Git 仓库链接导入」已剥离封存（详见 `docs/技术支持/世界书与卡片/代码片段-Git导入封存.md`）
- 插件列表：类型徽标（酒馆助手/用户脚本/命令/扩展）、来源标注、简介摘要、右键菜单（定位/删除）

### 🧬 插件形态归一（`js/utils/pluginScanner.js` 纯逻辑，可单测）

- 识别四类来源：酒馆助手 JSON 脚本（`{id,name,info,content,buttons[]}`）、带 `==UserScript==` 头的注入脚本、`SlashRunner.registerCommand` 命令脚本、扩展工程（`manifest.json` + `dist/*.bundle.js`）
- 内容形态判别 `detectScriptKind`：A=jQuery 注入 / B=userscript 头 / C=SlashRunner 命令
- `manifest.json` 入口解析 `resolveManifestEntries`：兼容 `entry/main/js/index/css` 与原生 `extensions[]` 多字段命名
- 预览资源挑选 `resolvePreviewAssets`：从文件树去重挑出 js/css
- 新增 9 组单测（detectScriptKind / isPluginJson / isExtensionManifest / normalize*/ resolve* 等），全量 90 用例绿

### 📄 / ✨ 工作区双选项卡（`js/components/PluginWorkspace.vue`）

- `📄 代码`：散落脚本/酒馆助手直出源码；扩展工程展示文件树 + 源码只读查看器
- `✨ 效果`：沙箱 iframe（`sandbox="allow-scripts"`，无 `allow-same-origin`）内模拟酒馆运行，渲染插件注入的悬浮球/按钮/面板

### 🧪 酒馆宿主桩（`js/plugins/hostStub.js`）

- 迷你 jQuery 兼容层（`$`/`jQuery` 的 DOM 增删查改、事件、ajax stub）
- `eventSource` / `SlashRunner` / `extension_settings` / `saveSettingsDebounced` 等常用全局 stub
- `GM_*` userscript 空实现 + 内存 localStorage（data: URL 沙箱下原生 localStorage 不可用）
- 宿主 DOM 骨架（`#chat` / `#options` / `#right-nav-panel`），达基线「悬浮球出现 → 点击弹面板」

### 🔒 安全与 IPC（`main.js` / `preload.js`）

- 新增 `plugin:scan` / `plugin:readFile` 两个 IPC
- 路径白名单校验（`isPathAllowed`）、文本类型限制、脚本 2MB 体积上限

### 🔄 启停与记忆

- `localStorage` 记忆上次插件目录，启动自动静默恢复扫描

### 🛠️ 内置 18 大分类自定义（改名 / 删除(隐藏) / 恢复）

- `tagCategories.js` / `TagCategoryModal.vue`：内置大分类开放改名、删除（=隐藏，非物理删）、一键恢复默认
- `useConfigPersistence.js`：内置分类定制持久化（`app_config.json`），重启不丢
- 新增独立 Electron CDP 端到端脚本 `scripts/tools/builtin-cat-test.mjs`（改名/删除/恢复/清理全链路）

### 🔧 效果页沙箱预览渲染修复（`Unexpected token ':'` 根因消除）

- **路径分隔符匹配 bug**（`pluginScanner.js`）：`manifest.js` 声明正斜杠 `dist/index.js`，而 `collectExtensionFiles` 生成反斜杠路径，`endsWith` 失配 → bundle 读不到、回退相对路径。统一 `/` 归一后再比较
- **宿主桩补齐全局 API**（`hostStub.js`）：`getPresetManager` / `reloadMarkdownProcessor` / `characters`（数组） / `#send_form` 节点——消除扩展 bundle 顶层立即执行时的运行时崩溃
- 三种插件形态（真实扩展 bundle / 样例 bundle / SlashRunner 散落脚本）经独立 Electron 复现全部 0 错误、正常渲染

---

## 🧹 v2.2.1 —— 历史外来标签一键清洗（Bug 修复版）

> 背景：`导入时忽略卡片自带标签` 开关只对「新导入」生效。开关开启前导入的历史卡，其外来标签已被旧逻辑收编进 `customTags` 并永久写回 PNG（`persistCardUpdate` union 回写），且全局标签池无条件聚合 `customTags` → 表现为「开关似乎无效」的体感残留。

### 🧹 新增「清洗历史外来标签」一键工具（设置菜单，`useTags.cleanForeignTagsFromLibrary`）

- 全库扫描词表外的外来标签（`customTags` 与原生 `data.tags` 双清，兼容 V1 字符串形 tags）
- 白名单 = 系统/常用标签库 + 自动打标规则标签 + 用户手动归类过的标签 + 自定义关键词库（大小写不敏感，兼容手动归属存小写键）
- 确认前预览将清除标签数与受影响卡片数；确认后逐张物理落盘（复用批量进度 Toast 与 `runWithProgress`）
- 保留策略：如需保留个别词表外标签，先将其加入「系统/常用标签库」再执行本清洗

### 📝 开关文案澄清

- 设置菜单开关副文字改为「仅对新导入的卡片生效；历史残留请用下方清洗工具」，消除「开关无效」误解

### 🤖 AI 归类转正 + 自动建类增强（原「实验」标记移除）

- 背景：AI 归类原只允许输出现有分类 key，模型给出的「不在现有分组」的分类名会被强制回 other 丢弃（`TagCategoryModal` 345 行）
- `resolveTagCategoryTarget`（tagCategories.js）：归一 AI 返回值——命中内置 key/中文名、自定义 key/name → 用现有；其余经合理性过滤（限 12 字内、拒绝纯符号数字）→ 标记为新分类候选
- 判定纪律改「按语义成组自拟」：多个作品/IP/专名可聚成同一自拟简洁中文类名（如多个游戏→「游戏角色」、多部动画→「番剧动画」）统一承接；孤立专名/散杂标签仍 other，绝不单标签自造类
- 建议视图：未命中的行标「🆕 新建」徽标 + 高亮，下拉新增「🆕 将自动新建」分组可改；应用时自动 `addCustomTagCategory` 建类并把标签归入（建失败回退现有或保留 other）
- 移除 `TagCategoryModal` 全部 4 处「实验」标记，AI 归类转正

### 🔧 修复：自定义分类 key 碰撞 + 同名规范化（★ 相似 BUG 全查）

- 根因：`addCustomTagCategory` key = `Date.now().toString(36)`，同一毫秒连续建多个分类（AI 一次应用连建必触发）→ key 碰撞、不同名分类共用 key、标签归属错乱/UI 重复条目
- 修复：key 追加随机段；`normalizeTagName`（零宽/全角空格/NBSP 折叠）判重；`addCustomTagCategory` 幂等（同名返回已有 key）；`mergeDuplicateTagCategories` 合并同名变体并迁移归属；`ensureUniqueCustomCategoryKeys` 修复历史同 key 条目
- 相似 BUG 全仓扫描：其余所有时间戳 key/uid 生成均已带随机段，无同类隐患
- 测试：新增 key 唯一/规范化/幂等/合并用例（全量 78 用例绿）

---

## 🏷️ v2.2.0 —— 标签大分类体系 + 自定义大分类 + 实验·AI 归类（功能版）

### 🗂️ 标签大分类体系（18 大分类 + 折叠 + 向量辅助）

- 标签云按 18 大分类分组（人物关系/身份职业/性格特质/角色设定/外貌身材/情境场所/时代背景/力量体系/题材世界观/种族物种/情感基调/故事剧情/内容分级/性玩法/玩法类型/卡片功能/文风语言/其他），分类可点击折叠
- 四级归类策略：精确特例 → 斜杠复合词首段 → 关键词规则 → 向量语义兜底（阈值 0.35）
- 单字词精确特例防子串误伤（ai→卡片、sm→性、jk→学生、cot→提示链等）
- 🔧 规则层记忆化缓存：大库标签反复分组从「扫上千关键词」降到 O(1)
- 万卡库（11186 张）1520 个真实标签 7 轮深度收编：「其他」1037 → 236（约 78% 覆盖率）

### 🛠️ 自定义大分类 + 手动批量归属（`TagCategoryModal.vue` 新弹窗）

- 分类弹窗：新增/重命名/删除自定义分类；删除自动清其下标签归属；重启持久化（`app_config.json`）
- 目标分类驱动批量勾选：先选目标分类 → 勾选/子串全选 → 一次批量归入，落盘一次不卡
- 手动归属优先级最高，覆盖自动/向量分类；分组展示插在「其他」之前

### 🧪 实验 · AI 大模型归类（规则即提示词）

- 把 18 分类语义 + 自定义分类 + 判定纪律编译成 System Prompt，分批（120/批）调用已配置大模型给「其他」标签归类
- 结果逐条下拉核对后应用（不盲信模型）；作品/IP/人名等专名强制归「其他」
- ⚠️ 实验特性：依赖本地 API 中转可用性；主进程请求加 120s 超时保护（防黑洞挂死）

### ⚡ 性能与修复

- 启动后索引/Token 预热等蒙版淡出后再执行，不再抢首屏（拖动跟手）
- `package.json` build:web 修复：`web` 目录不存在时 `&&` 短路导致 vite 不构建

---

## 🔧 v2.1.3 —— 标签持久化 / 向量模型 / 漏斗协同 / UI 性能修复（Bug 修复版）

### 🐛 标签持久化彻底修复（重启不丢失）

- **子文件夹卡标签重启丢失**（`useCardCrud.js` `processAutoTagsAndCategory`）：`subFolder` 分支直接 `return` 跳过覆盖层恢复 → 位于分组文件夹的卡 customTags 重启后丢失。修复：物理文件夹只管分类，标签仍按覆盖层恢复（与根目录分支同口径）；实测 `app_config.json` 覆盖层有 66 条标签数据，此前只是加载时不恢复
- **分组重命名标签丢失**（`useCardGroups.js` `renameCurrentCategory`）：物理重命名文件夹后子卡 path 前缀变化，覆盖层 key 未随路径迁移（`migrateOverlayKey` 只在单卡移动时调用）。修复：重命名后、`refreshLibrary` 前批量迁移该分组下所有卡的覆盖层 key（旧目录前缀 → 新目录前缀）+ 立即落盘
- **落盘加固**：① `persistCardUpdate` 物理写盘失败时立即强制 `syncConfigToDisk()`（不走 500ms 防抖）；② `useAITools` AI 打标全部完成后强制立即落盘一次（不依赖防抖 + beforeunload）

### 🏷️ sanitizeImportedTags 开关全链路修复（4 处绕过）

- 开关此前只在导入路径生效；显示/搜索/索引层无条件合并原生 `data.tags` → 开关"失效"
- 修复：`SidebarPanel.vue listTags` / `App.vue activeCardTags` / `useSearch.js extractCardTags(ignoreNative)` / `App.vue rebuildSearchIndex` 全部接入开关

### 🧠 向量模型有效化（`main/vectorManager.js` + `useAITools.js` + `AITagModal.vue`）

- 阈值 0.65 → 0.35（三处对齐）；标签展开为描述句「这是一个关于X的故事」再嵌入（展开文本作缓存 hash 输入，模板变自动重建缓存）
- 实测：长文 vs 短标签命中率 0% → 80%，误报基线最高 0.307（0.35 安全）

### 🔄 三层漏斗协同（`useAITools.js` `startAITagging`）

- 规则命中卡 `ruleHitIds` 不再跳过向量层：`vectorTargetIds = [...rulePassedIds, ...ruleHitIds]` 全部进向量语义补充；规则+向量都未命中才交 LLM
- 关键契约：`batchMatch` 对每张传入卡都返回 result（未命中 `tags: []`），前端按 results 重建 `llmTargetIds` 不丢卡

### ⚡ UI 性能（`HeaderBar.vue`）

- 字号滑块改「草稿值 + 松手提交」：拖动只更新滑块+数字，松手才写全局 `appSettings` → 不再每帧触发 `--ui-fs/--workspace-fs` 全页面 reflow + localStorage 写入

### 🧪 测试基建

- `package.json` test 脚本限定 `test/**/*.test.mjs`（`node --test` 默认会把 `scripts/tools/live-vector-test.cjs` Electron 脚本误收集）
- `cardCrud.test.mjs` 优先级链①断言更新：subFolder 卡分类取文件夹名，但标签恢复 overlay（匹配修复后新行为）

---

## 🔧 v2.1.1 —— 换组/标签/列表刷新修复（Bug 修复版）

### 🐛 换组修复

- **右键换组改为已有分组选项选择弹窗**（`OptionSelectModal.vue` 新组件）：从预设 + 自定义分组下拉选择，避免手输名称与物理文件夹不一致导致换组失败；底部保留新建分组；批量移动分组同步升级（`useCardGroups.js` `buildGroupOptions` 组装分组选项，预设用中文名、自定义用原名）
- **编辑器分组下拉回滚修复**（`EditorPanel.vue` + `useCardGroups.js`）：library 为 shallowRef，setter 修改内部 category 不触发 computed 重算，`handleCardCategoryChange` 读 getter 缓存旧值 → 移回旧分组（下拉回滚）。改为 `@change` 直接传目标值，不依赖 getter 缓存；失败回滚保留真实原分类

### 🧬 同类 shallowRef 未 flush bug（3 处，`App.vue`）

- `updateName`（重命名）：修改 `libItem.name` 后未 flush → 列表卡片名不刷新 → 加 `triggerRef(cardData)` + `triggerRef(library)`
- `replaceCardImage`（换卡图）：修改 `path/avatar` 后未 flush → 列表头像/文件名不刷新 → 加 `triggerRef(library)`
- `saveToLocalDisk`（保存）：回写 `_mtime/_size` 后未 flush → 「修改时间/大小」排序不刷新 → 加 `triggerRef(library)`

### 🏷️ 标签一致性修复

- **编辑器标签区合并原生 data.tags**（`App.vue` `activeCardTags`）：此前只读 `customTags`，而部分卡（命中 localStorage 手动分类等分支）加载时 `customTags` 为空但 `data.tags` 有标签 → 编辑器标签区空白而列表正常（实测 34/73 卡受影响）。改为合并 `customTags + data.tags`（与列表 `listTags` 口径一致）
- 排查确认：AI 打标 `applyAutoTags` / 手动 / 批量 / 全局标签全部双写（customTags+data.tags）；`persistCardUpdate` 以 customTags 为权威列表同步删除且不误删原生 data.tags；搜索索引 `extractCardTags` 三源合并；加载覆盖层命中时 `data.tags ∪ overlay.tags` 合并不丢

### 🎨 侧边栏标签展示（增强，`SidebarPanel.vue`）

- 列表头部新增「🏷️ 标签」显示开关（localStorage 持久化，可关掉节省空间）
- 列表项「+N」展开显示全部标签（indigo chips），「▲收起」收起
- 选中态标签高对比配色：选中（`bg-blue-600`）时标签 chips 改深蓝底白字（`bg-blue-900/70 text-white`），解决蓝色选中背景看不清字体

### 🚀 性能

- `updateName` 列表刷新改 150ms 防抖（`flushLibraryAfterNameChange`）：避免万卡下每击键同步重算 `filteredLibrary` 全量排序造成输入卡顿；`rebuildSearchIndex` 本身有 100ms 防抖 + `buildTaskId` 取消合并

---

## ✨ v2.1.0 —— 可配置规则 + 智能查重 + 万卡性能优化（覆盖发布）

> 内部详细版（对外精简版见 RELEASE_NOTES.md v2.1.0）

### 🎛️ 自动打标规则可配置化（全新）

- `cardLoader.js`：`defaultAutoTagRules` 38 条系统预设（世界观/题材、种族/物种、人物类型、性格/关系 4 组）+ `compileAutoTagRules(custom)` 编译 = 系统预设全部 + 用户自定义（同名覆盖）+ `autoTagKeywordCandidates` 关键词候选库
- `AutoTagRulesModal.vue`（新组件）：「系统预设 / 自定义」双 Tab —— 系统预设按组分开展示（默认全部生效）；自定义规则增删改（名称 + 正则实时生效）；自定义关键词库管理（添加/移除/去重）
- 入口：`AITagModal.vue` 向量引擎区底部「📝 管理规则表」（系统预设已内置，可自定义）
- 持久化：`autoTagRules` / `customKeywords` 落盘 `app_config.json`（useConfigPersistence payload 增加）
- 消费：`useAITools`（AI 打标三层漏斗第一层）/ `useCardCrud`（导入自动分类）由 App.vue 注入编译结果

### 🧠 小型本地向量引擎（全新 · 三层漏斗第二层：免费离线语义匹配）

- 模型：`Xenova/paraphrase-multilingual-MiniLM-L12-v2`（多语言语义向量，支持中文，量化版约 113MB，完全本地离线推理）
- 定位：AI 打标三层漏斗 **① 规则 → ② 本地向量语义匹配 → ③ LLM API**，规则未命中但语义相似的卡片由向量层免费打标，**不消耗 Token**
- 推理架构：`main/vectorManager.js` 调度 `main/vectorWorker.js`（worker_threads）执行 ONNX 推理（onnxruntime-node），主进程零阻塞
- **标签向量索引持久化**：`vector_index_cache.json`（模型版本 + 标签池 sha256 双校验），重启不重算；批量匹配 500 卡/块 + 32 条/批推理防序列化瓶颈
- **三源下载自动切换**：hf-mirror 国内镜像 → HuggingFace 官方 → GitHub 仓库分片兜底（onnx 113MB 切 8 片 + gh-proxy/ghfast 代理加速），注入浏览器 UA 绕过 hf-mirror 连接重置，断点续传 + 超时保护
- UI（`AITagModal.vue`）：启用开关、模型状态（就绪/缓存大小）、下载进度（多源标识）、相似度阈值滑条（默认 0.65）、每卡 TopK（默认 3）、一键删除缓存；向量阶段进度合并进打标进度条

### 🧬 智能查重全面升级（同名 + 内容级 + 预设）

- `useDedupe.js` 重构扩展：同名查重按名称聚类 + 批量 `getFileStats`（空安全保护）+ 一键清理移回收站（失败回滚提示）
- `ContentDedupeModal.vue`（新组件）：**内容级版本查重** —— 跨名称识别改名/复制的相似内容（内容指纹，与名称无关）
- `PresetDedupeModal.vue`（新组件）：**预设查重** —— 按预设名聚类 + 采样参数指纹（`prompts` 数字键升序规范化，避免字典序 "10"<"2" 误判）+ 提示词正文比对 + 推荐保留排序（提示词更全/参数更丰富/更新）+ 一键移回收站
- `DiffModal.vue`：差异对比类型图标支持（世界书 📖 / 预设 ⚙️ / 角色卡 🃏）
- `HeaderBar.vue`：智能查重入口「🔍 同名查重与版本清理」/「🧬 版本查重：跨名称识别相似内容」，目标标签随当前视图（角色卡/世界书/预设）动态变化
- `SidebarPanel.vue`：更多工具折叠整理

### 🚀 万卡性能优化（v2.2/v2.3，真实 11.5GB / 11186 张实测）

- 主进程扫描：`walkLibraryDir` 文件元数据 stat 由逐文件串行改为 **128 路批量并发**（STAT_BATCH + flushStatQueue，万卡扫描 1.5s）
- **PNG 内嵌提取缓存**：按 path+mtime+size 缓存提取结果到 `embed_cache_N.json`（LRU 上限 + 单条>512KB 跳过 + 分片原子写防 JSON 超限），二次启动免重读 PNG 头部
- 批量读取 IPC：READ_BATCH 64→128（主进程）/ 256（渲染层），解析并发 8→16
- **拉取-解析流水线预取**：批量拉取（IO）与并发解析（CPU）重叠执行
- **Web Worker 多线程解析**（`cardParseWorker.js` 新）：JSON.parse + 血统鉴定 + 规范化搬到 Worker 线程，与主线程组装双线程并行（Worker 不可用自动回退）
- `normalizeCardData(noClone)`：批量加载路径原地规范化，省 1 万次 structuredClone 深拷贝
- **自动打标写盘降噪**：仅「真正新增的标签」才落盘（已存在标签不重写 PNG，首启后二次启动零写盘）
- 实测：渲染解析 46.7s → 31.4s，蒙版淡出 46.7s → 33.2s

### 🐛 Bug 修复

- **中文搜索完全失效**（searchIndex.js）：`_tokenize` 中文字符判断 `\/\u4e00-\u9fff\/` 缺少方括号 → 中文 token 全部丢弃 → 中文搜索返回全库（v2.0.0 引入）。修复为 `/[/\u4e00-\u9fff/]`，修复后「赛博」检索 10000→371 正确命中
- `test/cardCrud.test.mjs`：补充 `autoTagRules` mock（`compileAutoTagRules(null)` 系统预设），46/46 全绿

---

## ✨ v2.0.0 —— 预设管理 + 九种排序 + 千库扫描提速（覆盖发布）

> 内部详细版（对外精简版见 RELEASE_NOTES.md v2.0.0）

### ⚙️ 预设管理引擎（全新）

- `usePresets.js` + main.js（`preset:scan` 异步扫描 / `preset:save` / 回收站）+ preload 4 API + App.vue / EditorPanel / SidebarPanel 全新「预设」页签
- 预设深度编辑器：脚本 / 正则分区编辑（`presetScripts` / `presetRegexScripts`，启用开关、折叠、说明字段、增删），渲染型脚本沙箱 iframe 渲染预览（`sandbox="allow-scripts"` 隔离）
- 预设管理操作：重命名 / 复制副本 / 移入回收站 / 批量导出

### 🔀 排序功能全面升级（9 种排序方式，`useSearch.js` sortList 重构）

- 排序选项：importTime 导入最新 / time 本地文件最新（mtime+ctime 取较新）/ name A-Z 正序 / nameDesc A-Z 倒序 / mtime 修改时间 / ctime 创建时间 / sizeDesc 大小倒序 / sizeAsc 大小正序 / tokens Token
- 排序键：`_mtime`（物理 mtime）/ `_ctime`（物理 birthtime）/ `_size`（物理字节数）/ `_importTime`（首次入库持久化）/ 全部纯本地文件级
- `Intl.Collator('zh-Hans-CN', {numeric:true, sensitivity:'variant'})` 拼音 + 数字自然排序；稳定链 `路径→文件名→id` 兜底，重扫/重启/升级顺序完全确定
- 导入时间持久化：`cardImportTimes` 映射落盘 `app_config.json`（useConfigPersistence payload 增加）；A-Z 倒序整体取反（含稳定链翻转，互为精确逆序）
- Token 排序：`tokenCache.js`（WeakMap 缓存 + stats）+ Schwartzian transform 预计算

### ⚡ 搜索性能升级（`searchIndex.js`）

- 高性能倒排索引：`buildAsync` 异步分片构建（requestIdleCallback / setTimeout yield），倒排 Map + WeakMap 文本/标签缓存

### 🚀 扫描性能大幅提速（main.js）

- 世界书 / 预设扫描：`scan_cache.json` 增量缓存（mtime 未变且已知无效则跳过）+ 32 路并发 JSON 解析 + >512KB 先读头 64KB 关键字预检 + 深度限制（世界书 5 层 / 预设 2 层）+ `skipFolders` 黑名单目录剪枝
- PNG 内嵌提取：`extractPngEmbedded` 64 路并发批量提取（EMBED_BATCH=64，批间让出事件循环），walkLibraryDir 只标记 `_needsEmbed` 不再串行逐张解析

---

## ✨ v1.8.9 —— 状态栏渲染预览 + 世界书导入导出 + 显示修复（覆盖发布）

> 内部详细版（对外精简版见 RELEASE_NOTES.md v1.8.9）

### 📊 状态栏渲染预览器（新功能，`useStatusbarPreview.js` + App.vue + EditorPanel.vue）

- **背景**：酒馆聊天中「状态栏」是把 AI 输出的 `<status>` 文本块经卡内正则脚本渲染成 HTML 面板的常见玩法，但调样式必须反复"改脚本→保存→进酒馆→发消息"验证
- **能力**：
  1. 自动识别「渲染型脚本」（未禁用 + 替换串含 HTML 标签），列出供勾选参与预览
  2. 正则引擎模拟：`parseRegexPattern` 兼容 `/pattern/flags` 与裸 pattern，强制补 `g` flag（与酒馆全局替换一致），非法正则跳过不炸预览；`$1` 捕获组由 `String.replace` 原生展开
  3. 双视图：✨ 渲染效果 / 📄 替换后源码；渲染结果经 DOMPurify 白名单清洗（`FORBID_ATTR` 全事件属性 + `ALLOWED_URI_REGEXP` 禁外联，与 `renderSafeHTML` 同策略）
  4. 内置模板一键注入：`STATUSBAR_TEMPLATE`（V2/V3 字段双写 `findRegex/find_regex`、`replaceString/replace_string`，`placement:[2]` 作用于 AI 输出，深色渐变面板样式），重复注入按 `<status>` 特征拦截
  5. 脚本勾选状态：`enabledScriptUids` 数组 + `watch(renderableScripts, immediate)` 自动纳入新脚本，`toggleStatusbarScript`/`isScriptEnabled` 配套- **📚 15 套渲染模板库**（`js/utils/statusbarTemplates.js`）：dark-rpg / cyber-hud / 江湖 / cozy / ghostly / mini / pixel / relation / log / card / wave / mind / star / lord / theme，每套内置图标/配色/动画，点击卡片注入正则脚本
- **📜 11 套世界书指令模板（三合一）**（`js/utils/statusbarPromptTemplates.js`）：通用三合一 ⭐ + 10 套主题（奇幻/克苏鲁/赛博/武侠/星际/黑暗/日常/领主/怪物/时间），每套均为「初始值定义 + 显示格式 + 数值更新规则」三合一条目，点击注入为内嵌世界书常驻条目（keys 留空 / constant / 插入深度 0）
- **模板库折叠**：渲染模板库与世界书指令模板库各自可折叠收起- **接线**：App.vue 引入 composable + tabs 新增 `{ id:'statusbar', name:'状态栏', icon:'📊', badge: renderableScripts.length }` + ctx 暴露 9 项；EditorPanel 新增完整 UI 区块（标题栏/脚本勾选/输入区/预览区 + 空状态引导注入按钮）
- **TDZ 安全确认**：`tabs` computed（L1396）引用 `renderableScripts`（L3486 声明）——computed 惰性求值，全文件仅 L1411 引用 `tabs.value`（同为惰性），onMounted/watch 均异步，无同步访问路径，无 TDZ
- ✅ CDP 实测全过：Tab 切换 / 脚本识别 / 勾选切换（true→false→true）/ 模板注入完整链路 / 重复注入防重 / `<status>` 渲染成面板无残留

### 🌍 世界书库显示修复（commit 332c437 / df3b78b）

- **触发词被当名字**：世界书库 IDE 列表原主显示 `formatKeys(entry.key)`（触发词大字加粗），名字 comment 为空时不显示 → 视觉错乱。改为名字主显示（`comment || name || '未命名词条'`）+ 🔑 触发词副显示；`WbImportModal.vue` 导入弹窗同款修复
- **名字输入框标签**：库 IDE 名称输入框原标「📝 备注 (Comment)」误导用户以为名字不可改 → 改为「📝 名称 / 备注 (Comment)」与角色卡内嵌一致
- 根因核实：外部导入世界书源数据 comment 为空/comment==key 属源数据问题，本应用导入/转换逻辑从不把 key 写进 comment（已全量核对 5 处 comment 赋值点）

### 📥 世界书导入导出（上一轮 v1.8.9，trae/agent-Fxvvsf 分支合入）

- 从世界书库导入词条到角色卡（复用 WbImportModal，与「📤 提取为世界书」双向闭环）
- 导出条目名缺失修复：`name → comment` 映射 + `insertion_order → order` 回退（useWorldbookExtras.js）

---

## ✨ v1.8.5 —— 千卡库性能大修 + 安全加固 + 全面 BUG 修复

> 内部详细版（对外精简版见 RELEASE_NOTES.md v1.8.5）

### 🚀 性能优化（针对「上千卡片启动缓慢、崩溃、白屏、未响应」）

- **主进程扫描异步化**：库目录递归扫描改为异步分片（每 25 项让出事件循环），千卡库扫描不再阻塞主进程
- **自动打标 I/O 风暴治理**：启动加载期只收集变更、加载完成后低并发后台落盘——旧版启动 = 千张卡 × (整 PNG 读回 + 重写 + 快照备份) 的 I/O 风暴拖到分钟级，现 UI 秒开
- **卡片分块加载**：批量导入/加载用暂存数组解析，每 500 张分块合并库列表
- **Token 估算缓存**：WeakMap 按卡缓存估算结果
- **tokens 排序预计算**：Schwartzian transform 预计算后排序

### 🛡️ 安全加固

- **wb:scan 白名单自扩权后门修复**：必须通过「世界书指纹验证」（目录内存在有效世界书）或本会话真实选择才授权
- **wb:restoreSnapshot 路径越界封堵**：快照路径必须位于 userData 备份目录内（堵死「任意本地文件读取」）
- **符号链接/junction 环路防护**：4 处递归扫描 realpath 去重

### 🐛 BUG 修复

- 盘符根目录库全库 403（`isPathUnder` 统一判定）
- 配置损坏误迁移（损坏时保留原文件、以默认值运行）
- 保存后 mtime 回写防「刷新库」全量重写死循环
- 切库后孤儿编辑面板重绑（Ctrl+S 不再保存失败）
- 回收站同名互覆（`时间戳_序号_文件名` 命名）
- PNG 多 chara 块救援（首块损坏继续扫后续块）
- 原子写入全覆盖（tmp 唯一命名 + rename，中断不产生半截文件）
- file:readBuffer/readText 异常兜底
- 下载体积前置校验（Content-Length 拒绝超大文件）
- 多条 system 提示词拼接保留
- 世界书字典形态 entries 补齐（JSONL/JSON 导入 + 全库词条搜索）

### 📸 世界书快照增强（本次未提交增量，随下次打包生效）

- **修复「回滚快照无限增长」**：旧版每次回滚都无条件备份当前版本且从不清理，反复回滚时列表只增不减——统一 `backupWorldbookSnapshot` 三防：①内容哈希去重（已留档跳过）②超量自动清理（`snapshotConfig.maxSnapshots`）③备份失败向上抛出（防止未留档版本被覆盖丢失）
- **新增 `wb:deleteSnapshot` IPC**：双保险校验（必须位于 userData 世界书快照目录内 + 文件名符合快照格式），防任意文件删除原语
- **快照弹窗单条删除**：WbSnapshotModal 每行新增 🗑️ 按钮（confirmDialog 确认 → IPC 删除 → 本地列表移除）

---

## ✨ v1.8.4 —— 修复「导入 JSON 角色卡导致角色栏消失/空屏崩溃」（character_book 脏形态全链路防御）

> 内部详细版（对外精简版见 RELEASE_NOTES.md v1.8.4）

### 🐛 核心修复

- **根因**：部分 JSON 角色卡的 `character_book`（内嵌世界书）为特殊形态——①`entries` 为字典对象（`{ "0": {...} }`）；②`character_book` 本身是数组（老 V1 嵌入格式，此时 `.entries` 命中数组原型方法）。旧写法 `book.entries || (Array.isArray(book) ? book : [])` 分别拿到「字典对象」和「函数」，后续 `.forEach`/`JSON.stringify().toLowerCase()` 直接 TypeError
- **症状链**：侧栏每张卡的 Token 徽章渲染调用该函数 → 渲染抛错中断 → 角色栏整体消失/空屏；卡已复制入库 → 每次重启复现
- **修复**：新增 `extractBookEntries()` 统一安全提取（数组优先识别避开原型方法陷阱 → entries 数组 → 字典 `Object.values`；脏条目过滤；任何形态永不抛错），**全链路接入 9 处消费点**
- **浏览模式加卡片级 try/catch 兜底**：任何未来脏卡只跳过该卡并告警，列表永不整体崩溃
- 新增 5 个回归单测锁定此陷阱（含数组原型方法陷阱用例）

---

## 🕰️ 早期版本纪要（v1.0 ~ v1.6.1）

> 本节保留 2026-08-09 ~ 08-14 的开发纪要（**会话 → 版本 → 做了什么**），供追溯「某个功能/修复是什么时候进来的」。
> 缺陷与坑的完整条目见 `docs/bugs/`（含「历史修复速览」一节）；v1.6.2 起的版本细节见本文档上方各段。

| 日期 | 版本 | 落地内容 |
| --- | --- | --- |
| 08-09 | v1.0 | 初版功能测试与打包流程建立；卡片导入/解析/编辑/标签/分组/关系图谱雏形 |
| 08-10 ~ 08-11 | — | 部分功能暂缓、打包产物归置 |
| 08-12 | v1.2 ~ v1.3 | 三主题（dark/slate/light）、路径记忆、侧边栏瘦身、词条 IDE 折叠、右键菜单增强（打开文件夹/复制/打标/回收站）、世界书查重引擎、版本更新检测、启动防闪烁、分类持久化、标签中英切换、批量标签弹窗、全局深度搜索、快照与回收站、一键导出整合包、多语言分组、关系图谱多轮升级、Token 估算器、全局资产中心、系统/全局标签库、系统快捷过滤（`has_lorebook`/`has_regex`）、P0 加固（CDN 本地化 `vendor/`、崩溃兜底）、P2 API 鉴权可配置 |
| 08-13 | v1.3 ~ v1.4 | **世界书双引擎**（`appMode` characters\|worldbooks）、词条级 Entry IDE、智能查重与版本清洗、高分屏 DPI 适配、世界书库文件夹导入/删除/克隆/右键菜单、世界书分组（`wbCategoryMap`）持久化、统一 IPC 落盘拦截器、世界书严格防伪 `isValidWorldbook`、Shift 连选错位修复、卡片高亮改对象引用比较、360 锁 `app.asar` 的 `dist_new` 绕法；「三连 BUG」审查（确认多为误报） |
| 08-14 | v1.5 | **工程化大升级**：Vite + Vue3(SFC) + Tailwind CLI（`index.html` 模板迁入 `App.vue`，2047 行模板 + 4676 行 setup；vue 需完整版 alias；**勿加 `type:module`**；ECharts npm 化）；SFC 化十步走（拆出 21 个子组件 + 根，全程 `provide/inject` ctx 共享）；列表/网格双视图；全屏拖拽导入遮罩（深度计数器）；防系统打开图片加固（`will-navigate` + `setWindowOpenHandler` + `draggable=false`）；AI 一键汉化/格式升维；全局 Toast；搜索防抖 + 快捷键；图片懒加载 + 拖拽把手；可拖拽分栏 |

**这一时期沉淀下来的关键教训**（已归档为缺陷条目）：

- Vue 弹窗必须在 `#app` 闭合 `</div>` 之内 → [AR-09](docs/bugs/BUG-架构与渲染.md)
- `window.prompt/confirm/alert` 在 Electron 静默失败 → [AR-02](docs/bugs/BUG-架构与渲染.md)
- IPC 不能传响应式 Proxy → [AR-01](docs/bugs/BUG-架构与渲染.md)
- 组件注册名首字母连续大写无法被 kebab 标签解析 → [AR-10](docs/bugs/BUG-架构与渲染.md)
- 纯 Options API 组件模板不能用模块级 import 的函数 → [AR-11](docs/bugs/BUG-架构与渲染.md)
- Win10 21H2 导入不了任何卡片（IPC 白名单 → 改用 File API） → [DF-01~DF-05](docs/bugs/BUG-数据与文件.md)

## ✨ v1.8.3 —— 全库词条搜索 + 世界书库重设计 + 世界书扩展 + 快照管理增强 + 图谱卡顿修复 + 白名单安全加固

> 内部详细版（对外精简版见 RELEASE_NOTES.md v1.8.3）

### 🔍 全库词条搜索

- 顶栏「🔍 全库词条搜索」：一次性检索**全部独立世界书 + 全部角色卡内嵌词条**，命中结果标注来源，点击直达并高亮

### 🌍 世界书库 UI 重设计 + 扩展

- 侧边栏 4 层布局：搜索独立行 → 操作按钮等宽（合并/查重/全库/折叠）→ 分组导航常驻 → 3×2 统计网格
- 世界书快照（保存前自动备份 + 弹窗查看/一键恢复）
- JSONL 批量导入、批量导出、内嵌世界书提取为独立书
- 词条 IDE 增强：筛选/排序/批量操作/词条体检/上移下移/Token 用量

### 🗑️ 历史快照管理增强

- 删除单个快照（弹窗每行 🗑️，双重安全校验：仅限 `.bak_history` 内 + 快照文件名格式）
- 快照前缀匹配精确化（卡 A 不再误配卡 A_1）+ 9 个自动化单测

### 🚀 关系图谱卡顿修复（v3 + v4）

- 连线预算（300 上限群体 / 3000 条连线裁剪）+ 构建缓存 + loading 遮罩
- v4：头像节点限流（120/60）、过绘制治理（30/18/11px + 标签预算）、位置种子（切换不洗牌）、bigram 预过滤（世界书提速 10-100 倍）
- 修复 `exportGraph`/`graphStats`/`graphBuilding` 漏 ctx 暴露（导出按钮失效/徽标空白/遮罩不显示）

### 🔒 白名单安全加固

- 换卡图/盘符扫描不再误删库根白名单（preAuthorized 守卫，防全库「路径越界」瘫痪）

### 🛰️ 全盘打捞 V3 真伪鉴定

- 黄金标准鉴定（PNG 块级解析 + JSON 可解码 + 有角色名）、IO 优化（头/尾 64KB 预筛）、库内排除（V3.1）、无库收编引导、三路明细
- 修复收编「An object could not be cloned」（Vue reactive 数组传 IPC 未剥离）

---

## ✨ v1.8.2 —— 换卡图 + 链接下载导入 + 下拉菜单 + 静默升级 + 安全加固 + 8 项 BUG 修复 + 代码审查整改

> 内部详细版（对外精简版见 RELEASE_NOTES.md v1.8.2）

### 🖼️ 换卡图（新功能）

- 工具栏 ⚙ 菜单 / 右键菜单「🖼️ 换卡图」：选择新立绘一键替换
- PNG 卡**原地替换**（内嵌 chara/ccv3 数据完整保留）；WebP / JSON 卡自动转标准 PNG 卡
- 主进程新增 `card:replaceImage` IPC + 7 个 PNG 工具函数（buildPngChunk / isCharaChunk / isPNGBuffer / embedCardJSONIntoPNG / calibrateCardData / getCardName / validateCardPNG）
- sharp 可选依赖（N-API 走 ABI 兼容，Electron 下验证通过）

### 🌐 从链接下载导入角色卡（新功能）

- 顶部「🌐 链接导入」+ 文件菜单入口
- 主进程 `card:downloadFromUrl` IPC：`net.fetch` 走系统代理下载 → PNG/JSON 校验 → 落盘卡片库（同名跳过不覆盖）
- 支持 PNG 卡（内嵌 chara/ccv3 块）与 JSON 卡；20MB 上限；非角色卡文件明确报错
- 进度提示用非阻塞 toast（避免模态框阻塞导致「下载中」卡死）

### ⚙️ 编辑器工具栏下拉菜单

- 7 个操作按钮（汉化/升维/快照/换卡图/保存/导出/删除）收进 ⚙
- `<Teleport to="body">` + fixed 定位 + 全屏透明遮罩：彻底解决遮挡 / 裁剪 / 层级问题

### 🔧 更新后静默升级（新功能）

- **根因定位**：真正导致「更新 = 重装向导」的不是 oneClick，而是 `sys:installUpdate` 里**无参 `quitAndInstall()`**——`isSilent` / `isForceRunAfter` 默认均 false → 以非静默方式运行安装器（assisted installer 弹界面）、装完不自动重启
- **最小修复 1 行**：`autoUpdater.quitAndInstall(true, true)`（`isSilent=true` 静默升级；`isForceRunAfter=true` 装完自动重启）
- 首次安装自定义目录已支持：`oneClick:false` + `allowToChangeInstallationDirectory:true`（assisted 向导可自选 D/E 盘），无需改动
- ⚠️ 关键前提：保持 per-user（package.json **勿设 `perMachine:true`**）——否则装到 C:\Program Files，静默更新因无 UAC 提权写入失败（EACCES）

### 🔧🐛 Bug 修复（8 项，含根因）

1. **卡片导入空分组**：清理历史遗留的幽灵分组数据（`123`/`555`）并把卡片回退「未分类」
2. **编辑器内容区右侧大面积空白**：移除 basic / advanced / worldbook / regex 4 处 `max-w-5xl` 宽度限制，内容随窗口铺满
3. **历史快照配置重启丢失**：快照开关 / 冷却 / 保留数持久化到 app_config + snapshot_config.json 双源
4. **「最新」排序错乱**：根因=全库 mtime 被批量 touch 统一成同一时刻导致排序退化；改以物理**创建时间 birthtime** 为第一基准（稳定反映入库时刻）
5. **关闭自动快照仍生成快照**：根因=`saveSnapshotSettings` 把 Vue reactive Proxy 直接传 IPC 报 `An object could not be cloned`，主进程始终默认 `enabled=true`；改为 `JSON.parse(JSON.stringify())` 剥离后同步
6. **保存成功弹窗报错**：`showMessage` 收到非标准 type `success` 抛 `Invalid message box type`；主进程做类型归一（→ info）
7. **导入卡片出现无名/陌生分组**：根因=自动分类 `tag.split(' ')[0]` 把 `Monster (魔物娘)`→`Monster` 等英文规则名当分组创建；改为分类只落预设分组，未知组名保持「未分类」且不自动建组
8. **空物理文件夹显示为空分组**：`walkLibraryDir` 无条件把一级文件夹当分组；改为扫描后仅保留**确实包含卡片文件**的文件夹作为物理分组

### 🔐 安全与稳定性加固（代码审查 37 项整改）

- **依赖 CVE**：`npm audit` 检出 15 项漏洞（全在构建工具链）→ 升级 electron-builder 26.15.3 + electron 43.4.1，**0 漏洞**
- **API Key 明文落盘 → safeStorage 加密**：内存明文、磁盘密文，兼容旧明文自动回退；main.js `secret:encrypt/decrypt` IPC + preload + App.vue / useChat.js 读写改造
- **JSON 卡原子写入**：file:saveCard 改 tmp + rename 替换，中途崩溃不再损坏原卡
- **文件句柄防泄漏**：walkLibraryDir `openSync` 套 try/finally
- **关键落盘补日志**：saveSnapshotConfig 写盘失败不再静默吞掉（console.error）
- **渲染层统一错误兜底**：entry.js `errorHandler` 加用户提示 + 全局 `error` / `unhandledrejection` 监听
- **废弃 escape() 移除**：pngParser 改 TextDecoder 标准 UTF-8 解码（无非 ASCII 越界隐患）
- **网络请求重试**：`fetchWithRetry`（5xx / 网络错误退避重试）接入 chat:send / models:fetch / tavern:push
- **魔法数字常量化**：`MAX_URL_DOWNLOAD_BYTES` / `MAX_WB_FETCH_BYTES` / `SCAN_FILE_BATCH` / `SCAN_PROGRESS_STEP` / `CHAT_DEFAULT_MAX_TOKENS`
- **运行时依赖精确版本**：dompurify / electron-updater / sharp 去掉 caret（^）

### 🧪 单元测试（node:test，19 用例全过）

- `test/tokenEstimate.test.mjs`：Token 估算边界（空 / 非字符串 / 中英混合）
- `test/cardLoader.test.mjs`：normalizeCardData V1 / V2 / V3 结构兜底
- `test/pngParser.test.mjs`：PNG tEXt / ccv3 / 截断 / 损坏解析
- `test/businessData.test.mjs`：典型业务数据回归（V2/V3 卡、Token 业务口径）
- `npm test` 一键运行

### ⬆️ 依赖升级

- Electron 33 → **43.4.1**（主进程 API 全部兼容验证通过，国内镜像安装）
- electron-builder 25 → **26.15.3**
- `npm audit` **0 已知漏洞**

---

## ✨ v1.6.2 —— 深度修复 8 项 + UI 全面瘦身 + 安全加固

### 🔧 底层修复（8 项）

- 📋 **克隆世界书 UID 冲突修复**：复制副本时重新生成全部词条唯一标识，杜绝 Vue 渲染错乱（Duplicate keys）
- 🔀 **世界书折叠状态错位修复**：从数组索引改为稳定唯一标识，删除/排序词条后折叠状态不再错乱
- 🔌 **API 引擎切换模型回退**：切 Claude 时自动清空 `local-model`/`gpt-*` 不兼容模型名，杜绝 HTTP 400
- 🧮 **正则作用域 0 值误判修复**：`placement: 0` 不再被误判为"默认"，补全"全局/未定义"映射
- 🖼️ **PNG 重组 IEND 兜底**：保存时确保 IEND 块收尾，杜绝残缺 PNG
- 🎴 **卡片规范化 3 项**：V2 字段缺失不再白屏（tags/alternate_greetings/extensions 兜底）；缺 spec 半残卡不再双重嵌套；Blob URL 改用本地路径协议防内存泄漏
- 🏷️ **自动打标落盘**：新卡导入时自动标签/分类立即物理保存，重启不丢失
- 🧹 **V1 判定排他**：酒馆 config.json 等标准配置文件不再被误当角色卡入库

### 🎨 UI/UX 全面瘦身

- 🗜️ **列表双模式**：常规（大头像+描述+Token/标签三行信息）/ 紧凑（极致单行，一屏翻倍卡片）
- 📁 **排序下拉**：名称 / 最新 / Token 三种排序，偏好持久化
- 🎛️ **高级筛选折叠**：分类/快捷标签/过滤 chips 收进漏斗面板，侧边栏顶部只留搜索+漏斗
- 📌 **批量操作底部悬浮台**：多选时页面正下方弹出毛玻璃控制台，不再挤占侧边栏
- 🌍 **世界书侧边栏折叠式**：URL 导入/打开目录/分组/筛选收进 ▼ 面板，与角色卡模式同款交互
- 📖 **世界书词条紧凑化**：启用圆点可点击切换、字数/位置徽章、hover 操作、列表可整体收起
- ✅ 修复重复分类下拉（"All (全部)" 只保留一个）

### 🖥️ 世界书编辑器重构（IDE 化布局）

- 📚 **左列表 + 右详情**：从卡片内联展开改为「左侧可收起词条列表 + 右侧详情编辑」双栏 IDE 布局
- 🎯 **竖直长条折叠按钮**：浮在栏边缘垂直居中，一键收起为窄条（📖 + 竖排词条数），点击 📖 可快速展开
- 🔍 **侧栏内搜索 + 新建**：搜索框与 ➕ 新建移入左侧栏，触发词/备注/正文全字段匹配
- 🗜️ **极致压缩列表**：`formatKeys` 展示触发词（空 key 显示「无触发词」）+ 启用圆点 + hover 复制/删除（毛玻璃背景）
- ✍️ **详情区全字段编辑**：主触发词/备注 → 次要触发词/权重 → 插入位置（0-4 五档）→ 内容 textarea 撑满 + 实时字数
- 🔗 **原生字段映射**：`key` / `keysecondary` 逗号分隔双向绑定（computed），严格遵循酒馆官方字段，绝不污染 JSON
- 🛡️ **修复底部遮挡**：底部终端控制台不再遮挡词条列表最后一个条目（动态底部留白联动）

### 🔐 安全加固（纵深防御）

- 🛡️ **渲染模式 XSS 清洗**：引入 DOMPurify（本地依赖、离线可用），聊天渲染模式剥离脚本/事件/iframe/`javascript:` 等危险内容，禁止外联图片（防追踪像素/内网探测）
- 🧱 **主进程路径白名单**：全部文件类 IPC 统一校验「卡片库/世界书目录/酒馆根/扫描根/userData」白名单，越界读写/删除/导出一律拒绝；`local-file://` 协议越界返回 403
- 🔒 **CSP 响应头**：生产模式注入完整 Content-Security-Policy（限制内联脚本与外部连接），纵深防御兜底
- 🛑 **`openExternal` 协议白名单**：仅放行 http/https，防恶意 URL scheme 触发
- ⚡ **单文件 IO 异步化**：读图/读卡/保存全链路改 `fs.promises`，几十 MB 大图不再卡主进程
- 🐛 **修复配置覆盖 bug**：选择/扫描文件夹时改为合并写入配置，不再冲掉已保存的全局标签库
- 🔓 **堵死白名单自扩权后门**：`scan-target-folder` 直接传路径严格限定为纯盘符；`tavern:pushDir` 不再无条件扩权（需已在白名单或通过酒馆指纹验证）；`FORBID_ATTR` 改为真正生效的字符串列表

---

## ✨ v1.6.3 —— 安装版持久化修复（过渡版本）

> ⚠️ 说明：v1.6.2.1 → v1.6.3（electron-builder 不支持四段版本号 1.6.2.1）

- 🔧 **修复安装版分组/语言/分类重启丢失**（根因：`app://` 协议 localStorage 不落盘）
- 📁 **预设分组删除/重命名持久化**：重启不再重新生成或「改名新分组 + 原预设」重复并存
- 🏷️ **分组操作卡片分类物理持久化**：分组重命名/删除/移动后分类跨重启保留
- 🌐 **语言设置持久化**：标签语言模式（纯中文/纯英文/中英双语）重启保持上次选择
- 🚫 **特殊分组按钮隐藏**：「全部」「未分类」等系统视图不显示改名/删除按钮

---

## ✨ v1.6.4 —— OTA 自动更新 + 全盘检索 + 血统鉴定

- 🔧 **持久化真正落盘修复（关键）**：`saveUiSettingsToDisk` 此前把 Vue 响应式 Proxy 直接传给 IPC，触发 Electron `An object could not be cloned` → 分组/语言/卡片分类**从未真正写入磁盘**（静默失败）；已统一用 JSON 序列化剥离 Proxy，实测语言切换 + 卡片分类修改均能物理落盘、重启恢复
- 🚀 **OTA 自动更新**：升级为 electron-updater 自动下载安装——检测到新版本后应用内一键下载（实时进度条/速度），下载完成自动重启安装，无需跳转浏览器手动下载
- 🛰️ **全盘深度检索引擎 (Beta)**：实验菜单「全盘打捞卡片」极客雷达风弹窗——自动枚举全部本地磁盘、体积过滤引擎（拦截 <40KB 废图/贴图）、穿透隐藏文件夹的 V2 并发递归扫描、实时进度心跳，扫描完成后一键「全部强行收编入库」精准追加入库（同名跳过，不清空现有库）
- 🕵️ **角色卡血统严格鉴定**：入库前指纹级校验——新增拦截伪装成卡片的**聊天记录**（messages/chat_metadata）、**独立世界书**（孤立 entries）、**UI 主题配置**（colors/user_settings），连同原有的 config.json 排他与 V1/V2/V3 规范校验，杜绝脏数据污染卡片库（实测 4 类伪装文件全拦截、含无 description 的 V1 真卡不误杀）
- 📁 分组删除/重命名持久化、卡片分类持久化、语言设置持久化（延续 v1.6.3 成果，配置以文件为权威载体）

---

## ✨ v1.6.5 —— 统一持久化中枢 + 导入修复 + 全盘强行收编

- 🛡️ **统一持久化中枢（app_config.json 最高权威）**：全软件全局状态（分组/语言/全局标签池/API Key）统一收口到 `app_config.json` 物理文件（原子写入：临时文件 + rename，绝不丢数据）——生产模式下即便 localStorage 不持久也不丢配置
- 🎴 **卡片覆盖层防冲刷（核心）**：手动改过的卡片分组/标签写入物理覆盖层（key=卡片路径），重新扫描/重启后**绝不**被自动分类覆盖（实测重扫后"恋活"分组完整保留）
- 💾 **卡片变更三保险落盘**：新增 `persistCardUpdate` 统一入口（内存 + 覆盖层 + 物理重写 PNG），8 个标签/分类操作全部接入——即使 PNG 重写失败，配置库也能记住数据
- 🔑 **API 配置物理持久化**：Endpoint / Key / Model 此前只存 localStorage（生产模式重启丢失），现已写入 app_config.json，重启自动恢复
- 📥 **导入功能修复（Win10 等导入不了卡片）**：文件菜单导入改用浏览器 File API 直接读取内存内容，彻底绕过 IPC 路径白名单——从桌面/下载等任意位置导入卡片不再被拒（修复"未识别到有效的角色卡文件"）
- 🚀 **全盘扫描强行收编通道**：新增 `sys:importExternalCards` 专属接口——全盘检索出的卡片可绕过源路径白名单强行复制入库（只校验目标库；同名跳过绝不覆盖；兼容字符串/对象两种格式）
- 🔄 **旧配置自动迁移**：首次启动自动把旧 `tavern_manager_config.json` 的 globalTags/uiSettings 合并迁移到 app_config.json，历史数据零丢失
- 🖼️ **修复破碎图标**：文件菜单导入复制到库目录 + 用 `local-file://` 永久路径替代 blob URL
- 🖼️ **导入格式增强**：jpg/jpeg 卡片格式支持 + 去重/未识别区分提示 + 诊断日志

---

## ✨ v1.6.6 —— 修复：世界书与角色卡目录彻底分离

- 🔀 **打开世界书目录后自动切换到世界书模式**：此前从文件夹打开世界书目录，界面仍停留在角色卡列表页，误认为"没分开"
- 🔀 **打开角色库目录后自动切回角色卡模式**：两个入口现在在上完全独立
- 🛡️ **带 name 字段的世界书 JSON 不再混入角色卡**：此前部分世界书文件（含 name 字段）会被误判为 v1 角色卡导入，现已严格拦截所有顶层 `entries` 数组（角色卡内嵌世界书在 `data.character_book`，不受影响）
- 📦 版本号升级 1.6.6 + 忽略 dist2 构建目录

---

## 📊 版本迭代脉络

| 版本 | 主题 | 核心价值 |
| ------ | ------ | --------- |
| **v1.6.2** | 修复 + 瘦身 + 安全 | 8 项深度修复、UI 精简、世界书 IDE 化、XSS/白名单防护 |
| **v1.6.3** | 持久化修复 | 安装版设置重启丢失根因修复（过渡版） |
| **v1.6.4** | OTA + 检索 + 鉴定 | 自动更新、全盘打捞、血统鉴定、落盘 bug 修复 |
| **v1.6.5** | 持久化中枢 | `app_config.json` 统一收口、覆盖层防冲刷、导入修复 |
| **v1.6.6** | 目录分离 | 世界书与角色卡目录彻底分离、模式自动切换、世界书 JSON 不再混入 |
| **v1.7.0** | 物理分组 + 快照配置 | 分组 = 物理文件夹、可配置历史快照、标签批量管理 |
| **v1.8.0** | 快照恢复 + IDE 增强 | 快照一键恢复、世界书选项卡增强、扫描性能大幅提升 |
| **v1.8.1** | 快照治理 + 配置彻底修复 | 快照去重/清理、配置整体替换防复活、AI 破限打标 |
| **v1.8.2** | 换卡图 + OTA 静默升级 | 换卡图、链接导入、下拉菜单、静默升级、37 项安全整改 |
| **v1.8.3** | 词条搜索 + 图谱提速 | 全库词条搜索、世界书扩展、图谱卡顿修复 v3/v4、全盘打捞 V3 |
| **v1.8.4** | 脏形态防御 | JSON 卡 character_book 脏形态全链路防御（角色栏消失根治） |
| **v1.8.5** | 千卡库性能大修 | 异步分片/IO 治理/Token 缓存、白名单后门封堵、全面 BUG 修复 |

**整体主线**：v1.6.2 打牢基础（修复 + 安全）→ v1.6.3 / 1.6.4 攻克持久化（重启丢配置）→ v1.6.5 统一持久化架构 → v1.6.6 资产分离收尾 → v1.7.0 物理分组与快照体系 → v1.8.x 功能爆发（OTA/换卡图/词条搜索/图谱提速）→ v1.8.4/1.8.5 稳定性与性能收官（脏数据防御 + 千卡库优化）。
