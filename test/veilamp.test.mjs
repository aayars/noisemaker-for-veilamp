// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Noise Factor LLC
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { Script, SyntheticModule, createContext } from 'node:vm'

const entry = new URL('../plugin/index.js', import.meta.url)

async function boot({
  imageComposition = false,
  random = 0,
  width = 640,
  height = 360,
  dpr = 1,
  visualizerGranted = true,
  settingsGranted = true,
  initialSettings = {},
  initialNowPlaying = null,
  initialTheme = { name: 'Neon Glass', variant: '', vars: {} },
  lensAspects = null,
  programDsl = {},
  programs = null,
  compileHook = null,
  fftLength = 64
} = {}) {
  const source = await readFile(entry, 'utf8').catch(() => '')
  const manifest = JSON.parse(await readFile(new URL('../plugin/plugin.json', import.meta.url), 'utf8'))
  const listeners = new Map()
  const elements = new Map()
  let focusedId = null

  function makeElement(id) {
    const classes = new Set()
    const props = new Map()
    return {
      id,
      textContent: '',
      disabled: false,
      hidden: false,
      value: '',
      style: {
        setProperty(name, value) { props.set(name, value) },
        getPropertyValue(name) { return props.get(name) || '' },
        removeProperty(name) { props.delete(name) }
      },
      setAttribute(name, value) { this[name] = value },
      getAttribute(name) { return this[name] ?? null },
      classList: {
        add(value) { classes.add(value) },
        remove(value) { classes.delete(value) },
        contains(value) { return classes.has(value) }
      },
      addEventListener(name, fn) {
        const key = `${id}:${name}`
        if (!listeners.has(key)) listeners.set(key, [])
        listeners.get(key).push(fn)
      },
      focus() { focusedId = id },
      contains(target) {
        if (target === this) return true
        if (id === 'tray' && target && ['randomize', 'tap-tempo', 'auto-tempo', 'divider', 'caption-toggle', 'tray-close', 'tempo-value', 'settings-note'].includes(target.id)) return true
        return false
      },
      querySelector(selector) {
        if (id === 'tray' && selector.includes('button')) {
          for (const candidate of ['randomize', 'tap-tempo', 'auto-tempo', 'divider', 'caption-toggle', 'tray-close']) {
            const el = elements.get(candidate)
            if (el && !el.disabled) return el
          }
        }
        return null
      },
      getBoundingClientRect() { return { width, height } }
    }
  }

  for (const id of [
    'stage', 'canvas', 'title', 'credit', 'program-code', 'caption', 'status',
    'randomize', 'tap-tempo', 'auto-tempo', 'tray', 'tray-close', 'divider',
    'tempo-value', 'caption-toggle', 'settings-note'
  ]) {
    elements.set(id, makeElement(id))
  }

  const root = {
    innerHTML: '',
    querySelector(selector) {
      if (selector.startsWith('#')) return elements.get(selector.slice(1))
      if (selector === '.nm-stage') return elements.get('stage')
      return null
    }
  }

  const events = new Map()
  const timeline = []
  const lensEffects = ['filter/lens', 'filter/spiral', 'filter/lens']
  const program = 'search synth, filter, render\nnoise(scale: 10)' +
    (lensAspects || []).map((aspect, i) => `.${lensEffects[i].split('/')[1]}(antialias: false${aspect === null ? '' : `, aspectLens: ${aspect}`})`).join('') +
    '.write(o0)\nrender(o0)'
  const engine = {
    compile(dsl) { timeline.push('dsl-compile'); return { dsl } },
    unparse(compiled, overrides) {
      const target = overrides[0]?.scale
      let dsl = target ? compiled.dsl.replace('scale: 10', `scale: audio(band: audioBand.${['low', 'mid', 'high'][target.band]}, min: ${target.min}, max: ${target.max})`) : compiled.dsl
      let step = 1
      dsl = dsl.replace(/\b(lens|spiral)\(([^)]*)\)/g, (call, name, args) => {
        const aspect = overrides[step++]?.aspectLens
        if (aspect === undefined) return call
        args = args.replace(/,?\s*aspectLens:\s*(true|false)/g, '')
        return `${name}(${args}, aspectLens: ${aspect})`
      })
      return dsl
    },
    extractEffectNamesFromDsl() { return [{ effectId: 'synth/noise' }, ...(lensAspects || []).map((_, i) => ({ effectId: lensEffects[i] }))] },
    extractEffectsFromDsl() { return [{ stepIndex: 0, effectKey: 'synth/noise' }, ...(lensAspects || []).map((_, i) => ({ stepIndex: i + 1, effectKey: lensEffects[i] }))] },
    getEffect(name) {
      if (name === 'synth/noise') return { globals: { scale: { type: 'float', min: 1, max: 100 } } }
      return { globals: { aspectLens: { type: 'boolean', default: true }, antialias: { type: 'boolean', default: true } } }
    },
    formatValue(v) { return String(v) },
    stdEnums: {},
    CanvasRenderer: class {
      constructor() {
        engine.renderer = this
        this.manifest = { 'synth/noise': {} }
        this.compiled = []
        this.frames = []
        this.attempted = []
        this.loopDurationCalls = 0
      }
      async loadManifest() {}
      async loadEffects() {}
      setLoopDuration(seconds) { this.loopDuration = seconds; this.loopDurationCalls++ }
      setAudioState() {
        return this.audioState = {
          spectrum: new Float32Array(128),
          fft: new Float32Array(fftLength),
          waveform: new Float32Array(128),
          setRaw(v) { this.raw = v },
          setRawUnavailable() { this.raw = null }
        }
      }
      async compile(dsl) {
        this.attempted.push(dsl)
        this.activeDsl = dsl
        if (this.started) this.frames.push(dsl)
        if (compileHook) await compileHook(dsl, this)
        this.compiled.push(dsl)
        return {}
      }
      resize() {}
      start() { this.started = true }
      stop() { this.started = false }
    }
  }
  const defaultCards = [
    { code: 'generative', title: 'Noise', author: 'Alex Ayars' },
    { code: 'second', title: 'Another', author: 'Jess Hewitt' },
    { code: 'image', title: 'Image', author: 'Artist' }
  ]
  const cards = programs ?? defaultCards
  const fetchCalls = []
  let clockNow = 0
  const delayed = new Map()
  let nextTimer = 0
  const fetch = async url => { fetchCalls.push(url); throw new Error(`Runtime network request: ${url}`) }
  const embedded = {
    core: engine,
    programs: cards.map(item => ({
      ...item,
      dsl: item.code === 'image' ? 'search synth, render\nmedia().write(o0)\nrender(o0)' : programDsl[item.code] ?? program,
      images: item.code === 'image' && imageComposition ? [{}] : [],
      effects: []
    })),
    async initializeRenderer() {},
    async prepareProgram() {}
  }

  const caps = {
    visualizer: visualizerGranted && manifest.permissions.includes('visualizer'),
    settings: settingsGranted && manifest.permissions.includes('settings'),
    player: manifest.permissions.includes('player'),
    panel: Boolean(manifest.panel)
  }
  let savedSettings = { ...initialSettings }
  const savedSettingsHistory = []
  let closeOptionsCalls = 0
  let currentTheme = initialTheme
  const logs = []
  const subscribed = []

  const veilamp = {
    version: 1,
    caps,
    ready(fn) { fn() },
    on(name, fn) {
      const allowed = {
        viz: caps.visualizer,
        nowplaying: caps.visualizer || caps.player,
        options: caps.visualizer,
        theme: true,
        playback: caps.player
      }
      assert.ok(Object.hasOwn(allowed, name), `Veilamp does not support the ${name} event.`)
      subscribed.push(name)
      if (allowed[name]) events.set(name, fn)
      return () => { if (events.get(name) === fn) events.delete(name) }
    },
    player: {
      async nowPlaying() {
        if (!(caps.visualizer || caps.player)) throw new Error('permission "player" or "visualizer" not granted')
        return initialNowPlaying
      }
    },
    visualizer: {
      async closeOptions() {
        if (!caps.visualizer) throw new Error('permission "visualizer" not granted')
        closeOptionsCalls++
        return null
      }
    },
    settings: {
      get() { return savedSettings },
      async set(obj) {
        if (!caps.settings) throw new Error('permission "settings" not granted')
        savedSettings = { ...obj }
        savedSettingsHistory.push(savedSettings)
        return null
      }
    },
    theme: {
      get() { return currentTheme },
      vars() { return currentTheme.vars }
    },
    log(...args) { logs.push(args) }
  }

  const windowListeners = new Map()
  const context = createContext({
    document: { getElementById() { return root } },
    window: {
      NoisemakerEmbedded: embedded,
      devicePixelRatio: dpr,
      addEventListener(name, fn) {
        if (!windowListeners.has(name)) windowListeners.set(name, [])
        windowListeners.get(name).push(fn)
      },
      requestAnimationFrame(fn) { return globalThis.setTimeout(fn, 0) }
    },
    veilamp,
    fetch,
    ResizeObserver: class { observe() {} },
    performance: { now: () => clockNow },
    Math: Object.assign(Object.create(Math), { random: () => random }),
    console,
    TextEncoder,
    setTimeout(fn, ms) {
      if (ms < 1000) return globalThis.setTimeout(fn, ms)
      const id = ++nextTimer
      delayed.set(id, { fn, ms })
      return id
    },
    clearTimeout(id) { delayed.delete(id); globalThis.clearTimeout(id) }
  })
  const module = new SyntheticModule(Object.keys(engine), function () {
    for (const [key, value] of Object.entries(engine)) this.setExport(key, value)
  }, { context })
  await module.link(() => {})
  await module.evaluate()
  new Script(source, { importModuleDynamically: () => module }).runInContext(context)
  const startupDeadline = Date.now() + 2000
  while (Date.now() < startupDeadline) {
    if (engine.renderer?.started && !elements.get('randomize').disabled) break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok(engine.renderer?.started, 'The plugin must complete startup.')

  function click(id) {
    const fns = listeners.get(`${id}:click`) || []
    assert.ok(fns.length > 0, `No click listener registered for #${id}.`)
    return fns.map(fn => fn())
  }
  function dispatchWindow(name, event = {}) {
    for (const fn of windowListeners.get(name) || []) fn(event)
  }

  return {
    root,
    elements,
    listeners,
    events,
    subscribed,
    engine,
    fetchCalls,
    timeline,
    logs,
    click,
    dispatchWindow,
    getFocusedId: () => focusedId,
    getCloseOptionsCalls: () => closeOptionsCalls,
    getSavedSettings: () => savedSettings,
    savedSettingsHistory,
    setClock(value) { clockNow = value },
    emitTheme(nextTheme) { currentTheme = nextTheme; events.get('theme')?.(nextTheme) },
    runDelayed() { for (const { fn } of delayed.values()) fn(); delayed.clear() }
  }
}

