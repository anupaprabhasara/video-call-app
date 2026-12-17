import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'
import { E2E_API_URL, E2E_PASSWORD } from '../playwright.config.ts'

/** Uncaught errors and console errors (e.g. Content-Security-Policy violations) from any page. */
let pageErrors: string[] = []

// Each person gets their own browser context (separate cookies), like two devices.
async function person(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(`page error: ${error.message}`))
  page.on('console', (message) => {
    // HTTP error statuses (e.g. 409 for a used invite) are expected in some flows.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      pageErrors.push(`console error: ${message.text()}`)
    }
  })
  return { context, page }
}

async function loginAsHost(page: Page) {
  await page.goto('/')
  await page.getByLabel('Password').fill(E2E_PASSWORD)
  await page.getByRole('button', { name: 'Log in' }).click()
  await expect(page.getByRole('heading', { name: 'Invite someone' })).toBeVisible()
}

async function createInviteLink(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Create invite link' }).click()
  return page.getByLabel('Invite link').inputValue()
}

async function joinAsGuest(page: Page, link: string) {
  await page.goto(link)
  await page.getByRole('button', { name: 'Join call' }).click()
}

/** Passes once the other person's video is actually playing frames. */
async function expectRemoteVideo(page: Page) {
  await expect
    .poll(() => page.getByTestId('remote-video').evaluate((v: HTMLVideoElement) => v.videoWidth))
    .toBeGreaterThan(0)
}

let contexts: BrowserContext[] = []

test.afterEach(async () => {
  // Make sure no call is left running for the next test: leave with each person's token.
  for (const context of contexts) {
    const { origins } = await context.storageState()
    const token = origins
      .flatMap((origin) => origin.localStorage)
      .find((item) => item.name === 'vc_session')?.value
    if (token) {
      await context.request
        .post(`${E2E_API_URL}/api/leave`, { headers: { Authorization: `Bearer ${token}` } })
        .catch(() => {})
    }
    await context.close()
  }
  contexts = []
  const errors = pageErrors
  pageErrors = []
  expect(errors, 'no errors or CSP violations in the browser').toEqual([])
})

test('host invites a guest, they see each other, and the host ends the call', async ({
  browser,
}) => {
  const host = await person(browser)
  const guest = await person(browser)
  const stranger = await person(browser)
  contexts = [host.context, guest.context, stranger.context]

  await loginAsHost(host.page)

  // Anyone else visiting the site sees capacity full.
  await stranger.page.goto('/')
  await expect(stranger.page.getByRole('heading', { name: 'Capacity full' })).toBeVisible()

  const link = await createInviteLink(host.page)
  expect(link).toMatch(/\/join\/[\w-]+$/)
  await joinAsGuest(guest.page, link)

  // Video flows both ways.
  await expectRemoteVideo(host.page)
  await expectRemoteVideo(guest.page)

  // The invite link is single-use.
  await stranger.page.goto(link)
  await expect(stranger.page.getByRole('heading', { name: 'Capacity full' })).toBeVisible()

  // Muting shows up on the other side.
  await guest.page.getByRole('button', { name: 'Mute' }).click()
  await expect(host.page.getByTitle('Microphone off')).toBeVisible()
  await guest.page.getByRole('button', { name: 'Unmute' }).click()
  await expect(host.page.getByTitle('Microphone off')).toBeHidden()

  // The host ends the call for both.
  host.page.once('dialog', (dialog) => void dialog.accept())
  await host.page.getByRole('button', { name: 'End call' }).click()
  await expect(host.page.getByRole('heading', { name: 'You left the call' })).toBeVisible()
  await expect(guest.page.getByRole('heading', { name: 'The call has ended' })).toBeVisible()

  // The site is free again.
  await stranger.page.goto('/')
  await expect(stranger.page.getByLabel('Password')).toBeVisible()
})

test('a page refresh rejoins the call', async ({ browser }) => {
  const host = await person(browser)
  const guest = await person(browser)
  contexts = [host.context, guest.context]

  await loginAsHost(host.page)
  await joinAsGuest(guest.page, await createInviteLink(host.page))
  await expectRemoteVideo(host.page)

  await guest.page.reload()
  await expectRemoteVideo(guest.page)
  await expectRemoteVideo(host.page)
})

test('when the guest leaves, the host can invite someone new', async ({ browser }) => {
  const host = await person(browser)
  const guest = await person(browser)
  const second = await person(browser)
  contexts = [host.context, guest.context, second.context]

  await loginAsHost(host.page)
  await joinAsGuest(guest.page, await createInviteLink(host.page))
  await expectRemoteVideo(host.page)

  await guest.page.getByRole('button', { name: 'Leave' }).click()
  await expect(guest.page.getByRole('heading', { name: 'You left the call' })).toBeVisible()

  // Host is back to the invite panel and can invite a new person.
  await joinAsGuest(second.page, await createInviteLink(host.page))
  await expectRemoteVideo(host.page)
  await expectRemoteVideo(second.page)
})

test('a closed tab frees the guest slot after the grace period', async ({ browser }) => {
  const host = await person(browser)
  const guest = await person(browser)
  contexts = [host.context, guest.context]

  await loginAsHost(host.page)
  await joinAsGuest(guest.page, await createInviteLink(host.page))
  await expectRemoteVideo(host.page)

  await guest.page.close()
  await expect(host.page.getByText('Guest lost connection')).toBeVisible()
  // GRACE_SECONDS is 3 in the e2e config.
  await expect(host.page.getByRole('heading', { name: 'Invite someone' })).toBeVisible()
})
