import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useSlip, type SlipItem } from '../slip';
import { useAuth } from '../auth';
import { useToast } from '../toast';
import { api, ApiError } from '../api';
import { useLiveOdds } from '../live';
import { errorText, fmtMoney, fmtOdds, marketLabel, outcomeLabel } from '../format';

const QUICK = [10, 50, 100, 500];

/** один вибір у купоні, показує актуальний коефіцієнт, якщо він змінився */
function SlipRow({ item, onLive }: { item: SlipItem; onLive: (id: string, odds: number) => void }) {
  const { t } = useTranslation();
  const slip = useSlip();
  const { odds } = useLiveOdds(item.outcomeId, item.odds);
  useEffect(() => onLive(item.outcomeId, odds), [item.outcomeId, odds, onLive]);
  const changed = Math.abs(odds - item.odds) >= 0.005;
  return (
    <div className={`slip-item ${changed ? 'changed' : ''}`}>
      <button className="x" onClick={() => slip.remove(item.outcomeId)} aria-label="remove">×</button>
      <div className="ev">
        {item.home} – {item.away}
      </div>
      <div className="small muted">{marketLabel(t, item.marketType, item.line, item.isEsport)}</div>
      <div className="pick">
        <span>{outcomeLabel(t, item.marketType, item.code, item.line)}</span>
        <span className="mono">
          {changed && <s className="muted small">{fmtOdds(item.odds)}</s>}{' '}
          <span className={changed ? (odds > item.odds ? 'ok' : 'err') : ''}>{fmtOdds(odds)}</span>
        </span>
      </div>
    </div>
  );
}

/**
 * купон ставок.
 * ординар: кожен вибір окрема ставка з однаковою сумою; експрес: одна ставка, коефіцієнти множаться
 */
