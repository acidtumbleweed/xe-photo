<?php

/*
 * xe-photo's front controller: every request that isn't a file in public/ comes here.
 *
 *   GET  /                 the photos of one source (?source=<id>): cards, the library, added folders
 *   GET  /edit             the editor (?source=<id>&p=<path>)
 *   GET  /thumb, /image    a photo's thumbnail, and the picture the editor works on
 *   GET  /raw              a RAW file decoded (?size=half|full): linear 16-bit PPM for the editor's pipeline
 *   GET  /api/sources      the cards in now (the window asks every few seconds)
 *   POST /api/…            edits, templates, import, export, eject, folders, the library's place
 *   GET  /api/ai           whether xe-agent can be used; POST /api/ai/edit, …/feedback, …/plan ask it (src/Ai.php)
 *
 * It runs the same in phpxe-desktop and in a browser (php -S 127.0.0.1:8000 -t public): desktop-only parts check
 * Desktop::IsDesktop(). Every path it's given must be a photo inside a source (Sources::Inside), nothing else.
 */

use Acidtumbleweed\Phpxe\Assembly\AssemblyLoader;
use Acidtumbleweed\Phpxe\Assembly\Pipeline\Import\PhpImporter;
use Phpxe\Desktop\Desktop;
use XePhoto\Ai;
use XePhoto\AiError;
use XePhoto\Card;
use XePhoto\Develop;
use XePhoto\Exif;
use XePhoto\Import;
use XePhoto\Photos;
use XePhoto\Previews;
use XePhoto\Raw;
use XePhoto\Sources;
use XePhoto\Store;
use XePhoto\Templates;

require __DIR__ . '/../vendor/autoload.php';

$desktop = Desktop::IsDesktop();
$dataDir = $desktop ? Desktop::DataDir() : __DIR__ . '/../storage/data';
$cacheDir = $desktop ? Desktop::CacheDir() : __DIR__ . '/../storage/cache';
@mkdir($dataDir, 0775, true);
@mkdir($cacheDir, 0775, true);

$store = new Store($dataDir . '/xe-photo.sqlite');
$library = getenv('XEPHOTO_LIBRARY') ?: rtrim((string)getenv('HOME'), '/') . '/Pictures/xe-photo';
$sources = new Sources($store, Sources::DefaultMediaRoots(), $library);
$previews = new Previews($cacheDir);
$raw = new Raw($cacheDir);
$templates = new Templates($store);
$ai = Ai::ForApp($dataDir);

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);

function json_out(mixed $data, int $status = 200): never
{
    http_response_code($status);
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_SLASHES);
    exit;
}

function body(): array
{
    $data = json_decode((string)file_get_contents('php://input'), true);
    return is_array($data) ? $data : [];
}

function not_found(string $what = 'Not found'): never
{
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    echo $what;
    exit;
}

/** The photo at ?p= / body p, when it's inside a source; else a 404. */
function photo_at(Sources $sources, ?string $p): array
{
    $real = $p === null || $p === '' ? null : $sources->Inside($p);
    $photo = $real === null ? null : Photos::Of($real);
    if ($photo === null)
        not_found('That photo isn\'t in any of your sources (was the card taken out?).');
    return $photo;
}

/** Serves a file with a long cache (its URL changes when it does). */
function send_file(string $file, string $type): never
{
    header('Content-Type: ' . $type);
    header('Content-Length: ' . filesize($file));
    header('Cache-Control: private, max-age=31536000, immutable');
    readfile($file);
    exit;
}

/** How many photos a source has: all, new (not imported, cards only), edited, raw, jpeg. */
function source_counts(array $source, Store $store, Sources $sources): array
{
    $edits = $store->AllEdits();
    $lib = $sources->LibraryPath();
    $c = ['all' => 0, 'new' => 0, 'edited' => 0, 'raw' => 0, 'jpeg' => 0];
    foreach (Photos::List($source['root']) as $p)
    {
        $c['all']++;
        $c['new'] += $source['kind'] === 'card' && !Import::IsImported($p, $lib) ? 1 : 0;
        $c['edited'] += isset($edits[$p['key']]) ? 1 : 0;
        $c[$p['raw'] ? 'raw' : 'jpeg']++;
    }
    return $c;
}

function link_to(string $route, array $query): string
{
    return $route . '?' . http_build_query($query, '', '&', PHP_QUERY_RFC3986);
}

