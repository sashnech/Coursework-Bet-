import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { fmtDate, fmtTime, localDay, userTz } from '../format';
import { OddButton } from '../components/OddButton';
import { Empty, Pager, Spinner, SportIcon } from '../components/ui';
import type { EventItem, Paged } from '../types';

/** головна: лінія майбутніх подій з фільтрами за датою і пошуком */
export function LinePage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const sport = params.get('sport') ?? undefined;
  const tournament = params.get('tournament') ?? undefined;
  const date = params.get('date') ?? '';
  const page = Number(params.get('page') ?? 1);

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in patch)) next.delete('page');
    setParams(next);
  };

  const { data, isLoading } = useQuery({
    queryKey: ['events', { sport, tournament, date, q: params.get('q'), page }],
    queryFn: () =>
      api<Paged<EventItem>>('/events', {
        query: { sport, tournament, date, tz: userTz(), q: params.get('q'), page, pageSize: 40 },
      }),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });

  // групування за днями
  const groups = useMemo(() => {
    const m = new Map<string, EventItem[]>();
    for (const e of data?.items ?? []) {
      const k = new Date(e.startsAt).toDateString();
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return [...m.values()];
  }, [data]);

  const today = localDay(0);
  const tomorrow = localDay(1);

  return (
    <>
      <div className="filters">
        <div className="tabs">
          <button className={`tab ${!date ? 'on' : ''}`} onClick={() => set({ date: null })}>{t('line.allDates')}</button>
          <button className={`tab ${date === today ? 'on' : ''}`} onClick={() => set({ date: today })}>{t('line.today')}</button>
          <button className={`tab ${date === tomorrow ? 'on' : ''}`} onClick={() => set({ date: tomorrow })}>{t('line.tomorrow')}</button>
        </div>
        <form
          className="grow"
          style={{ minWidth: 200 }}
          onSubmit={(e) => {
            e.preventDefault();
            set({ q: q.trim() || null });
          }}
        >
          <input placeholder={`🔍  ${t('line.searchPh')}`} value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => set({ q: q.trim() || null })} />
        </form>
      </div>

      {isLoading ? (
        <Spinner />
      ) : !data?.items.length ? (
        <Empty>{t('line.noEvents')}</Empty>
      ) : (
        groups.map((g) => (
          <div key={g[0].startsAt}>
            <div className="day-head">{fmtDate(g[0].startsAt)}</div>
            <div className="ev-list">
              {g.map((e) => (
                <EventRow key={e.id} e={e} />
              ))}
            </div>
          </div>
        ))
      )}
      {data && <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={(p) => set({ page: String(p) })} />}
    </>
  );
}

function EventRow({ e }: { e: EventItem }) {
  const { t } = useTranslation();
  const m = e.mainMarket;
  return (
    <div className="ev-row">
      <div className="ev-time">
        <b>{fmtTime(e.startsAt)}</b>
      </div>
      <Link to={`/event/${e.id}`} className="ev-teams">
        <div className="t">{e.home}</div>
        <div className="t">{e.away}</div>
        <div className="meta">
          <SportIcon code={e.sport.code} />
          <span>{e.tournament.name}</span>
          {e.bestOf && <span className="tag">{t('line.bo', { n: e.bestOf })}</span>}
        </div>
      </Link>
      <div className="ev-odds">
        {m?.outcomes.map((o) => (
          <OddButton key={o.id} outcome={o} market={m} event={e} />
        ))}
      </div>
      <Link to={`/event/${e.id}`} className="ev-more">
        {e.marketsCount > 1 ? t('line.markets', { n: e.marketsCount - 1 }) : '›'}
      </Link>
    </div>
  );
}
