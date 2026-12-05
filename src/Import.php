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
}
