/**
 * 轮椅通行图模型与寻路引擎（纯函数/纯数据，无 React 与 DOM 依赖）。
 *
 * 拓扑与复现附件 public/access/app.js 完全同构：
 *  - 两层（0=楼下，1=楼上），每层 38 排 × 120 列，节点 id = level*4560 + row*120 + col；
 *  - 同排左右通道在过道处断开（仅首排 row=0 与末排 row=37 可绕过道）；
 *  - 纵向通道只在 col%5===0 的走道脊线上，col=15 脊线净宽 82cm（轮椅需 ≥90cm）；
 *  - col=10 脊线在 (row 4→5) 处只有南行边、没有北行边，即样本内置的单向门（两层各一）；
 *  - 跨层设施：col=10 为升降平台（lift，可被售票员关闭），col=1 为台阶（steps，轮椅永远不可用）；
 *  - 节点 (1,17,67) 封闭（sealed）：不接入任何通道，任何规则下都不可达。
 *
 * 轮椅可通行判定：非台阶、净宽 ≥90cm、升降平台处于开启状态；单向门按有向边执行。
 * 寻路使用按通道号顺序展开的 BFS：边权均为 1 米，BFS 给出最短步行距离；
 * 等距离时先被通道号更小的边发现的路径胜出，满足“距离相同按通道号顺序选择”。
 */
import { COLS, ROWS, type Level } from './theatre';

export const FLOOR_CAPACITY = ROWS * COLS; // 4560
export const NODE_COUNT = 2 * FLOOR_CAPACITY; // 9120

/** 轮椅最小净宽（厘米）。 */
export const WHEELCHAIR_MIN_WIDTH_CM = 90;

export type ChannelKind = 'flat' | 'lift' | 'steps';

export interface Channel {
  /** 通道号：按节点号升序、邻接目标号升序全局编号，是等距破平的唯一依据。 */
  no: number;
  /** 有向通道起点/终点节点 id；单向门不存在反向通道。 */
  from: number;
  to: number;
  kind: ChannelKind;
  /** 净宽（厘米）。 */
  widthCm: number;
  /** 通道所在楼层；跨层通道记起点楼层。 */
  level: Level;
  /** 单向门：反向无通道，轮椅只能顺向通过。 */
  oneWay: boolean;
}

export interface AccessNode {
  id: number;
  level: Level;
  row: number;
  col: number;
  /** 封闭节点：不接入任何通道（样本中的 (1,17,67)）。 */
  sealed: boolean;
}

export interface AccessGraph {
  nodes: AccessNode[];
  /** adjacency[nodeId] 按通道号升序排列，BFS 直接按序展开即满足破平规则。 */
  adjacency: Channel[][];
  channels: Channel[];
  /** 两个固定入口节点：0=楼下入口 (0,0,0)，1=楼上入口 (1,0,0)。 */
  entrances: readonly [number, number];
  liftChannels: readonly number[];
  stepsChannels: readonly number[];
  sealedNodeId: number;
}

export const nodeId = (level: number, row: number, col: number): number =>
  level * FLOOR_CAPACITY + row * COLS + col;

export function positionOf(id: number): { level: Level; row: number; col: number } {
  return {
    level: Math.floor(id / FLOOR_CAPACITY) as Level,
    row: Math.floor((id % FLOOR_CAPACITY) / COLS),
    col: id % COLS,
  };
}

interface RawEdge {
  from: number;
  to: number;
  kind: ChannelKind;
  widthCm: number;
}

const AISLE_COL: Record<Level, number> = { 0: 60, 1: 47 };
const SEALED = nodeId(1, 17, 67);

