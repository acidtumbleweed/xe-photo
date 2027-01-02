<?php

// xe-photo's tests: php tests/run.php (or composer test). Plain PHP, a temporary folder, nothing outside it.

require __DIR__ . '/../vendor/autoload.php';
require __DIR__ . '/Fixtures.php';

use XePhoto\Ai;
use XePhoto\AiError;
use XePhoto\Develop;
use XePhoto\Exif;
use XePhoto\Import;
use XePhoto\Photos;
use XePhoto\Previews;
use XePhoto\Raw;
use XePhoto\Sources;
use XePhoto\Store;
use XePhoto\Templates;
use XePhoto\Tests\Fixtures;
use XeAgent\Client\XeAgentError;

// Its real path, forward slashes: what the app's own paths are compared with (Windows' temp folder has a short name).
$tmp = Sources::Real(sys_get_temp_dir()) . '/xe-photo-test-' . getmypid();
mkdir($tmp, 0775, true);
register_shutdown_function(function () use ($tmp) {
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($tmp, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($it as $f)
        $f->isDir() ? rmdir($f->getPathname()) : unlink($f->getPathname());
    rmdir($tmp);
});

$fails = 0;
$count = 0;
function check(string $what, bool $ok, string $detail = ''): void
{
    global $fails, $count;
    $count++;
    echo ($ok ? 'ok   ' : 'FAIL ') . $what . ($ok || $detail === '' ? '' : " ($detail)") . "\n";
    $fails += $ok ? 0 : 1;
}

// region cards and listing

$media = "$tmp/media";
mkdir($media);
$card = Fixtures::Card($media);
mkdir("$media/USB_STICK");              // a disk without DCIM: not a card
$store = new Store("$tmp/test.sqlite");
$sources = new Sources($store, [$media, "$tmp/nowhere"], "$tmp/Pictures/xe-photo");

$cards = $sources->Cards();
check('a disk with DCIM is a card', count($cards) === 1 && $cards[0]['name'] === 'EOS_DIGITAL', json_encode($cards));
check('a disk without DCIM is not', !in_array('USB_STICK', array_column($cards, 'name'), true));
check('the card is listed first', $sources->All()[0]['kind'] === 'card');

$photos = Photos::List($cards[0]['root']);
check('photos on the card: 3 JPEG + 1 RAW, no hidden files or text', array_column($photos, 'name') === ['IMG_0001.JPG', 'IMG_0002.JPG', 'IMG_0003.CR2', 'IMG_0004.JPG'],
    json_encode(array_column($photos, 'name')));
check('RAW files are marked', $photos[2]['raw'] === true && $photos[0]['raw'] === false);

check('Inside: a photo on the card', $sources->Inside($photos[0]['path']) === $photos[0]['path']);
check('Inside: nothing outside the sources', $sources->Inside('/etc/passwd') === null);
check('Inside: no climbing out with ..', $sources->Inside($cards[0]['root'] . '/../../USB_STICK') === null);
check('Inside: the card root itself is not a file', $sources->Inside($cards[0]['root']) === null);

$sig = $sources->Signature();
Fixtures::Card($media, 'SECOND_CARD');
check('the signature changes when a card comes in', $sources->Signature() !== $sig);

// endregion

// region previews

$previews = new Previews("$tmp/cache");
$t1 = $previews->Thumb($photos[0]);
[$w, $h] = getimagesize($t1);
check('thumbnail of a camera JPEG fits 480', max($w, $h) === 480 && $w > $h, "{$w}x{$h}");

$t2 = $previews->Thumb($photos[1]);
[$w, $h] = getimagesize($t2);
check('orientation 6 makes a portrait thumbnail', $h > $w, "{$w}x{$h}");

$t3 = $previews->Thumb($photos[2]);
[$w, $h] = getimagesize($t3);
check('a RAW file\'s thumbnail comes from its embedded preview', max($w, $h) === 480, "{$w}x{$h}");

$large = $previews->Large($photos[2]);
[$w, $h] = getimagesize($large);
check('a RAW file\'s large preview is the embedded JPEG, whole', $w === 1600 && $h === 1066 && @imagecreatefromjpeg($large) !== false, "{$w}x{$h}");
check('the large preview is only that JPEG (not the rest of the file)', filesize($large) < 400000, (string)filesize($large));

$t4 = $previews->Thumb($photos[3]);
[$w, $h] = getimagesize($t4);
check('a JPEG without a stored preview is decoded whole', max($w, $h) === 480, "{$w}x{$h}");

// A RAW file's sensor data can be a (lossless) JPEG wider than its preview: never taken for the preview.
$lossless = "\xFF\xD8\xFF\xC3" . pack('n', 11) . "\x0E" . pack('nn', 3000, 4000) . "\x01\x01\x11\x00" . "\xFF\xDA" . pack('n', 8) . "\x01\x01\x00\x01\x00\x00" . str_repeat("\x55", 64) . "\xFF\xD9";
$preview = Fixtures::Jpeg(Fixtures::Picture(300, 200));
$found = Previews::Embedded('II*' . $lossless . 'xx' . $preview . 'yy');
check('Embedded: lossless sensor data is passed over for the preview', $found !== null && $found['width'] === 300
    && !Previews::Showable($lossless, 0) && Previews::Showable($preview, 0), json_encode($found) . ' ' . json_encode(@getimagesizefromstring($lossless)));
check('Embedded: nothing when the only JPEG inside is lossless', Previews::Embedded('II*' . $lossless) === null);

// A PHP whose image library has no JPEG (static builds can be PNG only): nothing is decoded, the window gets JPEGs whole.
Previews::$jpeg = false;
$plain = new Previews("$tmp/cache-plain");
check('no JPEG in PHP: a JPEG\'s thumbnail is the photo itself', $plain->Thumb($photos[0]) === $photos[0]['path']);
$rawThumb = $plain->Thumb($photos[2]);
check('no JPEG in PHP: a RAW file\'s thumbnail is its embedded preview, whole', getimagesize($rawThumb)[0] === 1600 && str_ends_with($rawThumb, '.whole.jpg'));
$rawLarge = $plain->Large($photos[2]);
check('no JPEG in PHP: and so is its large preview', $rawLarge !== null && getimagesize($rawLarge)[0] === 1600);
$turned = Previews::Turned(Fixtures::Jpeg(Fixtures::Picture(40, 30)), 6);
file_put_contents("$tmp/turned.jpg", $turned);
check('Turned: the JPEG says which way up it is, and is still the same picture', Previews::Orientation("$tmp/turned.jpg") === 6 && getimagesize("$tmp/turned.jpg")[0] === 40
    && substr_count($turned, "Exif\0\0") === 1 && !str_contains(substr($turned, 0, 64), 'JFIF'));
check('Turned: what isn\'t a JPEG is left alone', Previews::Turned('nope', 6) === 'nope');
Previews::$jpeg = null;
check('this PHP has JPEG (the fallback above is for ones that don\'t)', Previews::CanJpeg());

$bytes = file_get_contents($photos[0]['path']);
$e = Previews::Embedded($bytes, 2);
check('Embedded: the 1200 px preview after the photo, not the photo', $e !== null && $e['width'] === 1200, json_encode($e));
check('JpegLength: the whole main JPEG', Previews::JpegLength($bytes, 0) === $e['offset'], Previews::JpegLength($bytes, 0) . ' vs ' . $e['offset']);

// endregion

// region exif

$info = Exif::Info($photos[0]['path']);
check('Exif::Info camera', ($info['Camera'] ?? '') === 'Testcam X100', json_encode($info));
check('Exif::Info exposure', ($info['Shutter'] ?? '') === '1/250 s' && ($info['Aperture'] ?? '') === 'f/2.8' && ($info['ISO'] ?? '') === '400' && ($info['Focal length'] ?? '') === '35 mm', json_encode($info));
check('Exif::Info taken', ($info['Taken'] ?? '') === '4 Dec 2026, 10:30', json_encode($info));

// How the exposure was set: a TIFF-shaped file with only those tags.
$tags = function (int $mode, int $metering, int $flash, int $bias) use ($tmp): array {
    $entry = fn(int $tag, int $type, string $value) => pack('vvV', $tag, $type, 1) . str_pad($value, 4, "\0");
    file_put_contents("$tmp/tags.tif", "II*\0" . pack('V', 8) . pack('v', 1) . $entry(0x8769, 4, pack('V', 26)) . pack('V', 0)
        . pack('v', 4) . $entry(0x8822, 3, pack('v', $mode)) . $entry(0x9204, 10, pack('V', 80)) . $entry(0x9207, 3, pack('v', $metering))
        . $entry(0x9209, 3, pack('v', $flash)) . pack('V', 0) . pack('VV', $bias, 3));
    return Exif::Info("$tmp/tags.tif");
};
$info = $tags(3, 3, 0x10, -2);
check('Exif::Info mode, compensation, metering, flash', $info == ['Mode' => 'Aperture priority', 'Exposure compensation' => '-0.7 EV', 'Metering' => 'Spot', 'Flash' => 'Didn\'t fire'], json_encode($info));
$info = $tags(0, 255, 0x20, 0);
check('Exif::Info leaves out an unknown mode or metering, and the flash of a camera without one', $info == ['Exposure compensation' => '0 EV'], json_encode($info));
check('Exif::Info flash fired', ($tags(1, 5, 0x19, 1)['Flash'] ?? '') === 'Fired');

// A RAW file PHP can't read: a stand-in raw-identify (its real output) fills in the details. The stand-in is a
// shell script, so not on Windows.
if (PHP_OS_FAMILY !== 'Windows')
{
mkdir("$tmp/bin");
file_put_contents("$tmp/bin/raw-identify", <<<'SH'
#!/bin/sh
printf 'Timestamp: Fri Dec  4 10:30:00 2026\nCamera: Olympus TESTCAM ID: 0x0\n\nEXIF:\n\tLensMake: \n\tLens: 85mm F1.8 Test\n\nMakernotes:\n\tMeteringMode: 261\n\tExposureProgram: 3\n\tLens: \n\n'
printf 'ISO speed: 800\nShutter: 1/30.0 sec\nAperture: f/5.6\nFocal length: 85.0 mm\n'
SH);
chmod("$tmp/bin/raw-identify", 0755);
file_put_contents("$tmp/unread.orf", 'IIRO');
$path = (string)getenv('PATH');
putenv("PATH=$tmp/bin" . PATH_SEPARATOR . $path);
$info = Exif::Details(['path' => "$tmp/unread.orf", 'raw' => true]);
check('Exif::Details: raw-identify fills in what PHP can\'t read, without the maker\'s own codes', $info == ['Camera' => 'Olympus TESTCAM', 'Lens' => '85mm F1.8 Test',
    'Aperture' => 'f/5.6', 'Shutter' => '1/30 s', 'ISO' => '800', 'Focal length' => '85 mm', 'Taken' => '4 Dec 2026, 10:30'], json_encode($info));
check('Exif::Details: only for RAW files', Exif::Details(['path' => "$tmp/unread.orf", 'raw' => false]) === []);
putenv("PATH=$path");
}
check('raw-identify: an unknown date, lens or aperture is left out', Raw::Identified("Timestamp: Thu Jan  1 00:00:00 1970\n\tLens: \nAperture: f/0.0\n") === []);

$edited = Fixtures::Jpeg(Fixtures::Picture(300, 200));
$carried = Exif::Carry($photos[1]['path'], $edited);
file_put_contents("$tmp/carried.jpg", $carried);
$ex = @exif_read_data("$tmp/carried.jpg");
check('Carry: the export keeps the camera details', ($ex['Model'] ?? '') === 'Testcam X100', json_encode($ex['Model'] ?? null));
check('Carry: and is upright (orientation 1)', (int)($ex['Orientation'] ?? 0) === 1, json_encode($ex['Orientation'] ?? null));
check('Carry: still a JPEG GD can read', @imagecreatefromjpeg("$tmp/carried.jpg") !== false);
check('Carry: no JFIF next to EXIF', !str_contains(substr($carried, 0, 64), 'JFIF'));
check('Carry: an original without EXIF leaves the export as it was', Exif::Carry($t1, $edited) === $edited);

// endregion

// region import

$lib = "$tmp/Pictures/xe-photo";
$r = Import::Copy($photos[0], $lib);
check('import copies into <year>/<day>', $r['status'] === 'copied' && str_ends_with($r['to'], '/2026/' . date('Y-m-d', $photos[0]['mtime']) . '/IMG_0001.JPG'), $r['to']);
check('import keeps the time', filemtime($r['to']) === $photos[0]['mtime']);
check('the copy has the same key (its edits follow it)', Photos::Of($r['to'])['key'] === $photos[0]['key']);
check('IsImported', Import::IsImported($photos[0], $lib) && !Import::IsImported($photos[1], $lib));
check('importing again skips it', Import::Copy($photos[0], $lib)['status'] === 'skipped');
$other = $photos[3];
@mkdir(dirname(Import::Destination($other, $lib)), 0775, true);
file_put_contents(Import::Destination($other, $lib), 'a different file');
$r = Import::Copy($other, $lib);
check('a different file with the same name gets -2', $r['status'] === 'copied' && str_ends_with($r['to'], 'IMG_0004-2.JPG'), $r['to']);
check('no temporary files left', glob(dirname($r['to']) . '/.*xe-photo-import') === []);

// endregion

// region edits and settings

$store->SaveEdits($photos[0]['key'], $photos[0]['path'], ['exposure' => 0.5, 'contrast' => 500, 'nonsense' => 3]);
$saved = $store->Edits($photos[0]['key']);
check('edits are saved, clamped, and only known sliders', $saved['exposure'] === 0.5 && $saved['contrast'] == 100 && !isset($saved['nonsense']), json_encode($saved));
check('AllEdits', isset($store->AllEdits()[$photos[0]['key']]));
$store->SaveEdits($photos[0]['key'], $photos[0]['path'], ['exposure' => 0]);
check('all-default edits are removed', $store->Edits($photos[0]['key']) === null);
check('Develop groups: Light, Colour, Detail, Lens', array_column(Develop::Groups([]), 'name') === ['Light', 'Colour', 'Detail', 'Lens']);
check('hidden settings (white balance, focus point) are no sliders', !in_array('wb_r', array_column(array_merge(...array_column(Develop::Groups([]), 'sliders')), 'key'), true));
check('Clean keeps 4 decimals for fine settings', Develop::Clean(['wb_r' => 1.23456, 'focus_x' => 2])['wb_r'] === 1.2346 && Develop::Clean(['focus_x' => 2])['focus_x'] === 1.0);
// The window's pipeline (develop.js) must know the same settings with the same defaults, and the same apertures.
// Node imports an absolute Windows path only as a file: address.
$developJs = (PHP_OS_FAMILY === 'Windows' ? 'file:///' : '') . str_replace('\\', '/', __DIR__) . '/../public/js/develop.js';
$js = shell_exec('node --input-type=module -e ' . escapeshellarg("import { DEFAULTS, APERTURES, RANGES, TEMPLATES } from '$developJs'; console.log(JSON.stringify({ DEFAULTS, APERTURES, RANGES, TEMPLATES }))"));
$js = json_decode((string)$js, true);
$php = array_map(fn($s) => $s[5], Develop::SLIDERS);
check('develop.js DEFAULTS = Develop::SLIDERS', is_array($js) && array_map('floatval', $js['DEFAULTS']) == array_map('floatval', $php) && array_keys($js['DEFAULTS']) === array_keys($php), json_encode($js['DEFAULTS'] ?? null));
check('develop.js APERTURES = Develop::APERTURES', is_array($js) && array_map('floatval', $js['APERTURES']) == array_map('floatval', Develop::APERTURES));
$rangeOk = true;
foreach (Develop::SLIDERS as $k => $sl)
    if (isset($js['RANGES'][$k]) && ((float)$js['RANGES'][$k][0] != (float)$sl[2] || (float)$js['RANGES'][$k][1] != (float)$sl[3])) $rangeOk = false;
check('develop.js RANGES = Develop::SLIDERS min/max', is_array($js) && $rangeOk && count($js['RANGES'] ?? []) > 0, json_encode($js['RANGES'] ?? null));
$tplOk = true;
foreach ($js['TEMPLATES'] ?? [] as $name => $values)
    if (Develop::TemplateValues($values) != $values) $tplOk = false;
check('every built-in template uses known, in-range, non-hidden settings', $tplOk && count($js['TEMPLATES'] ?? []) >= 11);

// Templates: a photo keeps the template's name, amount and a copy of its values.
$c = Develop::Clean(['template' => ['name' => 'Sepia', 'amount' => 150, 'values' => ['saturation' => -100, 'wb_r' => 2, 'nonsense' => 1]]]);
check('Clean: a template is kept, amount clamped, values filtered', ($c['template']['amount'] ?? null) == 100 && $c['template']['values'] == ['saturation' => -100], json_encode($c));
check('Clean: a template at 0% is dropped', !isset(Develop::Clean(['template' => ['name' => 'B/W', 'amount' => 0, 'values' => ['saturation' => -100]]])['template']));
check('IsDefault: false with a template', !Develop::IsDefault($c) && Develop::IsDefault([]));
$templates = new Templates($store);
try { $templates->Save('  ', ['exposure' => 1]); $ok = false; } catch (InvalidArgumentException) { $ok = true; }
check('Templates: a name is needed', $ok);
try { $templates->Save('Flat', ['exposure' => 0]); $ok = false; } catch (InvalidArgumentException) { $ok = true; }
check('Templates: all-default settings are refused', $ok);
$t = $templates->Save('Warm  night', ['exposure' => 0.5, 'temperature' => 30, 'contrast' => 0, 'wb_r' => 2]);
check('Templates: saved without defaults or hidden settings', $t['name'] === 'Warm night' && $t['values'] == ['exposure' => 0.5, 'temperature' => 30], json_encode($t));
$templates->Save('Cool', ['temperature' => -20]);
$t2 = $templates->Save('warm night', ['exposure' => 1]);
check('Templates: the same name replaces it, sorted by name', array_column($templates->All(), 'name') === ['Cool', 'warm night'] && $templates->All()[1]['values'] == ['exposure' => 1.0]);
$templates->Delete($t2['id']);
check('Templates: Delete', array_column($templates->All(), 'name') === ['Cool']);

$store->Set('folders', []);
$f = $sources->AddFolder($lib);
check('AddFolder', $sources->Find($f['id'])['path'] === Sources::Real($lib));
check('a photo in an added folder is Inside', $sources->Inside(Import::Destination($photos[0], $lib)) !== null);
$sources->RemoveFolder($f['id']);
check('RemoveFolder', $sources->Folders() === []);
try { $sources->AddFolder('/'); $ok = false; } catch (InvalidArgumentException) { $ok = true; }
check('a whole disk is refused as a folder', $ok);

// endregion

// region RAW decoding (a fake decoder that takes dcraw's arguments: no LibRaw needed; a shell script, so not on Windows)

if (PHP_OS_FAMILY !== 'Windows')
{
$fake = "$tmp/fake-dcraw";
file_put_contents($fake, <<<'SH'
#!/bin/sh
# Records its arguments; "-h" = 2×1, else 4×2; a file named *bad* fails like a decoder does.
echo "$@" >> "$(dirname "$0")/fake-dcraw.log"
for last; do :; done
case "$last" in *bad*) echo "Cannot decode file $last" >&2; exit 1;; esac
w=4; h=2
for a; do [ "$a" = "-h" ] && w=2 && h=1; done
printf 'P6\n%d %d\n65535\n' $w $h
head -c $((w * h * 6)) /dev/zero | tr '\0' '\100'
SH);
chmod($fake, 0755);
putenv("XEPHOTO_RAW_DECODER=$fake");
$rawPhoto = ['key' => 'k1', 'name' => 'IMG_1.CR2', 'path' => "$tmp/IMG_1.CR2"];
file_put_contents($rawPhoto['path'], 'raw');
$rawCache = new Raw("$tmp/cache");
check('a decoder named in XEPHOTO_RAW_DECODER is used', Raw::Decoder() === ['kind' => 'dcraw', 'path' => $fake]);
$half = $rawCache->Decoded($rawPhoto, true);
check('half size decoded to the cache', Raw::Header((string)file_get_contents($half)) === ['width' => 2, 'height' => 1, 'max' => 65535, 'offset' => 13] && filesize($half) === 13 + 12);
$full = $rawCache->Decoded($rawPhoto, false);
check('full size too, in its own file', $full !== $half && Raw::Header((string)file_get_contents($full))['width'] === 4);
$log = file("$tmp/fake-dcraw.log", FILE_IGNORE_NEW_LINES);
$rawCache->Decoded($rawPhoto, true);
check('decoded once (then from the cache)', count(file("$tmp/fake-dcraw.log")) === 2);
check('linear 16-bit sRGB, camera white balance, to stdout', str_starts_with($log[0], '-w -o 1 -4 -h -c ') && str_starts_with($log[1], '-w -o 1 -4 -c '), $log[0]);
check('dcraw_emu writes to stdout only ("-Z -": anything else writes next to the photo)',
    array_slice(Raw::Argv(['kind' => 'dcraw_emu', 'path' => 'x'], '/card/a.CR2', true), -3) === ['-Z', '-', '/card/a.CR2']);
check('nothing is written next to the photo', glob("$tmp/IMG_1*") === [$rawPhoto['path']]);
try { $rawCache->Decoded(['key' => 'k2', 'name' => 'bad.CR2', 'path' => "$tmp/bad.CR2"], true); $err = ''; }
catch (RuntimeException $e) { $err = $e->getMessage(); }
check('a file it can\'t decode says why', str_contains($err, 'bad.CR2 couldn\'t be decoded: Cannot decode file'), $err);
check('and leaves no half-written file', glob("$tmp/cache/raw/k2*") === [] && glob("$tmp/cache/raw/*.tmp") === []);
check('Header refuses what isn\'t a PPM', Raw::Header("P5\n2 2\n255\n") === null && Raw::Header('') === null);
// The cache stays under its limits: the oldest-used full-size files go first.
for ($i = 0; $i < Raw::FULL_KEEP + 2; $i++)
{
    file_put_contents("$tmp/cache/raw/old$i-full.ppm", 'x');
    touch("$tmp/cache/raw/old$i-full.ppm", time() - 1000 + $i);
}
$rawCache->Prune($full);
check('Prune keeps FULL_KEEP full-size files, the newest used', count(glob("$tmp/cache/raw/*-full.ppm")) === Raw::FULL_KEEP && is_file($full) && !is_file("$tmp/cache/raw/old0-full.ppm"));
check('the half-size one stays', is_file($half));
putenv('XEPHOTO_RAW_DECODER=none');
check('XEPHOTO_RAW_DECODER=none: no decoder (the editor shows the camera preview and how to install one)', Raw::Decoder() === null);
try { $rawCache->Decoded(['key' => 'k3'] + $rawPhoto, true); $err = ''; } catch (RuntimeException $e) { $err = $e->getMessage(); }
check('without a decoder, the install hint', $err === Raw::Hint());
putenv('XEPHOTO_RAW_DECODER');
}

