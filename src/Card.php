<?php

namespace XePhoto;

/**
 * Taking a card out safely: the desktop's own eject (gio), else umount. Fixed programs and arguments, no shell.
 * Not on Windows (`CanEject`): it has no program for it, so the button isn't shown and Windows' own
 * "Safely Remove Hardware" is the way.
 */
final class Card
{
    /** What to do instead where the app can't eject. */
    public const WINDOWS_HINT = 'Eject it from Windows: the Safely Remove Hardware icon by the clock, or right-click the drive in File Explorer.';

    /** Whether this system has a way to eject from here. */
    public static function CanEject(?bool $windows = null): bool
    {
        return !($windows ?? PHP_OS_FAMILY === 'Windows');
    }

    /** null when it's out, else why not. */
    public static function Eject(string $mount): ?string
    {
        if (!self::CanEject())
            return self::WINDOWS_HINT;
        $errors = [];
        foreach ([['gio', 'mount', '-e', $mount], ['udisksctl', 'unmount', '-p', self::Device($mount) ?? ''], ['umount', $mount]] as $cmd)
        {
            if (in_array('', $cmd, true))
                continue;
            [$code, $err] = self::Run($cmd);
            if ($code === 0 && !self::Mounted($mount))
                return null;
            if ($err !== '')
                $errors[] = $err;
        }
        return $errors ? trim(end($errors)) : 'It couldn\'t be ejected.';
    }

    private static function Mounted(string $mount): bool
    {
        foreach (@file('/proc/mounts') ?: [] as $line)
        {
            $parts = explode(' ', $line);
            if (isset($parts[1]) && stripcslashes($parts[1]) === $mount)
                return true;
        }
        return false;
    }

    /** "block_devices/sdb1" for udisksctl -p, from /proc/mounts. */
    private static function Device(string $mount): ?string
    {
        foreach (@file('/proc/mounts') ?: [] as $line)
        {
            $parts = explode(' ', $line);
            if (isset($parts[1]) && stripcslashes($parts[1]) === $mount && str_starts_with($parts[0], '/dev/'))
                return 'block_devices/' . basename($parts[0]);
        }
        return null;
    }

    private static function Run(array $cmd): array
    {
        $p = @proc_open($cmd, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        if (!is_resource($p))
            return [127, ''];
        stream_get_contents($pipes[1]);
        $err = (string)stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        return [proc_close($p), $err];
    }
}
