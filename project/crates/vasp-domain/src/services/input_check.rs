//! VASP 输入一致性检查 —— `validate_inputs` 的实现。
//!
//! 移植自 `reference/VASPFlow/input-checker.js`（365 行），输出改用 Rust 侧的
//! [`InputCheckReport`] / [`InputCheck`] 结构。
//!
//! **只回答「输入文件之间是否自相一致」**，不回答「能不能直接提交」——
//! 后者涉及集群队列、机时与科学合理性，软件不掌握。
//!
//! 与上游的差异：上游把 check 结果拼成 `code/label/profileId/...` 的单对象，
//! 这里按逐项 `InputCheck` 输出（与 `InputCheckReport` 的既定形状一致）。

use crate::{Incar, InputCheck, InputCheckCode, InputCheckReport, StatusEvidence};

/// 检查规则 profile —— 与 `reference/VASPFlow/input-checker.js` 的
/// `INPUT_CHECK_PROFILES` 对齐。
pub const INPUT_CHECK_PROFILE_IDS: [&str; 6] = [
    "basic-inputs",
    "static-scf",
    "structure-optimization",
    "frequency-zpe",
    "aimd",
    "neb",
];

pub fn is_known_profile(profile: &str) -> bool {
    INPUT_CHECK_PROFILE_IDS.iter().any(|p| *p == profile)
}

/// 校验一个任务目录的输入文件。
///
/// * `rel_path` —— 报告里标记的任务路径（相对项目根）。
/// * `profile` —— 检查规则 ID；空串表示未指定，未知 ID 表示规则不存在。
/// * `files` —— 已成功读到的文件内容，`(文件名, 内容)`。
///
/// 文件缺失不返回 `Err`：它本身就是一种检查结论（`Fail`）。
pub fn validate_inputs(rel_path: &str, profile: &str, files: &[(&str, String)]) -> InputCheckReport {
    let profile = profile.trim();

    // 与上游一致：没有用户选定 profile 时，扫描器不能暗示「目录可以提交」。
    if profile.is_empty() {
        return InputCheckReport::from_items(
            rel_path,
            vec![InputCheck::new(
                "PROFILE",
                InputCheckCode::NotRequested,
                "未指定检查规则：需要先选择任务类型 profile",
            )],
        );
    }
    if !is_known_profile(profile) {
        return InputCheckReport::from_items(
            rel_path,
            vec![InputCheck::new(
                "PROFILE",
                InputCheckCode::NotChecked,
                format!("未知的检查规则 ID：{profile}"),
            )],
        );
    }

    let mut items = Vec::new();

    items.push(check_poscar_potcar(
        find_file(files, "POSCAR"),
        find_file(files, "POTCAR"),
    ));
    items.push(check_selective_dynamics(find_file(files, "POSCAR")));

    let incar_text = find_file(files, "INCAR");
    let incar = incar_text.map(Incar::parse);
    items.push(match &incar {
        Some(i) if !i.is_empty() => InputCheck::new(
            "INCAR_PRESENT",
            InputCheckCode::Pass,
            format!("INCAR 可解析，{} 个参数", i.entries().count()),
        ),
        Some(_) => InputCheck::new(
            "INCAR_PRESENT",
            InputCheckCode::Warn,
            "INCAR 存在，但没有可解析的 KEY = VALUE",
        ),
        None => InputCheck::new("INCAR_PRESENT", InputCheckCode::Fail, "未找到 INCAR"),
    });

    items.push(check_kpoints(find_file(files, "KPOINTS")));
    items.push(check_profile(profile, incar.as_ref()));

    // 语义级规则（上游 input-checker 没有）：检查「参数取值本身是否合理」，
    // 而不仅是「文件之间齐不齐」。
    items.extend(check_semantic_rules(incar.as_ref(), files));

    InputCheckReport::from_items(rel_path, items)
}

fn find_file<'a>(files: &'a [(&str, String)], name: &str) -> Option<&'a str> {
    files
        .iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(name))
        .map(|(_, c)| c.as_str())
}