/** 构建与样本同构的通行图（进程内单例，拓扑不随运行状态变化）。 */
export function buildAccessGraph(): AccessGraph {
  const nodes: AccessNode[] = new Array(NODE_COUNT);
  for (let id = 0; id < NODE_COUNT; id += 1) {
    const { level, row, col } = positionOf(id);
    nodes[id] = { id, level, row, col, sealed: id === SEALED };
  }

  const raw: RawEdge[][] = Array.from({ length: NODE_COUNT }, () => []);
  const addEdge = (from: number, to: number, kind: ChannelKind, widthCm: number): void => {
    // 封闭节点不接入任何通道。
    if (from === SEALED || to === SEALED) return;
    raw[from].push({ from, to, kind, widthCm });
  };

  for (let level = 0; level < 2; level += 1) {
    const aisleCol = AISLE_COL[level as Level];
    for (let row = 0; row < ROWS; row += 1) {
      for (let col = 0; col < COLS; col += 1) {
        const here = nodeId(level, row, col);
        // 西向：过道断口仅首/末排可绕。
        if (col > 0 && (col !== aisleCol || row === 0 || row === ROWS - 1)) {
          addEdge(here, nodeId(level, row, col - 1), 'flat', 100);
        }
        // 东向。
        if (col < COLS - 1 && (col !== aisleCol - 1 || row === 0 || row === ROWS - 1)) {
          addEdge(here, nodeId(level, row, col + 1), 'flat', 100);
        }
        // 北向脊线：col=10 在 row=5 处缺边，形成 (4,10)->(5,10) 单向门。
        if (row > 0 && col % 5 === 0 && !(col === 10 && row === 5)) {
          addEdge(here, nodeId(level, row - 1, col), 'flat', 100);
        }
        // 南向脊线：col=15 净宽仅 82cm。
        if (row < ROWS - 1 && col % 5 === 0) {
          addEdge(here, nodeId(level, row + 1, col), 'flat', col === 15 ? 82 : 100);
        }
      }
    }
  }

  // 跨层设施（双向有向边各一条）。
  addEdge(nodeId(0, 0, 10), nodeId(1, 0, 10), 'lift', 100);
  addEdge(nodeId(1, 0, 10), nodeId(0, 0, 10), 'lift', 100);
  addEdge(nodeId(0, 0, 1), nodeId(1, 0, 1), 'steps', 100);
  addEdge(nodeId(1, 0, 1), nodeId(0, 0, 1), 'steps', 100);

  // 与样本一致：每个节点的邻接按目标节点号升序，随后按遍历顺序赋通道号。
  const adjacency: Channel[][] = new Array(NODE_COUNT);
  const channels: Channel[] = [];
  const liftChannels: number[] = [];
  const stepsChannels: number[] = [];
  let seq = 0;
  const existsReverse = (e: RawEdge): boolean =>
    raw[e.to].some((r) => r.to === e.from && r.kind === e.kind);

  for (let id = 0; id < NODE_COUNT; id += 1) {
    const ordered = [...raw[id]].sort((a, b) => a.to - b.to);
    adjacency[id] = ordered.map((e) => {
      const channel: Channel = {
        no: seq,
        from: e.from,
        to: e.to,
        kind: e.kind,
        widthCm: e.widthCm,
        level: nodes[id].level,
        oneWay: !existsReverse(e),
      };
      seq += 1;
      channels.push(channel);
      if (channel.kind === 'lift') liftChannels.push(channel.no);
      if (channel.kind === 'steps') stepsChannels.push(channel.no);
      return channel;
    });
  }

  return {
    nodes,
    adjacency,
    channels,
    entrances: [nodeId(0, 0, 0), nodeId(1, 0, 0)],
    liftChannels,
    stepsChannels,
    sealedNodeId: SEALED,
  };
}

let singleton: AccessGraph | null = null;

export function accessGraph(): AccessGraph {
  if (!singleton) singleton = buildAccessGraph();
  return singleton;
}

/** 运行时现况：入口选择与升降平台开关。拓扑不变，现况变化通过 revision 单调递增标识。 */
export interface AccessState {
  /** 当前入口序号（0=楼下入口，1=楼上入口）。 */
  entrance: 0 | 1;
  liftClosed: boolean;
  /** 现况版本号：入口/通道状态每次变化 +1，指引与交付凭据都携带该版本。 */
  revision: number;
}

export interface RouteOptions {
  liftClosed: boolean;
  /** 诊断用：放宽净宽门槛。 */
  minWidthCm: number;
  /** 诊断用：允许台阶通道。 */
  allowSteps: boolean;
}

const STRICT_OPTIONS = (liftClosed: boolean): RouteOptions => ({
  liftClosed,
  minWidthCm: WHEELCHAIR_MIN_WIDTH_CM,
  allowSteps: false,
});

export interface RawRoute {
  nodes: number[];
  channels: Channel[];
  /** 扫描过的通道数（诊断/遥测用）。 */
  explored: number;
  distanceMeters: number;
}

