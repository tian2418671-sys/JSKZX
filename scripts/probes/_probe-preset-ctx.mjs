/**
 * 验证「预设库右键菜单」修复（CDP 真实界面操作）
 * 用法：node scripts/probes/_probe-preset-ctx.mjs [port]
 */

const PORT = Number(process.argv[2] || 9222);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function listTargets() {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    return r.json();
}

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
        ws.onerror = (e) => reject(e);
        ws.onopen = () => resolve({
            ws,
            send(method, params) {
                const id = ++seq;
                return new Promise((res, rej) => {
                    pending.set(id, { res, rej });
                    ws.send(JSON.stringify({ id, method, params }));
                });
            },
            async eval(expr) {
                const r = await this.send('Runtime.evaluate', {
                    expression: expr,
                    returnByValue: true,
                    awaitPromise: true,
                });
                if (r.exceptionDetails) {
                    throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails));
                }
                return r.result.value;
            },
        });
    });
}

(async () => {
    const targets = await listTargets();
    const page = targets.find((t) => t.type === 'page' && /index\.html/.test(t.url || ''));
    if (!page) {
        console.log('未找到主窗口 target：', targets.map((t) => `${t.type}:${t.url}`).join(' | '));
        process.exit(1);
    }
    const c = await connect(page.webSocketDebuggerUrl);
    await c.send('Runtime.enable', {});

    console.log('▌ 页面:', await c.eval('document.title'));

    // ① 切到「预设」模式：侧栏模式按钮的文本是「emoji + 数量」（如 ⚙️18），不含中文
    const switched = await c.eval(`(() => {
        const vis = el => el.offsetParent !== null;
        const btns = [...document.querySelectorAll('button')].filter(vis);
        // 预设模式的图标是 ⚙️（U+2699），按钮 class 含 w-8 h-8（侧栏模式栏）
        const target = btns.find(b => /^\\u2699/.test((b.textContent || '').trim()))
            || btns.find(b => (typeof b.className === 'string') && b.className.includes('w-8 h-8') && /\\u2699/.test(b.textContent || ''));
        if (!target) return 'NO_BUTTON';
        target.click();
        return 'CLICKED:' + (target.textContent || '').trim();
    })()`);
    console.log('▌ 切换到预设模式:', switched);
    await sleep(1500);

    // ② 找到预设列表项并触发右键
    //    ⚠️ 必须从「最内层」元素 dispatch：Vue 的 @contextmenu 绑在预设项上，
    //       在外层容器上派发事件不会经过内层监听器（事件只向上冒泡）。
    const fired = await c.eval(`(() => {
        const nodes = [...document.querySelectorAll('div,li,span')].filter(el => {
            if (el.offsetParent === null) return false;
            const t = (el.textContent || '').trim();
            return /\\.json/i.test(t) && t.length < 160;
        });
        if (!nodes.length) return 'NO_PRESET_ITEM';
        // 选文本最短的（最贴近「一行预设名」），再取它的最深处子元素
        nodes.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
        const el = nodes[0];
        let deep = el;
        while (deep.firstElementChild) deep = deep.firstElementChild;
        const r = el.getBoundingClientRect();
        for (const t of [deep, el]) {
            t.dispatchEvent(new MouseEvent('contextmenu', {
                bubbles: true, cancelable: true,
                clientX: Math.round(r.left + 20), clientY: Math.round(r.top + 10),
                button: 2, buttons: 2,
            }));
        }
        return 'FIRED on: ' + (el.textContent || '').trim().slice(0, 70);
    })()`);
    console.log('▌ 触发右键:', fired);
    await sleep(900);

    // ③ 读取弹出的菜单内容（按文本定位，不依赖 class，避免 Tailwind 类名变化导致漏判）
    const menu = await c.eval(`(() => {
        const bodyText = document.body.textContent || '';
        const hit = [...document.querySelectorAll('div')].filter(el => {
            const t = el.textContent || '';
            return t.includes('复制副本') || t.includes('换卡图');
        });
        if (!hit.length) {
            return {
                found: false,
                bodyHasCopy: bodyText.includes('复制副本'),
                bodyHasImg: bodyText.includes('换卡图'),
            };
        }
        // 最深的那个容器才是菜单本体
        const box = hit[hit.length - 1];
        const items = [...box.querySelectorAll('button')].map(b => (b.textContent || '').trim()).filter(Boolean);
        const head = (box.querySelector('span.font-bold')?.textContent || '').trim();
        return { found: true, head, items };
    })()`);

    console.log('\n════════ 菜单实测结果 ════════');
    if (!menu.found) {
        console.log('❌ 没有找到弹出的菜单容器');
    } else {
        console.log('头部标题:', JSON.stringify(menu.head));
        console.log('菜单项 (' + menu.items.length + '):');
        menu.items.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));

        const text = menu.items.join(' | ');
        const wantPreset = ['重命名', '复制副本', '在资源管理器中定位', '删除'];
        const forbidCard = ['换卡图', '导出单张卡片', '推送到当前目标', 'AI 打标', '查看 / 编辑卡片', '创建卡片物理副本', '移入安全回收站'];

        console.log('\n── 判定 ──');
        let fail = 0;
        for (const k of wantPreset) {
            const ok = text.includes(k);
            if (!ok) fail++;
            console.log(`  ${ok ? '✅' : '❌'} 应包含「${k}」`);
        }
        for (const k of forbidCard) {
            const ok = !text.includes(k);
            if (!ok) fail++;
            console.log(`  ${ok ? '✅' : '❌'} 不应出现角色卡项「${k}」`);
        }
        const headOk = menu.head && menu.head !== '未知角色';
        if (!headOk) fail++;
        console.log(`  ${headOk ? '✅' : '❌'} 头部不应是「未知角色」（实际：${JSON.stringify(menu.head)}）`);
        console.log(fail === 0 ? '\n🎉 全部通过' : `\n⚠️ ${fail} 项不符`);
    }

    c.ws.close();
})().catch((e) => {
    console.error('FATAL', e.message);
    process.exit(1);
});
