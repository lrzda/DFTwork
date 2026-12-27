/**
 * 结构叠加用的 Kabsch 对齐 + RMSD。
 *
 * 两个结构（比如 POSCAR 与 CONTCAR）原子数、顺序一致时，找一个「最优旋转」R
 * （只旋转 + 平移，不含镜像）让 Σ|a_i − (R·b_i + t)|² 最小，再开方求 RMSD。
 *
 * 纯数学，不依赖 three.js；渲染器只拿 `aligned` 的坐标。
 */
import type { Vec3 } from "@dftwork/shared";

type Cols = [Vec3, Vec3, Vec3]; // 以「列向量」形式存的 3×3 矩阵
type Rows = [Vec3, Vec3, Vec3];

export interface KabschResult {
  /** 对齐后的 mobile 坐标（与 target 一一对应）。 */
  aligned: Vec3[];
  /** 对齐后的 RMSD（Å）。 */
  rmsd: number;
  /** 只按质心平移、不旋转时的 RMSD（Å），用来看「形状差多少」。 */
  rmsdNoRotation: number;
}

const EPS = 1e-10;

function centroid(points: Vec3[]): Vec3 {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    x += p[0];
    y += p[1];
    z += p[2];
  }
  const n = Math.max(points.length, 1);
  return [x / n, y / n, z / n];
}

function negate(p: Vec3): Vec3 {
  return [-p[0], -p[1], -p[2]];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(v: Vec3): Vec3 {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

function det3(m: Rows): number {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  );
}

/** R = V · Uᵀ（V、U 都是列向量形式） */
function rotationFromCols(v: Cols, u: Cols): Rows {
  const r: Rows = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      r[i][j] = v[0][i] * u[0][j] + v[1][i] * u[1][j] + v[2][i] * u[2][j];
    }
  }
  return r;
}

function applyRows(m: Rows, p: Vec3): Vec3 {
  return [
    m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2],
    m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2],
    m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2],
  ];
}

/** 3×3 对称矩阵的 Jacobi 特征分解。返回按列排的特征向量。 */
function jacobiEigenSym(input: Rows): { values: Vec3; cols: Cols } {
  const a: number[][] = input.map((r) => [r[0], r[1], r[2]]);
  const v: number[][] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const pairs: Array<[number, number]> = [
    [0, 1],
    [0, 2],
    [1, 2],
  ];
  for (let sweep = 0; sweep < 64; sweep += 1) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-15) break;
    for (const [p, q] of pairs) {
      if (Math.abs(a[p][q]) < 1e-18) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      const app = a[p][p];
      const aqq = a[q][q];
      const apq = a[p][q];
      a[p][p] = app - t * apq;
      a[q][q] = aqq + t * apq;
      a[p][q] = 0;
      a[q][p] = 0;
      for (let r = 0; r < 3; r += 1) {
        if (r === p || r === q) continue;
        const arp = a[r][p];
        const arq = a[r][q];
        a[r][p] = c * arp - s * arq;
        a[p][r] = a[r][p];
        a[r][q] = s * arp + c * arq;
        a[q][r] = a[r][q];
      }
      for (let r = 0; r < 3; r += 1) {
        const vrp = v[r][p];
        const vrq = v[r][q];
        v[r][p] = c * vrp - s * vrq;
        v[r][q] = s * vrp + c * vrq;
      }
    }
  }
  return {
    values: [a[0][0], a[1][1], a[2][2]],
    cols: [
      [v[0][0], v[1][0], v[2][0]],
      [v[0][1], v[1][1], v[2][1]],
      [v[0][2], v[1][2], v[2][2]],
    ],
  };
}

