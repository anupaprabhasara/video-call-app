// Camera and microphone on the phone: opening them, explaining failures, and
// handing the tracks from the start/join screen's preview to the call without
// asking again. Imports react-native-webrtc: load only where it is available
// (see webrtcAvailable.ts).
import { mediaDevices, type MediaStreamTrack, permissions } from 'react-native-webrtc'
import type { MediaState } from '../protocol'
import { savedFacing } from '../session'

export type Facing = 'user' | 'environment'
export type Device = 'camera' | 'microphone'

export interface LocalTracks {
  audio: MediaStreamTrack | null
  video: MediaStreamTrack | null
  facing: Facing
}

/** Why a device could not be used. `denied`: the user said no (fix in Settings). */
export type ProblemKind = 'denied' | 'missing' | 'busy' | 'failed'

export interface MediaProblem {
  device: Device
  kind: ProblemKind
}

/** 720p up to 30 fps: sharp for two people. Group calls send less (see CallSession). */
export const VIDEO = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30 },
}

export class MediaError extends Error {
  readonly problem: MediaProblem
  constructor(problem: MediaProblem) {
    super(`${problem.device}: ${problem.kind}`)
    this.problem = problem
  }
}

function classify(error: unknown, device: Device): MediaProblem {
  const name = (error as { name?: string } | null)?.name
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
    case 'PermissionDeniedError':
      return { device, kind: 'denied' }
    case 'NotFoundError':
    case 'OverconstrainedError':
      return { device, kind: 'missing' }
    case 'NotReadableError':
    case 'AbortError':
      return { device, kind: 'busy' }
    default:
      return { device, kind: 'failed' }
  }
}

/** Stops a track and frees its native object. */
export function disposeTrack(track: MediaStreamTrack | null | undefined) {
  if (!track) return
  try {
    track.stop()
    track.release()
  } catch {
    // Already gone.
  }
}

export async function openMicrophone(): Promise<MediaStreamTrack> {
  try {
    const stream = await mediaDevices.getUserMedia({ audio: true })
    const track = stream.getAudioTracks()[0]
    if (!track) throw new MediaError({ device: 'microphone', kind: 'missing' })
    return track
  } catch (error) {
    throw error instanceof MediaError ? error : new MediaError(classify(error, 'microphone'))
  }
}

export async function openCamera(facing: Facing = 'user'): Promise<MediaStreamTrack> {
  try {
    const stream = await mediaDevices.getUserMedia({ video: { ...VIDEO, facingMode: facing } })
    const track = stream.getVideoTracks()[0]
    if (!track) throw new MediaError({ device: 'camera', kind: 'missing' })
    return track
  } catch (error) {
    throw error instanceof MediaError ? error : new MediaError(classify(error, 'camera'))
  }
}

/**
 * Opens what `want` asks for: both in one request (the system asks once for
 * each), and if that fails, each on its own so one problem does not cost the
 * other. Never opens a device the user switched off.
 */
export async function openDevices(
  want: MediaState,
): Promise<{ tracks: LocalTracks; problems: MediaProblem[] }> {
  // The side chosen last time.
  const facing = savedFacing.get()
  const tracks: LocalTracks = { audio: null, video: null, facing }
  const problems: MediaProblem[] = []
  if (!want.audio && !want.video) return { tracks, problems }
  if (want.audio && want.video) {
    try {
      const stream = await mediaDevices.getUserMedia({
        audio: true,
        video: { ...VIDEO, facingMode: facing },
      })
      tracks.audio = stream.getAudioTracks()[0] ?? null
      tracks.video = stream.getVideoTracks()[0] ?? null
      if (tracks.audio && tracks.video) return { tracks, problems }
    } catch {
      // Find out which one failed.
    }
  }
  if (want.audio && !tracks.audio) {
    try {
      tracks.audio = await openMicrophone()
    } catch (error) {
      problems.push((error as MediaError).problem)
    }
  }
  if (want.video && !tracks.video) {
    try {
      tracks.video = await openCamera(facing)
    } catch (error) {
      problems.push((error as MediaError).problem)
    }
  }
  return { tracks, problems }
}

/** Already allowed, so a preview can open without a system prompt. */
export async function alreadyAllowed(name: 'camera' | 'microphone'): Promise<boolean> {
  try {
    return (await permissions.query({ name })) === 'granted'
  } catch {
    return false
  }
}

export function stopTracks(tracks: Partial<LocalTracks> | null) {
  disposeTrack(tracks?.audio)
  disposeTrack(tracks?.video)
}

/** One sentence per problem, with what to do about it. */
export function describeProblem({ device, kind }: MediaProblem): string {
  switch (kind) {
    case 'denied':
      return `Video Call can’t use your ${device}. Allow it in Settings, then try again.`
    case 'missing':
      return `No ${device} was found.`
    case 'busy':
      return `Your ${device} is being used by another app. Close it and try again.`
    case 'failed':
      return `Your ${device} could not start. Please try again.`
  }
}

/**
 * One message for one or both devices. When both fail the same way it says so
 * once, so the same advice is never repeated.
 */
export function describeProblems(problems: readonly MediaProblem[]): string {
  if (problems.length <= 1) return problems[0] ? describeProblem(problems[0]) : ''
  const [a, b] = problems
  if (a.kind !== b.kind) return `${describeProblem(a)} ${describeProblem(b)}`
  switch (a.kind) {
    case 'denied':
      return 'Video Call can’t use your camera and microphone. Allow them in Settings, then try again.'
    case 'missing':
      return 'No camera or microphone was found.'
    case 'busy':
      return 'Your camera and microphone are being used by another app. Close it and try again.'
    case 'failed':
      return 'Your camera and microphone could not start. Please try again.'
  }
}

/**
 * Tracks from the pre-call preview, waiting for the call screen to pick them
 * up. Unclaimed tracks are stopped after a few seconds, so the camera never
 * stays on by accident.
 */
let handoff: { tracks: LocalTracks; timer: ReturnType<typeof setTimeout> } | null = null

export const pendingMedia = {
  put(tracks: LocalTracks, keepMs = 15_000) {
    pendingMedia.discard()
    handoff = { tracks, timer: setTimeout(() => pendingMedia.discard(), keepMs) }
  },
  take(): LocalTracks | null {
    if (!handoff) return null
    clearTimeout(handoff.timer)
    const { tracks } = handoff
    handoff = null
    const live = (t: MediaStreamTrack | null) => (t?.readyState === 'live' ? t : null)
    return { audio: live(tracks.audio), video: live(tracks.video), facing: tracks.facing }
  },
  discard() {
    if (!handoff) return
    clearTimeout(handoff.timer)
    stopTracks(handoff.tracks)
    handoff = null
  },
}
