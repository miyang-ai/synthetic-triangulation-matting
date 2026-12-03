<div align="center">

# Synthetic Triangulation Matting for Translucent Color-Key Assets

**Muting Wang**<sup>1,6</sup> &nbsp;&middot;&nbsp; **Yicheng Xu**<sup>1,5</sup> &nbsp;&middot;&nbsp; **Jiayin Chen**<sup>2,1,3,4</sup>

<sub>
<sup>1</sup>Miyang Technology (Shanghai) Co., Ltd. &nbsp;|&nbsp;
<sup>2</sup>Key Laboratory of System Software (CAS) &nbsp;|&nbsp;
<sup>3</sup>Institute of Software, CAS &nbsp;|&nbsp;
<sup>4</sup>UCAS &nbsp;|&nbsp;
<sup>5</sup>Shanghai Jiao Tong University &nbsp;|&nbsp;
<sup>6</sup>Tianjin University
</sub>

<br><br>

[![arXiv](https://img.shields.io/badge/arXiv-2612.02063-b31b1b.svg?style=for-the-badge&logo=arxiv&logoColor=white)](https://arxiv.org/abs/2612.02063)
[![Project Page](https://img.shields.io/badge/Project_Page-Interactive_Demo-1f6f78.svg?style=for-the-badge&logo=googlechrome&logoColor=white)](https://miyang-ai.github.io/synthetic-triangulation-matting/)
[![Hugging Face Papers](https://img.shields.io/badge/Hugging_Face-Papers-FFD21E.svg?style=for-the-badge&logo=huggingface&logoColor=black)](https://huggingface.co/papers/2612.02063)
[![PDF](https://img.shields.io/badge/Paper-PDF-2b2d42.svg?style=for-the-badge&logo=adobeacrobatreader&logoColor=white)](https://arxiv.org/pdf/2612.02063)
[![CI](https://img.shields.io/github/actions/workflow/status/miyang-ai/synthetic-triangulation-matting/ci.yml?style=for-the-badge&label=CI)](https://github.com/miyang-ai/synthetic-triangulation-matting/actions/workflows/ci.yml)

</div>

<p align="center">
  <img src="assets/teaser_banner.png" alt="Synthetic Triangulation Matting Teaser" width="100%">
</p>

## AI Skill — start here

**[Open `skills/stm-matting/SKILL.md` →](https://github.com/miyang-ai/synthetic-triangulation-matting/blob/main/skills/stm-matting/SKILL.md)**

AI coding agents should read this skill first. It contains the complete workflow
for installing `stm-matting`, auditing recolored-screen edits for interior ghosts,
solving the consistency-gated joint alpha matte, inspecting the four-backdrop
preview and JSON sidecar, and returning verified outputs. The skill never calls
paid external image editors without explicit user approval.

Canonical repository:

```text
https://github.com/miyang-ai/synthetic-triangulation-matting
```

Direct skill URL:

```text
https://raw.githubusercontent.com/miyang-ai/synthetic-triangulation-matting/main/skills/stm-matting/SKILL.md
```

---

Reference implementation of **Synthetic Triangulation Matting (STM)**, MIYANG's
multi-observation matting workflow for recovering clean translucent alpha mattes
(veils, glassware, sheer fabrics, transparent umbrellas) from single uniform
color-key assets without physical reshooting.

- [Explore the interactive before/after translucent sliders →](https://miyang-ai.github.io/synthetic-triangulation-matting/)
- [Read the paper on arXiv (2612.02063) →](https://arxiv.org/abs/2612.02063)
- [Experience MIYANG creative workflows with Alice →](https://alice.miyang.cn/)
- [Visit the MIYANG official website →](https://miyang.cn/)

> [!IMPORTANT]
> This is a research implementation, not a universal matting solver. Registration
> scores and edge F1 alone do not rule out opaque-interior repainting. Always run
> `stm-matting audit` and visually inspect the four-backdrop preview before
> accepting an output.

---

## Installation

Requires **Node.js 20+**.

```bash
git clone https://github.com/miyang-ai/synthetic-triangulation-matting.git
cd synthetic-triangulation-matting
npm install
npm test
```

You can also link the CLI globally:

```bash
npm link
stm-matting --help
```

---

## CLI Usage

### 1. Generate two recolored views (`I_1`, `I_2`)

Prompt any instruction-guided image editing model twice from the **original**
green-screen image `I_0` to recolor only the uniform screen to purple (`#7E20FF`)
and yellow (`#FFFF00`). Exact prompt templates and verification rules are
documented in [`docs/RECOLORING.md`](docs/RECOLORING.md).

### 2. Audit edit fidelity and ghost risk (Table 2)

```bash
node src/cli.js audit --source source_green.png --edit view_purple.png --label purple
node src/cli.js audit --source source_green.png --edit view_yellow.png --label yellow
```

### 3. Solve a translucent RGBA matte with four-backdrop preview

```bash
node src/cli.js solve \
  --source source_green.png \
  --view1 view_purple.png \
  --view2 view_yellow.png \
  --output output/matte.png \
  --preview output/preview_4bg.png \
  --report output/report.json
```

All ablation modes from the paper are supported via flags:

```bash
# Equal-weight joint objective w=(1,1,1), pairwise consensus, I1-I2 triangulation, or mean-color
node src/cli.js solve --source I0.png --view1 I1.png --view2 I2.png --output out.png --weights 1,1,1
node src/cli.js solve --source I0.png --view1 I1.png --view2 I2.png --output out.png --ablation pair-alpha
node src/cli.js solve --source I0.png --view1 I1.png --view2 I2.png --output out.png --ablation pair-12
node src/cli.js solve --source I0.png --view1 I1.png --view2 I2.png --output out.png --ablation mean-color
```

### 4. Reproduce the synthetic ground-truth benchmark (Table 3)

```bash
npm run benchmark
# or select a subset of perturbations:
node src/cli.js benchmark --perturbations none,mild,strong --output ./tmp/bench
```

---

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

Public modules exported by `@miyang-ai/stm-matting`:

- `src/solver.js` — three-view weighted joint solver, bilateral smoothing, median color recovery, and four-backdrop preview renderer
- `src/chroma-core.cjs` — deterministic single-key baseline, border screen measurement, and three-level similarity registration
- `src/audit.js` — structure-preservation (Sobel Edge F1, 7×7 local SSIM, band erasure) and ghost-detection audit
- `src/benchmark.js` — procedural 4-scene × 6-perturbation synthetic GT benchmark

---

## Pipeline Overview

<p align="center">
  <img src="assets/pipeline.png" alt="STM Pipeline Overview" width="100%">
</p>

STM executes four deterministic stages (4.8 s for a `768 × 1376` asset on a single Apple Silicon laptop CPU core, excluding the two editor calls):

1. **Controlled Screen Measurement** — Measure realized screen colors $B_0, B_1, B_2$ directly from image borders instead of trusting requested hex codes.
2. **Global Similarity Registration** — Align edited views $(I_1, I_2)$ to $I_0$ over opaque high-gradient samples; reject misaligned views globally.
3. **Per-Pixel Residual Consistency Gating** — Project color steps $(I_0 - I_k)$ onto $\Delta B_k = B_0 - B_k$ to isolate local foreground repainting and opaque-interior ghosts.
4. **Weighted Joint Alpha Recovery & Conservative Fallback** — Minimize $\sum_{i \in \{0,1,2\}} w_i \|I_i - \alpha F - (1-\alpha)B_i\|_2^2$ with anchor weights $w=(2,1,1)$, apply confidence-weighted bilateral smoothing, and recover $F$ via channel-wise median. Any rejected view or pixel falls back conservatively to the single-key baseline above the physical alpha floor.

See [`docs/ALGORITHM.md`](docs/ALGORITHM.md) for the complete mathematical specification, [`docs/RECOLORING.md`](docs/RECOLORING.md) for controlled recoloring prompts, and [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) before interpreting reported scores.

---

## Key Results

### Single-Image Baselines on Unperturbed Synthetic Scenes (Table 4)

| Method | Alpha MAE ↓ | Recomp. RMSE ↓ | Strand Recall ↑ | Veil Punch-Through ↓ | Opaque Ghost Rate ↓ |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Joint STM, `w=(2,1,1)`** | **0.0022** | **0.77** | **1.000** | **0.000** | **0.0000** |
| Closed-form Matting (with screen trimap) | 0.0559 | 10.92 | 0.932 | **0.000** | **0.0000** |
| Single-key baseline | 0.2023 | 12.57 | 0.000 | 0.853 | **0.0000** |
| U²-Net | 0.2174 | 12.66 | 0.005 | 0.989 | 0.0250 |
| IS-Net (illustration-tuned) | 0.2179 | 12.14 | 0.014 | 1.000 | 1.0000 |

### Real Translucent Assets (Table 6)

| Asset & Method | Survival ↑ | Punch-Through ↓ | Transmission | Green Excess ↓ |
| :--- | :---: | :---: | :---: | :---: |
| Veil — **Joint STM, `w=(2,1,1)`** | 0.992 | 0.008 | **0.298** | **12.2** |
| Veil — Closed-form / U²-Net / IS-Net | 0.995 | 0.003–0.004 | 0.015–0.084 *(opaque green)* | 33.4–41.1 |
| Umbrella — **Joint STM, `w=(2,1,1)`** | 0.980 | 0.018 | **0.258** | **2.2** |
| Umbrella — Closed-form / U²-Net / IS-Net | 0.985–0.996 | 0.003–0.010 | 0.032–0.034 *(opaque green)* | 27.5–27.6 |

---

## Paper and Evidence

The accompanying preprint is:

> Muting Wang, Yicheng Xu, and Jiayin Chen. **Synthetic Triangulation Matting for Translucent Color-Key Assets.** *arXiv preprint arXiv:2612.02063*, 2026.

The [LaTeX manuscript](paper/main.tex), [references](paper/references.bib), and publication figures are included in [`paper/`](paper/). The test suite uses synthetic deterministic inputs; private user images and internal production archives are not included.

```bibtex
@article{wang2026stm,
  title   = {Synthetic Triangulation Matting for Translucent Color-Key Assets},
  author  = {Wang, Muting and Xu, Yicheng and Chen, Jiayin},
  journal = {arXiv preprint arXiv:2612.02063},
  year    = {2026}
}
```

## Contributors

See [`CONTRIBUTORS.md`](CONTRIBUTORS.md) and [`CITATION.cff`](CITATION.cff).

## Brand and License

The source code is released under the [MIT License](LICENSE). The accompanying manuscript and publication figures in [`paper/`](paper/) are Copyright © 2026 MIYANG Technology (Shanghai) Co., Ltd. and are not covered by the MIT source-code license; see [`paper/README.md`](paper/README.md).

MIYANG, its logo, and associated product branding are trademarks or brand assets of MIYANG Technology (Shanghai) Co., Ltd. The MIT License does not grant rights to use those marks. See [`TRADEMARKS.md`](TRADEMARKS.md).

Copyright © 2026 MIYANG Technology (Shanghai) Co., Ltd.
