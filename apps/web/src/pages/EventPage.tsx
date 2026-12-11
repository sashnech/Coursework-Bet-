import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { fmtFull, marketLabel } from '../format';
import { OddButton } from '../components/OddButton';
import { Spinner, SportIcon, Status } from '../components/ui';
import type { EventDetail } from '../types';

const initials = (s: string) =>
  s.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

/** сторінка події: усі ринки з коефіцієнтами */
export function EventPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const { data: e, isLoading } = useQuery({
    queryKey: ['event', id],
    queryFn: () => api<EventDetail>(`/events/${id}`),
    refetchInterval: 60_000,
  });
  if (isLoading || !e) return <Spinner />;
  const started = e.status !== 'SCHEDULED' || new Date(e.startsAt) <= new Date();

  return (
    <>
      <div className="ev-hero">
        <div className="crumbs">
          <Link to="/">{t('nav.line')}</Link> ›
          <Link to={`/?sport=${e.sport.code}`}>{t(`sports.${e.sport.code}`, e.sport.name)}</Link> ›
          <Link to={`/?sport=${e.sport.code}&tournament=${e.tournament.id}`}>{e.tournament.name}</Link>
        </div>
        <div className="teams">
          <div className="team">
            <div className="team-ava">{initials(e.home)}</div>
            <div>{e.home}</div>
          </div>
          <div className="mid">
            {e.scoreHome != null ? (
              <b style={{ fontSize: 28 }}>{e.scoreHome} : {e.scoreAway}</b>
            ) : (
              <b>{fmtFull(e.startsAt)}</b>
            )}
            <div className="row" style={{ justifyContent: 'center', marginTop: 6 }}>
              <SportIcon code={e.sport.code} />
              {e.bestOf && <span className="tag">{t('line.bo', { n: e.bestOf })}</span>}
              {e.status !== 'SCHEDULED' && <Status value={e.status}>{t(`admin.eventStatus.${e.status}`)}</Status>}
            </div>
          </div>
          <div className="team away">
            <div className="team-ava">{initials(e.away)}</div>
            <div>{e.away}</div>
          </div>
        </div>
      </div>

      {started && <div className="alert warn mb">{t('event.started')}</div>}

      {e.markets.map((m) => (
        <div className="market" key={m.id}>
          <div className="market-head">
            <span>{marketLabel(t, m.type, m.line, e.sport.isEsport)}</span>
            {m.status === 'SUSPENDED' && <Status value="SUSPENDED">{t('event.suspended')}</Status>}
          </div>
          <div className="market-body">
            {m.outcomes.map((o) => (
              <OddButton key={o.id} outcome={o} market={m} event={e} />
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
