/**
 * 导出的永久 E2E。
 *
 * 真启动 Electron + 真内核，点「导出」下拉里的菜单项，断言写到
 * DFTWORK_E2E_SAVE_DIR 里的文件内容与格式。
 */
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sandbox = process.env.DFTWORK_E2E_SANDBOX;
if (!sandbox) throw new Error("DFTWORK_E2E_SANDBOX is required");

const work = path.join(sandbox, "export");
const project = path.join(work, "project");
const savedDir = path.join(work, "saved");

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

const OUTCAR = `  POSITION                                       TOTAL-FORCE (eV/Angst)
 -----------------------------------------------------------------------------------
      0.00000      0.00000      0.00000         0.900000      0.000000      0.000000
 total drift:                            0.000000      0.000000      0.000000
 FORCES: max atom, RMS     0.125000   0.045678
`;

fs.mkdirSync(path.join(project, "task-a"), { recursive: true });
const dir = path.join(project, "task-a");
fs.writeFileSync(path.join(dir, "POSCAR"), POSCAR);
fs.writeFileSync(path.join(dir, "POTCAR"), POTCAR);
fs.writeFileSync(path.join(dir, "INCAR"), "ENCUT = 520\nNSW = 0\nIBRION = -1\nISMEAR = 0\n");
fs.writeFileSync(path.join(dir, "KPOINTS"), KPOINTS);
fs.writeFileSync(path.join(dir, "OSZICAR"), OSZICAR);
fs.writeFileSync(path.join(dir, "OUTCAR"), OUTCAR);

const root = fs.realpathSync.native(project);
fs.mkdirSync(savedDir, { recursive: true });

app.setPath("userData", path.join(sandbox, "user-data"));
app.disableHardwareAcceleration();
process.env.DFTWORK_E2E_SAVE_DIR = savedDir;
process.env.DFTWORK_SMOKE_ROOT = root;
process.env.DFTWORK_SMOKE_TASK = "task-a";
process.env.DFTWORK_SMOKE_PANEL = "convergence";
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
async function clickButton(label) {
  const clicked = await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((item) =>
      item.textContent.replace(/\\s/g, "") === ${JSON.stringify(label)}
    );
    if (!button || button.disabled) return false;
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    button.click();
    return true;
  })()`);
  assert.equal(clicked, true, `Button not available: ${label}`);
}
/** 打开「导出」下拉并点某个菜单项。 */
async function exportVia(label) {
  await clickButton("导出");
  await sleep(250);
  const compact = label.replace(/\s/g, "");
  const clicked = await evaluate(`(() => {
    const item = [...document.querySelectorAll(".ant-dropdown-menu-item")].find((el) =>
      el.textContent.replace(/\\s/g, "") === ${JSON.stringify(compact)}
    );
    if (!item) return false;
    item.click();
    return true;
  })()`);
  assert.equal(clicked, true, `导出菜单项找不到: ${label}`);
}
function waitForFile(name, predicate = () => true, timeout = 15_000) {
  const target = path.join(savedDir, name);
  const started = Date.now();
  let last = "";
  return (async () => {
    while (Date.now() - started < timeout) {
      try {
        if (fs.existsSync(target)) {
          last = fs.readFileSync(target, "utf8");
          if (predicate(last)) return last;
        }
      } catch {}
      await sleep(80);
    }
    throw new Error(`文件没有按预期写出: ${name}\n${JSON.stringify(last.slice(0, 300))}`);
  })();
}

/** 二进制文件：等大小超过阈值再读（写盘过程中 existsSync 已经为 true）。 */
async function waitForBinary(name, minBytes, timeout = 15_000) {
  const target = path.join(savedDir, name);
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (fs.existsSync(target) && fs.statSync(target).size > minBytes) {
      return fs.readFileSync(target);
    }
    await sleep(80);
  }
  throw new Error(`二进制文件没有写出: ${name}`);
}

const watchdog = setTimeout(() => {
  console.error("FAIL export watchdog");
  app.exit(2);
}, 75_000);

app.whenReady().then(async () => {
  while (BrowserWindow.getAllWindows().length === 0) await sleep(50);
  win = BrowserWindow.getAllWindows()[0];

  // 收敛图渲染出来（panel=convergence）
  await waitFor(
    `Boolean(document.querySelector(".right-pane .ant-tabs-tabpane-active svg.recharts-surface"))`,
    "convergence chart",
  );

  // 1) IPC 校验：文件名带路径分隔符被拒
  const bad = await evaluate(
    `window.dftwork.saveFile(${JSON.stringify({ name: "../evil.txt", content: "x" })})`,
  );
  assert.equal(bad.ok, false);
  assert.equal(bad.error?.code, "VALIDATION");
  console.log("PASS savefile-name-validation");

  // 2) 收敛 CSV
  await exportVia("收敛 CSV");
  let csv = await waitForFile("task-a-convergence.csv", (t) =>
    t.includes("step,energy_ev,max_force_ev_per_a"),
  );
  assert.ok(csv.includes("1,"), "CSV 应包含第 1 步");
  console.log("PASS export-convergence-csv");

  // 3) 结构 XYZ / CIF / POSCAR
  await exportVia("结构 XYZ");
  const xyz = await waitForFile("task-a.xyz", (t) => t.startsWith("2\n"));
  assert.ok(xyz.includes('Lattice="5.430000'), "XYZ 应带 Lattice");
  assert.ok(xyz.includes("Si "), "XYZ 应含 Si 原子");
  console.log("PASS export-structure-xyz");

  await exportVia("结构 CIF");
  const cif = await waitForFile("task-a.cif", (t) => t.includes("_cell_length_a"));
  assert.ok(cif.includes("Si1 Si "), "CIF 缺原子行");
  console.log("PASS export-structure-cif");

  await exportVia("结构 POSCAR");
  const poscar = await waitForFile("task-a.poscar", (t) => t.includes("Cartesian"));
  assert.ok(poscar.includes("Si  O"), "POSCAR 元素行不对: " + JSON.stringify(poscar));
  assert.ok(poscar.includes("Cartesian"), "POSCAR 应写 Cartesian");
  console.log("PASS export-structure-poscar");

  // 4) 图表 SVG / PNG（当前标签页 = 收敛）
  await exportVia("图表 SVG");
  const svg = await waitForFile("task-a-chart.svg", (t) => t.includes("<svg"));
  assert.ok(svg.includes("viewBox="), "SVG 应有 viewBox");
  console.log("PASS export-chart-svg");

  await exportVia("图表 PNG");
  const pngBytes = await waitForBinary("task-a-chart.png", 1000);
  assert.ok(pngBytes.length > 1000, "PNG 太小了");
  assert.equal(pngBytes[0], 0x89);
  assert.equal(pngBytes[1], 0x50); // P
  assert.equal(pngBytes[2], 0x4e); // N
  assert.equal(pngBytes[3], 0x47); // G
  console.log("PASS export-chart-png");

  // 5) Markdown 报告
  await exportVia("Markdown 报告");
  const md = await waitForFile("task-a-report.md", (t) => t.includes("# DFTwork 任务报告"));
  assert.ok(md.includes("## 收敛"), "MD 缺收敛章节");
  assert.ok(md.includes("## 输入检查"), "MD 缺输入检查章节");
  assert.ok(md.includes("POSCAR_POTCAR_ORDER"), "MD 应含输入检查 rule");
  console.log("PASS export-report-markdown");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  clearTimeout(watchdog);
  if (win && !win.isDestroyed()) win.destroy();
  app.exit(process.exitCode ?? 0);
});
