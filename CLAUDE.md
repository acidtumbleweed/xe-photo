# xe-photo: notes for Claude

A photo editor as a phpxe-desktop app (PHP 8.2+, Composer, SQLite, vanilla JS, no build step besides phpxe's
templates). README.md has the map of the code.

- **Edits are non-destructive**: settings JSON in `edits` (src/Store.php) keyed by `Photos::Key` (name + size +
  time, so an imported copy keeps its edits). Never write to a photo on a card or in the library.
- **One pipeline**: `public/js/develop.js` `develop()` draws the preview, the export and edited thumbnails. A new
  slider = `Develop::SLIDERS` (PHP: label, group, range, default, clamping) + `DEFAULTS`/`prepare()`/`develop()` in
  develop.js + a check in tests/develop.test.mjs. Keep it per pixel and table-driven (a 2 MP preview < ~50 ms).
- **Paths from requests** go through `Sources::Inside()` (realpath under a card, the library or an added folder);
  `photo_at()` in public/index.php 404s anything else. Exports must be new .jpg files, never the original.
- Cards = mounts with DCIM under `Sources::DefaultMediaRoots()` (env `XEPHOTO_MEDIA_ROOTS` overrides, for tests);
  library = setting `library`, else env `XEPHOTO_LIBRARY`, else ~/Pictures/xe-photo. The page polls /api/sources.
- Previews: the camera's embedded JPEG first (`Previews::Embedded`), the whole file only when there's none; cache
  files are written to a temporary name, then renamed. RAW editing (decoding) is not here yet: RAW = preview only.
- In phpxe templates a boolean in an attribute prints "1"/"" (so `disabled="{x}"` always disables): set such
  states from JS or with `class:name`.
- Tests (must stay green): `composer test` (`php tests/run.php` + `node tests/develop.test.mjs`). UI checks: Playwright
  against `XEPHOTO_MEDIA_ROOTS=/tmp/cards XEPHOTO_LIBRARY=/tmp/lib php -S 127.0.0.1:8150 -t public` after
  `php tests/Fixtures.php /tmp/cards`, and a real window with `phpxe-desktop run` (WebKitGTK).
