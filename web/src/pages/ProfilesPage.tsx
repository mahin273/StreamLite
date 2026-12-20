import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { PlusIcon, TrashIcon } from '../components/Icons.js';
import { ApiRequestError } from '../lib/api-error.js';
import type { ProfileSummary } from '../lib/auth-client.js';
import { getAvatarTheme } from '../lib/ui-helpers.js';
import { useAuth } from '../context/AuthContext.js';

export function ProfilesPage() {
  const { authClient, selectProfile, profile: activeProfile, syncActiveProfile } = useAuth();
  const navigate = useNavigate();

  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [manageMode, setManageMode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectingId, setSelectingId] = useState<string | null>(null);

  const [showAddForm, setShowAddForm] = useState(false);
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
      setShowAddForm(false);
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
      <div className="profiles-stage">
        <h1 style={{ fontSize: 'clamp(1.85rem, 3vw, 2.5rem)', marginBottom: '0.4rem' }}>
          Who&apos;s Watching?
        </h1>
        <p style={{ color: 'var(--muted)', marginTop: 0 }}>
          Choose a profile to mint a maturity-enforced <code>pid + age</code> JWT.
        </p>

        {error ? (
          <div className="alert-error" style={{ textAlign: 'left', maxWidth: '620px', margin: '1rem auto' }}>
            <p>{error}</p>
          </div>
        ) : null}

        {loading ? (
          <div className="profiles-gallery">
            {Array.from({ length: 3 }, (_, idx) => (
              <div key={idx} className="skeleton" style={{ width: '140px', height: '140px', borderRadius: '18px' }} />
            ))}
          </div>
        ) : (
          <div className="profiles-gallery">
            {profiles.map((prof) => {
              const avatar = getAvatarTheme(prof.name, prof.isKids);
              return (
                <div key={prof.id} className="profile-tile">
                  <button
                    type="button"
                    className="profile-avatar-btn"
                    style={{ background: avatar.gradient }}
                    disabled={selectingId !== null}
                    onClick={() => void handleChoose(prof)}
                  >
                    <span>{selectingId === prof.id ? '...' : avatar.initials}</span>
                  </button>

                  <span className="profile-tile-name">{prof.name}</span>
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', justifyContent: 'center' }}>
                    <span className="pill">{prof.isKids ? 'Kids' : `${prof.ageLimit}+`}</span>
                    {activeProfile?.id === prof.id ? <span className="pill">Active</span> : null}
                  </div>

                  {manageMode ? (
                    <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.2rem' }}>
                      <button type="button" className="btn" onClick={() => startEdit(prof)}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn"
                        aria-label={`Delete ${prof.name}`}
                        disabled={profiles.length <= 1}
                        onClick={() => void handleDelete(prof.id)}
                      >
                        <TrashIcon size={14} />
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}

            {profiles.length < 5 ? (
              <div className="profile-tile">
                <button
                  type="button"
                  className="profile-avatar-btn"
                  style={{
                    background: 'rgba(255, 255, 255, 0.04)',
                    borderStyle: 'dashed',
                    color: 'var(--muted)',
                  }}
                  onClick={() => setShowAddForm((prev) => !prev)}
                >
                  <PlusIcon size={36} />
                </button>
                <span className="profile-tile-name" style={{ color: 'var(--muted)' }}>
                  Add Profile
                </span>
              </div>
            ) : null}
          </div>
        )}

        <div style={{ marginTop: '2.25rem' }}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setManageMode((m) => !m);
              setEditingId(null);
            }}
          >
            {manageMode ? 'Done Managing' : 'Manage Profiles'}
          </button>
        </div>

        {editingId ? (
          <div className="card" style={{ margin: '2rem auto 0', maxWidth: '460px', textAlign: 'left' }}>
            <h2 style={{ marginTop: 0, fontSize: '1.15rem' }}>Edit Profile</h2>
            <form onSubmit={(e) => void handleSaveEdit(e)}>
              <div className="form-group">
                <label htmlFor="edit-profile-name">Profile Name</label>
                <input
                  id="edit-profile-name"
                  type="text"
                  required
                  maxLength={32}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label htmlFor="edit-profile-age">Max Maturity Age (0–18)</label>
                <input
                  id="edit-profile-age"
                  type="number"
                  min={0}
                  max={editIsKids ? 12 : 18}
                  value={editIsKids ? Math.min(editAgeLimit, 12) : editAgeLimit}
                  onChange={(e) => setEditAgeLimit(Number(e.target.value))}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1rem' }}>
                <input
                  type="checkbox"
                  checked={editIsKids}
                  onChange={(e) => setEditIsKids(e.target.checked)}
                />
                Kids Profile (capped at 12+)
              </label>
              <div style={{ display: 'flex', gap: '0.6rem' }}>
                <button type="submit" className="btn btn-primary">
                  Save Changes
                </button>
                <button type="button" className="btn" onClick={() => setEditingId(null)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        ) : null}

        {showAddForm && profiles.length < 5 ? (
          <div className="card" style={{ margin: '2rem auto 0', maxWidth: '460px', textAlign: 'left' }}>
            <h2 style={{ marginTop: 0, fontSize: '1.15rem' }}>Create Profile</h2>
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

              <div style={{ display: 'flex', gap: '0.6rem' }}>
                <button type="submit" className="btn btn-primary" disabled={creating}>
                  {creating ? 'Creating...' : 'Create Profile'}
                </button>
                <button type="button" className="btn" onClick={() => setShowAddForm(false)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        ) : null}
      </div>
    </div>
  );
}
