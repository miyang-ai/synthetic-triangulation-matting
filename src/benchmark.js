/**
 * Procedural Synthetic Triangulation Benchmark (Table 3 & Appendix C).
 *
 * Generates four 512x640 scenes with ground-truth foreground color and alpha
 * covering an opaque textured body, a continuous translucent veil
 * (alpha in [0.08, 0.92]), and a 2-pixel translucent strand across six
 * controlled perturbation regimes.
 */

import { mkdir, writeFile } from 'node:fs/promises'

import chromaCore from './chroma-core.cjs'
import { DEFAULT_SINGLE_KEY_OPTIONS, solveThreeBackgroundRgba } from './solver.js'

export const BENCHMARK_WIDTH = 512
export const BENCHMARK_HEIGHT = 640
export const BENCHMARK_BACKGROUNDS = Object.freeze({
  green: [19, 230, 99],
  purple: [126, 32, 251],
  yellow: [253, 247, 1],
})
export const ALL_PERTURBATIONS = Object.freeze([
  'none',
  'mild',
  'strong',
  'extreme',
  'coherent',
  'shared-bias',
])

/**
 * Procedurally construct one deterministic synthetic scene with ground-truth F and alpha.
 * Region labels: 0 = background, 1 = opaque body, 2 = veil, 3 = 2-px strand.
 */
export function buildSyntheticScene(seedIndex, width = BENCHMARK_WIDTH, height = BENCHMARK_HEIGHT) {
  const foreground = new Float32Array(width * height * 3)
  const alpha = new Float32Array(width * height)
  const region = new Uint8Array(width * height)
  const centerX = width / 2 + (seedIndex % 2 === 0 ? -20 : 24)
  const centerY = height / 2 + (seedIndex % 3 === 0 ? 30 : -16)

  const bodyColor = [
    [236, 228, 214],
    [88, 70, 64],
    [214, 196, 226],
    [200, 214, 232],
  ][seedIndex % 4]
  const veilColor = [
    [248, 246, 240],
    [244, 238, 250],
    [240, 248, 246],
    [250, 244, 238],
  ][seedIndex % 4]

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x
      const bodyDistance = Math.sqrt(((x - centerX) / 90) ** 2 + ((y - centerY) / 190) ** 2)
      if (bodyDistance < 1) {
        const shade = 0.86 + 0.14 * Math.sin(x * 0.11 + seedIndex) * Math.cos(y * 0.07)
        region[index] = 1
        alpha[index] = 1
        for (let channel = 0; channel < 3; channel += 1) {
          foreground[index * 3 + channel] = bodyColor[channel] * shade
        }
        continue
      }

      const veilDistance = Math.sqrt(
        ((x - centerX - 96) / 130) ** 2 + ((y - centerY - 60) / 240) ** 2,
      )
      if (veilDistance < 1) {
        const wave = 0.5 + 0.5 * Math.sin(x * 0.05 + y * 0.023 + seedIndex * 2)
        const veilAlpha = Math.min(0.92, Math.max(0.08, (1 - veilDistance) * (0.35 + 0.55 * wave)))
        region[index] = 2
        alpha[index] = veilAlpha
        for (let channel = 0; channel < 3; channel += 1) {
          foreground[index * 3 + channel] = veilColor[channel] * (0.9 + 0.1 * wave)
        }
        continue
      }

      const strand = Math.abs(x - (centerX - 110 + 40 * Math.sin(y * 0.02 + seedIndex)))
      if (strand < 2.2 && y > centerY - 220 && y < centerY + 240) {
        region[index] = 3
        alpha[index] = Math.max(alpha[index], 0.55 - strand * 0.18)
        for (let channel = 0; channel < 3; channel += 1) {
          foreground[index * 3 + channel] = [72, 56, 48][channel]
        }
      }
    }
  }

  return {
    width,
    height,
    foreground,
    alpha,
    region,
    veilCenterX: centerX + 96,
    veilCenterY: centerY + 60,
  }
}

/**
 * Composite a synthetic scene over a uniform background with a controlled perturbation regime.
 */
