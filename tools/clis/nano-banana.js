#!/usr/bin/env node

const API_KEY = process.env.GEMINI_API_KEY
const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models'

const MODELS = {
  'gemini-2.5-flash-image': { alias: 'flash', price: 0.039, notes: 'Default. Good for iteration and batching.' },
  'gemini-3-pro-image':      { alias: 'pro',   price: 0.240, notes: 'Nano Banana Pro. 4K, best text rendering.' },
}
const DEFAULT_MODEL = 'gemini-2.5-flash-image'
const PRO_MODEL = 'gemini-3-pro-image'

const VALID_ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3']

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
    'nano-banana <command> [options]',
    '',
    'Commands:',
    '  generate   Generate new image(s) from a text prompt',
    '  edit       Edit an existing image with a text prompt',
    '  models     List available models and their pricing',
    '',
    'generate options:',
    '  --prompt <text>         Text prompt (required)',
    '  --out <path>            Output file OR dir (trailing / or variations>1 => {basename}-{n}.png)',
    '  --aspect <ratio>        1:1 (default), 16:9, 9:16, 4:3, 3:4, 3:2, 2:3',
    '  --model <name>          gemini-2.5-flash-image (default) | gemini-3-pro-image',
    '  --pro                   Shortcut for --model gemini-3-pro-image',
    '  --variations <n>        1..8, default 1',
    '  --style <text>          Appended as ". Style: <text>"',
    '  --text-in-image <text>  Appended as render-this-text instruction',
    '  --seed <n>              Optional integer seed',
    '  --dry-run               Preview request + cost, no API call',
    '  --json                  Emit JSON to stdout',
    '',
    'edit options:',
    '  --prompt <text>         Edit instruction (required)',
    '  --input <path>          Input image path, PNG/JPEG (required)',
    '  --out <path>            Output file path (required)',
    '  --model <name>          Default gemini-2.5-flash-image',
    '  --pro                   Shortcut for Pro',
    '  --dry-run',
    '  --json',
    '',
    'Environment:',
    '  GEMINI_API_KEY   Required for API calls (not for `models` or --dry-run).',
    '',
    'Exit codes: 0 success, 1 usage, 2 missing key, 3 API error, 4 file I/O error.',
  ].join('\n')
}

function resolveModel() {
  if (args.pro) return PRO_MODEL
  if (args.model) {
    // Support short aliases
    if (args.model === 'flash') return DEFAULT_MODEL
    if (args.model === 'pro') return PRO_MODEL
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
  if (args['text-in-image'] && typeof args['text-in-image'] === 'string') {
    prompt += `. Render this text in the image: "${args['text-in-image']}"`
  }
  return prompt
}

function resolveOutputPaths(outArg, variations) {
  // outArg is required by caller. If ends with / OR variations > 1 -> treat as dir + base.
  // If no basename in that case, use 'nano-banana'.
  const isDirLike = outArg.endsWith('/') || outArg.endsWith(path.sep)
  if (isDirLike || variations > 1) {
    let dir, base
    if (isDirLike) {
      dir = outArg.replace(/[\/\\]+$/, '')
      if (!dir) dir = '.'
      base = 'nano-banana'
    } else {
      // treat as dir-like with basename preserved
      dir = path.dirname(outArg)
      const ext = path.extname(outArg)
      base = path.basename(outArg, ext) || 'nano-banana'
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
      error: 'GEMINI_API_KEY not set. Create a key at https://aistudio.google.com/apikey and export GEMINI_API_KEY.',
    })
  }
}

function buildGenerateBody(prompt, aspect) {
  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio: aspect },
    },
  }
  if (args.seed !== undefined && args.seed !== true) {
    const seed = parseInt(args.seed, 10)
    if (!Number.isNaN(seed)) body.generationConfig.seed = seed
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
  return {
    contents: [{
      parts: [
        { text: prompt },
        { inlineData: { mimeType, data: buf.toString('base64') } },
      ],
    }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
    },
  }
}

async function callApi(model, body) {
  const url = `${BASE_URL}/${model}:generateContent`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'x-goog-api-key': API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let parsed
  try { parsed = JSON.parse(text) } catch { parsed = { _raw: text } }
  return { status: res.status, ok: res.ok, body: parsed, rawText: text }
}

