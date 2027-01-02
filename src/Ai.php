<?php

namespace XePhoto;

use XeAgent\Client\XeAgent;
use XeAgent\Client\XeAgentError;

// xe-agent's client, copied from xe-agent (one file, two classes): loaded here, so it never depends on the
// autoloader having been rebuilt.
require_once __DIR__ . '/../lib/XeAgent.php';

/**
 * xe-photo's AI, through xe-agent (the person's own local gateway: their agents, budgets and approvals). Four tasks:
 * changing a photo from the person's words (and saving the look as a template), suggesting edits from what the agent
 * sees, feedback on the photo as a photograph, and planning a batch import or export. The agent only ever answers in a
 * set format (`EditSchema`, `FeedbackSchema`, `PlanSchema`); what it says is checked here (`CleanEdit`, `CleanFeedback`,
 * `CleanPlan`) and the window applies it as if the person
 * had moved the sliders: nothing is written by the agent itself.
 */
final class Ai
{
    public const APP = 'com.acidtumbleweed.xephoto';

    public const TASKS = [
        ['name' => 'photo-edit', 'label' => 'Edit a photo as you ask', 'effort' => 'medium', 'needs' => ['vision', 'schema'],
         'description' => 'Sees the photo as it looks now and moves the editor\'s settings.'],
        ['name' => 'photo-suggest', 'label' => 'Suggest edits for a photo', 'effort' => 'medium', 'needs' => ['vision', 'schema'],
         'description' => 'Sees the photo and suggests looks to try; nothing changes until you pick one.'],
        ['name' => 'photo-feedback', 'label' => 'Give feedback on a photo', 'effort' => 'medium', 'needs' => ['vision', 'schema'],
         'description' => 'Sees the photo and says what works, what to improve and what to try next time; it changes nothing.'],
        ['name' => 'photo-batch', 'label' => 'Plan imports and exports', 'effort' => 'low', 'needs' => ['schema'],
         'description' => 'Turns what you ask into an import or export plan you check before it runs.'],
    ];

    /** What each setting does, for the agent. Of the ones a tool sets, only PLACED are offered. */
    public const MEANING = [
        'exposure' => 'overall brightness in stops (EV), like the camera\'s exposure',
        'brightness' => 'lifts or lowers the midtones',
        'contrast' => 'difference between light and dark',
        'highlights' => 'negative recovers bright areas (skies), positive brightens them',
        'shadows' => 'positive opens up dark areas, negative deepens them',
        'whites' => 'the white point: the brightest tones',
        'blacks' => 'the black point: negative makes blacks deeper',
        'temperature' => 'white balance: negative cooler (blue), positive warmer (yellow)',
        'tint' => 'white balance: negative greener, positive more magenta',
        'vibrance' => 'saturation that spares already-saturated colours and skin',
        'saturation' => 'all colours; -100 = black and white',
        'toning' => 'how strongly the picture is tinted toward the toning hue (sepia, split tone)',
        'toning_hue' => 'the toning colour in degrees (38 = sepia, 200 = blue)',
        'clarity' => 'local (midtone) contrast: crisp texture, or negative for a soft look',
        'sharpen' => 'sharpening amount',
        'sharpen_radius' => 'size of the details sharpened, in pixels',
        'sharpen_masking' => 'keeps sharpening off smooth areas (skin, sky)',
        'noise' => 'luminance noise reduction',
        'noise_colour' => 'colour noise reduction',
        'aperture' => 'simulated wider aperture (background blur): 0 = as shot, 1..10 = f/16, 11, 8, 5.6, 4, 2.8, 2, 1.4, 1.2, 0.95',
        'focus_size' => 'how much around the focus point stays sharp when aperture is used: 5 to 15 for a face, more for a whole figure',
        'focus_x' => 'the focus point, across the frame as you see it: 0 = left edge, 1 = right edge',
        'focus_y' => 'the focus point, down the frame: 0 = top edge, 1 = bottom edge',
        'vignette' => 'negative darkens the corners, positive lightens them',
        'vignette_mid' => 'how far the vignette reaches in',
        'vignette_feather' => 'how soft the vignette\'s edge is',
        'grain' => 'film grain',
    ];

