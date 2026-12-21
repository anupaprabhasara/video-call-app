// Front ↔ back camera switching, checked at every receiver.
//
// The sender gets a phone-like pair of synthetic cameras (test only, injected
// into the page): FRONT is red with the word FRONT, REAR is blue with the word
// REAR, both with a moving bar. Like most phones, only one camera can be open
// at a time. getUserMedia honours facingMode and deviceId, and the test can
// slow a camera down, make one side fail, or make every camera fail.
//
// Each receiver samples the sender's tile from the video it actually decodes,
// so a changed icon, a new track ID or the sender's own preview cannot pass
// the test by themselves. This is simulated input: the real lenses of a
// dual-camera phone still need checking by hand (see the README).
import { type Browser, type BrowserContext, chromium, expect, type Page, test } from '@playwright/test'
import { closeAll, inviteLink, join, type Person, showControls, startCall, waitForNoCalls } from './helpers.ts'

const SHOTS = process.env.SHOTS_DIR
const FAKE_MEDIA = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']

type Controls = { delay?: number; failFacing?: 'user' | 'environment' | null; failAll?: boolean; reportFacing?: boolean }

/** Runs in the page: two cameras, one at a time, plus the real (fake) microphone. */
function twoCameras() {
  const w = window as unknown as {
    __camera: { delay: number; failFacing: string | null; failAll: boolean; reportFacing: boolean; opened: number }
    __liveCameras: () => number
  }
  w.__camera = { delay: 0, failFacing: null, failAll: false, reportFacing: true, opened: 0 }
  const cams = [
    { deviceId: 'cam-front', facing: 'user', color: '#dc2828', text: 'FRONT', label: 'Front Camera' },
    { deviceId: 'cam-rear', facing: 'environment', color: '#2840dc', text: 'REAR', label: 'Back Camera' },
  ]
  const live = new Set<MediaStreamTrack>()
  w.__liveCameras = () => [...live].filter((t) => t.readyState === 'live').length
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)

  function open(cam: (typeof cams)[number]) {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const g = canvas.getContext('2d')!
    let n = 0
    const draw = () => {
      g.fillStyle = cam.color
      g.fillRect(0, 0, 640, 360)
      g.fillStyle = '#fff'
      g.font = 'bold 110px sans-serif'
      g.fillText(cam.text, 40, 200)
      g.fillRect((n++ * 12) % 600, 300, 40, 40)
    }
    draw()
    const timer = setInterval(draw, 66)
    const track = canvas.captureStream(15).getVideoTracks()[0]
    const settings = track.getSettings.bind(track)
    track.getSettings = () => ({
      ...settings(),
      deviceId: cam.deviceId,
      ...(w.__camera.reportFacing ? { facingMode: cam.facing } : {}),
    })
    const stop = track.stop.bind(track)
    track.stop = () => {
      clearInterval(timer)
      live.delete(track)
      stop()
    }
    live.add(track)
    w.__camera.opened++
    return track
  }

  const fail = (name: string) => Promise.reject(new DOMException(name, name))
  navigator.mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
    const tracks: MediaStreamTrack[] = []
    if (constraints?.video) {
      const v = (typeof constraints.video === 'object' ? constraints.video : {}) as MediaTrackConstraints & {
        deviceId?: { exact?: string }
        facingMode?: string | { exact?: string; ideal?: string }
      }
      if (w.__camera.delay) await new Promise((r) => setTimeout(r, w.__camera.delay))
      if (w.__liveCameras() > 0) return fail('NotReadableError') // one camera at a time
      if (w.__camera.failAll) return fail('NotReadableError')
      const fm = v.facingMode
      const exactId = typeof v.deviceId === 'object' ? v.deviceId.exact : undefined
      const exactFacing = typeof fm === 'object' ? fm.exact : undefined
      const idealFacing = typeof fm === 'string' ? fm : fm?.ideal
      let cam = cams[0]
      if (exactId) cam = cams.find((c) => c.deviceId === exactId)!
      else if (exactFacing) cam = cams.find((c) => c.facing === exactFacing)!
      else if (idealFacing) cam = cams.find((c) => c.facing === idealFacing) ?? cams[0]
      if (!cam) return fail('OverconstrainedError')
      if (w.__camera.failFacing === cam.facing) return fail('NotReadableError')
      tracks.push(open(cam))
    }
    if (constraints?.audio) tracks.push(...(await original({ audio: constraints.audio })).getAudioTracks())
    return new MediaStream(tracks)
  }
  navigator.mediaDevices.enumerateDevices = async () =>
    [
      ...cams.map((c) => ({ kind: 'videoinput', deviceId: c.deviceId, label: c.label, groupId: c.deviceId })),
      { kind: 'audioinput', deviceId: 'mic', label: 'Microphone', groupId: 'mic' },
    ] as MediaDeviceInfo[]
}

