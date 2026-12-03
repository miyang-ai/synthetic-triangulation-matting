# Limitations and Failure Modes

STM is a research implementation and deterministic multi-observation estimator. Review these physical and algorithmic boundaries before deploying it in production pipelines.

## 1. Exact screen-color foreground unidentifiability

If a foreground region is painted in the exact same color family as the original screen $B_0$ (for example, bright chroma-green leaves over a chroma-green screen), no number of background recolors can disambiguate foreground opacity from screen transmission at that pixel. STM's consistency and fallback gates retain the single-key result rather than fabricating alpha.

## 2. Candidate support under the `single-key` rule

In production mode (`--candidate single-key`), STM only modifies pixels with $\alpha_{\text{sk}} > 0.01$. If the single-key baseline erases an ultra-faint translucent layer completely ($\alpha_{\text{sk}} = 0$), STM will not recover those discarded pixels unless `--candidate screen-distance` is used (which requires clean, uniform screens).

## 3. Correlated editor drift and opaque-interior repainting

Instruction-guided image editors can preserve macro alignment and Sobel edges (Edge F1 > 0.98) while repainting solid interiors as mixtures with the new screen color (observed up to 36.5% edit ghost share on our negative-control curtain edit). Always run `stm-matting audit` or inspect the four-backdrop preview (`--preview`) rather than relying solely on registration scores.

## 4. Non-linear compositing and optical refraction

STM solves the linear compositing equation directly in sRGB. Generated illustration assets approximate linear sRGB blending closely enough for veils, sheer fabrics, and simple glass illustrations, but physical photography with strong specular reflection, caustics, or refractive background distortion falls outside the per-pixel linear compositing model.

## 5. Local background plates stay disabled by default

Although a spatially varying background plate yields a more linear transfer curve on flat calibration strips, our magenta-backdrop ablation (Table 7 in the paper) shows that enabling it erodes fine flyaway hair tips and causes pale-cloth bleed (3.26% of bright shirt pixels) despite near-zero aggregate ghost counts. Keep `backgroundPlate: false` unless visual inspection over high-contrast diagnostic backdrops confirms otherwise.
