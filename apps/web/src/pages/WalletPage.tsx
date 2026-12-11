import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAuth } from '../auth';
import { useToast } from '../toast';
import { errorText, fmtFull, fmtMoney } from '../format';
import { Empty, Pager, Spinner, Status } from '../components/ui';
import type { Paged, Txn, WalletSummary } from '../types';

/** гаманець: баланс, щоденний бонус, поповнення й історія операцій */
export function WalletPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { setBalance } = useAuth();
  const [amount, setAmount] = useState('500');
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const w = useQuery({ queryKey: ['wallet'], queryFn: () => api<WalletSummary>('/wallet') });
  const tx = useQuery({
    queryKey: ['wallet', 'tx', type, page],
    queryFn: () => api<Paged<Txn>>('/wallet/transactions', { query: { type, page } }),
    placeholderData: keepPreviousData,
  });

  const claim = async () => {
    try {
      const r = await api<{ balance: number }>('/wallet/daily-bonus', { method: 'POST' });
      setBalance(r.balance);
      toast(t('wallet.bonusClaimed'));
      qc.invalidateQueries({ queryKey: ['wallet'] });
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };

  const deposit = async () => {
    setError(null);
    try {
      const r = await api<{ paymentId: string; redirectUrl: string }>('/payments/deposit', { body: { amount: Number(amount) } });
      // сторінка тестової оплати всередині застосунку
      nav(new URL(r.redirectUrl).pathname);
    } catch (e) {
      setError(errorText(t, e));
    }
  };

  return (
    <>
      <div className="page-head"><h1>{t('wallet.title')}</h1></div>
      {!w.data ? (
        <Spinner />
      ) : (
        <div className="grid3 mb">
          <div className="stat">
            <div className="k">{t('wallet.balance')}</div>
            <div className="v">{fmtMoney(w.data.balance)} <span className="ok small">VC</span></div>
            <div className="small muted">{t('wallet.inBets')}: {fmtMoney(w.data.inPendingBets)} VC ({w.data.pendingBetsCount})</div>
          </div>
          <div className="stat">
            <div className="k">{t('wallet.bonus')}</div>
            {w.data.canClaimBonus ? (
              <button className="btn mt" onClick={claim}>🎁 {t('wallet.claim', { amount: w.data.dailyBonus })}</button>
            ) : (
              <div className="small muted mt">{t('wallet.nextBonus', { time: fmtFull(w.data.nextBonusAt!) })}</div>
            )}
          </div>
          <div className="stat">
            <div className="k">{t('wallet.deposit')}</div>
            <div className="row mt">
              <input className="grow" style={{ width: 90 }} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
              <button className="btn" onClick={deposit} disabled={!Number(amount)}>{t('wallet.pay')}</button>
            </div>
            <div className="quick mt">
              {[100, 500, 1000, 5000].map((v) => <button key={v} onClick={() => setAmount(String(v))}>{v}</button>)}
            </div>
            {error && <div className="alert err mt">{error}</div>}
          </div>
        </div>
      )}
      <div className="alert info mb">{t('wallet.depositHint')}</div>

      <div className="card">
        <div className="card-head">
          <h2>{t('wallet.history')}</h2>
          <select className="inline-input" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
            <option value="">{t('common.all')}</option>
            {['DEPOSIT', 'BET', 'WIN', 'REFUND', 'DAILY_BONUS', 'WELCOME_BONUS', 'ADJUSTMENT'].map((k) => (
              <option key={k} value={k}>{t(`wallet.type.${k}`)}</option>
            ))}
          </select>
        </div>
        {!tx.data ? (
          <Spinner />
        ) : tx.data.items.length === 0 ? (
          <Empty>{t('common.empty')}</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('admin.when')}</th><th>{t('admin.action')}</th><th className="right">VC</th><th className="right">{t('wallet.balance')}</th></tr></thead>
              <tbody>
                {tx.data.items.map((x) => (
                  <tr key={x.id}>
                    <td className="muted nowrap">{fmtFull(x.createdAt)}</td>
                    <td>{t(`wallet.type.${x.type}`)}{x.comment && <span className="muted small"> · {x.comment}</span>}</td>
                    <td className={`right mono ${x.amount >= 0 ? 'ok' : ''}`}>{x.amount > 0 ? '+' : ''}{fmtMoney(x.amount)}</td>
                    <td className="right mono">{fmtMoney(x.balanceAfter)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {tx.data && <Pager page={page} total={tx.data.total} pageSize={tx.data.pageSize} onPage={setPage} />}
      </div>
    </>
  );
}

/**
 * сторінка вбудованої тестової оплати.
 * працює як платіжна форма: картки 4242… проходять, 4000 0000 0000 0002 відхиляється
 */
export function CheckoutPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const nav = useNavigate();
  const { setBalance } = useAuth();
  const qc = useQueryClient();
  const [card, setCard] = useState({ cardNumber: '4242 4242 4242 4242', expiry: '12/30', cvc: '123', holder: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = useQuery({ queryKey: ['payment', id], queryFn: () => api<{ id: string; amount: number; status: string }>(`/payments/${id}`) });
  const cfg = useQuery({ queryKey: ['payments', 'config'], queryFn: () => api<{ testCards: { success: string; declined: string } }>('/payments/config') });

  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ balance: number }>(`/payments/${id}/mock-pay`, {
        body: { ...card, cardNumber: card.cardNumber.replace(/\s/g, ''), holder: card.holder || 'TEST' },
      });
      if (r.balance != null) setBalance(r.balance);
      qc.invalidateQueries({ queryKey: ['wallet'] });
      await p.refetch();
    } catch (e) {
      setError(errorText(t, e));
      await p.refetch();
    } finally {
      setBusy(false);
    }
  };

  if (!p.data) return <Spinner />;
  const fmtCard = (v: string) => v.replace(/\D/g, '').slice(0, 16).replace(/(\d{4})(?=\d)/g, '$1 ');
  return (
    <div className="auth-wrap">
      <div className="card auth-card">
        <div className="row-between mb">
          <h2 style={{ margin: 0 }}>💳 {t('checkout.title')}</h2>
          <Status value={p.data.status}>{t(`checkout.status.${p.data.status}`)}</Status>
        </div>
        <div className="stat mb">
          <div className="k">{t('checkout.amount')}</div>
          <div className="v">{fmtMoney(p.data.amount)} VC</div>
        </div>
        {p.data.status === 'SUCCEEDED' ? (
          <div className="stack">
            <div className="alert ok">{t('checkout.done')}</div>
            <button className="btn" onClick={() => nav('/wallet')}>{t('nav.wallet')}</button>
          </div>
        ) : p.data.status === 'FAILED' ? (
          <div className="stack">
            <div className="alert err">{error ?? t('errors.CARD_DECLINED')}</div>
            <button className="btn ghost" onClick={() => nav('/wallet')}>{t('common.back')}</button>
          </div>
        ) : (
          <div className="stack">
            <label className="field">{t('checkout.card')}
              <input inputMode="numeric" value={card.cardNumber} onChange={(e) => setCard({ ...card, cardNumber: fmtCard(e.target.value) })} />
            </label>
            <div className="grid2">
              <label className="field">{t('checkout.expiry')}
                <input value={card.expiry} onChange={(e) => setCard({ ...card, expiry: e.target.value.slice(0, 5) })} />
              </label>
              <label className="field">{t('checkout.cvc')}
                <input inputMode="numeric" value={card.cvc} onChange={(e) => setCard({ ...card, cvc: e.target.value.replace(/\D/g, '').slice(0, 3) })} />
              </label>
            </div>
            <label className="field">{t('checkout.holder')}
              <input value={card.holder} onChange={(e) => setCard({ ...card, holder: e.target.value.toUpperCase() })} placeholder="IVAN PETRENKO" />
            </label>
            {cfg.data?.testCards && (
              <div className="hint">{t('checkout.testCards', { ok: fmtCard(cfg.data.testCards.success), fail: fmtCard(cfg.data.testCards.declined) })}</div>
            )}
            {error && <div className="alert err">{error}</div>}
            <button className="btn block lg" disabled={busy} onClick={pay}>{t('checkout.pay')} {fmtMoney(p.data.amount)} VC</button>
            <button className="btn ghost block" onClick={() => nav('/wallet')}>{t('common.cancel')}</button>
          </div>
        )}
      </div>
    </div>
  );
}
