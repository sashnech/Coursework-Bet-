import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth';
import { useSlip } from '../slip';
import { api } from '../api';
import { fmtMoney } from '../format';
import { BetSlip } from './BetSlip';
import { SportIcon } from './ui';
import type { Sport } from '../types';

function LangSwitch() {
  const { i18n } = useTranslation();
  const { user, reload } = useAuth();
  const set = async (l: 'uk' | 'en') => {
    await i18n.changeLanguage(l);
    // мова зберігається в профілі, тож листи прийдуть обраною мовою
    if (user && user.language !== l) {
      await api('/me', { method: 'PATCH', body: { language: l } }).catch(() => {});
      await reload().catch(() => {});
    }
  };
  return (
    <div className="lang-switch">
      {(['uk', 'en'] as const).map((l) => (
        <button key={l} className={i18n.language === l ? 'on' : ''} onClick={() => set(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

function UserMenu() {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  if (!user) return null;
  const go = (p: string) => {
    setOpen(false);
    nav(p);
  };
  return (
    <div className="menu" ref={ref}>
      <button className="icon-btn" onClick={() => setOpen((v) => !v)} aria-label="menu" style={{ fontWeight: 700 }}>
        {user.nickname[0].toUpperCase()}
      </button>
      {open && (
        <div className="menu-pop">
          <div className="menu-head">
            <b>{user.nickname}</b>
            <div className="small muted">{user.email}</div>
          </div>
          <button onClick={() => go('/bets')}>{t('nav.myBets')}</button>
          <button onClick={() => go('/wallet')}>{t('nav.wallet')}</button>
          <button onClick={() => go('/responsible')}>{t('nav.responsible')}</button>
          <button onClick={() => go('/support')}>{t('nav.support')}</button>
          <button onClick={() => go('/profile')}>{t('nav.profile')}</button>
          {user.role === 'ADMIN' && <button onClick={() => go('/admin')}>{t('nav.admin')}</button>}
          <hr style={{ margin: '6px 0' }} />
          <button
            onClick={async () => {
              setOpen(false);
              await logout();
              nav('/');
            }}
          >
            {t('nav.logout')}
          </button>
        </div>
      )}
    </div>
  );
}

export function Header() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const unread = useQuery({
    queryKey: ['notifications', 'count'],
    queryFn: () => api<{ unreadCount: number }>('/notifications', { query: { unread: true } }),
    enabled: !!user,
  });
  return (
    <header className="header">
      <Link to="/" className="logo">
        <span className="logo-mark">B</span>
        {t('brand')}
      </Link>
      <nav className="topnav">
        <NavLink to="/" end>{t('nav.line')}</NavLink>
        {user && <NavLink to="/bets">{t('nav.myBets')}</NavLink>}
        {user && <NavLink to="/responsible">{t('nav.responsible')}</NavLink>}
        {user && <NavLink to="/support">{t('nav.support')}</NavLink>}
        {user?.role === 'ADMIN' && <NavLink to="/admin">{t('nav.admin')}</NavLink>}
      </nav>
      <div className="header-right">
        <span className="hide-sm"><LangSwitch /></span>
        {user ? (
          <>
            <Link to="/wallet" className="balance-pill">
              {fmtMoney(user.balance)} <span className="vc">VC</span>
            </Link>
            <Link to="/notifications" className="icon-btn" aria-label={t('nav.notifications')}>
              🔔
              {!!unread.data?.unreadCount && <span className="badge">{unread.data.unreadCount}</span>}
            </Link>
            <UserMenu />
          </>
        ) : (
          <>
            <Link to="/login" className="btn ghost sm">{t('nav.login')}</Link>
            <Link to="/register" className="btn sm">{t('nav.register')}</Link>
          </>
        )}
      </div>
    </header>
  );
}

/** бічне меню: дисципліни й турніри з кількістю майбутніх подій */
export function Sidebar() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const sport = params.get('sport');
  const tournament = params.get('tournament');
  const { data } = useQuery({ queryKey: ['sports'], queryFn: () => api<Sport[]>('/sports'), refetchInterval: 60_000 });
  const total = data?.reduce((a, s) => a + s.events, 0) ?? 0;
  const go = (q: Record<string, string>) => nav({ pathname: '/', search: new URLSearchParams(q).toString() });
  return (
    <aside className="sidebar">
      <div className="side-title">{t('line.title')}</div>
      <div className="side-list">
        <button className={`side-item ${!sport ? 'active' : ''}`} onClick={() => go({})}>
          <SportIcon code="all" /> {t('line.allSports')} <span className="count">{total}</span>
        </button>
        {data?.map((s) => (
          <div key={s.id}>
            <button className={`side-item ${sport === s.code && !tournament ? 'active' : ''}`} onClick={() => go({ sport: s.code })}>
              <SportIcon code={s.code} /> {t(`sports.${s.code}`, s.name)} <span className="count">{s.events}</span>
            </button>
            {sport === s.code && s.tournaments.length > 0 && (
              <div className="side-sub">
                {s.tournaments.map((tr) => (
                  <button
                    key={tr.id}
                    className={`side-item ${tournament === tr.id ? 'active' : ''}`}
                    onClick={() => go({ sport: s.code, tournament: tr.id })}
                  >
                    {tr.name} <span className="count">{tr.events}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}

/** каркас сторінок лінії: меню дисциплін, вміст і купон */
export function LineLayout() {
  const slip = useSlip();
  const { t } = useTranslation();
  return (
    <div className="layout">
      <Sidebar />
      <main className="main">
        <Outlet />
      </main>
      <div className={`slip-col ${slip.open ? 'open' : ''}`}>
        <BetSlip />
      </div>
      {slip.items.length > 0 && !slip.open && (
        <button className="slip-fab" onClick={() => slip.setOpen(true)}>
          {t('slip.title')} <span className="slip-count" style={{ background: '#06210f', color: 'var(--acc)' }}>{slip.items.length}</span>
        </button>
      )}
    </div>
  );
}

/** каркас звичайних сторінок (кабінет, форми) */
export function PageLayout() {
  return (
    <div className="layout wide">
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}

export function Footer() {
  const { t } = useTranslation();
  return <footer className="footer">© Bet · {t('common.disclaimer')}</footer>;
}
