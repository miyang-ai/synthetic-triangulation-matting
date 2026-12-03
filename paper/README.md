# Paper and Figures

The accompanying paper is:

> Muting Wang, Yicheng Xu, and Jiayin Chen. **Synthetic Triangulation Matting for Translucent Color-Key Assets.** *arXiv preprint arXiv:2612.02063*, 2026.

- arXiv abstract: https://arxiv.org/abs/2612.02063
- arXiv PDF: https://arxiv.org/pdf/2612.02063

## Contents

- [`main.tex`](main.tex): arXiv LaTeX manuscript (8-page main body + references + 2-page appendix);
- [`preamble.tex`](preamble.tex), [`cvpr.sty`](cvpr.sty), [`ieeenat_fullname.bst`](ieeenat_fullname.bst): formatting and bibliography style files;
- [`references.bib`](references.bib): cited works;
- [`figures/`](figures/): publication vector PDF figures and cropped PNG assets.

## Building Locally

Build from this directory with a standard LaTeX installation:

```bash
latexmk -pdf main.tex
```

or with Tectonic:

```bash
tectonic -X compile main.tex
```

## License and Attribution Notice

The software release does not imply that every experimental image can be redistributed. Code, manuscript text, figures, and datasets may use different licenses; consult the notice accompanying each artifact.

Unless separately stated, the manuscript and figures are Copyright © 2026 MIYANG Technology (Shanghai) Co., Ltd. and are not covered by the repository's MIT source-code license. Third-party material retains its original attribution and license.
