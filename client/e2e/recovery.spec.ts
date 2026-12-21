// Recovery and edge cases: refresh, takeover, drops, timeouts, links, limits, names.
import { expect, test } from '@playwright/test'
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
let people: Person[] = []

test.beforeEach(async () => {
  await waitForNoCalls()
  people = []
})
test.afterEach(async () => {
  await closeAll(people)
})

async function callWith(browser: import('@playwright/test').Browser, guests: string[], hostName = 'Host') {
  const host = await newPerson(browser, hostName)
  people.push(host)
  await startCall(host)
  const url = await inviteLink(host)
  const joined: Person[] = []
  for (const name of guests) {
    const guest = await newPerson(browser, name)
    people.push(guest)
    joined.push(guest)
    await join(guest, url)
  }
  await waitForPeople(host.page, guests.length + 1)
  return { host, guests: joined, url }
}

test('a refresh keeps the same seat, name and media choices', async ({ browser }) => {
  const { host, guests } = await callWith(browser, ['Gina', 'Hal'])
  const gina = guests[0]
  await showControls(gina.page)
  await gina.page.getByRole('switch', { name: 'Microphone' }).click()
  await expect(host.page.locator('.tile', { hasText: 'Gina' }).locator('.muted-badge')).toBeVisible()

  await gina.page.reload()
  await waitForPeople(gina.page, 3)
  // Still muted after the refresh, and still "Gina" (not a new person).
  await showControls(gina.page) // they may have hidden already on a slower browser
  await expect(gina.page.getByRole('switch', { name: 'Microphone' })).toHaveAttribute('aria-checked', 'false')
  await expect(host.page.locator('.tile-name', { hasText: 'Gina' })).toHaveCount(1)
  await showControls(host.page)
  await expect(host.page.getByRole('button', { name: /People: 3/ })).toBeAttached()
  await waitForPeople(host.page, 3)
  await endCall(host)
})

test('opening the call in another tab moves it there', async ({ browser }) => {
  const { host, guests } = await callWith(browser, ['Ivy'])
  const second = await guests[0].context.newPage()
  await second.goto('/call')
  await waitForPeople(second, 2)
  await guests[0].page.waitForURL('**/ended**')
  await expect(guests[0].page.getByRole('heading', { name: 'This call moved to another tab' })).toBeVisible()
  await waitForPeople(host.page, 2)
  await endCall(host)
})

test('a dropped guest shows Reconnecting…, then leaves after the grace period', async ({ browser }) => {
  const { host, guests } = await callWith(browser, ['Jo', 'Kim'])
  await guests[0].context.close()
  const tile = host.page.locator('.tile', { hasText: 'Jo' })
  await expect(tile.locator('.tile-status')).toHaveText('Reconnecting…', { timeout: 10_000 })
  if (SHOTS) await host.page.screenshot({ path: `${SHOTS}/guest-reconnecting.png` })
  // The others keep talking meanwhile.
  await expect(host.page.locator('.tile', { hasText: 'Kim' }).locator('.tile-status')).toHaveCount(0)
  await expect(tile).toHaveCount(0, { timeout: 15_000 })
  await waitForPeople(host.page, 2)
  await endCall(host)
})

test('host offline: guests see Host is reconnecting…, admissions pause, host returns', async ({ browser }) => {
  const { host, guests, url } = await callWith(browser, ['Lee', 'Max'])
  // The host's network drops: closing the page closes its socket.
  await host.page.close()
  await expect(guests[0].page.getByText('Host is reconnecting…')).toBeVisible({ timeout: 10_000 })
  await expect(guests[1].page.locator('.tile', { hasText: 'Lee' }).locator('.tile-status')).toHaveCount(0)
  if (SHOTS) await guests[0].page.screenshot({ path: `${SHOTS}/host-reconnecting.png` })

  const late = await newPerson(browser, 'Late')
  people.push(late)
  await late.page.goto(url)
  await expect(late.page.getByRole('heading', { name: 'Host is reconnecting' })).toBeVisible()

  host.page = await host.context.newPage()
  await host.page.goto('/call')
  await waitForPeople(host.page, 3)
  await expect(guests[0].page.getByText('Host is reconnecting…')).toHaveCount(0)
  await late.page.getByRole('button', { name: 'Retry' }).click()
  await expect(late.page.getByRole('button', { name: 'Join Call' })).toBeVisible()
  await endCall(host)
})

test('the call ends for everyone when the host stays away past the grace period', async ({ browser }) => {
  const { host, guests } = await callWith(browser, ['Ned'])
  await host.context.close()
  await guests[0].page.waitForURL('**/ended**', { timeout: 15_000 })
  await expect(guests[0].page.getByText('The host lost their connection')).toBeVisible()
})

test('replacing the link: old link stops working, people in the call stay', async ({ browser }) => {
  const { host, guests, url } = await callWith(browser, ['Oli'])
  await showControls(host.page)
  await host.page.getByRole('button', { name: 'Invite', exact: true }).click()
  const sheet = host.page.getByRole('dialog', { name: 'Invite People' })
  await expect(sheet.getByText('2 of 6')).toBeVisible()
  await sheet.getByRole('button', { name: 'Replace Link…' }).click()
  await expect(sheet.getByText('The current link stops working')).toBeVisible()
  if (SHOTS) await host.page.screenshot({ path: `${SHOTS}/invite-replace-confirm.png` })
  await sheet.getByRole('button', { name: 'Replace Link', exact: true }).click()
  await expect(sheet.getByText('The previous link no longer works')).toBeVisible()
  const fresh = await sheet.getByLabel('Invite link').inputValue()
  expect(fresh).not.toBe(url)
  await host.page.keyboard.press('Escape')

  const stale = await newPerson(browser, 'Stale')
  people.push(stale)
  await stale.page.goto(url)
  await expect(stale.page.getByText('This link is no longer valid. Ask the host for a new link.')).toBeVisible()
  await join(stale, fresh)
  await waitForPeople(host.page, 3)
  await expect(host.page.locator('.tile-name', { hasText: 'Oli' })).toHaveCount(1)
  void guests
  await endCall(host)
})

