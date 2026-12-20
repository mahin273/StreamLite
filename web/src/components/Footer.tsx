import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.js';

export function Footer() {
  const { isAuthenticated, hasProfile } = useAuth();

  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div>
          <div className="brand" style={{ fontSize: '1.1rem', marginBottom: '0.45rem' }}>
            STREAMLITE
          </div>
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.85rem', maxWidth: '340px' }}>
            Adaptive HLS streaming, family-isolated viewer profiles, and Creator Studio uploads.
          </p>
        </div>

        <div className="site-footer-links">
          {isAuthenticated && hasProfile ? (
            <>
              <Link to="/">Home</Link>
              <Link to="/search">Explore Catalog</Link>
              <Link to="/list">My List</Link>
              <Link to="/history">Watch History</Link>
              <Link to="/account">Account</Link>
            </>
          ) : (
            <>
              <Link to="/">Home</Link>
              <Link to="/signup">Create Account</Link>
              <Link to="/login">Sign In</Link>
              <Link to="/verify">Verify Email</Link>
              <Link to="/forgot">Reset Password</Link>
            </>
          )}
        </div>
      </div>
    </footer>
  );
}
