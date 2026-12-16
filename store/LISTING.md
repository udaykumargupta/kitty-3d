# Chrome Web Store listing: Kitty 3D 2.3.0

Copy each field into the developer dashboard (https://chrome.google.com/webstore/devconsole).

## Package

- Upload: `store/upload/kitty-3d-2.3.0-store.zip` (manifest at the zip root, version 2.3.0). If the item already exists in the dashboard with an earlier version, upload this zip under **Package** instead.
- The package carries the store **name and summary in 21 languages** (`_locales/`). The store shows the user's own language automatically, and people searching in that language can find it.

## Name and summary (come from the package)

**Name** (48 of 75 characters):
Kitty 3D – Cute Virtual Pet Cat for Your Browser

**Summary** (117 of 132 characters, shown under the name in search results):
A cute, realistic 3D kitten that lives on your web pages. Pet it and it purrs. It naps, plays and chases your cursor.

Translated versions: es, pt_BR, pt_PT, fr, de, it, ru, uk, pl, nl, tr, ja, ko, zh_CN, zh_TW, id, vi, hi, th, ar. The source list is `tools/i18n/strings.py`; regenerate with `python3 tools/i18n/gen.py extension`.

Why this name: the brand comes first. "Kitty 3D" turned up no existing listing, and the "3D" sets it apart from the 2D and pixel cats already on the store ("Kitty for Google Chrome", "Stray Kitty"). It's followed by the words people search for: cute, virtual pet, cat, browser. Each appears once, which keeps it inside Google's keyword-spam rules. The pet's default name inside the extension is "Kitty".

## Store listing tab

**Description:** paste `store/DESCRIPTION.txt` (English). No single keyword appears more than 3 times; Google's rule is under 5.

**Category:** Lifestyle → **Just for Fun** (if it isn't in the list, use **Entertainment**).

**Language:** English (default).

**Graphic assets** (all in `store/images/`):
- Store icon 128×128: `store-icon-128.png`
- Screenshots 1280×800, in this order: `shot-1-hello.png`, `shot-2-pet.png`, `shot-3-nap.png`, `shot-4-hunt.png`, `shot-5-settings.png`
- Small promo tile 440×280: `promo-small-440x280.png`
- Marquee promo tile 1400×560: `promo-marquee-1400x560.png` (used if the store features it on its home page)

**Promo video:** `store/video/kitty-3d-promo.mp4` (36 s, 1280×720, silent). The store only accepts a YouTube link:
1. Upload the MP4 to your own YouTube channel. Visibility can be **Unlisted**, or Public if you want YouTube viewers too.
2. YouTube title: `Kitty 3D – a cute 3D virtual pet cat for your browser`
3. YouTube description: `Kitty 3D puts a tiny, realistic 3D kitten on your web pages. Pet it and it purrs, it naps, plays, pounces and can be carried around. Free Chrome extension, no ads, no tracking.` (add the store link once it's live)
4. Paste the video's link into the **Promo video** field of the Store listing tab.

**Website / support URL:** optional. A simple page under your own name helps with Google search too (see `REACH.md`).

## Privacy practices tab

**Single purpose:**
Shows an animated 3D kitten companion on web pages that the user can pet, click and carry.

**Permission justifications:**
- `storage`: Saves the user's settings (on/off, kitten name, size, sound, strolling, walking all over the page, effects, quality, the kitten's home spot and the list of sites where the kitten is hidden) in local extension storage.
- `scripting`: Injects the kitten's drawing and animation scripts into a tab when the user turns it on, including tabs that were already open, so the kitten appears without reloading the page.
- Host permission `<all_urls>`: The kitten is meant to appear on any web page the user visits. Access is needed only to add the kitten's own canvas to the page. The extension does not read, collect or send page content.

**Remote code:** No. All code is in the package.

**Data usage:** No user data is collected. Leave every data type unchecked.

**Certifications** (tick all three):
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** not required when no data is collected. If the dashboard asks anyway, publish `store/PRIVACY.md` under your own name and paste its link.

## Distribution tab

- Visibility: **Public**.
- Regions: all regions.
- Price: free.

## Localized screenshots (optional, recommended)

Ready-made sets with translated captions are in `store/images/localized/<language>/`. Each set has the same five files, in the same order: `shot-1-hello.png` … `shot-5-settings.png`, all 1280×800.

How to upload:
1. In the **Store listing** tab, pick a language from the language menu at the top.
2. Under **Screenshots**, upload that language's five files in order.
3. Repeat for the other languages. Any language without its own screenshots shows the English set.

Folder → dashboard language:

| Folder | Language | Folder | Language |
|---|---|---|---|
| `es` | Spanish | `ja` | Japanese |
| `pt_BR` | Portuguese (Brazil) | `ko` | Korean |
| `pt_PT` | Portuguese (Portugal) | `zh_CN` | Chinese (China) |
| `fr` | French | `zh_TW` | Chinese (Taiwan) |
| `de` | German | `id` | Indonesian |
| `it` | Italian | `vi` | Vietnamese |
| `ru` | Russian | `hi` | Hindi |
| `uk` | Ukrainian | `th` | Thai |
| `pl` | Polish | `ar` | Arabic |
| `nl` | Dutch | `tr` | Turkish |

If you only have time for some, start with Spanish, Portuguese (Brazil), French, German, Japanese, Russian, Indonesian and Korean.

The captions are translated. The popup in screenshot 5 stays in English, because the extension's own buttons are English-only.
