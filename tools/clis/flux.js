#!/usr/bin/env node

const API_KEY = process.env.FAL_KEY
const BASE_URL = 'https://fal.run'

const MODELS = {
  'flux-2-dev':   { alias: 'dev',   endpoint: 'fal-ai/flux-2/dev',   pricePerMP: 0.012, notes: 'Default. Good quality, cheap, fast.' },
  'flux-2-klein': { alias: 'klein', endpoint: 'fal-ai/flux-2/klein', pricePerMP: 0.003, notes: 'Cheapest. High-volume batch generation.' },
  'flux-2-pro':   { alias: 'pro',   endpoint: 'fal-ai/flux-2/pro',   pricePerMP: 0.055, notes: 'Highest photorealism. Hero creative.' },
  'flux-2-flex':  { alias: 'flex',  endpoint: 'fal-ai/flux-2/flex',  pricePerMP: 0.060, notes: 'Edit and multi-reference. Used by `edit`.' },
}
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
    '  edit       Edit an existing image with a text prompt (uses flux-2-flex)',
    '  models     List available models and their pricing',
    '',
    'generate options:',
    '  --prompt <text>         Text prompt (required)',
    '  --out <path>            Output file OR dir (trailing / or variations>1 => {basename}-{n}.png)',
    '  --aspect <ratio>        1:1 (default), 16:9, 9:16, 4:3, 3:4, 3:2, 2:3',
    '  --model <name>          flux-2-dev (default) | flux-2-klein | flux-2-pro | flux-2-flex',
    '  --pro                   Shortcut for --model flux-2-pro',
    '  --klein                 Shortcut for --model flux-2-klein',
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
    '  --strength <n>          0.0-1.0, how much to change the input (default 0.85)',
    '  --dry-run',
    '  --json',
    '',
    'Environment:',
    '  FAL_KEY   Required for API calls (not for `models` or --dry-run).',
    '',
    'Exit codes: 0 success, 1 usage, 2 missing key, 3 API error, 4 file I/O error.',
  ].join('\n')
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

function requireKey() {
  if (!API_KEY) {
    errExit(2, {
      error: 'FAL_KEY not set. Create a key at https://fal.ai/dashboard/keys and export FAL_KEY.',
    })
  }
}

function buildGenerateBody(prompt, aspect) {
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

function buildEditBody(prompt, inputPath) {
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

async function callApi(model, body) {
  const endpoint = MODELS[model].endpoint
  const url = `${BASE_URL}/${endpoint}`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Key ${API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let parsed
  try { parsed = JSON.parse(text) } catch { parsed = { _raw: text } }
  return { status: res.status, ok: res.ok, body: parsed, rawText: text, url }
}

function extractImageUrls(response) {
  if (!response || !Array.isArray(response.images)) return []
  return response.images.map(img => img && img.url).filter(Boolean)
}

async function downloadTo(srcUrl, destPath) {
  const res = await fetch(srcUrl)
  if (!res.ok) {
    throw new Error(`Failed to download ${srcUrl}: ${res.status}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  ensureDirFor(destPath)
  fs.writeFileSync(destPath, buf)
}

function friendlyApiError(status, body) {
  if (status === 401) {
    return 'FAL_KEY rejected. Check the key at https://fal.ai/dashboard/keys.'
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

async function cmdModels() {
  const rows = [
    ['MODEL', 'ALIAS', 'PRICE/MP', 'NOTES'],
  ]
  for (const [name, meta] of Object.entries(MODELS)) {
    rows.push([name, meta.alias, `$${meta.pricePerMP.toFixed(3)}`, meta.notes])
  }
  const widths = [16, 8, 12, 0]
  const out = rows.map(r => {
    return r.map((cell, i) => {
      if (i === r.length - 1) return cell
      return String(cell).padEnd(widths[i])
    }).join('')
  }).join('\n')
  process.stdout.write(out + '\n')
  process.stdout.write('\nPricing is per megapixel. A square HD image (1024x1024) is ~1 MP.\n')
}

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
  const body = buildGenerateBody(prompt, aspect)
  const endpoint = MODELS[model].endpoint
  const reqUrl = `${BASE_URL}/${endpoint}`
  const mp = ASPECT_TO_SIZE[aspect].mp
  const costPer = +(MODELS[model].pricePerMP * mp).toFixed(4)
  const totalCost = +(costPer * variations).toFixed(4)

  if (args['dry-run']) {
    emitJson({
      dry_run: true,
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

  requireKey()

  const outPaths = resolveOutputPaths(args.out, variations)

  if (!args.json) {
    process.stderr.write(`▸ generating ${variations} image(s) with ${model} (${mp.toFixed(2)} MP) — est. $${totalCost.toFixed(3)}\n`)
  }

  const results = await Promise.allSettled(
    outPaths.map(async (_, idx) => {
      const r = await callApi(model, body)
      if (!r.ok) {
        const msg = friendlyApiError(r.status, r.body)
        const err = new Error(msg)
        err.apiBody = r.body
        err.status = r.status
        throw err
      }
      const urls = extractImageUrls(r.body)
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

async function cmdEdit() {
  // Edit always uses Flex
  const model = EDIT_MODEL

  const basePrompt = args.prompt
  if (!basePrompt || basePrompt === true) errExit(1, { error: '--prompt required' })
  const input = args.input
  if (!input || input === true) errExit(1, { error: '--input required' })
  if (!args['dry-run']) {
    if (!args.out || args.out === true) errExit(1, { error: '--out required' })
  }

  if (!fs.existsSync(input)) errExit(4, { error: `Input file not found: ${input}` })

  const prompt = composePrompt(basePrompt)
  const body = buildEditBody(prompt, input)
  const endpoint = MODELS[model].endpoint
  const reqUrl = `${BASE_URL}/${endpoint}`
  // Assume ~1 MP for edit cost estimate (actual cost depends on input size)
  const costPer = MODELS[model].pricePerMP

  if (args['dry-run']) {
    const preview = {
      dry_run: true,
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

  requireKey()

  if (!args.json) {
    process.stderr.write(`▸ editing 1 image with ${model} — est. $${costPer.toFixed(3)}/MP\n`)
  }

  const r = await callApi(model, body)
  if (!r.ok) {
    const msg = friendlyApiError(r.status, r.body)
    errExit(3, { error: msg, details: r.body })
  }
  const urls = extractImageUrls(r.body)
  if (urls.length === 0) errExit(3, { error: 'API returned no image URLs', details: r.body })

  try {
    await downloadTo(urls[0], args.out)
  } catch (e) {
    errExit(4, { error: `Failed to save ${args.out}: ${e.message}` })
  }

  const payload = {
    success: true,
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
