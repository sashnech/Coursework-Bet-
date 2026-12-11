import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { fmtDateTime, fmtFull, fmtMoney, fmtOdds, marketLabel, outcomeLabel } from '../format';
import { Empty, Pager, Spinner, Status } from '../components/ui';
import type { Bet, Paged } from '../types';

export function BetCard({ b }: { b: Bet }) {
  const { t } = useTranslation();
  return (
    <div className="bet-card">
      <div className="row-between">
        <div className="row">
          <b>{t(`bets.type.${b.type}`)}</b>
          {b.type === 'EXPRESS' && <span className="tag">×{b.selections.length}</span>}
          <span className="muted small">{fmtFull(b.createdAt)}</span>
        </div>
        <Status value={b.status}>{t(`bets.status.${b.status}`)}</Status>
      </div>
      <div className="sels">
        {b.selections.map((s) => (
          <div className="sel" key={s.id}>
            <div style={{ minWidth: 0 }}>
              <Link to={`/event/${s.event.id}`}>{s.event.home} – {s.event.away}</Link>
              {s.event.scoreHome != null && <b className="mono"> {s.event.scoreHome}:{s.event.scoreAway}</b>}
              <div className="small muted">
                {s.event.tournament} · {marketLabel(t, s.market.type, s.market.line, s.event.sport !== 'football')}:{' '}
                <span style={{ color: 'var(--text)' }}>{outcomeLabel(t, s.market.type, s.code, s.market.line)}</span>
              </div>
            </div>
            <b className="mono">{fmtOdds(s.odds)}</b>
            <Status value={s.result}>{t(`bets.result.${s.result}`)}</Status>
          </div>
        ))}
      </div>
      <div className="foot">
        <div><span>{t('bets.stake')}: </span><b>{fmtMoney(b.stake)} VC</b></div>
        <div><span>{t('bets.odds')}: </span><b>{fmtOdds(b.totalOdds)}</b></div>
        {b.status === 'PENDING' ? (
          <div><span>{t('bets.potential')}: </span><b className="ok">{fmtMoney(b.potentialWin)} VC</b></div>
        ) : (
          <div><span>{t('bets.payout')}: </span><b className={b.payout ? 'ok' : ''}>{fmtMoney(b.payout)} VC</b></div>
        )}
      </div>
    </div>
  );
}

/** історія ставок і статистика гравця */
export function BetsPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'history' | 'stats'>('history');
  return (
    <>
      <div className="page-head">
        <h1>{t('bets.title')}</h1>
        <div className="tabs">
          <button className={`tab ${tab === 'history' ? 'on' : ''}`} onClick={() => setTab('history')}>{t('bets.history')}</button>
          <button className={`tab ${tab === 'stats' ? 'on' : ''}`} onClick={() => setTab('stats')}>{t('bets.stats')}</button>
        </div>
      </div>
      {tab === 'history' ? <History /> : <Stats />}
    </>
  );
}

function History() {
  const { t } = useTranslation();
  const [f, setF] = useState({ status: '', type: '', from: '', to: '', page: 1 });
  const { data, isLoading } = useQuery({
    queryKey: ['bets', f],
    queryFn: () =>
      api<Paged<Bet>>('/bets', {
        query: { ...f, from: f.from || undefined, to: f.to ? `${f.to}T23:59:59` : undefined },
      }),
    placeholderData: keepPreviousData,
  });
  const upd = (k: string, v: string) => setF({ ...f, [k]: v, page: 1 });
  return (
    <>
      <div className="filters">
        <select className="inline-input" value={f.status} onChange={(e) => upd('status', e.target.value)}>
          <option value="">{t('common.all')}</option>
          {['PENDING', 'WON', 'LOST', 'REFUNDED'].map((s) => (
            <option key={s} value={s}>{t(`bets.status.${s}`)}</option>
          ))}
        </select>
        <select className="inline-input" value={f.type} onChange={(e) => upd('type', e.target.value)}>
          <option value="">{t('common.all')}</option>
          <option value="SINGLE">{t('bets.type.SINGLE')}</option>
          <option value="EXPRESS">{t('bets.type.EXPRESS')}</option>
        </select>
        <span className="muted small">{t('common.from')}</span>
        <input className="inline-input" type="date" value={f.from} onChange={(e) => upd('from', e.target.value)} />
        <span className="muted small">{t('common.to')}</span>
        <input className="inline-input" type="date" value={f.to} onChange={(e) => upd('to', e.target.value)} />
      </div>
      {isLoading ? <Spinner /> : !data?.items.length ? <Empty>{t('bets.empty')}</Empty> : data.items.map((b) => <BetCard key={b.id} b={b} />)}
      {data && <Pager page={f.page} total={data.total} pageSize={data.pageSize} onPage={(p) => setF({ ...f, page: p })} />}
    </>
  );
}

