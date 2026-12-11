import { useTranslation } from 'react-i18next';
import { useLiveOdds } from '../live';
import { useSlip } from '../slip';
import { fmtOdds, outcomeLabel } from '../format';
import type { Market, Outcome } from '../types';

interface Props {
  outcome: Outcome;
  market: Market;
  event: { id: string; home: string; away: string; sport: { isEsport: boolean }; status: string; startsAt: string };
}

/** кнопка коефіцієнта: додає вихід у купон і підсвічує зміну коефіцієнта наживо */
export function OddButton({ outcome, market, event }: Props) {
  const { t } = useTranslation();
  const slip = useSlip();
  const { odds, dir } = useLiveOdds(outcome.id, outcome.odds);
  const selected = slip.has(outcome.id);
  const closed =
    market.status !== 'OPEN' || event.status !== 'SCHEDULED' || new Date(event.startsAt) <= new Date();

  return (
    <button
      className={`odd ${selected ? 'sel' : ''} ${dir ?? ''}`}
      disabled={closed}
      title={closed ? t('slip.unavailable') : undefined}
      onClick={() =>
        slip.toggle({
          outcomeId: outcome.id,
          odds,
          code: outcome.code,
          marketType: market.type,
          line: market.line,
          eventId: event.id,
          home: event.home,
          away: event.away,
          isEsport: event.sport.isEsport,
        })
      }
    >
      <span className="lbl">{outcomeLabel(t, market.type, outcome.code, market.line)}</span>
      <span className="val">
        {closed && market.status === 'SUSPENDED' ? '🔒' : fmtOdds(odds)}
        {dir && <span className="arrow">{dir === 'up' ? '▲' : '▼'}</span>}
      </span>
    </button>
  );
}
