import type { ReactNode } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.js';
import { HomePage } from './pages/HomePage.js';
import { LoginPage } from './pages/LoginPage.js';
import { ProfilesPage } from './pages/ProfilesPage.js';
import { TitleDetailPage } from './pages/TitleDetailPage.js';
import { WatchPage } from './pages/WatchPage.js';

function TopBar() {
  const { isAuthenticated, profile, logout } = useAuth();

  return (
    <header className="topbar">
      <Link to="/" className="brand">
        STREAMLITE
      </Link>
      <div className="nav-actions">
        {profile ? <span className="pill">{profile.name} ({profile.ageLimit}+)</span> : null}
        {isAuthenticated ? (
          <>
            <Link to="/profiles" className="btn">
              Profiles
            </Link>
            <button type="button" className="btn" onClick={() => void logout()}>
              Sign Out
            </button>
          </>
        ) : (
          <Link to="/login" className="btn btn-primary">
            Sign In
          </Link>
        )}
      </div>
    </header>
  );
}

function RequireProfileRoute({ children }: { children: ReactNode }) {
  const { initializing, isAuthenticated, hasProfile } = useAuth();

  if (initializing) {
    return (
      <div className="page-shell">
        <p style={{ color: 'var(--muted)' }}>Restoring session...</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (!hasProfile) {
    return <Navigate to="/profiles" replace />;
  }

  return <>{children}</>;
}

function RequireAccountRoute({ children }: { children: ReactNode }) {
  const { initializing, isAuthenticated } = useAuth();

  if (initializing) {
    return (
      <div className="page-shell">
        <p style={{ color: 'var(--muted)' }}>Restoring session...</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <TopBar />
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/profiles"
            element={
              <RequireAccountRoute>
                <ProfilesPage />
              </RequireAccountRoute>
            }
          />
          <Route
            path="/"
            element={
              <RequireProfileRoute>
                <HomePage />
              </RequireProfileRoute>
            }
          />
          <Route
            path="/title/:slug"
            element={
              <RequireProfileRoute>
                <TitleDetailPage />
              </RequireProfileRoute>
            }
          />
          <Route
            path="/watch/:videoId"
            element={
              <RequireProfileRoute>
                <WatchPage />
              </RequireProfileRoute>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
