# xe-photo: notes for Claude

A photo editor as a phpxe-desktop app (PHP 8.2+, Composer, SQLite, vanilla JS, no build step besides phpxe's
templates). README.md has the map of the code.

- **Edits are non-destructive**: settings JSON in `edits` (src/Store.php) keyed by `Photos::Key` (name + size +
  time, so an imported copy keeps its edits). Never write to a photo on a card or in the library.
- **One pipeline**: `public/js/develop.js` `developImg()` (linear light in floats: an Img) draws the preview, 100%,
  the export (strips with `reach()` rows around them and one `headroomOf()`, so seams can't show) and edited
  thumbnails (`develop()`, the 8-bit wrapper). A new setting = `Develop::SLIDERS` (PHP: label, group, range, default,
  kind '' | hidden | stops) + `DEFAULTS` in develop.js (a test compares them) + its step + a check in
  tests/develop.test.mjs. Sizes in the photo's pixels (sharpen, noise, grain) scale with `opts.scale`; sizes of the
  frame (clarity, aperture, vignette) are fractions of `fullW/fullH`, with `offX/offY` for a part. Keep it per pixel and table-driven, loops in small functions (the speed check compares a 2 MP preview with writing its pixels once).
- **Paths from requests** go through `Sources::Inside()` (realpath under a card, the library or an added folder);
  `photo_at()` in public/index.php 404s anything else. Exports must be new .jpg files, never the original.
- Cards = mounts with DCIM under `Sources::DefaultMediaRoots()` (env `XEPHOTO_MEDIA_ROOTS` overrides, for tests);
  library = setting `library`, else env `XEPHOTO_LIBRARY`, else ~/Pictures/xe-photo. The page polls /api/sources.
- Previews: the camera's embedded JPEG first (`Previews::Embedded`), the whole file only when there's none; cache
  files are written to a temporary name, then renamed.
- **RAW** = `Raw` (src/Raw.php): LibRaw `dcraw_emu` (else `dcraw`; env `XEPHOTO_RAW_DECODER` = a stand-in or "none")
  → linear 16-bit PPM on stdout (`-w -o 1 -4 [-h]`), cached in <cache>/raw (half for the view, full for 100%/export;
  `Prune`). NEVER pass `-Z` anything but `-`: it writes next to the photo, on a card. argv only, no shell. GET /raw
  serves it; the editor adds `RAW_BASELINE` EV (decoders are ~1.5–2 stops under the camera's JPEG). No decoder =
  the camera preview + `INSTALL_HINT`.
- In phpxe templates a boolean in an attribute prints "1"/"" (so `disabled="{x}"` always disables): set such
  states from JS or with `class:name`.
- Tests (must stay green): `composer test` (`php tests/run.php` + `node tests/develop.test.mjs`). UI checks: Playwright
  against `XEPHOTO_MEDIA_ROOTS=/tmp/cards XEPHOTO_LIBRARY=/tmp/lib php -S 127.0.0.1:8150 -t public` after
  `php tests/Fixtures.php /tmp/cards`, and a real window with `phpxe-desktop run` (WebKitGTK).
