// One video call from this phone's point of view: camera/mic, the signaling
// WebSocket, and the RTCPeerConnection to the other person. A port of the web
// app's client/src/call/CallSession.ts onto react-native-webrtc.
//
// Flow:
//   1. getUserMedia (camera + mic; asks for permission) before anything else.
//   2. Open the /ws signaling socket; the server answers with `welcome`.
//   3. When both people are connected the server sends `peer-ready` to both:
//      each side builds a fresh RTCPeerConnection and the HOST sends the offer.
//   4. Offer/answer and ICE candidates are relayed through the server;
//      after that, audio and video flow directly between the devices.
//
// React reads the state through subscribe/getState (useSyncExternalStore).
import InCallManager from 'react-native-incall-manager'
import {
  mediaDevices,
  MediaStream,
  type MediaStreamTrack,
  RTCPeerConnection,
} from 'react-native-webrtc'
import { api, signalingUrl } from '../api'
import {
  CloseCode,
  type ClientMessage,
  type IceServer,
  type Role,
  type ServerMessage,
  type SignalData,
} from '../protocol'
import { sessionToken } from '../session'

export type CallStatus =
  /** Getting camera/mic and connecting to the server. */
  | 'starting'
  /** In the room, the other person is not here yet. */
  | 'waiting'
  /** Host only: the guest used the invite and is opening the call. */
  | 'peer-joining'
  /** Both here, WebRTC connection being set up. */
  | 'connecting'
  /** Media is flowing. */
  | 'connected'
  /** The other person's connection dropped; their slot is held for a while. */
  | 'peer-reconnecting'
  /** Our own signaling connection dropped; retrying. */
  | 'reconnecting'

export type EndReason = 'left' | 'host-ended' | 'replaced' | 'removed'

export interface MediaState {
  audio: boolean
  video: boolean
}

export type Facing = 'user' | 'environment'

export interface MediaProblem {
  message: string
  /** Access was refused: the fix is in the system Settings app. */
  permission: boolean
}

export interface CallState {
  status: CallStatus
  role: Role | null
  localStream: MediaStream | null
  /** Which camera we use: front (mirrored preview) or back. */
  facing: Facing
  /** More than one camera (front and back), so it can be switched. */
  canFlip: boolean
  remoteStream: MediaStream | null
  local: MediaState
  peer: MediaState
  /** Camera/mic problem the user must fix (permission denied, no device, ...). */
  mediaError: MediaProblem | null
  /** Set once the call is over on this device. */
  ended: EndReason | null
}

const initialCallState: CallState = {
  status: 'starting',
  role: null,
  localStream: null,
  facing: 'user',
  canFlip: false,
  remoteStream: null,
  local: { audio: true, video: true },
  peer: { audio: true, video: true },
  mediaError: null,
  ended: null,
}

const MAX_RECONNECT_DELAY_MS = 5_000

/** 720p at up to 30 fps: sharp enough for a call, easy on batteries and data. */
const VIDEO = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30 },
}

type PeerConnection = InstanceType<typeof RTCPeerConnection>
type OfferOptions = Parameters<PeerConnection['createOffer']>[0]
type CandidateInit = Record<string, unknown>

export class CallSession {
  #state: CallState = initialCallState
  readonly #listeners = new Set<() => void>()

  #ws: WebSocket | null = null
  #pc: PeerConnection | null = null
  #iceServers: IceServer[] = []
  /** ICE candidates that arrived before the remote description was set. */
  #pendingCandidates: CandidateInit[] = []
  /** Incoming messages are handled one at a time, in order. */
  #queue: Promise<void> = Promise.resolve()
  #reconnectAttempts = 0
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null
  #destroyed = false
  /** Set while the leave request is in flight, so the server closing our socket is expected. */
  #leaving = false
  /** Bumped by start() and destroy(), so a slow permission prompt from an old start is discarded. */
  #generation = 0
  #flipping = false
  #audioSession = false

  // -------------------------------------------------------------------------
  // React bindings
  // -------------------------------------------------------------------------

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  getState = () => this.#state

