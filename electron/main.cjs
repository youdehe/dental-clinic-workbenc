'use strict';

const { app, BrowserWindow, Menu, dialog, protocol, shell, ipcMain, session, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const APP_SCHEME = 'clinic';
const APP_HOST = 'local';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const BUNDLED_DIST_DIR = path.join(__dirname, '..', 'dist');
const DEV_SERVER_URL = process.env.CLINIC_DEV_SERVER_URL || '';

// 源码目录：点界面上的「更新」按钮时，会在这里执行 npm run build 并刷新界面。
// 打包后的安装版自带一份界面，只有找到源码目录时才走「重新构建」这条路径。
const DEFAULT_SOURCE_DIR = 'H:\\口腔门诊小程序\\诊所工作台';

let DIST_DIR = BUNDLED_DIST_DIR;
let PREVIOUS_DIST_DIR = '';
let sourceDir = '';
let syncTask = null;

// 数据目录固定为英文路径，且独立于安装位置：升级、重装、换盘都不会丢本地数据。
// CLINIC_USER_DATA_DIR 仅用于隔离的诊断/自动化验证，正常启动不会设置。
const USER_DATA_DIR = process.env.CLINIC_USER_DATA_DIR
  ? path.resolve(process.env.CLINIC_USER_DATA_DIR)
  : path.join(app.getPath('appData'), 'ClinicWorkstation');
const UPDATES_DIR = path.join(USER_DATA_DIR, 'updates');
const UPDATE_MARKER = path.join(UPDATES_DIR, '.last-attempt');
const RUNTIME_BUILD_FILE = path.join(USER_DATA_DIR, 'runtime-build.json');
const SYNC_LOG_FILE = path.join(USER_DATA_DIR, 'sync.log');
const BUILD_DIR_NAME = '.clinic-builds';

app.setPath('userData', USER_DATA_DIR);
app.setAppUserModelId('com.clinic.workstation');

// 自定义标准协议：origin 固定为 clinic://local，IndexedDB 等本地存储因此稳定可用。
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

let mainWindow = null;

function resolveSourceDir() {
  const candidates = [process.env.CLINIC_SOURCE_DIR, DEFAULT_SOURCE_DIR];
  if (!app.isPackaged) candidates.push(path.join(__dirname, '..'));
  for (const candidate of candidates) {
    if (!candidate) continue;
    const dir = path.resolve(candidate);
    if (dir.includes('.asar')) continue;
    if (!fs.existsSync(path.join(dir, 'package.json'))) continue;
    if (!fs.existsSync(path.join(dir, 'src', 'main.tsx'))) continue;
    return dir;
  }
  return '';
}

function stripAnsi(text) {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

function appendSyncLog(message, detail = '') {
  try {
    fs.mkdirSync(USER_DATA_DIR, { recursive: true });
    const output = `[${new Date().toISOString()}] ${message}${detail ? `\n${detail.slice(-12000)}` : ''}\n\n`;
    fs.appendFileSync(SYNC_LOG_FILE, output, 'utf8');
  } catch (error) {
    console.error('写入同步日志失败', error);
  }
}

function resolveNodeExecutable() {
  const candidates = [process.env.CLINIC_NODE, process.env.npm_node_execpath];
  if (!app.isPackaged) candidates.push(process.execPath);
  for (const directory of String(process.env.PATH || '').split(path.delimiter)) {
    if (directory) candidates.push(path.join(directory, process.platform === 'win32' ? 'node.exe' : 'node'));
  }
  candidates.push('C:\\Program Files\\nodejs\\node.exe', 'C:\\Program Files (x86)\\nodejs\\node.exe');
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // 继续查找下一个 Node 位置。
    }
  }
  return '';
}

function runNodeStep(node, cwd, args, label) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(node, args, { cwd, windowsHide: true, env: { ...process.env, NODE_ENV: 'production' } });
    } catch (error) {
      resolve({ ok: false, output: `${label}无法启动：${error.message}` });
      return;
    }
    let output = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* 进程可能已经退出 */ }
      finish({ ok: false, output: `${label}超过 5 分钟，已终止。\n${output}` });
    }, 5 * 60 * 1000);
    child.stdout.on('data', (chunk) => { output = `${output}${chunk.toString()}`.slice(-30000); });
    child.stderr.on('data', (chunk) => { output = `${output}${chunk.toString()}`.slice(-30000); });
    child.on('error', (error) => finish({ ok: false, output: `${label}无法启动：${error.message}\n${output}` }));
    child.on('close', (code) => {
      finish({
        ok: code === 0,
        output,
        message: code === 0 ? '' : `${label}退出码 ${code}`,
      });
    });
  });
}