// endregion

// region AI (through xe-agent; a stand-in connection here)

/** A stand-in for the xe-agent client: records each request and answers with $answer (or throws it). */
final class FakeAgent
{
    public array $asked = [];
    public function __construct(public mixed $answer = [], public string $status = 'allowed', public array $check = []) {}
    public function Status(): string { return $this->status; }
    public function Check(): array { return $this->check + ['status' => $this->status, 'abilities' => ['vision' => true, 'schema' => true]]; }
    public function Ask(string $task, string|array $prompt, array $opts = []): array
    {
        $this->asked[] = ['task' => $task, 'prompt' => $prompt, 'opts' => $opts];
        if ($this->answer instanceof \Throwable)
            throw $this->answer;
        return $this->answer;
    }
}

$jpegB64 = base64_encode("\xFF\xD8\xFF\xD9");
check('AI: every task needs only abilities xe-agent knows', array_diff(array_merge(...array_column(Ai::TASKS, 'needs')), ['vision', 'schema']) === []);
check('AI: every setting it may move is explained; of those a tool sets, only the focus point',
    array_keys(Ai::Settings()) === array_keys(Ai::MEANING) && !isset(Ai::Settings()['wb_r']) && isset(Ai::Settings()['focus_x'], Ai::Settings()['focus_y']));
