//! 从 OUTCAR 提取磁矩。
//!
//! 两类数据：
//!
//! 1. **总磁矩 / 球间磁矩**——每个电子步都会刷新的两行：
//!    ```text
//!     number of electron     123.4567890 magnetization      12.3456789
//!     augmentation part        9.4486309 magnetization       6.7890123
//!    ```
//! 2. **逐原子磁矩表**——只有设了 `LORBIT=11` 之类才会出现：
//!    ```text
//!     magnetization (x)
//!
//!    # of ion       s       p       d       tot
//!    ------------------------------------------
//!        1        0.000   0.000   0.000   0.000
//!        2        0.000   0.245   0.000   0.245
//!    ------------------------------------------
//!    tot          0.000   0.245   0.000   0.245
//!    ```
//!    列的个数随体系变化（有 f 电子时多一列 f），取**最后一个数**作为 `tot`。
//!
//! VASP wiki 的说法：共线自旋极化（`ISPIN=2`、无自旋轨道耦合）只输出
//! `magnetization (x)` 一张表，这张表的投影轴其实是 z 轴；非共线
//! （`LNONCOLLINEAR`）才输出 (x)/(y)/(z) 三张，对应 x/y/z 分量。
//! 所以这里把「只有 (x) 表」当作共线标量，存成 `[0, 0, m]`。

use crate::{AtomMoment, MagneticStep};
use regex::Regex;
use std::collections::BTreeMap;
use std::sync::OnceLock;

/// `number of electron  123.4567890 magnetization  12.3456789`
///
/// 第 1 个捕获组是电子数（这里用不上），第 2 个才是总磁矩。
fn total_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)number of electron\s+([-\d.]+)\s+magnetization\s+([-\d.]+)")
            .expect("总磁矩正则")
    })
}

/// `augmentation part  9.4486309 magnetization  6.7890123`
fn interstitial_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)augmentation part\s+([-\d.]+)\s+magnetization\s+([-\d.]+)")
            .expect("球间磁矩正则")
    })
}

/// 离子步结束的标志。每个离子步出现一次，用它把电子步的磁矩「结算」成一步。
fn ionic_end_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)FREE ENERGIE OF THE ION-ELECTRON SYSTEM").expect("离子步结束正则")
    })
}

/// 逐原子磁矩表的表头：`magnetization (x)` / `(y)` / `(z)`。
///
/// 捕获组是轴字母；只有 (x) 表时按共线处理（见文件头注释）。
fn table_header_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^\s*magnetization\s*\(\s*([xyz])\s*\)\s*$").expect("逐原子磁矩表头正则")
    })
}

/// 一张还没读完的逐原子磁矩表。
#[derive(Debug)]
struct TableState {
    /// 0 = x, 1 = y, 2 = z
    axis: u8,
    header_seen: bool,
    /// (0 基原子序号, tot 列)
    rows: Vec<(usize, f64)>,
}

/// 流式扫描器：喂 OUTCAR 的每一行，最后取出结果。
///
/// 为什么是状态机而不是一次性解析：单份 OUTCAR 可达几百 MB，
/// 不能整读进内存。配合 [`Fs::scan_lines`] 使用。
///
/// [`Fs::scan_lines`]: vasp_application::ports::Fs::scan_lines
#[derive(Debug, Default)]
pub struct MagnetizationScanner {
    /// 当前离子步内最后一次看到的总磁矩
    total: Option<f64>,
    /// 当前离子步内最后一次看到的球间磁矩
    interstitial: Option<f64>,
    steps: Vec<MagneticStep>,
    per_atom_seen: bool,
    /// 是否见过任何磁矩行——用于区分「ISPIN=1」和「格式不认识」
    saw_any: bool,
    /// 正在读的那张表
    table: Option<TableState>,
    /// 当前离子步内读到的 (x)/(y)/(z) 表（每个轴最近一次）
    cur_x: Option<Vec<(usize, f64)>>,
    cur_y: Option<Vec<(usize, f64)>>,
    cur_z: Option<Vec<(usize, f64)>>,
}

impl MagnetizationScanner {
    pub fn new() -> Self {
        Self::default()
    }

