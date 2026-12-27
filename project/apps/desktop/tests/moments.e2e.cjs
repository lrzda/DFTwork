/**
 * 逐原子磁矩箭头的永久 E2E。
 *
 * 真启动 Electron + 真内核：?moments=1 预置打开「磁」开关 →
 * 按需读 OUTCAR 的 magnetization (x) 表 → 信息行出现「磁矩 第 1 步 · 4 原子」；
 * 关掉开关标签消失；再打开又出现；没有错误横幅。
 */
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sandbox = process.env.DFTWORK_E2E_SANDBOX;
if (!sandbox) throw new Error("DFTWORK_E2E_SANDBOX is required");

const work = path.join(sandbox, "moments");
const project = path.join(work, "project");
const taskDir = path.join(project, "task-mag");

const POSCAR = `Fe2 O2
1.0
   5.43 0.0 0.0
   0.0 5.43 0.0
   0.0 0.0 5.43
Fe O
2 2
Direct
0.0 0.0 0.0
0.5 0.5 0.5
0.25 0.25 0.25
0.75 0.75 0.75
`;

const POTCAR = `PAW_PBE Fe 01Jan2000
   TITEL  = PAW_PBE Fe 01Jan2000
PAW_PBE O 01Jan2000
   TITEL  = PAW_PBE O 01Jan2000
`;

const KPOINTS = `K-Points
0
Gamma
2 2 2
0 0 0
`;

const OSZICAR = `       N       E                     dE             d eps       ncg     rms          rms(c)
DAV:   1    -0.123456789012E+03   -0.123456E+03   -0.500000E+02   320   0.123E+00
   1 F= -0.12345678E+03 E0= -0.12345678E+03  d E =-0.123456E-03
`;

// 共线 ISPIN=2：只有 magnetization (x) 一张表（VASP 的投影轴其实是 z）
const OUTCAR = ` vasp.6.4.2 13Jan24 complex  (build Mar 20 2024 10:12:34) gamma-only
 -------------------------------------------------------------------------

 number of electron        58.0000000 magnetization       0.0000000
 augmentation part         15.0000000 magnetization       0.0000000

 magnetization (x)

# of ion       s       p       d       tot
--------------------------------------------------
    1        0.050   0.000   2.150   2.200
    2       -0.050   0.000  -2.150  -2.200
    3        0.010   0.140   0.000   0.150
    4       -0.010  -0.140   0.000  -0.150
--------------------------------------------------
tot          0.000   0.000   0.000   0.000

  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)
  ---------------------------------------------------
  free  energy   TOTEN  =       -123.456789 eV

 General timing and accounting informations for this job:
 ========================================================
`;

fs.mkdirSync(taskDir, { recursive: true });
fs.writeFileSync(path.join(taskDir, "POSCAR"), POSCAR);
fs.writeFileSync(path.join(taskDir, "POTCAR"), POTCAR);
fs.writeFileSync(
  path.join(taskDir, "INCAR"),
  "ENCUT = 520\nISPIN = 2\nLORBIT = 11\nMAGMOM = 2*2.2 2*0.15\nNSW = 60\nIBRION = 2\nISMEAR = 0\n",
);
fs.writeFileSync(path.join(taskDir, "KPOINTS"), KPOINTS);
fs.writeFileSync(path.join(taskDir, "OSZICAR"), OSZICAR);
fs.writeFileSync(path.join(taskDir, "OUTCAR"), OUTCAR);

const root = fs.realpathSync.native(project);

app.setPath("userData", path.join(sandbox, "user-data"));
app.disableHardwareAcceleration();
process.env.DFTWORK_SMOKE_ROOT = root;
process.env.DFTWORK_SMOKE_TASK = "task-mag";
process.env.DFTWORK_SMOKE_PANEL = "structure";
process.env.DFTWORK_SMOKE_MOMENTS = "1";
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
    await sleep(80);
  }
  const body = await evaluate("document.body.innerText").catch(() => "no renderer");
  throw new Error(`Timed out waiting for ${label}\n${body}`);
}
/** 点「磁」标签旁那个 antd Switch（按文本找它所在的 Space）。 */
async function clickMomentSwitch() {
  const clicked = await evaluate(`(() => {
    const spaces = [...document.querySelectorAll(".ant-space")];
    const target = spaces.find((s) => {
      const label = s.querySelector(".ant-typography");
      return label && label.textContent.trim() === "磁";
    });
    if (!target) return false;
    const sw = target.querySelector(".ant-switch");
    if (!sw) return false;
    sw.click();
    return true;
  })()`);
  assert.equal(clicked, true, "「磁」开关找不到");
}

const watchdog = setTimeout(() => {
  console.error("FAIL moments watchdog");
  app.exit(2);
}, 60_000);

app.whenReady().then(async () => {
  while (BrowserWindow.getAllWindows().length === 0) await sleep(50);
  win = BrowserWindow.getAllWindows()[0];

  // ?moments=1 预置：进页面就打开「磁」→ 按需读 OUTCAR 磁矩表 → 出现标签
  await waitFor(
    `document.body.innerText.includes("磁矩 第 1 步 · 4 原子")`,
    "moment tag (磁矩 第 1 步 · 4 原子)",
  );
  console.log("PASS moments-auto-load-and-tag");

  // 开关确实处于开启
  const on = await evaluate(`(() => {
    const spaces = [...document.querySelectorAll(".ant-space")];
    const target = spaces.find((s) => {
      const label = s.querySelector(".ant-typography");
      return label && label.textContent.trim() === "磁";
    });
    const sw = target && target.querySelector(".ant-switch");
    return !!sw && sw.classList.contains("ant-switch-checked");
  })()`);
  assert.equal(on, true, "「磁」开关应处于开启状态");
  console.log("PASS moments-switch-is-on");

  // 关掉 → 标签消失
  await clickMomentSwitch();
  await waitFor(`!document.body.innerText.includes("磁矩 第 1 步")`, "moment tag hidden");
  console.log("PASS moments-toggle-off-hides-tag");

  // 再打开 → 又出现（数据已在，无需重新请求）
  await clickMomentSwitch();
  await waitFor(
    `document.body.innerText.includes("磁矩 第 1 步 · 4 原子")`,
    "moment tag back",
  );
  console.log("PASS moments-toggle-on-restores-tag");

  // 没有报错横幅
  const body = await evaluate("document.body.innerText");
  assert.ok(!body.includes("[NOT_FOUND]"), "不应出现 NOT_FOUND 错误横幅");
  console.log("PASS moments-no-error-banner");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  clearTimeout(watchdog);
  if (win && !win.isDestroyed()) win.destroy();
  app.exit(process.exitCode ?? 0);
});
