/**
 * 导出工具：把界面里的数据变成可带走的文件。
 *
 * 这里的函数都是纯格式化（不读盘、不调 IPC）；真正的落盘由 `api.saveFile`
 * 完成（主进程弹保存对话框，E2E 下直接写沙箱目录）。
 */
import type {
  ConvergenceSeries,
  ForcesResponse,
  InputCheckReport,
  MagnetizationReport,
  ScfSeries,
  StructureScene,
  TaskSummary,
  Vec3,
  VibrationReport,
} from "@dftwork/shared";

export type ExportKind =
  | "convergence-csv"
  | "scf-csv"
  | "forces-csv"
  | "stress-csv"
  | "vibrations-csv"
  | "magnetization-csv"
  | "structure-xyz"
  | "structure-cif"
  | "structure-poscar"
  | "chart-svg"
  | "chart-png"
  | "report-md";

// ───────────────────────────── CSV ─────────────────────────────

/** Windows 上的 Excel 只有见到 BOM 才会按 UTF-8 打开无中文的 CSV。 */
const CSV_BOM = "\uFEFF";

type CsvValue = string | number | boolean | null | undefined;

function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  const s = String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(header: string[], rows: CsvValue[][]): string {
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(","));
  return CSV_BOM + lines.join("\r\n") + "\r\n";
}

export function convergenceCsv(series: ConvergenceSeries): string {
  return toCsv(
    ["step", "energy_ev", "max_force_ev_per_a"],
    series.steps.map((s) => [s.index, s.energy_ev, s.max_force_ev_per_a]),
  );
}

export function scfCsv(series: ScfSeries): string {
  const rows: CsvValue[][] = [];
  for (const block of series.blocks) {
    for (const step of block.steps) {
      rows.push([
        block.ionic_index,
        step.index,
        step.algorithm,
        step.energy_ev,
        step.delta_e_ev,
        step.delta_eps_ev,
        step.ncg,
        step.rms,
        step.rms_c,
      ]);
    }
  }
  return toCsv(
    [
      "ionic_index",
      "step",
      "algorithm",
      "energy_ev",
      "delta_e_ev",
      "delta_eps_ev",
      "ncg",
      "rms",
      "rms_c",
    ],
    rows,
  );
}

export function forcesCsv(resp: ForcesResponse): string {
  const rows: CsvValue[][] = [];
  for (const set of resp.forces.sets) {
    for (const atom of set.atoms) {
      rows.push([
        set.ionic_index,
        atom.index,
        atom.position[0],
        atom.position[1],
        atom.position[2],
        atom.force[0],
        atom.force[1],
        atom.force[2],
        atom.magnitude_ev_per_a,
      ]);
    }
  }
  return toCsv(
    ["ionic_index", "atom", "x", "y", "z", "fx", "fy", "fz", "magnitude_ev_per_a"],
    rows,
  );
}

export function stressCsv(resp: ForcesResponse): string {
  return toCsv(
    ["ionic_index", "xx", "yy", "zz", "xy", "yz", "zx", "pressure_kb"],
    resp.stress.sets.map((s) => [s.ionic_index, ...s.components_kb, s.pressure_kb]),
  );
}

export function vibrationsCsv(report: VibrationReport): string {
  return toCsv(
    ["index", "frequency_thz", "frequency_cm1", "energy_mev", "is_imaginary"],
    report.modes.map((m) => [
      m.index,
      m.frequency_thz,
      m.frequency_cm1,
      m.energy_mev,
      m.is_imaginary ? 1 : 0,
    ]),
  );
}

export function magnetizationCsv(report: MagnetizationReport): string {
  return toCsv(
    ["index", "total_mu_b", "interstitial_mu_b"],
    report.steps.map((s) => [s.index, s.total_mu_b, s.interstitial_mu_b]),
  );
}

// ───────────────────────────── 结构 ─────────────────────────────

function f(value: number, digits = 6): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "0";
}

/**
 * XYZ（extxyz 风格）：第二行带 `Lattice="..."`，OVITO / ASE 都能读。
 * 普通 XYZ 没有晶胞信息，对周期体系等于丢了一半。
 */
export function sceneToXyz(scene: StructureScene): string {
  const lattice = scene.cell.map((v) => v.map((x) => f(x)).join(" ")).join(" ");
  const comment = `Lattice="${lattice}"${scene.comment ? ` ${scene.comment}` : ""}`;
  const lines = [String(scene.atoms.length), comment];
  for (const atom of scene.atoms) {
    lines.push(
      `${atom.element} ${f(atom.position[0])} ${f(atom.position[1])} ${f(atom.position[2])}`,
    );
  }
  return lines.join("\n") + "\n";
}

function cellParameters(cell: StructureScene["cell"]): {
  a: number;
  b: number;
  c: number;
  alpha: number;
  beta: number;
  gamma: number;
} {
  const [a, b, c] = cell;
  const norm = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
  const dot = (u: Vec3, v: Vec3): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const la = norm(a);
  const lb = norm(b);
  const lc = norm(c);
  const deg = (rad: number): number => (rad * 180) / Math.PI;
  return {
    a: la,
    b: lb,
    c: lc,
    alpha: deg(Math.acos(Math.min(1, Math.max(-1, dot(b, c) / (lb * lc))))),
    beta: deg(Math.acos(Math.min(1, Math.max(-1, dot(a, c) / (la * lc))))),
    gamma: deg(Math.acos(Math.min(1, Math.max(-1, dot(a, b) / (la * lb))))),
  };
}

