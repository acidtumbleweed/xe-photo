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
- **Speed**: the editor develops in `develop-worker.js` (pictures sent once under a key: fit, drag (≤900 px, while a
  slider moves), view (a zoomed part), export; one render in flight, the latest settings win). `developImg` keeps a
  stage cache in `opts.cache` (base → tone → colour → sharpen, each keyed by the settings it reads), so a new
  setting must go into the key of the stage that reads it (a test checks the cache gives the same pixels).
- **Templates**: `settings.template = {name, amount 0–100, values}` (a copy: the photo never follows later changes);
  `resolve()` in develop.js mixes it in (default + (value − default) × amount, then the photo's own sliders add);
  built-ins = `TEMPLATES` in develop.js, the person's own = `Templates` (setting `templates`). Hidden settings (white
  balance, focus point) are never in a template.
- **View** (editor.js): `{fit, level (device px per photo px), cx, cy}`; the old pixels are moved at once with a CSS
  transform (`place()`), the backdrop canvas keeps the last Fit render behind a zoomed part, then the part is
  developed (RAW: from the half decode at ≤ 50%, else the full one).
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
- **AI** = `Ai` (src/Ai.php) through xe-agent's client (lib/XeAgent.php, copied from xe-agent: keep it in step;
  `require_once`d by Ai.php/AiError.php, not by Composer, so an old vendor/ still works). Tasks `TASKS` (photo-edit / photo-suggest / photo-feedback need vision + schema, photo-batch schema). The agent
  only answers in `EditSchema`/`FeedbackSchema`/`PlanSchema` (every field required) and only moves `Settings()` (no hidden ones but `PLACED`: the focus point, both or neither; a new
  slider = a `MEANING` line); answers go through `CleanChanges`/`CleanEdit`/`CleanFeedback`/`CleanPlan`, and the window applies them
  like a slider move (editor.js region ai, Undo) or fills the batch plan the person runs (library.js region batch).
  Feedback changes nothing: its edits are only suggestions with Apply. It never writes files. xe-agent errors → `AiError` (status + a message for the person). Tests use a stand-in agent.
- **Camera details** = `Exif::Details` (PHP's EXIF reader; for RAW files it can't read, `Raw::Identify` = `raw-identify -v`):
  the one source for the Photo info panel and what the AI is sent.
- **Batch** (library.js): new JPEGs = photo.js `openPhoto` + `developWhole(…, {scale})` + `jpegOf`, then POST
  /api/import-jpeg (`Import::SaveJpeg`) or /api/export?dir= (`Import::Free` names); exact copies = /api/import. A
  photo that fails is reported and the rest go on.
- In phpxe templates a boolean in an attribute prints "1"/"" (so `disabled="{x}"` always disables): set such
  states from JS or with `class:name`.
- Tests (must stay green): `composer test` (`php tests/run.php` + `node tests/develop.test.mjs`). UI checks: Playwright
  against `XEPHOTO_MEDIA_ROOTS=/tmp/cards XEPHOTO_LIBRARY=/tmp/lib php -S 127.0.0.1:8150 -t public` after
  `php tests/Fixtures.php /tmp/cards`, and a real window with `phpxe-desktop run` (WebKitGTK).
- **Windows** (README "On Windows"): every path is kept with forward slashes (`Sources::Real` instead of
  `realpath`, `Sources::Slashes` for one from a dialog or the environment, `UNIX_PATHS` in `Photos::List`): never
  compare or cut a path that didn't come through them. Home = `Sources::Home()` (USERPROFILE), a whole disk =
  `IsDisk`, rooted = `IsAbsolute`. Cards = `Sources::DefaultDrives()` (every letter but SystemDrive; a drive is the
  mount itself) beside the media roots, which are empty there; `XEPHOTO_MEDIA_ROOTS` is split at `;`. No eject
  (`Card::CanEject`, the button isn't drawn). The decoder = `Raw::Find` (`<name>.exe`, `Raw::$tools` = <data>/tools
  first, then PATH), its input `NUL`, its output read through a socket (`Raw::Out`: a Windows pipe can't be waited
  on), hint = `Raw::Hint()`. Tests that need a shell-script stand-in are skipped there; region "Windows" in
  tests/run.php checks the rest anywhere. Not run on a real Windows machine yet.
- **A PHP without JPEG** (static runtimes up to build 2 had a gd with PNG and GIF only; the Windows app runs on
  one): `Previews::CanJpeg()` false = nothing is decoded: `Thumb` gives a RAW file's embedded preview whole
  (`<key>.whole.jpg`, with `Turned()` = an EXIF orientation written in front, so the window turns it) and any other
  photo itself; `Large` the same. Anything new that needs gd's JPEG asks `CanJpeg()` first. `Embedded` only takes
  JPEGs that can be shown (`Showable`: SOF0–2), never a CR2's lossless sensor data.
