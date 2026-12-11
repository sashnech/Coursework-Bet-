import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAuth } from '../auth';
import { useToast } from '../toast';
import { errorText, fmtFull, fmtTime } from '../format';
import { Empty, Spinner, Status } from '../components/ui';
import type { Ticket } from '../types';

/** звернення гравця і форма нового звернення */
export function SupportPage() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const toast = useToast();
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const { data } = useQuery({ queryKey: ['tickets'], queryFn: () => api<Ticket[]>('/support/tickets') });

  const create = async () => {
    try {
      const tk = await api<Ticket>('/support/tickets', { body: { subject, message } });
      nav(`/support/${tk.id}`);
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };

  return (
    <>
      <div className="page-head"><h1>{t('support.title')}</h1></div>
      <div className="grid2">
        <div className="card">
          <h2>{t('support.newTicket')}</h2>
          <div className="stack">
            <label className="field">{t('support.subject')}
              <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={120} />
            </label>
            <label className="field">{t('support.message')}
              <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={5} />
            </label>
            <button className="btn" disabled={subject.trim().length < 3 || !message.trim()} onClick={create}>{t('support.create')}</button>
          </div>
        </div>
        <div className="card">
          {!data ? <Spinner /> : data.length === 0 ? <Empty>{t('support.empty')}</Empty> : (
            <table>
              <tbody>
                {data.map((tk) => (
                  <tr key={tk.id} className="clickable" onClick={() => nav(`/support/${tk.id}`)}>
                    <td>
                      <b>{tk.subject}</b>
                      <div className="small muted">{fmtFull(tk.updatedAt)}</div>
                    </td>
                    <td className="right"><Status value={tk.status}>{t(`support.status.${tk.status}`)}</Status></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </>
  );
}

/** чат звернення, ним користуються і гравець, і адмін (staff = true) */
export function TicketChat({ id, staff }: { id: string; staff?: boolean }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const base = staff ? '/admin/support/tickets' : '/support/tickets';
  const key = staff ? ['admin', 'ticket', id] : ['ticket', id];
  const { data: tk } = useQuery({ queryKey: key, queryFn: () => api<Ticket>(`${base}/${id}`) });
  const [body, setBody] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [tk?.messages?.length]);

  const send = async () => {
    if (!body.trim()) return;
    try {
      await api(`${base}/${id}/messages`, { body: { body } });
      setBody('');
      qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast(errorText(t, e), 'err');
    }
  };
  const setStatus = async (status: string) => {
    if (staff) await api(`${base}/${id}`, { method: 'PATCH', body: { status } });
    else await api(`${base}/${id}/close`, { method: 'POST' });
    qc.invalidateQueries({ queryKey: key });
  };

  if (!tk) return <Spinner />;
  const closed = tk.status === 'CLOSED';
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>{tk.subject}</h2>
          {staff && tk.user && <div className="small muted">{tk.user.nickname} · {tk.user.email}</div>}
        </div>
        <div className="row">
          <Status value={tk.status}>{t(`support.status.${tk.status}`)}</Status>
          {!closed && <button className="btn ghost sm" onClick={() => setStatus('CLOSED')}>{t('support.closeTicket')}</button>}
          {closed && staff && <button className="btn ghost sm" onClick={() => setStatus('OPEN')}>{t('admin.resume')}</button>}
        </div>
      </div>
      <div className="chat">
        <div className="chat-msgs">
          {tk.messages?.map((m) => {
            const mine = staff ? m.isStaff : m.authorId === user?.id;
            return (
              <div key={m.id} className={`msg ${mine ? 'mine' : ''}`}>
                <div className="who">{m.isStaff ? `${t('support.staff')} · ${m.author.nickname}` : m.author.nickname} · {fmtTime(m.createdAt)}</div>
                {m.body}
              </div>
            );
          })}
          <div ref={end} />
        </div>
        {closed && !staff ? (
          <div className="alert info">{t('support.closed')}</div>
        ) : (
          <div className="chat-input">
            <textarea
              placeholder={t('support.write')}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button className="btn" onClick={send} disabled={!body.trim()}>{t('common.send')}</button>
          </div>
        )}
      </div>
    </div>
  );
}

export function TicketPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  return (
    <>
      <div className="page-head"><Link to="/support">← {t('support.title')}</Link></div>
      <TicketChat id={id!} />
    </>
  );
}