$required = function (array $schema) use (&$required): bool {
    if (($schema['type'] ?? '') === 'object' && array_keys($schema['properties']) != $schema['required'])
        return false;
    foreach (($schema['properties'] ?? []) + (isset($schema['items']) ? ['i' => $schema['items']] : []) as $sub)
        if (is_array($sub) && !$required($sub))
            return false;
    return true;
};
check('AI: the answer formats have no optional fields', $required(Ai::EditSchema()) && $required(Ai::FeedbackSchema()) && $required(Ai::PlanSchema()));

$c = Ai::CleanChanges([['setting' => 'exposure', 'value' => 9], ['setting' => 'contrast', 'value' => 12.4], ['setting' => 'wb_r', 'value' => 2],
    ['setting' => 'nope', 'value' => 1], ['setting' => 'saturation', 'value' => 'lots'], ['setting' => 'exposure', 'value' => 0.333]]);
check('AI changes: in range, on the slider\'s step, no unknown or tool-set settings', $c === ['exposure' => 0.35, 'contrast' => 12.0] || $c == ['exposure' => 0.35, 'contrast' => 12], json_encode($c));

$c = Ai::CleanChanges([['setting' => 'aperture', 'value' => 4], ['setting' => 'focus_x', 'value' => 0.51234], ['setting' => 'focus_y', 'value' => 1.2]]);
check('AI changes: a focus point goes with the aperture, inside the frame', $c == ['aperture' => 4, 'focus_x' => 0.5123, 'focus_y' => 1], json_encode($c));
check('AI changes: half a focus point is none', Ai::CleanChanges([['setting' => 'aperture', 'value' => 4], ['setting' => 'focus_x', 'value' => 0.2]]) == ['aperture' => 4]);

