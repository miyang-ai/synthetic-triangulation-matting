#!/usr/bin/env node
/**
 * stm-matting CLI — Synthetic Triangulation Matting (arXiv:2612.02063)
 *
 * Subcommands:
 *   stm-matting solve     Solve a translucent RGBA matte from I0 + two recolored views.
 *   stm-matting audit     Audit edit fidelity, edge preservation, and interior ghosts.
 *   stm-matting benchmark Reproduce the 4-scene synthetic triangulation benchmark (Table 3).
 */

import { writeFile } from 'node:fs/promises'

import { auditEditFiles } from './audit.js'
import { ALL_PERTURBATIONS, runSyntheticBenchmark } from './benchmark.js'
import { solveThreeBackgroundFiles } from './solver.js'

function parseArgs(argv) {
  const flags = {}
  const positional = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) {
        flags[key] = true
      } else {
        flags[key] = next
        i += 1
      }
    } else if (arg === '-h') {
      flags.help = true
    } else {
      positional.push(arg)
    }
  }
  return { flags, positional }
}

function printHelp() {
  console.log(`stm-matting — Synthetic Triangulation Matting (arXiv:2612.02063)

Usage:
  stm-matting solve --source I0.png --view1 I1.png --view2 I2.png --output out.png [options]
  stm-matting audit --source I0.png --edit I1.png [--label name] [--report audit.json]
  stm-matting benchmark [--output dir] [--perturbations none,mild,...] [--methods full,pair-alpha,...]

Solve options:
  --source <path>           Original single-screen asset I0 (green screen)
  --view1 <path>            First recolored view I1 (e.g. purple #7E20FF)
  --view2 <path>            Second recolored view I2 (e.g. yellow #FFFF00)
  --output <path>           Output RGBA PNG path
  --preview <path>          Optional 2x2 four-backdrop diagnostic preview PNG
  --report <path>           Optional JSON diagnostic sidecar path
  --ablation <mode>         full (default) | pair-alpha | pair-12 | mean-color
  --candidate <rule>        single-key (default) | screen-distance
  --weights <w0,w1,w2>      Three-view joint weights (default: 2,1,1)
  --no-global-gate          Do not abort on global screen/registration gate rejection

Examples:
  stm-matting solve --source src.png --view1 purple.png --view2 yellow.png --output matte.png --preview preview.png --report report.json
  stm-matting audit --source src.png --edit purple.png --label portrait-purple
  stm-matting benchmark --perturbations none,mild,strong --output ./tmp/bench
`)
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (!command || command === '--help' || command === '-h') {
    printHelp()
    return
  }

  const { flags } = parseArgs(rest)
  if (flags.help) {
    printHelp()
    return
  }

  if (command === 'solve') {
    const sourcePath = flags.source
    const view1Path = flags.view1 || flags.purple
    const view2Path = flags.view2 || flags.yellow
    const outputPath = flags.output
    if (!sourcePath || !view1Path || !view2Path || !outputPath) {
      throw new Error('solve requires --source, --view1, --view2, and --output')
    }
    const weights = flags.weights
      ? String(flags.weights).split(',').map(Number)
      : [2, 1, 1]
    const { report } = await solveThreeBackgroundFiles({
      sourcePath,
      view1Path,
      view2Path,
      outputPath,
      previewPath: flags.preview || null,
      reportPath: flags.report || null,
      ablation: flags.ablation || 'full',
      candidateRule: flags.candidate || 'single-key',
      jointWeights: weights,
      enforceGlobalGates: !flags['no-global-gate'],
    })
    console.log(JSON.stringify(report, null, 2))
    return
  }

  if (command === 'audit') {
    if (!flags.source || !flags.edit) {
      throw new Error('audit requires --source and --edit')
    }
    const result = await auditEditFiles(flags.source, flags.edit, flags.label)
    if (flags.report) {
      await writeFile(flags.report, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
    }
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (command === 'benchmark') {
    const perturbations = flags.perturbations
      ? String(flags.perturbations).split(',')
      : [...ALL_PERTURBATIONS]
    const methods = flags.methods
      ? String(flags.methods).split(',')
      : ['full', 'pair-alpha', 'pair-12', 'joint-w111', 'mean-color']
    const sceneIds = flags.scenes
      ? String(flags.scenes).split(',').map(Number)
      : [0, 1, 2, 3]
    const { table } = await runSyntheticBenchmark({
      sceneIds,
      perturbations,
      methods,
      candidateRule: flags.candidate || 'screen-distance',
      outputDir: flags.output || null,
    })
    console.table(table)
    return
  }

  throw new Error(`Unknown command "${command}". Run "stm-matting --help" for usage.`)
}

main().catch((error) => {
  console.error(`Error: ${error.message}`)
  process.exitCode = 1
})