    /// 喂一行。返回值恒为 `true`：磁矩可能分布在整个文件里，
    /// 不能因为已经拿到几步就提前停止。
    pub fn feed(&mut self, line: &str) {
        if let Some(c) = table_header_re().captures(line) {
            let axis = match c[1].to_ascii_lowercase().as_str() {
                "x" => 0,
                "y" => 1,
                _ => 2,
            };
            self.table = Some(TableState {
                axis,
                header_seen: false,
                rows: Vec::new(),
            });
            self.per_atom_seen = true;
            return;
        }

        if self.table.is_some() {
            if self.feed_table_line(line) {
                return;
            }
            // 这一行不像表里的内容：放弃这张表，继续按常规解析
            self.table = None;
        }

        if let Some(c) = total_re().captures(line) {
            if let Ok(v) = c[2].parse::<f64>() {
                self.total = Some(v);
                self.saw_any = true;
            }
            return;
        }

        if let Some(c) = interstitial_re().captures(line) {
            if let Ok(v) = c[2].parse::<f64>() {
                self.interstitial = Some(v);
            }
            return;
        }

        if ionic_end_re().is_match(line) {
            // 一个离子步结束：把该步内最后一次的磁矩结算成一步
            if let Some(total) = self.total.take() {
                let index = self.steps.len() as u32 + 1;
                let per_atom = self.take_per_atom();
                self.steps.push(MagneticStep {
                    index,
                    total_mu_b: total,
                    interstitial_mu_b: self.interstitial.take(),
                    per_atom,
                });
            } else {
                self.interstitial = None;
                self.cur_x = None;
                self.cur_y = None;
                self.cur_z = None;
            }
        }
    }

    /// 处理逐原子磁矩表内的一行。返回 `true` 表示这一行被表消耗掉了。
    fn feed_table_line(&mut self, line: &str) -> bool {
        let trimmed = line.trim();
        let Some(state) = self.table.as_mut() else {
            return false;
        };

        if trimmed.starts_with('#') {
            // `# of ion       s       p       d       tot`
            state.header_seen = true;
            return true;
        }
        if trimmed.is_empty() || trimmed.starts_with('-') {
            return true;
        }
        if trimmed.starts_with("tot") {
            // 表收尾：`tot  0.000 ...  1.000`
            if let Some(done) = self.table.take() {
                self.store_axis(done);
            }
            return true;
        }
        if state.header_seen {
            // 数据行：`1  0.012  0.000  0.000  0.012`（有 f 列时多一个数）
            let mut it = trimmed.split_whitespace();
            let ion = it.next().and_then(|s| s.parse::<usize>().ok());
            let numbers: Vec<f64> = it.filter_map(|s| s.parse::<f64>().ok()).collect();
            if let (Some(ion), Some(&tot)) = (ion, numbers.last()) {
                state.rows.push((ion.saturating_sub(1), tot));
                return true;
            }
        }
        false
    }

    /// 把一张读完的表挂到当前离子步对应的轴上。
    fn store_axis(&mut self, done: TableState) {
        let slot = match done.axis {
            0 => &mut self.cur_x,
            1 => &mut self.cur_y,
            _ => &mut self.cur_z,
        };
        *slot = Some(done.rows);
    }

    /// 把当前离子步攒下的各轴表转成逐原子磁矩。
    ///
    /// - 只有 (x) 表 → 共线计算：VASP 把 z 轴投影标成 (x)，存成 `[0, 0, m]`；
    /// - (x)/(y)/(z) 都有 → 非共线：存成真实矢量 `[mx, my, mz]`；
    /// - 缺了 (x) 或缺了部分轴 → 就地按已有分量拼（缺的轴补 0）。
    fn take_per_atom(&mut self) -> Vec<AtomMoment> {
        let x = self.cur_x.take();
        let y = self.cur_y.take();
        let z = self.cur_z.take();

        if x.is_none() && y.is_none() && z.is_none() {
            return Vec::new();
        }

        // 只有 x 表：共线标量（见文件头）
        if y.is_none() && z.is_none() {
            return x
                .unwrap_or_default()
                .into_iter()
                .map(|(index, m)| AtomMoment {
                    index,
                    moment: [0.0, 0.0, m],
                })
                .collect();
        }

        let mut by_atom: BTreeMap<usize, [f64; 3]> = BTreeMap::new();
        for (axis, rows) in [(0usize, x), (1, y), (2, z)] {
            for (index, v) in rows.unwrap_or_default() {
                by_atom.entry(index).or_insert([0.0; 3])[axis] = v;
            }
        }
        by_atom
            .into_iter()
            .map(|(index, moment)| AtomMoment { index, moment })
            .collect()
    }

