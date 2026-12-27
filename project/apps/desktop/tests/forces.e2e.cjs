/**
 * 3D 力矢量箭头的永久 E2E。
 *
 * 真启动 Electron + 真内核：打开结构标签页的「力」开关 →
 * 力数据按需加载 → 出现「第 N 步」下拉与长度倍率滑块；
 * 关掉开关 → 下拉消失；再打开 → 又出现。
 */
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sandbox = process.env.DFTWORK_E2E_SANDBOX;
if (!sandbox) throw new Error("DFTWORK_E2E_SANDBOX is required");

const work = path.join(sandbox, "forces");
const project = path.join(work, "project");
const taskDir = path.join(project, "task-afm");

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

const OSZICAR = `       N       E                     dE             d eps       ncg     rms          rms(c)
DAV:   1    -0.123456789012E+03   -0.123456E+03   -0.500000E+02   320   0.123E+00
   1 F= -0.12345678E+03 E0= -0.12345678E+03  d E =-0.123456E-03
DAV:   1    -0.123456700000E+03   -0.123456E-04   -0.123456E-05   310   0.456E-03
   2 F= -.12345670D+03 E0= -.12345670D+03  d E =-0.100000D-03
`;

const OUTCAR = ` vasp.6.4.2 13Jan24 complex  (build Mar 20 2024 10:12:34) gamma-only
 -------------------------------------------------------------------------

 FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)
  ---------------------------------------------------
  free  energy   TOTEN  =       -123.456789 eV

 POSITION                                       TOTAL-FORCE (eV/Angst)
 -----------------------------------------------------------------------------------
      0.00000      0.00000      0.00000         1.200000     -0.600000      0.300000
      1.35750      1.35750      1.35750        -1.200000      0.600000     -0.300000
 -----------------------------------------------------------------------------------
    total drift:                                0.000000      0.000000      0.000000


  reached required accuracy - stopping structural energy minimisation

 FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)
  ---------------------------------------------------
  free  energy   TOTEN  =       -123.556789 eV

 POSITION                                       TOTAL-FORCE (eV/Angst)
 -----------------------------------------------------------------------------------
      0.00000      0.00000      0.00000         0.450000     -0.200000      0.150000
      1.35750      1.35750      1.35750        -0.450000      0.200000     -0.150000
 -----------------------------------------------------------------------------------
    total drift:                                0.000000      0.000000      0.000000


 General timing and accounting informations for this job:
 ========================================================
`;

fs.mkdirSync(taskDir, { recursive: true });
fs.writeFileSync(path.join(taskDir, "POSCAR"), POSCAR);
fs.writeFileSync(path.join(taskDir, "POTCAR"), POTCAR);
fs.writeFileSync(path.join(taskDir, "INCAR"), "ENCUT = 520\nNSW = 50\nIBRION = 2\nISMEAR = 0\n");
fs.writeFileSync(path.join(taskDir, "KPOINTS"), KPOINTS);
fs.writeFileSync(path.join(taskDir, "OSZICAR"), OSZICAR);
fs.writeFileSync(path.join(taskDir, "OUTCAR"), OUTCAR);

const root = fs.realpathSync.native(project);

app.setPath("userData", path.join(sandbox, "user-data"));
app.disableHardwareAcceleration();
process.env.DFTWORK_SMOKE_ROOT = root;
process.env.DFTWORK_SMOKE_TASK = "task-afm";
process.env.DFTWORK_SMOKE_PANEL = "structure";
process.env.DFTWORK_SMOKE_FORCES = "1";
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
/** 点「力」标签旁边那个 antd Switch（按文本找它所在的 Space）。 */
async function clickForceSwitch() {
  const clicked = await evaluate(`(() => {
    const spaces = [...document.querySelectorAll(".ant-space")];
    const target = spaces.find((s) => {
      const label = s.querySelector(".ant-typography");
      return label && label.textContent.trim() === "力";
    });
    if (!target) return false;
    const sw = target.querySelector(".ant-switch");
    if (!sw) return false;
    sw.click();
    return true;
  })()`);
  assert.equal(clicked, true, "「力」开关找不到");
}

const watchdog = setTimeout(() => {
  console.error("FAIL forces watchdog");
  app.exit(2);
}, 60_000);

app.whenReady().then(async () => {
  while (BrowserWindow.getAllWindows().length === 0) await sleep(50);
  win = BrowserWindow.getAllWindows()[0];

  // forces=1 预置：进页面就打开「力」→ 按需加载 OUTCAR 的力 → 出现「第 2 步」下拉
  await waitFor(`document.body.innerText.includes("第 2 步")`, "force set selector (第 2 步)");
  console.log("PASS forces-auto-load-and-step-selector");

  // 读力数据的下拉有 2 个选项（第 1 步 / 第 2 步）
  const options = await evaluate(`(() => {
    const sel = document.querySelector(".ant-select-selection-item");
    return sel ? sel.textContent.trim() : null;
  })()`);
  assert.equal(options, "第 2 步", "默认应显示最新一步（sets[0] = 第 2 步）");

  // 关掉开关 → 下拉消失
  await clickForceSwitch();
  await waitFor(`!document.body.innerText.includes("第 2 步")`, "force selector hidden after toggle off");
  console.log("PASS forces-toggle-off-hides-controls");

  // 再打开 → 又出现（这次数据已在，无需重新请求）
  await clickForceSwitch();
  await waitFor(`document.body.innerText.includes("第 2 步")`, "force selector back after toggle on");
  console.log("PASS forces-toggle-on-restores-controls");

  // 没有报错横幅
  const body = await evaluate("document.body.innerText");
  assert.ok(!body.includes("[NOT_FOUND]"), "不应出现 NOT_FOUND 错误横幅");
  console.log("PASS forces-no-error-banner");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  clearTimeout(watchdog);
  if (win && !win.isDestroyed()) win.destroy();
  app.exit(process.exitCode ?? 0);
});
