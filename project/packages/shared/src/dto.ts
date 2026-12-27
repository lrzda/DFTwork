/**
 * 与 Rust 端 DTO 一一对应的类型。
 *
 * 改这里必须同步改 `crates/vasp-application/src/dto/mod.rs`，
 * 否则 `pnpm typecheck` 过、运行时字段却是 undefined。
 * 字段只增不改；未知字段前端一律忽略（`schema_version` 守门）。
 */

export const SCHEMA_VERSION = 1 as const;

export type TaskStatusCode =
  | "NO_OUTPUT_EVIDENCE"
  | "TASK_COMPLETED"
  | "ERROR_DETECTED"
  | "RUNNING"
  | "UNKNOWN";

export interface StatusEvidence {
  file: string;
  line: number | null;
  excerpt: string;
}

/** 输入一致性检查的结论等级（与 Rust 的 InputCheckCode 对齐）。 */
export type InputCheckCode =
  | "NOT_REQUESTED"
  | "NOT_CHECKED"
  | "PASS"
  | "WARN"
  | "FAIL";

export interface InputCheck {
  /** 检查项名，如 `POSCAR_POTCAR_ORDER`、`SELECTIVE_DYNAMICS`、`PROFILE_RULES`。 */
  rule: string;
  code: InputCheckCode;
  message: string;
  evidence: StatusEvidence[];
}

/**
 * 一个任务的输入检查汇总。
 *
 * 注意 `overall` 是各 item 的最坏值（NOT_REQUESTED < PASS < NOT_CHECKED < WARN < FAIL），
 * 不是「总分」——逐项保留的原因就是「3 项通过 1 项警告」比「总体：警告」有用。
 */
export interface InputCheckReport {
  rel_path: string;
  overall: InputCheckCode;
  items: InputCheck[];
}

export interface InputPresence {
  poscar: boolean;
  incar: boolean;
  kpoints: boolean;
  potcar: boolean;
}

export interface OutputPresence {
  outcar: boolean;
  oszicar: boolean;
  vasprun: boolean;
  contcar: boolean;
  xdatcar: boolean;
}

export interface TaskSummary {
  rel_path: string;
  status: TaskStatusCode;
  /** 中文状态文案。由后端给，前端不要自己判断状态拼文案。 */
  status_label: string;
  /** 计算类型码，由 INCAR 的 IBRION/NSW/IMAGES 推断。 */
  kind: TaskKindCode;
  kind_label: string;
  reason: string;
  evidence: StatusEvidence[];
  inputs: InputPresence;
  inputs_complete: boolean;
  missing_inputs: string[];
  outputs: OutputPresence;
  observed_at: string | null;
}

export type TaskKindCode =
  | "RELAXATION"
  | "STATIC_SCF"
  | "NEB"
  | "FREQUENCY"
  | "AIMD"
  | "UNKNOWN";

export interface ScanReport {
  root: string;
  dirs_scanned: number;
  tasks: TaskSummary[];
  /** 只有输入、没有输出的目录，首版单独列出。 */
  pending_dirs: string[];
  elapsed_ms: number;
  schema_version: number;
}

export interface IonicStep {
  index: number;
  energy_ev: number | null;
  max_force_ev_per_a: number | null;
}

export interface ConvergenceSeries {
  steps: IonicStep[];
  reached_required_accuracy: boolean | null;
  source: string;
  truncated: boolean;
}

// ───────────────────────── 属性查询：SCF / 力 / 应力 / 振动 / 磁矩 ─────────────────────────

/** 一个 SCF（电子步）迭代。来自 OSZICAR 的 `DAV:` / `RMM:` 行。 */
export interface ScfStep {
  index: number;
  /** `DAV`（分块 Davidson）或 `RMM`（残差最小化）。 */
  algorithm: string;
  energy_ev: number;
  delta_e_ev: number | null;
  delta_eps_ev: number | null;
  ncg: number | null;
  rms: number | null;
  /** 带预条件的残差，只有部分行有。 */
  rms_c: number | null;
}

/** 一个离子步内部的 SCF 序列。 */
export interface ScfBlock {
  ionic_index: number;
  steps: ScfStep[];
}

export interface ScfSeries {
  /** 最多保留最近 20 个离子步。 */
  blocks: ScfBlock[];
  /** 为 true 表示只保留了尾部。 */
  truncated: boolean;
  total_blocks: number;
}

/** 单个原子的受力。 */
export interface AtomForce {
  index: number;
  position: Vec3;
  /** 力矢量（eV/Å）。 */
  force: Vec3;
  magnitude_ev_per_a: number;
}

export interface ForceSet {
  ionic_index: number;
  atoms: AtomForce[];
  max_force_ev_per_a: number;
}

export interface ForceReport {
  /** 按离子步倒序，最新的一步在最前面。 */
  sets: ForceSet[];
  truncated: boolean;
  total_sets: number;
}

export interface StressSet {
  ionic_index: number;
  /** XX YY ZZ XY YZ ZX，单位 kB（1 kB = 0.1 GPa）。 */
  components_kb: number[];
  /** (XX+YY+ZZ)/3，正值为压应力。 */
  pressure_kb: number;
}

export interface StressReport {
  sets: StressSet[];
  truncated: boolean;
  total_sets: number;
}

/** 一个振动模式。虚频的 `frequency_thz` 与 `frequency_cm1` 都是负值。 */
export interface VibrationalMode {
  index: number;
  frequency_thz: number;
  is_imaginary: boolean;
  frequency_cm1: number;
  energy_mev: number;
}

export interface HessianMatrix {
  /** 自由度数目（= 3 × 原子数）。 */
  n_dof: number;
  /** 行主序，长度 n_dof × n_dof，单位 eV/Å²。 */
  data: number[];
}

