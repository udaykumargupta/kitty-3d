# Kitty 3D — a cute 3D virtual pet cat for Chrome

Kitty 3D is a Chrome extension that lets a small, realistic 3D kitten explore your tabs and live along their bottom edge.
Turn it on and a peach kitten ("Kitty" by default; you can rename it) walks in from the side of the window, sits down and looks at your
cursor. It wanders, grooms, stretches, yawns and naps. It purrs when you stroke it, mews when you click it,
and you can pick it up by the scruff and carry it somewhere else.

It is drawn in real time with WebGL2: one smooth skinned body with soft shell-rendered fur, glossy eyes and
natural lighting, animated with IK-planted feet (no sliding), a cat's walking gait, a flexing spine, and tail,
ears and whiskers that follow through. There are no cartoon outlines and no painted-on features.

Everything is written from scratch for this project: no libraries, no downloaded assets, no network access.

## Install

1. Download or clone this folder.
2. Open `chrome://extensions` in Chrome (version 120 or newer).
3. Switch on **Developer mode** (top right).
4. Click **Load unpacked** and select the `extension` folder inside this project.
5. Pin Kitty 3D from the puzzle-piece menu if you like, then click the kitten icon and flip the big switch,
   or press **Alt+Shift+K**.

The kitten appears on web pages you open or switch to. Tabs that were already open get it too.

## Playing with Kitty

| Do this | Kitty does this |
|---|---|
| Move the cursor around | watches it: the eyes lead and the head follows |
| Stroke the head or back (just move the cursor back and forth, no button) | leans into your "hand", slow-blinks and purrs, may knead |
| Rest the cursor on it | shows off, one trick after another for as long as the cursor stays (over 20 tricks: waves, boxes, jumps, rolls over, plays peekaboo, chases its tail, sneezes and more). Move away and it finishes the trick and settles. If it is walking around the page, it stops, turns to you and performs, then walks on |
| Click it | mews; quick clicks make it trill |
| Press on it and drag | picks it up by the scruff; let go and it drops and lands on its feet. It remembers where you put it |
| Wiggle the cursor near the floor, then stop | crouches, wiggles and pounces |
| Leave it alone for a while | loafs, gets sleepy and curls up for a nap. Come close or click to wake it |
| Press **Alt+Shift+K** | turns the kitten on or off everywhere |

You can change the shortcut at `chrome://extensions/shortcuts`.

## Settings (toolbar popup)

| Setting | What it does |
|---|---|
| On / off | the big switch. "Kitty is here" or "Kitty is off". The toolbar icon is the peach kitten when on, a sleeping grey kitten when off |
| Size | S, M or L |
| Sound | soft mews, trills and a purr, synthesised in the browser. It only plays after you have clicked on the page |
| Roam freely | lets the kitten wander along the bottom of the window on its own |
| Walk all over the page | on by default: the kitten explores the whole page in every direction. Click it to call it home, or drag it: dropped near the bottom it stays home, dropped elsewhere it explores from there. After a few minutes' rest at home it sets off again |
| Cute effects | small floating hearts while purring and a gentle "z z" while asleep |
| Hide on *this site* | keeps the kitten off the site you are on. It is not available on browser pages, where extensions cannot run |
| Advanced: Quality | Auto (default) lowers the detail if frames get slow; High; Low |
| Name | click the name at the top of the popup to rename your kitten |

Settings apply immediately in every tab.

## Privacy

- **No network access.** Kitty 3D never makes a request. All code, shaders and sounds ship inside the extension.
- **No data collection.** There is no analytics, no tracking and no account. Nothing leaves your browser.
- **What is stored:** only your settings and the spot where you last put the kitten, in Chrome's local
  extension storage on your computer. Removing the extension deletes them.
- **Why it asks for access to all sites:** the kitten has to be drawn on the pages you visit. The always-on
  part is a tiny script that reads your settings. The 3D kitten itself is only loaded into a page while
  the kitten is on (and not hidden on that site). It never reads page content.

## Being a good guest on web pages

- The kitten lives in a single `<mochi-kitten>` element with a closed shadow root. It does not touch page
  styles and does not shift the layout.
