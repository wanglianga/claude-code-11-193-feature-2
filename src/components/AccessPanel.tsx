import {
  type AccessState,
  type Guidance,
  type GuidanceRoute,
} from '../model/access';
import { seatKey, type Level } from '../model/theatre';

interface AccessPanelProps {
  access: AccessState;
  target: { level: Level; row: number; col: number } | null;
  guidance: Guidance | null;
  /** 已交付凭据；revision 与当前现况不一致时表示旧指引已停用。 */
  issued: { revision: number; text: string } | null;
  lastWaitMs: number | null;
  invalidatedChannels: number;
  onSwitchEntrance: () => void;
  onToggleLift: () => void;
  onPickTarget: (level: Level, row: number, col: number) => void;
  onAcceptAlternate: (entrance: 0 | 1) => void;
  onIssue: () => void;
}

const LEVEL_TEXT = (level: Level): string => (level === 0 ? '楼下' : '楼上');

/** 与复现附件一致的七个固定目标，覆盖楼下、楼上、单向门绕行与封闭不可达。 */
const FIXED_TARGETS: { level: Level; row: number; col: number; tag: string }[] = [
  { level: 0, row: 1, col: 18, tag: '楼下近座' },
  { level: 0, row: 5, col: 45, tag: '楼下过道侧' },
  { level: 0, row: 15, col: 26, tag: '楼下深处' },
  { level: 1, row: 6, col: 4, tag: '楼上轮椅位' },
  { level: 1, row: 9, col: 15, tag: '单向门绕行区' },
  { level: 1, row: 12, col: 40, tag: '楼上远端' },
  { level: 1, row: 17, col: 67, tag: '封闭不可达' },
];

function RouteDetail({ route, accent }: { route: GuidanceRoute; accent?: boolean }) {
  return (
    <div className={`route-detail${accent ? ' route-alternate' : ''}`}>
      <p className="route-summary">
        {accent ? '改走' : ''}入口 {route.entrance + 1}（{route.entrance === 0 ? '楼下' : '楼上'}入口）
        → {LEVEL_TEXT(route.target.level)}第{route.target.row + 1}排第{route.target.col + 1}号，
        最短可通行步行距离 <strong>{route.distanceMeters} 米</strong>，共 {route.segments.length} 个转向段
        {route.usesLift ? '，含升降平台跨层' : ''}。
      </p>
      <ol className="route-steps">
        {route.instructions.map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ol>
      <p className="route-channels">
        途经通道号：{route.channels.map((c) => c.no).join('、')}
      </p>
    </div>
  );
}

export function AccessPanel(props: AccessPanelProps) {
  const {
    access,
    target,
    guidance,
    issued,
    lastWaitMs,
    invalidatedChannels,
    onSwitchEntrance,
    onToggleLift,
    onPickTarget,
    onAcceptAlternate,
    onIssue,
  } = props;

  const issuedStale = issued !== null && issued.revision !== access.revision;
  const issueEnabled =
    guidance?.status === 'reachable' && guidance.revision === access.revision;

  return (
    <section className="access-panel" aria-label="轮椅通行指引">
      <h2>轮椅通行指引</h2>

      <div className="access-controls" role="group" aria-label="通行现况">
        <button
          id="access-entrance"
          type="button"
          className={access.entrance === 0 ? 'access-btn active' : 'access-btn'}
          aria-pressed={access.entrance === 0}
          onClick={onSwitchEntrance}
        >
          当前：入口 {access.entrance + 1}（{access.entrance === 0 ? '楼下' : '楼上'}入口）· 点击切换
        </button>
        <button
          id="access-lift"
          type="button"
          className={access.liftClosed ? 'access-btn danger active' : 'access-btn'}
          aria-pressed={access.liftClosed}
          onClick={onToggleLift}
        >
          升降平台：{access.liftClosed ? '已关闭（停用）' : '运行中'} · 点击{access.liftClosed ? '恢复' : '关闭'}
        </button>
        <span className="access-revision" id="access-revision">
          现况版本 #{access.revision}
        </span>
      </div>

      <div className="access-targets" role="group" aria-label="固定目标">
        {FIXED_TARGETS.map((t) => {
          const key = seatKey(t.level, t.row, t.col);
          const active = target !== null && seatKey(target.level, target.row, target.col) === key;
          return (
            <button
              key={key}
              type="button"
              data-access-target={key}
              className={active ? 'access-btn target active' : 'access-btn target'}
              aria-pressed={active}
              onClick={() => onPickTarget(t.level, t.row, t.col)}
            >
              {t.tag}
              <small>
                {LEVEL_TEXT(t.level)} {t.row + 1}排{t.col + 1}号
              </small>
            </button>
          );
        })}
      </div>

      <output
        id="access-status"
        className={`access-status ${guidance?.status === 'unreachable' ? 'is-error' : guidance?.status === 'reachable' ? 'is-ok' : ''}`}
        role="status"
        aria-live="assertive"
      >
        {!guidance && '点选座席或上方固定目标，按当前入口与通道现况给出轮椅路线。'}
        {guidance?.status === 'reachable' && (
          <RouteDetail route={guidance.route} />
        )}
        {guidance?.status === 'unreachable' && (
          <div className="unreachable">
            <p className="unreachable-title">
              入口 {access.entrance + 1} 无法到达
              {LEVEL_TEXT(guidance.target.level)}第{guidance.target.row + 1}排第{guidance.target.col + 1}号
            </p>
            <ul className="unreachable-reasons">
              {guidance.reasons.map((r, i) => (
                <li key={i} data-reason-code={r.code}>{r.text}</li>
              ))}
            </ul>
            {guidance.alternate ? (
              <div className="alternate-box">
                <p className="alternate-title">
                  另一入口可达：请改从入口 {guidance.alternate.entrance + 1} 入场，新指引如下（旧入口指引不可继续发给观众）。
                </p>
                <RouteDetail route={guidance.alternate.route} accent />
                <button
                  id="access-use-alternate"
                  type="button"
                  className="primary"
                  onClick={() => onAcceptAlternate(guidance.alternate!.entrance)}
                >
                  改用入口 {guidance.alternate.entrance + 1} 并切换现况
                </button>
              </div>
            ) : (
              <p className="no-alternate">两个入口均无轮椅可通行路线，不能交付指引。</p>
            )}
          </div>
        )}
      </output>

      <div className="access-footer">
        <button
          id="access-issue"
          type="button"
          className="primary"
          disabled={!issueEnabled}
          onClick={onIssue}
        >
          交付当前指引
        </button>
        <span className="access-meta" id="access-meta">
          最近计算等待：{lastWaitMs === null ? '—' : `${lastWaitMs.toFixed(1)} ms`}
          ｜现况变化后需重新确认的通道路段：{invalidatedChannels} 条
        </span>
      </div>

      <output id="access-receipt" className={`access-receipt${issuedStale ? ' stale' : ''}`} aria-live="polite">
        {issued === null
          ? '尚未交付指引。'
          : issuedStale
            ? `【已停用·现况已变化】${issued.text}`
            : `【已交付·现况版本 #${issued.revision}】${issued.text}`}
      </output>
    </section>
  );
}
