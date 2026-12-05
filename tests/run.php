<?php

// xe-photo's tests: php tests/run.php (or composer test). Plain PHP, a temporary folder, nothing outside it.

require __DIR__ . '/../vendor/autoload.php';
require __DIR__ . '/Fixtures.php';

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

$tmp = sys_get_temp_dir() . '/xe-photo-test-' . getmypid();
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
$js = shell_exec('node --input-type=module -e ' . escapeshellarg("import { DEFAULTS, APERTURES, RANGES, TEMPLATES } from '" . __DIR__ . "/../public/js/develop.js'; console.log(JSON.stringify({ DEFAULTS, APERTURES, RANGES, TEMPLATES }))"));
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
check('AddFolder', $sources->Find($f['id'])['path'] === realpath($lib));
check('a photo in an added folder is Inside', $sources->Inside(Import::Destination($photos[0], $lib)) !== null);
$sources->RemoveFolder($f['id']);
check('RemoveFolder', $sources->Folders() === []);
try { $sources->AddFolder('/'); $ok = false; } catch (InvalidArgumentException) { $ok = true; }
check('a whole disk is refused as a folder', $ok);

// endregion

// region RAW decoding (a fake decoder that takes dcraw's arguments: no LibRaw needed)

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
check('without a decoder, the install hint', $err === Raw::INSTALL_HINT);
putenv('XEPHOTO_RAW_DECODER');

// endregion

echo $fails ? "\n$fails of $count failed.\n" : "\nAll $count passed.\n";
exit($fails ? 1 : 0);
