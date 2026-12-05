<?php

namespace XePhoto;

/**
 * The person's own edit templates (the built-in ones live in develop.js TEMPLATES): a name and the settings it
 * moves, in setting `templates`. A photo keeps a copy of the values it was edited with, so changing or deleting a
 * template never changes photos already edited.
 */
final class Templates
{
    public const MAX = 100;

    public function __construct(private Store $store) {}

    /** [['id', 'name', 'values'], ...] by name. */
    public function All(): array
    {
        $all = $this->store->Get('templates', []);
        return is_array($all) ? array_values($all) : [];
    }

    /** Saves (a template with the same name is replaced); returns it. */
    public function Save(string $name, array $values): array
    {
        $name = mb_substr(trim(preg_replace('/\s+/u', ' ', $name)), 0, 60);
        if ($name === '')
            throw new \InvalidArgumentException('Give the template a name.');
        $values = Develop::TemplateValues($values);
        $defaults = array_map(fn($s) => $s[5], Develop::SLIDERS);
        $values = array_filter($values, fn($v, $k) => abs($v - $defaults[$k]) > 1e-9, ARRAY_FILTER_USE_BOTH);
        if (!$values)
            throw new \InvalidArgumentException('Nothing to save: every setting is at its default.');
        $all = array_values(array_filter($this->All(), fn($t) => mb_strtolower($t['name']) !== mb_strtolower($name)));
        if (count($all) >= self::MAX)
            throw new \InvalidArgumentException('That\'s ' . self::MAX . ' templates already: delete one first.');
        $template = ['id' => bin2hex(random_bytes(6)), 'name' => $name, 'values' => $values];
        $all[] = $template;
        usort($all, fn($a, $b) => strnatcasecmp($a['name'], $b['name']));
        $this->store->Set('templates', $all);
        return $template;
    }

    public function Delete(string $id): void
    {
        $this->store->Set('templates', array_values(array_filter($this->All(), fn($t) => $t['id'] !== $id)));
    }
}
