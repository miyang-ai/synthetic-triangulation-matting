/**
 * Synthetic Triangulation Matting (STM) — Three-Background Observation Solver.
 *
 * Implements the deterministic four-stage pipeline described in:
 *   Muting Wang, Yicheng Xu, and Jiayin Chen,
 *   "Synthetic Triangulation Matting for Translucent Color-Key Assets",
 *   arXiv:2612.02063 (2026).
 *
 * Stages:
 *   1. Border screen measurement (never trusts requested hex colors).
 *   2. Global coarse-to-fine similarity registration over opaque edge samples.
 *   3. Per-pixel orthogonal residual consistency gating & opaque interior guard.
 *   4. Weighted joint alpha recovery (w = (2, 1, 1)), confidence-weighted
 *      bilateral smoothing, channel-wise median foreground recovery, and
 *      conservative fallback above the physical alpha floor.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import sharp from 'sharp'

import chromaCore from './chroma-core.cjs'

export const DEFAULT_SINGLE_KEY_OPTIONS = Object.freeze({
  mode: 'auto',
  tolerance: 65,
  softness: 45,
  shrink: 8,
  despill: 72,
  residualAlpha: 0,
  protectInterior: true,
  trustAlpha: 0.8,
  maxKeys: 8,
  backgroundPlate: false,
})

export const VALID_ABLATIONS = Object.freeze(['full', 'pair-alpha', 'pair-12', 'mean-color'])
export const VALID_CANDIDATE_RULES = Object.freeze(['single-key', 'screen-distance'])

/**
 * Decode an image file to a contiguous 8-bit sRGB RGBA pixel buffer.
 */
export async function decodeRgba(filePath) {
  const { data, info } = await sharp(await readFile(filePath))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return {
    data: new Uint8ClampedArray(data),
    width: info.width,
    height: info.height,
  }
}

/**
 * Bilinearly sample an edited view after mapping (x, y) by its similarity transform.
 * Returns null when the transformed coordinate falls outside the image bounds.
 */
export function sampleRegistered(data, width, height, x, y, transform) {
  const centerX = (width - 1) / 2
  const centerY = (height - 1) / 2
  const radians = (transform.rotation * Math.PI) / 180
  const cosine = Math.cos(radians)
  const sine = Math.sin(radians)
  const relativeX = x - centerX
  const relativeY = y - centerY
  const targetX = centerX + transform.scale * (cosine * relativeX - sine * relativeY) + transform.dx
  const targetY = centerY + transform.scale * (sine * relativeX + cosine * relativeY) + transform.dy
  if (targetX < 0 || targetY < 0 || targetX > width - 1 || targetY > height - 1) return null
  const x0 = Math.floor(targetX)
  const y0 = Math.floor(targetY)
  const x1 = Math.min(width - 1, x0 + 1)
  const y1 = Math.min(height - 1, y0 + 1)
  const mixX = targetX - x0
  const mixY = targetY - y0
  return [0, 1, 2].map((channel) => {
    const top = data[(y0 * width + x0) * 4 + channel] * (1 - mixX)
      + data[(y0 * width + x1) * 4 + channel] * mixX
    const bottom = data[(y1 * width + x0) * 4 + channel] * (1 - mixX)
      + data[(y1 * width + x1) * 4 + channel] * mixX
    return top * (1 - mixY) + bottom * mixY
  })
}

/**
 * Project observed color step (first - second) onto background step (firstBg - secondBg)
 * to obtain clamped background mixture beta in [0, 1] and per-channel RMS orthogonal residual.
 */
export function solvePair(first, second, firstBackground, secondBackground) {
  const deltaBackground = [0, 1, 2].map(
    (channel) => firstBackground[channel] - secondBackground[channel],
  )
  const deltaObserved = [0, 1, 2].map((channel) => first[channel] - second[channel])
  const denominator = deltaBackground.reduce((sum, value) => sum + value ** 2, 0)
  if (denominator < 1) return { beta: 0, residual: Infinity }
  const beta = Math.min(1, Math.max(0, deltaObserved.reduce(
    (sum, value, channel) => sum + value * deltaBackground[channel],
    0,
  ) / denominator))
  const residual = Math.sqrt(deltaObserved.reduce((sum, value, channel) => (
    sum + (value - beta * deltaBackground[channel]) ** 2
  ), 0) / 3)
  return { beta, residual }
}