try
{
    // region files

    if ($method === 'GET' && $path === '/thumb')
    {
        $photo = photo_at($sources, $_GET['p'] ?? null);
        send_file($previews->Thumb($photo), 'image/jpeg');
    }

    if ($method === 'GET' && $path === '/image')
    {
        $photo = photo_at($sources, $_GET['p'] ?? null);
        if ($photo['raw'])
        {
            $large = $previews->Large($photo);
            $large === null ? not_found('This RAW file has no preview inside.') : send_file($large, 'image/jpeg');
        }
        $types = ['jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp'];
        send_file($photo['path'], $types[$photo['ext']]);
    }

    if ($method === 'GET' && $path === '/raw')
    {
        $photo = photo_at($sources, $_GET['p'] ?? null);
        if (!$photo['raw'])
            not_found('That isn\'t a RAW file.');
        // Decoding takes a second or two (more for full size), only the first time.
        @set_time_limit(Raw::TIMEOUT + 30);
        send_file($raw->Decoded($photo, ($_GET['size'] ?? 'half') !== 'full'), 'image/x-portable-pixmap');
    }

    // endregion

    // region api

    if ($method === 'GET' && $path === '/api/sources')
        json_out(['signature' => $sources->Signature(), 'cards' => $sources->Cards()]);

    if ($method === 'POST' && $path === '/api/edits')
    {
        $b = body();
        $photo = photo_at($sources, $b['p'] ?? null);
        if ($photo['raw'] && Raw::Decoder() === null)
            json_out(['error' => Raw::INSTALL_HINT], 400);
        $store->SaveEdits($photo['key'], $photo['path'], is_array($b['settings'] ?? null) ? $b['settings'] : null);
        json_out(['ok' => true, 'settings' => $store->Edits($photo['key'])]);
    }

    if ($method === 'POST' && $path === '/api/templates')
    {
        $b = body();
        $t = $templates->Save((string)($b['name'] ?? ''), is_array($b['values'] ?? null) ? $b['values'] : []);
        json_out(['ok' => true, 'template' => $t, 'templates' => $templates->All()]);
    }

    if ($method === 'POST' && $path === '/api/templates/delete')
    {
        $templates->Delete((string)(body()['id'] ?? ''));
        json_out(['ok' => true, 'templates' => $templates->All()]);
    }

    if ($method === 'POST' && $path === '/api/import')
    {
        $b = body();
        $photo = photo_at($sources, $b['p'] ?? null);
        $lib = $sources->LibraryPath();
        json_out(Import::Copy($photo, $lib));
    }

    if ($method === 'POST' && $path === '/api/export')
    {
        $photo = photo_at($sources, $_GET['p'] ?? null);
        // ?to= a file (the editor's Save dialog), or ?dir= a folder (a batch: <name>.jpg, -2… beside others).
        $batch = isset($_GET['dir']);
        $to = $batch ? rtrim((string)$_GET['dir'], '/') . '/x.jpg' : (string)($_GET['to'] ?? '');
        if (!preg_match('/\.jpe?g$/i', $to))
            json_out(['error' => 'Export to a .jpg file.'], 400);
        if ($batch && !is_dir(dirname($to)))
            @mkdir(dirname($to), 0775, true);
        $dir = realpath(dirname($to));
        if ($dir === false || !is_dir($dir) || !is_writable($dir))
            json_out(['error' => 'Can\'t write in ' . dirname($to) . '.'], 400);
        $to = $batch ? Import::Free($dir, pathinfo($photo['name'], PATHINFO_FILENAME), 'jpg') : $dir . '/' . basename($to);
        if (realpath($to) === $photo['path'])
            json_out(['error' => 'That\'s the original: export to a new file, so it stays as it was.'], 400);
        $jpeg = (string)file_get_contents('php://input');
        $info = @getimagesizefromstring($jpeg);
        if (!$info || $info[2] !== IMAGETYPE_JPEG)
            json_out(['error' => 'The edited picture didn\'t arrive whole.'], 400);
        $out = Exif::Carry($photo['path'], $jpeg);
        $tmp = $to . '.xe-photo-export';
        file_put_contents($tmp, $out);
        rename($tmp, $to);
        if ($desktop && !$batch)
            Desktop::Notify('Exported ' . basename($to), Sources::Short($dir));
        json_out(['ok' => true, 'to' => $to, 'size' => Photos::Bytes(strlen($out))]);
    }

    if ($method === 'POST' && $path === '/api/import-jpeg')
    {
        // A developed copy made in the window (batch import as JPEG: another size or quality).
        $photo = photo_at($sources, $_GET['p'] ?? null);
        $jpeg = (string)file_get_contents('php://input');
        $info = @getimagesizefromstring($jpeg);
        if (!$info || $info[2] !== IMAGETYPE_JPEG)
            json_out(['error' => 'The picture didn\'t arrive whole.'], 400);
        json_out(Import::SaveJpeg($photo, $sources->LibraryPath(), Exif::Carry($photo['path'], $jpeg)));
    }

    if ($method === 'GET' && $path === '/api/ai')
        json_out($ai->State());

    if ($method === 'POST' && ($path === '/api/ai/edit' || $path === '/api/ai/feedback'))
    {
        $b = body();
        $photo = photo_at($sources, $b['p'] ?? null);
        @set_time_limit(400);   // xe-agent may ask the person first (up to 5 minutes)
        $info = array_intersect_key(Exif::Info($photo['path']), array_flip(['Camera', 'Lens', 'Focal length', 'Aperture', 'Shutter', 'ISO', 'Taken']));
        $info = ['File' => $photo['name'], 'RAW' => $photo['raw'] ? 'yes' : 'no'] + $info;
        $about = [(string)($b['prompt'] ?? ''), is_array($b['settings'] ?? null) ? $b['settings'] : [], (string)($b['image'] ?? ''),
            $info, is_array($b['history'] ?? null) ? $b['history'] : []];
        try
        {
            json_out($path === '/api/ai/feedback' ? $ai->Feedback(...$about) : $ai->Edit((string)($b['mode'] ?? 'edit'), ...$about));
        }
        catch (AiError $e)
        {
            json_out(['error' => $e->getMessage(), 'type' => $e->type], $e->status);
        }
    }

    if ($method === 'POST' && $path === '/api/ai/plan')
    {
        $b = body();
        $source = $sources->Find((string)($b['source'] ?? '')) ?? throw new InvalidArgumentException('That source isn\'t there.');
        @set_time_limit(400);
        $context = [
            'source' => ['kind' => $source['kind'], 'name' => $source['name']],
            'counts' => source_counts($source, $store, $sources),
            'library' => Sources::Short($sources->LibraryPath()),
            'exports' => Sources::Short($sources->LibraryPath() . '/Exports'),
        ];
        try
        {
            json_out($ai->Plan((string)($b['prompt'] ?? ''), $context));
        }
        catch (AiError $e)
        {
            json_out(['error' => $e->getMessage(), 'type' => $e->type], $e->status);
        }
    }

    if ($method === 'POST' && $path === '/api/eject')
    {
        $card = $sources->Find((string)(body()['source'] ?? ''));
        if ($card === null || $card['kind'] !== 'card')
            json_out(['error' => 'That card isn\'t in.'], 400);
        $error = Card::Eject($card['path']);
        $error === null ? json_out(['ok' => true, 'name' => $card['name']]) : json_out(['error' => $error], 400);
    }

    if ($method === 'POST' && $path === '/api/folders')
        json_out(['ok' => true, 'source' => $sources->AddFolder((string)(body()['path'] ?? ''))]);

    if ($method === 'POST' && $path === '/api/folders/remove')
    {
        $sources->RemoveFolder((string)(body()['id'] ?? ''));
        json_out(['ok' => true]);
    }

    if ($method === 'POST' && $path === '/api/library')
    {
        $sources->SetLibrary((string)(body()['path'] ?? ''));
        json_out(['ok' => true, 'path' => $sources->LibraryPath()]);
    }

    // endregion
}
catch (\InvalidArgumentException | \RuntimeException $e)
{
    json_out(['error' => $e->getMessage()], 400);
}

