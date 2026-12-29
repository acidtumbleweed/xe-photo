<?php

namespace XePhoto;

/** A photo's camera details for people, and carrying a photo's EXIF block over to an exported copy. */
final class Exif
{
    /** ExposureProgram and MeteringMode as EXIF numbers them (0 and 255 = unknown or other: left out). */
    private const MODES = [1 => 'Manual', 'Program', 'Aperture priority', 'Shutter priority', 'Creative', 'Action', 'Portrait', 'Landscape'];
    private const METERING = [1 => 'Average', 'Centre-weighted', 'Spot', 'Multi-spot', 'Pattern', 'Partial'];

    /**
     * A photo's camera details (a row of Photos::List), for the Photo info panel and the AI alike. When PHP can't read a
     * RAW file's exposure (CR3, RAF, ORF, RW2…), LibRaw's own reader fills in what's missing.
     */
    public static function Details(array $photo): array
    {
        $info = self::Info($photo['path']);
        if ($photo['raw'] && !isset($info['Camera'], $info['Shutter'], $info['ISO']))
            $info += Raw::Identify($photo['path']);
        return $info;
    }

    /** Camera, lens, exposure and how it was set, ready to show; missing ones are left out. */
    public static function Info(string $path): array
    {
        $e = function_exists('exif_read_data') ? (@exif_read_data($path) ?: []) : [];
        $num = function ($v): ?float {
            if (is_string($v) && str_contains($v, '/'))
            {
                [$a, $b] = array_map('floatval', explode('/', $v, 2));
                return $b ? $a / $b : null;
            }
            return is_numeric($v) ? (float)$v : null;
        };
        $out = [];
        $camera = trim(($e['Make'] ?? '') . ' ' . ($e['Model'] ?? ''));
        // "Canon Canon EOS R6" → "Canon EOS R6"
        if (!empty($e['Make']) && !empty($e['Model']) && stripos($e['Model'], trim($e['Make'])) === 0)
            $camera = trim($e['Model']);
        if ($camera !== '')
            $out['Camera'] = $camera;
        if (!empty($e['UndefinedTag:0xA434']))
            $out['Lens'] = trim($e['UndefinedTag:0xA434']);
        elseif (!empty($e['LensModel']))
            $out['Lens'] = trim($e['LensModel']);
        $t = $num($e['ExposureTime'] ?? null);
        if ($t)
            $out['Shutter'] = $t >= 1 ? rtrim(rtrim(number_format($t, 1), '0'), '.') . ' s' : '1/' . round(1 / $t) . ' s';
        $f = $num($e['FNumber'] ?? null);
        if ($f)
            $out['Aperture'] = 'f/' . rtrim(rtrim(number_format($f, 1), '0'), '.');
        $iso = $e['ISOSpeedRatings'] ?? $e['PhotographicSensitivity'] ?? null;
        if (is_array($iso))
            $iso = $iso[0] ?? null;
        if ($iso)
            $out['ISO'] = (string)$iso;
        $fl = $num($e['FocalLength'] ?? null);
        if ($fl)
            $out['Focal length'] = round($fl) . ' mm';
        $mode = self::MODES[(int)($e['ExposureProgram'] ?? 0)] ?? null;
        if ($mode !== null)
            $out['Mode'] = $mode;
        $bias = $num($e['ExposureBiasValue'] ?? null);
        if ($bias !== null)
            $out['Exposure compensation'] = (round($bias, 1) == 0 ? '0' : sprintf('%+.1f', $bias)) . ' EV';
        $metering = self::METERING[(int)($e['MeteringMode'] ?? 0)] ?? null;
        if ($metering !== null)
            $out['Metering'] = $metering;
        if (is_int($e['Flash'] ?? null) && !($e['Flash'] & 0x20))   // 0x20 = the camera has no flash
            $out['Flash'] = $e['Flash'] & 1 ? 'Fired' : 'Didn\'t fire';
        if (!empty($e['DateTimeOriginal']))
        {
            $d = \DateTime::createFromFormat('Y:m:d H:i:s', $e['DateTimeOriginal']);
            if ($d)
                $out['Taken'] = $d->format('j M Y, H:i');
        }
        return $out;
    }

    /** The original's EXIF segment (APP1 "Exif"), whole with its marker, or null. */
    public static function Segment(string $jpeg): ?string
    {
        if (!str_starts_with($jpeg, "\xFF\xD8"))
            return null;
        $p = 2;
        $n = strlen($jpeg);
        while ($p + 4 <= $n && $jpeg[$p] === "\xFF")
        {
            $marker = ord($jpeg[$p + 1]);
            if ($marker === 0xDA || $marker === 0xD9)
                break;
            $len = (ord($jpeg[$p + 2]) << 8) | ord($jpeg[$p + 3]);
            if ($marker === 0xE1 && substr($jpeg, $p + 4, 6) === "Exif\0\0")
                return substr($jpeg, $p, 2 + $len);
            $p += 2 + $len;
        }
        return null;
    }

    /**
     * $edited (a JPEG the window made) with the original's EXIF block: the camera details stay with the photo.
     * The picture is already the right way up, so its orientation tag becomes 1, and the window's own JFIF header
     * goes (a file has one or the other).
     */
    public static function Carry(string $originalPath, string $edited): string
    {
        $head = (string)@file_get_contents($originalPath, false, null, 0, 256 * 1024);
        $app1 = self::Segment($head);
        if ($app1 === null || !str_starts_with($edited, "\xFF\xD8"))
            return $edited;
        $app1 = self::Upright($app1);
        $rest = substr($edited, 2);
        // Drop leading APP0 (JFIF) and any EXIF the encoder wrote.
        while (strlen($rest) > 4 && $rest[0] === "\xFF" && in_array(ord($rest[1]), [0xE0, 0xE1], true))
        {
            $len = (ord($rest[2]) << 8) | ord($rest[3]);
            $rest = substr($rest, 2 + $len);
        }
        return "\xFF\xD8" . $app1 . $rest;
    }

    /** The EXIF segment with IFD0's Orientation (0x0112) set to 1, when it has one. */
    public static function Upright(string $app1): string
    {
        $tiff = 10; // FF E1, length (2), "Exif\0\0"
        $order = substr($app1, $tiff, 2);
        if ($order !== 'II' && $order !== 'MM')
            return $app1;
        $u16 = fn(int $at) => unpack($order === 'II' ? 'v' : 'n', substr($app1, $at, 2))[1];
        $u32 = fn(int $at) => unpack($order === 'II' ? 'V' : 'N', substr($app1, $at, 4))[1];
        $ifd = $tiff + $u32($tiff + 4);
        if ($ifd + 2 > strlen($app1))
            return $app1;
        $count = $u16($ifd);
        for ($i = 0; $i < $count; $i++)
        {
            $entry = $ifd + 2 + $i * 12;
            if ($entry + 12 > strlen($app1))
                break;
            if ($u16($entry) === 0x0112)
                return substr_replace($app1, pack($order === 'II' ? 'v' : 'n', 1), $entry + 8, 2);
        }
        return $app1;
    }
}
