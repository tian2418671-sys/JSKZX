# 🎴 SillyTavern 资源管理器

> 本地桌面版 SillyTavern 资源管理工具 —— 角色卡 / 世界书 / 预设 / 插件，
> 以及**酒馆本身的安装、升级、启停、卸载**，都在这里管。
> 完全离线可用（前端依赖已本地化），支持 OTA 静默自动更新。

---

## 📥 下载

**🖥️ 推荐 · 安装版**（双击安装，自动生成桌面/开始菜单快捷方式，免管理员权限，支持 OTA 自动更新）：

[⬇️ 下载安装包 `sillytavern-card-manager-2.5.6.exe`](https://github.com/tian2418671-sys/JSKZX/releases/latest)

**📦 绿色免安装版**（解压即用，无需安装）：

[⬇️ 下载绿色版 `sillytavern-card-manager-2.5.6.zip`](https://github.com/tian2418671-sys/JSKZX/releases/latest)

> 💡 两个版本功能完全相同，任选其一即可。支持 Windows 10/11（64 位）。
> 安装版内置 OTA 自动更新（检测 → 下载 → 静默安装 → 自动重启）；绿色版需手动下载新版覆盖。
> 程序完全本地运行、无任何联网上传；若杀毒软件误报，请选择「允许 / 信任」。（更多见 [常见问题排查](#-常见问题排查)）

---

## 📋 目录

- [下载](#-下载)
- [项目简介](#-项目简介)
- [功能特性](#-功能特性)
- [技术栈](#-技术栈)
- [环境要求](#-环境要求)
- [快速开始](#-快速开始)
- [目录结构](#-目录结构)
- [架构说明](#-架构说明)
- [核心模块与关键坑](#-核心模块与关键坑)
- [数据与安全机制](#-数据与安全机制)
- [打包与发布](#-打包与发布)
- [开发指南：如何新增功能](#-开发指南如何新增功能)
- [常见问题排查](#-常见问题排查)
- [开源与贡献](#-开源与贡献)

---

## 🚀 项目简介

本项目是一个面向 **SillyTavern（酒馆）** 玩家的本地管理工具，用于解决「卡片一多就乱」的核心痛点：

- 🛠️ **酒馆本体管理**：一键安装 / 自动查找已装位置 / 升级 / 启停 / 环境体检 / 两档卸载
- 批量导入 / 解析 **PNG / JSON / WebP / JPEG** 格式的角色卡（兼容 `chara_card_v1 / v2 / v3` 规范）
- 深度检索：名称、作者、简介、世界书条目、触发词、标签、**物理文件名/路径**全维度全文搜索
- 在线编辑卡片：基础设定、世界书（增删改 / 折叠 / 排序）、正则脚本、聊天测卡
- 标签与分组的**中英双语**管理、批量操作、关系图谱、Token 消耗预估
- 一键导出整合包、批量打包、历史快照备份、回收站等安全机制
- **千卡库性能优化**：异步分片扫描、分块加载、Token 缓存、I/O 风暴治理——上千张卡片也能秒开
- **OTA 自动更新**：新版本一键下载、静默安装、自动重启，全程无需手动操作

> 📱 **安卓版预告**：安卓版正在编写中，未来将发布测试版，敬请期待！

---

## 📸 界面预览

| 世界书管理（可折叠词条） | 正则脚本编辑 |
|:---:|:---:|
| ![世界书](docs/screenshots/worldbook.png) | ![正则脚本](docs/screenshots/regex.png) |

| 聊天测卡 · 渲染模式（HTML 卡片页） | 基础设定编辑 + 右键菜单 |
|:---:|:---:|
| ![聊天渲染](docs/screenshots/chat-render.png) | ![编辑与右键](docs/screenshots/editor-contextmenu.png) |

| Raw JSON 视图 | 聊天测卡 · 代码模式 |
|:---:|:---:|
| ![Raw JSON](docs/screenshots/raw-json.png) | ![聊天代码](docs/screenshots/chat-code.png) |

> 截图文件位于 `docs/screenshots/`（详见该目录内 README 的命名约定）。

---

## ✨ 功能特性

| 模块 | 说明 |
|------|------|
| 🛠️ 酒馆安装与维护 | 一键安装桌面版酒馆（codeload 下载 + 系统自带 `bsdtar` 解压 + `npm install`，缺 Node 走 winget 自动补）、🔍 自动查找本机已装位置、🩺 环境体检 10 项、🎯 检查更新（远程版本对比，已最新则置灰）、升级（自动备份并保留本地改动）、启动/停止、两档卸载（含注册表按 Publisher 校验，自动跳过浏览器 PWA） |
| 🧩 插件工作区 | 本地扫描并统一管理酒馆插件（酒馆助手 JSON / 用户脚本 / SlashRunner 命令 / 扩展工程）；**真实 ESM 加载**预览效果（宿主桩由真实酒馆源码自动生成，白屏/报错大幅减少）；从 **GitHub 链接一键安装**；代码编辑器支持 `Ctrl+F` 搜索、格式化、AI 修改助手 |
| 📂 卡片库 | 文件夹导入、自动分类、多选勾选、Ctrl/Shift 连选、右键快捷菜单、**列表/网格双视图 + 常规/紧凑双密度**、**9 种排序方式**（导入最新/本地文件最新/A-Z 正序·倒序/修改时间/创建时间/大小正·倒序/Token，中文拼音+数字自然排序，稳定键链防乱飘） |
| ⚙️ 预设管理 | **全新预设引擎**：加载酒馆预设目录、搜索、批量导出；脚本/正则分区在线编辑、沙箱 iframe 渲染预览；重命名/复制/回收站 |
| 🔍 超级搜索 | 全字段穿透检索（含备选开场白、深度提示词、正则脚本、**世界书全部词条**、**物理文件名/路径**）、多关键词 AND、`tag:`/`author:`/`file:`/`wb:` 高级前缀语法、`-排除`、300ms 防抖 |
| 🔎 全库词条搜索 | 一次性检索**全部独立世界书 + 全部角色卡内嵌词条**（触发词/次级词/备注/正文），点击直达并高亮 |
| 🌍 世界书 | 独立世界书库（双引擎）+ 角色卡内嵌世界书；词条级 IDE（增删改/克隆/排序/启用/常驻/条件/插入位置/标签化触发词）、URL 直链导入、JSONL 批量导入、批量导出、内嵌提取为独立书、快照/一键恢复 |
| ⚙️ 正则脚本 | 查看 / 在线编辑、正则作用域可读化展示 |
| 📟 状态栏预览 | **所见即所得调试**：AI 输出的 `<status>` 文本块应用卡内渲染型正则脚本实时预览 HTML 效果、一键注入内置状态栏模板、脚本勾选隔离、渲染/源码双视图（DOMPurify 安全清洗）；内置 **15 套渲染模板** + **11 套世界书指令模板（三合一：初始值+显示格式+更新规则）**，模板库可折叠收起 |
| 🧪💬 聊天测卡 | OpenAI 兼容 / Anthropic 双协议、渲染/代码双模式、API Key 可配置、系统提示词预设 |
| 🤖 AI 智能打标 | 候选标签池 + 自由提取开关、自定义提示词、**破限（Jailbreak）机制**、429 退避重试、批量打标限流；**三层漏斗**：①可配置规则 → ②**小型本地向量引擎**（免费离线语义匹配，MiniLM 多语言模型、余弦相似度、标签索引持久化、三源下载自动切换）→ ③LLM API（仅剩余卡片消耗额度） |
| ✨ AI 工具 | 一键汉化、格式升维（W++/JSON → 高密度 Markdown 降 Token） |
| 🏷️ 标签系统 | 单卡/批量标签、53 个中英预设、全局标签池、快捷添加、**全部操作物理落盘**（重启不丢） |
| 📁 分组系统 | **物理文件夹分组**（建文件夹 = 建分组、移动卡片 = 物理移动文件）、预设 + 自定义、中英双语、批量移分组、空分组自动清理 |
| 🌌 关系图谱 | 力引导/环形布局、分组隔离、三色连线图例过滤、枢纽高亮、双击穿梭、**千卡库卡顿修复（连线预算/构建缓存/位置种子/头像限流/过绘制治理）** |
| ⚡ Token 估算 | 实时预估卡片重量（分项 + 总计）、列表 Token 徽章、WeakMap 缓存 |
| 📚 全局资产中心 | 聚合全库所有卡片的世界书条目与正则脚本，统一检视 |
| 🛰️ 全盘打捞 | 全盘深度检索 + **真伪鉴定引擎**（PNG/JSON/WebP 结构级验证）、库内自动排除、无库收编引导、三路明细反馈 |
| 📦 打包导出 | 单卡整合包（主卡+世界书+正则）、批量打包、快捷单卡导出 |
| 🖼️ 换卡图 | 选择新立绘一键替换（PNG 原地替换 / WebP·JSON 自动转标准 PNG）、结构校验防废卡 |
| 📸 历史快照 | 保存前自动备份、一键恢复（恢复前自动备份当前版）、内容哈希去重、**一键清理全部/孤儿快照**、可配置（开关/冷却/保留数） |
| 🗑️ 回收站 | 删除移入全局回收站（可找回）、回收站内同名防互覆、打开全局回收站 |
| 🔄 OTA 自动更新 | electron-updater 检测新版本 → 应用内下载（进度条）→ **静默安装 + 自动重启** |
| 🛡️ 安全机制 | 主进程路径白名单、`app://` 协议 + CSP、DOMPurify XSS 清洗、符号链接环路防护、原子写入、崩溃兜底日志 |
| 🌐 离线可用 | 前端依赖经 Vite 构建全部打包进产物，无网络也能完整运行 |

### 📌 近期版本要点

- **v2.5.6** —— 🚀 **酒馆下载提速**：不再按「谁响应快」选线路，而是**先实测各线路真实速度再选**；下载途中线路变慢会**自动换源接着下**（已下部分不浪费），安装日志能看到每条线路的实测速度；
  🧹 **两处「只增不减」止血**：强制关闭时残留的临时文件现在会被自动清理；配置里「对应文件已不存在」的旧卡片记录会在启动时自动剔除（现有卡片/分组/标签不受影响）。
- **v2.5.5** —— ♻️ **查重引擎支持批量清理**（四个查重窗口通用）：保留策略 5 选 1（最旧/最新/最大/最全/推荐）、
  处理范围 3 档（仅完全重复 / 含相似 / 全部）、组选择（全选·全不选·反选 + 只选 L0/相似/仅同名）、
  先「预演」再执行、失败项逐条归因可重试、整批「撤销本次」还原回原位置；
  🗂️ **自动分组修复**（分组后文件真的移入子文件夹、新分组立即出现在侧边栏、手动分组不再被抢）；
  🛠️ **酒馆安装器硬化**：环境体检按目录状态给结论（空目录=可以安装）＋问题详情弹窗、
  先测网络再选最快源、下载显示百分比/已下量/速度、**断点续传**（关掉软件也从断点继续）、
  取消立即生效不再锁死窗口、依赖安装心跳提示。
- **v2.5.0** —— 🛠️ **新增「酒馆安装与维护」**（工具菜单进入）：
  一键安装桌面版酒馆（自动补齐 Node、自选安装位置、装完可直接启动）、
  🔍 自动查找本机已装酒馆（多盘分层扫描，只认 `server.js`+`public` 等硬指纹）、
  🩺 环境体检（程序文件/Node/依赖/配置/数据/端口/磁盘/git/运行 共 10 项，每项给具体数值与修法）、
  🎯 检查更新（对比远程版本，**已是最新版时按钮直接置灰**，不再出现「点完还能再点一次升级」）、
  升级时会自动备份并保留本地改动（扩展注入的 `index.html` 改动不会再让升级失败）、
  卸载分两档（只删酒馆 / 彻底删除，均需手输 `DELETE`，且自动跳过浏览器装的 PWA）。
  另：**插件预览改为真实 ESM 加载**（宿主桩由真实酒馆源码自动生成），白屏/报错大幅减少；
  插件支持从 GitHub 链接直接安装。**产品更名为「SillyTavern 资源管理器」**
  （`appId` 与 `package name` 均未变，老用户可原地升级、数据不丢）。
- **v2.4.2** —— 新增「🎬 独立前端角色卡」：把自带网页界面的卡直接装进软件里展示与游玩，支持一键备份/定时自动备份、存档打包带走、全屏与窗口化、离线模式、本地文件夹；另修复卡内界面被误判成文字、显示成空白框、排版标记原样露出等问题。
- **v2.4.1** —— 修复打标教程里「照抄这一整行」内容框**空白**（点复制也是空）的问题；现在 6 处复制框全部正常显示与复制。
- **v2.4.0** —— 主要修「打标」这条线 + 教程重写：①**`{{世界书}}` 在卡片视图能取到「这张卡自带的世界书」**（以前只有世界书库那边的书能引用，卡片自带设定读不到，占位符换出来是空的）；②**打标不再把 AI 的「思考过程」当标签写进卡**（这类内容会被判为失败并给出可操作提示）；③**右键菜单支持 `Esc` 关闭**；④顶部导入框恢复只认角色卡格式；⑤AI 打标窗口「API 兼容」下拉修复；⑥未选卡点「AI 打标」会弹提示指路；⑦「自定义模式」教程从头重写（零基础照做 + 填好的示例 + 改一处看结果的对照 + 排错清单）。
- **v2.3.9** —— 五个新功能：📦 整库冷备（一键全量快照 + 轮转 + 恢复）、🔀 世界书查重组一键合并（执行前预览 + 键冲突提示）、
  ⬇️ 测试会话导出（Markdown / HTML 单文件 / 纯文本）、🧪 一键质检（只读流水线 → 综合报告，可复制/导出、可定位）、🚀 启动自动任务（默认全关）；
  并修好：⏸ 暂停改为**立即停止**、预填充**按接口自动适配**、质检弹窗关不掉、定位目标被挡、悬浮批量条补「全选/反选」、主题颜色与超长段预览不卡。
- **v2.3.5** —— ①**打标提示词「自定义模式（实验）」**：自己编排 SYSTEM/USER/ASSISTANT 分段（增删/上下移、一键映射现有提示词、两路提示词单选），页签下方新增「📨 程序自动材料」（发送预览）——勾选的卡/书逐张完整列出、可逐张编辑与锁定、组/段可折叠；②**URL 导入统一入口**：文件菜单一处搞定角色卡 / 世界书 / 预设；③**AI 打标暂停 / 继续**：断点续跑不丢进度；④**打标过程透明化**：每次请求与 AI 回复可逐条展开核对；⑤修复：预设库删除大文件被误拦截、深色主题下打标预览对比度过低
- **v2.3.0** —— ①**世界书大升级**：贴标签（点标签即筛选）+ 标签/分组组合筛选、AI 打标（自动识别当前库，范围可选）、自动分组（收纳条件先预览、后执行、可一键回滚）、分组=物理文件夹（整组改名/解散/一键迁移）、保存格式与酒馆原生完全一致、统计收进「📊」浮层；②**世界书大库提速**：上千本近秒开（以前半分钟以上），大库加载/查重/对比不再崩溃，查重提速到几秒~十几秒，对比窗口词条级对齐（新增绿/缺失红）+ 变更行精确高亮，搜索更快更准；③**AI 打标更好用**：窗口加宽 + 左侧分区导航、提示词链路化（破限 → 系统 → 任务 → 预填充，三套现成文案）、一次请求打包多卡、断了可续跑、可跳过已打标卡、超长卡自动分段、一键测试接口连通性；④**查重更准更稳**：卡内世界书参与比对、预设「改名同源」可查出、重复类型处理建议 + 按重合百分比分档、结果按综合分排序；⑤**长期记忆逐条编辑**；⑥修复：WebP 卡保存自动升级为 PNG（不再静默不落盘）、导入支持格式口径统一、点「全部」分组不再无响应等
- **v2.2.13** —— ①**打标三层开关**：规则 / 本地向量 / AI 兜底逐层独立开关（含 38 条内置规则逐条启停）；②**「打标过程」窗口**：启动打标自动打开应用内实时日志窗（逐卡命中 / 请求 / 成功 / 失败归类 + 管线开关说明），不再弹系统框；③**卡片自动分组**（新）：给分组配收纳条件，未分类卡片「先预览、后执行、可一键回滚」自动归位（推荐模板 + 🤖 AI 分辨兜底，建议默认不勾选）；④**「📁 分组」菜单**：新建 / 重命名 / 删除 / 自动分组 / 批量归类 / 空组清理集中入口；⑤收纳规则**点选式填写**（多词点选或回车添加，不必手写正则；「✨ 生成」一键起草 AI 判定标准）；⑥**侧栏每页显示数量**：角色卡 / 世界书 / 预设 / 插件四库 15~115 共 11 档共用、重启保留；⑦「命令面板」Ctrl+Shift+P + 菜单归位；⑧修复：批量操作条 / 打标过程窗口被遮挡（层级）等
- **v2.2.6** —— ①**预设缝合中心**：把 1~N 本源预设的条目 + 手写自定义条目缝成目标预设（新建 / 覆盖 / 写回当前三种输出），撞名逐条决策（覆盖 / 保留 / 重命名共存 / 跳过）、落位可控（尾部 / 内置位次 / 锚点）、👁 干跑预览不写盘、⭐ 常用条目库；同步**重建 `prompts` 与 `prompt_order`**（酒馆实际按 order 执行，此前本工具不维护它，只搬 prompts 会顺序错乱）；②**四处条目批量操作**：角色卡正则栏 / 角色卡内嵌世界书 / 世界书库词条 / 预设正则区统一支持批量 启用·停用·克隆·删除（世界书另有常驻·条件），切卡切书切预设自动退出；③修复内嵌世界书**字典形态卡**点新增/导入会**清空整本词条**（数据丢失级）与批量删除/克隆**静默失效**；④缝合中心上手引导强化（常驻流程条 + 详细说明 + 悬停提示）
- **v2.2.5** —— ①插件工作区新增「🤖 AI 修改」对话助手：结合插件源码，对话式定位问题（行号）/生成修改代码，一键应用到编辑器；②代码编辑器增强：`Ctrl+F` 搜索面板中文化、「✨ 格式化」按钮常驻可见；③角色卡 JSON 数据页可直接编辑 / 格式化 / 应用写回；④**导入标签双开关彻底独立**：新增「🏷️ 导入时自动为卡片打标」（规则打标+自动分类），与「🧹 忽略自带标签」各管各的（清原标签 / 是否跑规则），新导入卡片可自由组合成「全自动 / 全手动 / 保留原标签补标」等模式；⑤修复 `.json` 插件（实为压缩 JS）格式化失效
- **v2.2.0** —— 标签大分类体系（18 大分类 + 关键词规则/向量语义辅助归类）+ 自定义大分类 + 手动批量归属 + 实验·AI 归类
- **v2.2.1** —— ①设置菜单新增「历史外来标签一键清洗」；「导入时忽略卡片自带标签」开关仅对新导入生效，历史残留可一键清出并物理落盘；②AI 归类**转正**（移除「实验」标记）并支持**未命中现有分组时按语义自动创建大分类承接**（同类标签聚成「番剧动画/游戏角色」等，核对后一键应用）；③修复自定义大分类 key 碰撞、分类名规范化判重、历史重复数据自愈
- **v2.2.3** —— ①新增「🧩 插件」Tab：本地扫描并统一管理酒馆插件（酒馆助手 JSON / 用户脚本 / SlashRunner 命令 / 扩展工程），沙箱 iframe 模拟酒馆运行、预览插件效果；②内置 18 大分类开放改名/删除(隐藏)/一键恢复；③修复效果页扩展工程 bundle 路径匹配 bug 与宿主桩全局 API 缺失导致的渲染失败
- **v2.2.4** —— ①插件「效果」预览标注为**实验性**，并修复预览渲染链路（内联脚本被 CSP 拦截、插件空白缺挂载点、内容净化不全），对外如实提示依赖完整酒馆 API 的插件可能空白/不完整；②「导入时忽略卡片自带标签」开关覆盖全部标签来源（自动打标规则标签不再绕过）
- 完整更新记录见 [`CHANGELOG.md`](CHANGELOG.md)

---

## 🛠 技术栈

| 层 | 技术 |
|----|------|
| 桌面框架 | [Electron](https://www.electronjs.org/) `43.x` |
| 前端框架 | [Vue 3](https://vuejs.org/) `3.5`（Composition API + SFC，Vite 构建） |
| 构建工具 | [Vite](https://vitejs.dev/) `8.x` + `@vitejs/plugin-vue` |
| 样式 | [Tailwind CSS](https://tailwindcss.com/) `3.4`（PostCSS 编译） |
| 图表 | [Apache ECharts](https://echarts.apache.org/) `6.x` |
| 打包 | [electron-builder](https://www.electron.build/) `26.x`（NSIS 安装包 + zip 绿色版） |
| 自动更新 | [electron-updater](https://github.com/electron-userland/electron-builder/tree/master/packages/electron-updater) `6.x`（OTA） |
| 图像处理 | [sharp](https://sharp.pixelplumbing.com/)（换卡图转 PNG） |
| 本地向量引擎 | [@xenova/transformers](https://github.com/xenova/transformers.js) `2.x` + [onnxruntime-node](https://github.com/microsoft/onnxruntime)（Worker 线程 ONNX 推理） |
| 安全 | [DOMPurify](https://github.com/cure53/DOMPurify)（渲染层 XSS 清洗） |

---

## ⚙️ 环境要求

| 项目 | 要求 |
|------|------|
| 系统 | Windows 10/11（64 位） |
| Node.js | `>= 20`（开发构建用；**最终用户无需安装** Node/Electron/任何运行时） |
| npm | 随 Node.js 附带 |
| 网络 | 首次 `npm install` 需联网（Electron 二进制可配置镜像加速） |
| 选装 | **Git**（可选）：酒馆有 `.git` 时升级走增量 `git pull`；没有则改用下载覆盖 |
| 内置酒馆安装器 | 若用「一键安装酒馆」，它会先检测系统 Node（要求 20+），缺失时经 `winget` 自动安装；解压用系统自带 `bsdtar`，不额外引入依赖 |

> ✅ **纯净环境兼容**：最终打包产物自带 Chromium + Node 运行时，用户端**不需要** .NET / VC++ / Python / WebView2。

---

## 🚀 快速开始

### 1. 安装依赖

```bash
npm install
```

> 国内网络加速（Electron 二进制走镜像）：
> ```powershell
> $env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
> ```

### 2. 开发模式运行

方式一：热更新开发（Vite Dev Server + Electron）

```bash
# 终端 1：启动 Vite Dev Server（改代码即时热更新，含 Vue DevTools 浮层，Alt+Shift+D 切换）
npm run dev

# 终端 2：启动 Electron 连接 Dev Server
npm run start:dev
```

方式二：直接运行（生产模式，自动构建 `web/` 后启动）

```bash
npm start
```

> 查看渲染进程日志（排查 UI 问题）：
> ```bash
> npx electron . --enable-logging
> ```

### 3. 打包

```bash
npm run build
```

（自动先执行 `vite build` 构建前端产物到 `web/`，再 electron-builder 打包 NSIS 安装包 + zip 绿色版）

> 本机访问 GitHub 慢时，可用**本地 Electron 离线打包**（复用 `node_modules` 里的 Electron，跳过网络下载）：
> ```powershell
> $env:ELECTRON_BUILDER_OFFLINE="true"
> npx electron-builder --win nsis --config.electronDist="$(Resolve-Path node_modules\electron\dist)"
> ```

产物输出到 `dist_new/`：

- `dist_new/win-unpacked/` —— 免安装绿色版（可压缩为 zip 分发）
- `dist_new/sillytavern-card-manager-2.5.6.exe` —— NSIS 安装包
- `dist_new/latest.yml` —— **OTA 更新必需**（与 exe 一起上传 GitHub Release）

---

## 📁 目录结构

```
├── main.js                 # 主进程：窗口、app:// 协议、全部 IPC（154 通道）、OTA、崩溃兜底
├── preload.js              # 预加载：contextBridge 安全暴露 electronAPI（172 方法）
├── index.html              # 渲染进程挂载壳（<div id="app"> + 入口脚本）
├── package.json            # 项目配置 + electron-builder 打包配置 + publish（GitHub OTA）
├── vite.config.mjs         # Vite 构建配置（Vue 完整版别名、Tailwind、Vue DevTools）
├── tailwind.config.js      # Tailwind 内容扫描（index.html + js/**/*.{js,vue}）
├── css/
│   ├── tailwind.css        # Tailwind 指令入口（@tailwind base/…）
│   └── style.css           # 自定义样式（主题变量、过渡动画等）
├── main/                   # 主进程服务模块（由 main.js require）
│   ├── stManager.js        #   🛠️ 酒馆安装器：检测/安装/启停/升级/体检/两档卸载
│   ├── memoryStore.js      #   长期记忆存储（测卡）
│   ├── vectorManager.js    #   本地向量引擎调度
│   ├── vectorWorker.js     #   ONNX 推理 Worker 线程
│   ├── fullBackup.js       #   整库冷备（全量快照/轮转/恢复）
│   ├── cardFormats.js / cardBodyGuard.js / cardFieldSanitizer.js
│   └── heavyCards/         #   独立前端角色卡（manager / backup）
├── js/
│   ├── entry.js            # ★ 渲染进程入口：createApp(App) + 全局错误兜底
│   ├── components/         # ★ 全部 Vue SFC 组件（56 个）
│   │   ├── App.vue         #   根组件：状态/逻辑中枢 + provide/inject 上下文
│   │   ├── StInstallModal.vue # 🛠️ 酒馆安装与维护（安装/查找/体检/升级/卸载）
│   │   ├── HeaderBar.vue   #   顶部菜单栏 + 紧凑工具栏
│   │   ├── SidebarPanel.vue#   左侧资源管理器（角色卡/世界书库）+ 拖拽把手
│   │   ├── EditorPanel.vue #   右侧编辑器（角色卡编辑 + 世界书 IDE + 日志控制台）
│   │   ├── PluginWorkspace.vue # 插件工作区（真实 ESM 预览）
│   │   ├── AITagModal.vue  #   AI 智能批量打标弹窗
│   │   ├── GraphModal.vue  #   角色宇宙关系图谱（ECharts）
│   │   ├── … （其余 49 个弹窗/菜单/工作区组件：批量标签/查重/Diff/磁盘扫描/快照/更新/世界书系列等）
│   ├── composables/        # ★ 逻辑组合式函数（46 个：顶层 28 + chat/ 18）
│   │   ├── useAITools.js / useSearch.js / useGraph.js / useSnapshots.js …
│   │   └── chat/           #   测卡引擎（18 个：useChatEngine / chatStorage / useChatPresets …）
│   ├── plugins/            # 插件预览宿主桩
│   │   ├── hostStub.js     #   成 HTML/JS 桩（importmap + 真实 ESM 入口）
│   │   └── hostStubs.generated.js # 由真实酒馆源码自动生成（勿手改）
│   └── utils/
│       ├── cardLoader.js   # 卡片读取、数据规范化（V1/V2/V3 兼容）、extractBookEntries 安全提取
│       ├── pngParser.js    # PNG/WebP tEXt/iTXt 块解析、深度扫描提取 JSON
│       ├── tokenEstimate.js# Token 估算工具（App 与 TextModal 共享）
│       ├── stInstallCore.js     # 酒馆安装器纯逻辑（判定/校验/清单，可单测）
│       └── pluginInstallUrl.js  # 插件链接解析（GitHub / zip / 单文件）
├── test/                   # node:test 单元测试（1476 用例 / 104 个文件）
├── scripts/                # 生成与检查脚本（宿主桩生成/asar 完整性/发版自查/链接校验 等）
├── build/                  # 打包资源（icon.ico、generate-icon.ps1）
├── web/                    # Vite 构建产物（gitignore）
└── dist_new/               # electron-builder 打包产物（gitignore）
```

---

## 🧩 架构说明

### 进程模型

```
┌─────────────────────────────────────────────────┐
│  主进程 main.js                                  │
│  ├─ app:// 协议（从项目根目录提供页面文件）       │
│  ├─ local-file:// 协议（展示本地立绘，查询参数传路径）│
│  ├─ 全部 IPC handler（154 通道：文件/对话框/API/OTA/酒馆管理）│
│  └─ electron-updater（OTA 检测/下载/静默安装）    │
└───────────────┬─────────────────────────────────┘
                │ contextBridge（仅暴露受控方法）
┌───────────────▼─────────────────────────────────┐
│  预加载 preload.js → window.electronAPI          │
└───────────────┬─────────────────────────────────┘
                │
┌───────────────▼─────────────────────────────────┐
│  渲染进程 js/entry.js（Vue 3 SFC 组件化）          │
│  App.vue 根组件 + 55 个 SFC 子组件               │
│   ├─ HeaderBar / SidebarPanel / EditorPanel      │
│   ├─ 46 个 composables 承载业务逻辑              │
│  App.vue 通过 provide/inject 共享上下文（ctx）    │
│  仅能通过 window.electronAPI 访问主进程能力，      │
│  无法直接触碰 Node.js                             │
└─────────────────────────────────────────────────┘
```

### 渲染进程逻辑分层

```
App.vue (setup 状态中枢 + provide ctx)
  ├── useWorldbooks       世界书库与分组
  ├── useWorldbookEntries 世界书词条编辑器
  ├── useWorldbookExtras  世界书扩展（URL 导入/重命名/快照）
  ├── useSearch           全局深度搜索/超级搜索
  ├── useGlobalEntrySearch 全库词条搜索
  ├── useGraph            关系图谱（角色卡/世界书双引擎）
  ├── useTags             标签系统（单卡/批量/AI 打标）
  ├── useAITools          AI 汉化/格式升维
  ├── useChat             聊天测卡
  ├── useCardGroups       物理文件夹分组
  ├── useSnapshots        历史快照（删除/恢复/清理）
  ├── useDedupe           智能查重（角色卡/世界书）
  ├── useDiskScan         全盘打捞
  └── useBatch            批量操作
```

> **新增 IPC 的三步套路**：`main.js` 注册 `ipcMain.handle` → `preload.js` 暴露 → `js/components/App.vue`（渲染进程）调用。

---

## 💡 核心模块与关键坑

> 以下都是本项目开发中**踩过并验证**的关键点，新增功能前务必阅读。

### 1. Electron 33+ 移除了 `File.path`

拖拽文件的真实路径必须用 `webUtils.getPathForFile(file)`（经 preload 暴露），**禁止使用 `f.path`**。

### 2. `window.prompt()` 在 Electron 中不可用

Electron **不实现** `window.prompt()`，调用后静默返回 `null`（看起来「点击无反应」）。

✅ 统一使用项目自建的通用输入弹窗：

```js
const newName = await appPrompt('请输入名称：', '默认值'); // 返回 Promise<string|null>
```

### 3. `v-html` 渲染必须安全转义

卡片/世界书内容可能含 `<html>`、`<head>` 等代码，直接 `v-html` 会被浏览器当 DOM 吞掉。

✅ 使用 `js/components/App.vue` 中的 `renderHTML()`（先转义 `& < >`，再 `\n→<br>`）。

### 4. `cardData` 是 `shallowRef`（性能优化）

大卡片切换卡顿时引入的优化。意味着：
- **所有依赖 `cardData` 的计算属性**只能依赖**顶层替换**（`cardData.value = item.data`），不要依赖深层变异
- **世界书编辑**必须在 `worldbookEntries` computed 中返回 `reactive(entry)`（原始条目代理，**不要 `...entry` 拷贝**），否则 `v-model` 修改写不进原数据、保存会丢：

```js
// ✅ 正确：返回原始条目的响应式代理
return entries.map(entry => {
    if (!entry || typeof entry !== 'object') return entry;
    return reactive(entry);
});
```

### 5. 分类存放在 `libItem` 而非卡片文件

`category`/`customTags` 是**库项目**字段，不要写进 `cardData`（否则会污染保存到磁盘的卡片文件）。右侧分组选择器通过 computed getter/setter 映射到 `libItem.category`。

### 6. PNG 卡片保存与换图

- `main.js` 的 `writeTavernPNGChunk()` 负责把更新后的 JSON 写回 PNG 的 `chara`/`ccv3` 块（含 CRC32 重算、保留原图）。找不到卡片数据块时返回 `null`
- 含多个 chara/ccv3 块的卡片首块损坏时继续扫后续块（PNG 多块救援）
- 换卡图（`card:replaceImage`）用 sharp 转 PNG + 内嵌数据校准 + 往返校验，绝不出废卡

### 7. Windows 盘符与 `local-file://` 协议

盘符冒号会被 URL 规范化剥离，本地图片用查询参数传路径：
`local-file://img/?path=<encodeURIComponent(绝对路径)>`

### 8. 分组系统（物理文件夹）

- **分组 = 库目录下的一级子文件夹**：新建分组 = 建文件夹、移动卡片 = 物理移动文件、重命名分组 = 重命名文件夹（自动刷新全库）
- 预设分组 `defaultCategories` 是 **`ref`**（支持动态重命名），所有使用处必须 `.value`
- `has_lorebook` / `has_regex` 是特殊过滤 key（不在分组下拉中）
- 「全部」(all) 是视图模式，不可重命名

### 9. IPC 传参必须剥离 Vue 响应式 Proxy

`ipcRenderer.invoke` 无法 structured clone Vue 的响应式 Proxy（报 `An object could not be cloned`）。**任何把 `reactive`/`ref` 数据直接传 IPC 的代码都会在运行时崩溃**（静态检查测不出）。

✅ 传参前统一深拷贝剥离：

```js
const plainData = JSON.parse(JSON.stringify(cardData.value));
await window.electronAPI.saveCard(path, plainData);
```

### 10. 世界书脏形态安全提取

部分 JSON 角色卡的 `character_book`（内嵌世界书）是特殊形态——`entries` 为字典对象（`{ "0": {...} }`）、或 `character_book` 本身是数组（老 V1 格式，此时 `.entries` 命中数组原型方法）。旧写法会拿错值导致 `.forEach` TypeError → 角色栏消失/空屏。

✅ 统一使用 `cardLoader.js` 的 `extractBookEntries()`（数组优先识别 → entries 数组 → 字典 `Object.values`；任何形态永不抛错），已在全链路 9 处消费点接入。

### 11. 组合式函数 TDZ 陷阱

从 composables 解构的变量若被 setup 更早位置引用，会触发 `ReferenceError`（vite build 编译通过但运行时崩溃、白屏）。

✅ 被 setup 早期引用的状态（如 `snapshotConfig`）必须**状态提升到 App.vue 顶层**定义，再通过参数注入 composable。改动后必须 `npx electron . --disable-gpu --enable-logging` 真实启动验证。

### 12. 前端依赖统一走 npm + Vite

本项目已工程化升级：`vue` / `echarts` 等均通过 `npm install` 安装并由 Vite 打包（`vite build` 输出到 `web/`）。新增依赖：

```bash
npm install <包名>
```

⚠️ 依赖安装到 `node_modules` 会自动参与 Vite 打包；若需在渲染进程直接 `import`，请确认其可被 Vite 正确处理（或配置 `resolve.alias`）。

### 13. `build.files` 是白名单 —— 主进程新增 `require` 必须同步

`package.json` 的 `build.files` 只有**列进去的文件**才会进 `app.asar`。
主进程（`main.js` / `main/**/*`）新增一个 `require('./js/utils/xxx.js')` 时，
如果白名单没覆盖到，**源码版一切正常**（磁盘上文件都在），
但装完包一启动就 `Cannot find module`，主进程直接崩、软件打不开。

✅ **纪律**：主进程依赖一律**按目录通配**收录（如 `js/utils/**/*`），
**禁止逐个文件列** —— 漏一个就是启动崩溃（v2.5.0 真实踩过）。

✅ **发版前必跑**：

```powershell
node scripts/check-asar-completeness.mjs
# 解析主进程全部相对 require，逐条核对 app.asar 条目；
# 缺失即列出「哪个文件 require 什么」并以退出码 1 阻断发版
```

### 14. `<transition>` 离场卡死会留下「隐形遮罩」

`<transition name="fade">` 包裹的弹窗，如果离场过渡的 `transitionend`
没触发（如起始态与终态 opacity 相同），Vue 会**永远停在 `*-leave-*` 阶段**，
节点不卸载。此时元素 `opacity: 0`（肉眼看不见）却 `pointer-events: auto`，
把整个界面的点击全吞掉 —— 用户感知是「点什么都没反应」，且看不出任何异常。

✅ 全局过渡改用 **CSS `animation`**（`animationend` 由时间驱动，必定触发），
并给所有 `*-leave-active` 加 **`pointer-events: none`** 兜底。

✅ 排查手法：数一下 `div.fixed.inset-0` 的残留数量，看有没有 `-leave-` class：

```js
[...document.querySelectorAll('div')]
  .filter(d => /fixed/.test(d.className) && /inset-0/.test(d.className))
  .map(d => ({ cls: d.className, pe: getComputedStyle(d).pointerEvents }));
```

---

## 🛡️ 数据与安全机制

| 机制 | 位置 | 说明 |
|------|------|------|
| 配置持久化 | `userData/app_config.json` | 统一权威配置中枢（分组/标签/API/UI 状态），原子写入（tmp + rename） |
| 保存快照 | 卡片同目录 `.bak_history/时间戳_文件名` | 每次覆盖保存前自动备份旧文件；内容哈希去重防膨胀 |
| 回收站 | `userData/jsTavern_Trash/` 全局回收站 | 删除=移动，可手动找回；同名加时间戳防互覆 |
| 崩溃兜底 | `userData/crash.log` | 主进程 `uncaughtException`/`unhandledRejection` 落盘 + 弹窗 |
| 渲染兜底 | 控制台 | `window.onerror` + Vue `app.config.errorHandler` |
| 路径白名单 | `main.js` | 全部文件类 IPC 校验「卡片库/世界书目录/酒馆根/扫描根/userData」白名单，越界读写拒绝 |
| 协议安全 | `main.js` | `app://` 路径穿越校验、`will-navigate` 拦截、`setWindowOpenHandler` deny、CSP 响应头 |
| XSS 防护 | 渲染层 | DOMPurify 清洗聊天渲染内容，禁脚本/事件/iframe/外联图片 |
| 环路防护 | `main.js` | 4 处递归扫描 realpath 去重，符号链接/junction 环路不再死循环 |
| 原子写入 | `main.js` | saveCard/世界书保存/PNG 升级统一 tmp 唯一命名 + rename，中断不产生半截文件 |
| 集成包导出 | 用户自选目录 `${角色名}_Package/` | 主卡 + worldbook.json + regex_scripts.json |
| 酒馆安装路径校验 | `main/stManager.js` | 安装前校验盘符/空目录/剩余空间/路径长度；目录已有酒馆则转「升级」而非覆盖 |
| 卸载安全 | `main/stManager.js` | ① 两档（只删酒馆 / 彻底删除）均需**手输 `DELETE`**；② 删前默认备份；③ 注册表项按 `Publisher` / `UninstallString` 校验归属，**浏览器安装的 PWA 一律跳过**；④ 删目录前验证确实是酒馆（`package.json` name / `server.js`+`public`） |
| 子进程安全 | `main/stManager.js` | 全部 `spawn` + 参数数组（不拼命令行串）；`GIT_TERMINAL_PROMPT=0` 防 `git pull` 挂死；超时强杀进程树 |

---

## 📦 打包与发布

### 基础打包

```bash
npm run build
```

### 离线打包（GitHub 网络慢时）

electron-builder 打包前会下载 Electron 二进制（本机访问 GitHub 慢会长时间卡在 `downloaded label=electron`）。复用本地已安装的 Electron 可完全跳过下载：

```powershell
$env:ELECTRON_BUILDER_OFFLINE="true"
npx electron-builder --win nsis --config.electronDist="$(Resolve-Path node_modules\electron\dist)"
```

> ⚠️ 注意：electron-builder 卡住时**不要误杀 node 进程**（它本身是 node 进程，正在下载）。用 `electronDist` 后基本不会再卡。

### 自定义应用图标

`build/icon.ico` 已配置（`package.json` → `win.icon`）。想重新生成：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File "build\generate-icon.ps1"
```

> ⚠️ 必须用 **pwsh**（PowerShell 7）运行，Windows PowerShell 5.1 会因 UTF-8 编码乱码报错。

### 代码签名（推荐公开发布前配置）

无证书时当前构建保持 `signAndEditExecutable: false`。拿到数字证书（`.pfx`）后：

```json
"win": {
  "signAndEditExecutable": true,
  "certificateFile": "path/to/your-cert.pfx",
  "certificatePassword": "证书密码"
}
```

或使用环境变量 `CSC_LINK` / `CSC_KEY_PASSWORD`（推荐，避免密码入库）。签名后可消除 SmartScreen 拦截、降低杀软误报。

### 版本发布（GitHub Releases + OTA）

**⚠️ 必须上传 `latest.yml`**——electron-updater 通过 `releases/download/<tag>/latest.yml` 获取更新信息，缺失则 OTA 静默更新失败（404）！

完整发布流程：

1. 修改 `package.json` 的 `version`（如 2.1.0 → 2.1.1）
2. `RELEASE_NOTES.md` 顶部加新版本节
3. README 下载链接/产物名同步版本号
4. `npm run build`（或上面的离线打包）
5. 上传 GitHub Release（exe + latest.yml + zip）
5. 创建 GitHub Release（tag 用 `vX.Y.Z`，必须与 package.json version 对应）：
   ```powershell
   gh release create vX.Y.Z --repo tian2418671-sys/JSKZX --notes-file notes.md
   ```
6. **上传资产（exe + latest.yml 必须同传）**：
   ```powershell
   gh release upload vX.Y.Z "dist_new\sillytavern-card-manager-X.Y.Z.exe" "dist_new\latest.yml" "dist_new\sillytavern-card-manager-X.Y.Z.exe.blockmap" "dist_new\sillytavern-card-manager-X.Y.Z.zip" --repo tian2418671-sys/JSKZX
   ```
7. 覆盖发布同版本时：先 `gh release delete-asset` 删同名旧资产，再 `gh release upload ... --clobber` 上传
8. 验证 OTA 链路：
   ```powershell
   Invoke-WebRequest "https://github.com/tian2418671-sys/JSKZX/releases/download/vX.Y.Z/latest.yml"
   # 应返回 200
   ```

> 🔴 **踩坑记录**：v1.8.5 曾因漏传 `latest.yml` 导致全部用户 OTA 静默更新失败（electron-updater 请求 404）。发布后务必验证 latest.yml 可访问。

### 静默升级机制

- `main.js` 使用 `electron-updater`：`autoDownload=false` + `autoInstallOnAppQuit=true`
- `sys:installUpdate` 调用 `autoUpdater.quitAndInstall(true, true)`（`isSilent=true` 静默安装不弹向导，`isForceRunAfter=true` 装完自动重启）
- **前提**：保持 per-user 安装（`perMachine` 勿设 true），否则无 UAC 提权静默写入会 EACCES

---

## 🔧 开发指南：如何新增功能

### 新增一个「前端按钮 → 主进程能力」的功能（标准流程）

1. **`main.js`** 注册 IPC：
   ```js
   ipcMain.handle('my:newFeature', async (event, arg) => {
       try { /* ... */ return { success: true, data }; }
       catch (e) { return { success: false, error: e.message }; }
   });
   ```
2. **`preload.js`** 暴露：
   ```js
   newFeature: (arg) => ipcRenderer.invoke('my:newFeature', arg),
   ```
3. **`js/components/App.vue`** 在 `setup()` 中定义方法并加入 `return { ... }`（同时加入 `provide('appCtx', ctx)` 供子组件共享）。
4. 绑定到模板 `@click` / `v-model`（或拆分为新的 SFC 子组件挂到 `App.vue` 模板）。

### 新增一个「纯前端状态」的功能

在 `js/components/App.vue` 的 `setup()` 中：
1. 定义 `ref` / `computed` / `reactive`
2. **务必加入 `return { ... }`**（模板只能访问暴露的成员）
3. 若需在 HeaderBar / SidebarPanel / EditorPanel 等子组件中使用，需一并加入 `provide('appCtx', ctx)` 的 `ctx` 对象
4. 若逻辑复杂（>100 行），抽到 `js/composables/` 作为组合式函数（注入依赖 + return 状态/方法），再在 App.vue 解构

### 新增 / 拆分一个弹窗组件（SFC 规范）

1. 在 `js/components/` 新建 `XxxModal.vue`，声明 `props`（父传子状态）+ `emits`（子传父事件）
2. 在 `App.vue` 模板中挂载 `<xxx-modal :show="..." @close="..." />` 并注册组件
3. ⚠️ **组件注册名陷阱**：模板 kebab 标签 `xxx-yyy-modal` 只能解析为 `XxxYyyModal`（首字母大写、连续大写字母会被折叠为单个大写）。若组件名含连续大写（如 `AITagModal`），必须用小写化注册名 `AiTagModal`，否则弹窗静默失效
4. ⚠️ 事件名大小写：子组件 emit camelCase（`update:newAICandidateTag`），父模板必须监听 camelCase `@update:newAICandidateTag`（**kebab-case 监听不会匹配 camelCase emit**）

### 需要输入的场景（禁止用 `prompt`）

```js
const value = await appPrompt('标题：', '默认值');
if (value && value.trim() !== '') { /* 处理 */ }
```

### 确认/提示（禁止用 `confirm`/`alert`）

```js
const ok = await confirmDialog('确定要删除吗？');  // Electron 中 window.confirm 静默返回 null
nativeAlert('保存成功', 'info');                   // type 仅支持 none/info/error/question/warning
```

### 新依赖 / 新前端库

1. `npm install <包名>`（Vite 自动打包进产物）
2. 在 `js/components/*.vue` 或 `js/utils/*.js` 中 `import` 使用
3. `package.json` 的 `build.files` 已含 `web/**/*`（Vite 构建产物）；
   ⚠️ **若新增了主进程依赖（`main.js` / `main/**/*` 里的 `require`），
   必须确认 `build.files` 覆盖到它** —— 源码版正常但打包版会 `Cannot find module`
   （见「关键坑 13」）。推荐按目录通配，发版前跑 `node scripts/check-asar-completeness.mjs`。

### 提交前自查清单

- [ ] `node --check` / `get_errors` 无语法错误
- [ ] `npm test` 单测全绿（1476 用例）
- [ ] 新增成员已加入 `setup()` 的 `return` 与 `ctx`
- [ ] IPC 传参已 `JSON.parse(JSON.stringify(...))` 剥离 Proxy
- [ ] 未引入外部 CDN / 未使用 `prompt`/`confirm`/`alert` / 未对 `cardData` 深层响应式
- [ ] 改动后真实启动验证（`npx electron . --disable-gpu --enable-logging`，vite build 不验证运行时）

---

## 🔍 常见问题排查

| 现象 | 原因 / 解决 |
|------|------------|
| 点击按钮无反应 | 大概率用了 `prompt()` → 改用 `appPrompt` |
| 页面空白 | 生产模式由 `app://` 加载 `web/` 构建产物——请先执行 `npm run build:web`；开发模式需先启动 `npm run dev` 再 `npm run start:dev`；或组合式函数 TDZ（见关键坑 11） |
| 世界书改完保存丢失 | `worldbookEntries` 必须返回 `reactive(entry)` 而非 `...entry` 拷贝 |
| 导入 JSON 卡后角色栏消失/空屏 | 内嵌世界书脏形态 → 已用 `extractBookEntries` 全链路修复；升级到 v1.8.4+ |
| 传 IPC 报「An object could not be cloned」 | 传了 Vue 响应式 Proxy → 先 `JSON.parse(JSON.stringify(...))` 剥离 |
| 大卡片切换卡顿 | 已用 `shallowRef` 优化；新增功能勿对 `cardData` 深层依赖响应式 |
| 千卡库启动慢/未响应 | 已做异步分片 + I/O 风暴治理；升级到 v1.8.5 |
| 检查更新报错/不弹更新 | 确认 GitHub Release 上传了 `latest.yml` 且 tag 为 `vX.Y.Z`；开发模式会提示「开发模式跳过更新检测」（正常） |
| 更新后弹「重装向导」 | 旧版 bug；升级到 v1.8.2+（`quitAndInstall(true, true)` 静默升级） |
| 打包报 EBUSY 锁文件 | 有应用实例在运行（含 win-unpacked 正式版）→ 按 `Path -like '*JSK管理*'` 杀进程后再打包 |
| electron-builder 卡住不动 | 正在下载 Electron（本机 GitHub 慢）→ 用 `electronDist` 离线打包，勿误杀进程 |
| 打包后无图标 | 确认 `build/icon.ico` 存在且 `package.json` `win.icon` 配置正确 |
| 安装包被杀软报毒 | 未签名 + Electron 特征；建议代码签名 |
| 装完启动弹 `Cannot find module './js/...'` | `build.files` 白名单漏了主进程依赖 → 按目录通配收录（见关键坑 13），发版前跑 `node scripts/check-asar-completeness.mjs` |
| 界面「点什么都没反应」但看不出异常 | 离场过渡卡死留下隐形遮罩（`opacity:0` + `pointer-events:auto`）→ 见关键坑 14 |
| 酒馆「升级」报 `local changes would be overwritten` | 旧版行为；现已在升级前自动备份并 `git stash`，升级后自动恢复。若仍失败，备份在 `<酒馆上级目录>\_jsk-runtime\backups\local-changes-*` |
| 酒馆已是最新版却一直显示「升级」 | 旧版行为；现新增「检查更新」，已最新时按钮直接置灰（见 v2.5.0） |

---

## 🤝 开源与贡献

### 开源说明

- **许可证**：MIT（详见下方 `LICENSE` 章节）
- 本项目为**纯本地**工具：不上传任何用户数据、无遥测、无广告
- 所有第三方前端库已本地化，构建产物完全离线可用

### 如何贡献

1. `Fork` 本仓库并克隆到本地
2. 创建功能分支：`git checkout -b feat/your-feature`
3. 本地运行 `npm start` 开发自测
4. 提交前自查（见[提交前自查清单](#提交前自查清单)）
5. 提交并创建 Pull Request，附上改动说明与测试步骤

### 建议的提交信息格式

```
feat: 新增关系图谱枢纽高亮
fix: 修复 Shift 连选在搜索后索引错位
perf: cardData 改用 shallowRef 优化切换卡顿
docs: 补充开发者文档
```

---

## 📄 License

本项目基于 **MIT License** 开源。使用时请遵守许可证条款。

---

*由开发者社区维护 · 本地优先 · 离线可用 · 数据只属于你自己*
