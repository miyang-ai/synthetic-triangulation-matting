---
name: stm-matting
description: Recover clean translucent alpha mattes (veils, glassware, sheer fabrics, transparent umbrellas) from single uniform-screen color-key assets using Synthetic Triangulation Matting (STM). Use when a user asks to key or matte a green-screen asset with semi-transparent layers, audit recolored-screen edits for interior ghosts, or reproduce the STM synthetic benchmark.
license: MIT
compatibility: Requires Node.js 20+, local file access, and permission to run shell commands. Image-editor calls to generate recolored purple/yellow views are external and require explicit user action or approval.
metadata:
  author: MIYANG
  version: "0.1.0"
  repository: "https://github.com/miyang-ai/synthetic-triangulation-matting"
---

# Synthetic Triangulation Matting (STM)

Use the MIYANG `stm-matting` CLI (`@miyang-ai/stm-matting`) to audit recolored views, solve a consistency-gated weighted joint alpha matte (`w=(2,1,1)`), inspect the four-backdrop preview and JSON diagnostic sidecar, and return verified output files to the user.

## Non-negotiable rules

- Work on the original asset `I_0` and edited views `I_1`, `I_2` at identical native resolution. Do not silently resize, crop, or JPEG-recompress inputs before solving.
- Never chain edits (`I_0 -> I_1 -> I_2`). Both recolored views must be generated directly from `I_0`.
- Never invoke paid external image-editing APIs without explicit user approval in the current conversation.
- Never ask the user to paste an API key into chat.
- Always run `stm-matting audit` on edited views before trusting them; high Edge F1 or passing registration alone does not rule out opaque-interior repainting ghosts.
- Always generate and visually inspect `--preview` (white / gray / black / teal 2x2 composite) and preserve the JSON diagnostic report (`--report`).
- Do not enable `backgroundPlate` by default; check `docs/LIMITATIONS.md` first.

## Locate or install the tool

Check whether `stm-matting` is available:

```bash
stm-matting --help
```

From a local checkout of this repository:

```bash
npm install
npm test
node src/cli.js --help
```

## Workflow

### Step 1: Obtain two recolored views (`I_1`, `I_2`)

If the user already has `I_0` (green screen) plus two recolored views (`#7E20FF` purple and `#FFFF00` yellow), proceed to Step 2. Otherwise, provide the prompt templates in `docs/RECOLORING.md` (or ask for explicit approval before calling any configured editing tool).

### Step 2: Audit edit fidelity and ghost risk

```bash
node src/cli.js audit --source source_green.png --edit view_purple.png --label purple
node src/cli.js audit --source source_green.png --edit view_yellow.png --label yellow
```

Check:
- `registrationReliable === true` and `registrationScore <= 0.26`
- `meanOpaqueResidual` low (typically `< 18`; values around `30+` indicate interior repainting)
- `editGhostShare` low (values `> 0.20` indicate severe opaque-interior mixing)

### Step 3: Solve the translucent matte and render the four-backdrop preview

```bash
node src/cli.js solve \
  --source source_green.png \
  --view1 view_purple.png \
  --view2 view_yellow.png \
  --output output/matte.png \
  --preview output/preview_4bg.png \
  --report output/report.json
```

### Step 4: Inspect evidence before delivery

1. Verify `fallbackTriggered` in `output/report.json`. If `true`, inform the user which screen or registration gate rejected an edit.
2. Visually inspect `output/preview_4bg.png` across **black** (translucent survival and rim cleanliness), **gray** (green spill neutrality), **teal** (backdrop transmission), and **white** (opaque garment integrity).
3. Deliver `output/matte.png`, `output/preview_4bg.png`, and `output/report.json` together.
