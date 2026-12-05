<?php

namespace XePhoto\Tests;

/**
 * Camera-like files for tests and for trying the app without a card: JPEGs with an EXIF block (camera, exposure,
 * orientation) and a larger preview stored after the photo (as cameras do), and a "RAW" file that is a TIFF header,
 * noise and an embedded JPEG preview.
 *   php tests/Fixtures.php <folder>   makes <folder>/CARD/DCIM/100TEST/… (point XEPHOTO_MEDIA_ROOTS at <folder>)
 */
final class Fixtures
{
    /** A colourful test picture: a gradient, a grey ramp and colour patches. */
    public static function Picture(int $w, int $h, int $seed = 0): \GdImage
    {
        $im = imagecreatetruecolor($w, $h);
        for ($y = 0; $y < $h; $y += 2)
            for ($x = 0; $x < $w; $x += 2)
            {
                $r = (int)(255 * $x / $w);
                $g = (int)(255 * $y / $h);
                $b = (int)(128 + 127 * sin(($x + $y + $seed * 40) / 60));
                imagefilledrectangle($im, $x, $y, $x + 1, $y + 1, imagecolorallocate($im, $r, $g, $b));
            }
        for ($i = 0; $i < 8; $i++)
        {
            $v = (int)(255 * $i / 7);
            imagefilledrectangle($im, (int)($i * $w / 8), (int)($h * 0.8), (int)(($i + 1) * $w / 8), $h, imagecolorallocate($im, $v, $v, $v));
        }
        // An arrow pointing up, to see orientation at a glance.
        $white = imagecolorallocate($im, 255, 255, 255);
        imagefilledpolygon($im, [(int)($w / 2), (int)($h * 0.1), (int)($w * 0.4), (int)($h * 0.35), (int)($w * 0.6), (int)($h * 0.35)], $white);
        imagefilledrectangle($im, (int)($w * 0.47), (int)($h * 0.35), (int)($w * 0.53), (int)($h * 0.6), $white);
        return $im;
    }

    public static function Jpeg(\GdImage $im, int $quality = 88): string
    {
        ob_start();
        imagejpeg($im, null, $quality);
        return (string)ob_get_clean();
    }

    /** An EXIF APP1 segment: IFD0 with Make, Model, Orientation, and an Exif IFD with exposure details. */
    public static function ExifSegment(array $o = []): string
    {
        $o += ['make' => 'Testcam', 'model' => 'Testcam X100', 'orientation' => 1, 'exposure' => [1, 250],
            'fnumber' => [28, 10], 'iso' => 400, 'focal' => [35, 1], 'taken' => '2026:12:04 10:30:00'];
        $entries0 = [];
        $entriesE = [];
        $data = '';
        // Offsets are from the TIFF header; IFD0 starts at 8.
        $ascii = fn(string $s) => $s . "\0";
        $n0 = 4;
        $nE = 5;
        $ifd0Size = 2 + 12 * $n0 + 4;
        $exifIfdAt = 8 + $ifd0Size;
        $exifIfdSize = 2 + 12 * $nE + 4;
        $dataAt = $exifIfdAt + $exifIfdSize;
        $add = function (string $bytes) use (&$data, $dataAt): int {
            $at = $dataAt + strlen($data);
            $data .= $bytes . (strlen($bytes) % 2 ? "\0" : '');
            return $at;
        };
        $entry = fn(int $tag, int $type, int $count, string $value) => pack('vvV', $tag, $type, $count) . str_pad($value, 4, "\0");
        $make = $ascii($o['make']);
        $model = $ascii($o['model']);
        $entries0[] = $entry(0x010F, 2, strlen($make), pack('V', $add($make)));
        $entries0[] = $entry(0x0110, 2, strlen($model), pack('V', $add($model)));
        $entries0[] = $entry(0x0112, 3, 1, pack('v', $o['orientation']));
        $entries0[] = $entry(0x8769, 4, 1, pack('V', $exifIfdAt));
        $entriesE[] = $entry(0x829A, 5, 1, pack('V', $add(pack('VV', ...$o['exposure']))));
        $entriesE[] = $entry(0x829D, 5, 1, pack('V', $add(pack('VV', ...$o['fnumber']))));
        $entriesE[] = $entry(0x8827, 3, 1, pack('v', $o['iso']));
        $taken = $ascii($o['taken']);
        $entriesE[] = $entry(0x9003, 2, strlen($taken), pack('V', $add($taken)));
        $entriesE[] = $entry(0x920A, 5, 1, pack('V', $add(pack('VV', ...$o['focal']))));
        $tiff = "II*\0" . pack('V', 8)
            . pack('v', $n0) . implode('', $entries0) . pack('V', 0)
            . pack('v', $nE) . implode('', $entriesE) . pack('V', 0)
            . $data;
        $payload = "Exif\0\0" . $tiff;
        return "\xFF\xE1" . pack('n', strlen($payload) + 2) . $payload;
    }

