# Video Call App

Private, peer-to-peer group video calling with WebRTC, on the web and as an Android/iOS app.

- Up to **three calls at the same time**, each with **up to six people** (one host and up to five
  guests): 18 people in all. The server enforces both limits.
- A host logs in with the host password and a display name, which starts a new private call.
  Guests need no account: they open the call's invite link and enter their name.
- Media flows directly between the devices (a mesh). The server only handles login, invites and
  signaling, and holds everything in memory.

The repo holds three independent projects. Each has its own `package.json` and `package-lock.json`,
and none imports from the others, so each can be deployed on its own.

| Folder    | What                                                      | Deployed to |
| --------- | --------------------------------------------------------- | ----------- |
| `client/` | React 19 + Vite 8 frontend (static files)                 | Vercel      |
| `server/` | Node.js 24+ / Express 5 / `ws` API + WebSocket signaling  | Render      |
| `mobile/` | Expo SDK 58 (React Native 0.88) app for Android and iOS   | EAS Build   |

Two files are shared by copy and must stay byte-identical: `protocol.ts` (API and message types,
in all three projects) and `call/callLayout.ts` (the call screen geometry, in `client/` and
`mobile/`). `node scripts/check-shared.mjs` checks them; `--fix` copies the server's (or the
client's) version over the others.

Live deployment: web app at `https://call.anupa.lk`, backend at
`https://video-call-app-mz7v.onrender.com`.

## Features

- **Three private calls, six people each.** A fourth host is told "All three calls are in use. Try
  again shortly." Guests can still join calls that have room.
- **One reusable invite link per call**, valid for 15 minutes, shared with the system share sheet
  or copied. Anyone with the link can join while there is space. The Invite sheet shows how full
  the call is ("3 of 6", "Call full") and when the link expires. "Replace Link…" (after a
  confirmation) makes a new link and stops the old one; nobody in the call is removed.
- **Display names**, required for everyone: 1–32 visible characters, any script (Sinhala, Tamil,
  emoji, …), trimmed and normalized, always shown as plain text. A second "Alex" becomes
  "Alex (2)"; numbers are never reassigned while the call runs. You see yourself as "You", and the
  host has a Host badge.
- **Camera and mic before joining**: a private preview ("Only you can see this") with mic and
  camera choices. Join muted, with the camera off, or audio only. Permission is asked only when
  you press a button, and problems (blocked, no camera, camera busy) are explained with what to
  do. Nothing is sent to anyone before the server admits you.
