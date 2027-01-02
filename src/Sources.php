<?php

namespace XePhoto;

/**
 * Where photos come from: memory cards (found by themselves when the desktop mounts them), the library
 * (where imports go) and folders the person adds. Every path the app reads must be inside one of them (`Inside`).
 *
 * Paths are kept with forward slashes everywhere (`Real`, `Slashes`): Windows takes them, and its own backslashes
 * would break every comparison and every name cut at a "/".
 */
final class Sources
{
    /**
     * @param string[] $mediaRoots folders whose sub-folders are mounted disks (/media/<you>, /run/media/<you>)
     * @param string[] $drives disks themselves (Windows: "E:/", "F:/"…)
     */
    public function __construct(
        private Store $store,
        private array $mediaRoots,
        private string $defaultLibrary,
        private array $drives = [],
    ) {}

    /**
     * The usual places Linux desktops mount removable disks (none on Windows: see DefaultDrives).
     * XEPHOTO_MEDIA_ROOTS (a list, ":" between them, ";" on Windows) replaces them.
     */
    public static function DefaultMediaRoots(?bool $windows = null): array
    {
        $windows ??= PHP_OS_FAMILY === 'Windows';
        $env = getenv('XEPHOTO_MEDIA_ROOTS');
        if ($env !== false && $env !== '')
            return array_values(array_filter(explode($windows ? ';' : ':', $env)));
        if ($windows)
            return [];
        $user = getenv('USER') ?: basename((string)getenv('HOME'));
        return ["/media/$user", "/run/media/$user", '/media'];
    }

    /**
     * Windows: every drive letter but the one Windows is on ($system, "C:"), since a card is a drive there. Letters
     * without a disk cost nothing to ask about. None elsewhere, or when XEPHOTO_MEDIA_ROOTS names the places.
     */
    public static function DefaultDrives(?bool $windows = null, ?string $system = null): array
    {
        $windows ??= PHP_OS_FAMILY === 'Windows';
        $env = getenv('XEPHOTO_MEDIA_ROOTS');
        if (!$windows || ($env !== false && $env !== ''))
            return [];
        $system = strtoupper(substr($system ?? (getenv('SystemDrive') ?: 'C:'), 0, 1));
        $out = [];
        foreach (range('A', 'Z') as $letter)
            if ($letter !== $system)
                $out[] = "$letter:/";
        return $out;
    }

    /** $path with forward slashes (on Windows, where realpath() and the file dialogs give backslashes). */
    public static function Slashes(string $path, ?bool $windows = null): string
    {
        return ($windows ?? PHP_OS_FAMILY === 'Windows') ? str_replace('\\', '/', $path) : $path;
    }

    /** realpath() with forward slashes, or false. */
    public static function Real(string $path): string|false
    {
        $real = realpath($path);
        return $real === false ? false : self::Slashes($real);
    }

    /** The person's home folder (HOME; USERPROFILE on Windows), forward slashes, no slash at its end. */
    public static function Home(?bool $windows = null): string
    {
        $windows ??= PHP_OS_FAMILY === 'Windows';
        $home = (string)getenv('HOME');
        if ($home === '' && $windows)
            $home = (string)getenv('USERPROFILE');
        return rtrim(self::Slashes($home, $windows), '/');
    }

    /** Whether $path (forward slashes) is a whole disk: "/", or "E:" / "E:/". */
    public static function IsDisk(string $path): bool
    {
        return $path === '/' || preg_match('~^[A-Za-z]:/?$~', $path) === 1;
    }

    /** Whether $path starts at a root: "/…", or "C:/…" and "C:\\…". */
    public static function IsAbsolute(string $path): bool
    {
        return str_starts_with($path, '/') || preg_match('~^[A-Za-z]:[/\\\\]~', $path) === 1;
    }

