import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import { useAuth } from '../context/AuthContext.js';

export function VerifyEmailPage() {
  const { authClient } = useAuth();
  const [searchParams] = useSearchParams();
  const queryToken = searchParams.get('token') ?? '';

  const [token, setToken] = useState(queryToken);
  const [resendEmail, setResendEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!queryToken) {
      return;
    }
    let active = true;
    setSubmitting(true);
    void authClient
      .verifyEmail(queryToken)
      .then((res) => {
        if (active) {
          setStatusMessage(res.message);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof ApiRequestError ? err.detail : 'Email verification failed');
        }
      })
      .finally(() => {
        if (active) {
          setSubmitting(false);
        }
      });

    return () => {
      active = false;
    };
  }, [authClient, queryToken]);

  const handleVerify = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMessage(null);
    setSubmitting(true);
    try {
      const res = await authClient.verifyEmail(token.trim());
      setStatusMessage(res.message);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Verification failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMessage(null);
    setSubmitting(true);
    try {
      const res = await authClient.resendVerification(resendEmail.trim());
      setStatusMessage(res.message);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to resend verification email');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-backdrop">
      <div className="card auth-card">
        <h1 style={{ marginTop: 0 }}>Verify Email</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.92rem' }}>
          Paste the 64-character hex verification token from Mailpit or request a fresh link.
        </p>

        {error ? (
          <div className="alert-error">
            <p>{error}</p>
          </div>
        ) : null}

        {statusMessage ? (
          <div className="alert-success">
            <p style={{ margin: 0 }}>{statusMessage}</p>
            <div style={{ marginTop: '0.75rem' }}>
              <Link to="/login" className="btn btn-primary">
                Proceed to Sign In
              </Link>
            </div>
          </div>
        ) : null}

        <form onSubmit={(e) => void handleVerify(e)} style={{ marginBottom: '1.5rem' }}>
          <div className="form-group">
            <label htmlFor="verify-token">Verification Token</label>
            <input
              id="verify-token"
              type="text"
              required
              minLength={64}
              maxLength={64}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
            Verify Email
          </button>
        </form>

        <hr style={{ borderColor: 'var(--border)', borderStyle: 'solid', margin: '1.25rem 0' }} />

        <form onSubmit={(e) => void handleResend(e)}>
          <div className="form-group">
            <label htmlFor="resend-email">Resend Verification Link</label>
            <input
              id="resend-email"
              type="email"
              required
              placeholder="you@example.com"
              value={resendEmail}
              onChange={(e) => setResendEmail(e.target.value)}
            />
          </div>
          <button type="submit" className="btn" style={{ width: '100%' }} disabled={submitting}>
            Resend Verification Email
          </button>
        </form>
      </div>
    </div>
  );
}
