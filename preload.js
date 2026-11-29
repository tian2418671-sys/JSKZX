/**
 * 预加载脚本：通过 contextBridge 安全地把主进程能力暴露给渲染进程
 * 渲染进程只能通过 window.electronAPI 访问这些受控方法，无法直接触碰 Node.js
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    // 触发选择文件夹（返回扫描结果）
    selectFolder: () => ipcRenderer.invoke('dialog:openFolder'),
    // 加载上次的配置（返回扫描结果）
    loadConfig: () => ipcRenderer.invoke('config:load'),
    // 重新扫描当前角色卡库目录（刷新按钮用，无需重新弹目录选择框）
    rescanLibrary: (folderPath, opts) => ipcRenderer.invoke('library:rescan', folderPath, opts),
    // 📊 AR-49：角色卡库重扫的**真实进度**心跳（查重前重扫用；需给 rescanLibrary 传 {withProgress:true}）
    //    ⚠️ 与世界书 `onWbScanProgress`（'wb:scan-progress'）是**两条独立通道**：
    //       角色卡扫描是单次 IPC 调用，必须在调用内推进度，不能复用世界书的心跳。
    onLibraryScanProgress: (callback) => {
        ipcRenderer.removeAllListeners('library:scan-progress'); // 防止重复绑定
        ipcRenderer.on('library:scan-progress', (event, data) => callback(data));
    },
    // 📁 物理文件夹分组：在库目录下新建分组文件夹
    createGroupFolder: (data) => ipcRenderer.invoke('fs:createGroupFolder', data),
    // 📁 物理文件夹分组：重命名分组文件夹（同步迁移子文件夹内卡片路径）
    renameGroupFolder: (data) => ipcRenderer.invoke('fs:renameGroupFolder', data),
    // 📁 物理文件夹分组：移动卡片文件到目标分组文件夹
    moveCardToGroup: (data) => ipcRenderer.invoke('fs:moveCardToGroup', data),
    // 🧹 物理文件夹分组：删除空分组文件夹（删除卡片后自动清理空分组用，只删空目录）
    deleteEmptyGroupFolder: (data) => ipcRenderer.invoke('fs:deleteEmptyGroupFolder', data),
    // 📸 历史快照：更新快照配置（开关/冷却间隔/最大保留数）
    updateSnapshotConfig: (config) => ipcRenderer.invoke('settings:updateSnapshotConfig', config),
    // 📸 历史快照：手动为指定卡片创建快照（绕过冷却）
    createManualSnapshot: (filePath) => ipcRenderer.invoke('card:createManualSnapshot', filePath),
    // 📸 历史快照：列出指定卡片的历史快照（.bak_history 内，按时间倒序）
    listCardSnapshots: (filePath) => ipcRenderer.invoke('card:listSnapshots', filePath),
    // 📸 历史快照：从快照恢复指定卡片（先备份当前版本再覆盖）
    restoreCardSnapshot: (payload) => ipcRenderer.invoke('card:restoreSnapshot', payload),
    // 🗑️ 历史快照：删除指定卡片的一条历史快照
    deleteCardSnapshot: (snapshotPath) => ipcRenderer.invoke('card:deleteSnapshot', snapshotPath),
    // 🧹 历史快照：一键清理全部历史快照垃圾（递归删除库目录下所有 .bak_history，释放硬盘空间）
    cleanAllSnapshots: (libraryPath) => ipcRenderer.invoke('sys:cleanAllSnapshots', libraryPath),
    // 🧹 历史快照：清理孤儿快照目录（卡片已删除但 .bak_history 残留）
    cleanOrphanSnapshots: (libraryPath) => ipcRenderer.invoke('sys:cleanOrphanSnapshots', libraryPath),
    // 【已删除】getGlobalTags / saveGlobalTags / saveUiSettings：渲染层零调用（全局状态统一走 loadAppConfig/saveAppConfig）
    // 读取通用 UI 状态（旧环境 tavern_manager_config.json 只读回退，仅 app_config.json 不存在时使用）
    getUiSettings: () => ipcRenderer.invoke('config:getUiSettings'),
    // 🛡️ 统一持久化中枢：读取 app_config.json 全量配置（语言/分组/全局标签池/卡片覆盖层/API Key）
    loadAppConfig: () => ipcRenderer.invoke('sys:loadConfig'),
    // 🛡️ 统一持久化中枢：原子写入 app_config.json（全量替换，必须传完整配置对象）
    saveAppConfig: (configData) => ipcRenderer.invoke('sys:saveConfig', configData),
    // 🧹 F2：找出配置中「文件已不存在」的卡片路径键（只读自身配置，不改写；删除由渲染层统一落盘）
    findMissingCardKeys: () => ipcRenderer.invoke('sys:findMissingCardKeys'),
    // 读取图片二进制数据（用于解析内置 JSON）
    readBuffer: (filePath) => ipcRenderer.invoke('file:readBuffer', filePath),
    // 读取文本（用于 JSON 卡片）
    readText: (filePath) => ipcRenderer.invoke('file:readText', filePath),
    // 🗂️ 拖拽导入分流：把世界书/预设 JSON 写到各自库目录（重名自动加后缀，不覆盖）
    // 用法：importJsonToDir({ dirPath, items: [{ path, name, data? }] })
    //   → { success, saved: [文件名], skipped: [{name,reason}], error }
    importJsonToDir: (params) => ipcRenderer.invoke('file:importJsonToDir', params || {}),
    // 🗂️ 拖拽分流专用：读取白名单外的拖入 .json（只读、仅 .json、≤8MB）
    //    ⚠️ 与 readText 的区别：readText 有白名单校验，拖入文件通常在桌面/下载目录，读不到。
    peekJsonForDrop: (filePath) => ipcRenderer.invoke('file:peekJsonForDrop', filePath),
    // 🧩 拖拽插件/脚本：把文件复制到插件库目录（不限扩展名，仅白名单目录 + 内容去重）
    importPluginFiles: (params) => ipcRenderer.invoke('file:importPluginFiles', params || {}),
    // 🚀 v2.0 批量读取：单条 IPC 携带至多 64 张卡，万张导入从「万次往返」降到「百次」
    // readTextBatch(paths[]) → [{path,text,ok}]；readEmbeddedBatch([{path,size}]) → [{path,data,ok}]
    readTextBatch: (paths) => ipcRenderer.invoke('files:readTextBatch', paths),
    readEmbeddedBatch: (paths) => ipcRenderer.invoke('files:readEmbeddedBatch', paths),
    // ⬇️ v2.3.6 通用「保存文本文件」（系统保存对话框；不接收任意目标路径）
    // 用法：saveTextFile({ defaultName, content, filters?, encoding? }) → { ok, canceled, path, bytes?, error? }
    saveTextFile: (params) => ipcRenderer.invoke('file:saveTextFile', params),
    // 📦 v2.3.6 整库冷备（一键全量快照）—— 逐文件复制 + 进度 + 轮转；恢复 = 改名 + 复制
    //   create({libraryPath,destRoot,keep,label}) → {ok,backupDir,fileCount,bytes,trashed[],error?}
    //   list({destRoot}) → {ok,items[{dir,name,createdAt,fileCount,bytes,libraryPath,appVersion}]}
    //   restore({backupDir,libraryPath}) → {ok,safeCopyPath,error?} ｜ remove({backupDir}) → {ok}
    //   cancel() ｜ onProgress(cb) 订阅 'backup:full:progress'（{phase,done,total,bytesDone,bytesTotal}）
    fullBackup: {
        create: (params) => ipcRenderer.invoke('backup:full:create', params),
        list: (params) => ipcRenderer.invoke('backup:full:list', params),
        restore: (params) => ipcRenderer.invoke('backup:full:restore', params),
        remove: (params) => ipcRenderer.invoke('backup:full:delete', params),
        cancel: () => ipcRenderer.invoke('backup:full:cancel'),
        openDir: (targetPath) => ipcRenderer.invoke('backup:full:openDir', targetPath),
        onProgress: (callback) => { ipcRenderer.on('backup:full:progress', (event, data) => callback(data)); }
    },
    // 保存卡片 JSON 到本地文件
    saveCard: (filePath, updatedJson) => ipcRenderer.invoke('file:saveCard', filePath, updatedJson),
    // 📸 换角色卡图：选择新图并替换，返回新路径与校验校准报告
    replaceCardImage: (data) => ipcRenderer.invoke('card:replaceImage', data),
    // 原生消息对话框（替代 alert）
    showMessage: (options) => ipcRenderer.invoke('dialog:showMessage', options),
    // 系统级拖拽复制文件到卡片库
    copyToLibrary: (sourcePaths, targetFolder) => ipcRenderer.invoke('file:copyToLibrary', sourcePaths, targetFolder),
    // 🚀 全盘检索专属：外部卡片强行收编（只校验目标库，源为检索结果不校验；同名跳过）
    importExternalCards: (sourceFiles, destFolder) => ipcRenderer.invoke('sys:importExternalCards', sourceFiles, destFolder),
    // 获取拖拽文件的真实路径（Electron 33 起 File.path 已废弃，改用 webUtils）
    getPathForFile: (file) => webUtils.getPathForFile(file),
    // 聊天测试接口（OpenAI 兼容 / Anthropic 双协议，经主进程转发以绕过 CORS；apiType: 'openai' | 'anthropic'）
    sendChatMessage: (endpoint, payload, apiKey, apiType) => ipcRenderer.invoke('chat:send', endpoint, payload, apiKey, apiType),
    // 🛑 立即中断在途 chat 请求（打标「⏸ 暂停」用）→ { ok, aborted }
    abortChatMessage: () => ipcRenderer.invoke('chat:abort'),
    // 拉取服务端可用模型列表（GET /v1/models，经主进程转发以绕过 CORS）
    fetchModels: (endpoint, apiKey, apiType) => ipcRenderer.invoke('models:fetch', endpoint, apiKey, apiType),
    // 彻底删除本地文件（高危操作，需前端确认后调用）
    deleteFile: (filePath) => ipcRenderer.invoke('file:delete', filePath),
    // 一键导出角色卡完整整合包（主卡 + 独立世界书 + 正则脚本）
    exportPackage: (filePath, cardData) => ipcRenderer.invoke('file:exportPackage', filePath, cardData),
    // 批量打包导出多张卡片
    exportBatchPackage: (filePaths) => ipcRenderer.invoke('file:exportBatchPackage', filePaths),
    // 磁盘扫描：获取所有存在的盘符
    getWindowsDrives: () => ipcRenderer.invoke('get-windows-drives'),
    // =========================================================
    // 🪟 窗口控制（窗口化 / 最大化 / 全屏 / 最小化 / 关闭）
    //    背景：界面用自绘界头 + `autoHideMenuBar`，系统标题栏按钮不可见，
    //    渲染层必须能自己控制窗口，否则用户无法还原/调整窗口大小。
    // =========================================================
    windowGetState: () => ipcRenderer.invoke('window:getState'),
    windowMinimize: () => ipcRenderer.invoke('window:minimize'),
    windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
    windowToggleFullScreen: () => ipcRenderer.invoke('window:toggleFullScreen'),
    windowRestore: () => ipcRenderer.invoke('window:restore'),
    windowClose: () => ipcRenderer.invoke('window:close'),
    /** 订阅窗口最大化/全屏状态变化（主进程推送，返回取消订阅函数） */
    onWindowStateChanged: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.on('window:state-changed', handler);
        return () => ipcRenderer.removeListener('window:state-changed', handler);
    },
    // 磁盘扫描：扫描指定盘符/文件夹（无参时主进程弹出原生目录选择器；useFilter 控制体积过滤；excludeFolder 排除当前库）
    scanTargetFolder: (targetPath, useFilter, excludeFolder) => ipcRenderer.invoke('scan-target-folder', targetPath, useFilter, excludeFolder),
    // 磁盘扫描：接收主进程扫描进度心跳
    onScanProgress: (callback) => {
        ipcRenderer.removeAllListeners('scan-progress'); // 防止重复绑定
        ipcRenderer.on('scan-progress', (event, data) => callback(data));
    },
    // 用系统资源管理器打开指定文件夹（查看快照/回收站等；相对路径自动解析）
    openPath: (targetPath) => ipcRenderer.invoke('system:openPath', targetPath),
    // 推送角色卡到酒馆（经主进程以 multipart 上传，绕过 CORS）
    pushToTavern: (params) => ipcRenderer.invoke('tavern:push', params),
    // 通用选择文件夹对话框（绑定酒馆本地根目录）
    selectGenericFolder: () => ipcRenderer.invoke('dialog:selectGenericFolder'),
    // 选择自定义卡库目录（TT 酒馆等任意角色卡目录）
    selectPushFolder: () => ipcRenderer.invoke('dialog:selectPushFolder'),
    // 智能嗅探酒馆本地根目录（遍历常见路径 + 指纹验证）
    autoDetectTavernPath: () => ipcRenderer.invoke('tavern:autoDetectPath'),
    // 物理拷贝卡片到酒馆 characters 目录（本地直推）
    pushToSillyTavernDir: (paths, rootPath) => ipcRenderer.invoke('tavern:pushDir', paths, rootPath),
    // 物理拷贝卡片到任意自定义卡库目录（TT 酒馆等）
    pushToCustomDir: (paths, targetDir) => ipcRenderer.invoke('library:pushToFolder', paths, targetDir),
    // 🌍 世界书专属通道：扫描目录下的 .json 世界书（返回含 entries 字段的合法世界书列表）
    //    opts.rescan = true 用于「查重/版本对比前重扫」：跳过新目录指纹验证（目录必须已在白名单内）
    //    opts.fastListOnly = true ⚡ 秒开：**只 readdir+stat，不读文件内容**（1001 本 43ms vs 读内容 36s）
    scanWorldbooks: (dirPath, opts) => ipcRenderer.invoke('wb:scan', dirPath, opts),
    // 🌍 世界书元数据后台补全（秒开阶段 2）：只返回 { path, wbName, entryCount }，**不返回正文**
    fetchWorldbookMeta: (paths) => ipcRenderer.invoke('wb:meta', paths),
    onWbMetaProgress: (callback) => {
        ipcRenderer.removeAllListeners('wb:meta-progress');
        ipcRenderer.on('wb:meta-progress', (event, data) => callback(data));
    },
    // 🌍 世界书专属通道：接收扫描进度心跳（T2 真进度条）
    //    ⚠️ 与角色卡 `onScanProgress`（'scan-progress'）是**两条独立通道**：
    //       世界书扫描是单次 IPC 调用，必须在调用内推进度，不能复用角色卡的心跳。
    onWbScanProgress: (callback) => {
        ipcRenderer.removeAllListeners('wb:scan-progress'); // 防止重复绑定
        ipcRenderer.on('wb:scan-progress', (event, data) => callback(data));
    },
    // 🌍 世界书专属通道：物理覆写世界书文件（保存前自动 .bak_history 快照备份）
    saveWorldbook: (params) => ipcRenderer.invoke('wb:save', params),
    // 🌍 世界书专属通道：从网络拉取世界书 JSON（主进程转发，绕开渲染层 CORS）
    fetchWbUrl: (url) => ipcRenderer.invoke('wb:fetchUrl', url),
    downloadCardFromUrl: (data) => ipcRenderer.invoke('card:downloadFromUrl', data),
    encryptSecret: (plain) => ipcRenderer.invoke('secret:encrypt', plain),
    decryptSecret: (cipher) => ipcRenderer.invoke('secret:decrypt', cipher),
    // 💬 测卡数据专属落盘（会话/变量树/聊天设置）：独立 chat_store.json，原子写入。
    //    ⚠️ 刻意不走 sys:saveConfig —— 后者是「整份 app_config.json 全量替换」，
    //    而 app_config.json 的权威 payload 由渲染层 useConfigPersistence 全量生成，
    //    任何第三方部分写入都会被下一次 syncConfigToDisk 覆盖，并反过来覆盖掉别人的字段。
    loadChatStore: () => ipcRenderer.invoke('chatStore:load'),
    saveChatStore: (data) => ipcRenderer.invoke('chatStore:save', data),
    // 🧠 测卡·长期记忆通道（独立 memory_store.json，原子写入；契约与移动版 api.memory* 一致）
    //    桌面版过去只有 chatBridge 的失败桩（记忆检索恒为空），2026-09-13 补齐：
    //    发送前 buildMemoryContext 检索注入 system，发送后 recordMessage/recordFact 写入。
    memoryAdd: (payload) => ipcRenderer.invoke('memory:add', payload),
    memoryUpdate: (id, patch) => ipcRenderer.invoke('memory:update', { id, patch }),
    memoryRemove: (id) => ipcRenderer.invoke('memory:remove', id),
    memoryClear: (type) => ipcRenderer.invoke('memory:clear', type),
    memoryList: (payload) => ipcRenderer.invoke('memory:list', payload),
    memorySearch: (payload) => ipcRenderer.invoke('memory:search', payload),
    memoryStats: () => ipcRenderer.invoke('memory:stats'),
    // 🧠 记忆 v4.1（D1 卡级分桶 / D1a 路径跟随）：确认、迁移、删卡清理
    memoryConfirm: (id, confirmed) => ipcRenderer.invoke('memory:confirm', { id, confirmed }),
    memoryMigrateData: (mappings) => ipcRenderer.invoke('memory:migrateData', { mappings }),
    memoryMigrateCard: (payload) => ipcRenderer.invoke('memory:migrateCard', payload || {}),
    memoryClearByCard: (cardPath) => ipcRenderer.invoke('memory:clearByCard', { cardPath }),
    // 🌍 世界书专属通道：新建世界书文件（网址导入落盘）
    createWorldbook: (params) => ipcRenderer.invoke('wb:create', params),
    // 🌍 世界书专属通道：重命名世界书物理文件
    renameWorldbookFile: (params) => ipcRenderer.invoke('wb:rename', params),
    // 🌍 世界书专属通道：列表某本世界书的历史快照
    listWorldbookSnapshots: (filePath) => ipcRenderer.invoke('wb:listSnapshots', filePath),
    // 🌍 世界书专属通道：回滚到指定快照
    restoreWorldbookSnapshot: (payload) => ipcRenderer.invoke('wb:restoreSnapshot', payload),
    // 🌍 世界书专属通道：删除一条世界书历史快照
    deleteWorldbookSnapshot: (snapshotPath) => ipcRenderer.invoke('wb:deleteSnapshot', snapshotPath),
    // 🌍 世界书专属通道：批量导出已落盘世界书
    exportWorldbooksBatch: (filePaths) => ipcRenderer.invoke('wb:exportBatch', filePaths),
    // ⚙️ 预设专属通道：扫描目录下的 .json 预设文件
    scanPresets: (dirPath) => ipcRenderer.invoke('preset:scan', dirPath),
    // ⚙️ 预设专属通道：物理覆写预设文件（保存前自动快照备份）
    savePreset: (params) => ipcRenderer.invoke('preset:save', params),
    // ⚙️ 预设专属通道：新建预设文件
    createPreset: (params) => ipcRenderer.invoke('preset:create', params),
    // ⚙️ 预设专属通道：重命名预设物理文件
    renamePresetFile: (params) => ipcRenderer.invoke('preset:rename', params),
    // ⚙️ 预设专属通道：列表预设历史快照
    listPresetSnapshots: (filePath) => ipcRenderer.invoke('preset:listSnapshots', filePath),
    // ⚙️ 预设专属通道：回滚到指定预设快照
    restorePresetSnapshot: (payload) => ipcRenderer.invoke('preset:restoreSnapshot', payload),
    // ⚙️ 预设专属通道：删除一条预设历史快照
    deletePresetSnapshot: (snapshotPath) => ipcRenderer.invoke('preset:deleteSnapshot', snapshotPath),
    // ⚙️ 预设专属通道：批量导出已落盘预设
    exportPresetsBatch: (filePaths) => ipcRenderer.invoke('preset:exportBatch', filePaths),
    // 🧩 插件专属通道：扫描目录下的插件（酒馆助手 JSON 脚本 / 散落脚本 / 扩展工程）
    scanPlugins: (dirPath) => ipcRenderer.invoke('plugin:scan', dirPath),
    // 🔗 插件链接安装：下载 GitHub 仓库 / zip / 单文件插件并落到插件库
    //    行为对齐 SillyTavern 官方 install 接口（http(s) only / 目录已存在则拒绝 / 失败回滚）
    installPluginFromUrl: (params) => ipcRenderer.invoke('plugin:installFromUrl', params || {}),
    // 🛠️ 酒馆「安装与维护」：一键装桌面版酒馆 / 启停 / 升级 / 两档卸载
    //    进度统一走 'st:progress' 事件（见 onStProgress）
    st: {
        inspect: (dirPath) => ipcRenderer.invoke('st:inspect', { dirPath }),
  scan: (params) => ipcRenderer.invoke('st:scan', params || {}),
  diagnose: (params) => ipcRenderer.invoke('st:diagnose', params || {}),
  checkUpdate: (params) => ipcRenderer.invoke('st:checkUpdate', params || {}),
        nodeStatus: () => ipcRenderer.invoke('st:nodeStatus', {}),
        installNode: (taskId) => ipcRenderer.invoke('st:installNode', { taskId }),
        checkPath: (dirPath) => ipcRenderer.invoke('st:checkPath', { dirPath }),
        install: (params) => ipcRenderer.invoke('st:install', params || {}),
        installDeps: (params) => ipcRenderer.invoke('st:installDeps', params || {}),
        cancel: (taskId) => ipcRenderer.invoke('st:cancel', { taskId }),
        start: (params) => ipcRenderer.invoke('st:start', params || {}),
        startConsole: (params) => ipcRenderer.invoke('st:startConsole', params || {}),
        stop: (params) => ipcRenderer.invoke('st:stop', params || {}),
        status: () => ipcRenderer.invoke('st:status', {}),
        update: (params) => ipcRenderer.invoke('st:update', params || {}),
        backup: (params) => ipcRenderer.invoke('st:backup', params || {}),
        inventory: (params) => ipcRenderer.invoke('st:inventory', params || {}),
        uninstall: (params) => ipcRenderer.invoke('st:uninstall', params || {}),
  uninstallEntries: () => ipcRenderer.invoke('st:uninstallEntries', {}),
        openUrl: (url) => ipcRenderer.invoke('st:openUrl', { url }),
        openFolder: (dirPath) => ipcRenderer.invoke('st:openFolder', { dirPath }),
        /** 订阅安装/运行进度；返回取消订阅函数 */
        onProgress: (cb) => {
            if (typeof cb !== 'function') return () => {};
            const handler = (_e, payload) => { try { cb(payload); } catch (err) { /* 忽略 */ } };
            ipcRenderer.on('st:progress', handler);
            return () => ipcRenderer.removeListener('st:progress', handler);
        },
    },
    // 🧩 插件专属通道：读取扩展工程文本资源源码
    readPluginFile: (filePath) => ipcRenderer.invoke('plugin:readFile', filePath),
    // 🧩 插件专属通道：物理覆写插件文本资源（工作区「代码」页编辑保存；原子写 + 白名单/类型/体积校验）
    writePluginFile: (params) => ipcRenderer.invoke('plugin:writeFile', params),
    // 🧩 插件「效果」预览：预览 HTML 存主进程内存，返回独立 app:// 预览 URL（绕过父页 CSP 对内联脚本的拦截）
    setPluginPreview: (html, opts) => ipcRenderer.invoke('plugin:setPreview', html, opts || {}),
    // 🧩 聊天界面段（状态栏界面）：生成 HTML → 主进程 app:// 独立路由 → 内联脚本可执行
    setChatHtmlSegment: (html) => ipcRenderer.invoke('chat:setHtmlSegment', html),
    // 🎬 重型卡（独立前端角色卡）：WebContentsView 只能由主进程创建，此处仅转发生命周期与布局
    heavyCard: {
        open: (card, rect) => ipcRenderer.invoke('heavycard:open', { card, rect }),
        close: (id) => ipcRenderer.invoke('heavycard:close', { id }),
        // ⚠️ rect 必须是 DIP（直接来自 getBoundingClientRect），绝不乘 devicePixelRatio
        // inset：让原生视图避开 DOM 浮层（如「显示工具栏」恢复按钮）—— DOM 的 z-index 管不到原生层
        setBounds: (id, rect, inset) => ipcRenderer.invoke('heavycard:setBounds', { id, rect, inset }),
        // D1：任何主界面弹窗/菜单打开，或离开 heavycards 模式时传 false
        setVisible: (visible) => ipcRenderer.invoke('heavycard:setVisible', { visible }),
        reload: (id, ignoreCache) => ipcRenderer.invoke('heavycard:reload', { id, ignoreCache }),
        setZoom: (id, factor) => ipcRenderer.invoke('heavycard:setZoom', { id, factor }),
        capture: (id) => ipcRenderer.invoke('heavycard:capture', { id }),
        clearCache: (id) => ipcRenderer.invoke('heavycard:clearCache', { id }),
        storageInfo: (card) => ipcRenderer.invoke('heavycard:storageInfo', { card }),
        openDataDir: (card) => ipcRenderer.invoke('heavycard:openDataDir', { card }),
        // 💾 存档备份（一卡一备份：原子快照 + 世代轮换恢复）
        listBackups: (card) => ipcRenderer.invoke('heavycard:listBackups', { card }),
        backup: (card, kind, keep) => ipcRenderer.invoke('heavycard:backup', { card, kind, keep }),
        restore: (card, backupName, keep) => ipcRenderer.invoke('heavycard:restore', { card, backupName, keep }),
        deleteBackup: (card, backupName) => ipcRenderer.invoke('heavycard:deleteBackup', { card, backupName }),
        openBackupDir: (card) => ipcRenderer.invoke('heavycard:openBackupDir', { card }),
        // 📦 跨机迁移
        exportBundle: (card, backupName) => ipcRenderer.invoke('heavycard:exportBundle', { card, backupName }),
        importBundle: (card) => ipcRenderer.invoke('heavycard:importBundle', { card }),
        // 📴 离线模式
        setOffline: (card, offline, whitelist) => ipcRenderer.invoke('heavycard:setOffline', { card, offline, whitelist }),
        blockedLog: () => ipcRenderer.invoke('heavycard:blockedLog'),
        // 📂 本地目录模式
        pickLocalDir: () => ipcRenderer.invoke('heavycard:pickLocalDir'),
        setLocalRoot: (card, dir) => ipcRenderer.invoke('heavycard:setLocalRoot', { card, dir }),
        // 📂 导入本地卡：mode='dir' 选文件夹（需含 index.html）/ mode='file' 选单个 .html
        importLocalHtml: (opts) => ipcRenderer.invoke('heavycard:importLocalHtml', opts || {}),
        // 😴 闲置隐藏
        setIdle: (id, idle) => ipcRenderer.invoke('heavycard:setIdle', { id, idle }),
        // 被拦截请求实时通知
        onBlocked: (cb) => {
            ipcRenderer.removeAllListeners('heavycard:blocked');
            ipcRenderer.on('heavycard:blocked', (event, p) => cb(p));
        },
        // 加载状态（loading / ready / error / crashed），用 removeAllListeners 防重复绑定
        onStatus: (cb) => {
            ipcRenderer.removeAllListeners('heavycard:status');
            ipcRenderer.on('heavycard:status', (event, p) => cb(p));
        },
        // 🏷️ 页面真实标题（页面加载完成后回传，用于把 URL 猜的路径名换成可读名字）
        onTitle: (cb) => {
            ipcRenderer.removeAllListeners('heavycard:title');
            ipcRenderer.on('heavycard:title', (event, p) => cb(p));
        }
    },
    // 🗑️ 智能查重清洗：将冗余文件移动到 userData 下的全局回收站（绝不物理删除）
    trashFiles: (paths) => ipcRenderer.invoke('sys:trashFiles', paths),
    // ♻️ P5：撤销「移入回收站」（按原路径还原；目标已存在则加 _restored_<ts> 后缀）
    restoreFromTrash: (paths) => ipcRenderer.invoke('sys:restoreFromTrash', paths),
    // �️ 打开全局回收站（世界书删除/查重清洗的 userData/jsTavern_Trash）
    openGlobalTrash: () => ipcRenderer.invoke('sys:openGlobalTrash'),
    // �🕒 智能查重：批量获取文件物理状态（修改时间/创建时间/大小）
    getFileStats: (paths) => ipcRenderer.invoke('sys:getFileStats', paths),
    // 🖱️ 右键菜单：在系统资源管理器中打开并定位文件
    showItemInFolder: (filePath) => ipcRenderer.invoke('sys:showItemInFolder', filePath),
    // 🖱️ 右键菜单：物理复制文件（创建带时间戳的副本）
    duplicateFile: (filePath) => ipcRenderer.invoke('sys:duplicateFile', filePath),
    // 🚀 版本更新检测：用系统默认浏览器打开外部链接
    openExternal: (url) => ipcRenderer.invoke('sys:openExternal', url),
    // 🚀 OTA 自动更新：检查更新（触发后结果通过事件回调）
    checkUpdate: () => ipcRenderer.invoke('sys:checkUpdate'),
    // 🚀 OTA 自动更新：开始下载更新包
    downloadUpdate: () => ipcRenderer.invoke('sys:downloadUpdate'),
    // 🚀 OTA 自动更新：退出并安装更新
    installUpdate: () => ipcRenderer.invoke('sys:installUpdate'),
    // 🚀 OTA 自动更新：监听发现新版本
    onUpdateAvailable: (cb) => {
        ipcRenderer.removeAllListeners('update-available');
        ipcRenderer.on('update-available', (event, info) => cb(info));
    },
    // 🚀 OTA 自动更新：监听无新版本
    onUpdateNotAvailable: (cb) => {
        ipcRenderer.removeAllListeners('update-not-available');
        ipcRenderer.on('update-not-available', (event, info) => cb(info));
    },
    // 🚀 OTA 自动更新：监听下载进度
    onUpdateProgress: (cb) => {
        ipcRenderer.removeAllListeners('update-progress');
        ipcRenderer.on('update-progress', (event, progressObj) => cb(progressObj));
    },
    // 🚀 OTA 自动更新：监听下载完成
    onUpdateDownloaded: (cb) => {
        ipcRenderer.removeAllListeners('update-downloaded');
        ipcRenderer.on('update-downloaded', (event, info) => cb(info));
    },
    // 🚀 OTA 自动更新：监听更新错误
    onUpdateError: (cb) => {
        ipcRenderer.removeAllListeners('update-error');
        ipcRenderer.on('update-error', (event, err) => cb(err));
    },
    // 🧠 向量引擎（本地语义匹配，Worker 线程推理）
    vectorEngine: {
        init: (modelName) => ipcRenderer.invoke('vector:init', modelName),
        getStatus: () => ipcRenderer.invoke('vector:status'),
        deleteCache: () => ipcRenderer.invoke('vector:deleteCache'),
        batchMatch: (cards, labelPool, topK, threshold, modelName) =>
            ipcRenderer.invoke('vector:batchMatch', { cards, labelPool, topK, threshold, modelName }),
        // 监听模型下载进度（用 removeAllListeners 防重复绑定，与现有 onUpdate* 模式一致）
        onDownloadProgress: (cb) => {
            ipcRenderer.removeAllListeners('vector:downloadProgress');
            ipcRenderer.on('vector:downloadProgress', (event, p) => cb(p));
        },
        // 监听模型下载源切换（多下载源：官方 HF → 国内镜像）
        onDownloadSource: (cb) => {
            ipcRenderer.removeAllListeners('vector:downloadSource');
            ipcRenderer.on('vector:downloadSource', (event, p) => cb(p));
        },
        // 监听批量匹配进度
        onBatchProgress: (cb) => {
            ipcRenderer.removeAllListeners('vector:batchProgress');
            ipcRenderer.on('vector:batchProgress', (event, p) => cb(p));
        }
    }
});
