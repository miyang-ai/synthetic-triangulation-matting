/**
 * Edit-Fidelity, Structure-Preservation, and Ghost-Detection Audit (Table 2).
 *
 * Evaluates a recolored view against the original single-screen asset using
 * separate opaque-region structural metrics (Sobel Edge F1, 7x7 local SSIM,
 * edge-band erasure) and ghost-detection metrics (Euclidean orthogonal residual
 * and edit ghost share beta_k > 0.10).
 */

import chromaCore from './chroma-core.cjs'
import { DEFAULT_SINGLE_KEY_OPTIONS, decodeRgba } from './solver.js'

function lumaAt(data, index) {
  return 0.2126 * data[index * 4] + 0.7152 * data[index * 4 + 1] + 0.0722 * data[index * 4 + 2]
}

function lumaPlane(image) {
  const count = image.width * image.height
  const plane = new Float32Array(count)
  for (let index = 0; index < count; index += 1) plane[index] = lumaAt(image.data, index)
  return plane
}

function sobelMagnitude(plane, width, height) {
  const magnitude = new Float32Array(width * height)
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const at = (dx, dy) => plane[(y + dy) * width + x + dx]
      const gx = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1)
      const gy = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1)
      magnitude[y * width + x] = Math.hypot(gx, gy)
    }
  }
  return magnitude
}

function quantile(values, fraction) {
  const sorted = Float32Array.from(values).sort()
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
}

function hasNeighbor(mask, width, height, index, radius) {
  const x = index % width
  const y = (index / width) | 0
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      const nx = x + dx
      const ny = y + dy
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
      if (mask[ny * width + nx]) return true
    }
  }
  return false
}

function opaqueSsim(sourcePlane, editPlane, opaque, width, height) {
  const c1 = (0.01 * 255) ** 2
  const c2 = (0.03 * 255) ** 2
  let total = 0
  let used = 0
  for (let y = 3; y < height - 3; y += 2) {
    for (let x = 3; x < width - 3; x += 2) {
      let inside = true
      let sumA = 0
      let sumB = 0
      let sumAA = 0
      let sumBB = 0
      let sumAB = 0
      for (let dy = -3; dy <= 3 && inside; dy += 1) {
        for (let dx = -3; dx <= 3; dx += 1) {
          const index = (y + dy) * width + x + dx
          if (!opaque[index]) {
            inside = false
            break
          }
          const a = sourcePlane[index]
          const b = editPlane[index]
          sumA += a
          sumB += b
          sumAA += a * a
          sumBB += b * b
          sumAB += a * b
        }
      }
      if (!inside) continue
      const n = 49
      const meanA = sumA / n
      const meanB = sumB / n
      const varA = sumAA / n - meanA * meanA
      const varB = sumBB / n - meanB * meanB
      const cov = sumAB / n - meanA * meanB
      total += ((2 * meanA * meanB + c1) * (2 * cov + c2))
        / ((meanA ** 2 + meanB ** 2 + c1) * (varA + varB + c2))
      used += 1
    }
  }
  return used === 0 ? null : total / used
}

function euclideanProjection(sourceColor, editColor, sourceBackground, editBackground) {
  const step = [0, 1, 2].map((channel) => sourceBackground[channel] - editBackground[channel])
  const delta = [0, 1, 2].map((channel) => sourceColor[channel] - editColor[channel])
  const norm = step[0] ** 2 + step[1] ** 2 + step[2] ** 2
  if (norm < 1) return { beta: 0, residual: Infinity }
  const beta = (delta[0] * step[0] + delta[1] * step[1] + delta[2] * step[2]) / norm
  const residual = Math.hypot(
    delta[0] - beta * step[0],
    delta[1] - beta * step[1],
    delta[2] - beta * step[2],
  )
  return { beta, residual }
}

const round = (value, digits = 4) => (value === null ? null : Number(value.toFixed(digits)))

/**
 * Audit a single edited view against its green-screen source (in-memory RGBA).
 */
