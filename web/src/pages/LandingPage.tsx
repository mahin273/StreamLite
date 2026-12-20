import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckIcon,
  ChevronRightIcon,
  PlayIcon,
  ShieldIcon,
  UploadIcon,
} from '../components/Icons.js';

const SHOWCASE_POSTERS = [
  { title: 'Big Buck Bunny', tag: 'Animation • 0+', gradient: 'linear-gradient(155deg, #0b2e26 0%, #14532d 55%, #07090f 100%)' },
  { title: 'Sintel', tag: 'Fantasy • 13+', gradient: 'linear-gradient(155deg, #3b0d1e 0%, #991b1b 55%, #07090f 100%)' },
  { title: 'Tears of Steel', tag: 'Sci-Fi • 16+', gradient: 'linear-gradient(155deg, #0a1f44 0%, #1d4ed8 55%, #07090f 100%)' },
  { title: 'Cosmos Laundromat', tag: 'Drama • 13+', gradient: 'linear-gradient(155deg, #2e1065 0%, #6d28d9 55%, #07090f 100%)' },
  { title: 'Elephants Dream', tag: 'Mystery • 13+', gradient: 'linear-gradient(155deg, #27200e 0%, #b45309 55%, #07090f 100%)' },
  { title: 'Open Anthology', tag: 'Series • 7+', gradient: 'linear-gradient(155deg, #320c18 0%, #be123c 55%, #07090f 100%)' },
];

const FAQS = [
  {
    q: 'What can I watch on StreamLite?',
    a: 'Browse curated Creative Commons films, episodic indie series, and community uploads sorted into Trending Top Picks, Continue Watching, and personalized genre rows.',
  },
  {
    q: 'How do household and Kids profiles work?',
    a: 'Every account supports up to 5 separate profiles, each keeping its own My List, watch history, and maturity age rating (including Kids profiles capped at 12+).',
  },
  {
    q: 'Will my place stay saved if I pause or switch devices?',
    a: 'Yes. Playback progress syncs automatically while you watch so you can resume any movie or jump straight to the next episode whenever you come back.',
  },
  {
    q: 'Can I upload and publish my own videos?',
    a: 'Accounts with Creator access can create movies or series, upload artwork, video files, and WebVTT subtitles directly from Creator Studio in the browser.',
  },
];

