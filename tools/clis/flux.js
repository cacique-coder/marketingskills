#!/usr/bin/env node

const FAL_BASE_URL = 'https://fal.run'
const BFL_BASE_URL = 'https://api.bfl.ai'

// Canonical models (fal.ai endpoints + pricing remain the reference).
const MODELS = {
  'flux-2-dev':   { alias: 'dev',   endpoint: 'fal-ai/flux-2/dev',   pricePerMP: 0.012, notes: 'Default. Good quality, cheap, fast.' },
  'flux-2-klein': { alias: 'klein', endpoint: 'fal-ai/flux-2/klein', pricePerMP: 0.003, notes: 'Cheapest. High-volume batch generation.' },
  'flux-2-pro':   { alias: 'pro',   endpoint: 'fal-ai/flux-2/pro',   pricePerMP: 0.055, notes: 'Highest photorealism. Hero creative.' },
  'flux-2-flex':  { alias: 'flex',  endpoint: 'fal-ai/flux-2/flex',  pricePerMP: 0.060, notes: 'Edit and multi-reference. Used by `edit`.' },
}

// BFL direct endpoints (v1 paths) + per-image pricing from
// https://docs.bfl.ml/quick_start/pricing. No exact BFL equivalent for
// `flux-2-dev` (BFL only ships FLUX.1 `/v1/flux-dev`, different lineage);
// we route it to `/v1/flux-2-pro` as the closest "default FLUX.2" option
// and emit a warning. `flux-2-klein` -> `/v1/flux-2-klein-9b` (9B variant
// is the fastest/cheapest klein). Edit mode uses `/v1/flux-kontext-pro`.
const BFL_MODELS = {
  'flux-2-dev':   { endpoint: 'v1/flux-2-pro',      pricePerImage: 0.030, fallback: true,  note: 'No BFL flux-2-dev; routing to flux-2-pro.' },
  'flux-2-klein': { endpoint: 'v1/flux-2-klein-9b', pricePerImage: 0.010, fallback: false, note: 'Fastest BFL klein variant.' },
  'flux-2-pro':   { endpoint: 'v1/flux-2-pro',      pricePerImage: 0.030, fallback: false, note: 'FLUX.2 [pro] (from $0.03/image).' },
  'flux-2-flex':  { endpoint: 'v1/flux-2-flex',     pricePerImage: 0.060, fallback: false, note: 'FLUX.2 [flex].' },
}
const BFL_EDIT_ENDPOINT = 'v1/flux-kontext-pro'
const BFL_EDIT_PRICE = 0.040 // FLUX.1 Kontext [pro] $0.04/image per BFL pricing page.

const DEFAULT_MODEL = 'flux-2-dev'
const PRO_MODEL = 'flux-2-pro'
const KLEIN_MODEL = 'flux-2-klein'
const EDIT_MODEL = 'flux-2-flex'

const ASPECT_TO_SIZE = {
  '1:1':  { name: 'square_hd',        mp: 1.0 },
  '16:9': { name: 'landscape_16_9',   mp: 1.79 },
  '9:16': { name: 'portrait_16_9',    mp: 1.79 },
  '4:3':  { name: 'landscape_4_3',    mp: 1.41 },
  '3:4':  { name: 'portrait_4_3',     mp: 1.41 },
  '3:2':  { name: { width: 1536, height: 1024 }, mp: 1.50 },
  '2:3':  { name: { width: 1024, height: 1536 }, mp: 1.50 },
}
const VALID_ASPECTS = Object.keys(ASPECT_TO_SIZE)

// BFL takes explicit width/height (multiples of 32, 256-1440 for some models).
// Keep totals close to 1 MP for square and ~1.2 MP for 16:9 so pricing is
// predictable; stay within the flux-dev 256-1440 envelope which is the
// tightest BFL model.
const ASPECT_TO_BFL_SIZE = {
  '1:1':  { width: 1024, height: 1024 },
  '16:9': { width: 1440, height: 816 },
  '9:16': { width: 816,  height: 1440 },
  '4:3':  { width: 1184, height: 864 },
  '3:4':  { width: 864,  height: 1184 },
  '3:2':  { width: 1344, height: 896 },
  '2:3':  { width: 896,  height: 1344 },
}

const fs = require('fs')
const path = require('path')

