import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import { useAuth } from '../context/AuthContext.js';

export function AccountPage() {
  const { user, profile, claims, logoutAll } = useAuth();
  const navigate = useNavigate();

  const [revokingAll, setRevokingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogoutAll = async () => {
    setError(null);
    setRevokingAll(true);
    try {
      await logoutAll();
      navigate('/login', { replace: true });
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to revoke all sessions');
      setRevokingAll(false);
    }
  };

  const expiresIso = claims?.exp ? new Date(claims.exp * 1000).toLocaleTimeString() : 'Unknown';

  return (
    <div className="page-shell">
      <h1>Account Security</h1>
      <p style={{ color: 'var(--muted)' }}>
        Inspect your active in-memory JWT claims and revoke refresh token families across all devices.
      </p>

      {error ? (
        <div className="alert-error">
          <p>{error}</p>
        </div>
      ) : null}

      <div className="card" style={{ marginBottom: '1.25rem' }}>
        <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>Active Session Token</h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem' }}>
          <div>
            <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>User ID</div>
            <code>{claims?.sub ?? user?.id ?? 'n/a'}</code>
          </div>
          <div>
            <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>Role</div>
            <span className="pill">{(claims?.role ?? user?.role ?? 'viewer').toUpperCase()}</span>
          </div>
          <div>
            <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>Email Verified</div>
            <span className="pill">
              {(claims?.emailVerified ?? user?.emailVerified) ? 'Verified' : 'Pending Verification'}
            </span>
          </div>
          <div>
            <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>Session ID (sid)</div>
            <code>{claims?.sid ?? 'n/a'}</code>
          </div>
          <div>
            <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>Active Profile</div>
            <span>
              {profile
                ? `${profile.name} (${profile.ageLimit}+)`
                : claims?.pid
                  ? `${claims.pid} (${claims.age ?? 18}+)`
                  : 'None selected'}
            </span>
          </div>
          <div>
            <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>Access JWT Expires</div>
            <span>{expiresIso}</span>
          </div>
        </div>

        <div style={{ marginTop: '1.25rem', display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={revokingAll}
            onClick={() => void handleLogoutAll()}
          >
            {revokingAll ? 'Revoking All Sessions...' : 'Sign Out All Devices (Revoke All Sessions)'}
          </button>
          <Link to="/profiles" className="btn">
            Manage Profiles
          </Link>
          {!(claims?.emailVerified ?? user?.emailVerified) ? (
            <Link to="/verify" className="btn">
              Verify Email
            </Link>
          ) : null}
        </div>
      </div>

      <div className="alert-info">
        <strong>Backend Endpoint Status (Design Doc vs Live Auth Service)</strong>
        <p style={{ margin: '0.45rem 0 0' }}>
          <code>POST /auth/logout-all</code> and profile CRUD endpoints are wired live above. Per{' '}
          <code>services/auth/src/http/auth.controller.ts</code>, <code>POST /auth/change-password</code>,{' '}
          <code>GET/PATCH/DELETE /me</code>, and <code>GET/DELETE /me/sessions</code> are not implemented in{' '}
          <code>auth-svc</code> yet and are intentionally not mocked here. To rotate a forgotten password, use{' '}
          <Link to="/forgot" style={{ textDecoration: 'underline' }}>
            Forgot Password
          </Link>
          .
        </p>
      </div>
    </div>
  );
}
