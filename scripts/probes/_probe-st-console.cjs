/**
 * 🖥️ 「终端窗口启动」链路探针（用假酒馆目录，不碰真实酒馆）
 * ─────────────────────────────────────────────────────────────
 * 验证 4 件事：
 *   ① findStartScript 能认出酒馆自带 Start.bat
 *   ② startServerConsole 真的弹出独立控制台窗口并起服务
 *   ③ 端口探测能确认就绪
 *   ④ killServerByPort 能按端口安全结束（并校验 server.js 身份）
 *
 * 用法：npx electron scripts/probes/_probe-st-console.cjs
 */

const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const PROBE_PORT = 8011;
// ⚠️ 用带时间戳的唯一目录：固定目录名会因上一次残留的 cmd 窗口占用（cwd 在里面）
//    导致 rmSync 报 EPERM，探针直接 FATAL 退出。
const FAKE_DIR = path.join(os.tmpdir(), 'jsk-fake-st-' + Date.now());

// 隔离 userData，绝不碰真实配置
try { app.setPath('userData', path.join(os.tmpdir(), 'jsk-console-probe-ud')); } catch (e) { /* 忽略 */ }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function canConnect(port, timeout = 1000) {
    return new Promise((resolve) => {
        let done = false;
        const fin = (v) => { if (!done) { done = true; try { s.destroy(); } catch (e) { /* 忽略 */ } resolve(v); } };
        const s = net.connect({ port, host: '127.0.0.1' });
        s.setTimeout(timeout);
        s.once('connect', () => fin(true));
        s.once('timeout', () => fin(false));
        s.once('error', () => fin(false));
    });
}

function buildFakeTavern() {
    fs.mkdirSync(FAKE_DIR, { recursive: true });
    fs.writeFileSync(path.join(FAKE_DIR, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.0.0' }), 'utf8');
    fs.writeFileSync(path.join(FAKE_DIR, 'server.js'), [
        "const http = require('http');",
        'const args = process.argv.slice(2);',
        "const i = args.indexOf('--port');",
        'const port = i >= 0 ? Number(args[i + 1]) : 8000;',
        "http.createServer((q, s) => s.end('fake-st-ok')).listen(port, () => console.log('[fake] listening ' + port));",
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(FAKE_DIR, 'Start.bat'), [
        '@echo off',
        'pushd %~dp0',
        'node server.js %*',
        'pause',
        'popd',
    ].join('\r\n'), 'utf8');
}

app.whenReady().then(async () => {
    const { createStManager } = require('../../main/stManager.js');
    const m = createStManager({
        sendProgress: (p) => { if (p && p.text) console.log('  [progress] ' + p.text); },
        getMainWindow: () => null,
    });

    let fail = 0;
    const ok = (n, d = '') => console.log(`  ✅ ${n}${d ? ' — ' + d : ''}`);
    const bad = (n, d = '') => { fail++; console.log(`  ❌ ${n}${d ? ' — ' + d : ''}`); };

    console.log('\n▌ ① 造假酒馆目录并识别启动脚本');
    buildFakeTavern();
    const script = m.findStartScript(FAKE_DIR);
    if (script && /Start\.bat$/i.test(script)) ok('findStartScript', path.basename(script));
    else bad('findStartScript', '期望 Start.bat，实际: ' + JSON.stringify(script));

    console.log('\n▌ ② 终端窗口启动（端口 ' + PROBE_PORT + '，会弹出真实控制台窗口）');
    const t0 = Date.now();
    const r = await m.startServerConsole({ dirPath: FAKE_DIR, port: PROBE_PORT });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    console.log('  返回: ' + JSON.stringify(r));
    if (r.success) ok('终端启动成功', secs + ' 秒');
    else bad('终端启动失败', r.error || '');

    console.log('\n▌ ③ 端口是否真的监听');
    const up = await canConnect(PROBE_PORT);
    if (up) ok('端口 ' + PROBE_PORT + ' 可连接');
    else bad('端口 ' + PROBE_PORT + ' 不可连接');

    console.log('\n▌ ④ 按端口结束（应校验 server.js 后杀掉）');
    const k = await m.killServerByPort(PROBE_PORT);
    console.log('  返回: ' + JSON.stringify(k));
    if (k.success) ok('killServerByPort 成功');
    else bad('killServerByPort 失败', k.error || '');

    await sleep(800);
    const stillUp = await canConnect(PROBE_PORT);
    if (!stillUp) ok('端口已释放');
    else bad('端口仍在监听');

    console.log('\n▌ ⑤ 误杀防护：端口上跑的不是 server.js 时应拒绝');
    // 用一个不含 server.js 的进程占端口，验证拒绝逻辑（这里用 node -e 占位，命令行里没有 server.js）
    const { spawn } = require('child_process');
    const decoy = spawn(process.platform === 'win32' ? 'node.exe' : 'node',
        ['-e', `require('net').createServer().listen(${PROBE_PORT}, '127.0.0.1')`],
        { stdio: 'ignore', windowsHide: true });
    await sleep(1200);
    const k2 = await m.killServerByPort(PROBE_PORT);
    if (k2.success === false && /非酒馆程序/.test(String(k2.error || ''))) ok('正确拒绝误杀', k2.error.slice(0, 60));
    else bad('未正确拒绝', JSON.stringify(k2));
    try { decoy.kill(); } catch (e) { /* 忽略 */ }

    console.log('\n════════ 结果：' + (fail === 0 ? '全部通过 ✅' : fail + ' 项失败 ❌') + ' ════════');
    try { fs.rmSync(FAKE_DIR, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
    app.quit();
}).catch((e) => {
    console.error('FATAL', e);
    app.quit();
});
