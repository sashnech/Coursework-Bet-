import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { useToast } from '../../toast';
import { errorText, fmtFull, fmtMoney, fmtOdds, marketLabel, outcomeLabel } from '../../format';
import { Confirm, Empty, Pager, Spinner, SportIcon, Status } from '../../components/ui';
import type { Paged } from '../../types';

interface AdminOutcome {
  id: string;
  code: string;
  odds: number;
  baseProb: number;
  volume: number;
  result: string;
  maxPayout: number;
  bets: number;
}
interface AdminMarket {
  id: string;
  type: string;
  line: number | null;
  status: string;
  margin: number | null;
  effectiveMargin: number;
  autoPricing: boolean;
  outcomes: AdminOutcome[];
}
interface AdminEvent {
  id: string;
  sport: { id: string; code: string; name: string; margin: number | null };
  tournament: { id: string; name: string; margin: number | null };
  home: string;
  away: string;
  startsAt: string;
  status: string;
  source: string;
  bestOf: number | null;
  scoreHome: number | null;
  scoreAway: number | null;
  apiScoreHome: number | null;
  apiScoreAway: number | null;
  globalMargin: number;
  markets: AdminMarket[];
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** трейдинг події: коефіцієнти, маржа, обсяг і ризик на кожен вихід, керування подією */
export function AdminEventPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const nav = useNavigate();
  const key = ['admin', 'event', id];
  const { data: e } = useQuery({ queryKey: key, queryFn: () => api<AdminEvent>(`/admin/events/${id}`), refetchInterval: 15_000 });
  const [confirm, setConfirm] = useState<null | 'cancel' | 'result'>(null);
  const [score, setScore] = useState({ home: '', away: '' });
  const [edit, setEdit] = useState<{ home: string; away: string; startsAt: string } | null>(null);

  useEffect(() => {
    if (e && e.apiScoreHome != null && score.home === '') setScore({ home: String(e.apiScoreHome), away: String(e.apiScoreAway) });
  }, [e, score.home]);

