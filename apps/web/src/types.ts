/** типи відповідей API, які використовує клієнт */

export type Role = 'PLAYER' | 'ADMIN';
export type Lang = 'uk' | 'en';

export interface Me {
  id: string;
  email: string;
  nickname: string;
  role: Role;
  language: Lang;
  timezone: string;
  birthDate: string;
  notifyEmail: boolean;
  notifyBets: boolean;
  notifySupport: boolean;
  createdAt: string;
  balance: number;
  sessionReminderMinutes: number | null;
}

export interface Outcome {
  id: string;
  code: string;
  odds: number;
  result: string;
}

export interface Market {
  id: string;
  type: string;
  line: number | null;
  status: string;
  outcomes: Outcome[];
}

export interface SportRef {
  code: string;
  name: string;
  isEsport: boolean;
}

export interface EventItem {
  id: string;
  sport: SportRef;
  tournament: { id: string; name: string; country?: string | null };
  home: string;
  away: string;
  startsAt: string;
  bestOf: number | null;
  status: string;
  mainMarket: Market | null;
  marketsCount: number;
}

export interface EventDetail extends Omit<EventItem, 'mainMarket' | 'marketsCount'> {
  scoreHome: number | null;
  scoreAway: number | null;
  markets: Market[];
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Sport {
  id: string;
  code: string;
  name: string;
  isEsport: boolean;
  events: number;
  tournaments: { id: string; name: string; country: string | null; events: number }[];
}

export interface Bet {
  id: string;
  type: 'SINGLE' | 'EXPRESS';
  stake: number;
  totalOdds: number;
  potentialWin: number;
  status: 'PENDING' | 'WON' | 'LOST' | 'REFUNDED';
  payout: number | null;
  createdAt: string;
  settledAt: string | null;
  selections: {
    id: string;
    outcomeId: string;
    code: string;
    odds: number;
    result: string;
    market: { id: string; type: string; line: number | null };
    event: {
      id: string;
      home: string;
      away: string;
      startsAt: string;
      status: string;
      scoreHome: number | null;
      scoreAway: number | null;
      sport: string;
      tournament: string;
    };
  }[];
}

export interface WalletSummary {
  balance: number;
  inPendingBets: number;
  pendingBetsCount: number;
  dailyBonus: number;
  canClaimBonus: boolean;
  nextBonusAt: string | null;
}

export interface Txn {
  id: string;
  type: string;
  amount: number;
  balanceAfter: number;
  betId: string | null;
  paymentId: string | null;
  comment: string | null;
  createdAt: string;
}

export interface Notification {
  id: string;
  type: string;
  params: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export interface Ticket {
  id: string;
  userId: string;
  subject: string;
  status: 'OPEN' | 'ANSWERED' | 'CLOSED';
  createdAt: string;
  updatedAt: string;
  user?: { id?: string; nickname: string; email: string };
  _count?: { messages: number };
  messages?: TicketMessage[];
}

export interface TicketMessage {
  id: string;
  ticketId: string;
  authorId: string;
  isStaff: boolean;
  body: string;
  createdAt: string;
  author: { nickname: string };
}

export interface OddsUpdate {
  outcomeId: string;
  marketId: string;
  eventId: string;
  odds: number;
  prev: number;
}