$none = new Ai(fn() => null);
check('AI state without xe-agent says how to get it', $none->State()['running'] === false && str_contains($none->State()['message'], 'xe-market'));
try { $none->Edit('edit', 'warmer', [], $jpegB64); $err = null; } catch (AiError $e) { $err = $e; }
check('AI without xe-agent: 503 with why', $err !== null && $err->status === 503);
check('AI state while xe-agent waits for the person', str_contains((new Ai(fn() => new FakeAgent([], 'pending')))->State()['message'], 'Allow xe-photo'));
check('AI state when no agent sees pictures', (new Ai(fn() => new FakeAgent([], 'allowed', ['abilities' => ['vision' => false]])))->State()['vision'] === false);

$agent = new FakeAgent(['data' => [
    'reply' => 'Warmer, with the faces opened up.',
    'changes' => [['setting' => 'temperature', 'value' => 18], ['setting' => 'shadows', 'value' => 20]],
    'save_template' => '  Golden   hour ',
    'suggestions' => [['title' => 'Softer', 'why' => 'Less clarity for skin.', 'changes' => [['setting' => 'clarity', 'value' => -15]]],
                      ['title' => 'Empty', 'why' => '', 'changes' => []]],
], 'effort' => 'medium', 'agent' => 'Opus', 'cost_usd' => 0.01, 'stop' => 'end']);
$ai = new Ai(fn() => $agent);
$r = $ai->Edit('edit', 'warmer, open up the faces, save it as Golden hour', ['exposure' => 0.5, 'template' => ['name' => 'Vivid', 'amount' => 50, 'values' => ['contrast' => 15]]],
    $jpegB64, ['Camera' => 'EOS R6'], [['ask' => 'brighter', 'reply' => 'Done. [Set: exposure=0.5]']]);