  if (!e) return <Spinner />;
  const isEsport = e.sport.code !== 'football';
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin'] });
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'id' in r) qc.setQueryData(key, r);
      refresh();
      if (ok) toast(ok);
    } catch (err) {
      toast(errorText(t, err), 'err');
      throw err;
    }
  };
  const editable = ['OPEN', 'SUSPENDED'];
  const anyOpen = e.markets.some((m) => m.status === 'OPEN');
  const canResult = ['STARTED', 'FINISHED'].includes(e.status) || (e.status === 'SCHEDULED' && new Date(e.startsAt) <= new Date());

  return (
    <>
      <div className="page-head">
        <div>
          <div className="small muted"><Link to="/admin/events">← {t('admin.events')}</Link></div>
          <h1 className="row" style={{ marginTop: 6 }}>
            <SportIcon code={e.sport.code} /> {e.home} – {e.away}
            <Status value={e.status}>{t(`admin.eventStatus.${e.status}`)}</Status>
          </h1>
          <div className="muted">
            {e.tournament.name} · {fmtFull(e.startsAt)} · {t(`admin.source.${e.source}`)} {e.bestOf && `· BO${e.bestOf}`}
            {e.scoreHome != null && <b className="ok"> · {e.scoreHome}:{e.scoreAway}</b>}
          </div>
        </div>
        <div className="row">
          {e.status === 'SCHEDULED' && (
            <>
              <button className="btn ghost" onClick={() => setEdit({ home: e.home, away: e.away, startsAt: toLocalInput(e.startsAt) })}>{t('admin.edit')}</button>
              <button className="btn warn" onClick={() => run(() => api(`/admin/events/${id}/${anyOpen ? 'suspend' : 'resume'}`, { method: 'POST' }))}>
                {anyOpen ? t('admin.suspend') : t('admin.resume')}
              </button>
            </>
          )}
          {!['SETTLED', 'CANCELLED'].includes(e.status) && (
            <button className="btn danger" onClick={() => setConfirm('cancel')}>{t('admin.cancelEvent')}</button>
          )}
        </div>
      </div>

      {canResult && !['SETTLED', 'CANCELLED'].includes(e.status) && (
        <div className="card mb">
          <div className="row">
            <b>{t('admin.confirmResult')}</b>
            {e.apiScoreHome != null && <span className="muted">{t('admin.apiScore')}: <b className="warn">{e.apiScoreHome}:{e.apiScoreAway}</b></span>}
            <span className="grow" />
            <input className="odds-input" placeholder="0" value={score.home} onChange={(x) => setScore({ ...score, home: x.target.value.replace(/\D/g, '') })} />
            <b>:</b>
            <input className="odds-input" placeholder="0" value={score.away} onChange={(x) => setScore({ ...score, away: x.target.value.replace(/\D/g, '') })} />
            <button className="btn" disabled={score.home === '' || score.away === ''} onClick={() => setConfirm('result')}>{t('common.confirm')}</button>
          </div>
        </div>
      )}

      <div className="hint mb">
        {t('admin.globalMargin')}: {pct(e.globalMargin)} · {t(`sports.${e.sport.code}`)}: {e.sport.margin != null ? pct(e.sport.margin) : '—'} · {e.tournament.name}: {e.tournament.margin != null ? pct(e.tournament.margin) : '—'}
      </div>
      {e.markets.map((m) => (
        <MarketEditor key={m.id} m={m} isEsport={isEsport} editable={editable.includes(m.status)} onSaved={(r) => qc.setQueryData(key, r)} />
      ))}

      {confirm === 'cancel' && (
        <Confirm title={t('admin.cancelEvent')} text={t('admin.cancelConfirm')} danger onClose={() => setConfirm(null)}
          onConfirm={() => run(() => api<{ refunded: number }>(`/admin/events/${id}/cancel`, { method: 'POST' }), t('common.saved'))} />
      )}
      {confirm === 'result' && (
        <Confirm title={t('admin.confirmResult')} text={t('admin.resultConfirm', { score: `${score.home}:${score.away}` })} onClose={() => setConfirm(null)}
          onConfirm={() => run(async () => {
            const r = await api<{ settled: number }>(`/admin/events/${id}/result`, { body: { scoreHome: Number(score.home), scoreAway: Number(score.away) } });
            toast(t('admin.settled', { n: r.settled }));
            qc.invalidateQueries({ queryKey: key });
          })} />
      )}
      {edit && (
        <div className="modal-back" onMouseDown={(x) => x.target === x.currentTarget && setEdit(null)}>
          <div className="modal">
            <h2>{t('admin.edit')}</h2>
            <div className="stack">
              <label className="field">{t('admin.home')}<input value={edit.home} onChange={(x) => setEdit({ ...edit, home: x.target.value })} /></label>
              <label className="field">{t('admin.away')}<input value={edit.away} onChange={(x) => setEdit({ ...edit, away: x.target.value })} /></label>
              <label className="field">{t('admin.startsAt')}<input type="datetime-local" value={edit.startsAt} onChange={(x) => setEdit({ ...edit, startsAt: x.target.value })} /></label>
            </div>
            <div className="actions">
              <button className="btn ghost" onClick={() => setEdit(null)}>{t('common.cancel')}</button>
              <button className="btn" onClick={() => run(() => api(`/admin/events/${id}`, { method: 'PATCH', body: { ...edit, startsAt: new Date(edit.startsAt).toISOString() } }), t('common.saved')).then(() => setEdit(null), () => {})}>
                {t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}
      {e.status === 'CANCELLED' && <button className="btn ghost mt" onClick={() => nav('/admin/events')}>{t('common.back')}</button>}
    </>
  );
}

const toLocalInput = (s: string) => {
  const d = new Date(s);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** ринок у трейдингу: ручні коефіцієнти, маржа, автоперерахунок, статус */
function MarketEditor({ m, isEsport, editable, onSaved }: { m: AdminMarket; isEsport: boolean; editable: boolean; onSaved: (e: AdminEvent) => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [odds, setOdds] = useState<Record<string, string>>({});
  const [margin, setMargin] = useState(m.margin != null ? String(m.margin * 100) : '');
  useEffect(() => setOdds(Object.fromEntries(m.outcomes.map((o) => [o.id, fmtOdds(o.odds)]))), [m.outcomes]);
  useEffect(() => setMargin(m.margin != null ? String(+(m.margin * 100).toFixed(2)) : ''), [m.margin]);

  const save = async (body: object, path = '') => {
    try {
      const r = await api<AdminEvent>(`/admin/markets/${m.id}${path}`, { method: path ? 'PUT' : 'PATCH', body });
      onSaved(r);
      toast(t('common.saved'));
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };
  const changed = m.outcomes.some((o) => Number(odds[o.id]) !== o.odds);
  // фактична маржа ринку за поточними коефіцієнтами: Σ(1/k) / S − 1
  const winners = m.type === 'DOUBLE_CHANCE' ? 2 : 1;
  const realMargin = m.outcomes.reduce((a, o) => a + 1 / o.odds, 0) / winners - 1;

  return (
    <div className="market">
      <div className="market-head">
        <span className="row">
          {marketLabel(t, m.type, m.line, isEsport)}
          <Status value={m.status}>{t(`admin.marketStatus.${m.status}`)}</Status>
          <span className="small muted">{t('admin.margin')}: {pct(realMargin)} ({m.margin != null ? pct(m.margin) : t('admin.marginInherit', { v: pct(m.effectiveMargin) })})</span>
        </span>
        {editable && (
          <span className="row small">
            <label className="check" style={{ alignItems: 'center' }}>
              <input type="checkbox" checked={m.autoPricing} onChange={(x) => save({ autoPricing: x.target.checked })} /> {t('admin.autoPricing')}
            </label>
            <button className="btn ghost sm" onClick={() => save({ status: m.status === 'OPEN' ? 'SUSPENDED' : 'OPEN' })}>
              {m.status === 'OPEN' ? t('admin.suspend') : t('admin.resume')}
            </button>
          </span>
        )}
      </div>
      <div className="table-wrap" style={{ padding: '4px 8px' }}>
        <table>
          <thead>
            <tr><th></th><th className="right">{t('bets.odds')}</th><th className="right">{t('admin.baseProb')}</th><th className="right">{t('admin.volume')}</th><th className="right">{t('admin.betsCount')}</th><th className="right">{t('admin.maxPayout')}</th><th></th></tr>
          </thead>
          <tbody>
            {m.outcomes.map((o) => (
              <tr key={o.id}>
                <td><b>{outcomeLabel(t, m.type, o.code, m.line)}</b></td>
                <td className="right">
                  {editable ? (
                    <input className="odds-input" value={odds[o.id] ?? ''} onChange={(x) => setOdds({ ...odds, [o.id]: x.target.value.replace(',', '.') })} />
                  ) : <b className="mono">{fmtOdds(o.odds)}</b>}
                </td>
                <td className="right mono muted">{pct(o.baseProb)}</td>
                <td className="right mono">{fmtMoney(o.volume)}</td>
                <td className="right mono">{o.bets}</td>
                <td className={`right mono ${o.maxPayout > 0 ? 'warn' : ''}`}>{fmtMoney(o.maxPayout)}</td>
                <td className="right">{o.result !== 'PENDING' && <Status value={o.result}>{t(`bets.result.${o.result}`)}</Status>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editable && (
        <div className="row" style={{ padding: '6px 16px 14px' }}>
          <button className="btn sm" disabled={!changed} onClick={() => save({ odds: Object.fromEntries(Object.entries(odds).map(([k, v]) => [k, Number(v)])) }, '/odds')}>
            {t('admin.setOdds')}
          </button>
          <span className="grow" />
          <span className="small muted">{t('admin.margin')}, %</span>
          <input className="odds-input" placeholder={t('admin.inherit')} value={margin} onChange={(x) => setMargin(x.target.value.replace(',', '.'))} />
          <button className="btn ghost sm" onClick={() => save({ margin: margin === '' ? null : Number(margin) / 100 })}>{t('common.save')}</button>
        </div>
      )}
    </div>
  );
}

interface ResultRow {
  id: string;
  sport: string;
  tournament: string;
  home: string;
  away: string;
  startsAt: string;
  status: string;
  bestOf: number | null;
  score: string | null;
  apiScore: string | null;
  volume: number;
}

/**
 * черга підтвердження результатів: події, що почались або закінчились за даними API.
 * рахунок береться з API (якщо є), адмін перевіряє й підтверджує,
 * і тоді всі ставки на подію розраховуються
 */
export function AdminResults() {
  const { t } = useTranslation();
  const [status, setStatus] = useState('AWAITING');
  const [page, setPage] = useState(1);
  const { data } = useQuery({
    queryKey: ['admin', 'events', 'results', status, page],
    queryFn: () => api<Paged<ResultRow>>('/admin/events', { query: { status, page } }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const awaiting = status === 'AWAITING';
  return (
    <>
      <div className="page-head">
        <h1>{t('admin.results')}</h1>
        <div className="tabs">
          {['AWAITING', 'SETTLED', 'CANCELLED'].map((s) => (
            <button key={s} className={`tab ${status === s ? 'on' : ''}`} onClick={() => { setStatus(s); setPage(1); }}>
              {s === 'AWAITING' ? t('admin.awaiting') : t(`admin.eventStatus.${s}`)}
            </button>
          ))}
        </div>
      </div>
      {awaiting && <p className="hint">{t('admin.awaitingHint')}</p>}
      <div className="card" style={{ padding: 6 }}>
        {!data ? <Spinner /> : data.items.length === 0 ? <Empty>{awaiting ? t('admin.noAwaiting') : t('common.empty')}</Empty> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th></th><th>{t('admin.startsAt')}</th><th>{t('admin.events')}</th>
                  <th>{awaiting ? t('admin.apiScore') : t('admin.score')}</th>
                  <th className="right">{t('admin.volume')}</th><th className="right">{awaiting ? t('admin.score') : ''}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((e) => <ResultRowView key={e.id} e={e} awaiting={awaiting} />)}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data && <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
    </>
  );
}

function ResultRowView({ e, awaiting }: { e: ResultRow; awaiting: boolean }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [api1, api2] = e.apiScore?.split(':') ?? ['', ''];
  const [score, setScore] = useState({ home: api1, away: api2 });
  const [confirm, setConfirm] = useState(false);
  const ready = score.home !== '' && score.away !== '';
  const go = () => nav(`/admin/events/${e.id}`);
  return (
    <tr>
      <td className="clickable" onClick={go}><SportIcon code={e.sport} /></td>
      <td className="muted nowrap">{fmtFull(e.startsAt)}</td>
      <td>
        <Link to={`/admin/events/${e.id}`} style={{ color: 'var(--text)' }}><b>{e.home}</b> – <b>{e.away}</b></Link>
        {e.bestOf && <span className="tag" style={{ marginLeft: 6 }}>BO{e.bestOf}</span>}
        <div className="small muted">{e.tournament} · <Status value={e.status}>{t(`admin.eventStatus.${e.status}`)}</Status></div>
      </td>
      <td className="mono">{awaiting ? (e.apiScore ? <span className="warn">{e.apiScore}</span> : '—') : (e.score ?? '—')}</td>
      <td className="right mono">{fmtMoney(e.volume)}</td>
      <td className="right">
        {awaiting && (
          <span className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
            <input className="odds-input" style={{ width: 52 }} placeholder="0" value={score.home} onChange={(x) => setScore({ ...score, home: x.target.value.replace(/\D/g, '').slice(0, 2) })} />
            <b>:</b>
            <input className="odds-input" style={{ width: 52 }} placeholder="0" value={score.away} onChange={(x) => setScore({ ...score, away: x.target.value.replace(/\D/g, '').slice(0, 2) })} />
            <button className="btn sm" disabled={!ready} onClick={() => setConfirm(true)}>{t('admin.settle')}</button>
          </span>
        )}
        {confirm && (
          <Confirm
            title={`${t('admin.confirmResult')}: ${e.home} – ${e.away}`}
            text={t('admin.resultConfirm', { score: `${score.home}:${score.away}` })}
            onClose={() => setConfirm(false)}
            onConfirm={async () => {
              try {
                const r = await api<{ settled: number }>(`/admin/events/${e.id}/result`, {
                  body: { scoreHome: Number(score.home), scoreAway: Number(score.away) },
                });
                toast(t('admin.settled', { n: r.settled }));
                qc.invalidateQueries({ queryKey: ['admin'] });
              } catch (err) {
                toast(errorText(t, err), 'err');
                throw err;
              }
            }}
          />
        )}
      </td>
    </tr>
  );
}

interface AdminSports {
  globalMargin: number;
  sports: { id: string; code: string; name: string; isEsport: boolean; margin: number | null; tournaments: { id: string; name: string; margin: number | null }[] }[];
}

/** маржа за ієрархією: глобальна → дисципліна → турнір (→ ринок на сторінці події) */
export function AdminMargins() {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['admin', 'sports'], queryFn: () => api<AdminSports>('/admin/sports') });
  if (!data) return <Spinner />;
  const save = async (path: string, v: string) => {
    try {
      const r = await api<AdminSports>(path, { method: 'PATCH', body: { margin: v.trim() === '' ? null : Number(v.replace(',', '.')) / 100 } });
      qc.setQueryData(['admin', 'sports'], r);
      toast(t('common.saved'));
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };
  return (
    <>
      <div className="page-head">
        <h1>{t('admin.margins')}</h1>
        <span className="muted">{t('admin.globalMargin')}: <b>{pct(data.globalMargin)}</b> (<Link to="/admin/settings">{t('admin.settings')}</Link>)</span>
      </div>
      {data.sports.map((s) => (
        <div className="card" key={s.id}>
          <div className="card-head">
            <h2 className="row"><SportIcon code={s.code} /> {t(`sports.${s.code}`, s.name)}</h2>
            <MarginInput value={s.margin} inherit={data.globalMargin} onSave={(v) => save(`/admin/sports/${s.id}/margin`, v)} />
          </div>
          <table>
            <tbody>
              {s.tournaments.map((tr) => (
                <tr key={tr.id}>
                  <td>{tr.name}</td>
                  <td className="right"><MarginInput value={tr.margin} inherit={s.margin ?? data.globalMargin} onSave={(v) => save(`/admin/tournaments/${tr.id}/margin`, v)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </>
  );
}

function MarginInput({ value, inherit, onSave }: { value: number | null; inherit: number; onSave: (v: string) => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState(value != null ? String(+(value * 100).toFixed(2)) : '');
  return (
    <span className="row" style={{ justifyContent: 'flex-end' }}>
      <input className="odds-input" placeholder={pct(inherit)} value={v} onChange={(e) => setV(e.target.value)} title={t('admin.inherit')} />
      <span className="muted">%</span>
      <button className="btn ghost sm" onClick={() => onSave(v)}>{t('common.save')}</button>
    </span>
  );
}

type Settings = Record<string, number | boolean>;

export function AdminSettings() {
  const { t } = useTranslation();
  const toast = useToast();
  const { data, refetch } = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api<Settings>('/admin/settings') });
  const [f, setF] = useState<Record<string, string | boolean>>({});
  useEffect(() => {
    if (data) setF(Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === 'boolean' ? v : String(v)])));
  }, [data]);
  if (!data) return <Spinner />;
  const save = async () => {
    try {
      const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === 'boolean' ? v : Number(v)]));
      await api('/admin/settings', { method: 'PUT', body });
      await refetch();
      toast(t('common.saved'));
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };
  return (
    <>
      <div className="page-head"><h1>{t('admin.settings')}</h1></div>
      <div className="card">
        <div className="grid2">
          {Object.keys(data).map((k) =>
            typeof data[k] === 'boolean' ? (
              <label key={k} className="check" style={{ alignSelf: 'end' }}>
                <input type="checkbox" checked={!!f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} />
                {t(`admin.settingsKeys.${k}`, k)}
              </label>
            ) : (
              <label key={k} className="field">
                {t(`admin.settingsKeys.${k}`, k)}
                <input value={String(f[k] ?? '')} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
              </label>
            ),
          )}
        </div>
        <div className="mt"><button className="btn" onClick={save}>{t('common.save')}</button></div>
      </div>
    </>
  );
}