function parseArgs(argv) {
  const result = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        result[key] = next
        i++
      } else {
        result[key] = true
      }
    } else {
      result._.push(arg)
    }
  }
  return result
}

const args = parseArgs(process.argv.slice(2))
const [cmd] = args._

function usage() {
  return [
    'flux <command> [options]',
    '',
    'Commands:',
    '  generate   Generate new image(s) from a text prompt',
    '  edit       Edit an existing image with a text prompt (fal: flux-2-flex; bfl: flux-kontext-pro)',
    '  models     List available models and their pricing',
    '',
    'generate options:',
    '  --prompt <text>         Text prompt (required)',
    '  --out <path>            Output file OR dir (trailing / or variations>1 => {basename}-{n}.png)',
    '  --aspect <ratio>        1:1 (default), 16:9, 9:16, 4:3, 3:4, 3:2, 2:3',
    '  --model <name>          flux-2-dev (default) | flux-2-klein | flux-2-pro | flux-2-flex',
    '  --pro                   Shortcut for --model flux-2-pro',
    '  --klein                 Shortcut for --model flux-2-klein',
    '  --provider <fal|bfl>    Force provider (auto-detected from env by default)',
    '  --variations <n>        1..8, default 1',
    '  --style <text>          Appended as ". Style: <text>"',
    '  --seed <n>              Optional integer seed',
    '  --steps <n>             Inference steps (default 28)',
    '  --guidance <n>          Guidance scale (default 3.5)',
    '  --dry-run               Preview request + cost, no API call',
    '  --json                  Emit JSON to stdout',
    '',
    'edit options:',
    '  --prompt <text>         Edit instruction (required)',
    '  --input <path>          Input image path, PNG/JPEG/WEBP (required)',
    '  --out <path>            Output file path (required)',
    '  --strength <n>          0.0-1.0, how much to change the input (default 0.85; fal only)',
    '  --provider <fal|bfl>    Force provider (auto-detected from env by default)',
    '  --dry-run',
    '  --json',
    '',
    'Environment:',
    '  FAL_KEY       fal.ai key. If it starts with `bfl_` it is auto-routed to BFL direct.',
    '  BFL_API_KEY   Black Forest Labs direct key. Takes precedence over FAL_KEY.',
    '',
    'Provider auto-detection priority:',
    '  1. --provider flag',
    '  2. BFL_API_KEY set      -> bfl',
    '  3. FAL_KEY starts bfl_  -> bfl (FAL_KEY is used as the BFL credential)',
    '  4. FAL_KEY set          -> fal',
    '',
    'Exit codes: 0 success, 1 usage, 2 missing key, 3 API error, 4 file I/O error.',
  ].join('\n')
}

function resolveAuth() {
  // --provider overrides everything. Still needs a matching key to exist.
  const explicitProvider = (typeof args.provider === 'string') ? args.provider.toLowerCase() : null
  if (explicitProvider && explicitProvider !== 'fal' && explicitProvider !== 'bfl') {
    return { error: `Invalid --provider. Use fal or bfl.` }
  }

  const falKey = process.env.FAL_KEY
  const bflKey = process.env.BFL_API_KEY

  if (explicitProvider === 'bfl') {
    const key = bflKey || falKey // allow FAL_KEY even if it doesn't have bfl_ prefix when forced
    if (!key) return { error: 'BFL_API_KEY (or FAL_KEY) not set and --provider bfl was requested.' }
    return { provider: 'bfl', key }
  }
  if (explicitProvider === 'fal') {
    if (!falKey) return { error: 'FAL_KEY not set and --provider fal was requested.' }
    return { provider: 'fal', key: falKey }
  }

  if (bflKey) return { provider: 'bfl', key: bflKey }
  if (falKey && falKey.startsWith('bfl_')) return { provider: 'bfl', key: falKey }
  if (falKey) return { provider: 'fal', key: falKey }

  return { error: 'No API key set. Export FAL_KEY (https://fal.ai/dashboard/keys) or BFL_API_KEY (https://api.bfl.ai/).' }
}

function redactKey(key) {
  if (!key || typeof key !== 'string') return ''
  if (key.length <= 8) return key.slice(0, 3) + '...redacted'
  return key.slice(0, 4) + '...redacted'
}

