import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAuth } from '../auth';
import { useToast } from '../toast';
import { errorText, fmtFull, fmtMoney } from '../format';
import { Confirm, Spinner } from '../components/ui';

type LimitKey = 'dailyBetLimit' | 'weeklyBetLimit' | 'monthlyDepositLimit';

interface RgView {
  dailyBetLimit: number | null;
  weeklyBetLimit: number | null;
  monthlyDepositLimit: number | null;
  pending: null | ({ effectiveAt: string; removes: Record<LimitKey, boolean> } & Record<LimitKey, number | null>);
  used: { day: number; week: number; month: number };
  timeoutUntil: string | null;
  selfExcludedUntil: string | null;
  sessionReminderMinutes: number | null;
}

const LIMITS: { key: LimitKey; label: string; used: 'day' | 'week' | 'month' }[] = [
  { key: 'dailyBetLimit', label: 'rg.daily', used: 'day' },
  { key: 'weeklyBetLimit', label: 'rg.weekly', used: 'week' },
  { key: 'monthlyDepositLimit', label: 'rg.monthly', used: 'month' },
];

/** відповідальна гра: ліміти, нагадування, тайм-аут, самовиключення */
export function ResponsiblePage() {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const { reload } = useAuth();
  const { data } = useQuery({ queryKey: ['responsible'], queryFn: () => api<RgView>('/responsible') });
  const [form, setForm] = useState<Record<LimitKey | 'sessionReminderMinutes', string>>({
    dailyBetLimit: '', weeklyBetLimit: '', monthlyDepositLimit: '', sessionReminderMinutes: '',
  });
  const [confirm, setConfirm] = useState<null | { kind: 'timeout'; hours: number } | { kind: 'exclusion'; days: number }>(null);

  useEffect(() => {
    if (!data) return;
    const s = (v: number | null) => (v == null ? '' : String(v));
    setForm({
      dailyBetLimit: s(data.dailyBetLimit),
      weeklyBetLimit: s(data.weeklyBetLimit),
      monthlyDepositLimit: s(data.monthlyDepositLimit),
      sessionReminderMinutes: s(data.sessionReminderMinutes),
    });
  }, [data]);

  if (!data) return <Spinner />;

  const save = async () => {
    const v = (s: string) => (s.trim() === '' ? null : Number(s));
    try {
      await api('/responsible/limits', {
        method: 'PUT',
        body: {
          dailyBetLimit: v(form.dailyBetLimit),
          weeklyBetLimit: v(form.weeklyBetLimit),
          monthlyDepositLimit: v(form.monthlyDepositLimit),
          sessionReminderMinutes: v(form.sessionReminderMinutes),
        },
      });
      toast(t('common.saved'));
      qc.invalidateQueries({ queryKey: ['responsible'] });
      await reload();
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };


  return (
    <>
      <div className="page-head"><h1>{t('rg.title')}</h1></div>
      <p className="muted">{t('rg.intro')}</p>
      {data.selfExcludedUntil && <div className="alert err mb">{t('rg.selfExActive', { time: fmtFull(data.selfExcludedUntil) })}</div>}
      {!data.selfExcludedUntil && data.timeoutUntil && <div className="alert warn mb">{t('rg.timeoutActive', { time: fmtFull(data.timeoutUntil) })}</div>}

      <div className="card">
        <div className="card-head"><h2>{t('rg.limits')}</h2></div>
        <div className="grid3">
          {LIMITS.map(({ key, label, used }) => {
            const limit = data[key];
            const u = data.used[used];
            const pct = limit ? Math.min(100, (u / limit) * 100) : 0;
            const pend = data.pending;
            const hasPending = pend && (pend.removes[key] || pend[key] != null);
            return (
              <div key={key}>
                <label className="field">
                  {t(label)}, VC
                  <input inputMode="decimal" placeholder={t('common.notSet')} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value.replace(/[^\d.]/g, '') })} />
                </label>
                <div className="hint mt" style={{ marginTop: 6 }}>
                  {limit ? t('rg.used', { used: fmtMoney(u), limit: fmtMoney(limit) }) : t('rg.usedNoLimit', { used: fmtMoney(u) })}
                </div>
                {limit != null && <div className="progress"><i className={pct > 80 ? 'hi' : ''} style={{ width: `${pct}%` }} /></div>}
                {hasPending && (
                  <div className="hint warn" style={{ marginTop: 6 }}>
                    {t('rg.pending', { time: fmtFull(pend.effectiveAt) })}: {pend.removes[key] ? t('rg.remove') : fmtMoney(pend[key])}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <hr />
        <div className="row-between">
          <label className="field" style={{ maxWidth: 280 }}>
            {t('rg.reminder')}
            <select value={form.sessionReminderMinutes} onChange={(e) => setForm({ ...form, sessionReminderMinutes: e.target.value })}>
              <option value="">{t('rg.reminderOff')}</option>
              {[15, 30, 60, 90, 120].map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <button className="btn" onClick={save}>{t('common.save')}</button>
        </div>
        <div className="hint mt">{t('rg.limitRule')}</div>
      </div>

      <div className="grid2 mt">
        <div className="card">
          <h2>{t('rg.timeout')}</h2>
          <p className="muted small">{t('rg.timeoutHint')}</p>
          <div className="row">
            {[1, 6, 12].map((h) => (
              <button key={h} className="btn warn" disabled={!!data.selfExcludedUntil} onClick={() => setConfirm({ kind: 'timeout', hours: h })}>
                {t('rg.hours', { n: h })}
              </button>
            ))}
          </div>
        </div>
        <div className="card">
          <h2>{t('rg.selfEx')}</h2>
          <p className="muted small">{t('rg.selfExHint')}</p>
          <div className="row">
            {[30, 90, 180, 365].map((d) => (
              <button key={d} className="btn danger" onClick={() => setConfirm({ kind: 'exclusion', days: d })}>
                {t('rg.days', { n: d })}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="hint mt">{t('rg.help')}</p>

      {confirm && (
        <Confirm
          title={confirm.kind === 'timeout' ? `${t('rg.timeout')}: ${t('rg.hours', { n: confirm.hours })}` : `${t('rg.selfEx')}: ${t('rg.days', { n: confirm.days })}`}
          text={confirm.kind === 'timeout' ? t('rg.timeoutHint') : t('rg.selfExHint')}
          danger
          withPassword
          onClose={() => setConfirm(null)}
          onConfirm={async (password) => {
            try {
              if (confirm.kind === 'timeout') await api('/responsible/timeout', { body: { hours: confirm.hours, password } });
              else await api('/responsible/self-exclusion', { body: { days: confirm.days, password } });
              qc.invalidateQueries({ queryKey: ['responsible'] });
              toast(t('common.saved'));
            } catch (e) {
              toast(errorText(t, e), 'err');
              throw e;
            }
          }}
        />
      )}
    </>
  );
}