/**
 * Return the median of three scalar values.
 */
export function medianThree(first, second, third) {
  return [first, second, third].sort((left, right) => left - right)[1]
}

/**
 * Smallest alpha in [0, 1] such that (color - (1 - alpha) * background) / alpha
 * stays within the realizable 8-bit RGB gamut [0, 255]^3.
 */
export function physicalAlphaFloor(color, background) {
  let floor = 0
  for (let channel = 0; channel < 3; channel += 1) {
    if (background[channel] > 0) {
      floor = Math.max(floor, 1 - color[channel] / background[channel])
    }
    if (background[channel] < 255) {
      floor = Math.max(
        floor,
        (color[channel] - background[channel]) / (255 - background[channel]),
      )
    }
  }
  return Math.min(1, Math.max(0, floor))
}

/**
 * 198-point grid search over alpha in {0.010, 0.015, ..., 0.995} minimizing
 * weighted three-view reconstruction loss with gamut clipping on F(alpha).
 */
export function solveJointAlpha(observations, backgrounds, weights) {
  const weightSum = weights.reduce((sum, value) => sum + value, 0)
  let bestAlpha = 1
  let bestResidual = Infinity
  let bestForeground = [0, 0, 0]
  for (let step = 2; step <= 199; step += 1) {
    const alpha = step / 200
    const foreground = [0, 1, 2].map((channel) => {
      let accumulated = 0
      for (let view = 0; view < observations.length; view += 1) {
        accumulated += weights[view] * (
          observations[view][channel]
          - (1 - alpha) * backgrounds[view][channel]
        )
      }
      return Math.min(255, Math.max(0, accumulated / (alpha * weightSum)))
    })
    let residual = 0
    for (let view = 0; view < observations.length; view += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        const predicted = alpha * foreground[channel]
          + (1 - alpha) * backgrounds[view][channel]
        residual += weights[view] * (observations[view][channel] - predicted) ** 2
      }
    }
    if (residual < bestResidual) {
      bestResidual = residual
      bestAlpha = alpha
      bestForeground = foreground
    }
  }
  return { alpha: bestAlpha, foreground: bestForeground, residual: bestResidual }
}

/**
 * Build the conservative single-key fallback RGBA buffer, inverting non-opaque
 * pixels directly from I0 above the physical alpha floor to avoid despill tinting.
 */
function buildConservativeFallback(sourceData, singleData, sourceBackground, count) {
  const output = new Uint8ClampedArray(singleData)
  for (let index = 0; index < count; index += 1) {
    const offset = index * 4
    const priorAlpha = singleData[offset + 3] / 255
    if (priorAlpha <= 0.01) continue
    const original = [sourceData[offset], sourceData[offset + 1], sourceData[offset + 2]]
    if (priorAlpha >= 0.995) {
      output[offset] = original[0]
      output[offset + 1] = original[1]
      output[offset + 2] = original[2]
      continue
    }
    const alpha = Math.min(1, Math.max(
      priorAlpha,
      physicalAlphaFloor(original, sourceBackground),
    ))
    for (let channel = 0; channel < 3; channel += 1) {
      output[offset + channel] = Math.round(Math.min(255, Math.max(
        0,
        (original[channel] - (1 - alpha) * sourceBackground[channel]) / alpha,
      )))
    }
    output[offset + 3] = Math.round(alpha * 255)
  }
  return output
}

/**
 * Solve Synthetic Triangulation Matting directly on in-memory RGBA images.
 *
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} source
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} view1
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} view2
 * @param {object} [opts]
 */
