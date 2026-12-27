/**
 * 结构叠加（CONTCAR）+ RMSD 的永久 E2E。
 *
 * 真启动 Electron + 真内核：?overlay=1 预置打开叠加 →
 * 出现「RMSD … Å」标签且数值合理；信息行显示「叠加」开关；关掉再打开
 * 标签跟着消失 / 出现；没有错误横幅。
 */
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sandbox = process.env.DFTWORK_E2E_SANDBOX;
if (!sandbox) throw new Error("DFTWORK_E2E_SANDBOX is required");

const work = path.join(sandbox, "overlay");
const project = path.join(work, "project");
const taskDir = path.join(project, "task-ov");

const POSCAR = `Si3 O3
1.0
   8.0 0.0 0.0
   0.0 8.0 0.0
   0.0 0.0 8.0
Si O
3 3
Direct
0.1875 0.1875 0.1875
0.1875 0.1875 0.3750
0.7500 0.5625 0.5625
0.3750 0.1875 0.1875
0.1875 0.3750 0.1875
0.5625 0.5625 0.5625
`;

// 比 POSCAR 动了两个原子的 CONTCAR（O1 +0.3 Å x，Si2 +0.1 Å z）
const CONTCAR = `Si3 O3
1.0
   8.0 0.0 0.0
   0.0 8.0 0.0
   0.0 0.0 8.0
Si O
3 3
Direct
0.1875 0.1875 0.1875
0.1875 0.1875 0.3875
0.7500 0.5625 0.5625
0.4125 0.1875 0.1875
0.1875 0.3750 0.1875
0.5625 0.5625 0.5625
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

 General timing and accounting informations for this job:
 ========================================================
`;

fs.mkdirSync(taskDir, { recursive: true });
fs.writeFileSync(path.join(taskDir, "POSCAR"), POSCAR);
fs.writeFileSync(path.join(taskDir, "CONTCAR"), CONTCAR);
fs.writeFileSync(path.join(taskDir, "POTCAR"), POTCAR);
fs.writeFileSync(path.join(taskDir, "INCAR"), "ENCUT = 520\nNSW = 50\nIBRION = 2\nISMEAR = 0\n");
fs.writeFileSync(path.join(taskDir, "KPOINTS"), KPOINTS);
fs.writeFileSync(path.join(taskDir, "OSZICAR"), OSZICAR);
fs.writeFileSync(path.join(taskDir, "OUTCAR"), OUTCAR);

const root = fs.realpathSync.native(project);

app.setPath("userData", path.join(sandbox, "user-data"));
app.disableHardwareAcceleration();
process.env.DFTWORK_SMOKE_ROOT = root;
process.env.DFTWORK_SMOKE_TASK = "task-ov";
process.env.DFTWORK_SMOKE_PANEL = "structure";
process.env.DFTWORK_SMOKE_OVERLAY = "1";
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
async function clickSwitchByLabel(label) {
  const clicked = await evaluate(`(() => {
    const spaces = [...document.querySelectorAll(".ant-space")];
    const target = spaces.find((s) => {
      const t = s.querySelector(".ant-typography");
      return t && t.textContent.trim() === ${JSON.stringify(label)};
    });
    if (!target) return false;
    const sw = target.querySelector(".ant-switch");
    if (!sw) return false;
    sw.click();
    return true;
  })()`);
  assert.equal(clicked, true, `开关找不到: ${label}`);
}

const watchdog = setTimeout(() => {
  console.error("FAIL overlay watchdog");
  app.exit(2);
}, 60_000);

app.whenReady().then(async () => {
  while (BrowserWindow.getAllWindows().length === 0) await sleep(50);
  win = BrowserWindow.getAllWindows()[0];

  // ?overlay=1：自动读 CONTCAR 并 Kabsch 对齐 → RMSD 标签
  await waitFor(`/RMSD\\s+[0-9.]+\\s*Å/.test(document.body.innerText)`, "RMSD tag");

  const text = await evaluate("document.body.innerText");
  const match = text.match(/RMSD\s+([0-9.]+)\s*Å/);
  assert.ok(match, "RMSD 标签解析失败");
  const rmsd = Number(match[1]);
  assert.ok(rmsd > 0.05 && rmsd < 0.3, `RMSD 数值不合理: ${rmsd}`);
  console.log("PASS overlay-rmsd-tag", rmsd);

  // 关掉开关 → 标签消失
  await clickSwitchByLabel("叠加");
  await waitFor(`!/RMSD\\s+[0-9.]+\\s*Å/.test(document.body.innerText)`, "RMSD tag hidden");
  console.log("PASS overlay-toggle-off-hides-rmsd");

  // 再打开 → 又出现
  await clickSwitchByLabel("叠加");
  await waitFor(`/RMSD\\s+[0-9.]+\\s*Å/.test(document.body.innerText)`, "RMSD tag back");
  console.log("PASS overlay-toggle-on-restores-rmsd");

  // 没有报错横幅
  const body = await evaluate("document.body.innerText");
  assert.ok(!body.includes("[NOT_FOUND]"), "不应出现 NOT_FOUND 错误横幅");
  assert.ok(!body.includes("原子数不同"), "不应出现原子数不匹配提示");
  console.log("PASS overlay-no-error-banner");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  clearTimeout(watchdog);
  if (win && !win.isDestroyed()) win.destroy();
  app.exit(process.exitCode ?? 0);
});
