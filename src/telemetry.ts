/**
 * 轻量运行遥测：供随仓库附带的 Playwright 验收脚本读取真实落点、
 * 渲染座位数与跳转等待，不参与任何业务逻辑。
 */
import {
  AISLE_AFTER_COL,
  AISLE_GAP,
  ANCHOR_COL,
  ANCHOR_ROW,
  COLS,
  PITCH,
  ROWS,
  WHEELCHAIR,
  contentHeight,
  contentWidth,
  xOf,
  yOf,
  type Level,
} from './model/theatre';

export interface MapLiveStats {
  level: Level;
  scrollX: number;
  scrollY: number;
  viewW: number;
  viewH: number;
  c0: number;
  r0: number;
  c1: number;
  r1: number;
  rendered: number;
  fullyVisible: number;
  extraPrepared: number;
}

export interface JumpRecord {
  seq: number;
  kind: 'floor' | 'button' | 'keyboard' | 'row-jump' | 'drag';
  level: Level;
  targetKey?: string;
  at: number;
  rendered: number;
  fullyVisible: number;
  extraPrepared: number;
  waitMs?: number;
}

/** 一次轮椅指引查询/重算的现况与性能记录。 */
export interface GuidanceRecord {
  seq: number;
  /** first=冷开首查；neighbor=同一入口连续换座；graph-change=入口/平台状态变化触发的重算。 */
  scene: 'first' | 'neighbor' | 'graph-change' | 'recheck';
  revision: number;
  entrance: 0 | 1;
  liftClosed: boolean;
  targetKey: string;
  status: 'reachable' | 'unreachable';
  alternateEntrance: 0 | 1 | null;
  distanceMeters: number | null;
  segmentCount: number;
  /** BFS 扫描过的通道数。 */
  explored: number;
  /** 现况变化后旧指引中失效、需重新确认的通道路段数。 */
  invalidatedChannels: number;
  /** 触发到结果可交付的墙钟等待（毫秒，BFS 纯计算）。 */
  waitMs: number;
  /** 事件触发 → 指引结果提交到 DOM（useLayoutEffect）的应用内延迟，即题面“变化后看到结果”的真实等待。 */
  readyMs?: number;
  at: number;
}

class DeskTelemetry {
  stats: MapLiveStats = {
    level: 0,
    scrollX: 0,
    scrollY: 0,
    viewW: 690,
    viewH: 414,
    c0: 0,
    r0: 0,
    c1: 0,
    r1: 0,
    rendered: 0,
    fullyVisible: 0,
    extraPrepared: 0,
  };

  jumps: JumpRecord[] = [];
  guidance: GuidanceRecord[] = [];
  private seq = 0;
  private guidanceSeq = 0;

  updateStats(patch: Partial<MapLiveStats>): void {
    this.stats = { ...this.stats, ...patch };
  }

  recordJump(rec: Omit<JumpRecord, 'seq' | 'at'>): JumpRecord {
    const full: JumpRecord = { ...rec, seq: (this.seq += 1), at: performance.now() };
    this.jumps.push(full);
    if (this.jumps.length > 300) this.jumps.shift();
    return full;
  }

  resetJumps(): void {
    this.jumps = [];
    this.seq = 0;
  }

  recordGuidance(rec: Omit<GuidanceRecord, 'seq' | 'at'>): GuidanceRecord {
    const full: GuidanceRecord = { ...rec, seq: (this.guidanceSeq += 1), at: performance.now() };
    this.guidance.push(full);
    if (this.guidance.length > 200) this.guidance.shift();
    return full;
  }

  resetGuidance(): void {
    this.guidance = [];
    this.guidanceSeq = 0;
  }

  geometry = {
    PITCH,
    AISLE_GAP,
    ANCHOR_COL,
    ANCHOR_ROW,
    ROWS,
    COLS,
    totalSeats: ROWS * COLS * 2,
    AISLE_AFTER_COL,
    WHEELCHAIR,
    xOf,
    yOf,
    contentWidth,
    contentHeight,
  };
}

export const telemetry = new DeskTelemetry();

export interface SeatDeskApi {
  telemetry: DeskTelemetry;
  getReserved: () => string[];
  getSelection: () => string[];
  getFocus: () => { level: Level; row: number; col: number };
  /** 轮椅指引现况快照（验收脚本读取，含现况版本与最近一次查询结果）。 */
  getAccess: () => AccessSnapshot;
  /** 最近一次指引的完整结构（节点路径、通道属性、转向段、原因码、口播文本）。 */
  getAccessGuidance: () => AccessGuidanceDetail | null;
}

export interface AccessSnapshot {
  revision: number;
  entrance: 0 | 1;
  liftClosed: boolean;
  targetKey: string | null;
  status: 'reachable' | 'unreachable' | 'idle';
  alternateEntrance: 0 | 1 | null;
  distanceMeters: number | null;
  segmentCount: number;
  invalidatedChannels: number;
  /** 当前展示/可交付指引所基于的现况版本；与 revision 不一致即旧指引已停用。 */
  deliveredRevision: number | null;
}

export interface AccessGuidanceDetail {
  revision: number;
  status: 'reachable' | 'unreachable';
  reasonCodes: string[];
  route: {
    entrance: 0 | 1;
    distanceMeters: number;
    nodeIds: number[];
    channels: { no: number; from: number; to: number; kind: string; widthCm: number; oneWay: boolean }[];
    segments: { index: number; heading: string; kind: string; meters: number; turn: string; channelNos: number[] }[];
    instructions: string[];
    usesLift: boolean;
  } | null;
  alternate: {
    entrance: 0 | 1;
    distanceMeters: number;
    nodeIds: number[];
    channels: { no: number; from: number; to: number; kind: string; widthCm: number; oneWay: boolean }[];
    segments: { index: number; heading: string; kind: string; meters: number; turn: string; channelNos: number[] }[];
    instructions: string[];
    usesLift: boolean;
  } | null;
}

declare global {
  interface Window {
    __SEAT_DESK__?: SeatDeskApi;
  }
}