// region pages

$loader = new AssemblyLoader(__DIR__ . '/../build', new PhpImporter());

/** The sources for the sidebar, the current one marked. */
$sidebar = function (array $current) use ($sources): array {
    $all = $sources->All();
    foreach ($all as &$s)
    {
        $s['url'] = link_to('/', ['source' => $s['id']]);
        $s['active'] = $s['id'] === $current['id'];
        $s['card'] = $s['kind'] === 'card';
        $s['removable'] = $s['kind'] === 'folder';
        $s['missing'] = (bool)($s['missing'] ?? false);
    }
    return [
        'cards' => array_values(array_filter($all, fn($s) => $s['kind'] === 'card')),
        'library' => array_values(array_filter($all, fn($s) => $s['kind'] === 'library'))[0],
        'folders' => array_values(array_filter($all, fn($s) => $s['kind'] === 'folder')),
    ];
};

/** Where the window opens: the first card when one is in, else the library. */
$current = function () use ($sources): array {
    $all = $sources->All();
    return $sources->Find((string)($_GET['source'] ?? '')) ?? $all[0];
};

if ($method === 'GET' && $path === '/')
{
    $source = $current();
    $photos = Photos::List($source['root']);
    $edits = $store->AllEdits();
    $lib = $sources->LibraryPath();
    $isCard = $source['kind'] === 'card';
    $decoder = Raw::Decoder();
    $days = [];
    $counts = ['all' => 0, 'edited' => 0, 'raw' => 0, 'new' => 0];
    foreach ($photos as $p)
    {
        $settings = $edits[$p['key']] ?? null;
        $imported = $isCard && Import::IsImported($p, $lib);
        $tile = [
            'name' => $p['name'],
            'path' => $p['path'],
            'key' => $p['key'],
            'raw' => $p['raw'],
            'edited' => $settings !== null,
            'settings' => $settings === null ? '' : json_encode($settings),
            'imported' => $imported,
            'time' => date('H:i', $p['mtime']),
            'title' => $p['name'] . ' · ' . Photos::Bytes($p['size']) . ' · ' . date('j M Y H:i', $p['mtime']),
            'thumb' => link_to('/thumb', ['p' => $p['path'], 'k' => $p['key']]),
            'image' => link_to('/image', ['p' => $p['path'], 'k' => $p['key']]),
            'rawData' => $p['raw'] && $decoder !== null ? link_to('/raw', ['p' => $p['path'], 'k' => $p['key']]) : '',
            'url' => link_to('/edit', ['source' => $source['id'], 'p' => $p['path']]),
        ];
        $day = date('Y-m-d', $p['mtime']);
        $days[$day] ??= ['label' => date('l j F Y', $p['mtime']), 'photos' => []];
        $days[$day]['photos'][] = $tile;
        $counts['all']++;
        $counts['edited'] += $tile['edited'] ? 1 : 0;
        $counts['raw'] += $p['raw'] ? 1 : 0;
        $counts['new'] += $isCard && !$imported ? 1 : 0;
    }
    // Newest day first; inside a day, in the order they were taken.
    krsort($days);
    $loader->Context('index')
        ->Set('desktop', $desktop)
        ->Set('sidebar', $sidebar($source))
        ->Set('source', $source + ['isCard' => $isCard, 'isLibrary' => $source['kind'] === 'library', 'missing' => !is_dir($source['root'])])
        ->Set('days', array_values($days))
        ->Set('counts', $counts)
        ->Set('libraryShort', Sources::Short($lib))
        ->Set('exportsDir', $lib . '/Exports')
        ->Set('signature', $sources->Signature())
        ->Execute();
    exit;
}