    /** A camera JPEG: the photo with an EXIF block, and (optionally) a smaller preview JPEG after its end. */
    public static function CameraJpeg(int $w, int $h, array $exif = [], ?int $preview = 1200, int $seed = 0): string
    {
        $im = self::Picture($w, $h, $seed);
        $main = self::Jpeg($im);
        // Put the EXIF block right after SOI (GD wrote a JFIF APP0 there: cameras don't).
        $rest = substr($main, 2);
        if (ord($rest[1]) === 0xE0)
            $rest = substr($rest, 2 + ((ord($rest[2]) << 8) | ord($rest[3])));
        $out = "\xFF\xD8" . self::ExifSegment($exif) . $rest;
        if ($preview)
        {
            $small = imagescale($im, $preview, (int)round($h * $preview / $w));
            $out .= self::Jpeg($small, 80);
        }
        return $out;
    }

    /** A "RAW" file: a TIFF header, sensor-like noise, an embedded preview JPEG, more noise. */
    public static function Raw(int $previewWidth = 1600, int $seed = 0): string
    {
        $noise = fn(int $n) => substr(str_repeat(hash('sha512', "noise$seed", true), (int)ceil($n / 64)), 0, $n);
        $preview = self::Jpeg(self::Picture($previewWidth, (int)($previewWidth * 2 / 3), $seed), 85);
        return "II*\0" . pack('V', 8) . $noise(40000) . $preview . $noise(80000);
    }

    /** A card: <folder>/<name>/DCIM/100TEST with a few photos of each kind, a day apart in time. */
    public static function Card(string $folder, string $name = 'EOS_DIGITAL'): string
    {
        $dir = "$folder/$name/DCIM/100TEST";
        @mkdir($dir, 0775, true);
        $base = strtotime('2026-12-03 09:00:00');
        $files = [
            'IMG_0001.JPG' => [self::CameraJpeg(1800, 1200, [], 1200, 1), $base],
            'IMG_0002.JPG' => [self::CameraJpeg(1800, 1200, ['orientation' => 6], 1200, 2), $base + 600],
            'IMG_0003.CR2' => [self::Raw(1600, 3), $base + 1200],
            'IMG_0004.JPG' => [self::CameraJpeg(1200, 800, ['model' => 'Testcam Mini'], null, 4), $base + 86400],
        ];
        foreach ($files as $file => [$bytes, $time])
        {
            file_put_contents("$dir/$file", $bytes);
            touch("$dir/$file", $time);
        }
        // Things cameras and computers leave that aren't photos.
        file_put_contents("$dir/._IMG_0001.JPG", 'macOS resource fork');
        @mkdir("$folder/$name/MISC", 0775);
        file_put_contents("$folder/$name/MISC/info.txt", 'not a photo');
        return "$folder/$name";
    }
}

if (realpath($argv[0] ?? '') === __FILE__)
{
    $to = $argv[1] ?? null;
    if (!$to)
    {
        fwrite(STDERR, "php tests/Fixtures.php <folder>\n");
        exit(2);
    }
    echo Fixtures::Card($to), "\n";
}