function isUsable(channel: Channel, opts: RouteOptions): boolean {
  if (channel.kind === 'steps' && !opts.allowSteps) return false;
  if (channel.kind === 'lift' && opts.liftClosed) return false;
  if (channel.widthCm < opts.minWidthCm) return false;
  return true;
}

/**
 * 按通道号顺序展开的 BFS 最短路。
 * 邻接表已按通道号升序，队列先入先出：等距离节点中通道号更小的前驱先定居，
 * 因此回溯出的路径天然满足“距离相同按通道号顺序选择”。
 */
export function findRawRoute(
  graph: AccessGraph,
  start: number,
  target: number,
  opts: RouteOptions,
): RawRoute | null {
  if (start === target) {
    return { nodes: [start], channels: [], explored: 0, distanceMeters: 0 };
  }
  const predecessor = new Int32Array(NODE_COUNT).fill(-1);
  const viaChannel = new Int32Array(NODE_COUNT).fill(-1);
  predecessor[start] = start;
  const queue = new Int32Array(NODE_COUNT);
  let head = 0;
  let tail = 0;
  queue[tail] = start;
  tail += 1;
  let explored = 0;
  let found = false;
  while (head < tail) {
    const current = queue[head];
    head += 1;
    if (current === target) {
      found = true;
      break;
    }
    for (const channel of graph.adjacency[current]) {
      explored += 1;
      if (predecessor[channel.to] !== -1) continue;
      if (!isUsable(channel, opts)) continue;
      predecessor[channel.to] = current;
      viaChannel[channel.to] = channel.no;
      queue[tail] = channel.to;
      tail += 1;
    }
  }
  if (!found && predecessor[target] === -1) return null;

  const nodes: number[] = [];
  const channels: Channel[] = [];
  let cursor = target;
  while (cursor !== start) {
    nodes.push(cursor);
    const channelNo = viaChannel[cursor];
    channels.push(graph.channels[channelNo]);
    cursor = predecessor[cursor];
  }
  nodes.push(start);
  nodes.reverse();
  channels.reverse();
  return { nodes, channels, explored, distanceMeters: channels.length };
}

export type Heading = 'east' | 'south' | 'west' | 'north' | 'cross-level';

function headingBetween(a: number, b: number): Heading {
  const pa = positionOf(a);
  const pb = positionOf(b);
  if (pa.level !== pb.level) return 'cross-level';
  if (pb.col > pa.col) return 'east';
  if (pb.col < pa.col) return 'west';
  if (pb.row > pa.row) return 'south';
  return 'north';
}

const HEADING_TEXT: Record<Heading, string> = {
  east: '向东',
  south: '向南',
  west: '向西',
  north: '向北',
  'cross-level': '跨层',
};

/** 顺时针方位角，用于把方位变化翻译成左转/右转/掉头。 */
const HEADING_DEG: Record<Exclude<Heading, 'cross-level'>, number> = {
  east: 0,
  south: 90,
  west: 180,
  north: 270,
};

export type Turn = 'straight' | 'left' | 'right' | 'uturn' | 'lift';

function turnBetween(
  prev: Heading,
  next: Heading,
  nextKind: ChannelKind,
): Turn {
  if (nextKind === 'lift' || prev === 'cross-level' || next === 'cross-level') return 'lift';
  const delta = ((HEADING_DEG[next] - HEADING_DEG[prev as Exclude<Heading, 'cross-level'>] + 360) % 360);
  if (delta === 0) return 'straight';
  if (delta === 90) return 'right';
  if (delta === 270) return 'left';
  return 'uturn';
}

const TURN_TEXT: Record<Turn, string> = {
  straight: '直行',
  left: '左转',
  right: '右转',
  uturn: '掉头',
  lift: '换乘升降平台',
};

export interface TurnSegment {
  /** 段序号（从 1 开始）。 */
  index: number;
  heading: Heading;
  kind: ChannelKind;
  /** 该段连续通行的米数（每条边 1 米）。 */
  meters: number;
  /** 组成该段的通道号（逐段口播与“需重新确认路段”核对用）。 */
  channelNos: number[];
  /** 段起点/终点节点 id（图上转向标注用）。 */
  startNodeId: number;
  endNodeId: number;
  /** 相对上一段的转向；第一段为 straight。 */
  turn: Turn;
  /** 段内是否含净宽不足通道（严格轮椅路线中恒为 false）。 */
  narrow: boolean;
  level: Level;
}