/// 按 `parse_poscar` 的口径切行（去空行）。
fn poscar_lines(text: &str) -> Vec<&str> {
    text.lines()
        .map(|l| l.trim_end_matches(['\r', '\n']))
        .filter(|l| !l.trim().is_empty())
        .collect()
}

fn parse_counts(tokens: &[&str]) -> Option<Vec<usize>> {
    if tokens.is_empty() {
        return None;
    }
    tokens.iter().map(|t| t.parse::<usize>().ok()).collect()
}

/// POSCAR 第 6 行的元素序列（VASP5 格式）。VASP4 没有元素行 → `None`。
fn poscar_species(text: &str) -> Option<Vec<String>> {
    let lines = poscar_lines(text);
    if lines.len() < 7 {
        return None;
    }
    let row: Vec<&str> = lines[5].split_whitespace().collect();
    if row.is_empty() || row.iter().all(|t| t.parse::<usize>().is_ok()) {
        return None;
    }
    Some(row.iter().map(|s| s.to_string()).collect())
}

/// 从 POTCAR 里抽 `TITEL = PAW_PBE Fe 01Jan2000` 的元素，最多 `expected` 个。
fn potcar_species(text: &str, expected: usize) -> Option<Vec<String>> {
    let mut out = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with("TITEL") {
            continue;
        }
        let Some((_, rhs)) = trimmed.split_once('=') else {
            continue;
        };
        let toks: Vec<&str> = rhs.split_whitespace().collect();
        if toks.len() < 2 {
            continue;
        }
        let symbol = toks[1].split('_').next().unwrap_or("");
        if symbol.is_empty() {
            continue;
        }
        out.push(symbol.to_string());
        if out.len() >= expected {
            break;
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn check_poscar_potcar(poscar: Option<&str>, potcar: Option<&str>) -> InputCheck {
    let Some(poscar) = poscar else {
        return InputCheck::new("POSCAR_POTCAR_ORDER", InputCheckCode::Fail, "未找到 POSCAR");
    };
    let Some(potcar) = potcar else {
        return InputCheck::new("POSCAR_POTCAR_ORDER", InputCheckCode::Fail, "未找到 POTCAR");
    };

    let Some(elements) = poscar_species(poscar) else {
        return InputCheck::new(
            "POSCAR_POTCAR_ORDER",
            InputCheckCode::Fail,
            "无法解析 POSCAR 的元素与原子数（VASP4 无元素行，或第 6 行不是元素）",
        );
    };
    let Some(pot) = potcar_species(potcar, elements.len()) else {
        return InputCheck::new(
            "POSCAR_POTCAR_ORDER",
            InputCheckCode::Fail,
            "POTCAR 中未找到 TITEL 元素信息",
        );
    };

    if elements == pot {
        InputCheck::new(
            "POSCAR_POTCAR_ORDER",
            InputCheckCode::Pass,
            format!("POSCAR 与 POTCAR 的元素顺序一致：{}", elements.join(" → ")),
        )
    } else {
        let mut item = InputCheck::new(
            "POSCAR_POTCAR_ORDER",
            InputCheckCode::Fail,
            format!(
                "POSCAR 与 POTCAR 的元素顺序不一致（POSCAR：{}；POTCAR：{}）",
                elements.join(" → "),
                pot.join(" → ")
            ),
        );
        item.evidence
            .push(StatusEvidence::new("POSCAR", Some(6), elements.join(" ")));
        item.evidence
            .push(StatusEvidence::new("POTCAR", None, pot.join(" ")));
        item
    }
}

fn check_selective_dynamics(poscar: Option<&str>) -> InputCheck {
    let Some(text) = poscar else {
        return InputCheck::new("SELECTIVE_DYNAMICS", InputCheckCode::Fail, "未找到 POSCAR");
    };

    let lines = poscar_lines(text);
    if lines.len() < 8 {
        return InputCheck::new(
            "SELECTIVE_DYNAMICS",
            InputCheckCode::Fail,
            "POSCAR 行数不足，无法解析坐标",
        );
    }

    // 与 parse_poscar 相同的头部偏移：第 6 行（下标 5）可能是 VASP4 的 counts。
    let row5: Vec<&str> = lines[5].split_whitespace().collect();
    let vasp4 = !row5.is_empty() && row5.iter().all(|t| t.parse::<usize>().is_ok());
    let (counts, cursor) = if vasp4 {
        match parse_counts(&row5) {
            Some(c) => (c, 6usize),
            None => {
                return InputCheck::new(
                    "SELECTIVE_DYNAMICS",
                    InputCheckCode::Fail,
                    "POSCAR 原子数无法解析",
                )
            }
        }
    } else {
        let row6: Vec<&str> = lines[6].split_whitespace().collect();
        match parse_counts(&row6) {
            Some(c) => (c, 7usize),
            None => {
                return InputCheck::new(
                    "SELECTIVE_DYNAMICS",
                    InputCheckCode::Fail,
                    "POSCAR 原子数无法解析",
                )
            }
        }
    };

    let expected: usize = counts.iter().sum();

    let mut idx = cursor;
    let mut has_sd = false;
    if lines
        .get(idx)
        .map(|l| l.trim_start().starts_with(['S', 's']))
        .unwrap_or(false)
    {
        has_sd = true;
        idx += 1;
    }
    idx += 1; // 坐标模式行（Direct / Cartesian）

    let mut seen = 0usize;
    let mut no_flag = 0usize;
    for line in lines.iter().skip(idx).take(expected) {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 3 {
            break;
        }
        seen += 1;
        if has_sd && parts.len() < 6 {
            no_flag += 1;
        }
    }

    if seen < expected {
        return InputCheck::new(
            "SELECTIVE_DYNAMICS",
            InputCheckCode::Fail,
            format!("原子数不符：声明 {expected}，只解析到 {seen} 个坐标"),
        );
    }
    if has_sd && no_flag > 0 {
        return InputCheck::new(
            "SELECTIVE_DYNAMICS",
            InputCheckCode::Fail,
            format!("已启用 Selective dynamics，但有 {no_flag} 个原子的 F/T 标记不完整"),
        );
    }
    if has_sd {
        InputCheck::new(
            "SELECTIVE_DYNAMICS",
            InputCheckCode::Pass,
            format!("Selective dynamics 已启用，{expected} 个原子的 F/T 标记完整"),
        )
    } else {
        InputCheck::new(
            "SELECTIVE_DYNAMICS",
            InputCheckCode::Pass,
            "未启用 Selective dynamics（全部原子自由）",
        )
    }
}

fn check_kpoints(kpoints: Option<&str>) -> InputCheck {
    let Some(text) = kpoints else {
        return InputCheck::new("KPOINTS_GRID", InputCheckCode::Fail, "未找到 KPOINTS");
    };
    let mut grid: Option<String> = None;
    for line in text.lines().skip(3) {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() == 3 && parts.iter().all(|p| p.parse::<u32>().is_ok()) {
            grid = Some(format!("{}x{}x{}", parts[0], parts[1], parts[2]));
            break;
        }
    }
    let gamma = text.contains("Gamma");
    match grid {
        Some(g) => InputCheck::new(
            "KPOINTS_GRID",
            InputCheckCode::Pass,
            if gamma {
                format!("KPOINTS 网格 {g}（Gamma 中心）")
            } else {
                format!("KPOINTS 网格 {g}")
            },
        ),
        None => InputCheck::new(
            "KPOINTS_GRID",
            InputCheckCode::Warn,
            "无法从 KPOINTS 中解析网格（可能是 line-mode）",
        ),
    }
}

/// 语义级规则：检查 INCAR 取值本身是否合理、是否与目录内容配套。
///
/// 这些规则上游 `input-checker.js` 没有——它只做「有没有 / 一致不一致」。
/// 每条规则都对应一种「按了运行键却白算机时」的常见事故。
fn check_semantic_rules(incar: Option<&Incar>, files: &[(&str, String)]) -> Vec<InputCheck> {
    let Some(incar) = incar else {
        return Vec::new();
    };
    let mut out = Vec::new();

    let ibrion = incar.int("IBRION");
    let nsw = incar.int("NSW").unwrap_or(0);

    // ISPIN=2 但没给 MAGMOM：VASP 默认把每个原子初始磁矩设成 1，
    // 对磁性体系来说通常不是你要的。
    if incar.int("ISPIN") == Some(2) && incar.raw("MAGMOM").is_none() {
        out.push(InputCheck::new(
            "INCAR_ISPIN_MAGMOM",
            InputCheckCode::Warn,
            "ISPIN=2 但没有设置 MAGMOM：VASP 会把所有原子的初始磁矩设为 1",
        ));
    }

    // ICHARG=11 需要读 CHGCAR，目录里没有就会直接报错退出。
    if incar.int("ICHARG") == Some(11) && find_file(files, "CHGCAR").is_none() {
        out.push(InputCheck::new(
            "INCAR_ICHARG_CHGCAR",
            InputCheckCode::Fail,
            "ICHARG=11 需要读取 CHGCAR，但目录里没有 CHGCAR",
        ));
    }

    // IBRION=1/2/3 做离子弛豫，NSW=0 意味着一步都不会走。
    if let Some(ib) = ibrion {
        if (1..=3).contains(&ib) && nsw == 0 {
            out.push(InputCheck::new(
                "INCAR_IBRION_NSW",
                InputCheckCode::Fail,
                format!("IBRION={ib} 是离子弛豫，但 NSW=0：一步都不会优化"),
            ));
        }
    }

    // ISIF=3 改晶胞，必须配合离子弛豫（IBRION=-1 是单点）。
    if incar.int("ISIF") == Some(3) && ibrion == Some(-1) {
        out.push(InputCheck::new(
            "INCAR_ISIF_IBRION",
            InputCheckCode::Fail,
            "ISIF=3（优化晶胞）与 IBRION=-1（单点）冲突：不会做任何弛豫",
        ));
    }

    // ENCUT 低于 POTCAR 的 ENMAX → 截断能不足（VASP 不报错，但结果不可靠）。
    if let (Some(encut), Some(enmax)) = (
        incar.float("ENCUT"),
        find_file(files, "POTCAR").and_then(potcar_enmax),
    ) {
        if encut < enmax {
            out.push(InputCheck::new(
                "INCAR_ENCUT_ENMAX",
                InputCheckCode::Warn,
                format!("ENCUT={encut} 低于 POTCAR 的 ENMAX={enmax}：截断能不足"),
            ));
        }
    }

    // EDIFFG 正数 = 能量判据，负数 = 力判据。写成正数往往是想设力判据。
    if let Some(ediffg) = incar.float("EDIFFG") {
        if ediffg > 0.0 {
            out.push(InputCheck::new(
                "INCAR_EDIFFG_SIGN",
                InputCheckCode::Warn,
                format!(
                    "EDIFFG={ediffg} 为正：正数是能量判据（eV），力判据要写负数（如 -0.03）"
                ),
            ));
        }
    }

    out
}

/// 取 POTCAR 里各元素段 ENMAX 的最大值。
fn potcar_enmax(text: &str) -> Option<f64> {
    let mut max: Option<f64> = None;
    for line in text.lines() {
        let t = line.trim();
        if !t.starts_with("ENMAX") {
            continue;
        }
        let Some((_, rhs)) = t.split_once('=') else {
            continue;
        };
        let Some(tok) = rhs
            .split(|c: char| c == ';' || c.is_whitespace())
            .find(|s| !s.is_empty())
        else {
            continue;
        };
        if let Ok(v) = tok.parse::<f64>() {
            max = Some(max.map_or(v, |m| m.max(v)));
        }
    }
    max
}

fn check_profile(profile: &str, incar: Option<&Incar>) -> InputCheck {
    let Some(incar) = incar else {
        return InputCheck::new(
            "PROFILE_RULES",
            InputCheckCode::Fail,
            "未找到 INCAR，无法按 profile 规则检查",
        );
    };

    let ibrion = incar.int("IBRION");
    let nsw = incar.int("NSW").unwrap_or(0);
    let mut problems: Vec<String> = Vec::new();

    match profile {
        "static-scf" => {
            if incar.int("NSW") != Some(0) {
                problems.push(format!(
                    "静态 SCF 规则要求 NSW=0，当前为 {}",
                    incar
                        .int("NSW")
                        .map(|v| v.to_string())
                        .unwrap_or_else(|| "未设置（VASP 默认 0）".to_string())
                ));
            }
        }
        "structure-optimization" => {
            if !matches!(ibrion, Some(1 | 2 | 3)) || nsw <= 0 {
                problems.push("结构优化规则要求 IBRION=1/2/3 且 NSW>0".to_string());
            }
        }
        "frequency-zpe" => {
            if !matches!(ibrion, Some(5 | 6 | 7 | 8)) {
                problems.push("频率 / ZPE 规则要求 IBRION=5/6/7/8".to_string());
            }
        }
        "aimd" => {
            if !(ibrion == Some(0) && nsw > 0) {
                problems.push("AIMD 规则要求 IBRION=0 且 NSW>0".to_string());
            }
        }
        "neb" => {
            if incar.int("IMAGES").unwrap_or(0) <= 0 {
                problems.push("NEB 规则要求 IMAGES 为正整数".to_string());
            }
        }
        // basic-inputs：没有额外规则，只做上面的基础检查。
        _ => {}
    }

    if problems.is_empty() {
        InputCheck::new(
            "PROFILE_RULES",
            InputCheckCode::Pass,
            format!("通过 {profile} 规则检查"),
        )
    } else {
        InputCheck::new(
            "PROFILE_RULES",
            InputCheckCode::Fail,
            problems.join("；"),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse_poscar; // 交叉确认用

    const POSCAR_OK: &str = "\
Si O
1.0
   5.43 0.0 0.0
   0.0 5.43 0.0
   0.0 0.0 5.43
Si O
1 1
Direct
0.0 0.0 0.0
0.25 0.25 0.25
";

    const POTCAR_OK: &str = "\
PAW_PBE Si 01Jan2000
   TITEL  = PAW_PBE Si 01Jan2000
PAW_PBE O 01Jan2000
   TITEL  = PAW_PBE O 01Jan2000
";

    const POTCAR_SWAPPED: &str = "\
PAW_PBE O 01Jan2000
   TITEL  = PAW_PBE O 01Jan2000
PAW_PBE Si 01Jan2000
   TITEL  = PAW_PBE Si 01Jan2000
";

    const INCAR_SCF: &str = "ENCUT = 520\nNSW = 0\nIBRION = -1\nISMEAR = 0\n";

    const KPOINTS_OK: &str = "\
K-Points
0
Gamma
2 2 2
0 0 0
";

    fn file<'a>(name: &'a str, content: &'a str) -> (&'a str, String) {
        (name, content.to_string())
    }

    #[test]
    fn empty_profile_is_not_requested() {
        let report = validate_inputs("a", "", &[]);
        assert_eq!(report.overall, InputCheckCode::NotRequested);
        assert_eq!(report.items.len(), 1);
        assert_eq!(report.items[0].rule, "PROFILE");
    }

    #[test]
    fn unknown_profile_is_not_checked() {
        let report = validate_inputs("a", "no-such-profile", &[]);
        assert_eq!(report.overall, InputCheckCode::NotChecked);
    }

    #[test]
    fn matching_order_passes() {
        let files = [
            file("POSCAR", POSCAR_OK),
            file("POTCAR", POTCAR_OK),
            file("INCAR", INCAR_SCF),
            file("KPOINTS", KPOINTS_OK),
        ];
        let report = validate_inputs("a", "basic-inputs", &files);
        assert_eq!(report.overall, InputCheckCode::Pass, "{:?}", report.items);
    }

    #[test]
    fn mismatched_order_fails() {
        let files = [
            file("POSCAR", POSCAR_OK),
            file("POTCAR", POTCAR_SWAPPED),
            file("INCAR", INCAR_SCF),
            file("KPOINTS", KPOINTS_OK),
        ];
        let report = validate_inputs("a", "basic-inputs", &files);
        assert_eq!(report.overall, InputCheckCode::Fail);
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "POSCAR_POTCAR_ORDER")
            .unwrap();
        assert!(item.message.contains("不一致"));
        assert_eq!(item.evidence.len(), 2);
    }

    #[test]
    fn missing_potcar_fails() {
        let report = validate_inputs("a", "basic-inputs", &[file("POSCAR", POSCAR_OK)]);
        assert_eq!(report.overall, InputCheckCode::Fail);
    }

    #[test]
    fn sd_flag_missing_fails() {
        let poscar = "\
Si O
1.0
   5.43 0.0 0.0
   0.0 5.43 0.0
   0.0 0.0 5.43
Si O
1 1
Selective dynamics
Direct
0.0 0.0 0.0 T T T
0.25 0.25 0.25
";
        let report = validate_inputs(
            "a",
            "basic-inputs",
            &[
                file("POSCAR", poscar),
                file("POTCAR", POTCAR_OK),
                file("INCAR", INCAR_SCF),
                file("KPOINTS", KPOINTS_OK),
            ],
        );
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "SELECTIVE_DYNAMICS")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Fail);
        assert!(item.message.contains("F/T 标记不完整"));
    }

    #[test]
    fn static_scf_requires_nsw_zero() {
        let relax = "IBRION = 2\nNSW = 100\n";
        let report = validate_inputs(
            "a",
            "static-scf",
            &[
                file("POSCAR", POSCAR_OK),
                file("POTCAR", POTCAR_OK),
                file("INCAR", relax),
                file("KPOINTS", KPOINTS_OK),
            ],
        );
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "PROFILE_RULES")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Fail);
    }

    #[test]
    fn relax_profile_requires_ibrion_and_nsw() {
        let report = validate_inputs(
            "a",
            "structure-optimization",
            &[
                file("POSCAR", POSCAR_OK),
                file("POTCAR", POTCAR_OK),
                file("INCAR", "IBRION = 2\nNSW = 100\n"),
                file("KPOINTS", KPOINTS_OK),
            ],
        );
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "PROFILE_RULES")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Pass);

        let report = validate_inputs(
            "a",
            "structure-optimization",
            &[
                file("POSCAR", POSCAR_OK),
                file("POTCAR", POTCAR_OK),
                file("INCAR", INCAR_SCF),
                file("KPOINTS", KPOINTS_OK),
            ],
        );
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "PROFILE_RULES")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Fail);
    }

    #[test]
    fn frequency_profile_accepts_ibrion_8() {
        let report = validate_inputs(
            "a",
            "frequency-zpe",
            &[
                file("POSCAR", POSCAR_OK),
                file("POTCAR", POTCAR_OK),
                file("INCAR", "IBRION = 8\n"),
                file("KPOINTS", KPOINTS_OK),
            ],
        );
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "PROFILE_RULES")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Pass);
    }

    #[test]
    fn neb_requires_images() {
        let report = validate_inputs(
            "a",
            "neb",
            &[
                file("POSCAR", POSCAR_OK),
                file("POTCAR", POTCAR_OK),
                file("INCAR", "IMAGES = 4\n"),
                file("KPOINTS", KPOINTS_OK),
            ],
        );
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "PROFILE_RULES")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Pass);
    }

    #[test]
    fn kpoints_grid_is_reported() {
        let report = validate_inputs(
            "a",
            "basic-inputs",
            &[
                file("POSCAR", POSCAR_OK),
                file("POTCAR", POTCAR_OK),
                file("INCAR", INCAR_SCF),
                file("KPOINTS", KPOINTS_OK),
            ],
        );
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "KPOINTS_GRID")
            .unwrap();
        assert!(item.message.contains("2x2x2"));
        assert!(item.message.contains("Gamma"));
    }

    #[test]
    fn poscar_parse_is_consistent_with_structure_parser() {
        // 交叉确认：poscar_species 与正式的结构解析器对同一份 POSCAR 得出一致元素
        let scene = parse_poscar(POSCAR_OK).unwrap();
        let mut from_scene: Vec<String> = Vec::new();
        for a in &scene.atoms {
            if !from_scene.contains(&a.element) {
                from_scene.push(a.element.clone());
            }
        }
        assert_eq!(poscar_species(POSCAR_OK).unwrap(), from_scene);
    }

    const POTCAR_ENMAX: &str = "\
PAW_PBE Si 01Jan2000
   ENMAX  =  245.345; ENMIN =  184.009 eV
   TITEL  = PAW_PBE Si 01Jan2000