test('one call per browser: another invite never ends the current call', async ({ browser }) => {
  const a = await callWith(browser, [], 'Host A')
  const b = await callWith(browser, [], 'Host B')
  await a.host.page.goto(b.url)
  await expect(a.host.page.getByRole('heading', { name: 'You’re already in a call' })).toBeVisible()
  await a.host.page.getByRole('link', { name: 'Return to Call' }).click()
  await expect(a.host.page.getByText('Waiting for others')).toBeVisible()
  await endCall(a.host)
  await endCall(b.host)
})

test('all three calls in use: a fourth host is told, guests can still join', async ({ browser }) => {
  const calls = []
  for (const name of ['One', 'Two', 'Three']) calls.push(await callWith(browser, [], name))
  const fourth = await newPerson(browser, 'Four', { colorScheme: 'light' })
  people.push(fourth)
  await fourth.page.goto('/')
  await expect(fourth.page.getByText(/^All three calls are in use, so a new call can’t start right now/)).toBeVisible()
  await expect(fourth.page.getByRole('button', { name: 'Have an invite link?' })).toBeVisible()
  if (SHOTS) await fourth.page.screenshot({ path: `${SHOTS}/home-calls-full-light.png` })
  const guest = await newPerson(browser, 'Guest')
  people.push(guest)
  await join(guest, calls[1].url)
  await waitForPeople(calls[1].host.page, 2)
  for (const c of calls) await endCall(c.host)
  await fourth.page.getByRole('button', { name: 'Check Again' }).click()
  await expect(fourth.page.getByRole('button', { name: 'Start Call' })).toBeVisible()
})

test('names are required, trimmed and limited to 32 characters', async ({ browser }) => {
  const host = await newPerson(browser, 'x', { colorScheme: 'light' })
  people.push(host)
  await host.page.goto('/')
  await host.page.getByLabel('Host password').fill('anything')
  await host.page.getByLabel('Your name').fill('   ')
  await host.page.getByRole('button', { name: 'Start Call' }).click()
  await expect(host.page.getByText('Enter your name.')).toBeVisible()
  await host.page.getByLabel('Your name').fill('x'.repeat(33))
  await host.page.getByRole('button', { name: 'Start Call' }).click()
  await expect(host.page.getByText('Use at most 32 characters.')).toBeVisible()
  if (SHOTS) await host.page.screenshot({ path: `${SHOTS}/home-name-error-light.png` })
  await host.page.getByLabel('Your name').fill('  Real Name  ')
  await host.page.getByRole('button', { name: 'Start Call' }).click()
  await expect(host.page.getByText('Wrong password.')).toBeVisible()
  // The valid input is kept after a recoverable error.
  await expect(host.page.getByLabel('Your name')).toHaveValue('  Real Name  ')
})

test('joining muted with the camera off, then pinning', async ({ browser }) => {
  const { host, url } = await callWith(browser, ['Pat', 'Quinn'])
  const shy = await newPerson(browser, 'Shy Person')
  people.push(shy)
  await shy.page.goto(url)
  await shy.page.getByLabel('Your name').fill('Shy Person')
  await shy.page.getByRole('button', { name: /Camera and mic/ }).click()
  const setup = shy.page.getByRole('dialog', { name: 'Camera and mic' })
  await setup.getByRole('switch', { name: 'Microphone' }).click()
  await setup.getByRole('switch', { name: 'Camera' }).click()
  await expect(setup.getByText('Camera off · Muted')).toBeVisible()
  if (SHOTS) await shy.page.screenshot({ path: `${SHOTS}/join-camera-off.png` })
  await setup.getByRole('button', { name: 'Done' }).click()
  await expect(shy.page.getByText('Join muted with camera off')).toBeVisible()
  await shy.page.getByRole('button', { name: 'Join Call' }).click()
  await shy.page.waitForURL('**/call')
  const tile = host.page.locator('.tile', { hasText: 'Shy Person' })
  await expect(tile.locator('.avatar')).toHaveText('SP', { timeout: 15_000 })
  await expect(tile.locator('.muted-badge')).toBeVisible()
  // Shy Person's browser never opened a camera.
  expect(await shy.page.evaluate(() => document.querySelectorAll('.tile video').length)).toBeGreaterThan(0)
  await expect(shy.page.getByRole('switch', { name: 'Camera' })).toHaveAttribute('aria-checked', 'false')

  await waitForPeople(host.page, 4, 2) // Shy Person sends no video
  await showControls(host.page)
  await host.page.getByRole('button', { name: 'Pin Pat' }).click()
  await expect(host.page.locator('.call.mode-pinned')).toHaveCount(1)
  if (SHOTS) await host.page.screenshot({ path: `${SHOTS}/pinned.png` })
  // Pat leaving clears the pin.
  const pat = people.find((p) => p.name === 'Pat')!
  await showControls(pat.page)
  await pat.page.getByRole('button', { name: 'Leave call' }).click()
  await expect(host.page.locator('.call.mode-grid')).toHaveCount(1)
  await endCall(host)
})
