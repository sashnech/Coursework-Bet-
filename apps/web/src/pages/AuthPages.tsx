import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { errorText } from '../format';

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="auth-wrap">
      <div className="card auth-card">
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

/** обгортка для сабміту форми зі станом "зайнято" і текстом помилки */
function useSubmit() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastError, setLastError] = useState<unknown>(null);
  const run = (fn: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setLastError(err);
      setError(errorText(t, err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, lastError, run };
}

export function LoginPage() {
  const { t } = useTranslation();
  const { login } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resent, setResent] = useState(false);
  const { busy, error, lastError, run } = useSubmit();
  const notVerified = lastError instanceof ApiError && lastError.code === 'EMAIL_NOT_VERIFIED';

  return (
    <AuthCard title={t('auth.loginTitle')}>
      <form className="stack" onSubmit={run(async () => {
        const u = await login(email.trim(), password);
        nav(u.role === 'ADMIN' ? '/admin' : '/');
      })}>
        <label className="field">
          {t('common.email')}
          <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </label>
        <label className="field">
          {t('common.password')}
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <div className="alert err">{error}</div>}
        {notVerified && (
          <button
            type="button"
            className="link-btn small"
            onClick={async () => {
              await api('/auth/resend-verification', { body: { email: email.trim() } });
              setResent(true);
            }}
          >
            {resent ? t('auth.resent') : t('auth.resend')}
          </button>
        )}
        <button className="btn block lg" disabled={busy}>{t('nav.login')}</button>
        <div className="row-between small">
          <Link to="/forgot-password">{t('auth.forgot')}</Link>
          <span className="muted">
            {t('auth.noAccount')} <Link to="/register">{t('nav.register')}</Link>
          </span>
        </div>
      </form>
    </AuthCard>
  );
}

export function RegisterPage() {
  const { t, i18n } = useTranslation();
  const [f, setF] = useState({ email: '', nickname: '', birthDate: '', password: '', acceptTerms: false });
  const [done, setDone] = useState(false);
  const [resent, setResent] = useState(false);
  const { busy, error, run } = useSubmit();
  const upd = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  if (done) {
    return (
      <AuthCard title={t('auth.registerTitle')}>
        <div className="stack">
          <div className="alert ok">{t('auth.registered')}</div>
          <div className="hint">{t('auth.mailpit')}</div>
          <button
            className="btn ghost"
            onClick={async () => {
              await api('/auth/resend-verification', { body: { email: f.email } });
              setResent(true);
            }}
          >
            {resent ? t('auth.resent') : t('auth.resend')}
          </button>
          <Link to="/login" className="btn">{t('nav.login')}</Link>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t('auth.registerTitle')}>
      <form className="stack" onSubmit={run(async () => {
        await api('/auth/register', { body: { ...f, email: f.email.trim(), language: i18n.language } });
        setDone(true);
      })}>
        <label className="field">
          {t('common.email')}
          <input type="email" autoComplete="email" value={f.email} onChange={upd('email')} required />
        </label>
        <label className="field">
          {t('auth.nickname')}
          <input value={f.nickname} onChange={upd('nickname')} pattern="[A-Za-z0-9_]{3,20}" required />
        </label>
        <label className="field">
          {t('auth.birthDate')}
          <input type="date" value={f.birthDate} onChange={upd('birthDate')} required max={new Date().toISOString().slice(0, 10)} />
        </label>
        <label className="field">
          {t('common.password')}
          <input type="password" autoComplete="new-password" value={f.password} onChange={upd('password')} required minLength={8} />
          <span className="hint">{t('auth.passwordHint')}</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={f.acceptTerms} onChange={upd('acceptTerms')} />
          <span>{t('auth.terms')}</span>
        </label>
        {error && <div className="alert err">{error}</div>}
        <button className="btn block lg" disabled={busy || !f.acceptTerms}>{t('nav.register')}</button>
        <div className="small muted center">
          {t('auth.haveAccount')} <Link to="/login">{t('nav.login')}</Link>
        </div>
      </form>
    </AuthCard>
  );
}

export function VerifyEmailPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const [state, setState] = useState<'wait' | 'ok' | string>('wait');
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    api('/auth/verify-email', { body: { token: params.get('token') ?? '' } })
      .then(() => setState('ok'))
      .catch((e) => setState(errorText(t, e)));
  }, [params, t]);
  return (
    <AuthCard title={t('auth.registerTitle')}>
      {state === 'wait' ? (
        <p className="muted center">{t('auth.verifying')}</p>
      ) : state === 'ok' ? (
        <div className="stack">
          <div className="alert ok">{t('auth.verified')}</div>
          <Link to="/login" className="btn">{t('nav.login')}</Link>
        </div>
      ) : (
        <div className="alert err">{state}</div>
      )}
    </AuthCard>
  );
}

export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useSubmit();
  return (
    <AuthCard title={t('auth.forgotTitle')}>
      {sent ? (
        <div className="stack">
          <div className="alert ok">{t('auth.forgotSent')}</div>
          <div className="hint">{t('auth.mailpit')}</div>
        </div>
      ) : (
        <form className="stack" onSubmit={run(async () => {
          await api('/auth/forgot-password', { body: { email: email.trim() } });
          setSent(true);
        })}>
          <label className="field">
            {t('common.email')}
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </label>
          {error && <div className="alert err">{error}</div>}
          <button className="btn block" disabled={busy}>{t('auth.sendLink')}</button>
          <Link to="/login" className="small center">{t('common.back')}</Link>
        </form>
      )}
    </AuthCard>
  );
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, run } = useSubmit();
  return (
    <AuthCard title={t('auth.resetTitle')}>
      {done ? (
        <div className="stack">
          <div className="alert ok">{t('auth.resetDone')}</div>
          <Link to="/login" className="btn">{t('nav.login')}</Link>
        </div>
      ) : (
        <form className="stack" onSubmit={run(async () => {
          await api('/auth/reset-password', { body: { token: params.get('token') ?? '', password } });
          setDone(true);
        })}>
          <label className="field">
            {t('profile.newPassword')}
            <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoFocus />
            <span className="hint">{t('auth.passwordHint')}</span>
          </label>
          {error && <div className="alert err">{error}</div>}
          <button className="btn block" disabled={busy}>{t('common.save')}</button>
        </form>
      )}
    </AuthCard>
  );
}