- Clicks go straight through to the page everywhere except exactly on the kitten.
- It works on pages with a strict Content Security Policy.
- It only runs in the top frame of normal HTML pages. Frames, images, SVG/XML files and plain-text pages are
  left alone.
- It stops drawing while a tab is hidden, slows down while asleep, and does not start in background tabs
  until you look at them.
- If the extension is updated, reloaded or removed, the old kitten cleans up after itself, and you never get two.

("Mochi" was the project's working name; it still appears in folder names and code identifiers.)

## Folder layout

```
extension/                 the extension: "Load unpacked" this folder
  manifest.json            Manifest V3 (name and summary come from _locales/)
  _locales/                store name + summary in 21 languages
  background.js            service worker: injects the kitten, keyboard shortcut, toolbar icon
  shared/settings.js       settings model, list of kitten scripts
  content/boot.js          tiny always-on content script: mounts/unmounts the kitten
  popup/                   toolbar popup (HTML, CSS, JS)
  icons/                   toolbar and store icons (on and off variants)
  engine/                  math, WebGL2 helpers, shaders, renderer
  kitten/                  skeleton, mesh data, model, coat, IK, gait, animator, behaviour packs, sound
  app/                     overlay, interaction, behaviour "brain", effects, app entry
demo/                      standalone dev pages (open from file://)
tools/                     dev tools (Node 22+, built-ins only)
  i18n/                    translation sources for the store name/summary and screenshot captions
store/                     Chrome Web Store kit: listing text, privacy policy, screenshots, promo tiles, promo video
artifacts/                 screenshots and test reports (generated, not committed)
SPEC.md                    the build specification
```

## Development

The tools are Node ES modules that use only Node built-ins: there is nothing to install. Browser tests drive
**Chrome for Testing** through `tools/chrome.mjs` (set `CHROME_PATH` if it is not in a standard location).
Run every command from the project root.

| Command | What it does |
|---|---|
| `node tools/unit-foundation.mjs` | unit tests for the math library and the skeleton |
| `node tools/shell-unit.mjs` | unit tests for the settings model |
| `node tools/bg-unit.mjs` | unit tests for install/update handling in the service worker |
| `node tools/e2e.mjs --mode=shell` | end-to-end tests of the extension shell, with the heavy kitten scripts replaced by a stub |
| `node tools/e2e.mjs --mode=full` | the same against the real kitten, plus click, drag and petting interactions |
| `node tools/e2e.mjs --list` | list the scenarios (`--only=a,b` runs a subset, `--keep` keeps the temporary copy, `--headful` shows the browser) |
| `node tools/make-icons.mjs` | redraw the toolbar icons (SVG → PNG) and a preview sheet in `artifacts/shell/` |
| `node tools/shell-shots.mjs` | screenshots of the popup in light and dark mode |
| `node tools/shots-model.mjs` | model and fur contact sheets |
| `node tools/shots-motion.mjs` | animation filmstrips and the foot-slip report |
| `node tools/shots-app.mjs` | the kitten on a test page in each behaviour |
| `node tools/build-mesh.mjs` | rebuild `extension/kitten/mesh-data.js` from the procedural sculpt |
| `node tools/chrome.mjs shot <file-or-url> <out.png>` | one-off screenshot (`--size=WxH --dpr=2 --wait=ms`) |
| `node tools/chrome.mjs selftest` | checks that the browser driver works on this machine |

Demo pages open straight from disk and accept `?seed=`, `?t=` and `?freeze=1` for reproducible frames:

- `demo/viewer.html`: the model, fur and coats, with an orbit camera and pose presets
- `demo/motion.html`: the gait and posture lab
- `demo/playground.html`: the whole app on a fake article page, with a debug panel

E2E results are written to `artifacts/e2e/summary.json` (pass/fail per scenario), with screenshots in
`artifacts/e2e/<mode>/`.

## Troubleshooting

- **No kitten on a page:** Chrome does not let extensions run on `chrome://` pages, its extension store or
  the new-tab page. On local files, enable "Allow access to file URLs" for Kitty 3D in `chrome://extensions`.
- **No kitten at all:** Kitty 3D needs WebGL2. Check `chrome://gpu` and make sure hardware acceleration is on.
- **No sound:** browsers only allow sound after you interact with a page. Click the kitten once.