export function solveThreeBackgroundRgba(source, view1, view2, opts = {}) {
  const ablation = opts.ablation ?? 'full'
  const candidateRule = opts.candidateRule ?? 'single-key'
  const jointWeights = opts.jointWeights ?? [2, 1, 1]
  const enforceGlobalGates = opts.enforceGlobalGates ?? false
  const requestedColor1 = opts.requestedColor1 ?? [126, 32, 255]
  const requestedColor2 = opts.requestedColor2 ?? [255, 255, 0]
  const keyOptions = { ...DEFAULT_SINGLE_KEY_OPTIONS, ...(opts.keyOptions || {}) }

  if (!VALID_ABLATIONS.includes(ablation)) {
    throw new Error(`Unknown ablation "${ablation}". Expected one of: ${VALID_ABLATIONS.join(', ')}`)
  }
  if (!VALID_CANDIDATE_RULES.includes(candidateRule)) {
    throw new Error(
      `Unknown candidateRule "${candidateRule}". Expected one of: ${VALID_CANDIDATE_RULES.join(', ')}`,
    )
  }
  if (!Array.isArray(jointWeights) || jointWeights.length !== 3 || jointWeights.some((v) => !(v > 0))) {
    throw new Error(`Invalid jointWeights: ${JSON.stringify(jointWeights)}`)
  }
  if (
    source.width !== view1.width
    || source.height !== view1.height
    || source.width !== view2.width
    || source.height !== view2.height
  ) {
    throw new Error(
      `Observation size mismatch: source=${source.width}x${source.height}, `
      + `view1=${view1.width}x${view1.height}, view2=${view2.width}x${view2.height}`,
    )
  }

  const { width, height } = source
  const count = width * height

  const single = chromaCore.processImageData(
    new Uint8ClampedArray(source.data),
    width,
    height,
    keyOptions,
  )
  const sourceScreen = chromaCore.measureSolidBackground(source.data, width, height)
  const view1Screen = chromaCore.measureSolidBackground(view1.data, width, height, requestedColor1)
  const view2Screen = chromaCore.measureSolidBackground(view2.data, width, height, requestedColor2)
  const sourceBackground = sourceScreen.color
  const view1Background = view1Screen.color
  const view2Background = view2Screen.color

  const view1Registration = chromaCore.registerObservation(
    source.data,
    single.data,
    view1.data,
    width,
    height,
  )
  const view2Registration = chromaCore.registerObservation(
    source.data,
    single.data,
    view2.data,
    width,
    height,
  )

  const output = buildConservativeFallback(source.data, single.data, sourceBackground, count)
  const globalGateFailed = (
    !sourceScreen.reliable
    || !view1Screen.reliable
    || !view2Screen.reliable
    || !view1Registration.reliable
    || !view2Registration.reliable
  )

  let candidateCount = 0
  let appliedCount = 0
  const appliedMask = new Uint8Array(count)

  if (!(enforceGlobalGates && globalGateFailed)) {
    const alphaValues = new Float32Array(count)
    const confidenceValues = new Float32Array(count)
    const candidateMask = new Uint8Array(count)

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x
        const offset = index * 4
        const priorAlpha = single.data[offset + 3] / 255
        const original = [source.data[offset], source.data[offset + 1], source.data[offset + 2]]

        if (candidateRule === 'screen-distance') {
          const screenDistance = Math.sqrt(original.reduce(
            (sum, value, channel) => sum + (value - sourceBackground[channel]) ** 2,
            0,
          ))
          if (screenDistance < 12) continue
        } else if (priorAlpha <= 0.01) {
          continue
        }

        const view1Pixel = sampleRegistered(view1.data, width, height, x, y, view1Registration)
        const view2Pixel = sampleRegistered(view2.data, width, height, x, y, view2Registration)
        if (!view1Pixel || !view2Pixel) continue

        const pair1 = solvePair(original, view1Pixel, sourceBackground, view1Background)
        const pair2 = solvePair(original, view2Pixel, sourceBackground, view2Background)
        const agreement = Math.abs(pair1.beta - pair2.beta)
        const weight1 = Math.exp(-((pair1.residual / 18) ** 2))
        const weight2 = Math.exp(-((pair2.residual / 18) ** 2))
        const weightTotal = weight1 + weight2
        if (weightTotal < 0.08) continue

        const beta = (pair1.beta * weight1 + pair2.beta * weight2) / weightTotal
        const confidence = Math.min(1, weightTotal / 2) * (1 - Math.min(1, agreement / 0.28))
        const opaquePrior = priorAlpha >= 0.995
        if (
          beta < 0.02
          || confidence < 0.08
          || (opaquePrior && (beta < 0.035 || agreement > 0.18))
        ) {
          continue
        }

        if (ablation === 'pair-alpha') {
          alphaValues[index] = 1 - beta
        } else if (ablation === 'pair-12') {
          const editedPair = solvePair(view1Pixel, view2Pixel, view1Background, view2Background)
          alphaValues[index] = 1 - editedPair.beta
        } else {
          const joint = solveJointAlpha(
            [original, view1Pixel, view2Pixel],
            [sourceBackground, view1Background, view2Background],
            jointWeights,
          )
          alphaValues[index] = joint.alpha
        }
        confidenceValues[index] = confidence
        candidateMask[index] = 1
        candidateCount += 1
      }
    }

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x
        if (candidateMask[index] === 0) continue
        const offset = index * 4
        const luminance = (
          source.data[offset] * 0.2126
          + source.data[offset + 1] * 0.7152
          + source.data[offset + 2] * 0.0722
        )

        let weightedAlpha = 0
        let weightTotal = 0
        let supportCount = 0
        for (let offsetY = -5; offsetY <= 5; offsetY += 1) {
          const neighborY = y + offsetY
          if (neighborY < 0 || neighborY >= height) continue
          for (let offsetX = -5; offsetX <= 5; offsetX += 1) {
            const neighborX = x + offsetX
            if (neighborX < 0 || neighborX >= width) continue
            const neighborIndex = neighborY * width + neighborX
            if (candidateMask[neighborIndex] === 0) continue
            const neighborOffset = neighborIndex * 4
            const neighborLuminance = (
              source.data[neighborOffset] * 0.2126
              + source.data[neighborOffset + 1] * 0.7152
              + source.data[neighborOffset + 2] * 0.0722
            )
            if (Math.abs(neighborLuminance - luminance) > 22) continue
            const distanceSquared = offsetX ** 2 + offsetY ** 2
            const weight = confidenceValues[neighborIndex] / (1 + distanceSquared * 0.18)
            weightedAlpha += alphaValues[neighborIndex] * weight
            weightTotal += weight
            supportCount += 1
          }
        }
        if (supportCount < 4 || weightTotal <= 0) continue

        const smoothAlpha = weightedAlpha / weightTotal
        const alpha = Math.min(1, Math.max(0, alphaValues[index] * 0.3 + smoothAlpha * 0.7))
        const original = [source.data[offset], source.data[offset + 1], source.data[offset + 2]]
        const view1Pixel = sampleRegistered(view1.data, width, height, x, y, view1Registration)
        const view2Pixel = sampleRegistered(view2.data, width, height, x, y, view2Registration)
        if (!view1Pixel || !view2Pixel) continue
        if (alpha >= 0.985 || alpha <= 0.02) continue

        for (let channel = 0; channel < 3; channel += 1) {
          const sourceForeground = (original[channel] - (1 - alpha) * sourceBackground[channel]) / alpha
          const view1Foreground = (view1Pixel[channel] - (1 - alpha) * view1Background[channel]) / alpha
          const view2Foreground = (view2Pixel[channel] - (1 - alpha) * view2Background[channel]) / alpha
          const recovered = ablation === 'mean-color'
            ? (
              sourceForeground * jointWeights[0]
              + view1Foreground * jointWeights[1]
              + view2Foreground * jointWeights[2]
            ) / (jointWeights[0] + jointWeights[1] + jointWeights[2])
            : medianThree(sourceForeground, view1Foreground, view2Foreground)
          output[offset + channel] = Math.round(Math.min(255, Math.max(0, recovered)))
        }
        output[offset + 3] = Math.round(alpha * 255)
        appliedMask[index] = 1
        appliedCount += 1
      }
    }
  }

  let magentaResidualCount = 0
  let magentaResidualAppliedCount = 0
  let greenResidualCount = 0
  for (let index = 0; index < count; index += 1) {
    const offset = index * 4
    if (output[offset + 3] <= 3) continue
    const red = output[offset]
    const green = output[offset + 1]
    const blue = output[offset + 2]
    if (Math.min(red, blue) - green > 28) {
      magentaResidualCount += 1
      if (appliedMask[index] === 1) magentaResidualAppliedCount += 1
    }
    if (green - Math.max(red, blue) > 38) greenResidualCount += 1
  }

  const report = {
    size: [width, height],
    ablation,
    candidateRule,
    jointWeights,
    globalGateFailed,
    fallbackTriggered: enforceGlobalGates && globalGateFailed,
    backgrounds: {
      source: sourceBackground,
      view1: view1Background,
      view2: view2Background,
    },
    screens: {
      source: sourceScreen,
      view1: view1Screen,
      view2: view2Screen,
    },
    registrations: {
      view1: view1Registration,
      view2: view2Registration,
    },
    candidateRatio: candidateCount / count,
    appliedRatio: appliedCount / count,
    residuals: {
      magentaRatio: magentaResidualCount / count,
      magentaAppliedRatio: magentaResidualAppliedCount / count,
      greenRatio: greenResidualCount / count,
    },
  }

  return { data: output, width, height, report }
}

