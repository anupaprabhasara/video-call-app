// Camera and microphone setup before joining, shared by the start and join
// forms: a compact row on the form (with a live thumbnail once the camera is
// open) that opens a focused setup sheet. Only you see or hear any of it.
import { type CSSProperties, type Ref, useId, useRef } from 'react'
import { describeProblems, type MediaProblem, type ProblemKind, retryHelps } from '../call/media.ts'
import { useAudioLevel } from '../call/useAudioLevel.ts'
import type { Preview } from '../call/usePreview.ts'
import { CameraIcon, ChevronIcon, FlipCameraIcon, MicIcon } from './Icons.tsx'
import { Sheet } from './Sheet.tsx'
import { VideoSurface } from './VideoTile.tsx'

const PROBLEM_WORD: Record<ProblemKind, string> = {
  denied: 'blocked',
  missing: 'unavailable',
  busy: 'in use',
  insecure: 'unavailable',
  failed: 'unavailable',
}

function problemOf(problems: readonly MediaProblem[], device: MediaProblem['device']) {
  return problems.find((p) => p.device === device) ?? null
}

/**
 * One line about the devices: what you will join with before anything is
 * open ("Join with mic on and camera off"), what is running once it is, and
 * which device is unavailable, never "on" for a device that is not there.
 */
export function deviceSummary(preview: Preview): string {
  const { choice, problems, active } = preview
  const mic = problemOf(problems, 'microphone')
  const cam = problemOf(problems, 'camera')
  if (mic || cam) {
    const micText = mic ? `Microphone ${PROBLEM_WORD[mic.kind]}` : choice.audio ? 'Mic on' : 'Muted'
    const camText = cam ? `Camera ${PROBLEM_WORD[cam.kind]}` : choice.video ? 'Camera on' : 'Camera off'
    return `${micText} · ${camText}`
  }
  if (active) return `${choice.audio ? 'Mic on' : 'Muted'} · ${choice.video ? 'Camera on' : 'Camera off'}`
  if (choice.audio && choice.video) return 'Join with mic and camera on'
  if (choice.audio) return 'Join with mic on, camera off'
  if (choice.video) return 'Join muted, camera on'
  return 'Join muted with camera off'
}

/** The compact "Camera and mic" row on a form. Opening it never submits the form. */
export function DeviceRow({
  preview,
  onOpen,
  buttonRef,
}: {
  preview: Preview
  onOpen: () => void
  buttonRef?: Ref<HTMLButtonElement>
}) {
  const summaryId = useId()
  const problem = preview.problems.length > 0
  return (
    <button
      ref={buttonRef}
      type="button"
      className={`device-row ${problem ? 'problem' : ''}`}
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-describedby={summaryId}
    >
      <span className="device-thumb" aria-hidden="true">
        {preview.stream && preview.choice.video ? (
          <VideoSurface stream={preview.stream} mirrored={preview.facing === 'user'} />
        ) : preview.choice.video ? (
          <CameraIcon off={problemOf(preview.problems, 'camera') !== null} />
        ) : (
          <CameraIcon off />
        )}
      </span>
      <span className="device-row-text">
        <span>Camera and mic</span>
        <span id={summaryId} className="device-row-value">
          {preview.pending ? 'Waiting for permission…' : deviceSummary(preview)}
        </span>
      </span>
      <ChevronIcon />
    </button>
  )
}

/** The setup in a sheet: a bottom sheet on phones, a centered glass dialog on wider screens. */
export function DeviceSetupSheet({ preview, open, onClose }: { preview: Preview; open: boolean; onClose: () => void }) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Camera and mic"
      anchor="center"
      className="setup-sheet"
      footer={
        <button type="button" className="button primary" onClick={onClose}>
          Done
        </button>
      }
    >
      <DeviceSetup preview={preview} />
    </Sheet>
  )
}

/**
 * Preview, then the preview action and privacy note, the two device switches
 * (plus Switch camera), and one status area. The frame keeps its size whatever
 * happens inside it, so nothing below it jumps.
 */
