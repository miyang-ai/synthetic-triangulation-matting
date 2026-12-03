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

</div>

<p align="center">
  <img src="assets/teaser_banner.png" alt="Synthetic Triangulation Matting Teaser" width="100%">
</p>

> **TL;DR** — Instead of asking a generative model for an alpha channel, **Synthetic Triangulation Matting (STM)** prompts an instruction-guided image editor only to recolor a uniform green screen to two distant colors (purple and yellow), measures the realized screen colors, gates alignment and per-pixel orthogonal residuals, and solves an original-image-anchored weighted joint objective (`w = (2, 1, 1)`) to recover clean translucent mattes for veils, glassware, sheer fabrics, and transparent umbrellas.

- [Explore the interactive before/after translucent sliders →](https://miyang-ai.github.io/synthetic-triangulation-matting/)
- [Read the paper on arXiv (2612.02063) →](https://arxiv.org/abs/2612.02063)
- [Experience MIYANG creative workflows with Alice →](https://alice.miyang.cn/)
- [Visit the MIYANG official website →](https://miyang.cn/)

---

## Abstract

Translucent structures such as veils, glassware, and thin fabrics cannot be uniquely separated from a single uniform screen because three RGB channels must specify both foreground color and alpha. Classical triangulation resolves this ambiguity by photographing the subject against two known backgrounds, yet pre-generated illustration assets exist on one screen and cannot be reshot. We propose **Synthetic Triangulation Matting (STM)**, a multi-observation method that prompts an instruction-guided image editing model for two recolored-screen views rather than an alpha channel. STM measures the realized screen colors, filters geometric drift via similarity registration, gates local edits by orthogonal residuals, and solves a weighted joint objective anchored on the original screen image.

On four synthetic scenes with ground-truth alpha, joint STM lowers alpha MAE from **0.2023 to 0.0022** (**99% reduction**) relative to a single-key baseline and achieves **25× lower** alpha MAE than trimap-assisted closed-form matting. Under identical gates, the weighted three-view joint objective suppresses opaque ghosts by **more than an order of magnitude** relative to pairwise consensus estimation, and doubling the weight on the original image reduces alpha MAE by a further **9–18%** under perturbed edits. On a real veil and umbrella, joint STM keeps the layer translucent (**0.258–0.298 transmission**), whereas single-image baselines solve it as a nearly opaque green sheet (**0.015–0.084 transmission** and at least **2.7× higher** green excess per asset). An audit of real edits shows that the editor preserves opaque edges (F1 **0.939–0.981**) yet can repaint up to **36.5%** of opaque pixels, confirming that both structure checks and ghost-sensitive gating are required.

---

## Pipeline Overview

<p align="center">
  <img src="assets/pipeline.png" alt="STM Pipeline Overview" width="100%">
</p>

STM runs four deterministic stages (4.8 s for a `768 × 1376` asset on a single Apple Silicon laptop CPU core, excluding the two editor calls):

1. **Controlled Screen Measurement** — Measure realized screen colors $B_0, B_1, B_2$ directly from image borders instead of trusting requested hex codes.
2. **Global Similarity Registration** — Align edited views $(I_1, I_2)$ to $I_0$ over opaque high-gradient samples; reject misaligned views globally.
3. **Per-Pixel Residual Consistency Gating** — Project color steps $(I_0 - I_k)$ onto $\Delta B_k = B_0 - B_k$ to isolate local foreground repainting and opaque-interior ghosts.
4. **Weighted Joint Alpha Recovery & Conservative Fallback** — Minimize $\sum_{i \in \{0,1,2\}} w_i \|I_i - \alpha F - (1-\alpha)B_i\|_2^2$ with anchor weights $w=(2,1,1)$, apply confidence-weighted bilateral smoothing, and recover $F$ via channel-wise median. Any rejected view or pixel falls back conservatively to the single-key baseline above the physical alpha floor.

---

## Key Results

### Single-Image Baselines on Unperturbed Synthetic Scenes

| Method | Alpha MAE ↓ | Recomp. RMSE ↓ | Strand Recall ↑ | Veil Punch-Through ↓ | Opaque Ghost Rate ↓ |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Joint STM, `w=(2,1,1)`** | **0.0022** | **0.77** | **1.000** | **0.000** | **0.0000** |
| Closed-form Matting (with screen trimap) | 0.0559 | 10.92 | 0.932 | **0.000** | **0.0000** |
| Single-key baseline | 0.2023 | 12.57 | 0.000 | 0.853 | **0.0000** |
| U²-Net | 0.2174 | 12.66 | 0.005 | 0.989 | 0.0250 |
| IS-Net (illustration-tuned) | 0.2179 | 12.14 | 0.014 | 1.000 | 1.0000 |

### Real Translucent Assets (Bridal Veil & Transparent Umbrella)

| Asset & Method | Survival ↑ | Punch-Through ↓ | Transmission | Green Excess ↓ |
| :--- | :---: | :---: | :---: | :---: |
| Veil — **Joint STM, `w=(2,1,1)`** | 0.992 | 0.008 | **0.298** | **12.2** |
| Veil — Closed-form / U²-Net / IS-Net | 0.995 | 0.003–0.004 | 0.015–0.084 *(opaque green)* | 33.4–41.1 |
| Umbrella — **Joint STM, `w=(2,1,1)`** | 0.980 | 0.018 | **0.258** | **2.2** |
| Umbrella — Closed-form / U²-Net / IS-Net | 0.985–0.996 | 0.003–0.010 | 0.032–0.034 *(opaque green)* | 27.5–27.6 |

---

## Paper and Materials

The arXiv LaTeX manuscript (`paper/main.tex`), bibliography (`paper/references.bib`), and publication figures (`paper/figures/`) are included in [`paper/`](paper/). See [`paper/README.md`](paper/README.md) for build instructions and artifact licensing notes.

### Release Status

- [x] Preprint released on [arXiv:2612.02063](https://arxiv.org/abs/2612.02063)
- [x] Interactive [Project Page](https://miyang-ai.github.io/synthetic-triangulation-matting/) with multi-backdrop before/after sliders
- [x] LaTeX manuscript, bibliography, and publication figures in [`paper/`](paper/)
- [ ] Reference STM solver & synthetic benchmark code *(coming soon)*

---

## Citation

If you find this work useful in your research or asset pipeline, please cite:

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

The repository web assets and future reference source code are released under the [MIT License](LICENSE). The accompanying manuscript and publication figures in [`paper/`](paper/) are Copyright © 2026 MIYANG Technology (Shanghai) Co., Ltd. and are not covered by the MIT source-code license; see [`paper/README.md`](paper/README.md).

MIYANG, its logo, and associated product branding are trademarks or brand assets of MIYANG Technology (Shanghai) Co., Ltd. The MIT License does not grant rights to use those marks. See [`TRADEMARKS.md`](TRADEMARKS.md).

Copyright © 2026 MIYANG Technology (Shanghai) Co., Ltd.