export function kabschAlign(target: Vec3[], mobile: Vec3[]): KabschResult {
  if (target.length !== mobile.length) {
    throw new Error(`原子数不同（${target.length} vs ${mobile.length}），无法对齐`);
  }
  const n = target.length;
  if (n === 0) return { aligned: [], rmsd: 0, rmsdNoRotation: 0 };

  const ca = centroid(target);
  const cb = centroid(mobile);
  const A: Vec3[] = target.map((p) => [p[0] - ca[0], p[1] - ca[1], p[2] - ca[2]]);
  const B: Vec3[] = mobile.map((p) => [p[0] - cb[0], p[1] - cb[1], p[2] - cb[2]]);

  const rmsdNoRotation = Math.sqrt(
    A.reduce((sum, a, i) => {
      const d0 = a[0] - B[i][0];
      const d1 = a[1] - B[i][1];
      const d2 = a[2] - B[i][2];
      return sum + d0 * d0 + d1 * d1 + d2 * d2;
    }, 0) / n,
  );

  // 1~2 个原子没有唯一旋转，只平移
  if (n < 3) {
    return {
      aligned: B.map((p) => [p[0] + ca[0], p[1] + ca[1], p[2] + ca[2]]),
      rmsd: rmsdNoRotation,
      rmsdNoRotation,
    };
  }

  // B = Σ b aᵀ（3×3）
  const Bm: Rows = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let k = 0; k < n; k += 1) {
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        Bm[i][j] += B[k][i] * A[k][j];
      }
    }
  }

  // BᵀB 的特征分解 → 右奇异向量 V 与奇异值 σ
  const BtB: Rows = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      BtB[i][j] = Bm[0][i] * Bm[0][j] + Bm[1][i] * Bm[1][j] + Bm[2][i] * Bm[2][j];
    }
  }
  const { values, cols: V } = jacobiEigenSym(BtB);
  const sigma: Vec3 = [
    Math.sqrt(Math.max(values[0], 0)),
    Math.sqrt(Math.max(values[1], 0)),
    Math.sqrt(Math.max(values[2], 0)),
  ];

  // U 的第 i 列 = B·v_i / σ_i
  const U: Array<Vec3 | null> = [null, null, null];
  for (let i = 0; i < 3; i += 1) {
    if (sigma[i] <= EPS) continue;
    const bv: Vec3 = [
      Bm[0][0] * V[i][0] + Bm[0][1] * V[i][1] + Bm[0][2] * V[i][2],
      Bm[1][0] * V[i][0] + Bm[1][1] * V[i][1] + Bm[1][2] * V[i][2],
      Bm[2][0] * V[i][0] + Bm[2][1] * V[i][1] + Bm[2][2] * V[i][2],
    ];
    U[i] = normalize(bv);
  }

  const missing = [0, 1, 2].filter((i) => U[i] === null);
  if (missing.length === 1) {
    // 平面分子：第三根轴由前两根叉乘补齐
    const i = missing[0];
    const j = (i + 1) % 3;
    const k = (i + 2) % 3;
    U[i] = normalize(cross(U[j] as Vec3, U[k] as Vec3));
  } else if (missing.length >= 2) {
    // 共线（秩 ≤ 1）：旋转不唯一，直接不转
    return {
      aligned: B.map((p) => [p[0] + ca[0], p[1] + ca[1], p[2] + ca[2]]),
      rmsd: rmsdNoRotation,
      rmsdNoRotation,
    };
  }

  const Ucols = U as Cols;
  let R = rotationFromCols(V, Ucols);
  if (det3(R) < 0) {
    // 反演：把最小奇异值对应的列翻号，保证 R 是纯旋转（det=+1）
    let minIdx = 0;
    for (let i = 1; i < 3; i += 1) {
      if (sigma[i] < sigma[minIdx]) minIdx = i;
    }
    V[minIdx] = negate(V[minIdx]);
    R = rotationFromCols(V, Ucols);
  }

  const aligned: Vec3[] = B.map((p) => {
    const r = applyRows(R, p);
    return [r[0] + ca[0], r[1] + ca[1], r[2] + ca[2]];
  });
  const rmsd = Math.sqrt(
    A.reduce((sum, a, i) => {
      const r = applyRows(R, B[i]);
      const d0 = a[0] - r[0];
      const d1 = a[1] - r[1];
      const d2 = a[2] - r[2];
      return sum + d0 * d0 + d1 * d1 + d2 * d2;
    }, 0) / n,
  );

  return { aligned, rmsd, rmsdNoRotation };
}