function inverse3(m: number[][]): number[][] {
  const [a, b, c] = m;
  const det =
    a[0] * (b[1] * c[2] - b[2] * c[1]) -
    a[1] * (b[0] * c[2] - b[2] * c[0]) +
    a[2] * (b[0] * c[1] - b[1] * c[0]);
  if (Math.abs(det) < 1e-12) throw new Error("晶胞体积接近 0，无法换算分数坐标");
  const d = 1 / det;
  return [
    [
      (b[1] * c[2] - b[2] * c[1]) * d,
      (a[2] * c[1] - a[1] * c[2]) * d,
      (a[1] * b[2] - a[2] * b[1]) * d,
    ],
    [
      (b[2] * c[0] - b[0] * c[2]) * d,
      (a[0] * c[2] - a[2] * c[0]) * d,
      (a[2] * b[0] - a[0] * b[2]) * d,
    ],
    [
      (b[0] * c[1] - b[1] * c[0]) * d,
      (a[1] * c[0] - a[0] * c[1]) * d,
      (a[0] * b[1] - a[1] * b[0]) * d,
    ],
  ];
}

function fractional(cell: StructureScene["cell"], p: Vec3): Vec3 {
  const inv = inverse3(cell as unknown as number[][]);
  return [
    p[0] * inv[0][0] + p[1] * inv[1][0] + p[2] * inv[2][0],
    p[0] * inv[0][1] + p[1] * inv[1][1] + p[2] * inv[2][1],
    p[0] * inv[0][2] + p[1] * inv[1][2] + p[2] * inv[2][2],
  ];
}

export function sceneToCif(scene: StructureScene): string {
  const { a, b, c, alpha, beta, gamma } = cellParameters(scene.cell);
  const lines = [
    "data_DFTwork",
    `# ${scene.comment || "exported by DFTwork"}`,
    `_cell_length_a    ${f(a)}`,
    `_cell_length_b    ${f(b)}`,
    `_cell_length_c    ${f(c)}`,
    `_cell_angle_alpha ${f(alpha, 4)}`,
    `_cell_angle_beta  ${f(beta, 4)}`,
    `_cell_angle_gamma ${f(gamma, 4)}`,
    "loop_",
    "_atom_site_label",
    "_atom_site_type_symbol",
    "_atom_site_fract_x",
    "_atom_site_fract_y",
    "_atom_site_fract_z",
  ];
  const counts = new Map<string, number>();
  for (const atom of scene.atoms) {
    const n = (counts.get(atom.element) ?? 0) + 1;
    counts.set(atom.element, n);
    const [x, y, z] = fractional(scene.cell, atom.position);
    lines.push(`${atom.element}${n} ${atom.element} ${f(x)} ${f(y)} ${f(z)}`);
  }
  return lines.join("\n") + "\n";
}

/**
 * 从解析后的场景重写一份 POSCAR（Cartesian，scale=1.0）。
 *
 * 注意：`StructureScene` 不带 Selective dynamics 的逐原子 F/T 标记，
 * 原文件有的话导出后这些约束会丢——在注释行里写明提醒。
 */
export function sceneToPoscar(scene: StructureScene): string {
  const groups: { element: string; count: number }[] = [];
  for (const atom of scene.atoms) {
    while (groups.length <= atom.species_index) {
      groups.push({ element: atom.element, count: 0 });
    }
    groups[atom.species_index].count += 1;
  }
  const comment = scene.selective_dynamics
    ? `${scene.comment} [DFTwork export: selective dynamics flags not preserved]`
    : scene.comment || "exported by DFTwork";
  const lines = [
    comment,
    "1.0",
    ...scene.cell.map((v) => v.map((x) => f(x, 8)).join("  ")),
    groups.map((g) => g.element).join("  "),
    groups.map((g) => g.count).join("  "),
    "Cartesian",
    ...scene.atoms.map((a) => a.position.map((x) => f(x, 8)).join("  ")),
  ];
  return lines.join("\n") + "\n";
}

// ───────────────────────────── 图表 ─────────────────────────────

/** 当前右侧激活标签页里的主图表 <svg>（recharts 的 .recharts-surface）。 */
export function activeChartSvg(): SVGSVGElement | null {
  const pane = document.querySelector(".right-pane .ant-tabs-tabpane-active");
  return pane ? (pane.querySelector("svg.recharts-surface") as SVGSVGElement | null) : null;
}