async function finishRandomization(app) {
  const deadline = Date.now() + 1000
  while (app.elements.get('randomize').disabled && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(app.elements.get('randomize').disabled, false)
}

test('The randomizer loads a curated program with live audio inputs', async () => {
  const app = await boot()
  assert.match(app.root.innerHTML, /<canvas/)
  assert.match(app.root.innerHTML, /<svg viewBox="0 0 24 24" aria-hidden="true"/)
  assert.equal(app.engine.renderer?.started, true)
  assert.match(app.engine.renderer.compiled.at(-1), /audio\(band: audioBand\./)
  assert.equal(app.elements.get('title').textContent, 'Noise')
  assert.equal(app.elements.get('credit').textContent, 'by Alex Ayars')
  assert.equal(app.elements.get('tray').hidden, true)
})

test('Audio bounds stay within the normalized engine range', async () => {
  for (const random of [0, 0.5, 0.99]) {
    const app = await boot({ random })
    const dsl = app.engine.renderer.compiled.at(-1)
    const bounds = dsl.match(/min: ([\d.-]+), max: ([\d.-]+)/)
    assert.ok(bounds, 'The program must contain audio bounds.')
    const min = Number(bounds[1])
    const max = Number(bounds[2])
    assert.ok(min >= 0 && min <= 1, `The minimum ${min} is outside 0..1.`)
    assert.ok(max >= 0 && max <= 1, `The maximum ${max} is outside 0..1.`)
    assert.notEqual(min, max, 'The audio input must change the parameter.')
  }
})

test('The bundled catalog makes no runtime network requests', async () => {
  const app = await boot()
  assert.deepEqual(app.fetchCalls, [])
  app.click('randomize')
  await finishRandomization(app)
  assert.deepEqual(app.fetchCalls, [])
})

test('The randomizer shows the loading message immediately', async () => {
  const app = await boot()
  app.click('randomize')
  assert.equal(app.elements.get('status').textContent, 'Randomizing...')
})

test('The UI handles input before the randomizer compiles another DSL program', async () => {
  const app = await boot()
  const previousCompiles = app.timeline.length
  app.click('randomize')
  let statusDuringUiTask
  await new Promise(resolve => setTimeout(() => {
    statusDuringUiTask = app.elements.get('status').textContent
    app.timeline.push('ui-task')
    app.events.get('options')({ open: true })
    resolve()
  }, 0))
  const deadline = Date.now() + 1000
  while (app.timeline.length < previousCompiles + 2 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(statusDuringUiTask, 'Randomizing...')
  assert.equal(app.elements.get('tray').hidden, false)
  assert.deepEqual(app.timeline.slice(previousCompiles, previousCompiles + 2), ['ui-task', 'dsl-compile'])
})

test('Veilamp spectrum, proportional FFT, and waveform data set Noisemaker audio state', async () => {
  const app = await boot({ fftLength: 64 })
  assert.ok(app.events.has('viz'))
  const rawBars = Float32Array.from({ length: 32 }, (_, i) => (i < 8 ? 1 : i === 31 ? 0.75 : 0))
  app.events.get('viz')({
    bars: Array(32).fill(0),
    rawBars,
    left: 0.8,
    right: 0.2,
    wave: [-1, Number.NaN, 1]
  })
  const audio = app.engine.renderer.audioState
  assert.ok(audio.low > audio.mid)
  assert.ok(audio.vol > 0)
  assert.equal(audio.fft[0], 1)
  assert.equal(audio.fft[63], 0.75)
  assert.equal(audio.waveform[0], 0)
  assert.equal(audio.waveform[64], 0.5)
  assert.equal(audio.waveform[127], 1)
})

test('The randomizer skips programs with images', async () => {
  const app = await boot({ imageComposition: true, random: 0.99 })
  assert.match(app.engine.renderer.compiled.at(-1), /noise\(/)
  assert.doesNotMatch(app.engine.renderer.compiled.at(-1), /media\(/)
})

test('The plugin uses nowplaying without requesting player permission or playback events', async () => {
  const app = await boot({
    initialNowPlaying: { source: 'local', trackId: 1, title: 'First', artist: 'Band', album: 'Album', playing: true }
  })
  assert.equal(app.subscribed.includes('playback'), false)
  assert.ok(app.events.has('viz'))
  assert.ok(app.events.has('nowplaying'))
  assert.ok(app.events.has('options'))
  assert.ok(app.events.has('theme'))
  assert.equal(app.elements.get('title').textContent, 'Noise')

  const nowplaying = app.events.get('nowplaying')
  nowplaying({ source: 'local', trackId: 1, title: 'First', artist: 'Band', album: 'Album', playing: true })
  assert.equal(app.engine.renderer.compiled.length, 1)

  nowplaying({ source: 'local', trackId: 2, title: 'Second', artist: 'Band', album: 'Album', playing: true })
  await finishRandomization(app)
  assert.equal(app.elements.get('title').textContent, 'Another')
  assert.equal(app.elements.get('credit').textContent, 'by Jess Hewitt')

  app.events.get('viz')({ rawBars: Array(32).fill(1), wave: Array(96).fill(1), left: 1, right: 1 })
  nowplaying({ source: 'local', trackId: 2, title: 'Second', artist: 'Band', album: 'Album', playing: false })
  assert.equal(app.engine.renderer.audioState.vol, 0)
  assert.equal(app.engine.renderer.audioState.waveform[0], 0.5)
  app.events.get('viz')({ rawBars: Array(32).fill(1), wave: Array(96).fill(1), left: 1, right: 1 })
  assert.equal(app.engine.renderer.audioState.vol, 0, 'Queued audio frames must stay silent during pause.')

  nowplaying({ source: 'local', trackId: 2, title: 'Second', artist: 'Band', album: 'Album', playing: true })
  app.events.get('viz')({ rawBars: Array(32).fill(1), wave: Array(96).fill(1), left: 1, right: 1 })
  assert.equal(app.engine.renderer.audioState.vol, 1)
})

test('Radio and broadcast metadata changes randomize visuals without triggering on empty source', async () => {
  const app = await boot()
  const nowplaying = app.events.get('nowplaying')
  nowplaying({ source: 'radio', trackId: null, title: 'Track A', artist: 'DJ One', album: '', playing: true })
  assert.equal(app.engine.renderer.compiled.length, 1)

  nowplaying({ source: 'none', trackId: null, title: '', artist: '', album: '', playing: false })
  assert.equal(app.engine.renderer.compiled.length, 1)

  nowplaying({ source: 'radio', trackId: null, title: 'Track B', artist: 'DJ One', album: '', playing: true })
  await finishRandomization(app)
  assert.equal(app.engine.renderer.compiled.length, 2)
})

test('Veilamp options event opens and closes controls and internal dismiss calls closeOptions', async () => {
  const app = await boot()
  assert.equal(app.elements.get('tray').hidden, true)

  app.events.get('options')({ open: true })
  assert.equal(app.elements.get('tray').hidden, false)
  assert.equal(app.getFocusedId(), 'randomize')
  assert.equal(app.getCloseOptionsCalls(), 0)

  app.events.get('options')({ open: false })
  assert.equal(app.elements.get('tray').hidden, true)
  assert.equal(app.getCloseOptionsCalls(), 0)

  app.events.get('options')({ open: true })
  app.click('tray-close')
  assert.equal(app.elements.get('tray').hidden, true)
  assert.equal(app.getCloseOptionsCalls(), 1)

  app.events.get('options')({ open: true })
  let prevented = false
  app.dispatchWindow('keydown', { key: 'Escape', preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(app.elements.get('tray').hidden, true)
  assert.equal(app.getCloseOptionsCalls(), 2)

  app.events.get('options')({ open: true })
  app.dispatchWindow('pointerdown', { target: app.elements.get('randomize') })
  assert.equal(app.elements.get('tray').hidden, false)
  app.dispatchWindow('pointerdown', { target: app.elements.get('canvas') })
  assert.equal(app.elements.get('tray').hidden, true)
  assert.equal(app.getCloseOptionsCalls(), 3)
})

test('Keyboard shortcuts ignore modifier combinations', async () => {
  const app = await boot()
  const before = app.engine.renderer.compiled.length
  app.dispatchWindow('keydown', { key: 'r', ctrlKey: true, repeat: false })
  app.dispatchWindow('keydown', { key: 'r', metaKey: true, repeat: false })
  app.dispatchWindow('keydown', { key: 't', altKey: true, repeat: false })
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(app.engine.renderer.compiled.length, before)

  app.dispatchWindow('keydown', { key: 'r', repeat: false })
  await finishRandomization(app)
  assert.equal(app.engine.renderer.compiled.length, before + 1)
})

test('Optional title and program code stay hidden by default and fade when enabled', async () => {
  const app = await boot()
  assert.equal(app.elements.get('program-code').textContent, 'generative')
  assert.equal(app.elements.get('caption-toggle')['aria-pressed'], 'false')
  assert.equal(app.elements.get('caption').classList.contains('is-hidden'), true)
  app.click('caption-toggle')
  assert.equal(app.elements.get('caption-toggle')['aria-pressed'], 'true')
  assert.equal(app.elements.get('caption').classList.contains('is-hidden'), false)
  app.runDelayed()
  assert.equal(app.elements.get('caption').classList.contains('is-hidden'), true)
  app.click('caption-toggle')
  assert.equal(app.elements.get('caption-toggle')['aria-pressed'], 'false')
  assert.equal(app.elements.get('caption').classList.contains('is-hidden'), true)
})

test('The divider cycles from /4 and sets loop duration', async () => {
  const app = await boot()
  assert.equal(app.elements.get('divider').textContent, '/4')
  assert.equal(app.elements.get('tempo-value').textContent, '140 BPM /4 · Auto')
  assert.equal(app.engine.renderer.loopDuration, (60 / 140) * 4 * 4)
  app.click('divider')
  assert.equal(app.elements.get('divider').textContent, '/8')
  assert.equal(app.elements.get('tempo-value').textContent, '140 BPM /8 · Auto')
  assert.equal(app.engine.renderer.loopDuration, (60 / 140) * 4 * 8)
  assert.match(app.elements.get('status').textContent, /140 BPM \/8/)
  app.click('divider')
  assert.equal(app.elements.get('divider').textContent, '/16')
  app.click('divider')
  assert.equal(app.elements.get('divider').textContent, '/1')
})

test('Tempo taps set manual BPM and switch out of auto tempo', async () => {
  const app = await boot()
  app.setClock(1000); app.click('tap-tempo')
  app.setClock(1500); app.click('tap-tempo')
  app.setClock(2000); app.click('tap-tempo')
  assert.equal(app.engine.renderer.loopDuration, 8)
  assert.equal(app.elements.get('auto-tempo')['aria-pressed'], 'false')
  assert.equal(app.elements.get('tempo-value').textContent, '120 BPM /4')
  assert.match(app.elements.get('status').textContent, /120 BPM/)
})

test('Veilamp beat frames drive auto tempo with hysteresis and track-change holdoff', async () => {
  const app = await boot()
  const viz = app.events.get('viz')
  const frame = (bpm, confidence) => ({
    rawBars: Array(32).fill(0.5),
    left: 0.5,
    right: 0.5,
    beat: { bpm, confidence, phase: 0, count: 1, nextBeatMs: 250, periodMs: 60000 / bpm }
  })

  // Low confidence does not change tempo.
  for (let i = 0; i < 8; i++) {
    app.setClock(i * 40)
    viz(frame(120, 0.2))
  }
  assert.equal(app.engine.renderer.loopDuration, (60 / 140) * 4 * 4)

  // High confidence locks tempo once settled.
  for (let i = 0; i < 6; i++) {
    app.setClock(1000 + i * 40)
    viz(frame(120, 0.85))
  }
  assert.equal(app.engine.renderer.loopDuration, 8)
  assert.equal(app.elements.get('tempo-value').textContent, '120 BPM /4 · Auto')
  const callsAfterLock = app.engine.renderer.loopDurationCalls

  // Small jitter does not repeatedly reset loop start time.
  for (let i = 0; i < 10; i++) {
    app.setClock(6000 + i * 40)
    viz(frame(120.4, 0.9))
  }
  assert.equal(app.engine.renderer.loopDurationCalls, callsAfterLock)

  // Track change applies a 4 s holdoff before accepting new beat readings.
  app.events.get('nowplaying')({ source: 'local', trackId: 1, playing: true })
  app.setClock(10000)
  app.events.get('nowplaying')({ source: 'local', trackId: 2, playing: true })
  await finishRandomization(app)
  for (let i = 0; i < 8; i++) {
    app.setClock(11000 + i * 40)
    viz(frame(96, 0.95))
  }
  assert.equal(app.engine.renderer.loopDuration, 8, 'Beat tracker must wait out track-change holdoff.')

  for (let i = 0; i < 8; i++) {
    app.setClock(14500 + i * 40)
    viz(frame(96, 0.95))
  }
  assert.equal(app.engine.renderer.loopDuration, (60 / 96) * 4 * 4)

  // Manual TAP disables auto tempo; AUTO button re-enables it.
  app.setClock(20000); app.click('tap-tempo')
  app.setClock(20600); app.click('tap-tempo')
  assert.equal(app.engine.renderer.loopDuration, (60 / 100) * 4 * 4)
  for (let i = 0; i < 8; i++) {
    app.setClock(25000 + i * 40)
    viz(frame(128, 0.95))
  }
  assert.equal(app.engine.renderer.loopDuration, (60 / 100) * 4 * 4)
  app.setClock(25500)
  app.click('auto-tempo')
  assert.equal(app.elements.get('auto-tempo')['aria-pressed'], 'true')
  assert.equal(app.engine.renderer.loopDuration, (60 / 128) * 4 * 4)
})

test('Settings persist preferences across mounts and degrade cleanly when denied', async () => {
  const first = await boot({
    initialSettings: { tempoMode: 'manual', tempoBpm: 128, tempoDivider: 8, showCaptions: true }
  })
  assert.equal(first.elements.get('divider').textContent, '/8')
  assert.equal(first.elements.get('tempo-value').textContent, '128 BPM /8')
  assert.equal(first.elements.get('auto-tempo')['aria-pressed'], 'false')
  assert.equal(first.elements.get('caption-toggle')['aria-pressed'], 'true')
  assert.equal(first.elements.get('settings-note').hidden, true)

  first.click('divider')
  assert.equal(first.getSavedSettings().tempoDivider, 16)
  assert.equal(first.getSavedSettings().tempoBpm, 128)
  assert.equal(first.getSavedSettings().tempoMode, 'manual')
  assert.equal(first.getSavedSettings().showCaptions, true)

  const denied = await boot({ settingsGranted: false })
  assert.equal(denied.elements.get('settings-note').hidden, false)
  denied.click('divider')
  assert.equal(denied.elements.get('divider').textContent, '/8')
  assert.equal(denied.savedSettingsHistory.length, 0)
})

test('Veilamp theme variables style the visualizer controls', async () => {
  const app = await boot({
    initialTheme: { name: 'Aurora', variant: '', vars: { '--cyan': '#5fe0ff', '--text': '#ffffff' } }
  })
  assert.equal(app.elements.get('stage').style.getPropertyValue('--nm-accent'), '#5fe0ff')
  assert.equal(app.elements.get('stage').style.getPropertyValue('--nm-text'), '#ffffff')

  app.emitTheme({ name: 'Amber', variant: 'Warm', vars: { '--cyan': '#ffb000', '--text-dim': '#ccbbaa' } })
  assert.equal(app.elements.get('stage').style.getPropertyValue('--nm-accent'), '#ffb000')
  assert.equal(app.elements.get('stage').style.getPropertyValue('--nm-text-dim'), '#ccbbaa')
})

test('The canvas uses half pixel density in large windows', async () => {
  const boundary = await boot({ width: 1024, height: 768 })
  assert.equal(boundary.elements.get('canvas').width, 1024)
  const large = await boot({ width: 1200, height: 800 })
  assert.equal(large.elements.get('canvas').width, 600)
  assert.equal(large.elements.get('canvas').height, 400)
})

test('Every lens step disables square aspect while preserving other Boolean settings', async () => {
  const app = await boot({ lensAspects: [true, null, false], width: 1800, height: 180 })
  function check(dsl) {
    const calls = [...dsl.matchAll(/\b(lens|spiral)\(([^)]*)\)/g)]
    assert.equal(calls.length, 3)
    for (const [, , args] of calls) {
      assert.match(args, /aspectLens: false/)
      assert.match(args, /antialias: false/)
    }
    assert.match(dsl, /audio\(band: audioBand\./)
  }
  check(app.engine.renderer.compiled.at(-1))
  const previous = app.engine.renderer.compiled.length
  app.click('randomize')
  await finishRandomization(app)
  assert.equal(app.engine.renderer.compiled.length, previous + 1)
  check(app.engine.renderer.compiled.at(-1))
})

test('A single-program catalog can randomize again without failing', async () => {
  const app = await boot({ programs: [{ code: 'solo', title: 'Solo', author: 'Alex Ayars' }] })
  assert.equal(app.elements.get('program-code').textContent, 'solo')
  app.click('randomize')
  await finishRandomization(app)
  assert.equal(app.engine.renderer.compiled.length, 2)
  assert.equal(app.elements.get('status').textContent, '')
})

const recoveryPrograms = {
  generative: 'search synth, filter, render\nnoise(scale: 10).lens(aspectLens: false).write(o0)\nrender(o0)',
  second: 'search synth, filter, render\nnoise(scale: 10).spiral(aspectLens: false).write(o0)\nrender(o0)'
}

test('A failed candidate compile restores the accepted visual before rendering resumes', async () => {
  const app = await boot({
    programDsl: recoveryPrograms,
    compileHook(dsl) {
      if (dsl.includes('.spiral(')) throw new Error('Shader compilation failed.')
    }
  })
  const accepted = app.engine.renderer.activeDsl
  app.click('randomize')
  await finishRandomization(app)
  assert.equal(app.engine.renderer.activeDsl, accepted)
  assert.equal(app.engine.renderer.started, true)
  assert.equal(app.engine.renderer.attempted.length, 3)
  assert.equal(app.engine.renderer.frames.some(dsl => dsl.includes('.spiral(')), false)
  assert.equal(app.elements.get('title').textContent, 'Noise')
  assert.equal(app.elements.get('program-code').textContent, 'generative')
  assert.equal(app.elements.get('status').textContent, 'Shader compilation failed.')
})

test('Incompatible candidates leave the accepted visual running without a recovery compile', async () => {
  const app = await boot({ programDsl: { second: '' } })
  const accepted = app.engine.renderer.activeDsl
  app.click('randomize')
  await finishRandomization(app)
  assert.equal(app.engine.renderer.activeDsl, accepted)
  assert.equal(app.engine.renderer.started, true)
  assert.equal(app.engine.renderer.attempted.length, 1)
})

test('A failed recovery keeps rendering stopped and releases the randomizer', async () => {
  let calls = 0
  const app = await boot({
    programDsl: recoveryPrograms,
    compileHook() {
      if (++calls > 1) throw new Error('The renderer is unavailable.')
    }
  })
  app.click('randomize')
  await finishRandomization(app)
  assert.equal(app.engine.renderer.started, false)
  assert.equal(app.elements.get('status').textContent, 'Noisemaker could not restore the previous program.')
  assert.equal(app.elements.get('program-code').textContent, 'generative')
})

test('Denied visualizer permission reports a status message without subscribing to viz', async () => {
  const app = await boot({ visualizerGranted: false })
  assert.equal(app.events.has('viz'), false)
  assert.equal(app.elements.get('status').textContent, 'Grant the visualizer permission in Veilamp to receive audio.')
})