function extractImageB64(response) {
  const parts = response?.candidates?.[0]?.content?.parts
  if (!Array.isArray(parts)) return null
  for (const p of parts) {
    if (p && p.inlineData && p.inlineData.data) return p.inlineData.data
    // Some responses use camelCase inline_data
    if (p && p.inline_data && p.inline_data.data) return p.inline_data.data
  }
  return null
}

function friendlyApiError(status, body) {
  if (status === 429) {
    return 'Gemini API quota exhausted. Link billing at https://console.cloud.google.com/billing — image models are not in the free tier.'
  }
  if (status === 401 || status === 403) {
    return 'GEMINI_API_KEY rejected. Check the key at https://aistudio.google.com/apikey.'
  }
  const apiMsg = body?.error?.message
  return apiMsg ? `Gemini API error ${status}: ${apiMsg}` : `Gemini API error ${status}`
}

async function cmdModels() {
  const rows = [
    ['MODEL', 'ALIASES', 'PRICE/IMAGE', 'NOTES'],
  ]
  for (const [name, meta] of Object.entries(MODELS)) {
    rows.push([name, meta.alias, `$${meta.price.toFixed(3)}`, meta.notes])
  }
  // Fixed-column formatting
  const widths = [28, 10, 14, 0]
  const out = rows.map(r => {
    return r.map((cell, i) => {
      if (i === r.length - 1) return cell
      return String(cell).padEnd(widths[i])
    }).join('')
  }).join('\n')
  process.stdout.write(out + '\n')
}

async function cmdGenerate() {
  const model = resolveModel()
  if (!model) errExit(1, { error: `Unknown --model. Valid: ${Object.keys(MODELS).join(', ')} (or aliases: flash, pro).` })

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
  const url = `${BASE_URL}/${model}:generateContent`
  const costPer = MODELS[model].price
  const totalCost = +(costPer * variations).toFixed(4)

  if (args['dry-run']) {
    emitJson({
      dry_run: true,
      model,
      url,
      prompt,
      aspect,
      variations,
      cost_usd_estimate: totalCost,
      seed: body.generationConfig.seed,
    })
    return
  }

  requireKey()

  const outPaths = resolveOutputPaths(args.out, variations)

  if (!args.json) {
    process.stderr.write(`▸ generating ${variations} image(s) with ${model} — est. $${totalCost.toFixed(3)}\n`)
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
      const b64 = extractImageB64(r.body)
      if (!b64) {
        const err = new Error('API returned no image data')
        err.apiBody = r.body
        throw err
      }
      const outPath = outPaths[idx]
      try {
        ensureDirFor(outPath)
        fs.writeFileSync(outPath, Buffer.from(b64, 'base64'))
      } catch (e) {
        const err = new Error(`Failed to write ${outPath}: ${e.message}`)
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
    // All failed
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
  const model = resolveModel()
  if (!model) errExit(1, { error: `Unknown --model. Valid: ${Object.keys(MODELS).join(', ')} (or aliases: flash, pro).` })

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
  const url = `${BASE_URL}/${model}:generateContent`
  const costPer = MODELS[model].price

  if (args['dry-run']) {
    // Don't dump the base64 image back out in dry-run
    const preview = {
      dry_run: true,
      model,
      url,
      prompt,
      input,
      input_mime: mimeForPath(input),
      input_bytes: fs.statSync(input).size,
      cost_usd_estimate: costPer,
    }
    emitJson(preview)
    return
  }

  requireKey()

  if (!args.json) {
    process.stderr.write(`▸ editing 1 image with ${model} — est. $${costPer.toFixed(3)}\n`)
  }

  const r = await callApi(model, body)
  if (!r.ok) {
    const msg = friendlyApiError(r.status, r.body)
    errExit(3, { error: msg, details: r.body })
  }
  const b64 = extractImageB64(r.body)
  if (!b64) errExit(3, { error: 'API returned no image data', details: r.body })

  try {
    ensureDirFor(args.out)
    fs.writeFileSync(args.out, Buffer.from(b64, 'base64'))
  } catch (e) {
    errExit(4, { error: `Failed to write ${args.out}: ${e.message}` })
  }

  const payload = {
    success: true,
    model,
    variations: 1,
    paths: [args.out],
    cost_usd_estimate: costPer,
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