  #set(patch: Partial<CallState>) {
    this.#state = { ...this.#state, ...patch }
    for (const listener of this.#listeners) listener()
  }

  // -------------------------------------------------------------------------
  // Public actions
  // -------------------------------------------------------------------------

  /** Acquire camera/mic, then join the room. Safe to call again after a media error. */
  async start(): Promise<void> {
    const generation = ++this.#generation
    this.#destroyed = false
    this.#leaving = false
    this.#cleanup()
    this.#set(initialCallState)
    const stream = await this.#getMedia()
    if (!stream) return
    if (generation !== this.#generation || this.#destroyed) {
      stopStream(stream)
      return
    }
    // Call audio: loudspeaker for video calls, Bluetooth/headset when connected.
    InCallManager.start({ media: 'video' })
    this.#audioSession = true
    this.#set({
      localStream: stream,
      local: {
        audio: stream.getAudioTracks().length > 0,
        video: stream.getVideoTracks().length > 0,
      },
    })
    this.#connect()
    void this.#detectCameras()
  }

  toggleAudio() {
    this.#setLocalMedia({ ...this.#state.local, audio: !this.#state.local.audio })
  }

  toggleVideo() {
    this.#setLocalMedia({ ...this.#state.local, video: !this.#state.local.video })
  }

  /**
   * Switch between the front and back camera. The same track switches its
   * source, so the call carries on without renegotiation.
   */
  async flipCamera(): Promise<void> {
    const track = this.#state.localStream?.getVideoTracks()[0]
    if (!track || this.#flipping) return
    this.#flipping = true
    const facing: Facing = this.#state.facing === 'user' ? 'environment' : 'user'
    try {
      await track.applyConstraints({ ...VIDEO, facingMode: facing })
      if (!this.#state.ended) this.#set({ facing })
    } catch (error) {
      console.warn('Could not switch camera', error)
    } finally {
      this.#flipping = false
    }
  }

  /**
   * Leave the call for good. The server is told first, so the other person
   * sees "left" immediately rather than "lost connection".
   */
  async leave(): Promise<void> {
    if (this.#leaving || this.#state.ended) return
    this.#leaving = true
    await api.leave().catch(() => {}) // offline or already gone: leave locally anyway
    this.#end('left')
  }

  /** Tear down without leaving (screen closed). Opening the call again rejoins. */
  destroy() {
    this.#generation++
    this.#destroyed = true
    this.#cleanup()
  }

  // -------------------------------------------------------------------------
  // Media
  // -------------------------------------------------------------------------

  async #getMedia(): Promise<MediaStream | null> {
    try {
      // Asks for camera and microphone permission. If only one is allowed,
      // the stream carries just that one: a voice call, or video without sound.
      return await mediaDevices.getUserMedia({
        audio: true,
        video: { ...VIDEO, facingMode: 'user' },
      })
    } catch (error) {
      if (isPermissionError(error)) {
        this.#set({
          mediaError: {
            message:
              'Video Call needs your camera and microphone. Allow access in Settings, then try again.',
            permission: true,
          },
        })
        return null
      }
      // No usable camera: fall back to a voice call rather than failing.
      try {
        return await mediaDevices.getUserMedia({ audio: true, video: false })
      } catch {
        this.#set({
          mediaError: {
            message:
              'Could not start your camera or microphone. If another app is using them, close it and try again.',
            permission: false,
          },
        })
        return null
      }
    }
  }

  async #detectCameras() {
    const devices = (await mediaDevices.enumerateDevices().catch(() => [])) as { kind?: string }[]
    const cameras = devices.filter((d) => d.kind === 'videoinput').length
    if (this.#state.localStream?.getVideoTracks().length) this.#set({ canFlip: cameras > 1 })
  }

  #setLocalMedia(media: MediaState) {
    const stream = this.#state.localStream
    if (!stream) return
    for (const track of stream.getAudioTracks()) track.enabled = media.audio
    for (const track of stream.getVideoTracks()) track.enabled = media.video
    this.#set({ local: media })
    this.#send({ kind: 'media', ...media })
  }

  // -------------------------------------------------------------------------
  // Signaling socket
  // -------------------------------------------------------------------------

  #connect() {
    const token = sessionToken.get()
    if (!token) return this.#end('removed')
    const ws = new WebSocket(signalingUrl())
    this.#ws = ws

    ws.onopen = () => {
      this.#reconnectAttempts = 0
      // The first message proves who we are; the server answers with `welcome`.
      ws.send(JSON.stringify({ type: 'auth', token } satisfies ClientMessage))
    }
    ws.onmessage = (event) => {
      let message: ServerMessage
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      this.#enqueue(() => this.#handle(message))
    }
    ws.onclose = (event) => {
      if (this.#ws !== ws || this.#destroyed || this.#leaving || this.#state.ended) return
      this.#ws = null
      switch (event.code) {
        case CloseCode.SessionEnded:
          return this.#end('host-ended')
        case CloseCode.Replaced:
          return this.#end('replaced')
        case CloseCode.NotInCall:
          return this.#end('removed')
        default:
          // Network blip or server restart: keep retrying. The server decides
          // whether our slot still exists (if not, it closes with NotInCall).
          // Media flows peer-to-peer, so a connected call keeps going meanwhile.
          if (this.#state.status !== 'connected') this.#set({ status: 'reconnecting' })
          this.#scheduleReconnect()
      }
    }
  }

  /** Runs signaling work one task at a time, in order (WebRTC calls must not interleave). */
  #enqueue(task: () => Promise<void>) {
    this.#queue = this.#queue
      .then(task)
      .catch((error: unknown) => console.warn('Signaling error', error))
  }

  #scheduleReconnect() {
    const delay = Math.min(500 * 2 ** this.#reconnectAttempts++, MAX_RECONNECT_DELAY_MS)
    this.#reconnectTimer = setTimeout(() => this.#connect(), delay)
  }

  /** The app came back to the foreground: reconnect now instead of waiting out the backoff. */
  resume() {
    if (!this.#reconnectTimer || this.#destroyed || this.#state.ended) return
    clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = null
    this.#reconnectAttempts = 0
    this.#connect()
  }

  #send(data: SignalData) {
    if (this.#ws?.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({ type: 'signal', data } satisfies ClientMessage))
    }
  }

  async #handle(message: ServerMessage): Promise<void> {
    if (this.#destroyed || this.#leaving || this.#state.ended) return

    switch (message.type) {
      case 'welcome':
        this.#iceServers = message.iceServers
        this.#set({ role: message.role })
        // After a reconnect, catch up on anything missed while offline.
        switch (message.peer) {
          case 'absent':
            this.#peerGone()
            return
          case 'joining':
            this.#set({ status: 'peer-joining' })
            return
          case 'disconnected':
            this.#set({ status: 'peer-reconnecting' })
            return
          case 'connected':
            // A peer-ready message follows; keep a live call on screen until then.
            if (this.#state.status !== 'connected') this.#set({ status: 'connecting' })
            return
        }
        return

      case 'peer-ready':
        this.#newPeerConnection()
        this.#set({ status: 'connecting' })
        this.#send({ kind: 'media', ...this.#state.local })
        if (this.#state.role === 'host') await this.#sendOffer()
        return

      case 'peer-joining':
        this.#set({ status: 'peer-joining' })
        return

      case 'peer-disconnected':
        this.#set({ status: 'peer-reconnecting' })
        return

      case 'peer-left':
        this.#peerGone()
        return

      case 'signal':
        await this.#handleSignal(message.data)
        return
    }
  }

  async #handleSignal(data: SignalData): Promise<void> {
    switch (data.kind) {
      case 'media':
        this.#set({ peer: { audio: data.audio, video: data.video } })
        return

      case 'description': {
        // An offer goes to the connection built on peer-ready (or the live one, for an ICE restart).
        const pc =
          data.description.type === 'offer' ? (this.#pc ?? this.#newPeerConnection()) : this.#pc
        if (!pc) return
        if (data.description.type === 'answer' && pc.signalingState !== 'have-local-offer') return
        await pc.setRemoteDescription(data.description)
        await this.#flushCandidates(pc)
        if (data.description.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer())
          this.#sendDescription(pc)
        }
        return
      }

      case 'candidate': {
        const pc = this.#pc
        if (pc?.remoteDescription) {
          await pc.addIceCandidate(data.candidate).catch(() => {})
        } else {
          this.#pendingCandidates.push(data.candidate)
        }
        return
      }
    }
  }

  // -------------------------------------------------------------------------
  // WebRTC
  // -------------------------------------------------------------------------

  /** Replaces any existing peer connection with a fresh one carrying our tracks. */
  #newPeerConnection(): PeerConnection {
    this.#closePeerConnection()
    const pc = new RTCPeerConnection({ iceServers: this.#iceServers })
    this.#pc = pc

    const stream = this.#state.localStream
    if (stream) for (const track of stream.getTracks()) pc.addTrack(track, stream)

    pc.addEventListener('icecandidate', (event) => {
      if (event.candidate && this.#pc === pc) {
        this.#send({ kind: 'candidate', candidate: event.candidate.toJSON() as CandidateInit })
      }
    })

    pc.addEventListener('track', (event) => {
      if (this.#pc !== pc) return
      const remote =
        event.streams[0] ?? (event.track ? new MediaStream([event.track as MediaStreamTrack]) : null)
      if (remote) this.#set({ remoteStream: remote })
    })

    pc.addEventListener('connectionstatechange', () => {
      if (this.#pc !== pc) return
      switch (pc.connectionState) {
        case 'connected':
          this.#set({ status: 'connected' })
          return
        case 'disconnected':
          if (this.#state.status === 'connected') this.#set({ status: 'connecting' })
          return
        case 'failed':
          this.#set({ status: 'connecting' })
          // The host renegotiates with new ICE candidates (switched Wi-Fi/mobile data, etc.).
          if (this.#state.role === 'host')
            this.#enqueue(() => this.#sendOffer({ iceRestart: true }))
          return
      }
    })

    return pc
  }

  #peerGone() {
    this.#closePeerConnection()
    this.#set({ status: 'waiting', remoteStream: null, peer: initialCallState.peer })
  }

  async #sendOffer(options?: OfferOptions) {
    const pc = this.#pc
    if (!pc) return
    await pc.setLocalDescription(await pc.createOffer(options))
    this.#sendDescription(pc)
  }

  #sendDescription(pc: PeerConnection) {
    const description = pc.localDescription
    if (!description || (description.type !== 'offer' && description.type !== 'answer')) return
    this.#send({
      kind: 'description',
      description: { type: description.type, sdp: description.sdp },
    })
  }

  async #flushCandidates(pc: PeerConnection) {
    const candidates = this.#pendingCandidates
    this.#pendingCandidates = []
    for (const candidate of candidates) await pc.addIceCandidate(candidate).catch(() => {})
  }

  #closePeerConnection() {
    if (!this.#pc) return
    const pc = this.#pc
    this.#pc = null // listeners check this, so late events from the old connection are ignored
    pc.close()
    this.#pendingCandidates = []
  }

  // -------------------------------------------------------------------------
  // Shutdown
  // -------------------------------------------------------------------------

  #end(reason: EndReason) {
    if (this.#state.ended) return
    // The token is useless once the call is over, except when another device took over.
    if (reason !== 'replaced') sessionToken.clear()
    this.#cleanup()
    this.#set({ ended: reason, remoteStream: null, localStream: null })
  }

  #cleanup() {
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = null
    this.#closePeerConnection()
    const ws = this.#ws
    this.#ws = null
    ws?.close(1000, 'bye')
    if (this.#state.localStream) stopStream(this.#state.localStream)
    if (this.#audioSession) {
      InCallManager.stop()
      this.#audioSession = false
    }
  }
}

function stopStream(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop()
  stream.release()
}

function isPermissionError(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name
  return name === 'SecurityError' || name === 'NotAllowedError' || name === 'PermissionDeniedError'
}
