<?php

namespace XePhoto;

/**
 * The editor's settings: names, ranges and defaults. The image work itself happens in the window
 * (public/js/develop.js, whose DEFAULTS must hold the same keys and defaults: a test compares them).
 */
final class Develop
{
    /**
     * key => [label, group, min, max, step, default, kind]. kind '' = a slider; 'hidden' = set by a tool (the white
     * balance picker, the focus point), never a slider; 'stops' = a slider over APERTURES (the value is the index).
     */
    public const SLIDERS = [
        'exposure' => ['Exposure', 'Light', -5, 5, 0.05, 0, ''],
        'brightness' => ['Brightness', 'Light', -100, 100, 1, 0, ''],
        'contrast' => ['Contrast', 'Light', -100, 100, 1, 0, ''],
        'highlights' => ['Highlights', 'Light', -100, 100, 1, 0, ''],
        'shadows' => ['Shadows', 'Light', -100, 100, 1, 0, ''],
        'whites' => ['Whites', 'Light', -100, 100, 1, 0, ''],
        'blacks' => ['Blacks', 'Light', -100, 100, 1, 0, ''],

        'temperature' => ['Temperature', 'Colour', -100, 100, 1, 0, ''],
        'tint' => ['Tint', 'Colour', -100, 100, 1, 0, ''],
        'vibrance' => ['Vibrance', 'Colour', -100, 100, 1, 0, ''],
        'saturation' => ['Saturation', 'Colour', -100, 100, 1, 0, ''],
        'toning' => ['Toning', 'Colour', 0, 100, 1, 0, ''],
        'toning_hue' => ['Hue', 'Colour', 0, 360, 1, 38, ''],
        'wb_r' => ['Red balance', 'Colour', 0.25, 4, 0.0001, 1, 'hidden'],
        'wb_b' => ['Blue balance', 'Colour', 0.25, 4, 0.0001, 1, 'hidden'],

        'clarity' => ['Clarity', 'Detail', -100, 100, 1, 0, ''],
        'sharpen' => ['Sharpening', 'Detail', 0, 150, 1, 0, ''],
        'sharpen_radius' => ['Radius', 'Detail', 0.5, 3, 0.1, 1, ''],
        'sharpen_masking' => ['Masking', 'Detail', 0, 100, 1, 0, ''],
        'noise' => ['Noise reduction', 'Detail', 0, 100, 1, 0, ''],
        'noise_colour' => ['Colour noise', 'Detail', 0, 100, 1, 0, ''],

        'aperture' => ['Aperture', 'Lens', 0, 10, 1, 0, 'stops'],
        'focus_size' => ['In focus', 'Lens', 0, 100, 1, 30, ''],
        'focus_x' => ['Focus x', 'Lens', 0, 1, 0.0001, 0.5, 'hidden'],
        'focus_y' => ['Focus y', 'Lens', 0, 1, 0.0001, 0.5, 'hidden'],
        'vignette' => ['Vignette', 'Lens', -100, 100, 1, 0, ''],
        'vignette_mid' => ['Midpoint', 'Lens', 0, 100, 1, 50, ''],
        'vignette_feather' => ['Feather', 'Lens', 0, 100, 1, 50, ''],
        'grain' => ['Grain', 'Lens', 0, 100, 1, 0, ''],
    ];

    /** The Aperture slider's stops: 0 = as shot (no blur added), then wider and wider. Keep develop.js's in step. */
    public const APERTURES = [0, 16, 11, 8, 5.6, 4, 2.8, 2, 1.4, 1.2, 0.95];

    /**
     * Only known settings, as numbers inside their ranges (older edits get the new ones' defaults), plus the
     * template the photo uses: ['name', 'amount' 1..100, 'values' => a copy of its values] (develop.js resolve()).
     */
    public static function Clean(array $settings): array
    {
        $out = [];
        foreach (self::SLIDERS as $key => [, , $min, $max, $step, $default])
        {
            $v = $settings[$key] ?? $default;
            $v = is_numeric($v) && is_finite((float)$v) ? (float)$v : (float)$default;
            $out[$key] = round(max($min, min($max, $v)), $step < 0.01 ? 4 : 2);
        }
        $t = $settings['template'] ?? null;
        if (is_array($t) && is_numeric($t['amount'] ?? null) && (float)$t['amount'] > 0)
        {
            $values = self::TemplateValues(is_array($t['values'] ?? null) ? $t['values'] : []);
            if ($values)
                $out['template'] = [
                    'name' => mb_substr(trim((string)($t['name'] ?? '')), 0, 60),
                    'amount' => round(min(100, (float)$t['amount']), 2),
                    'values' => $values,
                ];
        }
        return $out;
    }

    /** A template's values: known settings only, within range, never one set by a tool on the photo. */
    public static function TemplateValues(array $values): array
    {
        $out = [];
        foreach ($values as $key => $v)
        {
            $s = self::SLIDERS[$key] ?? null;
            if ($s === null || $s[6] === 'hidden' || !is_numeric($v) || !is_finite((float)$v))
                continue;
            $out[$key] = round(max($s[2], min($s[3], (float)$v)), $s[4] < 0.01 ? 4 : 2);
        }
        return $out;
    }

    public static function IsDefault(array $settings): bool
    {
        if (isset($settings['template']))
            return false;
        foreach (self::SLIDERS as $key => $s)
            if (abs(($settings[$key] ?? $s[5]) - $s[5]) > 1e-9)
                return false;
        return true;
    }

    /** The sliders for the page, grouped: [['name' => 'Light', 'sliders' => [...]], ...]; hidden ones left out. */
    public static function Groups(array $settings): array
    {
        $settings = self::Clean($settings);
        $groups = [];
        foreach (self::SLIDERS as $key => [$label, $group, $min, $max, $step, $default, $kind])
        {
            $groups[$group] ??= [];
            if ($kind === 'hidden')
                continue;
            $groups[$group][] = [
                'key' => $key, 'label' => $label, 'min' => $min, 'max' => $max, 'step' => $step,
                'default' => $default, 'value' => $settings[$key], 'sub' => in_array($key, ['toning_hue', 'sharpen_radius', 'sharpen_masking', 'focus_size', 'vignette_mid', 'vignette_feather'], true),
            ];
        }
        return array_map(fn($name, $sliders) => [
            'name' => $name, 'sliders' => $sliders, 'colour' => $name === 'Colour', 'lens' => $name === 'Lens', 'detail' => $name === 'Detail',
        ], array_keys($groups), $groups);
    }
}
