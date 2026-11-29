/**
 * 统一配置持久化中枢（Composable）
 * 从 App.vue 拆分而来，收敛：app_config.json（最高权威）的收集 → API Key 加密 → 原子落盘、
 * 落盘防抖（500ms 合并写放大）、启动恢复期禁写保护（isRestoringConfig）、窗口关闭前冲刷。
 * appConfig（唯一权威源 ref 本体）与全部被收集的业务 ref 保留在 App.vue 顶层并注入。
 *
 * ⚠️ 调用时序约束（TDZ）：
 *   - 必须晚于全部被收集 ref 的定义（最晚者为 wbCategoryMap）；
 *   - 必须早于 useCardCrud / useChat / useTags / useCardGroups 等注入 syncConfigToDisk 的消费方；
 *   - App.vue 内各 watch（removedDefaultKeys/customCategories/localCategoryMap/apiXxx/systemCommonTags/tagLangMode 等）
 *     回调引用本组合式函数返回的 const —— 回调均为运行时执行（无 immediate 注册），闭包安全。
 *     onMounted 恢复期赋值 isRestoringConfig 须用 .value（ref 化）。
 */
import { ref } from 'vue';
import { normalizeTagFunnel, normalizeDisabledRules } from '../utils/tagFunnel.js'; // 🏷️ P1：三层开关 / 关闭清单归一化（落盘前收敛脏值）
import { normalizeGroupProfiles, normalizeAutoGroupLastRun } from '../utils/autoGroup.js'; // 🗂️ 自动分组：分组档案 / 移动日志归一化（落盘前收敛脏值）
import { normalizeWbGroupProfiles, normalizeAutoGroupLastRun as normalizeWbAutoGroupLastRun } from '../utils/wbAutoGroup.js'; // 🗂️ S4：世界书自动分组归一化
import { dropMissingPaths, countCardPathKeys } from '../utils/configPrune.js'; // 🧹 F2：配置瘦身（剔除文件已不存在的卡片路径键）

