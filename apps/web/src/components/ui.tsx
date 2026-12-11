import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** дрібні спільні компоненти */

export const Spinner = () => <div className="spinner" />;

export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

export function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const { t } = useTranslation();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="pager">
      <button className="btn ghost sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        ← {t('common.prev')}
      </button>
      <span>{t('common.page', { page, pages })}</span>
      <button className="btn ghost sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        {t('common.next')} →
      </button>
    </div>
  );
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** модалка підтвердження дії (за потреби з паролем) */
export function Confirm({
  title, text, danger, withPassword, onConfirm, onClose,
}: {
  title: string;
  text: ReactNode;
  danger?: boolean;
  withPassword?: boolean;
  onConfirm: (password?: string) => Promise<unknown> | void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="muted">{text}</div>
      {withPassword && (
        <label className="field mt">
          {t('rg.confirmPassword')}
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
        </label>
      )}
      <div className="actions">
        <button className="btn ghost" onClick={onClose}>{t('common.cancel')}</button>
        <button
          className={`btn ${danger ? 'danger' : ''}`}
          disabled={busy || (withPassword && !pw)}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm(withPassword ? pw : undefined);
              onClose();
            } finally {
              setBusy(false);
            }
          }}
        >
          {t('common.confirm')}
        </button>
      </div>
    </Modal>
  );
}

const COLORS: Record<string, string> = {
  PENDING: 'yellow', WON: 'green', LOST: 'red', REFUNDED: 'gray',
  WIN: 'green', LOSE: 'red', VOID: 'gray',
  OPEN: 'green', ANSWERED: 'blue', CLOSED: 'gray',
  SCHEDULED: 'blue', STARTED: 'yellow', FINISHED: 'yellow', SETTLED: 'green', CANCELLED: 'gray',
  SUSPENDED: 'yellow', ACTIVE: 'green', BLOCKED: 'red',
  SUCCEEDED: 'green', FAILED: 'red',
};

export const Status = ({ value, children }: { value: string; children: ReactNode }) => (
  <span className={`status ${COLORS[value] ?? 'gray'}`}>{children}</span>
);

export const SportIcon = ({ code }: { code: string }) => (
  <span className={`sport-ico ${code}`}>{code === 'football' ? '⚽' : code === 'cs2' ? 'CS' : code === 'dota2' ? 'D2' : '★'}</span>
);
