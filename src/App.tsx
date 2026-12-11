import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SeatMap, type SeatMapHandle } from './components/SeatMap';
import { AccessPanel } from './components/AccessPanel';
import { telemetry } from './telemetry';
import {
  AISLE_AFTER_COL,
  WHEELCHAIR,
  deriveGroups,
  groupKeysContaining,
  isCrossAisleAdjacency,
  loadReserved,
  parseSeatKey,
  persistReserved,
  seatKey,
  wheelchairPairKeys,
  type Level,
} from './model/theatre';
import {
  accessGraph,
  countInvalidatedChannels,
  planGuidance,
  positionOf,
  type AccessState,
  type Guidance,
  type GuidanceRoute,
} from './model/access';
import type { GuidanceRecord } from './telemetry';

type Tone = 'info' | 'success' | 'error';

const LEVEL_NAME: Record<Level, string> = { 0: '楼下', 1: '楼上' };

export default function App() {
  const [level, setLevel] = useState<Level>(0);
  const [focus, setFocus] = useState({ row: 0, col: 0 });
  const [selection, setSelection] = useState<string[]>([]);
  const [reserved, setReserved] = useState<Set<string>>(() => loadReserved());
  const [message, setMessage] = useState('冷开完成：全场两层 9120 座已就绪。可拖图、点选或用方向键移动。');
  const [tone, setTone] = useState<Tone>('info');

  // ---- 轮椅通行指引状态 ----
  const graph = useMemo(() => accessGraph(), []);
  const [access, setAccess] = useState<AccessState>({ entrance: 0, liftClosed: false, revision: 0 });
  const [accessTarget, setAccessTarget] = useState<{ level: Level; row: number; col: number } | null>(null);
  const [guidance, setGuidance] = useState<Guidance | null>(null);
  const [issued, setIssued] = useState<{ revision: number; text: string } | null>(null);
  const [lastWaitMs, setLastWaitMs] = useState<number | null>(null);
  const [invalidated, setInvalidated] = useState(0);
  const accessRef = useRef(access);
  accessRef.current = access;
  /** 上一版可交付路线，用于统计现况变化后失效的通道路段数。 */
  const lastRouteRef = useRef<GuidanceRoute | null>(null);
  const firstQueryDoneRef = useRef(false);
  /** 每次指引计算的事件起点；layout effect 在结果提交 DOM 时据此算 readyMs。 */
  const guidanceStartRef = useRef<number | null>(null);
  const guidanceRef = useRef<Guidance | null>(null);
  guidanceRef.current = guidance;
  const accessTargetRef = useRef(accessTarget);
  accessTargetRef.current = accessTarget;
  const invalidatedRef = useRef(invalidated);
  invalidatedRef.current = invalidated;
  const issuedRef = useRef(issued);
  issuedRef.current = issued;

  const mapRef = useRef<SeatMapHandle | null>(null);
  const windowReadoutRef = useRef<HTMLParagraphElement | null>(null);
  const rowInputRef = useRef<HTMLInputElement | null>(null);

  const reservedRef = useRef(reserved);
  reservedRef.current = reserved;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const levelRef = useRef(level);
  levelRef.current = level;
  const focusRef = useRef(focus);
  focusRef.current = focus;

  // 预留集合变化即持久化（键格式与复现附件 theatre-reserved 完全兼容）。
  useEffect(() => {
    persistReserved(reserved);
  }, [reserved]);

  // 供验收脚本/控制台读取真实状态与遥测。
  useEffect(() => {
    window.__SEAT_DESK__ = {
      telemetry,
      getReserved: () => [...reservedRef.current],
      getSelection: () => [...selectionRef.current],
      getFocus: () => ({ level: levelRef.current, ...focusRef.current }),
      getAccess: () => {
        const a = accessRef.current;
        const g = guidanceRef.current;
        const activeRoute = g?.status === 'reachable' ? g.route : (g?.status === 'unreachable' ? (g.alternate?.route ?? null) : null);
        return {
          revision: a.revision,
          entrance: a.entrance,
          liftClosed: a.liftClosed,
          targetKey: accessTargetRef.current
            ? seatKey(accessTargetRef.current.level, accessTargetRef.current.row, accessTargetRef.current.col)
            : null,
          status: g ? g.status : 'idle',
          alternateEntrance: g?.status === 'unreachable' ? (g.alternate?.entrance ?? null) : null,
          distanceMeters: activeRoute?.distanceMeters ?? null,
          segmentCount: activeRoute?.segments.length ?? 0,
          invalidatedChannels: invalidatedRef.current,
          deliveredRevision: issuedRef.current?.revision ?? null,
        };
      },
      getAccessGuidance: () => {
        const g = guidanceRef.current;
        if (!g) return null;
        const serialize = (r: GuidanceRoute) => ({
          entrance: r.entrance,
          distanceMeters: r.distanceMeters,
          nodeIds: r.nodes,
          channels: r.channels.map((c) => ({
            no: c.no, from: c.from, to: c.to, kind: c.kind, widthCm: c.widthCm, oneWay: c.oneWay,
          })),
          segments: r.segments.map((s) => ({
            index: s.index, heading: s.heading, kind: s.kind, meters: s.meters, turn: s.turn, channelNos: s.channelNos,
            from: positionOf(s.startNodeId), to: positionOf(s.endNodeId),
          })),
          instructions: r.instructions,
          usesLift: r.usesLift,
        });
        return {
          revision: g.revision,
          status: g.status,
          reasonCodes: g.status === 'unreachable' ? g.reasons.map((r) => r.code) : [],
          route: g.status === 'reachable' ? serialize(g.route) : null,
          alternate: g.status === 'unreachable' && g.alternate ? {
            ...serialize(g.alternate.route),
            entrance: g.alternate.entrance,
          } : null,
        };
      },
    };
  }, []);

  const groups = useMemo(() => deriveGroups(reserved), [reserved]);

  /**
   * 由同一份现况计算轮椅指引并落遥测。所有指引都在事件处理中同步完成，
   * 入口/平台/目标变化后的下一帧即展示新现况的结果，旧指引随 revision 失配自动停用。
   */
  const computeGuidance = useCallback((
    nextAccess: AccessState,
    target: { level: Level; row: number; col: number },
    scene: 'first' | 'neighbor' | 'graph-change' | 'recheck',
  ): Guidance => {
    const startedAt = performance.now();
    guidanceStartRef.current = startedAt;
    const result = planGuidance(graph, nextAccess, target);
    const waitMs = performance.now() - startedAt;
    const activeRoute =
      result.status === 'reachable' ? result.route : (result.alternate?.route ?? null);
    const invalidatedChannels = countInvalidatedChannels(graph, lastRouteRef.current, nextAccess);
    lastRouteRef.current = activeRoute;
    firstQueryDoneRef.current = true;

    setGuidance(result);
    setLastWaitMs(waitMs);
    setInvalidated(invalidatedChannels);

    const record: Omit<GuidanceRecord, 'seq' | 'at'> = {
      scene,
      revision: nextAccess.revision,
      entrance: nextAccess.entrance,
      liftClosed: nextAccess.liftClosed,
      targetKey: seatKey(target.level, target.row, target.col),
      status: result.status,
      alternateEntrance: result.status === 'unreachable' ? (result.alternate?.entrance ?? null) : null,
      distanceMeters: activeRoute?.distanceMeters ?? null,
      segmentCount: activeRoute?.segments.length ?? 0,
      explored: result.status === 'reachable' ? result.route.explored : result.alternate?.route.explored ?? 0,
      invalidatedChannels,
      waitMs,
    };
    telemetry.recordGuidance(record);
    return result;
  }, [graph]);

  // 指引结果提交到 DOM 的时刻回填 readyMs：题面“变化后 450ms 内看到结果”的应用内测量，
  // 不含 Playwright 鼠标 actionability 等测试驱动开销。
  const stampedSeqRef = useRef(-1);
  useLayoutEffect(() => {
    const start = guidanceStartRef.current;
    const recs = telemetry.guidance;
    const last = recs[recs.length - 1];
    if (start !== null && last && last.seq !== stampedSeqRef.current) {
      stampedSeqRef.current = last.seq;
      last.readyMs = performance.now() - start;
      guidanceStartRef.current = null;
    }
  });

  /** 选中一个轮椅目标：座图切到目标楼层并聚焦，随后按当前现况出指引。 */
  const pickAccessTarget = (targetLevel: Level, row: number, col: number) => {
    const current = accessRef.current;
    const target = { level: targetLevel, row, col };
    setAccessTarget(target);
    if (targetLevel !== levelRef.current) {
      setLevel(targetLevel);
      setSelection([]);
      setFocus({ row, col });
      // 目标揭示由 SeatMap 的切楼 layout effect 在同一提交周期完成，无需额外帧。
    } else {
      setFocus({ row, col });
      mapRef.current?.ensureSeatVisible(row, col);
    }
    const scene = !firstQueryDoneRef.current
      ? 'first'
      : 'neighbor';
    computeGuidance(current, target, scene);
  };

  const switchAccessEntrance = () => {
    const prev = accessRef.current;
    const nextAccess: AccessState = {
      ...prev,
      entrance: (prev.entrance === 0 ? 1 : 0) as 0 | 1,
      revision: prev.revision + 1,
    };
    setAccess(nextAccess);
    if (accessTarget) computeGuidance(nextAccess, accessTarget, 'graph-change');
  };

  const toggleLift = () => {
    const prev = accessRef.current;
    const nextAccess: AccessState = {
      ...prev,
      liftClosed: !prev.liftClosed,
      revision: prev.revision + 1,
    };
    setAccess(nextAccess);
    if (accessTarget) computeGuidance(nextAccess, accessTarget, 'graph-change');
  };

  const acceptAlternateEntrance = (entrance: 0 | 1) => {
    const prev = accessRef.current;
    if (prev.entrance === entrance || !accessTarget) return;
    const nextAccess: AccessState = { ...prev, entrance, revision: prev.revision + 1 };
    setAccess(nextAccess);
    computeGuidance(nextAccess, accessTarget, 'graph-change');
  };

  const issueGuidance = () => {
    if (!guidance || guidance.status !== 'reachable') return;
    if (guidance.revision !== accessRef.current.revision) return; // 现况已变，禁止交付旧指引
    const r = guidance.route;
    const text =
      `入口${r.entrance + 1} 至${r.target.level === 1 ? '楼上' : '楼下'}第${r.target.row + 1}排第${r.target.col + 1}号 ` +
      `${r.distanceMeters}米：${r.instructions.join('；')}`;
    setIssued({ revision: r.revision, text });
  };

  /**
   * 座图点座统一入口：保留原有预留核对逻辑，同时“每次点座”按当前现况
   * 给出该座的轮椅指引（已预留座也照常出指引）。引用稳定，避免击穿 SeatButton memo。
   */

  /** 切楼：清空当前未确认选择、焦点回到该层首排首座；SeatMap 同步把画面归零。 */
  const switchLevel = (next: Level) => {
    if (next === level) {
      // 重复点击当前楼层也把画面与焦点复位到首排，便于重现“楼下首排”起点。
      setFocus({ row: 0, col: 0 });
      mapRef.current?.jumpTo(0, 0, 'button');
      return;
    }
    setLevel(next);
    setSelection([]);
    setFocus({ row: 0, col: 0 });
    setTone('info');
    setMessage(`已切换到${LEVEL_NAME[next]}：两层同号座位与过道位置独立，当前显示的是${LEVEL_NAME[next]}座席图。`);
  };

  /** 点选/键盘 Enter 统一入口：负责焦点、已留拦截、轮椅成对、跨过道拒绝、普通连座累加。 */
  const chooseSeat = useCallback((row: number, col: number) => {
    const lvl = levelRef.current;
    const key = seatKey(lvl, row, col);
    setFocus({ row, col });

    if (reservedRef.current.has(key)) {
      setTone('info');
      setMessage(`${LEVEL_NAME[lvl]} 第${row + 1}排第${col + 1}号已是预留座（棕色），不能重复选择；可用“退回高亮整组”释放。`);
      return;
    }

    const pair = wheelchairPairKeys(lvl, row, col);
    if (pair) {
      const current = selectionRef.current;
      const allSelected = pair.every((k) => current.includes(k));
      if (allSelected) {
        setSelection(current.filter((k) => !pair.includes(k)));
        setTone('info');
        setMessage(`已取消轮椅位与登记陪同位的成对选择（${pair.join('、')}）。`);
      } else {
        const base = current.filter((k) => !pair.includes(k));
        setSelection([...base, ...pair]);
        const w = WHEELCHAIR[lvl];
        setTone('success');
        setMessage(
          `轮椅位与登记陪同位必须成对：已同时加入 ${LEVEL_NAME[lvl]} 第${row + 1}排第${w.col + 1}号(W) 与第${w.companionCol + 1}号(陪同)。`,
        );
      }
      return;
    }

    const current = selectionRef.current;
    if (current.includes(key)) {
      setSelection(current.filter((k) => k !== key));
      setTone('info');
      setMessage(`已取消 ${key} 的选择。`);
      return;
    }

    // 跨过道拒绝：与已选座位列差 1 但分属过道两侧时，即使号码连续也不成组。
    const coord = { level: lvl, row, col };
    const cross = current
      .map(parseSeatKey)
      .find((s) => s !== null && isCrossAisleAdjacency(s, coord));
    if (cross) {
      setTone('error');
      setMessage(
        `跨过道拒绝：${LEVEL_NAME[lvl]} 第${row + 1}排第${cross.col + 1}号与第${col + 1}号分列过道两侧，号码连续也不算连座，不能并入同一组。`,
      );
      return;
    }

    setSelection([...current, key]);
    setTone('success');
    setMessage(`已点选 ${LEVEL_NAME[lvl]} 第${row + 1}排第${col + 1}号（${key}），可继续点选同段相邻座位组成连座。`);
  }, []);

  /**
   * 座图点座统一入口：保留原有预留核对逻辑，同时“每次点座”按当前现况
   * 给出该座的轮椅指引（已预留座也照常出指引）。引用稳定以保住 SeatButton memo。
   */
  const handleSeatSelect = useCallback((row: number, col: number) => {
    chooseSeat(row, col);
    const target = { level: levelRef.current, row, col };
    setAccessTarget(target);
    const scene = !firstQueryDoneRef.current ? 'first' : 'neighbor';
    computeGuidance(accessRef.current, target, scene);
  }, [chooseSeat, computeGuidance]);

  const reserveSelection = () => {
    const current = selectionRef.current;
    if (current.length === 0) {
      setTone('error');
      setMessage('当前没有待确认的座位：请先在座席图上点选一组可一起入场的座位。');
      return;
    }
    const next = new Set(reservedRef.current);
    current.forEach((k) => next.add(k));
    setReserved(next);
    setSelection([]);
    setTone('success');
    setMessage(`已按整组确认预留 ${current.length} 座：${current.join('、')}。记录已写入本浏览器，关页重开仍可核对归属。`);
  };

  /** 退回指定键集合（面板分组按钮使用）。 */
  const releaseKeys = (keys: string[], label?: string) => {
    const next = new Set(reservedRef.current);
    keys.forEach((k) => next.delete(k));
    setReserved(next);
    setTone('success');
    setMessage(`已整组退回${label ? `：${label}` : ''}（${keys.length} 座：${keys.join('、')}），存储与图上标志已同步。`);
  };

  /** 退回当前高亮焦点所在的整组（普通连续段 / 轮椅对）。 */
  const releaseFocusedGroup = () => {
    const lvl = levelRef.current;
    const { row, col } = focusRef.current;
    const key = seatKey(lvl, row, col);
    const pair = wheelchairPairKeys(lvl, row, col);
    const target = pair ?? groupKeysContaining(reservedRef.current, key);
    const hasAny = target.some((k) => reservedRef.current.has(k));
    if (!hasAny) {
      setTone('error');
      setMessage(`高亮位 ${LEVEL_NAME[lvl]} 第${row + 1}排第${col + 1}号 当前未预留，没有可退回的整组。`);
      return;
    }
    const label = pair ? '轮椅位+登记陪同位（成对）' : '同段连续座组';
    releaseKeys(target, label);
  };

  const clearSelection = () => {
    if (selectionRef.current.length === 0) return;
    setSelection([]);
    setTone('info');
    setMessage('已清空当前未确认选择（不影响已预留记录）。');
  };

  const jumpToAisle = () => {
    const lvl = levelRef.current;
    // 复现附件语义：到过道左侧最后一座（楼下 60 号 / 楼上 47 号）。
    mapRef.current?.jumpTo(0, AISLE_AFTER_COL[lvl], 'button');
  };

  const jumpToWheelchair = () => {
    const w = WHEELCHAIR[levelRef.current];
    mapRef.current?.jumpTo(w.row, w.col, 'button');
  };

  const jumpToLastRow = () => {
    mapRef.current?.jumpTo(37, 119, 'button');
  };

  const jumpToRowInput = () => {
    const raw = rowInputRef.current?.value.trim() ?? '';
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 38) {
      setTone('error');
      setMessage('请输入 1–38 之间的排号再跳转。');
      return;
    }
    mapRef.current?.jumpTo(n - 1, focusRef.current.col, 'row-jump');
    setTone('info');
    setMessage(`已跳到第 ${n} 排（保持当前座号 ${focusRef.current.col + 1}）。`);
  };

  return (
    <main className="desk-shell">
      <header className="topbar">
        <h1>剧院满场座席核对与预留台</h1>
        <div className="floor-switch" role="group" aria-label="楼层切换">
          <button
            id="ground"
            type="button"
            className={level === 0 ? 'floor-btn active' : 'floor-btn'}
            aria-pressed={level === 0}
            onClick={() => switchLevel(0)}
          >
            楼下 <span className="floor-meta">38排 · 过道60/61</span>
          </button>
          <button
            id="balcony"
            type="button"
            className={level === 1 ? 'floor-btn active' : 'floor-btn'}
            aria-pressed={level === 1}
            onClick={() => switchLevel(1)}
          >
            楼上 <span className="floor-meta">38排 · 过道47/48</span>
          </button>
        </div>
        <div className="persist-status" id="persist-status" title="预留记录保存在本浏览器 localStorage（键 theatre-reserved）">
          <span className="dot" /> 本地预留 {reserved.size} 座 · 关页保留
        </div>
      </header>

      <div className="toolbar">
        <div className="nav-buttons">
          <button id="centre" type="button" onClick={jumpToAisle}>到过道</button>
          <button id="wheel" type="button" onClick={jumpToWheelchair}>到轮椅位</button>
          <button id="last" type="button" onClick={jumpToLastRow}>跳到末排</button>
          <span className="row-jump">
            <label htmlFor="row-jump">指定排</label>
            <input
              id="row-jump"
              ref={rowInputRef}
              type="number"
              min={1}
              max={38}
              defaultValue={1}
              inputMode="numeric"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  jumpToRowInput();
                }
              }}
            />
            <button id="row-jump-btn" type="button" onClick={jumpToRowInput}>跳到该排</button>
          </span>
        </div>
        <div className="legend" aria-label="图例">
          <span className="legend-item"><i className="swatch sw-normal" />普通座</span>
          <span className="legend-item"><i className="swatch sw-wheel">W</i>轮椅位</span>
          <span className="legend-item"><i className="swatch sw-companion" />陪同位</span>
          <span className="legend-item"><i className="swatch sw-sold" />已预留</span>
          <span className="legend-item"><i className="swatch sw-selected" />本组选中</span>
          <span className="legend-item"><i className="swatch sw-focused" />键盘/焦点</span>
        </div>
      </div>

      <SeatMap
        ref={mapRef}
        level={level}
        focus={focus}
        selection={selection}
        reserved={reserved}
        route={
          guidance?.status === 'reachable'
            ? guidance.route
            : (guidance?.status === 'unreachable' ? (guidance.alternate?.route ?? null) : null)
        }
        windowReadoutRef={windowReadoutRef}
        onFocus={setFocus}
        onSeatSelect={handleSeatSelect}
      />

      <div className="statusbar">
        <p id="coordinates" aria-label="当前楼层与焦点行列（0 基）">
          {level} · {focus.row} · {focus.col}
        </p>
        <p id="window" ref={windowReadoutRef} aria-label="视口滚动位置（格）">0 · 0</p>
        <output id="picked" aria-label="当前选中座位键">{selection.join('、')}</output>
      </div>

      <div className="actionbar">
        <button id="reserve" type="button" className="primary" onClick={reserveSelection}>
          确认预留（整组）
        </button>
        <button id="release" type="button" onClick={releaseFocusedGroup}>
          退回高亮整组
        </button>
        <button id="clear-selection" type="button" onClick={clearSelection}>
          清空选择
        </button>
        <output id="result" className={`result tone-${tone}`} role="status" aria-live="polite">
          {message}
        </output>
      </div>

      <section className="reserved-panel" aria-label="已预留分组记录">
        <h2>已预留分组（同一浏览器重开仍在；按整组退回）</h2>
        <div id="reserved-groups" className="group-list">
          {groups.length === 0 ? (
            <span className="empty-hint">暂无预留：点选连座或轮椅对后点击“确认预留”。</span>
          ) : (
            groups.map((g) => (
              <span className={`group-chip ${g.kind === 'wheelchair-pair' ? 'chip-pair' : ''}`} key={g.id}>
                <span className="group-label">{g.label}</span>
                <span className="group-keys">{g.keys.join('、')}</span>
                <button
                  type="button"
                  className="group-release"
                  data-release-group={g.keys.join(',')}
                  onClick={() => releaseKeys(g.keys, g.label)}
                >
                  退回
                </button>
              </span>
            ))
          )}
        </div>
      </section>

      <AccessPanel
        access={access}
        target={accessTarget}
        guidance={guidance}
        issued={issued}
        lastWaitMs={lastWaitMs}
        invalidatedChannels={invalidated}
        onSwitchEntrance={switchAccessEntrance}
        onToggleLift={toggleLift}
        onPickTarget={pickAccessTarget}
        onAcceptAlternate={acceptAlternateEntrance}
        onIssue={issueGuidance}
      />
    </main>
  );
}
