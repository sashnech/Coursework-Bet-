import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth';
import { useToast } from '../toast';
import { applyOdds, getSocket, reconnectSocket } from '../live';
import { api } from '../api';
import { Modal } from './ui';
import type { Notification, OddsUpdate } from '../types';

/** текст сповіщення мовою інтерфейсу (сервер зберігає лише тип і параметри) */
export function useNotificationText() {
  const { t } = useTranslation();
  return (n: Pick<Notification, 'type' | 'params'>) => {
    if (n.type === 'LIMITS' && n.params.delayed) return t('notif.LIMITS_delayed');
    return t(`notif.${n.type}`, { ...n.params, defaultValue: n.type });
  };
}

/**
 * підписки на події WebSocket: коефіцієнти, стан ринків, баланс, сповіщення, чат підтримки;
 * отримані дані або оновлюють кеш запитів, або роблять його застарілим
 */
export function LiveBridge() {
  const qc = useQueryClient();
  const { user, setBalance } = useAuth();
  const toast = useToast();
  const text = useNotificationText();

  // після входу/виходу сокет перепідключається з новим токеном
  useEffect(() => {
    reconnectSocket();
  }, [user?.id]);

  useEffect(() => {
    const s = getSocket();
    const onOdds = (u: OddsUpdate[]) => applyOdds(u);
    const onMarket = (m: { eventId: string }) => {
      qc.invalidateQueries({ queryKey: ['event', m.eventId] });
      qc.invalidateQueries({ queryKey: ['events'] });
      qc.invalidateQueries({ queryKey: ['admin', 'event', m.eventId] });
    };
    const onBalance = (b: { balance: number }) => {
      setBalance(b.balance);
      qc.invalidateQueries({ queryKey: ['wallet'] });
    };
    const onNotification = (n: Notification) => {
      toast(text(n), n.type === 'BET_LOST' ? 'info' : 'ok');
      qc.invalidateQueries({ queryKey: ['notifications'] });
      if (n.type.startsWith('BET_')) qc.invalidateQueries({ queryKey: ['bets'] });
    };
    const onSupport = (p: { ticketId: string }) => {
      qc.invalidateQueries({ queryKey: ['tickets'] });
      qc.invalidateQueries({ queryKey: ['ticket', p.ticketId] });
      qc.invalidateQueries({ queryKey: ['admin', 'tickets'] });
      qc.invalidateQueries({ queryKey: ['admin', 'ticket', p.ticketId] });
    };
    const onResults = () => qc.invalidateQueries({ queryKey: ['admin'] });
    s.on('odds', onOdds);
    s.on('market', onMarket);
    s.on('balance', onBalance);
    s.on('notification', onNotification);
    s.on('support', onSupport);
    s.on('results', onResults);
    return () => {
      s.off('odds', onOdds);
      s.off('market', onMarket);
      s.off('balance', onBalance);
      s.off('notification', onNotification);
      s.off('support', onSupport);
      s.off('results', onResults);
    };
  }, [qc, setBalance, toast, text]);

  return <SessionReminder />;
}

/**
 * нагадування про тривалість сесії (відповідальна гра):
 * кожні N хв показує, скільки триває сесія і скільки за неї поставлено
 */
function SessionReminder() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [shown, setShown] = useState<{ min: number; staked: number } | null>(null);
  const interval = user?.sessionReminderMinutes;

  useEffect(() => {
    if (!user || !interval) return;
    if (!sessionStorage.getItem('bet.sessionStart')) sessionStorage.setItem('bet.sessionStart', String(Date.now()));
    const start = Number(sessionStorage.getItem('bet.sessionStart'));
    const timer = setInterval(async () => {
      const min = Math.floor((Date.now() - start) / 60000);
      const last = Number(sessionStorage.getItem('bet.lastReminder') ?? 0);
      if (min > 0 && min % interval === 0 && min !== last) {
        sessionStorage.setItem('bet.lastReminder', String(min));
        const r = await api<{ items: { stake: number }[] }>('/bets', { query: { from: new Date(start).toISOString() } }).catch(
          () => ({ items: [] }),
        );
        setShown({ min, staked: r.items.reduce((a, b) => a + b.stake, 0) });
      }
    }, 20_000);
    return () => clearInterval(timer);
  }, [user, interval]);

  if (!shown) return null;
  return (
    <Modal title={t('rg.sessionTitle', { min: shown.min })} onClose={() => setShown(null)}>
      <p className="muted">{t('rg.sessionText', { staked: shown.staked })}</p>
      <div className="actions">
        <a className="btn ghost" href="/responsible">{t('nav.responsible')}</a>
        <button className="btn" onClick={() => setShown(null)}>{t('rg.continue')}</button>
      </div>
    </Modal>
  );
}