async function set(page: Page, controls: Controls) {
  await page.evaluate((c) => Object.assign((window as unknown as { __camera: object }).__camera, c), controls)
}

const liveCameras = (page: Page) => page.evaluate(() => (window as unknown as { __liveCameras: () => number }).__liveCameras())

/** 'FRONT' (red) or 'REAR' (blue), from the frames this receiver decodes for `name`; null without a picture. */
async function seen(page: Page, name: string): Promise<'FRONT' | 'REAR' | null> {
  return page.evaluate((who) => {
    const tile = [...document.querySelectorAll<HTMLElement>('.tile:not([data-self])')].find((t) =>
      t.querySelector('.tile-name')?.textContent?.startsWith(who),
    )
    const video = tile?.querySelector('video')
    if (!video || video.videoWidth === 0 || tile?.querySelector('.tile-video[hidden]')) return null
    const canvas = document.createElement('canvas')
    canvas.width = 32
    canvas.height = 18
    const g = canvas.getContext('2d', { willReadFrequently: true })!
    g.drawImage(video, 0, 0, 32, 18)
    const { data } = g.getImageData(0, 0, 32, 18)
    let r = 0
    let b = 0
    for (let i = 0; i < data.length; i += 4) {
      r += data[i]
      b += data[i + 2]
    }
    return r > b * 1.5 ? 'FRONT' : b > r * 1.5 ? 'REAR' : null
  }, name)
}

/** Our own preview is mirrored for the front camera only. */
const selfMirrored = (page: Page) =>
  page.evaluate(() => document.querySelector('.tile[data-self] video')?.classList.contains('mirrored') ?? null)

async function inboundAudioBytes(page: Page): Promise<number> {
  return page.evaluate(async () => {
    let total = 0
    for (const pc of (window as unknown as { __peers?: RTCPeerConnection[] }).__peers ?? []) {
      if (pc.connectionState !== 'connected') continue
      ;(await pc.getStats()).forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'audio') total += s.bytesReceived ?? 0
      })
    }
    return total
  })
}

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

async function person(browser: Browser, name: string, { cameras = false } = {}): Promise<Person> {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    permissions: ['camera', 'microphone'],
  })
  await context.addInitScript(trackPeers)
  if (cameras) await context.addInitScript(twoCameras)
  const page = await context.newPage()
  page.on('pageerror', (error) => console.error(`[${name}] page error:`, error.message))
  return { context, page, name }
}

/** Taps Switch camera and waits until the switch has finished. */
async function flip(page: Page) {
  await showControls(page)
  const button = page.getByRole('button', { name: 'Switch camera' })
  await button.click()
  await expect(button).not.toHaveAttribute('aria-busy', 'true', { timeout: 10_000 })
}

async function expectAllSee(receivers: Person[], sender: string, lens: 'FRONT' | 'REAR') {
  for (const r of receivers) {
    await expect.poll(() => seen(r.page, sender), { timeout: 15_000, message: `${r.name} sees ${sender}'s ${lens}` }).toBe(lens)
  }
}

test.describe.configure({ mode: 'serial' })

let browser: Browser
let people: Person[] = []
test.beforeAll(async () => {
  browser = await chromium.launch({ args: FAKE_MEDIA })
})
test.afterAll(async () => {
  await browser.close()
})
test.afterEach(async () => {
  await closeAll(people)
  people = []
  await waitForNoCalls()
})