export interface GuidanceRoute {
  entrance: 0 | 1;
  target: { level: Level; row: number; col: number };
  distanceMeters: number;
  nodes: number[];
  channels: Channel[];
  segments: TurnSegment[];
  /** 可直接口播的逐段指引（含转向与距离）。 */
  instructions: string[];
  explored: number;
  usesLift: boolean;
  /** 计算该指引时的现况版本。 */
  revision: number;
}

export type UnreachableCode =
  | 'sealed'
  | 'lift-closed'
  | 'steps-only'
  | 'narrow-only'
  | 'no-route';

export interface UnreachableReason {
  code: UnreachableCode;
  text: string;
}

export type Guidance =
  | { status: 'reachable'; route: GuidanceRoute; alternate: null; revision: number }
  | {
      status: 'unreachable';
      target: { level: Level; row: number; col: number };
      reasons: UnreachableReason[];
      /** 另一入口可达时的新指引；售票员应改发该入口的指引。 */
      alternate: { entrance: 0 | 1; route: GuidanceRoute } | null;
      revision: number;
    };

function toGuidanceRoute(
  graph: AccessGraph,
  raw: RawRoute,
  entrance: 0 | 1,
  target: { level: Level; row: number; col: number },
  revision: number,
): GuidanceRoute {
  const segments: TurnSegment[] = [];
  for (let i = 0; i < raw.channels.length; i += 1) {
    const channel = raw.channels[i];
    const prevNode = raw.nodes[i];
    const nextNode = raw.nodes[i + 1];
    const heading = headingBetween(prevNode, nextNode);
    const last = segments[segments.length - 1];
    if (last && last.heading === heading && last.kind === channel.kind && last.level === channel.level) {
      last.meters += 1;
      last.channelNos.push(channel.no);
      last.endNodeId = nextNode;
      last.narrow = last.narrow || channel.widthCm < WHEELCHAIR_MIN_WIDTH_CM;
    } else {
      const turn = last ? turnBetween(last.heading, heading, channel.kind) : 'straight';
      segments.push({
        index: segments.length + 1,
        heading,
        kind: channel.kind,
        meters: 1,
        channelNos: [channel.no],
        startNodeId: prevNode,
        endNodeId: nextNode,
        turn,
        narrow: channel.widthCm < WHEELCHAIR_MIN_WIDTH_CM,
        level: channel.level,
      });
    }
  }

  const instructions: string[] = [];
  segments.forEach((seg, i) => {
    const where = `第${i + 1}段`;
    if (seg.kind === 'lift') {
      const targetLevel = seg.level === 0 ? '楼上' : '楼下';
      instructions.push(`${where}：在 col 10 井道乘升降平台到${targetLevel}（${seg.meters} 米）`);
      return;
    }
    const verb = i === 0 ? `${HEADING_TEXT[seg.heading]}直行` : TURN_TEXT[seg.turn];
    const narrowNote = seg.narrow ? '（含净宽不足通道，轮椅不可用）' : '';
    instructions.push(`${where}：${verb}${HEADING_TEXT[seg.heading]}通道 ${seg.meters} 米${narrowNote}`);
  });
  const lastNode = raw.nodes[raw.nodes.length - 1];
  instructions.push(
    `到达 ${positionOf(lastNode).level === 1 ? '楼上' : '楼下'}第${target.row + 1}排第${target.col + 1}号所属走道端点，接入座位`,
  );

  return {
    entrance,
    target,
    distanceMeters: raw.distanceMeters,
    nodes: raw.nodes,
    channels: raw.channels,
    segments,
    instructions,
    explored: raw.explored,
    usesLift: raw.channels.some((c) => c.kind === 'lift'),
    revision,
  };
}

