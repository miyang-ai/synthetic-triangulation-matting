# Changelog

All notable changes to this project will be documented here.

## 0.1.0 - 2026-12-03

- Published the standalone Synthetic Triangulation Matting (STM) Node.js ESM package (`@miyang-ai/stm-matting`) and `stm-matting` CLI.
- Added the deterministic single-key baseline, border screen measurement, and three-level similarity registration core (`src/chroma-core.cjs`).
- Added the consistency-gated three-view weighted joint solver (`w = (2, 1, 1)`), confidence-weighted bilateral smoothing, channel-wise median foreground recovery, physical alpha floor fallback, and 2x2 four-backdrop diagnostic preview renderer (`src/solver.js`).
- Added the edit-fidelity, structure-preservation, and ghost-detection audit tool (`src/audit.js`, reproducing Table 2).
- Added the procedural 4-scene × 6-perturbation synthetic ground-truth benchmark (`src/benchmark.js`, reproducing Table 3).
- Added deterministic regression tests (`tests/test_stm.mjs`) and cross-platform GitHub Actions CI.
- Added an Agent Skills-compatible workflow (`skills/stm-matting/SKILL.md`), algorithm/recoloring/limitations documentation (`docs/`), interactive GitHub Pages demo, and arXiv LaTeX manuscript (`paper/`).
