// Camera and microphone: opening them, explaining failures, and handing the
// tracks from the start/join screen's preview to the call without asking again.
import type { MediaState } from '../protocol.ts'
import { savedFacing } from '../session.ts'

export type Facing = 'user' | 'environment'
export type Device = 'camera' | 'microphone'

export interface LocalTracks {
  audio: MediaStreamTrack | null
  video: MediaStreamTrack | null
  facing: Facing
}

/** Why a device could not be used. `denied`: the user (or a policy) said no. */
export type ProblemKind = 'denied' | 'missing' | 'busy' | 'insecure' | 'failed'

export interface MediaProblem {
  device: Device
  kind: ProblemKind
}

/** 720p up to 30 fps: sharp for two people. Group calls send less (see CallSession). */
export const VIDEO: MediaTrackConstraints = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30, max: 30 },
}

const AUDIO: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
}

export class MediaError extends Error {
  readonly problem: MediaProblem
  constructor(problem: MediaProblem) {
    super(`${problem.device}: ${problem.kind}`)
    this.problem = problem
  }
}

function classify(error: unknown, device: Device): MediaProblem {
  switch ((error as DOMException)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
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

function supported(device: Device) {
  if (!navigator.mediaDevices?.getUserMedia) throw new MediaError({ device, kind: 'insecure' })
}

export async function openMicrophone(): Promise<MediaStreamTrack> {
  supported('microphone')
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO })
    return stream.getAudioTracks()[0]
  } catch (error) {
    throw new MediaError(classify(error, 'microphone'))
  }
}

export async function openCamera(constraints: MediaTrackConstraints = { facingMode: 'user' }): Promise<MediaStreamTrack> {
  supported('camera')
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { ...VIDEO, ...constraints } })
    return stream.getVideoTracks()[0]
  } catch (error) {
    throw new MediaError(classify(error, 'camera'))
  }
}

/**
 * Opens what `want` asks for: both in one request (one permission prompt),
 * and if that fails, each on its own so one broken device does not cost the
 * other. Never opens a device the user switched off.
 */
export async function openDevices(want: MediaState): Promise<{ tracks: LocalTracks; problems: MediaProblem[] }> {
  // The side chosen last time (phones): ideal, so a computer's only camera still opens.
  const facing = savedFacing.get()
  const tracks: LocalTracks = { audio: null, video: null, facing }
  const problems: MediaProblem[] = []
  if (!want.audio && !want.video) return { tracks, problems }
  if (!navigator.mediaDevices?.getUserMedia) {
    if (want.audio) problems.push({ device: 'microphone', kind: 'insecure' })
    if (want.video) problems.push({ device: 'camera', kind: 'insecure' })
    return { tracks, problems }
  }
  if (want.audio && want.video) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: AUDIO,
        video: { ...VIDEO, facingMode: facing },
      })
      tracks.audio = stream.getAudioTracks()[0] ?? null
      tracks.video = stream.getVideoTracks()[0] ?? null
      return { tracks, problems }
    } catch {
      // Find out which one failed.
    }
  }
  if (want.audio) {
    try {
      tracks.audio = await openMicrophone()
    } catch (error) {
      problems.push((error as MediaError).problem)
    }
  }
  if (want.video) {
    try {
      tracks.video = await openCamera({ facingMode: facing })
    } catch (error) {
      problems.push((error as MediaError).problem)
    }
  }
  return { tracks, problems }
}

export function stopTracks(tracks: Partial<LocalTracks> | null) {
  tracks?.audio?.stop()
  tracks?.video?.stop()
}

/** One sentence per problem, with what to do about it. */
export function describeProblem({ device, kind }: MediaProblem): string {
  const name = device === 'camera' ? 'camera' : 'microphone'
  switch (kind) {
    case 'denied':
      return `Access to your ${name} is blocked. Allow it in your browser’s site settings, then try again.`
    case 'missing':
      return `No ${name} was found. Connect one and try again.`
    case 'busy':
      return `Your ${name} is being used by another app. Close it and try again.`
    case 'insecure':
      return `The ${name} needs a secure connection. Open this page over HTTPS.`
    case 'failed':
      return `Your ${name} could not start. Please try again.`
  }
}

/**
 * One message for one or both devices. When both fail the same way it says so
 * once ("No camera or microphone found…"), so the same advice is never repeated.
 */
export function describeProblems(problems: readonly MediaProblem[]): string {
  if (problems.length <= 1) return problems[0] ? describeProblem(problems[0]) : ''
  const [a, b] = problems
  if (a.kind !== b.kind) return `${describeProblem(a)} ${describeProblem(b)}`
  switch (a.kind) {
    case 'denied':
      return 'Access to your camera and microphone is blocked. Allow them in your browser’s site settings, then try again.'
    case 'missing':
      return 'No camera or microphone found. Connect a device and try again.'
    case 'busy':
      return 'Your camera and microphone are being used by another app. Close it and try again.'
    case 'insecure':
      return 'The camera and microphone need a secure connection. Open this page over HTTPS.'
    case 'failed':
      return 'Your camera and microphone could not start. Please try again.'
  }
}

/** Whether pressing "Try again" can help, or only a change outside the page can. */
export function retryHelps(problems: readonly MediaProblem[]): boolean {
  return problems.some((p) => p.kind !== 'insecure')
}

/**
 * Tracks from the pre-call preview, waiting for the call screen to pick them
 * up. Unclaimed tracks are stopped after a few seconds, so a camera light
 * never stays on by accident.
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
