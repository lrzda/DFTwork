/**
 * 文件监听自动刷新的永久 E2E。
 *
 * 真启动 Electron + 真内核（低频轮询间隔用 DFTWORK_WATCH_MS=250 加速）：
 * 1) 列表里任务还是「未开始 / 无输出」→ 往任务目录里写一份 OUTCAR →
 *    不用点任何按钮，几秒内状态自己变成「已完成」；
 * 2) 关掉「自动刷新」开关 → 新建一个任务目录，列表不会变；
 * 3) 再打开开关 → 补扫一次，新任务出现；
 * 4) 全程无错误横幅。
 */
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sandbox = process.env.DFTWORK_E2E_SANDBOX;
if (!sandbox) throw new Error("DFTWORK_E2E_SANDBOX is required");

const work = path.join(sandbox, "watch");
const project = path.join(work, "project");
const taskRun = path.join(project, "task-run");
const taskTwo = path.join(project, "task-two");

const POSCAR = `Si O
1.0
   5.43 0.0 0.0
   0.0 5.43 0.0
   0.0 0.0 5.43
Si O
1 1
Direct
0.0 0.0 0.0
0.25 0.25 0.25
`;

const POTCAR = `PAW_PBE Si 01Jan2000
   TITEL  = PAW_PBE Si 01Jan2000
PAW_PBE O 01Jan2000
   TITEL  = PAW_PBE O 01Jan2000
`;

const KPOINTS = `K-Points
0
Gamma
2 2 2
0 0 0
`;

const INCAR = "ENCUT = 520\nNSW = 50\nIBRION = 2\nISMEAR = 0\n";

const OSZICAR = `       N       E                     dE             d eps       ncg     rms          rms(c)
DAV:   1    -0.123456789012E+03   -0.123456E+03   -0.500000E+02   320   0.123E+00
   1 F= -0.12345678E+03 E0= -0.12345678E+03  d E =-0.123456E-03
`;

/** 有 OUTCAR 但还没写收尾的 timing 段 → 扫描会判成「可能仍在运行」。 */
const OUTCAR_RUNNING = ` vasp.6.4.2 13Jan24 complex  (build Mar 20 2024 10:12:34) gamma-only
 -------------------------------------------------------------------------

  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)
  ---------------------------------------------------
  free  energy   TOTEN  =       -123.456789 eV
`;

/** 带上 General timing 收尾 → 「已完成」。 */
const OUTCAR_DONE = ` vasp.6.4.2 13Jan24 complex  (build Mar 20 2024 10:12:34) gamma-only
 -------------------------------------------------------------------------

  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)
  ---------------------------------------------------
  free  energy   TOTEN  =       -123.456789 eV

 General timing and accounting informations for this job:
 ========================================================
`;

function writeTask(dir, outcar) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "POSCAR"), POSCAR);
  fs.writeFileSync(path.join(dir, "POTCAR"), POTCAR);
  fs.writeFileSync(path.join(dir, "KPOINTS"), KPOINTS);
  fs.writeFileSync(path.join(dir, "INCAR"), INCAR);
  fs.writeFileSync(path.join(dir, "OSZICAR"), OSZICAR);
  if (outcar) fs.writeFileSync(path.join(dir, "OUTCAR"), outcar);
}

writeTask(taskRun, OUTCAR_RUNNING);

const root = fs.realpathSync.native(project);

app.setPath("userData", path.join(sandbox, "user-data"));
app.disableHardwareAcceleration();
process.env.DFTWORK_SMOKE_ROOT = root;
process.env.DFTWORK_SMOKE_TASK = "task-run";
process.env.DFTWORK_WATCH_MS = "250";
require("../out/main/index.js");

let win;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function evaluate(expression) {
  return win.webContents.executeJavaScript(expression, true);
}
async function waitFor(expression, label, timeout = 20_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await evaluate(expression)) return;
    } catch {}
    await sleep(100);
  }
  const body = await evaluate("document.body.innerText").catch(() => "no renderer");
  throw new Error(`Timed out waiting for ${label}\n${body}`);
}
/** 点「自动刷新」那一行的 antd Switch（按文字找它所在的 Space）。 */
async function clickAutoRefresh() {
  const clicked = await evaluate(`(() => {
    const spaces = [...document.querySelectorAll(".ant-space")];
    const target = spaces.find((s) => {
      const t = s.querySelector(".ant-typography");
      return t && t.textContent.trim().startsWith("自动刷新");
    });
    if (!target) return false;
    const sw = target.querySelector(".ant-switch");
    if (!sw) return false;
    sw.click();
    return true;
  })()`);
  assert.equal(clicked, true, "「自动刷新」开关找不到");
}

const watchdog = setTimeout(() => {
  console.error("FAIL watch watchdog");
  app.exit(2);
}, 60_000);

app.whenReady().then(async () => {
  while (BrowserWindow.getAllWindows().length === 0) await sleep(50);
  win = BrowserWindow.getAllWindows()[0];

  // 初始：任务在列表里，但还没有 OUTCAR → 「未开始 / 无输出」
  await waitFor(`document.body.innerText.includes("task-run")`, "task-run listed");
  await waitFor(
    `document.body.innerText.includes("可能仍在运行")`,
    "initial status 可能仍在运行",
  );
  console.log("PASS watch-initial-status-running");

  // ① 给 OUTCAR 补上收尾段（模拟 VASP 跑完），不点任何按钮，等状态自己变「已完成」
  fs.writeFileSync(path.join(taskRun, "OUTCAR"), OUTCAR_DONE);
  await waitFor(`document.body.innerText.includes("已完成")`, "status becomes 已完成");
  console.log("PASS watch-auto-refresh-updates-status");

  // ② 关掉自动刷新 → 新任务目录不会被发现
  await clickAutoRefresh();
  await sleep(400);
  writeTask(taskTwo, OUTCAR_DONE);
  await sleep(1500); // ≈ 6 个轮询周期
  const bodyWhileOff = await evaluate("document.body.innerText");
  assert.ok(!bodyWhileOff.includes("task-two"), "关掉自动刷新后不应出现新任务");
  console.log("PASS watch-toggle-off-stops-polling");

  // ③ 再打开 → 补扫一次，新任务出现
  await clickAutoRefresh();
  await waitFor(`document.body.innerText.includes("task-two")`, "task-two appears after resume");
  console.log("PASS watch-toggle-on-rescans");

  // ④ 没有报错横幅
  const body = await evaluate("document.body.innerText");
  assert.ok(!body.includes("[NOT_FOUND]"), "不应出现 NOT_FOUND 错误横幅");
  console.log("PASS watch-no-error-banner");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  clearTimeout(watchdog);
  if (win && !win.isDestroyed()) win.destroy();
  app.exit(process.exitCode ?? 0);
});
