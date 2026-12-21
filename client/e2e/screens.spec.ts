// Layout and accessibility across screen sizes: phones (320 and 390 wide),
// phone landscape, tablet and desktop, in light and dark. Checks what can be
// measured (no sideways scrolling, tiles inside the screen and not
// overlapping, 44 px touch targets, keyboard access, reduced motion) and saves
// screenshots for review when SHOTS_DIR is set.
import { expect, type Page, test } from '@playwright/test'
import {
  closeAll,
  endCall,
  inviteLink,
  join,
  newPerson,
  type Person,
  showControls,
  startCall,
  waitForNoCalls,
  waitForPeople,
} from './helpers.ts'

const SHOTS = process.env.SHOTS_DIR
const VIEWPORTS = [
  { name: 'phone-320', width: 320, height: 568 },
  { name: 'phone-390', width: 390, height: 844 },
  { name: 'phone-landscape', width: 844, height: 390 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'desktop', width: 1440, height: 900 },
] as const
const THEMES = ['light', 'dark'] as const

let people: Person[] = []
test.beforeEach(async () => {
  await waitForNoCalls()
  people = []
})
test.afterEach(async () => {
  await closeAll(people)
})

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** Nothing wider than the screen, and every visible button big enough to tap. */
async function checkPage(page: Page, label: string) {
  const report = await page.evaluate(() => {
    const small: string[] = []
    for (const el of document.querySelectorAll<HTMLElement>('button, a.button, input:not([type=hidden])')) {
      const box = el.getBoundingClientRect()
      if (box.width === 0 || box.height === 0 || el.closest('[hidden]')) continue
      // Inline text links inside a sentence are exempt (WCAG 2.5.8).
      if (el.classList.contains('link-button')) continue
      if (box.height < 43.5 || box.width < 43.5) small.push(`${el.textContent?.trim() || el.getAttribute('aria-label')} ${Math.round(box.width)}×${Math.round(box.height)}`)
    }
    return { overflow: document.documentElement.scrollWidth - window.innerWidth, small }
  })
  expect(report.overflow, `${label}: no sideways scrolling`).toBeLessThanOrEqual(0)
  expect(report.small, `${label}: touch targets of at least 44 px`).toEqual([])
}

/** Tiles inside the screen and not on top of each other (the floating self-view aside). */
async function checkTiles(page: Page, label: string) {
  const rects = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.tile:not(.tile-pip)')].map((el) => {
      const r = el.getBoundingClientRect()
      return { id: el.dataset.tileId, x: r.x, y: r.y, w: r.width, h: r.height }
    }),
  )
  const { width, height } = page.viewportSize()!
  for (const r of rects) {
    expect(r.x, `${label}: tile inside the screen`).toBeGreaterThanOrEqual(-0.5)
    expect(r.y).toBeGreaterThanOrEqual(-0.5)
    expect(r.x + r.w).toBeLessThanOrEqual(width + 0.5)
    expect(r.y + r.h).toBeLessThanOrEqual(height + 0.5)
    expect(r.w, `${label}: tile has a usable size`).toBeGreaterThan(60)
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i]
      const b = rects[j]
      const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1
      expect(overlap, `${label}: tiles ${a.id} and ${b.id} do not overlap`).toBe(false)
    }
  }
  // Once shown (they slide away on their own during a call), the controls are on screen.
  await showControls(page)
  await expect(page.locator('.call.controls-hidden')).toHaveCount(0)
  const controls = await page.locator('.controls').boundingBox()
  expect(controls, `${label}: controls visible`).not.toBeNull()
  expect(controls!.y + controls!.height).toBeLessThanOrEqual(height + 0.5)
}

