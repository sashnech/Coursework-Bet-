import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from './auth';
import { Footer, Header, LineLayout, PageLayout } from './components/Layout';
import { LiveBridge } from './components/LiveBridge';
import { Empty, Spinner } from './components/ui';
import { LinePage } from './pages/LinePage';
import { EventPage } from './pages/EventPage';
import { ForgotPasswordPage, LoginPage, RegisterPage, ResetPasswordPage, VerifyEmailPage } from './pages/AuthPages';
import { BetsPage } from './pages/BetsPage';
import { CheckoutPage, WalletPage } from './pages/WalletPage';
import { ResponsiblePage } from './pages/ResponsiblePage';
import { NotificationsPage } from './pages/NotificationsPage';
import { SupportPage, TicketPage } from './pages/SupportPage';
import { ProfilePage } from './pages/ProfilePage';
import { AdminAudit, AdminDashboard, AdminLayout, AdminTickets, AdminUser, AdminUsers, AdminEvents } from './pages/admin/AdminPages';
import { AdminEventPage, AdminMargins, AdminResults, AdminSettings } from './pages/admin/AdminTrading';

/** захист маршрутів: кабінет лише після входу, адмінка лише для ADMIN */
function RequireAuth({ children, admin }: { children: ReactNode; admin?: boolean }) {
  const { user, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Spinner />;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (admin && user.role !== 'ADMIN') return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** сторінки входу й реєстрації не показуємо, якщо вже залогінений */
function GuestOnly({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <Spinner />;
  return user ? <Navigate to="/" replace /> : <>{children}</>;
}

function NotFound() {
  const { t } = useTranslation();
  return <Empty>404 · {t('common.empty')}</Empty>;
}

export function App() {
  return (
    <>
      <Header />
      <LiveBridge />
      <Routes>
        <Route element={<LineLayout />}>
          <Route index element={<LinePage />} />
          <Route path="event/:id" element={<EventPage />} />
        </Route>
        <Route element={<PageLayout />}>
          <Route path="login" element={<GuestOnly><LoginPage /></GuestOnly>} />
          <Route path="register" element={<GuestOnly><RegisterPage /></GuestOnly>} />
          <Route path="verify-email" element={<VerifyEmailPage />} />
          <Route path="forgot-password" element={<ForgotPasswordPage />} />
          <Route path="reset-password" element={<ResetPasswordPage />} />
          <Route path="bets" element={<RequireAuth><BetsPage /></RequireAuth>} />
          <Route path="wallet" element={<RequireAuth><WalletPage /></RequireAuth>} />
          <Route path="wallet/checkout/:id" element={<RequireAuth><CheckoutPage /></RequireAuth>} />
          <Route path="responsible" element={<RequireAuth><ResponsiblePage /></RequireAuth>} />
          <Route path="notifications" element={<RequireAuth><NotificationsPage /></RequireAuth>} />
          <Route path="support" element={<RequireAuth><SupportPage /></RequireAuth>} />
          <Route path="support/:id" element={<RequireAuth><TicketPage /></RequireAuth>} />
          <Route path="profile" element={<RequireAuth><ProfilePage /></RequireAuth>} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route path="admin" element={<RequireAuth admin><AdminLayout /></RequireAuth>}>
          <Route index element={<AdminDashboard />} />
          <Route path="events" element={<AdminEvents />} />
          <Route path="events/:id" element={<AdminEventPage />} />
          <Route path="results" element={<AdminResults />} />
          <Route path="users" element={<AdminUsers />} />
          <Route path="users/:id" element={<AdminUser />} />
          <Route path="tickets" element={<AdminTickets />} />
          <Route path="tickets/:id" element={<AdminTickets />} />
          <Route path="margins" element={<AdminMargins />} />
          <Route path="settings" element={<AdminSettings />} />
          <Route path="audit" element={<AdminAudit />} />
        </Route>
      </Routes>
      <Footer />
    </>
  );
}
