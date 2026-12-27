import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Empty, Select, Slider, Space, Switch, Tag, Tooltip, Typography } from "antd";
import type { ForcesResponse, MagnetizationReport, StructureScene } from "@dftwork/shared";
import { DEFAULT_OPTIONS, type RenderOptions } from "./SceneRenderer";
import { ThreeRenderer } from "./ThreeRenderer";
import { legendOf } from "./elements";
import { isInsideCell, wrapToCell } from "./geometry";
import { kabschAlign } from "./align";

const { Text } = Typography;

interface Props {
  scene: StructureScene | null;
  /** 正在从内核取数据。 */
  loading: boolean;
  /** 这份结构来自哪个文件（POSCAR / CONTCAR），界面要显示。 */
  sourceName: string | null;
  /** 出错信息（例如目录里没有结构文件）。 */
  error: string | null;
  /**
   * PBC 模式：开启时原子折回原胞、成键按最小镜像距离；
   * 关闭时原子保持真实坐标、成键只看真实距离。
   *
   * 这个状态由父组件持有，因为切换它需要**重新向内核请求场景**
   * （成键判据也跟着变），不是纯渲染层能决定的事。
   */
  pbc: boolean;
  onPbcChange: (v: boolean) => void;
  /** 力数据（可能还未加载）。用来在 3D 里画力矢量箭头。 */
  forces: ForcesResponse | null;
  /** 力矢量开关；状态由父组件持有（打开时父组件负责按需请求力数据）。 */
  showForces: boolean;
  onShowForcesChange: (v: boolean) => void;
  /** CONTCAR 的原始结构（未对齐）；null = 还没加载。 */
  overlayScene: StructureScene | null;
  overlayLoading: boolean;
  overlayError: string | null;
  /** 叠加开关；状态由父组件持有（打开时父组件按需读 CONTCAR）。 */
  showOverlay: boolean;
  onShowOverlayChange: (v: boolean) => void;
  /** 这个任务有没有 CONTCAR（没有就禁用开关）。 */
  canOverlay: boolean;
  /** 磁矩报告（可能还未加载）。逐原子箭头用其中最后一步的 per_atom。 */
  magnetization: MagnetizationReport | null;
  /** 磁矩箭头开关；打开时父组件负责按需请求磁矩数据。 */
  showMoments: boolean;
  onShowMomentsChange: (v: boolean) => void;
}

/**
 * 结构视图容器。
 *
 * 这个组件**不认识 three.js**：它只做三件事——把容器交出去、把数据递进去、
 * 卸载时让渲染器释放资源。所有绘制细节在 `ThreeRenderer` 里。
 */
