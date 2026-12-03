# Synthetic Triangulation Matting (STM) Algorithm

STM resolves the single-screen compositing ambiguity ($I = \alpha F + (1 - \alpha) B$, three RGB equations for four unknowns) for pre-generated color-key assets that cannot be physically reshot. It treats two instruction-edited recolored-screen views ($I_1$, $I_2$) as noisy physical observations and pairs them with the original green-screen image $I_0$ under deterministic gates.

## Pipeline flow

```text
source I_0 (green screen) + edited views I_1 (purple), I_2 (yellow)
  ├─ Stage 1: Border screen measurement → B_0, B_1, B_2
  │     └─ reject globally if border coverage < 0.72, 90th-pct spread > 18, or dist > 72
  ├─ Stage 2: 3-level coarse-to-fine similarity registration (dx, dy, s, theta)
  │     └─ reject globally if score > 0.26, overlap < 0.92, |dx|,|dy| > 18 px, s ∉ [0.955,1.045], |theta| > 2.25°
  ├─ Stage 3: Per-pixel orthogonal residual consistency gating
  │     ├─ project (I_0 - I_k) onto ΔB_k = B_0 - B_k → mixture β_k & RMS residual r_k
  │     ├─ reliability u_k = exp(-(r_k / 18)^2), consensus β̄, confidence c
  │     └─ reject pixel if u_1+u_2 < 0.08, β̄ < 0.02, c < 0.08, or opaque interior guard triggers
  └─ Stage 4: Weighted joint recovery & conservative fallback
        ├─ Pass   → min_{α, F∈[0,255]^3} Σ w_i ||I_i - αF - (1-α)B_i||_2^2  with w = (2, 1, 1)
        │           → 11×11 luminance-gated bilateral alpha smoothing (0.3 α_raw + 0.7 α_smooth)
        │           → channel-wise median foreground recovery F = median(F_0, F_1, F_2)
        └─ Reject → retain single-key α_sk and invert F from I_0 above physical floor α_floor(I_0, B_0)
```

## Stage details

### 1. Controlled screen recoloring and measurement

Requested hex values (`#7E20FF` purple and `#FFFF00` yellow) are chosen far from green in RGB space to maximize background step length $\|\Delta B_k\|_2$. STM never trusts requested hex codes as ground truth; it measures $B_0, B_1, B_2$ directly as channel-wise medians over border pixels.

### 2. Similarity registration

Each edited view $I_k$ is aligned to $I_0$ over up to 2,800 high-gradient opaque edge samples ($\alpha_{\text{sk}} \ge 245/255$, $L_1$ gradient $\ge 72$) using deterministic three-level grid refinement:

- Level 1: translation $\pm 12$ px, scale $\pm 0.025$, rotation $\pm 1.5^\circ$
- Level 2: translation $\pm 4$ px, scale $\pm 0.008$, rotation $\pm 0.5^\circ$
- Level 3: translation $\pm 1$ px, scale $\pm 0.002$, rotation $\pm 0.15^\circ$

### 3. Orthogonal residual consistency gating

Under an ideal screen recolor, $(I_0 - I_k)$ is strictly collinear with $\Delta B_k = B_0 - B_k$. Off-axis residuals $r_k$ detect local interior repainting even when global registration and Sobel edge F1 appear strong. Inside strictly opaque interiors ($\alpha_{\text{sk}} \ge 0.995$), STM enforces a stricter guard ($\bar{\beta} < 0.035$ or $|\beta_1 - \beta_2| > 0.18$) to prevent solid garments from turning semi-transparent.

### 4. Weighted joint objective and median color recovery

For surviving pixels, STM searches a 198-point grid $\alpha \in \{0.010, 0.015, \dots, 0.995\}$ solving for gamut-clipped $F(\alpha) \in [0, 255]^3$ in closed form. Keeping $I_0$ in the three-view objective with weight $w_0 = 2$ penalizes solutions that erase translucent layers visible in $I_0$ and cuts opaque ghosts by more than an order of magnitude compared to pairwise consensus estimation.

After confidence-weighted $11 \times 11$ bilateral smoothing (luminance window $\pm 22$, spatial weight $c / (1 + 0.18(\Delta x^2 + \Delta y^2))$, requiring at least 4 valid neighbors), STM inverts each view at the smoothed $\alpha$ and takes the channel-wise median across $(F_0, F_1, F_2)$, eliminating single-view color spill without manual despill tuning.

## Candidate selection rules

- **`single-key` (default for real assets)**: admits pixels with $\alpha_{\text{sk}} > 0.01$, guaranteeing that STM only refines pixels inside the single-key baseline support.
- **`screen-distance` (benchmark evaluation)**: admits pixels at Euclidean RGB distance $\ge 12$ from $B_0$, isolating estimator accuracy from single-key truncation.
