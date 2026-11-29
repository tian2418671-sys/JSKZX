/**
 * 🧹 配置瘦身纯函数单测（F2）
 * 规格：docs/规格与计划/计划与记录/体检与更新计划-20261129.md §2.3（F2）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dropMissingPaths, countCardPathKeys, CARD_KEY_MAP_NAMES } from '../js/utils/configPrune.js';

const require = createRequire(import.meta.url);
const mainKeys = require('../main/configMaintenance.js');

test('F2 · dropMissingPaths：两张表同时剔除并分别计数', () => {
    const maps = {
        cardImportTimes: { 'D:\\a.png': 111, 'D:\\b.png': 222, 'D:\\c.png': 333 },
        cardOverlays: { 'D:\\a.png': { tags: ['x'] }, 'D:\\c.png': {} }
    };
    const r = dropMissingPaths(maps, ['D:\\a.png', 'D:\\c.png']);
    assert.equal(r.removedImport, 2);
    assert.equal(r.removedOverlay, 2);
    assert.equal(r.total, 4);
    // 原地修改（响应式对象语义），只留未命中的那条
    assert.deepEqual(Object.keys(maps.cardImportTimes), ['D:\\b.png']);
    assert.deepEqual(Object.keys(maps.cardOverlays), []);
});

test('F2 · dropMissingPaths：空清单 / 空表 / 传 Set 都安全', () => {
    const maps = { cardImportTimes: { 'D:\\a.png': 1 }, cardOverlays: {} };
    assert.deepEqual(dropMissingPaths(maps, []), { removedImport: 0, removedOverlay: 0, total: 0 });
    assert.deepEqual(dropMissingPaths(maps, null), { removedImport: 0, removedOverlay: 0, total: 0 });
    assert.deepEqual(Object.keys(maps.cardImportTimes), ['D:\\a.png'], '空清单不得误删');

    const set = new Set(['D:\\a.png']);
    const r = dropMissingPaths(maps, set);
    assert.equal(r.removedImport, 1);
    assert.deepEqual(Object.keys(maps.cardImportTimes), []);

    // maps 残缺（缺表）不抛错
    assert.deepEqual(dropMissingPaths({}, ['x']), { removedImport: 0, removedOverlay: 0, total: 0 });
    assert.deepEqual(dropMissingPaths(null, ['x']), { removedImport: 0, removedOverlay: 0, total: 0 });
});

test('F2 · dropMissingPaths：不碰原型链上的同名键', () => {
    const maps = { cardImportTimes: { toString: 1, 'D:\\a.png': 2 }, cardOverlays: {} };
    const r = dropMissingPaths(maps, ['toString']);
    assert.equal(r.removedImport, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(maps.cardImportTimes, 'toString'), false);
    assert.deepEqual(Object.keys(maps.cardImportTimes), ['D:\\a.png']);
});

test('F2 · countCardPathKeys：分别统计并给出总数', () => {
    const c = countCardPathKeys({ cardImportTimes: { a: 1, b: 2 }, cardOverlays: { a: {} } });
    assert.deepEqual(c, { cardImportTimes: 2, cardOverlays: 1, total: 3 });
    assert.deepEqual(countCardPathKeys(null), { cardImportTimes: 0, cardOverlays: 0, total: 0 });
    assert.deepEqual(countCardPathKeys({ cardImportTimes: [] }), { cardImportTimes: 0, cardOverlays: 0, total: 0 });
});

test('F2 · 表名与主进程口径一致（防两处各写一份漂移）', () => {
    assert.deepEqual([...CARD_KEY_MAP_NAMES], [...mainKeys.CARD_KEY_MAP_NAMES]);
});
