// Our floating self-view never covers the other person's name, in any corner,
// for short, long and duplicate names, also after a group call shrinks back to two.
import { expect, type Page, test } from "@playwright/test";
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
} from "./helpers.ts";

const CORNERS = [
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
] as const;

/** Drags the self-view into a corner and waits until it rests there. */
async function dragPip(page: Page, corner: (typeof CORNERS)[number]) {
  const pip = page.locator(".pip");
  // With a mouse, moving onto the call shows the controls and bottom corners move up
  // above them: show them first and let the self-view settle before grabbing it.
  await showControls(page);
  await expect(page.locator(".controls-hidden")).toHaveCount(0);
  const box = (await pip.boundingBox())!;
  const size = page.viewportSize()!;
  const x = corner.endsWith("right") ? size.width - 30 : 30;
  const y = corner.startsWith("bottom") ? size.height - 30 : 30;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.up();
  await expect(pip).toHaveClass(new RegExp(`pip-${corner}`));
}

/** Pixels of overlap between the self-view and each visible part of the other person's caption. */
function overlap(page: Page) {
  return page.evaluate(() => {
    const pip = document.querySelector(".pip")!.getBoundingClientRect();
    const parts = [
      ...document.querySelectorAll(
        ".tile-full:not([data-self]) .tile-label > *",
      ),
    ];
    return parts
      .map((el) => {
        const r = el.getBoundingClientRect();
        const w = Math.min(r.right, pip.right) - Math.max(r.left, pip.left);
        const h = Math.min(r.bottom, pip.bottom) - Math.max(r.top, pip.top);
        return {
          part: el.className,
          text: el.textContent,
          area: w > 0 && h > 0 ? Math.round(w * h) : 0,
        };
      })
      .filter((p) => p.area > 0);
  });
}

/** In every corner, with the controls shown and hidden, the caption stays clear. */
async function expectCaptionClear(person: Person, label: string) {
  const { page } = person;
  for (const corner of CORNERS) {
    await dragPip(page, corner);
    await showControls(page);
    await expect(
      page.locator(".tile-full:not([data-self]) .tile-name"),
    ).toBeVisible();
    expect(await overlap(page), `${label}, ${corner}, controls shown`).toEqual(
      [],
    );
    // A tap on the picture hides the controls (as they would after a few seconds).
    const size = page.viewportSize()!;
    await page.mouse.click(size.width / 2, size.height / 2);
    await expect(page.locator(".controls-hidden")).toHaveCount(1);
    expect(await overlap(page), `${label}, ${corner}, controls hidden`).toEqual(
      [],
    );
  }
}

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 1366, height: 936 },
]) {
  test(`self-view never covers the other name at ${viewport.width}×${viewport.height}`, async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const host = await newPerson(browser, "Al", { viewport });
    const long = await newPerson(browser, "Bartholomew Featherstonehaugh-Ng", {
      viewport,
    });
    const people = [host, long];
    try {
      await startCall(host);
      const url = await inviteLink(host);
      await join(long, url);
      await waitForPeople(host.page, 2);
      await waitForPeople(long.page, 2);

      // The guest sees a short name with a Host badge; the host sees a 32-character name.
      await expectCaptionClear(long, "guest sees host");
      await expectCaptionClear(host, "host sees long name");

      // Once, at phone size: the rest of the group comes and goes, and a second Al joins.
      if (viewport.width === 390) {
        // Grow to five (two more called Ben), then back to two: the caption is still clear.
        const extras = [
          await newPerson(browser, "Ben", { viewport }),
          await newPerson(browser, "Ben", { viewport }),
        ];
        extras.push(await newPerson(browser, "Cy", { viewport }));
        people.push(...extras);
        for (const p of extras) await join(p, url);
        await waitForPeople(host.page, 5);
        for (const p of extras) {
          await showControls(p.page);
          await p.page.getByRole("button", { name: "Leave call" }).click();
          await p.page.waitForURL("**/ended**");
        }
        await waitForPeople(host.page, 2);
        await expectCaptionClear(host, "host after 2 → 5 → 2");
        await expectCaptionClear(long, "guest after 2 → 5 → 2");

        // A duplicate name: a guest also called Al, labelled apart from the host.
        await showControls(long.page);
        await long.page.getByRole("button", { name: "Leave call" }).click();
        const twin = await newPerson(browser, "Al", { viewport });
        people.push(twin);
        await join(twin, url);
        await waitForPeople(host.page, 2);
        await waitForPeople(twin.page, 2);
        await expectCaptionClear(host, "host sees the other Al");
        await expectCaptionClear(twin, "second Al sees host Al");
      }

      await endCall(host);
    } finally {
      await closeAll(people);
      await waitForNoCalls();
    }
  });
}
