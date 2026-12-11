import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { fmtFull } from '../format';
import { Empty, Spinner } from '../components/ui';
import { useNotificationText } from '../components/LiveBridge';
import type { Notification } from '../types';

/** посилання зі сповіщення на потрібний розділ */
const linkOf = (n: Notification) =>
  n.type.startsWith('BET_') ? '/bets'
  : n.type === 'SUPPORT_REPLY' ? `/support/${n.params.ticketId}`
  : n.type === 'LIMITS' ? '/responsible'
  : '/wallet';

export function NotificationsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const text = useNotificationText();
  const { data } = useQuery({
    queryKey: ['notifications', 'list'],
    queryFn: () => api<{ items: Notification[]; unreadCount: number }>('/notifications'),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['notifications'] });

  return (
    <>
      <div className="page-head">
        <h1>{t('notif.title')}</h1>
        {!!data?.unreadCount && (
          <button className="btn ghost sm" onClick={async () => { await api('/notifications/read-all', { method: 'POST' }); refresh(); }}>
            {t('notif.readAll')}
          </button>
        )}
      </div>
      <div className="card">
        {!data ? (
          <Spinner />
        ) : data.items.length === 0 ? (
          <Empty>{t('notif.empty')}</Empty>
        ) : (
          data.items.map((n) => (
            <div key={n.id} className={`notif-item ${n.readAt ? '' : 'unread'}`}>
              <span className="dot" />
              <div className="grow">
                <Link
                  to={linkOf(n)}
                  style={{ color: 'var(--text)', fontWeight: n.readAt ? 400 : 600 }}
                  onClick={() => !n.readAt && api(`/notifications/${n.id}/read`, { method: 'POST' }).then(refresh)}
                >
                  {text(n)}
                </Link>
                <div className="small muted">{fmtFull(n.createdAt)}</div>
              </div>
            </div>
          ))
        )}
      </div>
    </>
  );
}
