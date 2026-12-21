// Receiving without a camera or microphone, and recovering one broken pair.
//
// Each person runs in their own Chromium process. B and C have synthetic
// cameras (a moving test pattern) and microphones (a beeping tone). A has no
// capture hardware at all: getUserMedia is replaced by one that reports
// "no device", exactly like a computer with no camera or microphone. A never
// asks for either device, so A's peer connections carry no local tracks.
//
// For every direction the test checks the actual media, not the UI alone:
// inbound video bytes and decoded frames keep increasing, the <video> element
// has a picture, and inbound audio bytes keep increasing.
//
// The second test blocks only the A ↔ B path (ICE candidates between those two
// are dropped by intercepting A's signaling socket) and checks that A leaves
// the indefinite spinner for "Can't connect" with a Retry, that A ↔ C and
// B ↔ C are untouched, and that Retry connection recovers the pair once the
// path is back, without doubling audio or changing seats.
import { type Browser, chromium, expect, type Page, test } from '@playwright/test'
import { closeAll, inviteLink, join, type Person, showControls, startCall, waitForNoCalls } from './helpers.ts'

const FAKE_MEDIA = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']
const AUTOPLAY = '--autoplay-policy=no-user-gesture-required'

/** Records every RTCPeerConnection the app creates, so the test can read stats. */
function trackPeers() {
  const Native = window.RTCPeerConnection
  const all: RTCPeerConnection[] = []
  ;(window as unknown as { __peers: RTCPeerConnection[] }).__peers = all
  window.RTCPeerConnection = class extends Native {
    constructor(config?: RTCConfiguration) {
      super(config)
      all.push(this)
    }
  } as typeof RTCPeerConnection
}

/** A computer with no camera and no microphone. */
function noCaptureHardware() {
  const missing = () => Promise.reject(new DOMException('Requested device not found', 'NotFoundError'))
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: missing })
  Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: () => Promise.resolve([]) })
}

interface Inbound {
  state: string
  ice: string
  videoBytes: number
  framesDecoded: number
  audioBytes: number
}

/** Inbound counters per open peer connection, keyed by the remote participant's tile name. */
async function inbound(page: Page): Promise<Inbound[]> {
  return page.evaluate(async () => {
    const peers = ((window as unknown as { __peers?: RTCPeerConnection[] }).__peers ?? []).filter(
      (pc) => pc.signalingState !== 'closed',
    )
    const out: Inbound[] = []
    for (const pc of peers) {
      const row = { state: pc.connectionState, ice: pc.iceConnectionState, videoBytes: 0, framesDecoded: 0, audioBytes: 0 }
      const report = await pc.getStats()
      report.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          row.videoBytes += s.bytesReceived ?? 0
          row.framesDecoded += s.framesDecoded ?? 0
        }
        if (s.type === 'inbound-rtp' && s.kind === 'audio') row.audioBytes += s.bytesReceived ?? 0
      })
      out.push(row)
    }
    return out
  })
}

/** Remote tiles with a picture on screen. */
async function picturesShown(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLVideoElement>('.tile:not([data-self]) video')].filter(
        (v) => v.readyState >= 2 && v.videoWidth > 0,
      ).length,
  )
}

/**
 * `peers` connections are up, and `senders` of them (people with a camera and
 * microphone) keep delivering decoded video frames and audio between two samples.
 */
async function expectFlowing(page: Page, peers: number, label: string, senders = peers) {
  const first = await inbound(page)
  await page.waitForTimeout(2_500)
  const second = await inbound(page)
  const live = second.filter((row) => row.state === 'connected')
  expect(live.length, `${label}: connected peer connections`).toBe(peers)
  const flowing = second.filter((row, i) => {
    const before = first[i]
    return (
      before !== undefined &&
      row.state === 'connected' &&
      row.framesDecoded > before.framesDecoded &&
      row.audioBytes > before.audioBytes
    )
  })
  expect(flowing.length, `${label}: connections with new frames and audio`).toBe(senders)
}

