import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import type { ProfileSummary } from '../lib/auth-client.js';
import { useAuth } from '../context/AuthContext.js';

export function ProfilesPage() {
  const { authClient, selectProfile, profile: activeProfile, syncActiveProfile } = useAuth();
  const navigate = useNavigate();

  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectingId, setSelectingId] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newIsKids, setNewIsKids] = useState(false);
  const [newAgeLimit, setNewAgeLimit] = useState(18);
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editIsKids, setEditIsKids] = useState(false);
  const [editAgeLimit, setEditAgeLimit] = useState(18);

  const loadProfiles = useCallback(async () => {
    const list = await authClient.listProfiles();
    setProfiles(list);
  }, [authClient]);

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

  const handleChoose = async (prof: ProfileSummary) => {
    setError(null);
    setSelectingId(prof.id);
    try {
      await selectProfile(prof.id, prof);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Failed to switch profile');
      setSelectingId(null);
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const effectiveAge = newIsKids ? Math.min(newAgeLimit, 12) : newAgeLimit;
      await authClient.createProfile({
        name: newName.trim(),
        is_kids: newIsKids,
        age_limit: effectiveAge,
      });
      setNewName('');
      setNewIsKids(false);
      setNewAgeLimit(18);
      await loadProfiles();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Failed to create profile');
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (prof: ProfileSummary) => {
    setEditingId(prof.id);
    setEditName(prof.name);
    setEditIsKids(prof.isKids);
    setEditAgeLimit(prof.ageLimit);
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingId) {
      return;
    }
    setError(null);
    try {
      const updated = await authClient.updateProfile(editingId, {
        name: editName.trim(),
        is_kids: editIsKids,
        age_limit: editIsKids ? Math.min(editAgeLimit, 12) : editAgeLimit,
      });
      if (activeProfile?.id === updated.id) {
        syncActiveProfile(updated);
      }
      setEditingId(null);
      await loadProfiles();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Failed to update profile');
    }
  };

  const handleDelete = async (profileId: string) => {
    setError(null);
    try {
      await authClient.deleteProfile(profileId);
      if (activeProfile?.id === profileId) {
        syncActiveProfile(null);
      }
      await loadProfiles();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Failed to delete profile');
    }
  };

  return (
    <div className="page-shell">
      <h1>Who&apos;s Watching?</h1>
      <p style={{ color: 'var(--muted)' }}>
        Picking a profile exchanges an account JWT for a profile-scoped JWT carrying <code>pid</code>{' '}
        and <code>age</code> claims. Up to 5 profiles per account.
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
            <div key={prof.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
              {editingId === prof.id ? (
                <form onSubmit={(e) => void handleSaveEdit(e)}>
                  <div className="form-group">
                    <label htmlFor={`edit-name-${prof.id}`}>Name</label>
                    <input
                      id={`edit-name-${prof.id}`}
                      type="text"
                      required
                      maxLength={32}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor={`edit-age-${prof.id}`}>Age Limit (0–18)</label>
                    <input
                      id={`edit-age-${prof.id}`}
                      type="number"
                      min={0}
                      max={editIsKids ? 12 : 18}
                      value={editIsKids ? Math.min(editAgeLimit, 12) : editAgeLimit}
                      onChange={(e) => setEditAgeLimit(Number(e.target.value))}
                    />
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
                    <input
                      type="checkbox"
                      checked={editIsKids}
                      onChange={(e) => setEditIsKids(e.target.checked)}
                    />
                    Kids Profile (capped at 12+)
                  </label>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button type="submit" className="btn btn-primary">
                      Save
                    </button>
                    <button type="button" className="btn" onClick={() => setEditingId(null)}>
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%', justifyContent: 'space-between' }}
                    disabled={selectingId !== null}
                    onClick={() => void handleChoose(prof)}
                  >
                    <span>{prof.name}</span>
                    <span>{selectingId === prof.id ? 'Switching...' : 'Enter'}</span>
                  </button>
                  <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <span className="pill">{prof.isKids ? 'Kids Profile' : 'Standard'}</span>
                    <span className="pill">Max Age {prof.ageLimit}+</span>
                    {activeProfile?.id === prof.id ? <span className="pill">Active</span> : null}
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', marginTop: 'auto' }}>
                    <button type="button" className="btn" onClick={() => startEdit(prof)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleDelete(prof.id)}
                      disabled={profiles.length <= 1}
                    >
                      Delete
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {profiles.length < 5 ? (
        <div className="card" style={{ marginTop: '1.75rem', maxWidth: '480px' }}>
          <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>Add Profile</h2>
          <form onSubmit={(e) => void handleCreate(e)}>
            <div className="form-group">
              <label htmlFor="new-profile-name">Profile Name</label>
              <input
                id="new-profile-name"
                type="text"
                required
                maxLength={32}
                placeholder="e.g. Kids Room"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label htmlFor="new-profile-age">Max Maturity Age (0–18)</label>
              <input
                id="new-profile-age"
                type="number"
                min={0}
                max={newIsKids ? 12 : 18}
                value={newIsKids ? Math.min(newAgeLimit, 12) : newAgeLimit}
                onChange={(e) => setNewAgeLimit(Number(e.target.value))}
              />
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1rem' }}>
              <input
                type="checkbox"
                checked={newIsKids}
                onChange={(e) => setNewIsKids(e.target.checked)}
              />
              Kids Profile (max age 12+)
            </label>

            <button type="submit" className="btn btn-primary" disabled={creating}>
              {creating ? 'Creating...' : 'Create Profile'}
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
