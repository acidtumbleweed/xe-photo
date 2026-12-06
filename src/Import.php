<?php

namespace XePhoto;

/**
 * Copies photos from a card into the library: <library>/<year>/<year-month-day>/<name>, by the day the photo was
 * taken (its file time), keeping that time so the copy has the same key (and the same edits). A file already there
 * with the same size counts as imported; a different file with the same name gets "-2", "-3"….
 */
final class Import
{
    public static function Destination(array $photo, string $library): string
    {
        $day = date('Y-m-d', $photo['mtime']);
        return rtrim($library, '/') . '/' . substr($day, 0, 4) . '/' . $day . '/' . $photo['name'];
    }

    public static function IsImported(array $photo, string $library): bool
    {
        $to = self::Destination($photo, $library);
        return is_file($to) && filesize($to) === $photo['size'];
    }

    /** ['status' => 'copied'|'skipped', 'to' => path]. Throws when it can't copy. */
    public static function Copy(array $photo, string $library): array
    {
        $to = self::Destination($photo, $library);
        if (is_file($to) && filesize($to) === $photo['size'])
            return ['status' => 'skipped', 'to' => $to];
        $dir = dirname($to);
        if (!is_dir($dir) && !@mkdir($dir, 0775, true))
            throw new \RuntimeException("Can't make $dir.");
        $stem = pathinfo($photo['name'], PATHINFO_FILENAME);
        $ext = pathinfo($photo['name'], PATHINFO_EXTENSION);
        for ($i = 2; is_file($to); $i++)
            $to = "$dir/$stem-$i.$ext";
        // A temporary name, then a rename: a card pulled out mid-copy never leaves half a photo in the library.
        $tmp = "$dir/.$stem.xe-photo-import";
        if (!@copy($photo['path'], $tmp) || filesize($tmp) !== $photo['size'])
        {
            @unlink($tmp);
            throw new \RuntimeException("Couldn't copy {$photo['name']} (was the card removed?).");
        }
        touch($tmp, $photo['mtime']);
        rename($tmp, $to);
        return ['status' => 'copied', 'to' => $to];
    }

    /**
     * Imports a developed JPEG of $photo (made in the window: another size, quality or format): into the same date
     * folder as a copy, as <name>.jpg (-2, -3… beside a different file of that name), with the photo's time. One
     * already there with the photo's time counts as imported (it's skipped).
     * ['status' => 'copied'|'skipped', 'to' => path]
     */
    public static function SaveJpeg(array $photo, string $library, string $jpeg): array
    {
        $dir = dirname(self::Destination($photo, $library));
        $stem = pathinfo($photo['name'], PATHINFO_FILENAME);
        $to = "$dir/$stem.jpg";
        clearstatcache(true, $to);
        if (is_file($to) && filemtime($to) === $photo['mtime'])
            return ['status' => 'skipped', 'to' => $to];
        if (!is_dir($dir) && !@mkdir($dir, 0775, true))
            throw new \RuntimeException("Can't make $dir.");
        $to = self::Free($dir, $stem, 'jpg');
        self::Write($to, $jpeg);
        touch($to, $photo['mtime']);
        return ['status' => 'copied', 'to' => $to];
    }

    /** "$dir/$stem.$ext", or with -2, -3… when that's taken. */
    public static function Free(string $dir, string $stem, string $ext): string
    {
        $to = "$dir/$stem.$ext";
        for ($i = 2; file_exists($to); $i++)
            $to = "$dir/$stem-$i.$ext";
        return $to;
    }

    /** Writes to a temporary name, then renames: nothing half-written is ever seen under the real name. */
    public static function Write(string $to, string $bytes): void
    {
        $tmp = dirname($to) . '/.' . basename($to) . '.xe-photo-tmp';
        if (@file_put_contents($tmp, $bytes) !== strlen($bytes))
        {
            @unlink($tmp);
            throw new \RuntimeException("Couldn't write " . basename($to) . ' (is the disk full?).');
        }
        rename($tmp, $to);
    }
}
