/**
 * 验证三个库的「🔄 刷新」按钮真实存在（CDP 真实界面）
 * 用法：node scripts/probes/_probe-refresh-buttons.mjs [port]
 */
const PORT = Number(process.argv[2] || 9223);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(wsUrl) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        let seq = 0;
        const pending = new Map();
        ws.onmessage = (ev) => {
            const m = JSON.parse(ev.data);
            if (m.id && pending.has(m.id)) {
                const { res, rej } = pending.get(m.id);
                pending.delete(m.id);
                if (m.error) rej(new Error(JSON.stringify(m.error)));
                else res(m.result);
            }
        };
        ws.onerror = reject;
        ws.onopen = () => resolve({
            ws,
            send(method, params) {
                const id = ++seq;
                return new Promise((res, rej) => { pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
            },
            async eval(expr) {
                const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
                if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
                return r.result.value;
            },
        });
    });
}

(async () => {
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page' && /index\.html/.test(t.url || ''));
    if (!page) { console.log('未找到主窗口'); process.exit(1); }
    const c = await connect(page.webSocketDebuggerUrl);
    console.log('▌ 页面:', await c.eval('document.title'));

    const clickMode = (emojiRe) => c.eval(`(() => {
        const vis = el => el.offsetParent !== null;
        const b = [...document.querySelectorAll('button')].filter(vis)
            .find(x => ${emojiRe}.test((x.textContent || '').trim()));
        if (!b) return 'NO_BUTTON';
        b.click();
        return 'CLICKED:' + (b.textContent || '').trim();
    })()`);

    /** 查找某个 title 片段对应的可见按钮 */
    const findBtn = (titleFragment) => c.eval(`(() => {
        const vis = el => el.offsetParent !== null;
        const b = [...document.querySelectorAll('button')].filter(vis)
            .find(x => (x.title || '').includes(${JSON.stringify(titleFragment)}));
        if (!b) return { found: false };
        return { found: true, text: (b.textContent || '').trim(), title: b.title, disabled: !!b.disabled };
    })()`);

    const results = [];

    // ① 预设库
    console.log('\n▌ 切到预设库:', await clickMode('/\\u2699/'));
    await sleep(900);
    const r1 = await findBtn('重新扫描当前预设目录');
    results.push(['预设库', r1]);
    console.log('   刷新按钮:', JSON.stringify(r1));

    // ② 插件库
    console.log('\n▌ 切到插件库:', await clickMode('/\\u{1F9C7}/u'));
    await sleep(900);
    const r2 = await findBtn('重新扫描当前插件目录');
    results.push(['插件库', r2]);
    console.log('   刷新按钮:', JSON.stringify(r2));

    // ③ 世界书库（🔄 在高级工具浮层里，需要先展开）
    console.log('\n▌ 切到世界书库:', await clickMode('/\\u{1F4DA}/u'));
    await sleep(900);
    let r3 = await findBtn('重新扫描当前世界书目录');
    if (!r3.found) {
        // 浮层未展开：点「高级工具 / 筛选」按钮
        const opened = await c.eval(`(() => {
            const vis = el => el.offsetParent !== null;
            const cands = [...document.querySelectorAll('button')].filter(vis).filter(b => {
                const cls = typeof b.className === 'string' ? b.className : '';
                return cls.includes('h-8 w-8') || cls.includes('h-7 w-7');
            });
            // 依次尝试点击（含 svg 图标的按钮文本为空）
            for (const b of cands) {
                if (b.querySelector('svg') && !(b.textContent || '').trim()) { b.click(); return 'CLICKED_SVG_BTN'; }
            }
            return 'NO_SVG_BTN';
        })()`);
        await sleep(700);
        r3 = await findBtn('重新扫描当前世界书目录');
        console.log('   展开高级工具:', opened);
    }
    results.push(['世界书库', r3]);
    console.log('   刷新按钮:', JSON.stringify(r3));

    console.log('\n════════ 结果 ════════');
    let fail = 0;
    for (const [name, r] of results) {
        if (r && r.found) console.log(`  ✅ ${name}：有 🔄（title="${r.title}"）`);
        else { fail++; console.log(`  ❌ ${name}：未找到刷新按钮`); }
    }
    console.log(fail === 0 ? '\n🎉 三个库的刷新按钮全部就位' : `\n⚠️ ${fail} 个库缺刷新按钮`);

    c.ws.close();
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