$asked = $agent->asked[0];
check('AI edit: the photo-edit task, in the set format, with a line for the approval window',
    $asked['task'] === 'photo-edit' && isset($asked['opts']['schema']) && str_starts_with($asked['opts']['summary'], 'Edit the photo: warmer'));
$last = end($asked['prompt']);
check('AI edit: the earlier turn, then the picture with the settings, template and camera',
    count($asked['prompt']) === 3 && $asked['prompt'][0]['content'] === 'brighter' && $last['content'][0]['type'] === 'image'
    && str_contains($last['content'][1]['text'], '"exposure":0.5') && str_contains($last['content'][1]['text'], '"Vivid" at 50%')
    && str_contains($last['content'][1]['text'], 'EOS R6'));
check('AI edit: changes, the template name tidied, only suggestions that change something',
    $r['changes'] == ['temperature' => 18, 'shadows' => 20] && $r['template'] === 'Golden hour' && count($r['suggestions']) === 1
    && $r['suggestions'][0]['changes'] == ['clarity' => -15] && $r['agent'] === 'Opus', json_encode($r));
$agent->asked = [];
$r = $ai->Edit('suggest', '', [], $jpegB64);
check('AI suggest: its own task, nothing changed, no template', $agent->asked[0]['task'] === 'photo-suggest' && $r['changes'] === [] && $r['template'] === '' && count($r['suggestions']) === 1);
try { $ai->Edit('edit', '  ', [], $jpegB64); $ok = false; } catch (InvalidArgumentException) { $ok = true; }
check('AI edit needs words', $ok);