export function DeviceSetup({ preview }: { preview: Preview }) {
  const { choice, stream, problems, pending, active, switching } = preview
  const retryRef = useRef<HTMLButtonElement>(null)
  const statusId = useId()
  const level = useAudioLevel(choice.audio ? preview.audioTrack : null)
  const mic = problemOf(problems, 'microphone')
  const cam = problemOf(problems, 'camera')
  const anyChosen = choice.audio || choice.video
  const showVideo = stream !== null && choice.video

  const failedBefore = problems.length > 0
  const action = failedBefore
    ? { label: 'Try Again', name: problems.length > 1 ? 'Try the camera and microphone again' : `Try the ${problems[0].device} again` }
    : choice.audio && choice.video
      ? { label: 'Start Preview', name: 'Preview camera and microphone' }
      : choice.video
        ? { label: 'Preview Camera', name: 'Preview camera' }
        : { label: 'Check Microphone', name: 'Check microphone' }
  const actionRef = useRef<HTMLButtonElement>(null)

  async function start() {
    const ok = await preview.start()
    // Failed: focus stays on a usable control (this button, now "Try Again", or the one in the status).
    if (!ok) requestAnimationFrame(() => (retryRef.current ?? actionRef.current)?.focus())
  }

  let placeholder: { icon: 'camera' | 'camera-off' | 'mic'; text: string }
  if (pending) placeholder = { icon: 'camera', text: 'Waiting for permission…' }
  else if (choice.video && cam) placeholder = { icon: 'camera-off', text: 'Camera unavailable' }
  else if (choice.video) placeholder = { icon: 'camera', text: 'Your camera preview appears here' }
  else if (choice.audio && preview.audioTrack) placeholder = { icon: 'mic', text: 'Speak to check your microphone' }
  else if (choice.audio) placeholder = { icon: 'camera-off', text: 'Camera off' }
  else placeholder = { icon: 'camera-off', text: 'Camera off · Muted' }

  return (
    <div className="setup">
      <div className="setup-frame">
        {showVideo ? (
          <VideoSurface stream={stream} mirrored={preview.facing === 'user'} fit="cover" />
        ) : (
          <div className="setup-placeholder">
            {pending ? (
              <span className="spinner" aria-hidden="true" />
            ) : placeholder.icon === 'mic' ? (
              <span className="level" aria-hidden="true">
                <span style={{ '--level': level } as CSSProperties} />
              </span>
            ) : (
              <CameraIcon off={placeholder.icon === 'camera-off'} />
            )}
            <span>{placeholder.text}</span>
          </div>
        )}
        {switching && (
          <div className="setup-busy">
            <span className="spinner small light" aria-hidden="true" /> Switching camera…
          </div>
        )}
      </div>

      <div className="setup-action">
        {anyChosen ? (
          <>
            <button
              ref={actionRef}
              type="button"
              className="button"
              onClick={active ? preview.stop : () => void start()}
              aria-label={pending ? undefined : active ? 'Stop preview' : action.name}
              aria-disabled={pending || undefined}
            >
              {pending ? (
                <>
                  <span className="spinner small" aria-hidden="true" /> Waiting…
                </>
              ) : active ? (
                'Stop Preview'
              ) : (
                action.label
              )}
            </button>
            <p className="setup-note">
              {showVideo
                ? 'Only you can see this preview.'
                : choice.audio && preview.audioTrack
                  ? 'Only you see the level. Nothing is played back.'
                  : 'Nothing is shared until you join.'}
            </p>
          </>
        ) : (
          <p className="setup-note">You’ll join muted with your camera off. Nothing is requested.</p>
        )}
      </div>

      <div className="setup-devices" role="group" aria-label="Devices">
        <DeviceSwitch
          kind="audio"
          on={choice.audio}
          live={preview.audioTrack !== null}
          problem={mic}
          pending={pending}
          level={level}
          onToggle={() => void preview.toggle('audio')}
        />
        <DeviceSwitch
          kind="video"
          on={choice.video}
          live={stream !== null}
          problem={cam}
          pending={pending}
          onToggle={() => void preview.toggle('video')}
        />
        {preview.canFlip && choice.video && (
          <button
            type="button"
            className="chip flip"
            onClick={() => void preview.flip()}
            disabled={!stream}
            aria-disabled={switching || undefined}
            aria-busy={switching || undefined}
            aria-label="Switch camera"
            title={stream ? 'Switch camera' : 'Start the preview to switch cameras'}
          >
            <FlipCameraIcon />
          </button>
        )}
      </div>

      <div className="setup-status" id={statusId}>
        {problems.length > 0 && (
          <div className="setup-problem" role="alert">
            <p className="error">
              {describeProblems(problems)}
              {(choice.audio && !mic) || (choice.video && !cam) ? ' You can join without it.' : ''}
            </p>
            {/* While nothing runs, the action button above is the one Try Again. */}
            {active && retryHelps(problems) && (
              <button ref={retryRef} type="button" className="button small" onClick={() => void start()} aria-disabled={pending || undefined}>
                Try again
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const STATE_WORD: Record<ProblemKind, string> = {
  denied: 'Blocked',
  missing: 'Not found',
  busy: 'In use',
  insecure: 'Unavailable',
  failed: 'Unavailable',
}

/** "Microphone · Muted" / "Camera · Off": the choice, and whether the device is actually there. */
function DeviceSwitch({
  kind,
  on,
  live,
  problem,
  pending,
  level = 0,
  onToggle,
}: {
  kind: 'audio' | 'video'
  on: boolean
  live: boolean
  problem: MediaProblem | null
  pending: boolean
  level?: number
  onToggle: () => void
}) {
  const stateId = useId()
  const name = kind === 'audio' ? 'Microphone' : 'Camera'
  const state = problem
    ? STATE_WORD[problem.kind]
    : !on
      ? kind === 'audio'
        ? 'Muted'
        : 'Off'
      : pending && !live
        ? 'Waiting…'
        : 'On'
  const Icon = kind === 'audio' ? MicIcon : CameraIcon
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-describedby={stateId}
      className={`chip device ${on && !problem ? 'on' : 'off'} ${problem && on ? 'problem' : ''}`}
      onClick={onToggle}
    >
      <Icon off={!on || problem !== null} />
      <span className="chip-text">
        <span className="chip-name">{name}</span>
        <span className="chip-state" id={stateId}>
          {state}
        </span>
      </span>
      {kind === 'audio' && on && live && (
        <span className="chip-level" aria-hidden="true">
          <span style={{ '--level': level } as CSSProperties} />
        </span>
      )}
    </button>
  )
}

