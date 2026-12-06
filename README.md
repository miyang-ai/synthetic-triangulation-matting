# Synthetic Triangulation Matting

[![arXiv](https://img.shields.io/badge/arXiv-2612.02063-b31b1b.svg)](https://arxiv.org/abs/2612.02063)
[![Hugging Face Papers](https://img.shields.io/badge/🤗%20Hugging%20Face-Papers-ffd21e.svg)](https://huggingface.co/papers/2612.02063)
[![MIYANG Lab](https://img.shields.io/badge/MIYANG%20Lab-Try%20it-7c5cff.svg)](https://lab.miyang.cn/stm/)
[![Project Page](https://img.shields.io/badge/Project-Page-0ea5e9.svg)](https://miyang-ai.github.io/synthetic-triangulation-matting/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](LICENSE)

## AI Skill — start here

**[Open `skills/stm-matting/SKILL.md` →](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/skills/stm-matting/SKILL.md)**

AI coding agents should read this skill first. It contains the complete workflow
for installing `stm-matting`, auditing recolored-screen edits for interior ghosts,
solving the consistency-gated joint alpha matte, inspecting the four-backdrop
preview and JSON sidecar, and returning verified outputs. The skill never calls
paid external image editors without explicit user approval.

Install it from the canonical repository:

```text
https://github.com/miyang-ai/synthetic-triangulation-matting
```

Direct skill URL:

```text
https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/skills/stm-matting/SKILL.md
```

Reference implementation of **Synthetic Triangulation Matting (STM)**, MIYANG's
multi-observation workflow for recovering translucent alpha mattes (veils,
glassware, sheer fabrics, transparent umbrellas) from a single uniform color-key
asset without physical reshooting.

[Run STM in your browser on MIYANG Lab: drop in three views, nothing is uploaded →](https://lab.miyang.cn/stm/)

[Read the research note on MIYANG Lab →](https://lab.miyang.cn/synthetic-triangulation-matting)

[Try the interactive before/after sliders on the project page →](https://miyang-ai.github.io/synthetic-triangulation-matting/)

[Experience STM with Alice (Apps → Cut-out → Pro cut-out) →](https://alice.fans/app/cutout)

[Read the paper on arXiv (2612.02063) →](https://arxiv.org/abs/2612.02063)

[View & upvote on Hugging Face Papers →](https://huggingface.co/papers/2612.02063)

[Visit the MIYANG official website →](https://miyang.cn/)

[![STM animated translucent matting preview](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/stm_feed_preview.gif)](https://miyang-ai.github.io/synthetic-triangulation-matting/)

A single color-key image gives three equations per pixel but a translucent pixel
has four unknowns, so a chroma key can only guess where on the solution curve each
pixel lies. STM asks an instruction-guided image editor to recolor only the screen,
twice, and solves the three observations jointly:

- **Two controlled recolorings**: the uniform green screen is replaced with purple
  (`#7E20FF`) and yellow (`#FFFF00`). Realized screen colors are measured from the
  image borders, never trusted from the prompt.
- **Global registration and residual gating**: misaligned views are rejected as a
  whole; pixels the editor repainted are detected from the residual orthogonal to
  the screen-color difference and lose their weight.
- **Anchored joint solve with conservative fallback**: the original image keeps
  double weight, `w = (2, 1, 1)`, so the editors cannot jointly erase a veil that is
  visible in the source. Any rejected view or pixel falls back to the single-key
  baseline, so a failure is never worse than the current pipeline.

> [!IMPORTANT]
> This is a research implementation, not a universal matting solver. Registration
> scores and edge F1 alone do not rule out opaque-interior repainting. Always run
> `stm-matting audit` and visually inspect the four-backdrop preview before
> accepting an output.

## Before / after

These are the five assets used by the
[interactive project page](https://miyang-ai.github.io/synthetic-triangulation-matting/).
The left image is the original green-screen source; the right image is the Joint
STM matte composited over black. Open an image to inspect it at native resolution.

### Bridal veil and chiffon hem · Case A

| Before | After |
| --- | --- |
| [![Bridal veil green-screen source](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/slider/caseA_src.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/slider/caseA_src.jpg) | [![Bridal veil Joint STM over black](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/slider/caseA_black.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/slider/caseA_black.jpg) |

Translucent coverage 24.6%, registration scores 0.124 / 0.108 (purple / yellow),
residual green 0.032%.

### Watercolor bridal veil · Table 6

| Before | After |
| --- | --- |
| [![Watercolor veil green-screen source](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/slider/veil_src.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/slider/veil_src.jpg) | [![Watercolor veil Joint STM over black](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/slider/veil_black.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/slider/veil_black.jpg) |

Single-image baselines keep only 0.015–0.084 transmission with 33.4–41.1 green
excess. Joint STM keeps 0.298 transmission and 12.2 green excess.

### Transparent vinyl umbrella · Table 6

| Before | After |
| --- | --- |
| [![Umbrella green-screen source](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/slider/umbrella_src.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/slider/umbrella_src.jpg) | [![Umbrella Joint STM over black](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/slider/umbrella_black.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/slider/umbrella_black.jpg) |

Baselines turn the canopy into an opaque green sheet (transmission 0.032–0.034,
green excess 27.5–27.6). Joint STM reaches 0.258 transmission and 2.2 green excess.

### Glass vase, water, and tumbler

| Before | After |
| --- | --- |
| [![Glassware green-screen source](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/slider/glass_src.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/slider/glass_src.jpg) | [![Glassware Joint STM over black](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/slider/glass_black.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/slider/glass_black.jpg) |

### Sheer sleeve portrait · Table 2

| Before | After |
| --- | --- |
| [![Portrait green-screen source](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/slider/girl_src.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/slider/girl_src.jpg) | [![Portrait Joint STM over black](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/slider/girl_black.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/slider/girl_black.jpg) |

The source used in Figure 1 and the edit-fidelity audit (registration 0.048 /
0.044, edge F1 0.939 / 0.957).

### Additional production assets over four backdrops

The same parameter set, composited over white, gray, black, and teal (Table 5 and
Appendix D).

| Sheer curtain | Glass pitcher | Transparent umbrella |
| --- | --- | --- |
| [![Sheer curtain over four backdrops](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/cases/caseB_curtain.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/cases/caseB_curtain.jpg) | [![Glass pitcher over four backdrops](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/cases/caseC_glass.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/cases/caseC_glass.jpg) | [![Transparent umbrella over four backdrops](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/cases/caseD_umbrella.jpg)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/cases/caseD_umbrella.jpg) |

## Installation

Node.js 20 or newer is required.

```bash
git clone https://github.com/miyang-ai/synthetic-triangulation-matting.git
cd synthetic-triangulation-matting
npm install
npm test
```

To put the CLI on your path:

```bash
npm link
stm-matting --help
```

## Quick start

STM needs the original green-screen image `I_0` and two recolored views. Prompt any
instruction-guided image editor twice, each time from the **original** `I_0`,
to recolor only the uniform screen to purple (`#7E20FF`) and to yellow
(`#FFFF00`). Prompt templates and verification rules are in
[`docs/RECOLORING.md`](docs/RECOLORING.md).

Audit each edit for registration, structure preservation, and ghost risk:

```bash
stm-matting audit --source source_green.png --edit view_purple.png --label purple
stm-matting audit --source source_green.png --edit view_yellow.png --label yellow
```

Solve the translucent RGBA matte:

```bash
stm-matting solve \
  --source source_green.png \
  --view1 view_purple.png \
  --view2 view_yellow.png \
  --output output/matte.png \
  --preview output/preview_4bg.png \
  --report output/report.json
```

The output directory contains:

- the RGBA matte;
- a 2×2 preview over white, gray, black, and teal for visual inspection;
- a JSON report with measured screen colors, registration scores, the share of
  pixels solved jointly, and whether the single-key fallback was triggered.

If a view fails registration, the solver falls back to the single-key baseline
for the whole image and reports it; it does not silently deliver a worse matte.

The ablations from the paper are available as flags:

```bash
stm-matting solve --source I0.png --view1 I1.png --view2 I2.png --output out.png --weights 1,1,1
stm-matting solve --source I0.png --view1 I1.png --view2 I2.png --output out.png --ablation pair-alpha
stm-matting solve --source I0.png --view1 I1.png --view2 I2.png --output out.png --ablation pair-12
stm-matting solve --source I0.png --view1 I1.png --view2 I2.png --output out.png --ablation mean-color
```

Reproduce the synthetic ground-truth benchmark (Table 3):

```bash
npm run benchmark
stm-matting benchmark --perturbations none,mild,strong --output ./tmp/bench
```

Without `npm link`, replace `stm-matting` with `node src/cli.js`.

## JavaScript API

```js
import { solveThreeBackgroundFiles, auditEditFiles } from '@miyang-ai/stm-matting'

const audit = await auditEditFiles('source_green.png', 'view_purple.png', 'purple')
console.log(audit.registrationScore, audit.edgeF1, audit.editGhostShare)

const { report } = await solveThreeBackgroundFiles({
  sourcePath: 'source_green.png',
  view1Path: 'view_purple.png',
  view2Path: 'view_yellow.png',
  outputPath: 'output/matte.png',
  previewPath: 'output/preview_4bg.png',
  reportPath: 'output/report.json',
})
console.log(report.appliedRatio, report.fallbackTriggered)
```

Individual modules are also public:

- `src/solver.js`: three-view weighted joint solver, bilateral smoothing, median
  color recovery, and four-backdrop preview renderer
- `src/chroma-core.cjs`: single-key baseline, border screen measurement, and
  three-level similarity registration
- `src/audit.js`: structure preservation (Sobel edge F1, 7×7 local SSIM, band
  erasure) and ghost detection
- `src/benchmark.js`: procedural 4-scene × 6-perturbation synthetic benchmark

## Method and evidence

The accompanying paper is:

> Muting Wang, Yicheng Xu, and Jiayin Chen. **Synthetic Triangulation Matting for
> Translucent Color-Key Assets.** MIYANG Technology (Shanghai) Co., Ltd., 2026.

The [LaTeX manuscript](paper/main.tex), [references](paper/references.bib),
and publication figures are included in [`paper/`](paper/). The preprint is on
[arXiv (2612.02063)](https://arxiv.org/abs/2612.02063)
([PDF](https://arxiv.org/pdf/2612.02063)) and
[Hugging Face Papers](https://huggingface.co/papers/2612.02063).

```bibtex
@article{wang2026stm,
  title   = {Synthetic Triangulation Matting for Translucent Color-Key Assets},
  author  = {Wang, Muting and Xu, Yicheng and Chen, Jiayin},
  journal = {arXiv preprint arXiv:2612.02063},
  year    = {2026}
}
```

### Paper figures

[![Source, two recolored views, and the Joint STM result](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/teaser_banner.png)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/assets/teaser_banner.png)

#### Pipeline

[![Four-stage STM pipeline](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/pipeline.png)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/paper/figures/pipeline_overview.pdf)

STM runs four deterministic stages, taking 4.8 s for a `768 × 1376` asset on one
Apple Silicon laptop CPU core, excluding the two editor calls:

1. **Controlled screen measurement**: measure realized screen colors
   $B_0, B_1, B_2$ from the image borders.
2. **Global similarity registration**: align $I_1, I_2$ to $I_0$ over opaque
   high-gradient samples; reject misaligned views as a whole.
3. **Per-pixel residual gating**: project $(I_0 - I_k)$ onto
   $\Delta B_k = B_0 - B_k$ to isolate local repainting and opaque-interior ghosts.
4. **Weighted joint alpha recovery**: minimize
   $\sum_{i \in \{0,1,2\}} w_i \lVert I_i - \alpha F - (1-\alpha)B_i \rVert_2^2$
   with $w = (2, 1, 1)$, apply confidence-weighted bilateral smoothing, and recover
   $F$ by channel-wise median. Rejected views or pixels fall back to the single-key
   baseline above the physical alpha floor.

| Bridal veil close-up versus baselines | Synthetic benchmark scene |
| --- | --- |
| [![Veil close-up on neutral gray](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/veil_zoom.png)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/paper/figures/veil_zoom.pdf) | [![Synthetic scene with opaque body, veil, and 2-px strand](https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/assets/synthetic_scene.png)](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/paper/figures/synthetic_scene_alpha.pdf) |

### Key results

Single-image baselines on unperturbed synthetic scenes (Table 4):

| Method | Alpha MAE ↓ | Recomp. RMSE ↓ | Strand recall ↑ | Veil punch-through ↓ | Opaque ghost rate ↓ |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Joint STM, `w=(2,1,1)`** | **0.0022** | **0.77** | **1.000** | **0.000** | **0.0000** |
| Closed-form matting (screen trimap) | 0.0559 | 10.92 | 0.932 | **0.000** | **0.0000** |
| Single-key baseline | 0.2023 | 12.57 | 0.000 | 0.853 | **0.0000** |
| U²-Net | 0.2174 | 12.66 | 0.005 | 0.989 | 0.0250 |
| IS-Net (illustration-tuned) | 0.2179 | 12.14 | 0.014 | 1.000 | 1.0000 |

Real translucent assets (Table 6):

| Asset and method | Survival ↑ | Punch-through ↓ | Transmission | Green excess ↓ |
| :--- | :---: | :---: | :---: | :---: |
| Veil, **Joint STM** | 0.992 | 0.008 | **0.298** | **12.2** |
| Veil, closed-form / U²-Net / IS-Net | 0.995 | 0.003–0.004 | 0.015–0.084 *(opaque green)* | 33.4–41.1 |
| Umbrella, **Joint STM** | 0.980 | 0.018 | **0.258** | **2.2** |
| Umbrella, closed-form / U²-Net / IS-Net | 0.985–0.996 | 0.003–0.010 | 0.032–0.034 *(opaque green)* | 27.5–27.6 |

See [docs/ALGORITHM.md](docs/ALGORITHM.md) for the full specification,
[docs/RECOLORING.md](docs/RECOLORING.md) for the recoloring contract, and
[docs/LIMITATIONS.md](docs/LIMITATIONS.md) before interpreting reported scores.

The test suite uses synthetic deterministic inputs. The documented comparisons and
paper figures are curated publication assets; private user images and internal
production archives are not included.

## Contributors

See [CONTRIBUTORS.md](CONTRIBUTORS.md).

## Brand and license

The source code is released under the [MIT License](LICENSE). The manuscript and
publication figures in [`paper/`](paper/) are Copyright © 2026 MIYANG Technology
(Shanghai) Co., Ltd. and are not covered by the MIT source-code license; see
[paper/README.md](paper/README.md).

MIYANG, its logo, and associated product branding are trademarks or brand assets
of MIYANG Technology (Shanghai) Co., Ltd. The MIT License does not grant rights
to use those marks. See [TRADEMARKS.md](TRADEMARKS.md).

Copyright © 2026 MIYANG Technology (Shanghai) Co., Ltd.
