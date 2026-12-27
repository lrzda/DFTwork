//! 其余用例的骨架。
//!
//! 每个都返回 `NotImplemented` 而不是空结果——**空结果会让上层误以为
//! 「查了，什么都没有」**，而错误能一眼看出「还没做」。
//!
//! 实现顺序见 docs/roadmap.md 的 M1 / R3。

use crate::dto::{FileNode, TaskSummary, TextPreview};
use crate::ports::{Fs, MAX_FULL_READ};
use crate::{AppError, AppResult};
use std::path::Path;
use vasp_domain::{
    validate_inputs, BuildPlan, BuildReceipt, InputCheck, InputCheckCode, InputCheckReport,
};

fn todo<T>(what: &str) -> AppResult<T> {
    Err(AppError::NotImplemented(what.to_string()))
}

/// 打开项目：校验路径 + 记住最近项目。
pub struct OpenProject;
impl OpenProject {
    pub fn execute(_root: &Path) -> AppResult<()> {
        todo("OpenProject（需要 ProjectStore 端口）")
    }
}

/// 查看若干任务的详情（状态 + 证据 + 文件清单）。
pub struct InspectTasks;
impl InspectTasks {
    pub fn execute(_rels: &[String]) -> AppResult<Vec<TaskSummary>> {
        todo("InspectTasks")
    }
}

/// 列出一个任务目录的文件树。
pub struct ListTaskFiles;
impl ListTaskFiles {
    pub fn execute(_task_dir: &Path) -> AppResult<Vec<FileNode>> {
        todo("ListTaskFiles")
    }
}

/// 读文件预览（500 KB 截断）。
pub struct ReadTaskFile;
impl ReadTaskFile {
    pub fn execute(_file: &Path) -> AppResult<TextPreview> {
        todo("ReadTaskFile")
    }
}

/// 批量校验输入文件的一致性。
///
/// 每个任务读 INCAR / POSCAR / KPOINTS / POTCAR（成功读到的才进 `files`），
/// 交给 [`validate_inputs`] 做纯文本检查；读失败单独记一条 `FILE_READ` 失败项。
pub struct CheckInputs<'a> {
    fs: &'a dyn Fs,
}

impl<'a> CheckInputs<'a> {
    pub fn new(fs: &'a dyn Fs) -> Self {
        Self { fs }
    }

    pub fn execute(
        &self,
        root: &Path,
        rels: &[String],
        profile: &str,
    ) -> AppResult<Vec<InputCheckReport>> {
        const NAMES: [&str; 4] = ["INCAR", "POSCAR", "KPOINTS", "POTCAR"];

        let mut reports = Vec::with_capacity(rels.len());
        for rel in rels {
            let dir = root.join(rel);
            if !self.fs.is_dir(&dir) {
                reports.push(InputCheckReport::from_items(
                    rel.clone(),
                    vec![InputCheck::new(
                        "TASK_DIR",
                        InputCheckCode::Fail,
                        format!("任务目录不存在：{}", dir.display()),
                    )],
                ));
                continue;
            }

            let mut files: Vec<(&str, String)> = Vec::new();
            let mut read_failures: Vec<(String, String)> = Vec::new();
            for name in NAMES {
                let path = dir.join(name);
                if !self.fs.exists(&path) {
                    continue;
                }
                match self.fs.read_text(&path, MAX_FULL_READ) {
                    Ok(text) => files.push((name, text)),
                    Err(error) => {
                        read_failures.push((name.to_string(), error.message().to_string()))
                    }
                }
            }

            // 只传存在性：语义规则里 `ICHARG=11` 要判断有没有 CHGCAR，
            // 但内容用不着（CHGCAR 动辄上百 MB）。
            if self.fs.exists(&dir.join("CHGCAR")) {
                files.push(("CHGCAR", String::new()));
            }

            let mut report = validate_inputs(rel, profile, &files);
            for (name, error) in read_failures {
                report.items.push(InputCheck::new(
                    "FILE_READ",
                    InputCheckCode::Fail,
                    format!("{name} 无法读取：{error}"),
                ));
            }
            // 追加了 FILE_READ 之后重新折叠 overall（from_items 只算过一次）
            report.overall = report
                .items
                .iter()
                .map(|i| i.code)
                .fold(InputCheckCode::NotRequested, |a, b| a.worst(b));
            reports.push(report);
        }
        Ok(reports)
    }
}

/// 构建前发现可用的源结构与模板。
pub struct DiscoverInputs;
impl DiscoverInputs {
    pub fn execute(_root: &Path, _max_depth: usize) -> AppResult<Vec<String>> {
        todo("DiscoverInputs")
    }
}

/// 扫描候选模板。
pub struct ScanTemplates;
impl ScanTemplates {
    pub fn execute(_root: &Path, _max_depth: usize) -> AppResult<Vec<String>> {
        todo("ScanTemplates")
    }
}

/// 产出一份构建计划（**不落盘**）。
pub struct ProposeBuild;
impl ProposeBuild {
    pub fn execute(_targets: &[String]) -> AppResult<BuildPlan> {
        todo("ProposeBuild（依赖 domain::plan_build）")
    }
}

/// 放行一份构建计划（校验 planHash 后落盘）。
pub struct ApproveBuild;
impl ApproveBuild {
    pub fn execute(_plan_hash: &str) -> AppResult<BuildReceipt> {
        todo("ApproveBuild（需要 FileWriter 端口）")
    }
}

/// 续接上一次分析。
pub struct ContinueAnalysis;
impl ContinueAnalysis {
    pub fn execute(_session_id: &str, _message: &str) -> AppResult<()> {
        todo("ContinueAnalysis")
    }
}
