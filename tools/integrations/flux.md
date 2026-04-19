# Flux (Black Forest Labs)

Black Forest Labs's image generation models — `flux-2-pro`, `flux-2-flex`, `flux-2-dev`, and `flux-2-klein`. Accessed through fal.ai by default (cheapest, fastest hosting). Strong photorealism, multi-image reference, open-weight Dev variant. The go-to cheaper alternative to Nano Banana for the ~80% of ad-creative tasks where edit mode isn't needed.

## Capabilities

| Integration | Available | Notes |
|-------------|-----------|-------|
| API | ✓ | REST via fal.ai (default) or Black Forest Labs direct |
| MCP | - | Not available |
| CLI | ✓ | [flux.js](../clis/flux.js) — zero-dep Node CLI |
| SDK | ✓ | `@fal-ai/client` for Node, `fal-client` for Python |

## Models

| Model | Alias | Price/MP (fal) | Best for |
|-------|-------|---------------|----------|
| `flux-2-dev` | `dev` | $0.012 | **Default.** Iteration, batching, good quality at low cost |
| `flux-2-klein` | `klein` | $0.003 | High-volume batch (~13× cheaper than Nano Banana Flash) |
| `flux-2-pro` | `pro` | $0.055 | Highest quality; hero creative and final assets |
| `flux-2-flex` | `flex` | $0.060 | Editing existing images; multi-image reference |

Pricing is **per megapixel**, not per image. A square HD image (1024×1024) is ~1 MP; a 1080p landscape is ~2 MP.

**Default to Dev.** For a "generate 30, pick 3" ad-creative workflow, Dev costs ~$0.36 vs. ~$1.65 on Pro. Escalate to Pro only for hero creative or when photorealism matters more than cost. Drop to Klein for high-volume batches (100+ variations).

**For edits**, use `flex` — it's the only Flux variant designed for image-to-image work. Closer to Nano Banana's edit mode than the other Flux tiers.

## Authentication

- **Type**: API Key
- **Header**: `Authorization: Key {api_key}`
- **Env var**: `FAL_KEY`
- **Get key**: https://fal.ai/dashboard/keys

### Alternative provider (BFL direct)

Black Forest Labs offers a direct API if you prefer not to use fal.ai:

- Env var: `BFL_API_KEY`
- Get key: https://api.bfl.ai/

Slightly different pricing and slightly higher latency in most regions. The CLI in this repo targets fal.ai by default for consistency and cost.

## Common Agent Operations

### Generate image from text prompt

```bash
POST https://fal.run/fal-ai/flux-2/dev

{
  "prompt": "Minimalist app icon, leaf with circuit veins, emerald-to-cyan gradient on navy background",
  "image_size": "square_hd",
  "num_images": 1,
  "num_inference_steps": 28,
  "guidance_scale": 3.5
}
```

Response contains hosted URLs:

```json
{
  "images": [
    {"url": "https://v3.fal.media/files/...png", "width": 1024, "height": 1024, "content_type": "image/png"}
  ],
  "timings": {"inference": 1.8},
  "seed": 12345,
  "has_nsfw_concepts": [false]
}
```

URLs are **temporary** — download them immediately. The CLI does this for you.

### Edit an existing image (Flex)

Flex is the Flux variant built for image-to-image / editing. Pass your source image as a URL or data URI:

```bash
POST https://fal.run/fal-ai/flux-2/flex

{
  "prompt": "Change the background to bright orange, keep the subject unchanged",
  "image_url": "data:image/png;base64,<...base64...>",
  "strength": 0.85,
  "num_images": 1
}
```

### Multi-image reference (brand consistency)

Flex also accepts multiple reference images (up to 8) for style/identity consistency across variations:

```bash
POST https://fal.run/fal-ai/flux-2/flex

{
  "prompt": "Same product on a white studio background",
  "reference_images": ["data:image/png;base64,<...>", "data:image/png;base64,<...>"],
  "num_images": 4
}
```

Exact parameter names may vary per fal.ai's current model revision — check their docs if the request 400s.

### Supported image sizes (fal.ai conventions)

| Aspect | fal `image_size` value | Approx pixels |
|---|---|---|
| 1:1 | `square_hd` | 1024×1024 |
| 1:1 small | `square` | 512×512 |
| 16:9 | `landscape_16_9` | 1792×1024 |
| 9:16 | `portrait_16_9` | 1024×1792 |
| 4:3 | `landscape_4_3` | 1408×1024 |
| 3:4 | `portrait_4_3` | 1024×1408 |
| custom | `{width: N, height: N}` | exact |

The CLI maps common aspect ratio strings (`1:1`, `16:9`, etc.) to these values automatically.

## Using the CLI

The canonical way for agents and skills to invoke Flux is the [flux CLI](../clis/flux.js). It handles auth, URL download, variations, cost estimation, and error messaging.