foreach (['rejected' => 403, 'not_confirmed' => 408, 'no_capacity' => 429, 'pending' => 403] as $type => $status)
{
    $agent->answer = new XeAgentError($type, 'x', '2026-12-07T00:00:00+00:00');
    try { $ai->Edit('edit', 'warmer', [], $jpegB64); $err = null; } catch (AiError $e) { $err = $e; }
    check("AI: xe-agent's $type comes back as $status with a message for the person", $err !== null && $err->status === $status && $err->type === $type && $err->getMessage() !== 'x');
}
$agent->answer = ['data' => [
    'reply' => ' Lovely light. ', 'strengths' => ['The low sun shapes the face.', ' ', 7],
    'improvements' => [['title' => 'Busy edge', 'advice' => 'Step left to lose the bin.'], ['title' => 'Nothing said', 'advice' => ''], 'junk'],
    'next_time' => 'Wait for the glance.', 'changes' => [['setting' => 'exposure', 'value' => 1]],
    'suggestions' => [['title' => 'Calmer sky', 'why' => 'Keeps the eye on the face.', 'changes' => [['setting' => 'highlights', 'value' => -400]]]],
], 'effort' => 'medium', 'agent' => 'Opus', 'stop' => 'end'];
$agent->asked = [];
$r = $ai->Feedback('', ['exposure' => 0.5], $jpegB64, ['Shutter' => '1/15'], [['ask' => 'brighter', 'reply' => 'Done.']]);
$asked = $agent->asked[0];
check('AI feedback: its own task and format; the earlier turn, then the picture with its settings and camera, no words needed',
    $asked['task'] === 'photo-feedback' && $asked['opts']['schema'] === Ai::FeedbackSchema() && count($asked['prompt']) === 3
    && $asked['prompt'][2]['content'][0]['data'] === $jpegB64 && str_contains($asked['prompt'][2]['content'][1]['text'], '"exposure":0.5')
    && str_contains($asked['prompt'][2]['content'][1]['text'], '1/15'));
