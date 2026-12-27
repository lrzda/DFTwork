/**
 * 输入检查的永久 E2E。
 *
 * 真启动 Electron（main + preload + renderer）+ 真 vaspcore.exe，证明：
 *  - 「输入检查」标签页能为选中的任务渲染逐项结果（FAIL 的 reason 文案在页面上）
 *  - IPC 边界 Zod 校验生效（空 rels 被拒，不启动内核）
 *  - 好任务整体 PASS
 *  - 切 profile 会重新请求并给出对应规则结论
 *  - 「重新检查」按钮与点左侧任务行都会重新请求
 */
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sandbox = process.env.DFTWORK_E2E_SANDBOX;
if (!sandbox) throw new Error("DFTWORK_E2E_SANDBOX is required");

const work = path.join(sandbox, "check-inputs");
const project = path.join(work, "project");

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

const POTCAR_OK = `PAW_PBE Si 01Jan2000
   TITEL  = PAW_PBE Si 01Jan2000
PAW_PBE O 01Jan2000
   TITEL  = PAW_PBE O 01Jan2000
`;

const POTCAR_SWAPPED = `PAW_PBE O 01Jan2000
   TITEL  = PAW_PBE O 01Jan2000
PAW_PBE Si 01Jan2000
   TITEL  = PAW_PBE Si 01Jan2000
`;

const KPOINTS = `K-Points
0
Gamma
2 2 2
0 0 0
`;

// 取自 tests/fixtures/inline-summary：让 pick() 的收敛请求成功，避免红色错误横幅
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

function writeTask(name, { potcar, incar }) {
  const dir = path.join(project, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "POSCAR"), POSCAR);
  fs.writeFileSync(path.join(dir, "POTCAR"), potcar);
  fs.writeFileSync(path.join(dir, "INCAR"), incar);
  fs.writeFileSync(path.join(dir, "KPOINTS"), KPOINTS);
  fs.writeFileSync(path.join(dir, "OSZICAR"), OSZICAR);
  fs.writeFileSync(path.join(dir, "OUTCAR"), OUTCAR);
  return dir;
}

fs.mkdirSync(project, { recursive: true });
const root = fs.realpathSync.native(project);

// task-good：元素顺序对、NSW=0（静态）→ basic-inputs 与 static-scf 都应 PASS
writeTask("task-good", {
  potcar: POTCAR_OK,
  incar: "ENCUT = 520\nNSW = 0\nIBRION = -1\nISMEAR = 0\n",
});
// task-bad：POTCAR 顺序反了 + NSW=100（静态规则下 FAIL）
writeTask("task-bad", {
  potcar: POTCAR_SWAPPED,
  incar: "ENCUT = 520\nNSW = 100\nIBRION = 2\nISMEAR = 0\n",
});

app.setPath("userData", path.join(sandbox, "user-data"));
app.disableHardwareAcceleration();
process.env.DFTWORK_SMOKE_ROOT = root;
process.env.DFTWORK_SMOKE_TASK = "task-bad";
process.env.DFTWORK_SMOKE_PANEL = "check";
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
/** 打开「输入检查」的 profile 下拉并选项（antd Select 是 portal 渲染的）。 */
async function selectProfile(labelFragment) {
  const opened = await evaluate(`(() => {
    const selector = document.querySelector(".ant-select-selector");
    if (!selector) return false;
    selector.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    selector.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    return true;
  })()`);
  assert.equal(opened, true, "profile select not found");
  await sleep(250);
  const clicked = await evaluate(`(() => {
    const option = [...document.querySelectorAll(".ant-select-item-option")].find((el) =>
      el.textContent && el.textContent.includes(${JSON.stringify(labelFragment)})
    );
    if (!option) return false;
    option.click();
    return true;
  })()`);
  assert.equal(clicked, true, `profile option not found: ${labelFragment}`);
}

const watchdog = setTimeout(() => {
  console.error("FAIL check-inputs watchdog");
  app.exit(2);
}, 75_000);

app.whenReady().then(async () => {
  while (BrowserWindow.getAllWindows().length === 0) await sleep(50);
  win = BrowserWindow.getAllWindows()[0];

  // 1) ?project=...&task=task-bad&panel=check → 自动选中并加载检查报告
  await waitFor(
    `document.body.innerText.includes("POSCAR_POTCAR_ORDER")`,
    "check panel result for task-bad",
  );
  const text = await evaluate("document.body.innerText");
  assert.ok(text.includes("FAIL"), "overall FAIL 未显示");
  assert.ok(text.includes("元素顺序不一致"), "order mismatch 结论未显示");
  assert.ok(text.includes("通过 basic-inputs 规则检查"), "basic-inputs profile 应 PASS");
  console.log("PASS check-panel-renders-fail");

  // 2) IPC 边界：空 rels 被 Zod 拒绝（不启动内核）
  const invalid = await evaluate(
    `window.dftwork.checkInputs(${JSON.stringify({ root, rels: [], profile: "basic-inputs" })})`,
  );
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error?.code, "VALIDATION");
  console.log("PASS check-inputs-ipc-validation");

  // 3) 直连 IPC：好任务整体 PASS
  const good = await evaluate(
    `window.dftwork.checkInputs(${JSON.stringify({ root, rels: ["task-good"], profile: "basic-inputs" })})`,
  );
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(good.data[0].overall, "PASS", JSON.stringify(good.data[0]));
  assert.ok(
    good.data[0].items.some((i) => i.rule === "POSCAR_POTCAR_ORDER" && i.code === "PASS"),
    "task-good 应有 POSCAR_POTCAR_ORDER PASS",
  );
  console.log("PASS check-inputs-good-task-passes");

  // 4) UI 切 profile：basic-inputs → static-scf → PROFILE_RULES 变 FAIL
  await selectProfile("static-scf");
  await waitFor(
    `document.body.innerText.includes("静态 SCF 规则要求 NSW=0")`,
    "profile switch to static-scf",
  );
  console.log("PASS profile-switch-reruns-check");

  // 5) 「重新检查」按钮 → 重新请求并恢复结果
  await clickButton("重新检查");
  await waitFor(
    `document.body.innerText.includes("POSCAR_POTCAR_ORDER")`,
    "manual re-check",
  );
  console.log("PASS recheck-button");

  // 6) 点左侧 task-good 行 → 面板随任务切换（profile 仍是 static-scf，NSW=0 合规）
  const clickedRow = await evaluate(`(() => {
    const row = [...document.querySelectorAll("tr")].find((tr) =>
      tr.textContent && tr.textContent.includes("task-good")
    );
    if (!row) return false;
    row.click();
    return true;
  })()`);
  assert.equal(clickedRow, true, "task-good row not found");
  await waitFor(
    `document.body.innerText.includes("POSCAR 与 POTCAR 的元素顺序一致")`,
    "switch to task-good",
  );
  console.log("PASS task-switch-reruns-check");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  clearTimeout(watchdog);
  if (win && !win.isDestroyed()) win.destroy();
  app.exit(process.exitCode ?? 0);
});