/** 不可达诊断：逐项放宽约束，定位真正阻断轮椅的原因。 */
function diagnose(
  graph: AccessGraph,
  start: number,
  targetNode: number,
  state: AccessState,
): UnreachableReason[] {
  const reasons: UnreachableReason[] = [];
  const target = graph.nodes[targetNode];
  if (target.sealed) {
    reasons.push({
      code: 'sealed',
      text: `目标座所在节点（楼上第${target.row + 1}排第${target.col + 1}号）封闭，未接入任何通道，两个入口都没有轮椅路线`,
    });
  }

  const strict = findRawRoute(graph, start, targetNode, STRICT_OPTIONS(state.liftClosed));
  if (strict) return reasons; // 理论上不会进入诊断（调用方已确认不可达），防御性返回。

  const withLiftOpen = state.liftClosed
    ? findRawRoute(graph, start, targetNode, STRICT_OPTIONS(false))
    : null;
  const withWidthRelaxed = findRawRoute(graph, start, targetNode, {
    liftClosed: state.liftClosed,
    minWidthCm: 0,
    allowSteps: false,
  });
  const withSteps = findRawRoute(graph, start, targetNode, {
    liftClosed: state.liftClosed,
    minWidthCm: WHEELCHAIR_MIN_WIDTH_CM,
    allowSteps: true,
  });
  const fullyRelaxed = findRawRoute(graph, start, targetNode, {
    liftClosed: false,
    minWidthCm: 0,
    allowSteps: true,
  });

  if (withLiftOpen) {
    reasons.push({
      code: 'lift-closed',
      text: '升降平台已关闭：通往目标楼层的唯一无障碍跨层设施停用，余下跨层通道只有台阶，轮椅无法通行',
    });
  }
  if (withSteps && !withLiftOpen) {
    reasons.push({
      code: 'steps-only',
      text: '仅剩含台阶的路线可到达，台阶通道禁止轮椅通行，没有无台阶替代路线',
    });
  }
  if (withWidthRelaxed && !withLiftOpen) {
    reasons.push({
      code: 'narrow-only',
      text: '必经通道净宽不足 90 厘米（col 15 脊线仅 82 厘米），轮椅无法通过且无等宽替代路线',
    });
  }
  if (!fullyRelaxed && !target.sealed) {
    reasons.push({
      code: 'no-route',
      text: '当前入口与目标之间不存在连通通道（单向门/断道隔离），轮椅无法到达',
    });
  }
  if (reasons.length === 0) {
    reasons.push({ code: 'no-route', text: '当前入口没有满足净宽与无台阶要求的轮椅路线' });
  }
  return reasons;
}

/**
 * 由同一份现况生成指引：先查当前入口；不可达时给出原因并自动试算另一入口，
 * 若另一入口可达则附上改走入口的完整新指引。
 */
export function planGuidance(
  graph: AccessGraph,
  state: AccessState,
  target: { level: Level; row: number; col: number },
): Guidance {
  const targetNode = nodeId(target.level, target.row, target.col);
  const start = graph.entrances[state.entrance];
  const strict = findRawRoute(graph, start, targetNode, STRICT_OPTIONS(state.liftClosed));

  if (strict) {
    return {
      status: 'reachable',
      route: toGuidanceRoute(graph, strict, state.entrance, target, state.revision),
      alternate: null,
      revision: state.revision,
    };
  }

  const reasons = diagnose(graph, start, targetNode, state);
  const otherEntrance = (state.entrance === 0 ? 1 : 0) as 0 | 1;
  const otherStart = graph.entrances[otherEntrance];
  const otherRoute = findRawRoute(graph, otherStart, targetNode, STRICT_OPTIONS(state.liftClosed));

  return {
    status: 'unreachable',
    target,
    reasons,
    alternate: otherRoute
      ? {
          entrance: otherEntrance,
          route: toGuidanceRoute(graph, otherRoute, otherEntrance, target, state.revision),
        }
      : null,
    revision: state.revision,
  };
}

/**
 * 现况变化后，上一版指引中不再可用、售票员必须重新确认的通道路段数：
 * 旧路线用到的通道在新现况下失效（关闭/净宽/台阶）即计数；
 * 首查没有旧指引时为 0。
 */
export function countInvalidatedChannels(
  graph: AccessGraph,
  previous: GuidanceRoute | null,
  state: AccessState,
): number {
  if (!previous) return 0;
  const opts = STRICT_OPTIONS(state.liftClosed);
  return previous.channels.filter((c) => !isUsable(graph.channels[c.no], opts)).length;
}

/** 图上叠加用：取出路线在指定楼层的折线节点（跨层段在两层各自画到井道口）。 */
export function routeNodesOnLevel(route: GuidanceRoute, level: Level): number[] {
  return route.nodes.filter((n) => positionOf(n).level === level);
}
