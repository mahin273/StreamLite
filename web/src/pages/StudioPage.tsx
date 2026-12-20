import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiRequestError } from '../lib/api-error.js';
import type { CatalogSeasonGroup, CatalogTitleItem, CatalogVideoItem } from '../lib/playback-client.js';
import { ALLOWED_VIDEO_MIME_TYPES, type MultipartUploadProgress } from '../lib/studio-client.js';
import { useAuth } from '../context/AuthContext.js';

function parseCsvList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function StudioPage() {
  const { studioClient, playbackClient, claims, user } = useAuth();
  const isEmailVerified = claims?.emailVerified ?? user?.emailVerified ?? false;

  const [activeTitle, setActiveTitle] = useState<CatalogTitleItem | null>(null);
  const [seasons, setSeasons] = useState<CatalogSeasonGroup[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState<string>('');
  const [lookupTitleId, setLookupTitleId] = useState('');

  // Create title form
  const [createType, setCreateType] = useState<'movie' | 'series'>('movie');
  const [createName, setCreateName] = useState('');
  const [createYear, setCreateYear] = useState(new Date().getFullYear());
  const [createRating, setCreateRating] = useState(13);
  const [createGenres, setCreateGenres] = useState('Drama, Sci-Fi');
  const [createCast, setCreateCast] = useState('');
  const [createSynopsis, setCreateSynopsis] = useState('');

  // Edit active title form
  const [editName, setEditName] = useState('');
  const [editYear, setEditYear] = useState(2025);
  const [editRating, setEditRating] = useState(13);
  const [editGenres, setEditGenres] = useState('');
  const [editSynopsis, setEditSynopsis] = useState('');

  // Season / Episode creation
  const [seasonNumber, setSeasonNumber] = useState(1);
  const [episodeSeasonId, setEpisodeSeasonId] = useState('');
  const [episodeNumber, setEpisodeNumber] = useState(1);
  const [episodeName, setEpisodeName] = useState('');

  // Assets / Upload state
  const [imageKind, setImageKind] = useState<'poster' | 'backdrop'>('poster');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<MultipartUploadProgress | null>(null);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const uploadAbortRef = useRef<AbortController | null>(null);

  const [subLang, setSubLang] = useState('en');
  const [subLabel, setSubLabel] = useState('English');
  const [subFile, setSubFile] = useState<File | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
    };
  }, []);

  const syncTitleIntoForms = async (title: CatalogTitleItem) => {
    setActiveTitle(title);
    setEditName(title.name);
    setEditYear(title.releaseYear);
    setEditRating(title.ageRating);
    setEditGenres(title.genres.join(', '));
    setEditSynopsis(title.synopsis);

    const firstVideo = title.videos?.[0];
    setSelectedVideoId(firstVideo?.id ?? '');

    if (title.type === 'series') {
      const seasonList = await playbackClient.getTitleEpisodes(title.id).catch(() => []);
      setSeasons(seasonList);
      setEpisodeSeasonId(seasonList[0]?.id ?? '');
    } else {
      setSeasons([]);
      setEpisodeSeasonId('');
    }
  };

  const refreshActiveTitle = async (titleId: string) => {
    const refreshed = await studioClient.getTitleById(titleId);
    await syncTitleIntoForms(refreshed);
  };

  const handleCreateTitle = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const created = await studioClient.createTitle({
        type: createType,
        name: createName.trim(),
        year: Number(createYear),
        rating: Number(createRating),
        genres: parseCsvList(createGenres),
        cast: parseCsvList(createCast),
        synopsis: createSynopsis.trim(),
      });
      await syncTitleIntoForms(created);
      setCreateName('');
      setCreateSynopsis('');
      setStatusMessage(`Draft "${created.name}" (${created.id}) created.`);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to create title');
    } finally {
      setBusy(false);
    }
  };

  const handleLookupTitle = async (e: FormEvent) => {
    e.preventDefault();
    if (!lookupTitleId.trim()) {
      return;
    }
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      await refreshActiveTitle(lookupTitleId.trim());
      setStatusMessage('Title loaded.');
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Title lookup failed');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateTitle = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeTitle) return;
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const updated = await studioClient.updateTitle(activeTitle.id, {
        name: editName.trim(),
        year: Number(editYear),
        rating: Number(editRating),
        genres: parseCsvList(editGenres),
        synopsis: editSynopsis.trim(),
      });
      await syncTitleIntoForms(updated);
      setStatusMessage('Metadata updated.');
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to update metadata');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSeason = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeTitle) return;
    setError(null);
    setBusy(true);
    try {
      await studioClient.createSeason(activeTitle.id, Number(seasonNumber));
      await refreshActiveTitle(activeTitle.id);
      setStatusMessage(`Season ${seasonNumber} added.`);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to create season');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateEpisode = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeTitle || !episodeSeasonId) return;
    setError(null);
    setBusy(true);
    try {
      const ep = await studioClient.createEpisode(activeTitle.id, {
        seasonId: episodeSeasonId,
        episodeNumber: Number(episodeNumber),
        name: episodeName.trim(),
      });
      await refreshActiveTitle(activeTitle.id);
      setSelectedVideoId(ep.id);
      setEpisodeName('');
      setStatusMessage(`Episode "${ep.name}" created (${ep.id}).`);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to create episode');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadImage = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeTitle || !imageFile) return;
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const mime =
        imageFile.type === 'image/png' || imageFile.type === 'image/webp'
          ? imageFile.type
          : 'image/jpeg';
      const presigned = await studioClient.requestImageUpload(activeTitle.id, imageKind, mime);
      await studioClient.putPresignedObject(presigned.uploadUrl, imageFile, mime);
      await refreshActiveTitle(activeTitle.id);
      setStatusMessage(`${imageKind} uploaded directly to S3 (${presigned.objectKey}).`);
      setImageFile(null);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : err instanceof Error ? err.message : 'Image upload failed');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadVideo = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedVideoId || !videoFile || !activeTitle) return;
    setError(null);
    setStatusMessage(null);
    setUploadingVideo(true);
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    try {
      const completed = await studioClient.uploadVideoMultipart({
        videoId: selectedVideoId,
        file: videoFile,
        onProgress: (p) => setUploadProgress(p),
        signal: controller.signal,
      });
      setStatusMessage(
        `Upload ${completed.uploadId} completed (${completed.objectKey}). Transcoding will start via Kafka.`,
      );
      setVideoFile(null);
      await refreshActiveTitle(activeTitle.id);
    } catch (err) {
      setError(
        err instanceof ApiRequestError
          ? err.detail
          : err instanceof Error
            ? err.message
            : 'Multipart upload failed',
      );
    } finally {
      setUploadingVideo(false);
      uploadAbortRef.current = null;
    }
  };

  const handleAbortVideoUpload = () => {
    uploadAbortRef.current?.abort();
  };

  const handleUploadSubtitle = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedVideoId || !subFile) return;
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const presigned = await studioClient.requestSubtitleUpload(
        selectedVideoId,
        subLang.trim(),
        subLabel.trim(),
      );
      await studioClient.putPresignedObject(presigned.uploadUrl, subFile, 'text/vtt');
      setStatusMessage(`Subtitle ${subLabel} (${subLang}) uploaded to ${presigned.objectKey}.`);
      setSubFile(null);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : err instanceof Error ? err.message : 'Subtitle upload failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    if (!activeTitle) return;
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const updated = await studioClient.publishTitle(activeTitle.id);
      await syncTitleIntoForms(updated);
      setStatusMessage(`Title "${updated.name}" is now published!`);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to publish title');
    } finally {
      setBusy(false);
    }
  };

  const handleArchive = async () => {
    if (!activeTitle) return;
    setError(null);
    setStatusMessage(null);
    setBusy(true);
    try {
      const updated = await studioClient.archiveTitle(activeTitle.id);
      await syncTitleIntoForms(updated);
      setStatusMessage(`Title "${updated.name}" archived.`);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.detail : 'Unable to archive title');
    } finally {
      setBusy(false);
    }
  };

  const allVideos: CatalogVideoItem[] = activeTitle?.videos ?? [];

  return (
    <div className="page-shell">
      <h1>Creator Studio</h1>
      <p style={{ color: 'var(--muted)' }}>
        Create catalog entries, upload artwork and subtitles via presigned S3 PUTs, and stream multipart video uploads directly to SeaweedFS.
      </p>

      {!isEmailVerified ? (
        <div className="alert-error">
          <h3>Email Verification Required</h3>
          <p>
            Creator upload and catalog write endpoints require a verified email. Complete verification at{' '}
            <Link to="/verify" style={{ textDecoration: 'underline' }}>
              Verify Email
            </Link>
            .
          </p>
        </div>
      ) : null}

      {error ? (
        <div className="alert-error">
          <p>{error}</p>
        </div>
      ) : null}

      {statusMessage ? (
        <div className="alert-success">
          <p style={{ margin: 0 }}>{statusMessage}</p>
        </div>
      ) : null}

      <div className="studio-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <div className="card">
            <h2 style={{ marginTop: 0 }}>Create Draft Title</h2>
            <form onSubmit={(e) => void handleCreateTitle(e)}>
              <div className="form-group">
                <label htmlFor="studio-type">Type</label>
                <select
                  id="studio-type"
                  className="select-control"
                  value={createType}
                  onChange={(e) => setCreateType(e.target.value as 'movie' | 'series')}
                >
                  <option value="movie">Movie (auto-creates 1 draft video)</option>
                  <option value="series">Series (add seasons &amp; episodes)</option>
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="studio-name">Title Name</label>
                <input
                  id="studio-name"
                  type="text"
                  required
                  maxLength={200}
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <div className="form-group">
                  <label htmlFor="studio-year">Release Year</label>
                  <input
                    id="studio-year"
                    type="number"
                    required
                    min={1888}
                    max={2100}
                    value={createYear}
                    onChange={(e) => setCreateYear(Number(e.target.value))}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="studio-rating">Age Rating (0–18)</label>
                  <input
                    id="studio-rating"
                    type="number"
                    required
                    min={0}
                    max={18}
                    value={createRating}
                    onChange={(e) => setCreateRating(Number(e.target.value))}
                  />
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="studio-genres">Genres (comma separated)</label>
                <input
                  id="studio-genres"
                  type="text"
                  value={createGenres}
                  onChange={(e) => setCreateGenres(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label htmlFor="studio-cast">Cast Names (comma separated)</label>
                <input
                  id="studio-cast"
                  type="text"
                  value={createCast}
                  onChange={(e) => setCreateCast(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label htmlFor="studio-synopsis">Synopsis</label>
                <textarea
                  id="studio-synopsis"
                  rows={3}
                  maxLength={5000}
                  value={createSynopsis}
                  onChange={(e) => setCreateSynopsis(e.target.value)}
                />
              </div>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Create Draft Title
              </button>
            </form>
          </div>

          <div className="card">
            <h2 style={{ marginTop: 0 }}>Load Existing Draft / Title</h2>
            <p style={{ color: 'var(--muted)', fontSize: '0.88rem' }}>
              Because public catalog browse returns published titles only, paste any owned Title UUID here to resume editing or uploading.
            </p>
            <form onSubmit={(e) => void handleLookupTitle(e)} style={{ display: 'flex', gap: '0.6rem' }}>
              <input
                type="text"
                placeholder="Title UUID"
                value={lookupTitleId}
                onChange={(e) => setLookupTitleId(e.target.value)}
                style={{
                  flex: 1,
                  background: '#0d1018',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                  borderRadius: '6px',
                  padding: '0.6rem 0.8rem',
                }}
              />
              <button type="submit" className="btn" disabled={busy}>
                Load
              </button>
            </form>
          </div>
        </div>

        <div className="card">
          {!activeTitle ? (
            <p style={{ margin: 0, color: 'var(--muted)' }}>
              Create a draft title or load one by UUID to manage metadata, poster artwork, video uploads, subtitles, and publishing.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
                <div>
                  <h2 style={{ margin: 0 }}>{activeTitle.name}</h2>
                  <div style={{ fontSize: '0.85rem', color: 'var(--muted)', marginTop: '0.25rem' }}>
                    ID: <code>{activeTitle.id}</code> &bull; Status:{' '}
                    <span className="pill">{activeTitle.status.toUpperCase()}</span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void refreshActiveTitle(activeTitle.id)}
                  >
                    Refresh Status
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => void handlePublish()}
                  >
                    Publish
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => void handleArchive()}
                  >
                    Archive
                  </button>
                </div>
              </div>

              <form onSubmit={(e) => void handleUpdateTitle(e)}>
                <h3 style={{ marginTop: 0 }}>Edit Metadata</h3>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: '0.65rem' }}>
                  <div className="form-group">
                    <label htmlFor="edit-title-name">Name</label>
                    <input
                      id="edit-title-name"
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="edit-title-year">Year</label>
                    <input
                      id="edit-title-year"
                      type="number"
                      value={editYear}
                      onChange={(e) => setEditYear(Number(e.target.value))}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="edit-title-rating">Rating</label>
                    <input
                      id="edit-title-rating"
                      type="number"
                      min={0}
                      max={18}
                      value={editRating}
                      onChange={(e) => setEditRating(Number(e.target.value))}
                    />
                  </div>
                </div>
                <div className="form-group">
                  <label htmlFor="edit-title-genres">Genres</label>
                  <input
                    id="edit-title-genres"
                    type="text"
                    value={editGenres}
                    onChange={(e) => setEditGenres(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="edit-title-synopsis">Synopsis</label>
                  <textarea
                    id="edit-title-synopsis"
                    rows={2}
                    value={editSynopsis}
                    onChange={(e) => setEditSynopsis(e.target.value)}
                  />
                </div>
                <button type="submit" className="btn" disabled={busy}>
                  Save Metadata
                </button>
              </form>

              <form onSubmit={(e) => void handleUploadImage(e)}>
                <h3 style={{ marginTop: 0 }}>Poster / Backdrop Artwork</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'center' }}>
                  <select
                    className="select-control"
                    value={imageKind}
                    onChange={(e) => setImageKind(e.target.value as 'poster' | 'backdrop')}
                  >
                    <option value="poster">Poster</option>
                    <option value="backdrop">Backdrop</option>
                  </select>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => setImageFile(e.target.files?.[0] ?? null)}
                  />
                  <button type="submit" className="btn" disabled={busy || !imageFile}>
                    Upload Image
                  </button>
                </div>
              </form>

              {activeTitle.type === 'series' ? (
                <div>
                  <h3 style={{ marginTop: 0 }}>Seasons &amp; Episodes</h3>
                  <form
                    onSubmit={(e) => void handleCreateSeason(e)}
                    style={{ display: 'flex', gap: '0.6rem', marginBottom: '0.85rem', alignItems: 'center' }}
                  >
                    <label htmlFor="new-season-num">Season #</label>
                    <input
                      id="new-season-num"
                      type="number"
                      min={1}
                      max={100}
                      value={seasonNumber}
                      onChange={(e) => setSeasonNumber(Number(e.target.value))}
                      style={{
                        width: '80px',
                        background: '#0d1018',
                        border: '1px solid var(--border)',
                        color: 'var(--text)',
                        borderRadius: '6px',
                        padding: '0.45rem',
                      }}
                    />
                    <button type="submit" className="btn" disabled={busy}>
                      Add Season
                    </button>
                  </form>

                  {seasons.length > 0 ? (
                    <form
                      onSubmit={(e) => void handleCreateEpisode(e)}
                      style={{ display: 'grid', gridTemplateColumns: '1fr 90px 2fr auto', gap: '0.5rem', alignItems: 'end' }}
                    >
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label htmlFor="ep-season">Season</label>
                        <select
                          id="ep-season"
                          className="select-control"
                          value={episodeSeasonId}
                          onChange={(e) => setEpisodeSeasonId(e.target.value)}
                        >
                          {seasons.map((s) => (
                            <option key={s.id} value={s.id}>
                              Season {s.number}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label htmlFor="ep-num">Ep #</label>
                        <input
                          id="ep-num"
                          type="number"
                          min={1}
                          value={episodeNumber}
                          onChange={(e) => setEpisodeNumber(Number(e.target.value))}
                        />
                      </div>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label htmlFor="ep-name">Episode Name</label>
                        <input
                          id="ep-name"
                          type="text"
                          required
                          value={episodeName}
                          onChange={(e) => setEpisodeName(e.target.value)}
                        />
                      </div>
                      <button type="submit" className="btn" disabled={busy}>
                        Add Episode
                      </button>
                    </form>
                  ) : null}
                </div>
              ) : null}

              <div>
                <h3 style={{ marginTop: 0 }}>Video Asset &amp; Multipart Upload</h3>
                {allVideos.length === 0 ? (
                  <p style={{ color: 'var(--muted)' }}>Add a season and episode above first.</p>
                ) : (
                  <>
                    <div className="form-group">
                      <label htmlFor="studio-video-select">Target Video Asset</label>
                      <select
                        id="studio-video-select"
                        className="select-control"
                        value={selectedVideoId}
                        onChange={(e) => setSelectedVideoId(e.target.value)}
                      >
                        {allVideos.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name} — {v.status.toUpperCase()} ({v.id})
                          </option>
                        ))}
                      </select>
                    </div>

                    <form onSubmit={(e) => void handleUploadVideo(e)}>
                      <div className="form-group">
                        <label htmlFor="studio-video-file">
                          Source Video ({ALLOWED_VIDEO_MIME_TYPES.join(', ')})
                        </label>
                        <input
                          id="studio-video-file"
                          type="file"
                          accept={ALLOWED_VIDEO_MIME_TYPES.join(',')}
                          disabled={uploadingVideo}
                          onChange={(e) => setVideoFile(e.target.files?.[0] ?? null)}
                        />
                      </div>

                      {uploadProgress ? (
                        <div style={{ marginBottom: '0.75rem' }}>
                          <div style={{ fontSize: '0.85rem', color: 'var(--muted)' }}>
                            Parts: {uploadProgress.completedParts}/{uploadProgress.totalParts} &bull;{' '}
                            {(uploadProgress.uploadedBytes / (1024 * 1024)).toFixed(2)} /{' '}
                            {(uploadProgress.totalBytes / (1024 * 1024)).toFixed(2)} MiB
                          </div>
                          <div className="upload-meter">
                            <div
                              className="upload-meter-fill"
                              style={{
                                width: `${
                                  uploadProgress.totalBytes > 0
                                    ? Math.round((uploadProgress.uploadedBytes / uploadProgress.totalBytes) * 100)
                                    : 0
                                }%`,
                              }}
                            />
                          </div>
                        </div>
                      ) : null}

                      <div style={{ display: 'flex', gap: '0.6rem' }}>
                        <button
                          type="submit"
                          className="btn btn-primary"
                          disabled={uploadingVideo || !videoFile || !selectedVideoId}
                        >
                          {uploadingVideo ? 'Uploading Parts...' : 'Start Multipart S3 Upload'}
                        </button>
                        {uploadingVideo ? (
                          <button type="button" className="btn" onClick={handleAbortVideoUpload}>
                            Abort Upload
                          </button>
                        ) : null}
                      </div>
                    </form>

                    <form
                      onSubmit={(e) => void handleUploadSubtitle(e)}
                      style={{ marginTop: '1.25rem', display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'end' }}
                    >
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label htmlFor="sub-lang">Subtitle Lang</label>
                        <input
                          id="sub-lang"
                          type="text"
                          minLength={2}
                          maxLength={16}
                          value={subLang}
                          onChange={(e) => setSubLang(e.target.value)}
                          style={{ width: '90px' }}
                        />
                      </div>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label htmlFor="sub-label">Label</label>
                        <input
                          id="sub-label"
                          type="text"
                          value={subLabel}
                          onChange={(e) => setSubLabel(e.target.value)}
                          style={{ width: '140px' }}
                        />
                      </div>
                      <input
                        type="file"
                        accept=".vtt,text/vtt"
                        onChange={(e) => setSubFile(e.target.files?.[0] ?? null)}
                      />
                      <button type="submit" className="btn" disabled={busy || !subFile || !selectedVideoId}>
                        Upload .vtt
                      </button>
                    </form>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