    /** Set by a tool on the photo, but the agent may place them too (it sees the photo): only ever both at once. */
    public const PLACED = ['focus_x', 'focus_y'];

    public const FORMATS = ['original', 'jpeg'];
    public const SCOPES = ['all', 'new', 'edited', 'raw', 'jpeg'];
    public const ACTIONS = ['import', 'export', 'none'];
    public const MAX_SUGGESTIONS = 6;
    public const MAX_POINTS = 5;
    public const MAX_PROMPT = 2000;

    private ?object $agent = null;
    private bool $tried = false;

    /** $connect() returns the connection (an XeAgent, or anything with Ask/Status/Check) or null when xe-agent isn't running. */
    public function __construct(private \Closure $connect)
    {
    }

    public static function ForApp(string $dataDir): self
    {
        return new self(fn() => XeAgent::Connect(self::APP, 'xe-photo', self::TASKS, $dataDir . '/xe-agent.key',
            'Edits, suggestions, feedback on your photos and batch imports/exports from your words.'));
    }

    private function Agent(): ?object
    {
        if (!$this->tried)
        {
            $this->tried = true;
            try
            {
                $this->agent = ($this->connect)();
            }
            catch (XeAgentError)
            {
                $this->agent = null;
            }
        }
        return $this->agent;
    }

    /**
     * For the window: running (xe-agent answers), status (allowed | pending | blocked), vision (some agent sees
     * pictures), message (what to do when it can't be used).
     */
    public function State(): array
    {
        $a = $this->Agent();
        if ($a === null)
            return ['running' => false, 'status' => '', 'vision' => false,
                    'message' => 'AI needs xe-agent: install it from xe-market, start it and add an agent.'];
        $status = $a->Status();
        $vision = true;
        if ($status === 'allowed')
        {
            try
            {
                $check = $a->Check();
                $status = (string)($check['status'] ?? $status);
                $vision = (bool)($check['abilities']['vision'] ?? true);
            }
            catch (XeAgentError)
            {
            }
        }
        $message = match ($status) {
            'allowed' => $vision ? '' : 'None of your agents in xe-agent can see pictures: add one with a model that can.',
            'pending' => 'Allow xe-photo in xe-agent first (it\'s waiting in its window).',
            default => 'xe-photo is blocked in xe-agent.',
        };
        return ['running' => true, 'status' => $status, 'vision' => $vision, 'message' => $message];
    }

    /**
     * Changes the photo from the person's words, or (mode suggest) only suggests. $settings = the photo's own
     * settings (Develop::Clean, with `template`), $jpeg = the photo as it looks now (base64 JPEG), $info = what's
     * known about it (camera, lens, exposure), $history = earlier turns [['ask' => …, 'reply' => …], …].
     * @return array reply, changes (setting => value), template ('' or a name to save the look as), suggestions
     *         [['title', 'why', 'changes']], effort, agent, cost_usd
     */
    public function Edit(string $mode, string $prompt, array $settings, string $jpeg, array $info = [], array $history = []): array
    {
        $suggest = $mode === 'suggest';
        $prompt = mb_substr(trim($prompt), 0, self::MAX_PROMPT);
        if ($prompt === '' && !$suggest)
            throw new \InvalidArgumentException('Say what to change.');
        $messages = self::PhotoMessages($suggest
            ? 'Suggest looks for this photo' . ($prompt === '' ? '.' : ", with this in mind: $prompt")
            : "What the person asks: $prompt", $settings, $jpeg, $info, $history);
        $data = $this->AskData($suggest ? 'photo-suggest' : 'photo-edit', $messages, [
            'system' => self::EditSystem($suggest),
            'schema' => self::EditSchema(),
            'max_tokens' => 6000,
            'summary' => $suggest ? 'Suggest edits for this photo' . ($prompt === '' ? '' : ": $prompt") : "Edit the photo: $prompt",
        ], $meta);
        return self::CleanEdit($data, $suggest) + $meta;
    }

