import { Link } from 'react-router-dom';
import {
  ClockIcon,
  PlayIcon,
  ShieldIcon,
  UploadIcon,
} from '../components/Icons.js';

export function LandingPage() {
  return (
    <div className="landing-page">
      <section className="landing-hero">
        <div className="landing-hero-glow" aria-hidden="true" />
        <div className="landing-hero-inner">
          <span className="hero-badge" style={{ marginBottom: '1.1rem', display: 'inline-block' }}>
            STREAM WITHOUT CLUTTER
          </span>
          <h1 className="landing-headline">
            Movies, series, and indie originals — ready to play.
          </h1>
          <p className="landing-lead">
            Create separate profiles for everyone in your home, pick up right where you paused,
            and discover titles tailored to what you actually watch.
          </p>

          <div className="hero-actions" style={{ justifyContent: 'center' }}>
            <Link to="/signup" className="btn btn-hero-play">
              <PlayIcon size={18} />
              <span>Start Watching Free</span>
            </Link>
            <Link to="/login" className="btn btn-glass">
              Sign In
            </Link>
          </div>
        </div>
      </section>

      <section className="page-shell" style={{ paddingTop: 0 }}>
        <div className="landing-features-grid">
          <article className="card landing-feature-card">
            <div className="landing-icon-box">
              <PlayIcon size={20} />
            </div>
            <h3>Smooth HD Playback</h3>
            <p>
              Automatically adjusts video quality up to 1080p for your connection, complete with
              subtitles, keyboard controls, and next-episode prompts.
            </p>
          </article>

          <article className="card landing-feature-card">
            <div className="landing-icon-box">
              <ShieldIcon size={20} />
            </div>
            <h3>Profiles for Everyone</h3>
            <p>
              Keep up to 5 personal watchlists and recommendations per account — including
              dedicated Kids profiles with safe age limits.
            </p>
          </article>

          <article className="card landing-feature-card">
            <div className="landing-icon-box">
              <ClockIcon size={20} />
            </div>
            <h3>Pick Up Where You Left Off</h3>
            <p>
              Save movies and shows to My List, rate titles you finish, and resume mid-episode
              without hunting for your timestamp.
            </p>
          </article>

          <article className="card landing-feature-card">
            <div className="landing-icon-box">
              <UploadIcon size={20} />
            </div>
            <h3>Publish Your Own Films</h3>
            <p>
              Filmmakers can open Creator Studio to upload movies, seasons, artwork, and subtitles
              directly from the browser.
            </p>
          </article>
        </div>

        <section className="landing-steps-section">
          <h2 className="landing-section-title">How It Works</h2>
          <div className="landing-steps-grid">
            <div className="card landing-step-card">
              <span className="landing-step-num">1</span>
              <h3>Create an Account</h3>
              <p>Sign up with your email and confirm your verification link in seconds.</p>
            </div>
            <div className="card landing-step-card">
              <span className="landing-step-num">2</span>
              <h3>Choose a Profile</h3>
              <p>Select your viewer or Kids profile so search and rows match your preferences.</p>
            </div>
            <div className="card landing-step-card">
              <span className="landing-step-num">3</span>
              <h3>Press Play</h3>
              <p>Browse Trending or Personalized Picks, save favorites, and stream instantly.</p>
            </div>
          </div>
        </section>

        <section className="card landing-cta-band">
          <div>
            <h2 style={{ margin: '0 0 0.35rem' }}>Ready to start watching?</h2>
            <p style={{ margin: 0, color: 'var(--muted)' }}>
              Sign in with your account or verify your email link to unlock your personal catalog.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <Link to="/signup" className="btn btn-primary">
              Create Free Account
            </Link>
            <Link to="/login" className="btn">
              Sign In
            </Link>
          </div>
        </section>
      </section>
    </div>
  );
}