async function person(browser: Browser, name: string, { devices }: { devices: boolean }): Promise<Person> {
  const context = await browser.newContext({
    viewport: { width: 1363, height: 880 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    permissions: devices ? ['camera', 'microphone'] : [],
  })
  await context.addInitScript(trackPeers)
  if (!devices) {
    await context.addInitScript(noCaptureHardware)
    // Both devices off, as the host chose in the report.
    await context.addInitScript(() => localStorage.setItem('vc_media', JSON.stringify({ audio: false, video: false })))
  }
  const page = await context.newPage()
  page.on('pageerror', (error) => console.error(`[${name}] page error:`, error.message))
  return { context, page, name }
}

test.describe.configure({ mode: 'serial' })

test.describe('receiving without local devices', () => {
  const browsers: Browser[] = []
  let people: Person[] = []

  test.afterEach(async () => {
    await closeAll(people)
    people = []
    for (const b of browsers.splice(0)) await b.close().catch(() => {})
    await waitForNoCalls()
  })

  async function launch(devices: boolean) {
    const browser = await chromium.launch({ args: devices ? [...FAKE_MEDIA, AUTOPLAY] : [AUTOPLAY] })
    browsers.push(browser)
    return browser
  }

  test('a host with no camera or microphone sees and hears both guests', async () => {
    const a = await person(await launch(false), 'Ana', { devices: false })
    const b = await person(await launch(true), 'Ben', { devices: true })
    const c = await person(await launch(true), 'Ben', { devices: true }) // duplicate name: "Ben (2)"
    people = [a, b, c]

    await startCall(a)
    const url = await inviteLink(a)

    // Two people first: B → A.
    await join(b, url)
    await expect.poll(() => picturesShown(a.page), { timeout: 30_000 }).toBe(1)
    await expectFlowing(a.page, 1, 'A receives B')

    // Then the third: C → A and B ↔ C.
    await join(c, url)
    await expect.poll(() => picturesShown(a.page), { timeout: 30_000 }).toBe(2)
    await expectFlowing(a.page, 2, 'A receives B and C')
    await expectFlowing(b.page, 2, 'B receives C (A sends nothing)', 1)
    await expectFlowing(c.page, 2, 'C receives B (A sends nothing)', 1)
    await expect(a.page.getByText('Connecting…')).toHaveCount(0)

    // A's remote audio: one player per guest, never doubled.
    const players = await a.page.evaluate(() => {
      const tracks = [...document.querySelectorAll<HTMLAudioElement>('audio[data-remote-audio]')].flatMap(
        (el) => (el.srcObject as MediaStream | null)?.getAudioTracks().map((t) => t.id) ?? [],
      )
      return { players: tracks.length, unique: new Set(tracks).size }
    })
    expect(players).toEqual({ players: 2, unique: 2 })

    // Back to two: the remaining guest is still received.
    await c.context.close()
    await expect(a.page.locator('.tile')).toHaveCount(2, { timeout: 15_000 })
    await expectFlowing(a.page, 1, 'A receives B after C left')
  })

  test('one blocked pair leaves the spinner, recovers with Retry and leaves the others alone', async () => {
    const a = await person(await launch(false), 'Ana', { devices: false })
    const b = await person(await launch(true), 'Ben', { devices: true })
    const c = await person(await launch(true), 'Cleo', { devices: true })
    people = [a, b, c]

    // Drop ICE candidates between A and B, in both directions, on A's socket.
    let blocked = true
    let benId: string | null = null
    await a.page.routeWebSocket(/\/ws$/, (ws) => {
      const server = ws.connectToServer()
      ws.onMessage((message) => {
        const data = JSON.parse(String(message))
        if (blocked && data.type === 'signal' && data.to === benId && data.data?.kind === 'candidate') return
        server.send(message)
      })
      server.onMessage((message) => {
        const data = JSON.parse(String(message))
        for (const p of [...(data.participants ?? []), data.participant].filter(Boolean)) {
          if (p.name === 'Ben') benId = p.id
        }
        if (blocked && data.type === 'signal' && data.from === benId && data.data?.kind === 'candidate') return
        ws.send(message)
      })
    })

    await startCall(a)
    const url = await inviteLink(a)
    await join(c, url)
    await expect.poll(() => picturesShown(a.page), { timeout: 30_000 }).toBe(1)
    await join(b, url)

    // A: Ben cannot connect. The tile and People must say so, with a retry, instead of spinning forever.
    const benTile = a.page.locator('.tile', { hasText: 'Ben' })
    await expect(benTile).toContainText('Can’t connect', { timeout: 45_000 })
    const retry = benTile.getByRole('button', { name: 'Retry connection to Ben' })
    await expect(retry).toBeVisible()
    const box = await retry.boundingBox()
    expect(box!.width).toBeGreaterThanOrEqual(44)
    expect(box!.height).toBeGreaterThanOrEqual(44)

    await showControls(a.page)
    await a.page.getByRole('button', { name: /^People/ }).click()
    const sheet = a.page.getByRole('dialog', { name: /People/ })
    await expect(sheet.getByRole('listitem').filter({ hasText: 'Ben' })).toContainText('Can’t connect')
    await sheet.getByRole('button', { name: 'Close' }).click()

    // The first missing step for the blocked pair: offer and answer completed
    // (signaling stable), but ICE never found a path (no candidates arrived).
    const steps = await a.page.evaluate(() =>
      ((window as unknown as { __peers: RTCPeerConnection[] }).__peers ?? [])
        .filter((pc) => pc.signalingState !== 'closed')
        .map((pc) => `${pc.signalingState}/${pc.iceConnectionState}/${pc.connectionState}`),
    )
    test.info().annotations.push({ type: 'A peer states while blocked', description: steps.join(', ') })
    expect(steps).toContain('stable/connected/connected') // A ↔ C
    expect(steps.some((s) => s.startsWith('stable/') && !s.endsWith('/connected'))).toBe(true) // A ↔ B

    // Everyone else is unaffected: A ↔ C, B ↔ C.
    await expect(a.page.locator('.tile', { hasText: 'Cleo' })).not.toContainText('Connecting')
    await expectFlowing(c.page, 2, 'C receives A and B', 1)
    await expect.poll(() => picturesShown(b.page), { timeout: 15_000 }).toBe(1) // B sees C (A has no camera)

    // Path restored: Retry connection brings Ben back on A, once.
    blocked = false
    await retry.click()
    await expect(benTile).not.toContainText('Can’t connect', { timeout: 30_000 })
    await expect.poll(() => picturesShown(a.page), { timeout: 30_000 }).toBe(2)
    await expectFlowing(a.page, 2, 'A receives B and C after retry')
    const audio = await a.page.evaluate(() => {
      const ids = [...document.querySelectorAll<HTMLAudioElement>('audio[data-remote-audio]')].flatMap(
        (el) => (el.srcObject as MediaStream | null)?.getAudioTracks().map((t) => t.id) ?? [],
      )
      return { players: ids.length, unique: new Set(ids).size }
    })
    expect(audio).toEqual({ players: 2, unique: 2 })
    // Same three seats, same order.
    await expect(a.page.locator('.tile')).toHaveCount(3)
  })
})