export function useConfigPersistence({
    // —— 唯一权威源（App.vue 顶层持有） ——
    appConfig,
    // —— 收集源：全局状态 ——
    tagLangMode, customCategories, removedDefaultKeys, systemCommonTags,
    customTagCategories, customTagAssignments,
    builtinCatRenames, builtinCatHidden,
    // —— 收集源：自动打标规则表（可配置，v2.1）+ 三层开关 / 关闭清单（P1） ——
    autoTagRules, customKeywords, autoTagDisabledRules, tagFunnel,
    // —— 收集源：自动分组（分组档案 + 最近一次移动日志；S1~S4） ——
    autoGroupProfiles, autoGroupLastRun,
    // —— 收集源：世界书自动分组（S4；同口径） ——
    wbAutoGroupProfiles, wbAutoGroupLastRun,
    // —— 收集源：API 配置 ——
    apiEndpoint, apiKey, apiModel, apiType,
    // —— 收集源：UI 状态 ——
    theme, appSettings, sanitizeImportedTags, autoTagOnImport, snapshotConfig, localCategoryMap,
    // 📦 v2.3.6：整库冷备设置（目录 + 保留份数）
    // ⚠️ 参数名必须与 App.vue 传入的一致（`fullBackupDir` / `fullBackupKeep`）——
    //    曾误写成 `fullBackup`（App 没这个 ref）⇒ 落盘恒为 `{}`（功能正常但设置不持久化）。
    fullBackupDir, fullBackupKeep,
    // 🚀 v2.3.6：启动自动任务配置（总开关 + 三任务 + 延迟）
    startupTasks,
    // 🧩 2026-10-03：预填充兼容（模式 + 按 API 的记忆表）
    prefillCompatMode, prefillCompatTable,
    // 🎬 重型卡（独立前端角色卡）：卡清单收集 / 恢复（含预置「云端人生」）
    collectHeavyCardsForConfig, loadHeavyCardsFromConfig,
    sidebarWidth, viewMode, isCompactMode, sortBy,
    llmRolePrompts, tagCustomSegments, tagPromptMode, tagMaterialOverrides, tagPackSize, tagSkipTagged, tagResume, lastWorldbookDirPath, lastPresetDirPath, wbCategoryMap, wbTagMap,
    // 🏷️ S2（2026-09-25）：候选池开关 / 自由提取 / 候选池本体（随 ui 段落盘；恢复在 App.vue loadAppConfig）
    useCandidatePool, enableAIExtraction, aiCandidateTags,
    // —— 收集源：导入时间映射（卡片首次入库时刻持久化） ——
    cardImportTimes,
    // —— 收集源：预设缝合中心「常用条目库」（🧵 自定义条目复用） ——
    presetStitchSnippets
}) {
    // 🛡️ 启动配置恢复保护：loadAppConfig 恢复字段时置 true，防止各 watch 触发写盘把「恢复值/旧残留」回写 app_config.json
    //    （否则旧文件 / localStorage 残留会在加载竞态中被写回权威文件，导致「删除/清空后重启复活」）
    const isRestoringConfig = ref(false);

    // 统一写入磁盘：从各响应式源收集完整配置 → JSON 剥离 Vue 响应式 Proxy → 原子落盘
    // ⚠️ 关键：ref 的 value 若为对象/数组会被 reactive 包装成 Proxy，直接传 IPC 会报
    //    "An object could not be cloned"（structured clone 失败）→ 必须统一 JSON 序列化剥离。
    const syncConfigToDisk = async () => {
        if (isRestoringConfig.value) return; // 启动恢复期间不落盘，避免把恢复值/旧值写回造成复活
        if (!window.electronAPI || typeof window.electronAPI.saveAppConfig !== 'function') return;
        // 🔐 加密 API Key 后落盘（代码审查修复 2）：密文写入 app_config.json，明文只存内存
        const rawKey = apiKey ? apiKey.value : (appConfig.value.api && appConfig.value.api.key) || '';
        let encKey = rawKey || '';
        if (rawKey && typeof window.electronAPI.encryptSecret === 'function') {
            try {
                const enc = await window.electronAPI.encryptSecret(rawKey);
                if (enc && enc.success && enc.value) encKey = enc.value;
            } catch (e) { /* 加密失败回退明文 */ }
        }
        const payload = {
            language: 'zh-CN',
            tagLangMode: tagLangMode.value,
            customCategories: JSON.parse(JSON.stringify(Array.isArray(customCategories.value) ? customCategories.value : [])),
            removedDefaultKeys: JSON.parse(JSON.stringify(Array.isArray(removedDefaultKeys.value) ? removedDefaultKeys.value : [])),
            globalTags: JSON.parse(JSON.stringify(Array.isArray(systemCommonTags.value) ? systemCommonTags.value : [])),
            // 🏷️ 自动打标规则表（可配置：[{name, regex}]，v2.1 新增）——空数组 = 用默认规则
            autoTagRules: JSON.parse(JSON.stringify(Array.isArray(autoTagRules.value) ? autoTagRules.value : [])),
            // ✏️ 自定义关键词库（候选词池，v2.1）
            customKeywords: JSON.parse(JSON.stringify(Array.isArray(customKeywords.value) ? customKeywords.value : [])),
            // 🏷️ P1：内置规则关闭清单（默认空 = 全开；新内置规则自动默认开启 → 与 removedDefaultKeys 同构）
            autoTagDisabledRules: JSON.parse(JSON.stringify(normalizeDisabledRules(autoTagDisabledRules && autoTagDisabledRules.value))),
            // 🏷️ P1：打标三层漏斗开关（规则 / 向量 / LLM）—— 唯一真相源
            tagFunnel: JSON.parse(JSON.stringify(normalizeTagFunnel(tagFunnel && tagFunnel.value))),
            // 🗂️ 自动分组：分组档案（声明式收纳条件）+ 最近一次移动日志（回滚依据；按卡名+分组记，不记绝对路径）
            autoGroupProfiles: JSON.parse(JSON.stringify(normalizeGroupProfiles(autoGroupProfiles && autoGroupProfiles.value))),
            autoGroupLastRun: JSON.parse(JSON.stringify(normalizeAutoGroupLastRun(autoGroupLastRun && autoGroupLastRun.value))),
            cardOverlays: JSON.parse(JSON.stringify(appConfig.value.cardOverlays || {})),
            api: {
                endpoint: apiEndpoint ? apiEndpoint.value : (appConfig.value.api && appConfig.value.api.endpoint) || '',
                key: encKey,
                model: apiModel ? apiModel.value : (appConfig.value.api && appConfig.value.api.model) || '',
                type: apiType ? apiType.value : (appConfig.value.api && appConfig.value.api.type) || 'openai'
            },
            // 🧩 UI 状态统一收口：生产 app:// 下 localStorage 不持久，改存 app_config.json
            ui: {
                theme: theme.value,
                appSettings: JSON.parse(JSON.stringify(appSettings.value || {})),
                sanitizeImportedTags: sanitizeImportedTags.value,
                autoTagOnImport: autoTagOnImport.value,
                snapshotConfig: JSON.parse(JSON.stringify(snapshotConfig.value || {})),
                // 📦 v2.3.6：整库冷备设置（目录 / 保留份数）—— 用**实际传入的两个 ref** 组装
                fullBackup: {
                    dir: String((fullBackupDir && fullBackupDir.value) || ''),
                    keep: Math.min(10, Math.max(1, Math.round(Number(fullBackupKeep && fullBackupKeep.value) || 3)))
                },
                // 🚀 v2.3.6：启动自动任务（字段清洗在 App 侧 loadAppConfig 用 normalizeStartupTasks 完成）
                startupTasks: JSON.parse(JSON.stringify((typeof startupTasks !== 'undefined' && startupTasks && startupTasks.value) || {})),
                // 🧩 2026-10-03：预填充兼容（模式 + 记忆表）
                prefillCompat: {
                    mode: String((prefillCompatMode && prefillCompatMode.value) || 'auto'),
                    table: JSON.parse(JSON.stringify((prefillCompatTable && prefillCompatTable.value) || {}))
                },
                // 🎬 重型卡清单：**只存元数据**（id/名称/URL/世代号/设置），
                //    存档本体在各自的 partition 目录里，绝不进配置文件。
                heavyCards: (typeof collectHeavyCardsForConfig === 'function')
                    ? JSON.parse(JSON.stringify(collectHeavyCardsForConfig() || []))
                    : [],
                localCategoryMap: JSON.parse(JSON.stringify(localCategoryMap.value || {})),
                sidebarWidth: Number(sidebarWidth.value) || 0,
                viewMode: viewMode.value,
                isCompactMode: isCompactMode.value,
                sortBy: sortBy.value,
                // 🧠 第二批改造：单套提示词链路（system / user / prefill）+ 每请求打包卡数
                llmRolePrompts: JSON.parse(JSON.stringify((llmRolePrompts && llmRolePrompts.value) || { system: '', user: '', prefill: '' })),
                // ✨ 自定义模式（2026-10-03）：多段提示词列表（[{id, role, content}]）
                tagCustomSegments: JSON.parse(JSON.stringify(Array.isArray(tagCustomSegments && tagCustomSegments.value) ? tagCustomSegments.value : [])),
                // 🔘 提示词路径单选（2026-10-03）：'system' | 'custom'（打标二选一）
                tagPromptMode: (tagPromptMode && tagPromptMode.value === 'custom') ? 'custom' : 'system',
                // 📨 2026-10-03「全量可编辑」：程序自动材料的用户覆盖（{ scope: { key: 文本 } }；发送与预览同源应用）
                tagMaterialOverrides: JSON.parse(JSON.stringify((tagMaterialOverrides && typeof tagMaterialOverrides.value === 'object' && tagMaterialOverrides.value) ? tagMaterialOverrides.value : {})),
                tagPackSize: Math.min(10, Math.max(1, Number((tagPackSize && tagPackSize.value) || 1) || 1)),
                // 📌 断点续跑账本（null = 无未完成任务）
                tagResume: (tagResume && tagResume.value) ? JSON.parse(JSON.stringify(tagResume.value)) : null,
                // ⏭️ 增量模式：跳过已打标卡（Q7）
                tagSkipTagged: !!(tagSkipTagged && tagSkipTagged.value),
                // 🏷️ S2（2026-09-25）：候选池三状态 —— 池本体持久化以支撑「产出回池」跨重启保留
                candidatePoolEnabled: (useCandidatePool && typeof useCandidatePool.value === 'boolean') ? useCandidatePool.value : true,
                enableAIExtraction: (enableAIExtraction && typeof enableAIExtraction.value === 'boolean') ? enableAIExtraction.value : true,
                aiCandidateTags: JSON.parse(JSON.stringify((aiCandidateTags && Array.isArray(aiCandidateTags.value)) ? aiCandidateTags.value : [])),
                // 📦 旧「预设库」数据：只保留回滚用（界面已不再读写；新数据进 llmRolePrompts）
                systemPromptPresets: JSON.parse(JSON.stringify((appConfig.value.ui && Array.isArray(appConfig.value.ui.systemPromptPresets)) ? appConfig.value.ui.systemPromptPresets : [])),
                lastWorldbookDirPath: lastWorldbookDirPath.value || '',
                lastPresetDirPath: lastPresetDirPath.value || '',
                wbCategoryMap: JSON.parse(JSON.stringify(wbCategoryMap.value || {})),
                // 🏷️ A2：世界书**标签**映射（与分组同源；独立世界书标签留在配置层）
                wbTagMap: JSON.parse(JSON.stringify((wbTagMap && wbTagMap.value) || {})),
                customTagCategories: JSON.parse(JSON.stringify(Array.isArray(customTagCategories.value) ? customTagCategories.value : [])),
                customTagAssignments: JSON.parse(JSON.stringify(customTagAssignments.value || {})),
                builtinCatHidden: JSON.parse(JSON.stringify(builtinCatHidden.value || {})),
                builtinCatRenames: JSON.parse(JSON.stringify(builtinCatRenames.value || {})),
                // 🧵 预设缝合中心：常用条目库（自定义条目跨重启复用）
                presetStitchSnippets: JSON.parse(JSON.stringify(Array.isArray(presetStitchSnippets && presetStitchSnippets.value) ? presetStitchSnippets.value : []))
            },
            // 📥 卡片导入时间映射 { [path]: timestampMs }（「导入时间」排序持久化）
            cardImportTimes: JSON.parse(JSON.stringify(cardImportTimes.value || {}))
        };
        window.electronAPI.saveAppConfig(payload).catch(() => { });
    };

    // 🔧 落盘防抖：批量操作（清空标签/批量删除/批量加标签等）会对每张卡
    // 调 persistCardUpdate → syncConfigToDisk（全量序列化 + 加密 IPC + 写盘），
    // 几千张卡 = 几千次写放大。500ms 内的变更合并为一次落盘。
    let syncTimer = null;
    const syncConfigToDiskDebounced = () => {
        if (isRestoringConfig.value) return;
        if (syncTimer) clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
            syncTimer = null;
            syncConfigToDisk();
        }, 500);
    };
    // 窗口关闭前冲刷最后一次挂起的落盘（尽力而为：IPC 为异步，极端情况可能来不及）
    window.addEventListener('beforeunload', () => {
        if (syncTimer) {
            clearTimeout(syncTimer);
            syncTimer = null;
            syncConfigToDisk();
        }
    });

    // 【兼容保留】统一将关键 UI 状态（分组/语言/卡片分类等）持久化到主进程配置文件。
    // 现在内部直接走统一中枢 syncConfigToDisk（app_config.json 唯一权威），旧文件双写已移除（避免双权威竞态）。
    const saveUiSettingsToDisk = () => {
        if (!window.electronAPI) return;
        if (isRestoringConfig.value) return; // 启动恢复期间不落盘
        // 统一写入 app_config.json（唯一权威）；旧文件 uiSettings 双写已移除
        syncConfigToDisk();
    };

    // 🧹 F2（2026-11-29）：一次性配置瘦身 —— 剔除「文件已不存在」的卡片路径键。
    //    · 失效判定在主进程（sys:findMissingCardKeys：只读本机配置、不改写、EACCES/EBUSY 保守保留）；
    //    · 这里只改内存中的响应式对象，落盘仍走唯一中枢（防两处写盘互相覆盖）；
    //    · 调用方：App.vue 首屏加载完成后闲时触发一次，失败静默（不影响启动）。
    const pruneMissingCardKeys = async () => {
        if (!window.electronAPI || typeof window.electronAPI.findMissingCardKeys !== 'function') return null;
        let res = null;
        try {
            res = await window.electronAPI.findMissingCardKeys();
        } catch (e) {
            return { success: false, error: e && e.message };
        }
        if (!res || !res.success) return res || { success: false };
        const missing = Array.isArray(res.missing) ? res.missing : [];
        const before = countCardPathKeys({ cardImportTimes: cardImportTimes.value, cardOverlays: appConfig.value.cardOverlays });
        const removed = dropMissingPaths(
            { cardImportTimes: cardImportTimes.value, cardOverlays: appConfig.value.cardOverlays },
            missing
        );
        if (removed.total > 0) {
            console.log(`[配置瘦身] 剔除失效路径键 ${removed.total} 条（导入时间 ${removed.removedImport} / 覆盖层 ${removed.removedOverlay}），条目 ${before.total} → ${before.total - removed.total}`);
            syncConfigToDiskDebounced();
        }
        return { success: true, checked: res.checked, truncated: !!res.truncated, before, removed };
    };

    return {
        isRestoringConfig,
        syncConfigToDisk,
        syncConfigToDiskDebounced,
        saveUiSettingsToDisk,
        pruneMissingCardKeys
    };
}