test('host switches front ↔ rear ten times; every receiver, two then six people, sees the chosen lens', async () => {
  test.setTimeout(240_000)
  const sam = await person(browser, 'Sam', { cameras: true })
  const r1 = await person(browser, 'Rae')
  people = [sam, r1]
  await startCall(sam)
  const url = await inviteLink(sam)
  await join(r1, url)
  await expectAllSee([r1], 'Sam', 'FRONT')
  expect(await selfMirrored(sam.page)).toBe(true)

  // Ten switches with two people; the microphone muted halfway. Audio keeps flowing until then.
  let lens: 'FRONT' | 'REAR' = 'FRONT'
  for (let i = 1; i <= 10; i++) {
    const audioBefore = await inboundAudioBytes(r1.page)
    if (i === 6) {
      await showControls(sam.page)
      await sam.page.getByRole('switch', { name: 'Microphone' }).click()
      await expect(sam.page.getByRole('switch', { name: 'Microphone' })).toHaveAttribute('aria-checked', 'false')
    }
    await flip(sam.page)
    lens = lens === 'FRONT' ? 'REAR' : 'FRONT'
    await expectAllSee([r1], 'Sam', lens)
    expect(await selfMirrored(sam.page), `switch ${i}: mirrored only for the front camera`).toBe(lens === 'FRONT')
    expect(await liveCameras(sam.page), `switch ${i}: one camera open`).toBe(1)
    // The microphone is untouched by switching: still muted after 6, still sending before.
    await expect(sam.page.getByRole('switch', { name: 'Microphone' })).toHaveAttribute('aria-checked', i >= 6 ? 'false' : 'true')
    if (i < 6) await expect.poll(() => inboundAudioBytes(r1.page)).toBeGreaterThan(audioBefore)
  }
  // Remote video is never mirrored (rear-camera text reads correctly).
  expect(await r1.page.locator('.tile:not([data-self]) video.mirrored').count()).toBe(0)

  // Six people: all five receivers get the new lens.
  const more: Person[] = []
  for (const name of ['Bo', 'Cy', 'Di', 'Ed']) {
    const p = await person(browser, name)
    people.push(p)
    more.push(p)
    await join(p, url)
  }
  const receivers = [r1, ...more]
  await expect(sam.page.locator('.tile')).toHaveCount(6, { timeout: 30_000 })
  await expectAllSee(receivers, 'Sam', lens)
  await flip(sam.page)
  lens = lens === 'FRONT' ? 'REAR' : 'FRONT'
  await expectAllSee(receivers, 'Sam', lens)
  if (SHOTS) {
    await sam.page.screenshot({ path: `${SHOTS}/camera-six-sender-${lens}.png` })
    await r1.page.screenshot({ path: `${SHOTS}/camera-six-receiver-${lens}.png` })
  }

  // A rapid double tap switches once, never twice and never two cameras at once.
  const opened = await sam.page.evaluate(() => (window as unknown as { __camera: { opened: number } }).__camera.opened)
  await showControls(sam.page)
  await sam.page.getByRole('button', { name: 'Switch camera' }).evaluate((button: HTMLButtonElement) => {
    button.click()
    button.click()
  })
  await expect(sam.page.getByRole('button', { name: 'Switch camera' })).not.toHaveAttribute('aria-busy', 'true')
  lens = lens === 'FRONT' ? 'REAR' : 'FRONT'
  await expectAllSee(receivers, 'Sam', lens)
  expect(await sam.page.evaluate(() => (window as unknown as { __camera: { opened: number } }).__camera.opened)).toBe(opened + 1)
  expect(await liveCameras(sam.page)).toBe(1)
})