/** 把 recharts 的 svg 变成独立 .svg 文本：补背景、viewBox 与显式宽高。 */
export function serializeChartSvg(svg: SVGSVGElement): string {
  const rect = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  // 应用是深色主题，默认透明背景放进白色文档会看不清浅色文字
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  bg.setAttribute("width", String(width));
  bg.setAttribute("height", String(height));
  bg.setAttribute("fill", "#0b1220");
  clone.insertBefore(bg, clone.firstChild);
  return new XMLSerializer().serializeToString(clone);
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** svg 文本 → PNG 的 base64（2× 分辨率，供 `api.saveFile(..., "base64")` 用）。 */
export async function chartSvgToPngBase64(markup: string, scale = 2): Promise<string> {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, image.width) * scale;
  canvas.height = Math.max(1, image.height) * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建 canvas 2d 上下文");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("canvas.toBlob 返回空");
  return blobToBase64(blob);
}

// ───────────────────────────── Markdown 报告 ─────────────────────────────

export interface ReportInput {
  task: TaskSummary;
  generatedAt: string;
  convergence: ConvergenceSeries | null;
  scf: ScfSeries | null;
  forces: ForcesResponse | null;
  vibrations: VibrationReport | null;
  magnetization: MagnetizationReport | null;
  check: InputCheckReport | null;
  scene: StructureScene | null;
}

function num(value: number | null | undefined, digits = 4): string {
  return value === null || value === undefined || !Number.isFinite(value)
    ? "—"
    : value.toFixed(digits);
}

const cellEscape = (s: string): string => s.replace(/\|/g, "\\|");

/** 一个任务的一页纸总结：概况 + 结构 + 收敛 + 力 + 振动 + 磁矩 + 输入检查。 */
export function markdownReport(input: ReportInput): string {
  const { task } = input;
  const out: string[] = [];

  out.push(`# DFTwork 任务报告 — ${task.rel_path}`, "");
  out.push(`生成时间：${input.generatedAt}`, "");

  out.push("## 概况", "");
  out.push("| 字段 | 值 |", "|---|---|");
  out.push(`| 任务 | \`${task.rel_path}\` |`);
  out.push(`| 类型 | ${task.kind_label} |`);
  out.push(`| 状态 | ${task.status_label} |`);
  out.push(`| 依据 | ${cellEscape(task.reason)} |`);
  out.push(`| 输入齐全 | ${task.inputs_complete ? "是" : "否"} |`);
  if (!task.inputs_complete) out.push(`| 缺少输入 | ${task.missing_inputs.join("、")} |`);
  out.push("");

  if (input.scene) {
    const scene = input.scene;
    out.push("## 结构", "");
    out.push(`- 原子数：${scene.atoms.length}`);
    out.push(`- 来源：${scene.source_file ?? "未知"}`);
    out.push(
      `- 晶格：${scene.cell.map((v) => `(${v.map((x) => f(x, 4)).join(", ")})`).join(" ")}`,
    );
    out.push("");
  }

  if (input.convergence && input.convergence.steps.length > 0) {
    const { steps } = input.convergence;
    const first = steps[0];
    const last = steps[steps.length - 1];
    out.push("## 收敛", "");
    out.push(`- 离子步：${steps.length}${input.convergence.truncated ? "（截断）" : ""}`);
    out.push(`- 初始能量：${num(first.energy_ev)} eV`);
    out.push(`- 最终能量：${num(last.energy_ev)} eV`);
    out.push(`- 最终最大力：${num(last.max_force_ev_per_a)} eV/Å`);
    out.push(
      `- 达到精度：${
        input.convergence.reached_required_accuracy === null
          ? "未知"
          : input.convergence.reached_required_accuracy
            ? "是"
            : "否"
      }`,
    );
    out.push("");
  }

  if (input.forces && input.forces.forces.sets.length > 0) {
    const latest = input.forces.forces.sets[0];
    const worst = latest.atoms.reduce(
      (a, b) => (b.magnitude_ev_per_a > a.magnitude_ev_per_a ? b : a),
      latest.atoms[0],
    );
    out.push("## 力", "");
    out.push(`- 最新离子步：${latest.ionic_index}`);
    out.push(`- 最大力：${num(latest.max_force_ev_per_a)} eV/Å`);
    out.push(`- 受力最大原子：#${worst.index}（${num(worst.magnitude_ev_per_a)} eV/Å）`);
    out.push("");
  }

  if (input.vibrations) {
    out.push("## 振动", "");
    out.push(`- 模式数：${input.vibrations.modes.length}`);
    out.push(`- 虚频：${input.vibrations.imaginary_count}`);
    out.push("");
  }

  if (input.magnetization && input.magnetization.steps.length > 0) {
    const last = input.magnetization.steps[input.magnetization.steps.length - 1];
    out.push("## 磁矩", "");
    out.push(`- 最后一步总磁矩：${num(last.total_mu_b)} μB`);
    out.push("");
  }

  if (input.check) {
    out.push("## 输入检查", "");
    out.push(`- 总体结论：**${input.check.overall}**`, "");
    out.push("| 检查项 | 结果 | 结论 |", "|---|---|---|");
    for (const item of input.check.items) {
      out.push(`| \`${item.rule}\` | ${item.code} | ${cellEscape(item.message)} |`);
    }
    out.push("");
  }

  out.push("---", "", "由 DFTwork 生成。");
  return out.join("\n") + "\n";
}