function resolveModel() {
  if (args.pro) return PRO_MODEL
  if (args.klein) return KLEIN_MODEL
  if (args.model) {
    if (typeof args.model !== 'string') return null
    if (args.model === 'dev') return DEFAULT_MODEL
    if (args.model === 'pro') return PRO_MODEL
    if (args.model === 'klein') return KLEIN_MODEL
    if (args.model === 'flex') return EDIT_MODEL
    if (MODELS[args.model]) return args.model
    return null
  }
  return DEFAULT_MODEL
}

function composePrompt(basePrompt) {
  let prompt = basePrompt
  if (args.style && typeof args.style === 'string') {
    prompt += `. Style: ${args.style}`
  }
  return prompt
}

function resolveOutputPaths(outArg, variations) {
  const isDirLike = outArg.endsWith('/') || outArg.endsWith(path.sep)
  if (isDirLike || variations > 1) {
    let dir, base
    if (isDirLike) {
      dir = outArg.replace(/[\/\\]+$/, '')
      if (!dir) dir = '.'
      base = 'flux'
    } else {
      dir = path.dirname(outArg)
      const ext = path.extname(outArg)
      base = path.basename(outArg, ext) || 'flux'
    }
    const paths = []
    for (let i = 1; i <= variations; i++) {
      paths.push(path.join(dir, `${base}-${i}.png`))
    }
    return paths
  }
  return [outArg]
}

