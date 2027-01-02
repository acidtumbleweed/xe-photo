# xe-photo

A photo editor for your desktop, built on [phpxe-desktop](https://github.com/acidtumbleweed/phpxe-desktop).
Plug in your camera's memory card: its photos show up, grouped by day. Import them into your library and edit
them with a handful of sliders. Edits never touch the file: they're saved as settings and applied whenever the
photo is shown or exported.

![Editing a RAW photo: the Vivid template, then a little more contrast](docs/screenshots/edit.jpg)

| | |
|---|---|
| ![A card's photos, grouped by day](docs/screenshots/card.png) | ![The Nighttime template](docs/screenshots/template.jpg) |
| ![100%, developed from the full RAW file](docs/screenshots/zoom.jpg) | |

<sub>The photos are NASA's (ISS030-E-122639 and ISS042-E-297200, from the International Space Station), in the public
domain.</sub>

This is the foundation. What it does now:

- **Cards**: any mounted disk with a `DCIM` folder (under `/media/$USER`, `/run/media/$USER` or `/media`) is listed
  as a card as soon as you plug it in, and you can eject it from the sidebar.
- **Library**: Import copies photos to `~/Pictures/xe-photo/<year>/<year-month-day>/`, keeping the file's time.
  Photos already there are skipped. You can change the folder, and add other folders to browse.
- **Browsing**: thumbnails come from the preview the camera stored in the file, so a full card lists quickly.
  The thumbnails are cached, and EXIF orientation is respected. Filter by RAW or not imported, and change the tile size.
- **Editing** (JPEG, PNG, WebP and RAW), with a live histogram. The panel's groups fold open and shut (a dot marks
  a changed group, ↺ resets it; which are open is remembered). The pixels are developed in a worker, and only the
  steps after the slider you move are redone, so the sliders and the view never wait.
  - **Templates**: B/W, Sepia, Vivid, Portrait, Sport, Environment, Indoor, Sunset, City, Rainy day, Nighttime, and
    your own (**Save these settings as a template…**). **Amount** applies one from 0 to 100%, moving each setting
    from its default toward the template's value; your own sliders add to it. A photo keeps a copy of the
    template it was edited with, so changing or deleting a template never changes it.
  - **Light**: Exposure (±5 EV), Brightness, Contrast, Highlights, Shadows, Whites, Blacks.
  - **Colour**: white balance As shot / Auto / **Pick neutral** (`I`, then click something white or grey),
    Temperature, Tint, Vibrance, Saturation, Toning (with its Hue: sepia, cyanotype…).
  - **Detail**: Clarity, Sharpening (with Radius and Masking, so skies and skin stay smooth), Noise reduction and
    Colour noise.
  - **Lens**: **Aperture**: open it up to f/0.95 and what's away from the focus point (**Set focus point**, `F`)
    blurs as a wider lens would, from what the photo was shot at (EXIF). The first time it blurs, it asks you to click
    what should stay sharp; a ring shows what does, and In focus sets how much. It can't sharpen what the camera left
    out of focus.
    Vignette (darker or lighter corners) with Midpoint and Feather; Grain.
  - **Zoom**: scroll to zoom around the pointer, or pick Fit, 25–400% in the toolbar (− and + beside it, `+`/`-`,
    `0` = fit, `1` = 100%, `Z` or a double-click = fit ↔ 100%). Click and drag to move around a zoomed photo.
    Zoomed parts are developed from the full-size file.
  - Hold **Before** (or `\`) to see the original, and double-click a slider to reset it. ← → move through the
    photos, and Esc goes back. Edits save themselves.
- **Export**: a full-size JPEG through the same pipeline as the preview, keeping the camera's EXIF (set upright).
- **Batch…** (the toolbar): import or export many photos at once. Pick what (all, not imported yet, edited, RAW, JPEG),
  exact copies or new JPEGs at a quality and size (a percentage), with or without their edits; exports go to a
  folder you choose. New JPEGs are developed through the same pipeline as the editor, then written as new files
  (`<name>.jpg`, `-2`… beside another file): imports into the library's date folders, exports into the folder.
- **AI**, through [xe-agent](https://github.com/acidtumbleweed/xe-agent) (your own agents and budgets, in another
  app; install it from xe-market). Without it the AI parts say so and everything else works.
  - In the editor, **Ask AI**: say what to change ("warmer, open up the faces") and it moves the sliders, as you
    would: Undo puts them back. Ask it to save the result as a template ("…and save it as Golden hour") and it does.
    **Suggest** asks for looks that suit this photo (it sees the photo as it looks now); each comes with Apply.
    When it opens the aperture it also places the focus point (a face, say); **Move focus** puts it elsewhere.
    **Feedback** talks about the photo as a photograph: what works, what to improve and what to try next time, or the
    answer to what you ask ("is the horizon too high?"), and you can follow up. It changes nothing by itself; edits that
    would help come with Apply.
  - The agent also gets the camera details the file has (the same as under *Photo info*): camera, lens, focal length,
    aperture, shutter, ISO, mode, exposure compensation, metering, flash and when it was taken. For RAW files PHP can't
    read (CR3, RAF, ORF, RW2) they come from LibRaw's `raw-identify` (in `libraw-bin`), without the mode, compensation,
    metering and flash.
  - In **Batch…**, say what you want ("Import all these photos as JPEGs, 75% quality, half size") and it fills in
    the plan, which you check and run.
  - Tasks: *Edit a photo as you ask*, *Suggest edits for a photo* and *Give feedback on a photo* need an agent that sees pictures;
    *Plan imports and exports* doesn't. xe-agent asks you first for anything costly (in its own window, where
    you can change the effort), and you choose each task's effort there.
- **RAW** files (CR2, CR3, NEF, ARW, RAF, ORF, RW2, DNG…): edited from the sensor's data, with the highlight
  detail a JPEG throws away (Highlights − brings it back). They're decoded by LibRaw's tools, which you install
  once: `sudo apt install libraw-bin` (or the classic `dcraw`). Without them a RAW file shows its camera preview.
  Decoded files are cached (up to 2 GB) so a photo opens quickly the second time.

## Run it

Download `xe-photo-linux-x86_64` from the latest release, `chmod +x` it and run it. Or from the source:

```bash
composer install
phpxe-desktop run
```

`phpxe-desktop build` makes the app (see phpxe-desktop's README). You need phpxe-desktop 0.2.1 or newer
(it has the working file dialogs and notifications).

In a plain browser (no window, no dialogs), during development:

```bash
vendor/bin/phpxe build pages build --config=phpxe.json --format=php
php -S 127.0.0.1:8000 -t public
```

To try it without a card, make a pretend one and point the app at it:

```bash
php tests/Fixtures.php /tmp/cards
XEPHOTO_MEDIA_ROOTS=/tmp/cards XEPHOTO_LIBRARY=/tmp/library phpxe-desktop run
```

## Releases

Push a tag `v<version>` (the same as `"version"` in phpxe-desktop.json) and GitHub Actions
(.github/workflows/release.yml) builds `xe-photo-linux-x86_64` and `xe-photo-linux-aarch64`, each carrying its own static PHP
(phpxe-desktop's, from its Static PHP workflow: `phpxe-desktop runtime fetch`), and attaches them to a release. People download one, `chmod +x` it and run it; the first run
offers to add it to their applications menu.

```bash
git tag v0.1.0 && git push origin v0.1.0
```

`bin/release.sh` is the build step (`RUNTIME=<a stored runtime>` to skip the download). The code is protected as
`build.protect` in phpxe-desktop.json says. With a repository secret `PHPXE_SIGNING_KEY` (the hex in
`~/.config/phpxe-desktop/signing.key`, made with `phpxe-desktop key new`) each file also gets a `.sig`, which
xe-market checks against the public key in its listing.

## Tests

```bash
composer test
```

This runs `php tests/run.php` (cards, listing, previews, EXIF, import, edits, RAW decoding with a stand-in decoder) and `node tests/develop.test.mjs`
(the develop pipeline: every control, RAW headroom, and that an export in strips matches the whole).

## On Windows

xe-photo runs on Windows 10 and 11 (x86_64). Install phpxe-desktop with its `install.ps1`, then get xe-photo from
xe-market, or download `xe-photo-windows-x86_64.exe` from the releases page and run it.

- **Cards** are drives there: any drive with a `DCIM` folder shows up as a card under its letter (`E:`), within a
  few seconds of putting it in. The drive Windows is on is never looked at.
- **Ejecting** is Windows' own job: there's no eject button. Use the Safely Remove Hardware icon by the clock, or
  right-click the drive in File Explorer.
- **The library** starts as `Pictures\xe-photo` in your profile folder. Paths are shown with forward slashes.
- **RAW files** need LibRaw's decoder, which Windows has no package for. Download LibRaw for Windows from
  libraw.org and copy what's in its `bin` folder (`dcraw_emu.exe`, `raw-identify.exe` and the files beside them)
  into `%APPDATA%\com.acidtumbleweed.xephoto\tools`, or any folder on your PATH. Without it RAW files show the
  camera's own preview, and the editor says where the decoder goes.
- Security software that blocks the app: phpxe-desktop's docs/WINDOWS.md has the fixes.

## How it's put together

| Where | What |
| --- | --- |
| `public/index.php` | Every route: the pages, `/thumb`, `/image`, and the `/api/…` calls |
| `pages/`, `components/` | phpxe templates (`index` = a source's photos, `edit` = the editor), built into `build/` |
| `src/Sources.php` | Cards, the library and added folders; `Inside()` = the only way a path from a request is trusted |
| `src/Photos.php` | Listing a folder's photos; `Key()` = what edits are stored under |
| `src/Previews.php` | Thumbnails and RAW previews from the embedded JPEG, cached |
| `src/Raw.php` | RAW files decoded by LibRaw's `dcraw_emu` (or `dcraw`) to linear 16-bit, cached; camera details for files PHP can't read |
| `src/Import.php`, `src/Card.php` | Copying into the library; ejecting a card |
| `src/Exif.php` | Camera details for the panel; carrying EXIF into an export |
| `src/Store.php`, `src/Develop.php` | SQLite (settings and edits); the sliders and their limits |
| `src/Templates.php` | Your own edit templates (the built-in ones are `TEMPLATES` in develop.js) |
| `public/js/develop.js` | The develop pipeline (linear light in floats): preview, zoomed parts, export (in strips) and edited thumbnails all go through it |
| `public/js/develop-worker.js` | Runs it off the window's thread, each picture with its own stage cache |
| `src/Ai.php`, `lib/XeAgent.php` | AI through xe-agent (its client, copied from xe-agent): the tasks, what's sent, the answer formats and their checks |
| `public/js/photo.js` | A photo opened (JPEG or RAW), the develop worker, the whole photo developed at a size: shared by the editor's Export and Batch |
| `public/js/library.js`, `editor.js` | The two pages' behaviour |

Data (`xe-photo.sqlite`) and the cache live in the app's data and cache folders (`storage/` in a browser).
