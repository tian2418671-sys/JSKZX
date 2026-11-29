/**
 * 🧹 配置维护（F1 / F2，2026-11-29）
 * ═══════════════════════════════════════════════════════════════
 * 两件事，都是「配置/缓存只增不减」的止血：
 *
 *   1. **原子写 tmp 清扫（F1）**：`atomicWriteJson` 每次写盘会先写 `<文件>.<pid>.<seq>.tmp` 再 rename；
 *      进程被强杀 / 关窗竞争时 rename 来不及执行 ⇒ 遗留孤儿 tmp。
 *      历史清扫正则只覆盖 app_config / snapshot_config / tavern_manager_config，
 *      **漏了 chat_store / memory_store**（实测 userData 积 28 个 / 21.83 MB，全部是 chat_store）。
 *
 *   2. **失效路径键检测（F2）**：`cardImportTimes` / `cardOverlays` 以**绝对路径**为键、只增不减；
 *      卡被删除 / 改名 / 测试库整体删除后，键会永久留在配置里
 *      （实测 27,881 条 / 3.42 MB，其中「万卡测试」1 万条对应文件 100% 已不存在）。
 *
 * 纯 Node（只用 fs/path），不依赖 Electron → 可用临时目录直接单测。
 */

const path = require('path');
const fs = require('fs');

/** 本应用会走 atomicWriteJson 的配置文件（新增一个就要在这里登记，否则又漏清扫） */
const CONFIG_TMP_RE =
    /^(app_config|snapshot_config|tavern_manager_config|chat_store|memory_store)\.json\.\d+\.\d+\.tmp$/;

/** 以卡片绝对路径为键的配置表（配置瘦身对象） */
const CARD_KEY_MAP_NAMES = ['cardImportTimes', 'cardOverlays'];

const DEFAULT_MIN_AGE_MS = 60 * 60 * 1000; // 只清 1 小时前的残留，避开「另一个实例正在写」
const DEFAULT_STAT_CONCURRENCY = 32;
const DEFAULT_MAX_CHECKS = 200000;

/** 是否为「本应用配置的原子写 tmp」 */
function isConfigTmpName(name) {
    return CONFIG_TMP_RE.test(String(name || ''));
}

/**
 * 判定某个 tmp 是否该删
 * @param {string} name 文件名
 * @param {number} mtimeMs 修改时间
 * @param {object} [opts]
 * @param {number} [opts.now] 当前时间（测试注入）
 * @param {number} [opts.minAgeMs] 最小年龄
 */
function isStaleConfigTmp(name, mtimeMs, opts = {}) {
    if (!isConfigTmpName(name)) return false;
    const now = Number.isFinite(opts.now) ? opts.now : Date.now();
    const minAgeMs = Number.isFinite(opts.minAgeMs) ? opts.minAgeMs : DEFAULT_MIN_AGE_MS;
    const mtime = Number(mtimeMs);
    if (!Number.isFinite(mtime)) return false; // stat 失败时保守不删
    return now - mtime >= minAgeMs;
}

/**
 * 清扫配置原子写的历史 tmp 残留
 * @param {string} dir userData 目录
 * @param {object} [opts]
 * @returns {Promise<{removed:string[], kept:string[], failed:string[]}>}
 */
async function removeStaleConfigTmp(dir, opts = {}) {
    const out = { removed: [], kept: [], failed: [] };
    const fsImpl = opts.fsImpl || fs;
    let names = [];
    try {
        names = fsImpl.readdirSync(dir);
    } catch (e) {
        return out;
    }
    for (const name of names) {
        if (!isConfigTmpName(name)) continue;
        const full = path.join(dir, name);
        let mtimeMs = NaN;
        try {
            mtimeMs = fsImpl.statSync(full).mtimeMs;
        } catch (e) {
            out.failed.push(name);
            continue;
        }
        if (!isStaleConfigTmp(name, mtimeMs, opts)) {
            out.kept.push(name);
            continue;
        }
        try {
            fsImpl.unlinkSync(full);
            out.removed.push(name);
        } catch (e) {
            // 被占用（第二个实例正在写）→ 下次启动再清
            out.failed.push(name);
        }
    }
    return out;
}

/**
 * 收集配置里所有「卡片绝对路径」键（去重）
 * @param {object} config app_config.json 内容
 * @returns {string[]}
 */
function collectCardPathKeys(config) {
    const seen = new Set();
    if (!config || typeof config !== 'object') return [];
    for (const name of CARD_KEY_MAP_NAMES) {
        const map = config[name];
        if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
        for (const key of Object.keys(map)) {
            if (typeof key === 'string' && key) seen.add(key);
        }
    }
    return Array.from(seen);
}

/**
 * 批量检查路径是否已不存在
 *
 * 只有 ENOENT / ENOTDIR 判为「不存在」；EACCES / EBUSY / EPERM 等一律**保守保留**
 * （宁可多留一条键，也不能把用户「暂时读不到」的卡的导入时间/覆盖层删掉）。
 *
 * @param {string[]} paths
 * @param {object} [opts]
 * @param {number} [opts.concurrency]
 * @param {number} [opts.maxChecks]
 * @param {Function} [opts.statFn] 注入统计函数（测试用），签名 (p) => Promise<Stats>
 * @returns {Promise<{missing:string[], checked:number, truncated:boolean}>}
 */
async function findMissingPaths(paths, opts = {}) {
    const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p) : [];
    const concurrency = Math.max(1, Math.min(256, Number(opts.concurrency) || DEFAULT_STAT_CONCURRENCY));
    const maxChecks = Math.max(1, Number(opts.maxChecks) || DEFAULT_MAX_CHECKS);
    const statFn = typeof opts.statFn === 'function' ? opts.statFn : (p) => fs.promises.stat(p);

    const target = list.slice(0, maxChecks);
    const truncated = list.length > target.length;
    const missing = [];

    for (let i = 0; i < target.length; i += concurrency) {
        const slice = target.slice(i, i + concurrency);
        const results = await Promise.all(
            slice.map((p) =>
                Promise.resolve()
                    .then(() => statFn(p))
                    .then(() => false)
                    .catch((err) => err && (err.code === 'ENOENT' || err.code === 'ENOTDIR'))
            )
        );
        for (let j = 0; j < results.length; j++) {
            if (results[j]) missing.push(slice[j]);
        }
    }
    return { missing, checked: target.length, truncated };
}

module.exports = {
    CONFIG_TMP_RE,
    CARD_KEY_MAP_NAMES,
    DEFAULT_MIN_AGE_MS,
    isConfigTmpName,
    isStaleConfigTmp,
    removeStaleConfigTmp,
    collectCardPathKeys,
    findMissingPaths
};