    /**
     * Feedback on the photo as a photograph (composition, light, timing, technique…), or an answer to a question about
     * it ($prompt, may be ''). Changes nothing; what the sliders could fix comes as suggestions. Arguments as in Edit().
     * @return array reply, strengths [text], improvements [['title', 'advice']], next_time, suggestions (as Edit's),
     *         effort, agent, cost_usd
     */
    public function Feedback(string $prompt, array $settings, string $jpeg, array $info = [], array $history = []): array
    {
        $prompt = mb_substr(trim($prompt), 0, self::MAX_PROMPT);
        $messages = self::PhotoMessages($prompt === '' ? 'Give the person feedback on this photo.'
            : "The person wants feedback on this photo, and asks: $prompt", $settings, $jpeg, $info, $history);
        $data = $this->AskData('photo-feedback', $messages, [
            'system' => self::FeedbackSystem(),
            'schema' => self::FeedbackSchema(),
            'max_tokens' => 6000,
            'summary' => 'Give feedback on this photo' . ($prompt === '' ? '' : ": $prompt"),
        ], $meta);
        return self::CleanFeedback($data) + $meta;
    }

    /** The conversation for a request about one photo: earlier turns, then the picture with its settings and $request. */
    private static function PhotoMessages(string $request, array $settings, string $jpeg, array $info, array $history): array
    {
        if ($jpeg === '' || base64_decode($jpeg, true) === false)
            throw new \InvalidArgumentException('The photo didn\'t arrive.');
        $settings = Develop::Clean($settings);
        $messages = [];
        foreach (array_slice($history, -4) as $turn)
        {
            $ask = mb_substr(trim((string)($turn['ask'] ?? '')), 0, self::MAX_PROMPT);
            $reply = mb_substr(trim((string)($turn['reply'] ?? '')), 0, self::MAX_PROMPT);
            if ($ask === '' || $reply === '')
                continue;
            $messages[] = ['role' => 'user', 'content' => $ask];
            $messages[] = ['role' => 'assistant', 'content' => $reply];
        }
        $text = "The photo's settings now: " . json_encode(self::Current($settings)) . "\n";
        if (isset($settings['template']))
            $text .= 'A template is mixed in on top: "' . $settings['template']['name'] . '" at ' . $settings['template']['amount']
                . '%, moving ' . json_encode($settings['template']['values']) . " (at 100%; they add to the settings above).\n";
        if ($info)
            $text .= 'About the photo: ' . json_encode($info, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n";
        $text .= "\n$request";
        $messages[] = ['role' => 'user', 'content' => [
            ['type' => 'image', 'media_type' => 'image/jpeg', 'data' => $jpeg],
            ['type' => 'text', 'text' => $text],
        ]];
        return $messages;
    }

    /** Asks and returns the parsed answer; $meta = effort, agent, cost_usd. */
    private function AskData(string $task, array $messages, array $opts, ?array &$meta): array
    {
        $r = $this->Need()->Ask($task, $messages, $opts);
        if (($r['stop'] ?? '') === 'refusal')
            throw new \RuntimeException('The agent wouldn\'t do that.');
        if (!is_array($r['data'] ?? null))
            throw new \RuntimeException(($r['stop'] ?? '') === 'max_tokens' ? 'The answer was cut short: try a higher effort.' : 'The agent\'s answer wasn\'t in the expected form.');
        $meta = ['effort' => (string)($r['effort'] ?? ''), 'agent' => (string)($r['agent'] ?? ''), 'cost_usd' => (float)($r['cost_usd'] ?? 0)];
        return $r['data'];
    }

    /**
     * A batch plan from the person's words. $context: where they are (source kind: card | library | folder, its name),
     * counts (all, new, edited, raw, jpeg), library (where imports go), exports (the usual export folder).
     * @return array reply, action, scope, format, quality, scale, apply_edits, folder, effort, agent, cost_usd
     */
    public function Plan(string $prompt, array $context): array
    {
        $prompt = mb_substr(trim($prompt), 0, self::MAX_PROMPT);
        if ($prompt === '')
            throw new \InvalidArgumentException('Say what to import or export.');
        $a = $this->Need();
        $text = 'Where the person is: ' . json_encode($context, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n\nWhat they ask: $prompt";
        $r = $a->Ask('photo-batch', $text, [
            'system' => self::PlanSystem(),
            'schema' => self::PlanSchema(),
            'max_tokens' => 3000,
            'summary' => "Plan: $prompt",
        ]);
        if (($r['stop'] ?? '') === 'refusal')
            throw new \RuntimeException('The agent wouldn\'t do that.');
        if (!is_array($r['data'] ?? null))
            throw new \RuntimeException('The agent\'s answer wasn\'t in the expected form.');
        return self::CleanPlan($r['data'], $context)
            + ['effort' => (string)($r['effort'] ?? ''), 'agent' => (string)($r['agent'] ?? ''), 'cost_usd' => (float)($r['cost_usd'] ?? 0)];
    }

    private function Need(): object
    {
        $a = $this->Agent();
        if ($a === null)
            throw new AiError('AI needs xe-agent: install it from xe-market and start it.', 503);
        return new class($a) {
            public function __construct(private object $a) {}
            public function Ask(string $task, string|array $prompt, array $opts): array
            {
                try
                {
                    return $this->a->Ask($task, $prompt, $opts);
                }
                catch (XeAgentError $e)
                {
                    throw AiError::From($e);
                }
            }
        };
    }

    // region formats

    /** The settings the agent may move: name => [min, max, default, meaning]. */
    public static function Settings(): array
    {
        $out = [];
        foreach (Develop::SLIDERS as $key => [$label, , $min, $max, , $default, $kind])
            if ($kind !== 'hidden' || in_array($key, self::PLACED, true))
                $out[$key] = ['label' => $label, 'min' => $min, 'max' => $max, 'default' => $default, 'meaning' => self::MEANING[$key] ?? $label];
        return $out;
    }

    private static function Current(array $settings): array
    {
        return array_intersect_key($settings, self::Settings());
    }

    private static function ChangesSchema(): array
    {
        return ['type' => 'array', 'items' => [
            'type' => 'object',
            'properties' => [
                'setting' => ['type' => 'string', 'enum' => array_keys(self::Settings())],
                'value' => ['type' => 'number'],
            ],
            'required' => ['setting', 'value'],
            'additionalProperties' => false,
        ]];
    }

    /** Every field required (0 / "" / [] when unused): optional fields make the format slow to compile. */
    public static function EditSchema(): array
    {
        return [
            'type' => 'object',
            'properties' => [
                'reply' => ['type' => 'string'],
                'changes' => self::ChangesSchema(),
                'save_template' => ['type' => 'string'],
                'suggestions' => self::SuggestionsSchema(),
            ],
            'required' => ['reply', 'changes', 'save_template', 'suggestions'],
            'additionalProperties' => false,
        ];
    }

    private static function SuggestionsSchema(): array
    {
        return ['type' => 'array', 'items' => [
            'type' => 'object',
            'properties' => [
                'title' => ['type' => 'string'],
                'why' => ['type' => 'string'],
                'changes' => self::ChangesSchema(),
            ],
            'required' => ['title', 'why', 'changes'],
            'additionalProperties' => false,
        ]];
    }

    public static function FeedbackSchema(): array
    {
        return [
            'type' => 'object',
            'properties' => [
                'reply' => ['type' => 'string'],
                'strengths' => ['type' => 'array', 'items' => ['type' => 'string']],
                'improvements' => ['type' => 'array', 'items' => [
                    'type' => 'object',
                    'properties' => ['title' => ['type' => 'string'], 'advice' => ['type' => 'string']],
                    'required' => ['title', 'advice'],
                    'additionalProperties' => false,
                ]],
                'next_time' => ['type' => 'string'],
                'suggestions' => self::SuggestionsSchema(),
            ],
            'required' => ['reply', 'strengths', 'improvements', 'next_time', 'suggestions'],
            'additionalProperties' => false,
        ];
    }

    public static function PlanSchema(): array
    {
        return [
            'type' => 'object',
            'properties' => [
                'reply' => ['type' => 'string'],
                'action' => ['type' => 'string', 'enum' => self::ACTIONS],
                'scope' => ['type' => 'string', 'enum' => self::SCOPES],
                'format' => ['type' => 'string', 'enum' => self::FORMATS],
                'quality' => ['type' => 'integer'],
                'scale' => ['type' => 'integer'],
                'apply_edits' => ['type' => 'boolean'],
                'folder' => ['type' => 'string'],
            ],
            'required' => ['reply', 'action', 'scope', 'format', 'quality', 'scale', 'apply_edits', 'folder'],
            'additionalProperties' => false,
        ];
    }

    /** The settings, a line each, for a system prompt. */
    private static function SettingLines(): string
    {
        $lines = [];
        foreach (self::Settings() as $key => $s)
            $lines[] = "- $key ({$s['min']} to {$s['max']}, default {$s['default']}): {$s['meaning']}";
        return implode("\n", $lines) . "\n"
            . "The aperture setting only blurs what's away from the focus point, which starts in the middle of the frame. So whenever "
            . "you set aperture, also set focus_x and focus_y, in the same changes, on what should stay sharp: find it in the "
            . "picture and estimate where its centre is (for a person, animal or figure, the face). It can't sharpen what the "
            . "camera left out of focus: if the subject itself is soft, say so and keep any added blur mild.";
    }

    private static function FeedbackSystem(): string
    {
        return "You are an experienced, honest and encouraging photography teacher in xe-photo, a photo editor. The person shows "
            . "you one of their photos, as it looks now with their edits, and wants to become a better photographer.\n\n"
            . "Look at the picture first: what is it of, what was the person after? Then judge what matters most for this photo "
            . "among subject and story, composition and framing, light, timing, focus and depth of field, exposure, colour, and the "
            . "edit. Be specific: name what you see and where in the frame, never advice that would fit any photo. Don't flatter, "
            . "and don't invent faults: a strong photo may need little. Unusual choices may be deliberate: say what they do. "
            . "Use the camera details when they explain something (a slow shutter and blur, the mode or metering behind an exposure), and don't guess those you aren't given. "
            . "You see a reduced copy, so don't judge fine sharpness or noise from it; suggest checking at 100% if it matters. "
            . "Tell apart what belongs to taking the photo and what to editing it.\n\n"
            . "- reply: two or three plain sentences: your overall impression, or the answer to what they ask.\n"
            . "- strengths: 1 to 3 things that work, a sentence each, with why.\n"
            . "- improvements: 1 to 3, the most important first: a short `title`, and `advice` (one or two sentences: what holds the "
            . "photo back and what to do about it).\n"
            . "- next_time: one concrete thing to try on the next shoot, in a sentence.\n"
            . "- suggestions: up to 2 edits that would help this photo, made only of the settings below; [] when editing isn't what it "
            . "needs. Each has a short `title`, `why` (a sentence) and `changes`; a value is the setting's new value (not a step), "
            . "within its range, and edits are gentle. Cropping isn't a setting: put it in improvements.\n"
            . "When they ask something specific or follow up on earlier feedback, answer that in reply, and leave the other parts "
            . "empty ([] or \"\") unless they add something new. Write in the person's language, without markdown or setting names in code style.\n\n"
            . "The settings:\n" . self::SettingLines();
    }

    private static function EditSystem(bool $suggest): string
    {
        $common = "You are the photo editor's assistant in xe-photo, a non-destructive photo editor. You see the photo as it "
            . "looks now and its settings. You change it only through these settings:\n" . self::SettingLines() . "\n\n"
            . "A value in `changes` is the setting's new value (not a step), within its range; list only the settings that change. "
            . "Edits are gentle by default: most good edits move a few settings by 5 to 30. Look at the picture: judge exposure, "
            . "white balance, contrast and what the subject is before changing anything. `reply` is one or two plain sentences "
            . "to the person (what you changed or suggest, and why); no lists, no setting names in code style.";
        return $suggest
            ? $common . "\n\nNow only suggest: `changes` is empty and `save_template` is \"\". Give 3 to 5 `suggestions`, each a "
                . "different look that suits this photo and what the person wants: a short `title` (a name for the look), `why` "
                . "(one sentence on what it does for this photo) and its `changes`."
            : $common . "\n\nDo what the person asks in `changes`. If they ask to save the result as a template (a preset), put a "
                . "short name in `save_template` (their name if they gave one), else \"\". `suggestions` may hold up to 3 further "
                . "ideas they might like (else []). If what they ask can't be done with these settings (cropping, removing "
                . "objects), say so in `reply` and change nothing.";
    }

    private static function PlanSystem(): string
    {
        return "You plan batch imports and exports in xe-photo, a photo app. The person is looking at a source of photos: a "
            . "memory card, their library, or a folder. You don't touch files: you fill in a plan the person checks before it runs.\n\n"
            . "- action: import (copy photos from the card or folder into the library, by date) or export (write edited copies "
            . "as new JPEG files into a folder), or none when the request isn't one of those (then explain in reply).\n"
            . "- scope: all, new (not imported yet: cards only), edited (photos with edits), raw (RAW files), jpeg (JPEG/PNG/WebP files).\n"
            . "- format: original (an exact copy; import only) or jpeg (a new JPEG, developed). Export is always jpeg. When "
            . "they ask for optimised, smaller or converted copies, it's jpeg.\n"
            . "- quality: JPEG quality 1-100 (92 when they don't say). scale: percent of the photo's size, 1-100 (100 when "
            . "they don't say; \"half size\" or \"50% aspect ratio\" = 50).\n"
            . "- apply_edits: develop the photos with their edits (true unless they say otherwise; irrelevant for original).\n"
            . "- folder: for export, a folder they name (an absolute path or ~/…), else \"\" (they pick one). \"\" for import.\n"
            . "- reply: one or two plain sentences saying what will happen, with the number of photos (from the counts).";
    }

    // endregion

    // region checking answers

    /** Known settings only, clamped into range, rounded to the slider's step: setting => value. */
    public static function CleanChanges(mixed $changes): array
    {
        $out = [];
        $all = Develop::SLIDERS;
        foreach (is_array($changes) ? $changes : [] as $c)
        {
            $key = is_array($c) ? (string)($c['setting'] ?? '') : '';
            $v = is_array($c) ? ($c['value'] ?? null) : null;
            $s = $all[$key] ?? null;
            if ($s === null || ($s[6] === 'hidden' && !in_array($key, self::PLACED, true)) || !is_numeric($v) || !is_finite((float)$v))
                continue;
            $v = max($s[2], min($s[3], (float)$v));
            $v = round(round($v / $s[4]) * $s[4], $s[4] < 0.01 ? 4 : 2);
            $out[$key] = $v + 0;
        }
        // Half a focus point is none.
        if (count(array_intersect_key($out, array_flip(self::PLACED))) === 1)
            $out = array_diff_key($out, array_flip(self::PLACED));
        return $out;
    }

    private static function CleanText(mixed $v, int $max): string
    {
        return is_string($v) ? mb_substr(trim($v), 0, $max) : '';
    }

    /** Feedback: empty points dropped, at most MAX_POINTS of each kind; never any changes to the photo itself. */
    public static function CleanFeedback(array $data): array
    {
        $list = fn(string $k) => is_array($data[$k] ?? null) ? $data[$k] : [];
        $strengths = array_filter(array_map(fn($s) => self::CleanText($s, 400), $list('strengths')), fn($s) => $s !== '');
        $improvements = [];
        foreach ($list('improvements') as $i)
        {
            $advice = self::CleanText($i['advice'] ?? null, 600);
            if ($advice !== '')
                $improvements[] = ['title' => self::CleanText($i['title'] ?? null, 80), 'advice' => $advice];
        }
        return [
            'reply' => self::CleanText($data['reply'] ?? null, 1500),
            'strengths' => array_slice(array_values($strengths), 0, self::MAX_POINTS),
            'improvements' => array_slice($improvements, 0, self::MAX_POINTS),
            'next_time' => self::CleanText($data['next_time'] ?? null, 400),
            'suggestions' => self::CleanSuggestions($data['suggestions'] ?? null),
        ];
    }

    private static function CleanSuggestions(mixed $list): array
    {
        $suggestions = [];
        foreach (is_array($list) ? $list : [] as $s)
        {
            if (!is_array($s))
                continue;
            $changes = self::CleanChanges($s['changes'] ?? []);
            $title = mb_substr(trim((string)($s['title'] ?? '')), 0, 60);
            if (!$changes || $title === '')
                continue;
            $suggestions[] = ['title' => $title, 'why' => mb_substr(trim((string)($s['why'] ?? '')), 0, 400), 'changes' => $changes];
            if (count($suggestions) >= self::MAX_SUGGESTIONS)
                break;
        }
        return $suggestions;
    }

    public static function CleanEdit(array $data, bool $suggest = false): array
    {
        return [
            'reply' => mb_substr(trim((string)($data['reply'] ?? '')), 0, 1500),
            'changes' => $suggest ? [] : self::CleanChanges($data['changes'] ?? []),
            'template' => $suggest ? '' : mb_substr(trim(preg_replace('/\s+/u', ' ', (string)($data['save_template'] ?? ''))), 0, 60),
            'suggestions' => self::CleanSuggestions($data['suggestions'] ?? null),
        ];
    }

    public static function CleanPlan(array $data, array $context = []): array
    {
        $pick = fn(string $k, array $allowed, string $default) => in_array($data[$k] ?? null, $allowed, true) ? $data[$k] : $default;
        $action = $pick('action', self::ACTIONS, 'none');
        $isCard = ($context['source']['kind'] ?? '') === 'card';
        $scope = $pick('scope', self::SCOPES, 'all');
        if ($scope === 'new' && !$isCard)
            $scope = 'all';
        $format = $action === 'export' ? 'jpeg' : $pick('format', self::FORMATS, 'original');
        $num = fn(string $k, int $default) => is_numeric($data[$k] ?? null) ? (int)round((float)$data[$k]) : $default;
        $folder = $action === 'export' ? trim((string)($data['folder'] ?? '')) : '';
        if ($folder !== '' && (str_starts_with($folder, '~/') || str_starts_with($folder, '~\\')))
            $folder = Sources::Home() . '/' . substr($folder, 2);
        if ($folder !== '' && !Sources::IsAbsolute($folder))
            $folder = '';
        return [
            'reply' => mb_substr(trim((string)($data['reply'] ?? '')), 0, 1000),
            'action' => $action,
            'scope' => $scope,
            'format' => $format,
            'quality' => max(1, min(100, $num('quality', 92))),
            'scale' => max(1, min(100, $num('scale', 100))),
            'apply_edits' => (bool)($data['apply_edits'] ?? true),
            'folder' => mb_substr($folder, 0, 500),
        ];
    }

    // endregion
}
