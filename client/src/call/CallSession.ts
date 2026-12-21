// One group call from this browser's point of view: camera/mic, the signaling
// WebSocket, and one RTCPeerConnection per other person (a mesh).
//
// Flow:
//   1. Local tracks come from the start/join screen (pendingMedia) or are
//      opened now (refresh), honoring the saved mic/camera choice.
//   2. Open /ws and authenticate; `welcome` brings the whole call: roster,
//      generations, limits, ICE servers. Nothing is sent before admission.
//   3. For every other connected person there is exactly one peer connection,
//      tied to both sides' generations. In each pair the person with the
//      smaller ID makes the offer; the other answers ("polite" on collisions).
//   4. Offers, answers and ICE candidates go through the server to exactly one
//      person; media then flows directly between the two browsers.
//   5. A new arrival or one failing peer never restarts the other pairs.
//
// Audio and video tracks are attached through transceivers that always send
// and receive, so a person with no camera or microphone still receives
// everyone, and turning the camera on or off, switching cameras, or joining
// without a camera never renegotiates: replaceTrack swaps what every sender sends.
//
// Each pair is watched on its own: a link that does not connect in time is
// retried (ICE restart) a bounded number of times, then shown as "Can't
// connect" with a per-person retry. Other pairs are never touched.
//
// React reads the state through subscribe/getState (useSyncExternalStore).
import {
  type ClientMessage,
  CloseCode,
  type IceServer,
  type Limits,
  type MediaState,
  type Participant,
  type ParticipantState,
  PROTOCOL_VERSION,
  type Role,
  type RoomEndReason,
  type ServerMessage,
  type SignalData,
} from '../protocol.ts'
import { api, signalingUrl } from '../api.ts'
import { savedFacing, sessionToken } from '../session.ts'
import {
  type Facing,
  type LocalTracks,
  MediaError,
  type MediaProblem,
  openCamera,
  openDevices,
  openMicrophone,
  pendingMedia,
} from './media.ts'

export type { Facing, MediaProblem }

/** Our own signaling connection. Media keeps flowing peer-to-peer while it reconnects. */
export type Phase = 'starting' | 'connecting' | 'live' | 'reconnecting'

export type EndReason =
  | 'left'
  | 'host-ended'
  | 'host-timeout'
  | 'replaced'
  /** The seat was released: gone too long, or the server restarted. */
  | 'removed'
  | 'unsupported'

/**
 * Media link to one other person, from our side: `connecting` until the first
 * connection, `reconnecting` after it dropped, `failed` once automatic retries
 * are used up (the person is offered "Retry connection").
 */
export type LinkState = 'connecting' | 'connected' | 'reconnecting' | 'failed'

export interface Person {
  id: string
  name: string
  label: string
  role: Role
  /** Seat state on the server: joining (not here yet), connected, reconnecting. */
  state: ParticipantState
  media: MediaState
  order: number
  self: boolean
  /** Others only. */
  link: LinkState | null
  /** Video track to show (others only; ours is `localStream`). */
  videoStream: MediaStream | null
  /** Audio to play, exactly once, outside the tiles. */
  audioStream: MediaStream | null
  /** The camera is on but no frames arrive (weak network, or their video was paused). */
  videoStalled: boolean
}

export interface Announcement {
  id: number
  text: string
}

export interface CallState {
  phase: Phase
  role: Role | null
  selfId: string | null
  hostId: string | null
  limits: Limits | null
  /** Everyone holding a seat, sorted by join order, us included. */
  people: Person[]
  /** Our camera preview (video only). */
  localStream: MediaStream | null
  /** What we send. */
  local: MediaState
  facing: Facing
  /** More than one camera (known after camera access): offer Switch camera. */
  canFlip: boolean
  /** A camera switch is in progress. */
  switchingCamera: boolean
  /** Devices that could not be opened (at most one per device); the call goes on without them. */
  mediaProblems: MediaProblem[]
  /** Our uplink is struggling: video is reduced (1) or paused for some people (2). */
  degraded: 0 | 1 | 2
  /** IDs of people speaking right now (smoothed). */
  speaking: ReadonlySet<string>
  /** Joins and departures, for a brief non-blocking notice. */
  announcement: Announcement | null
  ended: EndReason | null
}

const initialCallState: CallState = {
  phase: 'starting',
  role: null,
  selfId: null,
  hostId: null,
  limits: null,
  people: [],
  localStream: null,
  local: { audio: true, video: true },
  facing: 'user',
  canFlip: false,
  switchingCamera: false,
  mediaProblems: [],
  degraded: 0,
  speaking: new Set(),
  announcement: null,
  ended: null,
}

const MAX_RECONNECT_DELAY_MS = 5_000
const LEVEL_INTERVAL_MS = 250
const STATS_INTERVAL_MS = 2_000
/** An unhealthy link is restarted after this long (ICE restart from the offering side). */
const RESTART_AFTER_MS = 4_000
/** A new link that has not connected after this long is retried. */
const CONNECT_TIMEOUT_MS = 10_000
/** Automatic retries per link before it is shown as "Can't connect". */
const MAX_AUTO_RESTARTS = 2

/** Video quality per call size, before adapting to the network. */
function baseQuality(people: number) {
  if (people <= 2) return { maxBitrate: 1_500_000, height: 720, fps: 30 }
  if (people <= 4) return { maxBitrate: 700_000, height: 540, fps: 24 }
  return { maxBitrate: 400_000, height: 360, fps: 15 }
}

