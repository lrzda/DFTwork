/**
 * 输入一致性检查面板。
 *
 * 纯展示：profile、报告与加载状态都由 `App` 持有；面板自己不发起 IPC，
 * 与 `PropertyPanels.tsx` 的约定一致。
 */
import { Button, Empty, Select, Space, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { InputCheck, InputCheckCode, InputCheckReport } from "@dftwork/shared";

const { Text, Paragraph } = Typography;

/** 与 `vasp_domain::INPUT_CHECK_PROFILE_IDS` 对齐。 */
export const INPUT_CHECK_PROFILE_OPTIONS = [
  { value: "basic-inputs", label: "基础输入 basic-inputs" },
  { value: "static-scf", label: "静态 SCF static-scf" },
  { value: "structure-optimization", label: "结构优化 structure-optimization" },
  { value: "frequency-zpe", label: "频率 / ZPE frequency-zpe" },
  { value: "aimd", label: "AIMD aimd" },
  { value: "neb", label: "NEB neb" },
];

const CODE_COLOR: Record<InputCheckCode, string> = {
  PASS: "green",
  WARN: "orange",
  FAIL: "red",
  NOT_REQUESTED: "default",
  NOT_CHECKED: "default",
};

const columns: ColumnsType<InputCheck> = [
  {
    title: "检查项",
    dataIndex: "rule",
    width: 200,
    render: (value: string) => <Text code>{value}</Text>,
  },
  {
    title: "结果",
    dataIndex: "code",
    width: 110,
    render: (value: InputCheckCode) => <Tag color={CODE_COLOR[value]}>{value}</Tag>,
  },
  { title: "结论", dataIndex: "message" },
];

export interface CheckPanelProps {
  report: InputCheckReport | null;
  loading: boolean;
  profile: string;
  hasTask: boolean;
  onProfileChange: (profile: string) => void;
  onRun: () => void;
}

export function CheckPanel({
  report,
  loading,
  profile,
  hasTask,
  onProfileChange,
  onRun,
}: CheckPanelProps): JSX.Element {
  return (
    <Space direction="vertical" size={8} style={{ width: "100%" }}>
      <Space size={8} wrap>
        <Select
          size="small"
          value={profile}
          options={INPUT_CHECK_PROFILE_OPTIONS}
          onChange={onProfileChange}
          style={{ width: 260 }}
        />
        <Button size="small" onClick={onRun} loading={loading} disabled={!hasTask}>
          重新检查
        </Button>
      </Space>

      {!hasTask ? (
        <Empty description="先选一个任务" />
      ) : !report ? (
        <Empty description={loading ? "检查中…" : "点「重新检查」"} />
      ) : (
        <>
          <Space size={8}>
            <Tag color={CODE_COLOR[report.overall]}>{report.overall}</Tag>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {report.rel_path}
            </Text>
          </Space>
          <Table
            size="small"
            rowKey="rule"
            columns={columns}
            dataSource={report.items}
            pagination={false}
            expandable={{
              rowExpandable: (r) => r.evidence.length > 0,
              expandedRowRender: (r) => (
                <Space direction="vertical" size={2}>
                  {r.evidence.map((e, i) => (
                    <Text key={i} code>
                      {e.file}
                      {e.line ? `:${e.line}` : ""} — {e.excerpt}
                    </Text>
                  ))}
                </Space>
              ),
            }}
          />
          <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 0 }}>
            只检查输入文件之间是否自相一致（POSCAR↔POTCAR 顺序、Selective dynamics、
            KPOINTS 网格、INCAR profile 规则），不判断科学合理性。
          </Paragraph>
        </>
      )}
    </Space>
  );
}