check('AI feedback: empty points dropped, edits only as suggestions (in range), never changes',
    $r['reply'] === 'Lovely light.' && $r['strengths'] === ['The low sun shapes the face.']
    && $r['improvements'] === [['title' => 'Busy edge', 'advice' => 'Step left to lose the bin.']] && $r['next_time'] === 'Wait for the glance.'
    && $r['suggestions'][0]['changes'] == ['highlights' => -100] && !isset($r['changes']) && $r['agent'] === 'Opus', json_encode($r));
$ai->Feedback('Is the horizon too high?', [], $jpegB64);
check('AI feedback: a question goes along, and into the approval window', str_contains($agent->asked[1]['prompt'][0]['content'][1]['text'], 'Is the horizon too high?')
    && str_contains($agent->asked[1]['opts']['summary'], 'Is the horizon too high?'));
try { $ai->Feedback('', [], ''); $ok = false; } catch (InvalidArgumentException) { $ok = true; }
check('AI feedback needs the photo', $ok);

$agent->answer = ['data' => null, 'stop' => 'refusal', 'text' => ''];
try { $ai->Edit('edit', 'warmer', [], $jpegB64); $msg = ''; } catch (RuntimeException $e) { $msg = $e->getMessage(); }
check('AI: a refusal says so', str_contains($msg, 'wouldn\'t'));

$agent->answer = ['data' => ['reply' => 'Importing 4 photos as JPEGs.', 'action' => 'import', 'scope' => 'all', 'format' => 'jpeg', 'quality' => 75, 'scale' => 50,
    'apply_edits' => true, 'folder' => '/should/go'], 'stop' => 'end'];
$agent->asked = [];
$context = ['source' => ['kind' => 'card', 'name' => 'EOS_DIGITAL'], 'counts' => ['all' => 4]];
$r = $ai->Plan('Import all these photos, optimized as jpgs with 75% quality and 50% aspect ratio', $context);
check('AI plan: the batch task, what the person sees where they are', $agent->asked[0]['task'] === 'photo-batch' && str_contains($agent->asked[0]['prompt'], 'EOS_DIGITAL'));
check('AI plan: import as JPEG, 75%, half size, no folder for an import',
    $r['action'] === 'import' && $r['format'] === 'jpeg' && $r['quality'] === 75 && $r['scale'] === 50 && $r['folder'] === '', json_encode($r));
$p = Ai::CleanPlan(['action' => 'export', 'scope' => 'new', 'format' => 'original', 'quality' => 400, 'scale' => -3, 'folder' => '~/Exports'], ['source' => ['kind' => 'library']]);
check('AI plan: exports are JPEGs, "new" only on a card, numbers in range, ~ is home',
    $p['format'] === 'jpeg' && $p['scope'] === 'all' && $p['quality'] === 100 && $p['scale'] === 1 && $p['folder'] === Sources::Home() . '/Exports', json_encode($p));
check('AI plan: a relative folder is dropped (the person picks one)', Ai::CleanPlan(['action' => 'export', 'folder' => 'Exports'])['folder'] === '');
check('AI plan: anything else is "none"', Ai::CleanPlan(['action' => 'delete'])['action'] === 'none');

// A developed JPEG imported: beside the copies, by date, with the photo's time; again = skipped; another file = -2.
$jpegPhoto = $photos[1];
$r = Import::SaveJpeg($jpegPhoto, "$tmp/jpeglib", 'first');
check('SaveJpeg: <name>.jpg in the date folder, the photo\'s time', $r['status'] === 'copied' && str_ends_with($r['to'], '/IMG_0002.jpg')
    && dirname($r['to']) === dirname(Import::Destination($jpegPhoto, "$tmp/jpeglib")) && filemtime($r['to']) === $jpegPhoto['mtime'] && file_get_contents($r['to']) === 'first', json_encode($r2));
