import { useState, type FormEvent, type ReactNode } from 'react';
import {
  BrowserRouter,
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
  useNavigate,
} from 'react-router-dom';
import { Footer } from './components/Footer.js';
import { LogoutIcon, SearchIcon, ShieldIcon, UploadIcon } from './components/Icons.js';
import { AuthProvider, useAuth } from './context/AuthContext.js';
import { getAvatarTheme } from './lib/ui-helpers.js';
import { AccountPage } from './pages/AccountPage.js';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage.js';
import { HistoryPage } from './pages/HistoryPage.js';
import { HomePage } from './pages/HomePage.js';
import { LandingPage } from './pages/LandingPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { MyListPage } from './pages/MyListPage.js';
import { ProfilesPage } from './pages/ProfilesPage.js';
import { ResetPasswordPage } from './pages/ResetPasswordPage.js';
import { SearchPage } from './pages/SearchPage.js';
import { SignupPage } from './pages/SignupPage.js';
import { StudioPage } from './pages/StudioPage.js';
import { TitleDetailPage } from './pages/TitleDetailPage.js';
import { VerifyEmailPage } from './pages/VerifyEmailPage.js';
import { WatchPage } from './pages/WatchPage.js';

function TopBar() {
  const { isAuthenticated, hasProfile, profile, user, claims, logout } = useAuth();
  const navigate = useNavigate();
  const [quickQuery, setQuickQuery] = useState('');

  const role = claims?.role ?? user?.role ?? 'viewer';
  const isCreatorOrAdmin = role === 'creator' || role === 'admin';
  const avatar = profile ? getAvatarTheme(profile.name, profile.isKids) : null;

  const handleQuickSearch = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = quickQuery.trim();
    if (!trimmed) {
      navigate('/search');
      return;
    }
    navigate(`/search?q=${encodeURIComponent(trimmed)}`);
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <Link to="/" className="brand">
          STREAMLITE
        </Link>
        {isAuthenticated ? (
          <nav className="nav-links" aria-label="Primary navigation">
            {hasProfile ? (
              <>
                <NavLink to="/" end className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
                  Home
                </NavLink>
                <NavLink to="/search?type=movie" className={() => 'nav-link'}>
                  Movies
                </NavLink>
                <NavLink to="/search?type=series" className={() => 'nav-link'}>
                  Series
                </NavLink>
                <NavLink to="/list" className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
                  My List
                </NavLink>
                <NavLink to="/history" className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
                  History
                </NavLink>
              </>
            ) : null}
            {isCreatorOrAdmin ? (
              <NavLink to="/studio" className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <UploadIcon size={15} />
                  Studio
                </span>
              </NavLink>
            ) : null}
            <NavLink to="/account" className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                <ShieldIcon size={15} />
                Account
              </span>
            </NavLink>
          </nav>
        ) : null}
      </div>

      <div className="nav-actions">
        {isAuthenticated && hasProfile ? (
          <form className="topbar-search" onSubmit={handleQuickSearch} role="search">
            <span className="topbar-search-icon">
              <SearchIcon size={15} />
            </span>
            <input
              type="search"
              aria-label="Search titles"
              placeholder="Search titles, cast..."
              value={quickQuery}
              onChange={(e) => setQuickQuery(e.target.value)}
            />
          </form>
        ) : null}

        {isAuthenticated ? (
          <>
            {profile && avatar ? (
              <Link to="/profiles" className="profile-chip" title="Switch or manage profiles">
                <span className="profile-chip-avatar" style={{ background: avatar.gradient }}>
                  {avatar.initials}
                </span>
                <span>{profile.name}</span>
                <span className="profile-chip-age">
                  {profile.isKids ? 'KIDS' : `${profile.ageLimit}+`}
                </span>
              </Link>
            ) : (
              <Link to="/profiles" className="btn">
                Profiles
              </Link>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => void logout()}
              title="Sign Out"
            >
              <LogoutIcon size={15} />
              <span>Sign Out</span>
            </button>
          </>
        ) : (
          <>
            <Link to="/signup" className="btn">
              Sign Up
            </Link>
            <Link to="/login" className="btn btn-primary">
              Sign In
            </Link>
          </>
        )}
      </div>
    </header>
  );
}

function RootHomeOrLanding() {
  const { initializing, isAuthenticated, hasProfile } = useAuth();

  if (initializing) {
    return (
      <div className="page-shell">
        <div className="skeleton skeleton-hero" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LandingPage />;
  }

  if (!hasProfile) {
    return <Navigate to="/profiles" replace />;
  }

  return <HomePage />;
}

function RequireProfileRoute({ children }: { children: ReactNode }) {
  const { initializing, isAuthenticated, hasProfile } = useAuth();

  if (initializing) {
    return (
      <div className="page-shell">
        <div className="skeleton skeleton-hero" />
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

function RequireCreatorRoute({ children }: { children: ReactNode }) {
  const { initializing, isAuthenticated, claims, user } = useAuth();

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

  const role = claims?.role ?? user?.role ?? 'viewer';
  if (role !== 'creator' && role !== 'admin') {
    return (
      <div className="page-shell">
        <div className="alert-error">
          <h3>Creator Access Required</h3>
          <p>Only creator or admin accounts can access Creator Studio.</p>
        </div>
        <Link to="/" className="btn">
          Back Home
        </Link>
      </div>
    );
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
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/verify" element={<VerifyEmailPage />} />
          <Route path="/forgot" element={<ForgotPasswordPage />} />
          <Route path="/reset" element={<ResetPasswordPage />} />

          <Route
            path="/profiles"
            element={
              <RequireAccountRoute>
                <ProfilesPage />
              </RequireAccountRoute>
            }
          />
          <Route
            path="/account"
            element={
              <RequireAccountRoute>
                <AccountPage />
              </RequireAccountRoute>
            }
          />
          <Route
            path="/studio"
            element={
              <RequireCreatorRoute>
                <StudioPage />
              </RequireCreatorRoute>
            }
          />

          <Route path="/" element={<RootHomeOrLanding />} />
          <Route
            path="/search"
            element={
              <RequireProfileRoute>
                <SearchPage />
              </RequireProfileRoute>
            }
          />
          <Route
            path="/list"
            element={
              <RequireProfileRoute>
                <MyListPage />
              </RequireProfileRoute>
            }
          />
          <Route
            path="/history"
            element={
              <RequireProfileRoute>
                <HistoryPage />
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
        <Footer />
      </AuthProvider>
    </BrowserRouter>
  );
}
