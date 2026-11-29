/**
 * SillyTavern 资源管理器 - Electron 主进程
 *
 * 架构说明：
 * - 渲染进程（Vue）通过 preload 暴露的 window.electronAPI 与主进程通信（IPC）；
 * - `app://` 协议加载应用自身页面：解决 file:// 下 ES Modules 的 CORS 限制；
 * - `local-file://` 特权协议安全读取磁盘图片：无需关闭 webSecurity 即可展示本地立绘；
 * - 文件夹选择通过原生 dialog 弹出，选中的路径静默保存到系统 userData 目录。
 */
const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, session, safeStorage } = require('electron');
const { autoUpdater } = require('electron-updater'); // 【新增】OTA 自动更新模块（发布需上传 latest.yml）
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises'); // 🚀 v1.8.5 异步文件 IO（库目录扫描异步化，消除主进程阻塞）
const os = require('os');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process'); // 🔗 插件链接安装：调用系统 bsdtar 解压 zip（Windows 10+ 自带）
const crypto = require('crypto'); // 📸 快照内容去重（SHA-256）
const { StringDecoder } = require('string_decoder'); // 🌊 P1-2 流式解析：防 UTF-8 多字节被 chunk 边界切断
const { createMemoryStore } = require('./main/memoryStore.js'); // 🧠 长期记忆存储（测卡二期）
// 📇 DF-22：角色卡**文件格式能力表**（唯一权威定义）—— 扫描白名单 / 导入 accept / 保存支持
//    都从它派生，根除「同一件事三处各写一份」导致的口径漂移。
const { isScannable, isSavable, isImageExt, IMPORT_ACCEPT, SCANNABLE_EXTS } = require('./main/cardFormats.js');
// 🧩 插件「链接安装」URL 解析（纯函数，可与渲染层 / 单测共用同一份规则）
const { parseInstallUrl, gitHubZipUrl, pickPluginRoot } = require('./js/utils/pluginInstallUrl.js');
// 🧹 配置维护（tmp 清扫 + 失效路径键检测）—— F1 / F2，2026-11-29
const {
  removeStaleConfigTmp,
  collectCardPathKeys,
  findMissingPaths
} = require('./main/configMaintenance.js');

// 🎬 重型卡（独立前端角色卡）：WebContentsView 宿主管理器
//    规格见 docs/规格与计划/功能规格/独立前端角色卡-承载方案-v3.md
//    ⚠️ 渲染层无创建能力（不开 webviewTag）；view 只能由主进程创建
const {
  createHeavyViewManager,
  partitionOf,
  partitionDirOf,
  isHeavyPartition,
  normalizeRect,
  PARTITION_PREFIX
} = require('./main/heavyCards/manager.js');
// 💾 重型卡存档备份引擎（原子快照 / 世代轮换恢复 / 保留策略 / 启动清理）
const { createHeavyCardBackupService } = require('./main/heavyCards/backup.js');

// 📸 换卡图：非 PNG 新图转 PNG（可选依赖；未安装/加载失败时 PNG→PNG 换图仍可用）
let sharp = null;
try { sharp = require('sharp'); } catch (e) { sharp = null; }

// ================= 🧠 渲染进程 V8 开关（2026-09-13 容量专项） =================
// 实测（`docs/大库重复卡-压测数据记录.md` §12/§13）：22,372 张卡的库，渲染进程堆 3.0~3.3GB，
// 而 Chromium 给渲染进程的老生代上限就是 **4.19GB**（`performance.memory.jsHeapSizeLimit`）。
//
// 已尝试且**无效**（勿重试）：
//   · `appendSwitch('js-flags', '--max-old-space-size=6144 …')`
//   · `webPreferences.additionalArguments: ['--js-flags=--max-old-space-size=6144 …']`
//     → `window.gc` 确实出现（说明 --expose-gc 生效），但堆到 ~3.3GB 仍 `reason=oom`，
//       且 jsHeapSizeLimit 恒为 4192MB ⇒ **Chromium 渲染进程不采纳该开关**。
//
// ⇒ 真降内存只能靠减少常驻数据（P1「世界书条目/正文懒加载」，见 §13.3）；
//    本行保留 `--expose-gc` 供内存守门员（js/utils/memoryGuard.js）主动 GC 用。
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=6144 --expose-gc');

// ================= 兼容 360 主动防御：禁用 GPU 进程沙箱 =================
// 症状：安装版在装有 360（ZhuDongFangYu 主动防御内核驱动）的机器上启动即闪退，
// 表现：GPU 子进程以沙箱(降权)方式加载 DLL 被内核驱动拦截 → 0xC0000135 循环崩溃
// → FATAL: GPU process isn't usable. Goodbye（无 crash.log，纯原生层崩溃）。
// 实测：--disable-gpu-sandbox / --no-sandbox 均可正常启动，普通 DLL 加载无异常。
// 这里仅禁用 GPU 进程沙箱（保留渲染/网络进程沙箱），影响面最小。
app.commandLine.appendSwitch('disable-gpu-sandbox');

// ================= 高 DPI 缩放支持（防糊/防双重缩放） =================
// 1. 强制开启 Chromium 的高 DPI 支持与系统缩放同步（必须在 app.whenReady() 前调用）
app.commandLine.appendSwitch('high-dpi-support', '1');
// 2. 开启 GPU 光栅化，确保高 DPI 缩放下的滚动与动画流畅度不掉帧
app.commandLine.appendSwitch('enable-gpu-rasterization');

// ================= 本地崩溃转储（crashReporter） =================
// renderer/GPU 进程 native 崩溃时在 userData/Crashpad 生成 .dmp，
// 供定位 exitCode 崩溃的真实堆栈（uploadToServer=false 不联网、不上传）。
try {
  app.crashReporter.start({
    uploadToServer: false,
    productName: 'sillytavern-card-manager',
    compress: false
  });
} catch (e) { /* crashReporter 启动失败不影响主流程 */ }

// ================= 全局异常兜底（崩溃不闪退，错误堆栈落盘） =================
function crashLogPath() {
  return path.join(app.getPath('userData'), 'crash.log');
}

function writeCrashLog(err) {
  try {
    const entry = `[${new Date().toISOString()}] ${err && err.stack ? err.stack : String(err)}\n\n`;
    fs.appendFileSync(crashLogPath(), entry);
  } catch (e) { /* 日志写入失败时静默忽略，避免递归崩溃 */ }
}

process.on('uncaughtException', (err) => {
  // 🛡️ EPIPE 属已知无害的 I/O 中断（日志管道对端关闭：终端退出/调试管道被剪断等），
  //    只记录不弹窗——应用本身正常运行，仅日志输出管道断了，绝不打扰用户。
  if (err && err.code === 'EPIPE') {
    writeCrashLog(err);
    return;
  }
  writeCrashLog(err);
  console.error('未捕获异常:', err);
  try {
    dialog.showErrorBox('程序发生未预期的错误', `${err && err.message ? err.message : String(err)}\n\n错误堆栈已写入日志：\n${crashLogPath()}`);
  } catch (e) { /* 弹窗失败忽略 */ }
});

process.on('unhandledRejection', (reason) => {
  writeCrashLog(reason instanceof Error ? reason : new Error(String(reason)));
  console.error('未处理的 Promise 拒绝:', reason);
});

// 🛡️ EPIPE 容错（2026-08-28）：stdout/stderr 对端关闭（终端退出、调试管道被剪断、
//    日志经 Select-String 管道提前截断等）时，Node 的 console.log/console.error 写管道
//    会抛 "EPIPE: broken pipe"，冒泡到 uncaughtException 被误报为「程序崩溃」弹窗。
//    这里在流层直接消费 EPIPE 错误——应用本身正常运行，仅日志管道断了，绝不弹窗打扰。
try {
  for (const stream of [process.stdout, process.stderr]) {
    if (stream && typeof stream.on === 'function') {
      stream.on('error', (err) => {
        if (err && err.code === 'EPIPE') { /* 管道断开：静默忽略 */ }
      });
    }
  }
} catch (e) { /* 忽略 */ }

// ================= 🧹 落盘前剥离「前端内部字段」 =================
// 实现与完整来龙去脉见 main/cardFieldSanitizer.js（含 11,045 张真实卡片的审计结论：
// 为什么**不能**递归剔除所有 `_` 前缀键 —— 第三方扩展里有 7 类、131 处真实数据是 `_` 开头）。
// 这里只做引入；卡片保存（PNG chara / JSON）、世界书保存、整合包导出共用同一套清洗规则。
const { stripInternalFields, restoreEntriesDict } = require('./main/cardFieldSanitizer.js');
// 🛡️ PK-32（2026-09-25）：保存闸门（拒绝「正文集体变空」的写入）——抽到独立模块便于单测。
//    用**真实卡片**做样本的单测见 `test/cardBodyGuard.test.mjs`。
const { checkBodyDegrade } = require('./main/cardBodyGuard.js');
// 📦 v2.3.6：整库冷备（一键全量快照）—— 主进程实现见 main/fullBackup.js
const { createFullBackupService } = require('./main/fullBackup.js');// 🛠️ 酒馆「安装与维护」：一键装桌面版酒馆 / 升级 / 两档卸载
//    规格见 资料库/一键安装桌面版酒馆-方案-v1.md
const { createStManager } = require('./main/stManager.js');


// ================= [ 📸 历史快照配置与节流阀（可在设置面板动态更新） ] =================
// snapshotConfig 默认值；前端通过 settings:updateSnapshotConfig IPC 实时同步
let snapshotConfig = {
  enabled: true,         // 是否开启自动快照
  intervalMinutes: 5,    // 自动快照冷却间隔（分钟）
  maxSnapshots: 10       // 单张卡片最多保留的快照数量
};
// 记录卡片上一次生成快照的时间 { [filePath]: timestamp }
const cardLastBackupMap = new Map();

// ================= [ 快照文件名精确匹配工具 ] =================
// 快照文件名恒为 `${卡片名}_${ISO时间戳}[_manual]${ext}`，
// 时间戳固定以 YYYY-MM-DDT 开头。用它锁死分隔符，
// 杜绝卡片 "A" 的前缀 "A_" 误匹配卡片 "A_1" 的快照（数据错乱级 BUG）。
function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
// 🔧 预构造快照匹配正则（Map 缓存，避免逐次 new RegExp）
const _snapshotReCache = new Map();
function snapshotRe(baseName) {
  let re = _snapshotReCache.get(baseName);
  if (!re) {
    re = new RegExp('^' + escapeRegExp(baseName) + '_\\d{4}-\\d{2}-\\d{2}T');
    _snapshotReCache.set(baseName, re);
  }
  return re;
}
function isSnapshotOf(fileName, baseName) {
  return snapshotRe(baseName).test(fileName);
}
// ⚠️ 已知窄残留（趋近零概率，文档注明）：若卡片名本身以 ISO 日期样式结尾（如 A_2026-08-20T.png），
//    其快照仍会被前缀规则匹配到 A——彻底解决需快照旁车索引，不值得。

/**
 * 清理指定卡片超量的历史快照（按修改时间排序，保留最新的 N 份）
 * @param {string} historyDir .bak_history 目录
 * @param {string} baseFileName 卡片文件名（不含扩展名）
 * @param {string} ext 卡片扩展名
 * @param {number} maxCount 最大保留数（<=0 不清理）
 */
async function cleanupOldSnapshots(historyDir, baseFileName, ext, maxCount) {
  try {
    if (!maxCount || maxCount <= 0) return;
    const allFiles = await fs.promises.readdir(historyDir);
    // 正则精确匹配（base + ISO日期边界），避免 "卡A" 误配到 "卡A_1" 的快照
    const re = snapshotRe(baseFileName); // 🔧 复用同一正则，避免 filter 内逐次构造
    const cardBackups = allFiles.filter(f => re.test(f) && f.endsWith(ext));
    if (cardBackups.length <= maxCount) return;
    const fileStats = await Promise.all(
      cardBackups.map(async (f) => {
        const p = path.join(historyDir, f);
        const stat = await fs.promises.stat(p);
        return { fileName: f, path: p, mtimeMs: stat.mtimeMs };
      })
    );
    fileStats.sort((a, b) => a.mtimeMs - b.mtimeMs); // 旧 → 新
    const deleteCount = fileStats.length - maxCount;
    for (let i = 0; i < deleteCount; i++) {
      await fs.promises.unlink(fileStats[i].path).catch(() => { });
    }
  } catch (err) {
    // 清理失败不影响保存
  }
}

/**
 * 🌍 世界书快照备份（wb:save 保存前 / wb:restoreSnapshot 回滚前共用）
 * 【修复「回滚快照无限增值」BUG】旧版回滚每次都无条件备份当前版本且从不清理，
 * 在多个快照间反复回滚时，同一内容被反复复制成新快照，列表只增不减。
 * 现改为三重防护：
 *   ① 内容去重：当前内容与任意一份现有快照一致 → 该版本已留档，跳过备份
 *      （世界书为小体积 JSON，快照上限个位数，全量 hash 比对成本可忽略）
 *   ② 超量清理：同名快照超过 snapshotConfig.maxSnapshots 份时删旧留新
 *   ③ 备份失败向上抛出 → 调用方中止主流程，防止未留档版本被覆盖丢失
 * @param {string} backupDir userData/jsTavern_Backups/worldbooks 备份目录
 * @param {string} baseName 世界书文件名（不含 .json 扩展名）
 * @param {string} filePath 待备份的世界书物理路径
 * @returns {Promise<{skipped?: boolean, backupFilePath?: string}>}
 */
async function backupWorldbookSnapshot(backupDir, baseName, filePath) {
  await fs.promises.mkdir(backupDir, { recursive: true });
  const existing = (await fs.promises.readdir(backupDir).catch(() => []))
    .filter(f => isSnapshotOf(f, baseName) && f.endsWith('.json'))
    .sort(); // 文件名含 ISO 时间戳，字典序即时间序

  // ① 内容去重：当前版本已留档则跳过备份
  if (existing.length > 0) {
    const currentHash = await hashFileContent(filePath);
    if (currentHash) {
      for (const f of existing) {
        const h = await hashFileContent(path.join(backupDir, f));
        if (h && h === currentHash) return { skipped: true };
      }
    }
  }

  // ② 备份当前版本
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFilePath = path.join(backupDir, `${baseName}_${timestamp}.json`);
  await fs.promises.copyFile(filePath, backupFilePath);

  // ③ 超量清理：删旧留新（失败静默，不影响主流程）
  try {
    const filesNow = (await fs.promises.readdir(backupDir))
      .filter(f => isSnapshotOf(f, baseName) && f.endsWith('.json'))
      .sort();
    const maxCount = Math.max(1, snapshotConfig.maxSnapshots || 10);
    if (filesNow.length > maxCount) {
      for (const f of filesNow.slice(0, filesNow.length - maxCount)) {
        await fs.promises.unlink(path.join(backupDir, f)).catch(() => { });
      }
    }
  } catch (e) { /* 清理失败不影响备份结果 */ }

  return { backupFilePath };
}

/**
 * 计算文件内容 SHA-256（内容去重用；走流式读取，PNG 大文件不一次性吃满内存）
 * @param {string} filePath 文件物理路径
 * @returns {Promise<string|null>} 十六进制哈希；读取失败返回 null
 */
function hashFileContent(filePath) {
  return new Promise((resolve) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (d) => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', () => resolve(null));
  });
}

/**
 * 核心快照生成与清理函数（保存前调用 = 备份旧版本；手动触发绕过冷却）
 * @param {string} filePath 原始角色卡物理路径
 * @param {boolean} isManual 是否为手动触发（绕过冷却节流阀）
 */
async function processCardSnapshot(filePath, isManual = false) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return { success: false, error: '文件不存在' };

    // 1. 关闭了自动快照且非手动触发，直接跳过
    if (!snapshotConfig.enabled && !isManual) {
      return { success: true, skipped: true, reason: '自动快照已关闭' };
    }

    const now = Date.now();
    const lastBackupTime = cardLastBackupMap.get(filePath) || 0;
    const cooldownMs = Math.max(0, snapshotConfig.intervalMinutes || 0) * 60 * 1000;

    // 2. 自动快照冷却节流（手动触发无视冷却）
    if (!isManual && cooldownMs > 0 && (now - lastBackupTime < cooldownMs)) {
      return { success: true, skipped: true, reason: '处于快照冷却时间内' };
    }

    // 3. 构建备份目录 .bak_history（与卡片同目录）
    const fileDir = path.dirname(filePath);
    const baseName = path.basename(filePath, path.extname(filePath));
    const ext = path.extname(filePath);
    const historyDir = path.join(fileDir, '.bak_history');
    if (!fs.existsSync(historyDir)) {
      await fs.promises.mkdir(historyDir, { recursive: true });
    }

    // 4. 内容去重：若与「最新一份快照」内容完全一致，说明自上次备份后未改动，跳过（省空间）
    //    （手动快照绕过此判断，保证用户显式操作一定生效）
    if (!isManual) {
      const currentHash = await hashFileContent(filePath);
      if (currentHash) {
        let latestHash = null;
        try {
          const existing = await fs.promises.readdir(historyDir);
          const mine = existing
            .filter(f => isSnapshotOf(f, baseName) && f.endsWith(ext))
            .sort(); // 文件名含 ISO 时间戳，字典序即时间序
          const latestName = mine[mine.length - 1];
          if (latestName) latestHash = await hashFileContent(path.join(historyDir, latestName));
        } catch (e) { /* 目录为空或读取失败时忽略，走正常备份 */ }

        if (currentHash && latestHash && currentHash === latestHash) {
          cardLastBackupMap.set(filePath, now);
          return { success: true, skipped: true, reason: '内容未变化，跳过快照' };
        }
      }
    }

    // 5. 生成带精准时间戳的备份文件名（手动快照带 _manual 标记）
    const timestampStr = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFileName = `${baseName}_${timestampStr}${isManual ? '_manual' : ''}${ext}`;
    const backupFilePath = path.join(historyDir, backupFileName);

    // 复制当前文件进行备份（保存前调用 = 备份的是旧版本）
    await fs.promises.copyFile(filePath, backupFilePath);
    cardLastBackupMap.set(filePath, now);

    // 6. 自动清理超出最大保留数量的旧快照
    await cleanupOldSnapshots(historyDir, baseName, ext, snapshotConfig.maxSnapshots);

    return { success: true, backupFilePath, isManual };
  } catch (error) {
    console.error('📸 生成快照失败:', error);
    return { success: false, error: error.message };
  }
}

// ================= [ PNG 角色卡写入工具 ] =================
// CRC32 校验（PNG 块标准算法）
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xFF];
  }
  return (crc ^ -1) >>> 0;
}

// 将更新后的角色卡 JSON 写回 PNG 的 chara/ccv3 块（保留原图，仅替换数据块）
function writeTavernPNGChunk(buffer, updatedJson) {
  // 校验 PNG 签名
  if (!buffer || buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504E47) return null;

  const base64 = Buffer.from(JSON.stringify(stripInternalFields(updatedJson)), 'utf-8').toString('base64');
  const sig = buffer.subarray(0, 8);
  let offset = 8;
  let chunks = [];
  let found = false;

  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    if (offset + 12 + length > buffer.length) break; // 越界保护
    const type = buffer.subarray(offset + 4, offset + 8).toString('latin1');
    const data = buffer.subarray(offset + 8, offset + 8 + length);

    // chara/ccv3 数据块：保留第一个用于替换为新数据（统一写为 tEXt + Base64），
    // 其余所有旧的 chara/ccv3 块一律剔除——防止 V3 幽灵数据残留（酒馆优先读 ccv3，残留会导致修改不生效）
    if (type === 'tEXt' || type === 'iTXt') {
      const nullPos = data.indexOf(0);
      if (nullPos > 0) {
        const keyword = data.subarray(0, nullPos).toString('latin1');
        if (keyword === 'chara' || keyword === 'ccv3') {
          if (!found) {
            chunks.push({
              type: 'tEXt',
              data: Buffer.concat([
                Buffer.from(keyword, 'latin1'),
                Buffer.from([0]),
                Buffer.from(base64, 'latin1')
              ])
            });
            found = true;
          }
          // 无论是否作为替换目标，旧的 chara/ccv3 块都不再保留（大扫除）
          offset += 12 + length;
          continue;
        }
      }
    }
    chunks.push({ type, data });
    offset += 12 + length;
  }

  if (!found) return null; // 未找到角色卡数据块，无法写入

  // ✅ [补丁] IEND 兜底：确保重建产物以标准 IEND 块收尾。
  // 源文件异常/尾部截断时（while 越界 break 丢 IEND），强制补一个空 IEND，
  // 杜绝 Windows 高频原位覆盖后产出无 IEND 的残缺 PNG（部分看图器会拒绝打开）
  if (chunks.length === 0 || chunks[chunks.length - 1].type !== 'IEND') {
    chunks.push({ type: 'IEND', data: Buffer.alloc(0) });
  }

  // 重建 PNG 文件（重新计算每个块的 CRC）
  const parts = [sig];
  for (const chunk of chunks) {
    const typeBuf = Buffer.from(chunk.type, 'latin1');
    const lengthBuf = Buffer.alloc(4);
    lengthBuf.writeUInt32BE(chunk.data.length);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, chunk.data])));
    parts.push(lengthBuf, typeBuf, chunk.data, crcBuf);
  }
  return Buffer.concat(parts);
}

// ================= [ 换卡图：内嵌数据 + 校验校准 ] =================
// PNG 协议关键字常量（避免魔法字符串散落）
const CHUNK_TEXt = 'tEXt';
const CHUNK_iTXt = 'iTXt';
const CHUNK_IHDR = 'IHDR';
const CHUNK_IEND = 'IEND';
const CHARA_KEYWORDS = ['chara', 'ccv3'];

// 构建单个 PNG 块（length + type + data + CRC32）
function buildPngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'latin1');
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
}

// 判断某块是否为 chara/ccv3 文本数据块
function isCharaChunk(type, data) {
  if (type !== CHUNK_TEXt && type !== CHUNK_iTXt) return false;
  const nullPos = data.indexOf(0);
  if (nullPos <= 0) return false;
  const kw = data.subarray(0, nullPos).toString('latin1');
  return CHARA_KEYWORDS.includes(kw);
}

// 判断是否为 PNG（文件头签名）
function isPNGBuffer(buf) {
  return !!(buf && buf.length >= 8 && buf.readUInt32BE(0) === 0x89504E47);
}

// 将角色卡 JSON 内嵌为 PNG 的 chara 块（插入 IHDR 之后；清理旧 chara/ccv3，避免幽灵数据残留）
// 🧹 落盘前统一剥离前端内部字段（uid / _collapsed / 库项元数据）—— 与 file:saveCard 的
//    PNG 分支同一套规则（main/cardFieldSanitizer.js）。换卡图（card:replaceImage）是第 5 条
//    写盘路径：前面若用「从世界书库导入词条」给卡内世界书写过 uid/_collapsed，
//    漏了这里就会把它们一起嵌进新 PNG（DF-14 的漏网路径）。
function embedCardJSONIntoPNG(pngBuf, cardJson) {
  if (!isPNGBuffer(pngBuf)) return null;

  const base64 = Buffer.from(JSON.stringify(stripInternalFields(cardJson)), 'utf-8').toString('base64');
  const chunkData = Buffer.concat([
    Buffer.from('chara', 'latin1'),
    Buffer.from([0]),
    Buffer.from(base64, 'latin1')
  ]);

  const sig = pngBuf.subarray(0, 8);
  const chunks = [];
  let offset = 8;
  while (offset + 12 <= pngBuf.length) {
    const length = pngBuf.readUInt32BE(offset);
    if (offset + 12 + length > pngBuf.length) break;
    const type = pngBuf.subarray(offset + 4, offset + 8).toString('latin1');
    const data = pngBuf.subarray(offset + 8, offset + 8 + length);
    chunks.push({ type, data });
    offset += 12 + length;
  }

  // 去掉旧 chara/ccv3
  const cleaned = chunks.filter(c => !isCharaChunk(c.type, c.data));

  // 插到 IHDR 之后、IDAT 之前（标准位置）
  const ihdrIdx = cleaned.findIndex(c => c.type === CHUNK_IHDR);
  const insertAt = ihdrIdx === -1 ? 0 : ihdrIdx + 1;
  cleaned.splice(insertAt, 0, { type: CHUNK_TEXt, data: chunkData });

  // IEND 兜底
  const last = cleaned[cleaned.length - 1];
  if (!last || last.type !== CHUNK_IEND) cleaned.push({ type: CHUNK_IEND, data: Buffer.alloc(0) });

  const parts = [sig];
  for (const c of cleaned) parts.push(buildPngChunk(c.type, c.data));
  return Buffer.concat(parts);
}

// 自动校准：V1/V2/V3 统一补齐为合法 V2 结构，并清洗空标签
// （注：与前端 cardLoader.js 的 normalizeCardData 思路一致，但本文件为 Node/CJS 环境，
//   无法直接复用浏览器 ESM 模块，故保留独立实现并保持口径一致）
function calibrateCardData(raw) {
  // 🔧 纯函数化：深拷贝后再校准。附带修复隐性 BUG——旧实现原地修改 raw，
  // 导致 validateCardPNG 中 calibrated 与 card 是同一对象，
  // JSON.stringify 比较恒等 →「结构已自动校准」警告永远不触发（死代码）
  let card = (raw && typeof raw === 'object' && !Array.isArray(raw))
    ? structuredClone(raw)
    : {};

  if (!card.spec && card.data && typeof card.data === 'object') {
    card.spec = 'chara_card_v2';
    card.spec_version = '2.0';
  } else if (!card.spec && !card.data) {
    card = { spec: 'chara_card_v2', spec_version: '2.0', data: { ...card } };
  }

  if (card.data && typeof card.data === 'object') {
    card.data.tags = Array.isArray(card.data.tags)
      ? Array.from(new Set(card.data.tags.filter(t => typeof t === 'string' && t.trim() !== '').map(t => t.trim())))
      : [];
    card.data.alternate_greetings = Array.isArray(card.data.alternate_greetings)
      ? card.data.alternate_greetings
      : [];
    card.data.extensions = (card.data.extensions && typeof card.data.extensions === 'object')
      ? card.data.extensions
      : {};
  }
  return card;
}

// 提取角色名
function getCardName(card) {
  return String((card && card.data && card.data.name) || (card && card.name) || '').trim();
}

// 校验生成后的 PNG：结构合法 + 内嵌数据可回读
function validateCardPNG(pngBuf) {
  const report = { ok: false, errors: [], warnings: [] };
  if (!isPNGBuffer(pngBuf)) { report.errors.push('不是有效的 PNG 图片'); return report; }

  let card = null;
  try { card = readTavernPNGChunk(pngBuf); } catch (e) { card = null; }
  if (!card) { report.errors.push('内嵌角色卡数据(chara/ccv3)缺失或无法解析'); return report; }

  if (!getCardName(card)) report.warnings.push('角色缺少 name');

  const calibrated = calibrateCardData(card);
  const changed = JSON.stringify(calibrated) !== JSON.stringify(card);
  if (changed) report.warnings.push('结构已自动校准（补齐 spec/data 及缺失数组字段、清洗空标签）');

  report.ok = report.errors.length === 0;
  report.card = calibrated;
  report.calibrated = changed;
  return report;
}

// 读取 PNG 内嵌 chara/ccv3 数据块的 JSON（扫描阶段调用，避免整图跨 IPC 搬运）
// 与 writeTavernPNGChunk 对称；buffer 可为文件头截断段（chara 块位于 IHDR 之后、IDAT 之前）
// 注：按 tEXt（keyword\0 + Base64）标准结构提取；异常 iTXt/损坏块返回 null，由前端回退完整 readBuffer 解析，绝不漏卡
function readTavernPNGChunk(buffer) {
  if (!buffer || buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504E47) return null;
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    if (offset + 12 + length > buffer.length) break; // 越界/截断保护
    const type = buffer.subarray(offset + 4, offset + 8).toString('latin1');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'tEXt' || type === 'iTXt') {
      const nullPos = data.indexOf(0);
      if (nullPos > 0) {
        const keyword = data.subarray(0, nullPos).toString('latin1');
        if (keyword === 'chara' || keyword === 'ccv3') {
          const raw = data.subarray(nullPos + 1); // 跳过 keyword\0
          const base64Str = raw.toString('latin1').replace(/\0/g, '');
          try {
            return JSON.parse(Buffer.from(base64Str, 'base64').toString('utf-8'));
          } catch (e) {
            // 🔧 v1.8.5 修复：单块解析失败不再整体放弃 —— 部分卡含多个 chara/ccv3 块
            // （写入方追加写），首块损坏/非 JSON 时继续扫后续块，能救回真卡
            continue;
          }
        }
      }
    }
    offset += 12 + length;
  }
  return null;
}

// 🛡️ PK-32（2026-09-25）：保存闸门 `checkBodyDegrade` 已抽到 `main/cardBodyGuard.js`
//    （配置在文件顶部 require）——本处只留调用点，见 `file:saveCard` 各分支。

// 系统级应用数据目录（用于保存配置，不会随项目丢失）
const configPath = path.join(app.getPath('userData'), 'tavern_manager_config.json');

// 【统一持久化中枢】app_config.json 作为全软件 UI/全局状态的唯一权威物理文件。
// 原子写入：先写临时文件再 rename，防止写入中途崩溃导致配置损坏/丢失。
const APP_CONFIG_PATH = path.join(app.getPath('userData'), 'app_config.json');

// 【测卡数据独立落盘】会话 / 变量树 / 聊天设置的持久化载体。
// ⚠️ 刻意独立于 app_config.json：后者是「整份全量替换」语义（渲染层 useConfigPersistence
//    全量生成 payload 后原子覆盖），若把聊天记录混进去，任何部分写入都会被下一次
//    syncConfigToDisk 覆盖，且反过来会覆盖掉别人的字段。独立文件互不干扰。
const CHAT_STORE_PATH = path.join(app.getPath('userData'), 'chat_store.json');
// 🧠 【长期记忆独立落盘】测卡长期记忆（L1 消息 / L2 摘要 / L3 事实）。
//    移动版走 Android 原生 MemoryPlugin（SQLite），桌面版用单文件 JSON + 原子写补齐同套契约，
//    存储层与单测见 main/memoryStore.js、test/memoryStore.test.mjs。
const MEMORY_STORE_PATH = path.join(app.getPath('userData'), 'memory_store.json');

// 原子写 JSON 配置文件（写临时文件 + rename 原子替换，绝不在原文件上直接覆盖）
// 🚀 v1.8.5 性能修复：同步 writeFileSync/renameSync 改 fs/promises 异步版 ——
//    旧版每次配置落盘（sys:saveConfig 高频触发）都阻塞主进程事件循环，
//    cardOverlays 随库规模膨胀到几 MB 时，写盘期间窗口直接冻结。
// 🚀 v1.8.5 并发修复：tmp 文件名加 pid+序号唯一化 —— 异步化后高频/并发调用
//    （如连续切换快照开关）会共用同一 `.tmp` 路径互相覆盖/撞 ENOENT。
// 🔧 2026-08-29 修复：writeFile 或 rename 中途失败/进程退出会遗留 `.tmp` 垃圾
//    （实测 userData 积攒 95 个 app_config/snapshot_config 的 .tmp），
//    catch 精确清理本次 tmp，并在启动时统一清扫历史残留（见 cleanupStaleConfigTmp）。
let atomicTmpSeq = 0;
async function atomicWriteJson(filePath, data) {
  const tmpPath = `${filePath}.${process.pid}.${++atomicTmpSeq}.tmp`;
  try {
    await fsp.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
    // 🔧 EPERM 重试（2026-08-29）：360 主动防御（ZhuDongFangYu 内核驱动）会瞬时拦截 rename
    //    （EPERM），实测多为瞬时 → 短间隔重试 3 次基本可成功；仍失败再抛错走 tmp 清理。
    let renamed = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await fsp.rename(tmpPath, filePath);
        renamed = true;
        break;
      } catch (e) {
        if (attempt < 2 && (e.code === 'EPERM' || e.code === 'EACCES')) {
          await new Promise(r => setTimeout(r, 200 * (attempt + 1))); // 200ms / 400ms 退避
          continue;
        }
        throw e;
      }
    }
    if (!renamed) throw new Error('rename 失败（多次重试后仍被拦截）');
  } catch (e) {
    // 本次写入失败：清理遗留 tmp，绝不误删他人 tmp（tmp 文件名含 pid 唯一化，安全）
    await fsp.unlink(tmpPath).catch(() => { });
    throw e;
  }
}
// 🔧 启动时清扫配置原子写的历史 .tmp 残留（写盘中途崩溃/被杀遗留的孤儿文件）
// 🧹 F1（2026-11-29）：规则与实现在 main/configMaintenance.js —— 旧版正则只覆盖 3 类配置，
//    漏了 chat_store / memory_store，导致 userData 积了 28 个 / 21.83 MB 的 chat_store tmp。
//    现按「文件名在白名单内 + mtime 超过 1 小时」清扫（避开第二个实例正在写的文件）。
function cleanupStaleConfigTmp() {
  removeStaleConfigTmp(app.getPath('userData'))
    .then((r) => {
      if (r && r.removed && r.removed.length) {
        console.log(`[配置维护] 已清理 ${r.removed.length} 个原子写残留 tmp`, r.removed.slice(0, 5));
      }
    })
    .catch(() => { /* 清理失败静默忽略，不影响启动 */ });
}
cleanupStaleConfigTmp();

// 🛑 手动中断（2026-10-03 用户要求）：打标「⏸ 暂停」要**立即**掐掉在途请求，
//    否则用户得等 120s 超时才有反应（体验=暂停失效）。
//    只登记走 chat 通道的请求（导入 URL 等其它 fetch 不受影响）。
const _chatAborters = new Set();
function abortAllChatRequests(reason = '用户中断') {
  let n = 0;
  for (const c of Array.from(_chatAborters)) {
    try { c.abort(new Error(reason)); n++; } catch (e) { /* 忽略 */ }
  }
  _chatAborters.clear();
  return n;
}

// 🔁 通用退避重试（代码审查修复 8）：仅对 5xx / 网络错误重试，业务错误（4xx）立即返回
async function fetchWithRetry(url, options, retries = 2, backoffMs = 800) {
  const REQUEST_TIMEOUT_MS = 120000; // ⏱️ 上游黑洞保护：120s 无响应即中止
  //    （AI 分类/翻译/打标共用本通道：中转挂起不返回时若无超时 → 渲染端 await 永久 pending，
  //    表现为"点了没反应"只转圈。加超时后明确报错，不再无限挂起）
  let lastError;
  for (let i = 0; i <= retries; i++) {
      let __ctrl = null;   // 🛑 提升：catch 里要用 signal.reason 判「用户中断」
    try {
      // 🛑 可中断：chat 通道登记 AbortController（用户点「⏸ 暂停」→ chat:abort 立即掐断，不等 120s）
      __ctrl = (options && options.__chat === true) ? new AbortController() : null;
      let __timer = null;
      if (__ctrl) { _chatAborters.add(__ctrl); __timer = setTimeout(() => { try { __ctrl.abort(new Error('请求超时（120 秒无响应）')); } catch (e) { /* 忽略 */ } }, REQUEST_TIMEOUT_MS); }
      const __opts = { ...options }; delete __opts.__chat;
      if (__ctrl) __opts.signal = __ctrl.signal;
      else __opts.signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      let res;
      try {
        res = await fetch(url, __opts);
      } finally {
        if (__timer) clearTimeout(__timer);
        if (__ctrl) _chatAborters.delete(__ctrl);
      }
      if (res.ok || res.status < 500) return res; // 仅对 5xx / 网络错误重试
      lastError = new Error(`HTTP ${res.status}`);
    } catch (e) {
      // 🛑 用户中断判定：Node fetch abort 的 e.message 是 'This operation was aborted'，
      //    我们自己传的原因在 e.cause 或 __ctrl.signal.reason 里 ⇒ 命中就直接抛「已中断」且**不重试**
      const __why = String((e && e.cause && (e.cause.message || e.cause)) || (e && e.message) || '')
        + ' ' + String((__ctrl && __ctrl.signal && __ctrl.signal.reason && (__ctrl.signal.reason.message || __ctrl.signal.reason)) || '');
      if (/用户中断/.test(__why)) throw new Error('已中断（用户暂停）');
      lastError = (e && (e.name === 'TimeoutError' || e.name === 'AbortError'))
        ? new Error(/用户中断/.test((e && e.message) || '') ? '已中断（用户暂停）' : '请求超时（120 秒无响应），请检查网络或中转服务是否可用')
        : e;
      if (/已中断（用户暂停）/.test((lastError && lastError.message) || '')) throw lastError;   // 🛑 手动中断不重试
    }
    if (i < retries) {
      await new Promise(r => setTimeout(r, backoffMs * (i + 1)));
    }
  }
  throw lastError;
}

// ================= [ 📸 快照配置持久化：跨重启记住「是否启用自动快照」 ] =================
// app_config.json 的 ui.snapshotConfig 是权威源（前端恢复后经 IPC 同步覆盖）；
// 此处单独落盘作为主进程启动早期兜底，双源在正常流程下保持一致。
const SNAPSHOT_CONFIG_PATH = path.join(app.getPath('userData'), 'snapshot_config.json');

function loadSnapshotConfig() {
  try {
    if (fs.existsSync(SNAPSHOT_CONFIG_PATH)) {
      const saved = JSON.parse(fs.readFileSync(SNAPSHOT_CONFIG_PATH, 'utf-8'));
      if (saved && typeof saved === 'object') {
        if (typeof saved.enabled === 'boolean') snapshotConfig.enabled = saved.enabled;
        const interval = Number(saved.intervalMinutes);
        if (!Number.isNaN(interval) && interval >= 0) snapshotConfig.intervalMinutes = interval;
        const max = Number(saved.maxSnapshots);
        if (!Number.isNaN(max) && max >= 0) snapshotConfig.maxSnapshots = max;
      }
    }
  } catch (e) { /* 读取失败时保留默认值 */ }
}

async function saveSnapshotConfig() {
  try {
    await atomicWriteJson(SNAPSHOT_CONFIG_PATH, snapshotConfig);
  } catch (e) { console.error('快照配置写盘失败:', e); }
}

// 启动即加载，确保主进程从第一刻起就记住用户「关闭自动快照」的选择（前端 IPC 同步前兜底）
loadSnapshotConfig();

// ================= 路径安全白名单 =================
// 所有涉及任意 filePath 的 IPC handler 必须先过 isPathAllowed 校验，
// 防止渲染层被注入脚本后越权读写/删除白名单外的任意本地文件。
// 安全根目录集合：用户已选定的卡片库 + 世界书目录 + 酒馆根 + 全盘扫描过的根 + userData
const allowedRoots = new Set();
function addAllowedRoot(p) {
  try { if (p && typeof p === 'string') allowedRoots.add(path.resolve(p)); } catch (e) { /* 忽略非法路径 */ }
}
// 🔧 会话级临时授权回收：盘符/图片目录等一次性授权用后即删，防白名单长期扩权
function removeAllowedRoot(p) {
  try { if (p && typeof p === 'string') allowedRoots.delete(path.resolve(p)); } catch (e) { /* 忽略非法路径 */ }
}
// 🔧 路径包含判断（v1.8.5 修复）：child 是否位于 root 目录树内。
//    旧写法 `child.startsWith(root + path.sep)` 在「库根 = 盘符根」（如 D:\）时失效：
//    path.resolve('D:\\') 返回 'D:\\'（已以分隔符结尾），再拼 path.sep 得 'D:\\\\' 双分隔符，
//    正常子路径 D:\foo\card.png 永远匹配不上 → 盘符根库全库 403（缩略图/读写/删除全部被拒）。
function isPathUnder(child, root) {
  if (!child || !root) return false;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return child === root || child.startsWith(prefix);
}
function isPathAllowed(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  let resolved;
  try {
    resolved = path.resolve(filePath);
  } catch (e) {
    return false;
  }
  // userData（配置/备份/回收站）总允许
  try {
    const ud = path.resolve(app.getPath('userData'));
    if (isPathUnder(resolved, ud)) return true;
  } catch (e) { /* 忽略 */ }
  for (const root of allowedRoots) {
    if (isPathUnder(resolved, root)) return true;
  }
  return false;
}
// 给渲染进程一个统一的拒绝返回体，方便前端识别
function forbidden() {  return { success: false, error: '路径越界，操作被拒绝' };
}

// ♻️ P5：回收站清单路径（记录「原路径 ↔ 回收站文件」，撤销靠它精确还原）
function trashManifestPath() {
  try { return path.join(app.getPath('userData'), 'trash_manifest.json'); } catch (e) { return ''; }
}

// ================= Vite 构建双模式 =================// 开发模式：VITE_DEV_SERVER_URL 指向 Vite Dev Server（支持热更新）
// 生产模式：app:// 协议加载 web/ 目录下的 Vite 构建产物
const isDev = !!process.env.VITE_DEV_SERVER_URL;
const appRoot = isDev ? __dirname : path.join(__dirname, 'web');

// 将自定义协议注册为特权协议（必须在 app ready 之前调用）
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    // standard + secure：使 app:// 形成可持久化的 origin（否则 localStorage 每次重启丢失），
    // 并保持安全上下文以使用 localStorage 等 Web API
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  },
  {
    scheme: 'local-file',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
  },
  {
    // 🎬 重型卡·本地目录模式：每卡一个 host，根目录由 heavyCardLocalRoots 限定
    scheme: 'heavycard-local',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
  }
]);

/** 🎬 本地目录模式：cardId -> 本地根目录（进程内登记，重启后由卡清单重建） */
const heavyCardLocalRoots = new Map();
/**
 * 🎬 把 `heavycard-local` 协议绑到指定 session 的函数（由 registerAppProtocol 赋值）。
 * ⚠️ 重型卡每个都用独立 partition session，只绑 defaultSession 会让卡内请求 100% ERR_FAILED。
 */
let heavyCardProtocolBinder = null;

// 🧩 插件「效果」页预览内存存储：渲染进程生成完整预览 HTML（含内联宿主桩脚本），
// 通过 IPC 存入主进程内存，再由 app:// 协议独立 URL 提供给 iframe 加载。
// 原因：预览依赖大量内联 <script>（jquery/lodash/handlebars/showdown/dompurify + 用户脚本），
// 而生产模式 CSP `script-src 'self' app:` 不含 unsafe-inline，srcdoc/data:/blob: iframe 会继承父页
// CSP 导致内联脚本被全部拦截；独立 app:// 文档拥有自己的响应头（跳过 CSP 注入）即可正常运行。
const previewStore = new Map(); // id -> { html, ts, rootDir }
let previewSeq = 0;
const PREVIEW_PATH_PREFIX = '/__jsk_preview__/';
// 🗂️ 插件资源代理前缀（2026-10-25 方案 A）：
//    预览页以 app:// 加载，插件里的相对资源（./img/x.png、./style.css、logo.svg…）
//    会被解析成 `app://index.html/img/x.png` ⇒ 落到应用根目录 ⇒ 404（用户实测「资源加载不出来」）。
//    约定：预览 HTML 内部把相对路径改写成 `app://index.html/__jsk_plugin_res__/<相对路径>`，
//    由下面的协议分支按「本次预览登记的插件根目录」读盘，做到一插件一沙箱。
const PLUGIN_RES_PATH_PREFIX = '/__jsk_plugin_res__/';

/** 存入预览 HTML，返回唯一 id
 * @param {string} html 完整预览 HTML
 * @param {string} [rootDir] 插件根目录（用于相对资源代理；扩展工程传目录，散装脚本传所在目录）
 * @param {string} [reuseId] 复用已分配的 id（渲染层需要「先拿 id 再生成 HTML」，以便把相对路径
 *        改写成带 id 的代理 URL）；传入时覆盖同 id 内容，不新建条目。
 */
function setPluginPreview(html, rootDir, reuseId) {
  const id = reuseId || (String(++previewSeq) + '-' + crypto.randomBytes(4).toString('hex'));
  previewStore.set(id, { html, ts: Date.now(), rootDir: (typeof rootDir === 'string' && rootDir) ? path.resolve(rootDir) : '' });
  // 最多保留 32 份，超限清最旧（防内存泄漏）
  if (previewStore.size > 32) {
    const oldest = [...previewStore.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
    if (oldest) previewStore.delete(oldest[0]);
  }
  return id;
}

// 🧩 聊天 HTML 段（状态栏界面等）：与插件预览**同因**——生产 CSP 只放行 `'self' app:`，
//    `srcdoc` iframe 会继承父页 CSP，界面里的内联 `<script>`（JS-Slash-Runner 状态栏正是
//    webpack SPA 模板）会被全部拦截 → 状态栏根本渲染不出来。
//    改为主进程内存 store + `app://` 独立 URL（该路由跳过 CSP 注入），内联脚本即可执行。
//    与预览分开一份 store，避免聊天里大量段把正在看的插件预览挤掉。
const segStore = new Map(); // id -> { html, ts }
let segSeq = 0;
const SEG_PATH_PREFIX = '/__jsk_seg__/';
function setChatHtmlSegment(html) {
  const id = String(++segSeq) + '-' + crypto.randomBytes(4).toString('hex');
  segStore.set(id, { html, ts: Date.now() });
  if (segStore.size > 60) {
    const oldest = [...segStore.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
    if (oldest) segStore.delete(oldest[0]);
  }
  return id;
}

/**
 * 🧩 生成「未知 JS 资源」的兜底桩模块。
 *
 * 场景：插件 bundle 里写了 `import {...} from '../../../../../script.js'` 这类
 *      **向上跨出插件目录**的相对路径（指向酒馆 public/）。预览环境里没有这些文件，
 *      若返回 404，浏览器会让整个模块图加载失败，且报错只指向入口文件，
 *      完全看不出真正缺的是哪个子依赖（真实案例：Cosmos Vision）。
 *
 * 做法：返回一个 ESM 模块，导出一批「万能占位」：
 *   · default 是一个 Proxy，任意属性访问都返回可调用占位
 *   · 常见酒馆 API 的具名导出（script.js / utils.js / openai.js / tokenizers.js）
 * 这样模块图能完整解析，插件得以继续初始化到「渲染界面」这一步。
 *
 * @param {string} pathname 请求路径（仅用于注释，便于排查）
 * @returns {string} ESM 源码
 */
function buildUnknownJsStub(pathname) {
  return `// [jsk] 未知宿主资源兜底桩: ${String(pathname || '').replace(/[\r\n*]/g, '')}
const noop = function(){ return undefined; };
const asyncNoop = function(){ return Promise.resolve(); };
function makeAny(){
  return new Proxy(function(){ return undefined; }, {
    get: function(t, p){
      if (p === Symbol.toStringTag) return 'Module';
      if (p === 'then') return undefined;            // 避免被当作 thenable
      if (p === 'default') return t;
      if (p === 'prototype') return {};
      if (p === 'name' || p === 'length') return undefined;
      if (!(p in t)) t[p] = makeAny();
      return t[p];
    },
    apply: function(){ return undefined; },
    construct: function(){ return makeAny(); },
  });
}
const any = makeAny();
const $ = (typeof window !== 'undefined' && window.$) || any;
const jQuery = (typeof window !== 'undefined' && (window.jQuery || window.$)) || any;
const extension_settings = (typeof window !== 'undefined' && window.extension_settings) || {};
const eventSource = (typeof window !== 'undefined' && window.eventSource) || { on: noop, off: noop, once: noop, emit: asyncNoop, emitAndWait: asyncNoop, removeListener: noop, makeLast: noop, makeFirst: noop };
const event_types = (typeof window !== 'undefined' && (window.tavern_events || window.event_types)) || {};
const eventTypes = event_types;
const chat = (typeof window !== 'undefined' && window.chat) || [];
const characters = (typeof window !== 'undefined' && window.characters) || [];
const chat_metadata = (typeof window !== 'undefined' && window.chat_metadata) || {};
const this_chid = (typeof window !== 'undefined' && window.this_chid) || 0;
const name1 = 'User';
const name2 = '角色';
const online_status = 'auto';
const max_context = 8192;
const main_api = 'openai';
const SlashCommandParser = (typeof window !== 'undefined' && window.SlashCommandParser) || any;
const SlashCommand = (typeof window !== 'undefined' && window.SlashCommand) || any;
const SlashCommandArgument = (typeof window !== 'undefined' && window.SlashCommandArgument) || any;
const SlashCommandNamedArgument = (typeof window !== 'undefined' && window.SlashCommandNamedArgument) || any;
const ARGUMENT_TYPE = (typeof window !== 'undefined' && window.ARGUMENT_TYPE) || {
  STRING: 'string', NUMBER: 'number', BOOLEAN: 'boolean', VARIABLE_NAME: 'variable', RANGE: 'range',
  LIST: 'list', CLOSURE: 'closure', SUBCOMMAND: 'subcommand',
};
const slash_commands = (typeof window !== 'undefined' && window.slash_commands) || [];
const getContext = (typeof window !== 'undefined' && window.getContext) || function(){ return any; };
const getRequestHeaders = function(){ return { 'Content-Type': 'application/json', 'X-CSRF-TOKEN': '' }; };
const saveSettingsDebounced = (typeof window !== 'undefined' && window.saveSettingsDebounced) || noop;
const saveMetadataDebounced = noop;
const getCurrentChatId = function(){ return 'demo'; };
const uuidv4 = function(){
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c){
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};
const getTokenCountAsync = asyncNoop;
const getTextTokens = function(){ return []; };
const tokenizers = {};
const proxies = {};
const updateMessageBlock = noop;
const messageFormatting = function(x){ return x; };
const substituteParams = function(x){ return x; };
const substituteParamsExtended = asyncNoop;
const addOneMessage = noop;
const setExtensionPrompt = noop;
const extension_prompts = {};
const executeSlashCommandsWithOptions = asyncNoop;
const registerSlashCommand = noop;
const isMobile = function(){ return false; };
const shouldSendOnEnter = function(){ return true; };
const callPopup = asyncNoop;
const toastr = (typeof window !== 'undefined' && window.toastr) || { info: noop, success: noop, warning: noop, error: noop };
const DOMPurify = (typeof window !== 'undefined' && window.DOMPurify) || { sanitize: function(s){ return s; } };
const lodash = (typeof window !== 'undefined' && window._) || any;
const _ = lodash;
const moment = (typeof window !== 'undefined' && window.moment) || (function(){ return { format: function(){ return ''; } }; });
const Handlebars = (typeof window !== 'undefined' && window.Handlebars) || { compile: function(){ return function(){ return ''; }; }, registerHelper: noop };
const showdown = (typeof window !== 'undefined' && window.showdown) || { Converter: function(){ this.makeHtml = function(s){ return s; }; } };
const yaml = (typeof window !== 'undefined' && window.yaml) || { parse: function(){ return {}; }, stringify: function(){ return ''; } };
const zod = (typeof window !== 'undefined' && window.zod) || any;
// jszip 之类的库：给一个最小可用实现（打包/解包在预览里用不到）
const JSZip = (typeof window !== 'undefined' && window.JSZip) || function(){ return { file: noop, folder: noop, generateAsync: asyncNoop, loadAsync: asyncNoop }; };

const __all = {
  $, jQuery: $, extension_settings, eventSource, event_types, eventTypes, chat, characters,
  chat_metadata, this_chid, name1, name2, online_status, max_context, main_api,
  SlashCommandParser, SlashCommand, SlashCommandArgument, SlashCommandNamedArgument,
  ARGUMENT_TYPE, slash_commands, getContext, getRequestHeaders, saveSettingsDebounced,
  saveMetadataDebounced, getCurrentChatId, uuidv4, getTokenCountAsync, getTextTokens,
  tokenizers, proxies, updateMessageBlock, messageFormatting, substituteParams,
  substituteParamsExtended, addOneMessage, setExtensionPrompt, extension_prompts,
  executeSlashCommandsWithOptions, registerSlashCommand, isMobile, shouldSendOnEnter,
  callPopup, toastr, DOMPurify, lodash, _, moment, Handlebars, showdown, yaml, zod, JSZip,
};

export default (typeof window !== 'undefined' && window.__jskModuleExports) || any;

export {
  $, jQuery, extension_settings, eventSource, event_types, eventTypes, chat, characters,
  chat_metadata, this_chid, name1, name2, online_status, max_context, main_api,
  SlashCommandParser, SlashCommand, SlashCommandArgument, SlashCommandNamedArgument,
  ARGUMENT_TYPE, slash_commands, getContext, getRequestHeaders, saveSettingsDebounced,
  saveMetadataDebounced, getCurrentChatId, uuidv4, getTokenCountAsync, getTextTokens,
  tokenizers, proxies, updateMessageBlock, messageFormatting, substituteParams,
  substituteParamsExtended, addOneMessage, setExtensionPrompt, extension_prompts,
  executeSlashCommandsWithOptions, registerSlashCommand, isMobile, shouldSendOnEnter,
  callPopup, toastr, DOMPurify, lodash, _, moment, Handlebars, showdown, yaml, zod, JSZip,
};
`;
}



/**
 * 注册自定义协议
 * - app://        -> 项目根目录下的文件（页面、JS、CSS） + 内存中的插件预览页
 * - local-file:// -> 磁盘上的任意本地文件（仅用于展示本地立绘图片）
 */
function registerAppProtocol() {
  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    // 🧩 聊天界面段（状态栏界面等）：同一套内存路由，不落盘
    if (url.pathname.startsWith(SEG_PATH_PREFIX)) {
      const id = url.pathname.slice(SEG_PATH_PREFIX.length).replace(/\.html$/, '');
      const entry = segStore.get(id);
      if (!entry) return new Response('Not Found', { status: 404 });
      return new Response(entry.html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    // 🧩 插件预览页：命中内存路由直接返回，不落盘、不受路径越界校验限制
    if (url.pathname.startsWith(PREVIEW_PATH_PREFIX)) {
      const id = url.pathname.slice(PREVIEW_PATH_PREFIX.length).replace(/\.html$/, '');
      const entry = previewStore.get(id);
      if (!entry) return new Response('Not Found', { status: 404 });
      return new Response(entry.html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    // 🗂️ 插件资源代理（2026-10-25）：`.../__jsk_plugin_res__/<previewId>/<相对路径>`
    //    解决「资源加载不出来」：插件 html/css 里的相对路径由预览侧改写成带 previewId 的绝对路径，
    //    这里按该 previewId 登记的 rootDir 读盘（限定在 rootDir 内，防穿越）。
    if (url.pathname.startsWith(PLUGIN_RES_PATH_PREFIX)) {
      const rest = url.pathname.slice(PLUGIN_RES_PATH_PREFIX.length);
      const slash = rest.indexOf('/');
      if (slash <= 0) return new Response('Not Found', { status: 404 });
      const id = rest.slice(0, slash);
      const rel = decodeURIComponent(rest.slice(slash + 1));
      const entry = previewStore.get(id);
      if (!entry || !entry.rootDir) return new Response('Not Found', { status: 404 });

      // 🧩 宿主桩模块（importmap 里 'jquery' / '/script.js' 等裸说明符的目标）。
      //    importmap 必须指向真实可取的 URL，否则整个模块图加载失败。
      //    这里返回一个 ESM 模块，把导出指向预览页里已铺好的 window.__jskModuleExports。
      if (rel === '__jsk_host_stub__.js') {
        const stubJs = [
          '// 宿主 API 桩模块：把裸说明符 import 映射到预览页已注册的万能命名空间',
          'const ns = (typeof window !== "undefined" && window.__jskModuleExports) || {};',
          'export default ns;',
          // 常见命名导出（按需取；不存在的返回 noop）
          'export const getContext = (ns && ns.getContext) || (() => ({}));',
          'export const extension_settings = (typeof window !== "undefined" && window.extension_settings) || {};',
          'export const eventSource = (typeof window !== "undefined" && window.eventSource) || { on(){}, emit(){ return Promise.resolve(); } };',
          'export const event_types = (typeof window !== "undefined" && window.event_types) || {};',
          'export const eventTypes = event_types;',
          'export const saveSettingsDebounced = (typeof window !== "undefined" && window.saveSettingsDebounced) || (() => {});',
          'export const getRequestHeaders = (typeof window !== "undefined" && window.getRequestHeaders) || (() => ({}));',
          'export const chat = (typeof window !== "undefined" && window.chat) || [];',
          'export const characters = (typeof window !== "undefined" && window.characters) || [];',
          'export const this_chid = (typeof window !== "undefined" && window.this_chid) ?? 0;',
          'export const SlashCommand = (typeof window !== "undefined" && window.SlashCommand) || undefined;',
          'export const SlashCommandParser = (typeof window !== "undefined" && window.SlashCommandParser) || undefined;',
          'export const SlashCommandArgument = (typeof window !== "undefined" && window.SlashCommandArgument) || undefined;',
          'export const SlashCommandNamedArgument = (typeof window !== "undefined" && window.SlashCommandNamedArgument) || undefined;',
          'export const ARGUMENT_TYPE = (typeof window !== "undefined" && window.ARGUMENT_TYPE) || undefined;',
          'export const toastr = (typeof window !== "undefined" && window.toastr) || { error(){}, success(){}, warning(){}, info(){} };',
          'export const $ = (typeof window !== "undefined" && window.$) || function(){ return {}; };',
          'export const jQuery = $;',
          'export const DOMPurify = (typeof window !== "undefined" && window.DOMPurify) || { sanitize: (s) => s };',
          'export const lodash = (typeof window !== "undefined" && window._) || {};',
          'export const _ = lodash;',
          'export const moment = (typeof window !== "undefined" && window.moment) || (() => ({ format: () => "" }));',
          'export const Handlebars = (typeof window !== "undefined" && window.Handlebars) || { compile: () => () => "" };',
          'export const showdown = (typeof window !== "undefined" && window.showdown) || { Converter: class { makeHtml(s){ return s; } } };',
          'export const yaml = (typeof window !== "undefined" && window.yaml) || { parse: () => ({}), stringify: () => "" };',
          'export const zod = (typeof window !== "undefined" && window.zod) || {};',
        ].join('\n');
        return new Response(stubJs, {
          headers: {
            'content-type': 'text/javascript; charset=utf-8',
            'access-control-allow-origin': '*',
            'cache-control': 'no-cache',
          },
        });
      }

      const resolvedRes = path.normalize(path.join(entry.rootDir, rel));
      const resPrefix = entry.rootDir + path.sep;
      if (resolvedRes !== entry.rootDir && !resolvedRes.startsWith(resPrefix)) {
        return new Response('Forbidden', { status: 403 });
      }
      try {
        const buf = fs.readFileSync(resolvedRes);
        const rExt = path.extname(resolvedRes).toLowerCase();
        const rMime = ({
          '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
          '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
          '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
          '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
          '.ico': 'image/x-icon',
          '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
          '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
          '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain; charset=utf-8'
        })[rExt] || 'application/octet-stream';
        return new Response(buf, {
          headers: { 'content-type': rMime, 'access-control-allow-origin': '*', 'cache-control': 'no-cache' }
        });
      } catch (e) {
        // 🧩 插件「向上越界」import 的兜底（真实案例：Cosmos Vision）
        //    dist/index.js 里写的是
        //        import {...} from '../../../../../script.js'
        //        import '../../../../../lib/jszip.min.js'
        //    从 dist/ 向上五层指向酒馆 public/，我们这里没有这些文件 ⇒ 404
        //    ⇒ 整个 ESM 模块图加载失败 ⇒ 浏览器只报一句
        //       "Failed to fetch dynamically imported module: .../dist/index.js"
        //    （真正缺的是某一个子依赖，报错却指向入口，极难定位。）
        //    因此：任何 .js/.mjs 读不到时，返回「万能桩模块」而不是 404，
        //    让模块图能继续解析；缺的 API 由桩提供空实现。
        const extJs = path.extname(resolved).toLowerCase();
        if (extJs === '.js' || extJs === '.mjs') {
          return new Response(buildUnknownJsStub(url.pathname), {
            headers: {
              'content-type': 'text/javascript; charset=utf-8',
              'access-control-allow-origin': '*',
              'cache-control': 'no-cache',
            },
          });
        }
        return new Response('Not Found', { status: 404 });
      }
    }
    // standard scheme 下页面 origin 为 app://index.html，其相对资源形如 app://index.html/css/style.css
    // （host 恒为 index.html，pathname 为项目根下的相对路径）；极少数跨 host 场景按 host 首段拼接
    const host = url.hostname;
    let filePath = '';
    if (host === 'index.html') {
      filePath = url.pathname; // 页面 origin 内的资源：app://index.html/vendor/x.js -> /vendor/x.js
    } else if (host) {
      filePath = '/' + host + url.pathname;
    } else {
      filePath = url.pathname;
    }
    filePath = decodeURIComponent(filePath);

    // 根路径默认加载 index.html
    if (filePath === '/' || filePath === '') filePath = '/index.html';

    const resolved = path.normalize(path.join(appRoot, filePath));

    // 安全校验：确保解析后的路径始终位于应用根目录内（防止路径穿越）
    // 【修复】必须追加 path.sep，否则 "C:\App_Hacked".startsWith("C:\App") 会误判合法，导致跨目录越权读取
    const rootPrefix = appRoot + path.sep;
    if (resolved !== appRoot && !resolved.startsWith(rootPrefix)) {
      return new Response('Forbidden', { status: 403 });
    }

    // 直接以 fs 读取本地文件返回（比 net.fetch(file://) 更兼容 standard scheme）
    try {
      const content = fs.readFileSync(resolved);
      const ext = path.extname(resolved).toLowerCase();
      const mime = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
        '.svg': 'image/svg+xml',
        '.woff2': 'font/woff2',
        '.ico': 'image/x-icon'
      }[ext] || 'application/octet-stream';
      return new Response(content, { headers: { 'content-type': mime } });
    } catch (e) {
      console.error('[app-proto] 读取失败:', request.url, '->', resolved, e.message);
      return new Response('Not Found', { status: 404 });
    }
  });

  protocol.handle('local-file', (request) => {
    const url = new URL(request.url);
    // 路径通过查询参数传递（如 local-file://img/?path=E:\...），
    // 避免 Windows 盘符冒号被 URL 规范化当作端口剥离
    const filePath = url.searchParams.get('path');
    // 【安全加固】仅放行白名单内的本地文件（防 XSS 后借 local-file:// 越权读取任意文件）
    if (!isPathAllowed(filePath)) {
      return new Response('Forbidden', { status: 403 });
    }
    return net.fetch(pathToFileURL(filePath).toString());
  });

  // 🎬 重型卡·本地目录模式（P2-3）：heavycard-local://<cardId>/<相对路径>
  //    ⚠️ 安全约束（三条，改动前先读）：
  //      ① 只服务已登记在 `heavyCardLocalRoots` 里的卡；
  //      ② 解析后的路径必须仍在根目录内（防 `..` 穿越）；
  //      ③ 只读文件，不支持写。
  //
  //  🐞 2026-10-25 真 bug（用户实测「本地卡加载失败」）：
  //     `protocol.handle()` 注册的是 **defaultSession**，而重型卡每个都用**独立 partition**
  //     （`persist:heavycard-<id>_g<N>`）⇒ 卡内的 `heavycard-local://` 请求**没有处理器**，
  //     直接 `ERR_FAILED (-2)`、页面停在 about:blank（表现为「加载失败」且无任何有用报错）。
  //     修法：抽出 handler，defaultSession 与**每个卡 session** 都注册一份（幂等）。
  const heavyLocalHandler = (request) => {
    try {
      const url = new URL(request.url);
      const cardId = url.hostname || '';
      const rootDir = heavyCardLocalRoots.get(cardId);
      if (!rootDir) {
        return new Response('Not Found', { status: 404 });
      }

      let rel = decodeURIComponent(url.pathname || '/');
      if (rel === '/' || rel === '') rel = '/index.html';
      const resolved = path.normalize(path.join(rootDir, rel));
      const rootPrefix = path.resolve(rootDir) + path.sep;
      if (resolved !== path.resolve(rootDir) && !resolved.startsWith(rootPrefix)) {
        return new Response('Forbidden', { status: 403 });
      }
      const content = fs.readFileSync(resolved);
      const ext = path.extname(resolved).toLowerCase();
      const mime = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.mjs': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
        '.svg': 'image/svg+xml',
        '.woff': 'font/woff',
        '.woff2': 'font/woff2',
        '.ttf': 'font/ttf',
        '.otf': 'font/otf',
        '.mp3': 'audio/mpeg',
        '.ogg': 'audio/ogg',
        '.wav': 'audio/wav',
        '.mp4': 'video/mp4',
        '.webm': 'video/webm'
      }[ext] || 'application/octet-stream';
      return new Response(content, {
        headers: {
          'content-type': mime,
          // 本地包可能引用同目录下的其它文件，放开 CORS 让模块脚本可加载
          'access-control-allow-origin': '*'
        }
      });
    } catch (e) {
      return new Response('Not Found', { status: 404 });
    }
  };

  /** 已注册过协议的 session 集合（避免重复 handle 报错） */
  const heavyLocalBoundSessions = new WeakSet();
  /**
   * 把 heavycard-local 协议绑到指定 session（幂等）。
   * ⚠️ 重型卡用独立 partition ⇒ **必须**对每个卡的 session 单独绑定，
   *    只绑 defaultSession 会让卡内请求 100% 失败（ERR_FAILED）。
   */
  function bindHeavyLocalProtocol(ses) {
    try {
      if (!ses || heavyLocalBoundSessions.has(ses)) return true;
      // 先尝试解除（若之前绑过但句柄丢了），失败忽略
      try { ses.protocol.unhandle('heavycard-local'); } catch (e) { /* 未注册过 */ }
      ses.protocol.handle('heavycard-local', heavyLocalHandler);
      heavyLocalBoundSessions.add(ses);
      return true;
    } catch (e) {
      console.warn('[heavycard-local] 协议绑定失败:', e && e.message);
      return false;
    }
  }
  // 主界面（defaultSession）也绑一份，便于预览/调试
  bindHeavyLocalProtocol(session.defaultSession);
  // 暴露给重型卡 manager：每建一个 view 就绑它的 session
  heavyCardProtocolBinder = bindHeavyLocalProtocol;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    autoHideMenuBar: true, // 隐藏顶部菜单栏
    show: false, // 初始隐藏视窗，防止加载完成前出现白屏/错乱闪烁
    backgroundColor: '#09090b', // 背景色与暗色主题一致，防白屏
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), // 安全桥梁
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  // 🛠️ 开发者工具快捷键（2026-11-08 补）
  //
  // 🐞 历史问题：应用从来没注册过 F12 —— 但错误提示里一直写「请按 F12 看 Console」，
  //    用户按下去毫无反应，等于把唯一的排查入口关死了。
  //    现在补齐：F12 / Ctrl+Shift+I 开关窗口 DevTools；Ctrl+Shift+J 直达 Console；
  //    Ctrl+R / F5 重载（插件预览改了代码后方便刷新）。
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key || '');
    const ctrlShift = input.control && input.shift;
    const isF12 = key === 'F12';
    const isToggle = ctrlShift && (key.toLowerCase() === 'i' || key.toLowerCase() === 'j');

    if (isF12 || isToggle) {
      event.preventDefault();
      const wc = win.webContents;
      if (wc.isDevToolsOpened()) {
        wc.closeDevTools();
      } else {
        // Ctrl+Shift+J 直达 Console 面板
        wc.openDevTools({ mode: 'right', activate: true });
      }
      return;
    }

    // 重载（插件预览改动后不必重启整个应用）
    if (key === 'F5' || (input.control && key.toLowerCase() === 'r')) {
      event.preventDefault();
      win.webContents.reload();
    }
  });

  // 通过自定义协议加载页面（生产加载 web/ 构建产物；开发加载 Vite Dev Server）
  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadURL('app://index.html');
  }

  // 🔒 安全加固：禁止非 app:// 的一切导航（含拖放文件触发的 file:// 导航）与任何弹窗，
  // 防止图片/文件被误交给系统默认程序打开（如系统英文图片查看器）
  // 开发模式下放行 Vite Dev Server 地址
  win.webContents.on('will-navigate', (e, url) => {
    // 🔧 v1.8.5 修复：开发模式放行地址从 VITE_DEV_SERVER_URL 动态提取 ——
    //    旧版硬编码 5173，端口被占用顺延（5174+）时页面内导航被误拦截
    let devOrigin = null;
    try { if (process.env.VITE_DEV_SERVER_URL) devOrigin = new URL(process.env.VITE_DEV_SERVER_URL).origin; } catch (err) { /* 非法 URL 忽略 */ }
    const allowed = url.startsWith('app://') || (!!devOrigin && url.startsWith(devOrigin));
    if (!allowed) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // DOM 与 CSS 完全就绪后再显示视窗，杜绝启动闪烁
  win.once('ready-to-show', () => {
    win.show();
  });

  // 🩺 诊断：加载完成后记录页面 URL（排查加载失败）
  win.webContents.on('did-finish-load', () => {
    console.log('[diag] 页面 URL:', win.webContents.getURL());
  });

  // 🩺 诊断：渲染进程控制台日志转发到主进程终端（排查编辑工作区消失等渲染层错误）
  // Electron 43 起 console-message 改为事件对象传参，兼容新旧两种签名
  win.webContents.on('console-message', (e, levelOrEvent, message) => {
    let level = levelOrEvent, msg = message;
    let lineNumber = '', sourceId = '', frameInfo = '';
    if (levelOrEvent && typeof levelOrEvent === 'object') {
      level = levelOrEvent.level;
      msg = levelOrEvent.message;
      lineNumber = levelOrEvent.lineNumber || '';
      sourceId = levelOrEvent.sourceId || '';
      // frame 标识消息来自哪个 frame（主 frame vs iframe srcdoc 子 frame）
      try {
        if (levelOrEvent.frame) {
          const f = levelOrEvent.frame;
          const src = (f.url || f.getURL ? (f.url || '') : '');
          frameInfo = `[frame:${src ? src.slice(-80) : 'main'}]`;
        }
      } catch (err) { frameInfo = '[frame:?]'; }
    }
    const tag = ['VERBOSE', 'INFO', 'WARN', 'ERROR'][level] || 'LOG';
    const loc = lineNumber !== '' ? ` (${sourceId}:${lineNumber})` : '';
    console.log(`[renderer:${tag}]${frameInfo}${loc} ${msg}`);
  });
  win.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.error(`[renderer] 页面加载失败: ${errorCode} ${errorDescription} ${validatedURL}`);
  });
  win.webContents.on('render-process-gone', (event, details) => {
    console.error('[renderer] 渲染进程崩溃:', JSON.stringify(details));
    // 🛡️ 崩溃兜底：记录详情到 crash.log + 自动 reload 恢复，避免白屏/整个应用退出
    try {
      fs.appendFileSync(crashLogPath(), `[${new Date().toISOString()}] render-process-gone: ${JSON.stringify(details)}\n`);
    } catch (e) { /* 日志写入失败忽略 */ }
    if (details && (details.reason === 'crashed' || details.reason === 'oom' || details.reason === 'killed')) {
      setTimeout(() => {
        try { if (!win.isDestroyed()) win.reload(); } catch (e) { /* 恢复失败忽略 */ }
      }, 1500);
    }
  });

  return win;
}

// 🎬 重型卡：主窗口引用（WebContentsView 必须挂到它上面；createWindow 返回值在此承接）
let mainWindow = null;

// ================= [ 底层极速扫描引擎：并发递归遍历盘符/文件夹 (V2) ] =================
// ⚠️ 扩展超级黑名单：跳过各种含有海量无用 PNG 的软件缓存、游戏资源和系统目录
const skipFolders = [
    '.git', 'node_modules', 'windows', 'program files', 'program files (x86)', 
    'appdata', 'system volume information', '$recycle.bin', 'programdata', 
    'temp', 'cache', 'caches', 'logs', 'steamapps', 'tencent files',
    '.jsk-install-tmp'   // 🔗 链接安装的暂存目录：安装中不应被扫描成插件
];

// 角色卡 PNG 因内嵌设定代码（Base64 JSON），体积几乎不可能小于 40KB；
// 小于该值极大概率是图标/UI 贴图等垃圾文件，在解析前直接丢弃（体积拦截）
const MIN_CARD_FILE_SIZE = 40960;
// 🔢 魔法数字常量化（代码审查修复 9）：集中定义散落的大小上限 / 批次 / 进度 / 缺省值
const MAX_URL_DOWNLOAD_BYTES = 20 * 1024 * 1024; // 角色卡 URL 下载上限
const MAX_WB_FETCH_BYTES     = 50 * 1024 * 1024; // 世界书 URL 拉取上限
const MAX_PLUGIN_ZIP_BYTES   = 50 * 1024 * 1024; // 🔗 插件链接安装：仓库/zip 压缩包上限

// ================= 世界书 / 预设 扫描闸门分级（DF-18，2026-09-21） =================
// 旧写法是写死的 `if (st.size > 5 * 1024 * 1024) return;` —— **静默丢弃**：
//   无日志、无 UI、不进任何统计，用户只看到「这本大书不见了」→ 判定软件坏了。
// 现在分三级（**不能一刀切抬到 50MB**：扫描是 32 路并发 Promise.all，
//   每任务 readFile + JSON.parse，50MB × 32 会把 OOM 从渲染进程搬到主进程）：
//   ≤ SCAN_INLINE_MAX_BYTES          → 维持原状（内联 data，绝大多数文件在这一档）
//   ≤ SCAN_PARSE_MAX_BYTES           → 仍 parse，但走**低并发批次**（不占用 32 并发）
//   > SCAN_PARSE_MAX_BYTES           → 不 parse，只回元数据（size/mtime），正文按需 readText
const SCAN_INLINE_MAX_BYTES = 5 * 1024 * 1024;   // 5MB：内联 data 的上限（与旧行为一致）
const SCAN_PARSE_MAX_BYTES  = 50 * 1024 * 1024;  // 50MB：仍解析的上限（超过只回元数据）
// 📊 T6 实测定参（2026-09-21，真实库 6 本大书 / 49.2MB）：
//   并发 2→12 耗时仅改善 3%（191ms → 184ms），但堆峰值增量从 **59MB 涨到 118~146MB**。
//   ⇒ 瓶颈在磁盘 I/O 与 JSON.parse，**不在并发度**；提高并发只是白吃内存。
//   故由原保守估值 3 下调为 2（内存减半、速度无损）。详见 docs/bugs/BUG-数据与文件.md DF-18 补充。
const SCAN_HEAVY_CONCURRENCY = 2;                // 5~50MB 档的并发度（远低于常规 32；实测 2 为最优）
const SCAN_CACHE_VERSION = 2;                    // 🔁 缓存结构版本：升版即整体失效，让旧误杀判定自愈
// 🧠 PK-20（2026-09-22）：**累计内联预算** —— 单文件阈值不够，必须看总量。
//   旧行为：≤50MB 的书**一律内联完整 data**。501 本 ≈ 4GB 对象跨 IPC structured clone
//   → 渲染堆（上限 4192MB）OOM，**应用直接退出**（主进程也同死，crash.log 都写不出来）。
//   新行为：扫描过程中累计已内联体积，**超过该预算的文件只回元数据**（`dataLoaded:false`），
//   正文由渲染层按需 `readText` 懒加载（复用既有 DF-18 机制，前端零改动）。
//
//   📖 向外探索（SillyTavern，本项目对标的开源实现）的印证：
//     · 它的**列表态只有 `world_names`（纯文件名数组）**，压根不含 entries；
//     · 正文靠 `loadWorldInfo(name)` **按需 fetch** + `worldInfoCache` 缓存；
//     · 编辑器**分页**（perPageDefault=25）；扫描只覆盖「被激活的」书。
//     ⇒ 「列表态不常驻正文」是成熟实现的共识，本修复与之对齐。
//
//   ⚠️ 为什么用「累计」而不是「一刀切全部懒加载」：小库（总量 < 预算）行为**完全不变**，
//      只有真正的大库才转入懒加载 —— 把行为变化限制在受影响的那批数据上。
const SCAN_INLINE_TOTAL_MAX_BYTES = 256 * 1024 * 1024;  // 单次扫描的**累计**内联上限（256MB）

// ⚡ 秒开（2026-09-22，用户要求「世界书加载和角色卡一样秒开」）
// ─────────────────────────────────────────────────────────────
// 📖 向外探索（对标 SillyTavern `src/endpoints/worldinfo.js` 的 `/list`）：
//   它遍历目录时**也读文件**，但**只保留 `{ file_id, name, extensions }`、丢弃 entries**。
//   它够快是因为世界书数量少（几十本）。要 1000+ 本也秒开，必须**彻底不读文件内容**。
//
// 📊 本机实测（1001 本 / 6.97GB）：
//   ① 纯 readdir 递归（拿到全部文件名）        → **7ms**
//   ② ① + 对每个文件 stat（size/mtime）        → **43ms**
//   ③ 读全部文件内容 + JSON.parse              → **36.0s**   ← 慢的**唯一**根源
//
// ⇒ 两阶段：
//   阶段 1（**秒开**）：只 readdir + stat → 立即出列表（43ms），文件名即书名，无词条数
//   阶段 2（后台）：用**持久化元数据缓存**补书名/词条数；缓存命中则 0 次读盘
// 元数据缓存只存 `{ mtime, size, name, entryCount }`（几 KB/本），**绝不存正文**。
// 🔁 PK-27 / S1'（2026-09-22）：`wbMeta` **子结构版本**（新增 L1a 摘要字段 `keyHashes`/`exactContentHash`）。
//    旧缓存没有这些字段 → 若不失效，phase 1 命中后阶段 2 被跳过 → **查重拿不到索引**
//    （表现为「升级后首次查重全丢」，且**不会自愈**）。
//    ⚠️ 只让 `wbMeta` 失效（**不动** `worldbook` 的 valid 判定缓存 —— 那会触发一次全量重扫）。
const WB_META_CACHE_VERSION = 2;
// 阶段 2 的读盘并发：走 `fs.promises` 真异步（否则并发无效，见 T6 教训）
const WB_META_CONCURRENCY = 8;
// 🧠 PK-27 / S1'（2026-09-22）：L1 摘要（「扫描即建索引，查重只读索引」）
// ─────────────────────────────────────────────────────────────────────────
// 📖 病根：扫描时 `entriesArr` **已经在内存里**，但只把 `{mtime,size,name,entryCount}` 写进缓存
//    → **触发词被丢掉** → 下游查重只能**重读 34.8GB 正文** → 三次 OOM 事故（PK-20 / 内容查重 / PK-27）。
// 📖 方案：`docs/规格与计划/世界书大库/世界书大库-加载与查重架构方案.md`（三层模型 L0/L1/L2）。
//    **L1 只在主进程算** —— 渲染进程**零正文**（这是与「只把并发改成顺序」的本质区别）。
//
// 📊 实测依据（`scripts/probes/_probe-l1-size.mjs`，s1000 采样 92 本）：
//    · 触发词 avg 1137 / P95 1492 个/本，avg 长度 6.1 字符（**最长 52**）
//    · **原字符串方案 67.1KB/本 → 全库 353.7MB**（🔴 会压垮渲染进程）
//    · **Uint32Array hash 方案 4.44KB/本 → 全库 23.4MB**（✅ 15.1× 压缩）
//    · keys hash 计算仅 **0.04ms/本**（parse 31ms 的 0.13%，可忽略）
//    ⇒ **keys 必须存 hash 而非原字符串**（必须项，非优化项）
//
// ⚠️ **分层落盘**（S0.5 实验的结论，`docs/规格与计划/世界书大库/S0.5-simhash特征方案实验报告.md`）：
//    · **L1a（本文件实现，S1' 落盘）**：`keyHashes` + `exactContentHash` —— 供**同名查重（S2'）**
//      成本极低（0.04ms/本），对阶段 2 的 160s **无可见影响**
//    · **L1b（延后到 S3'）**：`simhash64` —— 供**内容级查重（S3'）**
//      ⚠️ 实测 **173ms/本**（number 双 32 位优化后）→ 全库 **15.6 分钟**
//      ⇒ **绝不能放进 S1'**，否则「阶段 2 的 160s 变 16 分钟」= **为查重省时间却把秒开拖慢 6 倍**
//
// 🛡️ **体积守卫**（v3 评审 §3.5 盲区，已取证为真）：本通道原**无单本体积守卫**
//    （不像扫描主路径有 `SCAN_PARSE_MAX_BYTES = 50MB`），8 并发遇 200MB 合并书 → 最坏 1.6GB。
//    S1' 要在此**多读一遍正文**算摘要 → **必须同时补守卫**，否则会在**扫描阶段**OOM（比 PK-27 崩得更早）。
const WB_META_MAX_BYTES = 50 * 1024 * 1024;      // 与扫描主路径 `SCAN_PARSE_MAX_BYTES` 同口径
const MAX_KEYS_PER_BOOK = 2000;                  // 单本触发词上限（实测 P95 = 1492，余量 34%）
// 🧬 **L1b（simhash）是否落盘**（2026-09-23 新增，**默认关闭**）
//    ⚠️ 默认关闭的理由见 `computeSimhash64` 上方注释（173ms/本 → 全库 15.6 分钟）。
//    开启方式：环境变量 `JSK_WB_SIMHASH=1`（避免为一次性实验改代码）。
//    ⚠️ 切换该开关会让已有 `wbMeta` 缓存的「有无 simhash」与新口径不符 →
//       **`WB_META_CACHE_VERSION` 必须同步 +1**（否则出现「有的书有、有的书没有」的混合态）。
const WB_STORE_SIMHASH = process.env.JSK_WB_SIMHASH === '1';
// ⚠️ 截断的数学性质（v3 评审 P0-2）：`keyHashes` 已**排序**，取前 N 个 = **bottom-k sketch**
//    ⇒ 截断后书与书的 Jaccard 仍是**无偏估计**。但跨「截断/未截断」书比较时，
//       **双方都必须截到 `min(k, 自身大小)`**，否则系统性低估（见前端 `compareKeyHashes`）。

/** 🔤 触发词规范化：**全库唯一口径**（v3 评审 §5.2 要求写成单测断言，不得散落各处） */
const normalizeWbKey = (s) => String(s).trim().toLowerCase().normalize('NFC');

/** 🔢 FNV-1a 32 位 hash（number 运算；实测比 BigInt 快 8×） */
function fnv1a32(str, seed) {
  let h = (seed === undefined ? 0x811c9dc5 : seed) >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * 从 entries 提取**去重规范化触发词**的 32 位 hash 数组（**排序** → 兼作 bottom-k sketch）。
 * @returns {number[]} 升序去重 hash 数组（长度 ≤ `MAX_KEYS_PER_BOOK`）
 */
function buildKeyHashes(entries) {
  const set = new Set();
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    const arr = Array.isArray(e.key) ? e.key : (e.key !== undefined && e.key !== null ? [e.key] : []);
    for (const k of arr) {
      const s = normalizeWbKey(k);
      if (s) set.add(fnv1a32(s));
    }
  }
  const out = Array.from(set).sort((a, b) => a - b);
  return out.length > MAX_KEYS_PER_BOOK ? out.slice(0, MAX_KEYS_PER_BOOK) : out;
}

/**
 * 🌊 **流式**提取超大世界书的触发词 hash + 书名（**不物化整个 JSON**）
 * —— v3 评审 P0-3「oversized 书查重死胡同」的**选项 B**。
 *
 * 📖 死胡同是什么：`wb:meta` 的 50MB 体积守卫（正确，防 8 并发 × 200MB = 1.6GB）⇒
 *    超限书 `oversized: true`、**不算摘要** ⇒ 同名查重把它标为「⚠️ 缺少索引」跳过
 *    ⇒ **超大书永远无法参与查重**（用户看得见提示，但问题没解决）。
 * 📖 为什么可以解：**keys 提取不需要完整 parse** —— 只需流式扫一遍，
 *    内存 O(单条 key) 而非 O(整个 JSON)。超大书的摘要**依然能在 MB 级内存内产出**。
 *
 * ⚠️ 口径必须与 `buildKeyHashes(JSON.parse(...).entries)` **完全等价**
 *    （否则同一本书「普通路径」与「流式路径」产出不同 keys → 查重结果自相矛盾）。
 *    已有单测 `test/wbStreamKeys.test.mjs` 用真实文件做**逐字节等价**断言。
 *
 * ⚠️ 只用于 **oversized 书**（>50MB）—— 普通书走完整 parse（更简单、还能拿到 entryCount）。
 *
 * @param {string} filePath
 * @param {{maxKeys?:number}} [opts]
 * @returns {Promise<{keyHashes:number[], name:string|null, truncated:boolean}>}
 */
async function buildKeyHashesStreaming(filePath, opts) {
  const maxKeys = (opts && opts.maxKeys) || MAX_KEYS_PER_BOOK;
  const decoder = new StringDecoder('utf8');
  const fh = await fs.promises.open(filePath, 'r');
  const set = new Set();
  /** 容器栈：{type:'o'|'a', expectKey, curProp, isEntryObj, collectKeys, isEntries} */
  const stack = [];
  let inStr = false, esc = false, strBuf = '';
  let pendingKey = null;
  let rootName = null;
  try {
    const CHUNK = 1024 * 1024;
    const buf = Buffer.alloc(CHUNK);
    let bytesRead;
    // ⚠️ 必须用 StringDecoder：多字节 UTF-8 字符会被 chunk 边界切断，
    //    直接 `buf.toString('utf8')` 会在边界产生 U+FFFD（**中文书必然踩到**）。
    while ((bytesRead = (await fh.read(buf, 0, CHUNK)).bytesRead) > 0) {
      const text = decoder.write(buf.subarray(0, bytesRead));
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        // ── 字符串内 ──
        if (inStr) {
          if (esc) {
            esc = false;
            // ⚠️ 必须**逐条复刻 JSON 的转义规则** —— 否则 `\n` 会被解成字面 `n`，
            //    与 `JSON.parse` 结果不一致（实测踩到：含转义的 key 两侧 hash 不同）。
            switch (c) {
              case 'n': strBuf += '\n'; break;
              case 't': strBuf += '\t'; break;
              case 'r': strBuf += '\r'; break;
              case 'b': strBuf += '\b'; break;
              case 'f': strBuf += '\f'; break;
              case '"': strBuf += '"'; break;
              case '\\': strBuf += '\\'; break;
              case '/': strBuf += '/'; break;
              case 'u': {
                const hex = text.slice(i + 1, i + 5);
                if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                  // 代理对由两个 `\uXXXX` 自然拼成，与 `JSON.parse` 行为一致
                  strBuf += String.fromCharCode(parseInt(hex, 16));
                  i += 4;
                } else { strBuf += 'u'; }
                break;
              }
              default: strBuf += c; break;
            }
            continue;
          }
          if (c === '\\') { esc = true; continue; }
          if (c === '"') {
            inStr = false;
            const top = stack[stack.length - 1];
            if (top && top.type === 'o' && top.expectKey) {
              pendingKey = strBuf;            // 这是**属性名**
              top.expectKey = false;
            } else if (top) {
              // 这是**值字符串**
              // ⚠️ 必须同时校验 `isEntryObj` —— 只查 `curProp === 'key'` 会把
              //    `other: { key: [...] }` 这类**非 entry 的 key 字段**也误提取（实测踩到）。
              const isKeyField = (top.type === 'o' && top.isEntryObj && top.curProp === 'key')
                || (top.type === 'a' && top.collectKeys);
              if (isKeyField) {
                const s = normalizeWbKey(strBuf);
                if (s) set.add(fnv1a32(s));
              } else if (top.type === 'o' && top.isRoot && top.curProp === 'name') {
                rootName = strBuf;            // 根级 name（超大书也能拿到书名）
              }
              if (top.type === 'o') top.curProp = null;
            }
            strBuf = '';
            continue;
          }
          strBuf += c;
          continue;
        }
        // ── 字符串外 ──
        if (c === '"') { inStr = true; strBuf = ''; continue; }
        if (c === '{') {
          const parent = stack[stack.length - 1];
          // 🛡️ 两种 entry 形态都要识别（否则字典形态的书提取不到任何 key）：
          //    ① **数组形态**：`entries: [ {…}, {…} ]` → parent 是「isEntries 的数组」
          //    ② **字典形态**（V2 老格式）：`entries: { "0": {…}, "1": {…} }`
          //       → parent 是 **entries 字典本身**（由 `isEntriesDict` 标记，见下）
          //    ⚠️ 关键：只有「entries 字典」的直接子对象才是 entry。
          //       **不能**用「父对象有 entries 属性」来判定 —— 那会把
          //       根对象的**所有**子对象（如 `other: {…}`）都误当 entry（实测踩到）。
          const isEntryObj = !!(parent && (
            (parent.type === 'a' && parent.isEntries) ||
            (parent.type === 'o' && parent.isEntriesDict)
          ));
          stack.push({
            type: 'o', expectKey: true, curProp: null,
            isRoot: stack.length === 0,
            isEntryObj,
            // 该对象自己是否是「entries 字典」（字典形态：`"entries": { … }`）
            // ⚠️ 判定必须严格：**父对象的 curProp 恰为 'entries'** →
            //    这个新对象就是 entries 字典本身（它的直接子对象才是 entry）。
            isEntriesDict: !!(parent && parent.type === 'o' && parent.curProp === 'entries')
          });
          continue;
        }
        if (c === '[') {
          const parent = stack[stack.length - 1];
          // ⚠️ 同样必须校验 `isEntryObj`：只有 **entry 对象的** key 数组才收集
          const isKeyVal = !!(parent && parent.type === 'o' && parent.isEntryObj && parent.curProp === 'key');
          const isEntries = !!(parent && parent.type === 'o' && parent.curProp === 'entries');
          stack.push({ type: 'a', expectKey: false, curProp: null, collectKeys: isKeyVal, isEntries });
          if (parent && parent.type === 'o') parent.curProp = null;
          continue;
        }
        if (c === '}' || c === ']') {
          stack.pop();
          const parent = stack[stack.length - 1];
          if (parent && parent.type === 'o') parent.curProp = null;
          continue;
        }
        if (c === ':') {
          const top = stack[stack.length - 1];
          // ⚠️ 只记 `curProp`（供 `{` / `[` 分支判定「这个新容器是不是 entries」）。
          //    字典形态的 entry 识别依赖 `isEntriesDict`（见 `{` 分支），**不需要**额外标记。
          if (top && top.type === 'o') top.curProp = pendingKey;
          pendingKey = null;
          continue;
        }
        if (c === ',') {
          const top = stack[stack.length - 1];
          if (top && top.type === 'o') top.expectKey = true;
          continue;
        }
        // 其余字符（空白 / 数字 / true/false/null）不影响状态
      }
    }
    decoder.end();   // 丢弃尾部不完整序列（正常 JSON 不会出现）
    // ⚠️ 宽容解析**必须自校验**：栈不平衡 / 字符串未闭合 ⇒ **抛错**，
    //    由调用方 catch 后降级为「只回元数据」。否则损坏文件会**静默产出错误 keys**
    //    （比抛错危险得多 —— 查重会基于错索引给结论）。
    if (inStr) throw new Error('JSON 字符串未闭合（文件可能被截断）');
    if (stack.length !== 0) throw new Error(`JSON 结构未闭合（残留 ${stack.length} 层，文件可能被截断）`);
  } finally {
    await fh.close().catch(() => { });
  }
  const out = Array.from(set).sort((a, b) => a - b);
  const truncated = out.length > maxKeys;
  return { keyHashes: truncated ? out.slice(0, maxKeys) : out, name: rootName, truncated };
}

/**
 * 🆔 `exactContentHash`：对 entries 做 **canonical 序列化**后 SHA-256（确定性「完全相同」判定）。
 *
 * ⚠️ v3 评审 §5 #7 的三条要求（缺一不可，否则「确定性」是假的）：
 *   ① **canonical JSON**：递归键排序 —— 否则「键序不同但逻辑相同」的对象 `JSON.stringify` 输出不同；
 *   ② **覆盖范围**：**只 `entries`**（不含 `name`/`description` 等元数据）；
 *   ③ **顺序语义**：**条目顺序不同 → hash 不同**（视为不同版本）——
 *      「顺序不同但内容同」是 simhash 的职责，不混进 exactHash；
 *   ④ 内容**不做** NFC / 大小写规范化 —— 「完全相同」就该是**字节级**。
 */
function canonicalJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
}
function exactContentHash(entries) {
  // 剔除前端内部字段（uid/_collapsed 等），保证「同一内容不同会话」hash 一致
  const cleaned = entries.map(e => {
    if (!e || typeof e !== 'object') return e;
    const o = {};
    for (const k of Object.keys(e)) {
      if (k === 'uid' || k === '_collapsed' || k === '_srcIndex' || k === '_srcUid') continue;
      o[k] = e[k];
    }
    return o;
  });
  return crypto.createHash('sha256').update(canonicalJson(cleaned)).digest('hex').slice(0, 32);
}

// ═══════════════════════════════════════════════════════════════════════════
// 🧬 PK-27 / S3'（2026-09-23）：**simhash64 落盘**（L1b）
// ───────────────────────────────────────────────────────────────────────────
// 📖 背景：S3' 已把内容级查重改成「simhash + 汉明距离」，但 simhash 一直是
//    **渲染层运行时算**（`useDedupe.js` 的 `computeSimhash`）——
//    每次内容查重都要**逐本读正文 + 算 simhash**（实测 43ms/本，s5000 全量约 12.5s 仅比对，
//    加上读 34.8GB 正文才是大头）。
// 📖 现在：扫描阶段 2 的正文**已经在内存**（`entriesArr` 刚 parse 完）⇒
//    在这里**顺带算 simhash** 是**零额外读盘**的（只多花 CPU）。
//
// ⚠️ **为什么默认关闭**（S0.5 实验的硬结论，`S0.5-simhash特征方案实验报告.md` §4.3）：
//    实测 **173ms/本**（number 双 32 位优化后）→ 全库 5401 本 = **15.6 分钟**。
//    若默认开启，会把**阶段 2 的 234s 变成 ~18 分钟** ——
//    即「**为查重省时间，却把首次索引拖慢 6 倍**」。
//    ⇒ 默认 **false**；用户若**常用内容级查重**可开启（收益：内容查重不再需要读正文）。
//
// 📊 体积：64 位 = 8 字节/本 → 5401 本 ≈ **43KB**（可忽略，对比 L1a 的 23.4MB）。
//
// 🎯 口径（v4 §12 单源化，2026-09-25）：simhash 权威实现已拁移到
//    `js/utils/simhash64.mjs`（渲染层与主进程**同一实现**）——
//    Electron 43 / Node 24 支持 `require(esm)`，主进程直接 require 即可（已实测）。
//    ⚠️ 打包白名单（package.json build.files）必须包含 `js/utils/simhash64.mjs`；
//    ⚠️ 行为由 `test/simhashParity.test.mjs` 的 golden vectors 锁定，改实现必挂测试。
//    · 输入：`simhashInputOf(entries)` = `"${keys} ${content}"` 逐条拼接后归一化
//    · char 4-gram + 采样 step=4 + number 双 32 位（`Math.imul`）
const { computeSimhash64, simhashInputOf } = require('./js/utils/simhash64.mjs');

const MAX_PLUGIN_SCRIPT_BYTES   = 2 * 1024 * 1024;  // 🧩 单个插件脚本读取上限（超大文件跳过）
const SCAN_FILE_BATCH        = 64;               // 扫描文件批并发
const SCAN_PROGRESS_STEP     = 100;              // 每 N 个文件上报一次进度
const CHAT_DEFAULT_MAX_TOKENS = 4096;            // OpenAI/Anthropic 缺省 max_tokens

// 递归扫描核心引擎（目录串行递归 + 文件批并发，彻底避免 EMFILE 句柄爆炸崩溃）
// ⚠️ 内存上限说明：全盘扫描数十万目录时 visited Set 约占 10-15MB（单机可接受）。
//    切勿改为跨扫描复用的全局 Set——那会误判不同会话的目录为已访问而漏扫。
async function scanDirectoryForCards(dirPath, event, progressState = { count: 0 }, useSizeFilter = false, visited = new Set()) {
    try {
        // 🔧 环路防护：以物理真实路径为 key 判重（同一物理目录经不同链接路径到达只扫一次）
        let realKey;
        try { realKey = fs.realpathSync(dirPath); } catch (e) { realKey = path.resolve(dirPath); }
        if (visited.has(realKey)) return [];
        visited.add(realKey);

        // 读取当前目录下的所有文件和文件夹对象
        const files = await fs.promises.readdir(dirPath, { withFileTypes: true });
        const results = [];

        // 1. 子目录：串行递归（保证任意时刻并发深度为 1，杜绝 EMFILE）
        for (const file of files) {
            if (!file.isDirectory()) continue;
            if (file.name.startsWith('.')) continue;
            const lowerName = file.name.toLowerCase();
            // 精准匹配黑名单（'cache'/'temp'/'caches' 等已在列表中），避免误杀含关键词的正常文件夹
            if (skipFolders.includes(lowerName)) continue;
            const subResults = await scanDirectoryForCards(path.join(dirPath, file.name), event, progressState, useSizeFilter, visited);
            results.push(...subResults);
        }

        // 2. 文件：分批并发收集（单批上限 64，兼顾 SSD 并行与文件句柄安全）
        const fileEntries = files.filter(f => f.isFile());
        const BATCH = SCAN_FILE_BATCH;
        for (let i = 0; i < fileEntries.length; i += BATCH) {
            const batch = fileEntries.slice(i, i + BATCH);
            const batchResults = await Promise.all(batch.map(async (file) => {
                // 跳过隐藏文件
                if (file.name.startsWith('.')) return [];

                const fullPath = path.join(dirPath, file.name);
                const ext = path.extname(file.name).toLowerCase();
                // 白名单：PNG / WebP / JSON 角色卡全部放行
                // 📇 DF-22：改走**共享格式表**（`main/cardFormats.js`）——
                //    旧实现这里写死一份白名单，与导入对话框的 `accept` 各写一份 ⇒ 会漂移。
                if (!isScannable(ext)) return [];

                // 体积拦截：仅当开关开启时，过滤过小的图片（PNG/WebP；JSON 不限制，卡片 JSON 可能本来就小）
                if (useSizeFilter && isImageExt(ext)) {
                    try {
                        const stats = await fs.promises.stat(fullPath);
                        if (stats.size < MIN_CARD_FILE_SIZE) return []; // 小于 40KB 直接抛弃
                    } catch (e) {
                        return []; // stat 失败（文件被占用等）也直接抛弃
                    }
                }

                progressState.count++;
                // 降低通信频率：每找到 100 张卡片才给前端发一次进度，防止主进程阻塞
                if (progressState.count % SCAN_PROGRESS_STEP === 0) {
                    event.sender.send('scan-progress', { 
                        status: `🚀 极速检索中... 已发现 ${progressState.count} 个目标文件`, 
                        count: progressState.count 
                    });
                }
                return [fullPath];
            }));
            for (const r of batchResults) results.push(...r);
        }

        return results;

    } catch (err) {
        // 静默处理权限不足 (EPERM) 或系统锁定文件夹
        return [];
    }
}

// 🧹 一次性回收 v2.3 遗留的内嵌提取缓存（embed_cache_*，老版本可达 1.17GB）
//    该缓存实测是「负优化」已被整体移除（理由见文件末尾说明）；此处仅帮老用户把
//    磁盘空间收回来。用标记文件保证只扫一次目录，不影响后续启动耗时。
function cleanupLegacyEmbedCache() {
  try {
    const dir = app.getPath('userData');
    const marker = path.join(dir, '.embed_cache_removed');
    if (fs.existsSync(marker)) return;
    let n = 0; let bytes = 0;
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith('embed_cache_')) continue;
      try {
        const st = fs.statSync(path.join(dir, f));
        fs.unlinkSync(path.join(dir, f));
        bytes += st.size || 0; n++;
      } catch (e) { /* 占用/已删忽略 */ }
    }
    fs.writeFileSync(marker, new Date().toISOString(), 'utf-8');
    if (n) console.log(`[embed-cache] 已回收遗留缓存 ${n} 个文件 / ${(bytes / 1048576).toFixed(1)}MB`);
  } catch (e) { /* 忽略 */ }
}

app.whenReady().then(() => {
  registerAppProtocol();
  cleanupLegacyEmbedCache();   // 🧹 回收 v2.3 遗留缓存（迁移一次性）

  // 【安全加固】仅生产模式注入 CSP（纵深防御兜底）：开发模式走 Vite Dev Server
  // (http://localhost:5173)，HMR 依赖 ws:// 连接，无条件注入 connect-src 'self'
  // 会挡掉 ws:// 导致热更新失效，故仅在 !isDev 下注册该拦截器。
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      // 🧩 插件预览页跳过 CSP 注入：该页由渲染进程提供内容（含内联宿主桩脚本），
      // 内联脚本是其渲染的必要手段；若套用主页面严格 CSP 会全被拦截。预览页仅在
      // sandbox="allow-scripts" iframe 内加载、无同源访问、无 Node 能力，风险可控。
      let url = details.url;
      try { url = new URL(details.url).pathname; } catch (e) { /* 非标准 URL 忽略 */ }
      if (typeof url === 'string' && (url.startsWith(PREVIEW_PATH_PREFIX) || url.startsWith(SEG_PATH_PREFIX))) {
        return callback({ responseHeaders: details.responseHeaders });
      }
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            // 🎬 重型卡本地模式：`heavycard-local:` 必须出现在**所有**相关指令里，
            //    否则本地卡的脚本/样式/图片/字体全被 CSP 拦掉 ⇒ 页面空白、显示「加载失败」。
            //    （2026-10-25 实测：漏配时 target URL 正常但 title 为空、内容全白。）
            "default-src 'self' app: local-file: heavycard-local:; " +
            "img-src 'self' app: local-file: heavycard-local: data: blob:; " +   // 不放行 http(s) 外联图(防追踪像素/内网探测)
            "style-src 'self' app: heavycard-local: 'unsafe-inline'; " +          // Vue/Tailwind 运行时内联样式所需
            "script-src 'self' app: heavycard-local:; " +
            "font-src 'self' app: heavycard-local: data:; " +
            "media-src 'self' app: heavycard-local: data: blob:; " +              // 本地卡内的音视频素材
            "connect-src 'self' http: https: ws: wss: heavycard-local:"           // 聊天测卡需连用户自定义 API 地址，无法进一步收紧
          ]
        }
      });
    });
  }

  mainWindow = createWindow();

  // =========================================================
  // 🪟 窗口控制（窗口化 / 全屏 / 最小化 / 关闭）
  //   背景：项目用 `autoHideMenuBar` + 自绘界头，未使用系统标题栏按钮，
  //   渲染层此前**没有任何窗口控制能力**（preload 里零入口）。
  //   ⚠️ 只操作主窗口本身，不接受渲染层传入的任意窗口 id（防越权）。
  //   ⚠️ 全屏用 `setFullScreen`（真·全屏，隐藏任务栏），
  //      与"最大化"语义区分开 —— 用户明确要求「窗口化按钮可调整大小」。
  // =========================================================
  const withMainWindow = (fn) => {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) return { success: false, error: '窗口不存在' };
      return fn(mainWindow);
    } catch (e) {
      return { success: false, error: e.message };
    }
  };

  /** 查询窗口状态（供渲染层同步按钮图标） */
  ipcMain.handle('window:getState', () => withMainWindow((win) => ({
    success: true,
    maximized: win.isMaximized(),
    fullScreen: win.isFullScreen(),
    minimized: win.isMinimized(),
    focused: win.isFocused()
  })));

  ipcMain.handle('window:minimize', () => withMainWindow((win) => {
    win.minimize();
    return { success: true };
  }));

  /** 窗口化 ⇄ 最大化（保留原尺寸，可调整大小） */
  ipcMain.handle('window:toggleMaximize', () => withMainWindow((win) => {
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return { success: true, maximized: win.isMaximized() };
  }));

  /** 全屏 ⇄ 退出全屏 */
  ipcMain.handle('window:toggleFullScreen', () => withMainWindow((win) => {
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return { success: true, fullScreen: next };
  }));

  /** 恢复为"普通窗口化"（既非全屏也非最大化），供菜单一键还原 */
  ipcMain.handle('window:restore', () => withMainWindow((win) => {
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    return { success: true, maximized: false, fullScreen: false };
  }));

  ipcMain.handle('window:close', () => withMainWindow((win) => {
    win.close();
    return { success: true };
  }));

  withMainWindow((win) => {
    const pushState = () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      let payload = { maximized: false, fullScreen: false };
      try {
        payload = { maximized: win.isMaximized(), fullScreen: win.isFullScreen() };
      } catch (e) { /* 忽略 */ }
      try { win.webContents.send('window:state-changed', payload); } catch (e) { /* 忽略 */ }
    };
    for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'restore']) {
      win.on(ev, pushState);
    }
  });

  // IPC：打开文件夹弹窗并扫描
  ipcMain.handle('dialog:openFolder', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: '选择角色卡所在的文件夹'
    });

    if (canceled || filePaths.length === 0) return null;
    return scanAndSaveFolder(filePaths[0]);
  });

  // IPC：启动时加载上一次的文件夹配置
  ipcMain.handle('config:load', () => {
    try {
      if (fs.existsSync(configPath)) {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        if (config.lastFolder && fs.existsSync(config.lastFolder)) {
          return scanAndSaveFolder(config.lastFolder);
        }
      }
    } catch (e) {
      console.error('读取配置失败', e);
    }
    return null;
  });

  // IPC：重新扫描当前角色卡库目录（刷新按钮用，无需重新弹出目录选择框）
  // 安全契约：folderPath 必须已在白名单内（即用户此前通过选择目录/启动加载确认过的库），
  // 否则拒绝，避免被注入脚本利用来枚举任意磁盘目录。
  //
  // 📊 AR-49（2026-09-24）：新增 `opts.withProgress` —— 查重前重扫需要**真实进度**，
  //    否则渲染层只能用「不定态滚动光条」（用户实测：「没有依次推进的效果」）。
  //    经 'library:scan-progress' 推送 { phase, done, total }（phase: counting/scanning）。
  //    ⚠️ 默认**不传 opts 就不报进度**（启动加载/普通刷新保持原样，不付清点开销）。
  ipcMain.handle('library:rescan', async (event, folderPath, opts) => {
    try {
      if (!folderPath || typeof folderPath !== 'string') {
        return { folderPath: null, files: [], error: '未指定库目录' };
      }
      if (!isPathAllowed(folderPath)) return forbidden();
      if (!fs.existsSync(folderPath)) {
        return { folderPath: null, files: [], error: '库目录不存在，请重新打开角色库目录。' };
      }
      const withProgress = !!(opts && opts.withProgress);
      const onProgress = withProgress
        ? (p) => { try { event.sender.send('library:scan-progress', p); } catch (e) { /* 渲染层已销毁 → 忽略 */ } }
        : undefined;
      return scanAndSaveFolder(folderPath, onProgress);
    } catch (e) {
      return { folderPath: null, files: [], error: e.message };
    }
  });

  // 📁 物理新建分组文件夹（在库目录下创建子文件夹，白名单校验）
  ipcMain.handle('fs:createGroupFolder', async (event, { libraryPath, groupName } = {}) => {
    try {
      if (!libraryPath || typeof libraryPath !== 'string' || !isPathAllowed(libraryPath)) return forbidden();
      const safeGroupName = String(groupName || '').replace(/[\\/:*?"<>|]/g, '_').trim();
      if (!safeGroupName) return { success: false, error: '分组名无效' };
      const targetPath = path.join(libraryPath, safeGroupName);
      if (!isPathAllowed(targetPath)) return forbidden();
      if (!fs.existsSync(targetPath)) {
        await fs.promises.mkdir(targetPath, { recursive: true });
      }
      return { success: true, folderName: safeGroupName, path: targetPath };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // 📁 物理重命名分组文件夹（同步迁移子文件夹内所有卡片的物理路径）
  ipcMain.handle('fs:renameGroupFolder', async (event, { libraryPath, oldName, newName } = {}) => {
    try {
      if (!libraryPath || typeof libraryPath !== 'string' || !isPathAllowed(libraryPath)) return forbidden();
      const oldPath = path.join(libraryPath, String(oldName || ''));
      const safeNewName = String(newName || '').replace(/[\\/:*?"<>|]/g, '_').trim();
      if (!safeNewName) return { success: false, error: '新分组名无效' };
      const newPath = path.join(libraryPath, safeNewName);
      if (!isPathAllowed(oldPath) || !isPathAllowed(newPath)) return forbidden();
      if (fs.existsSync(oldPath)) {
        await fs.promises.rename(oldPath, newPath);
      } else {
        await fs.promises.mkdir(newPath, { recursive: true });
      }
      return { success: true, newName: safeNewName };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // 📁 物理移动卡片文件到目标分组文件夹（目标为根/未分类时移回库根）
  ipcMain.handle('fs:moveCardToGroup', async (event, { libraryPath, cardPath, targetGroup } = {}) => {
    try {
      if (!libraryPath || typeof libraryPath !== 'string' || !isPathAllowed(libraryPath)) return forbidden();
      if (!cardPath || typeof cardPath !== 'string' || !isPathAllowed(cardPath)) return forbidden();
      // 只处理库目录内的卡片（外部全盘扫描/收编的卡先收编入库，避免跨盘 EXDEV 移动失败）
      // 🔧 v1.8.5 修复：改用 isPathUnder —— 旧写法在库根=盘符根（D:\）时恒 false，
      //    盘符根库所有卡片报"不在当前库目录内"
      const libRoot = path.resolve(libraryPath);
      if (!isPathUnder(path.resolve(cardPath), libRoot)) {
        return { success: false, error: '该卡片不在当前库目录内，请先将其收编到库目录再移动分组。' };
      }
      const isRootTarget = !targetGroup || targetGroup === '未分类' || targetGroup === '全部' || targetGroup === 'all';
      const targetGroupDir = isRootTarget
        ? libraryPath
        : path.join(libraryPath, String(targetGroup).replace(/[\\/:*?"<>|]/g, '_').trim());
      if (!isPathAllowed(targetGroupDir)) return forbidden();
      if (!fs.existsSync(targetGroupDir)) {
        await fs.promises.mkdir(targetGroupDir, { recursive: true });
      }
      const fileName = path.basename(cardPath);
      const destPath = path.join(targetGroupDir, fileName);
      if (path.resolve(cardPath) !== path.resolve(destPath)) {
        if (fs.existsSync(destPath)) {
          // 目标同名已存在：追加时间戳后缀，绝不覆盖原文件
          const ext = path.extname(fileName);
          const base = path.basename(fileName, ext);
          const destPath2 = path.join(targetGroupDir, `${base}_移动_${Date.now()}${ext}`);
          await fs.promises.rename(cardPath, destPath2);
          return { success: true, newFilePath: destPath2, newSubFolder: isRootTarget ? '' : String(targetGroup) };
        }
        await fs.promises.rename(cardPath, destPath);
      }
      return { success: true, newFilePath: destPath, newSubFolder: isRootTarget ? '' : String(targetGroup) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // 🧹 删除空分组文件夹（仅当文件夹为空时删除，绝不误删有卡片的目录；删除卡片后自动清理空分组用）
  ipcMain.handle('fs:deleteEmptyGroupFolder', async (event, { libraryPath, groupName } = {}) => {
    try {
      if (!libraryPath || typeof libraryPath !== 'string' || !isPathAllowed(libraryPath)) return forbidden();
      const safeName = String(groupName || '').replace(/[\\/:*?"<>|]/g, '_').trim();
      if (!safeName) return { success: false, error: '分组名无效' };
      const dirPath = path.join(libraryPath, safeName);
      if (!isPathAllowed(dirPath)) return forbidden();
      if (!fs.existsSync(dirPath)) return { success: true, notExist: true };
      // 只允许删除空目录（存在卡片或其他文件时拒绝，防止误删用户数据）
      const items = await fs.promises.readdir(dirPath);
      if (items.length > 0) return { success: false, error: '文件夹非空，无法自动删除' };
      await fs.promises.rmdir(dirPath);
      return { success: true, deleted: safeName };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  // IPC：读取全局标签库（userData/tavern_manager_config.json 的 globalTags 字段）
  // ⚠️ 必须用主进程配置文件而非 localStorage：dev(localhost) 与生产(app://) 是不同 origin，localStorage 互不共享
  ipcMain.handle('config:getGlobalTags', () => {
    try {
      if (fs.existsSync(configPath)) {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        if (Array.isArray(config.globalTags)) return config.globalTags;
      }
    } catch (e) {
      console.error('读取全局标签配置失败', e);
    }
    return null;
  });

  // 【已删除】config:saveGlobalTags：渲染层零调用，且为旧文件双权威 + 非原子写根源。
  // 全局标签统一走 sys:saveConfig（app_config.json 原子写入）；
  // 旧 tavern_manager_config.json 的 globalTags 由 sys:loadConfig 首次启动时一次性迁移。

  // ==========================================
  // 🎛️ 通用 UI 状态持久化（分组/语言/卡片分类等）
  // 【修复】生产模式 app:// 的 localStorage 不持久（Chromium 对 custom scheme
  // 的 localStorage 不落盘，实测重启后丢失），故关键 UI 状态改存主进程配置文件。
  // ==========================================
  ipcMain.handle('config:getUiSettings', () => {
    try {
      if (fs.existsSync(configPath)) {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        return config.uiSettings || {};
      }
    } catch (e) { console.error('读取 UI 设置失败', e); }
    return {};
  });

  // 【已删除】config:saveUiSettings：渲染层零调用（saveUiSettingsToDisk 内部已改走 syncConfigToDisk），
  // 且为旧文件双权威 + 裸 writeFileSync 非原子写根源。旧文件 uiSettings 由 sys:loadConfig 只读迁移。

  // ==========================================
  // 💬 测卡数据专属落盘（chat_store.json）
  // 生产模式 app:// 下 localStorage 不可靠，测卡会话/变量树/聊天设置改走物理文件。
  // 独立于 app_config.json（避免与 useConfigPersistence 的全量替换语义互相覆盖）。
  // 写入串行化：同刻多次保存排队执行，后写覆盖先写（聊天场景「最新即正确」）。
  // ==========================================
  let chatStoreWriteChain = Promise.resolve();
  ipcMain.handle('chatStore:load', async () => {
    try {
      if (!fs.existsSync(CHAT_STORE_PATH)) return { success: true, data: null };
      const raw = await fsp.readFile(CHAT_STORE_PATH, 'utf-8');
      const data = JSON.parse(raw);
      return { success: true, data: (data && typeof data === 'object') ? data : null };
    } catch (e) {
      // 文件损坏/不可读 → 返回 null 让渲染层回退 localStorage，不抛错阻断启动
      console.error('读取测卡数据失败:', e);
      return { success: false, error: e.message, data: null };
    }
  });
  ipcMain.handle('chatStore:save', (event, data) => {
    const payload = (data && typeof data === 'object') ? data : {};
    chatStoreWriteChain = chatStoreWriteChain
      .then(() => atomicWriteJson(CHAT_STORE_PATH, payload))
      .then(() => ({ success: true }))
      .catch((e) => {
        console.error('写入测卡数据失败:', e);
        return { success: false, error: e.message };
      });
    return chatStoreWriteChain;
  });

  // ==========================================
  // 🧠 测卡·长期记忆通道（memory_store.json）
  // 补齐移动版 `api.memory*` 契约（移动版走 Android 原生 MemoryPlugin/SQLite，桌面版过去只有失败桩）:
  //   useChatMemory.buildMemoryContext() 发送前检索 → 注入 system「记忆表格」；
  //   recordMessage/recordFact 发送后写入。存储层逻辑与单测见 main/memoryStore.js、test/memoryStore.test.mjs。
  // 设计：懒加载单例（首次调用才读盘）+ 原子写（atomicWriteJson） + 存储层内部串行化落盘。
  // ==========================================
  let memoryStore = null;
  const getMemoryStore = () => {
    if (memoryStore) return memoryStore;
    memoryStore = createMemoryStore({
      load: async () => {
        if (!fs.existsSync(MEMORY_STORE_PATH)) return null;
        const raw = await fsp.readFile(MEMORY_STORE_PATH, 'utf-8');
        return JSON.parse(raw);
      },
      save: (payload) => atomicWriteJson(MEMORY_STORE_PATH, payload)
    });
    return memoryStore;
  };
  /** 统一包装：存储层永不抛错，但 IPC 边界再加一层（防止意外的 同步异常 打到渲染层） */
  const memoryHandler = (fn) => async (event, payload) => {
    try {
      return await fn(getMemoryStore(), payload);
    } catch (e) {
      console.error('[memory] IPC 失败:', e);
      return { success: false, error: e.message };
    }
  };
  ipcMain.handle('memory:add', memoryHandler((s, p) => s.add(p)));
  ipcMain.handle('memory:update', memoryHandler((s, p) => s.update(p && p.id, p && p.patch)));
  ipcMain.handle('memory:remove', memoryHandler((s, id) => s.remove(id)));
  ipcMain.handle('memory:clear', memoryHandler((s, type) => s.clear(type)));
  ipcMain.handle('memory:list', memoryHandler((s, p) => s.list(p)));
  ipcMain.handle('memory:search', memoryHandler((s, p) => s.search(p)));
  ipcMain.handle('memory:stats', memoryHandler((s) => ({ success: true, ...s.stats() })));
  // 🧠 v4.1（D1/D1a）：卡级分桶 + 路径变更跟随 + 删卡清理（移动版 v4.1 同名契约）
  ipcMain.handle('memory:confirm', memoryHandler((s, p) => s.confirm(p && p.id, p && p.confirmed)));
  ipcMain.handle('memory:migrateData', memoryHandler((s, p) => s.migrateData(p && p.mappings)));
  ipcMain.handle('memory:migrateCard', memoryHandler((s, p) => s.migrateCard(p || {})));
  ipcMain.handle('memory:clearByCard', memoryHandler((s, p) => s.clearByCard(typeof p === 'string' ? p : (p && p.cardPath))));

  // ==========================================
  // 🛡️ 统一持久化中枢（app_config.json 最高权威）
  // 全软件所有全局状态（语言/分组/全局标签池/卡片覆盖层/API Key 等）
  // 统一经 sys:saveConfig 原子写入 app_config.json；sys:loadConfig 全量读取。
  // ⚠️ 历史兼容：旧版 tavern_manager_config.json 的 globalTags / uiSettings
  //    会在首次读取时自动合并迁移，绝不丢数据。
  // ==========================================
  ipcMain.handle('sys:loadConfig', async () => {
    // 🔧 v1.8.5 修复：配置文件「存在但损坏」时绝不能落入下方迁移分支 ——
    //    旧逻辑解析失败也继续走"首次使用迁移"，用旧版 tavern_manager_config.json 的
    //    子集覆盖当前配置（API Key/卡片覆盖层/UI 状态全部静默丢失）。
    //    迁移仅允许在 app_config.json 「不存在」时执行（真正的首次使用）。
    const configExists = fs.existsSync(APP_CONFIG_PATH);
    if (configExists) {
      try {
        const raw = fs.readFileSync(APP_CONFIG_PATH, 'utf-8');
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object') ? parsed : {};
      } catch (e) {
        // 文件存在但损坏：返回空配置（前端以默认值运行），不迁移、不覆盖，保留损坏文件供人工抢救
        console.error('读取全局物理配置失败（文件损坏，跳过迁移防覆盖）:', e);
        return {};
      }
    }
    // 首次使用：合并迁移旧版配置文件中的 globalTags / uiSettings，保证历史数据不丢
    try {
      const legacy = {};
      if (fs.existsSync(configPath)) {
        const old = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        if (Array.isArray(old.globalTags)) legacy.globalTags = old.globalTags;
        if (old.uiSettings && typeof old.uiSettings === 'object') legacy.uiSettings = old.uiSettings;
        if (legacy.globalTags || legacy.uiSettings) {
          await atomicWriteJson(APP_CONFIG_PATH, legacy); // 一次性迁移落盘
        }
      }
      return legacy;
    } catch (e) {
      console.error('迁移旧配置失败:', e);
    }
    return {};
  });

  // 安全写入配置（全量原子替换；渲染层必须传入完整对象）
  ipcMain.handle('sys:saveConfig', async (event, configData) => {
    try {
      await atomicWriteJson(APP_CONFIG_PATH, (configData && typeof configData === 'object') ? configData : {});
      return { success: true };
    } catch (e) {
      console.error('写入全局物理配置失败:', e);
      return { success: false, error: e.message };
    }
  });

  // 🧹 F2（2026-11-29）：找出配置里「文件已不存在」的卡片路径键，供渲染层做一次性瘦身。
  // 设计取舍：
  //   · **不接收渲染层传路径**（只读本机 app_config.json 自己的键）⇒ 不扩大路径攻击面；
  //   · **不改写配置**（只回报清单）⇒ 避免与渲染层全量落盘竞争，真正删除由渲染层做完再统一落盘；
  //   · EACCES / EBUSY 等一律**保守保留**（见 main/configMaintenance.js 注释）。
  ipcMain.handle('sys:findMissingCardKeys', async () => {
    try {
      if (!fs.existsSync(APP_CONFIG_PATH)) return { success: true, missing: [], checked: 0, truncated: false };
      const raw = fs.readFileSync(APP_CONFIG_PATH, 'utf-8');
      const config = JSON.parse(raw);
      const keys = collectCardPathKeys(config);
      const r = await findMissingPaths(keys);
      return { success: true, missing: r.missing, checked: r.checked, truncated: r.truncated };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // IPC：读取单个文件内容（返回二进制 Buffer；异步化防大图卡主进程消息循环）
  // 🔧 v1.8.5 修复：补 try/catch —— 扫描列出文件后、读取前被外部删除/独占时
  //    readFile reject 会以 unhandled rejection 逃逸（与其他 handler 的 {success:false} 约定不一致）
  ipcMain.handle('file:readBuffer', async (event, filePath) => {
    if (!isPathAllowed(filePath)) return forbidden();
    try {
      const buf = await fs.promises.readFile(filePath);
      return { buffer: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // IPC：读取单个文件文本（用于 JSON 卡片；异步化）
  // 🔧 v1.8.5 修复：同上补 try/catch
  ipcMain.handle('file:readText', async (event, filePath) => {
    if (!isPathAllowed(filePath)) return forbidden();
    try {
      const text = await fs.promises.readFile(filePath, 'utf-8');
      return { success: true, text };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ================= [ 🗂️ 拖拽分流：读取「白名单外」的拖入文件（只读） ] =================
  //
  // 🐞 2026-10-25 真 bug（拖拽分流热测抓获）：
  //    拖入文件的路径由 `webUtils.getPathForFile` 给出，**通常不在白名单**（桌面/下载文件夹）。
  //    而 `file:readText` 有白名单校验 ⇒ 读不到内容 ⇒ 类型判不出 ⇒ 分流形同虚设，
  //    世界书/预设又会被当角色卡（回到 AR-75 的老问题）。
  //
  // 安全设计（只放"读"、不放"写"）：
  //   · **只允许 .json**（分流只需要判断 JSON 类型；图片卡不读文本）；
  //   · **单文件 ≤ 8MB**（世界书/预设远小于此，防被诱导读大文件耗内存）；
  //   · **只返回文本内容**，不返回任何目录信息；
  //   · 不做任何写入 —— 落盘仍走 `file:importJsonToDir`（目标目录必须已授权）。
  ipcMain.handle('file:peekJsonForDrop', async (event, filePath) => {
    try {
      if (!filePath || typeof filePath !== 'string') return { success: false, error: '路径为空' };
      if (!/\.json$/i.test(filePath)) return { success: false, error: '仅支持 .json' };
      const st = await fs.promises.stat(filePath);
      if (!st.isFile()) return { success: false, error: '不是文件' };
      const MAX = 8 * 1024 * 1024;
      if (st.size > MAX) return { success: false, error: `文件过大（>${MAX / 1048576}MB）` };
      const text = await fs.promises.readFile(filePath, 'utf-8');
      return { success: true, text };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ================= [ ⬇️ v2.3.6 通用「保存文本文件」底座 ] =================
  // 来历：测卡会话导出（Markdown / HTML / 纯文本）需要落盘，而此前只有卡/书/预设的**专用**导出包，
  //      没有通用文本保存通道；「一键质检流水线」的报告导出也复用本通道。
  // 安全：**不接收任意目标路径** —— 只把内容交给系统保存对话框，由用户显式选路径（防止变成写文件后门）；
  //      默认目录 = 下载目录（取不到再退桌面 / userData），默认文件名清洗 Windows 非法字符并截断。
  ipcMain.handle('file:saveTextFile', async (event, params) => {
    try {
      const p = params || {};
      const content = String(p.content == null ? '' : p.content);
      const rawName = String(p.defaultName || 'export.txt');
      const cleanName = rawName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120) || 'export.txt';
      let dir = '';
      try { dir = app.getPath('downloads'); } catch (e) { dir = ''; }
      if (!dir) { try { dir = app.getPath('desktop'); } catch (e) { dir = ''; } }
      if (!dir) { try { dir = app.getPath('userData'); } catch (e) { dir = ''; } }
      const filters = Array.isArray(p.filters) && p.filters.length
        ? p.filters
        : [{ name: '文本文件', extensions: ['txt'] }];
      // 🧪 e2e/探针专用（默认关闭）：`JSK_TEST_SAVE_PATH=<绝对路径>` 时**跳过保存对话框**直接写该路径，
      //    供 CDP 探针无人值守验证「导出真的落盘、字节数正确」（原生模态窗无法被自动化点击）。
      //    ⚠️ 仅该环境变量开启时生效；正常运行（未设变量）行为**完全不变**（仍走系统对话框 + 用户显式选路径）。
      const testPath = process.env.JSK_TEST_SAVE_PATH;
      let filePath = '';
      if (testPath) {
        filePath = String(testPath);
      } else {
        const picked = await dialog.showSaveDialog({
          title: '保存导出文件',
          defaultPath: dir ? path.join(dir, cleanName) : cleanName,
          filters
        });
        if (picked.canceled || !picked.filePath) return { ok: false, canceled: true, path: '' };
        filePath = picked.filePath;
      }
      const encoding = p.encoding === 'base64' ? 'base64' : 'utf-8';
      await fs.promises.writeFile(filePath, content, encoding);
      return { ok: true, canceled: false, path: filePath, bytes: Buffer.byteLength(content, 'utf-8'), testPath: !!testPath };
    } catch (e) {
      return { ok: false, canceled: false, path: '', error: (e && e.message) ? e.message : String(e) };
    }
  });

  // ================= [ 📦 v2.3.6 整库冷备（一键全量快照） ] =================
  // 定位：配置备份 / 单文件快照之上的「整库时间点」。规格见 docs/规格与计划/功能规格/整库冷备-实现规格.md
  // ================= 🛠️ 酒馆「安装与维护」（一键装桌面版酒馆 / 升级 / 两档卸载） =================
  //
  //  设计要点（详见 资料库/一键安装桌面版酒馆-方案-v1.md）：
  //   · 不内置 Node：检测系统 Node → 缺失走 winget → 再不行引导官网
  //   · 运行时清单/日志/备份放 <安装目录>\_jsk-runtime\，不污染酒馆仓库
  //   · 卸载仅两档，且注册表按 Publisher 校验（防止误删 Chrome 装的 PWA）
  const stManager = createStManager({
    // 进度统一走 'st:progress' 频道（安装日志 / 阶段 / 服务器输出）
    sendProgress: (payload) => {
      try {
        for (const w of BrowserWindow.getAllWindows()) {
          if (w && !w.isDestroyed() && w.webContents) w.webContents.send('st:progress', payload);
        }
      } catch (e) { /* 进度事件失败不影响主流程 */ }
    },
    getMainWindow: () => mainWindow,
  });

  const stGuard = (fn) => async (event, params) => {
    try {
      return await fn(params || {});
    } catch (err) {
      return { success: false, error: err && err.message ? err.message : String(err) };
    }
  };

  ipcMain.handle('st:inspect', stGuard((p) => stManager.inspect(p.dirPath)));
  // 扫描本机，自动找出已安装的酒馆目录（分层递进 + 时间预算，避免大硬盘扫太久）
  ipcMain.handle('st:scan', stGuard((p) => stManager.scanForSillyTavern({ deep: !!(p && p.deep) })));
  // 环境体检：程序文件 / Node / 依赖 / 配置 / 数据 / 端口 / 磁盘 / git / 运行状态
  ipcMain.handle('st:diagnose', stGuard((p) => stManager.diagnose({ dirPath: p && p.dirPath })));
  // 检查是否有新版本（本地 package.json vs 远程最新 tag / GitHub release）
  ipcMain.handle('st:checkUpdate', stGuard((p) => stManager.checkUpdate({ dirPath: p && p.dirPath })));
  ipcMain.handle('st:nodeStatus', stGuard(async () => ({
    node: await stManager.detectNode(),
    winget: await stManager.detectWinget(),
  })));
  ipcMain.handle('st:installNode', stGuard((p) => stManager.installNodeViaWinget(p.taskId)));
  ipcMain.handle('st:install', stGuard((p) => stManager.install(p)));
  ipcMain.handle('st:installDeps', stGuard((p) => stManager.installDeps(p)));
  ipcMain.handle('st:cancel', stGuard((p) => stManager.cancelTask(p.taskId)));
  ipcMain.handle('st:start', stGuard((p) => stManager.startServer(p)));
  // 🖥️ 终端窗口启动（原版 Start.bat 体验）：独立进程树、日志直连控制台
  ipcMain.handle('st:startConsole', stGuard((p) => stManager.startServerConsole(p)));
  // 停止需带 port：终端启动的酒馆我们只有 PID 线索在端口上（没有 child 句柄）
  ipcMain.handle('st:stop', stGuard((p) => stManager.stopServer(p)));
  ipcMain.handle('st:status', stGuard(async () => ({ success: true, ...(await stManager.getServerStatus()) })));
  ipcMain.handle('st:update', stGuard((p) => stManager.update(p)));
  ipcMain.handle('st:backup', stGuard((p) => stManager.backupData(p.dirPath, p.tag)));
  ipcMain.handle('st:inventory', stGuard((p) => stManager.inventory(p)));
  ipcMain.handle('st:uninstall', stGuard((p) => stManager.uninstall(p)));
  // 列出可随本软件一并清理的注册表卸载项。
  // 安全：只回传 owned（归属本软件/酒馆）与被排除的 skipped（供界面说明），
  // 绝不能把全机 entries 交给渲染层 —— 否则界面误选会卸掉系统软件。
  ipcMain.handle('st:uninstallEntries', stGuard(async () => {
    const r = stManager.listUninstallEntries();
    return {
      success: true,
      items: r.owned || [],
      skipped: r.skipped || [],
      totalScanned: (r.entries || []).length,
    };
  }));
  ipcMain.handle('st:checkPath', stGuard(async (p) => {
    const dir = String(p.dirPath || '').trim();
    if (!dir) return { success: true, valid: { ok: false, level: 'error', reason: '请选择安装目录' } };
    // 收集判定所需事实
    const exists = fs.existsSync(dir);
    const empty = stManager.isEmptyDir(dir);
    const stRoot = exists ? stManager.findStRoot(dir) : '';
    let freeBytes = 0;
    let existingDrives = [];
    try {
      const drv = path.parse(path.resolve(dir)).root.replace(/[:\\]/g, '');
      existingDrives = [drv];
      const { execFileSync } = require('child_process');
      // 用 wmic 已废弃，改用 PowerShell 查剩余空间
      const out = execFileSync('powershell', [
        '-NoProfile', '-Command',
        `(Get-PSDrive -Name '${drv}' -ErrorAction SilentlyContinue).Free`,
      ], { encoding: 'utf-8', windowsHide: true, timeout: 8000 });
      freeBytes = Number(String(out).trim()) || 0;
    } catch (e) { /* 忽略 */ }

    const valid = stManager.validateInstallPath({
      dirPath: dir,
      dirExists: exists,
      dirEmpty: empty,
      hasSillyTavern: !!stRoot,
      freeBytes,
      existingDrives,
    });
    return { success: true, valid, exists, empty, stRoot, freeBytes };
  }));
  // 打开酒馆站点（用系统默认浏览器）
  ipcMain.handle('st:openUrl', stGuard(async (p) => {
    const url = String(p.url || '');
    if (!/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(url)) {
      return { success: false, error: '只允许打开本机地址' };
    }
    await shell.openExternal(url);
    return { success: true };
  }));
  // 打开安装目录
  ipcMain.handle('st:openFolder', stGuard(async (p) => {
    const dir = String(p.dirPath || '').trim();
    if (!dir || !fs.existsSync(dir)) return { success: false, error: '目录不存在' };
    await shell.openPath(dir);
    return { success: true };
  }));

  //   · 逐文件复制 + 进度事件（可取消）；`_manifest.json` 是唯一权威（中断的冷备不会被 list 认可）
  //   · 防呆全部在**主进程**（目标嵌套 / 空间不足 / 同时只允许一个任务 / 备份中禁恢复）
  //   · 恢复 = 改名 + 复制（安全优先，失败不删任何备份）；删除走 shell.trashItem（回收站，不硬删）
  const fullBackupService = createFullBackupService({
    appVersion: (() => { try { return app.getVersion(); } catch (e) { return ''; } })(),
    shell,
    onProgress: (payload) => {
      try {
        for (const w of BrowserWindow.getAllWindows()) {
          if (w && !w.isDestroyed() && w.webContents) w.webContents.send('backup:full:progress', payload);
        }
      } catch (e) { /* 进度事件失败不影响冷备本身 */ }
    }
  });
  ipcMain.handle('backup:full:create', async (event, params) => fullBackupService.createBackup(params || {}));  ipcMain.handle('backup:full:list', async (event, params) => fullBackupService.listBackups(params || {}));
  ipcMain.handle('backup:full:restore', async (event, params) => fullBackupService.restoreBackup(params || {}));
  ipcMain.handle('backup:full:delete', async (event, params) => fullBackupService.deleteBackup(params || {}));
  ipcMain.handle('backup:full:cancel', async () => fullBackupService.cancel());
  // 打开冷备目录（`system:openPath` 有白名单，冷备目录通常不在白名单内 ⇒ 单独给一个只认冷备根的入口）
  ipcMain.handle('backup:full:openDir', async (event, targetPath) => {
    try {
      const p = String(targetPath || '');
      if (!p) return { ok: false, error: '未指定目录' };
      await fs.promises.mkdir(p, { recursive: true }).catch(() => {});
      const err = await shell.openPath(p);
      return err ? { ok: false, error: err } : { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) ? e.message : String(e) };
    }
  });

  // ================= [ 🚀 v2.0 批量读取：万张卡导入提速 ] =================
  // 逐卡 readText/readBuffer 在万张量级 = 万次 IPC 往返，是导入慢/超时/超时后
  // 部分丢失的主因之一。新增批量通道：单条 IPC 携带至多 READ_BATCH 张卡，把
  // 「万次往返」降到「百次」，且不再出现「数 GB 单条消息」。
  // 安全：每个 path 仍逐个过 isPathAllowed 白名单，越界项返回 ok:false 绝不读取。
  // 🚀 v2.2 提速：64 → 128，减少分批轮数与 yield 次数（万卡读取 IPC 往返更少）
  const READ_BATCH = 128;

  ipcMain.handle('files:readTextBatch', async (event, paths) => {
    const results = [];
    const items = Array.isArray(paths) ? paths : [];
    for (let i = 0; i < items.length; i += READ_BATCH) {
      const batch = items.slice(i, i + READ_BATCH);
      const part = await Promise.all(batch.map(async (p) => {
        if (!isPathAllowed(p)) return { path: p, ok: false, reason: 'forbidden' };
        try {
          const text = await fs.promises.readFile(p, 'utf-8');
          return { path: p, text, ok: true };
        } catch (e) {
          return { path: p, ok: false, reason: e.message };
        }
      }));
      results.push(...part);
      if (i + READ_BATCH < items.length) await yieldToEventLoop();
    }
    return results;
  });

  ipcMain.handle('files:readEmbeddedBatch', async (event, paths) => {
    // paths: [{ path, size, mtime }] —— size 供自适应窗口计算读头长度（兼容纯字符串数组）
    const results = [];
    const items = Array.isArray(paths) ? paths : [];
    for (let i = 0; i < items.length; i += READ_BATCH) {
      const batch = items.slice(i, i + READ_BATCH);
      const part = await Promise.all(batch.map(async (item) => {
        const p = (typeof item === 'string' ? item : (item && item.path)) || '';
        const size = (item && typeof item === 'object') ? (item.size || 0) : 0;
        if (!isPathAllowed(p)) return { path: p, ok: false, reason: 'forbidden' };
        try {
          const data = await readPngEmbeddedFromFile(p, size);
          return { path: p, data: data || null, ok: true };
        } catch (e) {
          return { path: p, ok: false, reason: e.message };
        }
      }));
      results.push(...part);
      if (i + READ_BATCH < items.length) await yieldToEventLoop();
    }
    return results;
  });

  // IPC：获取所有存在的盘符 (Windows 专属 C:, D:, E: ...)
  ipcMain.handle('get-windows-drives', async () => {
    const drives = [];
    for (let i = 67; i <= 90; i++) { // 从 C (67) 遍历到 Z (90)
      const drive = String.fromCharCode(i) + ':' + '\\';
      try {
        await fs.promises.access(drive, fs.constants.R_OK);
        drives.push(drive);
      } catch (e) { /* 盘符不存在 */ }
    }
    return drives;
  });

  // ================= [ 🛰️ 全盘打捞 V3：真伪卡鉴定引擎 ] =================
  // 旧版仅按「扩展名 + 体积」判定，壁纸/截图/游戏贴图大量混入（假阳性泛滥）。
  // V3 在遍历后追加黄金标准验证：PNG 必须内嵌合法 chara/ccv3 数据块、JSON 必须是
  // 角色卡结构、WebP 必须含可解码的 base64 卡数据。
  // IO 优化：先读头/尾 64KB 做特征预筛（'chara'/'ccv3'/'eyJ' 字节串），命中才
  // 完整读入做块级精确解析——普通图片只付出 128KB IO 即被剔除，不为垃圾付全文件成本。
  const VALIDATE_HEAD_BYTES = 64 * 1024;
  const VALIDATE_TAIL_BYTES = 64 * 1024;
  const VALIDATE_BATCH = 32;       // 验证阶段单批并发（IO 密集，防句柄爆炸）
  const VALIDATE_REPORT_EVERY = 8; // 每 N 批上报一次进度（防消息洪泛）

  // 读取文件指定窗口 [start, start+length)，越界自动钳制；失败返回 null
  async function readFileWindow(filePath, start, length) {
    const fh = await fs.promises.open(filePath, 'r');
    try {
      const size = (await fh.stat()).size;
      const startPos = Math.max(0, Math.min(start, Math.max(0, size - 1)));
      const readLen = Math.min(length, size - startPos);
      if (readLen <= 0) return null;
      const buf = Buffer.alloc(readLen);
      await fh.read(buf, 0, readLen, startPos);
      return buf;
    } finally {
      await fh.close().catch(() => { });
    }
  }

  // WebP 等无块结构格式：扫 eyJ 开头的 base64 段并解码验证（与前端 deepScanForJSON 同思路）
  function tryDecodeEmbeddedCard(buf) {
    try {
      const latin = buf.toString('latin1');
      const m = latin.match(/(eyJ[A-Za-z0-9+/=]{100,})/);
      if (!m) return null;
      const obj = JSON.parse(Buffer.from(m[1], 'base64').toString('utf-8'));
      return getCardName(obj) ? obj : null;
    } catch (e) { return null; }
  }

  // JSON 对象是否为角色卡结构（必须有角色名；排除纯世界书）
  function isCardJsonObject(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    if (obj.entries && typeof obj.entries === 'object') return false; // 世界书（数组或字典形态）
    return !!getCardName(obj);
  }

  /**
   * 验证单个候选文件是否为真角色卡（全盘打捞核心判定）
   * @returns {Promise<{path,fileName,name,kind,size}|null>} 真卡返回描述对象，否则 null
   */
  async function validateCardFile(filePath) {
    try {
      const st = await fs.promises.stat(filePath);
      if (!st.isFile() || st.size === 0) return null;
      const ext = path.extname(filePath).toLowerCase();

      // ① JSON 卡：完整读取解析（角色卡 JSON 一般仅几十 KB～几 MB）
      if (ext === '.json') {
        const text = await fs.promises.readFile(filePath, 'utf-8');
        const obj = JSON.parse(text.replace(/^\uFEFF/, ''));
        if (!isCardJsonObject(obj)) return null;
        return { path: filePath, fileName: path.basename(filePath), name: getCardName(obj), kind: 'json', size: st.size };
      }

      // ② 图片卡（PNG / WebP）：头尾特征预筛 → 命中才完整读入做块级精确解析
      const head = await readFileWindow(filePath, 0, VALIDATE_HEAD_BYTES);
      if (!head) return null;
      const probe = head.toString('latin1');
      let hit = probe.includes('chara') || probe.includes('ccv3') || probe.includes('eyJ');
      if (!hit && st.size > VALIDATE_HEAD_BYTES + VALIDATE_TAIL_BYTES) {
        // 头部无特征的大文件：查尾部（tEXt 数据块允许位于 IEND 前，部分工具写在文件末尾）
        const tail = await readFileWindow(filePath, st.size - VALIDATE_TAIL_BYTES, VALIDATE_TAIL_BYTES);
        if (tail) {
          const t = tail.toString('latin1');
          hit = t.includes('chara') || t.includes('ccv3') || t.includes('eyJ');
        }
      }
      if (!hit) return null; // 头尾 128KB 均无内嵌数据特征 → 判定非角色卡（覆盖标准卡 99.9%）

      // 特征命中 → 完整读入，块级精确解析（杜绝字节巧合误判）
      const buf = await fs.promises.readFile(filePath);
      if (isPNGBuffer(buf)) {
        const card = readTavernPNGChunk(buf);
        const name = card ? getCardName(card) : '';
        if (!name) return null; // 有块结构但无角色名 → 视为伪卡
        return { path: filePath, fileName: path.basename(filePath), name, kind: 'png', size: st.size };
      }
      const embedded = tryDecodeEmbeddedCard(buf); // WebP / 异常 PNG 深扫兜底
      if (embedded) {
        return { path: filePath, fileName: path.basename(filePath), name: getCardName(embedded), kind: 'webp', size: st.size };
      }
      return null;
    } catch (e) {
      return null; // 读取失败/损坏文件一律视为非卡，不中断批次
    }
  }

  // IPC：指定文件夹/盘符扫描（未传路径时弹出原生文件夹选择器；useSizeFilter 控制体积过滤开关）
  // 🔧 V3.1 excludeLibraryPath：当前角色库路径——库内文件与「与库名重名」的文件不再计入结果
  //    （旧版扫整盘会把库内几千张卡也当"打捞成果"，收编时全部同名跳过 → 看起来像导入失败）
  ipcMain.handle('scan-target-folder', async (event, targetPath, useSizeFilter, excludeLibraryPath) => {
    let folderToScan = targetPath;
    let trustedByDialog = false;

    // 没有传入路径 → 弹出原生文件夹选择器（系统对话框需真实用户点击，天然可信）
    if (!folderToScan) {
      const result = await dialog.showOpenDialog({
        properties: ['openDirectory'],
        title: '选择要扫描的磁盘或文件夹'
      });
      if (result.canceled || result.filePaths.length === 0) return [];
      folderToScan = result.filePaths[0];
      trustedByDialog = true;
    } else {
      // 【安全修复】直接传入路径的唯一合法场景是「点击盘符按钮扫描整个磁盘」：
      // 严格限定为纯盘符格式（如 C: 或 C:\），拒绝任意子目录字符串，
      // 防止脚本借 scan-target-folder 传任意路径实现白名单自扩权
      if (!/^[A-Za-z]:\\?$/.test(folderToScan)) {
        return { path: null, files: [], error: '非法路径参数' };
      }
      trustedByDialog = true; // 盘符格式已收紧，视为可信授权
    }

    // 【安全修复】仅可信来源（真实对话框 或 合法纯盘符）才加入白名单
    // 🔧 先记录该目录是否原本已授权（库根目录在 L2531 已加入白名单），
    // 只回收我们本次临时添加的授权——无条件回收会把库根/盘根误删，全库瘫痪
    const preAuthorized = isPathAllowed(folderToScan);
    if (trustedByDialog) addAllowedRoot(folderToScan);

    event.sender.send('scan-progress', { status: `正在急速遍历: ${folderToScan}`, count: 0 });
    // 将 useSizeFilter 传递给扫描引擎
    const candidates = await scanDirectoryForCards(folderToScan, event, { count: 0 }, useSizeFilter);

    // ===== 🛰️ V3.1 库内排除：先剔除「已在当前库」的文件，再进入真伪鉴定 =====
    // 双规则（与收编的同名跳过口径一致）：① 路径在库目录树内；② 文件名与库内任意文件重名
    // （酒馆推送拷贝/ST 备份等同名副本一并排除，杜绝"扫出一堆自家卡"）
    let libRoot = null;
    const libNames = new Set();
    if (excludeLibraryPath && typeof excludeLibraryPath === 'string') {
      try {
        const rp = path.resolve(excludeLibraryPath);
        if (fs.existsSync(rp) && fs.statSync(rp).isDirectory()) {
          libRoot = rp;
          // 🛡️ v1.8.5：visited 集合防符号链接/junction 环路（同 wb:scan walk）
          const visitedLibDirs = new Set();
          const walkLib = async (dir) => {
            let realDir;
            try { realDir = fs.realpathSync(dir); } catch (e) { return; }
            if (visitedLibDirs.has(realDir)) return;
            visitedLibDirs.add(realDir);
            const items = await fs.promises.readdir(dir, { withFileTypes: true });
            for (const it of items) {
              if (it.name.startsWith('.')) continue; // 跳过 .bak_history/.trash 等隐藏目录
              const fp = path.join(dir, it.name);
              if (it.isDirectory()) await walkLib(fp);
              else libNames.add(it.name);
            }
          };
          await walkLib(rp);
        }
      } catch (e) { libRoot = null; } // 库目录不可读时放弃排除（宁可多报不漏报）
    }
    let inLibrary = 0;
    const toValidate = [];
    for (const p of candidates) {
      let rp = null;
      try { rp = path.resolve(p); } catch (e) { /* 非法路径交给验证阶段丢弃 */ }
      if (rp && libRoot && isPathUnder(rp, libRoot)) { inLibrary++; continue; }
      if (libNames.size > 0 && libNames.has(path.basename(p))) { inLibrary++; continue; }
      toValidate.push(p);
    }

    // ===== 🛰️ V3 验证阶段：对候选做真伪鉴定（黄金标准：内嵌 chara/ccv3 数据块） =====
    // 旧版直接返回候选 → 壁纸/截图/UI贴图大量混入。现逐个验证，只放行真卡。
    const validated = [];
    const total = toValidate.length;
    for (let i = 0; i < total; i += VALIDATE_BATCH) {
      const batch = toValidate.slice(i, i + VALIDATE_BATCH);
      const results = await Promise.all(batch.map(p => validateCardFile(p)));
      for (const r of results) {
        if (r) validated.push(r);
      }
      if ((i / VALIDATE_BATCH) % VALIDATE_REPORT_EVERY === 0 || i + VALIDATE_BATCH >= total) {
        event.sender.send('scan-progress', {
          status: `🔬 真伪鉴定中... ${Math.min(i + VALIDATE_BATCH, total)}/${total}（已确认 ${validated.length} 张新真卡${inLibrary > 0 ? `，另跳过 ${inLibrary} 张已在库` : ''}）`,
          count: validated.length
        });
      }
    }

    // 【安全修复】盘符级授权用后即收：全盘扫描是只读行为，结束立即撤销，
    // 防止渲染层被注入后借驻留的整盘 root 越权读写。
    // 🔧 但不回收原本就有的授权（库在盘根时 D:\ 是合法库根，撤了就全瘫）
    if (/^[A-Za-z]:\\?$/.test(folderToScan) && !preAuthorized) {
      removeAllowedRoot(folderToScan);
    }
    return { path: folderToScan, files: validated, scanned: candidates.length, rejected: total - validated.length, inLibrary };
  });

  // IPC：唤起系统资源管理器打开指定路径（.bak_history / .trash 等）
  ipcMain.handle('system:openPath', async (event, targetPath) => {
    try {
      if (!targetPath) return { success: false, error: '路径为空。' };
      // 相对路径转为绝对路径（相对项目根目录）；绝对路径原样使用
      const fullPath = path.isAbsolute(targetPath) ? targetPath : path.join(__dirname, targetPath);
      // 【安全加固】仅放行白名单内的路径（库内 .bak_history/.trash 与 userData 均已在白名单）
      if (!isPathAllowed(fullPath)) return forbidden();
      // 目录不存在则自动创建（防御：仅当非文件路径时自动建目录，避免把 "1.png" 这类文件路径误建成文件夹）
      if (!fs.existsSync(fullPath) && !path.extname(fullPath)) {
        fs.mkdirSync(fullPath, { recursive: true });
      }
      // 【修复】安全化：目录用 openPath 直接打开窗口；文件一律用 showItemInFolder 高亮定位，绝不执行（防恶意 .exe/.bat 被 openPath 运行）
      let isDir = false;
      try { isDir = fs.statSync(fullPath).isDirectory(); } catch (e) { /* 路径不存在或无法读取 */ }
      if (isDir) {
        const err = await shell.openPath(fullPath);
        return err ? { success: false, error: err } : { success: true };
      }
      shell.showItemInFolder(fullPath);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // IPC：推送角色卡到酒馆（经主进程以 multipart/form-data 上传，绕过渲染进程 CORS 限制）
  // 酒馆导入端点：POST {tavernUrl}/api/characters/import，字段名 avatar
  ipcMain.handle('tavern:push', async (event, { tavernUrl, cardPath, cardName, apiKey }) => {
    try {
      const baseUrl = String(tavernUrl || '').trim().replace(/\/+$/, '');
      if (!baseUrl) return { success: false, error: '酒馆地址为空' };
      // 【安全加固】源卡片必须在白名单内
      if (!isPathAllowed(cardPath)) return forbidden();
      if (!cardPath || !fs.existsSync(cardPath)) return { success: false, error: '卡片文件不存在: ' + cardPath };

      const importUrl = baseUrl + '/api/characters/import';
      const fileBuf = fs.readFileSync(cardPath);
      const blob = new Blob([fileBuf]);
      const form = new FormData();
      // 用卡片名作为上传文件名（保留原扩展名），酒馆导入后即为该角色名
      const ext = path.extname(cardPath) || '.png';
      const safeName = String(cardName || path.basename(cardPath, ext) || 'card').replace(/[\\/:*?"<>|]/g, '_');
      form.append('avatar', blob, safeName + ext);

      // 若酒馆设置了 API 密码，需携带 Bearer 鉴权
      const headers = {};
      if (apiKey && apiKey.trim()) headers['Authorization'] = `Bearer ${apiKey.trim()}`;

      const response = await fetchWithRetry(importUrl, { method: 'POST', headers, body: form });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        if (response.status === 403) {
          return { success: false, error: 'HTTP 403 Forbidden：请确认酒馆已开启 API 扩展（设置 → Extensions → API → 启用），并检查 API 密码是否正确。' };
        }
        return { success: false, error: `HTTP ${response.status}: ${String(text).slice(0, 300)}` };
      }
      const text = await response.text();
      return { success: true, data: text };
    } catch (e) {
      console.error('推送酒馆失败:', e);
      return { success: false, error: e.message };
    }
  });

  // IPC：酒馆路径智能嗅探（遍历常见位置，通过 server.js + public 指纹验证）
  ipcMain.handle('tavern:autoDetectPath', async () => {
    const homeDir = os.homedir(); // 当前用户家目录 (C:\Users\Username)

    // 罗列绝大多数用户习惯放置酒馆的常见路径
    const candidatePaths = [
      path.join(homeDir, 'Desktop', 'SillyTavern'),
      path.join(homeDir, 'Desktop', 'SillyTavern-main'),
      path.join(homeDir, 'Downloads', 'SillyTavern'),
      path.join(homeDir, 'Downloads', 'SillyTavern-main'),
      path.join(homeDir, 'Documents', 'SillyTavern'),
      path.join(homeDir, 'Documents', 'SillyTavern-main'),
      'C:\\SillyTavern',
      'D:\\SillyTavern',
      'E:\\SillyTavern'
    ];

    // 遍历路径，通过“指纹文件”验证是否真的是酒馆目录
    for (const testPath of candidatePaths) {
      try {
        // 酒馆目录的独特特征：根目录下一定有 server.js 并且有 public 文件夹
        const hasServerJs = fs.existsSync(path.join(testPath, 'server.js'));
        const hasPublicDir = fs.existsSync(path.join(testPath, 'public'));
        if (hasServerJs && hasPublicDir) {
          // 【安全加固】探测到的酒馆根目录加入白名单（pushDir 直推用）
          addAllowedRoot(testPath);
          console.log('✅ 智能嗅探到酒馆路径:', testPath);
          return testPath;
        }
      } catch (e) {
        // 忽略没有权限访问的文件夹报错
        continue;
      }
    }
    return null; // 未找到
  });

  // IPC：通用选择文件夹对话框（用于绑定酒馆本地根目录）
  ipcMain.handle('dialog:selectGenericFolder', async () => {
    // ⚠️ AR-77：必须挂到主窗口上（第二个参数）。不传 parent 时对话框不与主窗口关联，
    //    在窗口最大化 / 置顶场景下会跑到主窗口**后面**，用户感知就是「点了没反应」。
    const win = (mainWindow && !mainWindow.isDestroyed()) ? mainWindow : null;
    const opts = {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择酒馆安装位置（可在此新建文件夹）'
    };
    const { canceled, filePaths } = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    if (canceled || filePaths.length === 0) return null;
    // 【安全加固】用户选定的酒馆根目录加入白名单
    addAllowedRoot(filePaths[0]);
    return filePaths[0]; // 只返回纯字符串路径
  });

  // IPC：选择自定义卡库目录（TT 酒馆等任意角色卡目录）
  ipcMain.handle('dialog:selectPushFolder', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: '选择自定义角色卡库目录'
    });
    if (canceled || filePaths.length === 0) return null;
    addAllowedRoot(filePaths[0]);
    return filePaths[0];
  });

  // IPC：物理跨目录拷贝卡片到酒馆 characters 目录（本地直推，无需 API / 无 CORS / 无 403）
  ipcMain.handle('tavern:pushDir', async (event, sourcePaths, stRootPath) => {
    try {
      // 【安全修复】不再无条件 addAllowedRoot(stRootPath)：
      // ① 已在白名单（本次会话经 dialog:selectGenericFolder / autoDetectPath 真实来源加入）→ 直接通过
      // ② 未在白名单（如重启后从持久化设置读取的酒馆路径）→ 必须通过酒馆指纹验证
      //    （server.js + public 目录同时存在）才信任并加入白名单，堵死任意路径自扩权后门
      if (!isPathAllowed(stRootPath)) {
        const hasServerJs = fs.existsSync(path.join(stRootPath, 'server.js'));
        const hasPublicDir = fs.existsSync(path.join(stRootPath, 'public'));
        if (!hasServerJs || !hasPublicDir) return forbidden();
        addAllowedRoot(stRootPath);
      }
      for (const src of (Array.isArray(sourcePaths) ? sourcePaths : [])) {
        if (!isPathAllowed(src)) return forbidden();
      }
      if (!fs.existsSync(stRootPath)) return { success: false, error: '无效的酒馆根目录路径' };

      // 智能兼容：新版酒馆(多用户结构) 和 老版酒馆 的角色存储路径
      const newDataDir = path.join(stRootPath, 'data', 'default-user', 'characters');
      const oldDataDir = path.join(stRootPath, 'public', 'characters');

      let targetDir = '';
      if (fs.existsSync(newDataDir)) targetDir = newDataDir;
      else if (fs.existsSync(oldDataDir)) targetDir = oldDataDir;
      else return { success: false, error: '未找到 characters 文件夹，请确认选择的是 SillyTavern 根目录！' };

      let count = 0;
      const overwritten = [];
      const trashDir = path.join(app.getPath('userData'), 'jsTavern_Trash');
      await fs.promises.mkdir(trashDir, { recursive: true }).catch(() => { });
      // 🔧 v1.8.5 修复：回收站命名加序号 —— 批量推送同名文件（不同子目录的同名卡）
      //    或同毫秒多文件回收时 `${Date.now()}_${fileName}` 撞车互相覆盖，
      //    被回收的原件实际丢失一个（sys:trashFiles 已修同款，此处补齐）
      let trashSeq = 0;
      for (const src of (Array.isArray(sourcePaths) ? sourcePaths : [])) {
        if (!fs.existsSync(src)) continue;
        const fileName = path.basename(src);
        const dest = path.join(targetDir, fileName);
        if (fs.existsSync(dest)) {
          try {
            const trashDest = path.join(trashDir, `${Date.now()}_${++trashSeq}_${fileName}`);
            try {
              await fs.promises.rename(dest, trashDest);
            } catch (ex) {
              if (ex && ex.code === 'EXDEV') {
                // 🔧 跨盘（酒馆不在系统盘）：复制进回收站后删除，与 trashFiles 同策略
                await fs.promises.copyFile(dest, trashDest);
                await fs.promises.unlink(dest);
              } else {
                throw ex;
              }
            }
            overwritten.push(fileName);
          } catch (backupErr) {
            continue; // 备份失败绝不裸覆盖，跳过该卡
          }
        }
        fs.copyFileSync(src, dest);
        count++;
      }
      return { success: true, count, overwritten };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // IPC：物理拷贝卡片到任意自定义卡库目录（目标目录必须已通过弹窗显式授权）
  ipcMain.handle('library:pushToFolder', async (event, sourcePaths, targetDir) => {
    try {
      if (!targetDir || typeof targetDir !== 'string') return { success: false, error: '目标卡库目录为空' };
      // 【安全加固】对齐 tavern:pushDir / wb:scan 的白名单自扩权后门修复（v1.8.5 同款）：
      //   旧版对「任意已存在目录」无条件 addAllowedRoot —— 被注入的渲染层脚本可把库内文件
      //   写入任意目录，并借本 handler 把任意目录树塞进白名单，整个 isPathAllowed 安全模型被穿透。
      //   现在：目标目录必须在白名单内（本会话经 dialog:selectPushFolder 弹窗真实选择加入），
      //   否则一律拒绝；前端收到「路径越界，操作被拒绝」后引导用户重新弹窗选择该目录。
      if (!isPathAllowed(targetDir)) return forbidden();
      if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
        return { success: false, error: '目标卡库目录不存在或不是文件夹' };
      }
      for (const src of (Array.isArray(sourcePaths) ? sourcePaths : [])) {
        if (!isPathAllowed(src)) return forbidden();
      }

      let count = 0;
      const overwritten = [];
      const trashDir = path.join(app.getPath('userData'), 'jsTavern_Trash');
      await fs.promises.mkdir(trashDir, { recursive: true }).catch(() => { });
      let trashSeq = 0;

      for (const src of (Array.isArray(sourcePaths) ? sourcePaths : [])) {
        if (!src || !fs.existsSync(src)) continue;
        const fileName = path.basename(src);
        const dest = path.join(targetDir, fileName);
        if (fs.existsSync(dest)) {
          try {
            const trashDest = path.join(trashDir, `${Date.now()}_${++trashSeq}_${fileName}`);
            try {
              await fs.promises.rename(dest, trashDest);
            } catch (ex) {
              if (ex && ex.code === 'EXDEV') {
                await fs.promises.copyFile(dest, trashDest);
                await fs.promises.unlink(dest);
              } else {
                throw ex;
              }
            }
            overwritten.push(fileName);
          } catch (backupErr) {
            continue;
          }
        }
        fs.copyFileSync(src, dest);
        count++;
      }
      return { success: true, count, overwritten };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // IPC：原生消息对话框（替代 alert）
  ipcMain.handle('dialog:showMessage', async (event, options) => {
    // 🧪 e2e/探针专用（默认关闭）：`JSK_TEST_CONFIRM=1` 时「确认类/提示类」弹窗直接应答、不弹模态窗，
    //    供 CDP 探针无人值守跑通「清理」全链路（scripts/probes/_probe-dedupe-p1.mjs）。
    //    · question → 按 defaultId（默认 1=确定）；error/warning → 静默（默认 0）——模态窗会干扰 CDP 自动化
    //    ⚠️ 仅此环境变量开启时生效；正常运行（未设变量）行为**完全不变**。
    if (process.env.JSK_TEST_CONFIRM === '1' && options && ['question', 'error', 'warning'].includes(options.type)) {
      return { response: options.type === 'question' ? (Number.isInteger(options.defaultId) ? options.defaultId : 1) : 0 };
    }
    // 🛡️ 类型规范化：Electron showMessageBox 仅接受 none/info/error/question/warning；
    //   渲染层 nativeAlert 会传 'success' 等业务类型，直接透传会抛 "Invalid message box type" 导致弹窗失败
    const allowed = ['none', 'info', 'error', 'question', 'warning'];
    const opts = { ...(options || {}) };
    if (!allowed.includes(opts.type)) opts.type = 'info'; // success 等业务类型归一到 info
    return await dialog.showMessageBox(opts);
  });

  // IPC：系统级拖拽复制文件到库
  // 🚀 v2.0 修复：异步化 + 并发复制 —— 旧版 fs.copyFileSync 循环万次阻塞主进程
  //    事件循环（拖拽/文件菜单批量导入 1 万张时窗口「未响应」）。现按 COPY_CONCURRENCY
  //    分批并发 fs.promises.copyFile，批间让出事件循环；同名跳过与返回值语义不变。
  const COPY_CONCURRENCY = 32;
  ipcMain.handle('file:copyToLibrary', async (event, sourcePaths, targetFolder) => {
    const copiedFiles = [];
    // 【安全加固】目标必须落在白名单内（卡片库）；源为拖拽授权，不做限制
    if (!isPathAllowed(targetFolder)) return copiedFiles;
    const items = Array.isArray(sourcePaths) ? sourcePaths : [];
    for (let i = 0; i < items.length; i += COPY_CONCURRENCY) {
      const batch = items.slice(i, i + COPY_CONCURRENCY);
      const part = await Promise.all(batch.map(async (src) => {
        try {
          // 确保拖入的是支持的文件格式
          if (!src.match(/\.(png|webp|json)$/i)) return null;

          const fileName = path.basename(src);
          const dest = path.join(targetFolder, fileName);

          // 如果目标文件夹中没有同名文件，则进行复制
          if (!fs.existsSync(dest)) {
            await fs.promises.copyFile(src, dest);
            return dest;
          }
        } catch (e) {
          console.error('复制文件失败:', e);
        }
        return null;
      }));
      for (const dest of part) if (dest) copiedFiles.push(dest);
      if (i + COPY_CONCURRENCY < items.length) await yieldToEventLoop();
    }
    return copiedFiles; // 返回成功复制的文件路径数组
  });

  // ==========================================
  // ==========================================
  // 🗂️ 拖拽导入分流：把「世界书 / 预设」JSON 落到各自库目录
  //
  // 🐞 2026-10-25（用户实测「拖动导入世界书是角色卡，预设也是角色卡；导入后预设库没有、角色卡库也没有」）：
  //    旧拖拽只走 file:copyToLibrary → 全部复制进**卡库**，而解析层会拒掉非角色卡
  //    ⇒ 世界书/预设变成卡库里的垃圾文件，各自的库毫无变化。
  //    本通道按"目标库目录"落盘：写入 dirPath，自动处理重名（加 (2)/(3) 后缀），绝不覆盖。
  //
  // ⚠️ 安全：目标目录必须已在白名单内（用户通过「选择目录」授权过）。
  // ==========================================
  ipcMain.handle('file:importJsonToDir', async (event, { dirPath, items }) => {
    const out = { success: true, saved: [], skipped: [], error: '' };
    try {
      if (!dirPath) { out.success = false; out.error = '目标目录为空'; return out; }
      if (!isPathAllowed(dirPath)) { out.success = false; out.error = '目标目录未授权（请先用「选择目录」打开一次该库）'; return out; }
      if (!fs.existsSync(dirPath)) { out.success = false; out.error = '目标目录不存在'; return out; }
      const list = Array.isArray(items) ? items : [];
      for (const it of list) {
        try {
          const rawName = String((it && it.name) || '未命名.json');
          // 只保留文件名，防路径穿越
          const baseName = path.basename(rawName).replace(/[\\/:*?"<>|]/g, '_');
          const finalBase = /\.json$/i.test(baseName) ? baseName : `${baseName}.json`;

          // 内容：优先用原文件字节（保证一字不改），拿不到再用 data 重新序列化
          // ⚠️ 源文件同样只允许 .json（与 peekJsonForDrop 同口径），防止被诱导复制任意文件进库
          let content = null;
          if (it && typeof it.path === 'string' && it.path && /\.json$/i.test(it.path) && fs.existsSync(it.path)) {
            content = await fs.promises.readFile(it.path);
          } else if (it && it.data && typeof it.data === 'object') {
            content = Buffer.from(JSON.stringify(it.data, null, 4), 'utf-8');
          } else {
            out.skipped.push({ name: rawName, reason: '无内容' });
            continue;
          }

          // 🐞 2026-10-25 用户实测「可以无限拖动同一个文件进库」：
          //    旧逻辑遇到重名一律加 (2)/(3) 后缀 ⇒ 同一个文件拖 10 次就多出 10 份完全相同的副本。
          //    修：**内容相同即为重复**，直接跳过（不改名、不写入）。
          //    判据用字节完全相等（Buffer.equals），比文本比较更严格且不受换行/编码影响。
          let target = path.join(dirPath, finalBase);
          if (fs.existsSync(target)) {
            const existing = await fs.promises.readFile(target);
            if (existing.equals(content)) {
              out.skipped.push({ name: rawName, reason: '文件已存在（内容相同）' });
              continue;
            }
            // 同名但内容不同：仍保留加后缀的策略（用户可能真的想保留两个版本）
            const stem = finalBase.replace(/\.json$/i, '');
            let n = 2;
            while (fs.existsSync(target) && n < 1000) {
              target = path.join(dirPath, `${stem} (${n}).json`);
              n++;
            }
            if (fs.existsSync(target)) { out.skipped.push({ name: rawName, reason: '同名文件过多' }); continue; }
            // 后缀文件也可能与本次内容相同（之前拖过同样内容），再查一次
            try {
              const again = await fs.promises.readFile(target);
              if (again.equals(content)) {
                out.skipped.push({ name: rawName, reason: '文件已存在（内容相同）' });
                continue;
              }
            } catch (e) { /* 读不到就当新文件 */ }
          }

          await fs.promises.writeFile(target, content);
          out.saved.push(path.basename(target));
        } catch (err) {
          out.skipped.push({ name: String((it && it.name) || '?'), reason: err.message });
        }
      }
    } catch (err) {
      out.success = false;
      out.error = err.message;
    }
    return out;
  });

  // ==========================================
  // 🧩 拖拽导入插件 / 脚本：把文件复制到插件库目录
  //
  // 🐞 2026-10-25 用户实测「拖动功能不能识别脚本文件导入」：
  //    旧分流只认角色卡/世界书/预设，脚本（.js、JSON 脚本、扩展 manifest、正则、QR、配置）
  //    全被当角色卡 → 被 parseAndAddCard 拒绝 → 看起来「拖了没反应」。
  //    用户明确说明「脚本 = 插件库，只是名字叫法不同」⇒ 这些统一落到插件库。
  //
  // 与 file:importJsonToDir 的区别：**不限扩展名**（插件可能是 .js/.css/.html/图片资源）。
  // ⚠️ 安全：目标目录必须在白名单内；源文件只允许常见脚本/资源扩展名（防被诱导复制任意文件）。
  // ⚠️ 幂等：同内容文件已存在则跳过（避免「无限拖动同一个文件」重复入库）。
  ipcMain.handle('file:importPluginFiles', async (event, { dirPath, items }) => {
    const out = { success: true, saved: [], skipped: [], error: '' };
    try {
      if (!dirPath) { out.success = false; out.error = '目标目录为空'; return out; }
      if (!isPathAllowed(dirPath)) { out.success = false; out.error = '目标目录未授权（请先用「打开插件目录」选择一次）'; return out; }
      if (!fs.existsSync(dirPath)) { out.success = false; out.error = '目标目录不存在'; return out; }

      // 允许的插件源文件扩展名（脚本 + 常见静态资源）
      const ALLOWED = /\.(js|mjs|cjs|json|css|html|htm|txt|md|png|jpe?g|webp|gif|svg|woff2?|ttf|otf)$/i;
      const list = Array.isArray(items) ? items : [];

      for (const it of list) {
        try {
          const srcPath = String((it && it.path) || '');
          if (!srcPath || !fs.existsSync(srcPath)) { out.skipped.push({ name: (it && it.name) || '?', reason: '源文件不存在' }); continue; }
          const st = await fs.promises.stat(srcPath);
          if (!st.isFile()) { out.skipped.push({ name: path.basename(srcPath), reason: '不是文件' }); continue; }
          if (!ALLOWED.test(srcPath)) { out.skipped.push({ name: path.basename(srcPath), reason: '不支持的插件文件类型' }); continue; }

          const baseName = path.basename(srcPath).replace(/[\\/:*?"<>|]/g, '_');
          const content = await fs.promises.readFile(srcPath);

          let target = path.join(dirPath, baseName);
          if (fs.existsSync(target)) {
            // 内容相同 ⇒ 跳过（幂等，防重复拖拽产生副本）
            try {
              const existing = await fs.promises.readFile(target);
              if (existing.equals(content)) { out.skipped.push({ name: baseName, reason: '文件已存在（内容相同）' }); continue; }
            } catch (e) { /* 读不到当新文件 */ }
            // 内容不同 ⇒ 加后缀保留两份
            const ext = path.extname(baseName);
            const stem = baseName.slice(0, baseName.length - ext.length);
            let n = 2;
            while (fs.existsSync(target) && n < 1000) {
              target = path.join(dirPath, `${stem} (${n})${ext}`);
              n++;
            }
            if (fs.existsSync(target)) { out.skipped.push({ name: baseName, reason: '同名文件过多' }); continue; }
          }

          await fs.promises.writeFile(target, content);
          out.saved.push(path.basename(target));
        } catch (err) {
          out.skipped.push({ name: String((it && it.name) || '?'), reason: err.message });
        }
      }
    } catch (err) {
      out.success = false;
      out.error = err.message;
    }
    return out;
  });

  // 🚀 全盘检索专属：外部卡片强行收编引擎
  // 全盘扫描找到的卡片可能散布在白名单之外的任意磁盘角落，
  // 该通道只校验【目标】必须是白名单内的卡片库，源路径为检索结果不校验。
  // ⚠️ 安全增强：同名文件跳过（绝不覆盖已有卡片）；格式白名单 + 目标白名单双重拦截。
  // ==========================================
  ipcMain.handle('sys:importExternalCards', async (event, sourceFiles, destFolder) => {
    try {
      // 1. 严格校验目标文件夹（必须是白名单内的卡片库）
      if (!isPathAllowed(destFolder)) {
        throw new Error('安全拦截：目标导入路径不在合法的卡片库范围内！');
      }
      // 2. 确保目标文件夹存在
      if (!fs.existsSync(destFolder) || !fs.statSync(destFolder).isDirectory()) {
        throw new Error('目标导入文件夹不存在或不是目录！');
      }

      const copiedList = [];
      const skippedList = [];
      const failedList = [];

      for (const file of sourceFiles) {
        // 兼容全盘打捞 V3 返回的验证对象 { path, name, kind } 或纯字符串
        const srcPath = (typeof file === 'string' ? file : (file && file.path)) || '';
        if (!srcPath) continue;
        // 源路径存在性检查（不存在/被占用则跳过，不中断整体）
        try {
          const st = await fs.promises.stat(srcPath);
          if (!st.isFile()) continue;
        } catch (e) { continue; }

        const fileName = path.basename(srcPath);
        // 格式白名单（与全盘扫描/拖拽一致）
        if (!/\.(png|webp|json)$/i.test(fileName)) continue;

        const destPath = path.join(destFolder, fileName);
        // 同名文件跳过（绝不覆盖用户已有卡片），记录到 skippedList 便于前端提示
        try {
          if (fs.existsSync(destPath)) {
            skippedList.push(fileName);
            continue;
          }
        } catch (e) { /* existsSync 异常按不存在处理，交给下方 copy 报错 */ }

        // 3. 执行物理拷贝（源路径为全盘检索结果，属用户主动授权，不做白名单限制）
        // 🔧 单文件失败记入 failedList 继续后续（旧版异常直接中断整批 → 部分导入无明细）
        // 🔧 全程 fs.promises：几千张卡的批量收编不再冻结主进程消息循环
        try {
          await fs.promises.copyFile(srcPath, destPath);
          copiedList.push(destPath);
        } catch (copyErr) {
          failedList.push({ path: srcPath, error: copyErr.message });
        }
      }

      return { success: true, copied: copiedList, skipped: skippedList, failed: failedList };
    } catch (err) {
      console.error('收编外部卡片失败:', err);
      return { success: false, error: err.message };
    }
  });

  // 📸 快照配置更新（设置面板动态更新开关/冷却/最大保留数）
  ipcMain.handle('settings:updateSnapshotConfig', (event, config) => {
    if (config && typeof config === 'object') {
      if (typeof config.enabled === 'boolean') snapshotConfig.enabled = config.enabled;
      const interval = Number(config.intervalMinutes);
      if (!Number.isNaN(interval) && interval >= 0) snapshotConfig.intervalMinutes = interval;
      const max = Number(config.maxSnapshots);
      if (!Number.isNaN(max) && max >= 0) snapshotConfig.maxSnapshots = max;
    }
    saveSnapshotConfig(); // 🔧 持久化，避免重启后回到默认 true
    return { success: true, config: snapshotConfig };
  });

  // 📸 换角色卡图：选择新立绘，内嵌原卡数据，校验 + 自动校准后落盘
  ipcMain.handle('card:replaceImage', async (event, { cardPath, cardJson } = {}) => {
    try {
      if (!cardPath || typeof cardPath !== 'string' || !isPathAllowed(cardPath)) return forbidden();
      if (!fs.existsSync(cardPath)) return { success: false, error: '卡片文件不存在: ' + cardPath };

      // 1. 弹窗选择新图片（用户对话框选择，天然可信）
      const { canceled, filePaths } = await dialog.showOpenDialog({
        properties: ['openFile'],
        title: '选择新的角色立绘图片',
        filters: [{ name: '图片', extensions: ['png', 'webp', 'jpg', 'jpeg'] }]
      });
      if (canceled || filePaths.length === 0) return { success: false, error: '用户取消操作' };
      const newImagePath = filePaths[0];
      const imgDir = path.dirname(newImagePath);
      // 🔧 仅当该目录原本不在白名单时才「临时授权 + 用后回收」。
      // 旧实现无条件 removeAllowedRoot——若新图选自库目录内（imgDir===库根，
      // 本应用高频操作），会把整个库根从白名单移除，导致保存/删除/缩略图/
      // 刷新全部「路径越界」大面积失效（重启才恢复，再换图再瘫痪）
      const preAuthorized = isPathAllowed(newImagePath);
      if (!preAuthorized) addAllowedRoot(imgDir);
      let imageBuf;
      try {
        // 🔧 仅此读取需要授权；无论成败，finally 确保撤权（防错误路径泄漏白名单）
        imageBuf = await fs.promises.readFile(newImagePath);
      } finally {
        if (!preAuthorized) removeAllowedRoot(imgDir);
      }
      if (!isPNGBuffer(imageBuf)) {
        if (!sharp) return { success: false, error: '新图为非 PNG 格式，需先 `npm install sharp` 以支持格式转换。' };
        imageBuf = await sharp(imageBuf).png().toBuffer();
      }

      // 3. 卡片数据：优先用前端传入；否则从原文件回读（PNG 内嵌 / JSON 纯文本）
      let card = (cardJson && typeof cardJson === 'object') ? cardJson : null;
      if (!card) {
        try {
          const srcBuf = await fs.promises.readFile(cardPath);
          if (isPNGBuffer(srcBuf)) card = readTavernPNGChunk(srcBuf);
          else if (/\.json$/i.test(cardPath)) card = JSON.parse(srcBuf.toString('utf-8'));
        } catch (e) { /* 忽略 */ }
      }
      if (!card) return { success: false, error: '无法获取卡片数据，请先打开该卡片再换图。' };

      // 4. 自动校准
      const calibrated = calibrateCardData(card);

      // 5. 内嵌 + 生成 PNG，并往返校验
      const outBuf = embedCardJSONIntoPNG(imageBuf, calibrated);
      if (!outBuf) return { success: false, error: '新图片无法写入角色卡数据。' };

      const report = validateCardPNG(outBuf);
      if (!report.ok) return { success: false, error: '校验失败：' + report.errors.join('；') };

      // 6. 目标路径：PNG 就地覆盖；webp/json 升级为同名 .png
      const ext = path.extname(cardPath).toLowerCase();
      const targetPath = ext === '.png' ? cardPath : cardPath.slice(0, -ext.length) + '.png';

      // 7. 写前手动备份原卡（.bak_history），再原子写入
      //    🔧 v1.8.5 修复：webp/json 升级路径同样先备份 —— 旧版只有 PNG 就地覆盖才
      //    快照，升级路径删除原文件时无任何备份，新 PNG 损坏即无回退手段
      await processCardSnapshot(cardPath, true);
      // 🔧 v1.8.5 修复：tmp 唯一命名 + 失败清理（防并发互踩与 .tmp 残留积攒）
      const tmpPath = `${targetPath}.${process.pid}.${Date.now()}_${Math.floor(Math.random() * 1e6)}.tmp`;
      try {
        await fs.promises.writeFile(tmpPath, outBuf);
        await fs.promises.rename(tmpPath, targetPath);
      } catch (writeErr) {
        await fs.promises.unlink(tmpPath).catch(() => { });
        throw writeErr;
      }

      // 8. webp/json 升级后删除旧文件，避免刷新时误扫成重复卡片
      if (targetPath !== cardPath && fs.existsSync(cardPath)) {
        try { await fs.promises.unlink(cardPath); } catch (e) { /* 忽略 */ }
      }

      const message = ['✅ 换卡图成功' + (report.calibrated ? '（已自动校准）' : '')]
        .concat((report.warnings || []).map(w => '⚠ ' + w))
        .join('\n');

      return {
        success: true,
        newPath: targetPath,
        oldPath: cardPath,
        format: 'png',
        calibrated: report.calibrated,
        warnings: report.warnings || [],
        message
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 📸 手动创建快照（绕过冷却节流阀，立即为指定卡片备份当前状态）
  ipcMain.handle('card:createManualSnapshot', async (event, filePath) => {
    if (!filePath || typeof filePath !== 'string' || !isPathAllowed(filePath)) return forbidden();
    return await processCardSnapshot(filePath, true);
  });

  // 📸 列出指定卡片的历史快照（.bak_history/baseName_*，按时间倒序）
  ipcMain.handle('card:listSnapshots', async (event, filePath) => {
    try {
      if (!filePath || typeof filePath !== 'string' || !isPathAllowed(filePath)) return forbidden();
      const fileDir = path.dirname(filePath);
      const baseName = path.basename(filePath, path.extname(filePath));
      const ext = path.extname(filePath);
      const historyDir = path.join(fileDir, '.bak_history');
      if (!fs.existsSync(historyDir)) return { success: true, snapshots: [] };
      const allFiles = await fs.promises.readdir(historyDir);
      const snaps = [];
      for (const f of allFiles) {
        // 精确匹配：时间戳锁死分隔符，避免 "卡A" 误配到 "卡A1" 的快照
        if (!isSnapshotOf(f, baseName) || !f.endsWith(ext)) continue;
        const p = path.join(historyDir, f);
        try {
          const st = await fs.promises.stat(p);
          snaps.push({
            fileName: f,
            path: p,
            mtimeMs: st.mtimeMs,
            size: st.size,
            isManual: /_manual\./.test(f) // 手动快照带 _manual 标记
          });
        } catch (e) { /* 文件被外部删除时跳过 */ }
      }
      snaps.sort((a, b) => b.mtimeMs - a.mtimeMs); // 最新在前
      return { success: true, snapshots: snaps };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 📸 从历史快照恢复指定卡片（先把当前版本备份为新快照防丢，再把快照复制覆盖回原路径）
  ipcMain.handle('card:restoreSnapshot', async (event, payload) => {
    try {
      const filePath = payload && payload.filePath;
      const snapshotPath = payload && payload.snapshotPath;
      if (!filePath || typeof filePath !== 'string' || !isPathAllowed(filePath)) return forbidden();
      if (!snapshotPath || typeof snapshotPath !== 'string' || !isPathAllowed(snapshotPath)) return forbidden();
      if (!fs.existsSync(filePath)) return { success: false, error: '原卡片文件不存在' };
      if (!fs.existsSync(snapshotPath)) return { success: false, error: '快照文件不存在（可能已被清理）' };
      // 安全校验：快照必须位于原卡片同目录的 .bak_history 下（防任意文件覆盖）
      const expectedDir = path.join(path.dirname(filePath), '.bak_history').toLowerCase();
      if (path.dirname(snapshotPath).toLowerCase() !== expectedDir) {
        return { success: false, error: '非法快照路径' };
      }
      // 1. 先把当前版本强制备份为新快照（恢复后仍可回退）
      await processCardSnapshot(filePath, true);
      // 2. 复制快照覆盖回原文件
      await fs.promises.copyFile(snapshotPath, filePath);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 🗑️ 删除指定卡片的一条历史快照（仅限 .bak_history 内、文件名符合快照格式，双保险防误删任意文件）
  ipcMain.handle('card:deleteSnapshot', async (event, snapshotPath) => {
    try {
      if (!snapshotPath || typeof snapshotPath !== 'string' || !isPathAllowed(snapshotPath)) return forbidden();
      // 安全校验①：父目录必须是 .bak_history
      if (!/\.bak_history$/i.test(path.dirname(snapshotPath))) {
        return { success: false, error: '非法快照路径：仅能删除 .bak_history 内的文件' };
      }
      // 安全校验②：文件名必须符合快照格式（base_YYYY-MM-DDT...）
      if (!/_\d{4}-\d{2}-\d{2}T/.test(path.basename(snapshotPath))) {
        return { success: false, error: '非法快照文件名' };
      }
      if (!fs.existsSync(snapshotPath)) return { success: false, error: '快照文件不存在' };
      await fs.promises.unlink(snapshotPath);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 🧹 一键清理全部历史快照垃圾（递归删除库目录下所有 .bak_history，释放硬盘空间；保存后会重新生成）
  ipcMain.handle('sys:cleanAllSnapshots', async (event, libraryPath) => {
    try {
      if (!libraryPath || typeof libraryPath !== 'string' || !isPathAllowed(libraryPath)) return forbidden();
      if (!fs.existsSync(libraryPath)) return { success: false, error: '库目录不存在' };
      if (!fs.statSync(libraryPath).isDirectory()) return { success: false, error: '路径不是目录' };
      let removedCount = 0;
      let freedBytes = 0;
      // 计算目录占用字节数
      const calcDirSize = (p) => {
        let total = 0;
        let items;
        try { items = fs.readdirSync(p, { withFileTypes: true }); } catch (e) { return 0; }
        for (const it of items) {
          const fp = path.join(p, it.name);
          try {
            if (it.isDirectory()) total += calcDirSize(fp);
            else total += fs.statSync(fp).size;
          } catch (e) { /* 忽略单个失败 */ }
        }
        return total;
      };
      // 递归扫描：删除所有 .bak_history 文件夹（含物理分组子文件夹内的），跳过其他隐藏目录
      // 🛡️ v1.8.5：visited 集合防符号链接/junction 环路（同步递归遇环路直接栈溢出）
      const visitedClean = new Set();
      const walk = (dir) => {
        let realDir;
        try { realDir = fs.realpathSync(dir); } catch (e) { return; }
        if (visitedClean.has(realDir)) return;
        visitedClean.add(realDir);
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        for (const f of entries) {
          if (f.name === '.bak_history') {
            const full = path.join(dir, f.name);
            try {
              freedBytes += calcDirSize(full);
              fs.rmSync(full, { recursive: true, force: true });
              removedCount++;
            } catch (e) { /* 单个删除失败继续 */ }
          } else if (f.isDirectory() && !f.name.startsWith('.')) {
            walk(path.join(dir, f.name));
          }
        }
      };
      walk(libraryPath);
      return { success: true, removedCount, freedBytes };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 🧹 清理「无对应卡片」的孤儿快照目录（卡片被删除后其 .bak_history 残留；默认按目录整体判定）
  ipcMain.handle('sys:cleanOrphanSnapshots', async (event, libraryPath) => {
    try {
      if (!libraryPath || typeof libraryPath !== 'string' || !isPathAllowed(libraryPath)) return forbidden();
      if (!fs.existsSync(libraryPath)) return { success: false, error: '库目录不存在' };
      if (!fs.statSync(libraryPath).isDirectory()) return { success: false, error: '路径不是目录' };
      let removedCount = 0;
      let freedBytes = 0;
      const calcDirSize = (p) => {
        let total = 0;
        let items;
        try { items = fs.readdirSync(p, { withFileTypes: true }); } catch (e) { return 0; }
        for (const it of items) {
          const fp = path.join(p, it.name);
          try {
            if (it.isDirectory()) total += calcDirSize(fp);
            else total += fs.statSync(fp).size;
          } catch (e) { /* 忽略单个失败 */ }
        }
        return total;
      };
      // 递归收集孤儿 .bak_history：若其中所有快照对应的卡片均已不存在（目录级判定），视为孤儿目录
      // ⚠️ 正向匹配（卡片 base 为快照前缀），避免快照 split('_')[0] 在「卡片名含下划线」时误判
      const collectOrphans = (dir, result = []) => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return result; }
        for (const f of entries) {
          const full = path.join(dir, f.name);
          if (f.name === '.bak_history') {
            try {
              const cardBases = new Set();
              for (const ef of fs.readdirSync(dir)) {
                if (ef.startsWith('.') || ef === '.bak_history') continue;
                const efPath = path.join(dir, ef);
                try { if (fs.statSync(efPath).isFile()) cardBases.add(ef.replace(/\.[^.]+$/, '')); } catch (e) { /* 忽略 */ }
              }
              const hfs = fs.readdirSync(full);
              // 存在至少一张「有快照的卡片」仍存活 → 目录非孤儿
              let alive = false;
              for (const cb of cardBases) {
                if (hfs.some(hf => isSnapshotOf(hf, cb))) { alive = true; break; }
              }
              if (!alive) result.push(full);
            } catch (e) { /* 忽略 */ }
          } else if (f.isDirectory() && !f.name.startsWith('.')) {
            collectOrphans(full, result);
          }
        }
        return result;
      };
      const orphans = collectOrphans(libraryPath);
      for (const dir of orphans) {
        try {
          freedBytes += calcDirSize(dir);
          fs.rmSync(dir, { recursive: true, force: true });
          removedCount++;
        } catch (e) { /* 单个失败继续 */ }
      }
      return { success: true, removedCount, freedBytes };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // IPC：保存卡片（写入前自动备份历史快照到 .bak_history；异步化防大图保存卡主进程）
  // 🔐 safeStorage 敏感配置加密 / 解密（代码审查修复 2）：API Key 等不再明文落盘
  // 兼容性：加密不可用（无 keychain 的环境）时返回 value=null，调用方回退明文；解密失败（旧明文数据）返回原值
  ipcMain.handle('secret:encrypt', (event, plainText) => {
    try {
      if (!safeStorage.isEncryptionAvailable()) return { success: true, value: null };
      const buf = safeStorage.encryptString(String(plainText || ''));
      return { success: true, value: buf.toString('base64') };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
  ipcMain.handle('secret:decrypt', (event, cipherText) => {
    try {
      if (!safeStorage.isEncryptionAvailable()) return { success: true, value: null };
      const buf = Buffer.from(String(cipherText || ''), 'base64');
      return { success: true, value: safeStorage.decryptString(buf) };
    } catch (e) {
      // 旧版明文 / 非法密文：返回空值，由调用方回退原值使用（向后兼容）
      return { success: false, error: e.message };
    }
  });

  // 🚀 v1.8.5 并发写安全：同一路径的保存按到达顺序串行执行 + tmp 文件名唯一化。
  //    场景：启动后台自动打标落盘（千卡库持续数十秒）与用户前台编辑保存同一张卡
  //    并发到达 —— 旧版固定 `filePath + '.tmp'`：两次 writeFile 交错可产出混合内容
  //    的损坏 PNG；或 A rename 后 B rename 撞 ENOENT 假报错；或旧 payload 后写
  //    完成反而覆盖新数据（丢失更新）。per-path Promise 链保证同一文件写入互斥有序。
  const saveCardQueues = new Map(); // resolvedPath -> 链尾 Promise（已 catch，永不上抛）
  let saveTmpSeq = 0;

  ipcMain.handle('file:saveCard', async (event, filePath, updatedJson) => {
    const target = path.resolve(filePath);
    const run = async () => {
      let tmpPath = null; // 本次实际使用的 tmp（唯一命名；catch 精确清理，不误删他人 tmp）
      try {
        if (!isPathAllowed(filePath)) return forbidden();
        if (!fs.existsSync(filePath)) {
          return { success: false, error: "原文件不存在，无法保存。" };
        }

        // 📸 版本控制：保存前自动备份旧文件到 .bak_history
        const snap = await processCardSnapshot(filePath, false);
        // 🔧 修复：备份失败（磁盘满/权限）必须中止保存——
        // 否则快照盲区内原位覆盖一旦损坏，将无任何回退手段
        if (snap && snap.success === false) {
          return {
            success: false,
            error: `快照备份失败（${snap.error}），为防数据丢失已中止保存。\n请检查磁盘空间/文件权限后重试。`
          };
        }

        const ext = path.extname(filePath).toLowerCase();
        // 🔧 v1.8.5：保存成功后回传新 mtime —— 增量刷新按 mtime 差分，若内存 _mtime
        //    停留在扫描时刻，本次保存改了磁盘 mtime，下次刷新会把该卡误判为"已变化"
        //    重新解析并再次触发自动打标写盘 → mtime 又变 → 死循环（每次刷新全量重写）
        if (ext === '.json') {
          // 🛡️ PK-32 出口闸门（同 PNG 分支）：旧卡有正文而 payload 集体变空 ⇒ 拒写
          try {
            let oldCard = null;
            try { oldCard = JSON.parse(await fs.promises.readFile(filePath, 'utf-8')); } catch (e) { oldCard = null; }
            const degraded = checkBodyDegrade(oldCard, updatedJson);
            if (degraded) return { success: false, error: degraded };
          } catch (e) {
            console.warn('[saveCard] 正文退化检测异常（已放行）:', e && e.message);
          }
          // 原子写入：tmp + rename（tmp 唯一命名防并发互踩）
          tmpPath = `${filePath}.${process.pid}.${++saveTmpSeq}.tmp`;
          await fs.promises.writeFile(tmpPath, JSON.stringify(stripInternalFields(updatedJson), null, 2), 'utf-8');
          await fs.promises.rename(tmpPath, filePath);
          const st = await fs.promises.stat(filePath);
          return { success: true, mtime: st.mtimeMs, size: st.size };
        } else if (ext === '.png') {
          const buffer = await fs.promises.readFile(filePath);
          // 🛡️ PK-32 出口闸门：磁盘旧卡有正文而 payload 集体变空 ⇒ 拒写（详见 checkBodyDegrade 注释）
          try {
            const degraded = checkBodyDegrade(readTavernPNGChunk(buffer), updatedJson);
            if (degraded) return { success: false, error: degraded };
          } catch (e) {
            console.warn('[saveCard] 正文退化检测异常（已放行）:', e && e.message);
          }
          const newBuffer = writeTavernPNGChunk(buffer, updatedJson);
          if (newBuffer) {
            // 🔧 修复：与 JSON 分支同口径 tmp + rename 原子替换，
            // 杜绝写入中途崩溃/断电产出无 IEND 的残缺 PNG
            tmpPath = `${filePath}.${process.pid}.${++saveTmpSeq}.tmp`;
            await fs.promises.writeFile(tmpPath, newBuffer);
            await fs.promises.rename(tmpPath, filePath);
            const st = await fs.promises.stat(filePath);
            return { success: true, mtime: st.mtimeMs, size: st.size };
          } else {
            return { success: false, error: "无法写入 PNG 结构。" };
          }
        } else if (ext === '.webp') {
          // ═══════════════════════════════════════════════════════════
          // 🛑 DF-25 真修复（2026-09-24）：WebP 卡**升级为 PNG** 后写入
          // ───────────────────────────────────────────────────────────
          // 📖 旧行为：直接返回「webp 无法回写数据」⇒ 用户改完内容**存不上**且（修复前）无提示。
          // 🔑 **为什么「转 PNG」是正确的、而不是权宜之计**：
          //    **SillyTavern 自己就是这么做的** —— `character-card-parser.js` 的 `write()`
          //    把卡数据写进 **PNG tEXt 块**，且 `characters.js` 的 `writeCharacterData()`
          //    输出路径**硬编码 `${outputFile}.png`** ⇒ 酒馆保存任何卡都会产出 PNG。
          //    ⇒ 本项目与之对齐：**WebP 卡保存时升级为同名 .png**（原图无损转码，内容完整保留）。
          // ⚠️ 与 `card:replaceImage` 的 webp/json 升级路径**同款**：先快照备份 → 原子写 → 删旧文件。
          // ⚠️ 转换需要 `sharp`（可选依赖）—— 缺失时给出**可操作的**提示，不静默。
          // ═══════════════════════════════════════════════════════════
          if (!sharp) {
            return {
              success: false,
              error: 'WebP 卡片需要转换为 PNG 才能保存内容，但缺少图片转换组件。'
                + '请在项目目录执行 `npm install sharp` 后重启应用。'
            };
          }
          const srcBuf = await fs.promises.readFile(filePath);
          const pngBuf = await sharp(srcBuf).png().toBuffer();
          // 内嵌卡数据（PNG 化后再写 chara/ccv3 块）
          const outBuf = embedCardJSONIntoPNG(pngBuf, updatedJson);
          if (!outBuf) return { success: false, error: 'WebP 转换后无法写入角色卡数据。' };
          // 写前校验：结构合法 + 内嵌数据可回读（避免产出坏卡）
          const report = validateCardPNG(outBuf);
          if (!report.ok) return { success: false, error: '转换校验失败：' + report.errors.join('；') };

          const targetPath = filePath.slice(0, -ext.length) + '.png';
          // 与 replaceImage 同款：先备份原文件（升级路径也必须有回退手段）
          await processCardSnapshot(filePath, true);
          tmpPath = `${targetPath}.${process.pid}.${++saveTmpSeq}.tmp`;
          try {
            await fs.promises.writeFile(tmpPath, outBuf);
            await fs.promises.rename(tmpPath, targetPath);
          } catch (writeErr) {
            await fs.promises.unlink(tmpPath).catch(() => { });
            tmpPath = null;   // 已清理，避免外层重复 unlink
            throw writeErr;
          }
          // 删除旧 webp，避免刷新时误扫成两张卡（DF-08 同款顾虑）
          try { await fs.promises.unlink(filePath); } catch (e) { /* 忽略 */ }
          const st = await fs.promises.stat(targetPath);
          // ⚠️ 必须回传 `newPath`：渲染层要据此把库条目的 path 换掉（否则下次保存又指向已删的 .webp）
          return {
            success: true, mtime: st.mtimeMs, size: st.size,
            newPath: targetPath, oldPath: filePath, converted: true
          };
        }
        return { success: false, error: `暂不支持 ${ext || ''} 格式的在线保存（仅支持 .json / .png / .webp）` };
      } catch (e) {
        // 🔧 残留 tmp 清理（rename 失败时遗留 .tmp 不污染库目录扫描）
        if (tmpPath) await fs.promises.unlink(tmpPath).catch(() => { });
        return { success: false, error: e.message };
      }
    };
    // 同路径排队：上一任结束（无论成败）后按序执行本次；不同路径互不阻塞
    const queued = saveCardQueues.get(target) || Promise.resolve();
    const task = queued.then(run, run);
    const tail = task.catch(() => { }); // 链尾兜底：不留 rejected promise，后续任务不被跳过
    saveCardQueues.set(target, tail);
    tail.then(() => { if (saveCardQueues.get(target) === tail) saveCardQueues.delete(target); });
    return task;
  });

  // ==========================================
  // 🌍 世界书 (Worldbook) 专属物理文件接口 (严格过滤版)
  // ==========================================

  // 🚀 v1.8.6 扫描结果增量缓存：目录文件 mtime 未变则跳过 readFile+JSON.parse，
  //    大目录（如 H:\01 含数百 JSON）二次启动从数秒降至毫秒级。
  //    只缓存 { mtime, valid } 标记（不存 data，避免体积膨胀）；有效文件仍需读取 data。
  // 🔁 DF-18 缓存自愈（2026-09-21）：缓存里的 `valid:false` 是**否定判定**，一旦被误判就会**永久固化**
  //    （用户机器上表现为「这本大书永远扫不到」，即使修好了预检逻辑也不会自愈）。
  //    对策：① 结构版本号 —— 升版即整体失效重扫；② `valid:null` 表示"未判定/待重试"，不参与跳过。
  const scanCachePath = path.join(app.getPath('userData'), 'scan_cache.json');
  let scanCache = null;
  const loadScanCache = () => {
    if (scanCache) return scanCache;
    try {
      if (fs.existsSync(scanCachePath)) {
        const raw = JSON.parse(fs.readFileSync(scanCachePath, 'utf-8'));
        // 🔁 版本不符 → 整体丢弃（让旧的误杀判定自愈）
        if (raw && typeof raw === 'object' && raw.__v === SCAN_CACHE_VERSION) {
          scanCache = raw;
        } else {
          console.warn('[scanCache] 缓存版本不符（旧=' + (raw && raw.__v) + ' 新=' + SCAN_CACHE_VERSION + '），已丢弃重建');
        }
      }
    } catch (e) { /* 缓存损坏忽略 */ }
    if (!scanCache || typeof scanCache !== 'object') scanCache = {};
    scanCache.__v = SCAN_CACHE_VERSION;
    if (!scanCache.worldbook || typeof scanCache.worldbook !== 'object') scanCache.worldbook = {};
    if (!scanCache.preset || typeof scanCache.preset !== 'object') scanCache.preset = {};
    // 🔁 PK-27 / S1'：`wbMeta` **子结构版本**检查（新增 L1a 摘要字段）。
    //    旧 `wbMeta` 没有 `keyHashes` → 若沿用，phase 1 命中会跳过阶段 2 → **查重拿不到索引**。
    //    ⚠️ 只丢弃 `wbMeta`（不动 `worldbook` 的 valid 判定缓存）——
    //       后者若一起丢会触发一次全量重扫（几百本要几十秒），而前者丢弃只让阶段 2 重算一次（本来就要读盘）。
    if (scanCache.wbMeta && typeof scanCache.wbMeta === 'object' && scanCache.__wbMetaV !== WB_META_CACHE_VERSION) {
      console.warn('[scanCache] wbMeta 子结构版本不符（旧=' + scanCache.__wbMetaV
        + ' 新=' + WB_META_CACHE_VERSION + '），已丢弃 wbMeta 重建（worldbook 判定缓存保留）');
      scanCache.wbMeta = {};
    }
    scanCache.__wbMetaV = WB_META_CACHE_VERSION;
    if (!scanCache.wbMeta || typeof scanCache.wbMeta !== 'object') scanCache.wbMeta = {};
    return scanCache;
  };
  const saveScanCache = () => {
    try { fs.writeFileSync(scanCachePath, JSON.stringify(scanCache), 'utf-8'); } catch (e) { /* 忽略 */ }
  };

  // 智能校验：是否为标准的酒馆世界书 JSON
  function isValidWorldbook(wbData) {
    if (!wbData || typeof wbData !== 'object') return false;

    // 1. 过滤掉标准酒馆角色卡 JSON (V2/V3 导出 JSON 文件)
    if (wbData.spec === 'chara_card_v2' || wbData.spec === 'chara_card_v3') return false;
    if (wbData.data && (wbData.data.description !== undefined || wbData.data.first_mes !== undefined)) return false;

    // 2. 必须存在 entries 字段
    if (!wbData.entries) return false;

    // 3. 兼容处理：某些酒馆版本将 entries 存为对象字典 {"0":{...},"1":{...}}，统一清洗为数组
    if (typeof wbData.entries === 'object' && !Array.isArray(wbData.entries)) {
      wbData.entries = Object.values(wbData.entries);
    }

    if (!Array.isArray(wbData.entries)) return false;

    // 4. 若包含词条，抽取校验是否含世界书词条特有字段 (key / keys / content / comment / uid)
    if (wbData.entries.length > 0) {
      const sample = wbData.entries[0];
      if (!sample || typeof sample !== 'object') return false;
      const isWbEntry = ('key' in sample) || ('keys' in sample) || ('content' in sample) || ('comment' in sample) || ('uid' in sample);
      if (!isWbEntry) return false;
    }

    return true;
  }

  // 扫描世界书目录 (仅限 .json，经 isValidWorldbook 严格防伪过滤)
  // 【修复】升级为深度递归扫描：穿透所有子文件夹/二级文件夹，只要含 .json 世界书就全部提取
  // 🔁 rescan（2026-09-22）：查重/版本对比前需要**重扫磁盘**才能拿到最新数据与真实进度。
  //    此时目录必然已由用户显式打开过（白名单内）→ 指纹验证是多余的；
  //    且**顶层无 .json**（全是子目录）的世界书库会被指纹验证误拒。
  //    ⚠️ 安全边界：`rescan` 只是**跳过"新目录的指纹验证"**，并未放宽 `isPathAllowed` ——
  //       不在白名单的目录传 rescan 依然会被下面的 isPathAllowed 检查拦下（见下一个 if）。
  ipcMain.handle('wb:scan', async (event, dirPath, opts) => {
    try {
      if (!dirPath || !fs.existsSync(dirPath)) {
        return { success: false, error: '目录不存在: ' + dirPath };
      }
      const isRescan = !!(opts && opts.rescan);
      // 【安全加固 v1.8.5】白名单自扩权后门修复（对齐 tavern:pushDir 指纹验证模式）：
      //   旧版无条件 addAllowedRoot(dirPath) —— 被注入的渲染层脚本可传任意目录
      //   （如 C:\Users）直接获得该目录树永久读写授权，整个 isPathAllowed 安全模型被单击穿透。
      //   现在：① 已在白名单（本会话经 dialog:selectGenericFolder 真实选择加入）→ 直接通过；
      //        ② 未授权（如重启后从 localStorage 恢复的世界书目录）→ 必须通过世界书指纹验证
      //          （顶层存在 ≥1 个通过 isValidWorldbook 校验的 .json）才信任并加入白名单。
      //   ③ rescan=true（已打开过的目录重扫）→ 跳过 ② 的指纹验证（见上方注释）。
      if (!isPathAllowed(dirPath) && !isRescan) {
        let hasWbFingerprint = false;
        try {
          const names = fs.readdirSync(dirPath).filter(n => n.toLowerCase().endsWith('.json')).slice(0, 20);
          for (const n of names) {
            try {
              if (isValidWorldbook(JSON.parse(fs.readFileSync(path.join(dirPath, n), 'utf-8')))) {
                hasWbFingerprint = true;
                break;
              }
            } catch (e) { /* 单个损坏文件继续检查下一个 */ }
          }
        } catch (e) { /* 目录不可读按无指纹处理 */ }
        if (!hasWbFingerprint) {
          return { success: false, error: '该目录不含有效世界书文件，或目录来源未经验证，已拒绝授权。请通过「打开世界书目录」按钮重新选择。' };
        }
        addAllowedRoot(dirPath);
      }
      // 🔁 rescan 路径：目录必须已在白名单（本会话打开过），否则拒绝 —— 与上面同一把锁
      if (isRescan && !isPathAllowed(dirPath)) {
        return { success: false, error: '该目录未授权（请先通过「打开世界书目录」选择一次）。' };
      }
      const results = [];
      const skipped = [];   // 📢 DF-18：被跳过的文件必须可见（数量 + 路径 + 原因），不再静默丢弃
      // 🧠 PK-20：本次扫描的**累计内联预算**用量（按磁盘字节计）与因超预算转懒加载的文件数
      let inlineBudgetUsed = 0;
      let inlineSkippedCount = 0;

      // ⚡ 秒开（2026-09-22）：`fastListOnly=true` → **只 readdir + stat，完全不读文件内容**。
      //    实测 1001 本仅 43ms（读内容要 36s）。渲染层拿到列表后可立即出界面（书名回退文件名），
      //    随后再调一次普通扫描（走持久化元数据缓存）补全书名/词条数。
      const fastListOnly = !!(opts && opts.fastListOnly);
      if (fastListOnly) {
        const metaCache0 = loadScanCache().wbMeta || {};
        // 🛡️ PK-24：秒开**不能跳过世界书校验**（DF-18 已踩过同款坑：绕过 `isValidWorldbook`
        //    会把角色卡 / 预设 / 大表格 / 损坏 JSON 也当世界书入库）。
        //    解法：复用完整扫描写下的 `worldbook` 缓存里的既有判定 `{ mtime, valid }` ——
        //    **零额外读盘**即可过滤「上次已判定为非世界书」的文件；未判定的交给阶段 2。
        const validCache0 = loadScanCache().worldbook || {};
        const fastOut = [];
        const fastSkipped = [];
        let fastTotal = 0;
        const fastVisited = new Set();
        // 📊 2026-09-22 提速实测（**结论：已到物理下限，不要优化**）：
        //    阶段 1（s5000 / 5401 个 `.json`）实测 **~780ms**，其中：
        //      · 纯 `stat`（5001 文件）        **649ms（83%）** ← 磁盘元数据操作的**物理下限**
        //      · readdir + 缓存判定 + 组装       ~133ms
        //    已验证**无效**的优化方向：
        //      ① 批量 `Promise.all(stat)` 后再统一判定 → 实测 **更慢**（1164ms，并发开销 > 收益）；
        //      ② 跳过指纹验证（`rescan:true`）→ 与普通路径**几乎相同**（1550 vs 1580ms），
        //         说明**指纹验证不是瓶颈**；
        //      ③ 提高并发（T6 实验）→ 并发 2→12 仅改善 **3%**。
        //    ⇒ **保持逐个 stat 的朴素实现**（简单、无额外复杂度）。
        const fastWalk = async (dir, depth = 0) => {
          let realDir;
          try { realDir = fs.realpathSync(dir); } catch (e) { return; }
          if (fastVisited.has(realDir)) return;
          fastVisited.add(realDir);
          let entries;
          try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return; }
          // 本层文件：只 stat，不读内容
          const files = entries
            .filter(e => !e.name.startsWith('.') && e.isFile() && path.extname(e.name).toLowerCase() === '.json')
            .map(e => path.join(dir, e.name));
          await Promise.all(files.map(async (fullPath) => {
            let st;
            try { st = await fs.promises.stat(fullPath); } catch (e) { return; }
            fastTotal++;
            const mt = Math.round(st.mtimeMs);
            // 🛡️ PK-24：上次完整扫描已判定「不是世界书」且 mtime 未变 → 直接剔除，不进列表
            const vc = validCache0[fullPath];
            if (vc && vc.mtime === mt && vc.valid === false) {
              fastSkipped.push({ path: fullPath, size: st.size, reason: '此前已判定为非世界书（缓存，mtime 未变）' });
              return;
            }
            // ✅ 上次判定「是世界书」且 mtime 未变 → 可安全使用元数据缓存（0 次读盘）
            const isKnownValid = !!(vc && vc.mtime === mt && vc.valid === true);
            const cached = metaCache0[fullPath];
            const hit = isKnownValid && cached && cached.mtime === mt && cached.size === st.size;
            fastOut.push({
              path: fullPath,
              name: path.basename(fullPath),
              size: st.size,
              mtime: st.mtimeMs,
              // 缓存命中 → 直接给出书名/词条数（0 次读盘）；未命中 → 先给 null，后台补
              entryCount: hit ? cached.entryCount : null,
              wbName: hit ? cached.name : null,
              // 🧠 PK-27 / S1'（2026-09-22 实测踩到的 bug）：
              //    缓存命中时必须**一并给出 L1a 摘要**（`keyHashes`/`exactContentHash`）。
              //    ⚠️ 漏了这两个字段的后果：**热缓存下 `metaPending:false` → 阶段 2 被跳过
              //       → 查重拿不到索引** → 表现为「首次查重正常、再次查重全丢」（极难定位）。
              //    判定 `hit` 还要求「摘要存在」—— 老缓存（升级前写入）没有摘要字段，
              //    此时**必须回落 `metaPending:true`**，让阶段 2 补算，而不是返回 `keyHashes: undefined`。
              ...(hit && Array.isArray(cached.keyHashes)
                ? { keyHashes: cached.keyHashes, keyCount: cached.keyHashes.length, exactContentHash: cached.exactContentHash || null }
                : {}),
              heavy: st.size > SCAN_INLINE_MAX_BYTES,
              dataLoaded: false,
              data: null,
              // metaPending：是否还需要阶段 2 补元数据（也含「尚未判定有效性」/「缓存无摘要」的情况）
              metaPending: !(hit && Array.isArray(cached.keyHashes))
            });
          }));
          if (depth >= 5) return;
          for (const entry of entries) {
            if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
            if (skipFolders.includes(entry.name.toLowerCase())) continue;
            await fastWalk(path.join(dir, entry.name), depth + 1);
          }
        };
        await fastWalk(dirPath);
        try {
          event.sender.send('wb:scan-progress', { phase: 'done', done: fastTotal, total: fastTotal, current: '' });
        } catch (e) { /* 忽略 */ }
        return { success: true, data: fastOut, skipped: fastSkipped, fast: true, inlineMB: 0, inlineSkipped: 0 };
      }

      // 📊 T2 真进度条（2026-09-21）：`wb:scan` 旧形态是**单次 IPC 一次性返回** ——
      //    渲染层在 await 期间拿不到任何进度，上百本书时用户只能干等（窗口看似卡死）。
      //    现在按文件分批 `event.sender.send('wb:scan-progress', {...})` 推送。
      //    ⚠️ 与角色卡 `scan-progress` 的区别：那条链路本身是分多次 IPC 调用才推得动心跳，
      //       世界书这边必须**在同一次调用内**推 —— 故用独立通道名，互不干扰。
      //    total 由「只 readdir、不 parse」的轻量预扫得出（readdir 成本远低于 readFile+parse）。
      const progressState = { done: 0, total: 0, lastSent: 0, lastAt: 0 };
      const sendWbProgress = (phase, current) => {
        try {
          event.sender.send('wb:scan-progress', {
            phase, done: progressState.done, total: progressState.total,
            current: current ? path.basename(current) : ''
          });
        } catch (e) { /* 渲染层已销毁等 → 忽略，绝不影响扫描 */ }
      };

      // 深度递归扫描（不限层级；跳过隐藏文件/目录）
      // 🛡️ v1.8.5：realpath + visited 集合防符号链接/junction 环路（指回祖先目录的
      //    链接会让递归无限循环、results 无限膨胀直至内存耗尽）
      const visitedDirs = new Set();

      // 🔢 T2 预扫计数：只 readdir（不 stat、不 readFile、不 parse），产出准确 total。
      //    规则必须与下方 walk **严格一致**（深度上限 5 / 隐藏文件跳过 / skipFolders 剪枝 /
      //    只认 .json），否则进度条会「走不满 100%」或「超 100%」。
      //    ⚠️ 用独立的 visited 集合 —— 与 walk 共用会让 walk 认为「目录都已访问」而漏扫全部文件。
      const countVisited = new Set();
      const countJson = async (dir, depth = 0) => {
        let realDir;
        try { realDir = fs.realpathSync(dir); } catch (e) { return; }
        if (countVisited.has(realDir)) return;
        countVisited.add(realDir);
        let entries;
        try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { return; }
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue;
          if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.json') progressState.total++;
        }
        // 与 walk 同款深度剪枝：depth>=5 只处理本层文件、不再下钻
        if (depth >= 5) return;
        for (const entry of entries) {
          if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
          if (skipFolders.includes(entry.name.toLowerCase())) continue;
          await countJson(path.join(dir, entry.name), depth + 1);
        }
      };
      await countJson(dirPath);
      sendWbProgress('scanning');   // 先推一次「发现完成」，让进度条立刻出现（total 已就绪）
      // 🚀 v1.8.6 性能优化：目录递归串行（防环路），目录内 JSON 32 路并发解析——
      //    旧版逐个 readFile+JSON.parse，大目录（数百 JSON）串行耗时数秒；并发后毫秒级。
      const SCAN_JSON_BATCH = 32;
      const walk = async (dir, depth = 0) => {
        let realDir;
        try { realDir = fs.realpathSync(dir); } catch (e) { return; }
        if (visitedDirs.has(realDir)) return; // 环路保护：同一物理目录只扫一次
        visitedDirs.add(realDir);
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        const dirs = [];
        const jsonFiles = [];
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue; // 忽略隐藏文件/目录
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            // 🚀 v1.8.6：黑名单目录（node_modules/.git 等海量垃圾）直接剪枝
            if (skipFolders.includes(entry.name.toLowerCase())) continue;
            dirs.push(fullPath);
            continue;
          }
          if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.json') jsonFiles.push(fullPath);
        }
        // 🚀 v1.8.6 深度剪枝：世界书有效文件实测都在浅层，限 5 层
        if (depth >= 5) return;
        // 本目录 JSON 并发解析（严格防伪校验：确保只拦截真正的世界书 JSON）
        const cache = (loadScanCache().worldbook = loadScanCache().worldbook || {});
        // ⚡ 秒开：世界书**元数据缓存**（只存 name/entryCount，不存正文）
        const metaCache = (loadScanCache().wbMeta = loadScanCache().wbMeta || {});

        // 📊 DF-18 分级：先 stat 一遍，把「大文件」与「常规」分开 ——
        //    常规维持 32 并发；大文件单独低并发批次，避免 50MB × 32 打爆主进程。
        const statOf = new Map();
        await Promise.all(jsonFiles.map(async (fullPath) => {
          try { statOf.set(fullPath, await fs.promises.stat(fullPath)); } catch (e) { /* 按不可读处理 */ }
        }));
        const normalFiles = [];
        const heavyFiles = [];
        for (const fullPath of jsonFiles) {
          const st = statOf.get(fullPath);
          if (!st) { skipped.push({ path: fullPath, size: 0, reason: '文件无法读取（stat 失败）' }); continue; }
          if (st.size > SCAN_INLINE_MAX_BYTES) heavyFiles.push(fullPath);
          else normalFiles.push(fullPath);
        }

        // 单文件处理（常规 / 大文件共用；>50MB 时只回元数据，正文按需 readText）
        const handleOne = async (fullPath) => {
          // 📊 T2：无论成功 / 跳过 / 报错都要推进进度，故用 try/finally 兜底
          try {
            const st = statOf.get(fullPath);
            const mt = Math.round(st.mtimeMs);
            const cached = cache[fullPath];
            // 🚀 增量缓存：已知无效且 mtime 未变 → 跳过 readFile+JSON.parse
            //    ⚠️ DF-18：只认 `valid === false`（明确否定）；`valid === null` 表示"未判定/待重试"，**不跳过**
            if (cached && cached.mtime === mt && cached.valid === false) {
              skipped.push({ path: fullPath, size: st.size, reason: '此前已判定为非世界书（缓存，mtime 未变）' });
              return;
            }
            // 超大文件（>50MB）：不 parse，只回元数据（正文按需 readText 懒加载）
            if (st.size > SCAN_PARSE_MAX_BYTES) {
              results.push({
                path: fullPath, name: path.basename(fullPath),
                size: st.size, mtime: st.mtimeMs, entryCount: null,
                heavy: true, dataLoaded: false, data: null
              });
              cache[fullPath] = { mtime: mt, valid: null };  // 未判定 → 下次仍重试
              return;
            }
            // 🩹 DF-28 根治（2026-10-03）：**删除「头部 64KB 预检」** ——
            //    「用部分样本判拒绝」从根上就会误杀（实测：`extensions` 巨型对象在前的预设/世界书，
            //    特征字段被挤出 64KB 窗口 → 每次扫描都跳过；DF-18→DF-28 两轮补丁的共同病灶）。
            //    实测全量 parse 完整成本（真实库 116 文件 / 61.8MB）≈ 0.5s，且首次后走 mtime 缓存 ——
            //    为省这一点点而保留任何采样判拒都不值得：直接全量解析，正确性优先。
            //    ⚠️ 保留 50MB 上限（>50MB 只回元数据，仍显示在列表）与缓存。
            const content = await fs.promises.readFile(fullPath, 'utf-8');
            // 🩹 DF-28 同批：清洗 UTF-8 BOM（带 BOM 的 JSON 会被 JSON.parse 判「解析失败」静默跳过，实测库中 table_data 类）
            const wbData = JSON.parse(content.replace(/^\uFEFF/, ''));
            const valid = isValidWorldbook(wbData);
            cache[fullPath] = { mtime: mt, valid };
            if (valid) {
              // 🧠 PK-20：**累计内联预算**用尽 → 判定仍然做（保证正确性），但**不保留正文**。
              //    ⚠️ 关键教训（首次实现踩到）：不能在「读文件之前」就 `return` 只回元数据 ——
              //       那样会**绕过 `isValidWorldbook` 校验**，把目录里的诱饵 JSON（角色卡 / 大表格）
              //       也当成世界书入库（实测 36 个诱饵被误判为有效：501→537）。
              //    ⚠️ 也不能用 `st.size`（磁盘字节）当预算口径 —— 字节 ≠ 对象体积，
              //       用它推算会严重低估内存占用。**必须用 parse 后的真实字符量**（`content.length`），
              //       它直接反映 JS 字符串内存（UTF-16 每字符 2 字节）。
              const willInline = inlineBudgetUsed < SCAN_INLINE_TOTAL_MAX_BYTES;
              if (willInline) inlineBudgetUsed += content.length;
              else inlineSkippedCount++;
              const entriesArr = Array.isArray(wbData.entries) ? wbData.entries : [];
              // ⚡ 秒开：把「书名 / 词条数」写入**持久化元数据缓存**（下次秒开可直接命中，0 次读盘）
              const wbDisplayName = (typeof wbData.name === 'string' && wbData.name.trim())
                ? wbData.name.trim() : path.basename(fullPath, '.json');
              // 🧠 PK-27 / S1'：顺带产出 **L1a 摘要**（正文已在内存 → **零额外读盘**，实测 0.04ms/本）
              //    ⚠️ 与 `wb:meta` **同一份 metaCache / 同一口径**，避免「扫一次有、扫一次无」
              const keyHashes = buildKeyHashes(entriesArr);
              const exactHash = entriesArr.length ? exactContentHash(entriesArr) : null;
              // 🧬 S3'（2026-09-23）：**L1b simhash**（默认关闭 —— 173ms/本，见 `WB_STORE_SIMHASH` 注释）
              const simhash = (WB_STORE_SIMHASH && entriesArr.length)
                ? computeSimhash64(simhashInputOf(entriesArr)) : null;
              metaCache[fullPath] = {
                mtime: mt, size: st.size, name: wbDisplayName, entryCount: entriesArr.length,
                keyHashes, exactContentHash: exactHash,
                ...(simhash ? { simhash } : {})
              };
              results.push({
                path: fullPath, name: path.basename(fullPath),
                size: st.size, mtime: st.mtimeMs,
                // 未内联时仍给出准确词条数（已 parse，零额外成本）——用户能看到「这本有多少条」
                entryCount: entriesArr.length,
                wbName: wbDisplayName,
                // 🧠 L1a 摘要随扫描结果一起回渲染层（供查重直接用，**无需二次读盘**）
                keyHashes, exactContentHash: exactHash,
                // 🧬 L1b（默认关闭）
                simhash: simhash || null,
                // heavy = 大文件（>5MB，走低并发档）**或**因预算未内联；用于界面提示与懒加载判断
                heavy: st.size > SCAN_INLINE_MAX_BYTES || !willInline,
                dataLoaded: willInline,
                data: willInline ? wbData : null
              });
            } else {
              skipped.push({ path: fullPath, size: st.size, reason: '结构校验未通过（不是标准世界书）' });
            }
          } catch (parseErr) {
            // 损坏或非标准 JSON：记入 skipped（不再完全静默）
            console.warn('[wb:scan] 跳过非世界书文件:', path.basename(fullPath), parseErr.message);
            skipped.push({ path: fullPath, size: (statOf.get(fullPath) || {}).size || 0, reason: '解析失败：' + parseErr.message });
          } finally {
            // 📊 T2：进度推进（含所有 early return 与异常路径）
            //    节流：每 ≥20 个文件或 ≥120ms 推一次 —— 数百文件也只有十几次 IPC，
            //    既保证进度条平滑前推，又不因高频 send 拖慢扫描本身。
            progressState.done++;
            const now = Date.now();
            if (progressState.done - progressState.lastSent >= 20 || now - progressState.lastAt >= 120) {
              progressState.lastSent = progressState.done;
              progressState.lastAt = now;
              sendWbProgress('parsing', fullPath);
            }
          }
        };

        // 常规档 32 并发；大文件档低并发（SCAN_HEAVY_CONCURRENCY）
        for (let i = 0; i < normalFiles.length; i += SCAN_JSON_BATCH) {
          const batch = normalFiles.slice(i, i + SCAN_JSON_BATCH);
          await Promise.all(batch.map(f => handleOne(f)));
        }
        for (let i = 0; i < heavyFiles.length; i += SCAN_HEAVY_CONCURRENCY) {
          const batch = heavyFiles.slice(i, i + SCAN_HEAVY_CONCURRENCY);
          await Promise.all(batch.map(f => handleOne(f)));
        }

        for (const d of dirs) await walk(d, depth + 1); // 递归子目录
      };

      await walk(dirPath);
      saveScanCache();
      // � T2：终态进度（done=total）—— 渲染层据此把进度条推到 100% 再收起
      progressState.done = progressState.total;
      sendWbProgress('done');
      // 🧠 PK-20：把「累计内联预算」的用量与转懒加载的文件数回传，便于渲染层写日志/自查
      const inlineMB = Math.round(inlineBudgetUsed / 1048576);
      if (inlineSkippedCount > 0) {
        console.warn(`[wb:scan] 累计内联预算 ${inlineMB}MB 已用尽（上限 ${Math.round(SCAN_INLINE_TOTAL_MAX_BYTES / 1048576)}MB）`
          + ` → 其余 ${inlineSkippedCount} 本仅回元数据，正文按需懒加载（避免渲染层 OOM，见 PK-20）`);
      }
      // 📢 DF-18：skipped 一并回传（渲染层显示「N 个文件被跳过」+ 可展开文件名）
      return {
        success: true, data: results, skipped,
        inlineMB, inlineSkipped: inlineSkippedCount
      };
    } catch (err) {
      // 📊 T2：失败也要收尾，否则进度条会永远停在中间（渲染层收不到 done 无法复位）
      try { sendWbProgress('done'); } catch (e) { /* 忽略 */ }
      return { success: false, error: err.message };
    }
  });

  // ⚡ 秒开阶段 2：后台补全世界书元数据（书名 / 词条数）+ **L1a 摘要**（PK-27 / S1'）
  //
  // 为什么单独开一条通道：阶段 1（`fastListOnly`）只 readdir+stat（43ms）就让界面出来；
  //   书名/词条数需要读文件（36s/1001 本），**不能阻塞首屏**，故放到后台慢慢补。
  // 缓存策略：命中 `wbMeta`（path+mtime+size 一致）→ **不读盘**直接返回；否则读一次并写缓存。
  // 只返回 `{path, wbName, entryCount, keyHashes, exactContentHash}`，**绝不返回正文**（那正是 PK-20 的 OOM 根因）。
  // 🛡️ PK-24：本通道**必须**顺带跑 `isValidWorldbook` —— 阶段 1 只按 `.json` 后缀列出，
  //   若不在这里校验，角色卡 / 预设 / 大表格 / 损坏 JSON 会被当成世界书（DF-18 同款坑）。
  //   判定结果写回 `worldbook` 缓存（`{mtime, valid}`），下次秒开阶段 1 就能**零读盘**过滤。
  // 🧠 PK-27 / S1'：**顺带产出 L1a 摘要**（keys hash + exactContentHash）——
  //   正文本就在这里 parse 过，算摘要**零额外读盘**（实测 0.04ms/本）。
  //   ⇒ 阶段 2 的这 160s **同时完成「补元数据」与「建查重索引」两件事**，之后查重永不重读正文。
  // 🛡️ S1' 新增**单本体积守卫**（v3 评审 §3.5 盲区）：超限书只回元数据 + `oversized`，不读正文不算摘要。
  ipcMain.handle('wb:meta', async (event, paths) => {
    try {
      if (!Array.isArray(paths) || !paths.length) return { success: true, data: [] };
      const metaCache = (loadScanCache().wbMeta = loadScanCache().wbMeta || {});
      const validCache = (loadScanCache().worldbook = loadScanCache().worldbook || {});
      const out = [];
      let dirty = false;
      let done = 0;
      let oversizedCount = 0;
      const total = paths.length;
      const sendMetaProgress = () => {
        try { event.sender.send('wb:meta-progress', { done, total }); } catch (e) { /* 忽略 */ }
      };
      // 分批并发（`fs.promises` 真异步，否则并发无效 —— T6 教训）
      for (let i = 0; i < paths.length; i += WB_META_CONCURRENCY) {
        const batch = paths.slice(i, i + WB_META_CONCURRENCY);
        const part = await Promise.all(batch.map(async (p) => {
          done++;
          if (!p || !isPathAllowed(p)) return null;
          let st;
          try { st = await fs.promises.stat(p); } catch (e) { return null; }
          const mt = Math.round(st.mtimeMs);
          // 🛡️ PK-24：已判定为「非世界书」且 mtime 未变 → 直接回报无效，不读盘
          const vc0 = validCache[p];
          if (vc0 && vc0.mtime === mt && vc0.valid === false) {
            // 🩹 G4：必须带回 reason —— 渲染层要告诉用户「为什么这本不在列表里」
            return { path: p, wbName: null, entryCount: null, valid: false, cached: true, reason: '此前已判定为非世界书（缓存，文件未改动）' };
          }
          // 🛡️ S1' 体积守卫：超限书**不读正文、不算完整摘要**（否则 8 并发遇 200MB 书 → 1.6GB 峰值）
          //    ⚠️ 与扫描主路径 `SCAN_PARSE_MAX_BYTES` 同口径，避免「扫描认为有效、查重认为排除」的口径分裂
          //    🌊 P1-2（2026-09-23，v3 评审 P0-3 选项 B）：**改为流式提取 keys** ——
          //       超限书不再「永远无法参与查重」，而是用 O(单条 key) 内存产出 L1a 摘要。
          //       ⚠️ 仍然**不物化整个 JSON**（这是 50MB 守卫的初衷：防并发峰值）。
          if (st.size > WB_META_MAX_BYTES) {
            oversizedCount++;
            // 命中缓存（同 mtime+size）→ 直接复用，不重扫
            const oc = metaCache[p];
            if (oc && oc.mtime === mt && oc.size === st.size && Array.isArray(oc.keyHashes)) {
              return {
                path: p, wbName: oc.name, entryCount: oc.entryCount, valid: true,
                oversized: true, size: st.size, cached: true,
                keyHashes: oc.keyHashes, exactContentHash: oc.exactContentHash || null,
                streamed: true
              };
            }
            try {
              const sr = await buildKeyHashesStreaming(p);
              // ⚠️ 超大书**不写 `validCache`**（流式扫描**没有**做 `isValidWorldbook` 完整判定，
              //    写进去会让下次秒开误认为「已判定有效」→ 口径分裂）。
              //    只写 `metaCache`（它按 mtime+size 校验，是安全的）。
              metaCache[p] = {
                mtime: mt, size: st.size, name: sr.name, entryCount: null,
                keyHashes: sr.keyHashes, exactContentHash: null
              };
              dirty = true;
              return {
                path: p, wbName: sr.name, entryCount: null, valid: true,
                oversized: true, size: st.size, cached: false,
                keyHashes: sr.keyHashes, exactContentHash: null,
                streamed: true, truncated: sr.truncated
              };
            } catch (e) {
              // 流式失败（文件损坏 / 非 JSON）→ 退化为「只回元数据」（旧行为，不静默报错）
              console.warn(`[wb:meta] 超大书流式提取失败（退化为只回元数据）: ${path.basename(p)} — ${e.message}`);
              return {
                path: p, wbName: null, entryCount: null, valid: true,
                oversized: true, size: st.size, cached: false, streamError: e.message
              };
            }
          }
          const cached = metaCache[p];
          if (cached && cached.mtime === mt && cached.size === st.size) {
            return {
              path: p, wbName: cached.name, entryCount: cached.entryCount, valid: true, cached: true,
              // 🧠 S1'：命中缓存时一并返回 L1a 摘要（0 次读盘）
              keyHashes: cached.keyHashes, exactContentHash: cached.exactContentHash,
              // 🧬 S3'（2026-09-23）：L1b simhash 也一并返回（未开启落盘时为空）
              simhash: cached.simhash || null
            };
          }
          // 未命中 → 读一次并写缓存
          try {
            const text = await fs.promises.readFile(p, 'utf-8');
            // 🩹 DF-28 同批：清洗 UTF-8 BOM（同扫描主路径；否则带 BOM 的世界书会被判「解析失败」）
            const data = JSON.parse(text.replace(/^\uFEFF/, ''));
            // 🛡️ PK-24：与完整扫描**同一把守门员**，结果写回 worldbook 缓存供下次秒开过滤
            const valid = isValidWorldbook(data);
            validCache[p] = { mtime: mt, valid };
            dirty = true;
            if (!valid) {
              // ❌ 非世界书：**不写 metaCache**（避免产生假书名/假词条数），并清理可能存在的旧记录
              if (metaCache[p]) { delete metaCache[p]; }
              // 🩹 G4：给出可读原因（区分「结构不对」与「解析失败」两种截然不同的情况）
              return {
                path: p, wbName: null, entryCount: null, valid: false, cached: false,
                reason: '结构校验未通过（不是标准世界书：缺 entries 或字段形态不符）'
              };
            }
            const entries = Array.isArray(data.entries) ? data.entries
              : (data.entries && typeof data.entries === 'object' ? Object.values(data.entries) : null);
            const nm = (typeof data.name === 'string' && data.name.trim())
              ? data.name.trim() : path.basename(p, '.json');
            const cnt = entries ? entries.length : 0;
            // 🧠 S1'：**L1a 摘要**（零额外读盘 —— 正文已在内存）
            const keyHashes = entries ? buildKeyHashes(entries) : [];
            const exactHash = entries ? exactContentHash(entries) : null;
            // 🧬 S3'（2026-09-23）：**L1b simhash**（默认关闭；开启则零额外读盘，仅多花 CPU）
            const simhash = (WB_STORE_SIMHASH && entries && entries.length)
              ? computeSimhash64(simhashInputOf(entries)) : null;
            metaCache[p] = {
              mtime: mt, size: st.size, name: nm, entryCount: cnt,
              // ↓ L1a（供同名查重 S2'）
              keyHashes, exactContentHash: exactHash,
              // ↓ L1b（供内容级查重 S3'；未开启时为 undefined —— 缓存里不占空间）
              ...(simhash ? { simhash } : {})
            };
            return {
              path: p, wbName: nm, entryCount: cnt, valid: true, cached: false,
              keyHashes, exactContentHash: exactHash,
              simhash: simhash || null
            };
          } catch (e) {
            // 解析失败 → 判定无效（与完整扫描一致：坏 JSON 不是世界书）
            validCache[p] = { mtime: mt, valid: false };
            if (metaCache[p]) delete metaCache[p];
            dirty = true;
            // 🩹 G4：带出解析失败原文摘要（便于用户判断是「文件损坏」还是「根本不是 JSON」）
            return { path: p, wbName: null, entryCount: null, valid: false, error: e.message, cached: false, reason: 'JSON 解析失败：' + e.message };
          }
        }));
        for (const x of part) if (x) out.push(x);
        sendMetaProgress();
      }
      if (dirty) saveScanCache();
      if (oversizedCount > 0) {
        // 📢 PK-26 教训「静默 = 坏了」：超限书**必须可见**（否则用户以为查重漏了书）
        console.warn(`[wb:meta] ${oversizedCount} 本世界书超过体积守卫 ${Math.round(WB_META_MAX_BYTES / 1048576)}MB，已跳过摘要（oversized）`);
      }
      try { event.sender.send('wb:meta-progress', { done: total, total, finished: true, oversized: oversizedCount }); } catch (e) { /* 忽略 */ }
      return { success: true, data: out, oversized: oversizedCount };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 物理覆写世界书（保存前自动快照备份到 .bak_history，与角色卡保存逻辑保持一致）
  ipcMain.handle('wb:save', async (event, { filePath, data }) => {
    try {
      if (!filePath) return { success: false, error: '文件路径为空。' };
      // 【安全加固】仅放行白名单内的世界书文件
      if (!isPathAllowed(filePath)) return forbidden();
      if (!fs.existsSync(filePath)) return { success: false, error: '原文件不存在，无法保存。' };

      // 1. 数据清洗（剔除 _collapsed 等临时 UI 字段 + 前端临时 uid，保证落盘 JSON 100% 符合酒馆原生规范）
      // 🆔 DF-21（2026-09-24 真修复）：再把 `entries` **数组还原为 ST 原生字典**（键 = uid）。
      //    背景：本应用载入时把 ST 的字典转成数组（`Object.values`），保存时若原样写回数组，
      //    产出的文件就**偏离 ST 原生格式**（实测真实库 26 本源文件 **100% 是字典**，
      //    经「载入→保存」后 **100% 变数组**）。详见 `restoreEntriesDict` 的取证。
      const cleanData = restoreEntriesDict(stripInternalFields(data));

      const fileContent = JSON.stringify(cleanData, null, 4);

      // 2. 物理快照备份（内容去重 + 超量清理；备份失败向上抛出 → 中止保存防数据丢失）
      const backupDir = path.join(app.getPath('userData'), 'jsTavern_Backups', 'worldbooks');
      await backupWorldbookSnapshot(backupDir, path.basename(filePath, '.json'), filePath);

      // 3. 原子覆写新文件（tmp 唯一命名 + rename）
      //    🔧 v1.8.5 修复：旧版直接 writeFile 覆盖 —— 写入中途崩溃/断电会产出半截
      //    损坏 JSON；且并发保存共用 tmp 路径会互踩（与 file:saveCard 同款问题）
      const tmpPath = `${filePath}.${process.pid}.${Date.now()}_${Math.floor(Math.random() * 1e6)}.tmp`;
      try {
        await fs.promises.writeFile(tmpPath, fileContent, 'utf-8');
        await fs.promises.rename(tmpPath, filePath);
      } catch (writeErr) {
        await fs.promises.unlink(tmpPath).catch(() => { });
        throw writeErr;
      }
      return { success: true };
    } catch (err) {
      console.error('保存世界书失败:', err);
      return { success: false, error: err.message };
    }
  });

  // 从网络拉取世界书 JSON 文本（主进程 net.fetch 转发，彻底绕开渲染层 CORS 限制；
  // Discord CDN / GitHub Raw 等直链均可，前端 fetch 失败时自动回退到这里）
  ipcMain.handle('wb:fetchUrl', async (event, url) => {
    try {
      if (!url || !/^https?:\/\//i.test(url)) {
        return { success: false, error: '非法网址：仅支持 http/https 直链。' };
      }
      const response = await net.fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (JSK-Manager; compatible)' },
        redirect: 'follow'
      });
      if (!response.ok) {
        return { success: false, error: `网络请求失败 (状态码: ${response.status})` };
      }
      // 🔧 v1.8.5 修复：体积上限前置到响应头 —— 旧版先全量载入内存再检查，
      //    超大/恶意 URL（数 GB）会先吃满内存才拒绝；无 Content-Length 时仍保留载入后校验
      const declaredLen = Number(response.headers.get('content-length') || 0);
      if (declaredLen > MAX_WB_FETCH_BYTES) {
        return { success: false, error: '响应体过大（超过 50MB），已中止拉取。' };
      }
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf-8') > MAX_WB_FETCH_BYTES) {
        return { success: false, error: '响应体过大（超过 50MB），已中止拉取。' };
      }
      return { success: true, data: text };
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });

  // 🌐 从 URL 直链下载角色卡并导入到卡片库（支持 PNG 卡 / JSON 卡，Discord/GitHub 等 CDN 直链均可）
  ipcMain.handle('card:downloadFromUrl', async (event, { url, destFolder } = {}) => {
    try {
      if (!url || !/^https?:\/\//i.test(url)) {
        return { success: false, error: '非法网址：仅支持 http/https 直链。' };
      }
      // 【安全加固】目标目录必须是白名单内的卡片库
      if (!destFolder || !isPathAllowed(destFolder) || !fs.existsSync(destFolder) || !fs.statSync(destFolder).isDirectory()) {
        return { success: false, error: '目标卡片库目录无效（未设置或不在合法范围内）。' };
      }

      // 1. 下载二进制内容（角色卡是 PNG，必须按字节取，不能用 text）
      const response = await net.fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (JSK-Manager; compatible)' },
        redirect: 'follow'
      });
      if (!response.ok) {
        return { success: false, error: `网络请求失败 (状态码: ${response.status})` };
      }
      // 🔧 v1.8.5 修复：体积上限前置到响应头（同 wb:fetchUrl），
      //    防超大/恶意 URL 先吃满内存才被拒绝；无 Content-Length 时保留载入后校验
      const declaredLen = Number(response.headers.get('content-length') || 0);
      if (declaredLen > MAX_URL_DOWNLOAD_BYTES) {
        return { success: false, error: '文件过大（超过 20MB），已中止下载。' };
      }
      const buf = Buffer.from(await response.arrayBuffer());
      if (!buf || buf.length === 0) return { success: false, error: '下载内容为空。' };
      if (buf.length > MAX_URL_DOWNLOAD_BYTES) {
        return { success: false, error: '文件过大（超过 20MB），已中止下载。' };
      }

      // 2. 校验并识别卡片类型（PNG 内嵌 chara/ccv3 块 或 标准 JSON 卡）
      const urlName = decodeURIComponent((String(url).split('/').pop() || '').split(/[?#]/)[0] || '');
      const safeName = (n) => String(n || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim() || 'character';
      let card = null;
      let fileName = '';

      if (isPNGBuffer(buf)) {
        card = readTavernPNGChunk(buf);
        if (!card) return { success: false, error: 'PNG 内未找到角色卡数据 (chara/ccv3)，请确认是角色卡图片。' };
        const base = getCardName(card) || urlName.replace(/\.(png|webp|jpe?g)$/i, '') || 'character';
        fileName = safeName(base) + '.png';
      } else {
        // 按 JSON 卡处理
        try {
          card = JSON.parse(buf.toString('utf-8').replace(/^\uFEFF/, ''));
        } catch (e) {
          return { success: false, error: '无法识别的文件：既不是有效的 PNG 角色卡，也不是 JSON 角色卡。' };
        }
        if (!card || typeof card !== 'object' || (!card.data && !card.name)) {
          return { success: false, error: 'JSON 不是有效的角色卡数据（缺少 name/data 字段）。' };
        }
        const base = getCardName(card) || urlName.replace(/\.json$/i, '') || 'character';
        fileName = safeName(base) + '.json';
      }

      // 3. 同名跳过（绝不覆盖用户已有卡片）+ 落盘
      const destPath = path.join(destFolder, fileName);
      if (fs.existsSync(destPath)) {
        return { success: false, error: `已存在同名卡片「${fileName}」，已跳过（不覆盖）。`, skipped: true };
      }
      fs.writeFileSync(destPath, buf);

      return { success: true, filePath: destPath, fileName, name: getCardName(card) || fileName };
    } catch (err) {
      console.error('从链接下载角色卡失败:', err);
      return { success: false, error: err.message || String(err) };
    }
  });

  // 新建世界书文件（网址导入落盘用；自动创建父目录，剔除 _ 前缀与 uid 临时字段防污染）
  ipcMain.handle('wb:create', async (event, { filePath, data }) => {
    try {
      if (!filePath) return { success: false, error: '文件路径为空。' };
      // 【安全加固】仅允许在世界书白名单目录内新建
      if (!isPathAllowed(filePath)) return forbidden();
      if (fs.existsSync(filePath)) return { success: false, error: '目标文件已存在，请换一个文件名。' };
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      // 🆔 DF-21：新建同样还原 ST 原生字典形态（键 = uid），与 wb:save 同口径
      const cleanData = restoreEntriesDict(stripInternalFields(data));
      await fs.promises.writeFile(filePath, JSON.stringify(cleanData, null, 4), 'utf-8');
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 重命名世界书物理文件（内存列表同步由渲染进程负责；改名后 .bak_history 历史备份不受影响）
  ipcMain.handle('wb:rename', async (event, { oldPath, newPath }) => {
    try {
      if (!oldPath || !newPath) return { success: false, error: '路径为空。' };
      // 【安全加固】新旧路径都必须在白名单内（防越权移动文件）
      if (!isPathAllowed(oldPath) || !isPathAllowed(newPath)) return forbidden();
      if (!fs.existsSync(oldPath)) return { success: false, error: '原文件不存在。' };
      if (fs.existsSync(newPath)) return { success: false, error: '目标文件已存在，请换一个名称。' };
      await fs.promises.rename(oldPath, newPath);
      return { success: true, newPath };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 🌍 世界书专属：列表某本世界书的历史快照（userData/jsTavern_Backups/worldbooks，按时间倒序）
  ipcMain.handle('wb:listSnapshots', async (event, filePath) => {
    try {
      if (!filePath) return { success: false, error: '文件路径为空。' };
      const backupDir = path.join(app.getPath('userData'), 'jsTavern_Backups', 'worldbooks');
      if (!fs.existsSync(backupDir)) return { success: true, data: [] };
      const baseName = path.basename(filePath, '.json');
      const files = await fs.promises.readdir(backupDir);
      const snaps = files
        .filter(f => isSnapshotOf(f, baseName) && f.endsWith('.json'))
        .sort()
        .reverse(); // 时间戳内已含可排序 ISO 串，倒序后最新在前
      const detail = await Promise.all(snaps.map(async f => {
        const p = path.join(backupDir, f);
        const st = await fs.promises.stat(p).catch(() => null);
        return { file: f, path: p, mtime: st ? st.mtimeMs : 0, size: st ? st.size : 0 };
      }));
      return { success: true, data: detail };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 🌍 世界书专属：回滚到指定快照（先备份当前版本，再用快照覆盖）
  ipcMain.handle('wb:restoreSnapshot', async (event, { filePath, snapshotPath }) => {
    try {
      if (!filePath || !snapshotPath) return { success: false, error: '参数缺失。' };
      if (!isPathAllowed(filePath)) return forbidden();
      const backupDir = path.join(app.getPath('userData'), 'jsTavern_Backups', 'worldbooks');
      const baseName = path.basename(filePath, '.json');
      const resolvedSnapshot = path.resolve(snapshotPath);
      const resolvedBackupDir = path.resolve(backupDir);
      // 【安全加固】仅允许回滚世界书快照目录内、且属于当前世界书本体的快照文件。
      // 旧版仅要求位于 userData 下，仍可能把其他业务文件或别的世界书快照复制覆盖到当前世界书。
      if (path.dirname(resolvedSnapshot).toLowerCase() !== resolvedBackupDir.toLowerCase()) {
        return { success: false, error: '非法快照路径：仅能回滚世界书快照目录内的文件。' };
      }
      if (!isSnapshotOf(path.basename(resolvedSnapshot), baseName) || !resolvedSnapshot.toLowerCase().endsWith('.json')) {
        return { success: false, error: '非法快照文件：该快照不属于当前世界书。' };
      }
      if (!fs.existsSync(resolvedSnapshot)) return { success: false, error: '快照文件不存在。' };
      // 🔧 修复「回滚快照无限增值」：旧版每次回滚都无条件备份当前版本且从不清理，
      //   在多个快照间反复回滚时，同一内容被反复复制成新快照，列表只增不减。
      //   现改用 backupWorldbookSnapshot：已留档版本跳过备份 + 超量自动清理。
      if (fs.existsSync(filePath)) {
        await backupWorldbookSnapshot(backupDir, baseName, filePath);
      }
      await fs.promises.copyFile(resolvedSnapshot, filePath);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 🌍 世界书专属：删除一条历史快照（双保险防误删：仅限世界书快照目录内 + 文件名须符合快照格式）
  ipcMain.handle('wb:deleteSnapshot', async (event, snapshotPath) => {
    try {
      if (!snapshotPath || typeof snapshotPath !== 'string') return { success: false, error: '参数缺失。' };
      // 安全校验①：必须位于 userData 世界书快照专属备份目录内（防任意文件删除原语）
      const backupDir = path.resolve(app.getPath('userData'), 'jsTavern_Backups', 'worldbooks');
      const resolved = path.resolve(snapshotPath);
      if (path.dirname(resolved).toLowerCase() !== backupDir.toLowerCase()) {
        return { success: false, error: '非法快照路径：仅能删除世界书快照目录内的文件。' };
      }
      // 安全校验②：文件名必须符合快照命名格式（baseName_ISO时间戳.json）
      if (!/_\d{4}-\d{2}-\d{2}T/.test(path.basename(snapshotPath))) {
        return { success: false, error: '非法快照文件名，操作被拒绝。' };
      }
      if (!fs.existsSync(snapshotPath)) return { success: false, error: '快照文件不存在。' };
      await fs.promises.unlink(snapshotPath);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 🌍 世界书专属：批量导出（源须在白名单内；目标目录由用户 dialog 显式选择）
  ipcMain.handle('wb:exportBatch', async (event, filePaths) => {
    try {
      if (!Array.isArray(filePaths) || filePaths.length === 0) return { success: false, error: '未选择任何世界书。' };
      const { canceled, filePaths: targetDirs } = await dialog.showOpenDialog({
        properties: ['openDirectory'],
        title: '选择世界书批量导出的目标文件夹'
      });
      if (canceled || targetDirs.length === 0) return { success: false, error: '用户取消操作' };
      const outDir = path.join(targetDirs[0], `Worldbook_Batch_Export_${Date.now()}`);
      await fs.promises.mkdir(outDir, { recursive: true });
      let count = 0;
      for (const p of filePaths) {
        if (!isPathAllowed(p) || !fs.existsSync(p)) continue;
        await fs.promises.copyFile(p, path.join(outDir, path.basename(p)));
        count++;
      }
      return { success: true, count, outDir };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ==========================================
  // ⚙️ 预设 (Preset) 专属物理文件接口
  // ==========================================

  // 智能校验：是否为酒馆预设 JSON（OpenAI Settings / Presets 目录下的 .json）
  function isValidPreset(pData) {
    if (!pData || typeof pData !== 'object') return false;
    // 排除角色卡 / 世界书
    if (pData.spec === 'chara_card_v2' || pData.spec === 'chara_card_v3') return false;
    if (pData.entries) return false;
    // 预设常见字段：prompts / prompt_order / temperature / max_tokens 等
    const presetKeys = ['prompts', 'prompt_order', 'temperature', 'max_tokens', 'max_context', 'rep_pen', 'top_p', 'openai_model'];
    const hasPresetField = presetKeys.some(k => k in pData);
    return hasPresetField;
  }

  // 扫描预设目录（仅限 .json，经 isValidPreset 过滤）
  ipcMain.handle('preset:scan', async (event, dirPath) => {
    try {
      if (!dirPath || !fs.existsSync(dirPath)) {
        return { success: false, error: '目录不存在: ' + dirPath };
      }
      // 安全加固：未授权目录需通过预设指纹验证
      if (!isPathAllowed(dirPath)) {
        let hasPresetFingerprint = false;
        try {
          const names = fs.readdirSync(dirPath).filter(n => n.toLowerCase().endsWith('.json')).slice(0, 20);
          for (const n of names) {
            try {
              if (isValidPreset(JSON.parse(fs.readFileSync(path.join(dirPath, n), 'utf-8')))) {
                hasPresetFingerprint = true;
                break;
              }
            } catch (e) { /* 单个损坏文件继续检查下一个 */ }
          }
        } catch (e) { /* 目录不可读按无指纹处理 */ }
        if (!hasPresetFingerprint) {
          return { success: false, error: '该目录不含有效预设文件，或目录来源未经验证，已拒绝授权。请通过「打开预设目录」按钮重新选择。' };
        }
        addAllowedRoot(dirPath);
      }

      const results = [];
      const skipped = [];   // 📢 DF-18：预设侧同款可见化（与 wb:scan 一致）
      const visitedDirs = new Set();
      // 🚀 v1.8.6 性能优化：目录递归串行（防环路），目录内 JSON 32 路并发解析
      const SCAN_JSON_BATCH = 32;
      const walk = async (dir, depth = 0) => {
        let realDir;
        try { realDir = fs.realpathSync(dir); } catch (e) { return; }
        if (visitedDirs.has(realDir)) return;
        visitedDirs.add(realDir);
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        const dirs = [];
        const jsonFiles = [];
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue;
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            // 🚀 v1.8.6：黑名单目录（node_modules/.git 等海量垃圾）直接剪枝
            if (skipFolders.includes(entry.name.toLowerCase())) continue;
            dirs.push(fullPath);
            continue;
          }
          if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.json') jsonFiles.push(fullPath);
        }
        // 🚀 v1.8.6 深度剪枝：预设有效文件实测都在一级/二级目录内，限 2 层
        //    （H:\01 这种根级预设目录含 3 万+ 深层子目录，深度限制是启动提速关键）
        if (depth >= 2) return;
        const cache = (loadScanCache().preset = loadScanCache().preset || {});

        // 📊 DF-18 分级（与世界书侧同款）：先 stat，再分常规 / 大文件两档
        const statOf = new Map();
        await Promise.all(jsonFiles.map(async (fullPath) => {
          try { statOf.set(fullPath, await fs.promises.stat(fullPath)); } catch (e) { /* 按不可读处理 */ }
        }));
        const normalFiles = [];
        const heavyFiles = [];
        for (const fullPath of jsonFiles) {
          const st = statOf.get(fullPath);
          if (!st) { skipped.push({ path: fullPath, size: 0, reason: '文件无法读取（stat 失败）' }); continue; }
          if (st.size > SCAN_INLINE_MAX_BYTES) heavyFiles.push(fullPath);
          else normalFiles.push(fullPath);
        }

        const PRESET_HINTS = ['prompts', 'prompt_order', 'temperature', 'max_tokens', 'max_context', 'rep_pen', 'top_p', 'openai_model'];
        const handleOne = async (fullPath) => {
          try {
            const st = statOf.get(fullPath);
            const mt = Math.round(st.mtimeMs);
            const cached = cache[fullPath];
            // 🚀 增量缓存：已知无效且 mtime 未变 → 跳过 readFile+JSON.parse（大目录提速关键）
            //    ⚠️ DF-18：只认 valid === false（明确否定），valid === null 表示未判定 → 不跳过
            if (cached && cached.mtime === mt && cached.valid === false) {
              skipped.push({ path: fullPath, size: st.size, reason: '此前已判定为非预设（缓存，mtime 未变）' });
              return;
            }
            // 超大文件（>50MB）：不 parse，只回元数据
            if (st.size > SCAN_PARSE_MAX_BYTES) {
              results.push({
                path: fullPath, name: path.basename(fullPath),
                size: st.size, mtime: st.mtimeMs, heavy: true, dataLoaded: false, data: null
              });
              cache[fullPath] = { mtime: mt, valid: null };
              return;
            }
            // 🩹 DF-28 根治（2026-10-03）：**删除「头部 64KB 预检」** —— 同 wb:scan 口径：
            //    「用部分样本判拒绝」从根上会误杀（实测 `"temperature"` 被挤出 64KB 窗口到
            //    714.9KB / 853.0KB / 90.2KB 处，旧逻辑每次扫描都跳过）；
            //    全量 parse 成本实测可忽略（116 文件 / 61.8MB ≈ 0.5s，首次后走缓存）——直接全量解析。
            //    ⚠️ 保留 50MB 上限与缓存。
            const content = await fs.promises.readFile(fullPath, 'utf-8');
            // 🩹 DF-28 同批：清洗 UTF-8 BOM（带 BOM 的 JSON 会被 JSON.parse 判「解析失败」静默跳过）
            const pData = JSON.parse(content.replace(/^\uFEFF/, ''));
            const valid = isValidPreset(pData);
            cache[fullPath] = { mtime: mt, valid };
            if (valid) {
              results.push({
                path: fullPath, name: path.basename(fullPath),
                size: st.size, mtime: st.mtimeMs,
                heavy: st.size > SCAN_INLINE_MAX_BYTES,
                dataLoaded: true, data: pData
              });
            } else {
              skipped.push({ path: fullPath, size: st.size, reason: '结构校验未通过（不是标准预设）' });
            }
          } catch (parseErr) {
            // 损坏或非标准 JSON：记入 skipped（不再完全静默）
            console.warn('[preset:scan] 跳过非预设文件:', path.basename(fullPath), parseErr.message);
            skipped.push({ path: fullPath, size: (statOf.get(fullPath) || {}).size || 0, reason: '解析失败：' + parseErr.message });
          }
        };

        for (let i = 0; i < normalFiles.length; i += SCAN_JSON_BATCH) {
          const batch = normalFiles.slice(i, i + SCAN_JSON_BATCH);
          await Promise.all(batch.map(f => handleOne(f)));
        }
        for (let i = 0; i < heavyFiles.length; i += SCAN_HEAVY_CONCURRENCY) {
          const batch = heavyFiles.slice(i, i + SCAN_HEAVY_CONCURRENCY);
          await Promise.all(batch.map(f => handleOne(f)));
        }

        for (const d of dirs) await walk(d, depth + 1);
      };
      await walk(dirPath);
      saveScanCache();
      return { success: true, data: results, skipped };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 物理覆写预设文件（保存前自动快照备份）
  ipcMain.handle('preset:save', async (event, { filePath, data }) => {
    try {
      if (!filePath) return { success: false, error: '文件路径为空。' };
      if (!isPathAllowed(filePath)) return forbidden();
      if (!fs.existsSync(filePath)) return { success: false, error: '原文件不存在，无法保存。' };

      // 数据清洗（剔除 _ 前缀临时字段）
      const cleanData = JSON.parse(JSON.stringify(data, (key, value) => {
        if (key.startsWith('_')) return undefined;
        return value;
      }));
      const fileContent = JSON.stringify(cleanData, null, 4);

      // 快照备份
      const backupDir = path.join(app.getPath('userData'), 'jsTavern_Backups', 'presets');
      await backupWorldbookSnapshot(backupDir, path.basename(filePath, '.json'), filePath);

      // 原子覆写
      const tmpPath = `${filePath}.${process.pid}.${Date.now()}_${Math.floor(Math.random() * 1e6)}.tmp`;
      try {
        await fs.promises.writeFile(tmpPath, fileContent, 'utf-8');
        await fs.promises.rename(tmpPath, filePath);
      } catch (writeErr) {
        await fs.promises.unlink(tmpPath).catch(() => { });
        throw writeErr;
      }
      return { success: true };
    } catch (err) {
      console.error('保存预设失败:', err);
      return { success: false, error: err.message };
    }
  });

  // 新建预设文件
  ipcMain.handle('preset:create', async (event, { filePath, data }) => {
    try {
      if (!filePath) return { success: false, error: '文件路径为空。' };
      if (!isPathAllowed(filePath)) return forbidden();
      if (fs.existsSync(filePath)) return { success: false, error: '目标文件已存在，请换一个文件名。' };
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      const cleanData = JSON.parse(JSON.stringify(data, (key, value) => {
        if (key.startsWith('_')) return undefined;
        return value;
      }));
      await fs.promises.writeFile(filePath, JSON.stringify(cleanData, null, 4), 'utf-8');
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 重命名预设物理文件
  ipcMain.handle('preset:rename', async (event, { oldPath, newPath }) => {
    try {
      if (!oldPath || !newPath) return { success: false, error: '路径为空。' };
      if (!isPathAllowed(oldPath) || !isPathAllowed(newPath)) return forbidden();
      if (!fs.existsSync(oldPath)) return { success: false, error: '原文件不存在。' };
      if (fs.existsSync(newPath)) return { success: false, error: '目标文件已存在，请换一个名称。' };
      await fs.promises.rename(oldPath, newPath);
      return { success: true, newPath };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 预设快照：列表
  ipcMain.handle('preset:listSnapshots', async (event, filePath) => {
    try {
      if (!filePath) return { success: false, error: '文件路径为空。' };
      const backupDir = path.join(app.getPath('userData'), 'jsTavern_Backups', 'presets');
      if (!fs.existsSync(backupDir)) return { success: true, data: [] };
      const baseName = path.basename(filePath, '.json');
      const files = await fs.promises.readdir(backupDir);
      const snaps = files
        .filter(f => isSnapshotOf(f, baseName) && f.endsWith('.json'))
        .sort()
        .reverse();
      const detail = await Promise.all(snaps.map(async f => {
        const p = path.join(backupDir, f);
        const st = await fs.promises.stat(p).catch(() => null);
        return { file: f, path: p, mtime: st ? st.mtimeMs : 0, size: st ? st.size : 0 };
      }));
      return { success: true, data: detail };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 预设快照：回滚
  ipcMain.handle('preset:restoreSnapshot', async (event, { filePath, snapshotPath }) => {
    try {
      if (!filePath || !snapshotPath) return { success: false, error: '参数缺失。' };
      if (!isPathAllowed(filePath)) return forbidden();
      const backupDir = path.join(app.getPath('userData'), 'jsTavern_Backups', 'presets');
      const baseName = path.basename(filePath, '.json');
      const resolvedSnapshot = path.resolve(snapshotPath);
      const resolvedBackupDir = path.resolve(backupDir);
      if (path.dirname(resolvedSnapshot).toLowerCase() !== resolvedBackupDir.toLowerCase()) {
        return { success: false, error: '非法快照路径：仅能回滚预设快照目录内的文件。' };
      }
      if (!isSnapshotOf(path.basename(resolvedSnapshot), baseName) || !resolvedSnapshot.toLowerCase().endsWith('.json')) {
        return { success: false, error: '非法快照文件：该快照不属于当前预设。' };
      }
      if (!fs.existsSync(resolvedSnapshot)) return { success: false, error: '快照文件不存在。' };
      if (fs.existsSync(filePath)) {
        await backupWorldbookSnapshot(backupDir, baseName, filePath);
      }
      await fs.promises.copyFile(resolvedSnapshot, filePath);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 预设快照：删除
  ipcMain.handle('preset:deleteSnapshot', async (event, snapshotPath) => {
    try {
      if (!snapshotPath || typeof snapshotPath !== 'string') return { success: false, error: '参数缺失。' };
      const backupDir = path.resolve(app.getPath('userData'), 'jsTavern_Backups', 'presets');
      const resolved = path.resolve(snapshotPath);
      if (path.dirname(resolved).toLowerCase() !== backupDir.toLowerCase()) {
        return { success: false, error: '非法快照路径：仅能删除预设快照目录内的文件。' };
      }
      if (!/_\d{4}-\d{2}-\d{2}T/.test(path.basename(snapshotPath))) {
        return { success: false, error: '非法快照文件名，操作被拒绝。' };
      }
      if (!fs.existsSync(snapshotPath)) return { success: false, error: '快照文件不存在。' };
      await fs.promises.unlink(snapshotPath);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 预设批量导出
  ipcMain.handle('preset:exportBatch', async (event, filePaths) => {
    try {
      if (!Array.isArray(filePaths) || filePaths.length === 0) return { success: false, error: '未选择任何预设。' };
      const { canceled, filePaths: targetDirs } = await dialog.showOpenDialog({
        properties: ['openDirectory'],
        title: '选择预设批量导出的目标文件夹'
      });
      if (canceled || targetDirs.length === 0) return { success: false, error: '用户取消操作' };
      const outDir = path.join(targetDirs[0], `Preset_Batch_Export_${Date.now()}`);
      await fs.promises.mkdir(outDir, { recursive: true });
      let count = 0;
      for (const p of filePaths) {
        if (!isPathAllowed(p) || !fs.existsSync(p)) continue;
        await fs.promises.copyFile(p, path.join(outDir, path.basename(p)));
        count++;
      }
      return { success: true, count, outDir };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ==========================================
  // 🧩 插件 (Plugin) 专属物理文件接口
  // ==========================================

  // 智能校验：是否为「酒馆助手 JSON 脚本」（content 为注入 JS 字符串 + 可选 buttons）
  function isValidPluginJson(pData) {
    if (!pData || typeof pData !== 'object') return false;
    // 🎨 UI 主题（晦明v2.6 等）：纯配色 JSON，没有 content/name 也合法。
    //    历史上这里只认 `content` 字符串，主题文件被直接丢弃 → 插件库根本看不到主题，
    //    「效果」页也就永远没有主题可预览。主题判定放在最前面，优先于脚本规则。
    if (isThemeJson(pData)) return true;
    if (typeof pData.content !== 'string') return false;
    // 排除角色卡 / 世界书 / 预设
    if (pData.spec === 'chara_card_v2' || pData.spec === 'chara_card_v3') return false;
    if (pData.entries) return false;
    if (['prompts', 'prompt_order', 'temperature', 'max_tokens'].some(k => k in pData)) return false;
    // 至少要有 name / id / buttons 之一，才算插件脚本
    return !!(pData.name || pData.id || Array.isArray(pData.buttons));
  }

  /**
   * 判断是否为酒馆 UI 主题 JSON（纯配色配置，无可执行代码）
   * 判定：顶层命中 ≥3 个酒馆配色字段，且**不是**角色卡/世界书/预设。
   * 与 js/plugins/pluginClassify.js 的 THEME_COLOR_KEYS 保持一致（那边是前端分类，这里只做收录门禁）。
   */
  function isThemeJson(pData) {
    if (!pData || typeof pData !== 'object' || Array.isArray(pData)) return false;
    // 明确排除其它 JSON 类型（避免误收）
    if (pData.spec === 'chara_card_v2' || pData.spec === 'chara_card_v3') return false;
    if (pData.entries && typeof pData.entries === 'object') return false; // 世界书
    if (['prompts', 'prompt_order'].some(k => k in pData)) return false; // 预设
    const themeKeys = [
      'main_text_color', 'italics_text_color', 'underline_text_color', 'quote_text_color',
      'blur_tint_color', 'chat_tint_color', 'user_mes_blur_tint_color', 'bot_mes_blur_tint_color',
      'shadow_color', 'border_color', 'blur_strength',
    ];
    let hits = 0;
    for (const k of themeKeys) {
      if (Object.prototype.hasOwnProperty.call(pData, k)) hits++;
    }
    return hits >= 3;
  }

  // 校验扩展工程 manifest.json。兼容三种 SillyTavern 扩展格式：
  //   ① 原生扩展：manifest_version 字段
  //   ② 原生扩展：extensions[] 数组
  //   ③ 独立扩展（st-yuzi-phone 等）：display_name + js/css 入口（js 或 css 至少其一）
  function isValidExtensionManifest(mData) {
    if (!mData || typeof mData !== 'object') return false;
    if (mData.manifest_version !== undefined) return true;
    if (Array.isArray(mData.extensions) && mData.extensions.length > 0) return true;
    if (typeof mData.display_name === 'string' && mData.display_name.trim()) {
      if (typeof mData.js === 'string' && mData.js.trim()) return true;
      if (typeof mData.css === 'string' && mData.css.trim()) return true;
    }
    return false;
  }

  // 递归收集某扩展工程根目录下的文件树（js/css/json/html 等文本资源；跳过黑名单目录）
  function collectExtensionFiles(rootDir) {
    const files = [];
    const walk = (dir) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (skipFolders.includes(entry.name.toLowerCase())) continue;
          walk(full);
        } else if (entry.isFile()) {
          files.push(full);
        }
      }
    };
    walk(rootDir);
    return files;
  }

  // 🔗 插件「链接安装」—— 对齐 SillyTavern 官方 install 接口的行为
  //    （参考 E:\AI\SillyTavern\src\endpoints\extensions.js 的 POST /install）：
  //      · 仅接受 http / https
  //      · 目录名 = 仓库名（去 .git / .zip 后缀）经 sanitize
  //      · 目标已存在 ⇒ 拒绝（**绝不覆盖**已有插件，官方返回 409）
  //      · 装完必须能解析 manifest.json，否则**回滚删除**，不留半成品
  //    差异：官方用 `git clone --depth 1`，本机不保证有 git，故改用 codeload zip
  //    + 系统自带 bsdtar 解压（Windows 10+ 自带，libarchive 原生支持 zip）。
  ipcMain.handle('plugin:installFromUrl', async (event, { url, dirPath, replace } = {}) => {
    const out = { success: false, error: '', saved: [], folder: '', name: '', version: '', author: '' };
    let stagingDir = '';
    let finalDir = '';
    try {
      // ── 1. 参数校验 ────────────────────────────────────────────
      const rawUrl = String(url || '').trim();
      if (!rawUrl) { out.error = '请填写插件链接'; return out; }
      let parsed;
      try { parsed = new URL(rawUrl); } catch (e) { out.error = '链接格式不正确'; return out; }
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        out.error = '只支持 http / https 开头的链接（与酒馆一致）';
        return out;
      }
      if (!dirPath) { out.error = '请先选择插件库目录'; return out; }
      if (!isPathAllowed(dirPath)) { out.error = '目标目录未授权（请先用「打开插件目录」选择一次）'; return out; }
      if (!fs.existsSync(dirPath)) { out.error = '目标目录不存在'; return out; }

      // ── 2. 解析链接形态 ────────────────────────────────────────
      const plan = parseInstallUrl(rawUrl);
      if (plan.kind === 'unknown') { out.error = plan.reason || '无法识别的链接'; return out; }

      // 目录名规则对齐官方：取 pathname basename，去掉 .git / .zip
      const sanitizeName = (n) => String(n || '')
        .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
        .replace(/\.(git|zip|tar|gz)$/i, '')
        .replace(/\s+/g, ' ').trim();
      let folderName = sanitizeName(plan.displayName || plan.repo || 'plugin');
      if (!folderName) { out.error = '无法从链接推断插件名称'; return out; }

      // ── 3. 单文件插件（.json / .js）：直接落盘 ─────────────────
      if (plan.kind === 'single-file') {
        const fileName = sanitizeName(plan.fileName) || 'plugin.json';
        const destPath = path.join(dirPath, fileName);
        if (fs.existsSync(destPath) && !replace) {
          out.error = `已存在同名文件「${fileName}」，未覆盖`;
          out.skipped = true;
          return out;
        }
        const resp = await net.fetch(rawUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (JSK-Manager; compatible)' },
          redirect: 'follow',
        });
        if (!resp.ok) { out.error = `下载失败（HTTP ${resp.status}）`; return out; }
        const declared = Number(resp.headers.get('content-length') || 0);
        if (declared > MAX_URL_DOWNLOAD_BYTES) { out.error = '文件过大（超过 20MB）'; return out; }
        const buf = Buffer.from(await resp.arrayBuffer());
        if (!buf.length) { out.error = '下载内容为空'; return out; }
        if (buf.length > MAX_URL_DOWNLOAD_BYTES) { out.error = '文件过大（超过 20MB）'; return out; }
        // JSON 插件必须先验证能解析，避免把错误页存成"插件"
        if (/\.json$/i.test(fileName)) {
          let obj = null;
          try { obj = JSON.parse(buf.toString('utf-8').replace(/^\uFEFF/, '')); } catch (e) { obj = null; }
          if (!obj) { out.error = '下载到的不是有效 JSON（可能是错误页）'; return out; }
          if (!isValidPluginJson(obj)) { out.error = '该 JSON 不是酒馆插件（缺 content / id 等字段）'; return out; }
        }
        await fs.promises.writeFile(destPath, buf);
        out.success = true;
        out.saved = [fileName];
        out.folder = dirPath;
        out.name = fileName.replace(/\.(json|m?js)$/i, '');
        return out;
      }

      // ── 4. 仓库 / zip：下载压缩包到临时目录 ────────────────────
      let zipUrl = rawUrl;
      if (plan.kind === 'github-repo') {
        // 先用声明分支，失败再退默认分支（HEAD）
        zipUrl = gitHubZipUrl(plan.owner, plan.repo, plan.branch);
      }

      const fetchZip = async (u) => {
        const resp = await net.fetch(u, {
          headers: { 'User-Agent': 'Mozilla/5.0 (JSK-Manager; compatible)' },
          redirect: 'follow',
        });
        if (!resp.ok) return { ok: false, status: resp.status, buf: null };
        const declared = Number(resp.headers.get('content-length') || 0);
        if (declared > MAX_PLUGIN_ZIP_BYTES) return { ok: false, status: 'too-large', buf: null };
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length > MAX_PLUGIN_ZIP_BYTES) return { ok: false, status: 'too-large', buf: null };
        return { ok: true, status: resp.status, buf };
      };

      let got = await fetchZip(zipUrl);
      // 分支不存在 ⇒ 退回默认分支再试一次（官方没有这一步，但用户在 /tree/ 里写错分支很常见）
      if (!got.ok && plan.kind === 'github-repo' && plan.branch) {
        zipUrl = gitHubZipUrl(plan.owner, plan.repo, '');
        got = await fetchZip(zipUrl);
      }
      if (!got.ok) {
        out.error = got.status === 'too-large'
          ? '插件压缩包过大（超过 50MB），已中止'
          : `下载失败（HTTP ${got.status}）`;
        return out;
      }
      if (!got.buf || !got.buf.length) { out.error = '下载内容为空'; return out; }

      // ── 5. 解压到临时目录（bsdtar 原生支持 zip，无需第三方依赖）──
      //    ⚠️ 暂存目录**优先建在插件库所在盘**（dirPath 下），这样最后落盘是
      //    「同盘 rename」而不是跨盘复制；系统临时盘（通常是 C:）只在目标不可写时兜底。
      //    即便如此，moveDir() 仍保留了 EXDEV 降级，双保险。
      const stagingParent = (() => {
        try {
          const wanted = path.join(dirPath, '.jsk-install-tmp');
          fs.mkdirSync(wanted, { recursive: true });
          // 快速可写探测
          const probeFile = path.join(wanted, '.w');
          fs.writeFileSync(probeFile, '');
          fs.unlinkSync(probeFile);
          return wanted;
        } catch (e) {
          return os.tmpdir();
        }
      })();
      stagingDir = path.join(
        stagingParent,
        `jsk-plugin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      );
      await fs.promises.mkdir(stagingDir, { recursive: true });
      const zipPath = path.join(stagingDir, '_pkg.zip');
      await fs.promises.writeFile(zipPath, got.buf);

      await new Promise((resolve, reject) => {
        const tar = spawn('tar', ['-xf', zipPath, '-C', stagingDir], { windowsHide: true });
        let errBuf = '';
        tar.stderr.on('data', (d) => { errBuf += String(d); });
        tar.on('error', (e) => reject(new Error('解压失败（系统缺少 tar）：' + e.message)));
        tar.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error('解压失败：' + (errBuf.trim() || `退出码 ${code}`)));
        });
      });
      try { await fs.promises.unlink(zipPath); } catch (e) { /* 忽略 */ }

      // ── 6. 定位真正的插件根（zip 常有一层 <repo>-<branch> 包裹）──
      const listDir = async (d) => {
        const ents = await fs.promises.readdir(d, { withFileTypes: true });
        return ents.map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file' }));
      };
      let pluginRoot = stagingDir;
      for (let i = 0; i < 3; i++) {
        const entries = await listDir(pluginRoot);
        const sub = pickPluginRoot(entries);
        if (!sub) {
          // 当前层不是插件根：若只有一层目录则下沉，否则停止
          const dirs = entries.filter((e) => e.type === 'dir');
          if (dirs.length === 1 && entries.filter((e) => e.type === 'file').length === 0) {
            pluginRoot = path.join(pluginRoot, dirs[0].name);
            continue;
          }
          break;
        }
        pluginRoot = path.join(pluginRoot, sub);
      }

      // ── 7. 校验：必须是可识别的插件（对齐官方「读 manifest，失败回滚」）──
      let manifest = null;
      const manifestPath = path.join(pluginRoot, 'manifest.json');
      if (fs.existsSync(manifestPath)) {
        try {
          manifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf-8').catch(() => '{}'));
        } catch (e) { manifest = null; }
      }
      const hasIndex = ['index.js', 'index.mjs', 'index.html']
        .some((f) => fs.existsSync(path.join(pluginRoot, f)));
      const hasPluginJson = fs.existsSync(pluginRoot)
        && (await listDir(pluginRoot)).some((e) => e.type === 'file' && /\.json$/i.test(e.name));

      if (!manifest && !hasIndex && !hasPluginJson) {
        out.error = '下载的内容不像插件：既没有 manifest.json，也没有 index.js / 插件 JSON';
        return out;   // finally 会清理临时目录
      }

      // 目录名优先用 manifest.name / display_name（更贴近插件真实名字）
      if (manifest && (manifest.display_name || manifest.name)) {
        const fromManifest = sanitizeName(manifest.display_name || manifest.name);
        if (fromManifest) folderName = fromManifest;
      }

      // ── 8. 落盘：目标已存在 ⇒ 拒绝（官方 409 行为，绝不覆盖）──
      //    ⚠️ 临时目录在系统盘（通常是 C:），插件库常在别的盘 ⇒ **不能用 fs.rename**，
      //    否则报 `EXDEV: cross-device link not permitted`（用户实测就是这个错）。
      //    统一走 moveDir()：先试 rename（同盘最快），跨盘降级为「递归复制 + 删源」。
      const moveDir = async (src, dest) => {
        try {
          await fs.promises.rename(src, dest);
        } catch (e) {
          if (e && e.code === 'EXDEV') {
            await fs.promises.cp(src, dest, { recursive: true, force: true });
            await fs.promises.rm(src, { recursive: true, force: true });
          } else {
            throw e;
          }
        }
      };

      finalDir = path.join(dirPath, folderName);
      if (fs.existsSync(finalDir)) {
        if (!replace) {
          out.error = `插件目录「${folderName}」已存在，未覆盖`;
          out.existed = true;
          return out;
        }
        // 用户明确要求覆盖 ⇒ 先备份改名，失败可回滚
        const backupDir = finalDir + '.bak-' + Date.now();
        await fs.promises.rename(finalDir, backupDir);
        try {
          await moveDir(pluginRoot, finalDir);
          await fs.promises.rm(backupDir, { recursive: true, force: true });
        } catch (e) {
          try {
            await fs.promises.rm(finalDir, { recursive: true, force: true });
            await fs.promises.rename(backupDir, finalDir);
          } catch (e2) { /* 尽力回滚 */ }
          throw e;
        }
      } else {
        await moveDir(pluginRoot, finalDir);
      }

      out.success = true;
      out.folder = finalDir;
      out.name = folderName;
      out.version = (manifest && manifest.version) || '';
      out.author = (manifest && (manifest.author || (Array.isArray(manifest.authors) ? manifest.authors.join(', ') : ''))) || '';
      out.saved = [folderName];
      addAllowedRoot(dirPath);
      return out;
    } catch (err) {
      out.error = err && err.message ? err.message : String(err);
      // 失败时把可能已写出的目录清干净（不留半成品）
      try {
        if (finalDir && fs.existsSync(finalDir) && out.success !== true) {
          // 只在 finalDir 是本次新建的情况下删除
          if (!out.existed) await fs.promises.rm(finalDir, { recursive: true, force: true });
        }
      } catch (e) { /* 忽略清理失败 */ }
      return out;
    } finally {
      try {
        if (stagingDir && fs.existsSync(stagingDir)) {
          await fs.promises.rm(stagingDir, { recursive: true, force: true });
        }
      } catch (e) { /* 忽略 */ }
      // 暂存父目录（插件库下的 .jsk-install-tmp）若已空则一并清掉，不留垃圾
      try {
        const parent = path.join(dirPath || '', '.jsk-install-tmp');
        if (dirPath && fs.existsSync(parent) && fs.readdirSync(parent).length === 0) {
          await fs.promises.rmdir(parent);
        }
      } catch (e) { /* 忽略 */ }
    }
  });

  // 扫描插件目录：识别三类形态 —— 酒馆助手 JSON 脚本 / 散落 JS 脚本 / 扩展工程（含 manifest.json 的目录）
  ipcMain.handle('plugin:scan', async (event, dirPath) => {
    try {
      if (!dirPath || !fs.existsSync(dirPath)) {
        return { success: false, error: '目录不存在: ' + dirPath };
      }
      if (!isPathAllowed(dirPath)) {
        let hasFingerprint = false;
        try {
          const names = fs.readdirSync(dirPath).slice(0, 200);
          for (const n of names) {
            const full = path.join(dirPath, n);
            try {
              const st = fs.statSync(full);
              if (st.isFile() && n.toLowerCase().endsWith('.json')) {
                try { if (isValidPluginJson(JSON.parse(fs.readFileSync(full, 'utf-8')))) { hasFingerprint = true; break; } } catch (e) { /* 继续 */ }
              }
            } catch (e) { /* 继续 */ }
          }
        } catch (e) { /* 目录不可读按无指纹处理 */ }
        if (!hasFingerprint) {
          return { success: false, error: '该目录不含有效插件文件，或目录来源未经验证，已拒绝授权。请通过「打开插件目录」按钮重新选择。' };
        }
        addAllowedRoot(dirPath);
      }

      const results = [];
      const visitedDirs = new Set();
      const walk = async (dir, depth = 0) => {
        let realDir;
        try { realDir = fs.realpathSync(dir); } catch (e) { return; }
        if (visitedDirs.has(realDir)) return;
        visitedDirs.add(realDir);
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });

        // ③ 扩展工程优先：含 manifest.json 的目录整目录作为一个插件，
        //    直接收录后 return（不再递归内部子目录），否则 dist/index.js、
        //    eslint.config.mjs、lib/*.js、tsconfig*.json 等工程文件会被误识别成
        //    独立散落脚本，导致「一个扩展裂变成五六个插件条目」。
        const hasManifest = entries.some(e => e.isFile() && e.name.toLowerCase() === 'manifest.json');
        if (hasManifest) {
          try {
            const mPath = path.join(dir, 'manifest.json');
            const mData = JSON.parse(await fs.promises.readFile(mPath, 'utf-8'));
            if (isValidExtensionManifest(mData)) {
              const files = collectExtensionFiles(dir).filter(f => {
                const fext = path.extname(f).toLowerCase();
                return ['.js', '.mjs', '.css', '.json', '.html', '.svg'].includes(fext);
              });
              results.push({ type: 'extension', root: dir, name: path.basename(dir), manifest: mData, files });
              return; // 扩展工程整目录收录完毕，不再递归内部
            }
          } catch (e) { /* 跳过损坏 manifest，按普通目录继续扫描 */ }
        }

        const dirs = [];
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue;
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (skipFolders.includes(entry.name.toLowerCase())) continue;
            dirs.push(fullPath);
            continue;
          }
          if (!entry.isFile()) continue;
          const ext = path.extname(entry.name).toLowerCase();

          // ① 酒馆助手 JSON 脚本 / 🎨 UI 主题 JSON：目录下任意 .json
          if (ext === '.json') {
            try {
              const st = await fs.promises.stat(fullPath);
              if (st.size > MAX_PLUGIN_SCRIPT_BYTES) return;
              const pData = JSON.parse(await fs.promises.readFile(fullPath, 'utf-8'));
              if (isValidPluginJson(pData)) {
                results.push({
                  type: 'json',
                  path: fullPath,
                  name: path.basename(fullPath),
                  data: pData,
                  // 🎨 主题类：前端据此走「主题预览」而不是脚本沙箱
                  isTheme: isThemeJson(pData),
                });
              }
            } catch (e) { /* 静默跳过非插件 JSON */ }
            continue;
          }

          // ② 散落 JS 脚本：顶层/次层 .js/.mjs（含 userscript / SlashRunner 命令）
          if (ext === '.js' || ext === '.mjs') {
            // 跳过扩展工程内部文件（其 manifest 已整体收录），仅散落脚本走单文件识别
            if (depth <= 1) {
              try {
                const st = await fs.promises.stat(fullPath);
                if (st.size > MAX_PLUGIN_SCRIPT_BYTES) return;
                const content = await fs.promises.readFile(fullPath, 'utf-8');
                results.push({ type: 'script', path: fullPath, name: path.basename(fullPath), content });
              } catch (e) { /* 跳过不可读文件 */ }
            }
            continue;
          }
        }
        if (depth >= 4) return; // 深度剪枝：插件工程多在 1~3 层内
        for (const d of dirs) await walk(d, depth + 1);
      };
      await walk(dirPath);
      return { success: true, data: results };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 读取扩展工程某个文本资源内容（供工作区「代码」页展示源码；白名单校验 + 文本类型限制）
  ipcMain.handle('plugin:readFile', async (event, filePath) => {
    try {
      if (!filePath || !isPathAllowed(filePath)) return forbidden();
      const ext = path.extname(filePath).toLowerCase();
      if (!['.js', '.mjs', '.css', '.json', '.html', '.svg'].includes(ext)) {
        return { success: false, error: '仅支持读取文本类资源（js/mjs/css/json/html/svg）。' };
      }
      const st = await fs.promises.stat(filePath);
      if (st.size > MAX_PLUGIN_SCRIPT_BYTES) return { success: false, error: '文件过大，已跳过读取。' };
      const content = await fs.promises.readFile(filePath, 'utf-8');
      return { success: true, data: content };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ✏️ 插件工作区「代码」页编辑保存：物理覆写插件文本资源（原子写；白名单 + 文本类型 + 体积上限三重校验）
  ipcMain.handle('plugin:writeFile', async (event, { filePath, content }) => {
    try {
      if (!filePath || !isPathAllowed(filePath)) return forbidden();
      if (typeof content !== 'string') return { success: false, error: '内容必须为文本。' };
      const ext = path.extname(filePath).toLowerCase();
      if (!['.js', '.mjs', '.css', '.json', '.html', '.svg'].includes(ext)) {
        return { success: false, error: '仅支持编辑文本类资源（js/mjs/css/json/html/svg）。' };
      }
      if (!fs.existsSync(filePath)) return { success: false, error: '原文件不存在，无法保存。' };
      if (Buffer.byteLength(content, 'utf-8') > MAX_PLUGIN_SCRIPT_BYTES) {
        return { success: false, error: '内容超过 2MB 上限，已拒绝保存。' };
      }
      // JSON 文件保存前语法校验：防止把整份插件 JSON 写坏（脚本 content 本身是字符串，不在此校验范围内）
      if (ext === '.json') {
        try { JSON.parse(content); } catch (e) {
          return { success: false, error: 'JSON 语法错误，已取消保存：' + e.message };
        }
      }
      // 原子覆写（tmp 唯一命名 + rename，失败清理 tmp，对齐 preset:save / wb:save 惯例）
      const tmpPath = `${filePath}.${process.pid}.${Date.now()}_${Math.floor(Math.random() * 1e6)}.tmp`;
      try {
        await fs.promises.writeFile(tmpPath, content, 'utf-8');
        await fs.promises.rename(tmpPath, filePath);
      } catch (writeErr) {
        await fs.promises.unlink(tmpPath).catch(() => { });
        throw writeErr;
      }
      return { success: true };
    } catch (err) {
      console.error('保存插件文件失败:', err);
      return { success: false, error: err.message };
    }
  });

  // 🧩 插件「效果」页预览：渲染进程生成预览 HTML 后存主进程内存，返回 app:// 预览 URL
  //    opts.rootDir：插件根目录（相对资源代理用，解决「资源加载不出来」）
  //    opts.reserveId：只分配 id 不存内容（渲染层需「先拿 id → 据此改写相对路径 → 再存内容」）
  //    opts.reuseId：复用上面那个 id 存内容（两阶段写入，避免出现两份预览）
  ipcMain.handle('plugin:setPreview', async (event, html, opts) => {
    try {
      const o = opts || {};
      // ① 预留阶段：内容可以为空，只回 id / url
      if (o.reserveId) {
        const id = setPluginPreview('', o.rootDir);
        return { success: true, id, url: 'app://index.html' + PREVIEW_PATH_PREFIX + id + '.html' };
      }
      if (typeof html !== 'string' || html.length === 0) return { success: false, error: '预览内容为空' };
      if (html.length > 5 * 1024 * 1024) return { success: false, error: '预览内容过大' };
      // ② 正式写入（可带 reuseId 覆盖预留那份）
      //    ⚠️ rootDir 必须「沿用预留时登记的值」：真实 ESM 模式下浏览器会立刻
      //    请求 app://…/__jsk_plugin_res__/<id>/<入口>，若此处用未传的 rootDir
      //    覆盖成空串，资源代理全部 404，模块树整体加载失败。
      let finalRootDir = o.rootDir;
      if ((finalRootDir === undefined || finalRootDir === '') && typeof o.reuseId === 'string') {
        const prev = previewStore.get(o.reuseId);
        if (prev && prev.rootDir) finalRootDir = prev.rootDir;
      }
      const id = setPluginPreview(html, finalRootDir, typeof o.reuseId === 'string' ? o.reuseId : undefined);
      // 🗂️ 资源代理按 previewId 定位插件根目录（见协议分支 PLUGIN_RES_PATH_PREFIX）
      return { success: true, id, url: 'app://index.html' + PREVIEW_PATH_PREFIX + id + '.html' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 🧩 聊天 HTML 段（状态栏界面）：存主进程内存 → 独立 app:// URL（跳过 CSP 注入，内联脚本可执行）
  ipcMain.handle('chat:setHtmlSegment', async (event, html) => {
    try {
      if (typeof html !== 'string' || html.length === 0) return { success: false, error: '内容为空' };
      if (html.length > 5 * 1024 * 1024) return { success: false, error: '内容过大' };
      const id = setChatHtmlSegment(html);
      return { success: true, url: 'app://index.html' + SEG_PATH_PREFIX + id + '.html' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 打开全局回收站（世界书删除/查重清洗移入的 userData/jsTavern_Trash；不存在则先创建）
  ipcMain.handle('sys:openGlobalTrash', async () => {
    try {
      const trashDir = path.join(app.getPath('userData'), 'jsTavern_Trash');
      await fs.promises.mkdir(trashDir, { recursive: true });
      shell.openPath(trashDir);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ==========================================
  // 🗑️ 系统级安全回收站接口 (跨盘移动防崩溃升级版)
  // ==========================================
  // 智能查重清洗用：绝不物理删除，而是把冗余文件移动到 userData 下的专属回收站目录
  ipcMain.handle('sys:trashFiles', async (event, filePaths) => {
    try {
      const trashDir = path.join(app.getPath('userData'), 'jsTavern_Trash');
      if (!fs.existsSync(trashDir)) {
        await fs.promises.mkdir(trashDir, { recursive: true });
      }

      // 🔧 修复：分项报告。单个文件失败（EBUSY/EPERM）不再中断整批，
      // 也不再把「前面已删、后面失败」误报成整体失败 → 杜绝幽灵卡
      const results = { success: true, count: 0, failed: [] };
      const trashPairs = [];
      let seq = 0; // 🔧 同批次 Date.now() 可能撞同一毫秒，加序号防回收站内同名互覆
      for (const p of (Array.isArray(filePaths) ? filePaths : [])) {
        // 🛡️ DF-27（2026-09-25）：白名单外 / 文件不存在 → **显式失败**，绝不静默跳过 ——
        //    调用方（查重清理）以「不在 failed」判定成功，静默跳过会产生
        //    「幽灵移除」（内存删了、磁盘还在），UI 还显示清理成功。
        if (!isPathAllowed(p)) {
          results.failed.push({ path: p, error: '路径不在授权范围（需在应用中先绑定该目录）' });
          continue;
        }
        if (!p || !fs.existsSync(p)) {
          results.failed.push({ path: p, error: '文件不存在（可能已被移动或删除）' });
          continue;
        }
        try {
          // 🛡️ 目标名必须**全局唯一**：旧写法 `${Date.now()}_${seq++}_${basename}` 的 seq 每次调用从 0 起，
          //    两个并发/同毫秒的调用会算出同一个名字；Windows 的 rename 会**覆盖**已存在文件
          //    ⇒ 回收站里两份内容互覆（数据丢失），且清单指向错文件（撤销还原错内容）。
          //    现在：时间戳 + 随机段 + 存在即递增，确保绝不撞名。
          let dest = '';
          for (let n = 0; n < 50; n++) {
            const rnd = Math.random().toString(36).slice(2, 8);
            const cand = path.join(trashDir, `${Date.now()}_${seq++}_${rnd}_${path.basename(p)}`);
            if (!fs.existsSync(cand)) { dest = cand; break; }
          }
          if (!dest) throw new Error('回收站内无法生成唯一文件名（同名冲突过多）');
          // 🛡️ DF-33：杀毒实时扫描 / 预览程序 / 同步盘会短暂锁文件 → EBUSY/EPERM 多为**瞬时**。
          //    旧实现一次失败就记 failed（用户看到「清理失败」）。这里对可重试错误做 2 次短退避重试，
          //    仍失败才如实记录（原因原样返回给渲染层）。
          let moved = false;
          let lastErr = null;
          for (let attempt = 0; attempt < 3 && !moved; attempt++) {
            try {
              try {
                // 1. 首选：同盘 rename（极快）
                await fs.promises.rename(p, dest);
              } catch (renameErr) {
                // 2. 跨盘（EXDEV）：降级为复制 + 删除
                if (renameErr && renameErr.code === 'EXDEV') {
                  await fs.promises.copyFile(p, dest);
                  await fs.promises.unlink(p);
                } else {
                  throw renameErr;
                }
              }
              moved = true;
            } catch (err) {
              lastErr = err;
              const retryable = err && ['EBUSY', 'EPERM', 'EACCES', 'DELETE_PENDING'].includes(err.code);
              if (!retryable || attempt === 2) throw err;
              await new Promise((r) => setTimeout(r, 120)); // 让占用方（杀毒/预览）释放句柄
            }
          }
          if (!moved && lastErr) throw lastErr;
          results.count++;
          // P5：记下「原路径 ↔ 回收站文件」，撤销时才能精确还原（写过失败不影响清理本身）
          try { trashPairs.push({ original: p, trashed: dest }); } catch (e) { /* 忽略 */ }
        } catch (err) {
          results.failed.push({ path: p, error: err.message });
        }
      }
      if (results.count === 0 && results.failed.length > 0) results.success = false;
      if (trashPairs.length) {
        try {
          const { appendTrashEntries } = require('./main/trashManifest.js');
          appendTrashEntries(trashManifestPath(), trashPairs);
        } catch (e) { /* 清单写失败不阻断清理 */ }
      }
      return results;
    } catch (err) {
      console.error('🗑️ 移入回收站失败:', err);
      return { success: false, error: err.message, count: 0, failed: [] };
    }
  });

  // ♻️ P5：撤销「移入回收站」—— 按原路径还原（目标已存在则加 _restored_<ts> 后缀，绝不覆盖）
  //    安全：还原落点仍过一遍 isPathAllowed（库目录可能换了），越界项单独返回 blocked
  ipcMain.handle('sys:restoreFromTrash', async (event, paths) => {
    try {
      const { restoreFromTrash } = require('./main/trashManifest.js');
      const all = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p.trim());
      if (!all.length) return { success: false, error: '未指定要还原的文件', restored: [], failed: [], blocked: [] };
      const allowed = all.filter((p) => isPathAllowed(p));
      const blocked = all.filter((p) => !isPathAllowed(p));
      const manifestPath = trashManifestPath();
      if (!manifestPath) return { success: false, error: '无法定位回收站清单', restored: [], failed: [], blocked };
      const res = restoreFromTrash({ manifestPath, paths: allowed });
      return {
        success: res.restored.length > 0 || (res.failed.length === 0 && blocked.length === 0),
        restored: res.restored,
        failed: res.failed.concat(blocked.map((p) => ({ path: p, error: '路径不在授权范围（需在应用中先绑定该目录）' }))),
        blocked,
        remaining: res.remaining,
      };
    } catch (err) {
      console.error('♻️ 从回收站还原失败:', err);
      return { success: false, error: err.message, restored: [], failed: [], blocked: [] };
    }
  });

  // 批量获取文件物理状态（修改时间/创建时间/大小），供智能查重综合判定使用
  ipcMain.handle('sys:getFileStats', async (event, filePaths) => {
    try {
      const stats = {};
      for (const p of (Array.isArray(filePaths) ? filePaths : [])) {
        // 【安全加固】仅统计白名单内的文件
        if (!isPathAllowed(p)) continue;
        if (p && fs.existsSync(p)) {
          const stat = await fs.promises.stat(p);
          stats[p] = {
            mtimeMs: stat.mtimeMs,       // 修改时间戳
            birthtimeMs: stat.birthtimeMs, // 创建时间戳
            size: stat.size              // 文件大小
          };
        }
      }
      return { success: true, data: stats };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ==========================================
  // 🖱️ 右键菜单专属增强系统接口
  // ==========================================

  // 1. 在系统资源管理器中打开并定位到该文件（shell 已在顶部引入）
  ipcMain.handle('sys:showItemInFolder', (event, filePath) => {
    try {
      if (!filePath) return { success: false, error: '路径为空。' };
      // 【安全加固】仅放行白名单内的文件
      if (!isPathAllowed(filePath)) return forbidden();
      shell.showItemInFolder(filePath);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 2. 物理复制文件（创建带时间戳的副本，供大改前留档）
  ipcMain.handle('sys:duplicateFile', async (event, sourcePath) => {
    try {
      // 【安全加固】仅放行白名单内的源文件
      if (!isPathAllowed(sourcePath)) return forbidden();
      if (!sourcePath || !fs.existsSync(sourcePath)) {
        return { success: false, error: '源文件不存在: ' + sourcePath };
      }
      const dir = path.dirname(sourcePath);
      const ext = path.extname(sourcePath); // .png / .webp / .json
      const baseName = path.basename(sourcePath, ext);

      // 生成副本名称，如: 角色名_copy_16234567.png
      const destPath = path.join(dir, `${baseName}_copy_${Math.floor(Date.now() / 1000)}${ext}`);

      await fs.promises.copyFile(sourcePath, destPath);
      return { success: true, destPath };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ==========================================
  // 🚀 系统更新检测与外部链接打开接口
  // ==========================================

  // 1. 调用系统默认浏览器打开外部网页（跳转 GitHub Releases 下载页）
  // 【安全加固】仅放行 http/https 链接，防止被滥用触发本机任意 URL scheme handler（Electron 已知 CVE 类型）
  ipcMain.handle('sys:openExternal', async (event, url) => {
    if (!/^https?:\/\//i.test(String(url || ''))) {
      return { success: false, error: '仅支持 http/https 链接' };
    }
    try {
      await shell.openExternal(url);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ==========================================
  // 🚀 OTA 自动更新系统 (electron-updater: 检测/下载/进度/安装)
  // ==========================================
  // 禁用自动下载，改为由用户确认后再下载；退出应用时自动安装
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  // 1. 触发检查更新（结果通过事件广播给渲染进程）
  ipcMain.handle('sys:checkUpdate', async () => {
    try {
      if (isDev) return { success: false, error: '开发模式跳过更新检测' };
      await autoUpdater.checkForUpdates();
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // 2. 触发开始下载
  //    🔧 v1.8.5 修复：吞掉 downloadUpdate() 的 rejection —— 下载中断网会以
  //    unhandledRejection 逃逸，被全局兜底写进 crash.log 产生虚假"崩溃"记录
  //    （真实错误已由 autoUpdater.on('error') 广播给渲染端）
  ipcMain.handle('sys:downloadUpdate', () => {
    Promise.resolve(autoUpdater.downloadUpdate()).catch(() => { });
    return { success: true };
  });

  // 3. 触发退出并安装（静默升级：不弹安装向导界面，装完自动重启）
  //    quitAndInstall(isSilent, isForceRunAfter)：两参默认 false
  //    isSilent=true → 静默运行安装器（不弹 assisted installer 界面）
  //    isForceRunAfter=true → 安装完成后自动重启应用
  //    注意：必须保持 per-user（package.json 勿设 perMachine:true），否则无 UAC 提权静默写入会 EACCES
  ipcMain.handle('sys:installUpdate', () => {
    autoUpdater.quitAndInstall(true, true);
    return { success: true };
  });

  // 4. 将更新状态广播给渲染进程
  const broadcastUpdate = (channel, payload) => {
    BrowserWindow.getAllWindows().forEach(w => w.webContents.send(channel, payload));
  };

  autoUpdater.on('update-available', (info) => {
    // releaseNotes 兼容字符串或 GitHub 提供的数组形态
    const notes = Array.isArray(info.releaseNotes)
      ? info.releaseNotes.map(n => (n && n.note) || '').join('\n')
      : (info.releaseNotes || '');
    broadcastUpdate('update-available', {
      success: true,
      hasUpdate: true,
      currentVersion: app.getVersion(),
      latestVersion: info.version,
      releaseNotes: notes,
      downloadUrl: `https://github.com/tian2418671-sys/JSKZX/releases/tag/v${info.version}`
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    broadcastUpdate('update-not-available', {
      success: true,
      hasUpdate: false,
      currentVersion: app.getVersion(),
      latestVersion: (info && info.version) || '',
      releaseNotes: '',
      downloadUrl: ''
    });
  });

  autoUpdater.on('error', (err) => {
    broadcastUpdate('update-error', (err && err.message) || String(err));
  });

  autoUpdater.on('download-progress', (progressObj) => {
    broadcastUpdate('update-progress', progressObj);
  });

  autoUpdater.on('update-downloaded', (info) => {
    broadcastUpdate('update-downloaded', info);
  });

  // 智能规范化 OpenAI 兼容聊天端点：兼容只填 /v1、误填 /v1/models、或完整 /chat/completions 三种情况
  const normalizeChatEndpoint = (endpoint) => {
    let url = String(endpoint || '').trim().replace(/\/+$/, '');
    if (!url) return url;
    if (/\/chat\/completions$/.test(url)) return url;        // 已是完整聊天端点
    if (/\/v1\/models$/.test(url)) {                          // 误填了 models 列表地址 → 转回聊天端点
      return url.replace(/\/v1\/models$/, '/v1/chat/completions');
    }
    if (/\/v1$/.test(url)) {                                   // 形如 /v1 → 补 /chat/completions
      return url + '/chat/completions';
    }
    return url;                                                // 其他自定义路径保持原样
  };

  // IPC：发送大模型 API 请求（经主进程转发，绕过前端 CORS 限制；支持 OpenAI 兼容 / Anthropic 双协议）
  // 🛑 手动中断在途 chat 请求（打标「⏸ 暂停」用）：立即 abort，不等 120s 超时
  ipcMain.handle('chat:abort', async () => {
    const n = abortAllChatRequests('用户中断');
    return { ok: true, aborted: n };
  });

  ipcMain.handle('chat:send', async (event, endpoint, payload, apiKey, apiType) => {
    try {
      const type = apiType === 'anthropic' ? 'anthropic' : 'openai';
      let fetchUrl, headers, bodyData;

      if (type === 'anthropic') {
        // Anthropic 原生协议：POST /v1/messages + x-api-key 鉴权，system 独立字段
        const base = String(endpoint || '').trim().replace(/\/+$/, '');
        fetchUrl = /\/v1\/messages$/.test(base) ? base : base + '/v1/messages';
        headers = {
          'Content-Type': 'application/json',
          'x-api-key': (apiKey && apiKey.trim()) ? apiKey.trim() : '',
          'anthropic-version': '2023-06-01'
        };
        let systemPrompt = '';
        const filteredMessages = (payload.messages || []).filter(m => {
          // 🔧 v1.8.5 修复：多条 system 消息拼接保留而非互相覆盖 ——
          //    主提示词 + 越狱/风格设定分开传时，旧版 systemPrompt = m.content
          //    只留最后一条，前面的 system 内容被静默丢弃
          if (m.role === 'system') {
            const c = (m && m.content !== undefined && m.content !== null) ? String(m.content) : '';
            if (c) systemPrompt = systemPrompt ? (systemPrompt + '\n\n' + c) : c;
            return false;
          }
          return true;
        });
        bodyData = {
          model: payload.model,
          // 【修复】统一 max_tokens 口径：优先透传前端传入的上限，缺省再给 4096（Anthropic 必填字段），
          // 不再单边硬编码 4096 截断长回复
          max_tokens: payload.max_tokens || CHAT_DEFAULT_MAX_TOKENS,
          system: systemPrompt,
          messages: filteredMessages,
          temperature: payload.temperature ?? 0.2
        };
      } else {
        // OpenAI 兼容协议（OpenAI / DeepSeek / Kimi / 聚合中转）：/chat/completions + Bearer
        fetchUrl = normalizeChatEndpoint(endpoint);
        const authKey = (apiKey && apiKey.trim()) ? apiKey.trim() : 'test-key';
        headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${authKey}` };
        bodyData = payload;
      }

      const response = await fetchWithRetry(fetchUrl, { __chat: true,
        method: 'POST',
        headers: headers,
        body: JSON.stringify(bodyData)
      });

      if (!response.ok) {
        return { success: false, error: `HTTP 错误: ${response.status} - ${await response.text()}` };
      }

      const data = await response.json();
      return { success: true, data: data };
    } catch (e) {
      console.error('API 请求失败:', e);
      return { success: false, error: e.message };
    }
  });

  // IPC：拉取服务端可用模型列表（GET /v1/models，经主进程转发绕过 CORS；支持双协议）
  ipcMain.handle('models:fetch', async (event, endpoint, apiKey, apiType) => {
    try {
      const ep = String(endpoint || '').trim();
      if (!ep) return { success: false, error: '未填写 API Endpoint 地址' };

      const type = apiType === 'anthropic' ? 'anthropic' : 'openai';
      let modelsUrl, headers;

      if (type === 'anthropic') {
        // Anthropic：GET /v1/models + x-api-key
        const base = ep.replace(/\/+$/, '');
        modelsUrl = /\/v1\/models$/.test(base) ? base : base + '/v1/models';
        headers = {
          'x-api-key': (apiKey && apiKey.trim()) ? apiKey.trim() : '',
          'anthropic-version': '2023-06-01'
        };
      } else {
        // 智能构建 /v1/models 地址：兼容 OpenAI / LM Studio / Ollama 标准接口
        if (/\/models$/.test(ep)) {
          modelsUrl = ep; // 已是以 /models 结尾的完整列表地址，直接使用
        } else if (ep.endsWith('/chat/completions')) {
          modelsUrl = ep.replace(/\/chat\/completions$/, '/models');
        } else {
          modelsUrl = ep.replace(/\/+$/, '') + '/models'; // 其余（含 /v1、裸域名等）统一补 /models
        }
        const authKey = (apiKey && apiKey.trim()) ? apiKey.trim() : '';
        headers = { 'Content-Type': 'application/json' };
        if (authKey) headers['Authorization'] = `Bearer ${authKey}`;
      }

      const response = await fetchWithRetry(modelsUrl, { method: 'GET', headers });
      if (!response.ok) {
        return { success: false, error: `HTTP ${response.status} ${response.statusText}` };
      }
      const data = await response.json();
      return { success: true, data: data };
    } catch (e) {
      console.error('拉取模型列表失败:', e);
      return { success: false, error: e.message };
    }
  });

  // IPC：删除卡片（移入本地回收站 .trash 而非物理删除）
  ipcMain.handle('file:delete', (event, filePath) => {
    try {
      // 【安全加固】仅放行白名单内的卡片
      if (!isPathAllowed(filePath)) return forbidden();
      if (!fs.existsSync(filePath)) {
        return { success: false, error: "未找到该文件" };
      }

      const dir = path.dirname(filePath);
      const trashDir = path.join(dir, '.trash');
      if (!fs.existsSync(trashDir)) {
        fs.mkdirSync(trashDir, { recursive: true });
      }

      const fileName = path.basename(filePath);
      const trashPath = path.join(trashDir, `${Date.now()}_${fileName}`);

      // 将文件移动到回收站目录
      fs.renameSync(filePath, trashPath);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // IPC 通信：一键导出角色卡完整整合包（主卡 + 独立世界书 + 正则脚本）
  ipcMain.handle('file:exportPackage', async (event, filePath, cardJsonData) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) {
        return { success: false, error: "原文件路径无效" };
      }
      // 【安全加固】源卡片必须在白名单内（目标目录由用户 dialog 显式选择，视为授权）
      if (!isPathAllowed(filePath)) return forbidden();
      
      // 弹出文件夹选择对话框，让用户选择导出的目标父目录
      const { canceled, filePaths } = await dialog.showOpenDialog({
        properties: ['openDirectory'],
        title: '选择整合包导出的存放目录'
      });
      
      if (canceled || filePaths.length === 0) return { success: false, error: "用户取消操作" };
      
      const targetParentDir = filePaths[0];
      const charName = (cardJsonData.data?.name || cardJsonData.name || 'character').replace(/[\/\\?%*:|"<>]/g, '_');
      const exportDir = path.join(targetParentDir, `${charName}_Package`);
      
      // 创建专属整合文件夹
      if (!fs.existsSync(exportDir)) {
        fs.mkdirSync(exportDir, { recursive: true });
      }
      
      // 1. 复制原卡片文件 (PNG 或 JSON)
      const fileName = path.basename(filePath);
      const destCardPath = path.join(exportDir, fileName);
      fs.copyFileSync(filePath, destCardPath);
      
      // 2. 如果卡片中内嵌了世界书，自动将其单独导出为 worldbook.json
      const d = cardJsonData.data || cardJsonData;
      const book = d.character_book;
      if (book && ((book.entries && book.entries.length > 0) || Array.isArray(book))) {
        const wbPath = path.join(exportDir, 'worldbook.json');
        fs.writeFileSync(wbPath, JSON.stringify(stripInternalFields(book), null, 2), 'utf-8');
      }
      
      // 3. 如果卡片中内嵌了正则脚本，自动将其单独导出为 regex_scripts.json
      const regex = d.extensions?.regex_scripts || d.regex_scripts;
      if (regex && regex.length > 0) {
        const regexPath = path.join(exportDir, 'regex_scripts.json');
        fs.writeFileSync(regexPath, JSON.stringify(regex, null, 2), 'utf-8');
      }
      
      return { success: true, exportDir };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // IPC 通信：批量打包导出多张卡片
  ipcMain.handle('file:exportBatchPackage', async (event, filePaths) => {
    try {
      if (!filePaths || filePaths.length === 0) {
        return { success: false, error: "未选择任何卡片" };
      }
      
      const { canceled, filePaths: targetDirs } = await dialog.showOpenDialog({
        properties: ['openDirectory'],
        title: '选择批量导出的目标文件夹'
      });
      
      if (canceled || targetDirs.length === 0) return { success: false, error: "用户取消操作" };
      
      const targetParentDir = targetDirs[0];
      const batchDirName = `Batch_Export_${Date.now()}`;
      const exportRoot = path.join(targetParentDir, batchDirName);
      fs.mkdirSync(exportRoot, { recursive: true });
      
      let successCount = 0;
      for (const srcPath of filePaths) {
        // 【安全加固】跳过越界路径，不中断整批操作，只丢弃非法项
        if (srcPath && isPathAllowed(srcPath) && fs.existsSync(srcPath)) {
          const fileName = path.basename(srcPath);
          const destPath = path.join(exportRoot, fileName);
          fs.copyFileSync(srcPath, destPath);
          successCount++;
        }
      }
      
      return { success: true, exportDir: exportRoot, count: successCount };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ================= 🧠 向量引擎 IPC（本地语义打标，Worker 线程承载 ONNX 推理） =================
  const vectorManager = require('./main/vectorManager');

  ipcMain.handle('vector:init', async (event, modelName) => {
    try {
      const result = await vectorManager.init(modelName || undefined, (progress) => {
        event.sender.send('vector:downloadProgress', progress);
      }, (source, attempt, total) => {
        event.sender.send('vector:downloadSource', { source, attempt, total });
      });
      return { success: true, ...result };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('vector:status', async () => {
    try {
      return { success: true, ...(await vectorManager.getStatus()) };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('vector:deleteCache', async () => {
    try {
      await vectorManager.deleteCache();
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('vector:batchMatch', async (event, { cards, labelPool, topK, threshold, modelName }) => {
    try {
      const result = await vectorManager.batchMatch(cards, labelPool, topK, threshold, modelName, (current, total) => {
        event.sender.send('vector:batchProgress', { current, total });
      });
      return { success: true, results: result };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // macOS：点击 Dock 图标且无窗口时重新创建窗口
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });

  // =========================================================
  // 🎬 重型卡（独立前端角色卡）· IPC
  // =========================================================
  //  设计约束（v3 §4.2 / §4.3 / §6.3）：
  //   D1. WebContentsView 在 OS 合成层，CSS z-index 无效 → 弹窗打开时必须隐藏
  //   D2. 恢复存档时禁止提前 session.fromPartition（由 backup 模块保证）
  //   D3. rect 与 setBounds 同为 DIP，绝不乘 devicePixelRatio
  const heavyView = createHeavyViewManager({
    win: mainWindow,
    userDataPath: app.getPath('userData'),
    // 📂 本地卡协议绑定器：每建一个 view 要给它那条 partition session 绑一次
    bindProtocol: (ses) => (typeof heavyCardProtocolBinder === 'function' ? heavyCardProtocolBinder(ses) : false),
    emit: (channel, payload) => {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
      } catch (e) { /* 忽略 */ }
    }
  });

  // 💾 备份引擎（规格 §六）
  //    ⚠️ 与 view 管理器分开：备份/恢复是纯文件操作，即使卡没打开也能备份。
  const heavyBackup = createHeavyCardBackupService({
    userDataPath: app.getPath('userData'),
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron || ''
  });

  // 启动期清理：残留 .part + 超龄世代（保留 gN 与 gN-1）
  //    ⚠️ 必须在任何 WebContentsView 挂载前执行
  //    ⚠️ 直接读 app_config.json 的 ui.heavyCards（不依赖渲染层是否已启动）
  try {
    let cards = [];
    try {
      if (fs.existsSync(APP_CONFIG_PATH)) {
        const cfg = JSON.parse(fs.readFileSync(APP_CONFIG_PATH, 'utf-8'));
        cards = (cfg && cfg.ui && Array.isArray(cfg.ui.heavyCards)) ? cfg.ui.heavyCards : [];
      }
    } catch (e) { cards = []; }
    const cleaned = heavyBackup.cleanupOnStartup(cards);
    if (cleaned.removedParts.length || cleaned.removedGens.length) {
      console.log(`[heavycard] 启动清理：.part ${cleaned.removedParts.length} 个，旧世代 ${cleaned.removedGens.length} 个`);
    }
  } catch (e) {
    console.warn('[heavycard] 启动清理失败（不影响启动）：', e.message);
  }

  ipcMain.handle('heavycard:open', async (event, payload) => {
    try {
      const card = payload && payload.card;
      if (!card || !card.id || !card.url) return { success: false, error: '卡信息不完整' };
      return heavyView.open(card, payload.rect);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('heavycard:close', async (event, payload) => {
    try {
      const id = payload && payload.id;
      return { success: id ? heavyView.destroy(id) : heavyView.destroyActive() };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('heavycard:setBounds', async (event, payload) => {
    try {
      const id = payload && payload.id;
      // inset：让视图避开界面上方的 DOM 浮层（如「显示工具栏」恢复按钮）。
      // ⚠️ WebContentsView 是**原生图层**，DOM 里的按钮再高 z-index 也会被它盖住、
      //    点击事件也进不来（用户实测：隐藏工具栏后恢复按钮点不到）。唯一可靠办法是给视图让出区域。
      return heavyView.setBounds(id, payload && payload.rect, payload && payload.inset);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // D1：弹窗打开 / 离开模式 → 隐藏；关闭后恢复
  ipcMain.handle('heavycard:setVisible', async (event, payload) => {
    try {
      return heavyView.setGlobalVisible(!!(payload && payload.visible));
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('heavycard:reload', async (event, payload) => {
    try {
      return heavyView.reload(payload && payload.id, !!(payload && payload.ignoreCache));
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('heavycard:setZoom', async (event, payload) => {
    try {
      return heavyView.setZoom(payload && payload.id, payload && payload.factor);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('heavycard:capture', async (event, payload) => {
    try {
      return await heavyView.capture(payload && payload.id);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('heavycard:clearCache', async (event, payload) => {
    try {
      return await heavyView.clearCache(payload && payload.id);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 磁盘占用 / 目录信息（供面板展示与备份模块使用）
  ipcMain.handle('heavycard:storageInfo', async (event, payload) => {
    try {
      const card = payload && payload.card;
      if (!card || !card.id) return { success: false, error: '参数不完整' };
      const dir = partitionDirOf(app.getPath('userData'), card.id, card.gen || 1);
      let bytes = 0;
      let exists = false;
      try {
        exists = fs.existsSync(dir);
        if (exists) {
          const stack = [dir];
          while (stack.length) {
            const cur = stack.pop();
            let entries = [];
            try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { continue; }
            for (const ent of entries) {
              const full = path.join(cur, ent.name);
              if (ent.isDirectory()) stack.push(full);
              else {
                try { bytes += fs.statSync(full).size; } catch (e) { /* 忽略 */ }
              }
            }
          }
        }
      } catch (e) { /* 统计失败不影响主流程 */ }
      return { success: true, dir, exists, bytes };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // 打开该卡的数据目录（走既有 system:openPath 的白名单会拦，这里单独放行 Partitions 内路径）
  ipcMain.handle('heavycard:openDataDir', async (event, payload) => {
    try {
      const card = payload && payload.card;
      if (!card || !card.id) return { success: false, error: '参数不完整' };
      const dir = partitionDirOf(app.getPath('userData'), card.id, card.gen || 1);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const err = await shell.openPath(dir);
      return err ? { success: false, error: err } : { success: true, dir };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // =========================================================
  // 💾 备份 / 恢复 IPC（规格 §六）
  // =========================================================

  /** 列出某卡的全部备份（按时间旧→新） */
  ipcMain.handle('heavycard:listBackups', async (event, payload) => {
    try {
      const card = payload && payload.card;
      if (!card || !card.id) return { success: false, error: '参数不完整' };
      const list = heavyBackup.listBackups(card.id);
      return { success: true, list };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  /**
   * 创建备份
   * 流程（§6.2）：隐藏视图 → 刷盘 → 逐文件快照 → manifest 最后写 → rename → 保留策略
   */
  ipcMain.handle('heavycard:backup', async (event, payload) => {
    try {
      const card = payload && payload.card;
      if (!card || !card.id) return { success: false, error: '参数不完整' };
      const kind = payload.kind || 'manual';
      const keep = payload.keep || 5;

      // ① 备份期间隐藏视图，减少写入抖动（不销毁 —— 销毁会丢页面状态）
      const resume = heavyView.suspendForBackup(card.id);
      try {
        const res = await heavyBackup.createBackup({
          cardId: card.id,
          name: card.name,
          url: card.url,
          gen: card.gen || 1,
          partition: card.partition,
          kind,
          keep,
          // ② 刷盘（R2）：只对已打开的卡有效，未打开时内部自动跳过
          flush: async () => { await heavyView.flushStorage(card.id); }
        });
        return res;
      } finally {
        resume();
      }
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  /**
   * 恢复备份（世代轮换，免重启）
   * ⚠️ D2：先把文件全部写好，再切换 partition 重建视图。
   */
  ipcMain.handle('heavycard:restore', async (event, payload) => {
    try {
      const card = payload && payload.card;
      const backupName = payload && payload.backupName;
      if (!card || !card.id || !backupName) return { success: false, error: '参数不完整' };

      // ① 恢复前先给当前状态做一份兜底快照（失败不阻断恢复，只记警告）
      let preSnapshot = null;
      try {
        const resume = heavyView.suspendForBackup(card.id);
        try {
          const r = await heavyBackup.createBackup({
            cardId: card.id,
            name: card.name,
            url: card.url,
            gen: card.gen || 1,
            partition: card.partition,
            kind: 'pre-restore',
            keep: payload.keep || 5,
            flush: async () => { await heavyView.flushStorage(card.id); }
          });
          preSnapshot = r && r.success ? r.name : null;
        } finally { resume(); }
      } catch (e) { /* 兜底快照失败不阻断 */ }

      // ② 销毁当前视图（释放 Chromium 对旧目录的句柄）
      heavyView.destroy(card.id);

      // ③ 纯文件操作恢复到新世代（内部绝不调 session.fromPartition）
      const res = heavyBackup.restoreGeneration({
        cardId: card.id,
        currentGen: card.gen || 1,
        backupName
      });
      if (!res.success) return { ...res, preSnapshot };

      return { ...res, preSnapshot };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  /** 删除一份备份 */
  ipcMain.handle('heavycard:deleteBackup', async (event, payload) => {
    try {
      const card = payload && payload.card;
      const backupName = payload && payload.backupName;
      if (!card || !card.id || !backupName) return { success: false, error: '参数不完整' };
      return heavyBackup.deleteBackup(card.id, backupName);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  /** 打开该卡的备份目录 */
  ipcMain.handle('heavycard:openBackupDir', async (event, payload) => {
    try {
      const card = payload && payload.card;
      if (!card || !card.id) return { success: false, error: '参数不完整' };
      const dir = heavyBackup.backupRootOf(card.id);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const err = await shell.openPath(dir);
      return err ? { success: false, error: err } : { success: true, dir };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // =========================================================
  // 📴 离线模式（P2-1）
  // =========================================================
  ipcMain.handle('heavycard:setOffline', async (event, payload) => {
    try {
      const card = payload && payload.card;
      if (!card || !card.id) return { success: false, error: '参数不完整' };
      const offline = !!(payload && payload.offline);
      const whitelist = (payload && payload.whitelist) || [];
      // 卡未打开时只记录期望值（下次 open 时生效），不报错
      if (!heavyView.has(card.id)) return { success: true, pending: true, offline };
      return heavyView.applyOfflinePolicy(card.id, offline, card.url, whitelist);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('heavycard:blockedLog', async () => {
    try {
      return { success: true, list: heavyView.getBlockedLog() };
    } catch (e) {
      return { success: false, error: e.message, list: [] };
    }
  });

  // =========================================================
  // 📦 跨机迁移（P2-2）：导出 / 导入单文件 tar
  // =========================================================
  ipcMain.handle('heavycard:exportBundle', async (event, payload) => {
    try {
      const card = payload && payload.card;
      if (!card || !card.id) return { success: false, error: '参数不完整' };
      const safeName = String(card.name || card.id).replace(/[\\/:*?"<>|]/g, '_');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
        title: '导出独立前端角色卡存档（可搬到另一台机器）',
        defaultPath: `${safeName}-${stamp}.tar`,
        filters: [{ name: '独立前端角色卡存档包', extensions: ['tar'] }]
      });
      if (canceled || !filePath) return { success: false, error: '用户取消' };
      return heavyBackup.exportBundle({
        cardId: card.id,
        backupName: payload.backupName || null,
        outFile: filePath
      });
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('heavycard:importBundle', async (event, payload) => {
    try {
      const card = payload && payload.card;
      if (!card || !card.id) return { success: false, error: '参数不完整' };
      const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
        title: '导入独立前端角色卡存档包',
        properties: ['openFile'],
        filters: [{ name: '独立前端角色卡存档包', extensions: ['tar'] }]
      });
      if (canceled || !filePaths || !filePaths.length) return { success: false, error: '用户取消' };
      return heavyBackup.importBundle({ cardId: card.id, inFile: filePaths[0] });
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // =========================================================
  // 📂 本地目录模式（P2-3）
  // =========================================================
  ipcMain.handle('heavycard:pickLocalDir', async () => {
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
        title: '选择独立前端角色卡的本地文件夹（需含 index.html）',
        properties: ['openDirectory']
      });
      if (canceled || !filePaths || !filePaths.length) return { success: false, error: '用户取消' };
      const dir = filePaths[0];
      if (!fs.existsSync(path.join(dir, 'index.html'))) {
        return { success: false, error: '该文件夹里没有 index.html' };
      }
      return { success: true, dir };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  /**
   * 📂 导入本地卡（2026-10-25 新增）
   *
   * 用户反馈：「重型卡宣称支持本地 HTML，但找不到导入入口」。
   * 现实里下载到的独立前端卡有两种形态：
   *   ① 一个文件夹（内含 index.html 与素材） —— 已有 `heavycard:pickLocalDir` 可选；
   *   ② **单个 .html 文件**（样式/脚本全内联） —— 原来**完全没入口**，这是本次补的缺口。
   *
   * 单文件形态的处理：复制到 userData 下的专属目录里（**不原地引用用户文件**），
   * 避免用户移动/删除源文件后卡就坏了；<title> 顺带作为默认卡名。
   *
   * @returns {{success:boolean, dir?:string, entry?:string, title?:string, isSingleFile?:boolean, error?:string}}
   */
  ipcMain.handle('heavycard:importLocalHtml', async (event, opts) => {
    try {
      const mode = (opts && opts.mode) === 'file' ? 'file' : 'dir';
      if (mode === 'dir') {
        // 复用既有目录选择逻辑，保持行为一致
        const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
          title: '选择独立前端角色卡的本地文件夹（需含 index.html）',
          properties: ['openDirectory']
        });
        if (canceled || !filePaths || !filePaths.length) return { success: false, error: '用户取消' };
        const dir = filePaths[0];
        if (!fs.existsSync(path.join(dir, 'index.html'))) {
          return { success: false, error: '该文件夹里没有 index.html（请选择卡的主目录）' };
        }
        return { success: true, dir, entry: 'index.html', isSingleFile: false };
      }

      // —— 单文件 .html ——
      const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
        title: '选择独立前端角色卡的 HTML 文件',
        properties: ['openFile'],
        filters: [{ name: '网页', extensions: ['html', 'htm'] }]
      });
      if (canceled || !filePaths || !filePaths.length) return { success: false, error: '用户取消' };
      const srcFile = filePaths[0];
      if (!/\.html?$/i.test(srcFile)) return { success: false, error: '请选择 .html 或 .htm 文件' };

      // 读 <title> 作默认卡名（读不到就退回文件名）；限制读取量，避免超大文件卡住
      let title = '';
      try {
        const fd = await fs.promises.open(srcFile, 'r');
        try {
          const buf = Buffer.alloc(Math.min(65536, (await fd.stat()).size));
          await fd.read(buf, 0, buf.length, 0);
          const head = buf.toString('utf-8');
          const m = head.match(/<title[^>]*>([\s\S]{0,200}?)<\/title>/i);
          if (m && m[1]) title = m[1].replace(/\s+/g, ' ').trim();
        } finally {
          await fd.close();
        }
      } catch (e) { /* 读不到就忽略 */ }

      // 复制到 userData/heavycard-local/<时间戳>/index.html
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
      const destDir = path.join(app.getPath('userData'), 'heavycard-local', `single-${stamp}-${Math.random().toString(36).slice(2, 8)}`);
      await fs.promises.mkdir(destDir, { recursive: true });
      const destFile = path.join(destDir, 'index.html');
      await fs.promises.copyFile(srcFile, destFile);

      return {
        success: true,
        dir: destDir,
        entry: 'index.html',
        title: title || path.basename(srcFile, path.extname(srcFile)),
        isSingleFile: true,
        sourcePath: srcFile
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  /** 登记/解除某卡的本地根目录（重启后由渲染层按卡清单重新登记） */
  ipcMain.handle('heavycard:setLocalRoot', async (event, payload) => {
    try {
      const card = payload && payload.card;
      if (!card || !card.id) return { success: false, error: '参数不完整' };
      const dir = payload && payload.dir;
      if (!dir) {
        heavyCardLocalRoots.delete(card.id);
        return { success: true, cleared: true };
      }
      if (!fs.existsSync(dir)) return { success: false, error: '目录不存在' };
      heavyCardLocalRoots.set(card.id, path.resolve(dir));
      return { success: true, dir: path.resolve(dir), url: `heavycard-local://${card.id}/index.html` };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // =========================================================
  // 😴 闲置自动隐藏（P2-4）
  // =========================================================
  ipcMain.handle('heavycard:setIdle', async (event, payload) => {
    try {
      const id = payload && payload.id;
      if (!id) return { success: false, error: '参数不完整' };
      const idle = !!(payload && payload.idle);
      if (!heavyView.has(id)) return { success: true, skipped: true };
      return heavyView.setCardVisible(id, !idle);
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // =========================================================
  // 🚪 退出前自动备份（§6.4）
  //    ⚠️ `Promise.race` 不会取消任务 —— 安全性靠 backup.js 的原子性保证：
  //       超时后退出最多留下 `.part`（下次启动清理），绝不会产生半截"可用"备份。
  // =========================================================
  let quittingAfterHeavyBackup = false;
  app.on('before-quit', (event) => {
    if (quittingAfterHeavyBackup) return;
    let pending = [];
    try {
      if (fs.existsSync(APP_CONFIG_PATH)) {
        const cfg = JSON.parse(fs.readFileSync(APP_CONFIG_PATH, 'utf-8'));
        const cards = (cfg && cfg.ui && Array.isArray(cfg.ui.heavyCards)) ? cfg.ui.heavyCards : [];
        pending = cards.filter((c) => {
          const s = c && c.settings && c.settings.autoBackup;
          return c && c.id && s && s.enabled !== false && s.onExit !== false;
        });
      }
    } catch (e) { pending = []; }
    if (!pending.length) return;

    event.preventDefault();
    const runOne = async (card) => {
      try {
        const resume = heavyView.suspendForBackup(card.id);
        try {
          await heavyBackup.createBackup({
            cardId: card.id,
            name: card.name,
            url: card.url,
            gen: card.gen || 1,
            partition: card.partition,
            kind: 'auto',
            keep: (card.settings && card.settings.autoBackup && card.settings.autoBackup.keep) || 5,
            flush: async () => { await heavyView.flushStorage(card.id); }
          });
        } finally { resume(); }
      } catch (e) {
        console.warn(`[heavycard] 退出备份失败 ${card.id}:`, e.message);
      }
    };
    Promise.race([
      Promise.all(pending.map(runOne)),
      new Promise((resolve) => setTimeout(resolve, 15000))   // 15 秒上限（§13）
    ]).finally(() => {
      quittingAfterHeavyBackup = true;
      app.quit();
    });
  });

  // 窗口关闭时销毁所有 view（避免残留渲染进程）
  app.on('window-all-closed', () => { try { heavyView.destroyAll(); } catch (e) { /* 忽略 */ } });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/**
 * 扫描文件夹并静默保存配置
 * @param {string} folderPath 用户选择的文件夹
 * @returns {{folderPath: string|null, files: Array, error?: string}}
 */
// 📁 递归遍历库目录：一级子文件夹名 = 物理分组；跳过隐藏文件夹与系统黑名单
// relPath 为相对库根的路径（'' 表示根目录），一级文件夹名作为 category 识别
// 🚀 v1.8.5 性能修复：全套改 fs/promises 异步 IO + 每 25 张卡让出事件循环一拍。
//    旧版同步 readdirSync/statSync/openSync/readSync 在千卡库上全程霸占主进程事件
//    循环（每张 PNG 同步读最多 1MB 头 + 同步 JSON.parse），窗口 ready-to-show 被
//    阻塞数秒~数十秒 → 表现为「启动白屏 / 未响应」。异步化后扫描期间事件循环持续
//    转动，窗口正常绘制。另修掉旧版对每个文件 statSync×2 的冗余调用（size 与 mtime
//    共用一次 stat 结果）。
const YIELD_EVERY = 25; // 每处理 25 张卡让出一次事件循环（UI 心跳粒度）
const yieldToEventLoop = () => new Promise(resolve => setImmediate(resolve));

// 🚀 v1.8.6 性能优化：并发批量提取 PNG 内嵌卡片 JSON
//    旧版在 walkLibraryDir 中逐张串行 open/read(1MB)/parse，1 万张卡 = 1 万次串行磁盘
//    IO + JSON 解析，扫描耗时数分钟。现改为遍历完成后 64 路并发批量提取（批间让出
//    事件循环，避免 EMFILE 句柄爆炸与主线程长阻塞），万卡库提速一个数量级。
const EMBED_BATCH = 64;
async function extractPngEmbedded(pngFiles) {
  for (let i = 0; i < pngFiles.length; i += EMBED_BATCH) {
    const batch = pngFiles.slice(i, i + EMBED_BATCH);
    await Promise.all(batch.map(async (file) => {
      if (!file.path || !file.size) { file.embeddedData = null; return; }
      const headLen = Math.min(1024 * 1024, file.size);
      // 🔐 文件句柄 try/finally 防泄漏（代码审查修复 4）
      let fh = null;
      try {
        fh = await fsp.open(file.path, 'r');
        const head = Buffer.alloc(headLen);
        await fh.read(head, 0, headLen, 0);
        file.embeddedData = readTavernPNGChunk(head) || null;
      } catch (e) {
        file.embeddedData = null; // 提取失败 → 前端自动回退完整 readBuffer，绝不漏卡
      } finally {
        if (fh) { try { await fh.close(); } catch (e) { /* 关闭失败忽略 */ } }
      }
    }));
    if (i + EMBED_BATCH < pngFiles.length) await yieldToEventLoop();
  }
}

// 🚀 v2.0 修复：自适应窗口读取 PNG 内嵌 card JSON（供批量 IPC files:readEmbeddedBatch 使用）
//    旧 extractPngEmbedded 仅读 1MB 文件头，内嵌大世界书/正则脚本的卡 chunk 超 1MB 时会被
//    截断 → embeddedData=null 回退整图 readBuffer（慢）甚至静默丢卡。
//    现按 1MB 头 → 8MB 头 → 整文件 三级窗口重试：大卡不丢、小卡不慢。
//    返回 null 时由前端回退完整 readBuffer 兜底，绝不漏卡。
async function readPngEmbeddedFromFile(filePath, size) {
  // 🔧 PK-14 修复：size 未知（调用方传 0）时不再直接拒读 —— 瘦身卡回读路径
  //    （files:readEmbeddedBatch）只有 path 没有 size，旧版 `if (!size) return null`
  //    导致所有被 P1a 压缩过的 PNG 卡正文回读 100% 失败（「读取卡片正文失败」弹窗）。
  if (!filePath) return null;
  const WINDOWS = [1024 * 1024, 8 * 1024 * 1024]; // 1MB → 8MB
  let fh = null;
  try {
    fh = await fsp.open(filePath, 'r');
    const knownSize = Number.isFinite(size) && size > 0;
    if (knownSize) {
      for (const win of WINDOWS) {
        if (size <= win) break; // 文件不超过该窗口 → 直接走整文件兜底
        const head = Buffer.alloc(win);
        await fh.read(head, 0, win, 0);
        const data = readTavernPNGChunk(head);
        if (data) return data;
      }
      // 整文件兜底：大卡内嵌数据超 8MB 时全量读取，保证不丢
      const full = Buffer.alloc(size);
      await fh.read(full, 0, size, 0);
      return readTavernPNGChunk(full) || null;
    }
    // size 未知：按窗口渐扩试探；文件比窗口小且未解析出卡 → 直接判非角色卡，
    // 否则 stat 拿真实大小整读兜底（与已知 size 路径同保证「绝不漏卡」）
    // ⚠️ PK-17：`fs.promises.FileHandle.read` 返回的是 `{ bytesRead, buffer }`（**对象**），
    //    不是数字 —— 旧写法直接拿返回值比 `n < win`，ToPrimitive 转换失败抛 TypeError，
    //    被外层 catch 吃掉 → 这条分支恒返 null（PK-14 看起来修了其实没生效）。
    //    取「读了多少字节」一律走 `.bytesRead`。
    for (const win of WINDOWS) {
      const head = Buffer.alloc(win);
      const readRes = await fh.read(head, 0, win, 0);
      const n = (readRes && typeof readRes === 'object') ? Number(readRes.bytesRead) : Number(readRes);
      const data = readTavernPNGChunk(n < win ? head.subarray(0, n) : head);
      if (data) return data;
      if (n < win) return null;
    }
    const st = await fh.stat();
    if (!st || !st.size) return null;
    const full = Buffer.alloc(st.size);
    await fh.read(full, 0, st.size, 0);
    return readTavernPNGChunk(full) || null;
  } catch (e) {
    return null; // 读取失败 → 前端自动回退完整 readBuffer，绝不漏卡
  } finally {
    if (fh) { try { await fh.close(); } catch (e) { /* 关闭失败忽略 */ } }
  }
}

// 🚀 v2.2 性能优化：批量并发 stat（替代逐文件串行 await fsp.stat）。
//    旧版 walkLibraryDir 对每个文件 await stat，1 万张 = 1 万次串行磁盘 IO，
//    是万卡库扫描耗时的主要瓶颈；现入队后按 STAT_BATCH(128) 并发批量 stat。
const STAT_BATCH = 128;
// 📌 [已移除] v2.3 的 PNG 内嵌提取缓存（embed_cache_N.*）
//    实测（I:\03\角色色卡 = 11186 张 / 9.76GB，同机交替复测，均为主进程批读同一条链路）：
//      · 无缓存            : fetch 3.1s / worker 1.8s / assemble 10.5s / 合计 17.0s  ← 最快
//      · v1 .json 分片(1.17GB): fetch 9.3s / 合计 36.9~43.3s
//      · v2 .json.gz 分片(385MB): fetch 29.1s / worker 1.6s / assemble 52.8s / 合计 85.3s
//    结论：从 PNG 头部提取内嵌 JSON 本身仅约 3s（128 路并发、按需流式，边到边组装，GC 可回收），
//    而缓存会把 1.2GB 对象一次性常驻主进程 → 堆压力/GC 抖动 + 额外 IPC 克隆，反而慢 2~5 倍。
//    （另：曾试 v8.serialize 二进制分片，实测 137s —— v8.deserialize 产出 dictionary-mode
//      对象，跨 IPC structured clone 与属性访问都明显变慢；JSON.parse 反而是快路径。）
//    ⇒ 收益为负，整体移除；老版本用户磁盘上的 embed_cache_* 由 cleanupLegacyEmbedCache() 回收。

async function flushStatQueue(queue) {
  if (!queue || queue.length === 0) return;
  const batch = queue.splice(0, STAT_BATCH);
  await Promise.all(batch.map(async (item) => {
    try {
      const st = await fsp.stat(item.absPath);
      item.file.mtime = st.mtimeMs || 0;       // 文件修改时间
      item.file.birthtime = st.birthtimeMs || 0; // 文件创建时间（Windows 支持；可 0，排序时自动回退）
      item.file.size = st.size || 0;
      // PNG 空文件（size===0）无内嵌数据，撤销 _needsEmbed 标记
      if (item.file._needsEmbed && !(item.file.size > 0)) item.file._needsEmbed = false;
    } catch (e) { /* 文件被占用/删除时忽略 */ }
  }));
}

/**
 * 🔢 快速清点可扫描文件总数（**只 readdir、不 stat**）—— 供进度条拿到真实 `total`。
 *
 * 📊 实测（`I:\03\角色色卡` / 11,667 文件 / 192 目录）：**171ms**，
 *    而完整扫描（readdir + 128 路并发 stat）为 **1,772ms** ⇒ 清点开销仅 **9.7%**。
 *    ⇒ 用「多花 10% 时间」换「进度条从 0% 真实推进到 100%」，划算（AR-49 的修法）。
 *
 * 🛑 过滤口径**必须与 `walkLibraryDir` 完全一致**（隐藏文件 / `skipFolders` / `isScannable`），
 *    否则 `total` 与实际 `done` 对不上（进度条会提前满格或永远到不了 100%）。
 */
async function countScannableFiles(dirPath, visited = new Set()) {
  let realDir;
  try { realDir = fs.realpathSync(dirPath); } catch (e) { return 0; }
  if (visited.has(realDir)) return 0;   // 防 junction / 符号链接环路（同 walkLibraryDir）
  visited.add(realDir);
  let entries;
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch (e) { return 0; }
  let n = 0;
  for (const f of entries) {
    if (f.name.startsWith('.')) continue;
    if (f.isDirectory()) {
      if (skipFolders.includes(f.name.toLowerCase())) continue;
      n += await countScannableFiles(path.join(dirPath, f.name), visited);
    } else if (f.isFile()) {
      if (isScannable(path.extname(f.name).toLowerCase())) n++;
    }
  }
  return n;
}

/**
 * @param {(p:{phase:string,done:number,total:number})=>void} [onTick]
 *        进度心跳（可选）。**仅当调用方需要进度时才传** —— 启动加载（`config:load`）不传，
 *        避免无谓的清点开销。`files` 数组是递归共享的，故 `files.length` 即全局已发现数。
 */
async function walkLibraryDir(dirPath, relPath, files, categories, visitedDirs, statQueue, onTick) {
  // 🛡️ v1.8.5：realpath + visited 集合防符号链接/junction 环路（同 wb:scan walk；
  //    指回祖先的链接会让异步递归无限循环、files 数组无限膨胀直至内存耗尽）
  let realDir;
  try { realDir = fs.realpathSync(dirPath); } catch (e) { return; }
  if (visitedDirs.has(realDir)) return;
  visitedDirs.add(realDir);
  let entries;
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch (e) {
    return; // 权限不足 / 系统锁定文件夹静默跳过
  }
  for (const f of entries) {
    if (f.name.startsWith('.')) continue; // .bak_history / .trash 等隐藏文件夹
    const absPath = path.join(dirPath, f.name);
    if (f.isDirectory()) {
      const lowerName = f.name.toLowerCase();
      if (skipFolders.includes(lowerName)) continue; // node_modules 等海量垃圾目录黑名单
      if (!relPath) categories.add(f.name); // 一级文件夹名 = 物理分组
      const subRel = relPath ? path.join(relPath, f.name) : f.name;
      await walkLibraryDir(absPath, subRel, files, categories, visitedDirs, statQueue, onTick);
    } else if (f.isFile()) {
      const ext = path.extname(f.name).toLowerCase();
      // 📇 DF-22：改走**共享格式表**（与上面扫描路径同源，不得各写一份）
      if (!isScannable(ext)) continue;
      const isImage = isImageExt(ext);
      // 🚀 v1.8.6 性能优化：PNG 内嵌 JSON 提取改为「延迟并发批量」——
      //    旧版在此逐张串行 open/read(1MB)/parse，1 万张卡 = 1 万次串行磁盘 IO，
      //    扫描耗时数分钟。现仅标记 _needsEmbed，由 scanAndSaveFolder 在遍历完成后
      //    用 64 路并发批量提取（extractPngEmbedded），万卡库提速一个数量级。
      // 🚀 v2.2 性能优化：文件元数据 stat 由「逐文件串行」改为「批量并发」——
      //    旧版在此对每文件 await fsp.stat，1 万张 = 1 万次串行磁盘 IO（扫描耗时占比最大）；
      //    现仅入队，由 flushStatQueue 按 128 路并发批量 stat。
      const file = {
        name: f.name,
        path: absPath,
        url: isImage ? 'local-file://img/?path=' + encodeURIComponent(absPath) : null,
        mtime: 0,
        birthtime: 0,
        size: 0,
        subFolder: relPath || '', // 相对库根的文件夹路径（'' = 根目录）
        category: relPath ? relPath.split(path.sep)[0] : '未分类', // 一级文件夹名 = 物理分组
        embeddedData: null, // 由 scanAndSaveFolder 并发提取后回填
        _needsEmbed: ext === '.png' // 标记待并发提取内嵌 JSON（stat 后 size===0 时撤销）
      };
      files.push(file);
      statQueue.push({ absPath, file });
      if (statQueue.length >= STAT_BATCH) await flushStatQueue(statQueue);
      // 📊 AR-49：进度心跳（**节流**：每 STAT_BATCH 个文件报一次，避免 IPC 风暴）。
      //    `files` 是递归共享的，`files.length` 即全局已发现数。
      if (onTick && files.length % STAT_BATCH === 0) onTick();
      // 🫀 让出事件循环：保证扫描期间主进程仍能处理窗口绘制/IPC，杜绝「未响应」
      if (files.length % YIELD_EVERY === 0) await yieldToEventLoop();
    }
  }
  // 📊 目录遍历收尾时补一次（否则最后一批不足 STAT_BATCH 的文件不报进度）
  if (onTick) onTick();
}

async function scanAndSaveFolder(folderPath, onProgress) {
  try {
    // 【新增】记录当前库根目录，供白名单校验使用
    addAllowedRoot(folderPath);

    // 【修复】合并写入而非整体覆盖，避免冲掉已保存的 globalTags 等字段
    let config = {};
    if (fs.existsSync(configPath)) {
      try { config = JSON.parse(fs.readFileSync(configPath, 'utf-8')); } catch (e) { config = {}; }
    }
    config.lastFolder = folderPath;
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');

    // 📁 递归扫描库目录：子文件夹名自动识别为物理分组（🚀 异步分片，不再阻塞事件循环）
    const scanStart = Date.now();
    const files = [];
    const categories = new Set();
    const statQueue = []; // 🚀 v2.2：文件元数据批量并发 stat 队列
    // 📊 AR-49（2026-09-24）：**先清点总数再带进度扫描** ——
    //    旧实现无进度通道，渲染层只能用「不定态滚动光条」（用户：「没有依次推进的效果」）。
    //    清点只 readdir 不 stat，实测 11,667 文件仅 **171ms**（完整扫描 1,772ms 的 9.7%）。
    //    ⚠️ 仅当调用方传了 onProgress 才清点（启动加载不付这个开销）。
    let scanTotal = 0;
    const emit = onProgress
      ? (phase, doneOverride) => {
          try {
            onProgress({
              phase,
              done: typeof doneOverride === 'number' ? doneOverride : files.length,
              total: scanTotal
            });
          } catch (e) { /* 渲染层已销毁等 → 忽略，绝不影响扫描 */ }
        }
      : null;
    if (emit) {
      emit('counting', 0);
      scanTotal = await countScannableFiles(folderPath);
      // 清点后立刻报一次：让进度条**从 0/total 开始**（而不是先显示「0 / ?」再跳）
      emit('scanning', 0);
    }
    await walkLibraryDir(folderPath, '', files, categories, new Set(), statQueue,
      emit ? () => emit('scanning') : null);
    while (statQueue.length > 0) await flushStatQueue(statQueue); // flush 剩余 stat
    if (emit) emit('scanning', files.length);   // 收尾：done 对齐到实际发现数

    // 🦾 v1.9.x 文件级稳定排序：扫描结果按「文件名 → 相对子路径」自然排序（中文拼音+数字），
    //    默认加载顺序 = 文件系统顺序（与资源管理器一致），彻底杜绝 readdir 顺序不稳定
    //    导致的列表乱序/排序"飘"（readdir 在 Windows 上不保证稳定顺序）。
    try {
        const fileCollator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'variant' });
        files.sort((a, b) =>
            fileCollator.compare(a.name, b.name)
            || fileCollator.compare(a.subFolder || '', b.subFolder || '')
            || fileCollator.compare(a.path, b.path));
    } catch (e) { /* 排序失败不影响功能 */ }

    // 🚀 v2.0 修复：扫描阶段不再回填 embeddedData（旧 extractPngEmbedded 会把万张卡完整
    //    内嵌 JSON 塞进 files 数组，经 config:load/library:rescan/dialog:openFolder 一次性
    //    跨 IPC 返回 → 数百 MB~GB 级单条消息 → 序列化卡顿 + 渲染进程 OOM/白屏。
    //    现 files 只保留轻量元数据，正文改由前端经 files:readTextBatch/files:readEmbeddedBatch
    //    分批拉取（保留 _needsEmbed 标记供前端识别 PNG 卡类型）。
    const pngFiles = files.filter(f => f._needsEmbed);
    console.log(`[scan] 扫描完成: ${files.length} 个文件 (${pngFiles.length} 张 PNG), 耗时 ${Date.now() - scanStart}ms`);

    // 🧹 修复「卡片导入/扫描出现空分组」：空文件夹不再产生"幽灵分组"。
    // 物理分组只保留确实包含卡片文件的文件夹；误建/残留的空文件夹（如 123/、555/）不再显示为分组。
    const cardFolders = new Set();
    for (const f of files) {
      if (f.subFolder) cardFolders.add(f.subFolder.split(path.sep)[0]);
    }
    for (const c of Array.from(categories)) {
      if (!cardFolders.has(c)) categories.delete(c);
    }

    return { folderPath, files, categories: Array.from(categories) };
  } catch (e) {
    return { folderPath: null, files: [], error: e.message };
  }
}
