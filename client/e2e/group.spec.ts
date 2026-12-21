// A host starts a call, shares one link, and five guests join by name.
import { expect, test } from '@playwright/test'
import { closeAll, inviteLink, join, newPerson, type Person, showControls, startCall, waitForPeople } from './helpers.ts'

const SHOTS = process.env.SHOTS_DIR

test('host + five guests: layouts 1→6→2, names, People, full call', async ({ browser }) => {
  const people: Person[] = []
  try {
    const host = await newPerson(browser, 'Ann Host')
    people.push(host)
    await startCall(host)
    await expect(host.page.locator('.tile')).toHaveCount(1)
    if (SHOTS) await host.page.screenshot({ path: `${SHOTS}/call-1-waiting.png` })

    const url = await inviteLink(host)
    const names = ['Bob', 'Chandi චන්දි', 'Dev தேவ்', 'Bob', '<b>Eve</b> 👩🏽‍💻']
    for (const [i, name] of names.entries()) {
      const guest = await newPerson(browser, name)
      people.push(guest)
      await join(guest, url)
      await waitForPeople(host.page, i + 2)
      if (SHOTS) {
        await host.page.waitForTimeout(600)
        await showControls(host.page)
        await host.page.screenshot({ path: `${SHOTS}/call-${i + 2}-people.png` })
      }
    }

    // Everyone sees six tiles and five playing remote videos.
    for (const p of people) await waitForPeople(p.page, 6)

    // Duplicate names are numbered; markup is shown as text.
    await expect(host.page.locator('.tile-name', { hasText: 'Bob (2)' })).toHaveCount(1)
    await expect(host.page.locator('.tile-name', { hasText: '<b>Eve</b>' })).toHaveCount(1)
    await expect(host.page.locator('b')).toHaveCount(0)

    // The host badge is on the host's tile for everyone.
    await expect(people[3].page.locator('.tile', { hasText: 'Ann Host' }).locator('.host-badge')).toBeVisible()

    // Exactly one audio element per other person, none for ourselves.
    for (const p of people) {
      await expect(p.page.locator('audio[data-remote-audio]')).toHaveCount(5)
    }

    // People sheet.
    await showControls(host.page)
    await host.page.getByRole('button', { name: /People: 6 in this call/ }).click()
    const sheet = host.page.getByRole('dialog', { name: 'People (6)' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText('(You)')).toHaveCount(1)
    if (SHOTS) await host.page.screenshot({ path: `${SHOTS}/people-sheet.png` })
    await host.page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()

    // A seventh person sees the full message (and never gets a camera prompt).
    const seventh = await newPerson(browser, 'Late')
    people.push(seventh)
    await seventh.page.goto(url)
    await expect(seventh.page.getByRole('heading', { name: 'This call is full' })).toBeVisible()
    await expect(seventh.page.getByText('Up to 6 people can join.')).toBeVisible()
    if (SHOTS) await seventh.page.screenshot({ path: `${SHOTS}/join-full.png` })

    // Guests leave one by one: the call continues, layouts shrink to the pair view.
    for (let i = 5; i >= 2; i--) {
      const guest = people[i]
      await showControls(guest.page)
      await guest.page.getByRole('button', { name: 'Leave call' }).click()
      await guest.page.waitForURL('**/ended**')
      await expect(guest.page.getByRole('heading', { name: 'You left the call' })).toBeVisible()
      await waitForPeople(host.page, i)
    }
    // Two people: full-screen remote plus the floating self-view.
    await expect(host.page.locator('.pip .tile-pip')).toHaveCount(1)
    await expect(host.page.locator('.tile-full')).toHaveCount(1)
    if (SHOTS) {
      await showControls(host.page)
      await host.page.screenshot({ path: `${SHOTS}/call-back-to-2.png` })
    }

    // The link works again now that there is room.
    await seventh.page.getByRole('button', { name: 'Retry' }).click()
    await expect(seventh.page.getByRole('button', { name: 'Join Call' })).toBeVisible()

    // Host ends: asked first, then everyone is told.
    await showControls(host.page)
    await host.page.getByRole('button', { name: 'End call' }).click()
    await expect(host.page.getByRole('alertdialog', { name: 'End call for everyone?' })).toBeVisible()
    if (SHOTS) await host.page.screenshot({ path: `${SHOTS}/end-confirm.png` })
    await host.page.getByRole('button', { name: 'End Call', exact: true }).click()
    await host.page.waitForURL('**/ended**')
    await people[1].page.waitForURL('**/ended**')
    await expect(people[1].page.getByText('The host ended the call for everyone.')).toBeVisible()
  } finally {
    await closeAll(people)
  }
})
