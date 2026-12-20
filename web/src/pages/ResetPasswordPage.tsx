import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import { useAuth } from '../context/AuthContext.js';

export function ResetPasswordPage() {
  const { authClient } = useAuth();
  const [searchParams] = useSearchParams();

  const [token, setToken] = useState(searchParams.get('token') ?? '');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setDoneMessage(null);
    setSubmitting(true);
    try {
      const res = await authClient.resetPassword(token.trim(), newPassword);
      setDoneMessage(res.message);
      setNewPassword('');
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to reset password');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-backdrop">
      <div className="card auth-card">
        <h1 style={{ marginTop: 0 }}>Reset Password</h1>

        {error ? (
          <div className="alert-error">
            <p>{error}</p>
          </div>
        ) : null}

        {doneMessage ? (
          <div className="alert-success">
            <p style={{ margin: 0 }}>{doneMessage}</p>
            <div style={{ marginTop: '0.75rem' }}>
              <Link to="/login" className="btn btn-primary">
                Sign In With New Password
              </Link>
            </div>
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="form-group">
            <label htmlFor="reset-token">Reset Token</label>
            <input
              id="reset-token"
              type="text"
              required
              minLength={64}
              maxLength={64}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label htmlFor="reset-password">New Password</label>
            <input
              id="reset-password"
              type="password"
              required
              minLength={10}
              maxLength={128}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>

          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
            {submitting ? 'Updating...' : 'Reset Password'}
          </button>
        </form>
      </div>
    </div>
  );
}
