import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import { useAuth } from '../context/AuthContext.js';

export function SignupPage() {
  const { authClient } = useAuth();

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);
    setSubmitting(true);
    try {
      const res = await authClient.register({
        displayName: displayName.trim(),
        email: email.trim(),
        password,
      });
      setSuccessMessage(res.message);
      setPassword('');
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to create account');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-backdrop">
      <div className="card auth-card">
        <h1 style={{ marginTop: 0 }}>Create Account</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.92rem' }}>
          Passwords must be 10–128 characters. After signup, check your inbox for the verification token.
        </p>

        {error ? (
          <div className="alert-error">
            <p>{error}</p>
          </div>
        ) : null}

        {successMessage ? (
          <div className="alert-success">
            <p style={{ margin: 0 }}>{successMessage}</p>
            <div style={{ marginTop: '0.75rem' }}>
              <Link to="/verify" className="btn btn-primary">
                Enter Verification Token
              </Link>
            </div>
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="form-group">
            <label htmlFor="signup-name">Display Name</label>
            <input
              id="signup-name"
              type="text"
              required
              minLength={2}
              maxLength={50}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label htmlFor="signup-email">Email</label>
            <input
              id="signup-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label htmlFor="signup-password">Password</label>
            <input
              id="signup-password"
              type="password"
              required
              minLength={10}
              maxLength={128}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={submitting}>
            {submitting ? 'Submitting...' : 'Create Account'}
          </button>
        </form>

        <div style={{ marginTop: '1rem', fontSize: '0.88rem', color: 'var(--muted)' }}>
          Already registered?{' '}
          <Link to="/login" style={{ color: 'var(--text)' }}>
            Sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
