// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Noise Factor LLC
// Veilamp runs this file as a classic script in a sandboxed srcdoc iframe.
// The build embeds the engine, effects, and curated programs in the entry script.
// Veilamp routes local audio, nowplaying metadata, and options events to the visualizer.
(function () {
  'use strict'

  const embedded = window.NoisemakerEmbedded
  const DIVIDERS = [1, 2, 4, 8, 16]
  const BEAT_CONFIDENCE_MIN = 0.4
  const BEAT_TRACK_HOLDOFF_MS = 4000
  const BEAT_UPDATE_COOLDOWN_MS = 4000
  const BEAT_MIN_STABLE_FRAMES = 6
  const BEAT_BPM_DELTA_MIN = 2
  const BEAT_FRESH_MS = 2000

  const root = document.getElementById('app')
  root.innerHTML = `
    <style>
      html, body { width:100%; height:100%; margin:0; padding:0; overflow:hidden; background:#05070d; }
      #app { position:fixed; inset:0; overflow:hidden; }
      #app, #app * { box-sizing:border-box; }
      .nm-stage { position:absolute; inset:0; overflow:hidden;
        --nm-accent:#64c9d8;
        --nm-border:#64c9d8;
        --nm-surface:#081923ec;
        --nm-text:#e9f6fa;
        --nm-text-dim:#c4d7df;
        --nm-focus:#b1efff;
        --nm-control-size:min(40px, max(24px, calc((100vw - 48px) / 6)), max(24px, calc((100vh - 36px) / 2)));
        font:12px/1.3 system-ui,sans-serif; color:var(--nm-text); }
      .nm-stage canvas { position:absolute; inset:0; display:block; width:100%; height:100%; }
      .nm-caption { position:absolute; left:16px; bottom:16px; right:72px; pointer-events:none;
        text-shadow:0 1px 8px #000,0 2px 20px #000;
        opacity:1; transition:opacity .8s ease; }
      .nm-caption.is-hidden { opacity:0; }
      .nm-caption strong { display:block; font-size:14px; font-weight:650; letter-spacing:.02em; }
      .nm-caption small, .nm-caption code { display:block; margin-top:3px; color:var(--nm-text-dim); }
      .nm-caption code { font:11px/1.3 ui-monospace,SFMono-Regular,monospace; }
      .nm-tray { position:absolute; right:16px; bottom:16px; display:flex; flex-direction:column; align-items:stretch;
        max-width:calc(100vw - 32px); gap:6px; padding:8px; border:1px solid var(--nm-border); border-radius:6px;
        background:var(--nm-surface); box-shadow:0 8px 24px #0009; }
      .nm-tray[hidden] { display:none; }
      .nm-tray-info { display:flex; flex-direction:column; gap:3px; min-width:0; }
      .nm-tray-actions { display:flex; flex-wrap:wrap; gap:6px; }
      .nm-tempo-value { color:var(--nm-text-dim); font-variant-numeric:tabular-nums; }
      .nm-settings-note { color:#f5dfb4; font-size:11px; line-height:1.3; max-width:260px; }
      .nm-settings-note[hidden] { display:none; }
      .nm-action { min-width:var(--nm-control-size); min-height:var(--nm-control-size);
        width:var(--nm-control-size); height:var(--nm-control-size);
        display:grid; place-items:center; padding:0; cursor:pointer;
        border:1px solid var(--nm-border); border-radius:3px; color:var(--nm-text); background:#102331d9; }
      .nm-action svg { width:min(22px, calc(var(--nm-control-size) - 8px)); height:min(22px, calc(var(--nm-control-size) - 8px)); fill:currentColor; }
      .nm-action .nm-text-icon { font:700 10px/1 system-ui,sans-serif; letter-spacing:.04em; }
      .nm-action[aria-pressed="true"] { border-color:var(--nm-accent); background:#1a4759;
        background:color-mix(in srgb, var(--nm-accent) 26%, #0b1822); }
      .nm-action:not(:disabled):hover { background:#205068;
        background:color-mix(in srgb, var(--nm-accent) 34%, #0b1822); }
      .nm-action:focus-visible { outline:2px solid var(--nm-focus); outline-offset:2px; }
      .nm-action:disabled { opacity:.45; cursor:default; border-color:#78868e; color:#aab4ba; background:#151c23; }
      .nm-divider { font:700 12px system-ui,sans-serif; }
      .nm-status { position:absolute; top:16px; left:16px; max-width:min(60vw, 420px); max-height:calc(100% - 32px);
        overflow:hidden; overflow-wrap:anywhere; color:#f5dfb4;
        text-shadow:0 1px 8px #000; pointer-events:none; }
      @media (prefers-reduced-motion:reduce) {
        .nm-caption { transition:none; }
      }
      @media (max-width:240px), (max-height:150px) {
        .nm-tray { right:4px; bottom:4px; max-width:calc(100vw - 8px); gap:4px; padding:4px; }
        .nm-caption { left:4px; right:4px; bottom:4px;
          max-height:calc(100% - 8px); overflow:hidden; overflow-wrap:anywhere; }
        .nm-status { top:4px; left:4px; max-width:calc(100vw - 8px); max-height:calc(100% - 8px); }
        .nm-tray-actions { gap:4px; }
        .nm-tempo-value { font-size:10px; }
        .nm-action .nm-text-icon { font-size:9px; }
        .nm-divider { font-size:10px; }
      }
    </style>
    <div class="nm-stage" id="stage">
      <canvas id="canvas" aria-label="Noisemaker visualizer"></canvas>
      <div class="nm-status" id="status" role="status" aria-live="polite"></div>
      <div class="nm-caption is-hidden" id="caption"><strong id="title">Noisemaker</strong><small id="credit"></small><code id="program-code"></code></div>
      <div class="nm-tray" id="tray" role="dialog" aria-label="Noisemaker controls" hidden>
        <div class="nm-tray-info">
          <div class="nm-tempo-value" id="tempo-value"></div>
          <div class="nm-settings-note" id="settings-note" hidden>Grant the settings permission in Veilamp to save options.</div>
        </div>
        <div class="nm-tray-actions">
          <button class="nm-action" id="randomize" type="button" aria-label="Randomize the visual program" title="Randomize (R)"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1 .9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2ZM7.5 9A1.5 1.5 0 1 1 9 7.5 1.5 1.5 0 0 1 7.5 9Zm0 9A1.5 1.5 0 1 1 9 16.5 1.5 1.5 0 0 1 7.5 18ZM12 13.5a1.5 1.5 0 1 1 1.5-1.5A1.5 1.5 0 0 1 12 13.5ZM16.5 18a1.5 1.5 0 1 1 1.5-1.5 1.5 1.5 0 0 1-1.5 1.5Zm0-9A1.5 1.5 0 1 1 18 7.5 1.5 1.5 0 0 1 16.5 9Z"/></svg></button>
          <button class="nm-action" id="tap-tempo" type="button" aria-label="TAP tempo" title="TAP tempo (T)"><span class="nm-text-icon" aria-hidden="true">TAP</span></button>
          <button class="nm-action" id="auto-tempo" type="button" aria-label="AUTO tempo" aria-pressed="true" title="Follow music tempo"><span class="nm-text-icon" aria-hidden="true">AUTO</span></button>
          <button class="nm-action nm-divider" id="divider" type="button" aria-label="Time divider /4" title="Change time divider">/4</button>
          <button class="nm-action" id="caption-toggle" type="button" aria-label="Show composition information" aria-pressed="false" title="Show composition information"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8Zm-1-9h2v6h-2Zm0-4h2v2h-2Z"/></svg></button>
          <button class="nm-action" id="tray-close" type="button" aria-label="Close controls" title="Close controls (Esc)"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M18.3 5.71 12 12l6.3 6.29-1.41 1.42L10.59 13.4 4.29 19.71 2.88 18.3 9.17 12 2.88 5.71 4.29 4.29l6.3 6.3 6.29-6.3Z"/></svg></button>
        </div>
      </div>
    </div>`

  const stage = root.querySelector('#stage')
  const canvas = root.querySelector('#canvas')
  const title = root.querySelector('#title')
  const credit = root.querySelector('#credit')
  const programCode = root.querySelector('#program-code')
  const caption = root.querySelector('#caption')
  const captionToggle = root.querySelector('#caption-toggle')
  const status = root.querySelector('#status')
  const button = root.querySelector('#randomize')
  const tapButton = root.querySelector('#tap-tempo')
  const autoButton = root.querySelector('#auto-tempo')
  const tray = root.querySelector('#tray')
  const trayClose = root.querySelector('#tray-close')
  const dividerButton = root.querySelector('#divider')
  const tempoValue = root.querySelector('#tempo-value')
  const settingsNote = root.querySelector('#settings-note')

  let showCaptions = false
  let core = null
  let renderer = null
  let audio = null
  let randomizing = null
  let currentCode = null
  let currentDsl = null
  let trackKey = null
  let playbackPlaying = true
  let hasVisualizer = true
  let canSave = false
  let captionTimer = null
  let statusTimer = null
  let taps = []
  let tempoMode = 'auto'
  let tempoBpm = 140
  let tempoDivider = 4
  let beatHoldUntil = 0
  let beatSmoothBpm = null
  let beatStableFrames = 0
  let lastAutoTempoAt = -Infinity
  let lastBeatReading = null

  button.disabled = true
  tray.hidden = true
  settingsNote.hidden = true
  caption.classList.add('is-hidden')
  captionToggle.setAttribute('aria-pressed', 'false')
  autoButton.setAttribute('aria-pressed', 'true')
  dividerButton.textContent = '/4'

  function setStatus(message, duration = 0) {
    clearTimeout(statusTimer)
    status.textContent = message
    if (message && duration) statusTimer = setTimeout(() => { status.textContent = '' }, duration)
  }

  function showCaption() {
    clearTimeout(captionTimer)
    if (!showCaptions) { caption.classList.add('is-hidden'); return }
    caption.classList.remove('is-hidden')
    captionTimer = setTimeout(() => caption.classList.add('is-hidden'), 4200)
  }

  // Show the loading status before the plugin starts heavy work.
  // Let the UI process input events before the plugin starts heavy work.
  function yieldToUi() {
    return new Promise(resolve => {
      if (typeof window.requestAnimationFrame !== 'function') {
        setTimeout(resolve, 0)
        return
      }
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        resolve()
      }
      const fallback = setTimeout(finish, 120)
      window.requestAnimationFrame(() => {
        if (finished) return
        clearTimeout(fallback)
        setTimeout(finish, 0)
      })
    })
  }

  function clamp01(value) {
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
  }

  function isSampleArray(values) {
    return values && (Array.isArray(values) || ArrayBuffer.isView(values))
  }

  function meanBins(values, start, end) {
    let sum = 0
    for (let i = start; i < end; i++) sum += clamp01(values[i])
    return sum / (end - start)
  }

  function resize() {
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const largeWindow = Math.max(rect.width, rect.height) > 1024
    const scale = Math.min(window.devicePixelRatio || 1, 1.5) * (largeWindow ? 0.5 : 1)
    const width = Math.max(1, Math.min(1920, Math.round(rect.width * scale)))
    const height = Math.max(1, Math.min(1080, Math.round(rect.height * scale)))
    if (canvas.width === width && canvas.height === height) return
    canvas.width = width
    canvas.height = height
    renderer?.resize(width, height)
  }

  function applyTheme(theme) {
    const vars = theme?.vars
    if (!vars || typeof vars !== 'object' || !stage?.style?.setProperty) return
    const setVar = (name, value) => {
      if (typeof value === 'string' && value.trim()) stage.style.setProperty(name, value.trim())
    }
    setVar('--nm-accent', vars['--cyan'])
    setVar('--nm-border', vars['--glass-border-bright'] || vars['--cyan'])
    setVar('--nm-surface', vars['--glass-strong'] || vars['--bg-1'])
    setVar('--nm-text', vars['--text'])
    setVar('--nm-text-dim', vars['--text-dim'])
    setVar('--nm-focus', vars['--cyan'])
  }

  function syncControlsUi() {
    dividerButton.textContent = `/${tempoDivider}`
    dividerButton.setAttribute('aria-label', `Time divider /${tempoDivider}`)
    autoButton.setAttribute('aria-pressed', String(tempoMode === 'auto'))
    captionToggle.setAttribute('aria-pressed', String(showCaptions))
    settingsNote.hidden = canSave
    updateTempoLabel()
  }

  function updateTempoLabel() {
    const suffix = tempoMode === 'auto' ? ' · Auto' : ''
    tempoValue.textContent = `${Math.round(tempoBpm)} BPM /${tempoDivider}${suffix}`
  }

  function applyTempo() {
    updateTempoLabel()
    if (renderer) renderer.setLoopDuration((60 / tempoBpm) * 4 * tempoDivider)
  }

  function saveSettings() {
    if (!canSave) return
    const payload = {
      tempoMode,
      tempoBpm: Math.round(tempoBpm),
      tempoDivider,
      showCaptions
    }
    Promise.resolve(veilamp.settings.set(payload)).catch(error => {
      veilamp.log('Noisemaker could not save settings:', error?.message || error)
    })
  }

  function restoreSettings(saved) {
    if (!saved || typeof saved !== 'object') return
    if (saved.tempoMode === 'auto' || saved.tempoMode === 'manual') tempoMode = saved.tempoMode
    if (Number.isFinite(saved.tempoBpm) && saved.tempoBpm > 40 && saved.tempoBpm < 300) tempoBpm = saved.tempoBpm
    if (DIVIDERS.includes(saved.tempoDivider)) tempoDivider = saved.tempoDivider
    if (typeof saved.showCaptions === 'boolean') showCaptions = saved.showCaptions
  }

  function setTrayOpen(open, notifyHost) {
    const next = Boolean(open)
    if (tray.hidden === !next) {
      if (!next && notifyHost) void veilamp.visualizer?.closeOptions?.()
      return
    }
    tray.hidden = !next
    if (next) {
      tray.querySelector('button:not(:disabled)')?.focus?.({ preventScroll: true })
    } else if (notifyHost) {
      void veilamp.visualizer?.closeOptions?.()
    }
  }

  function resetBeatTracking(holdMs = 0) {
    beatHoldUntil = holdMs > 0 ? performance.now() + holdMs : 0
    beatSmoothBpm = null
    beatStableFrames = 0
    lastAutoTempoAt = -Infinity
  }

  function updateAutoTempo(beat) {
    if (!beat || typeof beat !== 'object') return
    const now = performance.now()
    const validBeat = Number.isFinite(beat.bpm) && beat.bpm > 40 && beat.bpm < 300 &&
      Number.isFinite(beat.confidence) && beat.confidence >= BEAT_CONFIDENCE_MIN
    if (validBeat) lastBeatReading = { bpm: beat.bpm, at: now }
    if (tempoMode !== 'auto') return
    if (now < beatHoldUntil) return
    if (!validBeat) {
      beatStableFrames = 0
      return
    }
    beatSmoothBpm = beatSmoothBpm === null
      ? beat.bpm
      : beatSmoothBpm + (beat.bpm - beatSmoothBpm) * 0.2
    beatStableFrames++
    if (beatStableFrames < BEAT_MIN_STABLE_FRAMES) return
    const candidate = Math.round(beatSmoothBpm)
    const firstLock = lastAutoTempoAt === -Infinity
    const minDelta = firstLock ? 1 : BEAT_BPM_DELTA_MIN
    if ((firstLock || now - lastAutoTempoAt >= BEAT_UPDATE_COOLDOWN_MS) && Math.abs(candidate - tempoBpm) >= minDelta) {
      tempoBpm = candidate
      lastAutoTempoAt = now
      applyTempo()
    }
  }

  function routeViz(frame) {
    if (!audio || !frame) return
    if (!playbackPlaying) { silence(); return }
    const bars = isSampleArray(frame.rawBars) && frame.rawBars.length === 32
      ? frame.rawBars : frame.bars
    if (!isSampleArray(bars) || bars.length !== 32) return
    audio.low = meanBins(bars, 0, 8)
    audio.mid = meanBins(bars, 8, 20)
    audio.high = meanBins(bars, 20, 32)
    audio.vol = Math.max((audio.low + audio.mid + audio.high) / 3,
      clamp01(frame.left), clamp01(frame.right))
    if (audio.spectrum) {
      for (let i = 0; i < audio.spectrum.length; i++) {
        audio.spectrum[i] = clamp01(bars[Math.min(31, Math.floor(i * 32 / audio.spectrum.length))])
      }
    }
    if (audio.fft) {
      for (let i = 0; i < audio.fft.length; i++) {
        audio.fft[i] = clamp01(bars[Math.min(31, Math.floor(i * 32 / audio.fft.length))])
      }
    }
    const wave = isSampleArray(frame.wave) ? frame.wave : []
    if (audio.waveform) {
      for (let i = 0; i < audio.waveform.length; i++) {
        const sample = wave.length ? wave[Math.floor(i * wave.length / audio.waveform.length)] : Number.NaN
        audio.waveform[i] = Number.isFinite(sample) ? clamp01((sample + 1) / 2) : 0.5
      }
    }
    if (wave.length && audio.setRaw) {
      const mid = wave[Math.floor(wave.length / 2)]
      if (Number.isFinite(mid)) audio.setRaw(mid)
    }
    if (frame.beat) updateAutoTempo(frame.beat)
  }

  function silence() {
    if (!audio) return
    audio.low = audio.mid = audio.high = audio.vol = 0
    audio.spectrum?.fill(0)
    audio.fft?.fill(0)
    audio.waveform?.fill(0.5)
    audio.setRawUnavailable?.()
  }

  function nowPlayingKey(info) {
    if (!info || info.source === 'none') return null
    if ((info.source === 'local' || info.source === 'remote') && info.trackId != null) {
      return `${info.source}:${info.trackId}`
    }
    const label = [info.title, info.artist, info.album].filter(Boolean).join('|')
    if (info.trackId != null) return `${info.source}:${info.trackId}:${label}`
    return label ? `${info.source}:${label}` : null
  }

  function handleNowPlaying(info) {
    if (!info || typeof info !== 'object') return
    if (typeof info.playing === 'boolean') {
      playbackPlaying = info.playing && info.source !== 'none'
      if (!playbackPlaying) silence()
    }
    const next = nowPlayingKey(info)
    if (next === null) return
    if (trackKey !== null && next !== trackKey) {
      trackKey = next
      resetBeatTracking(BEAT_TRACK_HOLDOFF_MS)
      if (playbackPlaying) void randomize()
    } else if (trackKey === null) {
      trackKey = next
    }
  }

  function creatorName(username) {
    if (username === 'aayars') return 'Alex Ayars'
    if (username === 'jess') return 'Jess Hewitt'
    return username || 'Unknown'
  }

  function setDivider() {
    tempoDivider = DIVIDERS[(DIVIDERS.indexOf(tempoDivider) + 1) % DIVIDERS.length]
    syncControlsUi()
    applyTempo()
    saveSettings()
    setStatus(`${Math.round(tempoBpm)} BPM /${tempoDivider}`, 2200)
  }

  function toggleAutoTempo() {
    tempoMode = tempoMode === 'auto' ? 'manual' : 'auto'
    if (tempoMode === 'auto') {
      const now = performance.now()
      resetBeatTracking(0)
      if (lastBeatReading && now - lastBeatReading.at <= BEAT_FRESH_MS && now >= beatHoldUntil) {
        tempoBpm = Math.round(lastBeatReading.bpm)
        lastAutoTempoAt = now
        applyTempo()
      } else {
        updateTempoLabel()
      }
      setStatus('Auto tempo', 2200)
    } else {
      updateTempoLabel()
      setStatus('Manual tempo', 2200)
    }
    syncControlsUi()
    saveSettings()
  }

  function tapTempo() {
    if (!renderer) return
    const now = performance.now()
    if (taps.length && now - taps[taps.length - 1] > 2000) taps = []
    taps.push(now)
    if (taps.length > 8) taps.shift()
    if (taps.length < 2) {
      setStatus('Tap again', 2200)
      return
    }
    const interval = (taps[taps.length - 1] - taps[0]) / (taps.length - 1)
    const nextBpm = 60000 / interval
    if (!Number.isFinite(nextBpm) || nextBpm <= 40 || nextBpm >= 300) {
      taps = [now]
      setStatus('Tap again', 2200)
      return
    }
    tempoMode = 'manual'
    tempoBpm = nextBpm
    syncControlsUi()
    applyTempo()
    saveSettings()
    setStatus(`${Math.round(tempoBpm)} BPM /${tempoDivider}`, 2200)
  }

  async function getCatalog() { return embedded.programs }

  // The randomizer selects a bundled curated program.
  // It replaces numeric parameters with Noisemaker audio() inputs.
  // It then loads the modified program.
  async function randomize() {
    if (randomizing || !renderer || !core) return randomizing
    randomizing = (async () => {
      button.disabled = true
      setStatus('Randomizing...')
      let pipelineChanged = false
      try {
        await yieldToUi()
        const all = await getCatalog()
        const filtered = all.filter(item => item.code !== currentCode)
        const pool = filtered.length ? filtered : [...all]
        if (!pool.length) throw new Error('No generative program is available for selection.')
        let lastError = null
        const attempts = Math.min(pool.length, 15)
        for (let attempt = 0; attempt < attempts; attempt++) {
          const item = pool.splice(Math.floor(Math.random() * pool.length), 1)[0]
          try {
            const composition = item
            await embedded.prepareProgram(renderer, composition)
            const original = composition.dsl
            if (typeof original !== 'string' || !original ||
                composition.images?.length ||
                /\b(?:media|camera|video|midi)\s*\(/i.test(original)) continue

            const effects = core.extractEffectNamesFromDsl(original, renderer.manifest)
            await renderer.loadEffects([...new Set(effects.map(effect => effect.effectId).filter(Boolean))])
            await yieldToUi()
            const candidates = []
            const overrides = {}
            for (const effect of core.extractEffectsFromDsl(original)) {
              const definition = core.getEffect(effect.effectKey)
              // Use the canvas aspect for every lens, including default settings.
              if (definition?.globals?.aspectLens?.type === 'boolean') {
                overrides[effect.stepIndex] = { aspectLens: false }
              }
              for (const [name, spec] of Object.entries(definition?.globals || {})) {
                if (!['float', 'int'].includes(spec.type) || spec.define ||
                    spec.ui?.control === false || name.startsWith('_') ||
                    !Number.isFinite(spec.min) || !Number.isFinite(spec.max) ||
                    spec.min === spec.max) continue
                candidates.push({ step: effect.stepIndex, name, spec })
              }
            }
            if (!candidates.length) continue
            const compiled = core.compile(original)
            const count = Math.min(candidates.length, 2 + Math.floor(Math.random() * 3))
            for (let i = 0; i < count; i++) {
              const index = Math.floor(Math.random() * candidates.length)
              const target = candidates.splice(index, 1)[0]
              const flavor = Math.floor(Math.random() * 3)
              // Noisemaker scales these normalized bounds to the parameter range.
              let min = 0, max = 1
              if (flavor === 1) {
                const width = 0.2 + Math.random() * 0.2
                min = Math.random() * (1 - width)
                max = min + width
              } else if (flavor === 2) {
                min = 1; max = 0
              }
              overrides[target.step] ||= {}
              overrides[target.step][target.name] = {
                type: 'Audio', band: i % 3,
                min: Math.round(min * 1000) / 1000,
                max: Math.round(max * 1000) / 1000
              }
            }
            const dsl = core.unparse(compiled, overrides, {
              enums: core.stdEnums,
              customFormatter: (value, spec) => core.formatValue(value, spec, { enums: core.stdEnums }),
              getEffectDef: name => core.getEffect(name)
            })
            if (!/\baudio\s*\(/.test(dsl)) throw new Error('Noisemaker did not add an audio() input.')
            await yieldToUi()
            renderer.stop()
            pipelineChanged = true
            await renderer.compile(dsl)
            currentDsl = dsl
            renderer.start()
            currentCode = item.code
            title.textContent = item.title || composition.title || 'Untitled'
            credit.textContent = `by ${item.author || creatorName(item.username)}`
            programCode.textContent = item.code
            showCaption()
            setStatus(hasVisualizer ? '' : 'Grant the visualizer permission in Veilamp to receive audio.')
            return
          } catch (error) {
            lastError = error
            veilamp.log('Noisemaker skipped a program:', item.code, error.message || error)
          }
        }
        throw lastError || new Error('Noisemaker could not load a compatible generative program.')
      } catch (error) {
        if (pipelineChanged && currentDsl) {
          try {
            await renderer.compile(currentDsl)
            renderer.start()
          } catch (recoveryError) {
            setStatus('Noisemaker could not restore the previous program.')
            veilamp.log('Noisemaker recovery error:', recoveryError)
            return
          }
        }
        setStatus(error.message || 'Noisemaker could not load a program.')
        veilamp.log('Noisemaker error:', error)
      } finally {
        button.disabled = false
      }
    })()
    try { return await randomizing } finally { randomizing = null }
  }

  button.addEventListener('click', () => { void randomize() })
  tapButton.addEventListener('click', tapTempo)
  autoButton.addEventListener('click', toggleAutoTempo)
  dividerButton.addEventListener('click', setDivider)
  trayClose.addEventListener('click', () => setTrayOpen(false, true))
  captionToggle.addEventListener('click', () => {
    showCaptions = !showCaptions
    syncControlsUi()
    saveSettings()
    showCaption()
  })
  window.addEventListener('keydown', event => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key?.toLowerCase() === 'r' && !event.repeat) void randomize()
    if (event.key?.toLowerCase() === 't' && !event.repeat) tapTempo()
    if (event.key === 'Escape' && !tray.hidden) {
      event.preventDefault?.()
      setTrayOpen(false, true)
    }
  })
  window.addEventListener('pointerdown', event => {
    if (!tray.hidden && !tray.contains?.(event.target)) setTrayOpen(false, true)
  })

  veilamp.ready(async () => {
    hasVisualizer = Boolean(veilamp.caps?.visualizer)
    canSave = Boolean(veilamp.caps?.settings && typeof veilamp.settings?.set === 'function')
    restoreSettings(veilamp.settings?.get?.())
    applyTheme(veilamp.theme?.get?.())
    syncControlsUi()

    veilamp.on('theme', applyTheme)
    if (hasVisualizer) {
      veilamp.on('viz', routeViz)
      veilamp.on('nowplaying', handleNowPlaying)
      veilamp.on('options', payload => setTrayOpen(Boolean(payload?.open), false))
      if (typeof veilamp.player?.nowPlaying === 'function') {
        veilamp.player.nowPlaying().then(handleNowPlaying, () => {})
      }
    }

    try {
      setStatus('Noisemaker is loading.')
      if (!embedded) throw new Error('Build the plugin with npm run build before you import it.')
      core = embedded.core
      resize()
      renderer = new core.CanvasRenderer({
        canvas, width: canvas.width, height: canvas.height,
        useBundles: true,
        preferWebGPU: false,
        onError: error => { setStatus(error.message || String(error)) }
      })
      await embedded.initializeRenderer(renderer)
      applyTempo()
      audio = renderer.setAudioState()
      if (!playbackPlaying) silence()
      if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(canvas)
      window.addEventListener('resize', resize)
      await randomize()
    } catch (error) {
      setStatus(error.message || 'Noisemaker could not start.')
      veilamp.log('Noisemaker startup error:', error)
    }
  })
})()
