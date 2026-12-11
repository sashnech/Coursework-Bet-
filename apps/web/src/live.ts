import { useEffect, useState, useSyncExternalStore } from 'react';
import { io, type Socket } from 'socket.io-client';
import { tokens } from './api';
import type { OddsUpdate } from './types';

/**
 * оновлення в реальному часі через Socket.IO.
 * коефіцієнти з WebSocket лежать в окремому сховищі:
 * кнопки коефіцієнтів і купон підписуються на нього й підсвічують зміну (вгору/вниз)
 */

type Listener = () => void;
const live = new Map<string, { odds: number; dir: 'up' | 'down'; at: number }>();
const listeners = new Set<Listener>();
let version = 0;

export function applyOdds(updates: OddsUpdate[]) {
  for (const u of updates) live.set(u.outcomeId, { odds: u.odds, dir: u.odds > u.prev ? 'up' : 'down', at: Date.now() });
  version++;
  listeners.forEach((l) => l());
}

const subscribe = (l: Listener) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** актуальний коефіцієнт виходу і напрям останньої зміни (підсвітка 3 с) */
export function useLiveOdds(outcomeId: string, fallback: number) {
  useSyncExternalStore(subscribe, () => version);
  const l = live.get(outcomeId);
  const [, tick] = useState(0);
  const fresh = l && Date.now() - l.at < 3000;
  useEffect(() => {
    if (!fresh) return;
    const t = setTimeout(() => tick((x) => x + 1), 3000 - (Date.now() - l!.at));
    return () => clearTimeout(t);
  }, [fresh, l]);
  return { odds: l?.odds ?? fallback, dir: fresh ? l!.dir : null };
}

export const getLiveOdds = (outcomeId: string) => live.get(outcomeId)?.odds;

let socket: Socket | null = null;

/** одне з'єднання на вкладку, токен передається при кожному (пере)підключенні */
export function getSocket() {
  socket ??= io({
    path: '/socket.io',
    transports: ['websocket'],
    auth: (cb) => cb({ token: tokens.access }),
  });
  return socket;
}

/** перепідключення після входу/виходу, щоб сервер додав сокет у кімнату користувача */
export function reconnectSocket() {
  const s = getSocket();
  s.disconnect();
  s.connect();
}
