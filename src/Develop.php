<?php

namespace XePhoto;

/**
 * The editor's sliders: names, ranges and defaults. The image work itself happens in the window
 * (public/js/develop.js), which reads the same list from the page, so a slider is added here only.
 */
final class Develop
{
    /** key => [label, group, min, max, step, default] */
    public const SLIDERS = [
        'exposure' => ['Exposure', 'Light', -3, 3, 0.05, 0],
        'contrast' => ['Contrast', 'Light', -100, 100, 1, 0],
        'highlights' => ['Highlights', 'Light', -100, 100, 1, 0],
        'shadows' => ['Shadows', 'Light', -100, 100, 1, 0],
        'temperature' => ['Temperature', 'Colour', -100, 100, 1, 0],
        'tint' => ['Tint', 'Colour', -100, 100, 1, 0],
        'saturation' => ['Saturation', 'Colour', -100, 100, 1, 0],
    ];

    /** Only known sliders, as numbers inside their ranges. */
    public static function Clean(array $settings): array
    {
        $out = [];
        foreach (self::SLIDERS as $key => [, , $min, $max, , $default])
        {
            $v = $settings[$key] ?? $default;
            $v = is_numeric($v) ? (float)$v : (float)$default;
            $out[$key] = round(max($min, min($max, $v)), 2);
        }
        return $out;
    }

    public static function IsDefault(array $settings): bool
    {
        foreach (self::SLIDERS as $key => $s)
            if (abs(($settings[$key] ?? $s[5]) - $s[5]) > 1e-9)
                return false;
        return true;
    }

    /** The sliders for the page, grouped: [['name' => 'Light', 'sliders' => [...]], ...]. */
    public static function Groups(array $settings): array
    {
        $settings = self::Clean($settings);
        $groups = [];
        foreach (self::SLIDERS as $key => [$label, $group, $min, $max, $step, $default])
            $groups[$group][] = [
                'key' => $key, 'label' => $label, 'min' => $min, 'max' => $max, 'step' => $step,
                'default' => $default, 'value' => $settings[$key],
            ];
        return array_map(fn($name, $sliders) => ['name' => $name, 'sliders' => $sliders], array_keys($groups), $groups);
    }
}
