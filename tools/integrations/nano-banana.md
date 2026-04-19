# Nano Banana (Gemini Image Generation)

Google's Gemini image generation models — `gemini-2.5-flash-image` ("Nano Banana") and `gemini-3-pro-image` ("Nano Banana Pro"). Best-in-class text rendering, native image editing, accessible through the Gemini API.

## Capabilities

| Integration | Available | Notes |
|-------------|-----------|-------|
| API | ✓ | REST endpoint under `generativelanguage.googleapis.com/v1beta` |
| MCP | - | Not available |
| CLI | ✓ | [nano-banana.js](../clis/nano-banana.js) — zero-dep Node CLI |
| SDK | ✓ | Official `@google/genai` for Node, `google-genai` for Python |

## Models

| Model | Alias | Price/image | Best for |
|-------|-------|-------------|----------|
| `gemini-2.5-flash-image` | `flash` | $0.039 | Default. Iteration, batching, draft/concept work |
| `gemini-3-pro-image` | `pro` | $0.240 | Final assets, 4K output, dense in-image text, photoreal quality |

**Default to Flash.** At typical "generate 30, pick 3" ad-creative workflows Flash keeps a round at ~$1.20 vs. ~$7.20 on Pro. Escalate to Pro only when you need 4K, crisp headline text rendered in-image, or a production-grade final asset.

## Authentication

- **Type**: API Key
- **Header**: `x-goog-api-key: {api_key}`
- **Env var**: `GEMINI_API_KEY`
- **Get key**: https://aistudio.google.com/apikey

### Billing required

Image models are **not** in the free tier. If billing is not linked to the Cloud project backing the API key, every request returns `429 RESOURCE_EXHAUSTED` with `limit: 0`.

1. Create key at https://aistudio.google.com/apikey
2. Link billing at https://console.cloud.google.com/billing to the Cloud project the key belongs to
3. Set a budget alert before batch generation — a 1K-image Pro run = ~$240

## Common Agent Operations

### Generate image from text prompt

```bash
POST https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent

{
  "contents": [{"parts": [{"text": "Minimalist app icon, leaf with circuit veins, emerald-to-cyan gradient on navy background"}]}],
  "generationConfig": {
    "responseModalities": ["TEXT", "IMAGE"],
    "imageConfig": {"aspectRatio": "1:1"}
  }
}
```

Response contains base64 PNG at `candidates[0].content.parts[].inlineData.data`.

### Edit an existing image

Send both the text instruction and the input image (base64, inline) in the same `contents` array:

```bash
POST https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent

{
  "contents": [{"parts": [
    {"text": "Change the background to bright orange, keep the subject unchanged"},
    {"inlineData": {"mimeType": "image/png", "data": "<base64...>"}}
  ]}],
  "generationConfig": {"responseModalities": ["TEXT", "IMAGE"]}
}
```

### Supported aspect ratios

`1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`. Pass via `generationConfig.imageConfig.aspectRatio` — do not bake into the text prompt.

### Supported output resolution

Flash: ~1024×1024 (or equivalent by aspect). Pro: up to ~4K.

## Using the CLI

The canonical way for agents and skills to invoke Nano Banana is the [nano-banana CLI](../clis/nano-banana.js). It handles auth, base64 decode, variations, cost estimation, and error messaging.

```bash
# Single image
nano-banana generate \
  --prompt "Minimalist app icon representing AI" \
  --aspect 1:1 \
  --out ./tmp/ai-icon.png

# Preview without calling API (dry-run)
nano-banana generate --prompt "test" --out /tmp/x.png --dry-run --json

# Batch 4 variations of the same prompt
nano-banana generate \
  --prompt "Social ad banner, product laptop flat-lay, morning light" \
  --aspect 16:9 \
  --variations 4 \
  --out ./creative/concept-a/

# Escalate to Pro for 4K final asset
nano-banana generate --pro \
  --prompt "Hero image for landing page, high-detail render" \
  --aspect 16:9 \
  --out ./final/hero.png

# Bake headline text into the image (Pro handles text best)
nano-banana generate --pro \
  --prompt "Meta feed ad, clean flat-lay of a laptop on a wooden desk" \
  --text-in-image "Ship faster. Argue less." \
  --aspect 1:1 \
  --out ./creative/meta-a.png

# Edit an existing image
nano-banana edit \
  --input ./creative/meta-a.png \
  --prompt "Change background to navy, add a subtle radial gradient" \
  --out ./creative/meta-a-v2.png

# List model pricing
nano-banana models
```