test('start and join screens at every size, light and dark', async ({ browser }) => {
  test.setTimeout(240_000)
  const host = await newPerson(browser, 'Host')
  people.push(host)
  await startCall(host)
  const url = await inviteLink(host)

  for (const theme of THEMES) {
    for (const viewport of VIEWPORTS) {
      const person = await newPerson(browser, 'Visitor', { viewport, colorScheme: theme })
      people.push(person)
      const { page } = person
      await page.goto('/')
      await expect(page.getByRole('button', { name: 'Start Call' })).toBeVisible()
      await checkPage(page, `home ${viewport.name} ${theme}`)
      await shot(page, `home-${viewport.name}-${theme}`)

      await page.goto(url)
      await expect(page.getByRole('button', { name: 'Join Call' })).toBeVisible()
      await checkPage(page, `join ${viewport.name} ${theme}`)
      await shot(page, `join-${viewport.name}-${theme}`)
      await person.context.close()
    }
  }
  await endCall(host)
})

test('call layouts for 2, 4 and 6 people at every size', async ({ browser }) => {
  test.setTimeout(240_000)
  const host = await newPerson(browser, 'Host')
  people.push(host)
  await startCall(host)
  const url = await inviteLink(host)
  const names = ['Ama Perera', 'Bea', 'Chamari Jayasinghe-Wickramaratne', 'Dev 👩‍💻', 'தமிழ்']
  let joined = 0
  for (const count of [2, 4, 6]) {
    while (joined < count - 1) {
      const guest = await newPerson(browser, names[joined])
      people.push(guest)
      await join(guest, url)
      joined++
    }
    await waitForPeople(host.page, count)
    for (const viewport of VIEWPORTS) {
      await host.page.setViewportSize(viewport)
      await host.page.waitForTimeout(250)
      await checkTiles(host.page, `${count} people ${viewport.name}`)
      await shot(host.page, `call-${count}-${viewport.name}`)
    }
    await host.page.setViewportSize({ width: 390, height: 844 })
  }
  await endCall(host)
})

test('keyboard: start a call and use the controls without a mouse', async ({ browser, browserName }) => {
  const host = await newPerson(browser, 'Keyboard User', { colorScheme: 'light' })
  people.push(host)
  const { page } = host
  await page.goto('/')
  await page.getByLabel('Your name').focus()
  await page.keyboard.type('Keyboard User')
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Host password')).toBeFocused()
  await page.keyboard.type('e2e-test-password-123')
  await page.keyboard.press('Enter')
  await page.waitForURL('**/call')
  await expect(page.getByText('Waiting for others')).toBeVisible()

  // Tab reaches the controls, and they stay visible while focused. (Safari on a Mac moves
  // between buttons with Option+Tab unless "Press Tab to highlight each item" is on.)
  const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press(tab)
    if (await page.getByRole('switch', { name: 'Microphone' }).evaluate((el) => el === document.activeElement)) break
  }
  await expect(page.getByRole('switch', { name: 'Microphone' })).toBeFocused()
  await page.keyboard.press('Enter')
  // One pattern for both devices: a switch named after the device, checked when on.
  await expect(page.getByRole('switch', { name: 'Microphone' })).toHaveAttribute('aria-checked', 'false')
  await shot(page, 'keyboard-focus')

  // People opens as a dialog, Escape closes it and focus comes back.
  const peopleButton = page.getByRole('button', { name: /People: 1/ })
  await peopleButton.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: /People/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: /People/ })).toBeHidden()
  await expect(peopleButton).toBeFocused()
  await endCall(host)
})

test('reduced motion turns animations off', async ({ browser }) => {
  const person = await newPerson(browser, 'Still', { reducedMotion: 'reduce', colorScheme: 'light' })
  people.push(person)
  await person.page.goto('/')
  const longest = await person.page.evaluate(() => {
    let max = 0
    for (const el of document.querySelectorAll('*')) {
      // Spinners keep turning, slowly: they show that something is in progress.
      if (el.closest('.spinner')) continue
      const style = getComputedStyle(el)
      for (const value of [style.animationDuration, style.transitionDuration]) {
        for (const part of value.split(',')) max = Math.max(max, Number.parseFloat(part) || 0)
      }
    }
    return max
  })
  expect(longest).toBeLessThanOrEqual(0.01)
})
