import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import { useAuth } from '../context/AuthContext.js';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email.trim(), password);
      navigate('/profiles', { replace: true });
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to sign in');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-backdrop">
      <div className="card auth-card">
        <span className="hero-badge" style={{ display: 'inline-block', marginBottom: '0.75rem' }}>
          ED25519 MEMORY SESSION
        </span>
        <h1 style={{ margin: '0 0 0.4rem' }}>Welcome Back</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.9rem', marginTop: 0 }}>
          Sign in to pick your viewer profile and stream adaptive HLS titles.
        </p>

        {error ? (
          <div className="alert-error">
            <p>{error}</p>
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="form-group">
            <label htmlFor="login-email">Email</label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              placeholder="viewer@streamlite.local"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <div
          style={{
            marginTop: '1.15rem',
            display: 'flex',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.6rem',
            fontSize: '0.86rem',
            color: 'var(--muted)',
          }}
        >
          <Link to="/signup" style={{ color: 'var(--text)' }}>
            Create account
          </Link>
          <Link to="/forgot" style={{ color: 'var(--text)' }}>
            Forgot password?
          </Link>
          <Link to="/verify" style={{ color: 'var(--text)' }}>
            Verify email
          </Link>
        </div>
      </div>
    </div>
  );
}
