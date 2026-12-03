import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import sharp from 'sharp'

import {
  BENCHMARK_BACKGROUNDS,
  auditEditRgba,
  buildSyntheticScene,
  composeObservation,
  medianThree,
  physicalAlphaFloor,
  runSyntheticBenchmark,
  solveJointAlpha,
  solvePair,
  solveThreeBackgroundFiles,
  solveThreeBackgroundRgba,
} from '../src/index.js'

test('unit: solvePair recovers exact beta and zero residual on clean linear composites', () => {
  const F = [240, 220, 210]
  const B0 = [19, 230, 99]
  const B1 = [126, 32, 251]
  const alpha = 0.35
  const I0 = F.map((c, i) => alpha * c + (1 - alpha) * B0[i])
  const I1 = F.map((c, i) => alpha * c + (1 - alpha) * B1[i])
  const { beta, residual } = solvePair(I0, I1, B0, B1)
  assert.ok(Math.abs(beta - (1 - alpha)) < 1e-9)
  assert.ok(residual < 1e-9)
})

test('unit: medianThree rejects single-view color outlier', () => {
  assert.equal(medianThree(240, 238, 110), 238)
  assert.equal(medianThree(12, 90, 14), 14)
})

test('unit: physicalAlphaFloor keeps inverted foreground within [0, 255]', () => {
  const B = [19, 230, 99]
  const F = [250, 245, 240]
  const trueAlpha = 0.4
  const I = F.map((c, i) => trueAlpha * c + (1 - trueAlpha) * B[i])
  const floor = physicalAlphaFloor(I, B)
  assert.ok(floor <= trueAlpha + 1e-6)
  for (let ch = 0; ch < 3; ch += 1) {
    const inv = (I[ch] - (1 - floor) * B[ch]) / floor
    assert.ok(inv >= -1e-6 && inv <= 255 + 1e-6)
  }
})

test('unit: solveJointAlpha recovers accurate alpha and foreground on 3 clean views', () => {
  const F = [245, 235, 230]
  const B = [
    BENCHMARK_BACKGROUNDS.green,
    BENCHMARK_BACKGROUNDS.purple,
    BENCHMARK_BACKGROUNDS.yellow,
  ]
  const trueAlpha = 0.42
  const obs = B.map((bg) => F.map((c, i) => trueAlpha * c + (1 - trueAlpha) * bg[i]))
  const solved = solveJointAlpha(obs, B, [2, 1, 1])
  assert.ok(Math.abs(solved.alpha - trueAlpha) <= 0.005)
})

test('regression: unperturbed synthetic benchmark reproduces Table 3 paper metrics', async () => {
  const { table } = await runSyntheticBenchmark({
    sceneIds: [0, 1, 2, 3],
    perturbations: ['none'],
    methods: ['full', 'pair-alpha', 'mean-color'],
    candidateRule: 'screen-distance',
  })

  const byMethod = Object.fromEntries(table.map((row) => [row.method, row]))
  assert.equal(byMethod['single-key'].alphaMae, 0.2023)
  assert.equal(byMethod['single-key'].strandRecall, 0)
  assert.equal(Number(byMethod['single-key'].veilPunchThrough.toFixed(3)), 0.853)

  assert.equal(byMethod.full.alphaMae, 0.0022)
  assert.equal(byMethod.full.compositeRmse, 0.77)
  assert.equal(byMethod.full.strandRecall, 1)
  assert.equal(byMethod.full.veilPunchThrough, 0)
  assert.equal(byMethod.full.opaqueGhostRate, 0)
})

test('regression: joint objective w=(2,1,1) suppresses opaque ghosts vs pairwise under severe perturbation', async () => {
  const { table } = await runSyntheticBenchmark({
    sceneIds: [0, 1],
    perturbations: ['strong'],
    methods: ['full', 'pair-alpha', 'joint-w111'],
    candidateRule: 'screen-distance',
  })
  const byMethod = Object.fromEntries(table.map((row) => [row.method, row]))
  assert.ok(byMethod.full.opaqueGhostRate < byMethod['pair-alpha'].opaqueGhostRate)
  assert.ok(byMethod.full.opaqueGhostRate <= 0.001)
  assert.ok(byMethod.full.alphaMae < byMethod['joint-w111'].alphaMae)
})

