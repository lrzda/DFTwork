import { BrowserWindow } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { IPC } from "@dftwork/shared";

/**
 * 项目根目录的低频轮询监听（文件变化 → 通知界面重扫）。
 *
 * 为什么不用 `fs.watch`：
 * - Windows 的递归 watch 在 VASP 项目里事件极多（OUTCAR 写一行就触发一次），
 *   最后还是得节流 / 去抖；
 * - 轮询只看「这一段时间里文件树有没有变」，天然免疫事件风暴，
 *   也能覆盖网络盘、编辑器「先删后写」等容易丢事件的情况。
 *
 * 频率故意压得低：默认 5 秒一轮，只 `stat` 不读内容。
 * 环境变量 `DFTWORK_WATCH_MS` 可覆盖（E2E 用，最小 200ms）。
 */

const DEFAULT_INTERVAL_MS = 5000;
const MIN_INTERVAL_MS = 200;
const MAX_DEPTH = 8;

export function watchIntervalMs(): number {
  const raw = Number(process.env.DFTWORK_WATCH_MS);
  if (Number.isFinite(raw) && raw >= MIN_INTERVAL_MS) return Math.floor(raw);
  return DEFAULT_INTERVAL_MS;
}

let root: string | null = null;
let timer: NodeJS.Timeout | null = null;
let snapshot: string | null = null;
let busy = false;

/** 整个目录树的 stat 指纹：`路径|大小|mtime(秒)`。只看元数据，不读文件内容。 */
async function snapshotOf(dir: string): Promise<string> {
  const rows: string[] = [];
  const walk = async (current: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return; // 目录被删 / 无权限：跳过
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      let st;
      try {
        st = await fs.stat(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(full, depth + 1);
      } else if (st.isFile()) {
        rows.push(`${full}|${st.size}|${Math.floor(st.mtimeMs)}`);
      }
    }
  };
  await walk(dir, 0);
  return rows.join("\n");
}

async function tick(): Promise<void> {
  if (busy || !root) return;
  const win = BrowserWindow.getAllWindows()[0];
  // 最小化时不做，省得后台空转
  if (win && win.isMinimized()) return;
  busy = true;
  try {
    const next = await snapshotOf(root);
    if (snapshot === null) {
      snapshot = next;
      return;
    }
    if (next !== snapshot) {
      snapshot = next;
      win?.webContents.send(IPC.projectChanged, { root });
    }
  } catch {
    // 读不到就下一轮再说
  } finally {
    busy = false;
  }
}

/** 换监听的根目录（null = 停止）。返回当前状态，直接回给界面显示。 */
export function setWatchRoot(next: string | null): { watching: string | null; interval_ms: number } {
  if (timer) clearInterval(timer);
  timer = null;
  root = next;
  snapshot = null;
  busy = false;
  if (next) {
    // 先拍一张初始快照，免得第一次 tick 就把「初始状态」当成变化
    void snapshotOf(next).then((s) => {
      if (root === next && snapshot === null) snapshot = s;
    });
    timer = setInterval(() => void tick(), watchIntervalMs());
    timer.unref?.();
  }
  return { watching: next, interval_ms: watchIntervalMs() };
}