if ($method === 'GET' && $path === '/edit')
{
    $source = $current();
    $photo = photo_at($sources, $_GET['p'] ?? null);
    $list = array_column(Photos::List($source['root']), 'path');
    $at = array_search($photo['path'], $list, true);
    $neighbour = fn(int $i) => isset($list[$i]) ? link_to('/edit', ['source' => $source['id'], 'p' => $list[$i]]) : '';
    $settings = $store->Edits($photo['key']) ?? [];
    @mkdir($sources->LibraryPath() . '/Exports', 0775, true);
    $exif = Exif::Info($photo['path']);
    // RAW files PHP can't read (CR3, RAF…): LibRaw's own reader fills in what's missing.
    if ($photo['raw'] && count($exif) < 3)
        $exif += Raw::Identify($photo['path']);
    $info = ['File' => $photo['name'], 'Size' => Photos::Bytes($photo['size'])] + $exif;
    $decoder = $photo['raw'] ? Raw::Decoder() : null;
    $loader->Context('edit')
        ->Set('desktop', $desktop)
        ->Set('photo', [
            'name' => $photo['name'],
            'path' => $photo['path'],
            'raw' => $photo['raw'],
            // A RAW file is edited from its sensor data when there's a decoder; else only its preview is shown.
            'editable' => !$photo['raw'] || $decoder !== null,
            'rawHint' => $photo['raw'] && $decoder === null ? Raw::INSTALL_HINT : '',
            'rawData' => $decoder === null ? '' : link_to('/raw', ['p' => $photo['path'], 'k' => $photo['key']]),
            'aperture' => preg_match('~^f/([\d.]+)$~', $exif['Aperture'] ?? '', $m) ? (float)$m[1] : 0,
            'image' => link_to('/image', ['p' => $photo['path'], 'k' => $photo['key']]),
            'exportName' => pathinfo($photo['name'], PATHINFO_FILENAME) . '-edit.jpg',
            'exportDir' => $sources->LibraryPath() . '/Exports',
        ])
        ->Set('position', $at === false ? '' : ($at + 1) . ' of ' . count($list))
        ->Set('prev', $at === false ? '' : $neighbour($at - 1))
        ->Set('next', $at === false ? '' : $neighbour($at + 1))
        ->Set('back', link_to('/', ['source' => $source['id']]))
        ->Set('sourceName', $source['name'])
        ->Set('groups', Develop::Groups($settings))
        ->Set('settings', json_encode(Develop::Clean($settings)))
        ->Set('templates', json_encode($templates->All()))
        ->Set('info', array_map(fn($k, $v) => ['label' => $k, 'value' => $v], array_keys($info), $info))
        ->Execute();
    exit;
}

// endregion

not_found();
