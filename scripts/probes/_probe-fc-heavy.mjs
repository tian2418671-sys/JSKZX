/**
 * 🌐 重型卡承载探针 · 四方世界（play.four-cornered.world）
 * ─────────────────────────────────────────────────────────────
 * 目的：在**与 main/heavyCards/manager.js 完全一致**的安全策略下，
 *       验证这个站能否作为重型卡正常走通「加载 → 点击 Discord 登录 → OAuth 回调」。
 *
 * 复刻的策略（见 manager.js:175-190）：
 *   S1. setWindowOpenHandler ⇒ 一律 deny（http(s) 丢给系统浏览器）
 *   S2. will-navigate ⇒ 只放行初始 URL 同源
 *   S3. sandbox / contextIsolation / nodeIntegration=false
 *
 * 用法：npx electron scripts/probes/_probe-fc-heavy.mjs
 * 输出：控制台 + %TEMP%/fc-probe.log
 *
 * ⚠️ 用独立 userData（app.setPath），不碰真实配置与真实重型卡分区。
 */

import { app, BrowserWindow, session } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TARGET = 'https://play.four-cornered.world/';
const PART = 'persist:heavycard-probe_fc_g1';
const LOG_FILE = path.join(os.tmpdir(), 'fc-probe.log');
const TMP_UD = path.join(os.tmpdir(), 'fc-probe-userdata');

const lines = [];
const log = (...a) => {
    const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    lines.push(s);
    console.log(s);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const originOf = (u) => { try { return new URL(u).origin; } catch (e) { return null; } };

// 隔离 userData（必须在 ready 之前）
try { fs.mkdirSync(TMP_UD, { recursive: true }); app.setPath('userData', TMP_UD); } catch (e) { /* 忽略 */ }

app.whenReady().then(async () => {
    const ses = session.fromPartition(PART);

    // ── 实验开关：SPOOF_UA=1 时把 UA 伪装成普通 Chrome（去掉 Electron 标识）──
    //    动机：很多站点（尤其带 Cloudflare 的 Discord）会识别 Electron 为自动化环境而拒绝渲染。
    const SPOOF_UA = process.env.SPOOF_UA === '1';
    const plainUA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome || '140.0.0.0'} Safari/537.36`;
    if (SPOOF_UA) {
        ses.setUserAgent(plainUA);
        log('【UA】已伪装为普通 Chrome:', plainUA);
    } else {
        log('【UA】默认（含 Electron 标识）:', ses.getUserAgent());
    }

    const win = new BrowserWindow({
        width: 1280,
        height: 860,
        show: false,
        webPreferences: {
            partition: PART,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false
        }
    });
    const wc = win.webContents;
    const allowedOrigin = originOf(TARGET);

    // ── S1 复刻：弹窗一律 deny ──
    wc.setWindowOpenHandler(({ url }) => {
        log('【WINDOW_OPEN】', String(url).slice(0, 160), '⇒ deny');
        return { action: 'deny' };
    });

    // ── S2 复刻：导航同源限制 ──
    wc.on('will-navigate', (e, url) => {
        const o = originOf(url);
        const pass = o && o === allowedOrigin;
        log('【WILL_NAVIGATE】', String(url).slice(0, 160), '| origin=' + o, pass ? 'ALLOW' : '⛔ BLOCK');
        if (!pass) e.preventDefault();
    });

    // 服务端 3xx（这一层是 OAuth 能否走通的关键，不受 S2 约束）
    wc.on('will-redirect', (e, url, isInPlace, isMainFrame) => {
        log('【WILL_REDIRECT】', String(url).slice(0, 160), '| main=' + isMainFrame, '| origin=' + originOf(url));
    });

    wc.on('did-navigate', (e, url) => log('【DID_NAVIGATE】', String(url).slice(0, 160)));
    wc.on('did-navigate-in-page', (e, url) => log('【IN_PAGE】', String(url).slice(0, 160)));
    wc.on('did-finish-load', () => log('【DID_FINISH_LOAD】', String(wc.getURL() || '').slice(0, 160)));
    wc.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
        log('【DID_FAIL_LOAD】', code, desc, '| main=' + isMainFrame, '|', String(url).slice(0, 120));
    });

    log('════════ 阶段 1：加载首页 ════════');
    try {
        await wc.loadURL(TARGET);
    } catch (e) {
        log('【LOAD_ERROR】', e && e.message);
    }
    await sleep(2500);

    log('当前 URL:', String(wc.getURL() || ''));
    log('页面标题:', wc.getTitle());
    try {
        const txt = await wc.executeJavaScript(
            '(document.body && document.body.innerText || "").replace(/\\s+/g," ").slice(0,300)', true
        );
        log('页面文本:', JSON.stringify(txt));
        const hasGo = await wc.executeJavaScript('!!document.getElementById("go")', true);
        log('存在 #go 登录按钮:', hasGo);
    } catch (e) {
        log('【EVAL_ERR】', e && e.message);
    }

    log('════════ 阶段 2：点击「使用 Discord 登录」 ════════');
    try {
        await wc.executeJavaScript(
            '(function(){var g=document.getElementById("go"); if(g){g.click(); return "clicked";} return "no-button";})()', true
        );
    } catch (e) {
        log('【CLICK_ERR】', e && e.message);
    }

    // 轮询 24 秒，捕获 OAuth 的最终落点（prompt=none 可能静默 302 回站）
    let prevUrl = '';
    for (let i = 1; i <= 12; i++) {
        await sleep(2000);
        let u = '';
        try { u = String(wc.getURL() || ''); } catch (e) { u = ''; }
        if (u !== prevUrl) {
            log(`  [${i * 2}s] URL 变化 ⇒`, u.slice(0, 180));
            prevUrl = u;
        } else {
            log(`  [${i * 2}s] 未变化`);
        }
    }

    log('点击后 URL:', String(wc.getURL() || ''));
    log('点击后标题:', wc.getTitle());
    try {
        const txt2 = await wc.executeJavaScript(
            '(document.body && document.body.innerText || "").replace(/\\s+/g," ").slice(0,400)', true
        );
        log('点击后页面文本:', JSON.stringify(txt2));
    } catch (e) {
        log('【EVAL_ERR2】', e && e.message);
    }

    // 截图存档：空白页 vs 正常渲染，一眼可辨
    try {
        const shot = await wc.capturePage();
        const png = path.join(os.tmpdir(), `fc-probe${SPOOF_UA ? '-ua' : ''}.png`);
        fs.writeFileSync(png, shot.toPNG());
        log('已截图:', png, `${shot.getSize().width}x${shot.getSize().height}`);
    } catch (e) {
        log('【SHOT_ERR】', e && e.message);
    }

    log('════════ 环境信息 ════════');
    try {
        const ses = session.fromPartition(PART);
        const cookies = await ses.cookies.get({});
        log('partition cookie 数:', cookies.length);
        cookies.slice(0, 12).forEach((c) => log('  cookie', c.domain, c.name, '=', String(c.value).slice(0, 24)));
    } catch (e) {
        log('【COOKIE_ERR】', e && e.message);
    }

    try { fs.writeFileSync(LOG_FILE, lines.join('\n'), 'utf8'); console.log('\n日志已写入 ' + LOG_FILE); } catch (e) { /* 忽略 */ }
    app.quit();
}).catch((e) => {
    console.error('FATAL', e);
    fs.writeFileSync(LOG_FILE, lines.join('\n') + '\nFATAL ' + (e && e.message), 'utf8');
    app.quit();
});
