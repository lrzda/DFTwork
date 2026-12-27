import { BrowserWindow, app, shell } from "electron";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { registerIpc } from "./ipc";
import { coreBinary } from "./core";

/**
 * 解析 hermes 可执行文件。
 *
 * 终端里 `hermes` 可用是因为 shell 配置加了 PATH，而 Electron 主进程继承的是
 * 系统 PATH——两者不同，直接 spawn("hermes") 会 ENOENT。这里先试常见安装位置，
 * 找不到再退回名字（由系统 PATH 决定）。
 */
function resolveHermes(): string {
  const local = process.env.LOCALAPPDATA;
  const candidates = [
    local ? `${local}\\hermes\\hermes-agent\\.hermes\\bin\\hermes.exe` : "",
    local ? `${local}\\hermes\\hermes-agent\\.hermes\\bin\\hermes.cmd` : "",
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return "hermes";
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#0b1220",
    title: "DFTwork",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.on("ready-to-show", () => win.show());

  // 渲染进程挂了要能看见原因，否则只有一句 "Renderer process crashed"
  win.webContents.on("render-process-gone", (_e, details) => {
    console.error(
      `[dftwork] renderer gone: reason=${details.reason} exitCode=${details.exitCode}`,
    );
  });
  win.webContents.on("did-fail-load", (_e, code, desc, url) => {
    console.error(`[dftwork] load failed: ${code} ${desc} ${url}`);
  });
  win.webContents.on("preload-error", (_e, preloadPath, error) => {
    console.error(`[dftwork] preload error: ${preloadPath} -> ${error.message}`);
  });
  win.webContents.on("console-message", (_e, level, message) => {
    if (level >= 2) console.error(`[renderer] ${message}`);
  });

  // 外链一律走系统浏览器，不在应用内开窗
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    const query: Record<string, string> = {};
    if (process.env.DFTWORK_SMOKE_ROOT) query.project = process.env.DFTWORK_SMOKE_ROOT;
    // 冒烟时可指定初始渲染状态，用于截「PBC 关 / 开」这类对比图
    if (process.env.DFTWORK_SMOKE_WRAP) query.wrap = process.env.DFTWORK_SMOKE_WRAP;
    // 冒烟时可关掉成键显示，用于截「键 开 / 关」对比图
    if (process.env.DFTWORK_SMOKE_BONDS) query.bonds = process.env.DFTWORK_SMOKE_BONDS;
    // 冒烟时可预置力矢量开关：forces=1
    if (process.env.DFTWORK_SMOKE_FORCES) query.forces = process.env.DFTWORK_SMOKE_FORCES;
    // 冒烟时可预置结构叠加（CONTCAR）：overlay=1
    if (process.env.DFTWORK_SMOKE_OVERLAY) query.overlay = process.env.DFTWORK_SMOKE_OVERLAY;
    // 冒烟时可预置磁矩箭头开关：moments=1
    if (process.env.DFTWORK_SMOKE_MOMENTS) query.moments = process.env.DFTWORK_SMOKE_MOMENTS;
    if (process.env.DFTWORK_SMOKE_TAB) query.tab = process.env.DFTWORK_SMOKE_TAB;
    if (process.env.DFTWORK_SMOKE_PANEL) query.panel = process.env.DFTWORK_SMOKE_PANEL;
    // 结构视图的子标签：static / trajectory
    if (process.env.DFTWORK_SMOKE_SUB) query.sub = process.env.DFTWORK_SMOKE_SUB;
    // 轨迹播放器定位到第几帧
    if (process.env.DFTWORK_SMOKE_FRAME) query.frame = process.env.DFTWORK_SMOKE_FRAME;
    // 冒烟时指定要选中的任务（默认自动选第一个已完成的任务）
    if (process.env.DFTWORK_SMOKE_TASK) query.task = process.env.DFTWORK_SMOKE_TASK;
    if (process.env.DFTWORK_SMOKE_COMPARE) query.compare = process.env.DFTWORK_SMOKE_COMPARE;
    if (process.env.DFTWORK_SMOKE_BUILD) query.build = process.env.DFTWORK_SMOKE_BUILD;
    void win.loadFile(
      path.join(__dirname, "../renderer/index.html"),
      Object.keys(query).length > 0 ? { query } : undefined,
    );
  }

  // 冒烟模式：加载完成后截图并退出，用来在无人值守时证明「界面真的渲染出来了」。
  // 跑法：DFTWORK_SMOKE=1 electron out/main/index.js
  if (process.env.DFTWORK_SMOKE) {
    win.webContents.once("did-finish-load", () => {
      setTimeout(() => {
        void win.webContents.capturePage().then((img) => {
          const out = path.join(
            process.env.DFTWORK_SMOKE_DIR ?? app.getPath("temp"),
            "dftwork-smoke.png",
          );
          writeFileSync(out, img.toPNG());
          console.info(`[dftwork] smoke screenshot = ${out}`);
          app.quit();
        });
      }, 4000); // 留时间给首屏数据（scan + scene 两次 IPC）与 three.js 初始化
    });
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) {
      if (app.isReady()) createWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    // 内核 spawn `hermes` 时继承这个变量。终端里能跑 `hermes` 是 shell 加了 PATH，
    // Electron 继承的是系统 PATH——两者不同，不解析就 ENOENT。
    if (!process.env.HERMES_BIN) {
      process.env.HERMES_BIN = resolveHermes();
      console.info(`[dftwork] HERMES_BIN = ${process.env.HERMES_BIN}`);
    }
    // 启动时打一行内核路径，排查「找不到 exe」时第一时间能看见
    console.info(`[dftwork] core = ${coreBinary()}`);
    registerIpc();
    createWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
