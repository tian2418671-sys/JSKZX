/**
 * 🧹 配置维护单测（F1 tmp 清扫 + F2 失效路径检测）
 * 规格：docs/规格与计划/计划与记录/体检与更新计划-20261129.md §2.3（F1 / F2）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
    isConfigTmpName,
    isStaleConfigTmp,
    removeStaleConfigTmp,
    collectCardPathKeys,
    findMissingPaths
} = require('../main/configMaintenance.js');

test('F1 · 只认本应用配置的原子写 tmp（含 chat_store / memory_store）', () => {
    // 正例：五类配置都要命中（旧版漏了后两个 → 实测泄漏 28 个 / 21.83 MB）
    for (const name of [
        'app_config.json.24108.11.tmp',
        'snapshot_config.json.1.2.tmp',
        'tavern_manager_config.json.99.7.tmp',
        'chat_store.json.24108.11.tmp',
        'memory_store.json.42.3.tmp'
    ]) {
        assert.equal(isConfigTmpName(name), true, `${name} 应命中`);
    }
    // 反例：别的 tmp / 缺序号 / 非 tmp 一律不动
    for (const name of [
        'other.json.1.1.tmp',
        'chat_store.json.tmp',
        'app_config.json.1.tmp',
        'chat_store.json.1.1.tmp.bak',
        'app_config.json',
        '_probe.tmp',
        ''
    ]) {
        assert.equal(isConfigTmpName(name), false, `${name} 不应命中`);
    }
});

test('F1 · 年龄守卫：太新的不删（防误删另一个实例正在写的 tmp）', () => {
    const now = 1_700_000_000_000;
    const hour = 3600 * 1000;
    assert.equal(isStaleConfigTmp('chat_store.json.1.1.tmp', now - 1000, { now }), false);
    assert.equal(isStaleConfigTmp('chat_store.json.1.1.tmp', now - 2 * hour, { now }), true);
    assert.equal(isStaleConfigTmp('chat_store.json.1.1.tmp', NaN, { now }), false);
    assert.equal(isStaleConfigTmp('other.json.1.1.tmp', now - 2 * hour, { now }), false);
    // 自定义阈值
    assert.equal(isStaleConfigTmp('chat_store.json.1.1.tmp', now - 10_000, { now, minAgeMs: 5_000 }), true);
});

test('F1 · removeStaleConfigTmp：只清「白名单 + 够老」的 tmp', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsk-tmp-clean-'));
    const old = Date.now() - 3 * 3600 * 1000;
    const write = (name, mtime) => {
        const p = path.join(dir, name);
        fs.writeFileSync(p, 'x');
        if (mtime) fs.utimesSync(p, new Date(mtime), new Date(mtime));
    };
    write('chat_store.json.111.1.tmp', old);          // 应删（F1 漏项）
    write('memory_store.json.222.2.tmp', old);        // 应删（F1 漏项）
    write('app_config.json.333.3.tmp', old);          // 应删（旧版已覆盖，回归防回退）
    write('chat_store.json.444.4.tmp', Date.now());   // 太新 → 保留
    write('other.json.555.5.tmp', old);               // 非本应用 → 保留
    write('app_config.json', old);                    // 正常文件 → 保留
    write('chat_store.json', old);                    // 正常文件 → 保留

    const r = await removeStaleConfigTmp(dir);
    assert.deepEqual(r.removed.sort(), [
        'app_config.json.333.3.tmp',
        'chat_store.json.111.1.tmp',
        'memory_store.json.222.2.tmp'
    ]);
    assert.deepEqual(r.kept.sort(), [
        'chat_store.json.444.4.tmp' // 命中白名单但太新 → 保留（另一个实例可能正在写）
    ]);
    assert.equal(r.failed.length, 0);

    const left = fs.readdirSync(dir).sort();
    assert.deepEqual(left, [
        'app_config.json',
        'chat_store.json',
        'chat_store.json.444.4.tmp',
        'other.json.555.5.tmp'
    ]);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('F1 · removeStaleConfigTmp：目录不存在时不抛错', async () => {
    const r = await removeStaleConfigTmp(path.join(os.tmpdir(), 'jsk-not-exist-' + Date.now()));
    assert.deepEqual(r, { removed: [], kept: [], failed: [] });
});

test('F2 · collectCardPathKeys：两表合并去重，忽略脏值', () => {
    const keys = collectCardPathKeys({
        cardImportTimes: { 'D:\\a.png': 1, 'D:\\b.png': 2, '': 3 },
        cardOverlays: { 'D:\\b.png': {}, 'D:\\c.png': {} },
        ui: { x: 1 }
    });
    assert.deepEqual(keys.sort(), ['D:\\a.png', 'D:\\b.png', 'D:\\c.png']);
    assert.deepEqual(collectCardPathKeys(null), []);
    assert.deepEqual(collectCardPathKeys({ cardImportTimes: [] }), []);
});

test('F2 · findMissingPaths：只有 ENOENT/ENOTDIR 判缺失，权限类错误保守保留', async () => {
    const err = (code) => Object.assign(new Error(code), { code });
    const statFn = async (p) => {
        if (p === 'exists') return { size: 1 };
        if (p === 'gone') throw err('ENOENT');
        if (p === 'notdir') throw err('ENOTDIR');
        if (p === 'locked') throw err('EBUSY');
        if (p === 'denied') throw err('EACCES');
        throw err('ENOENT');
    };
    const r = await findMissingPaths(['exists', 'gone', 'notdir', 'locked', 'denied'], { statFn, concurrency: 2 });
    assert.deepEqual(r.missing.sort(), ['gone', 'notdir']);
    assert.equal(r.checked, 5);
    assert.equal(r.truncated, false);
});

test('F2 · findMissingPaths：非数组输入与超上限截断', async () => {
    assert.deepEqual(await findMissingPaths(null, { statFn: async () => ({}) }), { missing: [], checked: 0, truncated: false });
    const many = Array.from({ length: 10 }, (_, i) => `p${i}`);
    const r = await findMissingPaths(many, { statFn: async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); }, maxChecks: 4, concurrency: 3 });
    assert.equal(r.checked, 4);
    assert.equal(r.truncated, true);
    assert.equal(r.missing.length, 4);
});