- **Layouts for 1–6 people** (see [Call layouts](#call-layouts)): two people keep the full-screen
  remote video with a draggable self-view that snaps to the corners; from three people on,
  everyone shares a grid. Pin anyone to the main stage. A green outline plus a bar icon shows who
  is speaking (not color alone).
- **People sheet**: everyone in the call with their mic and camera state, "Joining…" and
  "Reconnecting…" status, and Pin/Unpin.
- **Host controls**: a guest leaving never ends the call. The host's End Call asks "End call for
  everyone?" and ends only that call. A host alone in the call keeps it until they end it.
- Mute, camera on/off (the camera is released when off), front/back camera flip, hang up.
- Controls fade out during a call; tap (or move the mouse, or press a key) to bring them back.
  Double tap a video to switch between filling and fitting.
- **Recovers** from refreshes, app restarts and network drops: a seat is held for 30 seconds,
  everyone reconnects automatically, and others see "Reconnecting…" meanwhile. While the host is
  away, guests see "Host is reconnecting…" and new joins wait.
- **One call at a time per browser or app**: opening another call's link keeps you in the current
  call and explains that you must leave it first. Opening the same call in a second tab moves it
  there ("This call moved to another tab").
- Video quality adapts to the size of the call and to the network, keeping audio first.
- The screen stays on during a call. Light and dark mode, with a "Liquid Glass" look on web and
  mobile. Screen reader labels, keyboard access and reduced motion are supported.

## How it works

```
  Host + up to 5 guests (browsers or apps)             Two more calls like it
        │                                                       │
        │  HTTPS /api  login, invite, join, leave                │
        │  WSS   /ws   signaling, addressed to one person        │
        └──────────────────►  server (Render)  ◄────────────────┘
                     room registry in memory: 3 calls × 6 seats

   Inside one call, every pair of people has its own WebRTC connection:

            A ─────── B          6 people → 15 connections in the call,
            │ ╲     ╱ │                     5 per device
            │   ╲ ╱   │
            │   ╱ ╲   │          (STUN finds a route; TURN relays if none)
            │ ╱     ╲ │
            C ─────── D   …
```

1. **Host starts a call.** `POST /api/login` with the password, a display name and a request ID.
   The server creates a new call (if fewer than three are running) and returns a session token.
   The web app keeps the token in `localStorage`, the mobile app in the keychain/keystore
   (`expo-secure-store`), so a refresh or app restart rejoins the same call.
2. **Opening the call.** The device opens `/ws` and sends the token as its first message (never in
   the URL, which would end up in logs). The server answers with `welcome`: everyone in the call,
   their states, the limits and the ICE servers.
3. **Invite.** `POST /api/invite` returns the call's link `<web app>/join/<token>`. Asking again
   returns the same link until it expires or the host replaces it.
4. **Guests join.** `GET /api/invite/:token` checks the link without taking a seat. `POST /api/join`
   with the name and a request ID takes a seat atomically and returns the guest's session token.
   Others see "Alex is joining…" until Alex's device connects.
5. **Media.** For every pair of people there is one `RTCPeerConnection`. The person with the
   smaller ID makes the offer; the other answers (and gives way if both offer at once). Offers,
   answers and ICE candidates go through the server to exactly one recipient, tagged with both
   sides' connection generations so stale messages from an old tab or app instance are dropped.
6. **Ending.** A guest leaving frees their seat. The host ending the call (or staying away longer
   than the grace period) ends that call for everyone; other calls are not affected.

Rules the server enforces (`server/src/registry.ts` and `server/src/room.ts`):

| Rule | Default |
| ---- | ------- |
| At most this many calls at once | 3 (`MAX_CALLS`) |
| At most this many people per call, host included | 6 (`MAX_PEOPLE_PER_CALL`) |
| Seats are taken atomically: two people racing for the last seat never both get it | — |
| A retried login/join with the same request ID returns the same seat, never a second one | 10 min |
| One call per session: joining another call while in one is refused (`already_in_call`) | — |
| Only the host can create or replace the invite; it expires | 15 min (`INVITE_TTL_MINUTES`) |
| After logging in or joining, a person must open the call in time, or the seat is freed | 120 s (`JOIN_TIMEOUT_SECONDS`) |
| When a connection drops, the seat is held so a refresh or reconnect can resume | 30 s (`GRACE_SECONDS`) |
| While the host is reconnecting, nobody new is admitted (`host_reconnecting`) | — |
| Dead connections (closed laptop lid, lost network) are found by WebSocket ping | every 15 s |
| The host leaving, or not returning within the grace period, ends that call | — |

There is no database. A server restart or deploy forgets every call (see
[Limitations](#limitations-and-trade-offs)).

### Participant states

```
 login/join ──► joining ──(socket authenticates)──► connected ◄──┐
                   │                                    │         │ same device or another tab
     120 s without │                     socket drops   │         │ reconnects within 30 s
     opening call  ▼                                    ▼         │
                 (freed) ◄──── 30 s grace passes ── reconnecting ─┘
```

A guest whose seat is freed sees "You're no longer in this call". When the host's seat is freed,
the call ends for everyone ("The host lost their connection and did not come back in time").

## Call layouts

The geometry is one pure function, `callLayout.ts`, shared by web and mobile. Tiles keep their
identity (keyed by person) as the call grows or shrinks, so videos never restart, and are ordered
by join order.

| People | Phone (portrait) | Wide screens (landscape, tablet, desktop) |
| ------ | ---------------- | ------------------------------------------ |
| 1 | your camera full screen, "Waiting for others" (host: Invite People) | same |
| 2 | the other person full screen, you in a draggable corner | same |
| 3 | one on top, two below | three side by side, or one large beside two stacked (whichever gives bigger tiles) |
| 4 | two rows of two | two rows of two |
| 5 | rows of 2, 2 and 1 (last one centered) | rows of 3 and 2 |
| 6 | three rows of two | two rows of three |
| Pinned | the pinned person large, others in a strip below | strip on the right |

Tiles are never stretched beyond 16:9 or 9:16. The header (People, Invite) and the control bar
leave the tiles alone, and safe areas (notches, home indicator) are respected.

## Media: topology, quality and bandwidth

The call is a **mesh**: each device sends its audio and video separately to every other person.
That needs no media server (the server never sees audio or video), but each device's upload grows
with the number of people. Video is therefore scaled down as calls grow:

| People in the call | Video sent to each person | Upload per device (video + audio) | Download per device |
| ------------------ | ------------------------- | --------------------------------- | ------------------- |
| 2 | up to 720p, 30 fps, 1.5 Mbps | ~1.5 Mbps | ~1.5 Mbps |
| 3–4 | up to 540p, 24 fps, 700 kbps | ~1.5–2.2 Mbps | ~1.5–2.2 Mbps |
| 5–6 | up to 360p, 15 fps, 400 kbps | ~1.7–2.2 Mbps | ~1.7–2.2 Mbps |

On top of that, each connection adapts on its own: when the network estimate falls short or packets
are lost, video to that person steps down (bitrate, then resolution and frame rate); as a last
resort video to that person pauses while audio continues, and it is retried later. Audio always
has priority. Everyone sees a notice when their own video is reduced or paused, and a "Video
paused" label on a person whose video stopped arriving.

Each remote person's audio plays exactly once (a separate hidden player on the web; the call audio
session on phones), so moving tiles around never cuts or doubles sound.

Phones on mobile data in a 6-person call use roughly 1 GB per hour in each direction.

## Project structure

```
server/src/
  index.ts        startup: loads config, refuses to start without HOST_PASSWORD
  config.ts       environment variables → Config (validated, fails loudly)
  app.ts          wires the registry, HTTP API and WebSocket together
  registry.ts     all calls: admission (atomic), sessions, invites, request-ID replays, limits
  room.ts         one call: seats and their states, timers, generations, relaying, closing
  http.ts         Express routes under /api, version check, CORS, security headers
  signaling.ts    WebSocket /ws: origin check, auth, message validation, heartbeat, socket limits
  secrets.ts      random tokens and IDs, digests, constant-time comparison
  rateLimit.ts    in-memory limit on failed login/join attempts
  protocol.ts     shared API + message types and the display-name rules
server/test/      registry unit tests and HTTP/WebSocket tests (node --test)

client/src/
  pages/          HomePage (start a call), JoinPage, CallPage, EndedPage, NotFoundPage
  call/           CallSession (mesh WebRTC + signaling), callLayout, media, usePreview, …
  components/     VideoTile, CornerDraggable, InvitePanel, MediaPreview, NameField, Sheet, …
  api.ts          typed HTTP client; session.ts: token, name and mic/camera choice
client/e2e/       Playwright browser tests (UI, recovery, layouts, real media)

mobile/src/
  app/            Expo Router screens: index (start / paste link), join/[token], call, ended
  call/           CallSession (react-native-webrtc mesh), CallView, callLayout, media, usePreview
  screens/        start and join forms (loaded only where WebRTC is available)
  components/     Glass, Button, VideoTile, CornerDraggable, InvitePanel, Sheet, MediaPreview, …
  config.ts       backend and web app URLs, invite link parsing
  session.ts      token, name and mic/camera choice in expo-secure-store

scripts/check-shared.mjs   checks that the shared files are identical
```

## Run locally

Requires Node.js 24+ (Node runs the server's TypeScript directly, with no build step). Use two
terminals:

```sh
# Terminal 1: backend on http://localhost:3000
cd server
npm install
cp .env.example .env      # then set HOST_PASSWORD
npm run dev               # restarts on file changes
```

```sh
# Terminal 2: frontend on http://localhost:5173
cd client
npm install
npm run dev
```

Open http://localhost:5173. In development Vite proxies `/api` and `/ws` to the backend, so no
`VITE_API_URL` or `CORS_ORIGINS` is needed. Leave `STUN_URLS` empty for localhost and LAN.

To try a group call on one machine, start a call in one browser window and open the invite link
in other browsers or private windows (each person needs separate `localStorage`).

Browsers only allow camera access on `https://` or `localhost`, so opening the dev server from a
phone at `http://192.168.x.x:5173` will not get the camera. Test phones against a deployed
frontend, or put the dev server behind an HTTPS tunnel.

## Testing

Everything runs locally. The tests start their own server with a test password on port 3199 and
never touch the deployed service. **Do not load-test the live service.**

```sh
node scripts/check-shared.mjs                 # shared files identical

cd server
npm run typecheck
npm test                                      # registry + HTTP/WebSocket tests

cd client
npx tsc -b                                    # app, config and e2e type checks
VITE_API_URL=http://localhost:3199 npm run build
npx playwright install chromium               # once
npx playwright test                           # browser tests, ~6 minutes

cd mobile
npm run typecheck && npm run lint && npx expo-doctor
```

What the suites cover:

- **Server** (`server/test/`, 45 tests): names and numbering, atomic admission (4 hosts racing for
  3 calls, guests racing for the last seat), 18 people in 3 calls, isolation between calls,
  request-ID retries, timers (join timeout, grace, host timeout) with fake clocks, generations,
  tab takeover, overlapping reconnects, a burst of sockets, old clients, malformed and oversized
  messages, rate limits, and a server restart.
- **Browser** (`client/e2e/`): a host and five guests through every layout from 1 to 6 and back,
  People, end-call confirmation; refresh, tab takeover, a dropped guest, the host offline and
  returning, the host timing out, replacing the link, one call per browser, all calls in use,
  name rules, joining muted with the camera off, pinning; layouts at 320 and 390 px phones, phone
  landscape, tablet and desktop in light and dark; keyboard use; reduced motion.
  `SHOTS_DIR=/some/folder npx playwright test` also saves screenshots.
- **Receiving and stalled links** (`e2e/receive.spec.ts`): a host with no camera or microphone
  still sees and hears two guests; one pair whose network path is blocked (its ICE candidates
  dropped in the test) ends in "Can't connect" on the tile and in People instead of "Connecting…"
  forever, the other pairs are untouched, and Retry connects it once the path is back.
- **Camera switching** (`e2e/camera.spec.ts`): two simulated cameras (FRONT red, REAR blue,
  injected by the test only) on the sending side; every receiver checks the colour it gets.
  Ten switches with two people, then one switch seen by all five receivers in a six-person call;
  only the front preview is mirrored; one camera open at a time; audio keeps flowing. Also: the
  lens chosen in the preview is kept after joining, camera off and leaving win over a slow switch,
  a peer joining mid-switch gets the new lens, a failed switch stays on (or returns to) the old
  lens or shows the camera as off with Try again, and a reload or reconnect keeps the lens.
- **Self-view and names** (`e2e/pip.spec.ts`): in every corner, with the controls shown and
  hidden, at 320×568, 390×844, 844×390 and 1366×936, the floating self-view never overlaps the
  other person's name or Host badge (short, 32-character and duplicate names, also after 2 → 5 → 2).
- **Real media** (`e2e/media.spec.ts`): every call runs in its own Chromium with its own synthetic
  camera (a solid color per call, with noise so encoding costs as much as a real camera) and
  microphone (a beeping tone at a pitch per call). It checks that everyone sees every other
  person's video in their own call's color, hears only their call's pitch, plays each person's
  audio once, and that video and audio keep arriving; halfway through, one person per call leaves,
  a new one joins and one refreshes. It records bitrate, frame rate, resolution, loss, round-trip
  time, freezes and CPU to `e2e/.results/media-metrics.json`.

  ```sh
  npx playwright test e2e/media.spec.ts                          # 1 call × 6 people, 1 minute
  MEDIA_ROOMS=3 MEDIA_MINUTES=10 npx playwright test e2e/media.spec.ts
  ```

  All 18 browsers run on one computer over loopback, so this measures the app and that computer,
  not real networks. On an 8-core laptop one full call holds 15 fps; three full calls at once
  saturate the CPU (frame rates drop to 6–10 fps) while every check still passes.

Not covered by automated tests: the mobile app on real phones (including switching between real
front and back cameras), TURN relaying, and real-world networks. See the checklist in [Limitations](#limitations-and-trade-offs).

## Deploy

Deploy the backend first: the frontend needs its URL at build time.

### Order for this release (group calls, protocol version 2)

1. **Server.** Deploying it ends any call in progress (state is in memory). The new server
   refuses old clients with a clear code instead of misbehaving (see below).
2. **Web app** right after: a page still open from before gets `upgrade_required` and asks to be
   reloaded.
3. **Mobile app**: build and distribute a new version. Installed older versions cannot start or
   join calls on the new server; their login shows a generic error until they are updated.

### Compatibility with older apps

Requests carry `X-Protocol-Version: 2` (HTTP) and `protocol: 2` (WebSocket `auth`). For anything
else the server answers HTTP 426 `upgrade_required`, or closes the WebSocket with `4002`.
`GET /api/session` still answers old apps (it keeps `hostSlotFree`), so their start screen loads.

### Rollback

Redeploy the previous server and web app commits on Render and Vercel (both keep earlier
deployments: Render → Events → Rollback, Vercel → Deployments → Promote). The rollback also ends
calls in progress. New mobile builds cannot talk to the old server, so keep the old mobile build
available (EAS keeps every build) until the rollback is undone.

### 1. Backend on Render

Render → **New → Web Service** → pick this repository, then set:

| Setting           | Value                |
| ----------------- | -------------------- |
| Root Directory    | `server`             |
| Runtime           | Node                 |
| Build Command     | `npm ci --omit=dev`  |
| Start Command     | `npm start`          |
| Health Check Path | `/api/health`        |
| Instances         | 1 (state is in memory) |

Environment variables (full list under [Configuration](#configuration)):

| Key             | Value                                                              |
| --------------- | ------------------------------------------------------------------ |
| `NODE_VERSION`  | `26` (any 24+ works; Node runs the TypeScript directly, no build)  |
| `HOST_PASSWORD` | a strong password, 12+ characters (the server warns if shorter)    |
| `CORS_ORIGINS`  | every frontend URL, comma-separated, e.g. `https://call.anupa.lk,https://video-call-app.vercel.app` (set after step 2) |
| `TRUST_PROXY`   | `true` (real client IPs for the login limit; cannot be faked)      |
| `STUN_URLS`     | `stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302`       |

Check that `https://<your-service>.onrender.com/api/health` returns `{"ok":true}`. The startup
log shows the limits: `Limits: 3 calls at a time, 6 people per call (host included).`

### 2. Frontend on Vercel

Vercel → **Add New → Project** → import this repository and set **Root Directory** to `client`.
`client/vercel.json` already sets the install/build commands, output folder, page routing and
security headers.

Add the environment variable `VITE_API_URL` = your Render URL, then deploy. The build stops with
an error if it is missing or has a path.

### 3. Custom domain (optional)

The live web app uses `call.anupa.lk`. In Vercel → **Settings → Domains**, add the domain and
create the DNS record Vercel shows (a `CNAME` to Vercel for a subdomain). Then add the domain to
`CORS_ORIGINS` on Render. Keep the `*.vercel.app` URL there too if you still use it.

If you use a different domain, also change the mobile app's `EXPO_PUBLIC_WEB_URL` (see
[Mobile app](#mobile-app-android-and-ios)) and the Android link host in `mobile/app.json`.

### 4. Connect them

Set `CORS_ORIGINS` on Render to your exact frontend URLs (scheme and host only, no path or
trailing slash; the server refuses to start otherwise). If you change `VITE_API_URL` later,
redeploy on Vercel: the value is baked into the build.

### Things to know

- Free Render instances sleep after 15 minutes idle; the first request can take up to a minute
  (the apps wait up to 70 seconds, and a "Starting call…" can be cancelled meanwhile).
- A backend deploy or restart ends every call in progress.
- Without a TURN server, roughly 10–20% of connections on strict networks (some mobile carriers,
  corporate firewalls) may fail. In a group call that can mean one pair of people cannot see each
  other while everyone else can. Set the `TURN_*` variables if you run one, e.g.
  [coturn](https://github.com/coturn/coturn). With TURN, relayed calls cost the TURN server the
  same bandwidth as the devices (up to ~2.2 Mbps each way per relayed person).

### Keep the Render server awake (optional)

The free plan sleeps after 15 minutes without requests. A free cron service can call the
keep-alive endpoint so it stays awake:

- **URL:** `https://video-call-app-mz7v.onrender.com/api/ping` (method `GET`)
- **Schedule:** every 10 minutes (`*/10 * * * *`)
- **Response:** `{"ok":true,"uptimeSeconds":1234,"time":"…"}`. If `uptimeSeconds` keeps resetting,
  the server is still being restarted.

For example, on [cron-job.org](https://cron-job.org): **Create cronjob** → paste the URL → every
10 minutes → save. UptimeRobot (HTTP monitor, 5-minute interval) works the same way.

Render's free plan includes 750 instance hours a month, enough for one service running all
month. A deploy still restarts the server and ends calls in progress.

## Mobile app (Android and iOS)

`mobile/` is the same app for phones: the same screens, layouts and Liquid Glass look, the camera
preview before joining, the draggable self-view, People and Invite sheets, camera flip, mute and
camera toggles, plus haptics and call audio routing (loudspeaker, or a Bluetooth/wired headset
when connected, via `react-native-incall-manager`). Phones and browsers can be in the same call.

It talks to the same backend. The invite links it creates point to the web app
(`https://call.anupa.lk/join/…`), so a guest can join from a browser or from the app: paste the
link (or the bare token) into the start screen, which also offers to paste from the clipboard.

| Setting | Value |
| ------- | ----- |
| App name | Video Call |
| Android package / iOS bundle ID | `lk.anupa.call` |
| URL scheme | `videocall://` (e.g. `videocall://join/<token>`) |
| Android permissions | camera, microphone, audio settings, Bluetooth, wake lock |
| EAS project | owner `anupaprabhasara`, slug `video-call` |

Settings are in `mobile/src/config.ts`. The defaults point at the live deployment; override them
at build time with environment variables (always do so for tests, so nothing reaches the live
service):

| Variable | Default | What |
| -------- | ------- | ---- |
| `EXPO_PUBLIC_API_URL` | `https://video-call-app-mz7v.onrender.com` | backend |
| `EXPO_PUBLIC_WEB_URL` | `https://call.anupa.lk` | web app; invite links point here |

Native apps send no browser `Origin`, so `CORS_ORIGINS` needs no entry for them.

A 6-person call means five video streams to encode and five to decode on the phone. Recent phones
handle this with hardware codecs; older ones may get warm and drain the battery faster.

### Opening invite links in the app (Android)

`mobile/app.json` registers `https://call.anupa.lk/join/…` as an Android App Link
(`autoVerify: true`). Android only opens such links in the app straight away if the website
proves it owns the app, with a `/.well-known/assetlinks.json` file. **That file does not exist
yet**, so links open in the browser (the web app works there). Until it is added, users can turn
it on per device: **Settings → Apps → Video Call → Open by default → Add link**.

To add it, get the SHA-256 certificate fingerprint of the app's signing key
(`npx eas-cli@latest credentials -p android`, or Play Console → App integrity if you publish
there), then create `client/public/.well-known/assetlinks.json`:

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "lk.anupa.call",
      "sha256_cert_fingerprints": ["AA:BB:…"]
    }
  }
]
```

Redeploy the web app and reinstall the Android app so Android verifies the link again.

On iOS, links open in Safari: Universal Links are not set up (that would need
`ios.associatedDomains` in `app.json` and an `apple-app-site-association` file on the website).
Guests can paste the link into the app instead.

### Build the Android APK (EAS, in the cloud)

Needs a free Expo account. No Android Studio is needed.

```sh
cd mobile
npm ci
npx eas-cli@latest login                                    # once
npx eas-cli@latest build -p android --profile preview      # builds an installable .apk
```

The EAS project is already linked (`extra.eas.projectId` in `app.json`). If you fork the repo,
remove `extra.eas` and `owner` from `app.json` and the first build creates a project in your
account. On the first build, accept generating a new Android keystore. EAS keeps the keystore,
so later builds update the installed app. When the build finishes, the CLI prints a link and a
QR code to download the `.apk`. On the phone, allow installing from that source, then open it.

`npm run build:apk` runs the same build but needs `eas-cli` installed globally.

For Google Play use `--profile production`, which builds an `.aab` and raises the version code
automatically (version numbers are kept on EAS: `appVersionSource: remote`).

### iOS

`npx eas-cli@latest build -p ios --profile preview` needs a paid Apple Developer account,
and the iPhone must be registered with `npx eas-cli@latest device:create` first.

### Develop

The app uses native modules (WebRTC), so it does not run in Expo Go: there the start, join and
call screens explain that the installed app is needed. Run it on a device or emulator with a local
native build instead:

```sh
cd mobile
npm install
npx expo run:android    # needs Android Studio (SDK + emulator or a USB device)
npx expo run:ios        # needs macOS with Xcode
```

This generates the `android/` and `ios/` folders (ignored by git; never edit them by hand,
configure native behaviour in `app.json` instead) and starts Metro. Later, `npm start` is enough
until native dependencies change. Add packages with `npx expo install <package>` so versions
match the Expo SDK.

The app talks to the live backend by default. To use a local one, set `EXPO_PUBLIC_API_URL` to
your computer's LAN address, e.g. `EXPO_PUBLIC_API_URL=http://192.168.1.20:3000 npx expo start`.

There is no EAS `development` profile or `expo-dev-client` yet; add both if you want cloud-built
development builds.

## Configuration

### Server (`server/.env` locally, Render environment when deployed)

See [`server/.env.example`](server/.env.example). Invalid values stop the server at startup with
a message naming the variable.

| Variable | Default | What |
| -------- | ------- | ---- |
| `HOST_PASSWORD` | — (required) | host password; the server refuses to start without it or with `change-me` |
| `PORT` | `3000` | HTTP port (Render sets this itself) |
| `CORS_ORIGINS` | empty | comma-separated frontend origins allowed to use the API and WebSocket |
| `TRUST_PROXY` | `false` | `true` behind Render/Caddy (trusts private-network hops only); a hop count or proxy address list also works |
| `STUN_URLS` | empty | comma-separated STUN URLs sent to clients |
| `TURN_URLS` | empty | comma-separated TURN URLs |
| `TURN_USERNAME`, `TURN_CREDENTIAL` | empty | TURN login |
| `MAX_CALLS` | `3` | calls at the same time (1–10) |
| `MAX_PEOPLE_PER_CALL` | `6` | people per call, host included (2–6; a mesh does not scale past 6) |
| `INVITE_TTL_MINUTES` | `15` | how long an invite link works |
| `GRACE_SECONDS` | `30` | how long a seat is held after a connection drops |
| `JOIN_TIMEOUT_SECONDS` | `120` | how long someone has to open the call after starting or joining |

### Web client

| Variable | What |
| -------- | ---- |
| `VITE_API_URL` | backend origin, e.g. `https://video-call-app-mz7v.onrender.com`. Required for `npm run build`, not for `npm run dev`. See [`client/.env.example`](client/.env.example). |

### Mobile app

`EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_WEB_URL`, see [Mobile app](#mobile-app-android-and-ios).

## API reference

All endpoints are under `/api` and return JSON. Requests send `X-Protocol-Version: 2`;
authenticated ones also send `Authorization: Bearer <session token>`. Errors look like
`{"error":"<code>"}`; the codes and types are in `protocol.ts`.

| Method & path | Body | Success | Errors |
| ------------- | ---- | ------- | ------ |
| `GET /api/health` | — | `{"ok":true}` | |
| `GET /api/ping` | — | `{"ok":true,"uptimeSeconds":…,"time":…}` | |
| `GET /api/session` | — (token optional) | `{"role","membership","newCallAvailable","limits"}` (`membership`: call, your ID, name, mic/camera) | |
| `POST /api/login` | `{"password","displayName","requestId","media"}` | `{"token","roomId","participantId","role":"host","name","media","limits"}` | 401 `invalid_password`, 409 `rooms_full`, 409 `already_in_call`, 400 `invalid_name`, 429 |
| `POST /api/invite` | `{"replace":false}` (host token) | `{"token","expiresAt"}` (epoch ms) | 401 `session_expired`, 403 `not_host` |
| `GET /api/invite/:token` | — (token optional) | `{"valid":true,"seatsLeft","limits"}` or `{"valid":false,"reason"}`; `sameRoom` when you are already in that call | |
| `POST /api/join` | `{"token","displayName","requestId","media"}` | like login, `"role":"guest"` | 410 `invalid_invite`, 409 `room_full`, 409 `host_reconnecting`, 409 `already_in_call`, 400 `invalid_name`, 429 |
| `POST /api/leave` | — (token) | 204 | 404 `not_in_call` |

All version-2 endpoints answer 426 `upgrade_required` without the version header.
`requestId` is a random string (16–100 characters) chosen per attempt; repeating a request with the
same ID (after a timeout) returns the same seat. `media` is `{"audio":bool,"video":bool}`.

### WebSocket `/ws`

1. Connect and send, within 10 seconds,
   `{"type":"auth","token","protocol":2,"instance","media"}`. `instance` is random per page load
   or app launch: reconnecting with the same one resumes, a new one (another tab) takes over.
2. The server replies `welcome`: `roomId`, `selfId`, `hostId`, `participants` (ID, name, label,
   role, state, media, generation, join order), `limits`, `iceServers`, `resumed`.
3. Then the server sends `participant-joining`, `participant-ready`, `participant-resumed`,
   `participant-reconnecting`, `participant-media`, `participant-left` (with a reason),
   `room-ended`, `signal` (`from`, `fromGeneration`, `data`) and `error` (`stale_generation`,
   `unknown_recipient`, `bad_request`). Clients send `signal` (`to`, `toGeneration`, `data`: an SDP
   `description`, an ICE `candidate` or a `restart` request) and `media`.

Close codes: `4000` the call ended, `4001` opened in another tab or device, `4002` unsupported
protocol version (update the app), `4003` not in the call (bad token, left, or the seat was
released).

## Security and limits

- Session and invite tokens are 256-bit random values, kept only in the server's memory. They are
  looked up by their SHA-256 digest and compared in constant time. No cookies are used, so the API
  needs no CSRF protection. Session tokens are never put in URLs; invite tokens are, so the web app
  sends no referrer.
- Logs never contain passwords, tokens, invite links, names, SDP or ICE candidates.
- Failed login and join attempts (wrong password, wrong invite) are limited to 10 per IP and 200
  site-wide per 15 minutes (HTTP 429 with `Retry-After`). Full calls, invalid names and successes
  never count, so busy calls cannot lock anyone out.
- Display names are normalized (Unicode NFC, control and invisible characters removed, spaces
  collapsed) and always rendered as text, never as HTML.
- The WebSocket accepts only the configured origins (and clients without an `Origin`), 64 KB per
  message, at most 8 connections that have not authenticated yet, and at most
  `MAX_CALLS × MAX_PEOPLE_PER_CALL + 14` connections in all (32 by default). Every message is
  validated, and signaling is delivered only to the one person it is addressed to, in the same call.
- API responses are `Cache-Control: no-store` with a locked-down Content-Security-Policy. The web
  app sets a strict CSP (network access only to itself and the backend), `no-referrer` and blocks
  framing.
- Media is end-to-end between each pair of devices (WebRTC DTLS-SRTP). A TURN server, if used,
  relays the encrypted media but cannot read it.

## Limitations and trade-offs

- **One server instance.** Calls live in that process's memory. A restart or deploy ends every
  call, and the service cannot be scaled to several instances without shared state (e.g. Redis)
  and sticky WebSocket routing.
- **Mesh media.** Six people is the practical limit: each device sends five copies of its video.
  Weak uplinks (busy Wi-Fi, mobile data) degrade first, which the adaptive quality absorbs by
  lowering and, in the worst case, pausing video to some people while audio continues.
- **Not yet tested on real devices** for this release: Android and iOS phones in group calls
  (battery, heat, hardware codecs), Bluetooth headsets with several people, switching between
  Wi-Fi and mobile data mid-call, calls relayed through TURN, and weak or lossy uplinks. The
  automated media test runs browsers on one computer over loopback.

### Moving to a media server (SFU), if ever needed

A selective forwarding unit (for example LiveKit, mediasoup or Janus) would receive one upload
from each person and forward it to the others, so each device uploads once regardless of call
size, and calls larger than six or simulcast layers become possible. The cost:

- **Infrastructure**: a media server with public UDP ports and real bandwidth (every stream
  passes through it), which does not fit Render's free plan; a VPS or a hosted SFU service, likely
  paid.
- **Privacy**: media is no longer device to device. The SFU decrypts DTLS-SRTP, so it can access
  audio and video unless end-to-end encryption (WebRTC Encoded Transforms / SFrame) is added, and
  whoever runs it becomes part of the trust model.
- **Code**: the mesh code in `CallSession.ts` (web and mobile) would be replaced by the SFU's
  client SDK; the registry, names, invites and screens could stay.

The mesh remains the right choice for three calls of six.

## Troubleshooting

- **"Can't reach the server"** in the app: open the Render logs. A line like
  `CORS: blocked requests from https://….vercel.app` names the exact value to put in
  `CORS_ORIGINS`. The browser console (F12) also logs the failing URL.
- **Vercel build fails with `VITE_API_URL is not set`** (or "without a path"): set it to the
  Render URL only, e.g. `https://video-call-app-mz7v.onrender.com`, and redeploy.
- **Render startup log** lists the allowed frontends (`Frontends allowed (CORS_ORIGINS): …`),
  the call limits, and warns when no STUN/TURN servers are configured.
- **Server says `Cannot start: set HOST_PASSWORD`**: set it in `server/.env` locally or in the
  Render dashboard.
- **"Too many attempts"**: wait 15 minutes, or restart the server to clear the limit.
- **"All three calls are in use"** but nobody seems to be calling: a call ends 30 seconds after its
  host's connection drops, and a started call that was never opened is freed after 2 minutes.
  Wait, or restart the server (which ends every call).
- **"This page is out of date" / "Update needed"**: the web page or app is older than the server.
  Reload the page, or install the new app version.
- **Someone shows "Can't connect"** (after "Connecting…" for about 30 seconds) while others are
  fine: those two devices cannot reach each other directly. The app retries on its own twice, then
  offers Retry on their tile and in People. Check that `STUN_URLS` is set, and add a TURN server
  for strict networks.
- **Camera does not start on a phone in development**: browsers require `https://` (or
  `localhost`) for camera access.
- **Invite links open in the browser instead of the Android app**: see
  [Opening invite links in the app](#opening-invite-links-in-the-app-android).