/**
 * Render a 2x2 diagnostic composite over white, neutral gray, black, and teal.
 */
export async function renderFourBackdropPreview(rgba, width, height, previewPath) {
  await mkdir(dirname(previewPath), { recursive: true })
  const panelWidth = Math.max(1, Math.round(width / 2))
  const panelHeight = Math.max(1, Math.round(height / 2))
  const foreground = await sharp(Buffer.from(rgba), {
    raw: { width, height, channels: 4 },
  })
    .resize(panelWidth, panelHeight)
    .png()
    .toBuffer()

  const backdrops = [
    { left: 0, top: 0, color: '#ffffff' },
    { left: panelWidth, top: 0, color: '#808080' },
    { left: 0, top: panelHeight, color: '#000000' },
    { left: panelWidth, top: panelHeight, color: '#2f6f8f' },
  ]
  const panels = await Promise.all(backdrops.map(({ color }) => (
    sharp({
      create: {
        width: panelWidth,
        height: panelHeight,
        channels: 3,
        background: color,
      },
    })
      .composite([{ input: foreground }])
      .png()
      .toBuffer()
  )))

  await sharp({
    create: {
      width: panelWidth * 2,
      height: panelHeight * 2,
      channels: 3,
      background: '#ffffff',
    },
  })
    .composite(backdrops.map(({ left, top }, idx) => ({
      input: panels[idx],
      left,
      top,
    })))
    .png()
    .toFile(previewPath)
}