/** Adaptation steps: bitrate, resolution and frame rate factors. The last step pauses video. */
const TIERS = [
  { bitrate: 1, scale: 1, fps: 1 },
  { bitrate: 0.6, scale: 1, fps: 1 },
  { bitrate: 0.35, scale: 0.75, fps: 0.8 },
  { bitrate: 0.2, scale: 0.5, fps: 0.66 },
  null,
] as const
const PAUSED = TIERS.length - 1
/** Bandwidth estimates ramp up after connecting: judge nothing before this. */
const WARM_UP_MS = 10_000
/** Video pauses only below this estimate (bits/s) or above this loss. */
const PAUSE_BELOW_BPS = 80_000
const PAUSE_ABOVE_LOSS = 0.25
/** Paused video is retried at the lowest step after this, doubling each time. */
const PAUSE_PROBE_MS = 15_000

interface Peer {
  id: string
  generation: number
  pc: RTCPeerConnection
  /** We make the offers in this pair (smaller ID); the other side is polite. */
  offerer: boolean
  makingOffer: boolean
  ignoreOffer: boolean
  pendingCandidates: RTCIceCandidateInit[]
  audio: RTCRtpTransceiver | null
  video: RTCRtpTransceiver | null
  audioTrack: MediaStreamTrack | null
  videoTrack: MediaStreamTrack | null
  videoStream: MediaStream | null
  audioStream: MediaStream | null
  link: LinkState
  /** Connected at least once: a drop is "reconnecting", not "connecting". */
  everConnected: boolean
  /** When the current attempt to connect started (opened, or last retried). */
  attemptAt: number
  unhealthySince: number | null
  restarts: number
  tier: number
  connectedAt: number
  pausedAt: number
  pauses: number
  badSamples: number
  goodSamples: number
  framesDecoded: number
  stalledSamples: number
  videoStalled: boolean
}

export class CallSession {
  #state: CallState = initialCallState
  readonly #listeners = new Set<() => void>()

  #ws: WebSocket | null = null
  /** Random per page load: reconnecting with it keeps our generation (see protocol.ts). */
  readonly #instance = crypto.randomUUID().replaceAll('-', '')
  #iceServers: IceServer[] = []
  #roster = new Map<string, Participant>()
  readonly #peers = new Map<string, Peer>()
  #tracks: LocalTracks = { audio: null, video: null, facing: 'user' }
  /** Incoming messages are handled one at a time, in order. */
  #queue: Promise<void> = Promise.resolve()
  #reconnectAttempts = 0
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null
  #levelTimer: ReturnType<typeof setInterval> | null = null
  #statsTimer: ReturnType<typeof setInterval> | null = null
  #destroyed = false
  #leaving = false
  #welcomed = false
  #roomEnd: RoomEndReason | null = null
  /** Bumped by start() and destroy(), so a slow camera prompt from an old start is discarded. */
  #generation = 0
  /** One open request per device at a time. */
  readonly #busy = { audio: false, video: false }
  /** Bumped by every camera action: a slower, older one finds it changed and backs out. */
  #cameraOp = 0
  #announcementId = 0
  #levels = new Map<string, { level: number; on: boolean; quietSince: number }>()
  #localMeter: { context: AudioContext; analyser: AnalyserNode; track: MediaStreamTrack } | null = null

  // -------------------------------------------------------------------------
  // React bindings
  // -------------------------------------------------------------------------

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  getState = () => this.#state

  #set(patch: Partial<CallState>) {
    this.#state = { ...this.#state, ...patch }
    for (const listener of this.#listeners) listener()
  }

  // -------------------------------------------------------------------------
  // Public actions
  // -------------------------------------------------------------------------

  /**
   * Join the call this browser's session belongs to. `media` is what the user
   * chose (or the server remembered, after a refresh): a muted mic or a
   * camera turned off is never switched on here.
   */
  async start(media: MediaState): Promise<void> {
    const generation = ++this.#generation
    this.#destroyed = false
    this.#leaving = false
    this.#set({ ...initialCallState, local: media })

    let tracks = pendingMedia.take()
    let problems: MediaProblem[] = []
    if (!tracks) {
      const opened = await openDevices(media)
      tracks = opened.tracks
      problems = opened.problems
    }
    if (generation !== this.#generation || this.#destroyed) {
      // Unmounted meanwhile (React StrictMode, navigation): hand them back briefly.
      pendingMedia.put(tracks, 2_000)
      return
    }
    // Never send something the user switched off, even if a track exists.
    if (!media.audio) tracks.audio?.stop()
    if (!media.video) tracks.video?.stop()
    this.#tracks = {
      audio: media.audio ? tracks.audio : null,
      video: media.video ? tracks.video : null,
      facing: tracks.video ? facingOf(tracks.video, tracks.facing) : tracks.facing,
    }
    if (this.#tracks.audio) this.#tracks.audio.enabled = true
    this.#set({
      local: { audio: this.#tracks.audio !== null, video: this.#tracks.video !== null },
      facing: this.#tracks.facing,
      localStream: this.#previewStream(),
      mediaProblems: problems,
      phase: 'connecting',
    })
    this.#watchTrackEnd()
    this.#connect()
    void this.#detectCameras()
    navigator.mediaDevices?.addEventListener?.('devicechange', this.#onDeviceChange)
    this.#levelTimer = setInterval(() => this.#sampleLevels(), LEVEL_INTERVAL_MS)
    this.#statsTimer = setInterval(() => void this.#sampleStats(), STATS_INTERVAL_MS)
  }

  async toggleAudio(): Promise<void> {
    const track = this.#tracks.audio
    if (track) {
      // Muting keeps the microphone open, so unmuting is instant and silent.
      track.enabled = !this.#state.local.audio
      this.#setLocal({ audio: track.enabled })
      return
    }
    await this.#useDevice('audio', async () => {
      const mic = await openMicrophone()
      if (this.#state.ended || this.#destroyed) return mic.stop()
      this.#tracks.audio = mic
      for (const peer of this.#peers.values()) await peer.audio?.sender.replaceTrack(mic).catch(() => {})
      this.#watchTrackEnd()
      this.#setLocal({ audio: true })
    })
  }

