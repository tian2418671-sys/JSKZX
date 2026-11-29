/**
 * 🚀 下载源吞吐量决策层单测（2026-11-29）
 * 背景：实测「直连 2.84 MB/s vs 镜像 0.13 MB/s，但镜像 HEAD 延迟更低 ⇒ 旧逻辑选错源」
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
    MIN_ACCEPTABLE_BPS,
    rankByThroughput,
    shouldSwitchSource,
    pickNextCandidate,
    formatBps
} = require('../main/downloadSpeedPlan.js');

const s = (url, ok, ms, bps, priority = 0) => ({ url, ok, ms, bps, priority, key: url });

test('吞吐排序：2.8MB/s 直连必须排在 0.13MB/s 的「低延迟镜像」前面', () => {
    const direct = s('direct', true, 676, 2.84 * 1024 * 1024, 10);
    const mirror = s('mirror', true, 300, 0.13 * 1024 * 1024); // 延迟更低但吞吐极差
    const order = rankByThroughput([mirror, direct]);
    assert.deepEqual(order.map((x) => x.url), ['direct', 'mirror']);
});

test('吞吐排序：没测到吞吐的退化为延迟排序，且排在测过的后面', () => {
    const measured = s('measured', true, 2000, 500 * 1024);
    const fastNoBps = s('fastnobps', true, 300);
    const slowNoBps = s('slownobps', true, 3000);
    const order = rankByThroughput([fastNoBps, measured, slowNoBps]);
    assert.deepEqual(order.map((x) => x.url), ['measured', 'fastnobps', 'slownobps']);
});

test('吞吐排序：过滤不可用项、忽略空输入、同值时直连优先且结果确定', () => {
    assert.deepEqual(rankByThroughput(null), []);
    assert.deepEqual(rankByThroughput([]), []);
    const bad = s('bad', false, 100, 0);
    const a = s('a', true, 500, 0, 0);
    const direct = s('direct', true, 500, 0, 10);
    const order = rankByThroughput([bad, a, direct]);
    assert.deepEqual(order.map((x) => x.url), ['direct', 'a']);
    // 同 key 排序稳定（多次调用结果一致）
    assert.deepEqual(rankByThroughput([a, direct]).map((x) => x.url), rankByThroughput([direct, a]).map((x) => x.url));
});

test('途中换源：预热期内不换（防首块抖动误判）', () => {
    assert.equal(shouldSwitchSource({ windowBytes: 1000, windowMs: 3000, elapsedMs: 3000, hasNextSource: true }), false);
});

test('途中换源：窗口太短不判（数据不足时不折腾）', () => {
    assert.equal(shouldSwitchSource({ windowBytes: 10, windowMs: 500, elapsedMs: 20000, hasNextSource: true }), false);
});

test('途中换源：龟速窗口（低于绝对阈值一半）且还有别的源 ⇒ 换', () => {
    // 3 秒只下 60KB → 20 KB/s
    assert.equal(shouldSwitchSource({ windowBytes: 60 * 1024, windowMs: 3000, elapsedMs: 16000, hasNextSource: true }), true);
});

test('途中换源：已知另有一个 1.75MB/s 的源时，0.5MB/s 也该换（自适应阈值）', () => {
    const halfMb = 512 * 1024;
    // 3 秒 0.5MB/s = 1.5MB
    assert.equal(shouldSwitchSource({
        windowBytes: halfMb * 3, windowMs: 3000, elapsedMs: 20000,
        referenceBps: 1.75 * 1024 * 1024, hasNextSource: true,
    }), true);
    // 同样 0.5MB/s，但没有更快的参考源时不该换（0.5MB/s 不算「绝对龟速」）
    assert.equal(shouldSwitchSource({
        windowBytes: halfMb * 3, windowMs: 3000, elapsedMs: 20000, hasNextSource: true,
    }), false);
});

test('途中换源：速度正常 / 没别的源 / 剩余不多 ⇒ 都不换', () => {
    const bps = MIN_ACCEPTABLE_BPS * 2;
    assert.equal(shouldSwitchSource({ windowBytes: bps * 3, windowMs: 3000, elapsedMs: 30000, hasNextSource: true }), false);
    assert.equal(shouldSwitchSource({ windowBytes: 10 * 1024, windowMs: 3000, elapsedMs: 30000, hasNextSource: false }), false);
    assert.equal(shouldSwitchSource({ windowBytes: 10 * 1024, windowMs: 3000, elapsedMs: 30000, hasNextSource: true, remainingBytes: 1024 * 1024 }), false);
    // 彻底卡住（窗口 0 字节）
    assert.equal(shouldSwitchSource({ windowBytes: 0, windowMs: 3000, elapsedMs: 30000, hasNextSource: true }), true);
});

test('换源目标：跳过当前源与已试过的源', () => {
    const order = ['a', 'b', 'c'];
    assert.equal(pickNextCandidate(order, 'a', ['a']), 'b');
    assert.equal(pickNextCandidate(order, 'b', new Set(['a', 'b'])), 'c');
    assert.equal(pickNextCandidate(order, 'c', ['a', 'b', 'c']), null);
    assert.equal(pickNextCandidate([], 'a', []), null);
    // 不传 tried 时也要跳过当前源
    assert.equal(pickNextCandidate(order, 'a'), 'b');
});

test('速度格式化：MB/s 与 KB/s 两种口径', () => {
    assert.equal(formatBps(1.5 * 1024 * 1024), '1.50 MB/s');
    assert.equal(formatBps(820 * 1024), '820 KB/s');
    assert.equal(formatBps(0), '未知');
    assert.equal(formatBps(NaN), '未知');
});
