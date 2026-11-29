/**
 * 🚀 下载源「按吞吐量」决策层（纯函数，可单测）
 * ═══════════════════════════════════════════════════════════════
 * 背景（2026-11-29 实测，react 于用户「下载龟速」反馈）：
 *
 *   | 源                | HEAD 延迟 | 实际吞吐   |
 *   |------------------|----------|-----------|
 *   | GitHub 直连       | 676 ms   | **2.84 MB/s** |
 *   | gh-proxy.com      | **875 ms** | **0.13 MB/s** |
 *   | hk.gh-proxy.com   | 1917 ms  | 0.14 MB/s |
 *
 * ⇒ 旧逻辑 `pickDownloadOrder()` 只按 HEAD 延迟排序，**延迟低 ≠ 吞吐高**：
 *   会把 0.13 MB/s 的镜像排在 2.84 MB/s 的直连前面（延迟差 200ms，速度差 20 倍）。
 *
 * 本模块只做纯决策：
 *   1. `rankByThroughput()`：有实测吞吐的按吞吐降序，没测到的按延迟升序排在后面；
 *   2. `shouldSwitchSource()`：下载途中「明显龟速」时，是否该换下一个源（止损）；
 *   3. `pickNextCandidate()`：换源时的下一目标（跳过已试过的）。
 *
 * 联网测量在 stManager 的 `probeThroughput()`，本模块零 IO。
 */

/** 低于该吞吐视为「龟速」（200 KB/s：36MB 要 3 分钟） */
const MIN_ACCEPTABLE_BPS = 200 * 1024;

/** 下载途中才判断换源时的预热期：前 8 秒（TCP 慢启动 + 首块抖动）不计入 */
const DEFAULT_WARMUP_MS = 8000;

/** 滑动窗口判定：窗口至少这么长才做判断（防抖） */
const MIN_WINDOW_MS = 1500;

/** 窗口采样间隔（stManager 按此重置窗口） */
const SWITCH_WINDOW_MS = 3000;

/** 剩余不足该大小时不折腾换源（换源本身有成本） */
const MIN_REMAINING_BYTES = 3 * 1024 * 1024;

/** 采样探测的默认参数 */
const PROBE_BYTES_LIMIT = 1536 * 1024; // 每个源最多读 1.5MB
const PROBE_MAX_MS = 2500;             // 每个源最多测 2.5 秒
const PROBE_MAX_SOURCES = 4;           // 只测「延迟最好」的前 N 个，避免一次测一堆

/**
 * 按实测吞吐排序（吞吐未知的退化为延迟排序，仍保留在候选里）
 *
 * @param {Array<{url:string,ok:boolean,ms:number,bps?:number,priority?:number,key?:string}>} samples
 * @returns {Array} 新的有序数组（只含 ok 项）
 */
function rankByThroughput(samples) {
    const list = (Array.isArray(samples) ? samples : []).filter((s) => s && s.ok && s.url);
    return list.slice().sort((a, b) => {
        const ab = Number(a.bps) > 0 ? Number(a.bps) : 0;
        const bb = Number(b.bps) > 0 ? Number(b.bps) : 0;
        // ① 有吞吐的永远排在没吞吐的前面
        if ((ab > 0) !== (bb > 0)) return ab > 0 ? -1 : 1;
        // ② 都有吞吐：吞吐高者优先
        if (ab !== bb) return bb - ab;
        // ③ 都没吞吐（或吞吐相等）：延迟低者优先
        const am = Number.isFinite(a.ms) ? a.ms : Number.MAX_SAFE_INTEGER;
        const bm = Number.isFinite(b.ms) ? b.ms : Number.MAX_SAFE_INTEGER;
        if (am !== bm) return am - bm;
        // ④ 兜底：直连优先（priority 大者），再按 key 字典序保证确定性
        const ap = Number(a.priority) || 0;
        const bp = Number(b.priority) || 0;
        if (ap !== bp) return bp - ap;
        return String(a.key || a.url).localeCompare(String(b.key || b.url));
    });
}

/**
 * 途中是否该换源（滑动窗口版）
 *
 * 为什么用窗口而不是累计平均：实测慢镜像会「先快后塌」，累计平均被前面的突发拉高，
 * 直到很晚才判定龟速（第一次实测：拖了 61 秒才换源）。窗口只看最近 ~3 秒的真实速度。
 *
 * 阈值自适应：`max(minBps × 0.5, 最优点源实测速度 × 0.4)` ——
 * 已知另有一个 1.75 MB/s 的源时，0.5 MB/s 就该换了，不必等到 100 KB/s。
 *
 * @param {object} p
 * @param {number} p.windowBytes 最近一个窗口内收到的字节
 * @param {number} p.windowMs 该窗口时长
 * @param {number} p.elapsedMs 本段源已用时
 * @param {number} [p.warmupMs] 预热期（默认 8 秒）
 * @param {number} [p.minBps] 绝对下限（默认 200 KB/s）
 * @param {number} [p.referenceBps] 已知最优源的实测速度（可 0 = 未知）
 * @param {number} [p.remainingBytes] 剩余待下（0 = 未知/足够多）
 * @param {boolean} [p.hasNextSource] 还有别的源可换
 * @returns {boolean}
 */
function shouldSwitchSource(p) {
    const o = p || {};
    if (!o.hasNextSource) return false;
    const elapsed = Number(o.elapsedMs) || 0;
    const warmup = Number.isFinite(o.warmupMs) ? Number(o.warmupMs) : DEFAULT_WARMUP_MS;
    if (elapsed < warmup) return false;
    const windowMs = Number(o.windowMs) || 0;
    if (windowMs < MIN_WINDOW_MS) return false; // 窗口太短不判（防抖）
    const remaining = Number(o.remainingBytes) || 0;
    if (remaining > 0 && remaining < MIN_REMAINING_BYTES) return false;
    const minBps = Number.isFinite(o.minBps) ? Number(o.minBps) : MIN_ACCEPTABLE_BPS;
    const reference = Number(o.referenceBps) > 0 ? Number(o.referenceBps) : 0;
    const threshold = Math.max(minBps * 0.5, reference * 0.4);
    const bps = (Number(o.windowBytes) || 0) / (windowMs / 1000);
    return bps < threshold;
}

/**
 * 换源时的下一目标：跳过已试过的与当前源
 * @param {string[]} order 有序候选
 * @param {string} currentUrl 当前源
 * @param {Set<string>|string[]} [tried] 已试过的源
 * @returns {string|null}
 */
function pickNextCandidate(order, currentUrl, tried) {
    const triedSet = tried instanceof Set ? tried : new Set(Array.isArray(tried) ? tried : []);
    if (currentUrl) triedSet.add(currentUrl);
    for (const url of (Array.isArray(order) ? order : [])) {
        if (!url || triedSet.has(url)) continue;
        return url;
    }
    return null;
}

/** 人读速度（1.46 MB/s / 820 KB/s）——日志与 UI 共用口径 */
function formatBps(bps) {
    const n = Number(bps);
    if (!Number.isFinite(n) || n <= 0) return '未知';
    if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB/s`;
    return `${Math.round(n / 1024)} KB/s`;
}

module.exports = {
    MIN_ACCEPTABLE_BPS,
    DEFAULT_WARMUP_MS,
    MIN_WINDOW_MS,
    SWITCH_WINDOW_MS,
    MIN_REMAINING_BYTES,
    PROBE_BYTES_LIMIT,
    PROBE_MAX_MS,
    PROBE_MAX_SOURCES,
    rankByThroughput,
    shouldSwitchSource,
    pickNextCandidate,
    formatBps
};
