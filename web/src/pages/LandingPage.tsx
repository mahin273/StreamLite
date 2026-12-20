import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ChevronRightIcon,
  ClockIcon,
  PlayIcon,
  ShieldIcon,
  UploadIcon,
} from '../components/Icons.js';

const FAQS = [
  {
    q: 'What can I watch on StreamLite?',
    a: 'Explore featured films, episodic series, and original community releases organized into Trending Top Picks, Continue Watching, and genre rows.',
  },
  {
    q: 'How do household and Kids profiles work?',
    a: 'One account supports up to 5 separate profiles, each with its own watch history, My List bookmarks, personalized picks, and maturity limits including Kids mode.',
  },
  {
    q: 'Does playback save where I left off?',
    a: 'Yes. Your watch position syncs automatically during playback so you can resume any movie or jump directly into the next episode later.',
  },
  {
    q: 'How does Creator Studio publishing work?',
    a: 'Creator accounts can add films or multi-season series, attach posters and backdrops, upload source video files directly from the browser, and track automated HD preparation.',
  },
];

export function LandingPage() {
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <div className="landing-page">
      {/* 1. Full-Bleed Apple TV+ x Netflix Theatrical Stage */}
      <section className="landing-stage">
        <div className="landing-stage-lights" aria-hidden="true">
          <div className="landing-beam landing-beam-crimson" />
          <div className="landing-beam landing-beam-prime" />
          <div className="landing-stage-horizon" />
        </div>

        <div className="landing-stage-inner">
          <span className="prime-included-pill">INCLUDED WITH STREAMLITE</span>
          <h1 className="landing-stage-title">
            Stories worth staying in for.
          </h1>
          <p className="landing-stage-lead">
            Curated films, episodic series, and indie premieres built for quiet movie nights.
            Switch between personal profiles, resume smoothly, and stream in crisp HD.
          </p>

          <div className="landing-stage-actions">
            <Link to="/signup" className="btn btn-apple-play">
              <PlayIcon size={17} />
              <span>Start Watching Free</span>
            </Link>
            <Link to="/login" className="btn btn-glass">
              Sign In
            </Link>
          </div>

          <ul className="landing-spec-strip" aria-label="Platform highlights">
            <li>Adaptive HD Streaming</li>
            <li aria-hidden="true">&bull;</li>
            <li>Up to 5 Household Profiles</li>
            <li aria-hidden="true">&bull;</li>
            <li>Kids Safe Boundaries</li>
            <li aria-hidden="true">&bull;</li>
            <li>Creator Studio</li>
          </ul>
        </div>
      </section>

      <div className="page-shell landing-body-shell">
        {/* 2. Dark Glass Bento Grid */}
        <section className="landing-bento-section" aria-labelledby="bento-heading">
          <div className="landing-bento-header">
            <span className="hero-badge">WHY STREAMLITE</span>
            <h2 id="bento-heading">Built for uninterrupted cinema, from couch to studio.</h2>
          </div>

          <div className="landing-bento-grid">
            <article className="landing-bento-card landing-bento-wide landing-bento-accent-red">
              <div className="landing-bento-top">
                <div className="landing-bento-icon">
                  <PlayIcon size={18} />
                </div>
                <div className="landing-bento-pills">
                  <span>1080p</span>
                  <span>720p</span>
                  <span>480p</span>
                  <span>CC</span>
                </div>
              </div>
              <h3>Adaptive HD Theater</h3>
              <p>
                Smooth multi-bitrate playback adapts automatically to your connection, paired with
                WebVTT captions, fullscreen keyboard controls, and zero visual clutter.
              </p>
            </article>

            <article className="landing-bento-card landing-bento-compact landing-bento-accent-blue">
              <div className="landing-bento-top">
                <div className="landing-bento-icon">
                  <ShieldIcon size={18} />
                </div>
                <span className="landing-bento-meta">5 Profiles Max</span>
              </div>
              <h3>Household &amp; Kids Spaces</h3>
              <p>
                Keep watchlists, recommendations, and maturity age limits isolated cleanly for every
                person in your home.
              </p>
            </article>

            <article className="landing-bento-card landing-bento-compact">
              <div className="landing-bento-top">
                <div className="landing-bento-icon">
                  <ClockIcon size={18} />
                </div>
                <span className="landing-bento-meta">Auto Sync</span>
              </div>
              <h3>Continue Where You Paused</h3>
              <p>
                Resume exact playback positions across devices and transition directly into the next
                episode when credits roll.
              </p>
            </article>

            <article className="landing-bento-card landing-bento-wide landing-bento-accent-slate">
              <div className="landing-bento-top">
                <div className="landing-bento-icon">
                  <UploadIcon size={18} />
                </div>
                <span className="landing-bento-meta">Browser-Native</span>
              </div>
              <h3>Creator Studio Built In</h3>
              <p>
                Publish standalone films or multi-season series right from your browser with
                resumable direct uploads, artwork framing, and automated HD transcoding.
              </p>
            </article>
          </div>
        </section>

        {/* 3. FAQ Accordion */}
        <section className="landing-faq-section" aria-labelledby="faq-heading">
          <h2 id="faq-heading" className="landing-faq-heading">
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

        {/* 4. Minimal Closing CTA */}
        <section className="landing-closing-band">
          <div>
            <h2>Ready to watch?</h2>
            <p>Create your viewer account in seconds or sign in to resume your queue.</p>
          </div>
          <div className="landing-stage-actions">
            <Link to="/signup" className="btn btn-apple-play">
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