export function composeObservation(scene, background, perturbation, seedIndex) {
  const { width, height } = scene
  const data = new Uint8ClampedArray(width * height * 4)
  const exaggeration = {
    none: 1, mild: 0.8, strong: 0.55, extreme: 0.12, coherent: 1, 'shared-bias': 1,
  }[perturbation]
  const noise = {
    none: 0, mild: 2, strong: 4, extreme: 4, coherent: 0, 'shared-bias': 0,
  }[perturbation]
  const shift = perturbation === 'strong' || perturbation === 'extreme' ? 1 : 0
  const blobActive = perturbation === 'strong' || perturbation === 'extreme'
  const coherent = perturbation === 'coherent'
  const sharedBias = perturbation === 'shared-bias'
  const blobX = width / 2 + 60
  const blobY = height / 2 + 40

  let noiseState = seedIndex * 9973 + 12345
  const nextNoise = () => {
    noiseState = (noiseState * 1103515245 + 12345) % 2147483648
    return (noiseState / 2147483648 - 0.5) * 2
  }

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const targetIndex = y * width + x
      const sourceX = Math.min(width - 1, Math.max(0, x - shift))
      const sourceIndex = y * width + sourceX
      let pixelAlpha = scene.alpha[sourceIndex]

      if (sharedBias) {
        const dx = x - scene.veilCenterX
        const dy = y - scene.veilCenterY
        const inDisk = dx * dx + dy * dy < 72 * 72 && pixelAlpha > 0.02 && pixelAlpha < 0.98
        const original = [0, 1, 2].map((channel) => (
          scene.foreground[sourceIndex * 3 + channel] * pixelAlpha
          + BENCHMARK_BACKGROUNDS.green[channel] * (1 - pixelAlpha)
        ))
        let biasedBeta = 1 - pixelAlpha
        if (inDisk) {
          let limit = 1 - Math.max(0.02, pixelAlpha * 0.12)
          for (const other of [BENCHMARK_BACKGROUNDS.purple, BENCHMARK_BACKGROUNDS.yellow]) {
            for (let channel = 0; channel < 3; channel += 1) {
              const step = BENCHMARK_BACKGROUNDS.green[channel] - other[channel]
              if (step > 0) limit = Math.min(limit, original[channel] / step)
              if (step < 0) limit = Math.min(limit, (original[channel] - 255) / step)
            }
          }
          biasedBeta = Math.max(1 - pixelAlpha, limit)
        }
        for (let channel = 0; channel < 3; channel += 1) {
          const value = original[channel]
            - biasedBeta * (BENCHMARK_BACKGROUNDS.green[channel] - background[channel])
          data[targetIndex * 4 + channel] = Math.round(Math.min(255, Math.max(0, value)))
        }
        data[targetIndex * 4 + 3] = 255
        continue
      }

      if (coherent) {
        const dx = x - scene.veilCenterX
        const dy = y - scene.veilCenterY
        if (dx * dx + dy * dy < 72 * 72 && pixelAlpha > 0.02 && pixelAlpha < 0.98) {
          pixelAlpha = Math.max(0.02, pixelAlpha * 0.12)
        }
      } else if (pixelAlpha > 0.02 && pixelAlpha < 0.98) {
        pixelAlpha = Math.max(0.02, pixelAlpha * exaggeration)
      }

      for (let channel = 0; channel < 3; channel += 1) {
        let value = scene.foreground[sourceIndex * 3 + channel] * pixelAlpha
          + background[channel] * (1 - pixelAlpha)
        if (perturbation !== 'none' && !coherent) {
          const blobDistance = Math.sqrt((x - blobX) ** 2 + (y - blobY) ** 2)
          if (blobDistance < 36 && blobActive) {
            value += [18, -12, 14][channel] * (1 - blobDistance / 36)
          }
          value += nextNoise() * noise
        }
        data[targetIndex * 4 + channel] = Math.round(Math.min(255, Math.max(0, value)))
      }
      data[targetIndex * 4 + 3] = 255
    }
  }
  return { data, width, height }
}

/**
 * Score a recovered RGBA matte against a synthetic scene's ground-truth alpha & foreground.
 */
export function scoreSyntheticMatte(scene, resultData) {
  const { width, height } = scene
  let alphaErrorSum = 0
  let compositeErrorSum = 0
  let translucentCount = 0
  let strandCount = 0
  let strandHit = 0
  let strandErrorSum = 0
  let veilCount = 0
  let veilPunch = 0
  let diskCount = 0
  let diskPunch = 0
  let bodyCount = 0
  let ghostCount = 0
  let ghostLeakSum = 0

  for (let index = 0; index < width * height; index += 1) {
    const truthAlpha = scene.alpha[index]
    const resultAlpha = resultData[index * 4 + 3] / 255
    const label = scene.region[index]

    if (label === 3) {
      strandCount += 1
      const error = Math.abs(resultAlpha - truthAlpha)
      strandErrorSum += error
      if (resultAlpha >= 0.1 && error <= 0.15) strandHit += 1
    }
    if (label === 2 && truthAlpha >= 0.2 && resultAlpha < 0.05) veilPunch += 1
    if (label === 2 && truthAlpha >= 0.2) {
      veilCount += 1
      const x = index % width
      const y = Math.floor(index / width)
      const dx = x - scene.veilCenterX
      const dy = y - scene.veilCenterY
      if (dx * dx + dy * dy < 72 * 72) {
        diskCount += 1
        if (resultAlpha < 0.05) diskPunch += 1
      }
    }
    if (label === 1) {
      bodyCount += 1
      ghostLeakSum += 1 - resultAlpha
      if (resultAlpha < 0.95) ghostCount += 1
    }

    if (truthAlpha <= 0.02 || truthAlpha >= 0.98) continue
    translucentCount += 1
    alphaErrorSum += Math.abs(resultAlpha - truthAlpha)
    for (let channel = 0; channel < 3; channel += 1) {
      const truthComposite = scene.foreground[index * 3 + channel] * truthAlpha + 255 * (1 - truthAlpha)
      const resultComposite = resultData[index * 4 + channel] * resultAlpha + 255 * (1 - resultAlpha)
      compositeErrorSum += (truthComposite - resultComposite) ** 2
    }
  }

  const ratio = (num, den) => (den === 0 ? null : num / den)
  return {
    translucentCount,
    alphaMae: alphaErrorSum / translucentCount,
    compositeRmse: Math.sqrt(compositeErrorSum / (translucentCount * 3)),
    strandCount,
    strandRecall: ratio(strandHit, strandCount),
    strandMae: ratio(strandErrorSum, strandCount),
    veilCount,
    veilPunchThrough: ratio(veilPunch, veilCount),
    diskCount,
    diskPunchThrough: ratio(diskPunch, diskCount),
    bodyCount,
    opaqueGhostRate: ratio(ghostCount, bodyCount),
    opaqueGhostLeakage: ratio(ghostLeakSum, bodyCount),
  }
}