export function BetSlip() {
  const { t } = useTranslation();
  const slip = useSlip();
  const { user, setBalance } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [mode, setMode] = useState<'SINGLE' | 'EXPRESS'>('SINGLE');
  const [stake, setStake] = useState('50');
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveOdds, setLiveOdds] = useState<Record<string, number>>({});

  const n = slip.items.length;
  // за замовчуванням: 1 вибір дає ординар, кілька дають експрес
  useEffect(() => setMode(n >= 2 ? 'EXPRESS' : 'SINGLE'), [n >= 2]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setError(null), [n, mode]);

  const onLive = useState(() => (id: string, odds: number) => setLiveOdds((m) => (m[id] === odds ? m : { ...m, [id]: odds })))[0];
  const cur = (i: SlipItem) => liveOdds[i.outcomeId] ?? i.odds;
  const changed = slip.items.some((i) => Math.abs(cur(i) - i.odds) >= 0.005);
  const amount = Number(stake.replace(',', '.')) || 0;
  const totalOdds = slip.items.reduce((a, i) => a * cur(i), 1);
  const potential = mode === 'EXPRESS' ? amount * Math.round(totalOdds * 100) / 100 : slip.items.reduce((a, i) => a + amount * cur(i), 0);
  const totalStake = mode === 'EXPRESS' ? amount : amount * n;
  const expressInvalid = mode === 'EXPRESS' && n < 2;

  async function place() {
    setBusy(true);
    setError(null);
    const placed: string[] = [];
    try {
      const bets =
        mode === 'EXPRESS'
          ? [{ type: 'EXPRESS', selections: slip.items.map((i) => ({ outcomeId: i.outcomeId, odds: cur(i) })) }]
          : slip.items.map((i) => ({ type: 'SINGLE', selections: [{ outcomeId: i.outcomeId, odds: cur(i) }] }));
      for (const b of bets) {
        await api('/bets', { body: { ...b, stake: amount, acceptOddsChanges: accept || changed } });
        placed.push(...b.selections.map((s) => s.outcomeId));
      }
      toast(t('slip.placed'));
      slip.clear();
      slip.setOpen(false);
      const w = await api<{ balance: number }>('/wallet');
      setBalance(w.balance);
      qc.invalidateQueries({ queryKey: ['bets'] });
      qc.invalidateQueries({ queryKey: ['wallet'] });
    } catch (e) {
      // ординари, які вже прийнято, прибираємо з купона
      placed.forEach((id) => slip.remove(id));
      if (e instanceof ApiError && e.code === 'ODDS_CHANGED') {
        const ch = (e.data.changed as { outcomeId: string; odds: number }[]) ?? [];
        // показуємо нові коефіцієнти: гравець має підтвердити їх
        setLiveOdds((m) => ({ ...m, ...Object.fromEntries(ch.map((c) => [c.outcomeId, c.odds])) }));
        setError(t('slip.oddsChanged'));
      } else {
        setError(errorText(t, e));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="slip">
      <div className="slip-head">
        <h3>{t('slip.title')}</h3>
        {n > 0 && <span className="slip-count">{n}</span>}
        <span className="grow" />
        {n > 0 && (
          <button className="link-btn small" onClick={slip.clear}>
            {t('slip.clear')}
          </button>
        )}
        <button className="link-btn small slip-close" onClick={() => slip.setOpen(false)} style={{ display: slip.open ? undefined : 'none' }}>
          ✕
        </button>
      </div>
      {n === 0 ? (
        <div className="slip-empty">{t('slip.empty')}</div>
      ) : (
        <>
          <div className="slip-body">
            <div className="tabs">
              <button className={`tab grow ${mode === 'SINGLE' ? 'on' : ''}`} onClick={() => setMode('SINGLE')}>
                {t('slip.single')}
              </button>
              <button className={`tab grow ${mode === 'EXPRESS' ? 'on' : ''}`} onClick={() => setMode('EXPRESS')}>
                {t('slip.express')}
              </button>
            </div>
            {slip.items.map((i) => (
              <SlipRow key={i.outcomeId} item={i} onLive={onLive} />
            ))}
            {expressInvalid && <div className="hint">{t('slip.expressHint')}</div>}
          </div>
          <div className="slip-foot">
            <label className="field">
              {t('slip.stake')} {mode === 'SINGLE' && n > 1 ? `(× ${n})` : ''}
              <input inputMode="decimal" value={stake} onChange={(e) => setStake(e.target.value.replace(/[^\d.,]/g, ''))} />
            </label>
            <div className="quick">
              {QUICK.map((q) => (
                <button key={q} onClick={() => setStake(String(q))}>
                  {q}
                </button>
              ))}
            </div>
            {mode === 'EXPRESS' && (
              <div className="slip-sum">
                <span className="muted">{t('slip.totalOdds')}</span>
                <b>{fmtOdds(totalOdds)}</b>
              </div>
            )}
            <div className="slip-sum">
              <span className="muted">{t('slip.potential')}</span>
              <b className="ok">{fmtMoney(potential)} VC</b>
            </div>
            {user && (
              <div className="slip-sum">
                <span className="muted">{t('slip.balance')}</span>
                <b>{fmtMoney(user.balance)} VC</b>
              </div>
            )}
            {changed && (
              <label className="check">
                <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
                {t('slip.acceptChanges')}
              </label>
            )}
            {error && <div className="alert err">{error}</div>}
            {user ? (
              <button
                className="btn block lg"
                disabled={busy || amount <= 0 || expressInvalid || (changed && !accept) || totalStake > user.balance}
                onClick={place}
              >
                {t('slip.place')} · {fmtMoney(totalStake)} VC
              </button>
            ) : (
              <Link to="/login" className="btn block lg">
                {t('slip.loginToBet')}
              </Link>
            )}
            {user && totalStake > user.balance && <div className="hint err">{t('errors.INSUFFICIENT_FUNDS')}</div>}
          </div>
        </>
      )}
    </div>
  );
}
