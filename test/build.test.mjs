// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Noise Factor LLC
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { validateCollection, validateManifest } from '../scripts/build.mjs'

const program = { id: 'blaster:abc123', code: 'abc123', title: 'Noise', author: 'Alex Ayars', license: 'MIT', dslFile: 'programs/abc123/program.dsl', dslSha256: 'a'.repeat(64) }
const library = () => ({ version: 1, license: 'MIT', count: 1, programs: [{ ...program }] })
const validManifest = () => ({
  name: 'Noisemaker',
  version: '0.2.0',
  author: 'Noise Factor LLC',
  description: 'Noisemaker shows generative visuals that respond to audio.',
  entry: 'index.js',
  permissions: ['visualizer', 'settings'],
  visualizer: { name: 'Noisemaker', options: 'Controls' }
})

test('Curated acquisition rejects traversal and unverified program bytes', () => {
  const bad = library(); bad.programs[0].dslFile = '../../secret'
  assert.throws(() => validateCollection(bad), /metadata/)
  const missingHash = library(); delete missingHash.programs[0].dslSha256
  assert.throws(() => validateCollection(missingHash), /metadata/)
})

test('Curated acquisition rejects duplicate identities and wrong shader paths', () => {
  const duplicate = library(); duplicate.count = 2; duplicate.programs.push({ ...program })
  assert.throws(() => validateCollection(duplicate), /duplicate/)
  const bad = library(); bad.programs[0].effectsFile = 'programs/other/effects.json'; bad.programs[0].effectsSha256 = 'a'.repeat(64)
  assert.throws(() => validateCollection(bad), /shader/)
})

test('Curated acquisition rejects missing objects and blank metadata', () => {
  assert.throws(() => validateCollection(null), /manifest/)
  const blankTitle = library(); blankTitle.programs[0].title = '   '
  assert.throws(() => validateCollection(blankTitle), /metadata/)
  const blankAuthor = library(); blankAuthor.programs[0].author = ''
  assert.throws(() => validateCollection(blankAuthor), /metadata/)
})

test('Plugin manifest validation enforces offline visualizer contract', async () => {
  const repoManifest = JSON.parse(await readFile(new URL('../plugin/plugin.json', import.meta.url), 'utf8'))
  assert.equal(validateManifest(repoManifest).visualizer.name, 'Noisemaker')
  assert.equal(repoManifest.panel, undefined)
  assert.equal(repoManifest.permissions.includes('player'), false)
  assert.equal(repoManifest.permissions.includes('panel'), false)
  assert.equal(repoManifest.permissions.includes('network'), false)

  const withPanel = { ...validManifest(), panel: { title: 'Noisemaker' } }
  assert.throws(() => validateManifest(withPanel), /panel/)
  const withNetwork = { ...validManifest(), network: ['example.com'] }
  assert.throws(() => validateManifest(withNetwork), /network/)
  const badEntry = { ...validManifest(), entry: '../index.js' }
  assert.throws(() => validateManifest(badEntry), /entry/)
  const noVisualizer = { ...validManifest(), visualizer: null }
  assert.throws(() => validateManifest(noVisualizer), /visualizer/)
})
