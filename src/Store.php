<?php

namespace XePhoto;

use PDO;

/**
 * The app's own database (one SQLite file in the data folder): settings, and each photo's edits.
 * Edits are only ever settings (slider values): the photo files themselves are never changed.
 */
final class Store
{
    private PDO $db;

    public function __construct(string $file)
    {
        $this->db = new PDO('sqlite:' . $file);
        $this->db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $this->db->exec('PRAGMA busy_timeout = 5000');
        $this->db->exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
        $this->db->exec('CREATE TABLE IF NOT EXISTS edits (
            key TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            path TEXT NOT NULL,
            settings TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )');
    }

    public function Get(string $key, mixed $default = null): mixed
    {
        $st = $this->db->prepare('SELECT value FROM settings WHERE key = ?');
        $st->execute([$key]);
        $v = $st->fetchColumn();
        return $v === false ? $default : json_decode($v, true);
    }

    public function Set(string $key, mixed $value): void
    {
        $this->db->prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
            ->execute([$key, json_encode($value, JSON_UNESCAPED_SLASHES)]);
    }

    /** A photo's edits (slider values), or null when it has none. */
    public function Edits(string $key): ?array
    {
        $st = $this->db->prepare('SELECT settings FROM edits WHERE key = ?');
        $st->execute([$key]);
        $v = $st->fetchColumn();
        return $v === false ? null : json_decode($v, true);
    }

    /** Every edited photo's key => settings (one query for a whole grid). */
    public function AllEdits(): array
    {
        $out = [];
        foreach ($this->db->query('SELECT key, settings FROM edits') as $row)
            $out[$row['key']] = json_decode($row['settings'], true);
        return $out;
    }

    /** Saves a photo's edits; null or all-default settings remove them. */
    public function SaveEdits(string $key, string $path, ?array $settings): void
    {
        $settings = $settings === null ? null : Develop::Clean($settings);
        if ($settings === null || Develop::IsDefault($settings))
        {
            $this->db->prepare('DELETE FROM edits WHERE key = ?')->execute([$key]);
            return;
        }
        $this->db->prepare('INSERT INTO edits (key, name, path, settings, updated_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET path = excluded.path, settings = excluded.settings, updated_at = excluded.updated_at')
            ->execute([$key, basename($path), $path, json_encode($settings), gmdate('Y-m-d H:i:s')]);
    }
}