    /** Mounted disks with a DCIM folder (every camera writes one). */
    public function Cards(): array
    {
        $cards = [];
        $mounts = [];
        foreach ($this->mediaRoots as $root)
            foreach (@scandir($root) ?: [] as $name)
                if ($name[0] !== '.')
                    $mounts[] = [$name, rtrim($root, '/') . '/' . $name];
        foreach ($this->drives as $drive)
            $mounts[] = [rtrim($drive, '/'), $drive];
        foreach ($mounts as [$name, $mount])
        {
            $dcim = self::Dcim($mount);
            if ($dcim === null)
                continue;
            $real = self::Real($mount) ?: $mount;
            if (isset($cards[$real]))
                continue;
            $total = @disk_total_space($real) ?: 0;
            $free = @disk_free_space($real) ?: 0;
            $cards[$real] = [
                'id' => 'card-' . substr(sha1($real), 0, 10),
                'kind' => 'card',
                'name' => $name,
                'path' => $real,
                'root' => $dcim,
                'detail' => $total ? Photos::Bytes($total - $free) . ' of ' . Photos::Bytes($total) . ' used' : '',
            ];
        }
        return array_values($cards);
    }

    private static function Dcim(string $mount): ?string
    {
        $mount = rtrim($mount, '/');
        foreach (['DCIM', 'dcim'] as $d)
            if (@is_dir("$mount/$d"))
                return self::Real("$mount/$d") ?: "$mount/$d";
        return null;
    }

    /** The library: where imports go (setting `library`, else ~/Pictures/xe-photo). */
    public function LibraryPath(): string
    {
        return $this->store->Get('library') ?: $this->defaultLibrary;
    }

    public function Library(): array
    {
        $path = $this->LibraryPath();
        return ['id' => 'library', 'kind' => 'library', 'name' => 'Library', 'path' => $path, 'root' => $path,
            'detail' => self::Short($path)];
    }

    public function SetLibrary(string $path): void
    {
        $real = self::Real($path);
        if ($real === false || !is_dir($real) || !is_writable($real))
            throw new \InvalidArgumentException("$path isn't a folder this app can write to.");
        $this->store->Set('library', $real);
    }

    /** Folders the person added. */
    public function Folders(): array
    {
        $out = [];
        foreach ($this->store->Get('folders', []) as $path)
            $out[] = ['id' => 'folder-' . substr(sha1($path), 0, 10), 'kind' => 'folder', 'name' => basename($path) ?: $path,
                'path' => $path, 'root' => $path, 'detail' => self::Short($path), 'missing' => !is_dir($path)];
        return $out;
    }

    public function AddFolder(string $path): array
    {
        $real = self::Real($path);
        if ($real === false || !is_dir($real))
            throw new \InvalidArgumentException("$path isn't a folder.");
        if (self::IsDisk($real) || $real === self::Real(self::Home()))
            throw new \InvalidArgumentException('Pick the folder your photos are in, not a whole disk or home folder.');
        $folders = $this->store->Get('folders', []);
        if (!in_array($real, $folders, true))
            $folders[] = $real;
        $this->store->Set('folders', $folders);
        return $this->Find('folder-' . substr(sha1($real), 0, 10));
    }

    public function RemoveFolder(string $id): void
    {
        $this->store->Set('folders', array_values(array_filter(
            $this->store->Get('folders', []),
            fn($p) => 'folder-' . substr(sha1($p), 0, 10) !== $id
        )));
    }

    /** Cards first (they're why you opened the app), then the library, then folders. */
    public function All(): array
    {
        return [...$this->Cards(), $this->Library(), ...$this->Folders()];
    }

    public function Find(string $id): ?array
    {
        foreach ($this->All() as $s)
            if ($s['id'] === $id)
                return $s;
        return null;
    }

    /** Changes when a card comes or goes: the window polls it. */
    public function Signature(): string
    {
        return sha1(implode("\n", array_column($this->Cards(), 'path')));
    }

    /** $path's real path when it's a file inside one of the sources, else null. Nothing else is ever read. */
    public function Inside(string $path): ?string
    {
        $real = self::Real($path);
        if ($real === false || !is_file($real))
            return null;
        foreach ($this->All() as $s)
        {
            $root = self::Real($s['root']);
            if ($root !== false && str_starts_with($real, rtrim($root, '/') . '/'))
                return $real;
        }
        return null;
    }

    /** /home/you/Pictures → ~/Pictures */
    public static function Short(string $path): string
    {
        $home = self::Home();
        $path = self::Slashes($path);
        return $home !== '' && str_starts_with($path, $home . '/') ? '~' . substr($path, strlen($home)) : $path;
    }
}