/**
 * Run the synthetic triangulation benchmark across scenes, perturbations, and methods.
 */
export async function runSyntheticBenchmark({
  sceneIds = [0, 1, 2, 3],
  perturbations = ALL_PERTURBATIONS,
  methods = ['full', 'pair-alpha', 'pair-12', 'joint-w111', 'mean-color'],
  candidateRule = 'screen-distance',
  outputDir = null,
} = {}) {
  const scenes = sceneIds.map((id) => ({ id, scene: buildSyntheticScene(id) }))
  const rows = []

  for (const { id, scene } of scenes) {
    const sourceObs = composeObservation(scene, BENCHMARK_BACKGROUNDS.green, 'none', id)
    const single = chromaCore.processImageData(
      new Uint8ClampedArray(sourceObs.data),
      scene.width,
      scene.height,
      DEFAULT_SINGLE_KEY_OPTIONS,
    )
    const singleMetrics = scoreSyntheticMatte(scene, single.data)

    for (const perturbation of perturbations) {
      const purpleObs = composeObservation(scene, BENCHMARK_BACKGROUNDS.purple, perturbation, id + 11)
      const yellowObs = composeObservation(scene, BENCHMARK_BACKGROUNDS.yellow, perturbation, id + 29)

      rows.push({
        scene: id,
        perturbation,
        method: 'single-key',
        ...singleMetrics,
      })

      for (const method of methods) {
        const ablation = method === 'joint-w111' ? 'full' : method
        const jointWeights = method === 'joint-w111' ? [1, 1, 1] : [2, 1, 1]
        const solved = solveThreeBackgroundRgba(sourceObs, purpleObs, yellowObs, {
          ablation,
          candidateRule,
          jointWeights,
          enforceGlobalGates: false,
        })
        rows.push({
          scene: id,
          perturbation,
          method,
          ...scoreSyntheticMatte(scene, solved.data),
        })
      }
    }
  }

  const summary = {}
  for (const row of rows) {
    const key = `${row.perturbation}|${row.method}`
    summary[key] = summary[key] || {
      alphaMae: 0,
      compositeRmse: 0,
      strandRecall: 0,
      strandMae: 0,
      veilPunchThrough: 0,
      diskPunchThrough: 0,
      opaqueGhostRate: 0,
      opaqueGhostLeakage: 0,
      count: 0,
    }
    summary[key].alphaMae += row.alphaMae
    summary[key].compositeRmse += row.compositeRmse
    summary[key].strandRecall += row.strandRecall
    summary[key].strandMae += row.strandMae
    summary[key].veilPunchThrough += row.veilPunchThrough
    summary[key].diskPunchThrough += row.diskPunchThrough
    summary[key].opaqueGhostRate += row.opaqueGhostRate
    summary[key].opaqueGhostLeakage += row.opaqueGhostLeakage
    summary[key].count += 1
  }

  const round = (value, digits) => Number(value.toFixed(digits))
  const table = Object.entries(summary).map(([key, value]) => {
    const [perturbation, method] = key.split('|')
    const n = value.count
    return {
      perturbation,
      method,
      alphaMae: round(value.alphaMae / n, 4),
      compositeRmse: round(value.compositeRmse / n, 2),
      strandRecall: round(value.strandRecall / n, 4),
      strandMae: round(value.strandMae / n, 4),
      veilPunchThrough: round(value.veilPunchThrough / n, 4),
      diskPunchThrough: round(value.diskPunchThrough / n, 4),
      opaqueGhostRate: round(value.opaqueGhostRate / n, 4),
      opaqueGhostLeakage: round(value.opaqueGhostLeakage / n, 4),
    }
  })

  if (outputDir) {
    await mkdir(outputDir, { recursive: true })
    await writeFile(
      `${outputDir}/eval_report.json`,
      `${JSON.stringify({ rows, table }, null, 2)}\n`,
      'utf8',
    )
  }

  return { rows, table }
}