export interface VibrationReport {
  /** 保持 OUTCAR 原始顺序：实频降序 + 虚频升序。 */
  modes: VibrationalMode[];
  imaginary_count: number;
  hessian: HessianMatrix | null;
  note: string;
}

/** 一个原子在某个离子步的磁矩（μB）。 */
export interface AtomMoment {
  index: number;
  /**
   * 磁矩矢量（μB）。
   *
   * 共线 ISPIN=2（只有 `magnetization (x)` 表）时是 `[0, 0, mz]`——
   * VASP 把 z 轴投影的表头写成 (x)；非共线（x/y/z 三张表）是真实矢量。
   */
  moment: [number, number, number];
}

/** 一个离子步的总磁矩。 */
export interface MagneticStep {
  index: number;
  total_mu_b: number;
  interstitial_mu_b: number | null;
  /** 逐原子磁矩（μB）。空数组 = 这一步没有逐原子表。 */
  per_atom: AtomMoment[];
}

export interface MagnetizationReport {
  steps: MagneticStep[];
  /** 是否找到了逐原子磁矩表（`magnetization (x)` 块）。 */
  per_atom_available: boolean;
  note: string;
}

export interface InputDiff {
  key: string;
  /** 与 tasks 一一对应，null 表示该任务没写这一项。 */
  values: (string | null)[];
}

export interface CompareReport {
  tasks: string[];
  /** 只列取值不完全相同的参数。 */
  input_diff: InputDiff[];
  /** 完全一致的参数个数。 */
  same_count: number;
  series: ConvergenceSeries[];
}

// ───────────────────────── 构建与放行 ─────────────────────────

export type WriteAction = "create" | "overwrite" | "skip";

export interface BuildItem {
  rel_path: string;
  /** 将写入的完整内容。 */
  content: string;
  action: WriteAction;
  /** 为什么这样改，显示在 diff 面板上。 */
  reason: string;
  /** 覆盖前的原内容，用于 diff 与写入前像校验；新建项为 null。 */
  previous_content: string | null;
}

export interface BuildPlan {
  root: string;
  items: BuildItem[];
  plan_hash: string;
  created_at: string;
}

export interface RestoreEntry {
  rel_path: string;
  /** 有的还原这个 blob；null 表示原本不存在，回滚时删除。 */
  blob: string | null;
  /** apply 后内容的 SHA-256；回滚据此拒绝覆盖后续修改。 */
  applied_hash: string | null;
}

export interface BuildReceipt {
  root: string;
  plan_hash: string;
  written: string[];
  skipped: string[];
  backup_dir: string | null;
  restores: RestoreEntry[];
  finished_at: string;
}

export interface RollbackReport {
  restored: string[];
  removed: string[];
  finished_at: string;
}

export interface ReceiptRecord {
  receipt: BuildReceipt;
  rolled_back: boolean;
  rollback_error: string | null;
}

export interface RecoveryNotice {
  plan_hash: string;
  backup_dir: string;
  committed: boolean;
}

export interface BuildState {
  pending: BuildPlan | null;
  receipts: ReceiptRecord[];
  recovery: RecoveryNotice | null;
  backup_bytes: number;
}

export interface RecoveryReport {
  plan_hash: string;
  outcome: "committed" | "rolled_back";
  restored: string[];
  removed: string[];
  finished_at: string;
}

export interface RetentionReport {
  removed_batches: number;
  freed_bytes: number;
  backup_bytes: number;
}

// ───────────────────────── AI 分析 ─────────────────────────

export interface TokenUsage {
  input: number;
  output: number;
  total: number;
  cache_read: number;
  cache_write: number;
}

export interface ToolCall {
  name: string;
  summary: string;
  is_error: boolean;
}

// ───────────────────────── 结构轨迹 ─────────────────────────

export interface TrajectoryFrame {
  /** 文件里的帧号，从 1 开始。 */
  index: number;
  /** 笛卡尔坐标（Å），与 `elements` 展开后的顺序一致。 */
  positions: Vec3[];
}

export interface TrajectoryReport {
  source_file: string;
  comment: string;
  elements: string[];
  counts: number[];
  /** 晶格矢量（Å）。整条轨迹共用一套（变胞 MD 暂不支持）。 */
  cell: number[][];
  frames: TrajectoryFrame[];
  /** 降采样前的真实帧数。 */
  total_frames: number;
  sampled: boolean;
  note: string;
}

export interface AnalysisReport {
  session_id: string;
  /** Hermes 自己报告的退出码。**不是进程退出码**。 */
  exit_code: number;
  text: string;
  tokens: TokenUsage;
  duration_ms: number;
  event_lines: number;
  tool_calls: ToolCall[];
  timed_out: boolean;
}

export type Vec3 = [number, number, number];

export interface Atom {
  element: string;
  /** 笛卡尔坐标（Å）。 */
  position: Vec3;
  species_index: number;
}

export interface Bond {
  a: number;
  b: number;
}

export interface StructureScene {
  cell: [Vec3, Vec3, Vec3];
  atoms: Atom[];
  /**
   * 化学键。首版恒为空数组——成键算法待与 reference 对拍，
   * 渲染器必须能降级为「只画原子」。
   */
  bonds: Bond[];
  comment: string;
  selective_dynamics: boolean;
  scale: number;
  /** 数据来自哪个文件（POSCAR / CONTCAR），由内核填入。 */
  source_file: string | null;
}

export interface HermesCapability {
  found: boolean;
  bin: string | null;
  version: string | null;
  supports_stream_json: boolean;
  reason: string | null;
}

export interface VersionInfo {
  name: string;
  version: string;
  schema_version: number;
}
