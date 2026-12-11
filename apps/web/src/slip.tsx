import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

/** вибір у купоні: вихід, коефіцієнт на момент додавання і дані для показу */
export interface SlipItem {
  outcomeId: string;
  odds: number;
  code: string;
  marketType: string;
  line: number | null;
  eventId: string;
  home: string;
  away: string;
  isEsport: boolean;
}

interface SlipState {
  items: SlipItem[];
  has: (outcomeId: string) => boolean;
  toggle: (item: SlipItem) => void;
  remove: (outcomeId: string) => void;
  clear: () => void;
  updateOdds: (changes: { outcomeId: string; odds: number }[]) => void;
  open: boolean;
  setOpen: (v: boolean) => void;
}

const KEY = 'bet.slip';
const Ctx = createContext<SlipState>(null!);

/** купон ставок, лежить у localStorage, щоб не зникав після перезавантаження */
export function SlipProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<SlipItem[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? '[]');
    } catch {
      return [];
    }
  });
  const [open, setOpen] = useState(false);

  useEffect(() => localStorage.setItem(KEY, JSON.stringify(items)), [items]);

  const has = useCallback((id: string) => items.some((i) => i.outcomeId === id), [items]);

  const toggle = useCallback((item: SlipItem) => {
    setItems((xs) => {
      if (xs.some((x) => x.outcomeId === item.outcomeId)) return xs.filter((x) => x.outcomeId !== item.outcomeId);
      // інший вихід тієї ж події замінює попередній
      return [...xs.filter((x) => x.eventId !== item.eventId), item].slice(-10);
    });
  }, []);

  const remove = useCallback((id: string) => setItems((xs) => xs.filter((x) => x.outcomeId !== id)), []);
  const clear = useCallback(() => setItems([]), []);
  const updateOdds = useCallback((changes: { outcomeId: string; odds: number }[]) => {
    setItems((xs) =>
      xs.map((x) => {
        const c = changes.find((c) => c.outcomeId === x.outcomeId);
        return c ? { ...x, odds: c.odds } : x;
      }),
    );
  }, []);

  const value = useMemo(
    () => ({ items, has, toggle, remove, clear, updateOdds, open, setOpen }),
    [items, has, toggle, remove, clear, updateOdds, open],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useSlip = () => useContext(Ctx);