function ensureDirFor(filePath) {
  const dir = path.dirname(filePath)
  if (dir && dir !== '.' && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
}

function mimeForPath(p) {
  const ext = path.extname(p).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  return null
}

function emitJson(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n')
}

function errExit(code, obj) {
  if (args.json) {
    process.stdout.write(JSON.stringify({ success: false, ...obj }, null, 2) + '\n')
  } else {
    const msg = obj.error || 'error'
    process.stderr.write(`ERROR: ${msg}\n`)
    if (obj.details) {
      try {
        process.stderr.write(typeof obj.details === 'string' ? obj.details + '\n' : JSON.stringify(obj.details, null, 2) + '\n')
      } catch {}
    }
  }
  process.exit(code)
}

function requireAuth() {
  const auth = resolveAuth()
  if (auth.error) errExit(2, { error: auth.error })
  return auth
}

// ---------- fal.ai request builders ----------

function buildFalGenerateBody(prompt, aspect) {
  const sizeSpec = ASPECT_TO_SIZE[aspect]
  const body = {
    prompt,
    image_size: sizeSpec.name,
    num_images: 1,
  }
  if (args.steps !== undefined && args.steps !== true) {
    const steps = parseInt(args.steps, 10)
    if (Number.isInteger(steps)) body.num_inference_steps = steps
  }
  if (args.guidance !== undefined && args.guidance !== true) {
    const g = parseFloat(args.guidance)
    if (!Number.isNaN(g)) body.guidance_scale = g
  }
  if (args.seed !== undefined && args.seed !== true) {
    const seed = parseInt(args.seed, 10)
    if (!Number.isNaN(seed)) body.seed = seed
  }
  return body
}

function buildFalEditBody(prompt, inputPath) {
  const mimeType = mimeForPath(inputPath)
  if (!mimeType) {
    errExit(1, { error: `Unsupported input image extension: ${inputPath}. Use .png, .jpg, .jpeg, or .webp.` })
  }
  let buf
  try {
    buf = fs.readFileSync(inputPath)
  } catch (e) {
    errExit(4, { error: `Failed to read input image: ${e.message}` })
  }
  const dataUri = `data:${mimeType};base64,${buf.toString('base64')}`
  const body = {
    prompt,
    image_url: dataUri,
    num_images: 1,
  }
  if (args.strength !== undefined && args.strength !== true) {
    const s = parseFloat(args.strength)
    if (!Number.isNaN(s) && s >= 0 && s <= 1) body.strength = s
  } else {
    body.strength = 0.85
  }
  if (args.seed !== undefined && args.seed !== true) {
    const seed = parseInt(args.seed, 10)
    if (!Number.isNaN(seed)) body.seed = seed
  }
  return body
}

// ---------- BFL request builders ----------

function buildBflGenerateBody(prompt, aspect) {
  const size = ASPECT_TO_BFL_SIZE[aspect]
  const body = {
    prompt,
    width: size.width,
    height: size.height,
  }
  if (args.steps !== undefined && args.steps !== true) {
    const steps = parseInt(args.steps, 10)
    if (Number.isInteger(steps)) body.steps = steps
  }
  if (args.guidance !== undefined && args.guidance !== true) {
    const g = parseFloat(args.guidance)
    if (!Number.isNaN(g)) body.guidance = g
  }
  if (args.seed !== undefined && args.seed !== true) {
    const seed = parseInt(args.seed, 10)
    if (!Number.isNaN(seed)) body.seed = seed
  }
  return body
}

function buildBflEditBody(prompt, inputPath) {
  const mimeType = mimeForPath(inputPath)
  if (!mimeType) {
    errExit(1, { error: `Unsupported input image extension: ${inputPath}. Use .png, .jpg, .jpeg, or .webp.` })
  }
  let buf
  try {
    buf = fs.readFileSync(inputPath)
  } catch (e) {
    errExit(4, { error: `Failed to read input image: ${e.message}` })
  }
  // BFL flux-kontext-pro takes `input_image` as base64 (no data: prefix).
  const body = {
    prompt,
    input_image: buf.toString('base64'),
  }
  if (args.seed !== undefined && args.seed !== true) {
    const seed = parseInt(args.seed, 10)
    if (!Number.isNaN(seed)) body.seed = seed
  }
  // TODO(bfl): kontext-pro does not document a `strength` analog; ignore --strength for BFL edits.
  return body
}

// ---------- fal.ai call ----------

async function callFalApi(auth, model, body) {
  const endpoint = MODELS[model].endpoint
  const url = `${FAL_BASE_URL}/${endpoint}`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Key ${auth.key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let parsed
  try { parsed = JSON.parse(text) } catch { parsed = { _raw: text } }
  return { status: res.status, ok: res.ok, body: parsed, rawText: text, url }
}

function extractFalImageUrls(response) {
  if (!response || !Array.isArray(response.images)) return []
  return response.images.map(img => img && img.url).filter(Boolean)
}

// ---------- BFL async client ----------

async function bflSubmit(auth, endpointPath, payload) {
  const url = `${BFL_BASE_URL}/${endpointPath}`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'x-key': auth.key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })
  const text = await res.text()
  let parsed
  try { parsed = JSON.parse(text) } catch { parsed = { _raw: text } }
  return { status: res.status, ok: res.ok, body: parsed, rawText: text, url }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

async function bflPoll(auth, pollingUrl, { timeoutMs = 120000 } = {}) {
  const started = Date.now()
  let delay = 1000
  while (true) {
    if (Date.now() - started > timeoutMs) {
      const err = new Error(`BFL polling timed out after ${Math.round(timeoutMs / 1000)}s`)
      err.bflTimeout = true
      throw err
    }
    const res = await fetch(pollingUrl, {
      method: 'GET',
      headers: {
        'accept': 'application/json',
        'x-key': auth.key,
      },
    })
    const text = await res.text()
    let parsed
    try { parsed = JSON.parse(text) } catch { parsed = { _raw: text } }

    if (!res.ok) {
      const err = new Error(`BFL poll HTTP ${res.status}`)
      err.apiBody = parsed
      err.status = res.status
      throw err
    }

    const status = parsed && parsed.status
    if (status === 'Ready') {
      const sampleUrl = parsed?.result?.sample
      if (!sampleUrl) {
        const err = new Error('BFL Ready but result.sample missing')
        err.apiBody = parsed
        throw err
      }
      return { sampleUrl, body: parsed }
    }
    if (status === 'Error' || status === 'Failed') {
      const reason = parsed?.result?.reason || parsed?.error || 'unknown'
      const err = new Error(`BFL generation failed: ${typeof reason === 'string' ? reason : JSON.stringify(reason)}`)
      err.apiBody = parsed
      throw err
    }
    if (status === 'Content Moderated' || status === 'Request Moderated') {
      const err = new Error(`BFL content moderated (${status}). Rewrite the prompt and retry.`)
      err.apiBody = parsed
      throw err
    }
    // Pending / Queued / Processing / Task not found (transient) -> back off.
    await sleep(delay)
    delay = Math.min(Math.floor(delay * 1.5), 5000)
  }
}

async function bflDownload(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to download BFL sample ${url}: ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

function friendlyBflError(status, body) {
  if (status === 401 || status === 403) {
    return 'BFL key rejected. Check BFL_API_KEY / FAL_KEY at https://api.bfl.ai/.'
  }
  if (status === 429) {
    return 'BFL rate limited or at concurrency cap (24 active tasks; 6 for kontext-max). Back off and retry.'
  }
  if (status === 422) {
    const detail = body?.detail || body?.message
    return detail ? `BFL 422: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : 'BFL 422: invalid request body. Check --aspect and model-specific params.'
  }
  const apiMsg = body?.error?.message || body?.detail || body?.message
  return apiMsg ? `BFL error ${status}: ${typeof apiMsg === 'string' ? apiMsg : JSON.stringify(apiMsg)}` : `BFL error ${status}`
}

// ---------- shared download helper (fal path) ----------

async function downloadTo(srcUrl, destPath) {
  const res = await fetch(srcUrl)
  if (!res.ok) {
    throw new Error(`Failed to download ${srcUrl}: ${res.status}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  ensureDirFor(destPath)
  fs.writeFileSync(destPath, buf)
}

function writeBuffer(buf, destPath) {
  ensureDirFor(destPath)
  fs.writeFileSync(destPath, buf)
}

function friendlyFalError(status, body) {
  if (status === 401) {
    return 'FAL_KEY rejected. Check the key at https://fal.ai/dashboard/keys. (If your key starts with bfl_, use --provider bfl or set BFL_API_KEY.)'
  }
  if (status === 403) {
    return 'fal.ai returned 403. Check plan limits and billing in the fal dashboard.'
  }
  if (status === 429) {
    return 'fal.ai rate limited. Back off and retry, or upgrade your plan.'
  }
  if (status === 422) {
    const detail = body?.detail || body?.message
    return detail ? `fal.ai 422: ${JSON.stringify(detail)}` : 'fal.ai 422: invalid request body. Check --aspect, --model, and prompt.'
  }
  const apiMsg = body?.error?.message || body?.detail || body?.message
  return apiMsg ? `fal.ai error ${status}: ${typeof apiMsg === 'string' ? apiMsg : JSON.stringify(apiMsg)}` : `fal.ai error ${status}`
}

// ---------- `models` command ----------

async function cmdModels() {
  const rows = [
    ['MODEL', 'ALIAS', 'FAL $/MP', 'BFL $/IMG', 'NOTES'],
  ]
  for (const [name, meta] of Object.entries(MODELS)) {
    const bfl = BFL_MODELS[name]
    const bflCol = bfl ? `$${bfl.pricePerImage.toFixed(3)}${bfl.fallback ? '*' : ''}` : '-'
    rows.push([name, meta.alias, `$${meta.pricePerMP.toFixed(3)}`, bflCol, meta.notes])
  }
  const widths = [16, 8, 12, 14, 0]
  const out = rows.map(r => {
    return r.map((cell, i) => {
      if (i === r.length - 1) return cell
      return String(cell).padEnd(widths[i])
    }).join('')
  }).join('\n')
  process.stdout.write(out + '\n')
  process.stdout.write('\nfal.ai pricing is per megapixel; BFL direct pricing is per image.\n')
  process.stdout.write('* indicates a BFL fallback mapping (no exact endpoint match).\n')
}

// ---------- generate ----------

async function cmdGenerate() {
  const model = resolveModel()
  if (!model) errExit(1, { error: `Unknown --model. Valid: ${Object.keys(MODELS).join(', ')} (or aliases: dev, klein, pro, flex).` })

  const basePrompt = args.prompt
  if (!basePrompt || basePrompt === true) errExit(1, { error: '--prompt required' })

  if (!args['dry-run']) {
    if (!args.out || args.out === true) errExit(1, { error: '--out required' })
  }

  const aspect = args.aspect && args.aspect !== true ? args.aspect : '1:1'
  if (!VALID_ASPECTS.includes(aspect)) {
    errExit(1, { error: `Invalid --aspect. Valid: ${VALID_ASPECTS.join(', ')}` })
  }

  let variations = 1
  if (args.variations !== undefined && args.variations !== true) {
    variations = parseInt(args.variations, 10)
    if (!Number.isInteger(variations) || variations < 1 || variations > 8) {
      errExit(1, { error: '--variations must be an integer 1..8' })
    }
  }

  const prompt = composePrompt(basePrompt)

  // For --dry-run we still resolve provider so the user sees which route
  // would be used; but we don't require a key to be valid.
  const auth = resolveAuth()
  const provider = auth.provider || (args['dry-run'] ? 'fal' : null)
  if (!args['dry-run'] && auth.error) errExit(2, { error: auth.error })

  if (provider === 'bfl') {
    const bflMeta = BFL_MODELS[model]
    if (!bflMeta) errExit(1, { error: `No BFL mapping for model ${model}.` })
    const size = ASPECT_TO_BFL_SIZE[aspect]
    const body = buildBflGenerateBody(prompt, aspect)
    const reqUrl = `${BFL_BASE_URL}/${bflMeta.endpoint}`
    const costPer = +bflMeta.pricePerImage.toFixed(4)
    const totalCost = +(costPer * variations).toFixed(4)

    if (args['dry-run']) {
      emitJson({
        dry_run: true,
        provider: 'bfl',
        model,
        endpoint: bflMeta.endpoint,
        url: reqUrl,
        bfl_fallback: bflMeta.fallback || false,
        bfl_note: bflMeta.note,
        prompt,
        aspect,
        width: size.width,
        height: size.height,
        variations,
        cost_per_image_usd: costPer,
        cost_usd_estimate: totalCost,
        seed: body.seed,
      })
      return
    }

    const outPaths = resolveOutputPaths(args.out, variations)

    if (!args.json) {
      process.stderr.write(`▸ generating ${variations} image(s) with ${model} via bfl (${size.width}×${size.height}) — est. $${totalCost.toFixed(3)} (key=${redactKey(auth.key)})\n`)
      if (bflMeta.fallback) process.stderr.write(`  note: ${bflMeta.note}\n`)
    }

    const results = await Promise.allSettled(
      outPaths.map(async (_, idx) => {
        const submit = await bflSubmit(auth, bflMeta.endpoint, body)
        if (!submit.ok) {
          const msg = friendlyBflError(submit.status, submit.body)
          const err = new Error(msg)
          err.apiBody = submit.body
          err.status = submit.status
          throw err
        }
        const pollingUrl = submit.body && submit.body.polling_url
        if (!pollingUrl) {
          const err = new Error('BFL submit response missing polling_url')
          err.apiBody = submit.body
          throw err
        }
        const { sampleUrl } = await bflPoll(auth, pollingUrl)
        const buf = await bflDownload(sampleUrl)
        const outPath = outPaths[idx]
        try {
          writeBuffer(buf, outPath)
        } catch (e) {
          const err = new Error(`Failed to save ${outPath}: ${e.message}`)
          err.ioError = true
          throw err
        }
        return outPath
      })
    )

    const successes = []
    const failures = []
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') successes.push(r.value)
      else failures.push({ index: i + 1, error: r.reason?.message || String(r.reason), details: r.reason?.apiBody })
    })

    if (successes.length === 0) {
      if (args.json) {
        emitJson({
          success: false,
          provider: 'bfl',
          model,
          variations,
          paths: [],
          failures,
          error: failures[0]?.error || 'all variations failed',
        })
      } else {
        process.stderr.write(`ERROR: all ${variations} variation(s) failed.\n`)
        failures.forEach(f => {
          process.stderr.write(`  [${f.index}] ${f.error}\n`)
          if (f.details) {
            try { process.stderr.write(`      ${JSON.stringify(f.details)}\n`) } catch {}
          }
        })
      }
      process.exit(3)
    }

    const payload = {
      success: true,
      provider: 'bfl',
      model,
      variations,
      paths: successes,
      cost_usd_estimate: +(costPer * successes.length).toFixed(4),
      prompt,
    }
    if (failures.length > 0) payload.partial_failures = failures

    if (args.json) {
      emitJson(payload)
    } else {
      successes.forEach(p => process.stdout.write(p + '\n'))
      if (failures.length > 0) {
        process.stderr.write(`warning: ${failures.length} variation(s) failed.\n`)
        failures.forEach(f => process.stderr.write(`  [${f.index}] ${f.error}\n`))
      }
    }
    return
  }

  // fal path (default / provider == 'fal')
  const body = buildFalGenerateBody(prompt, aspect)
  const endpoint = MODELS[model].endpoint
  const reqUrl = `${FAL_BASE_URL}/${endpoint}`
  const mp = ASPECT_TO_SIZE[aspect].mp
  const costPer = +(MODELS[model].pricePerMP * mp).toFixed(4)
  const totalCost = +(costPer * variations).toFixed(4)

  if (args['dry-run']) {
    emitJson({
      dry_run: true,
      provider: 'fal',
      model,
      url: reqUrl,
      prompt,
      aspect,
      image_size: body.image_size,
      megapixels: mp,
      variations,
      cost_per_image_usd: costPer,
      cost_usd_estimate: totalCost,
      seed: body.seed,
    })
    return
  }

  const outPaths = resolveOutputPaths(args.out, variations)

  if (!args.json) {
    process.stderr.write(`▸ generating ${variations} image(s) with ${model} via fal (${mp.toFixed(2)} MP) — est. $${totalCost.toFixed(3)} (key=${redactKey(auth.key)})\n`)
  }

  const results = await Promise.allSettled(
    outPaths.map(async (_, idx) => {
      const r = await callFalApi(auth, model, body)
      if (!r.ok) {
        const msg = friendlyFalError(r.status, r.body)
        const err = new Error(msg)
        err.apiBody = r.body
        err.status = r.status
        throw err
      }
      const urls = extractFalImageUrls(r.body)
      if (urls.length === 0) {
        const err = new Error('API returned no image URLs')
        err.apiBody = r.body
        throw err
      }
      const outPath = outPaths[idx]
      try {
        await downloadTo(urls[0], outPath)
      } catch (e) {
        const err = new Error(`Failed to save ${outPath}: ${e.message}`)
        err.ioError = true
        throw err
      }
      return outPath
    })
  )

  const successes = []
  const failures = []
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') successes.push(r.value)
    else failures.push({ index: i + 1, error: r.reason?.message || String(r.reason), details: r.reason?.apiBody })
  })

  if (successes.length === 0) {
    if (args.json) {
      emitJson({
        success: false,
        provider: 'fal',
        model,
        variations,
        paths: [],
        failures,
        error: failures[0]?.error || 'all variations failed',
      })
    } else {
      process.stderr.write(`ERROR: all ${variations} variation(s) failed.\n`)
      failures.forEach(f => {
        process.stderr.write(`  [${f.index}] ${f.error}\n`)
        if (f.details) {
          try { process.stderr.write(`      ${JSON.stringify(f.details)}\n`) } catch {}
        }
      })
    }
    process.exit(3)
  }

  const payload = {
    success: true,
    provider: 'fal',
    model,
    variations,
    paths: successes,
    cost_usd_estimate: +(costPer * successes.length).toFixed(4),
    prompt,
  }
  if (failures.length > 0) payload.partial_failures = failures

  if (args.json) {
    emitJson(payload)
  } else {
    successes.forEach(p => process.stdout.write(p + '\n'))
    if (failures.length > 0) {
      process.stderr.write(`warning: ${failures.length} variation(s) failed.\n`)
      failures.forEach(f => process.stderr.write(`  [${f.index}] ${f.error}\n`))
    }
  }
}

