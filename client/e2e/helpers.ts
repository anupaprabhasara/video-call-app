// Helpers for driving several people in isolated browser contexts.
import { type Browser, type BrowserContext, expect, type Page } from '@playwright/test'

export const PASSWORD = 'e2e-test-password-123'
export const API = 'http://localhost:3199'

export interface Person {
  context: BrowserContext
  page: Page
  name: string
}

export interface ContextOptions {
  viewport?: { width: number; height: number }
  colorScheme?: 'light' | 'dark'
  reducedMotion?: 'reduce' | 'no-preference'
}

export async function newPerson(browser: Browser, name: string, options: ContextOptions = {}): Promise<Person> {
  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 390, height: 844 },
    colorScheme: options.colorScheme ?? 'dark',
    reducedMotion: options.reducedMotion ?? 'reduce',
    permissions: ['camera', 'microphone'],
  })
  const page = await context.newPage()
  page.on('pageerror', (error) => console.error(`[${name}] page error:`, error.message))
  return { context, page, name }
}

/** Logs in as host with a name and waits for the call screen. */
export async function startCall(person: Person, password = PASSWORD) {
  const { page } = person
  await page.goto('/')
  await page.getByLabel('Your name').fill(person.name)
  await page.getByLabel('Host password').fill(password)
  await page.getByRole('button', { name: 'Start Call' }).click()
  await page.waitForURL('**/call')
  await expect(page.getByText('Waiting for others')).toBeVisible({ timeout: 20_000 })
}

/** The host's reusable invite link, read from the Invite sheet. */
export async function inviteLink(host: Person): Promise<string> {
  const { page } = host
  await showControls(page)
  // Alone: the waiting card's "Invite up to 5 more people"; later, the header's Invite.
  await page.getByRole('button', { name: /^Invite( up to \d+ more people| 1 more person)?$/ }).first().click()
  const field = page.getByLabel('Invite link')
  await expect(field).toHaveValue(/\/join\//)
  const url = await field.inputValue()
  await page.keyboard.press('Escape')
  return url
}

/** Opens the invite link, enters a name and joins. */
export async function join(person: Person, url: string, { expectCall = true } = {}) {
  const { page } = person
  await page.goto(url)
  await page.getByLabel('Your name').fill(person.name)
  await page.getByRole('button', { name: 'Join Call' }).click()
  if (expectCall) await page.waitForURL('**/call')
}

/** Tiles on screen (the floating self-view counts as a tile). */
export function tiles(page: Page) {
  return page.locator('.tile')
}

/** `count` tiles; `videos` of the others (default: all of them) show playing video. */
export async function waitForPeople(page: Page, count: number, videos = count - 1) {
  await expect(page.locator('.tile')).toHaveCount(count, { timeout: 30_000 })
  // Every other person's video is connected and playing (our own is not counted).
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            [...document.querySelectorAll<HTMLVideoElement>('.tile:not([data-self]) video')].filter(
              (v) => v.readyState >= 2 && v.videoWidth > 0,
            ).length,
        ),
      { timeout: 30_000 },
    )
    .toBeGreaterThanOrEqual(videos)
}

export async function showControls(page: Page) {
  await page.mouse.move(5, 300)
  await page.mouse.move(10, 310)
}

export async function closeAll(people: Person[]) {
  for (const p of people) await p.context.close().catch(() => {})
}

/** Host: End Call (confirming when others are present). */
export async function endCall(host: Person) {
  const { page } = host
  if (!page.url().endsWith('/call')) return
  await showControls(page)
  await page.getByRole('button', { name: 'End call' }).click()
  const confirm = page.getByRole('button', { name: 'End Call', exact: true })
  if (await confirm.isVisible().catch(() => false)) await confirm.click()
  await page.waitForURL('**/ended**')
}

/** Waits until the test server has no calls left (grace periods are 5 s in tests). */
export async function waitForNoCalls() {
  await expect
    .poll(async () => (await (await fetch(`${API}/api/session`)).json()).newCallAvailable, { timeout: 20_000 })
    .toBe(true)
}