    /// 是否见过任何磁矩输出。
    pub fn saw_any(&self) -> bool {
        self.saw_any
    }

    pub fn per_atom_seen(&self) -> bool {
        self.per_atom_seen
    }

    /// 取出结果。`note` 会直接显示给用户，所以措辞要能自己解释清楚。
    pub fn finish(self) -> (Vec<MagneticStep>, bool, String) {
        let parsed = self.steps.iter().any(|s| !s.per_atom.is_empty());
        let note = if self.steps.is_empty() && !self.saw_any {
            "这份 OUTCAR 没有磁矩输出（多半是 ISPIN=1 的非自旋极化计算）".to_string()
        } else if parsed {
            "含逐原子磁矩表（已解析逐原子磁矩）".to_string()
        } else if self.per_atom_seen {
            "检测到逐原子磁矩表头，但没读到完整的数据行".to_string()
        } else {
            // 这是本机数据里最常见的情形，必须说清楚，否则用户会以为磁矩丢了
            "只有总磁矩：这份 OUTCAR 没有逐原子磁矩表（NWRITE 或 VASP 输出级别所致）。\
             要看每个原子的磁矩，需在 INCAR 里设 LORBIT=11 重算以生成 PROCAR"
                .to_string()
        };
        (self.steps, self.per_atom_seen, note)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_one_step_from_typical_block() {
        let mut s = MagnetizationScanner::new();
        s.feed(" number of electron     123.4567890 magnetization      12.3456789");
        s.feed(" augmentation part        4.5678901 magnetization       6.7890123");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        let (steps, per_atom, _note) = s.finish();
        assert_eq!(steps.len(), 1);
        assert!((steps[0].total_mu_b - 12.3456789).abs() < 1e-9);
        assert!((steps[0].interstitial_mu_b.unwrap() - 6.7890123).abs() < 1e-9);
        assert!(!per_atom);
        assert!(steps[0].per_atom.is_empty());
    }

    #[test]
    fn keeps_last_electronic_step_of_each_ionic_step() {
        let mut s = MagnetizationScanner::new();
        // 第一个离子步：两个电子步，应取后一个
        s.feed(" number of electron     123.0 magnetization      53.0");
        s.feed(" number of electron     123.0 magnetization      40.0");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        // 第二个离子步
        s.feed(" number of electron     123.0 magnetization      35.0");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        let (steps, _, _) = s.finish();
        assert_eq!(steps.len(), 2);
        assert!((steps[0].total_mu_b - 40.0).abs() < 1e-9);
        assert!((steps[1].total_mu_b - 35.0).abs() < 1e-9);
        assert_eq!(steps[1].index, 2);
    }

    #[test]
    fn reports_missing_magnetization() {
        let mut s = MagnetizationScanner::new();
        s.feed(" something unrelated");
        let (steps, per_atom, note) = s.finish();
        assert!(steps.is_empty());
        assert!(!per_atom);
        assert!(note.contains("ISPIN=1"), "note 应解释原因，实得：{note}");
    }

    #[test]
    fn detects_per_atom_table() {
        let mut s = MagnetizationScanner::new();
        s.feed(" magnetization (x)");
        s.feed(" number of electron     123.0 magnetization      30.0");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        let (_, per_atom, note) = s.finish();
        assert!(per_atom);
        assert!(note.contains("逐原子"));
    }

    #[test]
    fn negative_magnetization_is_parsed() {
        // 反铁磁体系的总磁矩可能接近 0 甚至为负
        let mut s = MagnetizationScanner::new();
        s.feed(" number of electron     100.0 magnetization      -0.031");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        let (steps, _, _) = s.finish();
        assert!((steps[0].total_mu_b + 0.031).abs() < 1e-9);
    }

    /// 共线 ISPIN=2 的真实布局：只有 (x) 表，数据存成 [0,0,mz]。
    #[test]
    fn parses_collinear_per_atom_table() {
        let mut s = MagnetizationScanner::new();
        s.feed(" magnetization (x)");
        s.feed("");
        s.feed("# of ion       s       p       d       tot");
        s.feed("--------------------------------------------------");
        s.feed("    1        0.062   0.000  -0.012   0.050");
        s.feed("    2       -0.062   0.000   0.012  -0.050");
        s.feed("--------------------------------------------------");
        s.feed("tot          0.000   0.000   0.000   0.000");
        s.feed(" number of electron     100.0 magnetization       0.0");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        let (steps, per_atom, note) = s.finish();
        assert!(per_atom);
        assert!(note.contains("逐原子"), "note: {note}");
        assert_eq!(steps.len(), 1);
        let m = &steps[0].per_atom;
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].index, 0);
        assert!((m[0].moment[2] - 0.050).abs() < 1e-12);
        assert_eq!(m[0].moment[0], 0.0);
        assert_eq!(m[0].moment[1], 0.0);
        assert_eq!(m[1].index, 1);
        assert!((m[1].moment[2] + 0.050).abs() < 1e-12);
    }

    /// 非共线：三张表拼成 [mx, my, mz]。
    #[test]
    fn parses_noncollinear_xyz_tables() {
        let mut s = MagnetizationScanner::new();
        for (axis, vals) in [
            ("x", [0.1_f64, -0.2]),
            ("y", [0.3, 0.4]),
            ("z", [0.5, -0.6]),
        ] {
            s.feed(&format!(" magnetization ({axis})"));
            s.feed("");
            s.feed("# of ion       s       p       d       tot");
            s.feed("-------------------------------------------");
            s.feed(&format!("    1       {}", vals[0]));
            s.feed(&format!("    2       {}", vals[1]));
            s.feed("-------------------------------------------");
            s.feed("tot           0.0");
        }
        s.feed(" number of electron     100.0 magnetization       0.0");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        let (steps, _, _) = s.finish();
        assert_eq!(steps.len(), 1);
        let m = &steps[0].per_atom;
        assert_eq!(m.len(), 2);
        assert!((m[0].moment[0] - 0.1).abs() < 1e-12);
        assert!((m[0].moment[1] - 0.3).abs() < 1e-12);
        assert!((m[0].moment[2] - 0.5).abs() < 1e-12);
        assert!((m[1].moment[0] + 0.2).abs() < 1e-12);
        assert!((m[1].moment[1] - 0.4).abs() < 1e-12);
        assert!((m[1].moment[2] + 0.6).abs() < 1e-12);
    }

    /// 有 f 电子时表头多一列 f，取最后一个数当 tot。
    #[test]
    fn per_atom_table_with_f_column() {
        let mut s = MagnetizationScanner::new();
        s.feed(" magnetization (x)");
        s.feed("# of ion       s       p       d       f       tot");
        s.feed("----------------------------------------------------------");
        s.feed("    1        0.001   0.002   0.003   0.004   0.010");
        s.feed("----------------------------------------------------------");
        s.feed("tot          0.001   0.002   0.003   0.004   0.010");
        s.feed(" number of electron     50.0 magnetization       0.5");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        let (steps, _, _) = s.finish();
        assert_eq!(steps[0].per_atom.len(), 1);
        assert!((steps[0].per_atom[0].moment[2] - 0.010).abs() < 1e-12);
    }

    /// 每个离子步各自结算自己的逐原子表，不串步。
    #[test]
    fn per_atom_tables_settle_per_ionic_step() {
        let mut s = MagnetizationScanner::new();
        let block = |s: &mut MagnetizationScanner, v: f64| {
            s.feed(" magnetization (x)");
            s.feed("# of ion       s       p       d       tot");
            s.feed("-------------------------------------------");
            s.feed(&format!("    1       {v}"));
            s.feed("-------------------------------------------");
            s.feed("tot           0.0");
        };
        block(&mut s, 1.5);
        s.feed(" number of electron     100.0 magnetization       1.5");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        block(&mut s, 1.2);
        s.feed(" number of electron     100.0 magnetization       1.2");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        let (steps, _, _) = s.finish();
        assert_eq!(steps.len(), 2);
        assert!((steps[0].per_atom[0].moment[2] - 1.5).abs() < 1e-12);
        assert!((steps[1].per_atom[0].moment[2] - 1.2).abs() < 1e-12);
    }

    /// 表读到一半被别的输出打断：不应吞掉后面的总磁矩行。
    #[test]
    fn interrupted_table_does_not_swallow_following_lines() {
        let mut s = MagnetizationScanner::new();
        s.feed(" magnetization (x)");
        s.feed("# of ion       s       p       d       tot");
        s.feed("    1   0.1");
        s.feed(" number of electron     100.0 magnetization       7.5");
        s.feed("  FREE ENERGIE OF THE ION-ELECTRON SYSTEM (eV)");
        let (steps, _, _) = s.finish();
        assert_eq!(steps.len(), 1);
        assert!((steps[0].total_mu_b - 7.5).abs() < 1e-9);
    }
}