// ---------- edit ----------

async function cmdEdit() {
  const basePrompt = args.prompt
  if (!basePrompt || basePrompt === true) errExit(1, { error: '--prompt required' })
  const input = args.input
  if (!input || input === true) errExit(1, { error: '--input required' })
  if (!args['dry-run']) {
    if (!args.out || args.out === true) errExit(1, { error: '--out required' })
  }

  if (!fs.existsSync(input)) errExit(4, { error: `Input file not found: ${input}` })

  const prompt = composePrompt(basePrompt)

  const auth = resolveAuth()
  const provider = auth.provider || (args['dry-run'] ? 'fal' : null)
  if (!args['dry-run'] && auth.error) errExit(2, { error: auth.error })

  if (provider === 'bfl') {
    const body = buildBflEditBody(prompt, input)
    const reqUrl = `${BFL_BASE_URL}/${BFL_EDIT_ENDPOINT}`
    const costPer = +BFL_EDIT_PRICE.toFixed(4)

    if (args['dry-run']) {
      emitJson({
        dry_run: true,
        provider: 'bfl',
        model: 'flux-kontext-pro',
        endpoint: BFL_EDIT_ENDPOINT,
        url: reqUrl,
        prompt,
        input,
        input_mime: mimeForPath(input),
        input_bytes: fs.statSync(input).size,
        cost_per_image_usd: costPer,
        cost_usd_estimate: costPer,
      })
      return
    }

    if (!args.json) {
      process.stderr.write(`▸ editing 1 image with flux-kontext-pro via bfl — est. $${costPer.toFixed(3)}/image (key=${redactKey(auth.key)})\n`)
    }

    const submit = await bflSubmit(auth, BFL_EDIT_ENDPOINT, body)
    if (!submit.ok) {
      const msg = friendlyBflError(submit.status, submit.body)
      errExit(3, { error: msg, details: submit.body })
    }
    const pollingUrl = submit.body && submit.body.polling_url
    if (!pollingUrl) errExit(3, { error: 'BFL submit response missing polling_url', details: submit.body })

    let sampleUrl
    try {
      const polled = await bflPoll(auth, pollingUrl)
      sampleUrl = polled.sampleUrl
    } catch (e) {
      errExit(3, { error: e.message, details: e.apiBody })
    }

    let buf
    try {
      buf = await bflDownload(sampleUrl)
    } catch (e) {
      errExit(3, { error: e.message })
    }

    try {
      writeBuffer(buf, args.out)
    } catch (e) {
      errExit(4, { error: `Failed to save ${args.out}: ${e.message}` })
    }

    const payload = {
      success: true,
      provider: 'bfl',
      model: 'flux-kontext-pro',
      variations: 1,
      paths: [args.out],
      cost_per_image_usd: costPer,
      prompt,
    }
    if (args.json) emitJson(payload)
    else process.stdout.write(args.out + '\n')
    return
  }

  // fal path — edit always uses Flex
  const model = EDIT_MODEL
  const body = buildFalEditBody(prompt, input)
  const endpoint = MODELS[model].endpoint
  const reqUrl = `${FAL_BASE_URL}/${endpoint}`
  // Assume ~1 MP for edit cost estimate (actual cost depends on input size)
  const costPer = MODELS[model].pricePerMP

  if (args['dry-run']) {
    const preview = {
      dry_run: true,
      provider: 'fal',
      model,
      url: reqUrl,
      prompt,
      input,
      input_mime: mimeForPath(input),
      input_bytes: fs.statSync(input).size,
      strength: body.strength,
      cost_per_mp_usd: costPer,
      cost_usd_estimate_1mp: costPer,
    }
    emitJson(preview)
    return
  }

  if (!args.json) {
    process.stderr.write(`▸ editing 1 image with ${model} via fal — est. $${costPer.toFixed(3)}/MP (key=${redactKey(auth.key)})\n`)
  }

  const r = await callFalApi(auth, model, body)
  if (!r.ok) {
    const msg = friendlyFalError(r.status, r.body)
    errExit(3, { error: msg, details: r.body })
  }
  const urls = extractFalImageUrls(r.body)
  if (urls.length === 0) errExit(3, { error: 'API returned no image URLs', details: r.body })

  try {
    await downloadTo(urls[0], args.out)
  } catch (e) {
    errExit(4, { error: `Failed to save ${args.out}: ${e.message}` })
  }

  const payload = {
    success: true,
    provider: 'fal',
    model,
    variations: 1,
    paths: [args.out],
    cost_per_mp_usd: costPer,
    prompt,
  }
  if (args.json) emitJson(payload)
  else process.stdout.write(args.out + '\n')
}

async function main() {
  if (!cmd) {
    process.stdout.write(usage() + '\n')
    return
  }

  switch (cmd) {
    case 'models':
      await cmdModels()
      return
    case 'generate':
      await cmdGenerate()
      return
    case 'edit':
      await cmdEdit()
      return
    default:
      process.stdout.write(usage() + '\n')
      return
  }
}

main().catch(err => {
  if (args.json) {
    process.stdout.write(JSON.stringify({ success: false, error: err.message, details: err.apiBody }, null, 2) + '\n')
  } else {
    process.stderr.write(`ERROR: ${err.message}\n`)
    if (err.apiBody) {
      try { process.stderr.write(JSON.stringify(err.apiBody, null, 2) + '\n') } catch {}
    }
  }
  process.exit(err.ioError ? 4 : 3)
})
