import type { TFunction } from 'i18next';
import i18n from './i18n';
import { ApiError } from './api';

/** хелпери форматування для інтерфейсу */

const locale = () => (i18n.language === 'en' ? 'en-GB' : 'uk-UA');

export const fmtMoney = (v: number | null | undefined) =>
  (v ?? 0).toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const fmtOdds = (v: number) => v.toFixed(2);

export const fmtDateTime = (s: string | Date) =>
  new Date(s).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export const fmtFull = (s: string | Date) =>
  new Date(s).toLocaleString(locale(), {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });

export const fmtTime = (s: string | Date) =>
  new Date(s).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

export const fmtDate = (s: string | Date) =>
  new Date(s).toLocaleDateString(locale(), { weekday: 'short', day: '2-digit', month: 'long' });

/** лінія зі знаком: -1.5 → "−1.5", 1.5 → "+1.5" */
const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : '0');

/** назва ринку з урахуванням дисципліни (у кіберспорті тотал/фора за картами) */
export function marketLabel(t: TFunction, type: string, line: number | null, isEsport = false) {
  if (type === 'TOTAL') return t(isEsport ? 'market.TOTAL_esport' : 'market.TOTAL', { line });
  if (type === 'HANDICAP') return t(isEsport ? 'market.HANDICAP_esport' : 'market.HANDICAP');
  return t(`market.${type}`);
}

/** коротка назва виходу: П1 / Х / П2 / Більше 2.5 / Ф1 (−1.5)… */
export function outcomeLabel(t: TFunction, type: string, code: string, line: number | null) {
  if (type === 'TOTAL') return t(`outcome.${code}`, { line });
  if (type === 'HANDICAP' && line != null) {
    return code === 'HOME'
      ? t('outcome.H_HOME', { line: signed(line) })
      : t('outcome.H_AWAY', { line: signed(-line) });
  }
  return t(`outcome.${code}`);
}

/** текст помилки API мовою інтерфейсу */
export function errorText(t: TFunction, e: unknown) {
  if (e instanceof ApiError) {
    const key = `errors.${e.code}`;
    if (i18n.exists(key)) {
      let s = t(key, e.data as Record<string, unknown>);
      if (e.code === 'INVALID_CREDENTIALS' && typeof e.data.attemptsLeft === 'number') {
        s += `. ${t('auth.attemptsLeft', { n: e.data.attemptsLeft })}`;
      }
      if (e.code === 'TOO_MANY_ATTEMPTS' && e.data.retryAt) {
        s += `. ${t('auth.retryAt', { time: fmtTime(e.data.retryAt as string) })}`;
      }
      return s;
    }
    return e.code;
  }
  if (e instanceof TypeError) return t('errors.NETWORK');
  return t('errors.UNKNOWN_ERROR');
}

/** локальна дата YYYY-MM-DD зі зсувом у днях */
export function localDay(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const userTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