function listBuildFiles(root) {
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile()) files.push(absolute);
    }
  };
  visit(root);
  return files.sort();
}

/** 校验 index.html 及入口资源，并对全部产物计算版本号，避免切换到写了一半的构建。 */
function inspectBuildDirectory(root) {
  try {
    const indexPath = path.join(root, 'index.html');
    const html = fs.readFileSync(indexPath, 'utf8');
    if (!/<div\s+id=["']root["']/i.test(html)) return { ok: false, reason: 'index.html 缺少应用挂载节点' };
    const references = [...html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/gi)].map((match) => match[1]);
    const entryAssets = [...new Set(references)];
    if (!entryAssets.some((reference) => reference.endsWith('.js'))) return { ok: false, reason: 'index.html 没有引用 JS 入口' };
    for (const reference of entryAssets) fs.accessSync(path.join(root, reference.slice(1)), fs.constants.R_OK);

    const hash = crypto.createHash('sha256');
    const files = listBuildFiles(root);
    for (const filePath of files) {
      hash.update(path.relative(root, filePath).split(path.sep).join('/'));
      hash.update(fs.readFileSync(filePath));
    }
    return { ok: true, buildId: hash.digest('hex').slice(0, 12), entryAssets };
  } catch (error) {
    return { ok: false, reason: error.code === 'ENOENT' ? '构建入口或静态资源尚未完整生成' : error.message };
  }
}

function writeJsonAtomic(filePath, value) {
  const temp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
  try {
    fs.renameSync(temp, filePath);
  } catch (error) {
    // Windows 偶发占用会导致 rename 无法覆盖；目标只是一个很小的 JSON，可直接重写。
    if (error.code !== 'EPERM' && error.code !== 'EEXIST') throw error;
    fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
    fs.rmSync(temp, { force: true });
  }
}

function readRuntimeManifest() {
  try {
    const manifest = JSON.parse(fs.readFileSync(RUNTIME_BUILD_FILE, 'utf8'));
    // 安装新版本后优先使用新安装包自带界面，避免被上一版本的运行构建覆盖。
    if (manifest.appVersion !== app.getVersion()) return { current: '', previous: '' };
    const buildsRoot = path.join(USER_DATA_DIR, BUILD_DIR_NAME);
    const resolveBuildDirectory = (name) => {
      if (typeof name !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(name)) return '';
      const directory = path.resolve(buildsRoot, name);
      if (path.dirname(directory) !== path.resolve(buildsRoot)) return '';
      return inspectBuildDirectory(directory).ok ? directory : '';
    };
    return {
      current: resolveBuildDirectory(manifest.directory),
      previous: resolveBuildDirectory(manifest.previousDirectory),
    };
  } catch {
    return { current: '', previous: '' };
  }
}

function buildErrorDetail(output, fallback) {
  const detail = stripAnsi(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-4)
    .join('；');
  return (detail || fallback || '请查看同步日志').slice(0, 420);
}

/** 构建期间若有源码继续保存，本次结果可能来自两个时间点，应放弃切换。 */
function snapshotSourceFiles(sourceDir) {
  const files = new Set();
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'release' || entry.name.startsWith('.')) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile() && /\.(?:tsx?|css|json|html|js|cjs)$/i.test(entry.name)) files.add(absolute);
    }
  };
  visit(path.join(sourceDir, 'src'));
  for (const name of ['index.html', 'vite.config.ts', 'tsconfig.json', 'tsconfig.node.json', 'package.json']) {
    const absolute = path.join(sourceDir, name);
    if (fs.existsSync(absolute)) files.add(absolute);
  }
  const hash = crypto.createHash('sha256');
  for (const absolute of [...files].sort()) {
    hash.update(path.relative(sourceDir, absolute).split(path.sep).join('/'));
    hash.update(fs.readFileSync(absolute));
  }
  return hash.digest('hex');
}

