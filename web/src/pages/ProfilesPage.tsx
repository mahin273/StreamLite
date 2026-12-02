import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import type { ProfileSummary } from '../lib/auth-client.js';
import { useAuth } from '../context/AuthContext.js';

export function ProfilesPage() {
  const { authClient, selectProfile } = useAuth();
  const navigate = useNavigate();

  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectingId, setSelectingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void authClient
      .listProfiles()
      .then((list) => {
        if (active) {
          setProfiles(list);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof ApiRequestError ? err.detail : 'Failed to load profiles');
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [authClient]);

  const handleChoose = async (profileId: string) => {
    setError(null);
    setSelectingId(profileId);
    try {
      await selectProfile(profileId);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Failed to switch profile');
      setSelectingId(null);
    }
  };

  return (
    <div className="page-shell">
      <h1>Who&apos;s Watching?</h1>
      <p style={{ color: 'var(--muted)' }}>
        Picking a profile exchanges an account JWT for a profile-scoped JWT carrying <code>pid</code>{' '}
        and <code>age</code> claims.
      </p>

      {error ? (
        <div className="alert-error">
          <p>{error}</p>
        </div>
      ) : null}

      {loading ? (
        <p style={{ color: 'var(--muted)' }}>Loading profiles...</p>
      ) : (
        <div className="grid-cards">
          {profiles.map((prof) => (
            <button
              key={prof.id}
              type="button"
              className="card"
              style={{ textAlign: 'left', cursor: 'pointer' }}
              disabled={selectingId !== null}
              onClick={() => void handleChoose(prof.id)}
            >
              <div style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: '0.4rem' }}>
                {prof.name}
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span className="pill">{prof.isKids ? 'Kids Profile' : 'Standard'}</span>
                <span className="pill">Max Age {prof.ageLimit}+</span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
