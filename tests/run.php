<?php

// xe-photo's tests: php tests/run.php (or composer test). Plain PHP, a temporary folder, nothing outside it.

require __DIR__ . '/../vendor/autoload.php';
require __DIR__ . '/Fixtures.php';

use XePhoto\Develop;
use XePhoto\Exif;
use XePhoto\Import;
use XePhoto\Photos;
use XePhoto\Previews;
use XePhoto\Sources;
use XePhoto\Store;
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
check('Develop groups: Light then Colour', array_column(Develop::Groups([]), 'name') === ['Light', 'Colour']);

$store->Set('folders', []);
$f = $sources->AddFolder($lib);
check('AddFolder', $sources->Find($f['id'])['path'] === realpath($lib));
check('a photo in an added folder is Inside', $sources->Inside(Import::Destination($photos[0], $lib)) !== null);
$sources->RemoveFolder($f['id']);
check('RemoveFolder', $sources->Folders() === []);
try { $sources->AddFolder('/'); $ok = false; } catch (InvalidArgumentException) { $ok = true; }
check('a whole disk is refused as a folder', $ok);

// endregion

echo $fails ? "\n$fails of $count failed.\n" : "\nAll $count passed.\n";
exit($fails ? 1 : 0);