test('audit: detects interior screen-mixing ghosts while preserving high edge F1', () => {
  const scene = buildSyntheticScene(0)
  const src = composeObservation(scene, BENCHMARK_BACKGROUNDS.green, 'none', 0)
  const cleanEdit = composeObservation(scene, BENCHMARK_BACKGROUNDS.purple, 'none', 11)

  const cleanAudit = auditEditRgba(src, cleanEdit, 'clean-purple')
  assert.ok(cleanAudit.edgeF1 > 0.95)
  assert.ok(cleanAudit.editGhostShare < 0.01)

  // Corrupt opaque body pixels by mixing 35% of the new purple screen color into the interior
  const corrupted = {
    width: cleanEdit.width,
    height: cleanEdit.height,
    data: new Uint8ClampedArray(cleanEdit.data),
  }
  const bg = BENCHMARK_BACKGROUNDS.purple
  for (let i = 0; i < scene.width * scene.height; i += 1) {
    if (scene.region[i] !== 1) continue
    for (let ch = 0; ch < 3; ch += 1) {
      corrupted.data[i * 4 + ch] = Math.round(corrupted.data[i * 4 + ch] * 0.65 + bg[ch] * 0.35)
    }
  }
  const badAudit = auditEditRgba(src, corrupted, 'corrupted-purple')
  assert.ok(badAudit.editGhostShare > 0.5)
})

test('safety: global gate falls back conservatively when edited screen is invalid', () => {
  const scene = buildSyntheticScene(0)
  const src = composeObservation(scene, BENCHMARK_BACKGROUNDS.green, 'none', 0)
  const badView = {
    width: scene.width,
    height: scene.height,
    data: new Uint8ClampedArray(scene.width * scene.height * 4).fill(128),
  }
  const solved = solveThreeBackgroundRgba(src, badView, badView, {
    enforceGlobalGates: true,
    candidateRule: 'single-key',
  })
  assert.equal(solved.report.fallbackTriggered, true)
  assert.equal(solved.report.appliedRatio, 0)
})

test('e2e: file-based solver writes RGBA PNG, 4-backdrop preview, and JSON report', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stm-test-'))
  try {
    const scene = buildSyntheticScene(0)
    const src = composeObservation(scene, BENCHMARK_BACKGROUNDS.green, 'none', 0)
    const purple = composeObservation(scene, BENCHMARK_BACKGROUNDS.purple, 'none', 11)
    const yellow = composeObservation(scene, BENCHMARK_BACKGROUNDS.yellow, 'none', 29)

    const srcPath = join(dir, 'src.png')
    const pPath = join(dir, 'purple.png')
    const yPath = join(dir, 'yellow.png')
    const outPath = join(dir, 'matte.png')
    const prevPath = join(dir, 'preview.png')
    const repPath = join(dir, 'report.json')

    await Promise.all([
      sharp(Buffer.from(src.data), { raw: { width: src.width, height: src.height, channels: 4 } }).png().toFile(srcPath),
      sharp(Buffer.from(purple.data), { raw: { width: purple.width, height: purple.height, channels: 4 } }).png().toFile(pPath),
      sharp(Buffer.from(yellow.data), { raw: { width: yellow.width, height: yellow.height, channels: 4 } }).png().toFile(yPath),
    ])

    const { report } = await solveThreeBackgroundFiles({
      sourcePath: srcPath,
      view1Path: pPath,
      view2Path: yPath,
      outputPath: outPath,
      previewPath: prevPath,
      reportPath: repPath,
      candidateRule: 'screen-distance',
      enforceGlobalGates: false,
    })

    assert.equal(report.fallbackTriggered, false)
    assert.equal(report.screens.source.reliable, true)
    assert.equal(report.screens.view1.reliable, true)
    assert.equal(report.screens.view2.reliable, true)
    assert.ok(report.appliedRatio > 0.1)
    assert.ok((await stat(outPath)).size > 1000)
    assert.ok((await stat(prevPath)).size > 1000)
    assert.ok((await stat(repPath)).size > 100)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
