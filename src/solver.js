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
 *
 * File I/O layer: decoding, PNG encoding, and the four-backdrop preview. All
 * pixel math lives in ./solver-core.js and is re-exported here unchanged.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import sharp from 'sharp'

import { solveThreeBackgroundRgba } from './solver-core.js'

export * from './solver-core.js'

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