export function StructureViewport({
  scene,
  loading,
  sourceName,
  error,
  pbc,
  onPbcChange,
  forces,
  showForces,
  onShowForcesChange,
  overlayScene,
  overlayLoading,
  overlayError,
  showOverlay,
  onShowOverlayChange,
  canOverlay,
  magnetization,
  showMoments,
  onShowMomentsChange,
}: Props): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<ThreeRenderer | null>(null);
  const [ready, setReady] = useState(false);
  // 冒烟验证用：?bonds=0 关闭成键显示（默认开启）。
  // 和 ?wrap=1 一样，只是给无人值守截图用的入口，不影响正常使用。
  const [options, setOptions] = useState<RenderOptions>(() => ({
    ...DEFAULT_OPTIONS,
    showBonds: new URLSearchParams(window.location.search).get("bonds") !== "0",
  }));

  // 渲染选项里的 wrapPbc 跟随父组件的 PBC 状态：
  // 内核已经按同一模式算好成键，显示与判定必须一致，否则会出现
  // 「原子折回了、键却按真实坐标连」这种自相矛盾的画面。
  useEffect(() => {
    setOptions((o) => (o.wrapPbc === pbc ? o : { ...o, wrapPbc: pbc }));
  }, [pbc]);

  // 力矢量开关同理：状态在父组件，这里只把它同步进渲染选项。
  useEffect(() => {
    setOptions((o) => (o.showForces === showForces ? o : { ...o, showForces }));
  }, [showForces]);

  // 离子步选择：默认最新一步（sets 是倒序的，0 = 最新）
  const forceSets = forces?.forces.sets ?? [];
  const [forceSetIndex, setForceSetIndex] = useState(0);

  // 换任务 / 换文件后步号若越界就回到 0
  useEffect(() => {
    if (forceSetIndex >= forceSets.length) setForceSetIndex(0);
  }, [forceSetIndex, forceSets.length]);

  // 把选中的离子步交给渲染器；力数据或步号变了都会重画
  useEffect(() => {
    if (!ready) return;
    rendererRef.current?.setForces(forceSets[forceSetIndex] ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forces, forceSetIndex, ready]);

  // 磁矩箭头开关同理：状态在父组件，这里同步进渲染选项。
  useEffect(() => {
    setOptions((o) => (o.showMoments === showMoments ? o : { ...o, showMoments }));
  }, [showMoments]);

  /** 最近一步带逐原子磁矩的离子步（steps 按时间顺序排）。 */
  const momentStep = useMemo(() => {
    if (!magnetization) return null;
    for (let i = magnetization.steps.length - 1; i >= 0; i -= 1) {
      if (magnetization.steps[i].per_atom.length > 0) return magnetization.steps[i];
    }
    return null;
  }, [magnetization]);

  /** 磁矩数据已加载但根本没有逐原子表 → 开关禁用（还没加载时先允许点）。 */
  const momentsDisabled = magnetization !== null && !momentStep;

  useEffect(() => {
    if (!ready) return;
    rendererRef.current?.setMoments(showMoments ? (momentStep?.per_atom ?? null) : null);
  }, [ready, showMoments, momentStep]);

  /**
   * CONTCAR 叠加：先对齐再交给渲染器。
   *
   * 对齐在两个都按当前 PBC 模式折回之后的坐标上做，保证与屏幕上显示的原结构一致；
   * 原子数对不上就没法一一对应，只提示不做对齐。
   */
  const overlay = useMemo(() => {
    if (!showOverlay || !scene || !overlayScene) return null;
    if (scene.atoms.length !== overlayScene.atoms.length) {
      return { scene: null as StructureScene | null, rmsd: null as number | null, mismatch: true };
    }
    const target = scene.atoms.map((a) => (pbc ? wrapToCell(a.position, scene.cell) : a.position));
    const mobile = overlayScene.atoms.map((a) =>
      pbc ? wrapToCell(a.position, overlayScene.cell) : a.position,
    );
    const aligned = kabschAlign(target, mobile);
    return {
      scene: {
        ...overlayScene,
        atoms: overlayScene.atoms.map((a, i) => ({ ...a, position: aligned.aligned[i] })),
      } as StructureScene,
      rmsd: aligned.rmsd,
      mismatch: false,
    };
  }, [showOverlay, scene, overlayScene, pbc]);

  useEffect(() => {
    if (!ready) return;
    rendererRef.current?.setOverlay(overlay?.scene ?? null);
  }, [overlay, ready]);

  // 挂载一次：建渲染器，卸载时销毁（不销毁会泄漏 WebGL 上下文，切几次任务就白屏）
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const renderer = new ThreeRenderer();
    renderer.mount(host);
    rendererRef.current = renderer;
    setReady(true);
    return () => {
      renderer.dispose();
      rendererRef.current = null;
      setReady(false);
    };
  }, []);

  // 结构数据变了就重画
  useEffect(() => {
    if (!ready) return;
    const renderer = rendererRef.current;
    if (!renderer || !scene) return;
    renderer.setScene(scene);
  }, [scene, ready]);

  // 渲染参数变了（会原地更新，必要时内部重建几何）
  useEffect(() => {
    if (!ready) return;
    rendererRef.current?.setOptions(options);
  }, [options, ready]);

  const symbols = useMemo(() => (scene ? scene.atoms.map((a) => a.element) : []), [scene]);
  const legend = useMemo(() => legendOf(symbols), [symbols]);

  /** 有多少原子落在原胞外——用户需要知道「图为什么看起来是散的」。 */
  const outsideCount = useMemo(() => {
    if (!scene) return 0;
    return scene.atoms.reduce(
      (n, a) => (isInsideCell(a.position, scene.cell) ? n : n + 1),
      0,
    );
  }, [scene]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of symbols) m.set(s, (m.get(s) ?? 0) + 1);
    return m;
  }, [symbols]);

  const hasScene = Boolean(scene && scene.atoms.length > 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      {/* ── 顶部信息条 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "6px 4px 8px",
          flexWrap: "wrap",
        }}
      >
        <Text strong style={{ fontSize: 13 }}>
          结构
        </Text>
        {sourceName && <Tag color="geekblue">{sourceName}</Tag>}
        {scene && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {scene.atoms.length} 个原子
            {scene.bonds.length > 0 ? ` · ${scene.bonds.length} 根键` : " · 暂无成键信息"}
          </Text>
        )}
        {outsideCount > 0 && !pbc && (
          <Tooltip title="这些原子的分数坐标落在 [0,1) 之外（MD 快照与优化后的结构很常见）。打开 PBC 开关可把它们折回原胞——代价是跨越边界的分子会被劈开">
            <Tag color="orange" style={{ cursor: "help", margin: 0 }}>
              {outsideCount} 个在盒外
            </Tag>
          </Tooltip>
        )}
        {showOverlay && overlayLoading && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            读取 CONTCAR…
          </Text>
        )}
        {showOverlay && overlayError && (
          <Text type="danger" style={{ fontSize: 12 }}>
            {overlayError}
          </Text>
        )}
        {showOverlay && overlay?.mismatch && (
          <Tag color="red" style={{ margin: 0 }}>
            原子数不同，无法对齐
          </Tag>
        )}
        {showOverlay && overlay?.rmsd != null && (
          <Tooltip title="Kabsch 对齐（只旋转 + 平移，不含镜像）后两套结构的均方根偏差">
            <Tag color="purple" style={{ margin: 0, cursor: "help" }}>
              RMSD {overlay.rmsd.toFixed(4)} Å
            </Tag>
          </Tooltip>
        )}
        {showMoments && momentStep && (
          <Tooltip title="箭头方向：共线计算（ISPIN=2）是沿 z 轴的自旋（正 up / 负 down）；非共线才是真实三维矢量">
            <Tag color="purple" style={{ margin: 0, cursor: "help" }}>
              磁矩 第 {momentStep.index} 步 · {momentStep.per_atom.length} 原子
            </Tag>
          </Tooltip>
        )}
        {loading && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            读取中…
          </Text>
        )}
        <div style={{ flex: 1 }} />
        {hasScene && (
          <Space size={10} wrap>
            <Tooltip
              title={
                pbc
                  ? "PBC 开启：原子折回原胞，成键按最小镜像距离（跨界相邻的原子算成键）"
                  : "PBC 关闭：原子保持真实坐标，成键只看真实距离（不跨周期）"
              }
            >
              <Space size={4} style={{ cursor: "help" }}>
                <Text
                  style={{
                    fontSize: 12,
                    whiteSpace: "nowrap",
                    color: pbc ? "#69b1ff" : "#8b9bb4",
                    userSelect: "none",
                  }}
                >
                  PBC
                </Text>
                <Switch
                  size="small"
                  checked={pbc}
                  onChange={onPbcChange}
                />
              </Space>
            </Tooltip>
            <Tooltip title="原子球大小">
              <Slider
                style={{ width: 96, margin: 0 }}
                min={0.12}
                max={0.75}
                step={0.01}
                value={options.atomScale}
                onChange={(v) => setOptions((o) => ({ ...o, atomScale: v }))}
              />
            </Tooltip>
            {/* 「键」与「晶胞」是纯显示开关，只影响渲染，不重新请求内核。
                成键的**判据**由 PBC 开关决定（内核算好递过来），这里只管画不画。 */}
            <Tooltip title="显示化学键（判据：共价半径和 ×1.2，跟随 PBC 开关）">
              <Space size={4} style={{ cursor: "help" }}>
                <Text
                  style={{
                    fontSize: 12,
                    whiteSpace: "nowrap",
                    color: options.showBonds ? "#69b1ff" : "#8b9bb4",
                    userSelect: "none",
                  }}
                >
                  键
                </Text>
                <Switch
                  size="small"
                  checked={options.showBonds}
                  onChange={(v) => setOptions((o) => ({ ...o, showBonds: v }))}
                />
              </Space>
            </Tooltip>
            <Tooltip title="显示晶胞棱">
              <Space size={4} style={{ cursor: "help" }}>
                <Text
                  style={{
                    fontSize: 12,
                    whiteSpace: "nowrap",
                    color: options.showCell ? "#69b1ff" : "#8b9bb4",
                    userSelect: "none",
                  }}
                >
                  晶胞
                </Text>
                <Switch
                  size="small"
                  checked={options.showCell}
                  onChange={(v) => setOptions((o) => ({ ...o, showCell: v }))}
                />
              </Space>
            </Tooltip>
            {/* 力矢量：数据来自 OUTCAR 的 TOTAL-FORCE 段（按需加载），
                箭头长度 ∝ |F|；只影响显示，不重新请求结构。 */}
            <Tooltip title="按 OUTCAR 的 TOTAL-FORCE 画力矢量箭头：长度 ∝ |F|，最大力那支约为包围盒最长边的 35%">
              <Space size={4} style={{ cursor: "help" }}>
                <Text
                  style={{
                    fontSize: 12,
                    whiteSpace: "nowrap",
                    color: showForces ? "#69b1ff" : "#8b9bb4",
                    userSelect: "none",
                  }}
                >
                  力
                </Text>
                <Switch size="small" checked={showForces} onChange={onShowForcesChange} />
              </Space>
            </Tooltip>
            {showForces && forceSets.length > 1 && (
              <Select
                size="small"
                style={{ width: 96 }}
                value={forceSetIndex}
                onChange={(v: number) => setForceSetIndex(v)}
                options={forceSets.map((s, i) => ({
                  value: i,
                  label: `第 ${s.ionic_index} 步`,
                }))}
              />
            )}
            {showForces && (
              <Tooltip title="力矢量长度倍率">
                <Slider
                  style={{ width: 84, margin: 0 }}
                  min={0.2}
                  max={3}
                  step={0.1}
                  value={options.forceScale}
                  onChange={(v) => setOptions((o) => ({ ...o, forceScale: v }))}
                />
              </Tooltip>
            )}
            {/* 磁矩箭头：逐原子磁矩来自 OUTCAR 的 magnetization (x) 表（需 LORBIT=11） */}
            <Tooltip
              title={
                momentsDisabled
                  ? "这份 OUTCAR 没有逐原子磁矩表（需在 INCAR 里设 LORBIT=11 重算）"
                  : "按 OUTCAR 的逐原子磁矩画箭头：长度 ∝ |m|，取最后一步"
              }
            >
              <Space size={4} style={{ cursor: "help" }}>
                <Text
                  style={{
                    fontSize: 12,
                    whiteSpace: "nowrap",
                    color: showMoments ? "#b37feb" : "#8b9bb4",
                    userSelect: "none",
                  }}
                >
                  磁
                </Text>
                <Switch
                  size="small"
                  checked={showMoments}
                  disabled={momentsDisabled}
                  onChange={onShowMomentsChange}
                />
              </Space>
            </Tooltip>
            {/* CONTCAR 叠加：第二套结构半透明球，Kabsch 对齐后显示 RMSD */}
            <Tooltip
              title={
                canOverlay
                  ? "把 CONTCAR 叠到当前结构上（半透明球），显示 Kabsch 对齐后的 RMSD"
                  : "这个任务没有 CONTCAR（没跑完，或这一步不产生 CONTCAR）"
              }
            >
              <Space size={4} style={{ cursor: "help" }}>
                <Text
                  style={{
                    fontSize: 12,
                    whiteSpace: "nowrap",
                    color: showOverlay ? "#69b1ff" : "#8b9bb4",
                    userSelect: "none",
                  }}
                >
                  叠加
                </Text>
                <Switch
                  size="small"
                  checked={showOverlay}
                  disabled={!canOverlay}
                  onChange={onShowOverlayChange}
                />
              </Space>
            </Tooltip>
            <Button size="small" onClick={() => rendererRef.current?.resetView()}>
              复位
            </Button>
          </Space>
        )}
      </div>

      {/* ── 画布 */}
      <div
        ref={hostRef}
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          borderRadius: 8,
          overflow: "hidden",
          background:
            "radial-gradient(circle at 50% 45%, #16233a 0%, #0b1220 70%)",
          border: "1px solid rgba(91,112,137,0.35)",
        }}
      >
        {!hasScene && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <span style={{ fontSize: 13 }}>
                  {error ?? (loading ? "读取结构…" : "选一个任务")}
                </span>
              }
            />
          </div>
        )}
      </div>

      {/* ── 底部图例 */}
      {legend.length > 0 && (
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", padding: "8px 4px 0" }}>
          {legend.map((item) => (
            <span key={item.symbol} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span
                style={{
                  width: 11,
                  height: 11,
                  borderRadius: "50%",
                  background: item.color,
                  boxShadow: "inset 0 -2px 3px rgba(0,0,0,0.35)",
                  border: "1px solid rgba(255,255,255,0.25)",
                }}
              />
              <Text style={{ fontSize: 12, color: "#c9d4e4" }}>
                {item.symbol}
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {" "}
                  ×{counts.get(item.symbol) ?? 0}
                </Text>
              </Text>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