PAW_PBE O 01Jan2000
   ENMAX  =  400.000; ENMIN =  300.000 eV
   TITEL  = PAW_PBE O 01Jan2000
";

    fn semantic_files<'a>(incar: &'a str, potcar: &'a str) -> Vec<(&'a str, String)> {
        vec![
            file("POSCAR", POSCAR_OK),
            file("POTCAR", potcar),
            file("INCAR", incar),
            file("KPOINTS", KPOINTS_OK),
        ]
    }

    #[test]
    fn ispin_without_magmom_warns() {
        let files = semantic_files("ISPIN = 2\nNSW = 0\n", POTCAR_OK);
        let report = validate_inputs("a", "basic-inputs", &files);
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "INCAR_ISPIN_MAGMOM")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Warn);
        assert_eq!(report.overall, InputCheckCode::Warn);
    }

    #[test]
    fn ispin_with_magmom_does_not_warn() {
        let files = semantic_files("ISPIN = 2\nMAGMOM = 1 1\nNSW = 0\n", POTCAR_OK);
        let report = validate_inputs("a", "basic-inputs", &files);
        assert!(report.items.iter().all(|i| i.rule != "INCAR_ISPIN_MAGMOM"));
    }

    #[test]
    fn icharg_11_without_chgcar_fails() {
        let files = semantic_files("ICHARG = 11\nNSW = 0\n", POTCAR_OK);
        let report = validate_inputs("a", "basic-inputs", &files);
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "INCAR_ICHARG_CHGCAR")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Fail);
    }

    #[test]
    fn icharg_11_with_chgcar_is_ok() {
        let mut files = semantic_files("ICHARG = 11\nNSW = 0\n", POTCAR_OK);
        // 空内容只表示「目录里有 CHGCAR」——我们只关心存在性
        files.push(("CHGCAR", String::new()));
        let report = validate_inputs("a", "basic-inputs", &files);
        assert!(report.items.iter().all(|i| i.rule != "INCAR_ICHARG_CHGCAR"));
    }

    #[test]
    fn ibrion_relax_with_nsw_zero_fails() {
        let files = semantic_files("IBRION = 2\nNSW = 0\n", POTCAR_OK);
        let report = validate_inputs("a", "basic-inputs", &files);
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "INCAR_IBRION_NSW")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Fail);
    }

    #[test]
    fn isif3_with_single_point_fails() {
        let files = semantic_files("ISIF = 3\nIBRION = -1\nNSW = 0\n", POTCAR_OK);
        let report = validate_inputs("a", "basic-inputs", &files);
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "INCAR_ISIF_IBRION")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Fail);
    }

    #[test]
    fn encut_below_enmax_warns() {
        let files = semantic_files("ENCUT = 300\nNSW = 0\n", POTCAR_ENMAX);
        let report = validate_inputs("a", "basic-inputs", &files);
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "INCAR_ENCUT_ENMAX")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Warn);
        assert!(item.message.contains("400"));
    }

    #[test]
    fn encut_at_or_above_enmax_is_ok() {
        let files = semantic_files("ENCUT = 520\nNSW = 0\n", POTCAR_ENMAX);
        let report = validate_inputs("a", "basic-inputs", &files);
        assert!(report.items.iter().all(|i| i.rule != "INCAR_ENCUT_ENMAX"));
    }

    #[test]
    fn positive_ediffg_warns() {
        let files = semantic_files("EDIFFG = 0.03\nNSW = 0\n", POTCAR_OK);
        let report = validate_inputs("a", "basic-inputs", &files);
        let item = report
            .items
            .iter()
            .find(|i| i.rule == "INCAR_EDIFFG_SIGN")
            .unwrap();
        assert_eq!(item.code, InputCheckCode::Warn);
    }

    #[test]
    fn negative_ediffg_does_not_warn() {
        let files = semantic_files("EDIFFG = -0.03\nNSW = 0\n", POTCAR_OK);
        let report = validate_inputs("a", "basic-inputs", &files);
        assert!(report.items.iter().all(|i| i.rule != "INCAR_EDIFFG_SIGN"));
    }
}