```bash
# Single image (default: flux-2-dev)
flux generate \
  --prompt "Minimalist app icon representing AI" \
  --aspect 1:1 \
  --out ./tmp/ai-icon.png

# Preview without calling API
flux generate --prompt "test" --out /tmp/x.png --dry-run --json

# Batch 4 variations, same prompt
flux generate \
  --prompt "Social ad banner, product laptop flat-lay, morning light" \
  --aspect 16:9 \
  --variations 4 \
  --out ./creative/concept-a/

# Drop to Klein for high-volume batch (cheapest)
flux generate --klein \
  --prompt "Product shot variants" \
  --variations 16 \
  --out ./creative/batch/

# Escalate to Pro for hero creative
flux generate --pro \
  --prompt "Hero image for landing page, high-detail render" \
  --aspect 16:9 \
  --out ./final/hero.png

# Edit an existing image (uses Flex)
flux edit \
  --input ./creative/meta-a.png \
  --prompt "Change background to navy, add a subtle radial gradient" \
  --out ./creative/meta-a-v2.png

# List model pricing
flux models
```

### CLI symlink

```bash
ln -sf "$(pwd)/tools/clis/flux.js" ~/.local/bin/flux
```

Then every Claude / Codex / Cursor session on the machine can invoke `flux` directly.

## Using the API directly (no CLI)

Use this only if the CLI is unavailable or you need a feature the CLI does not expose yet.

```bash
curl -sS -X POST "https://fal.run/fal-ai/flux-2/dev" \
  -H "Authorization: Key $FAL_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "<PROMPT>",
    "image_size": "landscape_16_9",
    "num_images": 1
  }' \
  | jq -r '.images[0].url' \
  | xargs curl -sS -o output.png
```

## Confirmation before generation (agent rule)

**BLOCKING REQUIREMENT** for skills that invoke `flux` on behalf of the user:

Before running the CLI against the real API, the skill **must**:

1. Run `flux generate ... --dry-run --json` first to surface the composed prompt, model, aspect, variations, megapixels, and `cost_usd_estimate` at zero API cost.
2. Show the suggestions (prompt, model, variations, cost, CLI flags) to the user.
3. Ask the user to confirm via the `AskUserQuestion` tool with **exactly two options — Yes / No**. Not plain text, not a multi-option menu.
4. Only run the live CLI after an explicit "Yes". On "No", wait for the user's follow-up (they may want to edit the prompt, switch model, or cancel — that's a conversational step, not another menu option).

A well-formed gate:

```
AskUserQuestion:
  question: "Generate 4 variations with flux-2-dev? Est. $0.048."
  options:
    - label: "Yes, generate (Recommended)"
      description: "Run flux now with the prompt and flags shown."
    - label: "No"
      description: "Don't generate. I may want to edit the prompt, switch model, or cancel."
  preview: |
    Prompt:     <full composed prompt text>
    Model:      flux-2-dev
    Aspect:     1:1 (1.0 MP)
    Variations: 4
    Est. cost:  $0.048
    Command:    flux generate --prompt "..." --aspect 1:1 --variations 4 --out ./creative/
```

Same pattern as nano-banana — same rule applies. Do not batch without confirmation. Do not offer "Drop to Klein" / "Escalate to Pro" / "Edit prompt" as menu options; handle those conversationally if the user answers "No".

## Prompt composition pattern

Identical to Nano Banana. Skills build prompts from three layers:

1. **Product context** — from `.agents/product-marketing-context.md` (brand voice, colors, audience)
2. **Platform spec** — from `skills/ad-creative/references/platform-specs.md` (aspect ratio, safe zones, text density)
3. **Creative intent** — scene, subject, mood

Pass aspect ratio via `--aspect`, not in the text. Flux does **not** render crisp in-image text reliably — for headline text, use Ideogram or Nano Banana Pro instead.

## Choosing between Flux and Nano Banana

| Use case | Recommended | Why |
|---|---|---|
| General ad imagery, batch | **Flux Dev** | 3× cheaper than Nano Banana Flash, better photorealism |
| High-volume variations (100+) | **Flux Klein** | 13× cheaper |
| Hero creative, production assets | **Flux Pro** | Highest photorealism |
| Image with headline text | **Nano Banana Pro or Ideogram** | Flux text rendering is weak |
| Editing existing images | **Nano Banana Pro** or Flux Flex | Nano Banana Pro is best-in-class; Flex is the Flux alternative |
| Multi-image reference (brand identity) | **Flux Flex** | Up to 8 reference images |
| Self-hosted (sensitive/pre-launch) | **Flux Dev (open weights)** | Can be self-hosted; Nano Banana can't |

## Errors

| Status | Meaning | Fix |
|--------|---------|-----|
| 401 | Key rejected | Re-check `FAL_KEY` at https://fal.ai/dashboard/keys |
| 403 | Plan or quota issue | Check billing / plan limits in fal.ai dashboard |
| 422 | Bad request body | Check the prompt, `image_size`, and model-specific params |
| 429 | Rate limited | Back off per the `Retry-After` header |
| 500 / 503 | Provider outage | Retry with exponential backoff |

The CLI translates these into one-line human-readable error messages on stderr. When debugging, re-run with `--json` to capture the full structured response.

## Related

- [Ad creative skill](../../skills/ad-creative/SKILL.md) — primary consumer of this tool
- [Nano Banana integration](./nano-banana.md) — alternative provider; better for edits and text-in-image
- [Generative tools reference](../../skills/ad-creative/references/generative-tools.md) — broader landscape

## Docs

- [fal.ai Flux models](https://fal.ai/models?categories=text-to-image)
- [fal.ai REST API](https://docs.fal.ai/guides/rest-endpoints)
- [Black Forest Labs direct API](https://docs.bfl.ml/)
- [Flux 2 model card](https://blackforestlabs.ai/announcing-flux-2/)
