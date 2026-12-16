# Publishing Kitty 3D on the Chrome Web Store

Everything to upload is in this `store/` folder. The steps marked **(you)** need your own Google account, payment or a final click, so only you can do them.

## 1. Developer account (one time) (you)

1. Use your **personal** Google account, not a work account.
2. Turn on 2-Step Verification for that account (the store requires it).
3. Go to https://chrome.google.com/webstore/devconsole and sign in.
4. Accept the developer agreement and pay the one-time **US$5** registration fee.
5. Fill in the publisher name (for example your own name or "Kitty 3D") and verify the contact email.

## 2. Create the item

1. In the dashboard click **New item**.
2. Upload `store/upload/kitty-3d-2.3.0-store.zip`. If you already created the item with an earlier zip, open the item, go to **Package** and upload the 2.3.0 zip in its place.

## 3. Fill in the tabs

Copy the fields from `store/LISTING.md`:

- **Store listing:** description, category, language, the 128 px icon, the five screenshots in order, and the small promo tile (all in `store/images/`).
- **Privacy practices:** single purpose, the three permission justifications, "no remote code", no data collected, and the three certification boxes.
- **Distribution:** Public or Unlisted, all regions, free.

## 4. Submit for review (you)

1. Click **Submit for review**. You can choose to publish automatically once it passes.
2. Reviews usually take from a few days to a couple of weeks. Asking for access to all sites (`<all_urls>`) often means a longer, in-depth review. The justification text in `LISTING.md` explains why Kitty 3D needs it.
3. You'll get an email when it's approved or if they ask for changes.

## After it's published

- Install it from the store page. The store copy is separate from the unpacked copy in `dist/mochi-kitten`, so remove or turn off the unpacked one to avoid two kittens.
- To update later: raise `version` in `manifest.json`, zip the folder the same way and upload it under **Package** in the dashboard, then submit again.