check('SaveJpeg again: skipped', Import::SaveJpeg($jpegPhoto, "$tmp/jpeglib", 'second')['status'] === 'skipped');
touch($r['to'], $jpegPhoto['mtime'] - 100);
$r2 = Import::SaveJpeg($jpegPhoto, "$tmp/jpeglib", 'third');
check('SaveJpeg beside a different file: -2, nothing overwritten', str_ends_with($r2['to'], '/IMG_0002-2.jpg') && file_get_contents($r['to']) === 'first', json_encode($r2));
check('no temporary files left', glob(dirname($r['to']) . '/.*tmp') === []);

// endregion

// region Windows (what differs there, checked anywhere)

check('Slashes: backslashes become forward slashes on Windows only',
    Sources::Slashes('E:\\DCIM\\100CANON\\a.CR2', true) === 'E:/DCIM/100CANON/a.CR2' && Sources::Slashes('a\\b', false) === 'a\\b');
check('IsDisk: a whole disk is / or a drive', Sources::IsDisk('/') && Sources::IsDisk('E:/') && Sources::IsDisk('e:') && !Sources::IsDisk('E:/DCIM') && !Sources::IsDisk('/home'));
check('IsAbsolute: /…, C:/… and C:\\…', Sources::IsAbsolute('/a') && Sources::IsAbsolute('C:/a') && Sources::IsAbsolute('C:\\a') && !Sources::IsAbsolute('a/b') && !Sources::IsAbsolute('C:a'));
$drives = Sources::DefaultDrives(true, 'C:');
check('Windows: every drive but Windows\' own may be a card', count($drives) === 25 && !in_array('C:/', $drives, true) && in_array('E:/', $drives, true));
check('elsewhere there are no drives, and Windows has no media folders', Sources::DefaultDrives(false) === [] && Sources::DefaultMediaRoots(true) === []);
putenv('XEPHOTO_MEDIA_ROOTS=C:\\cards;D:\\more');
check('XEPHOTO_MEDIA_ROOTS on Windows: ; between folders, and no drives then', Sources::DefaultMediaRoots(true) === ['C:\\cards', 'D:\\more'] && Sources::DefaultDrives(true) === []);
putenv('XEPHOTO_MEDIA_ROOTS');
// A drive is a card itself: its root holds DCIM.
mkdir("$tmp/drive/DCIM/100TEST", 0775, true);
file_put_contents("$tmp/drive/DCIM/100TEST/A.JPG", Fixtures::Jpeg(Fixtures::Picture(30, 20)));
$asDrive = new Sources($store, [], "$tmp/Pictures/xe-photo", ["$tmp/drive/", "$tmp/no-such-drive/"]);
$found = $asDrive->Cards();
check('a drive with DCIM is a card', count($found) === 1 && $found[0]['path'] === "$tmp/drive" && $found[0]['root'] === "$tmp/drive/DCIM" && $found[0]['name'] === "$tmp/drive", json_encode($found));
$listed = Photos::List($found[0]['root']);
check('its photos are listed with forward slashes and are inside it', count($listed) === 1 && $listed[0]['path'] === "$tmp/drive/DCIM/100TEST/A.JPG"
    && $asDrive->Inside($listed[0]['path']) === $listed[0]['path'] && $asDrive->Inside("$tmp/test.sqlite") === null, json_encode($listed));
$savedHome = getenv('HOME');
putenv('HOME');
putenv('USERPROFILE=C:\\Users\\you');
check('Home on Windows: the profile folder, forward slashes', Sources::Home(true) === 'C:/Users/you', Sources::Home(true));
putenv('USERPROFILE');
putenv("HOME=$savedHome");
check('Card: no eject on Windows, with what to do instead', !XePhoto\Card::CanEject(true) && XePhoto\Card::CanEject(false) && str_contains(XePhoto\Card::WINDOWS_HINT, 'Safely Remove'));
mkdir("$tmp/wintools");
file_put_contents("$tmp/wintools/dcraw_emu.exe", 'x');
check('the decoder on Windows is <name>.exe, found in the app\'s tools folder first', Raw::Find('dcraw_emu', ['', "$tmp/none", "$tmp/wintools\\"], true) === "$tmp/wintools/dcraw_emu.exe"
    && Raw::Find('dcraw_emu', ["$tmp/wintools"], false) === null);
Raw::$tools = ['C:/Users/you/AppData/Roaming/com.acidtumbleweed.xephoto/tools'];
check('the Windows hint names LibRaw and the tools folder', str_contains(Raw::Hint(true), 'libraw.org') && str_contains(Raw::Hint(true), 'xephoto/tools') && Raw::Hint(false) === Raw::INSTALL_HINT);
Raw::$tools = [];

// endregion

echo $fails ? "\n$fails of $count failed.\n"  : "\nAll $count passed.\n";
exit($fails ? 1 : 0);
