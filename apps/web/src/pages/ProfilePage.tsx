import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAuth } from '../auth';
import { useToast } from '../toast';
import { errorText, fmtFull } from '../format';
import { Spinner } from '../components/ui';

interface SessionInfo {
  id: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastUsedAt: string;
  current: boolean;
}

const TIMEZONES = ['Europe/Kyiv', 'Europe/London', 'Europe/Berlin', 'Europe/Warsaw', 'America/New_York', 'UTC'];

/** коротка назва пристрою з User-Agent */
const device = (ua: string | null) => {
  if (!ua) return '—';
  const b = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : /curl/.test(ua) ? 'curl' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return [b, os].filter(Boolean).join(' · ');
};

export function ProfilePage() {
  const { t, i18n } = useTranslation();
  const { user, reload } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [f, setF] = useState({ nickname: '', timezone: '', notifyEmail: true, notifyBets: true, notifySupport: true });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api<SessionInfo[]>('/me/sessions') });

  useEffect(() => {
    if (user) setF({ nickname: user.nickname, timezone: user.timezone, notifyEmail: user.notifyEmail, notifyBets: user.notifyBets, notifySupport: user.notifySupport });
  }, [user]);
  if (!user) return <Spinner />;

  const save = async () => {
    try {
      await api('/me', { method: 'PATCH', body: f });
      await reload();
      toast(t('common.saved'));
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };
  const changePw = async () => {
    try {
      await api('/me/password', { body: pw });
      setPw({ currentPassword: '', newPassword: '' });
      toast(t('profile.passwordChanged'));
      qc.invalidateQueries({ queryKey: ['sessions'] });
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };
  const tzs = TIMEZONES.includes(f.timezone) ? TIMEZONES : [f.timezone, ...TIMEZONES];

  return (
    <>
      <div className="page-head">
        <h1>{t('profile.title')}</h1>
        <span className="muted small">{t('profile.registered')}: {fmtFull(user.createdAt)}</span>
      </div>
      <div className="grid2">
        <div className="card">
          <div className="stack">
            <label className="field">{t('common.email')}<input value={user.email} disabled /></label>
            <label className="field">{t('profile.nickname')}<input value={f.nickname} onChange={(e) => setF({ ...f, nickname: e.target.value })} /></label>
            <div className="grid2">
              <label className="field">{t('profile.language')}
                <select value={i18n.language} onChange={async (e) => {
                  await api('/me', { method: 'PATCH', body: { language: e.target.value } });
                  await i18n.changeLanguage(e.target.value);
                  await reload();
                }}>
                  <option value="uk">Українська</option>
                  <option value="en">English</option>
                </select>
              </label>
              <label className="field">{t('profile.timezone')}
                <select value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>
                  {tzs.map((z) => <option key={z}>{z}</option>)}
                </select>
              </label>
            </div>
            {(['notifyEmail', 'notifyBets', 'notifySupport'] as const).map((k) => (
              <label key={k} className="check">
                <input type="checkbox" checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} />
                {t(`profile.${k}`)}
              </label>
            ))}
            <div><button className="btn" onClick={save}>{t('common.save')}</button></div>
          </div>
        </div>
        <div className="card">
          <h2>{t('profile.changePassword')}</h2>
          <div className="stack">
            <label className="field">{t('profile.currentPassword')}
              <input type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} />
            </label>
            <label className="field">{t('profile.newPassword')}
              <input type="password" autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} />
              <span className="hint">{t('auth.passwordHint')}</span>
            </label>
            <div><button className="btn" disabled={!pw.currentPassword || pw.newPassword.length < 8} onClick={changePw}>{t('common.save')}</button></div>
          </div>
        </div>
      </div>

      <div className="card mt">
        <div className="card-head">
          <h2>{t('profile.sessions')}</h2>
          <button className="btn ghost sm" onClick={async () => { await api('/me/sessions/revoke-others', { method: 'POST' }); sessions.refetch(); }}>
            {t('profile.revokeOthers')}
          </button>
        </div>
        {!sessions.data ? <Spinner /> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th></th><th>IP</th><th>{t('profile.lastUsed')}</th><th></th></tr></thead>
              <tbody>
                {sessions.data.map((s) => (
                  <tr key={s.id}>
                    <td>{device(s.userAgent)} {s.current && <span className="status green">{t('profile.current')}</span>}</td>
                    <td className="muted mono">{s.ip ?? '—'}</td>
                    <td className="muted">{fmtFull(s.lastUsedAt)}</td>
                    <td className="right">
                      {!s.current && (
                        <button className="btn ghost sm" onClick={async () => { await api(`/me/sessions/${s.id}`, { method: 'DELETE' }); sessions.refetch(); }}>
                          {t('profile.revoke')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
