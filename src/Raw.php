<?php

namespace XePhoto;

/**
 * RAW files developed from the sensor's data: LibRaw's `dcraw_emu` (package libraw-bin) or the classic `dcraw` turns
 * one into a linear 16-bit PPM (camera white balance, sRGB primaries, no brightening, no curve), which the editor
 * develops itself (public/js/develop.js) with the headroom a JPEG doesn't have.
 *
 * Decoded files are cached (`<cache>/raw/<key>-half|full.ppm`): half size for the editor's view, full size for 100%
 * and exports. They're big (6 bytes a pixel), so the cache is kept under MAX_BYTES and FULL_KEEP full-size ones.
 * The decoder only ever writes to its standard output: `dcraw_emu -Z <x>` with anything but "-" writes a file
 * NEXT TO THE PHOTO (a card), so never pass it anything else.
 */
final class Raw
{
    public const MAX_BYTES = 2 * 1024 ** 3;
    public const FULL_KEEP = 4;
    public const TIMEOUT = 180;

    public function __construct(private string $cacheDir) {}

    /**
     * The decoder: ['kind' => 'dcraw_emu'|'dcraw', 'path'] or null. Env XEPHOTO_RAW_DECODER = a program that takes
     * dcraw's arguments (tests), or "none".
     */
    public static function Decoder(): ?array
    {
        $forced = getenv('XEPHOTO_RAW_DECODER');
        if ($forced === 'none')
            return null;
        if ($forced)
            return is_file($forced) && is_executable($forced) ? ['kind' => 'dcraw', 'path' => $forced] : null;
        foreach (['dcraw_emu', 'dcraw'] as $name)
            if ($path = self::Which($name))
                return ['kind' => $name, 'path' => $path];
        return null;
    }

    /** What to install when there's no decoder (shown in the editor). */
    public const INSTALL_HINT = 'Install LibRaw\'s tools to edit RAW files: on Ubuntu or Debian, sudo apt install libraw-bin (then open the photo again).';

    /** The argv that writes $path's image to stdout. */
    public static function Argv(array $decoder, string $path, bool $half): array
    {
        $argv = [$decoder['path'], '-w', '-o', '1', '-4'];
        if ($half)
            $argv[] = '-h';
        // dcraw_emu: "-Z -" = standard output; dcraw: -c.
        array_push($argv, ...($decoder['kind'] === 'dcraw_emu' ? ['-Z', '-'] : ['-c']));
        $argv[] = $path;
        return $argv;
    }

    /** The decoded PPM (made the first time), or throws with what went wrong. */
    public function Decoded(array $photo, bool $half): string
    {
        $decoder = self::Decoder() ?? throw new \RuntimeException(self::INSTALL_HINT);
        $file = $this->cacheDir . '/raw/' . $photo['key'] . ($half ? '-half' : '-full') . '.ppm';
        if (is_file($file))
        {
            @touch($file);
            return $file;
        }
        @mkdir(dirname($file), 0775, true);
        $tmp = $file . '.' . getmypid() . '.tmp';
        $err = '';
        $code = self::Run(self::Argv($decoder, $photo['path'], $half), $tmp, $err);
        $head = (string)@file_get_contents($tmp, false, null, 0, 64);
        if ($code !== 0 || self::Header($head) === null)
        {
            @unlink($tmp);
            $why = trim(preg_replace('/\s+/', ' ', $err));
            throw new \RuntimeException("{$photo['name']} couldn't be decoded" . ($why !== '' ? ": $why" : '') . '.');
        }
        rename($tmp, $file);
        $this->Prune($file);
        return $file;
    }

    /** ['width', 'height', 'max', 'offset'] of a binary PPM (P6), or null. */
    public static function Header(string $head): ?array
    {
        if (!preg_match('/^P6\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+(\d+)\s/', $head, $m))
            return null;
        return ['width' => (int)$m[1], 'height' => (int)$m[2], 'max' => (int)$m[3], 'offset' => strlen($m[0])];
    }

    /** Camera details from LibRaw's raw-identify, for files PHP's EXIF reader can't read (CR3, RAF…). */
    public static function Identify(string $path): array
    {
        $tool = self::Which('raw-identify');
        if ($tool === null || getenv('XEPHOTO_RAW_DECODER'))
            return [];
        $err = '';
        return self::Identified(self::Capture([$tool, '-v', $path], $err, 20));
    }