export function LandingPage() {
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <div className="landing-page">
      {/* 1. Cinema Poster Mosaic Backdrop Hero */}
      <section className="landing-hero-cinema">
        <div className="landing-poster-mosaic" aria-hidden="true">
          {SHOWCASE_POSTERS.concat(SHOWCASE_POSTERS).map((item, idx) => (
            <div
              key={`${item.title}-${idx}`}
              className="landing-mosaic-tile"
              style={{ background: item.gradient }}
            >
              <span className="landing-mosaic-tag">{item.tag}</span>
              <strong>{item.title}</strong>
            </div>
          ))}
        </div>
        <div className="landing-hero-scrim" aria-hidden="true" />

        <div className="landing-hero-inner">
          <span className="prime-included-pill" style={{ marginBottom: '1.1rem', display: 'inline-block' }}>
            STREAMLITE CINEMA
          </span>
          <h1 className="landing-headline">
            Movies, series, and indie originals — ready to play.
          </h1>
          <p className="landing-lead">
            Create personal profiles for your household, resume right where you paused, and stream
            smooth HD video without distractions.
          </p>

          <div className="hero-actions" style={{ justifyContent: 'center' }}>
            <Link to="/signup" className="btn btn-apple-play">
              <PlayIcon size={18} />
              <span>Start Watching Free</span>
            </Link>
            <Link to="/login" className="btn btn-glass">
              Sign In
            </Link>
          </div>
        </div>
      </section>

      <div className="page-shell" style={{ paddingTop: '1rem' }}>
        {/* 2. Alternating Split Product Showcases */}
        <section className="landing-showcase-stack">
          <div className="landing-showcase-row">
            <div className="landing-showcase-copy">
              <span className="hero-badge">ADAPTIVE PLAYBACK</span>
              <h2>Smooth HD video that adjusts to your screen and connection.</h2>
              <p>
                Switch effortlessly from 480p to 1080p, turn on multi-language subtitles, control
                playback from your keyboard, and jump straight into the next episode.
              </p>
            </div>

            <div className="landing-device-frame">
              <div className="landing-mock-player">
                <div className="landing-mock-screen">
                  <span className="poster-badge">NOW PLAYING</span>
                  <div className="landing-mock-play-circle">
                    <PlayIcon size={22} />
                  </div>
                  <div className="landing-mock-caption">
                    <span>Subtitles: English (CC)</span>
                  </div>
                </div>
                <div className="landing-mock-controls">
                  <div className="upload-meter" style={{ margin: '0 0 0.65rem' }}>
                    <div className="upload-meter-fill" style={{ width: '62%' }} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem', color: 'var(--muted)' }}>
                    <span>Sintel &bull; 08:42 / 14:48</span>
                    <span className="pill">1080p ABR</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="landing-showcase-row landing-showcase-reverse">
            <div className="landing-showcase-copy">
              <span className="hero-badge">HOUSEHOLD PROFILES</span>
              <h2>Separate recommendations and safe spaces for kids.</h2>
              <p>
                Add up to 5 individual profiles on one account. Each profile maintains its own
                Continue Watching rail, My List bookmarks, and age rating boundaries.
              </p>
            </div>

            <div className="landing-device-frame">
              <div className="landing-mock-profiles">
                <div className="landing-mock-profile-card">
                  <div className="profile-avatar-btn" style={{ width: '62px', height: '62px', fontSize: '1.15rem', background: 'linear-gradient(135deg, #059669, #064e3b)' }}>
                    MV
                  </div>
                  <div>
                    <strong>Main Viewer</strong>
                    <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>Full Catalog &bull; 18+</div>
                  </div>
                  <span className="pill" style={{ marginLeft: 'auto' }}>Active</span>
                </div>

                <div className="landing-mock-profile-card">
                  <div className="profile-avatar-btn" style={{ width: '62px', height: '62px', fontSize: '1.15rem', background: 'linear-gradient(135deg, #06b6d4, #4f46e5)' }}>
                    KI
                  </div>
                  <div>
                    <strong>Kids Profile</strong>
                    <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>Family Friendly &bull; Max 7+</div>
                  </div>
                  <ShieldIcon size={18} style={{ marginLeft: 'auto', color: '#38bdf8' }} />
                </div>
              </div>
            </div>
          </div>

          <div className="landing-showcase-row">
            <div className="landing-showcase-copy">
              <span className="hero-badge">FOR FILMMAKERS</span>
              <h2>Publish movies and episodic series right from Creator Studio.</h2>
              <p>
                Upload full source video files directly from your browser with live progress tracking
                and automatic HD preparation — no external desktop tools required.
              </p>
            </div>

            <div className="landing-device-frame">
              <div className="landing-mock-studio">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700 }}>
                    <UploadIcon size={17} /> Upload Progress
                  </span>
                  <span className="pill" style={{ color: '#4ade80', borderColor: 'rgba(74, 222, 128, 0.35)' }}>
                    <CheckIcon size={13} /> READY TO PUBLISH
                  </span>
                </div>
                <div style={{ fontSize: '0.86rem', marginBottom: '0.35rem' }}>
                  <strong>Open_Movie_Feature_Cut.mp4</strong>
                </div>
                <div className="upload-meter">
                  <div className="upload-meter-fill" style={{ width: '100%' }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: 'var(--muted)' }}>
                  <span>480p / 720p / 1080p prepared</span>
                  <span>100%</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 3. FAQ Accordion */}
        <section className="landing-faq-section">
          <h2 className="landing-section-title" style={{ textAlign: 'center', fontSize: '1.75rem', marginBottom: '1.5rem' }}>
            Frequently Asked Questions
          </h2>
          <div className="landing-faq-list">
            {FAQS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q} className="landing-faq-item">
                  <button
                    type="button"
                    className="landing-faq-trigger"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                  >
                    <span>{item.q}</span>
                    <ChevronRightIcon
                      size={18}
                      style={{
                        transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                        transition: 'transform 160ms ease',
                      }}
                    />
                  </button>
                  {isOpen ? <div className="landing-faq-body">{item.a}</div> : null}
                </div>
              );
            })}
          </div>
        </section>

        {/* 4. Bottom Conversion CTA */}
        <section className="card landing-cta-band">
          <div>
            <h2 style={{ margin: '0 0 0.35rem' }}>Ready to start watching?</h2>
            <p style={{ margin: 0, color: 'var(--muted)' }}>
              Create a free viewer account in seconds or sign in to continue where you left off.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <Link to="/signup" className="btn btn-hero-play">
              Get Started
            </Link>
            <Link to="/login" className="btn btn-glass">
              Sign In
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
