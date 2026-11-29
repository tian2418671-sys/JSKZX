/**
 * 🧹 配置瘦身纯函数（F2，2026-11-29）
 * ═══════════════════════════════════════════════════════════════
 * `cardImportTimes` / `cardOverlays` 以**卡片绝对路径**为键、只增不减：
 * 卡被删除 / 改名 / 整个测试库被删掉后，键会永久留在 app_config.json 里
 * （实测 27,881 条 / 3.42 MB，其中 10,041 条对应文件已 100% 不存在）。
 *
 * 本模块只做「按给定清单剔除键」这一件事，**不做任何 IO**：
 *   - 谁是真的不存在，由主进程 `sys:findMissingCardKeys` 判定（EACCES/EBUSY 保守保留）；
 *   - 删除只改内存中的响应式对象，落盘仍走 useConfigPersistence 的统一中枢（不在两处写盘）。
 */

/** 允许瘦身的配置表（与 main/configMaintenance.js 的 CARD_KEY_MAP_NAMES 保持一致） */
export const CARD_KEY_MAP_NAMES = ['cardImportTimes', 'cardOverlays'];

function toKeySet(missing) {
    if (missing instanceof Set) return missing;
    if (Array.isArray(missing)) return new Set(missing.filter((k) => typeof k === 'string' && k));
    return new Set();
}

/**
 * 从两张路径键表里剔除「文件已不存在」的键
 *
 * @param {{cardImportTimes?:object, cardOverlays?:object}} maps 直接传响应式对象（原地修改）
 * @param {string[]|Set<string>} missing 失效路径清单
 * @returns {{removedImport:number, removedOverlay:number, total:number}}
 */
export function dropMissingPaths(maps, missing) {
    const result = { removedImport: 0, removedOverlay: 0, total: 0 };
    const keys = toKeySet(missing);
    if (!keys.size || !maps) return result;
    for (const name of CARD_KEY_MAP_NAMES) {
        const map = maps[name];
        if (!map || typeof map !== 'object') continue;
        let removed = 0;
        for (const key of keys) {
            if (Object.prototype.hasOwnProperty.call(map, key)) {
                delete map[key];
                removed++;
            }
        }
        if (name === 'cardImportTimes') result.removedImport = removed;
        else result.removedOverlay = removed;
    }
    result.total = result.removedImport + result.removedOverlay;
    return result;
}

/**
 * 统计两张表当前的键总数（去重前的「条目数」，用于日志与阈值判断）
 * @param {{cardImportTimes?:object, cardOverlays?:object}} maps
 */
export function countCardPathKeys(maps) {
    const out = { cardImportTimes: 0, cardOverlays: 0, total: 0 };
    if (!maps) return out;
    for (const name of CARD_KEY_MAP_NAMES) {
        const map = maps[name];
        const n = (map && typeof map === 'object') ? Object.keys(map).length : 0;
        out[name] = n;
        out.total += n;
    }
    return out;
}