export function auditEditRgba(source, edit, label = 'edited-view') {
  if (source.width !== edit.width || source.height !== edit.height) {
    throw new Error(`Audit size mismatch: source=${source.width}x${source.height}, edit=${edit.width}x${edit.height}`)
  }
  const { width, height } = source
  const count = width * height
  const keyed = chromaCore.processImageData(
    new Uint8ClampedArray(source.data),
    width,
    height,
    DEFAULT_SINGLE_KEY_OPTIONS,
  )
  const sourceScreen = chromaCore.measureSolidBackground(source.data, width, height)
  const editScreen = chromaCore.measureSolidBackground(edit.data, width, height)
  const registration = chromaCore.registerObservation(source.data, keyed.data, edit.data, width, height)
  const sourceBackground = sourceScreen.color
  const editBackground = editScreen.color

  const opaque = new Uint8Array(count)
  const band = new Uint8Array(count)
  for (let index = 0; index < count; index += 1) {
    const alpha = keyed.data[index * 4 + 3] / 255
    if (alpha >= 0.98) opaque[index] = 1
    else if (alpha > 0.05) band[index] = 1
  }

  const sourcePlane = lumaPlane(source)
  const editPlane = lumaPlane(edit)
  const sourceEdges = sobelMagnitude(sourcePlane, width, height)
  const editEdges = sobelMagnitude(editPlane, width, height)
  const opaqueMagnitudes = []
  for (let index = 0; index < count; index += 1) {
    if (opaque[index]) opaqueMagnitudes.push(sourceEdges[index])
  }
  const threshold = opaqueMagnitudes.length > 0 ? quantile(opaqueMagnitudes, 0.85) : 0
  const sourceStrong = new Uint8Array(count)
  const editStrong = new Uint8Array(count)
  for (let index = 0; index < count; index += 1) {
    if (!opaque[index]) continue
    if (sourceEdges[index] >= threshold) sourceStrong[index] = 1
    if (editEdges[index] >= threshold) editStrong[index] = 1
  }

  let recalled = 0
  let sourceTotal = 0
  let precise = 0
  let editTotal = 0
  for (let index = 0; index < count; index += 1) {
    if (sourceStrong[index]) {
      sourceTotal += 1
      if (hasNeighbor(editStrong, width, height, index, 1)) recalled += 1
    }
    if (editStrong[index]) {
      editTotal += 1
      if (hasNeighbor(sourceStrong, width, height, index, 1)) precise += 1
    }
  }
  const recall = sourceTotal === 0 ? null : recalled / sourceTotal
  const precision = editTotal === 0 ? null : precise / editTotal
  const edgeF1 = (recall && precision) ? (2 * recall * precision) / (recall + precision) : null

  let ghost = 0
  let opaqueCount = 0
  let opaqueResSum = 0
  let opaqueResGt30 = 0
  let bandCount = 0
  let bandErased = 0
  let bandResidualHigh = 0

  for (let index = 0; index < count; index += 1) {
    const sourceColor = [source.data[index * 4], source.data[index * 4 + 1], source.data[index * 4 + 2]]
    const editColor = [edit.data[index * 4], edit.data[index * 4 + 1], edit.data[index * 4 + 2]]
    if (opaque[index]) {
      opaqueCount += 1
      const { beta, residual } = euclideanProjection(sourceColor, editColor, sourceBackground, editBackground)
      opaqueResSum += residual
      if (residual > 30) opaqueResGt30 += 1
      if (beta > 0.1) ghost += 1
    } else if (band[index]) {
      bandCount += 1
      const { beta, residual } = euclideanProjection(sourceColor, editColor, sourceBackground, editBackground)
      const editDistance = Math.hypot(
        editColor[0] - editBackground[0],
        editColor[1] - editBackground[1],
        editColor[2] - editBackground[2],
      )
      if (editDistance < 24 && beta < 0.9) bandErased += 1
      if (residual > 30) bandResidualHigh += 1
    }
  }

  return {
    label,
    size: [width, height],
    backgrounds: { source: sourceBackground, edit: editBackground },
    registrationScore: round(registration.score),
    registrationReliable: registration.reliable,
    opaquePixels: opaqueCount,
    bandPixels: bandCount,
    edgeThreshold: round(threshold, 1),
    edgeRecall: round(recall),
    edgePrecision: round(precision),
    edgeF1: round(edgeF1),
    opaqueSsim: round(opaqueSsim(sourcePlane, editPlane, opaque, width, height)),
    meanOpaqueResidual: round(opaqueCount === 0 ? null : opaqueResSum / opaqueCount, 2),
    opaqueResidualGt30Share: round(opaqueCount === 0 ? null : opaqueResGt30 / opaqueCount),
    editGhostShare: round(opaqueCount === 0 ? null : ghost / opaqueCount),
    bandErasedShare: round(bandCount === 0 ? null : bandErased / bandCount),
    bandHighResidualShare: round(bandCount === 0 ? null : bandResidualHigh / bandCount),
  }
}

/**
 * Audit a saved source image and edited view from disk.
 */
export async function auditEditFiles(sourcePath, editPath, label) {
  const [source, edit] = await Promise.all([decodeRgba(sourcePath), decodeRgba(editPath)])
  return auditEditRgba(source, edit, label || editPath)
}