test('guest: lens chosen in the preview is kept; camera-off and leaving win over a switch; failures recover', async () => {
  test.setTimeout(240_000)
  const host = await person(browser, 'Hana')
  const sam = await person(browser, 'Sam', { cameras: true })
  people = [host, sam]
  await startCall(host)
  const url = await inviteLink(host)

  // Preview on the join screen, switch to REAR there, then join: the call starts on REAR.
  await sam.page.goto(url)
  await sam.page.getByLabel('Your name').fill('Sam')
  await sam.page.getByRole('button', { name: /Camera and mic/ }).click()
  const setup = sam.page.getByRole('dialog', { name: 'Camera and mic' })
  const startPreview = setup.getByRole('button', { name: /Preview camera and microphone|Stop preview/ })
  if ((await startPreview.getAttribute('aria-label')) !== 'Stop preview') await startPreview.click()
  await expect(setup.getByRole('button', { name: 'Switch camera' })).toBeEnabled()
  await setup.getByRole('button', { name: 'Switch camera' }).click()
  await expect(setup.locator('video')).not.toHaveClass(/mirrored/)
  await setup.getByRole('button', { name: 'Done' }).click()
  await sam.page.getByRole('button', { name: 'Join Call' }).click()
  await sam.page.waitForURL('**/call')
  await expectAllSee([host], 'Sam', 'REAR')
  expect(await liveCameras(sam.page)).toBe(1)

  // A peer arriving during a slow switch still gets the new lens.
  await set(sam.page, { delay: 1_500 })
  await showControls(sam.page)
  await sam.page.getByRole('button', { name: 'Switch camera' }).click()
  await expect(sam.page.getByText('Switching camera…')).toBeVisible()
  const jo = await person(browser, 'Jo')
  people.push(jo)
  await join(jo, url)
  await expectAllSee([host, jo], 'Sam', 'FRONT')

  // Camera off during a slow switch: off wins, no camera stays open.
  await showControls(sam.page)
  await sam.page.getByRole('button', { name: 'Switch camera' }).click()
  await sam.page.getByRole('switch', { name: 'Camera' }).click()
  await sam.page.waitForTimeout(2_000)
  await expect(sam.page.getByRole('switch', { name: 'Camera' })).toHaveAttribute('aria-checked', 'false')
  expect(await liveCameras(sam.page)).toBe(0)
  await expect.poll(() => seen(host.page, 'Sam')).toBe(null)
  // Turning it back on reopens the last working lens (FRONT); nothing turned it on by itself.
  await set(sam.page, { delay: 0 })
  await showControls(sam.page)
  await sam.page.getByRole('switch', { name: 'Camera' }).click()
  await expectAllSee([host, jo], 'Sam', 'FRONT')

  // The other camera fails: back on the previous lens, and Sam is told.
  await set(sam.page, { failFacing: 'environment' })
  await flip(sam.page)
  await expect(sam.page.getByText('Couldn’t switch camera')).toBeVisible()
  await expectAllSee([host, jo], 'Sam', 'FRONT')
  expect(await liveCameras(sam.page)).toBe(1)

  // Every camera fails: an honest camera-off state with Try again; audio carries on.
  await set(sam.page, { failFacing: null, failAll: true })
  const audioBefore = await inboundAudioBytes(host.page)
  await flip(sam.page)
  await expect(sam.page.getByRole('switch', { name: 'Camera' })).toHaveAttribute('aria-checked', 'false')
  await expect(sam.page.getByRole('alert')).toContainText('camera could not start')
  await expect.poll(() => inboundAudioBytes(host.page)).toBeGreaterThan(audioBefore)
  await set(sam.page, { failAll: false })
  await sam.page.getByRole('button', { name: 'Try again' }).click()
  await expectAllSee([host, jo], 'Sam', 'FRONT')

  // A browser that does not report which side a camera faces still alternates.
  await set(sam.page, { reportFacing: false })
  await flip(sam.page)
  await expectAllSee([host, jo], 'Sam', 'REAR')
  await flip(sam.page)
  await expectAllSee([host, jo], 'Sam', 'FRONT')
  await set(sam.page, { reportFacing: true })

  // After a dropped network and reconnect, switching still reaches everyone.
  await sam.context.setOffline(true)
  await sam.page.waitForTimeout(2_000)
  await sam.context.setOffline(false)
  await expect(sam.page.getByText('Connection lost. Reconnecting…')).toHaveCount(0, { timeout: 30_000 })
  await flip(sam.page)
  await expectAllSee([host, jo], 'Sam', 'REAR')

  // A refresh keeps the chosen lens.
  await sam.page.reload()
  await expectAllSee([host, jo], 'Sam', 'REAR')

  // Leaving during a slow switch: nothing is left open.
  await set(sam.page, { delay: 1_500 })
  await showControls(sam.page)
  await sam.page.getByRole('button', { name: 'Switch camera' }).click()
  await sam.page.getByRole('button', { name: 'Leave call' }).click()
  await sam.page.waitForURL('**/ended**')
  await sam.page.waitForTimeout(2_000)
  expect(await liveCameras(sam.page)).toBe(0)
})
