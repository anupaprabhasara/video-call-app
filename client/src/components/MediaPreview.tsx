import { type Preview } from '../call/usePreview.ts'
import { describeProblem } from '../call/media.ts'
import { CameraIcon, MicIcon } from './Icons.tsx'
import { VideoSurface } from './VideoTile.tsx'

/** Your own camera before joining, with mic and camera choices. Only you see it. */
export function MediaPreview({ preview, name }: { preview: Preview; name: string }) {
  const { choice, stream, problems, busy, active } = preview
  return (
    <div className="preview">
      <div className="preview-video">
        {stream && choice.video ? (
          <VideoSurface stream={stream} mirrored fit="cover" />
        ) : (
          <div className="preview-empty">
            {choice.video && !active ? (
              <button type="button" className="button small" onClick={() => void preview.start()} disabled={busy}>
                {busy ? 'Opening…' : 'Preview camera and mic'}
              </button>
            ) : (
              <span className="hint">{choice.video ? 'Starting camera…' : 'Camera is off'}</span>
            )}
          </div>
        )}
        <span className="preview-note">Only you can see this</span>
      </div>
      <div className="preview-toggles" role="group" aria-label={`Devices for ${name || 'you'}`}>
        <button
          type="button"
          className={`chip ${choice.audio ? '' : 'off'}`}
          aria-pressed={choice.audio}
          onClick={() => void preview.toggle('audio')}
          disabled={busy}
        >
          <MicIcon off={!choice.audio} />
          {choice.audio ? 'Mic on' : 'Muted'}
        </button>
        <button
          type="button"
          className={`chip ${choice.video ? '' : 'off'}`}
          aria-pressed={choice.video}
          onClick={() => void preview.toggle('video')}
          disabled={busy}
        >
          <CameraIcon off={!choice.video} />
          {choice.video ? 'Camera on' : 'Camera off'}
        </button>
      </div>
      {problems.length > 0 && (
        <div className="preview-problem" role="alert">
          {problems.map((p) => (
            <p key={p.device} className="error">
              {describeProblem(p)}
            </p>
          ))}
          <p className="hint">You can still join without it.</p>
          <button type="button" className="link-button" onClick={() => void preview.start()} disabled={busy}>
            Try again
          </button>
        </div>
      )}
    </div>
  )
}