### CLI symlink

```bash
ln -sf "$(pwd)/tools/clis/nano-banana.js" ~/.local/bin/nano-banana
```

Then every Claude / Codex / Cursor session on the machine can invoke `nano-banana` directly.

## Using the API directly (no CLI)

Use this only if the CLI is unavailable or you need a feature the CLI does not expose yet.

```bash
curl -sS -X POST "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent" \
  -H "Content-Type: application/json" \
  -H "x-goog-api-key: $GEMINI_API_KEY" \
  -d '{
    "contents":[{"parts":[{"text":"<PROMPT>"}]}],
    "generationConfig":{"responseModalities":["TEXT","IMAGE"],"imageConfig":{"aspectRatio":"16:9"}}
  }' \
  | jq -r '.candidates[0].content.parts[] | select(.inlineData) | .inlineData.data' \
  | base64 -d > output.png
```

## Confirmation before generation (agent rule)

**BLOCKING REQUIREMENT** for skills that invoke `nano-banana` on behalf of the user:

Before running the CLI against the real API, the skill **must**:

1. Run `nano-banana generate ... --dry-run --json` first to surface the composed prompt, model, aspect, variation count, and `cost_usd_estimate` at zero API cost.
2. Show the suggestions (prompt, model, variations, cost, CLI flags) to the user.
3. Ask the user to confirm via the `AskUserQuestion` tool with **exactly two options — Yes / No**. Not plain text, not a 4-option menu.
4. Only run the live CLI after an explicit "Yes". On "No", wait for the user's follow-up (they may want to edit the prompt, switch model, or cancel — that's a conversational step, not another menu option).

A well-formed gate:

```
AskUserQuestion:
  question: "Generate 4 variations with gemini-2.5-flash-image? Est. $0.156."
  options:
    - label: "Yes, generate (Recommended)"
      description: "Run nano-banana now with the prompt and flags shown."
    - label: "No"
      description: "Don't generate. I may want to edit the prompt or switch model first."
  preview: |
    Prompt:     <full composed prompt text>
    Model:      gemini-2.5-flash-image
    Aspect:     1:1
    Variations: 4
    Est. cost:  $0.156
    Command:    nano-banana generate --prompt "..." --aspect 1:1 --variations 4 --out ./creative/
```

Skills that ignore this gate will burn billing money on generations the user didn't want. Do not batch without confirmation. Do not offer "Switch model" or "Edit prompt" as options — handle those conversationally if the user answers "No".

## Prompt composition pattern

Skills build prompts from three layers, then hand them to the CLI:

1. **Product context** — from `.agents/product-marketing-context.md` (brand voice, colors, audience)
2. **Platform spec** — from `skills/ad-creative/references/platform-specs.md` (aspect ratio, safe zones, text density)
3. **Creative intent** — scene, subject, headline, mood

Assemble into a single descriptive prompt. Pass aspect ratio via `--aspect`, not in the text. Pass headline text via `--text-in-image`, not in the text.

## Errors

| Status | Meaning | Fix |
|--------|---------|-----|
| 401/403 | Key rejected | Re-check `GEMINI_API_KEY` at https://aistudio.google.com/apikey |
| 429 `RESOURCE_EXHAUSTED` with `limit: 0` | Free-tier only — no billing on the project | Link billing at https://console.cloud.google.com/billing |
| 429 `RESOURCE_EXHAUSTED` with `limit: N` | Rate limit hit | Back off per the `Retry-After` header |
| 400 `INVALID_ARGUMENT` | Bad request body or unsupported aspect ratio | Check the prompt and `generationConfig` |
| 500 / 503 | Google-side outage | Retry with exponential backoff |

The CLI translates these into one-line human-readable error messages on stderr. When debugging, re-run with `--json` to capture the full structured response.

## Related

- [Ad creative skill](../../skills/ad-creative/SKILL.md) — primary consumer of this tool
- [Generative tools reference](../../skills/ad-creative/references/generative-tools.md) — broader landscape of image/video/voice tools

## Docs

- [Gemini Image Generation docs](https://ai.google.dev/gemini-api/docs/image-generation)
- [Gemini API quotas and rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)
- [Google AI Studio](https://aistudio.google.com/)