interface StatsData {
  count: number;
  pending: number;
  won: number;
  lost: number;
  refunded: number;
  winRate: number;
  avgOdds: number;
  staked: number;
  returned: number;
  profit: number;
  bySport: { sport: string; count: number; staked: number; profit: number }[];
  balanceHistory: { date: string; balance: number }[];
}

function Stats() {
  const { t } = useTranslation();
  const [range, setRange] = useState({ from: '', to: '' });
  const { data } = useQuery({
    queryKey: ['bets', 'stats', range],
    queryFn: () => api<StatsData>('/bets/stats', { query: { from: range.from || undefined, to: range.to ? `${range.to}T23:59:59` : undefined } }),
  });
  if (!data) return <Spinner />;
  return (
    <div className="stack">
      <div className="filters" style={{ marginBottom: 0 }}>
        <span className="muted small">{t('common.from')}</span>
        <input className="inline-input" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        <span className="muted small">{t('common.to')}</span>
        <input className="inline-input" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
      </div>
      <div className="grid4">
        <div className="stat"><div className="k">{t('bets.count')}</div><div className="v">{data.count}</div><div className="small muted">{t('bets.pending')}: {data.pending}</div></div>
        <div className="stat"><div className="k">{t('bets.winRate')}</div><div className="v">{data.winRate}%</div><div className="small muted">{data.won} / {data.won + data.lost}</div></div>
        <div className="stat"><div className="k">{t('bets.avgOdds')}</div><div className="v">{fmtOdds(data.avgOdds)}</div></div>
        <div className="stat"><div className="k">{t('bets.profit')}</div><div className={`v ${data.profit >= 0 ? 'ok' : 'err'}`}>{data.profit > 0 ? '+' : ''}{fmtMoney(data.profit)}</div><div className="small muted">{t('bets.staked')}: {fmtMoney(data.staked)}</div></div>
      </div>
      <div className="grid2">
        <div className="card">
          <h3>{t('bets.balanceChart')}</h3>
          <BalanceChart points={data.balanceHistory} />
        </div>
        <div className="card">
          <h3>{t('bets.bySport')}</h3>
          {data.bySport.length === 0 ? (
            <Empty>{t('bets.empty')}</Empty>
          ) : (
            <table>
              <thead><tr><th></th><th className="right">{t('bets.count')}</th><th className="right">{t('bets.staked')}</th><th className="right">{t('bets.profit')}</th></tr></thead>
              <tbody>
                {data.bySport.map((r) => (
                  <tr key={r.sport}>
                    <td>{t(`sports.${r.sport}`, r.sport)}</td>
                    <td className="right mono">{r.count}</td>
                    <td className="right mono">{fmtMoney(r.staked)}</td>
                    <td className={`right mono ${r.profit >= 0 ? 'ok' : 'err'}`}>{fmtMoney(r.profit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

/** простий лінійний графік балансу на SVG, без сторонніх бібліотек */
function BalanceChart({ points }: { points: { date: string; balance: number }[] }) {
  const { t } = useTranslation();
  if (points.length === 0) return <Empty>{t('bets.empty')}</Empty>;
  const pts = points.length === 1 ? [points[0], points[0]] : points;
  const W = 400, H = 150, P = 6;
  const vals = pts.map((p) => p.balance);
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const xy = pts.map((p, i) => [P + (i / (pts.length - 1)) * (W - 2 * P), H - P - ((p.balance - min) / span) * (H - 2 * P)]);
  const d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return (
    <>
      <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <path d={`${d} L${W - P},${H} L${P},${H} Z`} fill="rgba(34,197,94,0.12)" />
        <path d={d} fill="none" stroke="#22c55e" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="row-between small muted">
        <span>{fmtDateTime(points[0].date)}</span>
        <span>{fmtMoney(min)} – {fmtMoney(max)} VC</span>
        <span>{fmtDateTime(points[points.length - 1].date)}</span>
      </div>
    </>
  );
}
