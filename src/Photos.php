<?php

namespace XePhoto;

/** Finds photos in a folder: the ones we can edit (JPEG, PNG, WebP) and camera RAW files (listed, previewed). */
final class Photos
{
    public const EDITABLE = ['jpg', 'jpeg', 'png', 'webp'];
    public const RAW = ['cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'dng', 'orf', 'rw2', 'raf', 'pef',
        'srw', 'x3f', '3fr', 'iiq', 'rwl', 'erf', 'kdc', 'mef', 'mos'];
    /** A folder this deep or this full is enough: past it, the listing stops (a whole disk by mistake). */
    public const MAX_DEPTH = 8;
    public const MAX_FILES = 20000;

    /** Every photo under $root, oldest first (by the file's time: cameras set it to when the photo was taken). */
    public static function List(string $root): array
    {
        $out = [];
        if (!is_dir($root))
            return $out;
        $it = new \RecursiveIteratorIterator(
            new \RecursiveCallbackFilterIterator(
                // UNIX_PATHS: forward slashes on Windows too, as every path here has (Sources::Slashes).
                new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS | \FilesystemIterator::CURRENT_AS_FILEINFO | \FilesystemIterator::UNIX_PATHS),
                // Hidden files and folders (.Trashes, macOS's ._ copies) are never photos.
                fn(\SplFileInfo $f) => !str_starts_with($f->getFilename(), '.')
            ),
            \RecursiveIteratorIterator::LEAVES_ONLY,
            \RecursiveIteratorIterator::CATCH_GET_CHILD
        );
        $it->setMaxDepth(self::MAX_DEPTH);
        foreach ($it as $f)
        {
            if (!$f->isFile())
                continue;
            $photo = self::Of($f->getPathname(), $f->getSize(), $f->getMTime());
            if ($photo !== null)
                $out[] = $photo;
            if (count($out) >= self::MAX_FILES)
                break;
        }
        usort($out, fn($a, $b) => [$a['mtime'], $a['name']] <=> [$b['mtime'], $b['name']]);
        return $out;
    }

    /** One file as a photo, or null when it isn't one. */
    public static function Of(string $path, ?int $size = null, ?int $mtime = null): ?array
    {
        $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
        $raw = in_array($ext, self::RAW, true);
        if (!$raw && !in_array($ext, self::EDITABLE, true))
            return null;
        $size ??= (int)@filesize($path);
        $mtime ??= (int)@filemtime($path);
        return [
            'path' => $path,
            'name' => basename($path),
            'ext' => $ext,
            'raw' => $raw,
            'size' => $size,
            'mtime' => $mtime,
            'key' => self::Key($path, $size, $mtime),
        ];
    }

    /**
     * Who a photo is, wherever it is: the same file on the card and in the library (imported, with its time kept)
     * has the same key, so its edits follow it.
     */
    public static function Key(string $path, int $size, int $mtime): string
    {
        return substr(sha1(strtolower(basename($path)) . '|' . $size . '|' . $mtime), 0, 24);
    }

    /** "12.4 MB" */
    public static function Bytes(int|float $n): string
    {
        foreach (['B', 'KB', 'MB', 'GB', 'TB'] as $i => $unit)
            if ($n < 1024 ** ($i + 1) || $unit === 'TB')
                return ($i === 0 ? $n : number_format($n / 1024 ** $i, $n < 10 * 1024 ** $i ? 1 : 0)) . ' ' . $unit;
        return (string)$n;
    }
}
