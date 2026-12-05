<?php

namespace XePhoto;

/**
 * Pictures to show: grid thumbnails and, for RAW files, the largest JPEG preview the camera stored inside the file.
 * Both are cached in the cache folder (keyed by the photo's key, so a changed file gets new ones) with the photo's
 * EXIF orientation applied. Cameras store previews in their JPEGs too, so most thumbnails never decode the full photo.
 */
final class Previews
{
    public const THUMB = 480;
    /** An embedded preview this wide is good enough for a thumbnail. */
    private const ENOUGH = 400;

    public function __construct(private string $cacheDir) {}

    /** The thumbnail's file (made the first time). */
    public function Thumb(array $photo): string
    {
        $file = $this->cacheDir . '/thumbs/' . $photo['key'] . '.jpg';
        if (is_file($file))
            return $file;
        $bytes = (string)file_get_contents($photo['path']);
        $im = null;
        $best = self::Embedded($bytes, $photo['raw'] ? 0 : 2);
        if ($best !== null && ($photo['raw'] || $best['width'] >= self::ENOUGH))
            $im = @imagecreatefromstring(substr($bytes, $best['offset'], $best['length']));
        if (!$im && !$photo['raw'])
            $im = @imagecreatefromstring($bytes);
        unset($bytes);
        if (!$im)
            throw new \RuntimeException("Can't read {$photo['name']}.");
        $im = self::Orient($im, self::Orientation($photo['path']));
        $im = self::Fit($im, self::THUMB);
        self::Save($im, $file, 82);
        return $file;
    }

    /** A RAW file's biggest embedded preview, oriented (made the first time), or null when it has none. */
    public function Large(array $photo): ?string
    {
        $file = $this->cacheDir . '/previews/' . $photo['key'] . '.jpg';
        if (is_file($file))
            return $file;
        $bytes = (string)file_get_contents($photo['path']);
        $best = self::Embedded($bytes, 0);
        if ($best === null)
            return null;
        $jpeg = substr($bytes, $best['offset'], $best['length']);
        unset($bytes);
        $o = self::Orientation($photo['path']);
        if ($o <= 1)
        {
            @mkdir(dirname($file), 0775, true);
            file_put_contents($file . '.tmp', $jpeg);
            rename($file . '.tmp', $file);
            return $file;
        }
        $im = @imagecreatefromstring($jpeg);
        if (!$im)
            return null;
        self::Save(self::Orient($im, $o), $file, 90);
        return $file;
    }

    /**
     * The largest JPEG inside $bytes from $from on: ['offset', 'length', 'width', 'height'], or null.
     * Camera files hold several (a small EXIF thumbnail, a large preview); inside a JPEG's compressed data the bytes
     * FF D8 FF can't occur (FF is always followed by 00 there), so every match starts one, or is inside a segment.
     */
    public static function Embedded(string $bytes, int $from = 0): ?array
    {
        $best = null;
        $pos = $from;
        $tries = 0;
        while ($tries++ < 64 && ($pos = strpos($bytes, "\xFF\xD8\xFF", $pos)) !== false)
        {
            $length = self::JpegLength($bytes, $pos);
            if ($length !== null)
            {
                $info = @getimagesizefromstring(substr($bytes, $pos, min($length, 1 << 20)));
                if ($info && $info[2] === IMAGETYPE_JPEG && ($best === null || $info[0] > $best['width']))
                    $best = ['offset' => $pos, 'length' => $length, 'width' => $info[0], 'height' => $info[1]];
                // A thumbnail inside this one's EXIF is smaller: skip past the whole JPEG.
                $pos += $length;
            }
            else
                $pos += 3;
        }
        return $best;
    }

    /**
     * How long the JPEG starting at $start is, by walking its segments to its end (EOI), or null when it isn't a
     * whole JPEG. Segments carry their length; the compressed data after SOS ends at the first FF that isn't
     * followed by 00 (an escaped FF) or a restart marker (D0–D7).
     */
    public static function JpegLength(string $bytes, int $start): ?int
    {
        $n = strlen($bytes);
        $p = $start + 2;
        while ($p + 2 <= $n)
        {
            if ($bytes[$p] !== "\xFF")
                return null;
            $marker = ord($bytes[$p + 1]);
            if ($marker === 0xFF) { $p++; continue; }           // fill byte
            if ($marker === 0xD9) return $p + 2 - $start;        // EOI
            if ($marker >= 0xD0 && $marker <= 0xD7) { $p += 2; continue; }
            if ($p + 4 > $n)
                return null;
            $len = (ord($bytes[$p + 2]) << 8) | ord($bytes[$p + 3]);
            if ($len < 2)
                return null;
            $p += 2 + $len;
            if ($marker === 0xDA)
            {
                // Entropy-coded data: find the next real marker.
                while (true)
                {
                    $p = strpos($bytes, "\xFF", $p);
                    if ($p === false || $p + 1 >= $n)
                        return null;
                    $next = ord($bytes[$p + 1]);
                    if ($next === 0x00 || ($next >= 0xD0 && $next <= 0xD7) || $next === 0xFF)
                    {
                        $p += $next === 0xFF ? 1 : 2;
                        continue;
                    }
                    break;
                }
            }
        }
        return null;
    }

    /** EXIF orientation 1–8 (1 = as stored). RAW files that are TIFF inside have it too. */
    public static function Orientation(string $path): int
    {
        if (!function_exists('exif_read_data'))
            return 1;
        $exif = @exif_read_data($path, 'IFD0');
        $o = (int)($exif['Orientation'] ?? 1);
        return $o >= 1 && $o <= 8 ? $o : 1;
    }

    public static function Orient(\GdImage $im, int $o): \GdImage
    {
        if (in_array($o, [2, 4, 5, 7], true))
            imageflip($im, IMG_FLIP_HORIZONTAL);
        $angle = match ($o) { 3, 4 => 180, 5, 6 => 270, 7, 8 => 90, default => 0 };
        if ($angle)
        {
            $r = imagerotate($im, $angle, 0);
            if ($r)
                $im = $r;
        }
        return $im;
    }

    public static function Fit(\GdImage $im, int $max): \GdImage
    {
        $w = imagesx($im);
        $h = imagesy($im);
        if (max($w, $h) <= $max)
            return $im;
        $scale = $max / max($w, $h);
        $out = imagescale($im, max(1, (int)round($w * $scale)), max(1, (int)round($h * $scale)), IMG_BICUBIC);
        return $out ?: $im;
    }

    private static function Save(\GdImage $im, string $file, int $quality): void
    {
        @mkdir(dirname($file), 0775, true);
        // A temporary name, then a rename: another worker never serves half a file.
        $tmp = $file . '.' . getmypid() . '.tmp';
        imagejpeg($im, $tmp, $quality);
        rename($tmp, $file);
    }
}