/**
 * File-level entry point for running STM on a source image and two edited views.
 */
export async function solveThreeBackgroundFiles({
  sourcePath,
  view1Path,
  view2Path,
  outputPath,
  reportPath,
  previewPath,
  ablation = 'full',
  candidateRule = 'single-key',
  jointWeights = [2, 1, 1],
  enforceGlobalGates = true,
  requestedColor1 = [126, 32, 255],
  requestedColor2 = [255, 255, 0],
}) {
  const [source, view1, view2] = await Promise.all([
    decodeRgba(sourcePath),
    decodeRgba(view1Path),
    decodeRgba(view2Path),
  ])

  const { data, width, height, report } = solveThreeBackgroundRgba(source, view1, view2, {
    ablation,
    candidateRule,
    jointWeights,
    enforceGlobalGates,
    requestedColor1,
    requestedColor2,
  })

  if (outputPath) {
    await mkdir(dirname(outputPath), { recursive: true })
    await sharp(Buffer.from(data), {
      raw: { width, height, channels: 4 },
    }).png().toFile(outputPath)
  }

  if (previewPath) {
    await renderFourBackdropPreview(data, width, height, previewPath)
  }

  const fullReport = {
    source: sourcePath,
    view1: view1Path,
    view2: view2Path,
    output: outputPath || null,
    preview: previewPath || null,
    ...report,
  }

  if (reportPath) {
    await mkdir(dirname(reportPath), { recursive: true })
    await writeFile(reportPath, `${JSON.stringify(fullReport, null, 2)}\n`, 'utf8')
  }

  return { data, width, height, report: fullReport }
}