    /**
     * What `raw-identify -v` printed, as Exif::Info shows it. Its mode and metering numbers are each maker's own codes,
     * so they're left out.
     */
    public static function Identified(string $out): array
    {
        $info = [];
        foreach (['Camera' => '/^Camera:\s*(.+?)(?:\s+ID:.*)?$/m', 'Lens' => '/^\tLens:[ \t]*(\S.*)$/m', 'Aperture' => '/^Aperture:\s*(f\/[\d.]+)/m',
                     'Shutter' => '/^Shutter:\s*([\d\/.]+)/m', 'ISO' => '/^ISO speed:\s*(\d+)/m',
                     'Focal length' => '/^Focal length:\s*([\d.]+)\s*mm/m'] as $label => $re)
            if (preg_match($re, $out, $m) && !in_array($m[1], ['f/0.0', '0.0'], true))
                $info[$label] = match ($label) {
                    'Shutter' => (str_starts_with($m[1], '1/') ? '1/' . round((float)substr($m[1], 2)) : rtrim(rtrim($m[1], '0'), '.')) . ' s',
                    'Focal length' => round((float)$m[1]) . ' mm',
                    'Aperture' => 'f/' . rtrim(rtrim(substr($m[1], 2), '0'), '.'),
                    default => trim($m[1]),
                };
        // "Fri Dec  4 10:30:00 2026": the camera's own clock; the year is 1970 (or 1969) when it isn't known.
        if (preg_match('/^Timestamp:\s*\w+ (\w+ +\d+ [\d:]+ \d+)/m', $out, $m)
            && ($d = \DateTime::createFromFormat('M j H:i:s Y', preg_replace('/ +/', ' ', $m[1]))) && (int)$d->format('Y') > 1970)
            $info['Taken'] = $d->format('j M Y, H:i');
        return $info;
    }

    /** Keeps the cache under MAX_BYTES and FULL_KEEP full-size files (oldest used go first), never $keep. */
    public function Prune(?string $keep = null): void
    {
        $files = [];
        foreach (glob($this->cacheDir . '/raw/*.ppm') ?: [] as $f)
            if ($f !== $keep && ($st = @stat($f)))
                $files[] = ['file' => $f, 'size' => $st['size'], 'used' => max($st['mtime'], $st['atime']), 'full' => str_ends_with($f, '-full.ppm')];
        usort($files, fn($a, $b) => $b['used'] <=> $a['used']);
        $total = $keep !== null ? (int)@filesize($keep) : 0;
        $full = $keep !== null && str_ends_with($keep, '-full.ppm') ? 1 : 0;
        foreach ($files as $f)
        {
            $full += $f['full'] ? 1 : 0;
            $total += $f['size'];
            if ($total > self::MAX_BYTES || ($f['full'] && $full > self::FULL_KEEP))
            {
                @unlink($f['file']);
                $total -= $f['size'];
                $full -= $f['full'] ? 1 : 0;
            }
        }
        // Half-written ones a crash left behind.
        foreach (glob($this->cacheDir . '/raw/*.tmp') ?: [] as $f)
            if (@filemtime($f) < time() - 3600)
                @unlink($f);
    }

    // region programs

    private static function Which(string $name): ?string
    {
        foreach (explode(':', (string)getenv('PATH') ?: '/usr/local/bin:/usr/bin:/bin') as $dir)
            if ($dir !== '' && is_file("$dir/$name") && is_executable("$dir/$name"))
                return "$dir/$name";
        foreach (['/usr/bin', '/usr/local/bin'] as $dir)
            if (is_file("$dir/$name") && is_executable("$dir/$name"))
                return "$dir/$name";
        return null;
    }

    /** Runs $argv (no shell) with stdout into $outFile; returns the exit code, stderr in $err. */
    private static function Run(array $argv, string $outFile, string &$err): int
    {
        $p = proc_open($argv, [0 => ['file', '/dev/null', 'r'], 1 => ['file', $outFile, 'w'], 2 => ['pipe', 'w']], $pipes);
        if (!is_resource($p))
            return -1;
        $err = self::Drain($p, $pipes[2], self::TIMEOUT);
        return proc_close($p);
    }

    private static function Capture(array $argv, string &$err, int $timeout): string
    {
        $p = proc_open($argv, [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        if (!is_resource($p))
            return '';
        $out = self::Drain($p, $pipes[1], $timeout, $pipes[2], $err);
        proc_close($p);
        return $out;
    }

    /** Reads a pipe (and an optional second one) until the program ends or $timeout seconds pass (then it's killed). */
    private static function Drain($proc, $pipe, int $timeout, $pipe2 = null, ?string &$out2 = null): string
    {
        $out = '';
        $out2 = '';
        $end = microtime(true) + $timeout;
        $open = array_filter([$pipe, $pipe2]);
        foreach ($open as $s)
            stream_set_blocking($s, false);
        while ($open && microtime(true) < $end)
        {
            $r = array_values($open);
            $w = $e = null;
            if (@stream_select($r, $w, $e, 0, 200000) === false)
                break;
            foreach ($r as $s)
            {
                $chunk = fread($s, 65536);
                if ($chunk === '' || $chunk === false)
                {
                    if (feof($s))
                        $open = array_filter($open, fn($o) => $o !== $s);
                    continue;
                }
                if ($s === $pipe)
                    $out .= strlen($out) < 1 << 20 ? $chunk : '';
                else
                    $out2 .= strlen($out2) < 1 << 16 ? $chunk : '';
            }
        }
        if ($open)
            proc_terminate($proc, 9);
        foreach ([$pipe, $pipe2] as $s)
            if ($s)
                @fclose($s);
        return $out;
    }

    // endregion
}