async function performSourceSync() {
  if (!sourceDir) return { ok: false, message: '未找到源码目录，无法自动更新。' };
  const node = resolveNodeExecutable();
  if (!node) {
    return { ok: false, message: '未找到 Node.js，无法构建界面。请确认本机已安装 Node.js 并加入系统 PATH。' };
  }
  const tsc = path.join(sourceDir, 'node_modules', 'typescript', 'bin', 'tsc');
  const vite = path.join(sourceDir, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(tsc) || !fs.existsSync(vite)) {
    return { ok: false, message: '项目依赖不完整，缺少 TypeScript 或 Vite；请先在源码目录执行 npm install。' };
  }

  const buildsRoot = path.join(USER_DATA_DIR, BUILD_DIR_NAME);
  const staging = path.join(buildsRoot, `staging-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
  appendSyncLog(`开始构建：${sourceDir}`, `Node: ${node}\n暂存目录: ${staging}`);

  try {
    fs.mkdirSync(staging, { recursive: true });
    const sourceSnapshot = snapshotSourceFiles(sourceDir);
    // 给编辑器一个短暂落盘窗口，避免刚好读到“保存了一半”的文件。
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (snapshotSourceFiles(sourceDir) !== sourceSnapshot) {
      return { ok: false, message: '检测到源码仍在保存，本次未更新；请等修改保存完成后再点一次“更新”。' };
    }

    const typecheck = await runNodeStep(node, sourceDir, [tsc, '-b', '--force'], '类型检查');
    if (!typecheck.ok) {
      const message = `类型检查未通过，当前界面保持不变。${buildErrorDetail(typecheck.output, typecheck.message)}`;
      appendSyncLog('类型检查失败', typecheck.output);
      return { ok: false, message, logFile: SYNC_LOG_FILE };
    }

    const bundled = await runNodeStep(node, sourceDir, [
      vite, 'build', '--outDir', staging, '--emptyOutDir',
    ], '界面构建');
    if (!bundled.ok) {
      const message = `构建未完成，当前界面保持不变。${buildErrorDetail(bundled.output, bundled.message)}`;
      appendSyncLog('Vite 构建失败', bundled.output);
      return { ok: false, message, logFile: SYNC_LOG_FILE };
    }

    if (snapshotSourceFiles(sourceDir) !== sourceSnapshot) {
      appendSyncLog('构建期间源码发生变化，放弃本次切换');
      return { ok: false, message: '构建期间又有新的修改保存，为避免载入新旧混合版本，本次未切换。请再点一次“更新”。' };
    }

    const inspection = inspectBuildDirectory(staging);
    if (!inspection.ok) {
      const message = `构建产物校验失败，未切换版本：${inspection.reason}`;
      appendSyncLog('构建产物校验失败', inspection.reason);
      return { ok: false, message, logFile: SYNC_LOG_FILE };
    }

    const finalDirectory = path.join(buildsRoot, inspection.buildId);
    if (path.resolve(finalDirectory) !== path.resolve(staging)) {
      if (fs.existsSync(finalDirectory) && inspectBuildDirectory(finalDirectory).ok) {
        fs.rmSync(staging, { recursive: true, force: true });
      } else {
        fs.rmSync(finalDirectory, { recursive: true, force: true });
        fs.renameSync(staging, finalDirectory);
      }
    }

    const previousDirectory = DIST_DIR.startsWith(path.resolve(buildsRoot) + path.sep)
      ? path.basename(DIST_DIR)
      : '';
    const changed = DIST_DIR !== finalDirectory;
    if (changed || !fs.existsSync(RUNTIME_BUILD_FILE)) {
      // 先写清单，再切换内存目录；即使切换后立刻断电，下次启动也能恢复同一版本。
      writeJsonAtomic(RUNTIME_BUILD_FILE, {
        appVersion: app.getVersion(),
        directory: inspection.buildId,
        previousDirectory: changed ? previousDirectory : '',
        buildId: inspection.buildId,
        activatedAt: new Date().toISOString(),
      });
    }
    if (changed) {
      if (previousDirectory) PREVIOUS_DIST_DIR = path.join(buildsRoot, previousDirectory);
      DIST_DIR = finalDirectory;
    }
    cleanupOldBuilds(buildsRoot, [finalDirectory, PREVIOUS_DIST_DIR]);
    appendSyncLog(`构建成功：${inspection.buildId}`, changed ? '已切换到新构建' : '界面资源没有变化');
    return {
      ok: true,
      buildId: inspection.buildId,
      changed,
      message: changed ? '最新界面已构建并校验通过，正在载入…' : '当前已是最新界面，正在重新加载…',
      logFile: SYNC_LOG_FILE,
    };
  } catch (error) {
    appendSyncLog('同步异常', error.stack || error.message);
    return { ok: false, message: `同步失败，当前界面保持不变：${error.message}`, logFile: SYNC_LOG_FILE };
  } finally {
    if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
  }
}

function cleanupOldBuilds(buildsRoot, preservedDirectories) {
  try {
    const preserved = new Set(preservedDirectories.filter(Boolean).map((directory) => path.resolve(directory)));
    for (const entry of fs.readdirSync(buildsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('staging-')) continue;
      const directory = path.join(buildsRoot, entry.name);
      if (!preserved.has(path.resolve(directory))) fs.rmSync(directory, { recursive: true, force: true });
    }
  } catch (error) {
    appendSyncLog('清理旧构建失败（不影响本次更新）', error.message);
  }
}

const POLICY_HOST_SUFFIXES = ['chinatax.gov.cn', 'mof.gov.cn', 'gov.cn', 'npc.gov.cn', 'moj.gov.cn', 'ylbz.tj.gov.cn'];

function isOfficialPolicyUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    return POLICY_HOST_SUFFIXES.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch { return false; }
}

/** 仅抓取公开政策网页，不携带诊所业务数据或自定义认证信息；限制重定向、超时与响应大小。 */
async function fetchOfficialPolicyPage(rawUrl) {
  if (typeof rawUrl !== 'string' || !isOfficialPolicyUrl(rawUrl)) {
    throw new Error('仅允许访问允许的政务公开 HTTPS 页面。');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    let currentUrl = rawUrl;
    let response;
    for (let redirectCount = 0; redirectCount <= 3; redirectCount += 1) {
      response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { Accept: 'text/html,application/xhtml+xml' },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location || redirectCount === 3) throw new Error('官方页面重定向次数过多，请打开原文手动核对。');
        currentUrl = new URL(location, currentUrl).toString();
        if (!isOfficialPolicyUrl(currentUrl)) throw new Error('页面跳转到了非官方允许域名，已停止读取。');
        continue;
      }
      break;
    }
    if (!response.ok) throw new Error(`官方网站返回 HTTP ${response.status}`);
    const contentType = response.headers.get('content-type') || '';
    if (contentType && !/text\/html|text\/plain|application\/xhtml\+xml/i.test(contentType)) {
      throw new Error('该链接不是可核对的 HTML 政策正文，请打开官方原文确认。');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('未能读取官方网页内容。');
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 3_000_000) {
        await reader.cancel();
        throw new Error('政策页面超过 3 MB，已停止读取；请打开官方原文核对。');
      }
      chunks.push(Buffer.from(value));
    }
    return { finalUrl: currentUrl, html: Buffer.concat(chunks).toString('utf8') };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('连接官方网站超时，请稍后重试或打开原文核对。');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeIntegrationRoot(rawRoot) {
  if (typeof rawRoot !== 'string' || !rawRoot.trim()) throw new Error('请先填写本机或共享目录。');
  const root = path.resolve(rawRoot.trim());
  if (!path.isAbsolute(root)) throw new Error('本机数据目录必须是绝对路径，例如 D:\\设备导出\\患者资料；共享目录可使用 \\\\服务器\\共享文件夹。');
  return root;
}

function resolveIntegrationFile(root, relativePath) {
  const relative = String(relativePath || '');
  if (!relative || path.isAbsolute(relative)) throw new Error('文件路径无效。');
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, relative);
  const relation = path.relative(resolvedRoot, target);
  if (!relation || relation === '..' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) throw new Error('文件不在配置的数据目录内，已停止读取。');
  return target;
}

async function listIntegrationDirectory(rawRoot, recursive) {
  const root = normalizeIntegrationRoot(rawRoot);
  const stat = await fs.promises.stat(root);
  if (!stat.isDirectory()) throw new Error('配置位置不是可读取的文件夹。');
  const files = [];
  let truncated = false;
  const maxFiles = 5000;
  const visit = async (directory, relativeDirectory) => {
    if (truncated) return;
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= maxFiles) { truncated = true; return; }
      // 不跟随符号链接，避免越出授权目录或形成循环。
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(directory, entry.name);
      const relativePath = relativeDirectory ? path.join(relativeDirectory, entry.name) : entry.name;
      if (entry.isDirectory()) {
        if (recursive) await visit(absolute, relativePath);
      } else if (entry.isFile()) {
        try {
          const info = await fs.promises.stat(absolute);
          files.push({
            name: entry.name,
            relativePath: relativePath.split(path.sep).join('/'),
            absolutePath: absolute,
            size: info.size,
            lastModified: info.mtimeMs,
          });
        } catch {
          // 单个临时文件被占用时跳过，其余资料仍可读取；最终清单会显示实际发现数。
        }
      }
    }
  };
  await visit(root, '');
  return { files, truncated };
}

function validateIntegrationHttpUrl(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl || '')); } catch { throw new Error('网络地址格式不正确。'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('网络数据源仅支持 http 或 https 地址。');
  if (url.username || url.password) throw new Error('请不要把账号或密钥写在网络地址中。');
  return url;
}

async function fetchIntegrationResource(input) {
  const initial = validateIntegrationHttpUrl(input?.url);
  const maxBytes = Math.max(1, Math.min(2 * 1024 * 1024 * 1024, Number(input?.maxBytes) || 5 * 1024 * 1024));
  const timeoutMs = Math.max(5000, Math.min(180000, Number(input?.timeoutMs) || 30000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let current = initial;
  let credentialForwarded = false;
  try {
    let response;
    for (let redirectCount = 0; redirectCount <= 3; redirectCount += 1) {
      const headers = { Accept: input?.accept || 'application/json' };
      // 密钥仅发给最初配置的源；跨源重定向不携带。
      if (input?.credential && current.origin === initial.origin) headers.Authorization = `Bearer ${input.credential}`;
      response = await fetch(current, { method: 'GET', redirect: 'manual', signal: controller.signal, headers });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location || redirectCount === 3) throw new Error('网络数据源重定向次数过多。');
        current = validateIntegrationHttpUrl(new URL(location, current).toString());
        continue;
      }
      break;
    }
    if (!response.ok) throw new Error(`网络数据源返回 HTTP ${response.status}。`);
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > maxBytes) throw new Error(`文件超过本次读取上限 ${Math.round(maxBytes / 1024 / 1024)} MB。`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('网络数据源未返回可读取的内容。');
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error(`内容超过本次读取上限 ${Math.round(maxBytes / 1024 / 1024)} MB。`);
      }
      chunks.push(Buffer.from(value));
    }
    const buffer = Buffer.concat(chunks);
    return {
      data: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
      contentType: response.headers.get('content-type') || 'application/octet-stream',
      finalUrl: current.toString(),
      credentialForwarded,
    };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('读取网络数据源超时，请检查地址、网络或共享服务。');
    const cause = error?.cause?.code || error?.cause?.message;
    if (cause) throw new Error(`无法连接网络数据源：${cause}`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function registerDesktopIpc() {
  ipcMain.handle('desktop:info', () => {
    const inspection = inspectBuildDirectory(DIST_DIR);
    return {
      version: app.getVersion(),
      canSync: Boolean(sourceDir),
      sourceDir,
      buildId: inspection.ok ? inspection.buildId : '',
      syncLogFile: SYNC_LOG_FILE,
    };
  });

  ipcMain.handle('desktop:sync', async () => {
    // 多个页面实例或连续点击共享同一次构建，不再返回“正在同步”后让用户误以为失败。
    if (syncTask) return syncTask;
    syncTask = performSourceSync();
    try {
      return await syncTask;
    } finally {
      syncTask = null;
    }
  });

  // 微信内嵌页面的下载统一落到工作台数据目录，并回传实际保存路径给界面提示。
  const wechatInboxDir = path.join(USER_DATA_DIR, 'wechat-inbox');
  session.fromPartition('persist:wechat-transfer').on('will-download', (_event, item) => {
    try {
      fs.mkdirSync(wechatInboxDir, { recursive: true });
      const safeName = String(item.getFilename() || 'wechat-image').replace(/[\\/:*?"<>|\r\n]/g, '_');
      const target = path.join(wechatInboxDir, `${Date.now()}-${safeName}`);
      item.setSavePath(target);
      item.once('done', (_doneEvent, state) => {
        if (state !== 'completed') return;
        if (!mainWindow || mainWindow.isDestroyed()) return;
        try {
          const stats = fs.statSync(target);
          if (stats.size > 30 * 1024 * 1024) {
            mainWindow.webContents.send('wechat:downloaded', { filePath: target, fileName: safeName });
            return;
          }
          const extension = path.extname(target).toLowerCase();
          const mime = extension === '.png' ? 'image/png'
            : extension === '.webp' ? 'image/webp'
              : extension === '.gif' ? 'image/gif'
                : extension === '.bmp' ? 'image/bmp' : 'image/jpeg';
          const dataUrl = `data:${mime};base64,${fs.readFileSync(target).toString('base64')}`;
          // 直接把图片内容随事件带回界面，省掉一次 IPC 往返，避免待选照片漏收。
          mainWindow.webContents.send('wechat:downloaded', { filePath: target, fileName: safeName, dataUrl, size: stats.size });
        } catch {
          mainWindow.webContents.send('wechat:downloaded', { filePath: target, fileName: safeName });
        }
      });
    } catch {
      /* 设置保存路径失败时保持系统默认下载行为。 */
    }
  });

  ipcMain.handle('wechat:reveal', async (_event, filePath) => {
    const target = String(filePath || '');
    if (target) shell.showItemInFolder(target);
    else await shell.openPath(wechatInboxDir);
    return { ok: true };
  });

  ipcMain.handle('wechat:read-file', async (_event, filePath) => {
    try {
      const target = String(filePath || '');
      const stats = fs.statSync(target);
      if (!stats.isFile()) return { ok: false, error: 'not-a-file' };
      if (stats.size > 30 * 1024 * 1024) return { ok: false, error: 'too-large' };
      const extension = path.extname(target).toLowerCase();
      const mime = extension === '.png' ? 'image/png'
        : extension === '.webp' ? 'image/webp'
          : extension === '.gif' ? 'image/gif'
            : extension === '.bmp' ? 'image/bmp' : 'image/jpeg';
      const buffer = fs.readFileSync(target);
      return { ok: true, dataUrl: `data:${mime};base64,${buffer.toString('base64')}`, size: buffer.length };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  });

  ipcMain.handle('integration:pick-directory', async () => {
    const result = await dialog.showOpenDialog(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
      title: '选择第三方资料目录',
      properties: ['openDirectory', 'dontAddToRecent'],
    });
    return { canceled: result.canceled, path: result.filePaths[0] };
  });

  ipcMain.handle('integration:list-local', async (_event, root, recursive) => {
    try {
      return { ok: true, ...(await listIntegrationDirectory(root, recursive === true)) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '读取本地目录失败。' };
    }
  });

  ipcMain.handle('integration:read-local', async (_event, root, relativePath, maxBytes) => {
    let handle;
    try {
      const filePath = resolveIntegrationFile(root, relativePath);
      const info = await fs.promises.stat(filePath);
      if (!info.isFile()) throw new Error('目标不是文件。');
      if (info.size > 2 * 1024 * 1024 * 1024) throw new Error('单文件超过 2 GB，暂不能自动归档。');
      const readLimit = Number(maxBytes);
      const length = Number.isFinite(readLimit) && readLimit > 0 ? Math.min(info.size, Math.floor(readLimit)) : info.size;
      handle = await fs.promises.open(filePath, 'r');
      const body = Buffer.allocUnsafe(length);
      await handle.read(body, 0, length, 0);
      return {
        ok: true,
        data: body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
        size: info.size,
        lastModified: info.mtimeMs,
        partial: length < info.size,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '读取本地文件失败。' };
    } finally {
      if (handle) await handle.close().catch(() => undefined);
    }
  });

  ipcMain.handle('integration:image-thumbnail', async (_event, root, relativePath) => {
    try {
      const filePath = resolveIntegrationFile(root, relativePath);
      const info = await fs.promises.stat(filePath);
      if (!info.isFile() || info.size > 30 * 1024 * 1024) return { ok: false, error: '图片不可用或超过 30 MB。' };
      const image = nativeImage.createFromPath(filePath);
      if (image.isEmpty()) return { ok: false, error: '无法生成预览。' };
      const size = image.getSize();
      const scale = Math.min(1, 160 / Math.max(size.width, size.height));
      const thumbnail = scale < 1
        ? image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'good' })
        : image;
      return { ok: true, dataUrl: thumbnail.toJPEG(72) ? `data:image/jpeg;base64,${thumbnail.toJPEG(72).toString('base64')}` : '' };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '生成图片预览失败。' };
    }
  });

  ipcMain.handle('integration:fetch-network', async (_event, input) => {
    try {
      return { ok: true, ...(await fetchIntegrationResource(input)) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '读取网络数据源失败。' };
    }
  });

  ipcMain.handle('policy:fetch-official', async (_event, url) => {
    try {
      return { ok: true, ...(await fetchOfficialPolicyPage(url)) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '官方政策页面读取失败。' };
    }
  });

  ipcMain.handle('desktop:reload', (event) => {
    event.sender.reloadIgnoringCache();
  });
}

function resolveInsideDist(pathname) {
  const root = path.normalize(DIST_DIR);
  const target = path.normalize(path.join(root, pathname));
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  return target;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

function fileResponse(filePath) {
  const body = fs.readFileSync(filePath);
  const extension = path.extname(filePath).toLowerCase();
  const type = MIME_TYPES[extension] || 'application/octet-stream';
  // index.html 必须每次回源校验；带内容哈希的 assets 才可长期缓存，避免更新后仍加载旧入口。
  const cacheControl = extension === '.html'
    ? 'no-store, no-cache, must-revalidate'
    : filePath.includes(`${path.sep}assets${path.sep}`)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
  return new Response(body, {
    headers: {
      'content-type': type,
      'cache-control': cacheControl,
      pragma: extension === '.html' ? 'no-cache' : '',
      expires: extension === '.html' ? '0' : '',
    },
  });
}

function serveAppFile(request) {
  const { pathname } = new URL(request.url);
  const decoded = decodeURIComponent(pathname || '/');
  const requested = resolveInsideDist(decoded === '/' ? 'index.html' : decoded.slice(1));

  try {
    if (requested && fs.existsSync(requested) && fs.statSync(requested).isFile()) {
      return fileResponse(requested);
    }

    // 无扩展名的路径交给前端路由处理（刷新 /patients/xxx 时回退到 index.html）。
    if (!path.extname(decoded)) {
      const fallback = path.join(DIST_DIR, 'index.html');
      if (fs.existsSync(fallback)) return fileResponse(fallback);
    }
  } catch (error) {
    console.error('读取界面资源失败', request.url, error);
  }

  return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

function compareVersions(a, b) {
  const parse = (value) => String(value).replace(/^v/i, '').split('.').map((part) => Number.parseInt(part, 10) || 0);
  const left = parse(a);
  const right = parse(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] || 0) - (right[index] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * 本地更新：把新的安装包（文件名里带版本号，如 ClinicWorkstation-Setup-0.2.0.exe）放进 updates 目录，
 * 下次启动时自动静默升级；也支持用 latest.json 显式指定版本与文件。
 */
function findPendingUpdate() {
  fs.mkdirSync(UPDATES_DIR, { recursive: true });
  const root = path.normalize(UPDATES_DIR);
  const currentVersion = app.getVersion();

  const manifestPath = path.join(UPDATES_DIR, 'latest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const version = String(manifest.version || '').trim();
      const file = String(manifest.file || '').trim();
      const installer = file ? path.resolve(UPDATES_DIR, file) : '';
      if (version && installer && installer.startsWith(root + path.sep) && fs.existsSync(installer)) {
        if (compareVersions(version, currentVersion) > 0) return { version, installer };
      }
    } catch (error) {
      console.error('读取更新清单失败', error);
    }
  }

  const candidates = fs.readdirSync(UPDATES_DIR)
    .filter((name) => /\.exe$/i.test(name) && !/uninstall/i.test(name))
    .map((name) => ({ name, version: (name.match(/(\d+\.\d+\.\d+)/) || [''])[0] }))
    .filter((item) => item.version && compareVersions(item.version, currentVersion) > 0)
    .sort((a, b) => compareVersions(b.version, a.version));

  if (candidates.length === 0) return null;
  return { version: candidates[0].version, installer: path.join(UPDATES_DIR, candidates[0].name) };
}

function applyUpdate(update, win) {
  const scriptPath = path.join(UPDATES_DIR, 'apply-update.cmd');
  const lines = [
    '@echo off',
    'ping 127.0.0.1 -n 3 >nul',
    `start /wait "" "${update.installer}" /S`,
    'ping 127.0.0.1 -n 4 >nul',
    `start "" "${process.execPath}"`,
  ];
  try {
    fs.writeFileSync(scriptPath, lines.join('\r\n'), 'utf8');
    fs.writeFileSync(UPDATE_MARKER, update.version, 'utf8');
    const options = {
      type: 'info',
      title: '正在更新',
      message: `已检测到新版本 ${update.version}，工作台将自动完成更新并重新打开。`,
      buttons: ['好的'],
      noLink: true,
    };
    const target = win && !win.isDestroyed() ? win : BrowserWindow.getAllWindows()[0];
    if (target) dialog.showMessageBoxSync(target, options);
    else dialog.showMessageBoxSync(options);
    spawn('cmd.exe', ['/c', scriptPath], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch (error) {
    console.error('启动更新失败', error);
    return false;
  }
  app.exit(0);
  return true;
}

function checkForUpdates(win) {
  if (!app.isPackaged || DEV_SERVER_URL) return;
  const update = findPendingUpdate();
  if (!update) return;
  if (fs.existsSync(UPDATE_MARKER) && fs.readFileSync(UPDATE_MARKER, 'utf8').trim() === update.version) return;
  applyUpdate(update, win);
}

function showMessage(options) {
  const win = BrowserWindow.getAllWindows()[0];
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开更新文件夹',
          click: () => {
            fs.mkdirSync(UPDATES_DIR, { recursive: true });
            shell.openPath(UPDATES_DIR);
          },
        },
        {
          label: '打开数据目录',
          click: () => {
            shell.openPath(USER_DATA_DIR);
          },
        },
        {
          label: '打开更新日志',
          click: () => {
            fs.mkdirSync(USER_DATA_DIR, { recursive: true });
            if (!fs.existsSync(SYNC_LOG_FILE)) fs.writeFileSync(SYNC_LOG_FILE, '', 'utf8');
            void shell.openPath(SYNC_LOG_FILE);
          },
        },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
        { role: 'toggleDevTools', label: '开发者工具' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于',
          click: () => {
            void showMessage({
              type: 'info',
              title: '关于',
              message: `口腔临床工作台 ${app.getVersion()}`,
              detail: [
                '本地优先：所有病历数据保存在本机，不依赖网络。',
                `数据目录：${USER_DATA_DIR}`,
                `更新目录：${UPDATES_DIR}`,
              ].join('\n'),
              buttons: ['关闭'],
              noLink: true,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// 生产环境（clinic:// 本地协议）注入严格 CSP；开发服务器走 Vite HMR，不注入以免影响热更新。
const APP_CSP = [
  "default-src 'self' clinic:",
  "script-src 'self' clinic:",
  "style-src 'self' 'unsafe-inline' clinic:",
  "img-src 'self' clinic: data: blob:",
  "media-src 'self' clinic: blob: data:",
  "font-src 'self' clinic: data:",
  "connect-src 'self' clinic: data: blob:",
  "worker-src 'self' blob:",
  // 影像对接把微信网页版内嵌在弹窗中，仅放行 https 子框架（will-attach-webview 另做校验）。
  "child-src 'self' blob: https:",
  "frame-src https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function applyContentSecurityPolicy() {
  if (DEV_SERVER_URL) return;
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [APP_CSP],
      },
    });
  });
}

function applyDevicePermissions() {
  const trustedOrigins = new Set([APP_ORIGIN]);
  if (DEV_SERVER_URL) {
    try { trustedOrigins.add(new URL(DEV_SERVER_URL).origin); } catch { /* 忽略无效开发地址 */ }
  }
  const isTrustedRequest = (webContents, requestingUrl) => {
    try {
      const origin = new URL(requestingUrl || webContents?.getURL() || '').origin;
      return trustedOrigins.has(origin);
    } catch { return false; }
  };
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission === 'media') {
      const wantsVideo = !details?.mediaTypes || details.mediaTypes.includes('video');
      const wantsAudio = details?.mediaTypes?.includes('audio');
      // 消毒拍照只允许视频，不开放麦克风；其他来源一律拒绝。
      callback(wantsVideo && !wantsAudio && isTrustedRequest(webContents, details?.requestingUrl));
      return;
    }
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (permission === 'media' || permission === 'videoCapture') return isTrustedRequest(webContents, requestingOrigin);
    return false;
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: '口腔临床工作台',
    backgroundColor: '#f3f6fa',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // 影像对接需要在弹窗里内嵌微信网页版文件传输助手（只允许 https 页面）。
      webviewTag: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    checkForUpdates(mainWindow);
  });

  const contents = mainWindow.webContents;

  // 内嵌的微信页面只允许 https，且不允许携带 preload / Node 能力，避免扩大攻击面。
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!/^https:\/\//i.test(String(params.src || ''))) {
      event.preventDefault();
      return;
    }
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
  });

  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    const allowed = url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`) || (DEV_SERVER_URL && url.startsWith(DEV_SERVER_URL));
    if (allowed) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });

  contents.on('render-process-gone', (_event, details) => {
    console.error('界面进程异常退出', details);
    void showMessage({
      type: 'error',
      title: '界面进程异常',
      message: '界面进程已退出，本地数据未受影响。',
      detail: '点击“重新加载”可恢复使用；若反复出现，请先导出备份再排查。',
      buttons: ['重新加载', '退出'],
      defaultId: 0,
      noLink: true,
    }).then(({ response }) => {
      if (response === 0) mainWindow?.reload();
      else app.quit();
    });
  });

  if (DEV_SERVER_URL) {
    mainWindow.loadURL(DEV_SERVER_URL);
  } else {
    mainWindow.loadURL(`${APP_ORIGIN}/index.html`);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    sourceDir = resolveSourceDir();
    // 优先使用经过完整校验、原子切换的运行构建；不再直接读取可能正在被清空的源码 dist。
    const runtimeBuild = readRuntimeManifest();
    if (runtimeBuild.current) {
      DIST_DIR = runtimeBuild.current;
      PREVIOUS_DIST_DIR = runtimeBuild.previous;
    }
    // 没有同版本运行构建时始终使用安装包自带 dist，不直接读取源码目录，
    // 避免其他构建清空源码 dist 时影响正在运行的软件。
    protocol.handle(APP_SCHEME, serveAppFile);
    applyContentSecurityPolicy();
    applyDevicePermissions();
    registerDesktopIpc();
    buildMenu();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
