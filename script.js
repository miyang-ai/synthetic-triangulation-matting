(function () {
  const ASSETS = {
    caseA: {
      kicker: "Production Asset · Case A (Table 5)",
      title: "Bridal Veil & Chiffon Hem",
      desc: "The full-length veil and layered chiffon hem transmit the green screen heavily. Joint STM recovers continuous translucent folds over pure black while letting teal, neutral gray, and white show through without green spill.",
      aspect: "2 / 3",
      metrics: [
        ["Translucent Coverage", "24.6%"],
        ["Registration (P / Y)", "0.124 / 0.108"],
        ["Residual Green", "0.032%"]
      ]
    },
    glass: {
      kicker: "Translucent Glassware Study",
      title: "Glass Vase, Water & Tumbler",
      desc: "Glass surfaces combine thin specular rims with large low-opacity interiors over green. Multi-background triangulation recovers clean background transmission through both glass and water without solidifying the vessel.",
      aspect: "448 / 600",
      metrics: [
        ["Material", "Glass & Water"],
        ["Backdrops", "Black / Teal / Gray / White"],
        ["Objective", "Weighted Joint w=(2,1,1)"]
      ]
    },
    umbrella: {
      kicker: "Real Test Asset · Table 6",
      title: "Transparent Vinyl Umbrella",
      desc: "Single-image baselines (Closed-form, U²-Net, IS-Net) achieve 0.032–0.034 transmission with 27.5–27.6 green excess, turning the canopy into an opaque green sheet. Joint STM reaches 0.258 transmission and cuts green excess to 2.2.",
      aspect: "384 / 688",
      metrics: [
        ["Transmission (Joint STM)", "0.258 (7.6–8.1× baselines)"],
        ["Green Excess", "2.2 vs. 27.5–27.6"],
        ["Survival", "0.980"]
      ]
    },
    veil: {
      kicker: "Real Test Asset · Table 6",
      title: "Watercolor Bridal Veil",
      desc: "On the bridal veil benchmark, single-image baselines drop transmission to 0.015–0.084 with 33.4–41.1 green excess. Joint STM preserves neutral transmission (0.298) and cuts green excess by more than 2.7×.",
      aspect: "384 / 688",
      metrics: [
        ["Transmission (Joint STM)", "0.298 (3.5–20× baselines)"],
        ["Green Excess", "12.2 vs. 33.4–41.1"],
        ["Survival", "0.992"]
      ]
    },
    girl: {
      kicker: "Teaser & Edit-Audit Portrait · Table 2",
      title: "Sheer Sleeve Portrait",
      desc: "The source asset used in Figure 1 and our edit-fidelity audit (registration scores 0.044–0.048, Edge F1 0.939–0.957). Joint STM preserves fine translucent sleeve folds and flyaway hair tips across arbitrary backdrops.",
      aspect: "288 / 512",
      metrics: [
        ["Purple / Yellow Reg.", "0.048 / 0.044"],
        ["Edge F1", "0.939 / 0.957"],
        ["Edit Ghost Share", "7.9% / 5.9%"]
      ]
    }
  };

  const BG_LABELS = {
    black: "Black",
    teal: "Teal",
    gray: "Gray",
    white: "White"
  };

  function setupCompareSlider(stageId, beforeWrapId, dividerId) {
    const stage = document.getElementById(stageId);
    const beforeWrap = document.getElementById(beforeWrapId);
    const divider = document.getElementById(dividerId);
    if (!stage || !beforeWrap || !divider) return;

    let dragging = false;

    function setPos(pct) {
      const clamped = Math.max(2, Math.min(98, pct));
      stage.dataset.pos = String(clamped);
      beforeWrap.style.clipPath = `inset(0 ${100 - clamped}% 0 0)`;
      divider.style.left = `${clamped}%`;
    }

    function updateFromClientX(clientX) {
      const rect = stage.getBoundingClientRect();
      if (!rect.width) return;
      const pct = ((clientX - rect.left) / rect.width) * 100;
      setPos(pct);
    }

    stage.addEventListener("pointerdown", (e) => {
      dragging = true;
      stage.setPointerCapture(e.pointerId);
      updateFromClientX(e.clientX);
    });

    stage.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      updateFromClientX(e.clientX);
    });

    const stop = (e) => {
      if (!dragging) return;
      dragging = false;
      try { stage.releasePointerCapture(e.pointerId); } catch (_) {}
    };

    stage.addEventListener("pointerup", stop);
    stage.addEventListener("pointercancel", stop);

    const handle = divider.querySelector(".compare-handle");
    if (handle) {
      handle.addEventListener("keydown", (e) => {
        const cur = parseFloat(stage.dataset.pos || "50");
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          setPos(cur - 5);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          setPos(cur + 5);
        }
      });
    }

    setPos(parseFloat(stage.dataset.pos || "50"));
  }

  setupCompareSlider("main-compare", "compare-before-wrap", "compare-divider");
  setupCompareSlider("plate-compare", "plate-before-wrap", "plate-divider");

  // Interactive Lab asset + backdrop switcher
  let currentAsset = "caseA";
  let currentBg = "black";

  const stage = document.getElementById("main-compare");
  const beforeImg = document.getElementById("compare-before-img");
  const afterImg = document.getElementById("compare-after-img");
  const afterBadge = document.getElementById("compare-after-badge");
  const inspKicker = document.getElementById("insp-kicker");
  const inspTitle = document.getElementById("insp-title");
  const inspDesc = document.getElementById("insp-desc");
  const inspMetrics = document.getElementById("insp-metrics");

  function renderLab() {
    const info = ASSETS[currentAsset];
    if (!info) return;
    beforeImg.src = `assets/slider/${currentAsset}_src.jpg`;
    afterImg.src = `assets/slider/${currentAsset}_${currentBg}.jpg`;
    afterBadge.textContent = `Joint STM · ${BG_LABELS[currentBg]}`;
    stage.style.aspectRatio = info.aspect;

    inspKicker.textContent = info.kicker;
    inspTitle.textContent = info.title;
    inspDesc.textContent = info.desc;
    inspMetrics.innerHTML = info.metrics
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
      .join("");
  }

  document.querySelectorAll(".asset-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentAsset = btn.dataset.asset;
      document.querySelectorAll(".asset-tab").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", active ? "true" : "false");
      });
      renderLab();
    });
  });

  document.querySelectorAll(".swatch").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentBg = btn.dataset.bg;
      document.querySelectorAll(".swatch").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      renderLab();
    });
  });

  // Copy BibTeX button
  const copyBtn = document.getElementById("copy-bib-btn");
  const bibCode = document.getElementById("bib-code");
  if (copyBtn && bibCode) {
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(bibCode.textContent.trim());
        const prev = copyBtn.textContent;
        copyBtn.textContent = "Copied!";
        setTimeout(() => { copyBtn.textContent = prev; }, 1800);
      } catch (_) {
        copyBtn.textContent = "Select & Copy";
      }
    });
  }
})();