  async toggleVideo(): Promise<void> {
    if (this.#state.local.video) {
      // Camera off releases the camera (its light goes out) and sends nothing.
      // It wins over a switch in progress: that switch backs out when it returns.
      this.#cameraOp++
      const track = this.#tracks.video
      this.#tracks.video = null
      track?.stop()
      for (const peer of this.#peers.values()) await peer.video?.sender.replaceTrack(null).catch(() => {})
      this.#setLocal({ video: false })
      this.#set({ localStream: this.#previewStream(), switchingCamera: false })
      return
    }
    const op = ++this.#cameraOp
    await this.#useDevice('video', async () => {
      const camera = await openCamera({ facingMode: this.#tracks.facing })
      if (op !== this.#cameraOp) return camera.stop()
      await this.#useCamera(camera, this.#tracks.facing)
      if (this.#tracks.video === camera) this.#setLocal({ video: true })
    })
  }

  /**
   * Front ↔ back camera on phones, the next camera on computers. Every
   * sender switches to the new track; the microphone is untouched. Only one
   * switch runs at a time, and turning the camera off or leaving meanwhile wins.
   */
  async flipCamera(): Promise<void> {
    const current = this.#tracks.video
    if (!current || this.#state.switchingCamera || this.#busy.video || this.#state.ended) return
    const op = ++this.#cameraOp
    this.#busy.video = true
    this.#set({ switchingCamera: true })
    try {
      const { deviceId } = current.getSettings()
      const cameras = await cameraIds()
      const nextId = cameras.length > 1 ? cameras[(cameras.indexOf(deviceId ?? '') + 1) % cameras.length] : undefined
      const previous = this.#tracks.facing
      const facing: Facing = previous === 'user' ? 'environment' : 'user'
      // Phones run one camera at a time: release the current one first. A peer
      // arriving meanwhile gets an empty sender, filled by useCamera below.
      current.stop()
      this.#tracks.video = null
      let track: MediaStreamTrack | null = null
      let opened: Facing = facing
      for (const [constraints, guess] of [
        [{ facingMode: { exact: facing } }, facing],
        [nextId && nextId !== deviceId ? { deviceId: { exact: nextId } } : null, facing],
        // Nothing else opens: go back to the camera we had.
        [deviceId ? { deviceId: { exact: deviceId } } : { facingMode: previous }, previous],
      ] as const) {
        if (!constraints || track || op !== this.#cameraOp) continue
        track = await openCamera(constraints).catch(() => null)
        opened = guess
      }
      if (op !== this.#cameraOp || this.#state.ended || this.#destroyed) {
        track?.stop() // camera turned off, or the call ended, while switching
        return
      }
      if (!track) {
        // No camera could be reopened: an honest camera-off state with Retry.
        this.#tracks.video = null
        for (const peer of this.#peers.values()) await peer.video?.sender.replaceTrack(null).catch(() => {})
        this.#setLocal({ video: false })
        this.#set({ localStream: this.#previewStream() })
        this.#addProblem({ device: 'camera', kind: 'failed' })
        return
      }
      await this.#useCamera(track, opened)
      // The other camera would not open: still on the one we had, and saying so.
      if (opened === previous) this.#announce('Couldn’t switch camera')
    } finally {
      this.#busy.video = false
      if (op === this.#cameraOp && !this.#state.ended) this.#set({ switchingCamera: false })
    }
  }

  /** Retry a device that failed (permission granted meanwhile, app closed, ...). Both when no device is named. */
  async retryMedia(device?: MediaProblem['device']): Promise<void> {
    const retry = this.#state.mediaProblems.filter((p) => !device || p.device === device)
    for (const problem of retry) {
      this.#dropProblem(problem.device)
      if (problem.device === 'microphone' && !this.#tracks.audio) await this.toggleAudio()
      if (problem.device === 'camera' && !this.#tracks.video && !this.#state.local.video) await this.toggleVideo()
    }
  }

  dismissMediaProblem(device?: MediaProblem['device']) {
    this.#set({ mediaProblems: device ? this.#state.mediaProblems.filter((p) => p.device !== device) : [] })
  }

  /**
   * "Retry connection" for one person whose link failed: a fresh round of
   * attempts (ICE restart) for that pair only. Everyone else is untouched.
   */
  retryConnection(id: string) {
    const peer = this.#peers.get(id)
    if (!peer) {
      const p = this.#roster.get(id)
      if (p && p.state === 'connected') this.#enqueue(() => this.#openPeer(p))
      return
    }
    this.#freshAttempt(peer)
    this.#publish()
    this.#enqueue(() => this.#restart(peer))
  }

  /**
   * Leave for good: a guest frees their seat; the host ends the call for
   * everyone. The server is told first, so others see "left" at once.
   */
  async leave(): Promise<void> {
    if (this.#leaving || this.#state.ended) return
    this.#leaving = true
    await api.leave().catch(() => {}) // offline or already gone: leave locally anyway
    this.#end('left')
  }

  /** Tear down without leaving (unmount). Opening the call again rejoins. */
  destroy() {
    this.#generation++
    this.#destroyed = true
    this.#cleanup()
  }

  // -------------------------------------------------------------------------
  // Local media
  // -------------------------------------------------------------------------

  async #useDevice(kind: 'audio' | 'video', action: () => Promise<void>) {
    if (this.#busy[kind] || this.#state.ended) return
    this.#busy[kind] = true
    const generation = this.#generation
    try {
      await action()
      this.#dropProblem(kind === 'audio' ? 'microphone' : 'camera')
    } catch (error) {
      if (generation === this.#generation && error instanceof MediaError) this.#addProblem(error.problem)
    } finally {
      this.#busy[kind] = false
    }
  }

  #addProblem(problem: MediaProblem) {
    const others = this.#state.mediaProblems.filter((p) => p.device !== problem.device)
    this.#set({ mediaProblems: [...others, problem] })
  }

  #dropProblem(device: MediaProblem['device']) {
    if (this.#state.mediaProblems.some((p) => p.device === device)) {
      this.#set({ mediaProblems: this.#state.mediaProblems.filter((p) => p.device !== device) })
    }
  }

  /** `requested`: the side we asked for, used when the browser does not report one. */
  async #useCamera(track: MediaStreamTrack, requested: Facing) {
    if (this.#state.ended || this.#destroyed) {
      track.stop()
      return
    }
    this.#tracks.video = track
    // Every peer, including one that arrived during a switch. One failing
    // sender does not stop the others.
    for (const peer of this.#peers.values()) {
      await peer.video?.sender.replaceTrack(track).catch(() => {})
      void this.#applyVideoQuality(peer)
    }
    const facing = facingOf(track, requested)
    this.#tracks.facing = facing
    savedFacing.set(facing)
    this.#watchTrackEnd()
    this.#set({ localStream: this.#previewStream(), facing })
    // Camera labels and IDs are only listed after access: now we know whether there is a second one.
    void this.#detectCameras()
  }

  #previewStream(): MediaStream | null {
    return this.#tracks.video ? new MediaStream([this.#tracks.video]) : null
  }

  /** A device unplugged or taken by the system: carry on without it and say so. */
  #watchTrackEnd() {
    for (const [kind, track] of [
      ['audio', this.#tracks.audio],
      ['video', this.#tracks.video],
    ] as const) {
      if (!track) continue
      track.onended = () => {
        if (this.#tracks[kind] !== track || this.#state.ended) return
        this.#tracks[kind] = null
        for (const peer of this.#peers.values()) void peer[kind]?.sender.replaceTrack(null)
        this.#setLocal({ [kind]: false })
        this.#set({ localStream: this.#previewStream() })
        this.#addProblem({ device: kind === 'audio' ? 'microphone' : 'camera', kind: 'busy' })
      }
    }
  }

  #setLocal(patch: Partial<MediaState>) {
    const local = { ...this.#state.local, ...patch }
    this.#set({ local })
    this.#publish()
    this.#send({ type: 'media', media: local })
  }

  async #detectCameras() {
    const cameras = await cameraIds()
    if (this.#state.ended) return
    // Before camera access browsers may list one unnamed camera: unknown, not "only one".
    // Keep a positive answer until a camera list says otherwise.
    const known = cameras.some((id) => id !== '')
    if (known || cameras.length > 1) this.#set({ canFlip: cameras.length > 1 })
  }

  readonly #onDeviceChange = () => void this.#detectCameras()

  // -------------------------------------------------------------------------
  // Signaling socket
  // -------------------------------------------------------------------------

  #connect() {
    const token = sessionToken.get()
    if (!token) return this.#end('removed')
    const ws = new WebSocket(signalingUrl())
    this.#ws = ws

    ws.addEventListener('open', () => {
      // The first message proves who we are; the server answers with `welcome`.
      ws.send(
        JSON.stringify({
          type: 'auth',
          token,
          protocol: PROTOCOL_VERSION,
          instance: this.#instance,
          media: this.#state.local,
        } satisfies ClientMessage),
      )
    })
    ws.addEventListener('message', (event) => {
      let message: ServerMessage
      try {
        message = JSON.parse(event.data as string)
      } catch {
        return
      }
      this.#enqueue(() => this.#handle(message))
    })
    ws.addEventListener('close', (event) => {
      if (this.#ws !== ws || this.#destroyed || this.#leaving || this.#state.ended) return
      this.#ws = null
      switch (event.code) {
        case CloseCode.SessionEnded:
          return this.#end(this.#roomEnd === 'host-timeout' ? 'host-timeout' : 'host-ended')
        case CloseCode.Replaced:
          return this.#end('replaced')
        case CloseCode.NotInCall:
          return this.#end('removed')
        case CloseCode.UnsupportedVersion:
          return this.#end('unsupported')
        default:
          // Network blip or server restart: keep retrying. The server decides
          // whether our seat still exists (if not, it closes with NotInCall).
          this.#set({ phase: this.#welcomed ? 'reconnecting' : 'connecting' })
          this.#scheduleReconnect()
      }
    })
  }

  /** Runs signaling work one task at a time, in order (WebRTC calls must not interleave). */
  #enqueue(task: () => Promise<void>) {
    this.#queue = this.#queue
      .then(task)
      .catch((error: unknown) => console.error('Signaling error', error))
  }

  #scheduleReconnect() {
    const delay = Math.min(500 * 2 ** this.#reconnectAttempts++, MAX_RECONNECT_DELAY_MS)
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null
      this.#connect()
    }, delay * (0.75 + Math.random() * 0.5))
  }

  #send(message: ClientMessage) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(message))
  }

  #signal(peer: Peer, data: SignalData) {
    this.#send({ type: 'signal', to: peer.id, toGeneration: peer.generation, data })
  }

  async #handle(message: ServerMessage): Promise<void> {
    if (this.#destroyed || this.#leaving || this.#state.ended) return

    switch (message.type) {
      case 'welcome':
        return this.#welcome(message)

      case 'participant-joining':
        this.#roster.set(message.participant.id, message.participant)
        return this.#publish()

      case 'participant-ready': {
        const p = message.participant
        const before = this.#roster.get(p.id)
        this.#roster.set(p.id, p)
        const peer = this.#peers.get(p.id)
        if (!peer || peer.generation !== p.generation) {
          this.#closePeer(p.id)
          await this.#openPeer(p)
        }
        if (!before || before.state === 'joining') this.#announce(`${p.label} joined`)
        this.#publish()
        return this.#applyAllVideoQuality()
      }

      case 'participant-resumed': {
        const p = message.participant
        this.#roster.set(p.id, p)
        const peer = this.#peers.get(p.id)
        if (!peer || peer.generation !== p.generation) {
          this.#closePeer(p.id)
          await this.#openPeer(p)
        } else if (peer.link !== 'connected') {
          // Our messages to them were dropped while they were away: try again.
          this.#freshAttempt(peer)
          await this.#restart(peer)
        }
        return this.#publish()
      }

      case 'participant-reconnecting': {
        const p = this.#roster.get(message.participantId)
        if (p) this.#roster.set(p.id, { ...p, state: 'reconnecting' })
        return this.#publish()
      }

      case 'participant-media': {
        const p = this.#roster.get(message.participantId)
        if (p) this.#roster.set(p.id, { ...p, media: message.media })
        return this.#publish()
      }

      case 'participant-left': {
        const p = this.#roster.get(message.participantId)
        this.#roster.delete(message.participantId)
        this.#closePeer(message.participantId)
        if (p && p.state !== 'joining') this.#announce(`${p.label} left`)
        this.#publish()
        return this.#applyAllVideoQuality()
      }

      case 'room-ended':
        this.#roomEnd = message.reason
        return

      case 'signal':
        return this.#handleSignal(message.from, message.fromGeneration, message.data)

      case 'error':
        // Stale or misaddressed signaling after churn: harmless, nothing was relayed.
        return
    }
  }

  async #welcome(message: Extract<ServerMessage, { type: 'welcome' }>) {
    this.#welcomed = true
    this.#reconnectAttempts = 0
    this.#iceServers = message.iceServers
    this.#roster = new Map(message.participants.map((p) => [p.id, p]))
    const self = this.#roster.get(message.selfId)
    this.#set({
      phase: 'live',
      role: self?.role ?? null,
      selfId: message.selfId,
      hostId: message.hostId,
      limits: message.limits,
    })

    // Reconcile with a fresh snapshot: keep healthy links of the same
    // generations (only after a resume), rebuild or drop everything else.
    for (const [id, peer] of this.#peers) {
      const p = this.#roster.get(id)
      if (!message.resumed || !p || p.generation !== peer.generation) this.#closePeer(id)
    }
    for (const p of this.#roster.values()) {
      if (p.id === message.selfId || p.state === 'joining' || p.generation === 0) continue
      const peer = this.#peers.get(p.id)
      if (!peer) await this.#openPeer(p)
      else if (peer.link !== 'connected' && p.state === 'connected') await this.#restart(peer)
    }
    this.#publish()
    await this.#applyAllVideoQuality()
  }

  // -------------------------------------------------------------------------
  // Peer connections
  // -------------------------------------------------------------------------

  async #openPeer(p: Participant) {
    const selfId = this.#state.selfId
    if (!selfId || p.id === selfId || this.#peers.has(p.id)) return
    const pc = new RTCPeerConnection({ iceServers: this.#iceServers, bundlePolicy: 'max-bundle' })
    const peer: Peer = {
      id: p.id,
      generation: p.generation,
      pc,
      offerer: selfId < p.id,
      makingOffer: false,
      ignoreOffer: false,
      pendingCandidates: [],
      audio: null,
      video: null,
      audioTrack: null,
      videoTrack: null,
      videoStream: null,
      audioStream: null,
      link: 'connecting',
      everConnected: false,
      attemptAt: Date.now(),
      unhealthySince: null,
      restarts: 0,
      tier: 0,
      connectedAt: 0,
      pausedAt: 0,
      pauses: 0,
      badSamples: 0,
      goodSamples: 0,
      framesDecoded: 0,
      stalledSamples: 0,
      videoStalled: false,
    }
    this.#peers.set(p.id, peer)

    pc.onicecandidate = (event) => {
      if (event.candidate && this.#peers.get(peer.id) === peer) {
        this.#signal(peer, { kind: 'candidate', candidate: event.candidate.toJSON() as Record<string, unknown> })
      }
    }
    pc.ontrack = (event) => {
      if (this.#peers.get(peer.id) !== peer) return
      if (event.track.kind === 'audio') {
        peer.audioTrack = event.track
        peer.audioStream = new MediaStream([event.track])
      } else {
        peer.videoTrack = event.track
        peer.videoStream = new MediaStream([event.track])
      }
      this.#publish()
    }
    pc.onconnectionstatechange = () => {
      if (this.#peers.get(peer.id) !== peer) return
      const state = pc.connectionState
      let link: LinkState =
        state === 'connected'
          ? 'connected'
          : (state === 'disconnected' || state === 'failed') && peer.everConnected
            ? 'reconnecting'
            : 'connecting'
      // Given up on: stays "Can't connect" until it connects or someone retries.
      if (peer.link === 'failed' && link !== 'connected') link = 'failed'
      if (link === 'connected') {
        peer.everConnected = true
        peer.connectedAt = Date.now()
        peer.badSamples = 0
        peer.goodSamples = 0
        peer.unhealthySince = null
        peer.restarts = 0
        void this.#applyVideoQuality(peer)
      } else if (link === 'reconnecting') {
        peer.unhealthySince ??= Date.now()
        if (state === 'failed' && peer.restarts < MAX_AUTO_RESTARTS) this.#enqueue(() => this.#restart(peer))
      }
      if (peer.link !== link) {
        peer.link = link
        this.#publish()
      }
    }

    if (peer.offerer) {
      // The offering side creates the transceivers; the answering side gets
      // matching ones from the offer and attaches its tracks then.
      peer.audio = pc.addTransceiver(this.#tracks.audio ?? 'audio', { direction: 'sendrecv' })
      peer.video = pc.addTransceiver(this.#tracks.video ?? 'video', { direction: 'sendrecv' })
      await this.#prioritizeAudio(peer)
      await this.#offer(peer)
    }
  }

  async #offer(peer: Peer, iceRestart = false) {
    if (this.#peers.get(peer.id) !== peer) return
    try {
      peer.makingOffer = true
      const offer = await peer.pc.createOffer(iceRestart ? { iceRestart: true } : undefined)
      if (peer.pc.signalingState !== 'stable' && !iceRestart) return
      await peer.pc.setLocalDescription(offer)
      this.#sendDescription(peer)
    } finally {
      peer.makingOffer = false
    }
  }

  async #handleSignal(from: string, fromGeneration: number, data: SignalData) {
    let peer = this.#peers.get(from)
    if (!peer || peer.generation !== fromGeneration) {
      const p = this.#roster.get(from)
      // Only a peer of the sender's current generation may start a connection.
      if (!p || p.generation !== fromGeneration || data.kind !== 'description' || data.description.type !== 'offer') return
      this.#closePeer(from)
      await this.#openPeer(p)
      peer = this.#peers.get(from)
      if (!peer) return
    }
    const pc = peer.pc

    switch (data.kind) {
      case 'description': {
        const description = data.description
        const collision = description.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable')
        peer.ignoreOffer = peer.offerer && collision
        if (peer.ignoreOffer) return
        if (description.type === 'answer' && pc.signalingState !== 'have-local-offer') return
        if (collision) await pc.setLocalDescription({ type: 'rollback' })
        await pc.setRemoteDescription(description)
        if (description.type === 'offer') {
          await this.#attachAnswerTracks(peer)
          await pc.setLocalDescription(await pc.createAnswer())
          this.#sendDescription(peer)
        }
        const queued = peer.pendingCandidates
        peer.pendingCandidates = []
        for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => {})
        return
      }
      case 'candidate':
        if (pc.remoteDescription) {
          await pc.addIceCandidate(data.candidate).catch((error: unknown) => {
            if (!peer.ignoreOffer) console.warn('ICE candidate rejected', error)
          })
        } else {
          peer.pendingCandidates.push(data.candidate)
        }
        return
      case 'restart':
        // They asked (their retry, or their link is unhealthy): a fresh round on our side too.
        if (peer.link === 'failed') {
          this.#freshAttempt(peer)
          this.#publish()
        }
        if (peer.offerer) await this.#offer(peer, true)
        return
    }
  }

  /** Answering side: send our tracks on the transceivers the offer created. */
  async #attachAnswerTracks(peer: Peer) {
    if (peer.audio && peer.video) return
    for (const transceiver of peer.pc.getTransceivers()) {
      const kind = transceiver.receiver.track.kind
      if (kind === 'audio' && !peer.audio) {
        peer.audio = transceiver
        transceiver.direction = 'sendrecv'
        await transceiver.sender.replaceTrack(this.#tracks.audio)
      } else if (kind === 'video' && !peer.video) {
        peer.video = transceiver
        transceiver.direction = 'sendrecv'
        await transceiver.sender.replaceTrack(this.#tracks.video)
      }
    }
    await this.#prioritizeAudio(peer)
  }

  /** Starts a new round of attempts for one link (after a manual retry or the other side's return). */
  #freshAttempt(peer: Peer) {
    peer.restarts = 0
    peer.attemptAt = Date.now()
    peer.unhealthySince = peer.everConnected ? Date.now() : null
    if (peer.link !== 'connected') peer.link = peer.everConnected ? 'reconnecting' : 'connecting'
  }

  /** ICE restart: the offering side renegotiates; the answering side asks it to. */
  async #restart(peer: Peer) {
    if (this.#peers.get(peer.id) !== peer || !this.#ws) return
    peer.restarts++
    if (peer.offerer) await this.#offer(peer, true)
    else this.#signal(peer, { kind: 'restart' })
  }

  #sendDescription(peer: Peer) {
    const description = peer.pc.localDescription
    if (!description || (description.type !== 'offer' && description.type !== 'answer')) return
    this.#signal(peer, { kind: 'description', description: { type: description.type, sdp: description.sdp } })
  }

  #closePeer(id: string) {
    const peer = this.#peers.get(id)
    if (!peer) return
    this.#peers.delete(id)
    peer.pc.onicecandidate = null
    peer.pc.ontrack = null
    peer.pc.onconnectionstatechange = null
    peer.pc.close()
    this.#levels.delete(id)
  }

  // -------------------------------------------------------------------------
  // Quality: audio first, video scaled to the call size and the network
  // -------------------------------------------------------------------------

  async #prioritizeAudio(peer: Peer) {
    const sender = peer.audio?.sender
    if (!sender) return
    const params = sender.getParameters()
    if (!params.encodings?.length) return // set after negotiation (see applyVideoQuality)
    for (const encoding of params.encodings) {
      encoding.priority = 'high'
      encoding.networkPriority = 'high'
    }
    await sender.setParameters(params).catch(() => {})
  }

  async #applyAllVideoQuality() {
    for (const peer of this.#peers.values()) await this.#applyVideoQuality(peer)
    this.#updateDegraded()
  }

  async #applyVideoQuality(peer: Peer) {
    const sender = peer.video?.sender
    const track = this.#tracks.video
    if (!sender || !track) return
    const params = sender.getParameters()
    if (!params.encodings?.length) return // not negotiated yet
    const base = baseQuality(this.#callSize())
    const tier = TIERS[peer.tier]
    const height = track.getSettings().height ?? base.height
    const encoding = params.encodings[0]
    if (!tier) {
      encoding.active = false
    } else {
      encoding.active = true
      encoding.maxBitrate = Math.round(base.maxBitrate * tier.bitrate)
      encoding.maxFramerate = Math.max(8, Math.round(base.fps * tier.fps))
      encoding.scaleResolutionDownBy = Math.max(1, height / (base.height * tier.scale))
    }
    await sender.setParameters(params).catch(() => {})
    await this.#prioritizeAudio(peer)
  }

  /** People in the call (joining seats do not receive video yet). */
  #callSize(): number {
    let count = 0
    for (const p of this.#roster.values()) if (p.state !== 'joining') count++
    return count
  }

  /**
   * A link that is not connected: retry it after a while (ICE restart), a
   * bounded number of times, then give up and show "Can't connect". Only while
   * the other person is here: when they come back from reconnecting, their
   * return restarts the link anyway. Returns whether the link state changed.
   */
  #watchLink(peer: Peer): boolean {
    if (peer.link === 'failed' || peer.link === 'connected') return false
    const remote = this.#roster.get(peer.id)
    if (remote?.state !== 'connected' || this.#state.phase !== 'live') return false
    const now = Date.now()
    const since = peer.unhealthySince ?? peer.attemptAt
    const wait = peer.everConnected ? RESTART_AFTER_MS * 2 ** Math.min(peer.restarts, 4) : CONNECT_TIMEOUT_MS
    if (now - since < wait) return false
    if (peer.restarts >= MAX_AUTO_RESTARTS) {
      peer.link = 'failed'
      return true
    }
    peer.attemptAt = now
    if (peer.everConnected) peer.unhealthySince = now
    this.#enqueue(() => this.#restart(peer))
    return false
  }

  #updateDegraded() {
    let worst = 0
    for (const peer of this.#peers.values()) worst = Math.max(worst, peer.tier)
    const degraded = worst >= PAUSED ? 2 : worst >= 2 ? 1 : 0
    if (degraded !== this.#state.degraded) this.#set({ degraded })
  }

  async #sampleStats() {
    if (this.#state.ended) return
    let changed = false
    for (const peer of [...this.#peers.values()]) {
      if (peer.pc.connectionState !== 'connected') {
        if (this.#watchLink(peer)) changed = true
        continue
      }
      let report: RTCStatsReport
      try {
        report = await peer.pc.getStats()
      } catch {
        continue
      }
      let loss = 0
      let available = 0
      let framesDecoded = peer.framesDecoded
      for (const stat of report.values()) {
        if (stat.type === 'remote-inbound-rtp' && stat.kind === 'video') loss = stat.fractionLost ?? 0
        if (stat.type === 'candidate-pair' && stat.nominated && stat.state === 'succeeded') {
          available = stat.availableOutgoingBitrate ?? 0
        }
        if (stat.type === 'inbound-rtp' && stat.kind === 'video') framesDecoded = stat.framesDecoded ?? 0
      }

      // Their video: on, but no new frames for a few seconds?
      const remote = this.#roster.get(peer.id)
      const expectingVideo = remote?.media.video === true && peer.videoTrack !== null
      peer.stalledSamples = expectingVideo && framesDecoded === peer.framesDecoded ? peer.stalledSamples + 1 : 0
      peer.framesDecoded = framesDecoded
      const stalled = peer.stalledSamples >= 2
      if (stalled !== peer.videoStalled) {
        peer.videoStalled = stalled
        changed = true
      }

      // Our video to them: step down quickly on trouble, back up slowly.
      // Only network signals count. The encoder's own qualityLimitationReason
      // is left out on purpose: it also reports "bandwidth" when our own
      // bitrate cap holds it back, which would step down forever.
      if (!this.#tracks.video || Date.now() - peer.connectedAt < WARM_UP_MS) continue
      const now = Date.now()
      if (peer.tier === PAUSED) {
        // Paused video sends nothing to measure, so try again on a timer.
        if (now - peer.pausedAt > PAUSE_PROBE_MS * 2 ** Math.min(peer.pauses - 1, 3)) {
          peer.tier = PAUSED - 1
          peer.badSamples = 0
          peer.goodSamples = 0
          peer.connectedAt = now // a fresh warm-up for the probe
          await this.#applyVideoQuality(peer)
        }
        continue
      }
      const target = baseQuality(this.#callSize()).maxBitrate * TIERS[peer.tier]!.bitrate
      const bad = loss > 0.08 || (available > 0 && available < target * 0.8)
      const good = loss < 0.02 && (available === 0 || available > target * 1.6)
      peer.badSamples = bad ? peer.badSamples + 1 : 0
      peer.goodSamples = good ? peer.goodSamples + 1 : 0
      if (peer.badSamples >= 2 && peer.tier < PAUSED - 1) {
        peer.tier++
        peer.badSamples = 0
        await this.#applyVideoQuality(peer)
      } else if (
        peer.badSamples >= 3 &&
        peer.tier === PAUSED - 1 &&
        ((available > 0 && available < PAUSE_BELOW_BPS) || loss > PAUSE_ABOVE_LOSS)
      ) {
        // Even the lowest step does not get through: keep the audio, pause our video to them.
        peer.tier = PAUSED
        peer.pausedAt = now
        peer.pauses++
        peer.badSamples = 0
        await this.#applyVideoQuality(peer)
      } else if (peer.goodSamples >= 5 && peer.tier > 0) {
        peer.tier--
        peer.goodSamples = 0
        if (peer.tier < PAUSED - 1) peer.pauses = 0
        await this.#applyVideoQuality(peer)
      }
    }
    this.#updateDegraded()
    if (changed) this.#publish()
  }

  // -------------------------------------------------------------------------
  // Speaking indicator
  // -------------------------------------------------------------------------

  #sampleLevels() {
    const now = Date.now()
    const levels = new Map<string, number>()
    for (const peer of this.#peers.values()) {
      const person = this.#roster.get(peer.id)
      if (person?.state === 'reconnecting' || peer.link === 'reconnecting') {
        // Gone quiet because they are offline: drop the outline at once.
        this.#levels.delete(peer.id)
        continue
      }
      const muted = person?.media.audio === false
      const source = peer.audio?.receiver.getSynchronizationSources?.()[0]
      // Browsers differ on the timestamp's base: epoch or page-relative milliseconds.
      const age = !source ? Infinity : source.timestamp > 1e12 ? now - source.timestamp : performance.now() - source.timestamp
      levels.set(peer.id, !muted && age < 1_000 ? (source?.audioLevel ?? 0) : 0)
    }
    const selfId = this.#state.selfId
    if (selfId) levels.set(selfId, this.#state.local.audio ? this.#localLevel() : 0)

    let changed = false
    const speaking = new Set<string>()
    for (const [id, raw] of levels) {
      const entry = this.#levels.get(id) ?? { level: 0, on: false, quietSince: 0 }
      // Fast attack, slow release, and hysteresis: no flicker between words.
      entry.level = raw > entry.level ? raw * 0.6 + entry.level * 0.4 : entry.level * 0.7
      if (entry.level > 0.05) {
        entry.on = true
        entry.quietSince = 0
      } else if (entry.on && entry.level < 0.025) {
        entry.quietSince ||= now
        if (now - entry.quietSince > 900) entry.on = false
      }
      this.#levels.set(id, entry)
      if (entry.on) speaking.add(id)
    }
    const previous = this.#state.speaking
    if (speaking.size !== previous.size) changed = true
    else for (const id of speaking) if (!previous.has(id)) changed = true
    if (changed) this.#set({ speaking })
  }

  /** Our own level, from the microphone through an analyser (when audio is allowed to run). */
  #localLevel(): number {
    const track = this.#tracks.audio
    if (!track || typeof AudioContext === 'undefined') return 0
    if (this.#localMeter?.track !== track) {
      void this.#localMeter?.context.close()
      try {
        const context = new AudioContext()
        const analyser = context.createAnalyser()
        analyser.fftSize = 512
        context.createMediaStreamSource(new MediaStream([track])).connect(analyser)
        this.#localMeter = { context, analyser, track }
      } catch {
        return 0
      }
    }
    const { context, analyser } = this.#localMeter
    if (context.state !== 'running') {
      void context.resume().catch(() => {})
      return 0
    }
    const samples = new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(samples)
    let sum = 0
    for (const s of samples) sum += s * s
    // RMS mapped to roughly the same 0–1 scale as RTP audio levels.
    return Math.min(1, Math.sqrt(sum / samples.length) * 4)
  }

  // -------------------------------------------------------------------------
  // State for React
  // -------------------------------------------------------------------------

  #publish() {
    const selfId = this.#state.selfId
    const people: Person[] = [...this.#roster.values()]
      .sort((a, b) => a.order - b.order)
      .map((p) => {
        const peer = this.#peers.get(p.id)
        const self = p.id === selfId
        return {
          id: p.id,
          name: p.name,
          label: p.label,
          role: p.role,
          state: p.state,
          media: self ? this.#state.local : p.media,
          order: p.order,
          self,
          link: self ? null : (peer?.link ?? 'connecting'),
          videoStream: peer?.videoStream ?? null,
          audioStream: peer?.audioStream ?? null,
          videoStalled: peer?.videoStalled ?? false,
        }
      })
    this.#set({ people })
  }

  #announce(text: string) {
    this.#set({ announcement: { id: ++this.#announcementId, text } })
  }

  // -------------------------------------------------------------------------
  // Shutdown
  // -------------------------------------------------------------------------

  #end(reason: EndReason) {
    if (this.#state.ended) return
    // The token is useless once the call is over, except when another tab took over.
    if (reason !== 'replaced') sessionToken.clear()
    this.#cleanup()
    this.#set({ ended: reason, localStream: null, people: [] })
  }

  #cleanup() {
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = null
    if (this.#levelTimer) clearInterval(this.#levelTimer)
    if (this.#statsTimer) clearInterval(this.#statsTimer)
    this.#levelTimer = this.#statsTimer = null
    for (const id of [...this.#peers.keys()]) this.#closePeer(id)
    this.#ws?.close(1000, 'bye')
    this.#ws = null
    this.#welcomed = false
    this.#cameraOp++ // a camera switch or open still running backs out
    navigator.mediaDevices?.removeEventListener?.('devicechange', this.#onDeviceChange)
    this.#tracks.audio?.stop()
    this.#tracks.video?.stop()
    this.#tracks = { audio: null, video: null, facing: this.#tracks.facing }
    void this.#localMeter?.context.close()
    this.#localMeter = null
    this.#levels.clear()
  }
}

/** The side a camera faces, as the browser reports it, or what we asked for when it does not say. */
function facingOf(track: MediaStreamTrack, requested: Facing): Facing {
  const reported = track.getSettings().facingMode
  if (reported === 'user' || reported === 'environment') return reported
  return requested
}

async function cameraIds(): Promise<string[]> {
  const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? []
  return devices.filter((d) => d.kind === 'videoinput').map((d) => d.deviceId)
}
