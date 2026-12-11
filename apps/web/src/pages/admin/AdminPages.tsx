import { useState } from 'react';
import { NavLink, Outlet, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { useToast } from '../../toast';
import { errorText, fmtFull, fmtMoney } from '../../format';
import { Confirm, Empty, Pager, Spinner, SportIcon, Status } from '../../components/ui';
import { BetCard } from '../BetsPage';
import { TicketChat } from '../SupportPage';
import type { Bet, Paged, Ticket, Txn } from '../../types';

/** каркас адмінки з навігацією по розділах */
export function AdminLayout() {
  const { t } = useTranslation();
  const links: [string, string][] = [
    ['/admin', 'admin.dashboard'],
    ['/admin/events', 'admin.events'],
    ['/admin/results', 'admin.results'],
    ['/admin/users', 'admin.users'],
    ['/admin/tickets', 'admin.tickets'],
    ['/admin/margins', 'admin.margins'],
    ['/admin/settings', 'admin.settings'],
    ['/admin/audit', 'admin.audit'],
  ];
  return (
    <div className="layout wide" style={{ maxWidth: 1280 }}>
      <main className="main">
        <nav className="admin-nav">
          {links.map(([to, k]) => (
            <NavLink key={to} to={to} end={to === '/admin'}>{t(k)}</NavLink>
          ))}
        </nav>
        <Outlet />
      </main>
    </div>
  );
}

interface AdminStats {
  users: number;
  newUsers: number;
  activeSessions: number;
  betsDay: number;
  stakeDay: number;
  pendingBets: number;
  pendingStake: number;
  pendingPotential: number;
  ggrDay: number;
  events: Record<string, number>;
  resultsToConfirm: number;
  openTickets: number;
  last7: { day: string; bets: number; stake: number }[];
}

export function AdminDashboard() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const { data } = useQuery({ queryKey: ['admin', 'stats'], queryFn: () => api<AdminStats>('/admin/stats'), refetchInterval: 30_000 });
  if (!data) return <Spinner />;
  const max = Math.max(1, ...data.last7.map((d) => d.stake));
  const tiles: [string, string | number, string?][] = [
    ['users', data.users],
    ['newUsers', data.newUsers],
    ['activeSessions', data.activeSessions],
    ['betsDay', data.betsDay],
    ['stakeDay', `${fmtMoney(data.stakeDay)} VC`],
    ['pendingBets', data.pendingBets],
    ['pendingPotential', `${fmtMoney(data.pendingPotential)} VC`],
    ['ggrDay', `${fmtMoney(data.ggrDay)} VC`],
  ];
  return (
    <div className="stack">
      <h1>{t('admin.dashboard')}</h1>
      <div className="grid4">
        {tiles.map(([k, v]) => (
          <div className="stat" key={k}><div className="k">{t(`admin.stats.${k}`)}</div><div className="v">{v}</div></div>
        ))}
      </div>
      <div className="grid2">
        <div className="card">
          <h3>{t('admin.stats.last7')}</h3>
          {data.last7.length === 0 ? <Empty>{t('common.empty')}</Empty> : (
            <div className="bars">
              {data.last7.map((d) => (
                <div className="bar" key={d.day} title={`${d.bets} · ${fmtMoney(d.stake)} VC`}>
                  <span>{d.bets}</span>
                  <i style={{ height: `${(d.stake / max) * 100}%` }} />
                  <span>{new Date(d.day).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit' })}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="card stack">
          <div className="row-between">
            <span>{t('admin.stats.resultsToConfirm')}</span>
            <button className={`btn sm ${data.resultsToConfirm ? 'warn' : 'ghost'}`} onClick={() => nav('/admin/results')}>{data.resultsToConfirm}</button>
          </div>
          <div className="row-between">
            <span>{t('admin.stats.openTickets')}</span>
            <button className={`btn sm ${data.openTickets ? 'warn' : 'ghost'}`} onClick={() => nav('/admin/tickets')}>{data.openTickets}</button>
          </div>
          <hr style={{ margin: 0 }} />
          {Object.entries(data.events).map(([s, n]) => (
            <div className="row-between" key={s}>
              <Status value={s}>{t(`admin.eventStatus.${s}`)}</Status>
              <b className="mono">{n}</b>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

interface AdminEventRow {
  id: string;
  sport: string;
  tournament: string;
  home: string;
  away: string;
  startsAt: string;
  status: string;
  source: string;
  bestOf: number | null;
  score: string | null;
  apiScore: string | null;
  volume: number;
}

export function AdminEvents() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [f, setF] = useState({ status: 'SCHEDULED', sport: '', q: '', page: 1 });
  const [creating, setCreating] = useState(false);
  const { data } = useQuery({
    queryKey: ['admin', 'events', f],
    queryFn: () => api<Paged<AdminEventRow>>('/admin/events', { query: f }),
    placeholderData: keepPreviousData,
  });
  const sync = async () => {
    try {
      await api('/admin/sync', { method: 'POST' });
      toast(t('admin.synced'));
      qc.invalidateQueries({ queryKey: ['admin'] });
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };
  return (
    <>
      <div className="page-head">
        <h1>{t('admin.events')}</h1>
        <div className="row">
          <button className="btn ghost" onClick={sync}>⟳ {t('admin.sync')}</button>
          <button className="btn" onClick={() => setCreating(true)}>+ {t('admin.newEvent')}</button>
        </div>
      </div>
      <div className="filters">
        <select className="inline-input" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, page: 1 })}>
          <option value="">{t('common.all')}</option>
          <option value="AWAITING">{t('admin.awaiting')}</option>
          {['SCHEDULED', 'STARTED', 'FINISHED', 'SETTLED', 'CANCELLED'].map((s) => <option key={s} value={s}>{t(`admin.eventStatus.${s}`)}</option>)}
        </select>
        <select className="inline-input" value={f.sport} onChange={(e) => setF({ ...f, sport: e.target.value, page: 1 })}>
          <option value="">{t('line.allSports')}</option>
          {['football', 'cs2', 'dota2'].map((s) => <option key={s} value={s}>{t(`sports.${s}`)}</option>)}
        </select>
        <input className="grow" placeholder={t('common.search')} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value, page: 1 })} />
      </div>
      <div className="card" style={{ padding: 6 }}>
        {!data ? <Spinner /> : data.items.length === 0 ? <Empty>{t('common.empty')}</Empty> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th></th><th>{t('admin.startsAt')}</th><th>{t('admin.events')}</th><th>{t('admin.tournament')}</th><th>{t('admin.score')}</th><th className="right">{t('admin.volume')}</th><th></th></tr>
              </thead>
              <tbody>
                {data.items.map((e) => (
                  <tr key={e.id} className="clickable" onClick={() => nav(`/admin/events/${e.id}`)}>
                    <td><SportIcon code={e.sport} /></td>
                    <td className="nowrap muted">{fmtFull(e.startsAt)}</td>
                    <td><b>{e.home}</b> – <b>{e.away}</b> {e.bestOf && <span className="tag">BO{e.bestOf}</span>}</td>
                    <td className="muted">{e.tournament} <span className="tag">{t(`admin.source.${e.source}`)}</span></td>
                    <td className="mono">{e.score ?? (e.apiScore ? <span className="warn">{e.apiScore}</span> : '—')}</td>
                    <td className="right mono">{fmtMoney(e.volume)}</td>
                    <td className="right"><Status value={e.status}>{t(`admin.eventStatus.${e.status}`)}</Status></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data && <Pager page={f.page} total={data.total} pageSize={data.pageSize} onPage={(p) => setF({ ...f, page: p })} />}
      {creating && <NewEventModal onClose={() => setCreating(false)} onCreated={(id) => nav(`/admin/events/${id}`)} />}
    </>
  );
}

interface AdminSports {
  globalMargin: number;
  sports: { id: string; code: string; name: string; isEsport: boolean; margin: number | null; tournaments: { id: string; name: string; margin: number | null }[] }[];
}

/** ручне створення події з основними коефіцієнтами */
function NewEventModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const { data } = useQuery({ queryKey: ['admin', 'sports'], queryFn: () => api<AdminSports>('/admin/sports') });
  const [f, setF] = useState({
    sportId: '', tournamentId: '', tournamentName: '', home: '', away: '', startsAt: '', bestOf: '3',
    homeOdds: '', drawOdds: '', awayOdds: '', withTotal: false, line: '2.5', over: '', under: '',
  });
  const [error, setError] = useState<string | null>(null);
  const sport = data?.sports.find((s) => s.id === f.sportId);
  const upd = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF({ ...f, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value });

  const submit = async () => {
    setError(null);
    try {
      const n = (s: string) => (s ? Number(s.replace(',', '.')) : undefined);
      const r = await api<{ id: string }>('/admin/events', {
        body: {
          sportId: f.sportId,
          tournamentId: f.tournamentId || undefined,
          tournamentName: f.tournamentId ? undefined : f.tournamentName || undefined,
          home: f.home, away: f.away,
          startsAt: new Date(f.startsAt).toISOString(),
          bestOf: sport?.isEsport ? Number(f.bestOf) : undefined,
          homeOdds: n(f.homeOdds), drawOdds: sport?.isEsport ? undefined : n(f.drawOdds), awayOdds: n(f.awayOdds),
          total: f.withTotal ? { line: n(f.line), over: n(f.over), under: n(f.under) } : undefined,
        },
      });
      onCreated(r.id);
    } catch (e) {
      setError(errorText(t, e));
    }
  };

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <h2>{t('admin.newEvent')}</h2>
        <div className="stack">
          <div className="grid2">
            <label className="field">{t('admin.sport')}
              <select value={f.sportId} onChange={(e) => setF({ ...f, sportId: e.target.value, tournamentId: '' })}>
                <option value="">—</option>
                {data?.sports.map((s) => <option key={s.id} value={s.id}>{t(`sports.${s.code}`, s.name)}</option>)}
              </select>
            </label>
            <label className="field">{t('admin.startsAt')}
              <input type="datetime-local" value={f.startsAt} onChange={upd('startsAt')} />
            </label>
          </div>
          <div className="grid2">
            <label className="field">{t('admin.tournament')}
              <select value={f.tournamentId} onChange={upd('tournamentId')} disabled={!sport}>
                <option value="">—</option>
                {sport?.tournaments.map((tr) => <option key={tr.id} value={tr.id}>{tr.name}</option>)}
              </select>
            </label>
            <label className="field">{t('admin.newTournament')}
              <input value={f.tournamentName} onChange={upd('tournamentName')} disabled={!!f.tournamentId} />
            </label>
          </div>
          <div className="grid2">
            <label className="field">{t('admin.home')}<input value={f.home} onChange={upd('home')} /></label>
            <label className="field">{t('admin.away')}<input value={f.away} onChange={upd('away')} /></label>
          </div>
          <div className="row">
            <label className="field grow">{t('admin.homeOdds')}<input inputMode="decimal" value={f.homeOdds} onChange={upd('homeOdds')} /></label>
            {!sport?.isEsport && <label className="field grow">{t('admin.drawOdds')}<input inputMode="decimal" value={f.drawOdds} onChange={upd('drawOdds')} /></label>}
            <label className="field grow">{t('admin.awayOdds')}<input inputMode="decimal" value={f.awayOdds} onChange={upd('awayOdds')} /></label>
            {sport?.isEsport && (
              <label className="field grow">{t('admin.bestOf')}
                <select value={f.bestOf} onChange={upd('bestOf')}>{[1, 3, 5].map((b) => <option key={b} value={b}>BO{b}</option>)}</select>
              </label>
            )}
          </div>
          <label className="check"><input type="checkbox" checked={f.withTotal} onChange={upd('withTotal')} /> {t('admin.addTotal')}</label>
          {f.withTotal && (
            <div className="row">
              <label className="field grow">{t('admin.totalLine')}<input value={f.line} onChange={upd('line')} /></label>
              <label className="field grow">{t('admin.over')}<input inputMode="decimal" value={f.over} onChange={upd('over')} /></label>
              <label className="field grow">{t('admin.under')}<input inputMode="decimal" value={f.under} onChange={upd('under')} /></label>
            </div>
          )}
          {error && <div className="alert err">{error}</div>}
        </div>
        <div className="actions">
          <button className="btn ghost" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn" onClick={submit} disabled={!f.sportId || !f.home || !f.away || !f.startsAt}>{t('admin.create')}</button>
        </div>
      </div>
    </div>
  );
}

interface AdminUserRow {
  id: string;
  email: string;
  nickname: string;
  role: string;
  status: string;
  emailVerified: boolean;
  balance: number;
  bets: number;
  createdAt: string;
}

export function AdminUsers() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const [f, setF] = useState({ q: '', status: '', role: '', page: 1 });
  const { data } = useQuery({
    queryKey: ['admin', 'users', f],
    queryFn: () => api<Paged<AdminUserRow>>('/admin/users', { query: f }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <div className="page-head"><h1>{t('admin.users')}</h1></div>
      <div className="filters">
        <input className="grow" placeholder={`${t('common.search')}: email / nickname`} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value, page: 1 })} />
        <select className="inline-input" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, page: 1 })}>
          <option value="">{t('common.all')}</option>
          <option value="ACTIVE">{t('admin.userStatus.ACTIVE')}</option>
          <option value="BLOCKED">{t('admin.userStatus.BLOCKED')}</option>
        </select>
        <select className="inline-input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value, page: 1 })}>
          <option value="">{t('common.all')}</option>
          <option value="PLAYER">{t('admin.role.PLAYER')}</option>
          <option value="ADMIN">{t('admin.role.ADMIN')}</option>
        </select>
      </div>
      <div className="card" style={{ padding: 6 }}>
        {!data ? <Spinner /> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('profile.nickname')}</th><th>{t('common.email')}</th><th></th><th className="right">{t('wallet.balance')}</th><th className="right">{t('bets.count')}</th><th>{t('profile.registered')}</th><th></th></tr></thead>
              <tbody>
                {data.items.map((u) => (
                  <tr key={u.id} className="clickable" onClick={() => nav(`/admin/users/${u.id}`)}>
                    <td><b>{u.nickname}</b></td>
                    <td className="muted">{u.email} {!u.emailVerified && <span className="warn">✉</span>}</td>
                    <td>{u.role === 'ADMIN' && <span className="tag">{t('admin.role.ADMIN')}</span>}</td>
                    <td className="right mono">{fmtMoney(u.balance)}</td>
                    <td className="right mono">{u.bets}</td>
                    <td className="muted nowrap">{fmtFull(u.createdAt)}</td>
                    <td className="right"><Status value={u.status}>{t(`admin.userStatus.${u.status}`)}</Status></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data && <Pager page={f.page} total={data.total} pageSize={data.pageSize} onPage={(p) => setF({ ...f, page: p })} />}
    </>
  );
}

interface AdminUserDetail extends Omit<AdminUserRow, 'bets'> {
  birthDate: string;
  language: string;
  totals: { bets: number; staked: number; paidOut: number };
  responsible: { dailyBetLimit: number | null; weeklyBetLimit: number | null; monthlyDepositLimit: number | null; timeoutUntil: string | null; selfExcludedUntil: string | null };
  bets: Bet[];
  transactions: Txn[];
}

export function AdminUser() {
  const { id } = useParams();
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<null | 'block' | 'unblock' | 'role'>(null);
  const [tab, setTab] = useState<'bets' | 'tx'>('bets');
  const { data: u } = useQuery({ queryKey: ['admin', 'user', id], queryFn: () => api<AdminUserDetail>(`/admin/users/${id}`) });
  if (!u) return <Spinner />;
  const act = async () => {
    try {
      if (confirm === 'role') await api(`/admin/users/${id}/role`, { method: 'PATCH', body: { role: u.role === 'ADMIN' ? 'PLAYER' : 'ADMIN' } });
      else await api(`/admin/users/${id}/${confirm}`, { method: 'POST' });
      qc.invalidateQueries({ queryKey: ['admin'] });
      toast(t('common.saved'));
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };
  const lim = (v: number | null) => (v == null ? '—' : `${fmtMoney(v)} VC`);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{u.nickname} <Status value={u.status}>{t(`admin.userStatus.${u.status}`)}</Status></h1>
          <div className="muted">{u.email} · {t(`admin.role.${u.role}`)} · {u.emailVerified ? t('admin.verified') : '✉ —'}</div>
        </div>
        <div className="row">
          <button className="btn ghost" onClick={() => setConfirm('role')}>{u.role === 'ADMIN' ? t('admin.makePlayer') : t('admin.makeAdmin')}</button>
          {u.status === 'ACTIVE'
            ? <button className="btn danger" onClick={() => setConfirm('block')}>{t('admin.block')}</button>
            : <button className="btn" onClick={() => setConfirm('unblock')}>{t('admin.unblock')}</button>}
        </div>
      </div>
      <div className="grid4 mb">
        <div className="stat"><div className="k">{t('wallet.balance')}</div><div className="v">{fmtMoney(u.balance)}</div></div>
        <div className="stat"><div className="k">{t('bets.count')}</div><div className="v">{u.totals.bets}</div></div>
        <div className="stat"><div className="k">{t('bets.staked')}</div><div className="v">{fmtMoney(u.totals.staked)}</div></div>
        <div className="stat"><div className="k">{t('bets.payout')}</div><div className="v">{fmtMoney(u.totals.paidOut)}</div></div>
      </div>
      <div className="card mb">
        <h3>{t('rg.title')}</h3>
        <div className="grid3 small">
          <div>{t('rg.daily')}: <b>{lim(u.responsible.dailyBetLimit)}</b></div>
          <div>{t('rg.weekly')}: <b>{lim(u.responsible.weeklyBetLimit)}</b></div>
          <div>{t('rg.monthly')}: <b>{lim(u.responsible.monthlyDepositLimit)}</b></div>
        </div>
        {u.responsible.timeoutUntil && <div className="alert warn mt">{t('rg.timeoutActive', { time: fmtFull(u.responsible.timeoutUntil) })}</div>}
        {u.responsible.selfExcludedUntil && <div className="alert err mt">{t('rg.selfExActive', { time: fmtFull(u.responsible.selfExcludedUntil) })}</div>}
      </div>
      <div className="tabs mb" style={{ display: 'inline-flex' }}>
        <button className={`tab ${tab === 'bets' ? 'on' : ''}`} onClick={() => setTab('bets')}>{t('bets.title')}</button>
        <button className={`tab ${tab === 'tx' ? 'on' : ''}`} onClick={() => setTab('tx')}>{t('wallet.history')}</button>
      </div>
      {tab === 'bets' ? (
        u.bets.length === 0 ? <Empty>{t('bets.empty')}</Empty> : u.bets.map((b) => <BetCard key={b.id} b={b} />)
      ) : (
        <div className="card" style={{ padding: 6 }}>
          <table>
            <tbody>
              {u.transactions.map((x) => (
                <tr key={x.id}>
                  <td className="muted nowrap">{fmtFull(x.createdAt)}</td>
                  <td>{t(`wallet.type.${x.type}`)}</td>
                  <td className={`right mono ${x.amount >= 0 ? 'ok' : ''}`}>{fmtMoney(x.amount)}</td>
                  <td className="right mono">{fmtMoney(x.balanceAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {confirm && (
        <Confirm
          title={confirm === 'block' ? t('admin.block') : confirm === 'unblock' ? t('admin.unblock') : u.role === 'ADMIN' ? t('admin.makePlayer') : t('admin.makeAdmin')}
          text={`${u.nickname} (${u.email})`}
          danger={confirm === 'block'}
          onConfirm={act}
          onClose={() => setConfirm(null)}
        />
      )}
    </>
  );
}

export function AdminTickets() {
  const { t } = useTranslation();
  const { id } = useParams();
  const nav = useNavigate();
  const [status, setStatus] = useState('OPEN');
  const { data } = useQuery({
    queryKey: ['admin', 'tickets', status],
    queryFn: () => api<Ticket[]>('/admin/support/tickets', { query: { status } }),
  });
  return (
    <>
      <div className="page-head">
        <h1>{t('admin.tickets')}</h1>
        <div className="tabs">
          {['OPEN', 'ANSWERED', 'CLOSED', ''].map((s) => (
            <button key={s} className={`tab ${status === s ? 'on' : ''}`} onClick={() => setStatus(s)}>
              {s ? t(`support.status.${s}`) : t('common.all')}
            </button>
          ))}
        </div>
      </div>
      <div className="grid2" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.6fr)' }}>
        <div className="card" style={{ padding: 6 }}>
          {!data ? <Spinner /> : data.length === 0 ? <Empty>{t('support.empty')}</Empty> : (
            <table>
              <tbody>
                {data.map((tk) => (
                  <tr key={tk.id} className="clickable" onClick={() => nav(`/admin/tickets/${tk.id}`)} style={tk.id === id ? { background: 'var(--panel2)' } : undefined}>
                    <td>
                      <b>{tk.subject}</b>
                      <div className="small muted">{tk.user?.nickname} · {fmtFull(tk.updatedAt)}</div>
                    </td>
                    <td className="right"><Status value={tk.status}>{t(`support.status.${tk.status}`)}</Status></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div>{id ? <TicketChat id={id} staff /> : <div className="card"><Empty>←</Empty></div>}</div>
      </div>
    </>
  );
}

interface AuditRow {
  id: string;
  action: string;
  entity: string;
  entityId: string | null;
  details: unknown;
  createdAt: string;
  admin: { nickname: string } | null;
}

export function AdminAudit() {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const { data } = useQuery({
    queryKey: ['admin', 'audit', page],
    queryFn: () => api<Paged<AuditRow>>('/admin/audit', { query: { page } }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <div className="page-head"><h1>{t('admin.audit')}</h1></div>
      <div className="card" style={{ padding: 6 }}>
        {!data ? <Spinner /> : data.items.length === 0 ? <Empty>{t('common.empty')}</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('admin.when')}</th><th>{t('admin.who')}</th><th>{t('admin.action')}</th><th>{t('admin.entity')}</th><th>{t('admin.details')}</th></tr></thead>
              <tbody>
                {data.items.map((a) => (
                  <tr key={a.id}>
                    <td className="muted nowrap">{fmtFull(a.createdAt)}</td>
                    <td>{a.admin?.nickname ?? 'system'}</td>
                    <td><span className="tag">{a.action}</span></td>
                    <td className="muted small">{a.entity} {a.entityId?.slice(0, 8)}</td>
                    <td className="small mono muted" style={{ maxWidth: 380, wordBreak: 'break-all' }}>{JSON.stringify(a.details)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data && <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
    </>
  );
}
