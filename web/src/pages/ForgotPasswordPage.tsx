import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import { useAuth } from '../context/AuthContext.js';

export function ForgotPasswordPage() {
  const { authClient } = useAuth();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sentMessage, setSentMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSentMessage(null);
    setSubmitting(true);
    try {
      const res = await authClient.forgotPassword(email.trim());
      setSentMessage(res.message);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to send reset request');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-backdrop">
      <div className="card auth-card">
        <h1 style={{ marginTop: 0 }}>Forgot Password</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.92rem' }}>
          Single-use reset tokens expire after 30 minutes and revoke existing sessions on completion.
        </p>

        {error ? (
          <div className="alert-error">
            <p>{error}</p>
          </div>
        ) : null}

        {sentMessage ? (
          <div className="alert-success">
            <p style={{ margin: 0 }}>{sentMessage}</p>
            <div style={{ marginTop: '0.75rem' }}>
              <Link to="/reset" className="btn btn-primary">
                Enter Reset Token
              </Link>
            </div>
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="form-group">
            <label htmlFor="forgot-email">Account Email</label>
            <input
              id="forgot-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
            {submitting ? 'Sending...' : 'Request Reset Link'}
          </button>
        </form>

        <div style={{ marginTop: '1rem', fontSize: '0.88rem' }}>
          <Link to="/login" style={{ color: 'var(--muted)' }}>
            &larr; Back to Sign In
          </Link>
        </div>
      </div>
    </div>
  );
}
