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
            ADAPTIVE HLS STREAMING PLATFORM
          </span>
          <h1 className="landing-headline">
            Cinema-grade streaming, built from the edge down.
          </h1>
          <p className="landing-lead">
            Stream adaptive 480p / 720p / 1080p fMP4 video through a cached Nginx media edge,
            switch between maturity-isolated household profiles, and upload directly to object
            storage in Creator Studio.
          </p>

          <div className="hero-actions" style={{ justifyContent: 'center' }}>
            <Link to="/signup" className="btn btn-hero-play">
              <PlayIcon size={18} />
              <span>Get Started Free</span>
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
            <h3>Adaptive HLS + Edge Cache</h3>
            <p>
              Expiring MD5 <code>secure_link</code> manifests with keyframe-aligned 480p, 720p, and
              1080p renditions, WebVTT subtitles, and automatic resume seeking.
            </p>
          </article>

          <article className="card landing-feature-card">
            <div className="landing-icon-box">
              <ShieldIcon size={20} />
            </div>
            <h3>Two-Tier Ed25519 Profiles</h3>
            <p>
              Memory-only JWTs with HttpOnly rotating refresh families and up to 5 isolated viewer
              or Kids profiles enforced cryptographically at playback time.
            </p>
          </article>

          <article className="card landing-feature-card">
            <div className="landing-icon-box">
              <UploadIcon size={20} />
            </div>
            <h3>Creator Direct-to-S3 Studio</h3>
            <p>
              Resumable parallel multipart uploads directly to SeaweedFS S3 with asynchronous FFmpeg
              transcode leases and one-click catalog publishing.
            </p>
          </article>

          <article className="card landing-feature-card">
            <div className="landing-icon-box">
              <ClockIcon size={20} />
            </div>
            <h3>Personalized Discovery</h3>
            <p>
              Redis write-behind watch progress, Continue Watching queues, My List bookmarks,
              time-decayed Trending rows, and item-item recommendations.
            </p>
          </article>
        </div>

        <section className="card landing-cta-band">
          <div>
            <h2 style={{ margin: '0 0 0.35rem' }}>Ready to explore the local catalog?</h2>
            <p style={{ margin: 0, color: 'var(--muted)' }}>
              Sign in with your account or register a new viewer account verified cleanly through
              Mailpit.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <Link to="/login" className="btn btn-primary">
              Sign In
            </Link>
            <Link to="/verify" className="btn">
              Verify Email
            </Link>
          </div>
        </section>
      </section>
    </div>
  );
}
